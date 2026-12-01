/**
 * Wormhole transit between paired black holes (Phase 25).
 *
 * A live ship whose centre passes within a well's `wormholeRadius` (the white photon ring) is swept
 * through a wormhole for WORMHOLE_TRANSIT_SEC and ejected from the paired well with
 * WORMHOLE_ESCAPE_MARGIN x escape velocity.
 */
import { calculateEscapeVelocity } from '../physics/gravity.js';
import { MAX_PITCH_RAD } from '../physics/constants.js';
import { WORMHOLE_RING_RADIUS } from '../world/sector-generator.js';

export const WORMHOLE_TRANSIT_SEC = 4.5;
export const WORMHOLE_EXIT_DISTANCE = 375;
export const WORMHOLE_ESCAPE_MARGIN = 1.15;
export const WORMHOLE_REENTRY_COOLDOWN_SEC = 5.0;
export const WORMHOLE_ANTI_PINGPONG_DOT = 0.3;

function wellPos(well) {
  const p = well?.pos;
  return {
    x: p ? p.x : (well?.x ?? 0),
    y: p ? p.y : (well?.y ?? 0),
    z: (p ? p.z : well?.z) ?? 0,
  };
}

function copy(p) {
  return p ? { x: p.x, y: p.y, z: p.z || 0 } : null;
}

function normalize(v) {
  const m = Math.hypot(v.x, v.y, v.z);
  if (m < 1e-9) return null;
  return { x: v.x / m, y: v.y / m, z: v.z / m };
}

export function createWormholeState() {
  return {
    state: 'idle',
    timer: 0,
    duration: WORMHOLE_TRANSIT_SEC,
    entryWellId: null,
    exitWellId: null,
    entryPos: null,
    entryWellPos: null,
    exitWellPos: null,
    exitPos: null,
    exitDir: null,
    exitSpeed: 0,
    cooldown: 0,
    transitCount: 0,
  };
}

export function isShipIntangible(ship) {
  return ship?.hyperspace?.state === 'jumping' || ship?.wormhole?.state === 'transit';
}

export function applyWormholeRestrictions(r, ship) {
  if (ship?.wormhole?.state !== 'transit') return r;
  return {
    ...r,
    enginesOnline: false,
    rcsOnline: false,
    sasOnline: false,
    shieldsOnline: false,
    weaponsOnline: false,
    targetingOnline: false,
    sensorsOnline: false,
    dronesOnline: false,
    hyperspaceOnline: false,
    externalViewsOnline: true,
    wormholeTransit: true,
  };
}

/**
 * Swept segment (prevPos -> pos) vs. sphere test against every well that has a paired well.
 * @returns {{entryWell: object, exitWell: object} | null}
 */
export function findWormholeEntry(prevPos, pos, wells) {
  if (!prevPos || !pos || !Array.isArray(wells)) return null;
  const ax = prevPos.x, ay = prevPos.y, az = prevPos.z || 0;
  const dx = pos.x - ax, dy = pos.y - ay, dz = (pos.z || 0) - az;
  const len2 = dx * dx + dy * dy + dz * dz;
  let best = null;
  let bestDist = Infinity;
  for (const well of wells) {
    if (!well || !well.pairId) continue;
    const exitWell = wells.find(w => w !== well && w.id === well.pairId);
    if (!exitWell) continue;
    const c = wellPos(well);
    const radius = well.wormholeRadius ?? WORMHOLE_RING_RADIUS;
    let t = len2 > 1e-12 ? ((c.x - ax) * dx + (c.y - ay) * dy + (c.z - az) * dz) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(ax + dx * t - c.x, ay + dy * t - c.y, az + dz * t - c.z);
    if (d <= radius && d < bestDist) {
      bestDist = d;
      best = { entryWell: well, exitWell };
    }
  }
  return best;
}

/**
 * Exit direction for a wormhole transit: velocity direction (fallback when nearly stationary),
 * pushed away from the entry well when it would eject back toward it (anti-ping-pong).
 * @returns {{x:number,y:number,z:number}} unit vector
 */
