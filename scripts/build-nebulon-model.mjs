#!/usr/bin/env node
/**
 * Extracts and optimizes the Nebulon-B Frigate (`MECube.001`) from
 * `nebulon-b-low-poly/source/Nebulon-B.blend` (BLENDER-v304, 64-bit LE)
 * into `public/js/nebulon-model-data.js` using pure Node.js (zero npm deps).
 *
 * Frame conversion:
 *   Blender: +X lateral, +Y stern / -Y bow, +Z dorsal
 *   Ship/Three.js: +X bow, +Y port, +Z dorsal, metres, scaled to L = 300.0 m
 */

import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_IN = 'nebulon-b-low-poly/source/Nebulon-B.blend';
const DEFAULT_OUT = 'public/js/nebulon-model-data.js';

const TARGET_LENGTH_M = 300.0;
const FRIGATE_IMPORT_SCALE = TARGET_LENGTH_M / 60.0;
const HULL_TARGET_TRIS = 4500;
const TURRET_TARGET_TRIS = 92;
const GREEBLE_MIN_DIAG_M = 0.35 * FRIGATE_IMPORT_SCALE;
const ENGINE_MAT_INDEX = 6;

const TURRET_STATIONS = [
  { id: 'fwd_dorsal', pos: [24.87 * FRIGATE_IMPORT_SCALE, 0, 8.68 * FRIGATE_IMPORT_SCALE] },
  { id: 'fwd_ventral', pos: [26.56 * FRIGATE_IMPORT_SCALE, 0, -7.89 * FRIGATE_IMPORT_SCALE] },
  { id: 'mid_dorsal', pos: [-0.94 * FRIGATE_IMPORT_SCALE, 0, 8.49 * FRIGATE_IMPORT_SCALE] },
  { id: 'mid_ventral', pos: [0.19 * FRIGATE_IMPORT_SCALE, 0, 3.79 * FRIGATE_IMPORT_SCALE] },
  { id: 'aft_dorsal', pos: [-23.16 * FRIGATE_IMPORT_SCALE, 0, 9.36 * FRIGATE_IMPORT_SCALE] },
];

// ---------------------------------------------------------------------------
// 1. Pure-Node .blend (BLENDER-v304 64-bit LE) Parser
// ---------------------------------------------------------------------------

function readCString(buf, offset, maxLen = 256) {
  let out = '';
  const end = Math.min(buf.length, offset + maxLen);
  for (let i = offset; i < end; i++) {
    const c = buf[i];
    if (c === 0) break;
    out += String.fromCharCode(c);
  }
  return out;
}

