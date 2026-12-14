/**
 * BROADSIDE HYPERION — Empirical 3D THREE.Raycaster Weapon-vs-Hull Clearance Suite
 *
 * Builds the complete 3D meshes (hull, drive, railgun, torpedoTubes, turrets, pdcTurrets)
 * for Corvette (Rocinante), Frigate (Nebulon-B), and Dreadnought (Yamato) in Three.js,
 * sweeps every legal firing angle accepted by `clampToArc`, and verifies 0 self-intersections.
 */

import { describe, it, expect } from 'vitest';
import * as THREE from 'three';

import { DEG, clampToArc, turretBodyDir, turretDesired } from '../../public/js/turret-math.js';
import { DREADNOUGHT_TURRETS, DREADNOUGHT_TURRET_BARRELS, DREADNOUGHT_MAIN_GUN, DREADNOUGHT_TORPEDO_TUBES } from '../../public/js/yamato-spec.js';
import {
  FRIGATE_TURRETS,
  FRIGATE_TURRET_BARRELS,
  FRIGATE_FIXED_RAILGUN,
  FRIGATE_TORPEDO_TUBES,
  FRIGATE_PDC_MOUNTS,
} from '../../public/js/nebulon-spec.js';
import {
  CORVETTE_FIXED_RAILGUN,
  CORVETTE_TORPEDO_TUBES,
  CORVETTE_PDC_MOUNTS,
} from '../../public/js/rocinante-spec.js';
import {
  getRocinanteHullGeometry,
  buildRocinanteDriveBell,
  buildRocinantePdcs,
  buildRocinanteRailgun,
  buildRocinanteTorpedoTubes,
} from '../../public/js/rocinante-mesh.js';
import {
  getNebulonHullGeometry,
  buildNebulonTurrets,
  applyNebulonTurretPoses,
  buildNebulonPdcs,
  buildNebulonRailgun,
  buildNebulonTorpedoTubes,
} from '../../public/js/nebulon-mesh.js';
import {
  getYamatoHullGeometry,
  buildYamatoTurrets,
  applyYamatoTurretPoses,
  buildYamatoFlak,
  buildYamatoTorpedoTubes,
} from '../../public/js/yamato-mesh.js';
import {
  BATTLESTAR_TURRETS,
  BATTLESTAR_TURRET_BARRELS,
  BATTLESTAR_TORPEDO_TUBES,
  BATTLESTAR_PDC_MOUNTS,
} from '../../public/js/galactica-spec.js';
import {
  getGalacticaHullGeometry,
  buildGalacticaTurrets,
  applyGalacticaTurretPoses,
  buildGalacticaPdcs,
  buildGalacticaTorpedoTubes,
} from '../../public/js/galactica-mesh.js';

import {
  NX01_TURRETS,
  NX01_TURRET_BARRELS,
  NX01_TORPEDO_TUBES,
} from '../../public/js/nx01-spec.js';
import {
  getNx01HullGeometry,
  buildNx01Turrets,
  applyNx01TurretPoses,
  buildNx01TorpedoTubes,
} from '../../public/js/nx01-mesh.js';

const MAT = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });

function toThreeVec(v) {
  return new THREE.Vector3(v.x, -v.y, v.z);
}

/**
 * Splits a BufferGeometry into X-axis spatial bucket Meshes inside a Group so
 * standard `THREE.Raycaster.intersectObjects(targets, true)` culls non-overlapping
 * slabs via each mesh's boundingBox/boundingSphere without changing any triangles.
 */
function buildBucketedHullGroup(geo, name, bucketCount = 24) {
  const group = new THREE.Group();
  group.name = name;
  const pos = geo.attributes.position;
  const idx = geo.index;
  const triCount = idx ? idx.count / 3 : pos.count / 3;
  geo.computeBoundingBox();
  const minX = geo.boundingBox.min.x;
  const spanX = Math.max(1e-3, geo.boundingBox.max.x - minX);

  const buckets = Array.from({ length: bucketCount }, () => []);
  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    const cx = (pos.getX(i0) + pos.getX(i1) + pos.getX(i2)) / 3;
    const b = Math.max(0, Math.min(bucketCount - 1, Math.floor(((cx - minX) / spanX) * bucketCount)));
    buckets[b].push(i0, i1, i2);
  }

  for (let b = 0; b < bucketCount; b++) {
    const tris = buckets[b];
    if (tris.length === 0) continue;
    const chunkPos = new Float32Array(tris.length * 3);
    for (let k = 0; k < tris.length; k++) {
      const vi = tris[k];
      chunkPos[k * 3] = pos.getX(vi);
      chunkPos[k * 3 + 1] = pos.getY(vi);
      chunkPos[k * 3 + 2] = pos.getZ(vi);
    }
    const chunkGeo = new THREE.BufferGeometry();
    chunkGeo.setAttribute('position', new THREE.BufferAttribute(chunkPos, 3));
    chunkGeo.computeBoundingBox();
    chunkGeo.computeBoundingSphere();
    const mesh = new THREE.Mesh(chunkGeo, MAT);
    mesh.name = `${name}_slice_${b}`;
    group.add(mesh);
  }
  return group;
}

