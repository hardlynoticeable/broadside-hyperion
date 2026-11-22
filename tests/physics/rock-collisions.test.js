import { describe, it, expect } from 'vitest';
import {
  ASTEROID_MAX_SPIN,
  ROCK_COLLISION_DAMAGE_K,
  ensureAsteroidBody,
  applyImpulseToAsteroid,
  rockCollisionDamage,
  resolveRockContact,
  collideRocks,
  FRAGMENT_SIBLING_GRACE_SEC,
} from '../../src/physics/rock-collisions.js';

const asteroid = (x, y, z, r, extra = {}) =>
  ensureAsteroidBody({ pos: { x, y, z }, radius: r, ...extra });
const frag = (x, y, z, r, vx, vy, vz, extra = {}) => ({
  pos: { x, y, z }, vel: { x: vx, y: vy, z: vz }, radius: r, age: 5, ...extra,
});
const speed = (v) => Math.hypot(v.x, v.y, v.z);

describe('ensureAsteroidBody', () => {
  it('fills mass/inertia/vel/angVel and does not set awake', () => {
    const a = ensureAsteroidBody({ pos: { x: 0, y: 0, z: 0 }, radius: 50 });
    expect(a.mass).toBe(2 * 50 ** 3);
    expect(a.inertia).toBeCloseTo(0.4 * a.mass * 2500);
    expect(a.vel).toEqual({ x: 0, y: 0, z: 0 });
    expect(a.angVel).toEqual({ x: 0, y: 0, z: 0 });
    expect('awake' in a).toBe(false);
  });
});

describe('applyImpulseToAsteroid', () => {
  it('clamps spin and wakes', () => {
    const a = asteroid(0, 0, 0, 10);
    applyImpulseToAsteroid(a, { x: 0, y: 1e9, z: 0 }, { x: 10, y: 0, z: 0 });
    expect(Math.hypot(a.angVel.x, a.angVel.y, a.angVel.z)).toBeCloseTo(ASTEROID_MAX_SPIN);
    expect(a.awake).toBe(true);
  });
});

describe('rockCollisionDamage', () => {
  it('zero at or below min speed', () => {
    expect(rockCollisionDamage(4, 1000, 1000)).toBe(0);
    expect(rockCollisionDamage(2, 1000, 1000)).toBe(0);
  });
  it('matches formula', () => {
    const mA = 2 * 50 ** 3, mB = 2 * 100 ** 3;
    const mu = (mA * mB) / (mA + mB);
    expect(rockCollisionDamage(30, mA, mB)).toBeCloseTo(ROCK_COLLISION_DAMAGE_K * 26 * Math.cbrt(mu), 6);
  });
  it('uses the finite mass when one is infinite', () => {
    expect(rockCollisionDamage(14, Infinity, 1000)).toBeCloseTo(0.04 * 10 * 10, 6);
  });
});

describe('resolveRockContact', () => {
  it('conserves linear momentum in fragment vs asteroid', () => {
    const f = frag(-55, 10, 5, 10, 30, 0, 0, { mass: 2000 });
    const a = asteroid(0, 0, 0, 50);
    const p0 = f.mass * f.vel.x + a.mass * a.vel.x;
    const py0 = f.mass * f.vel.y + a.mass * a.vel.y;
    const r = resolveRockContact(f, a);
    expect(r.hit).toBe(true);
    expect(f.mass * f.vel.x + a.mass * a.vel.x).toBeCloseTo(p0, 4);
    expect(f.mass * f.vel.y + a.mass * a.vel.y).toBeCloseTo(py0, 4);
  });

  it('head-on gives ~0 angVel, glancing gives non-zero', () => {
    const a1 = asteroid(0, 0, 0, 50);
    const f1 = frag(-55, 0, 0, 10, 30, 0, 0, { mass: 2000 });
    resolveRockContact(f1, a1);
    expect(speed(a1.angVel)).toBeLessThan(1e-9);

    const a2 = asteroid(0, 0, 0, 50);
    const f2 = frag(-45, 30, 0, 10, 30, 0, 0, { mass: 2000 });
    const r = resolveRockContact(f2, a2);
    expect(r.hit).toBe(true);
    expect(speed(a2.angVel)).toBeGreaterThan(1e-6);
  });

  it('wakes and moves a sleeping asteroid', () => {
    const a = asteroid(0, 0, 0, 50);
    expect(a.awake).toBeUndefined();
    resolveRockContact(frag(-55, 0, 0, 10, 30, 0, 0, { mass: 2000 }), a);
    expect(a.awake).toBe(true);
    expect(a.vel.x).toBeGreaterThan(0);
  });

  it('slow contact bounces but yields no damage', () => {
    const f = frag(-55, 0, 0, 10, 3, 0, 0, { mass: 2000 });
    const a = asteroid(0, 0, 0, 50);
    const r = resolveRockContact(f, a);
    expect(r.damage).toBe(0);
    expect(f.vel.x).toBeLessThan(3);
    expect(a.vel.x).toBeGreaterThan(0);
  });

  it('separation removes overlap', () => {
    const f = frag(-40, 0, 0, 10, 0, 0, 0, { mass: 2000 });
    const a = asteroid(0, 0, 0, 50);
    resolveRockContact(f, a);
    const d = Math.hypot(a.pos.x - f.pos.x, a.pos.y - f.pos.y, a.pos.z - f.pos.z);
    expect(d).toBeGreaterThanOrEqual(60 - 1e-6);
    expect(a.awake).toBe(true);
  });

  it('no hit when apart', () => {
    expect(resolveRockContact(frag(-100, 0, 0, 10, 0, 0, 0), asteroid(0, 0, 0, 50)).hit).toBe(false);
  });
});

