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
import { bodyToWorld } from '../../public/js/turret-math.js';

const dread = (opts = {}) => new RigidBody('yamato', opts);
const frig = (opts = {}) => new RigidBody('nebulon_b', opts);

const YAMATO_R = 52.33;
const YAMATO_TIP = 176.01;
const YAMATO_HALF = YAMATO_TIP - YAMATO_R; // 123.68

const NEBULON_R = 62;
const NEBULON_TIP = 162;
const NEBULON_HALF = NEBULON_TIP - NEBULON_R; // 100

describe('hull-shape: capsule hit tests (dreadnought & frigate)', () => {
  it('uses the capsule for dreadnought and frigate, and sphere for corvette', () => {
    expect(isCapsuleHull(dread())).toBe(true);
    expect(isCapsuleHull(frig())).toBe(true);
    expect(isCapsuleHull(new RigidBody('rocinante'))).toBe(false);
  });

  it('dreadnought axis segment is centre +/- (176.01 - 52.33) along the nose', () => {
    const b = dread({ x: 10, y: 5, z: 2, angle: Math.PI / 2 });
    const seg = getShipAxisSegment(b);
    expect(seg.radius).toBe(YAMATO_R);
    expect(seg.a.x).toBeCloseTo(10, 6);
    expect(seg.a.y).toBeCloseTo(5 - YAMATO_HALF, 6);
    expect(seg.b.y).toBeCloseTo(5 + YAMATO_HALF, 6);
  });

  it('frigate axis segment is centre +/- (162 - 62) along the nose', () => {
    const b = frig({ x: -12, y: 8, z: -4, angle: Math.PI / 2 });
    const seg = getShipAxisSegment(b);
    expect(seg.radius).toBe(NEBULON_R);
    expect(seg.a.x).toBeCloseTo(-12, 6);
    expect(seg.a.y).toBeCloseTo(8 - NEBULON_HALF, 6);
    expect(seg.b.y).toBeCloseTo(8 + NEBULON_HALF, 6);
  });

  it('dreadnought misses outside radius 52.33 and hits inside (extraR 0)', () => {
    const b = dread();
    expect(shipPointHit(b, { x: 0, y: 60, z: 0 }, 0)).toBe(false);
    expect(shipPointHit(b, { x: 0, y: 50, z: 0 }, 0)).toBe(true);
    expect(shipPointHit(b, { x: 0, y: 0, z: 60 }, 0)).toBe(false);
  });

  it('frigate misses outside radius 62 and hits inside (extraR 0)', () => {
    const b = frig();
    expect(shipPointHit(b, { x: 0, y: 64, z: 0 }, 0)).toBe(false);
    expect(shipPointHit(b, { x: 0, y: 60, z: 0 }, 0)).toBe(true);
    expect(shipPointHit(b, { x: 0, y: 0, z: 64 }, 0)).toBe(false);
    expect(shipPointHit(b, { x: 0, y: 0, z: 60 }, 0)).toBe(true);
    // Mid-barrel hit along X inside [ -100, +100 ]
    expect(shipPointHit(b, { x: 95, y: 60, z: 0 }, 0)).toBe(true);
    expect(shipPointHit(b, { x: 95, y: 64, z: 0 }, 0)).toBe(false);
  });

  it('dreadnought hits at the bow/stern tips (175) and misses beyond (178)', () => {
    const b = dread();
    expect(shipPointHit(b, { x: 175, y: 0, z: 0 }, 0)).toBe(true);
    expect(shipPointHit(b, { x: 178, y: 0, z: 0 }, 0)).toBe(false);
    expect(shipPointHit(b, { x: -175, y: 0, z: 0 }, 0)).toBe(true);
    expect(shipPointHit(b, { x: -178, y: 0, z: 0 }, 0)).toBe(false);
  });

  it('frigate hits at the bow/stern tips (160) and misses beyond (164)', () => {
    const b = frig();
    expect(shipPointHit(b, { x: 160, y: 0, z: 0 }, 0)).toBe(true);
    expect(shipPointHit(b, { x: 164, y: 0, z: 0 }, 0)).toBe(false);
    expect(shipPointHit(b, { x: -160, y: 0, z: 0 }, 0)).toBe(true);
    expect(shipPointHit(b, { x: -164, y: 0, z: 0 }, 0)).toBe(false);
  });

  it('extraR widens the capsule volume for both dreadnought and frigate', () => {
    expect(shipPointHit(dread(), { x: 0, y: 57, z: 0 }, 6)).toBe(true);
    expect(shipPointHit(dread(), { x: 0, y: 60, z: 0 }, 6)).toBe(false);
    expect(shipPointHit(frig(), { x: 0, y: 67, z: 0 }, 6)).toBe(true);
    expect(shipPointHit(frig(), { x: 0, y: 70, z: 0 }, 6)).toBe(false);
  });

  it('closest axis point clamps to the segment ends for dreadnought and frigate', () => {
    const qD = closestPointOnShipAxis(dread(), { x: 200, y: 3, z: 0 });
    expect(qD.x).toBeCloseTo(YAMATO_HALF, 6);
    expect(qD.y).toBeCloseTo(0, 6);

    const qF = closestPointOnShipAxis(frig(), { x: -200, y: 5, z: -2 });
    expect(qF.x).toBeCloseTo(-NEBULON_HALF, 6);
    expect(qF.y).toBeCloseTo(0, 6);
  });
});

