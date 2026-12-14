/**
 * BROADSIDE HYPERION — Authoritative 60Hz Game Room Simulation
 *
 * Implements authoritative game lifecycle (lobby -> playing -> gameover),
 * team & station management (instant hot-swapping), drydock configuration,
 * 60Hz simulation step with 5x slow-motion time dilation on killing blow,
 * AI Auto-Crew takeover for unmanned stations, rigid-body physics integration,
 * projectile ballistics, hazard updates, and snapshot serialization.
 */

import { RigidBody } from '../physics/rigid-body.js';
import { computeAutoDodgeCommand } from '../physics/auto-dodge.js';
import { isCapsuleHull, shipHitNormal, shipPointHit, shipContactWith, shipShipContact } from '../physics/hull-shape.js';
import { ConduitGrid, REACTOR_MELTDOWN_SEC } from '../systems/conduit-grid.js';
import { createMatchGridLayout } from '../systems/grid-generator.js';
import { hashStr } from '../../public/js/asteroid-fracture.js';
import { DroneManager } from '../systems/drones.js';
import {
  HULL_CLASSES,
  MAX_PITCH_RAD,
  ARENA_RADIUS,
  SHIP_PACING_SCALE,
  MAX_SPIN_RATE,
  DAMPENING_FIELD_WIDTH,
  DAMPENING_FIELD_MAX_RATE,
  SHIP_EXPLOSION_SPECS,
  RCS_THRUSTER_KEYS,
  resolveArenaPreset,
  clampAngularVelocity,
  computeDampeningFieldStrength,
} from '../physics/constants.js';
import {
  WeaponSystem,
  applyRailgunImpact,
  applyTorpedoImpact,
  applyLocalRcsDamage,
  calculateLeadTarget,
  damageAsteroid,
  damageAsteroidFragment,
  applyRocheTidalShatter,
  applyShipExplosionBlast,
  applyDerelictExplosionBlast,
  damageDerelict,
  DERELICT_HIT_RADIUS,
  DERELICT_EXPLOSION_SPEC,
  TORPEDO_MUZZLE_SPEED,
  LASER_MUZZLE_SPEED,
} from '../combat/weapons.js';
import {
  isWeaponAllowedForTarget,
  getWeaponRangeState,
  getFlakRangeState,
  isPosInNebula,
  computeTargetLeadAim,
  makeTargetKey,
  collectTargetOccluders,
  findTargetOccluder,
  TARGET_OCCLUSION_LOSS_SEC,
} from '../../public/js/gunnery-targeting.js';
import { ShieldSystem } from '../combat/shields.js';
import {
  generateSector,
  computeSpawnFormation,
  updateIonNebulae,
  updateMunitionsDerelict,
  updateAsteroidFragments,
  updateAsteroidBodies,
  ageDynamicDebris,
  DYNAMIC_DEBRIS_MAX,
  ION_SCRAMBLE_ALERT_SEC,
  SHIP_SPAWN_POINTS,
  SHIP_SPAWN_ANGLES,
} from '../world/sector-generator.js';
import { resolveImpulse, apply3DRotationalImpulse, getBodyAngularVelocityWorld } from '../physics/collisions.js';
import { applyGravity } from '../physics/gravity.js';
import {
  ensureAsteroidBody,
  applyImpulseToAsteroid,
  collideRocks,
  ROCK_FRICTION,
  TORPEDO_ASTEROID_MASS,
} from '../physics/rock-collisions.js';
import { runAICrewForShip, selectRaiderTarget } from './ai-crew.js';
import {
  createHyperspaceState,
  getHyperspaceRestrictions,
  updateHyperspaceState,
  beginIonSurgeReboot,
  getHyperspaceRebootDurations,
  shipHasHyperspace,
  HYPERSPACE_JUMP_DURATION,
  HYPERSPACE_REBOOT_STAGE1_SEC,
  HYPERSPACE_REBOOT_TOTAL_SEC,
} from '../systems/hyperspace.js';
import {
  createWormholeState,
  isShipIntangible,
  applyWormholeRestrictions,
  findWormholeEntry,
  beginWormholeTransit,
  updateWormholeState,
  completeWormholeTransit,
  findDebrisWormholeEntry,
  beginDebrisWormholeTransit,
  completeDebrisWormholeTransit,
  DEBRIS_WORMHOLE_MAX_TRANSITS,
  WORMHOLE_REENTRY_COOLDOWN_SEC,
} from '../systems/wormhole.js';

import {
  createWaveRaidState,
  damageOutpost,
  stepOutpostDocking,
  serializeWaveRaid,
  createObjectiveTargetProxy,
  WAVE_DEFINITIONS,
  WAVE_INTERMISSION_SEC,
} from '../systems/wave-raid.js';
import {
  KM_CONFIG,
  createCivilianTransport,
  createKmState,
  stepKmTransfers,
  stepKmWaves,
  damageTransport,
  recordHostileDestroyed,
  markHeroDestroyed,
  withdrawHero,
  stepRocinanteWithdrawal,
  evaluateKmEnd,
  serializeKm,
  serializeTransport,
} from '../systems/kobayashi-maru.js';
import {
  createCrisisManager,
  stepCrisisManager,
  serializeCrisis,
} from '../systems/sector-crises.js';
import {
  createBridgeComboState,
  armComboStep,
  stepBridgeCombos,
  serializeBridgeCombos,
  isComboAvailableForHull,
  canArmSpinalWeapons,
} from '../systems/bridge-combos.js';
import {
  ALLIANCES,
  ALLIANCE_IDS,
  getModeAlliances,
  MAX_SHIPS_TOTAL,
  MAX_SHIPS_PER_ALLIANCE,
} from '../../shared/alliances/alliance-registry.js';
import { isValidHull, isValidModule } from '../../public/js/drydock-catalog.js';
import { canonicalHullKey, seedHullKey } from '../../shared/hulls/hull-registry.js';
import { markWireImmutable, attachShipWireExtras } from './snapshot-delta.js';

export const MATCH_MODES = Object.freeze(['1v1', '2v2', '3v3', '1v1v1', '2v2v2', 'ffa', 'coop', 'wave_raid', 'kobayashi_maru']);

const DRYDOCK_MODE_CATEGORY_MAP = Object.freeze({
  teams: '1v1',
  ffa: 'ffa',
  kobayashi_maru: 'kobayashi_maru',
});

/** Three-alliance team modes: ships per alliance. */
const THREE_ALLIANCE_SIZES = { '1v1v1': 1, '2v2v2': 2 };

// Default ship names come from the alliance registry. `<alliance>` and `<alliance>_1` are the first
// name, `<alliance>_2` the second, `<alliance>_3` the third (same strings as the old literal table).
const DEFAULT_SHIP_NAMES = (() => {
  const out = {};
  for (const id of ALLIANCE_IDS) {
    const names = ALLIANCES[id].names;
    out[id] = names[0];
    for (let i = 1; i <= names.length; i++) out[`${id}_${i}`] = names[i - 1];
  }
  return out;
})();

export const VESSEL_NAME_MAX_LENGTH = 24;

/**
 * Sanitizes a user-supplied vessel name:
 * strips ASCII control characters, collapses whitespace runs, trims, and caps at 24 chars.
 */
export function sanitizeVesselName(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\x00-\x1F\x7F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, VESSEL_NAME_MAX_LENGTH)
    .trim();
}

export function resolveMatchConfig(mode = '1v1', shipCount = null) {
  const m = MATCH_MODES.includes(mode) ? mode : '1v1';
  if (m === '1v1') {
    return {
      matchMode: '1v1',
      shipOrder: ['alpha', 'omega'],
      alliances: { alpha: 'alpha', omega: 'omega' },
      names: { alpha: 'UNS HYPERION', omega: 'KRS VANGUARD' },
    };
  }
  if (m === '2v2') {
    return {
      matchMode: '2v2',
      shipOrder: ['alpha_1', 'alpha_2', 'omega_1', 'omega_2'],
      alliances: { alpha_1: 'alpha', alpha_2: 'alpha', omega_1: 'omega', omega_2: 'omega' },
      names: {
        alpha_1: DEFAULT_SHIP_NAMES.alpha_1,
        alpha_2: DEFAULT_SHIP_NAMES.alpha_2,
        omega_1: DEFAULT_SHIP_NAMES.omega_1,
        omega_2: DEFAULT_SHIP_NAMES.omega_2,
      },
    };
  }
  if (m === '3v3') {
    return {
      matchMode: '3v3',
      shipOrder: ['alpha_1', 'alpha_2', 'alpha_3', 'omega_1', 'omega_2', 'omega_3'],
      alliances: {
        alpha_1: 'alpha', alpha_2: 'alpha', alpha_3: 'alpha',
        omega_1: 'omega', omega_2: 'omega', omega_3: 'omega',
      },
      names: {
        alpha_1: DEFAULT_SHIP_NAMES.alpha_1,
        alpha_2: DEFAULT_SHIP_NAMES.alpha_2,
        alpha_3: DEFAULT_SHIP_NAMES.alpha_3,
        omega_1: DEFAULT_SHIP_NAMES.omega_1,
        omega_2: DEFAULT_SHIP_NAMES.omega_2,
        omega_3: DEFAULT_SHIP_NAMES.omega_3,
      },
    };
  }
  if (THREE_ALLIANCE_SIZES[m]) {
    // D16: ids alpha, omega, sigma, alpha_2, ...; order interleaves the alliances.
    const per = THREE_ALLIANCE_SIZES[m];
    const shipOrder = [];
    const alliances = {};
    const names = {};
    for (let i = 1; i <= per; i++) {
      for (const al of ALLIANCE_IDS) {
        const id = i === 1 ? al : `${al}_${i}`;
        shipOrder.push(id);
        alliances[id] = al;
        names[id] = DEFAULT_SHIP_NAMES[id];
      }
    }
    return { matchMode: m, shipOrder, alliances, names };
  }
  if (m === 'kobayashi_maru') {
    const heroCount = Math.max(1, Math.min(3, (shipCount ?? 1) | 0));
    const shipOrder = [];
    const alliances = {};
    const names = {};
    for (let i = 1; i <= heroCount; i++) {
      const id = i === 1 ? 'alpha' : `alpha_${i}`;
      shipOrder.push(id);
      alliances[id] = 'alpha';
      names[id] = DEFAULT_SHIP_NAMES[id];
    }
    return { matchMode: 'kobayashi_maru', shipOrder, alliances, names };
  }
  if (m === 'wave_raid') {
    const alphaCount = Math.max(1, Math.min(3, (shipCount ?? 2) | 0));
    const shipOrder = [];
    const alliances = {};
    const names = {};
    for (let i = 1; i <= alphaCount; i++) {
      const id = `alpha_${i}`;
      shipOrder.push(id);
      alliances[id] = 'alpha';
      names[id] = DEFAULT_SHIP_NAMES[id] || `UNS WING-${i}`;
    }
    return { matchMode: 'wave_raid', shipOrder, alliances, names };
  }
  if (m === 'coop') {
    const count = Math.max(2, Math.min(6, (shipCount ?? 4) | 0));
    const alphaCount = Math.max(1, Math.min(3, Math.floor(count / 2)));
    const omegaCount = count - alphaCount;
    const shipOrder = [];
    const alliances = {};
    const names = {};
    for (let i = 1; i <= alphaCount; i++) {
      const id = `alpha_${i}`;
      shipOrder.push(id);
      alliances[id] = 'alpha';
      names[id] = DEFAULT_SHIP_NAMES[id] || `UNS WING-${i}`;
    }
    for (let i = 1; i <= omegaCount; i++) {
      const id = `omega_${i}`;
      shipOrder.push(id);
      alliances[id] = 'omega';
      names[id] = DEFAULT_SHIP_NAMES[id] || `KRS RAIDER-${i}`;
    }
    return { matchMode: 'coop', shipOrder, alliances, names };
  }
  // 'ffa'
  const count = Math.max(2, Math.min(6, (shipCount ?? 4) | 0));
  const shipOrder = [];
  const alliances = {};
  const names = {};
  for (let i = 1; i <= count; i++) {
    const id = `ship_${i}`;
    shipOrder.push(id);
    alliances[id] = id;
    names[id] = `VANGUARD-${i}`;
  }
  return { matchMode: 'ffa', shipOrder, alliances, names };
}

const gridR1 = (v) => (typeof v === 'number' ? Math.round(v * 10) / 10 : v);
const gridR3 = (v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v);

const STRIPPED_POWERMAP_SET_KEYS = new Set(['powerSideReached', 'coolantSideReached']);
const STRIPPED_POWERMAP_PATH_KEYS = new Set([
  'powerPaths',
  'coolantPaths',
  'reactorCoolantPath',
  'reactorCoolantPaths',
]);

function serializeKeyValue(val) {
  if (val === null) return 'null';
  const t = typeof val;
  if (t !== 'object') return `${t[0]}:${val}`;
  if (Array.isArray(val)) {
    let s = '[';
    for (let i = 0; i < val.length; i++) {
      if (i > 0) s += ',';
      s += serializeKeyValue(val[i]);
    }
    return s + ']';
  }
  const keys = Object.keys(val);
  let s = '{';
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (i > 0) s += ',';
    s += `${k}:${serializeKeyValue(val[k])}`;
  }
  return s + '}';
}

export function powerMapWireKey(pm) {
  if (!pm || typeof pm !== 'object') return '';
  const keys = Object.keys(pm);
  let out = '';
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (STRIPPED_POWERMAP_SET_KEYS.has(k) || STRIPPED_POWERMAP_PATH_KEYS.has(k)) continue;
    out += `${k}=${serializeKeyValue(pm[k])}|`;
  }
  return out;
}

const staticGridWireNoChargeCache = new WeakMap();
const staticCapacitorStatesCache = new WeakMap();
const staticPowerMapWireFullCache = new WeakMap();
const staticPowerMapWireNoPathsCache = new WeakMap();

/**
 * Cache key for the wire form of a conduit grid, derived from LIVE state on every
 * call (tests and systems mutate tiles directly). Covers every variable field that
 * ConduitGrid.serialize() emits: hullClass, boostedSystems and per-tile fields.
 * rows/cols/reactorPos/coolantPos/externalSystems are constant; lastPowerMap is not sent.
 * Rounded fields use the same rounding as the wire copy.
 */
export function gridWireKey(grid) {
  let key = `${grid.rows || 10}x${grid.cols || 14}|${grid.isDualGrid ? 1 : 0}|${grid.hullClass}|${Array.from(grid.boostedSystems).join(',')}|${Array.from(grid.disabledSystems || []).join(',')}`;
  const tiles = grid.tiles;
  for (let r = 0; r < tiles.length; r++) {
    const row = tiles[r];
    for (let c = 0; c < row.length; c++) {
      const t = row[c];
      key += `;${t.type}|${t.orientation}|${t.status}|${gridR1(t.empTimer)}|${gridR3(t.allocatedPower)}|${t.powerFlow ? 1 : 0}|${t.coolantFlow ? 1 : 0}|${gridR1(t.charge)}|${t.maxCharge}|${t.discharging ? 1 : 0}|${gridR1(t.dischargeTimer)}`;
    }
  }
  return key;
}

/**
 * Cache key for the WebSocket wire form of a conduit grid that omits live capacitor
 * `charge` and `dischargeTimer` (so continuous capacitor charging does not bust the
 * 231-tile grid cache over WebSockets).
 */
export function gridWireKeyNoCharge(grid) {
  let key = `${grid.rows || 10}x${grid.cols || 14}|${grid.isDualGrid ? 1 : 0}|${grid.hullClass}|${Array.from(grid.boostedSystems).join(',')}|${Array.from(grid.disabledSystems || []).join(',')}`;
  const tiles = grid.tiles;
  for (let r = 0; r < tiles.length; r++) {
    const row = tiles[r];
    for (let c = 0; c < row.length; c++) {
      const t = row[c];
      key += `;${t.type}|${t.orientation}|${t.status}|${gridR1(t.empTimer)}|${gridR3(t.allocatedPower)}|${t.powerFlow ? 1 : 0}|${t.coolantFlow ? 1 : 0}|${t.maxCharge}|${t.discharging ? 1 : 0}`;
    }
  }
  return key;
}

export const REPLAY_MAX_FRAMES = 180; // (~6.0s at 30Hz)
export const REPLAY_FPS = 30;
export const REPLAY_TOTAL_PASSES = 2;
export const STATION_REQUEST_TIMEOUT_MS = 15000; // occupant has 15s to answer a takeover request
export const DELAYED_FIRE_MAX_SEC = 6.0; // max real-time wait for shots fired by a destroyed ship
export const REPLAY_DELAYED_FIRE_EXTRA_FRAMES = Math.ceil(DELAYED_FIRE_MAX_SEC * REPLAY_FPS) + 90;
export const RCS_FACILITY_REPAIR_MULT = 2.0;
export const REPLAY_EVENT_TYPES = new Set([
  'laser_fired',
  'railgun_fired',
  'torpedo_launched',
  'flak_burst',
  'laser_hit',
  'railgun_hit',
  'torpedo_hit',
  'asteroid_hit',
  'asteroid_destroyed',
  'asteroid_fragment_hit',
  'asteroid_fragment_destroyed',
  'collision',
  'killing_blow',
  'reactor_exploded',
  'ship_explosion',
  'ship_explosion_hit',
  'hyperspace_enter',
  'hyperspace_exit',
  'hyperspace_reboot_stage1',
  'hyperspace_reboot_complete',
  'wormhole_enter',
  'wormhole_exit',
  'debris_wormhole_enter',
  'debris_wormhole_exit',
  'ion_surge',
  'derelict_hit',
  'derelict_destroyed',
  'derelict_explosion_hit',
  'system_failed',
  'hull_scrape',
]);

function computeContactTangentVelocity(bodyA, bodyB, contactPoint, normal) {
  const cz = contactPoint?.z ?? 0;
  const rA = {
    x: (contactPoint?.x ?? 0) - (bodyA?.pos?.x ?? 0),
    y: (contactPoint?.y ?? 0) - (bodyA?.pos?.y ?? 0),
    z: cz - (bodyA?.pos?.z ?? 0),
  };
  const rB = {
    x: (contactPoint?.x ?? 0) - (bodyB?.pos?.x ?? 0),
    y: (contactPoint?.y ?? 0) - (bodyB?.pos?.y ?? 0),
    z: cz - (bodyB?.pos?.z ?? 0),
  };
  const wA = getBodyAngularVelocityWorld(bodyA);
  const wB = getBodyAngularVelocityWorld(bodyB);
  const uAx = (bodyA?.vel?.x || 0) + (wA.y * rA.z - wA.z * rA.y);
  const uAy = (bodyA?.vel?.y || 0) + (wA.z * rA.x - wA.x * rA.z);
  const uAz = (bodyA?.vel?.z || 0) + (wA.x * rA.y - wA.y * rA.x);
  const uBx = (bodyB?.vel?.x || 0) + (wB.y * rB.z - wB.z * rB.y);
  const uBy = (bodyB?.vel?.y || 0) + (wB.z * rB.x - wB.x * rB.z);
  const uBz = (bodyB?.vel?.z || 0) + (wB.x * rB.y - wB.y * rB.x);
  const wx = uAx - uBx;
  const wy = uAy - uBy;
  const wz = uAz - uBz;
  const nx = normal?.x || 0;
  const ny = normal?.y || 0;
  const nz = normal?.z || 0;
  const wn = wx * nx + wy * ny + wz * nz;
  const vtx = wx - wn * nx;
  const vty = wy - wn * ny;
  const vtz = wz - wn * nz;
  const vtMag = Math.hypot(vtx, vty, vtz);
  const vtDir = vtMag > 1e-6
    ? { x: vtx / vtMag, y: vty / vtMag, z: vtz / vtMag }
    : { x: 0, y: 0, z: 0 };
  return { vtMag, vtDir };
}

const round2 = (n) => Math.round((n || 0) * 100) / 100;
const roundVec2 = (v) => ({ x: round2(v?.x), y: round2(v?.y), z: round2(v?.z) });

const roundN = (n, d) => {
  const m = 10 ** d;
  return Math.round((Number(n) || 0) * m) / m;
};
const roundQuat = (q) => (Array.isArray(q) ? q.map((n) => roundN(n, 4)) : { x: roundN(q.x, 4), y: roundN(q.y, 4), z: roundN(q.z, 4), w: roundN(q.w, 4) });
const roundPos = (v, d = 1) => ({ x: roundN(v?.x, d), y: roundN(v?.y, d), z: roundN(v?.z, d) });
/** roundN that leaves undefined/null untouched (wire keys that may be absent stay absent). */
const roundOpt = (n, d) => (n === undefined || n === null ? n : roundN(n, d));
/** Rounds obj[key] in place when it is a number. Only for fresh copies, never live state. */
const roundField = (obj, key, d) => {
  if (obj && typeof obj[key] === 'number') obj[key] = roundN(obj[key], d);
  return obj;
};

/** Rounds `n` to the nearest multiple of `step` (leaves non-numbers untouched). */
const roundStep = (n, step) => {
  if (typeof n !== 'number' || !Number.isFinite(n)) return n;
  const inv = Math.round(1 / step);
  return Math.abs(inv * step - 1) < 1e-9 ? Math.round(n * inv) / inv : Math.round(n / step) * step;
};

/**
 * Railgun charge fraction to 3 dp, floored so a value just below 1 never serializes as 1
 * (the client treats chargeProgress >= 1.0 as "charged").
 */
const floorProgress = (n) => (typeof n === 'number' ? Math.floor(n * 1000) / 1000 : n);

/**
 * Wire form of a projectile (live snapshot and replay frame share this so they match).
 * Precision: positions/velocities 1 dp, aim angles 4 dp, lifetime 2 dp.
 */
function serializeProjectile(p) {
  return {
    id: p.id,
    type: p.type,
    torpedoType: p.torpedoType,
    shooterId: p.shooterId,
    pos: roundPos(p.pos, 1),
    vel: roundPos(p.vel, 1),
    aimAngle: roundOpt(p.aimAngle, 4),
    aimPitch: roundN(p.aimPitch || 0, 4),
    radius: p.radius,
    lifetime: roundOpt(p.lifetime, 2),
    ...(p.mainGun ? { mainGun: true } : {}),
    ...(p.turretId ? { turretId: p.turretId } : {}),
  };
}

/**
 * Compact wire form of a medium asteroid fragment. Only fields the client reads
 * (renderer fragment meshes, 2D fallback, minimap, dust) are sent; vel/hp/parent data stay server-side.
 */
function serializeAsteroidFragment(f) {
  const out = {
    id: f.id,
    shapeSeed: f.shapeSeed,
    parentRadius: f.parentRadius,
    cellIndex: f.cellIndex,
    pos: roundPos(f.pos, 1),
    radius: roundN(f.radius, 1),
    spinAxis: roundPos(f.spinAxis, 3),
    spinRate: roundN(f.spinRate, 3),
    breakTime: roundN(f.breakTime, 3),
    age: roundN(f.age, 3),
  };
  if (f.parentSpinQ) out.parentSpinQ = roundQuat(f.parentSpinQ);
  if (f.destroyed) out.destroyed = true;
  return out;
}

/**
 * Compact wire form of a dynamic debris chunk. Rock bits drop vertices/vel/mass (the renderer
 * builds its own displaced mesh); other chunks are passed through unchanged.
 */
function serializeDebrisChunk(c) {
  if (c?.kind !== 'rock') {
    // Debris-field and other non-rock chunks: clients read only id, pos, radius and angle.
    const out = {
      id: c.id,
      pos: roundPos(c.pos, 1),
      radius: roundN(c.radius, 1),
      angle: roundN(c.angle, 2),
    };
    if (c.kind) out.kind = c.kind;
    return out;
  }
  return {
    id: c.id,
    kind: c.kind,
    pos: roundPos(c.pos, 1),
    radius: roundN(c.radius, 1),
    angle: roundN(c.angle, 3),
    omega: roundN(c.omega, 3),
    ttl: roundN(c.ttl, 2),
    maxTtl: roundN(c.maxTtl, 2),
  };
}

/** Replay-frame debris: minimal fields for rendering a chunk at a moment in time. */
function serializeReplayDebris(c) {
  return {
    id: c.id,
    kind: c.kind,
    pos: roundPos(c.pos, 1),
    radius: roundN(c.radius, 1),
    angle: roundN(c.angle, 2),
    omega: roundN(c.omega, 2),
    ttl: c.ttl === undefined ? undefined : roundN(c.ttl, 2),
    maxTtl: c.maxTtl === undefined ? undefined : roundN(c.maxTtl, 2),
  };
}

/** Metres an awake asteroid may drift from its wire anchor before `sector.asteroids` is re-anchored. */
const ASTEROID_WIRE_ANCHOR_REFRESH_M = 50;

/**
 * Wire form of an asteroid: destroyed ones drop vertices/hp (kept: shapeSeed + ore so replay can restore them).
 * Awake asteroids are sent at a STABLE anchor (pos/vertices/spinQ) so the heavy `sector.asteroids` path
 * rarely changes; their live pos/spinQ travel in the small `sector.asteroidMotion` list (see serializeAsteroidMotion).
 * `anchors` is a room-level WeakMap keyed by the asteroid object (never stored on the record).
 */
function serializeAsteroid(a, anchors) {
  if (!a) return a;
  if (a.destroyed) {
    const dead = {
      id: a.id,
      shapeSeed: a.shapeSeed,
      pos: a.pos,
      radius: a.radius,
      oreVeins: a.oreVeins,
      maxHp: a.maxHp,
      destroyed: true,
    };
    if (a.spinQ) dead.spinQ = roundQuat(a.spinQ);
    return dead;
  }
  // Server-only rigid-body fields never go on the wire (added lazily, even to sleeping asteroids).
  // spinQ is stripped too: an awake asteroid's wire spinQ comes only from its stable anchor below
  // (the live value changes every tick and travels in sector.asteroidMotion instead).
  const { vel, angVel, mass, inertia, awake, spinQ: liveSpinQ, ...wire } = a;
  if (!awake && liveSpinQ) wire.spinQ = roundQuat(liveSpinQ);
  if (awake) {
    let anchor = anchors ? anchors.get(a) : null;
    if (anchor) {
      const dx = a.pos.x - anchor.pos.x;
      const dy = a.pos.y - anchor.pos.y;
      const dz = (a.pos.z || 0) - (anchor.pos.z || 0);
      if (Math.hypot(dx, dy, dz) > ASTEROID_WIRE_ANCHOR_REFRESH_M) anchor = null;
    }
    if (!anchor) {
      anchor = {
        pos: roundPos(a.pos, 1),
        vertices: Array.isArray(a.vertices) ? a.vertices.map((v) => roundPos(v, 1)) : undefined,
        spinQ: a.spinQ ? roundQuat(a.spinQ) : undefined,
      };
      if (anchors) anchors.set(a, anchor);
    }
    wire.pos = anchor.pos;
    if (anchor.vertices) wire.vertices = anchor.vertices;
    if (anchor.spinQ) wire.spinQ = anchor.spinQ;
  }
  return wire;
}

/** Live motion of an awake, intact asteroid: `{ id, pos (0.1 m), spinQ (4 dp) }`. */
function serializeAsteroidMotion(a) {
  const m = { id: a.id, pos: roundPos(a.pos, 1) };
  if (a.spinQ) m.spinQ = roundQuat(a.spinQ);
  return m;
}

/** Wire form of a debris field: ring position/size only (its chunks are already in sector.debrisChunks). */
function serializeDebrisField(f) {
  return { id: f.id, pos: f.pos, radius: f.radius };
}

export class GameRoom {
  /**
   * @param {object} [options={}]
   * @param {string} [options.id='room_default']
   * @param {number} [options.seed=12345]
   * @param {boolean} [options.aiEnabled=true]
   */
  constructor(options = {}) {
    this.id = options.id || 'room_default';
    this._asteroidWireAnchors = new WeakMap();
    this.state = options.state || 'lobby'; // 'lobby' | 'playing' | 'gameover'
    this.drydockStage = options.drydockStage || 'mode_select'; // 'mode_select' | 'fleet_staging'
    this.tick = 0;
    this.slowMoActive = false;
    this.slowMoTimer = 0.0;
    this.delayedFireActive = false;
    this.delayedFireElapsed = 0;
    this.winner = null;
    this._replayFocus = null;
    this.aiEnabled = options.aiEnabled !== undefined ? Boolean(options.aiEnabled) : true;
    this.friendlyFire = options.friendlyFire !== undefined ? Boolean(options.friendlyFire) : true;

    // Players collection: playerId -> { id, name, team, station, isSpectator }
    this.players = new Map();
    this.musicOwnerId = null;

    // Station takeover consent: requestId -> { id, requesterId, occupantId, team, station, expiresAt }
    this.stationRequests = new Map();
    this.stationRequestSeq = 0;
    this.STATION_REQUEST_TIMEOUT_MS = STATION_REQUEST_TIMEOUT_MS;
    // Per-player outbound messages ({ playerId, msg }) flushed by the transport layer
    this.playerOutbox = [];
    this.now = typeof options.now === 'function' ? options.now : () => Date.now();

    // Match mode & dynamic ship roster (default 1v1: ['alpha', 'omega'])
    const matchCfg = resolveMatchConfig(options.matchMode || '1v1', options.shipCount ?? null);
    this.matchMode = matchCfg.matchMode;
    this.matchShipCount = options.shipCount ?? null;
    this.shipOrder = [...matchCfg.shipOrder];
    this.shipAlliances = { ...matchCfg.alliances };
    this.shipNames = { ...matchCfg.names };
    this.customNamedShips = new Set();

    // Drydock loadout configurations
    this.drydock = options.drydock ? { ...options.drydock } : {};
    this._ensureDrydockEntries();

    this.seed = options.seed || 12345;
    this.matchId = 1;
    this.arenaPreset = resolveArenaPreset(options.arenaPreset).key;
    this._debrisTransitSeq = 0;
    // Per-match random Engineering matrix (Gotcha #88). Off by default so tests keep the hand-drawn layout.
    this.randomizeGrid = options.randomizeGrid === true;
    this.gridSeed = options.gridSeed ?? Date.now();
    this.kmState = null;
    this.kmTransport = null;
    this._kmObjectiveProxy = null;
    this._initSector(this.seed);

    // Ship entities keyed by shipId
    const spawnPoints = this.sector.spawnPoints || SHIP_SPAWN_POINTS;
    const spawnAngles = this.sector.spawnAngles || SHIP_SPAWN_ANGLES;
    this.ships = {};
    this.shipOrder.forEach((shipId, idx) => {
      this.ships[shipId] = this.createShip(
        shipId,
        this.drydock[shipId],
        spawnPoints[idx % spawnPoints.length],
        spawnAngles[idx % spawnAngles.length]
      );
    });

    this.projectiles = [];
    this.events = [];
    this.recentEventsBuffer = [];
    this._gridWireCache = new WeakMap();

    // Replay ring buffer & 30Hz playback state (Phase 14)
    this.replayBuffer = [];
    this.replayFrames = [];
    this.replayActive = false;
    this.replayComplete = false;
    this.replayPass = 0;
    this.replayCursor = 0;
    this.replayElapsed = 0;
    this._replayPendingEvents = [];
  }

  /**
   * Pushes a simulation event to both the single-tick event list, the 30Hz snapshot buffer,
   * and the replay ring buffer event collector if matching REPLAY_EVENT_TYPES.
   *
   * @param {object} ev - Event payload
   */
  emitEvent(ev) {
    this.events.push(ev);
    this.recentEventsBuffer.push(ev);
    if (REPLAY_EVENT_TYPES.has(ev.type) && !this._replayPendingEvents.includes(ev)) {
      this._replayPendingEvents.push(ev);
    }
  }

  /**
   * Emits a `hull_scrape` event when tangential scraping speed exceeds 15 m/s and the
   * per-pair spark cooldown (0.25s) has elapsed, gating `playGroan` on a 1.2s cooldown.
   */
  _maybeEmitHullScrape(pairKey, shipIds, contactPoint, normal, vtDir, vtMag) {
    if (!(vtMag > 15) || !contactPoint || !normal) return;
    if (!this._scrapeSparkCooldowns) this._scrapeSparkCooldowns = new Map();
    if (!this._scrapeGroanCooldowns) this._scrapeGroanCooldowns = new Map();
    const now = this.sector?.time || 0;
    const lastSpark = this._scrapeSparkCooldowns.get(pairKey);
    if (lastSpark !== undefined && (now - lastSpark) < 0.25) return;
    this._scrapeSparkCooldowns.set(pairKey, now);

    const lastGroan = this._scrapeGroanCooldowns.get(pairKey);
    const groanCooldownElapsed = lastGroan === undefined || (now - lastGroan) >= 1.2;
    if (groanCooldownElapsed) {
      this._scrapeGroanCooldowns.set(pairKey, now);
    }

    this.emitEvent({
      type: 'hull_scrape',
      shipIds,
      pos: { x: contactPoint.x, y: contactPoint.y, z: contactPoint.z ?? 0 },
      normal: { x: normal.x || 0, y: normal.y || 0, z: normal.z ?? 0 },
      tangentVel: vtDir ? { x: vtDir.x || 0, y: vtDir.y || 0, z: vtDir.z || 0 } : { x: 0, y: 0, z: 0 },
      speed: vtMag,
      playGroan: groanCooldownElapsed,
    });
  }

  /**
   * Constructs a ship entity wrapping physics, systems, combat, and input state.
   *
   * @param {string} team - 'alpha' | 'omega'
   * @param {object} config - { hullClass, modules }
   * @param {object} [spawnPos] - { x, y }
   * @param {number} [spawnAngle] - radians
   * @returns {object} ship entity
   */
  _ensureDrydockEntries() {
    for (const shipId of this.shipOrder) {
      if (!this.drydock[shipId]) {
        this.drydock[shipId] = {
          hullClass: 'nebulon_b',
          modules: {
            helm: 'overdrive_rcs',
            weapons: 'heavy_torpedoes',
            engineer: 'standard_drones',
          },
        };
      }
      this.drydock[shipId].alliance = this.shipAlliances[shipId] || shipId;
      this.drydock[shipId].name = this.shipNames[shipId] || DEFAULT_SHIP_NAMES[shipId] || shipId.toUpperCase();
    }
    for (const key of Object.keys(this.drydock)) {
      if (!this.shipOrder.includes(key)) {
        delete this.drydock[key];
      }
    }
  }

