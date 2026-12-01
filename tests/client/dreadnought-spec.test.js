import { describe, it, expect } from 'vitest';
import { RigidBody } from '../../src/physics/rigid-body.js';
import {
  DEG,
  DREADNOUGHT_TURRETS,
  DREADNOUGHT_TURRET_TRUNNION,
  DREADNOUGHT_MAIN_GUN,
  DREADNOUGHT_TORPEDO_TUBES,
  DREADNOUGHT_SHIELD_CAPSULE,
  TURRET_YAW_SLEW,
  TURRET_ELEV_SLEW,
  TURRET_ON_TARGET_TOL,
  TURRET_ELEV_EPS,
  TURRET_LASER_DAMAGE,
  TURRET_LASER_HEAT,
  TURRET_LASER_COOLDOWN,
  TURRET_LASER_OVERHEAT_COOLDOWN,
  TURRET_LASER_LIFETIME,
  DREADNOUGHT_LASER_MAX_RANGE,
  DREADNOUGHT_LASER_SYSTEM_KEYS,
  bodyToWorld,
  worldToBody,
  wrapAngle,
  turretDesired,
  getEffectiveElevBounds,
  clampToArc,
  slewToward,
  turretBodyDir,
  angleBetween,
  clampDirToCone,
} from '../../public/js/dreadnought-spec.js';

// Deterministic PRNG so the random-pose cases are reproducible.
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const rng = makeRng(20261118);
const randRange = (lo, hi) => lo + (hi - lo) * rng();
const randPose = () => ({
  angle: randRange(-Math.PI, Math.PI),
  pitch: randRange(-1.4, 1.4),
  rollAngle: randRange(-Math.PI, Math.PI),
});
const randVec = () => ({ x: randRange(-50, 50), y: randRange(-50, 50), z: randRange(-50, 50) });

const fore = DREADNOUGHT_TURRETS.find((t) => t.id === 'laser_f1');
const aft = DREADNOUGHT_TURRETS.find((t) => t.id === 'laser_a1');

describe('dreadnought-spec frame helpers', () => {
  it('worldToBody is the exact inverse of bodyToWorld for 20 random poses', () => {
    for (let i = 0; i < 20; i++) {
      const pose = randPose();
      const v = randVec();
      const back = worldToBody(bodyToWorld(v, pose), pose);
      expect(back.x).toBeCloseTo(v.x, 9);
      expect(back.y).toBeCloseTo(v.y, 9);
      expect(back.z).toBeCloseTo(v.z, 9);
    }
  });

  it('bodyToWorld matches RigidBody.localToWorldVector for several poses', () => {
    const poses = [
      { angle: 0, pitch: 0, rollAngle: 0 },
      { angle: Math.PI / 2, pitch: 0, rollAngle: 0 },
      { angle: 0.7, pitch: -0.4, rollAngle: 0 },
      { angle: -2.1, pitch: 0.3, rollAngle: Math.PI / 2 },
      { angle: 3.0, pitch: 0.9, rollAngle: Math.PI },
      { angle: 1.2, pitch: -1.1, rollAngle: 2.4 },
    ];
    const v = { x: 12.5, y: -7.25, z: 3.5 };
    for (const pose of poses) {
      const body = new RigidBody('corvette');
      body.angle = pose.angle;
      body.pitch = pose.pitch;
      body.rollAngle = pose.rollAngle;
      const expected = body.localToWorldVector(v);
      const actual = bodyToWorld(v, pose);
      expect(actual.x).toBeCloseTo(expected.x, 9);
      expect(actual.y).toBeCloseTo(expected.y, 9);
      expect(actual.z).toBeCloseTo(expected.z, 9);
    }
  });

  it('missing pose fields default to zero', () => {
    const v = { x: 1, y: 2, z: 3 };
    const a = bodyToWorld(v, {});
    const b = bodyToWorld(v, { angle: 0, pitch: 0, rollAngle: 0 });
    expect(a).toEqual(b);
  });

  it('wrapAngle maps into (-PI, PI]', () => {
    expect(wrapAngle(3 * Math.PI)).toBeCloseTo(Math.PI, 12);
    expect(wrapAngle(-Math.PI)).toBeCloseTo(Math.PI, 12);
    expect(wrapAngle(Math.PI)).toBeCloseTo(Math.PI, 12);
    expect(wrapAngle(0.5 - 2 * Math.PI)).toBeCloseTo(0.5, 12);
  });
});

