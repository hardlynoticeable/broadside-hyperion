/**
 * BROADSIDE HYPERION — Weapons Control Console
 *
 * Implements Gunner 360° Free-Look with ship motion perturbation and damageable recentering,
 * viewport target identification with spinning acquisition pentagons, linked target weapon
 * option boxes with universal Red/Yellow/Green range indicators, auto-tracked fire orders,
 * and velocity-inherited lead calculation.
 */

import {
  MAX_AIM_PITCH_RAD,
  TARGET_ACQUIRE_TIME,
  TARGET_TYPE_LABELS,
  LASER_MUZZLE_SPEED,
  FLAK_BURST_RADIUS,
  ASTEROID_DETECT_RANGE,
  MAX_VISIBLE_ASTEROIDS,
  makeTargetKey,
  hasShipLasers,
  hasShipRailgun,
  hasShipFlak,
  getAllowedWeaponsForTarget,
  isWeaponAllowedForTarget,
  getWeaponMaxRange,
  getWeaponRangeState,
  getFlakRangeState,
  collectTargetCandidates,
  collectTargetOccluders,
  findTargetOccluder,
  TARGET_OCCLUSION_LOSS_SEC,
  computeTargetLeadAim,
  getShipTorpedoConeHalfAngle,
  isTargetInForwardTorpedoArc,
  checkFlakBearing,
} from './gunnery-targeting.js';
import { getSafeControlFraction } from './thermal-safety.js';
import { getShipAlliance } from './alliances.js';
import { YAMATO_LASER_SYSTEM_KEYS } from './yamato-spec.js';
import { GALACTICA_LASER_SYSTEM_KEYS, GALACTICA_TURRETS, GALACTICA_TORPEDO_SPEED_MULT } from './galactica-spec.js';
import { NEBULON_TURRETS, NEBULON_TORPEDO_TUBES, getTorpedoConeAlignment } from './nebulon-spec.js';
import { NX01_TURRETS, NX01_TORPEDO_SPEED_MULT } from './nx01-spec.js';
import {
  getHullDescriptor,
  hullHasShields,
  isHull,
  hullCap,
} from '../../shared/hulls/hull-registry.js';
import { applyHullDiagramLayout } from './hull-diagram.js';
import {
  MANUAL_AIM_HEARTBEAT_SEC,
  MANUAL_RAILGUN_LONG_PRESS_SEC,
  applyStickResponse,
  aimToDir,
  clampAimPitch,
  stepCrosshairAim,
  getBowSternDirs,
  resolveMarkerOnScreen,
  getLaserBearing,
  getBearingLightState,
  isTargetingUnavailable,
} from './manual-gunnery.js';

/** Changed-aim sends in manual mode are limited to ~30 Hz; the heartbeat covers the idle case. */
const MANUAL_AIM_CHANGE_SEND_SEC = 1 / 30;

const PER_TURRET_LASER_SYSTEM_KEYS = [...YAMATO_LASER_SYSTEM_KEYS, ...GALACTICA_LASER_SYSTEM_KEYS];

/** Returns true when laser battery heat is at or above the 80% warning threshold or overheated. */
function isLaserOverheating(weapons = {}) {
  return Boolean(weapons.overheated || (weapons.laserHeat ?? 0) >= (weapons.maxLaserHeat ?? 100) * 0.8);
}

/** Resolves the configured railgun/main-gun charge duration in seconds. */
function getRailgunChargeDuration(weapons = {}, ship = null) {
  return weapons.railgunChargeTime ?? weapons.chargeTime ?? (isHull(ship?.hullClass, 'rocinante') ? 1.875 : 2.5); // ship-specific: Rocinante railgun charge time
}

/**
 * Resolves laser battery power, integrity, thermal failure, and safety status across
 * single-system or multi-turret hulls (Frigate, Dreadnought, Battlestar).
 */
function resolveLaserStatus(weapons = {}, powerMap = {}, cMap = null, thermal = {}) {
  const turrets = Array.isArray(weapons.turrets) && weapons.turrets.length > 0 ? weapons.turrets : null;
  if (!turrets) {
    const hasPower = (powerMap.weapons_laser ?? 1) > 0;
    const intact = (weapons.laserHealth ?? 100) > 0 && (weapons.laserHardware?.health ?? 100) > 0;
    const failed = Boolean(thermal.laser?.failed);
    const offline = !hasPower || !intact || failed;
    const unsafe = !offline && getSafeControlFraction(powerMap.weapons_laser ?? 1, cMap ? (cMap.weapons_laser ?? 0) : 1).unsafe;
    return { hasPower, intact, failed, offline, unsafe };
  }
  const hasPerTurretPwr = PER_TURRET_LASER_SYSTEM_KEYS.some(k => k in powerMap);
  const hasPerTurretCool = Boolean(cMap && PER_TURRET_LASER_SYSTEM_KEYS.some(k => k in cMap));
  let activeCount = 0;
  let anyPowered = false;
  let anyIntact = false;
  let anyUnsafe = false;
  let allFailed = true;
  for (const tr of turrets) {
    const key = tr.systemKey;
    const tPwr = key && (key in powerMap) ? (powerMap[key] ?? 0) : (hasPerTurretPwr ? 0 : (powerMap.weapons_laser ?? 1));
    const tCol = cMap ? (key && (key in cMap) ? (cMap[key] ?? 0) : (hasPerTurretCool ? 0 : (cMap.weapons_laser ?? 0))) : 1;
    const tFailed = Boolean(tr.failed);
    const tHp = tr.health ?? 100;
    if (!tFailed) allFailed = false;
    if (tHp > 0) anyIntact = true;
    if (tPwr > 0 && tr.powered !== false) anyPowered = true;
    if (!tFailed && tHp > 0 && tPwr > 0 && tr.powered !== false) {
      activeCount++;
      if (getSafeControlFraction(tPwr, tCol).unsafe) anyUnsafe = true;
    }
  }
  const failed = allFailed;
  const hasPower = anyPowered;
  const intact = anyIntact;
  const offline = activeCount === 0;
  const unsafe = !offline && anyUnsafe;
  return { hasPower, intact, failed, offline, unsafe };
}

/**
 * Resolves Point-Defense Flak power, coolant, integrity, thermal safety, and effectiveness
 * across single-flak hulls and dual-side Port/Starboard hulls (Dreadnought, Battlestar).
 */
function resolveFlakStatus(ship, weapons = {}, powerMap = {}, cMap = null, thermal = {}) {
  const flakSides = weapons.flakSides;
  const hasDualFlakSides = Boolean(flakSides && (flakSides.port || flakSides.starboard));
  if (!hasDualFlakSides) {
    const cooldown = weapons.flakCooldown || 0;
    const power = powerMap.weapons_flak ?? 1;
    const coolant = cMap ? (cMap.weapons_flak ?? 0) : 1;
    const health = weapons.flakHealth ?? weapons.flakHardware?.health ?? 100;
    const destroyed = (weapons.flakHardware?.health ?? 100) <= 0 || (weapons.flakHealth ?? 100) <= 0;
    const intact = !destroyed;
    const hasPower = power > 0;
    const failed = Boolean(thermal.flak?.failed);
    const overheated = Boolean(weapons.flakOverheated || thermal.flak?.overheated);
    const offline = ship?.weaponsOnline === false || weapons.flakOnline === false || !intact || !hasPower || failed;
    const unsafe = !offline && getSafeControlFraction(power, coolant).unsafe;
    const effectiveness = !offline
      ? (typeof weapons.flakEffectiveness === 'number'
        ? weapons.flakEffectiveness
        : (Math.max(0, Math.min(100, health)) / 100) * power)
      : 0;
    return {
      hasDualFlakSides: false,
      cooldown,
      power,
      coolant,
      health,
      destroyed,
      intact,
      hasPower,
      unpowered: !hasPower,
      failed,
      overheated,
      offline,
      unsafe,
      effectiveness,
    };
  }

  const withSideMaps = (raw, key) => {
    const hasSidePowerKeys = 'weapons_flak_port' in powerMap || 'weapons_flak_starboard' in powerMap;
    const hasSideCoolKeys = Boolean(cMap && ('weapons_flak_port' in cMap || 'weapons_flak_starboard' in cMap));
    const pwr = key in powerMap
      ? (powerMap[key] ?? 0)
      : (raw.power ?? (hasSidePowerKeys ? 0 : (powerMap.weapons_flak ?? (raw.online !== false ? 1 : 0))));
    const col = cMap
      ? (key in cMap ? (cMap[key] ?? 0) : (raw.coolant ?? (hasSideCoolKeys ? 0 : (cMap.weapons_flak ?? 0))))
      : (raw.coolant ?? (raw.online !== false ? 1 : 0));
    return {
      ...raw,
      power: pwr,
      coolant: col,
    };
  };
  const pSide = withSideMaps(flakSides.port || {}, 'weapons_flak_port');
  const sSide = withSideMaps(flakSides.starboard || {}, 'weapons_flak_starboard');
  const sides = [pSide, sSide];
  const onlineSides = sides.filter(s => s.online !== false && !s.failed && (s.health ?? 100) > 0 && (s.power ?? 1) > 0);
  const anyDamaged = sides.some(s => (s.health ?? 100) < 100);
  const readyCds = onlineSides.map(s => s.cooldown ?? 0);
  const cooldown = readyCds.length > 0 ? Math.min(...readyCds) : Math.min(pSide.cooldown ?? 0, sSide.cooldown ?? 0);
  const power = Math.max(pSide.power ?? 0, sSide.power ?? 0);
  const coolant = Math.max(pSide.coolant ?? 0, sSide.coolant ?? 0);
  let health = Math.round(((pSide.health ?? 100) + (sSide.health ?? 100)) / 2);
  const destroyed = (pSide.health ?? 100) <= 0 && (sSide.health ?? 100) <= 0;
  const intact = !destroyed;
  const failed = Boolean(pSide.failed && sSide.failed);
  const hasPower = (pSide.power ?? 0) > 0 || (sSide.power ?? 0) > 0;
  const unpowered = !destroyed && !failed && !hasPower;
  const overheated = Boolean(pSide.overheated || sSide.overheated);
  const offline = ship?.weaponsOnline === false || onlineSides.length === 0;
  const unsafe = !offline && onlineSides.some(s => getSafeControlFraction(s.power ?? 1, s.coolant ?? 1).unsafe);
  const sideEff = (s) => (s.online !== false && !s.failed && (s.health ?? 100) > 0 && (s.power ?? 1) > 0)
    ? (typeof s.effectiveness === 'number'
      ? s.effectiveness
      : (Math.max(0, Math.min(100, s.health ?? 100)) / 100) * (s.power ?? 1))
    : 0;
  const effectiveness = Math.max(sideEff(pSide), sideEff(sSide));
  if (anyDamaged && !offline && health >= 100) health = 99;
  return {
    hasDualFlakSides: true,
    cooldown,
    power,
    coolant,
    health,
    destroyed,
    intact,
    hasPower,
    unpowered,
    failed,
    overheated,
    offline,
    unsafe,
    effectiveness,
  };
}
import {
  TARGET_BOX_GAP,
  buildTargetBoxLayoutConfig,
  placeTargetBox,
  planTargetBoxRearrangement,
  repackTargetBoxSide,
} from './target-box-layout.js';

/** Seconds an auto-closing pinned target box flashes before it is removed. */
export const TARGET_BOX_CLOSE_FLASH_SEC = 0.36;
/**
 * A box closes as 'behind' only after its target has been, continuously for this long, both in the
 * ship's rear 180 degrees AND behind the gunner's camera. The camera condition keeps a target the
 * gunner is looking at (free-look / FACE ENEMY) boxed however the helm turns the hull; the dwell
 * absorbs abeam flicker.
 */
export const TARGET_BOX_BEHIND_DWELL_SEC = 0.5;

export const GUNNER_FORWARD_SLEW = Object.freeze({
  maxYawRate: 7.5,
  maxPitchRate: 5.5,
  gain: 14.0,
  snapEps: 0.005,
});

export const GUNNER_TRACK_SLEW = Object.freeze({
  maxYawRate: 11.0,
  maxPitchRate: 8.0,
  gain: 18.0,
});

export const TARGET_BOX_FLASH_DURATION = 0.42;
export const TARGET_BOX_SHUFFLE_GAIN = 22.0;
export const SHUFFLE_CLEARANCE_THRESHOLD_PX = 40;

/**
 * Checks whether a target lies within the 180-degree forward hemisphere arc
 * centered on the gunner's current view direction (+/-90 deg from view center).
 *
 * @param {{ x: number, y: number, z?: number }|null} targetPos
 * @param {object|null} myShip
 * @param {number} [gunnerWorldAngle=0]
 * @param {number} [gunnerAimPitch=0]
 * @param {object|null} [proj=null]
 * @returns {boolean}
 */
export function isTargetInGunnerViewArc(targetPos, myShip, gunnerWorldAngle = 0, gunnerAimPitch = 0, proj = null) {
  if (
    !targetPos ||
    !myShip?.pos ||
    !Number.isFinite(targetPos.x) ||
    !Number.isFinite(targetPos.y) ||
    !Number.isFinite(myShip.pos.x) ||
    !Number.isFinite(myShip.pos.y)
  ) {
    return proj ? proj.visible !== false : true;
  }

  const dx = targetPos.x - myShip.pos.x;
  const dy = targetPos.y - myShip.pos.y;
  const dz = (targetPos.z || 0) - (myShip.pos.z || 0);
  const dist = Math.hypot(dx, dy, dz);
  if (dist < 1e-6) return true;

  const yaw = Number.isFinite(gunnerWorldAngle) ? gunnerWorldAngle : (myShip.angle || 0);
  const pitch = Number.isFinite(gunnerAimPitch) ? gunnerAimPitch : 0;
  const relYaw = (((Math.atan2(dy, dx) - yaw) + Math.PI) % (Math.PI * 2) + (Math.PI * 2)) % (Math.PI * 2) - Math.PI;

  const cosP = Math.cos(pitch);
  const vx = cosP * Math.cos(yaw);
  const vy = cosP * Math.sin(yaw);
  const vz = Math.sin(pitch);
  const dot3D = (dx * vx + dy * vy + dz * vz) / dist;

  return Math.abs(relYaw) <= Math.PI * 0.5 + 1e-4 && dot3D >= -1e-4;
}

/**
 * Clamps projected screen coordinates radially from the viewport center onto the
 * inner screen perimeter when a target is inside the 180-degree gunner view arc
 * but outside the narrower camera frustum.
 *
 * @param {number} screenX
 * @param {number} screenY
 * @param {number} [viewportWidth=1280]
 * @param {number} [viewportHeight=720]
 * @param {number} [pad=32]
 * @returns {{ screenX: number, screenY: number, clamped: boolean }}
 */
export function clampTargetToViewportEdge(screenX, screenY, viewportWidth = 1280, viewportHeight = 720, pad = 32) {
  const w = Math.max(pad * 2 + 10, viewportWidth || 1280);
  const h = Math.max(pad * 2 + 10, viewportHeight || 720);
  const minX = pad;
  const maxX = w - pad;
  const minY = pad;
  const maxY = h - pad;

  if (
    Number.isFinite(screenX) &&
    Number.isFinite(screenY) &&
    screenX >= minX &&
    screenX <= maxX &&
    screenY >= minY &&
    screenY <= maxY
  ) {
    return { screenX, screenY, clamped: false };
  }

  const cx = w * 0.5;
  const cy = h * 0.5;
  const rx = (Number.isFinite(screenX) ? screenX : cx) - cx;
  const ry = (Number.isFinite(screenY) ? screenY : cy) - cy;
  const halfW = maxX - cx;
  const halfH = maxY - cy;

  if (Math.abs(rx) < 1e-5 && Math.abs(ry) < 1e-5) {
    return { screenX: cx, screenY: minY, clamped: true };
  }

  const scaleX = Math.abs(rx) > 1e-5 ? halfW / Math.abs(rx) : Infinity;
  const scaleY = Math.abs(ry) > 1e-5 ? halfH / Math.abs(ry) : Infinity;
  const scale = Math.min(scaleX, scaleY);

  return {
    screenX: Math.max(minX, Math.min(maxX, cx + rx * scale)),
    screenY: Math.max(minY, Math.min(maxY, cy + ry * scale)),
    clamped: true,
  };
}

/**
 * Solves quadratic intercept for ballistic velocity inheritance:
 * |p_rel + v_rel * t| = v_proj * t
 */
export function calculateLeadTarget(shooterPos, shooterVel, targetPos, targetVel, projectileSpeed) {
  if (!shooterPos || !targetPos) {
    return { x: 0, y: 0, z: 0, aimAngle: 0, aimPitch: 0, t: 0, timeToIntercept: 0 };
  }

  const px = targetPos.x - shooterPos.x;
  const py = targetPos.y - shooterPos.y;
  const pz = (targetPos.z || 0) - (shooterPos.z || 0);

  const vx = (targetVel?.x || 0) - (shooterVel?.x || 0);
  const vy = (targetVel?.y || 0) - (shooterVel?.y || 0);
  const vz = (targetVel?.z || 0) - (shooterVel?.z || 0);

  const a = vx * vx + vy * vy + vz * vz - projectileSpeed * projectileSpeed;
  const b = 2 * (px * vx + py * vy + pz * vz);
  const c = px * px + py * py + pz * pz;

  let t = 0;
  const disc = b * b - 4 * a * c;

  if (Math.abs(a) < 1e-8) {
    if (Math.abs(b) > 1e-8) {
      const root = -c / b;
      if (root > 0) t = root;
    }
  } else if (disc >= 0) {
    const sqrtDisc = Math.sqrt(disc);
    const t1 = (-b - sqrtDisc) / (2 * a);
    const t2 = (-b + sqrtDisc) / (2 * a);

    if (t1 > 0 && t2 > 0) {
      t = Math.min(t1, t2);
    } else if (t1 > 0) {
      t = t1;
    } else if (t2 > 0) {
      t = t2;
    }
  }

  if (t <= 0) {
    const dist = Math.hypot(px, py, pz);
    t = dist / Math.max(1, projectileSpeed);
  }

  const targetFutureX = targetPos.x + (targetVel?.x || 0) * t;
  const targetFutureY = targetPos.y + (targetVel?.y || 0) * t;
  const targetFutureZ = (targetPos.z || 0) + (targetVel?.z || 0) * t;

  const muzzleDirX = (px + vx * t) / t;
  const muzzleDirY = (py + vy * t) / t;
  const muzzleDirZ = (pz + vz * t) / t;
  const aimAngle = Math.atan2(muzzleDirY, muzzleDirX);
  const muzzleDirH = Math.hypot(muzzleDirX, muzzleDirY);
  const aimPitch = Math.atan2(muzzleDirZ, Math.max(1e-5, muzzleDirH));

  return {
    x: targetFutureX,
    y: targetFutureY,
    z: targetFutureZ,
    aimAngle,
    aimPitch,
    t,
    timeToIntercept: t,
  };
}

/** Continuous pointer-move weapons input coalescing interval (30 Hz max). */
const INPUT_COALESCE_MS = 1000 / 30;

