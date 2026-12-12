/**
 * BROADSIDE HYPERION — Procedural Sector Generator & Sector Hazards
 *
 * Implements deterministic seeded sector generation (Mulberry32 PRNG),
 * procedural asteroids with ore veins, drifting rigid-body debris fields,
 * micro-singularities (gravity wells),
 * ion storm nebulae, and orbital munitions derelict (+1 torpedo/s resupply).
 */

import {
  ARENA_RADIUS,
  SECTOR_Z_HALF_EXTENT,
  DEFAULT_SPAWN_OFFSET_X,
  resolveArenaPreset,
} from '../physics/constants.js';
import { applyGravity } from '../physics/gravity.js';
import { G as GRAVITY_G } from '../physics/constants.js';
import { ASTEROID_DENSITY } from '../physics/rock-collisions.js';
import { distanceToShipAxis, isCapsuleHull } from '../physics/hull-shape.js';
import {
  hashStr,
  createPrng,
  asteroidRotationMatrix,
  localThreeToPhysicsM,
  integrateSpinQuat,
  computeFractureCells,
} from '../../public/js/asteroid-fracture.js';

export const SHIP_SPAWN_POINTS = [
  { x: -DEFAULT_SPAWN_OFFSET_X, y: 0, z: 0 },
  { x: DEFAULT_SPAWN_OFFSET_X, y: 0, z: 0 },
];
// Counter-clockwise orbital headings on the arena map:
// Alpha at (-3300, 0) faces South (+PI/2); Omega at (+3300, 0) faces North (-PI/2).
export const SHIP_SPAWN_ANGLES = [Math.PI / 2, -Math.PI / 2];

/**
 * Compute spawn positions and headings for 2-6 ships across match modes.
 * Keeps 1v1 identical to SHIP_SPAWN_POINTS / SHIP_SPAWN_ANGLES.
 * @param {number} [shipCount=2]
 * @param {'1v1'|'2v2'|'3v3'|'ffa'|'coop'} [matchMode='1v1']
 * @param {number} [arenaRadius=ARENA_RADIUS]
 * @param {number} [spawnOffsetX=DEFAULT_SPAWN_OFFSET_X]
 * @returns {{ spawnPoints: Array<{x: number, y: number, z: number}>, spawnAngles: number[] }}
 */
export function computeSpawnFormation(
  shipCount = 2,
  matchMode = '1v1',
  arenaRadius = ARENA_RADIUS,
  spawnOffsetX = DEFAULT_SPAWN_OFFSET_X,
  options = {}
) {
  const mode = String(matchMode || '1v1').toLowerCase();
  const r = Math.min(spawnOffsetX, Math.max(1200, arenaRadius * 0.65));

  if (Array.isArray(options?.allianceLayout) && options.allianceLayout.length > 0) {
    return computeAllianceFormation(options.allianceLayout, mode, r);
  }

  if (mode === '1v1') {
    return {
      spawnPoints: [
        { x: -r, y: 0, z: 0 },
        { x: r, y: 0, z: 0 },
      ],
      spawnAngles: [Math.PI / 2, -Math.PI / 2],
    };
  }

  if (mode === '2v2') {
    return {
      spawnPoints: [
        { x: -r, y: -600, z: -120 },
        { x: -r, y: 600, z: 120 },
        { x: r, y: -600, z: 120 },
        { x: r, y: 600, z: -120 },
      ],
      spawnAngles: [Math.PI / 2, Math.PI / 2, -Math.PI / 2, -Math.PI / 2],
    };
  }

  if (mode === '3v3') {
    return {
      spawnPoints: [
        { x: -r, y: 0, z: 0 },
        { x: -r, y: -750, z: 180 },
        { x: -r, y: 750, z: -180 },
        { x: r, y: 0, z: 0 },
        { x: r, y: -750, z: -180 },
        { x: r, y: 750, z: 180 },
      ],
      spawnAngles: [
        Math.PI / 2, Math.PI / 2, Math.PI / 2,
        -Math.PI / 2, -Math.PI / 2, -Math.PI / 2,
      ],
    };
  }

  if (mode === 'wave_raid') {
    const count = Math.max(1, Math.min(3, shipCount | 0));
    const spawnPoints = [];
    const spawnAngles = [];
    for (let i = 0; i < count; i++) {
      const theta = (i / count) * Math.PI * 2;
      spawnPoints.push({
        x: Math.round(Math.cos(theta) * 460 * 10) / 10,
        y: Math.round(Math.sin(theta) * 460 * 10) / 10,
        z: 0,
      });
      spawnAngles.push(theta);
    }
    return { spawnPoints, spawnAngles };
  }

  if (mode === 'coop') {
    const count = Math.max(2, Math.min(6, shipCount | 0));
    const alphaCount = Math.max(1, Math.min(3, Math.floor(count / 2)));
    const omegaCount = count - alphaCount;
    const spawnPoints = [];
    const spawnAngles = [];
    for (let i = 0; i < alphaCount; i++) {
      const offset = (i - (alphaCount - 1) / 2) * 700;
      const z = alphaCount > 1 ? ((i % 2 === 0 ? -1 : 1) * 140) : 0;
      spawnPoints.push({ x: -r, y: offset, z });
      spawnAngles.push(Math.PI / 2);
    }
    for (let i = 0; i < omegaCount; i++) {
      const offset = (i - (omegaCount - 1) / 2) * 700;
      const z = omegaCount > 1 ? ((i % 2 === 0 ? 1 : -1) * 140) : 0;
      spawnPoints.push({ x: r, y: offset, z });
      spawnAngles.push(-Math.PI / 2);
    }
    return { spawnPoints, spawnAngles };
  }

  // 'ffa' or generic N-ship ring formation
  const count = Math.max(2, Math.min(6, shipCount | 0));
  const spawnPoints = [];
  const spawnAngles = [];
  for (let i = 0; i < count; i++) {
    const theta = (i / count) * Math.PI * 2;
    spawnPoints.push({
      x: Math.round(Math.cos(theta) * r * 10) / 10,
      y: Math.round(Math.sin(theta) * r * 10) / 10,
      z: count > 2 ? ((i % 2 === 0 ? 1 : -1) * 120) : 0,
    });
    spawnAngles.push(theta + Math.PI / 2);
  }
  return { spawnPoints, spawnAngles };
}

export const KM_TRANSPORT_POS = Object.freeze({ x: 900, y: 0, z: 0 });
const FORMATION_WING_LATERAL_M = 600;
const FORMATION_WING_BACK_M = 1200;

/**
 * Opt-in alliance-aware formation (PLAN.md D16/D17, WI-06). Output arrays are index-aligned with
 * `allianceLayout`. Alliances are ordered by first appearance; the first sits on the -X side.
 * 3 alliances: bearings 180 / 300 / 60 degrees at radius r. Leaders (lowest slot) face the arena
 * centre; wingmen are offset +/-600 m laterally, rows of two, then 1200 m back.
 * 'kobayashi_maru' additionally returns `objectivePos` (the transport point).
 * @param {Array<{shipId: string, alliance: string, slot?: number}>} layout
 * @param {string} mode
 * @param {number} r - formation radius
 */
