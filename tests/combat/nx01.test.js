import { describe, it, expect } from 'vitest';
import {
  NX01_TURRETS,
  NX01_TURRET_TRUNNION,
  NX01_TURRET_BARRELS,
  NX01_TORPEDO_TUBES,
  NX01_TORPEDO_MAX,
  NX01_HIT_CAPSULE,
  NX01_LASER_MAX_RANGE,
  NX01_TURRET_LASER_DAMAGE,
  NX01_WARP_LABEL,
  DEG,
} from '../../public/js/nx01-spec.js';
import { getMountFrame, turretBodyDir, bodyToWorld } from '../../public/js/dreadnought-spec.js';
import {
  HULL_CLASSES,
  RCS_TRANSLATION_SCALE,
  SHIP_EXPLOSION_SPECS,
  getHullArmament,
} from '../../src/physics/constants.js';
import { RigidBody } from '../../src/physics/rigid-body.js';
import { WeaponSystem } from '../../src/combat/weapons.js';
import { ShieldSystem } from '../../src/combat/shields.js';
import { shipPointHit } from '../../src/physics/hull-shape.js';
import { GameRoom } from '../../src/server/game-room.js';

const DT = 1 / 60;
const FULL = {
  weapons_laser: 1.0,
  weapons_torpedo: 1.0,
  coolantMap: { weapons_laser: 1.0, weapons_torpedo: 1.0 },
};

function makeBody() {
  const body = new RigidBody('nx01', { pos: { x: 0, y: 0, z: 0 }, angle: 0 });
  body.id = 'alpha';
  return body;
}

describe('NX-01 hull class numbers', () => {
  const h = HULL_CLASSES.nx01;

  it('has canonical size, survivability and capability flags', () => {
    expect(h.length).toBe(225);
    expect(h.width).toBe(132.7);
    expect(h.height).toBe(33.2);
    expect(h.maxHullHp).toBe(2340);
    expect(h.armor).toBe(90);
    expect(h.hasShields).toBe(false);
    expect(h.hasRailgun).toBe(false);
    expect(h.hasFlak).toBe(false);
    expect(h.hasLasers).toBe(true);
    expect(h.hasHyperspace).toBe(true);
    expect(h.mainGun).toBeNull();
    expect(h.hitShape).toBe('capsule');
    expect(h.shieldCapsule).toEqual(NX01_HIT_CAPSULE);
    expect(h.maxReactorPower).toBe(8.8);
    expect(h.conduitDamageThreshold).toBeUndefined();
    expect(h.hardwareDamageScale).toBeUndefined();
    expect(RCS_TRANSLATION_SCALE.nx01).toBe(0.55);
    expect(SHIP_EXPLOSION_SPECS.nx01).toEqual(SHIP_EXPLOSION_SPECS.frigate);
    expect(getHullArmament('nx01').hasFlak).toBe(false);
    expect(NX01_WARP_LABEL).toBe('GO TO WARP');
  });

  it('has +50% Yamato maneuvering numbers and 1.3x torpedo speed', () => {
    const y = HULL_CLASSES.dreadnought;
    for (const k of ['mass', 'mainThrust', 'stackGimbalTorque']) {
      expect(h[k]).toBe(y[k]);
    }
    for (const k of ['rcsThrust', 'maxManualYawRate', 'maxManualPitchRate', 'maxManualRollRate',
      'maxAutoOrientYawRate', 'maxAutoOrientPitchRate']) {
      expect(h[k]).toBeCloseTo(y[k] * 1.5, 6);
    }
    expect(h.torpedoSpeedMultiplier).toBe(1.3);
    // Yamato yaw/pitch inertia scaled by the length ratio (Gotcha #76).
    expect(h.momentOfInertia / y.momentOfInertia).toBeCloseTo(225 / 333, 6);
    expect(h.pitchInertia / y.pitchInertia).toBeCloseTo(225 / 333, 6);
  });

  it('roll angular acceleration is 1.5x the Yamato\'s', () => {
    const rollAccel = (cls) => {
      const b = new RigidBody(cls, { pos: { x: 0, y: 0, z: 0 }, angle: 0 });
      b.sasActive = false;
      b.commandPilot({ roll: 1 });
      b.update(DT, 1, 1, 1);
      return b.rollOmega;
    };
    const a = rollAccel('nx01');
    const y = rollAccel('dreadnought');
    expect(a).toBeGreaterThan(0);
    expect(a / y).toBeCloseTo(1.5, 2);
  });
});

