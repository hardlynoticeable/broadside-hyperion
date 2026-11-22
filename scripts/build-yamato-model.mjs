#!/usr/bin/env node
// Builds the simplified Space Battleship Yamato dreadnought model used by the renderer.
//
// Input : the extracted "Space_Battleship_Yamato_[Clean]_v003.obj" (+ .mtl and *_ca.png
//         textures in the same folder), from
//         space-battleship-yamato-sby-movie/source/Space_Battleship_Yamato_[Clean]_v003_objFiles.zip
// Output: public/js/yamato-model-data.js (a static ES module, no runtime loading).
//
// usage:
//   unzip "space-battleship-yamato-sby-movie/source/Space_Battleship_Yamato_[Clean]_v003_objFiles.zip" -d <dir>
//   node scripts/build-yamato-model.mjs "<dir>/Space_Battleship_Yamato_[Clean]_v003.obj" [--out public/js/yamato-model-data.js] [--debug <dir>]
//
// Pipeline:
//   1. Parse the OBJ (2.4M vertices, 4.1M triangles, 202 materials).
//   2. Weld positions and split into connected components.
//   3. Pull out the 5 dorsal turrets (house + barrels) by region, and the small side gun
//      pods (they become flak mounts, rendered as one instanced mesh in the game).
//   4. Drop sub-0.4 m greebles, then simplify the hull and the two turret-house templates
//      with meshoptimizer (quadric error simplification).
//   5. Replace the ~100 source textures with one small colour palette: each source triangle
//      samples its texture at its centroid, each simplified triangle takes the colour of the
//      nearest source surface, and the colours are clustered (k-means) into a palette.
//      The game renders the hull as ONE flat-shaded vertex-coloured mesh.
//   6. Turret barrels are measured (count, spacing, radius, length, elevation) and emitted
//      as parameters; the renderer builds them as simple cylinders.
//
// Frames: model space is nose -Z, up +Y. Output is the renderer's ship-local three.js frame:
// nose +X, dorsal +Z, port +Y:  (x, y, z)_out = (-(mz - cz), -mx, my - cy) * scale.

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { MeshoptSimplifier } from 'meshoptimizer';
import { PNG } from 'pngjs';

const args = process.argv.slice(2);
const objPath = args[0];
if (!objPath) {
  console.error('usage: node scripts/build-yamato-model.mjs <obj> [--out file] [--debug dir]');
  process.exit(1);
}
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : def;
};
const OUT = opt('--out', 'public/js/yamato-model-data.js');
const DEBUG_DIR = opt('--debug', null);

const TARGET_LENGTH_M = 140;
const HULL_TARGET_TRIS = Number(opt('--hull-tris', 16000));
const HOUSE_TARGET_TRIS = { main: 260, secondary: 160 };
const PALETTE_SIZE = 20;
const GREEBLE_MIN_DIAG = 1.0; // model units (~0.42 m)
const HULL_VOXEL = Number(opt('--hull-voxel', 0.35)); // model units (~0.15 m)
const HOUSE_VOXEL = 0.1;

// Turret extraction boxes (model units). A component belongs to the turret whose box
// contains its bounding-box centre. Boxes were read off orthographic renders.
const TURRETS = [
  { id: 'laser_f1', type: 'main', facing: 'fore', box: [[-8, 8], [11, 20], [-98, -67]] },
  { id: 'laser_f2', type: 'main', facing: 'fore', box: [[-8, 8], [13.5, 22], [-67, -44.5]] },
  { id: 'laser_f3', type: 'secondary', facing: 'fore', box: [[-5, 5], [21, 30], [-50, -27]] },
  { id: 'laser_a1', type: 'secondary', facing: 'aft', box: [[-5, 5], [21, 32], [42, 62]] },
  { id: 'laser_a2', type: 'main', facing: 'aft', box: [[-8, 8], [13.5, 27], [59, 90]] },
];
// Side gun pods (flak): clusters of small components amidships, off the centreline.
// Only pods on the hull sides (not the bridge tower or the ventral bridge).
const POD_REGION = { minAbsX: 8, y: [-5, 25], z: [-48, 48], maxDiag: 5, clusterRadius: 3.2, minTris: 6000 };

// ---------------------------------------------------------------- 1. parse
function grow(arr, need) {
  if (need <= arr.length) return arr;
  const n = new arr.constructor(Math.max(need, arr.length * 2));
  n.set(arr);
  return n;
}

async function parseObj(file) {
  let pos = new Float32Array(1 << 22), np = 0;
  let uv = new Float32Array(1 << 20), nu = 0;
  let triP = new Int32Array(1 << 23), triU = new Int32Array(1 << 23), triM = new Uint16Array(1 << 21), nt = 0;
  const mats = [];
  const matIndex = new Map();
  let mtllib = null;
  let cur = 0;
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    const c0 = line.charCodeAt(0), c1 = line.charCodeAt(1);
    if (c0 === 118 && c1 === 32) {
      const p = line.split(/\s+/);
      pos = grow(pos, np + 3);
      pos[np++] = +p[1]; pos[np++] = +p[2]; pos[np++] = +p[3];
    } else if (c0 === 118 && c1 === 116) {
      const p = line.split(/\s+/);
      uv = grow(uv, nu + 2);
      uv[nu++] = +p[1]; uv[nu++] = +p[2];
    } else if (c0 === 102 && c1 === 32) {
      const p = line.trim().split(/\s+/).slice(1).map((s) => s.split('/'));
      for (let k = 1; k + 1 < p.length; k++) {
        const tri = [p[0], p[k], p[k + 1]];
        triP = grow(triP, nt * 3 + 3); triU = grow(triU, nt * 3 + 3); triM = grow(triM, nt + 1);
        for (let j = 0; j < 3; j++) {
          triP[nt * 3 + j] = +tri[j][0] - 1;
          triU[nt * 3 + j] = tri[j][1] ? +tri[j][1] - 1 : -1;
        }
        triM[nt] = cur;
        nt++;
      }
    } else if (line.startsWith('usemtl ')) {
      const name = line.slice(7).trim();
      if (!matIndex.has(name)) { matIndex.set(name, mats.length); mats.push(name); }
      cur = matIndex.get(name);
    } else if (line.startsWith('mtllib ')) {
      mtllib = line.slice(7).trim();
    }
  }
  return {
    pos: pos.subarray(0, np), uv: uv.subarray(0, nu),
    triP: triP.subarray(0, nt * 3), triU: triU.subarray(0, nt * 3), triM: triM.subarray(0, nt),
    mats, mtllib,
  };
}

