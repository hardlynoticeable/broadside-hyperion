#!/usr/bin/env node
/**
 * Builds the Enterprise NX-01 hull (`public/js/nx01-model-data.js`) and the optimised saucer panel texture
 * (`public/textures/nx01-saucer-aztec.jpg`) from the sources the user downloaded. Offline tool: the game never
 * runs it and the 19 MB STL is not needed at runtime.
 *
 * Inputs (untrusted data, parsed only, never executed):
 *   <input.stl>   binary STL, 386,426 tris, accurate 3D-printing kit of the NX-01 (parts separated).
 *                 Raw frame: +X port, +Y aft (bow at -Y), +Z dorsal.
 *   --jpg <file>  1701A_Saucer.jpg (2252x2252 greyscale radial aztec panel map, TrekmeshesEU). Needs ImageMagick
 *                 `convert` for the JPEG decode / encode only (no JPEG codec in zero-dependency Node).
 *
 * Pipeline (zero-dependency pure Node apart from the optional `convert` call):
 *   1. parse + weld vertices, connected components report
 *   2. hidden-surface removal: z-buffer visibility from many directions drops interior kit parts (pegs, magnets,
 *      cavities); the visibility votes also give a consistent OUTWARD winding for every surviving triangle
 *   3. Garland-Heckbert QEM simplification (ported from build-galactica-model.mjs) to the hull budget
 *   4. 32 deg crease split, geometric region ids, per-corner UVs into one atlas
 *   5. Int16 + base64 encoding (nx01-model-data.js) and the aztec texture
 *
 * Frame: output is the three.js ship frame (+X bow, +Y PORT, +Z dorsal), metres, bow tip of the saucer to the aft
 * end of the nacelles = --length (225).
 *
 * Usage:
 *   node scripts/build-nx01-model.mjs <input.stl> --jpg <1701A_Saucer.jpg> [--out public/js/nx01-model-data.js]
 *        [--tex-out public/textures/nx01-saucer-aztec.jpg] [--tris 6500] [--length 225] [--crease 32]
 *        [--dump <dir>]   (debug: write simplified mesh JSON for preview renders)
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  NX01_ATLAS_W,
  NX01_ATLAS_H,
  NX01_SAUCER,
  NX01_NACELLE_AXIS,
  NX01_REGION,
  nx01DorsalPx,
  nx01VentralPx,
  nx01RimPx,
  nx01NacelleAngle,
  nx01NacellePx,
  nx01MiscPx,
  nx01ImpulsePx,
} from '../public/js/nx01-atlas.js';

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const IN_PATH = args[0] && !args[0].startsWith('--') ? args[0] : null;
const OUT_PATH = opt('--out', 'public/js/nx01-model-data.js');
const TEX_OUT = opt('--tex-out', 'public/textures/nx01-saucer-aztec.jpg');
const JPG_IN = opt('--jpg', null);
const TARGET_LENGTH_M = Number(opt('--length', 225));
const HULL_TARGET_TRIS = Number(opt('--tris', 6500));
const CREASE_DEG = Number(opt('--crease', 32));
const DUMP_DIR = opt('--dump', null);
const QEM_OPT_RADIUS = Number(opt('--qem-radius', 0.55));
const QEM_CREASE_COS = Math.cos((Number(opt('--qem-crease', 50)) * Math.PI) / 180);
const QEM_CREASE_MULT = Number(opt('--qem-crease-mult', 3));
const QEM_FLIP_DOT = Number(opt('--flip-dot', 0.5));
const QEM_MIN_Q = Number(opt('--min-q', 0.1));
const VIS_DIRS = Number(opt('--views', 96));

const log = (...a) => console.log(...a);

// ---------------------------------------------------------------------------
// 1. STL parse + weld + components
// ---------------------------------------------------------------------------

function parseStl(file) {
  const buf = fs.readFileSync(file);
  const n = buf.readUInt32LE(80);
  if (84 + n * 50 !== buf.length) throw new Error('not a binary STL of the expected size');
  const pos = new Float64Array(n * 9);
  for (let i = 0; i < n; i++) {
    const o = 84 + i * 50 + 12;
    for (let k = 0; k < 9; k++) pos[i * 9 + k] = buf.readFloatLE(o + k * 4);
  }
  return { n, pos };
}

function weld(stl, tol = 1e-3) {
  const map = new Map();
  const vp = [];
  const tris = [];
  const id = new Int32Array(stl.n * 3);
  for (let i = 0; i < stl.n * 3; i++) {
    const x = stl.pos[i * 3], y = stl.pos[i * 3 + 1], z = stl.pos[i * 3 + 2];
    const key = `${Math.round(x / tol)},${Math.round(y / tol)},${Math.round(z / tol)}`;
    let v = map.get(key);
    if (v === undefined) { v = vp.length / 3; map.set(key, v); vp.push(x, y, z); }
    id[i] = v;
  }
  for (let t = 0; t < stl.n; t++) {
    const a = id[t * 3], b = id[t * 3 + 1], c = id[t * 3 + 2];
    if (a === b || b === c || c === a) continue;
    tris.push(a, b, c);
  }
  return { pos: Float64Array.from(vp), tris: Int32Array.from(tris) };
}

function components(nv, tris) {
  const par = new Int32Array(nv).map((_, i) => i);
  const find = (a) => { while (par[a] !== a) { par[a] = par[par[a]]; a = par[a]; } return a; };
  for (let t = 0; t < tris.length / 3; t++) {
    const r = find(tris[t * 3]);
    par[find(tris[t * 3 + 1])] = r;
    par[find(tris[t * 3 + 2])] = find(r);
  }
  const comp = new Int32Array(tris.length / 3);
  const ids = new Map();
  for (let t = 0; t < comp.length; t++) {
    const r = find(tris[t * 3]);
    if (!ids.has(r)) ids.set(r, ids.size);
    comp[t] = ids.get(r);
  }
  return { comp, count: ids.size };
}

// ---------------------------------------------------------------------------
// 2. Frame transform, hidden-surface removal and outward orientation
// ---------------------------------------------------------------------------

/** Raw (x port, y aft, z up) -> ship three frame (x bow, y port, z dorsal), scaled so length = TARGET_LENGTH_M. */
function toShipFrame(pos) {
  let mnx = Infinity, mxx = -Infinity;
  for (let i = 0; i < pos.length; i += 3) { mnx = Math.min(mnx, -pos[i + 1]); mxx = Math.max(mxx, -pos[i + 1]); }
  const k = TARGET_LENGTH_M / (mxx - mnx);
  const DZ = -10.5; // rim plane of the saucer -> z = 0
  const out = new Float64Array(pos.length);
  for (let i = 0; i < pos.length; i += 3) {
    out[i] = -pos[i + 1] * k;
    out[i + 1] = pos[i] * k;
    out[i + 2] = pos[i + 2] * k + DZ;
  }
  // centre: x so the middle of the length is 0, y on the symmetry plane
  let cx = 0;
  let mn = Infinity, mx = -Infinity;
  for (let i = 0; i < out.length; i += 3) { mn = Math.min(mn, out[i]); mx = Math.max(mx, out[i]); }
  cx = (mn + mx) / 2;
  for (let i = 0; i < out.length; i += 3) out[i] -= cx;
  return { pos: out, k };
}

function fibonacciDirs(n) {
  const out = [];
  const ga = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const z = 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(Math.max(0, 1 - z * z));
    out.push([Math.cos(ga * i) * r, Math.sin(ga * i) * r, z]);
  }
  return out;
}

/**
 * Votes for every triangle: `front` when it is the front-most surface seen from its stored front side,
 * `back` when seen from behind. Returns Int16 vote arrays.
 */
