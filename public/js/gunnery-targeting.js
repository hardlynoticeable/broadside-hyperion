/**
 * BROADSIDE HYPERION — Shared Gunnery Targeting & Intercept Math
 *
 * Pure ES module (zero Three.js / DOM imports) shared between the
 * authoritative Node simulation server and the browser Gunnery console.
 */

import {
  ROCINANTE_TORPEDO_TUBES,
  ROCINANTE_PDC_MOUNTS,
  computePdcMountAim,
} from './rocinante-spec.js';
import {
  NEBULON_LASER_MAX_RANGE,
  NEBULON_TORPEDO_TUBES,
  NEBULON_PDC_MOUNTS,
  getTorpedoConeAlignment,
} from './nebulon-spec.js';
import { FLAK_CENTERLINE_OVERLAP_M, bodyToWorld, worldToBody } from './turret-math.js';
import { YAMATO_TORPEDO_TUBES } from './yamato-spec.js';
import {
  GALACTICA_LASER_MAX_RANGE,
  GALACTICA_TORPEDO_TUBES,
  GALACTICA_PDC_MOUNTS,
} from './galactica-spec.js';
import { NX01_TORPEDO_TUBES } from './nx01-spec.js';
import {
  getHullDescriptor,
  isKnownHullKey,
  hullHasLasers,
  hullHasRailgun,
  hullHasFlak,
  isHull,
  hullCap,
} from '../../shared/hulls/hull-registry.js';

export const MAX_AIM_PITCH_RAD = (80 * Math.PI) / 180;

export const TARGET_TYPES = Object.freeze(['enemy', 'asteroid', 'fragment', 'derelict', 'torpedo']);

export const TARGET_TYPE_LABELS = Object.freeze({
  enemy: 'ENEMY SHIP',
  asteroid: 'ASTEROID',
  fragment: 'ASTEROID CHUNK',
  derelict: 'WEAPONS DEPOT',
  torpedo: 'TORPEDO',
});

export const TARGET_ACQUIRE_TIME = Object.freeze({
  enemy: 0.8,
  asteroid: 0.8,
  fragment: 0.7,
  derelict: 0.8,
  torpedo: 0.5,
});

export const LASER_MUZZLE_SPEED = 1200;
export const FLAK_BURST_RADIUS = 300;
export const FLAK_GREEN_RADIUS = 225;
export const DERELICT_HIT_RADIUS_M = 125;
export const WEAPON_GREEN_RATIO = 0.75;
export const WEAPON_MAX_RANGES = Object.freeze({
  laser: 1500,
  railgun: 4500,
  torpedo: 2500,
  flak: 300,
});
export const YAMATO_LASER_MAX_RANGE = 1800;
export const YAMATO_RAILGUN_MAX_RANGE = 6750;
export const ASTEROID_DETECT_RANGE = 6750;
export const MAX_VISIBLE_ASTEROIDS = 12;

export const WEAPON_COMPATIBILITY = Object.freeze({
  enemy: Object.freeze(['laser', 'railgun', 'torpedo']),
  asteroid: Object.freeze(['laser', 'railgun', 'torpedo']),
  fragment: Object.freeze(['laser', 'railgun', 'torpedo']),
  derelict: Object.freeze(['laser', 'railgun', 'torpedo', 'flak']),
  torpedo: Object.freeze(['flak']),
});

const EMPTY_WEAPONS = Object.freeze([]);

const WEAPON_COMPATIBILITY_NO_LASER = Object.freeze(
  Object.fromEntries(
    Object.entries(WEAPON_COMPATIBILITY).map(([k, arr]) => [
      k,
      Object.freeze(arr.filter((w) => w !== 'laser')),
    ])
  )
);

const WEAPON_COMPATIBILITY_NO_RAILGUN = Object.freeze(
  Object.fromEntries(
    Object.entries(WEAPON_COMPATIBILITY).map(([k, arr]) => [
      k,
      Object.freeze(arr.filter((w) => w !== 'railgun')),
    ])
  )
);

const WEAPON_COMPATIBILITY_NO_LASER_NO_RAILGUN = Object.freeze(
  Object.fromEntries(
    Object.entries(WEAPON_COMPATIBILITY).map(([k, arr]) => [
      k,
      Object.freeze(arr.filter((w) => w !== 'laser' && w !== 'railgun')),
    ])
  )
);

/**
 * Returns true if the given ship snapshot has pulse lasers equipped.
 * Corvettes carry no pulse lasers (`weapons.hasLasers` capability false or `weapons.hasLasers === false`).
 *
 * @param {object|null} [ship=null]
 * @returns {boolean}
 */
