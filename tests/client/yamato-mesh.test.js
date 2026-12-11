/**
 * Yamato dreadnought renderer model: decoding, turrets, flak, fixed main gun, and the
 * guarantee that corvette / frigate meshes are unchanged.
 */

import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { YAMATO_MODEL } from '../../public/js/yamato-model-data.js';
import {
  DREADNOUGHT_SCALE,
  DREADNOUGHT_SHIELD_CAPSULE,
  DREADNOUGHT_TURRET_BARRELS,
  DREADNOUGHT_TORPEDO_TUBES,
} from '../../public/js/dreadnought-spec.js';
import {
  decodeYamatoMesh,
  getYamatoHullGeometry,
  getYamatoHouseGeometry,
  getYamatoBarrelGeometry,
  getYamatoFlakGeometry,
  getYamatoTurretMuzzleLocal,
  buildYamatoTorpedoTubes,
  sampleYamatoHull,
} from '../../public/js/yamato-mesh.js';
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

const D2R = Math.PI / 180;

function makeDreadnoughtShip(extra = {}) {
  return {
    team: 'alpha',
    hullClass: 'dreadnought',
    pos: { x: 0, y: 0, z: 0 },
    angle: 0,
    pitch: 0,
    rollAngle: 0,
    shields: {
      hp: { fore: 260, aft: 260, port: 260, starboard: 260 },
      maxHp: { fore: 260, aft: 260, port: 260, starboard: 260 },
    },
    ...extra,
  };
}

/** Ship-local three-frame barrel tip of a turret after syncShips3D. */
function barrelTip(mesh, id) {
  mesh.updateMatrixWorld(true);
  const t = mesh.yamatoTurrets[id];
  const length = YAMATO_MODEL.templates[t.def.type].barrels.length;
  return new THREE.Vector3(length, 0, 0).applyMatrix4(t.elevGroup.matrixWorld);
}

describe('Yamato mesh decoding', () => {
  it('decodes the hull with the documented vertex and triangle counts', () => {
    const geo = getYamatoHullGeometry();
    expect(geo.attributes.position.count).toBe(YAMATO_MODEL.hull.vertexCount);
    expect(geo.index.count / 3).toBe(YAMATO_MODEL.hull.triangleCount);
    expect(geo.attributes.color.count).toBe(YAMATO_MODEL.hull.vertexCount);
  });

  it('keeps hull positions inside the model bounds, colours in 0..1 and indices valid', () => {
    const geo = getYamatoHullGeometry();
    const pos = geo.attributes.position;
    const b = YAMATO_MODEL.bounds;
    let inside = true;
    for (let i = 0; i < pos.count; i++) {
      for (let a = 0; a < 3; a++) {
        const v = pos.array[i * 3 + a];
        if (!(v >= b.min[a] - 0.1 && v <= b.max[a] + 0.1)) inside = false;
      }
    }
    expect(inside).toBe(true);

    let colorsOk = true;
    for (const v of geo.attributes.color.array) if (!(v >= 0 && v <= 1)) colorsOk = false;
    expect(colorsOk).toBe(true);

    let indicesOk = true;
    for (const v of geo.index.array) if (!(v < YAMATO_MODEL.hull.vertexCount)) indicesOk = false;
    expect(indicesOk).toBe(true);
  });

  it('decodes both turret house templates and shares cached geometries', () => {
    for (const type of ['main', 'secondary']) {
      const g = getYamatoHouseGeometry(type);
      expect(g.attributes.position.count).toBe(YAMATO_MODEL.templates[type].house.vertexCount);
      expect(g.index.count / 3).toBe(YAMATO_MODEL.templates[type].house.triangleCount);
      expect(getYamatoHouseGeometry(type) === g).toBe(true);
      expect(getYamatoBarrelGeometry(type) === getYamatoBarrelGeometry(type)).toBe(true);
    }
    expect(getYamatoHullGeometry() === getYamatoHullGeometry()).toBe(true);
    expect(decodeYamatoMesh(YAMATO_MODEL.hull) === getYamatoHullGeometry()).toBe(false);
    expect(getYamatoFlakGeometry().index.count / 3).toBeLessThan(100);
  });

  it('samples a hull cross-section that reaches the beam and the bridge tower', () => {
    const mid = sampleYamatoHull(0);
    expect(mid.halfWidth).toBeGreaterThan(5);
    expect(mid.top).toBeGreaterThan(5);
    expect(sampleYamatoHull(-13).top).toBeGreaterThan(25);
    expect(sampleYamatoHull(60).halfWidth).toBeLessThan(mid.halfWidth + 1e-6);
  });
});

