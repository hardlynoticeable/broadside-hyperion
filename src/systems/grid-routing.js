/**
 * Fast, pure routing evaluator and improve-only reroute search for both the 14x10 conduit grid
 * and the dual 21x11 joined conduit grid (Yamato and Galactica).
 *
 * The evaluator reproduces exactly the reachability semantics of
 * `ConduitGrid.traceResourcePaths()` and `traceCoolantToReactor()` (see conduit-grid.js)
 * using typed arrays, Uint32 port bitmasks, and cached per-shape topology tables.
 * Nothing here mutates the grid that is passed in.
 */

import { isHull } from '../../shared/hulls/hull-registry.js';
import {
  GRID_ROWS,
  GRID_COLS,
  EXTERNAL_SYSTEMS,
  SUBSYSTEM_NODES,
  GALACTICA_EXTERNAL_SYSTEMS,
  GALACTICA_SUBSYSTEM_NODES,
  DEFAULT_GRID_LAYOUT,
  DUAL_GRID_ROWS,
  DUAL_GRID_COLS,
  YAMATO_EXTERNAL_SYSTEMS,
  YAMATO_SUBSYSTEM_NODES,
  DUAL_GRID_LAYOUT,
  parseLayoutCell,
} from './conduit-grid.js';

export const ROUTING_SCORE_COOLED = 100000;
export const ROUTING_TIER_ONE_SIDE = 700;
export const ROUTING_TIER_TWO_PLUS = 1000;

// Direction indices: 0 = N, 1 = E, 2 = S, 3 = W. Bit = 1 << index.
const DIR_INDEX = { N: 0, E: 1, S: 2, W: 3 };
const OPP = [2, 3, 0, 1];
const DR = [-1, 0, 1, 0];
const DC = [0, 1, 0, -1];

// Type codes
const T_OTHER = 0; // empty, void
const T_STRAIGHT = 1;
const T_ELBOW = 2;
const T_TSPLIT = 3;
const T_ALWAYS_OPEN = 4; // cross_bridge, reactor, coolant, capacitor
const TYPE_CODE = {
  straight: T_STRAIGHT,
  elbow: T_ELBOW,
  t_split: T_TSPLIT,
  cross_bridge: T_ALWAYS_OPEN,
  reactor: T_ALWAYS_OPEN,
  coolant: T_ALWAYS_OPEN,
  capacitor: T_ALWAYS_OPEN,
};

const N = 1;
const E = 2;
const S = 4;
const W = 8;
// Port masks by type and normalized orientation (mirrors getTilePorts).
const PORT_TABLE = {
  [T_STRAIGHT]: [N | S, E | W],
  [T_ELBOW]: [N | E, E | S, S | W, W | N],
  [T_TSPLIT]: [N | E | S, E | S | W, S | W | N, W | N | E],
};
const ORI_COUNT = { [T_STRAIGHT]: 2, [T_ELBOW]: 4, [T_TSPLIT]: 4 };

function normalizeOrientation(typeCode, orientation) {
  const o = Number.isFinite(orientation) ? orientation : 0;
  if (typeCode === T_STRAIGHT) return ((o % 2) + 2) % 2;
  return ((o % 4) + 4) % 4;
}

const TOPOLOGY_CACHE = new Map();

function buildTopology(rows, cols, externalSystems, subsystemNodes, disabledSystems = null) {
  const cells = rows * cols;
  const numSystems = externalSystems.length;

  const NBR = new Int16Array(cells * 4).fill(-1);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      for (let d = 0; d < 4; d++) {
        const nr = r + DR[d];
        const nc = c + DC[d];
        if (nr >= 0 && nr < rows && nc >= 0 && nc < cols) {
          NBR[(r * cols + c) * 4 + d] = nr * cols + nc;
        }
      }
    }
  }

  const EXIT_START = new Int16Array(cells + 1);
  const EXIT_BIT = [];
  const EXIT_SYS = [];
  for (let i = 0; i < cells; i++) {
    EXIT_START[i] = EXIT_BIT.length;
    const r = Math.floor(i / cols);
    const c = i % cols;
    externalSystems.forEach((sys, sIdx) => {
      if (disabledSystems && disabledSystems.has(sys.key)) return;
      if (sys.cells.some(([cr, cc]) => cr === r && cc === c)) {
        EXIT_BIT.push(1 << DIR_INDEX[sys.side]);
        EXIT_SYS.push(sIdx);
      }
    });
  }
  EXIT_START[cells] = EXIT_BIT.length;

  return {
    rows,
    cols,
    cells,
    numSystems,
    subsystemNodes,
    NBR,
    EXIT_START,
    EXIT_BIT_ARR: Uint8Array.from(EXIT_BIT),
    EXIT_SYS_ARR: Uint8Array.from(EXIT_SYS),
    seen: new Int32Array(cells),
    stamp: 0,
    queue: new Int16Array(cells),
    isCandidateBuf: new Uint8Array(cells),
    pReach: new Uint32Array(cells),
    cReach: new Uint32Array(cells),
    coolReach: new Uint8Array(cells),
    adjPReach: new Uint32Array(cells),
    adjCReach: new Uint32Array(cells),
    adjCoolReach: new Uint8Array(cells),
    distBuf: new Int8Array(cells),
    nomCoolBuf: new Int16Array(8),
    activeMask: new Uint8Array(cells),
  };
}