function parseMtl(file) {
  const out = new Map();
  if (!file || !fs.existsSync(file)) return out;
  let cur = null;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('newmtl ')) { cur = { kd: [1, 1, 1], map: null }; out.set(line.slice(7).trim(), cur); }
    else if (cur && line.startsWith('Kd ')) cur.kd = line.split(/\s+/).slice(1, 4).map(Number);
    else if (cur && line.startsWith('map_Kd ')) cur.map = line.slice(7).trim();
  }
  return out;
}

// ---------------------------------------------------------------- 2. weld + components
function weldAndComponents(pos, triP) {
  const nv = pos.length / 3, nt = triP.length / 3;
  const weld = new Int32Array(nv);
  const map = new Map();
  const wpos = [];
  for (let i = 0; i < nv; i++) {
    const k = Math.round(pos[i * 3] * 200) + ',' + Math.round(pos[i * 3 + 1] * 200) + ',' + Math.round(pos[i * 3 + 2] * 200);
    let w = map.get(k);
    if (w === undefined) { w = map.size; map.set(k, w); wpos.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]); }
    weld[i] = w;
  }
  const nw = map.size;
  const parent = new Int32Array(nw);
  for (let i = 0; i < nw; i++) parent[i] = i;
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  const tw = new Int32Array(nt * 3);
  for (let t = 0; t < nt; t++) {
    const a = weld[triP[t * 3]], b = weld[triP[t * 3 + 1]], c = weld[triP[t * 3 + 2]];
    tw[t * 3] = a; tw[t * 3 + 1] = b; tw[t * 3 + 2] = c;
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[ra] = rb;
    const rc = find(c), rb2 = find(b);
    if (rc !== rb2) parent[rc] = rb2;
  }
  const rootId = new Map();
  const comp = new Int32Array(nt);
  const info = [];
  for (let t = 0; t < nt; t++) {
    const r = find(tw[t * 3]);
    let id = rootId.get(r);
    if (id === undefined) { id = info.length; rootId.set(r, id); info.push({ id, tris: 0, mn: [1e9, 1e9, 1e9], mx: [-1e9, -1e9, -1e9] }); }
    comp[t] = id;
    const I = info[id];
    I.tris++;
    for (let j = 0; j < 3; j++) {
      const v = tw[t * 3 + j] * 3;
      for (let a = 0; a < 3; a++) {
        const x = wpos[v + a];
        if (x < I.mn[a]) I.mn[a] = x;
        if (x > I.mx[a]) I.mx[a] = x;
      }
    }
  }
  for (const I of info) {
    I.c = [0, 1, 2].map((a) => (I.mn[a] + I.mx[a]) / 2);
    I.diag = Math.hypot(I.mx[0] - I.mn[0], I.mx[1] - I.mn[1], I.mx[2] - I.mn[2]);
  }
  return { wpos: new Float32Array(wpos), tw, comp, info };
}

// ---------------------------------------------------------------- texture sampling
function loadTextures(mats, mtl, baseDir) {
  const cache = new Map();
  return mats.map((name) => {
    const m = mtl.get(name);
    if (!m || !m.map) return { kd: m ? m.kd : [0.6, 0.6, 0.6], img: null };
    const f = path.join(baseDir, m.map);
    if (!cache.has(f)) {
      let img = null;
      try { img = fs.existsSync(f) ? PNG.sync.read(fs.readFileSync(f)) : null; } catch { img = null; }
      cache.set(f, img);
    }
    return { kd: m.kd, img: cache.get(f) };
  });
}

function sampleTex(img, u, v) {
  u -= Math.floor(u); v -= Math.floor(v);
  const x = Math.min(img.width - 1, Math.floor(u * img.width));
  const y = Math.min(img.height - 1, Math.floor((1 - v) * img.height));
  const i = (y * img.width + x) * 4;
  return [img.data[i] / 255, img.data[i + 1] / 255, img.data[i + 2] / 255];
}

// Colour of every source triangle (texture sampled at the centroid UV plus the 3 corners).
function sourceTriangleColors(src, tex) {
  const nt = src.triM.length;
  const col = new Float32Array(nt * 3);
  for (let t = 0; t < nt; t++) {
    const T = tex[src.triM[t]];
    let r = 0, g = 0, b = 0;
    if (T.img) {
      const ui = [src.triU[t * 3], src.triU[t * 3 + 1], src.triU[t * 3 + 2]];
      if (ui[0] >= 0) {
        const cu = (src.uv[ui[0] * 2] + src.uv[ui[1] * 2] + src.uv[ui[2] * 2]) / 3;
        const cv = (src.uv[ui[0] * 2 + 1] + src.uv[ui[1] * 2 + 1] + src.uv[ui[2] * 2 + 1]) / 3;
        const s = [sampleTex(T.img, cu, cv)];
        for (let j = 0; j < 3; j++) {
          const u = (src.uv[ui[j] * 2] * 2 + cu) / 3, v = (src.uv[ui[j] * 2 + 1] * 2 + cv) / 3;
          s.push(sampleTex(T.img, u, v));
        }
        for (const c of s) { r += c[0]; g += c[1]; b += c[2]; }
        r /= s.length; g /= s.length; b /= s.length;
      } else { [r, g, b] = [0.6, 0.6, 0.6]; }
    } else { [r, g, b] = T.kd; }
    col[t * 3] = r * T.kd[0]; col[t * 3 + 1] = g * T.kd[1]; col[t * 3 + 2] = b * T.kd[2];
  }
  return col;
}