function visibilityVotes(pos, tris, views, pxPerUnit, eps) {
  const nt = tris.length / 3;
  const nv = pos.length / 3;
  const front = new Int16Array(nt);
  const back = new Int16Array(nt);
  const sx = new Float64Array(nv), sy = new Float64Array(nv), sz = new Float64Array(nv);
  const fn = new Float64Array(nt * 3);
  for (let t = 0; t < nt; t++) {
    const a = tris[t * 3] * 3, b = tris[t * 3 + 1] * 3, c = tris[t * 3 + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    fn[t * 3] = nx / l; fn[t * 3 + 1] = ny / l; fn[t * 3 + 2] = nz / l;
  }
  for (const D of views) {
    // orthonormal basis (R, U, D)
    const up = Math.abs(D[2]) > 0.95 ? [1, 0, 0] : [0, 0, 1];
    let R = [up[1] * D[2] - up[2] * D[1], up[2] * D[0] - up[0] * D[2], up[0] * D[1] - up[1] * D[0]];
    const rl = Math.hypot(...R); R = R.map((v) => v / rl);
    const U = [D[1] * R[2] - D[2] * R[1], D[2] * R[0] - D[0] * R[2], D[0] * R[1] - D[1] * R[0]];
    let mnx = Infinity, mny = Infinity, mxx = -Infinity, mxy = -Infinity;
    for (let i = 0; i < nv; i++) {
      const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
      sx[i] = (x * R[0] + y * R[1] + z * R[2]) * pxPerUnit;
      sy[i] = (x * U[0] + y * U[1] + z * U[2]) * pxPerUnit;
      sz[i] = x * D[0] + y * D[1] + z * D[2];
      mnx = Math.min(mnx, sx[i]); mxx = Math.max(mxx, sx[i]);
      mny = Math.min(mny, sy[i]); mxy = Math.max(mxy, sy[i]);
    }
    const W = Math.ceil(mxx - mnx) + 3, H = Math.ceil(mxy - mny) + 3;
    for (let i = 0; i < nv; i++) { sx[i] -= mnx - 1; sy[i] -= mny - 1; }
    const zb = new Float32Array(W * H).fill(-1e9);
    for (let t = 0; t < nt; t++) {
      const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
      const x0 = Math.max(0, Math.floor(Math.min(sx[a], sx[b], sx[c]))), x1 = Math.min(W - 1, Math.ceil(Math.max(sx[a], sx[b], sx[c])));
      const y0 = Math.max(0, Math.floor(Math.min(sy[a], sy[b], sy[c]))), y1 = Math.min(H - 1, Math.ceil(Math.max(sy[a], sy[b], sy[c])));
      const den = (sy[b] - sy[c]) * (sx[a] - sx[c]) + (sx[c] - sx[b]) * (sy[a] - sy[c]);
      if (Math.abs(den) < 1e-12) continue;
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const px = x + 0.5, py = y + 0.5;
          const l1 = ((sy[b] - sy[c]) * (px - sx[c]) + (sx[c] - sx[b]) * (py - sy[c])) / den;
          const l2 = ((sy[c] - sy[a]) * (px - sx[c]) + (sx[a] - sx[c]) * (py - sy[c])) / den;
          const l3 = 1 - l1 - l2;
          if (l1 < -0.02 || l2 < -0.02 || l3 < -0.02) continue;
          const z = l1 * sz[a] + l2 * sz[b] + l3 * sz[c];
          const o = y * W + x;
          if (z > zb[o]) zb[o] = z;
        }
      }
    }
    for (let t = 0; t < nt; t++) {
      const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
      const cx = (sx[a] + sx[b] + sx[c]) / 3, cy = (sy[a] + sy[b] + sy[c]) / 3, cz = (sz[a] + sz[b] + sz[c]) / 3;
      const px = Math.min(W - 1, Math.max(0, Math.floor(cx))), py = Math.min(H - 1, Math.max(0, Math.floor(cy)));
      if (cz < zb[py * W + px] - eps) continue;
      const d = fn[t * 3] * D[0] + fn[t * 3 + 1] * D[1] + fn[t * 3 + 2] * D[2];
      if (d > 0.05) front[t]++;
      else if (d < -0.05) back[t]++;
    }
  }
  return { front, back };
}

/**
 * Keeps visible triangles (plus one vertex-ring of neighbours to close pinholes), orients each by its votes and
 * propagates orientation over shared edges to the unvoted ring.
 */
function cullAndOrient(pos, tris, votes) {
  const nt = tris.length / 3;
  const nv = pos.length / 3;
  const voted = new Uint8Array(nt);
  const flip = new Uint8Array(nt);
  const vVis = new Uint8Array(nv);
  for (let t = 0; t < nt; t++) {
    if (votes.front[t] + votes.back[t] > 0) {
      voted[t] = 1;
      flip[t] = votes.back[t] > votes.front[t] ? 1 : 0;
      for (let k = 0; k < 3; k++) vVis[tris[t * 3 + k]] = 1;
    }
  }
  const keep = new Uint8Array(nt);
  for (let t = 0; t < nt; t++) {
    if (voted[t] || vVis[tris[t * 3]] || vVis[tris[t * 3 + 1]] || vVis[tris[t * 3 + 2]]) keep[t] = 1;
  }
  // propagate orientation to unvoted kept triangles over shared edges
  const edge = new Map();
  const ek = (a, b) => a * nv + b;
  const dirOf = (t, k) => {
    const a = tris[t * 3 + k], b = tris[t * 3 + (k + 1) % 3];
    return flip[t] ? [b, a] : [a, b];
  };
  for (let t = 0; t < nt; t++) {
    if (!keep[t]) continue;
    for (let k = 0; k < 3; k++) {
      const a = tris[t * 3 + k], b = tris[t * 3 + (k + 1) % 3];
      const key = a < b ? ek(a, b) : ek(b, a);
      let arr = edge.get(key);
      if (!arr) { arr = []; edge.set(key, arr); }
      arr.push(t);
    }
  }
  const done = new Uint8Array(nt);
  const queue = [];
  for (let t = 0; t < nt; t++) if (keep[t] && voted[t]) { done[t] = 1; queue.push(t); }
  let head = 0;
  while (head < queue.length) {
    const t = queue[head++];
    for (let k = 0; k < 3; k++) {
      const [a, b] = dirOf(t, k);
      const key = a < b ? ek(a, b) : ek(b, a);
      for (const u of edge.get(key) || []) {
        if (done[u] || !keep[u]) continue;
        // neighbour must traverse the shared edge as b -> a (after its own flip)
        for (let j = 0; j < 3; j++) {
          const [c, d] = dirOf(u, j);
          if ((c === a && d === b)) { flip[u] ^= 1; break; }
        }
        done[u] = 1;
        queue.push(u);
      }
    }
  }
  const outTris = [];
  for (let t = 0; t < nt; t++) {
    if (!keep[t] || !done[t]) continue;
    const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
    if (flip[t]) outTris.push(a, c, b); else outTris.push(a, b, c);
  }
  return Int32Array.from(outTris);
}


