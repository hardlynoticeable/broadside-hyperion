/**
 * BROADSIDE HYPERION — Auto-Dodge Evasive RCS Controller (pure)
 *
 * Computes 3D evasive RCS commands (strafe, heave, rcsForward) and gentle
 * broadside alignment (turn, pitch) using physical RCS banks only.
 * Respects individual jet health, hull hit volumes, enemy line-of-sight/charge,
 * and nearby sector hazards (asteroids, fragments, black holes, arena rim).
 */

import { worldToBody } from '../../public/js/dreadnought-spec.js';
import { isCapsuleHull } from './hull-shape.js';
import { ARENA_RADIUS } from './constants.js';

function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

function normalizeAngle(a) {
  let d = a % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d < -Math.PI) d += 2 * Math.PI;
  return d;
}

function normVec(v) {
  const m = Math.hypot(v.x, v.y, v.z || 0);
  if (m < 1e-8) return { x: 0, y: 0, z: 0 };
  return { x: v.x / m, y: v.y / m, z: (v.z || 0) / m };
}

function dot3(a, b) {
  return a.x * b.x + a.y * b.y + (a.z || 0) * (b.z || 0);
}

function cross3(a, b) {
  return {
    x: a.y * (b.z || 0) - (a.z || 0) * b.y,
    y: (a.z || 0) * b.x - a.x * (b.z || 0),
    z: a.x * b.y - a.y * b.x,
  };
}

function bankEfficiency(bank) {
  if (!bank || bank.powered === false || (bank.health ?? 100) <= 0) return 0;
  return clamp((bank.health ?? 100) / 100, 0, 1);
}

/**
 * Evaluates directional RCS translation capacity [0..1] for each body axis.
 */
function getThrusterDirectionCaps(body) {
  const th = body?.thrusters || {};
  const stbdCap = 0.5 * (bankEfficiency(th.bowPort) + bankEfficiency(th.sternPort));
  const portCap = 0.5 * (bankEfficiency(th.bowStarboard) + bankEfficiency(th.sternStarboard));
  const upCap = 0.5 * (bankEfficiency(th.bowVentral) + bankEfficiency(th.sternVentral));
  const downCap = 0.5 * (bankEfficiency(th.bowDorsal) + bankEfficiency(th.sternDorsal));
  const fwdCap = 0.25 * (
    bankEfficiency(th.bowPort) +
    bankEfficiency(th.bowStarboard) +
    bankEfficiency(th.sternPort) +
    bankEfficiency(th.sternStarboard)
  );
  return { stbdCap, portCap, upCap, downCap, fwdCap };
}

/**
 * Builds an orthonormal basis { t1, t2 } perpendicular to unit vector `u`.
 */
function buildPerpBasis(u) {
  const ref = Math.abs(u.z) < 0.88 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
  const t1 = normVec(cross3(u, ref));
  const t2 = normVec(cross3(u, t1));
  return { t1, t2 };
}

/**
 * Checks if moving from `pos` in world direction `dir` (unit vector) enters an asteroid,
 * fragment, black-hole danger zone, or the outer arena boundary within `lookAhead` metres.
 */
function directionHitsHazard(pos, dir, roomState, lookAhead = 280) {
  const sector = roomState?.sector;
  const px = pos.x ?? 0;
  const py = pos.y ?? 0;
  const pz = pos.z ?? 0;

  const arenaR = sector?.arenaRadius || ARENA_RADIUS;
  const probeX = px + dir.x * lookAhead;
  const probeY = py + dir.y * lookAhead;
  const probeZ = pz + (dir.z || 0) * lookAhead;
  if (Math.hypot(probeX, probeY, probeZ) > arenaR * 0.85) {
    const curR = Math.hypot(px, py, pz);
    if (Math.hypot(probeX, probeY, probeZ) > curR) return true;
  }

  if (!sector) return false;

  for (const well of sector.gravityWells || []) {
    const wp = well.pos || well;
    if (!wp) continue;
    const dangerR = Math.max(500, (well.pullRadius || 1500) * 0.45) + 150;
    const ox = (wp.x ?? 0) - px;
    const oy = (wp.y ?? 0) - py;
    const oz = (wp.z ?? 0) - pz;
    const proj = ox * dir.x + oy * dir.y + oz * (dir.z || 0);
    if (proj < 0 || proj > lookAhead + dangerR) continue;
    const cx = ox - dir.x * proj;
    const cy = oy - dir.y * proj;
    const cz = oz - (dir.z || 0) * proj;
    if (Math.hypot(cx, cy, cz) < dangerR) return true;
  }

  const checkRock = (rock, pad) => {
    if (!rock || rock.destroyed || !rock.pos) return false;
    const ox = rock.pos.x - px;
    const oy = rock.pos.y - py;
    const oz = (rock.pos.z ?? 0) - pz;
    const proj = ox * dir.x + oy * dir.y + oz * (dir.z || 0);
    const r = (rock.radius || 140) + pad;
    if (proj < 0 || proj > lookAhead + r) return false;
    const cx = ox - dir.x * proj;
    const cy = oy - dir.y * proj;
    const cz = oz - (dir.z || 0) * proj;
    return Math.hypot(cx, cy, cz) < r;
  };

  for (const ast of sector.asteroids || []) {
    if (checkRock(ast, 140)) return true;
  }
  for (const frag of sector.asteroidFragments || []) {
    if (checkRock(frag, 90)) return true;
  }
  return false;
}