// ---------------------------------------------------------------- spatial index of source triangles
function buildTriGrid(wpos, tw, triList, cell) {
  const cent = new Float32Array(triList.length * 3);
  const nrm = new Float32Array(triList.length * 3);
  const grid = new Map();
  for (let k = 0; k < triList.length; k++) {
    const t = triList[k];
    const a = tw[t * 3] * 3, b = tw[t * 3 + 1] * 3, c = tw[t * 3 + 2] * 3;
    for (let j = 0; j < 3; j++) cent[k * 3 + j] = (wpos[a + j] + wpos[b + j] + wpos[c + j]) / 3;
    const ux = wpos[b] - wpos[a], uy = wpos[b + 1] - wpos[a + 1], uz = wpos[b + 2] - wpos[a + 2];
    const vx = wpos[c] - wpos[a], vy = wpos[c + 1] - wpos[a + 1], vz = wpos[c + 2] - wpos[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nrm[k * 3] = nx / l; nrm[k * 3 + 1] = ny / l; nrm[k * 3 + 2] = nz / l;
    const key = Math.floor(cent[k * 3] / cell) + ',' + Math.floor(cent[k * 3 + 1] / cell) + ',' + Math.floor(cent[k * 3 + 2] / cell);
    let arr = grid.get(key);
    if (!arr) grid.set(key, (arr = []));
    arr.push(k);
  }
  return { cent, nrm, grid, cell, triList };
}

function nearestSourceTri(G, p, n) {
  const { cell, grid, cent, nrm } = G;
  const cx = Math.floor(p[0] / cell), cy = Math.floor(p[1] / cell), cz = Math.floor(p[2] / cell);
  let best = -1, bestScore = Infinity;
  for (let r = 0; r <= 4 && best < 0; r++) {
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) for (let dz = -r; dz <= r; dz++) {
      if (Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) !== r) continue;
      const arr = grid.get((cx + dx) + ',' + (cy + dy) + ',' + (cz + dz));
      if (!arr) continue;
      for (const k of arr) {
        const d = Math.hypot(cent[k * 3] - p[0], cent[k * 3 + 1] - p[1], cent[k * 3 + 2] - p[2]);
        const facing = nrm[k * 3] * n[0] + nrm[k * 3 + 1] * n[1] + nrm[k * 3 + 2] * n[2];
        const score = d + (1 - Math.abs(facing)) * cell * 1.5;
        if (score < bestScore) { bestScore = score; best = k; }
      }
    }
  }
  return best;
}

// ---------------------------------------------------------------- simplification
await MeshoptSimplifier.ready; // meshoptimizer >= 1.0 (simplifyPrune, Permissive, simplifySloppy)

// Build a compact indexed mesh (welded positions) from a list of source triangles.
function compactMesh(wpos, tw, triList) {
  const remap = new Map();
  const pos = [];
  const idx = new Uint32Array(triList.length * 3);
  let k = 0;
  for (const t of triList) {
    for (let j = 0; j < 3; j++) {
      const w = tw[t * 3 + j];
      let r = remap.get(w);
      if (r === undefined) { r = remap.size; remap.set(w, r); pos.push(wpos[w * 3], wpos[w * 3 + 1], wpos[w * 3 + 2]); }
      idx[k++] = r;
    }
  }
  return { pos: new Float32Array(pos), idx };
}

// The source is a "clean" but non-manifold kit-bash: thousands of open, overlapping
// panels. Plain edge collapse stalls at their borders, so: (1) prune features smaller than
// a fraction of the part, (2) permissive quadric simplification (may collapse across
// borders), (3) if still over budget, topology-free sloppy clustering of what is left.
function simplify(mesh, targetTris, label, pruneFrac = 0.004) {
  const target = Math.min(mesh.idx.length, targetTris * 3);
  let idx = MeshoptSimplifier.simplifyPrune(mesh.idx, mesh.pos, 3, pruneFrac);
  const afterPrune = idx.length / 3;
  let lo = 0.0005, hi = 0.25, best = null;
  for (let it = 0; it < 14; it++) {
    const err = Math.sqrt(lo * hi);
    const [out] = MeshoptSimplifier.simplify(idx, mesh.pos, 3, Math.min(idx.length, target), err, ['Prune', 'Permissive']);
    const tris = out.length / 3;
    if (!best || Math.abs(tris - targetTris) < Math.abs(best.tris - targetTris)) best = { idx: out, err, tris };
    if (tris > targetTris * 1.08) lo = err; else if (tris < targetTris * 0.85) hi = err; else break;
  }
  let mode = 'quadric';
  if (best.tris > targetTris * 1.15) {
    const [out] = MeshoptSimplifier.simplifySloppy(best.idx, mesh.pos, 3, null, target, 1.0);
    best = { idx: out, err: best.err, tris: out.length / 3 };
    mode = 'quadric+sloppy';
  }
  console.log(`  ${label}: ${mesh.idx.length / 3} -> prune ${afterPrune} -> ${best.tris} tris (${mode}, err ${best.err.toFixed(4)})`);
  return best.idx;
}

