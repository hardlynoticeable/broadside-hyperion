#!/usr/bin/env node
/**
 * Extracts and optimizes the Original Series Battlestar Galactica hull from
 * `battlesta_galactica_1987__alpha_bay_flight_ops.glb` into
 * `public/js/galactica-model-data.js` using pure Node.js (zero npm deps).
 *
 * The source GLB is a 1.09M-triangle hangar diorama (`BSG carrier CARRIER` +
 * intact port flight pod `BSG carrier Bay RIGHT.002` + roof-cutaway starboard
 * flight pod `BSG carrier Bay RIGHT` + 4 `BSG carrier Engine` plates + ~890k tris
 * of interior Vipers, launch tubes, shuttles, and deck markings).
 *
 * This builder preserves the exact flat armor planes, straight launch-deck lines,
 * and smooth hull curves directly from the source CAD/GLB geometry (avoiding
 * coarse voxelization bumps):
 *   1. Strips all interior diorama props (Vipers, launch tubes, shuttles, planes).
 *   2. Replaces the cutaway starboard pod with a mirrored copy of the intact port
 *      pod across the ship's centerline (CX = 32.255) so both pods are complete.
 *   3. Welds coincident vertices and filters out tiny noisy surface micro-greebles
 *      while keeping canonical raw extents (`600 m` length alignment).
 *   4. Inserts dark recessed hangar bay plugs inside both flight pods so hollow
 *      bay openings show clean dark hangar bulkheads and floors.
 *   5. Orients every component & exposed triangle outward via signed volume and
 *      3D spatial-grid ray-parity verification.
 *   6. Simplifies with Garland-Heckbert QEM (`decimateQEM`) down to ~15,000 tris
 *      while preserving boundaries and material seams.
 *   7. Splits vertices across sharp creases (> 34 deg) so smooth curves (bow nose,
 *      CIC domes, engine nacelles, pod prows) interpolate cleanly while flat decks
 *      and launch-deck edges remain crisp and flat.
 *   8. Encodes in the shared int16 + palette + base64 format used by the renderer.
 *
 * Frame conversion:
 *   GLB local: +X starboard / -X port (center CX=32.255), +Y bow / -Y stern, +Z dorsal
 *   Ship/Three.js: +X bow, +Y port, +Z dorsal, metres, scaled to TARGET_LENGTH_M
 *
 * Usage:
 *   node scripts/build-galactica-model.mjs [input.glb] [--out public/js/galactica-model-data.js] [--tris 15000] [--length 600]
 */

import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_IN = 'battlesta_galactica_1987__alpha_bay_flight_ops.glb';
const DEFAULT_OUT = 'public/js/galactica-model-data.js';

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};

const IN_PATH = args[0] && !args[0].startsWith('--') ? args[0] : DEFAULT_IN;
const OUT_PATH = opt('--out', DEFAULT_OUT);
const TARGET_LENGTH_M = Number(opt('--length', 600));
const HULL_TARGET_TRIS = Number(opt('--tris', 15000));
const CREASE_DEG = Number(opt('--crease', 34));

const GLB_CENTER_X = 32.255;
const CARRIER_MESH_IDS = [0, 1, 2, 3, 4, 5];
const PORT_BAY_MESH_IDS = [72, 73];
const ENGINE_MESH_ID = 32;

// ---------------------------------------------------------------------------
// 1. Pure-Node GLB (glTF 2.0) Extractor & Vertex Welding
// ---------------------------------------------------------------------------

function linearToSrgb(c) {
  const clamped = Math.max(0, Math.min(1, c));
  if (clamped <= 0.0031308) return 12.92 * clamped;
  return 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
}

function parseGlb(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.toString('ascii', 0, 4) !== 'glTF') {
    throw new Error(`Not a GLB file: ${filePath}`);
  }
  const jsonLen = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
  const binOff = 20 + jsonLen + 8;

  const readAccessor = (idx) => {
    const acc = gltf.accessors[idx];
    const bv = gltf.bufferViews[acc.bufferView];
    const off = binOff + (bv.byteOffset || 0) + (acc.byteOffset || 0);
    const compCount = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[acc.type];
    const len = acc.count * compCount;
    if (acc.componentType === 5126) return new Float32Array(buf.buffer, buf.byteOffset + off, len);
    if (acc.componentType === 5123) return new Uint16Array(buf.buffer, buf.byteOffset + off, len);
    if (acc.componentType === 5125) return new Uint32Array(buf.buffer, buf.byteOffset + off, len);
    throw new Error(`Unsupported accessor componentType ${acc.componentType}`);
  };

  return { gltf, readAccessor };
}

