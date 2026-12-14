/**
 * BROADSIDE HYPERION — AI Auto-Crew Bridge Automation
 *
 * Implements intelligent automated crew agents for unmanned stations:
 * - AIHelm: Range maintenance (500-900m), hazard avoidance, shield alignment, SAS damping, 180° Roll
 * - AIWeapons: Velocity-inherited lead target calculation, pulse lasers, railgun, homing torpedoes, flak
 * - AIEngineer: Zero-waste power routing, broken conduit & subsystem repair, automatic derelict resupply
 */

import { calculateLeadTarget, DERELICT_EXPLOSION_SPEC, LASER_MUZZLE_SPEED, TORPEDO_MUZZLE_SPEED } from '../combat/weapons.js';
import { DERELICT_MAX_HP } from '../world/sector-generator.js';
import { MAX_PITCH_RAD, ARENA_RADIUS, SHIP_PACING_SCALE, SHIP_EXPLOSION_SPECS } from '../physics/constants.js';
import {
  GRID_ROWS,
  GRID_COLS,
  SUBSYSTEM_NODES,
} from '../systems/conduit-grid.js';
import { findBestRerouteMove, computeGridSignature, computeDefaultLayoutScore, evaluateGridRouting } from '../systems/grid-routing.js';
import { getQuadrantForAngle } from '../combat/shields.js';
import { isShipIntangible } from '../systems/wormhole.js';
import { getHyperspaceRebootDurations, getHyperspaceJumpDistanceBand, shipHasHyperspace } from '../systems/hyperspace.js';
import { worldToBody } from '../../public/js/turret-math.js';
import { YAMATO_LASER_SYSTEM_KEYS } from '../../public/js/yamato-spec.js';
import { GALACTICA_LASER_SYSTEM_KEYS } from '../../public/js/galactica-spec.js';
import { getSafeControlFraction } from '../../public/js/thermal-safety.js';
import {
  getHullDescriptor,
  hullHasLasers,
  hullHasRailgun,
  hullHasShields,
  hullHasFlak,
  isHull,
  toLegacyHullKey,
} from '../../shared/hulls/hull-registry.js';

const DEG = Math.PI / 180;
const PER_TURRET_LASER_SYSTEM_KEYS = [...YAMATO_LASER_SYSTEM_KEYS, ...GALACTICA_LASER_SYSTEM_KEYS];

function shipHasLasers(ship) {
  if (ship?.weapons?.hasLasers === false) return false;
  return ship?.hullClass ? hullHasLasers(ship.hullClass) : true;
}

function shipHasRailgun(ship) {
  if (ship?.hasRailgun === false || ship?.weapons?.hasRailgun === false) return false;
  return ship?.hullClass ? hullHasRailgun(ship.hullClass) : true;
}

function shipHasShields(ship) {
  if (ship?.hasShields === false || ship?.shields?.hasShields === false) return false;
  return ship?.hullClass ? hullHasShields(ship.hullClass) : true;
}

function shipHasFlak(ship) {
  if (ship?.hasFlak === false || ship?.weapons?.hasFlak === false) return false;
  return ship?.hullClass ? hullHasFlak(ship.hullClass) : true;
}

export { shipHasHyperspace };

export function getEffectiveLaserPower(ship, fallback = 0) {
  if (!shipHasLasers(ship)) return 0;
  const pm = ship?.powerMap;
  if (!pm || typeof pm !== 'object') return fallback;
  if (Array.isArray(ship?.weapons?.turrets) && ship.weapons.turrets.length > 0) {
    const hasPerTurret = PER_TURRET_LASER_SYSTEM_KEYS.some(k => k in pm);
    if (hasPerTurret) {
      return Math.max(0, ...ship.weapons.turrets.map(t => Number(pm[t.systemKey] ?? 0) || 0));
    }
  }
  return Math.max(0, Number(pm.weapons_laser ?? fallback) || 0);
}

function getEffectiveLaserCoolant(ship) {
  const cMap = ship?.powerMap?.coolantMap ?? ship?.powerMap?.coolant;
  if (!cMap || typeof cMap !== 'object') return 1.0;
  if (Array.isArray(ship?.weapons?.turrets) && ship.weapons.turrets.length > 0) {
    const hasPerTurret = PER_TURRET_LASER_SYSTEM_KEYS.some(k => k in cMap);
    if (hasPerTurret) {
      return Math.max(0, ...ship.weapons.turrets.map(t => Number(cMap[t.systemKey] ?? 0) || 0));
    }
  }
  return Math.max(0, Number(cMap.weapons_laser ?? 1.0) || 0);
}

export function getLaserCooldown(ship) {
  if (!shipHasLasers(ship)) return Infinity;
  const turrets = ship?.weapons?.turrets;
  if (Array.isArray(turrets) && turrets.length > 0) {
    const pm = ship?.powerMap;
    const hasPerTurret = Boolean(pm && typeof pm === 'object' && PER_TURRET_LASER_SYSTEM_KEYS.some(k => k in pm));
    const eligible = turrets.filter((t) => {
      if (t.disabled || t.thermal?.failed || (t.hardware?.health ?? 100) <= 0) return false;
      if (hasPerTurret && (Number(pm[t.systemKey] ?? 0) || 0) <= 0) return false;
      return true;
    });
    if (eligible.length === 0) return Infinity;
    return Math.min(...eligible.map(t => Math.max(0, t.cooldown ?? 0)));
  }
  return Math.max(0, ship?.weapons?.cooldown ?? 0);
}

function getAiLaserEngageRange(ship) {
  const maxR = ship?.weapons?.laserMaxRange ?? 1500;
  return maxR > 1500 ? Math.min(1600, maxR - 150) : AI_LASER_ENGAGE_RANGE;
}

/** Dreadnought helm: deck-toward-enemy roll hold limit for targets above the horizon (rad). */
export const AI_DREAD_DECK_ROLL_MAX = (35 * Math.PI) / 180;
/** Dreadnought helm: main-gun attack run range (m). */
export const AI_DREAD_MAIN_GUN_RANGE = 2200;
/** Main gun charge fraction at which the helm starts the attack run. */
export const AI_DREAD_MAIN_GUN_READY_CHARGE = 0.85;
/** Below this range a main-gun run is kept only when the nose is already near the lead; otherwise break off. */
export const AI_DREAD_RUN_MIN_RANGE = 550;
export const AI_DREAD_RUN_CLOSE_ALIGN_RAD = (30 * Math.PI) / 180;

/**
 * Per-hull-class AI Helm flight doctrines.
 * Separates agile gunship maneuvering (corvette) from composed, predictable
 * frigate/capital-ship flight while retaining full authority for emergencies and main-gun runs.
 */
export const HULL_FLIGHT_DOCTRINES = Object.freeze({
  corvette: Object.freeze({
    calmTurnCap: 0.90,
    raceTurnCap: 1.0,
    calmPitchCap: 0.90,
    racePitchCap: 1.0,
    calmPGain: 2.2,
    racePGain: 2.5,
    dGain: 0.45,
    calmSettleErr: 0.015,
    raceSettleErr: 0.01,
    calmSlewRate: 0.60,
    maxPursuitLeadBiasRad: (55 * Math.PI) / 180,
    driftBiasVtanStart: 25,
    driftBiasVtanSpan: 55,
    allowTacticalStrafe: true,
    kiteStrafe: 0.65,
    flankStrafe: 0.60,
    mainGunMinRange: 250,
    mainGunCloseAlignRad: (35 * Math.PI) / 180,
    foreCriticalRatio: 0.20,
    lateralHealthyRatio: 0.50,
    preferBowFacing: true,
    useDeckRoll: false,
  }),
  frigate: Object.freeze({
    calmTurnCap: 0.55,
    raceTurnCap: 1.0,
    calmPitchCap: 0.55,
    racePitchCap: 1.0,
    calmPGain: 1.6,
    racePGain: 2.5,
    dGain: 0.45,
    calmSettleErr: 0.025,
    raceSettleErr: 0.01,
    calmSlewRate: 0.45,
    maxPursuitLeadBiasRad: (22 * Math.PI) / 180,
    driftBiasVtanStart: 30,
    driftBiasVtanSpan: 80,
    allowTacticalStrafe: false,
    kiteStrafe: 0,
    flankStrafe: 0,
    mainGunMinRange: 350,
    mainGunCloseAlignRad: (30 * Math.PI) / 180,
    foreCriticalRatio: 0.25,
    lateralHealthyRatio: 0.45,
    preferBowFacing: true,
    useDeckRoll: false,
  }),
  dreadnought: Object.freeze({
    calmTurnCap: 0.55,
    raceTurnCap: 1.0,
    calmPitchCap: 0.55,
    racePitchCap: 1.0,
    calmPGain: 1.5,
    racePGain: 2.5,
    dGain: 0.45,
    calmSettleErr: 0.025,
    raceSettleErr: 0.01,
    calmSlewRate: 0.35,
    maxPursuitLeadBiasRad: (12 * Math.PI) / 180,
    driftBiasVtanStart: 35,
    driftBiasVtanSpan: 85,
    allowTacticalStrafe: false,
    kiteStrafe: 0,
    flankStrafe: 0,
    mainGunMinRange: AI_DREAD_RUN_MIN_RANGE,
    mainGunCloseAlignRad: AI_DREAD_RUN_CLOSE_ALIGN_RAD,
    foreCriticalRatio: 0.25,
    lateralHealthyRatio: 0.45,
    preferBowFacing: true,
    useDeckRoll: true,
  }),
  // Enterprise NX-01: Yamato-class handling, shieldless, bow torpedo tubes (no railgun to wait for),
  // phase cannons cover every arc, so the bow stays on the enemy and strafing stays off.
  nx01: Object.freeze({
    calmTurnCap: 0.55,
    raceTurnCap: 1.0,
    calmPitchCap: 0.55,
    racePitchCap: 1.0,
    calmPGain: 1.5,
    racePGain: 2.5,
    dGain: 0.45,
    calmSettleErr: 0.025,
    raceSettleErr: 0.01,
    calmSlewRate: 0.35,
    maxPursuitLeadBiasRad: (14 * Math.PI) / 180,
    driftBiasVtanStart: 35,
    driftBiasVtanSpan: 85,
    allowTacticalStrafe: false,
    kiteStrafe: 0,
    flankStrafe: 0,
    mainGunMinRange: 0,
    mainGunCloseAlignRad: 0,
    foreCriticalRatio: 0,
    lateralHealthyRatio: 0,
    preferBowFacing: true,
    useDeckRoll: false,
  }),
  battlestar: Object.freeze({
    calmTurnCap: 0.48,
    raceTurnCap: 0.85,
    calmPitchCap: 0.48,
    racePitchCap: 0.85,
    calmPGain: 1.4,
    racePGain: 2.2,
    dGain: 1.8,
    overspeedAccel: 0.06,
    calmSettleErr: 0.03,
    raceSettleErr: 0.015,
    calmSlewRate: 0.30,
    maxPursuitLeadBiasRad: 10 * DEG,
    driftBiasVtanStart: 35,
    driftBiasVtanSpan: 85,
    allowTacticalStrafe: false,
    kiteStrafe: 0,
    flankStrafe: 0,
    mainGunMinRange: 0,
    mainGunCloseAlignRad: 0,
    foreCriticalRatio: 0,
    lateralHealthyRatio: 0,
    preferBowFacing: false,
    useDeckRoll: false,
    broadsideOnly: true,
  }),
});

/**
 * Returns the flight doctrine for a ship's hull class, defaulting to frigate.
 *
 * @param {object} ship
 * @returns {object}
 */
export function getHullFlightDoctrine(ship) {
  const legacyKey = ship?.hullClass ? toLegacyHullKey(ship.hullClass) : null; // table still keyed by legacy ids (Stage 5)
  if (legacyKey && Object.hasOwn(HULL_FLIGHT_DOCTRINES, legacyKey)) {
    return HULL_FLIGHT_DOCTRINES[legacyKey];
  }
  return HULL_FLIGHT_DOCTRINES.frigate;
}

/**
 * Desired roll angle (rad) that tilts the dorsal deck toward the enemy, so the
 * dreadnought's upward-only turrets (elevation 0..90 deg in the body frame) can bear.
 * Above/abeam targets stay capped at ±AI_DREAD_DECK_ROLL_MAX (35 deg); targets below
 * the keel plane roll past 35 deg (up to ±pi) with bow-cone fade and keel sign hysteresis.
 *
 * @param {{ x: number, y: number, z: number }} dirWorld - vector toward the enemy
 * @param {{ angle?: number, pitch?: number, rollAngle?: number }} [body={}]
 * @returns {number} roll in [-Math.PI, Math.PI]
 */
export function computeDeckRollTarget(dirWorld, body = {}) {
  const eb = worldToBody(dirWorld, { angle: body.angle ?? 0, pitch: body.pitch ?? 0, rollAngle: 0 });
  const mag = Math.hypot(eb.x, eb.y, eb.z);
  if (mag < 1e-8) return 0;
  const ex = eb.x / mag;
  const ey = eb.y / mag;
  const ez = eb.z / mag;
  const absY = Math.abs(ey);
  const theta = Math.atan2(absY, ez); // 0 overhead .. pi below keel
  const margin = (Math.PI / 2 - AI_DREAD_DECK_ROLL_MAX) * (ez < 0 ? Math.max(0, 1 + ez) : 1);
  const rollMag = Math.max(0, Math.min(Math.PI, theta - margin));

  if (ez >= 0) {
    return (ey >= 0 ? 1 : -1) * Math.min(AI_DREAD_DECK_ROLL_MAX, rollMag) * Math.min(1, absY / 0.1);
  }

  // Near-bow shallow dip fade: prefer pitching down rather than rolling when enemy is near nose
  const belowConeFade = (ex > 0.92 && ez > -0.35)
    ? Math.max(0, Math.min(1, (-ez - 0.12) / 0.23))
    : 1;
  // Keel hysteresis sign so direct-below targets do not flip left/right
  const rollSign = (absY < 0.15 && Math.abs(body.rollAngle || 0) > 0.1)
    ? (body.rollAngle >= 0 ? 1 : -1)
    : (ey >= 0 ? 1 : -1);
  return rollSign * rollMag * belowConeFade;
}

/** Seconds between AI gunner decisions (flak, target choice, charge start, release, torpedo). */
export const AI_GUNNER_DECISION_INTERVAL_SEC = 0.6;
/** One shared AI engineer action budget: seconds between discrete actions (0.5 s while the reactor is uncooled). */
export const AI_ENGINEER_ACTION_INTERVAL_SEC = 1.0;
export const AI_ENGINEER_ACTION_URGENT_SEC = 0.5;
/** Kept for existing imports: reroute moves share the engineer action budget. */
export const AI_ENGINEER_REROUTE_INTERVAL_SEC = AI_ENGINEER_ACTION_INTERVAL_SEC;
export const AI_ENGINEER_REROUTE_URGENT_SEC = AI_ENGINEER_ACTION_URGENT_SEC;

export const COOLANT_REACTOR_CORRIDOR = new Set([
  '2,3', '2,4', '2,5', '2,6', '2,7', '2,8', '2,9', '2,10'
]);

/**
 * Checks whether an unoccluded line-of-sight exists between two positions,
 * ignoring destroyed asteroids in 3D.
 *
 * @param {{ x: number, y: number, z?: number }} posA
 * @param {{ x: number, y: number, z?: number }} posB
 * @param {Array<object>} [asteroids=[]]
 * @returns {boolean}
 */
export function hasLineOfSight(posA, posB, asteroids = []) {
  if (!posA || !posB) return true;
  const dx = posB.x - posA.x;
  const dy = posB.y - posA.y;
  const dz = (posB.z ?? 0) - (posA.z ?? 0);
  const lenSq = dx * dx + dy * dy + dz * dz;
  if (lenSq < 1e-4) return true;

  for (const ast of asteroids) {
    if (ast.destroyed) continue;
    const astZ = ast.pos.z ?? 0;
    const t = Math.max(0, Math.min(1, ((ast.pos.x - posA.x) * dx + (ast.pos.y - posA.y) * dy + (astZ - (posA.z ?? 0)) * dz) / lenSq));
    const projX = posA.x + t * dx;
    const projY = posA.y + t * dy;
    const projZ = (posA.z ?? 0) + t * dz;
    const dist = Math.hypot(ast.pos.x - projX, ast.pos.y - projY, astZ - projZ);
    if (dist < ast.radius) {
      return false;
    }
  }
  return true;
}

/**
 * Helper to retrieve effective shield HP (taking power state into account).
 *
 * @param {object} shields - ship shields object
 * @param {string} quad - 'fore' | 'aft' | 'port' | 'starboard'
 * @returns {number}
 */
export function getEffectiveShieldHp(shields, quad) {
  if (!shields) return 0;
  if (typeof shields.getEffectiveHp === 'function') {
    return shields.getEffectiveHp(quad);
  }
  return shields.hp?.[quad] ?? 0;
}

/**
 * Normalizes an angle into [-π, π].
 *
 * @param {number} a
 * @returns {number}
 */
export function normalizeAngle(a) {
  let diff = a % (2 * Math.PI);
  if (diff > Math.PI) diff -= 2 * Math.PI;
  if (diff < -Math.PI) diff += 2 * Math.PI;
  return diff;
}

/**
 * Evaluates tactical metrics (shield healths, directional threats, enemy weaknesses)
 * and determines the ship's tactical stance and combat engagement parameters.
 *
 * @param {object} ship - friendly ship entity
 * @param {object} enemyShip - opponent ship entity
 * @param {object} roomState - room state
 * @returns {object} tactical evaluation state
 */
export function evaluateTacticalSituation(ship, enemyShip, roomState) {
  const shields = ship?.shields;
  const maxFore = shields?.maxHp?.fore || 100;
  const maxAft = shields?.maxHp?.aft || 100;
  const maxPort = shields?.maxHp?.port || 100;
  const maxStbd = shields?.maxHp?.starboard || 100;

  const foreHp = getEffectiveShieldHp(shields, 'fore');
  const aftHp = getEffectiveShieldHp(shields, 'aft');
  const portHp = getEffectiveShieldHp(shields, 'port');
  const stbdHp = getEffectiveShieldHp(shields, 'starboard');

  const foreRatio = maxFore > 0 ? foreHp / maxFore : 0;
  const aftRatio = maxAft > 0 ? aftHp / maxAft : 0;
  const portRatio = maxPort > 0 ? portHp / maxPort : 0;
  const stbdRatio = maxStbd > 0 ? stbdHp / maxStbd : 0;
  const maxOwnShieldRatio = Math.max(foreRatio, aftRatio, portRatio, stbdRatio);

  // bestOwnQuad: quadrant with highest effective HP (tie-breaking in order 'fore', 'starboard', 'port', 'aft')
  const ownQuads = ['fore', 'starboard', 'port', 'aft'];
  let bestOwnQuad = 'fore';
  let bestHp = -1;
  for (const q of ownQuads) {
    const hp = q === 'fore' ? foreHp : (q === 'starboard' ? stbdHp : (q === 'port' ? portHp : aftHp));
    if (hp > bestHp) {
      bestHp = hp;
      bestOwnQuad = q;
    }
  }

  // Enemy shield analysis
  const enemyQuads = ['fore', 'starboard', 'port', 'aft'];
  let weakestEnemyQuad = 'fore';
  let lowestEnemyHp = Infinity;
  let strongestEnemyQuad = 'fore';
  let highestEnemyHp = -Infinity;

  for (const q of enemyQuads) {
    const hp = getEffectiveShieldHp(enemyShip?.shields, q);
    if (hp < lowestEnemyHp) {
      lowestEnemyHp = hp;
      weakestEnemyQuad = q;
    }
    if (hp > highestEnemyHp) {
      highestEnemyHp = hp;
      strongestEnemyQuad = q;
    }
  }

  const weakestEnemyQuadHp = Number.isFinite(lowestEnemyHp) ? lowestEnemyHp : 0;
  const strongestEnemyQuadHp = Number.isFinite(highestEnemyHp) ? highestEnemyHp : 0;

  // Direction vector pointing outward from enemyShip.body.pos toward weakestEnemyQuad
  const enemyAngle = enemyShip?.body?.angle ?? enemyShip?.angle ?? 0;
  const enemyRollState = enemyShip?.body?.rollState ?? enemyShip?.rollState ?? 0;

  let weakAngle = enemyAngle;
  if (weakestEnemyQuad === 'aft') {
    weakAngle = enemyAngle + Math.PI;
  } else if (weakestEnemyQuad === 'starboard') {
    weakAngle = enemyAngle + (enemyRollState === 1 ? -Math.PI / 2 : Math.PI / 2);
  } else if (weakestEnemyQuad === 'port') {
    weakAngle = enemyAngle + (enemyRollState === 1 ? Math.PI / 2 : -Math.PI / 2);
  }

  const weakQuadDir = {
    x: Math.cos(weakAngle),
    y: Math.sin(weakAngle),
  };

  const weakQuadPos = enemyShip?.body?.pos
    ? {
        x: enemyShip.body.pos.x + 700 * weakQuadDir.x,
        y: enemyShip.body.pos.y + 700 * weakQuadDir.y,
        z: enemyShip.body.pos.z ?? 0,
      }
    : null;

  // Distances and enemy facing shield
  const shipPos = ship?.body?.pos || ship?.pos || { x: 0, y: 0, z: 0 };
  const enemyPos = enemyShip?.body?.pos || enemyShip?.pos || null;
  const distEnemy = enemyPos
    ? Math.hypot(enemyPos.x - shipPos.x, enemyPos.y - shipPos.y, (enemyPos.z ?? 0) - (shipPos.z ?? 0))
    : 2000;

  let enemyFacingHp = 100;
  if (enemyPos) {
    const dxToEnemy = shipPos.x - enemyPos.x;
    const dyToEnemy = shipPos.y - enemyPos.y;
    const hitAngleOnEnemy = Math.atan2(dyToEnemy, dxToEnemy);
    const enemyFacingQuad = getQuadrantForAngle(hitAngleOnEnemy, enemyAngle, enemyRollState);
    enemyFacingHp = getEffectiveShieldHp(enemyShip?.shields, enemyFacingQuad);
  }

  // Which of our own shield quadrants faces the enemy?
  let facingShieldSystemKey = 'shields_fore';
  if (enemyPos) {
    const dxFromEnemy = enemyPos.x - shipPos.x;
    const dyFromEnemy = enemyPos.y - shipPos.y;
    const hitAngleOnSelf = Math.atan2(dyFromEnemy, dxFromEnemy);
    const selfAngle = ship?.body?.angle ?? ship?.angle ?? 0;
    const selfRollState = ship?.body?.rollState ?? ship?.rollState ?? 0;
    const selfFacingQuad = getQuadrantForAngle(hitAngleOnSelf, selfAngle, selfRollState);
    facingShieldSystemKey = 'shields_' + selfFacingQuad;
  }

  const currentSpeed = ship?.body?.vel
    ? Math.hypot(ship.body.vel.x, ship.body.vel.y, ship.body.vel.z || 0)
    : 0;

  const hasShields = shipHasShields(ship);
  const hasLasers = shipHasLasers(ship);
  const hasRailgun = shipHasRailgun(ship);
  const laserPower = hasLasers ? getEffectiveLaserPower(ship, 0.8) : 0;
  const railgunPower = hasRailgun ? (ship?.powerMap?.weapons_railgun ?? 0.8) : 0;
  const railgunHealth = hasRailgun ? (ship?.weapons?.railgunHardware?.health ?? 100) : 0;
  const railgunJammed = hasRailgun ? (ship?.weapons?.railgunJammed ?? false) : true;
  const railgunOperational = hasRailgun && railgunHealth > 25 && !railgunJammed && railgunPower > 0;

  const laserHealth = hasLasers ? (ship?.weapons?.laserHardware?.health ?? 100) : 0;
  const laserOverheated = hasLasers ? (ship?.weapons?.overheated ?? false) : false;
  const hullHp = ship?.hullHp ?? 1000;
  const maxHullHp = ship?.maxHullHp ?? 1000;

  let stance = 'brawler';
  let minRange = 500;
  let maxRange = 900;

  // Stance determination (priority order)
  // 1. Evasive Regen (never triggered by zero shield ratios on shieldless hulls like battlestar)
  const isEvasiveRegen =
    (hasShields && (maxOwnShieldRatio < 0.20 ||
      (foreRatio < 0.20 && (hullHp / maxHullHp) < 0.60 && distEnemy < 1100))) ||
    (laserPower <= 0 && (!hasRailgun || railgunPower <= 0));

  // 2. Railgun Sniper
  const isSniperBand =
    hasRailgun &&
    ((ship?.weapons?.charging && (ship?.weapons?.chargeProgress ?? 0) > 0.35) || (ship?.weapons?.chargeProgress ?? 0) >= 1.0) &&
    currentSpeed > 0.5 &&
    foreHp < 130;

  const isRailgunSniper =
    hasRailgun &&
    (ship?.aiPreferredStance === 'railgun_sniper' ||
      (railgunOperational &&
        ((hasLasers && (laserOverheated || laserHealth < 50)) ||
         (foreHp < 85 && enemyFacingHp > 100 && distEnemy > 1000) ||
         isSniperBand)));

  // 3. Flank Weak Quadrant
  const isFlankWeakQuad =
    distEnemy < 1500 &&
    weakestEnemyQuadHp < 50 &&
    strongestEnemyQuadHp > 90;

  if (isEvasiveRegen) {
    stance = 'evasive_regen';
    minRange = 1150;
    maxRange = 1550;
  } else if (isRailgunSniper) {
    stance = 'railgun_sniper';
    minRange = 1250;
    maxRange = 1650;
  } else if (isHull(ship?.hullClass, 'galactica')) { // ship-specific: Galactica broadside stance
    stance = isFlankWeakQuad ? 'flank_weak_quad' : 'brawler';
    minRange = 700;
    maxRange = 1200;
  } else if (isHull(ship?.hullClass, 'nx01')) { // ship-specific: NX-01 bow-on brawler stance
    stance = 'brawler';
    minRange = 700;
    maxRange = 1300;
  } else if (isFlankWeakQuad) {
    stance = 'flank_weak_quad';
    minRange = 550;
    maxRange = 880;
  } else {
    stance = 'brawler';
    minRange = 500;
    maxRange = 900;
  }

  const tactical = {
    stance,
    minRange,
    maxRange,
    distEnemy,
    foreHp,
    aftHp,
    portHp,
    stbdHp,
    foreRatio,
    aftRatio,
    portRatio,
    stbdRatio,
    maxOwnShieldRatio,
    bestOwnQuad,
    facingShieldSystemKey,
    weakestEnemyQuad,
    weakestEnemyQuadHp,
    strongestEnemyQuadHp,
    weakQuadDir,
    weakQuadPos,
  };

  if (ship) {
    ship.aiTactical = tactical;
  }

  return tactical;
}

