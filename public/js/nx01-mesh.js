/**
 * BROADSIDE HYPERION — Enterprise NX-01 3D mesh builder
 *
 * Decodes the generated `NX01_MODEL` (public/js/nx01-model-data.js, built by scripts/build-nx01-model.mjs from an
 * accurate 3D-printing kit of the NX-01) into three.js geometry and builds the pieces the renderer assembles for
 * the `nx01` hull:
 *   - the hull: ONE indexed, UV-mapped BufferGeometry (about 7,500 triangles) with baked smooth normals; every
 *     surface detail (aztec plating, windows, grilles, impulse exhausts, nav lights, lettering, livery) lives in
 *     the atlas painted by `nx01-skin.js`; `getNx01TriangleRegions()` gives the per-triangle region ids
 *   - glow parts: Bussard collector caps, deflector disc, translucent warp-grille overlays (`buildNx01GlowParts`)
 *   - 4 articulated phase cannon turrets (`NX01_TURRETS`) and 2 bow torpedo tube ports (`NX01_TORPEDO_TUBES`)
 *   - `sampleNx01Surface` raycaster used to seat RCS pods, nav lights, turrets and tube ports flush
 *
 * Everything is in the ship-local three.js frame (+X bow, +Y PORT, +Z dorsal, metres): physics (x, y, z) maps to
 * three (x, -y, z). Headless safe (no DOM, no WebGL, no canvas).
 * Shared geometries and textures are cached at module level; never dispose them.
 */

import * as THREE from 'three';
import { NX01_MODEL } from './nx01-model-data.js';
import {
  NX01_TURRETS,
  NX01_TURRET_TRUNNION,
  NX01_TURRET_BARRELS,
  NX01_TORPEDO_TUBES,
} from './nx01-spec.js';
import { NX01_NACELLE_AXIS } from './nx01-atlas.js';
import { getNx01SkinTextures } from './nx01-skin.js';
import { buildMountQuaternion } from './galactica-mesh.js';

export { buildMountQuaternion };

function decodeBase64(str) {
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

let _decoded = null;
/** Decodes `NX01_MODEL` once: `{ geometry, regions }` (three frame, y already as stored). */
function decodeModel() {
  if (_decoded) return _decoded;
  const m = NX01_MODEL;
  const pb = decodeBase64(m.position);
  const q = new Int16Array(pb.buffer, pb.byteOffset, pb.byteLength >> 1);
  const pos = new Float32Array(q.length);
  for (let i = 0; i < q.length; i += 3) {
    pos[i] = q[i] * m.posScale[0] + m.posOffset[0];
    pos[i + 1] = q[i + 1] * m.posScale[1] + m.posOffset[1];
    pos[i + 2] = q[i + 2] * m.posScale[2] + m.posOffset[2];
  }
  const nb = decodeBase64(m.normal);
  const n8 = new Int8Array(nb.buffer, nb.byteOffset, nb.byteLength);
  const nor = new Float32Array(n8.length);
  for (let i = 0; i < n8.length; i += 3) {
    const x = n8[i] / 127; const y = n8[i + 1] / 127; const z = n8[i + 2] / 127;
    const l = Math.hypot(x, y, z) || 1;
    nor[i] = x / l; nor[i + 1] = y / l; nor[i + 2] = z / l;
  }
  const ub = decodeBase64(m.uv);
  const u16 = new Uint16Array(ub.buffer, ub.byteOffset, ub.byteLength >> 1);
  const uv = new Float32Array(u16.length);
  for (let i = 0; i < u16.length; i++) uv[i] = u16[i] / 65535;
  const ib = decodeBase64(m.index);
  const idx = m.indexType === 'u32'
    ? new Uint32Array(ib.buffer, ib.byteOffset, ib.byteLength >> 2)
    : new Uint16Array(ib.buffer, ib.byteOffset, ib.byteLength >> 1);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(m.indexType === 'u32' ? Uint32Array.from(idx) : Uint16Array.from(idx), 1));
  g.computeBoundingBox();
  g.computeBoundingSphere();
  _decoded = { geometry: g, regions: decodeBase64(m.regions) };
  return _decoded;
}

