/**
 * BROADSIDE HYPERION — Authoritative Client-Side Ship & Drydock Module Specs
 *
 * Pure ES module (zero DOM, zero Three.js, zero src/ imports).
 * Every numeric value mirrors the authoritative simulation constants across:
 *   - public/js/corvette-spec.js, frigate-spec.js, dreadnought-spec.js
 *   - src/physics/constants.js, rigid-body.js
 *   - src/combat/weapons.js, shields.js
 *   - src/systems/grid-10x10.js, hyperspace.js, drones.js
 */

import {
  CORVETTE_SCALE,
  CORVETTE_DIMS,
  CORVETTE_HAS_LASERS,
  CORVETTE_HAS_HYPERSPACE,
  CORVETTE_TORPEDO_COOLDOWN_SEC,
  CORVETTE_TORPEDO_TUBES,
  CORVETTE_FIXED_RAILGUN,
  CORVETTE_PDC_MOUNTS,
} from './corvette-spec.js';

import {
  FRIGATE_DIMS,
  FRIGATE_SHIELD_CAPSULE,
  FRIGATE_TURRET_YAW_SLEW,
  FRIGATE_TURRET_ELEV_SLEW,
  FRIGATE_TURRET_LASER_DAMAGE,
  FRIGATE_TURRET_LASER_HEAT,
  FRIGATE_TURRET_LASER_COOLDOWN,
  FRIGATE_TURRET_LASER_OVERHEAT_COOLDOWN,
  FRIGATE_LASER_MAX_RANGE,
  FRIGATE_TURRET_BARRELS,
  FRIGATE_TURRETS,
  FRIGATE_FIXED_RAILGUN,
  FRIGATE_TORPEDO_COOLDOWN_SEC,
  FRIGATE_TORPEDO_TUBES,
  FRIGATE_PDC_MOUNTS,
} from './frigate-spec.js';

import {
  DEG,
  DREADNOUGHT_SCALE,
  DREADNOUGHT_TURRETS,
  DREADNOUGHT_TURRET_BARRELS,
  DREADNOUGHT_MAIN_GUN,
  DREADNOUGHT_SHIELD_CAPSULE,
  TURRET_YAW_SLEW,
  TURRET_ELEV_SLEW,
  TURRET_LASER_DAMAGE,
  TURRET_LASER_HEAT,
  TURRET_LASER_COOLDOWN,
  TURRET_LASER_OVERHEAT_COOLDOWN,
  DREADNOUGHT_LASER_MAX_RANGE,
  DREADNOUGHT_TORPEDO_COOLDOWN_SEC,
  DREADNOUGHT_TORPEDO_TUBES,
  FLAK_CENTERLINE_OVERLAP_M,
} from './dreadnought-spec.js';

import {
  BATTLESTAR_DIMS,
  BATTLESTAR_HYPERSPACE_REBOOT_SCALE,
  BATTLESTAR_TURRET_YAW_SLEW,
  BATTLESTAR_TURRET_ELEV_SLEW,
  BATTLESTAR_LASER_MAX_RANGE,
  BATTLESTAR_TURRET_BARRELS,
  BATTLESTAR_TURRETS,
  BATTLESTAR_TORPEDO_COOLDOWN_SEC,
  BATTLESTAR_TORPEDO_MAX,
  BATTLESTAR_TORPEDO_DAMAGE_MULT,
  BATTLESTAR_TORPEDO_SPEED_MULT,
  BATTLESTAR_TORPEDO_TUBES,
  BATTLESTAR_PDC_MOUNTS,
} from './galactica-spec.js';

function deepFreeze(obj) {
  if (obj === null || typeof obj !== 'object') return obj;
  Object.freeze(obj);
  for (const key of Object.keys(obj)) {
    deepFreeze(obj[key]);
  }
  return obj;
}

const SHARED_HYPERSPACE = {
  chargeSec: 10.0,
  warpSec: 2.2,
  rebootStage1Sec: 4.0,
  rebootTotalSec: 7.0,
  boostStage1Sec: 3.0,
  boostTotalSec: 5.5,
  damagedStage1Sec: 5.0,
  damagedTotalSec: 8.5,
  minJumpDist: 1800,
  maxJumpDist: 6300,
  coneHalfDeg: 60,
};

const SHARED_SHIELD_RATES = {
  regenPctPerSec: 0.025,
  boostRegenMult: 1.35,
  dischargePctPerSec: 0.05,
  overcapDecayPctPerSec: 0.02,
};