// Voxel remesh: the source is thousands of overlapping open panels, which no edge-collapse
// simplifier can turn into clean surfaces. Rasterise the triangles into a voxel shell,
// flood-fill the outside, treat everything else as solid (this seals the gaps between
// panels), extract the boundary with naive surface nets, smooth lightly, then simplify the
// resulting clean, connected mesh.
function voxelRemesh(wpos, tw, triList, h, smoothIters = 2) {
  let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (const t of triList) for (let j = 0; j < 3; j++) { const v = tw[t * 3 + j] * 3; for (let a = 0; a < 3; a++) { mn[a] = Math.min(mn[a], wpos[v + a]); mx[a] = Math.max(mx[a], wpos[v + a]); } }
  const pad = 2;
  const o = mn.map((x) => x - pad * h);
  const N = mx.map((x, a) => Math.ceil((x - o[a]) / h) + pad + 1);
  const [NX, NY, NZ] = N;
  const vox = new Uint8Array(NX * NY * NZ); // 1 = shell, 2 = outside
  const id = (i, j, k) => (k * NY + j) * NX + i;
  const mark = (x, y, z) => {
    const i = Math.floor((x - o[0]) / h), j = Math.floor((y - o[1]) / h), k = Math.floor((z - o[2]) / h);
    vox[id(i, j, k)] = 1;
  };
  for (const t of triList) {
    const a = tw[t * 3] * 3, b = tw[t * 3 + 1] * 3, c = tw[t * 3 + 2] * 3;
    const e1 = Math.hypot(wpos[b] - wpos[a], wpos[b + 1] - wpos[a + 1], wpos[b + 2] - wpos[a + 2]);
    const e2 = Math.hypot(wpos[c] - wpos[a], wpos[c + 1] - wpos[a + 1], wpos[c + 2] - wpos[a + 2]);
    const e3 = Math.hypot(wpos[c] - wpos[b], wpos[c + 1] - wpos[b + 1], wpos[c + 2] - wpos[b + 2]);
    const n = Math.max(1, Math.ceil(Math.max(e1, e2, e3) / (h * 0.5)));
    for (let u = 0; u <= n; u++) for (let v = 0; u + v <= n; v++) {
      const wu = u / n, wv = v / n, ww = 1 - wu - wv;
      mark(wpos[a] * ww + wpos[b] * wu + wpos[c] * wv, wpos[a + 1] * ww + wpos[b + 1] * wu + wpos[c + 1] * wv, wpos[a + 2] * ww + wpos[b + 2] * wu + wpos[c + 2] * wv);
    }
  }
  // Flood fill outside from the grid corner (padding guarantees it is empty).
  const queue = new Int32Array(NX * NY * NZ);
  let qh = 0, qt = 0;
  queue[qt++] = 0; vox[0] = 2;
  while (qh < qt) {
    const p = queue[qh++];
    const i = p % NX, j = ((p / NX) | 0) % NY, k = (p / (NX * NY)) | 0;
    if (i > 0 && vox[p - 1] === 0) { vox[p - 1] = 2; queue[qt++] = p - 1; }
    if (i < NX - 1 && vox[p + 1] === 0) { vox[p + 1] = 2; queue[qt++] = p + 1; }
    if (j > 0 && vox[p - NX] === 0) { vox[p - NX] = 2; queue[qt++] = p - NX; }
    if (j < NY - 1 && vox[p + NX] === 0) { vox[p + NX] = 2; queue[qt++] = p + NX; }
    if (k > 0 && vox[p - NX * NY] === 0) { vox[p - NX * NY] = 2; queue[qt++] = p - NX * NY; }
    if (k < NZ - 1 && vox[p + NX * NY] === 0) { vox[p + NX * NY] = 2; queue[qt++] = p + NX * NY; }
  }
  const solid = (i, j, k) => vox[id(i, j, k)] !== 2;
  // Surface nets: one vertex per cell (cube between 8 voxel centres) that straddles the surface.
  const cellVert = new Int32Array((NX - 1) * (NY - 1) * (NZ - 1)).fill(-1);
  const cid = (i, j, k) => (k * (NY - 1) + j) * (NX - 1) + i;
  const verts = [];
  for (let k = 0; k < NZ - 1; k++) for (let j = 0; j < NY - 1; j++) for (let i = 0; i < NX - 1; i++) {
    let cnt = 0;
    for (let c = 0; c < 8; c++) if (solid(i + (c & 1), j + ((c >> 1) & 1), k + ((c >> 2) & 1))) cnt++;
    if (cnt === 0 || cnt === 8) continue;
    // Vertex at the mean of the crossing edge midpoints.
    let sx = 0, sy = 0, sz = 0, m = 0;
    const E = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
    for (const [p, q] of E) {
      const sp = solid(i + (p & 1), j + ((p >> 1) & 1), k + ((p >> 2) & 1));
      const sq = solid(i + (q & 1), j + ((q >> 1) & 1), k + ((q >> 2) & 1));
      if (sp === sq) continue;
      sx += ((p & 1) + (q & 1)) / 2; sy += (((p >> 1) & 1) + ((q >> 1) & 1)) / 2; sz += (((p >> 2) & 1) + ((q >> 2) & 1)) / 2; m++;
    }
    cellVert[cid(i, j, k)] = verts.length / 3;
    verts.push(o[0] + (i + 0.5 + sx / m) * h, o[1] + (j + 0.5 + sy / m) * h, o[2] + (k + 0.5 + sz / m) * h);
  }
  const idx = [];
  const quad = (a, b, c, d, flip) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) idx.push(a, c, b, a, d, c); else idx.push(a, b, c, a, c, d);
  };
  for (let k = 1; k < NZ - 1; k++) for (let j = 1; j < NY - 1; j++) for (let i = 1; i < NX - 1; i++) {
    const s0 = solid(i, j, k);
    // +X edge from voxel (i,j,k) to (i+1,j,k): shared by cells (i, j-1..j, k-1..k)
    if (i < NX - 1 && s0 !== solid(i + 1, j, k)) quad(cellVert[cid(i, j - 1, k - 1)], cellVert[cid(i, j, k - 1)], cellVert[cid(i, j, k)], cellVert[cid(i, j - 1, k)], !s0);
    if (j < NY - 1 && s0 !== solid(i, j + 1, k)) quad(cellVert[cid(i - 1, j, k - 1)], cellVert[cid(i - 1, j, k)], cellVert[cid(i, j, k)], cellVert[cid(i, j, k - 1)], !s0);
    if (k < NZ - 1 && s0 !== solid(i, j, k + 1)) quad(cellVert[cid(i - 1, j - 1, k)], cellVert[cid(i, j - 1, k)], cellVert[cid(i, j, k)], cellVert[cid(i - 1, j, k)], !s0);
  }
  let pos = new Float32Array(verts);
  // Light Laplacian smoothing to soften voxel stairs (kept small so creases survive).
  const nv = pos.length / 3;
  // CSR adjacency (neighbours repeated per triangle; fine for an average).
  const start = new Int32Array(nv + 1);
  for (let t = 0; t < idx.length; t++) start[idx[t] + 1] += 2;
  for (let i = 0; i < nv; i++) start[i + 1] += start[i];
  const adj = new Int32Array(start[nv]);
  const fill = start.slice(0, nv);
  for (let t = 0; t < idx.length; t += 3) for (let e = 0; e < 3; e++) {
    const a = idx[t + e], b = idx[t + (e + 1) % 3], c = idx[t + (e + 2) % 3];
    adj[fill[a]++] = b; adj[fill[a]++] = c;
  }
  for (let it = 0; it < smoothIters; it++) {
    const next = new Float32Array(pos);
    for (let v = 0; v < nv; v++) {
      const s = start[v], e = start[v + 1];
      if (e <= s) continue;
      let ax = 0, ay = 0, az = 0;
      for (let q = s; q < e; q++) { ax += pos[adj[q] * 3]; ay += pos[adj[q] * 3 + 1]; az += pos[adj[q] * 3 + 2]; }
      const n = e - s;
      next[v * 3] = pos[v * 3] * 0.5 + (ax / n) * 0.5;
      next[v * 3 + 1] = pos[v * 3 + 1] * 0.5 + (ay / n) * 0.5;
      next[v * 3 + 2] = pos[v * 3 + 2] * 0.5 + (az / n) * 0.5;
    }
    pos = next;
  }
  // Make the winding outward (counter-clockwise from outside): positive signed volume.
  let vol = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    vol += pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1]) - pos[a + 1] * (pos[b] * pos[c + 2] - pos[b + 2] * pos[c]) + pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c]);
  }
  if (vol < 0) for (let t = 0; t < idx.length; t += 3) { const x = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = x; }
  return { pos, idx: new Uint32Array(idx), grid: N };
}