export class WeaponsController {
  /**
   * @param {object} [options={}]
   * @param {function} [options.send] - Network send callback: send(msg)
   * @param {object} [options.sound] - SoundSynthesizer instance
   * @param {function} [options.getCamera] - Callback returning current viewport camera { x, y, zoom }
   * @param {object} [options.renderer] - SpaceRenderer instance
   * @param {string} [options.myTeam] - 'alpha' | 'omega'
   * @param {boolean} [options.isActive=true] - Input activation status
   * @param {string} [options.selectedWeapon='laser'] - 'laser' | 'railgun' | 'torpedo' | 'flak'
   */
  constructor(options = {}) {
    this.send = typeof options === 'function' ? options : (options.send || options.sendInput || (() => {}));
    this.sound = options.sound || options.soundSynth || null;
    this.getCamera = options.getCamera || (() => ({ x: 0, y: 0, zoom: 1 }));
    this.renderer = options.renderer || null;
    this.myTeam = options.myTeam || 'alpha';

    this.isActive = options.isActive !== undefined ? Boolean(options.isActive) : true;
    this.selectedWeapon = options.selectedWeapon || 'laser';

    this.aimAngle = 0;
    this.aimPitch = 0;
    this.isFiringLaser = false;
    this.isChargingRailgun = false;

    // Manual Gunnery mode (client-only; never switched automatically, see Gotcha #89)
    this.manualMode = false;

    // Weapons optical zoom state (mouse wheel / 2-finger pinch)
    this.weaponsZoom = 1.0;
    this.isPinchZooming = false;
    this._pinchStartDist = 0;
    this._pinchStartZoom = 1.0;

    // Cached lead reticle coordinates
    this.leadReticle = null;
    this.latestSnapshot = null;
    this._lastShip = null;
    this._lastEnemyShip = null;
    this._maxTorpCd = 3.0;

    // Gunner 360° Free-Look & Motion Perturbation State
    this.gunnerLookOffset = 0;      // Current combined look yaw offset [-PI, PI]
    this.desiredLookOffset = 0;     // Gunner intended look angle controlled by stick/keys/drag
    this.viewPerturbation = 0;      // Transient displacement caused by ship motion & rotation
    this.gunnerPitchOffset = 0;     // Vertical pitch offset [-1.35, 1.35]
    this.viewAutoMode = null;       // null | 'forward' | 'face_enemy'
    this._focusedEnemyId = null;
    this._facedEnemyIds = new Set();
    this.isLookingDrag = false;
    this.lookDragStart = { x: 0, y: 0 };
    this.lookStickVec = { x: 0, y: 0 };
    this.lookKeys = {
      KeyA: false,
      KeyD: false,
      KeyW: false,
      KeyS: false,
      ArrowLeft: false,
      ArrowRight: false,
      ArrowUp: false,
      ArrowDown: false,
      clear() {
        this.KeyA = false;
        this.KeyD = false;
        this.KeyW = false;
        this.KeyS = false;
        this.ArrowLeft = false;
        this.ArrowRight = false;
        this.ArrowUp = false;
        this.ArrowDown = false;
      },
    };

    // Click/Tap to fire & Target Identification state
    this.isPointerFiring = false;
    this.railgunPointerCharging = false;
    this.pendingRailgunAutoFire = false;
    this.pointerDownTime = 0;
    this._prevVel = null;

    this.trackedTargets = new Map();
    // Pinned target option boxes: key -> view (see _createTargetBoxView)
    this.openTargetBoxes = new Map();
    this._boxRearrangePending = false;
    this._boxLayoutSize = null;
    this._boxCfgCache = null;
    this._targetingOverlayCleared = false;
    this._lastOverlaySnapshot = null;
    this.selectedTargetKey = null;
    this._pointerState = null;
    this._touchState = null;
    this._activeOrdersCache = { laserTarget: null, railgunTarget: null, flakTargets: [] };
    this._flakOrderPending = new Map();
    this._activeOrdersSignature = null;
    this._prevServerCharging = false;
    this._lastPointerFireEmitAt = null;
    this._pendingPointerFirePayload = null;
    this._pointerFireCoalesceTimer = null;

    this.bound = false;
    this._listeners = [];

    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      this.bind();
    }
  }

  /**
   * Activates or deactivates Weapons input handling.
   * When deactivated, immediately clears held firing triggers and active look pointers.
   *
   * @param {boolean} active
   */
  setActive(active) {
    this.isActive = Boolean(active);
    if (!this.isActive) {
      if (typeof this.lookKeys?.clear === 'function') {
        this.lookKeys.clear();
      } else {
        for (const k in this.lookKeys) {
          if (typeof this.lookKeys[k] === 'boolean') this.lookKeys[k] = false;
        }
      }
      this.lookStickVec = { x: 0, y: 0 };
      this.isLookingDrag = false;
      this.isPinchZooming = false;
      this._pinchStartDist = 0;
      this._pointerState = null;
      this._touchState = null;
      this._prevVel = null;
      this.viewAutoMode = null;
      this._clearFaceEnemyFocus();
      this._syncViewModeButtons();
      this._cancelPointerFireWithoutFiring();
      this._resetManualInputs();
      this.clearTargetingOverlay();
      this.sound?.stopRailgunCharge?.(true);
    }
  }

  /**
   * Cancels pointer laser/railgun states without releasing a railgun shot.
   * Used when transitioning from an initial single-finger touch into a two-finger pinch
   * or when weapons controls deactivate.
   */
  _cancelPointerFireWithoutFiring() {
    this._clearPointerFireCoalesce();
    // Tracked fire orders (target box buttons) are server-side and are not held by a pointer:
    // a pinch-zoom or deactivation must not cancel them (only CEASE FIRE / the box button does).
    const laserOrder = this._hasActiveOrder('laser');
    const railgunOrder = this._hasActiveOrder('railgun');
    if (this.isPointerFiring || (this.isFiringLaser && !laserOrder)) {
      this.isPointerFiring = false;
      this.isFiringLaser = false;
      this.setLaserFiring(false);
    }
    this.isPointerFiring = false;
    this.railgunPointerCharging = false;
    this.pendingRailgunAutoFire = false;
    if (!railgunOrder) {
      this.isChargingRailgun = false;
      this.sound?.stopRailgunCharge?.(true);
    }
  }

  /**
   * True when a tracked fire order for `weapon` is active (local cache or latest server snapshot).
   *
   * @param {'laser'|'railgun'} weapon
   * @returns {boolean}
   */
  _hasActiveOrder(weapon) {
    const field = weapon === 'laser' ? 'laserTarget' : 'railgunTarget';
    return Boolean(this._activeOrdersCache?.[field] || this._lastShip?.weapons?.activeOrders?.[field]);
  }

  /**
   * Sets the weapons optical zoom magnification clamped to [0.6, 5.0].
   *
   * @param {number} zoom
   * @returns {number}
   */
  setZoom(zoom) {
    if (!Number.isFinite(zoom)) return this.weaponsZoom;
    this.weaponsZoom = Math.max(0.6, Math.min(5.0, zoom));
    if (typeof document !== 'undefined') {
      const zoomEl = document.getElementById('weapons-zoom-readout');
      if (zoomEl) {
        zoomEl.textContent = `ZOOM ${this.weaponsZoom.toFixed(1)}x`;
      }
    }
    return this.weaponsZoom;
  }

  /**
   * Multiplies current weapons optical zoom by the given factor.
   *
   * @param {number} factor
   * @returns {number}
   */
  adjustZoom(factor) {
    if (!Number.isFinite(factor) || factor <= 0) return this.weaponsZoom;
    return this.setZoom(this.weaponsZoom * factor);
  }

  /**
   * Safely checks whether the battle outcome overlay is currently visible.
   *
   * @returns {boolean}
   */
  _isOutcomeOverlayVisible() {
    if (typeof document === 'undefined') return false;
    const el = document.getElementById('battle-outcome-overlay');
    if (!el) return false;
    const isHidden = typeof el.classList?.contains === 'function' ? el.classList.contains('hidden') : false;
    const isDisplayNone = el.style && el.style.display === 'none';
    return !isHidden && !isDisplayNone;
  }

  /**
   * Checks whether Weapons controller is active and permitted to process inputs.
   *
   * @returns {boolean}
   */
  canHandleInput() {
    if (!this.isActive) return false;

    if (this._isOutcomeOverlayVisible()) {
      return false;
    }

    if (this.latestSnapshot && (
      this.latestSnapshot.replayActive ||
      this.latestSnapshot.state === 'gameover' ||
      this.latestSnapshot.state === 'game_over' ||
      this.latestSnapshot.state === 'restarting' ||
      this.latestSnapshot.state === 'lobby'
    )) {
      return false;
    }

    if (this._lastShip && (
      this._lastShip.destroyed === true ||
      (typeof this._lastShip.hullHp === 'number' && this._lastShip.hullHp <= 0)
    )) {
      return false;
    }

    if (typeof document !== 'undefined') {
      const lobby = document.getElementById('lobby-overlay');
      if (lobby && (lobby.classList.contains('active') || lobby.style.display === 'flex')) {
        return false;
      }

      const activeEl = document.activeElement;
      if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'SELECT')) {
        return false;
      }
    }

    return true;
  }

  /**
   * Normalizes an angle in radians to [-PI, PI].
   *
   * @param {number} rad
   * @returns {number}
   */
  normalizeAngle(rad) {
    return ((rad + Math.PI) % (Math.PI * 2) + (Math.PI * 2)) % (Math.PI * 2) - Math.PI;
  }

  /**
   * Returns authoritative gunner world facing angle (ship angle + look offset).
   *
   * @param {object} [myShip]
   * @returns {number}
   */
  getGunnerWorldAngle(myShip) {
    return (myShip?.angle || 0) + this.gunnerLookOffset;
  }

  /**
   * Returns current effective gunner aim pitch clamped to [-1.396, +1.396] radians (~±80°).
   *
   * @returns {number}
   */
  getGunnerAimPitch() {
    return Math.max(-1.396, Math.min(1.396, -0.03 + this.gunnerPitchOffset));
  }

  /**
   * Selects active firing weapon mode.
   *
   * @param {'laser'|'railgun'|'torpedo'|'flak'} mode
   */
  selectWeapon(mode) {
    if (!['laser', 'railgun', 'torpedo', 'flak'].includes(mode)) return;
    this.selectedWeapon = mode;

    if (typeof document !== 'undefined') {
      ['laser', 'railgun', 'torpedo', 'flak'].forEach((m) => {
        const btn = document.getElementById(`btn-select-${m}`);
        if (btn) {
          if (m === mode) btn.classList.add('active');
          else btn.classList.remove('active');
        }
      });
    }
  }

  /**
   * Clears the currently focused Face-Enemy target and cycle history.
   */
  _clearFaceEnemyFocus() {
    this._focusedEnemyId = null;
    if (this._facedEnemyIds) this._facedEnemyIds.clear();
    else this._facedEnemyIds = new Set();
  }

  /**
   * Returns true if `s` is a hostile ship relative to `me`, respecting
   * explicit server visibility lists in FFA as well as alliance groupings.
   *
   * @param {object|null} me
   * @param {object|null} s
   * @returns {boolean}
   */
  _isHostileShip(me, s) {
    if (!me || !s || s === me) return false;
    if (me.id != null && s.id != null && s.id === me.id) return false;
    if (Array.isArray(me.visibleHostileIds) && s.id != null && me.visibleHostileIds.includes(s.id)) {
      return true;
    }
    const myGroup = me.alliance || getShipAlliance(me);
    const otherGroup = s.alliance || getShipAlliance(s);
    return myGroup !== otherGroup;
  }

  /**
   * Normalizes `snap.ships` (array or id-keyed map) into an array of ship objects.
   *
   * @param {object|null} snap
   * @returns {Array<object>}
   */
  _listSnapshotShips(snap) {
    const ships = snap?.ships;
    if (!ships) return [];
    return Array.isArray(ships)
      ? ships
      : Object.entries(ships).map(([k, s]) => (s && s.id === undefined ? { ...s, id: k } : s));
  }

  /**
   * Updates and returns the maximum observed torpedo cooldown (minimum 3.0s).
   *
   * @param {object|null} weapons
   * @returns {number}
   */
  _resolveMaxTorpCooldown(weapons) {
    this._maxTorpCd = Math.max(
      this._maxTorpCd || 3.0,
      weapons?.torpedoCooldown || 0,
      weapons?.torpedoMaxCooldown || 0
    );
    return this._maxTorpCd;
  }

  /**
   * Collects live hostile ships currently visible on gunnery sensors, sorted nearest-first.
   *
   * @param {object|null} [myShip=this._lastShip]
   * @param {object|null} [enemyShip=null]
   * @returns {Array<object>}
   */
  _getVisibleEnemiesForView(myShip = this._lastShip, enemyShip = null) {
    const me = myShip || this._lastShip || null;
    if (!me) return [];

    const byKey = new Map();
    const addCandidate = (s) => {
      if (!s) return;
      const key = s.id ?? s;
      if (byKey.has(key)) return;
      if (s.id == null) {
        for (const existing of byKey.values()) {
          if (existing === s || (existing.pos && existing.pos === s.pos && existing.team === s.team)) {
            return;
          }
        }
      }
      byKey.set(key, s);
    };

    for (const snap of [this._lastOverlaySnapshot, this.latestSnapshot]) {
      if (!snap?.ships) continue;
      for (const s of this._listSnapshotShips(snap)) {
        if (this._isHostileShip(me, s)) {
          addCandidate(s);
        }
      }
    }
    addCandidate(enemyShip);
    addCandidate(this._lastEnemyShip);

    const visible = [];
    for (const s of byKey.values()) {
      if (
        s &&
        this._isHostileShip(me, s) &&
        s.destroyed !== true &&
        !(typeof s.hullHp === 'number' && s.hullHp <= 0) &&
        this.isEnemyVisibleForTracking(me, s)
      ) {
        visible.push(s);
      }
    }

    const mx = me.pos?.x ?? 0;
    const my = me.pos?.y ?? 0;
    const mz = me.pos?.z ?? 0;
    visible.sort((a, b) => {
      const da = ((a.pos?.x ?? 0) - mx) ** 2 + ((a.pos?.y ?? 0) - my) ** 2 + ((a.pos?.z ?? 0) - mz) ** 2;
      const db = ((b.pos?.x ?? 0) - mx) ** 2 + ((b.pos?.y ?? 0) - my) ** 2 + ((b.pos?.z ?? 0) - mz) ** 2;
      if (da !== db) return da - db;
      const ia = String(a.id ?? '');
      const ib = String(b.id ?? '');
      return ia < ib ? -1 : (ia > ib ? 1 : 0);
    });
    return visible;
  }

  /**
   * Returns true if tracking lock on the given enemy has been lost
   * (enemy missing, untrackable, or occluded past TARGET_OCCLUSION_LOSS_SEC).
   *
   * @param {object|null} ship
   * @param {object|null} enemy
   * @returns {boolean}
   */
  _isEnemyLockLost(ship, enemy) {
    if (!enemy || !this.isEnemyVisibleForTracking(ship, enemy)) return true;
    if (enemy.id != null && this._occlusionTimers?.get(makeTargetKey('enemy', enemy.id)) > TARGET_OCCLUSION_LOSS_SEC) {
      return true;
    }
    return false;
  }

  /**
   * Advances Face-Enemy focus to the next unlocked visible hostile on lock loss.
   *
   * @param {object|null} ship
   * @param {object|null} [enemyShip=null]
   * @returns {object|null}
   */
  _advanceFaceEnemyOnLockLost(ship, enemyShip = null) {
    if (!ship) {
      this.viewAutoMode = null;
      this._clearFaceEnemyFocus();
      return null;
    }
    if (!this._facedEnemyIds) this._facedEnemyIds = new Set();
    if (this._focusedEnemyId != null) {
      this._facedEnemyIds.add(this._focusedEnemyId);
    }
    const visible = this._getVisibleEnemiesForView(ship, enemyShip);
    const unlocked = visible.filter((e) => !this._isEnemyLockLost(ship, e));
    if (unlocked.length === 0) {
      this.viewAutoMode = null;
      this._clearFaceEnemyFocus();
      this._syncViewModeButtons(ship, null);
      return null;
    }
    let nextEnemy = unlocked.find((e) => !this._facedEnemyIds.has(e.id ?? '__enemy_0'));
    if (!nextEnemy) {
      this._facedEnemyIds.clear();
      nextEnemy = unlocked.find((e) => (e.id ?? '__enemy_0') !== this._focusedEnemyId) || unlocked[0];
    }
    const nextId = nextEnemy.id ?? '__enemy_0';
    this._focusedEnemyId = nextId;
    this._facedEnemyIds.add(nextId);
    this.viewAutoMode = 'face_enemy';
    this._syncViewModeButtons(ship, nextEnemy);
    return nextEnemy;
  }

  /**
   * Resolves the currently focused Face-Enemy ship if it is still live and visible.
   *
   * @param {object|null} [myShip=this._lastShip]
   * @param {object|null} [enemyShip=null]
   * @returns {object|null}
   */
  _getFocusedEnemyForView(myShip = this._lastShip, enemyShip = null) {
    if (this._focusedEnemyId == null) return null;
    const me = myShip || this._lastShip || null;
    if (!me) return null;
    const targetId = this._focusedEnemyId;
    const matchesId = (s) => Boolean(s && (s.id === targetId || (s.id == null && targetId === '__enemy_0')));
    const isUsable = (s) => Boolean(
      s &&
      this._isHostileShip(me, s) &&
      s.destroyed !== true &&
      !(typeof s.hullHp === 'number' && s.hullHp <= 0) &&
      this.isEnemyVisibleForTracking(me, s)
    );

    for (const snap of [this._lastOverlaySnapshot, this.latestSnapshot]) {
      if (!snap?.ships) continue;
      const rawDirect = !Array.isArray(snap.ships) ? snap.ships[targetId] : null;
      const direct = rawDirect && rawDirect.id === undefined ? { ...rawDirect, id: targetId } : rawDirect;
      const cand = direct || this._listSnapshotShips(snap).find((s) => this._isHostileShip(me, s) && matchesId(s)) || null;
      if (cand) {
        return isUsable(cand) ? cand : null;
      }
    }
    if (matchesId(enemyShip)) {
      return isUsable(enemyShip) ? enemyShip : null;
    }
    if (matchesId(this._lastEnemyShip)) {
      return isUsable(this._lastEnemyShip) ? this._lastEnemyShip : null;
    }
    return null;
  }

  /**
   * Resolves the current enemy ship snapshot for free-look tracking and HUD button state.
   *
   * @param {object|null} [myShip=this._lastShip]
   * @returns {object|null}
   */
  _resolveEnemyShipForView(myShip = this._lastShip) {
    if (this.viewAutoMode === 'face_enemy' && this._focusedEnemyId != null) {
      return this._getFocusedEnemyForView(myShip);
    }
    const me = myShip || this._lastShip || null;
    const isLiveHostile = (s) => Boolean(
      s && me && this._isHostileShip(me, s) && s.destroyed !== true &&
      !(typeof s.hullHp === 'number' && s.hullHp <= 0)
    );
    const snaps = [this._lastOverlaySnapshot, this.latestSnapshot];
    // 1. The gunner-designated target when it is a live hostile.
    const designatedId = me?.designatedTargetId;
    if (designatedId) {
      for (const snap of snaps) {
        const rawCand = Array.isArray(snap?.ships)
          ? snap.ships.find((s) => s?.id === designatedId)
          : snap?.ships?.[designatedId];
        const cand = rawCand && rawCand.id === undefined ? { ...rawCand, id: designatedId } : rawCand;
        if (isLiveHostile(cand)) return cand;
      }
    }
    // 2. The enemy the client was last handed, while it is still hostile to this ship.
    if (this._lastEnemyShip && (!me || this._isHostileShip(me, this._lastEnemyShip))) return this._lastEnemyShip;
    // 3. Nearest live hostile (first hostile when positions are unknown).
    for (const snap of snaps) {
      if (!snap?.ships || !me) continue;
      const hostiles = this._listSnapshotShips(snap).filter((s) => this._isHostileShip(me, s));
      const live = hostiles.filter(isLiveHostile);
      const pool = live.length ? live : hostiles;
      if (!pool.length) continue;
      if (me.pos) {
        let best = null;
        let bestD = Infinity;
        for (const s of pool) {
          if (!s.pos) continue;
          const d = Math.hypot(
            (s.pos.x ?? 0) - (me.pos.x ?? 0),
            (s.pos.y ?? 0) - (me.pos.y ?? 0),
            (s.pos.z ?? 0) - (me.pos.z ?? 0)
          );
          if (d < bestD) { bestD = d; best = s; }
        }
        if (best) return best;
      }
      return pool[0];
    }
    return null;
  }

  /**
   * Checks whether the enemy vessel is currently visible on gunnery sensors for view tracking.
   *
   * @param {object|null} [myShip=this._lastShip]
   * @param {object|null} [enemyShip=null]
   * @returns {boolean}
   */
  isEnemyVisibleForTracking(myShip = this._lastShip, enemyShip = null) {
    const ship = myShip || this._lastShip;
    const enemy = enemyShip || this._resolveEnemyShipForView(ship);
    if (
      !ship ||
      !ship.pos ||
      ship.destroyed === true ||
      (typeof ship.hullHp === 'number' && ship.hullHp <= 0) ||
      ship.sensorsOnline === false ||
      ship.targetAvailable === false ||
      ship.hyperspace?.state === 'jumping' ||
      ship.wormhole?.state === 'transit' ||
      ship.targetHiddenInNebula === true ||
      ship.enemyHidden === true ||
      ship.enemyHiddenInNebula === true
    ) {
      return false;
    }
    if (
      !enemy ||
      !enemy.pos ||
      enemy.destroyed === true ||
      (typeof enemy.hullHp === 'number' && enemy.hullHp <= 0) ||
      enemy.hyperspace?.state === 'jumping' ||
      enemy.wormhole?.state === 'transit' ||
      enemy.enemyHiddenInNebula === true
    ) {
      return false;
    }
    if (ship.inNebula === true || enemy.inNebula === true) {
      if (!(ship.inNebula === true && enemy.inNebula === true)) {
        return false;
      }
    }
    return true;
  }

  /**
   * Syncs active/disabled DOM classes for FORWARD (F) and FACE ENEMY (E) buttons.
   *
   * @param {object|null} [myShip=this._lastShip]
   * @param {object|null} [enemyShip=null]
   */
  _syncViewModeButtons(myShip = this._lastShip, enemyShip = null) {
    if (typeof document === 'undefined') return;
    const btnForward = document.getElementById('btn-recenter-view');
    if (btnForward?.classList) {
      if (this.viewAutoMode === 'forward') btnForward.classList.add('active');
      else btnForward.classList.remove('active');
    }
    const btnFaceEnemy = document.getElementById('btn-face-enemy');
    if (btnFaceEnemy) {
      if (btnFaceEnemy.classList) {
        if (this.viewAutoMode === 'face_enemy') btnFaceEnemy.classList.add('active');
        else btnFaceEnemy.classList.remove('active');
      }
      const hasVisibleEnemy = this._getVisibleEnemiesForView(myShip, enemyShip).length > 0;
      btnFaceEnemy.disabled = Boolean(this.manualMode) || (myShip ? !hasVisibleEnemy : false);
      const faceLabel = (this.viewAutoMode === 'face_enemy' && this._focusedEnemyId != null)
        ? 'FACE NEXT ENEMY (E)'
        : 'FACE CLOSEST ENEMY (E)';
      if (btnFaceEnemy.textContent !== faceLabel) btnFaceEnemy.textContent = faceLabel;
    }
  }

  /**
   * Advances an angle or pitch scalar toward a target using rate-limited exponential smoothing.
   *
   * @param {number} current
   * @param {number} target
   * @param {number} maxRate
   * @param {number} gain
   * @param {number} dt
   * @param {boolean} [wrap=false]
   * @returns {number}
   */
  _stepAngleToward(current, target, maxRate, gain, dt, wrap = false) {
    const err = wrap ? this.normalizeAngle(target - current) : (target - current);
    const maxStep = maxRate * dt;
    const expStep = err * (1 - Math.exp(-gain * dt));
    const step = Math.abs(expStep) > maxStep ? Math.sign(err) * maxStep : expStep;
    const next = current + step;
    return wrap ? this.normalizeAngle(next) : next;
  }

  /**
   * Smoothly turns the gunner camera back toward the ship's forward bow heading.
   */
  recenterView() {
    if (
      Math.abs(this.normalizeAngle(this.desiredLookOffset)) < GUNNER_FORWARD_SLEW.snapEps &&
      Math.abs(this.gunnerPitchOffset) < GUNNER_FORWARD_SLEW.snapEps
    ) {
      this.desiredLookOffset = 0;
      this.gunnerPitchOffset = 0;
      this.aimPitch = this.getGunnerAimPitch();
      this.viewAutoMode = null;
    } else {
      this.viewAutoMode = 'forward';
    }
    this._clearFaceEnemyFocus();
    this._syncViewModeButtons();
  }

  /**
   * Focuses or cycles continuous fast camera tracking onto visible enemy ships.
   *
   * @param {object|null} [myShip=this._lastShip]
   * @param {object|null} [enemyShip=null]
   * @returns {boolean} true if tracking became or stayed active
   */
  toggleFaceEnemy(myShip = this._lastShip, enemyShip = null) {
    if (this.manualMode) {
      if (this.viewAutoMode === 'face_enemy') {
        this.viewAutoMode = null;
      }
      this._clearFaceEnemyFocus();
      this._syncViewModeButtons(myShip, enemyShip);
      return false;
    }
    const visible = this._getVisibleEnemiesForView(myShip, enemyShip);
    if (!visible.length) {
      this.viewAutoMode = null;
      this._clearFaceEnemyFocus();
      this._syncViewModeButtons(myShip, enemyShip);
      return false;
    }
    const me = myShip || this._lastShip || null;
    const unlocked = visible.filter((e) => !this._isEnemyLockLost(me, e));
    const pool = unlocked.length > 0 ? unlocked : visible;
    if (!this._facedEnemyIds) this._facedEnemyIds = new Set();
    let nextEnemy;
    if (this.viewAutoMode !== 'face_enemy' || !this._focusedEnemyId) {
      this._facedEnemyIds.clear();
      nextEnemy = pool[0];
    } else {
      nextEnemy = pool.find((e) => !this._facedEnemyIds.has(e.id ?? '__enemy_0'));
      if (!nextEnemy) {
        this._facedEnemyIds.clear();
        nextEnemy = pool[0];
      }
    }
    const nextId = nextEnemy.id ?? '__enemy_0';
    this._focusedEnemyId = nextId;
    this._facedEnemyIds.add(nextId);
    this.viewAutoMode = 'face_enemy';
    this._syncViewModeButtons(myShip, nextEnemy);
    return true;
  }

  /**
   * Updates gunner view orientation based on ship motion perturbation,
   * look controller inputs, automated view slews, and stabilizer decay.
   *
   * @param {number} dt - Frame delta in seconds (typically ~0.016s)
   * @param {object} [myShip] - Player ship state
   * @param {object} [enemyShip] - Enemy ship state
   */
  updateGunnerView(dt = 0.016, myShip = null, enemyShip = null) {
    if (myShip && !this._lastShip) this._lastShip = myShip;
    const ship = myShip || this._lastShip;
    const resolvedEnemy = enemyShip || this._resolveEnemyShipForView(ship);
    let activeEnemy = resolvedEnemy;

    const stabHealth = myShip?.weapons?.stabilizerHealth ?? 100;
    const stabPowered = myShip?.weapons?.stabilizerPowered ?? true;
    const stabPower = myShip?.weapons?.stabilizerPower ?? (stabPowered ? 1.0 : 0);
    const stabEff = Math.max(0.1, (stabHealth / 100) * (stabPower > 0 ? stabPower : 0.35));

    // 1. Ship Motion Perturbation (omega, roll, and linear acceleration disturbances)
    const omega = myShip?.omega || 0;
    const rollOmega = myShip?.rollOmega || 0;
    const joltGain = 1.0 - 0.72 * stabEff;
    this.viewPerturbation -= omega * joltGain * dt;
    this.viewPerturbation += (rollOmega * 0.35) * (1.0 - 0.75 * stabEff) * dt;

    const safeDt = Math.max(0.001, Math.min(0.1, dt));
    const curVx = myShip?.vel?.x || 0;
    const curVy = myShip?.vel?.y || 0;
    if (this._prevVel) {
      const ax = (curVx - this._prevVel.x) / safeDt;
      const ay = (curVy - this._prevVel.y) / safeDt;
      const clampedAx = Math.max(-500, Math.min(500, ax));
      const clampedAy = Math.max(-500, Math.min(500, ay));
      const gunnerWorldAngle = this.getGunnerWorldAngle(myShip);
      const sinG = Math.sin(gunnerWorldAngle);
      const cosG = Math.cos(gunnerWorldAngle);
      const accelGain = 0.015;
      const linearJolt = (-sinG * clampedAx + cosG * clampedAy) * accelGain * joltGain * safeDt;
      this.viewPerturbation += linearJolt;
    }
    this._prevVel = { x: curVx, y: curVy };

    // 2. Look Controller Input (Thumbstick or Keyboard A/D / W/S / Arrows) or Auto View Slew
    let lookDir = this.lookStickVec.x;
    if (this.lookKeys.KeyA || this.lookKeys.ArrowLeft) lookDir -= 1;
    if (this.lookKeys.KeyD || this.lookKeys.ArrowRight) lookDir += 1;
    lookDir = Math.max(-1, Math.min(1, lookDir));

    const lookZoomScale = 1 / Math.max(0.75, this.weaponsZoom || 1);

    if (Math.abs(lookDir) > 0.05) {
      this.desiredLookOffset += lookDir * 2.4 * lookZoomScale * dt;
      this.desiredLookOffset = this.normalizeAngle(this.desiredLookOffset);
    }

    let pitchDir = 0;
    if (this.lookKeys.KeyW || this.lookKeys.ArrowUp) pitchDir += 1;
    if (this.lookKeys.KeyS || this.lookKeys.ArrowDown) pitchDir -= 1;
    if (Math.abs(this.lookStickVec.y) > 0.05) {
      pitchDir -= this.lookStickVec.y;
    }
    if (Math.abs(pitchDir) > 0.05) {
      this.gunnerPitchOffset = Math.max(-1.35, Math.min(1.35, this.gunnerPitchOffset + pitchDir * 1.5 * lookZoomScale * dt));
      this.aimPitch = this.getGunnerAimPitch();
    }

    const slewDt = Math.max(0, Math.min(0.1, Number.isFinite(dt) ? dt : 0.016));
    if (Math.abs(lookDir) > 0.05 || Math.abs(pitchDir) > 0.05) {
      this.viewAutoMode = null;
      this._clearFaceEnemyFocus();
    } else if (this.viewAutoMode === 'forward') {
      this.desiredLookOffset = this._stepAngleToward(
        this.desiredLookOffset,
        0,
        GUNNER_FORWARD_SLEW.maxYawRate,
        GUNNER_FORWARD_SLEW.gain,
        slewDt,
        true
      );
      this.gunnerPitchOffset = Math.max(
        -1.35,
        Math.min(
          1.35,
          this._stepAngleToward(
            this.gunnerPitchOffset,
            0,
            GUNNER_FORWARD_SLEW.maxPitchRate,
            GUNNER_FORWARD_SLEW.gain,
            slewDt,
            false
          )
        )
      );
      this.aimPitch = this.getGunnerAimPitch();
      if (
        Math.abs(this.normalizeAngle(this.desiredLookOffset)) < GUNNER_FORWARD_SLEW.snapEps &&
        Math.abs(this.gunnerPitchOffset) < GUNNER_FORWARD_SLEW.snapEps
      ) {
        this.desiredLookOffset = 0;
        this.gunnerPitchOffset = 0;
        this.aimPitch = this.getGunnerAimPitch();
        this.viewAutoMode = null;
      }
    } else if (this.viewAutoMode === 'face_enemy') {
      let targetEnemy = this._focusedEnemyId != null
        ? this._getFocusedEnemyForView(ship, enemyShip)
        : resolvedEnemy;
      if (!targetEnemy || this._isEnemyLockLost(ship, targetEnemy)) {
        targetEnemy = this._advanceFaceEnemyOnLockLost(ship, enemyShip);
      }
      if (!targetEnemy) {
        activeEnemy = null;
      } else {
        activeEnemy = targetEnemy;
        const dx = targetEnemy.pos.x - ship.pos.x;
        const dy = targetEnemy.pos.y - ship.pos.y;
        const dz = (targetEnemy.pos.z || 0) - (ship.pos.z || 0);
        const distHoriz = Math.hypot(dx, dy);
        const targetYaw = this.normalizeAngle(Math.atan2(dy, dx) - (ship.angle || 0));
        const targetWorldPitch = Math.atan2(dz, Math.max(1e-3, distHoriz));
        const targetPitch = Math.max(-1.35, Math.min(1.35, targetWorldPitch + 0.03));

        this.desiredLookOffset = this._stepAngleToward(
          this.desiredLookOffset,
          targetYaw,
          GUNNER_TRACK_SLEW.maxYawRate,
          GUNNER_TRACK_SLEW.gain,
          slewDt,
          true
        );
        this.gunnerPitchOffset = Math.max(
          -1.35,
          Math.min(
            1.35,
            this._stepAngleToward(
              this.gunnerPitchOffset,
              targetPitch,
              GUNNER_TRACK_SLEW.maxPitchRate,
              GUNNER_TRACK_SLEW.gain,
              slewDt,
              false
            )
          )
        );
        this.aimPitch = this.getGunnerAimPitch();
      }
    }

    // 3. Damageable Recentering of Perturbation
    const recenterRate = 2.8 * stabEff;
    if (Math.abs(this.viewPerturbation) > 1e-4) {
      this.viewPerturbation *= Math.exp(-recenterRate * dt);
      if (Math.abs(this.viewPerturbation) < 1e-4) {
        this.viewPerturbation = 0;
      }
    } else {
      this.viewPerturbation = 0;
    }

    // Combined look offset
    this.gunnerLookOffset = this.normalizeAngle(this.desiredLookOffset + this.viewPerturbation);

    // Update readout in DOM if present
    if (typeof document !== 'undefined') {
      const angleEl = document.getElementById('weapons-look-angle');
      if (angleEl) {
        const yawDeg = Math.round((this.gunnerLookOffset * 180) / Math.PI);
        const pitchDeg = Math.round((this.gunnerPitchOffset * 180) / Math.PI);
        const yawSign = yawDeg >= 0 ? '+' : '';
        const pitchSign = pitchDeg >= 0 ? '+' : '';
        angleEl.textContent = `LOOK ${yawSign}${yawDeg}° / ${pitchSign}${pitchDeg}°`;
      }

      if (ship && activeEnemy) {
        this.updateEnemyVector(ship, activeEnemy);
      }
      this._syncViewModeButtons(ship, activeEnemy);
    }

    this.stepManual(dt);
  }

  /**
   * Computes aim angle in world space from viewport client coordinates.
   *
   * @param {number} clientX
   * @param {number} clientY
   * @param {HTMLElement} [canvas=null]
   */
  computeAimAngleFromScreen(clientX, clientY, canvas = null) {
    const spaceCanvas = canvas || (typeof document !== 'undefined' ? document.getElementById('space-canvas') : null);
    const myShip = this.latestSnapshot?.ships?.[this.myTeam];

    if (this.renderer && typeof this.renderer.screenToAim3D === 'function') {
      const aim3D = this.renderer.screenToAim3D(clientX, clientY, this.latestSnapshot, this.myTeam);
      if (aim3D && typeof aim3D.aimAngle === 'number') {
        this.aimAngle = aim3D.aimAngle;
        this.aimPitch = aim3D.aimPitch ?? this.getGunnerAimPitch();
        return;
      }
    }

    if (this.renderer && typeof this.renderer.screenToWorldOnPlane === 'function') {
      const worldPt = this.renderer.screenToWorldOnPlane(clientX, clientY, this.latestSnapshot, this.myTeam);
      if (worldPt && myShip?.pos) {
        this.aimAngle = Math.atan2(worldPt.y - myShip.pos.y, worldPt.x - myShip.pos.x);
        this.aimPitch = this.getGunnerAimPitch();
        return;
      }
    }

    if (spaceCanvas) {
      const rect = spaceCanvas.getBoundingClientRect ? spaceCanvas.getBoundingClientRect() : { left: 0, top: 0, width: 1280, height: 720 };
      const screenX = clientX - rect.left;
      const screenY = clientY - rect.top;
      const cx = rect.width / 2;
      const cy = rect.height / 2;
      const camera = this.getCamera() || { x: 0, y: 0, zoom: 1 };
      const zoom = camera.zoom || 1;
      const relX = (screenX - cx) / zoom;
      const relY = (screenY - cy) / zoom;
      this.aimAngle = Math.atan2(relY, relX);
      this.aimPitch = this.getGunnerAimPitch();
      return;
    }

    this.aimAngle = this.getGunnerWorldAngle(myShip);
    this.aimPitch = this.getGunnerAimPitch();
  }

  /**
   * Evaluates if ship weapons are currently permitted to fire or charge.
   * Returns false if battle outcome overlay is visible, snapshot indicates game over/replay,
   * ship is destroyed, weapons are offline, ship is in warp, or in reboot < 7.0s.
   *
   * @param {object} [ship=this._lastShip]
   * @returns {boolean}
   */
  areWeaponsPermitted(ship = this._lastShip) {
    if (this._isOutcomeOverlayVisible()) {
      return false;
    }
    if (this.latestSnapshot && (
      this.latestSnapshot.replayActive ||
      ['gameover', 'game_over', 'restarting', 'lobby'].includes(this.latestSnapshot.state)
    )) {
      return false;
    }
    if (!ship) return true;
    if (ship.destroyed === true || (typeof ship.hullHp === 'number' && ship.hullHp <= 0)) {
      return false;
    }
    if (ship.weaponsOnline === false) return false;
    if (ship.wormhole?.state === 'transit') return false;
    const hs = ship.hyperspace;
    if (hs) {
      if (hs.state === 'jumping') return false;
      const rebootScale = (ship.hullClass && hs.rebootCause !== 'ion_surge')
        ? getHullDescriptor(ship.hullClass).ftl.rebootScale
        : 1.0;
      const totalSec = hs.rebootDuration ?? (7.0 * rebootScale);
      if (hs.state === 'rebooting' && (hs.rebootTimer ?? 0) < totalSec) return false;
    }
    return true;
  }

  /**
   * Returns true if twin pulse laser is capable of firing.
   * Requires weapons permitted, laser powered (> 0), and laser hardware intact (> 0).
   * Note: Overheated lasers remain capable of firing at reduced rate (0.65s / 0.5x damage).
   *
   * @param {object} [ship=this._lastShip]
   * @returns {boolean}
   */
  canFireLaser(ship = this._lastShip) {
    if (!hasShipLasers(ship)) return false;
    if (!this.areWeaponsPermitted(ship)) return false;
    const turrets = Array.isArray(ship?.weapons?.turrets) ? ship.weapons.turrets : null;
    if (turrets && turrets.length > 0) {
      const pm = ship.powerMap;
      return turrets.some((t) => {
        if (!t || t.disabled || t.failed) return false;
        if ((t.health ?? 100) <= 0) return false;
        if (t.powered === false) return false;
        if (pm) {
          const hasPerTurret = PER_TURRET_LASER_SYSTEM_KEYS.some(k => k in pm);
          const pwr = t.systemKey && (t.systemKey in pm)
            ? (pm[t.systemKey] ?? 0)
            : (hasPerTurret ? 0 : (pm.weapons_laser ?? 0));
          if (pwr <= 0) return false;
        }
        return true;
      });
    }
    if (ship?.thermal?.laser?.failed) return false;
    if (ship?.powerMap && (ship.powerMap.weapons_laser ?? 0) <= 0) return false;
    if (ship?.weapons?.laserHardware && (ship.weapons.laserHardware.health ?? 100) <= 0) return false;
    if (typeof ship?.weapons?.laserHealth === 'number' && ship.weapons.laserHealth <= 0) return false;
    return true;
  }

  /**
   * Returns true if heavy railgun can initiate charging.
   * Requires weapons permitted, railgun equipped, railgun powered (> 0), hardware intact (> 0), not thermally failed, and charge progress < 1.0.
   *
   * @param {object} [ship=this._lastShip]
   * @returns {boolean}
   */
  canChargeRailgun(ship = this._lastShip) {
    if (!hasShipRailgun(ship)) return false;
    if (!this.areWeaponsPermitted(ship)) return false;
    if (ship?.thermal?.railgun?.failed) return false;
    if (ship?.powerMap && (ship.powerMap.weapons_railgun ?? 0) <= 0) return false;
    if (ship?.weapons?.railgunHardware && (ship.weapons.railgunHardware.health ?? 100) <= 0) return false;
    if (typeof ship?.weapons?.railgunHealth === 'number' && ship.weapons.railgunHealth <= 0) return false;
    if ((ship?.weapons?.chargeProgress ?? 0) >= 1.0) return false;
    return true;
  }

  /**
   * Returns true if heavy railgun slug can be released.
   * Requires weapons permitted, railgun equipped, chargeProgress >= 1.0, not thermally failed, and railgunCooldown <= 0.
   * Note: Does NOT block release on weapons_railgun === 0 or railgunJammed (Capacitor Charged Bypass).
   *
   * @param {object} [ship=this._lastShip]
   * @returns {boolean}
   */
  canReleaseRailgun(ship = this._lastShip) {
    if (!hasShipRailgun(ship)) return false;
    if (!this.areWeaponsPermitted(ship)) return false;
    if (ship?.thermal?.railgun?.failed) return false;
    if (ship?.weapons) {
      if ((ship.weapons.chargeProgress ?? 0) < 1.0) return false;
      if ((ship.weapons.railgunCooldown ?? 0) > 0) return false;
      if (ship.weapons.railgunHardware && (ship.weapons.railgunHardware.health ?? 100) <= 0) return false;
      if (typeof ship.weapons.railgunHealth === 'number' && ship.weapons.railgunHealth <= 0) return false;
    }
    return true;
  }

  /**
   * Returns true if homing torpedo can be launched.
   * Requires weapons permitted, torpedo rack powered (> 0), hardware intact (> 0), not thermally failed, magazine > 0, cooldown <= 0,
   * and (on hulls with a forward torpedo launch cone such as the Nebulon-B Frigate) target/aim inside the ±45° bow cone.
   *
   * @param {object} [ship=this._lastShip]
   * @param {object|number|null} [targetPosOrAim=null]
   * @returns {boolean}
   */
  canLaunchTorpedo(ship = this._lastShip, targetPosOrAim = null, opts = {}) {
    if (!this.areWeaponsPermitted(ship)) return false;
    if (ship?.thermal?.torpedo?.failed) return false;
    if (ship?.powerMap && (ship.powerMap.weapons_torpedo ?? 0) <= 0) return false;
    if (ship?.weapons?.torpedoHardware && (ship.weapons.torpedoHardware.health ?? 100) <= 0) return false;
    if (typeof ship?.weapons?.torpedoHealth === 'number' && ship.weapons.torpedoHealth <= 0) return false;
    if (ship?.weapons && (ship.weapons.magazine ?? 1) <= 0) return false;
    if (ship?.weapons && (ship.weapons.torpedoCooldown ?? 0) > 0) return false;

    const coneRad = opts?.skipCone ? 0 : getShipTorpedoConeHalfAngle(ship);
    if (coneRad > 0) {
      if (targetPosOrAim && typeof targetPosOrAim === 'object' && targetPosOrAim.x !== undefined && targetPosOrAim.y !== undefined) {
        if (!isTargetInForwardTorpedoArc(ship, targetPosOrAim, coneRad).inArc) return false;
      } else if (Number.isFinite(ship?.angle)) {
        const aimYaw = Number.isFinite(targetPosOrAim)
          ? targetPosOrAim
          : (Number.isFinite(this.aimAngle) ? this.aimAngle : null);
        if (aimYaw !== null) {
          const aimPitch = this.aimPitch !== undefined ? this.aimPitch : this.getGunnerAimPitch();
          const align = getTorpedoConeAlignment(ship, aimYaw, aimPitch);
          if (align.angle > coneRad) return false;
        }
      }
    }
    return true;
  }

  /**
   * Returns true if point-defense flak can be detonated.
   * Requires weapons permitted, flak online/powered (> 0), hardware intact (> 0), not thermally failed, and flakCooldown <= 0.
   * Note: 0 coolant does NOT lock out flak (remains fireable while overheating toward thermal failure).
   *
   * @param {object} [ship=this._lastShip]
   * @returns {boolean}
   */
  canFireFlak(ship = this._lastShip) {
    if (!hasShipFlak(ship)) return false;
    if (!this.areWeaponsPermitted(ship)) return false;
    const flakSides = ship?.weapons?.flakSides;
    if (flakSides && (flakSides.port || flakSides.starboard)) {
      const pm = ship.powerMap;
      return ['port', 'starboard'].some((sideName) => {
        const s = flakSides[sideName];
        if (!s || s.failed || s.online === false) return false;
        if ((s.health ?? 100) <= 0 || (s.cooldown ?? 0) > 0) return false;
        if (pm) {
          const sysKey = `weapons_flak_${sideName}`;
          const hasSideKeys = 'weapons_flak_port' in pm || 'weapons_flak_starboard' in pm;
          const pwr = sysKey in pm ? (pm[sysKey] ?? 0) : (hasSideKeys ? 0 : (pm.weapons_flak ?? 0));
          if (pwr <= 0) return false;
        }
        return true;
      });
    }
    if (ship?.thermal?.flak?.failed) return false;
    if (ship?.weapons?.flakOnline === false) return false;
    if (ship?.powerMap && (ship.powerMap.weapons_flak ?? 0) <= 0) return false;
    if (ship?.weapons?.flakHardware && (ship.weapons.flakHardware.health ?? 100) <= 0) return false;
    if (typeof ship?.weapons?.flakHealth === 'number' && ship.weapons.flakHealth <= 0) return false;
    if (ship?.weapons && (ship.weapons.flakCooldown ?? 0) > 0) return false;
    return true;
  }

  _getNow() {
    if (typeof this._now === 'function') return this._now();
    return (typeof performance !== 'undefined' && typeof performance.now === 'function')
      ? performance.now()
      : Date.now();
  }

  _clearPointerFireCoalesce() {
    if (this._pointerFireCoalesceTimer) {
      clearTimeout(this._pointerFireCoalesceTimer);
      this._pointerFireCoalesceTimer = null;
    }
    this._pendingPointerFirePayload = null;
  }

  _emitPointerFireCoalesced(payload, now = this._getNow()) {
    if (this._lastPointerFireEmitAt == null || (now - this._lastPointerFireEmitAt) >= INPUT_COALESCE_MS) {
      this._clearPointerFireCoalesce();
      this._lastPointerFireEmitAt = now;
      this.send(payload);
      return;
    }
    this._pendingPointerFirePayload = payload;
    if (!this._pointerFireCoalesceTimer) {
      const remaining = Math.max(0, INPUT_COALESCE_MS - (now - this._lastPointerFireEmitAt));
      this._pointerFireCoalesceTimer = setTimeout(() => {
        this._pointerFireCoalesceTimer = null;
        const pending = this._pendingPointerFirePayload;
        this._pendingPointerFirePayload = null;
        if (!pending) return;
        if (!this.isPointerFiring && !this.railgunPointerCharging) return;
        if (!this.canHandleInput() || !this.areWeaponsPermitted()) return;
        this._lastPointerFireEmitAt = this._getNow();
        this.send(pending);
      }, remaining);
    }
  }

  /**
   * Initiates firing for the selected weapon on click/tap down.
   *
   * @param {number} clientX
   * @param {number} clientY
   */
  handlePointerFireStart(clientX, clientY) {
    this._clearPointerFireCoalesce();
    if (!this.canHandleInput() || !this.areWeaponsPermitted()) return;
    this.computeAimAngleFromScreen(clientX, clientY);
    this.pointerDownTime = performance.now();

    switch (this.selectedWeapon) {
      case 'laser':
        if (!this.canFireLaser()) return;
        this.isPointerFiring = true;
        this.setLaserFiring(true);
        break;

      case 'railgun':
        if (!this.canChargeRailgun() && !this.canReleaseRailgun()) return;
        this.railgunPointerCharging = true;
        this.startRailgunCharge();
        break;

      case 'torpedo':
        if (!this.canLaunchTorpedo()) return;
        this.launchTorpedo();
        break;

      case 'flak':
        if (!this.canFireFlak()) return;
        this.fireFlak();
        break;
    }
  }

  /**
   * Tracks pointer drag during active laser firing or railgun charging.
   *
   * @param {number} clientX
   * @param {number} clientY
   */
  handlePointerFireMove(clientX, clientY) {
    if (this.isPointerFiring || this.railgunPointerCharging) {
      if (!this.canHandleInput() || !this.areWeaponsPermitted()) {
        this.handlePointerFireEnd();
        return;
      }
      this.computeAimAngleFromScreen(clientX, clientY);
      this._emitPointerFireCoalesced({
        type: 'weapons_input',
        aimAngle: this.aimAngle,
        aimPitch: this.aimPitch !== undefined ? this.aimPitch : this.getGunnerAimPitch(),
        ...(this.isPointerFiring ? { fireLaser: true } : {}),
        ...(this.railgunPointerCharging ? { startRailgunCharge: true } : {}),
      });
    }
  }

  /**
   * Releases pointer firing trigger.
   */
  handlePointerFireEnd() {
    this._clearPointerFireCoalesce();
    // A mouseup anywhere on the page lands here (window listener), e.g. after clicking a target
    // box's TORPEDO button. isFiringLaser / isChargingRailgun are also true while a tracked fire
    // order runs, so only treat them as a held trigger when no order is active; otherwise this
    // sent fireLaser: false and the server cancelled the laser order.
    const wasFiring = this.isPointerFiring || (this.isFiringLaser && !this._hasActiveOrder('laser'));
    const wasCharging = this.railgunPointerCharging || (this.isChargingRailgun && !this._hasActiveOrder('railgun'));
    this.isPointerFiring = false;
    this.railgunPointerCharging = false;
    this.pendingRailgunAutoFire = false;
    this.isLookingDrag = false;

    if (!this.canHandleInput() || !this.areWeaponsPermitted()) {
      this.isFiringLaser = false;
      this.isChargingRailgun = false;
      this.sound?.stopRailgunCharge?.(true);
      return;
    }

    if (wasFiring) {
      this.setLaserFiring(false);
    }
    if (wasCharging) {
      this.releaseRailgun();
    } else {
      this.sound?.stopRailgunCharge?.(true);
    }
  }

  /**
   * Binds mouse, touch, keyboard, and HUD button listeners.
   */
  bind() {
    if (this.bound || typeof window === 'undefined') return;
    this.bound = true;

    const canvas = document.getElementById('space-canvas');
    const DRAG_THRESHOLD_PX = 10;

    // Pointer down/up/move panning & target pentagon tapping on space canvas
    if (canvas) {
      const onMouseDown = (e) => {
        if (!this.canHandleInput()) return;
        if (e.target && e.target.id !== 'space-canvas') return;

        if (e.button === 2) {
          // Right click: Free-look rotation
          e.preventDefault();
          this.isLookingDrag = true;
          this.lookDragStart = { x: e.clientX, y: e.clientY };
          return;
        }

        if (e.button === 0) {
          this._pointerState = {
            startX: e.clientX,
            startY: e.clientY,
            lastX: e.clientX,
            lastY: e.clientY,
            dragged: false,
          };
        }
      };

      const onMouseMove = (e) => {
        if (this.isLookingDrag) {
          const dx = e.clientX - this.lookDragStart.x;
          const dy = e.clientY - this.lookDragStart.y;
          this.lookDragStart = { x: e.clientX, y: e.clientY };
          this._panLookByPixels(dx, dy);
          return;
        }

        if (this._pointerState) {
          const totalDist = Math.hypot(e.clientX - this._pointerState.startX, e.clientY - this._pointerState.startY);
          if (!this._pointerState.dragged && totalDist >= DRAG_THRESHOLD_PX) {
            this._pointerState.dragged = true;
          }
          if (this._pointerState.dragged) {
            const dx = e.clientX - this._pointerState.lastX;
            const dy = e.clientY - this._pointerState.lastY;
            this._panLookByPixels(dx, dy);
          }
          this._pointerState.lastX = e.clientX;
          this._pointerState.lastY = e.clientY;
          return;
        }

        if (this.isPointerFiring || this.railgunPointerCharging) {
          this.handlePointerFireMove(e.clientX, e.clientY);
        }
      };

      const onMouseUp = (e) => {
        if (e.button === 2) {
          this.isLookingDrag = false;
        } else if (e.button === 0) {
          if (this._pointerState) {
            const wasDragged = this._pointerState.dragged;
            this._pointerState = null;
            if (!wasDragged && this.canHandleInput()) {
              this.handleCanvasTap(e.clientX, e.clientY);
            }
          } else {
            this.handlePointerFireEnd();
          }
        }
      };

      const onContextMenu = (e) => e.preventDefault();

      const onWheel = (e) => {
        if (!this.canHandleInput()) return;
        if (e.target && canvas && e.target !== canvas && e.target.id !== 'space-canvas') return;
        if (e && typeof e.preventDefault === 'function') {
          e.preventDefault();
        }
        const scale = e.deltaMode === 1 ? 16 : (e.deltaMode === 2 ? 400 : 1);
        const rawY = (e.deltaY || 0) * scale;
        const clampedY = Math.max(-180, Math.min(180, rawY));
        this.adjustZoom(Math.exp(-clampedY * 0.0025));
      };

      // Touch events on canvas for tablets (1-finger tap pentagon / drag pan, 2-finger pinch zoom)
      const onTouchStart = (e) => {
        if (!this.canHandleInput()) return;
        if (e && typeof e.preventDefault === 'function') {
          e.preventDefault();
        }
        const touches = e.touches;
        if (touches && touches.length >= 2) {
          this._touchState = null;
          this._cancelPointerFireWithoutFiring();
          this.isPinchZooming = true;
          this._pinchStartDist = Math.hypot(
            touches[1].clientX - touches[0].clientX,
            touches[1].clientY - touches[0].clientY
          );
          this._pinchStartZoom = this.weaponsZoom;
          return;
        }
        if (!this.isPinchZooming && touches && touches.length === 1) {
          const touch = touches[0];
          this._touchState = {
            startX: touch.clientX,
            startY: touch.clientY,
            lastX: touch.clientX,
            lastY: touch.clientY,
            dragged: false,
            identifier: touch.identifier,
          };
        }
      };

      const onTouchMove = (e) => {
        const touches = e.touches;
        if (this.isPinchZooming || (touches && touches.length >= 2)) {
          if (!this.canHandleInput()) return;
          if (e && typeof e.preventDefault === 'function') {
            e.preventDefault();
          }
          if (touches && touches.length >= 2) {
            if (!this.isPinchZooming) {
              this._touchState = null;
              this._cancelPointerFireWithoutFiring();
              this.isPinchZooming = true;
              this._pinchStartZoom = this.weaponsZoom;
            }
            const dist = Math.hypot(
              touches[1].clientX - touches[0].clientX,
              touches[1].clientY - touches[0].clientY
            );
            if (this._pinchStartDist <= 1) {
              this._pinchStartDist = dist;
              this._pinchStartZoom = this.weaponsZoom;
            } else if (dist > 1) {
              this.setZoom(this._pinchStartZoom * (dist / this._pinchStartDist));
            }
          }
          return;
        }
        if (touches && touches.length > 0 && this._touchState) {
          const touch = touches[0];
          const totalDist = Math.hypot(touch.clientX - this._touchState.startX, touch.clientY - this._touchState.startY);
          if (!this._touchState.dragged && totalDist >= DRAG_THRESHOLD_PX) {
            this._touchState.dragged = true;
          }
          if (this._touchState.dragged) {
            const dx = touch.clientX - this._touchState.lastX;
            const dy = touch.clientY - this._touchState.lastY;
            this._panLookByPixels(dx, dy);
          }
          this._touchState.lastX = touch.clientX;
          this._touchState.lastY = touch.clientY;
        }
      };

      const onTouchEnd = (e) => {
        const remaining = e.touches ? e.touches.length : 0;
        if (this.isPinchZooming) {
          if (e && typeof e.preventDefault === 'function') {
            e.preventDefault();
          }
          this._pinchStartDist = 0;
          this._pinchStartZoom = this.weaponsZoom;
          this.isPinchZooming = remaining > 0;
          return;
        }
        if (this._touchState) {
          if (e && typeof e.preventDefault === 'function') {
            e.preventDefault();
          }
          const ts = this._touchState;
          this._touchState = null;
          if (!ts.dragged && e?.type !== 'touchcancel' && this.canHandleInput()) {
            const changed = e.changedTouches;
            let tapTouch = null;
            if (changed) {
              for (let i = 0; i < changed.length; i++) {
                if (changed[i].identifier === ts.identifier) {
                  tapTouch = changed[i];
                  break;
                }
              }
              if (!tapTouch && changed.length > 0) tapTouch = changed[0];
            }
            const tapX = tapTouch ? tapTouch.clientX : ts.lastX;
            const tapY = tapTouch ? tapTouch.clientY : ts.lastY;
            this.handleCanvasTap(tapX, tapY);
          }
          return;
        }
        if (!this.isPointerFiring && !this.railgunPointerCharging) return;
        if (e && typeof e.preventDefault === 'function') {
          e.preventDefault();
        }
        this.handlePointerFireEnd();
      };

      canvas.addEventListener('mousedown', onMouseDown);
      window.addEventListener('mousemove', onMouseMove);
      window.addEventListener('mouseup', onMouseUp);
      canvas.addEventListener('contextmenu', onContextMenu);
      canvas.addEventListener('wheel', onWheel, { passive: false });
      canvas.addEventListener('touchstart', onTouchStart, { passive: false });
      canvas.addEventListener('touchmove', onTouchMove, { passive: false });
      window.addEventListener('touchend', onTouchEnd, { passive: false });
      window.addEventListener('touchcancel', onTouchEnd, { passive: false });

      this._listeners.push(() => {
        canvas.removeEventListener('mousedown', onMouseDown);
        window.removeEventListener('mousemove', onMouseMove);
        window.removeEventListener('mouseup', onMouseUp);
        canvas.removeEventListener('contextmenu', onContextMenu);
        canvas.removeEventListener('wheel', onWheel);
        canvas.removeEventListener('touchstart', onTouchStart);
        canvas.removeEventListener('touchmove', onTouchMove);
        window.removeEventListener('touchend', onTouchEnd);
        window.removeEventListener('touchcancel', onTouchEnd);
      });
    }

    // Keyboard weapon controls (Space, Shift, F, E, T, X, 1-4, Escape)
    const onKeyDown = (e) => this.handleKeyDown(e);
    const onKeyUp = (e) => this.handleKeyUp(e);

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    this._listeners.push(() => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    });

    // Pinned target boxes are created dynamically; each box isolates its own pointer events.
    const targetBoxesContainer = document.getElementById('weapons-target-boxes');
    if (targetBoxesContainer && typeof targetBoxesContainer.addEventListener === 'function') {
      const stopContainerProp = (e) => e.stopPropagation?.();
      targetBoxesContainer.addEventListener('mousedown', stopContainerProp);
      targetBoxesContainer.addEventListener('touchstart', stopContainerProp);
      this._listeners.push(() => {
        targetBoxesContainer.removeEventListener('mousedown', stopContainerProp);
        targetBoxesContainer.removeEventListener('touchstart', stopContainerProp);
      });
    }

    const btnCeaseFire = document.getElementById('btn-cease-fire');
    if (btnCeaseFire) {
      const onCeaseFire = (e) => {
        e.preventDefault();
        this.cancelAllOrders();
      };
      btnCeaseFire.addEventListener('click', onCeaseFire);
      this._listeners.push(() => btnCeaseFire.removeEventListener('click', onCeaseFire));
    }

    // Weapon Selection Tabs [data-weapon-mode="laser"|"railgun"|"torpedo"|"flak"] (legacy/optional)
    const modeButtons = typeof document.querySelectorAll === 'function' ? document.querySelectorAll('[data-weapon-mode]') : [];
    modeButtons.forEach((btn) => {
      const onModeClick = (e) => {
        e.preventDefault();
        if (!this.canHandleInput()) return;
        this.selectWeapon(btn.dataset.weaponMode);
      };
      btn.addEventListener('click', onModeClick);
      this._listeners.push(() => btn.removeEventListener('click', onModeClick));
    });

    // Forward / Recenter View Button & Face Enemy Toggle Button
    const btnRecenter = document.getElementById('btn-recenter-view');
    if (btnRecenter) {
      const onRecenterClick = (e) => {
        e.preventDefault();
        e.stopPropagation?.();
        if (!this.canHandleInput()) return;
        this.recenterView();
      };
      btnRecenter.addEventListener('click', onRecenterClick);
      this._listeners.push(() => btnRecenter.removeEventListener('click', onRecenterClick));
    }

    const btnFaceEnemy = document.getElementById('btn-face-enemy');
    if (btnFaceEnemy) {
      const onFaceEnemyClick = (e) => {
        e.preventDefault();
        e.stopPropagation?.();
        if (!this.canHandleInput()) return;
        this.toggleFaceEnemy();
      };
      btnFaceEnemy.addEventListener('click', onFaceEnemyClick);
      this._listeners.push(() => btnFaceEnemy.removeEventListener('click', onFaceEnemyClick));
    }

    // Weapons Look Thumbstick
    const lookStickZone = document.getElementById('weapons-look-stick-zone');
    if (lookStickZone) {
      this.bindLookThumbstick(lookStickZone);
    }

    // Legacy HUD buttons (if present in mock test DOMs)
    const btnLaser = document.getElementById('btn-fire-laser');
    if (btnLaser) {
      const onLaserDown = (e) => {
        e.preventDefault();
        if (!this.canHandleInput()) return;
        this.setLaserFiring(true);
      };
      const onLaserUp = (e) => {
        e.preventDefault();
        this.setLaserFiring(false);
      };

      btnLaser.addEventListener('mousedown', onLaserDown);
      btnLaser.addEventListener('mouseup', onLaserUp);
      btnLaser.addEventListener('touchstart', onLaserDown, { passive: false });
      btnLaser.addEventListener('touchend', onLaserUp, { passive: false });

      this._listeners.push(() => {
        btnLaser.removeEventListener('mousedown', onLaserDown);
        btnLaser.removeEventListener('mouseup', onLaserUp);
        btnLaser.removeEventListener('touchstart', onLaserDown);
        btnLaser.removeEventListener('touchend', onLaserUp);
      });
    }

    const btnRailgun = document.getElementById('btn-railgun-charge');
    if (btnRailgun) {
      const onRailDown = (e) => {
        e.preventDefault();
        if (!this.canHandleInput()) return;
        this.startRailgunCharge();
      };
      const onRailUp = (e) => {
        e.preventDefault();
        this.releaseRailgun();
      };

      btnRailgun.addEventListener('mousedown', onRailDown);
      btnRailgun.addEventListener('mouseup', onRailUp);
      btnRailgun.addEventListener('touchstart', onRailDown, { passive: false });
      btnRailgun.addEventListener('touchend', onRailUp, { passive: false });

      this._listeners.push(() => {
        btnRailgun.removeEventListener('mousedown', onRailDown);
        btnRailgun.removeEventListener('mouseup', onRailUp);
        btnRailgun.removeEventListener('touchstart', onRailDown);
        btnRailgun.removeEventListener('touchend', onRailUp);
      });
    }

    const btnTorpedo = document.getElementById('btn-launch-torpedo');
    if (btnTorpedo) {
      const onTorpClick = (e) => {
        e.preventDefault();
        if (!this.canHandleInput()) return;
        this.launchTorpedo();
      };
      btnTorpedo.addEventListener('click', onTorpClick);
      this._listeners.push(() => btnTorpedo.removeEventListener('click', onTorpClick));
    }

    const btnFlak = document.getElementById('btn-fire-flak');
    if (btnFlak) {
      const onFlakClick = (e) => {
        e.preventDefault();
        if (!this.canHandleInput()) return;
        this.fireFlak();
      };
      btnFlak.addEventListener('click', onFlakClick);
      this._listeners.push(() => btnFlak.removeEventListener('click', onFlakClick));
    }

    // Dreadnought bow-align request (button is hidden for other hulls)
    const btnBowAlign = document.getElementById('btn-request-bow-align');
    if (btnBowAlign) {
      const onBowAlignClick = (e) => {
        e.preventDefault();
        this.requestBowAlign();
        btnBowAlign.blur?.();
      };
      btnBowAlign.addEventListener('click', onBowAlignClick);
      this._listeners.push(() => btnBowAlign.removeEventListener('click', onBowAlignClick));
    }

    this._bindManualControls();
  }

  /**
   * True when the bridge combo `comboId` is usable on the given ship (missing data counts as usable).
   */
  _isComboAvailable(comboId, ship = this._lastShip) {
    const avail = ship?.bridgeCombos?.available;
    if (avail && avail[comboId] === false) return false;
    return true;
  }

  /**
   * Arms the Gunnery half of the sensor_ping combo (same message the Engineer buttons send;
   * the server tags it with this seat's role).
   *
   * @returns {boolean} true when the arm message was sent
   */
  armSensorSweep() {
    if (!this.canHandleInput()) return false;
    const ship = this._lastShip;
    if (!ship || ship.destroyed === true || !this._isComboAvailable('sensor_ping', ship)) return false;
    if ((ship.bridgeCombos?.combos?.sensor_ping?.cooldown || 0) > 0) return false;
    this.send?.({ type: 'trigger_bridge_combo', comboId: 'sensor_ping' });
    return true;
  }

  /**
   * True while a railgun release would be the last step of spinal_overcharge
   * (Engineering and Helm halves primed, off cooldown, combo available).
   */
  isSpinalComboPrimed(ship = this._lastShip) {
    const bc = ship?.bridgeCombos;
    if (!bc || !this._isComboAvailable('spinal_overcharge', ship)) return false;
    const slot = bc.combos?.spinal_overcharge;
    if (!slot || (slot.cooldown || 0) > 0) return false;
    const roles = slot.primedRoles || [];
    return roles.includes('engineer') && roles.includes('helm');
  }

  /**
   * Syncs the SENSOR SWEEP button and the spinal_overcharge cue to the snapshot combo state.
   */
  _updateComboControls(ship) {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const btn = document.getElementById('btn-sensor-sweep');
    if (btn) {
      const available = this._isComboAvailable('sensor_ping', ship);
      const cooling = (ship?.bridgeCombos?.combos?.sensor_ping?.cooldown || 0) > 0;
      btn.disabled = !available || cooling;
      btn.classList?.toggle?.('hidden', !available);
      const primed = (ship?.bridgeCombos?.combos?.sensor_ping?.primedRoles || []).includes('weapons');
      btn.classList?.toggle?.('primed', primed);
    }
    const cue = document.getElementById('weapons-spinal-cue');
    if (cue) {
      cue.classList?.toggle?.('hidden', !this.isSpinalComboPrimed(ship));
    }
  }

  /**
   * Binds the MANUAL toggle and the manual deck (laser stick, FIRE LASERS, RAILGUN, TORPEDO, FLAK).
   */
  _bindManualControls() {
    const on = (el, type, fn, opts) => {
      if (!el || typeof el.addEventListener !== 'function') return;
      el.addEventListener(type, fn, opts);
      this._listeners.push(() => el.removeEventListener?.(type, fn, opts));
    };

    const btnSweep = document.getElementById('btn-sensor-sweep');
    on(btnSweep, 'click', (e) => {
      e.preventDefault?.();
      e.stopPropagation?.();
      this.armSensorSweep();
      btnSweep.blur?.();
    });

    const btnManual = document.getElementById('btn-gunnery-manual');
    on(btnManual, 'click', (e) => {
      e.preventDefault?.();
      e.stopPropagation?.();
      if (!this.canHandleInput()) return;
      this.toggleManualMode();
      btnManual.blur?.();
    });

    const btnFire = document.getElementById('btn-manual-fire-lasers');
    const fireDown = (e) => {
      e.preventDefault?.();
      e.stopPropagation?.();
      if (!this.manualMode || !this.canHandleInput()) return;
      this._m().laserHeld = true;
      this.setLaserFiring(true);
    };
    const fireUp = (e) => {
      e?.preventDefault?.();
      const m = this._m();
      if (!m.laserHeld) return;
      m.laserHeld = false;
      this.setLaserFiring(false);
    };
    on(btnFire, 'pointerdown', fireDown);
    on(btnFire, 'pointerup', fireUp);
    on(btnFire, 'pointercancel', fireUp);
    on(btnFire, 'pointerleave', fireUp);

    const btnRail = document.getElementById('btn-manual-railgun');
    on(btnRail, 'pointerdown', (e) => {
      e.preventDefault?.();
      e.stopPropagation?.();
      if (!this.manualMode || !this.canHandleInput()) return;
      this.beginManualRailgunPress();
    });
    const railUp = (e) => {
      e?.preventDefault?.();
      if (!this.manualMode) return;
      this.endManualRailgunPress();
    };
    on(btnRail, 'pointerup', railUp);
    on(btnRail, 'pointercancel', () => { this._m().railPress = null; });
    on(btnRail, 'pointerleave', () => { this._m().railPress = null; });

    on(document.getElementById('btn-manual-torpedo'), 'click', (e) => {
      e.preventDefault?.();
      e.stopPropagation?.();
      this.manualLaunchTorpedo();
    });
    on(document.getElementById('btn-manual-flak'), 'click', (e) => {
      e.preventDefault?.();
      e.stopPropagation?.();
      this.manualFireFlak();
    });

    const stickZone = document.getElementById('weapons-manual-stick-zone');
    if (stickZone) this._bindManualStick(stickZone);

    // Stuck-input guard: blur / tab switch zeroes the stick, keys and held buttons.
    if (typeof window !== 'undefined') {
      const onBlur = () => this._resetManualInputsAndStopFire();
      window.addEventListener('blur', onBlur);
      this._listeners.push(() => window.removeEventListener?.('blur', onBlur));
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      const onVis = () => {
        if (document.hidden) this._resetManualInputsAndStopFire();
      };
      document.addEventListener('visibilitychange', onVis);
      this._listeners.push(() => document.removeEventListener?.('visibilitychange', onVis));
    }
  }

  _resetManualInputsAndStopFire() {
    const wasHeld = Boolean(this._manualState?.laserHeld);
    this._resetManualInputs();
    if (this.manualMode && (wasHeld || this.isFiringLaser)) this.setLaserFiring(false);
  }

  /**
   * Manual laser aim stick (touch + mouse via pointer events): 0.12 radial deadzone and 1.5 power
   * curve are applied per frame in `stepManual` through `applyStickResponse`.
   */
  _bindManualStick(zone) {
    // The measured circle is the stick base, not the whole zone (which also holds the label).
    const knob = document.getElementById('weapons-manual-stick-knob') || zone.querySelector?.('.manual-stick-knob');
    const base = zone.querySelector?.('.manual-stick-base') || zone;
    const st = () => {
      const m = this._m();
      if (!m.stick) m.stick = { pointerId: null, cx: 0, cy: 0, radius: 45, zone: null };
      m.stick.zone = zone;
      return m.stick;
    };
    st();

    const update = (clientX, clientY) => {
      const s2 = st();
      const dx = clientX - s2.cx;
      const dy = clientY - s2.cy;
      const dist = Math.hypot(dx, dy);
      const clamped = Math.min(dist, s2.radius);
      const ang = Math.atan2(dy, dx);
      const kx = Math.cos(ang) * clamped;
      const ky = Math.sin(ang) * clamped;
      if (knob?.style) knob.style.transform = `translate3d(${kx}px, ${ky}px, 0)`;
      this._m().stickRaw = { x: kx / s2.radius, y: ky / s2.radius };
    };

    const onDown = (e) => {
      const s2 = st();
      if (!this.manualMode || !this.canHandleInput()) return;
      if (s2.pointerId !== null) return;
      e.preventDefault?.();
      e.stopPropagation?.();
      s2.pointerId = e.pointerId ?? 0;
      const w = base.offsetWidth || 0;
      s2.radius = w > 0 ? w / 2 : 45;
      const rect = base.getBoundingClientRect ? base.getBoundingClientRect() : { left: 0, top: 0, width: s2.radius * 2, height: s2.radius * 2 };
      s2.cx = rect.left + rect.width / 2;
      s2.cy = rect.top + rect.height / 2;
      zone.setPointerCapture?.(s2.pointerId);
      update(e.clientX, e.clientY);
    };
    const onMove = (e) => {
      const s2 = st();
      if (s2.pointerId === null || (e.pointerId ?? 0) !== s2.pointerId) return;
      e.preventDefault?.();
      update(e.clientX, e.clientY);
    };
    const onUp = (e) => {
      const s2 = st();
      if (s2.pointerId === null || (e.pointerId ?? 0) !== s2.pointerId) return;
      e.preventDefault?.();
      this._releaseManualStick();
    };
    const onLost = () => this._releaseManualStick();
    zone.addEventListener('pointerdown', onDown);
    zone.addEventListener('pointermove', onMove);
    zone.addEventListener('pointerup', onUp);
    zone.addEventListener('pointercancel', onUp);
    zone.addEventListener('lostpointercapture', onLost);
    this._listeners.push(() => {
      zone.removeEventListener('lostpointercapture', onLost);
      zone.removeEventListener('pointerdown', onDown);
      zone.removeEventListener('pointermove', onMove);
      zone.removeEventListener('pointerup', onUp);
      zone.removeEventListener('pointercancel', onUp);
    });
  }

  /**
   * Binds the virtual thumbstick for gunner view panning.
   *
   * @param {HTMLElement} element
   */
  bindLookThumbstick(element) {
    // Knob travel follows the rendered stick base (it grows/shrinks with the
    // responsive CSS), falling back to 45 px when no layout is available.
    let maxRadius = 45;
    const knob = element.querySelector('.stick-knob');
    const stickBase = element.querySelector('.stick-base');
    const measureRadius = () => {
      const w = stickBase?.offsetWidth || 0;
      maxRadius = w > 0 ? w / 2 : 45;
    };
    let touchId = null;

    const resetKnob = () => {
      touchId = null;
      this.lookStickVec = { x: 0, y: 0 };
      if (knob) knob.style.transform = 'translate3d(0px, 0px, 0)';
    };

    const updateStick = (clientX, clientY, startX, startY) => {
      const dx = clientX - startX;
      const dy = clientY - startY;
      const dist = Math.hypot(dx, dy);
      const clampedDist = Math.min(dist, maxRadius);
      const angle = Math.atan2(dy, dx);
      const clampedX = Math.cos(angle) * clampedDist;
      const clampedY = Math.sin(angle) * clampedDist;

      if (knob) {
        knob.style.transform = `translate3d(${clampedX}px, ${clampedY}px, 0)`;
      }

      this.lookStickVec = {
        x: clampedX / maxRadius,
        y: clampedY / maxRadius,
      };
    };

    let startX = 0;
    let startY = 0;

    const onTouchStart = (e) => {
      if (!this.canHandleInput()) return;
      if (touchId !== null) return;
      e.preventDefault();
      const touch = e.changedTouches[0];
      touchId = touch.identifier;

      measureRadius();
      // Centre on the stick base (the zone also holds the label below it).
      const rect = (stickBase || element).getBoundingClientRect();
      startX = rect.left + rect.width / 2;
      startY = rect.top + rect.height / 2;
      updateStick(touch.clientX, touch.clientY, startX, startY);
    };

    const onTouchMove = (e) => {
      if (touchId === null) return;
      for (let i = 0; i < e.changedTouches.length; i++) {
        const touch = e.changedTouches[i];
        if (touch.identifier === touchId) {
          e.preventDefault();
          updateStick(touch.clientX, touch.clientY, startX, startY);
          break;
        }
      }
    };

    const onTouchEnd = (e) => {
      for (let i = 0; i < e.changedTouches.length; i++) {
        const touch = e.changedTouches[i];
        if (touch.identifier === touchId) {
          e.preventDefault();
          resetKnob();
          break;
        }
      }
    };

    element.addEventListener('touchstart', onTouchStart, { passive: false });
    window.addEventListener('touchmove', onTouchMove, { passive: false });
    window.addEventListener('touchend', onTouchEnd, { passive: false });
    window.addEventListener('touchcancel', onTouchEnd, { passive: false });

    this._listeners.push(() => {
      element.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('touchcancel', onTouchEnd);
    });
  }

  /**
   * Pans gunner yaw & pitch look offsets from viewport drag deltas.
   *
   * @param {number} dx
   * @param {number} dy
   */
  _panLookByPixels(dx, dy) {
    if (Math.abs(dx) > 0 || Math.abs(dy) > 0) {
      this.viewAutoMode = null;
      this._clearFaceEnemyFocus();
      this._syncViewModeButtons();
    }
    const lookZoomScale = 1 / Math.max(0.75, this.weaponsZoom || 1);
    this.desiredLookOffset = this.normalizeAngle(this.desiredLookOffset + dx * 0.006 * lookZoomScale);
    this.gunnerPitchOffset = Math.max(-1.35, Math.min(1.35, this.gunnerPitchOffset - dy * 0.003 * lookZoomScale));
    this.aimPitch = this.getGunnerAimPitch();
  }

  /**
   * Unbinds all registered DOM listeners.
   */
  destroy() {
    this._clearPointerFireCoalesce();
    this.isPinchZooming = false;
    this._pinchStartDist = 0;
    this.isLookingDrag = false;
    this._pointerState = null;
    this._touchState = null;
    this.isPointerFiring = false;
    this.isFiringLaser = false;
    this.railgunPointerCharging = false;
    this.pendingRailgunAutoFire = false;
    this.isChargingRailgun = false;
    this.viewAutoMode = null;
    this._clearFaceEnemyFocus();
    this._syncViewModeButtons();
    this._lastOverlaySnapshot = null;
    this.clearTargetingOverlay();
    this.sound?.stopRailgunCharge?.(true);
    for (const unbind of this._listeners) {
      unbind();
    }
    this._listeners = [];
    this.bound = false;
  }

  /**
   * Handles mouse movement over canvas to update aim angle in world space.
   */
  handleMouseMove(e, canvas) {
    if (!this.canHandleInput()) return;
    this.handlePointAim(e.clientX, e.clientY, canvas);
  }

  /**
   * Converts viewport client coordinates to world coordinates and computes aim angle.
   */
  handlePointAim(clientX, clientY, canvas) {
    this.computeAimAngleFromScreen(clientX, clientY, canvas);
    this.send({
      type: 'weapons_input',
      aimAngle: this.aimAngle,
      aimPitch: this.aimPitch !== undefined ? this.aimPitch : this.getGunnerAimPitch(),
    });
  }

  /**
   * Handles mouse down events for firing.
   */
  handleMouseDown(e) {
    if (!this.canHandleInput()) return;
    if (e.target && e.target.id !== 'space-canvas') return;

    if (e.button === 0) {
      this.handlePointerFireStart(e.clientX, e.clientY);
    } else if (e.button === 2) {
      e.preventDefault();
      this.isLookingDrag = true;
      this.lookDragStart = { x: e.clientX, y: e.clientY };
    }
  }

  /**
   * Handles mouse up events for releasing weapon triggers.
   */
  handleMouseUp(e) {
    if (e.button === 0) {
      this.handlePointerFireEnd();
    } else if (e.button === 2) {
      this.isLookingDrag = false;
    }
  }

  /**
   * Handles keyboard weapon triggers.
   */
  handleKeyDown(e) {
    if (!this.canHandleInput()) return;
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA')) {
      return;
    }

    if (e.repeat && ['ShiftLeft', 'ShiftRight', 'Space', 'KeyT', 'KeyX', 'KeyF', 'KeyE', 'KeyM', 'KeyR'].includes(e.code)) {
      return;
    }

    if (e.code === 'KeyM') {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault?.();
      this.toggleManualMode();
      return;
    }

    if (e.code === 'KeyV') {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault?.();
      this.armSensorSweep();
      return;
    }

    if (this.manualMode && this._handleManualKeyDown(e)) {
      return;
    }

    if (e.code === 'Escape') {
      e.preventDefault?.();
      this.clearSelectedTarget();
      return;
    }

    if (e.code === 'Digit1' || e.code === 'Digit2' || e.code === 'Digit3' || e.code === 'Digit4') {
      e.preventDefault();
      const idx = Number(e.code.slice(5)) - 1;
      const target = this._getSelectedTarget();
      if (target) {
        const allowed = getAllowedWeaponsForTarget(target.type, this._lastShip);
        if (idx >= 0 && idx < allowed.length) {
          this.orderWeaponOnTarget(target, allowed[idx]);
          return;
        }
      }
      const noLasers = !hasShipLasers(this._lastShip);
      const fallback = (noLasers ? ['railgun', 'torpedo', 'flak'] : ['laser', 'railgun', 'torpedo', 'flak'])[idx];
      if (fallback) this.selectWeapon(fallback);
      return;
    }

    if (e.code === 'KeyF') {
      e.preventDefault();
      this.recenterView();
      return;
    }

    if (e.code === 'KeyE') {
      e.preventDefault();
      this.toggleFaceEnemy();
      return;
    }

    if (e.code in this.lookKeys) {
      this.lookKeys[e.code] = true;
    }

    const selectedTarget = this._getSelectedTarget();
    if (e.code === 'Space') {
      const consoleWeapons = typeof document !== 'undefined' ? document.getElementById('console-weapons') : null;
      if (!consoleWeapons || consoleWeapons.classList.contains('active')) {
        e.preventDefault();
        if (selectedTarget && isWeaponAllowedForTarget('laser', selectedTarget.type, this._lastShip)) {
          this.orderWeaponOnTarget(selectedTarget, 'laser');
        } else {
          this.setLaserFiring(true);
        }
      }
    } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
      if (selectedTarget && isWeaponAllowedForTarget('railgun', selectedTarget.type, this._lastShip)) {
        e.preventDefault();
        this.orderWeaponOnTarget(selectedTarget, 'railgun');
      } else if (this.canReleaseRailgun()) {
        e.preventDefault();
        this.releaseRailgun();
      } else if (!this.isChargingRailgun) {
        e.preventDefault();
        this.startRailgunCharge();
      }
    } else if (e.code === 'KeyT') {
      e.preventDefault();
      if (selectedTarget && isWeaponAllowedForTarget('torpedo', selectedTarget.type, this._lastShip)) {
        this.orderWeaponOnTarget(selectedTarget, 'torpedo');
      } else {
        this.launchTorpedo();
      }
    } else if (e.code === 'KeyX') {
      e.preventDefault();
      if (selectedTarget && isWeaponAllowedForTarget('flak', selectedTarget.type, this._lastShip)) {
        this.orderWeaponOnTarget(selectedTarget, 'flak');
      } else {
        this.fireFlak();
      }
    }
  }

  /**
   * Handles keyboard key releases.
   */
  handleKeyUp(e) {
    if (e.code in this.lookKeys) {
      this.lookKeys[e.code] = false;
    }

    if (this._handleManualKeyUp(e)) {
      return;
    }

    if (e.code === 'Space') {
      if (this._activeOrdersCache?.laserTarget) return;
      const wasFiring = this.isFiringLaser || this.isPointerFiring;
      this.isPointerFiring = false;
      if (!this.canHandleInput() || !this.areWeaponsPermitted()) {
        this.isFiringLaser = false;
      } else if (wasFiring) {
        this.setLaserFiring(false);
      }
    } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
      if (this._activeOrdersCache?.railgunTarget) return;
      const wasCharging = this.isChargingRailgun || this.railgunPointerCharging;
      this.railgunPointerCharging = false;
      this.pendingRailgunAutoFire = false;
      if (!this.canHandleInput() || !this.areWeaponsPermitted()) {
        this.isChargingRailgun = false;
        this.sound?.stopRailgunCharge?.(true);
      } else if (wasCharging) {
        this.releaseRailgun();
      }
    }
  }

  /**
   * Sets twin pulse laser firing state.
   */
  setLaserFiring(firing) {
    if (!firing) {
      this.isFiringLaser = false;
      const battleEnded = Boolean(
        this._isOutcomeOverlayVisible() ||
        this.latestSnapshot?.replayActive ||
        ['gameover', 'game_over', 'restarting'].includes(this.latestSnapshot?.state)
      );
      if (!battleEnded) {
        this.send({
          type: 'weapons_input',
          fireLaser: false,
          aimAngle: this.aimAngle,
          aimPitch: this.aimPitch !== undefined ? this.aimPitch : this.getGunnerAimPitch(),
        });
      }
      return;
    }

    if (!this.canHandleInput() || !this.areWeaponsPermitted() || !this.canFireLaser()) {
      this.isFiringLaser = false;
      return;
    }

    this.isFiringLaser = true;
    this.send({
      type: 'weapons_input',
      fireLaser: true,
      aimAngle: this.aimAngle,
      aimPitch: this.aimPitch !== undefined ? this.aimPitch : this.getGunnerAimPitch(),
    });
    // Fire sound plays from the authoritative laser_fired event so every crew station hears it once.
  }

  /**
   * Starts charging heavy railgun.
   */
  startRailgunCharge() {
    if (!this.canHandleInput() || !this.areWeaponsPermitted() || !this.canChargeRailgun()) {
      this.isChargingRailgun = false;
      this.sound?.stopRailgunCharge?.(true);
      return;
    }

    const wasCharging = Boolean(this.isChargingRailgun);
    this.isChargingRailgun = true;
    this.send({
      type: 'weapons_input',
      startRailgunCharge: true,
      aimAngle: this.aimAngle,
      aimPitch: this.aimPitch !== undefined ? this.aimPitch : this.getGunnerAimPitch(),
    });
    if (!wasCharging && this.sound && typeof this.sound.playRailgunCharge === 'function') {
      this.sound.playRailgunCharge();
    }
  }

  /**
   * Releases heavy railgun slug.
   */
  releaseRailgun() {
    this.sound?.stopRailgunCharge?.();
    const wasCharging = Boolean(this.isChargingRailgun);
    this.isChargingRailgun = false;

    if (!this.canHandleInput() || !this.areWeaponsPermitted()) {
      const battleEnded = Boolean(
        this._isOutcomeOverlayVisible() ||
        this.latestSnapshot?.replayActive ||
        ['gameover', 'game_over', 'restarting', 'lobby'].includes(this.latestSnapshot?.state) ||
        (this._lastShip && (this._lastShip.destroyed === true || (typeof this._lastShip.hullHp === 'number' && this._lastShip.hullHp <= 0)))
      );
      if (wasCharging && !battleEnded) {
        this.send({ type: 'weapons_input', stopRailgunCharge: true });
      }
      return;
    }

    if ((wasCharging || (this._lastShip?.weapons?.chargeProgress ?? 0) >= 1.0) && this.canReleaseRailgun()) {
      this.send({
        type: 'weapons_input',
        releaseRailgun: true,
        aimAngle: this.aimAngle,
        aimPitch: this.aimPitch !== undefined ? this.aimPitch : this.getGunnerAimPitch(),
      });
    }
    // Railgun crack plays from the authoritative railgun_fired event for all crew stations.
  }

  /**
   * Launches homing torpedo.
   */
  launchTorpedo() {
    if (!this.canHandleInput() || !this.areWeaponsPermitted() || !this.canLaunchTorpedo()) return;
    this.send({
      type: 'weapons_input',
      launchTorpedo: true,
      aimAngle: this.aimAngle,
      aimPitch: this.aimPitch !== undefined ? this.aimPitch : this.getGunnerAimPitch(),
    });
    // Launch sound plays from the authoritative torpedo_launched event for all crew stations.
  }

  /**
   * Fires point-defense flak.
   */
  fireFlak() {
    if (!this.canHandleInput() || !this.areWeaponsPermitted() || !this.canFireFlak()) return;
    this.send({
      type: 'weapons_input',
      fireFlak: true,
    });
    // Burst sound plays from the authoritative flak_burst event for all crew stations.
  }

  // ==========================================================================
  // MANUAL GUNNERY MODE (client-only; never switched automatically, Gotcha #89)
  // ==========================================================================

  /** Lazily created manual-mode state (safe for `Object.create(WeaponsController.prototype)` tests). */
  _m() {
    if (!this._manualState) {
      this._manualState = {
        aim: { yaw: 0, pitch: 0 },
        stickRaw: { x: 0, y: 0 },
        keys: { KeyI: false, KeyJ: false, KeyK: false, KeyL: false },
        sendClock: 0,
        railPress: null,
        laserHeld: false,
        deckSig: '',
        bearingSig: '',
        tagSig: '',
      };
    }
    return this._manualState;
  }

  /** Current manual laser crosshair as world `{ yaw, pitch }` (copy). */
  getManualAim() {
    const a = this._m().aim;
    return { yaw: a.yaw, pitch: a.pitch };
  }

  /**
   * True when gunnery targeting is unavailable for `ship` (single gate; extension point for a
   * future "targeting" matrix system, see manual-gunnery.js `isTargetingUnavailable`).
   */
  isTargetingUnavailable(ship = this._lastShip) {
    return isTargetingUnavailable(ship);
  }

  toggleManualMode() {
    this.setManualMode(!this.manualMode);
  }

  /**
   * Enters or leaves manual gunnery. Entering cancels every fire order, drops the target
   * selection and all pentagons / boxes, and starts the laser crosshair on the current look
   * direction. Leaving stops the lasers (a railgun charge is kept) and restores the auto UI.
   *
   * @param {boolean} on
   */
  setManualMode(on) {
    const next = Boolean(on);
    if (next === Boolean(this.manualMode)) {
      this._syncManualUI();
      return;
    }
    if (next) {
      this.cancelAllOrders({ preserveManualCharge: true });
      this.clearSelectedTarget();
      if (this.viewAutoMode === 'face_enemy') {
        this.viewAutoMode = null;
      }
      this._clearFaceEnemyFocus();
      this.manualMode = true;
      this.clearTargetingOverlay();
      const m = this._m();
      const ship = this._lastShip;
      m.aim = {
        yaw: this.normalizeAngle(this.getGunnerWorldAngle(ship)),
        pitch: clampAimPitch(this.getGunnerAimPitch()),
      };
      m.sendClock = MANUAL_AIM_HEARTBEAT_SEC; // first step sends the initial crosshair
      this.aimAngle = m.aim.yaw;
      this.aimPitch = m.aim.pitch;
    } else {
      this.manualMode = false;
      this._resetManualInputs();
      this.setLaserFiring(false);
    }
    this._syncManualUI();
  }

  _setClass(el, cls, on) {
    if (!el?.classList) return;
    if (on) el.classList.add(cls);
    else el.classList.remove(cls);
  }

  /** Mode-dependent DOM state: console class, deck visibility and the MANUAL button. */
  _syncManualUI() {
    if (typeof document === 'undefined') return;
    const manual = Boolean(this.manualMode);
    this._setClass(document.getElementById('console-weapons'), 'manual-mode', manual);
    const deck = document.getElementById('weapons-manual-deck');
    if (deck) {
      this._setClass(deck, 'hidden', !manual);
      deck.setAttribute?.('aria-hidden', manual ? 'false' : 'true');
    }
    const btn = document.getElementById('btn-gunnery-manual');
    if (btn) {
      btn.setAttribute?.('aria-pressed', manual ? 'true' : 'false');
      this._setClass(btn, 'active', manual);
      const label = manual ? 'MANUAL ON [M]' : 'MANUAL [M]';
      if (btn.textContent !== label) btn.textContent = label;
    }
    this._syncViewModeButtons();
  }

  /** Releases the aim stick: forgets the captured pointer, zeroes the vector and re-centres the knob. */
  _releaseManualStick() {
    const m = this._manualState;
    if (!m) return;
    if (m.stick) {
      const pid = m.stick.pointerId;
      m.stick.pointerId = null;
      if (pid !== null) m.stick.zone?.releasePointerCapture?.(pid);
    }
    m.stickRaw = { x: 0, y: 0 };
    if (typeof document !== 'undefined') {
      const knob = document.getElementById('weapons-manual-stick-knob');
      if (knob?.style) knob.style.transform = 'translate3d(0px, 0px, 0)';
    }
  }

  /** Zeroes held manual inputs (stick, I/J/K/L, railgun press, laser button) without sending. */
  _resetManualInputs() {
    const m = this._manualState;
    if (!m) return;
    this._releaseManualStick();
    m.stickRaw = { x: 0, y: 0 };
    m.keys = { KeyI: false, KeyJ: false, KeyK: false, KeyL: false };
    m.railPress = null;
    m.laserHeld = false;
    if (typeof document !== 'undefined') {
      const knob = document.getElementById('weapons-manual-stick-knob');
      if (knob?.style) knob.style.transform = 'translate3d(0px, 0px, 0)';
    }
  }

  _handleManualKeyDown(e) {
    const m = this._m();
    const manualKeys = ['KeyI', 'KeyJ', 'KeyK', 'KeyL', 'KeyR', 'KeyT', 'KeyX'];
    if ((e.ctrlKey || e.metaKey || e.altKey) && manualKeys.includes(e.code)) {
      // Browser / OS shortcuts (Ctrl+R, Alt+X, ...) are swallowed without acting or preventing default.
      return true;
    }
    if (e.code in m.keys) {
      e.preventDefault?.();
      m.keys[e.code] = true;
      return true;
    }
    if (e.code === 'KeyR' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
      e.preventDefault?.();
      if (!e.repeat) this.beginManualRailgunPress();
      return true;
    }
    if (e.code === 'KeyT') {
      e.preventDefault?.();
      this.manualLaunchTorpedo();
      return true;
    }
    if (e.code === 'KeyX') {
      e.preventDefault?.();
      this.manualFireFlak();
      return true;
    }
    return false;
  }

  _handleManualKeyUp(e) {
    const m = this._manualState;
    if (m && e.code in m.keys) {
      m.keys[e.code] = false;
      return true;
    }
    if (this.manualMode && (e.code === 'KeyR' || e.code === 'ShiftLeft' || e.code === 'ShiftRight')) {
      this.endManualRailgunPress();
      return true;
    }
    return false;
  }

  /**
   * Per-frame manual update: advances the crosshair from the stick and I/J/K/L, times the railgun
   * long press, and sends the aim when it changed (<= 30 Hz) or at least every 0.25 s. The heartbeat
   * matters: the server only holds turrets on the gunner aim while `_aimAge <= 0.5 s` (or the
   * lasers are firing); without it they would drift back to auto-tracking the enemy.
   *
   * @param {number} dt
   */
  stepManual(dt) {
    if (!this.manualMode) return;
    const m = this._m();
    const safeDt = Math.max(0, Math.min(0.1, Number.isFinite(dt) ? dt : 0));

    const press = m.railPress;
    if (press && press.down && !press.cancelled) {
      press.t += Number.isFinite(dt) ? Math.max(0, dt) : 0;
      if (press.t >= MANUAL_RAILGUN_LONG_PRESS_SEC) {
        press.cancelled = true;
        this.cancelManualRailgun();
      }
    }

    if (!this.isActive) return;

    const stick = applyStickResponse(m.stickRaw.x, m.stickRaw.y);
    let kx = 0;
    let ky = 0;
    if (m.keys.KeyJ) kx -= 1;
    if (m.keys.KeyL) kx += 1;
    if (m.keys.KeyI) ky -= 1;
    if (m.keys.KeyK) ky += 1;
    const input = {
      x: Math.max(-1, Math.min(1, stick.x + kx)),
      y: Math.max(-1, Math.min(1, stick.y + ky)),
    };
    const prev = m.aim;
    const next = stepCrosshairAim(prev, input, this.weaponsZoom, safeDt);
    const changed = next.yaw !== prev.yaw || next.pitch !== prev.pitch;
    m.aim = next;
    this.aimAngle = next.yaw;
    this.aimPitch = next.pitch;

    m.sendClock += safeDt;
    const due = m.sendClock >= MANUAL_AIM_HEARTBEAT_SEC || (changed && m.sendClock >= MANUAL_AIM_CHANGE_SEND_SEC);
    if (due && this.canHandleInput() && this.areWeaponsPermitted()) {
      m.sendClock = 0;
      this.send({ type: 'weapons_input', aimAngle: next.yaw, aimPitch: next.pitch });
    }
  }

  /** Places the laser crosshair where the viewport was tapped and sends it at once. */
  placeManualCrosshairFromScreen(clientX, clientY) {
    this.computeAimAngleFromScreen(clientX, clientY);
    const m = this._m();
    m.aim = { yaw: this.normalizeAngle(this.aimAngle), pitch: clampAimPitch(this.aimPitch) };
    this.aimAngle = m.aim.yaw;
    this.aimPitch = m.aim.pitch;
    m.sendClock = 0;
    if (this.areWeaponsPermitted()) {
      this.send({ type: 'weapons_input', aimAngle: m.aim.yaw, aimPitch: m.aim.pitch });
    }
  }

  beginManualRailgunPress() {
    const m = this._m();
    if (m.railPress?.down) return;
    m.railPress = { down: true, t: 0, cancelled: false };
  }

  /** Releasing the RAILGUN control: a short press is a tap, a long press already cancelled. */
  endManualRailgunPress() {
    const m = this._m();
    const press = m.railPress;
    m.railPress = null;
    if (!press || press.cancelled) return;
    this.manualRailgunTap();
  }

  /**
   * RAILGUN tap: first tap starts the charge and asks for bow alignment, the tap after the charge
   * is full releases along the bow (`boresight: true`); taps while charging do nothing.
   */
  manualRailgunTap() {
    const ship = this._lastShip;
    if (!this.canHandleInput() || !this.areWeaponsPermitted(ship)) return false;
    if (this.canReleaseRailgun(ship)) {
      this.sound?.stopRailgunCharge?.();
      this.isChargingRailgun = false;
      this.send({ type: 'weapons_input', releaseRailgun: true, boresight: true });
      return true;
    }
    const charging = Boolean(this.isChargingRailgun || ship?.weapons?.charging);
    if (charging) return false;
    if (!this.canChargeRailgun(ship)) return false;
    this.startRailgunCharge();
    this.requestBowAlign();
    return true;
  }

  /** Cancels a railgun charge (long press / holding R). */
  cancelManualRailgun() {
    this.isChargingRailgun = false;
    this.railgunPointerCharging = false;
    this.sound?.stopRailgunCharge?.(true);
    this.send({ type: 'weapons_input', stopRailgunCharge: true });
  }

  /** TORPEDO: dumbfire straight along the bow (server `dumbfire: true`, no homing). */
  manualLaunchTorpedo() {
    const ship = this._lastShip;
    if (!this.canHandleInput() || !this.areWeaponsPermitted(ship)) return false;
    // The bow is always inside the tube cone, so the aim-cone check is skipped.
    if (!this.canLaunchTorpedo(ship, null, { skipCone: true })) return false;
    this.send({ type: 'weapons_input', launchTorpedo: true, dumbfire: true });
    return true;
  }

  /** FLAK: untargeted point-defense burst. */
  manualFireFlak() {
    const ship = this._lastShip;
    if (!this.canHandleInput() || !this.canFireFlak(ship)) return false;
    this.fireFlak();
    return true;
  }

  /** Per-snapshot manual deck state: button readiness, labels, flashes and hull-specific hiding. */
  _updateManualDeckHUD(ship) {
    if (typeof document === 'undefined' || !ship) return;
    const manual = Boolean(this.manualMode);
    const weapons = ship.weapons || {};
    const btn = document.getElementById('btn-gunnery-manual');
    if (btn) {
      const flash = !manual && isTargetingUnavailable(ship);
      this._setClass(btn, 'alert-flash-yellow', flash);
    }
    if (!manual) return;

    const hasLasers = hasShipLasers(ship);
    const hasRailgun = hasShipRailgun(ship);
    const laserGroup = document.getElementById('weapons-manual-laser-group');
    const railBtn = document.getElementById('btn-manual-railgun');
    const torpBtn = document.getElementById('btn-manual-torpedo');
    const flakBtn = document.getElementById('btn-manual-flak');
    const fireBtn = document.getElementById('btn-manual-fire-lasers');

    this._setClass(laserGroup, 'hidden', !hasLasers);
    this._setClass(fireBtn, 'hidden', !hasLasers);
    this._setClass(document.getElementById('weapons-manual-deck'), 'no-lasers', !hasLasers);
    this._setClass(railBtn, 'hidden', !hasRailgun);
    if (fireBtn) {
      fireBtn.disabled = !hasLasers || !this.canFireLaser(ship);
      this._setClass(fireBtn, 'is-overheating', isLaserOverheating(weapons));
    }
    if (torpBtn) {
      const cd = weapons.torpedoCooldown ?? 0;
      const reloading = cd > 0;
      const maxCd = this._resolveMaxTorpCooldown(weapons);
      torpBtn.disabled = !this.canLaunchTorpedo(ship, null, { skipCone: true });
      torpBtn.style?.setProperty?.('--btn-progress', reloading ? String(Math.max(0, Math.min(1, 1 - cd / maxCd))) : '1');
      this._setClass(torpBtn, 'is-reloading', reloading);
      const torpLabel = reloading ? `${cd.toFixed(1)}s [T]` : 'TORPEDO [T]';
      if (torpBtn.textContent !== torpLabel) torpBtn.textContent = torpLabel;
    }
    this._setClass(flakBtn, 'hidden', !hasShipFlak(ship));
    if (flakBtn) flakBtn.disabled = !this.canFireFlak(ship);
    if (railBtn && hasRailgun) {
      const charged = (weapons.chargeProgress ?? 0) >= 1.0;
      const charging = !charged && Boolean(weapons.charging || this.isChargingRailgun);
      const chargeDur = getRailgunChargeDuration(weapons, ship);
      let label = 'RAILGUN [R]';
      if (charged) label = 'FIRE [R]';
      else if (charging) {
        const rem = Math.max(0, (1 - (weapons.chargeProgress ?? 0)) * chargeDur);
        label = `${rem.toFixed(1)}s [R]`;
      }
      if (railBtn.textContent !== label) railBtn.textContent = label;
      railBtn.style?.setProperty?.('--btn-progress', String(Math.max(0, Math.min(1, weapons.chargeProgress ?? 0))));
      railBtn.disabled = !(charged ? this.canReleaseRailgun(ship) : (charging || this.canChargeRailgun(ship)));
      this._setClass(railBtn, 'is-ready', charged && !railBtn.disabled);
      this._setClass(railBtn, 'is-charging', charging);
    }
  }

  /** Lights row of the manual deck: lit = bears & ready, dim = bears but not ready, off = cannot bear. */
  _syncBearingLights(bearing) {
    if (typeof document === 'undefined' || !bearing) return;
    const row = document.getElementById('weapons-manual-bearing');
    if (!row) return;
    const sig = bearing.units.map((u) => `${u.id}:${getBearingLightState(u)}`).join('|');
    const m = this._m();
    if (m.bearingSig === sig) return;
    m.bearingSig = sig;
    const countEl = document.getElementById('weapons-manual-bearing-count');
    if (countEl) countEl.textContent = `${bearing.ready}/${bearing.total}`;
    if (typeof document.createElement !== 'function' || typeof row.appendChild !== 'function') return;
    const lights = row.children ? Array.from(row.children) : [];
    if (lights.length !== bearing.units.length) {
      while (row.firstChild) row.removeChild(row.firstChild);
      for (const u of bearing.units) {
        const light = document.createElement('span');
        light.className = 'manual-bearing-light';
        light.setAttribute?.('data-unit', u.id);
        light.textContent = u.label;
        row.appendChild(light);
      }
    }
    const els = Array.from(row.children || []);
    bearing.units.forEach((u, i) => {
      const el = els[i];
      if (!el) return;
      const st = getBearingLightState(u);
      el.className = `manual-bearing-light is-${st}`;
      el.setAttribute?.('data-state', st);
    });
  }

  /**
   * Whether the Gunnery view is live for overlay drawing (markers, crosshair, pentagons).
   */
  _isGunneryViewLive(snap, myShip) {
    const lobbyEl = typeof document !== 'undefined' ? document.getElementById('lobby-overlay') : null;
    const lobbyOpen = Boolean(lobbyEl && (lobbyEl.classList?.contains('active') || lobbyEl.style?.display === 'flex'));
    return !(
      !this.isActive ||
      lobbyOpen ||
      this._isOutcomeOverlayVisible() ||
      !snap ||
      snap.replayActive ||
      ['gameover', 'game_over', 'restarting'].includes(snap.state) ||
      !myShip ||
      myShip.destroyed === true ||
      (typeof myShip.hullHp === 'number' && myShip.hullHp <= 0) ||
      myShip.externalViewsOnline === false
    );
  }

  /**
   * Returns the effective DPR for `#weapons-target-canvas`, clamped to [1, cap]
   * where cap comes from `renderer.qualityPixelRatioCap` (or `renderer.dpr`), defaulting to `1.5`.
   */
  _getTargetCanvasDpr() {
    const rawCap = this.renderer?.qualityPixelRatioCap ?? this.renderer?.dpr;
    const maxDpr = (Number.isFinite(rawCap) && rawCap > 0) ? rawCap : 1.5;
    const rawDpr = (typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0)
      ? window.devicePixelRatio
      : 1;
    return Math.max(1, Math.min(maxDpr, rawDpr));
  }

  /** Resolves the overlay canvas 2D context, sizing it to the viewport (same rules as the pentagon pass). */
  _getOverlayContext() {
    if (typeof document === 'undefined') return null;
    const canvas = document.getElementById('weapons-target-canvas');
    if (!canvas || typeof canvas.getContext !== 'function') return null;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    let rect = this._currentViewportRect();
    if (typeof canvas.getBoundingClientRect === 'function') {
      const r = canvas.getBoundingClientRect();
      if ((r.width || 0) > 0 && (r.height || 0) > 0) rect = r;
    }
    const dpr = this._getTargetCanvasDpr();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    ctx.setTransform?.(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  /**
   * Single owner of the gunnery overlay canvas each live frame. Called right after
   * `renderer.render(...)` with the same interpolated snapshot the camera used. Runs the target
   * pentagon pass (suppressed in manual mode), clears the canvas if that pass did not, then draws
   * the PROW / STERN markers (and the laser crosshair in manual mode) on top. Markers therefore
   * draw even while the targeting overlay is cleared, and a non-live view clears everything.
   *
   * @param {number} [dt=0.016]
   * @param {object} [snapshot]
   */
  renderGunneryOverlay(dt = 0.016, snapshot = this._lastOverlaySnapshot || this.latestSnapshot) {
    if (snapshot) this._lastOverlaySnapshot = snapshot;
    const snap = snapshot || this._lastOverlaySnapshot || this.latestSnapshot;
    const myShip = snap?.ships?.[this.myTeam] || this._lastShip;
    if (!this._isGunneryViewLive(snap, myShip)) {
      this.clearTargetingOverlay();
      this._placeReticleTag(null, 0, 0);
      return;
    }

    // This method clears the canvas below whenever the pentagon pass did not.
    this._markersDrawn = false;
    this._overlayClearedThisFrame = false;
    this.updateTargetingOverlay(dt, snap);
    const surface = this._getOverlayContext();
    if (!surface) return;
    const { ctx, w, h } = surface;
    if (!this._overlayClearedThisFrame) ctx.clearRect?.(0, 0, w, h);
    this._overlayClearedThisFrame = false;

    const markers = computeGunneryMarkers({
      ship: myShip,
      renderer: this.renderer,
      width: w,
      height: h,
      manual: Boolean(this.manualMode),
      aim: this.manualMode ? this.getManualAim() : null,
    });
    if (markers) {
      drawGunneryMarkers(ctx, w, h, markers);
      this._markersDrawn = true;
      if (markers.bearing) this._syncBearingLights(markers.bearing);
    }
    this._placeReticleTag(markers?.prow || null, w, h);
  }

  /**
   * Places the `#railgun-reticle-status` tag (inside `#railgun-barrel-reticle`) just under the PROW
   * marker, or as a small fixed tag when the marker is off-screen or unavailable.
   */
  _placeReticleTag(prow, width, height) {
    if (typeof document === 'undefined') return;
    const el = document.getElementById('railgun-barrel-reticle');
    if (!el?.style) return;
    const m = this._m();
    const onScreen = Boolean(prow && prow.onScreen);
    const sig = onScreen ? `${Math.round(prow.x)}:${Math.round(prow.y)}` : 'fixed';
    if (m.tagSig === sig) return;
    m.tagSig = sig;
    this._setClass(el, 'fixed-tag', !onScreen);
    el.style.transform = onScreen
      ? `translate3d(${Math.round(prow.x)}px, ${Math.round(prow.y + 22)}px, 0) translateX(-50%)`
      : '';
  }

  /**
   * Returns current velocity-inherited target lead reticle coordinates.
   */
  getLeadReticle() {
    return this.leadReticle;
  }

  /**
   * Updates relative enemy vector HUD overlay for Weapons station.
   * Uses gunner's current world viewing angle so relative bearing aligns with camera look.
   *
   * @param {object} ship - Player's ship snapshot
   * @param {object} enemyShip - Opponent's ship snapshot
   */
  updateEnemyVector(ship, enemyShip) {
    if (typeof document === 'undefined') return;

    const card = document.getElementById('weapons-enemy-vector');
    const statusEl = document.getElementById('weapons-enemy-status');
    const arrowEl = document.getElementById('weapons-enemy-arrow');
    const bearingEl = document.getElementById('weapons-enemy-bearing');
    const velocityEl = document.getElementById('weapons-enemy-velocity');

    if (!card) return;

    const isEnemyInWarp = enemyShip?.hyperspace?.state === 'jumping';
    const isSensorsOffline = ship?.sensorsOnline === false;
    const isObscured = !ship ||
      !ship.pos ||
      isSensorsOffline ||
      ship.targetAvailable === false ||
      isEnemyInWarp ||
      ship.inNebula === true ||
      ship.targetHiddenInNebula === true ||
      ship.enemyHidden === true ||
      ship.enemyHiddenInNebula === true ||
      !enemyShip ||
      enemyShip.inNebula === true ||
      enemyShip.enemyHiddenInNebula === true ||
      enemyShip.destroyed === true ||
      !enemyShip.pos;

    if (isObscured) {
      card.classList.add('obscured');
      let statusText = 'SIGNAL OBSCURED / NEBULA';
      if (isSensorsOffline) {
        statusText = 'TARGETING OFFLINE — REBOOTING';
      } else if (isEnemyInWarp) {
        statusText = 'TARGET IN WARP';
      } else if (ship?.targetAvailable === false) {
        statusText = 'NO TARGET LOCK';
      } else if (enemyShip?.destroyed) {
        statusText = 'TARGET DESTROYED';
      }
      if (statusEl) statusEl.textContent = statusText;
      if (bearingEl) bearingEl.textContent = 'BRG ---° | ELV --° | RNG ----m';
      if (velocityEl) velocityEl.textContent = 'VEL --- m/s | HDG ---° | CLS --- m/s';
      if (arrowEl) arrowEl.style.transform = '';
      return;
    }

    card.classList.remove('obscured');
    if (statusEl) statusEl.textContent = 'TRACKING';

    const dx = enemyShip.pos.x - ship.pos.x;
    const dy = enemyShip.pos.y - ship.pos.y;
    const dz = (enemyShip.pos.z || 0) - (ship.pos.z || 0);

    const enemyAngle = Math.atan2(dy, dx);
    const viewAngle = this.getGunnerWorldAngle(ship);
    const relYaw = this.normalizeAngle(enemyAngle - viewAngle);
    const distHoriz = Math.hypot(dx, dy);
    const rng = Math.hypot(dx, dy, dz);
    const elvDeg = Math.round(Math.atan2(dz, Math.max(1, distHoriz)) * 180 / Math.PI);

    // Rotate arrow relative to gunner's current view
    const arrowDeg = (relYaw * 180 / Math.PI).toFixed(1);
    if (arrowEl) {
      arrowEl.style.transform = `rotate(${arrowDeg}deg)`;
    }

    const relBrgDeg = Math.round((((relYaw * 180 / Math.PI) % 360) + 360) % 360).toString().padStart(3, '0');
    const elvSign = elvDeg >= 0 ? '+' : '-';
    if (bearingEl) {
      bearingEl.textContent = `BRG ${relBrgDeg}° | ELV ${elvSign}${Math.abs(elvDeg)}° | RNG ${Math.round(rng)}m`;
    }

    const evx = enemyShip.vel?.x || 0;
    const evy = enemyShip.vel?.y || 0;
    const evz = enemyShip.vel?.z || 0;
    const vel = Math.hypot(evx, evy, evz);
    const hdg = (((Math.atan2(evy, evx) * 180 / Math.PI) % 360) + 360) % 360;

    const mvx = ship.vel?.x || 0;
    const mvy = ship.vel?.y || 0;
    const mvz = ship.vel?.z || 0;
    const closing = -((evx - mvx) * dx + (evy - mvy) * dy + (evz - mvz) * dz) / Math.max(1, rng);

    const hdgDeg = Math.round(hdg).toString().padStart(3, '0');
    const clsSign = closing >= 0 ? '+' : '';
    if (velocityEl) {
      velocityEl.textContent = `VEL ${Math.round(vel)} m/s | HDG ${hdgDeg}° | CLS ${clsSign}${Math.round(closing)} m/s`;
    }
  }

  /**
   * Returns true when the bow-align request button may send its command.
   * Fixed-bow hulls (Dreadnought, Frigate & Corvette); same gating as other weapons actions.
   *
   * @param {object} [ship=this._lastShip]
   * @returns {boolean}
   */
  canRequestBowAlign(ship = this._lastShip) {
    if (!hasShipRailgun(ship)) return false;
    const isFixedBow = Boolean(
      ship?.weapons?.mainGun?.fixed ||
      hullCap(ship?.hullClass, 'weapons.fixedBowRailgun', false)
    );
    if (!isFixedBow) return false;
    return this.canHandleInput() && this.areWeaponsPermitted(ship);
  }

  /**
   * Asks the server to swing the bow onto the main-gun target (ship.mainGunAlignRequest, 5 s).
   */
  requestBowAlign() {
    if (!this.canRequestBowAlign()) return;
    // Carry the current aim so the server's alignment error is not measured against a stale aim.
    this.send({
      type: 'weapons_input',
      requestBowAlign: true,
      aimAngle: this.aimAngle,
      aimPitch: this.aimPitch !== undefined ? this.aimPitch : this.getGunnerAimPitch(),
    });
  }

  /**
   * Updates the fixed-bow & turret-bearing controls: laser turret pips and count (Dreadnought 5x / Frigate 4x / Battlestar 5x batteries),
   * the bow-align button (Dreadnought, Frigate & Corvette), and the railgun row labels
   * (MAIN GUN / SPINAL CHIN RAILGUN / FIXED BOW RAILGUN / HEAVY HYPERION RAILGUN / UNEQUIPPED).
   *
   * @param {object} ship - Player's ship snapshot
   * @param {object} weapons - ship.weapons (may be empty)
   */
  updateTurretPanel(ship, weapons) {
    const isGalactica = isHull(ship?.hullClass, 'galactica'); // ship-specific: Galactica Gunnery readout flags
    const isNx01 = isHull(ship?.hullClass, 'nx01'); // ship-specific: NX-01 Gunnery readout flags
    const isNebulon = isHull(ship?.hullClass, 'nebulon_b'); // ship-specific: Nebulon Gunnery readout flags
    const isRocinante = isHull(ship?.hullClass, 'rocinante'); // ship-specific: Rocinante Gunnery readout flags
    const hasTurrets = Array.isArray(weapons?.turrets) && weapons.turrets.length > 0;
    const hasRailgun = hasShipRailgun(ship);
    const isYamato = Boolean(
      hullCap(ship?.hullClass, 'weapons.isWaveMotionGun', false) ||
      (!isNebulon && !isRocinante && !isGalactica && !isNx01 && Array.isArray(weapons?.turrets))
    );
    const isFixedBow = Boolean(hasRailgun && (isYamato || isRocinante || isNebulon || weapons?.mainGun?.fixed));
    const showTurretPips = Boolean(isYamato || ((isNebulon || isGalactica || isNx01) && hasTurrets));

    const strip = document.getElementById('weapons-turret-pips');
    if (strip) {
      if (showTurretPips) strip.classList.remove('hidden');
      else strip.classList.add('hidden');
    }

    const turrets = showTurretPips && Array.isArray(weapons?.turrets) ? weapons.turrets : [];
    const byId = new Map(turrets.map((t) => [t?.id, t]));
    const bySystemKey = new Map();
    if (isGalactica) {
      for (const t of turrets) {
        if (!t?.systemKey) continue;
        let list = bySystemKey.get(t.systemKey);
        if (!list) {
          list = [];
          bySystemKey.set(t.systemKey, list);
        }
        list.push(t);
      }
    }
    const slots = isGalactica ? GALACTICA_PIP_SLOTS : (isNx01 ? NX01_PIP_SLOTS : (isNebulon ? NEBULON_PIP_SLOTS : YAMATO_PIP_SLOTS));
    const pips = typeof document.querySelectorAll === 'function'
      ? document.querySelectorAll('#weapons-turret-pips .turret-pip')
      : [];
    const pipArr = Array.from(pips || []);
    for (let idx = 0; idx < pipArr.length; idx++) {
      const pip = pipArr[idx];
      const slot = showTurretPips ? slots[idx] : null;
      if (showTurretPips && !slot) {
        pip.classList.add('hidden');
        for (const s of TURRET_PIP_STATES) pip.classList.remove(s);
        pip.classList.remove('turret-disabled', 'turret-overheated', 'firing');
        continue;
      }
      if (slot) {
        pip.classList.remove('hidden');
        if (pip.dataset && pip.dataset.turretId !== slot[0]) pip.dataset.turretId = slot[0];
        if (pip.textContent !== slot[1]) pip.textContent = slot[1];
      }
      const targetId = slot ? slot[0] : pip.dataset?.turretId;
      let turret;
      let state = null;
      let isDisabled = false;
      let isOverheated = false;
      let isFiring = false;
      let nextTitle = '';

      if (showTurretPips && isGalactica) {
        const group = bySystemKey.get(targetId) || [];
        const usable = group.filter(t => t && t.disabled !== true && t.powered !== false && t.failed !== true && (t.health ?? 100) > 0);
        isDisabled = group.length === 0 || usable.length === 0;
        if (usable.some(t => t.onTarget)) state = 'on-target';
        else if (usable.some(t => t.inArc)) state = 'slewing';
        else if (group.length > 0 && group.every(t => (t.elev ?? 0) <= TURRET_BELOW_DECK_ELEV)) state = 'below-deck';
        else state = 'out-of-arc';
        isOverheated = !isDisabled && usable.some(t => Boolean(t.overheated));
        isFiring = !isDisabled && usable.some(t => Boolean(t.firing));
        if (group.length > 0) {
          const hp = Math.min(...group.map(t => Math.round(t.health ?? 100)));
          const statusLabel = isDisabled
            ? (group.every(t => t.failed) ? 'FAILED' : (hp <= 0 ? 'DESTROYED' : 'NO PWR'))
            : (isOverheated ? 'OVERHEATED' : state.toUpperCase());
          nextTitle = `${slot ? slot[1] : targetId}: ${statusLabel} (${hp}% HP)`;
        }
      } else {
        // Non-turreted hulls clear every pip state so nothing stale survives a ship switch.
        turret = showTurretPips ? byId.get(targetId) : undefined;
        state = showTurretPips ? getTurretPipState(turret) : null;
        isDisabled = Boolean(
          turret?.disabled === true ||
          turret?.powered === false ||
          turret?.failed === true ||
          (turret && (turret.health ?? 100) <= 0)
        );
        isOverheated = Boolean(turret?.overheated && !isDisabled);
        isFiring = Boolean(turret?.firing && !isDisabled);
        if (showTurretPips && turret) {
          const hp = Math.round(turret.health ?? 100);
          const statusLabel = isDisabled
            ? (turret.failed ? 'FAILED' : ((turret.health ?? 100) <= 0 ? 'DESTROYED' : 'NO PWR'))
            : (turret.overheated ? 'OVERHEATED' : state.toUpperCase());
          nextTitle = `${turret.id.replace('laser_', '').toUpperCase()}: ${statusLabel} (${hp}% HP)`;
        }
      }

      for (const s of TURRET_PIP_STATES) pip.classList.remove(s);
      if (state) pip.classList.add(state);
      if (isDisabled) pip.classList.add('turret-disabled');
      else pip.classList.remove('turret-disabled');
      if (isOverheated) pip.classList.add('turret-overheated');
      else pip.classList.remove('turret-overheated');
      if (isFiring) pip.classList.add('firing');
      else pip.classList.remove('firing');
      if (nextTitle && pip.title !== nextTitle) pip.title = nextTitle;
    }
    if (showTurretPips) {
      let onTarget = 0;
      for (const t of turrets) {
        const usable = t && !t.disabled && !t.failed && t.powered !== false && (t.health ?? 100) > 0;
        if (t?.onTarget && usable) onTarget++;
      }
      const totalTurrets = isGalactica ? GALACTICA_TURRETS.length : (isNx01 ? NX01_TURRETS.length : (isNebulon ? NEBULON_TURRETS.length : 5));
      const countEl = document.getElementById('turret-bearing-count');
      if (countEl) countEl.textContent = `TURRETS ${onTarget}/${totalTurrets}`;
    }

    const bowBtn = document.getElementById('btn-request-bow-align');
    if (bowBtn) {
      if (isFixedBow) bowBtn.classList.remove('hidden');
      else bowBtn.classList.add('hidden');
      bowBtn.disabled = !this.canRequestBowAlign(ship);
    }

    const labels = !hasRailgun
      ? RAILGUN_ROW_UNEQUIPPED
      : (isYamato
        ? RAILGUN_ROW_MAIN_GUN
        : (isRocinante ? RAILGUN_ROW_ROCINANTE : (isNebulon ? RAILGUN_ROW_NEBULON : RAILGUN_ROW_DEFAULT)));
    const railgunRow = document.getElementById('weapon-row-railgun');
    // Only write changed labels: this runs on every 60 Hz HUD tick.
    const setLabel = (id, text, fallbackSel) => {
      const el = document.getElementById(id) ||
        (railgunRow && typeof railgunRow.querySelector === 'function' ? railgunRow.querySelector(fallbackSel) : null);
      if (el && el.textContent !== text) el.textContent = text;
    };
    setLabel('railgun-row-name', labels.name, '.railgun-name, .w-name');
    setLabel('railgun-row-status', labels.status, '.railgun-sub, .w-status');
    setLabel('btn-railgun-charge', labels.button, '.railgun-btn');
  }

  /**
   * Updates weapons HUD elements from latest ship and target snapshot.
   *
   * @param {object} ship - Player's ship snapshot
   * @param {object} [enemyShip] - Opponent's ship snapshot
   */
  updateHUD(ship, enemyShip) {
    if (!ship) return;

    if (enemyShip !== undefined) {
      this._lastEnemyShip = enemyShip;
    }
    this._lastShip = ship;
    const currentEnemyShip = enemyShip || this._lastEnemyShip || null;

    this.latestSnapshot = {
      ...(this.latestSnapshot || {}),
      ships: {
        ...(this.latestSnapshot?.ships || {}),
        [ship.id || ship.team || this.myTeam]: ship,
        ...(currentEnemyShip ? { [currentEnemyShip.id || currentEnemyShip.team || (this.myTeam === 'alpha' ? 'omega' : 'alpha')]: currentEnemyShip } : {}),
      },
    };

    this._updateComboControls(ship);

    // Suppress firing / charging commands and clean up SFX if weapons are not permitted
    if (!this.areWeaponsPermitted(ship)) {
      const wasCharging = this.isChargingRailgun || this.railgunPointerCharging;
      this.isFiringLaser = false;
      this.isPointerFiring = false;
      this.railgunPointerCharging = false;
      this.pendingRailgunAutoFire = false;
      this.isChargingRailgun = false;
      this.sound?.stopRailgunCharge?.(true);

      const battleEnded = Boolean(
        this._isOutcomeOverlayVisible() ||
        this.latestSnapshot?.replayActive ||
        ['gameover', 'game_over', 'restarting', 'lobby'].includes(this.latestSnapshot?.state) ||
        ship.destroyed === true ||
        (typeof ship.hullHp === 'number' && ship.hullHp <= 0)
      );
      if (wasCharging && !battleEnded) {
        this.send({ type: 'weapons_input', stopRailgunCharge: true });
      }
    } else {
      if (this.isFiringLaser && !this.canFireLaser(ship)) {
        this.isFiringLaser = false;
      }
      if ((this.isChargingRailgun || this.railgunPointerCharging) && !this.canChargeRailgun(ship) && !this.canReleaseRailgun(ship)) {
        this.isChargingRailgun = false;
        this.railgunPointerCharging = false;
        this.pendingRailgunAutoFire = false;
        this.sound?.stopRailgunCharge?.(true);
      }
    }

    if (this.viewAutoMode === 'face_enemy') {
      const tracked = this._focusedEnemyId != null
        ? this._getFocusedEnemyForView(ship, currentEnemyShip)
        : currentEnemyShip;
      if (!tracked || this._isEnemyLockLost(ship, tracked)) {
        this._advanceFaceEnemyOnLockLost(ship, currentEnemyShip);
      }
    }

    this._updateManualDeckHUD(ship);

    if (typeof document === 'undefined') {
      const isSensorsOffline = ship.sensorsOnline === false;
      const isEnemyInWarp = currentEnemyShip?.hyperspace?.state === 'jumping';
      if (!isSensorsOffline && !isEnemyInWarp && currentEnemyShip && currentEnemyShip.pos && !currentEnemyShip.destroyed && ship.targetAvailable !== false) {
        this.leadReticle = calculateLeadTarget(ship.pos, ship.vel, currentEnemyShip.pos, currentEnemyShip.vel, LASER_MUZZLE_SPEED);
      } else {
        this.leadReticle = null;
      }
      return;
    }

    const powerMap = ship.powerMap || {};
    const cMap = powerMap.coolantMap ?? powerMap.coolant;
    const weapons = ship.weapons || {};
    const thermal = ship.thermal || {};

    // 1. Enemy Vector Overlay & View Auto-Mode Buttons
    this.updateEnemyVector(ship, currentEnemyShip);
    this._syncViewModeButtons(ship, currentEnemyShip);

    // 2. Calculate Target Lead Reticle (laser speed: LASER_MUZZLE_SPEED m/s)
    const isSensorsOffline = ship.sensorsOnline === false;
    const isEnemyInWarp = currentEnemyShip?.hyperspace?.state === 'jumping';
    if (!isSensorsOffline && !isEnemyInWarp && currentEnemyShip && currentEnemyShip.pos && !currentEnemyShip.destroyed && ship.targetAvailable !== false) {
      this.leadReticle = calculateLeadTarget(
        ship.pos,
        ship.vel,
        currentEnemyShip.pos,
        currentEnemyShip.vel,
        LASER_MUZZLE_SPEED
      );
    } else {
      this.leadReticle = null;
    }

    // 3. Pulse Laser Heat Bar, Status & Offline/Overheat Alerts
    const heat = weapons.heat || 0;
    const maxHeat = weapons.maxHeat || 100;
    const heatPct = Math.min(100, Math.max(0, (heat / maxHeat) * 100));

    const heatBar = document.getElementById('laser-heat-bar');
    if (heatBar) {
      heatBar.style.width = `${heatPct}%`;
      if (weapons.overheated) {
        heatBar.classList.add('overheated');
      } else {
        heatBar.classList.remove('overheated');
      }
    }

    const heatFill = document.getElementById('laser-heat-fill');
    if (heatFill) {
      heatFill.style.width = `${heatPct}%`;
    }

    const {
      hasPower: laserHasPower,
      failed: laserFailed,
      offline: laserOffline,
      unsafe: laserUnsafe,
    } = resolveLaserStatus(weapons, powerMap, cMap, thermal);
    const laserNoPower = !laserHasPower;
    const btnSelectLaser = document.getElementById('btn-select-laser');
    const rowLaser = document.getElementById('weapon-row-laser');
    const heatText = document.getElementById('laser-heat-text');
    const btnLaser = document.getElementById('btn-fire-laser');

    const hasLasers = hasShipLasers(ship);
    if (!hasLasers && this.selectedWeapon === 'laser') {
      this.selectedWeapon = 'railgun';
    }
    if (rowLaser) {
      if (hasLasers) rowLaser.classList?.remove('hidden');
      else rowLaser.classList?.add('hidden');
    }

    if (btnLaser) {
      btnLaser.disabled = !this.canFireLaser(ship);
    }

    if (laserOffline) {
      btnSelectLaser?.classList?.add('alert-flash-red');
      rowLaser?.classList?.add('alert-flash-red');
      rowLaser?.classList?.remove('alert-flash-yellow', 'thermal-unsafe');
      btnSelectLaser?.classList?.remove('thermal-unsafe');
      if (laserFailed) rowLaser?.classList?.add('thermal-failed');
      else rowLaser?.classList?.remove('thermal-failed');
      if (heatText) {
        heatText.textContent = laserFailed ? 'LASER FAILED' : (laserNoPower ? 'LASER NO POWER' : 'LASER OFFLINE');
        heatText.classList.add('text-alert');
      }
    } else {
      btnSelectLaser?.classList?.remove('alert-flash-red');
      rowLaser?.classList?.remove('alert-flash-red', 'thermal-failed');
      if (laserUnsafe) {
        btnSelectLaser?.classList?.add('thermal-unsafe');
        rowLaser?.classList?.add('thermal-unsafe');
      } else {
        btnSelectLaser?.classList?.remove('thermal-unsafe');
        rowLaser?.classList?.remove('thermal-unsafe');
      }
      if (weapons.overheated) {
        if (heatText) {
          heatText.textContent = 'OVERHEATED (REDUCED RATE)';
          heatText.classList.add('text-alert');
        }
        rowLaser?.classList?.add('alert-flash-yellow');
      } else {
        rowLaser?.classList?.remove('alert-flash-yellow');
        if (heatText) {
          heatText.textContent = `HEAT: ${Math.round(heat)} / ${maxHeat}`;
          heatText.classList.remove('text-alert');
        }
      }
    }

    // 3b. Dreadnought, Frigate & Battlestar turret pips, bow-align button and railgun row labels
    this.updateTurretPanel(ship, weapons);
    const hasRailgun = hasShipRailgun(ship);
    if (!hasRailgun && this.selectedWeapon === 'railgun') {
      this.selectedWeapon = hasLasers ? 'laser' : 'torpedo';
    }
    const isYamato = isHull(ship.hullClass, 'yamato'); // ship-specific: Yamato turret pips
    const isFixedBow = Boolean(hasRailgun && (isYamato || hullCap(ship.hullClass, 'weapons.fixedBowRailgun', false) || weapons.mainGun?.fixed));

    // 4. Railgun Charge Bar, Prominent Status, Mechanical Jam & Capacitor Charged Bypass Alerts
    const chargePct = Math.min(100, Math.round((weapons.chargeProgress || 0) * 100));
    const railBar = document.getElementById('railgun-charge-bar');
    if (railBar) {
      railBar.style.width = `${hasRailgun ? chargePct : 0}%`;
    }

    const railFill = document.getElementById('railgun-charge-fill');
    if (railFill) {
      railFill.style.width = `${hasRailgun ? chargePct : 0}%`;
    }

    const railgunHasPower = (powerMap.weapons_railgun ?? 1) > 0;
    const railgunIntact = (weapons.railgunHealth ?? 100) > 0 && (weapons.railgunHardware?.health ?? 100) > 0;
    const railgunJammed = Boolean(weapons.railgunJammed);
    const railgunFailed = Boolean(thermal.railgun?.failed);
    const railgunHealthy = railgunIntact && !railgunJammed && !railgunFailed;
    const railgunCharged = (weapons.chargeProgress ?? 0) >= 1.0;
    const weaponsSystemOffline = ship.weaponsOnline === false;
    const railgunOffline = weaponsSystemOffline || !railgunHealthy || (!railgunHasPower && !railgunCharged);
    const railgunBypass = !railgunOffline && !railgunHasPower && railgunCharged;
    const railgunOverheated = Boolean(weapons.railgunOverheated || thermal.railgun?.overheated);
    const railgunUnsafe = !railgunOffline && getSafeControlFraction(powerMap.weapons_railgun ?? 1, cMap ? (cMap.weapons_railgun ?? 0) : 1).unsafe;

    const btnSelectRailgun = document.getElementById('btn-select-railgun');
    const rowRailgun = document.getElementById('weapon-row-railgun');
    const railgunSlewEl = document.getElementById('railgun-slew-status');
    const railChargeText = document.getElementById('railgun-charge-text');
    const barrelReticle = document.getElementById('railgun-barrel-reticle');
    const reticleStatus = document.getElementById('railgun-reticle-status');
    const btnRailgun = document.getElementById('btn-railgun-charge');

    if (btnRailgun) {
      btnRailgun.disabled = !hasRailgun || (!this.canChargeRailgun(ship) && !this.canReleaseRailgun(ship));
    }

    const barrelAngle = weapons.railgunAngle ?? ship.angle ?? 0;
    const targetAngle = this.aimAngle || this.getGunnerWorldAngle(ship);
    const angleDiff = Math.abs(this.normalizeAngle(barrelAngle - targetAngle));
    const isSlewing = angleDiff > 0.05;

    if (!hasRailgun) {
      btnSelectRailgun?.classList?.add('hidden', 'railgun-unequipped');
      btnSelectRailgun?.classList?.remove('alert-flash-red', 'alert-flash-yellow', 'thermal-unsafe');
      rowRailgun?.classList?.add('railgun-unequipped', 'hidden');
      rowRailgun?.classList?.remove('alert-flash-red', 'railgun-offline', 'alert-flash-yellow', 'railgun-charged', 'thermal-failed', 'thermal-unsafe');
      railBar?.classList?.remove('offline');
      if (railgunSlewEl) {
        railgunSlewEl.textContent = 'UNEQUIPPED';
        setBadgeState(railgunSlewEl, ['status-badge', 'railgun-status-pill'], ['unequipped']);
      }
      if (railChargeText) {
        railChargeText.textContent = 'RAILGUN: UNEQUIPPED';
      }
      if (reticleStatus) {
        reticleStatus.textContent = '';
        reticleStatus.classList?.add('hidden');
        reticleStatus.classList?.remove('alert', 'alert-flash-red', 'warning', 'nominal');
      }
      if (barrelReticle) {
        barrelReticle.classList?.add('hidden');
        barrelReticle.classList?.remove('jammed', 'slewing');
      }
    } else if (railgunOffline) {
      btnSelectRailgun?.classList?.remove('hidden', 'railgun-unequipped');
      rowRailgun?.classList?.remove('railgun-unequipped', 'hidden');
      reticleStatus?.classList?.remove('hidden');
      barrelReticle?.classList?.remove('hidden');
      btnSelectRailgun?.classList?.add('alert-flash-red');
      btnSelectRailgun?.classList?.remove('alert-flash-yellow', 'thermal-unsafe');
      rowRailgun?.classList?.add('alert-flash-red', 'railgun-offline');
      rowRailgun?.classList?.remove('alert-flash-yellow', 'railgun-charged', 'thermal-unsafe');
      if (railgunFailed) rowRailgun?.classList?.add('thermal-failed');
      else rowRailgun?.classList?.remove('thermal-failed');
      railBar?.classList?.add('offline');

      let badgeLabel = 'NO POWER';
      let reticleLabel = 'NO POWER';
      let chargeLabel = 'NO POWER';
      if (railgunFailed) {
        badgeLabel = 'FAILED';
        reticleLabel = 'FAILED';
        chargeLabel = 'FAILED';
      } else if (railgunJammed) {
        badgeLabel = 'JAMMED';
        reticleLabel = 'JAMMED';
        chargeLabel = 'JAMMED';
      } else if (!railgunIntact) {
        badgeLabel = 'OFFLINE';
        reticleLabel = 'DAMAGED';
        chargeLabel = 'OFFLINE';
      } else if (weaponsSystemOffline) {
        badgeLabel = 'OFFLINE';
        reticleLabel = 'OFFLINE';
        chargeLabel = 'OFFLINE';
      }

      if (railgunSlewEl) {
        railgunSlewEl.textContent = badgeLabel;
        setBadgeState(railgunSlewEl, ['status-badge', 'railgun-status-pill'], ['alert', 'danger', 'alert-flash-red']);
      }
      if (railChargeText) {
        railChargeText.textContent = chargeLabel;
      }
      if (reticleStatus) {
        reticleStatus.textContent = reticleLabel;
        setBadgeState(reticleStatus, ['reticle-status-tag'], ['alert', 'alert-flash-red']);
      }
      if (barrelReticle) {
        barrelReticle.classList?.add('jammed');
        barrelReticle.classList?.remove('slewing');
      }
    } else if (railgunBypass) {
      // Capacitor Charged Bypass!
      btnSelectRailgun?.classList?.remove('hidden', 'railgun-unequipped');
      rowRailgun?.classList?.remove('railgun-unequipped', 'hidden');
      reticleStatus?.classList?.remove('hidden');
      barrelReticle?.classList?.remove('hidden');
      btnSelectRailgun?.classList?.add('alert-flash-yellow');
      btnSelectRailgun?.classList?.remove('alert-flash-red', 'thermal-unsafe');
      rowRailgun?.classList?.add('alert-flash-yellow', 'railgun-charged');
      rowRailgun?.classList?.remove('alert-flash-red', 'railgun-offline', 'thermal-failed', 'thermal-unsafe');
      railBar?.classList?.remove('offline');

      if (railgunSlewEl) {
        railgunSlewEl.textContent = 'CHARGED (NO PWR)';
        setBadgeState(railgunSlewEl, ['status-badge', 'railgun-status-pill'], ['warning', 'alert-flash-yellow']);
      }
      if (railChargeText) {
        railChargeText.textContent = '100% CHARGED';
      }
      if (reticleStatus) {
        reticleStatus.textContent = 'CHARGED (NO PWR)';
        setBadgeState(reticleStatus, ['reticle-status-tag'], ['warning', 'alert-flash-yellow']);
      }
      if (barrelReticle) {
        barrelReticle.classList?.remove('jammed');
        if (!isFixedBow && isSlewing) barrelReticle.classList?.add('slewing');
        else barrelReticle.classList?.remove('slewing');
      }
    } else {
      btnSelectRailgun?.classList?.remove('hidden', 'railgun-unequipped', 'alert-flash-red', 'alert-flash-yellow');
      rowRailgun?.classList?.remove('railgun-unequipped', 'hidden', 'alert-flash-red', 'railgun-offline', 'thermal-failed');
      reticleStatus?.classList?.remove('hidden');
      barrelReticle?.classList?.remove('hidden');
      railBar?.classList?.remove('offline');
      if (railgunUnsafe) {
        btnSelectRailgun?.classList?.add('thermal-unsafe');
        rowRailgun?.classList?.add('thermal-unsafe');
      } else {
        btnSelectRailgun?.classList?.remove('thermal-unsafe');
        rowRailgun?.classList?.remove('thermal-unsafe');
      }
      if (railgunOverheated) rowRailgun?.classList?.add('alert-flash-yellow');
      else rowRailgun?.classList?.remove('alert-flash-yellow');
      if (railgunCharged) rowRailgun?.classList?.add('railgun-charged');
      else rowRailgun?.classList?.remove('railgun-charged');

      if (railChargeText) {
        if (railgunCharged) railChargeText.textContent = '100% READY';
        else if (weapons.charging) railChargeText.textContent = `CHARGING ${chargePct}%`;
        else if ((weapons.railgunCooldown ?? 0) > 0) railChargeText.textContent = `COOL ${weapons.railgunCooldown.toFixed(1)}s`;
        else railChargeText.textContent = `STANDBY ${chargePct}%`;
      }

      if (isFixedBow) {
        // Fixed bow gun (Dreadnought Main Gun / Corvette Railgun): no traverse, so show bore alignment.
        if (railgunSlewEl) {
          railgunSlewEl.textContent = 'FIXED';
          setBadgeState(railgunSlewEl, ['status-badge', 'railgun-status-pill'], [railgunOverheated ? 'warning' : 'nominal']);
        }
        if (barrelReticle) {
          barrelReticle.classList?.remove('slewing', 'jammed');
        }
        if (reticleStatus) {
          const inCone = Boolean(weapons.mainGun?.inCone);
          reticleStatus.textContent = Number.isFinite(weapons.mainGun?.alignErr)
            ? `${(weapons.mainGun.alignErr * 180 / Math.PI).toFixed(1)}°`
            : '--.-°';
          setBadgeState(reticleStatus, ['reticle-status-tag'], [inCone ? 'nominal' : 'warning']);
        }
      } else {
        if (railgunSlewEl) {
          railgunSlewEl.textContent = isSlewing ? 'SLEWING' : 'ALIGNED';
          setBadgeState(railgunSlewEl, ['status-badge', 'railgun-status-pill'], [isSlewing || railgunOverheated ? 'warning' : 'nominal']);
        }
        if (barrelReticle) {
          if (isSlewing) barrelReticle.classList?.add('slewing');
          else barrelReticle.classList?.remove('slewing');
          barrelReticle.classList?.remove('jammed');
        }
        if (reticleStatus) {
          reticleStatus.textContent = isSlewing ? 'SLEWING' : 'READY';
          setBadgeState(reticleStatus, ['reticle-status-tag'], [isSlewing ? 'warning' : 'nominal']);
        }
      }
    }

    // 5. View Stabilizer / Free-Look Status & Alerts
    const stabEl = document.getElementById('stabilizer-status');
    const sHealth = weapons.stabilizerHealth ?? 100;
    const sPowered = weapons.stabilizerPowered ?? true;
    const sasOffline = sPowered === false || sHealth <= 0;
    const lookPanel = document.getElementById('weapons-look-panel');

    if (lookPanel) {
      if (sasOffline) {
        lookPanel.classList.add('alert-flash-red');
        lookPanel.classList.remove('alert-flash-yellow');
      } else if (ship.thermal?.sas?.overheated) {
        lookPanel.classList.remove('alert-flash-red');
        lookPanel.classList.add('alert-flash-yellow');
      } else {
        lookPanel.classList.remove('alert-flash-red', 'alert-flash-yellow');
      }
    }

    if (stabEl) {
      if (sHealth <= 0) {
        stabEl.textContent = 'STABILIZER OFFLINE';
        stabEl.className = 'status-badge alert';
      } else if (!sPowered) {
        stabEl.textContent = 'STABILIZER UNPOWERED';
        stabEl.className = 'status-badge alert';
      } else if (sHealth < 100) {
        stabEl.textContent = `STABILIZER ${Math.round(sHealth)}%`;
        stabEl.className = 'status-badge warning';
      } else {
        stabEl.textContent = 'STABILIZER 100%';
        stabEl.className = 'status-badge nominal';
      }
    }

    // 6. Torpedo Magazine Rack & Alerts
    const torpFailed = Boolean(thermal.torpedo?.failed);
    const torpOffline = (powerMap.weapons_torpedo ?? 1) <= 0 || (weapons.torpedoHealth ?? 100) <= 0 || torpFailed;
    const torpUnsafe = !torpOffline && getSafeControlFraction(powerMap.weapons_torpedo ?? 1, cMap ? (cMap.weapons_torpedo ?? 0) : 1).unsafe;
    const btnSelectTorp = document.getElementById('btn-select-torpedo');
    const rowTorp = document.getElementById('weapon-row-torpedo');

    if (torpOffline) {
      btnSelectTorp?.classList?.add('alert-flash-red');
      btnSelectTorp?.classList?.remove('thermal-unsafe');
      rowTorp?.classList?.add('alert-flash-red');
      rowTorp?.classList?.remove('alert-flash-yellow', 'thermal-unsafe');
      if (torpFailed) rowTorp?.classList?.add('thermal-failed');
      else rowTorp?.classList?.remove('thermal-failed');
    } else {
      btnSelectTorp?.classList?.remove('alert-flash-red');
      rowTorp?.classList?.remove('alert-flash-red', 'thermal-failed');
      if (torpUnsafe) {
        btnSelectTorp?.classList?.add('thermal-unsafe');
        rowTorp?.classList?.add('thermal-unsafe');
      } else {
        btnSelectTorp?.classList?.remove('thermal-unsafe');
        rowTorp?.classList?.remove('thermal-unsafe');
      }
      if (weapons.torpedoOverheated || thermal.torpedo?.overheated) {
        rowTorp?.classList?.add('alert-flash-yellow');
      } else {
        rowTorp?.classList?.remove('alert-flash-yellow');
      }
    }

    const mag = weapons.magazine ?? 0;
    const maxMag = weapons.maxMagazine ?? 8;

    const torpCountEl = document.getElementById('torpedo-count');
    if (torpCountEl) {
      torpCountEl.textContent = String(mag);
    }

    const hasTorpedoCone = getShipTorpedoConeHalfAngle(ship) > 0;
    const torpText = document.getElementById('torpedo-count-text');
    if (torpText) {
      torpText.textContent = hasTorpedoCone
        ? `MAGAZINE: ${mag} / ${maxMag} · FWD ±45° CONE`
        : `MAGAZINE: ${mag} / ${maxMag}`;
    }

    const rackDisplay = document.getElementById('torpedo-rack-display');
    if (rackDisplay && rackDisplay.childElementCount !== maxMag) {
      rackDisplay.innerHTML = '';
      for (let i = 0; i < maxMag; i++) {
        const pip = document.createElement('div');
        pip.className = `torp-pip ${i < mag ? 'loaded' : 'empty'}`;
        rackDisplay.appendChild(pip);
      }
    } else if (rackDisplay) {
      const pips = rackDisplay.children;
      for (let i = 0; i < pips.length; i++) {
        if (i < mag) {
          pips[i].className = 'torp-pip loaded';
        } else {
          pips[i].className = 'torp-pip empty';
        }
      }
    }

    const btnTorp = document.getElementById('btn-launch-torp') || document.getElementById('btn-launch-torpedo');
    if (btnTorp) {
      btnTorp.disabled = !this.canLaunchTorpedo(ship);
    }
    const btnLaunchTorp = document.getElementById('btn-launch-torp');
    if (btnLaunchTorp && btnLaunchTorp !== btnTorp) {
      btnLaunchTorp.disabled = !this.canLaunchTorpedo(ship);
    }
    const btnLaunchTorpedo = document.getElementById('btn-launch-torpedo');
    if (btnLaunchTorpedo && btnLaunchTorpedo !== btnTorp) {
      btnLaunchTorpedo.disabled = !this.canLaunchTorpedo(ship);
    }

    // 7. Flak Power / Coolant / Health / Cooldown Status
    const btnSelectFlak = document.getElementById('btn-select-flak');
    const rowFlak = document.getElementById('weapon-row-flak');
    const flakStatusTextEl = document.getElementById('flak-status-text');
    const btnFlak = document.getElementById('btn-fire-flak');
    const flakCdEl = document.getElementById('flak-cooldown');
    const flakSides = weapons.flakSides;
    const flakCMap = powerMap.coolantMap ?? powerMap.coolant;
    const {
      hasDualFlakSides,
      cooldown: flakCd,
      power: flakPower,
      coolant: flakCoolant,
      health: flakHealth,
      destroyed: flakDestroyed,
      unpowered: flakUnpowered,
      failed: flakFailed,
      overheated: flakOverheated,
      offline: flakOffline,
      unsafe: flakUnsafe,
      effectiveness: flakEff,
    } = resolveFlakStatus(ship, weapons, powerMap, flakCMap, thermal);
    const flakRadius = Math.round(weapons.flakBurstRadius || (FLAK_BURST_RADIUS * flakEff));

    // Hulls without flak (NX-01) hide the whole flak row and never flash a flak alert.
    const shipHasFlak = hasShipFlak(ship);
    this._setClass(rowFlak, 'hidden', !shipHasFlak);
    this._setClass(btnSelectFlak, 'hidden', !shipHasFlak);
    this._setClass(btnFlak, 'hidden', !shipHasFlak);
    if (shipHasFlak && flakOffline) {
      btnSelectFlak?.classList?.add('alert-flash-red');
      btnSelectFlak?.classList?.remove('alert-flash-yellow', 'thermal-unsafe');
      rowFlak?.classList?.add('alert-flash-red');
      rowFlak?.classList?.remove('alert-flash-yellow', 'thermal-unsafe');
      if (flakFailed) rowFlak?.classList?.add('thermal-failed');
      else rowFlak?.classList?.remove('thermal-failed');
    } else {
      btnSelectFlak?.classList?.remove('alert-flash-red');
      rowFlak?.classList?.remove('alert-flash-red', 'thermal-failed');
      if (flakUnsafe) {
        btnSelectFlak?.classList?.add('thermal-unsafe');
        rowFlak?.classList?.add('thermal-unsafe');
      } else {
        btnSelectFlak?.classList?.remove('thermal-unsafe');
        rowFlak?.classList?.remove('thermal-unsafe');
      }
      if (flakHealth < 100 || flakOverheated) {
        btnSelectFlak?.classList?.add('alert-flash-yellow');
        rowFlak?.classList?.add('alert-flash-yellow');
      } else {
        btnSelectFlak?.classList?.remove('alert-flash-yellow');
        rowFlak?.classList?.remove('alert-flash-yellow');
      }
    }

    if (flakStatusTextEl) {
      if (flakDestroyed) {
        flakStatusTextEl.textContent = 'DESTROYED (0%)';
      } else if (flakFailed) {
        flakStatusTextEl.textContent = 'FAILED';
      } else if (flakUnpowered) {
        flakStatusTextEl.textContent = 'NO POWER';
      } else if (flakOffline) {
        flakStatusTextEl.textContent = 'OFFLINE';
      } else {
        flakStatusTextEl.textContent = `${flakRadius}m · ${Math.round(flakEff * 100)}% EFF (HP ${Math.round(flakHealth)}%)${flakUnsafe ? ' · UNSAFE' : ''}`;
      }
    }

    if (btnFlak) {
      btnFlak.disabled = !this.canFireFlak(ship);
      if (flakFailed) {
        btnFlak.textContent = 'FLAK FAILED';
      } else if (ship.weaponsOnline === false || flakDestroyed || weapons.flakOnline === false) {
        btnFlak.textContent = 'FLAK OFFLINE';
      } else if (flakUnpowered) {
        btnFlak.textContent = 'FLAK NO POWER';
      } else if (flakCd > 0) {
        btnFlak.textContent = `FLAK RECHARGE (${flakCd.toFixed(1)}s)`;
      } else {
        btnFlak.textContent = 'DETONATE FLAK BURST';
      }
    }

    if (flakCdEl) {
      if (hasDualFlakSides && !flakOffline) {
        const formatSide = (prefix, s, key) => {
          const sidePow = s?.power ?? powerMap[key] ?? (s?.online ? 1 : 0);
          if (!s || s.failed) return `${prefix}:FAIL`;
          if ((s.health ?? 100) <= 0 || sidePow <= 0 || s.online === false) return `${prefix}:OFF`;
          if ((s.cooldown ?? 0) > 0) return `${prefix}:${s.cooldown.toFixed(1)}s`;
          return `${prefix}:RDY`;
        };
        flakCdEl.textContent = `${formatSide('P', flakSides.port, 'weapons_flak_port')} ${formatSide('S', flakSides.starboard, 'weapons_flak_starboard')}`;
      } else if (flakFailed) {
        flakCdEl.textContent = 'FAILED';
      } else if (ship.weaponsOnline === false || flakDestroyed || weapons.flakOnline === false) {
        flakCdEl.textContent = 'OFFLINE';
      } else if (flakUnpowered) {
        flakCdEl.textContent = 'NO POWER';
      } else if (flakCd > 0) {
        flakCdEl.textContent = `RECHARGE ${flakCd.toFixed(1)}s`;
      } else if (flakUnsafe) {
        flakCdEl.textContent = 'READY (UNSAFE)';
      } else {
        flakCdEl.textContent = 'READY';
      }
      flakCdEl.classList?.remove('hidden');
    }

    // 7b. Sync authoritative active fire orders & railgun charge audio cleanup
    const serverCharging = Boolean(weapons.charging);
    if (this._prevServerCharging && !serverCharging && !this.railgunPointerCharging) {
      this.isChargingRailgun = false;
      this.sound?.stopRailgunCharge?.();
    }
    this._prevServerCharging = serverCharging;

    if (weapons.activeOrders) {
      const srvFlak = Array.isArray(weapons.activeOrders.flakTargets) ? weapons.activeOrders.flakTargets : null;
      if (srvFlak && this._flakOrderPending) {
        for (const [id, armed] of this._flakOrderPending.entries()) {
          const has = srvFlak.includes(id);
          if ((armed && has) || (!armed && !has)) {
            this._flakOrderPending.delete(id);
          }
        }
      }
      this._activeOrdersCache = {
        laserTarget: weapons.activeOrders.laserTarget ? { ...weapons.activeOrders.laserTarget } : null,
        railgunTarget: weapons.activeOrders.railgunTarget ? { ...weapons.activeOrders.railgunTarget } : null,
        flakTargets: srvFlak ? [...srvFlak] : [...(this._activeOrdersCache?.flakTargets || [])],
      };
    }
    this._updateActiveOrdersHUD(ship);
    this._refreshOpenTargetBoxInPlace(ship);

    // 8. Enemy vessel status diagram and damaged-systems list
    this.updateEnemyDiagram(currentEnemyShip, ship);
  }

  /**
   * Returns current active laser, railgun, and flak target orders from ship snapshot merged with local cache.
   *
   * @param {object|null} [ship=this._lastShip]
   * @returns {{ laserTarget: object|null, railgunTarget: object|null, flakTargets: Array<string> }}
   */
  _getActiveOrders(ship = this._lastShip) {
    const srv = ship?.weapons?.activeOrders;
    const cache = this._activeOrdersCache || { laserTarget: null, railgunTarget: null, flakTargets: [] };
    const srvFlak = Array.isArray(srv?.flakTargets) ? srv.flakTargets : [];
    const cacheFlak = Array.isArray(cache.flakTargets) ? cache.flakTargets : [];
    const mergedSet = new Set([...srvFlak, ...cacheFlak]);
    if (this._flakOrderPending) {
      for (const [id, armed] of this._flakOrderPending.entries()) {
        if (armed) mergedSet.add(id);
        else mergedSet.delete(id);
      }
    }
    const flakTargets = Array.from(mergedSet);
    if (srv) {
      return {
        ...srv,
        flakTargets,
      };
    }
    return {
      ...cache,
      flakTargets,
    };
  }

  /**
   * Returns true if targetKey currently has an active laser, railgun, or flak order.
   *
   * @param {string} targetKey
   * @param {object|null} [ship=this._lastShip]
   * @returns {boolean}
   */
  _isTargetInActiveOrders(targetKey, ship = this._lastShip) {
    const orders = this._getActiveOrders(ship);
    const lKey = orders?.laserTarget
      ? makeTargetKey(orders.laserTarget.type || orders.laserTarget.targetType, orders.laserTarget.id || orders.laserTarget.targetId)
      : null;
    const rKey = orders?.railgunTarget
      ? makeTargetKey(orders.railgunTarget.type || orders.railgunTarget.targetType, orders.railgunTarget.id || orders.railgunTarget.targetId)
      : null;
    if (targetKey === lKey || targetKey === rKey) return true;
    if (Array.isArray(orders?.flakTargets) && typeof targetKey === 'string' && targetKey.startsWith('torpedo:')) {
      const tId = targetKey.slice('torpedo:'.length);
      return orders.flakTargets.includes(tId);
    }
    return false;
  }

  /**
   * Returns currently selected tracked target if still active.
   *
   * @returns {object|null}
   */
  _getSelectedTarget() {
    if (!this.selectedTargetKey) return null;
    const view = this.openTargetBoxes.get(this.selectedTargetKey);
    if (!view || view.closing) return null;
    return this.trackedTargets.get(this.selectedTargetKey) || null;
  }

  /**
   * True when `key` has a pinned box that is not mid-disappear.
   *
   * @param {string} key
   * @returns {boolean}
   */
  _isBoxOpen(key) {
    const view = this.openTargetBoxes.get(key);
    return Boolean(view && !view.closing);
  }

  /**
   * Opens (or just selects, if already open) the pinned option box of a tracked target.
   * Boxes never follow their target: a new box is placed once by the layout module.
   *
   * @param {string|null} key
   * @returns {object|null} the tracked target, or null if it is not tracked
   */
  selectTarget(key) {
    const target = key ? this.trackedTargets.get(key) : null;
    if (!target) return null;
    this._targetingOverlayCleared = false;

    let view = this.openTargetBoxes.get(key);
    if (view && view.closing) {
      this._removeBoxView(view);
      view = null;
    }
    if (!view) {
      view = this._createTargetBoxView(target, this._lastShip);
      this._syncBoxView(view, target, this._lastShip);
      this._placeNewBox(view, target);
    }
    this._setSelectedBox(key);
    this._syncBoxView(view, target, this._lastShip);
    if (target.type === 'enemy' || target.type === 'ship') {
      this._lastDesignatedTargetId = target.id;
      this.send?.({ type: 'weapons_input', designatedTargetId: target.id });
    }
    return target;
  }

  /**
   * Marks `key` as the selected box (keyboard target) and updates the highlight class.
   *
   * @param {string|null} key
   */
  _setSelectedBox(key) {
    this.selectedTargetKey = key;
    for (const view of this.openTargetBoxes.values()) {
      const on = !view.closing && view.key === key;
      if (view.el?.classList) {
        if (on) view.el.classList.add('is-selected-box');
        else view.el.classList.remove('is-selected-box');
      }
    }
  }

  /**
   * Manually closes the selected pinned box (Escape). Active fire orders are untouched.
   */
  clearSelectedTarget() {
    if (this.selectedTargetKey) this.closeTargetBox(this.selectedTargetKey);
    this.selectedTargetKey = null;
  }

  /**
   * Manually closes one pinned box immediately (no flash) without cancelling fire orders.
   *
   * @param {string} key
   */
  closeTargetBox(key) {
    const view = this.openTargetBoxes.get(key);
    if (!view) return;
    const targetId = view.target?.id;
    const isHostile = view.target?.type === 'enemy' || view.target?.type === 'ship';
    this._removeBoxView(view);
    this._runBoxRearrangement();
    if (isHostile && targetId && (this._lastDesignatedTargetId === targetId || this._lastShip?.designatedTargetId === targetId)) {
      this._lastDesignatedTargetId = null;
      this.send?.({ type: 'weapons_input', designatedTargetId: null });
    }
  }

  /**
   * Removes every pinned box immediately (overlay cleared).
   */
  _removeAllTargetBoxes() {
    for (const view of Array.from(this.openTargetBoxes.values())) {
      this._removeBoxView(view);
    }
    this.openTargetBoxes.clear();
    this.selectedTargetKey = null;
    this._boxRearrangePending = false;
    this._boxCfgCache = null;
    this._boxLayoutSize = null;
  }

  /**
   * Clears all tracked pentagons, target box UI, and canvas overlay.
   */
  clearTargetingOverlay() {
    // Sensor memory is per live view: a stale cover timer must not survive drydock, replay, etc.
    this._occlusionTimers?.clear();
    this._wormholeDebrisKeys?.clear();
    if (
      this._targetingOverlayCleared &&
      !this._markersDrawn &&
      this.trackedTargets.size === 0 &&
      this.selectedTargetKey === null &&
      this.openTargetBoxes.size === 0
    ) {
      return;
    }
    this.trackedTargets.clear();
    this._removeAllTargetBoxes();
    if (typeof document !== 'undefined') {
      const canvas = document.getElementById('weapons-target-canvas');
      if (canvas && typeof canvas.getContext === 'function') {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform?.(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, canvas.width || 1280, canvas.height || 720);
        }
      }
    }
    this._targetingOverlayCleared = true;
    this._markersDrawn = false;
  }

  /**
   * Hit-tests tracked target pentagons against viewport client coordinates.
   * Priority tie-breaker: torpedo > enemy > derelict > fragment > asteroid.
   *
   * @param {number} clientX
   * @param {number} clientY
   * @returns {object|null}
   */
  hitTestTarget(clientX, clientY) {
    let left = 0;
    let top = 0;
    if (typeof document !== 'undefined') {
      const refEl = document.getElementById('weapons-target-canvas') || document.getElementById('space-canvas');
      if (refEl && typeof refEl.getBoundingClientRect === 'function') {
        const r = refEl.getBoundingClientRect();
        left = r.left || 0;
        top = r.top || 0;
      }
    }
    const x = clientX - left;
    const y = clientY - top;

    const PRIORITY = { torpedo: 5, enemy: 4, derelict: 3, fragment: 2, asteroid: 1 };
    let best = null;
    let bestPri = -1;
    let bestDist = Infinity;

    for (const target of this.trackedTargets.values()) {
      if ((target.offscreenGrace || 0) > 0) continue;
      const hitR = Math.max((target.pentagonRadius || 24) + 12, 36);
      const dist = Math.hypot(x - target.screenX, y - target.screenY);
      if (dist <= hitR) {
        const pri = PRIORITY[target.type] || 0;
        if (pri > bestPri || (pri === bestPri && dist < bestDist)) {
          best = target;
          bestPri = pri;
          bestDist = dist;
        }
      }
    }

    return best;
  }

  /**
   * Handles a non-drag click or tap on the viewport: opens or selects the pinned box of the
   * tapped target pentagon. Empty-space taps do nothing.
   *
   * @param {number} clientX
   * @param {number} clientY
   * @returns {object|null} selected target or null
   */
  handleCanvasTap(clientX, clientY) {
    if (!this.canHandleInput()) return null;
    if (this.manualMode) {
      // Manual mode: no target hit-testing; a tap places the laser crosshair.
      this.placeManualCrosshairFromScreen(clientX, clientY);
      return null;
    }
    const hit = this.hitTestTarget(clientX, clientY);
    if (hit && hit.type === 'torpedo') {
      // Enemy torpedo triangles never open the option box: a tap aims and fires
      // point-defense flak directly. Any box already open stays as it is.
      this.fireFlakAtTorpedo(hit);
      return hit;
    }
    if (hit) {
      this.selectTarget(hit.key);
      this.sound?.playConduitClick?.();
      this.updateTargetingOverlay(0, this._lastOverlaySnapshot || this.latestSnapshot);
      return hit;
    }
    // Tapping empty space keeps every pinned box open and leaves the selection alone.
    return null;
  }

  /**
   * Toggles or queues point-defense auto-flak targeting on an incoming enemy torpedo.
   * Allowed whenever weapons are permitted, regardless of range or flak cooldown:
   * if already armed, cancels the order; if ready and in range, detonates immediately
   * while arming; otherwise queues the flak order so the server fires on approach/cooldown.
   *
   * @param {object} target - tracked torpedo target
   * @returns {boolean} true if the flak command was sent
   */
  fireFlakAtTorpedo(target) {
    if (!target || target.type !== 'torpedo') return false;
    if (!this.canHandleInput() || !this.areWeaponsPermitted()) return false;
    const myShip = this._lastShip;
    if (!this._activeOrdersCache) {
      this._activeOrdersCache = { laserTarget: null, railgunTarget: null, flakTargets: [] };
    }
    if (!Array.isArray(this._activeOrdersCache.flakTargets)) {
      this._activeOrdersCache.flakTargets = [];
    }

    const orders = this._getActiveOrders(myShip);
    const armedList = Array.isArray(orders?.flakTargets) ? orders.flakTargets : [];
    const alreadyArmed = armedList.includes(target.id);

    if (alreadyArmed) {
      this._activeOrdersCache.flakTargets = this._activeOrdersCache.flakTargets.filter((id) => id !== target.id);
      this._flakOrderPending?.set(target.id, false);
      this.send({
        type: 'weapons_input',
        flakOrder: { targetId: target.id, cancel: true },
      });
      this._updateActiveOrdersHUD(myShip);
      return true;
    }

    if (!this._activeOrdersCache.flakTargets.includes(target.id)) {
      this._activeOrdersCache.flakTargets.push(target.id);
    }
    this._flakOrderPending?.set(target.id, true);

    const burst = myShip?.weapons?.flakBurstRadius ?? FLAK_BURST_RADIUS;
    if (this.canFireFlak(myShip) && getFlakRangeState(target.distance, 'torpedo', burst).inRange) {
      // Flak is an instant burst, so aim straight at the torpedo (no lead).
      const dx = (target.pos?.x ?? 0) - (myShip?.pos?.x ?? 0);
      const dy = (target.pos?.y ?? 0) - (myShip?.pos?.y ?? 0);
      const dz = (target.pos?.z ?? 0) - (myShip?.pos?.z ?? 0);
      const aim = {
        aimAngle: Math.atan2(dy, dx),
        aimPitch: Math.max(-MAX_AIM_PITCH_RAD, Math.min(MAX_AIM_PITCH_RAD, Math.atan2(dz, Math.max(1e-5, Math.hypot(dx, dy))))),
      };
      this.aimAngle = aim.aimAngle;
      this.aimPitch = aim.aimPitch;
      this.send({
        type: 'weapons_input',
        fireFlak: true,
        flakOrder: { targetId: target.id },
        targetType: 'torpedo',
        targetId: target.id,
        aimAngle: aim.aimAngle,
        aimPitch: aim.aimPitch,
      });
    } else {
      this.send({
        type: 'weapons_input',
        flakOrder: { targetId: target.id },
      });
    }

    this._updateActiveOrdersHUD(myShip);
    return true;
  }

  /**
   * Cancels a single weapon fire order ('laser', 'railgun', or 'flak').
   *
   * @param {'laser'|'railgun'|'flak'} weapon
   * @param {string|null} [targetId=null]
   */
  cancelWeaponOrder(weapon, targetId = null) {
    if (weapon === 'laser') {
      if (this._activeOrdersCache) this._activeOrdersCache.laserTarget = null;
      this.isFiringLaser = false;
      this.send({ type: 'weapons_input', laserOrder: null, fireLaser: false });
    } else if (weapon === 'railgun') {
      if (this._activeOrdersCache) this._activeOrdersCache.railgunTarget = null;
      this.isChargingRailgun = false;
      this.sound?.stopRailgunCharge?.(true);
      this.send({ type: 'weapons_input', railgunOrder: null, stopRailgunCharge: true });
    } else if (weapon === 'flak') {
      if (!this._activeOrdersCache) {
        this._activeOrdersCache = { laserTarget: null, railgunTarget: null, flakTargets: [] };
      }
      if (targetId != null) {
        this._activeOrdersCache.flakTargets = (this._activeOrdersCache.flakTargets || []).filter((id) => id !== targetId);
        this._flakOrderPending?.set(targetId, false);
      } else {
        const current = this._getActiveOrders(this._lastShip)?.flakTargets || [];
        for (const id of current) this._flakOrderPending?.set(id, false);
        this._activeOrdersCache.flakTargets = [];
      }
      this.send({ type: 'weapons_input', flakOrder: targetId ? { targetId, cancel: true } : null });
    }
    this._updateActiveOrdersHUD(this._lastShip);
    this._refreshOpenTargetBoxInPlace(this._lastShip);
  }

  /**
   * Cancels all active tracked fire orders.
   */
  cancelAllOrders({ preserveManualCharge = false } = {}) {
    // Entering manual mode keeps an in-progress (manual) railgun charge: the server's
    // `railgunOrder: null` / `stopRailgunCharge` would dump it, so they are only sent when a
    // railgun ORDER was actually active.
    const railgunOrderWasActive = this._hasActiveOrder('railgun');
    const keepCharge = Boolean(preserveManualCharge) && !railgunOrderWasActive;
    const existingFlak = this._getActiveOrders(this._lastShip)?.flakTargets || [];
    this._activeOrdersCache = { laserTarget: null, railgunTarget: null, flakTargets: [] };
    this._flakOrderPending = new Map();
    for (const id of existingFlak) this._flakOrderPending.set(id, false);
    // A held Space / laser button is stopped too (fireLaser: false); manual fire restarts it.
    this.isFiringLaser = false;
    if (!keepCharge) {
      this.isChargingRailgun = false;
      this.sound?.stopRailgunCharge?.(true);
    }
    this.send({
      type: 'weapons_input',
      laserOrder: null,
      fireLaser: false,
      ...(keepCharge ? {} : { railgunOrder: null, stopRailgunCharge: true }),
      flakOrder: null,
    });
    this._updateActiveOrdersHUD(this._lastShip);
    this._refreshOpenTargetBoxInPlace(this._lastShip);
  }

  /**
   * Issues or toggles an attack order for `weapon` against `target`.
   * Rejects disallowed weapon-target combinations and Red (out-of-range) weapons.
   *
   * @param {object} target
   * @param {'laser'|'railgun'|'torpedo'|'flak'} weapon
   * @returns {boolean} true if command sent
   */
  orderWeaponOnTarget(target, weapon) {
    if (!this.canHandleInput() || !this.areWeaponsPermitted()) return false;
    if (!target || !target.acquired) return false;
    const myShip = this._lastShip;
    if (!isWeaponAllowedForTarget(weapon, target.type, myShip)) return false;

    const orders = this._getActiveOrders(myShip);
    const lKey = orders?.laserTarget
      ? makeTargetKey(orders.laserTarget.type || orders.laserTarget.targetType, orders.laserTarget.id || orders.laserTarget.targetId)
      : null;
    const rKey = orders?.railgunTarget
      ? makeTargetKey(orders.railgunTarget.type || orders.railgunTarget.targetType, orders.railgunTarget.id || orders.railgunTarget.targetId)
      : null;
    const isLaserActiveOnTarget = lKey === target.key;
    const isRailgunActiveOnTarget = rKey === target.key;

    if (weapon === 'laser' && isLaserActiveOnTarget) {
      this.cancelWeaponOrder('laser');
      return true;
    }
    if (weapon === 'railgun' && isRailgunActiveOnTarget) {
      this.cancelWeaponOrder('railgun');
      return true;
    }

    const rangeState = getWeaponRangeState(weapon, target.distance, target.type, myShip);
    if (!rangeState.inRange) {
      return false;
    }

    if (weapon === 'laser') {
      if (!this.canFireLaser(myShip)) return false;
      const lead = computeTargetLeadAim(myShip?.pos, myShip?.vel, target.pos, target.vel, LASER_MUZZLE_SPEED, false);
      this.aimAngle = lead.aimAngle;
      this.aimPitch = lead.aimPitch;
      this.isFiringLaser = true;
      this._activeOrdersCache.laserTarget = { type: target.type, id: target.id };
      this.send({
        type: 'weapons_input',
        laserOrder: { targetType: target.type, targetId: target.id },
        fireLaser: true,
        aimAngle: lead.aimAngle,
        aimPitch: lead.aimPitch,
      });
      this._updateActiveOrdersHUD(myShip);
      this._refreshOpenTargetBoxInPlace(myShip);
      return true;
    }

    if (weapon === 'railgun') {
      if (!this.canChargeRailgun(myShip) && !this.canReleaseRailgun(myShip)) return false;
      const lead = computeTargetLeadAim(myShip?.pos, myShip?.vel, target.pos, target.vel, 900, true);
      this.aimAngle = lead.aimAngle;
      this.aimPitch = lead.aimPitch;
      this._activeOrdersCache.railgunTarget = { type: target.type, id: target.id };
      if ((myShip?.weapons?.chargeProgress ?? 0) < 1.0) {
        this.isChargingRailgun = true;
        const isWaveMotion = Boolean(
          hullCap(myShip?.hullClass, 'weapons.isWaveMotionGun', false) ||
          myShip?.weapons?.mainGun?.waveMotion === true ||
          myShip?.weapons?.mainGun?.isWaveMotionGun === true
        );
        if (!isWaveMotion) {
          this.sound?.playRailgunCharge?.();
        }
      }
      this.send({
        type: 'weapons_input',
        railgunOrder: { targetType: target.type, targetId: target.id },
        aimAngle: lead.aimAngle,
        aimPitch: lead.aimPitch,
      });
      this._updateActiveOrdersHUD(myShip);
      this._refreshOpenTargetBoxInPlace(myShip);
      return true;
    }

    if (weapon === 'torpedo') {
      if (!this.canLaunchTorpedo(myShip, target.pos)) return false;
      const torpSpeed = isHull(myShip?.hullClass, 'galactica') // ship-specific: Galactica torpedo speed
        ? 150 * GALACTICA_TORPEDO_SPEED_MULT
        : (isHull(myShip?.hullClass, 'nx01') ? 150 * NX01_TORPEDO_SPEED_MULT : 150); // ship-specific: NX-01 torpedo speed
      const lead = computeTargetLeadAim(myShip?.pos, myShip?.vel, target.pos, target.vel, torpSpeed, true);
      this.aimAngle = lead.aimAngle;
      this.aimPitch = lead.aimPitch;
      this.send({
        type: 'weapons_input',
        launchTorpedo: true,
        targetType: target.type,
        targetId: target.id,
        aimAngle: lead.aimAngle,
        aimPitch: lead.aimPitch,
      });
      return true;
    }

    if (weapon === 'flak') {
      if (!this.canFireFlak(myShip)) return false;
      const hasFlakCapability = Boolean(
        myShip?.weapons?.pdcMounts ||
        Array.isArray(myShip?.weapons?.pdcs) ||
        myShip?.weapons?.flakSides
      );
      if (hasFlakCapability) {
        const flakArc = checkFlakBearing(myShip, target.pos);
        if (flakArc.hasArc && !flakArc.inArc) return false;
      }
      this.send({
        type: 'weapons_input',
        fireFlak: true,
        targetType: target.type,
        targetId: target.id,
      });
      return true;
    }

    return false;
  }

  /**
   * Advances viewport target acquisition, pentagon projection, target box layout,
   * and 2D pentagon overlay canvas rendering. Called right after `renderer.render(...)`.
   *
   * @param {number} [dt=0.016]
   * @param {object} [snapshot=this.latestSnapshot]
   */
  updateTargetingOverlay(dt = 0.016, snapshot = this._lastOverlaySnapshot || this.latestSnapshot) {
    if (snapshot) this._lastOverlaySnapshot = snapshot;
    const snap = snapshot || this._lastOverlaySnapshot || this.latestSnapshot;
    const lobbyEl = typeof document !== 'undefined' ? document.getElementById('lobby-overlay') : null;
    const lobbyOpen = Boolean(lobbyEl && (lobbyEl.classList?.contains('active') || lobbyEl.style?.display === 'flex'));

    const myShip = snap?.ships?.[this.myTeam] || this._lastShip;
    const blocked = Boolean(
      !this.isActive ||
      this.manualMode ||
      lobbyOpen ||
      this._isOutcomeOverlayVisible() ||
      !snap ||
      snap.replayActive ||
      ['gameover', 'game_over', 'restarting', 'lobby'].includes(snap.state) ||
      !myShip ||
      myShip.destroyed === true ||
      (typeof myShip.hullHp === 'number' && myShip.hullHp <= 0) ||
      myShip.sensorsOnline === false
    );

    if (blocked) {
      if (this.isActive && this._wasTargetAvailable && myShip && myShip.sensorsOnline === false) {
        this.triggerLockLostNotice();
      }
      this._wasTargetAvailable = false;
      this.clearTargetingOverlay();
      return;
    }
    const nowTargetAvail = myShip.targetAvailable !== false;
    if (this._wasTargetAvailable && !nowTargetAvail) {
      this.triggerLockLostNotice();
    }
    this._wasTargetAvailable = nowTargetAvail;

    this._targetingOverlayCleared = false;
    this._lastShip = myShip;
    const safeDt = Math.max(0, Math.min(0.1, Number.isFinite(dt) ? dt : 0.016));

    const targetCanvas = typeof document !== 'undefined' ? document.getElementById('weapons-target-canvas') : null;
    const spaceCanvas = typeof document !== 'undefined' ? document.getElementById('space-canvas') : null;
    const rectSource = targetCanvas || spaceCanvas;
    let viewportRect = {
      left: 0,
      top: 0,
      width: this.renderer?.width || 1280,
      height: this.renderer?.height || 720,
    };
    if (rectSource && typeof rectSource.getBoundingClientRect === 'function') {
      const r = rectSource.getBoundingClientRect();
      if ((r.width || 0) > 0 && (r.height || 0) > 0) {
        viewportRect = r;
      }
    }
    this._lastViewportRect = viewportRect;

    this._noteWormholeDebrisEvents(snap, safeDt);
    // Targets behind cover for longer than TARGET_OCCLUSION_LOSS_SEC are dropped like any other lost
    // target (box closes as 'hidden', pentagon removed) and reacquired from scratch once in sight.
    const candidates = this._applyOcclusionLoss(collectTargetCandidates(snap, this.myTeam), snap, myShip, safeDt);
    const candidateByKey = new Map(candidates.map((c) => [c.key, c]));
    const rockDetectRange = Math.max(ASTEROID_DETECT_RANGE, getWeaponMaxRange('railgun', myShip));

    const nonRockVisible = [];
    const rockVisible = [];
    // Per target: is it behind the gunner's camera (projected depth <= 0)? Without a projection
    // the camera is unknown and the 'behind' close falls back to the hull rule alone.
    const behindCameraByKey = new Map();
    for (const cand of candidates) {
      const proj = this.renderer?.projectWorldToScreen?.(cand.pos, cand.radius, viewportRect);
      behindCameraByKey.set(cand.key, !proj || (Number.isFinite(proj.depth) && proj.depth <= 0));
      if (!proj || !proj.visible || !proj.inFrustum) continue;

      const isRock = cand.type === 'asteroid' || cand.type === 'fragment';
      const entry = { cand, proj };
      if (isRock) {
        const mustKeep = this._isBoxOpen(cand.key) || this._isTargetInActiveOrders(cand.key, myShip);
        if (cand.distance <= rockDetectRange || mustKeep) {
          rockVisible.push(entry);
        }
      } else {
        nonRockVisible.push(entry);
      }
    }

    rockVisible.sort((a, b) => a.cand.distance - b.cand.distance);
    const cappedRocks = [];
    for (const item of rockVisible) {
      const mustKeep = this._isBoxOpen(item.cand.key) || this._isTargetInActiveOrders(item.cand.key, myShip);
      if (cappedRocks.length < MAX_VISIBLE_ASTEROIDS || mustKeep) {
        cappedRocks.push(item);
      }
    }

    const visibleEntries = [...nonRockVisible, ...cappedRocks];
    const visibleKeys = new Set();

    for (const { cand, proj } of visibleEntries) {
      visibleKeys.add(cand.key);
      const duration = TARGET_ACQUIRE_TIME[cand.type] ?? 0.8;
      const existing = this.trackedTargets.get(cand.key);

      let acquireProgress;
      let spinAngle;
      if (existing) {
        acquireProgress = Math.min(1, existing.acquireProgress + safeDt / duration);
        if (acquireProgress < 1) {
          spinAngle = (existing.spinAngle + safeDt * 4.2) % (Math.PI * 2);
        } else {
          // Settle marker smoothly to an upright orientation mod (2*PI/sides)
          const sector = (Math.PI * 2) / getTargetMarkerSides(cand.type);
          const rem = ((existing.spinAngle % sector) + sector) % sector;
          const signed = rem > sector * 0.5 ? rem - sector : rem;
          const settle = signed * Math.exp(-12 * safeDt);
          spinAngle = Math.abs(settle) < 0.002 ? 0 : settle;
        }
      } else {
        acquireProgress = Math.min(1, safeDt / duration);
        spinAngle = safeDt * 4.2;
      }

      const acquired = acquireProgress >= 1;
      const minR = cand.type === 'torpedo' ? 18 : 24;
      const maxR = cand.type === 'torpedo' ? 40 : 68;
      const pentagonRadius = Math.max(minR, Math.min(maxR, (proj.screenRadius || 16) * 1.35));

      this.trackedTargets.set(cand.key, {
        ...cand,
        screenX: proj.screenX,
        screenY: proj.screenY,
        screenRadius: proj.screenRadius,
        pentagonRadius,
        depth: proj.depth,
        acquireProgress,
        acquired,
        spinAngle,
        offscreenGrace: 0,
      });
    }

    for (const [key, tracked] of this.trackedTargets.entries()) {
      if (visibleKeys.has(key)) continue;
      if (!candidateByKey.has(key)) {
        this.trackedTargets.delete(key);
        continue;
      }
      // Off-screen but still detected: keep the target (and its pinned box) alive with fresh data.
      // Acquired targets (lock memory) are kept the same way so they come back already locked instead
      // of re-acquiring from zero; rocks only while within detect range, with a box, or in active orders.
      const cand = candidateByKey.get(key);
      const isRock = cand.type === 'asteroid' || cand.type === 'fragment';
      const keepAcquired = tracked.acquired === true && (
        !isRock || cand.distance <= rockDetectRange || this._isTargetInActiveOrders(key, myShip)
      );
      if (this._isBoxOpen(key) || keepAcquired) {
        tracked.pos = cand.pos;
        tracked.vel = cand.vel;
        tracked.distance = cand.distance;
        tracked.hp = cand.hp;
        tracked.maxHp = cand.maxHp;
        tracked.label = cand.label;
        tracked.offscreenGrace = Math.max(0.001, (tracked.offscreenGrace || 0) + safeDt);
        continue;
      }
      // Not acquired (or a rock out of range): dropped after 0.25 s off-screen, as before.
      tracked.offscreenGrace = (tracked.offscreenGrace || 0) + safeDt;
      if (tracked.offscreenGrace >= 0.25) {
        this.trackedTargets.delete(key);
      }
    }

    this._updateTargetBoxes(snap, myShip, candidateByKey, viewportRect, safeDt, behindCameraByKey);

    if (targetCanvas && typeof targetCanvas.getContext === 'function') {
      const ctx = targetCanvas.getContext('2d');
      if (ctx) {
        const dpr = this._getTargetCanvasDpr();
        const w = Math.max(1, Math.round(viewportRect.width));
        const h = Math.max(1, Math.round(viewportRect.height));
        const pw = Math.round(w * dpr);
        const ph = Math.round(h * dpr);
        if (targetCanvas.width !== pw || targetCanvas.height !== ph) {
          targetCanvas.width = pw;
          targetCanvas.height = ph;
        }
        ctx.setTransform?.(dpr, 0, 0, dpr, 0, 0);
        const visibleTargets = Array.from(this.trackedTargets.values()).filter((t) => (t.offscreenGrace || 0) === 0);
        drawTargetingOverlay(ctx, w, h, {
          targets: visibleTargets,
          selectedKey: this.selectedTargetKey,
          activeOrders: this._getActiveOrders(myShip),
          boxLinks: this._getBoxLinks(),
          ship: myShip,
        });
        // drawTargetingOverlay clears the canvas itself: it owns this frame's clear.
        this._overlayClearedThisFrame = true;
      }
    }
  }

  /**
   * Refreshes an already-open target option box from `updateHUD` without altering positioning.
   *
   * @param {object|null} ship
   */
  _refreshOpenTargetBoxInPlace(ship) {
    for (const view of this.openTargetBoxes.values()) {
      if (view.closing) continue;
      const target = this.trackedTargets.get(view.key);
      if (target) this._syncBoxView(view, target, ship);
    }
  }

  /**
   * Builds the state (and, when the DOM is available, the element) of one pinned target box.
   * Without `document.createElement` only state is kept.
   *
   * @param {object} target
   * @param {object|null} myShip
   * @returns {object} view
   */
  _createTargetBoxView(target, myShip) {
    const key = target.key;
    const view = {
      key,
      type: target.type,
      id: target.id,
      el: null,
      typeEl: null,
      nameEl: null,
      distEl: null,
      hpWrap: null,
      hpBar: null,
      hpText: null,
      acqEl: null,
      acqText: null,
      acqBar: null,
      actionsEl: null,
      closeBtn: null,
      buttons: new Map(),
      renderedSig: null,
      side: 'right',
      column: 0,
      top: 0,
      left: 0,
      width: 0,
      height: 0,
      hovered: false,
      wasInFront: this._isTargetInFront(myShip, target.pos),
      closing: null,
    };
    this.openTargetBoxes.set(key, view);
    this._boxCfgCache = null;

    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return view;

    const mk = (tag, classes, text) => {
      const node = document.createElement(tag);
      for (const c of classes) node.classList?.add(c);
      if (text != null) node.textContent = text;
      return node;
    };

    const el = mk('div', ['weapons-target-box', 'glass-card']);
    el.setAttribute?.('role', 'dialog');
    el.setAttribute?.('aria-label', 'Target weapon options');
    if (el.dataset) el.dataset.targetKey = key;

    const header = mk('div', ['target-box-header']);
    view.typeEl = mk('span', ['target-box-type'], 'TARGET');
    view.nameEl = mk('span', ['target-box-name'], 'TARGET');
    view.distEl = mk('span', ['target-box-dist'], '0m');
    view.closeBtn = mk('button', ['btn-close-target-box'], 'X');
    view.closeBtn.type = 'button';
    view.closeBtn.setAttribute?.('aria-label', 'Close target options');
    header.appendChild(view.typeEl);
    header.appendChild(view.nameEl);
    header.appendChild(view.distEl);
    header.appendChild(view.closeBtn);

    view.hpWrap = mk('div', ['target-box-hp-wrap', 'hidden']);
    const hpTrack = mk('div', ['meter-track', 'target-box-meter']);
    view.hpBar = mk('div', ['meter-fill', 'fill-hull']);
    hpTrack.appendChild(view.hpBar);
    view.hpText = mk('span', ['target-box-hp-text'], '100%');
    view.hpWrap.appendChild(hpTrack);
    view.hpWrap.appendChild(view.hpText);

    view.acqEl = mk('div', ['target-box-acq', 'hidden']);
    view.acqText = mk('span', ['target-box-acq-text'], 'ACQUIRING TARGET...');
    const acqTrack = mk('div', ['meter-track', 'target-box-meter']);
    view.acqBar = mk('div', ['meter-fill', 'fill-charge']);
    acqTrack.appendChild(view.acqBar);
    view.acqEl.appendChild(view.acqText);
    view.acqEl.appendChild(acqTrack);

    view.actionsEl = mk('div', ['target-box-actions']);

    el.appendChild(header);
    el.appendChild(view.hpWrap);
    el.appendChild(view.acqEl);
    el.appendChild(view.actionsEl);
    view.el = el;

    const stop = (e) => e.stopPropagation?.();
    el.addEventListener?.('mousedown', stop);
    el.addEventListener?.('touchstart', stop);
    el.addEventListener?.('pointerdown', (e) => {
      e.stopPropagation?.();
      if (this._isBoxOpen(key)) this._setSelectedBox(key);
    });
    el.addEventListener?.('pointerenter', (e) => {
      if (e.pointerType === 'mouse') view.hovered = true;
    });
    el.addEventListener?.('pointerleave', () => {
      view.hovered = false;
    });
    view.closeBtn.addEventListener?.('click', (e) => {
      e.preventDefault?.();
      e.stopPropagation?.();
      this.closeTargetBox(key);
    });
    return view;
  }

  /**
   * Removes one pinned box (element and state) and schedules a rearrangement check.
   *
   * @param {object} view
   */
  _removeBoxView(view) {
    if (!view) return;
    const el = view.el;
    if (el) {
      if (typeof el.remove === 'function') el.remove();
      else el.parentNode?.removeChild?.(el);
    }
    view.el = null;
    this.openTargetBoxes.delete(view.key);
    if (this.selectedTargetKey === view.key) this.selectedTargetKey = null;
    this._boxCfgCache = null;
    this._boxRearrangePending = true;
  }

  /**
   * Starts the disappear flash of a pinned box (destroyed / hidden / behind the ship).
   *
   * @param {object} view
   * @param {'destroyed'|'hidden'|'behind'} reason
   */
  _beginBoxClose(view, reason) {
    if (view.closing) return;
    view.closing = { reason, t: 0 };
    view.hovered = false;
    const cl = view.el?.classList;
    if (cl) {
      cl.remove('is-selected-box');
      cl.add('target-box-flashing');
      cl.add(reason === 'destroyed' ? 'target-box-flash-destroyed' : 'target-box-flash-out-of-view');
    }
    if (this.selectedTargetKey === view.key) this.selectedTargetKey = null;
    if (view.target?.type === 'enemy' || view.target?.type === 'ship') {
      this.triggerLockLostNotice();
    }
  }

  triggerLockLostNotice() {
    if (typeof document === 'undefined') return;
    const el = document.getElementById('weapons-lock-lost-notice');
    if (!el) return;
    if (this._lockLostTimer) {
      clearTimeout(this._lockLostTimer);
      this._lockLostTimer = null;
    }
    el.textContent = 'TARGET LOCK LOST';
    el.classList?.remove('hidden');
    if (el.style) {
      el.style.animation = 'none';
      void el.offsetWidth;
      el.style.animation = '';
    }
    this._lockLostTimer = setTimeout(() => {
      this._lockLostTimer = null;
      el.classList?.add('hidden');
    }, 1000);
  }

  /**
   * True when `pos` is in the front hemisphere of the ship's nose (angle + pitch).
   *
   * @param {object|null} ship
   * @param {{x:number,y:number,z:number}|null} pos
   * @returns {boolean}
   */
  _isTargetInFront(ship, pos) {
    if (!ship?.pos || !pos) return true;
    const a = ship.angle || 0;
    const p = ship.pitch || 0;
    const cp = Math.cos(p);
    const dot =
      ((pos.x ?? 0) - (ship.pos.x ?? 0)) * Math.cos(a) * cp +
      ((pos.y ?? 0) - (ship.pos.y ?? 0)) * Math.sin(a) * cp +
      ((pos.z ?? 0) - (ship.pos.z ?? 0)) * Math.sin(p);
    return dot >= 0;
  }

  /**
   * Drops candidates whose line of sight from our ship has been blocked (by an asteroid,
   * medium fragment or the derelict hulk) for longer than TARGET_OCCLUSION_LOSS_SEC.
   * Each target's cover timer runs while it is blocked and resets as soon as the line clears,
   * so a lost target stays lost until it is back in sight and then acquires from zero.
   *
   * @param {Array<object>} candidates
   * @param {object} snap
   * @param {object|null} myShip
   * @param {number} dt
   * @returns {Array<object>}
   */
  _applyOcclusionLoss(candidates, snap, myShip, dt) {
    if (!this._occlusionTimers) this._occlusionTimers = new Map();
    const timers = this._occlusionTimers;
    const occluders = myShip?.pos ? collectTargetOccluders(snap) : [];
    if (occluders.length === 0) {
      timers.clear();
      return candidates;
    }
    const seen = new Set();
    const kept = [];
    for (const cand of candidates) {
      seen.add(cand.key);
      if (findTargetOccluder(myShip.pos, cand, occluders)) {
        const t = (timers.get(cand.key) || 0) + dt;
        timers.set(cand.key, t);
        if (t > TARGET_OCCLUSION_LOSS_SEC) continue;
      } else {
        timers.delete(cand.key);
      }
      kept.push(cand);
    }
    for (const key of timers.keys()) {
      if (!seen.has(key)) timers.delete(key);
    }
    return kept;
  }

  /**
   * Remembers asteroids and fragments currently held in a wormhole (from
   * `debris_wormhole_enter` / `debris_wormhole_exit` events) so their boxes close as 'hidden'.
   *
   * @param {object} snap
   * @param {number} dt
   */
  _noteWormholeDebrisEvents(snap, dt) {
    if (!this._wormholeDebrisKeys) this._wormholeDebrisKeys = new Map();
    const held = this._wormholeDebrisKeys;
    for (const [key, ttl] of held) {
      const next = ttl - dt;
      if (next <= 0) held.delete(key);
      else held.set(key, next);
    }
    const events = Array.isArray(snap?.events) ? snap.events : [];
    for (const ev of events) {
      if (!ev || (ev.debrisKind !== 'fragment' && ev.debrisKind !== 'asteroid')) continue;
      const key = makeTargetKey(ev.debrisKind, ev.debrisId);
      if (ev.type === 'debris_wormhole_enter') held.set(key, 6.0);
      else if (ev.type === 'debris_wormhole_exit') held.delete(key);
    }
  }

  /**
   * Classifies why a candidate vanished: 'destroyed' (entity gone or destroyed) or 'hidden'.
   *
   * @param {object} view
   * @param {object} snap
   * @returns {'destroyed'|'hidden'}
   */
  _classifyBoxLoss(view, snap) {
    // A chunk swallowed by a wormhole is removed from the sector lists like a destroyed one,
    // but it is only out of sight and comes back at the paired well.
    if (this._wormholeDebrisKeys?.has(view.key)) return 'hidden';
    const sector = snap?.sector || {};
    const sameId = (e) => e && String(e.id) === String(view.id);
    const gone = (e) => !e || e.destroyed === true || (typeof e.hp === 'number' && e.hp <= 0);
    if (view.type === 'enemy') {
      const enemy = snap?.ships?.[view.id]
        || Object.values(snap?.ships || {}).find((s) => s && sameId(s));
      return !enemy || enemy.destroyed === true || (typeof enemy.hullHp === 'number' && enemy.hullHp <= 0)
        ? 'destroyed'
        : 'hidden';
    }
    if (view.type === 'derelict') {
      const d = sector.munitionsDerelict;
      return gone(d) ? 'destroyed' : 'hidden';
    }
    if (view.type === 'asteroid') {
      return gone((sector.asteroids || []).find(sameId)) ? 'destroyed' : 'hidden';
    }
    if (view.type === 'fragment') {
      return gone((sector.asteroidFragments || []).find(sameId)) ? 'destroyed' : 'hidden';
    }
    return 'hidden';
  }

  /**
   * Per-frame pinned box maintenance: auto-close checks, flash timers, resize repack,
   * deferred rearrangement, and in-place DOM sync. Boxes never follow their target.
   *
   * @param {object} snap
   * @param {object|null} myShip
   * @param {Map<string, object>} candidateByKey
   * @param {{left:number,top:number,width:number,height:number}} viewportRect
   * @param {number} dt
   * @param {Map<string, boolean>} [behindCameraByKey] target key -> behind the gunner's camera
   *   (missing key = unknown, treated as behind so the hull rule decides)
   */
  _updateTargetBoxes(snap, myShip, candidateByKey, viewportRect, dt, behindCameraByKey = null) {
    if (this.openTargetBoxes.size === 0) return;

    for (const view of Array.from(this.openTargetBoxes.values())) {
      if (view.closing) {
        view.closing.t += dt;
        if (view.closing.t >= TARGET_BOX_CLOSE_FLASH_SEC) this._removeBoxView(view);
        continue;
      }
      const cand = candidateByKey.get(view.key);
      if (!cand) {
        this._beginBoxClose(view, this._classifyBoxLoss(view, snap));
        continue;
      }
      const inFront = this._isTargetInFront(myShip, cand.pos);
      if (inFront) view.wasInFront = true;
      // The hull nose alone is not enough: the gunner's camera is decoupled from it, so a target
      // the gunner is looking straight at must keep its box when the helm turns away from it.
      const behindCamera = behindCameraByKey?.get(view.key) !== false;
      if (!inFront && view.wasInFront && behindCamera) {
        view.behindTime = (view.behindTime || 0) + dt;
        if (view.behindTime >= TARGET_BOX_BEHIND_DWELL_SEC - 1e-9) this._beginBoxClose(view, 'behind');
      } else {
        view.behindTime = 0;
      }
    }

    if (this.selectedTargetKey && !this._isBoxOpen(this.selectedTargetKey)) {
      this.selectedTargetKey = null;
    }

    if (this.openTargetBoxes.size > 0) {
      const w = viewportRect?.width || 0;
      const h = viewportRect?.height || 0;
      const last = this._boxLayoutSize;
      if (last && (Math.abs(last.w - w) > 1 || Math.abs(last.h - h) > 1)) {
        this._repackAllBoxes(viewportRect);
      }
      this._boxLayoutSize = { w, h };
    }

    if (this._boxRearrangePending) this._runBoxRearrangement(viewportRect);

    for (const view of this.openTargetBoxes.values()) {
      if (view.closing) continue;
      const target = this.trackedTargets.get(view.key);
      if (target) this._syncBoxView(view, target, myShip);
    }
  }

  /**
   * Viewport rect used for box layout when no overlay frame has run yet.
   *
   * @returns {{left:number,top:number,width:number,height:number}}
   */
  _currentViewportRect() {
    return this._lastViewportRect || {
      left: 0,
      top: 0,
      width: this.renderer?.width || 1280,
      height: this.renderer?.height || 720,
    };
  }

  /**
   * Builds (and caches until the next open / removal / resize) the layout config, measuring
   * the HUD obstacle rects once. Falls back to nominal rects when elements are not measurable.
   *
   * @param {{left:number,top:number,width:number,height:number}} vr
   * @param {number} boxWidth
   * @returns {object}
   */
  _getBoxLayoutCfg(vr, boxWidth) {
    const w = vr.width || 1280;
    const h = vr.height || 720;
    const cache = this._boxCfgCache;
    if (cache && cache.w === w && cache.h === h && cache.boxWidth === boxWidth) return cache.cfg;

    const measure = (el) => {
      if (!el || typeof el.getBoundingClientRect !== 'function') return null;
      const r = el.getBoundingClientRect();
      if (!r || !(r.width > 0) || !(r.height > 0)) return null;
      if (r.width >= w * 0.9 && r.height >= h * 0.9) return null;
      return { left: r.left - (vr.left || 0), top: r.top - (vr.top || 0), width: r.width, height: r.height };
    };
    const hasDoc = typeof document !== 'undefined';
    const tac = (hasDoc && measure(document.getElementById?.('weapons-enemy-vector')))
      || { left: 16, top: 16, width: 250, height: 84 };
    const cam = (hasDoc && measure(document.getElementById?.('weapons-look-panel')))
      || { left: 16, top: h - 16 - 230, width: 176, height: 230 };
    const deck = hasDoc ? measure(document.querySelector?.('.weapons-deck')) : null;

    const obstacles = [tac, cam];
    if (deck) obstacles.push(deck);
    const cfg = buildTargetBoxLayoutConfig({
      width: w,
      height: h,
      boxWidth,
      obstacles,
      rightAnchorX: deck ? deck.left - TARGET_BOX_GAP : undefined,
    });
    this._boxCfgCache = { w, h, boxWidth, cfg };
    return cfg;
  }

  _boxWidthFor(view, vr) {
    const measured = view?.el?.offsetWidth;
    if (measured > 0) return measured;
    return (vr.width || 1280) <= 1100 ? 212 : 228;
  }

  _boxHeightFor(view) {
    const measured = view?.el?.offsetHeight || 0;
    if (measured > 0) view.height = Math.max(view.height || 0, measured);
    return view.height > 0 ? view.height : 100 + Math.max(1, view.buttons.size) * 52;
  }

  _boxRecords() {
    const out = [];
    for (const v of this.openTargetBoxes.values()) {
      out.push({ key: v.key, side: v.side, column: v.column, top: v.top, left: v.left, height: this._boxHeightFor(v) });
    }
    return out;
  }

  _applyBoxPosition(view, side, column, top, left) {
    view.side = side;
    view.column = column;
    view.top = top;
    view.left = left;
    if (view.el?.style) view.el.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
  }

  /**
   * Places a freshly created box in the roomiest column (side with the most space).
   *
   * @param {object} view
   * @param {object} target
   */
  _placeNewBox(view, target) {
    const vr = this._currentViewportRect();
    const container = typeof document !== 'undefined' ? document.getElementById?.('weapons-target-boxes') : null;
    const el = view.el;
    if (el && container && typeof container.appendChild === 'function') {
      if (el.style) el.style.transition = 'none';
      container.appendChild(el);
    }
    const height = this._boxHeightFor(view);
    const cfg = this._getBoxLayoutCfg(vr, this._boxWidthFor(view, vr));
    view.width = cfg.boxWidth;
    const others = this._boxRecords().filter((r) => r.key !== view.key);
    const preferred = (target?.screenX ?? Infinity) < cfg.width / 2 ? 'left' : 'right';
    const p = placeTargetBox(others, height, cfg, preferred);
    this._applyBoxPosition(view, p.side, p.column, p.top, p.left);
    if (el?.style) {
      void el.offsetWidth; // flush so the first position never animates
      el.style.transition = '';
    }
    if (!this._boxLayoutSize) this._boxLayoutSize = { w: vr.width || 0, h: vr.height || 0 };
  }

  /**
   * Repacks both sides after a viewport resize (the one case where boxes move without a removal).
   */
  _repackAllBoxes(vr) {
    this._boxCfgCache = null;
    const cfg = this._getBoxLayoutCfg(vr, this._boxWidthFor(this.openTargetBoxes.values().next().value, vr));
    for (const side of ['left', 'right']) {
      for (const m of repackTargetBoxSide(this._boxRecords(), side, cfg)) {
        const v = this.openTargetBoxes.get(m.key);
        if (v) this._applyBoxPosition(v, m.side, m.column, m.top, m.left);
      }
    }
  }

  /**
   * Rearranges boxes only if that reduces the number of columns, and never while a box that
   * would move is hovered by a mouse pointer (deferred and retried every frame).
   */
  _runBoxRearrangement(viewportRect = this._currentViewportRect()) {
    if (!this._boxRearrangePending) return;
    if (this.openTargetBoxes.size === 0) {
      this._boxRearrangePending = false;
      return;
    }
    // A flashing (closing) box still holds its slot; wait for its removal, which re-triggers this.
    for (const v of this.openTargetBoxes.values()) {
      if (v.closing) return;
    }
    const first = this.openTargetBoxes.values().next().value;
    const cfg = this._getBoxLayoutCfg(viewportRect, this._boxWidthFor(first, viewportRect));
    const plan = planTargetBoxRearrangement(this._boxRecords(), cfg);
    if (plan.length === 0) {
      this._boxRearrangePending = false;
      return;
    }
    if (plan.some((m) => this.openTargetBoxes.get(m.key)?.hovered)) return;
    for (const m of plan) {
      const v = this.openTargetBoxes.get(m.key);
      if (v) this._applyBoxPosition(v, m.side, m.column, m.top, m.left);
    }
    this._boxRearrangePending = false;
  }

  /**
   * Connector descriptors for the overlay canvas: one per open box whose target is on screen.
   *
   * @returns {Array<{ key: string, rect: object, side: string, selected: boolean }>}
   */
  _getBoxLinks() {
    const links = [];
    for (const view of this.openTargetBoxes.values()) {
      if (view.closing) continue;
      const t = this.trackedTargets.get(view.key);
      if (!t || (t.offscreenGrace || 0) > 0) continue;
      links.push({
        key: view.key,
        rect: { left: view.left, top: view.top, width: view.width || 228, height: this._boxHeightFor(view) },
        side: view.side,
        selected: view.key === this.selectedTargetKey,
      });
    }
    return links;
  }

  /**
   * Synchronizes one pinned target option box DOM in place.
   * Rebuilds buttons ONLY when the target or hull bow-align eligibility changes,
   * so pointer taps never drop during 60Hz updates.
   *
   * @param {object} view
   * @param {object} target
   * @param {object|null} myShip
   */
  _syncBoxView(view, target, myShip) {
    if (!view || !target || !view.el || typeof document === 'undefined') return;
    const actionsEl = view.actionsEl;
    if (!actionsEl) return;

    const typeEl = view.typeEl;
    if (typeEl) {
      const label = TARGET_TYPE_LABELS[target.type] || String(target.type).toUpperCase();
      if (typeEl.textContent !== label) typeEl.textContent = label;
      if (typeEl.dataset) typeEl.dataset.targetType = target.type;
    }

    const nameEl = view.nameEl;
    if (nameEl && nameEl.textContent !== target.label) {
      nameEl.textContent = target.label;
    }

    const distEl = view.distEl;
    if (distEl) {
      const distText = `${Math.round(target.distance)}m`;
      if (distEl.textContent !== distText) distEl.textContent = distText;
    }

    const hpWrap = view.hpWrap;
    if (hpWrap) {
      if (target.hp != null && target.maxHp > 0) {
        hpWrap.classList.remove('hidden');
        const hpPct = Math.max(0, Math.min(100, Math.round((target.hp / target.maxHp) * 100)));
        if (view.hpBar) view.hpBar.style.width = `${hpPct}%`;
        if (view.hpText) view.hpText.textContent = `${Math.round(target.hp)} / ${Math.round(target.maxHp)}`;
      } else {
        hpWrap.classList.add('hidden');
      }
    }

    const acqEl = view.acqEl;
    if (acqEl) {
      if (!target.acquired) {
        acqEl.classList.remove('hidden');
        const pct = Math.max(0, Math.min(100, Math.round((target.acquireProgress || 0) * 100)));
        if (view.acqText) view.acqText.textContent = `ACQUIRING TARGET... ${pct}%`;
        if (view.acqBar) view.acqBar.style.width = `${pct}%`;
      } else {
        acqEl.classList.add('hidden');
      }
    }

    const allowed = getAllowedWeaponsForTarget(target.type, myShip);
    const isGalactica = isHull(myShip?.hullClass, 'galactica'); // ship-specific: Galactica target box labels
    const isNebulon = isHull(myShip?.hullClass, 'nebulon_b'); // ship-specific: Nebulon target box labels
    const isRocinante = isHull(myShip?.hullClass, 'rocinante'); // ship-specific: Rocinante target box labels
    const hasRailgun = hasShipRailgun(myShip);
    const isYamato = Boolean(
      !isGalactica && (
        hullCap(myShip?.hullClass, 'weapons.isWaveMotionGun', false) ||
        myShip?.weapons?.mainGun?.waveMotion === true ||
        myShip?.weapons?.mainGun?.isWaveMotionGun === true ||
        (myShip?.weapons?.mainGun &&
          !isRocinante &&
          !isNebulon &&
          myShip?.weapons?.mainGun?.waveMotion !== false &&
          myShip?.weapons?.mainGun?.isWaveMotionGun !== false)
      )
    );
    const isFixedBow = Boolean(hasRailgun && (isYamato || isRocinante || isNebulon || myShip?.weapons?.mainGun?.fixed));
    const hasLasers = !isRocinante && myShip?.weapons?.hasLasers !== false;
    const torpArc = isTargetInForwardTorpedoArc(myShip, target.pos);
    const showBowAlign = Boolean(
      hasRailgun && (
        (isFixedBow && allowed.includes('railgun')) ||
        (torpArc.hasCone && !torpArc.inArc && allowed.includes('torpedo'))
      )
    );
    const buildSig = `${target.key}|${allowed.join(',')}|${showBowAlign ? 'bow' : 'nobow'}|${hasLasers ? 'L' : 'NL'}|${isYamato ? 'D' : 'ND'}`;

    if (view.renderedSig !== buildSig && typeof document.createElement === 'function') {
      view.renderedSig = buildSig;
      view.buttons.clear();
      actionsEl.innerHTML = '';

      allowed.forEach((weapon, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'target-weapon-btn';
        if (btn.dataset) btn.dataset.targetWeapon = weapon;

        const titleRow = document.createElement('span');
        titleRow.className = 'tw-title-row';
        const nameSpan = document.createElement('span');
        nameSpan.className = 'tw-name';
        const badgeSpan = document.createElement('span');
        badgeSpan.className = 'tw-badge';
        titleRow.appendChild(nameSpan);
        titleRow.appendChild(badgeSpan);

        const subSpan = document.createElement('span');
        subSpan.className = 'tw-sub';

        btn.appendChild(titleRow);
        btn.appendChild(subSpan);

        const onClick = (e) => {
          e.preventDefault();
          e.stopPropagation?.();
          const current = this.trackedTargets.get(target.key) || target;
          this.orderWeaponOnTarget(current, weapon);
        };
        btn.addEventListener('click', onClick);

        actionsEl.appendChild(btn);
        view.buttons.set(weapon, { btn, nameSpan, badgeSpan, subSpan, keyNum: idx + 1 });
      });

      if (showBowAlign) {
        const alignBtn = document.createElement('button');
        alignBtn.type = 'button';
        alignBtn.className = 'target-weapon-btn target-bow-align-btn';
        if (alignBtn.dataset) alignBtn.dataset.targetAction = 'bow_align';

        const titleRow = document.createElement('span');
        titleRow.className = 'tw-title-row';
        const nameSpan = document.createElement('span');
        nameSpan.className = 'tw-name';
        nameSpan.textContent = 'REQUEST BOW ALIGN';
        const badgeSpan = document.createElement('span');
        badgeSpan.className = 'tw-badge';
        titleRow.appendChild(nameSpan);
        titleRow.appendChild(badgeSpan);

        const subSpan = document.createElement('span');
        subSpan.className = 'tw-sub';

        alignBtn.appendChild(titleRow);
        alignBtn.appendChild(subSpan);
        alignBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation?.();
          const current = this.trackedTargets.get(target.key) || target;
          const lead = computeTargetLeadAim(myShip?.pos, myShip?.vel, current.pos, current.vel, 900, true);
          this.aimAngle = lead.aimAngle;
          this.aimPitch = lead.aimPitch;
          this.requestBowAlign();
        });

        actionsEl.appendChild(alignBtn);
        view.buttons.set('__bow_align', { btn: alignBtn, nameSpan, badgeSpan, subSpan });
      }
    }

    const orders = this._getActiveOrders(myShip);
    const lKey = orders?.laserTarget
      ? makeTargetKey(orders.laserTarget.type || orders.laserTarget.targetType, orders.laserTarget.id || orders.laserTarget.targetId)
      : null;
    const rKey = orders?.railgunTarget
      ? makeTargetKey(orders.railgunTarget.type || orders.railgunTarget.targetType, orders.railgunTarget.id || orders.railgunTarget.targetId)
      : null;
    const powerMap = myShip?.powerMap || {};
    const cMap = powerMap.coolantMap ?? powerMap.coolant;
    const weapons = myShip?.weapons || {};
    const thermal = myShip?.thermal || {};

    for (const weapon of allowed) {
      const entry = view.buttons.get(weapon);
      if (!entry) continue;
      const { btn, nameSpan, badgeSpan, subSpan, keyNum } = entry;
      const rangeState = getWeaponRangeState(weapon, target.distance, target.type, myShip);

      btn.classList.remove(
        'range-red', 'range-yellow', 'range-green',
        'flak-range-red', 'flak-range-yellow', 'flak-range-green',
        'active-order', 'is-offline', 'is-out-of-arc', 'thermal-unsafe', 'thermal-failed',
        'is-reloading', 'is-overheating', 'is-charging'
      );
      btn.classList.add(`range-${rangeState.state}`);
      if (weapon === 'flak') {
        btn.classList.add(`flak-range-${rangeState.state}`);
      }

      const rangeBadge = rangeState.state === 'red'
        ? 'OUT OF RANGE'
        : (rangeState.state === 'yellow' ? 'EDGE RNG' : 'IN RANGE');
      if (badgeSpan.textContent !== rangeBadge) badgeSpan.textContent = rangeBadge;

      let title = '';
      let sub = '';
      let activeOrder = false;
      let offline = false;
      let failed = false;
      let unsafe = false;
      let disabled = false;

      if (weapon === 'laser') {
        activeOrder = lKey === target.key;
        const laserStatus = resolveLaserStatus(weapons, powerMap, cMap, thermal);
        const hasPower = laserStatus.hasPower;
        const intact = laserStatus.intact;
        failed = laserStatus.failed;
        offline = laserStatus.offline;
        unsafe = laserStatus.unsafe;
        const ready = this.canFireLaser(myShip);
        title = activeOrder
          ? `[${keyNum}] STOP LASER`
          : `[${keyNum}] ${hullCap(myShip?.hullClass, 'weapons.laserLabel', (isYamato || isGalactica) ? 'LASER TURRETS' : 'PULSE LASERS')}`;
        if (!target.acquired) sub = 'ACQUIRING LOCK...';
        else if (activeOrder) sub = 'AUTO-TRACKING TARGET (TAP TO STOP)';
        else if (!rangeState.inRange) sub = `${Math.round(rangeState.effectiveDist)}m / ${rangeState.maxRange}m MAX`;
        else if (failed) sub = 'FAILED';
        else if (!hasPower) sub = 'NO POWER';
        else if (!intact) sub = 'OFFLINE';
        else if (!ready) sub = 'WEAPONS OFFLINE';
        else if (weapons.overheated) sub = `OVERHEATED · ${Math.round(rangeState.effectiveDist)}m / ${rangeState.maxRange}m`;
        else sub = `AUTO-TRACK · ${Math.round(rangeState.effectiveDist)}m / ${rangeState.maxRange}m${unsafe ? ' · UNSAFE' : ''}`;
        if (isLaserOverheating(weapons)) btn.classList.add('is-overheating');
        disabled = !target.acquired || (!activeOrder && (!rangeState.inRange || !ready));
      } else if (weapon === 'railgun') {
        activeOrder = rKey === target.key;
        const hasPower = (powerMap.weapons_railgun ?? 1) > 0;
        const intact = (weapons.railgunHealth ?? 100) > 0 && (weapons.railgunHardware?.health ?? 100) > 0;
        const charged = (weapons.chargeProgress ?? 0) >= 1.0;
        const chargeDur = getRailgunChargeDuration(weapons, myShip);
        failed = Boolean(thermal.railgun?.failed);
        offline = !intact || failed || (!hasPower && !charged);
        unsafe = !offline && getSafeControlFraction(powerMap.weapons_railgun ?? 1, cMap ? (cMap.weapons_railgun ?? 0) : 1).unsafe;
        const ready = this.canChargeRailgun(myShip) || this.canReleaseRailgun(myShip);
        const wName = isYamato ? 'MAIN GUN' : 'HEAVY RAILGUN';
        title = activeOrder ? `[${keyNum}] CANCEL ${wName}` : `[${keyNum}] ${wName}`;
        if (!target.acquired) sub = 'ACQUIRING LOCK...';
        else if (activeOrder) {
          if (charged) {
            sub = isFixedBow ? 'CHARGED — WAITING BOW ALIGN' : 'CHARGED — SLEWING TO FIRE';
          } else {
            const rem = Math.max(0, (1 - (weapons.chargeProgress ?? 0)) * chargeDur);
            sub = `${rem.toFixed(1)}s (TAP TO CANCEL)`;
          }
        } else if (!rangeState.inRange) sub = `${Math.round(rangeState.effectiveDist)}m / ${rangeState.maxRange}m MAX`;
        else if (failed) sub = 'FAILED';
        else if (!intact) sub = 'OFFLINE';
        else if (!hasPower && !charged) sub = 'NO POWER';
        else if ((weapons.railgunCooldown ?? 0) > 0) sub = `COOLDOWN ${weapons.railgunCooldown.toFixed(1)}s`;
        else sub = `AUTO-CHARGE & FIRE · ${Math.round(rangeState.effectiveDist)}m / ${rangeState.maxRange}m${unsafe ? ' · UNSAFE' : ''}`;
        btn.style?.setProperty?.('--btn-progress', String(Math.max(0, Math.min(1, weapons.chargeProgress ?? 0))));
        if (activeOrder && !charged) btn.classList.add('is-charging');
        disabled = !target.acquired || (!activeOrder && (!rangeState.inRange || !ready));
      } else if (weapon === 'torpedo') {
        const hasPower = (powerMap.weapons_torpedo ?? 1) > 0;
        const intact = (weapons.torpedoHealth ?? 100) > 0 && (weapons.torpedoHardware?.health ?? 100) > 0;
        const mag = weapons.magazine ?? 0;
        const maxMag = weapons.maxMagazine ?? 8;
        const cd = weapons.torpedoCooldown ?? 0;
        const maxCd = this._resolveMaxTorpCooldown(weapons);
        failed = Boolean(thermal.torpedo?.failed);
        offline = !hasPower || !intact || mag <= 0 || failed;
        unsafe = !offline && getSafeControlFraction(powerMap.weapons_torpedo ?? 1, cMap ? (cMap.weapons_torpedo ?? 0) : 1).unsafe;
        const outOfArc = torpArc.hasCone && !torpArc.inArc;
        const ready = this.canLaunchTorpedo(myShip, target.pos);
        title = `[${keyNum}] LAUNCH TORPEDO`;
        btn.style?.setProperty?.('--btn-progress', cd > 0 ? String(Math.max(0, Math.min(1, 1 - (cd / maxCd)))) : '1');
        if (cd > 0) btn.classList.add('is-reloading');
        if (outOfArc) {
          sub = 'FWD ±45° CONE ONLY';
          if (badgeSpan.textContent !== 'OUT OF ARC') badgeSpan.textContent = 'OUT OF ARC';
          btn.classList.add('is-out-of-arc');
        } else if (!target.acquired) sub = 'ACQUIRING LOCK...';
        else if (!rangeState.inRange) sub = `${Math.round(rangeState.effectiveDist)}m / ${rangeState.maxRange}m MAX`;
        else if (failed) sub = 'FAILED';
        else if (mag <= 0) sub = 'MAGAZINE EMPTY';
        else if (!hasPower) sub = 'NO POWER';
        else if (!intact) sub = 'OFFLINE';
        else if (cd > 0) sub = `RELOAD ${cd.toFixed(1)}s`;
        else if (!ready) sub = 'WEAPONS OFFLINE';
        else sub = `READY · ${mag}/${maxMag} · ${Math.round(rangeState.effectiveDist)}m / ${rangeState.maxRange}m${unsafe ? ' · UNSAFE' : ''}`;
        disabled = !target.acquired || outOfArc || !rangeState.inRange || !ready;
      } else if (weapon === 'flak') {
        const flakStatus = resolveFlakStatus(myShip, weapons, powerMap, cMap, thermal);
        const hasPower = flakStatus.hasPower;
        const intact = flakStatus.intact;
        failed = flakStatus.failed;
        offline = flakStatus.offline;
        unsafe = flakStatus.unsafe;
        const ready = this.canFireFlak(myShip);
        const hasFlakCapability = Boolean(
          weapons.pdcMounts ||
          Array.isArray(weapons.pdcs) ||
          weapons.flakSides
        );
        const flakArc = hasFlakCapability
          ? checkFlakBearing(myShip, target.pos)
          : { hasArc: false, inArc: true };
        const outOfArc = flakArc.hasArc && !flakArc.inArc;
        const effPct = Math.round(flakStatus.effectiveness * 100);
        title = `[${keyNum}] FIRE FLAK`;
        if (outOfArc) {
          sub = 'OUT OF FLAK ARC';
          if (badgeSpan.textContent !== 'OUT OF ARC') badgeSpan.textContent = 'OUT OF ARC';
          btn.classList.add('is-out-of-arc');
        } else if (!target.acquired) sub = 'ACQUIRING LOCK...';
        else if (failed) sub = 'FAILED';
        else if (!intact) sub = 'FLAK OFFLINE';
        else if (!hasPower) sub = 'NO POWER';
        else if (offline) sub = 'OFFLINE';
        else if (!rangeState.inRange) sub = `${Math.round(rangeState.effectiveDist)}m / ${rangeState.maxRange}m MAX`;
        else if ((flakStatus.cooldown ?? 0) > 0) sub = `RECHARGE ${flakStatus.cooldown.toFixed(1)}s`;
        else if (!ready) sub = 'WEAPONS OFFLINE';
        else sub = `DETONATE BURST (${effPct}%) · ${Math.round(rangeState.effectiveDist)}m / ${rangeState.maxRange}m${unsafe ? ' · UNSAFE' : ''}`;
        disabled = !target.acquired || outOfArc || !rangeState.inRange || !ready;
      }

      if (activeOrder) btn.classList.add('active-order');
      if (offline) btn.classList.add('is-offline');
      if (failed) btn.classList.add('thermal-failed');
      if (unsafe && !activeOrder) btn.classList.add('thermal-unsafe');
      btn.disabled = disabled;
      if (nameSpan.textContent !== title) nameSpan.textContent = title;
      if (subSpan.textContent !== sub) subSpan.textContent = sub;
    }

    const alignEntry = view.buttons.get('__bow_align');
    if (alignEntry) {
      const inCone = Boolean(weapons.mainGun?.inCone);
      alignEntry.nameSpan.textContent = 'REQUEST BOW ALIGN';
      alignEntry.badgeSpan.textContent = inCone ? 'ALIGNED' : formatMainGunError(weapons.mainGun?.alignErr).replace(/^ERR\s+/, '');
      alignEntry.subSpan.textContent = '';
      alignEntry.btn.disabled = !this.canRequestBowAlign(myShip);
    }

    // Footprint may grow when buttons are (re)built; the position is NOT recomputed here.
    this._boxHeightFor(view);
  }

  /**
   * Renders the slim Fire Control Status HUD active-orders summary.
   *
   * @param {object|null} [ship=this._lastShip]
   */
  _updateActiveOrdersHUD(ship = this._lastShip) {
    if (typeof document === 'undefined') return;
    const wrap = document.getElementById('weapons-active-orders');
    const listEl = document.getElementById('active-orders-list');
    if (!wrap || !listEl) return;

    const orders = this._getActiveOrders(ship);
    const items = [];
    if (orders?.laserTarget) {
      const tType = orders.laserTarget.type || orders.laserTarget.targetType;
      const tId = orders.laserTarget.id || orders.laserTarget.targetId;
      const tKey = makeTargetKey(tType, tId);
      const label = this.trackedTargets.get(tKey)?.label || TARGET_TYPE_LABELS[tType] || 'TARGET';
      items.push({ weapon: 'laser', text: `LASER: ${label}` });
    }
    if (orders?.railgunTarget) {
      const tType = orders.railgunTarget.type || orders.railgunTarget.targetType;
      const tId = orders.railgunTarget.id || orders.railgunTarget.targetId;
      const tKey = makeTargetKey(tType, tId);
      const label = this.trackedTargets.get(tKey)?.label || TARGET_TYPE_LABELS[tType] || 'TARGET';
      const wLabel = (hullCap(ship?.hullClass, 'weapons.isWaveMotionGun', false) || ship?.weapons?.mainGun?.waveMotion === true || ship?.weapons?.mainGun?.isWaveMotionGun === true) ? 'MAIN GUN' : 'RAILGUN'; // ship-specific: Yamato main gun label
      items.push({ weapon: 'railgun', text: `${wLabel}: ${label}` });
    }
    if (Array.isArray(orders?.flakTargets)) {
      for (const tId of orders.flakTargets) {
        if (tId == null) continue;
        const tKey = makeTargetKey('torpedo', tId);
        const label = this.trackedTargets.get(tKey)?.label || TARGET_TYPE_LABELS.torpedo || 'TORPEDO';
        items.push({ weapon: 'flak', targetId: tId, text: `FLAK ARMED: ${label}` });
      }
    }

    if (items.length === 0) {
      wrap.classList.add('hidden');
      if (this._activeOrdersSignature !== '') {
        this._activeOrdersSignature = '';
        listEl.innerHTML = '';
      }
      return;
    }

    wrap.classList.remove('hidden');
    const sig = items.map((i) => `${i.weapon}:${i.targetId ?? ''}:${i.text}`).join('|');
    if (this._activeOrdersSignature !== sig && typeof document.createElement === 'function') {
      this._activeOrdersSignature = sig;
      listEl.innerHTML = '';
      for (const item of items) {
        const chip = document.createElement('div');
        chip.className = 'active-order-chip';
        const span = document.createElement('span');
        span.textContent = item.text;
        const stopBtn = document.createElement('button');
        stopBtn.type = 'button';
        stopBtn.className = 'btn-stop-order';
        stopBtn.textContent = 'STOP';
        stopBtn.addEventListener('click', (e) => {
          e.preventDefault();
          this.cancelWeaponOrder(item.weapon, item.targetId ?? null);
        });
        chip.appendChild(span);
        chip.appendChild(stopBtn);
        listEl.appendChild(chip);
      }
    }
  }

  /**
   * Redraws the Helm-style top-down enemy ship status SVG (shields, 10 RCS jets,
   * stern main drive, and 4 weapon indicators) plus any legacy diagram elements if present.
   *
   * @param {object|null} enemy - Opponent ship snapshot
   * @param {object|null} [myShip=null] - Own ship snapshot for sensor/nebula checks
   */
  updateEnemyDiagram(enemy, myShip = null) {
    if (typeof document === 'undefined') return;
    const report = buildEnemyDamageReport(enemy, myShip);

    const svg = document.getElementById('enemy-ship-diagram');
    const enemyHullKey = enemy?.hullClass || enemy?.shipClass;
    if (enemyHullKey) {
      applyHullDiagramLayout(svg, enemyHullKey, { prefix: 'enemy' });
    }
    const signalMsgEl = document.getElementById('enemy-diagram-signal-msg');
    const hullPctEl = document.getElementById('enemy-hull-pct');
    const hullOutlineEl = document.getElementById('enemy-hull-outline');
    const mainDriveEl = document.getElementById('enemy-main-drive');
    const rgLabelEl = document.getElementById('enemy-wpn-railgun-label');
    const enemyShieldStatusEl = document.getElementById('enemy-shield-status');

    if (!report.signal) {
      svg?.classList?.add('signal-lost');
      svg?.classList?.remove('no-shields');
      if (enemyShieldStatusEl) enemyShieldStatusEl.classList?.add('hidden');
      const label = getEnemySignalLabel(report, enemy, myShip);
      if (signalMsgEl) {
        signalMsgEl.textContent = label;
        signalMsgEl.classList?.remove('hidden', 'destroyed', 'nosignal');
        if (label === 'TARGET DESTROYED') signalMsgEl.classList?.add('destroyed');
        else if (label === 'NO SIGNAL') signalMsgEl.classList?.add('nosignal');
      }
      if (hullPctEl) {
        hullPctEl.textContent = 'HULL --%';
        hullPctEl.classList?.remove('nominal', 'damaged', 'offline');
        hullPctEl.classList?.add('unknown');
      }
      if (hullOutlineEl?.style) hullOutlineEl.style.stroke = '#64748b';
      if (rgLabelEl) {
        if (rgLabelEl.textContent !== 'RG') rgLabelEl.textContent = 'RG';
        rgLabelEl.classList?.remove('unequipped');
      }

      for (const quad of ENEMY_SHIELD_KEYS) {
        const arc = document.getElementById(`enemy-shield-${quad}`);
        if (!arc) continue;
        if (arc.style) {
          arc.style.stroke = '#64748b';
          if (arc.style.display === 'none') arc.style.display = '';
        }
        arc.classList?.remove('offline', 'unshielded');
        arc.setAttribute?.('data-pct', '0');
      }
      for (const nozzleKey of ENEMY_RCS_NOZZLE_KEYS) {
        setSvgLightState(findEnemyRcsLight(nozzleKey), 'unknown', false);
      }
      for (const wKey of ENEMY_WEAPON_KEYS) {
        const wEl = document.getElementById(`enemy-wpn-${wKey}`);
        setSvgLightState(wEl, 'unknown', false);
        wEl?.removeAttribute?.('data-label');
      }
      const laserLabelEl = document.getElementById('enemy-wpn-laser-label');
      if (laserLabelEl) {
        if (laserLabelEl.textContent !== 'LAS') laserLabelEl.textContent = 'LAS';
        laserLabelEl.classList?.remove('unequipped');
      }
      setSvgLightState(mainDriveEl, 'unknown', false);
    } else {
      svg?.classList?.remove('signal-lost');
      if (signalMsgEl) {
        signalMsgEl.classList?.add('hidden');
        signalMsgEl.classList?.remove('destroyed', 'nosignal');
      }
      if (hullPctEl) {
        hullPctEl.textContent = `HULL ${report.hullPct}%`;
        hullPctEl.classList?.remove('nominal', 'damaged', 'offline', 'unknown');
        hullPctEl.classList?.add(
          report.hullPct > 66 ? 'nominal' : (report.hullPct > 33 ? 'damaged' : 'offline')
        );
      }
      if (hullOutlineEl?.style) {
        hullOutlineEl.style.stroke = report.hullPct > 66 ? '' : (report.hullPct > 33 ? '#f59e0b' : '#ef4444');
      }

      const enemyHasShields = enemy?.hasShields !== false &&
        enemy?.shields?.hasShields !== false &&
        (!enemy?.hullClass || hullHasShields(enemy.hullClass));
      svg?.classList?.toggle?.('no-shields', !enemyHasShields);
      if (enemyShieldStatusEl) {
        if (!enemyHasShields) {
          enemyShieldStatusEl.classList?.remove('hidden');
          const shieldTxt = `NO SHIELDS · ARMOR ${Math.round(enemy?.armor ?? 180)}`;
          if (enemyShieldStatusEl.textContent !== shieldTxt) enemyShieldStatusEl.textContent = shieldTxt;
        } else {
          enemyShieldStatusEl.classList?.add('hidden');
        }
      }
      for (const quad of ENEMY_SHIELD_KEYS) {
        const arc = document.getElementById(`enemy-shield-${quad}`);
        if (!arc) continue;
        if (!enemyHasShields) {
          if (arc.style) {
            arc.style.stroke = 'none';
            arc.style.display = 'none';
          }
          arc.classList?.remove('offline');
          arc.classList?.add('unshielded');
          arc.setAttribute?.('data-pct', 'N/A');
          continue;
        }
        if (arc.style && arc.style.display === 'none') arc.style.display = '';
        arc.classList?.remove('unshielded');
        const hp = enemy?.shields?.hp?.[quad];
        const maxHp = enemy?.shields?.maxHp?.[quad];
        const online = enemy?.shields?.online ? enemy.shields.online[quad] !== false : true;
        if (arc.style) arc.style.stroke = getEnemyShieldLineColor(hp, maxHp, online);
        if (arc.classList) {
          if (online === false) arc.classList.add('offline');
          else arc.classList.remove('offline');
        }
        if (typeof arc.setAttribute === 'function') {
          const pct = Number.isFinite(hp) && Number.isFinite(maxHp) && maxHp > 0
            ? Math.round(Math.min(1, Math.max(0, hp / maxHp)) * 100)
            : 0;
          arc.setAttribute('data-pct', String(pct));
        }
      }

      const reactorDown = enemy?.reactorOnline === false || enemy?.powerMap?.reactorOnline === false;
      const hs = enemy?.hyperspace || {};
      const stage1Sec = hs.stage1Sec ?? (4.0 * ((enemy?.hullClass && hs.rebootCause !== 'ion_surge') ? getHullDescriptor(enemy.hullClass).ftl.rebootScale : 1.0));
      const rcsRestricted = hs.state === 'jumping' ||
        (hs.state === 'rebooting' && (hs.rebootTimer ?? 0) < stage1Sec) ||
        enemy?.wormhole?.state === 'transit';
      const rcsSystemPower = (reactorDown || rcsRestricted) ? 0 : (enemy?.powerMap?.rcs_thrusters ?? 1);
      const hasThrusters = Boolean(enemy?.thrusters);
      for (const nozzleKey of ENEMY_RCS_NOZZLE_KEYS) {
        const light = findEnemyRcsLight(nozzleKey);
        if (!light) continue;
        const thruster = enemy?.thrusters?.[nozzleKey];
        const status = hasThrusters
          ? getEnemyRcsJetStatus(thruster, rcsSystemPower)
          : (rcsSystemPower <= 0 ? 'offline' : 'nominal');
        const firing = Boolean(status !== 'offline' && thruster && (thruster.isFiring || (thruster.throttle || 0) > 0));
        setSvgLightState(light, status, firing);
      }

      const enemyLacksLasers = !hasShipLasers(enemy);
      const enemyHasRailgun = hasShipRailgun(enemy);
      for (const wKey of ENEMY_WEAPON_KEYS) {
        const wEl = document.getElementById(`enemy-wpn-${wKey}`);
        if (!wEl) continue;
        if (wKey === 'laser' && enemyLacksLasers) {
          setSvgLightState(wEl, 'unequipped', false);
          wEl.setAttribute?.('data-label', 'N/A');
        } else if (wKey === 'railgun' && !enemyHasRailgun) {
          setSvgLightState(wEl, 'unequipped', false);
          wEl.setAttribute?.('data-label', 'N/A');
        } else {
          const status = getEnemyWeaponStatus(wKey, enemy);
          const firing = status !== 'offline' && status !== 'unequipped' && isEnemyWeaponActive(wKey, enemy);
          setSvgLightState(wEl, status, firing);
          wEl.removeAttribute?.('data-label');
        }
      }
      const laserLabelEl = document.getElementById('enemy-wpn-laser-label');
      if (laserLabelEl) {
        const lasText = enemyLacksLasers ? 'N/A' : 'LAS';
        if (laserLabelEl.textContent !== lasText) laserLabelEl.textContent = lasText;
        if (enemyLacksLasers) laserLabelEl.classList?.add('unequipped');
        else laserLabelEl.classList?.remove('unequipped');
      }
      if (rgLabelEl) {
        const rgText = !enemyHasRailgun ? 'N/A' : hullCap(enemy?.hullClass, 'weapons.mainGunShort', 'RG');
        if (rgLabelEl.textContent !== rgText) rgLabelEl.textContent = rgText;
        if (!enemyHasRailgun) rgLabelEl.classList?.add('unequipped');
        else rgLabelEl.classList?.remove('unequipped');
      }

      if (mainDriveEl) {
        const driveStatus = getEnemyMainDriveStatus(enemy);
        const driveFiring = Boolean(
          driveStatus !== 'offline' &&
          enemy?.mainDrive?.isFiring === true &&
          (enemy.mainDrive.throttle || 0) > 0.01
        );
        setSvgLightState(mainDriveEl, driveStatus, driveFiring);
      }
    }

    // Legacy canvas & damage list fallback if present in older test harnesses
    const canvas = document.getElementById('enemy-diagram-canvas');
    if (canvas && typeof canvas.getContext === 'function') {
      const ctx = canvas.getContext('2d');
      if (ctx) drawEnemyDiagram(ctx, canvas.width, canvas.height, report, enemy);
    }

    const listEl = document.getElementById('enemy-damage-list');
    if (listEl) {
      const key = JSON.stringify(report.systems);
      if (this._enemyListKey !== key) {
        this._enemyListKey = key;
        listEl.innerHTML = '';
        for (const sys of report.systems) {
          const li = document.createElement('li');
          li.className = sys.status;
          const name = document.createElement('span');
          name.textContent = sys.label;
          const state = document.createElement('span');
          state.textContent = sys.text;
          li.appendChild(name);
          li.appendChild(state);
          listEl.appendChild(li);
        }
      }
    }
  }
}

