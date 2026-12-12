/**
 * BROADSIDE HYPERION - Ship hit volumes (pure).
 *
 * Legacy sphere/capsule shield volumes plus compound multi-primitive hull
 * hit volumes (disc + capsules + spheres) defined in shared/hulls/hit-volumes.js.
 * Body frame: +X bow, +Y starboard, +Z dorsal.
 */

import { bodyToWorld, worldToBody } from '../../public/js/dreadnought-spec.js';
import { getHullHitPrimitives, isKnownHullKey, resolveHullKey } from '../../shared/hulls/index.js';
import { checkCircleCollision } from './collisions.js';

const PROJECTILE_SPHERE_FACTOR = 0.45;
const CONTACT_SPHERE_FACTOR = 0.4;
const DEFAULT_LENGTH = 300;
const SHIELDLESS_HULLS = new Set(['nx01', 'galactica', 'rocinante']);

/** True when the body (or ship entity) uses the capsule hit volume. */
export function isCapsuleHull(body) {
  const b = body?.body ?? body;
  return b?.hull?.hitShape === 'capsule' && Boolean(b.hull.shieldCapsule);
}

function resolveBody(body) {
  return body?.body ?? body;
}

function centreOf(body) {
  const p = body?.pos || { x: 0, y: 0, z: 0 };
  return { x: p.x ?? 0, y: p.y ?? 0, z: p.z ?? 0 };
}

function poseOf(body) {
  return {
    angle: body?.angle ?? 0,
    pitch: body?.pitch ?? 0,
    rollAngle: body?.rollAngle ?? ((body?.rollState || 0) * Math.PI),
  };
}

function getBodyHullKey(bodyLike) {
  const body = resolveBody(bodyLike);
  return body?.hullClassKey ?? body?.hullClass ?? bodyLike?.hullClass ?? bodyLike?.hullClassKey ?? null;
}

function toLocalPoint(body, p) {
  const c = centreOf(body);
  return worldToBody(
    { x: p.x - c.x, y: p.y - c.y, z: (p.z ?? 0) - c.z },
    poseOf(body)
  );
}

function toWorldPoint(body, localP) {
  const c = centreOf(body);
  const w = bodyToWorld(localP, poseOf(body));
  return { x: c.x + w.x, y: c.y + w.y, z: c.z + w.z };
}

function normalizeVec(v, fallback = { x: 0, y: 0, z: 1 }) {
  const x = v?.x ?? 0;
  const y = v?.y ?? 0;
  const z = v?.z ?? 0;
  const m = Math.hypot(x, y, z);
  if (m < 1e-12) return { ...fallback };
  return { x: x / m, y: y / m, z: z / m };
}

/**
 * Closest point on a flat circular core disc (radius `coreR = max(0, radius - halfThickness)`)
 * in local space, returning `{ corePoint, shellRadius }`.
 */
function closestCoreOnDisc(prim, localPt) {
  const c = prim.center || { x: 0, y: 0, z: 0 };
  const n = normalizeVec(prim.normal, { x: 0, y: 0, z: 1 });
  const shellR = prim.halfThickness ?? 0;
  const coreR = Math.max(0, (prim.radius ?? 0) - shellR);

  const dx = (localPt.x ?? 0) - (c.x ?? 0);
  const dy = (localPt.y ?? 0) - (c.y ?? 0);
  const dz = (localPt.z ?? 0) - (c.z ?? 0);

  const h = dx * n.x + dy * n.y + dz * n.z;
  const rx = dx - h * n.x;
  const ry = dy - h * n.y;
  const rz = dz - h * n.z;
  const r = Math.hypot(rx, ry, rz);

  const scale = r > coreR && r > 1e-12 ? coreR / r : 1;
  return {
    corePoint: {
      x: (c.x ?? 0) + rx * scale,
      y: (c.y ?? 0) + ry * scale,
      z: (c.z ?? 0) + rz * scale,
    },
    shellRadius: shellR,
    normal: n,
  };
}

/**
 * Closest point on a rounded-disc primitive in local coordinates using
 * Minkowski core (`coreR = max(0, prim.radius - prim.halfThickness)`, `shellR = prim.halfThickness`).
 */