export function hasShipLasers(ship = null) {
  if (!ship) return true;
  if (ship.weapons?.hasLasers === false) return false;
  return ship.hullClass ? hullHasLasers(ship.hullClass) : true;
}

/**
 * Returns true if the given ship snapshot carries a railgun or main gun.
 * Battlestars and NX-01 carry no railgun.
 *
 * @param {object|null} [ship=null]
 * @returns {boolean}
 */
export function hasShipRailgun(ship = null) {
  if (!ship) return true;
  if (ship.hasRailgun === false || ship.weapons?.hasRailgun === false) {
    return false;
  }
  return ship.hullClass ? hullHasRailgun(ship.hullClass) : true;
}

/**
 * Returns true if the given ship snapshot carries point-defense flak.
 * The Enterprise NX-01 carries none.
 *
 * @param {object|null} [ship=null]
 * @returns {boolean}
 */
export function hasShipFlak(ship = null) {
  if (!ship) return true;
  if (ship.hasFlak === false || ship.weapons?.hasFlak === false) return false;
  return ship.hullClass ? hullHasFlak(ship.hullClass) : true;
}

/**
 * Returns true ONLY for the Yamato Dreadnought fixed Wave Motion main gun.
 *
 * @param {object|null} [ship=null]
 * @returns {boolean}
 */
export function isMainGunShip(ship = null) {
  return Boolean(ship?.hullClass && isKnownHullKey(ship.hullClass) && getHullDescriptor(ship.hullClass).weapons.isWaveMotionGun);
}

/**
 * Returns the visual/targeting bounding radius (meters) for an enemy or target object.
 *
 * @param {object|null} [target=null]
 * @returns {number}
 */
export function getTargetBoundingRadius(target = null) {
  if (!target) return 25;
  if (Number.isFinite(target.radius) && target.radius > 0) return target.radius;
  if (target.hullClass && isKnownHullKey(target.hullClass)) {
    return getHullDescriptor(target.hullClass).ui.targetRadius;
  }
  return 25;
}

/**
 * Builds a stable string key for a target reference.
 *
 * @param {string} type
 * @param {string|number} id
 * @returns {string}
 */
export function makeTargetKey(type, id) {
  return `${type}:${id}`;
}

/**
 * Returns the frozen list of weapon keys compatible with the given target type,
 * omitting `'laser'` when the ship does not carry pulse lasers (e.g. Corvette)
 * and omitting `'railgun'` when the ship does not carry a railgun (e.g. Battlestar).
 *
 * @param {string} targetType
 * @param {object|null} [ship=null]
 * @returns {readonly string[]}
 */
export function getAllowedWeaponsForTarget(targetType, ship = null) {
  const lasers = hasShipLasers(ship);
  const railgun = hasShipRailgun(ship);
  let compat = WEAPON_COMPATIBILITY;
  if (!lasers && !railgun) compat = WEAPON_COMPATIBILITY_NO_LASER_NO_RAILGUN;
  else if (!lasers) compat = WEAPON_COMPATIBILITY_NO_LASER;
  else if (!railgun) compat = WEAPON_COMPATIBILITY_NO_RAILGUN;
  const list = compat[targetType] || EMPTY_WEAPONS;
  if (!list.includes('flak') || hasShipFlak(ship)) return list;
  let filtered = NO_FLAK_LISTS.get(list);
  if (!filtered) {
    filtered = Object.freeze(list.filter((w) => w !== 'flak'));
    NO_FLAK_LISTS.set(list, filtered);
  }
  return filtered;
}

/** Cache of flak-stripped weapon lists (ships without flak, e.g. the NX-01). */
const NO_FLAK_LISTS = new WeakMap();

/**
 * Checks whether a weapon key is compatible with the given target type for the ship.
 *
 * @param {string} weapon
 * @param {string} targetType
 * @param {object|null} [ship=null]
 * @returns {boolean}
 */
export function isWeaponAllowedForTarget(weapon, targetType, ship = null) {
  return getAllowedWeaponsForTarget(targetType, ship).includes(weapon);
}

/**
 * Returns the maximum engagement range (m) for a weapon, accounting for
 * Corvette (no lasers -> 0, 4500m fixed railgun), Battlestar (no railgun -> 0, 1800m lasers),
 * Dreadnought 120% laser range (1800m), fixed Main Gun (+50% = 6750m), and custom flak burst radius.
 *
 * @param {'laser'|'railgun'|'torpedo'|'flak'} weapon
 * @param {object|null} [ship=null]
 * @returns {number}
 */
