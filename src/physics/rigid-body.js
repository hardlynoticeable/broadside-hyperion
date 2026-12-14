/**
 * BROADSIDE HYPERION — 2D Rigid Body Kinematics & Thruster Dynamics
 * Pure Newtonian mechanics in vacuum: zero linear/angular friction.
 * Real thruster torque (tau = r x F), asymmetric thruster damage,
 * PID-based SAS attitude controller, and 180° roll state management.
 */

import {
  HULL_CLASSES,
  getThrusterMounts,
  getRcsTranslationScale,
  RCS_THRUSTER_KEYS,
  MAX_PITCH_RAD,
  MAX_GIMBAL_RAD,
  SHIP_PACING_SCALE,
  MAX_SPIN_RATE,
  CRUISE_GOVERNOR_COEFF,
  clampAngularVelocity,
} from './constants.js';
import { shipHitNormal } from './hull-shape.js';
import { canonicalHullKey } from '../../shared/hulls/hull-registry.js';
import { stepThermalSafety } from '../../public/js/thermal-safety.js';

export { clampAngularVelocity };

const AUTO_ORIENT_KP = 6.0;              // s^-1 outer attitude-to-rate gain (replaces 4.5 * SHIP_PACING_SCALE = 2.7)
const AUTO_ORIENT_KV = 14.0;             // s^-1 inner rate-loop gain (zeta = 0.764, Kv*dt = 0.233 < 1)
const AUTO_ORIENT_BRAKE_FACTOR = 0.65;   // fraction of alphaAvail for braking curve (up from 0.55)
const AUTO_ORIENT_KI = 2.0;              // s^-2 integral trim gain
const AUTO_ORIENT_INT_ENGAGE_ERR = 0.20; // rad (~11.5°); prevents windup during large slews

/**
 * Computes C^1-smooth desired angular rate for auto-orientation:
 * linear PD zone near zero error seamlessly transitioning into a braking curve.
 */
function computeSmoothOrientRate(err, alphaAvail, maxRate) {
  const absErr = Math.abs(err);
  if (absErr < 1e-9 || maxRate <= 0) return 0;
  const aBrake = AUTO_ORIENT_BRAKE_FACTOR * Math.max(0.01, alphaAvail);
  const eLin = aBrake / (AUTO_ORIENT_KP * AUTO_ORIENT_KP);
  const mag = absErr <= eLin
    ? AUTO_ORIENT_KP * absErr
    : Math.sqrt(2 * aBrake * (absErr - 0.5 * eLin));
  return Math.sign(err) * Math.min(maxRate, mag);
}

/**
 * Computes manual control authority factor [0, 1] given commanded input [-1, 1],
 * current angular rate (rad/s), and maximum allowable manual rate (rad/s).
 * - Full authority (1.0) when braking/reversing opposite to current spin.
 * - Smoothly tapers from 1.0 to 0.0 as rate in the commanded direction approaches maxRate.
 * - Drops to 0.0 if rate exceeds maxRate in the commanded direction.
 */
function getManualRateGovernorFactor(command, currentRate, maxRate) {
  if (Math.abs(command) < 1e-4 || maxRate <= 0) return 1.0;

  // Check if command is in the same direction as current rotation
  const isPushingSpin = (command > 0 && currentRate > 0) || (command < 0 && currentRate < 0);
  if (!isPushingSpin) {
    // Braking or reversing opposite to current spin: 100% full authority!
    return 1.0;
  }

  const speed = Math.abs(currentRate);
  if (speed >= maxRate) {
    return 0.0;
  }

  const taperStart = 0.65 * maxRate;
  if (speed <= taperStart) {
    return 1.0;
  }

  const t = (speed - taperStart) / (maxRate - taperStart);
  // Smooth Hermite interpolation (3*t^2 - 2*t^3)
  return Math.max(0, Math.min(1, 1.0 - (3 * t * t - 2 * t * t * t)));
}

export class RigidBody {
  /**
   * @param {string|object} hullClassKey - 'rocinante' | 'nebulon_b' | 'yamato' or config
   * @param {object} [options={}] - initial position, velocity, angle, omega, modules
   */
  constructor(hullClassKey = 'rocinante', options = {}) {
    this.hullClassKey = typeof hullClassKey === 'string' ? canonicalHullKey(hullClassKey) : 'rocinante';
    this.hull = typeof hullClassKey === 'object' && hullClassKey !== null
      ? hullClassKey
      : (HULL_CLASSES[this.hullClassKey] || HULL_CLASSES.rocinante);

    // Position and orientation
    this.pos = { x: options.x ?? 0, y: options.y ?? 0, z: options.z ?? 0 };
    this.vel = { x: options.vx ?? 0, y: options.vy ?? 0, z: options.vz ?? 0 };
    this.angle = options.angle ?? 0; // radians (0 = facing East +X)
    this.omega = options.omega ?? 0; // angular rate (rad/s)
    this.pitch = options.pitch ?? 0;
    this.pitchOmega = options.pitchOmega ?? 0;

    // Mass properties from hull spec
    this.mass = options.mass ?? this.hull.mass;
    this.inertia = options.inertia ?? this.hull.momentOfInertia;
    this.pitchInertia = options.pitchInertia ?? (this.hull.pitchInertia || this.inertia * 0.9);
    this.length = options.length ?? this.hull.length;
    this.width = options.width ?? this.hull.width;
    this.rcsThrust = options.rcsThrust ?? this.hull.rcsThrust;
    this.mainThrust = options.mainThrust ?? this.hull.mainThrust;
    this.cruiseSpeed = options.cruiseSpeed ?? this.hull?.cruiseSpeed ?? 420;
    this.armor = options.armor ?? this.hull.armor;
    this.maxHullHp = options.maxHullHp ?? this.hull.maxHullHp;
    this.hullHp = options.hullHp ?? this.maxHullHp;

    // Manual angular rate governors (rad/s)
    this.maxManualYawRate = options.maxManualYawRate ?? this.hull.maxManualYawRate ?? 0.72;
    this.maxManualPitchRate = options.maxManualPitchRate ?? this.hull.maxManualPitchRate ?? 0.60;
    this.maxManualRollRate = options.maxManualRollRate ?? this.hull.maxManualRollRate ?? 1.08;

    // Optional per-hull auto-orient angular rate caps (rad/s); null falls back to global pacing cap
    this.maxAutoOrientYawRate = options.maxAutoOrientYawRate ?? this.hull.maxAutoOrientYawRate ?? null;
    this.maxAutoOrientPitchRate = options.maxAutoOrientPitchRate ?? this.hull.maxAutoOrientPitchRate ?? null;

    // Engine gimbal deflection limit (rad); defaults to hull spec or global 20° baseline
    this.maxGimbalRad = options.maxGimbalRad ?? this.hull.maxGimbalRad ?? MAX_GIMBAL_RAD;

    // Optional hull flag: stack engine gimbal torque on top of full RCS during manual steering
    this.stackGimbalTorque = Boolean(options.stackGimbalTorque ?? this.hull.stackGimbalTorque);

    // Physical roll properties
    this.rollInertia = options.rollInertia ?? this.hull.rollMomentOfInertia ?? ((1 / 6) * this.mass * this.width * this.width);
    this.rollAngle = options.rollAngle ?? (options.rollState === 1 ? Math.PI : 0);
    this.rollOmega = options.rollOmega ?? 0;
    this.stopRollActive = Boolean(options.stopRollActive);
    this.manualRollCommanded = false;
    this.manualPitchCommanded = false;
    this.manualHeaveCommanded = false;
    this.autoOrientMode = options.autoOrientMode || null;
    this.turnAndBurn = false;
    this.autoDodge = Boolean(options.autoDodge);
    this.rcsTranslationScale = options.rcsTranslationScale ?? getRcsTranslationScale(
      typeof hullClassKey === 'string' ? hullClassKey : this.hull
    );

    // Drydock loadout modules
    this.modules = options.modules || {
      helm: 'overdrive_rcs',
      weapons: 'heavy_torpedoes',
      engineer: 'standard_drones',
    };

    // Stability Augmentation System (SAS)
    this.sasActive = options.sasActive !== undefined ? Boolean(options.sasActive) : true;
    this.sasPid = {
      kp: 8.0,
      kd: 0.5,
      ki: 0.1,
      integralError: 0,
    };
    this.sasPitchPid = {
      kp: 6.0,
      ki: 0.5,
      kd: 0.0,
      integralError: 0,
    };
    this.manualTurnCommanded = false;
    this.manualStrafeCommanded = false;

    // Thruster mounting physical geometry
    this.thrusterMounts = getThrusterMounts({ length: this.length, width: this.width, height: this.hull.height });

    // Individual thruster banks
    this.thrusters = {
      bowPort: { health: 100, powered: true, throttle: 0.0, isFiring: false },
      bowStarboard: { health: 100, powered: true, throttle: 0.0, isFiring: false },
      sternPort: { health: 100, powered: true, throttle: 0.0, isFiring: false },
      sternStarboard: { health: 100, powered: true, throttle: 0.0, isFiring: false },
      dorsalRoll: { health: 100, powered: true, throttle: 0.0, isFiring: false },
      ventralRoll: { health: 100, powered: true, throttle: 0.0, isFiring: false },
      bowDorsal: { health: 100, powered: true, throttle: 0.0, isFiring: false },
      bowVentral: { health: 100, powered: true, throttle: 0.0, isFiring: false },
      sternDorsal: { health: 100, powered: true, throttle: 0.0, isFiring: false },
      sternVentral: { health: 100, powered: true, throttle: 0.0, isFiring: false },
    };

    // Main Drive & Gimbal
    this.mainDrive = {
      health: 100,
      powered: true,
      throttle: 0.0,
      isFiring: false,
      gimbalYaw: 0,
      gimbalPitch: 0,
      heat: 0,
      maxHeat: 100,
      overheated: false,
      unsafeTime: 0,
      failureChance: 0,
      failed: false,
    };

    // Thermal trackers for subsystems (work at reduced 0.30 effectiveness when overheated)
    this.rcsThermal = { heat: 0, maxHeat: 100, overheated: false, unsafeTime: 0, failureChance: 0, failed: false };
    this.sasThermal = { heat: 0, maxHeat: 100, overheated: false, unsafeTime: 0, failureChance: 0, failed: false };
    this._lastThermalFailures = [];

    // Commanded manual pilot inputs for engine gimbal awareness
    this.commandedTurn = 0;
    this.commandedPitch = 0;
    this.commandedStrafe = 0;
    this.commandedHeave = 0;
    this.rcsForward = 0;
    this.manualRcsForwardCommanded = false;
    this._pilotLateralThrottles = null;

    clampAngularVelocity(this);
  }