describe('dreadnought mesh (createShipMesh3D)', () => {
  it('builds the Yamato hull, five turrets, a 30-instance flak mesh and the contract hooks under hullRollGroup', () => {
    const renderer = new SpaceRenderer(headlessCanvas());
    const mesh = renderer.createShipMesh3D('dreadnought', 'alpha');

    const hull = mesh.hullRollGroup.children.find((c) => c.name === 'hull');
    // Compare by content, not identity: vitest on Windows can load a module twice (test import vs renderer import).
    expect(hull.geometry.attributes.position.count).toBe(YAMATO_MODEL.hull.vertexCount);
    expect(hull.geometry.index.count / 3).toBe(YAMATO_MODEL.hull.triangleCount);
    expect(hull.material.vertexColors).toBe(true);

    expect(Object.keys(mesh.yamatoTurrets).length).toBe(5);
    for (const [id, t] of Object.entries(mesh.yamatoTurrets)) {
      const specB = DREADNOUGHT_TURRET_BARRELS[t.def.type];
      expect(t.def.id).toBe(id);
      expect(t.yawGroup.parent).toBe(mesh.hullRollGroup);
      expect(t.elevGroup.parent).toBe(t.yawGroup);
      expect(t.barrelLength).toBeCloseTo(specB.length, 6);
      expect(t.barrelOffsets).toEqual(specB.offsets);
      expect(t.muzzleLocal).toBeInstanceOf(THREE.Vector3);
      expect(t.muzzleLocal.x).toBeCloseTo(specB.length, 6);
      expect(t.elevGroup.userData.muzzleLocal.x).toBeCloseTo(specB.length, 6);
    }

    // Bow torpedo shutter apertures at DREADNOUGHT_TORPEDO_TUBES with all geometry at x <= 167
    const yamatoTorps = buildYamatoTorpedoTubes(
      new THREE.MeshBasicMaterial(),
      new THREE.MeshBasicMaterial()
    );
    expect(yamatoTorps.children).toHaveLength(DREADNOUGHT_TORPEDO_TUBES.tubes.length);
    yamatoTorps.updateMatrixWorld(true);
    for (let i = 0; i < DREADNOUGHT_TORPEDO_TUBES.tubes.length; i++) {
      const spec = DREADNOUGHT_TORPEDO_TUBES.tubes[i];
      const port = yamatoTorps.children[i];
      expect(port.position.x).toBeCloseTo(spec.x, 5);
      expect(port.position.y).toBeCloseTo(-spec.y, 5);
      expect(port.position.z).toBeCloseTo(spec.z, 5);
      const box = new THREE.Box3().setFromObject(port);
      expect(box.max.x).toBeLessThanOrEqual(spec.x + 1e-6);
    }
    const flak = mesh.hullRollGroup.children.find((c) => c.isInstancedMesh);
    expect(flak.count).toBe(30);
    expect(mesh.userData.flakMounts.length).toBe(30);

    expect(mesh.shieldGroup.parent).toBe(mesh.hullRollGroup);
    expect(mesh.rcsPods.size).toBe(10);
    expect(mesh.gimbalPivotGroup.position.x).toBeCloseTo(YAMATO_MODEL.engineNozzle.pos[0], 3);
    expect(mesh.railgunGroup.position.x).toBeCloseTo(YAMATO_MODEL.mainGunMuzzle.pos[0], 3);
    expect(mesh.userData.hullGlowMaterials.some((e) => e.mat === hull.material)).toBe(true);
    expect(mesh.dampeningAuraMesh.parent).toBe(mesh);
    expect(mesh.turretGroup).toBeDefined();
    expect(mesh.barrelRecoilGroup).toBeDefined();
  });

  it('places flak guns outward: port mounts at +Y, starboard at -Y', () => {
    const renderer = new SpaceRenderer(headlessCanvas());
    const mesh = renderer.createShipMesh3D('dreadnought', 'omega');
    const flak = mesh.hullRollGroup.children.find((c) => c.isInstancedMesh);
    const m = new THREE.Matrix4();
    const up = new THREE.Vector3(0, 1, 0);
    YAMATO_MODEL.flakMounts.forEach((f, i) => {
      flak.getMatrixAt(i, m);
      const pos = new THREE.Vector3().setFromMatrixPosition(m);
      expect(Math.abs(pos.x - f.pos[0]) < 1e-4 && Math.abs(pos.y - f.pos[1]) < 1e-4).toBe(true);
      const dir = up.clone().transformDirection(m);
      expect(dir.y * (f.side === 'port' ? 1 : -1)).toBeGreaterThan(0.99);
    });
  });

  it('rests with fore turrets at the bow, aft turrets at the stern and barrels level', () => {
    const renderer = new SpaceRenderer(headlessCanvas());
    const mesh = renderer.createShipMesh3D('dreadnought', 'alpha');
    mesh.updateMatrixWorld(true);
    for (const id of ['laser_f1', 'laser_f2', 'laser_f3']) {
      const t = mesh.yamatoTurrets[id];
      const tip = barrelTip(mesh, id);
      expect(tip.x).toBeGreaterThan(t.def.pivot[0] + 5);
      expect(Math.abs(tip.z - (t.def.pivot[2] + YAMATO_MODEL.templates[t.def.type].barrels.trunnion[2])) < 1e-3).toBe(true);
    }
    for (const id of ['laser_a1', 'laser_a2']) {
      const t = mesh.yamatoTurrets[id];
      expect(barrelTip(mesh, id).x).toBeLessThan(t.def.pivot[0] - 5);
    }
  });

  it('raises the muzzle for positive elevation and swings it toward starboard (-Y in three) for positive yaw', () => {
    const renderer = new SpaceRenderer(headlessCanvas());
    renderer.syncShips3D({ alpha: makeDreadnoughtShip() }, {}, 0.016);
    const mesh = renderer.shipMeshes.get('alpha');
    const restTip = barrelTip(mesh, 'laser_f1');

    renderer.syncShips3D({ alpha: makeDreadnoughtShip({ weapons: { turrets: [{ id: 'laser_f1', yaw: 0, elev: 30 * D2R }] } }) }, {}, 0.016);
    const raised = barrelTip(mesh, 'laser_f1');
    expect(raised.z).toBeGreaterThan(restTip.z + 3);
    expect(raised.x).toBeLessThan(restTip.x);

    renderer.syncShips3D({ alpha: makeDreadnoughtShip({ weapons: { turrets: [{ id: 'laser_f1', yaw: 30 * D2R, elev: 0 }] } }) }, {}, 0.016);
    const yawed = barrelTip(mesh, 'laser_f1');
    expect(yawed.y).toBeLessThan(restTip.y - 3);

    renderer.syncShips3D({ alpha: makeDreadnoughtShip({ weapons: { turrets: [{ id: 'laser_f1', yaw: -30 * D2R, elev: 0 }] } }) }, {}, 0.016);
    expect(barrelTip(mesh, 'laser_f1').y).toBeGreaterThan(restTip.y + 3);

    // aft turret at yaw = pi (rest) points astern; yaw pi - 30deg swings toward starboard side too
    renderer.syncShips3D({ alpha: makeDreadnoughtShip({ weapons: { turrets: [{ id: 'laser_a1', yaw: Math.PI - 30 * D2R, elev: 0 }] } }) }, {}, 0.016);
    expect(barrelTip(mesh, 'laser_a1').y).toBeLessThan(mesh.yamatoTurrets.laser_a1.def.pivot[1] - 1);

    // muzzle helper agrees with the matrix-world tip (ship-local, ship at the origin)
    mesh.updateMatrixWorld(true);
    const local = getYamatoTurretMuzzleLocal(mesh.yamatoTurrets.laser_f1);
    expect(local.distanceTo(barrelTip(mesh, 'laser_f1')) < 1e-3).toBe(true);
  });

  it('missing weapons.turrets keeps the rest pose', () => {
    const renderer = new SpaceRenderer(headlessCanvas());
    renderer.syncShips3D({ alpha: makeDreadnoughtShip() }, {}, 0.016);
    const mesh = renderer.shipMeshes.get('alpha');
    for (const t of Object.values(mesh.yamatoTurrets)) {
      expect(t.yawGroup.rotation.z).toBeCloseTo(t.def.restYaw, 6);
      expect(t.elevGroup.rotation.y).toBeCloseTo(0, 6);
    }
  });

  it('never rotates the fixed main gun, whatever the railgun angles say', () => {
    const renderer = new SpaceRenderer(headlessCanvas());
    const ship = makeDreadnoughtShip({
      angle: 0.2,
      pitch: 0.1,
      weapons: { railgunAngle: 1.3, railgunPitch: -0.4, turretAngle: 2.0 },
    });
    renderer.syncShips3D({ alpha: ship }, {}, 0.016);
    const mesh = renderer.shipMeshes.get('alpha');
    expect(mesh.railgunGroup.rotation.x).toBe(0);
    expect(mesh.railgunGroup.rotation.y).toBe(0);
    expect(mesh.railgunGroup.rotation.z).toBe(0);
  });

  it('hides the Yamato parts in own-ship POV (shield stays visible) and shows them from outside', () => {
    const renderer = new SpaceRenderer(headlessCanvas());
    renderer.syncShips3D({ alpha: makeDreadnoughtShip() }, { cameraMode: 'helm_pov', myShipTeam: 'alpha' }, 0.016);
    const mesh = renderer.shipMeshes.get('alpha');
    for (const child of mesh.hullRollGroup.children) {
      expect(child.visible).toBe(child === mesh.shieldGroup);
    }
    renderer.syncShips3D({ alpha: makeDreadnoughtShip() }, { cameraMode: 'spectator', myShipTeam: 'alpha' }, 0.016);
    const hull = mesh.hullRollGroup.children.find((c) => c.name === 'hull');
    expect(hull.visible).toBe(true);
    expect(mesh.yamatoTurrets.laser_f1.yawGroup.visible).toBe(true);
  });

  it('puts the dreadnought helm and weapons eye on the bridge command deck, inside the capsule shield', () => {
    const renderer = new SpaceRenderer(headlessCanvas());
    const ship = { hullClass: 'dreadnought', pos: { x: 0, y: 0, z: 0 }, angle: 0, pitch: 0, rollAngle: 0 };
    renderer.updateHelmCamera3D(ship);
    const helm = renderer.camera3d.position;
    expect(helm.x).toBeCloseTo(-6.5 * DREADNOUGHT_SCALE, 3);
    expect(helm.z).toBeCloseTo(19.5 * DREADNOUGHT_SCALE, 3);
    // Capsule axis runs along body X, so the distance from the axis is hypot(y, z).
    expect(Math.hypot(helm.y, helm.z)).toBeLessThan(DREADNOUGHT_SHIELD_CAPSULE.radius);
    renderer.updateWeaponsCamera3D(ship, 0, 0, 1);
    const weapons = renderer.camera3d.position;
    expect(weapons.x).toBeCloseTo(-9 * DREADNOUGHT_SCALE, 3);
    expect(weapons.z).toBeCloseTo(20.8 * DREADNOUGHT_SCALE, 3);
    expect(Math.hypot(weapons.y, weapons.z)).toBeLessThan(DREADNOUGHT_SHIELD_CAPSULE.radius);
  });

  it('draws the 2D fallback dreadnought without throwing (capsule shield, turrets, plume)', () => {
    const calls = [];
    const ctx = new Proxy({}, {
      get: (_t, prop) => {
        if (prop === 'createLinearGradient' || prop === 'createRadialGradient') return () => ({ addColorStop() {} });
        return (...args) => { calls.push([prop, args]); };
      },
      set: () => true,
    });
    const renderer = new SpaceRenderer(headlessCanvas());
    const ship = makeDreadnoughtShip({ mainDrive: { throttle: 1 }, weapons: { turrets: [{ id: 'laser_f1', yaw: 0.2, elev: 0 }] } });
    renderer.drawHexagonalShields(ctx, ship, 'dreadnought', '#38bdf8');
    renderer.drawArticulatedTurrets(ctx, ship, 'dreadnought');
    renderer.drawHullPlates(ctx, ship, 'dreadnought', '#38bdf8');
    renderer.drawMainDrivePlume(ctx, ship, 'dreadnought');
    expect(calls.length).toBeGreaterThan(20);
  });
});

