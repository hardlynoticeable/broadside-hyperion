/**
 * Generic turret/mount frame math shared by every hull.
 * Pure (no imports, no DOM, no three). Frame: physics body frame, +X bow,
 * +Y STARBOARD, +Z dorsal. Angles in radians.
 */

export const DEG = Math.PI / 180;

/** Generic turret defaults (used when a hull defines no override). */
export const DEFAULT_TURRET_YAW_SLEW = 40 * DEG;
export const DEFAULT_TURRET_ELEV_SLEW = 30 * DEG;
export const DEFAULT_TURRET_LASER_DAMAGE = 21.6;
export const DEFAULT_TURRET_LASER_HEAT = 12.0;
export const DEFAULT_TURRET_LASER_COOLDOWN = 0.5;
export const DEFAULT_TURRET_LASER_OVERHEAT_COOLDOWN = 1.3;
export const DEFAULT_TURRET_LASER_LIFETIME = 1.5;
export const DEFAULT_TURRET_LASER_MAX_RANGE = 1800;

export const TURRET_ON_TARGET_TOL = 2 * DEG;
export const TURRET_ELEV_EPS = 1 * DEG;
export const FLAK_CENTERLINE_OVERLAP_M = 15;

/**
 * Rotates a body-frame vector into world coordinates.
 * Identical math to RigidBody.prototype.localToWorldVector.
 * pose = { angle (yaw), pitch, rollAngle }, missing fields = 0.
 */
export function bodyToWorld(vec, pose = {}) {
  const { x: fx = 0, y: fy = 0, z: fz = 0 } = vec || {};
  const angle = pose.angle ?? 0;
  const pitch = pose.pitch ?? 0;
  const roll = pose.rollAngle ?? 0;
  const cosR = Math.cos(roll), sinR = Math.sin(roll);
  const cosP = Math.cos(pitch), sinP = Math.sin(pitch);
  const cosA = Math.cos(angle), sinA = Math.sin(angle);
  const y1 = cosR * fy + sinR * fz;
  const z1 = -sinR * fy + cosR * fz;
  const x2 = cosP * fx - sinP * z1;
  const z2 = sinP * fx + cosP * z1;
  return {
    x: cosA * x2 - sinA * y1,
    y: sinA * x2 + cosA * y1,
    z: z2,
  };
}

/** Exact inverse of bodyToWorld (transpose of the same rotation). */
export function worldToBody(vec, pose = {}) {
  const { x: wx = 0, y: wy = 0, z: wz = 0 } = vec || {};
  const angle = pose.angle ?? 0;
  const pitch = pose.pitch ?? 0;
  const roll = pose.rollAngle ?? 0;
  const cosR = Math.cos(roll), sinR = Math.sin(roll);
  const cosP = Math.cos(pitch), sinP = Math.sin(pitch);
  const cosA = Math.cos(angle), sinA = Math.sin(angle);
  const x2 = cosA * wx + sinA * wy;
  const y1 = -sinA * wx + cosA * wy;
  const z2 = wz;
  const fx = cosP * x2 + sinP * z2;
  const z1 = -sinP * x2 + cosP * z2;
  const fy = cosR * y1 - sinR * z1;
  const fz = sinR * y1 + cosR * z1;
  return { x: fx, y: fy, z: fz };
}

/** Wraps an angle to (-PI, PI]. */
export function wrapAngle(a) {
  let r = a % (2 * Math.PI);
  if (r <= -Math.PI) r += 2 * Math.PI;
  if (r > Math.PI) r -= 2 * Math.PI;
  return r;
}

const DEFAULT_MOUNT_FRAME = Object.freeze({
  u: Object.freeze({ x: 1, y: 0, z: 0 }),
  v: Object.freeze({ x: 0, y: 1, z: 0 }),
  n: Object.freeze({ x: 0, y: 0, z: 1 }),
});