/**
 * Scans asteroids for an intact asteroid whose dynamic shatter debris would damage
 * the enemy ship while keeping the friendly ship safe.
 *
 * @param {object} ship - friendly ship entity
 * @param {object} enemyShip - opponent ship entity
 * @param {Array<object>} [asteroids=[]]
 * @returns {object|null} qualifying asteroid closest to enemy hull, or null
 */
export function findTacticalShatterAsteroid(ship, enemyShip, asteroids = []) {
  if (!ship?.body?.pos || !enemyShip?.body?.pos || !asteroids || asteroids.length === 0) {
    return null;
  }

  const myPos = ship.body.pos;
  const enemyPos = enemyShip.body.pos;
  const hasLasers = shipHasLasers(ship);
  const hasRailgun = shipHasRailgun(ship);
  const railgunPower = hasRailgun ? (ship.powerMap?.weapons_railgun ?? 0.8) : 0;
  const railgunCharged = hasRailgun && (ship.weapons?.chargeProgress ?? 0) >= 1.0;
  const laserPower = hasLasers ? getEffectiveLaserPower(ship, 0.8) : 0;
  const laserRange = hasLasers ? getAiLaserEngageRange(ship) : 0;

  let bestAsteroid = null;
  let minEnemyDist = Infinity;

  for (const ast of asteroids) {
    if (ast.destroyed) continue;

    const astPos = ast.pos || { x: ast.x, y: ast.y, z: ast.z || 0 };
    const radius = ast.radius || 140;

    const distEnemyToAst = Math.hypot(
      enemyPos.x - astPos.x,
      enemyPos.y - astPos.y,
      (enemyPos.z ?? 0) - (astPos.z ?? 0)
    );
    const distShipToAst = Math.hypot(
      myPos.x - astPos.x,
      myPos.y - astPos.y,
      (myPos.z ?? 0) - (astPos.z ?? 0)
    );

    // 1. Enemy is within debris blast proximity (surface distance <= 240)
    if (distEnemyToAst - radius > 240) continue;

    // 2. Friendly ship is safely outside self-damage range (surface distance >= 260)
    if (distShipToAst - radius < 260) continue;

    // 3. Unoccluded line of sight exists from ship to asteroid
    const otherAsteroids = asteroids.filter(a => a !== ast);
    if (!hasLineOfSight(myPos, astPos, otherAsteroids)) continue;

    // 4. Asteroid is within weapon range
    const canRailgun = hasRailgun && distShipToAst <= 2200 && (railgunPower > 0 || railgunCharged);
    const canLaser = hasLasers && distShipToAst <= laserRange && laserPower > 0 && (ast.hp ?? 100) <= 100;
    if (!canRailgun && !canLaser) continue;

    if (distEnemyToAst < minEnemyDist) {
      minEnemyDist = distEnemyToAst;
      bestAsteroid = ast;
    }
  }

  return bestAsteroid;
}

/** Pulse laser engagement range used by AIWeapons (m). */
export const AI_LASER_ENGAGE_RANGE = 1200;
/** Heavy railgun engagement range used by AIWeapons (m). */
export const AI_RAILGUN_ENGAGE_RANGE = 2200;
/** Railgun slug damage to the munitions derelict (m hull HP). */
const AI_DERELICT_RAILGUN_DAMAGE = 250;

/**
 * Finds a shot at the munitions derelict when an enemy ship is inside its
 * blast radius and the friendly ship is safely outside it.
 *
 * @param {object} ship - friendly ship entity
 * @param {object} enemyShip - opponent ship entity
 * @param {object|null} derelict - sector.munitionsDerelict
 * @param {Array<object>} [asteroids=[]]
 * @param {{ laserRange?: number, railgunRange?: number }} [opts={}]
 * @returns {{ target: object, aimPos: { x: number, y: number, z: number }, weapon: 'laser'|'railgun'|'torpedo' } | null}
 */
export function findTacticalDerelictShot(ship, enemyShip, derelict, asteroids = [], opts = {}) {
  if (!derelict || derelict.destroyed || !derelict.pos) return null;
  if (!ship?.body?.pos || !enemyShip?.body?.pos) return null;
  if (enemyShip.destroyed || (enemyShip.hullHp !== undefined && enemyShip.hullHp <= 0)) return null;
  if (isShipIntangible(enemyShip)) return null;
  if (ship.targetAvailable === false || ship.sensorsOnline === false) return null;

  const hasLasers = shipHasLasers(ship);
  const hasRailgun = shipHasRailgun(ship);
  const laserRange = opts.laserRange ?? (hasLasers ? getAiLaserEngageRange(ship) : 0);
  const railgunRange = opts.railgunRange ?? AI_RAILGUN_ENGAGE_RANGE;
  const spec = DERELICT_EXPLOSION_SPEC;
  const dPos = { x: derelict.pos.x, y: derelict.pos.y, z: derelict.pos.z ?? 0 };
  const myPos = ship.body.pos;
  const enemyPos = enemyShip.body.pos;
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.z ?? 0) - (b.z ?? 0));

  // Enemy must be inside the blast (centre distance, with a 40 m margin)
  if (dist(enemyPos, dPos) > spec.radius - 40) return null;
  // Friendly ship must be safely outside the blast
  const distShipToDerelict = dist(myPos, dPos);
  if (distShipToDerelict < spec.radius + 80) return null;

  const railgunPower = hasRailgun ? (ship.powerMap?.weapons_railgun ?? 0.8) : 0;
  const laserPower = hasLasers ? getEffectiveLaserPower(ship, 0.8) : 0;
  const railgunCharged = hasRailgun && (ship.weapons?.chargeProgress ?? 0) >= 1.0;
  const railgunReady = hasRailgun && (railgunPower > 0 || railgunCharged) && !ship.weapons?.railgunJammed;
  const torpedoPower = ship.powerMap?.weapons_torpedo ?? 0;
  const torpedoReady =
    !ship.inNebula &&
    torpedoPower > 0 &&
    (ship.weapons?.magazine ?? 0) > 0 &&
    (ship.weapons?.torpedoCooldown ?? 0) <= 0 &&
    (ship.weapons?.torpedoHardware?.health ?? 100) > 0 &&
    !ship.weapons?.torpedoThermal?.failed;
  const hp = derelict.hp ?? derelict.maxHp ?? DERELICT_MAX_HP;
  const lasersFailed = Boolean(ship.weapons?.laserThermal?.failed) || (ship.weapons?.laserHealth ?? 100) <= 0;

  let weapon = null;
  if (railgunReady && distShipToDerelict <= railgunRange && hp <= AI_DERELICT_RAILGUN_DAMAGE) {
    weapon = 'railgun';
  } else if (hasLasers && !lasersFailed && laserPower > 0 && distShipToDerelict <= laserRange) {
    weapon = 'laser';
  } else if (railgunReady && distShipToDerelict <= railgunRange) {
    weapon = 'railgun';
  } else if (!hasRailgun && torpedoReady && distShipToDerelict <= 2200) {
    const dx = dPos.x - myPos.x;
    const dy = dPos.y - myPos.y;
    const dz = dPos.z - (myPos.z ?? 0);
    const dAngle = Math.atan2(dy, dx);
    const dPitch = Math.atan2(dz, Math.max(1e-6, Math.hypot(dx, dy)));
    if (hasTorpedoArc(ship, dAngle, dPitch)) {
      weapon = 'torpedo';
    }
  }
  if (!weapon) return null;

  if (!hasLineOfSight(myPos, dPos, asteroids)) return null;

  // Lead the derelict's slow drift for the chosen weapon's muzzle speed
  const muzzleSpeed = weapon === 'laser'
    ? (ship.weapons?.laserMuzzleSpeed || LASER_MUZZLE_SPEED)
    : (weapon === 'torpedo'
      ? (ship.weapons?.torpedoMuzzleSpeed || TORPEDO_MUZZLE_SPEED)
      : (ship.weapons?.railgunMuzzleSpeed || 900));
  const lead = calculateLeadTarget(
    myPos,
    ship.body.vel ?? { x: 0, y: 0, z: 0 },
    dPos,
    derelict.vel ?? { x: 0, y: 0, z: 0 },
    muzzleSpeed
  );
  const leadOk = Number.isFinite(lead.x) && Number.isFinite(lead.y) && Number.isFinite(lead.z);
  const aimPos = leadOk ? { x: lead.x, y: lead.y, z: lead.z } : dPos;

  return { target: derelict, aimPos, weapon };
}

/**
 * Selects the optimal pinpoint subsystem target on the enemy ship.
 *
 * @param {object} ship - friendly ship entity
 * @param {object} enemyShip - opponent ship entity
 * @param {string} [stance='brawler']
 * @returns {string} subsystem key
 */
export function selectOptimalSubsystemTarget(ship, enemyShip, stance = 'brawler') {
  if (!enemyShip) return 'weapons_flak';

  const myPos = ship?.body?.pos || ship?.pos;
  const enemyPos = enemyShip?.body?.pos || enemyShip?.pos;
  const distEnemy = (myPos && enemyPos)
    ? Math.hypot(enemyPos.x - myPos.x, enemyPos.y - myPos.y, (enemyPos.z ?? 0) - (myPos.z ?? 0))
    : 1000;

  // 1. 'hyperspace' if enemy hyperspace equipped, charging, and health > 0
  if (
    shipHasHyperspace(enemyShip) &&
    enemyShip.hyperspace?.state === 'charging' &&
    (enemyShip.hyperspace?.health ?? 100) > 0
  ) {
    return 'hyperspace';
  }

  // 2. 'weapons_railgun' only if enemy has a railgun and health > 15
  const enemyHasRailgun = shipHasRailgun(enemyShip);
  const enemyRailgunHp = enemyHasRailgun ? (enemyShip.weapons?.railgunHardware?.health ?? 100) : 0;
  if (enemyHasRailgun && (stance === 'railgun_sniper' || enemyRailgunHp > 15)) {
    return 'weapons_railgun';
  }

  // 3. 'mainDrive' if enemy mainDrive health > 40 and distEnemy > 950
  const enemyMainDriveHp = enemyShip.body?.mainDrive?.health ?? 100;
  if (enemyMainDriveHp > 40 && distEnemy > 950) {
    return 'mainDrive';
  }

  // 4. 'weapons_laser' (or healthiest turret systemKey on Dreadnought/Battlestar) if enemy has lasers and health > 20
  if (shipHasLasers(enemyShip)) {
    if (Array.isArray(enemyShip.weapons?.turrets) && enemyShip.weapons.turrets.length > 0) {
      const intactTurret = enemyShip.weapons.turrets
        .filter(t => (t.hardware?.health ?? 100) > 20)
        .sort((a, b) => (b.hardware?.health ?? 100) - (a.hardware?.health ?? 100))[0];
      if (intactTurret?.systemKey) return intactTurret.systemKey;
    } else {
      const enemyLaserHp = enemyShip.weapons?.laserHardware?.health ?? 100;
      if (enemyLaserHp > 20) {
        return 'weapons_laser';
      }
    }
  }

  // 5. 'weapons_flak' (or healthiest dual-flak side) as fallback
  if (enemyShip.weapons?.dualFlak && enemyShip.weapons?.flakSides) {
    const portHp = enemyShip.weapons.flakSides.port?.hardware?.health ?? 100;
    const stbdHp = enemyShip.weapons.flakSides.starboard?.hardware?.health ?? 100;
    return portHp >= stbdHp ? 'weapons_flak_port' : 'weapons_flak_starboard';
  }
  if (!shipHasFlak(enemyShip)) return 'weapons_torpedo';
  return 'weapons_flak';
}

/**
 * Slew rate (rad/s) of the tactical aim target. Keeps a flipping target from snapping the heading.
 * Hazard escapes and shield-collapse responses bypass it (see AIHelm.update step 3b).
 */
export const AI_HELM_AIM_SLEW_RATE = 0.6;
/** Range-band hysteresis (m): a range mode only changes once the range is this far past a band edge. */
export const AI_HELM_RANGE_HYSTERESIS_M = 75;
/** A tactical stance must be wanted this long before the helm adopts it (s). */
export const AI_HELM_STANCE_HOLD_SEC = 2.0;
/** Minimum time a presented broadside is kept before a small HP gain can change it (s). */
export const AI_HELM_SIDE_HOLD_SEC = 4.0;
/** How long a shield collapse keeps the helm in urgent-response mode (s). */
export const AI_HELM_URGENT_HOLD_SEC = 2.5;
/** Incoming enemy torpedoes within this range trigger cover-seeking (m). */
export const AI_HELM_TORPEDO_THREAT_RANGE = 1400;
/** Cover point distance beyond an asteroid's surface (m). Widened to clear the keep-out zone. */
const AI_HELM_COVER_STANDOFF_M = 70;
/** Top approach speed to a torpedo-cover point (m/s). */
export const AI_HELM_COVER_MAX_SPEED = 45;
/** Braking deceleration assumed for the cover approach (m/s^2, RCS reverse). */
export const AI_HELM_COVER_BRAKE_ACCEL = 6;
/** Distance from the cover point at which the ship counts as arrived (m). */
export const AI_HELM_COVER_ARRIVE_M = 20;
/** Main drive throttle cap during the cover approach. */
const AI_HELM_COVER_MAX_THROTTLE = 0.35;
/** Velocity error (m/s) above which the nose points along the error instead of the cover heading. */
const AI_HELM_COVER_FLIP_DV = 30;

/** Range bands [min, max] (m) per committed stance. */
export const AI_HELM_STANCE_BANDS = {
  brawler: [500, 900],
  flank_weak_quad: [550, 880],
  railgun_sniper: [1250, 1650],
  evasive_regen: [1150, 1550],
  laser_standoff: [1300, 1500],
  close_in: [380, 600],
};

function dist3(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, (a.z ?? 0) - (b.z ?? 0));
}

/**
 * Reports which weapon classes a ship can actually fire right now.
 * Unknown fields fall back to the same defaults evaluateTacticalSituation uses.
 *
 * @param {object} s - ship entity
 * @returns {{ laser: boolean, railgun: boolean }}
 */
export function getWeaponReadiness(s) {
  if (!s || s.destroyed || (s.hullHp !== undefined && s.hullHp <= 0) || s.weaponsOnline === false) {
    return { laser: false, railgun: false };
  }
  const hasLasers = shipHasLasers(s);
  const hasRailgun = shipHasRailgun(s);
  let laserReady = false;
  if (hasLasers) {
    const pm = s.powerMap;
    const turrets = s.weapons?.turrets;
    if (Array.isArray(turrets) && turrets.length > 0 && pm && typeof pm === 'object' && PER_TURRET_LASER_SYSTEM_KEYS.some(k => k in pm)) {
      laserReady = turrets.some(t =>
        !t.disabled &&
        !t.thermal?.failed &&
        (t.hardware?.health ?? 100) > 20 &&
        (Number(pm[t.systemKey] ?? 0) || 0) > 0
      );
    } else {
      const laserPower = getEffectiveLaserPower(s, 0.8);
      const laserHp = Array.isArray(turrets) && turrets.length > 0
        ? Math.max(...turrets.map(t => t.hardware?.health ?? 100))
        : (s.weapons?.laserHardware?.health ?? 100);
      laserReady = laserPower > 0 && laserHp > 20;
    }
  }
  const railPower = hasRailgun ? (s.powerMap?.weapons_railgun ?? 0.8) : 0;
  const railHp = hasRailgun ? (s.weapons?.railgunHardware?.health ?? 100) : 0;
  const railCharged = hasRailgun && (s.weapons?.chargeProgress ?? 0) >= 1.0;
  return {
    laser: laserReady,
    railgun: hasRailgun && (railPower > 0 || railCharged) && railHp > 15 && !s.weapons?.railgunJammed,
  };
}

function getAIHelmState(ship, dt) {
  if (!ship.aiHelmState) {
    ship.aiHelmState = {
      t: 0,
      aimYaw: null,
      aimPitch: null,
      rangeMode: null,
      stance: null,
      stanceCandidate: null,
      candidateSince: 0,
      presentSide: null,
      presentSince: 0,
      shieldHp: null,
      urgentUntil: -Infinity,
      blastRetreat: false,
      mainGunRun: false,
      kiteStrafeSign: null,
      angleDiff: 0,
    };
  }
  ship.aiHelmState.t += dt;
  return ship.aiHelmState;
}

/**
 * Detects a sudden shield collapse since the last helm tick (a railgun hit, for example).
 * Gradual laser attrition does not count as urgent.
 */
function updateShieldUrgency(ship, state) {
  const quads = ['fore', 'aft', 'port', 'starboard'];
  const now = {};
  for (const q of quads) now[q] = getEffectiveShieldHp(ship.shields, q);
  let urgent = false;
  if (state.shieldHp) {
    for (const q of quads) {
      const maxQ = ship.shields?.maxHp?.[q] || 100;
      const drop = state.shieldHp[q] - now[q];
      if (drop >= 0.30 * maxQ) urgent = true;
      if (state.shieldHp[q] >= 0.25 * maxQ && now[q] <= 0) urgent = true;
    }
  }
  state.shieldHp = now;
  if (urgent) state.urgentUntil = state.t + AI_HELM_URGENT_HOLD_SEC;
  return urgent;
}

/** Angular deceleration (rad/s²) assumed by the steering overspeed guard. */
const AI_HELM_TURN_ACCEL = 0.6;
/**
 * Overspeed guard for steering onto a target. When the ship is turning toward the target faster
 * than the braking curve sqrt(2 a |e|) allows, the command brakes it, so it stops on target instead
 * of overshooting and swinging back. Near the target (|e| <= 0.02) the normal P-D damping is kept.
 */
function applyOverspeedGuard(error, rate, cmd, turnAccel = AI_HELM_TURN_ACCEL) {
  if (Math.abs(error) <= 0.02 || Math.sign(rate) !== Math.sign(error)) return cmd;
  const brake = Math.sqrt(2 * turnAccel * Math.abs(error));
  const over = Math.abs(rate) - brake;
  if (over <= 0) return cmd;
  return Math.max(-1, Math.min(1, -Math.sign(error) * over * 2.0));
}

/** Throttle ramp (command per second) and RCS translation ramp (command per second). */
const AI_HELM_THROTTLE_RAMP_UP = 1.2;
const AI_HELM_THROTTLE_RAMP_DOWN = 2.0;
const AI_HELM_RCS_RAMP = 3.0;

/**
 * Soft limit for steering commands: linear (identity) up to 0.8, then eases asymptotically to 1.0.
 * Continuous and monotonic, so a large error saturates without a hard corner.
 */
function softLimitCommand(x) {
  const a = Math.abs(x);
  if (a <= 0.8) return x;
  return Math.sign(x) * (0.8 + 0.2 * Math.tanh((a - 0.8) / 0.2));
}