describe('frigate builds the Nebulon-B mesh cleanly without affecting Yamato', () => {
  it('frigate: builds the Nebulon-B hull, turrets, PDCs, fixed chin railgun, and compatibility hooks', () => {
    const renderer = new SpaceRenderer(headlessCanvas());
    const mesh = renderer.createShipMesh3D('frigate', 'alpha');
    const names = mesh.hullRollGroup.children.map((c) => `${c.type}:${c.name}:${c.children.length}`);
    expect(names.includes('Group:shieldGroup:4')).toBe(true);
    expect(names.includes('Mesh:hull:0')).toBe(true);
    expect(names.includes('Group:turretGroup:1')).toBe(true);
    expect(names.includes('Group:railgunGroup:8')).toBe(true);
    expect(names.filter((n) => n.startsWith('Group:rcsPod_')).length).toBe(10);
    expect(mesh.yamatoTurrets).toBeUndefined();
    expect(mesh.userData.flakMounts).toBeUndefined();
    expect(mesh.userData.fixedMainGun).toBe(true);
    expect(mesh.turretGroup.visible).toBe(false);
    expect(mesh.railgunGroup.children.length).toBeGreaterThanOrEqual(7);
    expect(Object.keys(mesh.nebulonTurrets)).toHaveLength(4);
    expect(mesh.nebulonPdcs).toHaveLength(4);
    expect(mesh.rcsPods.size).toBe(10);
    expect(mesh.hullRollGroup.children.find((c) => c.isInstancedMesh && c.name !== 'hullScarsInstanced')).toBeUndefined();
    const hull = mesh.hullRollGroup.children.find((c) => c.name === 'hull');
    expect(hull.material.map).toBeNull();
    expect(hull.material.vertexColors).toBe(true);
    expect(mesh.userData.hullGlowMaterials.length).toBe(3);

    // Yamato dreadnought remains intact
    const dread = renderer.createShipMesh3D('dreadnought', 'omega');
    expect(Object.keys(dread.yamatoTurrets)).toHaveLength(5);
    expect(dread.nebulonTurrets).toBeUndefined();
    expect(dread.userData.flakMounts).toHaveLength(30);
  });

  it('frigate: fixed chin railgun stays at (0,0,0) and Nebulon-B turrets track weapons.turrets', () => {
    const renderer = new SpaceRenderer(headlessCanvas());
    const ship = {
      team: 'alpha', hullClass: 'frigate', pos: { x: 0, y: 0, z: 0 }, angle: 0, pitch: 0,
      weapons: {
        railgunAngle: 0.5,
        railgunPitch: 0.2,
        turretAngle: -0.3,
        turrets: [{ id: 'laser_fwd_dorsal', yaw: 0.4, elev: 0.25 }],
      },
    };
    renderer.syncShips3D({ alpha: ship }, {}, 0.016);
    const mesh = renderer.shipMeshes.get('alpha');
    expect(mesh.railgunGroup.rotation.x).toBe(0);
    expect(mesh.railgunGroup.rotation.y).toBe(0);
    expect(mesh.railgunGroup.rotation.z).toBe(0);
    expect(mesh.nebulonTurrets.laser_fwd_dorsal.yawGroup.rotation.z).toBeCloseTo(-0.4, 6);
    expect(mesh.nebulonTurrets.laser_fwd_dorsal.elevGroup.rotation.y).toBeCloseTo(-0.25, 6);
  });
});

