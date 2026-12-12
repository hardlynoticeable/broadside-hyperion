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

function makeBroadsideBattery(
  id,
  systemKey,
  x,
  y,
  z,
  sideSign,
  salvoGroup,
  normal = [0, 0, 1],
  elevMin = 1 * DEG,
  elevZones = null
) {
  const mount = {
    id,
    systemKey,
    kind: 'broadside_pd',
    x,
    y,
    z,
    normal: Object.freeze([...normal]),
    restDir: Object.freeze([0, sideSign, 0]),
    aimConeDir: Object.freeze([0, sideSign, 0]),
    aimConeHalfAngle: 72 * DEG,
    restYaw: 0,
    restElev: 30 * DEG,
    yawHalfArc: 180 * DEG,
    elevMin,
    elevMax: 88 * DEG,
    damage: 5.4,
    cooldown: 0.18,
    overheatCooldown: 0.45,
    heatPerShot: 4.0,
    maxRange: BATTLESTAR_LASER_MAX_RANGE,
    salvoGroup,
    salvoModulo: 4,
  };
  if (Array.isArray(elevZones) && elevZones.length > 0) {
    mount.elevZones = Object.freeze(elevZones.map((zone) => Object.freeze({ ...zone })));
  }
  return Object.freeze(mount);
}

// Surface-sampled 1978 Original Series dorsal & ventral main-hull / alligator-head coordinates.
// Physics body frame: +X bow, +Y starboard, +Z dorsal.
// Dorsal Port (n=[0,0,1], u=[0,-1,0], v=n×u=[1,0,0]): relYaw < 0 is AFT, relYaw > 0 is BOW.
const PORT_DORSAL_MOUNTS = [
  // Aft 4 (x = -110 .. -20)
  {
    x: -110,
    y: -26,
    z: 22.39,
    elevMin: 1 * DEG,
    elevZones: [
      { relYawMin: -180 * DEG, relYawMax: -45 * DEG, elevMin: 11 * DEG },
      { relYawMin: 20 * DEG, relYawMax: 180 * DEG, elevMin: 6 * DEG },
    ],
  },
  {
    x: -80,
    y: -26,
    z: 25.05,
    elevMin: -2 * DEG,
    elevZones: [
      { relYawMin: -180 * DEG, relYawMax: -60 * DEG, elevMin: 5 * DEG },
      { relYawMin: 55 * DEG, relYawMax: 180 * DEG, elevMin: 0 * DEG },
    ],
  },
  {
    x: -50,
    y: -26,
    z: 25.05,
    elevMin: -2 * DEG,
    elevZones: [
      { relYawMin: -180 * DEG, relYawMax: -55 * DEG, elevMin: 1 * DEG },
    ],
  },
  {
    x: -20,
    y: -26,
    z: 22.39,
    elevMin: 1 * DEG,
    elevZones: [
      { relYawMin: -180 * DEG, relYawMax: -1 * DEG, elevMin: 3 * DEG },
      { relYawMin: 55 * DEG, relYawMax: 180 * DEG, elevMin: 3 * DEG },
    ],
  },
  // Forward 4 (x = 10 .. 100)
  {
    x: 10,
    y: -26,
    z: 22.39,
    elevMin: 1 * DEG,
    elevZones: [
      { relYawMin: -180 * DEG, relYawMax: -15 * DEG, elevMin: 3 * DEG },
    ],
  },
  { x: 40, y: -26, z: 22.39, elevMin: 1 * DEG },
  {
    x: 70,
    y: -26,
    z: 24.04,
    elevMin: -2 * DEG,
    elevZones: [
      { relYawMin: -180 * DEG, relYawMax: -60 * DEG, elevMin: 0 * DEG },
      { relYawMin: 40 * DEG, relYawMax: 180 * DEG, elevMin: 4 * DEG },
    ],
  },
  {
    x: 100,
    y: -26,
    z: 25.42,
    elevMin: -2 * DEG,
    elevZones: [
      { relYawMin: 20 * DEG, relYawMax: 180 * DEG, elevMin: 5 * DEG },
    ],
  },
];

