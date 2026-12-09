/**
 * Seeded random Engineering power-conduit matrix generator (AGENTS.md Gotcha #88).
 *
 * Keeps the hull's fixed pieces (reactors, coolants, reactor-coolant corridor, dual-grid bridge column),
 * carves one randomized shortest route from a power source and one from a coolant source to every active
 * perimeter system, then fills every other cell with random conduits. A union of required ports on a
 * cell only ever ADDS connectivity, so merged routes are always safe.
 */
import {
  ConduitGrid10x10,
  getDisabledSystemsForHull,
  getGridConfigForHull,
  parseLayoutCell,
} from '../systems/grid-10x10.js';
import { createPrng, hashStr } from '../../public/js/asteroid-fracture.js';

const N = 1;
const E = 2;
const S = 4;
const W = 8;
const DIR_BITS = [N, E, S, W];
const DR = [-1, 0, 1, 0];
const DC = [0, 1, 0, -1];
const DIR_INDEX = { N: 0, E: 1, S: 2, W: 3 };

/** Cost multiplier for cells already carved by an earlier route (routes branch into trunks). */
export const CARVE_REUSE_DISCOUNT = 0.3;
/** Extra start cost for sources in the other half of a dual grid. */
const FAR_SUBGRID_PENALTY = 40;
export const MAX_VERIFY_RETRIES = 8;

const CODE_BY_MASK = {
  [N | S]: 'S0',
  [E | W]: 'S1',
  [N | E]: 'E0',
  [E | S]: 'E1',
  [S | W]: 'E2',
  [W | N]: 'E3',
  [N | E | S]: 'T0',
  [E | S | W]: 'T1',
  [S | W | N]: 'T2',
  [W | N | E]: 'T3',
  [N | E | S | W]: 'X',
};

function maskToCode(mask) {
  if (CODE_BY_MASK[mask]) return CODE_BY_MASK[mask];
  // Single dead-end port (should not happen): straight along that axis.
  return (mask & (N | S)) ? 'S0' : 'S1';
}

function randomConduitCode(rng) {
  const t = rng();
  if (t < 0.25) return `S${Math.floor(rng() * 2)}`;
  if (t < 0.60) return `E${Math.floor(rng() * 4)}`;
  if (t < 0.90) return `T${Math.floor(rng() * 4)}`;
  return 'X';
}

/** Tiny binary min-heap on (dist, node). */
class MinHeap {
  constructor() { this.d = []; this.n = []; }
  get size() { return this.d.length; }
  push(dist, node) {
    const d = this.d; const n = this.n;
    let i = d.length;
    d.push(dist); n.push(node);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (d[p] <= dist) break;
      d[i] = d[p]; n[i] = n[p];
      i = p;
    }
    d[i] = dist; n[i] = node;
  }
  pop() {
    const d = this.d; const n = this.n;
    const topD = d[0]; const topN = n[0];
    const lastD = d.pop(); const lastN = n.pop();
    const len = d.length;
    if (len > 0) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= len) break;
        if (c + 1 < len && d[c + 1] < d[c]) c++;
        if (d[c] >= lastD) break;
        d[i] = d[c]; n[i] = n[c];
        i = c;
      }
      d[i] = lastD; n[i] = lastN;
    }
    this.popDist = topD;
    return topN;
  }
}

/**
 * Generates a random layout plus metadata.
 * @returns {{ layout: string[][], carved: Set<number>, protectedCells: Set<number> }}
 */