function parseBlendFile(filePath) {
  const buf = fs.readFileSync(filePath);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const magic = readCString(buf, 0, 7);
  if (magic !== 'BLENDER') throw new Error(`Not a .blend file: ${filePath}`);
  const ptrSize = buf[7] === 45 ? 8 : 4; // '-' = 64-bit, '_' = 32-bit
  const le = buf[8] === 118; // 'v' = little-endian
  const version = readCString(buf, 9, 3);
  if (ptrSize !== 8 || !le) {
    throw new Error(`Unsupported .blend format (ptr=${ptrSize}, le=${le}, ver=${version})`);
  }

  let off = 12;
  const blocks = [];
  const ptrMap = new Map();
  while (off + 24 <= buf.length) {
    const code = readCString(buf, off, 4);
    const size = dv.getUint32(off + 4, true);
    const oldPtr = dv.getBigUint64(off + 8, true);
    const sdna = dv.getUint32(off + 16, true);
    const count = dv.getUint32(off + 20, true);
    const blk = { code, size, oldPtr, sdna, count, dataOff: off + 24 };
    blocks.push(blk);
    if (oldPtr !== 0n && code !== 'DATA' && code !== 'DNA1') {
      // Keep first mapping too; DATA blocks also need lookup by oldPtr
    }
    if (oldPtr !== 0n) ptrMap.set(oldPtr, blk);
    off += 24 + size;
    if (code === 'ENDB') break;
  }

  const dna = blocks.find((b) => b.code === 'DNA1');
  if (!dna) throw new Error('Missing DNA1 block');

  let p = dna.dataOff;
  const sdnaTag = readCString(buf, p, 4);
  if (sdnaTag !== 'SDNA') throw new Error('Invalid DNA1 header');
  p += 4;
  const align4 = () => { p = (p + 3) & ~3; };
  const nextStr = () => {
    const s = readCString(buf, p, 256);
    p += s.length + 1;
    return s;
  };

  if (readCString(buf, p, 4) !== 'NAME') throw new Error('Expected NAME');
  p += 4;
  const nNames = dv.getUint32(p, true);
  p += 4;
  const names = [];
  for (let i = 0; i < nNames; i++) names.push(nextStr());
  align4();

  if (readCString(buf, p, 4) !== 'TYPE') throw new Error('Expected TYPE');
  p += 4;
  const nTypes = dv.getUint32(p, true);
  p += 4;
  const types = [];
  for (let i = 0; i < nTypes; i++) types.push(nextStr());
  align4();

  if (readCString(buf, p, 4) !== 'TLEN') throw new Error('Expected TLEN');
  p += 4;
  const tlen = new Uint16Array(nTypes);
  for (let i = 0; i < nTypes; i++) {
    tlen[i] = dv.getUint16(p, true);
    p += 2;
  }
  align4();

  if (readCString(buf, p, 4) !== 'STRC') throw new Error('Expected STRC');
  p += 4;
  const nStructs = dv.getUint32(p, true);
  p += 4;
  const structs = [];
  const structsByName = {};
  for (let i = 0; i < nStructs; i++) {
    const typeIdx = dv.getUint16(p, true);
    const numFields = dv.getUint16(p + 2, true);
    p += 4;
    const fields = [];
    const layout = {};
    let fieldOff = 0;
    for (let j = 0; j < numFields; j++) {
      const fTypeIdx = dv.getUint16(p, true);
      const fNameIdx = dv.getUint16(p + 2, true);
      p += 4;
      const rawName = names[fNameIdx];
      const fType = types[fTypeIdx];
      const isPtr = rawName.startsWith('*') || rawName.startsWith('(*');
      let arrLen = 1;
      const dims = rawName.match(/\[(\d+)\]/g);
      if (dims) {
        for (const d of dims) arrLen *= parseInt(d.slice(1, -1), 10);
      }
      const byteSize = (isPtr ? ptrSize : tlen[fTypeIdx]) * arrLen;
      const cleanName = rawName.replace(/^\*+/, '').replace(/\[.*$/, '');
      const fInfo = { name: cleanName, rawName, type: fType, isPtr, offset: fieldOff, size: byteSize };
      fields.push(fInfo);
      layout[cleanName] = fInfo;
      fieldOff += byteSize;
    }
    const st = { index: i, name: types[typeIdx], size: tlen[typeIdx], fields, layout };
    structs.push(st);
    structsByName[st.name] = st;
  }

  return { buf, dv, version, blocks, ptrMap, structs, structsByName };
}

function linearToSrgb(c) {
  const clamped = Math.max(0, Math.min(1, c));
  if (clamped <= 0.0031308) return 12.92 * clamped;
  return 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
}

function extractBlendMesh(blend, meshIdName) {
  const { buf, dv, blocks, ptrMap, structs, structsByName } = blend;
  const L = Object.fromEntries(structs.map((s) => [s.name, s.layout]));

  const meshBlk = blocks.find((b) => {
    const st = structs[b.sdna];
    return st?.name === 'Mesh' && readCString(buf, b.dataOff + L.ID.name.offset, 66) === meshIdName;
  });
  if (!meshBlk) throw new Error(`Mesh ${meshIdName} not found`);

  const base = meshBlk.dataOff;
  const totvert = dv.getInt32(base + L.Mesh.totvert.offset, true);
  const totpoly = dv.getInt32(base + L.Mesh.totpoly.offset, true);
  const totcol = dv.getInt16(base + L.Mesh.totcol.offset, true);

  const mvertBlk = ptrMap.get(dv.getBigUint64(base + L.Mesh.mvert.offset, true));
  const mpolyBlk = ptrMap.get(dv.getBigUint64(base + L.Mesh.mpoly.offset, true));
  const mloopBlk = ptrMap.get(dv.getBigUint64(base + L.Mesh.mloop.offset, true));
  const matArrBlk = ptrMap.get(dv.getBigUint64(base + L.Mesh.mat.offset, true));

  const mvSize = structsByName.MVert.size;
  const mvCoOff = L.MVert.co.offset;
  const rawPos = new Float64Array(totvert * 3);
  for (let i = 0; i < totvert; i++) {
    const o = mvertBlk.dataOff + i * mvSize + mvCoOff;
    rawPos[i * 3] = dv.getFloat32(o, true);
    rawPos[i * 3 + 1] = dv.getFloat32(o + 4, true);
    rawPos[i * 3 + 2] = dv.getFloat32(o + 8, true);
  }

  const mpSize = structsByName.MPoly.size;
  const mlSize = structsByName.MLoop.size;
  const triList = [];
  const triMatList = [];
  for (let i = 0; i < totpoly; i++) {
    const po = mpolyBlk.dataOff + i * mpSize;
    const loopStart = dv.getInt32(po + L.MPoly.loopstart.offset, true);
    const totLoop = dv.getInt32(po + L.MPoly.totloop.offset, true);
    const matNr = Math.max(0, dv.getInt16(po + L.MPoly.mat_nr.offset, true));
    const v0 = dv.getInt32(mloopBlk.dataOff + loopStart * mlSize + L.MLoop.v.offset, true);
    for (let k = 1; k + 1 < totLoop; k++) {
      const v1 = dv.getInt32(mloopBlk.dataOff + (loopStart + k) * mlSize + L.MLoop.v.offset, true);
      const v2 = dv.getInt32(mloopBlk.dataOff + (loopStart + k + 1) * mlSize + L.MLoop.v.offset, true);
      triList.push(v0, v1, v2);
      triMatList.push(matNr);
    }
  }

  // Extract material Principled BSDF Base Color RGB -> sRGB [r, g, b]
  const materials = [];
  for (let i = 0; i < totcol; i++) {
    const mPtr = dv.getBigUint64(matArrBlk.dataOff + i * 8, true);
    const mBlk = ptrMap.get(mPtr);
    let lin = [0.8, 0.8, 0.8];
    let name = `mat_${i}`;
    if (mBlk) {
      name = readCString(buf, mBlk.dataOff + L.ID.name.offset, 66);
      lin = [
        dv.getFloat32(mBlk.dataOff + L.Material.r.offset, true),
        dv.getFloat32(mBlk.dataOff + L.Material.g.offset, true),
        dv.getFloat32(mBlk.dataOff + L.Material.b.offset, true),
      ];
      const ntPtr = dv.getBigUint64(mBlk.dataOff + L.Material.nodetree.offset, true);
      const ntBlk = ptrMap.get(ntPtr);
      if (ntBlk) {
        let nodePtr = dv.getBigUint64(ntBlk.dataOff + L.bNodeTree.nodes.offset, true);
        while (nodePtr !== 0n && ptrMap.has(nodePtr)) {
          const nb = ptrMap.get(nodePtr);
          const idname = readCString(buf, nb.dataOff + L.bNode.idname.offset, 64);
          if (idname === 'ShaderNodeBsdfPrincipled' || idname === 'ShaderNodeEmission') {
            let sockPtr = dv.getBigUint64(nb.dataOff + L.bNode.inputs.offset, true);
            while (sockPtr !== 0n && ptrMap.has(sockPtr)) {
              const sb = ptrMap.get(sockPtr);
              const sname = readCString(buf, sb.dataOff + L.bNodeSocket.name.offset, 64);
              if (sname === 'Base Color' || sname === 'Color') {
                const dvPtr = dv.getBigUint64(sb.dataOff + L.bNodeSocket.default_value.offset, true);
                const dvb = ptrMap.get(dvPtr);
                if (dvb) {
                  const vo = dvb.dataOff + L.bNodeSocketValueRGBA.value.offset;
                  lin = [
                    dv.getFloat32(vo, true),
                    dv.getFloat32(vo + 4, true),
                    dv.getFloat32(vo + 8, true),
                  ];
                  break;
                }
              }
              sockPtr = dv.getBigUint64(sb.dataOff + L.bNodeSocket.next.offset, true);
            }
          }
          nodePtr = dv.getBigUint64(nb.dataOff + L.bNode.next.offset, true);
        }
      }
    }
    materials.push({
      index: i,
      name,
      linearRgb: lin,
      srgb: lin.map((c) => +linearToSrgb(c).toFixed(4)),
    });
  }

  return {
    rawPos,
    triIdx: new Int32Array(triList),
    triMat: new Uint8Array(triMatList),
    materials,
  };
}

// ---------------------------------------------------------------------------
// 2. Coordinate Transform, Welding & Connected Components
// ---------------------------------------------------------------------------

function transformAndWeld(rawPos, triIdx) {
  const nv = rawPos.length / 3;
  let minBy = Infinity, maxBy = -Infinity;
  let minBz = Infinity, maxBz = -Infinity;
  for (let i = 0; i < nv; i++) {
    const by = rawPos[i * 3 + 1];
    const bz = rawPos[i * 3 + 2];
    if (by < minBy) minBy = by;
    if (by > maxBy) maxBy = by;
    if (bz < minBz) minBz = bz;
    if (bz > maxBz) maxBz = bz;
  }

  const SCALE = TARGET_LENGTH_M / (maxBy - minBy);
  const CY_B = 0.5 * (minBy + maxBy);
  const CZ_B = 0.5 * (minBz + maxBz);

  const shipPos = new Float64Array(nv * 3);
  for (let i = 0; i < nv; i++) {
    const bx = rawPos[i * 3];
    const by = rawPos[i * 3 + 1];
    const bz = rawPos[i * 3 + 2];
    shipPos[i * 3] = -(by - CY_B) * SCALE;
    shipPos[i * 3 + 1] = -bx * SCALE;
    shipPos[i * 3 + 2] = (bz - CZ_B) * SCALE;
  }

  const tol = 1e-4 * SCALE;
  const invTol = 1 / tol;
  const weldMap = new Map();
  const vertRemap = new Int32Array(nv);
  const welded = [];

  for (let i = 0; i < nv; i++) {
    const x = shipPos[i * 3];
    const y = shipPos[i * 3 + 1];
    const z = shipPos[i * 3 + 2];
    const key = `${Math.round(x * invTol)},${Math.round(y * invTol)},${Math.round(z * invTol)}`;
    let wi = weldMap.get(key);
    if (wi === undefined) {
      wi = welded.length / 3;
      weldMap.set(key, wi);
      welded.push(x, y, z);
    }
    vertRemap[i] = wi;
  }

  const nt = triIdx.length / 3;
  const wTris = new Int32Array(nt * 3);
  // Reverse triangle winding because shipPos (-by, -bx, bz) has determinant -1 (reflection).
  for (let t = 0; t < nt; t++) {
    wTris[t * 3] = vertRemap[triIdx[t * 3]];
    wTris[t * 3 + 1] = vertRemap[triIdx[t * 3 + 2]];
    wTris[t * 3 + 2] = vertRemap[triIdx[t * 3 + 1]];
  }

  return {
    pos: new Float64Array(welded),
    tris: wTris,
    SCALE,
    minBy,
    maxBy,
    CY_B,
    CZ_B,
  };
}

function findConnectedComponents(pos, tris) {
  const nv = pos.length / 3;
  const nt = tris.length / 3;
  const vToT = Array.from({ length: nv }, () => []);
  for (let t = 0; t < nt; t++) {
    vToT[tris[t * 3]].push(t);
    vToT[tris[t * 3 + 1]].push(t);
    vToT[tris[t * 3 + 2]].push(t);
  }

  const triComp = new Int32Array(nt).fill(-1);
  const comps = [];
  for (let t = 0; t < nt; t++) {
    if (triComp[t] !== -1) continue;
    const id = comps.length;
    const queue = [t];
    triComp[t] = id;
    const mn = [Infinity, Infinity, Infinity];
    const mx = [-Infinity, -Infinity, -Infinity];
    for (let qi = 0; qi < queue.length; qi++) {
      const cur = queue[qi];
      for (let j = 0; j < 3; j++) {
        const v = tris[cur * 3 + j];
        for (let a = 0; a < 3; a++) {
          const p = pos[v * 3 + a];
          if (p < mn[a]) mn[a] = p;
          if (p > mx[a]) mx[a] = p;
        }
        for (const nbr of vToT[v]) {
          if (triComp[nbr] === -1) {
            triComp[nbr] = id;
            queue.push(nbr);
          }
        }
      }
    }
    const c = [0, 1, 2].map((a) => 0.5 * (mn[a] + mx[a]));
    const diag = Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]);
    comps.push({ id, tris: queue, mn, mx, c, diag });
  }
  return { triComp, comps, vToT };
}

