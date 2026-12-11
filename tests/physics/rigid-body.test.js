import { describe, it, expect, beforeEach } from 'vitest';
import { RigidBody } from '../../src/physics/rigid-body.js';
import {
  HULL_CLASSES,
  CORVETTE_SCALE,
  FRIGATE_SCALE,
  DREADNOUGHT_SCALE,
  getThrusterMounts,
  MAX_PITCH_RAD,
  MAX_GIMBAL_RAD,
  SHIP_PACING_SCALE,
  MAX_SPIN_RATE,
  DAMPENING_FIELD_WIDTH,
  DAMPENING_FIELD_MAX_RATE,
  clampAngularVelocity,
  computeDampeningFieldStrength,
} from '../../src/physics/constants.js';
import { AIHelm } from '../../src/server/ai-crew.js';

describe('RigidBody Physics & Dynamics', () => {
  describe('Hull Specs & Initial State', () => {
    it('initializes with default Corvette specs', () => {
      const ship = new RigidBody('corvette');
      expect(ship.mass).toBe(1000);
      expect(ship.length).toBe(46);
      expect(ship.width).toBe(23);
      expect(ship.inertia).toBeCloseTo(CORVETTE_SCALE * ((1 / 12) * 1000 * (40 * 40 + 20 * 20)), 1);
      expect(ship.armor).toBe(40);
      expect(ship.maxHullHp).toBe(600);
      expect(ship.hullHp).toBe(600);
      expect(ship.rollInertia).toBeCloseTo(CORVETTE_SCALE * ((1 / 6) * 1000 * (20 * 20)), 1);
      expect(ship.rollAngle).toBe(0);
      expect(ship.rollOmega).toBe(0);
      expect(ship.rollState).toBe(0);
      expect(ship.stopRollActive).toBe(false);
      expect(ship.autoOrientMode).toBeNull();
      expect(ship.sasActive).toBe(true);
    });

    it('initializes Frigate and Dreadnought specs correctly', () => {
      const frigate = new RigidBody('frigate');
      expect(frigate.mass).toBe(2000);
      expect(frigate.length).toBe(300);
      expect(frigate.width).toBe(80);
      expect(frigate.hull.height).toBe(120);
      expect(frigate.maxHullHp).toBe(1200);
      expect(frigate.hullHp).toBe(1200);
      expect(frigate.rcsThrust).toBe(42000);
      expect(frigate.mainThrust).toBe(210000);
      expect(frigate.inertia).toBeCloseTo(FRIGATE_SCALE * ((1 / 12) * 2000 * (60 * 60 + 16 * 16)), 1);
      expect(frigate.armor).toBe(75);
      expect(frigate.rollInertia).toBeCloseTo(FRIGATE_SCALE * 240000, 1);
      expect(frigate.maxManualYawRate).toBe(0.68);
      expect(frigate.maxManualPitchRate).toBe(0.56);
      expect(frigate.maxManualRollRate).toBe(1.05);

      const dread = new RigidBody('dreadnought');
      expect(dread.mass).toBe(5120);
      expect(dread.length).toBe(333);
      expect(dread.width).toBeCloseTo(20 * DREADNOUGHT_SCALE, 6);
      expect(dread.inertia).toBeCloseTo(DREADNOUGHT_SCALE * ((1 / 12) * 5120 * (140 * 140 + 20 * 20)), 1);
      expect(dread.armor).toBe(120);
      expect(dread.rollInertia).toBeCloseTo(DREADNOUGHT_SCALE * 860000, 1);
    });
  });

  describe('Newtonian Kinematics (Zero Friction in Vacuum)', () => {
    it('retains constant linear velocity indefinitely without applied forces', () => {
      const ship = new RigidBody('corvette', { vx: 150, vy: 0 });
      const dt = 1 / 60;

      // Simulate 100 ticks
      for (let i = 0; i < 100; i++) {
        ship.update(dt);
      }

      // No drag in vacuum: velocity must remain exactly 150 m/s
      expect(ship.vel.x).toBe(150);
      expect(ship.vel.y).toBe(0);
      expect(ship.pos.x).toBeCloseTo(150 * (100 * dt), 5);
      expect(ship.pos.y).toBe(0);
    });

    it('retains constant angular velocity when SAS is disabled', () => {
      const ship = new RigidBody('corvette', { omega: 1.5, sasActive: false });
      const dt = 1 / 60;

      for (let i = 0; i < 100; i++) {
        ship.update(dt);
      }

      expect(ship.omega).toBe(1.5);
    });

    it('accelerates linearly under main drive thrust', () => {
      const ship = new RigidBody('corvette', { modules: { helm: 'none' } });
      ship.setMainDriveThrottle(1.0);
      const dt = 1 / 60;

      // Expected linear acceleration: a = F_main / m = 150,000 / 1000 = 150 m/s^2
      ship.update(dt);
      expect(ship.vel.x).toBeCloseTo(150 * dt, 4);
      expect(ship.vel.y).toBeCloseTo(0, 4);
      expect(ship.omega).toBe(0); // Main drive through CoM produces zero torque
    });
  });

  describe('RCS Thruster Torque & Geometry', () => {
    it('produces positive torque when firing bowPort and negative torque for sternPort', () => {
      const ship = new RigidBody('corvette', { modules: { helm: 'none' }, sasActive: false });
      const mounts = getThrusterMounts('corvette');
      const dt = 1 / 60;

      // bowPort is at rx = +0.4 L, ry = -0.5 W, fy = +1
      // tau = rx * fy - ry * fx = (+0.4 L)(+1) - (-0.5 W)(0) = +0.4 * 46 = +18.4 m
      // Force = 30,000 N -> tau = +552,000 N*m
      ship.fireThruster('bowPort', 1.0);
      ship.update(dt);
      const expectedAlpha = (0.4 * ship.length * ship.rcsThrust) / ship.inertia;
      expect(ship.omega).toBeCloseTo(expectedAlpha * dt, 4);
      expect(ship.omega).toBeGreaterThan(0);

      // Reset and test sternPort
      const ship2 = new RigidBody('corvette', { modules: { helm: 'none' }, sasActive: false });
      ship2.fireThruster('sternPort', 1.0);
      ship2.update(dt);
      expect(ship2.omega).toBeCloseTo(-expectedAlpha * dt, 4);
      expect(ship2.omega).toBeLessThan(0);
    });

    it('produces zero net torque and pure lateral acceleration during symmetrical strafe', () => {
      const ship = new RigidBody('corvette', { sasActive: false });
      ship.commandPilot({ strafe: 1.0 }); // Starboard strafe fires bowPort + sternPort
      const dt = 1 / 60;

      ship.update(dt);

      // Torques cancel out completely
      expect(ship.omega).toBeCloseTo(0, 6);
      // Net lateral acceleration in ship's local +y direction
      expect(ship.vel.y).toBeGreaterThan(0);
      expect(ship.vel.x).toBeCloseTo(0, 6);
    });

    it('spins the ship when bowPort is damaged (thruster damage asymmetry)', () => {
      const ship = new RigidBody('corvette', { sasActive: false });
      // Damage bowPort to 0 health
      ship.thrusters.bowPort.health = 0;

      // Command strafe starboard (normally bowPort + sternPort)
      ship.commandPilot({ strafe: 1.0 });
      const dt = 1 / 60;

      ship.update(dt);

      // Only sternPort fires! Produces negative torque (tau = -0.4 * L * F)
      expect(ship.omega).toBeLessThan(0);
      expect(Math.abs(ship.omega)).toBeGreaterThan(0.001);
      // Still provides lateral thrust from sternPort
      expect(ship.vel.y).toBeGreaterThan(0);
    });

    it('spins in reverse when sternPort is damaged during strafe', () => {
      const ship = new RigidBody('corvette', { sasActive: false });
      ship.thrusters.sternPort.health = 0;

      ship.commandPilot({ strafe: 1.0 });
      const dt = 1 / 60;

      ship.update(dt);

      // Only bowPort fires! Produces positive torque (tau = +0.4 * L * F)
      expect(ship.omega).toBeGreaterThan(0);
    });
  });

  describe('Stability Augmentation System (SAS) PID Controller', () => {
    it('damps spinning ship (omega = 2.0 rad/s) to |omega| < 0.01 within 2 seconds when powered', () => {
      const ship = new RigidBody('corvette', { omega: 2.0, sasActive: true });
      const dt = 1 / 60;
      const ticks = 120; // 2.0 seconds

      for (let i = 0; i < ticks; i++) {
        ship.update(dt, 1, 1, 1); // RCS, mainDrive, SAS all powered
      }

      expect(Math.abs(ship.omega)).toBeLessThan(0.01);
    });

    it('maintains angular rate without deceleration when SAS is unpowered', () => {
      const ship = new RigidBody('corvette', { omega: 2.0, sasActive: true });
      const dt = 1 / 60;
      const ticks = 120;

      for (let i = 0; i < ticks; i++) {
        ship.update(dt, 1, 1, 0); // sasPowered = 0 (unpowered)
      }

      // Zero counter-torque applied
      expect(ship.omega).toBe(2.0);
    });

    it('maintains angular rate without deceleration when SAS is toggled off', () => {
      const ship = new RigidBody('corvette', { omega: 1.8, sasActive: false });
      const dt = 1 / 60;

      for (let i = 0; i < 60; i++) {
        ship.update(dt, 1, 1, 1);
      }

      expect(ship.omega).toBe(1.8);
    });
  });

  describe('Physical Roll RCS & Stop-Roll Kinematics', () => {
    it('fires dorsalRoll to produce positive roll torque, increasing rollOmega and rollAngle', () => {
      const ship = new RigidBody('corvette', { modules: { helm: 'none' } });
      const dt = 1 / 60;

      // Single bank roll torque: 0.5 * W * F_rcs = 0.5 * 20 * 30,000 = 300,000 N*m
      // rollAlpha = 300,000 / 66666.67 = 4.5 rad/s^2
      ship.fireThruster('dorsalRoll', 1.0);
      expect(ship.thrusters.dorsalRoll.throttle).toBe(1.0);
      expect(ship.manualRollCommanded).toBe(true);
      expect(ship.stopRollActive).toBe(false);

      ship.update(dt);
      expect(ship.thrusters.dorsalRoll.isFiring).toBe(true);
      expect(ship.rollOmega).toBeCloseTo(4.5 * dt, 4);
      expect(ship.rollOmega).toBeGreaterThan(0);
      expect(ship.rollAngle).toBeGreaterThan(0);
    });

    it('fires ventralRoll to produce negative roll torque, decreasing rollOmega and rollAngle', () => {
      const ship = new RigidBody('corvette', { modules: { helm: 'none' } });
      const dt = 1 / 60;

      ship.fireThruster('ventralRoll', 1.0);
      expect(ship.thrusters.ventralRoll.throttle).toBe(1.0);
      expect(ship.manualRollCommanded).toBe(true);

      ship.update(dt);
      expect(ship.thrusters.ventralRoll.isFiring).toBe(true);
      expect(ship.rollOmega).toBeCloseTo(-4.5 * dt, 4);
      expect(ship.rollOmega).toBeLessThan(0);
      expect(ship.rollAngle).toBeLessThan(0);
    });

    it('allocates roll controls via commandPilot({ roll })', () => {
      const ship = new RigidBody('corvette');
      ship.commandPilot({ roll: 0.75 });
      expect(ship.thrusters.dorsalRoll.throttle).toBe(0.75);
      expect(ship.thrusters.ventralRoll.throttle).toBe(0);
      expect(ship.manualRollCommanded).toBe(true);

      ship.commandPilot({ roll: -0.5 });
      expect(ship.thrusters.dorsalRoll.throttle).toBe(0);
      expect(ship.thrusters.ventralRoll.throttle).toBe(0.5);
      expect(ship.manualRollCommanded).toBe(true);
    });

    it('retains constant rollOmega indefinitely in vacuum (zero drag)', () => {
      const ship = new RigidBody('corvette', { rollOmega: 2.5 });
      const dt = 1 / 60;

      for (let i = 0; i < 120; i++) {
        ship.update(dt);
      }

      // No drag in vacuum: roll rate must remain exactly 2.5 rad/s
      expect(ship.rollOmega).toBe(2.5);
      expect(ship.rollAngle).not.toBe(0);
    });

    it('stopRoll(true) fires opposing roll RCS thruster to damp rollOmega to 0', () => {
      const ship = new RigidBody('corvette', { rollOmega: 2.0 });
      const dt = 1 / 60;

      ship.stopRoll(true);
      expect(ship.stopRollActive).toBe(true);
      expect(ship.manualRollCommanded).toBe(false);

      // In the first tick, ventralRoll must fire to counter positive rollOmega
      ship.update(dt);
      expect(ship.thrusters.ventralRoll.isFiring).toBe(true);
      expect(ship.rollOmega).toBeLessThan(2.0);

      // Simulate further ticks until fully stopped
      for (let i = 0; i < 60; i++) {
        ship.update(dt);
      }

      expect(ship.rollOmega).toBe(0);
      expect(ship.stopRollActive).toBe(false);
      expect(ship.thrusters.ventralRoll.isFiring).toBe(false);
      expect(ship.thrusters.ventralRoll.throttle).toBe(0);
    });

    it('fails to stop roll if the opposing roll RCS thruster is destroyed', () => {
      const ship = new RigidBody('corvette', { rollOmega: 2.0 });
      const dt = 1 / 60;

      // Opposing thruster (ventralRoll) is destroyed
      ship.thrusters.ventralRoll.health = 0;
      ship.stopRoll(true);

      for (let i = 0; i < 60; i++) {
        ship.update(dt);
      }

      // Ship fails to brake because ventralRoll cannot produce counter-torque!
      expect(ship.rollOmega).toBe(2.0);
      expect(ship.stopRollActive).toBe(true);
    });
  });

  describe('Auto-Orientation Modes & Controller', () => {
    it('sets valid modes and falls back to null for invalid modes', () => {
      const ship = new RigidBody('corvette');
      ship.setAutoOrientMode('prograde');
      expect(ship.autoOrientMode).toBe('prograde');
      expect(ship.sasActive).toBe(true);

      ship.setAutoOrientMode('invalid_mode');
      expect(ship.autoOrientMode).toBeNull();
    });

    it('aligns to prograde velocity heading', () => {
      // Ship moving in +Y direction (heading = PI / 2)
      const ship = new RigidBody('corvette', { vx: 0, vy: 80, angle: 0 });
      ship.setAutoOrientMode('prograde');
      const dt = 1 / 60;

      for (let i = 0; i < 180; i++) {
        ship.update(dt);
      }

      expect(ship.angle).toBeCloseTo(Math.PI / 2, 1);
      expect(Math.abs(ship.omega)).toBeLessThan(0.05);
    });

    it('aligns to retrograde velocity heading', () => {
      // Ship moving in +X direction (heading = 0; retrograde = PI)
      const ship = new RigidBody('corvette', { vx: 80, vy: 0, angle: 0 });
      ship.setAutoOrientMode('retrograde');
      const dt = 1 / 60;

      for (let i = 0; i < 180; i++) {
        ship.update(dt);
        expect(Math.abs(ship.omega)).toBeLessThanOrEqual(2.1 + 1e-3);
      }

      expect(Math.abs(Math.abs(ship.angle) - Math.PI)).toBeLessThan(0.15);
      expect(Math.abs(ship.omega)).toBeLessThan(0.05);
    });

    it('caps instantaneous auto-orient slew rate at <= 2.1 rad/s (yaw) and <= 1.8 rad/s (pitch) over large orientation errors', () => {
      // Large yaw error (facing 0, target enemy at -X, error ~ 180 deg)
      // Large pitch error (facing pitch 0, target enemy pitched up)
      const ship = new RigidBody('corvette', { x: 0, y: 0, z: 0, angle: 0, pitch: 0 });
      ship.setAutoOrientMode('target');
      const dt = 1 / 60;
      // Enemy at (-1000, 0, 800) -> requires large 180° yaw slew and ~38.6° pitch slew
      const navContext = { enemyPos: { x: -1000, y: 0, z: 800 }, enemyKnown: true };

      let maxObservedYawRate = 0;
      let maxObservedPitchRate = 0;

      for (let i = 0; i < 240; i++) {
        ship.update(dt, 1, 1, 1, navContext);
        const absYaw = Math.abs(ship.omega);
        const absPitch = Math.abs(ship.pitchOmega);
        if (absYaw > maxObservedYawRate) maxObservedYawRate = absYaw;
        if (absPitch > maxObservedPitchRate) maxObservedPitchRate = absPitch;

        // Instantaneous rate caps must hold on every single tick
        // Yaw cap: 3.5 * SHIP_PACING_SCALE = 3.5 * 0.6 = 2.1 rad/s
        // Pitch cap: 3.0 * SHIP_PACING_SCALE = 3.0 * 0.6 = 1.8 rad/s
        expect(absYaw).toBeLessThanOrEqual(2.1 + 1e-3);
        expect(absPitch).toBeLessThanOrEqual(1.8 + 1e-3);
      }

      expect(maxObservedYawRate).toBeGreaterThan(0.5);
      expect(maxObservedPitchRate).toBeGreaterThan(0.5);
      expect(maxObservedYawRate).toBeLessThanOrEqual(2.1 + 1e-3);
      expect(maxObservedPitchRate).toBeLessThanOrEqual(1.8 + 1e-3);
    });

    it('aligns to target enemy position when enemy is known', () => {
      // Ship at (0, 0), enemy at (0, 600) -> target angle = PI / 2
      const ship = new RigidBody('corvette', { x: 0, y: 0, angle: 0 });
      ship.setAutoOrientMode('target');
      const dt = 1 / 60;
      const navContext = { enemyPos: { x: 0, y: 600 }, enemyKnown: true };

      for (let i = 0; i < 180; i++) {
        ship.update(dt, 1, 1, 1, navContext);
      }

      expect(ship.angle).toBeCloseTo(Math.PI / 2, 1);
      expect(Math.abs(ship.omega)).toBeLessThan(0.05);
    });

    it('aligns to anti_target away from enemy position', () => {
      // Ship at (0, 0), enemy at (600, 0) -> vector away is (-600, 0), angle = PI
      const ship = new RigidBody('corvette', { x: 0, y: 0, angle: 0 });
      ship.setAutoOrientMode('anti_target');
      const dt = 1 / 60;
      const navContext = { enemyPos: { x: 600, y: 0 }, enemyKnown: true };

      for (let i = 0; i < 180; i++) {
        ship.update(dt, 1, 1, 1, navContext);
      }

      expect(Math.abs(Math.abs(ship.angle) - Math.PI)).toBeLessThan(0.15);
      expect(Math.abs(ship.omega)).toBeLessThan(0.05);
    });

    it('masks target orientation when in nebula (enemyKnown: false)', () => {
      const ship = new RigidBody('corvette', { x: 0, y: 0, angle: 0, omega: 1.0 });
      ship.setAutoOrientMode('target');
      const navContext = { enemyPos: { x: 0, y: 600 }, enemyKnown: false };

      expect(ship.resolveAutoOrientAngle(navContext)).toBeNull();

      // Because resolveAutoOrientAngle returns null, SAS dampens angular rate
      for (let i = 0; i < 120; i++) {
        ship.update(1 / 60, 1, 1, 1, navContext);
      }
      expect(Math.abs(ship.omega)).toBeLessThan(0.05);
    });

    it('cancels auto-orientation when manual turn is commanded', () => {
      const ship = new RigidBody('corvette');
      ship.setAutoOrientMode('prograde');
      expect(ship.autoOrientMode).toBe('prograde');

      ship.commandPilot({ turn: 0.5 });
      expect(ship.autoOrientMode).toBeNull();
    });

    it('struggles to orient (reduced torque, lateral drift, and braking overshoot) when RCS jets are broken or damaged', () => {
      const dt = 1 / 60;
      const navContext = { enemyPos: { x: 0, y: 600 }, enemyKnown: true }; // Target = +PI/2

      // 1. Healthy ship vs ship with broken bowPort (only sternStarboard fires for +torque)
      const healthyShip = new RigidBody('corvette', { x: 0, y: 0, angle: 0 });
      const damagedTurnShip = new RigidBody('corvette', { x: 0, y: 0, angle: 0 });
      damagedTurnShip.thrusters.bowPort.health = 0; // Broken bowPort!

      healthyShip.setAutoOrientMode('target');
      damagedTurnShip.setAutoOrientMode('target');

      healthyShip.update(dt, 1, 1, 1, navContext);
      damagedTurnShip.update(dt, 1, 1, 1, navContext);

      // With bowPort broken, damagedTurnShip achieves only half the angular acceleration AND drifts sideways!
      expect(damagedTurnShip.omega).toBeCloseTo(healthyShip.omega * 0.5, 4);
      expect(Math.abs(healthyShip.vel.y)).toBeLessThan(1e-6); // Balanced couple -> zero lateral drift
      expect(Math.abs(damagedTurnShip.vel.y)).toBeGreaterThan(0.1); // Unbalanced single jet -> lateral drift!

      // 2. When both braking jets (bowStarboard & sternPort) are broken, the ship cannot arrest its turn and overshoots wildly!
      const brokenBrakeShip = new RigidBody('corvette', { x: 0, y: 0, angle: 0 });
      brokenBrakeShip.thrusters.bowStarboard.health = 0;
      brokenBrakeShip.thrusters.sternPort.health = 0;
      brokenBrakeShip.setAutoOrientMode('target');

      for (let i = 0; i < 60; i++) {
        brokenBrakeShip.update(dt, 1, 1, 1, navContext);
      }
      // Because it cannot fire negative-torque braking jets, it still has high positive omega and overshoots PI/2!
      expect(brokenBrakeShip.omega).toBeGreaterThan(1.0);
      expect(brokenBrakeShip.angle).toBeGreaterThan(Math.PI / 2 + 0.1);

      // 3. When both turning jets (bowPort & sternStarboard) are broken, it cannot initiate positive turn at all
      const deadTurnShip = new RigidBody('corvette', { x: 0, y: 0, angle: 0 });
      deadTurnShip.thrusters.bowPort.health = 0;
      deadTurnShip.thrusters.sternStarboard.health = 0;
      deadTurnShip.setAutoOrientMode('target');
      deadTurnShip.update(dt, 1, 1, 1, navContext);
      expect(deadTurnShip.omega).toBe(0);
    });
  });

  describe('Drydock Helm Modules', () => {
    it('overdrive_rcs increases RCS thrust and torque by +35%', () => {
      const normalShip = new RigidBody('corvette', { modules: { helm: 'none' }, sasActive: false });
      const overdriveShip = new RigidBody('corvette', { modules: { helm: 'overdrive_rcs' }, sasActive: false });
      const dt = 1 / 60;

      normalShip.fireThruster('bowPort', 1.0);
      overdriveShip.fireThruster('bowPort', 1.0);

      normalShip.update(dt);
      overdriveShip.update(dt);

      expect(overdriveShip.omega / normalShip.omega).toBeCloseTo(1.35, 3);
    });

    it('reaction_wheel provides emergency torque when all RCS thrusters are unpowered/destroyed', () => {
      const ship = new RigidBody('corvette', { modules: { helm: 'reaction_wheel' }, sasActive: false });
      // Unpower RCS
      ship.commandPilot({ turn: 1.0 });
      const dt = 1 / 60;

      // Update with rcsPowered = 0
      ship.update(dt, 0, 1, 0);

      // Reaction wheel generates emergency torque: 0.25 * (0.8 * L * F_rcs) = 0.2 * L * F_rcs
      expect(ship.omega).toBeGreaterThan(0);
      const expectedTau = 0.25 * (0.8 * ship.length * ship.rcsThrust);
      const expectedAlpha = expectedTau / ship.inertia;
      expect(ship.omega).toBeCloseTo(expectedAlpha * dt, 4);
    });
  });

  describe('Effective Quadrant Mapping with 180° Roll', () => {
    it('correctly maps 4 quadrants when normal (rollState = 0)', () => {
      const ship = new RigidBody('corvette', { angle: 0 }); // Facing East (+X)
      expect(ship.getEffectiveQuadrant(0)).toBe('fore');
      expect(ship.getEffectiveQuadrant(Math.PI / 2)).toBe('starboard');
      expect(ship.getEffectiveQuadrant(Math.PI)).toBe('aft');
      expect(ship.getEffectiveQuadrant(-Math.PI / 2)).toBe('port');
    });

    it('swaps Port and Starboard in world space when inverted (rollState = 1)', () => {
      const ship = new RigidBody('corvette', { angle: 0, rollState: 1 });
      expect(ship.getEffectiveQuadrant(0)).toBe('fore');
      expect(ship.getEffectiveQuadrant(Math.PI / 2)).toBe('port'); // Inverted!
      expect(ship.getEffectiveQuadrant(Math.PI)).toBe('aft');
      expect(ship.getEffectiveQuadrant(-Math.PI / 2)).toBe('starboard'); // Inverted!
    });

    it('derives rollState dynamically from physical rollAngle crossing +/-90 degrees', () => {
      const ship = new RigidBody('corvette', { angle: 0, rollAngle: 0 });
      expect(ship.rollState).toBe(0);
      expect(ship.getEffectiveQuadrant(Math.PI / 2)).toBe('starboard');

      // Roll to +120° (past +90°)
      ship.rollAngle = (2 * Math.PI) / 3;
      expect(ship.rollState).toBe(1);
      expect(ship.getEffectiveQuadrant(Math.PI / 2)).toBe('port');

      // Roll to -120° (past -90°)
      ship.rollAngle = -(2 * Math.PI) / 3;
      expect(ship.rollState).toBe(1);
      expect(ship.getEffectiveQuadrant(Math.PI / 2)).toBe('port');

      // Roll back upright to 45° (< 90°)
      ship.rollAngle = Math.PI / 4;
      expect(ship.rollState).toBe(0);
      expect(ship.getEffectiveQuadrant(Math.PI / 2)).toBe('starboard');
    });

    it('scales thrust and torque continuously with numeric power inputs (0.8 RCS, 0.5 Main Drive)', () => {
      const fullShip = new RigidBody('corvette', { sasActive: false });
      const scaledShip = new RigidBody('corvette', { sasActive: false });
      const dt = 1 / 60;

      fullShip.commandPilot({ forward: 1.0, turn: 1.0 });
      scaledShip.commandPilot({ forward: 1.0, turn: 1.0 });

      // fullShip gets power = 1.0, scaledShip gets rcsPower = 0.8, mainDrivePower = 0.5
      fullShip.update(dt, 1.0, 1.0, 1.0);
      scaledShip.update(dt, 0.8, 0.5, 0.8);

      // Linear acceleration scales with main drive power (0.5x)
      expect(scaledShip.vel.x / fullShip.vel.x).toBeCloseTo(0.5, 3);

      // Cooperated angular acceleration reflects gimbal + topped-up RCS scaling to rcsPower (0.8x)
      expect(scaledShip.omega / fullShip.omega).toBeCloseTo(0.8, 2);

      // Pure RCS without forward thrust (forward: 0) scales purely with RCS power (0.8x)
      const rcsFull = new RigidBody('corvette', { sasActive: false });
      const rcsScaled = new RigidBody('corvette', { sasActive: false });
      rcsFull.commandPilot({ forward: 0, turn: 1.0 });
      rcsScaled.commandPilot({ forward: 0, turn: 1.0 });
      rcsFull.update(dt, 1.0, 1.0, 1.0);
      rcsScaled.update(dt, 0.8, 0.5, 0.8);
      expect(rcsScaled.omega / rcsFull.omega).toBeCloseTo(0.8, 3);
    });
  });

  describe('3D Pitch Dynamics, RCS Couplers & Attitude Control', () => {
    it('initializes pitch properties and 3D position/velocity specs', () => {
      const ship = new RigidBody('corvette', { z: 120, vz: -15, pitch: 0.2, pitchOmega: 0.1 });
      expect(ship.pos.z).toBe(120);
      expect(ship.vel.z).toBe(-15);
      expect(ship.pitch).toBe(0.2);
      expect(ship.pitchOmega).toBe(0.1);
      expect(ship.pitchInertia).toBeCloseTo(CORVETTE_SCALE * ((1 / 12) * 1000 * (40 * 40 + 12 * 12)), 1);
      expect(ship.thrusters.bowDorsal).toBeDefined();
      expect(ship.thrusters.bowVentral).toBeDefined();
      expect(ship.thrusters.sternDorsal).toBeDefined();
      expect(ship.thrusters.sternVentral).toBeDefined();
    });

    it('commandPilot({ pitch: 1.0 }) fires bowVentral and sternDorsal to produce positive pitch torque (nose up)', () => {
      const ship = new RigidBody('corvette', { sasActive: false });
      ship.commandPilot({ pitch: 1.0 });

      expect(ship.thrusters.bowVentral.throttle).toBe(1.0);
      expect(ship.thrusters.sternDorsal.throttle).toBe(1.0);
      expect(ship.thrusters.bowDorsal.throttle).toBe(0);
      expect(ship.thrusters.sternVentral.throttle).toBe(0);
      expect(ship.manualPitchCommanded).toBe(true);

      const dt = 1 / 60;
      ship.update(dt);

      expect(ship.thrusters.bowVentral.isFiring).toBe(true);
      expect(ship.thrusters.sternDorsal.isFiring).toBe(true);
      expect(ship.pitchOmega).toBeGreaterThan(0);
      // Balanced couple produces zero net linear z acceleration
      expect(ship.vel.z).toBeCloseTo(0, 6);
    });

    it('commandPilot({ pitch: -1.0 }) fires bowDorsal and sternVentral to produce negative pitch torque (nose down)', () => {
      const ship = new RigidBody('corvette', { sasActive: false });
      ship.commandPilot({ pitch: -1.0 });

      expect(ship.thrusters.bowDorsal.throttle).toBe(1.0);
      expect(ship.thrusters.sternVentral.throttle).toBe(1.0);
      expect(ship.thrusters.bowVentral.throttle).toBe(0);
      expect(ship.thrusters.sternDorsal.throttle).toBe(0);
      expect(ship.manualPitchCommanded).toBe(true);

      const dt = 1 / 60;
      ship.update(dt);

      expect(ship.thrusters.bowDorsal.isFiring).toBe(true);
      expect(ship.thrusters.sternVentral.isFiring).toBe(true);
      expect(ship.pitchOmega).toBeLessThan(0);
      expect(ship.vel.z).toBeCloseTo(0, 6);
    });

    it('accelerates in 3D along forward vector (cosA*cosP, sinA*cosP, sinP) under main drive', () => {
      const pitch = Math.PI / 6; // 30 degrees
      const angle = 0;           // East (+X)
      const ship = new RigidBody('corvette', { angle, pitch, sasActive: false });
      ship.setMainDriveThrottle(1.0);

      const dt = 1 / 60;
      ship.update(dt);

      // Linear acceleration a = F / m = 150,000 / 1000 = 150 m/s^2
      // ax = 150 * cos(0) * cos(30) = 150 * sqrt(3)/2 approx 129.904
      // az = 150 * sin(30) = 75
      // ay = 0
      const expectedAx = 150 * Math.cos(angle) * Math.cos(pitch);
      const expectedAz = 150 * Math.sin(pitch);
      expect(ship.vel.x).toBeCloseTo(expectedAx * dt, 4);
      expect(ship.vel.y).toBeCloseTo(0, 4);
      expect(ship.vel.z).toBeCloseTo(expectedAz * dt, 4);
    });

    it('clamps pitch strictly within [-MAX_PITCH_RAD, +MAX_PITCH_RAD] and zeroes pitchOmega upon hitting limit', () => {
      const ship = new RigidBody('corvette', { pitch: MAX_PITCH_RAD - 0.01, sasActive: false });
      ship.commandPilot({ pitch: 1.0 });
      const dt = 1 / 60;

      // Accelerate pitch upwards across the clamp threshold
      for (let i = 0; i < 20; i++) {
        ship.update(dt);
      }

      expect(ship.pitch).toBeCloseTo(MAX_PITCH_RAD, 6);
      expect(ship.pitchOmega).toBe(0);
      expect(ship.sasPitchPid.integralError).toBe(0);

      // Now pitch downwards across negative clamp threshold
      ship.pitch = -MAX_PITCH_RAD + 0.01;
      ship.commandPilot({ pitch: -1.0 });
      for (let i = 0; i < 20; i++) {
        ship.update(dt);
      }

      expect(ship.pitch).toBeCloseTo(-MAX_PITCH_RAD, 6);
      expect(ship.pitchOmega).toBe(0);
      expect(ship.sasPitchPid.integralError).toBe(0);
    });

    it('Pitch SAS damps pitchOmega to near zero within 2 seconds when powered', () => {
      const ship = new RigidBody('corvette', { pitchOmega: 1.5, sasActive: true });
      const dt = 1 / 60;

      for (let i = 0; i < 120; i++) {
        ship.update(dt, 1, 1, 1);
      }

      expect(Math.abs(ship.pitchOmega)).toBeLessThan(0.05);
    });

    it('maps 3D hit vectors correctly to effective quadrants and accounts for pitch/roll', () => {
      const ship = new RigidBody('corvette', { angle: 0, pitch: 0, rollAngle: 0 });

      // Fore / Aft / Starboard / Port in 3D direction vectors
      expect(ship.getEffectiveQuadrant({ x: 1, y: 0, z: 0 })).toBe('fore');
      expect(ship.getEffectiveQuadrant({ x: -1, y: 0, z: 0 })).toBe('aft');
      expect(ship.getEffectiveQuadrant({ x: 0, y: 1, z: 0 })).toBe('starboard');
      expect(ship.getEffectiveQuadrant({ x: 0, y: -1, z: 0 })).toBe('port');

      // Hits with vertical inclination (e.g. 20 degrees above horizontal forward)
      expect(ship.getEffectiveQuadrant({ x: Math.cos(0.3), y: 0, z: Math.sin(0.3) })).toBe('fore');

      // Swap port/starboard when rolled 180°
      ship.rollAngle = Math.PI;
      expect(ship.getEffectiveQuadrant({ x: 0, y: 1, z: 0 })).toBe('port');
      expect(ship.getEffectiveQuadrant({ x: 0, y: -1, z: 0 })).toBe('starboard');
    });

    it('resolves 3D target pitch angle for prograde, retrograde, and enemy target modes', () => {
      // Prograde pitch
      const ship = new RigidBody('corvette', { vx: 100, vy: 0, vz: 100 });
      ship.setAutoOrientMode('prograde');
      // Velocity vector at 45 degrees up in XZ plane
      expect(ship.resolveAutoOrientPitch()).toBeCloseTo(Math.PI / 4, 4);

      // Retrograde pitch
      ship.setAutoOrientMode('retrograde');
      expect(ship.resolveAutoOrientPitch()).toBeCloseTo(-Math.PI / 4, 4);

      // Target mode with 3D enemy coordinates
      ship.pos = { x: 0, y: 0, z: 0 };
      ship.setAutoOrientMode('target');
      const navContext = {
        enemyKnown: true,
        enemyPos: { x: 300, y: 0, z: 300 }, // dx = 300, dy = 0, dz = 300 -> 45 deg
      };
      expect(ship.resolveAutoOrientPitch(navContext)).toBeCloseTo(Math.PI / 4, 4);
    });
  });

  describe('Phase 12: Engine Gimbal Vectoring, Thermal Overheat & RCS Cooperation', () => {
    it('produces zero gimbal yaw, zero gimbal pitch, and zero gimbal torque when forward thrust is zero', () => {
      const ship = new RigidBody('frigate', { sasActive: false });
      ship.commandPilot({ forward: 0, turn: 1.0, pitch: 1.0 });
      ship.update(1 / 60, 1, 1, 1);

      expect(ship.mainDrive.isFiring).toBe(false);
      expect(ship.mainDrive.gimbalYaw).toBe(0);
      expect(ship.mainDrive.gimbalPitch).toBe(0);
    });

    it('deflects gimbal up to MAX_GIMBAL_RAD (20°) under thrust and scales torque proportionally with thrust', () => {
      const dt = 1 / 60;
      const shipFull = new RigidBody('frigate', { sasActive: false });
      const shipHalf = new RigidBody('frigate', { sasActive: false });

      shipFull.commandPilot({ forward: 1.0, turn: 1.0, pitch: 1.0 });
      shipHalf.commandPilot({ forward: 0.5, turn: 1.0, pitch: 1.0 });

      // Disable RCS so only engine gimbal torque acts on the hull
      shipFull.update(dt, 0, 1, 0);
      shipHalf.update(dt, 0, 1, 0);

      // Deflection clamped to MAX_GIMBAL_RAD (20°)
      expect(shipFull.mainDrive.gimbalYaw).toBeCloseTo(MAX_GIMBAL_RAD, 5);
      expect(shipFull.mainDrive.gimbalPitch).toBeCloseTo(MAX_GIMBAL_RAD, 5);
      expect(shipHalf.mainDrive.gimbalYaw).toBeCloseTo(MAX_GIMBAL_RAD, 5);
      expect(shipHalf.mainDrive.gimbalPitch).toBeCloseTo(MAX_GIMBAL_RAD, 5);

      // Gimbal torque and angular acceleration scale with main drive thrust (F_main ~ throttle)
      expect(shipHalf.omega / shipFull.omega).toBeCloseTo(0.5, 3);
      expect(shipHalf.pitchOmega / shipFull.pitchOmega).toBeCloseTo(0.5, 3);
      expect(shipHalf.vel.x / shipFull.vel.x).toBeCloseTo(0.5, 3);
    });

    it('enables gimbal-only yaw and pitch steering when rcs_thrusters is completely unpowered/offline', () => {
      const ship = new RigidBody('corvette', { sasActive: false });
      ship.commandPilot({ forward: 1.0, turn: -1.0, pitch: 1.0 });

      // RCS powered = 0, SAS powered = 0, Main Drive powered = 1
      ship.update(1 / 60, 0, 1, 0);

      // RCS thrusters do not fire
      for (const t of Object.values(ship.thrusters)) {
        expect(t.isFiring).toBe(false);
      }

      // Gimbal steers negative yaw (CCW/port) and positive pitch (nose up) at Corvette's 25° maxGimbalRad
      expect(ship.maxGimbalRad).toBeCloseTo(MAX_GIMBAL_RAD * 1.25, 6);
      expect(ship.mainDrive.gimbalYaw).toBeCloseTo(-ship.maxGimbalRad, 5);
      expect(ship.mainDrive.gimbalPitch).toBeCloseTo(ship.maxGimbalRad, 5);
      expect(ship.omega).toBeLessThan(0);
      expect(ship.pitchOmega).toBeGreaterThan(0);
      expect(ship.vel.x).toBeGreaterThan(0);
    });

    it('cooperates cleanly between RCS and Gimbal without duplicate fighting or excessive overshooting', () => {
      const dt = 1 / 60;
      // Under SAS stabilization with main drive active, gimbal torque is deducted from desired torque (tauRemaining = tauDesired - tauGimbalYaw)
      const shipSasWithMain = new RigidBody('corvette', { omega: 1.0, sasActive: true });
      const shipSasNoMain = new RigidBody('corvette', { omega: 1.0, sasActive: true });

      shipSasWithMain.commandPilot({ forward: 1.0 });
      shipSasNoMain.commandPilot({ forward: 0 });

      shipSasWithMain.update(dt, 1, 1, 1);
      shipSasNoMain.update(dt, 1, 1, 1);

      // Gimbal deflects to counter-rotate
      expect(shipSasWithMain.mainDrive.gimbalYaw).toBeLessThan(0);

      // Because gimbal produces counter-torque, RCS thrusters need less throttle to achieve stabilization
      expect(shipSasWithMain.thrusters.bowStarboard.throttle).toBeLessThan(shipSasNoMain.thrusters.bowStarboard.throttle);

      // Manual turn under thrust combines both RCS and gimbal torque cleanly
      const shipManual = new RigidBody('corvette', { sasActive: false });
      shipManual.commandPilot({ forward: 1.0, turn: 1.0 });
      shipManual.update(dt, 1, 1, 1);
      expect(shipManual.maxGimbalRad).toBeCloseTo(MAX_GIMBAL_RAD * 1.25, 6);
      expect(shipManual.mainDrive.gimbalYaw).toBeCloseTo(shipManual.maxGimbalRad, 5);
      expect(shipManual.thrusters.bowPort.isFiring).toBe(true);
      expect(shipManual.omega).toBeGreaterThan(0);
    });

    it('degrades subsystem performance to 0.30x on thermal overheat without coolant and recovers after cooling below 75 heat', () => {
      const ship = new RigidBody('corvette', { sasActive: false });
      const dt = 0.1;
      const zeroCoolantCtx = {
        coolantMap: {
          main_drive: 0,
          rcs_thrusters: 0,
          sas_computer: 0,
        },
      };

      // Baseline nominal thrust
      ship.commandPilot({ forward: 1.0 });
      ship.update(dt, 1, 1, 1);
      const nominalDv = ship.vel.x;

      // Reset velocity and run with zero coolant until overheated (heat >= 100)
      ship.vel.x = 0;
      for (let step = 0; step < 60; step++) {
        ship.commandPilot({ forward: 1.0 });
        ship.update(dt, 1, 1, 1, zeroCoolantCtx);
      }

      expect(ship.mainDrive.heat).toBe(100);
      expect(ship.mainDrive.overheated).toBe(true);

      // In overheated state, continues thrusting at reduced 0.30x output (not locked to 0)
      ship.vel.x = 0;
      const prevVx = ship.vel.x;
      ship.update(dt, 1, 1, 1, zeroCoolantCtx);
      const overheatedDv = ship.vel.x - prevVx;
      expect(overheatedDv / nominalDv).toBeCloseTo(0.30, 2);

      // Restore full coolant flow with zero throttle to cool down
      ship.commandPilot({ forward: 0 });
      const fullCoolantCtx = {
        coolantMap: {
          main_drive: 1.0,
          rcs_thrusters: 1.0,
          sas_computer: 1.0,
        },
      };

      for (let step = 0; step < 25; step++) {
        ship.update(dt, 1, 1, 1, fullCoolantCtx);
      }

      expect(ship.mainDrive.heat).toBeLessThanOrEqual(75);
      expect(ship.mainDrive.overheated).toBe(false);
    });
  });

  describe('Phase 13 Slice 2 — 120% Power & Coolant Consumer Unclamping', () => {
    it('scales thrust and torque cleanly to 1.2x with 1.2 RCS and Main Drive power', () => {
      const baseShip = new RigidBody('corvette', { sasActive: false });
      const boostedShip = new RigidBody('corvette', { sasActive: false });
      const dt = 1 / 60;

      // Pure forward main drive acceleration at 1.0 vs 1.2
      baseShip.commandPilot({ forward: 1.0, turn: 0 });
      boostedShip.commandPilot({ forward: 1.0, turn: 0 });
      baseShip.update(dt, 1.0, 1.0, 1.0);
      boostedShip.update(dt, 1.0, 1.2, 1.0);
      expect(boostedShip.vel.x / baseShip.vel.x).toBeCloseTo(1.2, 3);

      // Pure RCS yaw torque at 1.0 vs 1.2
      const rcsBase = new RigidBody('corvette', { sasActive: false });
      const rcsBoosted = new RigidBody('corvette', { sasActive: false });
      rcsBase.commandPilot({ forward: 0, turn: 1.0 });
      rcsBoosted.commandPilot({ forward: 0, turn: 1.0 });
      rcsBase.update(dt, 1.0, 1.0, 1.0);
      rcsBoosted.update(dt, 1.2, 1.0, 1.0);
      expect(rcsBoosted.omega / rcsBase.omega).toBeCloseTo(1.2, 3);

      // Pure RCS pitch torque at 1.0 vs 1.2
      const pitchBase = new RigidBody('corvette', { sasActive: false });
      const pitchBoosted = new RigidBody('corvette', { sasActive: false });
      pitchBase.commandPilot({ forward: 0, pitch: 1.0 });
      pitchBoosted.commandPilot({ forward: 0, pitch: 1.0 });
      pitchBase.update(dt, 1.0, 1.0, 1.0);
      pitchBoosted.update(dt, 1.2, 1.0, 1.0);
      expect(pitchBoosted.pitchOmega / pitchBase.pitchOmega).toBeCloseTo(1.2, 3);
    });

    it('verifies sasPower = 1.2 produces stronger SAS PID damping and auto-orient torque than sasPower = 1.0', () => {
      const dt = 1 / 60;

      // 1. SAS yaw damping: initial omega = 0.05 (unsaturated throttle)
      const shipSas1 = new RigidBody('corvette', { omega: 0.05, sasActive: true });
      const shipSas12 = new RigidBody('corvette', { omega: 0.05, sasActive: true });
      shipSas1.update(dt, 1.2, 1.0, 1.0); // rcs=1.2, sas=1.0
      shipSas12.update(dt, 1.2, 1.0, 1.2); // rcs=1.2, sas=1.2

      const dOmega1 = 0.05 - shipSas1.omega;
      const dOmega12 = 0.05 - shipSas12.omega;
      expect(dOmega12 / dOmega1).toBeCloseTo(1.2, 3);
      expect(Math.abs(shipSas12.omega)).toBeLessThan(Math.abs(shipSas1.omega));

      // 2. SAS pitch damping: initial pitchOmega = 0.05
      const pitchSas1 = new RigidBody('corvette', { pitchOmega: 0.05, sasActive: true });
      const pitchSas12 = new RigidBody('corvette', { pitchOmega: 0.05, sasActive: true });
      pitchSas1.update(dt, 1.2, 1.0, 1.0);
      pitchSas12.update(dt, 1.2, 1.0, 1.2);

      const dPitchOmega1 = 0.05 - pitchSas1.pitchOmega;
      const dPitchOmega12 = 0.05 - pitchSas12.pitchOmega;
      expect(dPitchOmega12 / dPitchOmega1).toBeCloseTo(1.2, 3);

      // 3. Auto-orient mode: target mode toward enemy with small angle error (< 0.12)
      const navCtx = {
        enemyPos: { x: 500, y: 10, z: 0 },
        enemyKnown: true,
      };
      const autoOrient1 = new RigidBody('corvette', { angle: 0, sasActive: true, autoOrientMode: 'target' });
      const autoOrient12 = new RigidBody('corvette', { angle: 0, sasActive: true, autoOrientMode: 'target' });
      autoOrient1.update(dt, 1.2, 1.0, 1.0, navCtx);
      autoOrient12.update(dt, 1.2, 1.0, 1.2, navCtx);

      expect(autoOrient12.omega / autoOrient1.omega).toBeCloseTo(1.2, 3);
    });
  });
});


