import { describe, it, expect, beforeEach } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import {
  AIHelm,
  HULL_FLIGHT_DOCTRINES,
  getHullFlightDoctrine,
  computeDeckRollTarget,
  choosePresentedSide,
  normalizeAngle,
  AI_YAMATO_DECK_ROLL_MAX,
  AI_HELM_AIM_SLEW_RATE,
  AI_RAILGUN_ENGAGE_RANGE,
  AI_YAMATO_MAIN_GUN_RANGE,
  AI_YAMATO_MAIN_GUN_READY_CHARGE,
  AI_YAMATO_RUN_MIN_RANGE,
  AI_YAMATO_RUN_CLOSE_ALIGN_RAD,
} from '../../src/server/ai-crew.js';

const DT = 1 / 60;
const DEG = Math.PI / 180;

function makeRoom({ hullA = 'nebulon_b', hullB = 'nebulon_b', seed = 4242, aiEnabled = false } = {}) {
  const room = new GameRoom({ id: 'ai_helm_doctrine', seed, aiEnabled });
  room.configureDrydock('alpha', { hullClass: hullA });
  room.configureDrydock('omega', { hullClass: hullB });
  room.startMatch(seed);
  room.state = 'playing';
  room.sector.gravityWells = [];
  room.sector.asteroids = [];
  room.sector.asteroidFragments = [];
  return room;
}

function place(ship, pos, angle = 0, vel = { x: 0, y: 0, z: 0 }) {
  ship.body.pos = { x: pos.x, y: pos.y, z: pos.z ?? 0 };
  ship.body.vel = { x: vel.x ?? 0, y: vel.y ?? 0, z: vel.z ?? 0 };
  ship.body.angle = angle;
  ship.body.pitch = 0;
  ship.body.rollAngle = 0;
  ship.body.omega = 0;
  ship.body.pitchOmega = 0;
  ship.body.rollOmega = 0;
}

function setShields(ship, values) {
  for (const [q, v] of Object.entries(values)) {
    ship.shields.hp[q] = v;
  }
}