/** Rate-limits a command toward its target. Starts at the target on the first use. */
function rampCommand(state, key, target, dt, rampUp, rampDown) {
  if (!state.cmd) state.cmd = {};
  if (!Number.isFinite(state.cmd[key])) {
    state.cmd[key] = target;
    return target;
  }
  const prev = state.cmd[key];
  const rate = Math.abs(target) >= Math.abs(prev) ? rampUp : rampDown;
  const maxStep = rate * dt;
  const next = prev + Math.max(-maxStep, Math.min(maxStep, target - prev));
  state.cmd[key] = next;
  return next;
}

/** Moves a committed value toward a target at a bounded rate. */
function slewAim(state, axis, target, maxRate, dt) {
  const key = axis === 'yaw' ? 'aimYaw' : 'aimPitch';
  if (!Number.isFinite(state[key])) {
    state[key] = target;
    return target;
  }
  const maxStep = maxRate * dt;
  const diff = axis === 'yaw' ? normalizeAngle(target - state[key]) : target - state[key];
  const step = Math.max(-maxStep, Math.min(maxStep, diff));
  state[key] = axis === 'yaw' ? normalizeAngle(state[key] + step) : state[key] + step;
  return state[key];
}

/** Desired stance from the tactical evaluation plus enemy weapon status (tactical distancing). */
function determineDesiredStance(tactical, ship, enemyShip) {
  const base = tactical.stance;
  if (base === 'evasive_regen') return base;
  const theirs = getWeaponReadiness(enemyShip);
  const ours = getWeaponReadiness(ship);
  // Enemy lasers down: close in for the kill (unless we have no lasers and a railgun to snipe with)
  if (!theirs.laser && (ours.laser || !ours.railgun)) return 'close_in';
  // Enemy has only lasers: sit just beyond laser reach, where our railgun can still hit
  if (theirs.laser && !theirs.railgun && ours.railgun) return 'laser_standoff';
  return base;
}

/** Commits a stance: a new one must be wanted for a hold period, unless urgent. */
function commitStance(state, desired, urgent) {
  if (state.stance === null || desired === state.stance) {
    state.stance = state.stance ?? desired;
    state.stanceCandidate = null;
    return state.stance;
  }
  if (desired === 'evasive_regen') {
    state.stance = desired;
    state.stanceCandidate = null;
    return state.stance;
  }
  if (state.stanceCandidate !== desired) {
    state.stanceCandidate = desired;
    state.candidateSince = state.t;
  }
  const hold = urgent ? 0 : AI_HELM_STANCE_HOLD_SEC;
  if (state.t - state.candidateSince >= hold) {
    state.stance = desired;
    state.stanceCandidate = null;
  }
  return state.stance;
}

/** Applies committed stance and range band to the tactical object (mutates it). */
function applyTacticalDistancing(tactical, state, ship, enemyShip, urgent) {
  const desired = determineDesiredStance(tactical, ship, enemyShip);
  const committed = commitStance(state, desired, urgent);
  const band = (isHull(ship?.hullClass, 'galactica') && committed !== 'evasive_regen') // ship-specific: Galactica range band
    ? [700, 1200]
    : (isHull(ship?.hullClass, 'nx01') && committed !== 'evasive_regen') // ship-specific: NX-01 range band

    ? [700, 1300]
    : (AI_HELM_STANCE_BANDS[committed] || AI_HELM_STANCE_BANDS.brawler);
  tactical.stance = committed;
  tactical.minRange = band[0];
  tactical.maxRange = band[1];
  return tactical;
}

/** Range mode with hysteresis so the helm does not flip between pursuit and hold at a band edge. */
function resolveRangeMode(state, dist, minR, maxR) {
  const h = AI_HELM_RANGE_HYSTERESIS_M;
  if (state.rangeMode === null) {
    state.rangeMode = dist > maxR ? 'pursue' : (dist < minR ? 'kite' : 'hold');
    return state.rangeMode;
  }
  const m = state.rangeMode;
  if (dist > maxR + h) state.rangeMode = 'pursue';
  else if (dist < minR - h) state.rangeMode = 'kite';
  else if (m === 'pursue' && dist < maxR - h) state.rangeMode = 'hold';
  else if (m === 'kite' && dist > minR + h) state.rangeMode = 'hold';
  return state.rangeMode;
}

function presentationAngle(side, angleToEnemy, rollState) {
  if (side === 'aft') return angleToEnemy + Math.PI;
  if (side === 'fore') return angleToEnemy;
  if (side === 'starboard') return rollState === 0 ? angleToEnemy - Math.PI / 2 : angleToEnemy + Math.PI / 2;
  return rollState === 0 ? angleToEnemy + Math.PI / 2 : angleToEnemy - Math.PI / 2;
}

/**
 * Computes normalized battery strength (0..1.2) across a set of Battlestar laser system keys,
 * weighting turret hardware health and power allocation.
 */
function getGalacticaBatteryScore(ship, systemKeys) {
  const pm = ship?.powerMap;
  const hasPerTurretKeys = Boolean(
    pm && typeof pm === 'object' && GALACTICA_LASER_SYSTEM_KEYS.some(k => k in pm)
  );
  const turrets = Array.isArray(ship?.weapons?.turrets) ? ship.weapons.turrets : null;
  let total = 0;
  let count = 0;
  for (const key of systemKeys) {
    const pwr = pm && typeof pm === 'object'
      ? Math.max(0, Number((hasPerTurretKeys ? pm[key] : (pm.weapons_laser ?? 1.0)) ?? 0) || 0)
      : 1.0;
    const pwrFactor = pwr > 0 ? Math.min(1.2, pwr) : 0;
    const matching = turrets ? turrets.filter(t => t.systemKey === key) : [];
    if (matching.length > 0) {
      for (const t of matching) {
        const hp = t.thermal?.failed ? 0 : Math.max(0, Math.min(100, t.hardware?.health ?? 100)) / 100;
        total += hp * pwrFactor;
        count += 1;
      }
    } else {
      total += pwrFactor;
      count += 1;
    }
  }
  return count > 0 ? total / count : 0;
}

/**
 * Checks whether a desired aim angle/pitch lies within the ship's forward torpedo launch cone.
 */
export function hasTorpedoArc(ship, aimAngle, aimPitch = 0) {
  const weapons = ship?.weapons;
  const body = ship?.body;
  if (!weapons || !body) return false;
  if (!(weapons.torpedoConeHalfAngle > 0)) return true;
  if (typeof weapons.getTorpedoAlignment === 'function') {
    return Boolean(weapons.getTorpedoAlignment(body, aimAngle, aimPitch)?.inCone);
  }
  const cp = Math.cos(body.pitch || 0);
  const sp = Math.sin(body.pitch || 0);
  const ca = Math.cos(body.angle || 0);
  const sa = Math.sin(body.angle || 0);
  const acp = Math.cos(aimPitch || 0);
  const dot = Math.max(
    -1,
    Math.min(1, cp * ca * acp * Math.cos(aimAngle) + cp * sa * acp * Math.sin(aimAngle) + sp * Math.sin(aimPitch || 0))
  );
  return Math.acos(dot) <= weapons.torpedoConeHalfAngle;
}

/** Closing-jump standoff: the AI wants to land this far short of the enemy. */
export const AI_HYPERSPACE_CLOSE_STANDOFF_M = 900;
/** Refuse a closing jump whose shortest unboosted landing overshoots the desired distance by more than this. */
export const AI_HYPERSPACE_MAX_OVERSHOOT_M = 1500;
/** Charge at which the engineer commits to the boost state that fixes the jump distance. */
export const AI_HYPERSPACE_BOOST_DECIDE_CHARGE = 0.80;

/**
 * Closing-jump intent: desired travel distance and whether a boosted (power 1.2) jump lands closer than an unboosted (1.0) one.
 */
export function computeHyperspaceCloseIntent(distEnemy) {
  const desiredDist = Math.max(0, distEnemy - AI_HYPERSPACE_CLOSE_STANDOFF_M);
  const c120 = getHyperspaceJumpDistanceBand(1.2).center;
  const c100 = getHyperspaceJumpDistanceBand(1.0).center;
  return { desiredDist, wantBoost: Math.abs(c120 - desiredDist) < Math.abs(c100 - desiredDist) };
}

/**
 * Determines whether a Battlestar should initiate a Hyperspace Jump to close distance
 * on an enemy outside its 1800 m laser range.
 */
export function shouldJumpToCloseDistance(ship, enemyShip, roomState = null, emergencyNav = false) {
  if (!ship || !isHull(ship.hullClass, 'galactica') || !ship.body?.pos) return false; // ship-specific: only the Galactica jumps to close distance
  if (emergencyNav || ship.destroyed || isShipIntangible(ship)) return false;
  if (ship.wormhole?.state === 'transit') return false;
  if (roomState?.state && roomState.state !== 'playing') return false;

  const hs = ship.hyperspace;
  if (!hs || hs.state !== 'ready' || hs.failed || (hs.health ?? 100) <= 0) return false;
  if ((ship.powerMap?.hyperspace ?? 0) <= 0) return false;

  if (
    !enemyShip ||
    !enemyShip.body?.pos ||
    enemyShip.destroyed ||
    (enemyShip.hullHp !== undefined && enemyShip.hullHp <= 0) ||
    isShipIntangible(enemyShip) ||
    ship.targetAvailable === false ||
    ship.sensorsOnline === false
  ) {
    return false;
  }

  const dx = enemyShip.body.pos.x - ship.body.pos.x;
  const dy = enemyShip.body.pos.y - ship.body.pos.y;
  const dz = (enemyShip.body.pos.z ?? 0) - (ship.body.pos.z ?? 0);
  const distEnemy = Math.hypot(dx, dy, dz);
  const maxLaserRange = ship.weapons?.laserMaxRange || 1800;
  if (distEnemy <= maxLaserRange) return false;

  // Do not start a jump whose shortest landing would fly far past the enemy.
  const closeIntent = computeHyperspaceCloseIntent(distEnemy);
  const unboostedPower = Math.min(1.0, Math.max(0, Number(ship.powerMap?.hyperspace ?? 1.0)));
  if (closeIntent.desiredDist + AI_HYPERSPACE_MAX_OVERSHOOT_M < getHyperspaceJumpDistanceBand(unboostedPower).min) return false;

  const uLosX = dx / Math.max(1, distEnemy);
  const uLosY = dy / Math.max(1, distEnemy);
  const uLosZ = dz / Math.max(1, distEnemy);
  const vRelX = (ship.body.vel?.x ?? 0) - (enemyShip.body.vel?.x ?? 0);
  const vRelY = (ship.body.vel?.y ?? 0) - (enemyShip.body.vel?.y ?? 0);
  const vRelZ = (ship.body.vel?.z ?? 0) - (enemyShip.body.vel?.z ?? 0);
  const vClosing = vRelX * uLosX + vRelY * uLosY + vRelZ * uLosZ;

  // Jump if enemy is far out (> 2400 m) or kiting / not closing fast enough
  const needed = distEnemy > 2400 || vClosing < 35 * SHIP_PACING_SCALE;
  if (!needed) return false;

  // Wait until bow is roughly inside the 60-deg forward cone so jump closes toward the target
  const angleToEnemy = Math.atan2(dy, dx);
  const yawErr = Math.abs(normalizeAngle(angleToEnemy - (ship.body.angle ?? 0)));
  if (yawErr > (60 * Math.PI) / 180) return false;

  return true;
}

/**
 * Chooses which shield quadrant (or broadside battery on shieldless Battlestar) to present to the enemy,
 * with hysteresis. A small HP change never flips the broadside; a collapse does, immediately.
 */
export function choosePresentedSide(state, ship, foreCritical, urgent, broadsideOnly = false, preferBowFacing = true) {
  if (isHull(ship?.hullClass, 'nx01') && !broadsideOnly) { // ship-specific: NX-01 keeps its bow on the enemy
    // Bow-mounted torpedo tubes (+/-45 degree cone) and omni-arc phase cannons: keep the bow on the enemy.
    if (state.presentSide !== 'fore') {
      state.presentSide = 'fore';
      state.presentSince = state.t;
    }
    return 'fore';
  }
  if (isHull(ship?.hullClass, 'galactica') || !shipHasShields(ship)) { // ship-specific: Galactica battery presentation
    const portScore = getGalacticaBatteryScore(ship, ['weapons_laser_port_fwd', 'weapons_laser_port_aft']);
    const stbdScore = getGalacticaBatteryScore(ship, ['weapons_laser_stbd_fwd', 'weapons_laser_stbd_aft']);
    const foreScore = getGalacticaBatteryScore(ship, ['weapons_laser_fore']);
    const scores = { port: portScore, starboard: stbdScore, fore: foreScore, aft: 0 };

    const broadsidesCrippled = Math.max(portScore, stbdScore) < 0.25;
    let cand;
    if (broadsidesCrippled && foreScore >= 0.35) {
      cand = 'fore';
    } else if (!broadsideOnly && !foreCritical && preferBowFacing && foreScore >= Math.max(portScore, stbdScore)) {
      cand = 'fore';
    } else {
      cand = stbdScore >= portScore ? 'starboard' : 'port';
    }

    const cur = state.presentSide;
    if (cur === null || cur === 'aft' || (cur === 'fore' && cand !== 'fore') || (cand === 'fore' && broadsidesCrippled)) {
      if (cur !== cand) {
        state.presentSide = cand;
        state.presentSince = state.t;
      }
      return state.presentSide;
    }
    if (cur === cand) return cur;

    const curScore = scores[cur] ?? 0;
    const candScore = scores[cand] ?? 0;
    const sinceSwitch = state.t - state.presentSince;
    const curDead = curScore <= 0.05 && candScore > 0.05;
    const bigGain = candScore - curScore >= 0.20;
    const modestGain = sinceSwitch >= AI_HELM_SIDE_HOLD_SEC * 2 && candScore - curScore > 0.05;
    if (curDead || bigGain || modestGain) {
      state.presentSide = cand;
      state.presentSince = state.t;
    }
    return state.presentSide;
  }

  const hp = {
    fore: getEffectiveShieldHp(ship.shields, 'fore'),
    aft: getEffectiveShieldHp(ship.shields, 'aft'),
    port: getEffectiveShieldHp(ship.shields, 'port'),
    starboard: getEffectiveShieldHp(ship.shields, 'starboard'),
  };
  const maxOf = (q) => ship.shields?.maxHp?.[q] || 100;
  const broadMax = Math.max(hp.fore, hp.port, hp.starboard);

  let cand;
  if (hp.aft > broadMax + 40 && broadMax < 35) cand = 'aft';
  else if (!broadsideOnly && !foreCritical && (preferBowFacing || (hp.fore >= hp.port && hp.fore >= hp.starboard))) cand = 'fore';
  else if (hp.starboard >= hp.port) cand = 'starboard';
  else cand = 'port';

  const cur = state.presentSide;
  if (cur === null || urgent) {
    if (cur !== cand) {
      state.presentSide = cand;
      state.presentSince = state.t;
    }
    return state.presentSide;
  }
  if (cur === cand) return cur;

  const curInvalid = cur === 'fore' && foreCritical;
  const gain = hp[cand] - hp[cur];
  const sinceSwitch = state.t - state.presentSince;
  const bigGain = gain >= 0.25 * Math.max(maxOf(cand), maxOf(cur));
  const modestGain = sinceSwitch >= (broadsideOnly ? AI_HELM_SIDE_HOLD_SEC * 3 : AI_HELM_SIDE_HOLD_SEC) && gain > 0.05 * Math.max(maxOf(cand), maxOf(cur));
  if (curInvalid || bigGain || modestGain) {
    state.presentSide = cand;
    state.presentSince = state.t;
  }
  return state.presentSide;
}

/**
 * Torpedo cover: when an enemy torpedo is closing on us, find an intact asteroid whose far side
 * shields us from it, and return the cover point to steer for.
 *
 * The cover point sits outside the asteroid keep-out zone (see getAsteroidClearance).
 *
 * @returns {{ angle: number, pitch: number, point: object, distToPoint: number, threat: object } | null}
 */
export function findTorpedoCover(ship, roomState, enemyShip = null) {
  const projectiles = roomState?.projectiles || [];
  const asteroids = roomState?.sector?.asteroids || [];
  if (!ship?.body?.pos || asteroids.length === 0) return null;
  const me = ship.body.pos;

  let threat = null;
  let threatDist = Infinity;
  for (const p of projectiles) {
    // Lost torpedoes (in a cloud, or without a visible target) are not homing, so they are not a threat
    if (p.destroyed || p.lost || p.shooterId === ship.id || (p.type !== 'torpedo' && !p.torpedoType)) continue;
    const d = dist3(p.pos, me);
    if (d > AI_HELM_TORPEDO_THREAT_RANGE) continue;
    const vel = p.vel || { x: 0, y: 0, z: 0 };
    const closing = vel.x * (me.x - p.pos.x) + vel.y * (me.y - p.pos.y) + (vel.z || 0) * ((me.z ?? 0) - (p.pos.z ?? 0));
    if (closing <= 0) continue;
    if (d < threatDist) {
      threatDist = d;
      threat = p;
    }
  }
  if (!threat) return null;

  let best = null;
  for (const ast of asteroids) {
    if (ast.destroyed || !ast.pos) continue;
    const r = ast.radius || 140;
    const ux = ast.pos.x - threat.pos.x;
    const uy = ast.pos.y - threat.pos.y;
    const uz = (ast.pos.z ?? 0) - (threat.pos.z ?? 0);
    const n = Math.hypot(ux, uy, uz);
    if (n < 1) continue;
    const standoff = Math.max(AI_HELM_COVER_STANDOFF_M, getAsteroidClearance(ast, enemyShip) + 40);
    const point = {
      x: ast.pos.x + (ux / n) * (r + standoff),
      y: ast.pos.y + (uy / n) * (r + standoff),
      z: (ast.pos.z ?? 0) + (uz / n) * (r + standoff),
    };
    // The cover point must lie behind the asteroid, on the far side from the torpedo
    if (dist3(threat.pos, point) <= n) continue;
    const dC = dist3(point, me);
    if (dC > 900) continue;
    if (!best || dC < best.distToPoint) best = { point, distToPoint: dC };
  }
  if (!best) return null;

  const dx = best.point.x - me.x;
  const dy = best.point.y - me.y;
  const dz = (best.point.z ?? 0) - (me.z ?? 0);
  const horiz = Math.max(1, Math.hypot(dx, dy));
  return {
    angle: Math.atan2(dy, dx),
    pitch: Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, Math.atan2(dz, horiz))),
    point: best.point,
    distToPoint: best.distToPoint,
    threat,
  };
}

/**
 * Asteroid keep-out margin (m beyond the surface). Widened when the enemy can shoot the asteroid,
 * because their shot would blast anything within ~240 m of it.
 */
function getAsteroidClearance(ast, enemyShip) {
  const base = 240;
  if (!enemyShip?.body?.pos || !ast.pos) return base;
  const theirs = getWeaponReadiness(enemyShip);
  const reach = theirs.railgun ? AI_RAILGUN_ENGAGE_RANGE : (theirs.laser ? AI_LASER_ENGAGE_RANGE : 0);
  if (reach > 0 && dist3(enemyShip.body.pos, ast.pos) <= reach) return 390;
  return base;
}

/**
 * Retreat from an enemy ship whose reactor is in meltdown. Returns the escape heading, or null.
 * Shields are the main factor: a weakened ship keeps a wider berth. Hysteresis via state.blastRetreat.
 */
function getEnemyBlastRetreat(ship, enemyShip, state) {
  if (!enemyShip?.reactorMeltdown?.inDanger || !enemyShip.body?.pos || !ship.body?.pos) {
    state.blastRetreat = false;
    return null;
  }
  const legacyEnemyHull = enemyShip?.hullClass ? toLegacyHullKey(enemyShip.hullClass) : null; // SHIP_EXPLOSION_SPECS still keyed by legacy ids (Stage 5)
  const spec = (legacyEnemyHull && SHIP_EXPLOSION_SPECS[legacyEnemyHull]) || SHIP_EXPLOSION_SPECS.frigate;
  let maxRatio = 0;
  for (const q of ['fore', 'aft', 'port', 'starboard']) {
    const maxQ = ship.shields?.maxHp?.[q] || 100;
    maxRatio = Math.max(maxRatio, getEffectiveShieldHp(ship.shields, q) / maxQ);
  }
  const margin = maxRatio < 0.5 ? 700 : 250;
  const dist = dist3(ship.body.pos, enemyShip.body.pos);
  if (!state.blastRetreat && dist > spec.radius + margin) return null;
  if (state.blastRetreat && dist > spec.radius + margin + 300) {
    state.blastRetreat = false;
    return null;
  }
  state.blastRetreat = true;
  const dx = ship.body.pos.x - enemyShip.body.pos.x;
  const dy = ship.body.pos.y - enemyShip.body.pos.y;
  const dz = (ship.body.pos.z ?? 0) - (enemyShip.body.pos.z ?? 0);
  const horiz = Math.max(1, Math.hypot(dx, dy));
  return {
    angle: Math.atan2(dy, dx),
    pitch: Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, Math.atan2(dz, horiz))),
  };
}