const ENEMY_SHIELD_KEYS = ['fore', 'aft', 'port', 'starboard'];

export const ENEMY_SYSTEM_HEALTHY_THRESHOLD = 75;
export const ENEMY_RCS_NOZZLE_KEYS = [
  'bowPort', 'bowStarboard', 'sternPort', 'sternStarboard',
  'dorsalRoll', 'ventralRoll', 'bowDorsal', 'bowVentral', 'sternDorsal', 'sternVentral',
];
export const ENEMY_WEAPON_KEYS = ['railgun', 'laser', 'torpedo', 'flak'];

function setBadgeState(el, baseClasses, stateClasses) {
  if (!el) return;
  el.className = [...baseClasses, ...stateClasses].join(' ');
  if (el.classList && typeof el.classList.remove === 'function' && typeof el.classList.add === 'function') {
    el.classList.remove(
      'nominal', 'warning', 'alert', 'danger',
      'alert-flash-red', 'alert-flash-yellow'
    );
    el.classList.add(...stateClasses);
  }
}

function setSvgLightState(el, status, firing = false) {
  if (!el) return;
  if (el.classList) {
    el.classList.remove('nominal', 'damaged', 'offline', 'unknown', 'firing', 'destroyed', 'unequipped');
    el.classList.add(status);
    if (firing && status !== 'offline' && status !== 'unknown' && status !== 'unequipped') {
      el.classList.add('firing');
    }
  }
  if (typeof el.setAttribute === 'function') {
    el.setAttribute('data-status', status);
  }
}