/** Taubin (lambda|mu) smoothing: melts panel grooves / micro detail (< ~1 m) without shrinking the hull. Open-boundary vertices stay put. */
function taubinSmooth(pos, tris, iterations = 12, lambda = 0.5, mu = -0.53) {
  const nv = pos.length / 3;
  const nt = tris.length / 3;
  const deg = new Int32Array(nv + 1);
  const edges = new Map();
  const bnd = new Uint8Array(nv);
  const ek = (a, b) => (a < b ? a * nv + b : b * nv + a);
  for (let t = 0; t < nt; t++) {
    for (let k = 0; k < 3; k++) {
      const a = tris[t * 3 + k], b = tris[t * 3 + (k + 1) % 3];
      const key = ek(a, b);
      edges.set(key, (edges.get(key) || 0) + 1);
    }
  }
  const nbrs = Array.from({ length: nv }, () => []);
  for (const [key, c] of edges) {
    const a = Math.floor(key / nv), b = key - a * nv;
    nbrs[a].push(b); nbrs[b].push(a);
    if (c === 1) { bnd[a] = 1; bnd[b] = 1; }
  }
  void deg;
  let cur = Float64Array.from(pos);
  let nxt = new Float64Array(pos.length);
  for (let it = 0; it < iterations * 2; it++) {
    const f = it % 2 === 0 ? lambda : mu;
    for (let v = 0; v < nv; v++) {
      const nb = nbrs[v];
      if (bnd[v] || nb.length === 0) { nxt[v * 3] = cur[v * 3]; nxt[v * 3 + 1] = cur[v * 3 + 1]; nxt[v * 3 + 2] = cur[v * 3 + 2]; continue; }
      let ax = 0, ay = 0, az = 0;
      for (const n of nb) { ax += cur[n * 3]; ay += cur[n * 3 + 1]; az += cur[n * 3 + 2]; }
      ax /= nb.length; ay /= nb.length; az /= nb.length;
      nxt[v * 3] = cur[v * 3] + f * (ax - cur[v * 3]);
      nxt[v * 3 + 1] = cur[v * 3 + 1] + f * (ay - cur[v * 3 + 1]);
      nxt[v * 3 + 2] = cur[v * 3 + 2] + f * (az - cur[v * 3 + 2]);
    }
    const tmp = cur; cur = nxt; nxt = tmp;
  }
  return cur;
}

function compact(pos, tris) {
  const map = new Int32Array(pos.length / 3).fill(-1);
  const np = [];
  const nt = new Int32Array(tris.length);
  for (let i = 0; i < tris.length; i++) {
    const v = tris[i];
    if (map[v] < 0) { map[v] = np.length / 3; np.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]); }
    nt[i] = map[v];
  }
  return { pos: Float64Array.from(np), tris: nt };
}

class MinHeap {
  constructor() { this.data = []; }
  get size() { return this.data.length; }
  push(item) {
    const a = this.data;
    a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].cost <= a[i].cost) break;
      const tmp = a[p]; a[p] = a[i]; a[i] = tmp;
      i = p;
    }
  }
  pop() {
    const a = this.data;
    const top = a[0];
    const last = a.pop();
    if (a.length > 0) {
      a[0] = last;
      let i = 0;
      const n = a.length;
      while (true) {
        let best = i;
        const l = (i << 1) + 1;
        const r = l + 1;
        if (l < n && a[l].cost < a[best].cost) best = l;
        if (r < n && a[r].cost < a[best].cost) best = r;
        if (best === i) break;
        const tmp = a[i]; a[i] = a[best]; a[best] = tmp;
        i = best;
      }
    }
    return top;
  }
}

function addPlaneQuadric(q, offset, nx, ny, nz, d, weight) {
  q[offset + 0] += weight * nx * nx;
  q[offset + 1] += weight * nx * ny;
  q[offset + 2] += weight * nx * nz;
  q[offset + 3] += weight * nx * d;
  q[offset + 4] += weight * ny * ny;
  q[offset + 5] += weight * ny * nz;
  q[offset + 6] += weight * ny * d;
  q[offset + 7] += weight * nz * nz;
  q[offset + 8] += weight * nz * d;
  q[offset + 9] += weight * d * d;
}

function evalQuadric(q, off, x, y, z) {
  return (
    q[off + 0] * x * x +
    2 * q[off + 1] * x * y +
    2 * q[off + 2] * x * z +
    2 * q[off + 3] * x +
    q[off + 4] * y * y +
    2 * q[off + 5] * y * z +
    2 * q[off + 6] * y +
    q[off + 7] * z * z +
    2 * q[off + 8] * z +
    q[off + 9]
  );
}

function solveQuadricVertex(qSum, uPos, vPos) {
  const a00 = qSum[0], a01 = qSum[1], a02 = qSum[2], b0 = -qSum[3];
  const a11 = qSum[4], a12 = qSum[5], b1 = -qSum[6];
  const a22 = qSum[7], b2 = -qSum[8];

  const c00 = a11 * a22 - a12 * a12;
  const c01 = a02 * a12 - a01 * a22;
  const c02 = a01 * a12 - a02 * a11;
  const det = a00 * c00 + a01 * c01 + a02 * c02;

  const edgeLen = Math.hypot(vPos[0] - uPos[0], vPos[1] - uPos[1], vPos[2] - uPos[2]);
  const mid = [
    0.5 * (uPos[0] + vPos[0]),
    0.5 * (uPos[1] + vPos[1]),
    0.5 * (uPos[2] + vPos[2]),
  ];

  if (Math.abs(det) > 1e-10) {
    const c11 = a00 * a22 - a02 * a02;
    const c12 = a01 * a02 - a00 * a12;
    const c22 = a00 * a11 - a01 * a01;
    const x = (c00 * b0 + c01 * b1 + c02 * b2) / det;
    const y = (c01 * b0 + c11 * b1 + c12 * b2) / det;
    const z = (c02 * b0 + c12 * b1 + c22 * b2) / det;
    if (
      Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) &&
      Math.hypot(x - mid[0], y - mid[1], z - mid[2]) <= Math.max(edgeLen * QEM_OPT_RADIUS, 0.05)
    ) {
      return { p: [x, y, z], err: Math.max(0, evalQuadric(qSum, 0, x, y, z)) };
    }
  }

  let bestP = mid;
  let bestE = Math.max(0, evalQuadric(qSum, 0, mid[0], mid[1], mid[2]));
  for (const cand of [uPos, vPos]) {
    const e = Math.max(0, evalQuadric(qSum, 0, cand[0], cand[1], cand[2]));
    if (e < bestE) {
      bestE = e;
      bestP = cand;
    }
  }
  return { p: bestP, err: bestE };
}

