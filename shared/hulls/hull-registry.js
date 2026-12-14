/**
 * BROADSIDE HYPERION — Canonical Hull Registry (Single Source of Truth)
 *
 * Pure ES module (zero Three.js, zero DOM, zero src/ or public/ imports).
 * Shared directly between the authoritative Node simulation server (src/)
 * and browser consoles (served statically at /shared/hulls/hull-registry.js).
 */

function deepFreeze(obj) {
  if (obj === null || typeof obj !== 'object') return obj;
  Object.freeze(obj);
  for (const key of Object.keys(obj)) {
    deepFreeze(obj[key]);
  }
  return obj;
}

export const CANONICAL_HULL_IDS = Object.freeze([
  'rocinante',
  'nebulon_b',
  'yamato',
  'galactica',
  'nx01',
]);

export const LEGACY_HULL_ALIASES = Object.freeze({
  corvette: 'rocinante',
  frigate: 'nebulon_b',
  dreadnought: 'yamato',
  battlestar: 'galactica',
  nx01: 'nx01',
});

export const HULL_ID_TO_LEGACY = Object.freeze({
  rocinante: 'corvette',
  nebulon_b: 'frigate',
  yamato: 'dreadnought',
  galactica: 'battlestar',
  nx01: 'nx01',
});

// Transitional aliases (same objects as the LEGACY_* ones).
export const WIRE_HULL_ALIASES = LEGACY_HULL_ALIASES;
export const HULL_ID_TO_WIRE = HULL_ID_TO_LEGACY;