// Dorsal Stbd (n=[0,0,1], u=[0,+1,0], v=n×u=[-1,0,0]): relYaw > 0 is AFT, relYaw < 0 is BOW.
const STBD_DORSAL_MOUNTS = [
  // Aft 4 (x = -110 .. -20)
  {
    x: -110,
    y: 26,
    z: 23.97,
    elevMin: -2 * DEG,
    elevZones: [
      { relYawMin: 45 * DEG, relYawMax: 180 * DEG, elevMin: 11 * DEG },
      { relYawMin: -180 * DEG, relYawMax: -55 * DEG, elevMin: 3 * DEG },
    ],
  },
  { x: -80, y: 26, z: 23.65, elevMin: 9 * DEG },
  { x: -50, y: 26, z: 23.65, elevMin: 8 * DEG },
  {
    x: -20,
    y: 26,
    z: 22.39,
    elevMin: 1 * DEG,
    elevZones: [
      { relYawMin: 1 * DEG, relYawMax: 180 * DEG, elevMin: 5 * DEG },
    ],
  },
  // Forward 4 (x = 10 .. 100)
  {
    x: 10,
    y: 26,
    z: 22.39,
    elevMin: 1 * DEG,
    elevZones: [
      { relYawMin: 60 * DEG, relYawMax: 180 * DEG, elevMin: 3 * DEG },
    ],
  },
  {
    x: 40,
    y: 26,
    z: 22.39,
    elevMin: 1 * DEG,
    elevZones: [
      { relYawMin: -180 * DEG, relYawMax: -50 * DEG, elevMin: 3 * DEG },
    ],
  },
  {
    x: 70,
    y: 26,
    z: 23.92,
    elevMin: -2 * DEG,
    elevZones: [
      { relYawMin: -180 * DEG, relYawMax: -20 * DEG, elevMin: 4 * DEG },
      { relYawMin: 60 * DEG, relYawMax: 180 * DEG, elevMin: 0 * DEG },
    ],
  },
  {
    x: 100,
    y: 26,
    z: 25.38,
    elevMin: -2 * DEG,
    elevZones: [
      { relYawMin: -180 * DEG, relYawMax: -34 * DEG, elevMin: 7 * DEG },
      { relYawMin: -34 * DEG, relYawMax: -8 * DEG, elevMin: 0 * DEG },
    ],
  },
];

// Ventral Port (n=[0,0,-1], u=[0,-1,0], v=n×u=[-1,0,0]): relYaw > 0 is AFT, relYaw < 0 is BOW.
const PORT_VENTRAL_MOUNTS = [
  // Aft keel 4 (x = -70 .. -10, y = -15) clearing flight pods & ventral PDCs
  { x: -70, y: -15, z: -30.17, elevMin: 14 * DEG },
  { x: -50, y: -15, z: -30.72, elevMin: 14 * DEG },
  { x: -30, y: -15, z: -30.98, elevMin: 14 * DEG },
  { x: -10, y: -15, z: -31.07, elevMin: 14 * DEG },
  // Forward alligator head 4 (x = 125 .. 200, y = -26); aft zones clear forward edge of flight pod
  {
    x: 125,
    y: -26,
    z: -34.34,
    elevMin: 1 * DEG,
    elevZones: [
      { relYawMin: 2 * DEG, relYawMax: 180 * DEG, elevMin: 12 * DEG },
    ],
  },
  {
    x: 150,
    y: -26,
    z: -34.12,
    elevMin: 1 * DEG,
    elevZones: [
      { relYawMin: 15 * DEG, relYawMax: 180 * DEG, elevMin: 12 * DEG },
    ],
  },
  {
    x: 175,
    y: -26,
    z: -33.93,
    elevMin: 1 * DEG,
    elevZones: [
      { relYawMin: 30 * DEG, relYawMax: 180 * DEG, elevMin: 12 * DEG },
    ],
  },
  {
    x: 200,
    y: -26,
    z: -33.17,
    elevMin: 1 * DEG,
    elevZones: [
      { relYawMin: 40 * DEG, relYawMax: 180 * DEG, elevMin: 12 * DEG },
    ],
  },
];