function buildWeldedGroup({ gltf, readAccessor }, meshIds, mirrorX = false, weldTol = 0.01) {
  const vmap = new Map();
  const pos = [];
  const tris = [];
  const invTol = 1 / weldTol;

  for (const mi of meshIds) {
    const mesh = gltf.meshes[mi];
    if (!mesh) throw new Error(`Missing GLB mesh index ${mi}`);
    for (const p of mesh.primitives) {
      const pArr = readAccessor(p.attributes.POSITION);
      const iArr = p.indices !== undefined ? readAccessor(p.indices) : null;
      const remap = new Int32Array(pArr.length / 3);
      for (let i = 0; i < pArr.length / 3; i++) {
        const x = mirrorX ? 2 * GLB_CENTER_X - pArr[i * 3] : pArr[i * 3];
        const y = pArr[i * 3 + 1];
        const z = pArr[i * 3 + 2];
        const k = `${Math.round(x * invTol)},${Math.round(y * invTol)},${Math.round(z * invTol)}`;
        let id = vmap.get(k);
        if (id === undefined) {
          id = pos.length / 3;
          vmap.set(k, id);
          pos.push(x, y, z);
        }
        remap[i] = id;
      }
      const nt = iArr ? iArr.length / 3 : pArr.length / 9;
      for (let t = 0; t < nt; t++) {
        const a = remap[iArr ? iArr[t * 3] : t * 3];
        const b = remap[iArr ? iArr[t * 3 + 1] : t * 3 + 1];
        const c = remap[iArr ? iArr[t * 3 + 2] : t * 3 + 2];
        if (a !== b && b !== c && c !== a) {
          if (mirrorX) tris.push(a, c, b);
          else tris.push(a, b, c);
        }
      }
    }
  }
  return { pos: new Float64Array(pos), tris: new Int32Array(tris) };
}

function extractGalacticaMetadata(glb) {
  const { gltf, readAccessor } = glb;

  // Extract engine nozzle ellipses from ENGINE_MESH_ID
  const engPos = readAccessor(gltf.meshes[ENGINE_MESH_ID].primitives[0].attributes.POSITION);
  const clusters = [
    { xMin: -55, xMax: -25 },
    { xMin: -20, xMax: 15 },
    { xMin: 50, xMax: 88 },
    { xMin: 90, xMax: 125 },
  ];
  const rawEngineNozzles = clusters.map((cl) => {
    const mn = [Infinity, Infinity, Infinity];
    const mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < engPos.length; i += 3) {
      const x = engPos[i];
      if (x < cl.xMin || x > cl.xMax) continue;
      for (let a = 0; a < 3; a++) {
        mn[a] = Math.min(mn[a], engPos[i + a]);
        mx[a] = Math.max(mx[a], engPos[i + a]);
      }
    }
    return {
      cx: 0.5 * (mn[0] + mx[0]),
      cy: 0.5 * (mn[1] + mx[1]),
      cz: 0.5 * (mn[2] + mx[2]),
      rx: 0.5 * (mx[0] - mn[0]),
      rz: 0.5 * (mx[2] - mn[2]),
    };
  });

  // Extract hull & engine sRGB colors from GLB materials
  const hullMat = gltf.materials.find((m) => m.name === 'Shipskin.002');
  const engMat = gltf.materials.find((m) => m.name === 'MainEngine');
  const hullLin = hullMat?.pbrMetallicRoughness?.baseColorFactor?.slice(0, 3) || [0.1385, 0.1760, 0.2123];
  const engLin = engMat?.pbrMetallicRoughness?.baseColorFactor?.slice(0, 3) || [0.0577, 0.5874, 0.8000];
  const hullSrgb = hullLin.map((c) => +linearToSrgb(c).toFixed(4));
  const recessSrgb = hullLin.map((c) => +linearToSrgb(c * 0.36).toFixed(4));
  const engineSrgb = engLin.map((c) => +linearToSrgb(c).toFixed(4));

  return {
    rawEngineNozzles,
    palette: [hullSrgb, recessSrgb, engineSrgb],
  };
}

// ---------------------------------------------------------------------------
// 2. Micro-Greeble Filtering, Bay Plugs & Spatial-Grid Outward Orientation
// ---------------------------------------------------------------------------