export const TEAM_REGISTRIES = deepFreeze({
  alpha: {
    callsign: 'UNS HYPERION',
    faction: 'TERRAN SECTOR COMMAND',
    colorHex: '#38bdf8',
  },
  omega: {
    callsign: 'KRS VANGUARD',
    faction: 'KORATH COMBAT FLOTILLA',
    colorHex: '#f43f5e',
  },
});

export const DRYDOCK_MODULE_SPECS = deepFreeze({
  helm: {
    overdrive_rcs: {
      id: 'overdrive_rcs',
      name: 'Overdrive RCS',
      shortTag: 'RCS +35%',
      description: 'RCS thrust and torque increased by +35%',
      effects: {
        thrustMultiplier: 1.35,
      },
    },
    reinforced_prow: {
      id: 'reinforced_prow',
      name: 'Reinforced Prow',
      shortTag: 'RAM +150%',
      description: 'Self-collision damage reduced by 60%; ramming damage to opponent increased by +150%',
      effects: {
        selfDamageMultiplier: 0.4,
        targetDamageMultiplier: 2.5,
      },
    },
    reaction_wheel: {
      id: 'reaction_wheel',
      name: 'Reaction Wheel',
      shortTag: 'GYRO 25%',
      description: 'Generates emergency internal angular torque (0.25 * tau_rcs) even if all RCS thruster banks are unpowered or destroyed',
      effects: {
        emergencyTorqueFactor: 0.25,
      },
    },
  },
  weapons: {
    heavy_torpedoes: {
      id: 'heavy_torpedoes',
      name: 'Heavy Torpedoes',
      shortTag: '400 DMG',
      description: 'Standard high-yield torpedoes (400 kinetic damage)',
      effects: {
        damage: 400,
        type: 'kinetic',
      },
    },
    emp_torpedoes: {
      id: 'emp_torpedoes',
      name: 'EMP Torpedoes',
      shortTag: 'EMP 8.0s',
      description: 'Disables a 3x3 region on enemy Engineer grid for 8.0s; 150 kinetic damage',
      effects: {
        damage: 150,
        empDuration: 8.0,
        type: 'emp',
      },
    },
    swarm_missiles: {
      id: 'swarm_missiles',
      name: 'Swarm Missiles',
      shortTag: '16x SWARM',
      description: 'Magazine count scaled to 16 missiles; high turning speed; 70 kinetic damage each',
      effects: {
        damage: 70,
        magazineCount: 16,
        type: 'swarm',
      },
    },
  },
  engineer: {
    standard_drones: {
      id: 'standard_drones',
      name: 'Standard Drones',
      shortTag: '3x @ 2.0',
      description: '3 repair drones, speed 2.0 tiles/sec, repair rate 1.5%/sec',
      effects: {
        droneCount: 3,
        speed: 2.0,
        repairRate: 1.5,
      },
    },
    turbo_drones: {
      id: 'turbo_drones',
      name: 'Turbo Drones',
      shortTag: '2x @ 3.6',
      description: '2 high-speed repair drones, speed 3.6 tiles/sec, repair rate 1.5%/sec',
      effects: {
        droneCount: 2,
        speed: 3.6,
        repairRate: 1.5,
      },
    },
    capacitor_batteries: {
      id: 'capacitor_batteries',
      name: 'Capacitor Batteries',
      shortTag: '+2.0 SURGE',
      description: 'Grid spawns 2 Capacitor tiles that can store surplus power and be discharged on demand for +2 temporary power for 12 seconds',
      effects: {
        surgePower: 2.0,
        surgeDuration: 12,
      },
    },
  },
});

