/**
 * BROADSIDE HYPERION - Ship hit volumes (pure).
 *
 * Sphere hulls (corvette) keep the legacy volumes: 0.45 L for
 * projectile queries and 0.4 L for contacts and blasts. Capsule hulls
 * (`hull.hitShape === 'capsule'`, frigate, dreadnought, and battlestar) use a capsule along the body
 * X axis through the centre of mass: radius `shieldCapsule.radius`, tip-to-centre
 * `shieldCapsule.tipHalfLength`, so the axis segment has half-length
 * `tipHalfLength - radius`. Body frame: +X bow, +Y starboard, +Z dorsal.
 */

import { bodyToWorld } from '../../public/js/dreadnought-spec.js';
import { checkCircleCollision } from './collisions.js';

const PROJECTILE_SPHERE_FACTOR = 0.45;
const CONTACT_SPHERE_FACTOR = 0.4;
const DEFAULT_LENGTH = 300;

/** True when the body (or ship entity) uses the capsule hit volume. */
export function isCapsuleHull(body) {
  const b = body?.body ?? body;
  return b?.hull?.hitShape === 'capsule' && Boolean(b.hull.shieldCapsule);
}

function resolveBody(body) {
  return body?.body ?? body;
}

function centreOf(body) {
  const p = body.pos || { x: 0, y: 0, z: 0 };
  return { x: p.x ?? 0, y: p.y ?? 0, z: p.z ?? 0 };
}

/**
 * World-space axis segment and radius.
 * Sphere hulls: a = b = centre, radius 0.45 L (0.4 L when `contact` is true).
 */
export function getShipAxisSegment(bodyLike, { contact = false } = {}) {
  const body = resolveBody(bodyLike);
  const c = centreOf(body);
  if (isCapsuleHull(body)) {
    const { radius, tipHalfLength } = body.hull.shieldCapsule;
    const half = Math.max(0, tipHalfLength - radius);
    const d = bodyToWorld({ x: half, y: 0, z: 0 }, {
      angle: body.angle, pitch: body.pitch, rollAngle: body.rollAngle,
    });
    return {
      a: { x: c.x - d.x, y: c.y - d.y, z: c.z - d.z },
      b: { x: c.x + d.x, y: c.y + d.y, z: c.z + d.z },
      radius,
    };
  }
  const factor = contact ? CONTACT_SPHERE_FACTOR : PROJECTILE_SPHERE_FACTOR;
  return { a: c, b: { ...c }, radius: (body.length || DEFAULT_LENGTH) * factor };
}

function closestOnSegment(a, b, p) {
  const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
  const len2 = abx * abx + aby * aby + abz * abz;
  if (len2 < 1e-12) return { x: a.x, y: a.y, z: a.z };
  let t = ((p.x - a.x) * abx + (p.y - a.y) * aby + ((p.z ?? 0) - a.z) * abz) / len2;
  t = Math.max(0, Math.min(1, t));
  return { x: a.x + abx * t, y: a.y + aby * t, z: a.z + abz * t };
}

/** Closest point on the ship's axis segment (the centre for sphere hulls). */
export function closestPointOnShipAxis(bodyLike, p) {
  const body = resolveBody(bodyLike);
  if (!isCapsuleHull(body)) return centreOf(body);
  const { a, b } = getShipAxisSegment(body);
  return closestOnSegment(a, b, p);
}

/**
 * Projectile test. Sphere hulls: dist(centre, p) <= 0.45 L + extraR, identical
 * to the legacy condition. Capsule: dist(p, axis) <= radius + extraR.
 */
export function shipPointHit(bodyLike, p, extraR = 0) {
  const body = resolveBody(bodyLike);
  if (isCapsuleHull(body)) {
    const q = closestPointOnShipAxis(body, p);
    const dist = Math.hypot(p.x - q.x, p.y - q.y, (p.z ?? 0) - q.z);
    return dist <= body.hull.shieldCapsule.radius + extraR;
  }
  const c = centreOf(body);
  const dist = Math.hypot(p.x - c.x, p.y - c.y, (p.z ?? 0) - c.z);
  return dist <= (body.length || DEFAULT_LENGTH) * PROJECTILE_SPHERE_FACTOR + extraR;
}