function filterLargeComponents(group, minExtentGlb = 26, minArea = 1800, keepAll = false) {
  if (keepAll) {
    return {
      pos: group.pos,
      tris: group.tris,
      compInfo: [{ start: 0, count: group.tris.length / 3, vol: 1e6, area: 1e4 }],
    };
  }
  const { pos, tris } = group;
  const nv = pos.length / 3;
  const nt = tris.length / 3;
  const par = new Int32Array(nv);
  for (let i = 0; i < nv; i++) par[i] = i;
  const find = (x) => {
    while (par[x] !== x) {
      par[x] = par[par[x]];
      x = par[x];
    }
    return x;
  };
  const unite = (a, b) => {
    a = find(a);
    b = find(b);
    if (a !== b) par[a] = b;
  };
  for (let t = 0; t < nt; t++) {
    unite(tris[t * 3], tris[t * 3 + 1]);
    unite(tris[t * 3 + 1], tris[t * 3 + 2]);
  }

  const comps = new Map();
  for (let t = 0; t < nt; t++) {
    const c = find(tris[t * 3]);
    let s = comps.get(c);
    if (!s) {
      s = { tris: [], vol: 0, area: 0, mn: [Infinity, Infinity, Infinity], mx: [-Infinity, -Infinity, -Infinity] };
      comps.set(c, s);
    }
    s.tris.push(t);
    const a = tris[t * 3] * 3;
    const b = tris[t * 3 + 1] * 3;
    const d = tris[t * 3 + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[d] - pos[a], vy = pos[d + 1] - pos[a + 1], vz = pos[d + 2] - pos[a + 2];
    s.area += 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    s.vol += (
      pos[a] * (pos[b + 1] * pos[d + 2] - pos[b + 2] * pos[d + 1]) -
      pos[a + 1] * (pos[b] * pos[d + 2] - pos[b + 2] * pos[d]) +
      pos[a + 2] * (pos[b] * pos[d + 1] - pos[b + 1] * pos[d])
    ) / 6;
    for (const p of [a, b, d]) {
      for (let k = 0; k < 3; k++) {
        if (pos[p + k] < s.mn[k]) s.mn[k] = pos[p + k];
        if (pos[p + k] > s.mx[k]) s.mx[k] = pos[p + k];
      }
    }
  }

  const outTris = [];
  const compInfo = [];
  for (const s of comps.values()) {
    const ext = Math.max(s.mx[0] - s.mn[0], s.mx[1] - s.mn[1], s.mx[2] - s.mn[2]);
    if (ext < minExtentGlb || s.area < minArea) continue;
    const start = outTris.length / 3;
    for (const t of s.tris) outTris.push(tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]);
    compInfo.push({ start, count: s.tris.length, vol: s.vol, area: s.area });
  }
  return { pos, tris: new Int32Array(outTris), compInfo };
}

/**
 * Recessed dark hangar bay bulkheads & floor/ceiling slabs closing the hollow
 * flight-pod diorama cavities so bay openings render cleanly from any angle.
 */
function makePodBayPlug(mirrorX = false) {
  const vx = (x) => (mirrorX ? 2 * GLB_CENTER_X - x : x);
  const boxes = [
    { x0: -155, x1: -111, y0: -212, y1: 278, z0: 82.0, z1: 106.5 },
    { x0: -154, x1: -112, y0: -212, y1: 256, z0: 106.0, z1: 121.5 },
    { x0: -155, x1: -111, y0: -246, y1: -190, z0: 81.5, z1: 88.4 },
    { x0: -155, x1: -111, y0: 235, y1: 286, z0: 81.5, z1: 87.9 },
    { x0: -154, x1: -112, y0: 235, y1: 282, z0: 118.0, z1: 122.2 },
  ];
  const rawFaces = [
    [0, 3, 2], [0, 2, 1],
    [4, 5, 6], [4, 6, 7],
    [0, 1, 5], [0, 5, 4],
    [2, 3, 7], [2, 7, 6],
    [0, 4, 7], [0, 7, 3],
    [1, 2, 6], [1, 6, 5],
  ];
  const verts = [];
  const tris = [];
  for (const b of boxes) {
    const base = verts.length / 3;
    const bv = [
      [vx(b.x0), b.y0, b.z0], [vx(b.x1), b.y0, b.z0], [vx(b.x1), b.y1, b.z0], [vx(b.x0), b.y1, b.z0],
      [vx(b.x0), b.y0, b.z1], [vx(b.x1), b.y0, b.z1], [vx(b.x1), b.y1, b.z1], [vx(b.x0), b.y1, b.z1],
    ];
    for (const p of bv) verts.push(p[0], p[1], p[2]);
    for (const [f0, f1, f2] of rawFaces) {
      if (mirrorX) tris.push(base + f0, base + f2, base + f1);
      else tris.push(base + f0, base + f1, base + f2);
    }
  }
  return {
    pos: new Float64Array(verts),
    tris: new Int32Array(tris),
    compInfo: [{ start: 0, count: tris.length / 3, vol: 1e6, area: 1e4 }],
  };
}