describe('hull-shape: capsule quadrant mapping', () => {
  const quad = (b, local) => {
    const w = bodyToWorld(local, b);
    return b.getQuadrantForWorldPoint({ x: b.pos.x + w.x, y: b.pos.y + w.y, z: b.pos.z + w.z });
  };

  for (const [label, factory, tip, sideY, midX] of [
    ['yamato', dread, YAMATO_TIP, 51, 120],
    ['nebulon_b', frig, NEBULON_TIP, 60, 90],
  ]) {
    it(`${label}: maps local surface points to quadrants at identity pose`, () => {
      const b = factory();
      expect(quad(b, { x: midX, y: sideY, z: 0 })).toBe('starboard');
      expect(quad(b, { x: tip, y: 0, z: 0 })).toBe('fore');
      expect(quad(b, { x: -tip, y: 0, z: 0 })).toBe('aft');
      expect(quad(b, { x: 0, y: -sideY, z: 0 })).toBe('port');
    });

    it(`${label}: is pose independent when yawed`, () => {
      const b = factory({ angle: Math.PI / 2 });
      expect(quad(b, { x: midX, y: sideY, z: 0 })).toBe('starboard');
      expect(quad(b, { x: tip, y: 0, z: 0 })).toBe('fore');
      expect(quad(b, { x: -tip, y: 0, z: 0 })).toBe('aft');
      expect(quad(b, { x: 0, y: -sideY, z: 0 })).toBe('port');
    });

    it(`${label}: follows the hull when rolled 180 degrees (world-space side swap)`, () => {
      const b = factory({ rollAngle: Math.PI });
      // Hull-relative sides stay with the hull; in world space the starboard side now faces -Y.
      expect(quad(b, { x: midX, y: sideY, z: 0 })).toBe('starboard');
      expect(quad(b, { x: 0, y: -sideY, z: 0 })).toBe('port');
      const worldPlusY = b.getQuadrantForWorldPoint({ x: 0, y: sideY, z: 0 });
      expect(worldPlusY).toBe('port');
      const worldMinusY = b.getQuadrantForWorldPoint({ x: 0, y: -sideY, z: 0 });
      expect(worldMinusY).toBe('starboard');
    });
  }
});

