/**
 * Shared, pure (no imports, no DOM, no three) Nebulon-B Frigate spec.
 * Used by the Node server (src/) and the browser client (/js/frigate-spec.js).
 *
 * Frame: physics body frame, +X bow, +Y STARBOARD, +Z dorsal. Angles in radians.
 * Renderer (three.js) frame is (x, -y, z); this module never touches three.
 */

export const DEG = Math.PI / 180;

export const FRIGATE_SCALE = 300 / 60;

export const FRIGATE_DIMS = Object.freeze({ L: 300, W: 80, H: 120 });

export const FRIGATE_SHIELD_CAPSULE = Object.freeze({ radius: 62, tipHalfLength: 162 });

export const FRIGATE_TURRET_YAW_SLEW = 65 * DEG;
export const FRIGATE_TURRET_ELEV_SLEW = 50 * DEG;
export const FRIGATE_TURRET_ON_TARGET_TOL = 2 * DEG;
export const FRIGATE_TURRET_ELEV_EPS = 1 * DEG;

export const FRIGATE_TURRET_LASER_DAMAGE = 14;
export const FRIGATE_TURRET_LASER_HEAT = 8.5;
export const FRIGATE_TURRET_LASER_COOLDOWN = 0.35;
export const FRIGATE_TURRET_LASER_OVERHEAT_COOLDOWN = 0.9;
export const FRIGATE_LASER_MAX_RANGE = 1600;
export const FRIGATE_TURRET_LASER_LIFETIME = 1600 / 1200;

export const FRIGATE_TURRET_TRUNNION = Object.freeze({
  nebulon: Object.freeze([0.22 * FRIGATE_SCALE, 0, 0.38 * FRIGATE_SCALE]),
});

export const FRIGATE_TURRET_BARRELS = Object.freeze({
  nebulon: Object.freeze({
    length: 1.55 * FRIGATE_SCALE,
    offsets: Object.freeze([-0.24 * FRIGATE_SCALE, 0.24 * FRIGATE_SCALE]),
  }),
});

export const FRIGATE_LASER_SYSTEM_KEYS = Object.freeze(['weapons_laser']);

/**
 * 4 rapid-fire twin-barrel laser turrets in physics body frame (+X bow, +Y starboard, +Z dorsal).
 * Turret `(yaw, elev)` are expressed in the surface-normal tangent frame `(u, v, n)`:
 *   n = normalize(normal), u = normalize(restDir projected perp to n), v = n x u.
 */
export const FRIGATE_TURRETS = Object.freeze([
  Object.freeze({
    id: 'laser_fwd_dorsal',
    systemKey: 'weapons_laser',
    kind: 'nebulon',
    x: 24.87 * FRIGATE_SCALE,
    y: 0,
    z: 8.22 * FRIGATE_SCALE,
    normal: Object.freeze([0, 0, 1]),
    restDir: Object.freeze([1, 0, 0]),
    restYaw: 0,
    restElev: 0,
    yawHalfArc: 90 * DEG,
    elevMin: -5 * DEG,
    elevMax: 85 * DEG,
  }),
  Object.freeze({
    id: 'laser_fwd_ventral',
    systemKey: 'weapons_laser',
    kind: 'nebulon',
    x: 26.56 * FRIGATE_SCALE,
    y: 0,
    z: -51.43,
    normal: Object.freeze([0, 0, -1]),
    restDir: Object.freeze([1, 0, 0]),
    restYaw: 0,
    restElev: 0,
    yawHalfArc: 90 * DEG,
    elevMin: 0 * DEG,
    elevMax: 85 * DEG,
  }),
  Object.freeze({
    id: 'laser_broadside_port',
    systemKey: 'weapons_laser',
    kind: 'nebulon',
    x: 17.5 * FRIGATE_SCALE,
    y: -3.62 * FRIGATE_SCALE,
    z: 5.2 * FRIGATE_SCALE,
    normal: Object.freeze([0, -1, 0]),
    restDir: Object.freeze([1, 0, 0]),
    aimConeDir: Object.freeze([0.258819, -0.965926, 0]),
    aimConeHalfAngle: 78 * DEG,
    restYaw: 0,
    restElev: 55 * DEG,
    yawHalfArc: 180 * DEG,
    elevMin: 2 * DEG,
    elevMax: 88 * DEG,
  }),
  Object.freeze({
    id: 'laser_broadside_stbd',
    systemKey: 'weapons_laser',
    kind: 'nebulon',
    x: 17.5 * FRIGATE_SCALE,
    y: 3.62 * FRIGATE_SCALE,
    z: 5.2 * FRIGATE_SCALE,
    normal: Object.freeze([0, 1, 0]),
    restDir: Object.freeze([1, 0, 0]),
    aimConeDir: Object.freeze([0.258819, 0.965926, 0]),
    aimConeHalfAngle: 78 * DEG,
    restYaw: 0,
    restElev: 55 * DEG,
    yawHalfArc: 180 * DEG,
    elevMin: 2 * DEG,
    elevMax: 88 * DEG,
  }),
]);

