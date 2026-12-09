/**
 * Fast, pure routing evaluator and improve-only reroute search for both the 14x10 conduit grid
 * and the Dreadnought 21x11 dual joined conduit grid.
 *
 * The evaluator reproduces exactly the reachability semantics of
 * `ConduitGrid10x10.traceResourcePaths()` and `traceCoolantToReactor()` (see grid-10x10.js)
 * using typed arrays, Uint32 port bitmasks, and cached per-shape topology tables.
 * Nothing here mutates the grid that is passed in.
 */

import {
  GRID_ROWS,
  GRID_COLS,
  EXTERNAL_SYSTEMS,
  SUBSYSTEM_NODES,
  BATTLESTAR_EXTERNAL_SYSTEMS,
  BATTLESTAR_SUBSYSTEM_NODES,
  DEFAULT_GRID_LAYOUT,
  DREADNOUGHT_GRID_ROWS,
  DREADNOUGHT_GRID_COLS,
  DREADNOUGHT_EXTERNAL_SYSTEMS,
  DREADNOUGHT_SUBSYSTEM_NODES,
  DREADNOUGHT_GRID_LAYOUT,
  parseLayoutCell,
} from './grid-10x10.js';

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
  };
}

// Per-layout default type / orientation tables. Keyed by the layout array itself (WeakMap), so each
// grid's own `defaultLayout` (hand-drawn or randomly generated per match) is scored against its own
// baseline and the cache never outlives the layouts.
const LAYOUT_DEFAULTS = new WeakMap();

function getLayoutDefaults(topo, grid) {
  const isDual = topo.rows === DREADNOUGHT_GRID_ROWS && topo.cols === DREADNOUGHT_GRID_COLS;
  const layout = grid?.defaultLayout || (isDual ? DREADNOUGHT_GRID_LAYOUT : DEFAULT_GRID_LAYOUT);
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
  const isDual = Boolean(grid?.isDualGrid || (rows === DREADNOUGHT_GRID_ROWS && cols === DREADNOUGHT_GRID_COLS));
  // Fallbacks only apply to grid-like objects missing their own config; the Battlestar shares the
  // Yamato's dual 21x11 topology but has its own 11-system perimeter list.
  const isBattlestar = grid?.hullClass === 'battlestar';
  const ext = grid?.externalSystems || (isBattlestar ? BATTLESTAR_EXTERNAL_SYSTEMS : (isDual ? DREADNOUGHT_EXTERNAL_SYSTEMS : EXTERNAL_SYSTEMS));
  const disabledSet = grid?.disabledSystems instanceof Set ? grid.disabledSystems : null;
  const disabledKey = disabledSet && disabledSet.size > 0
    ? Array.from(disabledSet).sort().join(',')
    : '';
  const hullKey = grid?.hullClass || (isDual ? 'dreadnought' : 'default');
  const extKey = ext.map(s => s.key).join(',');
  const key = `${hullKey}:${rows}x${cols}:${extKey}:${disabledKey}`;
  let topo = TOPOLOGY_CACHE.get(key);
  if (!topo) {
    const nodes = grid?.subsystemNodes || (isBattlestar ? BATTLESTAR_SUBSYSTEM_NODES : (isDual ? DREADNOUGHT_SUBSYSTEM_NODES : ext.map(s => s.key)));
    topo = buildTopology(rows, cols, ext, nodes, disabledSet);
    TOPOLOGY_CACHE.set(key, topo);
  }
  return topo;
}

// Reusable 32-bit mask scratch arrays (supports up to 4 sources x 4 sides and 32 subsystems).
const sideMasks = new Uint32Array(16);
const powerMasks = new Uint32Array(16);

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
 * @param {object} grid - ConduitGrid10x10
 * @returns {object} model
 */
export function buildRoutingModel(grid) {
  const topo = getTopology(grid);
  const { rows, cols, cells } = topo;
  const ports = new Uint8Array(cells);
  const nominal = new Uint8Array(cells);
  const typeCode = new Uint8Array(cells);
  const orient = new Uint8Array(cells);
  const blocked = new Uint8Array(cells);
  const candidateList = [];

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const tile = grid.tiles[r][c];
      const code = TYPE_CODE[tile.type] ?? T_OTHER;
      typeCode[i] = code;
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
    candidates: Int16Array.from(candidateList),
    reactors,
    coolants,
    coolantPortBits,
    reactor: reactors[0],
    coolant: coolants[0],
    coolantPortBit: coolantPortBits[0],
  };
}

