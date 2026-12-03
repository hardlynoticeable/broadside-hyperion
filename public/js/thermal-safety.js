/**
 * Shared thermal safety & escalating overdrive failure model.
 * Zero-import ES module usable on both server (src/) and client (public/js/).
 */

export const THERMAL_OVERHEAT_THRESHOLD = 100;
export const THERMAL_COOLDOWN_CLEAR_THRESHOLD = 75;
export const THERMAL_FAILURE_GRACE_SEC = 2.0;
export const THERMAL_MAX_HAZARD_RATE = 0.5;

/**
 * Create a fresh per-system thermal tracking state object.
 */
export function createThermalState() {
  return {
    heat: 0,
    maxHeat: THERMAL_OVERHEAT_THRESHOLD,
    overheated: false,
    unsafeTime: 0,
    failureChance: 0,
    failed: false,
  };
}

/**
 * Maximum safe continuous power level permitted by current coolant.
 * Boosted overdrive (>1.0) always exceeds the safe cap even at 100% coolant.
 * @param {number} coolant
 * @returns {number} Safe power limit in [0, 1.0]
 */
export function getSafePowerLimit(coolant) {
  if (coolant == null) return 1.0;
  const c = Number(coolant);
  if (!Number.isFinite(c)) return 1.0;
  return Math.max(0, Math.min(1.0, c));
}

/**
 * Compute how much of the current available power slider/control is thermally safe.
 * @param {number} power Current system power factor (e.g. 0..1.2)
 * @param {number} coolant Current system coolant factor (e.g. 0..1.0)
 * @returns {{ safeLimit: number, safeFraction: number, unsafe: boolean, boostedOverdrive: boolean, excess: number }}
 */
export function getSafeControlFraction(power, coolant) {
  const safeLimit = getSafePowerLimit(coolant);
  const p = power == null ? 0 : Math.max(0, Number(power) || 0);
  const safeFraction = p > 1e-6
    ? Math.max(0, Math.min(1, safeLimit / p))
    : (safeLimit > 0 ? 1 : 0);
  const excess = Math.max(0, p - safeLimit);
  const boostedOverdrive = p > 1.0001;
  const unsafe = excess > 1e-6;
  return {
    safeLimit,
    safeFraction,
    unsafe,
    boostedOverdrive,
    excess,
  };
}

/**
 * Advance one simulation step of thermal heat buildup, cooling, hysteresis,
 * and escalating failure probability when operating past the safe coolant limit
 * or in boosted overdrive (>100% power).
 *
 * @param {object} state Mutable thermal state (e.g. from createThermalState())
 * @param {object} [opts]
 * @returns {{ isUnsafe: boolean, excess: number, safeLimit: number, failedNow: boolean, hazardRate: number }}
 */
export function stepThermalSafety(state, opts = {}) {
  if (!state || typeof state !== 'object') {
    return { isUnsafe: false, excess: 0, safeLimit: 1, failedNow: false, hazardRate: 0 };
  }

  const dt = Math.max(0, Number(opts.dt) || 0);
  const active = Boolean(opts.active);
  const c = opts.coolant == null ? 1.0 : Math.max(0, Math.min(1, Number(opts.coolant) || 0));
  const safeLimit = getSafePowerLimit(c);
  const effPower = active ? Math.max(0, Number(opts.effectivePower) || 0) : 0;
  const excess = active ? Math.max(0, effPower - safeLimit) : 0;
  const isUnsafe = Boolean(active && excess > 1e-6);

  const maxHeat = Number.isFinite(state.maxHeat) && state.maxHeat > 0
    ? state.maxHeat
    : THERMAL_OVERHEAT_THRESHOLD;
  if (!Number.isFinite(state.heat)) state.heat = 0;
  if (!Number.isFinite(state.unsafeTime)) state.unsafeTime = 0;
  if (!Number.isFinite(state.failureChance)) state.failureChance = 0;

  const health = opts.health == null ? 100 : Math.max(0, Number(opts.health) || 0);
  const isHealthy = opts.isHealthy !== undefined ? Boolean(opts.isHealthy) : health > 0;

  const heatLoadMult = opts.heatLoadMult == null ? 1.0 : Math.max(0.1, Number(opts.heatLoadMult) || 1.0);
  const extraHeat = Math.max(0, Number(opts.extraHeat) || 0);
  const heatGainScale = opts.heatGainScale == null ? 24 : Math.max(0, Number(opts.heatGainScale));
  const coolRateBase = opts.coolRateBase == null ? 18 : Math.max(0, Number(opts.coolRateBase));
  const idleCoolBonus = opts.idleCoolBonus == null ? 3.5 : Math.max(0, Number(opts.idleCoolBonus));
  const graceSec = opts.graceSec == null ? THERMAL_FAILURE_GRACE_SEC : Math.max(0, Number(opts.graceSec));
  const enableThermalFailure = Boolean(opts.enableThermalFailure);
  const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;

  if (extraHeat > 0) {
    state.heat = Math.min(maxHeat, state.heat + extraHeat);
  }

  if (isUnsafe) {
    state.heat = Math.min(maxHeat, state.heat + heatGainScale * excess * heatLoadMult * dt);
  } else {
    const activeCooling = active
      ? coolRateBase * Math.max(0.25, c - effPower * 0.5) * (c > 0 ? 1 : 0)
      : coolRateBase * c;
    const totalCool = activeCooling + (!active ? idleCoolBonus : 0);
    if (totalCool > 0) {
      state.heat = Math.max(0, state.heat - totalCool * dt);
    }
  }

  if (state.heat >= THERMAL_OVERHEAT_THRESHOLD) {
    state.overheated = true;
  } else if (state.heat <= THERMAL_COOLDOWN_CLEAR_THRESHOLD) {
    state.overheated = false;
  }

  // Clear a thermal lockout only once BOTH repaired (isHealthy) AND cooled (!overheated).
  if (state.failed) {
    state.unsafeTime = 0;
    state.failureChance = 0;
    if (isHealthy && !state.overheated) {
      state.failed = false;
    }
    return {
      isUnsafe,
      excess,
      safeLimit,
      failedNow: false,
      hazardRate: 0,
    };
  }

  if (isUnsafe && isHealthy) {
    state.unsafeTime = Math.max(0, state.unsafeTime + dt);
  } else {
    state.unsafeTime = Math.max(0, state.unsafeTime - dt * 1.5);
  }

  let hazardRate = 0;
  if (isUnsafe && isHealthy && (state.unsafeTime >= graceSec || state.heat >= 85)) {
    const overGrace = Math.max(0, state.unsafeTime - graceSec);
    const heatFactor = Math.max(0, (state.heat - 75) / 25);
    const excessSeverity = excess * Math.pow(excess / 0.20, 0.9);
    const rawRate =
      excessSeverity * (0.02 + 0.015 * Math.min(20, overGrace)) +
      heatFactor * 0.16 * excessSeverity;
    hazardRate = Math.min(THERMAL_MAX_HAZARD_RATE, Math.max(0, rawRate));
  }
  state.failureChance = isUnsafe ? hazardRate : 0;

  let failedNow = false;
  if (enableThermalFailure && isUnsafe && isHealthy && hazardRate > 0 && dt > 0) {
    const tickProb = 1 - Math.exp(-hazardRate * dt);
    if (rng() < tickProb) {
      state.failed = true;
      state.heat = maxHeat;
      state.overheated = true;
      state.failureChance = 0;
      failedNow = true;
    }
  }

  return {
    isUnsafe,
    excess,
    safeLimit,
    failedNow,
    hazardRate,
  };
}
