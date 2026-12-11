import { describe, it, expect } from 'vitest';
import {
  SPATIAL_HASH_CELL_SIZE,
  SpatialHash3D,
  ensureAsteroidBody,
  collideRocks,
  FRAGMENT_SIBLING_GRACE_SEC,
} from '../../src/physics/rock-collisions.js';
import {
  updateAsteroidBodies,
  ROCK_SLEEP_SPEED,
  ROCK_SLEEP_ANG_SPEED,
} from '../../src/world/sector-generator.js';

describe('SpatialHash3D (Slice 5A)', () => {
  it('uses 500m cells by default and deduplicates multi-cell candidate pairs without pair strings', () => {
    expect(SPATIAL_HASH_CELL_SIZE).toBe(500);
    const hash = new SpatialHash3D();

    // Both spheres straddle the x=500, y=500, z=0 cell boundaries (2x2x2 cells = 8 shared cells)
    const items = [
      { id: 'a', pos: { x: 495, y: 495, z: 5 }, radius: 40 },
      { id: 'b', pos: { x: 505, y: 505, z: -5 }, radius: 40 },
      { id: 'c', pos: { x: -4000, y: 3000, z: 1200 }, radius: 30 },
    ];
    items.forEach((it, idx) => hash.insert(idx, it.pos, it.radius));

    const pairs = [];
    hash.queryPairs(items, (a, b, i, j) => {
      pairs.push([a.id, b.id, i, j]);
    });

    expect(pairs).toEqual([['a', 'b', 0, 1]]);
  });

  it('handles negative coordinates and clamps out-of-range coordinates safely to [-512, 511]', () => {
    const hash = new SpatialHash3D(500);
    const items = [
      { id: 'neg1', pos: { x: -7500, y: -4200, z: -1800 }, radius: 50 },
      { id: 'neg2', pos: { x: -7460, y: -4200, z: -1800 }, radius: 50 },
      { id: 'huge1', pos: { x: 1e9, y: -1e9, z: 1e9 }, radius: 500 },
      { id: 'huge2', pos: { x: 1e9 + 10, y: -1e9, z: 1e9 }, radius: 500 },
    ];
    items.forEach((it, idx) => hash.insert(idx, it.pos, it.radius));

    const pairs = [];
    hash.queryPairs(items, (a, b) => pairs.push([a.id, b.id]));

    expect(pairs).toEqual([
      ['neg1', 'neg2'],
      ['huge1', 'huge2'],
    ]);
  });

  it('reuses pairStamp across clear() cycles cleanly', () => {
    const hash = new SpatialHash3D(500);
    const items = [
      { id: 'a', pos: { x: 0, y: 0, z: 0 }, radius: 60 },
      { id: 'b', pos: { x: 80, y: 0, z: 0 }, radius: 60 },
    ];

    for (let frame = 0; frame < 5; frame++) {
      hash.clear();
      items.forEach((it, idx) => hash.insert(idx, it.pos, it.radius));
      const hits = [];
      hash.queryPairs(items, (a, b) => hits.push(`${a.id}-${b.id}`));
      expect(hits).toEqual(['a-b']);
    }
  });

  it('collideRocks matches expected pair rules across asteroids, fragments, and debris', () => {
    const aAwake = ensureAsteroidBody({ id: 'a1', pos: { x: 0, y: 0, z: 0 }, radius: 60, awake: true });
    aAwake.vel.x = 40;
    const aSleep = ensureAsteroidBody({ id: 'a2', pos: { x: 100, y: 0, z: 0 }, radius: 60 });
    const aSleepFar1 = ensureAsteroidBody({ id: 'a3', pos: { x: 2000, y: 0, z: 0 }, radius: 60 });
    const aSleepFar2 = ensureAsteroidBody({ id: 'a4', pos: { x: 2060, y: 0, z: 0 }, radius: 60 });

    const fragYoungSibling1 = {
      id: 'f1', parentId: 'p1', pos: { x: -1000, y: 0, z: 0 }, vel: { x: 30, y: 0, z: 0 },
      radius: 20, age: FRAGMENT_SIBLING_GRACE_SEC - 1,
    };
    const fragYoungSibling2 = {
      id: 'f2', parentId: 'p1', pos: { x: -970, y: 0, z: 0 }, vel: { x: -30, y: 0, z: 0 },
      radius: 20, age: FRAGMENT_SIBLING_GRACE_SEC + 1,
    };
    const fragOther = {
      id: 'f3', parentId: 'p2', pos: { x: -990, y: 0, z: 0 }, vel: { x: -30, y: 0, z: 0 },
      radius: 20, age: 2.0,
    };

    const deb1 = { id: 'd1', pos: { x: -2000, y: 0, z: 0 }, vel: { x: 50, y: 0, z: 0 }, radius: 15 };
    const deb2 = { id: 'd2', pos: { x: -1980, y: 0, z: 0 }, vel: { x: -50, y: 0, z: 0 }, radius: 15 };

    const hits = collideRocks({
      asteroids: [aAwake, aSleep, aSleepFar1, aSleepFar2],
      fragments: [fragYoungSibling1, fragYoungSibling2, fragOther],
      debris: [deb1, deb2],
    });

    // Should include a1-a2 and f1-f3, and exclude a3-a4 (both sleeping), f1-f2 (sibling grace), d1-d2 (debris-debris)
    const hitPairIds = hits.map((h) => [h.a.id, h.b.id].sort().join(':'));
    expect(hitPairIds).toContain('a1:a2');
    expect(hitPairIds).toContain('f1:f3');
    expect(hitPairIds).not.toContain('a3:a4');
    expect(hitPairIds).not.toContain('f1:f2');
    expect(hitPairIds).not.toContain('d1:d2');
    expect(aSleepFar1.awake).toBeUndefined();
  });
});

