/**
 * BROADSIDE HYPERION — Low-Poly Rocinante (Corvette) 3D Mesh Builder
 *
 * Silhouette-faithful MCRN Rocinante geometry built in the Three.js ship-local frame
 * (+X bow, +Y PORT, +Z dorsal, metres) with `aRegion` vertex attributes for the
 * zero-texture MeshStandardMaterial + onBeforeCompile shader (`public/js/rocinante-shader.js`).
 *
 * Headless safe (no DOM, no WebGL). Shared geometries are cached at module level;
 * never dispose cached geometries.
 */

import * as THREE from 'three';
import {
  ROCINANTE_SCALE,
  ROCINANTE_FIXED_RAILGUN,
  ROCINANTE_TORPEDO_TUBES,
  ROCINANTE_PDC_MOUNTS,
} from './rocinante-spec.js';

// ---------------------------------------------------------------------------
// Geometry Assembly Helpers
// ---------------------------------------------------------------------------

/**
 * Merges `{ geo, region }` parts into one indexed BufferGeometry with
 * `position`, `normal`, `uv`, and `aRegion` attributes.
 */
function mergeRocinanteParts(parts) {
  let vTotal = 0;
  let iTotal = 0;
  for (const p of parts) {
    const g = p.geo;
    vTotal += g.attributes.position.count;
    iTotal += g.index ? g.index.count : g.attributes.position.count;
  }

  const pos = new Float32Array(vTotal * 3);
  const nor = new Float32Array(vTotal * 3);
  const uv = new Float32Array(vTotal * 2);
  const reg = new Float32Array(vTotal);
  const idx = vTotal > 65535 ? new Uint32Array(iTotal) : new Uint16Array(iTotal);

  let vo = 0;
  let io = 0;
  for (const p of parts) {
    const g = p.geo;
    const count = g.attributes.position.count;
    pos.set(g.attributes.position.array, vo * 3);
    if (g.attributes.normal) {
      nor.set(g.attributes.normal.array, vo * 3);
    }
    if (g.attributes.uv) {
      uv.set(g.attributes.uv.array, vo * 2);
    }
    if (g.attributes.aRegion) {
      reg.set(g.attributes.aRegion.array, vo);
    } else {
      reg.fill(p.region ?? 0.0, vo, vo + count);
    }

    if (g.index) {
      const src = g.index.array;
      for (let i = 0; i < src.length; i++) idx[io++] = src[i] + vo;
    } else {
      for (let i = 0; i < count; i++) idx[io++] = vo + i;
    }
    vo += count;
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setAttribute('aRegion', new THREE.BufferAttribute(reg, 1));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/**
 * Generates an 8-point chamfered octagon cross-section in (Y, Z) ordered CCW
 * from +Y -> +Z -> -Y -> -Z.
 */
function octagonRingPoints(hw, zTop, zBot, chamfer = 0.28) {
  const yc = hw * (1 - chamfer);
  const h = (zTop - zBot) * 0.5;
  const zc = (zTop + zBot) * 0.5;
  const dz = h * (1 - chamfer);
  return [
    [hw, zc + dz * 0.52],   // 0: port upper flank
    [yc, zTop],             // 1: port dorsal shoulder
    [-yc, zTop],            // 2: stbd dorsal shoulder
    [-hw, zc + dz * 0.52],  // 3: stbd upper flank
    [-hw, zc - dz * 0.52],  // 4: stbd lower flank
    [-yc, zBot],            // 5: stbd ventral shoulder
    [yc, zBot],             // 6: port ventral shoulder
    [hw, zc - dz * 0.52],   // 7: port lower flank
  ];
}

/**
 * Builds a flat-faceted chamfered octagonal loft with crisp per-face normals,
 * outward caps at stern/bow, and per-segment `aRegion`.
 */
function buildOctagonLoft(stations) {
  const positions = [];
  const uvs = [];
  const regions = [];
  const indices = [];

  const pushQuad = (a, b, c, d, region) => {
    const base = positions.length / 3;
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2]);
    uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
    regions.push(region, region, region, region);
    // Outward winding for a=(x0,p0), b=(x1,p0), c=(x1,p1), d=(x0,p1)
    indices.push(base, base + 3, base + 2, base, base + 2, base + 1);
  };

  const rings = stations.map((s) => ({
    ...s,
    pts: octagonRingPoints(s.hw, s.zTop, s.zBot, s.chamfer ?? 0.28),
  }));

  for (let s = 0; s < rings.length - 1; s++) {
    const r0 = rings[s];
    const r1 = rings[s + 1];
    const segRegion = r0.region ?? 0.0;
    for (let k = 0; k < 8; k++) {
      const kNext = (k + 1) % 8;
      const p0a = r0.pts[k];
      const p0b = r0.pts[kNext];
      const p1a = r1.pts[k];
      const p1b = r1.pts[kNext];
      pushQuad(
        [r0.x, p0a[0], p0a[1]],
        [r1.x, p1a[0], p1a[1]],
        [r1.x, p1b[0], p1b[1]],
        [r0.x, p0b[0], p0b[1]],
        segRegion
      );
    }
  }

  // Stern cap (-X outward)
  const first = rings[0];
  const fz = (first.zTop + first.zBot) * 0.5;
  const fReg = first.region ?? 0.0;
  for (let k = 0; k < 8; k++) {
    const kNext = (k + 1) % 8;
    const p0 = first.pts[k];
    const p1 = first.pts[kNext];
    const base = positions.length / 3;
    positions.push(first.x, 0, fz, first.x, p1[0], p1[1], first.x, p0[0], p0[1]);
    uvs.push(0.5, 0.5, 1, 0, 0, 1);
    regions.push(fReg, fReg, fReg);
    indices.push(base, base + 1, base + 2);
  }

  // Bow cap (+X outward)
  const last = rings[rings.length - 1];
  const lz = (last.zTop + last.zBot) * 0.5;
  const lReg = last.region ?? 0.0;
  for (let k = 0; k < 8; k++) {
    const kNext = (k + 1) % 8;
    const p0 = last.pts[k];
    const p1 = last.pts[kNext];
    const base = positions.length / 3;
    positions.push(last.x, 0, lz, last.x, p0[0], p0[1], last.x, p1[0], p1[1]);
    uvs.push(0.5, 0.5, 0, 1, 1, 0);
    regions.push(lReg, lReg, lReg);
    indices.push(base, base + 1, base + 2);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aRegion', new THREE.Float32BufferAttribute(regions, 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds an oriented prism/cylinder spanning from `p0` to `p1`.
 */
function buildSegmentPrism(p0, p1, r0, r1, sides, region) {
  const a = new THREE.Vector3(p0[0], p0[1], p0[2]);
  const b = new THREE.Vector3(p1[0], p1[1], p1[2]);
  const delta = new THREE.Vector3().subVectors(b, a);
  const len = delta.length();
  const geo = new THREE.CylinderGeometry(r1, r0, len, sides);
  const dir = delta.normalize();
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
  const m = new THREE.Matrix4().compose(mid, q, new THREE.Vector3(1, 1, 1));
  geo.applyMatrix4(m);
  return { geo, region };
}

/**
 * Builds an axis-aligned box part centered at `(cx, cy, cz)`.
 */
function buildBoxPart(sx, sy, sz, cx, cy, cz, region, rotX = 0, rotY = 0, rotZ = 0) {
  const geo = new THREE.BoxGeometry(sx, sy, sz);
  if (rotX) geo.rotateX(rotX);
  if (rotY) geo.rotateY(rotY);
  if (rotZ) geo.rotateZ(rotZ);
  geo.translate(cx, cy, cz);
  return { geo, region };
}

// ---------------------------------------------------------------------------
// Cached Rocinante Hull Geometry
// ---------------------------------------------------------------------------

let _rociHullGeo = null;

/**
 * Returns the cached, merged Rocinante BufferGeometry (`~550-750` tris) with
 * `position`, `normal`, `uv`, `aRegion`. Never dispose the returned geometry.
 */
export function getRocinanteHullGeometry() {
  if (_rociHullGeo) return _rociHullGeo;

  const parts = [];

  // 1. Main Fuselage: stepped chamfered octagonal hull (-15.7 .. +17.9)
  const fuselage = buildOctagonLoft([
    { x: -15.7, hw: 3.75, zBot: -3.40, zTop: 3.40, region: 4.0 },
    { x: -14.75, hw: 4.05, zBot: -3.75, zTop: 3.75, region: 0.0 },
    { x: -13.0, hw: 4.50, zBot: -4.15, zTop: 4.15, region: 0.0 },
    { x: -10.0, hw: 5.15, zBot: -4.75, zTop: 4.75, region: 0.0 },
    { x: -4.2, hw: 5.15, zBot: -4.75, zTop: 4.75, region: 1.0 },
    { x: -2.4, hw: 5.15, zBot: -4.75, zTop: 4.75, region: 0.0 },
    { x: 4.0, hw: 5.15, zBot: -4.75, zTop: 4.75, region: 0.0 },
    { x: 4.35, hw: 3.85, zBot: -3.25, zTop: 3.05, region: 0.0 },
    { x: 9.4, hw: 3.85, zBot: -3.25, zTop: 3.05, region: 1.0 },
    { x: 10.9, hw: 3.60, zBot: -3.20, zTop: 2.85, region: 0.0 },
    { x: 12.0, hw: 3.40, zBot: -3.15, zTop: 2.65, region: 0.0 },
    { x: 15.5, hw: 2.55, zBot: -3.30, zTop: 1.65, region: 0.0 },
    { x: 15.85, hw: 2.10, zBot: -2.15, zTop: -0.75, region: 0.0 },
    { x: 17.9, hw: 1.65, zBot: -2.15, zTop: -0.75, region: 0.0 },
  ]);
  parts.push({ geo: fuselage, region: 0.0 });

  // 2. Four Diagonal Aft Thruster Pods + Struts (x = -13.9 .. -8.4 at y=±4.38, z=±4.38)
  for (const sy of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const py = sy * 4.38;
      const pz = sz * 4.38;
      // Main armored pod body
      parts.push(buildSegmentPrism([-13.2, py, pz], [-8.4, py, pz], 1.38, 1.18, 6, 2.0));
      // Aft heat-shielding thruster collar
      parts.push(buildSegmentPrism([-13.9, py, pz], [-13.2, py, pz], 1.12, 1.38, 6, 4.0));
      // Diagonal structural strut linking pod into fuselage
      parts.push(buildSegmentPrism([-11.2, sy * 2.4, sz * 2.4], [-11.2, py, pz], 0.85, 0.72, 4, 2.0));
    }
  }

  // 3. Four Radial Drive Fins + Stern Collar (x = -17.1 .. -14.75, radial span ±3.76)
  parts.push(buildSegmentPrism([-15.8, 0, 0], [-14.75, 0, 0], 3.05, 3.35, 8, 4.0));
  for (const s of [-1, 1]) {
    // Port / Starboard radial fins
    parts.push(buildBoxPart(2.35, 1.70, 0.44, -15.92, s * 2.91, 0, 4.0));
    // Dorsal / Ventral radial fins
    parts.push(buildBoxPart(2.35, 0.44, 1.70, -15.92, 0, s * 2.91, 4.0));
  }

  // 4. Ventral Keel / Cargo / Railgun Bay (x = -7.3 .. +1.4, y = ±3.8, z = -8.2 .. -4.0)
  const keelBay = buildOctagonLoft([
    { x: -7.3, hw: 2.35, zBot: -6.4, zTop: -4.0, chamfer: 0.26, region: 2.0 },
    { x: -5.4, hw: 3.80, zBot: -8.2, zTop: -4.0, chamfer: 0.28, region: 2.0 },
    { x: -0.2, hw: 3.80, zBot: -8.2, zTop: -4.0, chamfer: 0.28, region: 2.0 },
    { x: 1.4, hw: 2.45, zBot: -6.2, zTop: -3.7, chamfer: 0.26, region: 2.0 },
  ]);
  parts.push({ geo: keelBay, region: 2.0 });

  // 5. Dorsal Bridge / Sensor Spine (x = +3.9 .. +7.2, y = ±1.75, z = +2.0 .. +3.0/4.1)
  parts.push(buildBoxPart(3.3, 3.5, 2.1, 5.55, 0, 3.15, 2.0));
  // Glowing forward sensor visor strip (aRegion = 3.0)
  parts.push(buildBoxPart(0.32, 2.55, 0.56, 7.22, 0, 3.52, 3.0));

  // 6. PDC Mount Fairings (streamlined blisters at (-8.4, 0, ±3.8) and (+1.3, ±4.9, 0) + fwd cheek pads)
  parts.push(buildBoxPart(2.8, 2.1, 1.4, -8.4, 0, 3.85, 2.0));
  parts.push(buildBoxPart(2.8, 2.1, 1.4, -8.4, 0, -3.95, 2.0));
  parts.push(buildBoxPart(2.8, 1.4, 2.1, 1.3, 4.9, 0, 2.0));
  parts.push(buildBoxPart(2.8, 1.4, 2.1, 1.3, -4.9, 0, 2.0));
  parts.push(buildBoxPart(2.1, 0.9, 1.6, 11.5, 3.05, 0.1, 2.0, 0, 0, -0.24));
  parts.push(buildBoxPart(2.1, 0.9, 1.6, 11.5, -3.05, 0.1, 2.0, 0, 0, 0.24));

  // 7. Bow Sensor Probes (twin slim masts at x = +17.5 .. +20.0, z = -1.7)
  parts.push(buildBoxPart(2.5, 0.24, 0.24, 18.75, 1.15, -1.7, 2.0));
  parts.push(buildBoxPart(2.5, 0.24, 0.24, 18.75, -1.15, -1.7, 2.0));

  _rociHullGeo = mergeRocinanteParts(parts);
  _rociHullGeo.scale(ROCINANTE_SCALE, ROCINANTE_SCALE, ROCINANTE_SCALE);
  _rociHullGeo.computeBoundingBox();
  _rociHullGeo.computeBoundingSphere();
  for (const p of parts) p.geo.dispose();
  return _rociHullGeo;
}

// ---------------------------------------------------------------------------
// Epstein Drive Bell
// ---------------------------------------------------------------------------

/**
 * Builds the Rocinante single large Epstein drive bell spanning `x = (-20.0 .. -14.75) * ROCINANTE_SCALE`
 * (exit radius `3.45 * ROCINANTE_SCALE` m, `12` radial segments) with inner liner, stiffening collar,
 * and glowing fusion throat ring (`~120` tris).
 */
export function buildRocinanteDriveBell(nozzleMat, plumeMat) {
  const group = new THREE.Group();
  group.name = 'rocinanteDriveBell';
  const S = ROCINANTE_SCALE;

  const bellLen = 5.25 * S; // (-14.75 - (-20.0)) * S
  const bellMidX = -17.375 * S;

  // Outer nozzle bell (exit at -X = -20.0*S with r = 3.45*S, throat at +X = -14.75*S with r = 2.05*S)
  const outerGeo = new THREE.CylinderGeometry(2.05 * S, 3.45 * S, bellLen, 12, 1, true);
  outerGeo.rotateZ(-Math.PI / 2); // +Y cylinder axis -> +X (throat) and -Y -> -X (wide rim)
  const outerMesh = new THREE.Mesh(outerGeo, nozzleMat);
  outerMesh.name = 'epsteinBellOuter';
  outerMesh.position.set(bellMidX, 0, 0);
  group.add(outerMesh);

  // Inner liner with flipped winding so interior glows/shades cleanly when viewed aft
  const innerGeo = new THREE.CylinderGeometry(1.90 * S, 3.25 * S, bellLen * 0.96, 12, 1, true);
  innerGeo.rotateZ(-Math.PI / 2);
  if (innerGeo.index) {
    const idx = innerGeo.index.array;
    for (let i = 0; i < idx.length; i += 3) {
      const t = idx[i + 1];
      idx[i + 1] = idx[i + 2];
      idx[i + 2] = t;
    }
    innerGeo.computeVertexNormals();
  }
  const innerMesh = new THREE.Mesh(innerGeo, nozzleMat);
  innerMesh.name = 'epsteinBellLiner';
  innerMesh.position.set(bellMidX + 0.08 * S, 0, 0);
  group.add(innerMesh);

  // Stiffening throat collar ring
  const collarGeo = new THREE.CylinderGeometry(2.25 * S, 2.38 * S, 0.9 * S, 12, 1, false);
  collarGeo.rotateZ(-Math.PI / 2);
  const collarMesh = new THREE.Mesh(collarGeo, nozzleMat);
  collarMesh.name = 'epsteinCollar';
  collarMesh.position.set(-15.2 * S, 0, 0);
  group.add(collarMesh);

  // Glowing fusion throat ring facing -X
  const throatGeo = new THREE.RingGeometry(0.95 * S, 1.92 * S, 12);
  throatGeo.rotateY(-Math.PI / 2);
  const throatMesh = new THREE.Mesh(throatGeo, plumeMat);
  throatMesh.name = 'epsteinThroat';
  throatMesh.position.set(-15.5 * S, 0, 0);
  group.add(throatMesh);

  return group;
}

// ---------------------------------------------------------------------------
// 6 Articulated PDC Turrets
// ---------------------------------------------------------------------------

let _pdcGeos = null;
function getPdcPartGeometries() {
  if (_pdcGeos) return _pdcGeos;
  const S = ROCINANTE_SCALE;

  // 1. Armored plinth base (6-sided collar)
  const baseGeo = new THREE.CylinderGeometry(0.68 * S, 0.86 * S, 0.28 * S, 6);
  baseGeo.rotateX(Math.PI / 2);
  baseGeo.translate(0, 0, 0.14 * S);

  // 2. Compact armored trapezoidal housing (box)
  const housingGeo = new THREE.BoxGeometry(1.15 * S, 0.86 * S, 0.56 * S);
  housingGeo.translate(-0.08 * S, 0, 0.48 * S);

  // 3. Elevating rotary barrel assembly along +X
  const barrelGeo = new THREE.CylinderGeometry(0.11 * S, 0.14 * S, 1.38 * S, 6, 1, true);
  barrelGeo.rotateZ(-Math.PI / 2);
  barrelGeo.translate(0.75 * S, 0, 0);

  // 4. Muzzle collar at barrel tip
  const muzzleGeo = new THREE.CylinderGeometry(0.16 * S, 0.16 * S, 0.22 * S, 6, 1, true);
  muzzleGeo.rotateZ(-Math.PI / 2);
  muzzleGeo.translate(1.42 * S, 0, 0);

  _pdcGeos = { baseGeo, housingGeo, barrelGeo, muzzleGeo };
  return _pdcGeos;
}

/**
 * Computes the right-handed Three.js basis quaternion matching `computePdcMountAim(mount, bodyDir)`
 * after reflecting physics (+Y starboard) into Three.js (+Y port).
 */
function buildPdcMountQuaternion(mount) {
  const nArr = mount.normal || [0, 0, 1];
  const rArr = mount.restDir || [1, 0, 0];

  let nx = nArr[0] ?? 0;
  let ny = nArr[1] ?? 0;
  let nz = nArr[2] ?? 1;
  const nLen = Math.hypot(nx, ny, nz) || 1;
  nx /= nLen; ny /= nLen; nz /= nLen;

  let rx = rArr[0] ?? 1;
  let ry = rArr[1] ?? 0;
  let rz = rArr[2] ?? 0;
  const rDotN = rx * nx + ry * ny + rz * nz;
  let ux = rx - rDotN * nx;
  let uy = ry - rDotN * ny;
  let uz = rz - rDotN * nz;
  const uLen = Math.hypot(ux, uy, uz) || 1;
  ux /= uLen; uy /= uLen; uz /= uLen;

  // Physics right-handed v = n x u
  const vx = ny * uz - nz * uy;
  const vy = nz * ux - nx * uz;
  const vz = nx * uy - ny * ux;

  // Reflect physics -> Three.js (y -> -y) and negate v so (u_three, -v_three, n_three) is right-handed
  const xAxis = new THREE.Vector3(ux, -uy, uz);
  const yAxis = new THREE.Vector3(-vx, vy, -vz);
  const zAxis = new THREE.Vector3(nx, -ny, nz);

  const m = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
  return new THREE.Quaternion().setFromRotationMatrix(m);
}

/**
 * Builds the 6 articulated Point Defense Cannon turrets matching `ROCINANTE_PDC_MOUNTS`.
 *
 * @returns {Array<{ id: string, mount: object, group: THREE.Group, baseGroup: THREE.Group, azimuthGroup: THREE.Group, elevGroup: THREE.Group, barrelTipLocal: THREE.Vector3 }>}
 */
export function buildRocinantePdcs(turretMat, barrelMat, muzzleMat) {
  const geos = getPdcPartGeometries();
  const list = [];

  for (const mount of ROCINANTE_PDC_MOUNTS) {
    const group = new THREE.Group();
    group.name = `pdc_${mount.id}`;
    group.position.set(mount.x, -mount.y, mount.z);
    group.quaternion.copy(buildPdcMountQuaternion(mount));

    const baseGroup = new THREE.Group();
    baseGroup.name = `pdcBase_${mount.id}`;
    const plinth = new THREE.Mesh(geos.baseGeo, turretMat);
    baseGroup.add(plinth);
    group.add(baseGroup);

    const azimuthGroup = new THREE.Group();
    azimuthGroup.name = `pdcAzimuth_${mount.id}`;
    azimuthGroup.rotation.order = 'ZYX';
    const housing = new THREE.Mesh(geos.housingGeo, turretMat);
    azimuthGroup.add(housing);
    group.add(azimuthGroup);

    const elevGroup = new THREE.Group();
    elevGroup.name = `pdcElev_${mount.id}`;
    elevGroup.rotation.order = 'ZYX';
    elevGroup.position.set(0.32 * ROCINANTE_SCALE, 0, 0.56 * ROCINANTE_SCALE);
    const barrel = new THREE.Mesh(geos.barrelGeo, barrelMat);
    const muzzle = new THREE.Mesh(geos.muzzleGeo, muzzleMat);
    elevGroup.add(barrel);
    elevGroup.add(muzzle);
    azimuthGroup.add(elevGroup);

    list.push({
      id: mount.id,
      mount,
      group,
      baseGroup,
      azimuthGroup,
      elevGroup,
      barrelTipLocal: new THREE.Vector3(1.55 * ROCINANTE_SCALE, 0, 0),
    });
  }

  return list;
}

// ---------------------------------------------------------------------------
// Fixed Bow Railgun
// ---------------------------------------------------------------------------

/**
 * Builds the Rocinante fixed bow railgun group at `ROCINANTE_FIXED_RAILGUN`
 * with twin keel rails, magnetic collars, muzzle brakes,
 * and glowing breech capacitor (`~84` tris, 7 child meshes).
 */
export function buildRocinanteRailgun(railMat, coilMat, breechMat) {
  const S = ROCINANTE_SCALE;
  const railgunGroup = new THREE.Group();
  railgunGroup.name = 'railgunGroup';
  railgunGroup.position.set(
    ROCINANTE_FIXED_RAILGUN.x,
    -ROCINANTE_FIXED_RAILGUN.y,
    ROCINANTE_FIXED_RAILGUN.z
  );

  // Armored trunnion collar anchored into the ventral nose
  const trunnion = new THREE.Mesh(new THREE.BoxGeometry(2.8 * S, 2.0 * S, 1.5 * S), railMat);
  trunnion.position.set(-2.2 * S, 0, 0);
  railgunGroup.add(trunnion);

  // Twin magnetic rails extending forward to x = +3.2*S
  const railGeo = new THREE.BoxGeometry(7.2 * S, 0.42 * S, 0.48 * S);
  const railPort = new THREE.Mesh(railGeo, railMat);
  railPort.position.set(-0.4 * S, 0.52 * S, 0);
  const railStbd = new THREE.Mesh(railGeo, railMat);
  railStbd.position.set(-0.4 * S, -0.52 * S, 0);
  railgunGroup.add(railPort);
  railgunGroup.add(railStbd);

  // Accelerator coil collars
  const coilGeo = new THREE.BoxGeometry(0.45 * S, 1.55 * S, 1.15 * S);
  const coil1 = new THREE.Mesh(coilGeo, coilMat);
  coil1.position.set(0.5 * S, 0, 0);
  const coil2 = new THREE.Mesh(coilGeo, coilMat);
  coil2.position.set(2.0 * S, 0, 0);
  railgunGroup.add(coil1);
  railgunGroup.add(coil2);

  // Muzzle brake prongs
  const brakeGeo = new THREE.BoxGeometry(0.9 * S, 0.28 * S, 0.85 * S);
  const brakePort = new THREE.Mesh(brakeGeo, railMat);
  brakePort.position.set(3.2 * S, 0.56 * S, 0);
  const brakeStbd = new THREE.Mesh(brakeGeo, railMat);
  brakeStbd.position.set(3.2 * S, -0.56 * S, 0);
  railgunGroup.add(brakePort);
  railgunGroup.add(brakeStbd);

  // Glowing breech capacitor
  const breech = new THREE.Mesh(new THREE.BoxGeometry(2.0 * S, 1.25 * S, 1.05 * S), breechMat);
  breech.position.set(-3.4 * S, 0, 0);
  railgunGroup.add(breech);

  // Exact muzzle tip in railgunGroup-local space (matches ROCINANTE_FIXED_RAILGUN.muzzleX - ROCINANTE_FIXED_RAILGUN.x)
  railgunGroup.barrelTipLocal = new THREE.Vector3(3.65 * S, 0, 0);

  return railgunGroup;
}

// ---------------------------------------------------------------------------
// Bow Cheek Torpedo Tube Apertures
// ---------------------------------------------------------------------------

let _rociTorpGeos = null;
function getRocinanteTorpedoTubeGeometries() {
  if (_rociTorpGeos) return _rociTorpGeos;
  const S = ROCINANTE_SCALE;
  const shroud = new THREE.BoxGeometry(2.3 * S, 0.48 * S, 0.44 * S);
  const aperture = new THREE.CylinderGeometry(0.16 * S, 0.16 * S, 0.10 * S, 8);
  aperture.rotateZ(-Math.PI / 2);
  _rociTorpGeos = { shroud, aperture };
  return _rociTorpGeos;
}

/**
 * Builds the Rocinante bow cheek torpedo tube apertures at `ROCINANTE_TORPEDO_TUBES.tubes`.
 * All housing/aperture geometry sits strictly at `x <= tube.x` (`20.2 * ROCINANTE_SCALE`)
 * so forward `±45°` torpedo launch cones clear cleanly.
 */
export function buildRocinanteTorpedoTubes(tubeMat, glowMat) {
  const g = getRocinanteTorpedoTubeGeometries();
  const S = ROCINANTE_SCALE;
  const group = new THREE.Group();
  group.name = 'rocinanteTorpedoTubes';

  for (const tube of ROCINANTE_TORPEDO_TUBES.tubes) {
    const portGroup = new THREE.Group();
    portGroup.name = `rocinanteTorp_${tube.id}`;
    portGroup.position.set(tube.x, -tube.y, tube.z);

    const shroud = new THREE.Mesh(g.shroud, tubeMat);
    shroud.name = `rocinanteTorpShroud_${tube.id}`;
    shroud.position.set(-1.16 * S, 0, 0);
    portGroup.add(shroud);

    const aperture = new THREE.Mesh(g.aperture, glowMat);
    aperture.name = `rocinanteTorpAperture_${tube.id}`;
    aperture.position.set(-0.055 * S, 0, 0);
    portGroup.add(aperture);

    group.add(portGroup);
  }
  return group;
}

// ---------------------------------------------------------------------------
// Hull Surface Raycast Sampler (keeps RCS pods & lights < 0.15m flush on hull)
// ---------------------------------------------------------------------------

let _rociRaycastMesh = null;
let _rociRaycaster = null;
const _rociRayOrigin = new THREE.Vector3();
const _rociRayDir = new THREE.Vector3();
const _rociSampleCache = new Map();

function getRocinanteRaycastContext() {
  if (!_rociRaycastMesh) {
    _rociRaycastMesh = new THREE.Mesh(
      getRocinanteHullGeometry(),
      new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })
    );
    _rociRaycastMesh.updateMatrixWorld(true);
  }
  if (!_rociRaycaster) {
    _rociRaycaster = new THREE.Raycaster();
  }
  return { mesh: _rociRaycastMesh, raycaster: _rociRaycaster };
}