// Per-layout default type / orientation tables. Keyed by the layout array itself (WeakMap), so each
// grid's own `defaultLayout` (hand-drawn or randomly generated per match) is scored against its own
// baseline and the cache never outlives the layouts.
const LAYOUT_DEFAULTS = new WeakMap();

function getLayoutDefaults(topo, grid) {
  const isDual = topo.rows === DUAL_GRID_ROWS && topo.cols === DUAL_GRID_COLS;
  const layout = grid?.defaultLayout || (isDual ? DUAL_GRID_LAYOUT : DEFAULT_GRID_LAYOUT);
  let entry = LAYOUT_DEFAULTS.get(layout);
  if (entry && entry.rows === topo.rows && entry.cols === topo.cols) return entry;
  const { rows, cols, cells } = topo;
  const DEFAULT_TYPE = new Uint8Array(cells);
  const DEFAULT_ORI = new Int8Array(cells).fill(-1);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const parsed = parseLayoutCell(layout[r]?.[c]);
      const code = TYPE_CODE[parsed.type] ?? T_OTHER;
      DEFAULT_TYPE[r * cols + c] = code;
      if (code === T_STRAIGHT || code === T_ELBOW || code === T_TSPLIT) {
        DEFAULT_ORI[r * cols + c] = normalizeOrientation(code, parsed.orientation);
      }
    }
  }
  entry = { rows, cols, DEFAULT_TYPE, DEFAULT_ORI };
  LAYOUT_DEFAULTS.set(layout, entry);
  return entry;
}

function getTopology(grid) {
  const rows = grid?.rows || GRID_ROWS;
  const cols = grid?.cols || GRID_COLS;
  const isDual = Boolean(grid?.isDualGrid || (rows === DUAL_GRID_ROWS && cols === DUAL_GRID_COLS));
  // Fallbacks only apply to grid-like objects missing their own config; the Battlestar shares the
  // Yamato's dual 21x11 topology but has its own 11-system perimeter list.
  const isGalactica = isHull(grid?.hullClass, 'galactica'); // ship-specific: Galactica perimeter list on the shared dual topology
  const ext = grid?.externalSystems || (isGalactica ? GALACTICA_EXTERNAL_SYSTEMS : (isDual ? YAMATO_EXTERNAL_SYSTEMS : EXTERNAL_SYSTEMS));
  const disabledSet = grid?.disabledSystems instanceof Set ? grid.disabledSystems : null;
  const disabledKey = disabledSet && disabledSet.size > 0
    ? Array.from(disabledSet).sort().join(',')
    : '';
  const hullKey = grid?.hullClass || (isDual ? 'yamato' : 'default');
  const extKey = ext.map(s => s.key).join(',');
  const key = `${hullKey}:${rows}x${cols}:${extKey}:${disabledKey}`;
  let topo = TOPOLOGY_CACHE.get(key);
  if (!topo) {
    const nodes = grid?.subsystemNodes || (isGalactica ? GALACTICA_SUBSYSTEM_NODES : (isDual ? YAMATO_SUBSYSTEM_NODES : ext.map(s => s.key)));
    topo = buildTopology(rows, cols, ext, nodes, disabledSet);
    TOPOLOGY_CACHE.set(key, topo);
  }
  return topo;
}

function nextStamp(topo) {
  topo.stamp++;
  if (topo.stamp >= 2147483000) {
    topo.seen.fill(0);
    topo.stamp = 1;
  }
  return topo.stamp;
}

/**
 * Builds a compact routing model from the grid's current tiles. The grid is only read.
 * @param {object} grid - ConduitGrid
 * @returns {object} model
 */