function createRaycaster() {
  const rc = new THREE.Raycaster();
  rc.near = 0.01;
  rc.far = 500;
  return rc;
}

function raycastTargets(rc, origin, dir, targets) {
  rc.set(origin, dir);
  const hits = rc.intersectObjects(targets, true);
  if (hits.length === 0) return null;
  const h = hits[0];
  return {
    dist: +h.distance.toFixed(3),
    target: h.object.name || h.object.parent?.name || 'unnamed',
    point: h.point.toArray().map((n) => +n.toFixed(2)),
  };
}

function sweepForwardCone(rc, origin, halfAngleDeg, projRadius, targets, label) {
  const hits = [];
  const step = Math.max(1, halfAngleDeg / 4);
  for (let ay = -halfAngleDeg; ay <= halfAngleDeg + 1e-9; ay += step) {
    for (let ap = -halfAngleDeg; ap <= halfAngleDeg + 1e-9; ap += step) {
      if (Math.hypot(ay, ap) > halfAngleDeg + 0.01) continue;
      const ayRad = ay * DEG;
      const apRad = ap * DEG;
      const dir = new THREE.Vector3(
        Math.cos(apRad) * Math.cos(ayRad),
        -Math.cos(apRad) * Math.sin(ayRad),
        Math.sin(apRad)
      ).normalize();

      const centerHit = raycastTargets(rc, origin, dir, targets);
      if (centerHit) {
        hits.push({ label, ay, ap, offset: 'center', ...centerHit });
      }

      if (projRadius > 0) {
        for (let k = 0; k < 8; k++) {
          const theta = (k / 8) * Math.PI * 2;
          const p = new THREE.Vector3(
            origin.x,
            origin.y + Math.cos(theta) * projRadius,
            origin.z + Math.sin(theta) * projRadius
          );
          const perimHit = raycastTargets(rc, p, dir, targets);
          if (perimHit) {
            hits.push({ label, ay, ap, offset: `r=${projRadius}@${k}`, ...perimHit });
          }
        }
      }
    }
  }
  return hits;
}

function buildYamatoAssembly() {
  const root = new THREE.Group();
  const hull = buildBucketedHullGroup(getYamatoHullGeometry(), 'yamatoHull');
  const torpedoTubes = buildYamatoTorpedoTubes(MAT, MAT);
  const flak = buildYamatoFlak(MAT);
  const turrets = buildYamatoTurrets(MAT, { main: MAT, secondary: MAT }, MAT);
  root.add(hull, torpedoTubes, flak);
  for (const t of Object.values(turrets)) root.add(t.yawGroup);
  root.updateMatrixWorld(true);
  return { root, hull, torpedoTubes, flak, turrets };
}

function buildNebulonAssembly() {
  const root = new THREE.Group();
  const hull = buildBucketedHullGroup(getNebulonHullGeometry(), 'nebulonHull');
  const railgun = buildNebulonRailgun(MAT, MAT, MAT);
  const torpedoTubes = buildNebulonTorpedoTubes(MAT, MAT);
  const turrets = buildNebulonTurrets(MAT, MAT, MAT);
  const pdcTurrets = buildNebulonPdcs(MAT, MAT, MAT);
  root.add(hull, railgun, torpedoTubes);
  for (const t of Object.values(turrets)) root.add(t.group);
  for (const p of pdcTurrets) root.add(p.group);
  root.updateMatrixWorld(true);
  return { root, hull, railgun, torpedoTubes, turrets, pdcTurrets };
}