function nearestHullVertexOrTriPoint(geo, point) {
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
 * `getRocinanteHullGeometry()` so nozzles seat `< 0.15m` flush on the Rocinante skin.
 * Falls back to reverse ray / nearest hull triangle projection if a ray misses.
 *
 * @param {number[]|{x:number,y:number,z:number}} origin - Target anchor in Three.js ship-local coords
 * @param {number[]|{x:number,y:number,z:number}} dir - Outward direction vector
 * @returns {THREE.Vector3} Surface point in Three.js ship-local coordinates
 */
export function sampleRocinanteSurface(origin, dir) {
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
  if (_rociSampleCache.has(key)) {
    return _rociSampleCache.get(key).clone();
  }

  const { mesh, raycaster } = getRocinanteRaycastContext();
  _rociRayOrigin.set(ox + dx * 60, oy + dy * 60, oz + dz * 60);
  _rociRayDir.set(-dx, -dy, -dz);
  raycaster.set(_rociRayOrigin, _rociRayDir);
  let hits = raycaster.intersectObject(mesh, false);

  if (hits.length === 0) {
    _rociRayOrigin.set(ox - dx * 60, oy - dy * 60, oz - dz * 60);
    _rociRayDir.set(dx, dy, dz);
    raycaster.set(_rociRayOrigin, _rociRayDir);
    hits = raycaster.intersectObject(mesh, false);
  }

  const result = hits.length > 0
    ? hits[0].point.clone()
    : nearestHullVertexOrTriPoint(mesh.geometry, new THREE.Vector3(ox, oy, oz));

  _rociSampleCache.set(key, result.clone());
  return result;
}
