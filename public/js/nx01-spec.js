/**
 * Shared, pure (no imports, no DOM, no three) Enterprise NX-01 spec.
 * Used by the Node server (src/) and the browser client (/js/nx01-spec.js).
 *
 * Frame: physics body frame, +X bow, +Y STARBOARD, +Z dorsal. Angles in radians. The three.js frame is (x, -y, z);
 * this module never touches three.
 *
 * The hull itself is the real model baked into `nx01-model-data.js` (see scripts/build-nx01-model.mjs): a saucer
 * about 133 m across with twin dorsal booms flowing aft into swept pylons that carry two long warp nacelles high
 * above the saucer plane, 225 m bow tip to nacelle end. Mount positions below were measured against that mesh.
 */

export const DEG = Math.PI / 180;

export const NX01_LENGTH = 225;
export const NX01_WIDTH = 132.7;
export const NX01_HEIGHT = 33.2;

export const NX01_DIMS = Object.freeze({ L: NX01_LENGTH, W: NX01_WIDTH, H: NX01_HEIGHT });

/** Reference lengths for the Yamato (Gotcha #76) used by the physics-preservation inertia scaling. */
export const NX01_YAMATO_LENGTH = 333;
export const NX01_YAMATO_WIDTH_UNSCALED = 20;
/** length(NX-01) / length(Yamato): scales inertia so torques (r x F, r ~ L) give Yamato-like angular accel. */
export const NX01_SCALE = NX01_LENGTH / NX01_YAMATO_LENGTH;
/** Yamato body width (20 * 333/140); roll torque lever arm is 0.5 * W so roll inertia scales by W ratio. */
export const NX01_YAMATO_WIDTH = NX01_YAMATO_WIDTH_UNSCALED * (333 / 140);
export const NX01_ROLL_WIDTH_RATIO = NX01_WIDTH / NX01_YAMATO_WIDTH;

/** Projectile hit / contact capsule (no shield). Reuses the `shieldCapsule` hull field. */
export const NX01_HIT_CAPSULE = Object.freeze({ radius: 62, tipHalfLength: 112 });

export const NX01_HAS_HYPERSPACE = true;
export const NX01_HAS_SHIELDS = false;
export const NX01_HAS_RAILGUN = false;
export const NX01_HAS_FLAK = false;
export const NX01_WARP_LABEL = 'GO TO WARP';
export const NX01_CLASS_LABEL = 'NX-CLASS';
export const NX01_REGISTRY = 'NX-01';

// ---------------------------------------------------------------------------
// Hull landmarks (measured on the real hull mesh, `NX01_MODEL`; physics frame: +Y starboard)
// ---------------------------------------------------------------------------

/**
 * Impulse engines: the rear-facing bells at the aft ends of the two booms (the exhaust glow texels live in the
 * atlas, see nx01-skin.js). `x` / `z` is the exhaust plane centre in metres.
 */
export const NX01_IMPULSE_ENGINES = Object.freeze([
  Object.freeze({ id: 'impulse_port', x: -56, y: -29, z: -1.0, width: 14, height: 8 }),
  Object.freeze({ id: 'impulse_stbd', x: -56, y: 29, z: -1.0, width: 14, height: 8 }),
]);

/** Bridge-module eyes (dorsal saucer centre line); both lie inside the hull and the 62 m hit capsule. */
export const NX01_POV_EYES = Object.freeze({
  helm: Object.freeze({ x: 46, z: 16.4 }),
  weapons: Object.freeze({ x: 40, z: 15.2 }),
});

// ---------------------------------------------------------------------------
// Phase cannons (articulated laser turrets sharing the `weapons_laser` grid system)
// ---------------------------------------------------------------------------

export const NX01_TURRET_YAW_SLEW = 65 * DEG;
export const NX01_TURRET_ELEV_SLEW = 50 * DEG;
export const NX01_TURRET_ON_TARGET_TOL = 2 * DEG;
export const NX01_TURRET_ELEV_EPS = 1 * DEG;

// Frigate-class phase cannon ballistics.
export const NX01_TURRET_LASER_DAMAGE = 14;
export const NX01_TURRET_LASER_HEAT = 8.5;
export const NX01_TURRET_LASER_COOLDOWN = 0.35;
export const NX01_TURRET_LASER_OVERHEAT_COOLDOWN = 0.9;
export const NX01_LASER_MAX_RANGE = 1600;
export const NX01_TURRET_LASER_LIFETIME = 1600 / 1200;

export const NX01_LASER_SYSTEM_KEYS = Object.freeze(['weapons_laser']);

/** Trunnion offset (mount tangent frame u, v, n) and barrel geometry of the phase cannon housing. */
export const NX01_TURRET_TRUNNION = Object.freeze({
  nx01: Object.freeze([0, 0, 1.2]),
});

export const NX01_TURRET_BARRELS = Object.freeze({
  nx01: Object.freeze({
    length: 4.0,
    offsets: Object.freeze([-0.8, 0.8]),
  }),
});


/**
 * 4 phase cannon turrets. Yaw/elev are in the mount tangent frame (see dreadnought-spec getMountFrame);
 * `restYaw` pi points the rest direction aft. Mount z sits on the procedural hull surface.
 */