  createShip(team, config, spawnPos = null, spawnAngle = null) {
    const hullClass = canonicalHullKey(config?.hullClass || 'nebulon_b');
    const modules = config?.modules || {
      helm: 'overdrive_rcs',
      weapons: 'heavy_torpedoes',
      engineer: 'standard_drones',
    };

    const spawnPoints = this.sector?.spawnPoints || SHIP_SPAWN_POINTS;
    const spawnAngles = this.sector?.spawnAngles || SHIP_SPAWN_ANGLES;
    const idx = Math.max(0, this.shipOrder ? this.shipOrder.indexOf(team) : (team === 'alpha' ? 0 : 1));
    const defaultPos = spawnPoints[idx % spawnPoints.length] || spawnPoints[0];
    const defaultAngle = spawnAngles[idx % spawnAngles.length] ?? SHIP_SPAWN_ANGLES[0];
    const pos = spawnPos || defaultPos;
    const angle = spawnAngle != null ? spawnAngle : defaultAngle;

    const body = new RigidBody(hullClass, {
      x: pos.x,
      y: pos.y,
      angle,
      modules,
    });
    body.id = team;

    const grid = this.randomizeGrid
      ? new ConduitGrid(hullClass, modules, {
        // D1: hash seed uses the legacy hull key so seeded layouts never change
        layout: createMatchGridLayout(hullClass, `${this.gridSeed}:${team}:${seedHullKey(hullClass)}`),
      })
      : new ConduitGrid(hullClass, modules);
    const drones = new DroneManager(
      modules.engineer,
      grid.isDualGrid ? { homePos: { row: 5, col: 10, x: 5, y: 10 } } : undefined
    );
    const weapons = new WeaponSystem(hullClass, modules.weapons);
    const shields = new ShieldSystem(hullClass);

    body.weaponsRef = weapons;
    weapons.railgunAngle = angle;
    weapons.railgunTargetAngle = angle;
    weapons.railgunLocalAngle = 0;

    // Initial power flow solve
    const powerMap = grid.solvePowerFlow(body.hull?.maxReactorPower || grid.defaultReactorCap, 0);
    shields.updatePower(powerMap);

    const alliance = config?.alliance || this.shipAlliances?.[team] || ALLIANCE_IDS.find((a) => team === a || team.startsWith(`${a}_`)) || team;
    const shipName = config?.name || this.shipNames?.[team] || DEFAULT_SHIP_NAMES[team] || team.toUpperCase();

    return {
      id: team,
      name: shipName,
      team,
      alliance,
      designatedTargetId: null,
      resolvedHelmTargetId: null,
      resolvedHelmTargetMode: 'NONE',
      visibleHostileIds: [],
      bridgeCombos: createBridgeComboState(),
      hullClass,
      hull: body.hull,
      hasHyperspace: body.hull?.hasHyperspace !== false,
      modules,
      hullHp: body.hullHp,
      maxHullHp: body.maxHullHp,
      armor: body.armor,
      destroyed: false,
      _explosionBlastApplied: false,
      get pos() { return body.pos; },
      set pos(val) { body.pos = val; },
      get vel() { return body.vel; },
      set vel(val) { body.vel = val; },
      get angle() { return body.angle; },
      set angle(val) { body.angle = val; },
      get omega() { return body.omega; },
      set omega(val) { body.omega = val; },
      get rollState() { return body.rollState; },
      set rollState(val) { body.rollState = val; },
      get rollAngle() { return body.rollAngle; },
      set rollAngle(val) { body.rollAngle = val; },
      get rollOmega() { return body.rollOmega; },
      set rollOmega(val) { body.rollOmega = val; },
      get stopRollActive() { return body.stopRollActive; },
      set stopRollActive(val) { body.stopRollActive = val; },
      get autoOrientMode() { return body.autoOrientMode; },
      set autoOrientMode(val) { body.autoOrientMode = val; },
      get thrusters() { return body.thrusters; },
      get mainDrive() { return body.mainDrive; },
      body,
      grid,
      drones,
      weapons,
      shields,
      powerMap,
      helmInput: { forward: 0, rcsForward: 0, strafe: 0, heave: 0, turn: 0, roll: 0, pitch: 0, mainThrottle: 0 },
      weaponsInput: {
        aimAngle: angle,
        aimPitch: 0,
        firingLaser: false,
        chargingRailgun: false,
        targetedSubsystem: null,
        laserTarget: null,
        railgunTarget: null,
        railgunOrderActive: false,
        flakTargets: [],
      },
      weaponsState: {
        aimAngle: angle,
        aimPitch: 0,
      },
      turretAngle: angle,
      turretPitch: 0,
      leadTarget: null,
      inNebula: false,
      ionScrambleAlert: null,
      ionSurgeWarning: null,
      dampeningFactor: 0,
      inDampeningField: false,
      hyperspace: createHyperspaceState(body.hull?.hasHyperspace !== false),
      wormhole: createWormholeState(),
      reactorMeltdown: {
        inDanger: false,
        timer: 0,
        duration: REACTOR_MELTDOWN_SEC,
        remaining: REACTOR_MELTDOWN_SEC,
        exploded: false,
      },
    };
  }

  /**
   * Ensures an active spectator player owns background music playback.
   * Keeps existing ownership if owner is still an active spectator.
   *
   * @param {string|null} [preferredPlayerId=null]
   * @returns {string|null} active musicOwnerId
   */
  ensureMusicOwner(preferredPlayerId = null) {
    if (this.musicOwnerId) {
      const current = this.players.get(this.musicOwnerId);
      if (current && current.isSpectator === true) {
        return this.musicOwnerId;
      }
    }

    if (preferredPlayerId) {
      const preferred = this.players.get(preferredPlayerId);
      if (preferred && preferred.isSpectator === true) {
        this.musicOwnerId = preferredPlayerId;
        return this.musicOwnerId;
      }
    }

    for (const p of this.players.values()) {
      if (p.isSpectator === true) {
        this.musicOwnerId = p.id;
        return this.musicOwnerId;
      }
    }

    this.musicOwnerId = null;
    return null;
  }

  /**
   * Registers a player as a spectator and sets up music ownership.
   *
   * @param {string} playerId
   * @returns {boolean} True if player is now the active music owner
   */
  registerSpectator(playerId) {
    const player = this.players.get(playerId);
    if (!player) return false;

    player.isSpectator = true;
    player.station = null;
    this.pruneStationRequests();
    this.cleanUpVacatedStations();
    this.ensureMusicOwner(playerId);
    return this.musicOwnerId === playerId;
  }

  /**
   * Adds a player to the room.
   */
  addPlayer(id, name, options = {}) {
    const player = {
      id,
      name: name || 'Player_' + String(id).slice(0, 4),
      team: options.team ?? null,
      shipId: options.shipId ?? null,
      station: options.station ?? null,
      isSpectator: Boolean(options.isSpectator),
      preferredShipName: options.preferredShipName
        ? (sanitizeVesselName(options.preferredShipName) || null)
        : null,
    };
    this.players.set(id, player);
    if (player.isSpectator) {
      this.ensureMusicOwner(id);
    }
    return player;
  }

  /**
   * Removes a player from the room.
   */
  removePlayer(id) {
    const res = this.players.delete(id);
    if (this.musicOwnerId === id) {
      this.ensureMusicOwner();
    }
    this.pruneStationRequests();
    this.cleanUpVacatedStations();
    return res;
  }

  /**
   * Cleans up vacated station continuous inputs when leaving or switching stations:
   * If no remaining player occupies 'weapons', clears ship.weaponsInput.firingLaser = false;
   * If 'playing' and no remaining player occupies 'helm', zeroes continuous ship.helmInput
   * (forward/strafe/turn/roll/mainThrottle = 0) without altering autoOrientMode/sasActive.
   */
  cleanUpVacatedStations() {
    for (const team of Object.keys(this.ships || {})) {
      const ship = this.ships?.[team];
      if (!ship) continue;

      let hasWeaponsPlayer = false;
      let hasHelmPlayer = false;

      for (const p of this.players.values()) {
        if (!p.isSpectator && (p.shipId || p.team) === team) {
          if (p.station === 'weapons') hasWeaponsPlayer = true;
          if (p.station === 'helm') hasHelmPlayer = true;
        }
      }

      if (!hasWeaponsPlayer && ship.weaponsInput) {
        ship.weaponsInput.firingLaser = false;
        this.clearShipWeaponsOrders(ship);
      }

      if (!hasHelmPlayer && this.state === 'playing' && ship.helmInput) {
        ship.helmInput.forward = 0;
        ship.helmInput.rcsForward = 0;
        ship.helmInput.strafe = 0;
        ship.helmInput.heave = 0;
        ship.helmInput.turn = 0;
        ship.helmInput.roll = 0;
        ship.helmInput.pitch = 0;
        ship.helmInput.mainThrottle = 0;
      }
    }
  }

  /**
   * Assigns a player to a specific team and station.
   * Supports instant hot-swapping both in lobby and mid-match.
   */
  joinStation(playerId, team, station) {
    const player = this.players.get(playerId);
    if (!player) return false;

    // If another player was at this team/station, unseat them
    for (const [otherId, other] of this.players) {
      if (otherId !== playerId && other.team === team && other.station === station) {
        other.station = null;
      }
    }

    player.team = team;
    player.shipId = team;
    player.station = station;
    player.isSpectator = false;

    if (this.musicOwnerId === playerId) {
      this.ensureMusicOwner();
    }

    this.pruneStationRequests();
    this.cleanUpVacatedStations();
    return true;
  }

  /**
   * Queues a message for one player; the transport layer drains it.
   *
   * @param {string} playerId
   * @param {object} msg
   */
  queuePlayerMessage(playerId, msg) {
    this.playerOutbox.push({ playerId, msg });
  }

  /**
   * Returns and clears all queued per-player messages.
   *
   * @returns {Array<{playerId: string, msg: object}>}
   */
  drainPlayerMessages() {
    const out = this.playerOutbox;
    this.playerOutbox = [];
    return out;
  }

  /**
   * Finds the non-spectator human currently seated at a team/station.
   *
   * @param {string} team
   * @param {string} station
   * @param {string} [exceptId] - player id to ignore
   * @returns {object|null} player entry or null
   */
  findStationOccupant(team, station, exceptId) {
    for (const [id, p] of this.players) {
      if (id !== exceptId && !p.isSpectator && p.team === team && p.station === station) {
        return p;
      }
    }
    return null;
  }

  /**
   * Resolves and removes a takeover request, notifying both parties that still exist.
   *
   * @param {object} req
   * @param {string} result - 'declined' | 'expired' | 'cancelled' | 'accepted' | 'busy'
   * @param {string} [reason]
   * @param {object} [opts]
   * @param {boolean} [opts.notifyRequester=true]
   * @param {boolean} [opts.notifyOccupant=true]
   */
  resolveStationRequest(req, result, reason, opts = {}) {
    this.stationRequests.delete(req.id);
    const msg = { type: 'takeover_result', requestId: req.id, result, team: req.team, station: req.station };
    if (reason) msg.reason = reason;
    if (opts.notifyRequester !== false && this.players.has(req.requesterId)) {
      this.queuePlayerMessage(req.requesterId, { ...msg });
    }
    if (opts.notifyOccupant !== false && this.players.has(req.occupantId)) {
      this.queuePlayerMessage(req.occupantId, { ...msg });
    }
  }

  /**
   * Requests a station. Free seats are taken at once; held seats prompt the occupant.
   *
   * @param {string} playerId
   * @param {string} team - 'alpha' | 'omega'
   * @param {string} station - 'helm' | 'weapons' | 'engineer'
   * @param {string} [name] - optional display name update
   * @returns {'seated'|'noop'|'pending'|'busy'|'rejected'}
   */
  requestStation(playerId, team, station, name) {
    const player = this.players.get(playerId);
    if (!player) return 'rejected';
    if (!['helm', 'weapons', 'engineer'].includes(station)) return 'rejected';
    if (!this.ships || !(team in this.ships)) return 'rejected';
    if (name) player.name = name;

    for (const req of [...this.stationRequests.values()]) {
      if (req.requesterId === playerId) {
        this.resolveStationRequest(req, 'cancelled', 'replaced');
      }
    }

    if (!player.isSpectator && player.team === team && player.station === station) {
      this.queuePlayerMessage(playerId, { type: 'station_assigned', team, station });
      return 'noop';
    }

    const occupant = this.findStationOccupant(team, station, playerId);
    if (!occupant) {
      this.joinStation(playerId, team, station);
      this.queuePlayerMessage(playerId, { type: 'station_assigned', team, station });
      return 'seated';
    }

    for (const req of this.stationRequests.values()) {
      if (req.team === team && req.station === station) {
        this.queuePlayerMessage(playerId, {
          type: 'takeover_result', requestId: null, result: 'busy',
          reason: 'another request is pending', team, station,
        });
        return 'busy';
      }
    }

    const id = 'req_' + (++this.stationRequestSeq);
    const expiresAt = this.now() + this.STATION_REQUEST_TIMEOUT_MS;
    this.stationRequests.set(id, { id, requesterId: playerId, occupantId: occupant.id, team, station, expiresAt });
    const ifAccepted = !player.isSpectator && player.station
      ? { team: player.team, station: player.station }
      : null;
    this.queuePlayerMessage(occupant.id, {
      type: 'takeover_request', requestId: id, requesterName: player.name,
      team, station, ifAccepted, expiresInMs: this.STATION_REQUEST_TIMEOUT_MS,
    });
    this.queuePlayerMessage(playerId, {
      type: 'takeover_pending', requestId: id, occupantName: occupant.name,
      team, station, expiresInMs: this.STATION_REQUEST_TIMEOUT_MS,
    });
    return 'pending';
  }

  /**
   * Occupant answers a takeover request.
   *
   * @param {string} playerId - must be the request's occupant
   * @param {string} requestId
   * @param {boolean} accept
   * @returns {boolean} True if the response was applied
   */
  respondToStationRequest(playerId, requestId, accept) {
    const req = this.stationRequests.get(requestId);
    if (!req || req.occupantId !== playerId) return false;

    const occupant = this.players.get(req.occupantId);
    const requester = this.players.get(req.requesterId);
    if (
      !occupant || !requester || occupant.isSpectator || requester.isSpectator ||
      occupant.team !== req.team || occupant.station !== req.station
    ) {
      this.resolveStationRequest(req, 'cancelled', 'no longer valid');
      return false;
    }

    if (!accept) {
      this.resolveStationRequest(req, 'declined', `${occupant.name} declined`);
      return true;
    }

    const hadSeat = Boolean(requester.station);
    const reqTeam = requester.team;
    const reqStation = requester.station;
    this.stationRequests.delete(req.id);

    if (hadSeat) {
      occupant.team = reqTeam;
      occupant.shipId = reqTeam;
      occupant.station = reqStation;
    } else {
      occupant.station = null;
    }
    requester.team = req.team;
    requester.shipId = req.team;
    requester.station = req.station;
    requester.isSpectator = false;
    if (this.musicOwnerId === requester.id || this.musicOwnerId === occupant.id) {
      this.ensureMusicOwner();
    }

    this.queuePlayerMessage(requester.id, { type: 'station_assigned', team: req.team, station: req.station });
    this.queuePlayerMessage(occupant.id, {
      type: 'station_assigned',
      team: hadSeat ? reqTeam : occupant.team,
      station: hadSeat ? reqStation : null,
      byName: requester.name,
      reason: hadSeat ? 'swapped' : 'displaced',
    });
    const res = { type: 'takeover_result', requestId: req.id, result: 'accepted', team: req.team, station: req.station };
    this.queuePlayerMessage(requester.id, { ...res });
    this.queuePlayerMessage(occupant.id, { ...res });

    this.pruneStationRequests();
    this.cleanUpVacatedStations();
    return true;
  }

  /**
   * Requester cancels their pending request.
   *
   * @param {string} playerId
   * @param {string} [requestId] - optional; otherwise cancels the requester's own request
   * @returns {boolean} True if a request was cancelled
   */
  cancelStationRequest(playerId, requestId) {
    let cancelled = false;
    for (const req of [...this.stationRequests.values()]) {
      if (req.requesterId !== playerId) continue;
      if (requestId && req.id !== requestId) continue;
      this.resolveStationRequest(req, 'cancelled', 'cancelled by requester');
      cancelled = true;
    }
    return cancelled;
  }

  /**
   * Expires takeover requests whose deadline has passed.
   *
   * @param {number} [now]
   */
  expireStationRequests(now = this.now()) {
    if (this.stationRequests.size === 0) return;
    for (const req of [...this.stationRequests.values()]) {
      if (now >= req.expiresAt) {
        const occ = this.players.get(req.occupantId);
        this.resolveStationRequest(req, 'expired', `${occ ? occ.name : 'Occupant'} did not respond`);
      }
    }
  }

  /**
   * Cancels requests whose parties left, became spectators, or whose occupant left the seat.
   */
  pruneStationRequests() {
    if (this.stationRequests.size === 0) return;
    for (const req of [...this.stationRequests.values()]) {
      const requester = this.players.get(req.requesterId);
      const occupant = this.players.get(req.occupantId);
      const valid = requester && occupant && !requester.isSpectator && !occupant.isSpectator &&
        occupant.team === req.team && occupant.station === req.station;
      if (!valid) {
        this.resolveStationRequest(req, 'cancelled', 'request no longer valid');
      }
    }
  }

  /**
   * Single exit for every bridge combo that fires (message arm, Helm auto-arm, railgun release):
   * emits `bridge_combo_triggered` and applies the combo's world effect.
   */
  _onBridgeComboTriggered(ship, comboId) {
    this.emitEvent({
      type: 'bridge_combo_triggered',
      shipId: ship.id,
      comboId,
      pos: { ...ship.body.pos },
    });
    if (comboId === 'coolant_decoy') {
      for (const p of this.projectiles || []) {
        if (!p.destroyed && p.shooterId !== ship.id && (p.type === 'torpedo' || p.torpedoType) && p.targetId === ship.id) {
          p.targetId = null;
        }
      }
    }
  }

  /**
   * Updates drydock loadout configuration for a team.
   */
  configureDrydock(team, config = {}) {
    // D10: unknown ship ids, hulls or modules are ignored as a whole (no throw, no partial write).
    if (typeof team !== 'string' || !Object.prototype.hasOwnProperty.call(this.drydock, team)) return false;
    if (!config || typeof config !== 'object') return false;
    // Unknown hull ids are ignored; an in-process hull spec object (tests, tooling) is passed through.
    // The wire path (`drydock_loadout`) additionally requires a string id.
    if (typeof config.hullClass === 'string' && config.hullClass !== '' && !isValidHull(config.hullClass)) return false;
    let moduleUpdate = null;
    if (config.modules !== undefined && config.modules !== null) {
      if (typeof config.modules !== 'object' || Array.isArray(config.modules)) return false;
      moduleUpdate = {};
      for (const station of Object.keys(config.modules)) {
        if (!isValidModule(station, config.modules[station])) return false;
        moduleUpdate[station] = config.modules[station];
      }
    }

    if (config.hullClass) {
      // Legacy hull ids are accepted on input; the canonical id is stored.
      this.drydock[team].hullClass = canonicalHullKey(config.hullClass);
    }
    if (moduleUpdate) {
      this.drydock[team].modules = {
        ...this.drydock[team].modules,
        ...moduleUpdate,
      };
    }

    // Rebuild the ship entity if match is in lobby or not started
    if (this.state === 'lobby') {
      const currentPos = { ...this.ships[team].body.pos };
      const currentAngle = this.ships[team].body.angle;
      this.ships[team] = this.createShip(team, this.drydock[team], currentPos, currentAngle);
    }

    return true;
  }

  /**
   * Alliance-aware spawn layout `[{ shipId, alliance, slot }]` (index-aligned with shipOrder), or null
   * when the legacy per-mode formation applies. The layout is used for the three-alliance modes,
   * Kobayashi Maru, and any 1v1/2v2/3v3 fleet edited away from its stock roster (fixes B9: ships
   * overlapping or landing on the wrong side). Stock rosters keep their byte-identical spawns.
   * @returns {Array<{shipId: string, alliance: string, slot: number}>|null}
   */
  _buildAllianceLayout() {
    const mode = this.matchMode;
    let needed = mode === '1v1v1' || mode === '2v2v2' || mode === 'kobayashi_maru';
    if (!needed && (mode === '1v1' || mode === '2v2' || mode === '3v3')) {
      const stock = resolveMatchConfig(mode).shipOrder;
      needed = stock.length !== this.shipOrder.length || stock.some((id, i) => id !== this.shipOrder[i]);
    }
    if (!needed) return null;
    const seen = {};
    return this.shipOrder.map((shipId) => {
      const alliance = this.shipAlliances[shipId] || shipId;
      const slot = seen[alliance] || 0;
      seen[alliance] = slot + 1;
      return { shipId, alliance, slot };
    });
  }

  /**
   * Moves every existing ship to the spawn point and heading of the current sector (lobby edits).
   * The sector must already match the current shipOrder (call `_initSector` first).
   */
  _respawnLobbyShips() {
    const spawnPoints = this.sector.spawnPoints || SHIP_SPAWN_POINTS;
    const spawnAngles = this.sector.spawnAngles || SHIP_SPAWN_ANGLES;
    this.shipOrder.forEach((sid, idx) => {
      const s = this.ships[sid];
      if (!s) return;
      const p = spawnPoints[idx % spawnPoints.length];
      s.body.pos.x = p.x;
      s.body.pos.y = p.y;
      s.body.pos.z = p.z || 0;
      s.body.angle = spawnAngles[idx % spawnAngles.length] ?? SHIP_SPAWN_ANGLES[0];
    });
  }

  /**
   * Fleet composition string: ship counts per alliance in alliance order, e.g. '2v2', '2v1', '2v1v1'.
   * Free-for-all lists one `1` per ship; Wave Raid / Kobayashi Maru show the hero count vs AI.
   */
  getComposition() {
    const mode = this.matchMode;
    if (mode === 'ffa') return this.shipOrder.map(() => '1').join('v');
    const alliancesInMode = getModeAlliances(mode);
    const counts = alliancesInMode.map(
      (al) => this.shipOrder.filter((id) => this.shipAlliances[id] === al).length
    );
    if (mode === 'wave_raid' || mode === 'kobayashi_maru') return `${counts[0]}vAI`;
    return counts.join('v');
  }

  /**
   * Generates a sector for the active arenaPreset and initializes hazard/debris runtime state.
   * @private
   */
  _initSector(seed) {
    this._manifestCache = null;
    this._manifestSector = null;
    this._asteroidWireAnchors = new WeakMap();
    const sectorOpts = { arenaPreset: this.arenaPreset };
    if (this.matchMode !== '1v1' || (this.shipOrder && this.shipOrder.length !== 2)) {
      sectorOpts.matchMode = this.matchMode;
      sectorOpts.shipCount = this.shipOrder?.length || 2;
    }
    const allianceLayout = this._buildAllianceLayout();
    if (allianceLayout) {
      sectorOpts.matchMode = this.matchMode;
      sectorOpts.shipCount = allianceLayout.length;
      sectorOpts.allianceLayout = allianceLayout;
    }
    this.sector = generateSector(seed, sectorOpts);
    this.debrisWormholeTransits = [];
    this._debrisWormholeCooldowns = new WeakMap();
    this._scrapeSparkCooldowns = new Map();
    this._scrapeGroanCooldowns = new Map();
    this._initSectorDebrisState();
    this.sector.time = 0;
    this.sector.asteroidFragments = [];
    if (this.matchMode === 'kobayashi_maru') {
      this.kmTransport = createCivilianTransport(this.sector?.objectivePos || KM_CONFIG.transport.pos);
      this._kmObjectiveProxy = createObjectiveTargetProxy(this.kmTransport, {
        alliance: 'alpha',
        id: KM_CONFIG.transport.id,
      });
    } else {
      this.kmTransport = null;
      this._kmObjectiveProxy = null;
    }
    if (this.sector.gravityWells) {
      for (const w of this.sector.gravityWells) {
        if (w.pos) {
          w.x = w.pos.x;
          w.y = w.pos.y;
        }
      }
    }
  }

  _cancelStationRequestsForPlayer(playerId, reason = 'player changed deployment') {
    if (this.stationRequests.size === 0) return;
    for (const req of [...this.stationRequests.values()]) {
      if (req.requesterId === playerId || req.occupantId === playerId) {
        this.resolveStationRequest(req, 'cancelled', reason);
      }
    }
  }

  _cancelAllStationRequests(reason = 'returned to mode select') {
    if (this.stationRequests.size === 0) return;
    for (const req of [...this.stationRequests.values()]) {
      this.resolveStationRequest(req, 'cancelled', reason);
    }
  }

  _clearPlayersDeployment() {
    for (const player of this.players.values()) {
      if (!player.isSpectator) {
        player.shipId = null;
        player.team = null;
        player.station = null;
      }
    }
  }

  _enterGameOver() {
    this.state = 'gameover';
    this.drydockStage = 'mode_select';
  }

  /**
   * Returns the stock default name for a shipId in the active match mode.
   * @private
   */
  _getDefaultShipName(shipId) {
    const cfgNames = resolveMatchConfig(this.matchMode, this.shipOrder?.length || this.matchShipCount).names;
    if (cfgNames && cfgNames[shipId]) return cfgNames[shipId];
    if (DEFAULT_SHIP_NAMES[shipId]) return DEFAULT_SHIP_NAMES[shipId];
    const alliance = this.shipAlliances?.[shipId];
    const idx = Math.max(1, (this.shipOrder?.indexOf(shipId) ?? -1) + 1);
    if (alliance && ALLIANCES[alliance]) {
      return `${ALLIANCES[alliance].extraName}-${idx}`;
    }
    const m = typeof shipId === 'string' && shipId.match(/_(\d+)$/);
    return `VANGUARD-${m ? m[1] : idx}`;
  }

  /**
   * Checks whether `candidateName` (case-insensitive, trimmed) is already in use by another ship
   * in `shipOrder` (or by Outpost Hyperion in `wave_raid` mode).
   */
  isVesselNameTaken(candidateName, excludeShipId = null) {
    if (typeof candidateName !== 'string') return false;
    const needle = candidateName.trim().toLowerCase();
    if (!needle) return false;

    for (const sid of this.shipOrder || []) {
      if (sid === excludeShipId) continue;
      const existing = (this.shipNames?.[sid] || this.drydock?.[sid]?.name || this.ships?.[sid]?.name || '')
        .trim()
        .toLowerCase();
      if (existing === needle) return true;
    }

    if (this.matchMode === 'wave_raid' && excludeShipId !== 'outpost_hyperion') {
      const outpostName = (this.waveRaid?.outpost?.name || this.outpost?.name || 'outpost hyperion')
        .trim()
        .toLowerCase();
      if (outpostName === needle) return true;
    }

    return false;
  }

  /**
   * Switches match mode (1v1, 2v2, 3v3, ffa, coop) while in lobby.
   */
  setMatchMode(mode, shipCount = null) {
    if (this.state !== 'lobby') return false;
    const cfg = resolveMatchConfig(mode, shipCount);
    this.matchMode = cfg.matchMode;
    this.matchShipCount = shipCount ?? null;
    this.shipOrder = [...cfg.shipOrder];
    this.shipAlliances = { ...cfg.alliances };
    this.shipNames = { ...cfg.names };
    this.customNamedShips.clear();
    this._ensureDrydockEntries();
    this.matchId += 1;
    this._initSector(this.seed);

    const spawnPoints = this.sector.spawnPoints || SHIP_SPAWN_POINTS;
    const spawnAngles = this.sector.spawnAngles || SHIP_SPAWN_ANGLES;
    this.ships = {};
    this.shipOrder.forEach((shipId, idx) => {
      this.ships[shipId] = this.createShip(
        shipId,
        this.drydock[shipId],
        spawnPoints[idx % spawnPoints.length],
        spawnAngles[idx % spawnAngles.length]
      );
    });

    for (const player of this.players.values()) {
      if (player.team && !(player.team in this.ships)) {
        player.team = null;
        player.shipId = null;
        player.station = null;
      }
    }
    this.pruneStationRequests();
    return true;
  }

  /**
   * Selects a drydock mode category (or explicit MATCH_MODES key) and advances to 'fleet_staging'.
   * Valid in 'lobby' (or resets from 'gameover' to 'lobby' first).
   */
  selectDrydockMode(category) {
    const mappedMode = DRYDOCK_MODE_CATEGORY_MAP[category]
      || (MATCH_MODES.includes(category) ? category : null);
    if (!mappedMode) return false;

    if (this.state === 'gameover' || this.state === 'game_over') {
      this.resetRoomToModeSelect();
    } else if (this.state !== 'lobby') {
      return false;
    }

    if (!this.setMatchMode(mappedMode)) return false;
    this.drydockStage = 'fleet_staging';
    return true;
  }

  /**
   * Returns lobby drydock to 'mode_select', unseating and undeploying non-spectator players.
   */
  returnToModeSelect() {
    if (this.state !== 'lobby') return false;
    this.drydockStage = 'mode_select';
    this._clearPlayersDeployment();
    this._cancelAllStationRequests('returned to mode select');
    this.cleanUpVacatedStations();
    return true;
  }

  /**
   * Deploys a player onto a ship in 'fleet_staging' or mid-match ('playing').
   */
  deployPlayerToShip(playerId, shipId) {
    const validState = (this.state === 'lobby' && this.drydockStage === 'fleet_staging') || this.state === 'playing';
    if (!validState) return false;

    const player = this.players.get(playerId);
    if (!player || player.isSpectator || !shipId || !this.ships?.[shipId]) return false;

    const ship = this.ships[shipId];
    if (this.state === 'playing' && (ship.destroyed || ship.withdrawn || (ship.hullHp !== undefined && ship.hullHp <= 0))) {
      return false;
    }

    if (
      this.state === 'lobby' &&
      player.preferredShipName &&
      !this.customNamedShips.has(shipId) &&
      !this.isVesselNameTaken(player.preferredShipName, shipId)
    ) {
      let hasOtherHuman = false;
      for (const [otherId, other] of this.players) {
        if (otherId !== playerId && !other.isSpectator && (other.shipId || other.team) === shipId) {
          hasOtherHuman = true;
          break;
        }
      }
      if (!hasOtherHuman) {
        this.shipNames[shipId] = player.preferredShipName;
        if (this.drydock[shipId]) this.drydock[shipId].name = player.preferredShipName;
        if (this.ships[shipId]) this.ships[shipId].name = player.preferredShipName;
        this.customNamedShips.add(shipId);
      }
    }

    this._cancelStationRequestsForPlayer(playerId, 'player deployed to ship');
    player.shipId = shipId;
    player.team = shipId;
    player.station = null;
    player.isSpectator = false;
    this.cleanUpVacatedStations();
    return true;
  }

  /**
   * Unseats a player from their station (returning to ship drydock) and optionally leaves the ship.
   */
  returnPlayerToDrydock(playerId, { leaveShip = false } = {}) {
    const player = this.players.get(playerId);
    if (!player) return false;

    player.station = null;
    if (leaveShip) {
      player.shipId = null;
      player.team = null;
    }
    this._cancelStationRequestsForPlayer(playerId, 'returned to drydock');
    this.cleanUpVacatedStations();
    return true;
  }

  /**
   * Resets a finished room ('gameover') back to lobby 'mode_select', stopping replay and undeploying players.
   */
  resetRoomToModeSelect() {
    if (this.state !== 'gameover' && this.state !== 'game_over') return false;
    this.replayActive = false;
    this.replayComplete = false;
    this.replayBuffer = [];
    this.replayFrames = [];
    this.replayPass = 0;
    this.replayCursor = 0;
    this.replayElapsed = 0;
    this._replayPendingEvents = [];
    this.slowMoActive = false;
    this.slowMoTimer = 0;
    this.delayedFireActive = false;
    this.delayedFireElapsed = 0;
    this.winner = null;
    this._replayFocus = null;
    this.projectiles = [];
    this.events = [];
    this.recentEventsBuffer = [];
    this.tick = 0;
    this.waveRaid = null;
    this.kmState = null;
    this.kmTransport = null;
    this._kmObjectiveProxy = null;
    this.crisisManager = null;
    this._crisisReactorBonuses = {};
    this._stripDynamicRaiders();
    this.state = 'lobby';
    this.drydockStage = 'mode_select';
    this.customNamedShips.clear();
    this._clearPlayersDeployment();
    this._cancelAllStationRequests('room reset to mode select');
    this.setMatchMode(this.matchMode, this.matchShipCount);
    this.cleanUpVacatedStations();
    return true;
  }

  /**
   * Dynamically adds a ship to the lobby while preserving existing ships, drydock loadouts, and seated
   * players. D2 limits: 6 ships in total, 3 per alliance (3 heroes in wave_raid / kobayashi_maru), and
   * adding 'sigma' in a two-alliance teams mode ('1v1' / '2v2' / '3v3') promotes matchMode to '1v1v1' / '2v2v2'.
   * @returns {string|false} the new ship id, or false when refused
   */
  addShipToLobby(optsOrAlliance = {}, preferredShipNameArg = null) {
    if (this.state !== 'lobby') return false;
    let alliance = null;
    let hullClass = 'nebulon_b';
    let preferredShipName = preferredShipNameArg;
    if (typeof optsOrAlliance === 'string') {
      alliance = optsOrAlliance;
    } else if (optsOrAlliance && typeof optsOrAlliance === 'object') {
      alliance = optsOrAlliance.alliance ?? null;
      hullClass = optsOrAlliance.hullClass || 'nebulon_b';
      if (optsOrAlliance.preferredShipName !== undefined) {
        preferredShipName = optsOrAlliance.preferredShipName;
      }
    }
    const mode = this.matchMode;
    const heroOnly = mode === 'wave_raid' || mode === 'kobayashi_maru';
    const maxShips = heroOnly ? 3 : MAX_SHIPS_TOTAL;
    if (this.shipOrder.length >= maxShips) return false;

    let targetAlliance;
    if (mode === 'wave_raid') {
      targetAlliance = 'alpha';
    } else if (mode === 'ffa') {
      targetAlliance = 'ffa';
    } else {
      const modeAlliances = getModeAlliances(mode);
      targetAlliance = alliance == null ? 'alpha' : (ALLIANCE_IDS.includes(alliance) ? alliance : 'alpha');
      if (heroOnly && targetAlliance !== 'alpha') return false;
      const inAlliance = this.shipOrder.filter((id) => this.shipAlliances[id] === targetAlliance).length;
      if (inAlliance >= MAX_SHIPS_PER_ALLIANCE) return false;
      if (!modeAlliances.includes(targetAlliance)) {
        if (targetAlliance === 'sigma') {
          if (mode === '1v1' || mode === '2v2' || mode === '3v3') {
            this.matchMode = mode === '1v1' ? '1v1v1' : '2v2v2';
          } else {
            return false;
          }
        } else {
          targetAlliance = 'alpha';
        }
      }
    }

    let nextId = null;
    if (targetAlliance === 'ffa') {
      for (let i = 1; i <= MAX_SHIPS_TOTAL; i++) {
        const cand = `ship_${i}`;
        if (!this.shipOrder.includes(cand)) { nextId = cand; break; }
      }
    } else {
      const prefix = targetAlliance;
      for (let i = 1; i <= MAX_SHIPS_PER_ALLIANCE + 3; i++) {
        const cand = i === 1 ? prefix : `${prefix}_${i}`;
        if (!this.shipOrder.includes(cand) && !(i === 1 && this.shipOrder.includes(`${prefix}_1`))) {
          nextId = cand;
          break;
        }
      }
    }
    if (!nextId) return false;

    const resolvedAlliance = targetAlliance === 'ffa' ? nextId : targetAlliance;
    this.shipOrder.push(nextId);
    this.shipAlliances[nextId] = resolvedAlliance;
    const defaultName = DEFAULT_SHIP_NAMES[nextId]
      || (ALLIANCES[resolvedAlliance]
        ? `${ALLIANCES[resolvedAlliance].extraName}-${this.shipOrder.length}`
        : `VANGUARD-${this.shipOrder.length}`);
    const sanitizedPreferred = sanitizeVesselName(preferredShipName);
    if (sanitizedPreferred && !this.isVesselNameTaken(sanitizedPreferred, nextId)) {
      this.shipNames[nextId] = sanitizedPreferred;
      this.customNamedShips.add(nextId);
    } else {
      this.shipNames[nextId] = defaultName;
    }
    this.drydock[nextId] = {
      hullClass: isValidHull(hullClass) ? canonicalHullKey(hullClass) : 'nebulon_b',
      modules: {
        helm: 'overdrive_rcs',
        weapons: 'heavy_torpedoes',
        engineer: 'standard_drones',
      },
      alliance: resolvedAlliance,
      name: this.shipNames[nextId],
    };

    this.matchId += 1;
    this._initSector(this.seed);
    const spawnPoints = this.sector.spawnPoints || SHIP_SPAWN_POINTS;
    const spawnAngles = this.sector.spawnAngles || SHIP_SPAWN_ANGLES;
    const newIdx = this.shipOrder.length - 1;
    this.ships[nextId] = this.createShip(
      nextId,
      this.drydock[nextId],
      spawnPoints[newIdx % spawnPoints.length] || spawnPoints[0],
      spawnAngles[newIdx % spawnAngles.length] ?? SHIP_SPAWN_ANGLES[0]
    );
    this._respawnLobbyShips();
    return nextId;
  }

  /**
   * Removes a ship from the lobby (keeping at least 2 ships, or 1 in wave_raid, and at least one ship in
   * every alliance of a team mode) and unseats its crew.
   */
  removeShipFromLobby(shipId) {
    if (this.state !== 'lobby' || !shipId || !this.shipOrder.includes(shipId)) return false;
    const minShips = (this.matchMode === 'wave_raid' || this.matchMode === 'kobayashi_maru') ? 1 : 2;
    if (this.shipOrder.length <= minShips) return false;

    const alliance = this.shipAlliances[shipId];
    if (this.matchMode !== 'ffa' && this.matchMode !== 'wave_raid' && this.matchMode !== 'kobayashi_maru') {
      const sameAllianceCount = this.shipOrder.filter((id) => this.shipAlliances[id] === alliance).length;
      if (sameAllianceCount <= 1) return false;
    }

    this.shipOrder = this.shipOrder.filter((id) => id !== shipId);
    delete this.shipAlliances[shipId];
    delete this.shipNames[shipId];
    delete this.drydock[shipId];
    delete this.ships[shipId];
    this.customNamedShips.delete(shipId);

    for (const player of this.players.values()) {
      if ((player.shipId || player.team) === shipId) {
        player.team = null;
        player.shipId = null;
        player.station = null;
      }
    }
    this.pruneStationRequests();
    this.matchId += 1;
    this._initSector(this.seed);
    this._respawnLobbyShips();
    return true;
  }

