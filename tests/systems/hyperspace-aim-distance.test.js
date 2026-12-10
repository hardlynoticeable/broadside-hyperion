import { describe, it, expect } from 'vitest';
import {
  HYPERSPACE_AIM_MIN_HALF_ANGLE,
  HYPERSPACE_FORWARD_HALF_ANGLE,
  HYPERSPACE_MIN_JUMP_DIST,
  HYPERSPACE_MAX_JUMP_DIST,
  HYPERSPACE_JUMP_DURATION,
  createHyperspaceState,
  getHyperspaceAimHalfAngle,
  getHyperspaceJumpDistanceBand,
  getHyperspaceJumpProfile,
  findHyperspaceDestination,
  updateHyperspaceState,
} from '../../src/systems/hyperspace.js';

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const EMPTY = { arenaRadius: 7875, asteroids: [], debrisFields: [], gravityWells: [] };

function makeShip({ health = 100, power = 1.0 } = {}) {
  const hyperspace = createHyperspaceState();
  hyperspace.health = health;
  return {
    id: 'alpha',
    body: { pos: { x: 0, y: 0, z: 0 }, angle: 0, pitch: 0 },
    powerMap: { hyperspace: power },
    hyperspace,
  };
}

function angleOf(p) {
  const d = Math.hypot(p.x, p.y, p.z);
  return Math.acos(Math.max(-1, Math.min(1, p.x / d)));
}

describe('hyperspace aim / distance helpers', () => {
  it('aim half-angle endpoints and monotonicity', () => {
    expect(getHyperspaceAimHalfAngle(100)).toBeCloseTo(HYPERSPACE_AIM_MIN_HALF_ANGLE, 9);
    expect(getHyperspaceAimHalfAngle(0)).toBeCloseTo(HYPERSPACE_FORWARD_HALF_ANGLE, 9);
    expect(getHyperspaceAimHalfAngle(NaN)).toBeCloseTo(HYPERSPACE_AIM_MIN_HALF_ANGLE, 9);
    expect(getHyperspaceAimHalfAngle(500)).toBeCloseTo(HYPERSPACE_AIM_MIN_HALF_ANGLE, 9);
    expect(getHyperspaceAimHalfAngle(-5)).toBeCloseTo(HYPERSPACE_FORWARD_HALF_ANGLE, 9);
    let prev = -Infinity;
    for (let h = 100; h >= 0; h -= 10) {
      const a = getHyperspaceAimHalfAngle(h);
      expect(a).toBeGreaterThan(prev);
      prev = a;
    }
  });

  it('distance band endpoints and monotonicity', () => {
    const lo = getHyperspaceJumpDistanceBand(0);
    const hi = getHyperspaceJumpDistanceBand(1.2);
    expect(lo.center).toBe(HYPERSPACE_MIN_JUMP_DIST);
    expect(lo.min).toBe(HYPERSPACE_MIN_JUMP_DIST);
    expect(hi.center).toBe(HYPERSPACE_MAX_JUMP_DIST);
    expect(hi.max).toBe(HYPERSPACE_MAX_JUMP_DIST);
    expect(getHyperspaceJumpDistanceBand(5).center).toBe(HYPERSPACE_MAX_JUMP_DIST);
    expect(getHyperspaceJumpDistanceBand(NaN).center).toBe(HYPERSPACE_MAX_JUMP_DIST);
    let prev = -Infinity;
    for (let p = 0; p <= 1.2; p += 0.1) {
      const b = getHyperspaceJumpDistanceBand(p);
      expect(b.center).toBeGreaterThan(prev);
      expect(b.min).toBeLessThanOrEqual(b.center);
      expect(b.max).toBeGreaterThanOrEqual(b.center);
      prev = b.center;
    }
  });

  it('profile uses captured values then live values then defaults', () => {
    expect(getHyperspaceJumpProfile({}).power).toBe(1.0);
    expect(getHyperspaceJumpProfile({}).health).toBe(100);
    const ship = makeShip({ health: 50, power: 0.7 });
    expect(getHyperspaceJumpProfile(ship).power).toBe(0.7);
    expect(getHyperspaceJumpProfile(ship).health).toBe(50);
    ship.hyperspace.jumpPower = 1.2;
    ship.hyperspace.jumpHealth = 20;
    const p = getHyperspaceJumpProfile(ship);
    expect(p.power).toBe(1.2);
    expect(p.health).toBe(20);
    expect(p.halfAngle).toBeCloseTo(getHyperspaceAimHalfAngle(20), 9);
  });
});