function decimateQEM(srcPos, srcTris, srcTriMat, targetTris) {
  const nv = srcPos.length / 3;
  const nt = srcTris.length / 3;
  const vPos = Array.from({ length: nv }, (_, i) => [srcPos[i * 3], srcPos[i * 3 + 1], srcPos[i * 3 + 2]]);
  const vQ = new Float64Array(nv * 10);
  const vAlive = new Uint8Array(nv).fill(1);
  const vVer = new Int32Array(nv);
  const vTris = Array.from({ length: nv }, () => new Set());
  const cTris = new Int32Array(srcTris);
  const tAlive = new Uint8Array(nt).fill(1);
  const tMat = new Uint8Array(srcTriMat);
  const tArea = new Float64Array(nt);
  const tNorm = new Float64Array(nt * 3);
  const edgeTris = new Map();
  const edgeKey = (a, b) => (a < b ? a * nv + b : b * nv + a);

  for (let t = 0; t < nt; t++) {
    const i0 = cTris[t * 3], i1 = cTris[t * 3 + 1], i2 = cTris[t * 3 + 2];
    if (i0 === i1 || i1 === i2 || i2 === i0) { tAlive[t] = 0; continue; }
    vTris[i0].add(t); vTris[i1].add(t); vTris[i2].add(t);

    const p0 = vPos[i0], p1 = vPos[i1], p2 = vPos[i2];
    const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
    const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const area2 = Math.hypot(nx, ny, nz);
    if (area2 < 1e-12) {
      tAlive[t] = 0;
      vTris[i0].delete(t); vTris[i1].delete(t); vTris[i2].delete(t);
      continue;
    }
    nx /= area2; ny /= area2; nz /= area2;
    const area = 0.5 * area2;
    tArea[t] = area;
    tNorm[t * 3] = nx; tNorm[t * 3 + 1] = ny; tNorm[t * 3 + 2] = nz;
    const d = -(nx * p0[0] + ny * p0[1] + nz * p0[2]);
    addPlaneQuadric(vQ, i0 * 10, nx, ny, nz, d, area);
    addPlaneQuadric(vQ, i1 * 10, nx, ny, nz, d, area);
    addPlaneQuadric(vQ, i2 * 10, nx, ny, nz, d, area);

    for (const [ea, eb] of [[i0, i1], [i1, i2], [i2, i0]]) {
      const k = edgeKey(ea, eb);
      let arr = edgeTris.get(k);
      if (!arr) { arr = []; edgeTris.set(k, arr); }
      arr.push(t);
    }
  }

  for (const [k, inc] of edgeTris) {
    const a = Math.floor(k / nv);
    const b = k - a * nv;
    const isBoundary = inc.length === 1;
    let isSeam = false;
    if (inc.length >= 2) {
      const m0 = tMat[inc[0]];
      for (let i = 1; i < inc.length; i++) {
        if (tMat[inc[i]] !== m0) { isSeam = true; break; }
      }
    }
    let isCrease = false;
    if (inc.length === 2) {
      const dn = tNorm[inc[0] * 3] * tNorm[inc[1] * 3] + tNorm[inc[0] * 3 + 1] * tNorm[inc[1] * 3 + 1] + tNorm[inc[0] * 3 + 2] * tNorm[inc[1] * 3 + 2];
      isCrease = dn < QEM_CREASE_COS;
    }
    if (!isBoundary && !isSeam && !isCrease) continue;
    const pa = vPos[a], pb = vPos[b];
    const ex = pb[0] - pa[0], ey = pb[1] - pa[1], ez = pb[2] - pa[2];
    const elen = Math.hypot(ex, ey, ez);
    if (elen < 1e-10) continue;
    const mult = isSeam ? 40 : (isBoundary ? 8 : QEM_CREASE_MULT);
    for (const t of inc) {
      const nx = tNorm[t * 3], ny = tNorm[t * 3 + 1], nz = tNorm[t * 3 + 2];
      let px = ey * nz - ez * ny, py = ez * nx - ex * nz, pz = ex * ny - ey * nx;
      const plen = Math.hypot(px, py, pz);
      if (plen < 1e-10) continue;
      px /= plen; py /= plen; pz /= plen;
      const pd = -(px * pa[0] + py * pa[1] + pz * pa[2]);
      const w = mult * elen * Math.max(tArea[t], elen * elen * 0.25);
      addPlaneQuadric(vQ, a * 10, px, py, pz, pd, w);
      addPlaneQuadric(vQ, b * 10, px, py, pz, pd, w);
    }
  }

  const qSum = new Float64Array(10);
  const heap = new MinHeap();
  const evaluateEdge = (u, v) => {
    if (u === v || !vAlive[u] || !vAlive[v]) return null;
    const a = Math.min(u, v), b = Math.max(u, v);
    for (let k = 0; k < 10; k++) qSum[k] = vQ[a * 10 + k] + vQ[b * 10 + k];
    const { p, err } = solveQuadricVertex(qSum, vPos[a], vPos[b]);
    return { cost: err, u: a, v: b, vu: vVer[a], vv: vVer[b], p };
  };

  for (const k of edgeTris.keys()) {
    const a = Math.floor(k / nv);
    const b = k - a * nv;
    const item = evaluateEdge(a, b);
    if (item) heap.push(item);
  }

  let aliveCount = 0;
  for (let t = 0; t < nt; t++) if (tAlive[t]) aliveCount++;

  const wouldFlipNormal = (u, v, newP) => {
    for (const vt of [vTris[u], vTris[v]]) {
      for (const t of vt) {
        if (!tAlive[t]) continue;
        const i0 = cTris[t * 3], i1 = cTris[t * 3 + 1], i2 = cTris[t * 3 + 2];
        const hasU = i0 === u || i1 === u || i2 === u;
        const hasV = i0 === v || i1 === v || i2 === v;
        if (hasU && hasV) continue;
        const p0 = (i0 === u || i0 === v) ? newP : vPos[i0];
        const p1 = (i1 === u || i1 === v) ? newP : vPos[i1];
        const p2 = (i2 === u || i2 === v) ? newP : vPos[i2];
        const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
        const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const len = Math.hypot(nx, ny, nz);
        if (len < 1e-11) return true;
        const dot = (nx * tNorm[t * 3] + ny * tNorm[t * 3 + 1] + nz * tNorm[t * 3 + 2]) / len;
        if (dot <= QEM_FLIP_DOT) return true;
        // sliver guard: reject collapses that make a triangle much thinner than it was
        const e0 = (p1[0] - p0[0]) ** 2 + (p1[1] - p0[1]) ** 2 + (p1[2] - p0[2]) ** 2;
        const e1 = (p2[0] - p1[0]) ** 2 + (p2[1] - p1[1]) ** 2 + (p2[2] - p1[2]) ** 2;
        const e2 = (p0[0] - p2[0]) ** 2 + (p0[1] - p2[1]) ** 2 + (p0[2] - p2[2]) ** 2;
        const qNew = (2 * Math.sqrt(3) * len) / (e0 + e1 + e2 + 1e-12);
        if (qNew < QEM_MIN_Q) {
          const o0 = vPos[i0], o1 = vPos[i1], o2 = vPos[i2];
          const f0 = (o1[0] - o0[0]) ** 2 + (o1[1] - o0[1]) ** 2 + (o1[2] - o0[2]) ** 2;
          const f1 = (o2[0] - o1[0]) ** 2 + (o2[1] - o1[1]) ** 2 + (o2[2] - o1[2]) ** 2;
          const f2 = (o0[0] - o2[0]) ** 2 + (o0[1] - o2[1]) ** 2 + (o0[2] - o2[2]) ** 2;
          const qOld = (4 * Math.sqrt(3) * tArea[t]) / (f0 + f1 + f2 + 1e-12);
          if (qNew < qOld * 0.8) return true;
        }
      }
    }
    return false;
  };

  while (aliveCount > targetTris && heap.size > 0) {
    const top = heap.pop();
    const { u, v, vu, vv, p } = top;
    if (!vAlive[u] || !vAlive[v] || vVer[u] !== vu || vVer[v] !== vv) continue;
    if (wouldFlipNormal(u, v, p)) continue;

    vPos[u] = p;
    for (let k = 0; k < 10; k++) vQ[u * 10 + k] += vQ[v * 10 + k];
    vAlive[v] = 0;
    vVer[u]++;
    vVer[v]++;

    const vSetCopy = Array.from(vTris[v]);
    for (const t of vSetCopy) {
      if (!tAlive[t]) continue;
      let i0 = cTris[t * 3], i1 = cTris[t * 3 + 1], i2 = cTris[t * 3 + 2];
      const hasU = i0 === u || i1 === u || i2 === u;
      if (hasU) {
        tAlive[t] = 0;
        aliveCount--;
        vTris[i0].delete(t); vTris[i1].delete(t); vTris[i2].delete(t);
      } else {
        if (i0 === v) { cTris[t * 3] = u; i0 = u; }
        else if (i1 === v) { cTris[t * 3 + 1] = u; i1 = u; }
        else if (i2 === v) { cTris[t * 3 + 2] = u; i2 = u; }
        vTris[u].add(t);
        const p0 = vPos[i0], p1 = vPos[i1], p2 = vPos[i2];
        const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
        const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const len = Math.hypot(nx, ny, nz) || 1;
        tNorm[t * 3] = nx / len; tNorm[t * 3 + 1] = ny / len; tNorm[t * 3 + 2] = nz / len;
      }
    }
    vTris[v].clear();

    const nbrs = new Set();
    for (const t of vTris[u]) {
      if (!tAlive[t]) continue;
      for (let j = 0; j < 3; j++) {
        const w = cTris[t * 3 + j];
        if (w !== u && vAlive[w]) nbrs.add(w);
      }
    }
    for (const w of nbrs) {
      const item = evaluateEdge(u, w);
      if (item) heap.push(item);
    }
  }

  const outVertMap = new Map();
  const outPos = [];
  const outTris = [];
  const outMat = [];
  for (let t = 0; t < nt; t++) {
    if (!tAlive[t]) continue;
    const i0 = cTris[t * 3], i1 = cTris[t * 3 + 1], i2 = cTris[t * 3 + 2];
    if (i0 === i1 || i1 === i2 || i2 === i0) continue;
    for (const oldV of [i0, i1, i2]) {
      let nvIdx = outVertMap.get(oldV);
      if (nvIdx === undefined) {
        nvIdx = outPos.length / 3;
        outVertMap.set(oldV, nvIdx);
        outPos.push(vPos[oldV][0], vPos[oldV][1], vPos[oldV][2]);
      }
      outTris.push(nvIdx);
    }
    outMat.push(tMat[t]);
  }

  return {
    pos: new Float64Array(outPos),
    tris: new Int32Array(outTris),
    triMat: new Uint8Array(outMat),
  };
}