// ---------------------------------------------------------------- colours / palette
function kmeans(colors, weights, k, iters = 16) {
  const n = colors.length / 3;
  const C = [];
  // Seed with farthest-point sampling (deterministic).
  let first = 0, wmax = -1;
  for (let i = 0; i < n; i++) if (weights[i] > wmax) { wmax = weights[i]; first = i; }
  C.push([colors[first * 3], colors[first * 3 + 1], colors[first * 3 + 2]]);
  const dist = new Float32Array(n).fill(Infinity);
  while (C.length < k) {
    const c = C[C.length - 1];
    let far = 0, fd = -1;
    for (let i = 0; i < n; i++) {
      const d = (colors[i * 3] - c[0]) ** 2 + (colors[i * 3 + 1] - c[1]) ** 2 + (colors[i * 3 + 2] - c[2]) ** 2;
      if (d < dist[i]) dist[i] = d;
      const s = dist[i] * Math.sqrt(weights[i]);
      if (s > fd) { fd = s; far = i; }
    }
    C.push([colors[far * 3], colors[far * 3 + 1], colors[far * 3 + 2]]);
  }
  const assign = new Uint8Array(n);
  for (let it = 0; it < iters; it++) {
    const acc = C.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < n; i++) {
      let bi = 0, bd = Infinity;
      for (let j = 0; j < k; j++) {
        const d = (colors[i * 3] - C[j][0]) ** 2 + (colors[i * 3 + 1] - C[j][1]) ** 2 + (colors[i * 3 + 2] - C[j][2]) ** 2;
        if (d < bd) { bd = d; bi = j; }
      }
      assign[i] = bi;
      const w = weights[i];
      acc[bi][0] += colors[i * 3] * w; acc[bi][1] += colors[i * 3 + 1] * w; acc[bi][2] += colors[i * 3 + 2] * w; acc[bi][3] += w;
    }
    for (let j = 0; j < k; j++) if (acc[j][3] > 0) C[j] = [acc[j][0] / acc[j][3], acc[j][1] / acc[j][3], acc[j][2] / acc[j][3]];
  }
  return { palette: C, assign };
}

// Colour simplified triangles from the nearest source surface.
function colorSimplified(pos, idx, G, srcCol) {
  const nt = idx.length / 3;
  const col = new Float32Array(nt * 3);
  const area = new Float32Array(nt);
  for (let t = 0; t < nt; t++) {
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    area[t] = l / 2;
    const n = [nx / l, ny / l, nz / l];
    // Sample the centroid and three inner points; average.
    const ctr = [0, 1, 2].map((j) => (pos[a + j] + pos[b + j] + pos[c + j]) / 3);
    const pts = [ctr];
    for (const v of [a, b, c]) pts.push([0, 1, 2].map((j) => (pos[v + j] + ctr[j] * 2) / 3));
    let r = 0, g = 0, bl = 0, m = 0;
    for (const p of pts) {
      const k = nearestSourceTri(G, p, n);
      if (k < 0) continue;
      const st = G.triList[k];
      r += srcCol[st * 3]; g += srcCol[st * 3 + 1]; bl += srcCol[st * 3 + 2]; m++;
    }
    if (m) { col[t * 3] = r / m; col[t * 3 + 1] = g / m; col[t * 3 + 2] = bl / m; }
    else { col[t * 3] = col[t * 3 + 1] = col[t * 3 + 2] = 0.5; }
  }
  return { col, area };
}

// ---------------------------------------------------------------- frame transform + encoding
let CZ = 0, CY = 0, SCALE = 1;
const toShip = (mx, my, mz) => [-(mz - CZ) * SCALE, -mx * SCALE, (my - CY) * SCALE];

// Un-indexed by palette: weld vertices that share position AND palette index.
function encodeMesh(pos, idx, triPalette, transform) {
  const vmap = new Map();
  const outPos = [];
  const outPal = [];
  const outIdx = [];
  const nt = idx.length / 3;
  for (let t = 0; t < nt; t++) {
    const p = triPalette[t];
    for (let j = 0; j < 3; j++) {
      const v = idx[t * 3 + j];
      const key = v * 64 + p;
      let r = vmap.get(key);
      if (r === undefined) {
        r = outPal.length;
        vmap.set(key, r);
        const q = transform(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
        outPos.push(q[0], q[1], q[2]);
        outPal.push(p);
      }
      outIdx.push(r);
    }
  }
  // Quantise positions to int16 over the mesh bounds.
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < outPos.length; i += 3) for (let a = 0; a < 3; a++) { mn[a] = Math.min(mn[a], outPos[i + a]); mx[a] = Math.max(mx[a], outPos[i + a]); }
  const scale = [0, 1, 2].map((a) => Math.max(1e-6, (mx[a] - mn[a]) / 65534));
  const offset = [0, 1, 2].map((a) => (mx[a] + mn[a]) / 2);
  const q = new Int16Array(outPos.length);
  for (let i = 0; i < outPos.length; i += 3) for (let a = 0; a < 3; a++) q[i + a] = Math.round((outPos[i + a] - offset[a]) / scale[a]);
  const vcount = outPal.length;
  const I = vcount > 65535 ? new Uint32Array(outIdx) : new Uint16Array(outIdx);
  const b64 = (ta) => Buffer.from(ta.buffer, ta.byteOffset, ta.byteLength).toString('base64');
  return {
    vertexCount: vcount,
    triangleCount: outIdx.length / 3,
    posScale: scale.map((x) => +x.toPrecision(7)),
    posOffset: offset.map((x) => +x.toFixed(5)),
    position: b64(q),
    palette: b64(new Uint8Array(outPal)),
    indexType: vcount > 65535 ? 'u32' : 'u16',
    index: b64(I),
    bounds: { min: mn.map((x) => +x.toFixed(3)), max: mx.map((x) => +x.toFixed(3)) },
  };
}

