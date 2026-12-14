/**
 * Shared, pure (no DOM, no three) Yamato-class dreadnought spec.
 * Used by the Node server (src/) and the browser client (/js/yamato-spec.js).
 *
 * Frame: physics body frame, +X bow, +Y STARBOARD, +Z dorsal. Angles in radians.
 * Renderer (three.js) frame is (x, -y, z); this module never touches three.
 */

import { DEG, DEFAULT_TURRET_YAW_SLEW, DEFAULT_TURRET_ELEV_SLEW, DEFAULT_TURRET_LASER_DAMAGE, DEFAULT_TURRET_LASER_HEAT, DEFAULT_TURRET_LASER_COOLDOWN, DEFAULT_TURRET_LASER_OVERHEAT_COOLDOWN, DEFAULT_TURRET_LASER_LIFETIME, DEFAULT_TURRET_LASER_MAX_RANGE } from './turret-math.js';

export const YAMATO_SCALE = 333 / 140;

/**
 * Movable laser turrets. Pivots are in the physics body frame (metres).
 * restYaw is the heading of the turret at rest (fore 0, aft PI).
 * Yaw is limited to +/- 100 deg (200 deg total) around restYaw; elevation is 0..90 deg.
 */
export const YAMATO_TURRETS = Object.freeze([
  Object.freeze({
    id: 'laser_f1',
    systemKey: 'weapons_laser_f1',
    kind: 'main',
    x: 17.618 * YAMATO_SCALE,
    y: 0,
    z: 5.893 * YAMATO_SCALE,
    restYaw: 0,
    yawHalfArc: 100 * DEG,
    elevMin: 2 * DEG,
    elevMax: 90 * DEG,
    elevZones: Object.freeze([
      Object.freeze({ relYawMin: 0, relYawMax: 15 * DEG, symmetric: true, elevMin: 9 * DEG }),
      Object.freeze({ relYawMin: 82 * DEG, relYawMax: Math.PI, symmetric: true, elevMin: 9 * DEG }),
    ]),
  }),
  Object.freeze({
    id: 'laser_f2',
    systemKey: 'weapons_laser_f2',
    kind: 'main',
    x: 8.188 * YAMATO_SCALE,
    y: 0,
    z: 6.941 * YAMATO_SCALE,
    restYaw: 0,
    yawHalfArc: 100 * DEG,
    elevMin: 2 * DEG,
    elevMax: 90 * DEG,
    elevZones: Object.freeze([
      Object.freeze({ relYawMin: 0, relYawMax: 15 * DEG, symmetric: true, elevMin: 6 * DEG }),
      Object.freeze({ relYawMin: 92 * DEG, relYawMax: Math.PI, symmetric: true, elevMin: 17 * DEG }),
    ]),
  }),
  Object.freeze({
    id: 'laser_f3',
    systemKey: 'weapons_laser_f3',
    kind: 'secondary',
    x: -0.256 * YAMATO_SCALE,
    y: 0,
    z: 10.084 * YAMATO_SCALE,
    restYaw: 0,
    yawHalfArc: 100 * DEG,
    elevMin: 2 * DEG,
    elevMax: 90 * DEG,
    elevZones: Object.freeze([
      Object.freeze({ relYawMin: 0, relYawMax: 20 * DEG, symmetric: true, elevMin: 6 * DEG }),
    ]),
  }),
  Object.freeze({
    id: 'laser_a1',
    systemKey: 'weapons_laser_a1',
    kind: 'secondary',
    x: -33.684 * YAMATO_SCALE,
    y: 0,
    z: 10.084 * YAMATO_SCALE,
    restYaw: Math.PI,
    yawHalfArc: 100 * DEG,
    elevMin: 2 * DEG,
    elevMax: 90 * DEG,
    elevZones: Object.freeze([
      Object.freeze({ relYawMin: 0, relYawMax: 15 * DEG, symmetric: true, elevMin: 8 * DEG }),
      Object.freeze({ relYawMin: 62 * DEG, relYawMax: 82 * DEG, symmetric: true, blockedElev: Object.freeze([48 * DEG, 80 * DEG]) }),
      Object.freeze({ relYawMin: 82 * DEG, relYawMax: Math.PI, symmetric: true, blockedElev: Object.freeze([14 * DEG, 85 * DEG]) }),
    ]),
  }),
  Object.freeze({
    id: 'laser_a2',
    systemKey: 'weapons_laser_a2',
    kind: 'main',
    x: -42.123 * YAMATO_SCALE,
    y: 0,
    z: 6.941 * YAMATO_SCALE,
    restYaw: Math.PI,
    yawHalfArc: 100 * DEG,
    elevMin: 2 * DEG,
    elevMax: 90 * DEG,
    elevZones: Object.freeze([
      Object.freeze({ relYawMin: 0, relYawMax: 12 * DEG, symmetric: true, elevMin: 18 * DEG }),
      Object.freeze({ relYawMin: 12 * DEG, relYawMax: 25 * DEG, symmetric: true, elevMin: 10 * DEG }),
      Object.freeze({ relYawMin: 25 * DEG, relYawMax: 68 * DEG, symmetric: true, elevMin: 7 * DEG }),
      Object.freeze({ relYawMin: 92 * DEG, relYawMax: Math.PI, symmetric: true, elevMin: 17 * DEG }),
    ]),
  }),
]);

