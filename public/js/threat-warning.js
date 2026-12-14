/**
 * BROADSIDE HYPERION — Enemy Railgun / Wave Motion Gun Threat Warning (pure)
 *
 * Evaluates whether the enemy ship is charging (or holding armed charge on)
 * its Heavy Railgun / Dreadnought Main Gun within range, and computes how
 * closely its aim aligns with our ship's direct LOS or 900 m/s lead vector
 * to drive Helm audio/HUD warning urgency.
 */

import { computeTargetLeadAim } from './gunnery-targeting.js';
import { isHull, hullCap } from '../../shared/hulls/hull-registry.js';

export const RAILGUN_SLUGS_SPEED = 900;

function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

function dirFromYawPitch(yaw, pitch) {
  const cp = Math.cos(pitch || 0);
  return {
    x: cp * Math.cos(yaw || 0),
    y: cp * Math.sin(yaw || 0),
    z: Math.sin(pitch || 0),
  };
}

function isShipAliveAndTangible(ship) {
  if (!ship || !ship.pos || ship.destroyed) return false;
  if (ship.hullHp != null && ship.hullHp <= 0) return false;
  if (ship.hyperspace?.state === 'jumping') return false;
  if (ship.wormhole?.state === 'transit') return false;
  return true;
}

/**
 * Evaluates enemy railgun / Wave Motion Gun threat toward `myShip`.
 *
 * @param {object|null} myShip - Player team ship snapshot
 * @param {object|null} enemyShip - Opposing team ship snapshot
 * @param {object|null} snapshot - Full room snapshot
 * @returns {object} Threat telemetry (`{ active: false }` when inactive)
 */
export function evaluateRailgunThreat(myShip, enemyShip, snapshot) {
  if (!snapshot || snapshot.state !== 'playing' || snapshot.replayActive) {
    return { active: false };
  }
  if (!isShipAliveAndTangible(myShip) || !isShipAliveAndTangible(enemyShip)) {
    return { active: false };
  }
  if (myShip.sensorsOnline === false || myShip.targetAvailable === false) {
    return { active: false };
  }
  if (
    myShip.inNebula === true ||
    myShip.targetHiddenInNebula === true ||
    myShip.enemyHidden === true ||
    myShip.enemyHiddenInNebula === true ||
    enemyShip.inNebula === true ||
    enemyShip.enemyHiddenInNebula === true
  ) {
    return { active: false };
  }
  if (enemyShip.weaponsOnline === false) {
    return { active: false };
  }
  if (
    enemyShip.hasRailgun === false ||
    enemyShip.weapons?.hasRailgun === false ||
    hullCap(enemyShip.hullClass, 'weapons.hasRailgun', true) === false
  ) {
    return { active: false };
  }

  const w = enemyShip.weapons || {};
  const railgunHealth = w.railgunHealth ?? w.railgunHardware?.health ?? 100;
  if (railgunHealth <= 0 || w.railgunJammed) {
    return { active: false };
  }

  const chargeProgress = clamp(Number(w.chargeProgress) || 0, 0, 1);
  const charging = Boolean(w.charging);
  const isArmed = chargeProgress >= 0.999;
  if (!(charging && chargeProgress > 0.02) && !isArmed) {
    return { active: false };
  }

  const isYamato = isHull(enemyShip.hullClass, 'yamato'); // ship-specific: Yamato Wave Motion Gun threat
  const isFixedBow = Boolean(isYamato || isHull(enemyShip.hullClass, 'rocinante') || w.mainGun?.fixed || w.mainGun); // ship-specific: fixed bow railgun hulls
  const maxRange = Number(w.railgunMaxRange) || (isYamato ? 6750 : 4500);

  const myPos = myShip.pos;
  const enemyPos = enemyShip.pos;
  const dx = (myPos.x ?? 0) - (enemyPos.x ?? 0);
  const dy = (myPos.y ?? 0) - (enemyPos.y ?? 0);
  const dz = (myPos.z ?? 0) - (enemyPos.z ?? 0);
  const dist = Math.hypot(dx, dy, dz);
  if (dist <= 1 || dist > maxRange) {
    return { active: false };
  }

  // Enemy gun pointing vector: Dreadnought Wave Motion Gun and Corvette Railgun are bow-fixed;
  // Frigate Heavy Railgun slews on its turret gimbal.
  const gunYaw = isFixedBow
    ? (enemyShip.angle ?? 0)
    : (w.railgunAngle ?? w.turretAngle ?? enemyShip.angle ?? 0);
  const gunPitch = isFixedBow
    ? (enemyShip.pitch ?? 0)
    : (w.railgunPitch ?? w.turretPitch ?? enemyShip.pitch ?? 0);
  const gunDir = dirFromYawPitch(gunYaw, gunPitch);

  const losDir = { x: dx / dist, y: dy / dist, z: dz / dist };
  const losDot = clamp(gunDir.x * losDir.x + gunDir.y * losDir.y + gunDir.z * losDir.z, -1, 1);
  const losErr = Math.acos(losDot);

  let leadErr = losErr;
  const lead = computeTargetLeadAim(
    enemyPos,
    enemyShip.vel || { x: 0, y: 0, z: 0 },
    myPos,
    myShip.vel || { x: 0, y: 0, z: 0 },
    RAILGUN_SLUGS_SPEED,
    true,
  );
  if (lead && Number.isFinite(lead.aimAngle) && Number.isFinite(lead.aimPitch)) {
    const leadDir = dirFromYawPitch(lead.aimAngle, lead.aimPitch);
    const leadDot = clamp(gunDir.x * leadDir.x + gunDir.y * leadDir.y + gunDir.z * leadDir.z, -1, 1);
    leadErr = Math.acos(leadDot);
  }

  const sightErrRad = Math.min(losErr, leadErr);
  const sightErrDeg = (sightErrRad * 180) / Math.PI;
  const sightProximity = Math.pow(1 - clamp((sightErrDeg - 2.5) / 57.5, 0, 1), 2.2);
  const inSights = sightErrDeg <= (isYamato ? 4.0 : 5.0);

  const beepIntervalMs = Math.round(1050 - 955 * sightProximity);
  const toneHz = isArmed ? 1360 : Math.round(520 + 660 * chargeProgress);
  const harmonicMix = isArmed
    ? 1.0
    : Math.max(0, Math.min(0.85, (chargeProgress - 0.15) / 0.85));
  const beepDurationSec = Number((0.065 - 0.020 * sightProximity).toFixed(3));
  const gain = Number((0.07 + 0.08 * sightProximity + 0.05 * chargeProgress).toFixed(3));

  return {
    active: true,
    isYamato,
    chargeProgress,
    armed: isArmed,
    sightErrRad,
    sightErrDeg,
    sightProximity,
    inSights,
    dist,
    maxRange,
    beepIntervalMs,
    toneHz,
    harmonicMix,
    beepDurationSec,
    gain,
  };
}