describe('dreadnought turret arcs', () => {
  it('fore turret at yaw 100 deg is in arc and unchanged', () => {
    const r = clampToArc(fore, 100 * DEG, 20 * DEG);
    expect(r.inArc).toBe(true);
    expect(r.yaw).toBeCloseTo(100 * DEG, 12);
  });

  it('fore turret at yaw 120 deg is out of arc and clamps to 100 deg', () => {
    const r = clampToArc(fore, 120 * DEG, 20 * DEG);
    expect(r.inArc).toBe(false);
    expect(r.yaw).toBeCloseTo(100 * DEG, 12);
  });

  it('aft turret at yaw 180 deg is in arc, at 0 deg is out of arc', () => {
    expect(clampToArc(aft, Math.PI, 10 * DEG).inArc).toBe(true);
    expect(clampToArc(aft, 0, 10 * DEG).inArc).toBe(false);
  });

  it('elevation -10 deg is out of arc and clamps to effective elevMin', () => {
    const r = clampToArc(fore, 0, -10 * DEG);
    expect(r.inArc).toBe(false);
    expect(r.elev).toBeCloseTo(9 * DEG, 12);

    const rSide = clampToArc(fore, 45 * DEG, -10 * DEG);
    expect(rSide.inArc).toBe(false);
    expect(rSide.elev).toBeCloseTo(2 * DEG, 12);
  });

  it('elevation 90 deg is in arc at any yaw but the yaw is clamped to the arc edge (aft turret, yaw 0)', () => {
    const r = clampToArc(aft, 0, 90 * DEG);
    expect(r.inArc).toBe(true);
    expect(r.elev).toBeCloseTo(90 * DEG, 12);
    // Dead zone is behind the aft turret's rest yaw (pi); the nearest arc edge is rest + 100 deg.
    expect(Math.abs(r.yaw)).toBeCloseTo(Math.PI - aft.yawHalfArc, 9);
  });

  it('elevation tolerance allows 1 deg below effective elevMin', () => {
    expect(clampToArc(fore, 45 * DEG, fore.elevMin - TURRET_ELEV_EPS * 0.5).inArc).toBe(true);
    expect(clampToArc(fore, 0, 9 * DEG - TURRET_ELEV_EPS * 0.5).inArc).toBe(true);
    expect(clampToArc(fore, 0, -(TURRET_ELEV_EPS * 0.5)).inArc).toBe(false);
  });

  it('clampToArc respects elevMax < 88 deg at zenith and supports elevZones + blockedElev', () => {
    const lowCapMount = { restYaw: 0, yawHalfArc: 90 * DEG, elevMin: 2 * DEG, elevMax: 85 * DEG };
    const zenithOverCap = clampToArc(lowCapMount, 120 * DEG, 89 * DEG);
    expect(zenithOverCap.elev).toBeCloseTo(85 * DEG, 12);
    expect(zenithOverCap.inArc).toBe(false);

    const nearCap = clampToArc(lowCapMount, 120 * DEG, 84.5 * DEG);
    expect(nearCap.elev).toBeCloseTo(84.5 * DEG, 12);
    expect(nearCap.inArc).toBe(true);

    const bounds = getEffectiveElevBounds(aft, -90 * DEG);
    expect(bounds.elevMin).toBeCloseTo(2 * DEG, 12);
    expect(bounds.blockedElev).toEqual([14 * DEG, 85 * DEG]);

    const midBlocked = clampToArc(aft, Math.PI / 2, 30 * DEG);
    expect(midBlocked.inArc).toBe(false);
    expect(midBlocked.elev).toBeCloseTo(14 * DEG, 12);

    const highBlocked = clampToArc(aft, Math.PI / 2, 70 * DEG);
    expect(highBlocked.inArc).toBe(false);
    expect(highBlocked.elev).toBeCloseTo(85 * DEG, 12);

    const lowBroadside = clampToArc(aft, Math.PI / 2, 2.86 * DEG);
    expect(lowBroadside.inArc).toBe(true);
  });

  it('turretDesired gives yaw and elevation of a body direction', () => {
    const d = turretDesired(fore, { x: 0, y: 1, z: 1 });
    expect(d.yaw).toBeCloseTo(Math.PI / 2, 12);
    expect(d.elev).toBeCloseTo(Math.PI / 4, 12);
  });

  it('slewToward moves by at most the rate times dt and returns a new object', () => {
    const state = { yaw: 0, elev: 0 };
    const next = slewToward(state, { yaw: 1, elev: -1 }, TURRET_YAW_SLEW, TURRET_ELEV_SLEW, 0.1);
    expect(next).not.toBe(state);
    expect(next.yaw).toBeCloseTo(TURRET_YAW_SLEW * 0.1, 12);
    expect(next.elev).toBeCloseTo(-TURRET_ELEV_SLEW * 0.1, 12);
    expect(state).toEqual({ yaw: 0, elev: 0 });
  });

  it('turretBodyDir round-trips through turretDesired', () => {
    const d = turretBodyDir(0.4, 0.6);
    const back = turretDesired(fore, d);
    expect(back.yaw).toBeCloseTo(0.4, 12);
    expect(back.elev).toBeCloseTo(0.6, 12);
  });
});