export function generateRandomGridLayoutDetailed(hullClass, seed, opts = {}) {
  const cfg = getGridConfigForHull(hullClass);
  const { rows, cols } = cfg;
  const base = cfg.layout;
  const cells = rows * cols;
  const rng = createPrng(hashStr(`${seed}:grid:${hullClass}`));
  const disabled = new Set(getDisabledSystemsForHull(hullClass));
  const idx = (r, c) => r * cols + c;

  // 0 = free, 1 = protected (verbatim), 2 = reserved (random fill, no routes), 3 = source, 4 = void, 5 = bridge
  const kind = new Uint8Array(cells);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const parsed = parseLayoutCell(base[r][c]);
      const i = idx(r, c);
      if (parsed.type === 'void') kind[i] = 4;
      else if (parsed.type === 'reactor' || parsed.type === 'coolant') kind[i] = 3;
    }
  }
  if (cfg.isDualGrid) {
    for (const col of [4, 16]) for (let r = 4; r <= 6; r++) kind[idx(r, col)] = 1;
    for (let r = 0; r < rows; r++) {
      const i = idx(r, cfg.bridgeCol);
      if (kind[i] !== 4) kind[i] = 5;
    }
  } else {
    for (let c = 4; c <= 9; c++) kind[idx(2, c)] = 1;
  }
  for (const p of cfg.capacitorPositions) {
    const i = idx(p.row, p.col);
    if (kind[i] === 0) kind[i] = 2;
  }

  const carved = new Set();
  const ports = new Uint8Array(cells);

  const systems = cfg.externalSystems.filter(s => !disabled.has(s.key));
  // Shuffle processing order (Fisher-Yates)
  for (let i = systems.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [systems[i], systems[j]] = [systems[j], systems[i]];
  }

  const dist = new Float64Array(cells);
  const prev = new Int16Array(cells);
  const startMask = new Uint8Array(cells);
  const weights = new Float64Array(cells);
  const heap = new MinHeap();

  const carveRoute = (sys, sources) => {
    for (let i = 0; i < cells; i++) weights[i] = 1 + rng() * 2;
    dist.fill(Infinity);
    prev.fill(-1);
    startMask.fill(0);
    heap.d.length = 0;
    heap.n.length = 0;
    const sysSub = cfg.isDualGrid
      ? (sys.cells.reduce((a, [, c]) => a + c, 0) / sys.cells.length < cfg.bridgeCol ? 0 : 1)
      : 0;
    for (const src of sources) {
      const srcSub = cfg.isDualGrid ? (src.col < cfg.bridgeCol ? 0 : 1) : 0;
      const penalty = srcSub === sysSub ? 0 : FAR_SUBGRID_PENALTY;
      for (let d = 0; d < 4; d++) {
        const nr = src.row + DR[d];
        const nc = src.col + DC[d];
        if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
        const ni = idx(nr, nc);
        if (kind[ni] !== 0) continue;
        const cost = penalty + weights[ni] * (carved.has(ni) ? CARVE_REUSE_DISCOUNT : 1);
        if (cost < dist[ni]) {
          dist[ni] = cost;
          startMask[ni] = DIR_BITS[(d + 2) % 4]; // port facing the source
          heap.push(cost, ni);
        }
      }
    }
    while (heap.size > 0) {
      const u = heap.pop();
      const du = heap.popDist;
      if (du > dist[u]) continue;
      const ur = (u / cols) | 0;
      const uc = u % cols;
      const uBridge = kind[u] === 5;
      for (let d = 0; d < 4; d++) {
        if (uBridge && (d === 0 || d === 2)) continue;
        const nr = ur + DR[d];
        const nc = uc + DC[d];
        if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
        const v = idx(nr, nc);
        const kv = kind[v];
        let cost;
        if (kv === 0) cost = weights[v] * (carved.has(v) ? CARVE_REUSE_DISCOUNT : 1);
        else if (kv === 5 && (d === 1 || d === 3)) cost = 1;
        else continue;
        const nd = du + cost;
        if (nd < dist[v]) {
          dist[v] = nd;
          prev[v] = u;
          heap.push(nd, v);
        }
      }
    }
    let best = -1;
    let bestD = Infinity;
    for (const [r, c] of sys.cells) {
      const i = idx(r, c);
      if (kind[i] === 0 && dist[i] < bestD) { bestD = dist[i]; best = i; }
    }
    if (best < 0) return false;
    // Walk back, adding ports.
    ports[best] |= DIR_BITS[DIR_INDEX[sys.side]];
    carved.add(best);
    let cur = best;
    for (;;) {
      const p = prev[cur];
      if (p < 0) {
        ports[cur] |= startMask[cur];
        break;
      }
      const cr = (cur / cols) | 0;
      const cc = cur % cols;
      const pr = (p / cols) | 0;
      const pc = p % cols;
      let d = 0;
      for (; d < 4; d++) if (cr + DR[d] === pr && cc + DC[d] === pc) break;
      if (kind[cur] === 0) {
        ports[cur] |= DIR_BITS[d];
        carved.add(cur);
      }
      if (kind[p] === 0) {
        ports[p] |= DIR_BITS[(d + 2) % 4];
        carved.add(p);
      }
      cur = p;
    }
    return true;
  };

  const powerSources = cfg.reactorPositions;
  const coolantSources = cfg.coolantPositions;
  for (const sys of systems) {
    carveRoute(sys, powerSources);
    carveRoute(sys, coolantSources);
  }

  const layout = Array.from({ length: rows }, () => new Array(cols));
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = idx(r, c);
      const k = kind[i];
      if (k === 1 || k === 3 || k === 4 || k === 5) layout[r][c] = base[r][c];
      else if (ports[i]) layout[r][c] = maskToCode(ports[i]);
      else layout[r][c] = randomConduitCode(rng);
    }
  }

  const scramble = Math.max(0, Math.floor(opts.scramble || 0));
  if (scramble > 0) {
    const srng = createPrng(hashStr(`${seed}:grid:${hullClass}:scramble`));
    const cand = [];
    for (const i of carved) {
      const code = layout[(i / cols) | 0][i % cols];
      if (code[0] === 'S' || code[0] === 'E' || code[0] === 'T') cand.push(i);
    }
    cand.sort((a, b) => a - b);
    for (let i = cand.length - 1; i > 0; i--) {
      const j = Math.floor(srng() * (i + 1));
      [cand[i], cand[j]] = [cand[j], cand[i]];
    }
    for (const i of cand.slice(0, scramble)) {
      const r = (i / cols) | 0;
      const c = i % cols;
      const code = layout[r][c];
      const n = code[0] === 'S' ? 2 : 4;
      const o = parseInt(code.slice(1), 10);
      const shift = 1 + Math.floor(srng() * (n - 1));
      layout[r][c] = `${code[0]}${(o + shift) % n}`;
    }
  }

  const protectedCells = new Set();
  for (let i = 0; i < cells; i++) if (kind[i] === 1 || kind[i] === 3 || kind[i] === 5) protectedCells.add(i);
  return { layout, carved, protectedCells };
}