describe('Turn and Burn', () => {
  const dt = 1 / 60;

  it('flips retrograde, burns, and self-cancels once velocity is zero', () => {
    const ship = new RigidBody('frigate');
    ship.vel.x = 60;
    ship.angle = 0;
    expect(ship.startTurnAndBurn()).toBe(true);
    expect(ship.turnAndBurn).toBe(true);
    expect(ship.autoOrientMode).toBe('retrograde');

    let burned = false;
    for (let i = 0; i < 60 * 120 && ship.turnAndBurn; i++) {
      ship.commandPilot({ forward: 0, strafe: 0, turn: 0, roll: 0, pitch: 0 });
      if (ship.mainDrive.throttle > 0) burned = true;
      ship.update(dt, 1, 1, 1, null);
    }
    expect(burned).toBe(true);
    expect(ship.turnAndBurn).toBe(false);
    expect(Math.hypot(ship.vel.x, ship.vel.y, ship.vel.z || 0)).toBeLessThan(5);
  });

  it('does not engage when already stationary', () => {
    const ship = new RigidBody('corvette');
    expect(ship.startTurnAndBurn()).toBe(false);
    expect(ship.turnAndBurn).toBe(false);
  });

  it('is cancelled by steering, thrust, strafe, roll, or rcsForward input', () => {
    for (const input of [{ turn: 1 }, { pitch: -1 }, { forward: 0.5 }, { strafe: 1 }, { roll: 1 }, { rcsForward: 1 }, { rcsForward: -1 }]) {
      const ship = new RigidBody('frigate');
      ship.vel.x = 60;
      ship.startTurnAndBurn();
      ship.commandPilot({ forward: 0, strafe: 0, turn: 0, roll: 0, pitch: 0, ...input });
      expect(ship.turnAndBurn).toBe(false);
    }
  });

  it('is cancelled when another auto-orient mode is selected', () => {
    const ship = new RigidBody('frigate');
    ship.vel.x = 60;
    ship.startTurnAndBurn();
    ship.setAutoOrientMode('prograde');
    expect(ship.turnAndBurn).toBe(false);
  });
});

