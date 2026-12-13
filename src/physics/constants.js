/**
 * BROADSIDE HYPERION — Physics Constants & Hull Specifications
 * Defines hull classes, drydock modules, thruster geometry, and global physical constants.
 */

import {
  getHullDescriptor,
  resolveHullKey,
  toWireHullKey,
} from '../../shared/hulls/hull-registry.js';
import {
  DREADNOUGHT_SHIELD_CAPSULE,
  DREADNOUGHT_TURRETS,
  DREADNOUGHT_MAIN_GUN,
  DREADNOUGHT_TORPEDO_TUBES,
} from '../../public/js/dreadnought-spec.js';
import {
  CORVETTE_FIXED_RAILGUN,
  CORVETTE_PDC_MOUNTS,
  CORVETTE_HAS_LASERS,
  CORVETTE_HAS_HYPERSPACE,
  CORVETTE_TORPEDO_TUBES,
} from '../../public/js/corvette-spec.js';
import {
  FRIGATE_SHIELD_CAPSULE,
  FRIGATE_TURRETS,
  FRIGATE_FIXED_RAILGUN,
  FRIGATE_PDC_MOUNTS,
  FRIGATE_TORPEDO_TUBES,
  FRIGATE_LASER_MAX_RANGE,
  FRIGATE_TURRET_YAW_SLEW,
  FRIGATE_TURRET_ELEV_SLEW,
  FRIGATE_TURRET_LASER_DAMAGE,
  FRIGATE_TURRET_LASER_HEAT,
  FRIGATE_TURRET_LASER_COOLDOWN,
  FRIGATE_TURRET_LASER_OVERHEAT_COOLDOWN,
  FRIGATE_TURRET_LASER_LIFETIME,
} from '../../public/js/frigate-spec.js';
import {
  BATTLESTAR_DIMS,
  BATTLESTAR_HIT_CAPSULE,
  BATTLESTAR_HYPERSPACE_REBOOT_SCALE,
  BATTLESTAR_TURRETS,
  BATTLESTAR_PDC_MOUNTS,
  BATTLESTAR_TORPEDO_TUBES,
  BATTLESTAR_TORPEDO_COOLDOWN_SEC,
  BATTLESTAR_TORPEDO_MAX,
  BATTLESTAR_TORPEDO_DAMAGE_MULT,
  BATTLESTAR_TORPEDO_SPEED_MULT,
  BATTLESTAR_LASER_MAX_RANGE,
  BATTLESTAR_TURRET_YAW_SLEW,
  BATTLESTAR_TURRET_ELEV_SLEW,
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

export const CORVETTE_SCALE = 46 / 40;
export const FRIGATE_SCALE = 300 / 60;
export const DREADNOUGHT_SCALE = 333 / 140;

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
  corvette: 1.15,
  frigate: 0.80,
  dreadnought: 0.55,
  battlestar: 0.50,
  nx01: 0.55,
});

/**
 * Returns the translational RCS thrust multiplier for a hull class or spec object.
 * Guarantees strict Corvette > Frigate > Dreadnought translational agility separation
 * while keeping rotational torque constants unchanged.
 */
export function getRcsTranslationScale(hullClassKey = 'corvette') {
  if (typeof hullClassKey === 'object' && hullClassKey !== null) {
    if (Number.isFinite(hullClassKey.rcsTranslationScale)) {
      return hullClassKey.rcsTranslationScale;
    }
    if (typeof hullClassKey.hullClassKey === 'string' && RCS_TRANSLATION_SCALE[hullClassKey.hullClassKey] !== undefined) {
      return RCS_TRANSLATION_SCALE[hullClassKey.hullClassKey];
    }
    return 1.0;
  }
  return RCS_TRANSLATION_SCALE[hullClassKey] ?? 1.0;
}