// ---------------------------------------------------------------------------
// 3. Garland-Heckbert Quadric Error Metric (QEM) Edge-Collapse Decimation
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
      Math.hypot(x - mid[0], y - mid[1], z - mid[2]) <= Math.max(edgeLen * 1.5, 0.25)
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

function decimateQEM(srcPos, srcTris, srcTriMat, targetTris, options = {}) {
  const seamPenalty = options.seamPenalty ?? 100;
  const protectMatIndex = options.protectMatIndex ?? -1;

  // Compact input vertices first
  const remap = new Map();
  const cPos = [];
  const nt = srcTris.length / 3;
  const cTris = new Int32Array(nt * 3);
  for (let t = 0; t < nt; t++) {
    for (let j = 0; j < 3; j++) {
      const ov = srcTris[t * 3 + j];
      let nv = remap.get(ov);
      if (nv === undefined) {
        nv = cPos.length / 3;
        remap.set(ov, nv);
        cPos.push(srcPos[ov * 3], srcPos[ov * 3 + 1], srcPos[ov * 3 + 2]);
      }
      cTris[t * 3 + j] = nv;
    }
  }

  const nv = cPos.length / 3;
  const vPos = Array.from({ length: nv }, (_, i) => [cPos[i * 3], cPos[i * 3 + 1], cPos[i * 3 + 2]]);
  const vQ = new Float64Array(nv * 10);
  const vAlive = new Uint8Array(nv).fill(1);
  const vVer = new Int32Array(nv);
  const vTris = Array.from({ length: nv }, () => new Set());
  const vProtected = new Uint8Array(nv);

  const tAlive = new Uint8Array(nt).fill(1);
  const tMat = new Uint8Array(srcTriMat);
  const tArea = new Float64Array(nt);
  const tNorm = new Float64Array(nt * 3);

  const edgeTris = new Map();
  const edgeKey = (a, b) => (a < b ? a * nv + b : b * nv + a);

  for (let t = 0; t < nt; t++) {
    const i0 = cTris[t * 3];
    const i1 = cTris[t * 3 + 1];
    const i2 = cTris[t * 3 + 2];
    if (i0 === i1 || i1 === i2 || i2 === i0) {
      tAlive[t] = 0;
      continue;
    }
    vTris[i0].add(t);
    vTris[i1].add(t);
    vTris[i2].add(t);
    if (protectMatIndex >= 0 && tMat[t] === protectMatIndex) {
      vProtected[i0] = 1;
      vProtected[i1] = 1;
      vProtected[i2] = 1;
    }

    const p0 = vPos[i0], p1 = vPos[i1], p2 = vPos[i2];
    const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
    const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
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

  // Add high-weight perpendicular seam/boundary planes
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

    for (const t of inc) {
      const nx = tNorm[t * 3], ny = tNorm[t * 3 + 1], nz = tNorm[t * 3 + 2];
      // Perpendicular plane to triangle and edge
      let px = ey * nz - ez * ny;
      let py = ez * nx - ex * nz;
      let pz = ex * ny - ey * nx;
      const plen = Math.hypot(px, py, pz);
      if (plen < 1e-10) continue;
      px /= plen; py /= plen; pz /= plen;
      const pd = -(px * pa[0] + py * pa[1] + pz * pa[2]);
      const w = seamPenalty * elen * Math.max(tArea[t], elen * elen * 0.25);
      addPlaneQuadric(vQ, a * 10, px, py, pz, pd, w);
      addPlaneQuadric(vQ, b * 10, px, py, pz, pd, w);
    }
  }

  const qSum = new Float64Array(10);
  const heap = new MinHeap();

  const evaluateEdge = (u, v) => {
    if (u === v || !vAlive[u] || !vAlive[v]) return null;
    if (vProtected[u] || vProtected[v]) return null;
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
        if (hasU && hasV) continue; // Triangle will be deleted
        const p0 = (i0 === u || i0 === v) ? newP : vPos[i0];
        const p1 = (i1 === u || i1 === v) ? newP : vPos[i1];
        const p2 = (i2 === u || i2 === v) ? newP : vPos[i2];
        const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
        const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
        const nx = uy * vz - uz * vy;
        const ny = uz * vx - ux * vz;
        const nz = ux * vy - uy * vx;
        const len = Math.hypot(nx, ny, nz);
        if (len < 1e-11) return true;
        const dot = (nx * tNorm[t * 3] + ny * tNorm[t * 3 + 1] + nz * tNorm[t * 3 + 2]) / len;
        if (dot <= 0.15) return true;
      }
    }
    return false;
  };

  while (aliveCount > targetTris && heap.size > 0) {
    const top = heap.pop();
    const { u, v, vu, vv, p } = top;
    if (!vAlive[u] || !vAlive[v] || vVer[u] !== vu || vVer[v] !== vv) continue;
    if (wouldFlipNormal(u, v, p)) continue;

    // Collapse v into u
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
        vTris[i0].delete(t);
        vTris[i1].delete(t);
        vTris[i2].delete(t);
      } else {
        if (i0 === v) { cTris[t * 3] = u; i0 = u; }
        else if (i1 === v) { cTris[t * 3 + 1] = u; i1 = u; }
        else if (i2 === v) { cTris[t * 3 + 2] = u; i2 = u; }
        vTris[u].add(t);
        // Update triangle normal
        const p0 = vPos[i0], p1 = vPos[i1], p2 = vPos[i2];
        const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
        const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const len = Math.hypot(nx, ny, nz) || 1;
        tNorm[t * 3] = nx / len; tNorm[t * 3 + 1] = ny / len; tNorm[t * 3 + 2] = nz / len;
      }
    }
    vTris[v].clear();

    // Re-evaluate edges incident to u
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

  // Compact surviving geometry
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
        const vp = vPos[oldV];
        outPos.push(vp[0], vp[1], vp[2]);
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
// 4. Compact Int16 + Base64 + Palette Encoder (matches yamato-model-data.js)
// ---------------------------------------------------------------------------

