/**
 * BROADSIDE HYPERION — Original Series Battlestar Galactica 3D Mesh Builder
 *
 * Decodes `GALACTICA_MODEL` (public/js/galactica-model-data.js) into three.js geometry
 * and builds the pieces the renderer assembles for the `battlestar` hull:
 *   - vertex-coloured Galactica hull (600 m)
 *   - 36 articulated twin-barrel laser turrets (4 forward heavy + 32 broadside batteries)
 *   - 4 articulated Flak PD turrets
 *   - twin bow torpedo launcher ports
 *
 * Everything is in the ship-local three.js frame (+X bow, +Y PORT, +Z dorsal, metres)
 * and is headless safe (no DOM, no WebGL). Shared geometries are cached at module level;
 * never dispose cached geometries.
 */

import * as THREE from 'three';
import { GALACTICA_MODEL } from './galactica-model-data.js';
import {
  BATTLESTAR_TURRETS,
  BATTLESTAR_TURRET_TRUNNION,
  BATTLESTAR_TURRET_BARRELS,
  BATTLESTAR_TORPEDO_TUBES,
  BATTLESTAR_PDC_MOUNTS,
} from './galactica-spec.js';

// ---------------------------------------------------------------------------
// Decoding
// ---------------------------------------------------------------------------

/** base64 -> Uint8Array using atob (browsers and Node >= 16). */
export function decodeBase64(str) {
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const _paletteLinear = [];
function getLinearPalette() {
  if (_paletteLinear.length === 0) {
    const c = new THREE.Color();
    for (const [r, g, b] of GALACTICA_MODEL.palette) {
      c.setRGB(r, g, b, THREE.SRGBColorSpace);
      _paletteLinear.push([c.r, c.g, c.b]);
    }
  }
  return _paletteLinear;
}

/**
 * Decodes `GALACTICA_MODEL.hull` into a BufferGeometry with `position`,
 * linear `color`, vertex normals, and triangle index.
 */
export function decodeGalacticaMesh(mesh) {
  const vc = mesh.vertexCount;
  const posBytes = decodeBase64(mesh.position);
  const pv = new DataView(posBytes.buffer, posBytes.byteOffset, posBytes.byteLength);
  const positions = new Float32Array(vc * 3);
  const sc = mesh.posScale;
  const off = mesh.posOffset;
  for (let i = 0; i < vc; i++) {
    positions[i * 3] = pv.getInt16(i * 6, true) * sc[0] + off[0];
    positions[i * 3 + 1] = pv.getInt16(i * 6 + 2, true) * sc[1] + off[1];
    positions[i * 3 + 2] = pv.getInt16(i * 6 + 4, true) * sc[2] + off[2];
  }

  const palIdx = decodeBase64(mesh.palette);
  const pal = getLinearPalette();
  const colors = new Float32Array(vc * 3);
  for (let i = 0; i < vc; i++) {
    const p = pal[palIdx[i]] || pal[0];
    colors[i * 3] = p[0];
    colors[i * 3 + 1] = p[1];
    colors[i * 3 + 2] = p[2];
  }

  const idxBytes = decodeBase64(mesh.index);
  const iv = new DataView(idxBytes.buffer, idxBytes.byteOffset, idxBytes.byteLength);
  const u32 = mesh.indexType === 'u32';
  const count = idxBytes.length / (u32 ? 4 : 2);
  const indices = u32 ? new Uint32Array(count) : new Uint16Array(count);
  for (let i = 0; i < count; i++) {
    indices[i] = u32 ? iv.getUint32(i * 4, true) : iv.getUint16(i * 2, true);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

let _hullGeo = null;
/** Shared decoded Battlestar Galactica hull geometry (vertex-coloured). */
export function getGalacticaHullGeometry() {
  if (!_hullGeo) _hullGeo = decodeGalacticaMesh(GALACTICA_MODEL.hull);
  return _hullGeo;
}

// ---------------------------------------------------------------------------
// Simple Geometry Merge Helper
// ---------------------------------------------------------------------------

function mergeSimple(geos) {
  let vTotal = 0;
  let iTotal = 0;
  for (const g of geos) {
    vTotal += g.attributes.position.count;
    iTotal += g.index ? g.index.count : g.attributes.position.count;
  }
  const pos = new Float32Array(vTotal * 3);
  const nor = new Float32Array(vTotal * 3);
  const uv = new Float32Array(vTotal * 2);
  const idx = vTotal > 65535 ? new Uint32Array(iTotal) : new Uint16Array(iTotal);
  let vo = 0;
  let io = 0;
  for (const g of geos) {
    const n = g.attributes.position.count;
    pos.set(g.attributes.position.array, vo * 3);
    if (g.attributes.normal) nor.set(g.attributes.normal.array, vo * 3);
    if (g.attributes.uv) uv.set(g.attributes.uv.array, vo * 2);
    if (g.index) {
      for (let i = 0; i < g.index.count; i++) idx[io++] = g.index.array[i] + vo;
    } else {
      for (let i = 0; i < n; i++) idx[io++] = vo + i;
    }
    vo += n;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

// ---------------------------------------------------------------------------
// Procedural Twin-Barrel Turret Houses & Barrels
// ---------------------------------------------------------------------------

const _houseGeos = {};
const _barrelGeos = {};
const _muzzleGeos = {};

/**
 * Compact armored twin-barrel turret housing + barbette ring for `'fore_heavy'` or `'broadside_pd'`.
 */
export function getGalacticaTurretHouseGeometry(kind = 'broadside_pd') {
  const k = kind === 'fore_heavy' ? 'fore_heavy' : 'broadside_pd';
  if (_houseGeos[k]) return _houseGeos[k];

  const isHeavy = k === 'fore_heavy';
  const s = isHeavy ? 1.0 : 0.62;

  const barbette = new THREE.CylinderGeometry(1.75 * s, 2.05 * s, 0.55 * s, 10);
  barbette.rotateX(Math.PI / 2);
  barbette.translate(0, 0, 0.22 * s);

  const lowerHull = new THREE.BoxGeometry(3.4 * s, 3.0 * s, 1.35 * s);
  lowerHull.translate(-0.1 * s, 0, 0.95 * s);

  const upperDeck = new THREE.BoxGeometry(2.5 * s, 2.35 * s, 0.65 * s);
  upperDeck.translate(-0.35 * s, 0, 1.75 * s);

  const cupola = new THREE.CylinderGeometry(0.55 * s, 0.72 * s, 0.35 * s, 8);
  cupola.rotateX(Math.PI / 2);
  cupola.translate(-0.65 * s, 0, 2.15 * s);

  const merged = mergeSimple([barbette, lowerHull, upperDeck, cupola]);
  barbette.dispose();
  lowerHull.dispose();
  upperDeck.dispose();
  cupola.dispose();

  _houseGeos[k] = merged;
  return merged;
}

/**
 * Merged twin laser turret barrels along +X in turret-elevation space (origin at trunnion).
 */
export function getGalacticaTurretBarrelGeometry(kind = 'broadside_pd') {
  const k = kind === 'fore_heavy' ? 'fore_heavy' : 'broadside_pd';
  if (_barrelGeos[k]) return _barrelGeos[k];

  const spec = BATTLESTAR_TURRET_BARRELS[k];
  const len = spec.length;
  const offsets = spec.offsets;
  const rBase = k === 'fore_heavy' ? 0.42 : 0.25;
  const rTube = rBase * 0.64;
  const rTip = rBase * 0.52;
  const collarLen = len * 0.24;
  const tubeLen = len * 0.76;
  const parts = [];

  for (const off of offsets) {
    const collar = new THREE.CylinderGeometry(rBase * 0.92, rBase, collarLen, 8);
    collar.rotateZ(-Math.PI / 2);
    collar.translate(collarLen * 0.5, off, 0);
    parts.push(collar);

    const tube = new THREE.CylinderGeometry(rTip, rTube, tubeLen, 8);
    tube.rotateZ(-Math.PI / 2);
    tube.translate(collarLen + tubeLen * 0.5, off, 0);
    parts.push(tube);
  }

  _barrelGeos[k] = mergeSimple(parts);
  for (const g of parts) g.dispose();
  return _barrelGeos[k];
}

/**
 * Merged glowing muzzle tips at `x = barrelLength` for the twin laser barrels.
 */
export function getGalacticaTurretMuzzleGeometry(kind = 'broadside_pd') {
  const k = kind === 'fore_heavy' ? 'fore_heavy' : 'broadside_pd';
  if (_muzzleGeos[k]) return _muzzleGeos[k];

  const spec = BATTLESTAR_TURRET_BARRELS[k];
  const len = spec.length;
  const offsets = spec.offsets;
  const rTip = (k === 'fore_heavy' ? 0.42 : 0.25) * 0.60;
  const tipLen = k === 'fore_heavy' ? 0.45 : 0.30;
  const parts = [];

  for (const off of offsets) {
    const cap = new THREE.CylinderGeometry(rTip * 0.95, rTip * 1.1, tipLen, 8);
    cap.rotateZ(-Math.PI / 2);
    cap.translate(len - tipLen * 0.5, off, 0);
    parts.push(cap);
  }

  _muzzleGeos[k] = mergeSimple(parts);
  for (const g of parts) g.dispose();
  return _muzzleGeos[k];
}

// ---------------------------------------------------------------------------
// Mount Frame Quaternion (Physics -> Three.js Right-Handed Basis)
// ---------------------------------------------------------------------------

/**
 * Computes the right-handed Three.js basis quaternion for a surface mount `{ normal, restDir }`
 * defined in physics body frame (+X bow, +Y starboard, +Z dorsal):
 *   n = normalize(normal), u = normalize(restDir perp to n), v = n x u.
 * Mapping physics -> Three.js reflects Y, so `(u_three, -v_three, n_three)` is right-handed
 * (`det = +1`) and matches `rotation.z = -yaw`, `rotation.y = -elev`.
 */
export function buildMountQuaternion(mount) {
  const nArr = mount?.normal || [0, 0, 1];
  const rArr = mount?.restDir || [1, 0, 0];

  let nx = nArr[0] ?? 0;
  let ny = nArr[1] ?? 0;
  let nz = nArr[2] ?? 1;
  const nLen = Math.hypot(nx, ny, nz) || 1;
  nx /= nLen;
  ny /= nLen;
  nz /= nLen;

  let rx = rArr[0] ?? 1;
  let ry = rArr[1] ?? 0;
  let rz = rArr[2] ?? 0;
  const rDotN = rx * nx + ry * ny + rz * nz;
  let ux = rx - rDotN * nx;
  let uy = ry - rDotN * ny;
  let uz = rz - rDotN * nz;
  let uLen = Math.hypot(ux, uy, uz);
  if (uLen < 1e-8) {
    if (Math.abs(nx) < 0.9) {
      ux = 1 - nx * nx;
      uy = -nx * ny;
      uz = -nx * nz;
    } else {
      ux = -ny * nx;
      uy = 1 - ny * ny;
      uz = -ny * nz;
    }
    uLen = Math.hypot(ux, uy, uz) || 1;
  }
  ux /= uLen;
  uy /= uLen;
  uz /= uLen;

  const vx = ny * uz - nz * uy;
  const vy = nz * ux - nx * uz;
  const vz = nx * uy - ny * ux;

  const xAxis = new THREE.Vector3(ux, -uy, uz);
  const yAxis = new THREE.Vector3(-vx, vy, -vz);
  const zAxis = new THREE.Vector3(nx, -ny, nz);

  const m = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
  return new THREE.Quaternion().setFromRotationMatrix(m);
}

// ---------------------------------------------------------------------------
// 36 Articulated Twin-Barrel Laser Turrets
// ---------------------------------------------------------------------------

const _galScratchMatA = new THREE.Matrix4();
const _galScratchMatB = new THREE.Matrix4();

function _syncGalacticaInstancedMatrices(turrets, dirtyIds = null) {
  const records = turrets && turrets._instancedRecords;
  const meshes = turrets && turrets._instancedMeshes;
  if (!records || !meshes) return;

  const updatedKinds = new Set();
  for (const id of (dirtyIds || Object.keys(records))) {
    const rec = records[id];
    if (!rec) continue;
    const t = turrets[id];
    if (!t) continue;
    const az = t.azimuthGroup || t.yawGroup;
    t.mountGroup.updateMatrix();
    az.updateMatrix();
    t.elevGroup.updateMatrix();

    // House transform in hullRollGroup space = mountGroup * azimuthGroup
    _galScratchMatA.multiplyMatrices(t.mountGroup.matrix, az.matrix);
    // Barrel/muzzle transform in hullRollGroup space = house * elevGroup
    _galScratchMatB.multiplyMatrices(_galScratchMatA, t.elevGroup.matrix);

    const bucket = meshes[rec.kind];
    if (!bucket) continue;
    if (bucket.house) bucket.house.setMatrixAt(rec.index, _galScratchMatA);
    if (bucket.barrel) bucket.barrel.setMatrixAt(rec.index, _galScratchMatB);
    if (bucket.muzzle) bucket.muzzle.setMatrixAt(rec.index, _galScratchMatB);
    updatedKinds.add(rec.kind);
  }

  for (const kind of updatedKinds) {
    const bucket = meshes[kind];
    if (!bucket) continue;
    if (bucket.house) bucket.house.instanceMatrix.needsUpdate = true;
    if (bucket.barrel) bucket.barrel.instanceMatrix.needsUpdate = true;
    if (bucket.muzzle) bucket.muzzle.instanceMatrix.needsUpdate = true;
  }
}

/**
 * Builds the 36 Battlestar Galactica laser turrets matching `BATTLESTAR_TURRETS`.
 * When `opts.instanced === true`, turret nodes are lightweight THREE.Groups (0 Mesh children)
 * and shared InstancedMeshes (up to 6 total across house/barrel/muzzle for both kinds) are
 * attached to non-enumerable `turrets._instancedGroup`.
 * Returns `{ [id]: { group, mountGroup, azimuthGroup, yawGroup, elevGroup, kind, def, mount } }`.
 */
export function buildGalacticaTurrets(houseMat, barrelMat, muzzleMat = null, opts = {}) {
  const instanced = Boolean(opts && opts.instanced);
  const turrets = {};
  const byKind = { broadside_pd: [], fore_heavy: [] };

  for (const def of BATTLESTAR_TURRETS) {
    const kind = def.kind === 'fore_heavy' ? 'fore_heavy' : 'broadside_pd';
    const trunnion = BATTLESTAR_TURRET_TRUNNION[kind];

    const mountGroup = new THREE.Group();
    mountGroup.name = `galacticaTurretMount_${def.id}`;
    mountGroup.position.set(def.x, -def.y, def.z);
    mountGroup.quaternion.copy(buildMountQuaternion(def));

    const azimuthGroup = new THREE.Group();
    azimuthGroup.name = `galacticaTurret_${def.id}`;
    azimuthGroup.rotation.order = 'ZYX';
    azimuthGroup.rotation.z = -(def.restYaw ?? 0);

    const elevGroup = new THREE.Group();
    elevGroup.name = `galacticaElev_${def.id}`;
    elevGroup.rotation.order = 'ZYX';
    elevGroup.position.set(trunnion[0], trunnion[1], trunnion[2]);
    elevGroup.rotation.y = -(def.restElev ?? 0);

    if (!instanced) {
      const houseGeo = getGalacticaTurretHouseGeometry(kind);
      const barrelGeo = getGalacticaTurretBarrelGeometry(kind);
      const muzzleGeo = muzzleMat ? getGalacticaTurretMuzzleGeometry(kind) : null;

      const house = new THREE.Mesh(houseGeo, houseMat);
      house.name = `galacticaHouse_${def.id}`;
      azimuthGroup.add(house);

      const barrels = new THREE.Mesh(barrelGeo, barrelMat);
      barrels.name = `galacticaBarrels_${def.id}`;
      elevGroup.add(barrels);

      if (muzzleMat && muzzleGeo) {
        const muzzles = new THREE.Mesh(muzzleGeo, muzzleMat);
        muzzles.name = `galacticaMuzzles_${def.id}`;
        elevGroup.add(muzzles);
      }
    }

    azimuthGroup.add(elevGroup);
    mountGroup.add(azimuthGroup);

    const entry = {
      group: mountGroup,
      mountGroup,
      azimuthGroup,
      yawGroup: azimuthGroup,
      elevGroup,
      kind,
      def,
      mount: def,
    };
    turrets[def.id] = entry;
    byKind[kind].push(entry);
  }

  if (instanced) {
    const instancedGroup = new THREE.Group();
    instancedGroup.name = 'galacticaTurretsInstanced';
    const instancedMeshes = {};
    const instancedRecords = {};

    for (const kind of ['broadside_pd', 'fore_heavy']) {
      const list = byKind[kind];
      if (!list.length) continue;

      const houseGeo = getGalacticaTurretHouseGeometry(kind);
      const barrelGeo = getGalacticaTurretBarrelGeometry(kind);
      const muzzleGeo = muzzleMat ? getGalacticaTurretMuzzleGeometry(kind) : null;

      const houseInst = new THREE.InstancedMesh(houseGeo, houseMat, list.length);
      houseInst.name = `galacticaHouseInstanced_${kind}`;
      houseInst.count = list.length;
      houseInst.frustumCulled = false;
      instancedGroup.add(houseInst);

      const barrelInst = new THREE.InstancedMesh(barrelGeo, barrelMat, list.length);
      barrelInst.name = `galacticaBarrelInstanced_${kind}`;
      barrelInst.count = list.length;
      barrelInst.frustumCulled = false;
      instancedGroup.add(barrelInst);

      let muzzleInst = null;
      if (muzzleMat && muzzleGeo) {
        muzzleInst = new THREE.InstancedMesh(muzzleGeo, muzzleMat, list.length);
        muzzleInst.name = `galacticaMuzzleInstanced_${kind}`;
        muzzleInst.count = list.length;
        muzzleInst.frustumCulled = false;
        instancedGroup.add(muzzleInst);
      }

      instancedMeshes[kind] = { house: houseInst, barrel: barrelInst, muzzle: muzzleInst };
      for (let i = 0; i < list.length; i++) {
        instancedRecords[list[i].def.id] = { kind, index: i };
      }
    }

    // Non-enumerable so Object.keys(turrets) remains strictly the 36 turret ids.
    Object.defineProperty(turrets, '_instancedGroup', { value: instancedGroup, enumerable: false, configurable: true });
    Object.defineProperty(turrets, '_instancedMeshes', { value: instancedMeshes, enumerable: false, configurable: true });
    Object.defineProperty(turrets, '_instancedRecords', { value: instancedRecords, enumerable: false, configurable: true });
    _syncGalacticaInstancedMatrices(turrets);
  }

  return turrets;
}

/**
 * Applies `ship.weapons.turrets` poses (`yaw`, `elev` in mount-local physics frame)
 * to the Battlestar Galactica turret groups (and syncs InstancedMesh matrices if instanced).
 */
export function applyGalacticaTurretPoses(turrets, turretStates) {
  if (!turrets || !Array.isArray(turretStates)) return;
  const dirtyIds = turrets._instancedRecords ? [] : null;
  for (const p of turretStates) {
    const t = p && turrets[p.id];
    if (!t) continue;
    const az = t.azimuthGroup || t.yawGroup;
    let changed = false;
    if (az && Number.isFinite(p.yaw) && az.rotation.z !== -p.yaw) {
      az.rotation.z = -p.yaw;
      changed = true;
    }
    if (t.elevGroup && Number.isFinite(p.elev) && t.elevGroup.rotation.y !== -p.elev) {
      t.elevGroup.rotation.y = -p.elev;
      changed = true;
    }
    if (dirtyIds && changed) dirtyIds.push(p.id);
  }
  if (dirtyIds && dirtyIds.length > 0) {
    _syncGalacticaInstancedMatrices(turrets, dirtyIds);
  }
}

/**
 * Computes a Battlestar laser turret muzzle center in ship-local Three.js space.
 */
export function getGalacticaTurretMuzzleLocal(turret, target = new THREE.Vector3()) {
  const kind = turret.kind === 'fore_heavy' ? 'fore_heavy' : 'broadside_pd';
  const len = BATTLESTAR_TURRET_BARRELS[kind].length;
  const az = turret.azimuthGroup || turret.yawGroup;
  turret.mountGroup.updateMatrix();
  az.updateMatrix();
  turret.elevGroup.updateMatrix();
  target.set(len, 0, 0);
  target.applyMatrix4(turret.elevGroup.matrix);
  target.applyMatrix4(az.matrix);
  target.applyMatrix4(turret.mountGroup.matrix);
  return target;
}

// ---------------------------------------------------------------------------
// 4 Articulated Flak PD Turrets
// ---------------------------------------------------------------------------

const GALACTICA_PDC_SCALE = 3.5;
let _pdcGeos = null;

function getGalacticaPdcGeometries() {
  if (_pdcGeos) return _pdcGeos;
  const S = GALACTICA_PDC_SCALE;

  const baseGeo = new THREE.CylinderGeometry(0.54 * S, 0.70 * S, 0.24 * S, 6);
  baseGeo.rotateX(Math.PI / 2);
  baseGeo.translate(0, 0, 0.12 * S);

  const housingGeo = new THREE.BoxGeometry(0.92 * S, 0.70 * S, 0.44 * S);
  housingGeo.translate(-0.06 * S, 0, 0.40 * S);

  const barrelGeo = new THREE.CylinderGeometry(0.09 * S, 0.12 * S, 1.15 * S, 6, 1, true);
  barrelGeo.rotateZ(-Math.PI / 2);
  barrelGeo.translate(0.62 * S, 0, 0);

  const muzzleGeo = new THREE.CylinderGeometry(0.13 * S, 0.13 * S, 0.18 * S, 6, 1, true);
  muzzleGeo.rotateZ(-Math.PI / 2);
  muzzleGeo.translate(1.18 * S, 0, 0);

  _pdcGeos = { baseGeo, housingGeo, barrelGeo, muzzleGeo };
  return _pdcGeos;
}

/**
 * Builds the 4 articulated Flak Point Defense turrets matching `BATTLESTAR_PDC_MOUNTS`.
 * Matches the `{ id, mount, group, baseGroup, azimuthGroup, elevGroup, barrelTipLocal }` contract.
 */
export function buildGalacticaPdcs(baseMat, houseMat, barrelMat, muzzleMat = null) {
  const geos = getGalacticaPdcGeometries();
  const S = GALACTICA_PDC_SCALE;
  const mMat = muzzleMat || barrelMat;
  const list = [];

  for (const mount of BATTLESTAR_PDC_MOUNTS) {
    const group = new THREE.Group();
    group.name = `pdc_${mount.id}`;
    group.position.set(mount.x, -mount.y, mount.z);
    group.quaternion.copy(buildMountQuaternion(mount));

    const baseGroup = new THREE.Group();
    baseGroup.name = `pdcBase_${mount.id}`;
    baseGroup.add(new THREE.Mesh(geos.baseGeo, baseMat));
    group.add(baseGroup);

    const azimuthGroup = new THREE.Group();
    azimuthGroup.name = `pdcAzimuth_${mount.id}`;
    azimuthGroup.rotation.order = 'ZYX';
    azimuthGroup.add(new THREE.Mesh(geos.housingGeo, houseMat));
    group.add(azimuthGroup);

    const elevGroup = new THREE.Group();
    elevGroup.name = `pdcElev_${mount.id}`;
    elevGroup.rotation.order = 'ZYX';
    elevGroup.position.set(0.26 * S, 0, 0.44 * S);
    elevGroup.add(new THREE.Mesh(geos.barrelGeo, barrelMat));
    elevGroup.add(new THREE.Mesh(geos.muzzleGeo, mMat));
    azimuthGroup.add(elevGroup);

    list.push({
      id: mount.id,
      mount,
      group,
      baseGroup,
      azimuthGroup,
      elevGroup,
      barrelTipLocal: new THREE.Vector3(1.28 * S, 0, 0),
    });
  }
  return list;
}

// ---------------------------------------------------------------------------
// Bow Torpedo Launcher Ports
// ---------------------------------------------------------------------------

let _torpTubeGeos = null;
function getTorpedoTubeGeometries() {
  if (_torpTubeGeos) return _torpTubeGeos;
  const shroud = new THREE.BoxGeometry(6.0, 2.8, 2.4);
  const aperture = new THREE.CylinderGeometry(0.9, 0.9, 0.4, 8);
  aperture.rotateZ(-Math.PI / 2);
  _torpTubeGeos = { shroud, aperture };
  return _torpTubeGeos;
}

/**
 * Builds the twin bow torpedo launcher ports at `BATTLESTAR_TORPEDO_TUBES.tubes`.
 * All geometry sits aft (`x <= tube.x - 0.1`) so the `±45°` forward torpedo cones clear cleanly.
 */
export function buildGalacticaTorpedoTubes(housingMat, portMat) {
  const g = getTorpedoTubeGeometries();
  const group = new THREE.Group();
  group.name = 'galacticaTorpedoTubes';
  group.userData.tubes = BATTLESTAR_TORPEDO_TUBES.tubes.map((t) => ({ ...t }));

  for (const tube of BATTLESTAR_TORPEDO_TUBES.tubes) {
    const portGroup = new THREE.Group();
    portGroup.name = `galacticaTorp_${tube.id}`;
    portGroup.position.set(tube.x, -tube.y, tube.z);

    const shroud = new THREE.Mesh(g.shroud, housingMat);
    shroud.name = `galacticaTorpShroud_${tube.id}`;
    shroud.position.set(-3.2, 0, 0);
    portGroup.add(shroud);

    const aperture = new THREE.Mesh(g.aperture, portMat);
    aperture.name = `galacticaTorpAperture_${tube.id}`;
    aperture.position.set(-0.35, 0, 0);
    portGroup.add(aperture);

    group.add(portGroup);
  }
  return group;
}

// ---------------------------------------------------------------------------
// Hull Surface Raycast Sampler
// ---------------------------------------------------------------------------

let _galacticaRaycastMesh = null;
let _galacticaRaycaster = null;
const _rayOrigin = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _sampleCache = new Map();

function getGalacticaRaycastContext() {
  if (!_galacticaRaycastMesh) {
    _galacticaRaycastMesh = new THREE.Mesh(
      getGalacticaHullGeometry(),
      new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })
    );
    _galacticaRaycastMesh.updateMatrixWorld(true);
  }
  if (!_galacticaRaycaster) {
    _galacticaRaycaster = new THREE.Raycaster();
  }
  return { mesh: _galacticaRaycastMesh, raycaster: _galacticaRaycaster };
}

function nearestHullPoint(geo, point) {
  const pos = geo.attributes.position;
  const idx = geo.index;
  const tri = new THREE.Triangle();
  const closest = new THREE.Vector3();
  const triCount = idx ? idx.count / 3 : pos.count / 3;
  let bestDistSq = Infinity;
  const best = point.clone();

  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    tri.a.fromBufferAttribute(pos, i0);
    tri.b.fromBufferAttribute(pos, i1);
    tri.c.fromBufferAttribute(pos, i2);
    tri.closestPointToPoint(point, closest);
    const dSq = point.distanceToSquared(closest);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      best.copy(closest);
    }
  }
  return best;
}

/**
 * Raycasts from outside the `600x248x89` Galactica hull (`±400 m` offset) inward toward
 * `(xThree, yThree, zThree)` along `-dirThree`. Falls back to reverse ray / nearest hull triangle.
 * Supports both `(xThree, yThree, zThree, dirThree)` and `(origin, dir)` call signatures.
 *
 * @returns {THREE.Vector3} Surface point in Three.js ship-local coordinates
 */
export function sampleGalacticaSurface(xOrOrigin, yOrDir, zThree, dirThree) {
  let ox, oy, oz, dir;
  if (typeof xOrOrigin === 'number') {
    ox = xOrOrigin;
    oy = yOrDir ?? 0;
    oz = zThree ?? 0;
    dir = dirThree;
  } else {
    ox = Array.isArray(xOrOrigin) ? (xOrOrigin[0] ?? 0) : (xOrOrigin?.x ?? 0);
    oy = Array.isArray(xOrOrigin) ? (xOrOrigin[1] ?? 0) : (xOrOrigin?.y ?? 0);
    oz = Array.isArray(xOrOrigin) ? (xOrOrigin[2] ?? 0) : (xOrOrigin?.z ?? 0);
    dir = yOrDir;
  }

  const dxRaw = Array.isArray(dir) ? (dir[0] ?? 0) : (dir?.x ?? 0);
  const dyRaw = Array.isArray(dir) ? (dir[1] ?? 0) : (dir?.y ?? 0);
  const dzRaw = Array.isArray(dir) ? (dir[2] ?? 1) : (dir?.z ?? 1);
  const dLen = Math.hypot(dxRaw, dyRaw, dzRaw) || 1;
  const dx = dxRaw / dLen;
  const dy = dyRaw / dLen;
  const dz = dzRaw / dLen;

  const key = `${ox.toFixed(2)}:${oy.toFixed(2)}:${oz.toFixed(2)}:${dx.toFixed(3)}:${dy.toFixed(3)}:${dz.toFixed(3)}`;
  if (_sampleCache.has(key)) {
    return _sampleCache.get(key).clone();
  }

  const { mesh, raycaster } = getGalacticaRaycastContext();
  _rayOrigin.set(ox + dx * 400, oy + dy * 400, oz + dz * 400);
  _rayDir.set(-dx, -dy, -dz);
  raycaster.set(_rayOrigin, _rayDir);
  let hits = raycaster.intersectObject(mesh, false);

  if (hits.length === 0) {
    _rayOrigin.set(ox - dx * 400, oy - dy * 400, oz - dz * 400);
    _rayDir.set(dx, dy, dz);
    raycaster.set(_rayOrigin, _rayDir);
    hits = raycaster.intersectObject(mesh, false);
  }

  const result = hits.length > 0
    ? hits[0].point.clone()
    : nearestHullPoint(mesh.geometry, new THREE.Vector3(ox, oy, oz));

  _sampleCache.set(key, result.clone());
  return result;
}
