import { describe, it, expect } from 'vitest';
import {
  HULL_HIT_PRIMITIVES,
  getHullHitPrimitives,
} from '../../shared/hulls/index.js';
import { RigidBody } from '../../src/physics/rigid-body.js';
import {
  closestPointOnDiscLocal,
  shouldUseCompoundPrimitives,
  getHullPrimitives,
  closestPointOnHull,
  pointDistanceToHull,
  segmentIntersectsHull,
  rayIntersectsHull,
  shipPointHit,
  shipHitNormal,
  shipContactWith,
  shipShipContact,
} from '../../src/physics/hull-shape.js';

describe('shared/hulls/hit-volumes', () => {
  it('defines frozen HULL_HIT_PRIMITIVES for all 5 canonical hulls', () => {
    expect(Object.isFrozen(HULL_HIT_PRIMITIVES)).toBe(true);
    for (const key of ['rocinante', 'nebulon_b', 'yamato', 'galactica', 'nx01']) {
      const prims = getHullHitPrimitives(key);
      expect(Array.isArray(prims)).toBe(true);
      expect(prims.length).toBeGreaterThan(0);
      expect(Object.isFrozen(prims)).toBe(true);
    }
    expect(HULL_HIT_PRIMITIVES.nx01).toHaveLength(4);
    expect(HULL_HIT_PRIMITIVES.nx01[0].type).toBe('disc');
    expect(HULL_HIT_PRIMITIVES.galactica).toHaveLength(3);
    expect(HULL_HIT_PRIMITIVES.nebulon_b).toHaveLength(4);
    expect(HULL_HIT_PRIMITIVES.yamato).toHaveLength(3);
    expect(HULL_HIT_PRIMITIVES.rocinante).toHaveLength(2);
  });

  it('resolves wire hull aliases and returns null for unknown hull keys', () => {
    expect(getHullHitPrimitives('corvette')).toBe(HULL_HIT_PRIMITIVES.rocinante);
    expect(getHullHitPrimitives('frigate')).toBe(HULL_HIT_PRIMITIVES.nebulon_b);
    expect(getHullHitPrimitives('dreadnought')).toBe(HULL_HIT_PRIMITIVES.yamato);
    expect(getHullHitPrimitives('battlestar')).toBe(HULL_HIT_PRIMITIVES.galactica);
    expect(getHullHitPrimitives('nx01')).toBe(HULL_HIT_PRIMITIVES.nx01);
    expect(getHullHitPrimitives('unknown_hull')).toBeNull();
    expect(getHullHitPrimitives(null)).toBeNull();
  });
});

describe('closestPointOnDiscLocal (rounded-disc Minkowski core)', () => {
  const disc = HULL_HIT_PRIMITIVES.nx01[0]; // center (35,0,2), normal (0,0,1), r=66, halfT=12 => coreR=54

  it('returns the query point itself when inside the rounded disc', () => {
    const inside = { x: 40, y: 10, z: 5 };
    expect(closestPointOnDiscLocal(disc, inside)).toEqual(inside);
  });

  it('projects dorsal/ventral points onto the flat face within coreR', () => {
    const above = closestPointOnDiscLocal(disc, { x: 60, y: 10, z: 30 });
    expect(above.x).toBeCloseTo(60, 6);
    expect(above.y).toBeCloseTo(10, 6);
    expect(above.z).toBeCloseTo(14, 6); // 2 + halfThickness(12)

    const below = closestPointOnDiscLocal(disc, { x: 35, y: 0, z: -20 });
    expect(below.x).toBeCloseTo(35, 6);
    expect(below.y).toBeCloseTo(0, 6);
    expect(below.z).toBeCloseTo(-10, 6); // 2 - halfThickness(12)
  });

  it('projects exterior radial points onto the rounded torus rim', () => {
    // At (35 + 100, 0, 2): core rim is (35 + 54, 0, 2), shellR = 12 => surface at (35 + 66, 0, 2) = (101, 0, 2)
    const rim = closestPointOnDiscLocal(disc, { x: 135, y: 0, z: 2 });
    expect(rim.x).toBeCloseTo(101, 6);
    expect(rim.y).toBeCloseTo(0, 6);
    expect(rim.z).toBeCloseTo(2, 6);

    // Diagonal above rim: (35 + 54 + 30, 0, 2 + 40) => distance 50 from core rim (89,0,2), scaled by 12/50
    const diag = closestPointOnDiscLocal(disc, { x: 119, y: 0, z: 42 });
    expect(diag.x).toBeCloseTo(89 + 30 * (12 / 50), 6);
    expect(diag.y).toBeCloseTo(0, 6);
    expect(diag.z).toBeCloseTo(2 + 40 * (12 / 50), 6);
  });
});

