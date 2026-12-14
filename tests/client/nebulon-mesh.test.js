/**
 * BROADSIDE HYPERION — EF76 Nebulon-B Escort Frigate 3D Mesh & Animation Tests
 */

import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { NEBULON_MODEL } from '../../public/js/nebulon-model-data.js';
import {
  NEBULON_SCALE,
  NEBULON_TURRETS,
  NEBULON_TURRET_TRUNNION,
  NEBULON_TURRET_BARRELS,
  NEBULON_FIXED_RAILGUN,
  NEBULON_TORPEDO_TUBES,
  NEBULON_PDC_MOUNTS,
} from '../../public/js/nebulon-spec.js';
import {
  decodeNebulonMesh,
  getNebulonHullGeometry,
  getNebulonTurretHouseGeometry,
  getNebulonTurretBarrelGeometry,
  getNebulonTurretMuzzleGeometry,
  applyNebulonTurretPoses,
  getNebulonTurretMuzzleLocal,
  sampleNebulonSurface,
  getNebulonMountPoints,
} from '../../public/js/nebulon-mesh.js';
import { SpaceRenderer } from '../../public/js/renderer.js';

function headlessCanvas() {
  return {
    width: 1280,
    height: 720,
    clientWidth: 1280,
    clientHeight: 720,
    getContext: () => null,
    getBoundingClientRect: () => ({ width: 1280, height: 720, left: 0, top: 0 }),
  };
}

function nearestTriangleDistance(geometry, px, py, pz) {
  const point = new THREE.Vector3(px, py, pz);
  const pos = geometry.attributes.position;
  const idx = geometry.index;
  const tri = new THREE.Triangle();
  const closest = new THREE.Vector3();
  const triCount = idx ? idx.count / 3 : pos.count / 3;
  let best = Infinity;

  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    tri.a.fromBufferAttribute(pos, i0);
    tri.b.fromBufferAttribute(pos, i1);
    tri.c.fromBufferAttribute(pos, i2);
    tri.closestPointToPoint(point, closest);
    const d = point.distanceTo(closest);
    if (d < best) best = d;
  }
  return best;
}

function makeNebulonShip(extra = {}) {
  return {
    id: 'alpha',
    team: 'alpha',
    hullClass: 'nebulon_b',
    pos: { x: 0, y: 0, z: 0 },
    angle: 0,
    pitch: 0,
    rollAngle: 0,
    shields: {
      hp: { fore: 150, aft: 150, port: 150, starboard: 150 },
      maxHp: { fore: 150, aft: 150, port: 150, starboard: 150 },
    },
    ...extra,
  };
}

