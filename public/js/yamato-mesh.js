/**
 * BROADSIDE HYPERION — Yamato-class dreadnought mesh helpers (renderer side).
 *
 * Decodes the generated `YAMATO_MODEL` (public/js/yamato-model-data.js) into three.js
 * geometry and builds the pieces the renderer assembles for the `dreadnought` hull:
 * the vertex-coloured hull, five articulated laser turrets, the instanced flak guns,
 * and the four-piece capsule shield. Everything is in the ship-local three.js frame
 * (nose +X, PORT +Y, dorsal +Z, metres) and is headless safe (no DOM, no WebGL).
 *
 * Decoded geometries are cached at module level and shared by every ship. Never
 * dispose them.
 */

import * as THREE from 'three';
import { YAMATO_MODEL } from './yamato-model-data.js';
import {
  DREADNOUGHT_SCALE,
  DREADNOUGHT_SHIELD_CAPSULE,
  DREADNOUGHT_TURRET_BARRELS,
  DREADNOUGHT_TORPEDO_TUBES,
} from './dreadnought-spec.js';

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
    for (const [r, g, b] of YAMATO_MODEL.palette) {
      c.setRGB(r, g, b, THREE.SRGBColorSpace);
      _paletteLinear.push([c.r, c.g, c.b]);
    }
  }
  return _paletteLinear;
}

/**
 * Decodes one encoded mesh (`hull` or a template `house`) into a BufferGeometry with
 * `position`, linear `color` and a triangle index.
 */