  _stripDynamicRaiders() {
    const isDynamicRaider = (id) =>
      typeof id === 'string' &&
      (id.startsWith('omega_km') || id.startsWith('omega_wave') || /^omega_w\d+_/.test(id));
    if (!Array.isArray(this.shipOrder)) return;
    this.shipOrder = this.shipOrder.filter((id) => !isDynamicRaider(id));
    for (const rid of Object.keys(this.shipAlliances || {})) {
      if (isDynamicRaider(rid)) delete this.shipAlliances[rid];
    }
    for (const rid of Object.keys(this.shipNames || {})) {
      if (isDynamicRaider(rid)) delete this.shipNames[rid];
    }
  }

  /**
   * Initializes a new match with sector procedural generation and initial spawns.
   */
  startMatch(seed = Date.now()) {
    const wasLobby = this.state === 'lobby';
    const prevShips = { ...(this.ships || {}) };

    this.seed = seed;
    this.matchId += 1;
    // Fresh matrices for every non-lobby start (rematch); a lobby start keeps the lobby's grid seed.
    if (!wasLobby) this.gridSeed = hashStr(`${seed}:grid`);
    this._stripDynamicRaiders();
    this._initSector(this.seed);
    this.waveRaid = this.matchMode === 'wave_raid' ? createWaveRaidState(this.seed) : null;
    if (this.matchMode === 'kobayashi_maru') {
      const heroIds = this.shipOrder.map((id) => ({
        id,
        hullClass: canonicalHullKey(this.drydock[id]?.hullClass || 'nebulon_b'),
      }));
      this.kmState = createKmState({
        seed: this.seed,
        heroIds,
        center: this.kmTransport?.pos || KM_CONFIG.transport.pos,
      });
    } else {
      this.kmState = null;
    }
    this.crisisManager = createCrisisManager(this.seed);
    this._crisisReactorBonuses = {};

    const spawnPoints = this.sector.spawnPoints || SHIP_SPAWN_POINTS;
    const spawnAngles = this.sector.spawnAngles || SHIP_SPAWN_ANGLES;
    this.ships = {};
    this.shipOrder.forEach((shipId, idx) => {
      this.ships[shipId] = this.createShip(
        shipId,
        this.drydock[shipId],
        spawnPoints[idx % spawnPoints.length],
        spawnAngles[idx % spawnAngles.length]
      );
    });

    // If transitioning from lobby, preserve pre-game grid configuration, target subsystem, SAS, and auto-orient
    if (wasLobby) {
      for (const team of this.shipOrder) {
        const prevShip = prevShips[team];
        const nextShip = this.ships[team];
        if (
          prevShip &&
          prevShip.hullClass === nextShip.hullClass &&
          prevShip.modules?.engineer === nextShip.modules?.engineer
        ) {
          nextShip.grid = prevShip.grid;
          nextShip.powerMap = nextShip.grid.solvePowerFlow(nextShip.hull?.maxReactorPower || nextShip.grid.defaultReactorCap, 0);
          nextShip.reactorMeltdown = {
            inDanger: false,
            timer: 0,
            duration: REACTOR_MELTDOWN_SEC,
            remaining: REACTOR_MELTDOWN_SEC,
            exploded: false,
          };
          nextShip.shields?.updatePower?.(nextShip.powerMap);
        }
        if (prevShip?.weapons?.targetedSubsystem) {
          nextShip.weapons.targetedSubsystem = prevShip.weapons.targetedSubsystem;
          nextShip.weaponsInput.targetedSubsystem = prevShip.weapons.targetedSubsystem;
        }
        if (prevShip?.body?.sasActive !== undefined) {
          nextShip.body.toggleSas(prevShip.body.sasActive);
        }
        if (prevShip?.body?.autoOrientMode) {
          nextShip.body.setAutoOrientMode(prevShip.body.autoOrientMode);
        }
        if (prevShip?.body?.autoDodge) {
          nextShip.body.startAutoDodge();
        }
      }
    }

    this.projectiles = [];
    this.events = [];
    this.recentEventsBuffer = [];
    this.tick = 0;
    this.slowMoTimer = 0.0;
    this.slowMoActive = false;
    this.delayedFireActive = false;
    this.delayedFireElapsed = 0;
    this.winner = null;
    this._replayFocus = null;
    this.state = 'playing';

    // Reset replay buffer & playback state (Phase 14)
    this.replayBuffer = [];
    this.replayFrames = [];
    this.replayActive = false;
    this.replayComplete = false;
    this.replayPass = 0;
    this.replayCursor = 0;
    this.replayElapsed = 0;
    this._replayPendingEvents = [];

    return true;
  }

  /**
   * Restarts the match with a new or given seed.
   */
  restartMatch(seed = Date.now()) {
    this.state = 'restarting';
    this.replayBuffer = [];
    this.replayFrames = [];
    this.replayActive = false;
    this.replayComplete = false;
    this.replayPass = 0;
    this.replayCursor = 0;
    this.replayElapsed = 0;
    this._replayPendingEvents = [];
    return this.startMatch(seed);
  }

  /**
   * Checks which stations on a team currently have no human players assigned.
   */
  getUnmannedStations(team) {
    const unmanned = { helm: true, weapons: true, engineer: true };
    for (const player of this.players.values()) {
      if (player.team === team && player.station && !player.isSpectator) {
        if (player.station in unmanned) {
          unmanned[player.station] = false;
        }
      }
    }
    return unmanned;
  }

  /**
   * Returns the prioritized station that should sound the emergency claxxon alarm for this team.
   * Checks this.players.values() for non-spectators (!p.isSpectator) on p.team === team with a valid p.station.
   * Priority: 'helm' > 'weapons' > 'engineer'. Returns null if unmanned.
   *
   * @param {string} team - 'alpha' | 'omega'
   * @returns {string|null}
   */
  getClaxxonStation(team) {
    let hasHelm = false;
    let hasWeapons = false;
    let hasEngineer = false;

    for (const p of this.players.values()) {
      if (!p.isSpectator && p.team === team && p.station) {
        if (p.station === 'helm') hasHelm = true;
        else if (p.station === 'weapons') hasWeapons = true;
        else if (p.station === 'engineer') hasEngineer = true;
      }
    }

    if (hasHelm) return 'helm';
    if (hasWeapons) return 'weapons';
    if (hasEngineer) return 'engineer';
    return null;
  }

  /**
   * Returns true if the match is in a terminal (ended or restarting) state.
   * In terminal states, live station inputs are authoritatively rejected.
   *
   * @returns {boolean}
   */
  isTerminalMatchState() {
    return this.state === 'gameover' || this.state === 'game_over' || this.state === 'restarting' || Boolean(this.replayActive);
  }

  /**
   * Clears active gunnery target orders and aim overrides on a ship.
   *
   * @param {object} ship
   */
  clearShipWeaponsOrders(ship) {
    if (!ship) return;
    if (ship.weaponsInput) {
      ship.weaponsInput.laserTarget = null;
      ship.weaponsInput.railgunTarget = null;
      ship.weaponsInput.railgunOrderActive = false;
      ship.weaponsInput.flakTargets = [];
    }
    ship._mainGunAimOverride = null;
    ship._laserAimOverride = null;
    ship._orderCover = null;
  }

  /**
   * Tracks how long a laser or railgun order's target has been behind cover (intact asteroid,
   * medium fragment or intact derelict on the line from our ship to the target centre, same
   * rule as the gunnery console: `findTargetOccluder`). Returns true once the target has been
   * hidden for more than TARGET_OCCLUSION_LOSS_SEC, so the caller cancels the order. The timer
   * resets the moment the line clears or the order changes target.
   *
   * @param {object} ship
   * @param {'laser'|'railgun'} slot
   * @param {{ type: string, id: string, pos: object }} resolved
   * @param {number} dt
   * @returns {boolean}
   */
  isOrderTargetLostBehindCover(ship, slot, resolved, dt) {
    if (!ship?.body?.pos || !resolved?.pos) return false;
    if (!ship._orderCover) ship._orderCover = {};
    const key = makeTargetKey(resolved.type, resolved.id);
    let rec = ship._orderCover[slot];
    if (!rec || rec.key !== key) {
      rec = { key, time: 0 };
      ship._orderCover[slot] = rec;
    }
    const occluder = findTargetOccluder(
      ship.body.pos,
      { key, pos: resolved.pos },
      collectTargetOccluders({ sector: this.sector })
    );
    if (!occluder) {
      rec.time = 0;
      return false;
    }
    rec.time += dt;
    if (rec.time > TARGET_OCCLUSION_LOSS_SEC) {
      ship._orderCover[slot] = null;
      return true;
    }
    return false;
  }

  /**
   * Resolves and validates a target reference { type, id } from a ship's perspective.
   *
   * @param {object} ship
   * @param {object|null} enemyShip
   * @param {{ type?: string, id?: string }} ref
   * @returns {object|null}
   */
  getHostileShips(ship) {
    if (!ship) return [];
    const myAlliance = ship.alliance || ship.team || ship.id;
    return Object.values(this.ships || {}).filter(
      (s) => s && s.id !== ship.id && !s.destroyed && !s.withdrawn && (s.hullHp === undefined || s.hullHp > 0) && (s.alliance || s.team || s.id) !== myAlliance
    );
  }

  getAlliedShips(ship) {
    if (!ship) return [];
    const myAlliance = ship.alliance || ship.team || ship.id;
    return Object.values(this.ships || {}).filter(
      (s) => s && s.id !== ship.id && !s.destroyed && !s.withdrawn && (s.hullHp === undefined || s.hullHp > 0) && (s.alliance || s.team || s.id) === myAlliance
    );
  }

  isHostileVisibleTo(observerShip, targetShip, targetingOnline = null) {
    if (!observerShip || !targetShip) return false;
    const online = targetingOnline !== null
      ? targetingOnline
      : observerShip.sensorsOnline !== false;
    if (!online) return false;
    if (targetShip.destroyed || targetShip.withdrawn || (targetShip.hullHp !== undefined && targetShip.hullHp <= 0)) return false;
    if (isShipIntangible(targetShip)) return false;
    const nebulaRevealed = Boolean(
      this.crisisManager?.active?.revealAllNebula ||
      (observerShip.bridgeCombos?.sensorRevealTimer || 0) > 0
    );
    if (nebulaRevealed) return true;
    const sameNebula = Boolean(observerShip.inNebula && targetShip.inNebula);
    if (targetShip.inNebula && !sameNebula) return false;
    if (observerShip.inNebula && !sameNebula) return false;
    return true;
  }

  resolveHelmTargetShip(ship, targetingOnline = null) {
    if (!ship) return { ship: null, mode: 'NONE' };
    const hostiles = this.getHostileShips(ship);
    if (ship.designatedTargetId) {
      const designated = this.ships?.[ship.designatedTargetId]
        || (this._kmObjectiveProxy && ship.designatedTargetId === this._kmObjectiveProxy.id ? this._kmObjectiveProxy : null);
      if (
        designated &&
        (designated.alliance || designated.team || designated.id) !== (ship.alliance || ship.team || ship.id) &&
        this.isHostileVisibleTo(ship, designated, targetingOnline)
      ) {
        return { ship: designated, mode: 'LOCK' };
      }
    }
    let closest = null;
    let bestDist = Infinity;
    const myPos = ship.body?.pos;
    for (const h of hostiles) {
      if (!this.isHostileVisibleTo(ship, h, targetingOnline)) continue;
      const hp = h.body?.pos;
      const d = (myPos && hp)
        ? Math.hypot(hp.x - myPos.x, hp.y - myPos.y, (hp.z || 0) - (myPos.z || 0))
        : 0;
      if (d < bestDist) {
        bestDist = d;
        closest = h;
      }
    }
    if (closest) return { ship: closest, mode: 'AUTO' };
    return { ship: null, mode: 'NONE' };
  }

  resolveTargetRef(ship, enemyShip, ref) {
    if (!ship || !ref || !ref.type || !ref.id || ship.sensorsOnline === false) return null;
    const myPos = ship.body?.pos;
    if (!myPos) return null;

    const nebulae = this.sector?.ionNebulae || [];
    const myNeb = isPosInNebula(myPos, nebulae);
    const nebVis = (pos) => (nebulae.length === 0 ? true : isPosInNebula(pos, nebulae) === myNeb);

    let entity = null;
    let pos = null;
    let vel = { x: 0, y: 0, z: 0 };
    let radius = 40;

    if (ref.type === 'enemy' || ref.type === 'ship') {
      const candidate = (ref.id && this.ships?.[ref.id]) ? this.ships[ref.id] : enemyShip;
      const myAlliance = ship.alliance || ship.team || ship.id;
      const candAlliance = candidate ? (candidate.alliance || candidate.team || candidate.id) : null;
      if (
        !candidate ||
        candAlliance === myAlliance ||
        candidate.destroyed ||
        (candidate.hullHp != null && candidate.hullHp <= 0) ||
        isShipIntangible(candidate) ||
        !this.isHostileVisibleTo(ship, candidate)
      ) {
        return null;
      }
      entity = candidate;
      pos = candidate.body.pos;
      vel = candidate.body.vel || { x: 0, y: 0, z: 0 };
      radius = candidate.hull?.shieldCapsule?.tipHalfLength ?? (candidate.body?.length || 300) * 0.45;
    } else if (ref.type === 'asteroid') {
      const ast = this.sector?.asteroids?.find(
        (a) => a && a.id === ref.id && !a.destroyed && a.pos && nebVis(a.pos)
      );
      if (!ast) return null;
      entity = ast;
      pos = ast.pos;
      vel = ast.vel || { x: 0, y: 0, z: 0 };
      radius = ast.radius || 80;
    } else if (ref.type === 'fragment') {
      const frag = this.sector?.asteroidFragments?.find(
        (f) => f && f.id === ref.id && !f.destroyed && f.pos && nebVis(f.pos)
      );
      if (!frag) return null;
      entity = frag;
      pos = frag.pos;
      vel = frag.vel || { x: 0, y: 0, z: 0 };
      radius = frag.radius || 22;
    } else if (ref.type === 'derelict') {
      const d = this.sector?.munitionsDerelict;
      if (
        !d ||
        d.destroyed ||
        !d.pos ||
        (d.id !== ref.id && ref.id !== 'munitions_derelict') ||
        !nebVis(d.pos)
      ) {
        return null;
      }
      entity = d;
      pos = d.pos;
      vel = d.vel || { x: 0, y: 0, z: 0 };
      radius = DERELICT_HIT_RADIUS;
    } else if (ref.type === 'torpedo') {
      const p = this.projectiles?.find(
        (proj) =>
          proj &&
          proj.id === ref.id &&
          (proj.type === 'torpedo' || proj.torpedoType) &&
          !proj.destroyed &&
          proj.shooterId !== ship.id &&
          proj.pos &&
          nebVis(proj.pos)
      );
      if (!p) return null;
      entity = p;
      pos = p.pos;
      vel = p.vel || { x: 0, y: 0, z: 0 };
      radius = p.radius || 8;
    } else {
      return null;
    }

    const distance = Math.hypot(
      (pos.x ?? 0) - myPos.x,
      (pos.y ?? 0) - myPos.y,
      (pos.z ?? 0) - (myPos.z ?? 0)
    );
    return {
      type: ref.type,
      id: ref.id,
      entity,
      pos,
      vel,
      radius,
      distance,
    };
  }

  /**
   * Resets and stops all transient active pilot/gunner inputs on a ship entity.
   *
   * @param {object} ship
   */
  clearShipActiveInputs(ship) {
    if (!ship) return;
    if (ship.weaponsInput) {
      ship.weaponsInput.firingLaser = false;
      ship.weaponsInput.chargingRailgun = false;
    }
    this.clearShipWeaponsOrders(ship);
    if (ship.weapons) {
      ship.weapons.charging = false;
      if (typeof ship.weapons.stopRailgunCharge === 'function') {
        ship.weapons.stopRailgunCharge();
      }
    }
    if (ship.helmInput) {
      ship.helmInput.forward = 0;
      ship.helmInput.rcsForward = 0;
      ship.helmInput.strafe = 0;
      ship.helmInput.heave = 0;
      ship.helmInput.turn = 0;
      ship.helmInput.roll = 0;
      ship.helmInput.pitch = 0;
      ship.helmInput.mainThrottle = 0;
    }
    if (ship.body) {
      ship.body.turnAndBurn = false;
      ship.body.autoDodge = false;
      if (typeof ship.body.commandPilot === 'function') {
        ship.body.commandPilot(ship.helmInput);
      }
    }
  }

  /**
   * Computes operational availability flags for Helm and propulsion subsystems,
   * combining hyperspace/wormhole state restrictions with live grid power and hardware health.
   *
   * @param {object} ship
   * @param {object} [restrictions]
   */
  getShipControlAvailability(ship, restrictions = applyWormholeRestrictions(getHyperspaceRestrictions(ship), ship)) {
    const r = restrictions;
    const mainDriveOnline = Boolean(
      r.enginesOnline &&
      (ship.powerMap?.main_drive || 0) > 0 &&
      (ship.body.mainDrive?.health ?? 100) > 0 &&
      ship.body.mainDrive?.powered !== false &&
      !ship.body.mainDrive?.failed
    );
    const rcsPowerOnline = Boolean(
      r.rcsOnline &&
      (ship.powerMap?.rcs_thrusters || 0) > 0 &&
      !ship.body.rcsThermal?.failed
    );
    const rcsRotationalOnline = Boolean(
      rcsPowerOnline &&
      ['bowPort', 'bowStarboard', 'sternPort', 'sternStarboard'].some(
        (k) => (ship.body.thrusters?.[k]?.health ?? 100) > 0 && ship.body.thrusters?.[k]?.powered !== false
      )
    );
    const rcsAnyOnline = Boolean(
      rcsPowerOnline &&
      RCS_THRUSTER_KEYS.some(
        (k) => (ship.body.thrusters?.[k]?.health ?? 100) > 0 && ship.body.thrusters?.[k]?.powered !== false
      )
    );
    const sasOperational = Boolean(r.sasOnline);
    return { r, mainDriveOnline, rcsPowerOnline, rcsRotationalOnline, rcsAnyOnline, sasOperational };
  }

  /**
   * Handles incoming client action messages.
   */
  handleClientMessage(playerId, msg = {}) {
    if (!msg || typeof msg !== 'object') return false;

    const player = this.players.get(playerId);

    switch (msg.type || msg.action) {
      case 'register_spectator':
      case 'claim_music': {
        return this.registerSpectator(playerId);
      }

      case 'join_station': {
        if (!player) return false;
        const targetShip = msg.shipId || msg.team;
        const status = this.requestStation(playerId, targetShip, msg.station, msg.name);
        return status === 'seated' || status === 'noop' || status === 'pending';
      }

      case 'switch_station': {
        if (!player) return false;
        const team = msg.shipId || msg.team || player.shipId || player.team || 'alpha';
        const status = this.requestStation(playerId, team, msg.station, msg.name);
        return status === 'seated' || status === 'noop' || status === 'pending';
      }

      case 'station_takeover_response': {
        return this.respondToStationRequest(playerId, msg.requestId, Boolean(msg.accept));
      }

      case 'station_takeover_cancel': {
        return this.cancelStationRequest(playerId, msg.requestId);
      }

      case 'drydock_loadout': {
        const team = msg.shipId || msg.team || player?.shipId || player?.team;
        if (!team) return false;
        if (msg.hullClass !== undefined && msg.hullClass !== null && typeof msg.hullClass !== 'string') return false;
        return this.configureDrydock(team, {
          hullClass: msg.hullClass,
          modules: msg.modules,
        });
      }

      case 'toggle_bots': {
        this.aiEnabled = Boolean(msg.enabled);
        return this.aiEnabled;
      }

      case 'set_friendly_fire': {
        if (this.state !== 'lobby') return false;
        this.friendlyFire = Boolean(msg.enabled);
        return this.friendlyFire;
      }

      case 'set_match_mode': {
        return this.setMatchMode(msg.mode || msg.matchMode, msg.shipCount ?? null);
      }

      case 'select_mode': {
        return this.selectDrydockMode(msg.mode);
      }

      case 'back_to_mode_select': {
        if (msg.confirmed !== true || this.state !== 'lobby') return false;
        return this.returnToModeSelect();
      }

      case 'deploy_to_ship': {
        if (!player || player.isSpectator) return false;
        if (msg.name) player.name = String(msg.name);
        if (msg.preferredShipName !== undefined) {
          player.preferredShipName = sanitizeVesselName(msg.preferredShipName) || null;
        }
        return this.deployPlayerToShip(playerId, msg.shipId || msg.team);
      }

      case 'set_preferred_ship_name': {
        if (!player || player.isSpectator) return false;
        const sanitized = sanitizeVesselName(msg.name);
        player.preferredShipName = sanitized || null;
        return true;
      }

      case 'set_ship_name': {
        if (this.state !== 'lobby' || !player || player.isSpectator) return false;
        const targetId = msg.shipId || player.shipId || player.team;
        if (
          !targetId ||
          !Object.prototype.hasOwnProperty.call(this.drydock, targetId) ||
          !this.shipOrder.includes(targetId)
        ) {
          return false;
        }
        const sanitized = sanitizeVesselName(msg.name);
        if (sanitized === '') {
          const stockName = this._getDefaultShipName(targetId);
          this.shipNames[targetId] = stockName;
          this.drydock[targetId].name = stockName;
          if (this.ships[targetId]) this.ships[targetId].name = stockName;
          this.customNamedShips.delete(targetId);
          player.preferredShipName = null;
          return true;
        }
        if (this.isVesselNameTaken(sanitized, targetId)) {
          this.queuePlayerMessage(playerId, {
            type: 'ship_name_rejected',
            reason: 'Name already in use by another vessel',
            shipId: targetId,
          });
          return false;
        }
        this.shipNames[targetId] = sanitized;
        this.drydock[targetId].name = sanitized;
        if (this.ships[targetId]) this.ships[targetId].name = sanitized;
        this.customNamedShips.add(targetId);
        player.preferredShipName = sanitized;
        return true;
      }

      case 'leave_ship': {
        return this.returnPlayerToDrydock(playerId, { leaveShip: true });
      }

      case 'return_to_drydock': {
        return this.returnPlayerToDrydock(playerId, { leaveShip: Boolean(msg.leaveShip) });
      }

      case 'return_to_mode_select': {
        if (this.state !== 'gameover' && this.state !== 'game_over') return false;
        return this.resetRoomToModeSelect();
      }

      case 'add_ship': {
        if (player && !player.isSpectator && msg.preferredShipName !== undefined) {
          player.preferredShipName = sanitizeVesselName(msg.preferredShipName) || null;
        }
        const preferredShipName = player && !player.isSpectator ? (player.preferredShipName || null) : null;
        return Boolean(this.addShipToLobby({
          alliance: msg.alliance || null,
          hullClass: msg.hullClass || 'nebulon_b',
          preferredShipName,
        }));
      }

      case 'remove_ship': {
        return this.removeShipFromLobby(msg.shipId || msg.team);
      }

      case 'trigger_bridge_combo': {
        if (this.isTerminalMatchState() || !player || !player.station || player.isSpectator) return false;
        const shipKey = player.shipId || player.team;
        const ship = this.ships?.[shipKey];
        if (!ship || ship.destroyed || ship.withdrawn || !ship.bridgeCombos) return false;
        if (!isComboAvailableForHull(msg.comboId, ship.hullClass)) return false;
        // D3: the gunner's railgun release is the last step of spinal_overcharge.
        if (msg.comboId === 'spinal_overcharge' && player.station === 'weapons'
          && !ship.bridgeCombos.spinalOverchargeReady && !canArmSpinalWeapons(ship.bridgeCombos)) {
          return false;
        }
        const res = armComboStep(ship.bridgeCombos, msg.comboId, player.station);
        if (res.triggered) this._onBridgeComboTriggered(ship, res.comboId);
        return res.armed;
      }

      case 'set_arena_preset': {
        if (this.state !== 'lobby') return false;
        const nextPreset = resolveArenaPreset(msg.preset).key;
        if (nextPreset === this.arenaPreset && this.sector?.arenaPreset === nextPreset) {
          return true;
        }
        this.arenaPreset = nextPreset;
        this._initSector(this.seed);
        const spawnPoints = this.sector.spawnPoints || SHIP_SPAWN_POINTS;
        const spawnAngles = this.sector.spawnAngles || SHIP_SPAWN_ANGLES;
        this.shipOrder.forEach((shipId, idx) => {
          const s = this.ships?.[shipId];
          if (!s) return;
          s.pos = { ...spawnPoints[idx % spawnPoints.length] };
          s.vel = { x: 0, y: 0, z: 0 };
          s.angle = spawnAngles[idx % spawnAngles.length];
        });
        return true;
      }

      case 'start_match': {
        if (!player || player.isSpectator || !(player.shipId || player.team)) return false;
        return this.startMatch(msg.seed || Date.now());
      }

      case 'restart_match': {
        return this.restartMatch(msg.seed || Date.now());
      }

      case 'update_name': {
        if (!player) return false;
        if (msg.name) player.name = String(msg.name);
        return true;
      }

      case 'helm_input': {
        if (this.isTerminalMatchState()) return false;
        if (!player || player.station !== 'helm') return false;
        if (!player.team) player.team = 'alpha';
        const ship = this.ships[player.team];
        if (!ship || ship.destroyed || ship.withdrawn || (ship.hullHp !== undefined && ship.hullHp <= 0)) {
          this.clearShipActiveInputs(ship);
          return false;
        }

        const { r, mainDriveOnline, rcsPowerOnline, rcsRotationalOnline, rcsAnyOnline, sasOperational } = this.getShipControlAvailability(ship);

        // Edge-triggered toggleHyperspace
        if (msg.toggleHyperspace === true) {
          if (
            this.state === 'playing' &&
            shipHasHyperspace(ship) &&
            r.hyperspaceOnline &&
            ship.hyperspace?.state === 'ready' &&
            !ship.destroyed &&
            (ship.powerMap?.hyperspace || 0) > 0 &&
            (ship.hyperspace?.health ?? 100) > 0
          ) {
            ship.hyperspace.state = 'charging';
            ship.hyperspace.charge = 0;
          } else if (ship.hyperspace?.state === 'charging') {
            ship.hyperspace.state = 'ready';
            ship.hyperspace.charge = 0;
          }
        }

        // When !mainDriveOnline: ignore throttle, forward, boost
        if (mainDriveOnline) {
          if (msg.forward !== undefined) ship.helmInput.forward = Math.max(0, Math.min(1, Number(msg.forward) || 0));
          else if (msg.mainThrottle !== undefined) ship.helmInput.forward = Math.max(0, Math.min(1, Number(msg.mainThrottle) || 0));
          else if (msg.throttle !== undefined) ship.helmInput.forward = Math.max(0, Math.min(1, Number(msg.throttle) || 0));
          ship.helmInput.mainThrottle = ship.helmInput.forward;
        } else {
          ship.helmInput.forward = 0;
          ship.helmInput.mainThrottle = 0;
        }

        // When !r.rcsOnline: ignore turn, roll, pitch, strafe, heave, stopRoll
        if (r.rcsOnline) {
          if (msg.rcsForward !== undefined) ship.helmInput.rcsForward = Math.max(-1, Math.min(1, Number(msg.rcsForward) || 0));
          if (msg.strafe !== undefined) ship.helmInput.strafe = Math.max(-1, Math.min(1, Number(msg.strafe) || 0));
          if (msg.heave !== undefined) ship.helmInput.heave = Math.max(-1, Math.min(1, Number(msg.heave) || 0));
          if (msg.turn !== undefined) ship.helmInput.turn = Math.max(-1, Math.min(1, Number(msg.turn) || 0));
          if (msg.roll !== undefined) ship.helmInput.roll = Math.max(-1, Math.min(1, Number(msg.roll) || 0));
          if (msg.pitch !== undefined) ship.helmInput.pitch = Math.max(-1, Math.min(1, Number(msg.pitch) || 0));
          if (msg.stopRoll && rcsPowerOnline) {
            ship.helmInput.roll = 0;
            ship.body.stopRoll(true);
          }
        } else {
          ship.helmInput.rcsForward = 0;
          ship.helmInput.strafe = 0;
          ship.helmInput.heave = 0;
          ship.helmInput.turn = 0;
          ship.helmInput.roll = 0;
          ship.helmInput.pitch = 0;
        }

        const currentAutoOrient = ship.body.autoOrientMode;
        if (sasOperational && (msg.autoOrientMode !== undefined || msg.toggleAutoOrient)) {
          ship.helmInput.turn = 0;
          ship.helmInput.pitch = 0;
        }

        // Turn-and-burn requires SAS, Main Drive, and rotational RCS (cancelling is always permitted)
        if (msg.toggleTurnAndBurn) {
          if (ship.body.turnAndBurn) {
            ship.body.cancelTurnAndBurn();
          } else if (sasOperational && mainDriveOnline && rcsRotationalOnline) {
            ship.helmInput.forward = 0;
            ship.helmInput.rcsForward = 0;
            ship.helmInput.mainThrottle = 0;
            ship.helmInput.strafe = 0;
            ship.helmInput.heave = 0;
            ship.helmInput.turn = 0;
            ship.helmInput.roll = 0;
            ship.helmInput.pitch = 0;
            ship.body.startTurnAndBurn();
          }
        }

        // Auto-Dodge requires SAS and at least one operational RCS jet (cancelling is always permitted)
        if (msg.toggleAutoDodge) {
          if (ship.body.autoDodge) {
            ship.body.cancelAutoDodge();
          } else if (sasOperational && rcsAnyOnline) {
            ship.helmInput.rcsForward = 0;
            ship.helmInput.strafe = 0;
            ship.helmInput.heave = 0;
            ship.helmInput.turn = 0;
            ship.helmInput.pitch = 0;
            ship.body.startAutoDodge();
          }
        } else if (msg.autoDodge !== undefined) {
          if (msg.autoDodge && sasOperational && rcsAnyOnline) {
            ship.helmInput.rcsForward = 0;
            ship.helmInput.strafe = 0;
            ship.helmInput.heave = 0;
            ship.helmInput.turn = 0;
            ship.helmInput.pitch = 0;
            ship.body.startAutoDodge();
          } else if (!msg.autoDodge) {
            ship.body.cancelAutoDodge();
          }
        }

        // When !sasOperational: reject autoOrientMode engage and SAS toggles
        if (sasOperational) {
          if (msg.autoOrientMode !== undefined) {
            ship.body.setAutoOrientMode(msg.autoOrientMode);
          }
          if (msg.toggleAutoOrient) {
            const nextMode = currentAutoOrient === msg.toggleAutoOrient ? null : msg.toggleAutoOrient;
            ship.body.setAutoOrientMode(nextMode);
          }
          if (msg.sasActive !== undefined) {
            ship.body.toggleSas(Boolean(msg.sasActive));
          } else if (msg.toggleSas === true) {
            ship.body.toggleSas(!ship.body.sasActive);
          } else if (msg.toggleSas === false) {
            ship.body.toggleSas(false);
          }
        } else if (msg.autoOrientMode === null) {
          ship.body.setAutoOrientMode(null);
        }

        const commandArg = (msg.toggleAutoDodge || msg.autoDodge)
          ? { ...ship.helmInput, _fromAutoDodge: true }
          : ship.helmInput;
        ship.body.commandPilot(commandArg);
        return true;
      }

      case 'weapons_input': {
        if (this.isTerminalMatchState()) return false;
        if (!player || player.station !== 'weapons') return false;
        if (!player.team) player.team = 'alpha';
        const shipKey = player.shipId || player.team;
        const ship = this.ships[shipKey];
        const enemyShip = this.resolveHelmTargetShip(ship).ship || this.getHostileShips(ship)[0] || null;
        if (!ship || ship.destroyed || ship.withdrawn || (ship.hullHp !== undefined && ship.hullHp <= 0)) {
          if (ship?.weaponsInput) {
            ship.weaponsInput.firingLaser = false;
            ship.weaponsInput.chargingRailgun = false;
          }
          this.clearShipWeaponsOrders(ship);
          if (ship?.weapons?.charging) {
            ship.weapons.stopRailgunCharge();
          }
          return false;
        }

        if (msg.designatedTargetId !== undefined) {
          if (msg.designatedTargetId === null) {
            ship.designatedTargetId = null;
          } else if (typeof msg.designatedTargetId === 'string') {
            const target = this.ships?.[msg.designatedTargetId];
            const myAlliance = ship.alliance || ship.team || ship.id;
            const tAlliance = target ? (target.alliance || target.team || target.id) : null;
            if (target && tAlliance !== myAlliance) {
              ship.designatedTargetId = target.id;
            }
          }
        }

        const r = applyWormholeRestrictions(getHyperspaceRestrictions(ship), ship);

        if (msg.requestBowAlign === true && ship.weapons?.mainGun && ship.weapons?.hasRailgun !== false) {
          ship.mainGunAlignRequest = 5.0;
        }
        if (msg.aimAngle !== undefined || msg.aimPitch !== undefined) {
          ship._aimAge = 0;
        }
        if (msg.aimAngle !== undefined) {
          ship.weaponsInput.aimAngle = Number(msg.aimAngle) || 0;
          ship.turretAngle = ship.weaponsInput.aimAngle;
        }
        if (msg.aimPitch !== undefined) {
          ship.weaponsInput.aimPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, Number(msg.aimPitch) || 0));
          ship.turretPitch = ship.weaponsInput.aimPitch;
        }
        if (ship.weaponsState) {
          ship.weaponsState.aimAngle = ship.weaponsInput.aimAngle;
          ship.weaponsState.aimPitch = ship.weaponsInput.aimPitch;
        }
        if (msg.targetSubsystem !== undefined) {
          ship.weaponsInput.targetedSubsystem = msg.targetSubsystem;
          ship.weapons.targetedSubsystem = msg.targetSubsystem;
        }

        if (!r.weaponsOnline) {
          ship.weaponsInput.firingLaser = false;
          ship.weaponsInput.chargingRailgun = false;
          this.clearShipWeaponsOrders(ship);
          if (ship.weapons.charging) {
            ship.weapons.stopRailgunCharge();
          }
          return true;
        }

        if (msg.laserOrder !== undefined) {
          if (!ship.weapons?.hasLasers || msg.laserOrder === null) {
            ship.weaponsInput.laserTarget = null;
            ship.weaponsInput.firingLaser = false;
            ship._laserAimOverride = null;
          } else if (msg.laserOrder && typeof msg.laserOrder === 'object') {
            if (isWeaponAllowedForTarget('laser', msg.laserOrder.targetType)) {
              const resolved = this.resolveTargetRef(ship, enemyShip, {
                type: msg.laserOrder.targetType,
                id: msg.laserOrder.targetId,
              });
              if (resolved && getWeaponRangeState('laser', resolved.distance, resolved.type, ship).inRange) {
                ship.weaponsInput.laserTarget = { type: resolved.type, id: resolved.id };
                ship.weaponsInput.firingLaser = true;
                if (ship._orderCover) ship._orderCover.laser = null;
                const lead = computeTargetLeadAim(
                  ship.body.pos,
                  ship.body.vel,
                  resolved.pos,
                  resolved.vel,
                  ship.weapons.laserMuzzleSpeed || LASER_MUZZLE_SPEED,
                  false
                );
                ship._laserAimOverride = {
                  aimAngle: lead.aimAngle,
                  aimPitch: lead.aimPitch,
                  distance: resolved.distance,
                };
                ship.weaponsInput.aimAngle = lead.aimAngle;
                ship.weaponsInput.aimPitch = lead.aimPitch;
                ship.turretAngle = lead.aimAngle;
                ship.turretPitch = lead.aimPitch;
                if (ship.weaponsState) {
                  ship.weaponsState.aimAngle = lead.aimAngle;
                  ship.weaponsState.aimPitch = lead.aimPitch;
                }
                ship._aimAge = 0;
                if (this.state === 'playing') {
                  if (ship.weapons.turrets) {
                    if (ship.weapons.hasReadyLaserTurret(ship.powerMap)) {
                      this.fireLaserAndEmit(ship, ship.powerMap);
                    }
                  } else if (ship.weapons.cooldown <= 0 && (ship.powerMap?.weapons_laser || 0) > 0) {
                    this.fireLaserAndEmit(ship, ship.powerMap.weapons_laser);
                  }
                }
              }
            }
          }
        }

        if (msg.railgunOrder !== undefined) {
          if (!ship.weapons?.hasRailgun || msg.railgunOrder === null) {
            ship.weaponsInput.railgunTarget = null;
            ship.weaponsInput.railgunOrderActive = false;
            ship.weaponsInput.chargingRailgun = false;
            ship._mainGunAimOverride = null;
            if ((ship.weapons.chargeProgress ?? 0) < 1.0) {
              ship.weapons.stopRailgunCharge?.();
            }
          } else if (msg.railgunOrder && typeof msg.railgunOrder === 'object') {
            if (isWeaponAllowedForTarget('railgun', msg.railgunOrder.targetType)) {
              const resolved = this.resolveTargetRef(ship, enemyShip, {
                type: msg.railgunOrder.targetType,
                id: msg.railgunOrder.targetId,
              });
              if (resolved && getWeaponRangeState('railgun', resolved.distance, resolved.type, ship).inRange) {
                ship.weaponsInput.railgunTarget = { type: resolved.type, id: resolved.id };
                ship.weaponsInput.railgunOrderActive = true;
                if (ship._orderCover) ship._orderCover.railgun = null;
                const lead = computeTargetLeadAim(
                  ship.body.pos,
                  ship.body.vel,
                  resolved.pos,
                  resolved.vel,
                  ship.weapons.railgunMuzzleSpeed || 900,
                  true
                );
                ship.weaponsInput.aimAngle = lead.aimAngle;
                ship.weaponsInput.aimPitch = lead.aimPitch;
                ship.turretAngle = lead.aimAngle;
                ship.turretPitch = lead.aimPitch;
                if (ship.weaponsState) {
                  ship.weaponsState.aimAngle = lead.aimAngle;
                  ship.weaponsState.aimPitch = lead.aimPitch;
                }
                ship._aimAge = 0;
                if (ship.weapons.mainGun) {
                  ship._mainGunAimOverride = { aimAngle: lead.aimAngle, aimPitch: lead.aimPitch };
                }
                if (this.state === 'playing') {
                  const rgPower = ship.powerMap?.weapons_railgun || 0;
                  const rgHealth = ship.weapons.railgunHardware?.health ?? 100;
                  if ((ship.weapons.chargeProgress ?? 0) < 1.0 && rgPower > 0 && rgHealth > 0) {
                    ship.weaponsInput.chargingRailgun = true;
                    ship.weapons.startRailgunCharge();
                  }
                  if (ship.weapons.mainGun) {
                    const al = ship.weapons.getMainGunAlignment(ship.body, lead.aimAngle, lead.aimPitch);
                    if (!al.inCone) {
                      ship.mainGunAlignRequest = 5.0;
                    }
                  }
                }
              }
            }
          }
        }

        if (msg.flakOrder !== undefined) {
          if (!Array.isArray(ship.weaponsInput.flakTargets)) {
            ship.weaponsInput.flakTargets = [];
          }
          if (msg.flakOrder === null) {
            ship.weaponsInput.flakTargets = [];
          } else if (msg.flakOrder && typeof msg.flakOrder === 'object') {
            const targetId = msg.flakOrder.targetId;
            if (msg.flakOrder.cancel) {
              ship.weaponsInput.flakTargets = ship.weaponsInput.flakTargets.filter(id => id !== targetId);
            } else if (targetId != null) {
              const torp = this.projectiles.find(
                p => (p.type === 'torpedo' || p.torpedoType) && !p.destroyed && p.shooterId !== ship.id && p.id === targetId
              );
              if (torp) {
                if (!ship.weaponsInput.flakTargets.includes(targetId)) {
                  ship.weaponsInput.flakTargets.push(targetId);
                }
                if (this.state === 'playing') {
                  const flakStatus = ship.weapons.getFlakStatus(ship.powerMap);
                  const dist = Math.hypot(
                    (torp.pos?.x || 0) - ship.body.pos.x,
                    (torp.pos?.y || 0) - ship.body.pos.y,
                    (torp.pos?.z ?? 0) - (ship.body.pos.z ?? 0)
                  );
                  const canIntercept = ship.weapons.dualFlak && flakStatus.sides
                    ? ['port', 'starboard'].some((side) => {
                        const st = flakStatus.sides[side];
                        return st?.ready && dist <= st.effectiveRadius && ship.weapons.isTargetInFlakSideArc(ship.body, torp.pos, side);
                      })
                    : (
                      flakStatus.online &&
                      ship.weapons.flakCooldown <= 0 &&
                      dist <= flakStatus.effectiveRadius &&
                      (!ship.weapons.pdcs || ship.weapons.getPdcBearingMounts(ship.body, torp.pos).length > 0)
                    );
                  if (canIntercept) {
                    this.fireFlakAndEmit(ship, { targetPos: torp.pos });
                    const liveTorpIds = new Set(
                      this.projectiles
                        .filter(p => (p.type === 'torpedo' || p.torpedoType) && !p.destroyed && p.shooterId !== ship.id)
                        .map(p => p.id)
                    );
                    ship.weaponsInput.flakTargets = ship.weaponsInput.flakTargets.filter(id => liveTorpIds.has(id));
                  } else if (dist <= 1800) {
                    ship._flakTargetPos = { x: torp.pos.x ?? 0, y: torp.pos.y ?? 0, z: torp.pos.z ?? 0 };
                  }
                }
              }
            }
          }
        }

        if (this.state === 'playing') {
          if (msg.fireLaser !== undefined) {
            if (!ship.weapons?.hasLasers) {
              ship.weaponsInput.firingLaser = false;
              ship.weaponsInput.laserTarget = null;
              ship._laserAimOverride = null;
            } else {
              ship.weaponsInput.firingLaser = Boolean(msg.fireLaser);
              if (!msg.fireLaser && msg.laserOrder === undefined) {
                ship.weaponsInput.laserTarget = null;
                ship._laserAimOverride = null;
              }
              if (msg.fireLaser) {
                if (ship.weapons.turrets) {
                  if (ship.weapons.hasReadyLaserTurret(ship.powerMap)) {
                    this.fireLaserAndEmit(ship, ship.powerMap);
                  }
                } else if (ship.weapons.cooldown <= 0) {
                  const power = ship.powerMap.weapons_laser || 0;
                  if (power > 0) {
                    this.fireLaserAndEmit(ship, power);
                  }
                }
              }
            }
          }
          if (msg.stopRailgunCharge || msg.chargingRailgun === false) {
            if (ship.weaponsInput) ship.weaponsInput.chargingRailgun = false;
            if (ship.weapons) {
              ship.weapons.charging = false;
              ship.weapons.stopRailgunCharge?.();
            }
          }
          if (msg.startRailgunCharge && ship.weapons?.hasRailgun) {
            const rgPower = ship.powerMap?.weapons_railgun || 0;
            const rgHealth = ship.weapons.railgunHardware?.health ?? 100;
            if (rgPower > 0 && rgHealth > 0 && (ship.weapons.chargeProgress ?? 0) < 1.0) {
              if (ship.weaponsInput) ship.weaponsInput.chargingRailgun = true;
              ship.weapons.startRailgunCharge();
            }
          }
          if (msg.releaseRailgun && ship.weapons?.hasRailgun) {
            if (ship.weaponsInput) ship.weaponsInput.chargingRailgun = false;
            const power = ship.powerMap.weapons_railgun || 0;
            if (ship.weapons.chargeProgress >= 1.0 && ship.weapons.railgunCooldown <= 0) {
              // The main gun is fixed to the hull (railgunAngle follows the nose), so the gunner's aim
              // is what the +/-2 deg cone clamps. Other hulls keep the turret angle.
              const gunnerAim = Boolean(ship.weapons.mainGun);
              // Manual gunnery `boresight: true`: this release flies straight along the bow
              // (body +X in world yaw/pitch). weaponsInput.aim* is left untouched.
              const boresight = msg.boresight === true;
              const relAngle = boresight
                ? (ship.body.angle ?? 0)
                : (gunnerAim
                  ? (ship.weaponsInput?.aimAngle ?? ship.body.angle)
                  : ship.weapons.railgunAngle);
              const relPitch = boresight
                ? (ship.body.pitch ?? 0)
                : (gunnerAim
                  ? (ship.weaponsInput?.aimPitch || 0)
                  : (ship.weapons.railgunPitch || 0));
              const slug = ship.weapons.releaseRailgun(ship.body, relAngle, power, relPitch);
              if (slug) {
                const bc = ship.bridgeCombos;
                const overcharge = Boolean(bc) && isComboAvailableForHull('spinal_overcharge', ship.hullClass)
                  && (bc.spinalOverchargeReady
                    || (canArmSpinalWeapons(bc) && armComboStep(bc, 'spinal_overcharge', 'weapons').triggered));
                if (overcharge) {
                  ship.bridgeCombos.spinalOverchargeReady = false;
                  slug.vel.x *= 1.5;
                  slug.vel.y *= 1.5;
                  slug.vel.z = (slug.vel.z || 0) * 1.5;
                  slug.damage = Math.round((slug.damage || 250) * 1.5);
                  slug.overcharged = true;
                  this._onBridgeComboTriggered(ship, 'spinal_overcharge');
                }
                if (!this.projectiles.includes(slug)) this.projectiles.push(slug);
                const firedEv = {
                  type: 'railgun_fired',
                  shipId: ship.id,
                  pos: { ...ship.body.pos },
                  ...(slug.muzzlePos ? { muzzlePos: { ...slug.muzzlePos } } : {}),
                  aimAngle: slug.aimAngle,
                  aimPitch: slug.aimPitch ?? 0,
                  railgunAngle: gunnerAim && slug.aimAngle !== undefined ? slug.aimAngle : ship.weapons.railgunAngle,
                  railgunPitch: gunnerAim && slug.aimPitch !== undefined ? slug.aimPitch : (ship.weapons.railgunPitch || 0),
                };
                if (slug.mainGun) firedEv.mainGun = true;
                this.emitEvent(firedEv);
              }
            }
          }
          if (msg.launchTorpedo) {
            const power = ship.powerMap?.weapons_torpedo || 0;
            if (msg.dumbfire === true) {
              // Manual gunnery dumbfire: straight along the bow from the normal tube muzzle,
              // no target (targetType 'none' never homes in updateProjectiles).
              if (power > 0 && ship.weapons.magazine > 0 && ship.weapons.torpedoCooldown <= 0) {
                const bowYaw = ship.body.angle ?? 0;
                const bowPitch = ship.body.pitch ?? 0;
                const torp = ship.weapons.launchTorpedo(ship.body, bowYaw, null, power, bowPitch, 'none');
                if (torp) {
                  if (!this.projectiles.includes(torp)) this.projectiles.push(torp);
                  this.emitEvent({
                    type: 'torpedo_launched',
                    shipId: ship.id,
                    pos: { ...ship.body.pos },
                    ...(torp.tubePos ? { tubePos: { ...torp.tubePos } } : {}),
                    targetId: null,
                    targetType: 'none',
                    aimPitch: bowPitch,
                  });
                }
              }
            } else if (msg.targetType !== undefined || msg.targetId !== undefined) {
              const torpHealth = ship.weapons.torpedoHardware?.health ?? 100;
              if (
                isWeaponAllowedForTarget('torpedo', msg.targetType) &&
                power > 0 &&
                ship.weapons.magazine > 0 &&
                ship.weapons.torpedoCooldown <= 0 &&
                torpHealth > 0
              ) {
                const resolved = this.resolveTargetRef(ship, enemyShip, {
                  type: msg.targetType,
                  id: msg.targetId,
                });
                if (resolved && getWeaponRangeState('torpedo', resolved.distance, resolved.type, ship).inRange) {
                  const torpMuzzlePos = typeof ship.weapons.getActiveTorpedoMuzzleWorld === 'function'
                    ? ship.weapons.getActiveTorpedoMuzzleWorld(ship.body)
                    : ship.body.pos;
                  const lead = computeTargetLeadAim(
                    torpMuzzlePos,
                    ship.body.vel,
                    resolved.pos,
                    resolved.vel,
                    ship.weapons.torpedoMuzzleSpeed || TORPEDO_MUZZLE_SPEED,
                    true
                  );
                  let aimA = lead.aimAngle;
                  let aimP = lead.aimPitch;
                  let torpAlign = ship.weapons.torpedoConeHalfAngle > 0
                    ? ship.weapons.getTorpedoAlignment(ship.body, aimA, aimP)
                    : null;
                  if (torpAlign && !torpAlign.inCone && Array.isArray(ship.weapons.torpedoTubes)) {
                    // The client gates on the direct bearing. A large intercept lead against a fast crossing target
                    // can leave the cone even though the target is inside it; torpedoes home in 3D, so launch along
                    // the direct bearing instead of silently dropping the order.
                    const dx = resolved.pos.x - torpMuzzlePos.x;
                    const dy = resolved.pos.y - torpMuzzlePos.y;
                    const dz = (resolved.pos.z ?? 0) - (torpMuzzlePos.z ?? 0);
                    const directA = Math.atan2(dy, dx);
                    const directP = Math.atan2(dz, Math.max(1, Math.hypot(dx, dy)));
                    const directAlign = ship.weapons.getTorpedoAlignment(ship.body, directA, directP);
                    if (directAlign?.inCone) {
                      aimA = directA;
                      aimP = directP;
                      torpAlign = directAlign;
                    }
                  }
                  if (!torpAlign || torpAlign.inCone) {
                    const torp = ship.weapons.launchTorpedo(
                      ship.body,
                      aimA,
                      resolved.id,
                      power,
                      aimP,
                      resolved.type
                    );
                    if (torp) {
                      if (!this.projectiles.includes(torp)) this.projectiles.push(torp);
                      this.emitEvent({
                        type: 'torpedo_launched',
                        shipId: ship.id,
                        pos: { ...ship.body.pos },
                        ...(torp.tubePos ? { tubePos: { ...torp.tubePos } } : {}),
                        targetId: resolved.id,
                        targetType: resolved.type,
                        aimPitch: aimP,
                      });
                    }
                  }
                }
              }
            } else {
              const targetId = this.resolveHelmTargetShip(ship).ship?.id || this.getHostileShips(ship)[0]?.id || null;
              if (power > 0 && ship.weapons.magazine > 0 && ship.weapons.torpedoCooldown <= 0) {
                const aimA = ship.weaponsInput.aimAngle;
                const aimP = ship.weaponsInput.aimPitch || 0;
                const torpAlign = ship.weapons.torpedoConeHalfAngle > 0
                  ? ship.weapons.getTorpedoAlignment(ship.body, aimA, aimP)
                  : null;
                if (!torpAlign || torpAlign.inCone) {
                  const torp = ship.weapons.launchTorpedo(ship.body, aimA, targetId, power, aimP);
                  if (torp) {
                    if (!this.projectiles.includes(torp)) this.projectiles.push(torp);
                    this.emitEvent({
                      type: 'torpedo_launched',
                      shipId: ship.id,
                      pos: { ...ship.body.pos },
                      ...(torp.tubePos ? { tubePos: { ...torp.tubePos } } : {}),
                      targetId,
                      aimPitch: aimP,
                    });
                  }
                }
              }
            }
          }
          if (msg.fireFlak) {
            const flakStatus = ship.weapons.getFlakStatus(ship.powerMap);
            let flakAllowed = flakStatus.online && (flakStatus.ready ?? ship.weapons.flakCooldown <= 0);
            let flakTargetPos = null;
            if (flakAllowed && (msg.targetType !== undefined || msg.targetId !== undefined)) {
              const resolved = isWeaponAllowedForTarget('flak', msg.targetType)
                ? this.resolveTargetRef(ship, enemyShip, { type: msg.targetType, id: msg.targetId })
                : null;
              if (resolved && resolved.pos) {
                flakTargetPos = resolved.pos;
                if (ship.weapons.dualFlak && flakStatus.sides) {
                  flakAllowed = ['port', 'starboard'].some((side) => {
                    const st = flakStatus.sides[side];
                    return st?.ready &&
                      ship.weapons.isTargetInFlakSideArc(ship.body, resolved.pos, side) &&
                      getFlakRangeState(resolved.distance, resolved.type, st.effectiveRadius).inRange;
                  });
                } else {
                  const hasBearingPdc = !ship.weapons.pdcs
                    || ship.weapons.getPdcBearingMounts(ship.body, resolved.pos).length > 0;
                  flakAllowed = hasBearingPdc
                    && getFlakRangeState(resolved.distance, resolved.type, flakStatus.effectiveRadius).inRange;
                }
              } else {
                flakAllowed = false;
              }
            }
            if (flakAllowed) {
              this.fireFlakAndEmit(ship, flakTargetPos ? { targetPos: flakTargetPos } : undefined);
            }
          }
        }

        return true;
      }