function buildRayGrid(groups, cellSize = 12.0) {
  const mn = [Infinity, Infinity, Infinity];
  const mx = [-Infinity, -Infinity, -Infinity];
  const trisData = [];
  for (const g of groups) {
    const { pos, tris } = g;
    for (let i = 0; i < pos.length; i += 3) {
      for (let a = 0; a < 3; a++) {
        if (pos[i + a] < mn[a]) mn[a] = pos[i + a];
        if (pos[i + a] > mx[a]) mx[a] = pos[i + a];
      }
    }
    for (let t = 0; t < tris.length; t += 3) {
      const a = tris[t] * 3;
      const b = tris[t + 1] * 3;
      const c = tris[t + 2] * 3;
      const ax = pos[a], ay = pos[a + 1], az = pos[a + 2];
      const bx = pos[b], by = pos[b + 1], bz = pos[b + 2];
      const cx = pos[c], cy = pos[c + 1], cz = pos[c + 2];
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      if (Math.hypot(nx, ny, nz) < 1e-10) continue;
      trisData.push({ ax, ay, az, e1x: ux, e1y: uy, e1z: uz, e2x: vx, e2y: vy, e2z: vz });
    }
  }
  const o = mn.map((x) => x - cellSize);
  const N = mx.map((x, a) => Math.ceil((x - o[a]) / cellSize) + 2);
  const [NX, NY, NZ] = N;
  const cells = new Map();
  const cid = (i, j, k) => (k * NY + j) * NX + i;

  for (let tid = 0; tid < trisData.length; tid++) {
    const tr = trisData[tid];
    const bx = tr.ax + tr.e1x, by = tr.ay + tr.e1y, bz = tr.az + tr.e1z;
    const cx = tr.ax + tr.e2x, cy = tr.ay + tr.e2y, cz = tr.az + tr.e2z;
    const i0 = Math.max(0, Math.floor((Math.min(tr.ax, bx, cx) - o[0]) / cellSize));
    const i1 = Math.min(NX - 1, Math.floor((Math.max(tr.ax, bx, cx) - o[0]) / cellSize));
    const j0 = Math.max(0, Math.floor((Math.min(tr.ay, by, cy) - o[1]) / cellSize));
    const j1 = Math.min(NY - 1, Math.floor((Math.max(tr.ay, by, cy) - o[1]) / cellSize));
    const k0 = Math.max(0, Math.floor((Math.min(tr.az, bz, cz) - o[2]) / cellSize));
    const k1 = Math.min(NZ - 1, Math.floor((Math.max(tr.az, bz, cz) - o[2]) / cellSize));
    for (let k = k0; k <= k1; k++) {
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const id = cid(i, j, k);
          let arr = cells.get(id);
          if (!arr) { arr = []; cells.set(id, arr); }
          arr.push(tid);
        }
      }
    }
  }

  let stamp = 0;
  const seen = new Int32Array(trisData.length);
  const rayStats = (ox, oy, oz, dx, dy, dz) => {
    stamp++;
    let i = Math.floor((ox - o[0]) / cellSize);
    let j = Math.floor((oy - o[1]) / cellSize);
    let k = Math.floor((oz - o[2]) / cellSize);
    if (i < 0 || i >= NX || j < 0 || j >= NY || k < 0 || k >= NZ) return { hits: 0, nearest: Infinity };

    const stepX = dx >= 0 ? 1 : -1;
    const stepY = dy >= 0 ? 1 : -1;
    const stepZ = dz >= 0 ? 1 : -1;
    const tDeltaX = Math.abs(dx) > 1e-12 ? cellSize / Math.abs(dx) : 1e30;
    const tDeltaY = Math.abs(dy) > 1e-12 ? cellSize / Math.abs(dy) : 1e30;
    const tDeltaZ = Math.abs(dz) > 1e-12 ? cellSize / Math.abs(dz) : 1e30;
    let tMaxX = Math.abs(dx) > 1e-12 ? ((o[0] + (i + (dx >= 0 ? 1 : 0)) * cellSize) - ox) / dx : 1e30;
    let tMaxY = Math.abs(dy) > 1e-12 ? ((o[1] + (j + (dy >= 0 ? 1 : 0)) * cellSize) - oy) / dy : 1e30;
    let tMaxZ = Math.abs(dz) > 1e-12 ? ((o[2] + (k + (dz >= 0 ? 1 : 0)) * cellSize) - oz) / dz : 1e30;

    let hits = 0;
    let nearest = Infinity;
    while (i >= 0 && i < NX && j >= 0 && j < NY && k >= 0 && k < NZ) {
      const arr = cells.get(cid(i, j, k));
      if (arr) {
        for (let idx = 0; idx < arr.length; idx++) {
          const tid = arr[idx];
          if (seen[tid] === stamp) continue;
          seen[tid] = stamp;
          const tr = trisData[tid];
          const hx = dy * tr.e2z - dz * tr.e2y;
          const hy = dz * tr.e2x - dx * tr.e2z;
          const hz = dx * tr.e2y - dy * tr.e2x;
          const a = tr.e1x * hx + tr.e1y * hy + tr.e1z * hz;
          if (Math.abs(a) < 1e-10) continue;
          const f = 1 / a;
          const sx = ox - tr.ax, sy = oy - tr.ay, sz = oz - tr.az;
          const u = f * (sx * hx + sy * hy + sz * hz);
          if (u < 0 || u > 1) continue;
          const qx = sy * tr.e1z - sz * tr.e1y;
          const qy = sz * tr.e1x - sx * tr.e1z;
          const qz = sx * tr.e1y - sy * tr.e1x;
          const v = f * (dx * qx + dy * qy + dz * qz);
          if (v < 0 || u + v > 1) continue;
          const t = f * (tr.e2x * qx + tr.e2y * qy + tr.e2z * qz);
          if (t > 0.08) {
            hits++;
            if (t < nearest) nearest = t;
          }
        }
      }
      if (tMaxX < tMaxY) {
        if (tMaxX < tMaxZ) { i += stepX; tMaxX += tDeltaX; }
        else { k += stepZ; tMaxZ += tDeltaZ; }
      } else {
        if (tMaxY < tMaxZ) { j += stepY; tMaxY += tDeltaY; }
        else { k += stepZ; tMaxZ += tDeltaZ; }
      }
    }
    return { hits, nearest };
  };
  return { rayStats };
}

