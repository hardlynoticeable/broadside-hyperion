/**
 * BROADSIDE HYPERION - Asteroid breakup server functions (WI-6a)
 */
import { describe, it, expect } from 'vitest';
import {
  generateSector,
  createAsteroidFragments,
  createAsteroidDebrisChunks,
  updateAsteroidFragments,
  ageDynamicDebris,
  DYNAMIC_DEBRIS_MAX,
  FRAGMENT_RESIDUAL_SPEED,
  FRAGMENT_BURST_SPEED,
  FRAGMENT_TANGENTIAL_JITTER,
  FRAGMENT_IMPACT_KICK,
  STAGE1_BIT_SPEED,
  createSeededRng,
} from '../../src/world/sector-generator.js';
import {
  damageAsteroid,
  damageAsteroidFragment,
  applyBlastToAsteroids,
  applyBlastToFragments,
} from '../../src/combat/weapons.js';
import { computeFractureCells, hashStr } from '../../public/js/asteroid-fracture.js';

function freshAst(extra = {}) {
  return {
    id: 'asteroid_t', shapeSeed: 4242, pos: { x: 100, y: -50, z: 20 }, vel: { x: 1, y: 2, z: 0 },
    radius: 120, hp: 300, maxHp: 300, destroyed: false, ...extra,
  };
}

describe('generator shapeSeed', () => {
  it('assigns a numeric shapeSeed = hashStr(seed:id)', () => {
    const s = generateSector(12345);
    for (const a of s.asteroids) {
      expect(typeof a.shapeSeed).toBe('number');
      expect(a.shapeSeed).toBe(hashStr(`12345:${a.id}`));
    }
  });
});

describe('createAsteroidFragments', () => {
  it('creates one fragment per fracture cell, inside the parent, bursting outward', () => {
    const ast = freshAst();
    const frags = createAsteroidFragments(ast, { breakTime: 7.3, rng: createSeededRng(1) });
    const { count } = computeFractureCells(ast.shapeSeed, ast.radius);
    expect(count).toBeGreaterThanOrEqual(4);
    expect(count).toBeLessThanOrEqual(6);
    expect(frags.length).toBe(count);
    for (const f of frags) {
      const off = { x: f.pos.x - ast.pos.x, y: f.pos.y - ast.pos.y, z: f.pos.z - ast.pos.z };
      expect(Math.hypot(off.x, off.y, off.z)).toBeLessThan(ast.radius);
      const rel = { x: f.vel.x - ast.vel.x, y: f.vel.y - ast.vel.y, z: f.vel.z - ast.vel.z };
      expect(rel.x * off.x + rel.y * off.y + rel.z * off.z).toBeGreaterThan(0);
      expect(f.tier).toBe('medium');
      expect(f.isDebris).toBe(true);
      expect(f.radius).toBeGreaterThanOrEqual(18);
      expect(f.hp).toBe(Math.round(f.radius * 2.5));
      expect(f.parentId).toBe(ast.id);
      expect(f.cellCount).toBe(count);
      expect(Math.hypot(f.spinAxis.x, f.spinAxis.y, f.spinAxis.z)).toBeCloseTo(1, 6);
    }
    expect(frags.map((f) => f.id)).toEqual(frags.map((_, i) => `asteroid_t_frag_${i}`));
  });

  it('separates slowly: relative burst speed stays within FRAGMENT_BURST_SPEED + jitter + impact kick', () => {
    const ast = freshAst();
    const frags = createAsteroidFragments(ast, { rng: createSeededRng(11), impactPos: { x: 0, y: 0, z: 0 } });
    const maxRel = FRAGMENT_BURST_SPEED[1] + FRAGMENT_TANGENTIAL_JITTER + FRAGMENT_IMPACT_KICK;
    expect(maxRel).toBeLessThanOrEqual(20);
    for (const f of frags) {
      const rel = Math.hypot(f.vel.x - ast.vel.x, f.vel.y - ast.vel.y, f.vel.z - ast.vel.z);
      expect(rel).toBeGreaterThan(FRAGMENT_BURST_SPEED[0] - FRAGMENT_TANGENTIAL_JITTER - FRAGMENT_IMPACT_KICK);
      expect(rel).toBeLessThanOrEqual(maxRel + 1e-9);
      // Still well inside the stage-1 dust core (hold 0.6 s) shortly after the break
      expect(rel * 0.6).toBeLessThan(ast.radius * 0.15);
    }
  });

  it('is deterministic with a seeded rng and falls back to hashStr(id) when shapeSeed is missing', () => {
    const a = createAsteroidFragments(freshAst(), { breakTime: 3, rng: createSeededRng(9) });
    const b = createAsteroidFragments(freshAst(), { breakTime: 3, rng: createSeededRng(9) });
    expect(a).toEqual(b);
    const noSeed = freshAst({ shapeSeed: undefined });
    const f = createAsteroidFragments(noSeed, { rng: createSeededRng(9) });
    expect(f[0].shapeSeed).toBe(hashStr('asteroid_t'));
  });
});

