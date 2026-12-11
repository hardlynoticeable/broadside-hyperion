/**
 * BROADSIDE HYPERION — Rigid Body Collisions & Impulse Resolution
 * Implements circle/sphere collision detection, 3D rigid-body impulse
 * resolution with full 3D angular momentum transfer & Coulomb scraping friction,
 * and damage calculation (with reinforced prow modifier).
 */

import { COLLISION_RESTITUTION, clampAngularVelocity } from './constants.js';
import { bodyToWorld, worldToBody } from '../../public/js/dreadnought-spec.js';

const MU_SCRAPE = 0.25;
const MIN_COS_PITCH = 0.1736;

/**
 * Checks for collision between two circles or spheres in 3D.
 * Returns hit boolean, overlap depth, normal pointing from 1 to 2, and contact point.
 */
export function checkCircleCollision(pos1, r1, pos2, r2) {
  const dx = pos2.x - pos1.x;
  const dy = pos2.y - pos1.y;
  const dz = (pos2.z ?? 0) - (pos1.z ?? 0);
  const distSq = dx * dx + dy * dy + dz * dz;
  const radSum = r1 + r2;

  if (distSq >= radSum * radSum) {
    return {
      hit: false,
      depth: 0,
      normal: { x: 0, y: 0, z: 0 },
      contactPoint: null,
    };
  }

  const dist = Math.sqrt(distSq);
  const depth = radSum - dist;
  let nx = 1;
  let ny = 0;
  let nz = 0;

  if (dist > 1e-6) {
    nx = dx / dist;
    ny = dy / dist;
    nz = dz / dist;
  }

  const contactPoint = {
    x: pos1.x + nx * (r1 - depth * 0.5),
    y: pos1.y + ny * (r1 - depth * 0.5),
    z: (pos1.z ?? 0) + nz * (r1 - depth * 0.5),
  };

  return {
    hit: true,
    depth,
    normal: { x: nx, y: ny, z: nz },
    contactPoint,
  };
}

export const checkSphereCollision = checkCircleCollision;

function poseOf(body) {
  return {
    angle: body?.angle || 0,
    pitch: body?.pitch || 0,
    rollAngle: body?.rollAngle || 0,
  };
}

/**
 * Converts a body's Euler angular rates (omega, pitchOmega, rollOmega) into its
 * world-frame angular velocity vector { x, y, z } (such that v_point = w x r).
 *
 * @param {object} body
 * @returns {{ x: number, y: number, z: number }}
 */
export function getBodyAngularVelocityWorld(body) {
  if (!body) return { x: 0, y: 0, z: 0 };
  if (
    body.angVel &&
    body.omega === undefined &&
    body.pitchOmega === undefined &&
    body.rollOmega === undefined
  ) {
    return {
      x: body.angVel.x || 0,
      y: body.angVel.y || 0,
      z: body.angVel.z || 0,
    };
  }
  const pitch = body.pitch || 0;
  const roll = body.rollAngle || 0;
  const cosP = Math.max(MIN_COS_PITCH, Math.cos(pitch));
  const cosR = Math.cos(roll);
  const sinR = Math.sin(roll);

  const omegaWorldYaw = (body.omega || 0) * cosP;
  const omegaBody = omegaWorldYaw * cosR - (body.pitchOmega || 0) * sinR;
  const pitchOmegaBody = omegaWorldYaw * sinR + (body.pitchOmega || 0) * cosR;
  const rollOmega = body.rollOmega || 0;

  return bodyToWorld(
    { x: -rollOmega, y: -pitchOmegaBody, z: omegaBody },
    { angle: body.angle || 0, pitch, rollAngle: roll }
  );
}

/**
 * Applies a 3D world-space linear impulse vector at `contactPoint` to `body`'s
 * angular rates (omega, pitchOmega, rollOmega) via body-frame inertia tensor
 * (rollInertia, pitchInertia, inertia).
 *
 * @param {object} body
 * @param {{ x: number, y: number, z?: number }} impulseVec
 * @param {{ x: number, y: number, z?: number }} contactPoint
 */