export const YAMATO_LASER_SYSTEM_KEYS = Object.freeze([
  'weapons_laser_f1',
  'weapons_laser_f2',
  'weapons_laser_f3',
  'weapons_laser_a1',
  'weapons_laser_a2',
]);

export const YAMATO_FLAK_SYSTEM_KEYS = Object.freeze([
  'weapons_flak_port',
  'weapons_flak_starboard',
]);

/**
 * Barrel trunnion offset from the turret pivot, in the turret's own frame
 * (+X = current firing yaw projected horizontally, +Z up).
 */
export const YAMATO_TURRET_TRUNNION = Object.freeze({
  main: Object.freeze([0.693 * YAMATO_SCALE, 0, 0.354 * YAMATO_SCALE]),
  secondary: Object.freeze([0.901 * YAMATO_SCALE, 0, 0.585 * YAMATO_SCALE]),
});

/**
 * Barrel length (m) and lateral barrel offsets (m, turret frame, +Y port in the model's three frame)
 * per turret kind, from YAMATO_MODEL.templates[kind].barrels. A laser bolt spawns at the CENTRE
 * barrel muzzle: trunnion + barrel direction * length.
 */
export const YAMATO_TURRET_BARRELS = Object.freeze({
  main: Object.freeze({
    length: 8.844 * YAMATO_SCALE,
    offsets: Object.freeze([-1.257 * YAMATO_SCALE, 0, 1.257 * YAMATO_SCALE]),
  }),
  secondary: Object.freeze({
    length: 5.057 * YAMATO_SCALE,
    offsets: Object.freeze([-0.838 * YAMATO_SCALE, 0, 0.838 * YAMATO_SCALE]),
  }),
});

/** Fixed Wave Motion Gun (bow railgun). Not movable: the ship must face the target. */
export const YAMATO_MAIN_GUN = Object.freeze({
  id: 'main_gun',
  x: 70 * YAMATO_SCALE,
  y: 0,
  z: 4.988 * YAMATO_SCALE,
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
 * Segment half-length = tipHalfLength - radius.
 */
export const YAMATO_SHIELD_CAPSULE = Object.freeze({
  radius: Math.round(22 * YAMATO_SCALE * 100) / 100,
  tipHalfLength: Math.round(74 * YAMATO_SCALE * 100) / 100,
});

export const YAMATO_TURRET_YAW_SLEW = DEFAULT_TURRET_YAW_SLEW;
export const YAMATO_TURRET_ELEV_SLEW = DEFAULT_TURRET_ELEV_SLEW;
export const YAMATO_TURRET_LASER_DAMAGE = DEFAULT_TURRET_LASER_DAMAGE;
export const YAMATO_TURRET_LASER_HEAT = DEFAULT_TURRET_LASER_HEAT;
export const YAMATO_TURRET_LASER_COOLDOWN = DEFAULT_TURRET_LASER_COOLDOWN;
export const YAMATO_TURRET_LASER_OVERHEAT_COOLDOWN = DEFAULT_TURRET_LASER_OVERHEAT_COOLDOWN;
export const YAMATO_TURRET_LASER_LIFETIME = DEFAULT_TURRET_LASER_LIFETIME;
export const YAMATO_LASER_MAX_RANGE = DEFAULT_TURRET_LASER_MAX_RANGE;
export const YAMATO_TORPEDO_COOLDOWN_SEC = 3.0;
export const YAMATO_TORPEDO_TUBES = Object.freeze({
  coneHalfAngle: 45 * DEG,
  tubes: Object.freeze([
    Object.freeze({ id: 'torp_port', x: 167, y: -5, z: 6 }),
    Object.freeze({ id: 'torp_stbd', x: 167, y: 5, z: 6 }),
  ]),
});