describe('collideRocks', () => {
  it('ignores two overlapping sleeping asteroids', () => {
    const a = asteroid(0, 0, 0, 50);
    const b = asteroid(60, 0, 0, 50);
    const out = collideRocks({ asteroids: [a, b] });
    expect(out).toEqual([]);
    expect(a.pos.x).toBe(0);
    expect(b.pos.x).toBe(60);
    expect(a.awake).toBeUndefined();
  });

  it('awake asteroid hits sleeping one and reports damage', () => {
    const a = asteroid(0, 0, 0, 50, { awake: true });
    a.vel.x = 30;
    const b = asteroid(95, 0, 0, 50);
    const out = collideRocks({ asteroids: [a, b] });
    expect(out.length).toBe(1);
    expect(out[0].damage).toBeGreaterThan(0);
    expect(out[0].aKind).toBe('asteroid');
    expect(b.awake).toBe(true);
  });

  it('returns fragment hit with damage above threshold', () => {
    const a = asteroid(0, 0, 0, 50);
    const f = frag(-55, 0, 0, 10, 60, 0, 0);
    const out = collideRocks({ asteroids: [a], fragments: [f] });
    expect(out.length).toBe(1);
    expect(out[0].aKind).toBe('fragment');
    expect(out[0].bKind).toBe('asteroid');
    expect(out[0].speed).toBeGreaterThan(4);
  });

  it('no contact returned below min speed but bounce happens', () => {
    const a = asteroid(0, 0, 0, 50);
    const f = frag(-55, 0, 0, 10, 3, 0, 0);
    const out = collideRocks({ asteroids: [a], fragments: [f] });
    expect(out).toEqual([]);
    expect(a.vel.x).toBeGreaterThan(0);
  });

  it('skips young fragments and young debris', () => {
    const a = asteroid(0, 0, 0, 50);
    const f = frag(-55, 0, 0, 10, 60, 0, 0, { age: 0.2 });
    const d = frag(55, 0, 0, 8, -60, 0, 0, { maxTtl: 50, ttl: 49.9, age: undefined });
    const out = collideRocks({ asteroids: [a], fragments: [f], debris: [d] });
    expect(out).toEqual([]);
    expect(a.awake).toBeUndefined();
    expect(f.vel.x).toBe(60);
  });

  it('sibling fragments of one break ignore each other until both are FRAGMENT_SIBLING_GRACE_SEC old', () => {
    expect(FRAGMENT_SIBLING_GRACE_SEC).toBe(4);
    const mk = (age1, age2, p1 = 'ast_s', p2 = 'ast_s') => [
      frag(0, 0, 0, 20, 20, 0, 0, { age: age1, parentId: p1 }),
      frag(30, 0, 0, 20, -20, 0, 0, { age: age2, parentId: p2 }),
    ];
    let [a, b] = mk(2, 5);
    expect(collideRocks({ fragments: [a, b] })).toEqual([]);
    expect(a.vel.x).toBe(20);
    [a, b] = mk(4.5, 5);
    expect(collideRocks({ fragments: [a, b] }).length).toBe(1);
    // Fragments from different breaks still collide once past the normal grace
    [a, b] = mk(2, 2, 'ast_s', 'ast_t');
    expect(collideRocks({ fragments: [a, b] }).length).toBe(1);
  });

  it('debris vs fragment is tested, debris vs debris is not', () => {
    const f = frag(0, 0, 0, 10, 0, 0, 0);
    const d = frag(15, 0, 0, 8, -60, 0, 0);
    expect(collideRocks({ fragments: [f], debris: [d] }).length).toBe(1);
    const d1 = frag(0, 0, 0, 8, 30, 0, 0);
    const d2 = frag(10, 0, 0, 8, -30, 0, 0);
    expect(collideRocks({ debris: [d1, d2] })).toEqual([]);
  });
});
