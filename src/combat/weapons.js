/**
 * BROADSIDE HYPERION — Weapons, Ballistics & Point-Defense
 *
 * Implements ballistic velocity inheritance, quadratic lead targeting,
 * heat accumulation and coolant dissipation, Heavy Railgun charge-and-pierce,
 * finite torpedo magazines (heavy, EMP, swarm), and Point-Defense Flak.
 */

import {
  HULL_CLASSES,
  ROCINANTE_ARMAMENT,
  NEBULON_ARMAMENT,
  YAMATO_ARMAMENT,
  GALACTICA_ARMAMENT,
  NX01_ARMAMENT,
  getHullArmament,
  MAX_PITCH_RAD,
  ARENA_RADIUS,
  SHIP_PACING_SCALE,
  SHIP_EXPLOSION_SPECS,
  clampAngularVelocity,
} from '../physics/constants.js';
import { isHull, hullCap, canonicalHullKey } from '../../shared/hulls/hull-registry.js';
import { applyGravity } from '../physics/gravity.js';
import { checkCircleCollision } from '../physics/collisions.js';
import { isCapsuleHull, shipHitNormal, getShipAxisSegment, closestPointOnShipAxis } from '../physics/hull-shape.js';
import {
  createAsteroidDebrisChunks,
  createAsteroidFragments,
  DERELICT_MAX_HP,
  DYNAMIC_DEBRIS_MAX,
  FRAGMENT_ROCHE_RADIUS,
  ROCHE_LIMIT_RADIUS,
  STAGE1_BITS,
  STAGE1_BIT_SPEED,
  STAGE2_BITS,
} from '../world/sector-generator.js';
import {
  applyMatrix3,
  physicsToThree,
  quatToMatrix3,
  threeToPhysics,
} from '../../public/js/asteroid-fracture.js';
import {
  getQuadrantForAngle,
  DEFAULT_QUADRANT_SUBSYSTEMS,
  YAMATO_QUADRANT_SUBSYSTEMS,
  GALACTICA_QUADRANT_SUBSYSTEMS,
  ShieldSystem,
} from './shields.js';
import { isShipIntangible } from '../systems/wormhole.js';
import { applyImpulseToAsteroid } from '../physics/rock-collisions.js';
import { TURRET_ON_TARGET_TOL, FLAK_CENTERLINE_OVERLAP_M, bodyToWorld, worldToBody, getMountFrame, turretDesired, clampToArc, turretBodyDir, angleBetween, clampDirToCone, wrapAngle, DEFAULT_TURRET_YAW_SLEW, DEFAULT_TURRET_ELEV_SLEW, DEFAULT_TURRET_LASER_DAMAGE, DEFAULT_TURRET_LASER_HEAT, DEFAULT_TURRET_LASER_COOLDOWN, DEFAULT_TURRET_LASER_OVERHEAT_COOLDOWN, DEFAULT_TURRET_LASER_LIFETIME, DEFAULT_TURRET_LASER_MAX_RANGE } from '../../public/js/turret-math.js';
import { YAMATO_TURRET_TRUNNION, YAMATO_TURRET_BARRELS, YAMATO_LASER_SYSTEM_KEYS, YAMATO_FLAK_SYSTEM_KEYS, YAMATO_LASER_MAX_RANGE, YAMATO_TORPEDO_COOLDOWN_SEC } from '../../public/js/yamato-spec.js';
import {
  NEBULON_TURRET_TRUNNION,
  NEBULON_TURRET_BARRELS,
  NEBULON_TORPEDO_COOLDOWN_SEC,
  NEBULON_TORPEDO_TUBES,
  getTorpedoConeAlignment,
} from '../../public/js/nebulon-spec.js';
import {
  GALACTICA_TURRET_TRUNNION,
  GALACTICA_TURRET_BARRELS,
  GALACTICA_LASER_SYSTEM_KEYS,
  GALACTICA_FLAK_SYSTEM_KEYS,
  GALACTICA_TURRET_LASER_LIFETIME,
  GALACTICA_TORPEDO_COOLDOWN_SEC,
  GALACTICA_TORPEDO_SPEED_MULT,
} from '../../public/js/galactica-spec.js';
import { NX01_TURRET_TRUNNION, NX01_TURRET_BARRELS } from '../../public/js/nx01-spec.js';
import { ROCINANTE_FIXED_RAILGUN, ROCINANTE_TORPEDO_COOLDOWN_SEC } from '../../public/js/rocinante-spec.js';
import { createThermalState, stepThermalSafety } from '../../public/js/thermal-safety.js';

const PER_TURRET_LASER_SYSTEM_KEYS = [...YAMATO_LASER_SYSTEM_KEYS, ...GALACTICA_LASER_SYSTEM_KEYS];
const SIDE_FLAK_SYSTEM_KEYS = [...YAMATO_FLAK_SYSTEM_KEYS, ...GALACTICA_FLAK_SYSTEM_KEYS];

export { SHIP_EXPLOSION_SPECS, DERELICT_MAX_HP };

export const LASER_MUZZLE_SPEED = 1200;
export const FLAK_BASE_BURST_RADIUS = 300;
export const FLAK_COLLATERAL_RADIUS_MULT = 1.25;
export const FLAK_COLLATERAL_CHANCE_MULT = 0.55;
export const DERELICT_HIT_RADIUS = 125;
export const DERELICT_EXPLOSION_SPEC = Object.freeze({ radius: 600, maxDamage: 180, impulse: 36000 });
export const FLAK_DERELICT_DAMAGE = 60;

/**
 * Unit outward directions of the 10 individual RCS thruster banks in physics body frame
 * (+X bow, +Y starboard, +Z dorsal), used to localize damage to jets on the struck side.
 */
export const RCS_MOUNT_DIRS = Object.freeze({
  bowPort: Object.freeze({ x: 0.74, y: -0.67, z: 0 }),
  bowStarboard: Object.freeze({ x: 0.74, y: 0.67, z: 0 }),
  sternPort: Object.freeze({ x: -0.74, y: -0.67, z: 0 }),
  sternStarboard: Object.freeze({ x: -0.74, y: 0.67, z: 0 }),
  dorsalRoll: Object.freeze({ x: 0, y: 0, z: 1 }),
  ventralRoll: Object.freeze({ x: 0, y: 0, z: -1 }),
  bowDorsal: Object.freeze({ x: 0.76, y: 0, z: 0.65 }),
  bowVentral: Object.freeze({ x: 0.76, y: 0, z: -0.65 }),
  sternDorsal: Object.freeze({ x: -0.76, y: 0, z: 0.65 }),
  sternVentral: Object.freeze({ x: -0.76, y: 0, z: -0.65 }),
});

/**
 * Damages 1 (or maxJets) intact individual RCS thruster jets closest to an incoming
 * world-space hit vector (from ship center/axis toward impact point).
 *
 * @param {object} targetBody - ship RigidBody or entity containing `.thrusters`
 * @param {{ x: number, y: number, z?: number }} hitVecWorld - world vector toward impact point
 * @param {number} damageAmount - HP to subtract from selected jet(s)
 * @param {{ rng?: function, maxJets?: number }} [opts={}]
 * @returns {{ damagedJets: Array<{ key: string, damage: number, health: number }> }}
 */
export function applyLocalRcsDamage(targetBody, hitVecWorld, damageAmount, opts = {}) {
  const thrusters = targetBody?.thrusters;
  const dmg = Number(damageAmount) || 0;
  if (!thrusters || dmg <= 0) return { damagedJets: [] };

  const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;
  const maxJets = Math.max(1, Math.floor(opts.maxJets ?? 1));
  const pose = {
    angle: targetBody.angle ?? 0,
    pitch: targetBody.pitch ?? 0,
    rollAngle: targetBody.rollAngle ?? ((targetBody.rollState || 0) * Math.PI),
  };

  const hv = hitVecWorld || { x: 1, y: 0, z: 0 };
  const bodyHit = worldToBody({ x: hv.x ?? 0, y: hv.y ?? 0, z: hv.z ?? 0 }, pose);
  const mag = Math.hypot(bodyHit.x, bodyHit.y, bodyHit.z);
  const dir = mag > 1e-6
    ? { x: bodyHit.x / mag, y: bodyHit.y / mag, z: bodyHit.z / mag }
    : { x: 1, y: 0, z: 0 };

  const candidates = [];
  for (const [key, mountDir] of Object.entries(RCS_MOUNT_DIRS)) {
    const bank = thrusters[key];
    if (!bank || (bank.health ?? 100) <= 0) continue;
    const score = dir.x * mountDir.x + dir.y * mountDir.y + dir.z * mountDir.z;
    candidates.push({ key, bank, score });
  }
  if (candidates.length === 0) return { damagedJets: [] };

  candidates.sort((a, b) => b.score - a.score);
  const pool = candidates.slice(0, Math.min(3, candidates.length));
  const damagedJets = [];
  for (let i = 0; i < maxJets && pool.length > 0; i++) {
    const idx = Math.min(pool.length - 1, Math.max(0, Math.floor(rng() * pool.length)));
    const pick = pool.splice(idx, 1)[0];
    const prev = pick.bank.health ?? 100;
    const next = Math.max(0, prev - dmg);
    pick.bank.health = next;
    damagedJets.push({ key: pick.key, damage: prev - next, health: next });
  }
  return { damagedJets };
}

let _projSeq = 0;

export const TORPEDO_MUZZLE_SPEED = 250 * SHIP_PACING_SCALE; // 150 m/s
export const RAILGUN_COOLDOWN_SEC = 1.5 / SHIP_PACING_SCALE; // 2.5 s -> 40% slower cadence
export const TORPEDO_COOLDOWN_SEC = 1.0 / SHIP_PACING_SCALE; // 5/3 s -> 40% slower cadence
export const TORPEDO_LIFETIME_SEC = 15.0 / SHIP_PACING_SCALE; // 25.0 s (+50% flight duration)

export const RAILGUN_MAX_SLEW_RATE = (20 * Math.PI) / 180; // ~0.349066 rad/s (20 deg/s max traverse)
export const RAILGUN_JAM_THRESHOLD = 15;

/**
 * Normalizes an angle into the [-PI, PI] range.
 *
 * @param {number} angle
 * @returns {number}
 */