/** Fixed chin railgun: fires forward along ship +X within a 9° half-angle cone. */
export const FRIGATE_FIXED_RAILGUN = Object.freeze({
  id: 'frigate_railgun',
  x: 24.5 * FRIGATE_SCALE,
  y: 0,
  z: -11.55 * FRIGATE_SCALE,
  muzzleX: 27.625 * FRIGATE_SCALE,
  muzzleY: 0,
  muzzleZ: -11.55 * FRIGATE_SCALE,
  coneHalfAngle: 9 * DEG,
  chargeTime: 1.35,
  cooldown: 2.5,
  baseDamage: 360,
  slugRadius: 6,
  rangeMultiplier: 1.0,
  lifetime: 5.0,
  maxRange: 4500,
  isWaveMotionGun: false,
});

/** Twin bow torpedo launcher ports. */
export const FRIGATE_TORPEDO_COOLDOWN_SEC = 2.0;

export const FRIGATE_TORPEDO_TUBES = Object.freeze({
  coneHalfAngle: 45 * DEG,
  tubes: Object.freeze([
    Object.freeze({ id: 'torp_port', x: 150.5, y: -10.0, z: 20.0 }),
    Object.freeze({ id: 'torp_stbd', x: 150.5, y: 10.0, z: 20.0 }),
  ]),
});

/** 4 Flak PD turrets on midsection spar & hull faces (180° hemispherical arcs via normal). */
export const FRIGATE_PDC_MOUNTS = Object.freeze([
  Object.freeze({
    id: 'flak_dorsal',
    x: -0.94 * FRIGATE_SCALE,
    y: 0,
    z: 8.16 * FRIGATE_SCALE,
    normal: Object.freeze([0, 0, 1]),
    restDir: Object.freeze([1, 0, 0]),
    restYaw: 0,
    restElev: 20 * DEG,
    yawHalfArc: Math.PI,
    elevMin: 2 * DEG,
    elevMax: 88 * DEG,
    elevZones: Object.freeze([
      Object.freeze({ relYawMin: 0, relYawMax: 25 * DEG, symmetric: true, elevMin: 34 * DEG }),
      Object.freeze({ relYawMin: 165 * DEG, relYawMax: Math.PI, symmetric: true, elevMin: 6 * DEG }),
    ]),
  }),
  Object.freeze({
    id: 'flak_ventral',
    x: 0.19 * FRIGATE_SCALE,
    y: 0,
    z: 4.12 * FRIGATE_SCALE,
    normal: Object.freeze([0, 0, -1]),
    restDir: Object.freeze([1, 0, 0]),
    restYaw: 0,
    restElev: 20 * DEG,
    yawHalfArc: Math.PI,
    elevMin: 2 * DEG,
    elevMax: 88 * DEG,
    elevZones: Object.freeze([
      Object.freeze({ relYawMin: 0, relYawMax: 12 * DEG, symmetric: true, elevMin: 74 * DEG }),
      Object.freeze({ relYawMin: 12 * DEG, relYawMax: 55 * DEG, symmetric: true, elevMin: 14 * DEG }),
      Object.freeze({ relYawMin: 160 * DEG, relYawMax: Math.PI, symmetric: true, elevMin: 19 * DEG }),
    ]),
  }),
  Object.freeze({
    id: 'flak_port',
    x: -1.0 * FRIGATE_SCALE,
    y: -1.27 * FRIGATE_SCALE,
    z: 6.1 * FRIGATE_SCALE,
    normal: Object.freeze([0, -1, 0]),
    restDir: Object.freeze([1, 0, 0]),
    restYaw: 0,
    restElev: 20 * DEG,
    yawHalfArc: Math.PI,
    elevMin: 2 * DEG,
    elevMax: 88 * DEG,
    elevZones: Object.freeze([
      Object.freeze({ relYawMin: -Math.PI, relYawMax: -150 * DEG, elevMin: 14 * DEG }),
      Object.freeze({ relYawMin: -65 * DEG, relYawMax: -40 * DEG, elevMin: 18 * DEG }),
      Object.freeze({ relYawMin: -40 * DEG, relYawMax: -20 * DEG, elevMin: 31 * DEG }),
      Object.freeze({ relYawMin: -20 * DEG, relYawMax: 8 * DEG, elevMin: 38 * DEG }),
      Object.freeze({ relYawMin: 8 * DEG, relYawMax: 22 * DEG, elevMin: 29 * DEG }),
      Object.freeze({ relYawMin: 22 * DEG, relYawMax: 42 * DEG, elevMin: 14 * DEG }),
      Object.freeze({ relYawMin: 150 * DEG, relYawMax: Math.PI, elevMin: 14 * DEG }),
    ]),
  }),
  Object.freeze({
    id: 'flak_stbd',
    x: -1.0 * FRIGATE_SCALE,
    y: 1.27 * FRIGATE_SCALE,
    z: 6.1 * FRIGATE_SCALE,
    normal: Object.freeze([0, 1, 0]),
    restDir: Object.freeze([1, 0, 0]),
    restYaw: 0,
    restElev: 20 * DEG,
    yawHalfArc: Math.PI,
    elevMin: 2 * DEG,
    elevMax: 88 * DEG,
    elevZones: Object.freeze([
      Object.freeze({ relYawMin: -Math.PI, relYawMax: -150 * DEG, elevMin: 14 * DEG }),
      Object.freeze({ relYawMin: -42 * DEG, relYawMax: -22 * DEG, elevMin: 14 * DEG }),
      Object.freeze({ relYawMin: -22 * DEG, relYawMax: -8 * DEG, elevMin: 29 * DEG }),
      Object.freeze({ relYawMin: -8 * DEG, relYawMax: 20 * DEG, elevMin: 38 * DEG }),
      Object.freeze({ relYawMin: 20 * DEG, relYawMax: 40 * DEG, elevMin: 31 * DEG }),
      Object.freeze({ relYawMin: 40 * DEG, relYawMax: 65 * DEG, elevMin: 18 * DEG }),
      Object.freeze({ relYawMin: 150 * DEG, relYawMax: Math.PI, elevMin: 14 * DEG }),
    ]),
  }),
]);