function computeAllianceFormation(layout, mode, r) {
  const alliances = [];
  for (const e of layout) if (!alliances.includes(e.alliance)) alliances.push(e.alliance);
  const n = alliances.length;
  const bearingsDeg = n === 3 ? [180, 300, 60]
    : n === 2 ? [180, 0]
      : alliances.map((_, i) => (180 + (360 / n) * i) % 360);
  const round1 = (v) => Math.round(v * 10) / 10;
  const spawnPoints = new Array(layout.length);
  const spawnAngles = new Array(layout.length);
  alliances.forEach((al, ai) => {
    const members = layout.map((e, idx) => ({ e, idx })).filter((m) => m.e.alliance === al);
    members.sort((a, b) => (a.e.slot ?? a.idx) - (b.e.slot ?? b.idx) || a.idx - b.idx);
    const b = (bearingsDeg[ai] * Math.PI) / 180;
    const ox = Math.cos(b), oy = Math.sin(b); // outward (away from centre)
    const lx = -oy, ly = ox; // lateral
    const heading = Math.atan2(-oy, -ox); // facing the arena centre
    members.forEach((m, rank) => {
      let lateral = 0, back = 0;
      if (rank >= 1) {
        const side = (rank - 1) % 2 === 0 ? 1 : -1;
        if (rank <= 2) { lateral = side * FORMATION_WING_LATERAL_M; }
        else if (rank <= 4) { lateral = side * FORMATION_WING_LATERAL_M; back = FORMATION_WING_BACK_M; }
        else if (rank === 5) { back = FORMATION_WING_BACK_M; }
        else {
          const k = Math.floor((rank - 6) / 2);
          lateral = side * (FORMATION_WING_LATERAL_M + FORMATION_WING_LATERAL_M * k);
          back = FORMATION_WING_BACK_M / 2;
        }
      }
      const z = rank === 0 ? 0 : (rank % 2 === 1 ? 1 : -1) * 120;
      spawnPoints[m.idx] = {
        x: round1(ox * (r + back) + lx * lateral),
        y: round1(oy * (r + back) + ly * lateral),
        z,
      };
      spawnAngles[m.idx] = heading;
    });
  });
  const out = { spawnPoints, spawnAngles };
  if (mode === 'kobayashi_maru') out.objectivePos = { ...KM_TRANSPORT_POS };
  return out;
}
export const SPAWN_SAFE_RADIUS = 1125; // Minimum edge-to-spawn clearance (m)
export const DERELICT_MAX_HP = 450;
// Weapons depot resupply: surface gap (ship hull edge to depot hull edge) at or below this is in range
export const DERELICT_RESUPPLY_RANGE_M = 150;
export const DERELICT_RESUPPLY_INTERVAL_SEC = 1.0;
export const DERELICT_RESUPPLY_AMOUNT = 1;
// Mirrors DERELICT_HIT_RADIUS (weapons.js); not imported because weapons.js imports this module
const DERELICT_SURFACE_RADIUS = 125;
// Mirrors CONTACT_SPHERE_FACTOR (hull-shape.js) for sphere hulls
const SPHERE_CONTACT_FACTOR = 0.4;
// Mirrors the +6 overfill cap in WeaponSystem.resupplyTorpedoes
const RESUPPLY_MAGAZINE_OVERFILL = 6;
// Asteroid breakup (PLAN.md WI-6a)
export const DYNAMIC_DEBRIS_MAX = 120;
export const ASTEROID_DEBRIS_TTL_SEC = [40, 60];
// Slow, lingering breakup: medium chunks ease apart inside the dust cloud (renderer DUST_STAGE_SPECS[1])
// instead of bursting out, so the single-rock -> chunks swap is hidden. Low drag keeps them drifting
// apart over ~8 s to about the same final spread as before (~v0 / drag).
export const FRAGMENT_BURST_SPEED = [6, 12];
export const FRAGMENT_TANGENTIAL_JITTER = 2;
export const FRAGMENT_IMPACT_KICK = 4; // max extra speed away from the impact point
export const FRAGMENT_DRIFT_DRAG = 0.12;
export const FRAGMENT_RESIDUAL_SPEED = 4;
export const FRAGMENT_SPIN_RATE = [0.1, 0.4];
// Stage-1 rock bits (asteroid break) fly out a bit faster than the chunks so they streak out of the dust.
export const STAGE1_BIT_SPEED = [18, 45];
export const FRAGMENT_COUNT = [4, 6]; // informational: actual count comes from computeFractureCells
export const STAGE1_BITS = [4, 6];
export const STAGE2_BITS = [6, 8];
export const WORMHOLE_RING_RADIUS = 100;
export const ROCHE_LIMIT_RADIUS = 260;
export const FRAGMENT_ROCHE_RADIUS = 150;
export const ASTEROID_WELL_SPAWN_MARGIN = 225; // extra clearance beyond well pull radius + asteroid radius (PLAN.md A2)
export const MIN_WORMHOLE_PAIR_SEPARATION = 2400;
// Ion storm nebulae (PLAN.md WI-4)
export const NEBULA_RADIUS_SCALE = 1.75; // nebulae are 75% larger than the original 380..560m clouds
export const ION_SURGE_INTERVAL_MIN_SEC = 12.0; // shortest random time between ion surges
export const ION_SURGE_INTERVAL_MAX_SEC = 48.0; // longest random time between ion surges
export const ION_SURGE_INTERVAL_SEC = ION_SURGE_INTERVAL_MIN_SEC; // legacy alias (minimum interval)
export const ION_SURGE_WARNING_SEC = 3.5; // pre-surge warning window
export const ION_SCRAMBLE_ALERT_SEC = 5.0; // Engineer scramble alert duration after an ion reboot completes
export const ION_SURGE_SHIELD_DRAIN_FRACTION = 0.5; // fraction of each shield quadrant's HP drained per surge

/**
 * Deterministic random ion surge interval for one nebula cycle, uniform in
 * [ION_SURGE_INTERVAL_MIN_SEC, ION_SURGE_INTERVAL_MAX_SEC]. Pure: no sector RNG is consumed.
 *
 * @param {number|string} sectorSeed - sector seed
 * @param {string} nebulaId - nebula identifier
 * @param {number} surgeCount - number of surges already fired by this nebula
 * @returns {number} seconds until the next surge
 */
export function rollIonSurgeInterval(sectorSeed, nebulaId, surgeCount) {
  const prng = createPrng(hashStr(`${sectorSeed}:${nebulaId}:${surgeCount}`));
  return ION_SURGE_INTERVAL_MIN_SEC + (ION_SURGE_INTERVAL_MAX_SEC - ION_SURGE_INTERVAL_MIN_SEC) * prng();
}

/**
 * Returns true iff for every spawn point in spawnPoints:
 * distance - entityRadius >= SPAWN_SAFE_RADIUS + extraMargin
 *
 * @param {{x: number, y: number, z?: number}} pos - entity candidate position
 * @param {number} [entityRadius=0] - collision/protrusion/trigger radius of entity
 * @param {number} [extraMargin=0] - additional safety buffer
 * @param {Array<{x: number, y: number, z?: number}>} [spawnPoints=SHIP_SPAWN_POINTS] - ship spawn points
 * @returns {boolean}
 */
export function isClearOfSpawns(pos, entityRadius = 0, extraMargin = 0, spawnPoints = SHIP_SPAWN_POINTS) {
  const pz = pos.z ?? 0;
  return spawnPoints.every(sp =>
    (Math.hypot(pos.x - sp.x, pos.y - sp.y, pz - (sp.z ?? 0)) - entityRadius) >= (SPAWN_SAFE_RADIUS + extraMargin)
  );
}