// Ventral Stbd (n=[0,0,-1], u=[0,+1,0], v=n×u=[+1,0,0]): relYaw < 0 is AFT, relYaw > 0 is BOW.
const STBD_VENTRAL_MOUNTS = [
  // Aft keel 4 (x = -70 .. -10, y = +15) clearing flight pods & ventral PDCs
  { x: -70, y: 15, z: -30.18, elevMin: 14 * DEG },
  { x: -50, y: 15, z: -30.72, elevMin: 14 * DEG },
  { x: -30, y: 15, z: -31.90, elevMin: 14 * DEG },
  { x: -10, y: 15, z: -31.06, elevMin: 14 * DEG },
  // Forward alligator head 4 (x = 125 .. 200, y = +26); aft zones clear forward edge of flight pod
  {
    x: 125,
    y: 26,
    z: -34.19,
    elevMin: 1 * DEG,
    elevZones: [
      { relYawMin: -180 * DEG, relYawMax: -2 * DEG, elevMin: 12 * DEG },
    ],
  },
  {
    x: 150,
    y: 26,
    z: -33.76,
    elevMin: 1 * DEG,
    elevZones: [
      { relYawMin: -180 * DEG, relYawMax: -15 * DEG, elevMin: 12 * DEG },
    ],
  },
  {
    x: 175,
    y: 26,
    z: -33.28,
    elevMin: 1 * DEG,
    elevZones: [
      { relYawMin: -180 * DEG, relYawMax: -30 * DEG, elevMin: 12 * DEG },
    ],
  },
  {
    x: 200,
    y: 26,
    z: -32.79,
    elevMin: 1 * DEG,
    elevZones: [
      { relYawMin: -180 * DEG, relYawMax: -40 * DEG, elevMin: 12 * DEG },
    ],
  },
];

function buildQuadrantBatteries(prefix, systemKey, sideSign, dorsalSlice, ventralSlice) {
  return [
    ...dorsalSlice.map((m, i) =>
      makeBroadsideBattery(`${prefix}_${i + 1}`, systemKey, m.x, m.y, m.z, sideSign, i % 4, [0, 0, 1], m.elevMin, m.elevZones)
    ),
    ...ventralSlice.map((m, i) =>
      makeBroadsideBattery(`${prefix}_${i + 5}`, systemKey, m.x, m.y, m.z, sideSign, (i + 4) % 4, [0, 0, -1], m.elevMin, m.elevZones)
    ),
  ];
}

/**
 * 36 total laser turrets in physics body frame (+X bow, +Y starboard, +Z dorsal):
 *   - 4 forward heavy laser cannons (`weapons_laser_fore`, ±10° bow cone)
 *   - 16 port broadside batteries (8 `weapons_laser_port_fwd`, 8 `weapons_laser_port_aft`; 4 dorsal + 4 ventral each)
 *   - 16 starboard broadside batteries (8 `weapons_laser_stbd_fwd`, 8 `weapons_laser_stbd_aft`; 4 dorsal + 4 ventral each)
 */
export const BATTLESTAR_TURRETS = Object.freeze([
  // 4 Forward Heavy Laser Cannons on the alligator head
  makeForeCannon('laser_fore_dp', 250, -18, 0.30, 1, -9, 0),
  makeForeCannon('laser_fore_ds', 250, 18, 0.67, 1, -9, 1),
  makeForeCannon('laser_fore_vp', 250, -18, -32.28, -1, 0, 2),
  makeForeCannon('laser_fore_vs', 250, 18, -31.59, -1, 0, 3),

  // 8 Port Forward Broadside Laser Batteries (4 dorsal main hull + 4 ventral alligator head)
  ...buildQuadrantBatteries('laser_pf', 'weapons_laser_port_fwd', -1, PORT_DORSAL_MOUNTS.slice(4, 8), PORT_VENTRAL_MOUNTS.slice(4, 8)),

  // 8 Port Aft Broadside Laser Batteries (4 dorsal main hull + 4 ventral aft keel)
  ...buildQuadrantBatteries('laser_pa', 'weapons_laser_port_aft', -1, PORT_DORSAL_MOUNTS.slice(0, 4), PORT_VENTRAL_MOUNTS.slice(0, 4)),

  // 8 Starboard Forward Broadside Laser Batteries (4 dorsal main hull + 4 ventral alligator head)
  ...buildQuadrantBatteries('laser_sf', 'weapons_laser_stbd_fwd', 1, STBD_DORSAL_MOUNTS.slice(4, 8), STBD_VENTRAL_MOUNTS.slice(4, 8)),

  // 8 Starboard Aft Broadside Laser Batteries (4 dorsal main hull + 4 ventral aft keel)
  ...buildQuadrantBatteries('laser_sa', 'weapons_laser_stbd_aft', 1, STBD_DORSAL_MOUNTS.slice(0, 4), STBD_VENTRAL_MOUNTS.slice(0, 4)),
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