/**
 * Picks a hazard-safe unit world evasion vector starting from preferred `dir`.
 * Tries opposite, perpendicular, and arena-inward fallbacks if blocked.
 */
function chooseSafeEvasionDir(pos, dir, perpHint, roomState) {
  const candidates = [
    dir,
    { x: -dir.x, y: -dir.y, z: -(dir.z || 0) },
  ];
  if (perpHint) {
    candidates.push(perpHint);
    candidates.push({ x: -perpHint.x, y: -perpHint.y, z: -(perpHint.z || 0) });
  }
  const inward = normVec({ x: -(pos.x ?? 0), y: -(pos.y ?? 0), z: -(pos.z ?? 0) });
  if (Math.hypot(inward.x, inward.y, inward.z) > 0.1) {
    candidates.push(inward);
  }
  for (const c of candidates) {
    const u = normVec(c);
    if (Math.hypot(u.x, u.y, u.z) < 0.5) continue;
    if (!directionHitsHazard(pos, u, roomState, 280)) {
      return u;
    }
  }
  return normVec(dir);
}

/**
 * Computes 3D evasive RCS commands for a ship with autoDodge enabled.
 *
 * @param {object} ship - ship entity
 * @param {object|null} enemyShip - opposing ship entity
 * @param {object|null} roomState - game room or sector/projectiles container
 * @param {number} [dt=1/60] - timestep (s)
 * @returns {{ strafe: number, heave: number, rcsForward: number, turn: number, pitch: number, activeThreat: string }}
 */
