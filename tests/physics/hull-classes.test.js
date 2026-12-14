import { describe, it, expect } from 'vitest';
import {
  HULL_CLASSES,
  MAX_GIMBAL_RAD,
  ROCINANTE_SCALE,
  NEBULON_SCALE,
  YAMATO_SCALE,
} from '../../src/physics/constants.js';
import {
  DEG,
  NEBULON_SHIELD_CAPSULE,
  NEBULON_TURRETS,
  NEBULON_FIXED_RAILGUN,
  NEBULON_PDC_MOUNTS,
  NEBULON_TORPEDO_TUBES,
  NEBULON_LASER_MAX_RANGE,
  NEBULON_TURRET_YAW_SLEW,
  NEBULON_TURRET_ELEV_SLEW,
  NEBULON_TURRET_LASER_DAMAGE,
  NEBULON_TURRET_LASER_HEAT,
  NEBULON_TURRET_LASER_COOLDOWN,
  NEBULON_TURRET_LASER_OVERHEAT_COOLDOWN,
  NEBULON_TURRET_LASER_LIFETIME,
} from '../../public/js/nebulon-spec.js';

describe('HULL_CLASSES specs', () => {
  it('defines the upgraded corvette entry with +25% engine, gimbal, and turning specs', () => {
    expect(HULL_CLASSES.rocinante).toEqual({
      mass: 1000,
      length: 46,
      width: 23,
      height: 13.8,
      momentOfInertia: ROCINANTE_SCALE * ((1 / 12) * 1000 * (40 * 40 + 20 * 20)),
      pitchInertia: ROCINANTE_SCALE * ((1 / 12) * 1000 * (40 * 40 + 12 * 12)),
      armor: 40,
      maxHullHp: 600,
      rcsThrust: 30000,
      mainThrust: 150000,
      cruiseSpeed: 520,
      maxReactorPower: 8.8,
      maxTorpedoes: 6,
      rollMomentOfInertia: ROCINANTE_SCALE * ((1 / 6) * 1000 * (20 * 20)),
      maxManualYawRate: 1.2,
      maxManualPitchRate: 0.975,
      maxManualRollRate: 1.65,
      maxGimbalRad: MAX_GIMBAL_RAD * 1.25,
      hasShields: false,
      hasHyperspace: false,
    });
  });

  it('defines the Nebulon-B frigate entry with 4 laser turrets, fixed chin railgun, capsule hit shape, and 45 deg bow torpedo cone', () => {
    expect(HULL_CLASSES.nebulon_b).toEqual({
      mass: 2000,
      length: 300,
      width: 80,
      height: 120,
      momentOfInertia: NEBULON_SCALE * ((1 / 12) * 2000 * (60 * 60 + 16 * 16)),
      pitchInertia: NEBULON_SCALE * ((1 / 12) * 2000 * (60 * 60 + 24 * 24)),
      armor: 75,
      maxHullHp: 1200,
      rcsThrust: 42000,
      mainThrust: 210000,
      cruiseSpeed: 420,
      maxReactorPower: 8.8,
      maxTorpedoes: 8,
      rollMomentOfInertia: NEBULON_SCALE * 240000,
      maxManualYawRate: 0.68,
      maxManualPitchRate: 0.56,
      maxManualRollRate: 1.05,
      hitShape: 'capsule',
      shieldCapsule: NEBULON_SHIELD_CAPSULE,
      turrets: NEBULON_TURRETS,
      mainGun: NEBULON_FIXED_RAILGUN,
      laserMaxRange: NEBULON_LASER_MAX_RANGE,
      torpedoConeHalfAngle: 45 * DEG,
      torpedoTubes: NEBULON_TORPEDO_TUBES.tubes,
      pdcMounts: NEBULON_PDC_MOUNTS,
      turretYawSlew: NEBULON_TURRET_YAW_SLEW,
      turretElevSlew: NEBULON_TURRET_ELEV_SLEW,
      turretLaserDamage: NEBULON_TURRET_LASER_DAMAGE,
      turretLaserHeat: NEBULON_TURRET_LASER_HEAT,
      turretLaserCooldown: NEBULON_TURRET_LASER_COOLDOWN,
      turretLaserOverheatCooldown: NEBULON_TURRET_LASER_OVERHEAT_COOLDOWN,
      turretLaserLifetime: NEBULON_TURRET_LASER_LIFETIME,
    });
    expect(HULL_CLASSES.nebulon_b.turrets).toHaveLength(4);
    expect(HULL_CLASSES.nebulon_b.mainGun.id).toBe('nebulon_railgun');
    expect(HULL_CLASSES.nebulon_b.mainGun.isWaveMotionGun).toBe(false);
    expect(HULL_CLASSES.nebulon_b.torpedoConeHalfAngle).toBeCloseTo(45 * DEG, 12);
  });

  it('defines the Yamato-class dreadnought numbers', () => {
    const d = HULL_CLASSES.yamato;
    expect(d.mass).toBe(5120);
    expect(d.length).toBe(333);
    expect(d.width).toBeCloseTo(20 * YAMATO_SCALE, 6);
    expect(d.height).toBeCloseTo(22 * YAMATO_SCALE, 6);
    expect(d.momentOfInertia).toBeCloseTo(YAMATO_SCALE * ((1 / 12) * 5120 * (140 * 140 + 20 * 20)), 6);
    expect(d.pitchInertia).toBeCloseTo(YAMATO_SCALE * ((1 / 12) * 5120 * (140 * 140 + 22 * 22)), 6);
    expect(d.rollMomentOfInertia).toBeCloseTo(YAMATO_SCALE * 860000, 6);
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
    const d = HULL_CLASSES.yamato;
    expect(d.hitShape).toBe('capsule');
    expect(d.shieldCapsule).toEqual({ radius: 52.33, tipHalfLength: 176.01 });
    expect(d.turrets.length).toBe(5);
    expect(d.turrets.map((t) => t.id)).toEqual(['laser_f1', 'laser_f2', 'laser_f3', 'laser_a1', 'laser_a2']);
    expect(d.mainGun.id).toBe('main_gun');
  });

  it('keeps hull-class separation for capsule, turret, gimbal, Wave Motion Gun, and auto-orient overrides', () => {
    expect(HULL_CLASSES.rocinante.hitShape).toBeUndefined();
    expect(HULL_CLASSES.rocinante.shieldCapsule).toBeUndefined();
    expect(HULL_CLASSES.nebulon_b.hitShape).toBe('capsule');
    expect(HULL_CLASSES.nebulon_b.shieldCapsule).toEqual({ radius: 62, tipHalfLength: 162 });
    for (const key of ['rocinante', 'nebulon_b']) {
      const h = HULL_CLASSES[key];
      expect(h.maxAutoOrientYawRate).toBeUndefined();
      expect(h.maxAutoOrientPitchRate).toBeUndefined();
      expect(h.stackGimbalTorque).toBeUndefined();
    }
    expect(HULL_CLASSES.rocinante.turrets).toBeUndefined();
    expect(HULL_CLASSES.rocinante.mainGun).toBeUndefined();
    expect(HULL_CLASSES.nebulon_b.mainGun.isWaveMotionGun).toBe(false);
    expect(HULL_CLASSES.nebulon_b.maxGimbalRad).toBeUndefined();
    expect(HULL_CLASSES.yamato.maxGimbalRad).toBeUndefined();
  });
});