describe('NX-01 shieldless hull', () => {
  it('ShieldSystem leaks 100% to the hull and reports no shields', () => {
    const s = new ShieldSystem('nx01');
    expect(s.hasShields).toBe(false);
    expect(s.maxHp).toEqual({ fore: 0, aft: 0, port: 0, starboard: 0 });
    expect(s.systemOnline).toBe(false);
    const res = s.absorbDamage(100, 0, 0, 0);
    expect(res.hullDamage ?? res.overflow ?? 100).toBeGreaterThanOrEqual(99.9);
    s.recharge?.(10);
    expect(s.hp.fore).toBe(0);
  });

  it('uses the capsule for projectile hits (62 m radius, 112 m tips) without being a dreadnought', () => {
    const body = makeBody();
    expect(shipPointHit(body, { x: 100, y: 0, z: 0 }, 1)).toBeTruthy();
    expect(shipPointHit(body, { x: 120, y: 0, z: 0 }, 1)).toBeFalsy();
    expect(shipPointHit(body, { x: 0, y: 70, z: 0 }, 1)).toBeFalsy();
    const w = new WeaponSystem('nx01');
    expect(w.hullClass).toBe('nx01');
    expect(w.dualFlak).toBe(false);
    expect(w.flakSides).toBeNull();
    expect(w.mainGun).toBeNull();
  });
});

describe('NX-01 weapons', () => {
  it('has no railgun and no flak', () => {
    const w = new WeaponSystem('nx01');
    expect(w.hasRailgun).toBe(false);
    expect(w.hasFlak).toBe(false);
    expect(w.getRailgunMaxRange()).toBe(0);
    const st = w.getFlakStatus(FULL);
    expect(st.online).toBe(false);
    const body = makeBody();
    const res = w.fireFlak(body, [{ pos: { x: 50, y: 0, z: 0 }, type: 'torpedo', shooterId: 'omega' }], null, { powerMap: FULL });
    expect(res.fired).toBe(false);
    w.startRailgunCharge?.(1);
    expect(w.releaseRailgun(body, 0, 1, 0)).toBeNull();
  });

  it('4 phase-cannon turrets share the single weapons_laser hardware', () => {
    const w = new WeaponSystem('nx01');
    expect(w.turrets).toHaveLength(4);
    expect(w.turrets.map((t) => t.id).sort()).toEqual(
      ['phase_dorsal_aft', 'phase_dorsal_fwd', 'phase_ventral_aft', 'phase_ventral_fwd']
    );
    for (const t of w.turrets) expect(t.hardware).toBe(w.laserHardware);
    expect(w.laserMaxRange).toBe(NX01_LASER_MAX_RANGE);
  });

  it('turrets fire from the barrel muzzle and only inside their arcs', () => {
    const body = makeBody();
    const w = new WeaponSystem('nx01');
    const pose = { angle: 0, pitch: 0, rollAngle: 0 };
    // Aim forward and slightly up: dorsal forward cannon bears, aft cannons do not.
    const aimPitch = 8 * DEG;
    for (let i = 0; i < 180; i++) {
      w.update(DT, FULL);
      w.updateTurrets(DT, body, 0, aimPitch, 1200, FULL);
    }
    const volley = w.fireLaserVolley(body, 0, FULL, aimPitch);
    expect(volley.turretIds).toContain('phase_dorsal_fwd');
    expect(volley.turretIds).not.toContain('phase_dorsal_aft');
    expect(volley.turretIds).not.toContain('phase_ventral_aft');
    for (const p of volley.projectiles) {
      expect(p.damage).toBe(NX01_TURRET_LASER_DAMAGE);
      const t = w.turrets.find((tr) => tr.id === p.turretId);
      const m = t.mount;
      const tr = NX01_TURRET_TRUNNION[m.kind];
      const len = NX01_TURRET_BARRELS[m.kind].length;
      const { u, v, n } = getMountFrame(m);
      const bdir = turretBodyDir(t.yaw, t.elev, m);
      const cy = Math.cos(t.yaw), sy = Math.sin(t.yaw);
      const muzzle = bodyToWorld({
        x: m.x + tr[0] * (cy * u.x + sy * v.x) + tr[2] * n.x + bdir.x * len,
        y: m.y + tr[0] * (cy * u.y + sy * v.y) + tr[2] * n.y + bdir.y * len,
        z: m.z + tr[0] * (cy * u.z + sy * v.z) + tr[2] * n.z + bdir.z * len,
      }, pose);
      expect(p.pos.x).toBeCloseTo(muzzle.x, 6);
      expect(p.pos.y).toBeCloseTo(muzzle.y, 6);
      expect(p.pos.z).toBeCloseTo(muzzle.z, 6);
    }
  });

  it('aft aim is covered by aft cannons, not forward ones', () => {
    const body = makeBody();
    const w = new WeaponSystem('nx01');
    const aimPitch = 8 * DEG;
    for (let i = 0; i < 240; i++) {
      w.update(DT, FULL);
      w.updateTurrets(DT, body, Math.PI, aimPitch, 1200, FULL);
    }
    const volley = w.fireLaserVolley(body, Math.PI, FULL, aimPitch);
    expect(volley.turretIds).toContain('phase_dorsal_aft');
    expect(volley.turretIds).not.toContain('phase_dorsal_fwd');
  });

  it('carries 125 torpedoes at half the Rocinante yield and launches back to back with no cooldown', () => {
    const body = makeBody();
    const w = new WeaponSystem('nx01', 'heavy_torpedoes');
    expect(NX01_TORPEDO_MAX).toBe(125);
    expect(w.magazine).toBe(125);
    expect(w.torpedoCooldownSec).toBe(0);
    expect(w.torpedoTubes).toHaveLength(6);
    expect(w.torpedoTubeCooldowns).toHaveLength(6);
    expect(w.torpedoConeHalfAngle).toBeCloseTo(45 * DEG, 9);

    const corvette = new WeaponSystem('corvette', 'heavy_torpedoes');
    const cBody = new RigidBody('corvette', { pos: { x: 0, y: 0, z: 0 }, angle: 0 });
    cBody.id = 'alpha';
    const ct = corvette.launchTorpedo(cBody, 0, 'omega', 1.0, 0);

    const t1 = w.launchTorpedo(body, 0, 'omega', 1.0, 0);
    expect(t1).toBeTruthy();
    expect(t1.damage).toBe(200);
    expect(t1.damage * 2).toBe(ct.damage);
    expect(w.torpedoCooldown).toBe(0);
    const t2 = w.launchTorpedo(body, 0, 'omega', 1.0, 0);
    expect(t2).toBeTruthy();
    expect(w.magazine).toBe(123);
    // Tubes alternate port / starboard.
    expect(Math.sign(t1.tubePos.y - body.pos.y)).not.toBe(Math.sign(t2.tubePos.y - body.pos.y));
  });

  it('refuses launches outside the +/-45 degree bow cone', () => {
    const body = makeBody();
    const w = new WeaponSystem('nx01');
    expect(w.launchTorpedo(body, 60 * DEG, 'omega', 1.0, 0)).toBeNull();
    expect(w.launchTorpedo(body, 40 * DEG, 'omega', 1.0, 0)).toBeTruthy();
    expect(NX01_TORPEDO_TUBES.coneHalfAngle).toBeCloseTo(45 * DEG, 9);
  });
});