// ---------------------------------------------------------------- barrels
function measureBarrels(wpos, tw, triList, facing) {
  // Collect unique welded vertices of the barrel set.
  const seen = new Set();
  const P = [];
  for (const t of triList) for (let j = 0; j < 3; j++) { const w = tw[t * 3 + j]; if (!seen.has(w)) { seen.add(w); P.push([wpos[w * 3], wpos[w * 3 + 1], wpos[w * 3 + 2]]); } }
  // Least-squares slope of y against distance along the firing direction.
  const s = facing === 'fore' ? -1 : 1; // fore turrets fire toward model -Z
  let sd = 0, sy = 0, sdd = 0, sdy = 0;
  for (const p of P) { const d = p[2] * s; sd += d; sy += p[1]; sdd += d * d; sdy += d * p[1]; }
  const n = P.length;
  const slope = (n * sdy - sd * sy) / (n * sdd - sd * sd);
  const elev = Math.atan(slope);
  // Un-rotate the barrels to horizontal around the rear end, then measure.
  let dMin = Infinity, dMax = -Infinity;
  for (const p of P) { const d = p[2] * s; if (d < dMin) dMin = d; if (d > dMax) dMax = d; }
  const rearD = dMin;
  let rearY = 0, rc = 0;
  for (const p of P) if (p[2] * s < rearD + 1.0) { rearY += p[1]; rc++; }
  rearY /= rc || 1;
  const ce = Math.cos(-elev), se = Math.sin(-elev);
  const flat = P.map((p) => {
    const d = p[2] * s - rearD, y = p[1] - rearY;
    return [p[0], d * ce - y * se, d * se + y * ce];
  });
  let len = 0, yMin = Infinity, yMax = -Infinity;
  for (const p of flat) { if (p[1] > len) len = p[1]; if (p[2] < yMin) yMin = p[2]; if (p[2] > yMax) yMax = p[2]; }
  // Lateral clusters (barrel centrelines) by histogram of x, using only the forward 45%
  // of the barrels (the breech end is joined by the gun house mantlet).
  const fwd = flat.filter((p) => p[1] > len * 0.55);
  const xs = fwd.map((p) => p[0]).sort((a, b) => a - b);
  const groups = [];
  for (const x of xs) {
    const g = groups[groups.length - 1];
    if (g && x - g.last < 0.2) { g.sum += x; g.n++; g.last = x; g.max = x; } else groups.push({ sum: x, n: 1, last: x, min: x, max: x });
  }
  // Barrels are hollow tubes, so each shows up as two wall clusters: merge clusters whose
  // gap is under a barrel diameter.
  const merged = [];
  for (const g of groups.filter((q) => q.n > fwd.length * 0.02)) {
    const m = merged[merged.length - 1];
    if (m && g.min - m.max < 0.9) { m.sum += g.sum; m.n += g.n; m.max = g.max; } else merged.push({ ...g });
  }
  const barrels = merged.map((g) => ({ x: (g.min + g.max) / 2, halfW: (g.max - g.min) / 2 }));
  return { elev, rear: { d: rearD * s, y: rearY }, length: len, barrels, radius: Math.min(...barrels.map((b) => b.halfW)), yMin, yMax };
}

// ---------------------------------------------------------------- main
const t0 = Date.now();
console.log('parsing', objPath);
const src = await parseObj(objPath);
const baseDir = path.dirname(objPath);
const mtl = parseMtl(src.mtllib ? path.join(baseDir, src.mtllib) : null);
console.log(`  ${src.pos.length / 3} verts, ${src.triM.length} tris, ${src.mats.length} materials (${((Date.now() - t0) / 1000).toFixed(1)} s)`);

const { wpos, tw, comp, info } = weldAndComponents(src.pos, src.triP);
console.log(`  ${wpos.length / 3} welded verts, ${info.length} components`);

// Global frame from the hull (component with the most triangles).
const hullComp = info.reduce((a, b) => (b.tris > a.tris ? b : a));
let zMin = Infinity, zMax = -Infinity;
for (let i = 2; i < wpos.length; i += 3) { if (wpos[i] < zMin) zMin = wpos[i]; if (wpos[i] > zMax) zMax = wpos[i]; }
SCALE = TARGET_LENGTH_M / (zMax - zMin);
CZ = (zMin + zMax) / 2;
// Vertical centre: middle of the main hull body, keel (model y ~ -17.5) to main deck
// (~ +12.5), read off the orthographic side render. Measuring it automatically picks up
// the bridge tower and ventral bridge, which pull it far off the hull body.
CY = Number(opt('--center-y', -2.5));
console.log(`  frame: scale ${SCALE.toFixed(5)} m/unit, cz ${CZ.toFixed(2)}, cy ${CY.toFixed(2)}`);

// Classify components.
const compRole = new Array(info.length).fill('hull');
const inBox = (c, box) => c[0] >= box[0][0] && c[0] <= box[0][1] && c[1] >= box[1][0] && c[1] <= box[1][1] && c[2] >= box[2][0] && c[2] <= box[2][1];
for (const I of info) {
  if (I.id === hullComp.id) continue;
  for (const T of TURRETS) if (I.diag < 40 && inBox(I.c, T.box)) { compRole[I.id] = T.id; break; }
}
// Pods
const podComps = info.filter((I) => compRole[I.id] === 'hull' && I.diag < POD_REGION.maxDiag && Math.abs(I.c[0]) > POD_REGION.minAbsX && I.c[1] > POD_REGION.y[0] && I.c[1] < POD_REGION.y[1] && I.c[2] > POD_REGION.z[0] && I.c[2] < POD_REGION.z[1]);
const clusters = [];
for (const I of podComps) {
  let f = clusters.find((k) => Math.hypot(k.c[0] - I.c[0], k.c[1] - I.c[1], k.c[2] - I.c[2]) < POD_REGION.clusterRadius);
  if (!f) { f = { c: [...I.c], members: [], tris: 0, mn: [...I.mn], mx: [...I.mx] }; clusters.push(f); }
  f.members.push(I.id); f.tris += I.tris;
  for (let a = 0; a < 3; a++) { f.mn[a] = Math.min(f.mn[a], I.mn[a]); f.mx[a] = Math.max(f.mx[a], I.mx[a]); }
  f.c = [0, 1, 2].map((a) => (f.mn[a] + f.mx[a]) / 2);
}
const pods = clusters.filter((k) => k.tris >= POD_REGION.minTris && Math.hypot(k.mx[0] - k.mn[0], k.mx[1] - k.mn[1], k.mx[2] - k.mn[2]) < 7);
for (const k of pods) for (const id of k.members) compRole[id] = 'pod';
console.log(`  ${pods.length} side gun pods -> flak mounts`);