/**
 * Randomly samples a position between minR and maxR that is clear of all ship spawns in 3D.
 * Falls back deterministically to the Y-axis corridor far from (+-900, 0) if maxAttempts exhausted.
 *
 * @param {function(): number} rng - PRNG
 * @param {number} minR - minimum distance from sector center
 * @param {number} maxR - maximum distance from sector center
 * @param {number} entityRadius - radius of entity
 * @param {number} [extraMargin=0] - extra buffer
 * @param {number} [maxAttempts=40] - maximum random attempts
 * @param {number} [zHalfExtent=0] - half-extent in Z
 * @returns {{x: number, y: number, z: number}}
 */
export function sampleSafePosition(rng, minR, maxR, entityRadius, extraMargin = 0, maxAttempts = 40, zHalfExtent = 0, spawnPoints = SHIP_SPAWN_POINTS) {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const angle = rng() * Math.PI * 2;
    const dist = minR + rng() * (maxR - minR);
    const z = zHalfExtent > 0 ? (rng() * 2 - 1) * zHalfExtent : 0;
    const candidate = {
      x: Math.cos(angle) * dist,
      y: Math.sin(angle) * dist,
      z,
    };
    if (isClearOfSpawns(candidate, entityRadius, extraMargin, spawnPoints)) {
      return candidate;
    }
  }
  // Deterministic Fallback: place along the Y-axis corridor where |x| is far from +-3300
  const signY = rng() < 0.5 ? 1 : -1;
  const fallbackY = signY * Math.max(minR, SPAWN_SAFE_RADIUS + entityRadius + extraMargin + 225);
  const fallbackX = (rng() - 0.5) * 450; // |x| <= 225
  const fallbackZ = zHalfExtent > 0 ? (rng() * 2 - 1) * (zHalfExtent * 0.7) : 0;
  return { x: fallbackX, y: fallbackY, z: fallbackZ };
}

/**
 * Creates a deterministic Mulberry32 pseudo-random number generator.
 *
 * @param {number} seed - integer seed
 * @returns {function(): number} PRNG returning float in [0, 1)
 */