export const NX01_TURRETS = Object.freeze([
  Object.freeze({
    id: 'phase_dorsal_fwd',
    systemKey: 'weapons_laser',
    kind: 'nx01',
    label: 'DF',
    x: 88,
    y: 0,
    z: 9.09,
    normal: Object.freeze([0, 0, 1]),
    restDir: Object.freeze([1, 0, 0]),
    restYaw: 0,
    restElev: 0,
    yawHalfArc: 110 * DEG,
    elevMin: 2 * DEG,
    elevMax: 85 * DEG,
    elevZones: Object.freeze([
      Object.freeze({ relYawMin: 85 * DEG, relYawMax: 110 * DEG, symmetric: true, elevMin: 7 * DEG }),
    ]),
  }),
  Object.freeze({
    id: 'phase_ventral_fwd',
    systemKey: 'weapons_laser',
    kind: 'nx01',
    label: 'VF',
    x: 76,
    y: 0,
    z: -5.31,
    normal: Object.freeze([0, 0, -1]),
    restDir: Object.freeze([1, 0, 0]),
    restYaw: 0,
    restElev: 0,
    yawHalfArc: 110 * DEG,
    elevMin: 2 * DEG,
    elevMax: 85 * DEG,
  }),
  Object.freeze({
    id: 'phase_dorsal_aft',
    systemKey: 'weapons_laser',
    kind: 'nx01',
    label: 'DA',
    x: 10,
    y: 0,
    z: 10.34,
    normal: Object.freeze([0, 0, 1]),
    restDir: Object.freeze([1, 0, 0]),
    restYaw: Math.PI,
    restElev: 0,
    yawHalfArc: 100 * DEG,
    elevMin: 2 * DEG,
    elevMax: 85 * DEG,
    elevZones: Object.freeze([
      Object.freeze({ relYawMin: 20 * DEG, relYawMax: 35 * DEG, symmetric: true, elevMin: 6 * DEG }),
      Object.freeze({ relYawMin: 35 * DEG, relYawMax: 100 * DEG, symmetric: true, elevMin: 12 * DEG }),
    ]),
  }),
  Object.freeze({
    id: 'phase_ventral_aft',
    systemKey: 'weapons_laser',
    kind: 'nx01',
    label: 'VA',
    x: -35,
    y: 0,
    z: -4.17,
    normal: Object.freeze([0, 0, -1]),
    restDir: Object.freeze([1, 0, 0]),
    restYaw: Math.PI,
    restElev: 0,
    yawHalfArc: 100 * DEG,
    elevMin: 2 * DEG,
    elevMax: 85 * DEG,
    elevZones: Object.freeze([
      // Clear the boom undersides that flank the notch.
      Object.freeze({ relYawMin: 15 * DEG, relYawMax: 60 * DEG, symmetric: true, elevMin: 22 * DEG }),
      // Broadside rays would graze the nacelle pylons.
      Object.freeze({ relYawMin: 60 * DEG, relYawMax: 100 * DEG, symmetric: true, elevMin: 40 * DEG }),
    ]),
  }),
]);

// ---------------------------------------------------------------------------
// Photonic torpedoes
// ---------------------------------------------------------------------------

export const NX01_TORPEDO_MAX = 125;
/** Half of the Rocinante (corvette) yield: standard 400 -> 200. */
export const NX01_TORPEDO_DAMAGE_MULT = 0.5;
export const NX01_TORPEDO_SPEED_MULT = 1.3;
export const NX01_TORPEDO_COOLDOWN_SEC = 0;
export const NX01_TORPEDO_TUBE_RELOAD_SEC = 10;

export const NX01_TORPEDO_TUBES = Object.freeze({
  coneHalfAngle: 45 * DEG,
  tubes: Object.freeze([
    Object.freeze({ id: 'torp_port_1', x: 111.6, y: -9, z: 0.5 }),
    Object.freeze({ id: 'torp_stbd_1', x: 111.6, y: 9, z: 0.5 }),
    Object.freeze({ id: 'torp_port_2', x: 111.6, y: -6, z: 0.5 }),
    Object.freeze({ id: 'torp_stbd_2', x: 111.6, y: 6, z: 0.5 }),
    Object.freeze({ id: 'torp_port_3', x: 111.6, y: -3, z: 0.5 }),
    Object.freeze({ id: 'torp_stbd_3', x: 111.6, y: 3, z: 0.5 }),
  ]),
});

export const NX01_ARMAMENT = Object.freeze({
  hasLasers: true,
  hasRailgun: false,
  hasFlak: false,
  mainGun: null,
  turrets: NX01_TURRETS,
  torpedoMax: NX01_TORPEDO_MAX,
  torpedoDamageMultiplier: NX01_TORPEDO_DAMAGE_MULT,
  torpedoSpeedMultiplier: NX01_TORPEDO_SPEED_MULT,
  torpedoCooldownSec: NX01_TORPEDO_COOLDOWN_SEC,
  torpedoTubeReloadSec: NX01_TORPEDO_TUBE_RELOAD_SEC,
  torpedoConeHalfAngle: NX01_TORPEDO_TUBES.coneHalfAngle,
  torpedoTubes: NX01_TORPEDO_TUBES.tubes,
});