export function decodeYamatoMesh(mesh) {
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
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

let _hullGeo = null;
/** Shared decoded hull geometry (15.9k triangles, vertex coloured). */
export function getYamatoHullGeometry() {
  if (!_hullGeo) _hullGeo = decodeYamatoMesh(YAMATO_MODEL.hull);
  return _hullGeo;
}

const _houseGeos = {};
/** Shared turret house geometry for a template (`main` | `secondary`). Turret-local frame. */
export function getYamatoHouseGeometry(type) {
  if (!_houseGeos[type]) _houseGeos[type] = decodeYamatoMesh(YAMATO_MODEL.templates[type].house);
  return _houseGeos[type];
}

// ---------------------------------------------------------------------------
// Simple geometry merge (position + normal + index) without BufferGeometryUtils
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
  const idx = new Uint32Array(iTotal);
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

const _barrelGeos = {};
const _muzzleTipGeos = {};
const _barbetteGeos = {};

/**
 * Merged 3-stage Shock Cannon triple barrel for a template, lying along +X
 * in turret-elevation space (origin at the trunnion), each barrel at its
 * original lateral offset so muzzle flashes and barrel spacing stay aligned.
 */
export function getYamatoBarrelGeometry(type) {
  if (!_barrelGeos[type]) {
    const S = DREADNOUGHT_SCALE;
    const b = YAMATO_MODEL.templates[type].barrels;
    const isMain = type === 'main';
    const rBreech = (isMain ? 0.48 : 0.33) * S;
    const rMid = (isMain ? 0.42 : 0.29) * S;
    const rTip = (isMain ? 0.34 : 0.24) * S;
    const len = b.length;
    const len1 = len * 0.34;
    const len2 = len * 0.56;
    const len3 = len * 0.10;
    const parts = [];
    for (const off of b.offsets) {
      const breech = new THREE.CylinderGeometry(rMid, rBreech, len1, 10);
      breech.rotateZ(-Math.PI / 2);
      breech.translate(len1 * 0.5, off, 0);
      parts.push(breech);

      const tube = new THREE.CylinderGeometry(rTip, rMid, len2, 10);
      tube.rotateZ(-Math.PI / 2);
      tube.translate(len * 0.34 + len2 * 0.5, off, 0);
      parts.push(tube);

      const brake = new THREE.CylinderGeometry(rTip * 1.05, rTip * 1.26, len3, 10);
      brake.rotateZ(-Math.PI / 2);
      brake.translate(len * 0.90 + len3 * 0.5, off, 0);
      parts.push(brake);
    }
    _barrelGeos[type] = mergeSimple(parts);
    for (const g of parts) g.dispose();
  }
  return _barrelGeos[type];
}

/**
 * Merged emitter rings/caps at the muzzle end (`x = b.length`) of all three
 * barrels for a Yamato turret template.
 */
export function getYamatoMuzzleTipsGeometry(type) {
  if (!_muzzleTipGeos[type]) {
    const S = DREADNOUGHT_SCALE;
    const b = YAMATO_MODEL.templates[type].barrels;
    const isMain = type === 'main';
    const rTip = (isMain ? 0.34 : 0.24) * S;
    const tipLen = (isMain ? 0.32 : 0.22) * S;
    const parts = [];
    for (const off of b.offsets) {
      const cap = new THREE.CylinderGeometry(rTip * 1.09, rTip * 1.14, tipLen, 10);
      cap.rotateZ(-Math.PI / 2);
      cap.translate(b.length - tipLen * 0.5, off, 0);
      parts.push(cap);
    }
    _muzzleTipGeos[type] = mergeSimple(parts);
    for (const g of parts) g.dispose();
  }
  return _muzzleTipGeos[type];
}

/**
 * Armored barbette collar and rangefinder ears framing each Yamato turret
 * house so turrets read clearly against the dark steel hull deck.
 */
export function getYamatoBarbetteGeometry(type) {
  if (!_barbetteGeos[type]) {
    const S = DREADNOUGHT_SCALE;
    const isMain = type === 'main';
    const topR = (isMain ? 2.35 : 1.50) * S;
    const botR = (isMain ? 2.65 : 1.72) * S;
    const ring = new THREE.CylinderGeometry(topR, botR, 0.60 * S, 14);
    ring.rotateX(Math.PI / 2);
    ring.translate(-0.20 * S, 0, -0.05 * S);

    const earY = (isMain ? 2.85 : 1.75) * S;
    const earZ = (isMain ? 0.85 : 0.95) * S;
    const earX = (isMain ? -0.75 : -0.45) * S;
    const earDims = isMain ? [0.95 * S, 0.72 * S, 0.55 * S] : [0.65 * S, 0.50 * S, 0.42 * S];
    const earPort = new THREE.BoxGeometry(earDims[0], earDims[1], earDims[2]);
    earPort.translate(earX, earY, earZ);
    const earStbd = new THREE.BoxGeometry(earDims[0], earDims[1], earDims[2]);
    earStbd.translate(earX, -earY, earZ);

    const merged = mergeSimple([ring, earPort, earStbd]);
    ring.dispose();
    earPort.dispose();
    earStbd.dispose();

    const vCount = merged.getAttribute('position').count;
    const colors = new Float32Array(vCount * 3);
    for (let i = 0; i < vCount; i++) {
      colors[i * 3] = 0.76;
      colors[i * 3 + 1] = 0.82;
      colors[i * 3 + 2] = 0.90;
    }
    merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    _barbetteGeos[type] = merged;
  }
  return _barbetteGeos[type];
}

let _flakGeo = null;
/** Tiny flak gun (box mount + twin short barrels), pointing outward along +Y. A few dozen triangles. */
export function getYamatoFlakGeometry() {
  if (!_flakGeo) {
    const mount = new THREE.BoxGeometry(0.9, 0.5, 0.5);
    mount.translate(0, 0.25, 0);
    const parts = [mount];
    for (const z of [-0.16, 0.16]) {
      const barrel = new THREE.CylinderGeometry(0.09, 0.09, 1.1, 6);
      barrel.translate(0, 0.5 + 0.55, z);
      parts.push(barrel);
    }
    _flakGeo = mergeSimple(parts);
    for (const g of parts) g.dispose();
  }
  return _flakGeo;
}

// ---------------------------------------------------------------------------
// Hull surface sampler (used to lift RCS pods and lights onto the skin)
// ---------------------------------------------------------------------------

let _profile = null;
function buildProfile() {
  const geo = getYamatoHullGeometry();
  const p = geo.attributes.position;
  const half = YAMATO_MODEL.length / 2 + 1;
  const n = Math.ceil(half * 2) + 1; // 1 m bins
  const bins = Array.from({ length: n }, () => ({ y: -1, zAtY: 0, top: -Infinity, bottom: Infinity }));
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = Math.abs(p.getY(i));
    const z = p.getZ(i);
    const k = Math.max(0, Math.min(n - 1, Math.round(x + half)));
    const b = bins[k];
    if (y > b.y) { b.y = y; b.zAtY = z; }
    if (z > b.top) b.top = z;
    if (z < b.bottom) b.bottom = z;
  }
  // Fill empty bins from the nearest filled neighbour.
  for (let k = 0; k < n; k++) {
    if (bins[k].y >= 0) continue;
    for (let d = 1; d < n; d++) {
      const nb = bins[k - d] && bins[k - d].y >= 0 ? bins[k - d] : (bins[k + d] && bins[k + d].y >= 0 ? bins[k + d] : null);
      if (nb) { bins[k] = { ...nb }; break; }
    }
  }
  _profile = { half, bins };
}