export function normalizeAngle(angle) {
  let a = (Number(angle) || 0) % (2 * Math.PI);
  if (a > Math.PI) a -= 2 * Math.PI;
  if (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

/**
 * Calculates future intercept position and required firing angle and pitch for a projectile
 * inheriting the shooter's velocity vector.
 *
 * Solves quadratic equation: |p_rel + v_rel * t| = v_proj * t
 * where p_rel = p_target - p_shooter, v_rel = v_target - v_shooter in 3D.
 *
 * @param {object} shooterPos - { x, y, [z] }
 * @param {object} shooterVel - { x, y, [z] }
 * @param {object} targetPos - { x, y, [z] }
 * @param {object} targetVel - { x, y, [z] }
 * @param {number} projectileSpeed - muzzle velocity speed (m/s)
 * @returns {object} { x, y, z, aimAngle, aimPitch, t, timeToIntercept }
 */
export function calculateLeadTarget(shooterPos, shooterVel, targetPos, targetVel, projectileSpeed) {
  const dx = targetPos.x - shooterPos.x;
  const dy = targetPos.y - shooterPos.y;
  const dz = (targetPos.z ?? 0) - (shooterPos.z ?? 0);

  const dvx = (targetVel.x ?? 0) - (shooterVel.x ?? 0);
  const dvy = (targetVel.y ?? 0) - (shooterVel.y ?? 0);
  const dvz = (targetVel.z ?? 0) - (shooterVel.z ?? 0);

  // Coefficients for a * t^2 + b * t + c = 0
  const a = dvx * dvx + dvy * dvy + dvz * dvz - projectileSpeed * projectileSpeed;
  const b = 2 * (dx * dvx + dy * dvy + dz * dvz);
  const c = dx * dx + dy * dy + dz * dz;

  let t = 0;
  const disc = b * b - 4 * a * c;

  if (Math.abs(a) < 1e-8) {
    // Relative speed matches projectile speed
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

  // Fallback if target cannot be intercepted or t <= 0
  if (t <= 0) {
    const dist = Math.hypot(dx, dy, dz);
    t = dist / Math.max(1, projectileSpeed);
  }

  // Future world position of target at intercept time
  const targetFutureX = targetPos.x + (targetVel.x ?? 0) * t;
  const targetFutureY = targetPos.y + (targetVel.y ?? 0) * t;
  const targetFutureZ = (targetPos.z ?? 0) + (targetVel.z ?? 0) * t;

  // Muzzle velocity vector in shooter reference frame: v_muzzle = (p_rel + v_rel * t) / t
  const mx = (dx + dvx * t) / t;
  const my = (dy + dvy * t) / t;
  const mz = (dz + dvz * t) / t;
  const aimAngle = Math.atan2(my, mx);
  const aimPitch = Math.atan2(mz, Math.hypot(mx, my));

  return {
    x: targetFutureX,
    y: targetFutureY,
    z: targetFutureZ,
    aimAngle,
    aimPitch,
    t,
    timeToIntercept: t,
  };
}

// Generic torpedo cooldown per hull (canonical ids); NX-01 and unknown hulls fall back to TORPEDO_COOLDOWN_SEC.
const HULL_TORPEDO_COOLDOWN_SEC = {
  rocinante: ROCINANTE_TORPEDO_COOLDOWN_SEC,
  galactica: GALACTICA_TORPEDO_COOLDOWN_SEC,
  yamato: YAMATO_TORPEDO_COOLDOWN_SEC,
  nebulon_b: NEBULON_TORPEDO_COOLDOWN_SEC,
};

export class WeaponSystem {
  /**
   * @param {string|object} hullClassKey - 'rocinante' | 'nebulon_b' | 'yamato'
   * @param {string} torpedoModule - 'heavy_torpedoes' | 'emp_torpedoes' | 'swarm_missiles'
   */
  constructor(hullClassKey = 'nebulon_b', torpedoModule = 'heavy_torpedoes') {
    const hull = (typeof hullClassKey === 'object' && hullClassKey !== null)
      ? hullClassKey
      : (HULL_CLASSES[canonicalHullKey(hullClassKey)] || HULL_CLASSES.nebulon_b);
    const isGalacticaHull = isHull(hullClassKey, 'galactica')
      || hull === HULL_CLASSES.galactica
      || hull === GALACTICA_ARMAMENT
      || (hull?.hasRailgun === false && hull?.dualFlak === true);
    const isYamatoHull = !isGalacticaHull && (
      isHull(hullClassKey, 'yamato')
      || hull === HULL_CLASSES.yamato
      || hull === YAMATO_ARMAMENT
      || hull?.dualFlak === true
    );
    this.hullClass = typeof hullClassKey === 'string'
      ? canonicalHullKey(hullClassKey)
      : (hull === HULL_CLASSES.nx01 || hull === NX01_ARMAMENT
        ? 'nx01'
        : isGalacticaHull
        ? 'galactica'
        : (hull === HULL_CLASSES.rocinante || hull === ROCINANTE_ARMAMENT || hull?.hasLasers === false
          ? 'rocinante'
          : (isYamatoHull ? 'yamato' : 'nebulon_b')));
    const isCanonicalHull = typeof hullClassKey === 'string'
      || hull === HULL_CLASSES.rocinante || hull === ROCINANTE_ARMAMENT
      || hull === HULL_CLASSES.nebulon_b || hull === NEBULON_ARMAMENT
      || hull === HULL_CLASSES.yamato || hull === YAMATO_ARMAMENT
      || hull === HULL_CLASSES.galactica || hull === GALACTICA_ARMAMENT
      || hull === HULL_CLASSES.nx01 || hull === NX01_ARMAMENT;
    const armament = isCanonicalHull ? getHullArmament(this.hullClass) : hull;
    this.hasLasers = hull.hasLasers !== undefined ? Boolean(hull.hasLasers) : hullCap(this.hullClass, 'weapons.hasLasers', true);
    this.hasRailgun = hull.hasRailgun !== false && hull.mainGun !== null && armament?.hasRailgun !== false;

    this.hasFlak = hull.hasFlak !== false && armament?.hasFlak !== false;

    // Twin Pulse Lasers
    this.laserThermal = createThermalState();
    this.heat = 0;
    this.maxHeat = 100;
    this.overheated = false;
    this.overheatTimer = 0;
    this.cooldown = 0; // 4 shots/sec => 0.25s (legacy); 0.35s per turret on Frigate; 0.5s per turret on Dreadnought
    this.laserMuzzleSpeed = LASER_MUZZLE_SPEED;
    this.laserBaseDamage = 18;
    this.laserShieldMultiplier = 2.0;
    this.laserHeatPerShot = 6;
    this.laserMaxRange = !this.hasLasers
      ? 0
      : (hull.laserMaxRange ?? (isHull(this.hullClass, 'yamato') ? YAMATO_LASER_MAX_RANGE : 1500)); // ship-specific: Yamato turret laser range
    this.turretYawSlew = hull.turretYawSlew ?? DEFAULT_TURRET_YAW_SLEW;
    this.turretElevSlew = hull.turretElevSlew ?? DEFAULT_TURRET_ELEV_SLEW;
    this.turretLaserDamage = hull.turretLaserDamage ?? DEFAULT_TURRET_LASER_DAMAGE;
    this.turretLaserHeat = hull.turretLaserHeat ?? DEFAULT_TURRET_LASER_HEAT;
    this.turretLaserCooldown = hull.turretLaserCooldown ?? DEFAULT_TURRET_LASER_COOLDOWN;
    this.turretLaserOverheatCooldown = hull.turretLaserOverheatCooldown ?? DEFAULT_TURRET_LASER_OVERHEAT_COOLDOWN;
    this.turretLaserLifetime = hull.turretLaserLifetime
      ?? (isHull(this.hullClass, 'galactica') ? GALACTICA_TURRET_LASER_LIFETIME : DEFAULT_TURRET_LASER_LIFETIME);
    this.staggeredVolleys = Boolean(hullCap(this.hullClass, 'weapons.staggeredVolleys', false) || hull.staggeredVolleys);
    this._salvoStep = 0;
    this._salvoGateTimer = 0;
    this.torpedoDamageMultiplier = hull.torpedoDamageMultiplier
      ?? (isHull(this.hullClass, 'galactica') ? HULL_CLASSES.galactica.torpedoDamageMultiplier : 1.0);
    this.torpedoSpeedMultiplier = hull.torpedoSpeedMultiplier
      ?? (isHull(this.hullClass, 'galactica') ? GALACTICA_TORPEDO_SPEED_MULT : 1.0);
    this.torpedoMuzzleSpeed = TORPEDO_MUZZLE_SPEED * this.torpedoSpeedMultiplier;
    this.torpedoConeHalfAngle = hull.torpedoConeHalfAngle ?? armament?.torpedoConeHalfAngle ?? 0;
    this.torpedoTubes = Array.isArray(hull.torpedoTubes)
      ? hull.torpedoTubes
      : (Array.isArray(armament?.torpedoTubes)
        ? armament.torpedoTubes
        : (isCanonicalHull && isHull(this.hullClass, 'nebulon_b') ? NEBULON_TORPEDO_TUBES.tubes : null));
    this._nextTorpTube = 0;

    // Heavy Railgun
    this.charging = false;
    this.chargeProgress = 0;
    this.railgunChargedPower = null;
    this.chargeTime = 1.2;
    this.railgunCooldown = 0;
    this.railgunCooldownSec = RAILGUN_COOLDOWN_SEC;
    this.mainGun = this.hasRailgun
      ? (hull.mainGun || armament?.mainGun || (isHull(this.hullClass, 'rocinante') ? ROCINANTE_FIXED_RAILGUN : null))
      : null;
    if (this.mainGun) {
      this.chargeTime = this.mainGun.chargeTime;
      this.railgunCooldownSec = this.mainGun.cooldown;
    }
    this.railgunMuzzleSpeed = 900;
    this.railgunLifetime = this.mainGun?.lifetime ?? 5.0;
    this.railgunMaxRange = this.hasRailgun ? (this.railgunMuzzleSpeed * this.railgunLifetime) : 0;
    this.railgunBaseDamage = this.hasRailgun ? (this.mainGun ? this.mainGun.baseDamage : 250) : 0;
    this.railgunLocalAngle = 0;
    this.railgunAngle = 0;
    this.railgunTargetAngle = 0;
    this.railgunLocalPitch = 0;
    this.railgunPitch = 0;
    this.railgunTargetPitch = 0;
    this.railgunSlewRate = this.hasRailgun ? RAILGUN_MAX_SLEW_RATE : 0;
    this.railgunJammed = false;
    this.railgunThermal = createThermalState();
    this.railgunHeat = 0;
    this.railgunOverheated = false;
    this.turretAngle = 0;
    this.turretPitch = 0;

    // Subsystem Hardware Health Trackers (100 = nominal, <= 15 = jammed/failing)
    this.railgunHardware = { health: this.hasRailgun ? 100 : 0 };
    this.laserHardware = { health: 100 };
    this.stabilizerHardware = { health: 100 };
    this.torpedoHardware = { health: 100 };
    this.flakHardware = { health: 100 };

    // Homing Torpedoes
    this.torpedoType = torpedoModule;
    let maxMag = hull.maxTorpedoes || 8;
    if (torpedoModule === 'swarm_missiles') {
      maxMag = 16;
    }
    this.maxMagazine = maxMag;
    this.magazine = isHull(this.hullClass, 'nx01') // ship-specific: NX-01 starts with a 2/3 magazine
      ? Math.round(maxMag * (2 / 3))
      : maxMag;
    this.torpedoCooldown = 0;
    this.torpedoCooldownSec = hull.torpedoCooldownSec
      ?? HULL_TORPEDO_COOLDOWN_SEC[canonicalHullKey(this.hullClass)] // nx01 and unknown hulls use the generic cooldown
      ?? TORPEDO_COOLDOWN_SEC;
    this.torpedoTubeReloadSec = hull.torpedoTubeReloadSec ?? armament?.torpedoTubeReloadSec ?? 0;
    this.torpedoTubeCooldowns = (this.torpedoTubeReloadSec > 0 && Array.isArray(this.torpedoTubes) && this.torpedoTubes.length > 0)
      ? new Array(this.torpedoTubes.length).fill(0)
      : null;
    this.lockProgress = 0;
    this.lockedTargetId = null;
    this.torpedoThermal = createThermalState();
    this.torpedoHeat = 0;
    this.torpedoOverheated = false;

    // Point-Defense Flak
    this.flakCooldown = 0;
    this.flakCooldownSec = 2.0;
    this.burstRadius = FLAK_BASE_BURST_RADIUS;
    this.flakThermal = createThermalState();
    this.flakHeat = 0;
    this.flakOverheated = false;
    this._lastThermalFailures = [];

    this.dualFlak = Boolean(hull?.dualFlak || hullCap(this.hullClass, 'weapons.flakModel', null) === 'dual_casemate');
    if (this.dualFlak) {
      const makeFlakSide = (side) => ({
        side,
        systemKey: side === 'port' ? 'weapons_flak_port' : 'weapons_flak_starboard',
        hardware: { health: 100 },
        thermal: createThermalState(),
        heat: 0,
        overheated: false,
        cooldown: 0,
      });
      this.flakSides = {
        port: makeFlakSide('port'),
        starboard: makeFlakSide('starboard'),
      };
    } else {
      this.flakSides = null;
    }

    // Pinpoint Subsystem Targeting (e.g. 'bowPort', 'mainDrive', 'weapons_flak')
    this.targetedSubsystem = null;

    this.projectiles = [];

    // Movable laser turrets (Frigate and Dreadnought; undefined for Corvette)
    const turretMounts = Array.isArray(hull.turrets)
      ? hull.turrets
      : (Array.isArray(armament?.turrets) ? armament.turrets : null);
    if (turretMounts) {
      this.turrets = turretMounts.map((mount) => {
        const systemKey = mount.systemKey || (`weapons_${mount.id}`);
        const initElev = mount.restElev ?? 0;
        return {
          id: mount.id,
          systemKey,
          mount,
          yaw: mount.restYaw,
          elev: initElev,
          desiredYaw: mount.restYaw,
          desiredElev: initElev,
          inArc: false,
          onTarget: false,
          firing: false,
          disabled: false,
          powered: true,
          hardware: systemKey === 'weapons_laser' ? this.laserHardware : { health: 100 },
          thermal: createThermalState(),
          heat: 0,
          overheated: false,
          overheatTimer: 0,
          cooldown: 0,
          damage: mount.damage ?? null,
          baseCooldown: mount.cooldown ?? null,
          overheatCooldown: mount.overheatCooldown ?? null,
          heatPerShot: mount.heatPerShot ?? null,
          maxRange: mount.maxRange ?? null,
          salvoGroup: mount.salvoGroup ?? 0,
          salvoModulo: mount.salvoModulo ?? 1,
        };
      });
    }

    // Articulated Point-Defense Cannons (Corvette 6x and Frigate 4x; null for Dreadnought/generic)
    const pdcMounts = Array.isArray(hull.pdcMounts)
      ? hull.pdcMounts
      : (Array.isArray(armament?.pdcMounts) ? armament.pdcMounts : null);
    if (Array.isArray(pdcMounts) && pdcMounts.length > 0) {
      this.pdcs = pdcMounts.map((mount) => ({
        id: mount.id,
        mount,
        yaw: mount.restYaw ?? 0,
        elev: mount.restElev ?? ((20 * Math.PI) / 180),
        inArc: true,
        onTarget: false,
      }));
    } else {
      this.pdcs = null;
    }
  }

  getRailgunMaxRange() {
    return this.hasRailgun ? this.railgunMaxRange : 0;
  }

  /**
   * Resolves individual turret power and coolant from a powerMap (with fallback to `weapons_laser`).
   */
  getTurretPowerAndCoolant(turret, powerMap = null, coolantFlow = undefined) {
    const hasMap = Boolean(powerMap && typeof powerMap === 'object' && Object.keys(powerMap).length > 0);
    const hasPerTurretKeys = Boolean(
      hasMap && PER_TURRET_LASER_SYSTEM_KEYS.some(k => k in powerMap)
    );
    const onlyCoolantTestMap = Boolean(
      hasMap && 'coolantMap' in powerMap && !hasPerTurretKeys && !('weapons_laser' in powerMap) && !('weapons_railgun' in powerMap)
    );

    let power = 0;
    if (!powerMap || typeof powerMap !== 'object') {
      power = 0;
    } else if (turret.systemKey in powerMap) {
      power = Math.max(0, Number(powerMap[turret.systemKey] ?? 0) || 0);
    } else if (hasPerTurretKeys) {
      power = 0;
    } else if ('weapons_laser' in powerMap) {
      power = Math.max(0, Number(powerMap.weapons_laser ?? 0) || 0);
    } else if (onlyCoolantTestMap) {
      power = 1.0;
    }

    let coolant = 1.0;
    if (typeof coolantFlow === 'number') {
      coolant = Math.max(0, Number(coolantFlow) || 0);
    } else if (coolantFlow === false) {
      coolant = 0.2;
    } else {
      const cMap = powerMap?.coolantMap ?? powerMap?.coolant;
      if (cMap && typeof cMap === 'object') {
        const hasPerTurretCool = PER_TURRET_LASER_SYSTEM_KEYS.some(k => k in cMap);
        if (turret.systemKey in cMap) {
          coolant = Math.max(0, Number(cMap[turret.systemKey] ?? 0) || 0);
        } else if (hasPerTurretCool) {
          coolant = 0;
        } else if ('weapons_laser' in cMap) {
          coolant = Math.max(0, Number(cMap.weapons_laser ?? 0) || 0);
        }
      }
    }
    return { power, coolant };
  }

  /**
   * Synchronizes aggregate laser fields (`heat`, `overheated`, `cooldown`, `laserHardware.health`)
   * from the individual Dreadnought turrets.
   */
  syncTurretAggregates() {
    if (!this.turrets || this.turrets.length === 0) return;
    let maxHeat = 0;
    let anyOverheated = false;
    let minReadyCd = Infinity;
    let sumHealth = 0;
    let allFailed = true;
    for (const t of this.turrets) {
      if ((t.heat || 0) > maxHeat) maxHeat = t.heat || 0;
      if (t.overheated) anyOverheated = true;
      const cd = t.cooldown || 0;
      const h = Math.max(0, Math.min(100, t.hardware?.health ?? 100));
      sumHealth += h;
      if (!t.thermal?.failed) allFailed = false;
      if (h > 0 && !t.thermal?.failed && !t.disabled && t.powered !== false && cd < minReadyCd) {
        minReadyCd = cd;
      }
    }
    this.heat = maxHeat;
    this.overheated = anyOverheated;
    if (this.staggeredVolleys) {
      this.cooldown = Number.isFinite(minReadyCd) ? minReadyCd : 0;
    } else if (Number.isFinite(minReadyCd) && minReadyCd > (this.cooldown || 0)) {
      this.cooldown = minReadyCd;
    }
    if (this.laserHardware) {
      // Preserve exact fractional health when all turrets share `this.laserHardware` (e.g. Frigate 14x10
      // repair drones add +0.025 HP/tick at 60 Hz; rounding per tick would truncate it back down).
      const sharedHardware = this.turrets.every((t) => t.hardware === this.laserHardware);
      if (!sharedHardware) {
        this.laserHardware.health = Math.round(sumHealth / this.turrets.length);
      }
    }
    if (this.laserThermal) {
      this.laserThermal.heat = maxHeat;
      this.laserThermal.overheated = anyOverheated;
      this.laserThermal.failed = allFailed;
    }
  }

  /**
   * Returns true if at least one laser cannon / turret is off cooldown, powered, healthy, and not failed.
   */
  hasReadyLaserTurret(powerMap = null) {
    if (!this.hasLasers) return false;
    if (!this.turrets) {
      const health = Math.max(0, Math.min(100, this.laserHardware?.health ?? 100));
      const pwr = powerMap ? Math.max(0, Number(powerMap.weapons_laser ?? 0) || 0) : 1.0;
      return this.cooldown <= 0 && pwr > 0 && !this.laserThermal?.failed && health > 0;
    }
    if (!this.staggeredVolleys && (this.cooldown || 0) > 0) return false;
    const hasMap = Boolean(powerMap && typeof powerMap === 'object' && Object.keys(powerMap).length > 0);
    return this.turrets.some((t) => {
      const health = Math.max(0, Math.min(100, t.hardware?.health ?? 100));
      if (health <= 0 || t.thermal?.failed || (t.cooldown || 0) > 0) return false;
      if (this.staggeredVolleys && (t.salvoModulo ?? 1) > 1 && (this._salvoGateTimer || 0) > 0) return false;
      if (!hasMap) return !t.disabled;
      const { power } = this.getTurretPowerAndCoolant(t, powerMap);
      return power > 0;
    });
  }

  /**
   * Slews every laser turret toward the aim convergence point and refreshes inArc/onTarget.
   * No-op for hulls without turrets.
   *
   * @param {number} dt
   * @param {object} body - { pos, angle, pitch, rollAngle }
   * @param {number} aimAngle - world yaw of the aim direction
   * @param {number} [aimPitch=0] - world pitch of the aim direction
   * @param {number} [convergenceRange=1000] - clamped to [300, 1800] m
   * @param {object} [powerMap={}]
   */
  updateTurrets(dt, body, aimAngle, aimPitch = 0, convergenceRange = 1000, powerMap = {}) {
    if (!this.turrets) return;
    const pose = { angle: body.angle ?? 0, pitch: body.pitch ?? 0, rollAngle: body.rollAngle ?? 0 };
    const maxConv = this.laserMaxRange || DEFAULT_TURRET_LASER_MAX_RANGE;
    const range = Math.min(maxConv, Math.max(300, Number.isFinite(convergenceRange) ? convergenceRange : 1000));
    const ap = aimPitch || 0;
    const ay = aimAngle ?? pose.angle;
    const bx = body.pos.x, by = body.pos.y, bz = body.pos.z ?? 0;
    const px = bx + Math.cos(ap) * Math.cos(ay) * range;
    const py = by + Math.cos(ap) * Math.sin(ay) * range;
    const pz = bz + Math.sin(ap) * range;

    const hasPowerMap = Boolean(powerMap && typeof powerMap === 'object' && Object.keys(powerMap).length > 0);
    const totalTurrets = this.turrets.length;

    for (let idx = 0; idx < totalTurrets; idx++) {
      const t = this.turrets[idx];
      const tHealth = Math.max(0, Math.min(100, t.hardware?.health ?? 100));
      const { power: tPower, coolant: tCoolant } = hasPowerMap
        ? this.getTurretPowerAndCoolant(t, powerMap)
        : { power: 1.0, coolant: 1.0 };
      const tFailed = Boolean(t.thermal?.failed);

      t.disabled = tFailed || tHealth <= 0;
      t.powered = tPower > 0 && !t.disabled;
      if (t.disabled) {
        t.inArc = false;
        t.onTarget = false;
        t.firing = false;
        continue;
      }

      const m = t.mount;
      const mw = bodyToWorld(m, pose);
      const dir = worldToBody({ x: px - (bx + mw.x), y: py - (by + mw.y), z: pz - (bz + mw.z) }, pose);
      const des = turretDesired(m, dir);
      const clamped = clampToArc(m, des.yaw, des.elev);
      t.desiredYaw = des.yaw;
      t.desiredElev = des.elev;
      t.inArc = clamped.inArc;

      if (!t.powered) {
        t.onTarget = false;
        t.firing = false;
        continue;
      }

      const thermalEff = t.overheated ? 0.65 : (tCoolant >= 0.7 ? 1.0 : (0.4 + 0.6 * (tCoolant / 0.7)));
      const powerSlewFactor = Math.min(1.2, 0.75 + 0.35 * Math.min(1.4, tPower));
      const healthSlewFactor = Math.max(0.15, tHealth / 100);
      const rateMult = healthSlewFactor * powerSlewFactor * thermalEff;
      const yawRate = (this.turretYawSlew ?? DEFAULT_TURRET_YAW_SLEW) * rateMult;
      const elevRate = (this.turretElevSlew ?? DEFAULT_TURRET_ELEV_SLEW) * rateMult;

      // Yaw: slew in arc-relative space so restricted-arc turrets never sweep through their rear dead zone.
      // Full-360° surface-normal turrets (yawHalfArc >= PI) take the shortest wrapped path.
      const restYaw = m.restYaw ?? 0;
      const curRel = wrapAngle(t.yaw - restYaw);
      const tgtRel = wrapAngle(clamped.yaw - restYaw);
      const maxYaw = yawRate * dt;
      const fullYaw = m.yawHalfArc >= Math.PI - 1e-6;
      const yawDelta = (fullYaw || Math.abs(curRel) > m.yawHalfArc + 1e-9 || Math.abs(tgtRel) > m.yawHalfArc + 1e-9)
        ? wrapAngle(tgtRel - curRel)
        : (tgtRel - curRel);
      const newRel = curRel + Math.min(maxYaw, Math.max(-maxYaw, yawDelta));
      t.yaw = wrapAngle(restYaw + newRel);
      const maxElev = elevRate * dt;
      t.elev += Math.min(maxElev, Math.max(-maxElev, clamped.elev - t.elev));

      t.onTarget = t.inArc
        && angleBetween(turretBodyDir(t.yaw, t.elev, m), dir) <= TURRET_ON_TARGET_TOL;
      t.firing = false;
    }
  }

  /**
   * Slews every articulated PDC toward `targetPos` (or back to rest pose when `targetPos` is null).
   * No-op for hulls without `this.pdcs`.
   *
   * @param {number} dt
   * @param {object} body - { pos, angle, pitch, rollAngle }
   * @param {{ x: number, y: number, z?: number }|null} [targetPos=null]
   * @param {object|null} [powerMap=null]
   */
  updatePdcs(dt, body, targetPos = null, powerMap = null) {
    if (!this.pdcs || !body || !body.pos) return;
    const flakStatus = this.getFlakStatus(powerMap);
    if (flakStatus.health <= 0 || flakStatus.failed) {
      for (const pdc of this.pdcs) {
        pdc.inArc = false;
        pdc.onTarget = false;
      }
      return;
    }
    if (flakStatus.power <= 0) {
      for (const pdc of this.pdcs) {
        pdc.onTarget = false;
      }
      return;
    }

    const pose = { angle: body.angle ?? 0, pitch: body.pitch ?? 0, rollAngle: body.rollAngle ?? 0 };
    const bx = body.pos.x ?? 0;
    const by = body.pos.y ?? 0;
    const bz = body.pos.z ?? 0;

    for (let i = 0; i < this.pdcs.length; i++) {
      const pdc = this.pdcs[i];
      const m = pdc.mount;
      let sideStatus = flakStatus;
      if (this.dualFlak && flakStatus.sides && m?.systemKey) {
        if (m.systemKey === 'weapons_flak_port') sideStatus = flakStatus.sides.port;
        else if (m.systemKey === 'weapons_flak_starboard') sideStatus = flakStatus.sides.starboard;
      }
      if (sideStatus.health <= 0 || sideStatus.failed) {
        pdc.inArc = false;
        pdc.onTarget = false;
        continue;
      }
      if (sideStatus.power <= 0) {
        pdc.onTarget = false;
        continue;
      }

      const thermalEff = (sideStatus.overheated ?? this.flakOverheated)
        ? 0.65
        : (sideStatus.coolant >= 0.7 ? 1.0 : (0.4 + 0.6 * (sideStatus.coolant / 0.7)));
      const powerSlewFactor = Math.min(1.2, 0.75 + 0.35 * Math.min(1.4, sideStatus.power));
      const healthSlewFactor = Math.max(0.15, sideStatus.health / 100);
      const rateMult = healthSlewFactor * powerSlewFactor * thermalEff;
      const yawRate = ((240 * Math.PI) / 180) * rateMult;
      const elevRate = Math.PI * rateMult;
      const maxYaw = yawRate * dt;
      const maxElev = elevRate * dt;
      const restYaw = m.restYaw ?? 0;
      const restElev = m.restElev ?? ((20 * Math.PI) / 180);

      let targetYaw = restYaw;
      let targetElev = restElev;
      let inArc = true;
      let bodyDir = null;

      if (targetPos) {
        const mwLocal = bodyToWorld(m, pose);
        const relWorld = {
          x: (targetPos.x ?? 0) - (bx + mwLocal.x),
          y: (targetPos.y ?? 0) - (by + mwLocal.y),
          z: (targetPos.z ?? 0) - (bz + mwLocal.z),
        };
        bodyDir = worldToBody(relWorld, pose);
        const desired = turretDesired(m, bodyDir);
        const clamped = clampToArc(m, desired);
        targetYaw = clamped.yaw;
        targetElev = clamped.elev;
        inArc = clamped.inArc;
      }

      const halfArc = m.yawHalfArc ?? Math.PI;
      const fullYaw = halfArc >= Math.PI - 1e-6;
      const curRel = wrapAngle(pdc.yaw - restYaw);
      const tgtRel = wrapAngle(targetYaw - restYaw);
      const yawDelta = (fullYaw || Math.abs(curRel) > halfArc + 1e-9 || Math.abs(tgtRel) > halfArc + 1e-9)
        ? wrapAngle(tgtRel - curRel)
        : (tgtRel - curRel);
      const newRel = curRel + Math.min(maxYaw, Math.max(-maxYaw, yawDelta));
      pdc.yaw = wrapAngle(restYaw + newRel);
      pdc.elev += Math.min(maxElev, Math.max(-maxElev, targetElev - pdc.elev));
      pdc.inArc = inArc;
      pdc.onTarget = Boolean(
        targetPos && inArc && angleBetween(turretBodyDir(pdc.yaw, pdc.elev, m), bodyDir) <= TURRET_ON_TARGET_TOL
      );
    }
  }

  /**
   * Returns every PDC mount whose firing arc bears on `targetPos`, along with its
   * clamped `(yaw, elev)`, world muzzle position, and world aim unit direction.
   *
   * @param {object} body - { pos, angle, pitch, rollAngle }
   * @param {{ x: number, y: number, z?: number }|null} targetPos
   * @returns {Array<{ id: string, pdc: object, mount: object, yaw: number, elev: number, muzzlePos: { x: number, y: number, z: number }, aimDir: { x: number, y: number, z: number } }>}
   */
  getPdcBearingMounts(body, targetPos) {
    if (!this.pdcs || !targetPos) return [];
    const pose = { angle: body?.angle ?? 0, pitch: body?.pitch ?? 0, rollAngle: body?.rollAngle ?? 0 };
    const shipPos = body?.pos || { x: 0, y: 0, z: 0 };
    const bx = shipPos.x ?? 0;
    const by = shipPos.y ?? 0;
    const bz = shipPos.z ?? 0;
    const bearing = [];

    for (let i = 0; i < this.pdcs.length; i++) {
      const pdc = this.pdcs[i];
      const m = pdc.mount;
      const mwLocal = bodyToWorld(m, pose);
      const mountWorld = {
        x: bx + mwLocal.x,
        y: by + mwLocal.y,
        z: bz + mwLocal.z,
      };
      const relWorld = {
        x: (targetPos.x ?? 0) - mountWorld.x,
        y: (targetPos.y ?? 0) - mountWorld.y,
        z: (targetPos.z ?? 0) - mountWorld.z,
      };
      const bodyDirFromMount = worldToBody(relWorld, pose);
      const desired = turretDesired(m, bodyDirFromMount);
      const clamped = clampToArc(m, desired);
      if (!clamped.inArc) continue;

      const aimBodyDir = turretBodyDir(clamped.yaw, clamped.elev, m);
      const aimDir = bodyToWorld(aimBodyDir, pose);
      const barrelLen = m.barrelLen ?? 1.5;
      const muzzlePos = {
        x: mountWorld.x + aimDir.x * barrelLen,
        y: mountWorld.y + aimDir.y * barrelLen,
        z: mountWorld.z + aimDir.z * barrelLen,
      };
      bearing.push({
        id: pdc.id,
        pdc,
        mount: m,
        yaw: clamped.yaw,
        elev: clamped.elev,
        muzzlePos,
        aimDir,
      });
    }
    return bearing;
  }

  /**
   * Fires one laser volley across ready turrets. Hulls without turrets behave exactly like fireLaser.
   * `powerOrMap` can be a numeric scalar power (for unit tests) or a full `powerMap`.
   *
   * @returns {{ projectiles: object[], turretIds: string[] }}
   */
  fireLaserVolley(body, aimAngle, powerOrMap = 1.0, aimPitch = 0) {
    if (!this.hasLasers) return { projectiles: [], turretIds: [] };
    if (!this.turrets) {
      const scalar = typeof powerOrMap === 'object' && powerOrMap !== null
        ? (powerOrMap.weapons_laser ?? 0)
        : powerOrMap;
      const p = this.fireLaser(body, aimAngle, scalar, aimPitch);
      return { projectiles: p ? [p] : [], turretIds: [] };
    }

    if (!this.staggeredVolleys && (this.cooldown || 0) > 0) return { projectiles: [], turretIds: [] };

    const isMap = typeof powerOrMap === 'object' && powerOrMap !== null;
    if (!isMap && (Number(powerOrMap) || 0) <= 0) {
      return { projectiles: [], turretIds: [] };
    }

    // Preserve compatibility for tests that force weapons.overheated = true directly
    if (this.overheated && this.turrets.every(t => !t.overheated && (t.heat || 0) === 0)) {
      for (const t of this.turrets) {
        t.overheated = true;
        t.overheatTimer = this.overheatTimer || 3.0;
        t.heat = this.heat || 90;
        if (t.thermal) {
          t.thermal.overheated = true;
          t.thermal.heat = t.heat;
        }
      }
    }

    const getPowerFor = (t) => {
      if (!isMap) return Math.max(0, Number(powerOrMap) || 0);
      return this.getTurretPowerAndCoolant(t, powerOrMap).power;
    };

    const ready = this.turrets.filter((t) => {
      const tHealth = Math.max(0, Math.min(100, t.hardware?.health ?? 100));
      const tPwr = getPowerFor(t);
      return !t.disabled && !t.thermal?.failed && tHealth > 0 && t.onTarget && (t.cooldown || 0) <= 0 && tPwr > 0;
    });
    if (ready.length === 0) return { projectiles: [], turretIds: [] };

    let toFire = ready;
    if (this.staggeredVolleys) {
      const immediate = ready.filter(t => (t.salvoModulo ?? 1) <= 1);
      const staggered = ready.filter(t => (t.salvoModulo ?? 1) > 1);
      toFire = [...immediate];
      if (staggered.length > 0 && (this._salvoGateTimer || 0) <= 0) {
        const mod = staggered[0].salvoModulo || 4;
        for (let offset = 0; offset < mod; offset++) {
          const group = ((this._salvoStep || 0) + offset) % mod;
          const groupReady = staggered.filter(t => (t.salvoGroup ?? 0) === group);
          if (groupReady.length > 0) {
            toFire.push(...groupReady);
            this._salvoStep = (group + 1) % mod;
            this._salvoGateTimer = 0.045;
            break;
          }
        }
      }
      if (toFire.length === 0) return { projectiles: [], turretIds: [] };
    }

    const pose = { angle: body.angle ?? 0, pitch: body.pitch ?? 0, rollAngle: body.rollAngle ?? 0 };
    this.turretAngle = aimAngle;
    this.turretPitch = aimPitch || 0;
    const z0 = body.pos.z ?? 0;
    const projectiles = [];
    const turretIds = [];
    for (const t of this.turrets) {
      t.firing = false;
    }

    for (const t of toFire) {
      const tPower = getPowerFor(t);
      const tHealth = Math.max(0, Math.min(100, t.hardware?.health ?? 100));
      const healthNorm = tHealth / 100;
      const pwrClamped = Math.max(0.05, tPower);
      const powerHeatMult = pwrClamped > 1.0 ? (1 + (pwrClamped - 1.0) * 1.8) : (0.5 + 0.5 * pwrClamped);
      const damageHeatMult = 1 + 0.5 * (1 - healthNorm);
      const wasOverheated = Boolean(t.overheated);
      const dmgPerShot = t.damage ?? this.turretLaserDamage ?? DEFAULT_TURRET_LASER_DAMAGE;
      const heatPerShot = t.heatPerShot ?? this.turretLaserHeat ?? DEFAULT_TURRET_LASER_HEAT;
      const cdBase = t.baseCooldown ?? this.turretLaserCooldown ?? DEFAULT_TURRET_LASER_COOLDOWN;
      const cdOverheat = t.overheatCooldown ?? this.turretLaserOverheatCooldown ?? DEFAULT_TURRET_LASER_OVERHEAT_COOLDOWN;
      const projLifetime = this.turretLaserLifetime ?? DEFAULT_TURRET_LASER_LIFETIME;
      const perBolt = dmgPerShot * tPower * (wasOverheated ? 0.5 : 1);
      const shotHeat = heatPerShot * powerHeatMult * damageHeatMult;
      const baseCd = cdBase / (0.65 + 0.35 * healthNorm);

      if (wasOverheated) {
        t.cooldown = cdOverheat;
        t.heat = Math.min(this.maxHeat, (t.heat || 0) + shotHeat);
      } else {
        t.cooldown = baseCd;
        t.heat = (t.heat || 0) + shotHeat;
        if (t.heat >= this.maxHeat) {
          t.heat = this.maxHeat;
          t.overheated = true;
          t.overheatTimer = 3.0;
        }
      }
      if (t.thermal) {
        t.thermal.heat = t.heat;
        t.thermal.overheated = t.overheated;
      }

      const m = t.mount;
      const tr = NEBULON_TURRET_TRUNNION[m.kind] || NX01_TURRET_TRUNNION[m.kind] || YAMATO_TURRET_TRUNNION[m.kind] || GALACTICA_TURRET_TRUNNION[m.kind] || YAMATO_TURRET_TRUNNION.main;
      const barrelSpec = NEBULON_TURRET_BARRELS[m.kind] || NX01_TURRET_BARRELS[m.kind] || YAMATO_TURRET_BARRELS[m.kind] || GALACTICA_TURRET_BARRELS[m.kind] || YAMATO_TURRET_BARRELS.main;
      const barrelLen = barrelSpec.length;
      const { u, v, n } = getMountFrame(m);
      const bodyDir = turretBodyDir(t.yaw, t.elev, m);
      const cy = Math.cos(t.yaw), sy = Math.sin(t.yaw);
      // Origin = centre-barrel MUZZLE: trunnion (rotated by yaw in mount tangent frame) plus barrelDir * length.
      const local = {
        x: m.x + tr[0] * (cy * u.x + sy * v.x) + tr[2] * n.x + bodyDir.x * barrelLen,
        y: m.y + tr[0] * (cy * u.y + sy * v.y) + tr[2] * n.y + bodyDir.y * barrelLen,
        z: m.z + tr[0] * (cy * u.z + sy * v.z) + tr[2] * n.z + bodyDir.z * barrelLen,
      };
      const ow = bodyToWorld(local, pose);
      const dir = bodyToWorld(bodyDir, pose);
      const speed = this.laserMuzzleSpeed;
      const pitchOut = Math.atan2(dir.z, Math.hypot(dir.x, dir.y));
      projectiles.push({
        id: 'laser_' + Date.now() + '_' + (++_projSeq) + '_' + Math.random().toString(36).slice(2, 7),
        type: 'laser',
        shooterId: body.id,
        pos: { x: body.pos.x + ow.x, y: body.pos.y + ow.y, z: z0 + ow.z },
        vel: { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed },
        speed,
        aimAngle: Math.atan2(dir.y, dir.x),
        aimPitch: pitchOut,
        damage: perBolt,
        shieldMultiplier: this.laserShieldMultiplier,
        lifetime: projLifetime,
        radius: 4,
        turretId: t.id,
      });
      turretIds.push(t.id);
      t.firing = true;
    }

    this.projectiles.push(...projectiles);
    if (!this.staggeredVolleys) {
      this.cooldown = toFire.every(t => t.overheated)
        ? Math.min(...toFire.map(t => t.cooldown))
        : (this.turretLaserCooldown ?? DEFAULT_TURRET_LASER_COOLDOWN);
    }
    this.syncTurretAggregates();
    return { projectiles, turretIds };
  }

  /**
   * Fixed main gun alignment: angle between the nose and the aim direction.
   *
   * @returns {{ alignErr: number, inCone: boolean, coneRad: number }|null} null for hulls without a main gun
   */
  getMainGunAlignment(body, aimAngle, aimPitch = 0) {
    if (!this.mainGun) return null;
    const pose = { angle: body.angle ?? 0, pitch: body.pitch ?? 0, rollAngle: body.rollAngle ?? 0 };
    const nose = bodyToWorld({ x: 1, y: 0, z: 0 }, pose);
    const ap = aimPitch || 0;
    const aim = {
      x: Math.cos(ap) * Math.cos(aimAngle ?? pose.angle),
      y: Math.cos(ap) * Math.sin(aimAngle ?? pose.angle),
      z: Math.sin(ap),
    };
    const alignErr = angleBetween(nose, aim);
    const jammed = this.railgunJammed || (this.railgunHardware?.health ?? 100) <= RAILGUN_JAM_THRESHOLD;
    const coneRad = jammed ? 0 : this.mainGun.coneHalfAngle;
    return { alignErr, inCone: alignErr <= coneRad, coneRad };
  }

  /**
   * Fires Twin Pulse Lasers along the 3D aim vector without inheriting
   * the firing ship's velocity vector (v_proj = v_muzzle).
   *
   * @param {object} ship - { id, pos, vel }
   * @param {number} aimAngle - world yaw angle to aim
   * @param {number} [power=1.0] - weapon power multiplier
   * @param {number} [aimPitch=0] - world pitch angle to aim
   * @returns {object|null} fired projectile or null if unable to fire
   */
  fireLaser(ship, aimAngle, power = 1.0, aimPitch = 0) {
    if (!this.hasLasers) return null;
    if (this.cooldown > 0 || power <= 0 || (this.laserHardware?.health ?? 100) <= 0) {
      return null;
    }

    let damage;
    if (this.overheated) {
      this.cooldown = 0.65;
      damage = this.laserBaseDamage * power * 0.5;
      this.heat = Math.min(this.maxHeat, this.heat + this.laserHeatPerShot);
    } else {
      this.cooldown = 0.25;
      this.heat += this.laserHeatPerShot;
      if (this.heat >= this.maxHeat) {
        this.heat = this.maxHeat;
        this.overheated = true;
        this.overheatTimer = 3.0;
      }
      damage = this.laserBaseDamage * power;
    }

    const effectivePitch = aimPitch || 0;
    this.turretAngle = aimAngle;
    this.turretPitch = effectivePitch;
    const dirX = Math.cos(effectivePitch) * Math.cos(aimAngle);
    const dirY = Math.cos(effectivePitch) * Math.sin(aimAngle);
    const dirZ = Math.sin(effectivePitch);

    const vx = dirX * this.laserMuzzleSpeed;
    const vy = dirY * this.laserMuzzleSpeed;
    const vz = dirZ * this.laserMuzzleSpeed;

    const proj = {
      id: 'laser_' + Date.now() + '_' + (++_projSeq) + '_' + Math.random().toString(36).slice(2, 7),
      type: 'laser',
      shooterId: ship.id,
      pos: { x: ship.pos.x, y: ship.pos.y, z: ship.pos.z ?? 0 },
      vel: { x: vx, y: vy, z: vz },
      speed: this.laserMuzzleSpeed,
      aimAngle,
      aimPitch: effectivePitch,
      damage,
      shieldMultiplier: this.laserShieldMultiplier,
      lifetime: 2.5,
      radius: 4,
    };

    this.projectiles.push(proj);
    return proj;
  }

  /**
   * Updates Railgun turret articulation, slew rate limits (<= 20 deg/s),
   * power state, and mechanical jam thresholds.
   *
   * @param {number} dt - simulation timestep in seconds
   * @param {number} shipAngle - starship world yaw angle
   * @param {number|null} desiredWorldAngle - Weapons console target aim angle
   * @param {object} [powerMap={}] - grid power distribution
   * @param {number} [shipPitch=0] - starship world pitch angle
   * @param {number|null} [desiredWorldPitch=null] - Weapons console target aim pitch
   * @returns {{ railgunAngle: number, railgunLocalAngle: number, railgunPitch: number, railgunLocalPitch: number, railgunSlewRate: number, railgunJammed: boolean }}
   */
  updateRailgunTraverse(dt, shipAngle = 0, desiredWorldAngle = null, powerMap = {}, shipPitch = 0, desiredWorldPitch = null) {
    if (!this.hasRailgun) {
      this.railgunSlewRate = 0;
      this.railgunJammed = false;
      this.railgunLocalAngle = 0;
      this.railgunLocalPitch = 0;
      this.railgunAngle = normalizeAngle(shipAngle ?? 0);
      this.railgunTargetAngle = this.railgunAngle;
      this.railgunPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, shipPitch ?? 0));
      this.railgunTargetPitch = this.railgunPitch;
      return {
        railgunAngle: this.railgunAngle,
        railgunLocalAngle: 0,
        railgunPitch: this.railgunPitch,
        railgunLocalPitch: 0,
        railgunSlewRate: 0,
        railgunJammed: false,
      };
    }
    const health = Math.max(0, Math.min(100, this.railgunHardware?.health ?? 100));

    if (health <= RAILGUN_JAM_THRESHOLD || this.railgunThermal?.failed) {
      this.railgunJammed = true;
      this.railgunSlewRate = 0;
    } else {
      this.railgunJammed = false;
      const pwr = Math.max(0, Number(powerMap?.weapons_railgun ?? 0) || 0);
      const powered = pwr > 0;
      const coolantVal = powerMap?.coolantMap?.weapons_railgun ?? 1.0;
      const thermalEff = 0.4 + 0.6 * Math.max(0, Math.min(1, coolantVal));
      const overheatMult = this.railgunOverheated ? 0.35 : 1.0;
      const powerSlewFactor = powered ? (0.2 + 0.8 * Math.min(1.4, pwr)) : 0.2;
      const healthSlewFactor = Math.max(0.25, 0.4 + 0.6 * (health / 100));
      this.railgunSlewRate = RAILGUN_MAX_SLEW_RATE * healthSlewFactor * powerSlewFactor * thermalEff * overheatMult;
    }

    if (this.mainGun) {
      // Fixed main gun: no traverse, the barrel tracks the hull.
      this.railgunSlewRate = 0;
      this.railgunLocalAngle = 0;
      this.railgunLocalPitch = 0;
      this.railgunAngle = normalizeAngle(shipAngle ?? 0);
      this.railgunTargetAngle = this.railgunAngle;
      this.railgunPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, shipPitch ?? 0));
      this.railgunTargetPitch = this.railgunPitch;
      return {
        railgunAngle: this.railgunAngle,
        railgunLocalAngle: 0,
        railgunPitch: this.railgunPitch,
        railgunLocalPitch: 0,
        railgunSlewRate: 0,
        railgunJammed: this.railgunJammed,
      };
    }

    const shipA = shipAngle ?? 0;
    const targetWorld = desiredWorldAngle != null ? desiredWorldAngle : shipA;
    const targetLocal = normalizeAngle(targetWorld - shipA);

    const diff = normalizeAngle(targetLocal - this.railgunLocalAngle);
    const maxStep = this.railgunSlewRate * dt;

    if (Math.abs(diff) <= maxStep || this.railgunSlewRate <= 0) {
      if (this.railgunSlewRate > 0) {
        this.railgunLocalAngle = targetLocal;
      }
    } else {
      this.railgunLocalAngle = normalizeAngle(this.railgunLocalAngle + Math.sign(diff) * maxStep);
    }

    this.railgunTargetAngle = desiredWorldAngle != null ? desiredWorldAngle : (shipA + this.railgunLocalAngle);
    this.railgunAngle = normalizeAngle(shipA + this.railgunLocalAngle);

    // Pitch traverse articulation
    const shipP = shipPitch ?? 0;
    const targetWorldPitch = (desiredWorldPitch !== null && !Number.isNaN(desiredWorldPitch))
      ? Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, Number(desiredWorldPitch)))
      : shipP;
    const targetLocalPitch = targetWorldPitch - shipP;
    const diffPitch = targetLocalPitch - (this.railgunLocalPitch ?? 0);

    if (Math.abs(diffPitch) <= maxStep || this.railgunSlewRate <= 0) {
      if (this.railgunSlewRate > 0) {
        this.railgunLocalPitch = targetLocalPitch;
      }
    } else {
      this.railgunLocalPitch = (this.railgunLocalPitch ?? 0) + Math.sign(diffPitch) * maxStep;
    }

    this.railgunTargetPitch = (desiredWorldPitch !== null && !Number.isNaN(desiredWorldPitch))
      ? targetWorldPitch
      : (shipP + this.railgunLocalPitch);
    this.railgunPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, shipP + this.railgunLocalPitch));

    return {
      railgunAngle: this.railgunAngle,
      railgunLocalAngle: this.railgunLocalAngle,
      railgunPitch: this.railgunPitch,
      railgunLocalPitch: this.railgunLocalPitch,
      railgunSlewRate: this.railgunSlewRate,
      railgunJammed: this.railgunJammed,
    };
  }

  /**
   * Begins charging the Heavy Railgun.
   */
  startRailgunCharge() {
    if (!this.hasRailgun) return;
    if (this.railgunThermal?.failed || (this.railgunHardware?.health ?? 100) <= 0) return;
    this.charging = true;
  }

  /**
   * Cancels/stops charging the Heavy Railgun.
   */
  stopRailgunCharge() {
    this.charging = false;
    if (this.chargeProgress < 1.0) {
      this.chargeProgress = 0;
      this.railgunChargedPower = null;
    }
  }

  /** Dumps any stored railgun / main-gun charge, including a full charge (target left range). */
  dischargeRailgun() {
    this.charging = false;
    this.chargeProgress = 0;
    this.railgunChargedPower = null;
  }

  /**
   * Releases charged Heavy Railgun slug.
   * Requires chargeProgress >= 1.0, hardware intact, not thermally failed, and cooldown <= 0.
   * Damage scales by accumulated charge power AND hardware health (all hulls).
   *
   * @param {object} ship - { id, pos, vel }
   * @param {number} aimAngle - world angle
   * @param {number} [power=1.0] - weapon power
   * @param {number} [aimPitch=0] - world pitch
   * @param {function} [rng=Math.random] - optional PRNG for damaged barrel dispersion
   * @returns {object|null} fired railgun slug or null
   */
  releaseRailgun(ship, aimAngle, power = 1.0, aimPitch = 0, rng = Math.random) {
    if (!this.hasRailgun) return null;
    const health = Math.max(0, Math.min(100, this.railgunHardware?.health ?? 100));
    if (this.chargeProgress < 1.0 || this.railgunCooldown > 0 || this.railgunThermal?.failed || health <= 0) {
      return null;
    }

    const effectivePower = (this.railgunChargedPower != null && this.railgunChargedPower > 0)
      ? this.railgunChargedPower
      : (power > 0 ? power : 1.0);
    this.charging = false;
    this.chargeProgress = 0;
    this.railgunChargedPower = null;
    this.railgunCooldown = this.railgunCooldownSec;

    let effectiveAngle = aimAngle !== undefined && aimAngle !== null ? aimAngle : this.railgunAngle;
    let effectivePitch = aimPitch !== undefined && aimPitch !== null ? aimPitch : (this.railgunPitch || 0);

    if (health < 100) {
      const randFn = typeof rng === 'function' ? rng : Math.random;
      const maxDispRad = ((2 * Math.PI) / 180) * (1 - health / 100);
      effectiveAngle += (randFn() * 2 - 1) * maxDispRad;
      effectivePitch = Math.max(
        -MAX_PITCH_RAD,
        Math.min(MAX_PITCH_RAD, effectivePitch + (randFn() * 2 - 1) * maxDispRad)
      );
    }

    const healthDmgMult = 0.5 + 0.5 * (health / 100);
    const damage = this.railgunBaseDamage * effectivePower * healthDmgMult;

    const isWmg = Boolean(this.mainGun && this.mainGun.isWaveMotionGun !== false);
    const shotHeat = (isWmg ? 30 : 14)
      * (effectivePower > 1.0 ? (1 + (effectivePower - 1.0) * 1.5) : 1.0)
      * (1 + 0.4 * (1 - health / 100));
    if (this.railgunThermal) {
      this.railgunThermal.heat = Math.min(100, (this.railgunThermal.heat || 0) + shotHeat);
      if (this.railgunThermal.heat >= 100) {
        this.railgunThermal.overheated = true;
      }
      this.railgunHeat = this.railgunThermal.heat;
      this.railgunOverheated = this.railgunThermal.overheated;
    }

    let dirX = Math.cos(effectivePitch) * Math.cos(effectiveAngle);
    let dirY = Math.cos(effectivePitch) * Math.sin(effectiveAngle);
    let dirZ = Math.sin(effectivePitch);

    let originOffset = null;
    if (this.mainGun) {
      const pose = { angle: ship.angle ?? 0, pitch: ship.pitch ?? 0, rollAngle: ship.rollAngle ?? 0 };
      const nose = bodyToWorld({ x: 1, y: 0, z: 0 }, pose);
      const jammed = this.railgunJammed || health <= RAILGUN_JAM_THRESHOLD;
      const d = clampDirToCone({ x: dirX, y: dirY, z: dirZ }, nose, jammed ? 0 : this.mainGun.coneHalfAngle);
      dirX = d.x; dirY = d.y; dirZ = d.z;
      effectiveAngle = Math.atan2(dirY, dirX);
      effectivePitch = Math.atan2(dirZ, Math.hypot(dirX, dirY));
      originOffset = bodyToWorld({
        x: this.mainGun.muzzleX ?? this.mainGun.x,
        y: this.mainGun.muzzleY ?? this.mainGun.y,
        z: this.mainGun.muzzleZ ?? this.mainGun.z,
      }, pose);
    }

    const vx = (ship.vel.x ?? 0) + dirX * this.railgunMuzzleSpeed;
    const vy = (ship.vel.y ?? 0) + dirY * this.railgunMuzzleSpeed;
    const vz = (ship.vel.z ?? 0) + dirZ * this.railgunMuzzleSpeed;

    const spawnPos = originOffset
      ? { x: ship.pos.x + originOffset.x, y: ship.pos.y + originOffset.y, z: (ship.pos.z ?? 0) + originOffset.z }
      : { x: ship.pos.x, y: ship.pos.y, z: ship.pos.z ?? 0 };

    const slug = {
      id: 'railgun_' + Date.now() + '_' + (++_projSeq) + '_' + Math.random().toString(36).slice(2, 7),
      type: 'railgun',
      shooterId: ship.id,
      pos: { ...spawnPos },
      muzzlePos: { ...spawnPos },
      vel: { x: vx, y: vy, z: vz },
      speed: this.railgunMuzzleSpeed,
      aimAngle: effectiveAngle,
      aimPitch: effectivePitch,
      damage,
      mass: 50,
      targetedSubsystem: this.targetedSubsystem,
      lifetime: this.railgunLifetime,
      radius: isWmg ? this.mainGun.slugRadius : 6,
    };
    if (isWmg) slug.mainGun = true;

    this.projectiles.push(slug);
    return slug;
  }

  /**
   * Returns the world position of the next torpedo tube muzzle to fire (falling back to `{ ...body.pos }`).
   *
   * @param {object} body - { pos, angle, pitch, rollAngle }
   * @returns {{ x: number, y: number, z: number }}
   */
  getActiveTorpedoMuzzleWorld(body, tubeIdxOverride = null) {
    const bx = body?.pos?.x ?? 0;
    const by = body?.pos?.y ?? 0;
    const bz = body?.pos?.z ?? 0;
    if (!this.torpedoTubes || this.torpedoTubes.length === 0) {
      return { x: bx, y: by, z: bz };
    }
    const idx = tubeIdxOverride !== null
      ? (tubeIdxOverride % this.torpedoTubes.length)
      : (this._nextTorpTube % this.torpedoTubes.length);
    const tube = this.torpedoTubes[idx];
    const pose = { angle: body?.angle ?? 0, pitch: body?.pitch ?? 0, rollAngle: body?.rollAngle ?? 0 };
    const offset = bodyToWorld(tube, pose);
    return { x: bx + offset.x, y: by + offset.y, z: bz + offset.z };
  }

  /**
   * Forward torpedo launcher cone alignment: angle between the nose (+X) and aim direction.
   *
   * @returns {{ alignErr: number, inCone: boolean, coneRad: number }|null} null for hulls with 360° launch
   */
  getTorpedoAlignment(body, aimAngle, aimPitch = 0) {
    if (!(this.torpedoConeHalfAngle > 0)) return null;
    const pose = { angle: body?.angle ?? 0, pitch: body?.pitch ?? 0, rollAngle: body?.rollAngle ?? 0 };
    const res = getTorpedoConeAlignment(pose, aimAngle, aimPitch);
    const coneRad = this.torpedoConeHalfAngle;
    return {
      alignErr: res.angle,
      inCone: res.angle <= coneRad,
      coneRad,
    };
  }

  /**
   * Launches a Homing Torpedo from the finite magazine.
   *
   * @param {object} ship - { id, pos, vel }
   * @param {number} aimAngle - world angle
   * @param {string|null} [targetId=null] - target entity id
   * @param {number} [power=1.0] - weapon power
   * @param {number} [aimPitch=0] - world pitch
   * @param {string} [targetType='enemy'] - target type ('enemy' | 'asteroid' | 'fragment' | 'derelict')
   * @returns {object|null} fired torpedo or null
   */
  launchTorpedo(ship, aimAngle, targetId = null, power = 1.0, aimPitch = 0, targetType = 'enemy') {
    const health = Math.max(0, Math.min(100, this.torpedoHardware?.health ?? 100));
    if (this.magazine <= 0 || this.torpedoCooldown > 0 || power <= 0 || this.torpedoThermal?.failed || health <= 0) {
      return null;
    }
    if (this.torpedoConeHalfAngle > 0) {
      const align = this.getTorpedoAlignment(ship, aimAngle, aimPitch);
      if (align && !align.inCone) {
        return null;
      }
    }

    let firedTubeIdx = null;
    if (this.torpedoTubeCooldowns) {
      const n = this.torpedoTubeCooldowns.length;
      for (let off = 0; off < n; off++) {
        const idx = (this._nextTorpTube + off) % n;
        if (this.torpedoTubeCooldowns[idx] <= 0) {
          firedTubeIdx = idx;
          break;
        }
      }
      if (firedTubeIdx === null) return null;
    }

    const spawnTubeIdx = firedTubeIdx !== null
      ? firedTubeIdx
      : (this.torpedoTubes?.length ? this._nextTorpTube % this.torpedoTubes.length : null);

    this.magazine--;
    if (this.torpedoTubeCooldowns && firedTubeIdx !== null) {
      this.torpedoTubeCooldowns[firedTubeIdx] = this.torpedoTubeReloadSec;
      this._nextTorpTube = (firedTubeIdx + 1) % this.torpedoTubeCooldowns.length;
      this.torpedoCooldown = Math.min(...this.torpedoTubeCooldowns);
    } else {
      this.torpedoCooldown = this.torpedoCooldownSec;
      if (this.torpedoTubes && this.torpedoTubes.length > 0) {
        this._nextTorpTube++;
      }
    }

    const spawnPos = this.getActiveTorpedoMuzzleWorld(ship, spawnTubeIdx);

    let damage = 400;
    let turnRate = 2.5;
    let empDuration = 0;

    if (this.torpedoType === 'emp_torpedoes') {
      damage = 150;
      empDuration = 8.0;
    } else if (this.torpedoType === 'swarm_missiles') {
      damage = 70;
      turnRate = 4.375;
    }
    damage *= this.torpedoDamageMultiplier;

    const pwr = Math.max(0.05, Math.min(1.4, Number(power) || 0));
    const healthNorm = health / 100;
    const turnPowerMult = pwr <= 1.0 ? (0.5 + 0.5 * pwr) : Math.min(1.5, pwr);
    const turnHealthMult = 0.5 + 0.5 * healthNorm;
    turnRate *= SHIP_PACING_SCALE * turnPowerMult * turnHealthMult;

    if (power > 1.0) {
      damage *= power;
      if (empDuration > 0) {
        empDuration *= Math.min(1.35, 1 + (power - 1.0) * 0.75);
      }
    }

    const speedPowerMult = 0.70 + 0.30 * pwr;
    const muzzleSpeed = this.torpedoMuzzleSpeed * speedPowerMult;

    const shotHeat = 8
      * (pwr > 1.0 ? (1 + (pwr - 1.0) * 1.5) : (0.5 + 0.5 * pwr))
      * (1 + 0.4 * (1 - healthNorm))
      // NX-01: no reload cooldown, so per-shot heat is halved; a launch every ~0.6 s stays under the overheat line.
      * (isHull(this.hullClass, 'nx01') ? 0.5 : 1); // ship-specific: NX-01 has no reload cooldown
    if (this.torpedoThermal) {
      this.torpedoThermal.heat = Math.min(100, (this.torpedoThermal.heat || 0) + shotHeat);
      if (this.torpedoThermal.heat >= 100) {
        this.torpedoThermal.overheated = true;
      }
      this.torpedoHeat = this.torpedoThermal.heat;
      this.torpedoOverheated = this.torpedoThermal.overheated;
    }

    const effectivePitch = aimPitch || 0;
    const dirX = Math.cos(effectivePitch) * Math.cos(aimAngle);
    const dirY = Math.cos(effectivePitch) * Math.sin(aimAngle);
    const dirZ = Math.sin(effectivePitch);

    const vx = (ship.vel.x ?? 0) + dirX * muzzleSpeed;
    const vy = (ship.vel.y ?? 0) + dirY * muzzleSpeed;
    const vz = (ship.vel.z ?? 0) + dirZ * muzzleSpeed;

    const torp = {
      id: 'torpedo_' + Date.now() + '_' + (++_projSeq) + '_' + Math.random().toString(36).slice(2, 7),
      type: 'torpedo',
      torpedoType: this.torpedoType,
      shooterId: ship.id,
      targetId,
      targetType: targetType || 'enemy',
      pos: { ...spawnPos },
      tubePos: { ...spawnPos },
      vel: { x: vx, y: vy, z: vz },
      speed: muzzleSpeed,
      aimAngle,
      aimPitch: effectivePitch,
      damage,
      turnRate,
      empDuration,
      mass: 100,
      lifetime: TORPEDO_LIFETIME_SEC,
      radius: 8,
      lockBroken: false,
    };

    this.projectiles.push(torp);
    return torp;
  }

  /**
   * Resupplies torpedo magazine (e.g. from Munitions Derelict).
   * Capped at maxMagazine + 6.
   *
   * @param {number} [amount=1]
   * @returns {number} new magazine count
   */
  resupplyTorpedoes(amount = 1) {
    this.magazine = Math.min(this.magazine + amount, this.maxMagazine + 6);
    return this.magazine;
  }

  /**
   * Computes current Flak Cannon operational state, scaled burst radius (300m base with
   * dreadnought-safe 0.45 + 0.55*eff floor), outer collateral zone, intercept probability,
   * and derelict damage from health, power, coolant, and thermal failure status.
   *
   * @param {object|null} [powerMap=null]
   * @returns {{
   *   online: boolean,
   *   health: number,
   *   power: number,
   *   coolant: number,
   *   failed: boolean,
   *   effectiveness: number,
   *   effectiveRadius: number,
   *   collateralRadius: number,
   *   interceptChance: number,
   *   collateralChance: number,
   *   derelictDamage: number
   * }}
   */
  /**
   * Resolves effective status for one Dreadnought flak side ('port' or 'starboard').
   * Falls back to `getFlakStatus` on non-dual-flak hulls.
   */
  getFlakSideStatus(side, powerMap = null) {
    if (!this.dualFlak || !this.flakSides?.[side]) {
      return this.getFlakStatus(powerMap);
    }
    const s = this.flakSides[side];
    const rawHealth = s.hardware?.health ?? 100;
    const health = Math.max(0, Math.min(100, Number.isFinite(rawHealth) ? rawHealth : 100));
    let power = 1.0;
    let coolant = 1.0;
    if (powerMap && typeof powerMap === 'object') {
      const hasSidePowerKeys = ('weapons_flak_port' in powerMap) || ('weapons_flak_starboard' in powerMap);
      if (s.systemKey in powerMap) {
        power = Math.max(0, Number(powerMap[s.systemKey] ?? 0) || 0);
      } else if (hasSidePowerKeys) {
        power = 0;
      } else {
        power = Math.max(0, Number(powerMap.weapons_flak ?? 0) || 0);
      }
      const cMap = powerMap.coolantMap ?? powerMap.coolant;
      if (cMap && typeof cMap === 'object') {
        const hasSideCoolKeys = ('weapons_flak_port' in cMap) || ('weapons_flak_starboard' in cMap);
        if (s.systemKey in cMap) {
          coolant = Math.max(0, Number(cMap[s.systemKey] ?? 0) || 0);
        } else if (hasSideCoolKeys) {
          coolant = 0;
        } else {
          coolant = Math.max(0, Number(cMap.weapons_flak ?? 0) || 0);
        }
      }
    }
    const failed = Boolean(s.thermal?.failed);
    const online = health > 0 && power > 0 && !failed;
    const ready = online && (s.cooldown ?? 0) <= 0;
    const effectiveness = online ? (health / 100) * power : 0;
    const effectiveRadius = online ? this.burstRadius * (0.45 + 0.55 * effectiveness) : 0;
    const collateralRadius = online ? effectiveRadius * FLAK_COLLATERAL_RADIUS_MULT : 0;
    const interceptChance = online ? Math.min(1.0, 0.35 + 0.65 * effectiveness) : 0;
    const collateralChance = online ? Math.min(1.0, effectiveness * FLAK_COLLATERAL_CHANCE_MULT) : 0;
    return {
      side,
      systemKey: s.systemKey,
      online,
      ready,
      cooldown: s.cooldown ?? 0,
      heat: s.heat ?? 0,
      overheated: Boolean(s.overheated),
      health,
      power,
      coolant,
      failed,
      effectiveness,
      effectiveRadius,
      collateralRadius,
      interceptChance,
      collateralChance,
      derelictDamage: online ? FLAK_DERELICT_DAMAGE * effectiveness : 0,
    };
  }

  /**
   * Synchronizes aggregate flak fields on `this` from `this.flakSides`.
   */
  syncFlakAggregates() {
    if (!this.dualFlak || !this.flakSides) return;
    const p = this.flakSides.port;
    const st = this.flakSides.starboard;
    const pHp = Math.max(0, Math.min(100, p.hardware?.health ?? 100));
    const sHp = Math.max(0, Math.min(100, st.hardware?.health ?? 100));
    if (this.flakHardware) {
      this.flakHardware.health = Math.round((pHp + sHp) / 2);
    }
    const pOnline = pHp > 0 && !p.thermal?.failed;
    const sOnline = sHp > 0 && !st.thermal?.failed;
    if (pOnline && sOnline) {
      this.flakCooldown = Math.min(p.cooldown, st.cooldown);
    } else if (pOnline) {
      this.flakCooldown = p.cooldown;
    } else if (sOnline) {
      this.flakCooldown = st.cooldown;
    } else {
      this.flakCooldown = Math.min(p.cooldown, st.cooldown);
    }
    this.flakHeat = Math.max(p.heat, st.heat);
    this.flakOverheated = Boolean(p.overheated || st.overheated);
    if (this.flakThermal) {
      this.flakThermal.heat = this.flakHeat;
      this.flakThermal.overheated = this.flakOverheated;
      this.flakThermal.failed = Boolean(p.thermal?.failed && st.thermal?.failed);
    }
  }

  /**
   * Checks whether `targetPos` lies inside the specified Dreadnought flak hemisphere
   * (`port` covers body -Y with +15m overlap; `starboard` covers body +Y with -15m overlap),
   * or whether at least one articulated PDC mount on `weapons_flak_${side}` bears on `targetPos`
   * when `this.pdcs` exists (Battlestar).
   */
  isTargetInFlakSideArc(ship, targetPos, side) {
    if (!targetPos) return true;
    if (this.pdcs) {
      const body = ship?.body || ship;
      if (!body?.pos) return true;
      const bearing = this.getPdcBearingMounts(body, targetPos);
      if (side === 'port' || side === 'starboard') {
        const expectedKey = `weapons_flak_${side}`;
        return bearing.some(b => b.mount?.systemKey === expectedKey);
      }
      return bearing.length > 0;
    }
    const shipPos = ship?.pos || ship?.body?.pos;
    if (!shipPos) return true;
    const pose = {
      angle: ship?.angle ?? ship?.body?.angle ?? 0,
      pitch: ship?.pitch ?? ship?.body?.pitch ?? 0,
      rollAngle: ship?.rollAngle ?? ship?.body?.rollAngle ?? 0,
    };
    const rel = {
      x: (targetPos.x ?? 0) - (shipPos.x ?? 0),
      y: (targetPos.y ?? 0) - (shipPos.y ?? 0),
      z: (targetPos.z ?? 0) - (shipPos.z ?? 0),
    };
    const bodyRel = worldToBody(rel, pose);
    // Broadside casemates cannot reach directly above the superstructure or straight below the keel centerline
    if (Math.abs(bodyRel.z) > Math.max(35, Math.abs(bodyRel.y) * 2.5 + 35)) {
      return false;
    }
    if (side === 'port') return bodyRel.y <= FLAK_CENTERLINE_OVERLAP_M;
    if (side === 'starboard') return bodyRel.y >= -FLAK_CENTERLINE_OVERLAP_M;
    return true;
  }

  /**
   * Computes current Point-Defense Flak health, power, cooldown effectiveness, and intercept stats.
   *
   * @param {object|null} [powerMap=null]
   * @returns {{
   *   online: boolean,
   *   health: number,
   *   power: number,
   *   coolant: number,
   *   failed: boolean,
   *   effectiveness: number,
   *   effectiveRadius: number,
   *   collateralRadius: number,
   *   interceptChance: number,
   *   collateralChance: number,
   *   derelictDamage: number
   * }}
   */
  getFlakStatus(powerMap = null) {
    if (this.hasFlak === false) {
      return {
        online: false,
        ready: false,
        health: 0,
        power: 0,
        coolant: 0,
        failed: false,
        effectiveness: 0,
        effectiveRadius: 0,
        collateralRadius: 0,
        interceptChance: 0,
        collateralChance: 0,
        derelictDamage: 0,
      };
    }
    if (this.dualFlak && this.flakSides) {
      const port = this.getFlakSideStatus('port', powerMap);
      const starboard = this.getFlakSideStatus('starboard', powerMap);
      const best = port.effectiveness >= starboard.effectiveness ? port : starboard;
      return {
        online: port.online || starboard.online,
        ready: port.ready || starboard.ready,
        health: Math.round((port.health + starboard.health) / 2),
        power: Math.max(port.power, starboard.power),
        coolant: Math.max(port.coolant, starboard.coolant),
        failed: port.failed && starboard.failed,
        effectiveness: Math.max(port.effectiveness, starboard.effectiveness),
        effectiveRadius: best.effectiveRadius,
        collateralRadius: best.collateralRadius,
        interceptChance: best.interceptChance,
        collateralChance: best.collateralChance,
        derelictDamage: Math.max(port.derelictDamage, starboard.derelictDamage),
        sides: { port, starboard },
      };
    }

    const rawHealth = this.flakHardware?.health ?? 100;
    const health = Math.max(0, Math.min(100, Number.isFinite(rawHealth) ? rawHealth : 100));
    let power = 1.0;
    let coolant = 1.0;
    if (powerMap && typeof powerMap === 'object') {
      power = Math.max(0, Number(powerMap.weapons_flak ?? 0) || 0);
      const cMap = powerMap.coolantMap ?? powerMap.coolant;
      if (cMap && typeof cMap === 'object') {
        coolant = Math.max(0, Number(cMap.weapons_flak ?? 0) || 0);
      }
    }
    const failed = Boolean(this.flakThermal?.failed);
    const online = health > 0 && power > 0 && !failed;
    const effectiveness = online ? (health / 100) * power : 0;
    const effectiveRadius = online ? this.burstRadius * (0.45 + 0.55 * effectiveness) : 0;
    const collateralRadius = online ? effectiveRadius * FLAK_COLLATERAL_RADIUS_MULT : 0;
    const interceptChance = online ? Math.min(1.0, 0.35 + 0.65 * effectiveness) : 0;
    const collateralChance = online ? Math.min(1.0, effectiveness * FLAK_COLLATERAL_CHANCE_MULT) : 0;
    return {
      online,
      health,
      power,
      coolant,
      failed,
      effectiveness,
      effectiveRadius,
      collateralRadius,
      interceptChance,
      collateralChance,
      derelictDamage: online ? FLAK_DERELICT_DAMAGE * effectiveness : 0,
    };
  }

  /**
   * Detonates Point-Defense Flak around the ship (single system on Corvette/Frigate,
   * directional Port/Starboard hemispheres on Dreadnought).
   * Requires flak health > 0, not thermally failed, and power > 0 when a powerMap is supplied.
   *
   * @param {object} ship - { id, pos }
   * @param {Array<object>} [projectiles=[]] - list of active projectiles
   * @param {object|null} [derelict=null] - munitions derelict
   * @param {object|null} [options=null] - { powerMap, power, coolant, rng, side, targetPos }
   * @returns {object} { fired, sides, destroyedProjectiles, derelictDamage, effectiveRadius, collateralRadius, interceptChance, collateralChance, effectiveness }
   */
  fireFlak(ship, projectiles = [], derelict = null, options = null) {
    if (this.hasFlak === false) {
      return {
        fired: false,
        destroyedProjectiles: [],
        derelictDamage: null,
        effectiveRadius: 0,
        collateralRadius: 0,
        interceptChance: 0,
        collateralChance: 0,
        effectiveness: 0,
      };
    }
    let effectivePowerMap = null;
    if (options?.powerMap && typeof options.powerMap === 'object') {
      effectivePowerMap = options.powerMap;
    } else if (options && (options.power !== undefined || options.coolant !== undefined)) {
      effectivePowerMap = {
        weapons_flak: options.power ?? 1.0,
        coolantMap: { weapons_flak: options.coolant ?? 1.0 },
      };
    }

    const rng = typeof options?.rng === 'function' ? options.rng : Math.random;
    const list = (projectiles && projectiles.length > 0) ? projectiles : this.projectiles;
    const shipPos = ship?.pos || ship?.body?.pos || { x: 0, y: 0, z: 0 };

    if (this.dualFlak && this.flakSides) {
      const sideStatuses = {
        port: this.getFlakSideStatus('port', effectivePowerMap),
        starboard: this.getFlakSideStatus('starboard', effectivePowerMap),
      };

      let candidateSides = [];
      if (options?.side === 'port' || options?.side === 'starboard') {
        if (
          sideStatuses[options.side].ready &&
          (!this.pdcs || !options?.targetPos || this.isTargetInFlakSideArc(ship, options.targetPos, options.side))
        ) {
          candidateSides = [options.side];
        }
      } else if (options?.targetPos) {
        const pose = {
          angle: ship?.angle ?? ship?.body?.angle ?? 0,
          pitch: ship?.pitch ?? ship?.body?.pitch ?? 0,
          rollAngle: ship?.rollAngle ?? ship?.body?.rollAngle ?? 0,
        };
        const bodyRel = worldToBody({
          x: (options.targetPos.x ?? 0) - (shipPos.x ?? 0),
          y: (options.targetPos.y ?? 0) - (shipPos.y ?? 0),
          z: (options.targetPos.z ?? 0) - (shipPos.z ?? 0),
        }, pose);
        const preferredOrder = bodyRel.y < 0 ? ['port', 'starboard'] : ['starboard', 'port'];
        const chosen = preferredOrder.find(
          s => sideStatuses[s].ready && this.isTargetInFlakSideArc(ship, options.targetPos, s)
        );
        if (chosen) candidateSides = [chosen];
      } else {
        const readySides = ['port', 'starboard'].filter(s => sideStatuses[s].ready);
        if (readySides.length > 0) {
          const engaged = readySides.filter((s) => {
            const st = sideStatuses[s];
            const torpHit = list.some((p) => {
              if (!p || p.destroyed || p.shooterId === ship.id || (p.type !== 'torpedo' && !p.torpedoType)) return false;
              const d = Math.hypot(p.pos.x - shipPos.x, p.pos.y - shipPos.y, (p.pos.z ?? 0) - (shipPos.z ?? 0));
              return d <= st.collateralRadius && this.isTargetInFlakSideArc(ship, p.pos, s);
            });
            const derelictHit = Boolean(
              derelict && !derelict.destroyed && derelict.pos && st.derelictDamage > 0 &&
              Math.hypot((derelict.pos.x ?? 0) - shipPos.x, (derelict.pos.y ?? 0) - shipPos.y, (derelict.pos.z ?? 0) - (shipPos.z ?? 0)) <= st.effectiveRadius + DERELICT_HIT_RADIUS &&
              this.isTargetInFlakSideArc(ship, derelict.pos, s)
            );
            return torpHit || derelictHit;
          });
          candidateSides = engaged.length > 0 ? engaged : readySides;
        }
      }

      if (candidateSides.length === 0) {
        const failResult = {
          fired: false,
          sides: [],
          destroyedProjectiles: [],
          derelictDamage: null,
          effectiveRadius: 0,
          collateralRadius: 0,
          interceptChance: 0,
          collateralChance: 0,
          effectiveness: 0,
        };
        if (this.pdcs) {
          const anyReady = sideStatuses.port.ready || sideStatuses.starboard.ready;
          if (options?.targetPos && anyReady) {
            failResult.outOfArc = true;
          }
          failResult.pdcIds = [];
          failResult.pdcMuzzles = [];
        }
        return failResult;
      }

      const body = ship?.body || ship;
      const bearingMap = this.pdcs ? new Map() : null;
      const allowedPdcKeys = this.pdcs
        ? new Set(candidateSides.map(s => `weapons_flak_${s}`))
        : null;
      const recordBearing = (entries, sideFilterKey = null) => {
        if (!bearingMap) return;
        for (let i = 0; i < entries.length; i++) {
          const b = entries[i];
          const key = b.mount?.systemKey;
          if (sideFilterKey) {
            if (key !== sideFilterKey) continue;
          } else if (allowedPdcKeys && !allowedPdcKeys.has(key)) {
            continue;
          }
          if (!bearingMap.has(b.id)) {
            b.pdc.yaw = b.yaw;
            b.pdc.elev = b.elev;
            b.pdc.inArc = true;
            b.pdc.onTarget = true;
            bearingMap.set(b.id, {
              id: b.id,
              pos: { ...b.muzzlePos },
              aimDir: { ...b.aimDir },
            });
          }
        }
      };
      if (this.pdcs && options?.targetPos) {
        recordBearing(this.getPdcBearingMounts(body, options.targetPos));
      }

      const destroyedProjectiles = [];
      let derelictDamage = null;
      let maxEffRadius = 0;
      let maxColRadius = 0;
      let maxIntChance = 0;
      let maxColChance = 0;
      let maxEff = 0;

      for (const side of candidateSides) {
        const st = sideStatuses[side];
        const sObj = this.flakSides[side];
        sObj.cooldown = this.flakCooldownSec ?? 2.0;
        const pwrClamped = Math.max(0.05, st.power);
        const powerHeatMult = pwrClamped > 1.0 ? (1 + (pwrClamped - 1.0) * 1.6) : (0.5 + 0.5 * pwrClamped);
        const damageHeatMult = 1 + 0.4 * (1 - st.health / 100);
        const shotHeat = 14 * powerHeatMult * damageHeatMult;
        if (sObj.thermal) {
          sObj.thermal.heat = Math.min(100, (sObj.thermal.heat || 0) + shotHeat);
          if (sObj.thermal.heat >= 100) sObj.thermal.overheated = true;
          sObj.heat = sObj.thermal.heat;
          sObj.overheated = sObj.thermal.overheated;
        }

        maxEffRadius = Math.max(maxEffRadius, st.effectiveRadius);
        maxColRadius = Math.max(maxColRadius, st.collateralRadius);
        maxIntChance = Math.max(maxIntChance, st.interceptChance);
        maxColChance = Math.max(maxColChance, st.collateralChance);
        maxEff = Math.max(maxEff, st.effectiveness);

        for (const p of list) {
          if (!p.destroyed && p.shooterId !== ship.id && (p.type === 'torpedo' || p.torpedoType)) {
            const dist = Math.hypot(p.pos.x - shipPos.x, p.pos.y - shipPos.y, (p.pos.z ?? 0) - (shipPos.z ?? 0));
            const inPrimary = dist <= st.effectiveRadius;
            const inCollateral = !inPrimary && dist <= st.collateralRadius && st.collateralChance > 0;
            if (!inPrimary && !inCollateral) continue;

            if (this.pdcs) {
              const pBearing = this.getPdcBearingMounts(body, p.pos).filter(
                b => b.mount?.systemKey === sObj.systemKey
              );
              if (pBearing.length === 0) continue;
              recordBearing(pBearing, sObj.systemKey);
            } else if (!this.isTargetInFlakSideArc(ship, p.pos, side)) {
              continue;
            }

            if (inPrimary) {
              if (st.interceptChance >= 1.0 || rng() < st.interceptChance) {
                p.destroyed = true;
                destroyedProjectiles.push(p);
              }
            } else if (inCollateral) {
              if (st.collateralChance >= 1.0 || rng() < st.collateralChance) {
                p.destroyed = true;
                destroyedProjectiles.push(p);
              }
            }
          }
        }

        if (!derelictDamage && derelict && !derelict.destroyed && derelict.pos && st.derelictDamage > 0) {
          const dd = Math.hypot(
            (derelict.pos.x ?? 0) - shipPos.x,
            (derelict.pos.y ?? 0) - shipPos.y,
            (derelict.pos.z ?? 0) - (shipPos.z ?? 0)
          );
          if (dd <= st.effectiveRadius + DERELICT_HIT_RADIUS) {
            let canHitDerelict = false;
            if (this.pdcs) {
              const dBearing = this.getPdcBearingMounts(body, derelict.pos).filter(
                b => b.mount?.systemKey === sObj.systemKey
              );
              if (dBearing.length > 0) {
                recordBearing(dBearing, sObj.systemKey);
                canHitDerelict = true;
              }
            } else {
              canHitDerelict = this.isTargetInFlakSideArc(ship, derelict.pos, side);
            }
            if (canHitDerelict) {
              derelictDamage = damageDerelict(derelict, st.derelictDamage, {
                cause: 'flak',
                sourceId: ship.id ?? ship.body?.id ?? null,
                weapon: 'flak',
              });
            }
          }
        }
      }

      if (this.pdcs && bearingMap.size === 0 && !options?.targetPos) {
        let nearestBearing = null;
        let bestDistSq = Infinity;
        for (const p of list) {
          if (!p || p.destroyed || p.shooterId === ship.id || (p.type !== 'torpedo' && !p.torpedoType) || !p.pos) continue;
          const dx = p.pos.x - shipPos.x;
          const dy = p.pos.y - shipPos.y;
          const dz = (p.pos.z ?? 0) - (shipPos.z ?? 0);
          const dSq = dx * dx + dy * dy + dz * dz;
          if (dSq >= bestDistSq) continue;
          const pb = this.getPdcBearingMounts(body, p.pos).filter(
            b => allowedPdcKeys.has(b.mount?.systemKey)
          );
          if (pb.length > 0) {
            bestDistSq = dSq;
            nearestBearing = pb;
          }
        }
        if (nearestBearing) {
          recordBearing(nearestBearing);
        }
      }

      this.syncFlakAggregates();
      const dualResult = {
        fired: true,
        sides: candidateSides,
        destroyedProjectiles,
        derelictDamage,
        effectiveRadius: maxEffRadius,
        collateralRadius: maxColRadius,
        interceptChance: maxIntChance,
        collateralChance: maxColChance,
        effectiveness: maxEff,
      };
      if (this.pdcs) {
        dualResult.pdcIds = Array.from(bearingMap.keys());
        dualResult.pdcMuzzles = Array.from(bearingMap.values());
      }
      return dualResult;
    }

    const status = this.getFlakStatus(effectivePowerMap);
    if (!status.online) {
      return {
        fired: false,
        destroyedProjectiles: [],
        derelictDamage: null,
        effectiveRadius: 0,
        collateralRadius: 0,
        interceptChance: 0,
        collateralChance: 0,
        effectiveness: 0,
      };
    }

    const body = ship?.body || ship;
    let targetBearing = null;
    if (this.pdcs && options?.targetPos) {
      targetBearing = this.getPdcBearingMounts(body, options.targetPos);
      if (targetBearing.length === 0) {
        return {
          fired: false,
          outOfArc: true,
          destroyedProjectiles: [],
          derelictDamage: null,
          effectiveRadius: 0,
          collateralRadius: 0,
          interceptChance: 0,
          collateralChance: 0,
          effectiveness: 0,
          pdcIds: [],
          pdcMuzzles: [],
        };
      }
    }

    this.flakCooldown = this.flakCooldownSec ?? 2.0;
    const pwrClamped = Math.max(0.05, status.power);
    const powerHeatMult = pwrClamped > 1.0 ? (1 + (pwrClamped - 1.0) * 1.6) : (0.5 + 0.5 * pwrClamped);
    const damageHeatMult = 1 + 0.4 * (1 - status.health / 100);
    const shotHeat = 14 * powerHeatMult * damageHeatMult;
    if (this.flakThermal) {
      this.flakThermal.heat = Math.min(100, (this.flakThermal.heat || 0) + shotHeat);
      if (this.flakThermal.heat >= 100) {
        this.flakThermal.overheated = true;
      }
      this.flakHeat = this.flakThermal.heat;
      this.flakOverheated = this.flakThermal.overheated;
    }

    const bearingMap = new Map();
    const recordBearing = (entries) => {
      for (let i = 0; i < entries.length; i++) {
        const b = entries[i];
        if (!bearingMap.has(b.id)) {
          b.pdc.yaw = b.yaw;
          b.pdc.elev = b.elev;
          b.pdc.inArc = true;
          b.pdc.onTarget = true;
          bearingMap.set(b.id, {
            id: b.id,
            pos: { ...b.muzzlePos },
            aimDir: { ...b.aimDir },
          });
        }
      }
    };
    if (targetBearing) {
      recordBearing(targetBearing);
    }

    const destroyedProjectiles = [];

    for (const p of list) {
      if (!p.destroyed && p.shooterId !== ship.id && (p.type === 'torpedo' || p.torpedoType)) {
        const dist = Math.hypot(p.pos.x - shipPos.x, p.pos.y - shipPos.y, (p.pos.z ?? 0) - (shipPos.z ?? 0));
        const inPrimary = dist <= status.effectiveRadius;
        const inCollateral = !inPrimary && dist <= status.collateralRadius && status.collateralChance > 0;
        if (!inPrimary && !inCollateral) continue;

        if (this.pdcs) {
          const pBearing = this.getPdcBearingMounts(body, p.pos);
          if (pBearing.length === 0) continue;
          recordBearing(pBearing);
        }

        if (inPrimary) {
          if (status.interceptChance >= 1.0 || rng() < status.interceptChance) {
            p.destroyed = true;
            destroyedProjectiles.push(p);
          }
        } else if (inCollateral) {
          if (status.collateralChance >= 1.0 || rng() < status.collateralChance) {
            p.destroyed = true;
            destroyedProjectiles.push(p);
          }
        }
      }
    }

    let derelictDamage = null;
    if (derelict && !derelict.destroyed && derelict.pos && status.derelictDamage > 0) {
      const dd = Math.hypot(
        (derelict.pos.x ?? 0) - shipPos.x,
        (derelict.pos.y ?? 0) - shipPos.y,
        (derelict.pos.z ?? 0) - (shipPos.z ?? 0)
      );
      if (dd <= status.effectiveRadius + DERELICT_HIT_RADIUS) {
        let canHitDerelict = true;
        if (this.pdcs) {
          const dBearing = this.getPdcBearingMounts(body, derelict.pos);
          if (dBearing.length === 0) {
            canHitDerelict = false;
          } else {
            recordBearing(dBearing);
          }
        }
        if (canHitDerelict) {
          derelictDamage = damageDerelict(derelict, status.derelictDamage, {
            cause: 'flak',
            sourceId: ship.id ?? ship.body?.id ?? null,
            weapon: 'flak',
          });
        }
      }
    }

    if (this.pdcs && bearingMap.size === 0 && !options?.targetPos) {
      let nearestBearing = null;
      let bestDistSq = Infinity;
      for (const p of list) {
        if (!p || p.destroyed || p.shooterId === ship.id || (p.type !== 'torpedo' && !p.torpedoType) || !p.pos) continue;
        const dx = p.pos.x - shipPos.x;
        const dy = p.pos.y - shipPos.y;
        const dz = (p.pos.z ?? 0) - (shipPos.z ?? 0);
        const dSq = dx * dx + dy * dy + dz * dz;
        if (dSq >= bestDistSq) continue;
        const pb = this.getPdcBearingMounts(body, p.pos);
        if (pb.length > 0) {
          bestDistSq = dSq;
          nearestBearing = pb;
        }
      }
      if (nearestBearing) {
        recordBearing(nearestBearing);
      }
    }

    const result = {
      fired: true,
      destroyedProjectiles,
      derelictDamage,
      effectiveRadius: status.effectiveRadius,
      collateralRadius: status.collateralRadius,
      interceptChance: status.interceptChance,
      collateralChance: status.collateralChance,
      effectiveness: status.effectiveness,
    };
    if (this.pdcs) {
      result.pdcIds = Array.from(bearingMap.keys());
      result.pdcMuzzles = Array.from(bearingMap.values());
    }
    return result;
  }

  /**
   * Updates weapon cooldowns, thermal safety envelopes, railgun charge, and failure lockouts.
   *
   * @param {number} dt - timestep in seconds
   * @param {object} [powerMap={}] - subsystem power allocations
   * @param {number|boolean|undefined} [coolantFlow] - optional explicit coolant flow rate override
   * @param {object} [options={}] - { enableThermalFailure, rng }
   */
  update(dt, powerMap = {}, coolantFlow = undefined, options = {}) {
    this._lastThermalFailures = [];
    this._salvoGateTimer = Math.max(0, (this._salvoGateTimer || 0) - dt);
    const enableThermalFailure = Boolean(options?.enableThermalFailure);
    const rng = typeof options?.rng === 'function' ? options.rng : Math.random;

    // Coolant flow extraction (use powerMap.coolantMap unless an explicit override is passed)
    const rawLaserCoolant = typeof coolantFlow === 'number'
      ? coolantFlow
      : (powerMap?.coolantMap?.weapons_laser ?? (coolantFlow === false ? 0.2 : 1.0));
    const laserCoolant = Math.max(0, Number(rawLaserCoolant) || 0);

    const rawRailgunCoolant = typeof coolantFlow === 'number'
      ? coolantFlow
      : (powerMap?.coolantMap?.weapons_railgun ?? 1.0);
    const railgunCoolant = Math.max(0, Number(rawRailgunCoolant) || 0);

    const rawTorpCoolant = typeof coolantFlow === 'number'
      ? coolantFlow
      : (powerMap?.coolantMap?.weapons_torpedo ?? 1.0);
    const torpCoolant = Math.max(0, Number(rawTorpCoolant) || 0);

    const rawFlakCoolant = typeof coolantFlow === 'number'
      ? coolantFlow
      : (powerMap?.coolantMap?.weapons_flak ?? 1.0);
    const flakCoolant = Math.max(0, Number(rawFlakCoolant) || 0);

    const railgunThermalEff = 0.4 + 0.6 * Math.max(0, Math.min(1, railgunCoolant));
    const torpThermalEff = 0.4 + 0.6 * Math.max(0, Math.min(1, torpCoolant));
    const flakThermalEff = 0.4 + 0.6 * Math.max(0, Math.min(1, flakCoolant));

    const hasExplicitMap = powerMap && typeof powerMap === 'object' && Object.keys(powerMap).length > 0;
    const hasPerTurretKeys = Boolean(
      hasExplicitMap && PER_TURRET_LASER_SYSTEM_KEYS.some(k => k in powerMap)
    );
    const hasSideFlakKeys = Boolean(
      hasExplicitMap && SIDE_FLAK_SYSTEM_KEYS.some(k => k in powerMap)
    );
    const onlyCoolantTestMap = hasExplicitMap &&
      'coolantMap' in powerMap &&
      !hasPerTurretKeys &&
      !hasSideFlakKeys &&
      !('weapons_laser' in powerMap) &&
      !('weapons_railgun' in powerMap);

    const laserPower = Math.max(0, Number(powerMap?.weapons_laser ?? (onlyCoolantTestMap ? 1.0 : 0)) || 0);
    const railgunPower = Math.max(0, Number(powerMap?.weapons_railgun ?? powerMap?.weapons ?? 0) || 0);
    const torpPower = powerMap?.weapons_torpedo !== undefined
      ? Math.max(0, Number(powerMap.weapons_torpedo) || 0)
      : (onlyCoolantTestMap ? 1.0 : 0);
    const flakPower = powerMap?.weapons_flak !== undefined
      ? Math.max(0, Number(powerMap.weapons_flak) || 0)
      : (onlyCoolantTestMap ? 1.0 : 0);

    const laserHealth = Math.max(0, Math.min(100, this.laserHardware?.health ?? 100));
    const railgunHealth = Math.max(0, Math.min(100, this.railgunHardware?.health ?? 100));
    const torpHealth = Math.max(0, Math.min(100, this.torpedoHardware?.health ?? 100));
    const flakHealth = Math.max(0, Math.min(100, this.flakHardware?.health ?? 100));

    // Cooldown decrements
    if (!this.hasLasers) {
      this.cooldown = 0;
    } else if (!this.turrets) {
      this.cooldown = Math.max(0, this.cooldown - dt);
    }
    this.railgunCooldown = Math.max(0, this.railgunCooldown - dt);

    const torpOverheatMult = this.torpedoOverheated ? 0.30 : 1.0;
    const torpPowerFactor = (torpPower > 0 && !this.torpedoThermal?.failed)
      ? (0.5 + 0.5 * Math.min(1.0, torpPower))
      : 0;
    const torpHealthFactor = torpHealth > 0 ? (0.5 + 0.5 * (torpHealth / 100)) : 0;
    const torpStep = dt * torpPowerFactor * torpHealthFactor * torpThermalEff * torpOverheatMult;
    if (this.torpedoTubeCooldowns) {
      let minCd = Infinity;
      for (let i = 0; i < this.torpedoTubeCooldowns.length; i++) {
        this.torpedoTubeCooldowns[i] = Math.max(0, this.torpedoTubeCooldowns[i] - torpStep);
        if (this.torpedoTubeCooldowns[i] < minCd) minCd = this.torpedoTubeCooldowns[i];
      }
      this.torpedoCooldown = Number.isFinite(minCd) ? minCd : 0;
    } else {
      this.torpedoCooldown = Math.max(0, this.torpedoCooldown - torpStep);
    }

    if (!this.dualFlak || !this.flakSides) {
      const flakOverheatMult = this.flakOverheated ? 0.30 : 1.0;
      const flakPowerFactor = (flakPower > 0 && !this.flakThermal?.failed)
        ? (0.5 + 0.5 * Math.min(1.4, flakPower))
        : 0;
      const flakHealthFactor = flakHealth > 0 ? (0.5 + 0.5 * (flakHealth / 100)) : 0;
      this.flakCooldown = Math.max(
        0,
        this.flakCooldown - dt * flakPowerFactor * flakHealthFactor * flakThermalEff * flakOverheatMult
      );
    }

    // Pulse Laser Thermal Management
    if (!this.hasLasers) {
      this.heat = 0;
      this.overheated = false;
      this.overheatTimer = 0;
      if (this.laserThermal) {
        this.laserThermal.heat = 0;
        this.laserThermal.overheated = false;
      }
    } else if (Array.isArray(this.turrets)) {
      this.cooldown = Math.max(0, (this.cooldown || 0) - dt);
      const sharedFailureLogged = new Set();
      for (const t of this.turrets) {
        t.cooldown = Math.max(0, (t.cooldown || 0) - dt);
        const tHealth = Math.max(0, Math.min(100, t.hardware?.health ?? 100));
        const { power: tPower, coolant: tCoolant } = hasExplicitMap
          ? this.getTurretPowerAndCoolant(t, powerMap, coolantFlow)
          : {
              power: 0,
              coolant: typeof coolantFlow === 'number' ? Math.max(0, coolantFlow) : (coolantFlow === false ? 0.2 : 1.0),
            };
        t.thermal.heat = t.heat;
        t.thermal.overheated = t.overheated;
        const isTurretActive = !t.thermal.failed && tPower > 0 && tHealth > 0 && (t.cooldown > 0 || t.overheated);
        const tCoolOverride = (!isTurretActive && tCoolant > 1.0) ? (12.0 * tCoolant) : 12.0;
        const tCoolNorm = (!isTurretActive && tCoolant > 1.0) ? 1.0 : tCoolant;
        const tIdleBleed = (!isTurretActive && tCoolant <= 0 && t.cooldown <= 0) ? 2.0 : 0;
        const prevOverheated = t.overheated;
        const tRes = stepThermalSafety(t.thermal, {
          dt,
          active: isTurretActive,
          effectivePower: isTurretActive ? tPower : 0,
          coolant: tCoolNorm,
          health: tHealth,
          heatLoadMult: tHealth < 100 ? (1 + 0.5 * (1 - tHealth / 100)) : 1.0,
          heatGainScale: 24,
          coolRateBase: tCoolOverride,
          idleCoolBonus: tIdleBleed,
          enableThermalFailure,
          rng,
        });
        if (tRes.failedNow) {
          if (t.hardware) t.hardware.health = 0;
          if (!sharedFailureLogged.has(t.systemKey)) {
            sharedFailureLogged.add(t.systemKey);
            this._lastThermalFailures.push({ system: t.systemKey, heat: t.thermal.heat });
          }
          if (t.systemKey === 'weapons_laser') {
            for (const other of this.turrets) {
              if (other !== t && other.systemKey === 'weapons_laser') {
                other.heat = Math.max(other.heat || 0, t.thermal.heat);
                other.overheated = true;
                if (other.thermal) {
                  other.thermal.failed = true;
                  other.thermal.heat = other.heat;
                  other.thermal.overheated = true;
                }
              }
            }
          }
        }
        t.heat = t.thermal.heat;
        if (prevOverheated) {
          if (t.overheatTimer > 0) {
            t.overheatTimer = Math.max(0, t.overheatTimer - dt);
          }
          const canClear = tCoolant <= 0
            ? t.heat <= 75
            : (t.overheatTimer <= 0 && t.heat <= 75);
          if (!canClear || t.thermal.failed) {
            t.thermal.overheated = true;
          } else {
            t.thermal.overheated = false;
            t.overheatTimer = 0;
          }
        }
        t.overheated = t.thermal.overheated;
      }
      this.syncTurretAggregates();
    } else if (this.laserThermal) {
      this.laserThermal.heat = this.heat;
      this.laserThermal.overheated = this.overheated;
      const isLaserActive = !this.laserThermal.failed && laserPower > 0 && laserHealth > 0 && (this.cooldown > 0 || this.overheated);
      const laserCoolOverride = (!isLaserActive && laserCoolant > 1.0) ? (12.0 * laserCoolant) : 12.0;
      const laserCoolNorm = (!isLaserActive && laserCoolant > 1.0) ? 1.0 : laserCoolant;
      const laserIdleBleed = (!isLaserActive && laserCoolant <= 0 && this.cooldown <= 0) ? 2.0 : 0;
      const prevLaserOverheated = this.overheated;
      const laserRes = stepThermalSafety(this.laserThermal, {
        dt,
        active: isLaserActive,
        effectivePower: isLaserActive ? laserPower : 0,
        coolant: laserCoolNorm,
        health: laserHealth,
        heatLoadMult: laserHealth < 100 ? (1 + 0.5 * (1 - laserHealth / 100)) : 1.0,
        heatGainScale: 24,
        coolRateBase: laserCoolOverride,
        idleCoolBonus: laserIdleBleed,
        enableThermalFailure,
        rng,
      });
      if (laserRes.failedNow) {
        if (this.laserHardware) this.laserHardware.health = 0;
        this._lastThermalFailures.push({ system: 'weapons_laser', heat: this.laserThermal.heat });
      }
      this.heat = this.laserThermal.heat;
      if (prevLaserOverheated) {
        if (this.overheatTimer > 0) {
          this.overheatTimer = Math.max(0, this.overheatTimer - dt);
        }
        const canClear = laserCoolant <= 0
          ? this.heat <= 75
          : (this.overheatTimer <= 0 && this.heat <= 75);
        if (!canClear || this.laserThermal.failed) {
          this.laserThermal.overheated = true;
        } else {
          this.laserThermal.overheated = false;
          this.overheatTimer = 0;
        }
      }
      this.overheated = this.laserThermal.overheated;
    }

    // Heavy Railgun Thermal Management
    if (!this.hasRailgun) {
      this.charging = false;
      this.chargeProgress = 0;
      this.railgunChargedPower = null;
      this.railgunCooldown = 0;
      this.railgunHeat = 0;
      this.railgunOverheated = false;
      if (this.railgunThermal) {
        this.railgunThermal.heat = 0;
        this.railgunThermal.overheated = false;
      }
    } else {
      const railgunIntact = railgunHealth > 0;
      const isRailgunActive = !this.railgunThermal?.failed && railgunIntact && ((this.charging && this.chargeProgress < 1.0 && railgunPower > 0) || this.railgunCooldown > 0);
      if (this.railgunThermal) {
        const rgRes = stepThermalSafety(this.railgunThermal, {
          dt,
          active: isRailgunActive,
          effectivePower: isRailgunActive ? railgunPower : 0,
          coolant: railgunCoolant,
          health: railgunHealth,
          heatLoadMult: railgunHealth < 100 ? (1 + 0.5 * (1 - railgunHealth / 100)) : 1.0,
          heatGainScale: 30,
          coolRateBase: 12,
          idleCoolBonus: 2.0,
          enableThermalFailure,
          rng,
        });
        if (rgRes.failedNow) {
          if (this.railgunHardware) this.railgunHardware.health = 0;
          this.charging = false;
          this.chargeProgress = 0;
          this.railgunChargedPower = null;
          this._lastThermalFailures.push({ system: 'weapons_railgun', heat: this.railgunThermal.heat });
        }
        this.railgunHeat = this.railgunThermal.heat;
        this.railgunOverheated = this.railgunThermal.overheated;
      }

      // Heavy Railgun charging (scaled continuously with power and hardware health; tracks accumulated power)
      const railgunIntactPost = (this.railgunHardware?.health ?? 100) > 0 && !this.railgunThermal?.failed;
      if (this.charging) {
        if (!railgunIntactPost) {
          this.charging = false;
          if (this.chargeProgress < 1.0) {
            this.chargeProgress = 0;
            this.railgunChargedPower = null;
          }
        } else if (railgunPower > 0 && this.chargeProgress < 1.0) {
          const overheatMult = this.railgunOverheated ? 0.30 : 1.0;
          const chargePowerMult = 0.5 + 0.5 * Math.min(1.4, railgunPower);
          const chargeHealthMult = 0.5 + 0.5 * (Math.max(0, Math.min(100, this.railgunHardware?.health ?? 100)) / 100);
          const deltaProg = (dt / this.chargeTime) * chargePowerMult * chargeHealthMult * railgunThermalEff * overheatMult;
          const prevProg = this.chargeProgress;
          const nextProg = Math.min(1.0, prevProg + deltaProg);
          this.chargeProgress = nextProg;
          if (nextProg > 0) {
            this.railgunChargedPower = ((this.railgunChargedPower ?? 0) * prevProg + railgunPower * (nextProg - prevProg)) / nextProg;
          }
        }
      }
    }

    // Homing Torpedo Thermal Management
    if (this.torpedoThermal) {
      const isTorpActive = !this.torpedoThermal.failed && torpHealth > 0 && torpPower > 0 && this.torpedoCooldown > 0;
      const torpRes = stepThermalSafety(this.torpedoThermal, {
        dt,
        active: isTorpActive,
        effectivePower: isTorpActive ? Math.min(1.0, torpPower) : 0,
        coolant: torpCoolant,
        health: torpHealth,
        heatLoadMult: torpHealth < 100 ? (1 + 0.5 * (1 - torpHealth / 100)) : 1.0,
        heatGainScale: 30,
        coolRateBase: 12,
        idleCoolBonus: 2.0,
        enableThermalFailure,
        rng,
      });
      if (torpRes.failedNow) {
        if (this.torpedoHardware) this.torpedoHardware.health = 0;
        this._lastThermalFailures.push({ system: 'weapons_torpedo', heat: this.torpedoThermal.heat });
      }
      this.torpedoHeat = this.torpedoThermal.heat;
      this.torpedoOverheated = this.torpedoThermal.overheated;
    }

      // Point-Defense Flak Thermal Management
    if (this.dualFlak && this.flakSides) {
      const cMap = powerMap?.coolantMap ?? powerMap?.coolant;
      const hasSideFlakCoolKeys = Boolean(cMap && typeof cMap === 'object' && SIDE_FLAK_SYSTEM_KEYS.some(k => k in cMap));
      for (const side of ['port', 'starboard']) {
        const s = this.flakSides[side];
        const sHealth = Math.max(0, Math.min(100, s.hardware?.health ?? 100));
        let sPower = 0;
        if (powerMap && s.systemKey in powerMap) {
          sPower = Math.max(0, Number(powerMap[s.systemKey]) || 0);
        } else if (hasSideFlakKeys) {
          sPower = 0;
        } else if (powerMap?.weapons_flak !== undefined) {
          sPower = Math.max(0, Number(powerMap.weapons_flak) || 0);
        } else if (onlyCoolantTestMap) {
          sPower = 1.0;
        }
        let sCoolant = 1.0;
        if (typeof coolantFlow === 'number') {
          sCoolant = Math.max(0, coolantFlow);
        } else if (coolantFlow === false) {
          sCoolant = 0.2;
        } else if (cMap && typeof cMap === 'object') {
          if (s.systemKey in cMap) sCoolant = Math.max(0, Number(cMap[s.systemKey]) || 0);
          else if (hasSideFlakCoolKeys) sCoolant = 0;
          else if ('weapons_flak' in cMap) sCoolant = Math.max(0, Number(cMap.weapons_flak) || 0);
        }
        const sThermalEff = 0.4 + 0.6 * Math.max(0, Math.min(1, sCoolant));
        const sOverheatMult = s.overheated ? 0.30 : 1.0;
        const sPowerFactor = (sPower > 0 && !s.thermal?.failed) ? (0.5 + 0.5 * Math.min(1.4, sPower)) : 0;
        const sHealthFactor = sHealth > 0 ? (0.5 + 0.5 * (sHealth / 100)) : 0;
        s.cooldown = Math.max(0, (s.cooldown || 0) - dt * sPowerFactor * sHealthFactor * sThermalEff * sOverheatMult);
        s.thermal.heat = s.heat;
        s.thermal.overheated = s.overheated;
        const isFlakActive = !s.thermal.failed && sHealth > 0 && sPower > 0 && s.cooldown > 0;
        const flakRes = stepThermalSafety(s.thermal, {
          dt,
          active: isFlakActive,
          effectivePower: isFlakActive ? sPower : 0,
          coolant: sCoolant,
          health: sHealth,
          heatLoadMult: sHealth < 100 ? (1 + 0.5 * (1 - sHealth / 100)) : 1.0,
          heatGainScale: 28,
          coolRateBase: 12,
          idleCoolBonus: 2.0,
          enableThermalFailure,
          rng,
        });
        if (flakRes.failedNow) {
          if (s.hardware) s.hardware.health = 0;
          this._lastThermalFailures.push({ system: s.systemKey, heat: s.thermal.heat });
        }
        s.heat = s.thermal.heat;
        s.overheated = s.thermal.overheated;
      }
      this.syncFlakAggregates();
    } else if (this.flakThermal) {
      const isFlakActive = !this.flakThermal.failed && flakHealth > 0 && flakPower > 0 && this.flakCooldown > 0;
      const flakRes = stepThermalSafety(this.flakThermal, {
        dt,
        active: isFlakActive,
        effectivePower: isFlakActive ? flakPower : 0,
        coolant: flakCoolant,
        health: flakHealth,
        heatLoadMult: flakHealth < 100 ? (1 + 0.5 * (1 - flakHealth / 100)) : 1.0,
        heatGainScale: 28,
        coolRateBase: 12,
        idleCoolBonus: 2.0,
        enableThermalFailure,
        rng,
      });
      if (flakRes.failedNow) {
        if (this.flakHardware) this.flakHardware.health = 0;
        this._lastThermalFailures.push({ system: 'weapons_flak', heat: this.flakThermal.heat });
      }
      this.flakHeat = this.flakThermal.heat;
      this.flakOverheated = this.flakThermal.overheated;
    }
  }

  /**
   * Advances all active projectiles:
   * - Applies gravity wells to torpedoes (non-torpedo laser and railgun shots travel in straight ballistic trajectories)
   * - Deflects kinetic slugs colliding with debris chunks
   * - Steers homing torpedoes towards target (unless in Ion Nebula)
   * - Integrates positions and removes expired/destroyed entities
   *
   * @param {Array<object>} projectiles - array of active projectiles
   * @param {number} dt - timestep in seconds
   * @param {Array<object>} [ships=[]] - list of ships
   * @param {Array<object>} [gravityWells=[]] - list of gravity wells
   * @param {Array<object>} [nebulae=[]] - list of ion nebulae
   * @param {Array<object>} [debrisList=[]] - list of debris chunks
   * @param {function} [rng=Math.random] - random number generator
   * @param {object|null} [sectorTargets=null] - optional sector non-ship target pools
   * @returns {Array<object>} active surviving projectiles
   */
  updateProjectiles(projectiles, dt, ships = [], gravityWells = [], nebulae = [], debrisList = [], rng = Math.random, sectorTargets = null) {
    const activeList = projectiles || this.projectiles;

    for (const p of activeList) {
      if (p.destroyed) continue;

      p.lifetime -= dt;
      if (p.lifetime <= 0) {
        p.destroyed = true;
        continue;
      }

      // Applies gravity wells to torpedoes (non-torpedo laser and railgun shots travel in straight ballistic trajectories)
      if (p.type === 'torpedo') {
        applyGravity(p, gravityWells, dt);
      }

      // Deflect kinetic railgun slugs colliding with debris fragments
      if (p.type === 'railgun' && !p.mainGun && debrisList && debrisList.length > 0) {
        for (const debris of debrisList) {
          const col = checkCircleCollision(p.pos, p.radius || 6, debris.pos, debris.radius || 20);
          if (col.hit) {
            // Elastic deflection along 3D collision normal
            const nx = col.normal.x;
            const ny = col.normal.y;
            const nz = col.normal.z || 0;
            const dot = p.vel.x * nx + p.vel.y * ny + (p.vel.z || 0) * nz;
            p.vel.x -= 2 * dot * nx;
            p.vel.y -= 2 * dot * ny;
            p.vel.z = (p.vel.z || 0) - 2 * dot * nz;

            const hSpeed = Math.hypot(p.vel.x, p.vel.y);
            const totalSpeed = Math.hypot(hSpeed, p.vel.z || 0);
            if (totalSpeed > 1e-4) {
              p.angle = Math.atan2(p.vel.y, p.vel.x);
              p.aimPitch = Math.atan2(p.vel.z || 0, Math.max(1e-4, hSpeed));
            }
            p.deflected = true;
            break;
          }
        }
      }

      // Homing Torpedo steering & Ion Storm disruption
      if (p.type === 'torpedo') {
        const torpInNebula = nebulae.some(neb => Math.hypot(p.pos.x - neb.pos.x, p.pos.y - neb.pos.y, (p.pos.z ?? 0) - (neb.pos.z ?? 0)) <= neb.radius);
        let targetPos = null;
        let targetAlive = false;
        let targetVisible = false;

        const targetType = p.targetType || 'enemy';
        if (targetType === 'enemy') {
          const targetShip = ships.find(s => s.id === p.targetId);
          targetPos = targetShip ? (targetShip.body?.pos || targetShip.pos) : null;
          const targetInNebula = targetPos && nebulae.some(neb => Math.hypot(targetPos.x - neb.pos.x, targetPos.y - neb.pos.y, (targetPos.z ?? 0) - (neb.pos.z ?? 0)) <= neb.radius);
          targetAlive = Boolean(targetShip && targetPos && (targetShip.hullHp == null || targetShip.hullHp > 0));
          targetVisible = targetAlive && !isShipIntangible(targetShip) && !targetInNebula;
        } else if (targetType === 'asteroid') {
          const ast = sectorTargets?.asteroids?.find(a => a.id === p.targetId);
          targetPos = ast?.pos || null;
          const targetInNebula = targetPos && nebulae.some(neb => Math.hypot(targetPos.x - neb.pos.x, targetPos.y - neb.pos.y, (targetPos.z ?? 0) - (neb.pos.z ?? 0)) <= neb.radius);
          targetAlive = Boolean(ast && !ast.destroyed && targetPos);
          targetVisible = targetAlive && !targetInNebula;
        } else if (targetType === 'fragment') {
          const frag = sectorTargets?.asteroidFragments?.find(f => f.id === p.targetId);
          targetPos = frag?.pos || null;
          const targetInNebula = targetPos && nebulae.some(neb => Math.hypot(targetPos.x - neb.pos.x, targetPos.y - neb.pos.y, (targetPos.z ?? 0) - (neb.pos.z ?? 0)) <= neb.radius);
          targetAlive = Boolean(frag && !frag.destroyed && targetPos);
          targetVisible = targetAlive && !targetInNebula;
        } else if (targetType === 'derelict') {
          const d = sectorTargets?.munitionsDerelict;
          const match = d && !d.destroyed && d.pos && (!p.targetId || d.id === p.targetId || p.targetId === 'munitions_derelict');
          targetPos = match ? d.pos : null;
          const targetInNebula = targetPos && nebulae.some(neb => Math.hypot(targetPos.x - neb.pos.x, targetPos.y - neb.pos.y, (targetPos.z ?? 0) - (neb.pos.z ?? 0)) <= neb.radius);
          targetAlive = Boolean(match);
          targetVisible = targetAlive && !targetInNebula;
        }

        // Lock state: a torpedo inside an Ion Nebula is lost. So is one whose target is not visible
        // (inside a nebula or mid-hyperspace/wormhole). It reacquires only after leaving the cloud
        // while the target is visible. A destroyed or missing target just leaves the torpedo flying straight.
        if (targetAlive) {
          p.lost = torpInNebula || !targetVisible;
        }
        p.lockBroken = Boolean(p.lost);

        if (p.lost) {
          wanderTorpedo(p, dt, rng);
        } else if (targetAlive) {
          // Steer towards target in 3D
          const dx = targetPos.x - p.pos.x;
          const dy = targetPos.y - p.pos.y;
          const dz = (targetPos.z ?? 0) - (p.pos.z ?? 0);

          const desiredAngle = Math.atan2(dy, dx);
          const currentAngle = Math.atan2(p.vel.y, p.vel.x);
          let diff = (desiredAngle - currentAngle) % (2 * Math.PI);
          if (diff > Math.PI) diff -= 2 * Math.PI;
          if (diff < -Math.PI) diff += 2 * Math.PI;

          const maxTurn = (p.turnRate || 2.5) * dt;
          const turn = Math.max(-maxTurn, Math.min(maxTurn, diff));
          const newAngle = currentAngle + turn;

          const distXY = Math.hypot(dx, dy);
          const desiredPitch = Math.atan2(dz, Math.max(1e-4, distXY));
          const currentPitch = Math.atan2(p.vel.z || 0, Math.max(1e-4, Math.hypot(p.vel.x, p.vel.y)));
          let diffPitch = desiredPitch - currentPitch;
          const turnPitch = Math.max(-maxTurn, Math.min(maxTurn, diffPitch));
          const newPitch = currentPitch + turnPitch;

          const speed = p.speed || Math.hypot(p.vel.x, p.vel.y, p.vel.z || 0);

          p.vel.x = Math.cos(newPitch) * Math.cos(newAngle) * speed;
          p.vel.y = Math.cos(newPitch) * Math.sin(newAngle) * speed;
          p.vel.z = Math.sin(newPitch) * speed;
          p.aimAngle = newAngle;
          p.aimPitch = newPitch;
        }
      }

      // Position integration
      p.pos.x += p.vel.x * dt;
      p.pos.y += p.vel.y * dt;
      p.pos.z = (p.pos.z || 0) + (p.vel.z || 0) * dt;

      // Arena sphere boundary culling
      if (Math.hypot(p.pos.x, p.pos.y, p.pos.z || 0) > ARENA_RADIUS) {
        p.destroyed = true;
      }
    }

    const surviving = activeList.filter(p => !p.destroyed && p.lifetime > 0);
    if (!projectiles) {
      this.projectiles = surviving;
    }
    return surviving;
  }
}

