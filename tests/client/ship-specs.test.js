/**
 * BROADSIDE HYPERION — Authoritative Ship Specs & Shared 3D Mesh Builder Tests
 *
 * Verifies 100% numeric parity between public/js/ship-specs.js and the
 * authoritative simulation sources (constants, shields, weapons, grid, hyperspace,
 * drones, model data), pure-module constraints (no DOM/Three/src/emojis),
 * all 9 Drydock module effects via getShipSpec(), and buildShipMesh3D() export.
 */

import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  SHIP_SPECS,
  DRYDOCK_MODULE_SPECS,
  TEAM_REGISTRIES,
  getShipSpec,
  computeComparativeRatings,
} from '../../public/js/ship-specs.js';
import {
  buildShipMesh3D,
  SpaceRenderer,
  getPovEyeOffsets,
  BSG_HULL_RADII,
  RCS_JET_SPECS,
} from '../../public/js/renderer.js';
import { getGalacticaHullGeometry } from '../../public/js/galactica-mesh.js';
import {
  HULL_CLASSES,
  RCS_TRANSLATION_SCALE,
  DRYDOCK_MODULES,
  SHIP_EXPLOSION_SPECS,
  MAX_GIMBAL_RAD,
  RCS_THRUSTER_KEYS,
  SHIP_PACING_SCALE,
  getHullArmament,
} from '../../src/physics/constants.js';
import {
  ShieldSystem,
  SHIELD_RECHARGE_PERCENT_PER_SEC,
  SHIELD_DISCHARGE_PERCENT_PER_SEC,
  SHIELD_OVERCAP_DECAY_PERCENT_PER_SEC,
  SHIELD_BOOST_REGEN_MULT,
} from '../../src/combat/shields.js';
import {
  WeaponSystem,
  LASER_MUZZLE_SPEED,
  TORPEDO_MUZZLE_SPEED,
  TORPEDO_LIFETIME_SEC,
  FLAK_BASE_BURST_RADIUS,
  FLAK_DERELICT_DAMAGE,
} from '../../src/combat/weapons.js';
import {
  ConduitGrid10x10,
  BASE_RESOURCE_POOL,
  DREADNOUGHT_BASE_RESOURCE_POOL,
  SIDE_SUPPLY_RATIO,
  BOOST_TARGET_RATIO,
  CAPACITOR_SURGE_POOL,
  getGridConfigForHull,
} from '../../src/systems/grid-10x10.js';
import {
  HYPERSPACE_CHARGE_DURATION_100,
  HYPERSPACE_JUMP_DURATION,
  HYPERSPACE_REBOOT_STAGE1_SEC,
  HYPERSPACE_REBOOT_TOTAL_SEC,
  HYPERSPACE_BOOST_STAGE1_SEC,
  HYPERSPACE_BOOST_TOTAL_SEC,
  HYPERSPACE_DAMAGED_STAGE1_SEC,
  HYPERSPACE_DAMAGED_TOTAL_SEC,
  HYPERSPACE_MIN_JUMP_DIST,
  HYPERSPACE_MAX_JUMP_DIST,
  HYPERSPACE_FORWARD_HALF_ANGLE,
  HYPERSPACE_AIM_MIN_HALF_ANGLE,
  HYPERSPACE_DIST_SPREAD_FRAC,
  HYPERSPACE_FULL_POWER,
  getHyperspaceJumpDistanceBand,
} from '../../src/systems/hyperspace.js';
import { DRONE_CONFIGS, SUBSYSTEM_REPAIR_RATE } from '../../src/systems/drones.js';
import { YAMATO_MODEL } from '../../public/js/yamato-model-data.js';
import { NEBULON_MODEL } from '../../public/js/nebulon-model-data.js';
import { GALACTICA_MODEL } from '../../public/js/galactica-model-data.js';
import {
  BATTLESTAR_DIMS,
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

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const shipSpecsPath = path.resolve(__dirname, '../../public/js/ship-specs.js');

const RAD_TO_DEG = 180 / Math.PI;
const HULL_KEYS = ['corvette', 'frigate', 'dreadnought'];

describe('public/js/ship-specs.js purity and immutability', () => {
  it('contains zero DOM references, zero Three.js imports, zero src/ imports, and zero emojis', () => {
    const src = fs.readFileSync(shipSpecsPath, 'utf8');
    expect(src).not.toMatch(/\b(document|window)\b/);
    expect(src).not.toMatch(/from\s+['"]three['"]/);
    expect(src).not.toMatch(/from\s+['"](\.\.\/)+src\//);
    expect(/\p{Extended_Pictographic}/u.test(src)).toBe(false);
  });

  it('freezes SHIP_SPECS, DRYDOCK_MODULE_SPECS, and TEAM_REGISTRIES', () => {
    expect(Object.isFrozen(SHIP_SPECS)).toBe(true);
    expect(Object.isFrozen(DRYDOCK_MODULE_SPECS)).toBe(true);
    expect(Object.isFrozen(TEAM_REGISTRIES)).toBe(true);
    for (const hull of HULL_KEYS) {
      expect(Object.isFrozen(SHIP_SPECS[hull])).toBe(true);
      expect(Object.isFrozen(SHIP_SPECS[hull].dimensions)).toBe(true);
      expect(Object.isFrozen(SHIP_SPECS[hull].armament.lasers)).toBe(true);
      expect(Object.isFrozen(SHIP_SPECS[hull].ratings)).toBe(true);
    }
  });
});

describe('SHIP_SPECS authoritative server parity across all 3 hulls', () => {
  for (const hullKey of HULL_KEYS) {
    it(`matches authoritative physics, shields, weapons, grid, and hyperspace stats for ${hullKey}`, () => {
      const spec = SHIP_SPECS[hullKey];
      const serverHull = HULL_CLASSES[hullKey];
      const serverArmament = getHullArmament(hullKey);
      const serverExplosion = SHIP_EXPLOSION_SPECS[hullKey];
      const shieldSys = new ShieldSystem(hullKey);
      const weaponSys = new WeaponSystem(hullKey, 'heavy_torpedoes');
      const grid = new ConduitGrid10x10(hullKey);
      const gridCfg = getGridConfigForHull(hullKey);

      expect(spec.id).toBe(hullKey);

      // Dimensions, mass, armor, hull HP, explosion
      expect(spec.dimensions.length).toBe(serverHull.length);
      expect(spec.dimensions.width).toBeCloseTo(serverHull.width, 9);
      expect(spec.dimensions.height).toBeCloseTo(serverHull.height, 9);
      expect(spec.mass).toBe(serverHull.mass);
      expect(spec.armor).toBe(serverHull.armor);
      expect(spec.maxHullHp).toBe(serverHull.maxHullHp);
      expect(spec.explosion).toEqual(serverExplosion);

      // Shields
      if (serverHull.hasShields === false) {
        expect(spec.hasShields).toBe(false);
        expect(spec.shields.enabled).toBe(false);
        expect(spec.shields.shape).toBe('none');
        expect(spec.shields.radius).toBe(0);
        expect(spec.shields.tipHalfLength).toBeNull();
        expect(spec.shields.quadrants).toEqual({ fore: 0, port: 0, starboard: 0, aft: 0 });
        expect(spec.shields.totalHp).toBe(0);
        expect(spec.shields.regenPctPerSec).toBe(0);
        expect(spec.shields.boostRegenMult).toBe(1);
        expect(spec.shields.dischargePctPerSec).toBe(0);
        expect(spec.shields.overcapDecayPctPerSec).toBe(0);
      } else {
        expect(spec.shields.shape).toBe(serverHull.hitShape === 'capsule' ? 'capsule' : 'sphere');
        if (serverHull.hitShape === 'capsule') {
          expect(spec.shields.radius).toBe(serverHull.shieldCapsule.radius);
          expect(spec.shields.tipHalfLength).toBe(serverHull.shieldCapsule.tipHalfLength);
        } else {
          expect(spec.shields.tipHalfLength).toBeNull();
        }
        expect(spec.shields.quadrants).toEqual(shieldSys.maxHp);
        const expectedTotalShields = shieldSys.maxHp.fore + shieldSys.maxHp.port + shieldSys.maxHp.starboard + shieldSys.maxHp.aft;
        expect(spec.shields.totalHp).toBe(expectedTotalShields);
        expect(spec.shields.regenPctPerSec).toBe(SHIELD_RECHARGE_PERCENT_PER_SEC);
        expect(spec.shields.boostRegenMult).toBe(SHIELD_BOOST_REGEN_MULT);
        expect(spec.shields.dischargePctPerSec).toBe(SHIELD_DISCHARGE_PERCENT_PER_SEC);
        expect(spec.shields.overcapDecayPctPerSec).toBe(SHIELD_OVERCAP_DECAY_PERCENT_PER_SEC);
      }

      // Propulsion & kinematics
      expect(spec.propulsion.mainThrust).toBe(serverHull.mainThrust);
      const expectedGimbalDeg = Math.round(((serverHull.maxGimbalRad ?? MAX_GIMBAL_RAD) * RAD_TO_DEG) * 1e6) / 1e6;
      expect(spec.propulsion.maxGimbalDeg).toBeCloseTo(expectedGimbalDeg, 6);
      expect(spec.propulsion.rcsThrust).toBe(serverHull.rcsThrust);
      expect(spec.propulsion.rcsTranslationScale).toBe(RCS_TRANSLATION_SCALE[hullKey]);
      expect(spec.propulsion.manualYawRate).toBe(serverHull.maxManualYawRate);
      expect(spec.propulsion.manualPitchRate).toBe(serverHull.maxManualPitchRate);
      expect(spec.propulsion.manualRollRate).toBe(serverHull.maxManualRollRate);
      expect(spec.propulsion.autoOrientYawRate).toBeCloseTo(serverHull.maxAutoOrientYawRate ?? (3.5 * SHIP_PACING_SCALE), 9);
      expect(spec.propulsion.autoOrientPitchRate).toBeCloseTo(serverHull.maxAutoOrientPitchRate ?? (3.0 * SHIP_PACING_SCALE), 9);
      expect(spec.propulsion.rcsJetCount).toBe(RCS_THRUSTER_KEYS.length);
      expect(spec.propulsion.stackGimbalTorque).toBe(Boolean(serverHull.stackGimbalTorque));
      const expectedNozzleCount = hullKey === 'frigate' ? NEBULON_MODEL.engineNozzles.length : 1;
      expect(spec.propulsion.engineNozzleCount).toBe(expectedNozzleCount);

      // Hyperspace (the corvette has no jump drive: unequipped, every stat 0)
      if (serverHull.hasHyperspace === false) {
        expect(spec.hasHyperspace).toBe(false);
        expect(spec.hyperspace.equipped).toBe(false);
        for (const [statKey, value] of Object.entries(spec.hyperspace)) {
          if (statKey !== 'equipped') expect(value).toBe(0);
        }
        expect(grid.disabledSystems.has('hyperspace')).toBe(true);
      } else {
      expect(spec.hyperspace.chargeSec).toBe(HYPERSPACE_CHARGE_DURATION_100);
      expect(spec.hyperspace.warpSec).toBe(HYPERSPACE_JUMP_DURATION);
      expect(spec.hyperspace.rebootStage1Sec).toBe(HYPERSPACE_REBOOT_STAGE1_SEC);
      expect(spec.hyperspace.rebootTotalSec).toBe(HYPERSPACE_REBOOT_TOTAL_SEC);
      expect(spec.hyperspace.boostStage1Sec).toBe(HYPERSPACE_BOOST_STAGE1_SEC);
      expect(spec.hyperspace.boostTotalSec).toBe(HYPERSPACE_BOOST_TOTAL_SEC);
      expect(spec.hyperspace.damagedStage1Sec).toBe(HYPERSPACE_DAMAGED_STAGE1_SEC);
      expect(spec.hyperspace.damagedTotalSec).toBe(HYPERSPACE_DAMAGED_TOTAL_SEC);
      expect(spec.hyperspace.minJumpDist).toBe(HYPERSPACE_MIN_JUMP_DIST);
      expect(spec.hyperspace.maxJumpDist).toBe(HYPERSPACE_MAX_JUMP_DIST);
      expect(spec.hyperspace.coneHalfDeg).toBeCloseTo(HYPERSPACE_FORWARD_HALF_ANGLE * RAD_TO_DEG, 6);
      expect(spec.hyperspace.aimMinHalfDeg).toBeCloseTo(HYPERSPACE_AIM_MIN_HALF_ANGLE * RAD_TO_DEG, 6);
      expect(spec.hyperspace.distSpreadFrac).toBe(HYPERSPACE_DIST_SPREAD_FRAC);
      expect(spec.hyperspace.fullPower).toBe(HYPERSPACE_FULL_POWER);
      expect(spec.hyperspace.jumpDistAt70).toBeCloseTo(getHyperspaceJumpDistanceBand(0.7).center, 6);
      expect(spec.hyperspace.jumpDistAt100).toBeCloseTo(getHyperspaceJumpDistanceBand(1.0).center, 6);
      expect(spec.hyperspace.jumpDistAt120).toBeCloseTo(getHyperspaceJumpDistanceBand(1.2).center, 6);
      }

      // Armament: Lasers
      expect(spec.armament.lasers.equipped).toBe(weaponSys.hasLasers);
      expect(spec.armament.lasers.equipped).toBe(serverArmament.hasLasers);
      expect(spec.armament.lasers.shieldMultiplier).toBe(weaponSys.laserShieldMultiplier);
      if (weaponSys.hasLasers) {
        expect(spec.armament.lasers.count).toBe(weaponSys.turrets.length);
        expect(spec.armament.lasers.damagePerBolt).toBe(weaponSys.turretLaserDamage);
        expect(spec.armament.lasers.heatPerBolt).toBe(weaponSys.turretLaserHeat);
        expect(spec.armament.lasers.cooldownSec).toBe(weaponSys.turretLaserCooldown);
        expect(spec.armament.lasers.overheatCooldownSec).toBe(weaponSys.turretLaserOverheatCooldown);
        expect(spec.armament.lasers.maxRange).toBe(weaponSys.laserMaxRange);
        expect(spec.armament.lasers.yawSlewDegPerSec).toBeCloseTo(weaponSys.turretYawSlew * RAD_TO_DEG, 6);
        expect(spec.armament.lasers.elevSlewDegPerSec).toBeCloseTo(weaponSys.turretElevSlew * RAD_TO_DEG, 6);
        expect(LASER_MUZZLE_SPEED).toBe(weaponSys.laserMuzzleSpeed);
      } else {
        expect(spec.armament.lasers.count).toBe(0);
        expect(spec.armament.lasers.maxRange).toBe(0);
      }

      // Armament: Railgun
      expect(spec.armament.railgun.baseDamage).toBe(weaponSys.railgunBaseDamage);
      expect(spec.armament.railgun.chargeTimeSec).toBe(weaponSys.chargeTime);
      expect(spec.armament.railgun.cooldownSec).toBe(weaponSys.railgunCooldownSec);
      expect(spec.armament.railgun.coneHalfDeg).toBeCloseTo(weaponSys.mainGun.coneHalfAngle * RAD_TO_DEG, 6);
      expect(spec.armament.railgun.slugSpeed).toBe(weaponSys.railgunMuzzleSpeed);
      expect(spec.armament.railgun.slugRadius).toBe(weaponSys.mainGun.slugRadius);
      expect(spec.armament.railgun.maxRange).toBe(weaponSys.railgunMaxRange);
      expect(spec.armament.railgun.isWaveMotionGun).toBe(Boolean(weaponSys.mainGun.isWaveMotionGun !== false));

      // Armament: Flak / PDC
      const expectedFlakMounts = hullKey === 'dreadnought'
        ? YAMATO_MODEL.flakMounts.length
        : weaponSys.pdcs.length;
      expect(spec.armament.flak.mountCount).toBe(expectedFlakMounts);
      expect(spec.armament.flak.burstRadius).toBe(FLAK_BASE_BURST_RADIUS);
      expect(spec.armament.flak.cooldownSec).toBe(weaponSys.flakCooldownSec);
      expect(spec.armament.flak.derelictDamage).toBe(FLAK_DERELICT_DAMAGE);
      expect(spec.armament.flak.dualBatteries).toBe(weaponSys.dualFlak);

      // Armament: Torpedoes
      expect(spec.armament.torpedoes.tubeCount).toBe(weaponSys.torpedoTubes.length);
      expect(spec.armament.torpedoes.maxCapacity).toBe(serverHull.maxTorpedoes);
      expect(spec.armament.torpedoes.cooldownSec).toBe(weaponSys.torpedoCooldownSec);
      expect(spec.armament.torpedoes.speed).toBe(TORPEDO_MUZZLE_SPEED);
      expect(spec.armament.torpedoes.lifetimeSec).toBe(TORPEDO_LIFETIME_SEC);
      expect(spec.armament.torpedoes.coneHalfDeg).toBeCloseTo(weaponSys.torpedoConeHalfAngle * RAD_TO_DEG, 6);

      // Engineering grid
      let activeTiles = 0;
      for (let r = 0; r < grid.rows; r++) {
        for (let c = 0; c < grid.cols; c++) {
          if (grid.tiles[r][c].type !== 'void') activeTiles++;
        }
      }
      expect(spec.engineering.gridRows).toBe(grid.rows);
      expect(spec.engineering.gridCols).toBe(grid.cols);
      expect(spec.engineering.isDualGrid).toBe(grid.isDualGrid);
      expect(spec.engineering.activeTiles).toBe(activeTiles);
      expect(spec.engineering.bridgeCount).toBe(grid.bridgeRows ? grid.bridgeRows.length : 0);
      expect(spec.engineering.reactors).toBe(gridCfg.reactorPositions.length);
      expect(spec.engineering.coolants).toBe(gridCfg.coolantPositions.length);
      expect(spec.engineering.capacitors).toBe(gridCfg.capacitorPositions.length);
      const expectedPool = hullKey === 'dreadnought' ? DREADNOUGHT_BASE_RESOURCE_POOL : BASE_RESOURCE_POOL;
      expect(spec.engineering.basePowerPool).toBe(expectedPool);
      expect(spec.engineering.totalSystems).toBe(grid.subsystemNodes.length);
      expect(spec.engineering.disabledSystems).toEqual(Array.from(grid.disabledSystems));
      expect(spec.engineering.activeSystems).toBe(grid.subsystemNodes.length - grid.disabledSystems.size);
      expect(spec.engineering.sideSupplyRatio).toBe(SIDE_SUPPLY_RATIO);
      expect(spec.engineering.boostTargetRatio).toBe(BOOST_TARGET_RATIO);

      // Normalized ratings in [0, 100]
      for (const val of Object.values(spec.ratings)) {
        expect(val).toBeGreaterThanOrEqual(0);
        expect(val).toBeLessThanOrEqual(100);
      }
    });
  }
});

describe('DRYDOCK_MODULE_SPECS & getShipSpec()', () => {
  it('matches all 9 DRYDOCK_MODULES from src/physics/constants.js', () => {
    for (const category of ['helm', 'weapons', 'engineer']) {
      const serverCategory = DRYDOCK_MODULES[category];
      const clientCategory = DRYDOCK_MODULE_SPECS[category];
      expect(Object.keys(clientCategory)).toEqual(Object.keys(serverCategory));

      for (const [modId, serverMod] of Object.entries(serverCategory)) {
        const clientMod = clientCategory[modId];
        expect(clientMod.id).toBe(modId);
        expect(clientMod.name).toBe(serverMod.name);
        expect(clientMod.description).toBe(serverMod.description);
        expect(typeof clientMod.shortTag).toBe('string');

        for (const [k, v] of Object.entries(clientMod.effects)) {
          expect(serverMod[k]).toBe(v);
        }
      }
    }

    // Cross-check drone configs against src/systems/drones.js
    expect(DRYDOCK_MODULE_SPECS.engineer.standard_drones.effects.droneCount).toBe(DRONE_CONFIGS.standard_drones.count);
    expect(DRYDOCK_MODULE_SPECS.engineer.standard_drones.effects.speed).toBe(DRONE_CONFIGS.standard_drones.speed);
    expect(DRYDOCK_MODULE_SPECS.engineer.standard_drones.effects.repairRate).toBe(SUBSYSTEM_REPAIR_RATE);
    expect(DRYDOCK_MODULE_SPECS.engineer.turbo_drones.effects.droneCount).toBe(DRONE_CONFIGS.turbo_drones.count);
    expect(DRYDOCK_MODULE_SPECS.engineer.turbo_drones.effects.speed).toBe(DRONE_CONFIGS.turbo_drones.speed);
    expect(DRYDOCK_MODULE_SPECS.engineer.turbo_drones.effects.repairRate).toBe(SUBSYSTEM_REPAIR_RATE);
    expect(DRYDOCK_MODULE_SPECS.engineer.capacitor_batteries.effects.surgePower).toBe(CAPACITOR_SURGE_POOL);
  });

  it('computes effective stats across all 9 Drydock modules and teams', () => {
    const alphaOverdrive = getShipSpec('corvette', {
      helm: 'overdrive_rcs',
      weapons: 'heavy_torpedoes',
      engineer: 'standard_drones',
    }, 'alpha');
    expect(alphaOverdrive.team).toBe('alpha');
    expect(alphaOverdrive.registry).toEqual(TEAM_REGISTRIES.alpha);
    expect(alphaOverdrive.effective.rcsThrust).toBeCloseTo(30000 * 1.35, 6);
    expect(alphaOverdrive.effective.torpedoDamage).toBe(400);
    expect(alphaOverdrive.effective.torpedoMaxCapacity).toBe(6);
    expect(alphaOverdrive.effective.droneCount).toBe(3);
    expect(alphaOverdrive.effective.droneSpeed).toBe(2.0);
    expect(alphaOverdrive.effective.maxPowerPool).toBe(8.8);

    const omegaProwEmpTurbo = getShipSpec('frigate', {
      helm: 'reinforced_prow',
      weapons: 'emp_torpedoes',
      engineer: 'turbo_drones',
    }, 'omega');
    expect(omegaProwEmpTurbo.team).toBe('omega');
    expect(omegaProwEmpTurbo.registry).toEqual(TEAM_REGISTRIES.omega);
    expect(omegaProwEmpTurbo.effective.rcsThrust).toBe(42000);
    expect(omegaProwEmpTurbo.effective.rammingSelfDamageMultiplier).toBe(0.4);
    expect(omegaProwEmpTurbo.effective.rammingTargetDamageMultiplier).toBe(2.5);
    expect(omegaProwEmpTurbo.effective.torpedoType).toBe('emp');
    expect(omegaProwEmpTurbo.effective.torpedoDamage).toBe(150);
    expect(omegaProwEmpTurbo.effective.torpedoEmpDurationSec).toBe(8.0);
    expect(omegaProwEmpTurbo.effective.torpedoMaxCapacity).toBe(8);
    expect(omegaProwEmpTurbo.effective.droneCount).toBe(2);
    expect(omegaProwEmpTurbo.effective.droneSpeed).toBe(3.6);

    const dreadReactionSwarmCaps = getShipSpec('dreadnought', {
      helm: 'reaction_wheel',
      weapons: 'swarm_missiles',
      engineer: 'capacitor_batteries',
    }, 'alpha');
    expect(dreadReactionSwarmCaps.effective.emergencyTorqueFactor).toBe(0.25);
    expect(dreadReactionSwarmCaps.effective.torpedoType).toBe('swarm');
    expect(dreadReactionSwarmCaps.effective.torpedoDamage).toBe(70);
    expect(dreadReactionSwarmCaps.effective.torpedoMaxCapacity).toBe(16);
    expect(dreadReactionSwarmCaps.effective.droneCount).toBe(3);
    expect(dreadReactionSwarmCaps.effective.droneSpeed).toBe(2.0);
    expect(dreadReactionSwarmCaps.effective.capacitorCount).toBe(2);
    expect(dreadReactionSwarmCaps.effective.maxPowerPool).toBe(16.8);
  });

  it('falls back gracefully on invalid hull, module, or team inputs', () => {
    const fallback = getShipSpec('unknown_hull', { helm: 'bad', weapons: 'bad', engineer: 'bad' }, 'bad_team');
    expect(fallback.id).toBe('frigate');
    expect(fallback.team).toBe('alpha');
    expect(fallback.equippedModules.helm.id).toBe('overdrive_rcs');
    expect(fallback.equippedModules.weapons.id).toBe('heavy_torpedoes');
    expect(fallback.equippedModules.engineer.id).toBe('standard_drones');
  });
});

describe('buildShipMesh3D export in public/js/renderer.js', () => {
  it('builds valid THREE.Group starship meshes for every hull class and team without a SpaceRenderer instance', () => {
    for (const hullClass of HULL_KEYS) {
      for (const team of ['alpha', 'omega']) {
        const mesh = buildShipMesh3D(hullClass, team);
        expect(mesh).toBeInstanceOf(THREE.Group);
        expect(mesh.name).toBe(`ship_${hullClass}_${team}`);
        expect(mesh.hullRollGroup).toBeInstanceOf(THREE.Group);
        expect(mesh.shieldGroup).toBeInstanceOf(THREE.Group);
        expect(mesh.drivePlumeGroup).toBeInstanceOf(THREE.Group);
        expect(mesh.railgunGroup).toBeInstanceOf(THREE.Group);
        expect(mesh.rcsPods.size).toBe(10);

        if (hullClass === 'corvette') {
          expect(mesh.hasShields).toBe(false);
          expect(mesh.shieldQuads).toBeNull();
          expect(mesh.shieldGroup.visible).toBe(false);
          expect(mesh.shieldGroup.children.length).toBe(0);
          expect(mesh.rocinantePdcs.length).toBe(6);
        } else if (hullClass === 'frigate') {
          expect(mesh.hasShields).toBe(true);
          expect(Object.keys(mesh.shieldQuads)).toEqual(['fore', 'starboard', 'aft', 'port']);
          expect(Object.keys(mesh.nebulonTurrets).length).toBe(4);
          expect(mesh.nebulonPdcs.length).toBe(4);
        } else if (hullClass === 'dreadnought') {
          expect(mesh.hasShields).toBe(true);
          expect(Object.keys(mesh.shieldQuads)).toEqual(['fore', 'starboard', 'aft', 'port']);
          expect(Object.keys(mesh.yamatoTurrets).length).toBe(5);
          expect(mesh.userData.flakMounts.length).toBe(30);
        }
      }
    }
  });

  it('builds valid battlestar (Galactica) 3D meshes with 36 turrets, 4 PDCs, 4 drives, 2 torpedo tubes, and zero railgun or shields', () => {
    for (const team of ['alpha', 'omega']) {
      const mesh = buildShipMesh3D('battlestar', team);
      expect(mesh).toBeInstanceOf(THREE.Group);
      expect(mesh.name).toBe(`ship_battlestar_${team}`);
      expect(mesh.hullRollGroup).toBeInstanceOf(THREE.Group);
      expect(mesh.shieldGroup).toBeInstanceOf(THREE.Group);
      expect(mesh.shieldGroup.children.length).toBe(0);
      expect(mesh.shieldGroup.visible).toBe(false);
      expect(mesh.shieldQuads).toBeNull();
      expect(mesh.hasShields).toBe(false);
      expect(mesh.railgunGroup).toBeNull();
      expect(mesh.drivePlumeGroup).toBeInstanceOf(THREE.Group);
      expect(mesh.mainDrivePlumes.length).toBe(4);
      expect(mesh.engineGlowMat).toBeDefined();
      expect(mesh.rcsPods.size).toBe(10);
      expect(Object.keys(mesh.galacticaTurrets).length).toBe(36);
      expect(mesh.pdcTurrets.length).toBe(4);
      expect(mesh.torpedoTubesGroup).toBeInstanceOf(THREE.Group);
      expect(mesh.torpedoTubesGroup.userData.tubes.length).toBe(2);
    }
  });
});

describe('SHIP_SPECS.battlestar authoritative server parity & Drydock module resolution', () => {
  it('freezes SHIP_SPECS.battlestar and matches src/physics/constants.js + galactica-spec.js', () => {
    const spec = SHIP_SPECS.battlestar;
    const serverHull = HULL_CLASSES.battlestar;
    const serverArmament = getHullArmament('battlestar');
    const serverExplosion = SHIP_EXPLOSION_SPECS.battlestar;

    expect(Object.isFrozen(spec)).toBe(true);
    expect(Object.isFrozen(spec.dimensions)).toBe(true);
    expect(Object.isFrozen(spec.armament.lasers)).toBe(true);
    expect(Object.isFrozen(spec.armament.summary)).toBe(true);

    expect(spec.id).toBe('battlestar');
    expect(spec.name).toBe('GALACTICA');
    expect(spec.className).toBe('BATTLESTAR');
    expect(spec.displayName).toBe('GALACTICA (BATTLESTAR)');

    expect(spec.dimensions).toEqual({
      length: BATTLESTAR_DIMS.L,
      width: BATTLESTAR_DIMS.W,
      height: BATTLESTAR_DIMS.H,
    });
    expect(spec.mass).toBe(serverHull.mass);
    expect(spec.armor).toBe(serverHull.armor);
    expect(spec.maxHullHp).toBe(serverHull.maxHullHp);
    expect(spec.hasShields).toBe(false);
    expect(spec.hasRailgun).toBe(false);
    expect(spec.conduitDamageThreshold).toBe(serverHull.conduitDamageThreshold);
    expect(spec.hardwareDamageScale).toBe(serverHull.hardwareDamageScale);
    expect(spec.explosion).toEqual(serverExplosion);

    expect(spec.shields.enabled).toBe(false);
    expect(spec.shields.totalHp).toBe(0);
    expect(spec.shields.quadrants).toEqual({ fore: 0, port: 0, starboard: 0, aft: 0 });

    expect(spec.propulsion.mainThrust).toBe(serverHull.mainThrust);
    expect(spec.propulsion.maxGimbalDeg).toBe(10);
    expect(spec.propulsion.stackGimbalTorque).toBe(false);
    expect(spec.propulsion.rcsThrust).toBe(serverHull.rcsThrust);
    expect(spec.propulsion.rcsTranslationScale).toBe(RCS_TRANSLATION_SCALE.battlestar);
    expect(spec.propulsion.manualYawRate).toBe(serverHull.maxManualYawRate);
    expect(spec.propulsion.manualPitchRate).toBe(serverHull.maxManualPitchRate);
    expect(spec.propulsion.manualRollRate).toBe(serverHull.maxManualRollRate);
    expect(spec.propulsion.autoOrientYawRate).toBe(serverHull.maxAutoOrientYawRate);
    expect(spec.propulsion.autoOrientPitchRate).toBe(serverHull.maxAutoOrientPitchRate);
    expect(spec.mainThrust).toBe(serverHull.mainThrust);
    expect(spec.rcsThrust).toBe(serverHull.rcsThrust);
    expect(spec.rcsTranslationScale).toBe(RCS_TRANSLATION_SCALE.battlestar);
    expect(spec.maxManualYawRate).toBe(serverHull.maxManualYawRate);
    expect(spec.maxManualPitchRate).toBe(serverHull.maxManualPitchRate);
    expect(spec.maxManualRollRate).toBe(serverHull.maxManualRollRate);
    expect(spec.ratings.speed).toBeLessThan(SHIP_SPECS.dreadnought.ratings.speed);
    expect(spec.ratings.agility).toBeGreaterThan(Math.round(100 * 0.075 / 1.2));
    expect(spec.ratings.agility).toBeLessThan(SHIP_SPECS.dreadnought.ratings.agility);
    expect(spec.propulsion.rcsJetCount).toBe(RCS_THRUSTER_KEYS.length);
    expect(spec.propulsion.engineNozzleCount).toBe(GALACTICA_MODEL.engineNozzles.length);

    expect(spec.armament.lasers.equipped).toBe(true);
    expect(spec.armament.lasers.count).toBe(BATTLESTAR_TURRETS.length);
    expect(spec.armament.lasers.foreCount).toBe(4);
    expect(spec.armament.lasers.broadsideCount).toBe(32);
    expect(spec.armament.lasers.broadsidePerSide).toBe(16);
    expect(spec.armament.lasers.foreDamagePerBolt).toBe(21.6);
    expect(spec.armament.lasers.broadsideDamagePerBolt).toBe(5.4);
    expect(spec.armament.lasers.broadsideDpsPerSide).toBe(240);
    expect(spec.armament.lasers.maxRange).toBe(BATTLESTAR_LASER_MAX_RANGE);
    expect(spec.armament.lasers.yawSlewDegPerSec).toBeCloseTo(BATTLESTAR_TURRET_YAW_SLEW * RAD_TO_DEG, 6);
    expect(spec.armament.lasers.elevSlewDegPerSec).toBeCloseTo(BATTLESTAR_TURRET_ELEV_SLEW * RAD_TO_DEG, 6);

    expect(spec.armament.railgun).toBeNull();
    expect(serverArmament.hasRailgun).toBe(false);

    expect(spec.armament.flak.mountCount).toBe(BATTLESTAR_PDC_MOUNTS.length);
    expect(spec.armament.torpedoes.tubeCount).toBe(BATTLESTAR_TORPEDO_TUBES.tubes.length);
    expect(spec.armament.torpedoes.maxCapacity).toBe(BATTLESTAR_TORPEDO_MAX);
    expect(spec.armament.torpedoes.cooldownSec).toBe(BATTLESTAR_TORPEDO_COOLDOWN_SEC);
    expect(spec.armament.torpedoes.damageMultiplier).toBe(BATTLESTAR_TORPEDO_DAMAGE_MULT);
    expect(spec.armament.torpedoes.speed).toBeCloseTo(TORPEDO_MUZZLE_SPEED * BATTLESTAR_TORPEDO_SPEED_MULT, 6);
    expect(spec.armament.torpedoes.coneHalfDeg).toBeCloseTo(BATTLESTAR_TORPEDO_TUBES.coneHalfAngle * RAD_TO_DEG, 6);

    expect(spec.engineering.gridRows).toBe(11);
    expect(spec.engineering.gridCols).toBe(21);
    expect(spec.engineering.isDualGrid).toBe(true);
    expect(spec.engineering.reactors).toBe(2);
    expect(spec.engineering.coolants).toBe(2);
    expect(spec.engineering.bridgeCount).toBe(3);
    expect(spec.engineering.totalSystems).toBe(11);
    expect(spec.engineering.basePowerPool).toBe(serverHull.maxReactorPower);
    expect(spec.maxReactorPower).toBe(8.8);
    expect(spec.gridSize).toBe('Dual 21\u00d711 (11 systems)');

    expect(spec.hyperspace.equipped).toBe(true);
    expect(spec.hyperspace.rebootStage1Sec).toBe(2.0);
    expect(spec.hyperspace.rebootTotalSec).toBe(3.5);
    expect(spec.hyperspace.boostStage1Sec).toBe(1.5);
    expect(spec.hyperspace.boostTotalSec).toBe(2.75);
    expect(spec.hyperspace.damagedStage1Sec).toBe(2.5);
    expect(spec.hyperspace.damagedTotalSec).toBe(4.25);
  });

  it('resolves getShipSpec("battlestar") Drydock modules cleanly without fake shields or railgun', () => {
    const baseSpec = getShipSpec('battlestar', {
      helm: 'overdrive_rcs',
      weapons: 'heavy_torpedoes',
      engineer: 'standard_drones',
    }, 'alpha');
    expect(getShipSpec('battlestar').hyperspaceRebootScale).toBe(0.5);
    expect(getShipSpec('corvette').hasHyperspace).toBe(false);
    expect(getShipSpec('corvette').hasShields).toBe(false);
    expect(getShipSpec('corvette').engineering.activeSystems).toBe(5);
    expect(baseSpec.hasShields).toBe(false);
    expect(baseSpec.hasRailgun).toBe(false);
    expect(baseSpec.shields.totalHp).toBe(0);
    expect(baseSpec.armament.railgun).toBeNull();
    expect(baseSpec.effective.rcsThrust).toBeCloseTo(56000 * 1.35, 6);
    expect(baseSpec.effective.torpedoDamage).toBe(800);
    expect(baseSpec.effective.torpedoMaxCapacity).toBe(12);
    expect(baseSpec.effective.maxPowerPool).toBe(8.8);

    const swarmCapSpec = getShipSpec('battlestar', {
      helm: 'reaction_wheel',
      weapons: 'swarm_missiles',
      engineer: 'capacitor_batteries',
    }, 'omega');
    expect(swarmCapSpec.team).toBe('omega');
    expect(swarmCapSpec.effective.emergencyTorqueFactor).toBe(0.25);
    expect(swarmCapSpec.effective.torpedoType).toBe('swarm');
    expect(swarmCapSpec.effective.torpedoDamage).toBe(140);
    expect(swarmCapSpec.effective.torpedoMaxCapacity).toBe(16);
    expect(swarmCapSpec.effective.maxPowerPool).toBe(12.8);
  });

  it('integrates battlestar into SpaceRenderer (POV, RCS flushness, turret/PDC poses, muzzle flashes, 2D fallback, no shields)', () => {
    expect(getPovEyeOffsets('battlestar')).toEqual({
      helm: { x: 205, z: 30 },
      weapons: { x: 15, z: 48 },
    });
    expect(BSG_HULL_RADII.battlestar).toBe(360);
    expect(RCS_JET_SPECS.battlestar.plumeLength).toBeGreaterThan(RCS_JET_SPECS.dreadnought.plumeLength);

    const noop = () => {};
    const mockCtx = {
      save: noop, restore: noop, translate: noop, rotate: noop, scale: noop,
      beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop, arc: noop,
      fill: noop, stroke: noop, fillRect: noop,
      createLinearGradient: () => ({ addColorStop: noop }),
      createRadialGradient: () => ({ addColorStop: noop }),
      fillStyle: '#000', strokeStyle: '#fff', lineWidth: 1, shadowColor: '', shadowBlur: 0,
    };
    const mockCanvas = {
      width: 1280, height: 720, clientWidth: 1280, clientHeight: 720,
      getContext: () => mockCtx,
      getBoundingClientRect: () => ({ width: 1280, height: 720, left: 0, top: 0 }),
    };

    const renderer = new SpaceRenderer(mockCanvas);
    const shipState = {
      id: 'alpha',
      team: 'alpha',
      hullClass: 'battlestar',
      hasShields: false,
      pos: { x: 100, y: -50, z: 20 },
      angle: 0.25,
      pitch: 0.05,
      rollAngle: 0.1,
      mainDrive: { throttle: 0.8, gimbalYaw: 0.05, gimbalPitch: -0.03 },
      weapons: {
        turrets: [
          { id: 'laser_fore_dp', yaw: 0.1, elev: 0.05 },
          { id: 'laser_pf_1', yaw: -0.4, elev: 0.7 },
        ],
        pdcs: [
          { id: 'flak_port_dorsal', yaw: 0.3, elev: 0.5 },
        ],
      },
      thrusters: {
        bowPort: { isFiring: true, throttle: 0.9, health: 100, powered: true },
        dorsalRoll: { isFiring: true, throttle: 0.7, health: 100, powered: true },
      },
    };

    renderer.syncShips3D({ alpha: shipState });
    const mesh = renderer.shipMeshes.get('alpha');
    expect(mesh).toBeDefined();
    expect(mesh.shieldGroup.visible).toBe(false);
    expect(mesh.shieldQuads).toBeNull();
    expect(mesh.galacticaTurrets.laser_fore_dp.azimuthGroup.rotation.z).toBeCloseTo(-0.1, 5);
    expect(mesh.galacticaTurrets.laser_fore_dp.elevGroup.rotation.y).toBeCloseTo(-0.05, 5);
    expect(mesh.pdcTurrets[0].azimuthGroup.rotation.z).toBeCloseTo(-0.3, 5);
    expect(mesh.pdcTurrets[0].elevGroup.rotation.y).toBeCloseTo(-0.5, 5);

    // Flush-seated RCS nozzles (< 0.5m from Galactica hull triangles)
    const galGeo = getGalacticaHullGeometry();
    const posAttr = galGeo.attributes.position;
    const idxAttr = galGeo.index;
    const tri = new THREE.Triangle();
    const closest = new THREE.Vector3();
    const triCount = idxAttr.count / 3;
    for (const [, pod] of mesh.rcsPods.entries()) {
      for (const nozzle of pod.nozzles) {
        const pt = new THREE.Vector3(
          pod.group.position.x + nozzle.position.x,
          pod.group.position.y + nozzle.position.y,
          pod.group.position.z + nozzle.position.z
        );
        let best = Infinity;
        for (let t = 0; t < triCount; t++) {
          tri.a.fromBufferAttribute(posAttr, idxAttr.getX(t * 3));
          tri.b.fromBufferAttribute(posAttr, idxAttr.getX(t * 3 + 1));
          tri.c.fromBufferAttribute(posAttr, idxAttr.getX(t * 3 + 2));
          tri.closestPointToPoint(pt, closest);
          const d = pt.distanceTo(closest);
          if (d < best) best = d;
        }
        expect(best).toBeLessThan(0.5);
      }
    }

    // Muzzle flashes from Galactica turrets (2 barrels each) and PDCs
    const laserFlashes = renderer.spawnTurretMuzzleFlashes({
      type: 'laser_fired',
      shipId: 'alpha',
      turrets: [{ id: 'laser_fore_dp' }, { id: 'laser_pf_1' }],
    });
    expect(laserFlashes).toBe(4);

    const flakOrigins = renderer.spawnFlakMountMuzzleFlashes({
      type: 'flak_burst',
      shipId: 'alpha',
      pdcIds: ['flak_port_dorsal'],
    });
    expect(flakOrigins.length).toBe(1);

    // 2D fallback draws ship & turrets cleanly and skips shields
    const shieldSpy = { called: false };
    renderer.drawHexagonalShields = () => { shieldSpy.called = true; };
    renderer.drawShip(mockCtx, shipState, '#38bdf8', false, false);
    expect(shieldSpy.called).toBe(false);
  });
});

import { NX01_DIMS as NX01_SPEC_DIMS, NX01_TURRETS as NX01_SPEC_TURRETS } from '../../public/js/nx01-spec.js';

describe('SHIP_SPECS.nx01 authoritative server parity', () => {
  it('matches src/physics/constants.js and nx01-spec.js', () => {
    const spec = SHIP_SPECS.nx01;
    const hull = HULL_CLASSES.nx01;
    expect(Object.isFrozen(spec)).toBe(true);
    expect(spec.id).toBe('nx01');
    expect(spec.className).toBe('NX-CLASS');
    expect(spec.registryPrefix).toBe('NX-01');
    expect(spec.dimensions).toEqual({ length: NX01_SPEC_DIMS.L, width: NX01_SPEC_DIMS.W, height: NX01_SPEC_DIMS.H });
    expect(spec.mass).toBe(hull.mass);
    expect(spec.armor).toBe(hull.armor);
    expect(spec.maxHullHp).toBe(hull.maxHullHp);
    expect(spec.hasShields).toBe(false);
    expect(spec.hasRailgun).toBe(false);
    expect(spec.hasFlak).toBe(false);
    expect(spec.explosion).toEqual(SHIP_EXPLOSION_SPECS.nx01);
    expect(spec.shields.totalHp).toBe(0);
    expect(spec.propulsion.mainThrust).toBe(hull.mainThrust);
    expect(spec.propulsion.rcsThrust).toBe(hull.rcsThrust);
    expect(spec.propulsion.rcsTranslationScale).toBe(RCS_TRANSLATION_SCALE.nx01);
    expect(spec.propulsion.manualYawRate).toBe(hull.maxManualYawRate);
    expect(spec.propulsion.manualPitchRate).toBe(hull.maxManualPitchRate);
    expect(spec.propulsion.manualRollRate).toBe(hull.maxManualRollRate);
    expect(spec.propulsion.autoOrientYawRate).toBe(hull.maxAutoOrientYawRate);
    expect(spec.armament.lasers.count).toBe(NX01_SPEC_TURRETS.length);
    expect(spec.armament.railgun).toBeNull();
    expect(spec.armament.flak.mountCount).toBe(0);
    expect(spec.armament.torpedoes.maxCapacity).toBe(125);
    expect(spec.armament.torpedoes.cooldownSec).toBe(0);
    expect(spec.armament.torpedoes.damage).toBe(200);
    expect(spec.armament.torpedoes.speed).toBe(195);
    expect(spec.maxHullHp).toBe(2340);
    expect(spec.propulsion.rcsThrust).toBe(108000);
    expect(spec.propulsion.manualYawRate).toBe(0.27);
    expect(spec.propulsion.manualPitchRate).toBe(0.24);
    expect(spec.propulsion.manualRollRate).toBe(0.4425);
    expect(spec.propulsion.autoOrientYawRate).toBe(0.27);
    expect(spec.propulsion.autoOrientPitchRate).toBe(0.24);
    expect(spec.hyperspace.label).toBe('GO TO WARP');
    expect(spec.engineering.activeSystems).toBe(5);
    expect(spec.engineering.disabledSystems.length).toBe(6);
  });

  it('resolves getShipSpec("nx01") with 125 torpedoes at half yield and unchanged frigate labels', () => {
    const s = getShipSpec('nx01', { weapons: 'heavy_torpedoes' }, 'alpha');
    expect(s.hasShields).toBe(false);
    expect(s.hasFlak).toBe(false);
    expect(s.effective.torpedoMaxCapacity).toBe(125);
    expect(s.effective.torpedoDamage).toBe(200);
    expect(getShipSpec('frigate').hasFlak).toBe(true);
    expect(SHIP_SPECS.frigate.hyperspace.label).toBeUndefined();
  });
});

describe('computeComparativeRatings()', () => {
  const ALL_HULLS = ['corvette', 'frigate', 'dreadnought', 'battlestar', 'nx01'];
  const AXES = ['speed', 'agility', 'hullArmor', 'shields', 'firepower', 'engineering'];

  it('computes [0, 100] integer ratings for all 5 hulls with a 100-scorer on every axis', () => {
    const ratings = computeComparativeRatings(SHIP_SPECS);
    expect(Object.keys(ratings)).toEqual(ALL_HULLS);

    for (const hull of ALL_HULLS) {
      expect(ratings[hull]).toEqual(SHIP_SPECS[hull].ratings);
      for (const axis of AXES) {
        const val = ratings[hull][axis];
        expect(Number.isInteger(val)).toBe(true);
        expect(val).toBeGreaterThanOrEqual(0);
        expect(val).toBeLessThanOrEqual(100);
      }
    }

    for (const axis of AXES) {
      const maxOnAxis = Math.max(...ALL_HULLS.map((h) => ratings[h][axis]));
      expect(maxOnAxis).toBe(100);
    }
  });

  it('scores shieldless hulls at 0 on shields and preserves ordinal stat rankings with power-curve spread', () => {
    const r = computeComparativeRatings(SHIP_SPECS);

    // Shieldless hulls score 0; frigate < dreadnought === 100
    expect(r.corvette.shields).toBe(0);
    expect(r.battlestar.shields).toBe(0);
    expect(r.nx01.shields).toBe(0);
    expect(r.frigate.shields).toBeGreaterThan(0);
    expect(r.frigate.shields).toBeLessThan(r.dreadnought.shields);
    expect(r.dreadnought.shields).toBe(100);

    // Speed: mainThrust / mass -> corvette (150) > frigate (105) > dreadnought == nx01 (56.25) > battlestar (30)
    expect(r.corvette.speed).toBe(100);
    expect(r.corvette.speed).toBeGreaterThan(r.frigate.speed);
    expect(r.frigate.speed).toBeGreaterThan(r.dreadnought.speed);
    expect(r.dreadnought.speed).toBe(r.nx01.speed);
    expect(r.nx01.speed).toBeGreaterThan(r.battlestar.speed);

    // Agility: corvette > frigate > nx01 > dreadnought > battlestar; curve prevents outlier squashing
    expect(r.corvette.agility).toBe(100);
    expect(r.corvette.agility).toBeGreaterThan(r.frigate.agility);
    expect(r.frigate.agility).toBeGreaterThan(r.nx01.agility);
    expect(r.nx01.agility).toBeGreaterThan(r.dreadnought.agility);
    expect(r.dreadnought.agility).toBeGreaterThan(r.battlestar.agility);
    expect(r.battlestar.agility).toBeGreaterThan(Math.round(100 * 0.075 / 1.2));

    // Hull & Armor: battlestar > dreadnought > nx01 > frigate > corvette
    expect(r.battlestar.hullArmor).toBe(100);
    expect(r.battlestar.hullArmor).toBeGreaterThan(r.dreadnought.hullArmor);
    expect(r.dreadnought.hullArmor).toBeGreaterThan(r.nx01.hullArmor);
    expect(r.nx01.hullArmor).toBeGreaterThan(r.frigate.hullArmor);
    expect(r.frigate.hullArmor).toBeGreaterThan(r.corvette.hullArmor);

    // Engineering: dreadnought > battlestar > frigate > corvette == nx01
    expect(r.dreadnought.engineering).toBe(100);
    expect(r.dreadnought.engineering).toBeGreaterThan(r.battlestar.engineering);
    expect(r.battlestar.engineering).toBeGreaterThan(r.frigate.engineering);
    expect(r.frigate.engineering).toBeGreaterThan(r.corvette.engineering);
    expect(r.corvette.engineering).toBe(r.nx01.engineering);

    // Firepower: dreadnought / battlestar lead, frigate / corvette / nx01 sit cleanly in the middle
    expect(r.dreadnought.firepower).toBe(100);
    expect(r.battlestar.firepower).toBeGreaterThan(r.frigate.firepower);
    expect(r.battlestar.firepower).toBeGreaterThan(r.corvette.firepower);
    expect(r.battlestar.firepower).toBeGreaterThan(r.nx01.firepower);
    expect(r.frigate.firepower).toBeGreaterThan(20);
    expect(r.corvette.firepower).toBeGreaterThan(20);
    expect(r.nx01.firepower).toBeGreaterThan(20);
  });

  it('handles empty maps and zero raw values without NaN', () => {
    expect(computeComparativeRatings({})).toEqual({});
    const zeroed = computeComparativeRatings({
      hulk: {
        mass: 100,
        maxHullHp: 0,
        armor: 0,
        hasShields: false,
        propulsion: { mainThrust: 0, rcsThrust: 0, manualYawRate: 0, manualPitchRate: 0, manualRollRate: 0 },
        armament: {},
        engineering: { basePowerPool: 0, reactors: 0, coolants: 0, activeSystems: 0 },
      },
    });
    expect(zeroed.hulk).toEqual({
      speed: 0,
      agility: 0,
      hullArmor: 0,
      shields: 0,
      firepower: 0,
      engineering: 0,
    });
  });
});

describe('getShipSpec team resolution through alliances', () => {
  it('resolves ship ids to their alliance and registers sigma', () => {
    expect(TEAM_REGISTRIES.sigma.callsign).toBe('ACS MERIDIAN');
    expect(TEAM_REGISTRIES.sigma.faction).toBe('AURELIAN CONCORD');
    expect(TEAM_REGISTRIES.sigma.colorHex).toBe('#14b8a6');
    expect(getShipSpec('frigate', {}, 'alpha_2').team).toBe('alpha');
    expect(getShipSpec('frigate', {}, 'omega_2').team).toBe('omega');
    expect(getShipSpec('frigate', {}, 'sigma').team).toBe('sigma');
    expect(getShipSpec('frigate', {}, 'sigma_3').registry.callsign).toBe('ACS MERIDIAN');
    expect(getShipSpec('frigate', {}, 'junk').team).toBe('alpha');
    expect(getShipSpec('frigate', {}, undefined).team).toBe('alpha');
  });
});