export function getWeaponMaxRange(weapon, ship = null) {
  if (weapon === 'laser') {
    if (!hasShipLasers(ship)) return 0;
    const explicit = ship?.weapons?.laserMaxRange;
    if (Number.isFinite(explicit) && explicit > 0) return explicit;
    if (isHull(ship?.hullClass, 'galactica')) { // ship-specific: Galactica laser range
      return GALACTICA_LASER_MAX_RANGE;
    }
    if (isHull(ship?.hullClass, 'yamato')) { // ship-specific: Yamato laser range
      return YAMATO_LASER_MAX_RANGE;
    }
    if (isHull(ship?.hullClass, 'nebulon_b') || ship?.weapons?.turrets) { // ship-specific: Nebulon laser range
      return NEBULON_LASER_MAX_RANGE;
    }
    return WEAPON_MAX_RANGES.laser;
  }
  if (weapon === 'railgun') {
    if (!hasShipRailgun(ship)) return 0;
    const explicit = ship?.weapons?.railgunMaxRange;
    if (Number.isFinite(explicit) && explicit > 0) return explicit;
    if (
      hullCap(ship?.hullClass, 'weapons.isWaveMotionGun', false) ||
      ship?.weapons?.mainGun?.waveMotion === true ||
      ship?.weapons?.mainGun?.isWaveMotionGun === true ||
      (ship?.weapons?.mainGun &&
        !isHull(ship?.hullClass, 'rocinante') && // ship-specific: Rocinante has no lasers
        !isHull(ship?.hullClass, 'nebulon_b') && // ship-specific: Nebulon laser range
        ship?.weapons?.mainGun?.waveMotion !== false &&
        ship?.weapons?.mainGun?.isWaveMotionGun !== false)
    ) {
      return YAMATO_RAILGUN_MAX_RANGE;
    }
    return WEAPON_MAX_RANGES.railgun;
  }
  if (weapon === 'flak') {
    const burst = ship?.weapons?.flakBurstRadius ?? ship?.weapons?.burstRadius;
    return Number.isFinite(burst) && burst > 0 ? burst : FLAK_BURST_RADIUS;
  }
  return WEAPON_MAX_RANGES[weapon] || 1500;
}

/**
 * Returns the forward torpedo launch cone half-angle (radians) for the given ship
 * (45 deg for Corvette, Frigate, Dreadnought, and Battlestar, or explicit snapshot override).
 *
 * @param {object|null} ship
 * @returns {number}
 */
export function getShipTorpedoConeHalfAngle(ship) {
  if (Number.isFinite(ship?.weapons?.torpedoConeHalfAngle)) {
    return ship.weapons.torpedoConeHalfAngle > 0 ? ship.weapons.torpedoConeHalfAngle : 0;
  }
  if (isHull(ship?.hullClass, 'rocinante')) return ROCINANTE_TORPEDO_TUBES.coneHalfAngle; // ship-specific: Rocinante torpedo cone
  if (isHull(ship?.hullClass, 'nebulon_b')) return NEBULON_TORPEDO_TUBES.coneHalfAngle; // ship-specific: Nebulon torpedo cone
  if (isHull(ship?.hullClass, 'yamato')) return YAMATO_TORPEDO_TUBES.coneHalfAngle; // ship-specific: Yamato torpedo cone
  if (isHull(ship?.hullClass, 'galactica')) return GALACTICA_TORPEDO_TUBES.coneHalfAngle; // ship-specific: Galactica torpedo cone
  if (isHull(ship?.hullClass, 'nx01')) return NX01_TORPEDO_TUBES.coneHalfAngle; // ship-specific: NX-01 torpedo cone
  return 0;
}

/**
 * Evaluates whether `targetPos` lies inside a ship's forward torpedo launch cone
 * (Corvette, Nebulon-B Frigate, and Yamato Dreadnought ±45° bow torpedo tubes).
 *
 * @param {object|null} ship
 * @param {{ x: number, y: number, z?: number }|null} targetPos
 * @param {number|null} [coneHalfAngle=null]
 * @returns {{ hasCone: boolean, inArc: boolean, alignErr: number, coneRad: number }}
 */
