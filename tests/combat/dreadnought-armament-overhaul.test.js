import { describe, it, expect } from 'vitest';
import { RigidBody } from '../../src/physics/rigid-body.js';
import { WeaponSystem, LASER_MUZZLE_SPEED } from '../../src/combat/weapons.js';
import { GameRoom } from '../../src/server/game-room.js';
import { DEG, FLAK_CENTERLINE_OVERLAP_M } from '../../public/js/turret-math.js';
import { DREADNOUGHT_TURRETS, DREADNOUGHT_LASER_SYSTEM_KEYS, DREADNOUGHT_FLAK_SYSTEM_KEYS, TURRET_LASER_DAMAGE, TURRET_LASER_COOLDOWN, TURRET_LASER_LIFETIME, DREADNOUGHT_LASER_MAX_RANGE } from '../../public/js/yamato-spec.js';
import {
  WEAPON_MAX_RANGES,
  DREADNOUGHT_LASER_MAX_RANGE as TARGETING_DN_LASER_RANGE,
  getWeaponMaxRange,
} from '../../public/js/gunnery-targeting.js';

const DT = 1 / 60;

function makeFullDreadPower() {
  const pm = { weapons_railgun: 1, weapons_torpedo: 1, coolantMap: {} };
  for (const k of [...DREADNOUGHT_LASER_SYSTEM_KEYS, ...DREADNOUGHT_FLAK_SYSTEM_KEYS]) {
    pm[k] = 1.0;
    pm.coolantMap[k] = 1.0;
  }
  return pm;
}

function makeRoom() {
  const room = new GameRoom({ id: 'dn_arm_test', seed: 101, aiEnabled: false });
  room.configureDrydock('alpha', { hullClass: 'dreadnought' });
  room.configureDrydock('omega', { hullClass: 'corvette' });
  room.startMatch(101);
  room.sector.gravityWells = [];
  room.sector.asteroids = [];
  room.addPlayer('w', 'Gunner', { team: 'alpha', station: 'weapons' });
  return room;
}