describe('AIHelm hull-class flight doctrines & stabilization', () => {
  describe('exports & doctrine lookup', () => {
    it('exports frozen HULL_FLIGHT_DOCTRINES and preserves required constant exports', () => {
      expect(Object.isFrozen(HULL_FLIGHT_DOCTRINES)).toBe(true);
      expect(Object.isFrozen(HULL_FLIGHT_DOCTRINES.rocinante)).toBe(true);
      expect(Object.isFrozen(HULL_FLIGHT_DOCTRINES.nebulon_b)).toBe(true);
      expect(Object.isFrozen(HULL_FLIGHT_DOCTRINES.yamato)).toBe(true);
      expect(Object.isFrozen(HULL_FLIGHT_DOCTRINES.galactica)).toBe(true);

      const bs = HULL_FLIGHT_DOCTRINES.galactica;
      expect(bs.calmTurnCap).toBe(0.48);
      expect(bs.raceTurnCap).toBe(0.85);
      expect(bs.calmPitchCap).toBe(0.48);
      expect(bs.racePitchCap).toBe(0.85);
      expect(bs.calmPGain).toBe(1.4);
      expect(bs.racePGain).toBe(2.2);
      expect(bs.dGain).toBe(1.8);
      expect(bs.overspeedAccel).toBe(0.06);
      expect(bs.calmSettleErr).toBe(0.03);
      expect(bs.raceSettleErr).toBe(0.015);
      expect(bs.calmSlewRate).toBe(0.30);
      expect(bs.maxPursuitLeadBiasRad).toBeCloseTo(10 * DEG, 8);
      expect(bs.allowTacticalStrafe).toBe(false);
      expect(bs.preferBowFacing).toBe(false);
      expect(bs.useDeckRoll).toBe(false);
      expect(bs.broadsideOnly).toBe(true);

      expect(AI_HELM_AIM_SLEW_RATE).toBe(0.6);
      expect(AI_RAILGUN_ENGAGE_RANGE).toBe(2200);
      expect(AI_YAMATO_DECK_ROLL_MAX).toBeCloseTo(35 * DEG, 8);
      expect(AI_YAMATO_MAIN_GUN_RANGE).toBe(2200);
      expect(AI_YAMATO_MAIN_GUN_READY_CHARGE).toBe(0.85);
      expect(AI_YAMATO_RUN_MIN_RANGE).toBe(550);
      expect(AI_YAMATO_RUN_CLOSE_ALIGN_RAD).toBeCloseTo(30 * DEG, 8);
    });

    it('falls back to frigate doctrine when hullClass is missing or unknown', () => {
      expect(getHullFlightDoctrine(null)).toBe(HULL_FLIGHT_DOCTRINES.nebulon_b);
      expect(getHullFlightDoctrine(undefined)).toBe(HULL_FLIGHT_DOCTRINES.nebulon_b);
      expect(getHullFlightDoctrine({ hullClass: 'unknown_hull' })).toBe(HULL_FLIGHT_DOCTRINES.nebulon_b);
      expect(getHullFlightDoctrine({ hullClass: 'toString' })).toBe(HULL_FLIGHT_DOCTRINES.nebulon_b);
      expect(getHullFlightDoctrine({ hullClass: 'rocinante' })).toBe(HULL_FLIGHT_DOCTRINES.rocinante);
      expect(getHullFlightDoctrine({ hullClass: 'yamato' })).toBe(HULL_FLIGHT_DOCTRINES.yamato);
      expect(getHullFlightDoctrine({ hullClass: 'galactica' })).toBe(HULL_FLIGHT_DOCTRINES.galactica);
    });
  });

  describe('computeDeckRollTarget', () => {
    it('caps level abeam targets at ±35 deg (±AI_YAMATO_DECK_ROLL_MAX)', () => {
      const body = { angle: 0, pitch: 0 };
      expect(computeDeckRollTarget({ x: 0, y: 1, z: 0 }, body)).toBeCloseTo(AI_YAMATO_DECK_ROLL_MAX, 6);
      expect(computeDeckRollTarget({ x: 0, y: -1, z: 0 }, body)).toBeCloseTo(-AI_YAMATO_DECK_ROLL_MAX, 6);
    });

    it('returns 0 when target is dead ahead or already well above the dorsal deck', () => {
      const body = { angle: 0, pitch: 0 };
      expect(computeDeckRollTarget({ x: 1, y: 0, z: 0 }, body)).toBeCloseTo(0, 6);
      expect(computeDeckRollTarget({ x: 0, y: 0.6, z: 0.8 }, body)).toBeCloseTo(0, 6);
      expect(computeDeckRollTarget({ x: 0, y: -0.6, z: 0.8 }, body)).toBeCloseTo(0, 6);
      expect(computeDeckRollTarget({ x: 0, y: 0, z: 0 }, body)).toBe(0);
    });

    it('rolls past 120 deg when target is below the keel plane', () => {
      const body = { angle: 0, pitch: 0 };
      const rollPos = computeDeckRollTarget({ x: 0, y: 0.5, z: -0.866 }, body);
      expect(rollPos).toBeGreaterThan((120 * Math.PI) / 180);
      expect(rollPos).toBeLessThan(Math.PI);

      const rollNeg = computeDeckRollTarget({ x: 0, y: -0.5, z: -0.866 }, body);
      expect(rollNeg).toBeLessThan(-(120 * Math.PI) / 180);
      expect(rollNeg).toBeGreaterThan(-Math.PI);
    });

    it('reaches ±Math.PI for directly-below targets and honors body.rollAngle sign hysteresis', () => {
      expect(computeDeckRollTarget({ x: 0, y: 0, z: -1 }, { angle: 0, pitch: 0, rollAngle: 0.5 })).toBeCloseTo(Math.PI, 6);
      expect(computeDeckRollTarget({ x: 0, y: 0, z: -1 }, { angle: 0, pitch: 0, rollAngle: -0.5 })).toBeCloseTo(-Math.PI, 6);
    });

    it('fades roll near the bow shallow-dip cone so pitch is preferred ahead', () => {
      const shallowBowDip = computeDeckRollTarget({ x: 0.96, y: 0.2, z: -0.1 }, { angle: 0, pitch: 0 });
      expect(shallowBowDip).toBeCloseTo(0, 6);
    });

    it('full GameRoom Dreadnought simulation rolls past 35 deg to bring dorsal turrets onto an enemy below (z = -800)', () => {
      const realRandom = Math.random;
      let rs = 7;
      Math.random = () => {
        rs = (rs + 0x6D2B79F5) >>> 0;
        let t = rs;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      try {
        const room = makeRoom({ hullA: 'yamato', hullB: 'nebulon_b', aiEnabled: true });
        const alpha = room.ships.alpha;
        const omega = room.ships.omega;
        const enemyPos = { x: 0, y: 250, z: -800 };

        place(alpha, { x: 0, y: 0, z: 0 }, 0);
        place(omega, enemyPos, Math.PI);

        // Keep main gun on cooldown so helm focuses on rolling dorsal deck toward enemy below
        alpha.weapons.railgunCooldown = 1e6;
        omega.weapons.fireLaser = () => null;
        omega.weapons.fireLaserVolley = () => ({ projectiles: [], turretIds: [] });
        omega.weapons.releaseRailgun = () => null;
        omega.weapons.launchTorpedo = () => null;

        let maxInArcPast35 = 0;
        let finalInArc = 0;
        for (let i = 0; i < 900; i++) {
          omega.body.pos = { ...enemyPos };
          omega.body.vel = { x: 0, y: 0, z: 0 };
          room.step(DT);
          finalInArc = alpha.weapons.turrets.filter((t) => t.inArc).length;
          if (Math.abs(alpha.body.rollAngle) > AI_YAMATO_DECK_ROLL_MAX + 0.3 && finalInArc > maxInArcPast35) {
            maxInArcPast35 = finalInArc;
          }
        }

        expect(Math.abs(alpha.body.rollAngle)).toBeGreaterThan(AI_YAMATO_DECK_ROLL_MAX + 0.3);
        expect(maxInArcPast35).toBeGreaterThanOrEqual(3);
        expect(finalInArc).toBeGreaterThanOrEqual(2);
      } finally {
        Math.random = realRandom;
      }
    }, 30000);
  });

  describe('choosePresentedSide & forward railgun bow-facing stability', () => {
    it('prefers fore when preferBowFacing is true even if lateral shield HP is slightly higher', () => {
      const fakeShip = {
        shields: {
          maxHp: { fore: 200, aft: 200, port: 200, starboard: 200 },
          hp: { fore: 140, aft: 140, port: 180, starboard: 180 },
        },
      };
      const state = { t: 0, presentSide: null, presentSince: 0 };
      expect(choosePresentedSide(state, fakeShip, false, false, false, true)).toBe('fore');

      const stateNoBow = { t: 0, presentSide: null, presentSince: 0 };
      expect(choosePresentedSide(stateNoBow, fakeShip, false, false, false, false)).toBe('starboard');
    });

    it.each(['rocinante', 'nebulon_b', 'yamato'])(
      '%s keeps presentSide === "fore" with minor fore shield chip damage across railgun cooldown',
      (hullClass) => {
        const room = makeRoom({ hullA: hullClass, hullB: 'nebulon_b' });
        const alpha = room.ships.alpha;
        const omega = room.ships.omega;
        place(alpha, { x: 0, y: 0, z: 0 }, 0);
        place(omega, { x: 750, y: 0, z: 0 }, Math.PI);

        alpha.powerMap = { ...alpha.powerMap, weapons_railgun: 1, weapons_laser: 1 };
        // Minor fore shield chip damage: 85% fore vs 100% lateral
        const foreMax = alpha.shields.maxHp.fore || 200;
        setShields(alpha, {
          fore: foreMax * 0.85,
          port: alpha.shields.maxHp.port || 200,
          starboard: alpha.shields.maxHp.starboard || 200,
          aft: alpha.shields.maxHp.aft || 200,
        });

        // Simulate through cooldown (4.0s within yamatoWmgActive 6.5s window)
        alpha.weapons.railgunCooldown = 4.0;
        for (let i = 0; i < 60; i++) {
          AIHelm.update(alpha, omega, room, DT);
        }
        expect(alpha.aiHelmState.presentSide).toBe('fore');
      }
    );
  });

  describe('racing vs calm authority', () => {
    it.each(['nebulon_b', 'yamato'])(
      '%s caps calm off-axis turn/pitch at 0.55 and slews aim smoothly',
      (hullClass) => {
        const room = makeRoom({ hullA: hullClass, hullB: 'nebulon_b' });
        const alpha = room.ships.alpha;
        const omega = room.ships.omega;
        const doctrine = getHullFlightDoctrine(alpha);

        // Place enemy 90 deg off-axis within engagement bracket so hold/calm steering applies
        place(alpha, { x: 0, y: 0, z: 0 }, 0);
        place(omega, { x: 0, y: 750, z: 250 }, Math.PI);
        alpha.weapons.railgunCooldown = 10;
        alpha.weapons.charging = false;
        alpha.weapons.chargeProgress = 0;
        alpha.aiMainGunReady = false;
        alpha.mainGunAlignRequest = 0;

        // First tick establishes aimYaw/aimPitch near current desired, then move enemy sharply
        AIHelm.update(alpha, omega, room, DT);
        const yawBefore = alpha.aiHelmState.aimYaw;
        omega.body.pos = { x: -750, y: 0, z: 0 };
        const cmd = AIHelm.update(alpha, omega, room, DT);

        expect(Math.abs(cmd.turn)).toBeLessThanOrEqual(doctrine.calmTurnCap + 1e-9);
        expect(Math.abs(cmd.pitch)).toBeLessThanOrEqual(doctrine.calmPitchCap + 1e-9);
        // Aim should slew at doctrine.calmSlewRate * DT instead of snapping to PI
        const yawStep = Math.abs(alpha.aiHelmState.aimYaw - yawBefore);
        expect(yawStep).toBeLessThanOrEqual(doctrine.calmSlewRate * DT + 1e-9);
      }
    );

    it.each(['charging', 'aiMainGunReady', 'mainGunAlignRequest'])(
      'unlocks full 1.0 authority and snaps aim on frigate when %s is active',
      (trigger) => {
        const room = makeRoom({ hullA: 'nebulon_b', hullB: 'nebulon_b' });
        const alpha = room.ships.alpha;
        const omega = room.ships.omega;

        place(alpha, { x: 0, y: 0, z: 0 }, 0);
        place(omega, { x: 0, y: 750, z: 0 }, Math.PI);
        // Prime calm aim at 0 rad first
        omega.body.pos = { x: 750, y: 0, z: 0 };
        AIHelm.update(alpha, omega, room, DT);

        // Now jump enemy 90 deg off-axis and activate the racing trigger
        omega.body.pos = { x: 0, y: 750, z: 0 };
        if (trigger === 'charging') {
          alpha.weapons.charging = true;
          alpha.weapons.chargeProgress = 0.2;
        } else if (trigger === 'aiMainGunReady') {
          alpha.aiMainGunReady = true;
        } else if (trigger === 'mainGunAlignRequest') {
          alpha.mainGunAlignRequest = 2.0;
        }

        const cmd = AIHelm.update(alpha, omega, room, DT);
        expect(alpha.aiHelmState.mainGunRun).toBe(true);
        // Aim snaps immediately to ~pi/2 instead of slewing by 0.45*DT
        expect(alpha.aiHelmState.aimYaw).toBeGreaterThan(1.4);
        // Full racing turn authority (> 0.55 calm cap)
        expect(Math.abs(cmd.turn)).toBeGreaterThan(0.55);
        expect(Math.abs(cmd.turn)).toBeLessThanOrEqual(1.0);
      }
    );
  });

  describe('capital-ship strafe & overspeed restraint', () => {
    it.each(['nebulon_b', 'yamato'])(
      '%s keeps strafe === 0 in kite and hold even under enemy railgun charge or weak-quad flank',
      (hullClass) => {
        const room = makeRoom({ hullA: hullClass, hullB: 'nebulon_b' });
        const alpha = room.ships.alpha;
        const omega = room.ships.omega;

        // Trigger kite (too close: 200m < 500m)
        place(alpha, { x: 0, y: 0, z: 0 }, 0, { x: 0, y: 0, z: 0 });
        place(omega, { x: 200, y: 0, z: 0 }, Math.PI);
        alpha.weapons.railgunCooldown = 1e6;
        for (let i = 0; i < 10; i++) {
          const cmdKite = AIHelm.update(alpha, omega, room, DT);
          expect(cmdKite.strafe).toBe(0);
        }

        // Trigger hold with weak enemy quad and charging enemy railgun
        alpha.aiHelmState = null;
        place(alpha, { x: 0, y: 0, z: 0 }, 0, { x: 10, y: 0, z: 0 });
        place(omega, { x: 700, y: 0, z: 0 }, Math.PI);
        setShields(omega, { fore: 20, port: 180, starboard: 180, aft: 180 });
        omega.weapons.charging = true;
        omega.weapons.chargeProgress = 0.7;

        for (let i = 0; i < 10; i++) {
          const cmdHold = AIHelm.update(alpha, omega, room, DT);
          expect(cmdHold.strafe).toBe(0);
        }
      }
    );

    it('corvette retains tactical strafe in kite and hold', () => {
      const room = makeRoom({ hullA: 'rocinante', hullB: 'nebulon_b' });
      const alpha = room.ships.alpha;
      const omega = room.ships.omega;

      place(alpha, { x: 0, y: 0, z: 0 }, 0);
      place(omega, { x: 250, y: 0, z: 0 }, Math.PI);
      let cmd;
      for (let i = 0; i < 30; i++) {
        cmd = AIHelm.update(alpha, omega, room, DT);
      }
      expect(Math.abs(cmd.strafe)).toBeGreaterThan(0.1);
    });

    it('pursue with high closing speed keeps bow toward enemy and uses rcsForward < 0 instead of flipping 180 deg', () => {
      const room = makeRoom({ hullA: 'nebulon_b', hullB: 'nebulon_b' });
      const alpha = room.ships.alpha;
      const omega = room.ships.omega;

      // Far beyond maxRange (pursue), hurtling toward enemy at 130 m/s
      place(alpha, { x: 0, y: 0, z: 0 }, 0, { x: 130, y: 0, z: 0 });
      place(omega, { x: 1800, y: 0, z: 0 }, Math.PI);

      const cmd = AIHelm.update(alpha, omega, room, DT);
      expect(Math.abs(alpha.aiHelmState.aimYaw)).toBeLessThan(0.2);
      expect(cmd.forward).toBe(0);
      expect(cmd.rcsForward).toBeLessThan(0);
    });

    it('caps pursue tangential drift bias within doctrine.maxPursuitLeadBiasRad', () => {
      const room = makeRoom({ hullA: 'yamato', hullB: 'nebulon_b' });
      const alpha = room.ships.alpha;
      const omega = room.ships.omega;
      const doctrine = getHullFlightDoctrine(alpha);

      // Large lateral drift velocity (+Y = 150 m/s) while enemy is at +X (1800m)
      place(alpha, { x: 0, y: 0, z: 0 }, 0, { x: 0, y: 150, z: 0 });
      place(omega, { x: 1800, y: 0, z: 0 }, Math.PI);
      alpha.weapons.railgunCooldown = 1e6;

      // Run several ticks so aimYaw slews toward desiredAngle
      for (let i = 0; i < 120; i++) {
        AIHelm.update(alpha, omega, room, DT);
      }
      expect(Math.abs(alpha.aiHelmState.aimYaw)).toBeLessThanOrEqual(doctrine.maxPursuitLeadBiasRad + 1e-6);
    });
  });

  describe('stale autoDodge cleanup', () => {
    let room;
    let alpha;
    let omega;

    beforeEach(() => {
      room = makeRoom({ hullA: 'nebulon_b', hullB: 'nebulon_b' });
      alpha = room.ships.alpha;
      omega = room.ships.omega;
      place(alpha, { x: 0, y: 0, z: 0 }, 0);
      place(omega, { x: 800, y: 0, z: 0 }, Math.PI);
    });

    it('clears stale body.autoDodge = true when AIHelm.update runs', () => {
      alpha.body.autoDodge = true;
      expect(alpha.body.autoDodge).toBe(true);

      AIHelm.update(alpha, omega, room, DT);
      expect(alpha.body.autoDodge).toBe(false);
    });
  });

  describe('battlestar flight doctrine', () => {
    it('caps calm turn/pitch at 0.48, slews at 0.30 rad/s, and keeps strafe === 0 and roll === 0', () => {
      const room = makeRoom({ hullA: 'galactica', hullB: 'nebulon_b' });
      const alpha = room.ships.alpha;
      const omega = room.ships.omega;
      const doctrine = getHullFlightDoctrine(alpha);

      place(alpha, { x: 0, y: 0, z: 0 }, 0);
      place(omega, { x: 0, y: 900, z: 200 }, Math.PI);
      alpha.weapons.torpedoCooldown = 10; // disable bow torpedo swing

      AIHelm.update(alpha, omega, room, DT);
      const yawBefore = alpha.aiHelmState.aimYaw;
      omega.body.pos = { x: -900, y: 0, z: -200 };
      const cmd = AIHelm.update(alpha, omega, room, DT);

      expect(Math.abs(cmd.turn)).toBeLessThanOrEqual(doctrine.calmTurnCap + 1e-9);
      expect(Math.abs(cmd.pitch)).toBeLessThanOrEqual(doctrine.calmPitchCap + 1e-9);
      expect(cmd.strafe).toBe(0);
      expect(cmd.roll).toBe(0);
      expect(Math.abs(normalizeAngle(alpha.aiHelmState.aimYaw - yawBefore))).toBeLessThanOrEqual(doctrine.calmSlewRate * DT + 1e-9);
    });
  });
});