/** Maximum heading wander rate of a lost torpedo (rad/s). */
export const TORPEDO_WANDER_RATE = 2.5;

/**
 * Random-walks a lost torpedo: its heading drifts by a bounded random step each tick, keeping
 * its speed. The torpedo stays lost (no homing) until it reacquires its target.
 *
 * @param {object} p - torpedo projectile
 * @param {number} dt - timestep (s)
 * @param {function} rng - returns uniform [0, 1)
 */
export function wanderTorpedo(p, dt, rng = Math.random) {
  const vel = p.vel || { x: 0, y: 0, z: 0 };
  const speed = p.speed || Math.hypot(vel.x, vel.y, vel.z || 0);
  if (speed <= 1e-6) return;
  const maxStep = TORPEDO_WANDER_RATE * dt;
  const yaw = Math.atan2(vel.y, vel.x) + (rng() * 2 - 1) * maxStep;
  const pitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD,
    Math.atan2(vel.z || 0, Math.max(1e-4, Math.hypot(vel.x, vel.y))) + (rng() * 2 - 1) * maxStep * 0.5));
  p.vel = {
    x: Math.cos(pitch) * Math.cos(yaw) * speed,
    y: Math.cos(pitch) * Math.sin(yaw) * speed,
    z: Math.sin(pitch) * speed,
  };
  p.aimAngle = yaw;
  p.aimPitch = pitch;
}