  get rollState() {
    return Math.cos(this.rollAngle) < 0 ? 1 : 0;
  }

  set rollState(val) {
    this.rollAngle = val ? Math.PI : 0;
  }

  /**
   * Sets main drive throttle [0.0, 1.0].
   */
  setMainDriveThrottle(throttle) {
    this.mainDrive.throttle = Math.max(0, Math.min(1, Number(throttle) || 0));
  }

  /**
   * Sets throttle for a specific RCS bank [0.0, 1.0].
   */
  fireThruster(bankKey, throttle) {
    if (this.thrusters[bankKey]) {
      this.thrusters[bankKey].throttle = Math.max(0, Math.min(1, Number(throttle) || 0));
      if (['bowPort', 'bowStarboard', 'sternPort', 'sternStarboard'].includes(bankKey)) {
        this._pilotLateralThrottles = null;
        if (this.thrusters[bankKey].throttle > 0) {
          this.manualTurnCommanded = true;
          this.autoOrientMode = null;
          if (bankKey === 'bowPort' || bankKey === 'sternStarboard') {
            this.commandedTurn = this.thrusters[bankKey].throttle;
          } else {
            this.commandedTurn = -this.thrusters[bankKey].throttle;
          }
        }
      }
      if (['bowDorsal', 'bowVentral', 'sternDorsal', 'sternVentral'].includes(bankKey)) {
        if (this.thrusters[bankKey].throttle > 0) {
          this.manualPitchCommanded = true;
          this.autoOrientMode = null;
          if (bankKey === 'bowVentral' || bankKey === 'sternDorsal') {
            this.commandedPitch = this.thrusters[bankKey].throttle;
          } else {
            this.commandedPitch = -this.thrusters[bankKey].throttle;
          }
        }
      }
      if (bankKey === 'dorsalRoll' || bankKey === 'ventralRoll') {
        if (this.thrusters[bankKey].throttle > 0) {
          this.manualRollCommanded = true;
          this.stopRollActive = false;
        }
      }
    }
  }

  /**
   * Helper for pilot input controls: { forward, rcsForward, strafe, heave, turn, roll, pitch }.
   * - forward > 0: fires main drive
   * - rcsForward > 0 / < 0: longitudinal RCS translation (+x bow / -x stern)
   * - strafe > 0: fires bowPort + sternPort (pushes to Starboard +y)
   * - strafe < 0: fires bowStarboard + sternStarboard (pushes to Port -y)
   * - heave > 0: dorsal translation (+z, fires bowVentral + sternVentral)
   * - heave < 0: ventral translation (-z, fires bowDorsal + sternDorsal)
   * - turn > 0: fires bowPort + sternStarboard (positive torque, CCW / bow to Starboard)
   * - turn < 0: fires bowStarboard + sternPort (negative torque, CW / bow to Port)
   * - roll > 0: fires dorsalRoll (positive roll torque)
   * - roll < 0: fires ventralRoll (negative roll torque)
   * - pitch > 0: nose up / pull back (fires bowVentral + sternDorsal)
   * - pitch < 0: nose down / pitch forwards (fires bowDorsal + sternVentral)
   */
  commandPilot(input = {}) {
    const forward = input.forward ?? 0;
    const rcsForward = Math.max(-1, Math.min(1, Number(input.rcsForward) || 0));
    const strafe = Math.max(-1, Math.min(1, Number(input.strafe) || 0));
    const heave = Math.max(-1, Math.min(1, Number(input.heave) || 0));
    const turn = input.turn ?? 0;
    const roll = input.roll ?? 0;
    const pitch = input.pitch ?? 0;

    this.rcsForward = rcsForward;
    this.manualRcsForwardCommanded = Math.abs(rcsForward) > 0.001;
    this.commandedTurn = turn;
    this.commandedPitch = pitch;
    this.commandedStrafe = strafe;
    this.commandedHeave = heave;

    // Turn-and-burn is cancelled by any steering, translation, roll or thrust input,
    // or if something else took over auto-orientation.
    if (this.turnAndBurn) {
      if (
        forward > 0.001 ||
        Math.abs(rcsForward) > 0.001 ||
        Math.abs(turn) > 0.001 ||
        Math.abs(pitch) > 0.001 ||
        Math.abs(strafe) > 0.001 ||
        Math.abs(heave) > 0.001 ||
        Math.abs(roll) > 0.001 ||
        this.autoOrientMode !== 'retrograde'
      ) {
        this.cancelTurnAndBurn();
      }
    }

    // Manual steering or translation cancels auto-dodge (unless emitted by the auto-dodge controller itself)
    if (this.autoDodge && !input._fromAutoDodge) {
      if (
        Math.abs(turn) > 0.001 ||
        Math.abs(pitch) > 0.001 ||
        Math.abs(strafe) > 0.001 ||
        Math.abs(heave) > 0.001 ||
        Math.abs(rcsForward) > 0.001
      ) {
        this.cancelAutoDodge();
      }
    }

    if (forward > 0) {
      this.setMainDriveThrottle(forward);
    } else {
      this.setMainDriveThrottle(0);
    }

    if (this.turnAndBurn) {
      this.applyTurnAndBurn();
    }

    if (Math.abs(turn) > 0.001) {
      this.autoOrientMode = null;
    }
    if (Math.abs(pitch) > 0.001) {
      this.autoOrientMode = null;
    }

    this.manualTurnCommanded = Math.abs(turn) > 0.001;
    this.manualStrafeCommanded = Math.abs(strafe) > 0.001;
    this.manualRollCommanded = Math.abs(roll) > 0.001;
    this.manualPitchCommanded = Math.abs(pitch) > 0.001;
    this.manualHeaveCommanded = Math.abs(heave) > 0.001;

    if (this.manualRollCommanded) {
      this.stopRollActive = false;
    }

    let bp = 0;
    let bs = 0;
    let sp = 0;
    let ss = 0;

    // Strafe allocation
    if (strafe > 0) {
      bp += strafe;
      sp += strafe;
    } else if (strafe < 0) {
      bs += -strafe;
      ss += -strafe;
    }

    // Turn allocation
    if (turn > 0) {
      bp += turn;
      ss += turn;
    } else if (turn < 0) {
      bs += -turn;
      sp += -turn;
    }

    this.thrusters.bowPort.throttle = Math.min(1, Math.max(0, bp));
    this.thrusters.bowStarboard.throttle = Math.min(1, Math.max(0, bs));
    this.thrusters.sternPort.throttle = Math.min(1, Math.max(0, sp));
    this.thrusters.sternStarboard.throttle = Math.min(1, Math.max(0, ss));
    this._pilotLateralThrottles = {
      bowPort: this.thrusters.bowPort.throttle,
      bowStarboard: this.thrusters.bowStarboard.throttle,
      sternPort: this.thrusters.sternPort.throttle,
      sternStarboard: this.thrusters.sternStarboard.throttle,
    };

    this.thrusters.dorsalRoll.throttle = roll > 0 ? Math.min(1, roll) : 0;
    this.thrusters.ventralRoll.throttle = roll < 0 ? Math.min(1, -roll) : 0;

    // Vertical Pitch + Dorsal/Ventral Heave allocation
    let bd = 0;
    let bv = 0;
    let sd = 0;
    let sv = 0;

    if (heave > 0.001) {
      bv += heave;
      sv += heave;
    } else if (heave < -0.001) {
      bd += -heave;
      sd += -heave;
    }

    if (pitch > 0.001) {
      bv += pitch;
      sd += pitch;
    } else if (pitch < -0.001) {
      bd += -pitch;
      sv += -pitch;
    }

    this.thrusters.bowDorsal.throttle = Math.min(1, Math.max(0, bd));
    this.thrusters.bowVentral.throttle = Math.min(1, Math.max(0, bv));
    this.thrusters.sternDorsal.throttle = Math.min(1, Math.max(0, sd));
    this.thrusters.sternVentral.throttle = Math.min(1, Math.max(0, sv));
  }

  /**
   * Returns forward unit vector F in 3D physics space:
   * F = (cos(angle) * cos(pitch), sin(angle) * cos(pitch), sin(pitch))
   */
  getForwardVector() {
    const cosA = Math.cos(this.angle);
    const sinA = Math.sin(this.angle);
    const cosP = Math.cos(this.pitch);
    const sinP = Math.sin(this.pitch);
    return {
      x: cosA * cosP,
      y: sinA * cosP,
      z: sinP,
    };
  }

