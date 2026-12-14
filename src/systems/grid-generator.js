/**
 * Seeded random Engineering power-conduit matrix generator (AGENTS.md Gotcha #88).
 *
 * Every match layout is built so that at turn 0 each active system has EXACTLY one power side and
 * EXACTLY one coolant side (with and without the capacitor module), while the rest of the matrix is
 * made of coherent "latent" networks that a player can open by rotating a few tiles.
 *
 * Phases (all on port masks N=1 E=2 S=4 W=8, converted to tile codes at the end):
 *  A. Port stubs: the free neighbour of each reactor / coolant is a straight "stub" facing its source.
 *  B. Live hubs: 2..4 hubs, each a reactor stub + coolant stub joined by a spine; every system hangs
 *     off exactly one hub tree (the only network that is live at turn 0).
 *  C. Latent secondary routes: one extra route per system from an unused stub or another hub's junction.
 *  D. Coherent latent fill: Prim-style regions over all remaining free cells, normalised to elbows / Ts.
 *  E. Greedy placement with a union-find invariant in both module worlds: no system may ever touch
 *     two distinct power tokens or two distinct coolant tokens. A latent tile whose design orientation
 *     would break that is placed "dormant" (rotated), one rotation away from opening a route.
 */
import {
  ConduitGrid,
  getDisabledSystemsForHull,
  getGridConfigForHull,
  parseLayoutCell,
  getTilePorts,
} from './conduit-grid.js';
import { canonicalHullKey, seedHullKey } from '../../shared/hulls/hull-registry.js';
import { createPrng, hashStr } from '../../public/js/asteroid-fracture.js';

const N = 1;
const E = 2;
const S = 4;
const W = 8;
const DIR_BITS = [N, E, S, W];
const DR = [-1, 0, 1, 0];
const DC = [0, 1, 0, -1];
const DIR_INDEX = { N: 0, E: 1, S: 2, W: 3 };

/** Cost multiplier for secondary routes that join an existing secondary network. */
export const CARVE_REUSE_DISCOUNT = 0.6;
/** Extra cost when a route continues straight through a non-stub cell (live routes zig-zag into elbows). */
const STRAIGHT_PENALTY = 5;
export const MAX_VERIFY_RETRIES = 8;
/** Internal attempts per generate call (same PRNG stream, so still deterministic). */
const MAX_GEN_ATTEMPTS = 16;
/** Probability that an eligible route cell receives a junction upgrade (dead extra port). */
export const JUNCTION_UPGRADE_CHANCE = 1.0;
/** Probability that a cell whose two missing ports are both dead becomes an X instead of a T. */
export const JUNCTION_CROSS_CHANCE = 0.35;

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
const STRAIGHT_MASKS = [N | S, E | W];
const ELBOW_MASKS = [N | E, E | S, S | W, W | N];
const T_MASKS = [N | E | S, E | S | W, S | W | N, W | N | E];

function maskToCode(mask) {
  if (CODE_BY_MASK[mask]) return CODE_BY_MASK[mask];
  return (mask & (N | S)) ? 'S0' : 'S1';
}

const popcount = (m) => ((m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1) + ((m >> 3) & 1));
const isStraightMask = (m) => m === (N | S) || m === (E | W);

function codeToMask(code) {
  const p = parseLayoutCell(code);
  if (p.type === 'void' || p.type === 'empty') return 0;
  let m = 0;
  for (const d of getTilePorts({ type: p.type, orientation: p.orientation, status: 'nominal' })) m |= DIR_BITS[DIR_INDEX[d]];
  return m;
}

