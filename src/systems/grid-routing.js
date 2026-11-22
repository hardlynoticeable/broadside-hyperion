/**
 * Fast, pure routing evaluator and improve-only reroute search for the 14x10 conduit grid.
 *
 * The evaluator reproduces exactly the reachability semantics of
 * `ConduitGrid10x10.traceResourcePaths()` and `traceCoolantToReactor()` (see grid-10x10.js)
 * but uses typed arrays, port bitmasks and precomputed perimeter exits so one evaluation
 * costs microseconds instead of ~0.8 ms. Nothing here mutates the grid that is passed in.
 *
 * Routing score (higher is better):
 *   reactorCooled ? ROUTING_SCORE_COOLED : 0
 *   + for each of the 11 external systems and for each resource (power, coolant):
 *       0 reaching sides -> 0, 1 side -> ROUTING_TIER_ONE_SIDE, 2+ sides -> ROUTING_TIER_TWO_PLUS
 */

import {
  GRID_ROWS,
  GRID_COLS,
  EXTERNAL_SYSTEMS,
  SUBSYSTEM_NODES,
  DEFAULT_GRID_LAYOUT,
  parseLayoutCell,
} from './grid-10x10.js';

export const ROUTING_SCORE_COOLED = 100000;
export const ROUTING_TIER_ONE_SIDE = 700;
export const ROUTING_TIER_TWO_PLUS = 1000;

const CELLS = GRID_ROWS * GRID_COLS;
const NUM_SYSTEMS = EXTERNAL_SYSTEMS.length;

// Direction indices: 0 = N, 1 = E, 2 = S, 3 = W. Bit = 1 << index.
const DIR_INDEX = { N: 0, E: 1, S: 2, W: 3 };
const OPP = [2, 3, 0, 1];
const DR = [-1, 0, 1, 0];
const DC = [0, 1, 0, -1];

// Neighbour table: NBR[idx * 4 + d] -> neighbour index or -1.
const NBR = new Int16Array(CELLS * 4).fill(-1);
for (let r = 0; r < GRID_ROWS; r++) {
  for (let c = 0; c < GRID_COLS; c++) {
    for (let d = 0; d < 4; d++) {
      const nr = r + DR[d];
      const nc = c + DC[d];
      if (nr >= 0 && nr < GRID_ROWS && nc >= 0 && nc < GRID_COLS) {
        NBR[(r * GRID_COLS + c) * 4 + d] = nr * GRID_COLS + nc;
      }
    }
  }
}

// Perimeter exits per cell (CSR layout): exits for cell i are EXIT_BIT/EXIT_SYS[EXIT_START[i]..EXIT_START[i+1]).
const EXIT_START = new Int16Array(CELLS + 1);
const EXIT_BIT = [];
const EXIT_SYS = [];
{
  for (let i = 0; i < CELLS; i++) {
    EXIT_START[i] = EXIT_BIT.length;
    const r = Math.floor(i / GRID_COLS);
    const c = i % GRID_COLS;
    EXTERNAL_SYSTEMS.forEach((sys, sIdx) => {
      if (sys.cells.some(([cr, cc]) => cr === r && cc === c)) {
        EXIT_BIT.push(1 << DIR_INDEX[sys.side]);
        EXIT_SYS.push(sIdx);
      }
    });
  }
  EXIT_START[CELLS] = EXIT_BIT.length;
}
const EXIT_BIT_ARR = Uint8Array.from(EXIT_BIT);
const EXIT_SYS_ARR = Uint8Array.from(EXIT_SYS);

// Type codes
const T_OTHER = 0;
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

// Default orientation per cell (-1 if default layout cell type differs from the live type; resolved per model).
const DEFAULT_TYPE = new Uint8Array(CELLS);
const DEFAULT_ORI = new Int8Array(CELLS).fill(-1);
for (let r = 0; r < GRID_ROWS; r++) {
  for (let c = 0; c < GRID_COLS; c++) {
    const parsed = parseLayoutCell(DEFAULT_GRID_LAYOUT[r][c]);
    const code = TYPE_CODE[parsed.type] ?? T_OTHER;
    DEFAULT_TYPE[r * GRID_COLS + c] = code;
    if (code === T_STRAIGHT || code === T_ELBOW || code === T_TSPLIT) {
      DEFAULT_ORI[r * GRID_COLS + c] = normalizeOrientation(code, parsed.orientation);
    }
  }
}