export class AIHelm {
  /**
   * Updates helm steering, translation, and tactical attitude.
   *
   * @param {object} ship - friendly ship entity { id, body, shields, hullHp, ... }
   * @param {object} enemyShip - opponent ship entity
   * @param {object} roomState - { sector, projectiles, ... }
   * @param {number} dt - simulation timestep (s)
   */
  static update(ship, enemyShip, roomState, dt) {
    if (
      !ship ||
      !ship.body ||
      ship.destroyed ||
      (ship.hullHp !== undefined && ship.hullHp <= 0) ||
      Boolean(roomState?.replayActive) ||
      (roomState?.state && roomState.state !== 'playing')
    ) {
      return { forward: 0, strafe: 0, turn: 0, roll: 0, pitch: 0, throttle: 0, rcsForward: 0 };
    }

    if (
      isShipIntangible(ship) ||
      (ship.hyperspace?.state === 'rebooting' && (ship.hyperspace.rebootTimer ?? 0) < getHyperspaceRebootDurations(ship).stage1Sec)
    ) {
      ship.body.commandPilot({ forward: 0, strafe: 0, turn: 0, roll: 0, pitch: 0 });
      if (ship.helmInput) {
        ship.helmInput.forward = 0;
        ship.helmInput.strafe = 0;
        ship.helmInput.turn = 0;
        ship.helmInput.roll = 0;
        ship.helmInput.pitch = 0;
        ship.helmInput.rcsForward = 0;
        ship.helmInput.mainThrottle = 0;
      }
      return { forward: 0, strafe: 0, turn: 0, roll: 0, pitch: 0, throttle: 0, rcsForward: 0 };
    }

    const body = ship.body;
    if (body.autoDodge) {
      body.cancelAutoDodge?.();
    }
    const doctrine = getHullFlightDoctrine(ship);
    const isYamato = isHull(ship?.hullClass, 'yamato'); // ship-specific: Yamato helm doctrine
    const isGalactica = isHull(ship?.hullClass, 'galactica'); // ship-specific: Galactica helm doctrine
    const hasShields = shipHasShields(ship);
    const hasRailgun = shipHasRailgun(ship);
    const hasFixedMainGun = Boolean(hasRailgun && ship.weapons?.mainGun);
    let forward = 0;
    let strafe = 0;
    let turn = 0;
    let roll = 0;
    let pitch = 0;
    let rcsForward = 0;

    const helmState = getAIHelmState(ship, dt);
    helmState.mainGunRun = false;
    const shieldUrgent = hasShields ? updateShieldUrgency(ship, helmState) : false;
    const urgent = hasShields ? (shieldUrgent || helmState.t < helmState.urgentUntil) : false;

    // 1. Boundary & Hazard Avoidance (Highest Priority)
    const arenaRadius = roomState?.sector?.arenaRadius || ARENA_RADIUS;
    const distFromCenter = Math.hypot(body.pos.x, body.pos.y, body.pos.z || 0);
    const outwardVel = distFromCenter > 1
      ? (body.pos.x * body.vel.x + body.pos.y * body.vel.y + (body.pos.z || 0) * (body.vel.z || 0)) / distFromCenter
      : 0;
    const currentSpeed = Math.hypot(body.vel.x, body.vel.y, body.vel.z || 0);

    let emergencyNav = false;
    let desiredAngle = body.angle;
    let desiredPitch = body.pitch || 0;

    const nearBoundary = distFromCenter > arenaRadius * 0.8 || Boolean(ship.inDampeningField);
    const fastOutward = distFromCenter > arenaRadius * 0.68 && outwardVel > 45 * SHIP_PACING_SCALE;

    if (nearBoundary || fastOutward) {
      if (currentSpeed > 0.5) {
        // Desired inward velocity: v_des = -95 * SHIP_PACING_SCALE * (pos / distFromCenter)
        const desSpeed = 95 * SHIP_PACING_SCALE;
        const desVx = -desSpeed * (body.pos.x / distFromCenter);
        const desVy = -desSpeed * (body.pos.y / distFromCenter);
        const desVz = -desSpeed * ((body.pos.z || 0) / distFromCenter);
        const dvX = desVx - body.vel.x;
        const dvY = desVy - body.vel.y;
        const dvZ = desVz - (body.vel.z || 0);

        desiredAngle = Math.atan2(dvY, dvX);
        desiredPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, Math.atan2(dvZ, Math.max(1, Math.hypot(dvX, dvY)))));

        let angleDiff = normalizeAngle(desiredAngle - body.angle);
        if (Math.cos(angleDiff) < 0.35) {
          forward = 0.0;
          rcsForward = -1.0;
        } else {
          forward = 1.0;
        }
      } else {
        // Stationary initial condition: steer directly towards center (0, 0, 0)
        desiredAngle = Math.atan2(-body.pos.y, -body.pos.x);
        desiredPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, Math.atan2(-(body.pos.z || 0), Math.max(1, Math.hypot(body.pos.x, body.pos.y)))));
        forward = 1.0;
      }
      emergencyNav = true;
    } else if (roomState?.sector?.gravityWells && roomState.sector.gravityWells.length > 0) {
      // Check micro-singularities
      for (const well of roomState.sector.gravityWells) {
        const wellPos = well.pos || { x: well.x, y: well.y, z: well.z || 0 };
        const distWell = Math.hypot(body.pos.x - wellPos.x, body.pos.y - wellPos.y, (body.pos.z || 0) - (wellPos.z ?? 0));
        const dangerRadius = Math.max(500, (well.pullRadius || 1500) * 0.45);
        if (distWell < dangerRadius) {
          desiredAngle = Math.atan2(body.pos.y - wellPos.y, body.pos.x - wellPos.x);
          desiredPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, Math.atan2((body.pos.z || 0) - (wellPos.z ?? 0), Math.max(1, Math.hypot(body.pos.x - wellPos.x, body.pos.y - wellPos.y)))));
          forward = 1.0;
          emergencyNav = true;
          break;
        }
      }
    }

    // Enemy reactor meltdown: get clear of the blast, wider when shields are weak
    if (!emergencyNav && enemyShip) {
      const blastRetreat = getEnemyBlastRetreat(ship, enemyShip, helmState);
      if (blastRetreat) {
        desiredAngle = blastRetreat.angle;
        desiredPitch = blastRetreat.pitch;
        forward = 1.0;
        emergencyNav = true;
      }
    }

    // Asteroid Avoidance
    if (!emergencyNav && roomState?.sector?.asteroids) {
      const avoidList = roomState.sector.asteroidFragments?.length
        ? [...roomState.sector.asteroids, ...roomState.sector.asteroidFragments]
        : roomState.sector.asteroids;
      for (const ast of avoidList) {
        if (ast.destroyed) continue;
        const astPos = ast.pos || { x: ast.x, y: ast.y, z: ast.z || 0 };
        const distAst = Math.hypot(body.pos.x - astPos.x, body.pos.y - astPos.y, (body.pos.z || 0) - (astPos.z ?? 0));
        if (distAst < (ast.radius || 140) + getAsteroidClearance(ast, enemyShip)) {
          desiredAngle = Math.atan2(body.pos.y - astPos.y, body.pos.x - astPos.x);
          desiredPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, Math.atan2((body.pos.z || 0) - (astPos.z ?? 0), Math.max(1, Math.hypot(body.pos.x - astPos.x, body.pos.y - astPos.y)))));
          forward = 0.85;
          emergencyNav = true;
          break;
        }
      }
    }

    // 1b. Kobayashi Maru Rescue Station-Keeping (Alpha hero with spare capacity when no hostile < 1200 m)
    let kmHoldStation = false;
    if (
      !emergencyNav &&
      roomState?.matchMode === 'kobayashi_maru' &&
      roomState?.kmTransport &&
      !roomState.kmTransport.destroyed &&
      roomState.kmTransport.survivorsAboard > 0 &&
      (ship.alliance || ship.team || ship.id) === 'alpha'
    ) {
      const kmHero = roomState.kmState?.heroes?.[ship.id];
      const hasCapacity = kmHero && kmHero.state === 'active' && kmHero.aboard < kmHero.capacity;
      if (hasCapacity) {
        const hostiles = typeof roomState.getHostileShips === 'function'
          ? roomState.getHostileShips(ship)
          : (enemyShip ? [enemyShip] : []);
        let nearestHostileDist = Infinity;
        for (const h of hostiles) {
          if (!h || h.destroyed || h.withdrawn || (h.hullHp !== undefined && h.hullHp <= 0) || !h.body?.pos) continue;
          const d = Math.hypot(
            h.body.pos.x - body.pos.x,
            h.body.pos.y - body.pos.y,
            (h.body.pos.z ?? 0) - (body.pos.z ?? 0)
          );
          if (d < nearestHostileDist) nearestHostileDist = d;
        }
        if (nearestHostileDist >= 1200) {
          kmHoldStation = true;
          const tPos = roomState.kmTransport.pos;
          const dxT = tPos.x - body.pos.x;
          const dyT = tPos.y - body.pos.y;
          const dzT = (tPos.z ?? 0) - (body.pos.z ?? 0);
          const distXYT = Math.hypot(dxT, dyT);
          const distT = Math.hypot(dxT, dyT, dzT);
          const holdDist = 350;
          const errDist = distT - holdDist;
          const ux = distT > 1 ? dxT / distT : 1;
          const uy = distT > 1 ? dyT / distT : 0;
          const uz = distT > 1 ? dzT / distT : 0;

          if (distT <= holdDist + 100 && currentSpeed < 16) {
            desiredAngle = enemyShip?.body?.pos
              ? Math.atan2(enemyShip.body.pos.y - body.pos.y, enemyShip.body.pos.x - body.pos.x)
              : Math.atan2(dyT, dxT);
            desiredPitch = enemyShip?.body?.pos
              ? Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, Math.atan2((enemyShip.body.pos.z ?? 0) - (body.pos.z ?? 0), Math.max(1, Math.hypot(enemyShip.body.pos.x - body.pos.x, enemyShip.body.pos.y - body.pos.y)))))
              : Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, Math.atan2(dzT, Math.max(1, distXYT))));
            const vRadial = Math.max(-15, Math.min(15, errDist * 0.15));
            const dvX = ux * vRadial - body.vel.x;
            const dvY = uy * vRadial - body.vel.y;
            const cosH = Math.cos(body.angle);
            const sinH = Math.sin(body.angle);
            const bodyFwd = dvX * cosH + dvY * sinH;
            const bodyStbd = dvY * cosH - dvX * sinH;
            forward = 0.0;
            rcsForward = Math.abs(bodyFwd) > 1.0 ? Math.max(-1, Math.min(1, bodyFwd / 10)) : 0.0;
            strafe = Math.abs(bodyStbd) > 1.0 ? Math.max(-1, Math.min(1, bodyStbd / 12)) : 0.0;
          } else {
            const sign = errDist >= 0 ? 1 : -1;
            const cd = Math.abs(errDist);
            const vMag = cd <= 35 ? 0 : Math.min(95 * SHIP_PACING_SCALE, Math.sqrt(2 * 18 * (cd - 35)));
            const desVx = ux * sign * vMag;
            const desVy = uy * sign * vMag;
            const desVz = uz * sign * vMag;
            const dvX = desVx - body.vel.x;
            const dvY = desVy - body.vel.y;
            const dvZ = desVz - (body.vel.z || 0);
            const dvMag = Math.hypot(dvX, dvY, dvZ);
            if (dvMag > 22) {
              desiredAngle = Math.atan2(dvY, dvX);
              desiredPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, Math.atan2(dvZ, Math.max(1, Math.hypot(dvX, dvY)))));
            } else {
              desiredAngle = Math.atan2(dyT, dxT);
              desiredPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, Math.atan2(dzT, Math.max(1, distXYT))));
            }
            const cosH = Math.cos(body.angle);
            const sinH = Math.sin(body.angle);
            const bodyFwd = dvX * cosH + dvY * sinH;
            const bodyStbd = dvY * cosH - dvX * sinH;
            const aimDiffT = normalizeAngle(desiredAngle - body.angle);
            const alignCosT = Math.cos(aimDiffT) * Math.cos(desiredPitch - (body.pitch || 0));
            forward = alignCosT > 0.85 && bodyFwd > 2 ? Math.min(0.85, bodyFwd / 55) : 0.0;
            rcsForward = bodyFwd < -2 ? Math.max(-1, bodyFwd / 12) : (bodyFwd > 2 && forward === 0 ? Math.min(0.8, bodyFwd / 12) : 0.0);
            strafe = Math.abs(bodyStbd) > 2 ? Math.sign(bodyStbd) * Math.min(0.8, Math.abs(bodyStbd) / 15) : 0.0;
          }
          if (Math.abs(body.rollOmega) > 0.01) {
            body.stopRoll(true);
          }
        }
      }
    }

    // 2. Tactical Combat Navigation (when not in emergency hazard avoidance or KM rescue hold)
    const canTargetEnemy = !emergencyNav &&
      !kmHoldStation &&
      enemyShip &&
      enemyShip.body &&
      enemyShip.hullHp > 0 &&
      !isShipIntangible(enemyShip) &&
      ship.targetAvailable !== false &&
      ship.sensorsOnline !== false;

    if (canTargetEnemy) {
      const tactical = evaluateTacticalSituation(ship, enemyShip, roomState);
      // Heavy capital hulls turn slowly: do not start the drive from rest until the nose is roughly on the
      // steering target, otherwise they build speed in the wrong direction and chase it in circles.
      const dreadAligned = (target) => (!isYamato && !isGalactica) || Math.cos(normalizeAngle(target - body.angle)) > 0.7;

      const dx = enemyShip.body.pos.x - body.pos.x;
      const dy = enemyShip.body.pos.y - body.pos.y;
      const dz = (enemyShip.body.pos.z ?? 0) - (body.pos.z ?? 0);
      const distXY = Math.hypot(dx, dy);
      const distEnemy = Math.hypot(dx, dy, dz);
      const angleToEnemy = Math.atan2(dy, dx);
      desiredPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, Math.atan2(dz, Math.max(1, distXY))));

      const uLosX = dx / Math.max(1, distEnemy);
      const uLosY = dy / Math.max(1, distEnemy);
      const uLosZ = dz / Math.max(1, distEnemy);

      const vRelX = body.vel.x - (enemyShip.body.vel?.x || 0);
      const vRelY = body.vel.y - (enemyShip.body.vel?.y || 0);
      const vRelZ = (body.vel.z || 0) - (enemyShip.body.vel?.z || 0);

      const vClosing = vRelX * uLosX + vRelY * uLosY + vRelZ * uLosZ;
      const vTanX = vRelX - vClosing * uLosX;
      const vTanY = vRelY - vClosing * uLosY;
      const vTanZ = vRelZ - vClosing * uLosZ;
      const vTan = Math.hypot(vTanX, vTanY, vTanZ);

      // Tactical distancing: committed stance from enemy weapon status (hysteresis, urgent overrides)
      applyTacticalDistancing(tactical, helmState, ship, enemyShip, urgent);
      const minRange = tactical.minRange;
      const maxRange = tactical.maxRange;
      const MAX_AI_CRUISE_SPEED = 110 * SHIP_PACING_SCALE;

      const foreHp = tactical.foreHp;
      const aftHp = tactical.aftHp;
      const portHp = tactical.portHp;
      const stbdHp = tactical.stbdHp;
      const railgunPower = hasRailgun ? (ship.powerMap?.weapons_railgun ?? 0.8) : 0;
      const railgunHp = hasRailgun ? (ship.weapons?.railgunHardware?.health ?? 100) : 0;
      const railgunOperational = Boolean(hasFixedMainGun) && railgunHp > 15 && !ship.weapons?.railgunJammed && (railgunPower > 0 || (ship.weapons?.chargeProgress ?? 0) >= 1.0);
      const foreShieldCritical = !hasShields
        ? false
        : (doctrine.allowTacticalStrafe
          ? ((!railgunOperational || tactical.stance === 'evasive_regen' || foreHp < 25) &&
             (tactical.foreRatio < doctrine.foreCriticalRatio && Math.max(tactical.portRatio, tactical.stbdRatio) > doctrine.lateralHealthyRatio))
          : ((tactical.foreRatio < doctrine.foreCriticalRatio && Math.max(tactical.portRatio, tactical.stbdRatio) > doctrine.lateralHealthyRatio) ||
             (foreHp < 35 && (portHp > 60 || stbdHp > 60))));

      const dreadWmgActive = isYamato && railgunOperational && distEnemy <= AI_DREAD_MAIN_GUN_RANGE && distEnemy >= AI_DREAD_RUN_MIN_RANGE && (ship.weapons?.railgunCooldown ?? 0) <= 6.5 && tactical.stance !== 'evasive_regen';
      const broadsideOnly = Boolean(doctrine.broadsideOnly) || (isYamato && (!dreadWmgActive || foreShieldCritical));
      const preferBow = doctrine.preferBowFacing && hasFixedMainGun && tactical.stance !== 'evasive_regen';

      // Presented broadside, committed with hysteresis (replaces per-tick flipping)
      const presentSide = choosePresentedSide(helmState, ship, foreShieldCritical, urgent, broadsideOnly, preferBow);
      const presentAngle = presentationAngle(presentSide, angleToEnemy, body.rollState);

      // Range mode with hysteresis (pursue / hold / kite)
      const rangeMode = resolveRangeMode(helmState, distEnemy, minRange, maxRange);

      // Torpedo cover: an asteroid between us and an incoming torpedo overrides range steering
      const cover = findTorpedoCover(ship, roomState, enemyShip);

      // Stance-specific and range-maintenance steering
      if (cover) {
        // Docking-style approach: nose on the cover point, speed along the line limited so that
        // RCS reverse thrust alone can stop the ship at the point (no 180 degree flip needed).
        const cd = Math.max(1, cover.distToPoint);
        const ux = (cover.point.x - body.pos.x) / cd;
        const uy = (cover.point.y - body.pos.y) / cd;
        const uz = ((cover.point.z ?? 0) - (body.pos.z ?? 0)) / cd;
        const vDes = cd <= AI_HELM_COVER_ARRIVE_M ? 0 : Math.min(AI_HELM_COVER_MAX_SPEED, Math.sqrt(2 * AI_HELM_COVER_BRAKE_ACCEL * (cd - AI_HELM_COVER_ARRIVE_M)));
        // Velocity error toward the desired approach velocity, in world and body frames
        const dvX = ux * vDes - body.vel.x;
        const dvY = uy * vDes - body.vel.y;
        const dvZ = uz * vDes - (body.vel.z || 0);
        const dvMag = Math.hypot(dvX, dvY, dvZ);
        const cosH = Math.cos(body.angle);
        const sinH = Math.sin(body.angle);
        const bodyFwd = dvX * cosH + dvY * sinH;
        const bodyStbd = dvY * cosH - dvX * sinH; // body +Y (starboard) = (-sinH, cosH); +strafe pushes that way
        if (dvMag > AI_HELM_COVER_FLIP_DV) {
          // Far off the approach velocity (arrived fast or sideways): point along the error and burn
          desiredAngle = Math.atan2(dvY, dvX);
          desiredPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, Math.atan2(dvZ, Math.max(1, Math.hypot(dvX, dvY)))));
        } else {
          desiredAngle = cover.angle;
          desiredPitch = cover.pitch;
        }
        const aimDiff = normalizeAngle(desiredAngle - body.angle);
        const alignCos = Math.cos(aimDiff) * Math.cos(desiredPitch - (body.pitch || 0));
        forward = alignCos > 0.85 && bodyFwd > 2 ? Math.min(AI_HELM_COVER_MAX_THROTTLE, bodyFwd / 60) : 0.0;
        rcsForward = bodyFwd < -2 ? Math.max(-1, bodyFwd / 12) : 0.0;
        strafe = Math.abs(bodyStbd) > 3 ? Math.sign(bodyStbd) * Math.min(0.8, Math.abs(bodyStbd) / 15) : 0.0;
      } else if (rangeMode === 'pursue' && !foreShieldCritical) {
        // Pursuit / Closing
        const vRadDes = Math.min(MAX_AI_CRUISE_SPEED, 55 * SHIP_PACING_SCALE + (distEnemy - maxRange) * 0.06);

        let pursuitDirX = uLosX;
        let pursuitDirY = uLosY;
        let pursuitDirZ = uLosZ;

        if (tactical.stance === 'flank_weak_quad' && doctrine.allowTacticalStrafe && tactical.weakQuadPos) {
          const fdx = tactical.weakQuadPos.x - body.pos.x;
          const fdy = tactical.weakQuadPos.y - body.pos.y;
          const fdz = (tactical.weakQuadPos.z ?? 0) - (body.pos.z ?? 0);
          const fDist = Math.hypot(fdx, fdy, fdz);
          if (fDist > 1) {
            pursuitDirX = fdx / fDist;
            pursuitDirY = fdy / fDist;
            pursuitDirZ = fdz / fDist;
          }
        }

        const baseAngle = Math.atan2(pursuitDirY, pursuitDirX);
        const basePitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, Math.atan2(pursuitDirZ, Math.max(1, Math.hypot(pursuitDirX, pursuitDirY)))));
        const ownClosing = body.vel.x * uLosX + body.vel.y * uLosY + (body.vel.z || 0) * uLosZ;

        const vAlong = body.vel.x * pursuitDirX + body.vel.y * pursuitDirY + (body.vel.z || 0) * pursuitDirZ;
        const vPerpX = body.vel.x - vAlong * pursuitDirX;
        const vPerpY = body.vel.y - vAlong * pursuitDirY;
        const vPerpZ = (body.vel.z || 0) - vAlong * pursuitDirZ;
        const vPerpMag = Math.hypot(vPerpX, vPerpY, vPerpZ);

        if (vPerpMag > doctrine.driftBiasVtanStart) {
          const corrX = vRadDes * pursuitDirX - vPerpX;
          const corrY = vRadDes * pursuitDirY - vPerpY;
          const corrZ = vRadDes * pursuitDirZ - vPerpZ;
          const corrAngle = Math.atan2(corrY, corrX);
          const corrPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, Math.atan2(corrZ, Math.max(1, Math.hypot(corrX, corrY)))));
          const frac = Math.max(0, Math.min(1, (vPerpMag - doctrine.driftBiasVtanStart) / doctrine.driftBiasVtanSpan));
          const maxBias = doctrine.maxPursuitLeadBiasRad * frac;
          const angleOffset = Math.max(-maxBias, Math.min(maxBias, normalizeAngle(corrAngle - baseAngle)));
          const pitchOffset = Math.max(-maxBias, Math.min(maxBias, corrPitch - basePitch));
          desiredAngle = normalizeAngle(baseAngle + angleOffset);
          desiredPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, basePitch + pitchOffset));
        } else {
          desiredAngle = baseAngle;
          desiredPitch = basePitch;
        }

        const desVx = vRadDes * pursuitDirX;
        const desVy = vRadDes * pursuitDirY;
        const desVz = vRadDes * pursuitDirZ;

        const dvX = desVx - body.vel.x;
        const dvY = desVy - body.vel.y;
        const dvZ = desVz - (body.vel.z || 0);

        if (currentSpeed <= 0.5) {
          forward = dreadAligned(desiredAngle) ? 0.85 : 0.0;
        } else {
          const aimDiff = normalizeAngle(desiredAngle - body.angle);
          const pDiff = desiredPitch - (body.pitch || 0);
          const alignCos = Math.cos(aimDiff) * Math.cos(pDiff);

          if (ownClosing > vRadDes + 15 * SHIP_PACING_SCALE) {
            forward = 0.0;
            rcsForward = Math.max(-0.8, Math.min(0, (vRadDes - ownClosing) / 30));
          } else if (alignCos <= 0.5) {
            forward = 0.0;
          } else if (ownClosing < MAX_AI_CRUISE_SPEED || vPerpMag > 20) {
            forward = dreadAligned(desiredAngle) ? Math.min(0.95, Math.max(0.40, 0.85 * alignCos)) : 0.0;
          } else {
            forward = 0.0;
          }

          // Damping sideways drift with strafe & rcsForward
          const heading = body.angle;
          const cosH = Math.cos(heading);
          const sinH = Math.sin(heading);
          const bodyFwd = dvX * cosH + dvY * sinH;
          // Body +Y (starboard) is world (-sinH, cosH); +strafe pushes that way
          const bodyStbd = dvY * cosH - dvX * sinH;

          // Only strafe when heading error is small so rcsTurnAssist is not suppressed during turns
          if (Math.abs(aimDiff) < 0.45 && Math.abs(bodyStbd) > 15) {
            strafe = Math.sign(bodyStbd) * Math.min(doctrine.allowTacticalStrafe ? 0.8 : 0.6, Math.abs(bodyStbd) / 40);
          }
          if (bodyFwd < -20 && rcsForward === 0) {
            rcsForward = -0.8;
          } else if (bodyFwd > 20 && alignCos > 0.5 && rcsForward === 0) {
            rcsForward = 0.5;
          }
        }
      } else if (rangeMode === 'kite') {
        // Too Close / Kiting Back
        desiredAngle = (preferBow && !broadsideOnly && !foreShieldCritical) ? angleToEnemy : presentAngle;
        forward = 0.0;
        const vDesiredClose = -25 * SHIP_PACING_SCALE;
        rcsForward = Math.max(-0.9, Math.min(0.4, (vDesiredClose - vClosing) / 25));

        if (doctrine.allowTacticalStrafe) {
          if (helmState.kiteStrafeSign == null) {
            helmState.kiteStrafeSign = portHp > stbdHp ? -1 : 1;
          } else if (helmState.kiteStrafeSign < 0 && stbdHp - portHp > 20) {
            helmState.kiteStrafeSign = 1;
          } else if (helmState.kiteStrafeSign > 0 && portHp - stbdHp > 20) {
            helmState.kiteStrafeSign = -1;
          }
          strafe = helmState.kiteStrafeSign * doctrine.kiteStrafe;
        } else {
          strafe = 0;
        }
      } else {
        // Within Engagement Bracket [minRange, maxRange] or foreShieldCritical
        desiredAngle = presentAngle;

        if (currentSpeed <= 0.5) {
          forward = dreadAligned(desiredAngle)
            ? (isGalactica ? (distEnemy > 1050 ? 0.35 : 0.0) : (distEnemy > 900 ? 0.85 : 0.35))
            : 0.0;
        } else {
          if (vClosing > 25 * SHIP_PACING_SCALE) {
            rcsForward = -Math.min(0.8, (vClosing - 25 * SHIP_PACING_SCALE) / 30);
          } else if (vClosing < -25 * SHIP_PACING_SCALE) {
            rcsForward = Math.min(0.6, (-25 * SHIP_PACING_SCALE - vClosing) / 30);
          }

          strafe = (doctrine.allowTacticalStrafe && tactical.stance === 'flank_weak_quad') ? doctrine.flankStrafe : 0;
          if (
            doctrine.allowTacticalStrafe &&
            enemyShip.weapons?.charging &&
            (enemyShip.weapons?.chargeProgress ?? 0) > 0.35
          ) {
            strafe = (Math.sin(helmState.t * 2.5) >= 0 ? 1 : -1) * 0.65;
          }

          const aimDiff = normalizeAngle(desiredAngle - body.angle);
          const holdSpeedCap = isGalactica ? 35 * SHIP_PACING_SCALE : 65 * SHIP_PACING_SCALE;
          if (
            Math.abs(aimDiff) < 0.6 &&
            currentSpeed < holdSpeedCap &&
            vClosing < 20 * SHIP_PACING_SCALE &&
            (!isGalactica || distEnemy < 1050)
          ) {
            forward = isGalactica ? 0.25 : 0.35;
          } else {
            forward = 0.0;
          }
        }
      }

      // Strafe pushes along body +Y, which points partly up/down while the deck is rolled toward the
      // enemy. The heavy hull has no use for it, and it sinks the ship out of the enemy's plane.
      if (isYamato && Math.abs(Math.sin(body.rollAngle || 0)) > 0.15) {
        strafe = 0;
      }

      // 2b. Fixed bow main gun (Dreadnought, Frigate & Corvette) needs the nose on the 900 m/s lead;
      // on Dreadnought, when not on a main-gun run, the dorsal deck tilts toward the enemy so turrets bear.
      let dreadRollTarget = 0;
      let losRocksCache = null;
      let runLosCache = null;
      if (hasFixedMainGun) {
        const sectorRocks = roomState?.sector?.asteroids || [];
        const liveFrags = (roomState?.sector?.asteroidFragments || []).filter((f) => f && !f.destroyed);
        losRocksCache = liveFrags.length ? [...sectorRocks, ...liveFrags] : sectorRocks;
        runLosCache = hasLineOfSight(body.pos, enemyShip.body.pos, losRocksCache);
        // Commit to the run while the gun is ready OR charging OR manually requested, so the hull turn overlaps the charge
        const gunWanted = ship.aiMainGunReady
          || (ship.mainGunAlignRequest || 0) > 0
          || (ship.weapons.charging && ship.weapons.chargeProgress > 0.05)
          || (ship.weapons.chargeProgress >= AI_DREAD_MAIN_GUN_READY_CHARGE && ship.weapons.railgunCooldown <= 0);
        let runOk = gunWanted && distEnemy <= AI_DREAD_MAIN_GUN_RANGE && runLosCache;
        const runLead = runOk ? calculateLeadTarget(
          body.pos,
          body.vel,
          enemyShip.body.pos,
          enemyShip.body.vel,
          ship.weapons.railgunMuzzleSpeed || 900
        ) : null;
        if (runOk && distEnemy < doctrine.mainGunMinRange) {
          // Too close to out-turn a crossing target: keep the run only if already nearly lined up,
          // otherwise break off and run again from range.
          const al = ship.weapons.getMainGunAlignment?.(body, runLead.aimAngle, runLead.aimPitch || 0);
          runOk = Boolean(al && al.alignErr <= doctrine.mainGunCloseAlignRad);
        }
        if (runOk) {
          desiredAngle = runLead.aimAngle;
          desiredPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, runLead.aimPitch || 0));
          strafe = 0;
          helmState.mainGunRun = true;
        } else {
          helmState.mainGunRun = false;
          if (isYamato) {
            dreadRollTarget = computeDeckRollTarget({ x: uLosX, y: uLosY, z: uLosZ }, body);
          }
        }
      }

      // 2bb. Battlestar Hyperspace Jump Closing: when kited outside 1800 m laser range, trigger jump to close distance.
      let hyperspaceJumpAlign = false;
      if (isGalactica) ship.aiHyperspaceIntent = null;
      if (isGalactica && !cover) {
        if (ship.hyperspace?.state === 'charging') {
          if (distEnemy <= 1350 && (ship.hyperspace.charge ?? 0) < 0.90) {
            ship.hyperspace.state = 'ready';
            ship.hyperspace.charge = 0;
          } else {
            ship.aiHyperspaceIntent = computeHyperspaceCloseIntent(distEnemy);
            desiredAngle = angleToEnemy;
            desiredPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, Math.atan2(dz, Math.max(1, distXY))));
            hyperspaceJumpAlign = true;
          }
        } else if (shouldJumpToCloseDistance(ship, enemyShip, roomState, emergencyNav)) {
          ship.hyperspace.state = 'charging';
          ship.hyperspace.charge = 0;
          ship.aiHyperspaceIntent = computeHyperspaceCloseIntent(distEnemy);
          desiredAngle = angleToEnemy;
          desiredPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, Math.atan2(dz, Math.max(1, distXY))));
          hyperspaceJumpAlign = true;
        }
      }

      // 2c. Forward torpedo-tube alignment (Corvette/Frigate/Battlestar ±45° cone): bring bow within ±40° when torpedoes are ready.
      // Dreadnought preserves its broadside + deck-roll posture between Wave Motion Gun runs.
      const torpSwingRange = isGalactica ? 2200 : 1800;
      const torpInRange = isGalactica ? (distEnemy < torpSwingRange) : (distEnemy <= torpSwingRange);
      const torpReadyForSwing =
        !cover &&
        !isYamato &&
        !helmState.mainGunRun &&
        !hyperspaceJumpAlign &&
        (ship.weapons?.torpedoConeHalfAngle || 0) > 0 &&
        ship.weapons.magazine > 0 &&
        (ship.weapons.torpedoCooldown ?? 0) <= 0 &&
        (ship.weapons.torpedoHardware?.health ?? 100) > 0 &&
        !ship.weapons.torpedoThermal?.failed &&
        (!isGalactica || (!ship.inNebula && !enemyShip.inNebula)) &&
        torpInRange &&
        (ship.powerMap?.weapons_torpedo || 0) > 0;

      if (torpReadyForSwing) {
        if (runLosCache === null) {
          const sectorRocks = roomState?.sector?.asteroids || [];
          const liveFrags = (roomState?.sector?.asteroidFragments || []).filter((f) => f && !f.destroyed);
          losRocksCache = liveFrags.length ? [...sectorRocks, ...liveFrags] : sectorRocks;
          runLosCache = hasLineOfSight(body.pos, enemyShip.body.pos, losRocksCache);
        }
        if (runLosCache) {
          const absBowErr = Math.abs(normalizeAngle(angleToEnemy - body.angle));
          if (absBowErr > 40 * DEG) {
            if (isGalactica) helmState.torpBowAlign = true;
            desiredAngle = angleToEnemy;
            desiredPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, Math.atan2(dz, Math.max(1, distXY))));
          } else if (isGalactica && helmState.torpBowAlign) {
            desiredAngle = angleToEnemy;
            desiredPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, Math.atan2(dz, Math.max(1, distXY))));
          }
        } else {
          helmState.torpBowAlign = false;
        }
      } else {
        helmState.torpBowAlign = false;
      }

      // 3. Tactical Roll Decision:
      // When the currently facing lateral shield quadrant drops below 25%
      // while the opposite lateral quadrant is > 60%, execute physical roll RCS!
      // Shieldless hulls (Battlestar) and broadsideOnly hulls never trigger the 180 deg shield roll.
      let relHitAngle = normalizeAngle(angleToEnemy - body.angle);

      // Determine facing lateral side: relHitAngle > 0 => Starboard (roll 0) / Port (roll 1)
      let facingLateral = null;
      let oppositeLateral = null;

      if (isYamato) {
        // PD roll hold on the deck-toward-enemy angle; never the 180 deg shield roll
        const rollErr = normalizeAngle(dreadRollTarget - (body.rollAngle || 0));
        const rollRate = body.rollOmega || 0;
        if (Math.abs(rollErr) < 0.02 && Math.abs(rollRate) < 0.02) {
          roll = 0;
          if (Math.abs(rollRate) > 0.005) body.stopRoll(true);
        } else {
          const omegaDes = Math.max(-0.3, Math.min(0.3, 1.2 * rollErr));
          roll = Math.max(-1, Math.min(1, (omegaDes - rollRate) * 3));
        }
      } else if (
        hasShields &&
        !doctrine.broadsideOnly &&
        !helmState.mainGunRun &&
        Math.abs(relHitAngle) > Math.PI / 6 &&
        Math.abs(relHitAngle) < (5 * Math.PI) / 6
      ) {
        if (relHitAngle > 0) {
          facingLateral = body.rollState === 0 ? 'starboard' : 'port';
          oppositeLateral = body.rollState === 0 ? 'port' : 'starboard';
        } else {
          facingLateral = body.rollState === 0 ? 'port' : 'starboard';
          oppositeLateral = body.rollState === 0 ? 'starboard' : 'port';
        }

        const maxFacing = ship.shields?.maxHp?.[facingLateral] || 100;
        const maxOpposite = ship.shields?.maxHp?.[oppositeLateral] || 100;
        const effFacing = getEffectiveShieldHp(ship.shields, facingLateral);
        const effOpposite = getEffectiveShieldHp(ship.shields, oppositeLateral);
        const ratioFacing = effFacing / maxFacing;
        const ratioOpposite = effOpposite / maxOpposite;
        const oppositeOnline = typeof ship.shields?.isQuadrantOnline === 'function'
          ? ship.shields.isQuadrantOnline(oppositeLateral)
          : (typeof ship.shields?.isQuadrantPowered === 'function'
            ? ship.shields.isQuadrantPowered(oppositeLateral)
            : (ship.shields?.power?.[oppositeLateral] ?? 1) >= 0.10);

        if (ratioFacing < 0.25 && ratioOpposite > 0.60 && effOpposite > effFacing && oppositeOnline) {
          roll = 1.0;
        } else if (Math.abs(body.rollOmega) > 0.01) {
          body.stopRoll(true);
        }
      } else if (Math.abs(body.rollOmega) > 0.01) {
        body.stopRoll(true);
      }
    }

    helmState.mode = urgent ? 'urgent' : (emergencyNav ? 'hazard' : (kmHoldStation ? 'rescue' : (canTargetEnemy ? 'tactical' : 'none')));

    // 3b. Smooth the tactical aim: the helm slews toward its target at a bounded rate, so a
    // flipping target cannot snap the heading. Hazard escapes, shield-collapse responses,
    // and main-gun runs snap at once (the turn controller still limits the actual rotation rate).
    const racing = urgent || emergencyNav || helmState.mainGunRun || (isGalactica && ship.hyperspace?.state === 'charging');
    if (racing) {
      helmState.aimYaw = desiredAngle;
      helmState.aimPitch = desiredPitch;
    } else {
      desiredAngle = slewAim(helmState, 'yaw', desiredAngle, doctrine.calmSlewRate, dt);
      desiredPitch = slewAim(helmState, 'pitch', desiredPitch, doctrine.calmSlewRate, dt);
    }

    // 4. Calculate Steering PID / Rate towards desiredAngle & desiredPitch
    let angleDiff = normalizeAngle(desiredAngle - body.angle);
    helmState.angleDiff = angleDiff;
    let pitchDiff = desiredPitch - (body.pitch || 0);

    // Transform world angle errors to ship body frame so AI steers correctly when rolled/inverted
    const rollA = body.rollAngle !== undefined ? body.rollAngle : ((body.rollState || 0) * Math.PI);
    const cosR = Math.cos(rollA);
    const sinR = Math.sin(rollA);
    const cosP = Math.max(0.1736, Math.cos(body.pitch || 0));

    const eWorldYawEffective = angleDiff * cosP;
    const eBodyYaw = eWorldYawEffective * cosR - pitchDiff * sinR;
    const eBodyPitch = eWorldYawEffective * sinR + pitchDiff * cosR;

    // P-D steering modulated by hull doctrine (calm vs racing authority).
    let omegaYaw = body.omega || 0;
    let pitchRate = body.pitchOmega ?? body.pitchRate ?? 0;
    if (isYamato) {
      // Damp in the same (ship body) frame as the errors, so a rolled hull does not couple yaw into pitch
      const worldYawRate = omegaYaw * cosP;
      omegaYaw = worldYawRate * cosR - pitchRate * sinR;
      pitchRate = worldYawRate * sinR + pitchRate * cosR;
    }
    const pGain = racing ? doctrine.racePGain : doctrine.calmPGain;
    const dGain = doctrine.dGain;
    const turnCap = racing ? doctrine.raceTurnCap : doctrine.calmTurnCap;
    const pitchCap = racing ? doctrine.racePitchCap : doctrine.calmPitchCap;
    const settleErr = racing ? doctrine.raceSettleErr : doctrine.calmSettleErr;

    const overspeedAccel = doctrine.overspeedAccel ?? AI_HELM_TURN_ACCEL;

    const rawTurn = eBodyYaw * pGain - omegaYaw * dGain;
    const clampedTurn = Math.max(-turnCap, Math.min(turnCap, softLimitCommand(rawTurn)));
    turn = applyOverspeedGuard(eBodyYaw, omegaYaw, clampedTurn, overspeedAccel);
    if (Math.abs(eBodyYaw) < settleErr && Math.abs(omegaYaw) < 0.03) {
      turn = 0; // Settled: hand over to SAS PID damping
    }

    const rawPitch = eBodyPitch * pGain - pitchRate * dGain;
    const clampedPitch = Math.max(-pitchCap, Math.min(pitchCap, softLimitCommand(rawPitch)));
    pitch = applyOverspeedGuard(eBodyPitch, pitchRate, clampedPitch, overspeedAccel);
    if (Math.abs(eBodyPitch) < settleErr && Math.abs(pitchRate) < 0.03) {
      pitch = 0;
    }

    // Smooth the translation commands (throttle, strafe, RCS) outside emergencies, so a gate
    // that flips at an alignment threshold cannot chatter the main drive or the RCS jets.
    if (!urgent && !emergencyNav) {
      forward = rampCommand(helmState, 'forward', forward, dt, AI_HELM_THROTTLE_RAMP_UP, AI_HELM_THROTTLE_RAMP_DOWN);
      strafe = rampCommand(helmState, 'strafe', strafe, dt, AI_HELM_RCS_RAMP, AI_HELM_RCS_RAMP);
      rcsForward = rampCommand(helmState, 'rcsForward', rcsForward, dt, AI_HELM_RCS_RAMP, AI_HELM_RCS_RAMP);
    } else {
      helmState.cmd = null;
    }

    // Cap Main Drive forward throttle to the thermally safe coolant fraction unless in urgent hull danger
    if (forward > 0) {
      const mainPower = ship.powerMap?.main_drive ?? 1.0;
      const mainCoolant = ship.powerMap?.coolantMap?.main_drive ?? 1.0;
      const hullRatio = (ship.hullHp != null && ship.maxHullHp > 0) ? (ship.hullHp / ship.maxHullHp) : 1.0;
      const mainHeat = body.mainDrive?.heat ?? 0;
      const mainOverheated = Boolean(body.mainDrive?.overheated);
      const urgentDanger = hullRatio < 0.35 && mainHeat < 65 && !mainOverheated;
      const boostedHeadroom = mainPower > 1.0001 && mainCoolant >= 0.65 && mainHeat < 75 && !mainOverheated;
      if (!urgentDanger) {
        if (boostedHeadroom) {
          // Allow up to 0.20 overdrive above coolant safe limit (1.0 throttle at 1.0 coolant; 0.75 at 0.70 coolant)
          const maxBoostedThrottle = Math.max(0, Math.min(1, (mainCoolant + 0.20) / mainPower));
          forward = Math.min(forward, maxBoostedThrottle);
        } else {
          const { safeFraction } = getSafeControlFraction(mainPower, mainCoolant);
          forward = Math.min(forward, safeFraction);
        }
      }
    }

    // Command pilot maneuvers
    body.commandPilot({ forward, strafe, turn, roll, pitch, rcsForward });
    if (ship.helmInput) {
      ship.helmInput.forward = forward;
      ship.helmInput.strafe = strafe;
      ship.helmInput.turn = turn;
      ship.helmInput.roll = roll;
      ship.helmInput.pitch = pitch;
      ship.helmInput.rcsForward = rcsForward;
      ship.helmInput.mainThrottle = forward;
    }

    // Ensure SAS is active to damp residual angular rate when not steering
    if (turn === 0 && pitch === 0 && !body.sasActive) {
      body.toggleSas(true);
    }

    return { forward, strafe, turn, roll, pitch, throttle: forward, rcsForward };
  }
}