export const HULL_REGISTRY = deepFreeze({
  rocinante: {
    id: 'rocinante',
    wireKey: 'corvette',
    legacyKey: 'corvette',
    name: 'ROCINANTE',
    roleTier: 'CORVETTE',
    classification: 'FAST ATTACK CORVETTE',
    shields: {
      enabled: false,
      shape: 'none',
      maxHpByQuad: { fore: 0, aft: 0, port: 0, starboard: 0 },
    },
    weapons: {
      hasLasers: false,
      hasRailgun: true,
      isWaveMotionGun: false,
      hasFlak: true,
      dualFlak: false,
      torpedoDamageMult: 1.0,
      torpedoSpeedMult: 1.0,
      torpedoMax: 6,
      torpedoCooldownSec: 0,
      hasTurrets: false,
      fixedBowRailgun: true,
      flakModel: 'single_pdc',
      staggeredVolleys: false,
      laserLabel: 'PULSE LASERS',
      mainGunLabel: 'RAILGUN',
      mainGunShort: 'RG',
    },
    grid: {
      topology: 'single_14x10',
      rows: 10,
      cols: 14,
      isDualGrid: false,
      poolCap: 8.8,
      cssClass: '',
      matrixTitle: '14x10 POWER CONDUIT MATRIX',
    },
    ftl: {
      enabled: false,
      label: 'HYPERSPACE',
      rebootScale: 1.0,
    },
    ui: {
      bsgRadius: 25,
      targetRadius: 25,
      classTag: 'CORVETTE',
      pipScale: 1.15,
      diagramKey: 'corvette',
    },
  },
  nebulon_b: {
    id: 'nebulon_b',
    wireKey: 'frigate',
    legacyKey: 'frigate',
    name: 'NEBULON-B',
    roleTier: 'FRIGATE',
    classification: 'EF76 ESCORT FRIGATE',
    shields: {
      enabled: true,
      shape: 'capsule',
      maxHpByQuad: { fore: 300, aft: 200, port: 200, starboard: 200 },
    },
    weapons: {
      hasLasers: true,
      hasRailgun: true,
      isWaveMotionGun: false,
      hasFlak: true,
      dualFlak: false,
      torpedoDamageMult: 1.0,
      torpedoSpeedMult: 1.0,
      torpedoMax: 8,
      torpedoCooldownSec: 2.0,
      hasTurrets: true,
      fixedBowRailgun: true,
      flakModel: 'single_pdc',
      staggeredVolleys: false,
      laserLabel: 'PULSE LASERS',
      mainGunLabel: 'RAILGUN',
      mainGunShort: 'RG',
    },
    grid: {
      topology: 'single_14x10',
      rows: 10,
      cols: 14,
      isDualGrid: false,
      poolCap: 8.8,
      cssClass: '',
      matrixTitle: '14x10 POWER CONDUIT MATRIX',
    },
    ftl: {
      enabled: true,
      label: 'HYPERSPACE',
      rebootScale: 1.0,
    },
    ui: {
      bsgRadius: 162,
      targetRadius: 162,
      classTag: 'FRIGATE',
      pipScale: 3.8,
      diagramKey: 'frigate',
    },
  },
  yamato: {
    id: 'yamato',
    wireKey: 'dreadnought',
    legacyKey: 'dreadnought',
    name: 'YAMATO',
    roleTier: 'DREADNOUGHT',
    classification: 'HEAVY DREADNOUGHT',
    shields: {
      enabled: true,
      shape: 'capsule',
      maxHpByQuad: { fore: 260, aft: 260, port: 260, starboard: 260 },
    },
    weapons: {
      hasLasers: true,
      hasRailgun: true,
      isWaveMotionGun: true,
      hasFlak: true,
      dualFlak: true,
      torpedoDamageMult: 1.0,
      torpedoSpeedMult: 1.0,
      torpedoMax: 12,
      torpedoCooldownSec: 3.0,
      hasTurrets: true,
      fixedBowRailgun: true,
      flakModel: 'dual_casemate',
      staggeredVolleys: false,
      laserLabel: 'LASER TURRETS',
      mainGunLabel: 'MAIN GUN',
      mainGunShort: 'MG',
    },
    grid: {
      topology: 'dual_21x11',
      rows: 11,
      cols: 21,
      isDualGrid: true,
      poolCap: 12.8,
      cssClass: 'dreadnought-grid',
      matrixTitle: 'DUAL 10x11 DREADNOUGHT CONDUIT MATRIX',
    },
    ftl: {
      enabled: true,
      label: 'HYPERSPACE',
      rebootScale: 1.0,
    },
    ui: {
      bsgRadius: 176,
      targetRadius: 176,
      classTag: 'DREADNOUGHT',
      pipScale: 4.0,
      diagramKey: 'dreadnought',
    },
  },
  galactica: {
    id: 'galactica',
    wireKey: 'battlestar',
    legacyKey: 'battlestar',
    name: 'GALACTICA',
    roleTier: 'BATTLESTAR',
    classification: 'HEAVY BATTLESTAR',
    shields: {
      enabled: false,
      shape: 'none',
      maxHpByQuad: { fore: 0, aft: 0, port: 0, starboard: 0 },
    },
    weapons: {
      hasLasers: true,
      hasRailgun: false,
      isWaveMotionGun: false,
      hasFlak: true,
      dualFlak: true,
      torpedoDamageMult: 2.0,
      torpedoSpeedMult: 0.75,
      torpedoMax: 12,
      torpedoCooldownSec: 30.0,
      hasTurrets: true,
      fixedBowRailgun: false,
      flakModel: 'dual_pdc',
      staggeredVolleys: true,
      laserLabel: 'LASER TURRETS',
      mainGunLabel: 'RAILGUN',
      mainGunShort: 'RG',
    },
    grid: {
      topology: 'dual_21x11',
      rows: 11,
      cols: 21,
      isDualGrid: true,
      poolCap: 8.8,
      cssClass: 'dreadnought-grid',
      matrixTitle: 'DUAL 10x11 BATTLESTAR CONDUIT MATRIX',
    },
    ftl: {
      enabled: true,
      label: 'HYPERSPACE',
      rebootScale: 0.5,
    },
    ui: {
      bsgRadius: 195,
      targetRadius: 195,
      classTag: 'BATTLESTAR',
      pipScale: 7.2,
      diagramKey: 'battlestar',
    },
  },
  nx01: {
    id: 'nx01',
    wireKey: 'nx01',
    legacyKey: 'nx01',
    name: 'ENTERPRISE',
    roleTier: 'NX-CLASS',
    classification: 'NX-CLASS WARP CRUISER',
    shields: {
      enabled: false,
      shape: 'none',
      maxHpByQuad: { fore: 0, aft: 0, port: 0, starboard: 0 },
    },
    weapons: {
      hasLasers: true,
      hasRailgun: false,
      isWaveMotionGun: false,
      hasFlak: false,
      dualFlak: false,
      torpedoDamageMult: 0.5,
      torpedoSpeedMult: 1.3,
      torpedoMax: 125,
      torpedoCooldownSec: 0,
      hasTurrets: true,
      fixedBowRailgun: false,
      flakModel: 'none',
      staggeredVolleys: false,
      laserLabel: 'PHASE CANNONS',
      mainGunLabel: 'RAILGUN',
      mainGunShort: 'RG',
    },
    grid: {
      topology: 'single_14x10',
      rows: 10,
      cols: 14,
      isDualGrid: false,
      poolCap: 8.8,
      cssClass: '',
      matrixTitle: '14x10 POWER CONDUIT MATRIX',
    },
    ftl: {
      enabled: true,
      label: 'GO TO WARP',
      rebootScale: 1.0,
    },
    ui: {
      bsgRadius: 112,
      targetRadius: 112,
      classTag: 'NX01',
      pipScale: 2.9,
      diagramKey: 'nx01',
    },
  },
});