export function computeWormholeExitDir(vel, fallbackDir, entryWellPos, exitWellPos) {
  let dir = normalize({ x: vel?.x || 0, y: vel?.y || 0, z: vel?.z || 0 });
  const speed = Math.hypot(vel?.x || 0, vel?.y || 0, vel?.z || 0);
  if (!dir || speed < 1) dir = { ...fallbackDir };
  const u = normalize({
    x: entryWellPos.x - exitWellPos.x,
    y: entryWellPos.y - exitWellPos.y,
    z: entryWellPos.z - exitWellPos.z,
  });
  if (u) {
    const dot = dir.x * u.x + dir.y * u.y + dir.z * u.z;
    if (dot > WORMHOLE_ANTI_PINGPONG_DOT) {
      const k = dot + WORMHOLE_ANTI_PINGPONG_DOT;
      const adj = normalize({ x: dir.x - u.x * k, y: dir.y - u.y * k, z: dir.z - u.z * k });
      if (adj) dir = adj;
    }
  }
  return dir;
}

export function beginWormholeTransit(ship, entryWell, exitWell) {
  const body = ship.body;
  const wh = ship.wormhole || (ship.wormhole = createWormholeState());
  const entryWellPos = wellPos(entryWell);
  const exitWellPos = wellPos(exitWell);

  const a = body.angle || 0;
  const p = body.pitch || 0;
  const dir = computeWormholeExitDir(
    body.vel,
    { x: Math.cos(a) * Math.cos(p), y: Math.sin(a) * Math.cos(p), z: Math.sin(p) },
    entryWellPos,
    exitWellPos,
  );

  wh.state = 'transit';
  wh.timer = 0;
  wh.duration = WORMHOLE_TRANSIT_SEC;
  wh.entryWellId = entryWell.id ?? null;
  wh.exitWellId = exitWell.id ?? null;
  wh.entryPos = copy(body.pos);
  wh.entryWellPos = entryWellPos;
  wh.exitWellPos = exitWellPos;
  wh.exitDir = dir;
  wh.exitPos = {
    x: exitWellPos.x + dir.x * WORMHOLE_EXIT_DISTANCE,
    y: exitWellPos.y + dir.y * WORMHOLE_EXIT_DISTANCE,
    z: exitWellPos.z + dir.z * WORMHOLE_EXIT_DISTANCE,
  };
  wh.exitSpeed = 0;

  body.vel = { x: 0, y: 0, z: 0 };
  body.omega = 0;
  body.pitchOmega = 0;
  body.rollOmega = 0;
  return wh;
}

/** @returns {string[]} ['exit'] when the transit just finished */
export function updateWormholeState(ship, dt) {
  const wh = ship?.wormhole;
  if (!wh) return [];
  if (wh.cooldown > 0) wh.cooldown = Math.max(0, wh.cooldown - dt);
  if (wh.state !== 'transit') return [];
  wh.timer += dt;
  if (wh.timer >= wh.duration - 1e-9) {
    wh.timer = wh.duration;
    return ['exit'];
  }
  return [];
}

export function completeWormholeTransit(ship, wells) {
  const wh = ship.wormhole;
  const body = ship.body;
  const dir = wh.exitDir || { x: 1, y: 0, z: 0 };
  const exitPos = copy(wh.exitPos);
  const speed = calculateEscapeVelocity(exitPos, wells || []) * WORMHOLE_ESCAPE_MARGIN;

  body.pos = { ...exitPos };
  body.vel = { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed };
  body.angle = Math.atan2(dir.y, dir.x);
  const pitch = Math.asin(Math.max(-1, Math.min(1, dir.z)));
  body.pitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, pitch));
  body.omega = 0;
  body.pitchOmega = 0;
  body.rollOmega = 0;
  body.turnAndBurn = false;
  body.autoOrientMode = null;
  for (const pid of [body.sasPid, body.sasPitchPid]) {
    if (pid && typeof pid.integralError === 'number') pid.integralError = 0;
  }

  wh.exitSpeed = speed;
  wh.state = 'idle';
  wh.timer = 0;
  wh.cooldown = WORMHOLE_REENTRY_COOLDOWN_SEC;
  wh.transitCount += 1;
  return { pos: { ...exitPos }, vel: { ...body.vel }, exitDir: { ...dir }, speed };
}

// ---------------------------------------------------------------------------
// Asteroid chunk (medium fragment / dynamic debris) wormhole transit
// ---------------------------------------------------------------------------
export const DEBRIS_WORMHOLE_MAX_TRANSITS = 64;