export function createSeededRng(seed = 12345) {
  let s = Math.floor(seed) >>> 0;
  return function() {
    s |= 0;
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministic (no RNG) fix-up for nebula placement: if the scaled nebula radius would
 * violate SPAWN_SAFE_RADIUS clearance at the sampled position, rotate the position around the
 * arena centre (same distance from centre, so it stays inside the arena) until it is clear.
 *
 * @param {{x: number, y: number, z: number}} pos - nebula centre (mutated in place)
 * @param {number} radius - scaled nebula radius
 * @returns {{x: number, y: number, z: number}} pos
 */
function keepNebulaClearOfSpawns(pos, radius, spawnPoints = SHIP_SPAWN_POINTS) {
  if (isClearOfSpawns(pos, radius, 0, spawnPoints)) return pos;
  const dist = Math.hypot(pos.x, pos.y);
  const baseAngle = Math.atan2(pos.y, pos.x);
  const step = Math.PI / 128;
  for (let k = 1; k <= 256; k++) {
    for (const sign of [1, -1]) {
      const a = baseAngle + sign * k * step;
      const candidate = { x: Math.cos(a) * dist, y: Math.sin(a) * dist, z: pos.z };
      if (isClearOfSpawns(candidate, radius, 0, spawnPoints)) {
        pos.x = candidate.x;
        pos.y = candidate.y;
        return pos;
      }
    }
  }
  return pos;
}

/**
 * Generates a complete deterministic sector layout with celestial bodies,
 * hazards, debris fields, and derelicts.
 *
 * @param {number} [seed=12345] - PRNG seed
 * @param {object} [options={}] - optional overrides { arenaPreset, arenaRadius, spawnOffsetX }
 * @returns {object} sector state
 */
export function generateSector(seed = 12345, options = {}) {
  const rng = createSeededRng(seed);
  const preset = resolveArenaPreset(options.arenaPreset);
  const arenaRadius = options.arenaRadius ?? preset.arenaRadius ?? ARENA_RADIUS ?? 7875;
  const spawnOffsetX = Number.isFinite(options.spawnOffsetX) ? options.spawnOffsetX : preset.spawnOffsetX;
  const hasAllianceLayout = Array.isArray(options.allianceLayout) && options.allianceLayout.length > 0;
  const formation = (options.matchMode || options.shipCount || hasAllianceLayout)
    ? computeSpawnFormation(
      options.shipCount || (hasAllianceLayout ? options.allianceLayout.length : 2),
      options.matchMode || '1v1', arenaRadius, spawnOffsetX,
      hasAllianceLayout ? { allianceLayout: options.allianceLayout } : undefined
    )
    : {
        spawnPoints: [
          { x: -spawnOffsetX, y: 0, z: 0 },
          { x: spawnOffsetX, y: 0, z: 0 },
        ],
        spawnAngles: [Math.PI / 2, -Math.PI / 2],
      };
  const spawnPoints = Array.isArray(options.spawnPoints) && options.spawnPoints.length > 0
    ? options.spawnPoints
    : formation.spawnPoints;
  const spawnAngles = Array.isArray(options.spawnAngles) && options.spawnAngles.length > 0
    ? options.spawnAngles
    : formation.spawnAngles;
  // Clearance points: ship spawns plus the KM transport objective (opt-in only).
  const objectivePos = formation.objectivePos || null;
  const clearancePoints = objectivePos ? [...spawnPoints, objectivePos] : spawnPoints;

  // 1. Procedural Asteroids (14–18 craggy asteroids)
  const numAsteroids = 14 + Math.floor(rng() * 5); // 14 to 18
  const asteroids = [];
  const oreTypes = ['titanium', 'plasma_crystal', 'ferrite'];

  for (let i = 0; i < numAsteroids; i++) {
    const radius = (70 + rng() * 110) * 2.0; // 140m to 360m
    let pos = null;

    let targetZ;
    if (i === 0) {
      targetZ = 0; // Primary orbital anchor asteroid
    } else if (i % 3 === 1) {
      targetZ = 300 + rng() * 900; // Above z > 300
    } else if (i % 3 === 2) {
      targetZ = -300 - rng() * 900; // Below z < -300
    } else {
      targetZ = (rng() * 2 - 1) * 180; // Near orbital plane
    }

    for (let attempt = 0; attempt < 40; attempt++) {
      const angle = rng() * Math.PI * 2;
      const dist = 1237.5 + rng() * (arenaRadius * 0.78 - 1237.5);
      const candidate = {
        x: Math.cos(angle) * dist,
        y: Math.sin(angle) * dist,
        z: targetZ,
      };
      const overlaps = asteroids.some(
        a => Math.hypot(candidate.x - a.pos.x, candidate.y - a.pos.y, candidate.z - a.pos.z) < a.radius + radius
      );
      if (!overlaps && isClearOfSpawns(candidate, radius * 1.2, 0, clearancePoints)) {
        pos = candidate;
        break;
      }
    }

    if (!pos) {
      for (let fbAttempt = 0; fbAttempt < 40; fbAttempt++) {
        const signY = rng() < 0.5 ? 1 : -1;
        const fallbackY = signY * Math.max(1237.5, SPAWN_SAFE_RADIUS + radius * 1.2 + 225 + rng() * 600);
        const fallbackX = (rng() - 0.5) * 450;
        const candidate = { x: fallbackX, y: fallbackY, z: targetZ };
        const overlaps = asteroids.some(
          a => Math.hypot(candidate.x - a.pos.x, candidate.y - a.pos.y, candidate.z - a.pos.z) < a.radius + radius
        );
        if (!overlaps && isClearOfSpawns(candidate, radius * 1.2, 0, clearancePoints)) {
          pos = candidate;
          break;
        }
      }
      if (!pos) {
        const signY = rng() < 0.5 ? 1 : -1;
        pos = {
          x: (rng() - 0.5) * 450,
          y: signY * Math.max(1237.5, SPAWN_SAFE_RADIUS + radius * 1.2 + 300 + i * 75),
          z: targetZ,
        };
      }
    }

    // Craggy polygon vertices
    const vertexCount = 10 + Math.floor(rng() * 6);
    const vertices = [];
    for (let v = 0; v < vertexCount; v++) {
      const vAngle = (v / vertexCount) * Math.PI * 2;
      const vDist = radius * (0.8 + rng() * 0.4);
      vertices.push({
        x: pos.x + Math.cos(vAngle) * vDist,
        y: pos.y + Math.sin(vAngle) * vDist,
        z: pos.z,
      });
    }

    // Ore veins
    const oreVeins = [];
    const veinCount = 1 + Math.floor(rng() * 3);
    for (let o = 0; o < veinCount; o++) {
      oreVeins.push({
        type: oreTypes[Math.floor(rng() * oreTypes.length)],
        angle: rng() * Math.PI * 2,
        depth: 0.2 + rng() * 0.6,
      });
    }

    asteroids.push({
      id: 'asteroid_' + i,
      shapeSeed: hashStr(seed + ':asteroid_' + i),
      pos,
      radius,
      vertices,
      oreVeins,
      maxHp: Math.round(radius * 2.5),
      hp: Math.round(radius * 2.5),
      destroyed: false,
    });
  }

  // 2. Debris Fields (80%+ spawn chance across sectors; default sector seed 12345 has 2 fields)
  // Across 100 seeds, >= 80% contain 1–3 debris fields.
  const hasDebris = (seed === 12345) ? true : (rng() < 0.85);
  const debrisFields = [];

  let numFields = 0;
  if (hasDebris) {
    numFields = (seed === 12345) ? 2 : (1 + Math.floor(rng() * 2));
  }

  for (let f = 0; f < numFields; f++) {
    const fieldRadius = 280 + rng() * 120; // 280..400m
    const fieldPos = sampleSafePosition(rng, 1687.5, arenaRadius * 0.72, fieldRadius, 50, 40, 1125, clearancePoints);

    // 12–25 drifting rigid-body debris chunks
    const numChunks = 12 + Math.floor(rng() * 14);
    const debrisChunks = [];

    for (let c = 0; c < numChunks; c++) {
      const cAngle = rng() * Math.PI * 2;
      const cDist = rng() * fieldRadius;
      let pos = {
        x: fieldPos.x + Math.cos(cAngle) * cDist,
        y: fieldPos.y + Math.sin(cAngle) * cDist,
        z: (fieldPos.z ?? 0) + (rng() - 0.5) * (fieldRadius * 0.4),
      };
      const chunkRadius = 6 + rng() * 16;
      if (!isClearOfSpawns(pos, chunkRadius, 10, clearancePoints)) {
        pos = { x: fieldPos.x, y: fieldPos.y, z: fieldPos.z ?? 0 };
      }
      const mass = 80 + rng() * 160; // 80..240 kg

      debrisChunks.push({
        id: `chunk_${f}_${c}`,
        pos,
        vel: {
          x: (rng() - 0.5) * 8,
          y: (rng() - 0.5) * 8,
          z: (rng() - 0.5) * 4,
        },
        angle: rng() * Math.PI * 2,
        omega: (rng() - 0.5) * 1.5,
        radius: chunkRadius,
        mass,
        vertices: [
          { x: -chunkRadius, y: -chunkRadius },
          { x: chunkRadius, y: -chunkRadius },
          { x: chunkRadius, y: chunkRadius },
          { x: -chunkRadius, y: chunkRadius },
        ],
      });
    }

    // RNG burn: preserves sector layouts from before the debris-field hazard removal (PLAN.md WI-1)
    if (rng() < 0.28) { rng(); rng(); rng(); rng(); }

    debrisFields.push({
      id: 'field_' + f,
      pos: fieldPos,
      radius: fieldRadius,
      debrisChunks,
    });
  }

  // 3. Micro-Singularities / Gravity Wells (always paired 2 wells forming a wormhole pair)
  const numWells = 2;
  const gravityWells = [];
  for (let w = 0; w < numWells; w++) {
    const wellZ = (w % 2 === 0 ? 1 : -1) * (405 + rng() * 720);
    let pos;
    if (w === 0) {
      pos = sampleSafePosition(rng, 2137.5, arenaRadius * 0.65, 600, 0, 40, 0, clearancePoints);
      pos.z = wellZ;
    } else {
      const w0 = gravityWells[0].pos;
      let pos1 = null;
      for (let attempt = 0; attempt < 40; attempt++) {
        const candidate = sampleSafePosition(rng, 2137.5, arenaRadius * 0.65, 600, 0, 1, 0, clearancePoints);
        candidate.z = wellZ;
        const distToW0 = Math.hypot(candidate.x - w0.x, candidate.y - w0.y, candidate.z - w0.z);
        if (distToW0 >= MIN_WORMHOLE_PAIR_SEPARATION && isClearOfSpawns(candidate, 600, 0, clearancePoints)) {
          pos1 = candidate;
          break;
        }
      }
      if (!pos1) {
        pos1 = { x: -w0.x, y: -w0.y, z: wellZ };
      }
      pos = pos1;
    }

    gravityWells.push({
      id: 'singularity_' + w,
      pairId: 'singularity_' + (w === 0 ? 1 : 0),
      wormholeRadius: WORMHOLE_RING_RADIUS,
      rocheRadius: ROCHE_LIMIT_RADIUS,
      fragmentRocheRadius: FRAGMENT_ROCHE_RADIUS,
      pos,
      mass: (350 + rng() * 250) * 2.5,
      eventHorizonRadius: 87.5,
      pullRadius: 1500,
      epsilon: 62.5,
    });
  }

  // 3b. Asteroid relocation (PLAN.md A2): asteroids inside a well's pull zone (+ margin) are moved
  // with a per-asteroid PRNG so the main rng stream (and every other entity) is untouched.
  if (!options.skipWellRelocation) relocateAsteroidsFromWells(asteroids, gravityWells, seed, arenaRadius, options.relocationStats, clearancePoints);

  // 4. Ion Storm Nebulae (1–3 clouds)
  const numNebulae = 1 + Math.floor(rng() * 3);
  const ionNebulae = [];
  for (let n = 0; n < numNebulae; n++) {
    // Legacy 380..560m draw. Sampling below uses this unscaled radius so the RNG stream (and every
    // later value, including the munitions derelict) is unchanged by the size increase.
    const baseRadius = 380 + rng() * 180;
    const radius = baseRadius * NEBULA_RADIUS_SCALE; // 665..980m
    const nebZ = (n % 2 === 0 ? 1 : -1) * (360 + rng() * 720);
    const pos = sampleSafePosition(rng, 1575, arenaRadius * 0.68, baseRadius, 0, 40, 0, clearancePoints);
    pos.z = nebZ;
    keepNebulaClearOfSpawns(pos, radius, clearancePoints);
    const id = 'nebula_' + n;
    ionNebulae.push({
      id,
      seed,
      pos,
      radius,
      // Random per-cycle interval: distinct nebulae de-synchronise without a fixed stagger
      surgeInterval: rollIonSurgeInterval(seed, id, 0),
      surgeWarningSec: ION_SURGE_WARNING_SEC,
      surgeTimer: 0,
      surgeCount: 0,
    });
  }

  // 5. Orbital Munitions Derelict (1 supply hulk)
  // Anchored on orbital plane (z = 0) with 3D velocity drift for resupply compatibility
  const dPos = sampleSafePosition(rng, 1012.5, 2700, 87.5, 0, 40, 0, clearancePoints);
  dPos.z = 0;
  const velZ = (rng() - 0.5) * 2;
  const munitionsDerelict = {
    id: 'derelict_alpha',
    pos: dPos,
    vel: {
      x: (rng() - 0.5) * 4,
      y: (rng() - 0.5) * 4,
      z: Math.abs(velZ) < 0.1 ? 0.5 : velZ,
    },
    radius: 87.5,
    resupplyRange: DERELICT_RESUPPLY_RANGE_M,
    resupplyInterval: DERELICT_RESUPPLY_INTERVAL_SEC,
    progressByShip: {},
    cooldown: 0,
    hp: DERELICT_MAX_HP,
    maxHp: DERELICT_MAX_HP,
    destroyed: false,
    destroyedBy: null,
    destroyCause: null,
    blastApplied: false,
  };

  return {
    seed,
    arenaPreset: preset.key,
    arenaRadius,
    spawnPoints,
    spawnAngles,
    ...(objectivePos ? { objectivePos } : {}),
    asteroids,
    debrisFields,
    gravityWells,
    ionNebulae,
    munitionsDerelict,
    backdrop: pickBackdropVariant(seed),
  };
}

/** Skybox backdrop variants; the server picks one per sector so every client renders the same one. */
export const BACKDROP_VARIANTS = ['black_hole', 'megastructure'];

/**
 * Deterministic backdrop variant for a sector seed. Uses its own hash, never the sector RNG stream,
 * so seeded asteroid / well / debris layouts are unchanged.
 * @param {number|string} seed
 * @returns {'black_hole'|'megastructure'}
 */
export function pickBackdropVariant(seed) {
  return BACKDROP_VARIANTS[hashStr(String(seed) + ':backdrop') % BACKDROP_VARIANTS.length];
}

function wellClearanceOf(pos, radius, wells) {
  let best = Infinity;
  for (const w of wells) {
    const need = (w.pullRadius ?? 1500) + radius + ASTEROID_WELL_SPAWN_MARGIN;
    const d = Math.hypot(pos.x - w.pos.x, pos.y - w.pos.y, (pos.z || 0) - (w.pos.z || 0));
    best = Math.min(best, d - need);
  }
  return best;
}

/**
 * Minimal-move relocation: push the asteroid radially out of the worst-offending well's pull zone
 * (xy plane, z kept) to clearance + 1 m; if that spot fails, sweep the same horizontal radius around the
 * well at +-10 deg steps. Deterministic, consumes no RNG. Returns true when the asteroid was moved.
 */
function tryMinimalWellPush(asteroids, i, wells, arenaRadius, spawnPoints = SHIP_SPAWN_POINTS) {
  const ast = asteroids[i];
  const radius = ast.radius;
  let well = null;
  let worst = Infinity;
  for (const w of wells) {
    const need = (w.pullRadius ?? 1500) + radius + ASTEROID_WELL_SPAWN_MARGIN;
    const d = Math.hypot(ast.pos.x - w.pos.x, ast.pos.y - w.pos.y, ast.pos.z - (w.pos.z || 0));
    if (d - need < worst) { worst = d - need; well = w; }
  }
  if (!well) return false;
  const need = (well.pullRadius ?? 1500) + radius + ASTEROID_WELL_SPAWN_MARGIN + 1;
  const dz = ast.pos.z - (well.pos.z || 0);
  if (Math.abs(dz) >= need) return false;
  const h = Math.sqrt(need * need - dz * dz);
  let bx = ast.pos.x - well.pos.x;
  let by = ast.pos.y - well.pos.y;
  if (Math.hypot(bx, by) < 1e-6) { bx = 1; by = 0; }
  const base = Math.atan2(by, bx);
  const passes = (c) => {
    if (wellClearanceOf(c, radius, wells) < 0) return false;
    const o = Math.hypot(c.x, c.y);
    if (o < 1237.5 || o > arenaRadius * 0.78) return false;
    if (asteroids.some((a, j) => j !== i && Math.hypot(c.x - a.pos.x, c.y - a.pos.y, c.z - a.pos.z) < a.radius + radius)) return false;
    return isClearOfSpawns(c, radius * 1.2, 0, spawnPoints);
  };
  const offsets = [0];
  for (let k = 1; k <= 18; k++) offsets.push(k * 10, -k * 10);
  for (const off of offsets) {
    const ang = base + (off * Math.PI) / 180;
    const cand = { x: well.pos.x + Math.cos(ang) * h, y: well.pos.y + Math.sin(ang) * h, z: ast.pos.z };
    if (!passes(cand)) continue;
    const dx = cand.x - ast.pos.x, dy = cand.y - ast.pos.y, dz2 = cand.z - ast.pos.z;
    for (const v of ast.vertices) { v.x += dx; v.y += dy; v.z += dz2; }
    ast.pos = cand;
    return true;
  }
  return false;
}

function relocateAsteroidsFromWells(asteroids, wells, seed, arenaRadius, stats, spawnPoints = SHIP_SPAWN_POINTS) {
  if (!wells || wells.length === 0) return;
  for (let i = 0; i < asteroids.length; i++) {
    const ast = asteroids[i];
    if (wellClearanceOf(ast.pos, ast.radius, wells) >= 0) continue;
    const prng = createPrng(hashStr(seed + ':asteroid_relocate_' + i));
    const radius = ast.radius;
    if (tryMinimalWellPush(asteroids, i, wells, arenaRadius, spawnPoints)) continue;
    if (stats) stats.fallbacks = (stats.fallbacks || 0) + 1;
    let best = null;
    let bestClear = -Infinity;
    const tryPass = (resampleZ) => {
      for (let attempt = 0; attempt < 200; attempt++) {
        const angle = prng() * Math.PI * 2;
        const dist = 1237.5 + prng() * (arenaRadius * 0.78 - 1237.5);
        const z = resampleZ ? (prng() * 2 - 1) * 1200 : ast.pos.z;
        const candidate = { x: Math.cos(angle) * dist, y: Math.sin(angle) * dist, z };
        const clear = wellClearanceOf(candidate, radius, wells);
        const overlaps = asteroids.some(
          (a, j) => j !== i && Math.hypot(candidate.x - a.pos.x, candidate.y - a.pos.y, candidate.z - a.pos.z) < a.radius + radius
        );
        if (!overlaps && isClearOfSpawns(candidate, radius * 1.2, 0, spawnPoints)) {
          if (clear >= 0) return candidate;
          if (clear > bestClear) { bestClear = clear; best = candidate; }
        }
      }
      return null;
    };
    const found = tryPass(false) || tryPass(true) || best;
    if (!found) continue;
    const dx = found.x - ast.pos.x;
    const dy = found.y - ast.pos.y;
    const dz = found.z - ast.pos.z;
    for (const v of ast.vertices) { v.x += dx; v.y += dy; v.z += dz; }
    ast.pos = found;
  }
}

/**
 * Updates Ion Nebulae: marks ships inside nebulae and fires periodic ion surges.
 * Each nebula's surge timer advances exactly once per call regardless of how many ships
 * are inside. When a surge fires, every ship inside loses ION_SURGE_SHIELD_DRAIN_FRACTION of
 * each shield quadrant (ShieldSystem.applyIonSurgeDrain) and has 1-2 Engineer grid tiles
 * rotated (grid.applyIonStormSurge).
 *
 * @param {Array<object>} nebulae - array of ion nebulae
 * @param {Array<object>} ships - array of ships
 * @param {number} dt - timestep in seconds
 * @param {function} [rng=Math.random]
 * @returns {Array<{ nebula: object, ships: Array<{ ship: object, drained: object|null, tiles: Array }> }>}
 *   surge records (empty when no nebula surged during this call)
 */
export function updateIonNebulae(nebulae = [], ships = [], dt = 1 / 60, rng = Math.random) {
  const surges = [];
  const insideByNebula = new Map(nebulae.map(neb => [neb, []]));

  for (const ship of ships) {
    ship.inNebula = false;
    ship.currentNebulaId = null;
    const sPos = ship.body?.pos || ship.pos;
    if (!sPos) continue;

    for (const neb of nebulae) {
      const dx = sPos.x - neb.pos.x;
      const dy = sPos.y - neb.pos.y;
      const dz = (sPos.z ?? 0) - (neb.pos.z ?? 0);
      const dist = Math.hypot(dx, dy, dz);
      if (dist <= neb.radius) {
        ship.inNebula = true;
        ship.currentNebulaId = neb.id ?? null;
        insideByNebula.get(neb).push(ship);
      }
    }
  }

  for (const neb of nebulae) {
    neb.surgeTimer = (neb.surgeTimer || 0) + dt;
    if (neb.surgeTimer < (neb.surgeInterval || ION_SURGE_INTERVAL_MIN_SEC)) continue;

    neb.surgeTimer = 0;
    neb.surgeCount = (neb.surgeCount || 0) + 1;
    neb.surgeInterval = rollIonSurgeInterval(neb.seed ?? 0, neb.id, neb.surgeCount);
    const record = { nebula: neb, ships: [] };
    for (const ship of insideByNebula.get(neb)) {
      const tiles = ship.grid?.applyIonStormSurge?.(rng) || [];
      const drained = ship.shields?.applyIonSurgeDrain?.(ION_SURGE_SHIELD_DRAIN_FRACTION) || null;
      record.ships.push({ ship, drained, tiles });
    }
    surges.push(record);
  }

  return surges;
}

/**
 * Surface gap between a ship's hull and the munitions derelict's hull, in metres.
 * Distance from the depot centre to the ship's hull axis (capsule axis for the
 * frigate/dreadnought, the centre for sphere hulls), minus the ship hull radius (capsule
 * radius, or length * 0.4 for sphere hulls, 0 for plain objects without hull info),
 * minus the depot's surface radius (DERELICT_HIT_RADIUS, 125), floored at 0.
 *
 * @param {object} ship - GameRoom ship (uses ship.body) or a plain { pos } object
 * @param {object} derelict - munitions derelict ({ pos })
 * @returns {number} gap in metres (Infinity when positions are missing)
 */
export function derelictResupplyGap(ship, derelict) {
  const body = ship?.body ?? ship;
  if (!body?.pos || !derelict?.pos) return Infinity;
  const dPos = { x: derelict.pos.x, y: derelict.pos.y, z: derelict.pos.z ?? 0 };
  const centreDist = distanceToShipAxis(body, dPos);
  let hullRadius = 0;
  if (isCapsuleHull(body)) {
    hullRadius = body.hull.shieldCapsule.radius;
  } else if (body.length > 0) {
    hullRadius = body.length * SPHERE_CONTACT_FACTOR;
  }
  return Math.max(0, centreDist - hullRadius - DERELICT_SURFACE_RADIUS);
}

/** True when the ship's magazine is at the resupply cap (maxMagazine + 6). */
function isMagazineFull(weapons) {
  if (typeof weapons?.magazine !== 'number' || typeof weapons?.maxMagazine !== 'number') return false;
  return weapons.magazine >= weapons.maxMagazine + RESUPPLY_MAGAZINE_OVERFILL;
}

/**
 * Updates Orbital Munitions Derelict:
 * Automatically resupplies +1 Torpedo per second (at any relative speed) to a ship whose hull
 * is within DERELICT_RESUPPLY_RANGE_M (150 m surface gap) with an online reactor.
 * Partial progress resets immediately if the ship leaves range, is destroyed, loses reactor power,
 * or reaches the magazine cap (maxMagazine + 6).
 * Sets ship.resupplyStatus each call (null when out of range, destroyed, or depot destroyed).
 *
 * @param {object} derelict - munitions derelict
 * @param {Array<object>} ships - array of ships
 * @param {number} dt - timestep in seconds
 * @returns {Array<object>} list of resupply events this tick
 */
export function updateMunitionsDerelict(derelict, ships = [], dt = 1 / 60) {
  const events = [];
  if (!derelict) return events;
  // A destroyed derelict neither drifts nor resupplies
  if (derelict.destroyed) {
    for (const ship of ships) {
      if (ship) ship.resupplyStatus = null;
    }
    return events;
  }

  // Move derelict drifting in 3D
  if (derelict.vel) {
    derelict.pos.x += (derelict.vel.x || 0) * dt;
    derelict.pos.y += (derelict.vel.y || 0) * dt;
    derelict.pos.z = (derelict.pos.z || 0) + (derelict.vel.z || 0) * dt;
  }

  const progressMap = (derelict.progressByShip ??= {});
  const range = derelict.resupplyRange ?? DERELICT_RESUPPLY_RANGE_M;
  const interval = derelict.resupplyInterval ?? DERELICT_RESUPPLY_INTERVAL_SEC;
  const EPS = 1e-9;

  for (const ship of ships) {
    if (!ship) continue;
    const shipId = ship.id || 'alpha';
    ship.resupplyStatus = null;
    const sPos = ship.body?.pos || ship.pos;
    const sVel = ship.body?.vel || ship.vel;
    if (!sPos) continue;

    const gap = derelictResupplyGap(ship, derelict);
    if (ship.destroyed || gap > range) {
      progressMap[shipId] = 0;
      continue;
    }

    const dvx = (sVel?.x || 0) - (derelict.vel?.x || 0);
    const dvy = (sVel?.y || 0) - (derelict.vel?.y || 0);
    const dvz = (sVel?.z || 0) - (derelict.vel?.z || 0);
    const relSpeed = Math.hypot(dvx, dvy, dvz);

    const powered = Boolean(
      ship.powerMap?.reactorOnline
        ?? ship.grid?.lastPowerMap?.reactorOnline
        ?? true
    );

    let state;
    let progress = 0;
    if (isMagazineFull(ship.weapons)) {
      state = 'full';
      progress = 0;
    } else if (!powered) {
      state = 'unpowered';
      progress = 0;
    } else {
      state = 'docking';
      progress = (progressMap[shipId] || 0) + dt;
      while (progress + EPS >= interval && !isMagazineFull(ship.weapons)) {
        const prevMag = ship.weapons?.magazine;
        if (ship.weapons && typeof ship.weapons.resupplyTorpedoes === 'function') {
          ship.weapons.resupplyTorpedoes(DERELICT_RESUPPLY_AMOUNT);
        }
        progress = Math.max(0, progress - interval);
        events.push({
          type: 'resupply_complete',
          shipId,
          amount: DERELICT_RESUPPLY_AMOUNT,
          magazine: ship.weapons?.magazine ?? null,
        });
        if (typeof prevMag === 'number' && ship.weapons?.magazine === prevMag) {
          break;
        }
      }
      if (isMagazineFull(ship.weapons)) {
        state = 'full';
        progress = 0;
      }
    }
    progressMap[shipId] = progress;

    ship.resupplyStatus = {
      state,
      progress: state === 'docking' ? Math.min(1, progress / interval) : 0,
      timeRemaining: state === 'docking' ? Math.max(0, interval - progress) : (state === 'unpowered' ? interval : 0),
      relSpeed,
      gap,
    };
  }

  return events;
}

/**
 * Creates ejected debris chunks when an asteroid takes chipping damage or is destroyed.
 * Matches existing debrisChunks schema:
 * { id, pos: { x, y, z }, vel: { x, y, z }, angle, omega, radius, mass, vertices }
 *
 * @param {object} asteroid - { id, pos, radius }
 * @param {object|null} impactPos - { x, y, [z] } point of impact
 * @param {number} count - number of chunks to spawn
 * @param {function} [rng=Math.random] - PRNG function
 * @returns {Array<object>} spawned debris chunks
 */
export function createAsteroidDebrisChunks(asteroid, impactPos, count, rng = Math.random, opts = {}) {
  const {
    radiusMin = 20,
    radiusMax = 44,
    speedMin = 35,
    speedMax = 120,
    inheritVel = null,
    ttlMin = ASTEROID_DEBRIS_TTL_SEC[0],
    ttlMax = ASTEROID_DEBRIS_TTL_SEC[1],
  } = opts || {};
  const chunks = [];
  if (!asteroid || count <= 0) return chunks;

  const astPos = asteroid.pos || { x: 0, y: 0, z: 0 };
  const astRadius = asteroid.radius || 100;
  const hasImpact = impactPos && typeof impactPos.x === 'number' && typeof impactPos.y === 'number';

  for (let i = 0; i < count; i++) {
    const chunkRadius = radiusMin + rng() * (radiusMax - radiusMin); // default (10 + rng() * 12) * 2.0 -> 20..44 m
    const mass = 200 + rng() * 250;      // 200..450

    let theta;
    if (hasImpact && count <= 2) {
      // Chipping debris: eject around impact normal
      const baseAngle = Math.atan2(impactPos.y - astPos.y, impactPos.x - astPos.x);
      theta = baseAngle + (rng() - 0.5) * 1.0;
    } else {
      // Full shatter or undirected: distribute around perimeter
      theta = (i / Math.max(1, count)) * Math.PI * 2 + (rng() - 0.5) * (Math.PI * 2 / Math.max(1, count) * 0.7);
    }

    const spawnDist = astRadius + chunkRadius + 2 + rng() * 6;
    const pos = {
      x: astPos.x + Math.cos(theta) * spawnDist,
      y: astPos.y + Math.sin(theta) * spawnDist,
      z: astPos.z ?? 0,
    };

    const speed = speedMin + rng() * (speedMax - speedMin); // default 35..120 m/s
    const vz = (rng() - 0.5) * (speed * 0.35);
    const vel = {
      x: Math.cos(theta) * speed + (inheritVel?.x || 0),
      y: Math.sin(theta) * speed + (inheritVel?.y || 0),
      z: vz + (inheritVel?.z || 0),
    };
    const ttl = ttlMin + rng() * (ttlMax - ttlMin);

    const angle = rng() * Math.PI * 2;
    const omega = (rng() - 0.5) * 3.0;

    chunks.push({
      id: `asteroid_chunk_${asteroid.id || 'ast'}_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
      pos,
      vel,
      angle,
      omega,
      radius: chunkRadius,
      mass,
      kind: 'rock',
      ttl,
      maxTtl: ttl,
      vertices: [
        { x: -chunkRadius, y: -chunkRadius },
        { x: chunkRadius, y: -chunkRadius },
        { x: chunkRadius, y: chunkRadius },
        { x: -chunkRadius, y: chunkRadius },
      ],
    });
  }

  return chunks;
}

function lerpRange(range, t) {
  return range[0] + (range[1] - range[0]) * t;
}

function randomUnit(rng) {
  const z = rng() * 2 - 1;
  const a = rng() * Math.PI * 2;
  const r = Math.sqrt(Math.max(0, 1 - z * z));
  return { x: r * Math.cos(a), y: r * Math.sin(a), z };
}

/**
 * Builds the medium fragment records for a destroyed asteroid. Fragments are exact
 * slices of the parent mesh (see public/js/asteroid-fracture.js) placed at the cell pivots.
 */
export function createAsteroidFragments(asteroid, { breakTime = 0, impactPos = null, rng = Math.random } = {}) {
  if (!asteroid) return [];
  const shapeSeed = asteroid.shapeSeed ?? hashStr(String(asteroid.id));
  const parentRadius = asteroid.radius || 100;
  const { cells } = computeFractureCells(shapeSeed, parentRadius);
  const rotM = asteroidRotationMatrix(shapeSeed, breakTime, asteroid.spinQ);
  const sq = asteroid.spinQ;
  const aPos = asteroid.pos || { x: 0, y: 0, z: 0 };
  const aVel = asteroid.vel || { x: 0, y: 0, z: 0 };
  const hasImpact = impactPos && typeof impactPos.x === 'number' && typeof impactPos.y === 'number';
  const frags = [];

  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    const offset = localThreeToPhysicsM(cell.pivotLocal, rotM);
    const pos = { x: aPos.x + offset.x, y: aPos.y + offset.y, z: (aPos.z || 0) + offset.z };
    const oLen = Math.hypot(offset.x, offset.y, offset.z);
    const dir = oLen > 1e-6
      ? { x: offset.x / oLen, y: offset.y / oLen, z: offset.z / oLen }
      : randomUnit(rng);

    const speed = lerpRange(FRAGMENT_BURST_SPEED, rng());
    // Random tangential jitter, perpendicular to dir
    let t = randomUnit(rng);
    const td = t.x * dir.x + t.y * dir.y + t.z * dir.z;
    t = { x: t.x - td * dir.x, y: t.y - td * dir.y, z: t.z - td * dir.z };
    const tl = Math.hypot(t.x, t.y, t.z) || 1;
    const jit = rng() * FRAGMENT_TANGENTIAL_JITTER;
    const vel = {
      x: dir.x * speed + (t.x / tl) * jit + (aVel.x || 0),
      y: dir.y * speed + (t.y / tl) * jit + (aVel.y || 0),
      z: dir.z * speed + (t.z / tl) * jit + (aVel.z || 0),
    };
    if (hasImpact) {
      const dx = pos.x - impactPos.x;
      const dy = pos.y - impactPos.y;
      const dz = pos.z - (impactPos.z ?? 0);
      const dl = Math.hypot(dx, dy, dz);
      const kick = rng() * FRAGMENT_IMPACT_KICK;
      if (dl > 1e-6) {
        vel.x += (dx / dl) * kick;
        vel.y += (dy / dl) * kick;
        vel.z += (dz / dl) * kick;
      }
    }

    const radius = Math.max(36, cell.boundRadius * 0.85);
    const hp = Math.round(radius * 2.5);
    frags.push({
      id: `${asteroid.id}_frag_${i}`,
      parentId: asteroid.id,
      cellIndex: i,
      cellCount: cells.length,
      shapeSeed,
      parentRadius: asteroid.radius,
      pos,
      vel,
      radius,
      mass: ASTEROID_DENSITY * radius * radius * radius,
      hp,
      maxHp: hp,
      destroyed: false,
      spinAxis: randomUnit(rng),
      spinRate: lerpRange(FRAGMENT_SPIN_RATE, rng()),
      breakTime,
      age: 0,
      tier: 'medium',
      isDebris: true,
      ...(sq ? { parentSpinQ: { x: sq.x, y: sq.y, z: sq.z, w: sq.w } } : {}),
    });
  }
  return frags;
}

/**
 * Integrates asteroid fragments in place: drift, soft drag toward a residual speed,
 * gravity (same as dynamic debris), aging. Destroyed or out-of-arena fragments are removed.
 *
 * @returns {string[]} ids of removed fragments
 */
export function updateAsteroidFragments(fragments, dt, wells = [], arenaRadius = ARENA_RADIUS) {
  const removed = [];
  if (!Array.isArray(fragments)) return removed;
  const decay = Math.exp(-FRAGMENT_DRIFT_DRAG * dt);
  for (let i = fragments.length - 1; i >= 0; i--) {
    const f = fragments[i];
    if (!f || f.destroyed) {
      if (f) removed.push(f.id);
      fragments.splice(i, 1);
      continue;
    }
    f.pos.x += f.vel.x * dt;
    f.pos.y += f.vel.y * dt;
    f.pos.z = (f.pos.z || 0) + (f.vel.z || 0) * dt;
    if (wells && wells.length > 0) applyGravity(f, wells, dt);

    const speed = Math.hypot(f.vel.x, f.vel.y, f.vel.z || 0);
    if (!f.wormholeEjected && speed > FRAGMENT_RESIDUAL_SPEED) {
      const target = Math.max(FRAGMENT_RESIDUAL_SPEED, speed * decay);
      const k = target / speed;
      f.vel.x *= k;
      f.vel.y *= k;
      f.vel.z = (f.vel.z || 0) * k;
    }
    f.age = (f.age || 0) + dt;

    if (Math.hypot(f.pos.x, f.pos.y, f.pos.z || 0) > arenaRadius) {
      removed.push(f.id);
      fragments.splice(i, 1);
    }
  }
  return removed;
}

const _asteroidSyncedPos = new WeakMap();

function syncAsteroidVertices(ast) {
  let last = _asteroidSyncedPos.get(ast);
  if (!last) {
    _asteroidSyncedPos.set(ast, { x: ast.pos.x, y: ast.pos.y, z: ast.pos.z || 0 });
    return;
  }
  const dx = ast.pos.x - last.x;
  const dy = ast.pos.y - last.y;
  const dz = (ast.pos.z || 0) - last.z;
  if (dx === 0 && dy === 0 && dz === 0) return;
  if (Array.isArray(ast.vertices)) {
    for (const v of ast.vertices) { v.x += dx; v.y += dy; v.z = (v.z || 0) + dz; }
  }
  last.x = ast.pos.x; last.y = ast.pos.y; last.z = ast.pos.z || 0;
}

export const ROCK_SLEEP_SPEED = 0.3;
export const ROCK_SLEEP_ANG_SPEED = 0.02;

/**
 * Integrates awake intact asteroids (PLAN.md A6/A12): drift, gravity restricted to each well's
 * pull radius (full inside 0.7R, smoothstep taper to 0 at R), spinQ integration, arena removal.
 * Sleeping asteroids are left untouched. Vertices follow any position change.
 * @returns {string[]} ids of asteroids marked destroyed (out_of_bounds)
 */
export function updateAsteroidBodies(asteroids, dt, wells = [], arenaRadius = ARENA_RADIUS) {
  const removed = [];
  if (!Array.isArray(asteroids)) return removed;
  for (let i = 0; i < asteroids.length; i++) {
    const ast = asteroids[i];
    if (!ast || ast.destroyed) continue;
    syncAsteroidVertices(ast);
    if (!ast.awake) continue;
    const vel = ast.vel;
    if (!vel) continue;
    ast.pos.x += vel.x * dt;
    ast.pos.y += vel.y * dt;
    ast.pos.z = (ast.pos.z || 0) + (vel.z || 0) * dt;
    let wellAccel = 0;
    if (wells) {
      for (let w = 0; w < wells.length; w++) {
        const well = wells[w];
        const wp = well.pos || well;
        const rx = (wp.x ?? 0) - ast.pos.x;
        const ry = (wp.y ?? 0) - ast.pos.y;
        const rz = (wp.z ?? 0) - ast.pos.z;
        const distSq = rx * rx + ry * ry + rz * rz;
        const R = well.pullRadius ?? 1500;
        const d = Math.sqrt(distSq);
        if (d >= R) continue;
        let k = 1;
        if (d > 0.7 * R) {
          const s = (d - 0.7 * R) / (0.3 * R);
          k = 1 - s * s * (3 - 2 * s);
        }
        const eps = well.epsilon ?? 62.5;
        const f = k * (GRAVITY_G * (well.mass ?? 1000.0)) / Math.pow(distSq + eps * eps, 1.5);
        wellAccel += f * d;
        vel.x += f * rx * dt;
        vel.y += f * ry * dt;
        vel.z = (vel.z || 0) + f * rz * dt;
      }
    }
    const av = ast.angVel;
    if (av && (av.x || av.y || av.z)) ast.spinQ = integrateSpinQuat(ast.spinQ, av, dt);
    syncAsteroidVertices(ast);
    if (Math.hypot(ast.pos.x, ast.pos.y, ast.pos.z || 0) > arenaRadius) {
      ast.destroyed = true;
      ast.destroyCause = 'out_of_bounds';
      removed.push(ast.id);
      continue;
    }
    const speed = Math.hypot(vel.x, vel.y, vel.z || 0);
    const angSpeed = av ? Math.hypot(av.x || 0, av.y || 0, av.z || 0) : 0;
    if (speed < ROCK_SLEEP_SPEED && angSpeed < ROCK_SLEEP_ANG_SPEED && wellAccel < 0.05) {
      ast._sleepTimer = (ast._sleepTimer || 0) + dt;
      if (ast._sleepTimer >= 0.5) {
        ast.awake = false;
        ast._sleepTimer = 0;
        vel.x = 0;
        vel.y = 0;
        vel.z = 0;
        if (av) {
          av.x = 0;
          av.y = 0;
          av.z = 0;
        }
      }
    } else {
      ast._sleepTimer = 0;
    }
  }
  return removed;
}

/**
 * Ages dynamic debris with a numeric ttl and removes expired chunks in place.
 * @returns {number} count removed
 */
export function ageDynamicDebris(chunks, dt) {
  if (!Array.isArray(chunks)) return 0;
  let removed = 0;
  for (let i = chunks.length - 1; i >= 0; i--) {
    const c = chunks[i];
    if (!c || typeof c.ttl !== 'number') continue;
    c.ttl -= dt;
    if (c.ttl <= 0) {
      chunks.splice(i, 1);
      removed++;
    }
  }
  return removed;
}