export function buildRoutingModel(grid) {
  const topo = getTopology(grid);
  const { rows, cols, cells } = topo;
  const ports = new Uint8Array(cells);
  const nominal = new Uint8Array(cells);
  const damaged = new Uint8Array(cells);
  const typeCode = new Uint8Array(cells);
  const orient = new Uint8Array(cells);
  const blocked = new Uint8Array(cells);
  const candidateList = [];
  const damagedIndices = [];

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const tile = grid.tiles[r][c];
      const code = TYPE_CODE[tile.type] ?? T_OTHER;
      typeCode[i] = code;
      const isDamaged = tile.status === 'broken' || (tile.empTimer && tile.empTimer > 0);
      if (isDamaged) {
        damaged[i] = 1;
        damagedIndices.push(i);
      }
      const isNominal = tile.status === 'nominal' && !(tile.empTimer && tile.empTimer > 0);
      nominal[i] = isNominal ? 1 : 0;
      if (!isNominal || code === T_OTHER) {
        // broken / EMP'd / empty / void: no ports
        ports[i] = 0;
        continue;
      }
      if (code === T_ALWAYS_OPEN) {
        ports[i] = N | E | S | W;
      } else {
        const ori = normalizeOrientation(code, tile.orientation);
        orient[i] = ori;
        ports[i] = PORT_TABLE[code][ori];
        candidateList.push(i);
      }
    }
  }

  const rawReactors = (grid.isDualGrid && Array.isArray(grid.reactorPositions))
    ? grid.reactorPositions
    : [grid.reactorPos];
  const rawCoolants = (grid.isDualGrid && Array.isArray(grid.coolantPositions))
    ? grid.coolantPositions
    : [grid.coolantPos];

  const reactors = [];
  const coolantPortBits = [];
  for (const rPos of rawReactors) {
    const r = rPos.r !== undefined ? rPos.r : rPos.row;
    const c = rPos.c !== undefined ? rPos.c : rPos.col;
    const idx = r * cols + c;
    reactors.push(idx);
    blocked[idx] = 1;
    const rt = grid.tiles[r]?.[c];
    let bit = 0;
    if (rt && rt.coolantPort) {
      const di = DIR_INDEX[rt.coolantPort];
      bit = di === undefined ? 255 : (1 << di);
    }
    coolantPortBits.push(bit);
  }

  const coolants = [];
  for (const cPos of rawCoolants) {
    const r = cPos.r !== undefined ? cPos.r : cPos.row;
    const c = cPos.c !== undefined ? cPos.c : cPos.col;
    const idx = r * cols + c;
    coolants.push(idx);
    blocked[idx] = 1;
  }

  return {
    topo,
    defaults: getLayoutDefaults(topo, grid),
    ports,
    nominal,
    typeCode,
    orient,
    blocked,
    damaged,
    damagedIndices: Int16Array.from(damagedIndices),
    candidates: Int16Array.from(candidateList),
    reactors,
    coolants,
    coolantPortBits,
    reactor: reactors[0],
    coolant: coolants[0],
    coolantPortBit: coolantPortBits[0],
  };
}

function traceSources(model, sources, outMasks, reachBuf = null, slotMask = 0xFFFFFFFF) {
  const { topo, ports, nominal, blocked } = model;
  const { NBR, EXIT_START, EXIT_BIT_ARR, EXIT_SYS_ARR, seen, queue } = topo;
  const totalSlots = sources.length * 4;

  for (let si = 0; si < sources.length; si++) {
    const src = sources[si];
    const baseSlot = si * 4;
    const srcOnline = Boolean(nominal[src]);
    const srcPorts = srcOnline ? ports[src] : 0;
    for (let d = 0; d < 4; d++) {
      const slot = baseSlot + d;
      if (!(slotMask & (1 << slot))) continue;
      if (!srcOnline || !(srcPorts & (1 << d))) {
        outMasks[slot] = 0;
        continue;
      }
      const slotBit = 1 << slot;
      if (reachBuf) reachBuf[src] |= slotBit;
      const first = NBR[src * 4 + d];
      if (first < 0 || blocked[first] || !nominal[first] || !(ports[first] & (1 << OPP[d]))) {
        outMasks[slot] = 0;
        continue;
      }

      const st = nextStamp(topo);
      seen[src] = st;
      seen[first] = st;
      if (reachBuf) reachBuf[first] |= slotBit;
      queue[0] = first;
      let head = 0;
      let tail = 1;
      let mask = 0;
      while (head < tail) {
        const cur = queue[head++];
        const p = ports[cur];
        const eEnd = EXIT_START[cur + 1];
        for (let e = EXIT_START[cur]; e < eEnd; e++) {
          if (p & EXIT_BIT_ARR[e]) mask |= (1 << EXIT_SYS_ARR[e]);
        }
        const cBase = cur * 4;
        if (p & 1) {
          const n = NBR[cBase];
          if (n >= 0 && (ports[n] & 4) && seen[n] !== st && !blocked[n]) {
            seen[n] = st;
            if (reachBuf) reachBuf[n] |= slotBit;
            queue[tail++] = n;
          }
        }
        if (p & 2) {
          const n = NBR[cBase + 1];
          if (n >= 0 && (ports[n] & 8) && seen[n] !== st && !blocked[n]) {
            seen[n] = st;
            if (reachBuf) reachBuf[n] |= slotBit;
            queue[tail++] = n;
          }
        }
        if (p & 4) {
          const n = NBR[cBase + 2];
          if (n >= 0 && (ports[n] & 1) && seen[n] !== st && !blocked[n]) {
            seen[n] = st;
            if (reachBuf) reachBuf[n] |= slotBit;
            queue[tail++] = n;
          }
        }
        if (p & 8) {
          const n = NBR[cBase + 3];
          if (n >= 0 && (ports[n] & 2) && seen[n] !== st && !blocked[n]) {
            seen[n] = st;
            if (reachBuf) reachBuf[n] |= slotBit;
            queue[tail++] = n;
          }
        }
      }
      outMasks[slot] = mask >>> 0;
    }
  }
  return totalSlots;
}

