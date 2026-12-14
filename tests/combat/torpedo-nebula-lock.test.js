import { describe, it, expect } from 'vitest';
import { WeaponSystem, TORPEDO_WANDER_RATE } from '../../src/combat/weapons.js';

const DT = 0.1;

/** Deterministic pseudo-random source for wander tests. */
function seeded(seed = 7) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function setup({ targetPos = { x: 800, y: 600, z: 0 } } = {}) {
  const weapons = new WeaponSystem('nebulon_b');
  const ship = { id: 'alpha', pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 } };
  const target = { id: 'omega', pos: targetPos, vel: { x: 0, y: 0, z: 0 }, hullHp: 1000 };
  const torp = weapons.launchTorpedo(ship, 0, 'omega');
  return { weapons, torp, target };
}

const cloudAt = (x, y, r = 200) => ({ id: 'cloud', pos: { x, y, z: 0 }, radius: r });

describe('torpedo lock inside Ion Nebula', () => {
  it('is lost when it enters a cloud, and wanders instead of homing', () => {
    const { weapons, torp, target } = setup();
    // Torpedo starts inside the cloud. At ~150 m/s and 40 ticks of 0.1 s it covers 600 m,
    // so the cloud must be wider than that for the torpedo to stay inside throughout.
    const cloud = cloudAt(0, 0, 2000);
    const headingsBefore = Math.atan2(torp.vel.y, torp.vel.x);
    const rng = seeded(3);
    let maxStepRad = 0;
    let prev = headingsBefore;
    for (let i = 0; i < 40; i++) {
      weapons.updateProjectiles([torp], DT, [target], [], [cloud], [], rng);
      const h = Math.atan2(torp.vel.y, torp.vel.x);
      maxStepRad = Math.max(maxStepRad, Math.abs(h - prev));
      prev = h;
    }
    expect(torp.lost).toBe(true);
    expect(torp.lockBroken).toBe(true);
    // Heading moves randomly, but never faster than the wander rate
    expect(maxStepRad).toBeGreaterThan(0);
    expect(maxStepRad).toBeLessThanOrEqual(TORPEDO_WANDER_RATE * DT + 1e-6);
  });

  it('keeps its speed while wandering', () => {
    const { weapons, torp, target } = setup();
    const cloud = cloudAt(0, 0, 2000);
    const speed = Math.hypot(torp.vel.x, torp.vel.y, torp.vel.z);
    const rng = seeded(11);
    for (let i = 0; i < 50; i++) {
      weapons.updateProjectiles([torp], DT, [target], [], [cloud], [], rng);
    }
    expect(Math.hypot(torp.vel.x, torp.vel.y, torp.vel.z)).toBeCloseTo(speed, 3);
  });

  it('stays lost after leaving the cloud if the target is still hidden in the cloud', () => {
    // Target sits inside a cloud far from the torpedo; torpedo starts outside it
    const targetCloud = cloudAt(800, 600, 200);
    const { weapons, torp, target } = setup({ targetPos: { x: 800, y: 600, z: 0 } });
    torp.pos = { x: -200, y: 0, z: 0 };
    const rng = seeded(5);
    for (let i = 0; i < 200; i++) {
      weapons.updateProjectiles([torp], DT, [target], [], [targetCloud], [], rng);
      if (torp.destroyed) break;
    }
    expect(torp.lost).toBe(true);
  });

  it('reacquires the target after exiting the cloud when the target is visible', () => {
    // Torpedo starts inside a small cloud centered on its bow tube spawn and must leave it; target is outside any cloud
    const { weapons, torp, target } = setup({ targetPos: { x: 0, y: 2000, z: 0 } });
    const cloud = cloudAt(torp.pos.x, torp.pos.y, 60);
    const rng = seeded(9);
    // Phase 1: inside the cloud, lost
    weapons.updateProjectiles([torp], DT, [target], [], [cloud], [], rng);
    expect(torp.lost).toBe(true);
    // Move the torpedo outside the cloud, then let it fly
    torp.pos = { x: 400, y: 0, z: 0 };
    torp.vel = { x: 0, y: 150, z: 0 };
    weapons.updateProjectiles([torp], DT, [target], [], [cloud], [], rng);
    expect(torp.lost).toBe(false);
    expect(torp.lockBroken).toBe(false);
  });

  it('becomes lost when the target is hidden in a cloud while the torpedo is outside it', () => {
    const targetCloud = cloudAt(800, 600, 200);
    const { weapons, torp, target } = setup({ targetPos: { x: 800, y: 600, z: 0 } });
    torp.pos = { x: 0, y: 0, z: 0 };
    weapons.updateProjectiles([torp], DT, [target], [], [targetCloud], [], () => 0.5);
    expect(torp.lost).toBe(true);
  });

  it('keeps homing normally when neither torpedo nor target is in a cloud', () => {
    const { weapons, torp, target } = setup({ targetPos: { x: 0, y: 2000, z: 0 } });
    weapons.updateProjectiles([torp], DT, [target], [], [], [], seeded(1));
    expect(torp.lost).toBe(false);
    expect(torp.lockBroken).toBe(false);
    expect(torp.vel.y).toBeGreaterThan(0);
  });

  it('flies straight (no lost state) when the target is already destroyed', () => {
    const { weapons, torp, target } = setup({ targetPos: { x: 0, y: 2000, z: 0 } });
    target.hullHp = 0;
    const vx = torp.vel.x;
    const vy = torp.vel.y;
    weapons.updateProjectiles([torp], DT, [target], [], [], [], seeded(2));
    expect(torp.lost).toBeUndefined();
    expect(torp.vel.x).toBeCloseTo(vx, 6);
    expect(torp.vel.y).toBeCloseTo(vy, 6);
  });
});