describe('Dreadnought 5-Turret Laser Cannons & Dual Port/Starboard Flak Overhaul', () => {
  it('enforces 200-deg horizontal (+/-100 deg) and 90-deg upward (0..90 deg) arcs with zero ventral fire', () => {
    expect(DREADNOUGHT_TURRETS).toHaveLength(5);
    for (const m of DREADNOUGHT_TURRETS) {
      expect(m.yawHalfArc).toBeCloseTo(100 * DEG, 12);
      expect(m.elevMin).toBeCloseTo(2 * DEG, 12);
      expect(m.elevMax).toBeCloseTo(90 * DEG, 12);
      expect(Array.isArray(m.elevZones) && m.elevZones.length).toBeGreaterThan(0);
    }

    const body = new RigidBody('dreadnought', {});
    body.id = 'alpha';
    const w = new WeaponSystem('dreadnought');
    const pm = makeFullDreadPower();

    // Slightly above level at +95 deg starboard (inside +/-100 deg even after bow turret parallax)
    const aimYaw = 95 * DEG;
    const aimPitch = 10 * DEG;
    for (let i = 0; i < 240; i++) {
      w.update(DT, pm);
      w.updateTurrets(DT, body, aimYaw, aimPitch, 1000, pm);
    }
    expect(w.turrets.find(t => t.id === 'laser_f1').inArc).toBe(true);
    expect(w.turrets.find(t => t.id === 'laser_f3').inArc).toBe(true);

    // Beyond +/-100 deg lateral arc (+105 deg for fore turrets): all 3 fore turrets out of arc
    for (let i = 0; i < 240; i++) {
      w.update(DT, pm);
      w.updateTurrets(DT, body, 105 * DEG, aimPitch, 1000, pm);
    }
    expect(w.turrets.find(t => t.id === 'laser_f1').inArc).toBe(false);
    expect(w.turrets.find(t => t.id === 'laser_f3').inArc).toBe(false);

    // Below deck (-15 deg): all 5 turrets out of arc and cannot fire
    for (let i = 0; i < 240; i++) {
      w.update(DT, pm);
      w.updateTurrets(DT, body, 0, -15 * DEG, 1000, pm);
    }
    expect(w.turrets.every(t => !t.inArc && !t.onTarget)).toBe(true);
    expect(w.fireLaserVolley(body, 0, pm, -15 * DEG).projectiles).toHaveLength(0);

    // Bow main gun remains fixed forward (0 deg slew, 2 deg cone)
    expect(w.mainGun?.id).toBe('main_gun');
    expect(w.updateRailgunTraverse(DT, 0, Math.PI / 2, pm).railgunSlewRate).toBe(0);
    expect(w.getMainGunAlignment(body, 0, 0).inCone).toBe(true);
    expect(w.getMainGunAlignment(body, 40 * DEG, 0).inCone).toBe(false);
  });

  it('shoots half as often (0.5s vs 0.25s), 120% as far (1800m vs 1500m), and 120% as powerful (21.6 vs 18) as baseline single-laser hull, while Frigate uses 1600m / 0.35s / 14 dmg turrets', () => {
    const GENERIC_HULL = { mass: 1800, length: 60, width: 28, height: 18, armor: 75, maxHullHp: 1000, maxTorpedoes: 8 };
    const baseBody = new RigidBody(GENERIC_HULL, {});
    baseBody.id = 'base';
    const baseW = new WeaponSystem(GENERIC_HULL);
    const baseBolt = baseW.fireLaser(baseBody, 0, 1.0, 0);
    const baseCd = baseW.cooldown;

    const dnBody = new RigidBody('dreadnought', {});
    dnBody.id = 'dn';
    const dnW = new WeaponSystem('dreadnought');
    const pm = makeFullDreadPower();
    for (let i = 0; i < 120; i++) {
      dnW.update(DT, pm);
      dnW.updateTurrets(DT, dnBody, 0, 10 * DEG, 1200, pm);
    }
    const dnVolley = dnW.fireLaserVolley(dnBody, 0, pm, 10 * DEG);
    const dnBolt = dnVolley.projectiles[0];

    expect(baseCd).toBe(0.25);
    expect(TURRET_LASER_COOLDOWN).toBe(0.5);
    expect(dnW.cooldown).toBe(baseCd * 2);

    expect(baseBolt.damage).toBe(18);
    expect(TURRET_LASER_DAMAGE).toBe(21.6);
    expect(dnBolt.damage).toBeCloseTo(baseBolt.damage * 1.2, 6);

    expect(WEAPON_MAX_RANGES.laser).toBe(1500);
    expect(TARGETING_DN_LASER_RANGE).toBe(1800);
    expect(DREADNOUGHT_LASER_MAX_RANGE).toBe(1800);
    expect(TARGETING_DN_LASER_RANGE).toBeCloseTo(WEAPON_MAX_RANGES.laser * 1.2, 6);
    expect(dnBolt.speed * dnBolt.lifetime).toBeCloseTo(LASER_MUZZLE_SPEED * TURRET_LASER_LIFETIME, 6);
    expect(dnBolt.speed * dnBolt.lifetime).toBe(1800);
    expect(getWeaponMaxRange('laser', { hullClass: 'dreadnought', weapons: { turrets: [] } })).toBe(1800);
    expect(getWeaponMaxRange('laser', { hullClass: 'frigate', weapons: {} })).toBe(1600);
    expect(getWeaponMaxRange('laser', { hullClass: 'generic', weapons: {} })).toBe(1500);
    const frigW = new WeaponSystem('frigate');
    expect(frigW.turrets).toHaveLength(4);
    expect(frigW.laserMaxRange).toBe(1600);
    expect(frigW.turretLaserCooldown).toBe(0.35);
    expect(frigW.turretLaserDamage).toBe(14);
  });

  it('isolates per-turret power, coolant, heat, and hardware health across the 5 turrets', () => {
    const body = new RigidBody('dreadnought', {});
    body.id = 'alpha';
    const w = new WeaponSystem('dreadnought');
    const pm = makeFullDreadPower();
    // Cut power to ONLY laser_f1
    pm.weapons_laser_f1 = 0;

    for (let i = 0; i < 180; i++) {
      w.update(DT, pm);
      w.updateTurrets(DT, body, 0, 10 * DEG, 1000, pm);
    }
    const f1 = w.turrets.find(t => t.id === 'laser_f1');
    const f2 = w.turrets.find(t => t.id === 'laser_f2');
    const f3 = w.turrets.find(t => t.id === 'laser_f3');
    expect(f1.powered).toBe(false);
    expect(f1.onTarget).toBe(false);
    expect(f2.powered).toBe(true);
    expect(f2.onTarget).toBe(true);

    const out = w.fireLaserVolley(body, 0, pm, 10 * DEG);
    expect(out.turretIds.sort()).toEqual(['laser_f2', 'laser_f3']);
    expect(f1.heat).toBe(0);
    expect(f2.heat).toBeGreaterThan(0);
    expect(f3.heat).toBeGreaterThan(0);

    // Damage only laser_f2 to 0 HP -> f2 fails while f3 keeps firing
    f2.hardware.health = 0;
    for (let i = 0; i < 40; i++) {
      w.update(DT, pm);
      w.updateTurrets(DT, body, 0, 10 * DEG, 1000, pm);
    }
    const out2 = w.fireLaserVolley(body, 0, pm, 10 * DEG);
    expect(out2.turretIds).toEqual(['laser_f3']);
  });

  it('supports directional port/starboard flak with 15m centerline overlap and selective side firing', () => {
    const room = makeRoom();
    const dn = room.ships.alpha;
    dn.body.pos = { x: 0, y: 0, z: 0 };
    dn.body.angle = 0;
    dn.body.pitch = 0;
    dn.body.rollAngle = 0;

    // 1. Centerline overlap check
    expect(dn.weapons.isTargetInFlakSideArc(dn.body, { x: 200, y: FLAK_CENTERLINE_OVERLAP_M, z: 0 }, 'port')).toBe(true);
    expect(dn.weapons.isTargetInFlakSideArc(dn.body, { x: 200, y: FLAK_CENTERLINE_OVERLAP_M + 10, z: 0 }, 'port')).toBe(false);
    expect(dn.weapons.isTargetInFlakSideArc(dn.body, { x: 200, y: -FLAK_CENTERLINE_OVERLAP_M, z: 0 }, 'starboard')).toBe(true);
    expect(dn.weapons.isTargetInFlakSideArc(dn.body, { x: 200, y: -FLAK_CENTERLINE_OVERLAP_M - 10, z: 0 }, 'starboard')).toBe(false);

    // 2. Cut power to Port flak at the conduit grid; Starboard remains online
    expect(dn.grid.damageTile(2, 0)).toBe(true);
    expect(dn.grid.damageTile(3, 0)).toBe(true);
    dn.powerMap = dn.grid.solvePowerFlow(dn.hull.maxReactorPower, 0);
    expect(dn.powerMap.weapons_flak_port).toBe(0);
    expect(dn.powerMap.weapons_flak_starboard).toBeGreaterThan(0);

    // Enemy torpedo strictly on Port (-Y) -> blocked
    room.projectiles.push({
      id: 't_port', type: 'torpedo', shooterId: 'omega',
      pos: { x: 0, y: -120, z: 0 }, vel: { x: 0, y: 0, z: 0 }, radius: 8, lifetime: 10,
    });
    room.handleClientMessage('w', {
      type: 'weapons_input',
      targetType: 'torpedo',
      targetId: 't_port',
      fireFlak: true,
    });
    room.step(DT);
    expect(room.getSnapshot().events.filter(e => e.type === 'flak_burst')).toHaveLength(0);

    // Starboard torpedo (+Y) -> intercepted by starboard flak only and emitted event carries sides: ['starboard']
    room.projectiles.push({
      id: 't_stbd', type: 'torpedo', shooterId: 'omega',
      pos: { x: 0, y: 120, z: 0 }, vel: { x: 0, y: 0, z: 0 }, radius: 8, lifetime: 10,
    });
    room.handleClientMessage('w', {
      type: 'weapons_input',
      targetType: 'torpedo',
      targetId: 't_stbd',
      fireFlak: true,
    });
    room.step(DT);
    const snap = room.getSnapshot();
    const bursts = snap.events.filter(e => e.type === 'flak_burst');
    expect(bursts).toHaveLength(1);
    expect(bursts[0].sides).toEqual(['starboard']);
    expect(snap.ships.alpha.weapons.flakSides.starboard.cooldown).toBeGreaterThan(0);
    expect(snap.ships.alpha.weapons.flakSides.port.cooldown).toBe(0);
  });
});
