/**
 * BROADSIDE HYPERION — Helm Control Console
 *
 * Implements Newtonian piloting inputs for Desktop Keyboard and Tablet Multi-Touch
 * virtual thumbsticks, SAS PID stabilization toggling, physical continuous roll RCS
 * (dorsal/ventral thrusters, roll damper), and automatic orientation flight computer.
 */

import { formatMainGunError } from './controls-weapons.js';
import { evaluateRailgunThreat } from './threat-warning.js';
import { getSafeControlFraction } from './thermal-safety.js';
import {
  getHullDescriptor,
  hullHasHyperspace,
  hullHasShields,
  hullHasRailgun,
  getHullFtlLabel,
  toWireHullKey,
} from '../../shared/hulls/hull-registry.js';
import { applyHullDiagramLayout } from './hull-diagram.js';

function isTextEntryElement(el) {
  if (!el) return false;
  const tag = (el.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  if (tag === 'INPUT') {
    const type = (el.type || 'text').toLowerCase();
    const textTypes = ['text', 'search', 'email', 'password', 'number', 'url', 'tel'];
    return textTypes.includes(type);
  }
  return false;
}

/** Pitch ladder scale: canvas pixels per degree of pitch. */
export const HUD_PX_PER_DEG = 4;

/** RCS jet health at or above this value is shown green; below it yellow. */
export const RCS_JET_HEALTHY_THRESHOLD = 75;

/** Writes textContent only when the text changed (avoids layout work at 30 Hz). */
function _setText(el, text) {
  if (el && el.textContent !== text) el.textContent = text;
}

/**
 * Returns true if the ship hull has an equipped hyperspace jump drive.
 *
 * @param {object|null} ship
 * @returns {boolean}
 */
export function hasShipHyperspace(ship) {
  if (ship?.hasHyperspace === false || ship?.hyperspace?.hasHyperspace === false) return false;
  return ship?.hullClass ? hullHasHyperspace(ship.hullClass) : true;
}

/**
 * True when the hull's FTL drive is presented as a warp drive (Enterprise NX-01: `GO TO WARP`).
 * Every other hull keeps the "Hyperspace" wording.
 * @param {object} [ship]
 * @returns {boolean}
 */
export function usesWarpWording(ship) {
  return (ship?.hullClass ? getHullFtlLabel(ship.hullClass) === 'GO TO WARP' : false) || ship?.hyperspace?.label === 'GO TO WARP';
}

function getHyperspaceRebootTimings(ship) {
  const hs = ship?.hyperspace || {};
  const rebootScale = (ship?.hullClass && hs.rebootCause !== 'ion_surge')
    ? getHullDescriptor(ship.hullClass).ftl.rebootScale
    : 1.0;
  return {
    stage1Sec: hs.stage1Sec ?? (4.0 * rebootScale),
    rebootDuration: hs.rebootDuration ?? (7.0 * rebootScale),
  };
}

/** Minimum time between RCS fault alert sounds. */
const RCS_FAULT_ALERT_COOLDOWN_MS = 1200;

/** Continuous pointer/thumbstick/throttle-ramp coalescing interval (30 Hz max). */
const INPUT_COALESCE_MS = 1000 / 30;

const HUD_SKY = 'rgba(102, 204, 255, 0.88)';
const HUD_SKY_SOFT = 'rgba(102, 204, 255, 0.34)';
const HUD_AMBER = 'rgba(255, 153, 0, 0.92)';
const HUD_APRICOT = 'rgba(255, 170, 102, 0.84)';

/**
 * Pure transform for the HUD pitch ladder.
 *
 * Canvas y points down. Positive pitch = nose up, so the horizon (and the whole
 * ladder) shifts DOWN the screen: offsetY > 0. Positive rollAngle rolls the ship
 * to starboard (clockwise as seen by the pilot), so the world horizon appears to
 * turn counter-clockwise: ctx.rotate(-rollAngle). See AGENTS.md Gotcha #19
 * (camera banking uses the same -roll sign convention).
 *
 * @param {number} pitchRad
 * @param {number} rollAngleRad
 * @returns {{ rotation: number, offsetY: number }}
 */
export function computeHudLadderTransform(pitchRad, rollAngleRad) {
  const pitchDeg = ((Number(pitchRad) || 0) * 180) / Math.PI;
  return {
    rotation: -(Number(rollAngleRad) || 0),
    offsetY: pitchDeg * HUD_PX_PER_DEG,
  };
}

/**
 * Draws the fighter-style flight HUD (heading tape, roll scale, pitch ladder,
 * fixed waterline) onto a 2D context. Uses only basic context calls so that
 * mock contexts work; every save() is balanced by a restore().
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} width
 * @param {number} height
 * @param {object} ship
 */
export function drawFlightHud(ctx, width, height, ship) {
  if (!ctx) return;
  const s = ship || {};
  const W = width || 440;
  const H = height || 220;
  const cx = W / 2;
  // Boresight row (128px on the 220px canvas). style.css positions
  // .helm-flight-hud at top: calc(50% - 128px) so this dot is the view centre.
  const cy = Math.round(H * 0.58);
  const heading = ((((Number(s.angle) || 0) * 180 / Math.PI) % 360) + 360) % 360;
  const pitch = Number(s.pitch) || 0;
  const roll = s.rollAngle !== undefined ? Number(s.rollAngle) || 0 : (Number(s.rollState) || 0) * Math.PI;

  const dash = (pattern) => {
    if (typeof ctx.setLineDash === 'function') ctx.setLineDash(pattern);
  };
  const line = (x1, y1, x2, y2) => {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  };

  if (typeof ctx.clearRect === 'function') ctx.clearRect(0, 0, W, H);

  ctx.save();
  ctx.strokeStyle = HUD_SKY;
  ctx.fillStyle = HUD_SKY;
  ctx.lineWidth = 1.5;
  ctx.shadowColor = 'rgba(102, 204, 255, 0.45)';
  ctx.shadowBlur = 4;
  ctx.font = '10px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // 1. Heading tape (+/-40 deg visible)
  const tapeY = 30;
  const pxPerHdgDeg = 4;
  const tapeHalf = 40;
  const tapeLeft = cx - tapeHalf * pxPerHdgDeg;
  const tapeRight = cx + tapeHalf * pxPerHdgDeg;

  // Soft baseline + angled LCARS bracket caps flanking the tape window
  ctx.save();
  ctx.strokeStyle = HUD_SKY_SOFT;
  ctx.lineWidth = 1;
  line(tapeLeft, tapeY, tapeRight, tapeY);
  ctx.strokeStyle = HUD_SKY;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(tapeLeft + 6, tapeY - 4);
  ctx.lineTo(tapeLeft - 4, tapeY - 4);
  ctx.lineTo(tapeLeft - 8, tapeY + 4);
  ctx.lineTo(tapeLeft - 4, tapeY + 24);
  ctx.lineTo(tapeLeft + 6, tapeY + 24);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(tapeRight - 6, tapeY - 4);
  ctx.lineTo(tapeRight + 4, tapeY - 4);
  ctx.lineTo(tapeRight + 8, tapeY + 4);
  ctx.lineTo(tapeRight + 4, tapeY + 24);
  ctx.lineTo(tapeRight - 6, tapeY + 24);
  ctx.stroke();
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.rect(tapeLeft, tapeY - 4, tapeHalf * 2 * pxPerHdgDeg, 30);
  ctx.clip();
  const startDeg = Math.floor((heading - tapeHalf) / 5) * 5;
  for (let d = startDeg; d <= heading + tapeHalf; d += 5) {
    const x = cx + (d - heading) * pxPerHdgDeg;
    const norm = ((d % 360) + 360) % 360;
    const major = norm % 10 === 0;
    ctx.strokeStyle = HUD_SKY;
    line(x, tapeY, x, tapeY + (major ? 9 : 5));
    if (norm % 30 === 0) {
      ctx.fillStyle = HUD_APRICOT;
      ctx.fillText(String(Math.round(norm)).padStart(3, '0'), x, tapeY + 17);
    }
  }
  ctx.restore();
  // Amber center heading caret
  ctx.save();
  ctx.fillStyle = HUD_AMBER;
  ctx.shadowColor = 'rgba(255, 153, 0, 0.65)';
  ctx.beginPath();
  ctx.moveTo(cx, tapeY - 1);
  ctx.lineTo(cx - 4, tapeY - 7);
  ctx.lineTo(cx + 4, tapeY - 7);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // 2. Roll scale arc, lateral circular horizon brackets & pointer
  const rollR = 88;
  ctx.save();
  ctx.strokeStyle = HUD_SKY;
  ctx.beginPath();
  ctx.arc(cx, cy, rollR, -Math.PI / 2 - (60 * Math.PI) / 180, -Math.PI / 2 + (60 * Math.PI) / 180);
  ctx.stroke();
  for (const tickDeg of [0, 10, 20, 30, 45, 60]) {
    ctx.strokeStyle = tickDeg === 0 ? HUD_AMBER : HUD_SKY;
    ctx.lineWidth = tickDeg === 0 ? 2 : 1.3;
    for (const sign of tickDeg === 0 ? [1] : [-1, 1]) {
      const a = (sign * tickDeg * Math.PI) / 180;
      const len = tickDeg % 30 === 0 || tickDeg === 45 ? 9 : 5;
      line(
        cx + rollR * Math.sin(a), cy - rollR * Math.cos(a),
        cx + (rollR - len) * Math.sin(a), cy - (rollR - len) * Math.cos(a)
      );
    }
  }
  // Sky pointer (wrapped to -PI..PI, clamped visually to +/-60 deg). It turns
  // with the horizon (same -roll sign as the ladder), so a starboard roll moves
  // it counter-clockwise, to the left of the fixed zero tick.
  let bank = ((-roll + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
  const maxBank = (60 * Math.PI) / 180;
  bank = Math.max(-maxBank, Math.min(maxBank, bank));
  const px = cx + (rollR - 11) * Math.sin(bank);
  const py = cy - (rollR - 11) * Math.cos(bank);
  ctx.fillStyle = HUD_AMBER;
  ctx.shadowColor = 'rgba(255, 153, 0, 0.65)';
  ctx.beginPath();
  ctx.moveTo(px, py);
  ctx.lineTo(px - 4 * Math.cos(bank) - 6 * Math.sin(bank), py - 4 * Math.sin(bank) + 6 * Math.cos(bank));
  ctx.lineTo(px + 4 * Math.cos(bank) - 6 * Math.sin(bank), py + 4 * Math.sin(bank) + 6 * Math.cos(bank));
  ctx.closePath();
  ctx.fill();

  // Outer lateral circular horizon/compass brackets (Sovereign / Delta Flyer ring)
  const outerR = 98;
  const outerSpan = (22 * Math.PI) / 180;
  ctx.strokeStyle = HUD_SKY_SOFT;
  ctx.shadowColor = 'rgba(102, 204, 255, 0.25)';
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.arc(cx, cy, outerR, -outerSpan, outerSpan);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, outerR, Math.PI - outerSpan, Math.PI + outerSpan);
  ctx.stroke();
  line(cx - outerR, cy, cx - outerR + 6, cy);
  line(cx + outerR - 6, cy, cx + outerR, cy);
  ctx.restore();

  // 3. Pitch ladder (clipped, rotated with roll, shifted by pitch)
  const ladder = computeHudLadderTransform(pitch, roll);
  ctx.save();
  ctx.beginPath();
  ctx.rect(cx - 100, cy - 62, 200, 124);
  ctx.clip();
  ctx.translate(cx, cy);
  ctx.rotate(ladder.rotation);
  ctx.translate(0, ladder.offsetY);
  for (let deg = -80; deg <= 80; deg += 10) {
    const y = -deg * HUD_PX_PER_DEG;
    if (deg === 0) {
      ctx.strokeStyle = HUD_AMBER;
      ctx.lineWidth = 1.5;
      line(-100, 0, -22, 0);
      line(22, 0, 100, 0);
      continue;
    }
    ctx.strokeStyle = HUD_SKY;
    ctx.lineWidth = 1.4;
    if (deg < 0) dash([4, 3]);
    line(-40, y, -14, y);
    line(14, y, 40, y);
    dash([]);
    const endY = deg > 0 ? y - 5 : y + 5;
    line(-40, y, -40, endY);
    line(40, y, 40, endY);
    ctx.fillStyle = HUD_APRICOT;
    ctx.fillText(String(Math.abs(deg)), -52, y);
    ctx.fillText(String(Math.abs(deg)), 52, y);
  }
  ctx.restore();

  // 4. Crisp LCARS delta-chevron boresight at (cx, cy)
  ctx.save();
  ctx.strokeStyle = HUD_SKY;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(cx - 28, cy);
  ctx.lineTo(cx - 10, cy);
  ctx.lineTo(cx, cy + 8);
  ctx.lineTo(cx + 10, cy);
  ctx.lineTo(cx + 28, cy);
  ctx.stroke();
  ctx.fillStyle = HUD_AMBER;
  ctx.shadowColor = 'rgba(255, 153, 0, 0.7)';
  ctx.beginPath();
  ctx.arc(cx, cy, 2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  ctx.restore();
}

/**
 * Light status for one RCS jet: 'nominal' (green), 'damaged' (yellow) or
 * 'offline' (red: destroyed, unpowered or the RCS system has no power).
 *
 * @param {object} thruster
 * @param {number} [rcsSystemPower=1]
 * @returns {'nominal'|'damaged'|'offline'}
 */
export function getRcsJetStatus(thruster, rcsSystemPower = 1) {
  if (!thruster || !(thruster.health > 0) || thruster.powered === false || rcsSystemPower <= 0) {
    return 'offline';
  }
  if (thruster.health < RCS_JET_HEALTHY_THRESHOLD) return 'damaged';
  return 'nominal';
}

/**
 * Line colour for one shield quadrant outline: green (full) -> yellow (half) -> red (empty).
 * Unpowered quadrants are red; missing data is neutral grey.
 *
 * @param {number} hp
 * @param {number} maxHp
 * @param {boolean} [online=true]
 * @returns {string}
 */
export function getShieldLineColor(hp, maxHp, online = true, allowOvercharge = false) {
  if (!Number.isFinite(hp) || !Number.isFinite(maxHp) || maxHp <= 0) return '#64748b';
  if (online === false) return '#ef4444';
  if (allowOvercharge && hp > maxHp * 1.01) return '#22d3ee';
  const frac = Math.min(1, Math.max(0, hp / maxHp));
  return `hsl(${Math.round(120 * frac)}, 85%, 55%)`;
}

export const PIP_KEYS = ['dorsal', 'side'];

/**
 * Next enlarged PiP after a tap: tapping the enlarged one shrinks it (null),
 * tapping another switches to it, invalid keys leave the state unchanged.
 *
 * @param {string|null} current
 * @param {string} tapped
 * @returns {string|null}
 */
export function nextExpandedPip(current, tapped) {
  if (!PIP_KEYS.includes(tapped)) return current ?? null;
  return tapped === current ? null : tapped;
}

/**
 * Nozzle keys used by a manual manoeuvre, matching RigidBody.commandPilot.
 *
 * @param {object} input - { turn, strafe, pitch, roll, rcsForward, stopRoll }
 * @param {object} [ship]
 * @returns {string[]}
 */
export function getManeuverJets(input, ship) {
  const i = input || {};
  const eps = 0.001;
  const jets = new Set();
  const turn = Number(i.turn) || 0;
  const strafe = Number(i.strafe) || 0;
  const heave = Number(i.heave) || 0;
  const pitch = Number(i.pitch) || 0;
  const roll = Number(i.roll) || 0;
  const rcsForward = Number(i.rcsForward) || 0;
  if (turn > eps) { jets.add('bowPort'); jets.add('sternStarboard'); }
  if (turn < -eps) { jets.add('bowStarboard'); jets.add('sternPort'); }
  if (strafe > eps) { jets.add('bowPort'); jets.add('sternPort'); }
  if (strafe < -eps) { jets.add('bowStarboard'); jets.add('sternStarboard'); }
  if (heave > eps) { jets.add('bowVentral'); jets.add('sternVentral'); }
  if (heave < -eps) { jets.add('bowDorsal'); jets.add('sternDorsal'); }
  if (pitch > eps) { jets.add('bowVentral'); jets.add('sternDorsal'); }
  if (pitch < -eps) { jets.add('bowDorsal'); jets.add('sternVentral'); }
  if (roll > eps) jets.add('dorsalRoll');
  if (roll < -eps) jets.add('ventralRoll');
  if (rcsForward > eps) {
    jets.add('bowPort'); jets.add('bowStarboard'); jets.add('sternPort'); jets.add('sternStarboard');
  } else if (rcsForward < -eps) {
    jets.add('bowPort'); jets.add('bowStarboard');
  }
  if (i.stopRoll === true) {
    const ro = Number(ship?.rollOmega) || 0;
    if (ro > eps) jets.add('ventralRoll');
    else if (ro < -eps) jets.add('dorsalRoll');
  }
  return [...jets];
}

const COMBO_CUE_ORDER = Object.freeze([
  { id: 'spinal_overcharge', label: 'SPINAL OVERCHARGE', roles: ['engineer', 'helm', 'weapons'] },
  { id: 'coolant_decoy', label: 'COOLANT DECOY', roles: ['engineer', 'helm'] },
  { id: 'sensor_ping', label: 'SENSOR PING', roles: ['engineer', 'weapons'] },
]);
const COMBO_ROLE_SHORT = Object.freeze({ engineer: 'ENG', helm: 'HELM', weapons: 'GUN' });

/**
 * Pure: the combo cue chip content for a ship snapshot, or null when nothing should show.
 * Shows a combo that is available and either has a primed role or is cooling down.
 * @returns {{ label: string, detail: string } | null}
 */
export function computeComboCue(ship) {
  const bc = ship?.bridgeCombos;
  if (!bc || ship.destroyed === true) return null;
  for (const def of COMBO_CUE_ORDER) {
    if (bc.available && bc.available[def.id] === false) continue;
    const slot = bc.combos?.[def.id];
    if (!slot) continue;
    const cooldown = slot.cooldown || 0;
    if (cooldown > 0) {
      return { label: def.label, detail: `COOLDOWN ${Math.ceil(cooldown)}s` };
    }
    const primed = def.roles.filter((r) => (slot.primedRoles || []).includes(r));
    if (primed.length === 0) continue;
    const missing = def.roles.filter((r) => !primed.includes(r));
    const names = primed.map((r) => COMBO_ROLE_SHORT[r]).join(' + ');
    if (missing.length === 1 && missing[0] === 'helm') {
      return { label: def.label, detail: `${names} PRIMED — HELM TO COMPLETE` };
    }
    if (missing.length === 0) {
      return { label: def.label, detail: `${names} PRIMED` };
    }
    const need = missing.map((r) => COMBO_ROLE_SHORT[r]).join(' + ');
    return { label: def.label, detail: `${names} PRIMED — AWAITING ${need}` };
  }
  return null;
}

export class HelmController {
  /**
   * @param {object} [options={}]
   * @param {function} [options.send] - Callback to send network message: send(msg)
   * @param {object} [options.sound] - SoundSynthesizer instance for sound effects
   */
  constructor(options = {}) {
    this.send = typeof options === 'function' ? options : (options.send || options.sendInput || (() => {}));
    this.sound = options.sound || options.soundSynth || null;
    this.isActive = options.isActive !== undefined ? Boolean(options.isActive) : true;
    this.expandedPip = null;

    // Pilot state
    this.state = {
      forward: 0,
      rcsForward: 0,
      strafe: 0,
      heave: 0,
      turn: 0,
      roll: 0,
      pitch: 0,
      throttle: 0,
    };

    this.throttleSetting = 0;
    this.buttonRoll = 0;
    this.leftStickForward = 0;
    this.leftStickStrafe = 0;
    this.rightStickTurn = 0;
    this.rightStickPitch = 0;

    // Keyboard state
    this.keys = {
      KeyW: false,
      KeyS: false,
      KeyA: false,
      KeyD: false,
      KeyQ: false,
      KeyE: false,
      KeyF: false,
      KeyC: false,
      KeyR: false,
      KeyT: false,
      Equal: false,
      Minus: false,
      ShiftLeft: false,
      ShiftRight: false,
      ControlLeft: false,
      ControlRight: false,
      BracketLeft: false,
      BracketRight: false,
      ArrowUp: false,
      ArrowDown: false,
      ArrowLeft: false,
      ArrowRight: false,
    };

    // Touch joystick tracking
    this.touchLeft = {
      id: null,
      startX: 0,
      startY: 0,
      currentX: 0,
      currentY: 0,
      active: false,
    };

    this.touchRight = {
      id: null,
      startX: 0,
      startY: 0,
      currentX: 0,
      currentY: 0,
      active: false,
    };

    this._wasHyperspaceStage0Offline = false;
    this.latestAutoDodge = false;

    this.latestSnapshot = null;
    this._lastShip = null;
    this._rcsFaultActive = new Set();
    this._lastRcsFaultAlertAt = -Infinity;
    this.isManualTurn = false;
    this._lastContinuousHelmEmitAt = null;
    this._pendingContinuousHelmExtra = null;
    this._helmCoalesceTimer = null;

    this.bound = false;
    this._listeners = [];

    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      this.bind();
    }
  }

  /**
   * Resets all held keys, button roll, and touch sticks, then recomputes state and emits input.
   *
   * @param {boolean} [emit=true] - Whether to emit helm input network packet
   */
  resetInputs(emit = true) {
    for (const k in this.keys) {
      this.keys[k] = false;
    }
    this.buttonRoll = 0;
    this.leftStickForward = 0;
    this.leftStickStrafe = 0;
    this.rightStickTurn = 0;
    this.rightStickPitch = 0;
    this.touchLeft.active = false;
    this.touchLeft.id = null;
    this.touchRight.active = false;
    this.touchRight.id = null;
    this.isManualTurn = false;

    if (emit === false) {
      this.throttleSetting = 0;
      this.syncThrottleUI(true);
    }

    if (typeof document !== 'undefined' && typeof document.querySelector === 'function') {
      const knobL = document.querySelector('#stick-left-zone .stick-knob');
      if (knobL) knobL.style.transform = 'translate3d(0px, 0px, 0)';
      const knobR = document.querySelector('#stick-right-zone .stick-knob');
      if (knobR) knobR.style.transform = 'translate3d(0px, 0px, 0)';
    }

    this.recomputeState();
    this._clearHelmCoalesce();
    if (emit) {
      this.emitHelmInput();
    }
  }

  /**
   * Activates or deactivates Helm input handling.
   * When deactivated, immediately clears held keys, active virtual sticks, and zeroes thrusters.
   *
   * @param {boolean} active
   */
  setActive(active) {
    this.isActive = Boolean(active);
    if (!this.isActive) {
      this.resetInputs();
    }
  }

  /**
   * Checks whether Helm inputs should be blocked due to battle completion,
   * gameover state, replay mode, or player ship destruction.
   *
   * @returns {boolean}
   */
  _isBlockedByState() {
    if (typeof document !== 'undefined') {
      const el = document.getElementById('battle-outcome-overlay');
      if (el) {
        const isHidden = (el.classList && typeof el.classList.contains === 'function' && el.classList.contains('hidden')) || (el.style && el.style.display === 'none');
        if (!isHidden) {
          return true;
        }
      }
    }

    if (this.latestSnapshot) {
      if (this.latestSnapshot.replayActive || ['gameover', 'game_over', 'restarting'].includes(this.latestSnapshot.state)) {
        return true;
      }
    }

    if (this._lastShip) {
      if (this._lastShip.destroyed === true || (typeof this._lastShip.hullHp === 'number' && this._lastShip.hullHp <= 0)) {
        return true;
      }
    }

    return false;
  }

  /**
   * Checks whether Helm controller is active and permitted to process inputs.
   * Blocks input when inactive, when text fields are focused, when #lobby-overlay is open,
   * or when battle has concluded / ship is destroyed.
   *
   * @returns {boolean}
   */
  canHandleInput() {
    if (!this.isActive) return false;
    if (this._isBlockedByState()) return false;
    if (typeof document === 'undefined') return true;

    const lobby = document.getElementById('lobby-overlay');
    if (lobby && (lobby.classList.contains('active') || lobby.style.display === 'flex')) {
      return false;
    }

    const activeEl = document.activeElement;
    if (activeEl && isTextEntryElement(activeEl)) {
      return false;
    }

    return true;
  }

  /**
   * Returns true while propulsion & RCS controls are locked out (hyperspace jump, Stage-0 reboot, or wormhole transit).
   */
  isDriveRestricted(ship = this._lastShip) {
    if (!ship) return false;
    const hs = ship.hyperspace || {};
    const { stage1Sec } = getHyperspaceRebootTimings(ship);
    const isStage0 = hs.state === 'rebooting' && (hs.rebootTimer || 0) < stage1Sec;
    return hs.state === 'jumping' || isStage0 || ship.wormhole?.state === 'transit';
  }

  /**
   * Returns true while tactical flight systems (SAS, Auto-Orient, Turn & Burn) are offline for jump/reboot/wormhole.
   */
  isSystemsRestricted(ship = this._lastShip) {
    if (!ship) return false;
    if (this.isDriveRestricted(ship)) return true;
    const hs = ship.hyperspace || {};
    const { rebootDuration } = getHyperspaceRebootTimings(ship);
    return hs.state === 'rebooting' && (hs.rebootTimer || 0) < rebootDuration;
  }

  /**
   * Returns true when Main Drive cannot accept throttle (unpowered, 0 health, or restricted).
   */
  isMainDriveOffline(ship = this._lastShip) {
    if (!ship) return false;
    if (this.isDriveRestricted(ship)) return true;
    if (ship.mainDrive?.failed || ship.thermal?.mainDrive?.failed) return true;
    const mainPower = ship.powerMap?.main_drive ?? 1;
    if (mainPower <= 0) return true;
    if (ship.mainDrive === null) return true;
    if (!ship.mainDrive) return false;
    return (
      (ship.mainDrive.health !== undefined && ship.mainDrive.health <= 0) ||
      ship.mainDrive.powered === false
    );
  }

  /**
   * Returns true when RCS thrusters have no rotational authority (unpowered, all 4 main banks offline, or restricted).
   */
  isRcsOffline(ship = this._lastShip) {
    if (!ship) return false;
    if (this.isDriveRestricted(ship)) return true;
    if (ship.thermal?.rcs?.failed) return true;
    const rcsPower = ship.powerMap?.rcs_thrusters ?? 1;
    if (rcsPower <= 0) return true;
    const rotNozzleKeys = ['bowPort', 'bowStarboard', 'sternPort', 'sternStarboard'];
    const hasAnyRotNozzle = rotNozzleKeys.some((k) => ship.thrusters?.[k] !== undefined);
    return hasAnyRotNozzle && rotNozzleKeys.every((k) => {
      const t = ship.thrusters?.[k];
      return !t || (t.health !== undefined && t.health <= 0) || t.powered === false;
    });
  }

  /**
   * Returns true when all 10 individual RCS jets are down or rcs_thrusters is unpowered/restricted.
   */
  isRcsAnyOffline(ship = this._lastShip) {
    if (!ship) return false;
    if (this.isDriveRestricted(ship)) return true;
    if (ship.thermal?.rcs?.failed) return true;
    const rcsPower = ship.powerMap?.rcs_thrusters ?? 1;
    if (rcsPower <= 0) return true;
    const allJetKeys = [
      'bowPort', 'bowStarboard', 'sternPort', 'sternStarboard',
      'dorsalRoll', 'ventralRoll', 'bowDorsal', 'bowVentral', 'sternDorsal', 'sternVentral',
    ];
    const hasAnyJet = allJetKeys.some((k) => ship.thrusters?.[k] !== undefined);
    return hasAnyJet && allJetKeys.every((k) => {
      const t = ship.thrusters?.[k];
      return !t || (t.health !== undefined && t.health <= 0) || t.powered === false;
    });
  }

  /**
   * Returns true when SAS flight computer is restricted (hyperspace jump/reboot or wormhole transit).
   */
  isSasOffline(ship = this._lastShip) {
    if (!ship) return false;
    return this.isSystemsRestricted(ship);
  }

  /**
   * Binds keyboard, multi-touch joystick, and helm action button listeners.
   */
  bind() {
    if (this.bound || typeof window === 'undefined') return;
    this.bound = true;

    // Keyboard controls
    const onKeyDown = (e) => this.handleKeyDown(e);
    const onKeyUp = (e) => this.handleKeyUp(e);

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);

    // Window Blur / Visibility Reset
    const onWindowBlur = () => {
      this.resetInputs();
    };
    const onVisibilityChange = () => {
      if (typeof document === 'undefined' || document.hidden !== false) {
        this.resetInputs();
      }
    };

    window.addEventListener('blur', onWindowBlur);
    let removeDocVisibility = null;
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibilityChange);
      removeDocVisibility = () => {
        if (typeof document.removeEventListener === 'function') {
          document.removeEventListener('visibilitychange', onVisibilityChange);
        }
      };
    }

    this._listeners.push(() => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
      if (removeDocVisibility) removeDocVisibility();
    });

    // Throttle controls
    const slider = document.getElementById('helm-throttle-slider');
    if (slider) {
      const handleSliderUpdate = (isDiscrete) => {
        if (!this.canHandleInput()) return;
        const requested = Math.max(0, Math.min(1, Number(slider.value) / 100));
        if (this.isMainDriveOffline() && requested > 0) {
          this.throttleSetting = 0;
          this.syncThrottleUI(true);
          this.recomputeState();
          return;
        }
        this.throttleSetting = requested;
        this.syncThrottleUI(false);
        this.recomputeState();
        if (isDiscrete) {
          this.emitHelmInput();
        } else {
          this.emitHelmInputCoalesced();
        }
      };
      const onSliderInput = () => handleSliderUpdate(false);
      const onSliderChange = () => handleSliderUpdate(true);
      const onSliderBlur = () => {
        if (typeof slider.blur === 'function') {
          slider.blur();
        }
      };
      const onSliderKeyDown = (e) => {
        const flightKeys = [
          'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
          'KeyW', 'KeyS', 'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'Equal', 'Minus'
        ];
        if (flightKeys.includes(e.code)) {
          e.preventDefault();
        }
      };
      slider.addEventListener('input', onSliderInput);
      slider.addEventListener('change', onSliderChange);
      slider.addEventListener('change', onSliderBlur);
      slider.addEventListener('pointerup', onSliderBlur);
      slider.addEventListener('keydown', onSliderKeyDown);
      this._listeners.push(() => {
        slider.removeEventListener('input', onSliderInput);
        slider.removeEventListener('change', onSliderChange);
        slider.removeEventListener('change', onSliderBlur);
        slider.removeEventListener('pointerup', onSliderBlur);
        slider.removeEventListener('keydown', onSliderKeyDown);
      });
    }

    const btnZero = document.getElementById('btn-throttle-zero');
    if (btnZero) {
      const onZeroClick = (e) => {
        e.preventDefault();
        if (!this.canHandleInput()) return;
        this.throttleSetting = 0;
        this.syncThrottleUI(true);
        this.recomputeState();
        this.emitHelmInput();
        this._playControlFeedback('close');
      };
      btnZero.addEventListener('click', onZeroClick);
      this._listeners.push(() => btnZero.removeEventListener('click', onZeroClick));
    }

    const btnMax = document.getElementById('btn-throttle-max');
    if (btnMax) {
      const onMaxClick = (e) => {
        e.preventDefault();
        if (!this.canHandleInput() || this.isMainDriveOffline()) return;
        this.throttleSetting = 1.0;
        this.syncThrottleUI(true);
        this.recomputeState();
        this.emitHelmInput();
        this._playControlFeedback('open');
      };
      btnMax.addEventListener('click', onMaxClick);
      this._listeners.push(() => btnMax.removeEventListener('click', onMaxClick));
    }

    // Touch thumbsticks
    const stickLeft = document.getElementById('stick-left-zone');
    const stickRight = document.getElementById('stick-right-zone');

    if (stickLeft) {
      this.bindThumbstick(stickLeft, this.touchLeft, (normX, normY) => {
        // Forward is pulling up (-Y), strafe is X (-1 port, +1 stbd)
        this.leftStickForward = Math.max(-1, Math.min(1, -normY));
        this.leftStickStrafe = normX;
        this.recomputeState();
        if (normX === 0 && normY === 0) {
          this.emitHelmInput();
        } else {
          this.emitHelmInputCoalesced();
        }
      }, 1.0);
    }

    if (stickRight) {
      this.bindThumbstick(stickRight, this.touchRight, (normX, normY) => {
        // Turn: dragging right stick rightward (normX > 0) turns RIGHT (omega > 0)
        // Pitch: pushing up (normY < 0) -> pitch < 0 (nose down); pulling down (normY > 0) -> pitch > 0 (nose up)
        this.rightStickTurn = normX;
        this.rightStickPitch = normY;
        this.recomputeState();
        if (normX === 0 && normY === 0) {
          this.emitHelmInput();
        } else {
          this.emitHelmInputCoalesced();
        }
      }, 1.5);
    }

    // Action buttons: SAS
    const btnSas = document.getElementById('btn-toggle-sas');
    if (btnSas) {
      const onSasClick = (e) => {
        e.preventDefault();
        if (!this.canHandleInput()) return;
        this.toggleSas();
      };
      btnSas.addEventListener('click', onSasClick);
      this._listeners.push(() => btnSas.removeEventListener('click', onSasClick));
    }

    // Action buttons: Roll Port (Ventral RCS)
    const btnRollPort = document.getElementById('btn-roll-port');
    if (btnRollPort) {
      const onDown = (e) => {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        if (!this.canHandleInput()) return;
        if (e && e.pointerId !== undefined && typeof btnRollPort.setPointerCapture === 'function') {
          try {
            btnRollPort.setPointerCapture(e.pointerId);
          } catch (_) {}
        }
        this.buttonRoll = -1;
        this.recomputeState();
        this.emitHelmInput();
      };
      const onUp = (e) => {
        if (e && e.pointerId !== undefined && typeof btnRollPort.releasePointerCapture === 'function') {
          try {
            btnRollPort.releasePointerCapture(e.pointerId);
          } catch (_) {}
        }
        if (this.buttonRoll === -1) {
          if (e && typeof e.preventDefault === 'function') e.preventDefault();
          this.buttonRoll = 0;
          this.recomputeState();
          if (this.canHandleInput()) {
            this.emitHelmInput();
          }
        }
      };
      const onKey = (e) => {
        if (e.code === 'Space' || e.code === 'Enter') {
          if (e.type === 'keydown') {
            if (!this.canHandleInput()) return;
            e.preventDefault();
            if (this.buttonRoll !== -1) {
              this.buttonRoll = -1;
              this.recomputeState();
              this.emitHelmInput();
            }
          } else if (e.type === 'keyup') {
            if (this.buttonRoll === -1) {
              e.preventDefault();
              this.buttonRoll = 0;
              this.recomputeState();
              if (this.canHandleInput()) {
                this.emitHelmInput();
              }
            }
          }
        }
      };
      const onClick = (e) => {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
      };
      btnRollPort.addEventListener('pointerdown', onDown);
      btnRollPort.addEventListener('pointerup', onUp);
      btnRollPort.addEventListener('pointercancel', onUp);
      btnRollPort.addEventListener('pointerleave', onUp);
      btnRollPort.addEventListener('keydown', onKey);
      btnRollPort.addEventListener('keyup', onKey);
      btnRollPort.addEventListener('click', onClick);
      this._listeners.push(() => {
        btnRollPort.removeEventListener('pointerdown', onDown);
        btnRollPort.removeEventListener('pointerup', onUp);
        btnRollPort.removeEventListener('pointercancel', onUp);
        btnRollPort.removeEventListener('pointerleave', onUp);
        btnRollPort.removeEventListener('keydown', onKey);
        btnRollPort.removeEventListener('keyup', onKey);
        btnRollPort.removeEventListener('click', onClick);
      });
    }

    // Action buttons: Roll Starboard (Dorsal RCS)
    const btnRollStbd = document.getElementById('btn-roll-starboard');
    if (btnRollStbd) {
      const onDown = (e) => {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        if (!this.canHandleInput()) return;
        if (e && e.pointerId !== undefined && typeof btnRollStbd.setPointerCapture === 'function') {
          try {
            btnRollStbd.setPointerCapture(e.pointerId);
          } catch (_) {}
        }
        this.buttonRoll = 1;
        this.recomputeState();
        this.emitHelmInput();
      };
      const onUp = (e) => {
        if (e && e.pointerId !== undefined && typeof btnRollStbd.releasePointerCapture === 'function') {
          try {
            btnRollStbd.releasePointerCapture(e.pointerId);
          } catch (_) {}
        }
        if (this.buttonRoll === 1) {
          if (e && typeof e.preventDefault === 'function') e.preventDefault();
          this.buttonRoll = 0;
          this.recomputeState();
          if (this.canHandleInput()) {
            this.emitHelmInput();
          }
        }
      };
      const onKey = (e) => {
        if (e.code === 'Space' || e.code === 'Enter') {
          if (e.type === 'keydown') {
            if (!this.canHandleInput()) return;
            e.preventDefault();
            if (this.buttonRoll !== 1) {
              this.buttonRoll = 1;
              this.recomputeState();
              this.emitHelmInput();
            }
          } else if (e.type === 'keyup') {
            if (this.buttonRoll === 1) {
              e.preventDefault();
              this.buttonRoll = 0;
              this.recomputeState();
              if (this.canHandleInput()) {
                this.emitHelmInput();
              }
            }
          }
        }
      };
      const onClick = (e) => {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
      };
      btnRollStbd.addEventListener('pointerdown', onDown);
      btnRollStbd.addEventListener('pointerup', onUp);
      btnRollStbd.addEventListener('pointercancel', onUp);
      btnRollStbd.addEventListener('pointerleave', onUp);
      btnRollStbd.addEventListener('keydown', onKey);
      btnRollStbd.addEventListener('keyup', onKey);
      btnRollStbd.addEventListener('click', onClick);
      this._listeners.push(() => {
        btnRollStbd.removeEventListener('pointerdown', onDown);
        btnRollStbd.removeEventListener('pointerup', onUp);
        btnRollStbd.removeEventListener('pointercancel', onUp);
        btnRollStbd.removeEventListener('pointerleave', onUp);
        btnRollStbd.removeEventListener('keydown', onKey);
        btnRollStbd.removeEventListener('keyup', onKey);
        btnRollStbd.removeEventListener('click', onClick);
      });
    }

    // Action buttons: Stop Roll (Roll Damper)
    const btnStopRoll = document.getElementById('btn-stop-roll');
    if (btnStopRoll) {
      const onStopClick = (e) => {
        e.preventDefault();
        if (!this.canHandleInput()) return;
        this.stopRoll();
      };
      btnStopRoll.addEventListener('click', onStopClick);
      this._listeners.push(() => btnStopRoll.removeEventListener('click', onStopClick));
    }

    // Action buttons: Turn and Burn
    const btnTurnBurn = document.getElementById('btn-turn-and-burn');
    if (btnTurnBurn) {
      const onTurnBurnClick = (e) => {
        e.preventDefault();
        if (!this.canHandleInput()) return;
        this.toggleTurnAndBurn();
      };
      btnTurnBurn.addEventListener('click', onTurnBurnClick);
      this._listeners.push(() => btnTurnBurn.removeEventListener('click', onTurnBurnClick));
    }

    // Action button: Auto-Dodge Evasive RCS
    const btnAutoDodge = document.getElementById('btn-auto-dodge');
    if (btnAutoDodge) {
      const onAutoDodgeClick = (e) => {
        e.preventDefault();
        if (!this.canHandleInput()) return;
        this.toggleAutoDodge();
      };
      btnAutoDodge.addEventListener('click', onAutoDodgeClick);
      this._listeners.push(() => btnAutoDodge.removeEventListener('click', onAutoDodgeClick));
    }

    // Action buttons: Automatic Orientation Flight Computer
    const orientModes = ['prograde', 'retrograde', 'target', 'anti_target', 'port_enemy', 'starboard_enemy'];
    for (const mode of orientModes) {
      const btnId = `btn-orient-${mode.replace(/_/g, '-')}`;
      const btn = document.getElementById(btnId);
      if (btn) {
        const onOrientClick = (e) => {
          e.preventDefault();
          if (!this.canHandleInput()) return;
          this.setAutoOrient(btn.dataset.orient || mode);
        };
        btn.addEventListener('click', onOrientClick);
        this._listeners.push(() => btn.removeEventListener('click', onOrientClick));
      }
    }

    // Tap-to-enlarge PiP insets (Dorsal, Port)
    if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
      for (const slot of Array.from(document.querySelectorAll('#helm-pip-panel .pip-slot') || [])) {
        if (!slot || typeof slot.addEventListener !== 'function') continue;
        const onPipClick = (e) => {
          if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
          this.togglePip(slot.dataset ? slot.dataset.pip : undefined);
          // Pointer taps (detail > 0) should not leave a lingering focus ring.
          if (e && e.detail > 0 && typeof slot.blur === 'function') slot.blur();
        };
        const onPipKey = (e) => {
          if (!e || (e.code !== 'Enter' && e.code !== 'Space' && e.key !== 'Enter' && e.key !== ' ')) return;
          if (typeof e.preventDefault === 'function') e.preventDefault();
          if (typeof e.stopPropagation === 'function') e.stopPropagation();
          this.togglePip(slot.dataset ? slot.dataset.pip : undefined);
        };
        slot.addEventListener('click', onPipClick);
        slot.addEventListener('keydown', onPipKey);
        this._listeners.push(() => {
          slot.removeEventListener('click', onPipClick);
          slot.removeEventListener('keydown', onPipKey);
        });
      }
    }

    // Action buttons: Hyperspace Jump Button [H]
    const btnHyperspace = document.getElementById('btn-hyperspace');
    if (btnHyperspace) {
      const onHyperspaceClick = (e) => {
        e.preventDefault();
        if (!this.canHandleInput()) return;
        this.triggerHyperspace();
      };
      const onPointerUp = () => {
        if (typeof btnHyperspace.blur === 'function') btnHyperspace.blur();
      };
      btnHyperspace.addEventListener('click', onHyperspaceClick);
      btnHyperspace.addEventListener('pointerup', onPointerUp);
      this._listeners.push(() => {
        btnHyperspace.removeEventListener('click', onHyperspaceClick);
        btnHyperspace.removeEventListener('pointerup', onPointerUp);
      });
    }
  }

  /**
   * Enlarges one Helm PiP inset (or none with null) and updates the DOM.
   *
   * @param {string|null} key - 'dorsal' | 'side' | null
   * @returns {string|null} the new expanded key
   */
  setExpandedPip(key) {
    const next = PIP_KEYS.includes(key) ? key : null;
    this.expandedPip = next;
    if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
      const slots = document.querySelectorAll('#helm-pip-panel .pip-slot');
      for (const slot of Array.from(slots || [])) {
        const on = next !== null && slot.dataset && slot.dataset.pip === next;
        if (slot.classList) {
          if (on) slot.classList.add('pip-expanded');
          else slot.classList.remove('pip-expanded');
        }
        if (typeof slot.setAttribute === 'function') {
          slot.setAttribute('aria-pressed', on ? 'true' : 'false');
        }
      }
      const panel = typeof document.getElementById === 'function' ? document.getElementById('helm-pip-panel') : null;
      if (panel && panel.classList) {
        if (next !== null) panel.classList.add('has-expanded');
        else panel.classList.remove('has-expanded');
      }
    }
    return next;
  }

  /**
   * Tap handler for a PiP inset: enlarge, switch or shrink (one at a time).
   * Viewing is allowed in lobby and after battle, so only `isActive` gates it.
   *
   * @param {string} key
   * @returns {string|null}
   */
  togglePip(key) {
    if (!this.isActive) return this.expandedPip;
    const next = this.setExpandedPip(nextExpandedPip(this.expandedPip, key));
    this._playControlFeedback(next ? 'open' : 'close');
    return next;
  }

  /**
   * Unbinds all registered DOM listeners.
   */
  destroy() {
    this._clearHelmCoalesce();
    for (const unbind of this._listeners) {
      unbind();
    }
    this._listeners = [];
    this.bound = false;
  }

  /**
   * Binds a multi-touch thumbstick zone.
   *
   * @param {HTMLElement} element - Stick zone container
   * @param {object} touchData - State tracker for this touch
   * @param {function} onMove - Callback (normalizedX, normalizedY)
   * @param {number|object} [options=1.0] - Response curve exponent or options object
   */
  bindThumbstick(element, touchData, onMove, options = {}) {
    const maxRadius = 50; // px
    const knob = element.querySelector('.stick-knob');
    const responseCurve = typeof options === 'number' ? options : (options?.responseCurve ?? 1.0);

    let mouseActive = false;
    const resetKnob = () => {
      mouseActive = false;
      touchData.active = false;
      touchData.id = null;
      if (knob) {
        knob.style.transform = 'translate3d(0px, 0px, 0)';
      }
      if (this.canHandleInput()) {
        onMove(0, 0);
      } else {
        if (touchData === this.touchLeft) {
          this.leftStickForward = 0;
          this.leftStickStrafe = 0;
        } else if (touchData === this.touchRight) {
          this.rightStickTurn = 0;
          this.rightStickPitch = 0;
        }
        this.recomputeState();
      }
    };

    const onTouchStart = (e) => {
      if (!this.canHandleInput()) return;
      e.preventDefault();
      if (touchData.active) return;

      const touch = e.changedTouches[0];
      touchData.active = true;
      touchData.id = touch.identifier;

      const rect = element.getBoundingClientRect ? element.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;

      touchData.startX = centerX;
      touchData.startY = centerY;
      this.updateThumbstick(touch, touchData, maxRadius, knob, onMove, responseCurve);
    };

    const onTouchMove = (e) => {
      if (!touchData.active) return;
      if (!this.canHandleInput()) {
        resetKnob();
        return;
      }
      for (let i = 0; i < e.changedTouches.length; i++) {
        const touch = e.changedTouches[i];
        if (touch.identifier === touchData.id) {
          e.preventDefault();
          this.updateThumbstick(touch, touchData, maxRadius, knob, onMove, responseCurve);
          break;
        }
      }
    };

    const onTouchEnd = (e) => {
      for (let i = 0; i < e.changedTouches.length; i++) {
        const touch = e.changedTouches[i];
        if (touch.identifier === touchData.id) {
          e.preventDefault();
          resetKnob();
          break;
        }
      }
    };

    const onMouseDown = (e) => {
      if (e.button !== 0) return;
      if (!this.canHandleInput()) return;
      e.preventDefault();
      mouseActive = true;
      touchData.active = true;
      touchData.id = 'mouse';
      const rect = element.getBoundingClientRect ? element.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;
      touchData.startX = centerX;
      touchData.startY = centerY;
      this.updateThumbstick(e, touchData, maxRadius, knob, onMove, responseCurve);
    };

    const onMouseMove = (e) => {
      if (!mouseActive || !touchData.active) return;
      if (!this.canHandleInput()) {
        resetKnob();
        return;
      }
      e.preventDefault();
      this.updateThumbstick(e, touchData, maxRadius, knob, onMove, responseCurve);
    };

    const onMouseUp = () => {
      if (!mouseActive && !touchData.active) return;
      resetKnob();
    };

    element.addEventListener('touchstart', onTouchStart, { passive: false });
    window.addEventListener('touchmove', onTouchMove, { passive: false });
    window.addEventListener('touchend', onTouchEnd, { passive: false });
    window.addEventListener('touchcancel', onTouchEnd, { passive: false });

    element.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);

    this._listeners.push(() => {
      element.removeEventListener('touchstart', onTouchStart);
      element.removeEventListener('mousedown', onMouseDown);
      if (typeof window !== 'undefined') {
        window.removeEventListener('touchmove', onTouchMove);
        window.removeEventListener('touchend', onTouchEnd);
        window.removeEventListener('touchcancel', onTouchEnd);
        window.removeEventListener('mousemove', onMouseMove);
        window.removeEventListener('mouseup', onMouseUp);
      }
    });
  }

  /**
   * Updates thumbstick position and fires normalized movement.
   * Applies a 0.12 radial deadzone (rescaling 0.12..1.0 smoothly to 0..1)
   * and optional power response curve while preserving direction.
   *
   * @param {Touch} touch
   * @param {object} touchData
   * @param {number} maxRadius
   * @param {HTMLElement|null} knob
   * @param {function} onMove
   * @param {number|object} [responseCurve=1.0]
   */
  updateThumbstick(touch, touchData, maxRadius, knob, onMove, responseCurve = 1.0) {
    const curve = typeof responseCurve === 'object' && responseCurve !== null
      ? (responseCurve.responseCurve ?? 1.0)
      : (Number(responseCurve) || 1.0);

    const dx = touch.clientX - touchData.startX;
    const dy = touch.clientY - touchData.startY;
    const dist = Math.hypot(dx, dy);

    const clampedDist = Math.min(dist, maxRadius);
    const angle = Math.atan2(dy, dx);
    const clampedX = Math.cos(angle) * clampedDist;
    const clampedY = Math.sin(angle) * clampedDist;

    if (knob) {
      knob.style.transform = `translate3d(${clampedX}px, ${clampedY}px, 0)`;
    }

    const DEADZONE = 0.12;
    const rawMag = clampedDist / maxRadius;

    let normX = 0;
    let normY = 0;

    if (rawMag > DEADZONE) {
      const rescaledMag = Math.min(1.0, Math.max(0.0, (rawMag - DEADZONE) / (1.0 - DEADZONE)));
      const curvedMag = curve !== 1.0 ? Math.pow(rescaledMag, curve) : rescaledMag;
      normX = Math.cos(angle) * curvedMag;
      normY = Math.sin(angle) * curvedMag;
    }

    onMove(normX, normY);
  }

  /**
   * Keyboard key down handler.
   */
  handleKeyDown(e) {
    if (!this.canHandleInput()) return;

    // Ignore input if typing in text fields
    if (e.target && isTextEntryElement(e.target)) {
      return;
    }

    if (e.code === 'KeyZ') {
      e.preventDefault();
      this.toggleSas();
      return;
    }

    if (e.code === 'KeyX') {
      e.preventDefault();
      this.stopRoll();
      return;
    }

    if (e.code === 'KeyB') {
      e.preventDefault();
      this.toggleTurnAndBurn();
      return;
    }

    if (e.code === 'KeyH' && !e.repeat) {
      e.preventDefault();
      this.triggerHyperspace();
      return;
    }

    if (e.code === 'Digit1' || e.code === 'Numpad1') {
      e.preventDefault();
      this.setAutoOrient('prograde');
      return;
    }

    if (e.code === 'Digit2' || e.code === 'Numpad2') {
      e.preventDefault();
      this.setAutoOrient('retrograde');
      return;
    }

    if (e.code === 'Digit3' || e.code === 'Numpad3') {
      e.preventDefault();
      this.setAutoOrient('target');
      return;
    }

    if (e.code === 'Digit4' || e.code === 'Numpad4') {
      e.preventDefault();
      this.setAutoOrient('anti_target');
      return;
    }

    if (e.code === 'Digit5' || e.code === 'Numpad5') {
      e.preventDefault();
      this.toggleAutoDodge();
      return;
    }

    if (e.code === 'Digit6' || e.code === 'Numpad6') {
      e.preventDefault();
      this.setAutoOrient('port_enemy');
      return;
    }

    if (e.code === 'Digit7' || e.code === 'Numpad7') {
      e.preventDefault();
      this.setAutoOrient('starboard_enemy');
      return;
    }

    let changed = false;

    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.code === 'Equal') {
      if (this.isMainDriveOffline()) {
        this.throttleSetting = 0;
        this.syncThrottleUI(true);
        this.recomputeState();
        return;
      }
      if (!this.keys[e.code]) {
        this.keys[e.code] = true;
        this.throttleSetting = Math.min(1.0, this.throttleSetting + 0.05);
        this.syncThrottleUI(true);
        changed = true;
      }
    } else if (e.code === 'ControlLeft' || e.code === 'ControlRight' || e.code === 'Minus') {
      if (!this.keys[e.code]) {
        this.keys[e.code] = true;
        this.throttleSetting = Math.max(0.0, this.throttleSetting - 0.05);
        this.syncThrottleUI(true);
        changed = true;
      }
    } else if (e.code in this.keys) {
      if (e.code.startsWith('Arrow')) {
        e.preventDefault();
      }
      if (['KeyA', 'KeyD', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
        this.isManualTurn = true;
      }
      if (!this.keys[e.code]) {
        this.keys[e.code] = true;
        changed = true;
      }
    }

    if (changed) {
      this.recomputeState();
      this.emitHelmInput();
    }
  }

  /**
   * Keyboard key up handler.
   */
  handleKeyUp(e) {
    if (e.target && isTextEntryElement(e.target)) return;

    if (e.code in this.keys) {
      this.keys[e.code] = false;
      this.isManualTurn = Boolean(this.keys.KeyA || this.keys.KeyD || this.keys.ArrowLeft || this.keys.ArrowRight);
      this.recomputeState();
      if (this.canHandleInput()) {
        this.emitControl();
      }
    }
  }

  /**
   * Recomputes forward, strafe, turn, pitch, and roll values from keys and button state.
   */
  recomputeState() {
    const forward = Math.max(0, Math.min(1, this.throttleSetting));

    let rcsForward = 0;
    if (this.keys.KeyW) rcsForward += 1.0;
    if (this.keys.KeyS) rcsForward -= 1.0;
    if (this.touchLeft.active && this.leftStickForward !== undefined) {
      rcsForward = this.leftStickForward;
    }
    rcsForward = Math.max(-1, Math.min(1, rcsForward));

    let strafe = 0;
    if (this.keys.KeyQ) strafe -= 1.0; // Strafe Port
    if (this.keys.KeyE) strafe += 1.0; // Strafe Starboard
    if (this.touchLeft.active && this.leftStickStrafe !== undefined) {
      strafe = this.leftStickStrafe;
    }

    let heave = 0;
    if (this.keys.KeyF) heave += 1.0; // Dorsal heave (+Z) via ventral jets
    if (this.keys.KeyC) heave -= 1.0; // Ventral heave (-Z) via dorsal jets

    let turn = 0;
    if (this.keys.KeyA || this.keys.ArrowLeft) turn -= 1.0;  // Turn LEFT / Port / CCW (omega < 0)
    if (this.keys.KeyD || this.keys.ArrowRight) turn += 1.0; // Turn RIGHT / Starboard / CW (omega > 0)
    if (this.touchRight.active && this.rightStickTurn !== undefined) {
      turn = this.rightStickTurn;
    }

    let pitch = 0;
    if (this.keys.ArrowUp) pitch -= 1.0;   // Pitch forwards / nose down (-1.0)
    if (this.keys.ArrowDown) pitch += 1.0; // Pull back / nose up (+1.0)
    if (this.touchRight.active && this.rightStickPitch !== undefined) {
      pitch = this.rightStickPitch;
    }
    pitch = Math.max(-1.0, Math.min(1.0, pitch));

    let roll = this.buttonRoll || 0;
    if (this.keys.KeyR || this.keys.BracketLeft) roll -= 1.0; // Roll Port / CCW (ventralRoll)
    if (this.keys.KeyT || this.keys.BracketRight) roll += 1.0; // Roll Starboard / CW (dorsalRoll)
    roll = Math.max(-1, Math.min(1, roll));

    this.state.forward = forward;
    this.state.rcsForward = rcsForward;
    this.state.strafe = strafe;
    this.state.heave = heave;
    this.state.turn = turn;
    this.state.roll = roll;
    this.state.pitch = pitch;
    this.state.throttle = this.throttleSetting;
  }

  /**
   * Smoothly ramps throttle setting while keys are held and syncs UI.
   *
   * @param {number} [dt=0.016]
   */
  step(dt = 0.016) {
    if (!this.canHandleInput()) return;
    let changed = false;
    const rampRate = 0.55;

    if (this.keys.ShiftLeft || this.keys.ShiftRight || this.keys.Equal) {
      if (this.isMainDriveOffline()) {
        if (this.throttleSetting !== 0) {
          this.throttleSetting = 0;
          this.syncThrottleUI(true);
          this.recomputeState();
        }
      } else {
        const prev = this.throttleSetting;
        this.throttleSetting = Math.min(1.0, this.throttleSetting + rampRate * dt);
        if (Math.abs(this.throttleSetting - prev) > 1e-4) changed = true;
      }
    }

    if (this.keys.ControlLeft || this.keys.ControlRight || this.keys.Minus) {
      const prev = this.throttleSetting;
      this.throttleSetting = Math.max(0.0, this.throttleSetting - rampRate * dt);
      if (Math.abs(this.throttleSetting - prev) > 1e-4) changed = true;
    }

    const now = this._getNow();
    if (changed) {
      this.syncThrottleUI(true);
      this.recomputeState();
      this.emitHelmInputCoalesced({}, now);
    } else if (
      this._pendingContinuousHelmExtra &&
      this._lastContinuousHelmEmitAt != null &&
      (now - this._lastContinuousHelmEmitAt) >= INPUT_COALESCE_MS
    ) {
      this._flushCoalescedHelmInput(now);
    }
  }

  /**
   * Directly sets the persistent engine throttle setting [0..1] and syncs UI.
   *
   * @param {number} val
   */
  setThrottleSetting(val) {
    const clamped = Math.max(0.0, Math.min(1.0, Number(val) || 0));
    if (this.isMainDriveOffline() && clamped > 0) {
      const hadThrottle = this.throttleSetting !== 0;
      this.throttleSetting = 0;
      this.syncThrottleUI(true);
      this.recomputeState();
      if (hadThrottle) this.emitHelmInput();
      return;
    }
    this.throttleSetting = clamped;
    this.syncThrottleUI(true);
    this.recomputeState();
    this.emitHelmInput();
  }

  /**
   * Synchronizes throttle slider and text percentage readout.
   *
   * @param {boolean} [updateSlider=true]
   */
  syncThrottleUI(updateSlider = true) {
    if (typeof document === 'undefined') return;
    const pct = Math.round(this.throttleSetting * 100);
    const valEl = document.getElementById('helm-throttle-value');
    if (valEl) valEl.textContent = `${pct}%`;
    if (updateSlider) {
      const slider = document.getElementById('helm-throttle-slider');
      if (slider && Number(slider.value) !== pct) {
        slider.value = String(pct);
      }
    }
  }

  /**
   * Evaluates keyboard state (alias for recomputeState).
   */
  updateStateFromKeyboard() {
    this.recomputeState();
  }

  _getNow() {
    if (typeof this._now === 'function') return this._now();
    return (typeof performance !== 'undefined' && typeof performance.now === 'function')
      ? performance.now()
      : Date.now();
  }

  _clearHelmCoalesce() {
    if (this._helmCoalesceTimer) {
      clearTimeout(this._helmCoalesceTimer);
      this._helmCoalesceTimer = null;
    }
    this._pendingContinuousHelmExtra = null;
  }

  _flushCoalescedHelmInput(now = this._getNow()) {
    const pending = this._pendingContinuousHelmExtra;
    this._clearHelmCoalesce();
    if (!pending) return;
    if (!this.canHandleInput()) return;
    this._lastContinuousHelmEmitAt = now;
    this.emitHelmInput(pending);
  }

  /**
   * Coalesces continuous pointer/thumbstick/throttle-ramp updates to <= 30 Hz
   * with an immediate leading edge and a trailing-edge flush for the latest state.
   */
  emitHelmInputCoalesced(extra = {}, now = this._getNow()) {
    if (this._lastContinuousHelmEmitAt == null || (now - this._lastContinuousHelmEmitAt) >= INPUT_COALESCE_MS) {
      this._clearHelmCoalesce();
      this._lastContinuousHelmEmitAt = now;
      this.emitHelmInput(extra);
      return;
    }
    this._pendingContinuousHelmExtra = extra;
    if (!this._helmCoalesceTimer) {
      const remaining = Math.max(0, INPUT_COALESCE_MS - (now - this._lastContinuousHelmEmitAt));
      this._helmCoalesceTimer = setTimeout(() => {
        this._helmCoalesceTimer = null;
        this._flushCoalescedHelmInput();
      }, remaining);
    }
  }

  /**
   * Dispatches helm_input over network socket.
   */
  emitHelmInput(extra = {}) {
    this._clearHelmCoalesce();
    this._lastContinuousHelmEmitAt = this._getNow();
    if (this.canHandleInput()) {
      try {
        this.checkRcsFaultAlert(extra);
      } catch (_err) {
        // Alert is best-effort and must never block helm input.
      }
    }
    this.send({
      type: 'helm_input',
      forward: this.state.forward,
      rcsForward: this.state.rcsForward,
      strafe: this.state.strafe,
      heave: this.state.heave,
      turn: this.state.turn,
      roll: this.state.roll,
      pitch: this.state.pitch,
      mainThrottle: this.state.forward,
      throttleSetting: this.throttleSetting,
      ...extra,
    });
  }

  /**
   * Plays a slight alert when a manual manoeuvre newly engages a damaged or
   * offline RCS jet. Rising-edge only, with a cooldown between alerts.
   *
   * @param {object} [extra={}] - Extra helm input fields (e.g. { stopRoll: true })
   * @returns {boolean} True when the alert sound was triggered
   */
  checkRcsFaultAlert(extra = {}) {
    const ship = this._lastShip;
    if (!this._rcsFaultActive) this._rcsFaultActive = new Set();
    if (!ship) {
      this._rcsFaultActive = new Set();
      return false;
    }
    if (this.isDriveRestricted(ship)) {
      this._rcsFaultActive = new Set();
      return false;
    }

    const rcsPower = ship.powerMap?.rcs_thrusters ?? 1;
    const jets = getManeuverJets({ ...this.state, stopRoll: extra.stopRoll === true }, ship);
    const faulty = jets.filter((k) => getRcsJetStatus(ship.thrusters?.[k], rcsPower) !== 'nominal');
    const isNew = faulty.some((k) => !this._rcsFaultActive.has(k));
    this._rcsFaultActive = new Set(faulty);
    if (!isNew) return false;

    const now = this._now
      ? this._now()
      : ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now());
    const last = this._lastRcsFaultAlertAt ?? -Infinity;
    if (now - last < RCS_FAULT_ALERT_COOLDOWN_MS) return false;

    this._lastRcsFaultAlertAt = now;
    if (this.sound && typeof this.sound.playRcsFaultAlert === 'function') {
      this.sound.playRcsFaultAlert();
    }
    return true;
  }

  /**
   * Dispatches control input over network socket (alias for emitHelmInput).
   */
  emitControl(extra = {}) {
    return this.emitHelmInput(extra);
  }

  /**
   * Plays an LCARS dual-tone chirp when supported, falling back to the legacy
   * conduit click for minimal mock synths.
   *
   * @param {'select'|'open'|'close'|'confirm'} [variant='select']
   */
  _playControlFeedback(variant = 'select') {
    if (!this.sound) return;
    if (typeof this.sound.playLcarsChirp === 'function') {
      this.sound.playLcarsChirp(variant);
      return;
    }
    if (typeof this.sound.playConduitClick === 'function') {
      this.sound.playConduitClick();
    }
  }

  /**
   * Toggles SAS mode.
   */
  toggleSas() {
    if (!this.canHandleInput() || this.isSasOffline()) return;
    this.emitHelmInput({ toggleSas: true });
    this._playControlFeedback('select');
  }

  /**
   * Stops active roll using counter-torque roll damper.
   */
  stopRoll() {
    if (!this.canHandleInput()) return;

    if (this._lastShip) {
      if (this.isDriveRestricted(this._lastShip)) return;
      if (this._lastShip.powerMap && (this._lastShip.powerMap.rcs_thrusters ?? 0) <= 0) return;
    }

    this.buttonRoll = 0;
    this.state.roll = 0;
    this.emitHelmInput({ stopRoll: true, roll: 0 });
    if (this.sound && typeof this.sound.playRcsHiss === 'function') {
      this.sound.playRcsHiss();
    }
  }

  /**
   * Toggles turn-and-burn: flip retrograde and burn until velocity is zero.
   * Cuts the throttle first so the server does not treat it as a thrust change.
   */
  toggleTurnAndBurn() {
    if (!this.canHandleInput()) return;
    if (!this.latestTurnAndBurn && (this.isMainDriveOffline() || this.isSasOffline() || this.isRcsOffline())) return;
    if (this.latestTurnAndBurn) {
      this.emitHelmInput({ toggleTurnAndBurn: true, turn: 0, pitch: 0 });
    } else {
      this.throttleSetting = 0;
      this.syncThrottleUI(true);
      this.recomputeState();
      this.state.forward = 0;
      this.state.rcsForward = 0;
      this.state.turn = 0;
      this.state.pitch = 0;
      this.emitHelmInput({ toggleTurnAndBurn: true, forward: 0, rcsForward: 0, mainThrottle: 0, turn: 0, pitch: 0 });
    }
    this._playControlFeedback('select');
  }

  /**
   * Toggles Auto-Dodge Evasive RCS mode (mutually exclusive with Auto-Orient
   * presets and Turn & Burn; turns off any active auto-steering mode).
   */
  toggleAutoDodge() {
    if (!this.canHandleInput()) return;
    if (!this.latestAutoDodge && (this.isSystemsRestricted() || this.isSasOffline() || this.isRcsAnyOffline())) {
      return;
    }
    this.state.rcsForward = 0;
    this.state.strafe = 0;
    this.state.heave = 0;
    this.state.turn = 0;
    this.state.pitch = 0;
    this.emitHelmInput({
      toggleAutoDodge: true,
      rcsForward: 0,
      strafe: 0,
      heave: 0,
      turn: 0,
      pitch: 0,
    });
    this._playControlFeedback('select');
  }

  /**
   * Commands the SAS flight computer to auto-orient toward a target vector.
   *
   * @param {'prograde'|'retrograde'|'target'|'anti_target'|'port_enemy'|'starboard_enemy'} mode
   */
  setAutoOrient(mode) {
    if (!this.canHandleInput() || this.isSasOffline()) return;
    this.state.turn = 0;
    this.state.pitch = 0;
    this.emitHelmInput({ toggleAutoOrient: mode, turn: 0, pitch: 0 });
    this._playControlFeedback('select');
  }

  /**
   * Triggers hyperspace jump toggle: initiates charging from ready, or aborts active charging.
   */
  triggerHyperspace() {
    if (!this.canHandleInput()) return;
    const ship = this._lastShip;
    if (ship && !hasShipHyperspace(ship)) return;
    if (ship) {
      const hs = ship.hyperspace || {};
      const hsState = hs.state || 'ready';
      const inWormhole = ship.wormhole?.state === 'transit';
      if (inWormhole || hsState === 'jumping' || hsState === 'rebooting') return;
      if (hsState === 'ready') {
        const hsPower = ship.powerMap?.hyperspace ?? 1;
        const hsHealth = hs.health ?? 100;
        if (hsPower <= 0 || hsHealth <= 0 || ship.destroyed) return;
      }
    }
    this.send({ type: 'helm_input', toggleHyperspace: true });
    this._playControlFeedback('select');
  }

  /**
   * Normalizes angle into [-PI, PI] range.
   *
   * @param {number} rad
   * @returns {number}
   */
  normalizeAngle(rad) {
    return ((rad + Math.PI) % (Math.PI * 2) + (Math.PI * 2)) % (Math.PI * 2) - Math.PI;
  }

  /**
   * Updates relative enemy vector HUD overlay (relative bearing, elevation, distance, velocity).
   *
   * @param {object} ship - Player's ship snapshot
   * @param {object} enemyShip - Opponent's ship snapshot
   */
  resolveHelmEnemy(ship, snapshot) {
    const ships = snapshot?.ships || {};
    if (!ship) return { ship: null, mode: 'NONE' };
    if (ship.resolvedHelmTargetId && ships[ship.resolvedHelmTargetId]) {
      return {
        ship: ships[ship.resolvedHelmTargetId],
        mode: ship.resolvedHelmTargetMode || 'AUTO',
      };
    }
    const myAlliance = ship.alliance || ship.team || ship.id;
    const isVis = (t) => t && t.id !== ship.id && !t.destroyed && (t.hullHp === undefined || t.hullHp > 0)
      && (t.alliance || t.team || t.id) !== myAlliance
      && t.hyperspace?.state !== 'jumping'
      && (!Array.isArray(ship.visibleHostileIds) || ship.visibleHostileIds.includes(t.id));

    if (ship.designatedTargetId && isVis(ships[ship.designatedTargetId])) {
      return { ship: ships[ship.designatedTargetId], mode: 'LOCK' };
    }
    let closest = null;
    let bestDist = Infinity;
    for (const s of Object.values(ships)) {
      if (!isVis(s) || !s.pos || !ship.pos) continue;
      const d = Math.hypot(s.pos.x - ship.pos.x, s.pos.y - ship.pos.y, (s.pos.z || 0) - (ship.pos.z || 0));
      if (d < bestDist) {
        bestDist = d;
        closest = s;
      }
    }
    if (closest) return { ship: closest, mode: 'AUTO' };
    return { ship: null, mode: 'NONE' };
  }

  updateEdgeIndicators(myShip, snapshot, renderer, lobbyOpen = false) {
    if (typeof document === 'undefined' || !renderer || typeof renderer.projectShipsToViewportEdges !== 'function') return;
    const container = document.getElementById('enemy-edge-indicators');
    if (!container) return;

    const sensorsOffline = !myShip || myShip.sensorsOnline === false || myShip.hyperspace?.state === 'jumping';
    if (lobbyOpen || sensorsOffline) {
      container.innerHTML = '';
      return;
    }

    const viewportRect = renderer.canvas?.getBoundingClientRect
      ? renderer.canvas.getBoundingClientRect()
      : { width: renderer.width || 1280, height: renderer.height || 720 };
    const allShips = Object.values(snapshot?.ships || {});
    const indicators = renderer.projectShipsToViewportEdges(
      myShip,
      allShips,
      myShip.designatedTargetId || null,
      viewportRect
    ).filter((ind) => ind.visible && !ind.inFrustum);

    if (!this._edgeIndicatorPool) this._edgeIndicatorPool = [];
    while (this._edgeIndicatorPool.length < indicators.length) {
      const el = document.createElement('div');
      el.className = 'enemy-edge-indicator multi-edge-indicator';
      el.innerHTML = '<div class="edge-arrow-icon"></div><span class="edge-dist-tag"></span><span class="edge-tgt-tag"></span>';
      container.appendChild(el);
      this._edgeIndicatorPool.push(el);
    }
    for (let i = 0; i < this._edgeIndicatorPool.length; i++) {
      const el = this._edgeIndicatorPool[i];
      const info = indicators[i];
      if (!info) {
        el.classList.add('hidden');
        el.style.display = 'none';
        continue;
      }
      el.classList.remove('hidden');
      el.style.display = '';
      el.classList.toggle('is-ally', Boolean(info.isAlly));
      el.classList.toggle('is-designated', Boolean(info.isDesignated));
      el.style.left = `${info.screenX}px`;
      el.style.top = `${info.screenY}px`;
      el.style.opacity = String(Number(info.opacity ?? 0.85).toFixed(2));
      el.style.transform = `translate(-50%, -50%) scale(${Number(info.scale ?? 1).toFixed(2)})`;
      el.style.setProperty('--edge-color', info.color || '#f43f5e');
      const arrowEl = el.querySelector('.edge-arrow-icon');
      if (arrowEl) {
        arrowEl.style.transform = `rotate(${info.arrowAngleRad + Math.PI / 2}rad)`;
        arrowEl.style.borderBottomColor = info.color || '#f43f5e';
      }
      const distEl = el.querySelector('.edge-dist-tag');
      if (distEl) distEl.textContent = `${Math.round(info.distanceMeters || 0)}m`;
      const tgtEl = el.querySelector('.edge-tgt-tag');
      if (tgtEl) {
        tgtEl.textContent = info.tag || '';
        tgtEl.style.display = info.tag ? '' : 'none';
      }
    }
  }

  updateEnemyVector(ship, enemyShip, mode = null) {
    if (typeof document === 'undefined') return;

    const card = document.getElementById('helm-enemy-vector');
    const statusEl = document.getElementById('helm-enemy-status');
    const arrowEl = document.getElementById('helm-enemy-arrow');
    const bearingEl = document.getElementById('helm-enemy-bearing');
    const velocityEl = document.getElementById('helm-enemy-velocity');

    if (!card) return;

    const isEnemyInWarp = enemyShip?.hyperspace?.state === 'jumping';
    const isSensorsOffline = ship?.sensorsOnline === false;
    const isObscured = !ship ||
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

    const setEnemyOrientDisabled = (disabled) => {
      if (typeof document.querySelectorAll !== 'function') return;
      const btns = document.querySelectorAll('.lcars-helm-orient-btn[data-orient="target"], .lcars-helm-orient-btn[data-orient="port_enemy"], .lcars-helm-orient-btn[data-orient="starboard_enemy"], .lcars-helm-orient-btn[data-orient="away"]');
      btns.forEach((b) => {
        b.disabled = Boolean(disabled);
        b.classList?.toggle('is-disabled', Boolean(disabled));
      });
    };

    if (isObscured) {
      card.classList.add('obscured');
      setEnemyOrientDisabled(true);
      let statusText = 'SIGNAL OBSCURED / NEBULA';
      if (isSensorsOffline) {
        statusText = 'SENSORS OFFLINE';
      } else if (isEnemyInWarp) {
        statusText = 'NO TARGET LOCK';
      } else if (!enemyShip || ship.targetAvailable === false) {
        statusText = 'NO SIGNAL';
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
    setEnemyOrientDisabled(false);
    const resolvedMode = mode ?? ship.resolvedHelmTargetMode ?? null;
    if (statusEl) {
      if (resolvedMode === 'LOCK') {
        statusEl.textContent = `LOCK: ${enemyShip.name || enemyShip.id}`;
      } else if (resolvedMode === 'AUTO') {
        statusEl.textContent = 'AUTO: CLOSEST';
      } else {
        statusEl.textContent = 'TRACKING';
      }
    }

    const dx = enemyShip.pos.x - ship.pos.x;
    const dy = enemyShip.pos.y - ship.pos.y;
    const dz = (enemyShip.pos.z || 0) - (ship.pos.z || 0);

    const enemyAngle = Math.atan2(dy, dx);
    const relYaw = this.normalizeAngle(enemyAngle - (ship.angle || 0));
    const distHoriz = Math.hypot(dx, dy);
    const rng = Math.hypot(dx, dy, dz);
    const elvDeg = Math.round(Math.atan2(dz, Math.max(1, distHoriz)) * 180 / Math.PI);

    // Rotate arrow by relative yaw in degrees (0° nose forward / up, +90° right / starboard)
    const arrowDeg = (relYaw * 180 / Math.PI).toFixed(1);
    if (arrowEl) {
      arrowEl.style.transform = `rotate(${arrowDeg}deg)`;
    }

    // Relative bearing in 000°-359° format
    const relBrgDeg = Math.round((((relYaw * 180 / Math.PI) % 360) + 360) % 360).toString().padStart(3, '0');
    const elvSign = elvDeg >= 0 ? '+' : '-';
    if (bearingEl) {
      bearingEl.textContent = `BRG ${relBrgDeg}° | ELV ${elvSign}${Math.abs(elvDeg)}° | RNG ${Math.round(rng)}m`;
    }

    // Enemy velocity, heading, closing speed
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
   * Updates the Helm enemy-railgun / Wave Motion Gun charge & aim threat cue.
   *
   * @param {object} ship - Player ship snapshot
   * @param {object|null} enemyShip - Opposing ship snapshot
   */
  updateRailgunThreatUI(ship, enemyShip) {
    if (typeof document === 'undefined') return;
    const banner = document.getElementById('helm-railgun-threat');
    if (!banner) return;
    const labelEl = document.getElementById('helm-railgun-threat-label');
    const detailEl = document.getElementById('helm-railgun-threat-detail');

    const snapshot = this.latestSnapshot || { state: 'playing', replayActive: false };
    const threat = evaluateRailgunThreat(ship, enemyShip, snapshot);
    if (!threat?.active) {
      banner.classList.add('hidden');
      banner.classList.remove('in-sights');
      banner.classList.remove('armed');
      return;
    }

    banner.classList.remove('hidden');
    if (threat.inSights) banner.classList.add('in-sights');
    else banner.classList.remove('in-sights');
    if (threat.armed) banner.classList.add('armed');
    else banner.classList.remove('armed');

    let label;
    if (threat.armed) {
      label = threat.isDreadnought ? 'WMG ARMED' : 'RAILGUN ARMED';
    } else if (threat.inSights) {
      label = threat.isDreadnought ? 'WMG LOCKING' : 'RAILGUN IN SIGHTS';
    } else {
      label = threat.isDreadnought ? 'WMG CHARGING' : 'RAILGUN CHARGE';
    }
    if (labelEl) labelEl.textContent = label;
    if (detailEl) {
      detailEl.textContent = `${Math.round(threat.chargeProgress * 100)}% | ${Math.round(threat.sightErrDeg)}°`;
    }
  }

  /**
   * Updates all Helm HUD gauges, thruster indicators, action buttons, and enemy vector overlay from latest ship state snapshot.
   *
   * @param {object} ship - Ship state object from snapshot
   * @param {object} [enemyShip] - Opponent ship state object from snapshot
   */
  /**
   * Drives #helm-combo-cue from the ship's bridge combo state (DOM writes only on change).
   */
  _updateComboCue(ship) {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const cue = document.getElementById('helm-combo-cue');
    if (!cue) return;
    const cueData = this.isActive && !this._isBlockedByState() ? computeComboCue(ship) : null;
    const sig = cueData ? `${cueData.label}|${cueData.detail}` : '';
    if (sig === this._comboCueSig) return;
    this._comboCueSig = sig;
    cue.classList?.toggle?.('hidden', !cueData);
    if (!cueData) return;
    const labelEl = document.getElementById('helm-combo-cue-label');
    const detailEl = document.getElementById('helm-combo-cue-detail');
    if (labelEl) labelEl.textContent = cueData.label;
    if (detailEl) detailEl.textContent = cueData.detail;
  }

  updateHUD(ship, enemyShip) {
    if (!ship) return;
    this._lastShip = ship;
    this._updateComboCue(ship);

    if (this._isBlockedByState()) {
      if (this.throttleSetting !== 0) {
        this.throttleSetting = 0;
        this.syncThrottleUI(true);
      }
      this.resetInputs(false);
    }

    if (enemyShip !== undefined) {
      this._lastEnemyShip = enemyShip;
    }
    const currentEnemyShip = enemyShip || this._lastEnemyShip || null;

    // Hyperspace / wormhole / offline main drive transition tracking
    const hs = ship.hyperspace || {};
    const hsState = hs.state || 'ready';
    const hsCharge = hs.charge || 0;
    const rebootTimer = hs.rebootTimer || 0;
    const { stage1Sec, rebootDuration } = getHyperspaceRebootTimings(ship);
    const hsPower = ship.powerMap?.hyperspace ?? 1;
    const hsHealth = hs.health ?? 100;
    const inWormhole = ship.wormhole?.state === 'transit';

    const driveRestricted = this.isDriveRestricted(ship);
    const systemsRestricted = this.isSystemsRestricted(ship);
    const mainOffline = this.isMainDriveOffline(ship);
    const sasOffline = this.isSasOffline(ship);

    const wasOffline = Boolean(this._wasMainDriveUnavailable ?? this._wasHyperspaceStage0Offline);
    if (mainOffline) {
      if (!wasOffline || this.throttleSetting !== 0) {
        this.throttleSetting = 0;
        this.syncThrottleUI(true);
        this.recomputeState();
      }
    }
    this._wasMainDriveUnavailable = mainOffline;
    this._wasHyperspaceStage0Offline = driveRestricted;

    if (typeof document === 'undefined') return;

    // 1. Kinematic Telemetry
    const speedEl = document.getElementById('helm-speed');
    const speed = ship.vel ? Math.hypot(ship.vel.x, ship.vel.y, ship.vel.z || 0) : 0;
    if (speedEl && ship.vel) {
      _setText(speedEl, `${speed.toFixed(1)} m/s`);
    }

    const headingEl = document.getElementById('helm-heading');
    if (headingEl && ship.angle !== undefined) {
      const deg = ((((ship.angle * 180 / Math.PI) % 360) + 360) % 360).toFixed(1);
      _setText(headingEl, `${deg.padStart(5, '0')}°`);
    }

    const omegaEl = document.getElementById('helm-omega');
    if (omegaEl && ship.omega !== undefined) {
      _setText(omegaEl, `${ship.omega.toFixed(3)} rad/s`);
    }

    // Roll Telemetry (φ / ωx)
    const rollEl = document.getElementById('helm-roll-telemetry');
    if (rollEl) {
      const rollAngle = ship.rollAngle !== undefined
        ? ship.rollAngle
        : ((ship.rollState || 0) * Math.PI);
      const rollDeg = ((((rollAngle * 180 / Math.PI) % 360) + 360) % 360).toFixed(1);
      const rollOmega = (ship.rollOmega !== undefined ? ship.rollOmega : (ship.omegaX || 0)).toFixed(2);
      const invertedSuffix = Math.cos(rollAngle) < 0 ? ' [INVERTED]' : '';
      _setText(rollEl, `${rollDeg}° (${rollOmega} rad/s)${invertedSuffix}`);
    }

    // Pitch Telemetry
    const pitchEl = document.getElementById('helm-pitch');
    if (pitchEl) {
      const p = ship.pitch || 0;
      const deg = (p * 180 / Math.PI).toFixed(1);
      const sign = p >= 0 ? '+' : '';
      _setText(pitchEl, `${sign}${deg}°`);
    }

    // Altitude / Elevation Z Telemetry
    const altEl = document.getElementById('helm-alt');
    if (altEl) {
      const z = Math.round(ship.pos?.z || 0);
      const sign = z >= 0 ? '+' : '';
      _setText(altEl, `${sign}${z}m`);
    }

    const throttleEl = document.getElementById('helm-throttle');
    if (throttleEl && ship.mainDrive) {
      const effectiveThrottle = (mainOffline || ship.mainDrive.isFiring === false)
        ? 0
        : (ship.mainDrive.throttle || 0);
      const pct = Math.round(effectiveThrottle * 100);
      _setText(throttleEl, `${pct}%`);
    }

    // 2. Main Drive Offline, Thermal Safety & Overheat Flashing Alerts
    const mainOverheated = Boolean(ship.mainDrive?.overheated || ship.thermal?.mainDrive?.overheated);
    const mainFailed = Boolean(ship.mainDrive?.failed || ship.thermal?.mainDrive?.failed);
    const mainPower = ship.powerMap?.main_drive ?? 1;
    const mainCoolant = (ship.powerMap?.coolantMap ?? ship.powerMap?.coolant)?.main_drive ?? 1;
    const { safeFraction: mainSafeFraction, unsafe: mainUnsafe } = getSafeControlFraction(mainPower, mainCoolant);

    const throttleSlider = document.getElementById('helm-throttle-slider');
    const rawSliderVal = throttleSlider ? Number(throttleSlider.value) : NaN;
    const sliderMax = throttleSlider ? (Number(throttleSlider.max) || 100) : 100;
    const throttleFrac = Number.isFinite(rawSliderVal)
      ? Math.max(0, Math.min(1, rawSliderVal / sliderMax))
      : Math.max(0, Math.min(1, Number(ship.mainDrive?.throttle ?? this.throttleSetting ?? 0)));
    const throttleInDanger = !mainOffline && throttleFrac > mainSafeFraction + 0.005;

    const throttlePanel = document.getElementById('helm-throttle-panel') || document.getElementById('throttle-panel');
    if (throttlePanel) {
      if (mainOffline) {
        throttlePanel.classList.add('alert-flash-red');
        throttlePanel.classList.remove('alert-flash-yellow');
      } else if (mainOverheated) {
        throttlePanel.classList.add('alert-flash-yellow');
        throttlePanel.classList.remove('alert-flash-red');
      } else {
        throttlePanel.classList.remove('alert-flash-red', 'alert-flash-yellow');
      }
      if (throttleInDanger) throttlePanel.classList.add('thermal-unsafe');
      else throttlePanel.classList.remove('thermal-unsafe');
      if (mainFailed) throttlePanel.classList.add('thermal-failed');
      else throttlePanel.classList.remove('thermal-failed');
    }
    if (throttleSlider) {
      throttleSlider.disabled = mainOffline;
      throttleSlider.style?.setProperty?.('--throttle-safe-pct', `${Math.round(mainSafeFraction * 100)}%`);
      if (throttleSlider.classList) {
        if (mainOffline) {
          throttleSlider.classList.add('offline');
        } else {
          throttleSlider.classList.remove('offline');
        }
        if (!mainOffline && mainSafeFraction < 0.999) {
          throttleSlider.classList.add('has-danger-zone');
        } else {
          throttleSlider.classList.remove('has-danger-zone');
        }
        if (throttleInDanger) {
          throttleSlider.classList.add('throttle-in-danger');
        } else {
          throttleSlider.classList.remove('throttle-in-danger');
        }
      }
    }
    const btnThrottleMax = document.getElementById('btn-throttle-max');
    if (btnThrottleMax) {
      btnThrottleMax.disabled = mainOffline;
      if (btnThrottleMax.classList) {
        if (mainOffline) {
          btnThrottleMax.classList.add('disabled');
        } else {
          btnThrottleMax.classList.remove('disabled');
        }
        if (!mainOffline && mainUnsafe) {
          btnThrottleMax.classList.add('throttle-unsafe');
        } else {
          btnThrottleMax.classList.remove('throttle-unsafe');
        }
      }
    }

    // 3. RCS Thrusters Nozzles (10 banks: 6 original + 4 pitch)
    const helmDiagramEl = document.getElementById('rcs-ship-diagram');
    applyHullDiagramLayout(helmDiagramEl, ship.hullClass || ship.shipClass, { prefix: 'helm' });

    const nozzleKeys = [
      'bowPort', 'bowStarboard', 'sternPort', 'sternStarboard', 'dorsalRoll', 'ventralRoll',
      'bowDorsal', 'bowVentral', 'sternDorsal', 'sternVentral'
    ];
    const rcsSystemPower = ship.powerMap?.rcs_thrusters ?? 1;
    // Per-element signatures of the last DOM write; unchanged lights skip classList/setAttribute.
    if (!this._rcsLightSig) this._rcsLightSig = new Map();
    for (const nozzleKey of nozzleKeys) {
      let light = document.getElementById(`rcs-${nozzleKey}`);
      if (!light) {
        const kebab = nozzleKey.replace(/([A-Z])/g, '-$1').toLowerCase();
        light = document.getElementById(`rcs-${kebab}`);
      }
      if (!light) continue;

      const thruster = ship.thrusters?.[nozzleKey];
      const status = getRcsJetStatus(thruster, rcsSystemPower);
      const firing = status !== 'offline' && Boolean(thruster && (thruster.isFiring || (thruster.throttle || 0) > 0));
      const sig = firing ? `${status}|f` : status;
      if (this._rcsLightSig.get(light) === sig) continue;
      this._rcsLightSig.set(light, sig);

      light.classList.remove('nominal', 'firing', 'damaged', 'offline', 'destroyed');
      light.classList.add(status);
      if (firing) {
        light.classList.add('firing');
      }
      if (typeof light.setAttribute === 'function') {
        light.setAttribute('data-status', status);
      }
    }

    // 3b. Shield outline (cyan when overcharged, green -> yellow -> red per quadrant, dashed red when offline/failed; hidden when unshielded)
    if (!this._shieldArcSig) this._shieldArcSig = new Map();
    const hasShields = ship.hasShields !== false &&
      ship.shields?.hasShields !== false &&
      (!ship.hullClass || hullHasShields(ship.hullClass));
    const rcsPanelEl = typeof document.querySelector === 'function' ? document.querySelector('.rcs-panel') : null;
    const helmShieldStatusEl = document.getElementById('helm-shield-status');
    rcsPanelEl?.classList?.toggle?.('no-shields', !hasShields);
    helmDiagramEl?.classList?.toggle?.('no-shields', !hasShields);
    if (helmShieldStatusEl) {
      if (!hasShields) {
        helmShieldStatusEl.classList?.remove?.('hidden');
        const nextShieldText = `NO SHIELDS · ARMOR ${Math.round(ship.armor ?? 180)}`;
        if (helmShieldStatusEl.textContent !== nextShieldText) helmShieldStatusEl.textContent = nextShieldText;
      } else {
        helmShieldStatusEl.classList?.add?.('hidden');
      }
    }
    for (const quad of ['fore', 'aft', 'port', 'starboard']) {
      const arc = document.getElementById(`helm-shield-${quad}`);
      if (!arc) continue;
      if (!hasShields) {
        const sig = 'unshielded';
        if (this._shieldArcSig.get(arc) === sig) continue;
        this._shieldArcSig.set(arc, sig);
        if (arc.style) {
          arc.style.stroke = 'none';
          arc.style.display = 'none';
        }
        arc.classList?.remove?.('offline');
        arc.classList?.add?.('unshielded');
        arc.setAttribute?.('data-pct', 'N/A');
        continue;
      }
      const hp = ship.shields?.hp?.[quad];
      const maxHp = ship.shields?.maxHp?.[quad];
      const online = ship.shields?.online?.[quad];
      const quadFailed = Boolean(ship.shields?.failed?.[quad]) || (ship.shields?.emitterHealth?.[quad] ?? 100) <= 0;
      const effectiveOnline = online !== false && !quadFailed;
      const stroke = getShieldLineColor(hp, maxHp, effectiveOnline, true);
      const pct = Number.isFinite(hp) && Number.isFinite(maxHp) && maxHp > 0
        ? Math.round(Math.min(1, Math.max(0, hp / maxHp)) * 100)
        : 0;
      const isOffline = !effectiveOnline;
      const sig = `${stroke}|${isOffline ? 1 : 0}|${pct}`;
      const prevSig = this._shieldArcSig.get(arc);
      if (prevSig === sig) continue;
      this._shieldArcSig.set(arc, sig);

      if (prevSig === 'unshielded') {
        if (arc.style && arc.style.display === 'none') arc.style.display = '';
        arc.classList?.remove?.('unshielded');
      }
      if (arc.style) arc.style.stroke = stroke;
      if (arc.classList) {
        if (isOffline) arc.classList.add('offline');
        else arc.classList.remove('offline');
      }
      if (typeof arc.setAttribute === 'function') {
        arc.setAttribute('data-pct', String(pct));
      }
    }

    // Flight HUD canvas (fighter-style heading tape, pitch ladder, roll scale)
    try {
      const hudCanvas = document.getElementById('helm-hud-canvas');
      if (hudCanvas && typeof hudCanvas.getContext === 'function') {
        const hudCtx = hudCanvas.getContext('2d');
        if (hudCtx) {
          drawFlightHud(hudCtx, hudCanvas.width || 440, hudCanvas.height || 220, ship);
        }
      }
    } catch (_err) {
      // Headless / mocked canvas: HUD drawing is best-effort.
    }

    // 4. RCS Availability, Thermal Safety, Orientation Presets, Roll & Gimbal Fallback Alerts
    const rcsOffline = this.isRcsOffline(ship);
    const rcsOverheated = Boolean(ship.thermal?.rcs?.overheated);
    const rcsFailed = Boolean(ship.thermal?.rcs?.failed);
    const rcsCoolant = (ship.powerMap?.coolantMap ?? ship.powerMap?.coolant)?.rcs_thrusters ?? 1;
    const rcsUnsafe = !rcsOffline && getSafeControlFraction(rcsSystemPower, rcsCoolant).unsafe;
    const gimbalSteeringAvail = !mainOffline && ship.mainDrive?.isFiring !== false && (ship.mainDrive?.throttle || 0) > 0.01;

    const orientPresetIds = [
      'btn-orient-prograde', 'btn-orient-retrograde', 'btn-orient-target',
      'btn-orient-anti-target', 'btn-orient-port-enemy', 'btn-orient-starboard-enemy',
    ];
    const rollButtonIds = ['btn-roll-port', 'btn-stop-roll', 'btn-roll-starboard'];

    for (const id of orientPresetIds) {
      const el = document.getElementById(id);
      if (!el?.classList) continue;
      if (rcsOffline || sasOffline) el.classList.add('alert-flash-red');
      else el.classList.remove('alert-flash-red');
    }

    const rcsHudZones = [
      document.getElementById('stick-left-zone'),
      document.getElementById('stick-right-zone'),
      ...rollButtonIds.map((id) => document.getElementById(id)),
    ];
    for (const el of rcsHudZones) {
      if (!el?.classList) continue;
      if (rcsUnsafe) el.classList.add('thermal-unsafe');
      else el.classList.remove('thermal-unsafe');
      if (rcsFailed) el.classList.add('thermal-failed');
      else el.classList.remove('thermal-failed');
    }

    if (rcsOffline) {
      for (const id of rollButtonIds) {
        document.getElementById(id)?.classList.add('alert-flash-red');
      }
      document.getElementById('stick-left-zone')?.classList.add('alert-flash-red');

      const stickRightZone = document.getElementById('stick-right-zone');
      const stickRightLabel = stickRightZone?.querySelector('.stick-label');
      if (stickRightZone) {
        if (gimbalSteeringAvail && !rcsFailed) {
          stickRightZone.classList.add('alert-flash-yellow');
          stickRightZone.classList.remove('alert-flash-red');
          _setText(stickRightLabel, 'ROTATION (GIMBAL ONLY)');
        } else {
          stickRightZone.classList.add('alert-flash-red');
          stickRightZone.classList.remove('alert-flash-yellow');
          _setText(stickRightLabel, 'ROTATION OFFLINE');
        }
      }
    } else {
      for (const id of rollButtonIds) {
        document.getElementById(id)?.classList.remove('alert-flash-red');
      }
      document.getElementById('stick-left-zone')?.classList.remove('alert-flash-red');

      const stickRightZone = document.getElementById('stick-right-zone');
      const stickRightLabel = stickRightZone?.querySelector('.stick-label');
      if (stickRightZone) {
        stickRightZone.classList.remove('alert-flash-red');
        if (rcsOverheated) {
          stickRightZone.classList.add('alert-flash-yellow');
        } else {
          stickRightZone.classList.remove('alert-flash-yellow');
        }
        _setText(stickRightLabel, 'ROTATION (ARROWS)');
      }
    }

    // 5. SAS Button State
    const btnSas = document.getElementById('btn-toggle-sas');
    if (btnSas) {
      const btnMain = btnSas.querySelector('.btn-main');
      if (sasOffline) {
        btnSas.classList.add('disabled');
        btnSas.classList.add('alert-flash-red');
        btnSas.classList.remove('alert-flash-yellow');
        btnSas.classList.remove('active');
        btnSas.disabled = true;
        if (btnMain) btnMain.textContent = 'SAS OFFLINE';
      } else {
        btnSas.classList.remove('disabled');
        btnSas.classList.remove('alert-flash-red');
        if (ship.thermal?.sas?.overheated) {
          btnSas.classList.add('alert-flash-yellow');
        } else {
          btnSas.classList.remove('alert-flash-yellow');
        }
        btnSas.disabled = false;
        if (ship.sasActive) {
          btnSas.classList.add('active');
          if (btnMain) btnMain.textContent = 'SAS ACTIVE';
        } else {
          btnSas.classList.remove('active');
          if (btnMain) btnMain.textContent = 'SAS DECOUPLED';
        }
      }
    }

    // 6. Physical Roll Buttons Active States
    const btnStopRoll = document.getElementById('btn-stop-roll');
    if (btnStopRoll) {
      if (!driveRestricted && rcsSystemPower > 0 && ship.stopRollActive) {
        btnStopRoll.classList.add('active');
      } else {
        btnStopRoll.classList.remove('active');
      }
    }

    const rollJetActive = (th) => Boolean(
      !driveRestricted &&
      rcsSystemPower > 0 &&
      th &&
      th.powered !== false &&
      (th.health === undefined || th.health > 0) &&
      th.isFiring !== false &&
      (th.isFiring || (th.throttle || 0) > 0)
    );

    const btnRollPort = document.getElementById('btn-roll-port');
    if (btnRollPort) {
      if (rollJetActive(ship.thrusters?.ventralRoll)) {
        btnRollPort.classList.add('active');
      } else {
        btnRollPort.classList.remove('active');
      }
    }

    const btnRollStbd = document.getElementById('btn-roll-starboard');
    if (btnRollStbd) {
      if (rollJetActive(ship.thrusters?.dorsalRoll)) {
        btnRollStbd.classList.add('active');
      } else {
        btnRollStbd.classList.remove('active');
      }
    }

    // 7. Turn and Burn Button State
    this.latestTurnAndBurn = Boolean(ship.turnAndBurn);
    const btnTurnBurn = document.getElementById('btn-turn-and-burn');
    if (btnTurnBurn) {
      const tbMain = btnTurnBurn.querySelector('.btn-main');
      if (ship.turnAndBurn) {
        btnTurnBurn.classList.add('active');
        btnTurnBurn.classList.remove('disabled');
        btnTurnBurn.disabled = false;
        if (tbMain) tbMain.textContent = 'BURNING (CANCEL)';
      } else {
        btnTurnBurn.classList.remove('active');
        if (tbMain) tbMain.textContent = 'TURN AND BURN';
        const tbDisabled = speed < 2.0 || driveRestricted || systemsRestricted || mainOffline || sasOffline || rcsOffline;
        if (tbDisabled) btnTurnBurn.classList.add('disabled');
        else btnTurnBurn.classList.remove('disabled');
        btnTurnBurn.disabled = tbDisabled;
      }
    }

    // 7b. Automatic Orientation Flight Computer Buttons State
    const orientModes = ['prograde', 'retrograde', 'target', 'anti_target', 'port_enemy', 'starboard_enemy'];
    for (const mode of orientModes) {
      const btnId = `btn-orient-${mode.replace(/_/g, '-')}`;
      const btn = document.getElementById(btnId);
      if (!btn) continue;

      if (ship.autoOrientMode === mode) {
        btn.classList.add('active');
      } else {
        btn.classList.remove('active');
      }

      // Check disabled availability
      let disabled = false;
      if (systemsRestricted || sasOffline) {
        disabled = true;
      } else if (mode === 'prograde' || mode === 'retrograde') {
        if (speed < 2.0) disabled = true;
      } else if (mode === 'target' || mode === 'anti_target' || mode === 'port_enemy' || mode === 'starboard_enemy') {
        if (ship.targetAvailable === false || ship.sensorsOnline === false || ship.inNebula === true || ship.enemyHidden === true || ship.targetHiddenInNebula === true || currentEnemyShip?.hyperspace?.state === 'jumping') {
          disabled = true;
        }
      }

      if (disabled) {
        btn.classList.add('disabled');
        btn.disabled = true;
      } else {
        btn.classList.remove('disabled');
        btn.disabled = false;
      }
    }

    // 7b-2. Auto-Dodge Evasive RCS Button State
    this.latestAutoDodge = Boolean(ship.autoDodge);
    const rcsAnyOffline = this.isRcsAnyOffline(ship);
    const btnAutoDodge = document.getElementById('btn-auto-dodge');
    if (btnAutoDodge) {
      const adMain = btnAutoDodge.querySelector('.btn-main');
      if (ship.autoDodge) {
        btnAutoDodge.classList.add('active');
        btnAutoDodge.classList.remove('disabled');
        btnAutoDodge.classList.remove('alert-flash-red');
        btnAutoDodge.disabled = false;
        if (adMain) adMain.textContent = 'EVADING (CANCEL)';
      } else {
        btnAutoDodge.classList.remove('active');
        if (adMain) adMain.textContent = 'AUTO-DODGE';
        const adDisabled = systemsRestricted || sasOffline || rcsAnyOffline;
        if (adDisabled) btnAutoDodge.classList.add('disabled');
        else btnAutoDodge.classList.remove('disabled');
        if (sasOffline || rcsAnyOffline) btnAutoDodge.classList.add('alert-flash-red');
        else btnAutoDodge.classList.remove('alert-flash-red');
        btnAutoDodge.disabled = adDisabled;
      }
    }

    // 7c. Hyperspace Jump Button State
    const btnHyperspace = document.getElementById('btn-hyperspace');
    if (btnHyperspace) {
      if (!hasShipHyperspace(ship)) {
        btnHyperspace.classList?.add('hidden');
        btnHyperspace.disabled = true;
        btnHyperspace.style?.setProperty?.('--hyper-progress', '0%');
        btnHyperspace.classList?.remove(
          'charging', 'jumping', 'reboot-stage1', 'reboot-stage2',
          'throttle-unsafe', 'thermal-unsafe', 'alert-flash-red', 'thermal-failed'
        );
      } else {
        btnHyperspace.classList?.remove('hidden');
        const warpWording = usesWarpWording(ship);
        if (warpWording && btnHyperspace.title !== 'Engage Warp Drive [H]') btnHyperspace.title = 'Engage Warp Drive [H]';
        const hsFailed = Boolean(hs.failed || ship.thermal?.hyperspace?.failed);
        const hsCoolant = (ship.powerMap?.coolantMap ?? ship.powerMap?.coolant)?.hyperspace ?? 1;
        const hsUnsafe = !hsFailed && hsPower > 0 && hsHealth > 0 && !ship.destroyed && getSafeControlFraction(hsPower, hsCoolant).unsafe;

        let progressStr = '0%';
        if (hsState === 'ready' || hsState === 'charging') {
          progressStr = `${Math.round(hsCharge * 100)}%`;
        } else if (hsState === 'jumping') {
          progressStr = '100%';
        } else if (hsState === 'rebooting') {
          progressStr = `${((rebootTimer / rebootDuration) * 100).toFixed(1)}%`;
        }
        btnHyperspace.style?.setProperty?.('--hyper-progress', progressStr);

        btnHyperspace.classList?.remove(
          'charging', 'jumping', 'reboot-stage1', 'reboot-stage2', 'disabled',
          'alert-flash-red', 'throttle-unsafe', 'thermal-unsafe', 'thermal-failed'
        );

        if (inWormhole) {
          btnHyperspace.textContent = 'WORMHOLE TRANSIT';
          btnHyperspace.classList?.add('disabled');
          btnHyperspace.disabled = true;
        } else if (hsState === 'jumping') {
          btnHyperspace.textContent = 'WARP TRANSIT';
          btnHyperspace.classList?.add('jumping');
          btnHyperspace.classList?.add('disabled');
          btnHyperspace.disabled = true;
        } else if (hsState === 'rebooting') {
          if (rebootTimer < stage1Sec) {
            btnHyperspace.textContent = `REBOOT ${(stage1Sec - rebootTimer).toFixed(1)}s`;
            btnHyperspace.classList?.add('reboot-stage1');
            btnHyperspace.classList?.add('disabled');
          } else {
            btnHyperspace.textContent = `SYS BOOT ${(rebootDuration - rebootTimer).toFixed(1)}s`;
            btnHyperspace.classList?.add('reboot-stage2');
            btnHyperspace.classList?.add('disabled');
          }
          btnHyperspace.disabled = true;
        } else if (hsFailed) {
          btnHyperspace.textContent = warpWording ? 'WARP DRIVE FAILED' : 'HYPERSPACE FAILED';
          btnHyperspace.classList?.add('disabled', 'alert-flash-red', 'thermal-failed');
          btnHyperspace.disabled = true;
        } else if (hsState === 'charging') {
          btnHyperspace.textContent = warpWording
            ? `ABORT WARP ${Math.round(hsCharge * 100)}%`
            : `ABORT JUMP ${Math.round(hsCharge * 100)}%`;
          btnHyperspace.classList?.add('charging');
          if (hsUnsafe) btnHyperspace.classList?.add('throttle-unsafe', 'thermal-unsafe');
          btnHyperspace.disabled = false;
        } else {
          // ready state
          if (hsPower <= 0 || hsHealth <= 0 || ship.destroyed) {
            btnHyperspace.textContent = warpWording ? 'WARP DRIVE OFFLINE' : 'HYPERSPACE OFFLINE';
            btnHyperspace.classList?.add('disabled');
            btnHyperspace.disabled = true;
          } else {
            btnHyperspace.textContent = warpWording ? 'GO TO WARP [H]' : 'HYPERSPACE [H]';
            if (hsUnsafe) btnHyperspace.classList?.add('throttle-unsafe', 'thermal-unsafe');
            btnHyperspace.disabled = false;
          }
        }
      }
    }

    // 7d. External Views PiPs (offline indicator)
    if (typeof document.querySelectorAll === 'function') {
      const pipPanels = document.querySelectorAll('.helm-pip-panel, .helm-pips-cluster, #helm-pip-panel');
      pipPanels.forEach((p) => {
        if (ship.externalViewsOnline === false) {
          p.classList.add('pip-offline');
        } else {
          p.classList.remove('pip-offline');
        }
      });
    }

    // 8. Dreadnought main-gun alignment cue
    this.updateMainGunAlignBanner(ship);

    // 9. Enemy Vector Overlay & Railgun Threat Cue
    const resolvedEnemy = this.latestSnapshot
      ? this.resolveHelmEnemy(ship, this.latestSnapshot)
      : { ship: currentEnemyShip, mode: ship?.resolvedHelmTargetMode ?? null };
    const effectiveEnemy = resolvedEnemy.ship || currentEnemyShip;
    this.updateEnemyVector(ship, effectiveEnemy, resolvedEnemy.mode);
    this.updateRailgunThreatUI(ship, effectiveEnemy);
  }

  /**
   * Shows the fixed-bow gun alignment cue (Dreadnought Main Gun, Frigate & Corvette Fixed Railgun).
   * Visible while a bow-align request is active (mainGunAlignRequest > 0) or while the weapon
   * is fully charged and off the bow cone. Once the bore is inside the cone, a request shows
   * "MAIN GUN ON BORESIGHT" / "RAILGUN ON BORESIGHT" until it expires.
   * Hidden outside playing/lobby and when the battle has ended or the ship is destroyed.
   *
   * @param {object} ship - Player's ship snapshot
   */
  updateMainGunAlignBanner(ship) {
    if (typeof document === 'undefined') return;
    const banner = document.getElementById('main-gun-align-banner');
    if (!banner) return;

    const gun = ship?.weapons?.mainGun;
    const state = this.latestSnapshot?.state;
    const stateAllowed = !state || state === 'playing' || state === 'lobby';
    const wireHull = ship?.hullClass ? toWireHullKey(ship.hullClass) : null;
    const isDreadnought = wireHull === 'dreadnought';
    const isCorvette = wireHull === 'corvette';
    const isFrigate = wireHull === 'frigate';
    const hasRailgun = ship?.hasRailgun !== false &&
      ship?.weapons?.hasRailgun !== false &&
      (!ship?.hullClass || hullHasRailgun(ship.hullClass));
    const isFixedBow = Boolean(hasRailgun && (isDreadnought || isCorvette || isFrigate || gun?.fixed));
    const eligible = isFixedBow && Boolean(gun) && stateAllowed &&
      ship.destroyed !== true && !this._isBlockedByState();

    let text = null;
    let onBoresight = false;
    if (eligible) {
      const requested = (ship.mainGunAlignRequest ?? 0) > 0;
      const charged = (ship.weapons?.chargeProgress ?? 0) >= 1.0;
      const gunLabel = isDreadnought ? 'MAIN GUN' : 'RAILGUN';
      if (gun.inCone) {
        onBoresight = true;
        if (requested) text = `${gunLabel} ON BORESIGHT`;
      } else if (requested || charged) {
        text = `GUNNERY: ALIGN BOW FOR ${gunLabel} — ${formatMainGunError(gun.alignErr)}`;
      }
    }

    const textEl = document.getElementById('main-gun-align-text');
    if (text === null) {
      banner.classList.add('hidden');
      banner.classList.remove('on-boresight');
      return;
    }
    banner.classList.remove('hidden');
    if (onBoresight) banner.classList.add('on-boresight');
    else banner.classList.remove('on-boresight');
    if (textEl) textEl.textContent = text;
  }

  /**
   * Alias for updateHUD to update telemetry and thrusters.
   *
   * @param {object} ship
   * @param {object} [enemyShip]
   */
  updateTelemetry(ship, enemyShip) {
    this.updateHUD(ship, enemyShip);
  }
}
