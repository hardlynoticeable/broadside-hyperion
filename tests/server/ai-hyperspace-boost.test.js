import { describe, it, expect } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import {
  AIHelm,
  AIEngineer,
  selectStrategicEngineerBoosts,
  shouldJumpToCloseDistance,
  computeHyperspaceCloseIntent,
  AI_HYPERSPACE_CLOSE_STANDOFF_M,
  AI_HYPERSPACE_MAX_OVERSHOOT_M,
  AI_HYPERSPACE_BOOST_DECIDE_CHARGE,
} from '../../src/server/ai-crew.js';
import { getHyperspaceJumpDistanceBand } from '../../src/systems/hyperspace.js';

const DT = 1 / 60;

function makeRoom({ aiEnabled = false, seed = 4242 } = {}) {
  const room = new GameRoom({ id: 'ai_hs_boost', seed, aiEnabled });
  room.configureDrydock('alpha', { hullClass: 'battlestar' });
  room.configureDrydock('omega', { hullClass: 'dreadnought' });
  room.startMatch(seed);
  room.state = 'playing';
  room.sector.gravityWells = [];
  room.sector.asteroids = [];
  room.sector.asteroidFragments = [];
  return room;
}

function place(ship, pos, angle = 0) {
  ship.body.pos = { x: pos.x, y: pos.y, z: pos.z ?? 0 };
  ship.body.vel = { x: 0, y: 0, z: 0 };
  ship.body.angle = angle;
  ship.body.pitch = 0;
  ship.body.rollAngle = 0;
  ship.body.omega = 0;
  ship.body.pitchOmega = 0;
  ship.body.rollOmega = 0;
}