// ---------------------------------------------------------------------------
// 2b. Coarse voxel remesh: melts engraved panel grooves, thin shells and print-kit seams BEFORE QEM
// ---------------------------------------------------------------------------

/**
 * Surface-voxelise the visible shell, dilate to seal pinholes and kit seams, flood-fill the exterior, erode back,
 * box-blur the solid and extract the 0.5 iso-surface with Surface Nets. The result is a clean closed manifold
 * without panel-line grooves, micro greebles or interior kit parts; QEM then only has to simplify a smooth surface.
 */
function voxelRemesh(pos, tris, h, blurPasses, iso) {
  const nt = tris.length / 3;
  let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) for (let a = 0; a < 3; a++) { mn[a] = Math.min(mn[a], pos[i + a]); mx[a] = Math.max(mx[a], pos[i + a]); }
  const PAD = 5;
  const org = mn.map((v) => v - PAD * h);
  const dim = [0, 1, 2].map((a) => Math.ceil((mx[a] - mn[a]) / h) + 2 * PAD + 1);
  const [NX, NY, NZ] = dim;
  const N = NX * NY * NZ;
  const idx = (x, y, z) => (z * NY + y) * NX + x;
  const occ = new Uint8Array(N);
  // 1. surface sampling
  const step = h * 0.45;
  for (let t = 0; t < nt; t++) {
    const a = tris[t * 3] * 3, b = tris[t * 3 + 1] * 3, c = tris[t * 3 + 2] * 3;
    const ax = pos[a], ay = pos[a + 1], az = pos[a + 2];
    const e1 = Math.hypot(pos[b] - ax, pos[b + 1] - ay, pos[b + 2] - az);
    const e2 = Math.hypot(pos[c] - ax, pos[c + 1] - ay, pos[c + 2] - az);
    const e3 = Math.hypot(pos[c] - pos[b], pos[c + 1] - pos[b + 1], pos[c + 2] - pos[b + 2]);
    const n = Math.max(1, Math.ceil(Math.max(e1, e2, e3) / step));
    for (let i = 0; i <= n; i++) {
      for (let j = 0; j <= n - i; j++) {
        const u = i / n, v = j / n, w = 1 - u - v;
        const x = Math.floor((w * ax + u * pos[b] + v * pos[c] - org[0]) / h);
        const y = Math.floor((w * ay + u * pos[b + 1] + v * pos[c + 1] - org[1]) / h);
        const z = Math.floor((w * az + u * pos[b + 2] + v * pos[c + 2] - org[2]) / h);
        occ[idx(x, y, z)] = 1;
      }
    }
  }
  const dilate = (src) => {
    const out = src.slice();
    for (let z = 1; z < NZ - 1; z++) for (let y = 1; y < NY - 1; y++) for (let x = 1; x < NX - 1; x++) {
      const i = idx(x, y, z);
      if (src[i]) continue;
      if (src[i - 1] || src[i + 1] || src[i - NX] || src[i + NX] || src[i - NX * NY] || src[i + NX * NY]) out[i] = 1;
    }
    return out;
  };
  const erode = (src) => {
    const out = src.slice();
    for (let z = 1; z < NZ - 1; z++) for (let y = 1; y < NY - 1; y++) for (let x = 1; x < NX - 1; x++) {
      const i = idx(x, y, z);
      if (!src[i]) continue;
      if (!src[i - 1] || !src[i + 1] || !src[i - NX] || !src[i + NX] || !src[i - NX * NY] || !src[i + NX * NY]) out[i] = 0;
    }
    return out;
  };
  const SEAL = Number(opt('--seal', 4));
  let shell = occ;
  for (let k = 0; k < SEAL; k++) shell = dilate(shell);
  // 2. flood fill the exterior (6-connected through empty voxels)
  const ext = new Uint8Array(N);
  const stack = new Int32Array(N);
  let sp = 0;
  stack[sp++] = idx(0, 0, 0); ext[idx(0, 0, 0)] = 1;
  while (sp > 0) {
    const i = stack[--sp];
    const x = i % NX, y = ((i / NX) | 0) % NY, z = (i / (NX * NY)) | 0;
    const tryPush = (xx, yy, zz) => {
      if (xx < 0 || yy < 0 || zz < 0 || xx >= NX || yy >= NY || zz >= NZ) return;
      const j = idx(xx, yy, zz);
      if (ext[j] || shell[j]) return;
      ext[j] = 1; stack[sp++] = j;
    };
    tryPush(x - 1, y, z); tryPush(x + 1, y, z); tryPush(x, y - 1, z); tryPush(x, y + 1, z); tryPush(x, y, z - 1); tryPush(x, y, z + 1);
  }
  let solid = new Uint8Array(N);
  for (let i = 0; i < N; i++) solid[i] = ext[i] ? 0 : 1;
  for (let k = 0; k < SEAL; k++) solid = erode(solid);
  let solidCount = 0;
  for (let i = 0; i < N; i++) solidCount += solid[i];
  log(`voxel grid ${NX}x${NY}x${NZ}, solid ${(solidCount * h * h * h).toFixed(0)} m3`);
  // 3. blur the solid into a scalar field
  let f = new Float32Array(N);
  for (let i = 0; i < N; i++) f[i] = solid[i];
  let g = new Float32Array(N);
  for (let p = 0; p < blurPasses; p++) {
    // separable box blur radius 1
    for (let axis = 0; axis < 3; axis++) {
      const stride = axis === 0 ? 1 : (axis === 1 ? NX : NX * NY);
      for (let z = 0; z < NZ; z++) for (let y = 0; y < NY; y++) for (let x = 0; x < NX; x++) {
        const i = idx(x, y, z);
        const c = axis === 0 ? x : (axis === 1 ? y : z);
        const lim = axis === 0 ? NX : (axis === 1 ? NY : NZ);
        const lo = c > 0 ? f[i - stride] : f[i];
        const hi = c < lim - 1 ? f[i + stride] : f[i];
        g[i] = (lo + f[i] + hi) / 3;
      }
      const tmp = f; f = g; g = tmp;
    }
  }
  // 4. Surface Nets at `iso`
  const cellVert = new Int32Array(N).fill(-1);
  const outPos = [];
  const cornerOff = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  const edges = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const cv = new Float32Array(8);
  for (let z = 0; z < NZ - 1; z++) for (let y = 0; y < NY - 1; y++) for (let x = 0; x < NX - 1; x++) {
    let mask = 0;
    for (let k = 0; k < 8; k++) {
      const o = cornerOff[k];
      const v = f[idx(x + o[0], y + o[1], z + o[2])];
      cv[k] = v;
      if (v > iso) mask |= 1 << k;
    }
    if (mask === 0 || mask === 255) continue;
    let sx = 0, sy = 0, sz = 0, cnt = 0;
    for (const [a, b] of edges) {
      const ia = (mask >> a) & 1, ib = (mask >> b) & 1;
      if (ia === ib) continue;
      const t = (iso - cv[a]) / (cv[b] - cv[a]);
      sx += cornerOff[a][0] + (cornerOff[b][0] - cornerOff[a][0]) * t;
      sy += cornerOff[a][1] + (cornerOff[b][1] - cornerOff[a][1]) * t;
      sz += cornerOff[a][2] + (cornerOff[b][2] - cornerOff[a][2]) * t;
      cnt++;
    }
    cellVert[idx(x, y, z)] = outPos.length / 3;
    outPos.push(org[0] + (x + sx / cnt + 0.5) * h, org[1] + (y + sy / cnt + 0.5) * h, org[2] + (z + sz / cnt + 0.5) * h);
  }
  const outTris = [];
  for (let z = 1; z < NZ - 1; z++) for (let y = 1; y < NY - 1; y++) for (let x = 1; x < NX - 1; x++) {
    const s0 = f[idx(x, y, z)] > iso;
    for (let axis = 0; axis < 3; axis++) {
      const nxp = x + (axis === 0 ? 1 : 0), nyp = y + (axis === 1 ? 1 : 0), nzp = z + (axis === 2 ? 1 : 0);
      const s1 = f[idx(nxp, nyp, nzp)] > iso;
      if (s0 === s1) continue;
      // the 4 cells around this edge
      const u = (axis + 1) % 3, w = (axis + 2) % 3;
      const c = [[0, 0], [-1, 0], [-1, -1], [0, -1]].map(([du, dw]) => {
        const p = [x, y, z];
        p[u] += du; p[w] += dw;
        return cellVert[idx(p[0], p[1], p[2])];
      });
      if (c.some((v) => v < 0)) continue;
      const q = s0 ? [c[0], c[1], c[2], c[3]] : [c[3], c[2], c[1], c[0]];
      outTris.push(q[0], q[1], q[2], q[0], q[2], q[3]);
    }
  }
  let res = { pos: Float64Array.from(outPos), tris: Int32Array.from(outTris) };
  // orientation: signed volume must be positive (outward winding)
  let vol = 0;
  for (let t = 0; t < res.tris.length; t += 3) {
    const a = res.tris[t] * 3, b = res.tris[t + 1] * 3, c = res.tris[t + 2] * 3;
    const P = res.pos;
    vol += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
  }
  if (vol < 0) {
    for (let t = 0; t < res.tris.length; t += 3) { const tmp = res.tris[t + 1]; res.tris[t + 1] = res.tris[t + 2]; res.tris[t + 2] = tmp; }
  }
  log(`voxel remesh: ${res.tris.length / 3} tris, ${res.pos.length / 3} verts, volume ${Math.abs(vol).toFixed(0)} m3`);
  return res;
}