// Split triangles by role.
const roleTris = new Map();
for (let t = 0; t < comp.length; t++) {
  const I = info[comp[t]];
  let role = compRole[I.id];
  if (role === 'hull' && I.diag < GREEBLE_MIN_DIAG) role = 'drop';
  let arr = roleTris.get(role);
  if (!arr) roleTris.set(role, (arr = []));
  arr.push(t);
}

// Source colours and spatial index (built over every kept source triangle).
console.log('sampling textures');
const tex = loadTextures(src.mats, mtl, baseDir);
const srcCol = sourceTriangleColors(src, tex);

// Within a turret: the house is the component group around the ring; barrels are the
// long thin component(s) reaching forward of it.
function splitTurret(T) {
  const tris = roleTris.get(T.id) || [];
  const comps = new Map();
  for (const t of tris) { const id = comp[t]; if (!comps.has(id)) comps.set(id, []); comps.get(id).push(t); }
  const s = T.facing === 'fore' ? -1 : 1;
  // House: the component with the largest footprint (x extent * z extent) that is not long and thin.
  const list = [...comps.keys()].map((id) => info[id]);
  const barrelSet = list.filter((I) => (I.mx[2] - I.mn[2]) > 6 && (I.mx[2] - I.mn[2]) > 1.8 * (I.mx[0] - I.mn[0]));
  const barrelIds = new Set(barrelSet.map((I) => I.id));
  // Ring centre: footprint centre of the largest house component (the turret body itself;
  // small fittings inside the box would otherwise drag the centre).
  const body = list.filter((I) => !barrelIds.has(I.id)).reduce((a, b) => (b.tris > a.tris ? b : a));
  const mn = body.mn, mx = body.mx;
  // House = parts inside the body footprint (+0.5). Parts in front of it are barrel sleeves
  // that must elevate with the barrels; they are replaced by the procedural barrels.
  const inBody = (I) => I.c[0] >= mn[0] - 0.5 && I.c[0] <= mx[0] + 0.5 && I.c[2] >= mn[2] - 0.5 && I.c[2] <= mx[2] + 0.5;
  const houseTris = [], barrelTris = [];
  for (const [id, arr] of comps) {
    if (barrelIds.has(id)) barrelTris.push(...arr);
    else if (inBody(info[id])) houseTris.push(...arr);
  }
  const pivot = [(mn[0] + mx[0]) / 2, mn[1], (mn[2] + mx[2]) / 2];
  return { houseTris, barrelTris, pivot, houseBounds: { mn, mx }, s };
}

const out = { turrets: [], templates: {} };
const G = buildTriGrid(wpos, tw, [...(roleTris.get('hull') || []), ...TURRETS.flatMap((T) => roleTris.get(T.id) || [])], 1.0);

const allTriPalCols = [];
const pending = [];

// Hull
{
  const mesh = voxelRemesh(wpos, tw, roleTris.get('hull'), HULL_VOXEL);
  console.log(`  hull voxel remesh ${mesh.grid.join('x')} -> ${mesh.idx.length / 3} tris`);
  const idx = simplify(mesh, HULL_TARGET_TRIS, 'hull', 0.002);
  const { col, area } = colorSimplified(mesh.pos, idx, G, srcCol);
  pending.push({ key: 'hull', mesh, idx, col, area, transform: toShip });
}

// Turrets: per-turret measurements; one house template per type (from the first turret of that type).
for (const T of TURRETS) {
  const S = splitTurret(T);
  const br = measureBarrels(wpos, tw, S.barrelTris, T.facing);
  console.log(`  ${T.id}: house ${S.houseTris.length} tris, barrels ${S.barrelTris.length} tris, elev ${(br.elev * 180 / Math.PI).toFixed(1)} deg, ` +
    `len ${br.length.toFixed(2)}, r ${br.radius.toFixed(2)}, barrels at x ${br.barrels.map((b) => (b.x - S.pivot[0]).toFixed(2)).join('/')}, pivot ${S.pivot.map((x) => x.toFixed(1)).join(',')}`);
  const pivotShip = toShip(S.pivot[0], S.pivot[1], S.pivot[2]);
  // Barrel trunnion relative to the ring pivot, in the turret's local frame (+X = firing direction).
  const trunnion = [Math.abs(br.rear.d - S.pivot[2]) * SCALE * (Math.sign((br.rear.d - S.pivot[2]) * S.s) || 1), 0, (br.rear.y - S.pivot[1]) * SCALE];
  out.turrets.push({
    id: T.id, type: T.type, facing: T.facing,
    restYaw: T.facing === 'fore' ? 0 : Math.PI,
    pivot: pivotShip.map((x) => +x.toFixed(3)),
    trunnion: trunnion.map((x) => +x.toFixed(3)),
    modelElevationDeg: +((br.elev * 180) / Math.PI).toFixed(1),
  });
  if (!out.templates[T.type]) {
    // Turret-local frame: origin at the ring pivot, +X along the rest firing direction, +Z up.
    const s = S.s;
    const P = S.pivot;
    const local = (mx, my, mz) => [(mz - P[2]) * s * SCALE, (mx - P[0]) * s * SCALE, (my - P[1]) * SCALE];
    const mesh = voxelRemesh(wpos, tw, S.houseTris, HOUSE_VOXEL);
    const idx = simplify(mesh, HOUSE_TARGET_TRIS[T.type], `${T.type} house (${T.id})`, 0.01);
    const { col, area } = colorSimplified(mesh.pos, idx, G, srcCol);
    pending.push({ key: T.type, mesh, idx, col, area, transform: local });
    const barrelCol = (() => {
      let r = 0, g = 0, b = 0, n = 0;
      for (const t of S.barrelTris) { r += srcCol[t * 3]; g += srcCol[t * 3 + 1]; b += srcCol[t * 3 + 2]; n++; }
      return [r / n, g / n, b / n];
    })();
    out.templates[T.type] = {
      barrels: {
        count: br.barrels.length,
        // Evenly spaced about the turret centreline (wall clustering can drop an outer
        // wall, which biases individual centres; the mean spacing is robust).
        offsets: (() => {
          const xs = br.barrels.map((b) => b.x).sort((a, b) => a - b);
          const sp = xs.length > 1 ? (xs[xs.length - 1] - xs[0]) / (xs.length - 1) : 0;
          return xs.map((_, i) => +((i - (xs.length - 1) / 2) * sp * SCALE).toFixed(3));
        })(),
        radius: +(br.radius * SCALE).toFixed(3),
        length: +(br.length * SCALE).toFixed(3),
        trunnion: trunnion.map((x) => +x.toFixed(3)),
      },
      barrelColor: barrelCol.map((x) => +x.toFixed(3)),
    };
  }
}