export function isTargetInForwardTorpedoArc(ship, targetPos, coneHalfAngle = null) {
  const rawCone = coneHalfAngle ?? getShipTorpedoConeHalfAngle(ship);
  const coneRad = Number.isFinite(rawCone) && rawCone > 0 ? rawCone : 0;
  if (!(coneRad > 0) || !ship?.pos || !targetPos) {
    return { hasCone: false, inArc: true, alignErr: 0, coneRad: 0 };
  }
  const alignment = getTorpedoConeAlignment({ ...ship, pos: ship.pos }, targetPos);
  return {
    hasCone: true,
    inArc: alignment.angle <= coneRad,
    alignErr: alignment.angle,
    coneRad,
  };
}

function isFlakSideReady(ship, sideName) {
  const flakSides = ship?.weapons?.flakSides;
  if (!flakSides) return true;
  const s = flakSides[sideName];
  if (!s || s.failed || s.online === false || (s.health ?? 100) <= 0) return false;
  const pm = ship?.powerMap;
  if (pm) {
    const sysKey = `weapons_flak_${sideName}`;
    const hasSideKeys = 'weapons_flak_port' in pm || 'weapons_flak_starboard' in pm;
    const pwr = sysKey in pm ? (pm[sysKey] ?? 0) : (hasSideKeys ? 0 : (pm.weapons_flak ?? 0));
    if (pwr <= 0) return false;
  }
  return true;
}

/**
 * Checks whether `targetPos` lies within the firing arc of at least one flak mount
 * (Corvette 6x PDCs, Frigate 4x PDCs, Battlestar 4x PDCs w/ dual-side gating, or Dreadnought port/starboard casemate arcs).
 *
 * @param {object|null} ship
 * @param {{ x: number, y: number, z?: number }|null} targetPos
 * @returns {{ hasArc: boolean, inArc: boolean, bearingIds: string[] }}
 */
export function checkFlakBearing(ship, targetPos) {
  if (!ship?.pos || !targetPos) {
    return { hasArc: false, inArc: true, bearingIds: [] };
  }
  const pdcMounts = Array.isArray(ship?.weapons?.pdcMounts)
    ? ship.weapons.pdcMounts
    : (isHull(ship.hullClass, 'rocinante') // ship-specific: Rocinante PDC mounts
      ? ROCINANTE_PDC_MOUNTS
      : (isHull(ship.hullClass, 'nebulon_b') // ship-specific: Nebulon PDC mounts
        ? NEBULON_PDC_MOUNTS
        : (isHull(ship.hullClass, 'galactica') ? GALACTICA_PDC_MOUNTS : null))); // ship-specific: Galactica PDC mounts

  const pose = {
    angle: ship.angle ?? 0,
    pitch: ship.pitch ?? 0,
    rollAngle: ship.rollAngle ?? 0,
  };
  const sx = ship.pos.x ?? 0;
  const sy = ship.pos.y ?? 0;
  const sz = ship.pos.z ?? 0;

  if (Array.isArray(pdcMounts) && pdcMounts.length > 0) {
    const flakSides = ship.weapons?.flakSides;
    const hasDualFlakSides = Boolean(flakSides && (flakSides.port || flakSides.starboard));
    const sideReady = hasDualFlakSides
      ? { port: isFlakSideReady(ship, 'port'), starboard: isFlakSideReady(ship, 'starboard') }
      : null;
    const anySideReady = !sideReady || sideReady.port || sideReady.starboard;
    const bearingIds = [];
    let anyGeomBear = false;
    for (let i = 0; i < pdcMounts.length; i++) {
      const m = pdcMounts[i];
      if (!m) continue;
      const mwLocal = bodyToWorld(m, pose);
      const relWorld = {
        x: (targetPos.x ?? 0) - (sx + mwLocal.x),
        y: (targetPos.y ?? 0) - (sy + mwLocal.y),
        z: (targetPos.z ?? 0) - (sz + mwLocal.z),
      };
      const bodyDirFromMount = worldToBody(relWorld, pose);
      const aim = computePdcMountAim(m, bodyDirFromMount);
      if (!aim.inArc) continue;
      anyGeomBear = true;
      if (sideReady) {
        if (m.systemKey === 'weapons_flak_port' && !sideReady.port) continue;
        if (m.systemKey === 'weapons_flak_starboard' && !sideReady.starboard) continue;
      }
      bearingIds.push(m.id || String(i));
    }
    if (!anySideReady && anyGeomBear) {
      return { hasArc: true, inArc: true, bearingIds: [] };
    }
    return { hasArc: true, inArc: bearingIds.length > 0, bearingIds };
  }

  if (isHull(ship.hullClass, 'yamato')) { // ship-specific: Yamato flak sides
    const rel = {
      x: (targetPos.x ?? 0) - sx,
      y: (targetPos.y ?? 0) - sy,
      z: (targetPos.z ?? 0) - sz,
    };
    const bodyRel = worldToBody(rel, pose);
    if (Math.abs(bodyRel.z) > Math.max(35, Math.abs(bodyRel.y) * 2.5 + 35)) {
      return { hasArc: true, inArc: false, bearingIds: [] };
    }
    const sides = [];
    if (bodyRel.y <= FLAK_CENTERLINE_OVERLAP_M && isFlakSideReady(ship, 'port')) sides.push('port');
    if (bodyRel.y >= -FLAK_CENTERLINE_OVERLAP_M && isFlakSideReady(ship, 'starboard')) sides.push('starboard');
    const anyGeomSide = bodyRel.y <= FLAK_CENTERLINE_OVERLAP_M || bodyRel.y >= -FLAK_CENTERLINE_OVERLAP_M;
    const anyReady = isFlakSideReady(ship, 'port') || isFlakSideReady(ship, 'starboard');
    if (!anyReady && anyGeomSide) {
      return { hasArc: true, inArc: true, bearingIds: [] };
    }
    return { hasArc: true, inArc: sides.length > 0, bearingIds: sides };
  }

  return { hasArc: false, inArc: true, bearingIds: [] };
}