describe('RCS Longitudinal Translation (Decoupled KeyW / KeyS)', () => {
  const dt = 1 / 60;

  it('moves the ship forward (vel.x > 0) via RCS only when rcsForward = 1.0', () => {
    const ship = new RigidBody('corvette', { angle: 0 });
    ship.commandPilot({ rcsForward: 1.0 });

    expect(ship.rcsForward).toBe(1.0);
    expect(ship.manualRcsForwardCommanded).toBe(true);

    ship.update(dt, 1.0, 1.0, 1.0);

    expect(ship.vel.x).toBeGreaterThan(0);
    expect(ship.mainDrive.throttle).toBe(0);
    expect(ship.mainDrive.isFiring).toBe(false);
  });

  it('moves the ship backward (vel.x < 0) via front RCS jets only when rcsForward = -1.0', () => {
    const ship = new RigidBody('corvette', { angle: 0 });
    ship.commandPilot({ rcsForward: -1.0 });

    expect(ship.rcsForward).toBe(-1.0);
    expect(ship.manualRcsForwardCommanded).toBe(true);

    ship.update(dt, 1.0, 1.0, 1.0);

    expect(ship.vel.x).toBeLessThan(0);
    expect(ship.mainDrive.throttle).toBe(0);
    expect(ship.mainDrive.isFiring).toBe(false);
    expect(ship.thrusters.bowPort.isFiring).toBe(true);
    expect(ship.thrusters.bowStarboard.isFiring).toBe(true);
    expect(ship.thrusters.bowPort.throttle).toBeCloseTo(1.0, 4);
    expect(ship.thrusters.bowStarboard.throttle).toBeCloseTo(1.0, 4);
    expect(ship.thrusters.sternPort.isFiring).toBe(false);
    expect(ship.thrusters.sternStarboard.isFiring).toBe(false);
  });

  it('produces zero backward thrust when front RCS jets are destroyed even if stern jets are intact, and keeps turn+reverse clean across ticks', () => {
    const brokenFront = new RigidBody('corvette', { angle: 0, sasActive: false });
    brokenFront.thrusters.bowPort.health = 0;
    brokenFront.thrusters.bowStarboard.health = 0;
    brokenFront.commandPilot({ rcsForward: -1.0 });
    brokenFront.update(dt, 1.0, 1.0, 1.0);
    expect(brokenFront.vel.x).toBe(0);
    expect(brokenFront.thrusters.bowPort.isFiring).toBe(false);
    expect(brokenFront.thrusters.bowStarboard.isFiring).toBe(false);

    const brokenStern = new RigidBody('corvette', { angle: 0, sasActive: false });
    brokenStern.thrusters.sternPort.health = 0;
    brokenStern.thrusters.sternStarboard.health = 0;
    brokenStern.commandPilot({ rcsForward: -1.0 });
    brokenStern.update(dt, 1.0, 1.0, 1.0);
    expect(brokenStern.vel.x).toBeLessThan(0);
    expect(brokenStern.thrusters.bowPort.isFiring).toBe(true);
    expect(brokenStern.thrusters.bowStarboard.isFiring).toBe(true);

    // Combining turn + reverse across multiple update() ticks must not leak bowStarboard firing into unwanted positive yaw
    const combo = new RigidBody('corvette', { angle: 0, sasActive: false });
    combo.commandPilot({ turn: 1.0, rcsForward: -1.0 });
    combo.update(dt, 1.0, 1.0, 1.0);
    const omegaAfterTick1 = combo.omega;
    expect(omegaAfterTick1).toBeGreaterThan(0);
    combo.update(dt, 1.0, 1.0, 1.0);
    expect(combo.omega - omegaAfterTick1).toBeCloseTo(omegaAfterTick1, 4);
  });

  it('works when mainDrivePowered = 0 and rcsPowered = 1', () => {
    const ship = new RigidBody('corvette', { angle: 0 });
    ship.commandPilot({ rcsForward: 1.0 });

    // mainDrivePowered = 0, rcsPowered = 1
    ship.update(dt, 1.0, 0.0, 1.0);

    expect(ship.vel.x).toBeGreaterThan(0);
    expect(ship.mainDrive.isFiring).toBe(false);
  });

  it('produces zero thrust when rcsPowered = 0', () => {
    const ship = new RigidBody('corvette', { angle: 0 });
    ship.commandPilot({ rcsForward: 1.0 });

    // rcsPowered = 0, mainDrivePowered = 1
    ship.update(dt, 0.0, 1.0, 1.0);

    expect(ship.vel.x).toBe(0);
    expect(ship.mainDrive.isFiring).toBe(false);
  });

  it('cancels active turnAndBurn when rcsForward is commanded', () => {
    const ship = new RigidBody('frigate');
    ship.vel.x = 50;
    expect(ship.startTurnAndBurn()).toBe(true);
    expect(ship.turnAndBurn).toBe(true);

    ship.commandPilot({ rcsForward: 1.0 });
    expect(ship.turnAndBurn).toBe(false);
  });

  describe('Slice 1: Body-Frame Angular Kinematics, Governors & SAS Windup Fix', () => {
    it('produces negative world omega when commanding turn: 1.0 while inverted (rollAngle = Math.PI)', () => {
      const ship = new RigidBody('corvette', { rollAngle: Math.PI, sasActive: false });
      ship.commandPilot({ turn: 1.0 });
      ship.update(1 / 60);

      // Inverted pilot: turn: 1.0 applies positive body torque, mapping to negative world omega
      expect(ship.omega).toBeLessThan(0);
    });

    it('produces negative world pitchOmega when commanding pitch: 1.0 while inverted (rollAngle = Math.PI)', () => {
      const ship = new RigidBody('corvette', { rollAngle: Math.PI, sasActive: false });
      ship.commandPilot({ pitch: 1.0 });
      ship.update(1 / 60);

      // Inverted pilot: pitch: 1.0 applies positive body pitch torque, mapping to negative world pitchOmega
      expect(ship.pitchOmega).toBeLessThan(0);
    });

    it('couples body pitch into world omega when banked 90° (rollAngle = Math.PI / 2)', () => {
      const ship = new RigidBody('corvette', { rollAngle: Math.PI / 2, sasActive: false });
      ship.commandPilot({ pitch: 1.0 });
      ship.update(1 / 60);

      // Banked 90°: body pitch produces world yaw (omega) in the dorsal direction
      expect(ship.omega).toBeGreaterThan(0);
      expect(Math.abs(ship.pitchOmega)).toBeLessThan(1e-4);
    });

    it('holding turn: 1.0 + forward: 1.0 converges smoothly to maxManualYawRate without runaway spin', () => {
      const ship = new RigidBody('corvette', { sasActive: false });
      const dt = 1 / 60;
      const maxYaw = ship.maxManualYawRate;
      expect(maxYaw).toBe(1.2);

      ship.commandPilot({ forward: 1.0, turn: 1.0 });

      // Run for 3 seconds (180 ticks)
      for (let i = 0; i < 180; i++) {
        ship.update(dt);
      }

      // Angular velocity must converge smoothly near maxManualYawRate without runaway spin
      expect(ship.omega).toBeGreaterThan(maxYaw * 0.90);
      expect(ship.omega).toBeLessThanOrEqual(maxYaw + 0.05);

      // Coast/hold for another second — remains stabilized at governor rate
      for (let i = 0; i < 60; i++) {
        ship.update(dt);
      }
      expect(ship.omega).toBeGreaterThan(maxYaw * 0.90);
      expect(ship.omega).toBeLessThanOrEqual(maxYaw + 0.05);
    });

    it('holding pitch: 1.0 + forward: 1.0 converges smoothly to maxManualPitchRate', () => {
      const ship = new RigidBody('frigate', { sasActive: false });
      const dt = 1 / 60;
      const maxPitch = ship.maxManualPitchRate;
      expect(maxPitch).toBe(0.56);

      ship.commandPilot({ forward: 1.0, pitch: 1.0 });

      // Simulate 40 ticks (~0.67s) to reach steady state before hitting MAX_PITCH_RAD (80°) stop
      for (let i = 0; i < 40; i++) {
        ship.update(dt);
      }

      expect(ship.pitchOmega).toBeGreaterThan(maxPitch * 0.85);
      expect(ship.pitchOmega).toBeLessThanOrEqual(maxPitch + 0.05);
    });

    it('maintains 100% full authority when braking opposite to current spin', () => {
      const ship = new RigidBody('corvette', { omega: 1.5, sasActive: false });
      const dt = 1 / 60;

      // Pilot commands reverse turn (-1.0) while spinning positive (+1.5)
      ship.commandPilot({ turn: -1.0 });
      ship.update(dt);

      // Deceleration should have full authority
      expect(ship.omega).toBeLessThan(1.5);
    });

    it('does not clamp or damp coasting velocity or external collision impulses when no manual input is commanded', () => {
      // Ship given external spin 2.5 rad/s (> maxManualYawRate of 1.2)
      const ship = new RigidBody('corvette', { omega: 2.5, sasActive: false });
      const dt = 1 / 60;

      for (let i = 0; i < 60; i++) {
        ship.update(dt);
      }

      // Without manual input and with SAS off, vacuum inertia must keep 2.5 rad/s indefinitely
      expect(ship.omega).toBe(2.5);
    });

    it('resets sasPid.integralError and sasPitchPid.integralError to 0 during manual commands and when rates <= 1e-4', () => {
      const ship = new RigidBody('corvette', { sasActive: true });
      const dt = 1 / 60;

      // Accumulate some integral error with small residual rates
      ship.omega = 0.05;
      ship.pitchOmega = 0.05;
      ship.update(dt);
      expect(ship.sasPid.integralError).not.toBe(0);
      expect(ship.sasPitchPid.integralError).not.toBe(0);

      // Commanding manual turn resets yaw integral error
      ship.commandPilot({ turn: 1.0 });
      ship.update(dt);
      expect(ship.sasPid.integralError).toBe(0);

      // Commanding manual pitch resets pitch integral error
      ship.commandPilot({ pitch: 1.0 });
      ship.update(dt);
      expect(ship.sasPitchPid.integralError).toBe(0);

      // When rates are negligible (<= 1e-4), integral errors remain 0
      ship.commandPilot({});
      ship.omega = 0;
      ship.pitchOmega = 0;
      ship.update(dt);
      expect(ship.sasPid.integralError).toBe(0);
      expect(ship.sasPitchPid.integralError).toBe(0);
    });

    it('SAS successfully damps spinning ship even when inverted (rollAngle = Math.PI)', () => {
      const ship = new RigidBody('corvette', { rollAngle: Math.PI, omega: 1.2, sasActive: true });
      const dt = 1 / 60;

      for (let i = 0; i < 180; i++) {
        ship.update(dt);
      }

      // SAS must damp world omega towards zero without positive feedback runaway
      expect(Math.abs(ship.omega)).toBeLessThan(0.05);
    });

    it('AIHelm steers towards target correctly when inverted (rollState = 1 / rollAngle = Math.PI)', () => {
      const ship = {
        body: new RigidBody('corvette', { angle: 0, rollAngle: Math.PI }),
        shields: {
          power: { fore: 1, aft: 1, port: 1, starboard: 1 },
          maxHp: { fore: 100, aft: 100, port: 100, starboard: 100 },
          fore: 100, aft: 100, port: 100, starboard: 100,
        },
        hullHp: 600,
        helmInput: {},
      };
      const enemyShip = {
        id: 'omega',
        body: new RigidBody('corvette', { x: 0, y: 700 }),
        hullHp: 600,
      };

      AIHelm.update(ship, enemyShip, { sector: {} }, 1 / 60);

      // Desired angle to enemy at (0, 700) from (0, 0) is +PI/2 (North)
      // When inverted, body-frame turn should be negative to produce positive world angle turn
      expect(ship.helmInput.turn).toBeLessThan(0);

      // Updating the body with this input must rotate body.angle toward +PI/2
      ship.body.update(1 / 60);
      expect(ship.body.omega).toBeGreaterThan(0);
      expect(ship.body.angle).toBeGreaterThan(0);
    });
  });

  describe('Phase 19 Slice 1: Core Physics Pacing Scaling & Universal Spin/Roll Caps', () => {
    it('exports SHIP_PACING_SCALE (0.60), MAX_SPIN_RATE (PI), DAMPENING_FIELD_WIDTH (1125), DAMPENING_FIELD_MAX_RATE (0.10)', () => {
      expect(SHIP_PACING_SCALE).toBe(0.60);
      expect(MAX_SPIN_RATE).toBeCloseTo(Math.PI, 6);
      expect(DAMPENING_FIELD_WIDTH).toBe(1125);
      expect(DAMPENING_FIELD_MAX_RATE).toBe(0.10);
    });

    it('clampAngularVelocity clamps omega, pitchOmega, rollOmega to [-MAX_SPIN_RATE, MAX_SPIN_RATE]', () => {
      const obj = { omega: 10.0, pitchOmega: -5.0, rollOmega: 4.0 };
      clampAngularVelocity(obj);
      expect(obj.omega).toBe(Math.PI);
      expect(obj.pitchOmega).toBe(-Math.PI);
      expect(obj.rollOmega).toBe(Math.PI);

      const within = { omega: 1.0, pitchOmega: -2.0, rollOmega: 0.5 };
      clampAngularVelocity(within);
      expect(within.omega).toBe(1.0);
      expect(within.pitchOmega).toBe(-2.0);
      expect(within.rollOmega).toBe(0.5);

      // handles missing or non-object gracefully
      expect(() => clampAngularVelocity(null)).not.toThrow();
      expect(() => clampAngularVelocity({})).not.toThrow();
    });

    it('enforces invariant |omega|, |pitchOmega|, |rollOmega| <= Math.PI across extreme initial spin in constructor and update()', () => {
      const ship = new RigidBody('corvette', {
        omega: 12.0,
        pitchOmega: -8.0,
        rollOmega: 20.0,
        sasActive: false,
      });

      // Constructor clamps initial rates
      expect(ship.omega).toBe(Math.PI);
      expect(ship.pitchOmega).toBe(-Math.PI);
      expect(ship.rollOmega).toBe(Math.PI);

      ship.update(1 / 60);
      expect(Math.abs(ship.omega)).toBeLessThanOrEqual(Math.PI);
      expect(Math.abs(ship.pitchOmega)).toBeLessThanOrEqual(Math.PI);
      expect(Math.abs(ship.rollOmega)).toBeLessThanOrEqual(Math.PI);
    });

    it('caps omega even under 1/cos(pitch) amplification at extreme pitch (80°)', () => {
      // At pitch = 80 deg (MAX_PITCH_RAD), cosP is ~0.1736. 1/cosP is ~5.75x!
      const ship = new RigidBody('corvette', { pitch: MAX_PITCH_RAD, sasActive: false });
      ship.commandPilot({ turn: 1.0 });

      // Run multiple ticks to spin up
      for (let i = 0; i < 60; i++) {
        ship.update(1 / 60);
        expect(Math.abs(ship.omega)).toBeLessThanOrEqual(Math.PI);
      }
      expect(ship.omega).toBeLessThanOrEqual(Math.PI);
    });

    it('caps omega and rollOmega under asymmetric damaged strafing', () => {
      const ship = new RigidBody('corvette', { sasActive: false });
      // Break diagonal thrusters to maximize net torque during strafe
      ship.thrusters.bowPort.health = 0;
      ship.thrusters.sternStarboard.health = 0;
      ship.commandPilot({ strafe: 1.0 });

      for (let i = 0; i < 180; i++) {
        ship.update(1 / 60);
        expect(Math.abs(ship.omega)).toBeLessThanOrEqual(Math.PI);
        expect(Math.abs(ship.rollOmega)).toBeLessThanOrEqual(Math.PI);
      }
    });

    it('computeDampeningFieldStrength returns 0 inside <= 6750m, smoothstep in (6750, 7875), and 1 at >= 7875m', () => {
      // Inside arena inner boundary (<= 6750m)
      expect(computeDampeningFieldStrength({ x: 0, y: 0, z: 0 })).toBe(0);
      expect(computeDampeningFieldStrength({ x: 2000, y: 2000, z: 0 })).toBe(0); // dist ~2828m
      expect(computeDampeningFieldStrength({ x: 6750, y: 0, z: 0 })).toBe(0);

      // Between 6750m and 7875m: smoothstep Hermite curve
      const midPos = { x: 6750 + 1125 * 0.5, y: 0, z: 0 }; // midpoint (t = 0.5 -> 7312.5)
      const midVal = computeDampeningFieldStrength(midPos);
      // smoothstep(0.5) = 0.5^2 * (3 - 2*0.5) = 0.25 * 2 = 0.5
      expect(midVal).toBeCloseTo(0.5, 5);

      const quarterPos = { x: 6750 + 1125 * 0.25, y: 0, z: 0 }; // t = 0.25 -> 7031.25
      const qVal = computeDampeningFieldStrength(quarterPos);
      // smoothstep(0.25) = 0.25^2 * (3 - 2*0.25) = 0.0625 * 2.5 = 0.15625
      expect(qVal).toBeCloseTo(0.15625, 5);

      // At boundary or outside (>= 7875m)
      expect(computeDampeningFieldStrength({ x: 7875, y: 0, z: 0 })).toBe(1);
      expect(computeDampeningFieldStrength({ x: 9000, y: 0, z: 0 })).toBe(1);
      expect(computeDampeningFieldStrength({ x: 5000, y: 5000, z: 4000 })).toBe(1); // dist > 7875m

      // Edge cases: null or invalid parameters
      expect(computeDampeningFieldStrength(null)).toBe(0);
      expect(computeDampeningFieldStrength({ x: 7500, y: 0 }, 7875, 0)).toBe(0);
      expect(computeDampeningFieldStrength({ x: 7500, y: 0 }, 0, 1125)).toBe(0);
    });
  });

  describe('Dreadnought Reduced Turn Rate & Faster Start/Stop', () => {
    const dt = 1 / 60;

    it('converges manual yaw, pitch, and roll to 0.18, 0.16, and 0.295 rad/s without exceeding caps', () => {
      const yawShip = new RigidBody('dreadnought', { sasActive: false });
      yawShip.commandPilot({ turn: 1.0 });
      for (let i = 0; i < 180; i++) {
        yawShip.update(dt);
        expect(yawShip.omega).toBeLessThanOrEqual(0.18 + 1e-4);
      }
      expect(yawShip.omega).toBeGreaterThan(0.18 * 0.9);
      expect(yawShip.omega).toBeLessThanOrEqual(0.18 + 1e-4);

      const pitchShip = new RigidBody('dreadnought', { sasActive: false });
      pitchShip.commandPilot({ pitch: 1.0 });
      for (let i = 0; i < 180; i++) {
        pitchShip.update(dt);
        expect(pitchShip.pitchOmega).toBeLessThanOrEqual(0.16 + 1e-4);
      }
      expect(pitchShip.pitchOmega).toBeGreaterThan(0.16 * 0.9);
      expect(pitchShip.pitchOmega).toBeLessThanOrEqual(0.16 + 1e-4);

      const rollShip = new RigidBody('dreadnought', { sasActive: false });
      rollShip.commandPilot({ roll: 1.0 });
      for (let i = 0; i < 180; i++) {
        rollShip.update(dt);
        expect(rollShip.rollOmega).toBeLessThanOrEqual(0.295 + 1e-4);
      }
      expect(rollShip.rollOmega).toBeGreaterThan(0.295 * 0.9);
      expect(rollShip.rollOmega).toBeLessThanOrEqual(0.295 + 1e-4);
    });

    it('keeps identical rotational acceleration while halving spin-up, reverse-brake, and stopRoll times vs legacy governors', () => {
      const legacyOpts = {
        maxManualYawRate: 0.36,
        maxManualPitchRate: 0.32,
        maxManualRollRate: 0.59,
        sasActive: false,
      };

      // 1. Single-tick initial angular acceleration must match identically (torque & inertia unchanged)
      for (const cmd of [{ turn: 1.0 }, { pitch: 1.0 }, { roll: 1.0 }]) {
        const cur = new RigidBody('dreadnought', { sasActive: false });
        const leg = new RigidBody('dreadnought', legacyOpts);
        cur.commandPilot(cmd);
        leg.commandPilot(cmd);
        cur.update(dt);
        leg.update(dt);
        expect(cur.omega).toBeCloseTo(leg.omega, 10);
        expect(cur.pitchOmega).toBeCloseTo(leg.pitchOmega, 10);
        expect(cur.rollOmega).toBeCloseTo(leg.rollOmega, 10);
      }

      // 2. Spin-up ticks from 0 to 90% of max manual yaw rate
      const spinUpTicks = (opts, targetRate) => {
        const s = new RigidBody('dreadnought', opts);
        s.commandPilot({ turn: 1.0 });
        for (let t = 1; t <= 600; t++) {
          s.update(dt);
          if (s.omega >= targetRate) return t;
        }
        return Infinity;
      };
      const curSpinUp = spinUpTicks({ sasActive: false }, 0.18 * 0.9);
      const legSpinUp = spinUpTicks(legacyOpts, 0.36 * 0.9);
      expect(curSpinUp / legSpinUp).toBeGreaterThanOrEqual(0.45);
      expect(curSpinUp / legSpinUp).toBeLessThanOrEqual(0.55);

      // 3. Reverse-brake ticks from max manual yaw rate to <= 0 under turn: -1
      const brakeTicks = (opts, initialOmega) => {
        const s = new RigidBody('dreadnought', { ...opts, omega: initialOmega });
        s.commandPilot({ turn: -1.0 });
        for (let t = 1; t <= 600; t++) {
          s.update(dt);
          if (s.omega <= 0) return t;
        }
        return Infinity;
      };
      const curBrake = brakeTicks({ sasActive: false }, 0.18);
      const legBrake = brakeTicks(legacyOpts, 0.36);
      expect(curBrake / legBrake).toBeGreaterThanOrEqual(0.45);
      expect(curBrake / legBrake).toBeLessThanOrEqual(0.55);

      // 4. stopRoll(true) ticks from max manual roll rate to stop
      const stopRollTicks = (opts, initialRollOmega) => {
        const s = new RigidBody('dreadnought', { ...opts, rollOmega: initialRollOmega });
        s.stopRoll(true);
        for (let t = 1; t <= 600; t++) {
          s.update(dt);
          if (!s.stopRollActive && Math.abs(s.rollOmega) <= 1e-4) return t;
        }
        return Infinity;
      };
      const curStopRoll = stopRollTicks({ sasActive: false }, 0.295);
      const legStopRoll = stopRollTicks(legacyOpts, 0.59);
      expect(curStopRoll / legStopRoll).toBeGreaterThanOrEqual(0.45);
      expect(curStopRoll / legStopRoll).toBeLessThanOrEqual(0.55);
    });

    it('caps dreadnought autoOrientMode=target at 0.18 rad/s yaw and 0.16 rad/s pitch on every tick and converges', () => {
      const ship = new RigidBody('dreadnought', { x: 0, y: 0, z: 0, angle: 0, pitch: 0 });
      ship.setAutoOrientMode('target');
      // 180 deg yaw error and ~38.6 deg pitch error
      const navContext = { enemyPos: { x: -1000, y: 0, z: 800 }, enemyKnown: true };
      const expectedPitch = Math.atan2(800, 1000);

      let maxYaw = 0;
      let maxPitch = 0;
      for (let i = 0; i < 60 * 35; i++) {
        ship.update(dt, 1, 1, 1, navContext);
        const absYaw = Math.abs(ship.omega);
        const absPitch = Math.abs(ship.pitchOmega);
        if (absYaw > maxYaw) maxYaw = absYaw;
        if (absPitch > maxPitch) maxPitch = absPitch;
        expect(absYaw).toBeLessThanOrEqual(0.18 + 1e-3);
        expect(absPitch).toBeLessThanOrEqual(0.16 + 1e-3);
      }

      expect(maxYaw).toBeGreaterThan(0.15);
      expect(maxPitch).toBeGreaterThan(0.13);
      expect(Math.abs(Math.abs(ship.angle) - Math.PI)).toBeLessThan(0.05);
      expect(ship.pitch).toBeCloseTo(expectedPitch, 2);
      expect(Math.abs(ship.omega)).toBeLessThan(0.02);
      expect(Math.abs(ship.pitchOmega)).toBeLessThan(0.02);
    });

    it('caps dreadnought startTurnAndBurn angular velocity at 0.18 rad/s and completes retrograde burn', () => {
      const ship = new RigidBody('dreadnought', { vx: 60, vy: 0, angle: 0 });
      expect(ship.startTurnAndBurn()).toBe(true);

      let maxYaw = 0;
      let burned = false;
      for (let i = 0; i < 60 * 60 && ship.turnAndBurn; i++) {
        ship.commandPilot({ forward: 0, strafe: 0, turn: 0, roll: 0, pitch: 0 });
        if (ship.mainDrive.throttle > 0) burned = true;
        ship.update(dt, 1, 1, 1, null);
        maxYaw = Math.max(maxYaw, Math.abs(ship.omega));
        expect(Math.abs(ship.omega)).toBeLessThanOrEqual(0.18 + 1e-3);
      }

      expect(maxYaw).toBeGreaterThan(0.15);
      expect(burned).toBe(true);
      expect(ship.turnAndBurn).toBe(false);
      expect(Math.hypot(ship.vel.x, ship.vel.y, ship.vel.z || 0)).toBeLessThan(5);
    });

    it('leaves corvette and frigate maxAutoOrientYawRate and maxAutoOrientPitchRate as null', () => {
      for (const hull of ['corvette', 'frigate']) {
        const ship = new RigidBody(hull);
        expect(ship.maxAutoOrientYawRate).toBeNull();
        expect(ship.maxAutoOrientPitchRate).toBeNull();
      }
    });

    it('stacks engine gimbal torque on top of full RCS under thrust for faster spin-up/braking while capping at 0.18 / 0.16 rad/s', () => {
      const baseOpts = { sasActive: false, modules: { helm: 'none' } };

      // Expected 1st-tick torque: full RCS (0.8 * L * rcsThrust) + full gimbal (0.5 * L * mainThrust * sin(MAX_GIMBAL_RAD))
      const L = HULL_CLASSES.dreadnought.length;
      const expectedYawTau = 0.8 * L * 72000 + 0.5 * L * 288000 * Math.sin(MAX_GIMBAL_RAD);
      const expectedPitchTau = 0.8 * L * 72000 + 0.5 * L * 288000 * Math.sin(MAX_GIMBAL_RAD);

      // Yaw: engine ON vs engine OFF
      const yawOff = new RigidBody('dreadnought', baseOpts);
      const yawOn = new RigidBody('dreadnought', baseOpts);
      yawOff.commandPilot({ forward: 0, turn: 1.0 });
      yawOn.commandPilot({ forward: 1.0, turn: 1.0 });
      yawOff.update(dt);
      yawOn.update(dt);
      expect(yawOn.omega / dt).toBeCloseTo(expectedYawTau / yawOn.inertia, 5);
      expect(yawOn.omega).toBeGreaterThan(yawOff.omega);

      // Pitch: engine ON vs engine OFF
      const pitchOff = new RigidBody('dreadnought', baseOpts);
      const pitchOn = new RigidBody('dreadnought', baseOpts);
      pitchOff.commandPilot({ forward: 0, pitch: 1.0 });
      pitchOn.commandPilot({ forward: 1.0, pitch: 1.0 });
      pitchOff.update(dt);
      pitchOn.update(dt);
      expect(pitchOn.pitchOmega / dt).toBeCloseTo(expectedPitchTau / pitchOn.pitchInertia, 5);
      expect(pitchOn.pitchOmega).toBeGreaterThan(pitchOff.pitchOmega);

      // Spin-up to 90% and steady-state cap
      const countSpinUp = (forward, axis, target) => {
        const s = new RigidBody('dreadnought', baseOpts);
        const cmd = axis === 'omega' ? { forward, turn: 1.0 } : { forward, pitch: 1.0 };
        let reached = null;
        for (let t = 1; t <= 180; t++) {
          s.commandPilot(cmd);
          s.update(dt);
          expect(s[axis]).toBeLessThanOrEqual(target + 1e-4);
          if (reached === null && s[axis] >= target * 0.9) reached = t;
        }
        return reached;
      };
      expect(countSpinUp(1.0, 'omega', 0.18)).toBeLessThan(countSpinUp(0, 'omega', 0.18));
      expect(countSpinUp(1.0, 'pitchOmega', 0.16)).toBeLessThan(countSpinUp(0, 'pitchOmega', 0.16));

      // Reverse-braking from max manual rate to <= 0 is strictly faster with engine ON
      const countBrake = (forward, axis, startRate) => {
        const s = new RigidBody('dreadnought', { ...baseOpts, [axis]: startRate });
        const cmd = axis === 'omega' ? { forward, turn: -1.0 } : { forward, pitch: -1.0 };
        for (let t = 1; t <= 180; t++) {
          s.commandPilot(cmd);
          s.update(dt);
          if (s[axis] <= 0) return t;
        }
        return Infinity;
      };
      expect(countBrake(1.0, 'omega', 0.18)).toBeLessThan(countBrake(0, 'omega', 0.18));
      expect(countBrake(1.0, 'pitchOmega', 0.16)).toBeLessThan(countBrake(0, 'pitchOmega', 0.16));
    });

    it('governs dreadnought yaw rate at <= 0.18 rad/s even under simultaneous turn + strafe + main engine', () => {
      const ship = new RigidBody('dreadnought', { sasActive: false, modules: { helm: 'none' } });
      ship.commandPilot({ forward: 1.0, turn: 1.0, strafe: 1.0 });

      for (let i = 0; i < 180; i++) {
        ship.update(dt);
        expect(Math.abs(ship.omega)).toBeLessThanOrEqual(0.18 + 1e-3);
      }

      // Lateral velocity should confirm strafe still operates while yaw stays governed
      const rightVel = ship.vel.x * (-Math.sin(ship.angle)) + ship.vel.y * Math.cos(ship.angle);
      expect(Math.abs(rightVel)).toBeGreaterThan(1);
    });

    it('uses gimbal torque in dreadnought Auto-Orient alphaAvail when RCS is offline and engine is ON', () => {
      const ship = new RigidBody('dreadnought', {
        x: 0,
        y: 0,
        z: 0,
        angle: 0,
        pitch: 0,
        sasActive: true,
        modules: { helm: 'none' },
      });
      ship.setAutoOrientMode('target');
      const navContext = { enemyPos: { x: -100000, y: 0, z: 0 }, enemyKnown: true };

      let maxYaw = 0;
      let convergedTick = null;
      for (let t = 1; t <= 60 * 20; t++) {
        ship.setMainDriveThrottle(1.0);
        ship.update(dt, 0, 1, 1, navContext); // rcsPowered = 0, mainDrivePowered = 1, sasPowered = 1
        maxYaw = Math.max(maxYaw, Math.abs(ship.omega));
        expect(Math.abs(ship.omega)).toBeLessThanOrEqual(0.18 + 1e-3);
        const targetAngle = ship.resolveAutoOrientAngle(navContext);
        const err = Math.abs(Math.atan2(Math.sin(targetAngle - ship.angle), Math.cos(targetAngle - ship.angle)));
        if (convergedTick === null && err < 0.05) {
          convergedTick = t;
        }
      }

      const finalTarget = ship.resolveAutoOrientAngle(navContext);
      const finalErr = Math.abs(Math.atan2(Math.sin(finalTarget - ship.angle), Math.cos(finalTarget - ship.angle)));
      expect(maxYaw).toBeGreaterThan(0.15);
      expect(convergedTick).not.toBeNull();
      expect(convergedTick).toBeLessThanOrEqual(60 * 20);
      expect(finalErr).toBeLessThan(0.05);
    });

    it('produces strictly stronger first-tick SAS braking on dreadnought with engine ON than engine OFF (up to tauDesired)', () => {
      const shipOff = new RigidBody('dreadnought', { omega: 0.18, sasActive: true, modules: { helm: 'none' } });
      const shipOn = new RigidBody('dreadnought', { omega: 0.18, sasActive: true, modules: { helm: 'none' } });

      shipOff.commandPilot({ forward: 0 });
      shipOn.commandPilot({ forward: 1.0 });
      shipOff.update(dt, 1, 1, 1);
      shipOn.update(dt, 1, 1, 1);

      const decelOff = 0.18 - shipOff.omega;
      const decelOn = 0.18 - shipOn.omega;
      const desiredMaxDecel = (shipOn.sasPid.kp * 0.18 + shipOn.sasPid.ki * (0.18 * dt)) * dt;

      expect(decelOn).toBeGreaterThan(decelOff);
      expect(decelOn).toBeLessThanOrEqual(desiredMaxDecel + 1e-6);
    });
  });

  describe('Corvette +25% engine, gimbal, and turning speed upgrades', () => {
    const dt = 1 / 60;

    it('applies +25% mainThrust, rcsThrust, maxGimbalRad, and manual rate governors on corvette while keeping 20° baseline on frigate & dreadnought', () => {
      const corvette = new RigidBody('corvette', { sasActive: false, modules: { helm: 'none' } });
      const frigate = new RigidBody('frigate', { sasActive: false, modules: { helm: 'none' } });
      const dreadnought = new RigidBody('dreadnought', { sasActive: false, modules: { helm: 'none' } });

      expect(corvette.mainThrust).toBe(150000);
      expect(corvette.rcsThrust).toBe(30000);
      expect(corvette.maxGimbalRad).toBeCloseTo(MAX_GIMBAL_RAD * 1.25, 10);
      expect(corvette.maxManualYawRate).toBe(1.2);
      expect(corvette.maxManualPitchRate).toBe(0.975);
      expect(corvette.maxManualRollRate).toBe(1.65);

      expect(frigate.maxGimbalRad).toBe(MAX_GIMBAL_RAD);
      expect(dreadnought.maxGimbalRad).toBe(MAX_GIMBAL_RAD);
    });

    it('produces higher gimbal-only and RCS angular acceleration on corvette than a 20° baseline corvette and frigate', () => {
      const corvetteUpgraded = new RigidBody('corvette', { sasActive: false, modules: { helm: 'none' } });
      const corvette20DegBaseline = new RigidBody('corvette', {
        sasActive: false,
        modules: { helm: 'none' },
        maxGimbalRad: MAX_GIMBAL_RAD,
      });
      const frigate = new RigidBody('frigate', { sasActive: false, modules: { helm: 'none' } });

      // Gimbal-only turn (RCS unpowered, main drive powered)
      corvetteUpgraded.commandPilot({ forward: 1.0, turn: 1.0, pitch: 1.0 });
      corvette20DegBaseline.commandPilot({ forward: 1.0, turn: 1.0, pitch: 1.0 });
      frigate.commandPilot({ forward: 1.0, turn: 1.0, pitch: 1.0 });

      corvetteUpgraded.update(dt, 0, 1, 0);
      corvette20DegBaseline.update(dt, 0, 1, 0);
      frigate.update(dt, 0, 1, 0);

      expect(corvetteUpgraded.mainDrive.gimbalYaw).toBeCloseTo(MAX_GIMBAL_RAD * 1.25, 6);
      expect(corvette20DegBaseline.mainDrive.gimbalYaw).toBeCloseTo(MAX_GIMBAL_RAD, 6);
      expect(frigate.mainDrive.gimbalYaw).toBeCloseTo(MAX_GIMBAL_RAD, 6);

      // 25° gimbal produces strictly greater angular acceleration than 20° baseline and frigate
      expect(corvetteUpgraded.omega).toBeGreaterThan(corvette20DegBaseline.omega);
      expect(corvetteUpgraded.pitchOmega).toBeGreaterThan(corvette20DegBaseline.pitchOmega);
      expect(corvetteUpgraded.omega).toBeGreaterThan(frigate.omega);
      expect(corvetteUpgraded.pitchOmega).toBeGreaterThan(frigate.pitchOmega);

      // RCS-only turn + roll (main drive unpowered): upgraded corvette out-accelerates frigate
      const corvetteRcs = new RigidBody('corvette', { sasActive: false, modules: { helm: 'none' } });
      const frigateRcs = new RigidBody('frigate', { sasActive: false, modules: { helm: 'none' } });

      corvetteRcs.commandPilot({ turn: 1.0, pitch: 1.0, roll: 1.0 });
      frigateRcs.commandPilot({ turn: 1.0, pitch: 1.0, roll: 1.0 });
      corvetteRcs.update(dt, 1, 0, 0);
      frigateRcs.update(dt, 1, 0, 0);

      expect(corvetteRcs.omega).toBeGreaterThan(frigateRcs.omega);
      expect(corvetteRcs.pitchOmega).toBeGreaterThan(frigateRcs.pitchOmega);
      expect(corvetteRcs.rollOmega).toBeGreaterThan(frigateRcs.rollOmega);
    });
  });

  describe('Ship Rescale Physics Preservation (dv, RCS alpha, gimbal turn, SAS damping)', () => {
    const dt = 1 / 60;
    const PRE_RESCALE_BASELINES = {
      corvette: {
        mass: 1000,
        length: 40,
        width: 20,
        height: 12,
        momentOfInertia: (1 / 12) * 1000 * (40 * 40 + 20 * 20),
        pitchInertia: (1 / 12) * 1000 * (40 * 40 + 12 * 12),
        rollMomentOfInertia: (1 / 6) * 1000 * (20 * 20),
        rcsThrust: 30000,
        mainThrust: 150000,
        maxManualYawRate: 1.2,
        maxManualPitchRate: 0.975,
        maxManualRollRate: 1.65,
        maxGimbalRad: MAX_GIMBAL_RAD * 1.25,
        stackGimbalTorque: false,
      },
      frigate: {
        mass: 2000,
        length: 60,
        width: 16,
        height: 24,
        momentOfInertia: (1 / 12) * 2000 * (60 * 60 + 16 * 16),
        pitchInertia: (1 / 12) * 2000 * (60 * 60 + 24 * 24),
        rollMomentOfInertia: 240000,
        rcsThrust: 42000,
        mainThrust: 210000,
        maxManualYawRate: 0.68,
        maxManualPitchRate: 0.56,
        maxManualRollRate: 1.05,
        maxGimbalRad: MAX_GIMBAL_RAD,
        stackGimbalTorque: false,
      },
      dreadnought: {
        mass: 5120,
        length: 140,
        width: 20,
        height: 22,
        momentOfInertia: (1 / 12) * 5120 * (140 * 140 + 20 * 20),
        pitchInertia: (1 / 12) * 5120 * (140 * 140 + 22 * 22),
        rollMomentOfInertia: 860000,
        rcsThrust: 72000,
        mainThrust: 288000,
        maxManualYawRate: 0.18,
        maxManualPitchRate: 0.16,
        maxManualRollRate: 0.295,
        maxGimbalRad: MAX_GIMBAL_RAD,
        stackGimbalTorque: true,
      },
    };

    for (const [hullClass, base] of Object.entries(PRE_RESCALE_BASELINES)) {
      it(`${hullClass}: preserves linear dv, RCS yaw/pitch/roll alpha, gimbal-assisted turn rate, and SAS damping within 1e-5`, () => {
        const makeOpts = (extra = {}) => ({
          sasActive: false,
          modules: { helm: 'none' },
          ...extra,
        });
        const baseSpec = { ...base, hullClassKey: hullClass };

        // 1. Linear acceleration dv under full main drive
        const curLin = new RigidBody(hullClass, makeOpts());
        const refLin = new RigidBody(baseSpec, makeOpts());
        curLin.commandPilot({ forward: 1.0 });
        refLin.commandPilot({ forward: 1.0 });
        curLin.update(dt, 1, 1, 1);
        refLin.update(dt, 1, 1, 1);
        const expectedDv = (base.mainThrust / base.mass) * dt;
        expect(Math.abs(curLin.vel.x - expectedDv)).toBeLessThanOrEqual(1e-5);
        expect(Math.abs(curLin.vel.x - refLin.vel.x)).toBeLessThanOrEqual(1e-5);

        // 2. Pure RCS yaw, pitch, and roll angular accelerations
        const curYaw = new RigidBody(hullClass, makeOpts());
        const refYaw = new RigidBody(baseSpec, makeOpts());
        curYaw.commandPilot({ turn: 1.0 });
        refYaw.commandPilot({ turn: 1.0 });
        curYaw.update(dt, 1, 0, 0);
        refYaw.update(dt, 1, 0, 0);
        const expectedAlphaYaw = (0.8 * base.length * base.rcsThrust) / base.momentOfInertia;
        expect(Math.abs(curYaw.omega / dt - expectedAlphaYaw)).toBeLessThanOrEqual(1e-5);
        expect(Math.abs(curYaw.omega - refYaw.omega)).toBeLessThanOrEqual(1e-5);

        const curPitch = new RigidBody(hullClass, makeOpts());
        const refPitch = new RigidBody(baseSpec, makeOpts());
        curPitch.commandPilot({ pitch: 1.0 });
        refPitch.commandPilot({ pitch: 1.0 });
        curPitch.update(dt, 1, 0, 0);
        refPitch.update(dt, 1, 0, 0);
        const expectedAlphaPitch = (0.8 * base.length * base.rcsThrust) / base.pitchInertia;
        expect(Math.abs(curPitch.pitchOmega / dt - expectedAlphaPitch)).toBeLessThanOrEqual(1e-5);
        expect(Math.abs(curPitch.pitchOmega - refPitch.pitchOmega)).toBeLessThanOrEqual(1e-5);

        const curRoll = new RigidBody(hullClass, makeOpts());
        const refRoll = new RigidBody(baseSpec, makeOpts());
        curRoll.commandPilot({ roll: 1.0 });
        refRoll.commandPilot({ roll: 1.0 });
        curRoll.update(dt, 1, 0, 0);
        refRoll.update(dt, 1, 0, 0);
        const expectedAlphaRoll = (0.5 * base.width * base.rcsThrust) / base.rollMomentOfInertia;
        expect(Math.abs(curRoll.rollOmega / dt - expectedAlphaRoll)).toBeLessThanOrEqual(1e-5);
        expect(Math.abs(curRoll.rollOmega - refRoll.rollOmega)).toBeLessThanOrEqual(1e-5);

        // 3. Gimbal-assisted turn rate (first tick and 1.0 s sustained turn under thrust)
        const curGimbal = new RigidBody(hullClass, makeOpts());
        const refGimbal = new RigidBody(baseSpec, makeOpts());
        for (let i = 0; i < 60; i++) {
          curGimbal.commandPilot({ forward: 1.0, turn: 1.0 });
          refGimbal.commandPilot({ forward: 1.0, turn: 1.0 });
          curGimbal.update(dt, 1, 1, 0);
          refGimbal.update(dt, 1, 1, 0);
          expect(Math.abs(curGimbal.omega - refGimbal.omega)).toBeLessThanOrEqual(1e-5);
        }

        // 4. SAS damping (yaw and pitch over 1.0 s)
        const curSas = new RigidBody(hullClass, makeOpts({ sasActive: true, omega: 0.15, pitchOmega: 0.12 }));
        const refSas = new RigidBody(baseSpec, makeOpts({ sasActive: true, omega: 0.15, pitchOmega: 0.12 }));
        for (let i = 0; i < 60; i++) {
          curSas.update(dt, 1, 1, 1);
          refSas.update(dt, 1, 1, 1);
          expect(Math.abs(curSas.omega - refSas.omega)).toBeLessThanOrEqual(1e-5);
          expect(Math.abs(curSas.pitchOmega - refSas.pitchOmega)).toBeLessThanOrEqual(1e-5);
        }
      });
    }
  });

  describe('Tightened Auto-Orientation & 3D LOS Feedforward Controller', () => {
    const dt = 1 / 60;
    const DEG = Math.PI / 180;
    const wrapAngle = (a) => {
      let x = (a + Math.PI) % (2 * Math.PI);
      if (x < 0) x += 2 * Math.PI;
      return x - Math.PI;
    };

    it('converges within < 0.5 deg across target, face_enemy, anti_target, away_enemy, level, and stabilize', () => {
      const enemyPos = { x: 400, y: 700, z: -250 };
      const navContext = { enemyPos, enemyVel: { x: 0, y: 0, z: 0 }, enemyKnown: true };

      for (const mode of ['target', 'face_enemy']) {
        const ship = new RigidBody('corvette', { x: 0, y: 0, z: 0, angle: -1.1, pitch: 0.4 });
        ship.setAutoOrientMode(mode);
        for (let i = 0; i < 240; i++) {
          ship.update(dt, 1, 1, 1, navContext);
        }
        const expectedYaw = Math.atan2(enemyPos.y, enemyPos.x);
        const expectedPitch = Math.atan2(enemyPos.z, Math.hypot(enemyPos.x, enemyPos.y));
        expect(Math.abs(wrapAngle(ship.angle - expectedYaw))).toBeLessThan(0.5 * DEG);
        expect(Math.abs(ship.pitch - expectedPitch)).toBeLessThan(0.5 * DEG);
      }

      for (const mode of ['anti_target', 'away_enemy']) {
        const ship = new RigidBody('corvette', { x: 0, y: 0, z: 0, angle: 0.2, pitch: -0.35 });
        ship.setAutoOrientMode(mode);
        for (let i = 0; i < 240; i++) {
          ship.update(dt, 1, 1, 1, navContext);
        }
        const expectedYaw = Math.atan2(-enemyPos.y, -enemyPos.x);
        const expectedPitch = Math.atan2(-enemyPos.z, Math.hypot(enemyPos.x, enemyPos.y));
        expect(Math.abs(wrapAngle(ship.angle - expectedYaw))).toBeLessThan(0.5 * DEG);
        expect(Math.abs(ship.pitch - expectedPitch)).toBeLessThan(0.5 * DEG);
      }

      for (const mode of ['level', 'stabilize']) {
        const ship = new RigidBody('corvette', { x: 0, y: 0, z: 0, angle: 0.4, pitch: 0.6, omega: 0.4, pitchOmega: 0.3 });
        ship.setAutoOrientMode(mode);
        for (let i = 0; i < 240; i++) {
          ship.update(dt, 1, 1, 1, navContext);
        }
        expect(Math.abs(ship.pitch)).toBeLessThan(0.5 * DEG);
        expect(Math.abs(ship.pitchOmega)).toBeLessThan(0.01);
        expect(Math.abs(ship.omega)).toBeLessThan(0.01);
      }
    });

    it('tracks a moving/crossing 3D enemy within < 2 deg using enemyVel and handles overhead rho -> 0 safely', () => {
      // 1. Crossing 3D trajectory
      const ship = new RigidBody('corvette', { x: 0, y: 0, z: 0, angle: -0.4, pitch: 0.1 });
      ship.setAutoOrientMode('target');
      const enemyPos = { x: 800, y: -300, z: 120 };
      const enemyVel = { x: -60, y: 180, z: 55 };

      for (let i = 0; i < 180; i++) {
        enemyPos.x += enemyVel.x * dt;
        enemyPos.y += enemyVel.y * dt;
        enemyPos.z += enemyVel.z * dt;
        ship.update(dt, 1, 1, 1, { enemyPos: { ...enemyPos }, enemyVel, enemyKnown: true });
      }

      const expectedYaw = Math.atan2(enemyPos.y - ship.pos.y, enemyPos.x - ship.pos.x);
      const expectedPitch = Math.atan2(
        enemyPos.z - ship.pos.z,
        Math.hypot(enemyPos.x - ship.pos.x, enemyPos.y - ship.pos.y)
      );
      expect(Math.abs(wrapAngle(ship.angle - expectedYaw))).toBeLessThan(2.0 * DEG);
      expect(Math.abs(ship.pitch - expectedPitch)).toBeLessThan(2.0 * DEG);

      // 2. Overhead rho -> 0 crossing: no NaN and rate caps preserved
      const overheadShip = new RigidBody('corvette', { x: 0, y: 0, z: 0, angle: 0, pitch: 1.2 });
      overheadShip.setAutoOrientMode('target');
      const overPos = { x: -120, y: 0, z: 500 };
      const overVel = { x: 160, y: 0, z: 0 };
      for (let i = 0; i < 180; i++) {
        overPos.x += overVel.x * dt;
        overheadShip.update(dt, 1, 1, 1, { enemyPos: { ...overPos }, enemyVel: overVel, enemyKnown: true });
        expect(Number.isFinite(overheadShip.angle)).toBe(true);
        expect(Number.isFinite(overheadShip.pitch)).toBe(true);
        expect(Number.isFinite(overheadShip.omega)).toBe(true);
        expect(Number.isFinite(overheadShip.pitchOmega)).toBe(true);
        expect(Math.abs(overheadShip.omega)).toBeLessThanOrEqual(2.1 + 1e-3);
        expect(Math.abs(overheadShip.pitchOmega)).toBeLessThanOrEqual(1.8 + 1e-3);
      }
    });

    it('maintains < 2 deg alignment under simultaneous full strafe + heave via single-bank deficit redistribution', () => {
      const ship = new RigidBody('corvette', { x: 0, y: 0, z: 0, angle: 0, pitch: 0 });
      ship.setAutoOrientMode('target');
      const enemyPos = { x: 600, y: 500, z: 220 };
      const navContext = { enemyPos, enemyVel: { x: 0, y: 0, z: 0 }, enemyKnown: true };

      for (let i = 0; i < 240; i++) {
        ship.commandPilot({ strafe: 1.0, heave: 1.0 });
        ship.update(dt, 1, 1, 1, navContext);
      }

      const dx = enemyPos.x - ship.pos.x;
      const dy = enemyPos.y - ship.pos.y;
      const dz = enemyPos.z - ship.pos.z;
      const expectedYaw = Math.atan2(dy, dx);
      const expectedPitch = Math.atan2(dz, Math.hypot(dx, dy));
      expect(Math.abs(wrapAngle(ship.angle - expectedYaw))).toBeLessThan(2.0 * DEG);
      expect(Math.abs(ship.pitch - expectedPitch)).toBeLessThan(2.0 * DEG);
    });

    it('converges at high pitch (55 deg) with roll (90 deg & 180 deg) and keeps first-tick cosP yaw acceleration invariant', () => {
      const enemyPos = { x: 500, y: 500, z: 450 };
      const navContext = { enemyPos, enemyVel: { x: 0, y: 0, z: 0 }, enemyKnown: true };
      const expectedYaw = Math.atan2(enemyPos.y, enemyPos.x);
      const expectedPitch = Math.atan2(enemyPos.z, Math.hypot(enemyPos.x, enemyPos.y));

      for (const rollDeg of [90, 180]) {
        const ship = new RigidBody('corvette', {
          x: 0,
          y: 0,
          z: 0,
          angle: -0.3,
          pitch: 55 * DEG,
          rollAngle: rollDeg * DEG,
        });
        ship.setAutoOrientMode('target');
        for (let i = 0; i < 240; i++) {
          ship.update(dt, 1, 1, 1, navContext);
        }
        expect(Math.abs(wrapAngle(ship.angle - expectedYaw))).toBeLessThan(1.0 * DEG);
        expect(Math.abs(ship.pitch - expectedPitch)).toBeLessThan(1.0 * DEG);
      }

      // First-tick cosP invariance: small unsaturated yaw error produces identical world yaw rate at pitch 0 vs 60 deg
      const smallTarget = { x: Math.cos(0.05) * 1000, y: Math.sin(0.05) * 1000, z: 0 };
      const s0 = new RigidBody('corvette', { angle: 0, pitch: 0 });
      const s60 = new RigidBody('corvette', { angle: 0, pitch: 60 * DEG });
      s0.setAutoOrientMode('target');
      s60.setAutoOrientMode('target');
      s0.update(dt, 1, 1, 1, { enemyPos: smallTarget, enemyKnown: true });
      // For s60 keep pitch target matched to 60 deg so pitch torque doesn't saturate or cross-couple
      const targetAt60 = {
        x: Math.cos(0.05) * 1000 * Math.cos(60 * DEG),
        y: Math.sin(0.05) * 1000 * Math.cos(60 * DEG),
        z: 1000 * Math.sin(60 * DEG),
      };
      s60.update(dt, 1, 1, 1, { enemyPos: targetAt60, enemyKnown: true });
      expect(s60.omega).toBeCloseTo(s0.omega, 5);
    });

    it('achieves < 1.5 deg steady-state with broken bowPort and keeps balanced couple drift < 1e-3 under asymmetric bank damage', () => {
      // 1. Broken bowPort (health = 0) steady-state accuracy via deficit spill + integral trim
      const brokenShip = new RigidBody('corvette', { x: 0, y: 0, z: 0, angle: 0 });
      brokenShip.thrusters.bowPort.health = 0;
      brokenShip.setAutoOrientMode('target');
      const targetPos = { x: 600, y: 250, z: 0 };
      for (let i = 0; i < 240; i++) {
        brokenShip.update(dt, 1, 1, 1, { enemyPos: targetPos, enemyKnown: true });
      }
      const dx = targetPos.x - brokenShip.pos.x;
      const dy = targetPos.y - brokenShip.pos.y;
      expect(Math.abs(wrapAngle(brokenShip.angle - Math.atan2(dy, dx)))).toBeLessThan(1.5 * DEG);

      // 2. Asymmetric damage (bowPort=50%, sternStarboard=100%) stays balanced with < 1e-3 lateral drift on modest turn
      const asymShip = new RigidBody('corvette', { x: 0, y: 0, z: 0, angle: 0 });
      asymShip.thrusters.bowPort.health = 50;
      asymShip.thrusters.sternStarboard.health = 100;
      asymShip.setAutoOrientMode('target');
      const modestTarget = { x: 1000, y: 20, z: 0 }; // 0.02 rad -> both banks stay below 50% capacity
      for (let i = 0; i < 60; i++) {
        asymShip.update(dt, 1, 1, 1, { enemyPos: modestTarget, enemyKnown: true });
      }
      expect(Math.abs(asymShip.vel.y)).toBeLessThan(1e-3);
    });

    it('preserves dreadnought rate caps (<= 0.18 rad/s yaw, <= 0.16 rad/s pitch) on every tick with a fast-moving enemy', () => {
      const ship = new RigidBody('dreadnought', { x: 0, y: 0, z: 0, angle: 0, pitch: 0 });
      ship.setAutoOrientMode('target');
      const enemyPos = { x: 250, y: 180, z: 120 };
      const enemyVel = { x: -350, y: 450, z: 220 };

      for (let i = 0; i < 240; i++) {
        enemyPos.x += enemyVel.x * dt;
        enemyPos.y += enemyVel.y * dt;
        enemyPos.z += enemyVel.z * dt;
        ship.update(dt, 1, 1, 1, { enemyPos: { ...enemyPos }, enemyVel, enemyKnown: true });
        expect(Math.abs(ship.omega)).toBeLessThanOrEqual(0.18 + 1e-4);
        expect(Math.abs(ship.pitchOmega)).toBeLessThanOrEqual(0.16 + 1e-4);
      }
    });

    it('converges port_enemy and starboard_enemy within < 0.5 deg yaw and level pitch for rollState 0 and 1', () => {
      const enemyPos = { x: 400, y: 700, z: -250 };
      const navContext = { enemyPos, enemyVel: { x: 0, y: 0, z: 0 }, enemyKnown: true };
      const angleToEnemy = Math.atan2(enemyPos.y, enemyPos.x);

      for (const rollState of [0, 1]) {
        const rollAngle = rollState === 0 ? 0 : Math.PI;
        for (const mode of ['port_enemy', 'starboard_enemy']) {
          const ship = new RigidBody('corvette', {
            x: 0,
            y: 0,
            z: 0,
            angle: -1.1,
            pitch: 0.4,
            rollAngle,
            sasActive: false,
          });
          ship.autoDodge = true;
          ship.turnAndBurn = true;
          ship.setAutoOrientMode(mode);

          expect(ship.autoOrientMode).toBe(mode);
          expect(ship.sasActive).toBe(true);
          expect(ship.autoDodge).toBe(false);
          expect(ship.turnAndBurn).toBe(false);

          for (let i = 0; i < 240; i++) {
            ship.update(dt, 1, 1, 1, navContext);
          }

          const sideSign = mode === 'starboard_enemy' ? 1 : -1;
          const expectedYaw = rollState === 0
            ? angleToEnemy - sideSign * (Math.PI / 2)
            : angleToEnemy + sideSign * (Math.PI / 2);

          expect(Math.abs(wrapAngle(ship.angle - expectedYaw))).toBeLessThan(0.5 * DEG);
          expect(Math.abs(ship.pitch)).toBeLessThan(0.5 * DEG);

          const toEnemy = {
            x: enemyPos.x - ship.pos.x,
            y: enemyPos.y - ship.pos.y,
            z: enemyPos.z - ship.pos.z,
          };
          expect(ship.getEffectiveQuadrant(toEnemy)).toBe(mode === 'port_enemy' ? 'port' : 'starboard');
        }
      }
    });

    it('tracks a moving/crossing 3D enemy in broadside modes within < 2 deg via yawLos while holding pitch near 0', () => {
      for (const mode of ['port_enemy', 'starboard_enemy']) {
        const ship = new RigidBody('corvette', { x: 0, y: 0, z: 0, angle: 0.3, pitch: 0.25 });
        ship.setAutoOrientMode(mode);
        const enemyPos = { x: 800, y: -300, z: 120 };
        const enemyVel = { x: -60, y: 180, z: 55 };

        const initialLos = ship.resolveAutoOrientLosRates({ enemyPos, enemyVel, enemyKnown: true });
        expect(initialLos.yawLos).not.toBe(0);
        expect(initialLos.pitchLos).toBe(0);

        for (let i = 0; i < 180; i++) {
          enemyPos.x += enemyVel.x * dt;
          enemyPos.y += enemyVel.y * dt;
          enemyPos.z += enemyVel.z * dt;
          const nav = { enemyPos: { ...enemyPos }, enemyVel, enemyKnown: true };
          const los = ship.resolveAutoOrientLosRates(nav);
          expect(los.pitchLos).toBe(0);
          ship.update(dt, 1, 1, 1, nav);
        }

        const angleToEnemy = Math.atan2(enemyPos.y - ship.pos.y, enemyPos.x - ship.pos.x);
        const sideSign = mode === 'starboard_enemy' ? 1 : -1;
        const expectedYaw = angleToEnemy - sideSign * (Math.PI / 2);
        expect(Math.abs(wrapAngle(ship.angle - expectedYaw))).toBeLessThan(2.0 * DEG);
        expect(Math.abs(ship.pitch)).toBeLessThan(0.5 * DEG);
      }
    });

    it('returns null for resolveAutoOrientAngle and resolveAutoOrientPitch in broadside modes when enemyKnown is false', () => {
      const ship = new RigidBody('corvette');
      const hiddenContext = { enemyPos: { x: 500, y: 300, z: 100 }, enemyKnown: false };

      for (const mode of ['port_enemy', 'starboard_enemy']) {
        ship.setAutoOrientMode(mode);
        expect(ship.resolveAutoOrientAngle(hiddenContext)).toBeNull();
        expect(ship.resolveAutoOrientPitch(hiddenContext)).toBeNull();
        expect(ship.resolveAutoOrientAngle(null)).toBeNull();
        expect(ship.resolveAutoOrientPitch(null)).toBeNull();
      }
    });
  });

  describe('Battlestar (Galactica) vs Dreadnought (Yamato) Maneuverability & Linear Acceleration', () => {
    const dt = 1 / 60;

    it('gives Galactica strictly lower main-drive linear acceleration (30.0 vs 56.25 m/s^2) and longer time to 200 m/s', () => {
      const yamato = new RigidBody('dreadnought', { sasActive: false, modules: { helm: 'none' } });
      const galactica = new RigidBody('battlestar', { sasActive: false, modules: { helm: 'none' } });

      yamato.commandPilot({ forward: 1.0 });
      galactica.commandPilot({ forward: 1.0 });
      yamato.update(dt, 1, 1, 1);
      galactica.update(dt, 1, 1, 1);

      expect(galactica.vel.x / dt).toBeCloseTo(30.0, 4);
      expect(yamato.vel.x / dt).toBeCloseTo(56.25, 4);
      expect(galactica.vel.x).toBeLessThan(yamato.vel.x);

      // Simulate from rest until each reaches 200 m/s
      const yRace = new RigidBody('dreadnought', { sasActive: false, modules: { helm: 'none' } });
      const gRace = new RigidBody('battlestar', { sasActive: false, modules: { helm: 'none' } });
      let yTicks = 0;
      while (yRace.vel.x < 200 && yTicks < 1000) {
        yRace.commandPilot({ forward: 1.0 });
        yRace.update(dt, 1, 1, 1);
        yTicks++;
      }
      let gTicks = 0;
      while (gRace.vel.x < 200 && gTicks < 1000) {
        gRace.commandPilot({ forward: 1.0 });
        gRace.update(dt, 1, 1, 1);
        gTicks++;
      }
      expect(yRace.vel.x).toBeGreaterThanOrEqual(200);
      expect(gRace.vel.x).toBeGreaterThanOrEqual(200);
      expect(gTicks).toBeGreaterThan(yTicks);
    });

    it('gives Galactica strictly slower RCS translational acceleration (forward, reverse, strafe, heave) with and without overdrive_rcs', () => {
      for (const helmMod of ['none', 'overdrive_rcs']) {
        // Forward & reverse rcsForward
        for (const rcsDir of [1.0, -1.0]) {
          const y = new RigidBody('dreadnought', { sasActive: false, modules: { helm: helmMod } });
          const g = new RigidBody('battlestar', { sasActive: false, modules: { helm: helmMod } });
          y.commandPilot({ rcsForward: rcsDir });
          g.commandPilot({ rcsForward: rcsDir });
          y.update(dt, 1, 1, 1);
          g.update(dt, 1, 1, 1);
          expect(Math.abs(g.vel.x)).toBeGreaterThan(0);
          expect(Math.abs(g.vel.x)).toBeLessThan(Math.abs(y.vel.x));
        }

        // Lateral strafe (+Y)
        const yStrafe = new RigidBody('dreadnought', { sasActive: false, modules: { helm: helmMod } });
        const gStrafe = new RigidBody('battlestar', { sasActive: false, modules: { helm: helmMod } });
        yStrafe.commandPilot({ strafe: 1.0 });
        gStrafe.commandPilot({ strafe: 1.0 });
        yStrafe.update(dt, 1, 1, 1);
        gStrafe.update(dt, 1, 1, 1);
        expect(gStrafe.vel.y).toBeGreaterThan(0);
        expect(gStrafe.vel.y).toBeLessThan(yStrafe.vel.y);

        // Vertical heave (+Z)
        const yHeave = new RigidBody('dreadnought', { sasActive: false, modules: { helm: helmMod } });
        const gHeave = new RigidBody('battlestar', { sasActive: false, modules: { helm: helmMod } });
        yHeave.commandPilot({ heave: 1.0 });
        gHeave.commandPilot({ heave: 1.0 });
        yHeave.update(dt, 1, 1, 1);
        gHeave.update(dt, 1, 1, 1);
        expect(gHeave.vel.z).toBeGreaterThan(0);
        expect(gHeave.vel.z).toBeLessThan(yHeave.vel.z);
      }
    });

    it('gives Galactica strictly lower rotational angular acceleration on yaw, pitch, and roll axes', () => {
      // RCS-only yaw
      const yYaw = new RigidBody('dreadnought', { sasActive: false });
      const gYaw = new RigidBody('battlestar', { sasActive: false });
      yYaw.commandPilot({ turn: 1.0 });
      gYaw.commandPilot({ turn: 1.0 });
      yYaw.update(dt, 1, 1, 1);
      gYaw.update(dt, 1, 1, 1);
      expect(gYaw.omega).toBeGreaterThan(0);
      expect(gYaw.omega).toBeLessThan(yYaw.omega);

      // RCS + gimbal yaw
      const yYawG = new RigidBody('dreadnought', { sasActive: false });
      const gYawG = new RigidBody('battlestar', { sasActive: false });
      yYawG.commandPilot({ forward: 1.0, turn: 1.0 });
      gYawG.commandPilot({ forward: 1.0, turn: 1.0 });
      yYawG.update(dt, 1, 1, 1);
      gYawG.update(dt, 1, 1, 1);
      expect(gYawG.omega).toBeGreaterThan(0);
      expect(gYawG.omega).toBeLessThan(yYawG.omega);

      // RCS-only pitch
      const yPitch = new RigidBody('dreadnought', { sasActive: false });
      const gPitch = new RigidBody('battlestar', { sasActive: false });
      yPitch.commandPilot({ pitch: 1.0 });
      gPitch.commandPilot({ pitch: 1.0 });
      yPitch.update(dt, 1, 1, 1);
      gPitch.update(dt, 1, 1, 1);
      expect(gPitch.pitchOmega).toBeGreaterThan(0);
      expect(gPitch.pitchOmega).toBeLessThan(yPitch.pitchOmega);

      // RCS + gimbal pitch
      const yPitchG = new RigidBody('dreadnought', { sasActive: false });
      const gPitchG = new RigidBody('battlestar', { sasActive: false });
      yPitchG.commandPilot({ forward: 1.0, pitch: 1.0 });
      gPitchG.commandPilot({ forward: 1.0, pitch: 1.0 });
      yPitchG.update(dt, 1, 1, 1);
      gPitchG.update(dt, 1, 1, 1);
      expect(gPitchG.pitchOmega).toBeGreaterThan(0);
      expect(gPitchG.pitchOmega).toBeLessThan(yPitchG.pitchOmega);

      // RCS roll
      const yRoll = new RigidBody('dreadnought', { sasActive: false });
      const gRoll = new RigidBody('battlestar', { sasActive: false });
      yRoll.commandPilot({ roll: 1.0 });
      gRoll.commandPilot({ roll: 1.0 });
      yRoll.update(dt, 1, 1, 1);
      gRoll.update(dt, 1, 1, 1);
      expect(gRoll.rollOmega).toBeGreaterThan(0);
      expect(gRoll.rollOmega).toBeLessThan(yRoll.rollOmega);
    });

    it('enforces Galactica manual rate caps (0.075 yaw, 0.065 pitch, 0.11 roll), auto-orient cap (0.075), and slower 90-deg turn', () => {
      // Manual yaw cap (0.075 vs Yamato 0.18)
      const gYaw = new RigidBody('battlestar', { sasActive: false });
      const yYaw = new RigidBody('dreadnought', { sasActive: false });
      for (let i = 0; i < 600; i++) {
        gYaw.commandPilot({ turn: 1.0 });
        yYaw.commandPilot({ turn: 1.0 });
        gYaw.update(dt, 1, 1, 1);
        yYaw.update(dt, 1, 1, 1);
      }
      expect(gYaw.omega).toBeLessThanOrEqual(0.075 + 1e-4);
      expect(gYaw.omega).toBeGreaterThan(0.068);
      expect(gYaw.omega).toBeLessThan(yYaw.omega);

      // Manual pitch cap (0.065 vs Yamato 0.16)
      const gPitch = new RigidBody('battlestar', { sasActive: false, pitch: -0.7 });
      const yPitch = new RigidBody('dreadnought', { sasActive: false, pitch: -0.7 });
      for (let i = 0; i < 600; i++) {
        gPitch.commandPilot({ pitch: 1.0 });
        yPitch.commandPilot({ pitch: 1.0 });
        gPitch.update(dt, 1, 1, 1);
        yPitch.update(dt, 1, 1, 1);
      }
      expect(gPitch.pitchOmega).toBeLessThanOrEqual(0.065 + 1e-4);
      expect(gPitch.pitchOmega).toBeGreaterThan(0.058);
      expect(gPitch.pitchOmega).toBeLessThan(yPitch.pitchOmega);

      // Manual roll cap (0.11 vs Yamato 0.295)
      const gRoll = new RigidBody('battlestar', { sasActive: false });
      const yRoll = new RigidBody('dreadnought', { sasActive: false });
      for (let i = 0; i < 600; i++) {
        gRoll.commandPilot({ roll: 1.0 });
        yRoll.commandPilot({ roll: 1.0 });
        gRoll.update(dt, 1, 1, 1);
        yRoll.update(dt, 1, 1, 1);
      }
      expect(gRoll.rollOmega).toBeLessThanOrEqual(0.11 + 1e-4);
      expect(gRoll.rollOmega).toBeGreaterThan(0.098);
      expect(gRoll.rollOmega).toBeLessThan(yRoll.rollOmega);

      // Auto-orient 'target' yaw cap (0.075 vs Yamato 0.18) and 90-deg turn time
      const targetPos = { x: 0, y: 10000, z: 0 }; // +90 deg from angle = 0
      const gAuto = new RigidBody('battlestar', { angle: 0, pitch: 0 });
      const yAuto = new RigidBody('dreadnought', { angle: 0, pitch: 0 });
      gAuto.setAutoOrientMode('target');
      yAuto.setAutoOrientMode('target');

      let gPeakOmega = 0;
      let yPeakOmega = 0;
      let g90Tick = null;
      let y90Tick = null;
      const goal = (85 * Math.PI) / 180;

      for (let i = 1; i <= 2400; i++) {
        gAuto.update(dt, 1, 1, 1, { enemyPos: targetPos, enemyKnown: true });
        yAuto.update(dt, 1, 1, 1, { enemyPos: targetPos, enemyKnown: true });
        expect(Math.abs(gAuto.omega)).toBeLessThanOrEqual(0.075 + 1e-4);
        if (Math.abs(gAuto.omega) > gPeakOmega) gPeakOmega = Math.abs(gAuto.omega);
        if (Math.abs(yAuto.omega) > yPeakOmega) yPeakOmega = Math.abs(yAuto.omega);
        if (g90Tick === null && gAuto.angle >= goal) g90Tick = i;
        if (y90Tick === null && yAuto.angle >= goal) y90Tick = i;
      }

      expect(gPeakOmega).toBeLessThanOrEqual(0.075 + 1e-4);
      expect(gPeakOmega).toBeLessThan(yPeakOmega);
      expect(y90Tick).not.toBeNull();
      expect(g90Tick).not.toBeNull();
      expect(g90Tick).toBeGreaterThan(y90Tick);
    });

    it('gives Galactica strictly longer yaw spin-up (0 -> 90% maxManualYawRate) and SAS stop-turn times than Yamato with overdrive_rcs and none', () => {
      for (const helmMod of ['overdrive_rcs', 'none']) {
        const gShip = new RigidBody('battlestar', { sasActive: true, modules: { helm: helmMod } });
        const yShip = new RigidBody('dreadnought', { sasActive: true, modules: { helm: helmMod } });
        const gTarget = gShip.maxManualYawRate * 0.90;
        const yTarget = yShip.maxManualYawRate * 0.90;

        let gSpinUpTicks = null;
        let ySpinUpTicks = null;
        for (let i = 1; i <= 1200; i++) {
          gShip.commandPilot({ turn: 1.0 });
          yShip.commandPilot({ turn: 1.0 });
          gShip.update(dt, 1, 1, 1);
          yShip.update(dt, 1, 1, 1);
          if (gSpinUpTicks === null && gShip.omega >= gTarget) gSpinUpTicks = i;
          if (ySpinUpTicks === null && yShip.omega >= yTarget) ySpinUpTicks = i;
        }
        expect(gSpinUpTicks).not.toBeNull();
        expect(ySpinUpTicks).not.toBeNull();
        expect(gSpinUpTicks).toBeGreaterThan(ySpinUpTicks);

        // Settle cleanly at max manual yaw rate before releasing turn input for SAS stop-turn test
        for (let i = 0; i < 600; i++) {
          gShip.commandPilot({ turn: 1.0 });
          yShip.commandPilot({ turn: 1.0 });
          gShip.update(dt, 1, 1, 1);
          yShip.update(dt, 1, 1, 1);
        }

        let gStopTicks = null;
        let yStopTicks = null;
        for (let i = 1; i <= 1200; i++) {
          gShip.commandPilot({ turn: 0 });
          yShip.commandPilot({ turn: 0 });
          gShip.update(dt, 1, 1, 1);
          yShip.update(dt, 1, 1, 1);
          if (gStopTicks === null && Math.abs(gShip.omega) < 0.005) gStopTicks = i;
          if (yStopTicks === null && Math.abs(yShip.omega) < 0.005) yStopTicks = i;
          if (gStopTicks !== null && yStopTicks !== null) break;
        }
        expect(gStopTicks).not.toBeNull();
        expect(yStopTicks).not.toBeNull();
        expect(gStopTicks).toBeGreaterThan(yStopTicks);
      }
    });
  });
});