export class AIWeapons {
  /**
   * Updates weapons targeting, articulated turrets, pulse lasers, railgun charge,
   * homing torpedoes, and point-defense flak.
   *
   * @param {object} ship - friendly ship entity { id, body, weapons, powerMap, inNebula, ... }
   * @param {object} enemyShip - opponent ship entity
   * @param {object} roomState - { sector, projectiles, events, ... }
   * @param {number} dt - simulation timestep (s)
   */
  static update(ship, enemyShip, roomState, dt) {
    if (ship?.weapons?.mainGun) {
      ship.aiMainGunReady = false;
    }
    if (
      !ship ||
      !ship.weapons ||
      ship.destroyed ||
      (ship.hullHp !== undefined && ship.hullHp <= 0) ||
      Boolean(roomState?.replayActive) ||
      (roomState?.state && roomState.state !== 'playing') ||
      (enemyShip && (enemyShip.destroyed || (enemyShip.hullHp !== undefined && enemyShip.hullHp <= 0))) ||
      ship.weaponsOnline === false ||
      isShipIntangible(ship) ||
      (ship.hyperspace?.state === 'rebooting' && (ship.hyperspace.rebootTimer ?? 0) < getHyperspaceRebootDurations(ship).totalSec)
    ) {
      if (ship?.aiWeaponsState) ship.aiWeaponsState.plan = null;
      if (ship?.weapons?.charging) {
        ship.weapons.stopRailgunCharge();
      }
      if (ship?.weaponsInput) {
        ship.weaponsInput.firingLaser = false;
        ship.weaponsInput.chargingRailgun = false;
      }
      return { fireLaser: false, chargeRailgun: false, fireRailgun: false };
    }

    const weapons = ship.weapons;
    const body = ship.body;
    if (body && !body.id && ship.id) body.id = ship.id;
    const powerMap = ship.powerMap || {};

    // Human-paced decisions: discrete actions only on decision ticks, aim and laser sustain in between
    const aiState = (ship.aiWeaponsState ??= { decisionTimer: 0, plan: null });
    aiState.decisionTimer = (aiState.decisionTimer || 0) - dt;
    const decide = aiState.decisionTimer <= 0;
    if (decide) aiState.decisionTimer = AI_GUNNER_DECISION_INTERVAL_SEC;

    // 1. Point-Defense Flak Trigger (decision ticks only)
    // Detonates flak if online and any enemy torpedo comes within effective flak radius
    const flakStatus = typeof weapons.getFlakStatus === 'function'
      ? weapons.getFlakStatus(powerMap)
      : {
        online: (weapons.flakHardware?.health ?? 100) > 0 && (powerMap.weapons_flak ?? 1) > 0 && !weapons.flakThermal?.failed,
        effectiveRadius: (weapons.burstRadius ?? 300) * ((weapons.flakHardware?.health ?? 100) / 100) * (powerMap.weapons_flak ?? 1),
      };
    const flakTriggerDist = Math.min(flakStatus.effectiveRadius, Math.max(10, flakStatus.effectiveRadius - 10));
    let threatTorp = null;
    let threatDist = Infinity;

    if (decide && flakStatus.online && (flakStatus.ready ?? weapons.flakCooldown <= 0) && roomState?.projectiles && roomState.projectiles.length > 0) {
      for (const p of roomState.projectiles) {
        if (!p.destroyed && p.shooterId !== ship.id && (p.type === 'torpedo' || p.torpedoType)) {
          const dist = Math.hypot(p.pos.x - body.pos.x, p.pos.y - body.pos.y, (p.pos.z ?? 0) - (body.pos.z ?? 0));
          if (dist <= flakTriggerDist && dist < threatDist) {
            if (weapons.dualFlak && flakStatus.sides) {
              const sideReady = ['port', 'starboard'].some((side) => {
                const st = flakStatus.sides[side];
                const tDist = Math.min(st.effectiveRadius, Math.max(10, st.effectiveRadius - 10));
                return st?.ready && dist <= tDist && weapons.isTargetInFlakSideArc(body, p.pos, side);
              });
              if (!sideReady) continue;
            } else if (weapons.pdcs && typeof weapons.getPdcBearingMounts === 'function') {
              if (weapons.getPdcBearingMounts(body, p.pos).length === 0) continue;
            }
            threatTorp = p;
            threatDist = dist;
          }
        }
      }
    }

    if (decide && threatTorp && flakStatus.online) {
      const flakResult = weapons.fireFlak(
        body,
        roomState.projectiles,
        roomState?.sector?.munitionsDerelict || null,
        { powerMap, targetPos: threatTorp.pos, rng: roomState?.rng || Math.random }
      );
      if (flakResult.fired !== false) {
        const dDmg = flakResult.derelictDamage;
        const derelictRef = roomState?.sector?.munitionsDerelict;
        if (dDmg?.hit && derelictRef && (roomState.emitEvent || roomState.events)) {
          const hitEv = {
            type: 'derelict_hit',
            derelictId: derelictRef.id,
            pos: { x: derelictRef.pos.x, y: derelictRef.pos.y, z: derelictRef.pos.z ?? 0 },
            hp: derelictRef.hp,
            maxHp: derelictRef.maxHp,
            sourceId: ship.id,
            weapon: 'flak',
          };
          if (typeof roomState.emitEvent === 'function') roomState.emitEvent(hitEv);
          else roomState.events.push(hitEv);
        }
        if (roomState.events || roomState.emitEvent) {
          const burstEv = {
            type: 'flak_burst',
            shipId: ship.id,
            pos: { x: body.pos.x, y: body.pos.y, z: body.pos.z ?? 0 },
            destroyedProjectiles: flakResult.destroyedProjectiles?.length || 0,
            radius: flakResult.effectiveRadius,
            effectiveness: flakResult.effectiveness,
            targetPos: { x: threatTorp.pos.x, y: threatTorp.pos.y, z: threatTorp.pos.z ?? 0 },
          };
          if (Array.isArray(flakResult.sides) && flakResult.sides.length > 0) {
            burstEv.sides = flakResult.sides;
          }
          if (Array.isArray(flakResult.pdcIds)) {
            burstEv.pdcIds = flakResult.pdcIds;
          }
          if (Array.isArray(flakResult.pdcMuzzles)) {
            burstEv.pdcMuzzles = flakResult.pdcMuzzles;
          }
          if (typeof roomState.emitEvent === 'function') roomState.emitEvent(burstEv);
          else roomState.events.push(burstEv);
        }
      }
    }

    // No target available
    if (
      !enemyShip ||
      !enemyShip.body ||
      enemyShip.destroyed ||
      (enemyShip.hullHp !== undefined && enemyShip.hullHp <= 0) ||
      isShipIntangible(enemyShip) ||
      ship.targetAvailable === false ||
      ship.sensorsOnline === false
    ) {
      aiState.plan = null;
      if (ship.weapons?.charging) {
        ship.weapons.stopRailgunCharge();
      }
      if (ship.weaponsInput) {
        ship.weaponsInput.firingLaser = false;
        ship.weaponsInput.chargingRailgun = false;
      }
      return { fireLaser: false, chargeRailgun: false, fireRailgun: false };
    }

    // No plan yet (target just (re)acquired between looks): wait for the next decision tick
    const sustainPlan = decide ? null : aiState.plan;
    if (!decide && !sustainPlan) {
      if (ship.weaponsInput) {
        ship.weaponsInput.firingLaser = false;
      }
      return { fireLaser: false, chargeRailgun: false, fireRailgun: false };
    }

    // 2. Tactical Situation & Pinpoint Subsystem Targeting
    const tactical = ship.aiTactical || evaluateTacticalSituation(ship, enemyShip, roomState);
    const optimalSub = selectOptimalSubsystemTarget(ship, enemyShip, tactical.stance);
    weapons.targetedSubsystem = optimalSub;
    if (ship.weaponsInput) {
      ship.weaponsInput.targetedSubsystem = optimalSub;
    }

    // 3. Velocity-Inherited Lead Target Calculation in 3D
    const lead = calculateLeadTarget(
      body.pos,
      body.vel,
      enemyShip.body.pos,
      enemyShip.body.vel,
      weapons.laserMuzzleSpeed || LASER_MUZZLE_SPEED
    );
    ship.leadTarget = lead;

    const railgunLead = calculateLeadTarget(
      body.pos,
      body.vel,
      enemyShip.body.pos,
      enemyShip.body.vel,
      weapons.railgunMuzzleSpeed || 900
    );

    // Check line of sight against active asteroids in 3D
    const asteroids = roomState?.sector?.asteroids || [];
    const liveFragments = (roomState?.sector?.asteroidFragments || []).filter((f) => f && !f.destroyed);
    const losBlockers = liveFragments.length > 0 ? [...asteroids, ...liveFragments] : asteroids;
    const hasLOS = hasLineOfSight(body.pos, enemyShip.body.pos, losBlockers);
    let blockingAsteroid = null;

    if (!hasLOS) {
      const dx = enemyShip.body.pos.x - body.pos.x;
      const dy = enemyShip.body.pos.y - body.pos.y;
      const dz = (enemyShip.body.pos.z ?? 0) - (body.pos.z ?? 0);
      const lenSq = dx * dx + dy * dy + dz * dz;
      let minT = 1.0;

      for (const ast of losBlockers) {
        if (ast.destroyed) continue;
        const astPos = ast.pos || { x: ast.x, y: ast.y, z: ast.z || 0 };
        const astZ = astPos.z ?? 0;
        const t = Math.max(0, Math.min(1, ((astPos.x - body.pos.x) * dx + (astPos.y - body.pos.y) * dy + (astZ - (body.pos.z ?? 0)) * dz) / lenSq));
        const projX = body.pos.x + t * dx;
        const projY = body.pos.y + t * dy;
        const projZ = (body.pos.z ?? 0) + t * dz;
        const dist = Math.hypot(astPos.x - projX, astPos.y - projY, astZ - projZ);
        if (dist < (ast.radius || 140) && t < minT) {
          minT = t;
          blockingAsteroid = ast;
        }
      }
    }

    const distEnemy = Math.hypot(
      enemyShip.body.pos.x - body.pos.x,
      enemyShip.body.pos.y - body.pos.y,
      (enemyShip.body.pos.z ?? 0) - (body.pos.z ?? 0)
    );

    const hasLasers = shipHasLasers(ship);
    const hasRailgun = shipHasRailgun(ship);
    const railgunPower = hasRailgun ? (powerMap.weapons_railgun || 0) : 0;
    const laserPower = hasLasers ? getEffectiveLaserPower(ship, 0) : 0;
    const laserRange = hasLasers ? getAiLaserEngageRange(ship) : 0;

    // Check for a derelict shot (enemy inside the munitions blast, friendly ship safely outside)
    const derelictShot = decide
      ? findTacticalDerelictShot(ship, enemyShip, roomState?.sector?.munitionsDerelict || null, losBlockers)
      : null;

    // Check for proximity shatter asteroid opportunity
    const shatterAsteroid = decide ? findTacticalShatterAsteroid(ship, enemyShip, asteroids) : null;

    let targetAimAngle = lead.aimAngle;
    let targetAimPitch = lead.aimPitch || 0;
    let allowLaserRailgun = hasLOS;
    let targetDist = distEnemy;
    let specialAim = false;

    if (derelictShot) {
      specialAim = true;
      const dAimPos = derelictShot.aimPos;
      const distToDerelict = Math.hypot(dAimPos.x - body.pos.x, dAimPos.y - body.pos.y, (dAimPos.z ?? 0) - (body.pos.z ?? 0));
      targetAimAngle = Math.atan2(dAimPos.y - body.pos.y, dAimPos.x - body.pos.x);
      targetAimPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, Math.atan2((dAimPos.z ?? 0) - (body.pos.z ?? 0), Math.max(1, Math.hypot(dAimPos.x - body.pos.x, dAimPos.y - body.pos.y)))));
      allowLaserRailgun = true;
      targetDist = distToDerelict;
      ship.aiDerelictTargetId = derelictShot.target.id ?? null;
    } else if (
      shatterAsteroid &&
      ((hasRailgun && (railgunPower > 0 || weapons.chargeProgress >= 1.0)) ||
       (hasLasers && laserPower > 0 && Math.hypot(
          (shatterAsteroid.pos?.x ?? shatterAsteroid.x) - body.pos.x,
          (shatterAsteroid.pos?.y ?? shatterAsteroid.y) - body.pos.y,
          ((shatterAsteroid.pos?.z ?? shatterAsteroid.z) ?? 0) - (body.pos.z ?? 0)
        ) <= laserRange && (shatterAsteroid.hp ?? 100) <= 100))
    ) {
      specialAim = true;
      const astPos = shatterAsteroid.pos || { x: shatterAsteroid.x, y: shatterAsteroid.y, z: shatterAsteroid.z || 0 };
      const distToAst = Math.hypot(astPos.x - body.pos.x, astPos.y - body.pos.y, (astPos.z ?? 0) - (body.pos.z ?? 0));
      targetAimAngle = Math.atan2(astPos.y - body.pos.y, astPos.x - body.pos.x);
      targetAimPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, Math.atan2((astPos.z ?? 0) - (body.pos.z ?? 0), Math.max(1, Math.hypot(astPos.x - body.pos.x, astPos.y - body.pos.y)))));
      allowLaserRailgun = true;
      targetDist = distToAst;
      ship.aiShatterTargetId = shatterAsteroid.id;
    } else if (!hasLOS && blockingAsteroid) {
      const astPos = blockingAsteroid.pos || { x: blockingAsteroid.x, y: blockingAsteroid.y, z: blockingAsteroid.z || 0 };
      const distAst = Math.hypot(astPos.x - body.pos.x, astPos.y - body.pos.y, (astPos.z ?? 0) - (body.pos.z ?? 0));
      if (distAst <= 900 || (hasRailgun && distAst <= 1800 && railgunPower > 0)) {
        specialAim = true;
        targetAimAngle = Math.atan2(astPos.y - body.pos.y, astPos.x - body.pos.x);
        targetAimPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, Math.atan2((astPos.z ?? 0) - (body.pos.z ?? 0), Math.max(1, Math.hypot(astPos.x - body.pos.x, astPos.y - body.pos.y)))));
        allowLaserRailgun = true;
        targetDist = distAst;
      }
    } else if (hasLOS) {
      if (hasRailgun && (!hasLasers || distEnemy > laserRange || (weapons.chargeProgress >= 1.0 && weapons.railgunCooldown <= 0))) {
        targetAimAngle = railgunLead.aimAngle;
        targetAimPitch = railgunLead.aimPitch || 0;
      } else {
        targetAimAngle = lead.aimAngle;
        targetAimPitch = lead.aimPitch || 0;
      }
      targetDist = distEnemy;
    }

    const derelictWeapon = decide
      ? (derelictShot ? (derelictShot.weapon ?? 'none') : null)
      : sustainPlan.derelictWeapon;

    if (decide) {
      aiState.plan = {
        special: specialAim,
        aimAngle: targetAimAngle,
        aimPitch: targetAimPitch,
        targetDist,
        allowLaserRailgun,
        laser: Boolean(hasLasers && allowLaserRailgun && targetDist <= laserRange && laserPower > 0 && (!derelictWeapon || derelictWeapon === 'laser')),
        derelictWeapon,
      };
    } else {
      // Sustain: keep tracking. Special targets are near-static, so reuse the stored aim; the enemy lead is recomputed.
      allowLaserRailgun = sustainPlan.allowLaserRailgun;
      specialAim = sustainPlan.special;
      if (specialAim) {
        targetAimAngle = sustainPlan.aimAngle;
        targetAimPitch = sustainPlan.aimPitch;
        targetDist = sustainPlan.targetDist;
      } else {
        const useRailLead = hasRailgun && (!hasLasers || distEnemy > laserRange || (weapons.chargeProgress >= 1.0 && weapons.railgunCooldown <= 0));
        targetAimAngle = useRailLead ? railgunLead.aimAngle : lead.aimAngle;
        targetAimPitch = (useRailLead ? railgunLead.aimPitch : lead.aimPitch) || 0;
        targetDist = distEnemy;
      }
    }

    ship.turretAngle = targetAimAngle;
    ship.turretPitch = targetAimPitch;
    if (ship.weaponsInput) {
      ship.weaponsInput.aimAngle = targetAimAngle;
      ship.weaponsInput.aimPitch = targetAimPitch;
    }
    if (ship.weaponsState) {
      ship.weaponsState.aimAngle = targetAimAngle;
      ship.weaponsState.aimPitch = targetAimPitch;
    }
    const isMainGunShip = Boolean(hasRailgun && weapons.mainGun);
    if (weapons.turrets && specialAim) {
      // Turrets auto-track the lead target unless the aim is fresh: pin them on the special target
      ship._aimAge = 0;
    }
    // Fixed main gun: aim at the railgun lead (or the special target), release only inside the cone
    const mainAimAngle = specialAim ? targetAimAngle : railgunLead.aimAngle;
    const mainAimPitch = specialAim ? targetAimPitch : (railgunLead.aimPitch || 0);
    if (isMainGunShip) {
      ship.aiMainGunReady = weapons.chargeProgress >= AI_DREAD_MAIN_GUN_READY_CHARGE && weapons.railgunCooldown <= 0;
    }

    // 4. Twin Pulse Lasers (Medium Range Combat)
    const derelictWeaponOk = (weapon) => !derelictWeapon || derelictWeapon === weapon;
    if (!hasLasers) {
      if (ship.weaponsInput) {
        ship.weaponsInput.firingLaser = false;
      }
    } else {
      const laserCoolant = getEffectiveLaserCoolant(ship);
      const hasCoolTurret = Array.isArray(weapons.turrets) && weapons.turrets.length > 0
        ? weapons.turrets.some(t => !t.disabled && !t.thermal?.failed && (t.hardware?.health ?? 100) > 0 && !t.overheated && (t.heat ?? 0) < 90)
        : (!weapons.overheated && weapons.heat < 90);
      const laserHeatOk = hasCoolTurret || targetDist <= 700 || (weapons.overheated && laserCoolant <= 0);

      const ffOn = roomState?.friendlyFire !== false;
      const alliedShips = ffOn && typeof roomState?.getAlliedShips === 'function' ? roomState.getAlliedShips(ship) : [];
      const laserClearOfAllies = alliedShips.length === 0 || isLineOfFireClearOfAllies(
        ship,
        body.pos,
        {
          x: Math.cos(targetAimPitch) * Math.cos(targetAimAngle),
          y: Math.cos(targetAimPitch) * Math.sin(targetAimAngle),
          z: Math.sin(targetAimPitch),
        },
        targetDist,
        alliedShips
      );

      const laserEngaged = decide || sustainPlan.laser;
      const laserReady = weapons.turrets
        ? (typeof weapons.hasReadyLaserTurret === 'function' ? weapons.hasReadyLaserTurret(powerMap) : weapons.cooldown <= 0)
        : (weapons.cooldown <= 0);

      if (laserEngaged && allowLaserRailgun && laserClearOfAllies && targetDist <= laserRange && laserPower > 0 && laserHeatOk && laserReady && derelictWeaponOk('laser')) {
        if (weapons.turrets) {
          // Turret volley: one laser_fired per volley carrying the turret list
          if (typeof roomState.fireLaserAndEmit === 'function' && ship.weaponsInput) {
            roomState.fireLaserAndEmit(ship, powerMap);
          } else {
            const volley = weapons.fireLaserVolley(body, targetAimAngle, powerMap, targetAimPitch);
            if (volley.projectiles.length) {
              for (const p of volley.projectiles) {
                if (roomState.projectiles && !roomState.projectiles.includes(p)) roomState.projectiles.push(p);
              }
              const ev = {
                type: 'laser_fired',
                shipId: ship.id,
                pos: { x: body.pos.x, y: body.pos.y, z: body.pos.z ?? 0 },
                aimPitch: targetAimPitch,
                turrets: volley.projectiles.map((p) => ({
                  id: p.turretId,
                  pos: { x: p.pos.x, y: p.pos.y, z: p.pos.z || 0 },
                  aimAngle: p.aimAngle,
                  aimPitch: p.aimPitch || 0,
                })),
              };
              if (typeof roomState.emitEvent === 'function') roomState.emitEvent(ev);
              else if (roomState.events) roomState.events.push(ev);
            }
          }
        }
        const proj = weapons.turrets ? null : weapons.fireLaser(body, targetAimAngle, laserPower, targetAimPitch);
        if (proj) {
          if (roomState.projectiles && !roomState.projectiles.includes(proj)) {
            roomState.projectiles.push(proj);
          }
          if (roomState.events) {
            roomState.events.push({
              type: 'laser_fired',
              shipId: ship.id,
              pos: { x: body.pos.x, y: body.pos.y, z: body.pos.z ?? 0 },
              aimAngle: targetAimAngle,
              aimPitch: targetAimPitch,
            });
          }
        }
      }
    }

    // 5. Heavy Railgun (Long-Range Kinetic Piercing; never charged/fired on railgunless hulls like Battlestar)
    if (!hasRailgun) {
      if (weapons.charging) {
        weapons.stopRailgunCharge?.();
      }
      if (ship.weaponsInput) {
        ship.weaponsInput.chargingRailgun = false;
      }
      ship.aiMainGunReady = false;
    } else {
      const ffOnRg = roomState?.friendlyFire !== false;
      const alliedShipsRg = ffOnRg && typeof roomState?.getAlliedShips === 'function' ? roomState.getAlliedShips(ship) : [];
      const railgunClearOfAllies = alliedShipsRg.length === 0 || isLineOfFireClearOfAllies(
        ship,
        body.pos,
        {
          x: Math.cos(targetAimPitch) * Math.cos(targetAimAngle),
          y: Math.cos(targetAimPitch) * Math.sin(targetAimAngle),
          z: Math.sin(targetAimPitch),
        },
        targetDist,
        alliedShipsRg
      );
      const canFireRailgun = allowLaserRailgun && railgunClearOfAllies && targetDist <= 2200 && derelictWeaponOk('railgun');

      if (decide && canFireRailgun && railgunPower > 0 && weapons.chargeProgress < 1.0) {
        if (!weapons.charging && weapons.railgunCooldown <= 0) {
          weapons.startRailgunCharge();
        }
      }

      if ((decide || isMainGunShip) && weapons.chargeProgress >= 1.0 && !weapons.railgunJammed && canFireRailgun) {
        let angleDiff = normalizeAngle(weapons.railgunAngle - targetAimAngle);
        let pitchDiff = (weapons.railgunPitch || 0) - targetAimPitch;

        if (isMainGunShip) {
          // Fixed gun: the ship must face the target. Release only when the aim lies inside the cone.
          const align = weapons.getMainGunAlignment(body, mainAimAngle, mainAimPitch);
          if (align && align.inCone) {
            const slug = weapons.releaseRailgun(body, mainAimAngle, railgunPower, mainAimPitch);
            if (slug) {
              if (roomState.projectiles && !roomState.projectiles.includes(slug)) {
                roomState.projectiles.push(slug);
              }
              const firedEv = {
                type: 'railgun_fired',
                shipId: ship.id,
                pos: { x: body.pos.x, y: body.pos.y, z: body.pos.z ?? 0 },
                ...(slug.muzzlePos ? { muzzlePos: { ...slug.muzzlePos } } : {}),
                aimAngle: slug.aimAngle,
                aimPitch: slug.aimPitch ?? 0,
                railgunAngle: slug.aimAngle,
                railgunPitch: slug.aimPitch || 0,
              };
              if (slug.mainGun) firedEv.mainGun = true;
              if (typeof roomState.emitEvent === 'function') roomState.emitEvent(firedEv);
              else if (roomState.events) roomState.events.push(firedEv);
              ship.aiMainGunReady = false;
            }
          }
        } else if (Math.abs(angleDiff) <= 0.15 && Math.abs(pitchDiff) <= 0.15) {
          const slug = weapons.releaseRailgun(body, weapons.railgunAngle, railgunPower, weapons.railgunPitch || 0);
          if (slug) {
            if (roomState.projectiles && !roomState.projectiles.includes(slug)) {
              roomState.projectiles.push(slug);
            }
            if (roomState.events || roomState.emitEvent) {
              const firedEv = {
                type: 'railgun_fired',
                shipId: ship.id,
                pos: { x: body.pos.x, y: body.pos.y, z: body.pos.z ?? 0 },
                ...(slug.muzzlePos ? { muzzlePos: { ...slug.muzzlePos } } : {}),
                aimAngle: slug.aimAngle,
                aimPitch: slug.aimPitch ?? 0,
              };
              if (typeof roomState.emitEvent === 'function') roomState.emitEvent(firedEv);
              else roomState.events.push(firedEv);
            }
          }
        }
      } else if (weapons.charging && weapons.chargeProgress < 1.0 && (railgunPower <= 0 || !canFireRailgun)) {
        weapons.stopRailgunCharge();
      }
    }

    // 6. Homing Torpedoes
    const torpedoPower = powerMap.weapons_torpedo || 0;
    const neitherInNebula = !ship.inNebula && !enemyShip.inNebula;
    const torpMuzzlePos = typeof weapons.getActiveTorpedoMuzzleWorld === 'function'
      ? weapons.getActiveTorpedoMuzzleWorld(body)
      : body.pos;
    const torpLead = calculateLeadTarget(
      torpMuzzlePos,
      body.vel,
      enemyShip.body.pos,
      enemyShip.body.vel,
      weapons.torpedoMuzzleSpeed || TORPEDO_MUZZLE_SPEED
    );
    let torpAimAngle = Number.isFinite(torpLead?.aimAngle) ? torpLead.aimAngle : lead.aimAngle;
    let torpAimPitch = Number.isFinite(torpLead?.aimPitch) ? torpLead.aimPitch : (lead.aimPitch || 0);
    let torpConeOk = hasTorpedoArc(ship, torpAimAngle, torpAimPitch);
    if (!torpConeOk && isHull(ship.hullClass, 'nx01')) { // ship-specific: NX-01 direct-bearing torpedo launch
      // The NX-01's torpedoes are its main weapon and they home in 3D, so when the (very large) lead
      // against a fast, slowly-tracked enemy falls outside the +/-45 degree tube cone, launch along the
      // direct bearing instead of holding fire.
      const bdx = enemyShip.body.pos.x - torpMuzzlePos.x;
      const bdy = enemyShip.body.pos.y - torpMuzzlePos.y;
      const bdz = (enemyShip.body.pos.z ?? 0) - (torpMuzzlePos.z ?? 0);
      const directAngle = Math.atan2(bdy, bdx);
      const directPitch = Math.atan2(bdz, Math.max(1, Math.hypot(bdx, bdy)));
      if (hasTorpedoArc(ship, directAngle, directPitch)) {
        torpAimAngle = directAngle;
        torpAimPitch = directPitch;
        torpConeOk = true;
      }
    }
    const torpLaunchRange = isHull(ship.hullClass, 'galactica') ? 2200 : 1500; // ship-specific: Galactica torpedo range

    if (
      decide &&
      derelictShot?.weapon === 'torpedo' &&
      !ship.inNebula &&
      torpedoPower > 0 &&
      weapons.magazine > 0 &&
      weapons.torpedoCooldown <= 0
    ) {
      const dAngle = targetAimAngle;
      const dPitch = targetAimPitch;
      if (hasTorpedoArc(ship, dAngle, dPitch)) {
        const torp = weapons.launchTorpedo(body, dAngle, derelictShot.target.id, torpedoPower, dPitch, 'derelict');
        if (torp) {
          if (roomState.projectiles && !roomState.projectiles.includes(torp)) {
            roomState.projectiles.push(torp);
          }
          if (roomState.events || roomState.emitEvent) {
            const launchEv = {
              type: 'torpedo_launched',
              shipId: ship.id,
              pos: { x: body.pos.x, y: body.pos.y, z: body.pos.z ?? 0 },
              ...(torp.tubePos ? { tubePos: { ...torp.tubePos } } : {}),
              targetId: derelictShot.target.id,
              aimPitch: dPitch,
            };
            if (typeof roomState.emitEvent === 'function') roomState.emitEvent(launchEv);
            else roomState.events.push(launchEv);
          }
        }
      }
    } else if (
      decide &&
      !derelictShot &&
      hasLOS &&
      distEnemy <= torpLaunchRange &&
      neitherInNebula &&
      torpConeOk &&
      torpedoPower > 0 &&
      weapons.magazine > 0 &&
      weapons.torpedoCooldown <= 0 &&
      isLineOfFireClearOfAllies(
        ship,
        body.pos,
        {
          x: Math.cos(torpAimPitch) * Math.cos(torpAimAngle),
          y: Math.cos(torpAimPitch) * Math.sin(torpAimAngle),
          z: Math.sin(torpAimPitch),
        },
        distEnemy,
        typeof roomState?.getAlliedShips === 'function' ? roomState.getAlliedShips(ship) : []
      )
    ) {
      const torp = weapons.launchTorpedo(body, torpAimAngle, enemyShip.id, torpedoPower, torpAimPitch);
      if (torp) {
        if (roomState.projectiles && !roomState.projectiles.includes(torp)) {
          roomState.projectiles.push(torp);
        }
        if (roomState.events || roomState.emitEvent) {
          const launchEv = {
            type: 'torpedo_launched',
            shipId: ship.id,
            pos: { x: body.pos.x, y: body.pos.y, z: body.pos.z ?? 0 },
            ...(torp.tubePos ? { tubePos: { ...torp.tubePos } } : {}),
            targetId: enemyShip.id,
            aimPitch: torpAimPitch,
          };
          if (typeof roomState.emitEvent === 'function') roomState.emitEvent(launchEv);
          else roomState.events.push(launchEv);
        }
      }
    }
  }
}