  /**
   * Transforms local 3D vector { fx, fy, fz } to world coordinates taking
   * roll, pitch, and yaw (angle) into account.
   */
  localToWorldVector({ x: fx = 0, y: fy = 0, z: fz = 0 } = {}) {
    const cosR = Math.cos(this.rollAngle), sinR = Math.sin(this.rollAngle);
    const cosP = Math.cos(this.pitch), sinP = Math.sin(this.pitch);
    const cosA = Math.cos(this.angle), sinA = Math.sin(this.angle);
    const y1 = cosR * fy + sinR * fz;
    const z1 = -sinR * fy + cosR * fz;
    const x2 = cosP * fx - sinP * z1;
    const z2 = sinP * fx + cosP * z1;
    return {
      x: cosA * x2 - sinA * y1,
      y: sinA * x2 + cosA * y1,
      z: z2,
    };
  }

  /**
   * Actively stops roll angular rate to zero using opposing roll RCS thrusters.
   */
  stopRoll(active = true) {
    this.stopRollActive = Boolean(active);
    if (active) {
      this.manualRollCommanded = false;
      this.thrusters.dorsalRoll.throttle = 0;
      this.thrusters.ventralRoll.throttle = 0;
    }
  }

  /**
   * Sets auto-orientation mode: 'prograde' | 'retrograde' | 'target' | 'anti_target' | 'face_enemy' | 'away_enemy' | 'port_enemy' | 'starboard_enemy' | 'level' | 'stabilize' | null
   */
  setAutoOrientMode(mode) {
    this.turnAndBurn = false;
    const validModes = ['prograde', 'retrograde', 'target', 'anti_target', 'face_enemy', 'away_enemy', 'port_enemy', 'starboard_enemy', 'level', 'stabilize'];
    const nextMode = validModes.includes(mode) ? mode : null;
    if (nextMode !== this.autoOrientMode) {
      this.sasPid.integralError = 0;
      this.sasPitchPid.integralError = 0;
    }
    if (nextMode !== null) {
      this.autoDodge = false;
      this.autoOrientMode = nextMode;
      this.sasActive = true;
    } else {
      this.autoOrientMode = null;
    }
  }

  /**
   * Engages auto-dodge evasive RCS mode, cancelling all other auto-steering modes.
   */
  startAutoDodge() {
    this.turnAndBurn = false;
    this.autoOrientMode = null;
    this.autoDodge = true;
    this.sasActive = true;
    return true;
  }

  /**
   * Cancels auto-dodge evasive RCS mode.
   */
  cancelAutoDodge() {
    this.autoDodge = false;
  }

  /**
   * Engages turn-and-burn: flip retrograde and burn the main drive until velocity is zero.
   * Does nothing when the ship is already (nearly) stationary.
   */
  startTurnAndBurn() {
    const speed = Math.hypot(this.vel.x, this.vel.y, this.vel.z || 0);
    if (speed < 0.5) return false;
    this.autoDodge = false;
    this.turnAndBurn = true;
    this.sasActive = true;
    this.autoOrientMode = 'retrograde';
    this.setMainDriveThrottle(0);
    return true;
  }

  /**
   * Cancels turn-and-burn, releasing auto-orientation and the main drive.
   */
  cancelTurnAndBurn() {
    if (!this.turnAndBurn) return;
    this.turnAndBurn = false;
    if (this.autoOrientMode === 'retrograde') {
      this.autoOrientMode = null;
      this.sasPid.integralError = 0;
      this.sasPitchPid.integralError = 0;
    }
    this.setMainDriveThrottle(0);
  }

  /**
   * Per-tick turn-and-burn controller: holds the nose retrograde and burns
   * (tapering near zero speed) once aligned; self-cancels when velocity reaches zero.
   */
  applyTurnAndBurn() {
    const vx = this.vel.x;
    const vy = this.vel.y;
    const vz = this.vel.z || 0;
    const speed = Math.hypot(vx, vy, vz);
    if (speed < 0.5) {
      this.cancelTurnAndBurn();
      return;
    }

    this.sasActive = true;
    this.autoOrientMode = 'retrograde';

    const F = this.getForwardVector();
    const alignment = -(F.x * vx + F.y * vy + F.z * vz) / speed;
    if (alignment > 0.97) {
      const accel = this.mass > 0 ? this.mainThrust / this.mass : 0;
      const taper = accel > 0 ? Math.min(1, speed / (accel * 0.5)) : 1;
      this.setMainDriveThrottle(Math.max(0.15, taper));
    } else {
      this.setMainDriveThrottle(0);
    }
  }

  /**
   * Resolves target orientation angle (radians) for active auto-orientation mode.
   */
  resolveAutoOrientAngle(navContext = null) {
    if (!this.autoOrientMode) return null;

    if (this.autoOrientMode === 'prograde') {
      return Math.hypot(this.vel.x, this.vel.y) > 0.5
        ? Math.atan2(this.vel.y, this.vel.x)
        : null;
    }

    if (this.autoOrientMode === 'retrograde') {
      return Math.hypot(this.vel.x, this.vel.y) > 0.5
        ? Math.atan2(-this.vel.y, -this.vel.x)
        : null;
    }

    if (this.autoOrientMode === 'target' || this.autoOrientMode === 'face_enemy') {
      return (navContext?.enemyKnown && navContext?.enemyPos)
        ? Math.atan2(navContext.enemyPos.y - this.pos.y, navContext.enemyPos.x - this.pos.x)
        : null;
    }

    if (this.autoOrientMode === 'anti_target' || this.autoOrientMode === 'away_enemy') {
      return (navContext?.enemyKnown && navContext?.enemyPos)
        ? Math.atan2(this.pos.y - navContext.enemyPos.y, this.pos.x - navContext.enemyPos.x)
        : null;
    }

    if (this.autoOrientMode === 'port_enemy' || this.autoOrientMode === 'starboard_enemy') {
      if (!(navContext?.enemyKnown && navContext?.enemyPos)) return null;
      const angleToEnemy = Math.atan2(navContext.enemyPos.y - this.pos.y, navContext.enemyPos.x - this.pos.x);
      const sideSign = this.autoOrientMode === 'starboard_enemy' ? 1 : -1;
      return this.rollState === 0
        ? angleToEnemy - sideSign * (Math.PI / 2)
        : angleToEnemy + sideSign * (Math.PI / 2);
    }

    return null;
  }

  /**
   * Resolves target pitch angle (radians) for active auto-orientation mode.
   */
  resolveAutoOrientPitch(navContext = null) {
    if (!this.autoOrientMode) return null;

    if (this.autoOrientMode === 'prograde') {
      const horizontalSpeed = Math.hypot(this.vel.x, this.vel.y);
      const totalSpeed = Math.hypot(horizontalSpeed, this.vel.z || 0);
      return totalSpeed > 0.5
        ? Math.atan2(this.vel.z || 0, horizontalSpeed)
        : null;
    }

    if (this.autoOrientMode === 'retrograde') {
      const horizontalSpeed = Math.hypot(this.vel.x, this.vel.y);
      const totalSpeed = Math.hypot(horizontalSpeed, this.vel.z || 0);
      return totalSpeed > 0.5
        ? Math.atan2(-(this.vel.z || 0), horizontalSpeed)
        : null;
    }

    if (this.autoOrientMode === 'target' || this.autoOrientMode === 'face_enemy') {
      if (navContext?.enemyKnown && navContext?.enemyPos) {
        const dx = navContext.enemyPos.x - this.pos.x;
        const dy = navContext.enemyPos.y - this.pos.y;
        const dz = (navContext.enemyPos.z ?? 0) - (this.pos.z ?? 0);
        return Math.atan2(dz, Math.hypot(dx, dy));
      }
      return null;
    }

    if (this.autoOrientMode === 'anti_target' || this.autoOrientMode === 'away_enemy') {
      if (navContext?.enemyKnown && navContext?.enemyPos) {
        const dx = navContext.enemyPos.x - this.pos.x;
        const dy = navContext.enemyPos.y - this.pos.y;
        const dz = (navContext.enemyPos.z ?? 0) - (this.pos.z ?? 0);
        return Math.atan2(-dz, Math.hypot(dx, dy));
      }
      return null;
    }

    if (this.autoOrientMode === 'port_enemy' || this.autoOrientMode === 'starboard_enemy') {
      return (navContext?.enemyKnown && navContext?.enemyPos) ? 0 : null;
    }

    if (this.autoOrientMode === 'level' || this.autoOrientMode === 'stabilize') {
      return 0;
    }

    return null;
  }