/** Hull cross-section at ship-local x: `{ halfWidth, zAtHalfWidth, top, bottom }` in metres. */
export function sampleYamatoHull(x) {
  if (!_profile) buildProfile();
  const k = Math.max(0, Math.min(_profile.bins.length - 1, Math.round(x + _profile.half)));
  const b = _profile.bins[k];
  return { halfWidth: Math.max(0, b.y), zAtHalfWidth: b.zAtY, top: b.top, bottom: b.bottom };
}

let _yamatoRaycastMesh = null;
let _yamatoRaycaster = null;
const _yamatoRayOrigin = new THREE.Vector3();
const _yamatoRayDir = new THREE.Vector3();
const _yamatoSampleCache = new Map();

function getYamatoRaycastContext() {
  if (!_yamatoRaycastMesh) {
    _yamatoRaycastMesh = new THREE.Mesh(
      getYamatoHullGeometry(),
      new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })
    );
    _yamatoRaycastMesh.updateMatrixWorld(true);
  }
  if (!_yamatoRaycaster) {
    _yamatoRaycaster = new THREE.Raycaster();
  }
  return { mesh: _yamatoRaycastMesh, raycaster: _yamatoRaycaster };
}

/**
 * Samples the exact Yamato hull half-width (`|y|`) at ship-local `(x, zTarget)` on the
 * port (`side >= 0`) or starboard (`side < 0`) flank via cached mesh raycasting.
 * Falls back to `sampleYamatoHull(x).halfWidth` if no hull triangle intersects the ray.
 */
export function sampleYamatoWidthAtZ(x, zTarget, side = 1) {
  const s = side >= 0 ? 1 : -1;
  const key = `w:${x.toFixed(2)}:${zTarget.toFixed(2)}:${s}`;
  if (_yamatoSampleCache.has(key)) return _yamatoSampleCache.get(key);

  const { mesh, raycaster } = getYamatoRaycastContext();
  _yamatoRayOrigin.set(x, s * 150, zTarget);
  _yamatoRayDir.set(0, -s, 0);
  raycaster.set(_yamatoRayOrigin, _yamatoRayDir);
  const hits = raycaster.intersectObject(mesh, false);
  const result = hits.length > 0 ? Math.abs(hits[0].point.y) : sampleYamatoHull(x).halfWidth;
  _yamatoSampleCache.set(key, result);
  return result;
}

/**
 * Samples the exact dorsal (`side >= 0`) or ventral (`side < 0`) Yamato hull surface Z
 * at ship-local `(x, yTarget)` (signed `yTarget`) via cached mesh raycasting.
 * Falls back to `sampleYamatoHull(x)` if no hull triangle intersects the ray.
 */
