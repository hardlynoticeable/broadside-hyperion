/**
 * Shared, pure (no imports, no DOM, no three) Yamato-class dreadnought spec.
 * Used by the Node server (src/) and the browser client (/js/dreadnought-spec.js).
 *
 * Frame: physics body frame, +X bow, +Y STARBOARD, +Z dorsal. Angles in radians.
 * Renderer (three.js) frame is (x, -y, z); this module never touches three.
 */

export const DEG = Math.PI / 180;

/**
 * Movable laser turrets. Pivots are in the physics body frame (metres).
 * restYaw is the heading of the turret at rest (fore 0, aft PI).
 * Yaw is limited to +/- 100 deg (200 deg total) around restYaw; elevation is 0..90 deg.
 */
export const DREADNOUGHT_TURRETS = Object.freeze([
  Object.freeze({ id: 'laser_f1', systemKey: 'weapons_laser_f1', kind: 'main', x: 17.618, y: 0, z: 5.893, restYaw: 0, yawHalfArc: 100 * DEG, elevMin: 0, elevMax: 90 * DEG }),
  Object.freeze({ id: 'laser_f2', systemKey: 'weapons_laser_f2', kind: 'main', x: 8.188, y: 0, z: 6.941, restYaw: 0, yawHalfArc: 100 * DEG, elevMin: 0, elevMax: 90 * DEG }),
  Object.freeze({ id: 'laser_f3', systemKey: 'weapons_laser_f3', kind: 'secondary', x: -0.256, y: 0, z: 10.084, restYaw: 0, yawHalfArc: 100 * DEG, elevMin: 0, elevMax: 90 * DEG }),
  Object.freeze({ id: 'laser_a1', systemKey: 'weapons_laser_a1', kind: 'secondary', x: -33.684, y: 0, z: 10.084, restYaw: Math.PI, yawHalfArc: 100 * DEG, elevMin: 0, elevMax: 90 * DEG }),
  Object.freeze({ id: 'laser_a2', systemKey: 'weapons_laser_a2', kind: 'main', x: -42.123, y: 0, z: 6.941, restYaw: Math.PI, yawHalfArc: 100 * DEG, elevMin: 0, elevMax: 90 * DEG }),
]);

export const DREADNOUGHT_LASER_SYSTEM_KEYS = Object.freeze([
  'weapons_laser_f1',
  'weapons_laser_f2',
  'weapons_laser_f3',
  'weapons_laser_a1',
  'weapons_laser_a2',
]);

export const DREADNOUGHT_FLAK_SYSTEM_KEYS = Object.freeze([
  'weapons_flak_port',
  'weapons_flak_starboard',
]);

/**
 * Barrel trunnion offset from the turret pivot, in the turret's own frame
 * (+X = current firing yaw projected horizontally, +Z up).
 */
export const DREADNOUGHT_TURRET_TRUNNION = Object.freeze({
  main: Object.freeze([0.693, 0, 0.354]),
  secondary: Object.freeze([0.901, 0, 0.585]),
});

/**
 * Barrel length (m) and lateral barrel offsets (m, turret frame, +Y port in the model's three frame)
 * per turret kind, from YAMATO_MODEL.templates[kind].barrels. A laser bolt spawns at the CENTRE
 * barrel muzzle: trunnion + barrel direction * length.
 */
export const DREADNOUGHT_TURRET_BARRELS = Object.freeze({
  main: Object.freeze({ length: 8.844, offsets: Object.freeze([-1.257, 0, 1.257]) }),
  secondary: Object.freeze({ length: 5.057, offsets: Object.freeze([-0.838, 0, 0.838]) }),
});

/** Fixed Wave Motion Gun (bow railgun). Not movable: the ship must face the target. */
export const DREADNOUGHT_MAIN_GUN = Object.freeze({
  id: 'main_gun',
  x: 70,
  y: 0,
  z: 4.988,
  coneHalfAngle: 2 * DEG,
  chargeTime: 4.0,
  cooldown: 5.0,
  baseDamage: 1750,
  slugRadius: 9,
  rangeMultiplier: 1.5,
  lifetime: 7.5,
  maxRange: 6750,
});

/**
 * Capsule hit volume along body X through the centre of mass.
 * Segment half-length = tipHalfLength - radius (52 m).
 */
export const DREADNOUGHT_SHIELD_CAPSULE = Object.freeze({
  radius: 22,
  tipHalfLength: 74,
});

export const TURRET_YAW_SLEW = 40 * DEG;
export const TURRET_ELEV_SLEW = 30 * DEG;
export const TURRET_ON_TARGET_TOL = 2 * DEG;
export const TURRET_ELEV_EPS = 1 * DEG;
export const TURRET_LASER_DAMAGE = 21.6;
export const TURRET_LASER_HEAT = 12.0;
export const TURRET_LASER_COOLDOWN = 0.5;
export const TURRET_LASER_OVERHEAT_COOLDOWN = 1.3;
export const TURRET_LASER_LIFETIME = 1.5;
export const DREADNOUGHT_LASER_MAX_RANGE = 1800;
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

/** Desired turret yaw/elevation (body frame) for a body-frame direction (need not be unit). */
export function turretDesired(mount, bodyDir) {
  const x = bodyDir?.x ?? 0;
  const y = bodyDir?.y ?? 0;
  const z = bodyDir?.z ?? 0;
  return {
    yaw: Math.atan2(y, x),
    elev: Math.atan2(z, Math.hypot(x, y)),
  };
}

/**
 * Clamps a desired yaw/elevation into the turret's arc.
 * Elevation >= 89 deg is in arc for any yaw, but the returned yaw is still clamped to the arc so
 * a turret never sweeps through its rear dead zone to follow a near-vertical target.
 */
export function clampToArc(mount, yaw, elev) {
  const rel = wrapAngle(yaw - mount.restYaw);
  if (elev >= 89 * DEG) {
    const clampedRel = Math.min(mount.yawHalfArc, Math.max(-mount.yawHalfArc, rel));
    return { yaw: wrapAngle(mount.restYaw + clampedRel), elev: Math.min(elev, mount.elevMax), inArc: true };
  }
  const inArc = Math.abs(rel) <= mount.yawHalfArc
    && elev >= mount.elevMin - TURRET_ELEV_EPS
    && elev <= mount.elevMax;
  const clampedRel = Math.min(mount.yawHalfArc, Math.max(-mount.yawHalfArc, rel));
  return {
    yaw: wrapAngle(mount.restYaw + clampedRel),
    elev: Math.min(mount.elevMax, Math.max(mount.elevMin, elev)),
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

/** Body-frame unit direction for a turret yaw/elevation. */
export function turretBodyDir(yaw, elev) {
  const cosE = Math.cos(elev);
  return {
    x: cosE * Math.cos(yaw),
    y: cosE * Math.sin(yaw),
    z: Math.sin(elev),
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