describe('dreadnought visual turret upgrade', () => {
  it('all 5 turrets have 3-stage triple barrels, barbettes, high-contrast materials, and muzzle tips', () => {
    const renderer = new SpaceRenderer(headlessCanvas());
    const mesh = renderer.createShipMesh3D('dreadnought', 'alpha');
    const decagonYFactor = Math.sin((2 * Math.PI) / 5);
    const S = DREADNOUGHT_SCALE;
    const expected = {
      laser_f1: { length: 8.844 * S, outerOff: 1.257 * S, rBreech: 0.48 * S },
      laser_f2: { length: 8.844 * S, outerOff: 1.257 * S, rBreech: 0.48 * S },
      laser_f3: { length: 5.057 * S, outerOff: 0.838 * S, rBreech: 0.33 * S },
      laser_a1: { length: 5.057 * S, outerOff: 0.838 * S, rBreech: 0.33 * S },
      laser_a2: { length: 8.844 * S, outerOff: 1.257 * S, rBreech: 0.48 * S },
    };

    for (const [id, spec] of Object.entries(expected)) {
      const t = mesh.yamatoTurrets[id];
      expect(t).toBeDefined();
      expect(t.yawGroup.children[0].name).toBe(`yamatoHouse_${id}`);
      const barbette = t.yawGroup.getObjectByName(`yamatoBarbette_${id}`);
      expect(barbette).toBeDefined();
      expect(barbette.geometry.getAttribute('color')).toBeDefined();

      const barrels = t.elevGroup.children[0];
      expect(barrels.name).toBe(`yamatoBarrels_${id}`);
      barrels.geometry.computeBoundingBox();
      const bb = barrels.geometry.boundingBox;
      expect(bb.min.x).toBeCloseTo(0, 2);
      expect(bb.max.x).toBeCloseTo(spec.length, 2);
      expect(bb.max.y - bb.min.y).toBeCloseTo(2 * (spec.outerOff + spec.rBreech * decagonYFactor), 2);
      // Barrels never overlap their neighbor (gap stays strictly positive)
      expect(spec.rBreech * 2).toBeLessThan(spec.outerOff);

      expect(barrels.material.metalness).toBeLessThanOrEqual(0.35);
      expect(barrels.material.emissiveIntensity).toBeGreaterThan(0);
      expect(barrels.material.emissive.getHex()).toBeGreaterThan(0);

      const muzzleTips = t.elevGroup.getObjectByName(`yamatoMuzzleTips_${id}`);
      expect(muzzleTips).toBeDefined();
      expect(muzzleTips.material.isMeshBasicMaterial).toBe(true);
      muzzleTips.geometry.computeBoundingBox();
      expect(muzzleTips.geometry.boundingBox.max.x).toBeCloseTo(spec.length, 2);
    }
  });
});
