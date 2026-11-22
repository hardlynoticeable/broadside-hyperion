/**
 * BROADSIDE HYPERION — Weapons, Ballistics & Point-Defense
 *
 * Implements ballistic velocity inheritance, quadratic lead targeting,
 * heat accumulation and coolant dissipation, Heavy Railgun charge-and-pierce,
 * finite torpedo magazines (heavy, EMP, swarm), and Point-Defense Flak.
 */

import { HULL_CLASSES, MAX_PITCH_RAD, ARENA_RADIUS, SHIP_PACING_SCALE, SHIP_EXPLOSION_SPECS, clampAngularVelocity } from '../physics/constants.js';
import { applyGravity } from '../physics/gravity.js';
import { checkCircleCollision } from '../physics/collisions.js';
import { isCapsuleHull, shipHitNormal, getShipAxisSegment, closestPointOnShipAxis } from '../physics/hull-shape.js';
import {
  createAsteroidDebrisChunks,
  createAsteroidFragments,
  DERELICT_MAX_HP,
  DYNAMIC_DEBRIS_MAX,
  STAGE1_BITS,
  STAGE1_BIT_SPEED,
  STAGE2_BITS,
} from '../world/sector-generator.js';
import { getQuadrantForAngle, DEFAULT_QUADRANT_SUBSYSTEMS, ShieldSystem } from './shields.js';
import { isShipIntangible } from '../systems/wormhole.js';
import { applyImpulseToAsteroid } from '../physics/rock-collisions.js';
import {
  DREADNOUGHT_TURRET_TRUNNION,
  DREADNOUGHT_TURRET_BARRELS,
  TURRET_YAW_SLEW,
  TURRET_ELEV_SLEW,
  TURRET_ON_TARGET_TOL,
  TURRET_LASER_DAMAGE,
  TURRET_LASER_HEAT,
  bodyToWorld,
  worldToBody,
  turretDesired,
  clampToArc,
  turretBodyDir,
  angleBetween,
  clampDirToCone,
  wrapAngle,
} from '../../public/js/dreadnought-spec.js';

export { SHIP_EXPLOSION_SPECS, DERELICT_MAX_HP };

export const DERELICT_HIT_RADIUS = 50;
export const DERELICT_EXPLOSION_SPEC = Object.freeze({ radius: 300, maxDamage: 120, impulse: 36000 });
export const FLAK_DERELICT_DAMAGE = 60;

let _projSeq = 0;

export const TORPEDO_MUZZLE_SPEED = 250 * SHIP_PACING_SCALE; // 150 m/s
export const RAILGUN_COOLDOWN_SEC = 1.5 / SHIP_PACING_SCALE; // 2.5 s -> 40% slower cadence
export const TORPEDO_COOLDOWN_SEC = 1.0 / SHIP_PACING_SCALE; // 5/3 s -> 40% slower cadence
export const TORPEDO_LIFETIME_SEC = 10.0 / SHIP_PACING_SCALE; // 50/3 s -> preserves ~2500m range at 150 m/s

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