export function sampleYamatoDeckZAtY(x, yTarget, side = 1) {
  const s = side >= 0 ? 1 : -1;
  const key = `z:${x.toFixed(2)}:${yTarget.toFixed(2)}:${s}`;
  if (_yamatoSampleCache.has(key)) return _yamatoSampleCache.get(key);

  const { mesh, raycaster } = getYamatoRaycastContext();
  _yamatoRayOrigin.set(x, yTarget, s * 150);
  _yamatoRayDir.set(0, 0, -s);
  raycaster.set(_yamatoRayOrigin, _yamatoRayDir);
  const hits = raycaster.intersectObject(mesh, false);
  let result;
  if (hits.length > 0) {
    result = hits[0].point.z;
  } else {
    const sec = sampleYamatoHull(x);
    result = s >= 0 ? sec.top : sec.bottom;
  }
  _yamatoSampleCache.set(key, result);
  return result;
}

// ---------------------------------------------------------------------------
// Articulated laser turrets
// ---------------------------------------------------------------------------

/**
 * Builds the five turret groups. Returns `{ [id]: { yawGroup, elevGroup, def } }`.
 * `yawGroup` sits at the pivot (rotation.z = restYaw at rest, ZYX order) and holds the
 * shared house mesh; `elevGroup` sits at the template trunnion and holds the merged
 * barrels (rotation.y = -elev raises the muzzle toward +Z).
 */
export function buildYamatoTurrets(houseMaterial, barrelMaterials, muzzleTipMaterial = null) {
  const turrets = {};
  for (const def of YAMATO_MODEL.turrets) {
    const tmpl = YAMATO_MODEL.templates[def.type];
    const yawGroup = new THREE.Group();
    yawGroup.name = `yamatoTurret_${def.id}`;
    yawGroup.rotation.order = 'ZYX';
    yawGroup.position.set(def.pivot[0], def.pivot[1], def.pivot[2]);
    yawGroup.rotation.z = def.restYaw;

    const house = new THREE.Mesh(getYamatoHouseGeometry(def.type), houseMaterial);
    house.name = `yamatoHouse_${def.id}`;
    house.scale.set(1.06, 1.06, 1.15);
    yawGroup.add(house);

    const barbette = new THREE.Mesh(getYamatoBarbetteGeometry(def.type), houseMaterial);
    barbette.name = `yamatoBarbette_${def.id}`;
    yawGroup.add(barbette);

    const elevGroup = new THREE.Group();
    elevGroup.name = `yamatoElev_${def.id}`;
    elevGroup.rotation.order = 'ZYX';
    elevGroup.position.set(tmpl.barrels.trunnion[0], tmpl.barrels.trunnion[1], tmpl.barrels.trunnion[2]);
    const barrels = new THREE.Mesh(getYamatoBarrelGeometry(def.type), barrelMaterials[def.type]);
    barrels.name = `yamatoBarrels_${def.id}`;
    elevGroup.add(barrels);
    if (muzzleTipMaterial) {
      const muzzleTips = new THREE.Mesh(getYamatoMuzzleTipsGeometry(def.type), muzzleTipMaterial);
      muzzleTips.name = `yamatoMuzzleTips_${def.id}`;
      elevGroup.add(muzzleTips);
    }
    yawGroup.add(elevGroup);

    const specBarrels = DREADNOUGHT_TURRET_BARRELS[def.type] || tmpl.barrels;
    const muzzleLocal = new THREE.Vector3(specBarrels.length, 0, 0);
    elevGroup.userData.muzzleLocal = muzzleLocal.clone();

    turrets[def.id] = {
      yawGroup,
      elevGroup,
      def,
      barrelLength: specBarrels.length,
      barrelOffsets: specBarrels.offsets,
      muzzleLocal,
    };
  }
  return turrets;
}

// ---------------------------------------------------------------------------
// Bow Torpedo Shutter Apertures
// ---------------------------------------------------------------------------

let _yamatoTorpGeos = null;
function getYamatoTorpedoTubeGeometries() {
  if (_yamatoTorpGeos) return _yamatoTorpGeos;
  const S = DREADNOUGHT_SCALE;
  const shroud = new THREE.BoxGeometry(2.0 * S, 0.72 * S, 0.56 * S);
  const aperture = new THREE.CylinderGeometry(0.24 * S, 0.24 * S, 0.14 * S, 8);
  aperture.rotateZ(-Math.PI / 2);
  _yamatoTorpGeos = { shroud, aperture };
  return _yamatoTorpGeos;
}