// ---------------------------------------------------------------------------
// 4. Geometric region ids, per-corner UVs, normal clusters + UV split
// ---------------------------------------------------------------------------

const R = NX01_REGION;

function classifyTriangle(cx, cy, cz, nx, ny, nz) {
  const N = NX01_NACELLE_AXIS;
  const ay = Math.abs(cy);
  const nacD = Math.hypot((ay - N.y) / 7.0, (cz - N.z) / 7.0);
  if (cx < N.xFront + 0.5 && nacD < 1.0) {
    if (cx > -19.2) return R.BUSSARD;
    if (cx > -31.9) return R.GRILLE;
    return R.NACELLE;
  }
  if (nx < -0.4 && cx < -50 && cx > -62 && Math.abs(ay - 28) < 8 && cz > -5 && cz < 14) return R.IMPULSE;
  if (nz < -0.4 && cz < -6.5 && Math.hypot(cx - 49, cy) < 8.5) return R.DEFLECTOR;
  const dist = Math.hypot(cx - NX01_SAUCER.xc, cy);
  if (dist < 66.8) {
    if (nz >= 0.45) return (cz > 13 && ay < 11 && cx > 33 && cx < 62) ? R.BRIDGE : R.SAUCER_TOP;
    if (nz <= -0.45) return R.SAUCER_BOTTOM;
    return dist > 58 ? R.RIM : R.BOOM;
  }
  if (ay > 34 && cx < -34) return R.PYLON;
  return R.BOOM;
}

function cornerPx(region, p, n, ref) {
  const [x, y, z] = p;
  switch (region) {
    case R.SAUCER_TOP:
    case R.BRIDGE:
      return { key: 1, px: nx01DorsalPx(x, y) };
    case R.SAUCER_BOTTOM:
    case R.DEFLECTOR:
      return { key: 2, px: nx01VentralPx(x, y) };
    case R.RIM: {
      let th = Math.atan2(y, x - NX01_SAUCER.xc);
      if (ref !== undefined) { while (th - ref > Math.PI) th -= 2 * Math.PI; while (th - ref < -Math.PI) th += 2 * Math.PI; }
      return { key: 3, px: nx01RimPx(th, z), theta: th };
    }
    case R.NACELLE:
    case R.GRILLE:
    case R.BUSSARD: {
      let a = nx01NacelleAngle(y, z);
      if (ref !== undefined) { while (a - ref > Math.PI) a -= 2 * Math.PI; while (a - ref < -Math.PI) a += 2 * Math.PI; }
      return { key: y > 0 ? 4 : 5, px: nx01NacellePx(y > 0 ? 1 : -1, x, a), theta: a };
    }
    case R.IMPULSE:
      return { key: 10, px: nx01ImpulsePx(y, z) };
    default: {
      const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]);
      const axis = az >= ax && az >= ay ? 2 : (ay >= ax ? 1 : 0);
      return { key: 6 + axis, px: nx01MiscPx(axis, x, y, z) };
    }
  }
}