/** Vector from the closest axis point (sphere: the centre) to p. Unnormalized. */
export function shipHitNormal(bodyLike, p) {
  const body = resolveBody(bodyLike);
  const q = closestPointOnShipAxis(body, p);
  return { x: p.x - q.x, y: p.y - q.y, z: (p.z ?? 0) - q.z };
}

/** Distance from p to the ship hull volume's reference axis (centre for spheres). */
export function distanceToShipAxis(bodyLike, p) {
  const n = shipHitNormal(bodyLike, p);
  return Math.hypot(n.x, n.y, n.z);
}

/**
 * Ship vs sphere contact in the shape of `checkCircleCollision`
 * ({ hit, depth, normal (ship -> sphere), contactPoint }).
 * Sphere hulls use `sphereRadius` (default 0.4 L) at the centre, exactly as before.
 */
export function shipContactWith(bodyLike, pos, r, sphereRadius) {
  const body = resolveBody(bodyLike);
  if (!isCapsuleHull(body)) {
    const sr = sphereRadius ?? (body.length || DEFAULT_LENGTH) * CONTACT_SPHERE_FACTOR;
    return checkCircleCollision(centreOf(body), sr, pos, r);
  }
  const q = closestPointOnShipAxis(body, pos);
  return checkCircleCollision(q, body.hull.shieldCapsule.radius, pos, r);
}

/** Closest points between segments p1-q1 and p2-q2 (Ericson, handles parallel and degenerate). */
export function closestPointsBetweenSegments(p1, q1, p2, q2) {
  const d1 = { x: q1.x - p1.x, y: q1.y - p1.y, z: q1.z - p1.z };
  const d2 = { x: q2.x - p2.x, y: q2.y - p2.y, z: q2.z - p2.z };
  const r = { x: p1.x - p2.x, y: p1.y - p2.y, z: p1.z - p2.z };
  const a = d1.x * d1.x + d1.y * d1.y + d1.z * d1.z;
  const e = d2.x * d2.x + d2.y * d2.y + d2.z * d2.z;
  const f = d2.x * r.x + d2.y * r.y + d2.z * r.z;
  const EPS = 1e-9;
  let s, t;
  if (a <= EPS && e <= EPS) {
    s = 0; t = 0;
  } else if (a <= EPS) {
    s = 0; t = Math.max(0, Math.min(1, f / e));
  } else {
    const c = d1.x * r.x + d1.y * r.y + d1.z * r.z;
    if (e <= EPS) {
      t = 0; s = Math.max(0, Math.min(1, -c / a));
    } else {
      const b = d1.x * d2.x + d1.y * d2.y + d1.z * d2.z;
      const denom = a * e - b * b;
      s = denom > EPS * a * e ? Math.max(0, Math.min(1, (b * f - c * e) / denom)) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = Math.max(0, Math.min(1, -c / a)); }
      else if (t > 1) { t = 1; s = Math.max(0, Math.min(1, (b - c) / a)); }
    }
  }
  return {
    c1: { x: p1.x + d1.x * s, y: p1.y + d1.y * s, z: p1.z + d1.z * s },
    c2: { x: p2.x + d2.x * t, y: p2.y + d2.y * t, z: p2.z + d2.z * t },
  };
}

/**
 * Ship vs ship contact (normal points from A to B). Sphere hulls are degenerate
 * segments with radius 0.4 L, so sphere-vs-sphere equals the legacy test exactly.
 */
export function shipShipContact(bodyA, bodyB) {
  const A = resolveBody(bodyA);
  const B = resolveBody(bodyB);
  const sa = getShipAxisSegment(A, { contact: true });
  const sb = getShipAxisSegment(B, { contact: true });
  const { c1, c2 } = closestPointsBetweenSegments(sa.a, sa.b, sb.a, sb.b);
  const col = checkCircleCollision(c1, sa.radius, c2, sb.radius);
  if (col.hit && Math.hypot(c2.x - c1.x, c2.y - c1.y, c2.z - c1.z) <= 1e-6) {
    // Axes cross: fall back to the centre-to-centre direction.
    const ca = centreOf(A), cb = centreOf(B);
    let nx = cb.x - ca.x, ny = cb.y - ca.y, nz = cb.z - ca.z;
    const m = Math.hypot(nx, ny, nz);
    if (m > 1e-6) { nx /= m; ny /= m; nz /= m; } else { nx = 1; ny = 0; nz = 0; }
    col.normal = { x: nx, y: ny, z: nz };
  }
  return col;
}