function traceSources(model, sources, outMasks) {
  const { topo, ports, nominal, blocked } = model;
  const { NBR, EXIT_START, EXIT_BIT_ARR, EXIT_SYS_ARR, seen, queue } = topo;
  const totalSlots = sources.length * 4;
  for (let i = 0; i < totalSlots; i++) outMasks[i] = 0;

  for (let si = 0; si < sources.length; si++) {
    const src = sources[si];
    if (!nominal[src]) continue;
    const srcPorts = ports[src];
    const baseSlot = si * 4;
    for (let d = 0; d < 4; d++) {
      if (!(srcPorts & (1 << d))) continue;
      const first = NBR[src * 4 + d];
      if (first < 0 || blocked[first] || !nominal[first] || !(ports[first] & (1 << OPP[d]))) continue;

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
        const eEnd = EXIT_START[cur + 1];
        for (let e = EXIT_START[cur]; e < eEnd; e++) {
          if (p & EXIT_BIT_ARR[e]) mask |= (1 << EXIT_SYS_ARR[e]);
        }
        for (let nd = 0; nd < 4; nd++) {
          if (!(p & (1 << nd))) continue;
          const n = NBR[cur * 4 + nd];
          if (n < 0 || blocked[n] || seen[n] === st || !nominal[n]) continue;
          if (ports[n] & (1 << OPP[nd])) {
            seen[n] = st;
            queue[tail++] = n;
          }
        }
      }
      outMasks[baseSlot + d] = mask >>> 0;
    }
  }
  return totalSlots;
}

function traceCoolingStatus(model) {
  const { topo, ports, nominal, blocked, reactors, coolants, coolantPortBits } = model;
  const { NBR, seen, queue } = topo;

  const nominalCoolants = [];
  for (let i = 0; i < coolants.length; i++) {
    if (nominal[coolants[i]]) nominalCoolants.push(coolants[i]);
  }

  let onlineCount = 0;
  let cooledCount = 0;

  for (let ri = 0; ri < reactors.length; ri++) {
    const reactor = reactors[ri];
    if (!nominal[reactor]) continue;
    onlineCount++;
    if (nominalCoolants.length === 0) continue;

    const coolantPortBit = coolantPortBits[ri] || 0;
    const st = nextStamp(topo);
    let head = 0;
    let tail = 0;
    for (let ci = 0; ci < nominalCoolants.length; ci++) {
      const cIdx = nominalCoolants[ci];
      seen[cIdx] = st;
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
            found = true;
            break;
          }
          continue;
        }
        if (blocked[n] || seen[n] === st || !nominal[n]) continue;
        if (ports[n] & (1 << OPP[d])) {
          seen[n] = st;
          queue[tail++] = n;
        }
      }
    }
    if (found) cooledCount++;
  }

  const allCooled = onlineCount > 0 && cooledCount === onlineCount;
  const cooledBonus = onlineCount === 0
    ? 0
    : (allCooled ? ROUTING_SCORE_COOLED : Math.floor((ROUTING_SCORE_COOLED * cooledCount) / onlineCount));
  return { allCooled, cooledBonus };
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

/** Number-only score used inside the search loops (no allocation). */
function scoreFast(model) {
  const numSystems = model.topo.numSystems;
  let score = traceCoolingStatus(model).cooledBonus;
  const pSlots = traceSources(model, model.reactors, sideMasks);
  for (let s = 0; s < numSystems; s++) score += tierScore(tierFor(sideMasks, pSlots, s));
  const cSlots = traceSources(model, model.coolants, sideMasks);
  for (let s = 0; s < numSystems; s++) score += tierScore(tierFor(sideMasks, cSlots, s));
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
 * @param {{ allowPairs?: boolean }} [options]
 * @returns {null | { moves: Array<{ row: number, col: number, orientation: number }>, fromScore: number, toScore: number }}
 */
export function findBestRerouteMove(grid, { allowPairs = true } = {}) {
  const model = buildRoutingModel(grid);
  const { topo, ports, typeCode, orient, candidates } = model;
  const { cols, cells, isCandidateBuf } = topo;
  const { DEFAULT_TYPE, DEFAULT_ORI } = model.defaults;
  const fromScore = scoreFast(model);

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
    const code = typeCode[idx];
    const cur = orient[idx];
    const original = ports[idx];
    const table = PORT_TABLE[code];
    const count = ORI_COUNT[code];
    for (let o = 0; o < count; o++) {
      if (o === cur) continue;
      ports[idx] = table[o];
      const sc = scoreFast(model);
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
  if (bestA < 0 && allowPairs) {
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
        const codeB = typeCode[b];
        const curB = orient[b];
        const origB = ports[b];
        const tableB = PORT_TABLE[codeB];
        const countB = ORI_COUNT[codeB];
        for (let oa = 0; oa < countA; oa++) {
          if (oa === curA) continue;
          ports[a] = tableA[oa];
          for (let ob = 0; ob < countB; ob++) {
            if (ob === curB) continue;
            ports[b] = tableB[ob];
            const sc = scoreFast(model);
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