/**
 * Evaluates the universal Red / Yellow / Green range band for ANY weapon against a target.
 * Green: <= 75% maxRange; Yellow: 75%..100% maxRange; Red: > 100% maxRange (out of range).
 * For Flak vs Weapons Depot ('derelict'), uses surface distance max(0, d - 125m).
 *
 * @param {'laser'|'railgun'|'torpedo'|'flak'} weapon
 * @param {number} distanceMeters
 * @param {string|null} [targetType=null]
 * @param {number|object|null} [maxRangeOrShip=null]
 * @returns {{ weapon: string, state: 'green'|'yellow'|'red', inRange: boolean, effectiveDist: number, maxRange: number, greenRange: number }}
 */
export function getWeaponRangeState(weapon, distanceMeters, targetType = null, maxRangeOrShip = null) {
  const d = Number.isFinite(distanceMeters) ? Math.max(0, distanceMeters) : Infinity;
  const effectiveDist = (weapon === 'flak' && targetType === 'derelict')
    ? Math.max(0, d - DERELICT_HIT_RADIUS_M)
    : d;
  const maxRange = (typeof maxRangeOrShip === 'number' && Number.isFinite(maxRangeOrShip) && maxRangeOrShip > 0)
    ? maxRangeOrShip
    : getWeaponMaxRange(weapon, typeof maxRangeOrShip === 'object' ? maxRangeOrShip : null);
  const greenRange = maxRange * WEAPON_GREEN_RATIO;
  const state = effectiveDist <= greenRange ? 'green' : (effectiveDist <= maxRange ? 'yellow' : 'red');
  return {
    weapon,
    state,
    inRange: state !== 'red',
    effectiveDist,
    maxRange,
    greenRange,
  };
}

/**
 * Evaluates Point-Defense Flak burst range band for a target distance.
 *
 * @param {number} distanceMeters
 * @param {string} targetType
 * @param {number} [burstRadius=FLAK_BURST_RADIUS]
 * @returns {{ weapon: string, state: 'green'|'yellow'|'red', inRange: boolean, effectiveDist: number, maxRange: number, greenRange: number }}
 */
export function getFlakRangeState(distanceMeters, targetType, burstRadius = FLAK_BURST_RADIUS) {
  return getWeaponRangeState('flak', distanceMeters, targetType, burstRadius);
}

/**
 * Returns the first Ion Nebula containing the given 3D position, or null.
 *
 * @param {object|null} pos - { x, y, z }
 * @param {Array<object>} nebulae
 * @returns {object|null}
 */
export function isPosInNebula(pos, nebulae) {
  if (!pos || !Array.isArray(nebulae)) return null;
  const px = pos.x ?? 0;
  const py = pos.y ?? 0;
  const pz = pos.z ?? 0;
  for (const neb of nebulae) {
    if (!neb?.pos) continue;
    const dist = Math.hypot(px - (neb.pos.x ?? 0), py - (neb.pos.y ?? 0), pz - (neb.pos.z ?? 0));
    if (dist <= (neb.radius || 0)) {
      return neb;
    }
  }
  return null;
}