/**
 * Looks up the thermal state object for a grid system key.
 *
 * @param {object} ship
 * @param {string} key
 * @returns {{ heat?: number, overheated?: boolean, failed?: boolean }|null}
 */
export function getThermalStateForSystem(ship, key) {
  if (!ship || !key) return null;
  if (key === 'rcs_thrusters') return ship.body?.rcsThermal || null;
  if (key === 'main_drive' || key === 'mainDrive') return ship.body?.mainDrive || null;
  if (key === 'hyperspace') return ship.hyperspace || null;
  if (PER_TURRET_LASER_SYSTEM_KEYS.includes(key) && Array.isArray(ship.weapons?.turrets)) {
    const matching = ship.weapons.turrets.filter(tr => tr.systemKey === key);
    if (matching.length === 0) return null;
    if (matching.length === 1) {
      const turret = matching[0];
      return turret?.thermal || (turret ? { heat: turret.heat, overheated: turret.overheated } : null);
    }
    const maxHeat = Math.max(...matching.map(tr => tr.thermal?.heat ?? tr.heat ?? 0));
    const anyOverheated = matching.some(tr => Boolean(tr.thermal?.overheated ?? tr.overheated));
    const allFailed = matching.every(tr => Boolean(tr.thermal?.failed));
    return { heat: maxHeat, overheated: anyOverheated, failed: allFailed };
  }
  if (key === 'weapons_laser') {
    return ship.weapons?.laserThermal || (ship.weapons ? { heat: ship.weapons.heat, overheated: ship.weapons.overheated } : null);
  }
  if (key === 'weapons_railgun') {
    return ship.weapons?.railgunThermal || (ship.weapons ? { heat: ship.weapons.railgunHeat, overheated: ship.weapons.railgunOverheated } : null);
  }
  if (key === 'weapons_torpedo') {
    return ship.weapons?.torpedoThermal || (ship.weapons ? { heat: ship.weapons.torpedoHeat, overheated: ship.weapons.torpedoOverheated } : null);
  }
  if ((key === 'weapons_flak_port' || key === 'weapons_flak_starboard') && ship.weapons?.flakSides) {
    const side = key === 'weapons_flak_port' ? 'port' : 'starboard';
    const sObj = ship.weapons.flakSides[side];
    return sObj?.thermal || (sObj ? { heat: sObj.heat, overheated: sObj.overheated } : null);
  }
  if (key === 'weapons_flak') {
    return ship.weapons?.flakThermal || (ship.weapons ? { heat: ship.weapons.flakHeat, overheated: ship.weapons.flakOverheated } : null);
  }
  if (key.startsWith('shields_')) {
    const q = key.slice(8);
    return ship.shields?.thermal?.[q] || (ship.shields ? { heat: ship.shields.heat?.[q], overheated: ship.shields.overheated?.[q] } : null);
  }
  return null;
}

