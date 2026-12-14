/**
 * BROADSIDE HYPERION — Physics Constants & Hull Specifications
 * Defines hull classes, drydock modules, thruster geometry, and global physical constants.
 */

import {
  getHullDescriptor,
  resolveHullKey,
  canonicalHullKey,
} from '../../shared/hulls/hull-registry.js';
import { YAMATO_SHIELD_CAPSULE, YAMATO_TURRETS, YAMATO_MAIN_GUN, YAMATO_TORPEDO_TUBES } from '../../public/js/yamato-spec.js';
import {
  ROCINANTE_FIXED_RAILGUN,
  ROCINANTE_PDC_MOUNTS,
  ROCINANTE_HAS_LASERS,
  ROCINANTE_HAS_HYPERSPACE,
  ROCINANTE_TORPEDO_TUBES,
} from '../../public/js/rocinante-spec.js';
import {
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
import {
  GALACTICA_DIMS,
  GALACTICA_HIT_CAPSULE,
  GALACTICA_HYPERSPACE_REBOOT_SCALE,
  GALACTICA_TURRETS,
  GALACTICA_PDC_MOUNTS,
  GALACTICA_TORPEDO_TUBES,
  GALACTICA_TORPEDO_COOLDOWN_SEC,
  GALACTICA_TORPEDO_MAX,
  GALACTICA_TORPEDO_DAMAGE_MULT,
  GALACTICA_TORPEDO_SPEED_MULT,
  GALACTICA_LASER_MAX_RANGE,
  GALACTICA_TURRET_YAW_SLEW,
  GALACTICA_TURRET_ELEV_SLEW,
} from '../../public/js/galactica-spec.js';

import {
  NX01_DIMS,
  NX01_SCALE,
  NX01_ROLL_WIDTH_RATIO,
  NX01_HIT_CAPSULE,
  NX01_TURRETS,
  NX01_TORPEDO_TUBES,
  NX01_TORPEDO_MAX,
  NX01_TORPEDO_DAMAGE_MULT,
  NX01_TORPEDO_COOLDOWN_SEC,
  NX01_TORPEDO_TUBE_RELOAD_SEC,
  NX01_HAS_HYPERSPACE,
  NX01_LASER_MAX_RANGE,
  NX01_TURRET_YAW_SLEW,
  NX01_TURRET_ELEV_SLEW,
  NX01_TURRET_LASER_DAMAGE,
  NX01_TURRET_LASER_HEAT,
  NX01_TURRET_LASER_COOLDOWN,
  NX01_TURRET_LASER_OVERHEAT_COOLDOWN,
  NX01_TURRET_LASER_LIFETIME,
  NX01_ARMAMENT,
} from '../../public/js/nx01-spec.js';

export const ROCINANTE_SCALE = 46 / 40;
export const NEBULON_SCALE = 300 / 60;
export const YAMATO_SCALE = 333 / 140;

export const MAX_PITCH_RAD = (80 * Math.PI) / 180;
export const MAX_GIMBAL_RAD = (20 * Math.PI) / 180;
export const SECTOR_Z_HALF_EXTENT = 2250;
export const DEFAULT_SPAWN_OFFSET_X = 3300;

export const DEFAULT_ARENA_PRESET = 'fleet';
export const ARENA_PRESETS = Object.freeze({
  duel: Object.freeze({
    key: 'duel',
    label: 'DUEL (5.6 KM)',
    arenaRadius: 5600,
    spawnOffsetX: 2000,
  }),
  fleet: Object.freeze({
    key: 'fleet',
    label: 'FLEET (7.9 KM)',
    arenaRadius: 7875,
    spawnOffsetX: 3300,
  }),
});

/**
 * Resolves an arena preset key to its immutable configuration, falling back to DEFAULT_ARENA_PRESET.
 *
 * @param {string} [presetKey]
 * @returns {{ key: string, label: string, arenaRadius: number, spawnOffsetX: number }}
 */
export function resolveArenaPreset(presetKey) {
  if (typeof presetKey === 'string' && Object.prototype.hasOwnProperty.call(ARENA_PRESETS, presetKey)) {
    return ARENA_PRESETS[presetKey];
  }
  return ARENA_PRESETS[DEFAULT_ARENA_PRESET];
}

export const CRUISE_GOVERNOR_COEFF = 0.004;

export const SHIP_PACING_SCALE = 0.60;
export const MAX_SPIN_RATE = Math.PI; // 1 revolution every 2 seconds (~3.14159 rad/s)
export const DAMPENING_FIELD_WIDTH = 1125; // outer 1125m spherical shell inside ARENA_RADIUS (6750m..7875m)
export const DAMPENING_FIELD_MAX_RATE = 0.10; // up to 10% per second decay at arena edge

export const RCS_THRUSTER_KEYS = Object.freeze([
  'bowPort',
  'bowStarboard',
  'sternPort',
  'sternStarboard',
  'dorsalRoll',
  'ventralRoll',
  'bowDorsal',
  'bowVentral',
  'sternDorsal',
  'sternVentral',
]);

export const RCS_TRANSLATION_SCALE = Object.freeze({
  rocinante: 1.15,
  nebulon_b: 0.80,
  yamato: 0.55,
  galactica: 0.50,
  nx01: 0.55,
});

/**
 * Returns the translational RCS thrust multiplier for a hull class or spec object.
 * Guarantees strict Corvette > Frigate > Dreadnought translational agility separation
 * while keeping rotational torque constants unchanged.
 */
export function getRcsTranslationScale(hullClassKey = 'rocinante') {
  if (typeof hullClassKey === 'object' && hullClassKey !== null) {
    if (Number.isFinite(hullClassKey.rcsTranslationScale)) {
      return hullClassKey.rcsTranslationScale;
    }
    const objKey = typeof hullClassKey.hullClassKey === 'string' ? canonicalHullKey(hullClassKey.hullClassKey) : null;
    if (objKey !== null && RCS_TRANSLATION_SCALE[objKey] !== undefined) {
      return RCS_TRANSLATION_SCALE[objKey];
    }
    return 1.0;
  }
  return RCS_TRANSLATION_SCALE[canonicalHullKey(hullClassKey)] ?? 1.0;
}

export const HULL_CLASSES = {
  rocinante: {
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
    maxReactorPower: getHullDescriptor('rocinante').grid.poolCap,
    maxTorpedoes: getHullDescriptor('rocinante').weapons.torpedoMax,
    rollMomentOfInertia: ROCINANTE_SCALE * ((1 / 6) * 1000 * (20 * 20)),
    maxManualYawRate: 1.2,
    maxManualPitchRate: 0.975,
    maxManualRollRate: 1.65,
    maxGimbalRad: MAX_GIMBAL_RAD * 1.25,
    hasShields: getHullDescriptor('rocinante').shields.enabled,
    hasHyperspace: getHullDescriptor('rocinante').ftl.enabled,
  },
  nebulon_b: {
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
    maxReactorPower: getHullDescriptor('nebulon_b').grid.poolCap,
    maxTorpedoes: getHullDescriptor('nebulon_b').weapons.torpedoMax,
    rollMomentOfInertia: NEBULON_SCALE * 240000,
    maxManualYawRate: 0.68,
    maxManualPitchRate: 0.56,
    maxManualRollRate: 1.05,
    hitShape: 'capsule',
    shieldCapsule: NEBULON_SHIELD_CAPSULE,
    turrets: NEBULON_TURRETS,
    mainGun: NEBULON_FIXED_RAILGUN,
    laserMaxRange: NEBULON_LASER_MAX_RANGE,
    torpedoConeHalfAngle: NEBULON_TORPEDO_TUBES.coneHalfAngle,
    torpedoTubes: NEBULON_TORPEDO_TUBES.tubes,
    pdcMounts: NEBULON_PDC_MOUNTS,
    turretYawSlew: NEBULON_TURRET_YAW_SLEW,
    turretElevSlew: NEBULON_TURRET_ELEV_SLEW,
    turretLaserDamage: NEBULON_TURRET_LASER_DAMAGE,
    turretLaserHeat: NEBULON_TURRET_LASER_HEAT,
    turretLaserCooldown: NEBULON_TURRET_LASER_COOLDOWN,
    turretLaserOverheatCooldown: NEBULON_TURRET_LASER_OVERHEAT_COOLDOWN,
    turretLaserLifetime: NEBULON_TURRET_LASER_LIFETIME,
  },
  yamato: {
    mass: 5120,
    length: 333,
    width: 20 * YAMATO_SCALE,
    height: 22 * YAMATO_SCALE,
    momentOfInertia: YAMATO_SCALE * ((1 / 12) * 5120 * (140 * 140 + 20 * 20)),
    pitchInertia: YAMATO_SCALE * ((1 / 12) * 5120 * (140 * 140 + 22 * 22)),
    armor: 120,
    maxHullHp: 2400,
    rcsThrust: 72000,
    mainThrust: 288000,
    cruiseSpeed: 360,
    maxReactorPower: getHullDescriptor('yamato').grid.poolCap,
    maxTorpedoes: getHullDescriptor('yamato').weapons.torpedoMax,
    rollMomentOfInertia: YAMATO_SCALE * 860000, // explicit override (Yamato roll inertia), read by RigidBody
    maxManualYawRate: 0.18,
    maxManualPitchRate: 0.16,
    maxManualRollRate: 0.295,
    maxAutoOrientYawRate: 0.18,
    maxAutoOrientPitchRate: 0.16,
    stackGimbalTorque: true,
    hitShape: 'capsule',
    shieldCapsule: YAMATO_SHIELD_CAPSULE,
    turrets: YAMATO_TURRETS,
    mainGun: YAMATO_MAIN_GUN,
    dualFlak: getHullDescriptor('yamato').weapons.dualFlak,
  },
  galactica: {
    mass: 11000,
    length: GALACTICA_DIMS.L,
    width: GALACTICA_DIMS.W,
    height: GALACTICA_DIMS.H,
    momentOfInertia: 360000000,
    pitchInertia: 340000000,
    armor: 180,
    maxHullHp: 4200,
    rcsThrust: 56000,
    mainThrust: 330000,
    cruiseSpeed: 350,
    maxReactorPower: getHullDescriptor('galactica').grid.poolCap,
    maxTorpedoes: getHullDescriptor('galactica').weapons.torpedoMax,
    torpedoCooldownSec: getHullDescriptor('galactica').weapons.torpedoCooldownSec,
    torpedoDamageMultiplier: getHullDescriptor('galactica').weapons.torpedoDamageMult,
    torpedoSpeedMultiplier: getHullDescriptor('galactica').weapons.torpedoSpeedMult,
    rollMomentOfInertia: 100000000,
    maxManualYawRate: 0.075,
    maxManualPitchRate: 0.065,
    maxManualRollRate: 0.11,
    maxAutoOrientYawRate: 0.075,
    maxAutoOrientPitchRate: 0.065,
    stackGimbalTorque: false,
    maxGimbalRad: (10 * Math.PI) / 180,
    hasShields: getHullDescriptor('galactica').shields.enabled,
    hasRailgun: getHullDescriptor('galactica').weapons.hasRailgun,
    hasLasers: getHullDescriptor('galactica').weapons.hasLasers,
    dualFlak: getHullDescriptor('galactica').weapons.dualFlak,
    hyperspaceRebootScale: getHullDescriptor('galactica').ftl.rebootScale,
    conduitDamageThreshold: 270,
    hardwareDamageScale: 0.45,
    hitShape: 'capsule',
    shieldCapsule: GALACTICA_HIT_CAPSULE,
    turrets: GALACTICA_TURRETS,
    mainGun: null,
    laserMaxRange: GALACTICA_LASER_MAX_RANGE,
    torpedoConeHalfAngle: GALACTICA_TORPEDO_TUBES.coneHalfAngle,
    torpedoTubes: GALACTICA_TORPEDO_TUBES.tubes,
    pdcMounts: GALACTICA_PDC_MOUNTS,
    turretYawSlew: GALACTICA_TURRET_YAW_SLEW,
    turretElevSlew: GALACTICA_TURRET_ELEV_SLEW,
  },
  // Enterprise NX-01: shieldless 225 m cruiser with +50% Yamato-class handling and 2340 HP.
  // Inertias are the Yamato's scaled by L ratio (yaw/pitch) and by W ratio (roll, whose
  // torque lever arm is 0.5 * width) so angular accelerations match the Yamato's before the +50% RCS boost.
  nx01: {
    mass: 5120,
    length: NX01_DIMS.L,
    width: NX01_DIMS.W,
    height: NX01_DIMS.H,
    momentOfInertia: NX01_SCALE * YAMATO_SCALE * ((1 / 12) * 5120 * (140 * 140 + 20 * 20)),
    pitchInertia: NX01_SCALE * YAMATO_SCALE * ((1 / 12) * 5120 * (140 * 140 + 22 * 22)),
    rollMomentOfInertia: NX01_ROLL_WIDTH_RATIO * YAMATO_SCALE * 860000,
    armor: 90,
    maxHullHp: 2340,
    rcsThrust: 108000,
    mainThrust: 288000,
    cruiseSpeed: 400,
    maxReactorPower: getHullDescriptor('nx01').grid.poolCap,
    maxTorpedoes: getHullDescriptor('nx01').weapons.torpedoMax,
    torpedoCooldownSec: getHullDescriptor('nx01').weapons.torpedoCooldownSec,
    torpedoTubeReloadSec: NX01_TORPEDO_TUBE_RELOAD_SEC,
    torpedoDamageMultiplier: getHullDescriptor('nx01').weapons.torpedoDamageMult,
    torpedoSpeedMultiplier: getHullDescriptor('nx01').weapons.torpedoSpeedMult,
    maxManualYawRate: 0.27,
    maxManualPitchRate: 0.24,
    maxManualRollRate: 0.4425,
    maxAutoOrientYawRate: 0.27,
    maxAutoOrientPitchRate: 0.24,
    stackGimbalTorque: true,
    hasShields: getHullDescriptor('nx01').shields.enabled,
    hasRailgun: getHullDescriptor('nx01').weapons.hasRailgun,
    hasFlak: getHullDescriptor('nx01').weapons.hasFlak,
    hasLasers: getHullDescriptor('nx01').weapons.hasLasers,
    hasHyperspace: getHullDescriptor('nx01').ftl.enabled,
    hitShape: 'capsule',
    shieldCapsule: NX01_HIT_CAPSULE,
    turrets: NX01_TURRETS,
    mainGun: null,
    laserMaxRange: NX01_LASER_MAX_RANGE,
    torpedoConeHalfAngle: NX01_TORPEDO_TUBES.coneHalfAngle,
    torpedoTubes: NX01_TORPEDO_TUBES.tubes,
    turretYawSlew: NX01_TURRET_YAW_SLEW,
    turretElevSlew: NX01_TURRET_ELEV_SLEW,
    turretLaserDamage: NX01_TURRET_LASER_DAMAGE,
    turretLaserHeat: NX01_TURRET_LASER_HEAT,
    turretLaserCooldown: NX01_TURRET_LASER_COOLDOWN,
    turretLaserOverheatCooldown: NX01_TURRET_LASER_OVERHEAT_COOLDOWN,
    turretLaserLifetime: NX01_TURRET_LASER_LIFETIME,
  },
};

export { getHullDescriptor, resolveHullKey };

export const ROCINANTE_ARMAMENT = Object.freeze({
  hasLasers: ROCINANTE_HAS_LASERS,
  mainGun: ROCINANTE_FIXED_RAILGUN,
  pdcMounts: ROCINANTE_PDC_MOUNTS,
  torpedoConeHalfAngle: ROCINANTE_TORPEDO_TUBES.coneHalfAngle,
  torpedoTubes: ROCINANTE_TORPEDO_TUBES.tubes,
});

export const NEBULON_ARMAMENT = Object.freeze({
  hasLasers: true,
  mainGun: NEBULON_FIXED_RAILGUN,
  turrets: NEBULON_TURRETS,
  pdcMounts: NEBULON_PDC_MOUNTS,
  torpedoConeHalfAngle: NEBULON_TORPEDO_TUBES.coneHalfAngle,
  torpedoTubes: NEBULON_TORPEDO_TUBES.tubes,
});

export const YAMATO_ARMAMENT = Object.freeze({
  hasLasers: true,
  mainGun: YAMATO_MAIN_GUN,
  turrets: YAMATO_TURRETS,
  dualFlak: true,
  torpedoConeHalfAngle: YAMATO_TORPEDO_TUBES.coneHalfAngle,
  torpedoTubes: YAMATO_TORPEDO_TUBES.tubes,
});

export const GALACTICA_ARMAMENT = Object.freeze({
  hasLasers: true,
  hasRailgun: false,
  mainGun: null,
  turrets: GALACTICA_TURRETS,
  pdcMounts: GALACTICA_PDC_MOUNTS,
  dualFlak: true,
  torpedoSpeedMultiplier: GALACTICA_TORPEDO_SPEED_MULT,
  torpedoConeHalfAngle: GALACTICA_TORPEDO_TUBES.coneHalfAngle,
  torpedoTubes: GALACTICA_TORPEDO_TUBES.tubes,
});

export { NX01_ARMAMENT };

const DEFAULT_ARMAMENT = Object.freeze({
  hasLasers: true,
  mainGun: null,
});

// Armament profile per canonical hull id; unknown hulls use DEFAULT_ARMAMENT.
const HULL_ARMAMENTS = {
  rocinante: ROCINANTE_ARMAMENT,
  nebulon_b: NEBULON_ARMAMENT,
  yamato: YAMATO_ARMAMENT,
  galactica: GALACTICA_ARMAMENT,
  nx01: NX01_ARMAMENT,
};

/**
 * Returns the armament profile for a hull class key without mutating HULL_CLASSES.
 */
export function getHullArmament(hullClassKey = 'nebulon_b') {
  return HULL_ARMAMENTS[resolveHullKey(hullClassKey, null)] ?? DEFAULT_ARMAMENT;
}

export const SHIP_EXPLOSION_SPECS = {
  rocinante: { radius: 450, maxDamage: 450, impulse: 120000 },
  nebulon_b: { radius: 600, maxDamage: 700, impulse: 200000 },
  yamato: { radius: 800, maxDamage: 1100, impulse: 320000 },
  galactica: { radius: 1000, maxDamage: 1400, impulse: 420000 },
  nx01: { radius: 600, maxDamage: 700, impulse: 200000 },
};

export const DRYDOCK_MODULES = {
  helm: {
    overdrive_rcs: {
      name: 'Overdrive RCS',
      description: 'RCS thrust and torque increased by +35%',
      thrustMultiplier: 1.35,
    },
    reinforced_prow: {
      name: 'Reinforced Prow',
      description: 'Self-collision damage reduced by 60%; ramming damage to opponent increased by +150%',
      selfDamageMultiplier: 0.4,
      targetDamageMultiplier: 2.5,
    },
    reaction_wheel: {
      name: 'Reaction Wheel',
      description: 'Generates emergency internal angular torque (0.25 * tau_rcs) even if all RCS thruster banks are unpowered or destroyed',
      emergencyTorqueFactor: 0.25,
    },
  },
  weapons: {
    heavy_torpedoes: {
      name: 'Heavy Torpedoes',
      description: 'Standard high-yield torpedoes (400 kinetic damage)',
      damage: 400,
      type: 'kinetic',
    },
    emp_torpedoes: {
      name: 'EMP Torpedoes',
      description: 'Disables a 3x3 region on enemy Engineer grid for 8.0s; 150 kinetic damage',
      damage: 150,
      empDuration: 8.0,
      type: 'emp',
    },
    swarm_missiles: {
      name: 'Swarm Missiles',
      description: 'Magazine count scaled to 16 missiles; high turning speed; 70 kinetic damage each',
      damage: 70,
      magazineCount: 16,
      type: 'swarm',
    },
  },
  engineer: {
    standard_drones: {
      name: 'Standard Drones',
      description: '3 repair drones, speed 2.0 tiles/sec, repair rate 1.5%/sec',
      droneCount: 3,
      speed: 2.0,
      repairRate: 1.5,
    },
    turbo_drones: {
      name: 'Turbo Drones',
      description: '2 high-speed repair drones, speed 3.6 tiles/sec, repair rate 1.5%/sec',
      droneCount: 2,
      speed: 3.6,
      repairRate: 1.5,
    },
    capacitor_batteries: {
      name: 'Capacitor Batteries',
      description: 'Grid spawns 2 Capacitor tiles that can store surplus power and be discharged on demand for +2 temporary power for 12 seconds',
      surgePower: 2.0,
      surgeDuration: 12,
    },
  },
};

/**
 * Returns physical coordinates { rx, ry } relative to Center of Mass and unit force direction { fx, fy }
 * in ship-local space (+x = forward/Bow, -x = aft/Stern, -y = Port, +y = Starboard).
 */
export function getThrusterMounts(hullClassKey = 'rocinante') {
  const hull = (typeof hullClassKey === 'object' && hullClassKey !== null)
    ? hullClassKey
    : (HULL_CLASSES[canonicalHullKey(hullClassKey)] || HULL_CLASSES.rocinante);

  const L = hull.length;
  const W = hull.width;
  const H = hull.height || (W * 0.6);

  return {
    mainDrive: {
      rx: -0.5 * L,
      ry: 0,
      fx: 1,
      fy: 0,
    },
    bowPort: {
      rx: 0.4 * L,
      ry: -0.5 * W,
      fx: 0,
      fy: 1,
    },
    bowStarboard: {
      rx: 0.4 * L,
      ry: 0.5 * W,
      fx: 0,
      fy: -1,
    },
    sternPort: {
      rx: -0.4 * L,
      ry: -0.5 * W,
      fx: 0,
      fy: 1,
    },
    sternStarboard: {
      rx: -0.4 * L,
      ry: 0.5 * W,
      fx: 0,
      fy: -1,
    },
    dorsalRoll: {
      rx: 0,
      ry: 0,
      fx: 0,
      fy: 0,
      rollAxis: 1,
    },
    ventralRoll: {
      rx: 0,
      ry: 0,
      fx: 0,
      fy: 0,
      rollAxis: -1,
    },
    bowDorsal: {
      rx: 0.4 * L,
      ry: 0,
      rz: 0.35 * H,
      fx: 0,
      fy: 0,
      fz: -1,
    },
    bowVentral: {
      rx: 0.4 * L,
      ry: 0,
      rz: -0.35 * H,
      fx: 0,
      fy: 0,
      fz: 1,
    },
    sternDorsal: {
      rx: -0.4 * L,
      ry: 0,
      rz: 0.35 * H,
      fx: 0,
      fy: 0,
      fz: -1,
    },
    sternVentral: {
      rx: -0.4 * L,
      ry: 0,
      rz: -0.35 * H,
      fx: 0,
      fy: 0,
      fz: 1,
    },
  };
}

export const G = 50000.0;
export const ARENA_RADIUS = 7875.0;
export const COLLISION_RESTITUTION = 0.65;

/**
 * Clamps angular velocities of a rigid body so |omega|, |pitchOmega|, |rollOmega| <= maxRate.
 *
 * @param {object} body
 * @param {number} [maxRate=MAX_SPIN_RATE]
 */
export function clampAngularVelocity(body, maxRate = MAX_SPIN_RATE) {
  if (!body) return;
  if (typeof body.omega === 'number') {
    body.omega = Math.max(-maxRate, Math.min(maxRate, body.omega));
  }
  if (typeof body.pitchOmega === 'number') {
    body.pitchOmega = Math.max(-maxRate, Math.min(maxRate, body.pitchOmega));
  }
  if (typeof body.rollOmega === 'number') {
    body.rollOmega = Math.max(-maxRate, Math.min(maxRate, body.rollOmega));
  }
}

/**
 * Computes dampening field decay strength factor [0, 1] based on distance from arena center.
 * Uses smoothstep Hermite curve across the outer spherical shell.
 *
 * @param {object} pos - { x, y, [z] }
 * @param {number} [arenaRadius=ARENA_RADIUS]
 * @param {number} [fieldWidth=DAMPENING_FIELD_WIDTH]
 * @returns {number} 0 inside boundary, up to 1.0 at arena edge
 */
export function computeDampeningFieldStrength(pos, arenaRadius = ARENA_RADIUS, fieldWidth = DAMPENING_FIELD_WIDTH) {
  if (!pos || fieldWidth <= 0 || arenaRadius <= 0) return 0;
  const dist = Math.hypot(pos.x || 0, pos.y || 0, pos.z || 0);
  const innerRadius = Math.max(0, arenaRadius - fieldWidth);
  if (dist <= innerRadius) return 0;
  const t = Math.max(0, Math.min(1, (dist - innerRadius) / fieldWidth));
  return t * t * (3 - 2 * t);
}

