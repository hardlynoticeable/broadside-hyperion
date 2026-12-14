/**
 * BROADSIDE HYPERION — 4-Quadrant Directional Shields
 *
 * Implements directional shields (Fore, Aft, Port, Starboard), power/coolant-based
 * regeneration, 5%/s discharge when missing power or coolant, hull/subsystem
 * penetration, and 180° Roll port/starboard spatial inversion in world space.
 */

import { HULL_CLASSES } from '../physics/constants.js';
import {
  getHullDescriptor,
  isKnownHullKey,
  hullHasHyperspace,
  resolveHullKey,
} from '../../shared/hulls/hull-registry.js';
import { createThermalState, stepThermalSafety } from '../../public/js/thermal-safety.js';

export const QUADRANT_KEYS = ['fore', 'aft', 'port', 'starboard'];
export const MIN_SHIELD_POWER = 0.1;
export const MIN_SHIELD_COOLANT = 0.1;
export const SHIELD_RECHARGE_PERCENT_PER_SEC = 0.025;
export const SHIELD_DISCHARGE_PERCENT_PER_SEC = 0.05;
export const SHIELD_OVERCAP_DECAY_PERCENT_PER_SEC = 0.02;
export const SHIELD_BOOST_REGEN_MULT = 1.35;

export const DEFAULT_QUADRANT_SUBSYSTEMS = {
  fore: ['bowPort', 'bowStarboard', 'bowDorsal', 'bowVentral', 'weapons_flak'],
  aft: ['mainDrive', 'sternPort', 'sternStarboard', 'sternDorsal', 'sternVentral'],
  port: ['bowPort', 'sternPort', 'dorsalRoll', 'ventralRoll'],
  starboard: ['bowStarboard', 'sternStarboard', 'dorsalRoll', 'ventralRoll', 'hyperspace'],
};

export const YAMATO_QUADRANT_SUBSYSTEMS = {
  fore: ['bowPort', 'bowStarboard', 'bowDorsal', 'bowVentral', 'weapons_laser_f1', 'weapons_laser_f2', 'weapons_laser_f3'],
  aft: ['mainDrive', 'sternPort', 'sternStarboard', 'sternDorsal', 'sternVentral', 'weapons_laser_a1', 'weapons_laser_a2'],
  port: ['bowPort', 'sternPort', 'dorsalRoll', 'ventralRoll', 'weapons_flak_port'],
  starboard: ['bowStarboard', 'sternStarboard', 'dorsalRoll', 'ventralRoll', 'hyperspace', 'weapons_flak_starboard'],
};

export const GALACTICA_QUADRANT_SUBSYSTEMS = {
  fore: ['bowPort', 'bowStarboard', 'bowDorsal', 'bowVentral', 'weapons_laser_fore', 'weapons_torpedo'],
  aft: ['mainDrive', 'sternPort', 'sternStarboard', 'sternDorsal', 'sternVentral'],
  port: ['bowPort', 'sternPort', 'dorsalRoll', 'ventralRoll', 'weapons_flak_port', 'weapons_laser_port_fwd', 'weapons_laser_port_aft'],
  starboard: ['bowStarboard', 'sternStarboard', 'dorsalRoll', 'ventralRoll', 'hyperspace', 'weapons_flak_starboard', 'weapons_laser_stbd_fwd', 'weapons_laser_stbd_aft'],
};

export const NX01_QUADRANT_SUBSYSTEMS = {
  fore: ['bowPort', 'bowStarboard', 'bowDorsal', 'bowVentral', 'weapons_laser', 'weapons_torpedo'],
  aft: ['mainDrive', 'sternPort', 'sternStarboard', 'sternDorsal', 'sternVentral', 'weapons_laser'],
  port: ['bowPort', 'sternPort', 'dorsalRoll', 'ventralRoll', 'weapons_laser'],
  starboard: ['bowStarboard', 'sternStarboard', 'dorsalRoll', 'ventralRoll', 'hyperspace', 'weapons_laser'],
};