/** Shared UV-mapped, smooth-shaded NX-01 hull geometry (indexed). Never dispose. */
export function getNx01HullGeometry() {
  return decodeModel().geometry;
}

/** Per-triangle region ids (`NX01_REGION` in nx01-atlas.js), one byte per triangle of the hull index. */
export function getNx01TriangleRegions() {
  return decodeModel().regions;
}

/** Triangle count of the shared hull geometry. */
export function getNx01HullTriangleCount() {
  const g = getNx01HullGeometry();
  return g.index ? g.index.count / 3 : g.attributes.position.count / 3;
}

/** Hull material (map + emissiveMap atlas). Textures are shared and cached per team; never dispose them. */
export function createNx01HullMaterial(team = 'alpha') {
  const tex = getNx01SkinTextures(team);
  return new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: tex.map,
    emissive: 0xffffff,
    emissiveMap: tex.emissiveMap,
    emissiveIntensity: 1.0,
    roughness: 0.55,
    metalness: 0.35,
  });
}

// ---------------------------------------------------------------------------
// Emissive glow parts (Bussard collector caps, deflector disc, warp grille overlays)
// ---------------------------------------------------------------------------

let _glowGeos = null;
function getGlowGeometries() {
  if (_glowGeos) return _glowGeos;
  const bussard = new THREE.SphereGeometry(1, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2);
  bussard.rotateZ(-Math.PI / 2); // pole toward +X
  bussard.scale(4.6, 5.0, 5.0);
  const deflector = new THREE.CircleGeometry(NX01_DEFLECTOR_GLOW.radius, 20);
  deflector.rotateX(Math.PI); // faces -Z (ventral)
  // warp grille band: a thin quad wrapped on each nacelle side, long and narrow
  const grille = new THREE.PlaneGeometry(GRILLE_BAND.length, GRILLE_BAND.height);
  grille.rotateX(Math.PI / 2);
  _glowGeos = { bussard, deflector, grille };
  return _glowGeos;
}

/** Deflector dish glow disc on the saucer belly. Position is resolved against the real hull on first use. */
const NX01_DEFLECTOR_GLOW = Object.freeze({ x: 49, y: 0, radius: 6.4 });
/** Long blue warp-grille strip on the outboard / inboard flank of each nacelle. */
const GRILLE_BAND = Object.freeze({ xCentre: -75, length: 70, height: 1.6, zOffset: 0.3 });

/**
 * Builds the emissive parts as one group. Returns `{ group, materials }` where `materials` exposes
 * `{ deflector, bussard, grille, impulse }` MeshBasicMaterials (per ship; geometries are shared). The grille
 * overlays are translucent additive quads over the painted grilles so the warp glow can be tinted at runtime.
 */