function shuffle(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** Tiny binary min-heap on (dist, node). */
class MinHeap {
  constructor() { this.d = []; this.n = []; }
  get size() { return this.d.length; }
  clear() { this.d.length = 0; this.n.length = 0; }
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

/** Static (per hull) context shared by every attempt. */
function buildContext(hullClass) {
  const cfg = getGridConfigForHull(hullClass);
  const { rows, cols } = cfg;
  const base = cfg.layout;
  const cells = rows * cols;
  const disabled = new Set(getDisabledSystemsForHull(hullClass));
  const idx = (r, c) => r * cols + c;

  // 0 = free, 1 = protected (verbatim), 2 = reserved (latent only), 3 = source, 4 = void, 5 = bridge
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
  const capCells = new Set();
  for (const p of cfg.capacitorPositions) {
    const i = idx(p.row, p.col);
    capCells.add(i);
    if (kind[i] === 0) kind[i] = 2;
  }

  const NB = new Int32Array(cells * 4).fill(-1);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      for (let d = 0; d < 4; d++) {
        const nr = r + DR[d];
        const nc = c + DC[d];
        if (nr >= 0 && nr < rows && nc >= 0 && nc < cols) NB[idx(r, c) * 4 + d] = idx(nr, nc);
      }
    }
  }

  // Sources: index into reactor / coolant lists gives the token ordinal.
  const sources = [];
  const srcAt = new Int16Array(cells).fill(-1);
  cfg.reactorPositions.forEach((p, ord) => {
    srcAt[idx(p.row, p.col)] = sources.length;
    sources.push({ cell: idx(p.row, p.col), res: 0, ord });
  });
  cfg.coolantPositions.forEach((p, ord) => {
    srcAt[idx(p.row, p.col)] = sources.length;
    sources.push({ cell: idx(p.row, p.col), res: 1, ord });
  });

  const systems = cfg.externalSystems.filter(s => !disabled.has(s.key)).map((s, si) => ({
    key: s.key,
    side: DIR_INDEX[s.side],
    cells: s.cells.map(([r, c]) => idx(r, c)),
    index: si,
  }));
  // cellSys[i] = [{ s, dir }] systems for which cell i is a border cell
  const cellSys = Array.from({ length: cells }, () => []);
  for (const sys of systems) for (const ci of sys.cells) cellSys[ci].push({ s: sys.index, dir: sys.side });

  // border dirs of EVERY system (enabled or not): a port facing one of these always touches the system
  const borderDirs = new Uint8Array(cells);
  for (const sys of cfg.externalSystems) {
    for (const [r, c] of sys.cells) borderDirs[idx(r, c)] |= DIR_BITS[DIR_INDEX[sys.side]];
  }

  const fixedMask = new Uint8Array(cells);
  for (let i = 0; i < cells; i++) {
    const k = kind[i];
    if (k === 1 || k === 5) fixedMask[i] = codeToMask(base[(i / cols) | 0][i % cols]);
  }

  const sub = (i) => (cfg.isDualGrid ? ((i % cols) < cfg.bridgeCol ? 0 : 1) : 0);
  return {
    cfg, rows, cols, base, cells, kind, NB, sources, srcAt, systems, cellSys, fixedMask, capCells, sub, borderDirs,
    isDual: cfg.isDualGrid,
  };
}

const CTX_CACHE = new Map();
function getContext(hullClass) {
  const key = `${canonicalHullKey(hullClass)}`;
  let ctx = CTX_CACHE.get(key);
  if (!ctx) { ctx = buildContext(hullClass); CTX_CACHE.set(key, ctx); }
  return ctx;
}

