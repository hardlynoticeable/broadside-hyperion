/**
 * Shared, pure (no imports, no DOM, no three) Original Series Battlestar Galactica spec.
 * Used by the Node server (src/) and the browser client (/js/galactica-spec.js).
 *
 * Frame: physics body frame, +X bow, +Y STARBOARD, +Z dorsal. Angles in radians.
 * Renderer (three.js) frame is (x, -y, z); this module never touches three.
 */

export const DEG = Math.PI / 180;

export const GALACTICA_SCALE = 1;

export const BATTLESTAR_HYPERSPACE_REBOOT_SCALE = 0.5;

export const BATTLESTAR_DIMS = Object.freeze({ L: 600, W: 248, H: 89 });

export const BATTLESTAR_HIT_CAPSULE = Object.freeze({ radius: 112, tipHalfLength: 305 });

export const BATTLESTAR_LASER_SYSTEM_KEYS = Object.freeze([
  'weapons_laser_fore',
  'weapons_laser_port_fwd',
  'weapons_laser_port_aft',
  'weapons_laser_stbd_fwd',
  'weapons_laser_stbd_aft',
]);

export const BATTLESTAR_FLAK_SYSTEM_KEYS = Object.freeze([
  'weapons_flak_port',
  'weapons_flak_starboard',
]);

export const BATTLESTAR_TURRET_YAW_SLEW = 55 * DEG;
export const BATTLESTAR_TURRET_ELEV_SLEW = 45 * DEG;
export const BATTLESTAR_TURRET_ON_TARGET_TOL = 2 * DEG;
export const BATTLESTAR_TURRET_ELEV_EPS = 1 * DEG;

export const BATTLESTAR_LASER_MAX_RANGE = 1800;
export const BATTLESTAR_TURRET_LASER_LIFETIME = 1800 / 1200;

export const BATTLESTAR_TURRET_TRUNNION = Object.freeze({
  fore_heavy: Object.freeze([0.8, 0, 1.4]),
  broadside_pd: Object.freeze([0.45, 0, 0.9]),
});

export const BATTLESTAR_TURRET_BARRELS = Object.freeze({
  fore_heavy: Object.freeze({
    length: 8.5,
    offsets: Object.freeze([-1.0, 1.0]),
  }),
  broadside_pd: Object.freeze({
    length: 5.0,
    offsets: Object.freeze([-0.55, 0.55]),
  }),
});

function makeForeCannon(id, x, y, z, normalZ, elevMinDeg, salvoGroup) {
  return Object.freeze({
    id,
    systemKey: 'weapons_laser_fore',
    kind: 'fore_heavy',
    x,
    y,
    z,
    normal: Object.freeze([0, 0, normalZ]),
    restDir: Object.freeze([1, 0, 0]),
    aimConeDir: Object.freeze([1, 0, 0]),
    aimConeHalfAngle: 10 * DEG,
    restYaw: 0,
    restElev: 0,
    yawHalfArc: 10 * DEG,
    elevMin: elevMinDeg * DEG,
    elevMax: 10 * DEG,
    damage: 21.6,
    cooldown: 0.5,
    overheatCooldown: 1.3,
    heatPerShot: 12.0,
    maxRange: BATTLESTAR_LASER_MAX_RANGE,
    salvoGroup,
    salvoModulo: 1,
  });
}

function makeBroadsideBattery(id, systemKey, x, y, z, sideSign, salvoGroup) {
  return Object.freeze({
    id,
    systemKey,
    kind: 'broadside_pd',
    x,
    y,
    z,
    normal: Object.freeze([0, sideSign, 0]),
    restDir: Object.freeze([1, 0, 0]),
    aimConeDir: Object.freeze([0, sideSign, 0]),
    aimConeHalfAngle: 72 * DEG,
    restYaw: 0,
    restElev: 45 * DEG,
    yawHalfArc: 180 * DEG,
    elevMin: 2 * DEG,
    elevMax: 88 * DEG,
    damage: 2.7,
    cooldown: 0.18,
    overheatCooldown: 0.45,
    heatPerShot: 4.0,
    maxRange: BATTLESTAR_LASER_MAX_RANGE,
    salvoGroup,
    salvoModulo: 4,
  });
}