function findEnemyRcsLight(nozzleKey) {
  let light = document.getElementById(`enemy-rcs-${nozzleKey}`);
  if (!light) {
    const kebab = nozzleKey.replace(/([A-Z])/g, '-$1').toLowerCase();
    light = document.getElementById(`enemy-rcs-${kebab}`);
  }
  return light;
}

/**
 * Line colour for one enemy shield quadrant arc: green (full) -> yellow (half) -> red (empty).
 * Unpowered quadrants are red; missing data is neutral grey.
 *
 * @param {number} hp
 * @param {number} maxHp
 * @param {boolean} [online=true]
 * @returns {string}
 */
export function getEnemyShieldLineColor(hp, maxHp, online = true) {
  if (!Number.isFinite(hp) || !Number.isFinite(maxHp) || maxHp <= 0) return '#64748b';
  if (online === false) return '#ef4444';
  const frac = Math.min(1, Math.max(0, hp / maxHp));
  return `hsl(${Math.round(120 * frac)}, 85%, 55%)`;
}

/**
 * Light status for one enemy RCS jet: 'nominal' (green), 'damaged' (yellow), or
 * 'offline' (red: destroyed, unpowered, or the RCS system has no power).
 *
 * @param {object} thruster
 * @param {number} [rcsSystemPower=1]
 * @returns {'nominal'|'damaged'|'offline'}
 */