export function computeAutoDodgeCommand(ship, enemyShip, roomState, dt = 1 / 60) {
  const body = ship?.body;
  if (!body || !body.pos) {
    return { strafe: 0, heave: 0, rcsForward: 0, turn: 0, pitch: 0, activeThreat: 'none' };
  }

  ship._autoDodgeTime = (ship._autoDodgeTime || 0) + Math.max(0, dt || 0);
  const tNow = ship._autoDodgeTime;
  const pose = { angle: body.angle ?? 0, pitch: body.pitch ?? 0, rollAngle: body.rollAngle ?? 0 };
  const caps = getThrusterDirectionCaps(body);
  const hitRadius = isCapsuleHull(body)
    ? (body.hull?.shieldCapsule?.radius || 52.33)
    : (body.length || 300) * 0.45;

  // Priority 1: Live incoming enemy railgun slug
  let urgentSlug = null;
  let bestT = Infinity;
  let slugPerpWorld = null;
  let slugVelUnit = null;

  for (const p of roomState?.projectiles || []) {
    if (!p || p.destroyed || p.type !== 'railgun' || p.shooterId === ship.id || !p.pos || !p.vel) continue;
    const rx = body.pos.x - p.pos.x;
    const ry = body.pos.y - p.pos.y;
    const rz = (body.pos.z ?? 0) - (p.pos.z ?? 0);
    const vRelX = (p.vel.x ?? 0) - (body.vel?.x ?? 0);
    const vRelY = (p.vel.y ?? 0) - (body.vel?.y ?? 0);
    const vRelZ = (p.vel.z ?? 0) - (body.vel?.z ?? 0);
    const vRelSq = vRelX * vRelX + vRelY * vRelY + vRelZ * vRelZ;
    if (vRelSq < 100) continue;

    // Closing check (r_rel = p - ship; approaching when vRel . (ship - p) > 0)
    const closingDot = rx * vRelX + ry * vRelY + rz * vRelZ;
    if (closingDot <= 0) continue;

    const tCpa = closingDot / vRelSq;
    if (tCpa <= 0 || tCpa > 4.5) continue;

    const cpaX = rx - vRelX * tCpa;
    const cpaY = ry - vRelY * tCpa;
    const cpaZ = rz - vRelZ * tCpa;
    const cpaDist = Math.hypot(cpaX, cpaY, cpaZ);
    const dangerDist = hitRadius + (p.radius || 9) + 55;
    if (cpaDist >= dangerDist) continue;

    if (tCpa < bestT) {
      bestT = tCpa;
      urgentSlug = p;
      slugVelUnit = normVec({ x: vRelX, y: vRelY, z: vRelZ });
      if (cpaDist > 1.0) {
        slugPerpWorld = { x: cpaX / cpaDist, y: cpaY / cpaDist, z: cpaZ / cpaDist };
      } else {
        // Dead-center shot: pick whichever transverse body direction has strongest healthy jets
        const { t1, t2 } = buildPerpBasis(slugVelUnit);
        const scoreDir = (wDir) => {
          const b = worldToBody(wDir, pose);
          const s = b.y >= 0 ? b.y * caps.stbdCap : (-b.y) * caps.portCap;
          const h = b.z >= 0 ? b.z * caps.upCap : (-b.z) * caps.downCap;
          const f = Math.abs(b.x) * caps.fwdCap * 0.85;
          return s + h + f;
        };
        const candidates = [
          t1,
          { x: -t1.x, y: -t1.y, z: -t1.z },
          t2,
          { x: -t2.x, y: -t2.y, z: -t2.z },
        ];
        slugPerpWorld = candidates.reduce((best, cur) => (scoreDir(cur) > scoreDir(best) ? cur : best), t1);
      }
    }
  }

  let desiredWorldDir = null;
  let perpFallback = null;
  let activeThreat = 'weave';
  let scale = 0.85;

  const enemyVisible = Boolean(
    enemyShip &&
    !enemyShip.destroyed &&
    (enemyShip.hullHp == null || enemyShip.hullHp > 0) &&
    enemyShip.body?.pos &&
    ship.targetAvailable !== false &&
    ship.sensorsOnline !== false
  );

  if (urgentSlug && slugPerpWorld) {
    activeThreat = 'incoming_slug';
    desiredWorldDir = slugPerpWorld;
    const { t2 } = buildPerpBasis(slugVelUnit);
    perpFallback = Math.abs(dot3(t2, slugPerpWorld)) < 0.7 ? t2 : buildPerpBasis(slugPerpWorld).t1;
    scale = 1.0;
  } else if (enemyVisible) {
    const dx = body.pos.x - enemyShip.body.pos.x;
    const dy = body.pos.y - enemyShip.body.pos.y;
    const dz = (body.pos.z ?? 0) - (enemyShip.body.pos.z ?? 0);
    const dist = Math.hypot(dx, dy, dz);
    const uLos = normVec({ x: dx, y: dy, z: dz });
    const { t1, t2 } = buildPerpBasis(uLos);

    const enemyCharge = enemyShip.weapons?.chargeProgress ?? 0;
    const enemyRgHealth = enemyShip.weapons?.railgunHardware?.health ?? enemyShip.weapons?.railgunHealth ?? 100;
    const enemyCharging = Boolean(
      enemyShip.weaponsOnline !== false &&
      enemyRgHealth > 0 &&
      (enemyShip.weapons?.charging || enemyCharge >= 1.0) &&
      chargeActive(enemyCharge)
    );

    if (enemyCharging) {
      activeThreat = 'enemy_charging';
      // Snap phase flip as charge crosses 0.85 so the lead computer can't settle before discharge
      if ((ship._autoDodgeLastCharge ?? 0) < 0.85 && enemyCharge >= 0.85) {
        ship._autoDodgeFlipSign = -(ship._autoDodgeFlipSign || 1);
      }
      ship._autoDodgeLastCharge = enemyCharge;
      const flip = ship._autoDodgeFlipSign || 1;

      const phase = tNow * ((2 * Math.PI) / 1.25);
      const jink1 = flip * (Math.sin(phase) >= 0 ? 1 : -1);
      const jink2 = flip * 0.75 * Math.cos(phase * 0.75);

      const isEnemyDread = Boolean(
        enemyShip.hullClass === 'dreadnought' ||
        enemyShip.weapons?.mainGun?.waveMotion === true ||
        enemyShip.weapons?.mainGun?.isWaveMotionGun === true
      );
      const isSmallSelf = ship.hullClass !== 'dreadnought' &&
        ship.weapons?.mainGun?.waveMotion !== true &&
        ship.weapons?.mainGun?.isWaveMotionGun !== true;
      const orbitBias = (isEnemyDread && isSmallSelf && dist < 1000) ? 0.65 * flip : 0;

      desiredWorldDir = normVec({
        x: t1.x * (jink1 + orbitBias) + t2.x * jink2,
        y: t1.y * (jink1 + orbitBias) + t2.y * jink2,
        z: t1.z * (jink1 + orbitBias) + t2.z * jink2,
      });
      perpFallback = t2;
      scale = 1.0;
    } else {
      ship._autoDodgeLastCharge = 0;
      activeThreat = 'weave';
      const phase = tNow * ((2 * Math.PI) / 2.2);
      const w1 = Math.sin(phase);
      const w2 = 0.65 * Math.cos(phase * 0.5);
      desiredWorldDir = normVec({
        x: t1.x * w1 + t2.x * w2,
        y: t1.y * w1 + t2.y * w2,
        z: t1.z * w1 + t2.z * w2,
      });
      perpFallback = t2;
      scale = 0.75;
    }
  } else {
    // No enemy lock: gentle ship-local 3D evasive weave in lateral + vertical axes
    ship._autoDodgeLastCharge = 0;
    const phase = tNow * ((2 * Math.PI) / 2.4);
    const localDir = normVec({ x: 0, y: Math.sin(phase), z: 0.6 * Math.cos(phase * 0.5) });
    const cosA = Math.cos(pose.angle), sinA = Math.sin(pose.angle);
    desiredWorldDir = normVec({
      x: -sinA * localDir.y,
      y: cosA * localDir.y,
      z: localDir.z,
    });
    perpFallback = { x: cosA, y: sinA, z: 0 };
    scale = 0.7;
  }

  const safeWorldDir = chooseSafeEvasionDir(body.pos, desiredWorldDir, perpFallback, roomState);
  const bodyDir = worldToBody(safeWorldDir, pose);

  // Bias away from broken/unpowered directional axes so broken banks aren't relied upon exclusively
  let rcsForward = clamp(bodyDir.x * scale, -1, 1);
  let strafe = clamp(bodyDir.y * scale, -1, 1);
  let heave = clamp(bodyDir.z * scale, -1, 1);

  if (caps.fwdCap <= 0) rcsForward = 0;
  if (strafe > 0 && caps.stbdCap <= 0) strafe = caps.portCap > 0 ? -0.5 : 0;
  if (strafe < 0 && caps.portCap <= 0) strafe = caps.stbdCap > 0 ? 0.5 : 0;
  if (heave > 0 && caps.upCap <= 0) heave = caps.downCap > 0 ? -0.5 : 0;
  if (heave < 0 && caps.downCap <= 0) heave = caps.upCap > 0 ? 0.5 : 0;

  // Gently angle toward broadside (~80 deg from enemy LOS) in body frame so lateral & heave jets face perpendicular
  let turn = 0;
  let pitch = 0;
  if (enemyVisible) {
    const toEnemyX = enemyShip.body.pos.x - body.pos.x;
    const toEnemyY = enemyShip.body.pos.y - body.pos.y;
    const angleToEnemy = Math.atan2(toEnemyY, toEnemyX);
    const optA = normalizeAngle(angleToEnemy + (Math.PI * 0.45));
    const optB = normalizeAngle(angleToEnemy - (Math.PI * 0.45));
    const errA = normalizeAngle(optA - (body.angle ?? 0));
    const errB = normalizeAngle(optB - (body.angle ?? 0));
    const chosenErr = Math.abs(errA) <= Math.abs(errB) ? errA : errB;
    const cosR = Math.cos(pose.rollAngle);
    const sinR = Math.sin(pose.rollAngle);
    const cosP = Math.max(0.1736, Math.cos(pose.pitch));
    const eWorldYaw = chosenErr * cosP;
    const eWorldPitch = -(body.pitch || 0);
    const eBodyYaw = eWorldYaw * cosR - eWorldPitch * sinR;
    const eBodyPitch = eWorldYaw * sinR + eWorldPitch * cosR;
    const omegaWorldYaw = (body.omega || 0) * cosP;
    const omegaBodyYaw = omegaWorldYaw * cosR - (body.pitchOmega || 0) * sinR;
    const omegaBodyPitch = omegaWorldYaw * sinR + (body.pitchOmega || 0) * cosR;
    if (Math.abs(eBodyYaw) > 0.12) {
      turn = clamp(eBodyYaw * 0.65 - omegaBodyYaw * 0.35, -0.5, 0.5);
    }
    if (Math.abs(eBodyPitch) > 0.08) {
      pitch = clamp(eBodyPitch * 0.6 - omegaBodyPitch * 0.3, -0.4, 0.4);
    }
  }

  return { strafe, heave, rcsForward, turn, pitch, activeThreat };
}

function chargeActive(p) {
  return typeof p === 'number' && p > 0.02;
}