describe('hull-shape: sphere fallback regression & shieldless corvette compound hull', () => {
  const poses = [
    {},
    { angle: 1.1 },
    { angle: -2.4, pitch: 0.4, x: 100, y: -50, z: 30 },
    { angle: 0.7, rollAngle: Math.PI },
    { angle: 3.0, pitch: -0.5, rollAngle: 1.2, x: -20, y: 40, z: -10 },
  ];
  const coords = [-120, -45, -10, 0, 7, 25, 60, 130];

  function makeSphereBody(pose = {}) {
    const b = new RigidBody('rocinante', pose);
    // Strip hullClassKey so hull-shape exercises the generic sphere fallback instead of rocinante compound primitives
    b.hullClassKey = null;
    b.hullClass = null;
    return b;
  }

  it('generic sphere body: shipPointHit and quadrant match the legacy formulas', () => {
    for (const pose of poses) {
      const b = makeSphereBody(pose);
      for (const dx of coords) for (const dy of coords) for (const dz of [-30, 0, 20]) {
        const p = { x: b.pos.x + dx, y: b.pos.y + dy, z: b.pos.z + dz };
        for (const extra of [0, 5, 6]) {
          const oldDist = Math.hypot(p.x - b.pos.x, p.y - b.pos.y, (p.z ?? 0) - b.pos.z);
          const oldHit = oldDist <= extra + b.length * 0.45;
          expect(shipPointHit(b, p, extra)).toBe(oldHit);
        }
        const oldVec = { x: p.x - b.pos.x, y: p.y - b.pos.y, z: (p.z ?? 0) - (b.pos.z ?? 0) };
        expect(shipHitNormal(b, p)).toEqual(oldVec);
        expect(b.getQuadrantForWorldPoint(p)).toBe(b.getEffectiveQuadrant(oldVec));
      }
    }
  });

  it('generic sphere body: contacts equal checkCircleCollision at 0.4 L', () => {
    const b = makeSphereBody({ x: 5, y: -3, z: 2, angle: 0.5 });
    const r = b.length * 0.4;
    for (const pos of [{ x: 40, y: 0, z: 0 }, { x: 5, y: 30, z: 4 }, { x: 300, y: 0, z: 0 }]) {
      expect(shipContactWith(b, pos, 12)).toEqual(checkCircleCollision(b.pos, r, pos, 12));
    }
    const o = makeSphereBody({ x: 35, y: 10, z: 0 });
    expect(shipShipContact(b, o)).toEqual(checkCircleCollision(b.pos, r, o.pos, o.length * 0.4));
  });

  it('shieldless corvette uses compound hull primitives while keeping sphere axis segment numbers', () => {
    const co = new RigidBody('rocinante');
    expect(shipPointHit(co, { x: 18, y: 5, z: 0 }, 0)).toBe(true);
    expect(shipPointHit(co, { x: 18, y: 12, z: 0 }, 0)).toBe(false);
    expect(shipPointHit(co, { x: -17, y: 9, z: 0 }, 0)).toBe(true);
    expect(HULL_CLASSES.nebulon_b.hitShape).toBe('capsule');
    expect(HULL_CLASSES.nebulon_b.shieldCapsule).toEqual({ radius: 62, tipHalfLength: 162 });
    expect(HULL_CLASSES.rocinante.hitShape).toBeUndefined();
    expect(getShipAxisSegment(co).radius).toBeCloseTo(HULL_CLASSES.rocinante.length * 0.45, 9);
  });
});

describe('hull-shape: capsule contacts', () => {
  it('contacts a sphere beside the dreadnought beam but not beyond radius + sphereR', () => {
    const b = dread();
    expect(shipContactWith(b, { x: 10, y: 60, z: 0 }, 10).hit).toBe(true);
    expect(shipContactWith(b, { x: 10, y: 70, z: 0 }, 10).hit).toBe(false);
    const col = shipContactWith(b, { x: 10, y: 60, z: 0 }, 10);
    expect(col.normal.y).toBeCloseTo(1, 6);
    expect(col.depth).toBeCloseTo(YAMATO_R + 10 - 60, 6);
  });

  it('contacts a sphere beside the frigate capsule beam', () => {
    const b = frig();
    const hitCol = shipContactWith(b, { x: 80, y: 68, z: 0 }, 10);
    expect(hitCol.hit).toBe(true);
    expect(hitCol.normal.y).toBeCloseTo(1, 6);
    expect(hitCol.depth).toBeCloseTo(NEBULON_R + 10 - 68, 6);
    expect(shipContactWith(b, { x: 80, y: 75, z: 0 }, 10).hit).toBe(false);
  });

  it('parallel dreadnoughts 90 m apart collide, 110 m apart do not', () => {
    const a = dread();
    const near = dread({ y: 90 });
    const far = dread({ y: 110 });
    const hit = shipShipContact(a, near);
    expect(hit.hit).toBe(true);
    expect(hit.depth).toBeCloseTo(2 * YAMATO_R - 90, 6);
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

  it('dreadnought vs frigate uses capsule-against-capsule contact', () => {
    const a = dread();
    const sumR = YAMATO_R + NEBULON_R; // 114.33
    const f = frig({ y: sumR - 2 });
    const col = shipShipContact(a, f);
    expect(col.hit).toBe(true);
    expect(col.depth).toBeCloseTo(2, 6);
    expect(col.normal.y).toBeCloseTo(1, 6);

    const far = frig({ y: sumR + 5 });
    expect(shipShipContact(a, far).hit).toBe(false);

    // Bow-to-bow tip contact uses tipHalfLength (176.01 + 162 = 338.01)
    const bowNear = frig({ x: YAMATO_TIP + NEBULON_TIP - 3 });
    const bowFar = frig({ x: YAMATO_TIP + NEBULON_TIP + 3 });
    expect(shipShipContact(a, bowNear).hit).toBe(true);
    expect(shipShipContact(a, bowNear).depth).toBeCloseTo(3, 5);
    expect(shipShipContact(a, bowFar).hit).toBe(false);
  });
});