  /**
   * Computes 3D line-of-sight angular velocity feedforward rates (rad/s) for target tracking modes.
   */
  resolveAutoOrientLosRates(navContext = null) {
    if (
      !['target', 'face_enemy', 'anti_target', 'away_enemy', 'port_enemy', 'starboard_enemy'].includes(this.autoOrientMode) ||
      !navContext?.enemyKnown ||
      !navContext?.enemyPos
    ) {
      return { yawLos: 0, pitchLos: 0 };
    }

    const dx = navContext.enemyPos.x - this.pos.x;
    const dy = navContext.enemyPos.y - this.pos.y;
    const dz = (navContext.enemyPos.z ?? 0) - (this.pos.z ?? 0);
    const rhoSq = dx * dx + dy * dy;
    const rho = Math.sqrt(rhoSq);
    const distSq = rhoSq + dz * dz;
    const dist = Math.sqrt(distSq);

    const vxRel = (navContext.enemyVel?.x ?? 0) - (this.vel.x || 0);
    const vyRel = (navContext.enemyVel?.y ?? 0) - (this.vel.y || 0);
    const vzRel = (navContext.enemyVel?.z ?? 0) - (this.vel.z || 0);

    const distFade = Math.max(0, Math.min(1, (dist - 30) / 50));
    const rhoFade = Math.max(0, Math.min(1, (rho - 20) / 40));
    const fade = distFade * rhoFade;

    const yawLos = rhoSq > 1e-4 ? ((dx * vyRel - dy * vxRel) / rhoSq) * fade : 0;
    const rhoDot = rho > 1e-4 ? (dx * vxRel + dy * vyRel) / rho : 0;
    const pitchLosRaw = distSq > 1e-4 ? ((rho * vzRel - dz * rhoDot) / distSq) * fade : 0;
    const isBroadside = this.autoOrientMode === 'port_enemy' || this.autoOrientMode === 'starboard_enemy';
    const isAnti = this.autoOrientMode === 'anti_target' || this.autoOrientMode === 'away_enemy';
    const pitchLos = isBroadside ? 0 : (isAnti ? -pitchLosRaw : pitchLosRaw);
    return { yawLos, pitchLos };
  }

  /**
   * Toggles or sets SAS attitude stabilization.
   */
  toggleSas(active) {
    this.sasActive = active !== undefined ? Boolean(active) : !this.sasActive;
    if (!this.sasActive) {
      this.sasPid.integralError = 0;
      this.sasPitchPid.integralError = 0;
    }
  }

  /**
   * Applies an instantaneous local force at a local offset.
   * Computes world force and torque.
   */
  applyForce(localForce, localOffset = { x: 0, y: 0, z: 0 }) {
    const fx = localForce.x || 0;
    const fy = localForce.y || 0;
    const fz = localForce.z || 0;
    const rx = localOffset.x || 0;
    const ry = localOffset.y || 0;
    const rz = localOffset.z || 0;

    const worldForce = this.localToWorldVector({ x: fx, y: fy, z: fz });
    const torque = rx * fy - ry * fx;
    const torquePitch = rx * fz - rz * fx;

    const linearAcc = {
      x: this.mass ? worldForce.x / this.mass : 0,
      y: this.mass ? worldForce.y / this.mass : 0,
      z: this.mass ? worldForce.z / this.mass : 0,
    };
    const angularAcc = this.inertia ? torque / this.inertia : 0;
    const pitchAngularAcc = this.pitchInertia ? torquePitch / this.pitchInertia : 0;

    return {
      worldForce,
      torque,
      torquePitch,
      linearAcc,
      angularAcc,
      pitchAngularAcc,
    };
  }

  /**
   * Shield quadrant struck at a world point. Sphere hulls use (point - centre);
   * capsule hulls use the capsule surface normal (point - closest axis point).
   */
  getQuadrantForWorldPoint(p) {
    return this.getEffectiveQuadrant(shipHitNormal(this, p));
  }

  /**
   * Maps an incoming world hit angle or 3D unit/direction vector to effective quadrant
   * ('fore', 'starboard', 'aft', 'port').
   * Accounts for 180° roll inversion: when rolled, Port and Starboard swap in world space.
   */
  getEffectiveQuadrant(worldHitAngleOrVec) {
    if (typeof worldHitAngleOrVec === 'number') {
      let diff = worldHitAngleOrVec - this.angle;
      while (diff > Math.PI) diff -= 2 * Math.PI;
      while (diff < -Math.PI) diff += 2 * Math.PI;

      if (Math.abs(diff) <= Math.PI / 4) {
        return 'fore';
      }
      if (Math.abs(diff) >= (3 * Math.PI) / 4) {
        return 'aft';
      }
      if (diff > 0) {
        return this.rollState === 0 ? 'starboard' : 'port';
      }
      return this.rollState === 0 ? 'port' : 'starboard';
    }

    if (typeof worldHitAngleOrVec === 'object' && worldHitAngleOrVec !== null) {
      const dx = worldHitAngleOrVec.x ?? 0;
      const dy = worldHitAngleOrVec.y ?? 0;
      const dz = worldHitAngleOrVec.z ?? 0;
      const mag = Math.hypot(dx, dy, dz);
      const D = mag > 1e-6
        ? { x: dx / mag, y: dy / mag, z: dz / mag }
        : { x: 1, y: 0, z: 0 };

      const F = this.getForwardVector();
      const dotF = D.x * F.x + D.y * F.y + D.z * F.z;
      const cos45 = Math.SQRT1_2;

      if (dotF >= cos45 - 1e-6) {
        return 'fore';
      }
      if (dotF <= -cos45 + 1e-6) {
        return 'aft';
      }

      const R = this.localToWorldVector({ x: 0, y: 1, z: 0 });
      const dotR = D.x * R.x + D.y * R.y + D.z * R.z;
      return dotR >= 0 ? 'starboard' : 'port';
    }

    return 'fore';
  }

  getState() {
    return {
      pos: { ...this.pos },
      vel: { ...this.vel },
      angle: this.angle,
      omega: this.omega,
      pitch: this.pitch,
      pitchOmega: this.pitchOmega,
      rollAngle: this.rollAngle,
      rollOmega: this.rollOmega,
      rollState: this.rollState,
      rcsForward: this.rcsForward,
      heave: this.commandedHeave,
      mainDrive: { ...this.mainDrive },
      thrusters: { ...this.thrusters },
      rcsThermal: { ...this.rcsThermal },
      sasThermal: { ...this.sasThermal },
      sasActive: this.sasActive,
      autoOrientMode: this.autoOrientMode,
      autoDodge: this.autoDodge,
    };
  }