// Per-hull quadrant subsystem tables keyed by canonical hull id; other hulls use the default map.
const HULL_QUADRANT_SUBSYSTEMS = {
  yamato: YAMATO_QUADRANT_SUBSYSTEMS,
  galactica: GALACTICA_QUADRANT_SUBSYSTEMS,
  nx01: NX01_QUADRANT_SUBSYSTEMS,
};

/**
 * Determines which shield quadrant faces an incoming hit angle.
 * When rollState === 1 (inverted ship), Port and Starboard quadrants swap in world space!
 *
 * @param {number} worldHitAngle - world angle of incoming fire / radiation (radians)
 * @param {number} [shipAngle=0] - world heading angle of the ship (radians)
 * @param {number} [rollState=0] - 0 = normal dorsal up, 1 = inverted 180° roll
 * @returns {string} 'fore' | 'aft' | 'port' | 'starboard'
 */
export function getQuadrantForAngle(worldHitAngle, shipAngle = 0, rollState = 0) {
  let relAngle = (worldHitAngle - shipAngle) % (2 * Math.PI);
  if (relAngle > Math.PI) relAngle -= 2 * Math.PI;
  if (relAngle < -Math.PI) relAngle += 2 * Math.PI;

  if (relAngle >= -Math.PI / 4 && relAngle <= Math.PI / 4) {
    return 'fore';
  } else if (relAngle > Math.PI / 4 && relAngle <= (3 * Math.PI) / 4) {
    return rollState === 1 ? 'port' : 'starboard';
  } else if (relAngle >= (-3 * Math.PI) / 4 && relAngle < -Math.PI / 4) {
    return rollState === 1 ? 'starboard' : 'port';
  } else {
    return 'aft';
  }
}

export class ShieldSystem {
  /**
   * @param {number|string|object} maxPerQuadrant - number (default 100), hullClassKey ('corvette'|'frigate'|'dreadnought'), or quad map
   */
  constructor(maxPerQuadrant = 100) {
    let baseHp = 100;
    let foreOverride = null;
    const isHullString = typeof maxPerQuadrant === 'string' && isKnownHullKey(maxPerQuadrant);
    const hullDesc = isHullString ? getHullDescriptor(maxPerQuadrant) : null;
    const wireKey = hullDesc ? hullDesc.wireKey : null;
    this.hullClass = wireKey;
    this.hullConfig = wireKey ? (HULL_CLASSES[wireKey] || null) : null;
    this.hasShields =
      (hullDesc ? hullDesc.shields.enabled : true) &&
      this.hullConfig?.hasShields !== false &&
      !(typeof maxPerQuadrant === 'object' && maxPerQuadrant?.hasShields === false);
    if (typeof maxPerQuadrant === 'number') {
      baseHp = maxPerQuadrant;
    }

    if (!this.hasShields) {
      this.maxHp = { fore: 0, aft: 0, port: 0, starboard: 0 };
      this.hp = { fore: 0, aft: 0, port: 0, starboard: 0 };
      this.emitterHealth = { fore: 0, aft: 0, port: 0, starboard: 0 };
      this.systemOnline = false;
      this.power = { fore: 0, aft: 0, port: 0, starboard: 0 };
      this.coolant = { fore: 0, aft: 0, port: 0, starboard: 0 };
    } else if (hullDesc) {
      this.maxHp = { ...hullDesc.shields.maxHpByQuad };
      this.hp = { ...this.maxHp };
      this.emitterHealth = { fore: 100, aft: 100, port: 100, starboard: 100 };
      this.systemOnline = true;
      this.power = { fore: 1.0, aft: 1.0, port: 1.0, starboard: 1.0 };
      this.coolant = { fore: 1.0, aft: 1.0, port: 1.0, starboard: 1.0 };
    } else {
      this.maxHp = {
        fore: typeof maxPerQuadrant === 'object' && maxPerQuadrant?.fore != null ? maxPerQuadrant.fore : (foreOverride ?? baseHp),
        aft: typeof maxPerQuadrant === 'object' && maxPerQuadrant?.aft != null ? maxPerQuadrant.aft : baseHp,
        port: typeof maxPerQuadrant === 'object' && maxPerQuadrant?.port != null ? maxPerQuadrant.port : baseHp,
        starboard: typeof maxPerQuadrant === 'object' && maxPerQuadrant?.starboard != null ? maxPerQuadrant.starboard : baseHp,
      };

      this.hp = { ...this.maxHp };
      this.emitterHealth = { fore: 100, aft: 100, port: 100, starboard: 100 };
      this.systemOnline = true;
      this.power = { fore: 1.0, aft: 1.0, port: 1.0, starboard: 1.0 };
      this.coolant = { fore: 1.0, aft: 1.0, port: 1.0, starboard: 1.0 };
    }
    this.thermal = {
      fore: createThermalState(),
      aft: createThermalState(),
      port: createThermalState(),
      starboard: createThermalState(),
    };
    this.heat = { fore: 0, aft: 0, port: 0, starboard: 0 };
    this.overheated = { fore: false, aft: false, port: false, starboard: false };
    this.rechargeRate = SHIELD_RECHARGE_PERCENT_PER_SEC; // 0.025 fraction/sec of maxHp
    this.dischargeRate = SHIELD_DISCHARGE_PERCENT_PER_SEC; // 0.05 fraction/sec of maxHp
    this.overcapDecayRate = SHIELD_OVERCAP_DECAY_PERCENT_PER_SEC; // 0.02 fraction/sec of maxHp
    this._lastThermalFailures = [];
  }