function traceCoolingStatus(model, reachBuf = null, reactorMask = 0xFF, baseCoolingFlags = 0) {
  const { topo, ports, nominal, blocked, reactors, coolants, coolantPortBits } = model;
  const { NBR, seen, queue, nomCoolBuf } = topo;

  let nomCoolCount = 0;
  for (let i = 0; i < coolants.length; i++) {
    if (nominal[coolants[i]]) nomCoolBuf[nomCoolCount++] = coolants[i];
  }

  let onlineCount = 0;
  let cooledCount = 0;
  let coolingFlags = 0;

  for (let ri = 0; ri < reactors.length; ri++) {
    const reactor = reactors[ri];
    if (!nominal[reactor]) continue;
    onlineCount++;
    const rBit = 1 << ri;
    if (!(reactorMask & rBit)) {
      if (baseCoolingFlags & rBit) cooledCount++;
      continue;
    }
    if (nomCoolCount === 0) continue;

    const coolantPortBit = coolantPortBits[ri] || 0;
    const st = nextStamp(topo);
    let head = 0;
    let tail = 0;
    for (let ci = 0; ci < nomCoolCount; ci++) {
      const cIdx = nomCoolBuf[ci];
      seen[cIdx] = st;
      if (reachBuf) reachBuf[cIdx] |= rBit;
      queue[tail++] = cIdx;
    }

    let found = false;
    while (head < tail && !found) {
      const cur = queue[head++];
      const p = ports[cur];
      for (let d = 0; d < 4; d++) {
        if (!(p & (1 << d))) continue;
        const n = NBR[cur * 4 + d];
        if (n < 0) continue;
        if (n === reactor) {
          const entry = 1 << OPP[d];
          if ((coolantPortBit === 0 || entry === coolantPortBit) && (ports[reactor] & entry)) {
            if (reachBuf) reachBuf[reactor] |= rBit;
            found = true;
            break;
          }
          continue;
        }
        if (blocked[n] || seen[n] === st || !nominal[n]) continue;
        if (ports[n] & (1 << OPP[d])) {
          seen[n] = st;
          if (reachBuf) reachBuf[n] |= rBit;
          queue[tail++] = n;
        }
      }
    }
    if (found) {
      cooledCount++;
      coolingFlags |= rBit;
    }
  }

  const allCooled = onlineCount > 0 && cooledCount === onlineCount;
  const cooledBonus = onlineCount === 0
    ? 0
    : (allCooled ? ROUTING_SCORE_COOLED : Math.floor((ROUTING_SCORE_COOLED * cooledCount) / onlineCount));
  return { allCooled, cooledBonus, coolingFlags };
}

function tierFor(masks, slots, sys) {
  let count = 0;
  for (let i = 0; i < slots; i++) {
    count += (masks[i] >>> sys) & 1;
  }
  return count;
}

function tierScore(count) {
  if (count <= 0) return 0;
  return count === 1 ? ROUTING_TIER_ONE_SIDE : ROUTING_TIER_TWO_PLUS;
}

