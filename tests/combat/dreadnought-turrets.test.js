import { describe, it, expect } from 'vitest';
import { WeaponSystem } from '../../src/combat/weapons.js';
import { RigidBody } from '../../src/physics/rigid-body.js';
import { HULL_CLASSES } from '../../src/physics/constants.js';
import { DEG, turretBodyDir, bodyToWorld, getEffectiveElevBounds, wrapAngle } from '../../public/js/turret-math.js';
import { DREADNOUGHT_TURRETS, DREADNOUGHT_TURRET_TRUNNION, DREADNOUGHT_TURRET_BARRELS } from '../../public/js/yamato-spec.js';

const DT = 1 / 60;
const POWER = { weapons_laser: 1, coolantMap: { weapons_laser: 1 } };

function makeShip(opts = {}) {
  const body = new RigidBody('dreadnought', opts);
  if (opts.rollAngle !== undefined) body.rollAngle = opts.rollAngle;
  body.id = 'alpha';
  const weapons = new WeaponSystem('dreadnought');
  return { body, weapons };
}

function aimAt(angle, pitch) {
  return { angle, pitch };
}

function settle(weapons, body, aim, seconds, range = 1000) {
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) {
    weapons.update(DT, POWER);
    weapons.updateTurrets(DT, body, aim.angle, aim.pitch, range, POWER);
  }
}