/**
 * Pure, deterministic random layout (same format as DEFAULT_GRID_LAYOUT).
 * @param {string} hullClass
 * @param {string|number} seed
 * @param {{ scramble?: number }} [opts]
 * @returns {string[][]}
 */
export function generateRandomGridLayout(hullClass, seed, opts = {}) {
  return generateRandomGridLayoutDetailed(hullClass, seed, opts).layout;
}

/**
 * True when every active system has >= 1 power side and >= 1 coolant side and every reactor is cooled,
 * with and without the capacitor module.
 */
export function verifyGridLayout(hullClass, layout) {
  for (const mods of [{}, { engineer: 'capacitor_batteries' }]) {
    const grid = new ConduitGrid10x10(hullClass, mods, { layout });
    if (grid.defaultLayout !== layout) return false;
    const pm = grid.solvePowerFlow();
    if (!pm.reactorCooled) return false;
    const status = pm.reactorCoolingStatus;
    const list = Array.isArray(status) ? status : (status ? Object.values(status) : []);
    if (list.some(s => s && s.cooled === false)) return false;
    for (const sys of grid.externalSystems) {
      if (grid.disabledSystems.has(sys.key)) continue;
      if (!((pm.powerSides?.[sys.key] ?? 0) >= 1)) return false;
      if (!((pm.coolantSides?.[sys.key] ?? 0) >= 1)) return false;
    }
  }
  return true;
}

/**
 * Match layout: generate, verify, retry with derived seeds, fall back to the hull default.
 * @returns {string[][]}
 */
export function createMatchGridLayout(hullClass, seed) {
  for (let n = 0; n <= MAX_VERIFY_RETRIES; n++) {
    const s = n === 0 ? seed : `${seed}:retry:${n}`;
    const layout = generateRandomGridLayout(hullClass, s);
    if (verifyGridLayout(hullClass, layout)) return layout;
  }
  return getGridConfigForHull(hullClass).layout;
}