export function getEnemyRcsJetStatus(thruster, rcsSystemPower = 1) {
  if (!thruster || !(thruster.health > 0) || thruster.powered === false || rcsSystemPower <= 0) {
    return 'offline';
  }
  if (thruster.health < ENEMY_SYSTEM_HEALTHY_THRESHOLD) return 'damaged';
  return 'nominal';
}

/**
 * Light status for one enemy weapon system: 'nominal', 'damaged', or 'offline'.
 *
 * @param {'laser'|'railgun'|'torpedo'|'flak'} weaponKey
 * @param {object|null} enemy
 * @returns {'nominal'|'damaged'|'offline'}
 */
export function getEnemyWeaponStatus(weaponKey, enemy) {
  if (!enemy) return 'offline';
  const weaponsOnline = enemy.weaponsOnline !== false;
  const reactorDown = enemy.reactorOnline === false || enemy.powerMap?.reactorOnline === false;
  const w = enemy.weapons || {};
  const pm = enemy.powerMap || {};
  const thermal = enemy.thermal || {};

  if (weaponKey === 'laser') {
    if (!hasShipLasers(enemy)) return 'unequipped';
    const turrets = Array.isArray(w.turrets) && w.turrets.length > 0 ? w.turrets : null;
    const hasPerTurretPwr = PER_TURRET_LASER_SYSTEM_KEYS.some(k => k in pm);
    if (turrets || hasPerTurretPwr) {
      if (!weaponsOnline || reactorDown) return 'offline';
      const fallbackKeys = isHull(enemy.hullClass, 'galactica') ? GALACTICA_LASER_SYSTEM_KEYS : YAMATO_LASER_SYSTEM_KEYS; // ship-specific: Galactica vs Yamato laser system keys
      const items = turrets || fallbackKeys.map((key) => ({ systemKey: key, health: 100 }));
      let active = 0;
      let anyImpaired = false;
      for (const tr of items) {
        const key = tr.systemKey;
        const tPwr = key && (key in pm) ? (pm[key] ?? 0) : (hasPerTurretPwr ? 0 : (pm.weapons_laser ?? 1));
        const tHp = tr.health ?? 100;
        const tOv = Boolean(tr.overheated);
        const tOnline = !tr.failed && tr.powered !== false && tPwr > 0 && tHp > 0;
        if (!tOnline) {
          anyImpaired = true;
        } else {
          active++;
          if (tHp < ENEMY_SYSTEM_HEALTHY_THRESHOLD || tOv) anyImpaired = true;
        }
      }
      if (active === 0) return 'offline';
      if (anyImpaired) return 'damaged';
      return 'nominal';
    }
    const health = w.laserHealth ?? w.laserHardware?.health ?? 100;
    const power = reactorDown ? 0 : (pm.weapons_laser ?? 1);
    const overheated = Boolean(w.overheated || thermal.laser?.overheated);
    if (!weaponsOnline || power <= 0 || !(health > 0)) return 'offline';
    if (health < ENEMY_SYSTEM_HEALTHY_THRESHOLD || overheated) return 'damaged';
    return 'nominal';
  }

  if (weaponKey === 'railgun') {
    if (!hasShipRailgun(enemy)) return 'unequipped';
    const health = w.railgunHealth ?? w.railgunHardware?.health ?? 100;
    const jammed = Boolean(w.railgunJammed);
    const power = reactorDown ? 0 : (pm.weapons_railgun ?? 1);
    const charged = (w.chargeProgress ?? 0) >= 1.0;
    const overheated = Boolean(w.railgunOverheated || thermal.railgun?.overheated);
    if (!weaponsOnline || !(health > 0) || jammed || (power <= 0 && !charged)) return 'offline';
    if ((power <= 0 && charged) || health < ENEMY_SYSTEM_HEALTHY_THRESHOLD || overheated) return 'damaged';
    return 'nominal';
  }

  if (weaponKey === 'torpedo') {
    const health = w.torpedoHealth ?? w.torpedoHardware?.health ?? 100;
    const power = reactorDown ? 0 : (pm.weapons_torpedo ?? 1);
    const overheated = Boolean(w.torpedoOverheated || thermal.torpedo?.overheated);
    const empty = typeof w.magazine === 'number' && w.magazine <= 0;
    if (!weaponsOnline || power <= 0 || !(health > 0) || empty) return 'offline';
    if (health < ENEMY_SYSTEM_HEALTHY_THRESHOLD || overheated) return 'damaged';
    return 'nominal';
  }

  if (weaponKey === 'flak') {
    if (!hasShipFlak(enemy)) return 'unequipped';
    const hasSideKeys = 'weapons_flak_port' in pm || 'weapons_flak_starboard' in pm;
    if (w.flakSides || hasSideKeys) {
      if (!weaponsOnline || reactorDown) return 'offline';
      let active = 0;
      let anyImpaired = false;
      for (const side of ['port', 'starboard']) {
        const sObj = w.flakSides?.[side];
        const key = `weapons_flak_${side}`;
        const sPwr = sObj?.power ?? (key in pm ? (pm[key] ?? 0) : (hasSideKeys ? 0 : (pm.weapons_flak ?? 1)));
        const sHp = sObj?.health ?? 100;
        const sOv = Boolean(sObj?.overheated);
        const sOnline = !sObj?.failed && sObj?.online !== false && sPwr > 0 && sHp > 0;
        if (!sOnline) {
          anyImpaired = true;
        } else {
          active++;
          if (sHp < ENEMY_SYSTEM_HEALTHY_THRESHOLD || sOv) anyImpaired = true;
        }
      }
      if (active === 0) return 'offline';
      if (anyImpaired) return 'damaged';
      return 'nominal';
    }
    const health = w.flakHealth ?? w.flakHardware?.health ?? 100;
    const power = reactorDown ? 0 : (pm.weapons_flak ?? 1);
    const cMap = pm.coolantMap ?? pm.coolant;
    const coolant = cMap ? (cMap.weapons_flak ?? 0) : 1;
    if (!weaponsOnline || w.flakOnline === false || power <= 0 || coolant <= 0 || !(health > 0)) return 'offline';
    if (health < ENEMY_SYSTEM_HEALTHY_THRESHOLD) return 'damaged';
    return 'nominal';
  }

  return 'offline';
}