describe('createAsteroidDebrisChunks', () => {
  it('keeps default ranges and adds rock kind + ttl', () => {
    const chunks = createAsteroidDebrisChunks(freshAst(), null, 6, createSeededRng(3));
    for (const c of chunks) {
      expect(c.radius).toBeGreaterThanOrEqual(20);
      expect(c.radius).toBeLessThanOrEqual(44);
      expect(c.kind).toBe('rock');
      expect(c.ttl).toBeGreaterThanOrEqual(40);
      expect(c.ttl).toBeLessThanOrEqual(60);
      expect(c.maxTtl).toBe(c.ttl);
    }
  });
});

describe('updateAsteroidFragments', () => {
  it('spreads fragments, decays speed toward but never below residual, culls outside arena', () => {
    const frags = createAsteroidFragments(freshAst(), { rng: createSeededRng(5) });
    const d0 = Math.hypot(frags[0].pos.x - frags[1].pos.x, frags[0].pos.y - frags[1].pos.y, frags[0].pos.z - frags[1].pos.z);
    const speed0 = Math.hypot(frags[0].vel.x, frags[0].vel.y, frags[0].vel.z);
    for (let i = 0; i < 180; i++) updateAsteroidFragments(frags, 1 / 60, [], 5250);
    const d1 = Math.hypot(frags[0].pos.x - frags[1].pos.x, frags[0].pos.y - frags[1].pos.y, frags[0].pos.z - frags[1].pos.z);
    expect(d1).toBeGreaterThan(d0);
    const speed1 = Math.hypot(frags[0].vel.x, frags[0].vel.y, frags[0].vel.z);
    expect(speed1).toBeLessThan(speed0);
    expect(speed1).toBeGreaterThanOrEqual(FRAGMENT_RESIDUAL_SPEED - 1e-9);
    expect(frags[0].age).toBeCloseTo(3, 5);
    for (let i = 0; i < 6000; i++) updateAsteroidFragments(frags, 1 / 60, [], 5250);
    for (const f of frags) expect(Math.hypot(f.vel.x, f.vel.y, f.vel.z)).toBeGreaterThanOrEqual(FRAGMENT_RESIDUAL_SPEED - 1e-9);

    const far = [{ id: 'far', pos: { x: 5300, y: 0, z: 0 }, vel: { x: 1, y: 0, z: 0 }, age: 0 }];
    const removed = updateAsteroidFragments(far, 1 / 60, [], 5250);
    expect(removed).toEqual(['far']);
    expect(far.length).toBe(0);
  });
});

describe('ageDynamicDebris', () => {
  it('expires chunks with ttl and leaves others', () => {
    const chunks = [{ id: 'a', ttl: 1 }, { id: 'b', ttl: 5 }, { id: 'c' }];
    expect(ageDynamicDebris(chunks, 2)).toBe(1);
    expect(chunks.map((c) => c.id)).toEqual(['b', 'c']);
    expect(chunks[0].ttl).toBe(3);
  });
});

