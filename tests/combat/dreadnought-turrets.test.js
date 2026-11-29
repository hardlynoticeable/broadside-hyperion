import { describe, it, expect } from 'vitest';
import { WeaponSystem } from '../../src/combat/weapons.js';
import { RigidBody } from '../../src/physics/rigid-body.js';
import { HULL_CLASSES } from '../../src/physics/constants.js';
import {
  DREADNOUGHT_TURRETS,
  DREADNOUGHT_TURRET_TRUNNION,
  DREADNOUGHT_TURRET_BARRELS,
  turretBodyDir,
  bodyToWorld,
} from '../../public/js/dreadnought-spec.js';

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
  it('only dreadnought hulls have turrets', () => {
    expect(new WeaponSystem('dreadnought').turrets).toHaveLength(5);
    expect(new WeaponSystem('frigate').turrets).toBeUndefined();
    expect(new WeaponSystem('corvette').turrets).toBeUndefined();
  });

  it('broadside to starboard and slightly up: 5 bolts, total damage 108', () => {
    const { body, weapons } = makeShip();
    const aim = aimAt(Math.PI / 2, Math.atan2(50, 1000));
    settle(weapons, body, aim, 4);
    const out = weapons.fireLaserVolley(body, aim.angle, 1, aim.pitch);
    expect(out.projectiles).toHaveLength(5);
    expect(out.turretIds.sort()).toEqual(['laser_a1', 'laser_a2', 'laser_f1', 'laser_f2', 'laser_f3']);
    const sum = out.projectiles.reduce((s, p) => s + p.damage, 0);
    expect(sum).toBeCloseTo(108, 6);
  });

  it('dead ahead slightly above: 3 bolts (f1, f2, f3), damage 64.8', () => {
    const { body, weapons } = makeShip();
    const aim = aimAt(0, 0.05);
    settle(weapons, body, aim, 4);
    const out = weapons.fireLaserVolley(body, aim.angle, 1, aim.pitch);
    expect(out.turretIds.sort()).toEqual(['laser_f1', 'laser_f2', 'laser_f3']);
    expect(out.projectiles.reduce((s, p) => s + p.damage, 0)).toBeCloseTo(64.8, 6);
  });

  it('dead astern slightly above: 2 bolts (a1, a2), damage 43.2', () => {
    const { body, weapons } = makeShip();
    const aim = aimAt(Math.PI, 0.05);
    settle(weapons, body, aim, 4);
    const out = weapons.fireLaserVolley(body, aim.angle, 1, aim.pitch);
    expect(out.turretIds.sort()).toEqual(['laser_a1', 'laser_a2']);
    expect(out.projectiles.reduce((s, p) => s + p.damage, 0)).toBeCloseTo(43.2, 6);
  });

  it('target 200 m below the deck plane: 0 bolts, turrets clamp to elevation 0', () => {
    const { body, weapons } = makeShip();
    const aim = aimAt(Math.PI / 2, Math.atan2(-200, 1000));
    settle(weapons, body, aim, 4);
    for (const t of weapons.turrets) {
      expect(t.elev).toBe(0);
      expect(t.inArc).toBe(false);
    }
    const out = weapons.fireLaserVolley(body, aim.angle, 1, aim.pitch);
    expect(out.projectiles).toHaveLength(0);
    expect(weapons.cooldown).toBe(0);
  });

  it('a turret still slewing toward the target holds fire', () => {
    const { body, weapons } = makeShip();
    const aim = aimAt(Math.PI / 2, Math.atan2(50, 1000));
    settle(weapons, body, aim, 0.2);
    const early = weapons.fireLaserVolley(body, aim.angle, 1, aim.pitch);
    expect(early.projectiles).toHaveLength(0);
    settle(weapons, body, aim, 4);
    expect(weapons.fireLaserVolley(body, aim.angle, 1, aim.pitch).projectiles).toHaveLength(5);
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
    const aim = aimAt(Math.PI, 0.05);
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
    const aim = aimAt(0, 0.05);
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
    expect(out.projectiles).toHaveLength(5);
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
  for (const hull of ['frigate']) {
    it(`${hull} output deep-equals fireLaser`, () => {
      const a = new WeaponSystem(hull);
      const b = new WeaponSystem(hull);
      const body = new RigidBody(hull, { x: 10, y: 20, z: 5, angle: 0.4 });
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
  }
});