describe('Dreadnought laser turrets', () => {
  it('dreadnought (5) and frigate (4) have turrets while corvette and generic hull do not', () => {
    const GENERIC_HULL = { mass: 1800, length: 60, width: 28, height: 18, armor: 75, maxHullHp: 1000, maxTorpedoes: 8 };
    expect(new WeaponSystem('dreadnought').turrets).toHaveLength(5);
    expect(new WeaponSystem('frigate').turrets).toHaveLength(4);
    expect(new WeaponSystem('corvette').turrets).toBeUndefined();
    expect(new WeaponSystem(GENERIC_HULL).turrets).toBeUndefined();
  });

  it('low broadside vs elevated broadside obeys bridge-wing and deck-edge hull clearance zones', () => {
    const { body, weapons } = makeShip();
    // Low broadside (2.86 deg): f2, f3, and a1 (under bridge wings) fire; f1 (bow deck >=82 deg -> 9 deg) & a2 (>=92 deg -> 17 deg) hold
    const lowAim = aimAt(Math.PI / 2, Math.atan2(50, 1000));
    settle(weapons, body, lowAim, 4);
    const lowOut = weapons.fireLaserVolley(body, lowAim.angle, 1, lowAim.pitch);
    expect(lowOut.turretIds.sort()).toEqual(['laser_a1', 'laser_f2', 'laser_f3']);
    expect(lowOut.projectiles.reduce((s, p) => s + p.damage, 0)).toBeCloseTo(64.8, 6);

    // Mid-low broadside (10 deg): f1, f2, f3, and a1 (under bridge wings) converge and fire (86.4 dmg), while a2 (elevMin 17 deg) holds
    weapons.cooldown = 0;
    const midLowAim = aimAt(Math.PI / 2, 10 * DEG);
    settle(weapons, body, midLowAim, 4);
    expect(weapons.turrets.find((t) => t.id === 'laser_a2').inArc).toBe(false);
    const midLowOut = weapons.fireLaserVolley(body, midLowAim.angle, 1, midLowAim.pitch);
    expect(midLowOut.projectiles).toHaveLength(4);
    expect(midLowOut.turretIds.sort()).toEqual(['laser_a1', 'laser_f1', 'laser_f2', 'laser_f3']);
    expect(midLowOut.projectiles.reduce((s, p) => s + p.damage, 0)).toBeCloseTo(86.4, 6);

    // Elevated broadside (20 deg): f1, f2, f3, and a2 fire (86.4 dmg), while a1 is blocked by bridge wings [14..85 deg]
    weapons.cooldown = 0;
    const highAim = aimAt(Math.PI / 2, 20 * DEG);
    settle(weapons, body, highAim, 4);
    expect(weapons.turrets.find((t) => t.id === 'laser_a1').inArc).toBe(false);
    const highOut = weapons.fireLaserVolley(body, highAim.angle, 1, highAim.pitch);
    expect(highOut.turretIds.sort()).toEqual(['laser_a2', 'laser_f1', 'laser_f2', 'laser_f3']);
    expect(highOut.projectiles.reduce((s, p) => s + p.damage, 0)).toBeCloseTo(86.4, 6);
  });

  it('dead ahead: low bow shots (2.86 deg) are blocked by bow deck; elevated (12 deg) fires 3 bolts (f1, f2, f3), damage 64.8', () => {
    const { body, weapons } = makeShip();
    const lowAim = aimAt(0, 0.05);
    settle(weapons, body, lowAim, 4);
    expect(weapons.fireLaserVolley(body, lowAim.angle, 1, lowAim.pitch).projectiles).toHaveLength(0);

    const aim = aimAt(0, 12 * DEG);
    settle(weapons, body, aim, 4);
    const out = weapons.fireLaserVolley(body, aim.angle, 1, aim.pitch);
    expect(out.turretIds.sort()).toEqual(['laser_f1', 'laser_f2', 'laser_f3']);
    expect(out.projectiles.reduce((s, p) => s + p.damage, 0)).toBeCloseTo(64.8, 6);
  });

  it('dead astern: low stern shots (2.86 deg) are blocked over stern catapult; elevated (22 deg) fires 2 bolts (a1, a2), damage 43.2', () => {
    const { body, weapons } = makeShip();
    const lowAim = aimAt(Math.PI, 0.05);
    settle(weapons, body, lowAim, 4);
    expect(weapons.fireLaserVolley(body, lowAim.angle, 1, lowAim.pitch).projectiles).toHaveLength(0);

    const aim = aimAt(Math.PI, 22 * DEG);
    settle(weapons, body, aim, 4);
    const out = weapons.fireLaserVolley(body, aim.angle, 1, aim.pitch);
    expect(out.turretIds.sort()).toEqual(['laser_a1', 'laser_a2']);
    expect(out.projectiles.reduce((s, p) => s + p.damage, 0)).toBeCloseTo(43.2, 6);
  });

  it('target 200 m below the deck plane: 0 bolts, turrets clamp to effective elevMin (>= 2 deg)', () => {
    const { body, weapons } = makeShip();
    const aim = aimAt(Math.PI / 2, Math.atan2(-200, 1000));
    settle(weapons, body, aim, 4);
    for (const t of weapons.turrets) {
      const rel = wrapAngle(t.yaw - (t.mount.restYaw ?? 0));
      const bounds = getEffectiveElevBounds(t.mount, rel);
      expect(t.elev).toBeGreaterThanOrEqual(2 * DEG - 1e-12);
      expect(t.elev).toBeCloseTo(bounds.elevMin, 9);
      expect(t.inArc).toBe(false);
    }
    const out = weapons.fireLaserVolley(body, aim.angle, 1, aim.pitch);
    expect(out.projectiles).toHaveLength(0);
    expect(weapons.cooldown).toBe(0);
  });

  it('a turret still slewing toward the target holds fire', () => {
    const { body, weapons } = makeShip();
    const aim = aimAt(Math.PI / 2, 20 * DEG);
    settle(weapons, body, aim, 0.2);
    const early = weapons.fireLaserVolley(body, aim.angle, 1, aim.pitch);
    expect(early.projectiles).toHaveLength(0);
    settle(weapons, body, aim, 4);
    expect(weapons.fireLaserVolley(body, aim.angle, 1, aim.pitch).projectiles).toHaveLength(4);
  });

  it('yaw slew never passes through the rear dead zone', () => {
    const { body, weapons } = makeShip();
    const aim = aimAt(Math.PI, 0.05);
    const f1 = weapons.turrets.find((t) => t.id === 'laser_f1');
    const m = f1.mount;
    for (let i = 0; i < 400; i++) {
      weapons.updateTurrets(DT, body, aim.angle, aim.pitch, 1000, POWER);
      let rel = f1.yaw - m.restYaw;
      rel = Math.atan2(Math.sin(rel), Math.cos(rel));
      expect(Math.abs(rel)).toBeLessThanOrEqual(m.yawHalfArc + 1e-9);
    }
  });

  it('5-turret volleys from cold overheat after about 5.2 s', () => {
    const { body, weapons } = makeShip();
    const aim = aimAt(Math.PI / 2, Math.atan2(50, 1000));
    settle(weapons, body, aim, 4);
    weapons.heat = 0;
    for (const tr of weapons.turrets) { tr.heat = 0; if (tr.thermal) tr.thermal.heat = 0; }
    let t = 0;
    while (!weapons.overheated && t < 20) {
      weapons.update(DT, POWER);
      weapons.updateTurrets(DT, body, aim.angle, aim.pitch, 1000, POWER);
      weapons.fireLaserVolley(body, aim.angle, 1, aim.pitch);
      t += DT;
    }
    expect(weapons.overheated).toBe(true);
    expect(t).toBeGreaterThan(4.5);
    expect(t).toBeLessThan(6.0);
  });

  it('firing astern isolates thermal buildup to aft turrets and throttled 1 Hz bursts never overheat over 30 s', () => {
    const { body, weapons } = makeShip();
    const aim = aimAt(Math.PI, 22 * DEG);
    settle(weapons, body, aim, 4);
    weapons.heat = 0;
    for (const tr of weapons.turrets) { tr.heat = 0; if (tr.thermal) tr.thermal.heat = 0; }
    let fired = 0;
    for (let i = 0; i < 30 / DT; i++) {
      weapons.update(DT, POWER);
      weapons.updateTurrets(DT, body, aim.angle, aim.pitch, 1000, POWER);
      // Fire 1 Hz bursts so per-turret cooling keeps heat well under 100
      if (i % 65 === 0) {
        fired += weapons.fireLaserVolley(body, aim.angle, 1, aim.pitch).projectiles.length;
      }
      expect(weapons.overheated).toBe(false);
    }
    expect(fired).toBeGreaterThanOrEqual(54);
    for (const fid of ['laser_f1', 'laser_f2', 'laser_f3']) {
      expect(weapons.turrets.find(tr => tr.id === fid).heat).toBe(0);
    }
  });

  it('overheated volleys do half damage (10.8) with a 1.3 s cooldown', () => {
    const { body, weapons } = makeShip();
    const aim = aimAt(0, 12 * DEG);
    settle(weapons, body, aim, 4);
    weapons.overheated = true;
    weapons.overheatTimer = 3;
    weapons.heat = 90;
    const out = weapons.fireLaserVolley(body, aim.angle, 1, aim.pitch);
    expect(out.projectiles[0].damage).toBeCloseTo(10.8, 6);
    expect(weapons.cooldown).toBe(1.3);
  });

  it('bolt origins are the centre-barrel muzzles (trunnion plus barrel length along the barrel) under a rolled and pitched pose', () => {
    const { body, weapons } = makeShip({ x: 100, y: -50, z: 20, angle: 0.7, pitch: 0.3 });
    body.rollAngle = 1.1;
    const pose = { angle: body.angle, pitch: body.pitch, rollAngle: body.rollAngle };
    const bd = { x: 0.05, y: 1, z: 0.5 };
    const wd = bodyToWorld(bd, pose);
    const aim = aimAt(Math.atan2(wd.y, wd.x), Math.atan2(wd.z, Math.hypot(wd.x, wd.y)));
    settle(weapons, body, aim, 6);
    const out = weapons.fireLaserVolley(body, aim.angle, 1, aim.pitch);
    // laser_a1 is blocked by the bridge wing [14..85 deg] at |relYaw| >= 82 deg, so 4 clear turrets fire
    expect(out.turretIds.sort()).toEqual(['laser_a2', 'laser_f1', 'laser_f2', 'laser_f3']);
    expect(out.projectiles).toHaveLength(4);
    for (const p of out.projectiles) {
      const t = weapons.turrets.find((x) => x.id === p.turretId);
      const m = t.mount;
      const tr = DREADNOUGHT_TURRET_TRUNNION[m.kind];
      const bd2 = turretBodyDir(t.yaw, t.elev);
      const len = DREADNOUGHT_TURRET_BARRELS[m.kind].length;
      const w = bodyToWorld({
        x: m.x + tr[0] * Math.cos(t.yaw) + bd2.x * len,
        y: m.y + tr[0] * Math.sin(t.yaw) + bd2.y * len,
        z: m.z + tr[2] + bd2.z * len,
      }, pose);
      // at least one barrel length ahead of the trunnion along the bolt direction
      const tw = bodyToWorld({
        x: m.x + tr[0] * Math.cos(t.yaw),
        y: m.y + tr[0] * Math.sin(t.yaw),
        z: m.z + tr[2],
      }, pose);
      const dv = {
        x: p.vel.x / weapons.laserMuzzleSpeed,
        y: p.vel.y / weapons.laserMuzzleSpeed,
        z: p.vel.z / weapons.laserMuzzleSpeed,
      };
      const ahead = (p.pos.x - body.pos.x - tw.x) * dv.x + (p.pos.y - body.pos.y - tw.y) * dv.y + (p.pos.z - body.pos.z - tw.z) * dv.z;
      expect(ahead).toBeGreaterThanOrEqual(len - 1e-6);
      expect(p.pos.x).toBeCloseTo(body.pos.x + w.x, 9);
      expect(p.pos.y).toBeCloseTo(body.pos.y + w.y, 9);
      expect(p.pos.z).toBeCloseTo(body.pos.z + w.z, 9);
      // not inheriting ship velocity: speed equals laser muzzle speed and range is 1800 m (1.5s * 1200 m/s)
      expect(Math.hypot(p.vel.x, p.vel.y, p.vel.z)).toBeCloseTo(weapons.laserMuzzleSpeed, 6);
      expect(p.lifetime).toBe(1.5);
      expect(p.speed * p.lifetime).toBe(1800);
      expect(p.type).toBe('laser');
      expect(p.shooterId).toBe('alpha');
    }
  });

  it('turret mounts match the hull spec', () => {
    expect(HULL_CLASSES.dreadnought.turrets).toBe(DREADNOUGHT_TURRETS);
  });
});

