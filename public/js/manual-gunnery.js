/**
 * BROADSIDE HYPERION — Manual Gunnery (pure, headless-safe)
 *
 * No three.js, no DOM. Shared helpers for the Gunnery station's MANUAL mode:
 *   - thumbstick response (deadzone + power curve, same maths as the Helm sticks),
 *   - world-frame yaw/pitch <-> direction helpers and crosshair stepping,
 *   - PROW / STERN marker directions and view-space -> screen projection with edge clamping,
 *   - laser bearing evaluation per hull (which turrets / battery groups can bear on a direction),
 *   - the single `isTargetingUnavailable` gate.
 *
 * Frames: physics world +X east, +Y north, +Z up; aim yaw = atan2(y, x), pitch = asin(z).
 * Ship body frame: +X bow, +Y starboard, +Z dorsal (see turret-math.js `bodyToWorld`).
 */

import { bodyToWorld, worldToBody, turretDesired, clampToArc } from './turret-math.js';
import { YAMATO_TURRETS } from './yamato-spec.js';
import { NEBULON_TURRETS } from './nebulon-spec.js';
import { GALACTICA_TURRETS } from './galactica-spec.js';
import { NX01_TURRETS } from './nx01-spec.js';
import { isHull } from '../../shared/hulls/hull-registry.js';

export const MANUAL_STICK_DEADZONE = 0.12;
export const MANUAL_STICK_CURVE = 1.5;
/** Crosshair slew rates at 1.0x zoom (rad/s). Divided by optical zoom. */
export const MANUAL_YAW_RATE = 1.2;
export const MANUAL_PITCH_RATE = 0.9;
/** Same limit as the server's MAX_PITCH_RAD (80 deg). */
export const MANUAL_MAX_PITCH_RAD = (80 * Math.PI) / 180;
/** Aim is re-sent at least this often so the server's `_aimAge` stays fresh (turrets hold the crosshair). */
export const MANUAL_AIM_HEARTBEAT_SEC = 0.25;
/** Hold time that turns a RAILGUN tap into a cancel. */
export const MANUAL_RAILGUN_LONG_PRESS_SEC = 0.6;
/** Marker sphere is infinitely far: markers are projected as directions. */
export const MARKER_EDGE_PAD = 28;

/**
 * Applies the Helm-style radial deadzone and power curve to a stick vector whose magnitude is
 * already normalised to [0, 1] of the stick radius. Direction is preserved.
 *
 * @param {number} x
 * @param {number} y
 * @param {number} [deadzone=MANUAL_STICK_DEADZONE]
 * @param {number} [curve=MANUAL_STICK_CURVE]
 * @returns {{ x: number, y: number }}
 */
export function applyStickResponse(x, y, deadzone = MANUAL_STICK_DEADZONE, curve = MANUAL_STICK_CURVE) {
  const rawMag = Math.min(1, Math.hypot(x || 0, y || 0));
  if (!(rawMag > deadzone)) return { x: 0, y: 0 };
  const rescaled = Math.min(1, Math.max(0, (rawMag - deadzone) / (1 - deadzone)));
  const curved = curve !== 1 ? Math.pow(rescaled, curve) : rescaled;
  const angle = Math.atan2(y, x);
  return { x: Math.cos(angle) * curved, y: Math.sin(angle) * curved };
}

