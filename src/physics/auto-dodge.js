/**
 * BROADSIDE HYPERION — Auto-Dodge Evasive RCS Controller (pure)
 *
 * Computes 3D evasive RCS commands (strafe, heave, rcsForward) and conservatively
 * gated turn-override steering (turn, pitch) using physical RCS banks only.
 * Preserves the ship's current heading by default (turn: 0, pitch: 0) so SAS
 * holds heading while translating in 3D, overriding heading only when:
 *   1. Damaged jets leave perpendicular evasion crippled (`damaged_jets`)
 *   2. An urgent railgun slug cannot be cleared without turning (`urgent_slug`)
 *   3. Imminent hazard (asteroid/fragment, gravity well, arena rim) requires turning (`hazard_escape`)
 */

import { worldToBody, bodyToWorld } from '../../public/js/turret-math.js';
import { isHull } from '../../shared/hulls/hull-registry.js';
import {
  isCapsuleHull,
  getShipAxisSegment,
  closestPointsBetweenSegments,
} from './hull-shape.js';
import { calculateGravityAcceleration } from './gravity.js';
import {
  ARENA_RADIUS,
  MAX_PITCH_RAD,
  getRcsTranslationScale,
} from './constants.js';

const BODY_AXES = Object.freeze([
  Object.freeze({ key: '+X', axis: Object.freeze({ x: 1, y: 0, z: 0 }), capKey: 'fwdCap' }),
  Object.freeze({ key: '-X', axis: Object.freeze({ x: -1, y: 0, z: 0 }), capKey: 'revCap' }),
  Object.freeze({ key: '+Y', axis: Object.freeze({ x: 0, y: 1, z: 0 }), capKey: 'stbdCap' }),
  Object.freeze({ key: '-Y', axis: Object.freeze({ x: 0, y: -1, z: 0 }), capKey: 'portCap' }),
  Object.freeze({ key: '+Z', axis: Object.freeze({ x: 0, y: 0, z: 1 }), capKey: 'upCap' }),
  Object.freeze({ key: '-Z', axis: Object.freeze({ x: 0, y: 0, z: -1 }), capKey: 'downCap' }),
]);

const TURN_HOLD_DURATION = 0.35;
const ROT_ENTER_MIN = 0.15;
const ROT_EXIT_MIN = 0.08;

function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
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

function chargeActive(p) {
  return typeof p === 'number' && p > 0.02;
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
  const revCap = 0.5 * (bankEfficiency(th.bowPort) + bankEfficiency(th.bowStarboard));
  return { stbdCap, portCap, upCap, downCap, fwdCap, revCap };
}

/**
 * Evaluates rotational yaw/pitch authority [0..1] from individual thruster banks.
 */
function getRotationalCaps(body, caps) {
  const th = body?.thrusters || {};
  const posYawCap = 0.5 * (bankEfficiency(th.bowPort) + bankEfficiency(th.sternStarboard));
  const negYawCap = 0.5 * (bankEfficiency(th.bowStarboard) + bankEfficiency(th.sternPort));
  const posPitchCap = 0.5 * (bankEfficiency(th.bowVentral) + bankEfficiency(th.sternDorsal));
  const negPitchCap = 0.5 * (bankEfficiency(th.bowDorsal) + bankEfficiency(th.sternVentral));
  const allLatDead = caps.stbdCap <= 0 && caps.portCap <= 0;
  const rwEmergency = body?.modules?.helm === 'reaction_wheel' && allLatDead;
  const yawAvail = Math.max(posYawCap, negYawCap, rwEmergency ? 0.25 : 0);
  const pitchAvail = Math.max(posPitchCap, negPitchCap);
  return {
    posYawCap,
    negYawCap,
    posPitchCap,
    negPitchCap,
    allLatDead,
    rwEmergency,
    yawAvail,
    pitchAvail,
  };
}

/**
 * Effective translational capability along body-frame unit vector `b`.
 * Matches RigidBody.update() where (rcsForward, strafe) share horizontal normalization
 * while heave is independent.
 */
function dirCap(b, caps) {
  const capX = b.x >= 0 ? caps.fwdCap : caps.revCap;
  const capY = b.y >= 0 ? caps.stbdCap : caps.portCap;
  const capZ = b.z >= 0 ? caps.upCap : caps.downCap;
  return Math.hypot(b.x * capX, b.y * capY) + Math.abs(b.z) * capZ;
}

/**
 * Computes body-frame yaw and pitch alignment errors to rotate `axisBody` toward `targetWorldDir`.
 */
function computeAlignmentError(axisBody, targetWorldDir, pose, rotCaps) {
  const tBody = worldToBody(targetWorldDir, pose);
  const errVec = cross3(axisBody, tBody);
  const dotErr = dot3(axisBody, tBody);
  const sinErr = Math.hypot(errVec.x, errVec.y, errVec.z);

  let eBodyYaw = 0;
  let eBodyPitch = 0;
  let angErr = Math.atan2(sinErr, dotErr);

  if (Math.abs(axisBody.y) > 0.9) {
    const sy = axisBody.y >= 0 ? 1 : -1;
    const xyMag = Math.hypot(tBody.x, tBody.y);
    if (xyMag > 1e-4) {
      if (Math.abs(tBody.x) < 1e-4 && sy * tBody.y < 0) {
        const yawSign = rotCaps.posYawCap >= rotCaps.negYawCap ? 1 : -1;
        eBodyYaw = yawSign * Math.PI;
      } else {
        eBodyYaw = Math.atan2(-sy * tBody.x, sy * tBody.y);
      }
      angErr = Math.abs(eBodyYaw);
    }
  } else if (Math.abs(axisBody.z) > 0.9) {
    const sz = axisBody.z >= 0 ? 1 : -1;
    const xzMag = Math.hypot(tBody.x, tBody.z);
    if (xzMag > 1e-4) {
      if (Math.abs(tBody.x) < 1e-4 && sz * tBody.z < 0) {
        const pitchSign = rotCaps.negPitchCap >= rotCaps.posPitchCap ? -1 : 1;
        eBodyPitch = pitchSign * Math.PI;
      } else {
        eBodyPitch = Math.atan2(-sz * tBody.x, sz * tBody.z);
      }
      angErr = Math.abs(eBodyPitch);
    }
  } else if (dotErr < -0.95 && sinErr < 0.1) {
    angErr = Math.PI;
    const yawSign = rotCaps.posYawCap >= rotCaps.negYawCap ? 1 : -1;
    eBodyYaw = yawSign * Math.PI;
  } else {
    const scaleAng = sinErr > 1e-6 ? angErr / sinErr : 0;
    eBodyYaw = errVec.z * scaleAng;
    eBodyPitch = -errVec.y * scaleAng;
  }

  return { tBody, dotErr, sinErr, angErr, eBodyYaw, eBodyPitch };
}

