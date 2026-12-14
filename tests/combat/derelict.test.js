import { describe, it, expect } from 'vitest';
import {
  DERELICT_MAX_HP,
  DERELICT_HIT_RADIUS,
  DERELICT_EXPLOSION_SPEC,
  FLAK_DERELICT_DAMAGE,
  damageDerelict,
  applyDerelictExplosionBlast,
  WeaponSystem,
} from '../../src/combat/weapons.js';
import { generateSector, updateMunitionsDerelict } from '../../src/world/sector-generator.js';
import { isPointEmptySpace } from '../../src/systems/hyperspace.js';

function makeDerelict(extra = {}) {
  return { id: 'derelict_alpha', pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, radius: 87.5, progressByShip: { a: 2 }, ...extra };
}

function makeShip(id, x, extra = {}) {
  return {
    id,
    hullClass: 'nebulon_b',
    hullHp: 500,
    armor: 0,
    shields: { hp: { fore: 200, aft: 200, port: 200, starboard: 200 } },
    body: { pos: { x, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, length: 60, mass: 1000, angle: 0, rollState: 0 },
    ...extra,
  };
}

describe('derelict constants and generator', () => {
  it('exposes the spec constants', () => {
    expect(DERELICT_MAX_HP).toBe(450);
    expect(DERELICT_HIT_RADIUS).toBe(125);
    expect(DERELICT_EXPLOSION_SPEC).toEqual({ radius: 600, maxDamage: 180, impulse: 36000 });
    expect(FLAK_DERELICT_DAMAGE).toBe(60);
  });

  it('generator initializes derelict hp state', () => {
    const d = generateSector(42).munitionsDerelict;
    expect(d.hp).toBe(450);
    expect(d.maxHp).toBe(450);
    expect(d.destroyed).toBe(false);
    expect(d.destroyedBy).toBeNull();
    expect(d.destroyCause).toBeNull();
    expect(d.blastApplied).toBe(false);
  });

  it('destroyed derelict neither drifts nor resupplies', () => {
    const d = makeDerelict({ vel: { x: 5, y: 0, z: 0 } });
    d.destroyed = true;
    const ship = makeShip('alpha', 10);
    const events = updateMunitionsDerelict(d, [ship], 1);
    expect(events).toEqual([]);
    expect(d.pos.x).toBe(0);
  });

  it('hyperspace clearance ignores a destroyed derelict', () => {
    const sector = { arenaRadius: 5250, munitionsDerelict: makeDerelict() };
    const p = { x: 100, y: 0, z: 0 };
    expect(isPointEmptySpace(p, 27, null, sector, [], 0)).toBe(false);
    sector.munitionsDerelict.destroyed = true;
    expect(isPointEmptySpace(p, 27, null, sector, [], 0)).toBe(true);
  });
});

describe('damageDerelict', () => {
  it('lazily inits hp, reduces, and records destruction', () => {
    const d = makeDerelict();
    const r1 = damageDerelict(d, 100, { cause: 'laser', sourceId: 'alpha' });
    expect(r1).toEqual({ hit: true, hp: 350, destroyed: false, justDestroyed: false });
    expect(d.maxHp).toBe(450);
    const r2 = damageDerelict(d, 500, { cause: 'railgun', sourceId: 'omega' });
    expect(r2.justDestroyed).toBe(true);
    expect(d.destroyed).toBe(true);
    expect(d.destroyedBy).toBe('omega');
    expect(d.destroyCause).toBe('railgun');
    expect(d.progressByShip).toEqual({});
    const r3 = damageDerelict(d, 50);
    expect(r3.hit).toBe(false);
    expect(r3.justDestroyed).toBe(false);
  });

  it('ignores non-positive amounts', () => {
    const d = makeDerelict();
    expect(damageDerelict(d, 0).hit).toBe(false);
    expect(d.hp).toBe(450);
  });
});

describe('applyDerelictExplosionBlast', () => {
  const rng = () => 0.5;

  it('damages a ship 100 m away per linear falloff, shields first', () => {
    const ship = makeShip('alpha', 100);
    const res = applyDerelictExplosionBlast(makeDerelict(), { ships: [ship], rng });
    const shipRadius = 60 * 0.4;
    const falloff = 1 - (100 - shipRadius) / 600;
    const expected = 180 * falloff;
    expect(res.damagedShips).toHaveLength(1);
    expect(res.damagedShips[0].rawDamage).toBeCloseTo(expected, 6);
    expect(res.damagedShips[0].shieldAbsorbed).toBeCloseTo(expected, 6);
    expect(res.damagedShips[0].hullDamage).toBe(0);
    expect(ship.hullHp).toBe(500);
  });

  it('does not affect a ship at 700 m', () => {
    const ship = makeShip('alpha', 700);
    const res = applyDerelictExplosionBlast(makeDerelict(), { ships: [ship], rng });
    expect(res.damagedShips).toEqual([]);
    expect(ship.shields.hp.fore).toBe(200);
  });

  it('intangible ships are immune', () => {
    const jumping = makeShip('alpha', 100, { hyperspace: { state: 'jumping' } });
    const transit = makeShip('omega', 100, { wormhole: { state: 'transit' } });
    const res = applyDerelictExplosionBlast(makeDerelict(), { ships: [jumping, transit], rng });
    expect(res.damagedShips).toEqual([]);
  });

  it('damages nearby asteroids and pushes debris', () => {
    const ast = { id: 'a1', pos: { x: 150, y: 0, z: 0 }, radius: 40, hp: 100, maxHp: 100, destroyed: false };
    const chunk = { pos: { x: 100, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, mass: 300 };
    const res = applyDerelictExplosionBlast(makeDerelict(), {
      asteroids: [ast],
      dynamicDebrisChunks: [chunk],
      rng,
    });
    expect(res.damagedAsteroids).toHaveLength(1);
    expect(ast.hp).toBeLessThan(100);
    expect(res.pushedDebrisCount).toBe(1);
    expect(chunk.vel.x).toBeGreaterThan(0);
  });

  it('accepts a fragments array without error', () => {
    const frag = { id: 'f', pos: { x: 50, y: 0, z: 0 }, radius: 10, hp: 40, maxHp: 40 };
    const res = applyDerelictExplosionBlast(makeDerelict(), { asteroidFragments: [frag], rng });
    expect(res.damagedFragments).toHaveLength(1);
    expect(frag.destroyed).toBe(true);
  });
});

describe('fireFlak vs derelict', () => {
  it('does 60 damage in range and none out of range', () => {
    const weapons = new WeaponSystem('nebulon_b');
    const ship = { id: 'alpha', pos: { x: 0, y: 0, z: 0 } };
    const near = makeDerelict({ pos: { x: 0, y: weapons.burstRadius + DERELICT_HIT_RADIUS - 5, z: 0 } });
    const res = weapons.fireFlak(ship, [], near);
    expect(res.derelictDamage.hit).toBe(true);
    expect(near.hp).toBe(450 - FLAK_DERELICT_DAMAGE);

    weapons.flakCooldown = 0;
    const far = makeDerelict({ pos: { x: 0, y: weapons.burstRadius + DERELICT_HIT_RADIUS + 20, z: 0 } });
    const res2 = weapons.fireFlak(ship, [], far);
    expect(res2.derelictDamage).toBeNull();
    expect(far.hp).toBeUndefined();
  });
});