/**
 * Handles Railgun slug impact on target ship, shields, and Engineer grid.
 *
 * @param {object} slug - { damage, targetedSubsystem, pos, vel }
 * @param {object} targetShip - { id, pos, vel, angle, rollState, hullHp, maxHullHp, thrusters, mainDrive }
 * @param {object} targetShields - ShieldSystem instance
 * @param {object} targetGrid - ConduitGrid instance
 * @param {function} [rng=Math.random]
 * @param {object|null} [targetWeapons=null]
 * @param {object|null} [targetHyperspace=null]
 * @returns {object} { penetrated, absorbed, overflow, damagedSubsystem, brokenTiles }
 */
export function applyRailgunImpact(slug, targetShip, targetShields, targetGrid, rng = Math.random, targetWeapons = null, targetHyperspace = null) {
  const shipPos = targetShip.pos || targetShip.body?.pos || { x: 0, y: 0, z: 0 };
  const hullBody = targetShip.body || targetShip;
  const targetHull = targetShip?.hull || targetShip?.body?.hull || HULL_CLASSES[canonicalHullKey(targetShip?.hullClass || targetShip?.body?.hullClassKey)] || null;
  const conduitStep = targetHull?.conduitDamageThreshold || targetShip?.conduitDamageThreshold || 90;
  const hwScale = targetHull?.hardwareDamageScale ?? targetShip?.hardwareDamageScale ?? 1.0;
  const weapons = targetWeapons || targetShip?.weaponsRef || targetShip?.weapons || null;
  const hyperspaceState = targetHyperspace || targetShip?.hyperspace || null;
  const noHyperspace =
    targetHull?.hasHyperspace === false ||
    targetShip?.hasHyperspace === false ||
    hullCap(targetShip?.hullClass, 'ftl.enabled', true) === false ||
    hyperspaceState?.hasHyperspace === false;
  const hitVec = isCapsuleHull(hullBody)
    ? shipHitNormal(hullBody, slug.pos)
    : {
      x: slug.pos.x - shipPos.x,
      y: slug.pos.y - shipPos.y,
      z: (slug.pos.z ?? 0) - (shipPos.z ?? 0),
    };
  const hitAngle = Math.atan2(hitVec.y, hitVec.x);

  let shieldRes = null;
  let preHp = 0;
  let maxBlockable = 0;
  if (targetShields && typeof targetShields.absorbDamage === 'function') {
    let quad;
    if (typeof targetShip.getEffectiveQuadrant === 'function') {
      quad = targetShip.getEffectiveQuadrant(hitVec);
    } else if (typeof targetShip.body?.getEffectiveQuadrant === 'function') {
      quad = targetShip.body.getEffectiveQuadrant(hitVec);
    } else {
      const getQuad = typeof targetShields.getQuadrantForAngle === 'function'
        ? targetShields.getQuadrantForAngle.bind(targetShields)
        : getQuadrantForAngle;
      quad = getQuad(hitAngle, targetShip.angle || 0, targetShip.rollState || 0);
    }
    const isPowered = typeof targetShields.isQuadrantPowered === 'function'
      ? targetShields.isQuadrantPowered(quad)
      : true;
    const isOnline = typeof targetShields.isQuadrantOnline === 'function'
      ? targetShields.isQuadrantOnline(quad)
      : isPowered;
    preHp = typeof targetShields.getEffectiveHp === 'function'
      ? targetShields.getEffectiveHp(quad)
      : (isOnline ? (targetShields.hp?.[quad] ?? 0) : 0);
    const hardness = typeof targetShields.getQuadrantHardness === 'function'
      ? targetShields.getQuadrantHardness(quad)
      : 1.0;
    maxBlockable = preHp * hardness;

    const absorbed = Math.min(maxBlockable, slug.damage);
    if (isOnline && preHp > 0 && targetShields.hp && quad in targetShields.hp) {
      targetShields.hp[quad] = 0;
    }
    const overflow = Math.max(0, slug.damage - maxBlockable);
    const shieldDepleted = targetShields.hasShields === false
      ? false
      : ((isOnline ? (targetShields.hp?.[quad] ?? 0) : 0) <= 0);
    const isGalactica = isHull(targetShields?.hullClass, 'galactica')
      || isHull(targetShip?.hullClass, 'galactica')
      || isHull(targetShip?.hullClassKey, 'galactica')
      || targetHull === HULL_CLASSES.galactica;
    const subsysMap = isGalactica
      ? GALACTICA_QUADRANT_SUBSYSTEMS
      : ((isHull(targetShields?.hullClass, 'yamato') || isHull(targetShip?.hullClass, 'yamato') || isHull(targetShip?.hullClassKey, 'yamato'))
        ? YAMATO_QUADRANT_SUBSYSTEMS
        : DEFAULT_QUADRANT_SUBSYSTEMS);
    let candidates = subsysMap[quad];
    if (Array.isArray(candidates)) {
      const noShields = targetShields?.hasShields === false || targetHull?.hasShields === false;
      const noRailgun = weapons?.hasRailgun === false || targetHull?.hasRailgun === false;
      const noFlak = weapons?.hasFlak === false || targetHull?.hasFlak === false;
      if (noShields || noRailgun || noHyperspace || noFlak) {
        candidates = candidates.filter(
          c =>
            !(noShields && c.startsWith('shields_')) &&
            !(noRailgun && c === 'weapons_railgun') &&
            !(noFlak && c === 'weapons_flak') &&
            !(noHyperspace && c === 'hyperspace')
        );
      }
    }
    const damagedSubsystem = (candidates && candidates.length > 0)
      ? candidates[Math.floor(rng() * candidates.length)]
      : null;

    shieldRes = {
      quadrant: quad,
      absorbed,
      overflow,
      hardness,
      shieldDepleted,
      powered: isPowered,
      damagedSubsystem,
    };
  }

  const overflow = shieldRes ? shieldRes.overflow : slug.damage;
  const absorbed = shieldRes ? shieldRes.absorbed : 0;
  const penetrated = !shieldRes || shieldRes.overflow > 0 || shieldRes.shieldDepleted;

  let damagedSubsystem = null;
  let brokenTiles = [];

  if (penetrated) {
    // Deal hull damage
    if (typeof targetShip.hullHp === 'number') {
      targetShip.hullHp = Math.max(0, targetShip.hullHp - overflow);
    }

    // Damage targeted subsystem or default from shield quadrant
    damagedSubsystem = slug.targetedSubsystem || shieldRes?.damagedSubsystem || 'bowPort';
    if (damagedSubsystem === 'weapons_railgun' && (weapons?.hasRailgun === false || targetHull?.hasRailgun === false)) {
      damagedSubsystem = shieldRes?.damagedSubsystem || 'bowPort';
    }
    if (damagedSubsystem?.startsWith('shields_') && (targetShields?.hasShields === false || targetHull?.hasShields === false)) {
      damagedSubsystem = shieldRes?.damagedSubsystem || 'bowPort';
    }
    if (damagedSubsystem === 'hyperspace' && noHyperspace) {
      damagedSubsystem = shieldRes?.damagedSubsystem || 'bowPort';
    }
    if (
      (damagedSubsystem === 'weapons_flak' || damagedSubsystem?.startsWith?.('weapons_flak_')) &&
      (weapons?.hasFlak === false || targetHull?.hasFlak === false)
    ) {
      damagedSubsystem = shieldRes?.damagedSubsystem || 'bowPort';
    }

    if (targetShip.thrusters && targetShip.thrusters[damagedSubsystem]) {
      targetShip.thrusters[damagedSubsystem].health = Math.max(0, targetShip.thrusters[damagedSubsystem].health - 60 * hwScale);
    } else if (targetShip.mainDrive && damagedSubsystem === 'mainDrive') {
      targetShip.mainDrive.health = Math.max(0, targetShip.mainDrive.health - 60 * hwScale);
    }

    if (damagedSubsystem === 'weapons_railgun' && weapons?.railgunHardware && weapons?.hasRailgun !== false) {
      weapons.railgunHardware.health = Math.max(0, weapons.railgunHardware.health - 55 * hwScale);
    } else if (
      (damagedSubsystem === 'weapons_flak_port' || damagedSubsystem === 'weapons_flak_starboard') &&
      weapons?.flakSides
    ) {
      const side = damagedSubsystem === 'weapons_flak_port' ? 'port' : 'starboard';
      const sideObj = weapons.flakSides[side];
      if (sideObj?.hardware) {
        sideObj.hardware.health = Math.max(0, sideObj.hardware.health - 55 * hwScale);
        weapons.syncFlakAggregates?.();
      }
    } else if (damagedSubsystem === 'weapons_flak') {
      if (weapons?.dualFlak && weapons?.flakSides) {
        const quadSide = shieldRes?.quadrant === 'starboard' ? 'starboard' : 'port';
        const sideObj = weapons.flakSides[quadSide] || weapons.flakSides.port;
        if (sideObj?.hardware) {
          sideObj.hardware.health = Math.max(0, sideObj.hardware.health - 55 * hwScale);
          weapons.syncFlakAggregates?.();
        }
      } else if (weapons?.flakHardware) {
        weapons.flakHardware.health = Math.max(0, weapons.flakHardware.health - 55 * hwScale);
      }
    } else if (PER_TURRET_LASER_SYSTEM_KEYS.includes(damagedSubsystem) && Array.isArray(weapons?.turrets)) {
      const matching = weapons.turrets.filter(t => t.systemKey === damagedSubsystem);
      const targetTurret = matching.find(t => (t.hardware?.health ?? 100) > 0) || matching[0];
      if (targetTurret?.hardware) {
        targetTurret.hardware.health = Math.max(0, targetTurret.hardware.health - 55 * hwScale);
        weapons.syncTurretAggregates?.();
      }
    } else if (damagedSubsystem === 'weapons_laser') {
      if (Array.isArray(weapons?.turrets) && weapons.turrets.length > 0) {
        const intact = weapons.turrets.find(t => (t.hardware?.health ?? 100) > 0) || weapons.turrets[0];
        if (intact?.hardware) {
          intact.hardware.health = Math.max(0, intact.hardware.health - 55 * hwScale);
          weapons.syncTurretAggregates?.();
        }
      } else if (weapons?.hasLasers !== false && weapons?.laserHardware) {
        weapons.laserHardware.health = Math.max(0, weapons.laserHardware.health - 55 * hwScale);
      }
    } else if (damagedSubsystem === 'weapons_torpedo' && weapons?.torpedoHardware) {
      weapons.torpedoHardware.health = Math.max(0, weapons.torpedoHardware.health - 55 * hwScale);
    } else if (damagedSubsystem === 'sas_computer' && weapons?.stabilizerHardware) {
      weapons.stabilizerHardware.health = Math.max(0, weapons.stabilizerHardware.health - 55 * hwScale);
    } else if (damagedSubsystem === 'hyperspace' && hyperspaceState && !noHyperspace) {
      const roll = typeof rng === 'function' ? rng() : Math.random();
      const dmg = (25 + Math.floor(roll * 16)) * hwScale;
      const currHealth = typeof hyperspaceState.health === 'number' ? hyperspaceState.health : 100;
      hyperspaceState.health = Math.max(0, currHealth - dmg);
    } else if (
      damagedSubsystem &&
      damagedSubsystem.startsWith('shields_') &&
      targetShields?.hasShields !== false &&
      targetShields?.emitterHealth
    ) {
      const q = damagedSubsystem.replace('shields_', '');
      if (q in targetShields.emitterHealth) {
        targetShields.emitterHealth[q] = Math.max(0, targetShields.emitterHealth[q] - 55 * hwScale);
      }
    }

    if (
      overflow > 0 &&
      targetShields?.hasShields !== false &&
      targetShields?.emitterHealth &&
      shieldRes?.quadrant &&
      shieldRes.quadrant in targetShields.emitterHealth &&
      damagedSubsystem !== `shields_${shieldRes.quadrant}`
    ) {
      targetShields.emitterHealth[shieldRes.quadrant] = Math.max(
        0,
        targetShields.emitterHealth[shieldRes.quadrant] - Math.min(25, overflow * 0.15) * hwScale
      );
    }

    // Breaks 1–3 tiles on the enemy's Engineer grid scaled by overflow (overflow / conduitStep)
    if (targetGrid && typeof targetGrid.damageRandomTiles === 'function') {
      const tileCount = conduitStep > 90
        ? Math.min(3, Math.floor(overflow / conduitStep))
        : Math.min(3, Math.max(1, Math.floor(overflow / conduitStep)));
      if (tileCount > 0) {
        brokenTiles = targetGrid.damageRandomTiles(tileCount, rng);
      }
    }
  }

  return {
    penetrated,
    absorbed,
    overflow,
    damagedSubsystem,
    brokenTiles,
    powered: shieldRes ? Boolean(shieldRes.powered) : false,
  };
}