describe('fireLaserVolley on non-turret hulls', () => {
  const GENERIC_HULL = { mass: 1800, length: 60, width: 28, height: 18, armor: 75, maxHullHp: 1000, maxTorpedoes: 8 };
  it('generic turret-less hull output deep-equals fireLaser', () => {
    const a = new WeaponSystem(GENERIC_HULL);
    const b = new WeaponSystem(GENERIC_HULL);
    const body = new RigidBody(GENERIC_HULL, { x: 10, y: 20, z: 5, angle: 0.4 });
    body.id = 'alpha';
    const p1 = a.fireLaser(body, 0.3, 1.1, 0.1);
    const out = b.fireLaserVolley(body, 0.3, 1.1, 0.1);
    expect(out.turretIds).toEqual([]);
    expect(out.projectiles).toHaveLength(1);
    const strip = ({ id, ...rest }) => rest;
    expect(strip(out.projectiles[0])).toEqual(strip(p1));
    expect(b.heat).toBe(a.heat);
    expect(b.cooldown).toBe(a.cooldown);
    expect(b.overheated).toBe(a.overheated);
    // Cooldown gating is identical
    expect(b.fireLaserVolley(body, 0.3, 1.1, 0.1).projectiles).toEqual([]);
    expect(a.fireLaser(body, 0.3, 1.1, 0.1)).toBeNull();
    expect(b.turrets).toBeUndefined();
  });
});