/**
 * Builds subtle Yamato bow torpedo shutter apertures at `DREADNOUGHT_TORPEDO_TUBES.tubes`
 * (`x: 167, y: ±5, z: 6` physics -> `(x, -y, z)` Three.js), with all geometry at `x <= 167`
 * so `±45°` forward torpedo cones clear completely.
 */
export function buildYamatoTorpedoTubes(tubeMat, glowMat) {
  const g = getYamatoTorpedoTubeGeometries();
  const S = DREADNOUGHT_SCALE;
  const group = new THREE.Group();
  group.name = 'yamatoTorpedoTubes';

  for (const tube of DREADNOUGHT_TORPEDO_TUBES.tubes) {
    const portGroup = new THREE.Group();
    portGroup.name = `yamatoTorp_${tube.id}`;
    portGroup.position.set(tube.x, -tube.y, tube.z);

    const shroud = new THREE.Mesh(g.shroud, tubeMat);
    shroud.name = `yamatoTorpShroud_${tube.id}`;
    shroud.position.set(-1.02 * S, 0, 0);
    portGroup.add(shroud);

    const aperture = new THREE.Mesh(g.aperture, glowMat);
    aperture.name = `yamatoTorpAperture_${tube.id}`;
    aperture.position.set(-0.08 * S, 0, 0);
    portGroup.add(aperture);

    group.add(portGroup);
  }
  return group;
}

/**
 * Applies `ship.weapons.turrets` poses (physics body frame: yaw positive toward starboard,
 * elev positive up) to the turret groups. Three +Y is port, so the yaw sign flips.
 * Entries that are missing keep their current (rest) pose.
 */
export function applyYamatoTurretPoses(turrets, poses) {
  if (!turrets || !Array.isArray(poses)) return;
  for (const p of poses) {
    const t = p && turrets[p.id];
    if (!t) continue;
    if (Number.isFinite(p.yaw)) t.yawGroup.rotation.z = -p.yaw;
    if (Number.isFinite(p.elev)) t.elevGroup.rotation.y = -p.elev;
  }
}

/** Barrel-tip / muzzle origin of a turret in ship-local three space (for tests and flashes). */
export function getYamatoTurretMuzzleLocal(turret, target = new THREE.Vector3()) {
  const b = YAMATO_MODEL.templates[turret.def.type].barrels;
  turret.yawGroup.updateMatrix();
  turret.elevGroup.updateMatrix();
  target.set(b.length, 0, 0);
  target.applyMatrix4(turret.elevGroup.matrix);
  target.applyMatrix4(turret.yawGroup.matrix);
  return target;
}

// ---------------------------------------------------------------------------
// Flak guns
// ---------------------------------------------------------------------------

/**
 * One InstancedMesh of tiny flak guns at every `flakMounts[i].pos`, facing outward
 * (+Y port, -Y starboard in three space) and scaled by `size`.
 */