      case 'engineer_input':
      case 'rotate_tile':
      case 'discharge_capacitor':
      case 'assign_drone_tile':
      case 'assign_drone_subsystem':
      case 'recall_drone':
      case 'toggle_boost':
      case 'set_boost': {
        if (this.isTerminalMatchState()) return false;
        if (!player || player.station !== 'engineer') return false;
        if (!player.team) player.team = 'alpha';
        const ship = this.ships[player.team];
        if (!ship || ship.destroyed || ship.withdrawn || (ship.hullHp !== undefined && ship.hullHp <= 0)) return false;

        const action = msg.actionType || msg.engineerAction || (msg.action !== 'engineer_input' ? msg.action : null) || msg.type;
        if (action === 'rotate_tile') {
          const res = ship.grid.rotateTile(msg.row, msg.col);
          ship.powerMap = ship.grid.solvePowerFlow(ship.hull?.maxReactorPower || ship.grid.defaultReactorCap, 0);
          ship.shields?.updatePower?.(ship.powerMap);
          return res;
        }
        if (action === 'discharge_capacitor') {
          const res = ship.grid.dischargeCapacitor(msg.row, msg.col);
          ship.powerMap = ship.grid.solvePowerFlow(ship.hull?.maxReactorPower || ship.grid.defaultReactorCap, 0);
          ship.shields?.updatePower?.(ship.powerMap);
          return res;
        }
        if (action === 'toggle_boost') {
          const sysKey = msg.subsystemKey || msg.systemKey;
          const res = ship.grid.toggleSystemBoost(sysKey);
          if (res === true) {
            ship.powerMap = ship.grid.solvePowerFlow(ship.hull?.maxReactorPower || ship.grid.defaultReactorCap, 0);
            ship.shields?.updatePower?.(ship.powerMap);
          }
          return res;
        }
        if (action === 'set_boost') {
          const sysKey = msg.subsystemKey || msg.systemKey;
          const res = ship.grid.setSystemBoost(sysKey, Boolean(msg.boosted ?? msg.enabled));
          if (res === true) {
            ship.powerMap = ship.grid.solvePowerFlow(ship.hull?.maxReactorPower || ship.grid.defaultReactorCap, 0);
            ship.shields?.updatePower?.(ship.powerMap);
          }
          return res;
        }
        if (action === 'assign_drone_tile') {
          return false;
        }
        if (action === 'assign_drone_subsystem') {
          const sysKey = msg.subsystemKey || msg.systemKey;
          return ship.drones.assignToSubsystem(msg.droneId, sysKey, ship.grid);
        }
        if (action === 'recall_drone') {
          return ship.drones.recallDrone(msg.droneId);
        }

        return false;
      }