/** Seconds a target may stay behind cover before the gunnery sensors lose it. */
export const TARGET_OCCLUSION_LOSS_SEC = 2.0;
/** Occluder spheres are shrunk slightly so a line grazing a rock's rim does not count. */
export const TARGET_OCCLUSION_RADIUS_SCALE = 0.9;
/** Fallback radius for the munitions derelict hulk (its spawn radius) when the snapshot has none. */
export const DERELICT_OCCLUDER_RADIUS_M = 87.5;
/**
 * Occluder scale for medium asteroid fragments. A fragment's wire `radius` is 0.85 x the bounding
 * sphere of a wedge-shaped Voronoi cell, so 0.9 x radius made fragments hide targets the gunner
 * could still see. 0.74 x radius is the measured median equal-volume (solid rock) radius
 * (range 0.63-0.83 over 300 cells of `computeFractureCells`).
 */
export const FRAGMENT_OCCLUSION_RADIUS_SCALE = 0.74;

/**
 * Collects the solid bodies that can hide a target from the gunner: intact asteroids,
 * medium asteroid fragments and the intact munitions derelict. Keys match target keys,
 * so a target never occludes itself.
 *
 * @param {object} snapshot
 * @returns {Array<{ key: string, pos: object, radius: number, scale?: number }>}
 */
export function collectTargetOccluders(snapshot) {
  const sector = snapshot?.sector || {};
  const out = [];
  for (const a of sector.asteroids || []) {
    if (a && !a.destroyed && a.pos && a.radius > 0) {
      out.push({ key: makeTargetKey('asteroid', a.id), pos: a.pos, radius: a.radius });
    }
  }
  for (const f of sector.asteroidFragments || []) {
    if (f && !f.destroyed && f.pos && f.radius > 0) {
      out.push({ key: makeTargetKey('fragment', f.id), pos: f.pos, radius: f.radius, scale: FRAGMENT_OCCLUSION_RADIUS_SCALE });
    }
  }
  const d = sector.munitionsDerelict;
  if (d && !d.destroyed && d.pos) {
    out.push({
      key: makeTargetKey('derelict', d.id || 'munitions_derelict'),
      pos: d.pos,
      radius: d.radius || DERELICT_OCCLUDER_RADIUS_M,
    });
  }
  return out;
}

/**
 * Returns the first occluder that blocks the straight line from `fromPos` to the target's
 * centre, or null when the line is clear. The target itself is skipped (by key), and so is
 * any occluder that contains the observer or the target centre (touching cover is not hiding).
 *
 * @param {{x:number,y:number,z?:number}} fromPos
 * @param {{ key?: string, pos: {x:number,y:number,z?:number} }} target
 * @param {Array<{ key: string, pos: object, radius: number }>} occluders
 * @param {number} [radiusScale=TARGET_OCCLUSION_RADIUS_SCALE]
 * @returns {object|null}
 */
export function findTargetOccluder(fromPos, target, occluders, radiusScale = TARGET_OCCLUSION_RADIUS_SCALE) {
  if (!fromPos || !target?.pos || !Array.isArray(occluders) || occluders.length === 0) return null;
  const ax = fromPos.x ?? 0;
  const ay = fromPos.y ?? 0;
  const az = fromPos.z ?? 0;
  const dx = (target.pos.x ?? 0) - ax;
  const dy = (target.pos.y ?? 0) - ay;
  const dz = (target.pos.z ?? 0) - az;
  const lenSq = dx * dx + dy * dy + dz * dz;
  if (lenSq < 1e-6) return null;
  for (const occ of occluders) {
    if (!occ?.pos || (target.key && occ.key === target.key)) continue;
    // A per-occluder scale (fragments) replaces the default rim shrink.
    const r = (occ.radius || 0) * (Number.isFinite(occ.scale) ? occ.scale : radiusScale);
    if (!(r > 0)) continue;
    const ox = (occ.pos.x ?? 0) - ax;
    const oy = (occ.pos.y ?? 0) - ay;
    const oz = (occ.pos.z ?? 0) - az;
    const rSq = r * r;
    // Observer inside the occluder: ignore it.
    if (ox * ox + oy * oy + oz * oz <= rSq) continue;
    // Target centre inside the occluder: ignore it.
    const tx = ox - dx;
    const ty = oy - dy;
    const tz = oz - dz;
    if (tx * tx + ty * ty + tz * tz <= rSq) continue;
    const t = (ox * dx + oy * dy + oz * dz) / lenSq;
    if (t <= 0 || t >= 1) continue;
    const cx = ox - dx * t;
    const cy = oy - dy * t;
    const cz = oz - dz * t;
    if (cx * cx + cy * cy + cz * cz < rSq) return occ;
  }
  return null;
}