function popcount32(x) {
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

function scoreMasksFast(masks, slots) {
  let any1 = 0;
  let any2 = 0;
  for (let i = 0; i < slots; i++) {
    const m = masks[i];
    any2 |= (any1 & m);
    any1 |= m;
  }
  return popcount32(any1) * ROUTING_TIER_ONE_SIDE + popcount32(any2) * (ROUTING_TIER_TWO_PLUS - ROUTING_TIER_ONE_SIDE);
}

// Reusable 32-bit mask scratch arrays (supports up to 4 sources x 4 sides and 32 subsystems).
const sideMasks = new Uint32Array(16);
const powerMasks = new Uint32Array(16);
const basePowerMasks = new Uint32Array(16);
const baseCoolantMasks = new Uint32Array(16);

/** Number-only score used inside the search loops (no allocation). */
function scoreFast(model) {
  let score = traceCoolingStatus(model).cooledBonus;
  const pSlots = traceSources(model, model.reactors, sideMasks);
  score += scoreMasksFast(sideMasks, pSlots);
  const cSlots = traceSources(model, model.coolants, sideMasks);
  score += scoreMasksFast(sideMasks, cSlots);
  return score;
}

/**
 * Exact incremental scorer: skips any power/coolant/cooling BFS slot whose baseline
 * reachable subgraph (plus 1-hop neighbors) does not intersect the mutated cell(s).
 */
function traceSourcesNoReach(model, sources, outMasks, slotMask) {
  const { topo, ports, blocked } = model;
  const { NBR, EXIT_START, EXIT_BIT_ARR, EXIT_SYS_ARR, seen, queue } = topo;

  for (let si = 0; si < sources.length; si++) {
    const src = sources[si];
    const baseSlot = si * 4;
    const srcOnline = ports[src] !== 0;
    const srcPorts = srcOnline ? ports[src] : 0;
    for (let d = 0; d < 4; d++) {
      const slot = baseSlot + d;
      if (!(slotMask & (1 << slot))) continue;
      if (!srcOnline || !(srcPorts & (1 << d))) {
        outMasks[slot] = 0;
        continue;
      }
      const first = NBR[src * 4 + d];
      if (first < 0 || blocked[first] || !(ports[first] & (1 << OPP[d]))) {
        outMasks[slot] = 0;
        continue;
      }

      const st = nextStamp(topo);
      seen[src] = st;
      seen[first] = st;
      queue[0] = first;
      let head = 0;
      let tail = 1;
      let mask = 0;
      while (head < tail) {
        const cur = queue[head++];
        const p = ports[cur];
        const eStart = EXIT_START[cur];
        const eEnd = EXIT_START[cur + 1];
        if (eStart < eEnd) {
          for (let e = eStart; e < eEnd; e++) {
            if (p & EXIT_BIT_ARR[e]) mask |= (1 << EXIT_SYS_ARR[e]);
          }
        }
        const cBase = cur * 4;
        if (p & 1) {
          const n = NBR[cBase];
          if (n >= 0 && (ports[n] & 4) && seen[n] !== st && !blocked[n]) {
            seen[n] = st;
            queue[tail++] = n;
          }
        }
        if (p & 2) {
          const n = NBR[cBase + 1];
          if (n >= 0 && (ports[n] & 8) && seen[n] !== st && !blocked[n]) {
            seen[n] = st;
            queue[tail++] = n;
          }
        }
        if (p & 4) {
          const n = NBR[cBase + 2];
          if (n >= 0 && (ports[n] & 1) && seen[n] !== st && !blocked[n]) {
            seen[n] = st;
            queue[tail++] = n;
          }
        }
        if (p & 8) {
          const n = NBR[cBase + 3];
          if (n >= 0 && (ports[n] & 2) && seen[n] !== st && !blocked[n]) {
            seen[n] = st;
            queue[tail++] = n;
          }
        }
      }
      outMasks[slot] = mask >>> 0;
    }
  }
}

function scoreFastMasked(
  model,
  pMask,
  cMask,
  rMask,
  baseCoolingFlags,
  baseCooledBonus,
  basePowerScore,
  baseCoolantScore,
  pSlots,
  cSlots
) {
  if (pMask === 0 && cMask === 0 && rMask === 0) return -1;
  let score = rMask !== 0
    ? traceCoolingStatus(model, null, rMask, baseCoolingFlags).cooledBonus
    : baseCooledBonus;
  // Losing reactor cooling costs >= 50,000, exceeding the max possible gain across all systems (32,000).
  if (score < baseCooledBonus) return -1;

  if (pMask !== 0) {
    for (let i = 0; i < pSlots; i++) sideMasks[i] = basePowerMasks[i];
    traceSourcesNoReach(model, model.reactors, sideMasks, pMask);
    score += scoreMasksFast(sideMasks, pSlots);
  } else {
    score += basePowerScore;
  }

  if (cMask !== 0) {
    for (let i = 0; i < cSlots; i++) sideMasks[i] = baseCoolantMasks[i];
    traceSourcesNoReach(model, model.coolants, sideMasks, cMask);
    score += scoreMasksFast(sideMasks, cSlots);
  } else {
    score += baseCoolantScore;
  }

  return score;
}

/**
 * Scores a routing model.
 * @param {object} model - from buildRoutingModel
 * @returns {{ score: number, reactorCooled: boolean, powerSides: Int8Array, coolantSides: Int8Array }}
 */
export function scoreRoutingModel(model) {
  const numSystems = model.topo.numSystems;
  const cooling = traceCoolingStatus(model);
  const reactorCooled = cooling.allCooled;
  const powerSides = new Int8Array(numSystems);
  const coolantSides = new Int8Array(numSystems);
  let score = cooling.cooledBonus;

  const pSlots = traceSources(model, model.reactors, powerMasks);
  for (let s = 0; s < numSystems; s++) {
    powerSides[s] = tierFor(powerMasks, pSlots, s);
    score += tierScore(powerSides[s]);
  }
  const cSlots = traceSources(model, model.coolants, sideMasks);
  for (let s = 0; s < numSystems; s++) {
    coolantSides[s] = tierFor(sideMasks, cSlots, s);
    score += tierScore(coolantSides[s]);
  }
  return { score, reactorCooled, powerSides, coolantSides };
}

/**
 * Convenience evaluation of a grid. Sides are returned as plain objects keyed by subsystem key.
 * @param {object} grid
 * @returns {{ score: number, reactorCooled: boolean, powerSides: object, coolantSides: object }}
 */
export function evaluateGridRouting(grid) {
  const model = buildRoutingModel(grid);
  const res = scoreRoutingModel(model);
  const powerSides = {};
  const coolantSides = {};
  model.topo.subsystemNodes.forEach((key, i) => {
    powerSides[key] = res.powerSides[i];
    coolantSides[key] = res.coolantSides[i];
  });
  return { score: res.score, reactorCooled: res.reactorCooled, powerSides, coolantSides };
}

/**
 * Routing score the grid would have if every healthy rotatable tile sat at its default orientation
 * (same broken / EMP state). Used as the "good enough" reference. Pure.
 * @param {object} grid
 * @returns {number}
 */
export function computeDefaultLayoutScore(grid) {
  const model = buildRoutingModel(grid);
  const { ports, typeCode, candidates } = model;
  const { DEFAULT_TYPE, DEFAULT_ORI } = model.defaults;
  for (let k = 0; k < candidates.length; k++) {
    const idx = candidates[k];
    if (DEFAULT_TYPE[idx] === typeCode[idx] && DEFAULT_ORI[idx] >= 0) {
      ports[idx] = PORT_TABLE[typeCode[idx]][DEFAULT_ORI[idx]];
    }
  }
  return scoreFast(model);
}

/**
 * Finds the best strictly-improving reroute: a single tile rotation, else a pair of 4-adjacent
 * tile rotations (both tiles change). Returns null when nothing improves the routing score.
 * Pure: the grid is never mutated.
 *
 * @param {object} grid
 * @param {{ allowPairs?: boolean, pairRadius?: number|null, maxPairEvaluations?: number }} [options]
 * @returns {null | { moves: Array<{ row: number, col: number, orientation: number }>, fromScore: number, toScore: number }}
 */
export function findBestRerouteMove(
  grid,
  {
    allowPairs = true,
    pairRadius = null,
    maxPairEvaluations = pairRadius != null ? 200 : Infinity,
  } = {}
) {
  const model = buildRoutingModel(grid);
  const { topo, ports, nominal, typeCode, orient, candidates, damagedIndices } = model;
  const {
    cols,
    cells,
    NBR,
    EXIT_START,
    EXIT_BIT_ARR,
    isCandidateBuf,
    pReach,
    cReach,
    coolReach,
    adjPReach,
    adjCReach,
    adjCoolReach,
    distBuf,
    activeMask,
  } = topo;
  const { DEFAULT_TYPE, DEFAULT_ORI } = model.defaults;

  // Baseline evaluation + per-cell slot reachability masks for exact BFS pruning
  pReach.fill(0);
  cReach.fill(0);
  coolReach.fill(0);
  const baseCool = traceCoolingStatus(model, coolReach);
  const baseCoolingFlags = baseCool.coolingFlags;
  const baseCooledBonus = baseCool.cooledBonus;
  const pSlots = traceSources(model, model.reactors, basePowerMasks, pReach);
  let basePowerScore = 0;
  for (let s = 0; s < topo.numSystems; s++) basePowerScore += tierScore(tierFor(basePowerMasks, pSlots, s));
  const cSlots = traceSources(model, model.coolants, baseCoolantMasks, cReach);
  let baseCoolantScore = 0;
  for (let s = 0; s < topo.numSystems; s++) baseCoolantScore += tierScore(tierFor(baseCoolantMasks, cSlots, s));
  const fromScore = baseCooledBonus + basePowerScore + baseCoolantScore;

  // Precompute per-cell bitmask of neighbor directions that have an active inward port or an external exit.
  // Score is monotone in active edges, so an orientation only helps if it adds >= 1 active edge
  // AND gives the conduit >= 2 active edges (dead-end stubs cannot bridge flow).
  for (let i = 0; i < cells; i++) {
    let pr = pReach[i];
    let cr = cReach[i];
    let kr = coolReach[i];
    let am = 0;
    const nBase = i * 4;
    for (let d = 0; d < 4; d++) {
      const n = NBR[nBase + d];
      if (n >= 0) {
        pr |= pReach[n];
        cr |= cReach[n];
        kr |= coolReach[n];
        if (nominal[n] && (ports[n] & (1 << OPP[d]))) {
          am |= (1 << d);
        }
      }
    }
    const eEnd = EXIT_START[i + 1];
    for (let e = EXIT_START[i]; e < eEnd; e++) {
      am |= EXIT_BIT_ARR[e];
    }
    adjPReach[i] = pr;
    adjCReach[i] = cr;
    adjCoolReach[i] = kr;
    activeMask[i] = am;
  }

  // 4-bit popcount table (0..15)
  const POP4 = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];

  isCandidateBuf.fill(0);
  for (let k = 0; k < candidates.length; k++) isCandidateBuf[candidates[k]] = 1;

  const matchesDefault = (idx, ori) => (
    DEFAULT_TYPE[idx] === typeCode[idx] && DEFAULT_ORI[idx] === ori ? 1 : 0
  );

  let bestScore = fromScore;
  let bestDefaults = -1;
  let bestA = -1; let bestOriA = 0; let bestB = -1; let bestOriB = 0;

  // 1. Single moves (candidates are in row-major order).
  for (let k = 0; k < candidates.length; k++) {
    const idx = candidates[k];
    const pMask = adjPReach[idx];
    const cMask = adjCReach[idx];
    const rMask = adjCoolReach[idx];
    if (pMask === 0 && cMask === 0 && rMask === 0) continue;
    const am = activeMask[idx];
    if (POP4[am] < 2) continue;
    const code = typeCode[idx];
    const cur = orient[idx];
    const original = ports[idx];
    const table = PORT_TABLE[code];
    const count = ORI_COUNT[code];
    const idxP = pReach[idx];
    const idxC = cReach[idx];
    const idxR = coolReach[idx];
    const nBase = idx * 4;
    let exitMask = 0;
    const eEnd = EXIT_START[idx + 1];
    for (let e = EXIT_START[idx]; e < eEnd; e++) exitMask |= EXIT_BIT_ARR[e];
    for (let o = 0; o < count; o++) {
      if (o === cur) continue;
      const nextP = table[o];
      const nextLive = nextP & am;
      if (POP4[nextLive] < 2) continue;
      const added = (nextP & ~original) & am;
      if (added === 0) continue;
      const removed = (original & ~nextP) & am;

      // Exact per-slot pruning:
      // - Adding edge d only affects slot S if idx and nbr[d] have DIFFERENT S-membership (or d is an exit on S).
      // - Removing edge d only affects slot S if idx was in S (and nbr[d] was in S, or d was an exit).
      let pNeed = ((added | removed) & exitMask) ? idxP : 0;
      let cNeed = ((added | removed) & exitMask) ? idxC : 0;
      let rNeed = 0;
      for (let d = 0; d < 4; d++) {
        const bit = 1 << d;
        if (added & bit) {
          const n = NBR[nBase + d];
          if (n >= 0) {
            pNeed |= (idxP ^ pReach[n]);
            cNeed |= (idxC ^ cReach[n]);
            rNeed |= (idxR ^ coolReach[n]);
          }
        } else if (removed & bit) {
          const n = NBR[nBase + d];
          if (n >= 0) {
            pNeed |= (idxP & pReach[n]);
            cNeed |= (idxC & cReach[n]);
            rNeed |= (idxR & coolReach[n]);
          }
        }
      }
      if (pNeed === 0 && cNeed === 0 && rNeed === 0) continue;

      ports[idx] = nextP;
      const sc = scoreFastMasked(
        model, pNeed, cNeed, rNeed, baseCoolingFlags, baseCooledBonus, basePowerScore, baseCoolantScore, pSlots, cSlots
      );
      if (sc > bestScore) {
        bestScore = sc; bestDefaults = matchesDefault(idx, o);
        bestA = idx; bestOriA = o; bestB = -1;
      } else if (sc === bestScore && bestA >= 0 && bestB < 0) {
        const df = matchesDefault(idx, o);
        if (df > bestDefaults) {
          bestDefaults = df; bestA = idx; bestOriA = o;
        }
      }
    }
    ports[idx] = original;
  }

  // 2. Adjacent pair moves only if no single move improved.
  const evalCap = Number.isFinite(maxPairEvaluations) ? Math.max(0, maxPairEvaluations) : Infinity;
  if (bestA < 0 && allowPairs && evalCap > 0) {
    let useRadius = false;
    let radius = 0;
    if (pairRadius != null && damagedIndices && damagedIndices.length > 0) {
      useRadius = true;
      radius = Math.max(0, pairRadius);
      distBuf.fill(127);
      for (let k = 0; k < candidates.length; k++) {
        const idx = candidates[k];
        const r = Math.floor(idx / cols);
        const c = idx % cols;
        let minD = 127;
        for (let di = 0; di < damagedIndices.length; di++) {
          const dIdx = damagedIndices[di];
          const dr = Math.floor(dIdx / cols);
          const dc = dIdx % cols;
          const d = Math.abs(r - dr) + Math.abs(c - dc);
          if (d < minD) minD = d;
        }
        distBuf[idx] = minD;
      }
    }

    let pairEvalCount = 0;
    const minDistStart = useRadius ? 0 : 0;
    const maxDistEnd = useRadius ? radius : 0;

    pairSearch: for (let targetDist = minDistStart; targetDist <= maxDistEnd; targetDist++) {
      for (let k = 0; k < candidates.length; k++) {
        const a = candidates[k];
        const codeA = typeCode[a];
        const curA = orient[a];
        const origA = ports[a];
        const tableA = PORT_TABLE[codeA];
        const countA = ORI_COUNT[codeA];
        const col = a % cols;
        for (let side = 0; side < 2; side++) {
          const b = side === 0 ? (col < cols - 1 ? a + 1 : -1) : (a + cols < cells ? a + cols : -1);
          if (b < 0 || !isCandidateBuf[b]) continue;
          if (useRadius) {
            const pd = distBuf[a] < distBuf[b] ? distBuf[a] : distBuf[b];
            if (pd !== targetDist) continue;
          }
          const pMask = adjPReach[a] | adjPReach[b];
          const cMask = adjCReach[a] | adjCReach[b];
          const rMask = adjCoolReach[a] | adjCoolReach[b];
          if (pMask === 0 && cMask === 0 && rMask === 0) continue;
          const eA = side === 0 ? E : S;
          const eB = side === 0 ? W : N;
          const origB = ports[b];
          const origConn = Boolean((origA & eA) && (origB & eB));
          const amA = activeMask[a] & ~eA;
          const amB = activeMask[b] & ~eB;
          if (POP4[amA | eA] < 2 || POP4[amB | eB] < 2) continue;
          const codeB = typeCode[b];
          const curB = orient[b];
          const tableB = PORT_TABLE[codeB];
          const countB = ORI_COUNT[codeB];
          const idxPA = pReach[a]; const idxCA = cReach[a]; const idxRA = coolReach[a];
          const idxPB = pReach[b]; const idxCB = cReach[b]; const idxRB = coolReach[b];
          const nBaseA = a * 4;
          const nBaseB = b * 4;
          let exitMaskA = 0;
          for (let e = EXIT_START[a]; e < EXIT_START[a + 1]; e++) exitMaskA |= EXIT_BIT_ARR[e];
          let exitMaskB = 0;
          for (let e = EXIT_START[b]; e < EXIT_START[b + 1]; e++) exitMaskB |= EXIT_BIT_ARR[e];
          for (let oa = 0; oa < countA; oa++) {
            if (oa === curA) continue;
            const pA = tableA[oa];
            const liveA = (pA & amA) | (pA & eA);
            if (POP4[liveA] < 2) continue;
            ports[a] = pA;
            for (let ob = 0; ob < countB; ob++) {
              if (ob === curB) continue;
              const pB = tableB[ob];
              const newConn = Boolean((pA & eA) && (pB & eB));
              // Skip non-interacting combos (neither connected before nor now), and skip dead-end stubs
              if (!origConn && !newConn) continue;
              const liveB = (pB & amB) | (newConn ? eB : 0);
              if (POP4[liveB] < 2) continue;
              if (newConn && POP4[(pA & amA) | eA] < 2) continue;
              if (!newConn && POP4[pA & amA] < 2 && POP4[pB & amB] < 2) continue;
              if (pairEvalCount >= evalCap) {
                ports[b] = origB;
                ports[a] = origA;
                break pairSearch;
              }
              const addedA = (pA & ~origA) & amA;
              const addedB = (pB & ~origB) & amB;
              const removedA = (origA & ~pA) & amA;
              const removedB = (origB & ~pB) & amB;
              let pNeed = ((addedA | removedA) & exitMaskA) ? idxPA : 0;
              let cNeed = ((addedA | removedA) & exitMaskA) ? idxCA : 0;
              let rNeed = 0;
              if ((addedB | removedB) & exitMaskB) { pNeed |= idxPB; cNeed |= idxCB; }
              if (origConn && !newConn) {
                pNeed |= (idxPA & idxPB);
                cNeed |= (idxCA & idxCB);
                rNeed |= (idxRA & idxRB);
              } else if (!origConn && newConn) {
                pNeed |= (idxPA ^ idxPB);
                cNeed |= (idxCA ^ idxCB);
                rNeed |= (idxRA ^ idxRB);
              }
              for (let d = 0; d < 4; d++) {
                const bit = 1 << d;
                if (addedA & bit) {
                  const n = NBR[nBaseA + d];
                  if (n >= 0) { pNeed |= (idxPA ^ pReach[n]); cNeed |= (idxCA ^ cReach[n]); rNeed |= (idxRA ^ coolReach[n]); }
                } else if (removedA & bit) {
                  const n = NBR[nBaseA + d];
                  if (n >= 0) { pNeed |= (idxPA & pReach[n]); cNeed |= (idxCA & cReach[n]); rNeed |= (idxRA & coolReach[n]); }
                }
                if (addedB & bit) {
                  const n = NBR[nBaseB + d];
                  if (n >= 0) { pNeed |= (idxPB ^ pReach[n]); cNeed |= (idxCB ^ cReach[n]); rNeed |= (idxRB ^ coolReach[n]); }
                } else if (removedB & bit) {
                  const n = NBR[nBaseB + d];
                  if (n >= 0) { pNeed |= (idxPB & pReach[n]); cNeed |= (idxCB & cReach[n]); rNeed |= (idxRB & coolReach[n]); }
                }
              }
              if (pNeed === 0 && cNeed === 0 && rNeed === 0) continue;
              ports[b] = pB;
              pairEvalCount++;
              const sc = scoreFastMasked(
                model, pNeed, cNeed, rNeed, baseCoolingFlags, baseCooledBonus, basePowerScore, baseCoolantScore, pSlots, cSlots
              );
              if (sc > bestScore) {
                bestScore = sc; bestDefaults = matchesDefault(a, oa) + matchesDefault(b, ob);
                bestA = a; bestOriA = oa; bestB = b; bestOriB = ob;
              } else if (sc === bestScore && bestA >= 0) {
                const df = matchesDefault(a, oa) + matchesDefault(b, ob);
                if (df > bestDefaults) {
                  bestDefaults = df;
                  bestA = a; bestOriA = oa; bestB = b; bestOriB = ob;
                }
              }
            }
          }
          ports[b] = origB;
        }
        ports[a] = origA;
      }
    }
  }

  if (bestA < 0) return null;

  const moves = [{
    row: Math.floor(bestA / cols),
    col: bestA % cols,
    orientation: bestOriA,
  }];
  if (bestB >= 0) {
    moves.push({
      row: Math.floor(bestB / cols),
      col: bestB % cols,
      orientation: bestOriB,
    });
  }
  return { moves, fromScore, toScore: bestScore };
}

/**
 * Cheap string signature of everything that affects routing: per-tile type, orientation,
 * status and EMP state. Used by the AI engineer to skip repeated fruitless searches.
 * @param {object} grid
 * @returns {string}
 */
export function computeGridSignature(grid) {
  const rows = grid?.rows || GRID_ROWS;
  const cols = grid?.cols || GRID_COLS;
  let sig = `${rows}x${cols}:`;
  for (let r = 0; r < rows; r++) {
    const row = grid.tiles[r];
    for (let c = 0; c < cols; c++) {
      const t = row[c];
      sig += t.type.charAt(0) + t.orientation + (t.status === 'nominal' ? 'n' : 'b') + (t.empTimer > 0 ? 'e' : '');
    }
  }
  const reactors = (grid.isDualGrid && Array.isArray(grid.reactorPositions)) ? grid.reactorPositions : [grid.reactorPos];
  const portTags = reactors.map(rp => grid.tiles[rp.row]?.[rp.col]?.coolantPort || '').filter(Boolean);
  return portTags.length > 0 ? `${sig}|${portTags.join(',')}` : sig;
}