describe('shouldUseCompoundPrimitives & shield vs hullOnly routing', () => {
  it('enables compound primitives automatically for shieldless hulls and on hullOnly for shielded hulls', () => {
    const nx = new RigidBody('nx01');
    const bs = new RigidBody('battlestar');
    const fr = new RigidBody('frigate');
    const dr = new RigidBody('dreadnought');
    const co = new RigidBody('corvette');

    expect(shouldUseCompoundPrimitives(nx)).toBe(true);
    expect(shouldUseCompoundPrimitives(bs)).toBe(true);
    expect(shouldUseCompoundPrimitives({ hullClass: 'galactica' })).toBe(true);

    expect(shouldUseCompoundPrimitives(fr)).toBe(false);
    expect(shouldUseCompoundPrimitives(dr)).toBe(false);
    expect(shouldUseCompoundPrimitives(co)).toBe(false);

    expect(shouldUseCompoundPrimitives(fr, { hullOnly: true })).toBe(true);
    expect(shouldUseCompoundPrimitives(dr, { hullOnly: true })).toBe(true);
    expect(shouldUseCompoundPrimitives(co, { hullOnly: true })).toBe(true);

    expect(shouldUseCompoundPrimitives({ pos: { x: 0, y: 0, z: 0 }, length: 300 })).toBe(false);
  });

  it('distinguishes shielded capsule from compound hullOnly geometry on nebulon_b', () => {
    const fr = new RigidBody('frigate');
    // At (0, 50, 0): inside 62m shield capsule, outside thin 16m spar at z=24!
    expect(shipPointHit(fr, { x: 0, y: 50, z: 0 }, 0)).toBe(true);
    expect(shipPointHit(fr, { x: 0, y: 50, z: 0 }, 0, { hullOnly: true })).toBe(false);
    expect(pointDistanceToHull(fr, { x: 0, y: 50, z: 0 }, { hullOnly: true })).toBeGreaterThan(20);

    // Ventral fin at (-10, 0, -35): hits hullOnly
    expect(shipPointHit(fr, { x: -10, y: 0, z: -35 }, 0, { hullOnly: true })).toBe(true);
    expect(getHullPrimitives(fr, { hullOnly: true })).toHaveLength(4);
    expect(getHullPrimitives(fr)).toHaveLength(1);
  });
});