export function apply3DRotationalImpulse(body, impulseVec, contactPoint) {
  if (!body || !impulseVec || !contactPoint || !body.pos) return;
  const invYaw = body.inertia ? 1 / body.inertia : 0;
  const invPitch = body.pitchInertia ? 1 / body.pitchInertia : invYaw;
  const invRoll = body.rollInertia ? 1 / body.rollInertia : invYaw;
  if (invYaw === 0 && invPitch === 0 && invRoll === 0) return;

  const rx = (contactPoint.x ?? 0) - (body.pos.x ?? 0);
  const ry = (contactPoint.y ?? 0) - (body.pos.y ?? 0);
  const rz = (contactPoint.z ?? 0) - (body.pos.z ?? 0);

  const jx = impulseVec.x || 0;
  const jy = impulseVec.y || 0;
  const jz = impulseVec.z || 0;

  // World angular impulse: L = r x J
  const lx = ry * jz - rz * jy;
  const ly = rz * jx - rx * jz;
  const lz = rx * jy - ry * jx;

  const pose = poseOf(body);
  const Lbody = worldToBody({ x: lx, y: ly, z: lz }, pose);

  const dOmegaBody = Lbody.z * invYaw;
  const dPitchOmegaBody = -Lbody.y * invPitch;
  const dRollOmega = -Lbody.x * invRoll;

  const cosP = Math.max(MIN_COS_PITCH, Math.cos(pose.pitch));
  const cosR = Math.cos(pose.rollAngle);
  const sinR = Math.sin(pose.rollAngle);

  const dOmegaWorldYaw = dOmegaBody * cosR + dPitchOmegaBody * sinR;
  const dPitchOmega = -dOmegaBody * sinR + dPitchOmegaBody * cosR;
  const dOmega = dOmegaWorldYaw / cosP;

  body.omega = (body.omega || 0) + dOmega;
  if (typeof body.pitchOmega === 'number' || Math.abs(dPitchOmega) > 1e-12) {
    body.pitchOmega = (body.pitchOmega || 0) + dPitchOmega;
  }
  if (typeof body.rollOmega === 'number' || Math.abs(dRollOmega) > 1e-12) {
    body.rollOmega = (body.rollOmega || 0) + dRollOmega;
  }

  if (typeof body.clampAngularVelocity === 'function') {
    body.clampAngularVelocity();
  } else if (!body.isDebris) {
    clampAngularVelocity(body);
  }
}

function angularInvEffMass(body, r, dir) {
  const invYaw = body.inertia ? 1 / body.inertia : 0;
  const invPitch = body.pitchInertia ? 1 / body.pitchInertia : invYaw;
  const invRoll = body.rollInertia ? 1 / body.rollInertia : invYaw;
  if (invYaw === 0 && invPitch === 0 && invRoll === 0) return 0;

  // Torque lever arm: tau = r x dir
  const tx = r.y * dir.z - r.z * dir.y;
  const ty = r.z * dir.x - r.x * dir.z;
  const tz = r.x * dir.y - r.y * dir.x;

  const tb = worldToBody({ x: tx, y: ty, z: tz }, poseOf(body));
  return tb.x * tb.x * invRoll + tb.y * tb.y * invPitch + tb.z * tb.z * invYaw;
}

function contactPointVelocity(body, r) {
  const w = getBodyAngularVelocityWorld(body);
  return {
    x: (body.vel.x || 0) + (w.y * r.z - w.z * r.y),
    y: (body.vel.y || 0) + (w.z * r.x - w.x * r.z),
    z: (body.vel.z || 0) + (w.x * r.y - w.y * r.x),
  };
}

/**
 * Resolves 3D rigid-body collision impulse between bodyA and bodyB.
 * Normal points from bodyA to bodyB.
 * Computes linear velocity delta (x, y, z), full 3D angular velocity delta
 * (omega, pitchOmega, rollOmega), Coulomb scraping friction (mu = 0.25),
 * and kinetic damage.
 *
 * @param {object} bodyA - First rigid body
 * @param {object} bodyB - Second rigid body
 * @param {object} contactPoint - World coordinate of impact { x, y, [z] }
 * @param {object} normal - Unit normal pointing from A to B { x, y, [z] }
 * @param {number} [restitution=COLLISION_RESTITUTION] - Coefficient of restitution
 */