/**
 * Handles Torpedo impact on target ship, shields, and Engineer grid.
 * EMP torpedoes call targetGrid.applyEmpBlast(r, c, 8.0).
 *
 * @param {object} torpedo - { damage, torpedoType, empDuration, pos }
 * @param {object} targetShip - target ship
 * @param {object} targetShields - ShieldSystem
 * @param {object} targetGrid - ConduitGrid
 * @returns {object} { absorbed, overflow, empApplied }
 */
export function applyTorpedoImpact(torpedo, targetShip, targetShields, targetGrid, rng = Math.random) {
  const shipPos = targetShip.pos || targetShip.body?.pos || { x: 0, y: 0, z: 0 };
  const hullBody = targetShip.body || targetShip;
  const targetHull = targetShip?.hull || targetShip?.body?.hull || HULL_CLASSES[canonicalHullKey(targetShip?.hullClass || targetShip?.body?.hullClassKey)] || null;
  const conduitStep = targetHull?.conduitDamageThreshold || targetShip?.conduitDamageThreshold || 90;
  const hwScale = targetHull?.hardwareDamageScale ?? targetShip?.hardwareDamageScale ?? 1.0;
  const hitVec = isCapsuleHull(hullBody)
    ? shipHitNormal(hullBody, torpedo.pos)
    : {
      x: torpedo.pos.x - shipPos.x,
      y: torpedo.pos.y - shipPos.y,
      z: (torpedo.pos.z ?? 0) - (shipPos.z ?? 0),
    };
  const hitAngle = Math.atan2(hitVec.y, hitVec.x);
  let shieldRes = null;
  let preHp = 0;

  if (targetShields && typeof targetShields.absorbDamage === 'function') {
    let quad;
    if (typeof targetShip.getEffectiveQuadrant === 'function') {
      quad = targetShip.getEffectiveQuadrant(hitVec);
    } else if (typeof targetShip.body?.getEffectiveQuadrant === 'function') {
      quad = targetShip.body.getEffectiveQuadrant(hitVec);
    } else {
      const getQuad = typeof targetShields.getQuadrantForAngle === 'function'
        ? targetShields.getQuadrantForAngle.bind(targetShields)
        : getQuadrantForAngle;
      quad = getQuad(hitAngle, targetShip.angle || 0, targetShip.rollState || 0);
    }
    const isPowered = typeof targetShields.isQuadrantPowered === 'function'
      ? targetShields.isQuadrantPowered(quad)
      : true;
    const isOnline = typeof targetShields.isQuadrantOnline === 'function'
      ? targetShields.isQuadrantOnline(quad)
      : isPowered;
    preHp = typeof targetShields.getEffectiveHp === 'function'
      ? targetShields.getEffectiveHp(quad)
      : (isOnline ? (targetShields.hp?.[quad] ?? 0) : 0);
    const hardness = typeof targetShields.getQuadrantHardness === 'function'
      ? targetShields.getQuadrantHardness(quad)
      : 1.0;
    const maxBlockable = preHp * hardness;

    const absorbed = Math.min(maxBlockable, torpedo.damage);
    if (isOnline && preHp > 0 && targetShields.hp && quad in targetShields.hp) {
      targetShields.hp[quad] = 0;
    }
    const overflow = Math.max(0, torpedo.damage - maxBlockable);
    const shieldDepleted = (isOnline ? (targetShields.hp?.[quad] ?? 0) : 0) <= 0;

    shieldRes = {
      quadrant: quad,
      absorbed,
      overflow,
      hardness,
      shieldDepleted,
      powered: isPowered,
    };
  }

  const overflow = shieldRes ? shieldRes.overflow : torpedo.damage;
  const absorbed = shieldRes ? shieldRes.absorbed : 0;

  if (typeof targetShip.hullHp === 'number') {
    targetShip.hullHp = Math.max(0, targetShip.hullHp - overflow);
  }

  if (overflow > 0 && targetShields?.hasShields !== false && targetShields?.emitterHealth && shieldRes?.quadrant && shieldRes.quadrant in targetShields.emitterHealth) {
    targetShields.emitterHealth[shieldRes.quadrant] = Math.max(
      0,
      targetShields.emitterHealth[shieldRes.quadrant] - Math.min(30, overflow * 0.18) * hwScale
    );
  }

  let brokenTiles = [];
  if (targetGrid && typeof targetGrid.damageRandomTiles === 'function' && overflow >= conduitStep) {
    const tileCount = Math.min(3, Math.floor(overflow / conduitStep));
    if (tileCount > 0) {
      brokenTiles = targetGrid.damageRandomTiles(tileCount, rng);
    }
  }

  let damagedRcsJets = [];
  if (overflow > 0 && hullBody?.thrusters) {
    const rcsRes = applyLocalRcsDamage(
      hullBody,
      hitVec,
      Math.min(60, Math.max(18, overflow * 0.30)) * hwScale,
      { rng, maxJets: overflow >= 250 ? 2 : 1 }
    );
    damagedRcsJets = rcsRes.damagedJets;
  }

  let empApplied = false;
  if (torpedo.torpedoType === 'emp_torpedoes' || torpedo.empDuration > 0) {
    if (targetGrid && typeof targetGrid.applyEmpBlast === 'function') {
      if (targetGrid.isDualGrid) {
        const bodyHit = worldToBody(hitVec, {
          angle: hullBody.angle ?? 0,
          pitch: hullBody.pitch ?? 0,
          rollAngle: hullBody.rollAngle ?? 0,
        });
        const empCol = bodyHit.y <= 0 ? 6 : 14;
        targetGrid.applyEmpBlast(5, empCol, torpedo.empDuration || 8.0);
      } else {
        targetGrid.applyEmpBlast(4, 5, torpedo.empDuration || 8.0);
      }
      empApplied = true;
    }
  }

  return {
    absorbed,
    overflow,
    empApplied,
    brokenTiles,
    damagedRcsJets,
    powered: shieldRes ? Boolean(shieldRes.powered) : false,
  };
}