function orientFilteredGroup(group, rayGrid) {
  const { pos, tris, compInfo } = group;
  const { rayStats } = rayGrid;
  const oriented = [];
  let flippedComps = 0;
  let flippedSingle = 0;

  for (const c of compInfo) {
    let pFree = 0;
    let mFree = 0;
    const isBulky = Math.abs(c.vol) > c.area * 0.4;
    if (!isBulky) {
      for (let t = c.start; t < c.start + c.count; t++) {
        const a = tris[t * 3] * 3;
        const b = tris[t * 3 + 1] * 3;
        const d = tris[t * 3 + 2] * 3;
        const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
        const vx = pos[d] - pos[a], vy = pos[d + 1] - pos[a + 1], vz = pos[d + 2] - pos[a + 2];
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const len = Math.hypot(nx, ny, nz);
        if (len < 1e-10) continue;
        const area = 0.5 * len;
        nx /= len; ny /= len; nz /= len;
        const cx = (pos[a] + pos[b] + pos[d]) / 3;
        const cy = (pos[a + 1] + pos[b + 1] + pos[d + 1]) / 3;
        const cz = (pos[a + 2] + pos[b + 2] + pos[d + 2]) / 3;
        if (rayStats(cx, cy, cz, nx, ny, nz).hits === 0) pFree += area;
        if (rayStats(cx, cy, cz, -nx, -ny, -nz).hits === 0) mFree += area;
      }
    }
    const compFlip = isBulky ? (c.vol < 0) : (mFree > pFree);
    if (compFlip) flippedComps++;

    for (let t = c.start; t < c.start + c.count; t++) {
      let i0 = tris[t * 3], i1 = tris[t * 3 + 1], i2 = tris[t * 3 + 2];
      if (compFlip) { const tmp = i1; i1 = i2; i2 = tmp; }
      const a = i0 * 3, b = i1 * 3, d = i2 * 3;
      const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
      const vx = pos[d] - pos[a], vy = pos[d + 1] - pos[a + 1], vz = pos[d + 2] - pos[a + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);
      if (len > 1e-10) {
        nx /= len; ny /= len; nz /= len;
        const cx = (pos[a] + pos[b] + pos[d]) / 3;
        const cy = (pos[a + 1] + pos[b + 1] + pos[d + 1]) / 3;
        const cz = (pos[a + 2] + pos[b + 2] + pos[d + 2]) / 3;
        const pts = [
          [cx, cy, cz],
          [0.7 * pos[a] + 0.3 * cx, 0.7 * pos[a + 1] + 0.3 * cy, 0.7 * pos[a + 2] + 0.3 * cz],
          [0.7 * pos[b] + 0.3 * cx, 0.7 * pos[b + 1] + 0.3 * cy, 0.7 * pos[b + 2] + 0.3 * cz],
          [0.7 * pos[d] + 0.3 * cx, 0.7 * pos[d + 1] + 0.3 * cy, 0.7 * pos[d + 2] + 0.3 * cz],
        ];
        for (const [px, py, pz] of pts) {
          const rp = rayStats(px, py, pz, nx, ny, nz);
          const rm = rayStats(px, py, pz, -nx, -ny, -nz);
          if (rp.hits > 0 && rm.hits === 0) {
            const tmp = i1; i1 = i2; i2 = tmp;
            flippedSingle++;
            break;
          }
        }
      }
      oriented.push(i0, i1, i2);
    }
  }
  return { pos, tris: new Int32Array(oriented), flippedComps, flippedSingle };
}

