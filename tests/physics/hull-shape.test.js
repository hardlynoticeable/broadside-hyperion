import { describe, it, expect } from 'vitest';
import { RigidBody } from '../../src/physics/rigid-body.js';
import { HULL_CLASSES } from '../../src/physics/constants.js';
import {
  getShipAxisSegment,
  closestPointOnShipAxis,
  shipPointHit,
  shipHitNormal,
  shipContactWith,
  shipShipContact,
  isCapsuleHull,
} from '../../src/physics/hull-shape.js';
import { checkCircleCollision } from '../../src/physics/collisions.js';
import { bodyToWorld } from '../../public/js/dreadnought-spec.js';

const dread = (opts = {}) => new RigidBody('dreadnought', opts);

describe('hull-shape: capsule dreadnought hit test', () => {
  it('uses the capsule only for the dreadnought', () => {
    expect(isCapsuleHull(dread())).toBe(true);
    expect(isCapsuleHull(new RigidBody('frigate'))).toBe(false);
    expect(isCapsuleHull(new RigidBody('corvette'))).toBe(false);
  });

  it('axis segment is centre +/- (tipHalfLength - radius) along the nose', () => {
    const b = dread({ x: 10, y: 5, z: 2, angle: Math.PI / 2 });
    const seg = getShipAxisSegment(b);
    expect(seg.radius).toBe(22);
    expect(seg.a.x).toBeCloseTo(10, 6);
    expect(seg.a.y).toBeCloseTo(5 - 52, 6);
    expect(seg.b.y).toBeCloseTo(5 + 52, 6);
  });

  it('misses 30 m to the side and hits at 20 m (extraR 0)', () => {
    const b = dread();
    expect(shipPointHit(b, { x: 0, y: 30, z: 0 }, 0)).toBe(false);
    expect(shipPointHit(b, { x: 0, y: 20, z: 0 }, 0)).toBe(true);
    expect(shipPointHit(b, { x: 0, y: 0, z: 30 }, 0)).toBe(false);
  });

  it('hits at the bow tip (73) and misses beyond (76)', () => {
    const b = dread();
    expect(shipPointHit(b, { x: 73, y: 0, z: 0 }, 0)).toBe(true);
    expect(shipPointHit(b, { x: 76, y: 0, z: 0 }, 0)).toBe(false);
    expect(shipPointHit(b, { x: -73, y: 0, z: 0 }, 0)).toBe(true);
    expect(shipPointHit(b, { x: -76, y: 0, z: 0 }, 0)).toBe(false);
  });

  it('extraR widens the volume', () => {
    expect(shipPointHit(dread(), { x: 0, y: 28, z: 0 }, 6)).toBe(true);
  });

  it('closest axis point clamps to the segment ends', () => {
    const q = closestPointOnShipAxis(dread(), { x: 100, y: 3, z: 0 });
    expect(q.x).toBeCloseTo(52, 6);
    expect(q.y).toBeCloseTo(0, 6);
  });
});

describe('hull-shape: capsule quadrant mapping', () => {
  const quad = (b, local) => {
    const w = bodyToWorld(local, b);
    return b.getQuadrantForWorldPoint({ x: b.pos.x + w.x, y: b.pos.y + w.y, z: b.pos.z + w.z });
  };

  it('maps local surface points to quadrants at identity pose', () => {
    const b = dread();
    expect(quad(b, { x: 60, y: 21, z: 0 })).toBe('starboard');
    expect(quad(b, { x: 74, y: 0, z: 0 })).toBe('fore');
    expect(quad(b, { x: -74, y: 0, z: 0 })).toBe('aft');
    expect(quad(b, { x: 0, y: -21, z: 0 })).toBe('port');
  });

  it('is pose independent when yawed', () => {
    const b = dread({ angle: Math.PI / 2 });
    expect(quad(b, { x: 60, y: 21, z: 0 })).toBe('starboard');
    expect(quad(b, { x: 74, y: 0, z: 0 })).toBe('fore');
    expect(quad(b, { x: -74, y: 0, z: 0 })).toBe('aft');
    expect(quad(b, { x: 0, y: -21, z: 0 })).toBe('port');
  });

  it('follows the hull when rolled 180 degrees (world-space side swap)', () => {
    const b = dread({ rollAngle: Math.PI });
    // Hull-relative sides stay with the hull; in world space the starboard side now faces -Y.
    expect(quad(b, { x: 60, y: 21, z: 0 })).toBe('starboard');
    expect(quad(b, { x: 0, y: -21, z: 0 })).toBe('port');
    const worldPlusY = b.getQuadrantForWorldPoint({ x: 0, y: 21, z: 0 });
    expect(worldPlusY).toBe('port');
    const worldMinusY = b.getQuadrantForWorldPoint({ x: 0, y: -21, z: 0 });
    expect(worldMinusY).toBe('starboard');
  });
});