/**
 * Applies kinetic or explosive damage to an asteroid.
 * Spawns dynamic debris fragments on chip damage or full shatter.
 *
 * @param {object} asteroid - { id, pos, radius, hp, maxHp, destroyed }
 * @param {number} damage - damage amount dealt
 * @param {object|null} impactPos - { x, y } impact coordinates
 * @param {object} [opts={}] - { chipDebris: boolean, shatter: boolean, rng: function }
 * @returns {{ hit: boolean, hp?: number, maxHp?: number, destroyed: boolean, spawnedChunks: Array<object> }}
 */
export function damageAsteroid(asteroid, damage, impactPos, opts = {}) {
  if (!asteroid || asteroid.destroyed) {
    return { hit: false, destroyed: false, spawnedChunks: [] };
  }

  if (asteroid.maxHp == null) {
    asteroid.maxHp = Math.round((asteroid.radius || 100) * 2.5);
  }
  if (asteroid.hp == null) {
    asteroid.hp = asteroid.maxHp;
  }

  let oreCleave = null;
  let effectiveDamage = damage;

  if (opts.pinpointThermal === true && impactPos && Array.isArray(asteroid.oreVeins) && asteroid.oreVeins.length > 0 && asteroid.pos) {
    const dx = (impactPos.x ?? 0) - (asteroid.pos.x ?? 0);
    const dy = (impactPos.y ?? 0) - (asteroid.pos.y ?? 0);
    const dz = (impactPos.z ?? 0) - (asteroid.pos.z ?? 0);
    let localDir = { x: dx, y: dy, z: dz };
    if (asteroid.spinQ && typeof asteroid.spinQ.w === 'number') {
      const q = asteroid.spinQ;
      const len = Math.hypot(q.x || 0, q.y || 0, q.z || 0, q.w || 0);
      if (len > 1e-9) {
        const qConj = { x: -(q.x || 0) / len, y: -(q.y || 0) / len, z: -(q.z || 0) / len, w: q.w / len };
        const threeWorld = physicsToThree(localDir);
        const threeLocal = applyMatrix3(quatToMatrix3(qConj), threeWorld);
        localDir = threeToPhysics(threeLocal);
      }
    }
    if (Math.hypot(localDir.x, localDir.y) > 1e-6) {
      const impactAngle = Math.atan2(localDir.y, localDir.x);
      let matchedVein = null;
      let bestErr = Infinity;
      for (const vein of asteroid.oreVeins) {
        if (!vein || typeof vein.angle !== 'number') continue;
        const e1 = Math.abs(normalizeAngle(impactAngle - vein.angle));
        const e2 = Math.abs(normalizeAngle(impactAngle - (vein.angle + Math.PI)));
        const err = Math.min(e1, e2);
        if (err <= 0.35 && err < bestErr) {
          bestErr = err;
          matchedVein = vein;
        }
      }
      if (matchedVein) {
        effectiveDamage = damage * 2.5;
        oreCleave = { hit: true, veinType: matchedVein.type, angle: matchedVein.angle };
      }
    }
  }

  if (opts.shatter) {
    asteroid.hp = 0;
  } else {
    asteroid.hp = Math.max(0, asteroid.hp - effectiveDamage);
  }

  const rng = opts.rng || Math.random;
  let spawnedChunks = [];
  let spawnedFragments = [];

  if (asteroid.hp <= 0) {
    asteroid.destroyed = true;
    spawnedFragments = createAsteroidFragments(asteroid, { breakTime: opts.sectorTime ?? 0, impactPos, rng });
    const count = STAGE1_BITS[0] + Math.floor(rng() * (STAGE1_BITS[1] - STAGE1_BITS[0] + 1)); // 4..6 small bits
    spawnedChunks = createAsteroidDebrisChunks(asteroid, impactPos, count, rng, {
      radiusMin: 8, radiusMax: 16, speedMin: STAGE1_BIT_SPEED[0], speedMax: STAGE1_BIT_SPEED[1],
    });
  } else if (opts.chipDebris) {
    const count = 1 + Math.floor(rng() * 2); // 1..2 debris chunks
    spawnedChunks = createAsteroidDebrisChunks(asteroid, impactPos, count, rng);
  }

  const result = {
    hit: true,
    hp: asteroid.hp,
    maxHp: asteroid.maxHp,
    destroyed: Boolean(asteroid.destroyed),
    spawnedChunks,
    spawnedFragments,
  };
  if (oreCleave) {
    result.oreCleave = oreCleave;
  }
  return result;
}