      default:
        return false;
    }
  }

  /**
   * Applies hull damage overflow to 10x10 Engineer grid conduits.
   * Breaks 1 tile per >= 90 HP damage accumulated, up to 3 tiles per hit.
   *
   * @param {object} ship - starship entity
   * @param {number} hullDmg - hull damage amount
   * @returns {Array<object>} broken tiles
   */
  applyHullConduitDamage(ship, hullDmg) {
    if (!ship || ship.destroyed || !hullDmg || hullDmg <= 0) return [];
    const threshold = ship.conduitDamageThreshold || ship.hull?.conduitDamageThreshold || HULL_CLASSES[ship.hullClass]?.conduitDamageThreshold || 90;
    ship._conduitDamageAccum = (ship._conduitDamageAccum || 0) + hullDmg;
    const tilesToBreak = Math.min(3, Math.floor(ship._conduitDamageAccum / threshold));
    if (tilesToBreak > 0) {
      ship._conduitDamageAccum -= tilesToBreak * threshold;
      if (ship.grid && typeof ship.grid.damageRandomTiles === 'function') {
        return ship.grid.damageRandomTiles(tilesToBreak);
      }
    }
    return [];
  }

  /**
   * Applies collision damage to a ship, absorbing damage through directional shields first.
   *
   * @param {object} ship - ship entity
   * @param {{x: number, y: number}} contactPoint - collision contact point in world coordinates
   * @param {number} rawDamage - uncapped collision damage
   * @param {number} [maxCap=120] - damage cap ceiling
   * @returns {number} hull damage dealt
   */
  applyCollisionDamage(ship, contactPoint, rawDamage, maxCap = 120) {
    if (!ship || ship.destroyed || rawDamage <= 0) return 0;
    const cappedDamage = Math.min(maxCap, rawDamage);
    const hitVec = isCapsuleHull(ship.body)
      ? shipHitNormal(ship.body, contactPoint)
      : {
        x: contactPoint.x - ship.body.pos.x,
        y: contactPoint.y - ship.body.pos.y,
        z: (contactPoint.z ?? 0) - (ship.body.pos.z ?? 0),
      };
    const hitAngle = Math.atan2(hitVec.y, hitVec.x);
    const quad = typeof ship.body?.getEffectiveQuadrant === 'function'
      ? ship.body.getEffectiveQuadrant(hitVec)
      : undefined;
    const shieldRes = ship.shields.absorbDamage(
      cappedDamage,
      hitAngle,
      ship.body.angle,
      ship.body.rollState,
      quad ? { quadrant: quad } : undefined
    );
    const hullDmg = Math.max(0, shieldRes.overflow - (ship.body.armor || 0) * 0.25);
    ship.hullHp = Math.max(0, ship.hullHp - hullDmg);
    ship.body.hullHp = ship.hullHp;
    if (hullDmg >= 15 && ship.body?.thrusters) {
      const hwScale = ship.hardwareDamageScale ?? ship.hull?.hardwareDamageScale ?? HULL_CLASSES[ship.hullClass]?.hardwareDamageScale ?? 1.0;
      applyLocalRcsDamage(ship.body, hitVec, Math.min(45, hullDmg * 0.55) * hwScale, { rng: this.rng || Math.random });
    }
    this.applyHullConduitDamage(ship, hullDmg);
    return hullDmg;
  }

  /**
   * True when exactly one ship is destroyed (no tie) and its live shots are still in flight.
   * @returns {boolean}
   */
  hasPendingDelayedFire() {
    const allShips = Object.values(this.ships || {}).filter(Boolean);
    if (allShips.length < 2) return false;
    const liveAlliances = new Set(
      allShips.filter((s) => !s.destroyed && s.hullHp > 0).map((s) => s.alliance || s.team || s.id)
    );
    if (liveAlliances.size > 1) return false;
    if (this.winner === 'tie') return false;
    const deadIds = new Set(allShips.filter((s) => s.destroyed).map((s) => s.id));
    if (deadIds.size === 0) return false;
    return (this.projectiles || []).some(
      p => !p.destroyed && (p.lifetime ?? 1) > 0 && deadIds.has(p.shooterId) &&
        ['laser', 'railgun', 'torpedo'].includes(p.type)
    );
  }

  /**
   * Destroys a starship entity, clearing inputs, updating winner/tie status,
   * triggering 5x slow-motion time dilation, emitting killing_blow, and applying
   * the catastrophic ship explosion blast wave.
   *
   * @param {object} ship - ship entity to destroy
   * @param {object} [options={}] - { cause, killerId }
   * @returns {boolean} true if ship was destroyed by this call, false if already destroyed
   */
  destroyShip(ship, { cause = 'combat', killerId = null } = {}) {
    if (!ship || ship.destroyed) return false;

    ship.destroyed = true;
    ship.hullHp = 0;
    if (ship.body) {
      ship.body.hullHp = 0;
    }

    this.clearShipActiveInputs(ship);

    const allShips = Object.values(this.ships || {}).filter(Boolean);
    const liveShips = allShips.filter((s) => !s.destroyed && s.hullHp > 0);
    const liveAlliances = new Set(liveShips.map((s) => s.alliance || s.team || s.id));

    if (this.waveRaid?.active) {
      const liveAlpha = liveShips.filter((s) => (s.alliance || s.team || s.id) === 'alpha');
      if (liveAlpha.length === 0 || this.waveRaid.outpost?.destroyed) {
        this.winner = 'omega';
      } else {
        this.winner = null;
      }
    } else if (this.kmState && !this.kmState.ended) {
      const destroyedAlliance = ship.alliance || ship.team || ship.id;
      if (destroyedAlliance === 'omega') {
        recordHostileDestroyed(this.kmState, ship.hullClass);
      } else if (destroyedAlliance === 'alpha') {
        for (const ev of markHeroDestroyed(this.kmState, ship.id)) {
          this.emitEvent(ev);
        }
      }
      this.winner = null;
    } else if (liveAlliances.size === 0) {
      this.winner = 'tie';
    } else if (liveAlliances.size === 1) {
      this.winner = [...liveAlliances][0];
    } else {
      this.winner = null;
    }

    const fallbackKiller = allShips.find((s) => s.id !== ship.id && (s.alliance || s.team || s.id) !== (ship.alliance || ship.team || ship.id))
      || allShips.find((s) => s.id !== ship.id)
      || null;

    this.delayedFireActive = false;

    const resolvedKillerId = killerId || (fallbackKiller ? fallbackKiller.id : null);
    // D34b: in multi-ship modes only the match-deciding kill (the one that sets `winner`, a tie
    // included) gets the 3 s slow-motion; 1v1 and Wave Raid keep their existing behaviour.
    const matchDeciding = this.winner !== null && this.winner !== undefined;
    const multiShipMatch = !this.waveRaid?.active && (this.shipOrder?.length || 0) > 2;
    if (matchDeciding) {
      this._replayFocus = { killerId: resolvedKillerId, victimId: ship.id };
    }

    if (this.state === 'playing' && (!multiShipMatch || matchDeciding)) {
      if (this.slowMoTimer <= 0) {
        this.slowMoTimer = 3.0;
        this.slowMoActive = true;
      } else {
        this.slowMoTimer = Math.max(this.slowMoTimer, 2.0);
        this.slowMoActive = true;
      }
    }

    this.emitEvent({
      type: 'killing_blow',
      victimId: ship.id,
      killerId: resolvedKillerId,
      hullClass: ship.hullClass,
      cause,
      pos: { ...(ship.body?.pos || { x: 0, y: 0, z: 0 }) },
    });

    ship._killedBy = killerId || (fallbackKiller ? fallbackKiller.id : null);

    if (!ship._explosionBlastApplied) {
      ship._explosionBlastApplied = true;
      this.applyShipExplosionBlast(ship);
    }

    return true;
  }

  /**
   * Applies the catastrophic shockwave and debris blast from a destroyed ship to the opposing
   * starship, nearby asteroids, debris chunks, and munitions derelict.
   *
   * @param {object} ship - exploding ship entity
   * @returns {object|null} blast result
   */
  applyShipExplosionBlast(ship) {
    if (!ship) return null;
    const otherShips = Object.values(this.ships || {}).filter((s) => s && s.id !== ship.id && !s.withdrawn);
    const primaryOther = otherShips.find((s) => !s.destroyed) || otherShips[0] || null;
    const spec = SHIP_EXPLOSION_SPECS[ship.hullClass] || SHIP_EXPLOSION_SPECS.nebulon_b;
    const dynamicChunks = this.dynamicDebrisChunks || this.sector?.dynamicDebrisChunks || [];
    const res = applyShipExplosionBlast(ship, {
      otherShip: primaryOther,
      asteroids: this.sector?.asteroids || [],
      debrisFields: this.sector?.debrisFields || [],
      dynamicDebrisChunks: dynamicChunks,
      asteroidFragments: this.sector?.asteroidFragments || [],
      munitionsDerelict: this.sector?.munitionsDerelict || null,
      sectorTime: this.sector?.time || 0,
      maxDynamicChunks: DYNAMIC_DEBRIS_MAX,
      rng: this.rng || Math.random,
      killerId: ship._killedBy || (primaryOther ? primaryOther.id : null),
    });

    this.emitEvent({
      type: 'ship_explosion',
      shipId: ship.id,
      hullClass: ship.hullClass,
      radius: spec.radius,
      pos: { ...(ship.body?.pos || { x: 0, y: 0, z: 0 }) },
    });

    // Apply blast damage to every live other ship (supports >2 ships cleanly)
    const damagedTargets = res.damagedShip && primaryOther
      ? [{ ship: primaryOther, hit: res.damagedShip }]
      : [];
    for (const extraShip of otherShips) {
      if (extraShip === primaryOther || extraShip.destroyed) continue;
      const extraRes = applyShipExplosionBlast(ship, {
        otherShip: extraShip,
        asteroids: [],
        debrisFields: [],
        dynamicDebrisChunks: [],
        asteroidFragments: [],
        munitionsDerelict: null,
        sectorTime: this.sector?.time || 0,
        maxDynamicChunks: 0,
        rng: this.rng || Math.random,
        killerId: ship._killedBy || ship.id,
      });
      if (extraRes?.damagedShip) {
        damagedTargets.push({ ship: extraShip, hit: extraRes.damagedShip });
      }
    }

    for (const { ship: targetShip, hit } of damagedTargets) {
      if (hit.hullDamage > 0 && typeof this.applyHullConduitDamage === 'function') {
        this.applyHullConduitDamage(targetShip, hit.hullDamage);
      }
      this.emitEvent({
        type: 'ship_explosion_hit',
        targetId: targetShip.id,
        sourceId: ship.id,
        quadrant: hit.quadrant,
        shieldAbsorbed: hit.shieldAbsorbed,
        hullDamage: hit.hullDamage,
        pos: hit.pos,
      });
      if (targetShip.hullHp <= 0 && !targetShip.destroyed) {
        this.destroyShip(targetShip, { cause: 'ship_explosion', killerId: ship.id });
      }
    }

    this.emitBlastAsteroidEvents(res, 'ship_explosion');
    this.promotePerturbedFieldDebris();

    // Kobayashi Maru transport blast falloff damage
    const blastPos = ship.body?.pos || ship.pos;
    if (blastPos && this.kmTransport && !this.kmTransport.destroyed && this.kmState && !this.kmState.ended) {
      const tPos = this.kmTransport.pos;
      const centerDist = Math.hypot(
        tPos.x - blastPos.x,
        tPos.y - blastPos.y,
        (tPos.z ?? 0) - (blastPos.z ?? 0)
      );
      const edgeDist = Math.max(0, centerDist - (this.kmTransport.radius || 0));
      if (edgeDist < spec.radius) {
        const falloff = 1 - edgeDist / spec.radius;
        const kres = damageTransport(this.kmTransport, spec.maxDamage * falloff);
        if (kres.shieldAbsorbed > 0 || kres.hullDamage > 0) {
          this.emitEvent({
            type: 'km_transport_hit',
            pos: { ...tPos },
            hullHp: this.kmTransport.hullHp,
            shieldHp: this.kmTransport.shieldHp,
            hullDamage: kres.hullDamage,
            shieldAbsorbed: kres.shieldAbsorbed,
            sourceId: ship.id,
            weapon: 'ship_explosion',
          });
        }
      }
    }

    // A ship explosion that destroyed the derelict detonates it (guarded: exactly once)
    this.resolveDerelictDetonation();

    return res;
  }

  /**
   * Asteroid chunks (medium fragments, dynamic debris) crossing a paired well's photon ring are held
   * server-side for WORMHOLE_TRANSIT_SEC, then re-inserted at the paired well. Held chunks live only in
   * this.debrisWormholeTransits (never in this.sector).
   */
  updateDebrisWormholes(simDt) {
    const wells = this.sector.gravityWells || [];
    const holds = this.debrisWormholeTransits;
    for (let i = holds.length - 1; i >= 0; i--) {
      const rec = holds[i];
      rec.timer += simDt;
      if (rec.timer < rec.duration - 1e-9) continue;
      const out = completeDebrisWormholeTransit(rec, wells);
      const list = rec.kind === 'fragment'
        ? (this.sector.asteroidFragments || (this.sector.asteroidFragments = []))
        : rec.kind === 'asteroid'
          ? (this.sector.asteroids || (this.sector.asteroids = []))
          : (this.sector.dynamicDebrisChunks || (this.sector.dynamicDebrisChunks = []));
      if (rec.kind === 'asteroid') {
        rec.item.wormholeEjected = true;
        rec.item.awake = true;
      }
      list.push(rec.item);
      this._debrisWormholeCooldowns.set(rec.item, WORMHOLE_REENTRY_COOLDOWN_SEC);
      this.emitEvent({
        type: 'debris_wormhole_exit',
        transitId: rec.transitId,
        debrisId: rec.item.id,
        debrisKind: rec.kind,
        pos: out.pos,
        radius: rec.item.radius,
        wellId: rec.exitWellId,
        exitDir: out.exitDir,
        speed: out.speed,
      });
      holds.splice(i, 1);
    }

    if (this.state !== 'playing' || wells.length === 0) return;
    const lists = [
      [this.sector.asteroidFragments, 'fragment'],
      [this.sector.dynamicDebrisChunks, 'debris'],
      [this.sector.asteroids, 'asteroid'],
    ];
    for (const [list, kind] of lists) {
      if (!list) continue;
      for (let i = list.length - 1; i >= 0; i--) {
        const item = list[i];
        if (!item || item.destroyed || !item.pos || !item.vel) continue;
        if (kind === 'asteroid' && !item.awake) continue;
        const cd = this._debrisWormholeCooldowns.get(item);
        if (cd !== undefined) {
          if (cd - simDt > 0) {
            this._debrisWormholeCooldowns.set(item, cd - simDt);
            continue;
          }
          this._debrisWormholeCooldowns.delete(item);
        }
        const hit = findDebrisWormholeEntry(item.pos, item.vel, simDt, wells);
        if (!hit) continue;
        list.splice(i, 1);
        const transitId = ++this._debrisTransitSeq;
        const { entryWell, exitWell } = hit;
        const wp = entryWell.pos || entryWell;
        this.emitEvent({
          type: 'debris_wormhole_enter',
          transitId,
          debrisId: item.id,
          debrisKind: kind,
          pos: { x: item.pos.x, y: item.pos.y, z: item.pos.z || 0 },
          radius: item.radius,
          wellId: entryWell.id,
          exitWellId: exitWell.id,
          wellPos: { x: wp.x, y: wp.y, z: wp.z || 0 },
        });
        if (holds.length < DEBRIS_WORMHOLE_MAX_TRANSITS) {
          holds.push(beginDebrisWormholeTransit(item, kind, entryWell, exitWell, transitId));
        }
      }
    }
  }

  /**
   * Runs the rock-vs-rock contact pass and applies collision damage (A9) and events (A10).
   * Each side with HP takes the same damage; a side destroyed earlier in the pass is skipped.
   */
  applyRockCollisions() {
    const contacts = collideRocks({
      asteroids: this.sector.asteroids,
      fragments: this.sector.asteroidFragments,
      debris: this.sector.dynamicDebrisChunks,
    });
    if (contacts.length === 0) return;
    const rng = this.rng || Math.random;
    for (const c of contacts) {
      if (c.a.destroyed && c.b.destroyed) continue;
      const D = c.damage;
      const pt = { x: c.point.x, y: c.point.y, z: c.point.z || 0 };
      this.emitEvent({
        type: 'asteroid_collision',
        aId: c.a.id,
        bId: c.b.id,
        aKind: c.aKind,
        bKind: c.bKind,
        pos: pt,
        speed: roundN(c.speed, 2),
        damage: roundN(D, 2),
      });
      for (const [body, kind] of [[c.a, c.aKind], [c.b, c.bKind]]) {
        if (kind === 'asteroid') {
          if (body.destroyed) continue;
          const res = damageAsteroid(body, D, pt, {
            chipDebris: false,
            shatter: false,
            sectorTime: this.sector.time || 0,
            rng,
          });
          if (!res.hit) continue;
          this.pushDynamicChunks(res.spawnedChunks);
          if (res.spawnedFragments && res.spawnedFragments.length > 0) {
            if (!this.sector.asteroidFragments) this.sector.asteroidFragments = [];
            for (const frag of res.spawnedFragments) this.sector.asteroidFragments.push(frag);
          }
          if (res.destroyed) {
            this.emitEvent({
              type: 'asteroid_destroyed',
              asteroidId: body.id,
              pos: { ...body.pos },
              radius: body.radius,
              debrisCount: res.spawnedChunks.length,
              fragmentIds: (res.spawnedFragments || []).map((f) => f.id),
              cause: 'collision',
            });
          } else {
            this.emitEvent({ type: 'asteroid_hit', asteroidId: body.id, pos: pt, hp: body.hp, maxHp: body.maxHp, cause: 'collision' });
          }
        } else if (kind === 'fragment') {
          if (body.destroyed) continue;
          const fres = damageAsteroidFragment(body, D, pt, { shatter: false, rng });
          if (!fres.hit) continue;
          if (fres.destroyed) {
            this.pushDynamicChunks(fres.spawnedChunks);
            this.emitEvent({
              type: 'asteroid_fragment_destroyed',
              fragmentId: body.id,
              parentId: body.parentId,
              pos: { ...body.pos },
              radius: body.radius,
              debrisCount: fres.spawnedChunks.length,
              cause: 'collision',
            });
            const list = this.sector.asteroidFragments;
            const idx = list ? list.indexOf(body) : -1;
            if (idx >= 0) list.splice(idx, 1);
          } else {
            this.emitEvent({
              type: 'asteroid_fragment_hit',
              fragmentId: body.id,
              parentId: body.parentId,
              pos: pt,
              hp: body.hp,
              maxHp: body.maxHp,
              cause: 'collision',
            });
          }
        }
      }
    }
  }

  /** Appends spawned rock bits to the sector, keeping the newest DYNAMIC_DEBRIS_MAX. */
  pushDynamicChunks(chunks) {
    if (!chunks || chunks.length === 0) return;
    if (!this.sector.dynamicDebrisChunks) this.sector.dynamicDebrisChunks = [];
    const list = this.sector.dynamicDebrisChunks;
    for (const c of chunks) list.push(c);
    while (list.length > DYNAMIC_DEBRIS_MAX) list.shift();
  }

  /**
   * Emits asteroid / fragment events for a blast result (ship or derelict explosion).
   * Spawned fragments and bits were already pushed into the sector by the blast helpers.
   */
  emitBlastAsteroidEvents(res, cause) {
    const chunks = this.sector.dynamicDebrisChunks || [];
    const frags = this.sector.asteroidFragments || [];
    const countBits = (ownerId) => {
      const prefix = `asteroid_chunk_${ownerId}_`;
      let n = 0;
      for (const c of chunks) if (typeof c.id === 'string' && c.id.startsWith(prefix)) n++;
      return n;
    };
    for (const ast of res.damagedAsteroids || []) {
      if (ast.destroyed) {
        const parent = (this.sector.asteroids || []).find((a) => a.id === ast.asteroidId);
        this.emitEvent({
          type: 'asteroid_destroyed',
          asteroidId: ast.asteroidId,
          pos: ast.pos,
          radius: parent?.radius,
          debrisCount: countBits(ast.asteroidId),
          fragmentIds: frags.filter((f) => f.parentId === ast.asteroidId).map((f) => f.id),
          cause,
        });
      } else {
        this.emitEvent({
          type: 'asteroid_hit',
          asteroidId: ast.asteroidId,
          pos: ast.pos,
          cause,
        });
      }
    }
    for (const fr of res.damagedFragments || []) {
      const frag = frags.find((f) => f.id === fr.fragmentId);
      if (fr.destroyed) {
        this.emitEvent({
          type: 'asteroid_fragment_destroyed',
          fragmentId: fr.fragmentId,
          parentId: frag?.parentId,
          pos: fr.pos,
          radius: frag?.radius,
          debrisCount: countBits(fr.fragmentId),
          cause,
        });
      } else if (frag) {
        this.emitEvent({
          type: 'asteroid_fragment_hit',
          fragmentId: fr.fragmentId,
          parentId: frag.parentId,
          pos: fr.pos,
          hp: frag.hp,
          maxHp: frag.maxHp,
          cause,
        });
      }
    }
  }

  /**
   * Detonates the munitions derelict once it has been destroyed: applies the blast
   * to tangible ships, asteroids, fragments and debris, emits events, and kills
   * ships reduced to 0 hull. Guarded by derelict.blastApplied so ship-explosion
   * chains cannot recurse.
   */
  detonateDerelict() {
    const d = this.sector?.munitionsDerelict;
    if (!d || !d.destroyed || d.blastApplied) return null;
    d.blastApplied = true;

    if (!this.sector.dynamicDebrisChunks) this.sector.dynamicDebrisChunks = [];
    const liveShips = Object.values(this.ships || {}).filter(
      (s) => s && !s.destroyed && !(typeof s.hullHp === 'number' && s.hullHp <= 0) && !isShipIntangible(s)
    );

    const res = applyDerelictExplosionBlast(d, {
      ships: liveShips,
      asteroids: this.sector.asteroids || [],
      asteroidFragments: this.sector.asteroidFragments || [],
      debrisFields: this.sector.debrisFields || [],
      dynamicDebrisChunks: this.sector.dynamicDebrisChunks,
      rng: this.rng || Math.random,
      maxDynamicChunks: DYNAMIC_DEBRIS_MAX,
      sectorTime: this.sector.time || 0,
    });

    this.emitEvent({
      type: 'derelict_destroyed',
      derelictId: d.id,
      pos: { x: d.pos.x, y: d.pos.y, z: d.pos.z ?? 0 },
      radius: DERELICT_EXPLOSION_SPEC.radius,
      cause: d.destroyCause,
      killerId: d.destroyedBy,
    });
    this.promotePerturbedFieldDebris();

    for (const hit of res.damagedShips) {
      const ship = this.ships?.[hit.shipId];
      if (ship && hit.hullDamage > 0) {
        this.applyHullConduitDamage(ship, hit.hullDamage);
      }
      this.emitEvent({
        type: 'derelict_explosion_hit',
        targetId: hit.shipId,
        quadrant: hit.quadrant,
        shieldAbsorbed: hit.shieldAbsorbed,
        hullDamage: hit.hullDamage,
        pos: hit.pos,
      });
    }

    this.emitBlastAsteroidEvents(res, 'derelict_explosion');

    for (const hit of res.damagedShips) {
      const ship = this.ships?.[hit.shipId];
      if (ship && ship.hullHp <= 0 && !ship.destroyed) {
        this.destroyShip(ship, { cause: 'derelict_explosion', killerId: d.destroyedBy });
      }
    }

    return res;
  }

  /** Runs the derelict blast if the derelict has been destroyed and has not yet detonated. */
  resolveDerelictDetonation() {
    const d = this.sector?.munitionsDerelict;
    if (d && d.destroyed && !d.blastApplied) {
      return this.detonateDerelict();
    }
    return null;
  }

  /**
   * Authoritative 60Hz simulation step.
   * Executes physics, energy distribution, AI bots, combat ballistics, and collisions.
   *
   * @param {number} [dt=1/60] - timestep in seconds
   */
  step(dt = 1 / 60) {
    this.expireStationRequests();

    if (this.state !== 'playing' && this.state !== 'gameover') {
      return;
    }

    if (this.state === 'gameover') {
      if (this.replayActive) {
        this.replayElapsed += dt;
        const nextCursor = Math.floor(this.replayElapsed * REPLAY_FPS);
        if (nextCursor >= this.replayFrames.length) {
          const currentPass = this.replayPass >= 1 ? this.replayPass : 1;
          if (currentPass < REPLAY_TOTAL_PASSES) {
            this.replayPass = currentPass + 1;
            this.replayElapsed = 0;
            this.replayCursor = 0;
          } else {
            this.replayActive = false;
            this.replayComplete = true;
            this.replayPass = currentPass;
            this.replayCursor = Math.max(0, this.replayFrames.length - 1);
          }
        } else {
          this.replayCursor = nextCursor;
        }
      }
      this.events = [];
      this.recentEventsBuffer = [];
      for (const s of Object.values(this.ships || {})) {
        if (s) s.resupplyStatus = null;
      }
      return;
    }

    const wasPlaying = this.state === 'playing';
    if (!this._manifestCache || this._manifestCache.matchId !== this.matchId || this._manifestSector !== this.sector) {
      this.getMatchManifest();
    }

    // Collect any events emitted prior to step() into replay buffer before clearing
    if (this.events && this.events.length > 0) {
      for (const ev of this.events) {
        if (REPLAY_EVENT_TYPES.has(ev.type) && !this._replayPendingEvents.includes(ev)) {
          this._replayPendingEvents.push(ev);
        }
      }
    }

    // Clear one-shot events from previous tick
    this.events = [];

    // 1. Slow-Motion Time Dilation on Killing Blow:
    // If slowMoTimer > 0, decrement timer and scale step by 0.2 (5x slow-motion)
    let simDt = dt;
    if (this.slowMoTimer > 0) {
      this.slowMoTimer = Math.max(0, this.slowMoTimer - dt);
      this.slowMoActive = this.slowMoTimer > 0;
      simDt = dt * 0.2;

      if (this.slowMoTimer <= 0) {
        const waveRaidOngoing = Boolean(
          this.waveRaid?.active &&
          this.waveRaid.phase !== 'victory' &&
          this.waveRaid.phase !== 'defeat'
        );
        const kmOngoing = Boolean(this.kmState && !this.kmState.ended);
        const anyDestroyed = Object.values(this.ships || {}).some((s) => Boolean(s?.destroyed));
        const liveAlliances = new Set(
          Object.values(this.ships || {})
            .filter((s) => s && !s.destroyed && !s.withdrawn && s.hullHp > 0)
            .map((s) => s.alliance || s.team || s.id)
        );
        if (kmOngoing || waveRaidOngoing || (anyDestroyed && liveAlliances.size > 1)) {
          this.slowMoActive = false;
        } else if (this.hasPendingDelayedFire()) {
          this.delayedFireActive = true;
          this.delayedFireElapsed = 0;
          this.slowMoActive = false;
        } else {
          this._enterGameOver();
          for (const s of Object.values(this.ships || {})) {
            this.clearShipActiveInputs(s);
          }
        }
      }
    } else if (this.delayedFireActive) {
      simDt = dt;
      this.delayedFireElapsed += simDt;
    }

    const shipList = Object.values(this.ships || {}).filter(Boolean);

    // 1b. Co-Op Wave Raid, Kobayashi Maru & Mid-Match Sector Crises + Bridge Combos
    if (this.state === 'playing') {
      if (this.waveRaid?.active) {
        this._stepWaveRaid(simDt);
      }
      if (this.kmState && !this.kmState.ended) {
        this._stepKobayashiMaru(simDt);
      }
      if (this.crisisManager) {
        const crisisRes = stepCrisisManager(this.crisisManager, shipList, this.sector, simDt, this.rng || Math.random);
        this._crisisReactorBonuses = crisisRes.reactorBonuses || {};
        for (const cev of crisisRes.events || []) {
          this.emitEvent(cev);
        }
      }
      for (const ship of shipList) {
        if (!ship || ship.destroyed || ship.withdrawn || !ship.bridgeCombos) continue;
        const helmArm = stepBridgeCombos(ship.bridgeCombos, ship, simDt);
        if (helmArm?.triggered) this._onBridgeComboTriggered(ship, helmArm.comboId);
        // Auto-arm Helm bow-align step for spinal_overcharge when target is within +/-3 deg of bow
        if ((ship.bridgeCombos.combos?.spinal_overcharge?.primed?.engineer || 0) > 0) {
          const tgt = this.resolveHelmTargetShip(ship).ship;
          if (tgt?.body?.pos) {
            const dx = tgt.body.pos.x - ship.body.pos.x;
            const dy = tgt.body.pos.y - ship.body.pos.y;
            const err = Math.abs(Math.atan2(Math.sin(Math.atan2(dy, dx) - ship.body.angle), Math.cos(Math.atan2(dy, dx) - ship.body.angle)));
            if (err <= (3 * Math.PI) / 180 && isComboAvailableForHull('spinal_overcharge', ship.hullClass)) {
              const spinalArm = armComboStep(ship.bridgeCombos, 'spinal_overcharge', 'helm');
              if (spinalArm.triggered) this._onBridgeComboTriggered(ship, 'spinal_overcharge');
            }
          }
        }
      }
    }

    // Keep live AI & ship visibility flags current before AI Crew acts
    for (const ship of shipList) {
      this.updateShipSensorFlags(ship);
    }

    // 2. AI Auto-Crew execution for unmanned stations
    if (this.aiEnabled && this.state === 'playing') {
      const kmActive = Boolean(this.kmState && !this.kmState.ended);
      const kmLiveHeroes = kmActive
        ? shipList.filter((s) => !s.destroyed && !s.withdrawn && s.hullHp > 0 && (s.alliance || s.team || s.id) === 'alpha')
        : null;
      for (const ship of shipList) {
        if (ship.destroyed || ship.withdrawn) continue;
        const unmanned = this.getUnmannedStations(ship.id);
        const hostiles = this.getHostileShips(ship);
        let forcedTarget = null;
        if (kmActive && (ship.alliance || ship.team || ship.id) === 'omega') {
          forcedTarget = selectRaiderTarget(
            ship,
            ship._kmSlot ?? 0,
            kmLiveHeroes,
            this._kmObjectiveProxy,
            { roomState: this }
          );
        }
        runAICrewForShip(ship, hostiles, this, simDt, unmanned, { forcedTarget });
      }
    }

    // 3. Update each ship's systems & physics
    for (const ship of shipList) {
      if (ship.destroyed || ship.withdrawn) continue;

      const enemyShip = this.resolveHelmTargetShip(ship).ship || this.getHostileShips(ship)[0] || null;

      // Update Wormhole transit state (Phase 25)
      if (!ship.wormhole) ship.wormhole = createWormholeState();
      const whEvents = updateWormholeState(ship, simDt);
      let justExitedWormhole = false;
      if (whEvents.includes('exit')) {
        const exitWellId = ship.wormhole.exitWellId;
        const res = completeWormholeTransit(ship, this.sector.gravityWells || []);
        justExitedWormhole = true;
        ship.helmInput.forward = 0;
        ship.helmInput.rcsForward = 0;
        ship.helmInput.mainThrottle = 0;
        ship.helmInput.strafe = 0;
        ship.helmInput.heave = 0;
        ship.helmInput.turn = 0;
        ship.helmInput.roll = 0;
        ship.helmInput.pitch = 0;
        ship.body.autoDodge = false;
        if (ship.body.mainDrive) {
          ship.body.mainDrive.throttle = 0;
        }
        for (const thruster of Object.values(ship.body.thrusters || {})) {
          thruster.throttle = 0;
          thruster.isFiring = false;
        }
        ship.dampeningFactor = 0;
        ship.inDampeningField = false;
        ship.leadTarget = null;
        ship.inNebula = false;
        ship.weaponsInput.firingLaser = false;
        ship.weaponsInput.chargingRailgun = false;
        this.clearShipWeaponsOrders(ship);
        if (ship.weapons.charging) {
          ship.weapons.stopRailgunCharge();
        }
        this.emitEvent({
          type: 'wormhole_exit',
          shipId: ship.id,
          pos: { ...res.pos },
          vel: { ...res.vel },
          wellId: exitWellId,
          exitDir: { ...res.exitDir },
          speed: res.speed,
        });
      }
      const inWormhole = ship.wormhole.state === 'transit';

      // Update Hyperspace State Machine (frozen while in wormhole transit)
      const hsEvents = inWormhole ? [] : updateHyperspaceState(ship, simDt, {
        sector: this.sector,
        enemyShip,
        rng: this.rng || Math.random,
        enableThermalFailure: this.state === 'playing',
      });

      if (ship.ionScrambleAlert) {
        ship.ionScrambleAlert.remaining -= simDt;
        if (ship.ionScrambleAlert.remaining <= 0) ship.ionScrambleAlert = null;
      }

      let justExitedHyperspace = false;
      for (const evType of hsEvents) {
        if (evType === 'enter_hyperspace') {
          ship.helmInput.forward = 0;
          ship.helmInput.rcsForward = 0;
          ship.helmInput.mainThrottle = 0;
          ship.helmInput.strafe = 0;
          ship.helmInput.heave = 0;
          ship.helmInput.turn = 0;
          ship.helmInput.roll = 0;
          ship.helmInput.pitch = 0;
          ship.dampeningFactor = 0;
          ship.inDampeningField = false;
          ship.body.turnAndBurn = false;
          ship.body.autoOrientMode = null;
          ship.body.autoDodge = false;
          ship.weaponsInput.firingLaser = false;
          ship.weaponsInput.chargingRailgun = false;
          this.clearShipWeaponsOrders(ship);
          if (ship.weapons.charging) {
            ship.weapons.stopRailgunCharge();
          }
          this.emitEvent({
            type: 'hyperspace_enter',
            shipId: ship.id,
            pos: { ...ship.body.pos },
          });
          if (this.kmState && !this.kmState.ended && (ship.alliance || ship.team || ship.id) === 'alpha') {
            for (const wev of withdrawHero(this.kmState, ship.id)) {
              this.emitEvent(wev);
              if (wev.type === 'km_hero_withdrawn') {
                ship.withdrawn = true;
                this.clearShipActiveInputs(ship);
              }
            }
          }
        } else if (evType === 'exit_hyperspace') {
          justExitedHyperspace = true;
          const hs = ship.hyperspace;
          if (hs?.destinationPos) {
            ship.body.pos = { ...hs.destinationPos };
          }
          ship.body.vel = { x: 0, y: 0, z: 0 };
          ship.body.omega = 0;
          ship.body.pitchOmega = 0;
          ship.body.rollOmega = 0;
          if (ship.body.mainDrive) {
            ship.body.mainDrive.throttle = 0;
          }
          for (const thruster of Object.values(ship.body.thrusters || {})) {
            thruster.throttle = 0;
            thruster.isFiring = false;
          }
          ship.body.turnAndBurn = false;
          ship.body.autoOrientMode = null;
          ship.dampeningFactor = 0;
          ship.inDampeningField = false;
          ship.leadTarget = null;
          ship.inNebula = false;
          ship.shields.setSystemOnline(false);
          ship.weaponsInput.firingLaser = false;
          ship.weaponsInput.chargingRailgun = false;
          this.clearShipWeaponsOrders(ship);
          if (ship.weapons.charging) {
            ship.weapons.stopRailgunCharge();
          }
          this.emitEvent({
            type: 'hyperspace_exit',
            shipId: ship.id,
            pos: { ...ship.body.pos },
          });
        } else if (evType === 'reboot_stage1') {
          this.emitEvent({
            type: 'hyperspace_reboot_stage1',
            shipId: ship.id,
            pos: { ...ship.body.pos },
          });
        } else if (evType === 'reboot_complete') {
          ship.shields.setSystemOnline(true);
          if (ship.hyperspace.rebootCause === 'ion_surge') {
            const tiles = (ship.hyperspace.pendingIonScrambleTiles || []).map(t => ({ row: t.row, col: t.col }));
            ship.hyperspace.pendingIonScrambleTiles = [];
            ship.hyperspace.rebootCause = 'hyperspace';
            ship.ionScrambleAlert = { tiles, remaining: ION_SCRAMBLE_ALERT_SEC };
            this.emitEvent({
              type: 'ion_reboot_complete',
              shipId: ship.id,
              tiles: tiles.map(t => ({ ...t })),
            });
          }
          this.emitEvent({
            type: 'hyperspace_reboot_complete',
            shipId: ship.id,
            pos: { ...ship.body.pos },
          });
        } else if (evType === 'hyperspace_failed') {
          this.emitEvent({
            type: 'system_failed',
            shipId: ship.id,
            system: 'hyperspace',
            heat: ship.hyperspace?.heat ?? 100,
            pos: { ...ship.body.pos },
          });
        }
      }

      const r = this.updateShipSensorFlags(ship, enemyShip);
      ship.shields.setSystemOnline(r.shieldsOnline);

      // Solve 10x10 conduit grid power flow (with optional Anomaly KOTH +25% surge)
      const baseReactorCap = ship.hull?.maxReactorPower || ship.grid.defaultReactorCap;
      const crisisBonus = this._crisisReactorBonuses?.[ship.id] || 0;
      ship.powerMap = ship.grid.solvePowerFlow(baseReactorCap * (1 + crisisBonus), simDt);
      ship.shields.updatePower(ship.powerMap);

      // Update Repair Drones
      const makeShieldEmitterAdapter = (quad) => ({
        get health() {
          return Math.min(100, Math.max(0, ship.shields?.emitterHealth?.[quad] ?? 100));
        },
        set health(val) {
          if (ship.shields?.emitterHealth) {
            ship.shields.emitterHealth[quad] = Math.min(100, Math.max(0, Number(val) || 0));
          }
        },
      });
      const subsystemMap = {
        ...ship.body.thrusters,
        main_drive: ship.body.mainDrive,
        mainDrive: ship.body.mainDrive,
        rcs_thrusters: {
          get health() {
            const list = Object.values(ship.body.thrusters || {});
            if (list.length === 0) return 100;
            return Math.min(...list.map(t => (typeof t?.health === 'number' ? t.health : 100)));
          },
          repair(rawAmount) {
            let rem = Math.max(0, Number(rawAmount) || 0) * RCS_FACILITY_REPAIR_MULT;
            if (rem <= 0) return;
            const list = Object.values(ship.body.thrusters || {}).filter(
              t => t && typeof t.health === 'number' && t.health < 100
            );
            if (list.length === 0) return;
            list.sort((a, b) => a.health - b.health);
            const n = list.length;
            for (let i = 0; i < n && rem > 1e-12; ) {
              const cur = list[i].health;
              let j = i + 1;
              while (j < n && Math.abs(list[j].health - cur) <= 1e-9) {
                j++;
              }
              const nextLevel = j < n ? list[j].health : 100;
              const gap = Math.max(0, nextLevel - cur);
              const groupSize = j;
              const cost = gap * groupSize;
              if (rem >= cost) {
                for (let k = 0; k < groupSize; k++) {
                  list[k].health = nextLevel;
                }
                rem -= cost;
                i = j;
              } else {
                const step = rem / groupSize;
                for (let k = 0; k < groupSize; k++) {
                  list[k].health = Math.min(100, list[k].health + step);
                }
                rem = 0;
              }
            }
          },
          set health(v) {
            const list = Object.values(ship.body.thrusters || {});
            if (list.length === 0) return;
            const currentMin = Math.min(...list.map(t => (typeof t?.health === 'number' ? t.health : 100)));
            const delta = v - currentMin;
            if (delta > 0) {
              this.repair(delta / RCS_FACILITY_REPAIR_MULT);
            }
          },
        },
        ...(ship.weapons.hasRailgun !== false ? { weapons_railgun: ship.weapons.railgunHardware } : {}),
        ...(ship.weapons.hasLasers ? { weapons_laser: ship.weapons.laserHardware } : {}),
        weapons_torpedo: ship.weapons.torpedoHardware,
        ...(ship.weapons.hasFlak !== false ? { weapons_flak: ship.weapons.flakHardware } : {}),
        ...(shipHasHyperspace(ship) ? { hyperspace: ship.hyperspace } : {}),
        ...(ship.shields?.hasShields !== false
          ? {
            shields_fore: makeShieldEmitterAdapter('fore'),
            shields_aft: makeShieldEmitterAdapter('aft'),
            shields_port: makeShieldEmitterAdapter('port'),
            shields_starboard: makeShieldEmitterAdapter('starboard'),
          }
          : {}),
      };
      if (Array.isArray(ship.weapons.turrets)) {
        const turretsBySysKey = new Map();
        for (const t of ship.weapons.turrets) {
          let list = turretsBySysKey.get(t.systemKey);
          if (!list) {
            list = [];
            turretsBySysKey.set(t.systemKey, list);
          }
          list.push(t);
        }
        for (const [sysKey, group] of turretsBySysKey.entries()) {
          if (group.length === 1 || group.every(t => t.hardware === group[0].hardware)) {
            subsystemMap[sysKey] = group[0].hardware;
          } else {
            subsystemMap[sysKey] = {
              get health() {
                return Math.min(...group.map(t => (typeof t.hardware?.health === 'number' ? t.hardware.health : 100)));
              },
              repair(rawAmount) {
                let rem = Math.max(0, Number(rawAmount) || 0);
                if (rem <= 0) return;
                const damaged = group
                  .map(t => t.hardware)
                  .filter(h => h && typeof h.health === 'number' && h.health < 100);
                if (damaged.length === 0) return;
                damaged.sort((a, b) => a.health - b.health);
                const n = damaged.length;
                for (let i = 0; i < n && rem > 1e-12; ) {
                  const cur = damaged[i].health;
                  let j = i + 1;
                  while (j < n && Math.abs(damaged[j].health - cur) <= 1e-9) {
                    j++;
                  }
                  const nextLevel = j < n ? damaged[j].health : 100;
                  const gap = Math.max(0, nextLevel - cur);
                  const cost = gap * j;
                  if (rem >= cost) {
                    for (let k = 0; k < j; k++) {
                      damaged[k].health = nextLevel;
                    }
                    rem -= cost;
                    i = j;
                  } else {
                    const step = rem / j;
                    for (let k = 0; k < j; k++) {
                      damaged[k].health = Math.min(100, damaged[k].health + step);
                    }
                    rem = 0;
                  }
                }
              },
              set health(v) {
                const curMin = Math.min(...group.map(t => (typeof t.hardware?.health === 'number' ? t.hardware.health : 100)));
                const delta = v - curMin;
                if (delta > 0) this.repair(delta);
              },
            };
          }
        }
      }
      if (ship.weapons.dualFlak && ship.weapons.flakSides) {
        subsystemMap.weapons_flak_port = ship.weapons.flakSides.port.hardware;
        subsystemMap.weapons_flak_starboard = ship.weapons.flakSides.starboard.hardware;
      }
      ship.drones.update(simDt, Boolean(ship.powerMap?.reactorOnline && r.dronesOnline), ship.grid, subsystemMap);
      ship.weapons.syncTurretAggregates?.();
      ship.weapons.syncFlakAggregates?.();

      // Reactor Meltdown Check (10-second coolant loss)
      if (this.state === 'playing' && !ship.destroyed && (ship.hullHp !== undefined ? ship.hullHp > 0 : true)) {
        if (!ship.reactorMeltdown) {
          ship.reactorMeltdown = {
            inDanger: false,
            timer: 0,
            duration: REACTOR_MELTDOWN_SEC,
            remaining: REACTOR_MELTDOWN_SEC,
            exploded: false,
          };
        }
        const cooled = Boolean(ship.powerMap?.reactorCooled);
        const reactorOnline = ship.powerMap?.reactorOnline !== false;

        if (cooled) {
          ship.reactorMeltdown.inDanger = false;
          ship.reactorMeltdown.timer = 0;
          ship.reactorMeltdown.remaining = REACTOR_MELTDOWN_SEC;
        } else if (reactorOnline) {
          ship.reactorMeltdown.inDanger = true;
          ship.reactorMeltdown.timer += simDt;
          ship.reactorMeltdown.remaining = Math.max(0, REACTOR_MELTDOWN_SEC - ship.reactorMeltdown.timer);
          if (ship.reactorMeltdown.timer >= REACTOR_MELTDOWN_SEC) {
            ship.reactorMeltdown.exploded = true;
            ship.reactorMeltdown.remaining = 0;
            this.emitEvent({
              type: 'reactor_exploded',
              shipId: ship.id,
              pos: { ...ship.body.pos },
              hullClass: ship.hullClass,
            });
            this.destroyShip(ship, { cause: 'reactor_meltdown' });
          }
        } else {
          // !reactorOnline && !cooled: do not tick meltdown while reactor is offline/EMP'd and drones cannot operate
          ship.reactorMeltdown.inDanger = false;
        }
      }

      if (ship.destroyed) {
        continue;
      }

      if (ship.hyperspace.state === 'jumping' || justExitedHyperspace || inWormhole || justExitedWormhole) {
        // Intangible during warp jump or emerging on this tick
        continue;
      }

      const { mainDriveOnline, rcsRotationalOnline, rcsAnyOnline, sasOperational } = this.getShipControlAvailability(ship, r);

      // Enforce restrictions on helm input & component power/health
      if (!mainDriveOnline) {
        ship.helmInput.forward = 0;
        ship.helmInput.mainThrottle = 0;
      }
      if (!r.rcsOnline) {
        ship.helmInput.rcsForward = 0;
        ship.helmInput.strafe = 0;
        ship.helmInput.heave = 0;
        ship.helmInput.turn = 0;
        ship.helmInput.roll = 0;
        ship.helmInput.pitch = 0;
        ship.body.stopRollActive = false;
        ship.body.cancelAutoDodge();
      }
      if (!r.sasOnline) {
        ship.body.turnAndBurn = false;
        ship.body.autoOrientMode = null;
        ship.body.sasActive = false;
        ship.body.cancelAutoDodge();
      } else if (!sasOperational) {
        ship.body.cancelTurnAndBurn();
        ship.body.autoOrientMode = null;
        ship.body.cancelAutoDodge();
      }
      if (ship.body.turnAndBurn && (!mainDriveOnline || !rcsRotationalOnline)) {
        ship.body.cancelTurnAndBurn();
      }
      if (ship.body.autoDodge && !rcsAnyOnline) {
        ship.body.cancelAutoDodge();
      }

      // Pilot commands to RigidBody (with Auto-Dodge 3D RCS evasion when active)
      if (ship.body.autoDodge && !ship.body.turnAndBurn && !ship.body.autoOrientMode) {
        const dodgeCmd = computeAutoDodgeCommand(ship, enemyShip, this, simDt);
        ship.body.commandPilot({
          ...ship.helmInput,
          strafe: dodgeCmd.strafe,
          heave: dodgeCmd.heave,
          rcsForward: dodgeCmd.rcsForward,
          turn: dodgeCmd.turn,
          pitch: dodgeCmd.pitch,
          _fromAutoDodge: true,
        });
      } else {
        ship.body.commandPilot(ship.helmInput);
      }

      // Resolve active Gunnery laser & railgun target orders
      const effectiveWeaponsPowerMap = r.weaponsOnline ? ship.powerMap : {};
      let resolvedLaser = null;
      if (!ship.weaponsInput.laserTarget && ship._orderCover) ship._orderCover.laser = null;
      if (!ship.weaponsInput.railgunOrderActive && ship._orderCover) ship._orderCover.railgun = null;
      if (ship.weaponsInput.laserTarget) {
        if (!ship.weapons.hasLasers || !ship.weaponsInput.firingLaser || !r.weaponsOnline) {
          ship.weaponsInput.laserTarget = null;
          ship.weaponsInput.firingLaser = false;
          ship._laserAimOverride = null;
        } else {
          resolvedLaser = this.resolveTargetRef(ship, enemyShip, ship.weaponsInput.laserTarget);
          if (resolvedLaser && this.isOrderTargetLostBehindCover(ship, 'laser', resolvedLaser, simDt)) {
            resolvedLaser = null;
          }
          if (!resolvedLaser || !getWeaponRangeState('laser', resolvedLaser.distance, resolvedLaser.type, ship).inRange) {
            ship.weaponsInput.laserTarget = null;
            ship.weaponsInput.firingLaser = false;
            ship._laserAimOverride = null;
            resolvedLaser = null;
          } else {
            const laserLead = computeTargetLeadAim(
              ship.body.pos,
              ship.body.vel,
              resolvedLaser.pos,
              resolvedLaser.vel,
              ship.weapons.laserMuzzleSpeed || LASER_MUZZLE_SPEED,
              false
            );
            ship._laserAimOverride = {
              aimAngle: laserLead.aimAngle,
              aimPitch: laserLead.aimPitch,
              distance: resolvedLaser.distance,
            };
            ship.weaponsInput.aimAngle = laserLead.aimAngle;
            ship.weaponsInput.aimPitch = laserLead.aimPitch;
            ship._aimAge = 0;
          }
        }
      } else {
        ship._laserAimOverride = null;
      }

      let railgunDesiredAngle = ship.weaponsInput.aimAngle;
      let railgunDesiredPitch = ship.weaponsInput.aimPitch != null ? ship.weaponsInput.aimPitch : 0;
      let resolvedRailgun = null;
      let rgLead = null;
      if (ship.weapons?.hasRailgun && ship.weaponsInput.railgunOrderActive && ship.weaponsInput.railgunTarget) {
        resolvedRailgun = this.resolveTargetRef(ship, enemyShip, ship.weaponsInput.railgunTarget);
        if (resolvedRailgun && this.isOrderTargetLostBehindCover(ship, 'railgun', resolvedRailgun, simDt)) {
          // Target lost behind cover: cancel like a lost target (a full charge is kept).
          resolvedRailgun = null;
        }
        const rgOutOfRange = Boolean(resolvedRailgun) && !getWeaponRangeState('railgun', resolvedRailgun.distance, resolvedRailgun.type, ship).inRange;
        if (
          !resolvedRailgun ||
          rgOutOfRange ||
          !r.weaponsOnline ||
          (ship.weapons.railgunHardware?.health ?? 100) <= 0
        ) {
          ship.weaponsInput.railgunOrderActive = false;
          ship.weaponsInput.railgunTarget = null;
          ship.weaponsInput.chargingRailgun = false;
          ship._mainGunAimOverride = null;
          resolvedRailgun = null;
          if (rgOutOfRange) {
            ship.weapons.dischargeRailgun?.();
          } else if ((ship.weapons.chargeProgress ?? 0) < 1.0) {
            ship.weapons.stopRailgunCharge?.();
          }
        } else {
          rgLead = computeTargetLeadAim(
            ship.body.pos,
            ship.body.vel,
            resolvedRailgun.pos,
            resolvedRailgun.vel,
            ship.weapons.railgunMuzzleSpeed || 900,
            true
          );
          railgunDesiredAngle = rgLead.aimAngle;
          railgunDesiredPitch = rgLead.aimPitch;
          ship.weaponsInput.aimAngle = rgLead.aimAngle;
          ship.weaponsInput.aimPitch = rgLead.aimPitch;
          ship._aimAge = 0;
          if (ship.weapons.mainGun) {
            ship._mainGunAimOverride = { aimAngle: rgLead.aimAngle, aimPitch: rgLead.aimPitch };
          }
          if (
            this.state === 'playing' &&
            (ship.weapons.chargeProgress ?? 0) < 1.0 &&
            !ship.weapons.charging &&
            (ship.powerMap?.weapons_railgun || 0) > 0
          ) {
            ship.weapons.startRailgunCharge();
            ship.weaponsInput.chargingRailgun = true;
          }
        }
      } else {
        ship._mainGunAimOverride = null;
      }

      // Update railgun traverse articulation
      ship.weapons.updateRailgunTraverse(
        simDt,
        ship.body.angle,
        railgunDesiredAngle,
        effectiveWeaponsPowerMap,
        ship.body.pitch || 0,
        railgunDesiredPitch
      );
      ship.turretAngle = ship.weapons.railgunAngle;
      ship.turretPitch = ship.weapons.railgunPitch;

      // Laser turrets, articulated PDCs, and bow-align request countdown
      if (ship.weapons.turrets || ship.weapons.pdcs) {
        this.updateShipTurrets(ship, enemyShip, simDt, effectiveWeaponsPowerMap);
      }
      if (ship.mainGunAlignRequest > 0) {
        ship.mainGunAlignRequest = Math.max(0, ship.mainGunAlignRequest - simDt);
      }

      // Update RigidBody kinematics with raw grid power inputs (120% power = true 120% thrust)
      const rcsPower = ship.powerMap?.rcs_thrusters || 0;
      const mainPower = ship.powerMap?.main_drive || 0;
      const sasPower = 1.0;

      const enemyKnown = Boolean(
        enemyShip && !enemyShip.destroyed && enemyShip.hullHp > 0 && !isShipIntangible(enemyShip) && !ship.inNebula && !enemyShip.inNebula
      );
      const prevPos = { x: ship.body.pos.x, y: ship.body.pos.y, z: ship.body.pos.z || 0 };
      ship.body.update(
        simDt,
        r.rcsOnline ? rcsPower : 0,
        r.enginesOnline ? mainPower : 0,
        r.sasOnline ? sasPower : 0,
        {
          enemyPos: enemyKnown ? enemyShip.body.pos : null,
          enemyVel: enemyKnown ? enemyShip.body.vel : null,
          enemyKnown,
          coolantMap: ship.powerMap?.coolantMap,
          enableThermalFailure: this.state === 'playing',
          rng: this.rng || Math.random,
        }
      );
      for (const f of ship.body._lastThermalFailures || []) {
        this.emitEvent({
          type: 'system_failed',
          shipId: ship.id,
          system: f.system,
          heat: f.heat,
          pos: { ...ship.body.pos },
        });
      }

      // Apply Gravity Wells to ship
      if (this.sector.gravityWells && this.sector.gravityWells.length > 0) {
        applyGravity(ship.body, this.sector.gravityWells, simDt);

        // Wormhole entry: swept check against the white photon ring of each paired black hole
        if (
          this.state === 'playing' &&
          ship.wormhole.cooldown <= 0 &&
          ship.hyperspace.state !== 'jumping'
        ) {
          const hit = findWormholeEntry(prevPos, ship.body.pos, this.sector.gravityWells);
          if (hit) {
            ship.helmInput.forward = 0;
            ship.helmInput.rcsForward = 0;
            ship.helmInput.mainThrottle = 0;
            ship.helmInput.strafe = 0;
            ship.helmInput.heave = 0;
            ship.helmInput.turn = 0;
            ship.helmInput.roll = 0;
            ship.helmInput.pitch = 0;
            ship.body.autoDodge = false;
            ship.weaponsInput.firingLaser = false;
            ship.weaponsInput.chargingRailgun = false;
            this.clearShipWeaponsOrders(ship);
            if (ship.weapons.charging) {
              ship.weapons.stopRailgunCharge();
            }
            const wh = beginWormholeTransit(ship, hit.entryWell, hit.exitWell);
            ship.dampeningFactor = 0;
            ship.inDampeningField = false;
            ship.leadTarget = null;
            this.emitEvent({
              type: 'wormhole_enter',
              shipId: ship.id,
              pos: { ...wh.entryPos },
              wellId: wh.entryWellId,
              exitWellId: wh.exitWellId,
              wellPos: { ...wh.entryWellPos },
              exitWellPos: { ...wh.exitWellPos },
            });
            continue;
          }
        }
      }

      // Recharge shields based on grid power
      const thermalOpts = {
        enableThermalFailure: this.state === 'playing',
        rng: this.rng || Math.random,
      };
      if (r.shieldsOnline) {
        ship.shields.recharge(simDt, ship.powerMap, thermalOpts);
        for (const f of ship.shields._lastThermalFailures || []) {
          this.emitEvent({
            type: 'system_failed',
            shipId: ship.id,
            system: f.system,
            heat: f.heat,
            pos: { ...ship.body.pos },
          });
        }
      }

      // Update weapons (cooling, railgun charge, cooldowns)
      if (r.weaponsOnline) {
        ship.weapons.update(simDt, ship.powerMap, undefined, thermalOpts);
      } else {
        ship.weapons.update(simDt, {}, undefined, thermalOpts);
      }
      for (const f of ship.weapons._lastThermalFailures || []) {
        this.emitEvent({
          type: 'system_failed',
          shipId: ship.id,
          system: f.system,
          heat: f.heat,
          pos: { ...ship.body.pos },
        });
      }

      // Stop incomplete railgun charge if weapons or railgun power/health is lost
      if (
        ship.weapons.charging &&
        (ship.weapons.chargeProgress || 0) < 1.0 &&
        (!r.weaponsOnline || (ship.powerMap?.weapons_railgun || 0) <= 0 || (ship.weapons.railgunHardware?.health ?? 100) <= 0)
      ) {
        ship.weapons.stopRailgunCharge();
        ship.weaponsInput.chargingRailgun = false;
      }
      if (
        this.state === 'playing' &&
        ship.weaponsInput.railgunOrderActive &&
        !ship.weapons.charging &&
        (ship.weapons.chargeProgress ?? 0) < 1.0
      ) {
        ship.weaponsInput.railgunOrderActive = false;
        ship.weaponsInput.railgunTarget = null;
        ship._mainGunAimOverride = null;
      }

      // Re-compute post-step railgun lead and auto-fire when aligned & charged
      if (ship.weaponsInput.railgunOrderActive && resolvedRailgun) {
        rgLead = computeTargetLeadAim(
          ship.body.pos,
          ship.body.vel,
          resolvedRailgun.pos,
          resolvedRailgun.vel,
          ship.weapons.railgunMuzzleSpeed || 900,
          true
        );
        if (!getWeaponRangeState('railgun', rgLead.distance, resolvedRailgun.type, ship).inRange) {
          ship.weaponsInput.railgunOrderActive = false;
          ship.weaponsInput.railgunTarget = null;
          ship.weaponsInput.chargingRailgun = false;
          ship._mainGunAimOverride = null;
          resolvedRailgun = null;
          ship.weapons.dischargeRailgun?.();
        } else if (ship.weapons.mainGun) {
          ship._mainGunAimOverride = { aimAngle: rgLead.aimAngle, aimPitch: rgLead.aimPitch };
        }
      }
      if (
        this.state === 'playing' &&
        r.weaponsOnline &&
        ship.weapons?.hasRailgun &&
        ship.weaponsInput.railgunOrderActive &&
        resolvedRailgun &&
        rgLead &&
        (ship.weapons.railgunHardware?.health ?? 100) > 0
      ) {
        if (ship.weapons.mainGun) {
          const al = ship.weapons.getMainGunAlignment(ship.body, rgLead.aimAngle, rgLead.aimPitch);
          if ((ship.weapons.chargeProgress ?? 0) >= 1.0 && (ship.weapons.railgunCooldown ?? 0) <= 0) {
            if (al.inCone) {
              const slug = ship.weapons.releaseRailgun(
                ship.body,
                rgLead.aimAngle,
                ship.powerMap.weapons_railgun || 0,
                rgLead.aimPitch
              );
              if (slug) {
                if (!this.projectiles.includes(slug)) this.projectiles.push(slug);
                const firedEv = {
                  type: 'railgun_fired',
                  shipId: ship.id,
                  pos: { ...ship.body.pos },
                  ...(slug.muzzlePos ? { muzzlePos: { ...slug.muzzlePos } } : {}),
                  aimAngle: slug.aimAngle,
                  aimPitch: slug.aimPitch ?? 0,
                  railgunAngle: slug.aimAngle !== undefined ? slug.aimAngle : ship.weapons.railgunAngle,
                  railgunPitch: slug.aimPitch !== undefined ? slug.aimPitch : (ship.weapons.railgunPitch || 0),
                };
                if (slug.mainGun) firedEv.mainGun = true;
                this.emitEvent(firedEv);
              }
              ship.weaponsInput.railgunOrderActive = false;
              ship.weaponsInput.railgunTarget = null;
              ship.weaponsInput.chargingRailgun = false;
              ship._mainGunAimOverride = null;
            } else {
              ship.mainGunAlignRequest = Math.max(ship.mainGunAlignRequest || 0, 1.5);
            }
          } else if ((ship.weapons.charging || (ship.weapons.chargeProgress ?? 0) > 0) && !al.inCone) {
            ship.mainGunAlignRequest = Math.max(ship.mainGunAlignRequest || 0, 1.5);
          }
        } else if ((ship.weapons.chargeProgress ?? 0) >= 1.0 && (ship.weapons.railgunCooldown ?? 0) <= 0) {
          const bp = ship.weapons.railgunPitch || 0;
          const ba = ship.weapons.railgunAngle;
          const bx = Math.cos(bp) * Math.cos(ba);
          const by = Math.cos(bp) * Math.sin(ba);
          const bz = Math.sin(bp);
          const dx = Math.cos(rgLead.aimPitch) * Math.cos(rgLead.aimAngle);
          const dy = Math.cos(rgLead.aimPitch) * Math.sin(rgLead.aimAngle);
          const dz = Math.sin(rgLead.aimPitch);
          const dot = bx * dx + by * dy + bz * dz;
          const angErr = Math.acos(Math.min(1, Math.max(-1, dot)));
          if (ship.weapons.railgunJammed || angErr <= 0.04) {
            const slug = ship.weapons.releaseRailgun(
              ship.body,
              ship.weapons.railgunAngle,
              ship.powerMap.weapons_railgun || 0,
              ship.weapons.railgunPitch || 0
            );
            if (slug) {
              if (!this.projectiles.includes(slug)) this.projectiles.push(slug);
              this.emitEvent({
                type: 'railgun_fired',
                shipId: ship.id,
                pos: { ...ship.body.pos },
                ...(slug.muzzlePos ? { muzzlePos: { ...slug.muzzlePos } } : {}),
                aimAngle: slug.aimAngle,
                aimPitch: slug.aimPitch ?? 0,
                railgunAngle: ship.weapons.railgunAngle,
                railgunPitch: ship.weapons.railgunPitch || 0,
              });
            }
            ship.weaponsInput.railgunOrderActive = false;
            ship.weaponsInput.railgunTarget = null;
            ship.weaponsInput.chargingRailgun = false;
          }
        }
      }

      // Refresh continuous laser lead using post-step ship position before firing
      if (ship.weaponsInput.laserTarget && resolvedLaser) {
        const laserLeadPost = computeTargetLeadAim(
          ship.body.pos,
          ship.body.vel,
          resolvedLaser.pos,
          resolvedLaser.vel,
          ship.weapons.laserMuzzleSpeed || LASER_MUZZLE_SPEED,
          false
        );
        if (!getWeaponRangeState('laser', laserLeadPost.distance, resolvedLaser.type, ship).inRange) {
          ship.weaponsInput.laserTarget = null;
          ship.weaponsInput.firingLaser = false;
          ship._laserAimOverride = null;
          resolvedLaser = null;
        } else {
          ship._laserAimOverride = {
            aimAngle: laserLeadPost.aimAngle,
            aimPitch: laserLeadPost.aimPitch,
            distance: laserLeadPost.distance,
          };
          ship.weaponsInput.aimAngle = laserLeadPost.aimAngle;
          ship.weaponsInput.aimPitch = laserLeadPost.aimPitch;
        }
      }

      // Continuous laser fire if commanded
      if (this.state === 'playing' && r.weaponsOnline && ship.weapons.hasLasers && ship.weaponsInput.firingLaser) {
        if (ship.weapons.turrets) {
          if (ship.weapons.hasReadyLaserTurret(ship.powerMap)) {
            this.fireLaserAndEmit(ship, ship.powerMap);
          }
        } else if (ship.weapons.cooldown <= 0) {
          const laserPower = ship.powerMap.weapons_laser || 0;
          if (laserPower > 0) {
            this.fireLaserAndEmit(ship, laserPower);
          }
        }
      }

      // Prune queued flak targets and auto-fire when an ordered torpedo enters effective burst radius
      if (Array.isArray(ship.weaponsInput.flakTargets) && ship.weaponsInput.flakTargets.length > 0) {
        const liveEnemyTorps = new Map();
        for (const p of this.projectiles) {
          if ((p.type === 'torpedo' || p.torpedoType) && !p.destroyed && p.shooterId !== ship.id) {
            liveEnemyTorps.set(p.id, p);
          }
        }
        ship.weaponsInput.flakTargets = ship.weaponsInput.flakTargets.filter(id => liveEnemyTorps.has(id));
        if (this.state === 'playing' && r.weaponsOnline && ship.weaponsInput.flakTargets.length > 0) {
          const flakStatus = ship.weapons.getFlakStatus(ship.powerMap);
          if (flakStatus.online) {
            let triggerTorp = null;
            for (const id of ship.weaponsInput.flakTargets) {
              const t = liveEnemyTorps.get(id);
              if (!t || !t.pos) continue;
              const d = Math.hypot(
                t.pos.x - ship.body.pos.x,
                t.pos.y - ship.body.pos.y,
                (t.pos.z ?? 0) - (ship.body.pos.z ?? 0)
              );
              if (ship.weapons.dualFlak && flakStatus.sides) {
                const sideReady = ['port', 'starboard'].some((side) => {
                  const st = flakStatus.sides[side];
                  return st?.ready && d <= st.effectiveRadius && ship.weapons.isTargetInFlakSideArc(ship.body, t.pos, side);
                });
                if (sideReady) {
                  triggerTorp = t;
                  break;
                }
              } else if (
                ship.weapons.flakCooldown <= 0 &&
                d <= flakStatus.effectiveRadius &&
                (!ship.weapons.pdcs || ship.weapons.getPdcBearingMounts(ship.body, t.pos).length > 0)
              ) {
                triggerTorp = t;
                break;
              }
            }
            if (triggerTorp) {
              this.fireFlakAndEmit(ship, { targetPos: triggerTorp.pos });
              ship.weaponsInput.flakTargets = ship.weaponsInput.flakTargets.filter(id => {
                const t = liveEnemyTorps.get(id);
                return Boolean(t && !t.destroyed);
              });
            }
          }
        }
      }
    }

    // 3b. Calculate Lead Targeting Reticles
    for (const ship of shipList) {
      if (ship.destroyed || ship.withdrawn) {
        ship.leadTarget = null;
        continue;
      }
      const targetShip = this.resolveHelmTargetShip(ship).ship;
      ship.leadTarget = (targetShip && this.isHostileVisibleTo(ship, targetShip))
        ? calculateLeadTarget(
          ship.body.pos, ship.body.vel,
          targetShip.body.pos, targetShip.body.vel,
          ship.weapons?.laserMuzzleSpeed || LASER_MUZZLE_SPEED
        )
        : null;
    }

    // 3c. Sector clock, Roche tidal shatter, asteroid fragment drift and rock-bit lifetime
    this.sector.time = (this.sector.time || 0) + simDt;
    if (!this.sector.asteroidFragments) this.sector.asteroidFragments = [];
    const rocheRes = applyRocheTidalShatter({
      asteroids: this.sector.asteroids,
      fragments: this.sector.asteroidFragments,
      wells: this.sector.gravityWells,
      sectorTime: this.sector.time || 0,
      rng: this.rng || Math.random,
    });
    if (rocheRes.spawnedChunks && rocheRes.spawnedChunks.length > 0) {
      this.pushDynamicChunks(rocheRes.spawnedChunks);
    }
    for (const astInfo of rocheRes.shatteredAsteroids || []) {
      const astObj = (this.sector.asteroids || []).find((a) => a.id === astInfo.asteroidId);
      this.emitEvent({
        type: 'asteroid_destroyed',
        asteroidId: astInfo.asteroidId,
        wellId: astInfo.wellId,
        pos: astInfo.pos,
        radius: astObj?.radius,
        debrisCount: astInfo.spawnedChunks?.length || 0,
        fragmentIds: (astInfo.spawnedFragments || []).map((f) => f.id),
        cause: 'roche_tidal',
      });
    }
    for (const fragInfo of rocheRes.shatteredFragments || []) {
      const fragObj = (this.sector.asteroidFragments || []).find((f) => f.id === fragInfo.fragmentId);
      this.emitEvent({
        type: 'asteroid_fragment_destroyed',
        fragmentId: fragInfo.fragmentId,
        parentId: fragObj?.parentId,
        wellId: fragInfo.wellId,
        pos: fragInfo.pos,
        radius: fragObj?.radius,
        debrisCount: fragInfo.spawnedChunks?.length || 0,
        cause: 'roche_tidal',
      });
    }
    this.updateDebrisWormholes(simDt);
    updateAsteroidFragments(this.sector.asteroidFragments, simDt, this.sector.gravityWells, this.sector.arenaRadius || ARENA_RADIUS);
    updateAsteroidBodies(this.sector.asteroids, simDt, this.sector.gravityWells, this.sector.arenaRadius || ARENA_RADIUS);
    ageDynamicDebris(this.sector.dynamicDebrisChunks, simDt);
    while ((this.sector.dynamicDebrisChunks?.length || 0) > DYNAMIC_DEBRIS_MAX) this.sector.dynamicDebrisChunks.shift();

    // 4. Update Projectiles & Ballistic flight
    const allDebrisChunks = [
      ...(this.sector.debrisFields?.flatMap(f => f.debrisChunks) || []),
      ...(this.sector.dynamicDebrisChunks || []),
    ];
    const activeTargetShips = shipList.filter(s => !s.destroyed && !s.withdrawn && !isShipIntangible(s));
    const projUpdater = shipList.find(s => s?.weapons)?.weapons;
    this.projectiles = projUpdater
      ? projUpdater.updateProjectiles(
      this.projectiles,
      simDt,
      activeTargetShips,
      this.sector.gravityWells,
      this.sector.ionNebulae,
      allDebrisChunks,
      this.rng || Math.random,
      {
        asteroids: this.sector.asteroids,
        asteroidFragments: this.sector.asteroidFragments,
        munitionsDerelict: this.sector.munitionsDerelict,
      }
    )
      : this.projectiles;
    const projectileArenaRadius = this.sector?.arenaRadius || ARENA_RADIUS;
    if (this.projectiles && this.projectiles.length > 0) {
      for (const p of this.projectiles) {
        if (Math.hypot(p.pos.x, p.pos.y, p.pos.z || 0) > projectileArenaRadius) {
          p.destroyed = true;
        }
      }
      this.projectiles = this.projectiles.filter(p => !p.destroyed);
    }

    // 5. Projectile Impacts (Asteroids & Ships)
    for (const p of this.projectiles) {
      if (p.destroyed) continue;

      // Check collisions against active (non-destroyed) asteroids
      if (this.sector.asteroids && this.sector.asteroids.length > 0) {
        for (const ast of this.sector.asteroids) {
          if (ast.destroyed) continue;

          const projRadius = p.radius || 6;
          const hitRadius = ast.radius + projRadius;
          const dist = Math.hypot(p.pos.x - ast.pos.x, p.pos.y - ast.pos.y, (p.pos.z ?? 0) - (ast.pos.z ?? 0));

          if (dist <= hitRadius) {
            p.destroyed = true;

            const damage = p.type === 'railgun' ? Math.max((p.damage || 250) * 3, 600) : (p.type === 'torpedo' ? (p.damage || 400) : (p.damage || 18));
            const impactPos = { x: p.pos.x, y: p.pos.y, z: p.pos.z || 0 };

            const res = damageAsteroid(ast, damage, impactPos, {
              chipDebris: p.type === 'torpedo',
              shatter: p.type === 'railgun',
              pinpointThermal: p.type === 'laser' || p.type === 'railgun',
              sectorTime: this.sector.time || 0,
              rng: this.rng || Math.random,
            });
            if (res.hit && !res.destroyed && p.type === 'torpedo') {
              ensureAsteroidBody(ast);
              const pv = p.vel || { x: 0, y: 0, z: 0 };
              applyImpulseToAsteroid(ast, {
                x: TORPEDO_ASTEROID_MASS * (pv.x - ast.vel.x),
                y: TORPEDO_ASTEROID_MASS * (pv.y - ast.vel.y),
                z: TORPEDO_ASTEROID_MASS * ((pv.z || 0) - ast.vel.z),
              }, impactPos);
            }
            if (res.hit) {
              this.pushDynamicChunks(res.spawnedChunks);
              if (res.spawnedFragments && res.spawnedFragments.length > 0) {
                if (!this.sector.asteroidFragments) this.sector.asteroidFragments = [];
                for (const frag of res.spawnedFragments) this.sector.asteroidFragments.push(frag);
              }

              const hitEv = {
                type: 'asteroid_hit',
                asteroidId: ast.id,
                pos: impactPos,
                hp: ast.hp,
                maxHp: ast.maxHp,
              };
              if (res.oreCleave?.hit) hitEv.oreCleave = res.oreCleave;
              this.emitEvent(hitEv);

              if (res.destroyed) {
                const destroyEv = {
                  type: 'asteroid_destroyed',
                  asteroidId: ast.id,
                  pos: { ...ast.pos },
                  radius: ast.radius,
                  debrisCount: res.spawnedChunks.length,
                  fragmentIds: (res.spawnedFragments || []).map((f) => f.id),
                  cause: p.type,
                };
                if (res.oreCleave?.hit) destroyEv.oreCleave = res.oreCleave;
                this.emitEvent(destroyEv);
              }
            }
            break;
          }
        }
      }

      if (p.destroyed) continue;

      // Check collisions against live asteroid fragments
      const liveFragments = this.sector.asteroidFragments;
      if (liveFragments && liveFragments.length > 0) {
        for (const frag of liveFragments) {
          if (frag.destroyed) continue;
          const hitRadius = frag.radius + (p.radius || 6);
          const dist = Math.hypot(p.pos.x - frag.pos.x, p.pos.y - frag.pos.y, (p.pos.z ?? 0) - (frag.pos.z ?? 0));
          if (dist <= hitRadius) {
            p.destroyed = true;
            const damage = p.type === 'railgun' ? Math.max((p.damage || 250) * 3, 600) : (p.type === 'torpedo' ? (p.damage || 400) : (p.damage || 18));
            const impactPos = { x: p.pos.x, y: p.pos.y, z: p.pos.z || 0 };
            const fres = damageAsteroidFragment(frag, damage, impactPos, {
              shatter: p.type === 'railgun',
              rng: this.rng || Math.random,
            });
            if (fres.hit) {
              if (fres.destroyed) {
                this.pushDynamicChunks(fres.spawnedChunks);
                this.emitEvent({
                  type: 'asteroid_fragment_destroyed',
                  fragmentId: frag.id,
                  parentId: frag.parentId,
                  pos: { ...frag.pos },
                  radius: frag.radius,
                  debrisCount: fres.spawnedChunks.length,
                  cause: p.type,
                });
                const idx = liveFragments.indexOf(frag);
                if (idx >= 0) liveFragments.splice(idx, 1);
              } else {
                this.emitEvent({
                  type: 'asteroid_fragment_hit',
                  fragmentId: frag.id,
                  parentId: frag.parentId,
                  pos: impactPos,
                  hp: frag.hp,
                  maxHp: frag.maxHp,
                });
              }
            }
            break;
          }
        }
      }

      if (p.destroyed) continue;

      // Munitions derelict (destructible hulk)
      const derelict = this.sector.munitionsDerelict;
      if (derelict && !derelict.destroyed && derelict.pos && (p.type === 'laser' || p.type === 'railgun' || p.type === 'torpedo')) {
        const ddist = Math.hypot(
          p.pos.x - derelict.pos.x,
          p.pos.y - derelict.pos.y,
          (p.pos.z ?? 0) - (derelict.pos.z ?? 0)
        );
        if (ddist <= DERELICT_HIT_RADIUS + (p.radius || 6)) {
          p.destroyed = true;
          const dmg = p.damage || (p.type === 'railgun' ? 250 : (p.type === 'torpedo' ? 400 : 18));
          damageDerelict(derelict, dmg, { cause: p.type, sourceId: p.shooterId ?? null, weapon: p.type });
          this.emitEvent({
            type: 'derelict_hit',
            derelictId: derelict.id,
            pos: { x: p.pos.x, y: p.pos.y, z: p.pos.z ?? 0 },
            hp: derelict.hp,
            maxHp: derelict.maxHp,
            sourceId: p.shooterId ?? null,
            weapon: p.type,
          });
          continue;
        }
      }

      // Outpost Hyperion (Wave Raid defense objective)
      const outpost = this.waveRaid?.active ? this.waveRaid.outpost : null;
      if (outpost && !outpost.destroyed && (p.type === 'laser' || p.type === 'railgun' || p.type === 'torpedo')) {
        const shooter = p.shooterId ? this.ships?.[p.shooterId] : null;
        if (!shooter || (shooter.alliance || shooter.team || shooter.id) !== 'alpha') {
          const odist = Math.hypot(
            p.pos.x - outpost.pos.x,
            p.pos.y - outpost.pos.y,
            (p.pos.z ?? 0) - (outpost.pos.z ?? 0)
          );
          if (odist <= outpost.radius + (p.radius || 6)) {
            p.destroyed = true;
            const dmg = p.damage || (p.type === 'railgun' ? 250 : (p.type === 'torpedo' ? 400 : 18));
            const dres = damageOutpost(outpost, dmg);
            this.emitEvent({
              type: 'outpost_hit',
              pos: { x: p.pos.x, y: p.pos.y, z: p.pos.z ?? 0 },
              hullHp: outpost.hullHp,
              shieldHp: outpost.shieldHp,
              hullDamage: dres.hullDamage,
              shieldAbsorbed: dres.shieldAbsorbed,
            });
            if (dres.destroyedNow) {
              this.emitEvent({ type: 'outpost_destroyed', pos: { ...outpost.pos } });
              this.waveRaid.phase = 'defeat';
              this.waveRaid.banner = 'OUTPOST HYPERION DESTROYED';
              this.winner = 'omega';
              this._enterGameOver();
            }
            continue;
          }
        }
      }

      // Civilian Transport Kobayashi Maru (KM rescue objective)
      const kmTransport = this.kmState && !this.kmState.ended ? this.kmTransport : null;
      if (kmTransport && !kmTransport.destroyed && (p.type === 'laser' || p.type === 'railgun' || p.type === 'torpedo')) {
        const shooter = p.shooterId ? this.ships?.[p.shooterId] : null;
        const shooterAlliance = shooter ? (shooter.alliance || shooter.team || shooter.id) : null;
        if (!shooter || shooterAlliance !== 'alpha' || this.friendlyFire) {
          const kdist = Math.hypot(
            p.pos.x - kmTransport.pos.x,
            p.pos.y - kmTransport.pos.y,
            (p.pos.z ?? 0) - (kmTransport.pos.z ?? 0)
          );
          if (kdist <= kmTransport.radius + (p.radius || 6)) {
            p.destroyed = true;
            const dmg = p.damage || (p.type === 'railgun' ? 250 : (p.type === 'torpedo' ? 400 : 18));
            const kres = damageTransport(kmTransport, dmg);
            this.emitEvent({
              type: 'km_transport_hit',
              pos: { x: p.pos.x, y: p.pos.y, z: p.pos.z ?? 0 },
              hullHp: kmTransport.hullHp,
              shieldHp: kmTransport.shieldHp,
              hullDamage: kres.hullDamage,
              shieldAbsorbed: kres.shieldAbsorbed,
              sourceId: p.shooterId ?? null,
              weapon: p.type,
            });
            continue;
          }
        }
      }

      for (const target of shipList) {
        if (target.destroyed || target.withdrawn || p.shooterId === target.id || isShipIntangible(target)) continue;
        if (!this.friendlyFire && p.shooterId) {
          const shooter = this.ships?.[p.shooterId];
          if (shooter && (shooter.alliance || shooter.team || shooter.id) === (target.alliance || target.team || target.id)) {
            continue;
          }
        }

        const projRadius = p.radius || 6;
        if (shipPointHit(target.body, p.pos, projRadius, { hullOnly: false })) {
          const hasShields = target.hull?.hasShields !== false && target.shields?.hasShields !== false;
          let shieldHit = false;
          if (hasShields && target.shields) {
            const shieldVec = isCapsuleHull(target.body)
              ? shipHitNormal(target.body, p.pos, { hullOnly: false })
              : {
                x: p.pos.x - target.body.pos.x,
                y: p.pos.y - target.body.pos.y,
                z: (p.pos.z ?? 0) - (target.body.pos.z ?? 0),
              };
            const shieldAngle = Math.atan2(shieldVec.y, shieldVec.x);
            const quad = typeof target.body?.getEffectiveQuadrant === 'function'
              ? target.body.getEffectiveQuadrant(shieldVec)
              : target.shields.getQuadrantForAngle?.(shieldAngle, target.body.angle, target.body.rollState);
            const quadHp = typeof target.shields.getEffectiveHp === 'function'
              ? target.shields.getEffectiveHp(quad)
              : (target.shields.systemOnline ? Math.max(0, target.shields.hp?.[quad] ?? 0) : 0);
            shieldHit = quadHp > 0;
          }
          if (!shieldHit && !shipPointHit(target.body, p.pos, projRadius, { hullOnly: true })) {
            continue;
          }
          p.destroyed = true;

          if (p.type === 'laser') {
            const hitVec = isCapsuleHull(target.body)
              ? shipHitNormal(target.body, p.pos)
              : {
                x: p.pos.x - target.body.pos.x,
                y: p.pos.y - target.body.pos.y,
                z: (p.pos.z ?? 0) - (target.body.pos.z ?? 0),
              };
            const hitAngle = Math.atan2(hitVec.y, hitVec.x);
            const totalLaserDmg = (p.damage || 18) * (p.shieldMultiplier || 2.0);
            const quad = typeof target.body?.getEffectiveQuadrant === 'function'
              ? target.body.getEffectiveQuadrant(hitVec)
              : undefined;
            const shieldRes = target.shields.absorbDamage(
              totalLaserDmg,
              hitAngle,
              target.body.angle,
              target.body.rollState,
              quad ? { quadrant: quad } : undefined
            );

            if (shieldRes.overflow > 0) {
              const hullDmg = shieldRes.overflow / (p.shieldMultiplier || 2.0);
              target.hullHp = Math.max(0, target.hullHp - hullDmg);
              target.body.hullHp = target.hullHp;
              if (hullDmg > 0 && target.body?.thrusters && (this.rng || Math.random)() < 0.40) {
                const hwScale = target.hardwareDamageScale ?? target.hull?.hardwareDamageScale ?? HULL_CLASSES[target.hullClass]?.hardwareDamageScale ?? 1.0;
                applyLocalRcsDamage(target.body, hitVec, Math.min(25, Math.max(10, hullDmg * 1.1)) * hwScale, { rng: this.rng || Math.random });
              }
              this.applyHullConduitDamage(target, hullDmg);
            }

            this.emitEvent({
              type: 'laser_hit',
              targetId: target.id,
              pos: { ...p.pos },
              shieldDepleted: shieldRes.shieldDepleted,
            });
          } else if (p.type === 'railgun') {
            const res = applyRailgunImpact(p, target.body, target.shields, target.grid, Math.random, target.weapons, target.hyperspace);
            target.hullHp = target.body.hullHp;
            const hitEv = {
              type: 'railgun_hit',
              targetId: target.id,
              pos: { ...p.pos },
              damagedSubsystem: res.damagedSubsystem,
              brokenTiles: res.brokenTiles?.length || 0,
            };
            if (p.mainGun) hitEv.mainGun = true;
            this.emitEvent(hitEv);
          } else if (p.type === 'torpedo') {
            const res = applyTorpedoImpact(p, target.body, target.shields, target.grid, this.rng || Math.random);
            target.hullHp = target.body.hullHp;
            const threshold = target.conduitDamageThreshold || target.hull?.conduitDamageThreshold || HULL_CLASSES[target.hullClass]?.conduitDamageThreshold || 90;
            const uncountedOverflow = Math.max(0, res.overflow - (res.brokenTiles?.length || 0) * threshold);
            if (uncountedOverflow > 0) {
              this.applyHullConduitDamage(target, uncountedOverflow);
            }
            this.emitEvent({
              type: 'torpedo_hit',
              targetId: target.id,
              pos: { ...p.pos },
              empApplied: res.empApplied,
              shooterId: p.shooterId ?? null,
            });
          }

          // Killing Blow Check
          if (target.hullHp <= 0 && !target.destroyed) {
            this.destroyShip(target, { cause: p.type || 'projectile', killerId: p.shooterId || p.ownerId || null });
          }
        }
      }
    }

    this.resolveDerelictDetonation();

    // 6. Rigid-Body Collisions
    // Ship-vs-Ship (pairwise across all 2-6 ships)
    for (let si = 0; si < shipList.length; si++) {
      const shipA = shipList[si];
      if (!shipA || shipA.destroyed || shipA.withdrawn || isShipIntangible(shipA)) continue;
      for (let sj = si + 1; sj < shipList.length; sj++) {
        const shipB = shipList[sj];
        if (!shipB || shipB.destroyed || shipB.withdrawn || isShipIntangible(shipB)) continue;
        const col = shipShipContact(shipA.body, shipB.body);

        if (col.hit) {
          const prevAHp = shipA.hullHp;
          const prevBHp = shipB.hullHp;

          const res = resolveImpulse(shipA.body, shipB.body, col.contactPoint, col.normal);

          shipA.hullHp = prevAHp;
          shipA.body.hullHp = prevAHp;
          shipB.hullHp = prevBHp;
          shipB.body.hullHp = prevBHp;

          this.applyCollisionDamage(shipA, col.contactPoint, res.damageA * 0.15, 140);
          this.applyCollisionDamage(shipB, col.contactPoint, res.damageB * 0.15, 140);

          // Push apart
          const sep = col.depth * 0.5;
          shipA.body.pos.x -= col.normal.x * sep;
          shipA.body.pos.y -= col.normal.y * sep;
          shipA.body.pos.z = (shipA.body.pos.z || 0) - (col.normal.z || 0) * sep;
          shipB.body.pos.x += col.normal.x * sep;
          shipB.body.pos.y += col.normal.y * sep;
          shipB.body.pos.z = (shipB.body.pos.z || 0) + (col.normal.z || 0) * sep;

          this.emitEvent({
            type: 'collision',
            subType: 'ship_ship',
            impulse: res.impulseScalar,
            pos: col.contactPoint,
          });

          const scrape = res.impulseScalar > 0
            ? { vtMag: res.tangentialSpeed, vtDir: res.tangentDir }
            : computeContactTangentVelocity(shipA.body, shipB.body, col.contactPoint, col.normal);
          if (scrape.vtMag > 15) {
            this._maybeEmitHullScrape(`ship:${shipA.id}:${shipB.id}`, [shipA.id, shipB.id], col.contactPoint, col.normal, scrape.vtDir, scrape.vtMag);
          }
        }
      }
    }

    // Ship-vs-Asteroid
    for (const ship of shipList) {
      if (ship.destroyed || ship.withdrawn || isShipIntangible(ship)) continue;
      for (const ast of this.sector.asteroids || []) {
        if (ast.destroyed) continue;
        const col = shipContactWith(ship.body, ast.pos, ast.radius);
        if (col.hit) {
          // Two-body elastic impulse: the asteroid is movable (wakes on contact)
          ensureAsteroidBody(ast);
          const cz = col.contactPoint.z ?? 0;
          const rAx = col.contactPoint.x - ship.body.pos.x;
          const rAy = col.contactPoint.y - ship.body.pos.y;
          const rAz = cz - (ship.body.pos.z ?? 0);
          const aRx = col.contactPoint.x - ast.pos.x;
          const aRy = col.contactPoint.y - ast.pos.y;
          const aRz = cz - (ast.pos.z || 0);
          const wShip = getBodyAngularVelocityWorld(ship.body);
          const aw0 = ast.angVel;
          const uAx = (ship.body.vel.x || 0) + (wShip.y * rAz - wShip.z * rAy);
          const uAy = (ship.body.vel.y || 0) + (wShip.z * rAx - wShip.x * rAz);
          const uAz = (ship.body.vel.z || 0) + (wShip.x * rAy - wShip.y * rAx);
          const uBx = (ast.vel.x || 0) + (aw0.y * aRz - aw0.z * aRy);
          const uBy = (ast.vel.y || 0) + (aw0.z * aRx - aw0.x * aRz);
          const uBz = (ast.vel.z || 0) + (aw0.x * aRy - aw0.y * aRx);
          const nx = col.normal.x;
          const ny = col.normal.y;
          const nz = col.normal.z || 0;
          const vClosing = (uAx - uBx) * nx + (uAy - uBy) * ny + (uAz - uBz) * nz;

          let scrapeVel = null;
          if (vClosing > 0) {
            const invMass = 1 / ship.body.mass;
            const rAxN_x = rAy * nz - rAz * ny;
            const rAxN_y = rAz * nx - rAx * nz;
            const rAxN_z = rAx * ny - rAy * nx;
            const aCx = aRy * nz - aRz * ny;
            const aCy = aRz * nx - aRx * nz;
            const aCz = aRx * ny - aRy * nx;
            const invEffMass = invMass
              + (rAxN_x * rAxN_x + rAxN_y * rAxN_y + rAxN_z * rAxN_z) / ship.body.inertia
              + 1 / ast.mass + (aCx * aCx + aCy * aCy + aCz * aCz) / ast.inertia;
            const J = (1 + 0.65) * vClosing / invEffMass;

            const jnShip = { x: -J * nx, y: -J * ny, z: -J * nz };
            ship.body.vel.x += jnShip.x * invMass;
            ship.body.vel.y += jnShip.y * invMass;
            ship.body.vel.z = (ship.body.vel.z || 0) + jnShip.z * invMass;
            apply3DRotationalImpulse(ship.body, jnShip, col.contactPoint);

            applyImpulseToAsteroid(ast, { x: J * nx, y: J * ny, z: J * nz }, col.contactPoint);

            // Friction from the tangential relative velocity at the contact (post normal impulse)
            scrapeVel = computeContactTangentVelocity(ship.body, ast, col.contactPoint, col.normal);
            if (scrapeVel.vtMag > 1e-6) {
              const { x: tx, y: ty, z: tz } = scrapeVel.vtDir;
              const cx = aRy * tz - aRz * ty, cy = aRz * tx - aRx * tz, czT = aRx * ty - aRy * tx;
              const kt = invMass + 1 / ast.mass + (cx * cx + cy * cy + czT * czT) / ast.inertia;
              const jt = Math.min(ROCK_FRICTION * J, scrapeVel.vtMag / kt);
              if (jt > 0) {
                const jtShip = { x: -jt * tx, y: -jt * ty, z: -jt * tz };
                ship.body.vel.x += jtShip.x * invMass;
                ship.body.vel.y += jtShip.y * invMass;
                ship.body.vel.z = (ship.body.vel.z || 0) + jtShip.z * invMass;
                apply3DRotationalImpulse(ship.body, jtShip, col.contactPoint);
                applyImpulseToAsteroid(ast, { x: jt * tx, y: jt * ty, z: jt * tz }, col.contactPoint);
              }
            }

            const rawDamage = Math.max(0, vClosing * 1.6);
            this.applyCollisionDamage(ship, col.contactPoint, rawDamage, 160);
          } else {
            scrapeVel = computeContactTangentVelocity(ship.body, ast, col.contactPoint, col.normal);
          }

          if (scrapeVel && scrapeVel.vtMag > 15) {
            this._maybeEmitHullScrape(`ast:${ship.id}:${ast.id}`, [ship.id], col.contactPoint, col.normal, scrapeVel.vtDir, scrapeVel.vtMag);
          }

          // Push ship out
          ship.body.pos.x -= nx * col.depth;
          ship.body.pos.y -= ny * col.depth;
          ship.body.pos.z = (ship.body.pos.z || 0) - nz * col.depth;
        }
      }
    }

    // Ship-vs-Asteroid-Fragment (movable bodies, shield-first damage)
    for (const ship of shipList) {
      if (ship.destroyed || ship.withdrawn || isShipIntangible(ship)) continue;
      for (const frag of this.sector.asteroidFragments || []) {
        if (frag.destroyed) continue;
        const col = shipContactWith(ship.body, frag.pos, frag.radius);
        if (!col.hit) continue;
        const fragBody = {
          pos: frag.pos,
          vel: frag.vel,
          omega: 0,
          mass: frag.mass || 2.0 * frag.radius ** 3,
          inertia: 0.4 * (frag.mass || 2.0 * frag.radius ** 3) * frag.radius * frag.radius,
          armor: 10,
          hullHp: 100,
          isDebris: true,
        };
        const rvx = ship.body.vel.x - frag.vel.x;
        const rvy = ship.body.vel.y - frag.vel.y;
        const rvz = (ship.body.vel.z || 0) - (frag.vel.z || 0);
        const relClosing = rvx * col.normal.x + rvy * col.normal.y + rvz * (col.normal.z || 0);

        const prevShipHp = ship.hullHp;
        const res = resolveImpulse(ship.body, fragBody, col.contactPoint, col.normal);
        ship.hullHp = prevShipHp;
        ship.body.hullHp = prevShipHp;
        frag.vel = fragBody.vel;

        if (relClosing > 0) {
          this.applyCollisionDamage(ship, col.contactPoint, relClosing * 1.6, 140);
        }

        const scrape = res.impulseScalar > 0
          ? { vtMag: res.tangentialSpeed, vtDir: res.tangentDir }
          : computeContactTangentVelocity(ship.body, fragBody, col.contactPoint, col.normal);
        if (scrape.vtMag > 15) {
          this._maybeEmitHullScrape(`frag:${ship.id}:${frag.id}`, [ship.id], col.contactPoint, col.normal, scrape.vtDir, scrape.vtMag);
        }

        ship.body.pos.x -= col.normal.x * col.depth * 0.5;
        ship.body.pos.y -= col.normal.y * col.depth * 0.5;
        ship.body.pos.z = (ship.body.pos.z || 0) - (col.normal.z || 0) * col.depth * 0.5;
        frag.pos.x += col.normal.x * col.depth * 0.5;
        frag.pos.y += col.normal.y * col.depth * 0.5;
        frag.pos.z = (frag.pos.z || 0) + (col.normal.z || 0) * col.depth * 0.5;
      }
    }

    // Ship-vs-Debris & Debris Kinematics
    this.promotePerturbedFieldDebris();
    const sectorTime = this.sector.time || 0;
    const stepDebrisChunk = (chunk, isFieldChunk) => {
      if (isFieldChunk && !chunk.perturbed && chunk.pos0 && chunk.vel0) {
        chunk.pos.x = chunk.pos0.x + chunk.vel0.x * sectorTime;
        chunk.pos.y = chunk.pos0.y + chunk.vel0.y * sectorTime;
        chunk.pos.z = (chunk.pos0.z || 0) + (chunk.vel0.z || 0) * sectorTime;
        chunk.angle = (chunk.angle0 || 0) + (chunk.omega0 || 0) * sectorTime;
      } else {
        // Integrate chunk position
        chunk.pos.x += chunk.vel.x * simDt;
        chunk.pos.y += chunk.vel.y * simDt;
        chunk.pos.z = (chunk.pos.z || 0) + (chunk.vel.z || 0) * simDt;
        chunk.angle += (chunk.omega || 0) * simDt;

        // Apply gravity to debris
        if (this.sector.gravityWells && this.sector.gravityWells.length > 0) {
          applyGravity(chunk, this.sector.gravityWells, simDt);
        }
      }

      // Check collision against ships
      for (const ship of shipList) {
        if (ship.destroyed || ship.withdrawn || isShipIntangible(ship)) continue;
        const col = shipContactWith(ship.body, chunk.pos, chunk.radius || 15);
        if (col.hit) {
          const chunkBody = {
            pos: chunk.pos,
            vel: chunk.vel,
            omega: chunk.omega || 0,
            mass: chunk.mass || 300,
            inertia: 0.5 * (chunk.mass || 300) * (chunk.radius || 15) * (chunk.radius || 15),
            armor: 10,
            hullHp: 100,
            isDebris: true,
          };

          const prevShipHp = ship.hullHp;
          const res = resolveImpulse(ship.body, chunkBody, col.contactPoint, col.normal);
          ship.hullHp = prevShipHp;
          ship.body.hullHp = prevShipHp;

          this.applyCollisionDamage(ship, col.contactPoint, res.impulseScalar * 0.003, 25);

          chunk.vel = chunkBody.vel;
          chunk.omega = chunkBody.omega;
          if (isFieldChunk) chunk.perturbed = true;

          // Separate
          ship.body.pos.x -= col.normal.x * col.depth * 0.5;
          ship.body.pos.y -= col.normal.y * col.depth * 0.5;
          ship.body.pos.z = (ship.body.pos.z || 0) - (col.normal.z || 0) * col.depth * 0.5;
          chunk.pos.x += col.normal.x * col.depth * 0.5;
          chunk.pos.y += col.normal.y * col.depth * 0.5;
          chunk.pos.z = (chunk.pos.z || 0) + (col.normal.z || 0) * col.depth * 0.5;
        }
      }
    };

    for (const df of this.sector.debrisFields || []) {
      for (const chunk of df?.debrisChunks || []) {
        stepDebrisChunk(chunk, true);
      }
    }
    for (const chunk of this.sector.dynamicDebrisChunks || []) {
      stepDebrisChunk(chunk, false);
    }
    this.promotePerturbedFieldDebris();

    // Rock-vs-rock collisions (asteroids, fragments, rock bits), after all positions are current
    if (this.state === 'playing') this.applyRockCollisions();

    // Arena Boundary Containment
    const arenaRadius = this.sector.arenaRadius || ARENA_RADIUS;
    for (const ship of shipList) {
      if (ship.destroyed || isShipIntangible(ship)) continue;
      const distCenter = Math.hypot(ship.body.pos.x, ship.body.pos.y, ship.body.pos.z || 0);
      if (distCenter > arenaRadius) {
        const nx = ship.body.pos.x / distCenter;
        const ny = ship.body.pos.y / distCenter;
        const nz = (ship.body.pos.z || 0) / distCenter;
        ship.body.pos.x = nx * arenaRadius;
        ship.body.pos.y = ny * arenaRadius;
        ship.body.pos.z = nz * arenaRadius;

        const dot = ship.body.vel.x * nx + ship.body.vel.y * ny + (ship.body.vel.z || 0) * nz;
        if (dot > 0) {
          ship.body.vel.x -= 1.65 * dot * nx;
          ship.body.vel.y -= 1.65 * dot * ny;
          ship.body.vel.z = (ship.body.vel.z || 0) - 1.65 * dot * nz;
        }
      }
    }

    // Edge Dampening Field (outer 750m spherical rim)
    for (const ship of shipList) {
      if (ship.destroyed || ship.withdrawn || isShipIntangible(ship)) {
        ship.dampeningFactor = 0;
        ship.inDampeningField = false;
        continue;
      }
      const strength = computeDampeningFieldStrength(ship.body.pos, arenaRadius, DAMPENING_FIELD_WIDTH);
      if (strength > 0) {
        const damp = Math.pow(1 - DAMPENING_FIELD_MAX_RATE * strength, simDt);
        ship.body.vel.x *= damp;
        ship.body.vel.y *= damp;
        ship.body.vel.z = (ship.body.vel.z || 0) * damp;
        ship.body.omega *= damp;
        ship.body.pitchOmega *= damp;
        ship.body.rollOmega *= damp;
        ship.dampeningFactor = strength;
        ship.inDampeningField = true;
      } else {
        ship.dampeningFactor = 0;
        ship.inDampeningField = false;
      }
    }

    // 7. Update World Hazards
    const activeHazardShips = shipList.filter(s => !s.destroyed && !s.withdrawn && !isShipIntangible(s));

    // Ion Nebulae: periodic surges drain shields 50% and scramble Engineer conduits
    const ionSurges = updateIonNebulae(this.sector.ionNebulae, activeHazardShips, simDt, this.rng || Math.random);
    for (const surge of ionSurges) {
      const neb = surge.nebula;
      const shieldDrain = {};
      const scrambledTiles = {};
      for (const entry of surge.ships) {
        shieldDrain[entry.ship.id] = entry.drained || { fore: 0, aft: 0, port: 0, starboard: 0 };
        scrambledTiles[entry.ship.id] = entry.tiles;
      }
      this.emitEvent({
        type: 'ion_surge',
        nebulaId: neb.id,
        pos: { x: neb.pos.x, y: neb.pos.y, z: neb.pos.z || 0 },
        radius: neb.radius,
        surgeCount: neb.surgeCount,
        affectedShipIds: surge.ships.map(entry => entry.ship.id),
        shieldDrain,
        scrambledTiles,
      });
      for (const entry of surge.ships) {
        const ship = entry.ship;
        if (beginIonSurgeReboot(ship, entry.tiles)) {
          this.clearShipActiveInputs(ship);
          ship.body.autoOrientMode = null;
          ship.dampeningFactor = 0;
          ship.inDampeningField = false;
          ship.leadTarget = null;
          const r = this.updateShipSensorFlags(ship);
          ship.shields.setSystemOnline(r.shieldsOnline);
        }
      }
    }

    // Ion surge warning (after updateIonNebulae so timers/counts are current)
    const hazardSet = new Set(activeHazardShips);
    for (const ship of shipList) {
      if (!hazardSet.has(ship)) {
        ship.inNebula = false;
        ship.ionSurgeWarning = null;
        continue;
      }
      let warning = null;
      if (ship.inNebula) {
        for (const neb of this.sector.ionNebulae || []) {
          const interval = neb.surgeInterval;
          const warn = neb.surgeWarningSec;
          if (!(interval > 0)) continue;
          const dx = ship.body.pos.x - neb.pos.x;
          const dy = ship.body.pos.y - neb.pos.y;
          const dz = (ship.body.pos.z || 0) - (neb.pos.z || 0);
          if (Math.hypot(dx, dy, dz) > neb.radius) continue;
          if (neb.surgeTimer >= interval - warn) {
            const timeToSurge = Math.max(0, interval - neb.surgeTimer);
            if (!warning || timeToSurge < warning.timeToSurge) {
              warning = { nebulaId: neb.id, timeToSurge, surgeCount: neb.surgeCount || 0 };
            }
          }
        }
      }
      if (warning) {
        const key = `${warning.nebulaId}:${warning.surgeCount}`;
        if (ship._ionWarnKey !== key) {
          ship._ionWarnKey = key;
          this.emitEvent({
            type: 'ion_surge_warning',
            shipId: ship.id,
            nebulaId: warning.nebulaId,
            timeToSurge: warning.timeToSurge,
            voiceStation: this.getClaxxonStation(ship.team),
          });
        }
        ship.ionSurgeWarning = { nebulaId: warning.nebulaId, timeToSurge: warning.timeToSurge };
      } else {
        ship.ionSurgeWarning = null;
      }
    }

    // Munitions Derelict (resupply status is rebuilt for every ship in range; others are cleared)
    for (const s of shipList) {
      s.resupplyStatus = null;
      if (!hazardSet.has(s) && this.sector.munitionsDerelict?.progressByShip) {
        this.sector.munitionsDerelict.progressByShip[s.id] = 0;
      }
    }
    const derelictEvents = updateMunitionsDerelict(this.sector.munitionsDerelict, activeHazardShips, simDt);
    for (const ev of derelictEvents) {
      this.emitEvent(ev);
    }
    // Covers AI flak and any other damage applied outside the projectile loop
    this.resolveDerelictDetonation();

    // Final killing blow sweep for hazard/collision kills
    for (const ship of shipList) {
      if (ship.hullHp <= 0 && !ship.destroyed) {
        this.destroyShip(ship, { cause: 'hazard_or_collision' });
      }
    }

    // Delayed-fire window: end the match once the dead ship's shots have resolved (or timed out)
    if (
      this.delayedFireActive &&
      this.slowMoTimer <= 0 &&
      (!this.hasPendingDelayedFire() || this.delayedFireElapsed >= DELAYED_FIRE_MAX_SEC)
    ) {
      this._enterGameOver();
      this.delayedFireActive = false;
      for (const s of Object.values(this.ships || {})) {
        this.clearShipActiveInputs(s);
      }
    }

    // 8. Advance tick counter
    this.tick++;

    if (wasPlaying) {
      this.recordReplayFrame(this.state === 'gameover');
      if (this.state === 'gameover') {
        for (const s of Object.values(this.ships || {})) {
          this.clearShipActiveInputs(s);
        }
        this.startReplay();
      }
    }
  }

  /**
   * Computes and synchronizes live sensor/target/view flags on a ship entity.
   */
  updateShipSensorFlags(ship, enemyShip = null) {
    if (!ship) return null;
    const r = applyWormholeRestrictions(getHyperspaceRestrictions(ship), ship);
    const hostiles = this.getHostileShips(ship);
    const visibleHostileIds = [];
    for (const h of hostiles) {
      if (this.isHostileVisibleTo(ship, h, r.targetingOnline)) {
        visibleHostileIds.push(h.id);
      }
    }
    if (visibleHostileIds.length === 0 && enemyShip && this.isHostileVisibleTo(ship, enemyShip, r.targetingOnline)) {
      visibleHostileIds.push(enemyShip.id);
    }
    const helmResolved = this.resolveHelmTargetShip(ship, r.targetingOnline);
    ship.sensorsOnline = r.targetingOnline;
    ship.externalViewsOnline = r.externalViewsOnline;
    ship.visibleHostileIds = visibleHostileIds;
    ship.targetAvailable = visibleHostileIds.length > 0;
    ship.resolvedHelmTargetId = helmResolved.ship?.id ?? null;
    ship.resolvedHelmTargetMode = helmResolved.mode;
    ship.weaponsOnline = Boolean(r.weaponsOnline && !ship.destroyed && ship.hullHp > 0 && !this.isTerminalMatchState());
    return r;
  }

  /**
   * Wire form of a conduit grid, memoized per grid while its live state is unchanged.
   * Returns the SAME marked-immutable object on a cache hit so the delta encoder can
   * skip stringifying it. Drops lastPowerMap (duplicate of ship.powerMap).
   */
  serializeGridWire(grid) {
    if (!this._gridWireCache) this._gridWireCache = new WeakMap();
    const key = gridWireKey(grid);
    const hit = this._gridWireCache.get(grid);
    if (hit && hit.key === key) return hit.wire;
    const g = grid.serialize();
    delete g.lastPowerMap;
    g.tiles = g.tiles.map(row => row.map(t => ({
      ...t,
      empTimer: gridR1(t.empTimer),
      charge: gridR1(t.charge),
      dischargeTimer: gridR1(t.dischargeTimer),
      allocatedPower: gridR3(t.allocatedPower),
    })));
    markWireImmutable(g);
    this._gridWireCache.set(grid, { key, wire: g });
    return g;
  }

  static serializeGridWireNoCharge(grid, cache = staticGridWireNoChargeCache) {
    if (!grid) return null;
    const key = gridWireKeyNoCharge(grid);
    const hit = cache.get(grid);
    if (hit && hit.key === key) return hit.wire;
    const g = grid.serialize();
    delete g.lastPowerMap;
    g.tiles = g.tiles.map(row => row.map(t => ({
      ...t,
      empTimer: gridR1(t.empTimer),
      charge: 0,
      dischargeTimer: 0,
      allocatedPower: gridR3(t.allocatedPower),
    })));
    markWireImmutable(g);
    cache.set(grid, { key, wire: g });
    return g;
  }

  serializeGridWireNoCharge(grid) {
    if (!this._gridWireNoChargeCache) this._gridWireNoChargeCache = new WeakMap();
    return GameRoom.serializeGridWireNoCharge(grid, this._gridWireNoChargeCache);
  }

  static serializeCapacitorStates(grid, cache = staticCapacitorStatesCache) {
    if (!grid || !Array.isArray(grid.tiles)) return [];
    let key = '';
    const states = [];
    const tiles = grid.tiles;
    for (let r = 0; r < tiles.length; r++) {
      const row = tiles[r];
      if (!row) continue;
      for (let c = 0; c < row.length; c++) {
        const t = row[c];
        if (!t || t.type !== 'capacitor') continue;
        const rr = t.row ?? r;
        const cc = t.col ?? c;
        const charge = gridR1(t.charge);
        const discharging = Boolean(t.discharging);
        const dischargeTimer = gridR1(t.dischargeTimer);
        key += `${rr},${cc}:${charge},${discharging ? 1 : 0},${dischargeTimer};`;
        states.push({ r: rr, c: cc, charge, discharging, dischargeTimer });
      }
    }
    const hit = cache.get(grid);
    if (hit && hit.key === key) return hit.wire;
    markWireImmutable(states);
    cache.set(grid, { key, wire: states });
    return states;
  }

  serializeCapacitorStates(grid) {
    if (!this._capacitorStatesCache) this._capacitorStatesCache = new WeakMap();
    return GameRoom.serializeCapacitorStates(grid, this._capacitorStatesCache);
  }

  static serializePowerMapWire(ship, { includePaths = true } = {}, fullCache = staticPowerMapWireFullCache, noPathsCache = staticPowerMapWireNoPathsCache) {
    const pm = ship?.powerMap;
    if (!pm || typeof pm !== 'object') return pm ?? null;
    const cache = includePaths ? fullCache : noPathsCache;
    const cacheKeyObj = ship.grid || ship;
    const key = powerMapWireKey(pm);
    const hit = cache.get(cacheKeyObj);

    if (includePaths) {
      if (
        hit &&
        hit.key === key &&
        hit.powerPathsRef === pm.powerPaths &&
        hit.coolantPathsRef === pm.coolantPaths &&
        hit.reactorCoolantPathRef === pm.reactorCoolantPath &&
        hit.reactorCoolantPathsRef === pm.reactorCoolantPaths
      ) {
        return hit.wire;
      }
      const pathsKey = JSON.stringify([
        pm.powerPaths ?? null,
        pm.coolantPaths ?? null,
        pm.reactorCoolantPath ?? null,
        pm.reactorCoolantPaths ?? null,
      ]);
      if (hit && hit.key === key && hit.pathsKey === pathsKey) {
        hit.powerPathsRef = pm.powerPaths;
        hit.coolantPathsRef = pm.coolantPaths;
        hit.reactorCoolantPathRef = pm.reactorCoolantPath;
        hit.reactorCoolantPathsRef = pm.reactorCoolantPaths;
        return hit.wire;
      }
      const wire = { ...pm };
      delete wire.powerSideReached;
      delete wire.coolantSideReached;
      markWireImmutable(wire);
      cache.set(cacheKeyObj, {
        key,
        pathsKey,
        powerPathsRef: pm.powerPaths,
        coolantPathsRef: pm.coolantPaths,
        reactorCoolantPathRef: pm.reactorCoolantPath,
        reactorCoolantPathsRef: pm.reactorCoolantPaths,
        wire,
      });
      return wire;
    }

    if (hit && hit.key === key) {
      return hit.wire;
    }
    const wire = { ...pm };
    delete wire.powerSideReached;
    delete wire.coolantSideReached;
    delete wire.powerPaths;
    delete wire.coolantPaths;
    delete wire.reactorCoolantPath;
    delete wire.reactorCoolantPaths;
    markWireImmutable(wire);
    cache.set(cacheKeyObj, { key, wire });
    return wire;
  }

  serializePowerMapWire(ship, options = {}) {
    if (!this._powerMapWireFullCache) this._powerMapWireFullCache = new WeakMap();
    if (!this._powerMapWireNoPathsCache) this._powerMapWireNoPathsCache = new WeakMap();
    return GameRoom.serializePowerMapWire(ship, options, this._powerMapWireFullCache, this._powerMapWireNoPathsCache);
  }

  /**
   * Serializes the wormhole transit state of a ship (plain {x,y,z} copies).
   */
  serializeWormhole(ship) {
    const w = ship?.wormhole || createWormholeState();
    const cp = (p) => (p ? { x: p.x, y: p.y, z: p.z || 0 } : null);
    return {
      state: w.state,
      timer: w.timer,
      duration: w.duration,
      progress: w.duration > 0 ? Math.min(1, Math.max(0, w.timer / w.duration)) : 0,
      entryWellId: w.entryWellId,
      exitWellId: w.exitWellId,
      entryPos: cp(w.entryPos),
      entryWellPos: cp(w.entryWellPos),
      exitWellPos: cp(w.exitWellPos),
      exitPos: cp(w.exitPos),
      exitDir: cp(w.exitDir),
      exitSpeed: w.exitSpeed,
      cooldown: w.cooldown,
      transitCount: w.transitCount,
    };
  }

  /**
   * Serializes a ship entity for snapshot broadcasting.
   */
  serializeShip(ship) {
    if (!ship) return null;
    const hs = ship.hyperspace || {};
    const hsDurations = getHyperspaceRebootDurations(ship);
    const enemyShip = this.resolveHelmTargetShip(ship).ship || this.getHostileShips(ship)[0] || null;
    const r = this.updateShipSensorFlags(ship, enemyShip);
    const targetAvailable = ship.targetAvailable;
    const flakStatus = typeof ship.weapons?.getFlakStatus === 'function'
      ? ship.weapons.getFlakStatus(ship.powerMap)
      : {
        online: (ship.weapons?.flakHardware?.health ?? 100) > 0 && (ship.powerMap?.weapons_flak ?? 0) > 0 && !ship.weapons?.flakThermal?.failed,
        health: ship.weapons?.flakHardware?.health ?? 100,
        effectiveness: 1,
        effectiveRadius: ship.weapons?.burstRadius ?? 300,
      };
    const shieldSnap = typeof ship.shields?.getSnapshot === 'function' ? ship.shields.getSnapshot() : null;
    const quadMap = (fn) => Object.fromEntries(['fore', 'aft', 'port', 'starboard'].map((q) => [q, fn(q)]));
    const serThermal = (heat, overheated, tState) => ({
      heat: roundOpt(heat, 2),
      overheated,
      unsafeTime: roundOpt(tState?.unsafeTime ?? 0, 2),
      failureChance: roundOpt(tState?.failureChance ?? 0, 3),
      failed: Boolean(tState?.failed),
    });
    const shipSnap = {
      id: ship.id,
      name: ship.name,
      team: ship.team,
      alliance: ship.alliance || ship.team || ship.id,
      designatedTargetId: ship.designatedTargetId ?? null,
      resolvedHelmTargetId: ship.resolvedHelmTargetId ?? null,
      resolvedHelmTargetMode: ship.resolvedHelmTargetMode ?? 'NONE',
      visibleHostileIds: ship.visibleHostileIds || [],
      ...(ship.bridgeCombos ? { bridgeCombos: serializeBridgeCombos(ship.bridgeCombos, ship.hullClass) } : {}),
      hullClass: ship.hullClass,
      modules: ship.modules,
      ...(ship.shields?.hasShields === false ? { hasShields: false } : {}),
      ...(ship.weapons?.hasRailgun === false ? { hasRailgun: false } : {}),
      ...(ship.weapons?.hasFlak === false ? { hasFlak: false } : {}),
      ...(ship.hull?.hasHyperspace === false ? { hasHyperspace: false } : {}),
      pos: roundPos(ship.body.pos, 1),
      vel: roundPos(ship.body.vel, 1),
      angle: roundStep(ship.body.angle, 0.0005),
      omega: roundStep(ship.body.omega, 0.0005),
      pitch: roundStep(ship.body.pitch || 0, 0.0005),
      pitchOmega: roundStep(ship.body.pitchOmega || 0, 0.0005),
      rollAngle: roundStep(ship.body.rollAngle, 0.0005),
      rollOmega: roundStep(ship.body.rollOmega, 0.0005),
      rollState: ship.body.rollState,
      stopRollActive: ship.body.stopRollActive,
      autoOrientMode: ship.body.autoOrientMode,
      turnAndBurn: Boolean(ship.body.turnAndBurn),
      autoDodge: Boolean(ship.body.autoDodge),
      targetAvailable,
      sensorsOnline: r.targetingOnline,
      externalViewsOnline: r.externalViewsOnline,
      weaponsOnline: Boolean(r.weaponsOnline && !ship.destroyed && ship.hullHp > 0 && !this.isTerminalMatchState()),
      sasActive: ship.body.sasActive,
      thrusters: ship.body.thrusters
        ? Object.fromEntries(Object.entries(ship.body.thrusters).map(([k, t]) => [k, t ? { ...t, throttle: roundN(t.throttle ?? 0, 3) } : t]))
        : ship.body.thrusters,
      mainDrive: roundField(roundField(roundField(roundField({
        ...ship.body.mainDrive,
        gimbalYaw: ship.body.mainDrive?.gimbalYaw ?? 0,
        gimbalPitch: ship.body.mainDrive?.gimbalPitch ?? 0,
        heat: ship.body.mainDrive?.heat ?? 0,
        overheated: Boolean(ship.body.mainDrive?.overheated),
      }, 'throttle', 4), 'gimbalYaw', 4), 'gimbalPitch', 4), 'heat', 2),
      mainThrottle: roundN(ship.body.mainDrive?.throttle ?? 0, 4),
      hullHp: ship.hullHp,
      maxHullHp: ship.maxHullHp,
      armor: ship.armor,
      destroyed: ship.destroyed,
      ...(ship.withdrawn ? { withdrawn: true } : {}),
      wormhole: this.serializeWormhole(ship),
      hyperspace: {
        hasHyperspace: shipHasHyperspace(ship),
        state: hs.state || 'ready',
        charge: hs.charge || 0,
        jumpTimer: hs.jumpTimer || 0,
        jumpDuration: HYPERSPACE_JUMP_DURATION,
        rebootTimer: hs.rebootTimer || 0,
        rebootCause: hs.rebootCause || 'hyperspace',
        rebootDuration: roundN(hsDurations.totalSec, 2),
        stage1Sec: roundN(hsDurations.stage1Sec, 2),
        stage1Online: r.enginesOnline,
        stage2Online: r.targetingOnline,
        health: Math.round(hs.health ?? 100),
        maxHealth: hs.maxHealth ?? 100,
        heat: roundOpt(hs.heat ?? 0, 2),
        overheated: Boolean(hs.overheated),
        unsafeTime: roundOpt(hs.unsafeTime ?? 0, 2),
        failureChance: roundOpt(hs.failureChance ?? 0, 3),
        failed: Boolean(hs.failed),
        originPos: hs.originPos ? { ...hs.originPos } : null,
        destinationPos: hs.destinationPos ? { ...hs.destinationPos } : null,
        warpHeadingAngle: hs.warpHeadingAngle || 0,
        warpHeadingPitch: hs.warpHeadingPitch || 0,
      },
      thermal: {
        rcs: ship.body.rcsThermal
          ? {
            ...ship.body.rcsThermal,
            ...serThermal(ship.body.rcsThermal.heat, ship.body.rcsThermal.overheated, ship.body.rcsThermal),
          }
          : ship.body.rcsThermal,
        mainDrive: serThermal(ship.body.mainDrive.heat, ship.body.mainDrive.overheated, ship.body.mainDrive),
        sas: roundField(ship.body.sasThermal ? { ...ship.body.sasThermal } : ship.body.sasThermal, 'heat', 2),
        laser: serThermal(ship.weapons.heat, ship.weapons.overheated, ship.weapons.laserThermal),
        railgun: serThermal(ship.weapons.railgunHeat, ship.weapons.railgunOverheated, ship.weapons.railgunThermal),
        torpedo: serThermal(ship.weapons.torpedoHeat, ship.weapons.torpedoOverheated, ship.weapons.torpedoThermal),
        flak: serThermal(
          ship.weapons.flakHeat ?? ship.weapons.flakThermal?.heat ?? 0,
          Boolean(ship.weapons.flakOverheated ?? ship.weapons.flakThermal?.overheated),
          ship.weapons.flakThermal
        ),
        shields: {
          heat: roundOpt(ship.shields.heat, 2),
          overheated: ship.shields.overheated,
          unsafeTime: quadMap((q) => roundOpt(shieldSnap ? shieldSnap.unsafeTime?.[q] : (ship.shields.thermal?.[q]?.unsafeTime ?? 0), 2)),
          failureChance: quadMap((q) => roundOpt(shieldSnap ? shieldSnap.failureChance?.[q] : (ship.shields.thermal?.[q]?.failureChance ?? 0), 3)),
          failed: quadMap((q) => Boolean(shieldSnap ? shieldSnap.failed?.[q] : ship.shields.thermal?.[q]?.failed)),
        },
      },
      shields: {
        hasShields: Boolean(ship.shields?.hasShields),
        hp: Object.fromEntries(Object.entries(ship.shields.hp || {}).map(([q, v]) => [q, roundOpt(v, 2)])),
        maxHp: { ...ship.shields.maxHp },
        capHp: quadMap((q) => roundOpt(shieldSnap ? shieldSnap.capHp?.[q] : (ship.shields.getQuadrantCapHp?.(q) ?? ship.shields.maxHp?.[q] ?? 100), 2)),
        emitterHealth: quadMap((q) => roundOpt(shieldSnap ? shieldSnap.emitterHealth?.[q] : (ship.shields.emitterHealth?.[q] ?? 100), 2)),
        hardness: quadMap((q) => roundOpt(shieldSnap ? shieldSnap.hardness?.[q] : (ship.shields.getQuadrantHardness?.(q) ?? 1), 3)),
        failed: quadMap((q) => Boolean(shieldSnap ? shieldSnap.failed?.[q] : ship.shields.thermal?.[q]?.failed)),
        power: { ...(ship.shields.power || {}) },
        coolant: { ...(ship.shields.coolant || {}) },
        discharging: {
          fore: typeof ship.shields.isQuadrantDischarging === 'function' ? ship.shields.isQuadrantDischarging('fore') : false,
          aft: typeof ship.shields.isQuadrantDischarging === 'function' ? ship.shields.isQuadrantDischarging('aft') : false,
          port: typeof ship.shields.isQuadrantDischarging === 'function' ? ship.shields.isQuadrantDischarging('port') : false,
          starboard: typeof ship.shields.isQuadrantDischarging === 'function' ? ship.shields.isQuadrantDischarging('starboard') : false,
        },
        online: {
          fore: typeof ship.shields.isQuadrantOnline === 'function'
            ? ship.shields.isQuadrantOnline('fore')
            : (typeof ship.shields.isQuadrantPowered === 'function' ? ship.shields.isQuadrantPowered('fore') : true),
          aft: typeof ship.shields.isQuadrantOnline === 'function'
            ? ship.shields.isQuadrantOnline('aft')
            : (typeof ship.shields.isQuadrantPowered === 'function' ? ship.shields.isQuadrantPowered('aft') : true),
          port: typeof ship.shields.isQuadrantOnline === 'function'
            ? ship.shields.isQuadrantOnline('port')
            : (typeof ship.shields.isQuadrantPowered === 'function' ? ship.shields.isQuadrantPowered('port') : true),
          starboard: typeof ship.shields.isQuadrantOnline === 'function'
            ? ship.shields.isQuadrantOnline('starboard')
            : (typeof ship.shields.isQuadrantPowered === 'function' ? ship.shields.isQuadrantPowered('starboard') : true),
        },
      },
      weapons: {
        hasLasers: Boolean(ship.weapons.hasLasers),
        ...(ship.weapons?.hasRailgun === false ? { hasRailgun: false } : {}),
        ...(ship.weapons?.hasFlak === false ? { hasFlak: false } : {}),
        heat: roundOpt(ship.weapons.heat, 3),
        maxHeat: ship.weapons.maxHeat,
        overheated: ship.weapons.overheated,
        railgunHeat: roundOpt(ship.weapons.railgunHeat, 3),
        railgunOverheated: ship.weapons.railgunOverheated,
        torpedoHeat: roundOpt(ship.weapons.torpedoHeat, 3),
        torpedoOverheated: ship.weapons.torpedoOverheated,
        charging: ship.weapons.charging,
        chargeProgress: floorProgress(ship.weapons.chargeProgress),
        magazine: ship.weapons.magazine,
        maxMagazine: ship.weapons.maxMagazine,
        torpedoType: ship.weapons.torpedoType,
        cooldown: roundOpt(ship.weapons.cooldown, 3),
        railgunCooldown: roundOpt(ship.weapons.railgunCooldown, 3),
        torpedoCooldown: roundOpt(ship.weapons.torpedoCooldown, 3),
        ...(Array.isArray(ship.weapons.torpedoTubeCooldowns)
          ? {
              torpedoTubeCooldowns: ship.weapons.torpedoTubeCooldowns.map((c) => roundN(c, 2)),
              torpedoTubesReady: ship.weapons.torpedoTubeCooldowns.filter((c) => c <= 0).length,
            }
          : {}),
        flakCooldown: roundOpt(ship.weapons.flakCooldown, 3),
        targetedSubsystem: ship.weapons.targetedSubsystem,
        railgunAngle: roundOpt(ship.weapons.railgunAngle, 4),
        railgunLocalAngle: roundOpt(ship.weapons.railgunLocalAngle, 4),
        railgunTargetAngle: roundOpt(ship.weapons.railgunTargetAngle, 4),
        railgunPitch: roundN(ship.weapons.railgunPitch || 0, 4),
        railgunLocalPitch: roundN(ship.weapons.railgunLocalPitch || 0, 4),
        railgunTargetPitch: roundN(ship.weapons.railgunTargetPitch || 0, 4),
        railgunSlewRate: roundOpt(ship.weapons.railgunSlewRate, 4),
        railgunJammed: ship.weapons.railgunJammed,
        turretPitch: roundN(ship.weapons.turretPitch || 0, 4),
        aimPitch: roundN(ship.weaponsInput?.aimPitch || 0, 4),
        laserHealth: ship.weapons.laserHardware?.health ?? 100,
        railgunHealth: ship.weapons.railgunHardware?.health ?? 100,
        stabilizerHealth: ship.weapons.stabilizerHardware?.health ?? 100,
        torpedoHealth: ship.weapons.torpedoHardware?.health ?? 100,
        flakHealth: flakStatus.health,
        flakOnline: Boolean(r.weaponsOnline && flakStatus.online),
        flakEffectiveness: r.weaponsOnline ? roundN(flakStatus.effectiveness, 3) : 0,
        stabilizerPowered: Boolean(r.sasOnline),
        stabilizerPower: r.sasOnline ? 1.0 : 0,
        laserMaxRange: ship.weapons.laserMaxRange ?? 1500,
        ...(ship.weapons.torpedoConeHalfAngle > 0
          ? { torpedoConeHalfAngle: roundN(ship.weapons.torpedoConeHalfAngle, 4) }
          : {}),
        railgunMaxRange: ship.weapons.railgunMaxRange ?? 4500,
        flakBurstRadius: (r.weaponsOnline && flakStatus.online) ? roundN(flakStatus.effectiveRadius, 1) : 0,
        activeOrders: {
          laserTarget: ship.weaponsInput?.laserTarget ? { ...ship.weaponsInput.laserTarget } : null,
          railgunTarget: (ship.weaponsInput?.railgunOrderActive && ship.weaponsInput?.railgunTarget)
            ? { ...ship.weaponsInput.railgunTarget }
            : null,
          flakTargets: [...(ship.weaponsInput?.flakTargets || [])],
        },
        ...this.serializeHeavyWeapons(ship, r.weaponsOnline),
      },
      ...(ship.weapons.mainGun ? { mainGunAlignRequest: roundN(ship.mainGunAlignRequest || 0, 2) } : {}),
      ...(ship.aiHyperspaceIntent?.wantBoost === true && hs.state === 'charging' && !ship.grid?.boostedSystems?.has?.('hyperspace')
        ? { hyperspaceBoostRequest: true }
        : {}),
      leadTarget: ship.leadTarget || null,
      grid: this.serializeGridWire(ship.grid),
      drones: ship.drones.drones,
      powerMap: this.serializePowerMapWire(ship, { includePaths: true }),
      reactorCooled: Boolean(ship.powerMap?.reactorCooled ?? true),
      claxxonStation: this.getClaxxonStation(ship.team),
      reactorMeltdown: {
        inDanger: Boolean(ship.reactorMeltdown?.inDanger),
        timer: ship.reactorMeltdown?.timer ?? 0,
        duration: ship.reactorMeltdown?.duration ?? REACTOR_MELTDOWN_SEC,
        remaining: ship.reactorMeltdown?.remaining ?? REACTOR_MELTDOWN_SEC,
        exploded: Boolean(ship.reactorMeltdown?.exploded),
      },
      inNebula: Boolean(ship.inNebula),
      ionSurgeWarning: ship.ionSurgeWarning ? { ...ship.ionSurgeWarning } : null,
      ionScrambleAlert: ship.ionScrambleAlert
        ? { tiles: ship.ionScrambleAlert.tiles.map(t => ({ ...t })), remaining: ship.ionScrambleAlert.remaining }
        : null,
      dampeningFactor: ship.dampeningFactor || 0,
      inDampeningField: Boolean(ship.inDampeningField),
      resupply: ship.resupplyStatus
        ? {
          state: ship.resupplyStatus.state,
          progress: roundN(ship.resupplyStatus.progress, 2),
          timeRemaining: roundN(ship.resupplyStatus.timeRemaining, 1),
          relSpeed: roundN(ship.resupplyStatus.relSpeed, 1),
          gap: roundN(ship.resupplyStatus.gap, 0),
        }
        : null,
      turretAngle: roundStep(ship.turretAngle, 0.0005),
      turretPitch: roundStep(ship.weapons.turretPitch || 0, 0.0005),
    };
    attachShipWireExtras(shipSnap, {
      gridNoCharge: this.serializeGridWireNoCharge(ship.grid),
      capacitorStates: this.serializeCapacitorStates(ship.grid),
      powerMapNoPaths: this.serializePowerMapWire(ship, { includePaths: false }),
    });
    return shipSnap;
  }

  /** Dreadnought-only weapons fields (turret states, dual flak sides, and fixed main gun alignment). */
  serializeHeavyWeapons(ship, weaponsOnline = ship.weaponsOnline !== false) {
    const w = ship.weapons;
    const out = {};
    if (w.turrets) {
      out.laserMaxRange = w.laserMaxRange ?? 1800;
      out.turrets = w.turrets.map((t) => ({
        id: t.id,
        systemKey: t.systemKey,
        yaw: roundN(t.yaw, 3),
        elev: roundN(t.elev, 3),
        inArc: Boolean(t.inArc),
        onTarget: Boolean(t.onTarget),
        firing: Boolean(t.firing),
        disabled: Boolean(t.disabled),
        powered: t.powered !== undefined ? Boolean(t.powered) : true,
        health: Math.round(t.hardware?.health ?? 100),
        heat: roundOpt(t.heat, 2),
        overheated: Boolean(t.overheated),
        failed: Boolean(t.thermal?.failed),
        cooldown: roundOpt(t.cooldown, 3),
      }));
    }
    if (w.dualFlak && w.flakSides) {
      const serSide = (side) => {
        const s = w.getFlakSideStatus(side, ship.powerMap);
        const online = Boolean(weaponsOnline && s.online);
        return {
          online,
          ready: Boolean(weaponsOnline && s.ready),
          health: Math.round(s.health),
          power: roundN(s.power, 3),
          coolant: roundN(s.coolant, 3),
          cooldown: roundOpt(s.cooldown, 3),
          heat: roundOpt(s.heat, 2),
          overheated: Boolean(s.overheated),
          failed: Boolean(s.failed),
          effectiveness: weaponsOnline ? roundN(s.effectiveness, 3) : 0,
          effectiveRadius: online ? roundN(s.effectiveRadius, 1) : 0,
        };
      };
      out.flakSides = {
        port: serSide('port'),
        starboard: serSide('starboard'),
      };
    }
    if (w.mainGun) {
      let aimA = ship._mainGunAimOverride
        ? ship._mainGunAimOverride.aimAngle
        : (ship.weaponsInput?.aimAngle ?? ship.body.angle);
      let aimP = ship._mainGunAimOverride
        ? ship._mainGunAimOverride.aimPitch
        : (ship.weaponsInput?.aimPitch || 0);
      // A stale gunner aim says nothing about where the slug would go: measure against the 900 m/s lead.
      // Only while targeting is allowed: `ship.leadTarget` is null when the enemy is hidden in a
      // nebula, intangible (jump / wormhole) or own sensors are offline, so this never locates it.
      if (!ship._mainGunAimOverride && (ship._aimAge ?? 999) > 0.5 && !ship.weaponsInput?.firingLaser && ship.leadTarget) {
        const enemy = this.resolveHelmTargetShip(ship).ship || this.getHostileShips(ship)[0] || null;
        if (enemy && !enemy.destroyed && enemy.body) {
          const lead = calculateLeadTarget(
            ship.body.pos, ship.body.vel, enemy.body.pos, enemy.body.vel,
            w.railgunMuzzleSpeed || 900
          );
          if (lead && Number.isFinite(lead.aimAngle)) {
            aimA = lead.aimAngle;
            aimP = lead.aimPitch || 0;
          }
        }
      }
      const al = w.getMainGunAlignment(ship.body, aimA, aimP);
      out.mainGun = {
        fixed: true,
        coneRad: roundN(al.coneRad, 4),
        alignErr: roundN(al.alignErr, 4),
        inCone: al.inCone,
        waveMotion: Boolean(w.mainGun.isWaveMotionGun !== false),
      };
    }
    if (w.pdcs) {
      out.pdcs = w.pdcs.map((p) => ({
        id: p.id,
        yaw: roundN(p.yaw, 3),
        elev: roundN(p.elev, 3),
        inArc: Boolean(p.inArc),
      }));
    }
    return out;
  }

  /**
   * Fires point-defense flak on `ship`, emits `flak_burst` (and `derelict_hit` + detonation check if hit),
   * and returns the flak result.
   */
  fireFlakAndEmit(ship, options = {}) {
    const derelict = this.sector?.munitionsDerelict || null;
    const flakRes = ship.weapons.fireFlak(ship.body, this.projectiles, derelict, {
      powerMap: ship.powerMap,
      rng: this.rng || Math.random,
      ...(options || {}),
    });
    if (flakRes.fired !== false) {
      ship._flakTargetPos = null;
      const burstEv = {
        type: 'flak_burst',
        shipId: ship.id,
        pos: { ...ship.body.pos },
        destroyedProjectiles: flakRes.destroyedProjectiles?.length || 0,
        radius: flakRes.effectiveRadius,
        collateralRadius: flakRes.collateralRadius,
        effectiveness: flakRes.effectiveness,
      };
      if (Array.isArray(flakRes.sides) && flakRes.sides.length > 0) {
        burstEv.sides = flakRes.sides;
      }
      if (Array.isArray(flakRes.pdcIds)) {
        burstEv.pdcIds = flakRes.pdcIds;
      }
      if (Array.isArray(flakRes.pdcMuzzles)) {
        burstEv.pdcMuzzles = flakRes.pdcMuzzles;
      }
      if (options?.targetPos) {
        burstEv.targetPos = {
          x: options.targetPos.x ?? 0,
          y: options.targetPos.y ?? 0,
          z: options.targetPos.z ?? 0,
        };
      }
      this.emitEvent(burstEv);
      if (flakRes.derelictDamage?.hit && derelict) {
        this.emitEvent({
          type: 'derelict_hit',
          derelictId: derelict.id,
          pos: { x: derelict.pos.x, y: derelict.pos.y, z: derelict.pos.z ?? 0 },
          hp: derelict.hp,
          maxHp: derelict.maxHp,
          sourceId: ship.id,
          weapon: 'flak',
        });
        this.resolveDerelictDetonation();
      }
    }
    return flakRes;
  }

  /**
   * Fires a laser (or dreadnought turret volley), queues projectiles and emits one `laser_fired`.
   * Non-turret hulls emit exactly the legacy event shape.
   */
  fireLaserAndEmit(ship, power) {
    if (!ship?.weapons?.hasLasers) return;
    const aimAngle = ship._laserAimOverride ? ship._laserAimOverride.aimAngle : ship.weaponsInput.aimAngle;
    const aimPitch = ship._laserAimOverride ? ship._laserAimOverride.aimPitch : (ship.weaponsInput.aimPitch || 0);
    const volley = ship.weapons.fireLaserVolley(ship.body, aimAngle, power, aimPitch);
    if (!volley.projectiles.length) return;
    for (const proj of volley.projectiles) {
      if (!this.projectiles.includes(proj)) this.projectiles.push(proj);
    }
    const ev = {
      type: 'laser_fired',
      shipId: ship.id,
      pos: { ...ship.body.pos },
      aimPitch,
    };
    if (ship.weapons.turrets) {
      ev.turrets = volley.projectiles.map((p) => ({
        id: p.turretId,
        pos: { x: p.pos.x, y: p.pos.y, z: p.pos.z || 0 },
        aimAngle: p.aimAngle,
        aimPitch: p.aimPitch || 0,
      }));
    }
    this.emitEvent(ev);
  }

  /**
   * Chooses the aim for laser turrets and articulated PDCs and slews them.
   * Fresh gunner aim (or continuous fire) wins for laser turrets; otherwise pre-slew at the lead target.
   */
  updateShipTurrets(ship, enemyShip, simDt, powerMap = ship.powerMap) {
    if (ship.weapons.turrets) {
      ship._aimAge = (ship._aimAge ?? 999) + simDt;
      let aimA = ship._laserAimOverride ? ship._laserAimOverride.aimAngle : ship.weaponsInput.aimAngle;
      let aimP = ship._laserAimOverride ? ship._laserAimOverride.aimPitch : (ship.weaponsInput.aimPitch || 0);
      const lt = ship.leadTarget;
      const fresh = Boolean(ship._laserAimOverride) || ship._aimAge <= 0.5 || ship.weaponsInput.firingLaser;
      if (!fresh && lt) {
        const dx = lt.x - ship.body.pos.x;
        const dy = lt.y - ship.body.pos.y;
        const dz = (lt.z || 0) - (ship.body.pos.z || 0);
        aimA = Math.atan2(dy, dx);
        aimP = Math.atan2(dz, Math.hypot(dx, dy));
      }
      let convergence = 1000;
      if (ship._laserAimOverride && Number.isFinite(ship._laserAimOverride.distance)) {
        convergence = ship._laserAimOverride.distance;
      } else if (lt) {
        convergence = Math.hypot(
          lt.x - ship.body.pos.x,
          lt.y - ship.body.pos.y,
          (lt.z || 0) - (ship.body.pos.z || 0)
        );
      } else if (enemyShip && !enemyShip.destroyed) {
        convergence = Math.hypot(
          enemyShip.body.pos.x - ship.body.pos.x,
          enemyShip.body.pos.y - ship.body.pos.y,
          (enemyShip.body.pos.z || 0) - (ship.body.pos.z || 0)
        );
      }
      ship.weapons.updateTurrets(simDt, ship.body, aimA, aimP, convergence, powerMap);
      ship._turretAimA = aimA;
      ship._turretAimP = aimP;
    }

    if (ship.weapons.pdcs) {
      let pdcTrackPos = ship._flakTargetPos || null;
      if (!pdcTrackPos && Array.isArray(this.projectiles)) {
        let bestDistSq = 1800 * 1800;
        const sx = ship.body.pos.x ?? 0;
        const sy = ship.body.pos.y ?? 0;
        const sz = ship.body.pos.z ?? 0;
        for (let i = 0; i < this.projectiles.length; i++) {
          const p = this.projectiles[i];
          if (!p || p.destroyed || p.shooterId === ship.id || (p.type !== 'torpedo' && !p.torpedoType)) continue;
          const dx = (p.pos?.x ?? 0) - sx;
          const dy = (p.pos?.y ?? 0) - sy;
          const dz = (p.pos?.z ?? 0) - sz;
          const dSq = dx * dx + dy * dy + dz * dz;
          if (dSq <= bestDistSq) {
            bestDistSq = dSq;
            pdcTrackPos = p.pos;
          }
        }
      }
      ship.weapons.updatePdcs(simDt, ship.body, pdcTrackPos, powerMap);
    }
  }

  /**
   * Serializes a compact snapshot of a ship entity specifically for the replay ring buffer.
   *
   * @param {object} ship - ship entity
   * @returns {object|null} compact replay ship snapshot
   */
  serializeReplayShip(ship) {
    if (!ship) return null;

    const thrusters = {};
    if (ship.body?.thrusters) {
      for (const [k, t] of Object.entries(ship.body.thrusters)) {
        thrusters[k] = {
          isFiring: Boolean(t?.isFiring),
          throttle: t?.throttle ?? 0,
          health: t?.health ?? 100,
        };
      }
    }

    const mainFiring = Boolean(ship.body.mainDrive?.isFiring);
    const effectiveMainThrottle = mainFiring ? (ship.body.mainDrive?.throttle ?? 0) : 0;
    const hsDurations = getHyperspaceRebootDurations(ship);

    return {
      id: ship.id,
      name: ship.name,
      team: ship.team,
      hullClass: ship.hullClass,
      hasShields: Boolean(ship.shields?.hasShields),
      hasRailgun: Boolean(ship.weapons?.hasRailgun),
      ...(ship.weapons?.hasFlak === false ? { hasFlak: false } : {}),
      hasHyperspace: shipHasHyperspace(ship),
      destroyed: Boolean(ship.destroyed),
      hullHp: ship.hullHp,
      maxHullHp: ship.maxHullHp,
      pos: { x: ship.body.pos.x, y: ship.body.pos.y, z: ship.body.pos.z || 0 },
      vel: { x: ship.body.vel.x, y: ship.body.vel.y, z: ship.body.vel.z || 0 },
      angle: ship.body.angle,
      pitch: ship.body.pitch || 0,
      rollAngle: ship.body.rollAngle,
      rollState: ship.body.rollState,
      mainThrottle: effectiveMainThrottle,
      mainDrive: {
        isFiring: mainFiring,
        throttle: effectiveMainThrottle,
        gimbalYaw: mainFiring ? (ship.body.mainDrive?.gimbalYaw ?? 0) : 0,
        gimbalPitch: mainFiring ? (ship.body.mainDrive?.gimbalPitch ?? 0) : 0,
      },
      turretAngle: ship.turretAngle,
      turretPitch: ship.turretPitch || 0,
      weapons: {
        turretAngle: ship.turretAngle,
        turretPitch: ship.turretPitch || 0,
        railgunAngle: ship.weapons?.railgunAngle ?? ship.turretAngle,
        railgunPitch: ship.weapons?.railgunPitch || 0,
        ...(ship.weapons?.turrets
          ? { turrets: ship.weapons.turrets.map((t) => ({ id: t.id, yaw: roundN(t.yaw, 3), elev: roundN(t.elev, 3) })) }
          : {}),
        ...(ship.weapons?.pdcs
          ? { pdcs: ship.weapons.pdcs.map((p) => ({ id: p.id, yaw: roundN(p.yaw, 3), elev: roundN(p.elev, 3), inArc: Boolean(p.inArc) })) }
          : {}),
        // Dreadnought main gun charge, so the replay shows the Wave Motion Gun charge-up.
        ...(ship.weapons?.mainGun
          ? { charging: Boolean(ship.weapons.charging), chargeProgress: roundN(ship.weapons.chargeProgress || 0, 3) }
          : {}),
      },
      thrusters,
      shields: {
        hp: { ...ship.shields.hp },
        maxHp: { ...ship.shields.maxHp },
        online: {
          fore: typeof ship.shields.isQuadrantOnline === 'function'
            ? ship.shields.isQuadrantOnline('fore')
            : (typeof ship.shields.isQuadrantPowered === 'function' ? ship.shields.isQuadrantPowered('fore') : true),
          aft: typeof ship.shields.isQuadrantOnline === 'function'
            ? ship.shields.isQuadrantOnline('aft')
            : (typeof ship.shields.isQuadrantPowered === 'function' ? ship.shields.isQuadrantPowered('aft') : true),
          port: typeof ship.shields.isQuadrantOnline === 'function'
            ? ship.shields.isQuadrantOnline('port')
            : (typeof ship.shields.isQuadrantPowered === 'function' ? ship.shields.isQuadrantPowered('port') : true),
          starboard: typeof ship.shields.isQuadrantOnline === 'function'
            ? ship.shields.isQuadrantOnline('starboard')
            : (typeof ship.shields.isQuadrantPowered === 'function' ? ship.shields.isQuadrantPowered('starboard') : true),
        },
      },
      dampeningFactor: ship.dampeningFactor || 0,
      inDampeningField: Boolean(ship.inDampeningField),
      wormhole: this.serializeWormhole(ship),
      hyperspace: {
        hasHyperspace: shipHasHyperspace(ship),
        state: ship.hyperspace?.state || 'ready',
        charge: ship.hyperspace?.charge || 0,
        jumpTimer: ship.hyperspace?.jumpTimer || 0,
        rebootTimer: ship.hyperspace?.rebootTimer || 0,
        rebootCause: ship.hyperspace?.rebootCause || 'hyperspace',
        rebootDuration: roundN(hsDurations.totalSec, 2),
        stage1Sec: roundN(hsDurations.stage1Sec, 2),
        originPos: ship.hyperspace?.originPos ? { ...ship.hyperspace.originPos } : null,
        destinationPos: ship.hyperspace?.destinationPos ? { ...ship.hyperspace.destinationPos } : null,
        warpHeadingAngle: ship.hyperspace?.warpHeadingAngle || 0,
        warpHeadingPitch: ship.hyperspace?.warpHeadingPitch || 0,
      },
      reactorMeltdown: {
        inDanger: Boolean(ship.reactorMeltdown?.inDanger),
        exploded: Boolean(ship.reactorMeltdown?.exploded),
      },
    };
  }

  /**
   * Captures a single 30Hz frame of simulation state for the replay ring buffer.
   *
   * @param {Array<object>} [events=[]] - Simulation events occurring since last sample
   * @returns {object} replay frame
   */
  captureReplayFrame(events = []) {
    const replayShips = {};
    for (const id of Object.keys(this.ships || {})) {
      replayShips[id] = this.serializeReplayShip(this.ships[id]);
    }
    return {
      tick: this.tick,
      slowMoActive: Boolean(this.slowMoActive),
      winner: this.winner,
      replayFocus: this._replayFocus || null,
      ships: replayShips,
      projectiles: (this.projectiles || []).map(serializeProjectile),
      destroyedAsteroidIds: (this.sector?.asteroids || []).filter(a => a.destroyed).map(a => a.id),
      sectorTime: roundN(this.sector?.time, 3),
      asteroidMotion: (this.sector?.asteroids || []).filter(a => a.awake && !a.destroyed).map(serializeAsteroidMotion),
      asteroidFragments: (this.sector?.asteroidFragments || []).filter(f => !f.destroyed).map(serializeAsteroidFragment),
      debris: (this.sector?.dynamicDebrisChunks || []).map(serializeReplayDebris),
      derelict: this.sector?.munitionsDerelict
        ? {
            pos: roundPos(this.sector.munitionsDerelict.pos, 1),
            hp: roundN(this.sector.munitionsDerelict.hp, 1),
            maxHp: this.sector.munitionsDerelict.maxHp,
            destroyed: Boolean(this.sector.munitionsDerelict.destroyed),
          }
        : null,
      nebulae: (this.sector?.ionNebulae || []).map(n => ({
        id: n.id,
        surgeTimer: roundN(n.surgeTimer, 2),
        surgeInterval: roundN(n.surgeInterval, 2),
        surgeWarningSec: n.surgeWarningSec,
        surgeCount: n.surgeCount || 0,
      })),
      events: events || [],
    };
  }

  /**
   * Samples a simulation frame into the rolling replay buffer at 30Hz (every 2 ticks)
   * or immediately on a killing blow event. Caps buffer at REPLAY_MAX_FRAMES.
   *
   * @param {boolean} [force=false] - If true, samples immediately regardless of tick cadence
   */
  recordReplayFrame(force = false) {
    if (this.events && this.events.length > 0) {
      for (const ev of this.events) {
        if (REPLAY_EVENT_TYPES.has(ev.type) && !this._replayPendingEvents.includes(ev)) {
          this._replayPendingEvents.push(ev);
        }
      }
    }

    const hasKillingBlow = Boolean(
      (this.events && this.events.some(e => e.type === 'killing_blow')) ||
      this._replayPendingEvents.some(e => e.type === 'killing_blow')
    );
    const shouldSample = force || (this.tick % 2 === 0) || hasKillingBlow;

    if (shouldSample) {
      const frameEvents = [...this._replayPendingEvents];
      this._replayPendingEvents = [];
      const frame = this.captureReplayFrame(frameEvents);
      this.replayBuffer.push(frame);
      const anyDestroyed = Object.values(this.ships || {}).some((s) => Boolean(s?.destroyed));
      const replayCap = anyDestroyed ? REPLAY_MAX_FRAMES + REPLAY_DELAYED_FIRE_EXTRA_FRAMES : REPLAY_MAX_FRAMES;
      while (this.replayBuffer.length > replayCap) {
        this.replayBuffer.shift();
      }
    }
  }

  /**
   * Freezes the recorded replay buffer into an immutable playback array and starts 30Hz replay.
   */
  startReplay() {
    for (const s of Object.values(this.ships || {})) {
      this.clearShipActiveInputs(s);
    }
    this.replayFrames = this.replayBuffer.map((f, idx) => ({ ...f, frameIndex: idx }));
    this.replayBuffer = [];
    this._replayPendingEvents = [];
    this.replayCursor = 0;
    this.replayElapsed = 0;
    if (this.replayFrames.length > 0) {
      this.replayActive = true;
      this.replayComplete = false;
      this.replayPass = 1;
    } else {
      this.replayActive = false;
      this.replayComplete = true;
      this.replayPass = 0;
    }
  }

  /**
   * Initializes deterministic t=0 drift origins on sector debris-field chunks and ensures
   * perturbedDebrisIds / dynamicDebrisChunks are present.
   */
  _initSectorDebrisState() {
    if (!this.sector) return;
    this.sector.perturbedDebrisIds = markWireImmutable([]);
    if (!this.sector.dynamicDebrisChunks) {
      this.sector.dynamicDebrisChunks = [];
    }
    for (const df of this.sector.debrisFields || []) {
      for (const c of df?.debrisChunks || []) {
        c.pos0 = { x: c.pos?.x || 0, y: c.pos?.y || 0, z: c.pos?.z || 0 };
        c.vel0 = { x: c.vel?.x || 0, y: c.vel?.y || 0, z: c.vel?.z || 0 };
        c.angle0 = c.angle || 0;
        c.omega0 = c.omega || 0;
        c.perturbed = false;
      }
    }
  }

  /**
   * Promotes any debris-field chunks marked `perturbed` into `sector.dynamicDebrisChunks`
   * and records their IDs in `sector.perturbedDebrisIds`.
   */
  promotePerturbedFieldDebris() {
    const fields = this.sector?.debrisFields;
    if (!Array.isArray(fields) || fields.length === 0) return;
    if (!this.sector.dynamicDebrisChunks) this.sector.dynamicDebrisChunks = [];
    let addedIds = null;
    const existingIds = new Set(this.sector.perturbedDebrisIds || []);
    for (const df of fields) {
      const list = df?.debrisChunks;
      if (!Array.isArray(list) || list.length === 0) continue;
      for (let i = list.length - 1; i >= 0; i--) {
        const chunk = list[i];
        if (!chunk || !chunk.perturbed) continue;
        list.splice(i, 1);
        this.sector.dynamicDebrisChunks.push(chunk);
        if (chunk.id !== undefined && !existingIds.has(chunk.id)) {
          existingIds.add(chunk.id);
          if (!addedIds) addedIds = [...(this.sector.perturbedDebrisIds || [])];
          addedIds.push(chunk.id);
        }
      }
    }
    if (addedIds) {
      while (this.sector.dynamicDebrisChunks.length > DYNAMIC_DEBRIS_MAX) {
        this.sector.dynamicDebrisChunks.shift();
      }
      this.sector.perturbedDebrisIds = markWireImmutable(addedIds);
    }
  }

  /**
   * Returns the static/initial sector manifest for the current `matchId`, cached and
   * marked wire-immutable so it is only sent once per match (`welcome` / `match_init`).
   */
  getMatchManifest() {
    if (
      this._manifestCache &&
      this._manifestCache.matchId === this.matchId &&
      this._manifestSector === this.sector
    ) {
      return this._manifestCache;
    }
    const asteroids = (this.sector?.asteroids || []).map((a) => ({
      id: a.id,
      shapeSeed: a.shapeSeed,
      radius: roundN(a.radius, 1),
      maxHp: a.maxHp,
      spinAxis: a.spinAxis,
      spinRate: a.spinRate,
      initialPos: roundPos(a.pos, 1),
      ...(a.spinQ ? { initialSpinQ: roundQuat(a.spinQ) } : {}),
      vertices: a.vertices?.map((v) => roundPos(v, 1)),
      oreVeins: a.oreVeins,
    }));
    const debrisFields = (this.sector?.debrisFields || []).map((f) => ({
      id: f.id,
      pos: roundPos(f.pos, 1),
      radius: roundN(f.radius, 1),
      chunks: (f.debrisChunks || []).map((c) => ({
        id: c.id,
        pos: roundPos(c.pos0 || c.pos, 1),
        vel: roundPos(c.vel0 || c.vel, 2),
        angle: roundN(c.angle0 ?? c.angle, 3),
        omega: roundN(c.omega0 ?? c.omega, 3),
        radius: roundN(c.radius, 1),
      })),
    }));
    const manifest = markWireImmutable({
      matchId: this.matchId,
      seed: this.seed,
      arenaRadius: this.sector?.arenaRadius,
      backdrop: this.sector?.backdrop || 'black_hole',
      asteroids,
      gravityWells: this.sector?.gravityWells || [],
      debrisFields,
    });
    this._manifestCache = manifest;
    this._manifestSector = this.sector;
    return manifest;
  }

  /**
   * Returns a complete JSON-serializable snapshot of game room state.
   */
  getSnapshot(options = {}) {
    // Field chunks only; dynamic chunks are sent solely in sector.dynamicDebrisChunks.
    const fieldDebrisChunks = this.sector.debrisFields?.flatMap(f => f.debrisChunks) || [];

    const snapshotEvents = this.recentEventsBuffer.length > 0
      ? [...this.recentEventsBuffer]
      : [...this.events];
    if (options.drainEvents !== false) {
      this.recentEventsBuffer = [];
    }

    const serializedShips = {};
    for (const id of Object.keys(this.ships || {})) {
      serializedShips[id] = this.serializeShip(this.ships[id]);
    }

    return {
      id: this.id,
      state: this.state,
      drydockStage: this.drydockStage,
      tick: this.tick,
      matchMode: this.matchMode,
      shipOrder: this.shipOrder,
      arenaPreset: this.arenaPreset,
      slowMoActive: this.slowMoActive,
      delayedFireActive: Boolean(this.delayedFireActive),
      slowMoTimer: this.slowMoTimer,
      winner: this.winner,
      aiEnabled: this.aiEnabled,
      friendlyFire: this.friendlyFire,
      players: Array.from(this.players.values(), (p) => ({
        id: p.id,
        name: p.name,
        team: p.team ?? null,
        shipId: p.shipId ?? null,
        station: p.station ?? null,
        isSpectator: Boolean(p.isSpectator),
      })),
      drydock: { ...this.drydock, composition: this.getComposition() },
      replayFocus: this._replayFocus || null,
      ships: serializedShips,
      projectiles: this.projectiles.map(serializeProjectile),
      sector: {
        arenaRadius: this.sector.arenaRadius,
        time: this.sector.time || 0,
        asteroids: (this.sector.asteroids || []).map((a) => serializeAsteroid(a, this._asteroidWireAnchors)),
        asteroidMotion: (this.sector.asteroids || []).filter((a) => a.awake && !a.destroyed).map(serializeAsteroidMotion),
        asteroidFragments: (this.sector.asteroidFragments || []).map(serializeAsteroidFragment),
        debrisFields: (this.sector.debrisFields || []).map(serializeDebrisField),
        debrisChunks: fieldDebrisChunks.map(serializeDebrisChunk),
        dynamicDebrisChunks: (this.sector.dynamicDebrisChunks || []).map(serializeDebrisChunk),
        perturbedDebrisIds: this.sector.perturbedDebrisIds || [],
        gravityWells: this.sector.gravityWells,
        ionNebulae: this.sector.ionNebulae,
        munitionsDerelict: this.sector.munitionsDerelict,
        kmTransport: this.kmTransport ? serializeTransport(this.kmTransport) : null,
        backdrop: this.sector.backdrop || 'black_hole',
      },
      events: snapshotEvents,
      replayActive: this.replayActive,
      replayComplete: this.replayComplete,
      replayPass: this.replayActive ? (this.replayPass || 1) : (this.replayComplete && this.replayFrames.length > 0 ? REPLAY_TOTAL_PASSES : 0),
      replayTotalPasses: REPLAY_TOTAL_PASSES,
      replayFrameIndex: this.replayActive ? this.replayCursor : 0,
      replayFrameCount: this.replayFrames.length,
      replayProgress: this.replayActive && this.replayFrames.length > 1
        ? this.replayCursor / (this.replayFrames.length - 1)
        : (this.replayComplete ? 1 : 0),
      replayFrame: this.replayActive ? (this.replayFrames[this.replayCursor] || null) : null,
      musicOwnerId: this.musicOwnerId,
      waveRaid: this.waveRaid ? serializeWaveRaid(this.waveRaid) : null,
      kobayashiMaru: this.kmState ? serializeKm(this.kmState) : null,
      sectorCrisis: this.crisisManager ? serializeCrisis(this.crisisManager) : null,
    };
  }

  _stepWaveRaid(dt) {
    const wr = this.waveRaid;
    if (!wr || !wr.active) return;
    const allShips = Object.values(this.ships || {}).filter(Boolean);
    const alphaShips = allShips.filter((s) => (s.alliance || s.team || s.id) === 'alpha');
    const liveAlpha = alphaShips.filter((s) => !s.destroyed && s.hullHp > 0);
    const liveRaiders = allShips.filter((s) => (s.alliance || s.team || s.id) === 'omega' && !s.destroyed && s.hullHp > 0);
    wr.raidersRemaining = liveRaiders.length;

    stepOutpostDocking(wr.outpost, liveAlpha, dt, wr.phase === 'intermission');

    if (wr.outpost?.destroyed || liveAlpha.length === 0) {
      wr.phase = 'defeat';
      wr.banner = wr.outpost?.destroyed ? 'OUTPOST HYPERION DESTROYED' : 'ALL HERO SHIPS LOST';
      this.winner = 'omega';
      this._enterGameOver();
      return;
    }

    if (wr.phase === 'intermission') {
      wr.waveTimer -= dt;
      if (wr.waveTimer <= 0) {
        wr.wave += 1;
        const def = WAVE_DEFINITIONS[Math.min(wr.wave - 1, WAVE_DEFINITIONS.length - 1)];
        const arenaR = this.sector?.arenaRadius || 7875;
        const spawnR = Math.max(2200, arenaR * 0.78);
        wr.phase = 'combat';
        wr.banner = def.label;
        const count = def.ships.length;
        def.ships.forEach((spec, idx) => {
          const rid = `omega_w${wr.wave}_${idx + 1}`;
          const theta = (idx / count) * Math.PI * 2 + wr.wave * 0.7;
          const pos = {
            x: Math.round(Math.cos(theta) * spawnR * 10) / 10,
            y: Math.round(Math.sin(theta) * spawnR * 10) / 10,
            z: (idx % 2 === 0 ? 1 : -1) * 140,
          };
          const angle = theta + Math.PI;
          const raider = this.createShip(
            rid,
            {
              hullClass: spec.hullClass,
              alliance: 'omega',
              name: spec.name || `RAIDER W${wr.wave}-${idx + 1}`,
            },
            pos,
            angle
          );
          if (spec.hpMultiplier && spec.hpMultiplier !== 1) {
            raider.maxHullHp = Math.round(raider.maxHullHp * spec.hpMultiplier);
            raider.hullHp = raider.maxHullHp;
            if (raider.body) {
              raider.body.maxHullHp = raider.maxHullHp;
              raider.body.hullHp = raider.hullHp;
            }
          }
          if (spec.isBoss) wr.bossId = rid;
          this.ships[rid] = raider;
          if (!this.shipOrder.includes(rid)) this.shipOrder.push(rid);
        });
        wr.raidersRemaining = count;
        this.emitEvent({ type: 'wave_started', wave: wr.wave, label: def.label, count });
      }
    } else if (wr.phase === 'combat') {
      if (liveRaiders.length === 0) {
        if (wr.wave >= wr.maxWaves) {
          wr.phase = 'victory';
          wr.banner = 'OUTPOST HYPERION SECURED';
          this.winner = 'alpha';
          this._enterGameOver();
          this.emitEvent({ type: 'wave_raid_victory', wave: wr.wave });
        } else {
          wr.phase = 'intermission';
          wr.waveTimer = WAVE_INTERMISSION_SEC;
          wr.banner = `WAVE ${wr.wave} CLEARED — DOCKING REPAIR ACTIVE`;
          this.emitEvent({ type: 'wave_cleared', wave: wr.wave });
        }
      }
    }
  }

  _stepKobayashiMaru(dt) {
    const km = this.kmState;
    const transport = this.kmTransport;
    if (!km || km.ended || !transport) return;

    const allShips = Object.values(this.ships || {}).filter(Boolean);
    const alphaShips = allShips.filter((s) => (s.alliance || s.team || s.id) === 'alpha');
    const liveAlpha = alphaShips.filter((s) => !s.destroyed && !s.withdrawn && s.hullHp > 0);
    const liveHostiles = allShips.filter((s) => (s.alliance || s.team || s.id) === 'omega' && !s.destroyed && s.hullHp > 0);

    for (const ev of stepKmTransfers(km, transport, alphaShips, dt)) {
      this.emitEvent(ev);
    }

    const arenaRadius = this.sector?.arenaRadius || ARENA_RADIUS;
    for (const hero of liveAlpha) {
      for (const wev of stepRocinanteWithdrawal(km, hero, dt, arenaRadius)) {
        this.emitEvent(wev);
        if (wev.type === 'km_hero_withdrawn') {
          hero.withdrawn = true;
          this.clearShipActiveInputs(hero);
        }
      }
    }

    const waveRes = stepKmWaves(km, dt, liveHostiles.length);
    for (const ev of waveRes.events) {
      this.emitEvent(ev);
    }
    for (const sp of waveRes.spawns) {
      const cx = km.center.x + Math.cos(sp.bearingRad) * sp.distance;
      const cy = km.center.y + Math.sin(sp.bearingRad) * sp.distance;
      const cz = (km.center.z || 0) + (sp.z || 0);
      const pos = {
        x: Math.round(cx * 10) / 10,
        y: Math.round(cy * 10) / 10,
        z: Math.round(cz * 10) / 10,
      };
      const angle = Math.atan2(km.center.y - pos.y, km.center.x - pos.x);
      this.shipAlliances[sp.shipId] = 'omega';
      this.shipNames[sp.shipId] = sp.name;
      const raider = this.createShip(
        sp.shipId,
        {
          hullClass: sp.hullClass,
          alliance: 'omega',
          name: sp.name,
        },
        pos,
        angle
      );
      if (raider.body) raider.body.pos.z = pos.z;
      if (sp.hpScale && sp.hpScale !== 1) {
        raider.maxHullHp = Math.round(raider.maxHullHp * sp.hpScale);
        raider.hullHp = raider.maxHullHp;
        if (raider.body) {
          raider.body.maxHullHp = raider.maxHullHp;
          raider.body.hullHp = raider.hullHp;
        }
      }
      raider._kmSlot = sp.slot;
      raider._kmTargetPref = sp.targetPref;
      this.ships[sp.shipId] = raider;
      if (!this.shipOrder.includes(sp.shipId)) this.shipOrder.push(sp.shipId);
      this.emitEvent({
        type: 'km_hostile_warp_in',
        shipId: sp.shipId,
        pos: { ...(raider.body?.pos || pos) },
      });
    }

    const endRes = evaluateKmEnd(km);
    for (const ev of endRes.events) {
      this.emitEvent(ev);
    }
    if (endRes.ended) {
      this.winner = endRes.outcome === 'withdrew'
        ? 'alpha'
        : (endRes.outcome === 'lost' ? 'omega' : 'tie');
      for (const s of Object.values(this.ships || {})) {
        this.clearShipActiveInputs(s);
      }
      this._enterGameOver();
    }
  }
}
