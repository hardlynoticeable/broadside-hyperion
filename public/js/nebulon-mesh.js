/**
 * BROADSIDE HYPERION — EF76 Nebulon-B Escort Frigate 3D Mesh Builder
 *
 * Decodes the generated `NEBULON_MODEL` (public/js/nebulon-model-data.js) into
 * three.js geometry and builds the pieces the renderer assembles for the `nebulon_b` hull:
 *   - vertex-coloured Nebulon-B hull
 *   - 4 articulated twin-barrel laser turrets
 *   - 4 articulated Flak PD turrets
 *   - fixed bow/chin railgun assembly
 *   - twin bow torpedo launcher ports
 *
 * Everything is in the ship-local three.js frame (+X bow, +Y PORT, +Z dorsal, metres)
 * and is headless safe (no DOM, no WebGL). Shared geometries are cached at module level;
 * never dispose cached geometries.
 */

import * as THREE from 'three';
import { NEBULON_MODEL } from './nebulon-model-data.js';
import {
  NEBULON_SCALE,
  NEBULON_TURRETS,
  NEBULON_TURRET_TRUNNION,
  NEBULON_TURRET_BARRELS,
  NEBULON_FIXED_RAILGUN,
  NEBULON_TORPEDO_TUBES,
  NEBULON_PDC_MOUNTS,
} from './nebulon-spec.js';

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
    for (const [r, g, b] of NEBULON_MODEL.palette) {
      c.setRGB(r, g, b, THREE.SRGBColorSpace);
      _paletteLinear.push([c.r, c.g, c.b]);
    }
  }
  return _paletteLinear;
}

/**
 * Decodes one encoded mesh (`hull` or `turretTemplate.house`) into a BufferGeometry
 * with `position`, linear `color`, and triangle index.
 */