function encodeMesh(pos, tris, triPalette, transform = (x, y, z) => [x, y, z]) {
  const vmap = new Map();
  const outPos = [];
  const outPal = [];
  const outIdx = [];
  const nt = tris.length / 3;

  for (let t = 0; t < nt; t++) {
    const p = triPalette[t];
    for (let j = 0; j < 3; j++) {
      const v = tris[t * 3 + j];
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

  const mn = [Infinity, Infinity, Infinity];
  const mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < outPos.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      mn[a] = Math.min(mn[a], outPos[i + a]);
      mx[a] = Math.max(mx[a], outPos[i + a]);
    }
  }
  const scale = [0, 1, 2].map((a) => Math.max(1e-6, (mx[a] - mn[a]) / 65534));
  const offset = [0, 1, 2].map((a) => (mx[a] + mn[a]) / 2);
  const q = new Int16Array(outPos.length);
  for (let i = 0; i < outPos.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      q[i + a] = Math.round((outPos[i + a] - offset[a]) / scale[a]);
    }
  }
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
    bounds: {
      min: mn.map((x) => +x.toFixed(3)),
      max: mx.map((x) => +x.toFixed(3)),
    },
  };
}

// ---------------------------------------------------------------------------
// 5. Main Pipeline
// ---------------------------------------------------------------------------