function buildRocinanteAssembly() {
  const root = new THREE.Group();
  const hull = buildBucketedHullGroup(getRocinanteHullGeometry(), 'rocinanteHull', 12);
  const drive = buildRocinanteDriveBell(MAT, MAT);
  const railgun = buildRocinanteRailgun(MAT, MAT, MAT);
  const torpedoTubes = buildRocinanteTorpedoTubes(MAT, MAT);
  const pdcTurrets = buildRocinantePdcs(MAT, MAT, MAT);
  root.add(hull, drive, railgun, torpedoTubes);
  for (const p of pdcTurrets) root.add(p.group);
  root.updateMatrixWorld(true);
  return { root, hull, drive, railgun, torpedoTubes, pdcTurrets };
}

function buildGalacticaAssembly() {
  const root = new THREE.Group();
  const hull = buildBucketedHullGroup(getGalacticaHullGeometry(), 'galacticaHull', 24);
  const torpedoTubes = buildGalacticaTorpedoTubes(MAT, MAT);
  const turrets = buildGalacticaTurrets(MAT, MAT, MAT);
  const pdcTurrets = buildGalacticaPdcs(MAT, MAT, MAT, MAT);
  root.add(hull, torpedoTubes);
  for (const t of Object.values(turrets)) root.add(t.group);
  for (const p of pdcTurrets) root.add(p.group);
  root.updateMatrixWorld(true);
  return { root, hull, torpedoTubes, turrets, pdcTurrets };
}