/** One generation attempt. Returns null on failure. */
function attemptGenerate(ctx, rng, opts = {}) {
  const { cols, cells, kind, NB, sources, srcAt, systems, cellSys, fixedMask, capCells, isDual, sub, borderDirs } = ctx;
  const nsys = systems.length;

  const dm = new Uint8Array(cells); // design masks
  const isStub = new Uint8Array(cells);
  const stubInfo = new Array(cells).fill(null);
  const liveOwner = new Int8Array(cells).fill(-1);
  const isSec = new Uint8Array(cells);

  // ---- A. stubs ----
  for (const src of sources) {
    for (let d = 0; d < 4; d++) {
      const s = NB[src.cell * 4 + d];
      if (s < 0 || kind[s] !== 0 || isStub[s]) continue;
      isStub[s] = 1;
      dm[s] = (d & 1) ? (E | W) : (N | S);
      stubInfo[s] = { src, d, beyond: NB[s * 4 + d] };
    }
  }
  const stubUsable = (s) => {
    const b = stubInfo[s].beyond;
    return b >= 0 && kind[b] === 0 && !isStub[b];
  };

  // ---- B. hubs ----
  const rTok = [];
  const cTok = [];
  for (let s = 0; s < cells; s++) {
    if (!isStub[s] || !stubUsable(s)) continue;
    (stubInfo[s].src.res === 0 ? rTok : cTok).push(s);
  }
  shuffle(rTok, rng);
  const wantHubs = isDual ? 2 + Math.floor(rng() * 3) : 2 + Math.floor(rng() * 2);
  const hubs = [];
  const usedC = new Set();
  const hubSpecs = [];
  for (const rs of rTok) {
    const same = shuffle(cTok.filter(c => !usedC.has(c) && sub(c) === sub(rs)), rng);
    const other = shuffle(cTok.filter(c => !usedC.has(c) && sub(c) !== sub(rs)), rng);
    // prefer the coolant stub on the same side of its source: that spine hugs one edge and rarely walls off the rest
    const sameDir = same.filter(c => stubInfo[c].d === stubInfo[rs].d);
    hubSpecs.push({ rs, options: [...sameDir, ...same.filter(c => !sameDir.includes(c)), ...other] });
    // reserve nothing yet: spines are carved below and may fall back to another coolant token
  }
  const w = new Float64Array(cells);
  const dist = new Float64Array(cells * 4);
  const prevS = new Int32Array(cells * 4);
  const startIdx = new Int32Array(cells * 4);
  const heap = new MinHeap();
  const goalDir = new Int8Array(cells);
  const bridgeUsed = new Uint8Array(cells);

  /** Dijkstra on (cell, incoming dir). Returns { cells, dins, start, exitDir } or null. */
  const route = (starts, open, penalty) => {
    for (let i = 0; i < cells; i++) w[i] = 1 + rng() * 2;
    dist.fill(Infinity);
    prevS.fill(-1);
    startIdx.fill(-1);
    heap.clear();
    for (let k = 0; k < starts.length; k++) {
      const st = starts[k];
      if (!open[st.cell]) continue;
      const state = st.cell * 4 + st.indir;
      const c = st.cost + w[st.cell];
      if (c < dist[state]) { dist[state] = c; startIdx[state] = k; heap.push(c, state); }
    }
    let best = Infinity;
    let bestState = -1;
    while (heap.size > 0) {
      const state = heap.pop();
      const du = heap.popDist;
      if (du > dist[state]) continue;
      if (du >= best) break;
      const u = state >> 2;
      const din = state & 3;
      const gd = goalDir[u];
      if (gd >= 0 && kind[u] === 0) {
        const total = du + (gd === din ? penalty : 0);
        if (total < best) { best = total; bestState = state; }
      }
      const uBridge = kind[u] === 5;
      for (let d = 0; d < 4; d++) {
        if (d === ((din + 2) & 3)) continue;
        if (uBridge && d !== din) continue;
        const v = NB[u * 4 + d];
        if (v < 0) continue;
        const ov = open[v];
        if (!ov) continue;
        if (ov === 2 && (d & 1) === 0) continue;
        const cost = (ov === 2 ? 1 : w[v]) + ((d === din && !uBridge) ? penalty : 0);
        const ns = v * 4 + d;
        const nd = du + cost;
        if (nd < dist[ns]) { dist[ns] = nd; prevS[ns] = state; heap.push(nd, ns); }
      }
    }
    if (bestState < 0) return null;
    const chain = [];
    for (let s = bestState; s >= 0; s = prevS[s]) chain.push(s);
    chain.reverse();
    const rcells = chain.map(s => s >> 2);
    if (new Set(rcells).size !== rcells.length) return null;
    return {
      cells: rcells,
      dins: chain.map(s => s & 3),
      start: starts[startIdx[chain[0]]],
      exitDir: goalDir[rcells[rcells.length - 1]],
      cost: best,
    };
  };

  const applyRoute = (rt) => {
    const { start } = rt;
    if (start.ref >= 0 && kind[start.ref] === 0) dm[start.ref] |= DIR_BITS[start.indir];
    const k = rt.cells.length;
    for (let j = 0; j < k; j++) {
      const c = rt.cells[j];
      if (kind[c] !== 0) continue;
      dm[c] |= DIR_BITS[(rt.dins[j] + 2) & 3];
      if (j + 1 < k) dm[c] |= DIR_BITS[rt.dins[j + 1]];
    }
    const last = rt.cells[k - 1];
    if (kind[last] === 0) dm[last] |= DIR_BITS[rt.exitDir];
  };

  // open map for live routing
  const openLive = new Uint8Array(cells);
  for (let i = 0; i < cells; i++) {
    if (kind[i] === 0 && !isStub[i]) openLive[i] = 1;
    else if (kind[i] === 5) openLive[i] = 2;
  }
  const claim = (cell, h) => {
    liveOwner[cell] = h;
    openLive[cell] = 0;
    if (kind[cell] === 0 || kind[cell] === 5) hubs[h].cells.push(cell);
  };

  for (const spec of hubSpecs) {
    if (hubs.length >= wantHubs) break;
    const ri = stubInfo[spec.rs];
    for (const cs of spec.options) {
      if (usedC.has(cs)) continue;
      const ci = stubInfo[cs];
      goalDir.fill(-1);
      goalDir[ci.beyond] = (ci.d + 2) & 3;
      const rt = route([{ cell: ri.beyond, indir: ri.d, cost: 0, ref: spec.rs }], openLive, STRAIGHT_PENALTY);
      if (!rt) continue;
      const h = hubs.length;
      hubs.push({ rs: spec.rs, cs, cells: [] });
      usedC.add(cs);
      claim(spec.rs, h);
      claim(cs, h);
      applyRoute(rt);
      for (const c of rt.cells) claim(c, h);
      break;
    }
  }
  if (hubs.length < 2) return null;

  // Attach every active system to exactly one hub.
  const sysHub = new Int8Array(nsys).fill(-1);
  const sysOrder = shuffle(systems.map(s => s.index), rng);
  for (const si of sysOrder) {
    const sys = systems[si];
    let bestRt = null;
    let bestScore = Infinity;
    let bestHub = -1;
    let bestZero = -1;
    for (let h = 0; h < hubs.length; h++) {
      const bias = rng() * 3;
      // zero-length: an existing tree border cell that can take the exit port
      for (const c of sys.cells) {
        if (liveOwner[c] !== h || kind[c] !== 0 || isStub[c]) continue;
        const m = dm[c];
        if ((m & DIR_BITS[sys.side]) || popcount(m) > 2) continue;
        const sc = bias;
        if (sc < bestScore) { bestScore = sc; bestRt = null; bestHub = h; bestZero = c; }
      }
      goalDir.fill(-1);
      for (const c of sys.cells) if (openLive[c] === 1) goalDir[c] = sys.side;
      const starts = [];
      for (const t of hubs[h].cells) {
        if (kind[t] !== 0 || isStub[t] || popcount(dm[t]) > 2) continue;
        for (let d = 0; d < 4; d++) {
          if (dm[t] & DIR_BITS[d]) continue;
          const n = NB[t * 4 + d];
          if (n >= 0 && openLive[n] === 1) starts.push({ cell: n, indir: d, cost: 0, ref: t });
        }
      }
      if (starts.length === 0) continue;
      const rt = route(starts, openLive, STRAIGHT_PENALTY);
      if (rt && rt.cost + bias < bestScore) { bestScore = rt.cost + bias; bestRt = rt; bestHub = h; bestZero = -1; }
    }
    if (bestHub < 0) return null;
    sysHub[si] = bestHub;
    if (bestZero >= 0) {
      dm[bestZero] |= DIR_BITS[sys.side];
    } else {
      applyRoute(bestRt);
      for (const c of bestRt.cells) claim(c, bestHub);
    }
  }

  // ---- C. latent secondary routes ----
  const openSec = new Uint8Array(cells);
  for (let i = 0; i < cells; i++) if (kind[i] === 0 && !isStub[i] && liveOwner[i] < 0) openSec[i] = 1;
  for (const si of shuffle(systems.map(s => s.index), rng)) {
    const sys = systems[si];
    goalDir.fill(-1);
    let anyGoal = false;
    for (const c of sys.cells) if (openSec[c] === 1) { goalDir[c] = sys.side; anyGoal = true; }
    if (!anyGoal) continue;
    const starts = [];
    for (let t = 0; t < cells; t++) {
      if (kind[t] !== 0) continue;
      if (isStub[t]) {
        if (liveOwner[t] >= 0 || !stubUsable(t)) continue;
        const inf = stubInfo[t];
        if (openSec[inf.beyond] === 1) starts.push({ cell: inf.beyond, indir: inf.d, cost: rng() * 4, ref: t });
        continue;
      }
      const own = liveOwner[t];
      const isLiveJunction = own >= 0 && own !== sysHub[si] && popcount(dm[t]) === 2;
      const isSecJoin = isSec[t] && popcount(dm[t]) <= 2;
      if (!isLiveJunction && !isSecJoin) continue;
      for (let d = 0; d < 4; d++) {
        if (dm[t] & DIR_BITS[d]) continue;
        const n = NB[t * 4 + d];
        if (n < 0 || openSec[n] !== 1) continue;
        starts.push({ cell: n, indir: d, cost: isSecJoin ? rng() * 2 * CARVE_REUSE_DISCOUNT : rng() * 4, ref: t });
      }
    }
    if (starts.length === 0) continue;
    const rt = route(starts, openSec, STRAIGHT_PENALTY);
    if (!rt) continue;
    applyRoute(rt);
    for (const c of rt.cells) { isSec[c] = 1; openSec[c] = 0; }
  }

  // Live straights (not stubs) become Ts with a dead port facing a latent cell when possible.
  const isLatentCandidate = (c) => c >= 0 && (kind[c] === 0 || kind[c] === 2) && liveOwner[c] < 0 && !isStub[c];
  for (let t = 0; t < cells; t++) {
    if (liveOwner[t] < 0 || kind[t] !== 0 || isStub[t] || !isStraightMask(dm[t])) continue;
    const perp = (dm[t] & (N | S)) ? [1, 3] : [0, 2];
    shuffle(perp, rng);
    for (const d of perp) {
      const n = NB[t * 4 + d];
      if (n >= 0 && kind[n] === 0 && isLatentCandidate(n)) { dm[t] |= DIR_BITS[d]; break; }
    }
  }

  // ---- D. coherent latent fill ----
  const placed = new Uint8Array(cells); // latent cell already part of a region
  const unplacedList = [];
  for (let i = 0; i < cells; i++) {
    if (!isLatentCandidate(i)) continue;
    if (isSec[i]) placed[i] = 1;
    else unplacedList.push(i);
  }
  const frontier = [];
  const pushEdges = (u) => {
    for (let d = 0; d < 4; d++) {
      const v = NB[u * 4 + d];
      if (v >= 0 && isLatentCandidate(v) && !placed[v]) frontier.push(u * 4 + d);
    }
  };
  for (let i = 0; i < cells; i++) if (placed[i] && popcount(dm[i]) <= 2) pushEdges(i);
  let remaining = unplacedList.length;
  const takeSeed = () => {
    for (let tries = 0; tries < 8; tries++) {
      const c = unplacedList[Math.floor(rng() * unplacedList.length)];
      if (!placed[c]) return c;
    }
    for (const c of unplacedList) if (!placed[c]) return c;
    return -1;
  };
  while (remaining > 0) {
    if (frontier.length === 0) {
      const seed = takeSeed();
      if (seed < 0) break;
      placed[seed] = 1;
      remaining--;
      pushEdges(seed);
      continue;
    }
    const pick = Math.floor(rng() * frontier.length);
    const f = frontier[pick];
    frontier[pick] = frontier[frontier.length - 1];
    frontier.pop();
    const u = f >> 2;
    const d = f & 3;
    const v = NB[u * 4 + d];
    if (placed[v] || popcount(dm[u]) >= 3) continue;
    if (isStraightMask(dm[u] | DIR_BITS[d]) && rng() < 0.8) continue;
    dm[u] |= DIR_BITS[d];
    dm[v] |= DIR_BITS[(d + 2) & 3];
    placed[v] = 1;
    remaining--;
    pushEdges(v);
  }
  // normalise every latent cell to an elbow or T
  const facesLatent = (i, d) => {
    const n = NB[i * 4 + d];
    return n >= 0 && isLatentCandidate(n) ? 1 : 0;
  };
  const bestMask = (i, candidates) => {
    let bm = candidates[0];
    let bs = -1;
    for (const m of candidates) {
      let sc = rng() * 0.5;
      for (let d = 0; d < 4; d++) if ((m & DIR_BITS[d]) && facesLatent(i, d)) sc += 1;
      if (sc > bs) { bs = sc; bm = m; }
    }
    return bm;
  };
  for (let i = 0; i < cells; i++) {
    if (!isLatentCandidate(i)) continue;
    const m = dm[i];
    const deg = popcount(m);
    if (deg === 0) {
      dm[i] = bestMask(i, rng() < 0.65 ? ELBOW_MASKS : T_MASKS);
    } else if (deg === 1) {
      const d0 = DIR_BITS.findIndex(b => b === m);
      const pa = DIR_BITS[(d0 + 1) & 3];
      const pb = DIR_BITS[(d0 + 3) & 3];
      dm[i] = rng() < 0.3 ? (m | pa | pb) : bestMask(i, [m | pa, m | pb]);
    } else if (deg === 2 && isStraightMask(m)) {
      const perp = (m & (N | S)) ? [E, W] : [N, S];
      dm[i] = bestMask(i, [m | perp[0], m | perp[1]]);
    } else if (deg === 4) {
      dm[i] = bestMask(i, T_MASKS);
    }
  }

  // ---- E. greedy placement with the one-token-per-system invariant ----
  const makeWorld = () => ({
    parent: Int32Array.from({ length: cells }, (_, i) => i),
    cp: new Int32Array(cells),
    cc: new Int32Array(cells),
    ct: new Int32Array(cells),
    mask: new Uint8Array(cells),
    sp: new Int32Array(nsys),
    sc: new Int32Array(nsys),
  });
  const worldA = makeWorld();
  const worldB = makeWorld();
  const find = (wd, x) => {
    const p = wd.parent;
    while (p[x] !== x) { p[x] = p[p[x]]; x = p[x]; }
    return x;
  };
  const scratchRoots = [];
  const evalPlace = (wd, i, m, commit) => {
    let P = 0; let C = 0; let T = 0;
    scratchRoots.length = 0;
    for (let d = 0; d < 4; d++) {
      const bit = DIR_BITS[d];
      if (!(m & bit)) continue;
      const nb = NB[i * 4 + d];
      if (nb < 0) continue;
      const sidx = srcAt[nb];
      if (sidx >= 0) {
        const src = sources[sidx];
        const tok = 1 << (src.ord * 4 + ((d + 2) & 3));
        if (src.res === 0) P |= tok; else C |= tok;
        continue;
      }
      const nm = wd.mask[nb];
      if (nm && (nm & DIR_BITS[(d + 2) & 3])) {
        const r = find(wd, nb);
        if (scratchRoots.indexOf(r) < 0) {
          scratchRoots.push(r);
          P |= wd.cp[r]; C |= wd.cc[r]; T |= wd.ct[r];
        }
      }
    }
    for (const t of cellSys[i]) if (m & DIR_BITS[t.dir]) T |= 1 << t.s;
    for (let s = 0; T >> s; s++) {
      if (!((T >> s) & 1)) continue;
      const sp = wd.sp[s] | P;
      const sc = wd.sc[s] | C;
      if ((sp & (sp - 1)) !== 0 || (sc & (sc - 1)) !== 0) return false;
    }
    if (commit) {
      wd.mask[i] = m;
      wd.parent[i] = i;
      for (const r of scratchRoots) wd.parent[r] = i;
      wd.cp[i] = P; wd.cc[i] = C; wd.ct[i] = T;
      for (let s = 0; T >> s; s++) {
        if ((T >> s) & 1) { wd.sp[s] |= P; wd.sc[s] |= C; }
      }
    }
    return true;
  };
  const capInB = (i) => capCells.has(i);
  const place = (i, m) => {
    // World B: capacitor cells are fixed 4-way and already placed.
    const bFixed = capInB(i);
    if (!evalPlace(worldA, i, m, false)) return false;
    if (!bFixed && !evalPlace(worldB, i, m, false)) return false;
    evalPlace(worldA, i, m, true);
    if (!bFixed) evalPlace(worldB, i, m, true);
    return true;
  };

  const finalMask = new Uint8Array(cells);
  // fixed cells (capacitors first in world B so neighbours see them)
  for (const ci of capCells) {
    if (!evalPlace(worldB, ci, 15, true)) return null;
  }
  for (let i = 0; i < cells; i++) {
    if (kind[i] === 1 || kind[i] === 5) {
      finalMask[i] = fixedMask[i];
      if (!evalPlace(worldA, i, fixedMask[i], true)) return null;
      if (!capInB(i) && !evalPlace(worldB, i, fixedMask[i], true)) return null;
    }
  }
  // live cells must pass with their design masks
  for (let i = 0; i < cells; i++) {
    if (liveOwner[i] < 0 || kind[i] !== 0) continue;
    if (!place(i, dm[i])) return null;
    finalMask[i] = dm[i];
  }
  // stubs (unused) and latent cells, random order
  const dormant = new Set();
  const rest = [];
  for (let i = 0; i < cells; i++) {
    if (liveOwner[i] >= 0) continue;
    if (kind[i] === 0 || kind[i] === 2) rest.push(i);
  }
  shuffle(rest, rng);
  for (const i of rest) {
    const design = dm[i];
    let cands;
    if (isStub[i]) {
      cands = [design, design === (N | S) ? (E | W) : (N | S)];
    } else {
      const deg = popcount(design);
      const same = deg === 3 ? T_MASKS : (deg === 2 ? (isStraightMask(design) ? STRAIGHT_MASKS : ELBOW_MASKS) : ELBOW_MASKS);
      const sameOthers = shuffle(same.filter(m => m !== design), rng);
      const otherTypes = shuffle([...ELBOW_MASKS, ...T_MASKS].filter(m => m !== design && !same.includes(m)), rng);
      cands = [design, ...sameOthers, ...otherTypes];
    }
    let ok = false;
    for (const m of cands) {
      if (place(i, m)) { finalMask[i] = m; if (m !== design) dormant.add(i); ok = true; break; }
    }
    if (!ok) return null;
  }

  // ---- F. junction upgrade: extra ports that connect nothing (T / X tiles on route cells) ----
  const secondaryRoutes = new Set();
  for (let i = 0; i < cells; i++) if (isSec[i] && kind[i] === 0) secondaryRoutes.add(i);
  const junctions = new Set();
  if (opts.junctions !== false) {
    const isDeadPort = (u, d) => {
      if (borderDirs[u] & DIR_BITS[d]) return false;
      const v = NB[u * 4 + d];
      if (v < 0) return true;
      const k = kind[v];
      if (k === 4) return true;
      if (k === 3 || k === 5 || capCells.has(v)) return false;
      const vm = k === 1 ? fixedMask[v] : finalMask[v];
      return !(vm & DIR_BITS[(d + 2) & 3]);
    };
    const cand = [];
    for (let i = 0; i < cells; i++) {
      if (kind[i] !== 0 || isStub[i] || dormant.has(i)) continue;
      if (liveOwner[i] < 0 && !isSec[i]) continue;
      if (popcount(finalMask[i]) > 2) continue;
      cand.push(i);
    }
    shuffle(cand, rng);
    for (const u of cand) {
      if (rng() >= JUNCTION_UPGRADE_CHANCE) continue;
      const m = finalMask[u];
      const dead = [];
      for (let d = 0; d < 4; d++) if (!(m & DIR_BITS[d]) && isDeadPort(u, d)) dead.push(d);
      if (dead.length === 0) continue;
      if (dead.length === 2 && rng() < JUNCTION_CROSS_CHANCE) {
        finalMask[u] = 15;
      } else {
        finalMask[u] = m | DIR_BITS[dead[Math.floor(rng() * dead.length)]];
      }
      junctions.add(u);
    }
  }

  const carved = new Set();
  const stubs = new Set();
  const latent = new Set();
  for (let i = 0; i < cells; i++) {
    if (liveOwner[i] >= 0 && kind[i] === 0) carved.add(i);
    if (isStub[i]) stubs.add(i);
    else if (liveOwner[i] < 0 && (kind[i] === 0 || kind[i] === 2)) latent.add(i);
  }
  return { finalMask, carved, stubs, latent, dormant, junctions, secondaryRoutes };
}