// Surface-sampled flight pod outboard coordinates along z = -27 m
// Port (y < 0 in physics body frame) & Starboard (y > 0 in physics body frame)
const PORT_POD_MOUNTS = [
  // Aft 8 (x = -142 .. -37)
  [-142, -124.16],
  [-127, -124.31],
  [-112, -124.38],
  [-97, -124.45],
  [-82, -124.52],
  [-67, -124.27],
  [-52, -124.27],
  [-37, -123.81],
  // Forward 8 (x = -22 .. +83)
  [-22, -123.51],
  [-7, -123.52],
  [8, -123.95],
  [23, -123.99],
  [38, -123.85],
  [53, -123.63],
  [68, -123.46],
  [83, -123.38],
];

const STBD_POD_MOUNTS = [
  // Aft 8 (x = -142 .. -37)
  [-142, 123.48],
  [-127, 123.51],
  [-112, 123.50],
  [-97, 123.48],
  [-82, 123.45],
  [-67, 123.43],
  [-52, 123.40],
  [-37, 123.38],
  // Forward 8 (x = -22 .. +83)
  [-22, 123.42],
  [-7, 123.43],
  [8, 123.44],
  [23, 123.45],
  [38, 123.46],
  [53, 123.47],
  [68, 123.48],
  [83, 123.31],
];

/**
 * 36 total laser turrets in physics body frame (+X bow, +Y starboard, +Z dorsal):
 *   - 4 forward heavy laser cannons (`weapons_laser_fore`, ±10° bow cone)
 *   - 16 port broadside batteries (8 `weapons_laser_port_fwd`, 8 `weapons_laser_port_aft`)
 *   - 16 starboard broadside batteries (8 `weapons_laser_stbd_fwd`, 8 `weapons_laser_stbd_aft`)
 */
export const BATTLESTAR_TURRETS = Object.freeze([
  // 4 Forward Heavy Laser Cannons on the alligator head
  makeForeCannon('laser_fore_dp', 250, -18, 0.30, 1, -9, 0),
  makeForeCannon('laser_fore_ds', 250, 18, 0.67, 1, -9, 1),
  makeForeCannon('laser_fore_vp', 250, -18, -32.28, -1, 0, 2),
  makeForeCannon('laser_fore_vs', 250, 18, -31.59, -1, 0, 3),

  // 8 Port Forward Broadside Laser Batteries
  ...PORT_POD_MOUNTS.slice(8, 16).map(([x, y], i) =>
    makeBroadsideBattery(`laser_pf_${i + 1}`, 'weapons_laser_port_fwd', x, y, -27, -1, i % 4)
  ),

  // 8 Port Aft Broadside Laser Batteries
  ...PORT_POD_MOUNTS.slice(0, 8).map(([x, y], i) =>
    makeBroadsideBattery(`laser_pa_${i + 1}`, 'weapons_laser_port_aft', x, y, -27, -1, i % 4)
  ),

  // 8 Starboard Forward Broadside Laser Batteries
  ...STBD_POD_MOUNTS.slice(8, 16).map(([x, y], i) =>
    makeBroadsideBattery(`laser_sf_${i + 1}`, 'weapons_laser_stbd_fwd', x, y, -27, 1, i % 4)
  ),

  // 8 Starboard Aft Broadside Laser Batteries
  ...STBD_POD_MOUNTS.slice(0, 8).map(([x, y], i) =>
    makeBroadsideBattery(`laser_sa_${i + 1}`, 'weapons_laser_stbd_aft', x, y, -27, 1, i % 4)
  ),
]);

export const BATTLESTAR_TORPEDO_COOLDOWN_SEC = 30.0;
export const BATTLESTAR_TORPEDO_MAX = 12;
export const BATTLESTAR_TORPEDO_DAMAGE_MULT = 2.0;
export const BATTLESTAR_TORPEDO_SPEED_MULT = 0.75;