describe('Nebulon-B model data & decoding', () => {
  it('matches bounds (length 300, width ~62.7, height ~106.8), triangle budgets, palette <= 14, and 7 engine nozzles', () => {
    const b = NEBULON_MODEL.bounds;
    const len = b.max[0] - b.min[0];
    const width = b.max[1] - b.min[1];
    const height = b.max[2] - b.min[2];

    expect(NEBULON_MODEL.length).toBe(300);
    expect(len).toBeCloseTo(300, 1);
    expect(width).toBeCloseTo(62.7, 0);
    expect(height).toBeCloseTo(106.8, 0);

    expect(NEBULON_MODEL.hull.triangleCount).toBeGreaterThanOrEqual(3000);
    expect(NEBULON_MODEL.hull.triangleCount).toBeLessThanOrEqual(5500);
    expect(NEBULON_MODEL.turretTemplate.house.triangleCount).toBeLessThanOrEqual(120);
    expect(NEBULON_MODEL.palette.length).toBeLessThanOrEqual(14);
    expect(NEBULON_MODEL.engineNozzles).toHaveLength(7);
  });

  it('decodes hull and turret house geometries with valid positions, linear colors, and indices, and caches shared geos', () => {
    const hullGeo = getNebulonHullGeometry();
    expect(hullGeo.attributes.position.count).toBe(NEBULON_MODEL.hull.vertexCount);
    expect(hullGeo.index.count / 3).toBe(NEBULON_MODEL.hull.triangleCount);
    expect(hullGeo.attributes.color.count).toBe(NEBULON_MODEL.hull.vertexCount);
    expect(getNebulonHullGeometry() === hullGeo).toBe(true);
    expect(decodeNebulonMesh(NEBULON_MODEL.hull) === hullGeo).toBe(false);

    for (const v of hullGeo.attributes.color.array) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
    for (const idx of hullGeo.index.array) {
      expect(idx).toBeLessThan(NEBULON_MODEL.hull.vertexCount);
    }

    const houseGeo = getNebulonTurretHouseGeometry();
    expect(houseGeo.attributes.position.count).toBe(NEBULON_MODEL.turretTemplate.house.vertexCount);
    expect(houseGeo.index.count / 3).toBe(NEBULON_MODEL.turretTemplate.house.triangleCount);
    expect(houseGeo.boundingBox.min.z).toBeCloseTo(0, 2);
    expect(getNebulonTurretHouseGeometry() === houseGeo).toBe(true);
    expect(getNebulonTurretBarrelGeometry() === getNebulonTurretBarrelGeometry()).toBe(true);
    expect(getNebulonTurretMuzzleGeometry() === getNebulonTurretMuzzleGeometry()).toBe(true);
  });

  it('has outward CCW triangle winding (positive signed volume, no inside-out FrontSide culling)', () => {
    const computeSignedVolume = (geo) => {
      const pos = geo.attributes.position.array;
      const idx = geo.index.array;
      let vol = 0;
      for (let t = 0; t < idx.length; t += 3) {
        const i0 = idx[t];
        const i1 = idx[t + 1];
        const i2 = idx[t + 2];
        const x0 = pos[i0 * 3], y0 = pos[i0 * 3 + 1], z0 = pos[i0 * 3 + 2];
        const x1 = pos[i1 * 3], y1 = pos[i1 * 3 + 1], z1 = pos[i1 * 3 + 2];
        const x2 = pos[i2 * 3], y2 = pos[i2 * 3 + 1], z2 = pos[i2 * 3 + 2];
        vol += x0 * (y1 * z2 - y2 * z1) - y0 * (x1 * z2 - x2 * z1) + z0 * (x1 * y2 - x2 * y1);
      }
      return vol / 6;
    };

    const hullGeo = getNebulonHullGeometry();
    const houseGeo = getNebulonTurretHouseGeometry();
    expect(computeSignedVolume(hullGeo)).toBeGreaterThan(200000);
    expect(computeSignedVolume(houseGeo)).toBeGreaterThan(5);

    const frontMesh = new THREE.Mesh(hullGeo, new THREE.MeshBasicMaterial({ side: THREE.FrontSide }));
    const doubleMesh = new THREE.Mesh(hullGeo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    frontMesh.updateMatrixWorld(true);
    doubleMesh.updateMatrixWorld(true);
    const rc = new THREE.Raycaster();
    const dirs = [
      [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
      [1, 1, 1], [-1, 1, 1], [1, -1, 1], [1, 1, -1],
    ];
    let hits = 0;
    let frontMisses = 0;
    let seeThroughBackfaces = 0;
    for (const d of dirs) {
      const dir = new THREE.Vector3(...d).normalize();
      const up = Math.abs(dir.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
      const u = new THREE.Vector3().crossVectors(dir, up).normalize();
      const v = new THREE.Vector3().crossVectors(dir, u).normalize();
      for (let a = -150; a <= 150; a += 15) {
        for (let b = -60; b <= 60; b += 15) {
          const origin = dir.clone().multiplyScalar(-300).addScaledVector(u, a).addScaledVector(v, b);
          rc.set(origin, dir);
          const fh = rc.intersectObject(frontMesh, false);
          const dh = rc.intersectObject(doubleMesh, false);
          if (dh.length > 0) {
            hits++;
            if (fh.length === 0) frontMisses++;
            else if (fh[0].distance > dh[0].distance + 0.1) seeThroughBackfaces++;
          }
        }
      }
    }
    expect(hits).toBeGreaterThan(300);
    expect(frontMisses).toBe(0);
    expect(seeThroughBackfaces).toBe(0);
  });
});

describe('Nebulon-B Frigate createShipMesh3D & turret pose helpers', () => {
  it('builds 4 laser turrets with yaw/elev pivots at rotational base, 4 PDCs, fixed chin railgun, 2 bow torpedo tubes, 7 plumes, and 10 flush RCS pods', () => {
    const renderer = new SpaceRenderer(headlessCanvas());
    const mesh = renderer.createShipMesh3D('nebulon_b', 'alpha');
    const hullGeo = getNebulonHullGeometry();

    // 4 articulated laser turrets
    expect(Object.keys(mesh.nebulonTurrets)).toHaveLength(NEBULON_TURRETS.length);
    for (const def of NEBULON_TURRETS) {
      const t = mesh.nebulonTurrets[def.id];
      expect(t).toBeDefined();
      expect(t.mountGroup.parent).toBe(mesh.hullRollGroup);
      expect(t.yawGroup.parent).toBe(t.mountGroup);
      expect(t.elevGroup.parent).toBe(t.yawGroup);
      // Base pivot sits at turret mount origin (0,0,0) in yawGroup; trunnion elevates at NEBULON_TURRET_TRUNNION.nebulon
      expect(t.yawGroup.position.length()).toBe(0);
      expect(t.elevGroup.position.x).toBeCloseTo(NEBULON_TURRET_TRUNNION.nebulon[0], 4);
      expect(t.elevGroup.position.y).toBeCloseTo(NEBULON_TURRET_TRUNNION.nebulon[1], 4);
      expect(t.elevGroup.position.z).toBeCloseTo(NEBULON_TURRET_TRUNNION.nebulon[2], 4);
    }

    // 4 flak PD turrets
    expect(mesh.nebulonPdcs).toHaveLength(NEBULON_PDC_MOUNTS.length);
    for (let i = 0; i < NEBULON_PDC_MOUNTS.length; i++) {
      const pdc = mesh.nebulonPdcs[i];
      expect(pdc.id).toBe(NEBULON_PDC_MOUNTS[i].id);
      expect(pdc.group.parent).toBe(mesh.hullRollGroup);
      expect(pdc.azimuthGroup.parent).toBe(pdc.group);
      expect(pdc.elevGroup.parent).toBe(pdc.azimuthGroup);
    }

    // Fixed chin railgun
    expect(mesh.userData.fixedMainGun).toBe(true);
    expect(mesh.railgunGroup.parent).toBe(mesh.hullRollGroup);
    expect(mesh.railgunGroup.position.x).toBeCloseTo(NEBULON_FIXED_RAILGUN.x, 3);
    expect(mesh.railgunGroup.position.z).toBeCloseTo(NEBULON_FIXED_RAILGUN.z, 3);
    expect(mesh.railgunGroup.barrelTipLocal).toBeInstanceOf(THREE.Vector3);
    expect(mesh.railgunGroup.barrelTipLocal.x).toBeCloseTo(3.125 * NEBULON_SCALE, 6);
    expect(mesh.railgunGroup.barrelTipLocal.x).toBeCloseTo(
      NEBULON_FIXED_RAILGUN.muzzleX - NEBULON_FIXED_RAILGUN.x,
      6
    );

    // 2 bow torpedo tubes (relocated at x = 150.5, y = +-10, z = 20, geometry at x <= 150.5)
    expect(mesh.torpedoTubesGroup).toBeDefined();
    expect(mesh.torpedoTubesGroup.parent).toBe(mesh.hullRollGroup);
    expect(mesh.torpedoTubesGroup.children).toHaveLength(NEBULON_TORPEDO_TUBES.tubes.length);
    mesh.updateMatrixWorld(true);
    for (let i = 0; i < NEBULON_TORPEDO_TUBES.tubes.length; i++) {
      const spec = NEBULON_TORPEDO_TUBES.tubes[i];
      const port = mesh.torpedoTubesGroup.children[i];
      expect(port.position.x).toBeCloseTo(spec.x, 5);
      expect(port.position.y).toBeCloseTo(-spec.y, 5);
      expect(port.position.z).toBeCloseTo(spec.z, 5);
      const box = new THREE.Box3().setFromObject(port);
      expect(box.max.x).toBeLessThanOrEqual(spec.x + 1e-6);
    }

    // 7 stern engine plumes
    expect(mesh.enginePlumes).toHaveLength(7);

    // 10 RCS pods seated < 0.15 m from hull surface via sampleNebulonSurface
    expect(mesh.rcsPods.size).toBe(10);
    for (const [, pod] of mesh.rcsPods.entries()) {
      for (let i = 0; i < pod.nozzles.length; i++) {
        const nozzle = pod.nozzles[i];
        const dir = pod.plumes[i]?.dir || pod.dir;
        const px = pod.group.position.x + nozzle.position.x;
        const py = pod.group.position.y + nozzle.position.y;
        const pz = pod.group.position.z + nozzle.position.z;
        const surf = sampleNebulonSurface([px, py, pz], dir);
        expect(Math.hypot(px - surf.x, py - surf.y, pz - surf.z)).toBeLessThan(0.15);
        expect(nearestTriangleDistance(hullGeo, px, py, pz)).toBeLessThan(0.15);
      }
    }

    // Mount inspection summary stays consistent
    const mounts = getNebulonMountPoints();
    expect(mounts.turrets).toHaveLength(4);
    expect(mounts.pdcs).toHaveLength(4);
    expect(mounts.engineNozzles).toHaveLength(7);
  });

  it('applyNebulonTurretPoses updates yawGroup.rotation.z & elevGroup.rotation.y and matches getNebulonTurretMuzzleLocal', () => {
    const renderer = new SpaceRenderer(headlessCanvas());
    const mesh = renderer.createShipMesh3D('nebulon_b', 'alpha');

    applyNebulonTurretPoses(mesh.nebulonTurrets, [
      { id: 'laser_fwd_dorsal', yaw: 0.45, elev: 0.3 },
      { id: 'laser_broadside_port', yaw: -0.25, elev: 0.8 },
    ]);

    const fwdDorsal = mesh.nebulonTurrets.laser_fwd_dorsal;
    expect(fwdDorsal.yawGroup.rotation.z).toBeCloseTo(-0.45, 6);
    expect(fwdDorsal.elevGroup.rotation.y).toBeCloseTo(-0.3, 6);

    const broadPort = mesh.nebulonTurrets.laser_broadside_port;
    expect(broadPort.yawGroup.rotation.z).toBeCloseTo(0.25, 6);
    expect(broadPort.elevGroup.rotation.y).toBeCloseTo(-0.8, 6);

    mesh.updateMatrixWorld(true);
    const muzzleLocal = getNebulonTurretMuzzleLocal(fwdDorsal);
    const tipWorld = new THREE.Vector3(NEBULON_TURRET_BARRELS.nebulon.length, 0, 0).applyMatrix4(
      fwdDorsal.elevGroup.matrixWorld
    );
    expect(muzzleLocal.distanceTo(tipWorld)).toBeLessThan(1e-4);
  });
});

describe('Nebulon-B Frigate syncShips3D animations', () => {
  it('animates the 4 laser turrets from ship.weapons.turrets and keeps the fixed chin railgun at rest', () => {
    const renderer = new SpaceRenderer(headlessCanvas());
    const poses = [
      { id: 'laser_fwd_dorsal', yaw: 0.35, elev: 0.2 },
      { id: 'laser_fwd_ventral', yaw: -0.4, elev: 0.15 },
      { id: 'laser_broadside_port', yaw: 0.5, elev: 0.7 },
      { id: 'laser_broadside_stbd', yaw: -0.5, elev: 0.65 },
    ];
    renderer.syncShips3D(
      {
        alpha: makeNebulonShip({
          weapons: {
            railgunAngle: 1.2,
            railgunPitch: -0.3,
            turrets: poses,
          },
        }),
      },
      {},
      0.016
    );

    const mesh = renderer.shipMeshes.get('alpha');
    expect(mesh.railgunGroup.rotation.x).toBe(0);
    expect(mesh.railgunGroup.rotation.y).toBe(0);
    expect(mesh.railgunGroup.rotation.z).toBe(0);

    for (const p of poses) {
      const t = mesh.nebulonTurrets[p.id];
      expect(t.yawGroup.rotation.z).toBeCloseTo(-p.yaw, 6);
      expect(t.elevGroup.rotation.y).toBeCloseTo(-p.elev, 6);
    }
  });

  it('tracks incoming enemy torpedoes within 1200m with the 4 flak PD turrets while ignoring friendly torpedoes', () => {
    const renderer = new SpaceRenderer(headlessCanvas());
    const ship = makeNebulonShip();
    renderer.syncShips3D({ alpha: ship }, { projectiles: [] }, 0.016);
    const mesh = renderer.shipMeshes.get('alpha');

    // Capture initial neutral/forward PDC rotations
    const initialRotations = mesh.nebulonPdcs.map((p) => ({
      az: p.azimuthGroup.rotation.z,
      el: p.elevGroup.rotation.y,
    }));

    // Friendly torpedo nearby (should be ignored) and enemy torpedo broadside starboard (+Y physics, +Z elevated)
    const projectiles = [
      { id: 'friendly_t', type: 'torpedo', shooterId: 'alpha', pos: { x: 0, y: -300, z: 0 } },
      { id: 'enemy_t', type: 'torpedo', shooterId: 'omega', pos: { x: 0, y: 400, z: 300 } },
    ];

    for (let i = 0; i < 20; i++) {
      renderer.syncShips3D({ alpha: ship }, { projectiles }, 0.05);
    }

    // At least the dorsal and starboard PDCs (in-hemisphere for +Y/+Z enemy torpedo) must slew off initial pose toward it
    const movedCount = mesh.nebulonPdcs.filter((p, idx) => (
      Math.abs(p.azimuthGroup.rotation.z - initialRotations[idx].az) > 0.1 ||
      Math.abs(p.elevGroup.rotation.y - initialRotations[idx].el) > 0.1
    )).length;
    expect(movedCount).toBeGreaterThanOrEqual(2);

    // Specifically, flak_stbd (normal [0, 1, 0]) points out along +Y toward the +Y/+Z torpedo: elevGroup elevates toward +Z
    const stbdPdc = mesh.nebulonPdcs.find((p) => p.id === 'flak_stbd');
    expect(stbdPdc).toBeDefined();
    expect(Math.abs(stbdPdc.elevGroup.rotation.y)).toBeGreaterThan(0.2);
  });
});