// ---------------------------------------------------------------------------
// 3. Transform to Ship-Local Frame & Tag Engine / Recessed-Bay Palettes
// ---------------------------------------------------------------------------

function assembleShipMesh(parts, rawExtents, rawEngineNozzles) {
  const allPos = [];
  const allTris = [];
  const allMat = [];

  for (const part of parts) {
    const base = allPos.length / 3;
    for (let i = 0; i < part.pos.length; i++) allPos.push(part.pos[i]);
    for (let i = 0; i < part.tris.length; i++) allTris.push(base + part.tris[i]);
    const nt = part.tris.length / 3;
    for (let t = 0; t < nt; t++) {
      if (part.fixedMat !== undefined) {
        allMat.push(part.fixedMat);
        continue;
      }
      const i0 = part.tris[t * 3] * 3;
      const i1 = part.tris[t * 3 + 1] * 3;
      const i2 = part.tris[t * 3 + 2] * 3;
      const gx = (part.pos[i0] + part.pos[i1] + part.pos[i2]) / 3;
      const gy = (part.pos[i0 + 1] + part.pos[i1 + 1] + part.pos[i2 + 1]) / 3;
      const gz = (part.pos[i0 + 2] + part.pos[i1 + 2] + part.pos[i2 + 2]) / 3;
      const absDx = Math.abs(gx - GLB_CENTER_X);
      allMat.push(absDx > 125 && absDx < 208 && gy > -242 && gy < 282 && gz > 83 && gz < 126 ? 1 : 0);
    }
  }

  const { minY, maxY, minZ, maxZ } = rawExtents;
  const SCALE = TARGET_LENGTH_M / (maxY - minY);
  const CY = 0.5 * (minY + maxY);
  const CZ = 0.5 * (minZ + maxZ);

  const toShip = (gx, gy, gz) => [
    (gy - CY) * SCALE,
    -(gx - GLB_CENTER_X) * SCALE,
    (gz - CZ) * SCALE,
  ];

  const nv = allPos.length / 3;
  const shipPos = new Float64Array(allPos.length);
  for (let i = 0; i < nv; i++) {
    const [sx, sy, sz] = toShip(allPos[i * 3], allPos[i * 3 + 1], allPos[i * 3 + 2]);
    shipPos[i * 3] = sx;
    shipPos[i * 3 + 1] = sy;
    shipPos[i * 3 + 2] = sz;
  }

  const engineNozzles = rawEngineNozzles.map((n) => {
    const [sx, sy, sz] = toShip(n.cx, n.cy, n.cz);
    const ry = n.rx * SCALE;
    const rz = n.rz * SCALE;
    return {
      pos: [+sx.toFixed(3), +sy.toFixed(3), +sz.toFixed(3)],
      radius: +Math.sqrt(ry * rz).toFixed(3),
      ry: +ry.toFixed(3),
      rz: +rz.toFixed(3),
    };
  });

  return {
    pos: shipPos,
    tris: new Int32Array(allTris),
    triMat: new Uint8Array(allMat),
    SCALE,
    engineNozzles,
  };
}

// ---------------------------------------------------------------------------
// 4. Garland-Heckbert QEM Decimation (Preserving Boundaries & Material Seams)
// ---------------------------------------------------------------------------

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
      Math.hypot(x - mid[0], y - mid[1], z - mid[2]) <= Math.max(edgeLen * 1.25, 0.25)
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
    if (!isBoundary && !isSeam) continue;
    const pa = vPos[a], pb = vPos[b];
    const ex = pb[0] - pa[0], ey = pb[1] - pa[1], ez = pb[2] - pa[2];
    const elen = Math.hypot(ex, ey, ez);
    if (elen < 1e-10) continue;
    const mult = isSeam ? 40 : 8;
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
        if (dot <= 0.35) return true;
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
// 5. Crease-Angle Vertex Splitting for Smooth Curves + Crisp Flat Panels
// ---------------------------------------------------------------------------