export class WeaponSystem {
  /**
   * @param {string|object} hullClassKey - 'corvette' | 'frigate' | 'dreadnought'
   * @param {string} torpedoModule - 'heavy_torpedoes' | 'emp_torpedoes' | 'swarm_missiles'
   */
  constructor(hullClassKey = 'frigate', torpedoModule = 'heavy_torpedoes') {
    const hull = (typeof hullClassKey === 'object' && hullClassKey !== null)
      ? hullClassKey
      : (HULL_CLASSES[hullClassKey] || HULL_CLASSES.frigate);

    // Twin Pulse Lasers
    this.heat = 0;
    this.maxHeat = 100;
    this.overheated = false;
    this.overheatTimer = 0;
    this.cooldown = 0; // 4 shots/sec => 0.25s
    this.laserMuzzleSpeed = 600;
    this.laserBaseDamage = 18;
    this.laserShieldMultiplier = 2.0;
    this.laserHeatPerShot = 6;

    // Heavy Railgun
    this.charging = false;
    this.chargeProgress = 0;
    this.chargeTime = 1.2;
    this.railgunCooldown = 0;
    this.railgunCooldownSec = RAILGUN_COOLDOWN_SEC;
    this.mainGun = hull.mainGun || null;
    if (this.mainGun) {
      this.chargeTime = this.mainGun.chargeTime;
      this.railgunCooldownSec = this.mainGun.cooldown;
    }
    this.railgunMuzzleSpeed = 900;
    this.railgunLifetime = this.mainGun?.lifetime ?? 5.0;
    this.railgunMaxRange = this.railgunMuzzleSpeed * this.railgunLifetime;
    this.railgunBaseDamage = hull.mainGun ? hull.mainGun.baseDamage : 250;
    this.railgunLocalAngle = 0;
    this.railgunAngle = 0;
    this.railgunTargetAngle = 0;
    this.railgunLocalPitch = 0;
    this.railgunPitch = 0;
    this.railgunTargetPitch = 0;
    this.railgunSlewRate = RAILGUN_MAX_SLEW_RATE;
    this.railgunJammed = false;
    this.railgunHeat = 0;
    this.railgunOverheated = false;
    this.turretAngle = 0;
    this.turretPitch = 0;

    // Subsystem Hardware Health Trackers (100 = nominal, <= 15 = jammed/failing)
    this.railgunHardware = { health: 100 };
    this.laserHardware = { health: 100 };
    this.stabilizerHardware = { health: 100 };
    this.torpedoHardware = { health: 100 };
    this.flakHardware = { health: 100 };

    // Homing Torpedoes
    this.torpedoType = torpedoModule;
    let initialMag = hull.maxTorpedoes || 8;
    if (torpedoModule === 'swarm_missiles') {
      initialMag = 16;
    }
    this.magazine = initialMag;
    this.maxMagazine = initialMag;
    this.torpedoCooldown = 0;
    this.lockProgress = 0;
    this.lockedTargetId = null;
    this.torpedoHeat = 0;
    this.torpedoOverheated = false;

    // Point-Defense Flak
    this.flakCooldown = 0;
    this.flakCooldownSec = 2.0;
    this.burstRadius = 200;

    // Pinpoint Subsystem Targeting (e.g. 'bowPort', 'mainDrive', 'weapons_flak')
    this.targetedSubsystem = null;

    this.projectiles = [];

    // Movable laser turrets (dreadnought only; undefined for other hulls)
    if (Array.isArray(hull.turrets)) {
      this.turrets = hull.turrets.map((mount) => ({
        id: mount.id,
        mount,
        yaw: mount.restYaw,
        elev: 0,
        desiredYaw: mount.restYaw,
        desiredElev: 0,
        inArc: false,
        onTarget: false,
        firing: false,
      }));
    }
  }

  /**
   * Slews every laser turret toward the aim convergence point and refreshes inArc/onTarget.
   * No-op for hulls without turrets.
   *
   * @param {number} dt
   * @param {object} body - { pos, angle, pitch, rollAngle }
   * @param {number} aimAngle - world yaw of the aim direction
   * @param {number} [aimPitch=0] - world pitch of the aim direction
   * @param {number} [convergenceRange=1000] - clamped to [300, 1500] m
   * @param {object} [powerMap={}]
   */
  updateTurrets(dt, body, aimAngle, aimPitch = 0, convergenceRange = 1000, powerMap = {}) {
    if (!this.turrets) return;
    const pose = { angle: body.angle ?? 0, pitch: body.pitch ?? 0, rollAngle: body.rollAngle ?? 0 };
    const range = Math.min(1500, Math.max(300, Number.isFinite(convergenceRange) ? convergenceRange : 1000));
    const ap = aimPitch || 0;
    const ay = aimAngle ?? pose.angle;
    const bx = body.pos.x, by = body.pos.y, bz = body.pos.z ?? 0;
    const px = bx + Math.cos(ap) * Math.cos(ay) * range;
    const py = by + Math.cos(ap) * Math.sin(ay) * range;
    const pz = bz + Math.sin(ap) * range;

    const health = this.laserHardware?.health ?? 100;
    const powered = (powerMap?.weapons_laser || 0) > 0;
    const coolantVal = powerMap?.coolantMap?.weapons_laser ?? 1.0;
    const thermalEff = 0.4 + 0.6 * Math.max(0, coolantVal);
    const rateMult = Math.max(0.15, health / 100) * (powered ? thermalEff : 0.2);
    const yawRate = TURRET_YAW_SLEW * rateMult;
    const elevRate = TURRET_ELEV_SLEW * rateMult;

    for (const t of this.turrets) {
      const m = t.mount;
      const mw = bodyToWorld(m, pose);
      const dir = worldToBody({ x: px - (bx + mw.x), y: py - (by + mw.y), z: pz - (bz + mw.z) }, pose);
      const des = turretDesired(m, dir);
      const clamped = clampToArc(m, des.yaw, des.elev);
      t.desiredYaw = des.yaw;
      t.desiredElev = des.elev;
      t.inArc = clamped.inArc;

      // Yaw: slew in arc-relative space so the turret never sweeps through its rear dead zone.
      const curRel = wrapAngle(t.yaw - m.restYaw);
      const tgtRel = wrapAngle(clamped.yaw - m.restYaw);
      const maxYaw = yawRate * dt;
      let newRel;
      if (Math.abs(curRel) > m.yawHalfArc + 1e-9 || Math.abs(tgtRel) > m.yawHalfArc + 1e-9) {
        newRel = curRel + Math.min(maxYaw, Math.max(-maxYaw, wrapAngle(tgtRel - curRel)));
      } else {
        newRel = curRel + Math.min(maxYaw, Math.max(-maxYaw, tgtRel - curRel));
      }
      t.yaw = wrapAngle(m.restYaw + newRel);
      const maxElev = elevRate * dt;
      t.elev += Math.min(maxElev, Math.max(-maxElev, clamped.elev - t.elev));

      t.onTarget = t.inArc
        && angleBetween(turretBodyDir(t.yaw, t.elev), dir) <= TURRET_ON_TARGET_TOL;
      t.firing = false;
    }
  }