// Palette over every simplified triangle (area weighted).
{
  const cols = [], w = [];
  for (const p of pending) { for (let i = 0; i < p.col.length; i++) cols.push(p.col[i]); for (const a of p.area) w.push(a); }
  const { palette, assign } = kmeans(new Float32Array(cols), new Float32Array(w), PALETTE_SIZE);
  out.palette = palette.map((c) => c.map((x) => +x.toFixed(4)));
  let off = 0;
  for (const p of pending) {
    const n = p.idx.length / 3;
    const triPal = assign.subarray(off, off + n);
    off += n;
    const enc = encodeMesh(p.mesh.pos, p.idx, triPal, p.transform);
    if (p.key === 'hull') out.hull = enc; else out.templates[p.key].house = enc;
  }
}

// Flak mounts: pod centres in ship frame, with the outward side.
out.flakMounts = pods
  .map((k) => {
    const c = toShip(k.c[0], k.c[1], k.c[2]);
    return { pos: c.map((x) => +x.toFixed(2)), side: c[1] >= 0 ? 'port' : 'starboard', size: +((k.mx[1] - k.mn[1]) * SCALE).toFixed(2) };
  })
  .sort((a, b) => b.pos[0] - a.pos[0] || b.pos[1] - a.pos[1]);

// Main gun (Wave Motion Gun) bore: the square opening high on the bow face, read off a
// depth-coloured head-on render of the bow (centre model y ~ 9.4, ~2.3 units across).
// The muzzle sits at the bow tip (the bore is recessed into the forked prow).
{
  const BORE_Y = 9.4, BORE_HALF = 1.15;
  out.mainGunMuzzle = { pos: toShip(0, BORE_Y, zMin).map((x) => +x.toFixed(3)), radius: +(BORE_HALF * SCALE).toFixed(3) };
}
// Engine nozzle: the stern-most hull surface on the centreline (the stern fins reach
// further aft than the nozzle, so they are excluded by |x| < 4).
{
  let zEnd = -Infinity;
  for (let t = 0; t < comp.length; t++) {
    if (comp[t] !== hullComp.id) continue;
    for (let j = 0; j < 3; j++) { const w = tw[t * 3 + j] * 3; if (Math.abs(wpos[w]) < 4 && Math.abs(wpos[w + 1] - CY) < 12 && wpos[w + 2] > zEnd) zEnd = wpos[w + 2]; }
  }
  // Nozzle radius from the beam extent of the stern face around the centreline.
  let xMax = 0, yLo = Infinity, yHi = -Infinity;
  for (let t = 0; t < comp.length; t++) {
    if (comp[t] !== hullComp.id) continue;
    for (let j = 0; j < 3; j++) {
      const w = tw[t * 3 + j] * 3;
      if (wpos[w + 2] > zEnd - 1.5 && Math.abs(wpos[w + 1] - CY) < 12) { xMax = Math.max(xMax, Math.abs(wpos[w])); yLo = Math.min(yLo, wpos[w + 1]); yHi = Math.max(yHi, wpos[w + 1]); }
    }
  }
  yHi = Math.max(yHi, yLo); // guard
  if (xMax > 0) { const yMid = (yLo + yHi) / 2; yLo = yMid - xMax; yHi = yMid + xMax; }
  const yC = (yLo + yHi) / 2;
  out.engineNozzle = { pos: toShip(0, yC, zEnd).map((x) => +x.toFixed(3)), radius: +(((yHi - yLo) / 2) * SCALE).toFixed(3) };
}
out.length = TARGET_LENGTH_M;
out.bounds = out.hull.bounds;

const header = `// GENERATED by scripts/build-yamato-model.mjs. Do not edit by hand.
// Simplified Space Battleship Yamato (dreadnought) model for the renderer.
// Ship-local three.js frame: nose +X, port +Y, dorsal +Z, metres.
// Meshes: int16 positions (value * posScale + posOffset), per-vertex palette indices,
// u16/u32 triangle indices, all base64. Render flat-shaded with vertex colours.
`;
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, header + 'export const YAMATO_MODEL = ' + JSON.stringify(out, null, 1) + ';\n');
const tot = out.hull.triangleCount + Object.values(out.templates).reduce((s, t) => s + t.house.triangleCount, 0);
console.log(`wrote ${OUT} (${(fs.statSync(OUT).size / 1024).toFixed(0)} KB, ${tot} tris incl. house templates, ${out.flakMounts.length} flak mounts) in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

if (DEBUG_DIR) {
  fs.mkdirSync(DEBUG_DIR, { recursive: true });
  fs.writeFileSync(path.join(DEBUG_DIR, 'roles.json'), JSON.stringify({ pods: pods.map((k) => k.c), turrets: TURRETS.map((T) => ({ id: T.id, tris: (roleTris.get(T.id) || []).length })) }));
}