/**
 * Verifies rotational authority in the required body yaw/pitch direction to align
 * `axisBody` with `targetWorldDir`. Returns `{ rotCap, angErr, eBodyYaw, eBodyPitch }`.
 */
function rotCapToAlign(axisBody, targetWorldDir, pose, rotCaps) {
  const { tBody, angErr, eBodyYaw, eBodyPitch } = computeAlignmentError(
    axisBody,
    targetWorldDir,
    pose,
    rotCaps
  );

  // Yaw + pitch cannot rotate ±Y toward pure ±Z, nor pitch ±Z toward pure ±Y or antiparallel ±Z
  if (Math.abs(axisBody.y) > 0.9 && Math.hypot(tBody.x, tBody.y) < 0.35) {
    return { rotCap: 0, angErr, eBodyYaw: 0, eBodyPitch: 0 };
  }
  if (Math.abs(axisBody.z) > 0.9) {
    if (Math.hypot(tBody.x, tBody.z) < 0.35) {
      return { rotCap: 0, angErr, eBodyYaw: 0, eBodyPitch: 0 };
    }
    if (tBody.z * axisBody.z < -0.7 && Math.abs(tBody.x) < 0.35) {
      return { rotCap: 0, angErr, eBodyYaw: 0, eBodyPitch: 0 };
    }
  }

  if (angErr <= 0.08) {
    return { rotCap: 1.0, angErr, eBodyYaw, eBodyPitch };
  }

  const absYaw = Math.abs(eBodyYaw);
  const absPitch = Math.abs(eBodyPitch);
  const needYaw = absYaw > 0.08;
  const needPitch = absPitch > 0.08;

  const rwYaw = rotCaps.rwEmergency ? 0.25 : 0;
  const yawCap = eBodyYaw >= 0
    ? Math.max(rotCaps.posYawCap, rwYaw)
    : Math.max(rotCaps.negYawCap, rwYaw);
  const pitchCap = eBodyPitch >= 0 ? rotCaps.posPitchCap : rotCaps.negPitchCap;

  // Reject pitching against the ±MAX_PITCH_RAD hard stop
  const cosR = Math.cos(pose.rollAngle ?? 0);
  const sinR = Math.sin(pose.rollAngle ?? 0);
  const worldPitchPush = -eBodyYaw * sinR + eBodyPitch * cosR;
  let effectivePitchCap = pitchCap;
  if (
    ((pose.pitch ?? 0) >= MAX_PITCH_RAD - 0.03 && worldPitchPush > 0.05) ||
    ((pose.pitch ?? 0) <= -MAX_PITCH_RAD + 0.03 && worldPitchPush < -0.05)
  ) {
    if (Math.abs(cosR) > 0.3) effectivePitchCap = 0;
  }

  let rotCap = 0;
  if (needYaw && needPitch) {
    rotCap = (absYaw * yawCap + absPitch * effectivePitchCap) / (absYaw + absPitch);
  } else if (needYaw) {
    rotCap = yawCap;
  } else if (needPitch) {
    rotCap = effectivePitchCap;
  } else {
    rotCap = 1.0;
  }

  return { rotCap, angErr, eBodyYaw, eBodyPitch };
}

/**
 * Picks the best healthy body axis from { +X, -X, +Y, -Y, +Z, -Z } maximizing `cap`,
 * preferring rotationally feasible axes and tie-breaking by smallest rotation angle
 * to align with `targetWorldDir` and rotational authority.
 */
