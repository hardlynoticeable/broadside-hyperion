import { describe, it, expect, beforeEach } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import {
  AIHelm,
  AI_HELM_AIM_SLEW_RATE,
  AI_HELM_COVER_MAX_SPEED,
  AI_HELM_STANCE_BANDS,
  findTorpedoCover,
  getWeaponReadiness,
} from '../../src/server/ai-crew.js';

const DT = 1 / 60;

/** Places the two ships on the X axis, both stationary and level. */
function placeShips(alpha, omega, alphaX, omegaX) {
  alpha.body.pos = { x: alphaX, y: 0, z: 0 };
  alpha.body.vel = { x: 0, y: 0, z: 0 };
  alpha.body.angle = 0;
  alpha.body.pitch = 0;
  omega.body.pos = { x: omegaX, y: 0, z: 0 };
  omega.body.vel = { x: 0, y: 0, z: 0 };
  omega.body.angle = Math.PI;
  omega.body.pitch = 0;
}

function setShields(ship, values) {
  for (const [q, v] of Object.entries(values)) {
    ship.shields.hp[q] = v;
  }
}

/** Disarms a ship's lasers, its railgun, or both (as the helm's enemy-readiness check sees them). */
function disarm(ship, { laser = false, railgun = false }) {
  if (laser) {
    ship.powerMap = { ...ship.powerMap, weapons_laser: 0 };
  }
  if (railgun) {
    ship.powerMap = { ...ship.powerMap, weapons_railgun: 0 };
  }
}