  /**
   * Enables or disables shield system online state (e.g. from hyperspace/wormhole state).
   * @param {boolean} online
   */
  setSystemOnline(online) {
    this.systemOnline = this.hasShields ? Boolean(online) : false;
  }

  /**
   * Returns a snapshot copy of current shield state.
   */
  getSnapshot() {
    const discharging = {};
    const online = {};
    const capHp = {};
    const hardness = {};
    const unsafeTime = {};
    const failureChance = {};
    const failed = {};
    for (const quad of QUADRANT_KEYS) {
      discharging[quad] = this.isQuadrantDischarging(quad);
      online[quad] = this.isQuadrantOnline(quad);
      capHp[quad] = this.getQuadrantCapHp(quad);
      hardness[quad] = this.getQuadrantHardness(quad);
      unsafeTime[quad] = this.thermal?.[quad]?.unsafeTime ?? 0;
      failureChance[quad] = this.thermal?.[quad]?.failureChance ?? 0;
      failed[quad] = Boolean(this.thermal?.[quad]?.failed);
    }
    return {
      hasShields: this.hasShields,
      hp: { ...this.hp },
      maxHp: { ...this.maxHp },
      capHp,
      emitterHealth: { ...this.emitterHealth },
      hardness,
      power: { ...this.power },
      coolant: { ...this.coolant },
      heat: { ...this.heat },
      overheated: { ...this.overheated },
      unsafeTime,
      failureChance,
      failed,
      discharging,
      online,
      systemOnline: this.systemOnline,
    };
  }

  /**
   * Resets shield HP, emitter hardware health, and thermal tracking.
   */
  reset() {
    this.systemOnline = this.hasShields;
    this.hp = { ...this.maxHp };
    this._lastThermalFailures = [];
    for (const quad of QUADRANT_KEYS) {
      this.emitterHealth[quad] = this.hasShields ? 100 : 0;
      this.thermal[quad] = createThermalState();
      this.heat[quad] = 0;
      this.overheated[quad] = false;
      this.power[quad] = this.hasShields ? 1.0 : 0;
      this.coolant[quad] = this.hasShields ? 1.0 : 0;
    }
  }

  /**
   * Updates internal power and coolant levels for each quadrant based on powerMap.
   *
   * @param {object} powerMap - subsystem power map { shields_fore, shields_aft, ... }
   */
  updatePower(powerMap = {}) {
    if (!this.hasShields) {
      for (const quad of QUADRANT_KEYS) {
        this.power[quad] = 0;
        this.coolant[quad] = 0;
      }
      return;
    }
    for (const quad of QUADRANT_KEYS) {
      const p = powerMap['shields_' + quad] ?? powerMap.shields ?? 0;
      this.power[quad] = Math.max(0, Number(p) || 0);

      if (powerMap.coolantMap) {
        const rawCool = Number(powerMap.coolantMap['shields_' + quad] ?? powerMap.coolantMap.shields);
        this.coolant[quad] = Number.isFinite(rawCool) ? Math.max(0, rawCool) : 0;
      } else {
        this.coolant[quad] = 1.0;
      }
    }
  }