/**
 * Generates a random layout plus metadata.
 * @returns {{ layout: string[][], carved: Set<number>, protectedCells: Set<number>, dormant: Set<number>,
 *   latent: Set<number>, stubs: Set<number>, junctions: Set<number>, secondaryRoutes: Set<number>,
 *   attempts: number, failed: boolean }}
 */
export function generateRandomGridLayoutDetailed(hullClass, seed, opts = {}) {
  const ctx = getContext(hullClass);
  const { rows, cols, cells, kind, base } = ctx;
  // D1: hash seed uses the legacy hull key so seeded layouts never change
  const rng = createPrng(hashStr(`${seed}:grid:${seedHullKey(hullClass)}`));

  let res = null;
  let attempts = 0;
  while (!res && attempts < MAX_GEN_ATTEMPTS) {
    attempts++;
    res = attemptGenerate(ctx, rng, opts);
  }

  const layout = Array.from({ length: rows }, () => new Array(cols));
  const carved = res ? res.carved : new Set();
  if (res) {
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const k = kind[i];
        if (k === 1 || k === 3 || k === 4 || k === 5) layout[r][c] = base[r][c];
        else layout[r][c] = maskToCode(res.finalMask[i]);
      }
    }
  } else {
    // Exhausted: hand back the stock layout (verifyGridLayout with exactSides rejects it upstream).
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) layout[r][c] = base[r][c];
  }

  const scramble = Math.max(0, Math.floor(opts.scramble || 0));
  if (scramble > 0 && res) {
    // D1: hash seed uses the legacy hull key so seeded layouts never change
    const srng = createPrng(hashStr(`${seed}:grid:${seedHullKey(hullClass)}:scramble`));
    const cand = [];
    for (const i of carved) {
      const code = layout[(i / cols) | 0][i % cols];
      if (code[0] === 'S' || code[0] === 'E' || code[0] === 'T') cand.push(i);
    }
    cand.sort((a, b) => a - b);
    shuffle(cand, srng);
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
  return {
    layout,
    carved,
    protectedCells,
    dormant: res ? res.dormant : new Set(),
    latent: res ? res.latent : new Set(),
    junctions: res ? res.junctions : new Set(),
    secondaryRoutes: res ? res.secondaryRoutes : new Set(),
    stubs: res ? res.stubs : new Set(),
    attempts,
    failed: !res,
  };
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
 * with and without the capacitor module. With `exactSides` every active system must have exactly 1 of each.
 */
export function verifyGridLayout(hullClass, layout, { exactSides = false } = {}) {
  for (const mods of [{}, { engineer: 'capacitor_batteries' }]) {
    const grid = new ConduitGrid(hullClass, mods, { layout });
    if (grid.defaultLayout !== layout) return false;
    const pm = grid.solvePowerFlow();
    if (!pm.reactorCooled) return false;
    const status = pm.reactorCoolingStatus;
    const list = Array.isArray(status) ? status : (status ? Object.values(status) : []);
    if (list.some(s => s && s.cooled === false)) return false;
    for (const sys of grid.externalSystems) {
      if (grid.disabledSystems.has(sys.key)) continue;
      const p = pm.powerSides?.[sys.key] ?? 0;
      const c = pm.coolantSides?.[sys.key] ?? 0;
      if (exactSides) {
        if (p !== 1 || c !== 1) return false;
      } else if (!(p >= 1) || !(c >= 1)) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Match layout: generate, verify (exactly 1 power + 1 coolant side per system), retry with derived
 * seeds, fall back to the hull default.
 * @returns {string[][]}
 */
export function createMatchGridLayout(hullClass, seed) {
  for (let n = 0; n <= MAX_VERIFY_RETRIES; n++) {
    const s = n === 0 ? seed : `${seed}:retry:${n}`;
    const layout = generateRandomGridLayout(hullClass, s);
    if (verifyGridLayout(hullClass, layout, { exactSides: true })) return layout;
  }
  return getGridConfigForHull(hullClass).layout;
}