// ---------------------------------------------------------------------------
// Pure Geometry & Alignment Helpers
// ---------------------------------------------------------------------------

/** Rotates a body-frame vector into world coordinates. */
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

/** Exact inverse of bodyToWorld. */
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

/**
 * Computes whether a world-space aim direction or target position falls within the
 * frigate's forward torpedo launch cone (`FRIGATE_TORPEDO_TUBES.coneHalfAngle`).
 *
 * Supports:
 *   - `getTorpedoConeAlignment(bodyPose, aimAngle, aimPitch)`
 *   - `getTorpedoConeAlignment(bodyPose, targetPosVec)` (requires `bodyPose.pos`)
 */
export function getTorpedoConeAlignment(bodyPose = {}, aimAngleOrTargetPos = 0, aimPitch = 0) {
  const forwardWorld = bodyToWorld({ x: 1, y: 0, z: 0 }, bodyPose);
  let ax = 0;
  let ay = 0;
  let az = 0;

  if (typeof aimAngleOrTargetPos === 'object' && aimAngleOrTargetPos !== null) {
    const px = bodyPose.pos?.x ?? 0;
    const py = bodyPose.pos?.y ?? 0;
    const pz = bodyPose.pos?.z ?? 0;
    const dx = (aimAngleOrTargetPos.x ?? 0) - px;
    const dy = (aimAngleOrTargetPos.y ?? 0) - py;
    const dz = (aimAngleOrTargetPos.z ?? 0) - pz;
    const len = Math.hypot(dx, dy, dz);
    if (len > 1e-9) {
      ax = dx / len;
      ay = dy / len;
      az = dz / len;
    } else {
      ax = forwardWorld.x;
      ay = forwardWorld.y;
      az = forwardWorld.z;
    }
  } else {
    const yaw = Number.isFinite(aimAngleOrTargetPos) ? aimAngleOrTargetPos : (bodyPose.angle ?? 0);
    const pitch = Number.isFinite(aimPitch) ? aimPitch : 0;
    const cp = Math.cos(pitch);
    ax = cp * Math.cos(yaw);
    ay = cp * Math.sin(yaw);
    az = Math.sin(pitch);
  }

  const dot = Math.min(1, Math.max(-1, forwardWorld.x * ax + forwardWorld.y * ay + forwardWorld.z * az));
  const angle = Math.acos(dot);
  const coneHalfAngle = FRIGATE_TORPEDO_TUBES.coneHalfAngle;
  return {
    inCone: angle <= coneHalfAngle,
    angle,
    coneHalfAngle,
    forwardWorld,
    aimWorld: { x: ax, y: ay, z: az },
  };
}