describe('dreadnought vector helpers', () => {
  it('angleBetween is 0 for zero-length input and PI for opposite vectors', () => {
    expect(angleBetween({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 })).toBe(0);
    expect(angleBetween({ x: 1, y: 0, z: 0 }, { x: -1, y: 0, z: 0 })).toBeCloseTo(Math.PI, 12);
  });

  it('clampDirToCone keeps directions inside the cone at the cone edge angle', () => {
    const axis = { x: 1, y: 0, z: 0 };
    for (let i = 0; i < 50; i++) {
      const dir = randVec();
      const out = clampDirToCone(dir, axis, 2 * DEG);
      expect(Math.hypot(out.x, out.y, out.z)).toBeCloseTo(1, 9);
      expect(angleBetween(out, axis)).toBeLessThanOrEqual(2 * DEG + 1e-9);
    }
  });

  it('clampDirToCone leaves an in-cone direction unchanged (normalized)', () => {
    const out = clampDirToCone({ x: 10, y: 0.1, z: 0 }, { x: 1, y: 0, z: 0 }, 2 * DEG);
    const len = Math.hypot(10, 0.1);
    expect(out.x).toBeCloseTo(10 / len, 9);
    expect(out.y).toBeCloseTo(0.1 / len, 9);
    expect(Math.hypot(out.x, out.y, out.z)).toBeCloseTo(1, 9);
  });

  it('clampDirToCone rotates an out-of-cone direction to exactly the cone edge', () => {
    const out = clampDirToCone({ x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, 2 * DEG);
    expect(angleBetween(out, { x: 1, y: 0, z: 0 })).toBeCloseTo(2 * DEG, 9);
    expect(out.y).toBeGreaterThan(0);
  });

  it('clampDirToCone handles zero-length dir and zero halfAngle', () => {
    const axis = { x: 0, y: 0, z: 2 };
    expect(clampDirToCone({ x: 0, y: 0, z: 0 }, axis, 2 * DEG)).toEqual({ x: 0, y: 0, z: 1 });
    expect(clampDirToCone({ x: 1, y: 0, z: 0 }, axis, 0)).toEqual({ x: 0, y: 0, z: 1 });
  });
});

describe('dreadnought constants', () => {
  it('every turret mount lies inside the shield capsule', () => {
    const { radius, tipHalfLength } = DREADNOUGHT_SHIELD_CAPSULE;
    const half = tipHalfLength - radius;
    for (const m of DREADNOUGHT_TURRETS) {
      const clampedX = Math.min(half, Math.max(-half, m.x));
      const dist = Math.hypot(m.x - clampedX, m.y, m.z);
      expect(dist).toBeLessThanOrEqual(radius);
    }
  });

  it('exposes the agreed main gun, trunnion and laser numbers', () => {
    expect(DREADNOUGHT_TURRETS).toHaveLength(5);
    expect(DREADNOUGHT_MAIN_GUN.baseDamage).toBe(1750);
    expect(DREADNOUGHT_MAIN_GUN.chargeTime).toBe(4.0);
    expect(DREADNOUGHT_MAIN_GUN.cooldown).toBe(5.0);
    expect(DREADNOUGHT_TURRET_TRUNNION.main).toHaveLength(3);
    expect(DREADNOUGHT_TURRET_TRUNNION.secondary).toHaveLength(3);
    expect(TURRET_ON_TARGET_TOL).toBeCloseTo(2 * DEG, 12);
    expect(TURRET_LASER_DAMAGE).toBe(21.6);
    expect(TURRET_LASER_HEAT).toBe(12.0);
    expect(TURRET_LASER_COOLDOWN).toBe(0.5);
    expect(TURRET_LASER_OVERHEAT_COOLDOWN).toBe(1.3);
    expect(TURRET_LASER_LIFETIME).toBe(1.5);
    expect(DREADNOUGHT_LASER_MAX_RANGE).toBe(1800);
    expect(DREADNOUGHT_TORPEDO_TUBES.coneHalfAngle).toBeCloseTo(45 * DEG, 12);
    expect(DREADNOUGHT_TORPEDO_TUBES.tubes).toEqual([
      { id: 'torp_port', x: 167, y: -5, z: 6 },
      { id: 'torp_stbd', x: 167, y: 5, z: 6 },
    ]);
    expect(DREADNOUGHT_TURRETS.map(t => t.systemKey)).toEqual(DREADNOUGHT_LASER_SYSTEM_KEYS);
  });
});