/**
 * Checks whether a system's physical hardware is functional (> 0 HP, not jammed).
 *
 * @param {object} ship
 * @param {string} key
 * @returns {boolean}
 */
export function isSystemHardwareHealthy(ship, key) {
  if (!ship || !key) return false;
  if (key === 'main_drive' || key === 'mainDrive') {
    return (ship.body?.mainDrive?.health ?? 100) > 0;
  }
  if (key === 'rcs_thrusters') {
    const thrusters = ship.body?.thrusters;
    if (!thrusters) return true;
    const banks = Object.values(thrusters);
    return banks.length === 0 || banks.some(b => (b?.health ?? 100) > 0);
  }
  if (key === 'hyperspace') {
    if (!shipHasHyperspace(ship)) return false;
    return ship.hyperspace ? (ship.hyperspace.health ?? 100) > 0 : true;
  }
  if (key === 'weapons_railgun') {
    if (!shipHasRailgun(ship)) return false;
    return (ship.weapons?.railgunHardware?.health ?? 100) > 0 && !ship.weapons?.railgunJammed;
  }
  if (key === 'weapons_laser') {
    if (Array.isArray(ship.weapons?.turrets)) {
      const matching = ship.weapons.turrets.filter(t => t.systemKey === 'weapons_laser');
      if (matching.length > 0) return matching.some(t => (t.hardware?.health ?? 100) > 0);
    }
    return (ship.weapons?.laserHardware?.health ?? 100) > 0;
  }
  if (PER_TURRET_LASER_SYSTEM_KEYS.includes(key)) {
    const matching = ship.weapons?.turrets?.filter(t => t.systemKey === key) || [];
    if (matching.length > 0) return matching.some(t => (t.hardware?.health ?? 100) > 0);
    return (ship.weapons?.laserHardware?.health ?? 100) > 0;
  }
  if (key === 'weapons_torpedo') {
    return (ship.weapons?.torpedoHardware?.health ?? 100) > 0;
  }
  if (key === 'weapons_flak') {
    return (ship.weapons?.flakHardware?.health ?? 100) > 0;
  }
  if (key === 'weapons_flak_port' || key === 'weapons_flak_starboard') {
    const side = key === 'weapons_flak_port' ? 'port' : 'starboard';
    const sObj = ship.weapons?.flakSides?.[side];
    return sObj ? (sObj.hardware?.health ?? 100) > 0 : (ship.weapons?.flakHardware?.health ?? 100) > 0;
  }
  if (key.startsWith('shields_')) {
    if (!shipHasShields(ship)) return false;
    const quad = key.slice(8);
    return (ship.shields?.emitterHealth?.[quad] ?? 100) > 0;
  }
  return true;
}

/**
 * Selects up to 2 (or 3 when an urgent survival tactic is active) tactical power boosts
 * for AIEngineer based on active combat, thermal hysteresis (55/75), coolant, and hardware state.
 * Returns [] when cruising/idle with no active tactical trigger.
 *
 * @param {object} ship
 * @param {object} enemyShip
 * @param {object} roomState
 * @returns {Array<string>}
 */
export function selectStrategicEngineerBoosts(ship, enemyShip, roomState) {
  if (!ship || !ship.grid || ship.destroyed || (ship.hullHp !== undefined && ship.hullHp <= 0)) {
    return [];
  }

  const grid = ship.grid;
  const body = ship.body;
  const weapons = ship.weapons;
  const gridNodes = grid.subsystemNodes || SUBSYSTEM_NODES;
  const currentBoosts = grid.boostedSystems || new Set();
  const powerMap = ship.powerMap || grid.lastPowerMap || {};
  const powerSides = powerMap.powerSides;
  const coolantMap = powerMap.coolantMap ?? powerMap.coolant;
  const isYamato = isHull(ship.hullClass, 'yamato') || isHull(grid.hullClass, 'yamato'); // ship-specific: Yamato engineering doctrine
  const isGalactica = isHull(ship.hullClass, 'galactica') || isHull(grid.hullClass, 'galactica'); // ship-specific: Galactica engineering doctrine
  const hasShields = shipHasShields(ship);
  const hasRailgun = shipHasRailgun(ship);
  const helmState = ship.aiHelmState || null;
  const tactical = ship.aiTactical || evaluateTacticalSituation(ship, enemyShip, roomState);

  const canBoostSystem = (key, { urgent = false } = {}) => {
    if ((isGalactica || !hasShields) && key.startsWith('shields_')) return false;
    if ((isGalactica || !hasRailgun) && key === 'weapons_railgun') return false;
    if (!gridNodes.includes(key) || grid.disabledSystems?.has(key)) return false;
    if (!isSystemHardwareHealthy(ship, key)) return false;
    if (powerSides && key in powerSides && (powerSides[key] ?? 0) < 1) return false;
    if (coolantMap && key in coolantMap) {
      const minCoolant = urgent ? 0.50 : 0.65;
      if ((coolantMap[key] ?? 0) < minCoolant) return false;
    }
    const t = getThermalStateForSystem(ship, key);
    const heat = t?.heat ?? 0;
    const overheated = Boolean(t?.overheated);
    const failed = Boolean(t?.failed);
    if (failed || overheated) return false;
    if (currentBoosts.has(key)) {
      if (heat >= 75) return false;
    } else if (heat >= 55) {
      return false;
    }
    return true;
  };

  const enemyKnown = Boolean(
    enemyShip &&
    enemyShip.body?.pos &&
    !enemyShip.destroyed &&
    (enemyShip.hullHp === undefined || enemyShip.hullHp > 0) &&
    !isShipIntangible(enemyShip) &&
    ship.targetAvailable !== false &&
    ship.sensorsOnline !== false
  );

  const distEnemy = (enemyKnown && body?.pos)
    ? Math.hypot(
        enemyShip.body.pos.x - body.pos.x,
        enemyShip.body.pos.y - body.pos.y,
        (enemyShip.body.pos.z ?? 0) - (body.pos.z ?? 0)
      )
    : Infinity;

  let hasLOS = false;
  if (enemyKnown && body?.pos) {
    const asteroids = roomState?.sector?.asteroids || [];
    const liveFragments = (roomState?.sector?.asteroidFragments || []).filter(f => f && !f.destroyed);
    const losBlockers = liveFragments.length > 0 ? [...asteroids, ...liveFragments] : asteroids;
    hasLOS = hasLineOfSight(body.pos, enemyShip.body.pos, losBlockers);
  }

  const selected = [];
  let maxBoosts = 2;
  const tryAdd = (key, { urgent = false } = {}) => {
    if (urgent) maxBoosts = 3;
    if (selected.includes(key)) return true;
    if (selected.length >= maxBoosts) return false;
    if (!canBoostSystem(key, { urgent })) return false;
    selected.push(key);
    return true;
  };

  // 1. Hyperspace Jump / Reboot (urgent)
  if (shipHasHyperspace(ship) && (ship.hyperspace?.state === 'charging' || ship.hyperspace?.state === 'rebooting')) {
    maxBoosts = 3;
    const hsState = ship.hyperspace.state;
    const intent = ship.aiHyperspaceIntent;
    const committed = hsState === 'charging' && (ship.hyperspace.charge ?? 0) >= AI_HYPERSPACE_BOOST_DECIDE_CHARGE;
    // Past the decide charge the boost state at jump entry fixes the distance: honour the helm's intent.
    if (!(committed && intent && intent.wantBoost !== true)) {
      tryAdd('hyperspace', { urgent: true });
    }
  }

  // 2. Inbound Torpedo Defense (urgent)
  const isTorpedoThreatening = (p, maxRange) => {
    if (!p || p.destroyed || p.shooterId === ship.id || !p.pos) return false;
    if (p.type !== 'torpedo' && !p.torpedoType) return false;
    const rx = p.pos.x - body.pos.x;
    const ry = p.pos.y - body.pos.y;
    const rz = (p.pos.z ?? 0) - (body.pos.z ?? 0);
    const d = Math.hypot(rx, ry, rz);
    if (d > maxRange) return false;
    const vx = (p.vel?.x ?? 0) - (body.vel?.x ?? 0);
    const vy = (p.vel?.y ?? 0) - (body.vel?.y ?? 0);
    const vz = (p.vel?.z ?? 0) - (body.vel?.z ?? 0);
    const closing = d > 0 ? (rx * vx + ry * vy + rz * vz) < 0 : true;
    return closing || d < 500;
  };
  if (body?.pos && Array.isArray(roomState?.projectiles) && roomState.projectiles.length > 0) {
    if (weapons?.dualFlak && typeof weapons.isTargetInFlakSideArc === 'function') {
      const neededSides = [];
      for (const side of ['port', 'starboard']) {
        const key = side === 'port' ? 'weapons_flak_port' : 'weapons_flak_starboard';
        const sideRange = currentBoosts.has(key) ? 950 : 750;
        const threatened = roomState.projectiles.some((p) => (
          isTorpedoThreatening(p, sideRange) && weapons.isTargetInFlakSideArc(body, p.pos, side)
        ));
        if (threatened) neededSides.push(key);
      }
      if (neededSides.length > 0) {
        maxBoosts = 3;
        for (const key of neededSides) {
          tryAdd(key, { urgent: true });
        }
      }
    } else {
      const flakRange = currentBoosts.has('weapons_flak') ? 950 : 750;
      if (roomState.projectiles.some((p) => isTorpedoThreatening(p, flakRange))) {
        maxBoosts = 3;
        tryAdd('weapons_flak', { urgent: true });
      }
    }
  }

  // 3. Hazard / Meltdown Escape (urgent)
  if (helmState?.mode === 'hazard' || helmState?.blastRetreat || ship.inDampeningField) {
    maxBoosts = 3;
    tryAdd('main_drive', { urgent: true });
    if (Math.abs(helmState?.angleDiff ?? 0) > 0.45) {
      tryAdd('rcs_thrusters', { urgent: true });
    }
  }

  // 4. Threatened / Depleted Shield Quadrant (skipped for shieldless hulls)
  const urgentShieldCollapse = hasShields && Boolean(helmState && helmState.t < helmState.urgentUntil);
  let shieldBoostAdded = false;
  if (hasShields && enemyKnown && distEnemy <= 2400 && ship.shields && ship.shields.systemOnline !== false) {
    let facingKey = tactical?.facingShieldSystemKey || 'shields_fore';
    if (body?.pos) {
      const hitAngleOnSelf = Math.atan2(enemyShip.body.pos.y - body.pos.y, enemyShip.body.pos.x - body.pos.x);
      const facingQuad = getQuadrantForAngle(hitAngleOnSelf, body.angle ?? 0, body.rollState ?? 0);
      facingKey = 'shields_' + facingQuad;
    }
    const facingQuad = facingKey.slice(8);
    const maxFacing = ship.shields?.maxHp?.[facingQuad] || 100;
    const facingHp = getEffectiveShieldHp(ship.shields, facingQuad);
    const facingRatio = maxFacing > 0 ? facingHp / maxFacing : 0;
    const facingBoosted = currentBoosts.has(facingKey);
    const enemyChargingRailgun = Boolean(enemyShip.weapons?.charging && (enemyShip.weapons?.chargeProgress ?? 0) > 0.25);

    const needsFacingBoost =
      (facingRatio < (facingBoosted ? 0.95 : 0.80) && (hasLOS || distEnemy <= 1600)) ||
      (enemyChargingRailgun && facingRatio < 0.95) ||
      (urgentShieldCollapse && facingRatio < 0.95);
    if (needsFacingBoost && tryAdd(facingKey)) {
      shieldBoostAdded = true;
    }
  }
  if (hasShields && !shieldBoostAdded && tactical?.stance === 'evasive_regen' && ship.shields?.systemOnline !== false) {
    let lowestKey = null;
    let lowestRatio = Infinity;
    for (const q of ['fore', 'starboard', 'port', 'aft']) {
      const key = 'shields_' + q;
      if (!canBoostSystem(key)) continue;
      const maxQ = ship.shields?.maxHp?.[q] || 100;
      const hpQ = getEffectiveShieldHp(ship.shields, q);
      const ratio = maxQ > 0 ? hpQ / maxQ : 0;
      const threshold = currentBoosts.has(key) ? 0.75 : 0.55;
      if (ratio < threshold && ratio < lowestRatio) {
        lowestRatio = ratio;
        lowestKey = key;
      }
    }
    if (lowestKey) {
      tryAdd(lowestKey);
    }
  }

  // 5. Railgun / Wave Motion Gun Charge (skipped when ship has no railgun)
  if (weapons && hasRailgun) {
    const rgBoosted = currentBoosts.has('weapons_railgun');
    const rgCharge = weapons.chargeProgress ?? 0;
    const rgCd = weapons.railgunCooldown ?? 0;
    const rgMaxRange = rgBoosted ? 2350 : 2200;
    const railgunWindow =
      (Boolean(weapons.charging) && rgCharge < 1.0) ||
      (rgCd <= 0.6 && rgCharge < 1.0 && enemyKnown && hasLOS && distEnemy <= rgMaxRange);
    if (railgunWindow) {
      tryAdd('weapons_railgun');
    }
  }

  // 6. Torpedo Salvo Launch Window
  if (
    weapons &&
    (weapons.magazine ?? 0) > 0 &&
    (weapons.torpedoCooldown ?? 0) <= 0.6 &&
    !ship.inNebula &&
    enemyKnown &&
    !enemyShip.inNebula &&
    hasLOS
  ) {
    const torpBoosted = currentBoosts.has('weapons_torpedo');
    const torpMaxRange = (isGalactica ? 2200 : 1500) + (torpBoosted ? 150 : 0);
    if (distEnemy <= torpMaxRange) {
      let inCone = true;
      if ((weapons.torpedoConeHalfAngle ?? 0) > 0 && body?.pos) {
        const dx = enemyShip.body.pos.x - body.pos.x;
        const dy = enemyShip.body.pos.y - body.pos.y;
        const dz = (enemyShip.body.pos.z ?? 0) - (body.pos.z ?? 0);
        const aimAngle = Math.atan2(dy, dx);
        const aimPitch = Math.atan2(dz, Math.max(1e-6, Math.hypot(dx, dy)));
        let alignErr = 0;
        if (typeof weapons.getTorpedoAlignment === 'function') {
          const align = weapons.getTorpedoAlignment(body, aimAngle, aimPitch);
          alignErr = align ? align.alignErr : 0;
        } else {
          const cp = Math.cos(body.pitch || 0);
          const sp = Math.sin(body.pitch || 0);
          const ca = Math.cos(body.angle || 0);
          const sa = Math.sin(body.angle || 0);
          const dot = Math.max(-1, Math.min(1, (cp * ca * dx + cp * sa * dy + sp * dz) / Math.max(1e-6, distEnemy)));
          alignErr = Math.acos(dot);
        }
        const maxDeg = torpBoosted ? 65 : 55;
        inCone = alignErr <= (maxDeg * Math.PI) / 180;
      }
      if (inCone) {
        tryAdd('weapons_torpedo');
      }
    }
  }

  // 7. Close-Range Laser Brawl
  if (shipHasLasers(ship) && weapons && enemyKnown && hasLOS) {
    const isDreadTurrets =
      Array.isArray(weapons.turrets) &&
      weapons.turrets.some(t => YAMATO_LASER_SYSTEM_KEYS.includes(t.systemKey));
    const isGalacticaTurrets =
      !isDreadTurrets &&
      Array.isArray(weapons.turrets) &&
      weapons.turrets.some(t => GALACTICA_LASER_SYSTEM_KEYS.includes(t.systemKey));
    const isPerTurret = isDreadTurrets || isGalacticaTurrets;
    const hullTurretKeys = isDreadTurrets ? YAMATO_LASER_SYSTEM_KEYS : GALACTICA_LASER_SYSTEM_KEYS;
    const anyLaserBoosted = isPerTurret
      ? hullTurretKeys.some(k => currentBoosts.has(k))
      : currentBoosts.has('weapons_laser');
    const laserEngageRange = getAiLaserEngageRange(ship) + (anyLaserBoosted ? 150 : 0);
    const allLasersOverheated =
      Boolean(weapons.overheated) &&
      (!isPerTurret || !weapons.turrets.some(t => t.overheated) || weapons.turrets.every(t => t.overheated));

    if (!allLasersOverheated && distEnemy <= laserEngageRange) {
      if (isDreadTurrets) {
        const turretRank = {
          weapons_laser_f1: 0,
          weapons_laser_f2: 1,
          weapons_laser_a2: 2,
          weapons_laser_f3: 3,
          weapons_laser_a1: 4,
        };
        const candidates = weapons.turrets
          .filter(t => t.inArc && !t.disabled && !t.overheated && canBoostSystem(t.systemKey))
          .sort((a, b) => {
            const aSides = (powerSides?.[a.systemKey] ?? 1) >= 2 ? 0 : 1;
            const bSides = (powerSides?.[b.systemKey] ?? 1) >= 2 ? 0 : 1;
            if (aSides !== bSides) return aSides - bSides;
            const aMain = (a.mount?.kind === 'main' || a.systemKey === 'weapons_laser_f1' || a.systemKey === 'weapons_laser_f2' || a.systemKey === 'weapons_laser_a2') ? 0 : 1;
            const bMain = (b.mount?.kind === 'main' || b.systemKey === 'weapons_laser_f1' || b.systemKey === 'weapons_laser_f2' || b.systemKey === 'weapons_laser_a2') ? 0 : 1;
            if (aMain !== bMain) return aMain - bMain;
            return (turretRank[a.systemKey] ?? 99) - (turretRank[b.systemKey] ?? 99);
          });
        let addedTurrets = 0;
        for (const t of candidates) {
          if (addedTurrets >= 2) break;
          if (tryAdd(t.systemKey)) addedTurrets++;
        }
      } else if (isGalacticaTurrets) {
        // Group bearing turrets by systemKey and prioritize 2+ side keys and highest bearing count (broadside 8-gun pods or fore 4-gun battery)
        const groupStats = new Map();
        for (const t of weapons.turrets) {
          if (!t.inArc || t.disabled || t.overheated || (t.hardware?.health ?? 100) <= 0) continue;
          if (!canBoostSystem(t.systemKey)) continue;
          const entry = groupStats.get(t.systemKey) || { key: t.systemKey, bearingCount: 0, onTargetCount: 0 };
          entry.bearingCount += 1;
          if (t.onTarget) entry.onTargetCount += 1;
          groupStats.set(t.systemKey, entry);
        }
        const candidates = Array.from(groupStats.values()).sort((a, b) => {
          const aSides = (powerSides?.[a.key] ?? 1) >= 2 ? 0 : 1;
          const bSides = (powerSides?.[b.key] ?? 1) >= 2 ? 0 : 1;
          if (aSides !== bSides) return aSides - bSides;
          if (b.bearingCount !== a.bearingCount) return b.bearingCount - a.bearingCount;
          return b.onTargetCount - a.onTargetCount;
        });
        let addedGroups = 0;
        for (const g of candidates) {
          if (addedGroups >= 2) break;
          if (tryAdd(g.key)) addedGroups++;
        }
      } else {
        tryAdd('weapons_laser');
      }
    }
  }

  // 8. Tactical Maneuver / Dodge / Pursuit
  const rcsBoosted = currentBoosts.has('rcs_thrusters');
  const absAngleDiff = Math.abs(helmState?.angleDiff ?? 0);
  const needRcs =
    (!isYamato && !isGalactica && enemyKnown && Boolean(enemyShip.weapons?.charging) && (enemyShip.weapons?.chargeProgress ?? 0) > 0.35 && distEnemy < 2400) ||
    (Boolean(body?.manualRollCommanded) && urgentShieldCollapse) ||
    absAngleDiff > (rcsBoosted ? 0.25 : 0.65) ||
    (Boolean(helmState?.mainGunRun) && absAngleDiff > (rcsBoosted ? 0.10 : 0.20));
  if (needRcs) {
    tryAdd('rcs_thrusters');
  }

  const mainBoosted = currentBoosts.has('main_drive');
  const fwdCmd = ship.helmInput?.forward ?? 0;
  const needMainDrive =
    enemyKnown &&
    fwdCmd > (mainBoosted ? 0.35 : 0.55) &&
    (
      (helmState?.rangeMode === 'pursue' && distEnemy > (tactical?.maxRange ?? 900) + 250) ||
      (tactical?.stance === 'evasive_regen' && distEnemy < (tactical?.minRange ?? 1150) - 100) ||
      (tactical?.stance === 'close_in' && distEnemy > 800)
    );
  if (needMainDrive) {
    tryAdd('main_drive');
  }

  return selected;
}