describe('hull-shape: sphere hull regression (frigate, corvette)', () => {
  const poses = [
    {},
    { angle: 1.1 },
    { angle: -2.4, pitch: 0.4, x: 100, y: -50, z: 30 },
    { angle: 0.7, rollAngle: Math.PI },
    { angle: 3.0, pitch: -0.5, rollAngle: 1.2, x: -20, y: 40, z: -10 },
  ];
  const coords = [-120, -45, -10, 0, 7, 25, 60, 130];

  for (const hullKey of ['frigate', 'corvette']) {
    it(`${hullKey}: shipPointHit and quadrant match the legacy formulas`, () => {
      for (const pose of poses) {
        const b = new RigidBody(hullKey, pose);
        for (const dx of coords) for (const dy of coords) for (const dz of [-30, 0, 20]) {
          const p = { x: b.pos.x + dx, y: b.pos.y + dy, z: b.pos.z + dz };
          for (const extra of [0, 5, 6]) {
            const oldDist = Math.hypot(p.x - b.pos.x, p.y - b.pos.y, (p.z ?? 0) - b.pos.z);
            const oldHit = oldDist <= extra + (b.length || 60) * 0.45;
            expect(shipPointHit(b, p, extra)).toBe(oldHit);
          }
          const oldVec = { x: p.x - b.pos.x, y: p.y - b.pos.y, z: (p.z ?? 0) - (b.pos.z ?? 0) };
          expect(shipHitNormal(b, p)).toEqual(oldVec);
          expect(b.getQuadrantForWorldPoint(p)).toBe(b.getEffectiveQuadrant(oldVec));
        }
      }
    });

    it(`${hullKey}: contacts equal checkCircleCollision at 0.4 L`, () => {
      const b = new RigidBody(hullKey, { x: 5, y: -3, z: 2, angle: 0.5 });
      const r = b.length * 0.4;
      for (const pos of [{ x: 40, y: 0, z: 0 }, { x: 5, y: 30, z: 4 }, { x: 300, y: 0, z: 0 }]) {
        expect(shipContactWith(b, pos, 12)).toEqual(checkCircleCollision(b.pos, r, pos, 12));
      }
      const o = new RigidBody(hullKey, { x: 35, y: 10, z: 0 });
      expect(shipShipContact(b, o)).toEqual(checkCircleCollision(b.pos, r, o.pos, o.length * 0.4));
    });
  }

  it('frigate hull keeps its old numbers', () => {
    expect(HULL_CLASSES.frigate.hitShape).toBeUndefined();
    expect(getShipAxisSegment(new RigidBody('frigate')).radius).toBeCloseTo(HULL_CLASSES.frigate.length * 0.45, 9);
  });
});

describe('hull-shape: capsule contacts', () => {
  it('contacts a sphere beside the beam but not 50 m away', () => {
    const b = dread();
    expect(shipContactWith(b, { x: 10, y: 30, z: 0 }, 10).hit).toBe(true);
    expect(shipContactWith(b, { x: 10, y: 50, z: 0 }, 10).hit).toBe(false);
    const col = shipContactWith(b, { x: 10, y: 30, z: 0 }, 10);
    expect(col.normal.y).toBeCloseTo(1, 6);
    expect(col.depth).toBeCloseTo(2, 6);
  });

  it('parallel dreadnoughts 30 m apart collide, 50 m apart do not', () => {
    const a = dread();
    const near = dread({ y: 30 });
    const far = dread({ y: 50 });
    const hit = shipShipContact(a, near);
    expect(hit.hit).toBe(true);
    expect(hit.depth).toBeCloseTo(14, 6);
    expect(hit.normal.y).toBeCloseTo(1, 6);
    expect(shipShipContact(a, far).hit).toBe(false);
  });

  it('crossing capsules give a unit normal from A to B and positive depth', () => {
    const a = dread();
    const b = dread({ angle: Math.PI / 2, x: 0, y: 0, z: 10 });
    const col = shipShipContact(a, b);
    expect(col.hit).toBe(true);
    expect(col.depth).toBeGreaterThan(0);
    expect(Math.hypot(col.normal.x, col.normal.y, col.normal.z)).toBeCloseTo(1, 6);
    const c = dread({ angle: Math.PI / 2, x: 20, y: 25, z: 0 });
    const col2 = shipShipContact(a, c);
    expect(col2.hit).toBe(true);
    expect(col2.normal.y).toBeGreaterThan(0.5);
    expect(Math.hypot(col2.normal.x, col2.normal.y, col2.normal.z)).toBeCloseTo(1, 6);
  });

  it('dreadnought vs frigate uses capsule against the frigate sphere', () => {
    const a = dread();
    const fr = HULL_CLASSES.frigate.length * 0.4;
    const f = new RigidBody('frigate', { y: 22 + fr - 1 });
    expect(shipShipContact(a, f).hit).toBe(true);
    const far = new RigidBody('frigate', { y: 22 + fr + 5 });
    expect(shipShipContact(a, far).hit).toBe(false);
  });
});