function splitCreases(pos, tris, triMat, creaseDeg = 34) {
  const nv = pos.length / 3;
  const nt = tris.length / 3;
  const fNorm = new Float64Array(nt * 3);
  const vInc = Array.from({ length: nv }, () => []);

  for (let t = 0; t < nt; t++) {
    const i0 = tris[t * 3], i1 = tris[t * 3 + 1], i2 = tris[t * 3 + 2];
    const ux = pos[i1 * 3] - pos[i0 * 3], uy = pos[i1 * 3 + 1] - pos[i0 * 3 + 1], uz = pos[i1 * 3 + 2] - pos[i0 * 3 + 2];
    const vx = pos[i2 * 3] - pos[i0 * 3], vy = pos[i2 * 3 + 1] - pos[i0 * 3 + 1], vz = pos[i2 * 3 + 2] - pos[i0 * 3 + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    fNorm[t * 3] = nx / nl; fNorm[t * 3 + 1] = ny / nl; fNorm[t * 3 + 2] = nz / nl;
    vInc[i0].push(t, 0);
    vInc[i1].push(t, 1);
    vInc[i2].push(t, 2);
  }

  const cosThresh = Math.cos((creaseDeg * Math.PI) / 180);
  const outPos = [];
  const outPal = [];
  const outTris = new Int32Array(tris.length);

  for (let v = 0; v < nv; v++) {
    const list = vInc[v];
    if (list.length === 0) continue;
    const clusters = [];
    for (let k = 0; k < list.length; k += 2) {
      const t = list[k];
      const corner = list[k + 1];
      const mat = triMat[t];
      const nx = fNorm[t * 3], ny = fNorm[t * 3 + 1], nz = fNorm[t * 3 + 2];
      let placed = false;
      for (const cl of clusters) {
        if (cl.mat === mat && nx * cl.nx + ny * cl.ny + nz * cl.nz >= cosThresh) {
          cl.items.push(t, corner);
          cl.sx += nx; cl.sy += ny; cl.sz += nz;
          const l = Math.hypot(cl.sx, cl.sy, cl.sz) || 1;
          cl.nx = cl.sx / l; cl.ny = cl.sy / l; cl.nz = cl.sz / l;
          placed = true;
          break;
        }
      }
      if (!placed) clusters.push({ mat, sx: nx, sy: ny, sz: nz, nx, ny, nz, items: [t, corner] });
    }
    for (const cl of clusters) {
      const nIdx = outPos.length / 3;
      outPos.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
      outPal.push(cl.mat);
      for (let k = 0; k < cl.items.length; k += 2) {
        outTris[cl.items[k] * 3 + cl.items[k + 1]] = nIdx;
      }
    }
  }

  return {
    pos: new Float64Array(outPos),
    vertPal: new Uint8Array(outPal),
    tris: outTris,
  };
}

// ---------------------------------------------------------------------------
// 6. Compact Int16 + Base64 + Palette Encoder (matches nebulon-model-data.js)
// ---------------------------------------------------------------------------

function encodeSplitMesh(pos, vertPal, tris) {
  const mn = [Infinity, Infinity, Infinity];
  const mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      mn[a] = Math.min(mn[a], pos[i + a]);
      mx[a] = Math.max(mx[a], pos[i + a]);
    }
  }
  const scale = [0, 1, 2].map((a) => Math.max(1e-6, (mx[a] - mn[a]) / 65534));
  const offset = [0, 1, 2].map((a) => (mx[a] + mn[a]) / 2);
  const q = new Int16Array(pos.length);
  for (let i = 0; i < pos.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      q[i + a] = Math.round((pos[i + a] - offset[a]) / scale[a]);
    }
  }
  const vcount = vertPal.length;
  const I = vcount > 65535 ? new Uint32Array(tris) : new Uint16Array(tris);
  const b64 = (ta) => Buffer.from(ta.buffer, ta.byteOffset, ta.byteLength).toString('base64');

  return {
    vertexCount: vcount,
    triangleCount: tris.length / 3,
    posScale: scale.map((x) => +x.toPrecision(7)),
    posOffset: offset.map((x) => +x.toFixed(5)),
    position: b64(q),
    palette: b64(vertPal),
    indexType: vcount > 65535 ? 'u32' : 'u16',
    index: b64(I),
    bounds: {
      min: mn.map((x) => +x.toFixed(3)),
      max: mx.map((x) => +x.toFixed(3)),
    },
  };
}

// ---------------------------------------------------------------------------
// 7. Main Pipeline
// ---------------------------------------------------------------------------