export class AIEngineer {
  /**
   * Updates conduit routing (14x10 or dual 21x11) (improve-only, never reverts to the default layout), repair drone dispatching,
   * idle system disconnection (zero-waste rule), and automatic derelict resupply.
   *
   * @param {object} ship - friendly ship entity { id, body, grid, drones, weapons, ... }
   * @param {object} enemyShip - opponent ship entity
   * @param {object} roomState - { sector, ... }
   * @param {number} dt - simulation timestep (s)
   */
  static update(ship, enemyShip, roomState, dt) {
    if (
      !ship ||
      !ship.grid ||
      ship.destroyed ||
      (ship.hullHp !== undefined && ship.hullHp <= 0) ||
      Boolean(roomState?.replayActive) ||
      (roomState?.state && roomState.state !== 'playing')
    ) {
      return null;
    }

    const grid = ship.grid;
    const drones = ship.drones;
    const body = ship.body;
    const reactorCooled = (grid.lastPowerMap?.reactorCooled ?? ship.powerMap?.reactorCooled) ?? true;
    const hasShields = shipHasShields(ship);
    const hasRailgun = shipHasRailgun(ship);
    const gridNodes = grid.subsystemNodes || SUBSYSTEM_NODES;
    const hasGridNode = (key) => {
      const normalized = key === 'mainDrive' ? 'main_drive' : key;
      return gridNodes.includes(normalized) || gridNodes.includes(key);
    };

    // 1. Scan for damaged ship subsystems (priority sorted: railgun, main drive, laser, torpedo, lowest HP)
    const damagedSubsystems = [];
    if (body.thrusters && hasGridNode('rcs_thrusters')) {
      let minThrusterHealth = 100;
      let anyThrusterDamaged = false;
      for (const bank of Object.values(body.thrusters)) {
        const h = typeof bank?.health === 'number' ? bank.health : 100;
        if (h < 100) {
          anyThrusterDamaged = true;
          if (h < minThrusterHealth) minThrusterHealth = h;
        }
      }
      if (anyThrusterDamaged) {
        damagedSubsystems.push({ key: 'rcs_thrusters', health: minThrusterHealth });
      }
    }
    if (body.mainDrive && body.mainDrive.health < 100 && hasGridNode('main_drive')) {
      damagedSubsystems.push({ key: 'mainDrive', health: body.mainDrive.health });
    }
    if (hasRailgun && hasGridNode('weapons_railgun') && ship.weapons?.railgunHardware && ship.weapons.railgunHardware.health < 100) {
      damagedSubsystems.push({ key: 'weapons_railgun', health: ship.weapons.railgunHardware.health });
    }
    const hasLasers = shipHasLasers(ship);
    if (Array.isArray(ship.weapons?.turrets) && ship.weapons.turrets.length > 0) {
      const minHealthByKey = new Map();
      for (const t of ship.weapons.turrets) {
        if (!hasGridNode(t.systemKey)) continue;
        const hp = t.hardware?.health ?? 100;
        const prev = minHealthByKey.get(t.systemKey);
        if (prev === undefined || hp < prev) {
          minHealthByKey.set(t.systemKey, hp);
        }
      }
      for (const [key, hp] of minHealthByKey.entries()) {
        if (hp < 100) {
          damagedSubsystems.push({ key, health: hp });
        }
      }
    } else if (hasLasers && hasGridNode('weapons_laser') && ship.weapons?.laserHardware && ship.weapons.laserHardware.health < 100) {
      damagedSubsystems.push({ key: 'weapons_laser', health: ship.weapons.laserHardware.health });
    }
    if (ship.weapons?.torpedoHardware && ship.weapons.torpedoHardware.health < 100 && hasGridNode('weapons_torpedo')) {
      damagedSubsystems.push({ key: 'weapons_torpedo', health: ship.weapons.torpedoHardware.health });
    }
    if (ship.weapons?.dualFlak && ship.weapons?.flakSides) {
      for (const side of ['port', 'starboard']) {
        const sObj = ship.weapons.flakSides[side];
        const hp = sObj?.hardware?.health ?? 100;
        if (hp < 100 && hasGridNode(sObj.systemKey)) {
          damagedSubsystems.push({ key: sObj.systemKey, health: hp });
        }
      }
    } else if (ship.weapons?.hasFlak !== false && ship.weapons?.flakHardware && ship.weapons.flakHardware.health < 100 && hasGridNode('weapons_flak')) {
      damagedSubsystems.push({ key: 'weapons_flak', health: ship.weapons.flakHardware.health });
    }
    if (shipHasHyperspace(ship) && ship.hyperspace && ship.hyperspace.health < 100 && hasGridNode('hyperspace')) {
      damagedSubsystems.push({ key: 'hyperspace', health: ship.hyperspace.health });
    }
    if (hasShields && ship.shields?.emitterHealth) {
      for (const q of ['fore', 'aft', 'port', 'starboard']) {
        const key = 'shields_' + q;
        const hp = ship.shields.emitterHealth[q];
        if (typeof hp === 'number' && hp < 100 && hasGridNode(key)) {
          damagedSubsystems.push({ key, health: hp });
        }
      }
    }

    const priorityOrder = {
      weapons_railgun: 1,
      mainDrive: 2,
      main_drive: 2,
      weapons_laser: 3,
      weapons_laser_f1: 3,
      weapons_laser_f2: 3,
      weapons_laser_f3: 3,
      weapons_laser_a1: 3,
      weapons_laser_a2: 3,
      weapons_laser_fore: 3,
      weapons_laser_port_fwd: 3,
      weapons_laser_port_aft: 3,
      weapons_laser_stbd_fwd: 3,
      weapons_laser_stbd_aft: 3,
      weapons_torpedo: 4,
      weapons_flak: 5,
      weapons_flak_port: 5,
      weapons_flak_starboard: 5,
    };
    damagedSubsystems.sort((a, b) => {
      const pA = priorityOrder[a.key] || 99;
      const pB = priorityOrder[b.key] || 99;
      if (pA !== pB) return pA - pB;
      return a.health - b.health;
    });

    const needsRepair = damagedSubsystems.length > 0;

    // Human-paced engineer: ONE shared action budget. At most one discrete action per slot
    // (meltdown reroute, one drone assignment, one boost change, normal reroute, capacitor discharge).
    // When nothing needs doing the budget is not consumed.
    const aiState = (ship.aiEngineerState ??= { actionCooldown: 0, settledSignature: null });
    aiState.actionCooldown = Math.max(0, (aiState.actionCooldown ?? aiState.rerouteCooldown ?? 0) - dt);
    if (aiState.actionCooldown > 0) return;
    const commitAction = () => {
      aiState.actionCooldown = reactorCooled ? AI_ENGINEER_ACTION_INTERVAL_SEC : AI_ENGINEER_ACTION_URGENT_SEC;
    };
    const resolvePower = () => {
      ship.powerMap = grid.solvePowerFlow(ship.hull?.maxReactorPower || grid.defaultReactorCap, 0);
      ship.shields?.updatePower?.(ship.powerMap);
    };

    // Improve-only conduit rerouting (Ion Storm surges, rotated tiles, battle damage).
    // Never reverts tiles to DEFAULT_GRID_LAYOUT: only applies a rotation (or local adjacent pair)
    // that strictly raises the routing score, and only when the grid has an actual routing deficit
    // (uncooled reactor, score below default layout, or an active system with 0 power/coolant sides)
    // so a single non-critical broken tile never unlocks dormant latent branches or stalls ticks.
    const tryReroute = () => {
      const sig = computeGridSignature(grid);
      if (sig === aiState.settledSignature) return false;
      const curRouting = evaluateGridRouting(grid);
      const defScore = computeDefaultLayoutScore(grid);
      const disabled = grid.disabledSystems;
      const hasDisconnectedSystem = Array.isArray(grid.externalSystems)
        ? grid.externalSystems.some((sys) => {
          if (disabled?.has?.(sys.key)) return false;
          return (curRouting.powerSides[sys.key] ?? 0) === 0 || (curRouting.coolantSides[sys.key] ?? 0) === 0;
        })
        : Object.keys(curRouting.powerSides || {}).some((key) => {
          if (disabled?.has?.(key)) return false;
          return (curRouting.powerSides[key] ?? 0) === 0 || (curRouting.coolantSides[key] ?? 0) === 0;
        });
      const needsReroute = !curRouting.reactorCooled || curRouting.score < defScore || hasDisconnectedSystem;
      const move = needsReroute
        ? findBestRerouteMove(grid, { pairRadius: 3, maxPairEvaluations: 160 })
        : null;
      if (!move) {
        aiState.settledSignature = sig;
        return false;
      }
      for (const m of move.moves) {
        grid.tiles[m.row][m.col].orientation = m.orientation;
      }
      resolvePower();
      aiState.settledSignature = null;
      return true;
    };

    // 1. Meltdown first: reactor not cooled -> reroute
    if (!reactorCooled && tryReroute()) {
      commitAction();
      return;
    }

    // 2. One drone assignment (first unassigned damaged subsystem in priority order)
    if (drones && needsRepair) {
      const taskedSubsystems = new Set();
      for (const d of drones.drones) {
        if (d.state !== 'idle' && d.targetType === 'subsystem' && d.target) {
          taskedSubsystems.add(d.target);
        }
      }
      for (const sub of damagedSubsystems) {
        if (!taskedSubsystems.has(sub.key)) {
          const idleDrone = drones.findFirstIdleDrone();
          if (idleDrone) {
            drones.assignToSubsystem(idleDrone.id, sub.key, grid);
            commitAction();
            return;
          }
          break;
        }
      }
    }

    // 3. One boost change toward the desired set (un-boost an unwanted system first)
    if (typeof grid.setSystemBoost === 'function') {
      const validBoosts = selectStrategicEngineerBoosts(ship, enemyShip, roomState);
      const currentBoosts = grid.boostedSystems || new Set();
      const unwanted = [...currentBoosts].find(k => !validBoosts.includes(k));
      const missing = validBoosts.find(k => !currentBoosts.has(k));
      if (unwanted !== undefined) {
        grid.setSystemBoost(unwanted, false);
        resolvePower();
        commitAction();
        return;
      }
      if (missing !== undefined) {
        grid.setSystemBoost(missing, true);
        resolvePower();
        commitAction();
        return;
      }
    }

    // 4. Normal-case reroute
    if (reactorCooled && tryReroute()) {
      commitAction();
      return;
    }

    // 5. Capacitor Batteries Surge (if drydock module equipped and under combat pressure)
    if (grid.drydockModules?.engineer === 'capacitor_batteries') {
      const shieldFore = hasShields ? getEffectiveShieldHp(ship.shields, 'fore') : Infinity;
      const hullRatio = (ship.hullHp != null && ship.maxHullHp > 0) ? (ship.hullHp / ship.maxHullHp) : 1.0;
      const underPressure = hasShields ? (shieldFore < 40) : (hullRatio < 0.75);
      if (underPressure) {
        const gRows = grid.rows ?? GRID_ROWS;
        const gCols = grid.cols ?? GRID_COLS;
        for (let r = 0; r < gRows; r++) {
          for (let c = 0; c < gCols; c++) {
            const t = grid.tiles[r][c];
            if (t.type === 'capacitor' && t.charge > 5 && !t.discharging) {
              grid.dischargeCapacitor(r, c);
              commitAction();
              return;
            }
          }
        }
      }
    }
  }
}

/**
 * Runs AI Auto-Crew for any unmanned stations on a ship.
 *
 * @param {object} ship - ship entity
 * @param {object} enemyShip - opponent ship entity
 * @param {object} roomState - room state
 * @param {number} dt - timestep in seconds
 * @param {object} [unmannedStations={ helm: true, weapons: true, engineer: true }]
 */
/**
 * Select the highest-priority visible hostile target for a ship.
 * Scores by proximity, low hull/shield HP, and railgun threat.
 * @param {object} ship
 * @param {Array<object>|object} hostileOrEnemy
 * @param {object} [roomState]
 * @returns {object|null}
 */
export function selectBestHostileTarget(ship, hostileOrEnemy, roomState = null) {
  if (!ship) return null;
  const candidates = Array.isArray(hostileOrEnemy)
    ? hostileOrEnemy
    : (hostileOrEnemy ? [hostileOrEnemy] : (roomState?.getHostileShips?.(ship) || []));
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];

  const myPos = ship.body?.pos;
  const myAlliance = ship.alliance || ship.team || ship.id;
  let best = null;
  let bestScore = -Infinity;

  for (const h of candidates) {
    if (!h || h.id === ship.id || h.destroyed || (h.hullHp !== undefined && h.hullHp <= 0)) continue;
    if ((h.alliance || h.team || h.id) === myAlliance) continue;
    if (typeof roomState?.isHostileVisibleTo === 'function' && !roomState.isHostileVisibleTo(ship, h)) continue;
    if (isShipIntangible(h)) continue;
    const sameNebula = Boolean(ship.inNebula && h.inNebula);
    if ((h.inNebula || ship.inNebula) && !sameNebula) continue;

    const hp = h.body?.pos;
    const dist = (myPos && hp)
      ? Math.hypot(hp.x - myPos.x, hp.y - myPos.y, (hp.z || 0) - (myPos.z || 0))
      : 1000;
    const hullRatio = h.maxHullHp > 0 ? (h.hullHp / h.maxHullHp) : 1;
    const hasRgThreat = h.weapons?.hasRailgun !== false && (h.weapons?.chargeProgress || 0) > 0.3 ? 1 : 0;
    const score = (1 / Math.max(200, dist)) * 4000 + (1 - hullRatio) * 1.5 + hasRgThreat * 0.8;
    if (score > bestScore) {
      bestScore = score;
      best = h;
    }
  }

  return best || candidates.find((h) => h && !h.destroyed) || null;
}

/**
 * Returns false if an allied ship lies within the firing corridor toward a target.
 * @param {object} ship
 * @param {{x: number, y: number, z?: number}} originPos
 * @param {{x: number, y: number, z?: number}} aimDir - unit vector
 * @param {number} maxDist
 * @param {Array<object>} alliedShips
 * @returns {boolean}
 */
export function isLineOfFireClearOfAllies(ship, originPos, aimDir, maxDist, alliedShips = []) {
  if (!originPos || !aimDir || !Array.isArray(alliedShips) || alliedShips.length === 0) return true;
  const dx = aimDir.x || 0;
  const dy = aimDir.y || 0;
  const dz = aimDir.z || 0;
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-6) return true;
  const ux = dx / len;
  const uy = dy / len;
  const uz = dz / len;

  for (const ally of alliedShips) {
    if (!ally || ally.id === ship?.id || ally.destroyed || (ally.hullHp !== undefined && ally.hullHp <= 0)) continue;
    const ap = ally.body?.pos;
    if (!ap) continue;
    const rx = ap.x - originPos.x;
    const ry = ap.y - originPos.y;
    const rz = (ap.z || 0) - (originPos.z || 0);
    const proj = rx * ux + ry * uy + rz * uz;
    if (proj <= 0 || proj >= maxDist) continue;
    const perpSq = Math.max(0, rx * rx + ry * ry + rz * rz - proj * proj);
    const safetyR = (ally.hull?.radius || ally.body?.length * 0.25 || 45) + 35;
    if (perpSq < safetyR * safetyR) {
      return false;
    }
  }
  return true;
}

export const RAIDER_HERO_ENGAGE_RANGE_M = 2500;

/**
 * Objective-vs-hero split for raiders (D6 Wave Raid, D29 Kobayashi Maru).
 * Even slots assault the objective, odd slots engage heroes. If no live hero is within
 * `heroRange` (2500 m) of the objective, every slot goes for the objective. A destroyed or
 * missing objective sends everyone at heroes; with no heroes, the objective.
 *
 * @param {object} raider
 * @param {number} slot - raider slot / spawn index within the wave
 * @param {Array<object>} heroes - candidate hero ships (hostile to the raider)
 * @param {object|null} objective - objective proxy (see createObjectiveTargetProxy)
 * @param {{ heroRange?: number, roomState?: object }} [opts]
 * @returns {object|null} the objective proxy, a hero ship, or null
 */
export function selectRaiderTarget(raider, slot, heroes, objective, opts = {}) {
  const roomState = opts.roomState || null;
  const heroRange = opts.heroRange ?? RAIDER_HERO_ENGAGE_RANGE_M;
  const liveHeroes = (Array.isArray(heroes) ? heroes : []).filter(
    (h) => h && !h.destroyed && (h.hullHp === undefined || h.hullHp > 0) && h.id !== raider?.id
  );
  const objAlive = Boolean(objective && !objective.destroyed && (objective.hullHp === undefined || objective.hullHp > 0));
  const pickHero = (list) => selectBestHostileTarget(raider, list, roomState);
  if (!objAlive) return pickHero(liveHeroes);
  if (liveHeroes.length === 0) return objective;
  const op = objective.body?.pos || objective.pos;
  const near = op
    ? liveHeroes.filter((h) => {
        const hp = h.body?.pos || h.pos;
        return hp && Math.hypot(hp.x - op.x, hp.y - op.y, (hp.z || 0) - (op.z || 0)) <= heroRange;
      })
    : [];
  if (near.length === 0) return objective;
  if ((Math.abs(Math.trunc(slot || 0)) % 2) === 0) return objective;
  return pickHero(near) || objective;
}

export function runAICrewForShip(
  ship,
  enemyOrHostiles,
  roomState,
  dt,
  unmannedStations = { helm: true, weapons: true, engineer: true },
  { forcedTarget = null } = {}
) {
  if (
    !ship ||
    ship.destroyed ||
    (ship.hullHp !== undefined && ship.hullHp <= 0) ||
    Boolean(roomState?.replayActive) ||
    (roomState?.state && roomState.state !== 'playing')
  ) {
    return { helm: null, weapons: null, engineer: null };
  }

  let helm = null;
  let weapons = null;
  let engineer = null;

  const hostileList = Array.isArray(enemyOrHostiles)
    ? enemyOrHostiles
    : (enemyOrHostiles ? [enemyOrHostiles] : (roomState?.getHostileShips?.(ship) || []));
  const forced = forcedTarget && !forcedTarget.destroyed && (forcedTarget.hullHp === undefined || forcedTarget.hullHp > 0)
    ? forcedTarget
    : null;
  const selectedTarget = forced || selectBestHostileTarget(ship, hostileList, roomState);
  if (unmannedStations.weapons) {
    ship.designatedTargetId = selectedTarget?.id ?? null;
  }
  const enemyShip = forced || (ship.designatedTargetId && hostileList.find((h) => h && h.id === ship.designatedTargetId && !h.destroyed))
    || selectedTarget
    || hostileList[0]
    || null;

  // aiMainGunReady is owned by AIWeapons.update; with a human gunner it would stay true forever and
  // keep the AI helm on nose-on runs. The helm still commits to a run while the human is charging.
  if (!unmannedStations.weapons && ship.aiMainGunReady) {
    ship.aiMainGunReady = false;
  }

  if (unmannedStations.helm) {
    helm = AIHelm.update(ship, enemyShip, roomState, dt);
  }
  if (unmannedStations.weapons) {
    weapons = AIWeapons.update(ship, enemyShip, roomState, dt);
  }
  if (unmannedStations.engineer) {
    engineer = AIEngineer.update(ship, enemyShip, roomState, dt);
  }

  return { helm, weapons, engineer };
}