/**
 * Collects all valid, sensor-visible target candidates from a snapshot for `myTeam`.
 *
 * @param {object} snapshot
 * @param {string} [myTeam='alpha']
 * @returns {Array<object>}
 */
export function collectTargetCandidates(snapshot, myTeam = 'alpha') {
  const myShip = snapshot?.ships?.[myTeam];
  if (
    !myShip ||
    myShip.destroyed ||
    (typeof myShip.hullHp === 'number' && myShip.hullHp <= 0) ||
    myShip.sensorsOnline === false ||
    myShip.wormhole?.state === 'transit' ||
    myShip.hyperspace?.state === 'jumping' ||
    !myShip.pos
  ) {
    return [];
  }

  const nebulae = snapshot?.sector?.ionNebulae || [];
  const myNeb = isPosInNebula(myShip.pos, nebulae);
  const isNebulaVisible = (pos) => (nebulae.length === 0 ? true : isPosInNebula(pos, nebulae) === myNeb);
  const distFromMe = (pos) => Math.hypot(
    (pos.x ?? 0) - (myShip.pos.x ?? 0),
    (pos.y ?? 0) - (myShip.pos.y ?? 0),
    (pos.z ?? 0) - (myShip.pos.z ?? 0)
  );

  const candidates = [];
  const pushCandidate = (type, id, label, pos, vel, radius, hp, maxHp) => {
    const p = { x: pos.x ?? 0, y: pos.y ?? 0, z: pos.z ?? 0 };
    candidates.push({
      key: makeTargetKey(type, id),
      type,
      id,
      label,
      pos: p,
      vel: vel || { x: 0, y: 0, z: 0 },
      radius,
      hp,
      maxHp,
      distance: distFromMe(p),
    });
  };

  // 1. Hostile ships (all visible enemies across 1v1, 2v2, 3v3, FFA, Co-Op)
  const myAlliance = myShip.alliance || myShip.team || myShip.id;
  const hasVisibleList = Array.isArray(myShip.visibleHostileIds);
  for (const [shipId, enemy] of Object.entries(snapshot?.ships || {})) {
    if (!enemy || shipId === myShip.id || shipId === myTeam) continue;
    const enemyAlliance = enemy.alliance || enemy.team || enemy.id || shipId;
    if (enemyAlliance === myAlliance) continue;
    if (
      !enemy.destroyed &&
      (enemy.hullHp == null || enemy.hullHp > 0) &&
      enemy.pos &&
      enemy.hyperspace?.state !== 'jumping' &&
      enemy.wormhole?.state !== 'transit' &&
      myShip.targetAvailable !== false &&
      (!hasVisibleList || myShip.visibleHostileIds.includes(enemy.id || shipId)) &&
      (myShip.targetAvailable === true || (!myShip.inNebula && !enemy.inNebula))
    ) {
      pushCandidate(
        'enemy',
        enemy.id || shipId,
        enemy.name || 'ENEMY SHIP',
        enemy.pos,
        enemy.vel || { x: 0, y: 0, z: 0 },
        getTargetBoundingRadius(enemy),
        enemy.hullHp,
        enemy.maxHullHp
      );
    }
  }

  // 2. Enemy torpedoes
  for (const p of snapshot?.projectiles || []) {
    if (
      hasShipFlak(myShip) &&
      (p.type === 'torpedo' || p.torpedoType) &&
      !p.destroyed &&
      p.shooterId !== myTeam &&
      p.shooterId !== myShip.id &&
      p.pos &&
      isNebulaVisible(p.pos)
    ) {
      const label = p.torpedoType === 'emp_torpedoes'
        ? 'EMP TORPEDO'
        : (p.torpedoType === 'swarm_missiles' ? 'SWARM MISSILE' : 'HEAVY TORPEDO');
      pushCandidate(
        'torpedo',
        p.id,
        label,
        p.pos,
        p.vel || { x: 0, y: 0, z: 0 },
        p.radius || 8,
        null,
        null
      );
    }
  }

  // 3. Weapons Depot (Munitions Derelict)
  const derelict = snapshot?.sector?.munitionsDerelict;
  if (derelict && !derelict.destroyed && derelict.pos && isNebulaVisible(derelict.pos)) {
    pushCandidate(
      'derelict',
      derelict.id || 'munitions_derelict',
      'WEAPONS DEPOT',
      derelict.pos,
      derelict.vel || { x: 0, y: 0, z: 0 },
      DERELICT_HIT_RADIUS_M,
      derelict.hp ?? null,
      derelict.maxHp ?? null
    );
  }

  // 4. Asteroids
  for (const ast of snapshot?.sector?.asteroids || []) {
    if (ast && !ast.destroyed && ast.pos && isNebulaVisible(ast.pos)) {
      pushCandidate(
        'asteroid',
        ast.id,
        'ASTEROID',
        ast.pos,
        ast.vel || { x: 0, y: 0, z: 0 },
        ast.radius || 80,
        ast.hp ?? null,
        ast.maxHp ?? null
      );
    }
  }

  // 5. Medium Asteroid Fragments
  for (const frag of snapshot?.sector?.asteroidFragments || []) {
    if (frag && !frag.destroyed && frag.pos && isNebulaVisible(frag.pos)) {
      pushCandidate(
        'fragment',
        frag.id,
        'ASTEROID CHUNK',
        frag.pos,
        frag.vel || { x: 0, y: 0, z: 0 },
        frag.radius || 22,
        frag.hp ?? null,
        frag.maxHp ?? null
      );
    }
  }

  return candidates;
}