/**
 * Returns true if `key` matches a known canonical hull ID or wire hull alias.
 * @param {string|null|undefined} key
 * @returns {boolean}
 */
export function isKnownHullKey(key) {
  if (typeof key !== 'string') return false;
  const k = key.trim().toLowerCase();
  return Object.hasOwn(HULL_REGISTRY, k) || Object.hasOwn(WIRE_HULL_ALIASES, k);
}

/**
 * Resolves any canonical hull ID or wire alias to its canonical hull ID,
 * defaulting to `'nebulon_b'` for unknown or empty keys.
 *
 * @param {string|null|undefined} key
 * @returns {'rocinante' | 'nebulon_b' | 'yamato' | 'galactica' | 'nx01'}
 */
export function resolveHullKey(key, fallback = 'nebulon_b') {
  if (typeof key === 'string') {
    const k = key.trim().toLowerCase();
    if (Object.hasOwn(HULL_REGISTRY, k)) return k;
    if (Object.hasOwn(LEGACY_HULL_ALIASES, k)) return LEGACY_HULL_ALIASES[k];
  }
  return fallback;
}

/**
 * Resolves any canonical hull ID or legacy alias to its legacy hull key.
 * @param {string|null|undefined} key
 */
export function toLegacyHullKey(key) {
  return HULL_ID_TO_LEGACY[resolveHullKey(key)];
}

/**
 * True iff `key` is a known hull (canonical or legacy) resolving to canonical `id`
 * (`id` may itself be canonical or legacy).
 */
export function isHull(key, id) {
  if (!isKnownHullKey(key)) return false;
  const want = resolveHullKey(id, null);
  return want !== null && resolveHullKey(key) === want;
}

/**
 * Dotted-path lookup into the hull descriptor; `unknownValue` when the hull is unknown.
 */
export function hullCap(key, path, unknownValue) {
  if (!isKnownHullKey(key)) return unknownValue;
  let cur = HULL_REGISTRY[resolveHullKey(key)];
  for (const part of String(path).split('.')) {
    if (cur === null || typeof cur !== 'object' || !Object.hasOwn(cur, part)) return unknownValue;
    cur = cur[part];
  }
  return cur;
}

/**
 * Resolves any canonical hull ID or wire alias to its wire hull key.
 *
 * @param {string|null|undefined} key
 * @returns {'corvette' | 'frigate' | 'dreadnought' | 'battlestar' | 'nx01'}
 */
export function toWireHullKey(key) {
  return HULL_ID_TO_WIRE[resolveHullKey(key)];
}

/**
 * Returns the full declarative capability descriptor for any canonical ID or wire alias.
 *
 * @param {string|null|undefined} key
 * @returns {object}
 */
export function getHullDescriptor(key) {
  return HULL_REGISTRY[resolveHullKey(key)];
}

export function hullHasShields(key) {
  return getHullDescriptor(key).shields.enabled;
}

export function hullHasRailgun(key) {
  return getHullDescriptor(key).weapons.hasRailgun;
}

export function hullHasLasers(key) {
  return getHullDescriptor(key).weapons.hasLasers;
}

export function hullHasFlak(key) {
  return getHullDescriptor(key).weapons.hasFlak;
}

export function hullHasDualFlak(key) {
  return getHullDescriptor(key).weapons.dualFlak;
}

export function hullHasHyperspace(key) {
  return getHullDescriptor(key).ftl.enabled;
}

export function getHullGridTopology(key) {
  return getHullDescriptor(key).grid.topology;
}

export function getHullFtlLabel(key) {
  return getHullDescriptor(key).ftl.label;
}