/**
 * Returns true while an enemy weapon is actively firing or charging (for glow highlight).
 *
 * @param {'laser'|'railgun'|'torpedo'|'flak'} weaponKey
 * @param {object|null} enemy
 * @returns {boolean}
 */
export function isEnemyWeaponActive(weaponKey, enemy) {
  if (!enemy || !enemy.weapons) return false;
  const w = enemy.weapons;
  if (weaponKey === 'laser') {
    if (!hasShipLasers(enemy)) return false;
    return (w.cooldown ?? 0) > 0 || (Array.isArray(w.turrets) && w.turrets.some((t) => Boolean(t?.firing)));
  }
  if (weaponKey === 'railgun') {
    if (!hasShipRailgun(enemy)) return false;
    return Boolean(w.charging) || (w.chargeProgress ?? 0) >= 0.1;
  }
  return false;
}

/**
 * Light status for the enemy Main Drive bar: 'nominal', 'damaged', or 'offline'.
 *
 * @param {object|null} enemy
 * @returns {'nominal'|'damaged'|'offline'}
 */
export function getEnemyMainDriveStatus(enemy) {
  if (!enemy) return 'offline';
  const health = enemy.mainDrive?.health ?? 100;
  const powered = enemy.mainDrive?.powered !== false;
  const reactorDown = enemy.reactorOnline === false || enemy.powerMap?.reactorOnline === false;
  const power = reactorDown ? 0 : (enemy.powerMap?.main_drive ?? 1);
  const overheated = Boolean(enemy.mainDrive?.overheated || enemy.thermal?.mainDrive?.overheated);
  const hs = enemy.hyperspace || {};
  const stage1Sec = hs.stage1Sec ?? (4.0 * (hs.rebootCause !== 'ion_surge' ? hullCap(enemy?.hullClass, 'ftl.rebootScale', 1) : 1));
  const restricted = hs.state === 'jumping' ||
    (hs.state === 'rebooting' && (hs.rebootTimer ?? 0) < stage1Sec) ||
    enemy.wormhole?.state === 'transit';
  if (restricted || !powered || power <= 0 || !(health > 0)) return 'offline';
  if (health < ENEMY_SYSTEM_HEALTHY_THRESHOLD || overheated) return 'damaged';
  return 'nominal';
}