// Scratch buffers (module-level, reused across evaluations).
const seen = new Int32Array(CELLS);
let stamp = 0;
const queue = new Int16Array(CELLS);
const sideMasks = new Int16Array(4);
const powerMasks = new Int16Array(4);

function nextStamp() {
  stamp++;
  if (stamp >= 2147483000) {
    seen.fill(0);
    stamp = 1;
  }
  return stamp;
}

/**
 * Builds a compact routing model from the grid's current tiles. The grid is only read.
 * @param {object} grid - ConduitGrid10x10
 * @returns {object} model
 */
export function buildRoutingModel(grid) {
  const ports = new Uint8Array(CELLS);
  const nominal = new Uint8Array(CELLS);
  const typeCode = new Uint8Array(CELLS);
  const orient = new Uint8Array(CELLS);
  const candidateList = [];

  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      const i = r * GRID_COLS + c;
      const tile = grid.tiles[r][c];
      const code = TYPE_CODE[tile.type] ?? T_OTHER;
      typeCode[i] = code;
      const isNominal = tile.status === 'nominal' && !(tile.empTimer && tile.empTimer > 0);
      nominal[i] = isNominal ? 1 : 0;
      if (!isNominal || code === T_OTHER) {
        // broken / EMP'd / empty: no ports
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

  const reactor = grid.reactorPos.row * GRID_COLS + grid.reactorPos.col;
  const coolant = grid.coolantPos.row * GRID_COLS + grid.coolantPos.col;
  const reactorTile = grid.tiles[grid.reactorPos.row][grid.reactorPos.col];
  let coolantPortBit = 0;
  if (reactorTile && reactorTile.coolantPort) {
    const di = DIR_INDEX[reactorTile.coolantPort];
    coolantPortBit = di === undefined ? 255 : (1 << di); // 255 never matches an entry bit
  }

  return {
    ports,
    nominal,
    typeCode,
    orient,
    candidates: Int16Array.from(candidateList),
    reactor,
    coolant,
    coolantPortBit,
  };
}

function traceSource(model, src, forbid, outMasks) {
  outMasks[0] = 0; outMasks[1] = 0; outMasks[2] = 0; outMasks[3] = 0;
  const { ports, nominal } = model;
  if (!nominal[src]) return;
  const srcPorts = ports[src];
  for (let d = 0; d < 4; d++) {
    if (!(srcPorts & (1 << d))) continue;
    const first = NBR[src * 4 + d];
    if (first < 0 || first === forbid || !nominal[first] || !(ports[first] & (1 << OPP[d]))) continue;

    const st = nextStamp();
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
        if (n < 0 || n === forbid || seen[n] === st || !nominal[n]) continue;
        if (ports[n] & (1 << OPP[nd])) {
          seen[n] = st;
          queue[tail++] = n;
        }
      }
    }
    outMasks[d] = mask;
  }
}

function traceCooled(model) {
  const { ports, nominal, reactor, coolant, coolantPortBit } = model;
  if (!nominal[coolant] || !nominal[reactor]) return false;
  const st = nextStamp();
  seen[coolant] = st;
  queue[0] = coolant;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const cur = queue[head++];
    const p = ports[cur];
    for (let d = 0; d < 4; d++) {
      if (!(p & (1 << d))) continue;
      const n = NBR[cur * 4 + d];
      if (n < 0) continue;
      if (n === reactor) {
        const entry = 1 << OPP[d];
        if ((coolantPortBit === 0 || entry === coolantPortBit) && (ports[reactor] & entry)) return true;
        continue;
      }
      if (seen[n] === st || !nominal[n]) continue;
      if (ports[n] & (1 << OPP[d])) {
        seen[n] = st;
        queue[tail++] = n;
      }
    }
  }
  return false;
}

function tierFor(masks, sys) {
  const bit = 1 << sys;
  const count = ((masks[0] & bit) ? 1 : 0) + ((masks[1] & bit) ? 1 : 0) +
    ((masks[2] & bit) ? 1 : 0) + ((masks[3] & bit) ? 1 : 0);
  return count;
}

function tierScore(count) {
  if (count <= 0) return 0;
  return count === 1 ? ROUTING_TIER_ONE_SIDE : ROUTING_TIER_TWO_PLUS;
}