export const HULL_CLASSES = {
  corvette: {
    mass: 1000,
    length: 46,
    width: 23,
    height: 13.8,
    momentOfInertia: CORVETTE_SCALE * ((1 / 12) * 1000 * (40 * 40 + 20 * 20)),
    pitchInertia: CORVETTE_SCALE * ((1 / 12) * 1000 * (40 * 40 + 12 * 12)),
    armor: 40,
    maxHullHp: 600,
    rcsThrust: 30000,
    mainThrust: 150000,
    cruiseSpeed: 520,
    maxReactorPower: getHullDescriptor('corvette').grid.poolCap,
    maxTorpedoes: getHullDescriptor('corvette').weapons.torpedoMax,
    rollMomentOfInertia: CORVETTE_SCALE * ((1 / 6) * 1000 * (20 * 20)),
    maxManualYawRate: 1.2,
    maxManualPitchRate: 0.975,
    maxManualRollRate: 1.65,
    maxGimbalRad: MAX_GIMBAL_RAD * 1.25,
    hasShields: getHullDescriptor('corvette').shields.enabled,
    hasHyperspace: getHullDescriptor('corvette').ftl.enabled,
  },
  frigate: {
    mass: 2000,
    length: 300,
    width: 80,
    height: 120,
    momentOfInertia: FRIGATE_SCALE * ((1 / 12) * 2000 * (60 * 60 + 16 * 16)),
    pitchInertia: FRIGATE_SCALE * ((1 / 12) * 2000 * (60 * 60 + 24 * 24)),
    armor: 75,
    maxHullHp: 1200,
    rcsThrust: 42000,
    mainThrust: 210000,
    cruiseSpeed: 420,
    maxReactorPower: getHullDescriptor('frigate').grid.poolCap,
    maxTorpedoes: getHullDescriptor('frigate').weapons.torpedoMax,
    rollMomentOfInertia: FRIGATE_SCALE * 240000,
    maxManualYawRate: 0.68,
    maxManualPitchRate: 0.56,
    maxManualRollRate: 1.05,
    hitShape: 'capsule',
    shieldCapsule: FRIGATE_SHIELD_CAPSULE,
    turrets: FRIGATE_TURRETS,
    mainGun: FRIGATE_FIXED_RAILGUN,
    laserMaxRange: FRIGATE_LASER_MAX_RANGE,
    torpedoConeHalfAngle: FRIGATE_TORPEDO_TUBES.coneHalfAngle,
    torpedoTubes: FRIGATE_TORPEDO_TUBES.tubes,
    pdcMounts: FRIGATE_PDC_MOUNTS,
    turretYawSlew: FRIGATE_TURRET_YAW_SLEW,
    turretElevSlew: FRIGATE_TURRET_ELEV_SLEW,
    turretLaserDamage: FRIGATE_TURRET_LASER_DAMAGE,
    turretLaserHeat: FRIGATE_TURRET_LASER_HEAT,
    turretLaserCooldown: FRIGATE_TURRET_LASER_COOLDOWN,
    turretLaserOverheatCooldown: FRIGATE_TURRET_LASER_OVERHEAT_COOLDOWN,
    turretLaserLifetime: FRIGATE_TURRET_LASER_LIFETIME,
  },
  dreadnought: {
    mass: 5120,
    length: 333,
    width: 20 * DREADNOUGHT_SCALE,
    height: 22 * DREADNOUGHT_SCALE,
    momentOfInertia: DREADNOUGHT_SCALE * ((1 / 12) * 5120 * (140 * 140 + 20 * 20)),
    pitchInertia: DREADNOUGHT_SCALE * ((1 / 12) * 5120 * (140 * 140 + 22 * 22)),
    armor: 120,
    maxHullHp: 2400,
    rcsThrust: 72000,
    mainThrust: 288000,
    cruiseSpeed: 360,
    maxReactorPower: getHullDescriptor('dreadnought').grid.poolCap,
    maxTorpedoes: getHullDescriptor('dreadnought').weapons.torpedoMax,
    rollMomentOfInertia: DREADNOUGHT_SCALE * 860000, // explicit override (Yamato roll inertia), read by RigidBody
    maxManualYawRate: 0.18,
    maxManualPitchRate: 0.16,
    maxManualRollRate: 0.295,
    maxAutoOrientYawRate: 0.18,
    maxAutoOrientPitchRate: 0.16,
    stackGimbalTorque: true,
    hitShape: 'capsule',
    shieldCapsule: DREADNOUGHT_SHIELD_CAPSULE,
    turrets: DREADNOUGHT_TURRETS,
    mainGun: DREADNOUGHT_MAIN_GUN,
    dualFlak: getHullDescriptor('dreadnought').weapons.dualFlak,
  },
  battlestar: {
    mass: 11000,
    length: BATTLESTAR_DIMS.L,
    width: BATTLESTAR_DIMS.W,
    height: BATTLESTAR_DIMS.H,
    momentOfInertia: 360000000,
    pitchInertia: 340000000,
    armor: 180,
    maxHullHp: 4200,
    rcsThrust: 56000,
    mainThrust: 330000,
    cruiseSpeed: 350,
    maxReactorPower: getHullDescriptor('battlestar').grid.poolCap,
    maxTorpedoes: getHullDescriptor('battlestar').weapons.torpedoMax,
    torpedoCooldownSec: getHullDescriptor('battlestar').weapons.torpedoCooldownSec,
    torpedoDamageMultiplier: getHullDescriptor('battlestar').weapons.torpedoDamageMult,
    torpedoSpeedMultiplier: getHullDescriptor('battlestar').weapons.torpedoSpeedMult,
    rollMomentOfInertia: 100000000,
    maxManualYawRate: 0.075,
    maxManualPitchRate: 0.065,
    maxManualRollRate: 0.11,
    maxAutoOrientYawRate: 0.075,
    maxAutoOrientPitchRate: 0.065,
    stackGimbalTorque: false,
    maxGimbalRad: (10 * Math.PI) / 180,
    hasShields: getHullDescriptor('battlestar').shields.enabled,
    hasRailgun: getHullDescriptor('battlestar').weapons.hasRailgun,
    hasLasers: getHullDescriptor('battlestar').weapons.hasLasers,
    dualFlak: getHullDescriptor('battlestar').weapons.dualFlak,
    hyperspaceRebootScale: getHullDescriptor('battlestar').ftl.rebootScale,
    conduitDamageThreshold: 270,
    hardwareDamageScale: 0.45,
    hitShape: 'capsule',
    shieldCapsule: BATTLESTAR_HIT_CAPSULE,
    turrets: BATTLESTAR_TURRETS,
    mainGun: null,
    laserMaxRange: BATTLESTAR_LASER_MAX_RANGE,
    torpedoConeHalfAngle: BATTLESTAR_TORPEDO_TUBES.coneHalfAngle,
    torpedoTubes: BATTLESTAR_TORPEDO_TUBES.tubes,
    pdcMounts: BATTLESTAR_PDC_MOUNTS,
    turretYawSlew: BATTLESTAR_TURRET_YAW_SLEW,
    turretElevSlew: BATTLESTAR_TURRET_ELEV_SLEW,
  },
  // Enterprise NX-01: shieldless 225 m cruiser with +50% Yamato-class handling and 2340 HP.
  // Inertias are the Yamato's scaled by L ratio (yaw/pitch) and by W ratio (roll, whose
  // torque lever arm is 0.5 * width) so angular accelerations match the Yamato's before the +50% RCS boost.
  nx01: {
    mass: 5120,
    length: NX01_DIMS.L,
    width: NX01_DIMS.W,
    height: NX01_DIMS.H,
    momentOfInertia: NX01_SCALE * DREADNOUGHT_SCALE * ((1 / 12) * 5120 * (140 * 140 + 20 * 20)),
    pitchInertia: NX01_SCALE * DREADNOUGHT_SCALE * ((1 / 12) * 5120 * (140 * 140 + 22 * 22)),
    rollMomentOfInertia: NX01_ROLL_WIDTH_RATIO * DREADNOUGHT_SCALE * 860000,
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

export { getHullDescriptor, resolveHullKey, toWireHullKey };

export const CORVETTE_ARMAMENT = Object.freeze({
  hasLasers: CORVETTE_HAS_LASERS,
  mainGun: CORVETTE_FIXED_RAILGUN,
  pdcMounts: CORVETTE_PDC_MOUNTS,
  torpedoConeHalfAngle: CORVETTE_TORPEDO_TUBES.coneHalfAngle,
  torpedoTubes: CORVETTE_TORPEDO_TUBES.tubes,
});

export const FRIGATE_ARMAMENT = Object.freeze({
  hasLasers: true,
  mainGun: FRIGATE_FIXED_RAILGUN,
  turrets: FRIGATE_TURRETS,
  pdcMounts: FRIGATE_PDC_MOUNTS,
  torpedoConeHalfAngle: FRIGATE_TORPEDO_TUBES.coneHalfAngle,
  torpedoTubes: FRIGATE_TORPEDO_TUBES.tubes,
});

export const DREADNOUGHT_ARMAMENT = Object.freeze({
  hasLasers: true,
  mainGun: DREADNOUGHT_MAIN_GUN,
  turrets: DREADNOUGHT_TURRETS,
  dualFlak: true,
  torpedoConeHalfAngle: DREADNOUGHT_TORPEDO_TUBES.coneHalfAngle,
  torpedoTubes: DREADNOUGHT_TORPEDO_TUBES.tubes,
});

export const BATTLESTAR_ARMAMENT = Object.freeze({
  hasLasers: true,
  hasRailgun: false,
  mainGun: null,
  turrets: BATTLESTAR_TURRETS,
  pdcMounts: BATTLESTAR_PDC_MOUNTS,
  dualFlak: true,
  torpedoSpeedMultiplier: BATTLESTAR_TORPEDO_SPEED_MULT,
  torpedoConeHalfAngle: BATTLESTAR_TORPEDO_TUBES.coneHalfAngle,
  torpedoTubes: BATTLESTAR_TORPEDO_TUBES.tubes,
});

export { NX01_ARMAMENT };

const DEFAULT_ARMAMENT = Object.freeze({
  hasLasers: true,
  mainGun: null,
});

/**
 * Returns the armament profile for a hull class key without mutating HULL_CLASSES.
 */
export function getHullArmament(hullClassKey = 'frigate') {
  if (hullClassKey === 'corvette') return CORVETTE_ARMAMENT;
  if (hullClassKey === 'frigate') return FRIGATE_ARMAMENT;
  if (hullClassKey === 'dreadnought') return DREADNOUGHT_ARMAMENT;
  if (hullClassKey === 'battlestar') return BATTLESTAR_ARMAMENT;
  if (hullClassKey === 'nx01') return NX01_ARMAMENT;
  return DEFAULT_ARMAMENT;
}

export const SHIP_EXPLOSION_SPECS = {
  corvette: { radius: 450, maxDamage: 450, impulse: 120000 },
  frigate: { radius: 600, maxDamage: 700, impulse: 200000 },
  dreadnought: { radius: 800, maxDamage: 1100, impulse: 320000 },
  battlestar: { radius: 1000, maxDamage: 1400, impulse: 420000 },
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
export function getThrusterMounts(hullClassKey = 'corvette') {
  const hull = (typeof hullClassKey === 'object' && hullClassKey !== null)
    ? hullClassKey
    : (HULL_CLASSES[hullClassKey] || HULL_CLASSES.corvette);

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