function bestHealthyBodyAxis(caps, pose, targetWorldDir, rotCaps, minRotCap = ROT_ENTER_MIN) {
  const evaluated = BODY_AXES.map((entry) => {
    const cap = caps[entry.capKey] ?? 0;
    const rot = rotCapToAlign(entry.axis, targetWorldDir, pose, rotCaps);
    return {
      key: entry.key,
      axis: entry.axis,
      cap,
      rotCap: rot.rotCap,
      angErr: rot.angErr,
    };
  });

  const feasible = evaluated.filter((c) => c.rotCap >= minRotCap);
  const pool = feasible.length > 0 ? feasible : evaluated;

  let best = pool[0];
  for (let i = 1; i < pool.length; i++) {
    const cur = pool[i];
    if (cur.cap > best.cap + 1e-4) {
      best = cur;
    } else if (Math.abs(cur.cap - best.cap) <= 1e-4) {
      if (cur.angErr < best.angErr - 1e-4) {
        best = cur;
      } else if (Math.abs(cur.angErr - best.angErr) <= 1e-4 && cur.rotCap > best.rotCap) {
        best = cur;
      }
    }
  }
  return best;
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
 * Picks a hazard-safe, thruster-aware unit world evasion vector starting from `dir`.
 */
function chooseSafeEvasionDir(pos, dir, perpHint, roomState, pose, caps, isSlug = false) {
  const dirU = normVec(dir);
  const inward = normVec({ x: -(pos.x ?? 0), y: -(pos.y ?? 0), z: -(pos.z ?? 0) });
  const hasInward = Math.hypot(inward.x, inward.y, inward.z) > 0.1;

  const candidates = [dirU];
  if (!isSlug) {
    candidates.push({ x: -dirU.x, y: -dirU.y, z: -dirU.z });
  }
  if (perpHint) {
    const pU = normVec(perpHint);
    if (Math.hypot(pU.x, pU.y, pU.z) > 0.5) {
      candidates.push(pU);
      candidates.push({ x: -pU.x, y: -pU.y, z: -pU.z });
    }
  }
  if (hasInward && (!isSlug || dot3(inward, dirU) >= -0.2)) {
    candidates.push(inward);
  }

  const hazardFree = [];
  for (let i = 0; i < candidates.length; i++) {
    const u = normVec(candidates[i]);
    if (Math.hypot(u.x, u.y, u.z) < 0.5) continue;
    if (!directionHitsHazard(pos, u, roomState, 280)) {
      const cap = dirCap(worldToBody(u, pose), caps);
      hazardFree.push({ u, cap, isPrimary: i === 0 });
    }
  }

  if (hazardFree.length === 0) return dirU;

  if (isSlug) {
    const strong = hazardFree.find((item) => item.cap > 0.15);
    return strong ? strong.u : hazardFree[0].u;
  }

  if (hazardFree[0].isPrimary && hazardFree[0].cap >= 0.30) {
    return hazardFree[0].u;
  }

  let best = hazardFree[0];
  for (let i = 1; i < hazardFree.length; i++) {
    if (hazardFree[i].cap > best.cap + 1e-4) {
      best = hazardFree[i];
    }
  }
  return best.u;
}

/**
 * Capsule-accurate detection of the earliest urgent incoming enemy railgun slug.
 */
function detectUrgentRailgunSlug(ship, body, roomState, pose, caps, hitRadius) {
  const T_MAX = 4.5;
  const seg = getShipAxisSegment(body);
  const capsuleHull = isCapsuleHull(body);

  let best = null;
  let bestT = Infinity;

  for (const p of roomState?.projectiles || []) {
    if (!p || p.destroyed || p.type !== 'railgun' || p.shooterId === ship.id || !p.pos || !p.vel) {
      continue;
    }

    const rx = body.pos.x - p.pos.x;
    const ry = body.pos.y - p.pos.y;
    const rz = (body.pos.z ?? 0) - (p.pos.z ?? 0);
    const vRelX = (p.vel.x ?? 0) - (body.vel?.x ?? 0);
    const vRelY = (p.vel.y ?? 0) - (body.vel?.y ?? 0);
    const vRelZ = (p.vel.z ?? 0) - (body.vel?.z ?? 0);
    const vRelSq = vRelX * vRelX + vRelY * vRelY + vRelZ * vRelZ;
    if (vRelSq < 100) continue;

    const closingDot = rx * vRelX + ry * vRelY + rz * vRelZ;
    if (closingDot <= 0) continue;

    const rayEnd = {
      x: p.pos.x + vRelX * T_MAX,
      y: p.pos.y + vRelY * T_MAX,
      z: (p.pos.z ?? 0) + vRelZ * T_MAX,
    };
    const { c1, c2 } = closestPointsBetweenSegments(seg.a, seg.b, p.pos, rayEnd);

    const tCpa = clamp(
      ((c2.x - p.pos.x) * vRelX + (c2.y - p.pos.y) * vRelY + (c2.z - (p.pos.z ?? 0)) * vRelZ) / vRelSq,
      0,
      T_MAX
    );
    if (tCpa <= 0) continue;

    const cpaVec = { x: c1.x - c2.x, y: c1.y - c2.y, z: c1.z - c2.z };
    const cpaDist = Math.hypot(cpaVec.x, cpaVec.y, cpaVec.z);
    const cpaFromCom = Math.hypot(
      c1.x - body.pos.x,
      c1.y - body.pos.y,
      c1.z - (body.pos.z ?? 0)
    );

    const clearRadius = hitRadius + (p.radius || 9);
    const dangerDist = clearRadius + 55;
    if (cpaDist >= dangerDist) continue;

    if (tCpa < bestT) {
      bestT = tCpa;
      const slugVelUnit = normVec({ x: vRelX, y: vRelY, z: vRelZ });
      let slugPerpWorld;
      if (cpaDist > 1.0) {
        slugPerpWorld = { x: cpaVec.x / cpaDist, y: cpaVec.y / cpaDist, z: cpaVec.z / cpaDist };
      } else {
        const { t1, t2 } = buildPerpBasis(slugVelUnit);
        const scoreDir = (wDir) => {
          const b = worldToBody(wDir, pose);
          let score = dirCap(b, caps);
          if (capsuleHull) {
            score *= 1 - 0.65 * Math.abs(b.x);
          }
          return score;
        };
        const dirCandidates = [
          t1,
          { x: -t1.x, y: -t1.y, z: -t1.z },
          t2,
          { x: -t2.x, y: -t2.y, z: -t2.z },
        ];
        slugPerpWorld = dirCandidates.reduce(
          (bestDir, cur) => (scoreDir(cur) > scoreDir(bestDir) ? cur : bestDir),
          t1
        );
      }

      best = {
        proj: p,
        tCpa,
        cpaDist,
        cpaFromCom,
        c1,
        clearRadius,
        slugPerpWorld,
        slugVelUnit,
      };
    }
  }

  return best;
}

/**
 * Scans Arena Rim, Gravity Wells, and Asteroids/Fragments for imminent collision/trap hazards.
 */
function detectImminentHazard(body, roomState, hitRadius, a_nominal) {
  const sector = roomState?.sector;
  const pos = body.pos;
  const vel = body.vel || { x: 0, y: 0, z: 0 };
  const px = pos.x ?? 0;
  const py = pos.y ?? 0;
  const pz = pos.z ?? 0;
  const vx = vel.x ?? 0;
  const vy = vel.y ?? 0;
  const vz = vel.z ?? 0;

  const arenaR = sector?.arenaRadius || ARENA_RADIUS;
  const r = Math.hypot(px, py, pz);
  const vOut = r > 1e-4 ? (px * vx + py * vy + pz * vz) / r : 0;

  const wells = sector?.gravityWells || [];
  const aGravVec = calculateGravityAcceleration(pos, wells);
  const aGrav = Math.hypot(aGravVec.x, aGravVec.y, aGravVec.z);

  const candidates = [];

  // 1. Arena Rim
  if ((r >= arenaR * 0.90 && vOut > 15) || (r >= arenaR * 0.95 && vOut > -5)) {
    const escapeDir = r > 1e-4
      ? normVec({ x: -px, y: -py, z: -pz })
      : { x: 1, y: 0, z: 0 };
    const distRemain = Math.max(30, arenaR * 0.97 - r);
    const requiredAccel = vOut > 0 ? (vOut * vOut) / (2 * distRemain) : 10;
    candidates.push({ kind: 'arena_rim', escapeDir, requiredAccel });
  }

  // 2. Gravity Wells / Black Holes
  const speedSq = vx * vx + vy * vy + vz * vz;
  for (const well of wells) {
    if (!well) continue;
    const wp = well.pos || well;
    if (!wp) continue;
    const wx = wp.x ?? 0;
    const wy = wp.y ?? 0;
    const wz = wp.z ?? 0;
    const toWell = { x: wx - px, y: wy - py, z: wz - pz };
    const d = Math.hypot(toWell.x, toWell.y, toWell.z);
    const vClosing = d > 1e-4 ? dot3(vel, toWell) / d : 0;
    const tCpa = speedSq > 1 ? clamp(dot3(toWell, vel) / speedSq, 0, 3.5) : 0;
    const cpaVec = {
      x: (px + vx * tCpa) - wx,
      y: (py + vy * tCpa) - wy,
      z: (pz + vz * tCpa) - wz,
    };
    const cpaDist = Math.hypot(cpaVec.x, cpaVec.y, cpaVec.z);
    const wellThreatR = Math.max(320, (well.wormholeRadius || 100) + hitRadius + 140);
    const cpaImminent = vClosing > 0 && tCpa <= 3.5 && cpaDist < wellThreatR;
    const strongTrap = aGrav > 0.25 && aGrav >= 0.75 * a_nominal && d < 950;
    if (cpaImminent || strongTrap) {
      const away = d > 1e-4
        ? normVec({ x: -toWell.x, y: -toWell.y, z: -toWell.z })
        : { x: 1, y: 0, z: 0 };
      let escapeDir = away;
      if (tCpa < 2.0 && vClosing > 0) {
        const tangRaw = cpaDist > 1.0 ? normVec(cpaVec) : buildPerpBasis(away).t1;
        const proj = dot3(tangRaw, away);
        const tangOrtho = normVec({
          x: tangRaw.x - proj * away.x,
          y: tangRaw.y - proj * away.y,
          z: tangRaw.z - proj * away.z,
        });
        if (Math.hypot(tangOrtho.x, tangOrtho.y, tangOrtho.z) > 0.5) {
          escapeDir = normVec({
            x: away.x + 0.35 * tangOrtho.x,
            y: away.y + 0.35 * tangOrtho.y,
            z: away.z + 0.35 * tangOrtho.z,
          });
        }
      }
      const requiredAccel = aGrav + (vClosing > 0 ? vClosing / Math.max(0.5, tCpa || 1.0) : 0);
      candidates.push({ kind: 'gravity_well', escapeDir, requiredAccel });
    }
  }

  // 3. Asteroids & Fragments
  if (sector) {
    const seg = getShipAxisSegment(body, { contact: true });
    const scanRocks = (list, pad) => {
      for (const rock of list || []) {
        if (!rock || rock.destroyed || !rock.pos) continue;
        const rockR = rock.radius || 140;
        const rx = rock.pos.x - px;
        const ry = rock.pos.y - py;
        const rz = (rock.pos.z ?? 0) - pz;
        const vRelX = vx - (rock.vel?.x ?? 0);
        const vRelY = vy - (rock.vel?.y ?? 0);
        const vRelZ = vz - (rock.vel?.z ?? 0);
        const vRelSq = vRelX * vRelX + vRelY * vRelY + vRelZ * vRelZ;
        const closingDot = rx * vRelX + ry * vRelY + rz * vRelZ;

        let tCpa = 0;
        let cpaDist = Infinity;
        let cpaVec = null;

        if (vRelSq > 1 && closingDot > 0) {
          const T_ROCK = 3.2;
          const rayStart = {
            x: rock.pos.x - vRelX * T_ROCK,
            y: rock.pos.y - vRelY * T_ROCK,
            z: (rock.pos.z ?? 0) - vRelZ * T_ROCK,
          };
          const rayEnd = { x: rock.pos.x, y: rock.pos.y, z: rock.pos.z ?? 0 };
          const { c1, c2 } = closestPointsBetweenSegments(seg.a, seg.b, rayStart, rayEnd);
          const tRaw = (
            (rayEnd.x - c2.x) * vRelX +
            (rayEnd.y - c2.y) * vRelY +
            (rayEnd.z - c2.z) * vRelZ
          ) / vRelSq;
          tCpa = clamp(tRaw, 0, T_ROCK);
          cpaVec = { x: c1.x - c2.x, y: c1.y - c2.y, z: c1.z - c2.z };
          cpaDist = Math.hypot(cpaVec.x, cpaVec.y, cpaVec.z);
        }

        if (tCpa <= 0) {
          const { c1 } = closestPointsBetweenSegments(seg.a, seg.b, rock.pos, rock.pos);
          cpaVec = {
            x: c1.x - rock.pos.x,
            y: c1.y - rock.pos.y,
            z: c1.z - (rock.pos.z ?? 0),
          };
          cpaDist = Math.hypot(cpaVec.x, cpaVec.y, cpaVec.z);
          if (cpaDist >= rockR + hitRadius + 15) continue;
          tCpa = 1.5;
        }

        const threatDist = rockR + hitRadius + pad;
        if (cpaDist < threatDist) {
          let escapeDir;
          if (cpaDist > 1.0) {
            escapeDir = normVec(cpaVec);
          } else {
            const vUnit = vRelSq > 1
              ? normVec({ x: vRelX, y: vRelY, z: vRelZ })
              : { x: 1, y: 0, z: 0 };
            escapeDir = buildPerpBasis(vUnit).t1;
          }
          const requiredAccel = (2 * (threatDist - cpaDist)) / Math.max(0.25, tCpa * tCpa);
          candidates.push({ kind: 'rock', escapeDir, requiredAccel });
        }
      }
    };
    scanRocks(sector.asteroids, 35);
    scanRocks(sector.asteroidFragments, 20);
  }

  let primary = null;
  for (const c of candidates) {
    if (!primary || c.requiredAccel > primary.requiredAccel) {
      primary = c;
    }
  }

  return {
    imminentHazard: primary !== null,
    primary,
    r,
    arenaR,
    aGrav,
  };
}

/**
 * Computes body-frame PD steering commands `(turn, pitch)` to align `alignAxisBody`
 * with `targetWorldDir`, respecting dead rotational jets and ±MAX_PITCH_RAD.
 */
function computeSteerCommands(alignAxisBody, targetWorldDir, pose, body, rotCaps) {
  const { eBodyYaw, eBodyPitch } = computeAlignmentError(
    alignAxisBody,
    targetWorldDir,
    pose,
    rotCaps
  );

  const cosP = Math.max(0.1736, Math.cos(pose.pitch));
  const cosR = Math.cos(pose.rollAngle);
  const sinR = Math.sin(pose.rollAngle);
  const omegaWorldYaw = (body.omega || 0) * cosP;
  const omegaBodyYaw = omegaWorldYaw * cosR - (body.pitchOmega || 0) * sinR;
  const omegaBodyPitch = omegaWorldYaw * sinR + (body.pitchOmega || 0) * cosR;

  let turn = Math.abs(eBodyYaw) > 0.08
    ? clamp(eBodyYaw * 0.80 - omegaBodyYaw * 0.35, -0.75, 0.75)
    : 0;
  let pitch = Math.abs(eBodyPitch) > 0.08
    ? clamp(eBodyPitch * 0.70 - omegaBodyPitch * 0.30, -0.65, 0.65)
    : 0;

  const rwYaw = rotCaps.rwEmergency ? 0.25 : 0;
  if (turn > 0 && Math.max(rotCaps.posYawCap, rwYaw) < ROT_EXIT_MIN) turn = 0;
  if (turn < 0 && Math.max(rotCaps.negYawCap, rwYaw) < ROT_EXIT_MIN) turn = 0;

  if (pitch > 0 && rotCaps.posPitchCap < ROT_EXIT_MIN) pitch = 0;
  if (pitch < 0 && rotCaps.negPitchCap < ROT_EXIT_MIN) pitch = 0;

  const worldPitchPush = -turn * sinR + pitch * cosR;
  if (
    ((pose.pitch ?? 0) >= MAX_PITCH_RAD - 0.02 && worldPitchPush > 0) ||
    ((pose.pitch ?? 0) <= -MAX_PITCH_RAD + 0.02 && worldPitchPush < 0)
  ) {
    if (Math.abs(cosR) > 0.3) pitch = 0;
  }

  return { turn, pitch };
}

/**
 * Computes 3D evasive RCS commands for a ship with autoDodge enabled.
 *
 * @param {object} ship - ship entity
 * @param {object|null} enemyShip - opposing ship entity
 * @param {object|null} roomState - game room or sector/projectiles container
 * @param {number} [dt=1/60] - timestep (s)
 * @returns {{ strafe: number, heave: number, rcsForward: number, turn: number, pitch: number, activeThreat: string, turnReason: string }}
 */
export function computeAutoDodgeCommand(ship, enemyShip, roomState, dt = 1 / 60) {
  const body = ship?.body;
  if (!body || !body.pos) {
    return {
      strafe: 0,
      heave: 0,
      rcsForward: 0,
      turn: 0,
      pitch: 0,
      activeThreat: 'none',
      turnReason: 'none',
    };
  }

  const safeDt = Math.max(0, dt || 0);
  ship._autoDodgeTime = (ship._autoDodgeTime || 0) + safeDt;
  const tNow = ship._autoDodgeTime;

  if (!ship._autoDodgeTurnState) {
    ship._autoDodgeTurnState = { active: false, reason: 'none', holdTimer: 0 };
  }
  const turnState = ship._autoDodgeTurnState;
  turnState.holdTimer = Math.max(0, (turnState.holdTimer || 0) - safeDt);

  const pose = {
    angle: body.angle ?? 0,
    pitch: body.pitch ?? 0,
    rollAngle: body.rollAngle ?? 0,
  };
  const bodyForward = bodyToWorld({ x: 1, y: 0, z: 0 }, pose);
  const caps = getThrusterDirectionCaps(body);
  const rotCaps = getRotationalCaps(body, caps);

  const rcsPowerScale = typeof ship.powerMap?.rcs_thrusters === 'number'
    ? Math.max(0, ship.powerMap.rcs_thrusters)
    : 1.0;
  const rcsMult =
    (body.modules?.helm === 'overdrive_rcs' ? 1.35 : 1.0) *
    (body.rcsThermal?.overheated ? 0.30 : 1.0) *
    rcsPowerScale;
  const transScale = body.rcsTranslationScale ?? getRcsTranslationScale(ship.hullClass || body.hullClassKey);
  const F_max_pair = 2 * (body.rcsThrust || 30000) * transScale * rcsMult;
  const a_nominal = F_max_pair / (body.mass || 1000);

  const hitRadius = isCapsuleHull(body)
    ? (body.hull?.shieldCapsule?.radius || 52.33)
    : (body.length || 300) * 0.45;

  // Priority 1: Capsule-accurate incoming enemy railgun slug
  const urgentSlug = detectUrgentRailgunSlug(ship, body, roomState, pose, caps, hitRadius);

  let desiredWorldDir = null;
  let perpFallback = null;
  let activeThreat = 'weave';
  let scale = 0.85;
  let perpBasis = null;

  const enemyVisible = Boolean(
    enemyShip &&
    !enemyShip.destroyed &&
    (enemyShip.hullHp == null || enemyShip.hullHp > 0) &&
    enemyShip.body?.pos &&
    ship.targetAvailable !== false &&
    ship.sensorsOnline !== false
  );

  if (urgentSlug) {
    activeThreat = 'incoming_slug';
    desiredWorldDir = urgentSlug.slugPerpWorld;
    const { t2 } = buildPerpBasis(urgentSlug.slugVelUnit);
    perpFallback = Math.abs(dot3(t2, urgentSlug.slugPerpWorld)) < 0.7
      ? t2
      : buildPerpBasis(urgentSlug.slugPerpWorld).t1;
    scale = 1.0;
  } else if (enemyVisible) {
    const dx = body.pos.x - enemyShip.body.pos.x;
    const dy = body.pos.y - enemyShip.body.pos.y;
    const dz = (body.pos.z ?? 0) - (enemyShip.body.pos.z ?? 0);
    const dist = Math.hypot(dx, dy, dz);
    const uLos = normVec({ x: dx, y: dy, z: dz });
    perpBasis = buildPerpBasis(uLos);
    const { t1, t2 } = perpBasis;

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
      if ((ship._autoDodgeLastCharge ?? 0) < 0.85 && enemyCharge >= 0.85) {
        ship._autoDodgeFlipSign = -(ship._autoDodgeFlipSign || 1);
      }
      ship._autoDodgeLastCharge = enemyCharge;
      const flip = ship._autoDodgeFlipSign || 1;

      const phase = tNow * ((2 * Math.PI) / 1.25);
      const jink1 = flip * (Math.sin(phase) >= 0 ? 1 : -1);
      const jink2 = flip * 0.75 * Math.cos(phase * 0.75);

      const isEnemyYamato = Boolean(
        isHull(enemyShip.hullClass, 'yamato') || // ship-specific: Yamato orbit-bias doctrine
        enemyShip.weapons?.mainGun?.waveMotion === true ||
        enemyShip.weapons?.mainGun?.isWaveMotionGun === true
      );
      const isSmallSelf = !isHull(ship.hullClass, 'yamato') && // ship-specific: Yamato orbit-bias doctrine
        ship.weapons?.mainGun?.waveMotion !== true &&
        ship.weapons?.mainGun?.isWaveMotionGun !== true;
      const orbitBias = (isEnemyYamato && isSmallSelf && dist < 1000) ? 0.65 * flip : 0;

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
    ship._autoDodgeLastCharge = 0;
    activeThreat = 'weave';
    const phase = tNow * ((2 * Math.PI) / 2.4);
    const localDir = normVec({ x: 0, y: Math.sin(phase), z: 0.6 * Math.cos(phase * 0.5) });
    desiredWorldDir = normVec(bodyToWorld({ x: 0, y: localDir.y, z: localDir.z }, pose));
    perpFallback = bodyForward;
    perpBasis = {
      t1: bodyToWorld({ x: 0, y: 1, z: 0 }, pose),
      t2: bodyToWorld({ x: 0, y: 0, z: 1 }, pose),
    };
    scale = 0.70;
  }

  let safeWorldDir = chooseSafeEvasionDir(
    body.pos,
    desiredWorldDir,
    perpFallback,
    roomState,
    pose,
    caps,
    Boolean(urgentSlug)
  );

  // Evaluate Turn-Override Triggers (Trigger 3 > Trigger 2 > Trigger 1)
  let nextReason = 'none';
  let alignAxisBody = null;
  let targetWorldDir = null;

  // --- Trigger 3: hazard_escape ---
  const hazardScan = detectImminentHazard(body, roomState, hitRadius, a_nominal);
  const rotAvail = Math.max(rotCaps.yawAvail, rotCaps.pitchAvail);
  let trigger3Active = false;

  if (hazardScan.imminentHazard && hazardScan.primary) {
    const { escapeDir, requiredAccel } = hazardScan.primary;
    const escCurCap = dirCap(worldToBody(escapeDir, pose), caps);
    const escACur = a_nominal * escCurCap;
    const escBestAlt = bestHealthyBodyAxis(
      caps,
      pose,
      escapeDir,
      rotCaps,
      turnState.active && turnState.reason === 'hazard_escape' ? ROT_EXIT_MIN : ROT_ENTER_MIN
    );
    const mainDriveHealthy = (body.mainDrive?.health ?? 0) > 0 &&
      body.mainDrive?.powered !== false &&
      !body.mainDrive?.failed &&
      (ship.powerMap?.main_drive === undefined || ship.powerMap.main_drive > 0);
    const mainDrivePushingIntoHazard = (
      (body.mainDrive?.throttle > 0.1) ||
      (ship.helmInput?.forward > 0.1)
    ) && dot3(bodyForward, escapeDir) < -0.35;

    const axisCrippled = escCurCap < 0.35 && escBestAlt.cap >= Math.max(0.55, escCurCap + 0.25);
    const accelInsufficient = escACur < requiredAccel * 1.15 && (
      mainDrivePushingIntoHazard ||
      escBestAlt.cap >= escCurCap + 0.25 ||
      (mainDriveHealthy && dot3(bodyForward, escapeDir) < 0.5)
    );

    const preferFwdAxis = mainDrivePushingIntoHazard ||
      (accelInsufficient && mainDriveHealthy && dot3(bodyForward, escapeDir) < 0.5);
    const fwdRot = rotCapToAlign({ x: 1, y: 0, z: 0 }, escapeDir, pose, rotCaps);
    const candidateAxis = (preferFwdAxis && fwdRot.rotCap >= ROT_EXIT_MIN)
      ? { x: 1, y: 0, z: 0 }
      : escBestAlt.axis;
    const candidateRot = rotCapToAlign(candidateAxis, escapeDir, pose, rotCaps);

    if (turnState.active && turnState.reason === 'hazard_escape') {
      const exitMet = rotAvail < ROT_EXIT_MIN || candidateRot.rotCap < ROT_EXIT_MIN || (
        turnState.holdTimer <= 0 &&
        escCurCap >= 0.42 &&
        escACur >= requiredAccel * 1.40 &&
        !mainDrivePushingIntoHazard &&
        hazardScan.r < hazardScan.arenaR * 0.86 &&
        hazardScan.aGrav < 0.55 * a_nominal
      );
      if (!exitMet) {
        trigger3Active = true;
        nextReason = 'hazard_escape';
        alignAxisBody = candidateAxis;
        targetWorldDir = escapeDir;
        safeWorldDir = escapeDir;
        scale = 1.0;
        turnState.lastAlignAxis = candidateAxis;
        turnState.lastTargetDir = escapeDir;
      }
    } else if ((axisCrippled || accelInsufficient) && rotAvail >= ROT_ENTER_MIN && candidateRot.rotCap >= ROT_ENTER_MIN) {
      trigger3Active = true;
      nextReason = 'hazard_escape';
      alignAxisBody = candidateAxis;
      targetWorldDir = escapeDir;
      safeWorldDir = escapeDir;
      scale = 1.0;
      turnState.holdTimer = TURN_HOLD_DURATION;
      turnState.lastAlignAxis = candidateAxis;
      turnState.lastTargetDir = escapeDir;
    }
  } else if (
    turnState.active &&
    turnState.reason === 'hazard_escape' &&
    turnState.holdTimer > 0 &&
    turnState.lastAlignAxis &&
    turnState.lastTargetDir
  ) {
    const holdRot = rotCapToAlign(turnState.lastAlignAxis, turnState.lastTargetDir, pose, rotCaps);
    if (rotAvail >= ROT_EXIT_MIN && holdRot.rotCap >= ROT_EXIT_MIN) {
      trigger3Active = true;
      nextReason = 'hazard_escape';
      alignAxisBody = turnState.lastAlignAxis;
      targetWorldDir = turnState.lastTargetDir;
      safeWorldDir = turnState.lastTargetDir;
      scale = 1.0;
    }
  }

  // --- Trigger 2: urgent_slug ---
  let trigger2Active = false;
  if (!trigger3Active && urgentSlug) {
    const slugCurCap = dirCap(worldToBody(safeWorldDir, pose), caps);
    const slugACur = a_nominal * slugCurCap;
    const deltaD_cur = 0.5 * slugACur * urgentSlug.tCpa * urgentSlug.tCpa;
    const clearTarget = urgentSlug.clearRadius + 12.0;
    const cannotClear = (urgentSlug.cpaDist + deltaD_cur) < clearTarget;

    const minRotNeeded = (turnState.active && turnState.reason === 'urgent_slug')
      ? ROT_EXIT_MIN
      : ROT_ENTER_MIN;
    const slugBestAlt = bestHealthyBodyAxis(caps, pose, safeWorldDir, rotCaps, minRotNeeded);

    // Subcase 2A: Jet Asymmetry
    let sub2A = false;
    if (cannotClear && slugCurCap < 0.70 && slugBestAlt.cap >= slugCurCap + 0.30 && slugBestAlt.rotCap >= minRotNeeded) {
      const maxRate = Math.max(0.05, body.maxManualYawRate || 0.5);
      const tauRot = 0.8 * (body.length || 300) * (body.rcsThrust || 30000) *
        (body.modules?.helm === 'overdrive_rcs' ? 1.35 : 1.0) *
        (body.rcsThermal?.overheated ? 0.30 : 1.0) *
        rcsPowerScale *
        Math.max(0.15, slugBestAlt.rotCap);
      const alphaRot = tauRot / (body.inertia || 1e6);
      const tRamp = Math.min(0.6, maxRate / Math.max(0.01, alphaRot));
      const tRot = (slugBestAlt.angErr / maxRate) + 0.5 * tRamp;
      const tRem = Math.max(0, urgentSlug.tCpa - 0.5 * tRot);
      if (tRem >= 0.35 && 0.5 * a_nominal * slugBestAlt.cap * tRem * tRem > deltaD_cur + 6.0) {
        sub2A = true;
      }
    }

    // Subcase 2B: Capsule Hull Tip-Swing / Edge-On
    let sub2B = false;
    let sub2BAxis = null;
    const cosEdge = Math.abs(dot3(bodyForward, urgentSlug.slugVelUnit));
    if (cannotClear && isCapsuleHull(body) && urgentSlug.tCpa >= 0.60 && rotCaps.yawAvail >= 0.20 && cosEdge < 0.85) {
      const tipHalfLength = body.hull?.shieldCapsule?.tipHalfLength || (body.length || 300) * 0.5;
      const maxTurnRate = body.maxManualYawRate || 0.2;
      const tipSwing = urgentSlug.cpaFromCom * Math.min(0.8, maxTurnRate * urgentSlug.tCpa * 0.55);
      const forcedAxial = Math.abs(worldToBody(safeWorldDir, pose).x) > 0.55;
      if ((forcedAxial && cosEdge < 0.75) || (urgentSlug.cpaFromCom > 0.25 * tipHalfLength && tipSwing >= 8.0)) {
        const edgeDot = dot3(bodyForward, urgentSlug.slugVelUnit);
        let preferredSign = edgeDot >= 0 ? 1 : -1;
        if (Math.abs(edgeDot) < 0.05 && urgentSlug.cpaFromCom > 0.25 * tipHalfLength) {
          const c1Rel = {
            x: urgentSlug.c1.x - body.pos.x,
            y: urgentSlug.c1.y - body.pos.y,
            z: urgentSlug.c1.z - (body.pos.z ?? 0),
          };
          const c1Body = worldToBody(c1Rel, pose);
          preferredSign = c1Body.x >= 0 ? 1 : -1;
        }
        const candA = { x: preferredSign, y: 0, z: 0 };
        const candB = { x: -preferredSign, y: 0, z: 0 };
        const rotA = rotCapToAlign(candA, urgentSlug.slugVelUnit, pose, rotCaps);
        const rotB = rotCapToAlign(candB, urgentSlug.slugVelUnit, pose, rotCaps);
        if (rotA.rotCap >= minRotNeeded) {
          sub2B = true;
          sub2BAxis = candA;
        } else if (rotB.rotCap >= minRotNeeded) {
          sub2B = true;
          sub2BAxis = candB;
        }
      }
    }

    if (turnState.active && turnState.reason === 'urgent_slug') {
      const cleared = (urgentSlug.cpaDist + deltaD_cur) >= urgentSlug.clearRadius + 24.0;
      let holdAxis = null;
      let holdTarget = null;
      if (sub2B && sub2BAxis) {
        holdAxis = sub2BAxis;
        holdTarget = urgentSlug.slugVelUnit;
      } else if (sub2A) {
        holdAxis = slugBestAlt.axis;
        holdTarget = safeWorldDir;
      } else if (turnState.subcase === '2B' && isCapsuleHull(body) && cosEdge < 0.96) {
        const edgeDot = dot3(bodyForward, urgentSlug.slugVelUnit);
        const cand = { x: edgeDot >= 0 ? 1 : -1, y: 0, z: 0 };
        if (rotCapToAlign(cand, urgentSlug.slugVelUnit, pose, rotCaps).rotCap >= ROT_EXIT_MIN) {
          holdAxis = cand;
          holdTarget = urgentSlug.slugVelUnit;
        }
      } else if (turnState.subcase === '2A' && slugBestAlt.rotCap >= ROT_EXIT_MIN && slugCurCap < 0.70) {
        holdAxis = slugBestAlt.axis;
        holdTarget = safeWorldDir;
      }

      const exitMet = !holdAxis || (turnState.holdTimer <= 0 && cleared);
      if (!exitMet && holdAxis) {
        trigger2Active = true;
        nextReason = 'urgent_slug';
        alignAxisBody = holdAxis;
        targetWorldDir = holdTarget;
      }
    } else if (sub2B && sub2BAxis) {
      trigger2Active = true;
      nextReason = 'urgent_slug';
      alignAxisBody = sub2BAxis;
      targetWorldDir = urgentSlug.slugVelUnit;
      turnState.holdTimer = TURN_HOLD_DURATION;
      turnState.subcase = '2B';
    } else if (sub2A) {
      trigger2Active = true;
      nextReason = 'urgent_slug';
      alignAxisBody = slugBestAlt.axis;
      targetWorldDir = safeWorldDir;
      turnState.holdTimer = TURN_HOLD_DURATION;
      turnState.subcase = '2A';
    }
  }

  // --- Trigger 1: damaged_jets ---
  if (!trigger3Active && !trigger2Active && !urgentSlug) {
    const curCap = dirCap(worldToBody(safeWorldDir, pose), caps);
    const minRotNeeded = (turnState.active && turnState.reason === 'damaged_jets')
      ? ROT_EXIT_MIN
      : ROT_ENTER_MIN;
    const alt = bestHealthyBodyAxis(caps, pose, safeWorldDir, rotCaps, minRotNeeded);
    const rotCapOk = alt.rotCap >= minRotNeeded;

    if (turnState.active && turnState.reason === 'damaged_jets') {
      const exitMet = !rotCapOk || (turnState.holdTimer <= 0 && (curCap >= 0.42 || alt.cap < 0.40));
      if (!exitMet) {
        nextReason = 'damaged_jets';
        alignAxisBody = alt.axis;
        targetWorldDir = safeWorldDir;
      }
    } else {
      // Only consider Trigger 1 if all hazard-free { ±t1, ±t2 } perpendicular directions are < 0.25
      let bestPerpCap = 0;
      if (perpBasis) {
        const perpDirs = [
          perpBasis.t1,
          { x: -perpBasis.t1.x, y: -perpBasis.t1.y, z: -perpBasis.t1.z },
          perpBasis.t2,
          { x: -perpBasis.t2.x, y: -perpBasis.t2.y, z: -perpBasis.t2.z },
        ];
        for (const d of perpDirs) {
          if (!directionHitsHazard(body.pos, d, roomState, 280)) {
            const c = dirCap(worldToBody(d, pose), caps);
            if (c > bestPerpCap) bestPerpCap = c;
          }
        }
      }

      if (bestPerpCap < 0.25 && curCap < 0.25 && alt.cap >= Math.max(0.50, curCap + 0.25) && rotCapOk) {
        nextReason = 'damaged_jets';
        alignAxisBody = alt.axis;
        targetWorldDir = safeWorldDir;
        turnState.holdTimer = TURN_HOLD_DURATION;
      }
    }
  }

  // Update persisted turn state & compute steering
  let turn = 0;
  let pitch = 0;
  if (nextReason !== 'none' && alignAxisBody && targetWorldDir) {
    turnState.active = true;
    turnState.reason = nextReason;
    const steer = computeSteerCommands(alignAxisBody, targetWorldDir, pose, body, rotCaps);
    turn = steer.turn;
    pitch = steer.pitch;
  } else {
    turnState.active = false;
    turnState.reason = 'none';
    turnState.holdTimer = 0;
    turnState.subcase = null;
  }

  // Project safeWorldDir to body frame and respect broken/unpowered directional axes
  const bodyDir = worldToBody(safeWorldDir, pose);
  let bx = bodyDir.x;
  let by = bodyDir.y;
  let bz = bodyDir.z;

  if (bx > 0 && caps.fwdCap <= 0) bx = 0;
  if (bx < 0 && caps.revCap <= 0) bx = 0;
  if (by > 0 && caps.stbdCap <= 0) by = 0;
  if (by < 0 && caps.portCap <= 0) by = 0;
  if (bz > 0 && caps.upCap <= 0) bz = 0;
  if (bz < 0 && caps.downCap <= 0) bz = 0;

  const survMag = Math.hypot(bx, by, bz);
  if (survMag > 0.05 && survMag < 0.99) {
    bx /= survMag;
    by /= survMag;
    bz /= survMag;
  } else if (survMag <= 0.05 && !urgentSlug && nextReason !== 'hazard_escape') {
    if (Math.abs(bodyDir.y) > 0.1) {
      if (bodyDir.y > 0 && caps.stbdCap <= 0 && caps.portCap > 0) by = -0.5;
      else if (bodyDir.y < 0 && caps.portCap <= 0 && caps.stbdCap > 0) by = 0.5;
    }
    if (Math.abs(bodyDir.z) > 0.1 && by === 0) {
      if (bodyDir.z > 0 && caps.upCap <= 0 && caps.downCap > 0) bz = -0.5;
      else if (bodyDir.z < 0 && caps.downCap <= 0 && caps.upCap > 0) bz = 0.5;
    }
  }

  let rcsForward = clamp(bx * scale, -1, 1);
  let strafe = clamp(by * scale, -1, 1);
  let heave = clamp(bz * scale, -1, 1);

  // Headroom reservation so shared lateral/vertical banks retain torque authority when turning/pitching
  if (Math.abs(turn) > 0.05) {
    strafe = clamp(strafe, -0.65, 0.65);
  }
  if (Math.abs(pitch) > 0.05) {
    heave = clamp(heave, -0.65, 0.65);
  }

  return {
    strafe,
    heave,
    rcsForward,
    turn,
    pitch,
    activeThreat,
    turnReason: nextReason,
  };
}