  /**
   * Fires one laser volley. Hulls without turrets behave exactly like fireLaser.
   *
   * @returns {{ projectiles: object[], turretIds: string[] }}
   */
  fireLaserVolley(body, aimAngle, power = 1.0, aimPitch = 0) {
    if (!this.turrets) {
      const p = this.fireLaser(body, aimAngle, power, aimPitch);
      return { projectiles: p ? [p] : [], turretIds: [] };
    }
    if (this.cooldown > 0 || power <= 0 || (this.laserHardware?.health ?? 100) <= 0) {
      return { projectiles: [], turretIds: [] };
    }
    const ready = this.turrets.filter((t) => t.onTarget);
    if (ready.length === 0) return { projectiles: [], turretIds: [] };

    const pose = { angle: body.angle ?? 0, pitch: body.pitch ?? 0, rollAngle: body.rollAngle ?? 0 };
    const wasOverheated = this.overheated;
    const perBolt = TURRET_LASER_DAMAGE * power * (wasOverheated ? 0.5 : 1);
    const totalHeat = TURRET_LASER_HEAT * ready.length;
    if (wasOverheated) {
      this.cooldown = 0.65;
      this.heat = Math.min(this.maxHeat, this.heat + totalHeat);
    } else {
      this.cooldown = 0.25;
      this.heat += totalHeat;
      if (this.heat >= this.maxHeat) {
        this.heat = this.maxHeat;
        this.overheated = true;
        this.overheatTimer = 3.0;
      }
    }

    this.turretAngle = aimAngle;
    this.turretPitch = aimPitch || 0;
    const z0 = body.pos.z ?? 0;
    const projectiles = [];
    const turretIds = [];
    for (const t of this.turrets) {
      t.firing = false;
    }
    for (const t of ready) {
      const m = t.mount;
      const tr = DREADNOUGHT_TURRET_TRUNNION[m.kind] || DREADNOUGHT_TURRET_TRUNNION.main;
      const bodyDir = turretBodyDir(t.yaw, t.elev);
      const barrelLen = (DREADNOUGHT_TURRET_BARRELS[m.kind] || DREADNOUGHT_TURRET_BARRELS.main).length;
      // Origin = centre-barrel MUZZLE: trunnion (rotated by yaw) plus the barrel direction * length.
      const local = {
        x: m.x + tr[0] * Math.cos(t.yaw) + bodyDir.x * barrelLen,
        y: m.y + tr[0] * Math.sin(t.yaw) + bodyDir.y * barrelLen,
        z: m.z + tr[2] + bodyDir.z * barrelLen,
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
        lifetime: 2.5,
        radius: 4,
        turretId: t.id,
      });
      turretIds.push(t.id);
      t.firing = true;
    }
    this.projectiles.push(...projectiles);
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
    const health = this.railgunHardware?.health ?? 100;