/**
 * Returns the short overlay text displayed on the enemy ship diagram when signal is unavailable.
 *
 * @param {object|null} report
 * @param {object|null} enemy
 * @param {object|null} myShip
 * @returns {string}
 */
export function getEnemySignalLabel(report, enemy, myShip) {
  if (myShip?.sensorsOnline === false) return 'SENSORS OFFLINE';
  if (enemy?.hyperspace?.state === 'jumping') return 'TARGET IN WARP';
  if (enemy?.destroyed) return 'TARGET DESTROYED';
  if (report?.obscured) return 'SIGNAL OBSCURED';
  return 'NO SIGNAL';
}

const TURRET_PIP_STATES = ['on-target', 'slewing', 'below-deck', 'out-of-arc'];
const TURRET_BELOW_DECK_ELEV = 0.02;
const YAMATO_PIP_SLOTS = [
  ['laser_f1', 'F1'],
  ['laser_f2', 'F2'],
  ['laser_f3', 'F3'],
  ['laser_a1', 'A1'],
  ['laser_a2', 'A2'],
];
const NEBULON_PIP_SLOTS = [
  ['laser_fwd_dorsal', 'FD'],
  ['laser_fwd_ventral', 'FV'],
  ['laser_broadside_port', 'LP'],
  ['laser_broadside_stbd', 'RS'],
];
const NX01_PIP_SLOTS = NX01_TURRETS.map((t) => [t.id, t.label || t.id]);
const GALACTICA_PIP_SLOTS = [
  ['weapons_laser_fore', 'FORE'],
  ['weapons_laser_port_fwd', 'PF'],
  ['weapons_laser_port_aft', 'PA'],
  ['weapons_laser_stbd_fwd', 'SF'],
  ['weapons_laser_stbd_aft', 'SA'],
];
const RAILGUN_ROW_DEFAULT = { name: 'HEAVY HYPERION RAILGUN', status: '900 m/s ARMOR-PIERCING', button: 'CHARGE & RELEASE RAILGUN' };
const RAILGUN_ROW_NEBULON = { name: 'SPINAL CHIN RAILGUN', status: '900 m/s · FIXED BOW ±9° · 360 DMG', button: 'CHARGE & FIRE RAILGUN' };
const RAILGUN_ROW_ROCINANTE = { name: 'FIXED BOW RAILGUN', status: '900 m/s · +25% DMG & ROF · FIXED BOW', button: 'CHARGE & FIRE RAILGUN' };
const RAILGUN_ROW_MAIN_GUN = { name: 'MAIN GUN', status: 'FIXED BOW MOUNT', button: 'CHARGE & FIRE MAIN GUN' };
const RAILGUN_ROW_UNEQUIPPED = { name: 'RAILGUN', status: 'RAILGUN: UNEQUIPPED', button: 'UNEQUIPPED' };

/**
 * Returns the turret pip state for one dreadnought laser turret snapshot entry.
 * Exactly one state applies: on-target, slewing (in arc, not yet on target),
 * below-deck (out of arc at the elevation floor), otherwise out-of-arc.
 *
 * @param {{ inArc?: boolean, onTarget?: boolean, elev?: number }} [turret]
 * @returns {'on-target'|'slewing'|'below-deck'|'out-of-arc'}
 */
export function getTurretPipState(turret) {
  if (!turret) return 'out-of-arc';
  if (turret.onTarget) return 'on-target';
  if (turret.inArc) return 'slewing';
  if ((turret.elev ?? 0) <= TURRET_BELOW_DECK_ELEV) return 'below-deck';
  return 'out-of-arc';
}

/**
 * Formats a main-gun bore alignment error (radians) as "ERR 3.2°".
 *
 * @param {number} alignErrRad
 * @returns {string}
 */
export function formatMainGunError(alignErrRad) {
  if (!Number.isFinite(alignErrRad)) return 'ERR --.-°';
  return `ERR ${(alignErrRad * 180 / Math.PI).toFixed(1)}°`;
}

/**
 * Builds a display-ready damage report for an enemy ship snapshot.
 *
 * @param {object|null} enemy
 * @param {object|null} [myShip=null]
 * @returns {{signal: boolean, obscured: boolean, hullPct: number, shields: object, systems: Array<{label: string, status: string, text: string}>}}
 */