describe('damageAsteroid / damageAsteroidFragment', () => {
  it('destruction spawns fragments and 4-6 small bits', () => {
    const ast = freshAst();
    const res = damageAsteroid(ast, 0, { x: 0, y: 0, z: 0 }, { shatter: true, rng: createSeededRng(2), sectorTime: 7.3 });
    expect(res.destroyed).toBe(true);
    expect(res.spawnedFragments.length).toBe(computeFractureCells(ast.shapeSeed, ast.radius).count);
    expect(res.spawnedChunks.length).toBeGreaterThanOrEqual(4);
    expect(res.spawnedChunks.length).toBeLessThanOrEqual(6);
    expect(res.spawnedFragments[0].breakTime).toBe(7.3);
    expect(STAGE1_BIT_SPEED).toEqual([18, 45]);
  });

  it('stage-1 rock bits fly within STAGE1_BIT_SPEED (plus the small vertical component)', () => {
    const ast = freshAst();
    const res = damageAsteroid(ast, 0, { x: 0, y: 0, z: 0 }, { shatter: true, rng: createSeededRng(4) });
    for (const c of res.spawnedChunks) {
      const planar = Math.hypot(c.vel.x, c.vel.y);
      expect(planar).toBeGreaterThanOrEqual(STAGE1_BIT_SPEED[0] - 1e-9);
      expect(planar).toBeLessThanOrEqual(STAGE1_BIT_SPEED[1] + 1e-9);
    }
  });

  it('non-destroying hits produce no fragments', () => {
    const res = damageAsteroid(freshAst(), 10, null, { chipDebris: true });
    expect(res.destroyed).toBe(false);
    expect(res.spawnedFragments).toEqual([]);
  });

  it('fragment: laser reduces hp; railgun destroys into 6-8 rock bits', () => {
    const frag = createAsteroidFragments(freshAst(), { rng: createSeededRng(4) })[0];
    const hp0 = frag.hp;
    const r1 = damageAsteroidFragment(frag, 18, null, { rng: createSeededRng(1) });
    expect(r1.destroyed).toBe(false);
    expect(frag.hp).toBe(hp0 - 18);
    expect(r1.spawnedChunks).toEqual([]);
    const r2 = damageAsteroidFragment(frag, 0, { x: 0, y: 0, z: 0 }, { shatter: true, rng: createSeededRng(1) });
    expect(r2.destroyed).toBe(true);
    expect(frag.destroyed).toBe(true);
    expect(r2.spawnedChunks.length).toBeGreaterThanOrEqual(6);
    expect(r2.spawnedChunks.length).toBeLessThanOrEqual(8);
    for (const c of r2.spawnedChunks) {
      expect(c.kind).toBe('rock');
      expect(c.ttl).toBeGreaterThan(0);
      expect(c.radius).toBeLessThanOrEqual(11);
    }
    expect(damageAsteroidFragment(frag, 10).hit).toBe(false);
  });
});

describe('blast helpers', () => {
  const spec = { radius: 400, maxDamage: 5000, impulse: 0 };
  it('destroying an asteroid pushes fragments into ctx.asteroidFragments', () => {
    const ast = freshAst({ hp: 10, maxHp: 10 });
    const fragments = [];
    const dyn = [];
    applyBlastToAsteroids([ast], { x: 100, y: -50, z: 20 }, spec, createSeededRng(1), {
      dynamicDebrisChunks: dyn, asteroidFragments: fragments, sectorTime: 2,
    });
    expect(ast.destroyed).toBe(true);
    expect(fragments.length).toBeGreaterThanOrEqual(4);
    expect(dyn.length).toBeGreaterThanOrEqual(4);
  });

  it('destroying a fragment pushes bits and respects the cap', () => {
    const frags = createAsteroidFragments(freshAst(), { rng: createSeededRng(4) });
    const dyn = Array.from({ length: DYNAMIC_DEBRIS_MAX }, (_, i) => ({ id: `old${i}`, pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 } }));
    const rec = applyBlastToFragments(frags, { x: 100, y: -50, z: 20 }, spec, createSeededRng(1), { dynamicDebrisChunks: dyn });
    expect(rec.length).toBe(frags.length);
    expect(frags.every((f) => f.destroyed)).toBe(true);
    expect(dyn.length).toBe(DYNAMIC_DEBRIS_MAX);
    expect(dyn[dyn.length - 1].kind).toBe('rock');
  });
});