  /**
   * Returns current equilibrium capacity ceiling for a quadrant given power (0..1.2)
   * and emitter health.
   *
   * @param {string} quad - 'fore' | 'aft' | 'port' | 'starboard'
   * @returns {number}
   */
  getQuadrantCapHp(quad) {
    if (!this.hasShields) return 0;
    const baseMax = this.maxHp?.[quad] ?? 100;
    const emitterHp = Math.max(0, Math.min(100, this.emitterHealth?.[quad] ?? 100));
    if (!this.systemOnline || emitterHp <= 0 || this.thermal?.[quad]?.failed) return 0;
    const power = Math.max(0, Math.min(1.2, Number(this.power?.[quad] ?? 0) || 0));
    const emitterCapScale = 0.4 + 0.6 * (emitterHp / 100);
    return baseMax * power * emitterCapScale;
  }

  /**
   * Returns shield damage absorption hardness factor:
   * 0.85 @ 70% power, 1.00 @ 100% power, 1.15 @ 120% boost (modulated by emitter health).
   *
   * @param {string} quad
   * @returns {number}
   */
  getQuadrantHardness(quad) {
    if (!this.hasShields) return 1.0;
    const emitterHp = Math.max(0, Math.min(100, this.emitterHealth?.[quad] ?? 100));
    if (!this.systemOnline || emitterHp <= 0 || this.thermal?.[quad]?.failed) return 0.5;
    const p = Math.max(0, Math.min(1.2, Number(this.power?.[quad] ?? 1.0) || 0));
    const baseHardness = p <= 1.0 ? (0.5 + 0.5 * p) : (1.0 + 0.75 * (p - 1.0));
    const emitterFactor = 0.75 + 0.25 * (emitterHp / 100);
    return baseHardness * emitterFactor;
  }

  /**
   * Checks whether a quadrant has >= MIN_SHIELD_POWER (10% power), healthy non-failed emitter,
   * and shield system is online.
   *
   * @param {string} quad - 'fore' | 'aft' | 'port' | 'starboard'
   * @returns {boolean}
   */
  isQuadrantPowered(quad) {
    return (
      Boolean(this.hasShields) &&
      Boolean(this.systemOnline) &&
      (this.emitterHealth?.[quad] ?? 100) > 0 &&
      !this.thermal?.[quad]?.failed &&
      (this.power?.[quad] ?? 0) >= MIN_SHIELD_POWER
    );
  }

  /**
   * Checks whether a quadrant has >= MIN_SHIELD_COOLANT (10% coolant), healthy non-failed emitter,
   * and shield system is online.
   *
   * @param {string} quad - 'fore' | 'aft' | 'port' | 'starboard'
   * @returns {boolean}
   */
  isQuadrantCooled(quad) {
    return (
      Boolean(this.hasShields) &&
      Boolean(this.systemOnline) &&
      (this.emitterHealth?.[quad] ?? 100) > 0 &&
      !this.thermal?.[quad]?.failed &&
      (this.coolant?.[quad] ?? 0) >= MIN_SHIELD_COOLANT
    );
  }

  /**
   * Checks whether a quadrant has both required power and coolant while shield system is online.
   *
   * @param {string} quad - 'fore' | 'aft' | 'port' | 'starboard'
   * @returns {boolean}
   */
  isQuadrantSupplied(quad) {
    return this.isQuadrantPowered(quad) && this.isQuadrantCooled(quad);
  }

  /**
   * Checks whether a quadrant is actively discharging due to missing power or coolant.
   *
   * @param {string} quad - 'fore' | 'aft' | 'port' | 'starboard'
   * @returns {boolean}
   */
  isQuadrantDischarging(quad) {
    return Boolean(this.hasShields) && Boolean(this.systemOnline) && !this.isQuadrantSupplied(quad) && (this.hp?.[quad] ?? 0) > 0;
  }