    if (health <= RAILGUN_JAM_THRESHOLD) {
      this.railgunJammed = true;
      this.railgunSlewRate = 0;
    } else {
      this.railgunJammed = false;
      const powered = (powerMap?.weapons_railgun || 0) > 0;
      const coolantVal = powerMap?.coolantMap?.weapons_railgun ?? 1.0;
      const thermalEff = 0.4 + 0.6 * Math.max(0, coolantVal);
      const overheatMult = this.railgunOverheated ? 0.35 : 1.0;
      this.railgunSlewRate = RAILGUN_MAX_SLEW_RATE * Math.max(0.15, health / 100) * (powered ? thermalEff : 0.2) * overheatMult;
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
    this.charging = true;
  }

  /**
   * Cancels/stops charging the Heavy Railgun.
   */
  stopRailgunCharge() {
    this.charging = false;
    if (this.chargeProgress < 1.0) {
      this.chargeProgress = 0;
    }
  }

  /** Dumps any stored railgun / main-gun charge, including a full charge (target left range). */
  dischargeRailgun() {
    this.charging = false;
    this.chargeProgress = 0;
  }

  /**
   * Releases charged Heavy Railgun slug.
   * Requires chargeProgress >= 1.0.
   *
   * @param {object} ship - { id, pos, vel }
   * @param {number} aimAngle - world angle
   * @param {number} [power=1.0] - weapon power
   * @param {number} [aimPitch=0] - world pitch
   * @returns {object|null} fired railgun slug or null
   */
  releaseRailgun(ship, aimAngle, power = 1.0, aimPitch = 0) {
    if (this.chargeProgress < 1.0 || this.railgunCooldown > 0 || (this.railgunHardware?.health ?? 100) <= 0) {
      return null;
    }

    this.charging = false;
    this.chargeProgress = 0;
    this.railgunCooldown = this.railgunCooldownSec;

    let effectiveAngle = aimAngle !== undefined && aimAngle !== null ? aimAngle : this.railgunAngle;
    let effectivePitch = aimPitch !== undefined && aimPitch !== null ? aimPitch : (this.railgunPitch || 0);

    const effectivePower = power > 0 ? power : 1.0;
    const damage = this.railgunBaseDamage * effectivePower;
    let dirX = Math.cos(effectivePitch) * Math.cos(effectiveAngle);
    let dirY = Math.cos(effectivePitch) * Math.sin(effectiveAngle);
    let dirZ = Math.sin(effectivePitch);

    let originOffset = null;
    if (this.mainGun) {
      const pose = { angle: ship.angle ?? 0, pitch: ship.pitch ?? 0, rollAngle: ship.rollAngle ?? 0 };
      const nose = bodyToWorld({ x: 1, y: 0, z: 0 }, pose);
      const jammed = this.railgunJammed || (this.railgunHardware?.health ?? 100) <= RAILGUN_JAM_THRESHOLD;
      const d = clampDirToCone({ x: dirX, y: dirY, z: dirZ }, nose, jammed ? 0 : this.mainGun.coneHalfAngle);
      dirX = d.x; dirY = d.y; dirZ = d.z;
      effectiveAngle = Math.atan2(dirY, dirX);
      effectivePitch = Math.atan2(dirZ, Math.hypot(dirX, dirY));
      originOffset = bodyToWorld({ x: this.mainGun.x, y: this.mainGun.y, z: this.mainGun.z }, pose);
    }

    const vx = (ship.vel.x ?? 0) + dirX * this.railgunMuzzleSpeed;
    const vy = (ship.vel.y ?? 0) + dirY * this.railgunMuzzleSpeed;
    const vz = (ship.vel.z ?? 0) + dirZ * this.railgunMuzzleSpeed;

    const slug = {
      id: 'railgun_' + Date.now() + '_' + (++_projSeq) + '_' + Math.random().toString(36).slice(2, 7),
      type: 'railgun',
      shooterId: ship.id,
      pos: originOffset
        ? { x: ship.pos.x + originOffset.x, y: ship.pos.y + originOffset.y, z: (ship.pos.z ?? 0) + originOffset.z }
        : { x: ship.pos.x, y: ship.pos.y, z: ship.pos.z ?? 0 },
      vel: { x: vx, y: vy, z: vz },
      speed: this.railgunMuzzleSpeed,
      aimAngle: effectiveAngle,
      aimPitch: effectivePitch,
      damage,
      mass: 50,
      targetedSubsystem: this.targetedSubsystem,
      lifetime: this.railgunLifetime,
      radius: this.mainGun ? this.mainGun.slugRadius : 6,
    };
    if (this.mainGun) slug.mainGun = true;

    this.projectiles.push(slug);
    return slug;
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
    if (this.magazine <= 0 || this.torpedoCooldown > 0 || power <= 0 || (this.torpedoHardware?.health ?? 100) <= 0) {
      return null;
    }

    this.magazine--;
    this.torpedoCooldown = TORPEDO_COOLDOWN_SEC;

    let damage = 400;
    let turnRate = 2.0;
    let empDuration = 0;

    if (this.torpedoType === 'emp_torpedoes') {
      damage = 150;
      empDuration = 8.0;
    } else if (this.torpedoType === 'swarm_missiles') {
      damage = 70;
      turnRate = 3.5;
    }

    turnRate *= SHIP_PACING_SCALE;

    if (power > 1.0) {
      damage *= power;
      turnRate *= Math.min(1.5, power);
    }

    const muzzleSpeed = TORPEDO_MUZZLE_SPEED;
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
      pos: { x: ship.pos.x, y: ship.pos.y, z: ship.pos.z ?? 0 },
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
   * Resupplies torpedo magazine (e.g. from Munitions Derelict via Cargo Tractor).
   * Capped at maxMagazine + 6.
   *
   * @param {number} [amount=3]
   * @returns {number} new magazine count
   */
  resupplyTorpedoes(amount = 3) {
    this.magazine = Math.min(this.magazine + amount, this.maxMagazine + 6);
    return this.magazine;
  }

  /**
   * Computes current Flak Cannon operational state, scaled burst radius,
   * intercept probability, and derelict damage from health, power, and coolant.
   *
   * @param {object|null} [powerMap=null]
   * @returns {{
   *   online: boolean,
   *   health: number,
   *   power: number,
   *   coolant: number,
   *   effectiveness: number,
   *   effectiveRadius: number,
   *   interceptChance: number,
   *   derelictDamage: number
   * }}
   */
  getFlakStatus(powerMap = null) {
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
    const online = health > 0 && power > 0 && coolant > 0;
    const effectiveness = online ? (health / 100) * power : 0;
    return {
      online,
      health,
      power,
      coolant,
      effectiveness,
      effectiveRadius: online ? this.burstRadius * effectiveness : 0,
      interceptChance: online ? Math.min(1.0, effectiveness) : 0,
      derelictDamage: online ? FLAK_DERELICT_DAMAGE * effectiveness : 0,
    };
  }

  /**
   * Detonates Point-Defense Flak around the ship.
   * Requires flak health > 0, power > 0, and coolant > 0 when a powerMap is supplied.
   * Effective burst radius, torpedo intercept probability, and derelict damage scale
   * with (flakHealth / 100) * power.
   *
   * @param {object} ship - { id, pos }
   * @param {Array<object>} [projectiles=[]] - list of active projectiles
   * @param {object|null} [derelict=null] - munitions derelict
   * @param {object|null} [options=null] - { powerMap, power, coolant, rng }
   * @returns {object} { fired, destroyedProjectiles, derelictDamage, effectiveRadius, interceptChance, effectiveness }
   */
  fireFlak(ship, projectiles = [], derelict = null, options = null) {
    let effectivePowerMap = null;
    if (options?.powerMap && typeof options.powerMap === 'object') {
      effectivePowerMap = options.powerMap;
    } else if (options && (options.power !== undefined || options.coolant !== undefined)) {
      effectivePowerMap = {
        weapons_flak: options.power ?? 1.0,
        coolantMap: { weapons_flak: options.coolant ?? 1.0 },
      };
    }

    const status = this.getFlakStatus(effectivePowerMap);
    if (!status.online) {
      return {
        fired: false,
        destroyedProjectiles: [],
        derelictDamage: null,
        effectiveRadius: 0,
        interceptChance: 0,
        effectiveness: 0,
      };
    }

    this.flakCooldown = this.flakCooldownSec ?? 2.0;
    const rng = typeof options?.rng === 'function' ? options.rng : Math.random;
    const destroyedProjectiles = [];

    const list = (projectiles && projectiles.length > 0) ? projectiles : this.projectiles;

    for (const p of list) {
      if (!p.destroyed && p.shooterId !== ship.id && (p.type === 'torpedo' || p.torpedoType)) {
        const dist = Math.hypot(p.pos.x - ship.pos.x, p.pos.y - ship.pos.y, (p.pos.z ?? 0) - (ship.pos.z ?? 0));
        if (dist <= status.effectiveRadius) {
          if (status.interceptChance >= 1.0 || rng() < status.interceptChance) {
            p.destroyed = true;
            destroyedProjectiles.push(p);
          }
        }
      }
    }

    let derelictDamage = null;
    if (derelict && !derelict.destroyed && derelict.pos && status.derelictDamage > 0) {
      const dd = Math.hypot(
        (derelict.pos.x ?? 0) - ship.pos.x,
        (derelict.pos.y ?? 0) - ship.pos.y,
        (derelict.pos.z ?? 0) - (ship.pos.z ?? 0)
      );
      if (dd <= status.effectiveRadius + DERELICT_HIT_RADIUS) {
        derelictDamage = damageDerelict(derelict, status.derelictDamage, {
          cause: 'flak',
          sourceId: ship.id ?? ship.body?.id ?? null,
          weapon: 'flak',
        });
      }
    }

    return {
      fired: true,
      destroyedProjectiles,
      derelictDamage,
      effectiveRadius: status.effectiveRadius,
      interceptChance: status.interceptChance,
      effectiveness: status.effectiveness,
    };
  }

  /**
   * Updates weapon cooldowns, heat cooling, railgun charge, and lockout states.
   *
   * @param {number} dt - timestep in seconds
   * @param {object} [powerMap={}] - subsystem power allocations
   * @param {number|boolean|undefined} [coolantFlow] - optional explicit coolant flow rate override
   */
  update(dt, powerMap = {}, coolantFlow = undefined) {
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

    const railgunThermalEff = 0.4 + 0.6 * Math.max(0, railgunCoolant);
    const torpThermalEff = 0.4 + 0.6 * Math.max(0, torpCoolant);
    const flakThermalEff = 0.4 + 0.6 * Math.max(0, flakCoolant);

    // Cooldown decrements
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.railgunCooldown = Math.max(0, this.railgunCooldown - dt);
    const torpOverheatMult = this.torpedoOverheated ? 0.30 : 1.0;
    this.torpedoCooldown = Math.max(0, this.torpedoCooldown - dt * torpThermalEff * torpOverheatMult);
    this.flakCooldown = Math.max(0, this.flakCooldown - dt * flakThermalEff);

    // Pulse Laser heat dissipation
    if (laserCoolant <= 0) {
      if (this.cooldown <= 0) {
        this.heat = Math.max(0, this.heat - 2.0 * dt);
      }
    } else {
      const coolingRate = 12.0 * laserCoolant;
      this.heat = Math.max(0, this.heat - coolingRate * dt);
    }

    if (this.overheated) {
      if (this.overheatTimer > 0) {
        this.overheatTimer = Math.max(0, this.overheatTimer - dt);
      }
      const canClear = laserCoolant <= 0
        ? this.heat <= 75
        : (this.overheatTimer <= 0 && this.heat <= 75);
      if (canClear) {
        this.overheated = false;
        this.overheatTimer = 0;
      }
    }

    // Heavy Railgun Thermal Management
    const railgunPower = powerMap.weapons_railgun ?? powerMap.weapons ?? 0;
    const railgunIntact = (this.railgunHardware?.health ?? 100) > 0;
    const isRailgunActive = (this.charging && railgunPower > 0 && railgunIntact) || this.railgunCooldown > 0;
    if (railgunCoolant < 0.5 && isRailgunActive) {
      const buildRate = 35.0;
      this.railgunHeat = Math.min(100, this.railgunHeat + buildRate * (1 - railgunCoolant) * dt);
    } else {
      const railgunCoolRate = railgunCoolant > 0 ? 12.0 * railgunCoolant : (isRailgunActive ? 0 : 2.0);
      this.railgunHeat = Math.max(0, this.railgunHeat - railgunCoolRate * dt);
    }
    if (this.railgunHeat >= 100) {
      this.railgunOverheated = true;
    } else if (this.railgunHeat <= 75) {
      this.railgunOverheated = false;
    }

    // Heavy Railgun charging
    if (this.charging) {
      if (!railgunIntact) {
        this.charging = false;
        if (this.chargeProgress < 1.0) this.chargeProgress = 0;
      } else if (railgunPower > 0) {
        if (this.chargeProgress < 1.0) {
          const overheatMult = this.railgunOverheated ? 0.30 : 1.0;
          this.chargeProgress = Math.min(1.0, this.chargeProgress + (dt / this.chargeTime) * railgunThermalEff * overheatMult);
        }
      }
    }

    // Homing Torpedo Thermal Management
    const isTorpActive = this.torpedoCooldown > 0;
    if (torpCoolant < 0.5 && isTorpActive) {
      const buildRate = 35.0;
      this.torpedoHeat = Math.min(100, this.torpedoHeat + buildRate * (1 - torpCoolant) * dt);
    } else {
      const torpCoolRate = torpCoolant > 0 ? 12.0 * torpCoolant : (isTorpActive ? 0 : 2.0);
      this.torpedoHeat = Math.max(0, this.torpedoHeat - torpCoolRate * dt);
    }
    if (this.torpedoHeat >= 100) {
      this.torpedoOverheated = true;
    } else if (this.torpedoHeat <= 75) {
      this.torpedoOverheated = false;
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

          const maxTurn = (p.turnRate || 2.0) * dt;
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
 * @param {object} targetGrid - ConduitGrid10x10 instance
 * @param {function} [rng=Math.random]
 * @param {object|null} [targetWeapons=null]
 * @param {object|null} [targetHyperspace=null]
 * @returns {object} { penetrated, absorbed, overflow, damagedSubsystem, brokenTiles }
 */
export function applyRailgunImpact(slug, targetShip, targetShields, targetGrid, rng = Math.random, targetWeapons = null, targetHyperspace = null) {
  const shipPos = targetShip.pos || targetShip.body?.pos || { x: 0, y: 0, z: 0 };
  const hullBody = targetShip.body || targetShip;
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

    const damageToAbsorb = Math.max(slug.damage, preHp);
    const absorbed = Math.min(preHp, damageToAbsorb);
    if (isOnline && absorbed > 0 && targetShields.hp && quad in targetShields.hp) {
      targetShields.hp[quad] -= absorbed;
    }
    const overflow = damageToAbsorb - absorbed;
    const shieldDepleted = (isOnline ? (targetShields.hp?.[quad] ?? 0) : 0) <= 0;
    const candidates = DEFAULT_QUADRANT_SUBSYSTEMS[quad];
    const damagedSubsystem = candidates ? candidates[Math.floor(rng() * candidates.length)] : null;

    shieldRes = {
      quadrant: quad,
      absorbed,
      overflow,
      shieldDepleted,
      powered: isPowered,
      damagedSubsystem,
    };
  }

  const overflow = shieldRes ? Math.max(0, slug.damage - preHp) : slug.damage;
  const absorbed = shieldRes ? Math.min(preHp, slug.damage) : 0;
  const penetrated = !shieldRes || shieldRes.overflow > 0 || shieldRes.shieldDepleted;

  let damagedSubsystem = null;
  let brokenTiles = [];

  const weapons = targetWeapons || targetShip?.weaponsRef || targetShip?.weapons || null;
  const hyperspaceState = targetHyperspace || targetShip?.hyperspace || null;

  if (penetrated) {
    // Deal hull damage
    if (typeof targetShip.hullHp === 'number') {
      targetShip.hullHp = Math.max(0, targetShip.hullHp - overflow);
    }

    // Damage targeted subsystem or default from shield quadrant
    damagedSubsystem = slug.targetedSubsystem || shieldRes?.damagedSubsystem || 'bowPort';
    if (targetShip.thrusters && targetShip.thrusters[damagedSubsystem]) {
      targetShip.thrusters[damagedSubsystem].health = Math.max(0, targetShip.thrusters[damagedSubsystem].health - 60);
    } else if (targetShip.mainDrive && damagedSubsystem === 'mainDrive') {
      targetShip.mainDrive.health = Math.max(0, targetShip.mainDrive.health - 60);
    }

    if (damagedSubsystem === 'weapons_railgun' && weapons?.railgunHardware) {
      weapons.railgunHardware.health = Math.max(0, weapons.railgunHardware.health - 55);
    } else if (damagedSubsystem === 'weapons_flak' && weapons?.flakHardware) {
      weapons.flakHardware.health = Math.max(0, weapons.flakHardware.health - 55);
    } else if (damagedSubsystem === 'sas_computer' && weapons?.stabilizerHardware) {
      weapons.stabilizerHardware.health = Math.max(0, weapons.stabilizerHardware.health - 55);
    } else if (damagedSubsystem === 'weapons_laser' && weapons?.laserHardware) {
      weapons.laserHardware.health = Math.max(0, weapons.laserHardware.health - 55);
    } else if (damagedSubsystem === 'weapons_torpedo' && weapons?.torpedoHardware) {
      weapons.torpedoHardware.health = Math.max(0, weapons.torpedoHardware.health - 55);
    } else if (damagedSubsystem === 'hyperspace' && hyperspaceState) {
      const roll = typeof rng === 'function' ? rng() : Math.random();
      const dmg = 25 + Math.floor(roll * 16);
      const currHealth = typeof hyperspaceState.health === 'number' ? hyperspaceState.health : 100;
      hyperspaceState.health = Math.max(0, currHealth - dmg);
    }

    // Breaks 1–3 tiles on the enemy's 10x10 Engineer grid scaled by overflow (overflow / 90)
    if (targetGrid && typeof targetGrid.damageRandomTiles === 'function') {
      const tileCount = Math.min(3, Math.max(1, Math.floor(overflow / 90)));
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
 * @param {object} targetGrid - ConduitGrid10x10
 * @returns {object} { absorbed, overflow, empApplied }
 */
export function applyTorpedoImpact(torpedo, targetShip, targetShields, targetGrid) {
  const shipPos = targetShip.pos || targetShip.body?.pos || { x: 0, y: 0, z: 0 };
  const hullBody = targetShip.body || targetShip;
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

    const damageToAbsorb = preHp > 0 ? Math.max(torpedo.damage, preHp) : torpedo.damage;
    const absorbed = Math.min(preHp, damageToAbsorb);
    if (isOnline && absorbed > 0 && targetShields.hp && quad in targetShields.hp) {
      targetShields.hp[quad] -= absorbed;
    }
    const overflow = damageToAbsorb - absorbed;
    const shieldDepleted = (isOnline ? (targetShields.hp?.[quad] ?? 0) : 0) <= 0;

    shieldRes = {
      quadrant: quad,
      absorbed,
      overflow,
      shieldDepleted,
      powered: isPowered,
    };
  }

  const overflow = shieldRes ? Math.max(0, torpedo.damage - preHp) : torpedo.damage;
  const absorbed = shieldRes ? Math.min(preHp, torpedo.damage) : 0;

  if (typeof targetShip.hullHp === 'number') {
    targetShip.hullHp = Math.max(0, targetShip.hullHp - overflow);
  }

  let brokenTiles = [];
  if (targetGrid && typeof targetGrid.damageRandomTiles === 'function' && overflow >= 90) {
    const tileCount = Math.min(3, Math.floor(overflow / 90));
    if (tileCount > 0) {
      brokenTiles = targetGrid.damageRandomTiles(tileCount);
    }
  }

  let empApplied = false;
  if (torpedo.torpedoType === 'emp_torpedoes' || torpedo.empDuration > 0) {
    if (targetGrid && typeof targetGrid.applyEmpBlast === 'function') {
      targetGrid.applyEmpBlast(4, 5, torpedo.empDuration || 8.0);
      empApplied = true;
    }
  }

  return {
    absorbed,
    overflow,
    empApplied,
    brokenTiles,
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

  if (opts.shatter) {
    asteroid.hp = 0;
  } else {
    asteroid.hp = Math.max(0, asteroid.hp - damage);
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

  return {
    hit: true,
    hp: asteroid.hp,
    maxHp: asteroid.maxHp,
    destroyed: Boolean(asteroid.destroyed),
    spawnedChunks,
    spawnedFragments,
  };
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
  return { hit: true, destroyed: Boolean(frag.destroyed), hp: frag.hp, spawnedChunks };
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
    const shipRadius = (otherShip.body?.length || otherShip.length || 60) * 0.4;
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
  const spec = (hullClassKey && SHIP_EXPLOSION_SPECS[hullClassKey]) || SHIP_EXPLOSION_SPECS.frigate;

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