/** Number-only score used inside the search loops (no allocation). */
function scoreFast(model) {
  let score = traceCooled(model) ? ROUTING_SCORE_COOLED : 0;
  traceSource(model, model.reactor, model.coolant, sideMasks);
  for (let s = 0; s < NUM_SYSTEMS; s++) score += tierScore(tierFor(sideMasks, s));
  traceSource(model, model.coolant, model.reactor, sideMasks);
  for (let s = 0; s < NUM_SYSTEMS; s++) score += tierScore(tierFor(sideMasks, s));
  return score;
}

/**
 * Scores a routing model.
 * @param {object} model - from buildRoutingModel
 * @returns {{ score: number, reactorCooled: boolean, powerSides: Int8Array, coolantSides: Int8Array }}
 */
export function scoreRoutingModel(model) {
  const reactorCooled = traceCooled(model);
  const powerSides = new Int8Array(NUM_SYSTEMS);
  const coolantSides = new Int8Array(NUM_SYSTEMS);
  let score = reactorCooled ? ROUTING_SCORE_COOLED : 0;

  traceSource(model, model.reactor, model.coolant, powerMasks);
  for (let s = 0; s < NUM_SYSTEMS; s++) {
    powerSides[s] = tierFor(powerMasks, s);
    score += tierScore(powerSides[s]);
  }
  traceSource(model, model.coolant, model.reactor, sideMasks);
  for (let s = 0; s < NUM_SYSTEMS; s++) {
    coolantSides[s] = tierFor(sideMasks, s);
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
  const res = scoreRoutingModel(buildRoutingModel(grid));
  const powerSides = {};
  const coolantSides = {};
  SUBSYSTEM_NODES.forEach((key, i) => {
    powerSides[key] = res.powerSides[i];
    coolantSides[key] = res.coolantSides[i];
  });
  return { score: res.score, reactorCooled: res.reactorCooled, powerSides, coolantSides };
}

/**
 * Routing score the grid would have if every healthy rotatable tile sat at its DEFAULT_GRID_LAYOUT
 * orientation (same broken / EMP state). Used as the "good enough" reference: a layout that already
 * scores at least this much needs no AI intervention. Pure.
 * @param {object} grid
 * @returns {number}
 */
export function computeDefaultLayoutScore(grid) {
  const model = buildRoutingModel(grid);
  const { ports, typeCode, candidates } = model;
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
 * Tie-break among equal scores: more moves landing on the DEFAULT_GRID_LAYOUT orientation,
 * then lowest row, col, orientation (deterministic scan order).
 *
 * @param {object} grid
 * @param {{ allowPairs?: boolean }} [options]
 * @returns {null | { moves: Array<{ row: number, col: number, orientation: number }>, fromScore: number, toScore: number }}
 */
export function findBestRerouteMove(grid, { allowPairs = true } = {}) {
  const model = buildRoutingModel(grid);
  const { ports, typeCode, orient, candidates } = model;
  const fromScore = scoreFast(model);

  const isCandidate = new Uint8Array(CELLS);
  for (let k = 0; k < candidates.length; k++) isCandidate[candidates[k]] = 1;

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
      const col = a % GRID_COLS;
      for (let side = 0; side < 2; side++) {
        const b = side === 0 ? (col < GRID_COLS - 1 ? a + 1 : -1) : (a + GRID_COLS < CELLS ? a + GRID_COLS : -1);
        if (b < 0 || !isCandidate[b]) continue;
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
    row: Math.floor(bestA / GRID_COLS),
    col: bestA % GRID_COLS,
    orientation: bestOriA,
  }];
  if (bestB >= 0) {
    moves.push({
      row: Math.floor(bestB / GRID_COLS),
      col: bestB % GRID_COLS,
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
  let sig = '';
  for (let r = 0; r < GRID_ROWS; r++) {
    const row = grid.tiles[r];
    for (let c = 0; c < GRID_COLS; c++) {
      const t = row[c];
      sig += t.type.charAt(0) + t.orientation + (t.status === 'nominal' ? 'n' : 'b') + (t.empTimer > 0 ? 'e' : '');
    }
  }
  const rt = grid.tiles[grid.reactorPos.row][grid.reactorPos.col];
  return rt && rt.coolantPort ? `${sig}|${rt.coolantPort}` : sig;
}