  /**
   * Checks whether a quadrant is active (shield system online and either supplied or still holding stored HP while discharging).
   *
   * @param {string} quad - 'fore' | 'aft' | 'port' | 'starboard'
   * @returns {boolean}
   */
  isQuadrantOnline(quad) {
    return Boolean(this.hasShields) && Boolean(this.systemOnline) && (this.isQuadrantSupplied(quad) || (this.hp?.[quad] ?? 0) > 0);
  }

  /**
   * Returns effective HP for a quadrant (0 if systemOffline or drained to 0).
   *
   * @param {string} quad - 'fore' | 'aft' | 'port' | 'starboard'
   * @returns {number}
   */
  getEffectiveHp(quad) {
    return (this.hasShields && this.systemOnline) ? Math.max(0, this.hp?.[quad] ?? 0) : 0;
  }

  /**
   * Updates each quadrant shield:
   * - Regenerates up to equilibrium cap (maxHp * clamp(power, 0, 1.2))
   * - Decays gently at 2%/s when current HP exceeds capacity cap
   * - Discharges at 5%/s when missing power, coolant, or emitter health
   * - Runs shared thermal safety / escalating overdrive failure tracking
   *
   * @param {number} dt - timestep in seconds
   * @param {object} [powerMap={}] - subsystem power map { shields_fore, shields_aft, ... }
   * @param {object} [options={}] - { enableThermalFailure, rng }
   */
  recharge(dt, powerMap = {}, options = {}) {
    this._lastThermalFailures = [];
    if (!this.hasShields) {
      return this.getSnapshot();
    }
    const safeDt = Math.max(0, Number(dt) || 0);
    const enableThermalFailure = Boolean(options?.enableThermalFailure);
    const rng = typeof options?.rng === 'function' ? options.rng : Math.random;

    if (!this.systemOnline) {
      for (const quad of QUADRANT_KEYS) {
        const emitterHp = Math.max(0, Math.min(100, this.emitterHealth?.[quad] ?? 100));
        const coolant = this.coolant?.[quad] ?? 1.0;
        const tState = this.thermal[quad];
        stepThermalSafety(tState, {
          dt: safeDt,
          active: false,
          effectivePower: 0,
          coolant,
          health: emitterHp,
          heatGainScale: 24,
          coolRateBase: 12,
          idleCoolBonus: 2.0,
          enableThermalFailure: false,
        });
        this.heat[quad] = tState.heat;
        this.overheated[quad] = tState.overheated;
      }
      return this.getSnapshot();
    }

    for (const quad of QUADRANT_KEYS) {
      const power = Math.max(0, Number(powerMap['shields_' + quad] ?? powerMap.shields ?? this.power[quad] ?? 0) || 0);
      this.power[quad] = power;

      let coolant = 1.0;
      if (powerMap.coolantMap) {
        const rawCool = Number(powerMap.coolantMap['shields_' + quad] ?? powerMap.coolantMap.shields);
        coolant = Number.isFinite(rawCool) ? Math.max(0, rawCool) : 0;
      } else if (this.coolant[quad] != null) {
        coolant = this.coolant[quad];
      }
      this.coolant[quad] = coolant;

      const emitterHp = Math.max(0, Math.min(100, this.emitterHealth?.[quad] ?? 100));
      const tState = this.thermal[quad];
      const hasSupplyPre = emitterHp > 0 && !tState.failed && power >= MIN_SHIELD_POWER && coolant >= MIN_SHIELD_COOLANT;
      const capHp = hasSupplyPre ? this.getQuadrantCapHp(quad) : 0;
      const isBoostedOverdrive = hasSupplyPre && power > 1.0001;
      const isActivelyRegenerating = hasSupplyPre && this.hp[quad] < capHp - 1e-6;
      const activeThermal = isBoostedOverdrive || isActivelyRegenerating;

      const tRes = stepThermalSafety(tState, {
        dt: safeDt,
        active: activeThermal,
        effectivePower: activeThermal ? power : 0,
        coolant,
        health: emitterHp,
        heatLoadMult: emitterHp < 100 ? (1 + 0.5 * (1 - emitterHp / 100)) : 1.0,
        heatGainScale: 24,
        coolRateBase: 12,
        idleCoolBonus: 2.0,
        enableThermalFailure,
        rng,
      });

      if (tRes.failedNow) {
        this.emitterHealth[quad] = 0;
        this.hp[quad] = 0;
        this._lastThermalFailures.push({
          system: 'shields_' + quad,
          quadrant: quad,
          heat: tState.heat,
        });
      }
      this.heat[quad] = tState.heat;
      this.overheated[quad] = tState.overheated;

      const postEmitterHp = Math.max(0, Math.min(100, this.emitterHealth?.[quad] ?? 100));
      const hasSupply = postEmitterHp > 0 && !tState.failed && power >= MIN_SHIELD_POWER && coolant >= MIN_SHIELD_COOLANT;

      if (!hasSupply) {
        if (tState.failed) {
          this.hp[quad] = 0;
        } else {
          const dischargeAmount = this.maxHp[quad] * this.dischargeRate * safeDt;
          this.hp[quad] = Math.max(0, this.hp[quad] - dischargeAmount);
        }
        continue;
      }

      if (this.hp[quad] > capHp) {
        const decayAmount = this.maxHp[quad] * this.overcapDecayRate * safeDt;
        this.hp[quad] = Math.max(capHp, this.hp[quad] - decayAmount);
      } else if (this.hp[quad] < capHp) {
        const coolantEff = 0.4 + 0.6 * Math.max(0, Math.min(1, coolant));
        const overheatMult = tState.overheated ? 0.25 : 1.0;
        const boostMult = power > 1.0001 ? SHIELD_BOOST_REGEN_MULT : 1.0;
        const emitterFactor = 0.35 + 0.65 * (postEmitterHp / 100);
        const regenAmount = this.maxHp[quad] * this.rechargeRate * power * boostMult * coolantEff * overheatMult * emitterFactor * safeDt;
        this.hp[quad] = Math.min(capHp, this.hp[quad] + regenAmount);
      }
    }
    return this.getSnapshot();
  }