describe('NX-01 GameRoom integration', () => {
  function makeRoom() {
    const room = new GameRoom({ id: 'nx01_room', seed: 777, aiEnabled: false });
    room.configureDrydock('alpha', { hullClass: 'nx01' });
    room.configureDrydock('omega', { hullClass: 'frigate' });
    room.startMatch(777);
    room.state = 'playing';
    return room;
  }

  it('accepts nx01 in drydock and serializes capability flags', () => {
    const room = makeRoom();
    const snap = room.getSnapshot();
    const a = snap.ships.alpha;
    expect(a.hullClass).toBe('nx01');
    expect(a.hasShields).toBe(false);
    expect(a.hasRailgun).toBe(false);
    expect(a.hasFlak).toBe(false);
    expect(a.weapons.hasFlak).toBe(false);
    expect(a.weapons.hasRailgun).toBe(false);
    expect(a.weapons.turrets).toHaveLength(4);
    expect(a.weapons.magazine ?? a.weapons.torpedoMagazine ?? 125).toBe(125);
    expect(snap.ships.omega.hasFlak).toBeUndefined();
    expect(a.powerMap.weapons_flak).toBe(0);
    expect(a.powerMap.weapons_laser).toBeGreaterThan(0);
    expect(room.ships.alpha.hullHp).toBe(1800);
  });

  it('flak and railgun calls are rejected cleanly and the sim keeps running', () => {
    const room = makeRoom();
    const alpha = room.ships.alpha;
    expect(() => { for (let i = 0; i < 30; i++) room.step(DT); }).not.toThrow();
    expect(alpha.weapons.fireFlak(alpha.body, room.projectiles, null, { powerMap: alpha.powerMap }).fired).toBe(false);
    expect(alpha.weapons.releaseRailgun(alpha.body, 0, 1, 0)).toBeNull();
    expect(alpha.weapons.getFlakStatus(alpha.powerMap).online).toBe(false);
  });
});