/**
 * Allocation-free swept test of segment pos -> pos + vel*dt against every paired well.
 * @returns {{entryWell: object, exitWell: object} | null}
 */
export function findDebrisWormholeEntry(pos, vel, dt, wells) {
  if (!pos || !vel || !Array.isArray(wells)) return null;
  const ax = pos.x, ay = pos.y, az = pos.z || 0;
  const dx = vel.x * dt, dy = vel.y * dt, dz = (vel.z || 0) * dt;
  const len2 = dx * dx + dy * dy + dz * dz;
  const reach = Math.sqrt(len2);
  let best = null;
  let bestDist = Infinity;
  for (let i = 0; i < wells.length; i++) {
    const well = wells[i];
    if (!well || !well.pairId) continue;
    const wp = well.pos;
    const cx = wp ? wp.x : (well.x ?? 0);
    const cy = wp ? wp.y : (well.y ?? 0);
    const cz = (wp ? wp.z : well.z) ?? 0;
    const radius = well.wormholeRadius ?? WORMHOLE_RING_RADIUS;
    if (Math.hypot(cx - ax, cy - ay, cz - az) > radius + reach) continue;
    let t = len2 > 1e-12 ? ((cx - ax) * dx + (cy - ay) * dy + (cz - az) * dz) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(ax + dx * t - cx, ay + dy * t - cy, az + dz * t - cz);
    if (d <= radius && d < bestDist) {
      let exitWell = null;
      for (let j = 0; j < wells.length; j++) {
        if (wells[j] !== well && wells[j].id === well.pairId) { exitWell = wells[j]; break; }
      }
      if (!exitWell) continue;
      bestDist = d;
      best = { entryWell: well, exitWell };
    }
  }
  return best;
}

export const ASTEROID_WORMHOLE_EXIT_MAX_SPEED = 20;

export function beginDebrisWormholeTransit(item, kind, entryWell, exitWell, transitId) {
  const entrySpeed = Math.hypot(item.vel?.x || 0, item.vel?.y || 0, item.vel?.z || 0);
  const entryWellPos = wellPos(entryWell);
  const exitWellPos = wellPos(exitWell);
  const exitDir = computeWormholeExitDir(item.vel, { x: 1, y: 0, z: 0 }, entryWellPos, exitWellPos);
  item.vel = { x: 0, y: 0, z: 0 };
  return {
    transitId,
    item,
    kind,
    timer: 0,
    duration: WORMHOLE_TRANSIT_SEC,
    entryWellId: entryWell.id ?? null,
    exitWellId: exitWell.id ?? null,
    entryWellPos,
    exitWellPos,
    exitDir,
    entrySpeed,
    exitPullRadius: exitWell.pullRadius ?? 1500,
    exitPos: {
      x: exitWellPos.x + exitDir.x * WORMHOLE_EXIT_DISTANCE,
      y: exitWellPos.y + exitDir.y * WORMHOLE_EXIT_DISTANCE,
      z: exitWellPos.z + exitDir.z * WORMHOLE_EXIT_DISTANCE,
    },
  };
}

export function completeDebrisWormholeTransit(record, wells) {
  const { item, exitDir } = record;
  if (record.kind === 'asteroid') {
    const w = record.exitWellPos;
    const dist = (record.exitPullRadius ?? 1500) + (item.radius || 0) + 50;
    const exitPos = { x: w.x + exitDir.x * dist, y: w.y + exitDir.y * dist, z: w.z + exitDir.z * dist };
    const speed = Math.min(record.entrySpeed || 0, ASTEROID_WORMHOLE_EXIT_MAX_SPEED);
    item.pos = { ...exitPos };
    item.vel = { x: exitDir.x * speed, y: exitDir.y * speed, z: exitDir.z * speed };
    return { pos: { ...exitPos }, vel: { ...item.vel }, exitDir: { ...exitDir }, speed };
  }
  const { exitPos } = record;
  const speed = calculateEscapeVelocity(exitPos, wells || []) * WORMHOLE_ESCAPE_MARGIN;
  item.pos = { ...exitPos };
  item.vel = { x: exitDir.x * speed, y: exitDir.y * speed, z: exitDir.z * speed };
  if (record.kind === 'fragment') item.wormholeEjected = true;
  return { pos: { ...exitPos }, vel: { ...item.vel }, exitDir: { ...exitDir }, speed };
}