/**
 * Computes quadratic 3D intercept lead position and firing angles.
 *
 * @param {object} shooterPos - { x, y, z }
 * @param {object} shooterVel - { x, y, z }
 * @param {object} targetPos - { x, y, z }
 * @param {object} targetVel - { x, y, z }
 * @param {number} projectileSpeed - m/s
 * @param {boolean} [inheritShooterVel=true]
 * @returns {{ aimAngle: number, aimPitch: number, leadPos: { x: number, y: number, z: number }, distance: number, timeToIntercept: number }}
 */
export function computeTargetLeadAim(
  shooterPos,
  shooterVel,
  targetPos,
  targetVel,
  projectileSpeed,
  inheritShooterVel = true
) {
  const dx = (targetPos?.x ?? 0) - (shooterPos?.x ?? 0);
  const dy = (targetPos?.y ?? 0) - (shooterPos?.y ?? 0);
  const dz = (targetPos?.z ?? 0) - (shooterPos?.z ?? 0);

  const svx = inheritShooterVel ? (shooterVel?.x ?? 0) : 0;
  const svy = inheritShooterVel ? (shooterVel?.y ?? 0) : 0;
  const svz = inheritShooterVel ? (shooterVel?.z ?? 0) : 0;

  const dvx = (targetVel?.x ?? 0) - svx;
  const dvy = (targetVel?.y ?? 0) - svy;
  const dvz = (targetVel?.z ?? 0) - svz;

  const dist = Math.hypot(dx, dy, dz);
  const a = dvx * dvx + dvy * dvy + dvz * dvz - projectileSpeed * projectileSpeed;
  const b = 2 * (dx * dvx + dy * dvy + dz * dvz);
  const c = dx * dx + dy * dy + dz * dz;

  let t = 0;
  const disc = b * b - 4 * a * c;

  if (Math.abs(a) < 1e-8) {
    if (Math.abs(b) > 1e-8) {
      const root = -c / b;
      if (root > 0) t = root;
    }
  } else if (disc >= 0) {
    const sqrtDisc = Math.sqrt(disc);
    const t1 = (-b - sqrtDisc) / (2 * a);
    const t2 = (-b + sqrtDisc) / (2 * a);
    if (t1 > 0 && t2 > 0) {
      t = Math.min(t1, t2);
    } else if (t1 > 0) {
      t = t1;
    } else if (t2 > 0) {
      t = t2;
    }
  }

  if (t <= 0 || dist < 1e-6) {
    t = dist / Math.max(1, projectileSpeed);
  }

  const leadPos = {
    x: (targetPos?.x ?? 0) + (targetVel?.x ?? 0) * t,
    y: (targetPos?.y ?? 0) + (targetVel?.y ?? 0) * t,
    z: (targetPos?.z ?? 0) + (targetVel?.z ?? 0) * t,
  };

  const denom = Math.max(1e-6, t);
  const mx = (dx + dvx * t) / denom;
  const my = (dy + dvy * t) / denom;
  const mz = (dz + dvz * t) / denom;

  const aimAngle = Math.atan2(my, mx);
  const rawPitch = Math.atan2(mz, Math.max(1e-5, Math.hypot(mx, my)));
  const aimPitch = Math.max(-MAX_AIM_PITCH_RAD, Math.min(MAX_AIM_PITCH_RAD, rawPitch));

  return {
    aimAngle,
    aimPitch,
    leadPos,
    distance: dist,
    timeToIntercept: t,
  };
}