function buildFinalMesh(pos, tris) {
  const nt = tris.length / 3;
  const regions = new Uint8Array(nt);
  const fn = new Float64Array(nt * 3);
  const area = new Float64Array(nt);
  for (let t = 0; t < nt; t++) {
    const a = tris[t * 3] * 3, b = tris[t * 3 + 1] * 3, c = tris[t * 3 + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    area[t] = l / 2;
    fn[t * 3] = nx / l; fn[t * 3 + 1] = ny / l; fn[t * 3 + 2] = nz / l;
    const cx = (pos[a] + pos[b] + pos[c]) / 3, cy = (pos[a + 1] + pos[b + 1] + pos[c + 1]) / 3, cz = (pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3;
    regions[t] = classifyTriangle(cx, cy, cz, fn[t * 3], fn[t * 3 + 1], fn[t * 3 + 2]);
  }
  // per-corner uv
  const cornerUv = new Float64Array(nt * 6);
  const cornerKey = new Int32Array(nt * 3);
  for (let t = 0; t < nt; t++) {
    const n = [fn[t * 3], fn[t * 3 + 1], fn[t * 3 + 2]];
    let ref;
    for (let k = 0; k < 3; k++) {
      const v = tris[t * 3 + k] * 3;
      const r = cornerPx(regions[t], [pos[v], pos[v + 1], pos[v + 2]], n, ref);
      if (k === 0) ref = r.theta;
      cornerUv[(t * 3 + k) * 2] = r.px[0];
      cornerUv[(t * 3 + k) * 2 + 1] = r.px[1];
      cornerKey[t * 3 + k] = r.key;
    }
  }
  // geometric (normal) clusters per original vertex, then UV split inside each
  const nv = pos.length / 3;
  const inc = Array.from({ length: nv }, () => []);
  for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) inc[tris[t * 3 + k]].push(t * 3 + k);
  const cosT = Math.cos((CREASE_DEG * Math.PI) / 180);
  const outPos = [], outNor = [], outUv = [];
  const outIdx = new Int32Array(nt * 3);
  for (let v = 0; v < nv; v++) {
    const geo = [];
    for (const corner of inc[v]) {
      const t = (corner / 3) | 0;
      const nx = fn[t * 3], ny = fn[t * 3 + 1], nz = fn[t * 3 + 2];
      let cl = null;
      for (const g of geo) {
        const l = Math.hypot(g.sx, g.sy, g.sz) || 1;
        if ((nx * g.sx + ny * g.sy + nz * g.sz) / l >= cosT) { cl = g; break; }
      }
      if (!cl) { cl = { sx: 0, sy: 0, sz: 0, corners: [] }; geo.push(cl); }
      cl.sx += nx * area[t]; cl.sy += ny * area[t]; cl.sz += nz * area[t];
      cl.corners.push(corner);
    }
    for (const g of geo) {
      const l = Math.hypot(g.sx, g.sy, g.sz) || 1;
      const nrm = [g.sx / l, g.sy / l, g.sz / l];
      const uvClusters = [];
      for (const corner of g.corners) {
        const key = cornerKey[corner];
        const px = cornerUv[corner * 2], py = cornerUv[corner * 2 + 1];
        let u = uvClusters.find((c) => c.key === key && Math.abs(c.px - px) < 3 && Math.abs(c.py - py) < 3);
        if (!u) {
          u = { key, px, py, idx: outPos.length / 3 };
          uvClusters.push(u);
          outPos.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
          outNor.push(nrm[0], nrm[1], nrm[2]);
          outUv.push(px / NX01_ATLAS_W, py / NX01_ATLAS_H);
        }
        outIdx[corner] = u.idx;
      }
    }
  }
  return { pos: Float64Array.from(outPos), nor: Float64Array.from(outNor), uv: Float64Array.from(outUv), tris: outIdx, regions };
}

function regionInfo(mesh) {
  const bb = () => ({ mn: [Infinity, Infinity, Infinity], mx: [-Infinity, -Infinity, -Infinity], n: 0 });
  const names = Object.keys(R);
  const boxes = {};
  for (const n of names) boxes[n.toLowerCase()] = bb();
  const side = { impulse_port: bb(), impulse_stbd: bb() };
  for (let t = 0; t < mesh.regions.length; t++) {
    const name = names.find((n) => R[n] === mesh.regions[t]).toLowerCase();
    for (const target of [boxes[name], name === 'impulse' ? (mesh.pos[mesh.tris[t * 3] * 3 + 1] > 0 ? side.impulse_port : side.impulse_stbd) : null]) {
      if (!target) continue;
      target.n++;
      for (let k = 0; k < 3; k++) {
        const v = mesh.tris[t * 3 + k] * 3;
        for (let a = 0; a < 3; a++) { target.mn[a] = Math.min(target.mn[a], mesh.pos[v + a]); target.mx[a] = Math.max(target.mx[a], mesh.pos[v + a]); }
      }
    }
  }
  const out = {};
  for (const [k, b] of Object.entries({ ...boxes, ...side })) {
    out[k] = { triangles: b.n, min: b.mn.map((v) => +(Number.isFinite(v) ? v : 0).toFixed(2)), max: b.mx.map((v) => +(Number.isFinite(v) ? v : 0).toFixed(2)) };
  }
  return out;
}

// ---------------------------------------------------------------------------
// 5. Encoder + aztec texture
// ---------------------------------------------------------------------------

function encodeModel(mesh) {
  const pos = mesh.pos;
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) for (let a = 0; a < 3; a++) { mn[a] = Math.min(mn[a], pos[i + a]); mx[a] = Math.max(mx[a], pos[i + a]); }
  const scale = [0, 1, 2].map((a) => Math.max(1e-6, (mx[a] - mn[a]) / 65534));
  const offset = [0, 1, 2].map((a) => (mx[a] + mn[a]) / 2);
  const q = new Int16Array(pos.length);
  for (let i = 0; i < pos.length; i += 3) for (let a = 0; a < 3; a++) q[i + a] = Math.round((pos[i + a] - offset[a]) / scale[a]);
  const nrm = new Int8Array(mesh.nor.length);
  for (let i = 0; i < nrm.length; i++) nrm[i] = Math.round(Math.max(-1, Math.min(1, mesh.nor[i])) * 127);
  const uv = new Uint16Array(mesh.uv.length);
  for (let i = 0; i < uv.length; i++) uv[i] = Math.round(Math.max(0, Math.min(1, mesh.uv[i])) * 65535);
  const vcount = pos.length / 3;
  const idx = vcount > 65535 ? new Uint32Array(mesh.tris) : new Uint16Array(mesh.tris);
  const b64 = (ta) => Buffer.from(ta.buffer, ta.byteOffset, ta.byteLength).toString('base64');
  // posScale / posOffset are stored at 7 significant digits, so quantise against the rounded values
  return {
    vertexCount: vcount,
    triangleCount: mesh.tris.length / 3,
    posScale: scale.map((x) => +x.toPrecision(7)),
    posOffset: offset.map((x) => +x.toFixed(5)),
    position: b64(q),
    normal: b64(nrm),
    uv: b64(uv),
    indexType: vcount > 65535 ? 'u32' : 'u16',
    index: b64(idx),
    regions: b64(mesh.regions),
    bounds: { min: mn.map((x) => +x.toFixed(3)), max: mx.map((x) => +x.toFixed(3)) },
  };
}

/** Decodes the encoded hull exactly as the client does so the dump / previews show what the game shows. */
function decodeLike(enc) {
  const dec = (s) => new Uint8Array(Buffer.from(s, 'base64'));
  const pb = dec(enc.position);
  const q = new Int16Array(pb.buffer, pb.byteOffset, pb.byteLength / 2);
  const pos = new Float64Array(q.length);
  for (let i = 0; i < q.length; i += 3) for (let a = 0; a < 3; a++) pos[i + a] = q[i + a] * enc.posScale[a] + enc.posOffset[a];
  const nb = dec(enc.normal);
  const nor = new Float64Array(nb.length);
  const n8 = new Int8Array(nb.buffer, nb.byteOffset, nb.byteLength);
  for (let i = 0; i < nor.length; i++) nor[i] = n8[i] / 127;
  const ub = dec(enc.uv);
  const u16 = new Uint16Array(ub.buffer, ub.byteOffset, ub.byteLength / 2);
  const uv = new Float64Array(u16.length);
  for (let i = 0; i < uv.length; i++) uv[i] = u16[i] / 65535;
  const ib = dec(enc.index);
  const idx = enc.indexType === 'u32' ? new Uint32Array(ib.buffer, ib.byteOffset, ib.byteLength / 4) : new Uint16Array(ib.buffer, ib.byteOffset, ib.byteLength / 2);
  return { pos, nor, uv, tris: Int32Array.from(idx), regions: dec(enc.regions) };
}