  /**
   * Updates physics for a timestep dt.
   * Evaluates thrusters, SAS PID counter-torques, physical roll RCS, auto-orientation, engine gimbal thrust vectoring, thermal overheating, and integrates kinematics.
   *
   * @param {number} dt - Timestep in seconds (e.g. 1/60)
   * @param {number|boolean} [rcsPowered=1] - Power state of RCS grid subsystem
   * @param {number|boolean} [mainDrivePowered=1] - Power state of Main Drive grid subsystem
   * @param {number|boolean} [sasPowered=1] - Power state of SAS computer grid subsystem
   * @param {object|null} [navContext=null] - Navigation context { enemyPos, enemyKnown, coolantMap }
   */
  update(dt, rcsPowered = 1, mainDrivePowered = 1, sasPowered = 1, navContext = null) {
    const rcsRawScale = typeof rcsPowered === 'number' ? Math.max(0, rcsPowered) : (rcsPowered ? 1.0 : 0.0);
    const mainRawScale = typeof mainDrivePowered === 'number' ? Math.max(0, mainDrivePowered) : (mainDrivePowered ? 1.0 : 0.0);
    const sasScale = typeof sasPowered === 'number' ? Math.max(0, sasPowered) : (sasPowered ? 1.0 : 0.0);

    const rcsScale = this.rcsThermal?.failed ? 0 : rcsRawScale;
    const mainDriveScale = this.mainDrive?.failed ? 0 : mainRawScale;

    const rcsIsPowered = rcsScale > 0;
    const mainDriveIsPowered = mainDriveScale > 0;
    const sasIsPowered = sasScale > 0;
    this._lastThermalFailures = [];

    if (
      this.turnAndBurn &&
      (!mainDriveIsPowered || this.mainDrive.health <= 0 || !this.mainDrive.powered || this.mainDrive.failed || !sasIsPowered || !rcsIsPowered || this.rcsThermal?.failed)
    ) {
      this.cancelTurnAndBurn();
    }

    if (
      this.autoDodge &&
      (
        !rcsIsPowered ||
        this.rcsThermal?.failed ||
        !sasIsPowered ||
        RCS_THRUSTER_KEYS.every((k) => (this.thrusters[k]?.health ?? 0) <= 0 || this.thrusters[k]?.powered === false)
      )
    ) {
      this.cancelAutoDodge();
    }

    // Coolant map support (defaults to 1.0 if navContext or entry omitted)
    const coolantMap = navContext?.coolantMap || {};
    const mainCoolant = coolantMap.main_drive !== undefined ? coolantMap.main_drive : 1.0;
    const rcsCoolant = coolantMap.rcs_thrusters !== undefined ? coolantMap.rcs_thrusters : 1.0;
    const sasCoolant = coolantMap.sas_computer !== undefined ? coolantMap.sas_computer : 1.0;

    // Subsystem thermal effectiveness: 0.30 when overheated
    const mainThermalEff = this.mainDrive.overheated ? 0.30 : 1.0;
    const rcsThermalEff = this.rcsThermal.overheated ? 0.30 : 1.0;
    const sasThermalEff = this.sasThermal.overheated ? 0.30 : 1.0;

    // Drydock helm module modifier
    const rcsMultiplier = this.modules?.helm === 'overdrive_rcs' ? 1.35 : 1.0;
    const effectiveRcsThrust = this.rcsThrust * rcsMultiplier * rcsThermalEff;
    const effectiveMainThrust = this.mainThrust;
    const rcsRateScale = 0.70 + 0.30 * Math.min(1.4, rcsScale);
    const effectiveMaxManualYawRate = this.maxManualYawRate * rcsRateScale;
    const effectiveMaxManualPitchRate = this.maxManualPitchRate * rcsRateScale;
    const effectiveMaxManualRollRate = this.maxManualRollRate * rcsRateScale;

    let netLocalForce = { x: 0, y: 0, z: 0 };
    let netTorque = 0;
    let netRollTorque = 0;
    let netPitchTorque = 0;
    let rcsAxialHealthFactor = 0;

    // Convert current Euler rates to body-frame rates
    const cosP = Math.max(0.1736, Math.cos(this.pitch));
    const cosR = Math.cos(this.rollAngle);
    const sinR = Math.sin(this.rollAngle);

    const omegaWorldYaw = this.omega * cosP;
    let omegaBody = omegaWorldYaw * cosR - this.pitchOmega * sinR;
    let pitchOmegaBody = omegaWorldYaw * sinR + this.pitchOmega * cosR;

    // Reset SAS-controlled thruster throttles if no manual pilot input is commanded
    const rcsBanks = ['bowPort', 'bowStarboard', 'sternPort', 'sternStarboard'];
    if (!this.manualTurnCommanded && !this.manualStrafeCommanded) {
      for (const bankKey of rcsBanks) {
        this.thrusters[bankKey].throttle = 0;
        this.thrusters[bankKey].isFiring = false;
      }
    } else if (this._pilotLateralThrottles) {
      for (const bankKey of rcsBanks) {
        this.thrusters[bankKey].throttle = this._pilotLateralThrottles[bankKey];
      }
    }

    const pitchBanks = ['bowDorsal', 'bowVentral', 'sternDorsal', 'sternVentral'];
    if (!this.manualPitchCommanded && !this.manualHeaveCommanded) {
      for (const bankKey of pitchBanks) {
        this.thrusters[bankKey].throttle = 0;
        this.thrusters[bankKey].isFiring = false;
      }
    }

    if (!this.manualRollCommanded) {
      this.thrusters.dorsalRoll.throttle = 0;
      this.thrusters.dorsalRoll.isFiring = false;
      this.thrusters.ventralRoll.throttle = 0;
      this.thrusters.ventralRoll.isFiring = false;
    }

    // 0. Compute desired steering demands (normalized [-1, 1]) for gimbal & RCS
    let steerYaw = 0;
    let steerPitch = 0;
    let tauDesired = null;
    let tauPitchDesired = null;

    const tauNominalRef = 0.8 * this.length * effectiveRcsThrust;
    const tauRcsAvail = tauNominalRef * rcsScale;
    const mainDriveHealthFactor = Math.max(0, Math.min(1, this.mainDrive.health / 100));
    const mainHealthMult = this.mainDrive.health > 0 ? (0.25 + 0.75 * mainDriveHealthFactor) : 0;
    const mainDriveActive =
      !this.mainDrive.failed &&
      this.mainDrive.health > 0 &&
      this.mainDrive.powered &&
      mainDriveIsPowered &&
      this.mainDrive.throttle > 0;
    const F_main = mainDriveActive
      ? this.mainDrive.throttle * effectiveMainThrust * mainDriveScale * mainThermalEff * mainHealthMult
      : 0;
    const gimbalLimit = this.maxGimbalRad;
    const tauGimbalMax = mainDriveActive
      ? 0.5 * this.length * F_main * Math.sin(gimbalLimit)
      : 0;

    // SAS PID integral windup fix: reset integral when manual command active
    if (this.manualTurnCommanded) this.sasPid.integralError = 0;
    if (this.manualPitchCommanded) this.sasPitchPid.integralError = 0;

    let tauDesiredWorldYaw = null;
    let tauPitchDesiredWorld = null;
    const losRates = this.resolveAutoOrientLosRates(navContext);

    // World yaw steering calculation
    if (!this.manualTurnCommanded && (this.sasActive || this.autoOrientMode) && sasIsPowered) {
      const targetAngle = this.resolveAutoOrientAngle(navContext);
      if (targetAngle !== null) {
        let angleErr = (targetAngle - this.angle) % (2 * Math.PI);
        while (angleErr > Math.PI) angleErr -= 2 * Math.PI;
        while (angleErr < -Math.PI) angleErr += 2 * Math.PI;

        const alphaAvail = (tauRcsAvail + tauGimbalMax) / this.inertia;
        const absErr = Math.abs(angleErr);
        const maxAutoYaw = this.maxAutoOrientYawRate !== null
          ? Math.min(MAX_SPIN_RATE, this.maxAutoOrientYawRate)
          : Math.min(MAX_SPIN_RATE, 3.5 * SHIP_PACING_SCALE);
        const rawOmegaDes = computeSmoothOrientRate(angleErr, alphaAvail, maxAutoYaw);
        const yawAlignFade = Math.max(0, Math.min(1, 1 - (absErr - 0.15) / 0.35));
        const yawFf = losRates.yawLos * yawAlignFade;

        const maxIntRate = Math.min(0.25, 0.35 * maxAutoYaw);
        const maxInt = maxIntRate / AUTO_ORIENT_KI;
        if (absErr < AUTO_ORIENT_INT_ENGAGE_ERR) {
          const preDes = rawOmegaDes + yawFf + AUTO_ORIENT_KI * this.sasPid.integralError;
          if (Math.abs(preDes) < maxAutoYaw || angleErr * this.sasPid.integralError < 0) {
            this.sasPid.integralError = Math.max(-maxInt, Math.min(maxInt, this.sasPid.integralError + angleErr * dt));
          }
        } else {
          this.sasPid.integralError = 0;
        }

        const omegaDes = Math.max(-maxAutoYaw, Math.min(maxAutoYaw, rawOmegaDes + yawFf + AUTO_ORIENT_KI * this.sasPid.integralError));
        const alphaDesired = AUTO_ORIENT_KV * (omegaDes - this.omega);
        tauDesiredWorldYaw = this.inertia * alphaDesired * cosP;
      } else if (this.sasActive) {
        if (Math.abs(this.omega) > 1e-4) {
          const e = -this.omega;
          this.sasPid.integralError = Math.max(
            -5.0,
            Math.min(5.0, this.sasPid.integralError + e * dt)
          );
          const desiredAlpha =
            this.sasPid.kp * e +
            this.sasPid.ki * this.sasPid.integralError;
          tauDesiredWorldYaw = this.inertia * desiredAlpha * cosP;
        } else {
          this.sasPid.integralError = 0;
        }
      }
    } else if (!this.sasActive || !sasIsPowered) {
      this.sasPid.integralError = 0;
    }

    // World pitch steering calculation
    if (!this.manualPitchCommanded && (this.sasActive || this.autoOrientMode) && sasIsPowered) {
      const targetPitch = this.resolveAutoOrientPitch(navContext);
      if (targetPitch !== null) {
        const clampedTargetPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, targetPitch));
        const pitchErr = clampedTargetPitch - this.pitch;
        const absPitchErr = Math.abs(pitchErr);
        const alphaPitchAvail = (tauRcsAvail + tauGimbalMax) / this.pitchInertia;
        const maxAutoPitch = this.maxAutoOrientPitchRate !== null
          ? Math.min(MAX_SPIN_RATE, this.maxAutoOrientPitchRate)
          : Math.min(MAX_SPIN_RATE, 3.0 * SHIP_PACING_SCALE);
        const rawPitchOmegaDes = computeSmoothOrientRate(pitchErr, alphaPitchAvail, maxAutoPitch);
        const pitchAlignFade = Math.max(0, Math.min(1, 1 - (absPitchErr - 0.15) / 0.35));
        const pitchFf = Math.abs(targetPitch) >= MAX_PITCH_RAD ? 0 : losRates.pitchLos * pitchAlignFade;

        const maxPitchIntRate = Math.min(0.25, 0.35 * maxAutoPitch);
        const maxPitchInt = maxPitchIntRate / AUTO_ORIENT_KI;
        if (absPitchErr < AUTO_ORIENT_INT_ENGAGE_ERR && !(Math.abs(this.pitch) >= MAX_PITCH_RAD - 1e-4 && pitchErr * this.pitch >= 0)) {
          const prePitchDes = rawPitchOmegaDes + pitchFf + AUTO_ORIENT_KI * this.sasPitchPid.integralError;
          if (Math.abs(prePitchDes) < maxAutoPitch || pitchErr * this.sasPitchPid.integralError < 0) {
            this.sasPitchPid.integralError = Math.max(-maxPitchInt, Math.min(maxPitchInt, this.sasPitchPid.integralError + pitchErr * dt));
          }
        } else {
          this.sasPitchPid.integralError = 0;
        }

        const pitchOmegaDes = Math.max(-maxAutoPitch, Math.min(maxAutoPitch, rawPitchOmegaDes + pitchFf + AUTO_ORIENT_KI * this.sasPitchPid.integralError));
        const alphaDesired = AUTO_ORIENT_KV * (pitchOmegaDes - this.pitchOmega);
        tauPitchDesiredWorld = this.pitchInertia * alphaDesired;
      } else if (this.sasActive) {
        if (Math.abs(this.pitchOmega) > 1e-4) {
          const e = -this.pitchOmega;
          this.sasPitchPid.integralError = Math.max(
            -5.0,
            Math.min(5.0, this.sasPitchPid.integralError + e * dt)
          );
          const desiredAlpha =
            this.sasPitchPid.kp * e +
            this.sasPitchPid.ki * this.sasPitchPid.integralError;
          tauPitchDesiredWorld = this.pitchInertia * desiredAlpha;
        } else {
          this.sasPitchPid.integralError = 0;
        }
      }
    } else if (!this.sasActive || !sasIsPowered) {
      this.sasPitchPid.integralError = 0;
    }

    // Transform world desired torques into body-frame desired torques
    if (tauDesiredWorldYaw !== null || tauPitchDesiredWorld !== null) {
      const alphaWorldYaw = tauDesiredWorldYaw !== null ? (tauDesiredWorldYaw / this.inertia) : 0;
      const pitchAlphaWorld = tauPitchDesiredWorld !== null ? (tauPitchDesiredWorld / this.pitchInertia) : 0;

      const alphaDesiredBodyYaw = alphaWorldYaw * cosR - pitchAlphaWorld * sinR;
      const alphaDesiredBodyPitch = alphaWorldYaw * sinR + pitchAlphaWorld * cosR;

      if (!this.manualTurnCommanded) {
        tauDesired = this.inertia * alphaDesiredBodyYaw * Math.max(0, sasScale) * sasThermalEff;
      }
      if (!this.manualPitchCommanded) {
        tauPitchDesired = this.pitchInertia * alphaDesiredBodyPitch * Math.max(0, sasScale) * sasThermalEff;
      }
    }

    // Commanded steer yaw (with governor)
    if (this.manualTurnCommanded) {
      const govYaw = getManualRateGovernorFactor(this.commandedTurn, omegaBody, effectiveMaxManualYawRate);
      steerYaw = Math.max(-1, Math.min(1, (this.commandedTurn || 0) * govYaw));
    } else if (tauDesired !== null) {
      steerYaw = tauNominalRef > 0 ? Math.max(-1, Math.min(1, tauDesired / tauNominalRef)) : (tauDesired > 0 ? 1 : (tauDesired < 0 ? -1 : 0));
    }

    // Commanded steer pitch (with governor)
    if (this.manualPitchCommanded) {
      const govPitch = getManualRateGovernorFactor(this.commandedPitch, pitchOmegaBody, effectiveMaxManualPitchRate);
      steerPitch = Math.max(-1, Math.min(1, (this.commandedPitch || 0) * govPitch));
    } else if (tauPitchDesired !== null) {
      steerPitch = tauNominalRef > 0 ? Math.max(-1, Math.min(1, tauPitchDesired / tauNominalRef)) : (tauPitchDesired > 0 ? 1 : (tauPitchDesired < 0 ? -1 : 0));
    }

    // 1. Main Drive & Engine Gimbal (Thrust vectoring at stern mount rx = -0.5 * length)
    let tauGimbalYaw = 0;
    let tauGimbalPitch = 0;

    if (mainDriveActive) {
      this.mainDrive.isFiring = true;

      // Deflect gimbalYaw and gimbalPitch clamped strictly to [-gimbalLimit, +gimbalLimit]
      const gimbalYaw = Math.max(-gimbalLimit, Math.min(gimbalLimit, steerYaw * gimbalLimit));
      const gimbalPitch = Math.max(-gimbalLimit, Math.min(gimbalLimit, steerPitch * gimbalLimit));
      this.mainDrive.gimbalYaw = gimbalYaw;
      this.mainDrive.gimbalPitch = gimbalPitch;

      const Fx = F_main * Math.cos(gimbalYaw) * Math.cos(gimbalPitch);
      const Fy = -F_main * Math.sin(gimbalYaw) * Math.cos(gimbalPitch);
      const Fz = -F_main * Math.sin(gimbalPitch);

      netLocalForce.x += Fx;
      netLocalForce.y += Fy;
      netLocalForce.z += Fz;

      tauGimbalYaw = (-0.5 * this.length) * Fy;   // = +0.5 * L * F_main * sin(gimbalYaw) * cos(gimbalPitch)
      netTorque += tauGimbalYaw;

      tauGimbalPitch = (-0.5 * this.length) * Fz; // = +0.5 * L * F_main * sin(gimbalPitch)
      netPitchTorque += tauGimbalPitch;
    } else {
      this.mainDrive.isFiring = false;
      this.mainDrive.gimbalYaw = 0;
      this.mainDrive.gimbalPitch = 0;
      if (!mainDriveIsPowered || this.mainDrive.health <= 0 || !this.mainDrive.powered) {
        this.mainDrive.throttle = 0;
      }
    }

    // 2. Manual RCS Firings (Yaw / Lateral) & Gimbal Cooperation
    // Normalize horizontal translation vector (rcsForward, strafe) so diagonal keyboard thrust matches circular sticks
    const hMag = Math.hypot(this.rcsForward, this.commandedStrafe);
    const hNorm = hMag > 1.0 ? 1 / hMag : 1.0;
    const effStrafe = this.commandedStrafe * hNorm;
    const effRcsForward = this.rcsForward * hNorm;

    let rcsTurnAssist = 1.0;
    if (!this.stackGimbalTorque && this.mainDrive.isFiring && Math.abs(tauGimbalYaw) > 1e-4) {
      const tauNominalAct = tauNominalRef * rcsScale;
      rcsTurnAssist = tauNominalAct > 0
        ? Math.max(0, 1.0 - Math.abs(tauGimbalYaw) / tauNominalAct)
        : 1.0;
    }

    const govYaw = this.manualTurnCommanded
      ? getManualRateGovernorFactor(this.commandedTurn, omegaBody, effectiveMaxManualYawRate)
      : 1.0;

    const usedBankThrottle = {};
    for (const bankKey of rcsBanks) {
      const bank = this.thrusters[bankKey];
      const mount = this.thrusterMounts[bankKey];

      if (bank.health > 0 && bank.powered && rcsIsPowered && bank.throttle > 0) {
        const healthFactor = Math.max(0, Math.min(1, bank.health / 100));
        if (this.manualStrafeCommanded) {
          const strafePart =
            (effStrafe > 0 && (bankKey === 'bowPort' || bankKey === 'sternPort')) ? effStrafe :
            (effStrafe < 0 && (bankKey === 'bowStarboard' || bankKey === 'sternStarboard')) ? -effStrafe :
            0;
          const turnRaw = this.manualTurnCommanded
            ? (
                (this.commandedTurn > 0 && (bankKey === 'bowPort' || bankKey === 'sternStarboard')) ? this.commandedTurn :
                (this.commandedTurn < 0 && (bankKey === 'bowStarboard' || bankKey === 'sternPort')) ? -this.commandedTurn :
                0
              ) * govYaw * rcsTurnAssist
            : 0;
          const turnUsed = Math.min(Math.max(0, 1 - strafePart), turnRaw);
          const duty = Math.min(1, strafePart + turnUsed);
          usedBankThrottle[bankKey] = duty;
          bank.throttle = duty;
          if (duty <= 0) {
            bank.isFiring = false;
            continue;
          }
          bank.isFiring = true;
          const F = (strafePart * this.rcsTranslationScale + turnUsed) * effectiveRcsThrust * healthFactor * rcsScale;
          const fx = F * mount.fx;
          const fy = F * mount.fy;
          netLocalForce.x += fx;
          netLocalForce.y += fy;
          const tau = mount.rx * fy - mount.ry * fx;
          netTorque += tau;
        } else {
          bank.isFiring = true;
          let firingThrottle = bank.throttle;
          if (this.manualTurnCommanded) {
            firingThrottle = bank.throttle * govYaw * rcsTurnAssist;
          }
          usedBankThrottle[bankKey] = firingThrottle;
          const F = firingThrottle * effectiveRcsThrust * healthFactor * rcsScale;
          const fx = F * mount.fx;
          const fy = F * mount.fy;
          netLocalForce.x += fx;
          netLocalForce.y += fy;
          const tau = mount.rx * fy - mount.ry * fx;
          netTorque += tau;
        }
      } else {
        bank.isFiring = false;
      }
    }

    // 2a. Longitudinal RCS Translation (KeyW / KeyS)
    // Pressing S (effRcsForward < 0) retro-thrusts using only the front RCS jets (bowPort & bowStarboard).
    const isReverseRcs = effRcsForward < -1e-4;
    const axialBanks = isReverseRcs ? ['bowPort', 'bowStarboard'] : rcsBanks;
    const axialBankWeight = isReverseRcs ? 0.5 : 0.25;
    rcsAxialHealthFactor = 0;
    for (const bankKey of axialBanks) {
      const b = this.thrusters[bankKey];
      if (b && b.powered && b.health > 0) {
        rcsAxialHealthFactor += Math.max(0, Math.min(1, b.health / 100)) * axialBankWeight;
      }
    }
    if (rcsIsPowered && Math.abs(effRcsForward) > 1e-4 && rcsAxialHealthFactor > 0) {
      const F_rcsAxial = effRcsForward * 2 * this.rcsTranslationScale * effectiveRcsThrust * rcsAxialHealthFactor * rcsScale;
      netLocalForce.x += F_rcsAxial;
    }

    // 2b. Manual Pitch & Dorsal/Ventral Heave RCS Firings & Gimbal Cooperation
    let rcsPitchAssist = 1.0;
    if (!this.stackGimbalTorque && this.mainDrive.isFiring && Math.abs(tauGimbalPitch) > 1e-4) {
      const tauPitchNominalAct = tauNominalRef * rcsScale;
      rcsPitchAssist = tauPitchNominalAct > 0
        ? Math.max(0, 1.0 - Math.abs(tauGimbalPitch) / tauPitchNominalAct)
        : 1.0;
    }

    const govPitch = this.manualPitchCommanded
      ? getManualRateGovernorFactor(this.commandedPitch, pitchOmegaBody, effectiveMaxManualPitchRate)
      : 1.0;

    const usedPitchThrottle = {};
    for (const bankKey of pitchBanks) {
      const bank = this.thrusters[bankKey];
      const mount = this.thrusterMounts[bankKey];

      if (bank.health > 0 && bank.powered && rcsIsPowered && bank.throttle > 0) {
        const healthFactor = Math.max(0, Math.min(1, bank.health / 100));
        if (this.manualHeaveCommanded) {
          const heavePart =
            (this.commandedHeave > 0 && (bankKey === 'bowVentral' || bankKey === 'sternVentral')) ? this.commandedHeave :
            (this.commandedHeave < 0 && (bankKey === 'bowDorsal' || bankKey === 'sternDorsal')) ? -this.commandedHeave :
            0;
          const pitchRaw = this.manualPitchCommanded
            ? (
                (this.commandedPitch > 0 && (bankKey === 'bowVentral' || bankKey === 'sternDorsal')) ? this.commandedPitch :
                (this.commandedPitch < 0 && (bankKey === 'bowDorsal' || bankKey === 'sternVentral')) ? -this.commandedPitch :
                0
              ) * govPitch * rcsPitchAssist
            : 0;
          const pitchUsed = Math.min(Math.max(0, 1 - heavePart), pitchRaw);
          const duty = Math.min(1, heavePart + pitchUsed);
          usedPitchThrottle[bankKey] = duty;
          bank.throttle = duty;
          if (duty <= 0) {
            bank.isFiring = false;
            continue;
          }
          bank.isFiring = true;
          const F = (heavePart * this.rcsTranslationScale + pitchUsed) * effectiveRcsThrust * healthFactor * rcsScale;
          const fz = F * (mount.fz || 0);
          netLocalForce.z += fz;
          netPitchTorque += mount.rx * fz;
        } else {
          bank.isFiring = true;
          let firingThrottle = bank.throttle;
          if (this.manualPitchCommanded) {
            firingThrottle = bank.throttle * govPitch * rcsPitchAssist;
          }
          usedPitchThrottle[bankKey] = firingThrottle;
          const F = firingThrottle * effectiveRcsThrust * healthFactor * rcsScale;
          const fz = F * (mount.fz || 0);
          netLocalForce.z += fz;
          netPitchTorque += mount.rx * fz;
        }
      } else {
        bank.isFiring = false;
      }
    }

    // 3. Reaction Wheel Emergency Torque (if helm module equipped)
    if (this.modules?.helm === 'reaction_wheel') {
      const allRcsDown =
        !rcsIsPowered ||
        rcsBanks.every((k) => this.thrusters[k].health <= 0 || !this.thrusters[k].powered);

      if (allRcsDown && this.manualTurnCommanded && !mainDriveActive) {
        const tauRwMax = 0.25 * (0.8 * this.length * effectiveRcsThrust);
        const posCommand = (this.thrusters.bowPort.throttle + this.thrusters.sternStarboard.throttle) * 0.5;
        const negCommand = (this.thrusters.bowStarboard.throttle + this.thrusters.sternPort.throttle) * 0.5;
        const turnEffort = posCommand - negCommand;
        netTorque += turnEffort * tauRwMax;
      }
    }

    // Balanced-couple + deficit-spill torque allocator for SAS / auto-orientation RCS
    const allocateAutoTorquePair = (keyA, keyB, tauNeedMag, usedMap, forceAxis, isYaw) => {
      const bankA = this.thrusters[keyA];
      const bankB = this.thrusters[keyB];
      const availA = Boolean(bankA && bankA.health > 0 && bankA.powered && rcsIsPowered);
      const availB = Boolean(bankB && bankB.health > 0 && bankB.powered && rcsIsPowered);
      if (!availA && !availB) return false;

      const tauPerUnit = 0.4 * this.length * effectiveRcsThrust * rcsScale;
      if (tauPerUnit <= 0) return false;

      const healthA = availA ? Math.max(0, Math.min(1, bankA.health / 100)) : 0;
      const healthB = availB ? Math.max(0, Math.min(1, bankB.health / 100)) : 0;
      const headA = availA ? Math.max(0, 1 - (usedMap[keyA] || 0)) : 0;
      const headB = availB ? Math.max(0, 1 - (usedMap[keyB] || 0)) : 0;
      const maxTauA = headA * healthA * tauPerUnit;
      const maxTauB = headB * healthB * tauPerUnit;

      let tauA = Math.min(maxTauA, 0.5 * tauNeedMag);
      let tauB = Math.min(maxTauB, 0.5 * tauNeedMag);
      const deficit = tauNeedMag - (tauA + tauB);
      if (deficit > 1e-6) {
        const extraA = Math.min(maxTauA - tauA, deficit);
        tauA += extraA;
        tauB += Math.min(maxTauB - tauB, deficit - extraA);
      }

      const fKey = isYaw ? 'fy' : 'fz';
      const applyBank = (key, bank, health, tauAlloc) => {
        if (tauAlloc <= 1e-6 || health <= 0) return;
        const used = usedMap[key] || 0;
        const addThrottle = Math.min(Math.max(0, 1 - used), tauAlloc / (health * tauPerUnit));
        if (addThrottle <= 0) return;
        bank.throttle = Math.min(1, used + addThrottle);
        bank.isFiring = true;
        const F = addThrottle * effectiveRcsThrust * health * rcsScale;
        const fComp = F * (this.thrusterMounts[key][fKey] || 0);
        netLocalForce[forceAxis] += fComp;
        if (isYaw) {
          netTorque += this.thrusterMounts[key].rx * fComp;
        } else {
          netPitchTorque += this.thrusterMounts[key].rx * fComp;
        }
      };

      applyBank(keyA, bankA, healthA, tauA);
      applyBank(keyB, bankB, healthB, tauB);
      return true;
    };

    // 4. Auto-Orientation & SAS Yaw Controller (RCS cooperation: only asks RCS for remaining torque needed)
    if ((this.sasActive || this.autoOrientMode) && sasIsPowered && !this.manualTurnCommanded && tauDesired !== null) {
      const tauRemaining = tauDesired - tauGimbalYaw;

      if (Math.abs(tauRemaining) > 1e-4) {
        if (tauRemaining > 0) {
          if (
            !allocateAutoTorquePair('bowPort', 'sternStarboard', tauRemaining, usedBankThrottle, 'y', true) &&
            this.modules?.helm === 'reaction_wheel'
          ) {
            const tauRwMax = 0.25 * (0.8 * this.length * effectiveRcsThrust);
            netTorque += Math.min(tauRwMax, tauRemaining);
          }
        } else {
          if (
            !allocateAutoTorquePair('bowStarboard', 'sternPort', -tauRemaining, usedBankThrottle, 'y', true) &&
            this.modules?.helm === 'reaction_wheel'
          ) {
            const tauRwMax = 0.25 * (0.8 * this.length * effectiveRcsThrust);
            netTorque += Math.max(-tauRwMax, tauRemaining);
          }
        }
      }
    }

    // Mark front RCS jets as firing when retro-thrusting (KeyS / rcsForward < 0)
    if (rcsIsPowered && isReverseRcs) {
      const reverseDuty = Math.min(1, Math.abs(effRcsForward));
      for (const bankKey of ['bowPort', 'bowStarboard']) {
        const b = this.thrusters[bankKey];
        if (b && b.powered && b.health > 0) {
          b.isFiring = true;
          b.throttle = Math.min(1, Math.max(b.throttle || 0, reverseDuty));
        }
      }
    }

    // 4b. Auto-Orientation & SAS Pitch Controller (RCS cooperation)
    if ((this.sasActive || this.autoOrientMode) && sasIsPowered && !this.manualPitchCommanded && tauPitchDesired !== null) {
      const tauPitchRemaining = tauPitchDesired - tauGimbalPitch;

      if (Math.abs(tauPitchRemaining) > 1e-4) {
        if (tauPitchRemaining > 0) {
          allocateAutoTorquePair('bowVentral', 'sternDorsal', tauPitchRemaining, usedPitchThrottle, 'z', false);
        } else {
          allocateAutoTorquePair('bowDorsal', 'sternVentral', -tauPitchRemaining, usedPitchThrottle, 'z', false);
        }
      }
    }

    // 5. Physical Roll RCS & Roll Stopping
    const tauRollMax = 0.5 * this.width * effectiveRcsThrust * rcsScale;

    if (this.manualRollCommanded) {
      const rollCommand = this.thrusters.dorsalRoll.throttle > 0
        ? this.thrusters.dorsalRoll.throttle
        : -this.thrusters.ventralRoll.throttle;
      const govRoll = getManualRateGovernorFactor(rollCommand, this.rollOmega, effectiveMaxManualRollRate);

      if (this.thrusters.dorsalRoll.throttle > 0) {
        const bank = this.thrusters.dorsalRoll;
        if (bank.health > 0 && bank.powered && rcsIsPowered) {
          const healthFactor = Math.max(0, Math.min(1, bank.health / 100));
          bank.isFiring = true;
          netRollTorque += bank.throttle * govRoll * tauRollMax * healthFactor;
        } else {
          bank.isFiring = false;
        }
      }
      if (this.thrusters.ventralRoll.throttle > 0) {
        const bank = this.thrusters.ventralRoll;
        if (bank.health > 0 && bank.powered && rcsIsPowered) {
          const healthFactor = Math.max(0, Math.min(1, bank.health / 100));
          bank.isFiring = true;
          netRollTorque -= bank.throttle * govRoll * tauRollMax * healthFactor;
        } else {
          bank.isFiring = false;
        }
      }
    } else if (this.stopRollActive && rcsIsPowered) {
      if (Math.abs(this.rollOmega) < 1e-4) {
        this.rollOmega = 0;
        this.stopRollActive = false;
      } else if (this.rollOmega > 0) {
        const bank = this.thrusters.ventralRoll;
        if (bank.health > 0 && bank.powered) {
          const healthFactor = Math.max(0, Math.min(1, bank.health / 100));
          const neededAlpha = this.rollOmega / dt;
          const neededTau = this.rollInertia * neededAlpha;
          const throttle = Math.min(1.0, neededTau / tauRollMax);
          bank.throttle = throttle;
          bank.isFiring = true;
          netRollTorque -= throttle * tauRollMax * healthFactor;
        }
      } else if (this.rollOmega < 0) {
        const bank = this.thrusters.dorsalRoll;
        if (bank.health > 0 && bank.powered) {
          const healthFactor = Math.max(0, Math.min(1, bank.health / 100));
          const neededAlpha = (-this.rollOmega) / dt;
          const neededTau = this.rollInertia * neededAlpha;
          const throttle = Math.min(1.0, neededTau / tauRollMax);
          bank.throttle = throttle;
          bank.isFiring = true;
          netRollTorque += throttle * tauRollMax * healthFactor;
        }
      }
    }

    // 6. Kinematics Integration (Zero vacuum friction!)
    const worldForce = this.localToWorldVector(netLocalForce);
    const ax = this.mass ? worldForce.x / this.mass : 0;
    const ay = this.mass ? worldForce.y / this.mass : 0;
    const az = this.mass ? worldForce.z / this.mass : 0;

    const alphaBody = this.inertia ? netTorque / this.inertia : 0;
    const pitchAlphaBody = this.pitchInertia ? netPitchTorque / this.pitchInertia : 0;

    // Linear velocity & position integration
    this.vel.x += ax * dt;
    this.vel.y += ay * dt;
    this.vel.z = (this.vel.z || 0) + az * dt;

    // Soft quadratic cruise-speed governor above nominal cruiseSpeed
    if (this.cruiseSpeed > 0 && dt > 0) {
      const speed = Math.hypot(this.vel.x, this.vel.y, this.vel.z || 0);
      if (speed > this.cruiseSpeed) {
        const excess = speed - this.cruiseSpeed;
        const decel = Math.min(excess, CRUISE_GOVERNOR_COEFF * excess * excess * dt);
        const scale = (speed - decel) / speed;
        this.vel.x *= scale;
        this.vel.y *= scale;
        this.vel.z *= scale;
      }
    }

    this.pos.x += this.vel.x * dt;
    this.pos.y += this.vel.y * dt;
    this.pos.z = (this.pos.z || 0) + this.vel.z * dt;

    // Apply body-frame yaw and pitch accelerations to body rates
    omegaBody += alphaBody * dt;
    pitchOmegaBody += pitchAlphaBody * dt;
    omegaBody = Math.max(-MAX_SPIN_RATE, Math.min(MAX_SPIN_RATE, omegaBody));
    pitchOmegaBody = Math.max(-MAX_SPIN_RATE, Math.min(MAX_SPIN_RATE, pitchOmegaBody));

    // Map updated body rates back to world-Euler rates
    const updatedOmegaWorldYaw = omegaBody * cosR + pitchOmegaBody * sinR;
    this.pitchOmega = -omegaBody * sinR + pitchOmegaBody * cosR;
    this.omega = updatedOmegaWorldYaw / cosP;

    // Roll angular velocity & angle integration
    const rollAlpha = this.rollInertia ? netRollTorque / this.rollInertia : 0;
    const prevRollOmega = this.rollOmega;
    this.rollOmega += rollAlpha * dt;

    // If stopping, detect zero-crossing or completion
    if (this.stopRollActive) {
      if (
        (prevRollOmega > 0 && this.rollOmega <= 0) ||
        (prevRollOmega < 0 && this.rollOmega >= 0) ||
        Math.abs(this.rollOmega) < 1e-5
      ) {
        this.rollOmega = 0;
        this.stopRollActive = false;
        this.thrusters.dorsalRoll.throttle = 0;
        this.thrusters.dorsalRoll.isFiring = false;
        this.thrusters.ventralRoll.throttle = 0;
        this.thrusters.ventralRoll.isFiring = false;
      }
    }

    // Universal spin and roll cap (1 rev / 2s => Math.PI rad/s)
    clampAngularVelocity(this);

    // Yaw angle integration
    this.angle += this.omega * dt;

    // Normalize yaw angle to [-PI, PI]
    while (this.angle > Math.PI) this.angle -= 2 * Math.PI;
    while (this.angle < -Math.PI) this.angle += 2 * Math.PI;

    // Pitch angle integration
    this.pitch += this.pitchOmega * dt;

    // Clamp pitch to [-MAX_PITCH_RAD, +MAX_PITCH_RAD]
    if (this.pitch > MAX_PITCH_RAD) {
      this.pitch = MAX_PITCH_RAD;
      this.pitchOmega = 0;
      this.sasPitchPid.integralError = 0;
    } else if (this.pitch < -MAX_PITCH_RAD) {
      this.pitch = -MAX_PITCH_RAD;
      this.pitchOmega = 0;
      this.sasPitchPid.integralError = 0;
    }

    this.rollAngle += this.rollOmega * dt;

    // Normalize roll angle to [-PI, PI]
    while (this.rollAngle > Math.PI) this.rollAngle -= 2 * Math.PI;
    while (this.rollAngle < -Math.PI) this.rollAngle += 2 * Math.PI;

    // 7. Subsystem Thermal & Overheating State Updates
    const enableThermalFailure = Boolean(navContext?.enableThermalFailure);
    const thermalRng = typeof navContext?.rng === 'function' ? navContext.rng : Math.random;

    // Main Drive thermal update
    const mainActive = mainDriveIsPowered && !this.mainDrive.failed && this.mainDrive.health > 0 && this.mainDrive.powered && this.mainDrive.throttle > 0.05;
    const mainHealthVal = Math.max(0, Math.min(100, this.mainDrive.health ?? 0));
    const mainDamageHeatMult = mainHealthVal < 100 ? (1 + 0.75 * (1 - mainHealthVal / 100)) : 1.0;
    const mainRes = stepThermalSafety(this.mainDrive, {
      dt,
      active: mainActive,
      effectivePower: mainActive ? this.mainDrive.throttle * mainDriveScale : 0,
      coolant: mainCoolant,
      health: mainHealthVal,
      heatLoadMult: mainDamageHeatMult,
      enableThermalFailure,
      rng: thermalRng,
    });
    if (mainRes.failedNow) {
      this.mainDrive.health = 0;
      this.mainDrive.throttle = 0;
      this.mainDrive.isFiring = false;
      this.cancelTurnAndBurn();
      this._lastThermalFailures.push({ system: 'main_drive', heat: this.mainDrive.heat });
    }

    // RCS Thrusters thermal update
    let maxRcsThrottle = (rcsIsPowered && Math.abs(this.rcsForward) > 0.05 && rcsAxialHealthFactor > 0)
      ? Math.min(1, Math.abs(this.rcsForward))
      : 0;
    let rcsAnyHealthy = false;
    let rcsHealthSum = 0;
    let rcsCount = 0;
    for (const k of RCS_THRUSTER_KEYS) {
      const bank = this.thrusters[k];
      if (!bank) continue;
      const h = Math.max(0, Math.min(100, bank.health ?? 0));
      if (h > 0) rcsAnyHealthy = true;
      rcsHealthSum += h;
      rcsCount++;
      if (bank.isFiring && (bank.throttle ?? 0) > maxRcsThrottle) {
        maxRcsThrottle = Math.min(1, bank.throttle);
      }
    }
    const anyRcsFiring = maxRcsThrottle > 0.05;
    const rcsActive = rcsIsPowered && !this.rcsThermal.failed && anyRcsFiring;
    const rcsAvgHealth = rcsCount > 0 ? (rcsHealthSum / rcsCount) : 100;
    const rcsDamageHeatMult = rcsAvgHealth < 100 ? (1 + 0.5 * (1 - rcsAvgHealth / 100)) : 1.0;
    const rcsRes = stepThermalSafety(this.rcsThermal, {
      dt,
      active: rcsActive,
      effectivePower: rcsActive ? maxRcsThrottle * rcsScale : 0,
      coolant: rcsCoolant,
      isHealthy: rcsAnyHealthy,
      heatLoadMult: rcsDamageHeatMult,
      enableThermalFailure,
      rng: thermalRng,
    });
    if (rcsRes.failedNow) {
      for (const k of RCS_THRUSTER_KEYS) {
        if (this.thrusters[k]) {
          this.thrusters[k].health = 0;
          this.thrusters[k].throttle = 0;
          this.thrusters[k].isFiring = false;
        }
      }
      this.rcsForward = 0;
      this.cancelAutoDodge();
      this.cancelTurnAndBurn();
      this._lastThermalFailures.push({ system: 'rcs_thrusters', heat: this.rcsThermal.heat });
    }

    // SAS Computer thermal update
    const sasActive = sasIsPowered && (this.sasActive || Boolean(this.autoOrientMode)) && (!this.manualTurnCommanded || !this.manualPitchCommanded) && (Math.abs(this.omega) > 0.01 || Math.abs(this.pitchOmega) > 0.01 || Boolean(this.autoOrientMode));
    stepThermalSafety(this.sasThermal, {
      dt,
      active: sasActive,
      effectivePower: sasActive ? Math.min(1.0, sasScale) : 0,
      coolant: sasCoolant,
      health: 100,
      enableThermalFailure: false,
    });
  }
}