function main() {
  const args = process.argv.slice(2);
  const inPath = args[0] && !args[0].startsWith('--') ? args[0] : DEFAULT_IN;
  const outIdx = args.indexOf('--out');
  const outPath = outIdx >= 0 && args[outIdx + 1] ? args[outIdx + 1] : DEFAULT_OUT;

  const t0 = Date.now();
  const blend = parseBlendFile(inPath);
  const extracted = extractBlendMesh(blend, 'MECube.001');
  const welded = transformAndWeld(extracted.rawPos, extracted.triIdx);
  const { pos, tris, SCALE } = welded;
  const { triComp, comps, vToT } = findConnectedComponents(pos, tris);

  console.log(`Loaded MECube.001: ${extracted.rawPos.length / 3} raw verts -> ${pos.length / 3} welded verts, ${tris.length / 3} tris, ${extracted.materials.length} materials`);
  console.log(`Bounds Y_blend=[${welded.minBy.toFixed(4)}, ${welded.maxBy.toFixed(4)}], SCALE=${SCALE.toFixed(5)}`);
  console.log(`Connected components: ${comps.length}`);

  // Identify 5 turret assemblies (each has 8 sub-components with tris in [20..250], diag < 1.25m * scale, dist < 0.85m * scale)
  const compRole = new Array(comps.length).fill('hull');
  for (const station of TURRET_STATIONS) {
    const [sx, sy, sz] = station.pos;
    for (const c of comps) {
      if (c.tris.length >= 20 && c.tris.length <= 250 && c.diag < 1.25 * FRIGATE_IMPORT_SCALE) {
        const d = Math.hypot(c.c[0] - sx, c.c[1] - sy, c.c[2] - sz);
        if (d < 0.85 * FRIGATE_IMPORT_SCALE) {
          compRole[c.id] = station.id;
        }
      }
    }
  }

  // Drop sub-0.35m isolated micro-greebles on the hull
  let droppedMicroComps = 0;
  let droppedMicroTris = 0;
  for (const c of comps) {
    if (compRole[c.id] === 'hull' && c.diag < GREEBLE_MIN_DIAG_M) {
      compRole[c.id] = 'drop';
      droppedMicroComps++;
      droppedMicroTris += c.tris.length;
    }
  }

  // Split triangles
  const hullTriIndices = [];
  const hullTriMats = [];
  const fwdDorsalComps = [];
  for (let t = 0; t < triComp.length; t++) {
    const role = compRole[triComp[t]];
    if (role === 'hull') {
      hullTriIndices.push(tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]);
      hullTriMats.push(extracted.triMat[t]);
    }
  }
  for (const c of comps) {
    if (compRole[c.id] === 'fwd_dorsal') fwdDorsalComps.push(c);
  }
  console.log(`Removed 5 turret assemblies & ${droppedMicroComps} micro-greebles (${droppedMicroTris} tris); hull pre-decimation: ${hullTriMats.length} tris`);

  // Decimate main hull independently (protecting mat[6] engine nozzles)
  const hullDec = decimateQEM(
    pos,
    new Int32Array(hullTriIndices),
    new Uint8Array(hullTriMats),
    HULL_TARGET_TRIS,
    { seamPenalty: 100, protectMatIndex: ENGINE_MAT_INDEX }
  );

  // Recenter hull bounding box X to [-30, +30] after turret/greeble removal just in case
  let minX = Infinity, maxX = -Infinity;
  for (let i = 0; i < hullDec.pos.length; i += 3) {
    if (hullDec.pos[i] < minX) minX = hullDec.pos[i];
    if (hullDec.pos[i] > maxX) maxX = hullDec.pos[i];
  }
  const xSpan = maxX - minX;
  const xShift = -0.5 * (minX + maxX);
  const xScale = TARGET_LENGTH_M / xSpan;
  const hullTransform = (x, y, z) => [(x + xShift) * xScale, y * xScale, z * xScale];

  // Extract 7 engine nozzle centers from mat[6] connected clusters (post-transform)
  const engineNozzles = [];
  const m6Set = new Set();
  for (let t = 0; t < triComp.length; t++) {
    if (compRole[triComp[t]] === 'hull' && extracted.triMat[t] === ENGINE_MAT_INDEX) {
      m6Set.add(t);
    }
  }
  const m6Vis = new Set();
  for (const t of m6Set) {
    if (m6Vis.has(t)) continue;
    const q = [t];
    m6Vis.add(t);
    const mn = [Infinity, Infinity, Infinity];
    const mx = [-Infinity, -Infinity, -Infinity];
    for (let qi = 0; qi < q.length; qi++) {
      const cur = q[qi];
      for (let j = 0; j < 3; j++) {
        const v = tris[cur * 3 + j];
        const pt = hullTransform(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
        for (let a = 0; a < 3; a++) {
          if (pt[a] < mn[a]) mn[a] = pt[a];
          if (pt[a] > mx[a]) mx[a] = pt[a];
        }
        for (const nbr of vToT[v]) {
          if (m6Set.has(nbr) && !m6Vis.has(nbr)) {
            m6Vis.add(nbr);
            q.push(nbr);
          }
        }
      }
    }
    const center = [0, 1, 2].map((a) => +(0.5 * (mn[a] + mx[a])).toFixed(3));
    const radius = +(0.5 * Math.max(mx[1] - mn[1], mx[2] - mn[2])).toFixed(3);
    engineNozzles.push({ pos: center, radius });
  }
  engineNozzles.sort((a, b) => b.pos[2] - a.pos[2] || a.pos[1] - b.pos[1]);

  // Extract & optimize turret template from fwd_dorsal (exclude the two 204-tri barrel cylinders)
  const houseComps = fwdDorsalComps.filter((c) => c.tris.length < 150);
  const barrelComps = fwdDorsalComps.filter((c) => c.tris.length >= 150);

  const houseTris = [];
  const houseMats = [];
  let hMinZ = Infinity;
  let hSumX = 0, hCount = 0;
  // Base origin from the plinth (24-tri component) or overall housing minZ / centerX
  const plinth = houseComps.find((c) => c.tris.length === 24) || houseComps[0];
  const baseX = plinth ? plinth.c[0] : 24.6;
  const baseY = 0;
  for (const c of houseComps) {
    for (const t of c.tris) {
      for (let j = 0; j < 3; j++) {
        const v = tris[t * 3 + j];
        const z = pos[v * 3 + 2];
        if (z < hMinZ) hMinZ = z;
        hSumX += pos[v * 3];
        hCount++;
      }
      houseTris.push(tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]);
      houseMats.push(extracted.triMat[t]);
    }
  }
  const houseOriginX = plinth ? plinth.c[0] : hSumX / (hCount || 1);
  const houseDec = decimateQEM(
    pos,
    new Int32Array(houseTris),
    new Uint8Array(houseMats),
    TURRET_TARGET_TRIS,
    { seamPenalty: 100 }
  );

  // Measure barrel rear trunnion from separated barrel components relative to housing origin
  let bMinX = Infinity, bSumZ = 0, bZCount = 0;
  for (const c of barrelComps) {
    for (const t of c.tris) {
      for (let j = 0; j < 3; j++) {
        const v = tris[t * 3 + j];
        if (pos[v * 3] < bMinX) bMinX = pos[v * 3];
        bSumZ += pos[v * 3 + 2];
        bZCount++;
      }
    }
  }
  const measuredTrunnionX = +(bMinX - houseOriginX).toFixed(3);
  const measuredTrunnionZ = +(bZCount ? (bSumZ / bZCount - hMinZ) : 0.38 * FRIGATE_IMPORT_SCALE).toFixed(3);

  const houseTransform = (x, y, z) => [x - houseOriginX, y - baseY, z - hMinZ];

  // Compact palette to only used materials (<= 14)
  const usedMats = new Set();
  for (const m of hullDec.triMat) usedMats.add(m);
  for (const m of houseDec.triMat) usedMats.add(m);
  const sortedUsed = [...usedMats].sort((a, b) => a - b);
  const matToPal = new Map();
  const palette = [];
  sortedUsed.forEach((mIdx, pi) => {
    matToPal.set(mIdx, pi);
    palette.push(extracted.materials[mIdx].srgb);
  });

  const hullPalIdx = new Uint8Array(hullDec.triMat.length);
  for (let i = 0; i < hullDec.triMat.length; i++) hullPalIdx[i] = matToPal.get(hullDec.triMat[i]);
  const housePalIdx = new Uint8Array(houseDec.triMat.length);
  for (let i = 0; i < houseDec.triMat.length; i++) housePalIdx[i] = matToPal.get(houseDec.triMat[i]);

  const hullEnc = encodeMesh(hullDec.pos, hullDec.tris, hullPalIdx, hullTransform);
  const houseEnc = encodeMesh(houseDec.pos, houseDec.tris, housePalIdx, houseTransform);

  const out = {
    length: TARGET_LENGTH_M,
    bounds: hullEnc.bounds,
    palette,
    enginePaletteIndex: matToPal.get(ENGINE_MAT_INDEX),
    hull: hullEnc,
    engineNozzles,
    turretTemplate: {
      house: houseEnc,
      measuredTrunnion: [measuredTrunnionX, 0, measuredTrunnionZ],
      barrels: {
        trunnion: [0.22 * FRIGATE_IMPORT_SCALE, 0, 0.38 * FRIGATE_IMPORT_SCALE],
        length: 1.55 * FRIGATE_IMPORT_SCALE,
        offsets: [-0.24 * FRIGATE_IMPORT_SCALE, 0.24 * FRIGATE_IMPORT_SCALE],
        radius: 0.14 * FRIGATE_IMPORT_SCALE,
      },
    },
  };

  const header =
    `// GENERATED by scripts/build-nebulon-model.mjs. Do not edit by hand.\n` +
    `// Optimized EF76 Nebulon-B Escort Frigate model for the renderer.\n` +
    `// Ship-local three.js frame: nose +X, port +Y, dorsal +Z, metres.\n` +
    `// Meshes: int16 positions (value * posScale + posOffset), per-vertex palette indices,\n` +
    `// u16/u32 triangle indices, all base64. Render flat-shaded with vertex colours.\n`;

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, header + 'export const NEBULON_MODEL = ' + JSON.stringify(out, null, 1) + ';\n');

  const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
  console.log(`Hull optimized: ${hullEnc.triangleCount} tris (${hullEnc.vertexCount} verts), bounds min=${JSON.stringify(hullEnc.bounds.min)} max=${JSON.stringify(hullEnc.bounds.max)}`);
  console.log(`Turret template house: ${houseEnc.triangleCount} tris (${houseEnc.vertexCount} verts), measured trunnion=[${measuredTrunnionX}, 0, ${measuredTrunnionZ}]`);
  console.log(`Engine nozzles: ${engineNozzles.length} clusters, enginePaletteIndex=${out.enginePaletteIndex}`);
  console.log(`Palette colors: ${palette.length}`);
  console.log(`Wrote ${outPath} (${(fs.statSync(outPath).size / 1024).toFixed(1)} KB) in ${elapsed} s`);
}

main();