describe('findHyperspaceDestination honours health and power', () => {
  it('100% health keeps destinations within 8 degrees of forward', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const d = findHyperspaceDestination(makeShip(), EMPTY, [], mulberry(seed));
      expect(angleOf(d)).toBeLessThanOrEqual(HYPERSPACE_AIM_MIN_HALF_ANGLE + 1e-6);
    }
  });

  it('20% health spreads wider but stays within 60 degrees', () => {
    let maxAngle = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const d = findHyperspaceDestination(makeShip({ health: 20 }), EMPTY, [], mulberry(seed));
      const a = angleOf(d);
      expect(a).toBeLessThanOrEqual(HYPERSPACE_FORWARD_HALF_ANGLE + 1e-6);
      maxAngle = Math.max(maxAngle, a);
    }
    expect(maxAngle).toBeGreaterThan(HYPERSPACE_AIM_MIN_HALF_ANGLE);
  });

  it('higher power jumps farther, inside each band', () => {
    const mean = (power) => {
      const band = getHyperspaceJumpDistanceBand(power);
      let sum = 0;
      for (let seed = 1; seed <= 100; seed++) {
        const d = findHyperspaceDestination(makeShip({ power }), EMPTY, [], mulberry(seed));
        const r = Math.hypot(d.x, d.y, d.z);
        expect(r).toBeGreaterThanOrEqual(band.min - 1e-6);
        expect(r).toBeLessThanOrEqual(band.max + 1e-6);
        sum += r;
      }
      return sum / 100;
    };
    expect(mean(1.2)).toBeGreaterThan(mean(0.7));
  });
});

describe('updateHyperspaceState captures jump profile', () => {
  it('stores jumpPower/jumpHealth at entry and uses them after power changes', () => {
    const ship = makeShip({ health: 100, power: 1.2 });
    ship.powerMap.coolantMap = { hyperspace: 1.0 };
    ship.hyperspace.state = 'charging';
    ship.hyperspace.charge = 0.999999;
    updateHyperspaceState(ship, 1 / 60);
    expect(ship.hyperspace.state).toBe('jumping');
    expect(ship.hyperspace.jumpPower).toBe(1.2);
    expect(ship.hyperspace.jumpHealth).toBe(100);

    ship.powerMap.hyperspace = 0.7;
    ship.hyperspace.health = 10;
    expect(getHyperspaceJumpProfile(ship).power).toBe(1.2);
    expect(getHyperspaceJumpProfile(ship).health).toBe(100);

    const sector = EMPTY;
    const steps = Math.ceil(HYPERSPACE_JUMP_DURATION * 60) + 2;
    for (let i = 0; i < steps && ship.hyperspace.state === 'jumping'; i++) {
      updateHyperspaceState(ship, 1 / 60, { sector, rng: mulberry(7) });
    }
    expect(ship.hyperspace.state).toBe('rebooting');
    const d = ship.hyperspace.destinationPos;
    expect(Math.hypot(d.x, d.y, d.z)).toBeGreaterThanOrEqual(getHyperspaceJumpDistanceBand(1.2).min - 1e-6);
    expect(angleOf(d)).toBeLessThanOrEqual(HYPERSPACE_AIM_MIN_HALF_ANGLE + 1e-6);
  });
});