export const SHIP_SPECS = deepFreeze({
  corvette: {
    id: 'corvette',
    name: 'ROCINANTE',
    hullClassName: 'CORVETTE',
    classification: 'FAST ATTACK CORVETTE',
    registryPrefix: 'MCRN-157',
    role: 'INTERCEPTOR / RAILGUN STRIKER',
    summary: 'Compact high-thrust Epstein-drive gunship built around a rapid-cycling fixed bow railgun, six overlapping PDC turrets, and zero laser turrets.',
    dimensions: {
      length: CORVETTE_DIMS.L,
      width: CORVETTE_DIMS.W,
      height: CORVETTE_DIMS.H,
    },
    mass: 1000,
    armor: 40,
    maxHullHp: 600,
    hasHyperspace: CORVETTE_HAS_HYPERSPACE,
    explosion: {
      radius: 450,
      maxDamage: 450,
      impulse: 120000,
    },
    shields: {
      shape: 'sphere',
      radius: Math.round(28 * CORVETTE_SCALE * 10) / 10,
      tipHalfLength: null,
      quadrants: {
        fore: 160,
        port: 160,
        starboard: 160,
        aft: 160,
      },
      totalHp: 640,
      ...SHARED_SHIELD_RATES,
    },
    propulsion: {
      mainThrust: 150000,
      maxGimbalDeg: 25,
      rcsThrust: 30000,
      rcsTranslationScale: 1.15,
      manualYawRate: 1.2,
      manualPitchRate: 0.975,
      manualRollRate: 1.65,
      autoOrientYawRate: 2.1,
      autoOrientPitchRate: 1.8,
      rcsJetCount: 10,
      stackGimbalTorque: false,
      engineNozzleCount: 1,
    },
    hyperspace: {
      equipped: false,
      chargeSec: 0,
      warpSec: 0,
      rebootStage1Sec: 0,
      rebootTotalSec: 0,
      boostStage1Sec: 0,
      boostTotalSec: 0,
      damagedStage1Sec: 0,
      damagedTotalSec: 0,
      minJumpDist: 0,
      maxJumpDist: 0,
      coneHalfDeg: 0,
    },
    armament: {
      lasers: {
        equipped: CORVETTE_HAS_LASERS,
        count: 0,
        barrelsPerTurret: 0,
        turretLayout: 'NONE (RAILGUN + PDC PLATFORM)',
        damagePerBolt: 0,
        shieldMultiplier: 2.0,
        heatPerBolt: 0,
        cooldownSec: 0,
        overheatCooldownSec: 0,
        maxRange: 0,
        yawHalfArcDeg: 0,
        elevMinDeg: 0,
        elevMaxDeg: 0,
        yawSlewDegPerSec: 0,
        elevSlewDegPerSec: 0,
      },
      railgun: {
        name: 'FIXED BOW RAILGUN',
        mountType: 'FIXED BOW',
        baseDamage: CORVETTE_FIXED_RAILGUN.baseDamage,
        chargeTimeSec: CORVETTE_FIXED_RAILGUN.chargeTime,
        cooldownSec: CORVETTE_FIXED_RAILGUN.cooldown,
        coneHalfDeg: Math.round(CORVETTE_FIXED_RAILGUN.coneHalfAngle / DEG),
        slugSpeed: 900,
        slugRadius: CORVETTE_FIXED_RAILGUN.slugRadius,
        maxRange: CORVETTE_FIXED_RAILGUN.maxRange,
        isWaveMotionGun: CORVETTE_FIXED_RAILGUN.isWaveMotionGun,
      },
      flak: {
        name: '6x ARTICULATED PDC',
        mountCount: CORVETTE_PDC_MOUNTS.length,
        burstRadius: 300,
        cooldownSec: 2.0,
        derelictDamage: 60,
        dualBatteries: false,
        centerlineOverlapM: 0,
      },
      torpedoes: {
        name: 'TWIN BOW TUBES',
        tubeCount: CORVETTE_TORPEDO_TUBES.tubes.length,
        maxCapacity: 6,
        cooldownSec: CORVETTE_TORPEDO_COOLDOWN_SEC,
        damage: 400,
        empDurationSec: 0,
        speed: 150,
        lifetimeSec: 25.0,
        coneHalfDeg: Math.round(CORVETTE_TORPEDO_TUBES.coneHalfAngle / DEG),
      },
    },
    engineering: {
      gridRows: 10,
      gridCols: 14,
      isDualGrid: false,
      activeTiles: 140,
      bridgeCount: 0,
      reactors: 1,
      coolants: 1,
      capacitors: 2,
      basePowerPool: 8.8,
      activeSystems: 9,
      totalSystems: 11,
      disabledSystems: ['weapons_laser', 'hyperspace'],
      sideSupplyRatio: 0.70,
      boostTargetRatio: 1.2,
    },
    ratings: {
      speed: 95,
      agility: 96,
      hullArmor: 32,
      shields: 58,
      firepower: 62,
      engineering: 68,
    },
  },

  frigate: {
    id: 'frigate',
    name: 'NEBULON-B',
    hullClassName: 'FRIGATE',
    classification: 'EF76 ESCORT FRIGATE',
    registryPrefix: 'EF-76',
    role: 'MULTI-ROLE LINE BRAWLER',
    summary: 'Balanced escort frigate featuring reinforced 300 HP fore shields, four twin-barrel laser turrets, a fixed chin railgun, and four spar flak mounts.',
    dimensions: {
      length: FRIGATE_DIMS.L,
      width: FRIGATE_DIMS.W,
      height: FRIGATE_DIMS.H,
    },
    mass: 2000,
    armor: 75,
    maxHullHp: 1200,
    explosion: {
      radius: 600,
      maxDamage: 700,
      impulse: 200000,
    },
    shields: {
      shape: 'capsule',
      radius: FRIGATE_SHIELD_CAPSULE.radius,
      tipHalfLength: FRIGATE_SHIELD_CAPSULE.tipHalfLength,
      quadrants: {
        fore: 300,
        port: 200,
        starboard: 200,
        aft: 200,
      },
      totalHp: 900,
      ...SHARED_SHIELD_RATES,
    },
    propulsion: {
      mainThrust: 210000,
      maxGimbalDeg: 20,
      rcsThrust: 42000,
      rcsTranslationScale: 0.80,
      manualYawRate: 0.68,
      manualPitchRate: 0.56,
      manualRollRate: 1.05,
      autoOrientYawRate: 2.1,
      autoOrientPitchRate: 1.8,
      rcsJetCount: 10,
      stackGimbalTorque: false,
      engineNozzleCount: 7,
    },
    hyperspace: { equipped: true, ...SHARED_HYPERSPACE },
    armament: {
      lasers: {
        equipped: true,
        count: FRIGATE_TURRETS.length,
        barrelsPerTurret: FRIGATE_TURRET_BARRELS.nebulon.offsets.length,
        turretLayout: '4x TWIN (FWD DORSAL / FWD VENTRAL / PORT / STBD)',
        damagePerBolt: FRIGATE_TURRET_LASER_DAMAGE,
        shieldMultiplier: 2.0,
        heatPerBolt: FRIGATE_TURRET_LASER_HEAT,
        cooldownSec: FRIGATE_TURRET_LASER_COOLDOWN,
        overheatCooldownSec: FRIGATE_TURRET_LASER_OVERHEAT_COOLDOWN,
        maxRange: FRIGATE_LASER_MAX_RANGE,
        yawHalfArcDeg: Math.round(FRIGATE_TURRETS[0].yawHalfArc / DEG),
        elevMinDeg: Math.round(Math.min(...FRIGATE_TURRETS.map(t => t.elevMin)) / DEG),
        elevMaxDeg: Math.round(Math.max(...FRIGATE_TURRETS.map(t => t.elevMax)) / DEG),
        yawSlewDegPerSec: Math.round(FRIGATE_TURRET_YAW_SLEW / DEG),
        elevSlewDegPerSec: Math.round(FRIGATE_TURRET_ELEV_SLEW / DEG),
      },
      railgun: {
        name: 'CHIN RAILGUN',
        mountType: 'FIXED CHIN',
        baseDamage: FRIGATE_FIXED_RAILGUN.baseDamage,
        chargeTimeSec: FRIGATE_FIXED_RAILGUN.chargeTime,
        cooldownSec: FRIGATE_FIXED_RAILGUN.cooldown,
        coneHalfDeg: Math.round(FRIGATE_FIXED_RAILGUN.coneHalfAngle / DEG),
        slugSpeed: 900,
        slugRadius: FRIGATE_FIXED_RAILGUN.slugRadius,
        maxRange: FRIGATE_FIXED_RAILGUN.maxRange,
        isWaveMotionGun: FRIGATE_FIXED_RAILGUN.isWaveMotionGun,
      },
      flak: {
        name: '4x SPAR PD FLAK',
        mountCount: FRIGATE_PDC_MOUNTS.length,
        burstRadius: 300,
        cooldownSec: 2.0,
        derelictDamage: 60,
        dualBatteries: false,
        centerlineOverlapM: 0,
      },
      torpedoes: {
        name: 'TWIN BOW TUBES',
        tubeCount: FRIGATE_TORPEDO_TUBES.tubes.length,
        maxCapacity: 8,
        cooldownSec: FRIGATE_TORPEDO_COOLDOWN_SEC,
        damage: 400,
        empDurationSec: 0,
        speed: 150,
        lifetimeSec: 25.0,
        coneHalfDeg: Math.round(FRIGATE_TORPEDO_TUBES.coneHalfAngle / DEG),
      },
    },
    engineering: {
      gridRows: 10,
      gridCols: 14,
      isDualGrid: false,
      activeTiles: 140,
      bridgeCount: 0,
      reactors: 1,
      coolants: 1,
      capacitors: 2,
      basePowerPool: 8.8,
      activeSystems: 11,
      totalSystems: 11,
      disabledSystems: [],
      sideSupplyRatio: 0.70,
      boostTargetRatio: 1.2,
    },
    ratings: {
      speed: 68,
      agility: 64,
      hullArmor: 62,
      shields: 82,
      firepower: 78,
      engineering: 64,
    },
  },

  dreadnought: {
    id: 'dreadnought',
    name: 'YAMATO',
    hullClassName: 'DREADNOUGHT',
    classification: 'HEAVY DREADNOUGHT',
    registryPrefix: 'BBY-01',
    role: 'SIEGE BATTLESHIP / WAVE MOTION PLATFORM',
    summary: 'Armored capital warship mounting five triple-barrel laser turrets, dual broadside flak batteries, a 21x11 dual-reactor grid, and the axial Wave Motion Gun.',
    dimensions: {
      length: 333,
      width: 20 * DREADNOUGHT_SCALE,
      height: 22 * DREADNOUGHT_SCALE,
    },
    mass: 5120,
    armor: 120,
    maxHullHp: 2400,
    explosion: {
      radius: 800,
      maxDamage: 1100,
      impulse: 320000,
    },
    shields: {
      shape: 'capsule',
      radius: DREADNOUGHT_SHIELD_CAPSULE.radius,
      tipHalfLength: DREADNOUGHT_SHIELD_CAPSULE.tipHalfLength,
      quadrants: {
        fore: 260,
        port: 260,
        starboard: 260,
        aft: 260,
      },
      totalHp: 1040,
      ...SHARED_SHIELD_RATES,
    },
    propulsion: {
      mainThrust: 288000,
      maxGimbalDeg: 20,
      rcsThrust: 72000,
      rcsTranslationScale: 0.55,
      manualYawRate: 0.18,
      manualPitchRate: 0.16,
      manualRollRate: 0.295,
      autoOrientYawRate: 0.18,
      autoOrientPitchRate: 0.16,
      rcsJetCount: 10,
      stackGimbalTorque: true,
      engineNozzleCount: 1,
    },
    hyperspace: { equipped: true, ...SHARED_HYPERSPACE },
    armament: {
      lasers: {
        equipped: true,
        count: DREADNOUGHT_TURRETS.length,
        barrelsPerTurret: DREADNOUGHT_TURRET_BARRELS.main.offsets.length,
        turretLayout: '5x TRIPLE (3 MAIN + 2 SECONDARY)',
        damagePerBolt: TURRET_LASER_DAMAGE,
        shieldMultiplier: 2.0,
        heatPerBolt: TURRET_LASER_HEAT,
        cooldownSec: TURRET_LASER_COOLDOWN,
        overheatCooldownSec: TURRET_LASER_OVERHEAT_COOLDOWN,
        maxRange: DREADNOUGHT_LASER_MAX_RANGE,
        yawHalfArcDeg: Math.round(DREADNOUGHT_TURRETS[0].yawHalfArc / DEG),
        elevMinDeg: Math.round(DREADNOUGHT_TURRETS[0].elevMin / DEG),
        elevMaxDeg: Math.round(DREADNOUGHT_TURRETS[0].elevMax / DEG),
        yawSlewDegPerSec: Math.round(TURRET_YAW_SLEW / DEG),
        elevSlewDegPerSec: Math.round(TURRET_ELEV_SLEW / DEG),
      },
      railgun: {
        name: 'WAVE MOTION GUN',
        mountType: 'FIXED BOW',
        baseDamage: DREADNOUGHT_MAIN_GUN.baseDamage,
        chargeTimeSec: DREADNOUGHT_MAIN_GUN.chargeTime,
        cooldownSec: DREADNOUGHT_MAIN_GUN.cooldown,
        coneHalfDeg: Math.round(DREADNOUGHT_MAIN_GUN.coneHalfAngle / DEG),
        slugSpeed: 900,
        slugRadius: DREADNOUGHT_MAIN_GUN.slugRadius,
        maxRange: DREADNOUGHT_MAIN_GUN.maxRange,
        isWaveMotionGun: true,
      },
      flak: {
        name: 'DUAL BROADSIDE FLAK',
        mountCount: 30,
        burstRadius: 300,
        cooldownSec: 2.0,
        derelictDamage: 60,
        dualBatteries: true,
        centerlineOverlapM: FLAK_CENTERLINE_OVERLAP_M,
      },
      torpedoes: {
        name: 'TWIN BOW TUBES',
        tubeCount: DREADNOUGHT_TORPEDO_TUBES.tubes.length,
        maxCapacity: 12,
        cooldownSec: DREADNOUGHT_TORPEDO_COOLDOWN_SEC,
        damage: 400,
        empDurationSec: 0,
        speed: 150,
        lifetimeSec: 25.0,
        coneHalfDeg: Math.round(DREADNOUGHT_TORPEDO_TUBES.coneHalfAngle / DEG),
      },
    },
    engineering: {
      gridRows: 11,
      gridCols: 21,
      isDualGrid: true,
      activeTiles: 223,
      bridgeCount: 3,
      reactors: 2,
      coolants: 2,
      capacitors: 2,
      basePowerPool: 12.8,
      activeSystems: 16,
      totalSystems: 16,
      disabledSystems: [],
      sideSupplyRatio: 0.70,
      boostTargetRatio: 1.2,
    },
    ratings: {
      speed: 38,
      agility: 26,
      hullArmor: 98,
      shields: 95,
      firepower: 98,
      engineering: 96,
    },
  },

  battlestar: {
    id: 'battlestar',
    name: 'GALACTICA',
    className: 'BATTLESTAR',
    hullClassName: 'BATTLESTAR',
    displayName: 'GALACTICA (BATTLESTAR)',
    classification: 'HEAVY BATTLESTAR',
    registryPrefix: 'BS-75',
    role: 'BROADSIDE CARRIER / HEAVY GUNSHIP',
    summary: 'Massive 600 m unshielded armored battlestar carrying 36 twin-barrel laser turrets (4 forward heavy cannons + 32 broadside batteries), 2.0x nuclear torpedo tubes, and 4 point-defense flak mounts.',
    dimensions: {
      length: BATTLESTAR_DIMS.L,
      width: BATTLESTAR_DIMS.W,
      height: BATTLESTAR_DIMS.H,
    },
    mass: 11000,
    armor: 180,
    maxHullHp: 4200,
    hasShields: false,
    hasRailgun: false,
    hyperspaceRebootScale: BATTLESTAR_HYPERSPACE_REBOOT_SCALE,
    conduitDamageThreshold: 270,
    hardwareDamageScale: 0.45,
    maxManualYawRate: 0.075,
    maxManualPitchRate: 0.065,
    maxManualRollRate: 0.11,
    mainThrust: 330000,
    rcsThrust: 56000,
    rcsTranslationScale: 0.50,
    maxTorpedoes: BATTLESTAR_TORPEDO_MAX,
    torpedoDamageMultiplier: BATTLESTAR_TORPEDO_DAMAGE_MULT,
    torpedoCooldownSec: BATTLESTAR_TORPEDO_COOLDOWN_SEC,
    maxReactorPower: 8.8,
    gridSize: 'Dual 21\u00d711 (11 systems)',
    explosion: {
      radius: 1000,
      maxDamage: 1400,
      impulse: 420000,
    },
    shields: {
      enabled: false,
      shape: 'none',
      radius: 0,
      tipHalfLength: null,
      quadrants: {
        fore: 0,
        port: 0,
        starboard: 0,
        aft: 0,
      },
      totalHp: 0,
      regenPctPerSec: 0,
      boostRegenMult: 1,
      dischargePctPerSec: 0,
      overcapDecayPctPerSec: 0,
    },
    propulsion: {
      mainThrust: 330000,
      maxGimbalDeg: 10,
      rcsThrust: 56000,
      rcsTranslationScale: 0.50,
      manualYawRate: 0.075,
      manualPitchRate: 0.065,
      manualRollRate: 0.11,
      autoOrientYawRate: 0.075,
      autoOrientPitchRate: 0.065,
      rcsJetCount: 10,
      stackGimbalTorque: false,
      engineNozzleCount: 4,
    },
    hyperspace: {
      equipped: true,
      ...SHARED_HYPERSPACE,
      rebootStage1Sec: SHARED_HYPERSPACE.rebootStage1Sec * BATTLESTAR_HYPERSPACE_REBOOT_SCALE,
      rebootTotalSec: SHARED_HYPERSPACE.rebootTotalSec * BATTLESTAR_HYPERSPACE_REBOOT_SCALE,
      boostStage1Sec: SHARED_HYPERSPACE.boostStage1Sec * BATTLESTAR_HYPERSPACE_REBOOT_SCALE,
      boostTotalSec: SHARED_HYPERSPACE.boostTotalSec * BATTLESTAR_HYPERSPACE_REBOOT_SCALE,
      damagedStage1Sec: SHARED_HYPERSPACE.damagedStage1Sec * BATTLESTAR_HYPERSPACE_REBOOT_SCALE,
      damagedTotalSec: SHARED_HYPERSPACE.damagedTotalSec * BATTLESTAR_HYPERSPACE_REBOOT_SCALE,
    },
    armament: {
      lasers: {
        equipped: true,
        count: BATTLESTAR_TURRETS.length,
        barrelsPerTurret: BATTLESTAR_TURRET_BARRELS.fore_heavy.offsets.length,
        turretLayout: '4x FORE HEAVY (\u00b110\u00b0) + 32x BROADSIDE (16 PORT / 16 STBD)',
        foreCount: 4,
        broadsideCount: 32,
        broadsidePerSide: 16,
        foreDamagePerBolt: 21.6,
        broadsideDamagePerBolt: 2.7,
        broadsideDpsPerSide: 240,
        damagePerBolt: 21.6,
        shieldMultiplier: 2.0,
        heatPerBolt: 12.0,
        cooldownSec: 0.5,
        overheatCooldownSec: 1.3,
        maxRange: BATTLESTAR_LASER_MAX_RANGE,
        yawHalfArcDeg: 10,
        elevMinDeg: -9,
        elevMaxDeg: 10,
        yawSlewDegPerSec: Math.round(BATTLESTAR_TURRET_YAW_SLEW / DEG),
        elevSlewDegPerSec: Math.round(BATTLESTAR_TURRET_ELEV_SLEW / DEG),
      },
      railgun: null,
      flak: {
        name: '4x POINT-DEFENSE FLAK',
        mountCount: BATTLESTAR_PDC_MOUNTS.length,
        burstRadius: 300,
        cooldownSec: 2.0,
        derelictDamage: 60,
        dualBatteries: true,
        centerlineOverlapM: FLAK_CENTERLINE_OVERLAP_M,
      },
      torpedoes: {
        name: '2x BOW TORPEDO TUBES',
        tubeCount: BATTLESTAR_TORPEDO_TUBES.tubes.length,
        maxCapacity: BATTLESTAR_TORPEDO_MAX,
        cooldownSec: BATTLESTAR_TORPEDO_COOLDOWN_SEC,
        damageMultiplier: BATTLESTAR_TORPEDO_DAMAGE_MULT,
        damage: Math.round(400 * BATTLESTAR_TORPEDO_DAMAGE_MULT),
        empDurationSec: 0,
        speed: 150 * BATTLESTAR_TORPEDO_SPEED_MULT,
        lifetimeSec: 25.0,
        coneHalfDeg: Math.round(BATTLESTAR_TORPEDO_TUBES.coneHalfAngle / DEG),
      },
      summary: [
        '4\u00d7 Forward Heavy Laser Cannons (\u00b110\u00b0 cone, 21.6 dmg)',
        '32\u00d7 Broadside Laser Batteries (16 Port / 16 Stbd, 2.7 dmg, 240 DPS/side)',
        '2\u00d7 Bow Torpedo Tubes (2.0\u00d7 Nuclear Yield, \u00b145\u00b0 cone)',
        '4\u00d7 Point-Defense Flak Turrets (Port/Stbd)',
      ],
    },
    engineering: {
      gridRows: 11,
      gridCols: 21,
      isDualGrid: true,
      activeTiles: 223,
      bridgeCount: 3,
      reactors: 2,
      coolants: 2,
      capacitors: 2,
      basePowerPool: 8.8,
      activeSystems: 11,
      totalSystems: 11,
      disabledSystems: [],
      sideSupplyRatio: 0.70,
      boostTargetRatio: 1.2,
    },
    ratings: {
      speed: 22,
      agility: 8,
      hullArmor: 100,
      shields: 0,
      firepower: 96,
      engineering: 76,
    },
  },
});