describe('AI hyperspace boost policy', () => {
  it('computes jump intent: boost for a far enemy, none for a mid-range one', () => {
    expect(AI_HYPERSPACE_CLOSE_STANDOFF_M).toBe(900);
    const far = computeHyperspaceCloseIntent(7500);
    expect(far.desiredDist).toBe(6600);
    expect(far.wantBoost).toBe(true);
    const mid = computeHyperspaceCloseIntent(4500);
    expect(mid.desiredDist).toBe(3600);
    expect(mid.wantBoost).toBe(false);
    expect(computeHyperspaceCloseIntent(500).desiredDist).toBe(0);
  });

  it('AIHelm publishes intent while charging a closing jump and clears it on abort', () => {
    const room = makeRoom();
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    place(alpha, { x: 0, y: 0 }, 0);
    place(omega, { x: 7500, y: 0 }, Math.PI);
    AIHelm.update(alpha, omega, room, DT);
    expect(alpha.hyperspace.state).toBe('charging');
    expect(alpha.aiHyperspaceIntent.wantBoost).toBe(true);
    expect(alpha.aiHyperspaceIntent.desiredDist).toBeCloseTo(6600, 0);
    omega.body.pos.x = 1100;
    alpha.hyperspace.charge = 0.4;
    AIHelm.update(alpha, omega, room, DT);
    expect(alpha.hyperspace.state).toBe('ready');
    expect(alpha.aiHyperspaceIntent).toBeNull();

    place(omega, { x: 4500, y: 0 }, Math.PI);
    alpha.hyperspace.state = 'ready';
    AIHelm.update(alpha, omega, room, DT);
    expect(alpha.aiHyperspaceIntent.wantBoost).toBe(false);
  });

  it('refuses a closing jump that would overshoot by more than the limit', () => {
    expect(AI_HYPERSPACE_MAX_OVERSHOOT_M).toBe(1500);
    const room = makeRoom();
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    place(alpha, { x: 0, y: 0 }, 0);
    place(omega, { x: 2600, y: 0 }, Math.PI);
    expect(shouldJumpToCloseDistance(alpha, omega, room, false)).toBe(false);
    const minDist = getHyperspaceJumpDistanceBand(1.0).min;
    omega.body.pos.x = minDist - AI_HYPERSPACE_MAX_OVERSHOOT_M + AI_HYPERSPACE_CLOSE_STANDOFF_M + 50;
    expect(shouldJumpToCloseDistance(alpha, omega, room, false)).toBe(true);
  });

  describe('selectStrategicEngineerBoosts rule 1', () => {
    function setup(state, charge, intent) {
      const room = makeRoom();
      const alpha = room.ships.alpha;
      alpha.hyperspace.state = state;
      alpha.hyperspace.charge = charge;
      alpha.aiHyperspaceIntent = intent;
      return { alpha, omega: room.ships.omega, room };
    }
    const pick = ({ alpha, omega, room }) => selectStrategicEngineerBoosts(alpha, omega, room);

    it('boosts early charge regardless of intent', () => {
      const c = AI_HYPERSPACE_BOOST_DECIDE_CHARGE - 0.05;
      expect(pick(setup('charging', c, { desiredDist: 3000, wantBoost: false }))).toContain('hyperspace');
      expect(pick(setup('charging', c, null))).toContain('hyperspace');
    });

    it('past the decide charge follows the helm intent, defaulting to boost without one', () => {
      const c = AI_HYPERSPACE_BOOST_DECIDE_CHARGE;
      expect(pick(setup('charging', c, { desiredDist: 3000, wantBoost: false }))).not.toContain('hyperspace');
      expect(pick(setup('charging', c, { desiredDist: 6600, wantBoost: true }))).toContain('hyperspace');
      expect(pick(setup('charging', c, null))).toContain('hyperspace');
    });

    it('keeps boosting while rebooting', () => {
      expect(pick(setup('rebooting', 0, { desiredDist: 3000, wantBoost: false }))).toContain('hyperspace');
    });
  });

  describe('hyperspaceBoostRequest wire flag', () => {
    it('is present only when the helm wants a boost and hyperspace is not boosted', () => {
      const room = makeRoom();
      const alpha = room.ships.alpha;
      expect('hyperspaceBoostRequest' in room.serializeShip(alpha)).toBe(false);
      alpha.hyperspace.state = 'charging';
      alpha.aiHyperspaceIntent = { desiredDist: 6600, wantBoost: true };
      expect(room.serializeShip(alpha).hyperspaceBoostRequest).toBe(true);
      alpha.aiHyperspaceIntent = { desiredDist: 3000, wantBoost: false };
      expect('hyperspaceBoostRequest' in room.serializeShip(alpha)).toBe(false);
      alpha.aiHyperspaceIntent = { desiredDist: 6600, wantBoost: true };
      alpha.grid.boostedSystems.add('hyperspace');
      expect('hyperspaceBoostRequest' in room.serializeShip(alpha)).toBe(false);
      expect('hyperspaceBoostRequest' in room.serializeReplayShip(alpha)).toBe(false);
    });
  });

  describe('end-to-end engineer behaviour', () => {
    function runToJump(distance) {
      const room = makeRoom({ aiEnabled: true });
      const alpha = room.ships.alpha;
      const omega = room.ships.omega;
      place(alpha, { x: 0, y: 0 }, 0);
      place(omega, { x: distance, y: 0 }, Math.PI);
      let jumpPower = null;
      let sawBoost = false;
      for (let i = 0; i < 60 * 40; i++) {
        omega.body.pos = { x: alpha.body.pos.x + distance, y: 0, z: 0 };
        omega.body.vel = { x: 0, y: 0, z: 0 };
        room.step(DT);
        if (alpha.hyperspace.state === 'charging' && alpha.grid.boostedSystems.has('hyperspace')) sawBoost = true;
        if (alpha.hyperspace.jumpPower != null) {
          jumpPower = alpha.hyperspace.jumpPower;
          break;
        }
      }
      return { jumpPower, alpha, sawBoost };
    }

    it('un-boosts before jump entry when the helm does not want a boost', () => {
      const { jumpPower, alpha, sawBoost } = runToJump(4500);
      expect(sawBoost).toBe(true); // boosted early, dropped before entry
      expect(jumpPower).not.toBeNull();
      expect(jumpPower).toBeLessThanOrEqual(1.0 + 1e-6);
      expect(alpha.grid.boostedSystems.has('hyperspace')).toBe(false);
    });

    it('keeps the boost at jump entry when the helm wants one', () => {
      const { jumpPower, alpha } = runToJump(7500);
      expect(jumpPower).not.toBeNull();
      expect(alpha.grid.boostedSystems.has('hyperspace')).toBe(true);
      // Single supply side caps at 0.70 even boosted; with 2+ sides it would be 1.2.
      // Boost only lifts power above 0.70 with 2+ supply sides; the default dual grid gives hyperspace one.
      const sides = alpha.powerMap?.powerSides?.hyperspace ?? 0;
      if (sides >= 2) expect(jumpPower).toBeGreaterThan(1.1);
      else expect(jumpPower).toBeLessThanOrEqual(1.0 + 1e-6);
    });
  });
});