describe('AIHelm tactics: smoothing, urgency, distancing, cover, blast retreat', () => {
  let room;
  let alpha;
  let omega;

  beforeEach(() => {
    room = new GameRoom({ id: 'ai_helm_tactics', seed: 42, aiEnabled: false });
    room.startMatch(42);
    alpha = room.ships.alpha;
    omega = room.ships.omega;
    room.state = 'playing';
    placeShips(alpha, omega, 0, 1800);
    alpha.powerMap = { ...alpha.powerMap, weapons_laser: 1, weapons_railgun: 1 };
    omega.powerMap = { ...omega.powerMap, weapons_laser: 1, weapons_railgun: 1 };
  });

  describe('smooth aim', () => {
    it('slews the aim toward a flipping target instead of snapping', () => {
      AIHelm.update(alpha, omega, room, DT);
      const before = alpha.aiHelmState.aimPitch;

      // The enemy jumps well above the helm: the raw pitch target moves a lot in one tick
      omega.body.pos = { x: 1800, y: 0, z: 900 };
      AIHelm.update(alpha, omega, room, DT);
      const step = Math.abs(alpha.aiHelmState.aimPitch - before);

      expect(step).toBeGreaterThan(0);
      expect(step).toBeLessThanOrEqual(AI_HELM_AIM_SLEW_RATE * DT + 1e-9);
    });

    it('does not slew when the helm is responding to a hazard (snaps at once)', () => {
      // Enemy far away, asteroid right on top of the ship forces emergency avoidance
      room.sector = room.sector || {};
      room.sector.asteroids = [{ id: 'blk', pos: { x: 30, y: 0, z: 0 }, radius: 40, destroyed: false }];
      AIHelm.update(alpha, omega, room, DT);
      // Asteroid is ahead (+X); avoidance must turn the nose away to -X (angle ~ pi)
      expect(Math.abs(alpha.aiHelmState.aimYaw)).toBeGreaterThan(2.5);
      room.sector.asteroids = [];
    });
  });

  describe('urgent shield response', () => {
    it('snaps the presented broadside when a shield collapses in one hit', () => {
      // Establish a normal broadside, then collapse the fore quadrant (railgun-style)
      setShields(alpha, { fore: 200, port: 200, starboard: 200, aft: 200 });
      AIHelm.update(alpha, omega, room, DT);
      const calmSide = alpha.aiHelmState.presentSide;
      expect(calmSide).toBeTruthy();

      setShields(alpha, { [calmSide]: 0 });
      AIHelm.update(alpha, omega, room, DT);

      expect(alpha.aiHelmState.presentSide).not.toBe(calmSide);
      expect(alpha.aiHelmState.urgentUntil).toBeGreaterThan(alpha.aiHelmState.t);
    });

    it('does not treat gradual laser attrition as urgent', () => {
      setShields(alpha, { fore: 200, port: 200, starboard: 200, aft: 200 });
      AIHelm.update(alpha, omega, room, DT);
      setShields(alpha, { fore: 185 }); // a 15 HP tick of laser damage
      AIHelm.update(alpha, omega, room, DT);
      expect(alpha.aiHelmState.urgentUntil).toBeLessThan(alpha.aiHelmState.t);
    });
  });

  describe('broadside hysteresis', () => {
    it('keeps the presented side through a small HP change', () => {
      setShields(alpha, { fore: 150, port: 140, starboard: 120, aft: 100 });
      AIHelm.update(alpha, omega, room, DT);
      const side = alpha.aiHelmState.presentSide;
      expect(side).toBe('fore');

      // Fore dips slightly below port by gradual damage (no single-tick collapse): no flip
      setShields(alpha, { fore: 138, port: 146 });
      for (let i = 0; i < 60; i++) AIHelm.update(alpha, omega, room, DT);
      expect(alpha.aiHelmState.presentSide).toBe('fore');
    });
  });

  describe('tactical distancing from enemy weapon status', () => {
    it('stands just beyond laser reach when the enemy has lasers but no railgun', () => {
      disarm(omega, { railgun: true });
      expect(getWeaponReadiness(omega)).toEqual({ laser: true, railgun: false });
      // Stance commits after its hold period
      for (let i = 0; i < 200; i++) AIHelm.update(alpha, omega, room, DT);
      expect(alpha.aiHelmState.stance).toBe('laser_standoff');
      const [lo, hi] = AI_HELM_STANCE_BANDS.laser_standoff;
      expect(lo).toBeGreaterThan(1200);
      expect(alpha.aiTactical.minRange).toBe(lo);
      expect(alpha.aiTactical.maxRange).toBe(hi);
    });

    it('closes in when the enemy lasers are down', () => {
      disarm(omega, { laser: true });
      for (let i = 0; i < 200; i++) AIHelm.update(alpha, omega, room, DT);
      expect(alpha.aiHelmState.stance).toBe('close_in');
      expect(alpha.aiTactical.maxRange).toBeLessThan(900);
    });

    it('does not flip stance on a single tick (commitment hold)', () => {
      AIHelm.update(alpha, omega, room, DT);
      const first = alpha.aiHelmState.stance;
      disarm(omega, { laser: true });
      AIHelm.update(alpha, omega, room, DT);
      expect(alpha.aiHelmState.stance).toBe(first);
    });
  });

  describe('torpedo cover', () => {
    it('finds an asteroid that shields the ship from an inbound torpedo', () => {
      alpha.body.pos = { x: -300, y: 0, z: 0 };
      const asteroid = { id: 'cover', pos: { x: 300, y: 0, z: 0 }, radius: 100, destroyed: false };
      const torpedo = {
        id: 'tp',
        type: 'torpedo',
        shooterId: 'omega',
        pos: { x: 900, y: 0, z: 0 },
        vel: { x: -300, y: 0, z: 0 },
        destroyed: false,
      };
      const cover = findTorpedoCover(alpha, { projectiles: [torpedo], sector: { asteroids: [asteroid] } });
      expect(cover).not.toBeNull();
      // Cover point sits on our side of the asteroid, in its shadow from the torpedo
      expect(cover.point.x).toBeGreaterThan(-300);
      // Outside the keep-out zone (radius + 160 clearance + 40)
      expect(cover.point.x).toBeLessThanOrEqual(asteroid.pos.x - asteroid.radius - 160 - 40 + 1e-6);
      expect(cover.point.x).toBeLessThan(asteroid.pos.x - asteroid.radius);
    });

    it('keeps the cover point outside the widened keep-out when the enemy can shoot the asteroid', () => {
      alpha.body.pos = { x: -300, y: 0, z: 0 };
      const asteroid = { id: 'cover', pos: { x: 300, y: 0, z: 0 }, radius: 100, destroyed: false };
      const torpedo = {
        id: 'tp', type: 'torpedo', shooterId: 'omega',
        pos: { x: 900, y: 0, z: 0 }, vel: { x: -300, y: 0, z: 0 }, destroyed: false,
      };
      const roomState = { projectiles: [torpedo], sector: { asteroids: [asteroid] } };
      const cover = findTorpedoCover(alpha, roomState, omega);
      expect(cover).not.toBeNull();
      const dCentre = Math.hypot(cover.point.x - asteroid.pos.x, cover.point.y - asteroid.pos.y, cover.point.z - asteroid.pos.z);
      expect(dCentre).toBeGreaterThanOrEqual(asteroid.radius + 260 + 40 - 1e-6);
    });

    it('returns null when no torpedo is closing', () => {
      alpha.body.pos = { x: 0, y: 0, z: 0 };
      const asteroid = { id: 'cover', pos: { x: 300, y: 0, z: 0 }, radius: 100, destroyed: false };
      const torpedo = {
        id: 'tp', type: 'torpedo', shooterId: 'omega',
        pos: { x: 900, y: 0, z: 0 }, vel: { x: 300, y: 0, z: 0 }, destroyed: false,
      };
      expect(findTorpedoCover(alpha, { projectiles: [torpedo], sector: { asteroids: [asteroid] } })).toBeNull();
    });

    describe('approach speed and hazard avoidance', () => {
      // Static inbound torpedo and a single asteroid between it and alpha; omega is parked behind.
      it.each([
        ['from rest, close to the asteroid', -300, { x: 0, y: 0, z: 0 }],
        ['sideways at 40 m/s', -300, { x: 0, y: 40, z: 0 }],
        ['from rest, far out', -800, { x: 0, y: 0, z: 0 }],
      ])('approaches cover without overspeed or hazard steering (%s)', (_name, startX, startVel) => {
        room.sector.asteroids = [{ id: 'cover', pos: { x: 300, y: 0, z: 0 }, radius: 100, destroyed: false }];
        room.sector.asteroidFragments = [];
        room.sector.gravityWells = [];
        omega.body.pos = { x: 1800, y: 0, z: 0 };
        omega.body.vel = { x: 0, y: 0, z: 0 };
        omega.body.angle = Math.PI;
        omega.body.pitch = 0;
        room.projectiles = [{
          id: 'tp', type: 'torpedo', shooterId: 'omega',
          pos: { x: 900, y: 0, z: 0 }, vel: { x: -150, y: 0, z: 0 }, destroyed: false,
        }];
        alpha.body.pos = { x: startX, y: 0, z: 0 };
        alpha.body.vel = { ...startVel };
        alpha.body.angle = 0;
        alpha.body.pitch = 0;

        let hazardTicks = 0;
        let peakWhileCovering = 0;
        let coverEntrySpeed = null; // speed already carried (e.g. from pursuit) when cover first activates
        for (let i = 0; i < 900; i++) {
          AIHelm.update(alpha, omega, room, DT);
          alpha.body.update(DT, 1, 1, 1);
          if (alpha.aiHelmState.mode === 'hazard') hazardTicks++;
          if (findTorpedoCover(alpha, room, omega)) {
            const v = alpha.body.vel;
            const speed = Math.hypot(v.x, v.y, v.z || 0);
            if (coverEntrySpeed === null) coverEntrySpeed = speed;
            peakWhileCovering = Math.max(peakWhileCovering, speed);
          }
        }

        const endCover = findTorpedoCover(alpha, room, omega);
        const endSpeed = Math.hypot(alpha.body.vel.x, alpha.body.vel.y, alpha.body.vel.z || 0);
        expect(hazardTicks).toBe(0);
        // The cover approach never adds speed beyond its cap; it only bleeds off speed it inherited
        expect(coverEntrySpeed).not.toBeNull();
        expect(peakWhileCovering).toBeLessThanOrEqual(Math.max(AI_HELM_COVER_MAX_SPEED + 5, coverEntrySpeed + 1));
        expect(endCover).not.toBeNull();
        expect(endCover.distToPoint).toBeLessThan(30);
        expect(endSpeed).toBeLessThan(6);
      });
    });
  });

  describe('enemy reactor meltdown retreat', () => {
    it('steers away from an enemy whose reactor is in meltdown when shields are low', () => {
      omega.reactorMeltdown = { inDanger: true };
      omega.hullClass = 'nebulon_b';
      placeShips(alpha, omega, 0, 1000);
      setShields(alpha, { fore: 20, port: 20, starboard: 20, aft: 20 });
      AIHelm.update(alpha, omega, room, DT);
      // Enemy is at +X, so the retreat heading points to -X (about pi)
      expect(Math.abs(alpha.aiHelmState.aimYaw)).toBeGreaterThan(2.5);
      expect(alpha.helmInput.forward).toBeGreaterThan(0);
    });

    it('does nothing when the enemy reactor is not in meltdown', () => {
      omega.reactorMeltdown = { inDanger: false };
      placeShips(alpha, omega, 0, 1000);
      AIHelm.update(alpha, omega, room, DT);
      expect(alpha.aiHelmState.blastRetreat).toBe(false);
    });
  });
});