export function closestPointOnDiscLocal(prim, localPt) {
  const { corePoint, shellRadius } = closestCoreOnDisc(prim, localPt);
  const px = localPt.x ?? 0;
  const py = localPt.y ?? 0;
  const pz = localPt.z ?? 0;
  const dx = px - corePoint.x;
  const dy = py - corePoint.y;
  const dz = pz - corePoint.z;
  const d = Math.hypot(dx, dy, dz);
  if (d <= shellRadius || d < 1e-12) {
    return { x: px, y: py, z: pz };
  }
  const s = shellRadius / d;
  return {
    x: corePoint.x + dx * s,
    y: corePoint.y + dy * s,
    z: corePoint.z + dz * s,
  };
}

/**
 * Returns true when compound hull primitives should be used for `body`:
 * - when `opts.hullOnly === true`, OR
 * - when `body` is a shieldless hull (`nx01`, `battlestar`/`galactica`) with primitives defined.
 */
export function shouldUseCompoundPrimitives(body, opts = {}) {
  const key = getBodyHullKey(body);
  if (!isKnownHullKey(key)) return false;
  const prims = getHullHitPrimitives(key);
  if (!prims || prims.length === 0) return false;
  if (opts && opts.hullOnly === true) return true;
  const canonical = resolveHullKey(key);
  return SHIELDLESS_HULLS.has(canonical);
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
    const d = bodyToWorld({ x: half, y: 0, z: 0 }, poseOf(body));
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

function getLocalPrimitivesForQuery(bodyLike, opts = {}) {
  const body = resolveBody(bodyLike);
  if (shouldUseCompoundPrimitives(bodyLike, opts)) {
    return getHullHitPrimitives(getBodyHullKey(bodyLike));
  }
  if (isCapsuleHull(body)) {
    const { radius, tipHalfLength } = body.hull.shieldCapsule;
    const half = Math.max(0, tipHalfLength - radius);
    return [{ type: 'capsule', a: { x: -half, y: 0, z: 0 }, b: { x: half, y: 0, z: 0 }, radius }];
  }
  const factor = opts?.contact ? CONTACT_SPHERE_FACTOR : PROJECTILE_SPHERE_FACTOR;
  return [{ type: 'sphere', center: { x: 0, y: 0, z: 0 }, radius: (body.length || DEFAULT_LENGTH) * factor }];
}

/**
 * Returns the active world-space hit primitives for `bodyLike`.
 * Respects `opts.hullOnly` and `opts.contact`.
 */
export function getHullPrimitives(bodyLike, opts = {}) {
  const body = resolveBody(bodyLike);
  const localPrims = getLocalPrimitivesForQuery(bodyLike, opts);
  const pose = poseOf(body);
  return localPrims.map((prim) => {
    if (prim.type === 'capsule') {
      return {
        type: 'capsule',
        a: toWorldPoint(body, prim.a),
        b: toWorldPoint(body, prim.b),
        radius: prim.radius,
      };
    }
    if (prim.type === 'disc') {
      return {
        type: 'disc',
        center: toWorldPoint(body, prim.center),
        normal: normalizeVec(bodyToWorld(prim.normal, pose)),
        radius: prim.radius,
        halfThickness: prim.halfThickness,
      };
    }
    return {
      type: 'sphere',
      center: toWorldPoint(body, prim.center),
      radius: prim.radius,
    };
  });
}

function closestCoreOnPrimitiveLocal(prim, localPt) {
  if (prim.type === 'capsule') {
    return {
      corePoint: closestOnSegment(prim.a, prim.b, localPt),
      shellRadius: prim.radius,
    };
  }
  if (prim.type === 'disc') {
    const res = closestCoreOnDisc(prim, localPt);
    return { corePoint: res.corePoint, shellRadius: res.shellRadius };
  }
  return {
    corePoint: { x: prim.center.x, y: prim.center.y, z: prim.center.z ?? 0 },
    shellRadius: prim.radius,
  };
}

function queryClosestPrimitiveLocal(bodyLike, localPt, opts = {}) {
  const prims = getLocalPrimitivesForQuery(bodyLike, opts);
  let best = null;
  for (let i = 0; i < prims.length; i++) {
    const prim = prims[i];
    const { corePoint, shellRadius } = closestCoreOnPrimitiveLocal(prim, localPt);
    const dx = (localPt.x ?? 0) - corePoint.x;
    const dy = (localPt.y ?? 0) - corePoint.y;
    const dz = (localPt.z ?? 0) - corePoint.z;
    const coreDist = Math.hypot(dx, dy, dz);
    const signedDist = coreDist - shellRadius;
    if (!best || signedDist < best.signedDist) {
      best = { prim, corePoint, shellRadius, coreDist, signedDist, dx, dy, dz };
    }
  }
  return best;
}

/** Closest point on the ship's axis segment (the centre for sphere hulls). */
export function closestPointOnShipAxis(bodyLike, p) {
  const body = resolveBody(bodyLike);
  if (!isCapsuleHull(body)) return centreOf(body);
  const { a, b } = getShipAxisSegment(body);
  return closestOnSegment(a, b, p);
}

/**
 * Closest point on the ship hull volume (clamped to the solid volume: returns `p`
 * when inside, or the nearest surface point when outside).
 */
export function closestPointOnHull(bodyLike, p, opts = {}) {
  const body = resolveBody(bodyLike);
  const localPt = toLocalPoint(body, p);
  const best = queryClosestPrimitiveLocal(bodyLike, localPt, opts);
  if (!best) return centreOf(body);
  if (best.signedDist <= 0 || best.coreDist < 1e-12) {
    return { x: p.x, y: p.y, z: p.z ?? 0 };
  }
  const s = best.shellRadius / best.coreDist;
  return toWorldPoint(body, {
    x: best.corePoint.x + best.dx * s,
    y: best.corePoint.y + best.dy * s,
    z: best.corePoint.z + best.dz * s,
  });
}

/**
 * Surface distance (>= 0) from `p` to the ship hull volume (0 when inside).
 */
export function pointDistanceToHull(bodyLike, p, opts = {}) {
  const body = resolveBody(bodyLike);
  const localPt = toLocalPoint(body, p);
  const best = queryClosestPrimitiveLocal(bodyLike, localPt, opts);
  if (!best) return Math.hypot(p.x - centreOf(body).x, p.y - centreOf(body).y, (p.z ?? 0) - centreOf(body).z);
  return Math.max(0, best.signedDist);
}

function segmentToDiscCoreDistSq(prim, a, b) {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abz = (b.z ?? 0) - (a.z ?? 0);
  const evalAt = (t) => {
    const pt = { x: a.x + abx * t, y: a.y + aby * t, z: (a.z ?? 0) + abz * t };
    const { corePoint } = closestCoreOnDisc(prim, pt);
    const dx = pt.x - corePoint.x;
    const dy = pt.y - corePoint.y;
    const dz = pt.z - corePoint.z;
    return dx * dx + dy * dy + dz * dz;
  };

  // Sample 16 intervals, plus exact plane-crossing t if any, then golden-section refine best bracket
  const c = prim.center || { x: 0, y: 0, z: 0 };
  const n = normalizeVec(prim.normal, { x: 0, y: 0, z: 1 });
  const ha = (a.x - c.x) * n.x + (a.y - c.y) * n.y + ((a.z ?? 0) - c.z) * n.z;
  const hb = (b.x - c.x) * n.x + (b.y - c.y) * n.y + ((b.z ?? 0) - c.z) * n.z;
  const denom = ha - hb;
  let bestD2 = Infinity;
  let bestT = 0;
  const SAMPLES = 16;
  for (let i = 0; i <= SAMPLES; i++) {
    const t = i / SAMPLES;
    const d2 = evalAt(t);
    if (d2 < bestD2) { bestD2 = d2; bestT = t; }
  }
  if (Math.abs(denom) > 1e-12) {
    const tp = Math.max(0, Math.min(1, ha / denom));
    const d2 = evalAt(tp);
    if (d2 < bestD2) { bestD2 = d2; bestT = tp; }
  }

  let lo = Math.max(0, bestT - 1 / SAMPLES);
  let hi = Math.min(1, bestT + 1 / SAMPLES);
  const PHI = 0.6180339887498949;
  let x1 = hi - PHI * (hi - lo);
  let x2 = lo + PHI * (hi - lo);
  let f1 = evalAt(x1);
  let f2 = evalAt(x2);
  for (let iter = 0; iter < 24; iter++) {
    if (f1 < f2) {
      hi = x2; x2 = x1; f2 = f1;
      x1 = hi - PHI * (hi - lo);
      f1 = evalAt(x1);
    } else {
      lo = x1; x1 = x2; f1 = f2;
      x2 = lo + PHI * (hi - lo);
      f2 = evalAt(x2);
    }
  }
  return Math.min(bestD2, f1, f2);
}

/**
 * Returns true if the 3D line segment `segA -> segB` intersects the hull volume inflated by `extraR`.
 */
export function segmentIntersectsHull(bodyLike, segA, segB, extraR = 0, opts = {}) {
  const body = resolveBody(bodyLike);
  const a = toLocalPoint(body, segA);
  const b = toLocalPoint(body, segB);
  const prims = getLocalPrimitivesForQuery(bodyLike, opts);

  for (let i = 0; i < prims.length; i++) {
    const prim = prims[i];
    if (prim.type === 'sphere') {
      const q = closestOnSegment(a, b, prim.center);
      const r = prim.radius + extraR;
      const dx = q.x - prim.center.x, dy = q.y - prim.center.y, dz = q.z - (prim.center.z ?? 0);
      if (dx * dx + dy * dy + dz * dz <= r * r) return true;
    } else if (prim.type === 'capsule') {
      const { c1, c2 } = closestPointsBetweenSegments(a, b, prim.a, prim.b);
      const r = prim.radius + extraR;
      const dx = c1.x - c2.x, dy = c1.y - c2.y, dz = c1.z - c2.z;
      if (dx * dx + dy * dy + dz * dz <= r * r) return true;
    } else if (prim.type === 'disc') {
      const r = (prim.halfThickness ?? 0) + extraR;
      if (segmentToDiscCoreDistSq(prim, a, b) <= r * r) return true;
    }
  }
  return false;
}

/**
 * Returns true if the ray `origin + t * dir` (0 <= t <= maxDist) intersects the hull volume inflated by `extraR`.
 */
export function rayIntersectsHull(bodyLike, origin, dir, maxDist, extraR = 0, opts = {}) {
  const dx = dir?.x ?? 0;
  const dy = dir?.y ?? 0;
  const dz = dir?.z ?? 0;
  const mag = Math.hypot(dx, dy, dz);
  if (mag < 1e-12) {
    return pointDistanceToHull(bodyLike, origin, opts) <= extraR;
  }
  const len = Number.isFinite(maxDist) ? Math.max(0, maxDist) : 1e6;
  const segB = {
    x: origin.x + (dx / mag) * len,
    y: origin.y + (dy / mag) * len,
    z: (origin.z ?? 0) + (dz / mag) * len,
  };
  return segmentIntersectsHull(bodyLike, origin, segB, extraR, opts);
}

/**
 * Projectile test. Compound hulls delegate to compound primitives;
 * legacy sphere hulls: dist(centre, p) <= 0.45 L + extraR; capsule: dist(p, axis) <= radius + extraR.
 */
export function shipPointHit(bodyLike, p, extraR = 0, opts = {}) {
  if (shouldUseCompoundPrimitives(bodyLike, opts)) {
    return pointDistanceToHull(bodyLike, p, opts) <= extraR;
  }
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

/** Vector from the closest core point (axis / sphere centre / closest primitive core) to p. Unnormalized. */
export function shipHitNormal(bodyLike, p, opts = {}) {
  if (shouldUseCompoundPrimitives(bodyLike, opts)) {
    const body = resolveBody(bodyLike);
    const localPt = toLocalPoint(body, p);
    const best = queryClosestPrimitiveLocal(bodyLike, localPt, opts);
    if (best) {
      const worldCore = toWorldPoint(body, best.corePoint);
      return { x: p.x - worldCore.x, y: p.y - worldCore.y, z: (p.z ?? 0) - worldCore.z };
    }
  }
  const body = resolveBody(bodyLike);
  const q = closestPointOnShipAxis(body, p);
  return { x: p.x - q.x, y: p.y - q.y, z: (p.z ?? 0) - q.z };
}

/** Distance from p to the ship hull volume's reference axis (centre for spheres). */
export function distanceToShipAxis(bodyLike, p) {
  const body = resolveBody(bodyLike);
  const q = closestPointOnShipAxis(body, p);
  return Math.hypot(p.x - q.x, p.y - q.y, (p.z ?? 0) - q.z);
}

/**
 * Ship vs sphere contact in the shape of `checkCircleCollision`
 * ({ hit, depth, normal (ship -> sphere), contactPoint }).
 */
export function shipContactWith(bodyLike, pos, r, sphereRadius, opts = {}) {
  const body = resolveBody(bodyLike);
  if (shouldUseCompoundPrimitives(bodyLike, opts)) {
    const localPt = toLocalPoint(body, pos);
    const best = queryClosestPrimitiveLocal(bodyLike, localPt, opts);
    if (best) {
      const worldCore = toWorldPoint(body, best.corePoint);
      return checkCircleCollision(worldCore, best.shellRadius, pos, r);
    }
  }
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

function closestDiscCoreToSegmentWorld(disc, segA, segB) {
  const abx = segB.x - segA.x;
  const aby = segB.y - segA.y;
  const abz = (segB.z ?? 0) - (segA.z ?? 0);
  const evalAt = (t) => {
    const pt = { x: segA.x + abx * t, y: segA.y + aby * t, z: (segA.z ?? 0) + abz * t };
    const { corePoint } = closestCoreOnDisc(disc, pt);
    const dx = pt.x - corePoint.x, dy = pt.y - corePoint.y, dz = pt.z - corePoint.z;
    return { d2: dx * dx + dy * dy + dz * dz, cDisc: corePoint, cSeg: pt };
  };
  let best = evalAt(0);
  const SAMPLES = 16;
  for (let i = 1; i <= SAMPLES; i++) {
    const r = evalAt(i / SAMPLES);
    if (r.d2 < best.d2) best = r;
  }
  // Golden-section refine around best t
  const n = normalizeVec(disc.normal, { x: 0, y: 0, z: 1 });
  const c = disc.center;
  const ha = (segA.x - c.x) * n.x + (segA.y - c.y) * n.y + ((segA.z ?? 0) - c.z) * n.z;
  const hb = (segB.x - c.x) * n.x + (segB.y - c.y) * n.y + ((segB.z ?? 0) - c.z) * n.z;
  if (Math.abs(ha - hb) > 1e-12) {
    const tp = Math.max(0, Math.min(1, ha / (ha - hb)));
    const rp = evalAt(tp);
    if (rp.d2 < best.d2) best = rp;
  }
  // Find t of best
  let lo = 0, hi = 1;
  let bestT = 0;
  for (let i = 0; i <= SAMPLES; i++) {
    const r = evalAt(i / SAMPLES);
    if (r.d2 <= best.d2 + 1e-12) bestT = i / SAMPLES;
  }
  lo = Math.max(0, bestT - 1 / SAMPLES);
  hi = Math.min(1, bestT + 1 / SAMPLES);
  const PHI = 0.6180339887498949;
  let x1 = hi - PHI * (hi - lo), x2 = lo + PHI * (hi - lo);
  let r1 = evalAt(x1), r2 = evalAt(x2);
  for (let k = 0; k < 20; k++) {
    if (r1.d2 < r2.d2) {
      hi = x2; x2 = x1; r2 = r1;
      x1 = hi - PHI * (hi - lo); r1 = evalAt(x1);
    } else {
      lo = x1; x1 = x2; r1 = r2;
      x2 = lo + PHI * (hi - lo); r2 = evalAt(x2);
    }
  }
  if (r1.d2 < best.d2) best = r1;
  if (r2.d2 < best.d2) best = r2;
  return best;
}

function closestCoresBetweenWorldPrimitives(pA, pB) {
  const segOf = (p) => p.type === 'capsule'
    ? { a: p.a, b: p.b, r: p.radius }
    : { a: p.center, b: p.center, r: p.radius };

  if (pA.type !== 'disc' && pB.type !== 'disc') {
    const sA = segOf(pA);
    const sB = segOf(pB);
    const { c1, c2 } = closestPointsBetweenSegments(sA.a, sA.b, sB.a, sB.b);
    return { c1, r1: sA.r, c2, r2: sB.r };
  }
  if (pA.type === 'disc' && pB.type !== 'disc') {
    const sB = segOf(pB);
    const res = closestDiscCoreToSegmentWorld(pA, sB.a, sB.b);
    return { c1: res.cDisc, r1: pA.halfThickness ?? 0, c2: res.cSeg, r2: sB.r };
  }
  if (pA.type !== 'disc' && pB.type === 'disc') {
    const sA = segOf(pA);
    const res = closestDiscCoreToSegmentWorld(pB, sA.a, sA.b);
    return { c1: res.cSeg, r1: sA.r, c2: res.cDisc, r2: pB.halfThickness ?? 0 };
  }
  // Both discs: alternating projection between two convex sets
  let c1 = { ...pA.center };
  let c2 = closestCoreOnDisc(pB, c1).corePoint;
  for (let iter = 0; iter < 16; iter++) {
    c1 = closestCoreOnDisc(pA, c2).corePoint;
    c2 = closestCoreOnDisc(pB, c1).corePoint;
  }
  return { c1, r1: pA.halfThickness ?? 0, c2, r2: pB.halfThickness ?? 0 };
}

/**
 * Ship vs ship contact (normal points from A to B).
 */
export function shipShipContact(bodyA, bodyB, opts = {}) {
  const A = resolveBody(bodyA);
  const B = resolveBody(bodyB);
  const useCompound = shouldUseCompoundPrimitives(bodyA, opts) || shouldUseCompoundPrimitives(bodyB, opts);

  if (!useCompound) {
    const sa = getShipAxisSegment(A, { contact: true });
    const sb = getShipAxisSegment(B, { contact: true });
    const { c1, c2 } = closestPointsBetweenSegments(sa.a, sa.b, sb.a, sb.b);
    const col = checkCircleCollision(c1, sa.radius, c2, sb.radius);
    if (col.hit && Math.hypot(c2.x - c1.x, c2.y - c1.y, c2.z - c1.z) <= 1e-6) {
      const ca = centreOf(A), cb = centreOf(B);
      let nx = cb.x - ca.x, ny = cb.y - ca.y, nz = cb.z - ca.z;
      const m = Math.hypot(nx, ny, nz);
      if (m > 1e-6) { nx /= m; ny /= m; nz /= m; } else { nx = 1; ny = 0; nz = 0; }
      col.normal = { x: nx, y: ny, z: nz };
    }
    return col;
  }

  const primsA = getHullPrimitives(bodyA, { ...opts, contact: true });
  const primsB = getHullPrimitives(bodyB, { ...opts, contact: true });
  let bestCol = { hit: false, depth: 0, normal: { x: 0, y: 0, z: 0 }, contactPoint: null };
  let bestDepth = -Infinity;

  for (let i = 0; i < primsA.length; i++) {
    for (let j = 0; j < primsB.length; j++) {
      const { c1, r1, c2, r2 } = closestCoresBetweenWorldPrimitives(primsA[i], primsB[j]);
      const col = checkCircleCollision(c1, r1, c2, r2);
      if (col.hit && col.depth > bestDepth) {
        bestDepth = col.depth;
        bestCol = col;
        if (Math.hypot(c2.x - c1.x, c2.y - c1.y, c2.z - c1.z) <= 1e-6) {
          const ca = centreOf(A), cb = centreOf(B);
          let nx = cb.x - ca.x, ny = cb.y - ca.y, nz = cb.z - ca.z;
          const m = Math.hypot(nx, ny, nz);
          if (m > 1e-6) { nx /= m; ny /= m; nz /= m; } else { nx = 1; ny = 0; nz = 0; }
          bestCol.normal = { x: nx, y: ny, z: nz };
        }
      }
    }
  }
  return bestCol;
}