/**
 * Returns the orthonormal surface-normal tangent basis { u, v, n } for a turret mount.
 * u = restDir projected perpendicular to surface normal n; v = n x u (right-handed).
 */
export function getMountFrame(mount) {
  const nArr = mount?.normal;
  if (!nArr) return DEFAULT_MOUNT_FRAME;
  const rArr = mount?.restDir || [1, 0, 0];
  if (
    nArr[0] === 0 && nArr[1] === 0 && nArr[2] === 1 &&
    rArr[0] === 1 && rArr[1] === 0 && rArr[2] === 0
  ) {
    return DEFAULT_MOUNT_FRAME;
  }
  const n = normalizeVec({ x: nArr[0] ?? 0, y: nArr[1] ?? 0, z: nArr[2] ?? 1 });
  if (n.x === 0 && n.y === 0 && n.z === 0) return DEFAULT_MOUNT_FRAME;
  const r = { x: rArr[0] ?? 1, y: rArr[1] ?? 0, z: rArr[2] ?? 0 };
  const rDotN = r.x * n.x + r.y * n.y + r.z * n.z;
  let u = { x: r.x - rDotN * n.x, y: r.y - rDotN * n.y, z: r.z - rDotN * n.z };
  if (Math.hypot(u.x, u.y, u.z) < 1e-8) {
    const ref = Math.abs(n.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
    const refDotN = ref.x * n.x + ref.y * n.y + ref.z * n.z;
    u = { x: ref.x - refDotN * n.x, y: ref.y - refDotN * n.y, z: ref.z - refDotN * n.z };
  }
  u = normalizeVec(u);
  const v = normalizeVec({
    x: n.y * u.z - n.z * u.y,
    y: n.z * u.x - n.x * u.z,
    z: n.x * u.y - n.y * u.x,
  });
  return { u, v, n };
}

/** Desired turret yaw/elevation (mount tangent frame) for a body-frame direction (need not be unit). */
export function turretDesired(mount, bodyDir) {
  const x = bodyDir?.x ?? 0;
  const y = bodyDir?.y ?? 0;
  const z = bodyDir?.z ?? 0;
  if (!mount?.normal) {
    return {
      yaw: Math.atan2(y, x),
      elev: Math.atan2(z, Math.hypot(x, y)),
    };
  }
  const { u, v, n } = getMountFrame(mount);
  const du = x * u.x + y * u.y + z * u.z;
  const dv = x * v.x + y * v.y + z * v.z;
  const dn = x * n.x + y * n.y + z * n.z;
  return {
    yaw: Math.atan2(dv, du),
    elev: Math.atan2(dn, Math.hypot(du, dv)),
  };
}

/**
 * Resolves effective elevation bounds `{ elevMin, elevMax, blockedElev }` at a mount-relative
 * azimuth `relYaw` (radians, in (-PI, PI]). Combines base `mount.elevMin` / `mount.elevMax`
 * with any matching `mount.elevZones`.
 */
export function getEffectiveElevBounds(mount, relYaw = 0) {
  let elevMin = mount?.elevMin ?? 0;
  let elevMax = mount?.elevMax ?? (90 * DEG);
  let blockedElev = null;
  let hasZoneElevMax = false;
  const zones = mount?.elevZones;

  if (Array.isArray(zones)) {
    for (const zone of zones) {
      if (!zone) continue;
      const y = zone.symmetric ? Math.abs(relYaw) : relYaw;
      const lo = zone.relYawMin ?? -Infinity;
      const hi = zone.relYawMax ?? Infinity;
      if (y >= lo - 1e-9 && y <= hi + 1e-9) {
        if (Number.isFinite(zone.elevMin)) {
          elevMin = Math.max(elevMin, zone.elevMin);
        }
        if (Number.isFinite(zone.elevMax)) {
          elevMax = Math.min(elevMax, zone.elevMax);
          hasZoneElevMax = true;
        }
        if (Array.isArray(zone.blockedElev) && zone.blockedElev.length >= 2) {
          if (!blockedElev) {
            blockedElev = [zone.blockedElev[0], zone.blockedElev[1]];
          } else {
            blockedElev = [
              Math.min(blockedElev[0], zone.blockedElev[0]),
              Math.max(blockedElev[1], zone.blockedElev[1]),
            ];
          }
        }
      }
    }
  }
  if (elevMin > elevMax) elevMin = elevMax;
  return { elevMin, elevMax, blockedElev, hasZoneElevMax };
}

/**
 * Clamps a desired yaw/elevation into the turret's arc (including directional `elevZones`).
 * Elevation near zenith (`>= Math.min(89 deg, elevMax - 1 deg)`) is in arc for any yaw once
 * elevation clamping and `elevZones` checks pass, while the returned yaw is still clamped to
 * the arc so a turret never sweeps through its rear dead zone to follow a near-vertical target.
 */
export function clampToArc(mount, yawOrDesired, elevArg) {
  let yaw = yawOrDesired;
  let elev = elevArg;
  if (typeof yawOrDesired === 'object' && yawOrDesired !== null) {
    yaw = yawOrDesired.yaw ?? 0;
    elev = yawOrDesired.elev ?? 0;
  }

  const restYaw = mount.restYaw ?? 0;
  const yawHalfArc = mount.yawHalfArc ?? Math.PI;
  const rel = wrapAngle(yaw - restYaw);
  const clampedRel = Math.min(yawHalfArc, Math.max(-yawHalfArc, rel));
  let clampedYaw = wrapAngle(restYaw + clampedRel);

  const bounds = getEffectiveElevBounds(mount, clampedRel);
  const { elevMin, elevMax, blockedElev, hasZoneElevMax } = bounds;
  let clampedElev = Math.min(elevMax, Math.max(elevMin, elev));

  let inBlocked = false;
  if (blockedElev) {
    const [bLo, bHi] = blockedElev;
    if (elev > bLo + TURRET_ELEV_EPS && elev < bHi - TURRET_ELEV_EPS) {
      inBlocked = true;
      const snapLo = Math.min(elevMax, Math.max(elevMin, bLo));
      const snapHi = Math.min(elevMax, Math.max(elevMin, bHi));
      clampedElev = Math.abs(elev - bLo) <= Math.abs(bHi - elev) ? snapLo : snapHi;
    }
  }

  const maxTol = hasZoneElevMax
    ? TURRET_ELEV_EPS
    : (elevMax >= 88 * DEG - 1e-6 ? (90 * DEG - elevMax + 1e-9) : 1e-9);
  const inElevBounds = !inBlocked
    && elev >= elevMin - TURRET_ELEV_EPS
    && elev <= elevMax + maxTol;

  const zenithThreshold = Math.min(89 * DEG, elevMax - 1 * DEG);
  const atZenith = clampedElev >= zenithThreshold;
  const inYawArc = atZenith || Math.abs(rel) <= yawHalfArc;
  let inArc = inYawArc && inElevBounds;

  if (mount.aimConeDir && Number.isFinite(mount.aimConeHalfAngle)) {
    const dir = turretBodyDir(clampedYaw, clampedElev, mount);
    const axis = {
      x: mount.aimConeDir[0] ?? 0,
      y: mount.aimConeDir[1] ?? 0,
      z: mount.aimConeDir[2] ?? 0,
    };
    if (angleBetween(dir, axis) > mount.aimConeHalfAngle + 1e-6) {
      inArc = false;
      const clampedDir = clampDirToCone(dir, axis, mount.aimConeHalfAngle);
      const projected = turretDesired(mount, clampedDir);
      const projRel = wrapAngle(projected.yaw - restYaw);
      const projClampedRel = Math.min(yawHalfArc, Math.max(-yawHalfArc, projRel));
      clampedYaw = wrapAngle(restYaw + projClampedRel);
      const projBounds = getEffectiveElevBounds(mount, projClampedRel);
      clampedElev = Math.min(projBounds.elevMax, Math.max(projBounds.elevMin, projected.elev));
    }
  }

  return {
    yaw: clampedYaw,
    elev: clampedElev,
    inArc,
  };
}

/**
 * Moves a turret state toward a target by at most yawRate*dt / elevRate*dt.
 * Yaw takes the shortest wrapped direction; elevation does not wrap.
 * Returns a new { yaw, elev }.
 */
export function slewToward(state, target, yawRate, elevRate, dt) {
  const maxYaw = yawRate * dt;
  const maxElev = elevRate * dt;
  const dYaw = wrapAngle(target.yaw - state.yaw);
  const dElev = target.elev - state.elev;
  const stepYaw = Math.min(maxYaw, Math.max(-maxYaw, dYaw));
  const stepElev = Math.min(maxElev, Math.max(-maxElev, dElev));
  return {
    yaw: wrapAngle(state.yaw + stepYaw),
    elev: state.elev + stepElev,
  };
}

/** Body-frame unit direction for a turret yaw/elevation (optional mount tangent frame). */
export function turretBodyDir(yaw, elev, mount = null) {
  const cosE = Math.cos(elev);
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const sinE = Math.sin(elev);
  if (!mount?.normal) {
    return {
      x: cosE * cosY,
      y: cosE * sinY,
      z: sinE,
    };
  }
  const { u, v, n } = getMountFrame(mount);
  const a = cosE * cosY;
  const b = cosE * sinY;
  return {
    x: a * u.x + b * v.x + sinE * n.x,
    y: a * u.y + b * v.y + sinE * n.y,
    z: a * u.z + b * v.z + sinE * n.z,
  };
}

/** Angle in radians between two vectors (0..PI). Zero-length input gives 0. */
export function angleBetween(a, b) {
  const la = Math.hypot(a.x, a.y, a.z);
  const lb = Math.hypot(b.x, b.y, b.z);
  if (la === 0 || lb === 0) return 0;
  const dot = a.x * b.x + a.y * b.y + a.z * b.z;
  const c = Math.min(1, Math.max(-1, dot / (la * lb)));
  return Math.acos(c);
}

function normalizeVec(v) {
  const l = Math.hypot(v.x, v.y, v.z);
  if (l === 0) return { x: 0, y: 0, z: 0 };
  return { x: v.x / l, y: v.y / l, z: v.z / l };
}

/**
 * Returns a unit vector: dir if it lies within halfAngle of axis, otherwise
 * axis rotated toward dir by exactly halfAngle (in the plane of axis and dir).
 */
export function clampDirToCone(dir, axis, halfAngle) {
  const a = normalizeVec(axis);
  const d = normalizeVec(dir);
  if (halfAngle <= 0 || d.x === 0 && d.y === 0 && d.z === 0) return a;
  if (angleBetween(d, a) <= halfAngle) return d;
  const dot = d.x * a.x + d.y * a.y + d.z * a.z;
  let p = { x: d.x - dot * a.x, y: d.y - dot * a.y, z: d.z - dot * a.z };
  if (Math.hypot(p.x, p.y, p.z) < 1e-12) {
    // Antiparallel: pick any perpendicular to the axis.
    const ref = Math.abs(a.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
    p = {
      x: a.y * ref.z - a.z * ref.y,
      y: a.z * ref.x - a.x * ref.z,
      z: a.x * ref.y - a.y * ref.x,
    };
  }
  const perp = normalizeVec(p);
  const c = Math.cos(halfAngle), s = Math.sin(halfAngle);
  return normalizeVec({
    x: a.x * c + perp.x * s,
    y: a.y * c + perp.y * s,
    z: a.z * c + perp.z * s,
  });
}