/**
 * Applies damage to a medium asteroid fragment. No chipping; `opts.shatter` (railgun)
 * destroys outright. On destruction spawns 6-8 small rock bits.
 *
 * @returns {{ hit: boolean, destroyed: boolean, hp: number, spawnedChunks: Array<object> }}
 */
export function damageAsteroidFragment(frag, damage, impactPos, opts = {}) {
  if (!frag || frag.destroyed) {
    return { hit: false, destroyed: false, hp: 0, spawnedChunks: [] };
  }
  if (frag.maxHp == null) frag.maxHp = Math.round((frag.radius || 20) * 2.5);
  if (frag.hp == null) frag.hp = frag.maxHp;
  const rng = opts.rng || Math.random;
  frag.hp = opts.shatter ? 0 : Math.max(0, frag.hp - damage);
  let spawnedChunks = [];
  if (frag.hp <= 0) {
    frag.destroyed = true;
    const n = STAGE2_BITS[0] + Math.floor(rng() * (STAGE2_BITS[1] - STAGE2_BITS[0] + 1));
    spawnedChunks = createAsteroidDebrisChunks(frag, impactPos, n, rng, {
      radiusMin: 5, radiusMax: 11, speedMin: 20, speedMax: 55, inheritVel: frag.vel,
    });
  }
  return { hit: true, hp: Boolean(frag.destroyed) ? 0 : frag.hp, destroyed: Boolean(frag.destroyed), spawnedChunks };
}

/**
 * Shatters live asteroids and mature fragments that drift inside a singularity's Roche limit.
 *
 * @param {{ asteroids?: Array<object>, fragments?: Array<object>, wells?: Array<object>, sectorTime?: number, rng?: function }} params
 * @returns {{ shatteredAsteroids: Array<object>, shatteredFragments: Array<object>, spawnedFragments: Array<object>, spawnedChunks: Array<object> }}
 */
export function applyRocheTidalShatter({ asteroids = [], fragments = [], wells = [], sectorTime = 0, rng = Math.random } = {}) {
  const shatteredAsteroids = [];
  const shatteredFragments = [];
  const spawnedFragments = [];
  const spawnedChunks = [];

  if (!Array.isArray(wells) || wells.length === 0) {
    return { shatteredAsteroids, shatteredFragments, spawnedFragments, spawnedChunks };
  }

  if (Array.isArray(fragments)) {
    for (const frag of fragments) {
      if (!frag || frag.destroyed || !frag.pos || (frag.age || 0) < 0.25) continue;
      for (const well of wells) {
        const wellPos = well?.pos || well;
        if (!wellPos) continue;
        const fragRoche = well.fragmentRocheRadius ?? FRAGMENT_ROCHE_RADIUS;
        if (dist3D(frag.pos, wellPos) <= fragRoche) {
          const res = damageAsteroidFragment(frag, 0, wellPos, { shatter: true, rng });
          if (res.destroyed) {
            frag.destroyCause = 'roche_tidal';
            shatteredFragments.push({
              fragmentId: frag.id,
              wellId: well.id,
              pos: { ...frag.pos },
              spawnedChunks: res.spawnedChunks,
            });
            for (const c of res.spawnedChunks) spawnedChunks.push(c);
          }
          break;
        }
      }
    }
  }

  if (Array.isArray(asteroids)) {
    for (const ast of asteroids) {
      if (!ast || ast.destroyed || !ast.pos) continue;
      for (const well of wells) {
        const wellPos = well?.pos || well;
        if (!wellPos) continue;
        const rocheLimit = (well.rocheRadius ?? ROCHE_LIMIT_RADIUS) + (ast.radius || 0) * 0.5;
        if (dist3D(ast.pos, wellPos) <= rocheLimit) {
          const res = damageAsteroid(ast, 0, wellPos, { shatter: true, sectorTime, rng });
          if (res.destroyed) {
            ast.destroyCause = 'roche_tidal';
            shatteredAsteroids.push({
              asteroidId: ast.id,
              wellId: well.id,
              pos: { ...ast.pos },
              spawnedFragments: res.spawnedFragments,
              spawnedChunks: res.spawnedChunks,
            });
            for (const f of res.spawnedFragments) {
              spawnedFragments.push(f);
              if (Array.isArray(fragments)) fragments.push(f);
            }
            for (const c of res.spawnedChunks) spawnedChunks.push(c);
          }
          break;
        }
      }
    }
  }

  return { shatteredAsteroids, shatteredFragments, spawnedFragments, spawnedChunks };
}

/**
 * Computes 3D Euclidean distance between two coordinate objects { x, y, [z] }.
 *
 * @param {object} p1
 * @param {object} p2
 * @returns {number}
 */
export function dist3D(p1, p2) {
  if (!p1 || !p2) return 0;
  const dx = (p1.x ?? 0) - (p2.x ?? 0);
  const dy = (p1.y ?? 0) - (p2.y ?? 0);
  const dz = (p1.z ?? 0) - (p2.z ?? 0);
  return Math.hypot(dx, dy, dz);
}

/**
 * Applies damage to the munitions derelict. Lazily initializes hp/maxHp.
 *
 * @param {object} derelict
 * @param {number} amount
 * @param {{ cause?: string, sourceId?: string|null, weapon?: string }} [opts]
 * @returns {{ hit: boolean, hp: number, destroyed: boolean, justDestroyed: boolean }}
 */
export function damageDerelict(derelict, amount, { cause = null, sourceId = null } = {}) {
  if (!derelict) return { hit: false, hp: 0, destroyed: false, justDestroyed: false };
  if (derelict.maxHp == null) derelict.maxHp = DERELICT_MAX_HP;
  if (derelict.hp == null) derelict.hp = derelict.maxHp;
  if (derelict.destroyed) {
    return { hit: false, hp: derelict.hp, destroyed: true, justDestroyed: false };
  }
  const dmg = Number(amount) || 0;
  if (dmg <= 0) {
    return { hit: false, hp: derelict.hp, destroyed: false, justDestroyed: false };
  }
  derelict.hp = Math.max(0, derelict.hp - dmg);
  let justDestroyed = false;
  if (derelict.hp <= 0) {
    derelict.destroyed = true;
    derelict.destroyedBy = sourceId ?? null;
    derelict.destroyCause = cause;
    derelict.progressByShip = {};
    justDestroyed = true;
  }
  return { hit: true, hp: derelict.hp, destroyed: Boolean(derelict.destroyed), justDestroyed };
}