/** Wraps an angle to [-PI, PI). */
export function wrapPi(a) {
  return ((a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
}

export function clampAimPitch(pitch) {
  return Math.max(-MANUAL_MAX_PITCH_RAD, Math.min(MANUAL_MAX_PITCH_RAD, Number.isFinite(pitch) ? pitch : 0));
}

/** World direction (unit) of an aim yaw/pitch pair. */
export function aimToDir(yaw, pitch) {
  const cp = Math.cos(pitch);
  return { x: cp * Math.cos(yaw), y: cp * Math.sin(yaw), z: Math.sin(pitch) };
}

/** Yaw/pitch of a (not necessarily unit) world direction. */
export function dirToAim(dir) {
  const x = dir?.x ?? 0;
  const y = dir?.y ?? 0;
  const z = dir?.z ?? 0;
  const h = Math.hypot(x, y);
  if (h < 1e-9 && Math.abs(z) < 1e-9) return { yaw: 0, pitch: 0 };
  return { yaw: Math.atan2(y, x), pitch: Math.atan2(z, h) };
}

/**
 * Advances a world-frame crosshair `{ yaw, pitch }` by stick / key input.
 *
 * @param {{ yaw: number, pitch: number }} aim
 * @param {{ x?: number, y?: number }} input - already response-curved; +x = stick right (yaw +),
 *   +y = stick down (pitch -).
 * @param {number} zoom
 * @param {number} dt
 * @returns {{ yaw: number, pitch: number }}
 */
export function stepCrosshairAim(aim, input, zoom, dt) {
  const z = Math.max(0.6, Number.isFinite(zoom) ? zoom : 1);
  const step = Math.max(0, Math.min(0.1, Number.isFinite(dt) ? dt : 0));
  const ix = input?.x || 0;
  const iy = input?.y || 0;
  return {
    // Stick right = look right (starboard): physics yaw increases to starboard in this game
    // (the gunner camera turns right as yaw grows).
    yaw: wrapPi(aim.yaw + (ix * MANUAL_YAW_RATE * step) / z),
    // Stick up (negative screen y) = pitch up.
    pitch: clampAimPitch(aim.pitch - (iy * MANUAL_PITCH_RATE * step) / z),
  };
}

/**
 * PROW and STERN world directions of a ship pose `{ angle, pitch, rollAngle }`.
 */
export function getBowSternDirs(pose) {
  const prow = bodyToWorld({ x: 1, y: 0, z: 0 }, pose || {});
  return { prow, stern: { x: -prow.x, y: -prow.y, z: -prow.z } };
}

/**
 * Projects a camera-space direction (three.js camera frame: +X right, +Y up, -Z forward) to the
 * viewport. Directions in front land on the screen (maybe outside the frustum); directions behind
 * return a far point on the side the direction leans towards so edge clamping can aim the arrow.
 *
 * @param {{ x: number, y: number, z: number }} view
 * @param {number} fovDeg - vertical field of view
 * @param {number} width
 * @param {number} height
 * @returns {{ screenX: number, screenY: number, inFrustum: boolean, behind: boolean }}
 */
export function projectViewDirToScreen(view, fovDeg, width, height) {
  const w = Math.max(1, width || 1280);
  const h = Math.max(1, height || 720);
  const vx = view?.x ?? 0;
  const vy = view?.y ?? 0;
  const vz = view?.z ?? 0;
  const forward = -vz;
  if (forward > 1e-4) {
    const tanHalf = Math.tan(((fovDeg || 62) * Math.PI) / 360);
    const aspect = w / h;
    const ndcX = vx / forward / (tanHalf * aspect);
    const ndcY = vy / forward / tanHalf;
    return {
      screenX: (ndcX * 0.5 + 0.5) * w,
      screenY: (-ndcY * 0.5 + 0.5) * h,
      inFrustum: Math.abs(ndcX) <= 1 && Math.abs(ndcY) <= 1,
      behind: false,
    };
  }
  // Behind (or edge-on): point out from the centre along the lateral lean (down when dead astern).
  let lx = vx;
  let ly = -vy;
  const len = Math.hypot(lx, ly);
  if (len < 1e-6) {
    lx = 0;
    ly = 1;
  } else {
    lx /= len;
    ly /= len;
  }
  return {
    screenX: w * 0.5 + lx * 1e5,
    screenY: h * 0.5 + ly * 1e5,
    inFrustum: false,
    behind: true,
  };
}

/**
 * Clamps a screen point to the viewport edge (inset by `pad`). `angle` is the direction from the
 * viewport centre to the original point (0 = right, +PI/2 = down), used to orient edge arrows.
 *
 * @returns {{ x: number, y: number, clamped: boolean, angle: number }}
 */
export function clampMarkerToEdge(screenX, screenY, width, height, pad = MARKER_EDGE_PAD) {
  const w = Math.max(pad * 2 + 10, width || 1280);
  const h = Math.max(pad * 2 + 10, height || 720);
  const cx = w / 2;
  const cy = h / 2;
  const rx = (Number.isFinite(screenX) ? screenX : cx) - cx;
  const ry = (Number.isFinite(screenY) ? screenY : cy) - cy;
  const angle = Math.atan2(ry, rx);
  const halfW = w / 2 - pad;
  const halfH = h / 2 - pad;
  if (Math.abs(rx) <= halfW && Math.abs(ry) <= halfH) {
    return { x: screenX, y: screenY, clamped: false, angle };
  }
  if (Math.abs(rx) < 1e-6 && Math.abs(ry) < 1e-6) {
    return { x: cx, y: cy + halfH, clamped: true, angle: Math.PI / 2 };
  }
  const sx = Math.abs(rx) > 1e-6 ? halfW / Math.abs(rx) : Infinity;
  const sy = Math.abs(ry) > 1e-6 ? halfH / Math.abs(ry) : Infinity;
  const s = Math.min(sx, sy);
  return { x: cx + rx * s, y: cy + ry * s, clamped: true, angle };
}

/**
 * Resolves a marker: projects `view` and clamps it to the viewport edge when needed.
 *
 * @returns {{ x: number, y: number, onScreen: boolean, clamped: boolean, angle: number, behind: boolean }}
 */
export function resolveMarkerOnScreen(view, fovDeg, width, height, pad = MARKER_EDGE_PAD) {
  const p = projectViewDirToScreen(view, fovDeg, width, height);
  const c = clampMarkerToEdge(p.screenX, p.screenY, width, height, pad);
  return {
    x: c.x,
    y: c.y,
    onScreen: p.inFrustum && !c.clamped,
    clamped: c.clamped,
    angle: c.angle,
    behind: p.behind,
  };
}

/**
 * Single gate for "gunnery targeting is unavailable". Today that means the ship's sensors are
 * offline (hyperspace / ion-surge reboot). Extension point: a future "targeting" matrix system
 * should return true here when that system is unpowered or destroyed (offline => unavailable).
 *
 * @param {object|null} ship
 * @returns {boolean}
 */
export function isTargetingUnavailable(ship) {
  if (!ship) return false;
  if (ship.sensorsOnline === false) return true;
  // Future: if (ship.powerMap?.targeting !== undefined && ship.powerMap.targeting <= 0) return true;
  return false;
}

const GALACTICA_GROUPS = Object.freeze([
  { key: 'weapons_laser_fore', label: 'FWD' },
  { key: 'weapons_laser_port_fwd', label: 'PORT-F' },
  { key: 'weapons_laser_port_aft', label: 'PORT-A' },
  { key: 'weapons_laser_stbd_fwd', label: 'STBD-F' },
  { key: 'weapons_laser_stbd_aft', label: 'STBD-A' },
]);

const YAMATO_LABELS = Object.freeze({
  laser_f1: 'F1', laser_f2: 'F2', laser_f3: 'F3', laser_a1: 'A1', laser_a2: 'A2',
});
const NEBULON_LABELS = Object.freeze({
  laser_fwd_dorsal: 'DORS',
  laser_fwd_ventral: 'VENT',
  laser_broadside_port: 'PORT',
  laser_broadside_stbd: 'STBD',
});

/**
 * Bearing units (what the indicator row shows) for a hull. Each unit is a list of mounts.
 * Frigate and Dreadnought: one unit per turret. Battlestar: five battery groups.
 * Hulls without laser turrets (corvette) return [].
 *
 * @param {string} hullClass
 * @returns {Array<{ id: string, label: string, mounts: object[] }>}
 */
export function getLaserBearingUnits(hullClass) {
  if (isHull(hullClass, 'yamato')) { // ship-specific: Yamato laser bearing units
    return YAMATO_TURRETS.map((m) => ({ id: m.id, label: YAMATO_LABELS[m.id] || m.id, mounts: [m] }));
  }
  if (isHull(hullClass, 'nebulon_b')) { // ship-specific: Nebulon laser bearing units
    return NEBULON_TURRETS.map((m) => ({ id: m.id, label: NEBULON_LABELS[m.id] || m.id, mounts: [m] }));
  }
  if (isHull(hullClass, 'nx01')) { // ship-specific: NX-01 laser bearing units
    return NX01_TURRETS.map((m) => ({ id: m.id, label: m.label || m.id, mounts: [m] }));
  }
  if (isHull(hullClass, 'galactica')) { // ship-specific: Galactica laser bearing units
    return GALACTICA_GROUPS.map((g) => ({
      id: g.key,
      label: g.label,
      mounts: GALACTICA_TURRETS.filter((m) => m.systemKey === g.key),
    }));
  }
  return [];
}

/** True when a live `ship.weapons.turrets[]` entry can fire (powered, healthy, not failed / disabled). */
export function isTurretStateReady(state) {
  if (!state) return true;
  if (state.disabled || state.failed) return false;
  if (state.powered === false) return false;
  if ((state.health ?? 100) <= 0) return false;
  return true;
}

/**
 * Which laser units can bear on a world direction.
 *
 * Direction only (mount parallax ignored). A unit "bears" when any of its mounts has the direction
 * inside its arc (`clampToArc(...).inArc`); it is "ready" when such a mount is also powered and
 * healthy per the live turret states. `turretStates` is `ship.weapons.turrets` (matched by id);
 * missing entries count as ready.
 *
 * @param {string} hullClass
 * @param {{ angle?: number, pitch?: number, rollAngle?: number }} pose
 * @param {{ x: number, y: number, z: number }} aimDirWorld
 * @param {Array<object>} [turretStates]
 * @param {{ weaponsOnline?: boolean, powerMap?: object }} [ctx] - same readiness inputs as the
 *   client's `canFireLaser`: weapons online and laser power > 0 (per-turret key, else `weapons_laser`).
 * @returns {{ total: number, bearing: number, ready: number, units: Array<{ id: string, label: string, inArc: boolean, ready: boolean }> }}
 */
export function getLaserBearing(hullClass, pose, aimDirWorld, turretStates = [], ctx = {}) {
  const weaponsOnline = ctx?.weaponsOnline !== false;
  const pm = ctx?.powerMap && typeof ctx.powerMap === 'object' ? ctx.powerMap : null;
  const hasPerTurretPower = Boolean(pm && Object.keys(pm).some((k) => k.startsWith('weapons_laser_')));
  const mountPowered = (m) => {
    if (!pm) return true;
    const pwr = m.systemKey && (m.systemKey in pm)
      ? (pm[m.systemKey] ?? 0)
      : (hasPerTurretPower ? 0 : (pm.weapons_laser ?? 0));
    return pwr > 0;
  };
  const unitsDef = getLaserBearingUnits(hullClass);
  const stateById = new Map();
  if (Array.isArray(turretStates)) {
    for (const t of turretStates) if (t && t.id) stateById.set(t.id, t);
  }
  const bodyDir = worldToBody(aimDirWorld || { x: 1, y: 0, z: 0 }, pose || {});
  const units = unitsDef.map((u) => {
    let inArc = false;
    let ready = false;
    for (const m of u.mounts) {
      const des = turretDesired(m, bodyDir);
      const bears = clampToArc(m, des.yaw, des.elev).inArc;
      if (!bears) continue;
      inArc = true;
      if (weaponsOnline && mountPowered(m) && isTurretStateReady(stateById.get(m.id))) ready = true;
    }
    return { id: u.id, label: u.label, inArc, ready };
  });
  return {
    total: units.length,
    bearing: units.filter((u) => u.inArc).length,
    ready: units.filter((u) => u.inArc && u.ready).length,
    units,
  };
}

/** Light state for one bearing unit: 'lit' (bears & ready), 'dim' (bears, not ready), 'off'. */
export function getBearingLightState(unit) {
  if (!unit || !unit.inArc) return 'off';
  return unit.ready ? 'lit' : 'dim';
}