function buildAztecTexture() {
  if (!JPG_IN) { log('no --jpg given: texture skipped'); return null; }
  const run = (a, opts = {}) => execFileSync('convert', a, { maxBuffer: 1 << 28, ...opts });
  // 1. locate the disc: greyscale at reduced size, background is flat 128
  const small = run([JPG_IN, '-colorspace', 'Gray', '-resize', '564x564!', '-depth', '8', 'gray:-']);
  const S = 564;
  let mnx = S, mxx = 0, mny = S, mxy = 0;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    if (Math.abs(small[y * S + x] - 128) > 3) { mnx = Math.min(mnx, x); mxx = Math.max(mxx, x); mny = Math.min(mny, y); mxy = Math.max(mxy, y); }
  }
  const f = 2252 / S;
  const cxp = ((mnx + mxx + 1) / 2) * f, cyp = ((mny + mxy + 1) / 2) * f;
  const rad = Math.min(mxx - mnx + 1, mxy - mny + 1) / 2 * f - 6;
  const side = Math.round(rad * 2);
  const crop = `${side}x${side}+${Math.round(cxp - rad)}+${Math.round(cyp - rad)}`;
  log(`aztec disc centre (${cxp.toFixed(0)}, ${cyp.toFixed(0)}) radius ${rad.toFixed(0)} px of 2252`);
  fs.mkdirSync(path.dirname(TEX_OUT), { recursive: true });
  // 2. crop to the inscribed square, grey, light contrast stretch (the source is a flat 150-210 grey), 1024 px JPEG
  run([JPG_IN, '-colorspace', 'Gray', '-crop', crop, '+repage', '-resize', '1024x1024!', '-contrast-stretch', '1%x1%', '-sampling-factor', '4:2:0', '-strip', '-quality', '80', TEX_OUT]);
  const size = fs.statSync(TEX_OUT).size;
  log(`texture ${TEX_OUT}: ${(size / 1024).toFixed(0)} KB`);
  return { file: TEX_OUT, bytes: size };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function simplify() {
  if (!IN_PATH) throw new Error('usage: build-nx01-model.mjs <input.stl> --jpg <1701A_Saucer.jpg>');
  const t0 = Date.now();
  const stl = parseStl(IN_PATH);
  const w = weld(stl);
  const nvRaw = w.pos.length / 3;
  const cc = components(nvRaw, w.tris);
  log(`STL ${stl.n} tris, ${nvRaw} welded verts, ${cc.count} components`);
  const ship = toShipFrame(w.pos);
  const views = fibonacciDirs(VIS_DIRS);
  const votes = visibilityVotes(ship.pos, w.tris, views, 1 / 0.22, 0.35);
  const cStat = Array.from({ length: cc.count }, () => ({ tris: 0, vis: 0 }));
  for (let t = 0; t < cc.comp.length; t++) {
    const s = cStat[cc.comp[t]];
    s.tris++;
    if (votes.front[t] + votes.back[t] > 0) s.vis++;
  }
  // parts that are mostly hidden are printing aids / interior kit (pegs, magnet seats, floor sheets): drop whole
  const drop = new Set();
  cStat.forEach((s, i) => {
    const frac = s.vis / s.tris;
    if (s.tris > 100) log(`  component ${i}: ${s.tris} tris, ${(frac * 100).toFixed(0)}% visible${frac < 0.5 ? '  -> dropped (interior / printing aid)' : ''}`);
    if (frac < 0.5) drop.add(i);
  });
  const kept = [];
  for (let t = 0; t < cc.comp.length; t++) if (!drop.has(cc.comp[t])) kept.push(w.tris[t * 3], w.tris[t * 3 + 1], w.tris[t * 3 + 2]);
  const keptVotes = { front: new Int16Array(kept.length / 3), back: new Int16Array(kept.length / 3) };
  let o = 0;
  for (let t = 0; t < cc.comp.length; t++) if (!drop.has(cc.comp[t])) { keptVotes.front[o] = votes.front[t]; keptVotes.back[o] = votes.back[t]; o++; }
  const oriented = cullAndOrient(ship.pos, Int32Array.from(kept), keptVotes);
  const cp = compact(ship.pos, oriented);
  log(`after cull: ${cp.tris.length / 3} tris (${Date.now() - t0} ms)`);
  let src = cp;
  const VOX = Number(opt('--voxel', 0.4));
  if (VOX > 0) src = voxelRemesh(cp.pos, cp.tris, VOX, Number(opt('--blur', 1)), Number(opt('--iso', 0.45)));
  log(`remesh done (${Date.now() - t0} ms)`);
  const triMat = new Uint8Array(src.tris.length / 3);
  const dec = decimateQEM(src.pos, src.tris, triMat, HULL_TARGET_TRIS);
  const c2 = compact(dec.pos, dec.tris);
  log(`QEM -> ${c2.tris.length / 3} tris, ${c2.pos.length / 3} verts (${Date.now() - t0} ms)`);
  return { raw: cp, dec: c2, rawTris: stl.n, scale: ship.k, components: cc.count };
}

/** QEM nudges the extreme vertices a little: rescale uniformly so bow-tip to nacelle-end is EXACTLY the target length. */
function normalizeLength(pos) {
  let mn = Infinity, mx = -Infinity;
  for (let i = 0; i < pos.length; i += 3) { mn = Math.min(mn, pos[i]); mx = Math.max(mx, pos[i]); }
  const k = TARGET_LENGTH_M / (mx - mn);
  const cx = (mx + mn) / 2;
  for (let i = 0; i < pos.length; i += 3) { pos[i] = (pos[i] - cx) * k; pos[i + 1] *= k; pos[i + 2] *= k; }
  log(`length normalisation factor ${k.toFixed(5)}`);
}

function main() {
  const r = simplify();
  normalizeLength(r.dec.pos);
  const mesh = buildFinalMesh(r.dec.pos, r.dec.tris);
  const enc = encodeModel(mesh);
  const info = regionInfo(mesh);
  const dims = [0, 1, 2].map((a) => +(enc.bounds.max[a] - enc.bounds.min[a]).toFixed(2));
  log(`final hull: ${enc.triangleCount} tris, ${enc.vertexCount} verts, L x W x H = ${dims.join(' x ')} m`);
  for (const [k, v] of Object.entries(info)) log(`  region ${k}: ${v.triangles} tris`);
  const tex = buildAztecTexture();
  const model = {
    ...enc,
    length: TARGET_LENGTH_M,
    dims: { L: dims[0], W: dims[1], H: dims[2] },
    source: { rawTriangles: r.rawTris, components: r.components, scale: +r.scale.toFixed(6), crease: CREASE_DEG },
    saucer: NX01_SAUCER,
    nacelleAxis: NX01_NACELLE_AXIS,
    regionInfo: info,
  };
  const text = `/**\n * GENERATED by scripts/build-nx01-model.mjs from the NX-01 3D-printing STL kit. Do not edit by hand.\n * ${enc.triangleCount} triangles, ${enc.vertexCount} vertices (normal clusters split at ${CREASE_DEG} deg and by atlas projection),\n * length ${TARGET_LENGTH_M} m, three.js ship frame (+X bow, +Y port, +Z dorsal).\n * position Int16 x3 (value * posScale + posOffset), normal Int8 x3 (/127), uv Uint16 x2 (/65535, atlas data-row space),\n * index u16 x3, regions Uint8 per triangle (NX01_REGION in nx01-atlas.js).\n */\n\nexport const NX01_MODEL = ${JSON.stringify(model)};\n`;
  fs.writeFileSync(OUT_PATH, text);
  log(`wrote ${OUT_PATH}: ${(Buffer.byteLength(text) / 1024).toFixed(0)} KB`);
  if (DUMP_DIR) {
    fs.mkdirSync(DUMP_DIR, { recursive: true });
    const d = decodeLike(enc);
    fs.writeFileSync(path.join(DUMP_DIR, 'final.json'), JSON.stringify({ pos: Array.from(d.pos), nor: Array.from(d.nor), uv: Array.from(d.uv), tris: Array.from(d.tris), regions: Array.from(d.regions), info }));
    fs.writeFileSync(path.join(DUMP_DIR, 'culled.bin'), Buffer.concat([Buffer.from(new Uint32Array([r.raw.pos.length, r.raw.tris.length]).buffer), Buffer.from(r.raw.pos.buffer), Buffer.from(r.raw.tris.buffer)]));
  }
  void tex;
}

main();