export function buildEnemyDamageReport(enemy, myShip = null) {
  const empty = {
    signal: false,
    obscured: false,
    hullPct: 0,
    shields: {},
    systems: [{ label: 'NO TARGET SIGNAL', status: 'offline', text: '--' }],
  };
  if (myShip?.sensorsOnline === false) {
    return {
      ...empty,
      obscured: true,
      systems: [{ label: 'TARGETING OFFLINE — REBOOTING', status: 'offline', text: '--' }],
    };
  }
  if (enemy?.hyperspace?.state === 'jumping') {
    return {
      ...empty,
      obscured: true,
      systems: [{ label: 'TARGET IN WARP', status: 'offline', text: '--' }],
    };
  }
  if (enemy?.destroyed) {
    return {
      ...empty,
      systems: [{ label: 'TARGET DESTROYED', status: 'offline', text: '--' }],
    };
  }
  const obscured = Boolean(
    myShip?.targetAvailable === false ||
    myShip?.inNebula === true ||
    myShip?.targetHiddenInNebula === true ||
    myShip?.enemyHidden === true ||
    myShip?.enemyHiddenInNebula === true ||
    enemy?.inNebula === true ||
    enemy?.enemyHiddenInNebula === true
  );
  if (obscured) {
    return {
      ...empty,
      obscured: true,
      systems: [{ label: 'SIGNAL OBSCURED / NEBULA', status: 'offline', text: '--' }],
    };
  }
  if (!enemy) return empty;

  const pct = (v, max) => (max > 0 ? Math.max(0, Math.min(100, Math.round((v / max) * 100))) : 0);
  const enemyHasShields = enemy.hasShields !== false &&
    enemy.shields?.hasShields !== false &&
    (!enemy.hullClass || hullHasShields(enemy.hullClass));
  const enemyHasRailgun = hasShipRailgun(enemy);
  const shields = {};
  for (const key of ENEMY_SHIELD_KEYS) {
    if (!enemyHasShields) {
      shields[key] = { pct: 0, online: false, unshielded: true };
      continue;
    }
    const hp = enemy.shields?.hp?.[key] ?? 0;
    const max = enemy.shields?.maxHp?.[key] ?? 100;
    const online = enemy.shields?.online ? enemy.shields.online[key] !== false : true;
    shields[key] = { pct: online ? pct(hp, max) : 0, online };
  }

  const systems = [];
  if (enemy.reactorOnline === false || enemy.powerMap?.reactorOnline === false) {
    systems.push({ label: 'REACTOR', status: 'offline', text: 'OFFLINE' });
  }

  const reportSystem = (label, { health, jammed = false, overheated = false, unpowered = false } = {}) => {
    if (health !== undefined && health !== null && health <= 0) {
      systems.push({ label, status: 'offline', text: 'OFFLINE' });
      return;
    }
    const flags = [];
    if (jammed) flags.push('JAMMED');
    if (unpowered) flags.push('UNPOWERED');
    if (overheated) flags.push('OVERHEATED');

    const hasDmg = health !== undefined && health !== null && health < 100;
    if (flags.length > 0 && hasDmg) {
      systems.push({ label, status: 'offline', text: `${flags[0]} ${Math.round(health)}%` });
    } else if (flags.length > 0) {
      const sev = jammed || unpowered ? 'offline' : 'warning';
      systems.push({ label, status: sev, text: flags.join(' / ') });
    } else if (hasDmg && health <= 50) {
      systems.push({ label, status: 'offline', text: `CRITICAL ${Math.round(health)}%` });
    } else if (hasDmg) {
      systems.push({ label, status: 'warning', text: `DAMAGED ${Math.round(health)}%` });
    }
  };

  reportSystem('MAIN DRIVE', {
    health: enemy.mainDrive?.health,
    overheated: Boolean(enemy.mainDrive?.overheated || enemy.thermal?.mainDrive?.overheated),
    unpowered: enemy.powerMap?.main_drive !== undefined && enemy.powerMap.main_drive <= 0,
  });

  const thrusters = Object.values(enemy.thrusters || {});
  const rcsOverheated = Boolean(enemy.thermal?.rcs?.overheated);
  const rcsUnpowered = enemy.powerMap?.rcs_thrusters !== undefined && enemy.powerMap.rcs_thrusters <= 0;
  if (thrusters.length) {
    const down = thrusters.filter((t) => (t?.health ?? 100) <= 0).length;
    const hurt = thrusters.filter((t) => (t?.health ?? 100) < 100).length;
    if (down === thrusters.length) systems.push({ label: 'RCS THRUSTERS', status: 'offline', text: 'OFFLINE' });
    else if (down > 0) systems.push({ label: 'RCS THRUSTERS', status: 'offline', text: `${down}/${thrusters.length} DOWN` });
    else if (rcsUnpowered) systems.push({ label: 'RCS THRUSTERS', status: 'offline', text: 'UNPOWERED' });
    else if (rcsOverheated) systems.push({ label: 'RCS THRUSTERS', status: 'warning', text: 'OVERHEATED' });
    else if (hurt > 0) systems.push({ label: 'RCS THRUSTERS', status: 'warning', text: 'DAMAGED' });
  } else if (rcsUnpowered || rcsOverheated) {
    reportSystem('RCS THRUSTERS', { overheated: rcsOverheated, unpowered: rcsUnpowered });
  }

  const isYamatoEnemy = isHull(enemy.hullClass, 'yamato'); // ship-specific: Yamato enemy diagram
  const enemyLacksLasers = hullCap(enemy.hullClass, 'weapons.hasLasers', true) === false || enemy.weapons?.hasLasers === false;
  const enemyTurrets = Array.isArray(enemy.weapons?.turrets) && enemy.weapons.turrets.length > 0 ? enemy.weapons.turrets : null;
  if (!enemyLacksLasers && enemyTurrets) {
    const pm = enemy.powerMap || {};
    const hasPerTurret = PER_TURRET_LASER_SYSTEM_KEYS.some(k => k in pm);
    let offlineCount = 0;
    let damagedCount = 0;
    let overheatedCount = 0;
    let minHealth = 100;
    for (const tr of enemyTurrets) {
      const hp = tr.health ?? 100;
      const key = tr.systemKey;
      const pwr = key && (key in pm) ? (pm[key] ?? 0) : (hasPerTurret ? 0 : (pm.weapons_laser ?? 1));
      if (hp < minHealth) minHealth = hp;
      if (tr.failed || hp <= 0 || tr.powered === false || pwr <= 0) {
        offlineCount++;
      } else if (tr.overheated) {
        overheatedCount++;
      } else if (hp < 100) {
        damagedCount++;
      }
    }
    if (offlineCount >= enemyTurrets.length) {
      systems.push({ label: 'LASER TURRETS', status: 'offline', text: 'OFFLINE' });
    } else if (offlineCount > 0) {
      systems.push({ label: 'LASER TURRETS', status: 'warning', text: `${enemyTurrets.length - offlineCount}/${enemyTurrets.length} ACTIVE` });
    } else if (overheatedCount > 0) {
      systems.push({ label: 'LASER TURRETS', status: 'warning', text: 'OVERHEATED' });
    } else if (damagedCount > 0) {
      reportSystem('LASER TURRETS', { health: minHealth });
    }
  } else if (!enemyLacksLasers) {
    reportSystem(isYamatoEnemy ? 'LASER TURRETS' : 'PULSE LASERS', {
      health: enemy.weapons?.laserHealth,
      overheated: Boolean(enemy.weapons?.overheated || enemy.thermal?.laser?.overheated),
      unpowered: enemy.powerMap?.weapons_laser !== undefined && enemy.powerMap.weapons_laser <= 0,
    });
  }

  if (enemyHasRailgun) {
    reportSystem(isYamatoEnemy ? 'MAIN GUN' : 'RAILGUN', {
      health: enemy.weapons?.railgunHealth,
      jammed: Boolean(enemy.weapons?.railgunJammed),
      overheated: Boolean(enemy.weapons?.railgunOverheated || enemy.thermal?.railgun?.overheated),
      unpowered: enemy.powerMap?.weapons_railgun !== undefined && enemy.powerMap.weapons_railgun <= 0,
    });
  }

  reportSystem('TORPEDO TUBE', {
    health: enemy.weapons?.torpedoHealth,
    overheated: Boolean(enemy.weapons?.torpedoOverheated || enemy.thermal?.torpedo?.overheated),
    unpowered: enemy.powerMap?.weapons_torpedo !== undefined && enemy.powerMap.weapons_torpedo <= 0,
  });

  if (enemy.weapons?.flakSides) {
    const pSide = enemy.weapons.flakSides.port || {};
    const sSide = enemy.weapons.flakSides.starboard || {};
    const pOff = Boolean(pSide.failed || (pSide.health ?? 100) <= 0 || (pSide.power ?? 1) <= 0 || pSide.online === false);
    const sOff = Boolean(sSide.failed || (sSide.health ?? 100) <= 0 || (sSide.power ?? 1) <= 0 || sSide.online === false);
    const minFlakHp = Math.min(pSide.health ?? 100, sSide.health ?? 100);
    if (pOff && sOff) {
      systems.push({ label: 'FLAK CANNONS', status: 'offline', text: 'OFFLINE' });
    } else if (pOff || sOff) {
      systems.push({ label: 'FLAK CANNONS', status: 'warning', text: pOff ? 'PORT OFFLINE' : 'STBD OFFLINE' });
    } else if (pSide.overheated || sSide.overheated) {
      systems.push({ label: 'FLAK CANNONS', status: 'warning', text: 'OVERHEATED' });
    } else if (minFlakHp < 100) {
      reportSystem('FLAK CANNONS', { health: minFlakHp });
    }
  } else {
    const flakNoPower = enemy.powerMap?.weapons_flak !== undefined && enemy.powerMap.weapons_flak <= 0;
    reportSystem('FLAK CANNONS', {
      health: enemy.weapons?.flakHealth ?? enemy.weapons?.flakHardware?.health,
      overheated: Boolean(enemy.weapons?.flakOverheated || enemy.thermal?.flak?.overheated),
      unpowered: Boolean(enemy.weapons?.flakOnline === false || flakNoPower || enemy.thermal?.flak?.failed),
    });
  }

  if (enemyHasShields) {
    for (const key of ENEMY_SHIELD_KEYS) {
      if (!shields[key].online) {
        systems.push({ label: `${key.toUpperCase()} SHIELD`, status: 'offline', text: 'UNPOWERED' });
      } else if (shields[key].pct <= 0) {
        systems.push({ label: `${key.toUpperCase()} SHIELD`, status: 'offline', text: 'COLLAPSED' });
      }
    }
    const shieldOverheatedRaw = enemy.thermal?.shields?.overheated;
    const anyShieldOverheated = typeof shieldOverheatedRaw === 'boolean'
      ? shieldOverheatedRaw
      : Boolean(shieldOverheatedRaw && typeof shieldOverheatedRaw === 'object' && Object.values(shieldOverheatedRaw).some(Boolean));
    if (anyShieldOverheated) {
      systems.push({ label: 'SHIELD EMITTERS', status: 'warning', text: 'OVERHEATED' });
    }
  }

  let broken = 0;
  for (const row of enemy.grid?.tiles || []) {
    for (const tile of row || []) {
      if (tile?.status === 'broken') broken++;
    }
  }
  if (broken > 0) systems.push({ label: 'POWER CONDUITS', status: 'warning', text: `${broken} BROKEN` });

  if (systems.length === 0) systems.push({ label: 'ALL SYSTEMS', status: 'nominal', text: 'NOMINAL' });

  const hullPct = pct(enemy.hullHp ?? 0, enemy.maxHullHp ?? 1000);
  return {
    signal: true,
    obscured: false,
    hasShields: enemyHasShields,
    hasRailgun: enemyHasRailgun,
    hullPct,
    shields,
    systems,
  };
}

/**
 * Draws the top-down enemy diagram (nose up): hull silhouette tinted by hull integrity,
 * four shield arcs colored by strength (skipped for unshielded hulls), and engine glow state.
 */
export function drawEnemyDiagram(ctx, width, height, report, enemy) {
  ctx.clearRect(0, 0, width, height);
  if (!report.signal) {
    ctx.fillStyle = report.obscured ? '#f59e0b' : '#64748b';
    ctx.font = 'bold 11px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const msg = report.obscured ? 'NEBULA OBSCURED' : (enemy?.destroyed ? 'TARGET DESTROYED' : 'NO SIGNAL');
    ctx.fillText(msg, width / 2, height / 2);
    return;
  }

  const cx = width / 2;
  const cy = height / 2;
  const baseScale = Math.min(width / 240, height / 190);
  const scaleByClass = { rocinante: 0.72, nebulon_b: 0.86, nx01: 0.90, yamato: 1.0, galactica: 1.0 };
  const isYamato = isHull(enemy?.hullClass, 'yamato'); // ship-specific: Yamato enemy diagram
  const isGalactica = isHull(enemy?.hullClass, 'galactica'); // ship-specific: Galactica enemy diagram
  const isNebulon = isHull(enemy?.hullClass, 'nebulon_b'); // ship-specific: Nebulon enemy diagram
  const isNx01 = isHull(enemy?.hullClass, 'nx01'); // ship-specific: NX-01 enemy diagram
  const hasShields = report.hasShields !== false &&
    enemy?.hasShields !== false &&
    enemy?.shields?.hasShields !== false &&
    (!enemy?.hullClass || hullHasShields(enemy.hullClass));
  const s = (scaleByClass[enemy?.hullClass] || 0.86) * baseScale;
  // Dreadnought: elongated 333 m hull (7:1), so the shield ellipse is long and narrow too.
  const rx = (isYamato ? 24 : 58) * s;
  const ry = (isYamato ? 84 : 62) * s;

  const strengthColor = (p, online) => {
    if (!online || p <= 0) return '#475569';
    if (p > 66) return '#38bdf8';
    if (p > 33) return '#f59e0b';
    return '#ef4444';
  };

  if (hasShields) {
    // Shield arcs: nose up, so fore = top, aft = bottom, port = left, starboard = right.
    const arcs = [
      { key: 'fore', a0: -Math.PI * 0.75, a1: -Math.PI * 0.25, lx: cx, ly: Math.max(10, cy - ry - 13) },
      { key: 'starboard', a0: -Math.PI * 0.25, a1: Math.PI * 0.25, lx: Math.min(width - 20, cx + rx + 18), ly: cy },
      { key: 'aft', a0: Math.PI * 0.25, a1: Math.PI * 0.75, lx: cx, ly: Math.min(height - 10, cy + ry + 13) },
      { key: 'port', a0: Math.PI * 0.75, a1: Math.PI * 1.25, lx: Math.max(20, cx - rx - 18), ly: cy },
    ];
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.font = 'bold 10px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const arc of arcs) {
      const sh = report.shields[arc.key];
      if (!sh) continue;
      const color = strengthColor(sh.pct, sh.online);
      ctx.strokeStyle = color;
      ctx.globalAlpha = sh.online && sh.pct > 0 ? 0.35 + 0.65 * (sh.pct / 100) : 0.4;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, arc.a0 + 0.08, arc.a1 - 0.08);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = color;
      ctx.fillText(sh.online ? `${sh.pct}%` : 'OFF', arc.lx, arc.ly);
    }
  }

  // Hull silhouette (nose up), tinted by hull integrity
  const hullColor = report.hullPct > 66 ? '#94a3b8' : (report.hullPct > 33 ? '#d97706' : '#dc2626');
  ctx.fillStyle = hullColor;
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 1.5;
  if (isNx01) {
    // Enterprise NX-01: twin outboard warp nacelles, twin aft booms + swept pylons, circular forward saucer
    for (const side of [-1, 1]) {
      // Outboard warp nacelle
      ctx.beginPath();
      ctx.moveTo(cx + side * 26 * s, cy - 4 * s);
      ctx.lineTo(cx + side * 23 * s, cy + 2 * s);
      ctx.lineTo(cx + side * 23 * s, cy + 44 * s);
      ctx.lineTo(cx + side * 25 * s, cy + 48 * s);
      ctx.lineTo(cx + side * 27 * s, cy + 48 * s);
      ctx.lineTo(cx + side * 29 * s, cy + 44 * s);
      ctx.lineTo(cx + side * 29 * s, cy + 2 * s);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Aft boom + swept pylon
      ctx.beginPath();
      ctx.moveTo(cx + side * 5 * s, cy - 2 * s);
      ctx.lineTo(cx + side * 11 * s, cy - 2 * s);
      ctx.lineTo(cx + side * 11 * s, cy + 11 * s);
      ctx.lineTo(cx + side * 24 * s, cy + 21 * s);
      ctx.lineTo(cx + side * 24 * s, cy + 28 * s);
      ctx.lineTo(cx + side * 11 * s, cy + 20 * s);
      ctx.lineTo(cx + side * 11 * s, cy + 32 * s);
      ctx.lineTo(cx + side * 5 * s, cy + 32 * s);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    // Circular forward saucer
    ctx.beginPath();
    ctx.arc(cx, cy - 22 * s, 26 * s, 0, Math.PI * 2);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else {
    ctx.beginPath();
    if (isGalactica) {
      // Galactica Battlestar: alligator head, twin outrigger flight pods, aft engine hull
      const half = 68 * s;
      ctx.moveTo(cx - 10 * s, cy - half);
      ctx.lineTo(cx + 10 * s, cy - half);
      ctx.lineTo(cx + 15 * s, cy - half * 0.55);
      ctx.lineTo(cx + 10 * s, cy - half * 0.40);
      ctx.lineTo(cx + 28 * s, cy - half * 0.35);
      ctx.lineTo(cx + 28 * s, cy + half * 0.50);
      ctx.lineTo(cx + 16 * s, cy + half * 0.55);
      ctx.lineTo(cx + 18 * s, cy + half);
      ctx.lineTo(cx - 18 * s, cy + half);
      ctx.lineTo(cx - 16 * s, cy + half * 0.55);
      ctx.lineTo(cx - 28 * s, cy + half * 0.50);
      ctx.lineTo(cx - 28 * s, cy - half * 0.35);
      ctx.lineTo(cx - 10 * s, cy - half * 0.40);
      ctx.lineTo(cx - 15 * s, cy - half * 0.55);
    } else if (isYamato) {
      // Long, narrow capital hull: 140 x 20 at scale 1, pointed bow, blunt stern.
      const half = 70 * s;
      const hw = 10 * s;
      ctx.moveTo(cx, cy - half);
      ctx.lineTo(cx + hw * 0.55, cy - half * 0.82);
      ctx.lineTo(cx + hw, cy - half * 0.55);
      ctx.lineTo(cx + hw, cy + half * 0.78);
      ctx.lineTo(cx + hw * 0.8, cy + half);
      ctx.lineTo(cx - hw * 0.8, cy + half);
      ctx.lineTo(cx - hw, cy + half * 0.78);
      ctx.lineTo(cx - hw, cy - half * 0.55);
      ctx.lineTo(cx - hw * 0.55, cy - half * 0.82);
    } else if (isNebulon) {
      // EF76 Nebulon-B Escort Frigate: hammerhead forward pod, narrow spar, flared stern engine block
      const half = 44 * s;
      ctx.moveTo(cx, cy - half);
      ctx.lineTo(cx + 7 * s, cy - half * 0.88);
      ctx.lineTo(cx + 13 * s, cy - half * 0.62);
      ctx.lineTo(cx + 12 * s, cy - half * 0.36);
      ctx.lineTo(cx + 3.2 * s, cy - half * 0.22);
      ctx.lineTo(cx + 3.2 * s, cy + half * 0.44);
      ctx.lineTo(cx + 10 * s, cy + half * 0.68);
      ctx.lineTo(cx + 10.5 * s, cy + half * 0.88);
      ctx.lineTo(cx + 8 * s, cy + half);
      ctx.lineTo(cx - 8 * s, cy + half);
      ctx.lineTo(cx - 10.5 * s, cy + half * 0.88);
      ctx.lineTo(cx - 10 * s, cy + half * 0.68);
      ctx.lineTo(cx - 3.2 * s, cy + half * 0.44);
      ctx.lineTo(cx - 3.2 * s, cy - half * 0.22);
      ctx.lineTo(cx - 12 * s, cy - half * 0.36);
      ctx.lineTo(cx - 13 * s, cy - half * 0.62);
      ctx.lineTo(cx - 7 * s, cy - half * 0.88);
    } else {
      ctx.moveTo(cx, cy - 46 * s);
      ctx.lineTo(cx + 12 * s, cy - 15 * s);
      ctx.lineTo(cx + 26 * s, cy + 12 * s);
      ctx.lineTo(cx + 19 * s, cy + 38 * s);
      ctx.lineTo(cx - 19 * s, cy + 38 * s);
      ctx.lineTo(cx - 26 * s, cy + 12 * s);
      ctx.lineTo(cx - 12 * s, cy - 15 * s);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  // Engine glow: red if main drive damaged, offline, or unpowered
  const driveHealth = enemy?.mainDrive?.health ?? 100;
  const driveUnpowered = enemy?.mainDrive?.powered === false ||
    (enemy?.powerMap?.main_drive !== undefined && enemy.powerMap.main_drive <= 0);
  const glowY = isGalactica ? cy + 68 * s : (isYamato ? cy + 70 * s : (isNebulon ? cy + 44 * s : (isNx01 ? cy + 32 * s : cy + 38 * s)));
  const glowHalfW = isGalactica ? 14 * s : (isYamato ? 7 * s : (isNebulon ? 8 * s : (isNx01 ? 3 * s : 10 * s)));
  ctx.fillStyle = (driveHealth <= 0 || driveUnpowered) ? '#ef4444' : (driveHealth < 100 ? '#f59e0b' : '#38bdf8');
  if (isNx01) {
    ctx.fillRect(cx - 8 * s - glowHalfW, glowY, glowHalfW * 2, 5 * s);
    ctx.fillRect(cx + 8 * s - glowHalfW, glowY, glowHalfW * 2, 5 * s);
  } else {
    ctx.fillRect(cx - glowHalfW, glowY, glowHalfW * 2, 5 * s);
  }

  // Hull integrity readout with dark backdrop outline for legibility on narrow hulls
  ctx.font = 'bold 10px monospace';
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 3;
  ctx.strokeText(`HULL ${report.hullPct}%`, cx, cy + 3);
  ctx.fillStyle = '#f8fafc';
  ctx.fillText(`HULL ${report.hullPct}%`, cx, cy + 3);
}

/**
 * Computes the 5 corner points of a regular pentagon centered at (cx, cy).
 *
 * @param {number} cx
 * @param {number} cy
 * @param {number} radius
 * @param {number} [rotationRad=0]
 * @returns {Array<{ x: number, y: number }>}
 */
export function getPentagonVertices(cx, cy, radius, rotationRad = 0) {
  const pts = [];
  for (let i = 0; i < 5; i++) {
    const a = rotationRad + (i * (Math.PI * 2)) / 5 - Math.PI / 2;
    pts.push({
      x: cx + Math.cos(a) * radius,
      y: cy + Math.sin(a) * radius,
    });
  }
  return pts;
}

/**
 * Computes the 3 corner points of an upward-pointing equilateral triangle centered at (cx, cy).
 * Used for incoming enemy torpedo markers.
 *
 * @param {number} cx
 * @param {number} cy
 * @param {number} radius
 * @param {number} [rotationRad=0]
 * @returns {Array<{ x: number, y: number }>}
 */
export function getTriangleVertices(cx, cy, radius, rotationRad = 0) {
  const pts = [];
  for (let i = 0; i < 3; i++) {
    const a = rotationRad + (i * (Math.PI * 2)) / 3 - Math.PI / 2;
    pts.push({
      x: cx + Math.cos(a) * radius,
      y: cy + Math.sin(a) * radius,
    });
  }
  return pts;
}

/**
 * Number of sides of a target marker: torpedoes are triangles, everything else pentagons.
 *
 * @param {string} targetType
 * @returns {3|5}
 */
export function getTargetMarkerSides(targetType) {
  return targetType === 'torpedo' ? 3 : 5;
}

/**
 * Returns the marker vertices for a target type (triangle for torpedoes, pentagon otherwise).
 *
 * @param {string} targetType
 * @param {number} cx
 * @param {number} cy
 * @param {number} radius
 * @param {number} [rotationRad=0]
 * @returns {Array<{ x: number, y: number }>}
 */
export function getTargetMarkerVertices(targetType, cx, cy, radius, rotationRad = 0) {
  return getTargetMarkerSides(targetType) === 3
    ? getTriangleVertices(cx, cy, radius, rotationRad)
    : getPentagonVertices(cx, cy, radius, rotationRad);
}

function getTargetPentagonColor(target, ship) {
  if (target.type === 'torpedo') {
    const flakState = getFlakRangeState(
      target.distance,
      'torpedo',
      ship?.weapons?.flakBurstRadius ?? FLAK_BURST_RADIUS
    );
    if (flakState.state === 'green') return '#22c55e';
    if (flakState.state === 'yellow') return '#eab308';
    return '#ef4444';
  }
  if (target.type === 'enemy') return '#ef4444';
  if (target.type === 'derelict') return '#34d399';
  if (target.type === 'fragment') return '#fbbf24';
  return '#38bdf8';
}

/**
 * Renders spinning acquisition pentagons, locked target pentagons, range tags,
 * active fire-order badges, and the glowing connector line to the linked option box.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} width
 * @param {number} height
 * `boxLinks` (`[{ key, rect, side, selected }]`) draws one connector per pinned box; the legacy
 * `selectedKey` + `boxRect` pair still draws a single connector when `boxLinks` is absent.
 *
 * @param {{ targets?: Array<object>, selectedKey?: string|null, activeOrders?: object, boxRect?: object|null, boxLinks?: Array<object>|null, ship?: object|null }} [opts]
 */
export function drawTargetingOverlay(ctx, width, height, opts = {}) {
  if (!ctx) return;
  const { targets = [], activeOrders = null, boxRect = null, boxLinks = null, ship = null } = opts;
  const links = Array.isArray(boxLinks)
    ? boxLinks
    : (opts.selectedKey && boxRect ? [{ key: opts.selectedKey, rect: boxRect, side: null, selected: true }] : []);
  const linkKeys = new Set(links.map((l) => l.key));
  const selectedKey = opts.selectedKey ?? links.find((l) => l.selected)?.key ?? null;
  ctx.clearRect(0, 0, width, height);

  const lKey = activeOrders?.laserTarget
    ? makeTargetKey(
        activeOrders.laserTarget.type || activeOrders.laserTarget.targetType,
        activeOrders.laserTarget.id || activeOrders.laserTarget.targetId
      )
    : null;
  const rKey = activeOrders?.railgunTarget
    ? makeTargetKey(
        activeOrders.railgunTarget.type || activeOrders.railgunTarget.targetType,
        activeOrders.railgunTarget.id || activeOrders.railgunTarget.targetId
      )
    : null;

  const targetByKey = new Map();

  for (const target of targets) {
    const color = getTargetPentagonColor(target, ship);
    const isSelected = target.key === selectedKey || linkKeys.has(target.key);
    targetByKey.set(target.key, target);
    const isFlakArmed = target.type === 'torpedo' &&
      Array.isArray(activeOrders?.flakTargets) &&
      activeOrders.flakTargets.includes(target.id);
    const isOrdered = target.key === lKey || target.key === rKey || isFlakArmed;

    const acq = Math.max(0, Math.min(1, target.acquireProgress ?? (target.acquired ? 1 : 0)));
    const baseR = target.pentagonRadius || 26;
    const radius = target.acquired ? baseR : baseR * (1.7 - 0.7 * acq);
    const verts = getTargetMarkerVertices(target.type, target.screenX, target.screenY, radius, target.spinAngle || 0);

    ctx.save?.();

    // Draw primary marker (triangle for enemy torpedoes, pentagon for everything else)
    ctx.strokeStyle = color;
    ctx.lineWidth = target.key === selectedKey ? 2.6 : (target.acquired ? 1.9 : 1.6);
    if (!target.acquired && typeof ctx.setLineDash === 'function') {
      ctx.setLineDash([7, 4]);
    } else if (typeof ctx.setLineDash === 'function') {
      ctx.setLineDash([]);
    }
    ctx.beginPath();
    for (let i = 0; i < verts.length; i++) {
      if (i === 0) ctx.moveTo(verts[i].x, verts[i].y);
      else ctx.lineTo(verts[i].x, verts[i].y);
    }
    ctx.closePath();
    ctx.stroke();

    // While acquiring: draw progress arc around center & rotating corner pips
    if (!target.acquired) {
      if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(target.screenX, target.screenY, radius * 0.42, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * acq);
      ctx.stroke();
    } else if (isSelected) {
      // Selected outer pentagon halo
      const outerVerts = getTargetMarkerVertices(target.type, target.screenX, target.screenY, radius + 6, target.spinAngle || 0);
      ctx.globalAlpha = 0.65;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      for (let i = 0; i < outerVerts.length; i++) {
        if (i === 0) ctx.moveTo(outerVerts[i].x, outerVerts[i].y);
        else ctx.lineTo(outerVerts[i].x, outerVerts[i].y);
      }
      ctx.closePath();
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Active order indicator ring
    if (isOrdered) {
      if (typeof ctx.setLineDash === 'function') ctx.setLineDash([4, 3]);
      ctx.strokeStyle = isFlakArmed ? '#f59e0b' : '#38bdf8';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(target.screenX, target.screenY, radius + 10, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Labels & HP bar
    if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
    ctx.font = 'bold 10px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const textY = target.screenY + radius + 5;
    const tag = target.acquired
      ? `${target.label} ${Math.round(target.distance)}m`
      : `ACQ ${Math.round(acq * 100)}%`;

    ctx.strokeStyle = 'rgba(7, 11, 20, 0.9)';
    ctx.lineWidth = 3;
    ctx.strokeText(tag, target.screenX, textY);
    ctx.fillStyle = color;
    ctx.fillText(tag, target.screenX, textY);

    if (target.acquired && target.hp != null && target.maxHp > 0) {
      const barW = Math.min(54, Math.max(30, radius * 1.3));
      const barX = target.screenX - barW / 2;
      const barY = textY + 13;
      const hpPct = Math.max(0, Math.min(1, target.hp / target.maxHp));
      ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
      ctx.fillRect(barX, barY, barW, 4);
      ctx.fillStyle = hpPct > 0.5 ? '#22c55e' : (hpPct > 0.25 ? '#eab308' : '#ef4444');
      ctx.fillRect(barX, barY, barW * hpPct, 4);
    }

    if (isOrdered) {
      const orderTags = [];
      if (target.key === lKey) orderTags.push('LASER');
      if (target.key === rKey) orderTags.push((hullCap(ship?.hullClass, 'weapons.isWaveMotionGun', false) || ship?.weapons?.mainGun?.waveMotion === true || ship?.weapons?.mainGun?.isWaveMotionGun === true) ? 'MAIN GUN' : 'RAILGUN');
      if (isFlakArmed) orderTags.push('FLAK ARMED');
      const badgeText = orderTags.join(' + ');
      ctx.textBaseline = 'bottom';
      ctx.strokeStyle = 'rgba(7, 11, 20, 0.9)';
      ctx.lineWidth = 3;
      ctx.strokeText(badgeText, target.screenX, target.screenY - radius - 4);
      ctx.fillStyle = isFlakArmed && orderTags.length === 1 ? '#fbbf24' : '#7dd3fc';
      ctx.fillText(badgeText, target.screenX, target.screenY - radius - 4);
    }

    ctx.restore?.();
  }

  // Linked connector lines from each pinned box's target marker to its box (selected box brightest)
  for (const link of links) {
    const target = targetByKey.get(link.key);
    const rect = link.rect;
    if (!target || !rect || !(rect.width > 0) || !(rect.height > 0)) continue;
    const isSel = Boolean(link.selected) || link.key === selectedKey;

    let endX;
    let endY;
    if (link.side === 'left') {
      endX = rect.left + rect.width;
      endY = Math.max(rect.top + 6, Math.min(rect.top + rect.height - 6, target.screenY));
    } else if (link.side === 'right') {
      endX = rect.left;
      endY = Math.max(rect.top + 6, Math.min(rect.top + rect.height - 6, target.screenY));
    } else {
      endX = Math.max(rect.left, Math.min(rect.left + rect.width, target.screenX));
      endY = Math.max(rect.top, Math.min(rect.top + rect.height, target.screenY));
    }
    const dx = (link.side ? endX : rect.left + rect.width * 0.5) - target.screenX;
    const dy = (link.side ? endY : rect.top + rect.height * 0.5) - target.screenY;
    const dist = Math.hypot(dx, dy);
    if (dist <= 1) continue;

    const r = (target.pentagonRadius || 26) + 6;
    const startX = target.screenX + (dx / dist) * r;
    const startY = target.screenY + (dy / dist) * r;
    const midX = (startX + endX) * 0.5;

    ctx.save?.();
    ctx.strokeStyle = isSel ? 'rgba(56, 189, 248, 0.9)' : 'rgba(56, 189, 248, 0.45)';
    ctx.lineWidth = isSel ? 2 : 1.4;
    if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.lineTo(midX, startY);
    ctx.lineTo(endX, endY);
    ctx.stroke();

    ctx.fillStyle = '#38bdf8';
    ctx.beginPath();
    ctx.arc(startX, startY, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(endX, endY, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore?.();
  }
}


// ============================================================================
// Gunnery PROW / STERN markers & manual laser crosshair
// ============================================================================

/**
 * Computes the screen placement of the PROW and STERN markers (and, in manual mode, the laser
 * crosshair with its bearing result) for the gunner camera. Markers are infinite-distance
 * directions: they are projected through the renderer's last camera (`getCameraViewDirection`), so
 * they stay correct under free-look and zoom; off-screen or behind-camera markers are clamped to
 * the viewport edge with an arrow angle. Returns null when the renderer has no 3D camera.
 *
 * @param {{ ship: object, renderer: object, width: number, height: number, manual?: boolean, aim?: {yaw:number,pitch:number}|null }} opts
 */
export function computeGunneryMarkers({ ship, renderer, width, height, manual = false, aim = null }) {
  if (!ship || !renderer || typeof renderer.getCameraViewDirection !== 'function') return null;
  const pose = {
    angle: ship.angle || 0,
    pitch: ship.pitch || 0,
    rollAngle: ship.rollAngle !== undefined ? ship.rollAngle : ((ship.rollState || 0) * Math.PI),
  };
  const resolve = (dir) => {
    const v = renderer.getCameraViewDirection(dir);
    return v ? resolveMarkerOnScreen(v, v.fov, width, height) : null;
  };
  const { prow, stern } = getBowSternDirs(pose);
  const out = { prow: resolve(prow), stern: resolve(stern), crosshair: null, bearing: null };
  const hasLasers = hasShipLasers(ship);
  if (manual && aim && hasLasers) {
    const dir = aimToDir(aim.yaw, aim.pitch);
    const bearing = getLaserBearing(ship.hullClass, pose, dir, ship.weapons?.turrets, {
      weaponsOnline: ship.weaponsOnline !== false,
      powerMap: ship.powerMap,
    });
    const pos = resolve(dir);
    if (bearing.total > 0) out.bearing = bearing;
    if (pos && bearing.total > 0) {
      out.crosshair = { ...pos, ready: bearing.ready, total: bearing.total };
    }
  }
  return out;
}

function drawEdgeArrow(ctx, x, y, angle, size, color) {
  const tipX = x + Math.cos(angle) * (size + 6);
  const tipY = y + Math.sin(angle) * (size + 6);
  const bx = Math.cos(angle + Math.PI / 2) * (size * 0.6);
  const by = Math.sin(angle + Math.PI / 2) * (size * 0.6);
  const baseX = x + Math.cos(angle) * 6;
  const baseY = y + Math.sin(angle) * 6;
  ctx.beginPath();
  ctx.moveTo(tipX, tipY);
  ctx.lineTo(baseX + bx, baseY + by);
  ctx.lineTo(baseX - bx, baseY - by);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function drawMarkerLabel(ctx, text, x, y, color, height) {
  ctx.font = '700 11px monospace';
  ctx.textAlign = 'center';
  const ly = y + 24 > height - 8 ? y - 16 : y + 24;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.85)';
  ctx.fillText(text, x + 1, ly + 1);
  ctx.fillStyle = color;
  ctx.fillText(text, x, ly);
}

/**
 * Draws the markers on the (already cleared) gunnery overlay canvas. Uses only mock-safe 2D
 * primitives (no `ellipse`). It never clears the canvas: the caller owns the per-frame clear.
 *
 * PROW is a filled amber diamond with a chevron; STERN is a dimmer hollow diamond with a centre
 * dot; the laser crosshair is a ringed cross, green when at least one unit can bear and red when
 * none, labelled `ready/total`.
 */
export function drawGunneryMarkers(ctx, width, height, markers = {}) {
  if (!ctx || !markers) return;
  const { prow, stern, crosshair } = markers;
  ctx.save?.();

  const diamond = (x, y, r) => {
    ctx.beginPath();
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x - r, y);
    ctx.closePath();
  };

  if (stern) {
    const col = 'rgba(148, 163, 184, 0.85)';
    ctx.lineWidth = 2;
    ctx.strokeStyle = col;
    diamond(stern.x, stern.y, 9);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(stern.x, stern.y, 2.5, 0, Math.PI * 2);
    ctx.fillStyle = col;
    ctx.fill();
    if (stern.clamped) drawEdgeArrow(ctx, stern.x, stern.y, stern.angle, 8, col);
    drawMarkerLabel(ctx, 'STERN', stern.x, stern.y, col, height);
  }

  if (prow) {
    const col = '#ffb347';
    ctx.lineWidth = 2;
    ctx.strokeStyle = col;
    diamond(prow.x, prow.y, 10);
    ctx.fillStyle = 'rgba(255, 179, 71, 0.35)';
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(prow.x - 6, prow.y + 3);
    ctx.lineTo(prow.x, prow.y - 4);
    ctx.lineTo(prow.x + 6, prow.y + 3);
    ctx.stroke();
    if (prow.clamped) drawEdgeArrow(ctx, prow.x, prow.y, prow.angle, 9, col);
    drawMarkerLabel(ctx, 'PROW', prow.x, prow.y, col, height);
  }

  if (crosshair) {
    const col = crosshair.ready >= 1 ? '#4ade80' : '#f87171';
    const { x, y } = crosshair;
    ctx.lineWidth = 2;
    ctx.strokeStyle = col;
    ctx.beginPath();
    ctx.arc(x, y, 13, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x - 22, y);
    ctx.lineTo(x - 7, y);
    ctx.moveTo(x + 7, y);
    ctx.lineTo(x + 22, y);
    ctx.moveTo(x, y - 22);
    ctx.lineTo(x, y - 7);
    ctx.moveTo(x, y + 7);
    ctx.lineTo(x, y + 22);
    ctx.stroke();
    if (crosshair.clamped) drawEdgeArrow(ctx, x, y, crosshair.angle, 10, col);
    ctx.font = '700 12px monospace';
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(0, 0, 0, 0.85)';
    ctx.fillText(`${crosshair.ready}/${crosshair.total}`, x + 25, y - 8);
    ctx.fillStyle = col;
    ctx.fillText(`${crosshair.ready}/${crosshair.total}`, x + 24, y - 9);
  }

  ctx.restore?.();
}