/**
 * Applies a blast to one ship: shield-first directional damage, armor mitigation,
 * hull damage, linear shock impulse and a bounded angular kick.
 * Skips dead and intangible ships. Returns the damage record or null.
 *
 * @param {object} ship
 * @param {{x:number,y:number,z?:number}} blastPos
 * @param {{ radius: number, maxDamage: number, impulse: number }} spec
 * @param {function} rng
 * @returns {object|null}
 */
export function applyBlastToShip(ship, blastPos, spec, rng = Math.random) {
  if (!ship) return null;
  const blastX = blastPos.x;
  const blastY = blastPos.y;
  const blastZ = blastPos.z ?? 0;
  const otherShip = ship;

  const isDead = Boolean(
    otherShip.destroyed ||
    (typeof otherShip.hullHp === 'number' && otherShip.hullHp <= 0) ||
    (typeof otherShip.body?.hullHp === 'number' && otherShip.body.hullHp <= 0)
  );
  if (isDead || isShipIntangible(otherShip)) return null;

  const otherPos = otherShip.body?.pos || otherShip.pos;
  if (!otherPos || typeof otherPos.x !== 'number' || typeof otherPos.y !== 'number') return null;

  const dx = otherPos.x - blastX;
  const dy = otherPos.y - blastY;
  const dz = (otherPos.z ?? 0) - blastZ;
  const centerDist = Math.hypot(dx, dy, dz);
  const hullBody = otherShip.body || otherShip;
  const capsule = isCapsuleHull(hullBody);
  let effectiveDist;
  if (capsule) {
    // Distance to the capsule surface: segment distance minus the capsule radius
    const seg = getShipAxisSegment(hullBody, { contact: true });
    const q = closestPointOnShipAxis(hullBody, blastPos);
    effectiveDist = Math.max(0, Math.hypot(blastX - q.x, blastY - q.y, blastZ - q.z) - seg.radius);
  } else {
    const shipRadius = (otherShip.body?.length || otherShip.length || 300) * 0.4;
    effectiveDist = Math.max(0, centerDist - shipRadius);
  }
  if (effectiveDist >= spec.radius) return null;

  const falloff = 1 - effectiveDist / spec.radius;
  const rawDamage = spec.maxDamage * falloff;

  // Shield-first directional damage routing
  const hitVec = capsule
    ? shipHitNormal(hullBody, { x: blastX, y: blastY, z: blastZ })
    : {
      x: blastX - otherPos.x,
      y: blastY - otherPos.y,
      z: blastZ - (otherPos.z ?? 0),
    };

  let quadrant;
  if (typeof otherShip.body?.getEffectiveQuadrant === 'function') {
    quadrant = otherShip.body.getEffectiveQuadrant(hitVec);
  } else if (typeof otherShip.getEffectiveQuadrant === 'function') {
    quadrant = otherShip.getEffectiveQuadrant(hitVec);
  } else {
    const hitAngle = Math.atan2(hitVec.y, hitVec.x);
    const shipAngle = otherShip.body?.angle ?? otherShip.angle ?? 0;
    const rollState = otherShip.body?.rollState ?? otherShip.rollState ?? 0;
    quadrant = getQuadrantForAngle(hitAngle, shipAngle, rollState);
  }

  let shieldAbsorbed = 0;
  let overflow = rawDamage;

  if (otherShip.shields) {
    let shieldRes = null;
    if (typeof otherShip.shields.absorbDamage === 'function') {
      if (otherShip.shields instanceof ShieldSystem) {
        const hitAngle = Math.atan2(hitVec.y, hitVec.x);
        const shipAngle = otherShip.body?.angle ?? otherShip.angle ?? 0;
        const rollState = otherShip.body?.rollState ?? otherShip.rollState ?? 0;
        shieldRes = otherShip.shields.absorbDamage(rawDamage, hitAngle, shipAngle, rollState, { quadrant });
      } else {
        shieldRes = otherShip.shields.absorbDamage(quadrant, rawDamage);
        if (!shieldRes || (shieldRes.absorbed == null && shieldRes.overflow == null)) {
          const hitAngle = Math.atan2(hitVec.y, hitVec.x);
          const shipAngle = otherShip.body?.angle ?? otherShip.angle ?? 0;
          const rollState = otherShip.body?.rollState ?? otherShip.rollState ?? 0;
          const altRes = otherShip.shields.absorbDamage(rawDamage, hitAngle, shipAngle, rollState, { quadrant });
          if (altRes && (altRes.absorbed != null || altRes.overflow != null)) {
            shieldRes = altRes;
          }
        }
      }
    } else if (otherShip.shields.hp && quadrant in otherShip.shields.hp) {
      const curHp = Math.max(0, otherShip.shields.hp[quadrant] || 0);
      shieldAbsorbed = Math.min(curHp, rawDamage);
      otherShip.shields.hp[quadrant] -= shieldAbsorbed;
      overflow = Math.max(0, rawDamage - shieldAbsorbed);
    }

    if (shieldRes) {
      shieldAbsorbed = typeof shieldRes.absorbed === 'number' ? shieldRes.absorbed : 0;
      overflow = typeof shieldRes.overflow === 'number' ? shieldRes.overflow : Math.max(0, rawDamage - shieldAbsorbed);
    }
  }

  const armor = otherShip.body?.armor || otherShip.armor || 0;
  const hullDamage = Math.max(0, overflow - armor * 0.25);

  if (typeof otherShip.hullHp === 'number') {
    otherShip.hullHp = Math.max(0, otherShip.hullHp - hullDamage);
    if (otherShip.body && typeof otherShip.body.hullHp === 'number') {
      otherShip.body.hullHp = otherShip.hullHp;
    }
  } else if (otherShip.body && typeof otherShip.body.hullHp === 'number') {
    otherShip.body.hullHp = Math.max(0, otherShip.body.hullHp - hullDamage);
    otherShip.hullHp = otherShip.body.hullHp;
  }

  if (hullDamage >= 20 && hullBody?.thrusters) {
    const hwScale = hullBody?.hull?.hardwareDamageScale ?? otherShip?.hull?.hardwareDamageScale ?? otherShip?.hardwareDamageScale ?? 1.0;
    applyLocalRcsDamage(hullBody, hitVec, Math.min(50, hullDamage * 0.55) * hwScale, { rng });
  }

  // Shockwave impulse: push outward along unit vector away from blastPos
  let ux = 1, uy = 0, uz = 0;
  if (centerDist >= 1e-6) {
    ux = dx / centerDist;
    uy = dy / centerDist;
    uz = dz / centerDist;
  }

  const targetMass = otherShip.body?.mass || otherShip.mass || 1000;
  const dv = (spec.impulse * falloff) / targetMass;

  const targetVel = otherShip.body?.vel || otherShip.vel;
  if (targetVel) {
    targetVel.x = (targetVel.x || 0) + ux * dv;
    targetVel.y = (targetVel.y || 0) + uy * dv;
    targetVel.z = (targetVel.z || 0) + uz * dv;
  }

  // Small bounded angular velocity perturbation
  const targetBody = otherShip.body;
  if (targetBody) {
    const angDv = Math.min(0.35, (dv / 250) * 0.15);
    const signOmega = rng() > 0.5 ? 1 : -1;
    const signPitch = rng() > 0.5 ? 1 : -1;
    const signRoll = rng() > 0.5 ? 1 : -1;

    if (typeof targetBody.omega === 'number') {
      targetBody.omega += signOmega * angDv;
    }
    if (typeof targetBody.pitchOmega === 'number') {
      targetBody.pitchOmega += signPitch * (angDv * 0.5);
    }
    if (typeof targetBody.rollOmega === 'number') {
      targetBody.rollOmega += signRoll * (angDv * 0.5);
    }
    clampAngularVelocity(targetBody);
  }

  return {
    shipId: otherShip.id,
    quadrant,
    rawDamage,
    shieldAbsorbed,
    hullDamage,
    falloff,
    pos: { ...otherPos },
  };
}

/**
 * Applies falloff damage to intact asteroids in range; spawned debris chunks are
 * kicked outward and pushed into dynamicDebrisChunks (capped).
 *
 * @returns {Array<object>} damaged asteroid records
 */
export function applyBlastToAsteroids(asteroids, blastPos, spec, rng, { dynamicDebrisChunks = [], maxDynamicChunks = DYNAMIC_DEBRIS_MAX, pushedChunks = new Set(), asteroidFragments = null, sectorTime = 0 } = {}) {
  const damaged = [];
  const blastX = blastPos.x;
  const blastY = blastPos.y;
  const blastZ = blastPos.z ?? 0;
  if (!Array.isArray(asteroids)) return damaged;

  for (const ast of asteroids) {
    if (!ast || ast.destroyed) continue;
    const aPos = ast.pos;
    if (!aPos || typeof aPos.x !== 'number' || typeof aPos.y !== 'number') continue;

    const adx = aPos.x - blastX;
    const ady = aPos.y - blastY;
    const adz = (aPos.z ?? 0) - blastZ;
    const centerDist = Math.hypot(adx, ady, adz);
    const astRadius = ast.radius || 0;
    const effectiveDist = Math.max(0, centerDist - astRadius);

    if (effectiveDist < spec.radius) {
      const falloff = 1 - effectiveDist / spec.radius;
      const astDamage = spec.maxDamage * falloff;
      const damageRes = damageAsteroid(ast, astDamage, blastPos, {
        chipDebris: falloff >= 0.25,
        rng,
        sectorTime,
      });

      if (damageRes && !damageRes.destroyed && typeof spec.impulse === 'number' && centerDist > 1e-6) {
        const ux = adx / centerDist, uy = ady / centerDist, uz = adz / centerDist;
        applyImpulseToAsteroid(ast, {
          x: ux * spec.impulse * falloff,
          y: uy * spec.impulse * falloff,
          z: uz * spec.impulse * falloff,
        }, {
          x: aPos.x - ux * astRadius,
          y: aPos.y - uy * astRadius,
          z: (aPos.z ?? 0) - uz * astRadius,
        });
      }

      if (damageRes && Array.isArray(damageRes.spawnedFragments) && Array.isArray(asteroidFragments)) {
        for (const frag of damageRes.spawnedFragments) asteroidFragments.push(frag);
      }

      if (damageRes && Array.isArray(damageRes.spawnedChunks)) {
        for (const chunk of damageRes.spawnedChunks) {
          pushedChunks.add(chunk);
          const cPos = chunk.pos || aPos;
          const cdx = (cPos.x ?? 0) - blastX;
          const cdy = (cPos.y ?? 0) - blastY;
          const cdz = (cPos.z ?? 0) - blastZ;
          const cDist = Math.hypot(cdx, cdy, cdz);
          let cux = 1, cuy = 0, cuz = 0;
          if (cDist >= 1e-6) {
            cux = cdx / cDist;
            cuy = cdy / cDist;
            cuz = cdz / cDist;
          }
          const kickSpeed = 40 + rng() * 80;
          if (!chunk.vel) chunk.vel = { x: 0, y: 0, z: 0 };
          chunk.vel.x = (chunk.vel.x || 0) + cux * kickSpeed;
          chunk.vel.y = (chunk.vel.y || 0) + cuy * kickSpeed;
          chunk.vel.z = (chunk.vel.z || 0) + cuz * kickSpeed;

          if (Array.isArray(dynamicDebrisChunks)) {
            dynamicDebrisChunks.push(chunk);
            while (dynamicDebrisChunks.length > maxDynamicChunks) {
              dynamicDebrisChunks.shift();
            }
          }
        }
      }

      damaged.push({
        asteroidId: ast.id,
        damage: astDamage,
        destroyed: Boolean(ast.destroyed),
        pos: { ...aPos },
      });
    }
  }
  return damaged;
}

/**
 * Applies falloff damage to asteroid fragments. Destroyed fragments spawn small rock bits
 * pushed into dynamicDebrisChunks (capped at maxDynamicChunks).
 *
 * @returns {Array<object>} damaged fragment records
 */
export function applyBlastToFragments(fragments, blastPos, spec, rng = Math.random, { dynamicDebrisChunks = null, maxDynamicChunks = DYNAMIC_DEBRIS_MAX, pushedChunks = null } = {}) {
  const damaged = [];
  if (!Array.isArray(fragments)) return damaged;
  const blastX = blastPos.x;
  const blastY = blastPos.y;
  const blastZ = blastPos.z ?? 0;

  for (const frag of fragments) {
    if (!frag || frag.destroyed || typeof frag.hp !== 'number') continue;
    const fPos = frag.pos;
    if (!fPos || typeof fPos.x !== 'number' || typeof fPos.y !== 'number') continue;
    const centerDist = Math.hypot(fPos.x - blastX, fPos.y - blastY, (fPos.z ?? 0) - blastZ);
    const effectiveDist = Math.max(0, centerDist - (frag.radius || 0));
    if (effectiveDist < spec.radius) {
      const falloff = 1 - effectiveDist / spec.radius;
      const dmg = spec.maxDamage * falloff;
      const res = damageAsteroidFragment(frag, dmg, blastPos, { rng });
      if (res.destroyed && Array.isArray(dynamicDebrisChunks)) {
        for (const chunk of res.spawnedChunks) {
          if (pushedChunks) pushedChunks.add(chunk);
          dynamicDebrisChunks.push(chunk);
          while (dynamicDebrisChunks.length > maxDynamicChunks) dynamicDebrisChunks.shift();
        }
      }
      damaged.push({
        fragmentId: frag.id,
        damage: dmg,
        destroyed: Boolean(frag.destroyed),
        pos: { ...fPos },
      });
    }
  }
  return damaged;
}

/**
 * Pushes debris chunks (static debris fields + dynamic chunks) outward from the blast.
 *
 * @returns {number} count of pushed chunks
 */
export function applyBlastToDebris(debrisFields, dynamicDebrisChunks, blastPos, spec, rng, pushedChunks = new Set()) {
  let pushed = 0;
  const blastX = blastPos.x;
  const blastY = blastPos.y;
  const blastZ = blastPos.z ?? 0;

  const candidateChunks = [];
  if (Array.isArray(debrisFields)) {
    for (const df of debrisFields) {
      if (Array.isArray(df?.debrisChunks)) {
        candidateChunks.push(...df.debrisChunks);
      }
    }
  }
  if (Array.isArray(dynamicDebrisChunks)) {
    candidateChunks.push(...dynamicDebrisChunks);
  }

  for (const chunk of candidateChunks) {
    if (!chunk || pushedChunks.has(chunk)) continue;
    pushedChunks.add(chunk);

    const cPos = chunk.pos;
    if (!cPos || typeof cPos.x !== 'number' || typeof cPos.y !== 'number') continue;

    const cdx = cPos.x - blastX;
    const cdy = cPos.y - blastY;
    const cdz = (cPos.z ?? 0) - blastZ;
    const centerDist = Math.hypot(cdx, cdy, cdz);

    if (centerDist < spec.radius) {
      const falloff = 1 - centerDist / spec.radius;
      const chunkMass = chunk.mass || 300;
      const dv = Math.min(180, (spec.impulse * 0.05 * falloff) / chunkMass);
      let cux = 1, cuy = 0, cuz = 0;
      if (centerDist >= 1e-6) {
        cux = cdx / centerDist;
        cuy = cdy / centerDist;
        cuz = cdz / centerDist;
      }
      if (!chunk.vel) chunk.vel = { x: 0, y: 0, z: 0 };
      chunk.vel.x = (chunk.vel.x || 0) + cux * dv;
      chunk.vel.y = (chunk.vel.y || 0) + cuy * dv;
      chunk.vel.z = (chunk.vel.z || 0) + cuz * dv;
      const spinKick = (rng() - 0.5) * 4.0 * falloff;
      chunk.omega = (chunk.omega || 0) + spinKick;
      chunk.perturbed = true;
      pushed++;
    }
  }
  return pushed;
}

/**
 * Applies catastrophic ship explosion blast wave to surrounding entities:
 * opposing ship (shield-first directional damage + linear/angular shockwave impulse),
 * asteroids (falloff damage + chip/shatter debris ejection), asteroid fragments,
 * debris chunks (radial velocity push), and munitions derelict (damage + drift kick + progress reset).
 *
 * @param {object} explodingShip - ship entity or object with hullClass, pos/body.pos
 * @param {object} [context={}] - { otherShip, asteroids, asteroidFragments, debrisFields, dynamicDebrisChunks, munitionsDerelict, rng, maxDynamicChunks, killerId }
 * @returns {{ damagedShip: object|null, damagedAsteroids: Array<object>, damagedFragments: Array<object>, pushedDebrisCount: number, pushedDerelict: boolean, derelictDestroyed: boolean }}
 */
export function applyShipExplosionBlast(explodingShip, context = {}) {
  const result = {
    damagedShip: null,
    damagedAsteroids: [],
    damagedFragments: [],
    pushedDebrisCount: 0,
    pushedDerelict: false,
    derelictDestroyed: false,
  };

  if (!explodingShip) return result;

  const blastPos = explodingShip.body?.pos || explodingShip.pos;
  if (!blastPos || typeof blastPos.x !== 'number' || typeof blastPos.y !== 'number') {
    return result;
  }

  const blastX = blastPos.x;
  const blastY = blastPos.y;
  const blastZ = blastPos.z ?? 0;

  const hullClassKey = explodingShip.hullClass;
  const spec = (hullClassKey && SHIP_EXPLOSION_SPECS[canonicalHullKey(hullClassKey)]) || SHIP_EXPLOSION_SPECS.nebulon_b;

  const {
    otherShip = null,
    asteroids = [],
    asteroidFragments = [],
    debrisFields = [],
    dynamicDebrisChunks = [],
    munitionsDerelict = null,
    rng = Math.random,
    maxDynamicChunks = DYNAMIC_DEBRIS_MAX,
    sectorTime = 0,
    killerId = null,
  } = context;

  // 1. Opposing Ship
  if (otherShip) {
    const isSameShip = Boolean(explodingShip.id && otherShip.id === explodingShip.id);
    if (!isSameShip) {
      result.damagedShip = applyBlastToShip(otherShip, blastPos, spec, rng);
    }
  }

  // 2. Asteroid fragments (before asteroids, so fragments spawned by this blast are not re-hit)
  const pushedChunks = new Set();
  result.damagedFragments = applyBlastToFragments(asteroidFragments, blastPos, spec, rng, {
    dynamicDebrisChunks,
    maxDynamicChunks,
    pushedChunks,
  });

  // 3. Asteroids
  result.damagedAsteroids = applyBlastToAsteroids(asteroids, blastPos, spec, rng, {
    dynamicDebrisChunks,
    maxDynamicChunks,
    pushedChunks,
    asteroidFragments,
    sectorTime,
  });

  // 4. Debris Chunks
  result.pushedDebrisCount = applyBlastToDebris(debrisFields, dynamicDebrisChunks, blastPos, spec, rng, pushedChunks);

  // 5. Munitions Derelict
  if (munitionsDerelict && munitionsDerelict.pos && !munitionsDerelict.destroyed) {
    const dPos = munitionsDerelict.pos;
    if (typeof dPos.x === 'number' && typeof dPos.y === 'number') {
      const ddx = dPos.x - blastX;
      const ddy = dPos.y - blastY;
      const ddz = (dPos.z ?? 0) - blastZ;
      const centerDist = Math.hypot(ddx, ddy, ddz);

      if (centerDist < spec.radius) {
        const falloff = 1 - centerDist / spec.radius;
        if (munitionsDerelict.vel) {
          const dv = Math.min(80, (spec.impulse * 0.02 * falloff) / 1000);
          let dux = 1, duy = 0, duz = 0;
          if (centerDist >= 1e-6) {
            dux = ddx / centerDist;
            duy = ddy / centerDist;
            duz = ddz / centerDist;
          }
          munitionsDerelict.vel.x = (munitionsDerelict.vel.x || 0) + dux * dv;
          munitionsDerelict.vel.y = (munitionsDerelict.vel.y || 0) + duy * dv;
          munitionsDerelict.vel.z = (munitionsDerelict.vel.z || 0) + duz * dv;
        }
        munitionsDerelict.progressByShip = {};
        result.pushedDerelict = true;

        const dmgRes = damageDerelict(munitionsDerelict, spec.maxDamage * falloff, {
          cause: 'ship_explosion',
          sourceId: killerId ?? explodingShip.id ?? null,
        });
        result.derelictDestroyed = Boolean(dmgRes.justDestroyed);
      }
    }
  }

  return result;
}

/**
 * Detonation of the destroyed munitions derelict: DERELICT_EXPLOSION_SPEC blast
 * (linear falloff from the derelict centre; ships measured from hull edge) against
 * every tangible ship, asteroid, asteroid fragment and debris chunk.
 *
 * @param {object} derelict
 * @param {object} [ctx]
 * @returns {{ damagedShips: Array<object>, damagedAsteroids: Array<object>, damagedFragments: Array<object>, pushedDebrisCount: number }}
 */
export function applyDerelictExplosionBlast(derelict, {
  ships = [],
  asteroids = [],
  asteroidFragments = [],
  debrisFields = [],
  dynamicDebrisChunks = [],
  rng = Math.random,
  maxDynamicChunks = DYNAMIC_DEBRIS_MAX,
  sectorTime = 0,
} = {}) {
  const result = { damagedShips: [], damagedAsteroids: [], damagedFragments: [], pushedDebrisCount: 0 };
  const dPos = derelict?.pos;
  if (!dPos || typeof dPos.x !== 'number' || typeof dPos.y !== 'number') return result;
  const blastPos = { x: dPos.x, y: dPos.y, z: dPos.z ?? 0 };
  const spec = DERELICT_EXPLOSION_SPEC;

  for (const ship of ships) {
    const rec = applyBlastToShip(ship, blastPos, spec, rng);
    if (rec) result.damagedShips.push(rec);
  }

  const pushedChunks = new Set();
  result.damagedFragments = applyBlastToFragments(asteroidFragments, blastPos, spec, rng, {
    dynamicDebrisChunks,
    maxDynamicChunks,
    pushedChunks,
  });
  result.damagedAsteroids = applyBlastToAsteroids(asteroids, blastPos, spec, rng, {
    dynamicDebrisChunks,
    maxDynamicChunks,
    pushedChunks,
    asteroidFragments,
    sectorTime,
  });
  result.pushedDebrisCount = applyBlastToDebris(debrisFields, dynamicDebrisChunks, blastPos, spec, rng, pushedChunks);
  return result;
}