export function buildNx01GlowParts() {
  const g = getGlowGeometries();
  const materials = {
    deflector: new THREE.MeshBasicMaterial({ color: 0xffb455 }),
    bussard: new THREE.MeshBasicMaterial({ color: 0xff4a1f }),
    grille: new THREE.MeshBasicMaterial({
      color: 0x4db8ff,
      transparent: true,
      opacity: 0.45,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
    impulse: new THREE.MeshBasicMaterial({ color: 0xff7a33 }),
  };
  const group = new THREE.Group();
  group.name = 'nx01Glow';

  const belly = sampleNx01Surface([NX01_DEFLECTOR_GLOW.x, 0, 0], [0, 0, -1]);
  const deflector = new THREE.Mesh(g.deflector, materials.deflector);
  deflector.name = 'nx01Deflector';
  deflector.position.set(NX01_DEFLECTOR_GLOW.x, 0, belly.z - 0.12);
  group.add(deflector);

  const A = NX01_NACELLE_AXIS;
  for (const side of [1, -1]) {
    const yT = side * A.y; // three frame: +y = port
    const bus = new THREE.Mesh(g.bussard, materials.bussard);
    bus.name = `nx01Bussard_${side > 0 ? 'port' : 'stbd'}`;
    bus.position.set(A.xFront - 5.0, yT, A.z);
    group.add(bus);
    for (const flank of [1, -1]) {
      const grille = new THREE.Mesh(g.grille, materials.grille);
      grille.name = `nx01Grille_${side > 0 ? 'port' : 'stbd'}_${flank > 0 ? 'out' : 'in'}`;
      // sit just outside the nacelle flank (nacelle half width ~5.7)
      grille.position.set(GRILLE_BAND.xCentre, yT + flank * (5.75 + GRILLE_BAND.zOffset * 0.2), A.z + 0.6);
      grille.renderOrder = 2;
      group.add(grille);
    }
  }
  group.userData.materials = materials;
  return { group, materials };
}

// ---------------------------------------------------------------------------
// Phase cannon turrets (articulated, twin barrel)
// ---------------------------------------------------------------------------

let _houseGeo = null;
let _barrelGeo = null;
let _muzzleGeo = null;

function mergeSimple(geos) {
  let vTotal = 0;
  let iTotal = 0;
  for (const g of geos) {
    vTotal += g.attributes.position.count;
    iTotal += g.index ? g.index.count : g.attributes.position.count;
  }
  const pos = new Float32Array(vTotal * 3);
  const nor = new Float32Array(vTotal * 3);
  const idx = new Uint16Array(iTotal);
  let vo = 0;
  let io = 0;
  for (const g of geos) {
    const n = g.attributes.position.count;
    pos.set(g.attributes.position.array, vo * 3);
    if (g.attributes.normal) nor.set(g.attributes.normal.array, vo * 3);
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
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/** Low armoured turntable + faceted cupola (mount frame: +Z is the surface normal). */
export function getNx01TurretHouseGeometry() {
  if (_houseGeo) return _houseGeo;
  const base = new THREE.CylinderGeometry(2.1, 2.4, 0.7, 10);
  base.rotateX(Math.PI / 2);
  base.translate(0, 0, 0.35);
  const cupola = new THREE.SphereGeometry(1.7, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2);
  cupola.rotateX(Math.PI / 2);
  cupola.scale(1, 1, 0.7);
  cupola.translate(0, 0, 0.7);
  _houseGeo = mergeSimple([base, cupola]);
  base.dispose();
  cupola.dispose();
  return _houseGeo;
}

export function getNx01TurretBarrelGeometry() {
  if (_barrelGeo) return _barrelGeo;
  const spec = NX01_TURRET_BARRELS.nx01;
  const parts = [];
  for (const off of spec.offsets) {
    const collar = new THREE.CylinderGeometry(0.42, 0.5, spec.length * 0.28, 8);
    collar.rotateZ(-Math.PI / 2);
    collar.translate(spec.length * 0.14, off, 0);
    parts.push(collar);
    const tube = new THREE.CylinderGeometry(0.24, 0.32, spec.length * 0.72, 8);
    tube.rotateZ(-Math.PI / 2);
    tube.translate(spec.length * 0.28 + spec.length * 0.36, off, 0);
    parts.push(tube);
  }
  _barrelGeo = mergeSimple(parts);
  for (const g of parts) g.dispose();
  return _barrelGeo;
}

export function getNx01TurretMuzzleGeometry() {
  if (_muzzleGeo) return _muzzleGeo;
  const spec = NX01_TURRET_BARRELS.nx01;
  const parts = [];
  for (const off of spec.offsets) {
    const cap = new THREE.CylinderGeometry(0.2, 0.3, 0.3, 8);
    cap.rotateZ(-Math.PI / 2);
    cap.translate(spec.length - 0.15, off, 0);
    parts.push(cap);
  }
  _muzzleGeo = mergeSimple(parts);
  for (const g of parts) g.dispose();
  return _muzzleGeo;
}

/**
 * Builds the 4 articulated phase cannon turrets matching `NX01_TURRETS`.
 * Returns `{ [id]: { group, mountGroup, azimuthGroup, yawGroup, elevGroup, kind, def, mount, barrelLength } }`.
 * `rotation.z = -yaw` on `yawGroup`, `rotation.y = -elev` on `elevGroup` (see Gotcha #54 / #82).
 */
export function buildNx01Turrets(houseMat, barrelMat, muzzleMat = null) {
  const turrets = {};
  const trunnion = NX01_TURRET_TRUNNION.nx01;
  const barrels = NX01_TURRET_BARRELS.nx01;
  for (const def of NX01_TURRETS) {
    const mountGroup = new THREE.Group();
    mountGroup.name = `nx01TurretMount_${def.id}`;
    mountGroup.position.set(def.x, -def.y, def.z);
    mountGroup.quaternion.copy(buildMountQuaternion(def));

    const azimuthGroup = new THREE.Group();
    azimuthGroup.name = `nx01Turret_${def.id}`;
    azimuthGroup.rotation.order = 'ZYX';
    azimuthGroup.rotation.z = -(def.restYaw ?? 0);

    const house = new THREE.Mesh(getNx01TurretHouseGeometry(), houseMat);
    house.name = `nx01House_${def.id}`;
    azimuthGroup.add(house);

    const elevGroup = new THREE.Group();
    elevGroup.name = `nx01Elev_${def.id}`;
    elevGroup.rotation.order = 'ZYX';
    elevGroup.position.set(trunnion[0], trunnion[1], trunnion[2]);
    elevGroup.rotation.y = -(def.restElev ?? 0);
    const barrelMesh = new THREE.Mesh(getNx01TurretBarrelGeometry(), barrelMat);
    barrelMesh.name = `nx01Barrels_${def.id}`;
    elevGroup.add(barrelMesh);
    if (muzzleMat) {
      const muzzles = new THREE.Mesh(getNx01TurretMuzzleGeometry(), muzzleMat);
      muzzles.name = `nx01Muzzles_${def.id}`;
      elevGroup.add(muzzles);
    }
    azimuthGroup.add(elevGroup);
    mountGroup.add(azimuthGroup);

    turrets[def.id] = {
      group: mountGroup,
      mountGroup,
      azimuthGroup,
      yawGroup: azimuthGroup,
      elevGroup,
      kind: 'nx01',
      def,
      mount: def,
      barrelLength: barrels.length,
    };
  }
  return turrets;
}

/** Applies `ship.weapons.turrets` poses (`yaw`, `elev`, mount-local physics frame) to the NX-01 turret groups. */
export function applyNx01TurretPoses(turrets, turretStates) {
  if (!turrets || !Array.isArray(turretStates)) return;
  for (const p of turretStates) {
    const t = p && turrets[p.id];
    if (!t) continue;
    const az = t.azimuthGroup || t.yawGroup;
    if (az && Number.isFinite(p.yaw)) az.rotation.z = -p.yaw;
    if (t.elevGroup && Number.isFinite(p.elev)) t.elevGroup.rotation.y = -p.elev;
  }
}

/** Centre-barrel muzzle of a built turret in ship-local three space. */
export function getNx01TurretMuzzleLocal(turret, target = new THREE.Vector3()) {
  const az = turret.azimuthGroup || turret.yawGroup;
  turret.mountGroup.updateMatrix();
  az.updateMatrix();
  turret.elevGroup.updateMatrix();
  target.set(NX01_TURRET_BARRELS.nx01.length, 0, 0);
  target.applyMatrix4(turret.elevGroup.matrix);
  target.applyMatrix4(az.matrix);
  target.applyMatrix4(turret.mountGroup.matrix);
  return target;
}

// ---------------------------------------------------------------------------
// Hull surface raycast sampler
// ---------------------------------------------------------------------------

let _rayMesh = null;
let _raycaster = null;
const _rayOrigin = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _sampleCache = new Map();
const RAY_OFFSET = 300;

function getRaycastContext() {
  if (!_rayMesh) {
    _rayMesh = new THREE.Mesh(getNx01HullGeometry(), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    _rayMesh.updateMatrixWorld(true);
  }
  if (!_raycaster) _raycaster = new THREE.Raycaster();
  return { mesh: _rayMesh, raycaster: _raycaster };
}

function nearestHullPoint(geo, point) {
  const pos = geo.attributes.position;
  const index = geo.index;
  const triCount = index ? index.count / 3 : pos.count / 3;
  const tri = new THREE.Triangle();
  const closest = new THREE.Vector3();
  let bestDistSq = Infinity;
  const best = point.clone();
  for (let t = 0; t < triCount; t++) {
    const a = index ? index.getX(t * 3) : t * 3;
    const b = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const c = index ? index.getX(t * 3 + 2) : t * 3 + 2;
    tri.a.fromBufferAttribute(pos, a);
    tri.b.fromBufferAttribute(pos, b);
    tri.c.fromBufferAttribute(pos, c);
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
 * Raycasts from outside the hull (`300 m` offset) inward through `(x, y, z)` along `-dir` (three frame).
 * Falls back to a reverse ray, then to the nearest hull triangle. Supports `(x, y, z, dir)` and `(origin, dir)`.
 * @returns {THREE.Vector3} Surface point in ship-local three coordinates.
 */
export function sampleNx01Surface(xOrOrigin, yOrDir, zThree, dirThree) {
  let ox; let oy; let oz; let dir;
  if (typeof xOrOrigin === 'number') {
    ox = xOrOrigin; oy = yOrDir ?? 0; oz = zThree ?? 0; dir = dirThree;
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
  const dx = dxRaw / dLen; const dy = dyRaw / dLen; const dz = dzRaw / dLen;

  const key = `${ox.toFixed(2)}:${oy.toFixed(2)}:${oz.toFixed(2)}:${dx.toFixed(3)}:${dy.toFixed(3)}:${dz.toFixed(3)}`;
  if (_sampleCache.has(key)) return _sampleCache.get(key).clone();

  const { mesh, raycaster } = getRaycastContext();
  _rayOrigin.set(ox + dx * RAY_OFFSET, oy + dy * RAY_OFFSET, oz + dz * RAY_OFFSET);
  _rayDir.set(-dx, -dy, -dz);
  raycaster.set(_rayOrigin, _rayDir);
  let hits = raycaster.intersectObject(mesh, false);
  if (hits.length === 0) {
    _rayOrigin.set(ox - dx * RAY_OFFSET, oy - dy * RAY_OFFSET, oz - dz * RAY_OFFSET);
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

// ---------------------------------------------------------------------------
// Bow torpedo tube ports
// ---------------------------------------------------------------------------

let _tubeGeos = null;
function getTubeGeometries() {
  if (_tubeGeos) return _tubeGeos;
  const bezel = new THREE.RingGeometry(0.55, 1.15, 12);
  bezel.rotateY(Math.PI / 2); // faces +X
  const aperture = new THREE.CircleGeometry(0.55, 12);
  aperture.rotateY(Math.PI / 2);
  _tubeGeos = { bezel, aperture };
  return _tubeGeos;
}

/**
 * Builds the two bow torpedo tube ports at `NX01_TORPEDO_TUBES.tubes`. The bezel and glowing aperture
 * sit on the hull nose surface in front of each tube; all solid geometry stays aft of the launch axis.
 */
export function buildNx01TorpedoTubes(housingMat, portMat) {
  const g = getTubeGeometries();
  const group = new THREE.Group();
  group.name = 'nx01TorpedoTubes';
  group.userData.tubes = NX01_TORPEDO_TUBES.tubes.map((t) => ({ ...t }));
  for (const tube of NX01_TORPEDO_TUBES.tubes) {
    const portGroup = new THREE.Group();
    portGroup.name = `nx01Torp_${tube.id}`;
    portGroup.position.set(tube.x, -tube.y, tube.z);
    const surf = sampleNx01Surface([tube.x, -tube.y, tube.z], [1, 0, 0]);
    const fwd = Math.max(0.1, surf.x - tube.x);
    const bezel = new THREE.Mesh(g.bezel, housingMat);
    bezel.name = `nx01TorpBezel_${tube.id}`;
    bezel.position.set(fwd + 0.04, 0, 0);
    portGroup.add(bezel);
    const aperture = new THREE.Mesh(g.aperture, portMat);
    aperture.name = `nx01TorpAperture_${tube.id}`;
    aperture.position.set(fwd + 0.06, 0, 0);
    portGroup.add(aperture);
    group.add(portGroup);
  }
  return group;
}