export function buildYamatoFlak(material) {
  const mounts = YAMATO_MODEL.flakMounts;
  const mesh = new THREE.InstancedMesh(getYamatoFlakGeometry(), material, mounts.length);
  mesh.name = 'yamatoFlak';
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const zAxis = new THREE.Vector3(0, 0, 1);
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  mounts.forEach((f, i) => {
    q.setFromAxisAngle(zAxis, f.side === 'starboard' ? Math.PI : 0);
    pos.set(f.pos[0], f.pos[1], f.pos[2]);
    scl.setScalar(f.size);
    m.compose(pos, q, scl);
    mesh.setMatrixAt(i, m);
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.frustumCulled = false;
  mesh.userData.flakMounts = mounts.map((f) => ({ pos: f.pos.slice(), side: f.side, size: f.size }));
  return mesh;
}

// ---------------------------------------------------------------------------
// Capsule shield
// ---------------------------------------------------------------------------

function closestOnAxisX(x, seg) {
  return Math.max(-seg, Math.min(seg, x));
}

/** Builds a parametric patch and flips its winding so the faces point away from the capsule axis. */
function paramPatch(nu, nv, fn, seg) {
  const pos = [];
  const uv = [];
  const idx = [];
  for (let j = 0; j <= nv; j++) {
    for (let i = 0; i <= nu; i++) {
      const p = fn(i / nu, j / nv);
      pos.push(p[0], p[1], p[2]);
      uv.push(i / nu, j / nv);
    }
  }
  const row = nu + 1;
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const a = j * row + i;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  // Orientation vote
  let vote = 0;
  const A = new THREE.Vector3();
  const B = new THREE.Vector3();
  const C = new THREE.Vector3();
  const n = new THREE.Vector3();
  const out = new THREE.Vector3();
  for (let t = 0; t < idx.length; t += 3) {
    A.set(pos[idx[t] * 3], pos[idx[t] * 3 + 1], pos[idx[t] * 3 + 2]);
    B.set(pos[idx[t + 1] * 3], pos[idx[t + 1] * 3 + 1], pos[idx[t + 1] * 3 + 2]);
    C.set(pos[idx[t + 2] * 3], pos[idx[t + 2] * 3 + 1], pos[idx[t + 2] * 3 + 2]);
    n.subVectors(B, A).cross(C.clone().sub(A));
    const cx = (A.x + B.x + C.x) / 3;
    out.set(cx - closestOnAxisX(cx, seg), (A.y + B.y + C.y) / 3, (A.z + B.z + C.z) / 3);
    vote += Math.sign(n.dot(out)) * (n.lengthSq() > 1e-12 ? 1 : 0);
  }
  if (vote < 0) {
    for (let t = 0; t < idx.length; t += 3) {
      const tmp = idx[t + 1];
      idx[t + 1] = idx[t + 2];
      idx[t + 2] = tmp;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const _capsuleCache = new Map();
/**
 * Four shield zone geometries for a capsule (axis along local +X through the origin):
 * `port` / `starboard` = half-cylinder barrel plus the 45..90 degree end zones on that
 * half (split at the y = 0 plane), `fore` / `aft` = 0..45 degree spherical caps.
 * Cached by `radius:tipHalfLength` and shared across ships.
 */
export function getCapsuleShieldGeometries(spec = DREADNOUGHT_SHIELD_CAPSULE) {
  const s = spec || DREADNOUGHT_SHIELD_CAPSULE;
  const R = s.radius;
  const key = `${R}:${s.tipHalfLength}`;
  const cached = _capsuleCache.get(key);
  if (cached) return cached;

  const seg = s.tipHalfLength - R;
  const PI = Math.PI;

  // Half index: +1 = port (y >= 0), -1 = starboard (y <= 0)
  const angleFor = (half, u) => (half > 0 ? -PI / 2 + PI * u : PI / 2 + PI * u);
  const barrel = (half) => paramPatch(12, 8, (u, v) => {
    const a = angleFor(half, u);
    return [-seg + 2 * seg * v, R * Math.cos(a), R * Math.sin(a)];
  }, seg);
  const sphereZone = (end, thetaMin, thetaMax, fullTurn, half) => paramPatch(fullTurn ? 20 : 12, 5, (u, v) => {
    const th = thetaMin + (thetaMax - thetaMin) * v;
    const a = fullTurn ? 2 * PI * u : angleFor(half, u);
    return [end * seg + end * R * Math.cos(th), R * Math.sin(th) * Math.cos(a), R * Math.sin(th) * Math.sin(a)];
  }, seg);

  const side = (half) => {
    const parts = [barrel(half), sphereZone(1, PI / 4, PI / 2, false, half), sphereZone(-1, PI / 4, PI / 2, false, half)];
    const merged = mergeSimple(parts);
    for (const g of parts) g.dispose();
    return merged;
  };

  const entry = {
    port: side(1),
    starboard: side(-1),
    fore: sphereZone(1, 0, PI / 4, true, 1),
    aft: sphereZone(-1, 0, PI / 4, true, 1),
  };
  for (const g of Object.values(entry)) {
    g.computeBoundingBox();
    g.computeBoundingSphere();
  }
  _capsuleCache.set(key, entry);
  return entry;
}