/**
 * Resolves full ship specification merged with team registry and equipped Drydock modules.
 *
 * @param {string} [hullClass='frigate'] - 'corvette' | 'frigate' | 'dreadnought' | 'battlestar'
 * @param {object} [modules={}] - { helm, weapons, engineer }
 * @param {string} [team='alpha'] - 'alpha' | 'omega'
 * @returns {object}
 */
export function getShipSpec(hullClass = 'frigate', modules = {}, team = 'alpha') {
  const resolvedHull = SHIP_SPECS[hullClass] ? hullClass : 'frigate';
  const base = SHIP_SPECS[resolvedHull];
  const resolvedTeam = team === 'omega' ? 'omega' : 'alpha';
  const registry = TEAM_REGISTRIES[resolvedTeam];

  const m = modules && typeof modules === 'object' ? modules : {};
  const helmKey = DRYDOCK_MODULE_SPECS.helm[m.helm] ? m.helm : 'overdrive_rcs';
  const weaponsKey = DRYDOCK_MODULE_SPECS.weapons[m.weapons] ? m.weapons : 'heavy_torpedoes';
  const engineerKey = DRYDOCK_MODULE_SPECS.engineer[m.engineer] ? m.engineer : 'standard_drones';

  const helmMod = DRYDOCK_MODULE_SPECS.helm[helmKey];
  const weaponsMod = DRYDOCK_MODULE_SPECS.weapons[weaponsKey];
  const engineerMod = DRYDOCK_MODULE_SPECS.engineer[engineerKey];

  const rcsTorqueMultiplier = helmMod.effects.thrustMultiplier ?? 1.0;
  const rcsThrust = base.propulsion.rcsThrust * rcsTorqueMultiplier;
  const rammingSelfDamageMultiplier = helmMod.effects.selfDamageMultiplier ?? 1.0;
  const rammingTargetDamageMultiplier = helmMod.effects.targetDamageMultiplier ?? 1.0;
  const emergencyTorqueFactor = helmMod.effects.emergencyTorqueFactor ?? 0;

  const torpedoMaxCapacity = weaponsMod.effects.magazineCount ?? base.armament.torpedoes.maxCapacity;
  const torpedoDamageMult = base.armament.torpedoes.damageMultiplier ?? 1.0;
  const torpedoDamage = Math.round(weaponsMod.effects.damage * torpedoDamageMult);
  const torpedoEmpDurationSec = weaponsMod.effects.empDuration ?? 0;
  const torpedoType = weaponsMod.effects.type;

  const hasCapacitors = engineerKey === 'capacitor_batteries';
  const droneSpec = hasCapacitors ? DRYDOCK_MODULE_SPECS.engineer.standard_drones : engineerMod;
  const droneCount = droneSpec.effects.droneCount;
  const droneSpeed = droneSpec.effects.speed;
  const droneRepairRate = droneSpec.effects.repairRate;
  const capacitorSurgePerTile = hasCapacitors ? engineerMod.effects.surgePower : 0;
  const capacitorSurgeDurationSec = hasCapacitors ? engineerMod.effects.surgeDuration : 0;
  const maxPowerPool = Math.round(
    (base.engineering.basePowerPool + capacitorSurgePerTile * base.engineering.capacitors) * 1e9
  ) / 1e9;

  return {
    ...base,
    hasShields: base.hasShields !== false,
    hasRailgun: base.hasRailgun !== false,
    hasHyperspace: base.hasHyperspace !== false,
    team: resolvedTeam,
    registry,
    equippedModules: {
      helm: helmMod,
      weapons: weaponsMod,
      engineer: engineerMod,
    },
    effective: {
      rcsThrust,
      rcsTorqueMultiplier,
      rammingSelfDamageMultiplier,
      rammingTargetDamageMultiplier,
      emergencyTorqueFactor,
      torpedoType,
      torpedoDamage,
      torpedoEmpDurationSec,
      torpedoMaxCapacity,
      droneCount,
      droneSpeed,
      droneRepairRate,
      capacitorCount: hasCapacitors ? base.engineering.capacitors : 0,
      capacitorSurgePerTile,
      capacitorSurgeDurationSec,
      basePowerPool: base.engineering.basePowerPool,
      maxPowerPool,
    },
  };
}