function main() {
  const t0 = Date.now();
  const glb = parseGlb(IN_PATH);
  const meta = extractGalacticaMetadata(glb);

  const rawCarrier = buildWeldedGroup(glb, CARRIER_MESH_IDS, false);
  const rawPort = buildWeldedGroup(glb, PORT_BAY_MESH_IDS, false);
  const rawStbd = buildWeldedGroup(glb, PORT_BAY_MESH_IDS, true);
  const rawEng = buildWeldedGroup(glb, [ENGINE_MESH_ID], false);

  // Measure canonical length/vertical extents from unfiltered exterior geometry
  let minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const g of [rawCarrier, rawPort, rawStbd, rawEng]) {
    for (let i = 0; i < g.pos.length; i += 3) {
      if (g.pos[i + 1] < minY) minY = g.pos[i + 1];
      if (g.pos[i + 1] > maxY) maxY = g.pos[i + 1];
      if (g.pos[i + 2] < minZ) minZ = g.pos[i + 2];
      if (g.pos[i + 2] > maxZ) maxZ = g.pos[i + 2];
    }
  }
  const rawTrisTotal = (rawCarrier.tris.length + rawPort.tris.length + rawStbd.tris.length + rawEng.tris.length) / 3;
  console.log(`Welded Galactica exterior: ${rawTrisTotal} tris`);

  const fCarrier = filterLargeComponents(rawCarrier, 26, 1800, false);
  const fPort = filterLargeComponents(rawPort, 22, 1800, false);
  const fStbd = filterLargeComponents(rawStbd, 22, 1800, false);
  const fEng = filterLargeComponents(rawEng, 0, 0, true);
  const fPortPlug = makePodBayPlug(false);
  const fStbdPlug = makePodBayPlug(true);

  const rayGrid = buildRayGrid([fCarrier, fPort, fStbd, fEng, fPortPlug, fStbdPlug], 12.0);
  const oCarrier = orientFilteredGroup(fCarrier, rayGrid);
  const oPort = orientFilteredGroup(fPort, rayGrid);
  const oStbd = orientFilteredGroup(fStbd, rayGrid);

  console.log(
    `Cleaned & oriented: carrier=${oCarrier.tris.length / 3} (flippedComps=${oCarrier.flippedComps}, fixedFaces=${oCarrier.flippedSingle}), ` +
    `port=${oPort.tris.length / 3}, stbd=${oStbd.tris.length / 3}`
  );

  const ship = assembleShipMesh(
    [
      oCarrier,
      oPort,
      oStbd,
      { ...fEng, fixedMat: 2 },
      { ...fPortPlug, fixedMat: 1 },
      { ...fStbdPlug, fixedMat: 1 },
    ],
    { minY, maxY, minZ, maxZ },
    meta.rawEngineNozzles
  );

  const t1 = Date.now();
  const dec = decimateQEM(ship.pos, ship.tris, ship.triMat, HULL_TARGET_TRIS);
  console.log(`QEM decimated -> ${dec.pos.length / 3} verts, ${dec.tris.length / 3} tris (${Date.now() - t1} ms)`);

  const split = splitCreases(dec.pos, dec.tris, dec.triMat, CREASE_DEG);
  console.log(`Crease-split (${CREASE_DEG} deg) -> ${split.pos.length / 3} verts, ${split.tris.length / 3} tris`);

  const hull = encodeSplitMesh(split.pos, split.vertPal, split.tris);
  const out = {
    length: +TARGET_LENGTH_M,
    bounds: hull.bounds,
    palette: meta.palette,
    enginePaletteIndex: 2,
    hull,
    engineNozzles: ship.engineNozzles.map((n) => ({
      pos: n.pos,
      radius: n.radius,
    })),
  };

  const header = [
    '// GENERATED by scripts/build-galactica-model.mjs. Do not edit by hand.',
    '// Optimized Original Series Battlestar Galactica hull model for the renderer.',
    '// Ship-local three.js frame: nose +X, port +Y, dorsal +Z, metres.',
    '// Meshes: int16 positions (value * posScale + posOffset), per-vertex palette indices,',
    '// u16/u32 triangle indices, all base64. Crease-split for smooth curves & flat decks.',
  ].join('\n');

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, `${header}\nexport const GALACTICA_MODEL = ${JSON.stringify(out, null, 1)};\n`, 'utf8');

  const engTris = dec.triMat.reduce((s, m) => s + (m === 2 ? 1 : 0), 0);
  const bayTris = dec.triMat.reduce((s, m) => s + (m === 1 ? 1 : 0), 0);
  console.log(`Wrote ${OUT_PATH} (${(fs.statSync(OUT_PATH).size / 1024).toFixed(1)} KB) in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  console.log('Hull bounds:', hull.bounds, `tris=${hull.triangleCount} (engine=${engTris}, bay=${bayTris})`);
}

main();
