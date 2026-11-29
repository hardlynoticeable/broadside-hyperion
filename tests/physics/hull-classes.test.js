import { describe, it, expect } from 'vitest';
import { HULL_CLASSES, MAX_GIMBAL_RAD } from '../../src/physics/constants.js';

describe('HULL_CLASSES specs', () => {
  it('defines the upgraded corvette entry with +25% engine, gimbal, and turning specs', () => {
    expect(HULL_CLASSES.corvette).toEqual({
      mass: 1000,
      length: 40,
      width: 20,
      height: 12,
      momentOfInertia: 166666.66666666666,
      pitchInertia: 145333.3333333333,
      armor: 40,
      maxHullHp: 600,
      rcsThrust: 30000,
      mainThrust: 150000,
      maxReactorPower: 8.8,
      maxTorpedoes: 6,
      rollMomentOfInertia: 66666.66666666666,
      maxManualYawRate: 1.2,
      maxManualPitchRate: 0.975,
      maxManualRollRate: 1.65,
      maxGimbalRad: MAX_GIMBAL_RAD * 1.25,
    });
  });

  it('keeps the frigate entry exactly as it was', () => {
    expect(HULL_CLASSES.frigate).toEqual({
      mass: 1800,
      length: 60,
      width: 28,
      height: 18,
      momentOfInertia: 657600,
      pitchInertia: 588600,
      armor: 75,
      maxHullHp: 1000,
      rcsThrust: 39000,
      mainThrust: 192000,
      maxReactorPower: 8.8,
      maxTorpedoes: 8,
      rollMomentOfInertia: 235200,
      maxManualYawRate: 0.72,
      maxManualPitchRate: 0.6,
      maxManualRollRate: 1.08,
    });
  });

  it('defines the Yamato-class dreadnought numbers', () => {
    const d = HULL_CLASSES.dreadnought;
    expect(d.mass).toBe(5120);
    expect(d.length).toBe(140);
    expect(d.width).toBe(20);
    expect(d.height).toBe(22);
    expect(d.momentOfInertia).toBeCloseTo((1 / 12) * 5120 * (140 * 140 + 20 * 20), 6);
    expect(d.pitchInertia).toBeCloseTo((1 / 12) * 5120 * (140 * 140 + 22 * 22), 6);
    expect(d.rollMomentOfInertia).toBe(860000);
    expect(d.armor).toBe(120);
    expect(d.maxHullHp).toBe(2400);
    expect(d.rcsThrust).toBe(72000);
    expect(d.mainThrust).toBe(288000);
    expect(d.maxReactorPower).toBe(12.8);
    expect(d.maxTorpedoes).toBe(12);
    expect(d.maxManualYawRate).toBe(0.18);
    expect(d.maxManualPitchRate).toBe(0.16);
    expect(d.maxManualRollRate).toBe(0.295);
    expect(d.maxAutoOrientYawRate).toBe(0.18);
    expect(d.maxAutoOrientPitchRate).toBe(0.16);
    expect(d.stackGimbalTorque).toBe(true);
  });

  it('gives the dreadnought a capsule hit shape, shield capsule, five turrets and a main gun', () => {
    const d = HULL_CLASSES.dreadnought;
    expect(d.hitShape).toBe('capsule');
    expect(d.shieldCapsule).toEqual({ radius: 22, tipHalfLength: 74 });
    expect(d.turrets.length).toBe(5);
    expect(d.turrets.map((t) => t.id)).toEqual(['laser_f1', 'laser_f2', 'laser_f3', 'laser_a1', 'laser_a2']);
    expect(d.mainGun.id).toBe('main_gun');
  });

  it('does not add capsule, turret, gimbal, or auto-orient override fields to frigate (and keeps dreadnought/corvette separation)', () => {
    for (const key of ['corvette', 'frigate']) {
      const h = HULL_CLASSES[key];
      expect(h.hitShape).toBeUndefined();
      expect(h.shieldCapsule).toBeUndefined();
      expect(h.turrets).toBeUndefined();
      expect(h.mainGun).toBeUndefined();
      expect(h.maxAutoOrientYawRate).toBeUndefined();
      expect(h.maxAutoOrientPitchRate).toBeUndefined();
      expect(h.stackGimbalTorque).toBeUndefined();
    }
    expect(HULL_CLASSES.frigate.maxGimbalRad).toBeUndefined();
    expect(HULL_CLASSES.dreadnought.maxGimbalRad).toBeUndefined();
  });
});