  /**
   * Determines which shield quadrant faces an incoming hit angle.
   * When rollState === 1 (inverted ship), Port and Starboard quadrants swap in world space!
   *
   * @param {number} worldHitAngle - world angle of incoming fire / radiation (radians)
   * @param {number} [shipAngle=0] - world heading angle of the ship (radians)
   * @param {number} [rollState=0] - 0 = normal dorsal up, 1 = inverted 180° roll
   * @returns {string} 'fore' | 'aft' | 'port' | 'starboard'
   */
  getQuadrantForAngle(worldHitAngle, shipAngle = 0, rollState = 0) {
    return getQuadrantForAngle(worldHitAngle, shipAngle, rollState);
  }

  /**
   * Determines which shield quadrant faces an incoming hit angle and absorbs damage,
   * factoring in power-scaled shield hardness.
   * When rollState === 1 (inverted ship), Port and Starboard quadrants swap in world space!
   * Discharging quadrants stay active and continue absorbing damage while hp > 0.
   * If systemOnline is false (hyperspace/ion reboot/wormhole), absorbs 0 and passes 100% overflow.
   *
   * @param {number} damage - raw incoming damage
   * @param {number} worldHitAngle - world angle of incoming fire / radiation (radians)
   * @param {number} [shipAngle=0] - world heading angle of the ship (radians)
   * @param {number} [rollState=0] - 0 = normal dorsal up, 1 = inverted 180° roll
   * @param {object} [options={}] - optional overrides (e.g. options.quadrant, options.damageEmitter)
   * @returns {object} { quadrant, absorbed, shieldDrain, hardness, overflow, shieldDepleted, powered, active, damagedSubsystem }
   */
  absorbDamage(damage, worldHitAngle, shipAngle = 0, rollState = 0, options = {}) {
    const quadrant = options.quadrant || this.getQuadrantForAngle(worldHitAngle, shipAngle, rollState);
    const rawDamage = Math.max(0, Number(damage) || 0);
    if (!this.hasShields) {
      return {
        quadrant,
        absorbed: 0,
        shieldDrain: 0,
        hardness: 1.0,
        overflow: rawDamage,
        shieldDepleted: false,
        powered: false,
        active: false,
        damagedSubsystem: null,
      };
    }
    const active = Boolean(this.systemOnline);
    const powered = this.isQuadrantPowered(quadrant);
    const currentShieldHp = active ? Math.max(0, this.hp[quadrant] ?? 0) : 0;
    const hardness = active ? this.getQuadrantHardness(quadrant) : 1.0;
    const maxBlockable = currentShieldHp * hardness;
    const absorbed = Math.min(maxBlockable, rawDamage);
    const shieldDrain = hardness > 0 ? Math.min(currentShieldHp, absorbed / hardness) : currentShieldHp;

    if (shieldDrain > 0) {
      this.hp[quadrant] = Math.max(0, (this.hp[quadrant] ?? 0) - shieldDrain);

      // Thermal spike on damage absorption scaled by (1 - coolant)
      const quadCoolant = Math.max(0, Math.min(1, this.coolant?.[quadrant] ?? 1.0));
      if (quadCoolant < 1.0) {
        const spike = shieldDrain * 0.25 * (1 - quadCoolant);
        const tState = this.thermal?.[quadrant];
        if (tState) {
          tState.heat = Math.min(100, (tState.heat || 0) + spike);
          if (tState.heat >= 100) tState.overheated = true;
          this.heat[quadrant] = tState.heat;
          this.overheated[quadrant] = tState.overheated;
        } else {
          this.heat[quadrant] = Math.min(100, (this.heat[quadrant] || 0) + spike);
          if (this.heat[quadrant] >= 100) {
            this.overheated[quadrant] = true;
          }
        }
      }
    }

    const overflow = Math.max(0, rawDamage - absorbed);
    const shieldDepleted = (active ? this.hp[quadrant] : 0) <= 0;

    if (overflow > 0 && options.damageEmitter !== false && this.emitterHealth && quadrant in this.emitterHealth) {
      this.emitterHealth[quadrant] = Math.max(0, this.emitterHealth[quadrant] - Math.min(25, overflow * 0.15));
    }

    let damagedSubsystem = null;
    if (overflow > 0 || shieldDepleted) {
      const subsysMap = (this.hullClass && HULL_QUADRANT_SUBSYSTEMS[resolveHullKey(this.hullClass, 'nebulon_b')])
        || DEFAULT_QUADRANT_SUBSYSTEMS;
      let candidates = subsysMap[quadrant];
      if (Array.isArray(candidates) && (this.hullConfig?.hasHyperspace === false || (this.hullClass && !hullHasHyperspace(this.hullClass)))) {
        candidates = candidates.filter(c => c !== 'hyperspace');
      }
      damagedSubsystem = (candidates && candidates.length > 0)
        ? candidates[Math.floor(Math.random() * candidates.length)]
        : null;
    }

    return {
      quadrant,
      absorbed,
      shieldDrain,
      hardness,
      overflow,
      shieldDepleted,
      powered,
      active,
      damagedSubsystem,
    };
  }

  /**
   * Ion surge: strips a fraction of every quadrant's current HP. Applies regardless of
   * power state (an unpowered emitter's stored HP is still knocked out).
   *
   * @param {number} fraction - fraction of current HP to remove (0..1)
   * @returns {{ fore: number, aft: number, port: number, starboard: number }} amounts drained
   */
  applyIonSurgeDrain(fraction) {
    const frac = Math.max(0, Math.min(1, Number(fraction) || 0));
    const drained = { fore: 0, aft: 0, port: 0, starboard: 0 };
    for (const quad of QUADRANT_KEYS) {
      const current = Math.max(0, this.hp[quad] ?? 0);
      const drop = current * frac;
      this.hp[quad] = current - drop;
      drained[quad] = drop;
    }
    return drained;
  }
}