/** Twin bow torpedo launcher ports clearing the ±45° forward cone. */
export const BATTLESTAR_TORPEDO_TUBES = Object.freeze({
  coneHalfAngle: 45 * DEG,
  tubes: Object.freeze([
    Object.freeze({ id: 'torp_port', x: 298.0, y: -12.0, z: -20.0 }),
    Object.freeze({ id: 'torp_stbd', x: 298.0, y: 12.0, z: -20.0 }),
  ]),
});

/** 4 Flak PD mounts on the Port & Starboard flight pod dorsal roofs & ventral bellies. */
export const BATTLESTAR_PDC_MOUNTS = Object.freeze([
  Object.freeze({
    id: 'flak_port_dorsal',
    systemKey: 'weapons_flak_port',
    x: -20,
    y: -100,
    z: -12.76,
    normal: Object.freeze([0, 0, 1]),
    restDir: Object.freeze([1, 0, 0]),
    restYaw: 0,
    restElev: 20 * DEG,
    yawHalfArc: Math.PI,
    elevMin: 1 * DEG,
    elevMax: 88 * DEG,
    // Asymmetric inboard hull silhouette mask (port inboard is +Y => relYaw > 0)
    elevZones: Object.freeze([
      Object.freeze({ relYawMin: 6 * DEG, relYawMax: 25 * DEG, elevMin: 24 * DEG }),
      Object.freeze({ relYawMin: 25 * DEG, relYawMax: 70 * DEG, elevMin: 32 * DEG }),
      Object.freeze({ relYawMin: 70 * DEG, relYawMax: 125 * DEG, elevMin: 39 * DEG }),
      Object.freeze({ relYawMin: 125 * DEG, relYawMax: 155 * DEG, elevMin: 30 * DEG }),
      Object.freeze({ relYawMin: 155 * DEG, relYawMax: 178 * DEG, elevMin: 20 * DEG }),
    ]),
  }),
  Object.freeze({
    id: 'flak_port_ventral',
    systemKey: 'weapons_flak_port',
    x: -20,
    y: -95,
    z: -43.61,
    normal: Object.freeze([0, 0, -1]),
    restDir: Object.freeze([1, 0, 0]),
    restYaw: 0,
    restElev: 20 * DEG,
    yawHalfArc: Math.PI,
    elevMin: 1 * DEG,
    elevMax: 88 * DEG,
  }),
  Object.freeze({
    id: 'flak_stbd_dorsal',
    systemKey: 'weapons_flak_starboard',
    x: -20,
    y: 100,
    z: -12.61,
    normal: Object.freeze([0, 0, 1]),
    restDir: Object.freeze([1, 0, 0]),
    restYaw: 0,
    restElev: 20 * DEG,
    yawHalfArc: Math.PI,
    elevMin: 1 * DEG,
    elevMax: 88 * DEG,
    // Asymmetric inboard hull silhouette mask (starboard inboard is -Y => relYaw < 0)
    elevZones: Object.freeze([
      Object.freeze({ relYawMin: -178 * DEG, relYawMax: -155 * DEG, elevMin: 20 * DEG }),
      Object.freeze({ relYawMin: -155 * DEG, relYawMax: -125 * DEG, elevMin: 30 * DEG }),
      Object.freeze({ relYawMin: -125 * DEG, relYawMax: -70 * DEG, elevMin: 40 * DEG }),
      Object.freeze({ relYawMin: -70 * DEG, relYawMax: -25 * DEG, elevMin: 32 * DEG }),
      Object.freeze({ relYawMin: -25 * DEG, relYawMax: -6 * DEG, elevMin: 24 * DEG }),
    ]),
  }),
  Object.freeze({
    id: 'flak_stbd_ventral',
    systemKey: 'weapons_flak_starboard',
    x: -20,
    y: 95,
    z: -43.89,
    normal: Object.freeze([0, 0, -1]),
    restDir: Object.freeze([1, 0, 0]),
    restYaw: 0,
    restElev: 20 * DEG,
    yawHalfArc: Math.PI,
    elevMin: 1 * DEG,
    elevMax: 88 * DEG,
  }),
]);