describe('Compound hull queries (nx01 & galactica, posed)', () => {
  it('accurately models NX-01 saucer disc, twin nacelles, and open gaps', () => {
    const nx = new RigidBody('nx01');
    // Saucer hit
    expect(shipPointHit(nx, { x: 35, y: 60, z: 2 }, 0)).toBe(true);
    // Above saucer dorsal face (z = 2 + 12 = 14) -> miss at z = 20
    expect(shipPointHit(nx, { x: 35, y: 0, z: 20 }, 0)).toBe(false);
    expect(pointDistanceToHull(nx, { x: 35, y: 0, z: 20 })).toBeCloseTo(6, 5);
    // Nacelle hit at (-60, ±36, 10)
    expect(shipPointHit(nx, { x: -60, y: 36, z: 10 }, 0)).toBe(true);
    expect(shipPointHit(nx, { x: -60, y: -36, z: 10 }, 0)).toBe(true);
    // Gap between nacelles far aft (-80, 0, 10) -> miss!
    expect(shipPointHit(nx, { x: -80, y: 0, z: 10 }, 0)).toBe(false);

    // Closest point on hull above saucer
    const cp = closestPointOnHull(nx, { x: 35, y: 0, z: 20 });
    expect(cp.x).toBeCloseTo(35, 5);
    expect(cp.y).toBeCloseTo(0, 5);
    expect(cp.z).toBeCloseTo(14, 5);
  });

  it('accurately models Galactica narrow bow and side flight pods', () => {
    const bs = new RigidBody('battlestar');
    // Bow spine hit (r = 48)
    expect(shipPointHit(bs, { x: 250, y: 40, z: 0 }, 0)).toBe(true);
    // Narrow bow misses at y = 70 (outside r = 48 and well forward of pod at x = 85)
    expect(shipPointHit(bs, { x: 200, y: 70, z: 0 }, 0)).toBe(false);
    // Flight pod hit at (0, -92, -6)
    expect(shipPointHit(bs, { x: 0, y: -115, z: -6 }, 0)).toBe(true);
    // Gap between spine (r=48) and pod (y=92, r=28 => inner edge 64): point at (0, 56, 20) misses
    expect(shipPointHit(bs, { x: 0, y: 56, z: 20 }, 0)).toBe(false);

    // Posed Galactica rotated 90 deg yaw (+X becomes +Y)
    const posed = new RigidBody('battlestar', { x: 100, y: 200, z: 0, angle: Math.PI / 2 });
    expect(shipPointHit(posed, { x: 100, y: 200 + 290, z: 0 }, 0)).toBe(true);
    expect(shipPointHit(posed, { x: 100 + 70, y: 200 + 200, z: 0 }, 0)).toBe(false);
    const n = shipHitNormal(posed, { x: 100, y: 200 + 300, z: 0 });
    expect(n.y).toBeCloseTo(40, 4);
  });

  it('supports segmentIntersectsHull, rayIntersectsHull, shipContactWith, and shipShipContact across disc & capsule primitives', () => {
    const nx = new RigidBody('nx01', { x: 0, y: 0, z: 0 });
    // Segment piercing saucer vertically at (35, 20, -40) -> (35, 20, +40)
    expect(segmentIntersectsHull(nx, { x: 35, y: 20, z: -40 }, { x: 35, y: 20, z: 40 }, 0)).toBe(true);
    // Segment missing between port & starboard nacelles aft
    expect(segmentIntersectsHull(nx, { x: -85, y: 0, z: -40 }, { x: -85, y: 0, z: 40 }, 0)).toBe(false);

    // Ray aimed at starboard nacelle
    expect(rayIntersectsHull(nx, { x: -60, y: 100, z: 10 }, { x: 0, y: -1, z: 0 }, 150, 0)).toBe(true);
    expect(rayIntersectsHull(nx, { x: -60, y: 100, z: 10 }, { x: 0, y: -1, z: 0 }, 40, 0)).toBe(false);

    // Sphere contact against NX-01 saucer rim
    const rimCol = shipContactWith(nx, { x: 35 + 75, y: 0, z: 2 }, 15);
    expect(rimCol.hit).toBe(true);
    expect(rimCol.depth).toBeCloseTo(66 + 15 - 75, 4);

    // Ship-vs-ship contact: NX-01 saucer against Frigate hullOnly (spar at z+24 => align at z=-10)
    const fr = new RigidBody('frigate', { x: 35, y: 70, z: -10 });
    const ss = shipShipContact(nx, fr, { hullOnly: true });
    expect(ss.hit).toBe(true);
    expect(ss.depth).toBeGreaterThan(0);

    // NX-01 vs NX-01 (disc vs disc only, aligned vertically along rim at y=108)
    const nx2 = new RigidBody('nx01', { x: 0, y: 108, z: 20 });
    const discPair = shipShipContact(nx, nx2);
    expect(discPair.hit).toBe(true);
    expect(discPair.depth).toBeCloseTo(4, 3); // 12 + 12 - (22 - 2) = 4
  });
});