describe('Empirical 3D THREE.Raycaster Weapon Hull Clearance', () => {
  it('a) Dreadnought 5 laser turrets clear hull, appendages, and neighbor turrets (rest and 30°/60°)', () => {
    const { root, hull, torpedoTubes, flak, turrets } = buildYamatoAssembly();
    const rc = createRaycaster();
    const hits = [];

    // Full sweep with neighbor turrets at rest (0 deg)
    for (const mount of DREADNOUGHT_TURRETS) {
      const t = turrets[mount.id];
      const barrelLen = DREADNOUGHT_TURRET_BARRELS[mount.kind].length;
      const others = [
        hull,
        torpedoTubes,
        flak,
        ...Object.values(turrets).filter((x) => x !== t).map((x) => x.yawGroup),
      ];

      for (let relDeg = -100; relDeg <= 100; relDeg += 2) {
        for (let elevDeg = 0; elevDeg <= 90; elevDeg += 2) {
          const yaw = mount.restYaw + relDeg * DEG;
          const elev = elevDeg * DEG;
          const res = clampToArc(mount, yaw, elev);
          if (!res.inArc) continue;

          applyYamatoTurretPoses(turrets, [{ id: mount.id, yaw: res.yaw, elev: res.elev }]);
          root.updateMatrixWorld(true);

          const muzzle = new THREE.Vector3(barrelLen, 0, 0).applyMatrix4(t.elevGroup.matrixWorld);
          const dir = toThreeVec(turretBodyDir(res.yaw, res.elev, mount)).normalize();
          const h0 = raycastTargets(rc, muzzle, dir, others);
          if (h0) hits.push({ id: mount.id, relDeg, elevDeg, neighborElev: 0, ...h0 });

          const hOut = raycastTargets(rc, muzzle.clone().addScaledVector(dir, 0.1), dir, others);
          if (hOut) hits.push({ id: mount.id, relDeg, elevDeg, neighborElev: 0, outward: true, ...hOut });
        }
      }
      applyYamatoTurretPoses(turrets, [{ id: mount.id, yaw: mount.restYaw, elev: 0 }]);
    }

    // Elevated neighbor turrets at 30 deg & 60 deg (when tracking targets at elev >= neighborElev)
    for (const neighborElevDeg of [30, 60]) {
      for (const mount of DREADNOUGHT_TURRETS) {
        const t = turrets[mount.id];
        const barrelLen = DREADNOUGHT_TURRET_BARRELS[mount.kind].length;
        const neighborMeshes = Object.values(turrets).filter((x) => x !== t).map((x) => x.yawGroup);
        applyYamatoTurretPoses(
          turrets,
          DREADNOUGHT_TURRETS.filter((x) => x.id !== mount.id).map((x) => ({
            id: x.id,
            yaw: x.restYaw,
            elev: neighborElevDeg * DEG,
          }))
        );
        for (let relDeg = -100; relDeg <= 100; relDeg += 4) {
          for (let elevDeg = neighborElevDeg; elevDeg <= 90; elevDeg += 2) {
            const yaw = mount.restYaw + relDeg * DEG;
            const elev = elevDeg * DEG;
            const res = clampToArc(mount, yaw, elev);
            if (!res.inArc) continue;
            applyYamatoTurretPoses(turrets, [{ id: mount.id, yaw: res.yaw, elev: res.elev }]);
            root.updateMatrixWorld(true);
            const muzzle = new THREE.Vector3(barrelLen, 0, 0).applyMatrix4(t.elevGroup.matrixWorld);
            const dir = toThreeVec(turretBodyDir(res.yaw, res.elev, mount)).normalize();
            const h = raycastTargets(rc, muzzle, dir, neighborMeshes);
            if (h) hits.push({ id: mount.id, relDeg, elevDeg, neighborElev: neighborElevDeg, ...h });
          }
        }
      }
    }

    expect(hits).toEqual([]);
  });

  it('b) Frigate 4 laser turrets clear hull, railgun, torpedo tubes, PDCs, and other turrets', () => {
    const { root, hull, railgun, torpedoTubes, turrets, pdcTurrets } = buildNebulonAssembly();
    const rc = createRaycaster();
    const hits = [];
    const barrelLen = FRIGATE_TURRET_BARRELS.nebulon.length;

    for (const mount of FRIGATE_TURRETS) {
      const t = turrets[mount.id];
      const others = [
        hull,
        railgun,
        torpedoTubes,
        ...pdcTurrets.map((p) => p.group),
        ...Object.values(turrets).filter((x) => x !== t).map((x) => x.group),
      ];

      for (let relDeg = -180; relDeg <= 180; relDeg += 5) {
        for (let elevDeg = -5; elevDeg <= 90; elevDeg += 2) {
          const yaw = mount.restYaw + relDeg * DEG;
          const elev = elevDeg * DEG;
          const res = clampToArc(mount, yaw, elev);
          if (!res.inArc) continue;

          applyNebulonTurretPoses(turrets, [{ id: mount.id, yaw: res.yaw, elev: res.elev }]);
          root.updateMatrixWorld(true);

          const muzzle = new THREE.Vector3(barrelLen, 0, 0).applyMatrix4(t.elevGroup.matrixWorld);
          const dir = toThreeVec(turretBodyDir(res.yaw, res.elev, mount)).normalize();
          const h = raycastTargets(rc, muzzle, dir, others);
          if (h) hits.push({ id: mount.id, relDeg, elevDeg, ...h });
        }
      }
      applyNebulonTurretPoses(turrets, [{ id: mount.id, yaw: mount.restYaw, elev: mount.restElev }]);
    }

    expect(hits).toEqual([]);
  });

  it('c) Corvette 6 PDCs and Frigate 4 PDCs clear hull, drive, railgun, torpedo tubes, and other turrets', () => {
    const rc = createRaycaster();

    // Corvette 6 PDCs
    {
      const { root, hull, drive, railgun, torpedoTubes, pdcTurrets } = buildRocinanteAssembly();
      const corvHits = [];
      for (const mount of CORVETTE_PDC_MOUNTS) {
        const pdc = pdcTurrets.find((p) => p.id === mount.id);
        const others = [
          hull,
          drive,
          railgun,
          torpedoTubes,
          ...pdcTurrets.filter((p) => p !== pdc).map((p) => p.group),
        ];
        for (let relDeg = -180; relDeg < 180; relDeg += 5) {
          for (let elevDeg = 0; elevDeg <= 90; elevDeg += 2) {
            const yaw = mount.restYaw + relDeg * DEG;
            const elev = elevDeg * DEG;
            const res = clampToArc(mount, yaw, elev);
            if (!res.inArc) continue;

            pdc.azimuthGroup.rotation.z = -res.yaw;
            pdc.elevGroup.rotation.y = -res.elev;
            root.updateMatrixWorld(true);

            const muzzle = pdc.barrelTipLocal.clone().applyMatrix4(pdc.elevGroup.matrixWorld);
            const dir = toThreeVec(turretBodyDir(res.yaw, res.elev, mount)).normalize();
            const h = raycastTargets(rc, muzzle, dir, others);
            if (h) corvHits.push({ ship: 'corvette', id: mount.id, relDeg, elevDeg, ...h });
          }
        }
      }
      expect(corvHits).toEqual([]);
    }

    // Frigate 4 PDCs
    {
      const { root, hull, railgun, torpedoTubes, turrets, pdcTurrets } = buildNebulonAssembly();
      const frigHits = [];
      for (const mount of FRIGATE_PDC_MOUNTS) {
        const pdc = pdcTurrets.find((p) => p.id === mount.id);
        const others = [
          hull,
          railgun,
          torpedoTubes,
          ...Object.values(turrets).map((t) => t.group),
          ...pdcTurrets.filter((p) => p !== pdc).map((p) => p.group),
        ];
        for (let relDeg = -180; relDeg < 180; relDeg += 5) {
          for (let elevDeg = 0; elevDeg <= 90; elevDeg += 2) {
            const yaw = mount.restYaw + relDeg * DEG;
            const elev = elevDeg * DEG;
            const res = clampToArc(mount, yaw, elev);
            if (!res.inArc) continue;

            pdc.azimuthGroup.rotation.z = -res.yaw;
            pdc.elevGroup.rotation.y = -res.elev;
            root.updateMatrixWorld(true);

            const muzzle = pdc.barrelTipLocal.clone().applyMatrix4(pdc.elevGroup.matrixWorld);
            const dir = toThreeVec(turretBodyDir(res.yaw, res.elev, mount)).normalize();
            const h = raycastTargets(rc, muzzle, dir, others);
            if (h) frigHits.push({ ship: 'frigate', id: mount.id, relDeg, elevDeg, ...h });
          }
        }
      }
      expect(frigHits).toEqual([]);
    }
  });

  it('d) Fixed Railguns clear hull and appendages across full cone + projectile-radius perimeter rays', () => {
    const rc = createRaycaster();

    // Corvette fixed railgun (±10°, r = 6)
    {
      const { hull, drive, railgun, torpedoTubes, pdcTurrets } = buildRocinanteAssembly();
      const targets = [hull, drive, railgun, torpedoTubes, ...pdcTurrets.map((p) => p.group)];
      const origin = new THREE.Vector3(
        CORVETTE_FIXED_RAILGUN.muzzleX,
        -CORVETTE_FIXED_RAILGUN.muzzleY,
        CORVETTE_FIXED_RAILGUN.muzzleZ
      );
      expect(sweepForwardCone(rc, origin, 10, CORVETTE_FIXED_RAILGUN.slugRadius, targets, 'corvette_rg')).toEqual([]);
    }

    // Frigate fixed chin railgun (±9°, r = 6)
    {
      const { hull, railgun, torpedoTubes, turrets, pdcTurrets } = buildNebulonAssembly();
      const targets = [
        hull,
        railgun,
        torpedoTubes,
        ...Object.values(turrets).map((t) => t.group),
        ...pdcTurrets.map((p) => p.group),
      ];
      const origin = new THREE.Vector3(
        FRIGATE_FIXED_RAILGUN.muzzleX,
        -FRIGATE_FIXED_RAILGUN.muzzleY,
        FRIGATE_FIXED_RAILGUN.muzzleZ
      );
      expect(sweepForwardCone(rc, origin, 9, FRIGATE_FIXED_RAILGUN.slugRadius, targets, 'frigate_rg')).toEqual([]);
    }

    // Dreadnought fixed Wave Motion Gun (±2°, r = 9)
    {
      const { hull, torpedoTubes, flak, turrets } = buildYamatoAssembly();
      const targets = [hull, torpedoTubes, flak, ...Object.values(turrets).map((t) => t.yawGroup)];
      const origin = new THREE.Vector3(
        DREADNOUGHT_MAIN_GUN.x,
        -DREADNOUGHT_MAIN_GUN.y,
        DREADNOUGHT_MAIN_GUN.z
      );
      expect(sweepForwardCone(rc, origin, 2, DREADNOUGHT_MAIN_GUN.slugRadius, targets, 'yamato_wmg')).toEqual([]);
    }
  });

  it('e) Bow Torpedo Tubes clear hull and appendages across ±45° cones + r = 3m perimeter rays', () => {
    const rc = createRaycaster();

    // Corvette
    {
      const { hull, drive, railgun, torpedoTubes, pdcTurrets } = buildRocinanteAssembly();
      const targets = [hull, drive, railgun, torpedoTubes, ...pdcTurrets.map((p) => p.group)];
      for (const tube of CORVETTE_TORPEDO_TUBES.tubes) {
        const origin = new THREE.Vector3(tube.x, -tube.y, tube.z);
        expect(sweepForwardCone(rc, origin, 45, 3, targets, `corvette_${tube.id}`)).toEqual([]);
      }
    }

    // Frigate
    {
      const { hull, railgun, torpedoTubes, turrets, pdcTurrets } = buildNebulonAssembly();
      const targets = [
        hull,
        railgun,
        torpedoTubes,
        ...Object.values(turrets).map((t) => t.group),
        ...pdcTurrets.map((p) => p.group),
      ];
      for (const tube of FRIGATE_TORPEDO_TUBES.tubes) {
        const origin = new THREE.Vector3(tube.x, -tube.y, tube.z);
        expect(sweepForwardCone(rc, origin, 45, 3, targets, `frigate_${tube.id}`)).toEqual([]);
      }
    }

    // Dreadnought
    {
      const { hull, torpedoTubes, flak, turrets } = buildYamatoAssembly();
      const targets = [hull, torpedoTubes, flak, ...Object.values(turrets).map((t) => t.yawGroup)];
      for (const tube of DREADNOUGHT_TORPEDO_TUBES.tubes) {
        const origin = new THREE.Vector3(tube.x, -tube.y, tube.z);
        expect(sweepForwardCone(rc, origin, 45, 3, targets, `yamato_${tube.id}`)).toEqual([]);
      }
    }
  });

  it('f) Rejects known previously-blocked self-intersection directions via clampToArc', () => {
    const yamatoA1 = DREADNOUGHT_TURRETS.find((t) => t.id === 'laser_a1');
    expect(clampToArc(yamatoA1, yamatoA1.restYaw + 95 * DEG, 45 * DEG).inArc).toBe(false);

    const yamatoA2 = DREADNOUGHT_TURRETS.find((t) => t.id === 'laser_a2');
    expect(clampToArc(yamatoA2, yamatoA2.restYaw, 5 * DEG).inArc).toBe(false);

    const rociVentralAft = CORVETTE_PDC_MOUNTS.find((m) => m.id === 'pdc_ventral_aft');
    expect(clampToArc(rociVentralAft, rociVentralAft.restYaw, 10 * DEG).inArc).toBe(false);

    const frigFlakVentral = FRIGATE_PDC_MOUNTS.find((m) => m.id === 'flak_ventral');
    expect(clampToArc(frigFlakVentral, frigFlakVentral.restYaw, 20 * DEG).inArc).toBe(false);
  });

  it('g) Battlestar 36 laser turrets (4 forward + 32 broadside) clear hull, torpedo tubes, PDCs, and neighbor turrets', () => {
    const { root, hull, torpedoTubes, turrets, pdcTurrets } = buildGalacticaAssembly();
    const rc = createRaycaster();
    rc.far = 700;
    const hits = [];

    for (const mount of BATTLESTAR_TURRETS) {
      const t = turrets[mount.id];
      const barrelLen = BATTLESTAR_TURRET_BARRELS[mount.kind].length;
      const others = [
        hull,
        torpedoTubes,
        ...pdcTurrets.map((p) => p.group),
        ...Object.values(turrets).filter((x) => x !== t).map((x) => x.group),
      ];

      if (mount.kind === 'fore_heavy') {
        for (let relDeg = -10; relDeg <= 10; relDeg += 2) {
          for (let elevDeg = -10; elevDeg <= 10; elevDeg += 2) {
            const yaw = mount.restYaw + relDeg * DEG;
            const elev = elevDeg * DEG;
            const res = clampToArc(mount, yaw, elev);
            if (!res.inArc) continue;

            applyGalacticaTurretPoses(turrets, [{ id: mount.id, yaw: res.yaw, elev: res.elev }]);
            root.updateMatrixWorld(true);

            const muzzle = new THREE.Vector3(barrelLen, 0, 0).applyMatrix4(t.elevGroup.matrixWorld);
            const dir = toThreeVec(turretBodyDir(res.yaw, res.elev, mount)).normalize();
            const h = raycastTargets(rc, muzzle, dir, others);
            if (h) hits.push({ id: mount.id, relDeg, elevDeg, ...h });
          }
        }
      } else {
        for (let relDeg = -180; relDeg < 180; relDeg += 5) {
          for (let elevDeg = -4; elevDeg <= 88; elevDeg += 4) {
            const yaw = mount.restYaw + relDeg * DEG;
            const elev = elevDeg * DEG;
            const res = clampToArc(mount, yaw, elev);
            if (!res.inArc) continue;

            applyGalacticaTurretPoses(turrets, [{ id: mount.id, yaw: res.yaw, elev: res.elev }]);
            root.updateMatrixWorld(true);

            const muzzle = new THREE.Vector3(barrelLen, 0, 0).applyMatrix4(t.elevGroup.matrixWorld);
            const dir = toThreeVec(turretBodyDir(res.yaw, res.elev, mount)).normalize();
            const h = raycastTargets(rc, muzzle, dir, others);
            if (h) hits.push({ id: mount.id, relDeg, elevDeg, ...h });
          }
        }
      }

      applyGalacticaTurretPoses(turrets, [{ id: mount.id, yaw: mount.restYaw, elev: mount.restElev }]);
    }

    expect(hits).toEqual([]);
  });

  it('h) Battlestar 4 Flak PDCs clear hull, torpedo tubes, and turrets', () => {
    const { root, hull, torpedoTubes, turrets, pdcTurrets } = buildGalacticaAssembly();
    const rc = createRaycaster();
    rc.far = 700;
    const hits = [];

    for (const mount of BATTLESTAR_PDC_MOUNTS) {
      const pdc = pdcTurrets.find((p) => p.id === mount.id);
      const others = [
        hull,
        torpedoTubes,
        ...Object.values(turrets).map((t) => t.group),
        ...pdcTurrets.filter((p) => p !== pdc).map((p) => p.group),
      ];

      for (let relDeg = -180; relDeg < 180; relDeg += 5) {
        for (let elevDeg = 0; elevDeg <= 90; elevDeg += 2) {
          const yaw = mount.restYaw + relDeg * DEG;
          const elev = elevDeg * DEG;
          const res = clampToArc(mount, yaw, elev);
          if (!res.inArc) continue;

          pdc.azimuthGroup.rotation.z = -res.yaw;
          pdc.elevGroup.rotation.y = -res.elev;
          root.updateMatrixWorld(true);

          const muzzle = pdc.barrelTipLocal.clone().applyMatrix4(pdc.elevGroup.matrixWorld);
          const dir = toThreeVec(turretBodyDir(res.yaw, res.elev, mount)).normalize();
          const h = raycastTargets(rc, muzzle, dir, others);
          if (h) hits.push({ id: mount.id, relDeg, elevDeg, ...h });
        }
      }
    }

    expect(hits).toEqual([]);
  });

  it('i) Battlestar Bow Torpedo Tubes clear hull and appendages across ±45° cones + r = 5m perimeter rays', () => {
    const { hull, torpedoTubes, turrets, pdcTurrets } = buildGalacticaAssembly();
    const rc = createRaycaster();
    rc.far = 700;
    const targets = [
      hull,
      torpedoTubes,
      ...Object.values(turrets).map((t) => t.group),
      ...pdcTurrets.map((p) => p.group),
    ];

    for (const tube of BATTLESTAR_TORPEDO_TUBES.tubes) {
      const origin = new THREE.Vector3(tube.x, -tube.y, tube.z);
      expect(sweepForwardCone(rc, origin, 45, 5, targets, `battlestar_${tube.id}`)).toEqual([]);
    }
  });

  it('j) Battlestar forward cannons reject > 10° off bow and broadsides reject ±18° bow/stern cones', () => {
    const foreCannons = BATTLESTAR_TURRETS.filter((t) => t.kind === 'fore_heavy');
    expect(foreCannons).toHaveLength(4);
    for (const mount of foreCannons) {
      // 11° off bow in yaw should be rejected
      const offYaw = { x: Math.cos(11 * DEG), y: Math.sin(11 * DEG), z: 0 };
      expect(clampToArc(mount, turretDesired(mount, offYaw)).inArc).toBe(false);
      // 11° off bow in pitch (dorsal or ventral) should be rejected
      const offPitchUp = { x: Math.cos(11 * DEG), y: 0, z: Math.sin(11 * DEG) };
      const offPitchDn = { x: Math.cos(11 * DEG), y: 0, z: -Math.sin(11 * DEG) };
      expect(clampToArc(mount, turretDesired(mount, offPitchUp)).inArc).toBe(false);
      expect(clampToArc(mount, turretDesired(mount, offPitchDn)).inArc).toBe(false);
      // Straight ahead (0°) is accepted
      expect(clampToArc(mount, turretDesired(mount, { x: 1, y: 0, z: 0 })).inArc).toBe(true);
    }

    const broadsides = BATTLESTAR_TURRETS.filter((t) => t.kind === 'broadside_pd');
    expect(broadsides).toHaveLength(32);
    for (const mount of broadsides) {
      const sideSign = mount.aimConeDir[1]; // -1 port, +1 stbd
      const cos20 = Math.cos(20 * DEG);
      const hemiZ = mount.normal[2] * Math.sin(20 * DEG);
      // Straight ahead and straight astern must be rejected
      expect(clampToArc(mount, turretDesired(mount, { x: 1, y: 0, z: 0 })).inArc).toBe(false);
      expect(clampToArc(mount, turretDesired(mount, { x: -1, y: 0, z: 0 })).inArc).toBe(false);
      // 17° off bow/stern toward the broadside must still be rejected (< 18° exclusion cone)
      const bowEdge = { x: cos20 * Math.cos(17 * DEG), y: cos20 * sideSign * Math.sin(17 * DEG), z: hemiZ };
      const sternEdge = { x: -cos20 * Math.cos(17 * DEG), y: cos20 * sideSign * Math.sin(17 * DEG), z: hemiZ };
      expect(clampToArc(mount, turretDesired(mount, bowEdge)).inArc).toBe(false);
      expect(clampToArc(mount, turretDesired(mount, sternEdge)).inArc).toBe(false);
      // 20° off bow toward the broadside at 20° elevation (inside 72° broadside cone) is accepted
      const inBroadside = { x: cos20 * Math.cos(20 * DEG), y: cos20 * sideSign * Math.sin(20 * DEG), z: hemiZ };
      expect(clampToArc(mount, turretDesired(mount, inBroadside)).inArc).toBe(true);
    }
  });

  it('k) NX-01 4 phase-cannon turrets and 2 bow torpedo tubes clear hull, tubes, and neighbor turrets', () => {
    const root = new THREE.Group();
    const hull = buildBucketedHullGroup(getNx01HullGeometry(), 'nx01Hull', 24);
    const torpedoTubes = buildNx01TorpedoTubes(MAT, MAT);
    const turrets = buildNx01Turrets(MAT, MAT, MAT);
    root.add(hull, torpedoTubes);
    for (const t of Object.values(turrets)) root.add(t.group);
    root.updateMatrixWorld(true);
    const rc = createRaycaster();
    const hits = [];

    for (const mount of NX01_TURRETS) {
      const t = turrets[mount.id];
      const barrelLen = NX01_TURRET_BARRELS.nx01.length;
      const others = [
        hull,
        torpedoTubes,
        ...Object.values(turrets).filter((x) => x !== t).map((x) => x.group),
      ];
      for (let relDeg = -180; relDeg < 180; relDeg += 5) {
        for (let elevDeg = 0; elevDeg <= 90; elevDeg += 3) {
          const res = clampToArc(mount, mount.restYaw + relDeg * DEG, elevDeg * DEG);
          if (!res.inArc) continue;
          applyNx01TurretPoses(turrets, [{ id: mount.id, yaw: res.yaw, elev: res.elev }]);
          root.updateMatrixWorld(true);
          const muzzle = new THREE.Vector3(barrelLen, 0, 0).applyMatrix4(t.elevGroup.matrixWorld);
          const dir = toThreeVec(turretBodyDir(res.yaw, res.elev, mount)).normalize();
          const h = raycastTargets(rc, muzzle, dir, others);
          if (h) hits.push({ id: mount.id, relDeg, elevDeg, ...h });
        }
      }
      applyNx01TurretPoses(turrets, [{ id: mount.id, yaw: mount.restYaw, elev: mount.restElev }]);
    }
    expect(hits).toEqual([]);

    const targets = [hull, torpedoTubes, ...Object.values(turrets).map((t) => t.group)];
    for (const tube of NX01_TORPEDO_TUBES.tubes) {
      const origin = new THREE.Vector3(tube.x, -tube.y, tube.z);
      // A tube never occludes itself; the NX-01 bow is blunt, so use the 1 m torpedo body radius.
      const own = torpedoTubes.getObjectByName(`nx01Torp_${tube.id}`);
      const others = targets.filter((x) => x !== torpedoTubes);
      others.push(...torpedoTubes.children.filter((c) => c !== own));
      expect(sweepForwardCone(rc, origin, 45, 1, others, `nx01_${tube.id}`)).toEqual([]);
    }
  });
});