describe('Asteroid Sleep Thresholds (Slice 5A)', () => {
  it('exports expected sleep speed thresholds', () => {
    expect(ROCK_SLEEP_SPEED).toBe(0.3);
    expect(ROCK_SLEEP_ANG_SPEED).toBe(0.02);
  });

  it('puts slow-drifting asteroid with low spin and negligible gravity well accel to sleep', () => {
    const ast = ensureAsteroidBody({
      id: 'ast_slow',
      pos: { x: 0, y: 0, z: 0 },
      radius: 100,
      awake: true,
    });
    ast.vel = { x: 0.1, y: 0.1, z: 0 };
    ast.angVel = { x: 0.005, y: 0, z: 0 };

    updateAsteroidBodies([ast], 1 / 60, [], 7875);
    expect(ast.awake).toBe(true);

    for (let i = 0; i < 36; i++) {
      updateAsteroidBodies([ast], 1 / 60, [], 7875);
    }

    expect(ast.awake).toBe(false);
    expect(ast.vel).toEqual({ x: 0, y: 0, z: 0 });
    expect(ast.angVel).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('keeps asteroid awake when linear speed or angular speed exceeds threshold or gravity well pulls it', () => {
    const fast = ensureAsteroidBody({
      id: 'ast_fast',
      pos: { x: 0, y: 0, z: 0 },
      radius: 100,
      awake: true,
    });
    fast.vel = { x: 0.5, y: 0, z: 0 };
    fast.angVel = { x: 0, y: 0, z: 0 };

    const spinning = ensureAsteroidBody({
      id: 'ast_spin',
      pos: { x: 1000, y: 0, z: 0 },
      radius: 100,
      awake: true,
    });
    spinning.vel = { x: 0.05, y: 0, z: 0 };
    spinning.angVel = { x: 0, y: 0.05, z: 0 };

    const wellPulled = ensureAsteroidBody({
      id: 'ast_well',
      pos: { x: 2000, y: 0, z: 0 },
      radius: 100,
      awake: true,
    });
    wellPulled.vel = { x: 0.01, y: 0, z: 0 };
    wellPulled.angVel = { x: 0, y: 0, z: 0 };
    const wells = [{ pos: { x: 2300, y: 0, z: 0 }, mass: 1000, pullRadius: 1500, epsilon: 62.5 }];

    updateAsteroidBodies([fast, spinning, wellPulled], 1 / 60, wells, 7875);

    expect(fast.awake).toBe(true);
    expect(spinning.awake).toBe(true);
    expect(wellPulled.awake).toBe(true);
  });
});
