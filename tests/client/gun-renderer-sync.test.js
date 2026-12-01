/**
 * BROADSIDE HYPERION — Slice 4: Gun Pointing Sync, Muzzle Spawns & Arc Gating Tests
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import * as THREE from 'three';
import { SpaceRenderer } from '../../public/js/renderer.js';
import { SnapshotInterpolator, TICK_MS } from '../../public/js/snapshot-interpolator.js';
import {
  isTargetInForwardTorpedoArc,
  checkFlakBearing,
} from '../../public/js/gunnery-targeting.js';
import { WeaponsController } from '../../public/js/controls-weapons.js';
import { CORVETTE_TORPEDO_TUBES, CORVETTE_FIXED_RAILGUN } from '../../public/js/corvette-spec.js';
import { FRIGATE_TORPEDO_TUBES, FRIGATE_FIXED_RAILGUN } from '../../public/js/frigate-spec.js';
import { DREADNOUGHT_TORPEDO_TUBES } from '../../public/js/dreadnought-spec.js';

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

function makeRenderer() {
  return new SpaceRenderer(headlessCanvas());
}

function activeSlots(renderer) {
  return (renderer.muzzleFlashes || []).filter((s) => s.active);
}

function makeEl(tag = 'div', id = '') {
  const classes = new Set();
  const listeners = new Map();
  const children = [];
  let _innerHTML = '';
  const el = {
    tagName: tag.toUpperCase(),
    id,
    type: 'button',
    textContent: '',
    disabled: false,
    dataset: {},
    style: {},
    children,
    classList: {
      add: (...cs) => cs.forEach((c) => classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      contains: (c) => classes.has(c),
    },
    appendChild(child) {
      children.push(child);
      child.parentNode = el;
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    removeEventListener(ev, fn) {
      const arr = listeners.get(ev);
      if (arr) {
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      }
    },
    get innerHTML() { return _innerHTML; },
    set innerHTML(val) {
      _innerHTML = String(val);
      if (val === '') children.length = 0;
    },
  };
  return el;
}

describe('Slice 4: Renderer Gun Sync, Torpedo Tubes & Muzzle Spawns', () => {
  it('mounts torpedoTubesGroup inside hullRollGroup for corvette, frigate, and dreadnought', () => {
    const renderer = makeRenderer();

    const corv = renderer.createShipMesh3D('corvette', 'alpha');
    expect(corv.torpedoTubesGroup).toBeDefined();
    expect(corv.torpedoTubesGroup.parent).toBe(corv.hullRollGroup);
    expect(corv.torpedoTubesGroup.children).toHaveLength(CORVETTE_TORPEDO_TUBES.tubes.length);

    const frig = renderer.createShipMesh3D('frigate', 'alpha');
    expect(frig.torpedoTubesGroup).toBeDefined();
    expect(frig.torpedoTubesGroup.parent).toBe(frig.hullRollGroup);
    expect(frig.torpedoTubesGroup.children).toHaveLength(FRIGATE_TORPEDO_TUBES.tubes.length);

    const dread = renderer.createShipMesh3D('dreadnought', 'omega');
    expect(dread.torpedoTubesGroup).toBeDefined();
    expect(dread.torpedoTubesGroup.parent).toBe(dread.hullRollGroup);
    expect(dread.torpedoTubesGroup.children).toHaveLength(DREADNOUGHT_TORPEDO_TUBES.tubes.length);
  });

  it('syncShips3D applies authoritative ship.weapons.pdcs poses and falls back cleanly when pdcs is absent', () => {
    const renderer = makeRenderer();
    const corvShip = {
      id: 'alpha',
      team: 'alpha',
      hullClass: 'corvette',
      pos: { x: 0, y: 0, z: 0 },
      angle: 0,
      pitch: 0,
      rollAngle: 0,
      weapons: {
        pdcs: [
          { id: 'pdc_dorsal_aft', yaw: 1.15, elev: 0.65, inArc: true },
          { id: 'pdc_port_mid', yaw: -0.75, elev: 0.42, inArc: true },
        ],
      },
    };
    renderer.syncShips3D({ alpha: corvShip }, { projectiles: [] }, 0.016);
    const mesh = renderer.shipMeshes.get('alpha');
    const dorsalAft = mesh.pdcTurrets.find((p) => p.id === 'pdc_dorsal_aft');
    const portMid = mesh.pdcTurrets.find((p) => p.id === 'pdc_port_mid');
    expect(dorsalAft.azimuthGroup.rotation.z).toBeCloseTo(-1.15, 6);
    expect(dorsalAft.elevGroup.rotation.y).toBeCloseTo(-0.65, 6);
    expect(portMid.azimuthGroup.rotation.z).toBeCloseTo(0.75, 6);
    expect(portMid.elevGroup.rotation.y).toBeCloseTo(-0.42, 6);

    // Fallback: when ship.weapons.pdcs is absent, nearest-torpedo client tracking still works
    const fallbackShip = {
      id: 'omega',
      team: 'omega',
      hullClass: 'frigate',
      pos: { x: 0, y: 0, z: 0 },
      angle: 0,
      pitch: 0,
      rollAngle: 0,
      weapons: {},
    };
    const projectiles = [{ id: 'torp_1', type: 'torpedo', shooterId: 'alpha', pos: { x: 0, y: 400, z: 250 } }];
    for (let i = 0; i < 20; i++) {
      renderer.syncShips3D({ omega: fallbackShip }, { projectiles }, 0.05);
    }
    const fMesh = renderer.shipMeshes.get('omega');
    const stbd = fMesh.pdcTurrets.find((p) => p.id === 'flak_stbd');
    expect(Math.abs(stbd.elevGroup.rotation.y)).toBeGreaterThan(0.2);
  });

  it('spawnFlakMountMuzzleFlashes flashes ONLY ev.pdcIds when provided, 0 when empty, all when omitted, and spawns tracer streaks with pdcMuzzles + targetPos', () => {
    const renderer = makeRenderer();
    const mesh = renderer.createShipMesh3D('corvette', 'alpha');
    mesh.position.set(10, -20, 5);
    mesh.updateMatrixWorld(true);
    renderer.shipMeshes.set('alpha', mesh);

    // 1. Only specified pdcIds flash
    const evSubset = {
      type: 'flak_burst',
      shipId: 'alpha',
      pos: { x: 10, y: 20, z: 5 },
      pdcIds: ['pdc_dorsal_aft', 'pdc_stbd_mid'],
      pdcMuzzles: [
        { id: 'pdc_dorsal_aft', pos: { x: 2, y: 20, z: 10 }, aimDir: { x: 0, y: 1, z: 0 } },
        { id: 'pdc_stbd_mid', pos: { x: 11, y: 26, z: 5 }, aimDir: { x: 0, y: 1, z: 0 } },
      ],
      targetPos: { x: 10, y: 160, z: 30 },
    };
    renderer.syncParticles3D([evSubset], 0.016, false, null);
    const activeSubset = activeSlots(renderer);
    expect(activeSubset).toHaveLength(2);
    const expectedTips = ['pdc_dorsal_aft', 'pdc_stbd_mid'].map((id) => {
      const pdc = mesh.pdcTurrets.find((p) => p.id === id);
      return pdc.elevGroup.localToWorld(pdc.barrelTipLocal.clone());
    });
    for (const s of activeSubset) {
      expect(expectedTips.some((e) => e.distanceTo(s.mesh.position) < 1e-4)).toBe(true);
    }
    // Tracer sparks headed toward targetPos (three-frame (10, -160, 30)) were emitted
    const tracers = renderer.particles3D.filter((p) => Math.hypot(p.vx, p.vy, p.vz) > 400 && p.maxLife < 0.25);
    expect(tracers.length).toBe(2);
    expect(tracers[0].vy).toBeLessThan(-300);

    // 2. Empty pdcIds array flashes 0 mounts
    renderer.clearEffects3D();
    const originsEmpty = renderer.spawnFlakMountMuzzleFlashes({
      type: 'flak_burst',
      shipId: 'alpha',
      pdcIds: [],
    });
    expect(originsEmpty).toEqual([]);
    expect(activeSlots(renderer)).toHaveLength(0);

    // 3. Omitted pdcIds flashes all 6 mounts (legacy compat)
    renderer.clearEffects3D();
    const originsAll = renderer.spawnFlakMountMuzzleFlashes({
      type: 'flak_burst',
      shipId: 'alpha',
    });
    expect(originsAll).toHaveLength(6);
    expect(activeSlots(renderer)).toHaveLength(6);
  });

  it('spawnTurretMuzzleFlashes uses elevGroup.matrixWorld barrel tips for rolled/pitched/elevated Yamato', () => {
    const renderer = makeRenderer();
    const mesh = renderer.createShipMesh3D('dreadnought', 'alpha');
    mesh.position.set(100, -40, 20);
    mesh.rotation.order = 'ZYX';
    mesh.rotation.set(0, -0.25, -0.5);
    mesh.hullRollGroup.rotation.x = 0.6;
    const f1 = mesh.yamatoTurrets.laser_f1;
    f1.yawGroup.rotation.z = -0.4;
    f1.elevGroup.rotation.y = -0.7;
    mesh.updateMatrixWorld(true);
    renderer.shipMeshes.set('alpha', mesh);

    const expectedWorld = f1.barrelOffsets.map((off) =>
      new THREE.Vector3(f1.muzzleLocal.x, off, f1.muzzleLocal.z).applyMatrix4(f1.elevGroup.matrixWorld)
    );

    const started = renderer.spawnTurretMuzzleFlashes({
      type: 'laser_fired',
      shipId: 'alpha',
      turrets: [{ id: 'laser_f1', pos: { x: 0, y: 0, z: 0 }, aimAngle: 0, aimPitch: 0 }],
    });
    expect(started).toBe(3);
    const active = activeSlots(renderer);
    expect(active).toHaveLength(3);
    for (const e of expectedWorld) {
      expect(active.some((s) => s.mesh.position.distanceTo(e) < 1e-4)).toBe(true);
    }
  });

  it('spawns cyan flash + sparks at railgun barrelTipLocal (or ev.muzzlePos fallback) and amber flash at torpedo tubePos', () => {
    const renderer = makeRenderer();

    // 1. Corvette with mesh -> uses mesh.railgunGroup.barrelTipLocal
    const corv = renderer.createShipMesh3D('corvette', 'alpha');
    corv.position.set(50, -30, 10);
    corv.rotation.order = 'ZYX';
    corv.rotation.set(0, -0.1, -0.3);
    corv.hullRollGroup.rotation.x = 0.4;
    corv.updateMatrixWorld(true);
    renderer.shipMeshes.set('alpha', corv);

    const expectedTip = corv.railgunGroup.barrelTipLocal.clone().applyMatrix4(corv.railgunGroup.matrixWorld);
    const rgEv = {
      type: 'railgun_fired',
      shipId: 'alpha',
      pos: { x: 50, y: 30, z: 10 },
      muzzlePos: { x: 0, y: 0, z: 0 },
      aimAngle: 0.3,
      aimPitch: 0.1,
    };
    renderer.syncParticles3D([rgEv], 0.016, false, null);
    let active = activeSlots(renderer);
    expect(active).toHaveLength(1);
    expect(active[0].mesh.position.distanceTo(expectedTip) < 1e-4).toBe(true);
    expect(active[0].mesh.material.uniforms.uTint.value.getHex()).toBe(0x38bdf8);
    expect(renderer.particles3D.length).toBeGreaterThanOrEqual(2);

    // 2. Fallback without mesh -> uses ev.muzzlePos (y flipped from physics to three)
    renderer.clearEffects3D();
    renderer.shipMeshes.delete('omega');
    const rgFallbackEv = {
      type: 'railgun_fired',
      shipId: 'omega',
      pos: { x: 100, y: 20, z: 0 },
      muzzlePos: { x: FRIGATE_FIXED_RAILGUN.muzzleX, y: 25, z: -57.75 },
      aimAngle: 0,
      aimPitch: 0,
    };
    renderer.syncParticles3D([rgFallbackEv], 0.016, false, null);
    active = activeSlots(renderer);
    expect(active).toHaveLength(1);
    expect(active[0].mesh.position.x).toBeCloseTo(FRIGATE_FIXED_RAILGUN.muzzleX, 4);
    expect(active[0].mesh.position.y).toBeCloseTo(-25, 4);
    expect(active[0].mesh.position.z).toBeCloseTo(-57.75, 4);

    // 3. Torpedo launch with tubePos -> amber muzzle flash at tubePos (y flipped)
    renderer.clearEffects3D();
    const torpEv = {
      type: 'torpedo_launched',
      shipId: 'alpha',
      tubePos: { x: CORVETTE_TORPEDO_TUBES.tubes[0].x, y: -15, z: 4 },
    };
    renderer.syncParticles3D([torpEv], 0.016, false, null);
    active = activeSlots(renderer);
    expect(active).toHaveLength(1);
    expect(active[0].mesh.position.x).toBeCloseTo(CORVETTE_TORPEDO_TUBES.tubes[0].x, 4);
    expect(active[0].mesh.position.y).toBeCloseTo(15, 4);
    expect(active[0].mesh.position.z).toBeCloseTo(4, 4);
    expect(active[0].mesh.material.uniforms.uTint.value.getHex()).toBe(0xfbbf24);

    // 4. mainGun railgun_fired does NOT spawn standard railgun muzzle flash
    renderer.clearEffects3D();
    renderer.syncParticles3D([{ type: 'railgun_fired', shipId: 'alpha', mainGun: true, muzzlePos: { x: 10, y: 0, z: 0 } }], 0.016, false, null);
    expect(activeSlots(renderer)).toHaveLength(0);
  });

  it('drawArticulatedTurrets projects turretBodyDir into ship XY and foreshortens barrels by elevation', () => {
    const renderer = makeRenderer();
    const rotations = [];
    const fillRects = [];
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      rotate: (ang) => rotations.push(ang),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      fillRect: (...args) => fillRects.push(args),
    };

    // Frigate broadside port turret at restYaw=0, restElev=55 deg points outward toward -Y (-55 deg in ship XY), NOT 0!
    renderer.drawArticulatedTurrets(ctx, {
      weapons: {
        turrets: [
          { id: 'laser_fwd_dorsal', yaw: 0, elev: Math.PI / 3 }, // 60 deg elev -> cos(60)=0.5 foreshortening
          { id: 'laser_broadside_port', yaw: 0, elev: (55 * Math.PI) / 180 },
        ],
      },
    }, 'frigate');

    expect(rotations[0]).toBeCloseTo(0, 4);
    expect(rotations[2]).toBeCloseTo(-(55 * Math.PI) / 180, 4);
    // First two fillRects are chin railgun rails; next two are laser_fwd_dorsal barrels (foreshortened by cos(60)=0.5)
    const dorsalBarrelLen = fillRects[2][2];
    expect(dorsalBarrelLen).toBeCloseTo(1.55 * 5 * 0.5, 4);
  });
});

describe('Slice 4: Gunnery Torpedo ±45° & Flak Bearing Arc Gating', () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;

  afterEach(() => {
    globalThis.document = origDoc;
    globalThis.window = origWin;
  });

  it('enforces ±45° forward torpedo cone on Corvette, Frigate, and Dreadnought in gunnery-targeting.js', () => {
    for (const hullClass of ['corvette', 'frigate', 'dreadnought']) {
      const ship = { hullClass, pos: { x: 0, y: 0, z: 0 }, angle: 0, pitch: 0, rollAngle: 0 };
      const ahead = isTargetInForwardTorpedoArc(ship, { x: 1000, y: 100, z: 0 });
      expect(ahead.hasCone).toBe(true);
      expect(ahead.inArc).toBe(true);
      expect(ahead.coneRad).toBeCloseTo(Math.PI / 4, 6);

      const broadside = isTargetInForwardTorpedoArc(ship, { x: 0, y: 1000, z: 0 });
      expect(broadside.hasCone).toBe(true);
      expect(broadside.inArc).toBe(false);

      const aft = isTargetInForwardTorpedoArc(ship, { x: -1000, y: 0, z: 0 });
      expect(aft.hasCone).toBe(true);
      expect(aft.inArc).toBe(false);
    }
  });

  it('checkFlakBearing & WeaponsController target box gate occluded flak targets as OUT OF ARC', () => {
    const map = new Map();
    const doc = {
      activeElement: null,
      getElementById: (id) => map.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (tag) => makeEl(tag),
    };
    globalThis.document = doc;
    globalThis.window = { devicePixelRatio: 1, addEventListener: vi.fn(), removeEventListener: vi.fn() };

    const sent = [];
    const wc = new WeaponsController({ send: (m) => sent.push(m), myTeam: 'alpha' });
    wc.latestSnapshot = { state: 'playing', replayActive: false };

    const frigate = {
      id: 'alpha',
      hullClass: 'frigate',
      pos: { x: 0, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      angle: 0,
      pitch: 0,
      rollAngle: 0,
      weaponsOnline: true,
      powerMap: { weapons_laser: 1, weapons_railgun: 1, weapons_torpedo: 1, weapons_flak: 1 },
      weapons: {
        hasLasers: true,
        flakOnline: true,
        flakHealth: 100,
        flakCooldown: 0,
        flakBurstRadius: 300,
        magazine: 6,
        maxMagazine: 8,
        pdcs: [
          { id: 'flak_dorsal', yaw: 0, elev: 0.3, inArc: false },
          { id: 'flak_ventral', yaw: 0, elev: 0.3, inArc: false },
          { id: 'flak_port', yaw: 0, elev: 0.3, inArc: false },
          { id: 'flak_stbd', yaw: 0, elev: 0.3, inArc: false },
        ],
      },
    };
    wc._lastShip = frigate;

    // Occluded derelict dead ahead at 60m -> 0 Frigate PDCs bear
    const occludedDepot = {
      key: 'derelict:depot_occ',
      type: 'derelict',
      id: 'depot_occ',
      label: 'WEAPONS DEPOT',
      distance: 60,
      pos: { x: 60, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      acquired: true,
    };
    expect(checkFlakBearing(frigate, occludedDepot.pos).inArc).toBe(false);

    const view = {
      el: makeEl('div'),
      typeEl: makeEl('div'),
      nameEl: makeEl('div'),
      distEl: makeEl('div'),
      hpWrap: makeEl('div'),
      hpBar: makeEl('div'),
      hpText: makeEl('div'),
      acqEl: makeEl('div'),
      acqText: makeEl('div'),
      acqBar: makeEl('div'),
      actionsEl: makeEl('div'),
      buttons: new Map(),
      renderedSig: null,
    };
    wc._syncBoxView(view, occludedDepot, frigate);
    const flakEntry = view.buttons.get('flak');
    expect(flakEntry.btn.classList.contains('is-out-of-arc')).toBe(true);
    expect(flakEntry.badgeSpan.textContent).toBe('OUT OF ARC');
    expect(flakEntry.btn.disabled).toBe(true);
    expect(wc.orderWeaponOnTarget(occludedDepot, 'flak')).toBe(false);
    expect(sent).toHaveLength(0);

    // Broadside depot at +200m starboard -> flak_stbd bears -> enabled!
    const broadsideDepot = { ...occludedDepot, distance: 200, pos: { x: 0, y: 200, z: 0 } };
    expect(checkFlakBearing(frigate, broadsideDepot.pos).inArc).toBe(true);
    wc._syncBoxView(view, broadsideDepot, frigate);
    expect(flakEntry.btn.classList.contains('is-out-of-arc')).toBe(false);
    expect(flakEntry.btn.disabled).toBe(false);
    expect(wc.orderWeaponOnTarget(broadsideDepot, 'flak')).toBe(true);
    expect(sent).toHaveLength(1);

    // Dreadnought with starboard flak destroyed: starboard target is OUT OF ARC
    const dread = {
      id: 'alpha',
      hullClass: 'dreadnought',
      pos: { x: 0, y: 0, z: 0 },
      angle: 0,
      pitch: 0,
      rollAngle: 0,
      weaponsOnline: true,
      powerMap: { weapons_flak_port: 1, weapons_flak_starboard: 0 },
      weapons: {
        flakSides: {
          port: { online: true, health: 100, cooldown: 0, failed: false },
          starboard: { online: false, health: 0, cooldown: 0, failed: false },
        },
      },
    };
    expect(checkFlakBearing(dread, { x: 0, y: 120, z: 0 }).inArc).toBe(false);
    expect(checkFlakBearing(dread, { x: 0, y: -120, z: 0 }).inArc).toBe(true);
  });

  it('SnapshotInterpolator preserves and interpolates pdcs across server ticks', () => {
    const ip = new SnapshotInterpolator();
    const baseShip = {
      id: 'alpha',
      team: 'alpha',
      pos: { x: 0, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      angle: 0,
      pitch: 0,
      rollAngle: 0,
      hyperspace: { state: 'ready' },
      wormhole: { state: 'idle', transitCount: 0 },
      destroyed: false,
    };
    const mk = (tick, yaw, elev) => ({
      tick,
      state: 'playing',
      ships: {
        alpha: { ...baseShip, weapons: { pdcs: [{ id: 'pdc_dorsal_aft', yaw, elev, inArc: true }] } },
      },
      projectiles: [],
      sector: { asteroids: [], asteroidFragments: [], dynamicDebrisChunks: [], debrisChunks: [] },
    });
    ip.push(mk(10, 0.2, 0.4), 10, 10 * TICK_MS);
    ip.push(mk(12, 0.8, 0.6), 12, 12 * TICK_MS);
    const out = ip.apply(undefined, 11 * TICK_MS + 40);
    expect(out.ships.alpha.weapons.pdcs[0].yaw).toBeCloseTo(0.5, 6);
    expect(out.ships.alpha.weapons.pdcs[0].elev).toBeCloseTo(0.5, 6);
  });
});