export function decodeNebulonMesh(mesh) {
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
/** Shared decoded Nebulon-B hull geometry (vertex-coloured). */
export function getNebulonHullGeometry() {
  if (!_hullGeo) _hullGeo = decodeNebulonMesh(NEBULON_MODEL.hull);
  return _hullGeo;
}

let _turretHouseGeo = null;
/** Shared decoded turret house geometry (turret-local frame, origin at base minZ). */
export function getNebulonTurretHouseGeometry() {
  if (!_turretHouseGeo) _turretHouseGeo = decodeNebulonMesh(NEBULON_MODEL.turretTemplate.house);
  return _turretHouseGeo;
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

let _turretBarrelGeo = null;
let _turretMuzzleGeo = null;

/**
 * Merged twin laser turret barrels with sleeve collars along +X at y = ±0.24
 * in turret-elevation space (origin at trunnion).
 */
export function getNebulonTurretBarrelGeometry() {
  if (!_turretBarrelGeo) {
    const b = NEBULON_MODEL.turretTemplate?.barrels || NEBULON_TURRET_BARRELS.nebulon;
    const len = b.length ?? NEBULON_TURRET_BARRELS.nebulon.length;
    const offsets = b.offsets ?? NEBULON_TURRET_BARRELS.nebulon.offsets;
    const rBase = b.radius ?? 0.14 * NEBULON_SCALE;
    const rTube = rBase * 0.62;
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
    _turretBarrelGeo = mergeSimple(parts);
    for (const g of parts) g.dispose();
  }
  return _turretBarrelGeo;
}

/**
 * Merged glowing muzzle tips at `x = barrelLength` for the twin laser barrels.
 */
export function getNebulonTurretMuzzleGeometry() {
  if (!_turretMuzzleGeo) {
    const b = NEBULON_MODEL.turretTemplate?.barrels || NEBULON_TURRET_BARRELS.nebulon;
    const len = b.length ?? NEBULON_TURRET_BARRELS.nebulon.length;
    const offsets = b.offsets ?? NEBULON_TURRET_BARRELS.nebulon.offsets;
    const rTip = (b.radius ?? 0.14 * NEBULON_SCALE) * 0.62;
    const tipLen = 0.16 * NEBULON_SCALE;
    const parts = [];
    for (const off of offsets) {
      const cap = new THREE.CylinderGeometry(rTip * 0.95, rTip * 1.1, tipLen, 8);
      cap.rotateZ(-Math.PI / 2);
      cap.translate(len - tipLen * 0.5, off, 0);
      parts.push(cap);
    }
    _turretMuzzleGeo = mergeSimple(parts);
    for (const g of parts) g.dispose();
  }
  return _turretMuzzleGeo;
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

  // Physics right-handed v = n x u
  const vx = ny * uz - nz * uy;
  const vy = nz * ux - nx * uz;
  const vz = nx * uy - ny * ux;

  // Reflect Y (physics -> Three.js) and negate v so basis is right-handed
  const xAxis = new THREE.Vector3(ux, -uy, uz);
  const yAxis = new THREE.Vector3(-vx, vy, -vz);
  const zAxis = new THREE.Vector3(nx, -ny, nz);

  const m = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
  return new THREE.Quaternion().setFromRotationMatrix(m);
}

// ---------------------------------------------------------------------------
// 4 Articulated Twin-Barrel Laser Turrets
// ---------------------------------------------------------------------------

/**
 * Builds the 4 Nebulon-B laser turrets matching `NEBULON_TURRETS`.
 * Returns `{ [id]: { group, mountGroup, yawGroup, elevGroup, def, mount } }`.
 */
export function buildNebulonTurrets(houseMat, barrelMat, muzzleMat = null) {
  const houseGeo = getNebulonTurretHouseGeometry();
  const barrelGeo = getNebulonTurretBarrelGeometry();
  const muzzleGeo = muzzleMat ? getNebulonTurretMuzzleGeometry() : null;
  const trunnion = NEBULON_TURRET_TRUNNION.nebulon;
  const turrets = {};

  for (const def of NEBULON_TURRETS) {
    const mountGroup = new THREE.Group();
    mountGroup.name = `nebulonTurretMount_${def.id}`;
    mountGroup.position.set(def.x, -def.y, def.z);
    mountGroup.quaternion.copy(buildMountQuaternion(def));

    const yawGroup = new THREE.Group();
    yawGroup.name = `nebulonTurret_${def.id}`;
    yawGroup.rotation.order = 'ZYX';
    yawGroup.rotation.z = -(def.restYaw ?? 0);

    const house = new THREE.Mesh(houseGeo, houseMat);
    house.name = `nebulonHouse_${def.id}`;
    yawGroup.add(house);

    const elevGroup = new THREE.Group();
    elevGroup.name = `nebulonElev_${def.id}`;
    elevGroup.rotation.order = 'ZYX';
    elevGroup.position.set(trunnion[0], trunnion[1], trunnion[2]);
    elevGroup.rotation.y = -(def.restElev ?? 0);

    const barrels = new THREE.Mesh(barrelGeo, barrelMat);
    barrels.name = `nebulonBarrels_${def.id}`;
    elevGroup.add(barrels);

    if (muzzleMat && muzzleGeo) {
      const muzzles = new THREE.Mesh(muzzleGeo, muzzleMat);
      muzzles.name = `nebulonMuzzles_${def.id}`;
      elevGroup.add(muzzles);
    }

    yawGroup.add(elevGroup);
    mountGroup.add(yawGroup);

    turrets[def.id] = {
      group: mountGroup,
      mountGroup,
      yawGroup,
      elevGroup,
      def,
      mount: def,
    };
  }
  return turrets;
}

/**
 * Applies `ship.weapons.turrets` poses (`yaw`, `elev` in mount-local physics frame)
 * to the Nebulon-B turret groups.
 */
export function applyNebulonTurretPoses(turrets, poses) {
  if (!turrets || !Array.isArray(poses)) return;
  for (const p of poses) {
    const t = p && turrets[p.id];
    if (!t) continue;
    if (Number.isFinite(p.yaw)) t.yawGroup.rotation.z = -p.yaw;
    if (Number.isFinite(p.elev)) t.elevGroup.rotation.y = -p.elev;
  }
}

/**
 * Computes a Nebulon-B laser turret muzzle center in ship-local Three.js space.
 */
export function getNebulonTurretMuzzleLocal(turret, target = new THREE.Vector3()) {
  const len = NEBULON_TURRET_BARRELS.nebulon.length;
  turret.mountGroup.updateMatrix();
  turret.yawGroup.updateMatrix();
  turret.elevGroup.updateMatrix();
  target.set(len, 0, 0);
  target.applyMatrix4(turret.elevGroup.matrix);
  target.applyMatrix4(turret.yawGroup.matrix);
  target.applyMatrix4(turret.mountGroup.matrix);
  return target;
}

// ---------------------------------------------------------------------------
// 4 Articulated Flak PD Turrets
// ---------------------------------------------------------------------------

let _pdcGeos = null;
function getNebulonPdcGeometries() {
  if (_pdcGeos) return _pdcGeos;
  const S = NEBULON_SCALE;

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
 * Builds the 4 articulated Flak Point Defense turrets matching `NEBULON_PDC_MOUNTS`.
 * Matches the `{ id, mount, group, baseGroup, azimuthGroup, elevGroup, barrelTipLocal }`
 * contract of `buildRocinantePdcs`.
 */
export function buildNebulonPdcs(turretMat, barrelMat, muzzleMat) {
  const geos = getNebulonPdcGeometries();
  const S = NEBULON_SCALE;
  const list = [];

  for (const mount of NEBULON_PDC_MOUNTS) {
    const group = new THREE.Group();
    group.name = `pdc_${mount.id}`;
    group.position.set(mount.x, -mount.y, mount.z);
    group.quaternion.copy(buildMountQuaternion(mount));

    const baseGroup = new THREE.Group();
    baseGroup.name = `pdcBase_${mount.id}`;
    baseGroup.add(new THREE.Mesh(geos.baseGeo, turretMat));
    group.add(baseGroup);

    const azimuthGroup = new THREE.Group();
    azimuthGroup.name = `pdcAzimuth_${mount.id}`;
    azimuthGroup.rotation.order = 'ZYX';
    azimuthGroup.add(new THREE.Mesh(geos.housingGeo, turretMat));
    group.add(azimuthGroup);

    const elevGroup = new THREE.Group();
    elevGroup.name = `pdcElev_${mount.id}`;
    elevGroup.rotation.order = 'ZYX';
    elevGroup.position.set(0.26 * S, 0, 0.44 * S);
    elevGroup.add(new THREE.Mesh(geos.barrelGeo, barrelMat));
    elevGroup.add(new THREE.Mesh(geos.muzzleGeo, muzzleMat));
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
// Fixed Chin Railgun & Bow Torpedo Tubes
// ---------------------------------------------------------------------------

let _railgunGeos = null;
function getRailgunGeometries() {
  if (_railgunGeos) return _railgunGeos;
  const S = NEBULON_SCALE;
  _railgunGeos = {
    trunnion: new THREE.BoxGeometry(2.2 * S, 1.4 * S, 1.05 * S),
    rail: new THREE.BoxGeometry(5.8 * S, 0.34 * S, 0.38 * S),
    coil: new THREE.BoxGeometry(0.38 * S, 1.25 * S, 0.92 * S),
    brake: new THREE.BoxGeometry(0.75 * S, 0.24 * S, 0.68 * S),
    breech: new THREE.BoxGeometry(1.6 * S, 0.96 * S, 0.82 * S),
  };
  return _railgunGeos;
}

/**
 * Builds the fixed chin railgun at `NEBULON_FIXED_RAILGUN`.
 */
export function buildNebulonRailgun(railMat, coilMat, breechMat) {
  const g = getRailgunGeometries();
  const S = NEBULON_SCALE;
  const railgunGroup = new THREE.Group();
  railgunGroup.name = 'railgunGroup';
  railgunGroup.position.set(
    NEBULON_FIXED_RAILGUN.x,
    -NEBULON_FIXED_RAILGUN.y,
    NEBULON_FIXED_RAILGUN.z
  );

  const trunnion = new THREE.Mesh(g.trunnion, railMat);
  trunnion.position.set(-1.6 * S, 0, 0);
  railgunGroup.add(trunnion);

  const railPort = new THREE.Mesh(g.rail, railMat);
  railPort.position.set(-0.2 * S, 0.42 * S, 0);
  const railStbd = new THREE.Mesh(g.rail, railMat);
  railStbd.position.set(-0.2 * S, -0.42 * S, 0);
  railgunGroup.add(railPort);
  railgunGroup.add(railStbd);

  const coil1 = new THREE.Mesh(g.coil, coilMat);
  coil1.position.set(0.6 * S, 0, 0);
  const coil2 = new THREE.Mesh(g.coil, coilMat);
  coil2.position.set(1.85 * S, 0, 0);
  railgunGroup.add(coil1);
  railgunGroup.add(coil2);

  const brakePort = new THREE.Mesh(g.brake, railMat);
  brakePort.position.set(2.75 * S, 0.45 * S, 0);
  const brakeStbd = new THREE.Mesh(g.brake, railMat);
  brakeStbd.position.set(2.75 * S, -0.45 * S, 0);
  railgunGroup.add(brakePort);
  railgunGroup.add(brakeStbd);

  const breech = new THREE.Mesh(g.breech, breechMat);
  breech.position.set(-2.6 * S, 0, 0);
  railgunGroup.add(breech);

  // Exact muzzle tip in railgunGroup-local space (matches NEBULON_FIXED_RAILGUN.muzzleX - NEBULON_FIXED_RAILGUN.x)
  railgunGroup.barrelTipLocal = new THREE.Vector3(3.125 * S, 0, 0);

  return railgunGroup;
}

let _torpTubeGeos = null;
function getTorpedoTubeGeometries() {
  if (_torpTubeGeos) return _torpTubeGeos;
  const S = NEBULON_SCALE;
  const shroud = new THREE.BoxGeometry(2.2 * S, 0.85 * S, 0.72 * S);
  const aperture = new THREE.CylinderGeometry(0.24 * S, 0.24 * S, 0.22 * S, 8);
  aperture.rotateZ(-Math.PI / 2);
  _torpTubeGeos = { shroud, aperture };
  return _torpTubeGeos;
}

/**
 * Builds the twin bow torpedo launcher ports at `NEBULON_TORPEDO_TUBES.tubes`.
 * Housing and aperture geometry extend aft (`x <= tube.x`, i.e. `x <= 150.5`) so
 * the `±45°` forward torpedo cones clear past the prow without self-intersection.
 */
export function buildNebulonTorpedoTubes(tubeMat, glowMat) {
  const g = getTorpedoTubeGeometries();
  const S = NEBULON_SCALE;
  const group = new THREE.Group();
  group.name = 'nebulonTorpedoTubes';

  for (const tube of NEBULON_TORPEDO_TUBES.tubes) {
    const portGroup = new THREE.Group();
    portGroup.name = `nebulonTorp_${tube.id}`;
    portGroup.position.set(tube.x, -tube.y, tube.z);

    const shroud = new THREE.Mesh(g.shroud, tubeMat);
    shroud.name = `nebulonTorpShroud_${tube.id}`;
    shroud.position.set(-1.12 * S, 0, 0);
    portGroup.add(shroud);

    const aperture = new THREE.Mesh(g.aperture, glowMat);
    aperture.name = `nebulonTorpAperture_${tube.id}`;
    aperture.position.set(-0.115 * S, 0, 0);
    portGroup.add(aperture);

    group.add(portGroup);
  }
  return group;
}

// ---------------------------------------------------------------------------
// Hull Surface Raycast Sampler & Mount Point Inspection
// ---------------------------------------------------------------------------

let _nebulonRaycastMesh = null;
let _nebulonRaycaster = null;
const _rayOrigin = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _sampleCache = new Map();

function getNebulonRaycastContext() {
  if (!_nebulonRaycastMesh) {
    _nebulonRaycastMesh = new THREE.Mesh(
      getNebulonHullGeometry(),
      new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })
    );
    _nebulonRaycastMesh.updateMatrixWorld(true);
  }
  if (!_nebulonRaycaster) {
    _nebulonRaycaster = new THREE.Raycaster();
  }
  return { mesh: _nebulonRaycastMesh, raycaster: _nebulonRaycaster };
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
 * Raycasts from outside the hull inward toward `origin` along `-dir` against
 * `getNebulonHullGeometry()`. Falls back to reverse ray / nearest hull triangle.
 *
 * @param {number[]|{x:number,y:number,z:number}} origin - Anchor in Three.js ship-local coords
 * @param {number[]|{x:number,y:number,z:number}} dir - Outward direction vector
 * @returns {THREE.Vector3} Surface point in Three.js ship-local coordinates
 */
export function sampleNebulonSurface(origin, dir) {
  const ox = Array.isArray(origin) ? (origin[0] ?? 0) : (origin?.x ?? 0);
  const oy = Array.isArray(origin) ? (origin[1] ?? 0) : (origin?.y ?? 0);
  const oz = Array.isArray(origin) ? (origin[2] ?? 0) : (origin?.z ?? 0);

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

  const { mesh, raycaster } = getNebulonRaycastContext();
  _rayOrigin.set(ox + dx * 200, oy + dy * 200, oz + dz * 200);
  _rayDir.set(-dx, -dy, -dz);
  raycaster.set(_rayOrigin, _rayDir);
  let hits = raycaster.intersectObject(mesh, false);

  if (hits.length === 0) {
    _rayOrigin.set(ox - dx * 200, oy - dy * 200, oz - dz * 200);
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

/**
 * Returns ship-local Three.js mount coordinates & surface check distances for all
 * Nebulon-B hardpoints and engine nozzles.
 */
export function getNebulonMountPoints() {
  const hullGeo = getNebulonHullGeometry();
  const inspect = (m, dir) => {
    const p = new THREE.Vector3(m.x, -m.y, m.z);
    const surf = sampleNebulonSurface(p, [dir[0], -dir[1], dir[2]]);
    const nearest = nearestHullPoint(hullGeo, p);
    return {
      id: m.id,
      pos: [p.x, p.y, p.z],
      surface: [surf.x, surf.y, surf.z],
      surfaceDist: +p.distanceTo(surf).toFixed(3),
      nearestDist: +p.distanceTo(nearest).toFixed(3),
    };
  };

  return {
    turrets: NEBULON_TURRETS.map((t) => inspect(t, t.normal)),
    pdcs: NEBULON_PDC_MOUNTS.map((p) => inspect(p, p.normal)),
    railgun: inspect(NEBULON_FIXED_RAILGUN, [0, 0, -1]),
    torpedoTubes: NEBULON_TORPEDO_TUBES.tubes.map((t) => inspect(t, [1, 0, 0])),
    engineNozzles: (NEBULON_MODEL.engineNozzles || []).map((n) => ({
      pos: n.pos.slice(),
      radius: n.radius,
    })),
  };
}