export function resolveImpulse(
  bodyA,
  bodyB,
  contactPoint,
  normal,
  restitution = COLLISION_RESTITUTION
) {
  const nx = normal.x || 0;
  const ny = normal.y || 0;
  const nz = normal.z || 0;
  const nDir = { x: nx, y: ny, z: nz };

  const cz = contactPoint.z ?? 0;
  const rA = {
    x: contactPoint.x - bodyA.pos.x,
    y: contactPoint.y - bodyA.pos.y,
    z: cz - (bodyA.pos.z ?? 0),
  };
  const rB = {
    x: contactPoint.x - bodyB.pos.x,
    y: contactPoint.y - bodyB.pos.y,
    z: cz - (bodyB.pos.z ?? 0),
  };

  // Point velocities: u = v + omega x r
  const uA = contactPointVelocity(bodyA, rA);
  const uB = contactPointVelocity(bodyB, rB);

  // Relative velocity (A relative to B)
  const vRelX = uA.x - uB.x;
  const vRelY = uA.y - uB.y;
  const vRelZ = uA.z - uB.z;

  // Closing velocity along normal (pointing from A to B)
  const vClosing = vRelX * nx + vRelY * ny + vRelZ * nz;

  // If bodies are separating, no impulse
  if (vClosing <= 0) {
    return {
      impulseScalar: 0,
      damageA: 0,
      damageB: 0,
      tangentialSpeed: 0,
      tangentDir: { x: 0, y: 0, z: 0 },
      isScrape: false,
    };
  }

  const invMassA = bodyA.mass ? 1 / bodyA.mass : 0;
  const invMassB = bodyB.mass ? 1 / bodyB.mass : 0;

  const invEffMass =
    invMassA +
    invMassB +
    angularInvEffMass(bodyA, rA, nDir) +
    angularInvEffMass(bodyB, rB, nDir);

  if (invEffMass < 1e-9) {
    return {
      impulseScalar: 0,
      damageA: 0,
      damageB: 0,
      tangentialSpeed: 0,
      tangentDir: { x: 0, y: 0, z: 0 },
      isScrape: false,
    };
  }

  // Normal impulse scalar
  const J = ((1 + restitution) * vClosing) / invEffMass;
  const jnA = { x: -J * nx, y: -J * ny, z: -J * nz };
  const jnB = { x: J * nx, y: J * ny, z: J * nz };

  bodyA.vel.x = (bodyA.vel.x || 0) + jnA.x * invMassA;
  bodyA.vel.y = (bodyA.vel.y || 0) + jnA.y * invMassA;
  bodyA.vel.z = (bodyA.vel.z || 0) + jnA.z * invMassA;
  apply3DRotationalImpulse(bodyA, jnA, contactPoint);

  bodyB.vel.x = (bodyB.vel.x || 0) + jnB.x * invMassB;
  bodyB.vel.y = (bodyB.vel.y || 0) + jnB.y * invMassB;
  bodyB.vel.z = (bodyB.vel.z || 0) + jnB.z * invMassB;
  apply3DRotationalImpulse(bodyB, jnB, contactPoint);

  // Tangential scraping friction (Coulomb, post-normal relative contact velocity)
  const uA2 = contactPointVelocity(bodyA, rA);
  const uB2 = contactPointVelocity(bodyB, rB);
  const wx = uA2.x - uB2.x;
  const wy = uA2.y - uB2.y;
  const wz = uA2.z - uB2.z;
  const wn = wx * nx + wy * ny + wz * nz;
  const vtx = wx - wn * nx;
  const vty = wy - wn * ny;
  const vtz = wz - wn * nz;
  const vtMag = Math.hypot(vtx, vty, vtz);
  let tangentDir = { x: 0, y: 0, z: 0 };

  if (vtMag > 1e-6) {
    const tx = vtx / vtMag;
    const ty = vty / vtMag;
    const tz = vtz / vtMag;
    tangentDir = { x: tx, y: ty, z: tz };
    const kt =
      invMassA +
      invMassB +
      angularInvEffMass(bodyA, rA, tangentDir) +
      angularInvEffMass(bodyB, rB, tangentDir);
    if (kt > 1e-9) {
      const jt = Math.min(MU_SCRAPE * J, vtMag / kt);
      if (jt > 0) {
        const jtA = { x: -jt * tx, y: -jt * ty, z: -jt * tz };
        const jtB = { x: jt * tx, y: jt * ty, z: jt * tz };

        bodyA.vel.x = (bodyA.vel.x || 0) + jtA.x * invMassA;
        bodyA.vel.y = (bodyA.vel.y || 0) + jtA.y * invMassA;
        bodyA.vel.z = (bodyA.vel.z || 0) + jtA.z * invMassA;
        apply3DRotationalImpulse(bodyA, jtA, contactPoint);

        bodyB.vel.x = (bodyB.vel.x || 0) + jtB.x * invMassB;
        bodyB.vel.y = (bodyB.vel.y || 0) + jtB.y * invMassB;
        bodyB.vel.z = (bodyB.vel.z || 0) + jtB.z * invMassB;
        apply3DRotationalImpulse(bodyB, jtB, contactPoint);
      }
    }
  }

  // Kinetic collision damage calculation: D = max(0, |J| * 0.05 - armor)
  const Jmag = Math.abs(J);
  let damageA = Math.max(0, Jmag * 0.05 - (bodyA.armor || 0));
  let damageB = Math.max(0, Jmag * 0.05 - (bodyB.armor || 0));

  // Determine if contact is at the Bow (rx > 0 in ship-local coordinates)
  const rAlocalX = worldToBody(rA, poseOf(bodyA)).x;
  const prowHitA = rAlocalX > 0 && bodyA.modules?.helm === 'reinforced_prow';

  const rBlocalX = worldToBody(rB, poseOf(bodyB)).x;
  const prowHitB = rBlocalX > 0 && bodyB.modules?.helm === 'reinforced_prow';

  // Reinforced prow: -60% self damage, +150% opponent damage
  if (prowHitA) {
    damageA *= 0.4;
    damageB *= 2.5;
  }
  if (prowHitB) {
    damageB *= 0.4;
    damageA *= 2.5;
  }

  if (typeof bodyA.hullHp === 'number') {
    bodyA.hullHp = Math.max(0, bodyA.hullHp - damageA);
  }
  if (typeof bodyB.hullHp === 'number') {
    bodyB.hullHp = Math.max(0, bodyB.hullHp - damageB);
  }

  return {
    impulseScalar: J,
    damageA,
    damageB,
    tangentialSpeed: vtMag,
    tangentDir,
    isScrape: vtMag > 15,
  };
}
