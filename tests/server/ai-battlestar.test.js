import { describe, it, expect } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import {
  AIHelm,
  AIWeapons,
  AIEngineer,
  evaluateTacticalSituation,
  choosePresentedSide,
  getWeaponReadiness,
  getEffectiveLaserPower,
  getLaserCooldown,
  selectOptimalSubsystemTarget,
  selectStrategicEngineerBoosts,
  findTacticalDerelictShot,
  findTacticalShatterAsteroid,
  hasTorpedoArc,
  shouldJumpToCloseDistance,
  HULL_FLIGHT_DOCTRINES,
} from '../../src/server/ai-crew.js';
import { BATTLESTAR_LASER_SYSTEM_KEYS } from '../../public/js/galactica-spec.js';

const DT = 1 / 60;
const DEG = Math.PI / 180;

function makeRoom({ alphaHull = 'battlestar', omegaHull = 'dreadnought', seed = 4242, aiEnabled = true, clearSector = true } = {}) {
  const room = new GameRoom({ id: 'ai_bs_test', seed, aiEnabled });
  room.configureDrydock('alpha', { hullClass: alphaHull });
  room.configureDrydock('omega', { hullClass: omegaHull });
  room.startMatch(seed);
  room.state = 'playing';
  if (clearSector) {
    room.sector.gravityWells = [];
    room.sector.asteroids = [];
    room.sector.asteroidFragments = [];
  }
  return room;
}

function place(ship, pos, angle = 0, vel = { x: 0, y: 0, z: 0 }) {
  ship.body.pos = { x: pos.x, y: pos.y, z: pos.z ?? 0 };
  ship.body.vel = { x: vel.x ?? 0, y: vel.y ?? 0, z: vel.z ?? 0 };
  ship.body.angle = angle;
  ship.body.pitch = 0;
  ship.body.rollAngle = 0;
  ship.body.rollState = 0;
  ship.body.omega = 0;
  ship.body.pitchOmega = 0;
  ship.body.rollOmega = 0;
}

function silence(ship) {
  ship.weapons.fireLaser = () => null;
  ship.weapons.fireLaserVolley = () => ({ projectiles: [], turretIds: [] });
  ship.weapons.releaseRailgun = () => null;
  ship.weapons.launchTorpedo = () => null;
}

describe('Battlestar Galactica AI Auto-Crew Doctrine', () => {
  describe('AIHelm: shieldless guards, broadside presentation, bow torpedoes & hyperspace closing', () => {
    it('skips shield urgency, evasive_regen, and 180-deg tactical shield rolls on shieldless battlestar', () => {
      const room = makeRoom({ alphaHull: 'battlestar', omegaHull: 'dreadnought', aiEnabled: false });
      const alpha = room.ships.alpha;
      const omega = room.ships.omega;

      place(alpha, { x: 0, y: 0, z: 0 }, 0);
      place(omega, { x: 0, y: 950, z: 0 }, -Math.PI / 2);
      alpha.weapons.torpedoCooldown = 10;

      const tactical = evaluateTacticalSituation(alpha, omega, room);
      expect(tactical.stance).toBe('brawler');
      expect(tactical.minRange).toBe(700);
      expect(tactical.maxRange).toBe(1200);

      for (let i = 0; i < 60; i++) {
        const cmd = AIHelm.update(alpha, omega, room, DT);
        expect(cmd.roll).toBe(0);
      }
      expect(alpha.aiHelmState.mode).toBe('tactical');
      expect(alpha.aiHelmState.urgentUntil).toBe(-Infinity);
      expect(alpha.body.rollState).toBe(0);
      expect(HULL_FLIGHT_DOCTRINES.battlestar.broadsideOnly).toBe(true);
    });

    it('presents the healthier broadside (port vs starboard) and falls back to fore when both broadsides are crippled', () => {
      const room = makeRoom({ alphaHull: 'battlestar', omegaHull: 'dreadnought', aiEnabled: false });
      const alpha = room.ships.alpha;
      const omega = room.ships.omega;
      place(alpha, { x: 0, y: 0, z: 0 }, 0);
      place(omega, { x: 0, y: 950, z: 0 }, -Math.PI / 2);
      alpha.weapons.torpedoCooldown = 10;

      // Damage starboard broadside batteries heavily -> should present port broadside
      for (const t of alpha.weapons.turrets) {
        if (t.systemKey === 'weapons_laser_stbd_fwd' || t.systemKey === 'weapons_laser_stbd_aft') {
          t.hardware.health = 10;
        }
      }
      const state = { t: 0, presentSide: null, presentSince: 0 };
      expect(choosePresentedSide(state, alpha, false, false, true, false)).toBe('port');

      AIHelm.update(alpha, omega, room, DT);
      expect(alpha.aiHelmState.presentSide).toBe('port');
      // Port faces -Y in body frame; to point -Y toward +Y enemy, bow turns toward +PI
      expect(Math.abs(Math.abs(alpha.aiHelmState.aimYaw) - Math.PI)).toBeLessThan(0.25);

      // Now repair starboard and cripple port -> switches to starboard
      for (const t of alpha.weapons.turrets) {
        if (t.systemKey === 'weapons_laser_stbd_fwd' || t.systemKey === 'weapons_laser_stbd_aft') {
          t.hardware.health = 100;
        } else if (t.systemKey === 'weapons_laser_port_fwd' || t.systemKey === 'weapons_laser_port_aft') {
          t.hardware.health = 5;
        }
      }
      state.t = 10;
      expect(choosePresentedSide(state, alpha, false, false, true, false)).toBe('starboard');

      // Now cripple BOTH broadsides while keeping weapons_laser_fore healthy -> aligns bow ('fore')
      for (const t of alpha.weapons.turrets) {
        if (t.systemKey !== 'weapons_laser_fore') {
          t.hardware.health = 5;
        }
      }
      expect(choosePresentedSide(state, alpha, false, false, true, false)).toBe('fore');
    });

    it('swings bow toward enemy when torpedoes are ready inside < 2200 m, then returns to broadside on cooldown', () => {
      const room = makeRoom({ alphaHull: 'battlestar', omegaHull: 'dreadnought', aiEnabled: false });
      const alpha = room.ships.alpha;
      const omega = room.ships.omega;

      // Enemy abeam (+Y at 950m -> angleToEnemy = +PI/2), alpha facing +X (0 rad)
      place(alpha, { x: 0, y: 0, z: 0 }, 0);
      place(omega, { x: 0, y: 950, z: 0 }, -Math.PI / 2);
      alpha.weapons.magazine = 12;
      alpha.weapons.torpedoCooldown = 0;
      // The dual 21x11 grid feeds both broadsides symmetrically on Turn 0, so make the port battery
      // the healthier one explicitly (light starboard battery damage).
      for (const t of alpha.weapons.turrets) {
        if (t.systemKey === 'weapons_laser_stbd_fwd' || t.systemKey === 'weapons_laser_stbd_aft') {
          t.hardware.health = 80;
        }
      }

      // Step AIHelm enough to slew aimYaw toward angleToEnemy (+PI/2)
      for (let i = 0; i < 60; i++) {
        AIHelm.update(alpha, omega, room, DT);
      }
      expect(alpha.aiHelmState.torpBowAlign).toBe(true);
      expect(alpha.aiHelmState.aimYaw).toBeGreaterThan(1.0); // swinging bow toward +PI/2

      // Once torpedo fires (cooldown > 0), helm releases bow swing and returns to healthier broadside (port -> PI rad)
      alpha.weapons.torpedoCooldown = 3.0;
      for (let i = 0; i < 360; i++) {
        AIHelm.update(alpha, omega, room, DT);
      }
      expect(alpha.aiHelmState.torpBowAlign).toBe(false);
      expect(alpha.aiHelmState.presentSide).toBe('port');
      expect(Math.abs(Math.abs(alpha.aiHelmState.aimYaw) - Math.PI)).toBeLessThan(0.25);
    });

    it('pursues and triggers Hyperspace Jump when enemy kites outside 1800 m laser range', () => {
      const room = makeRoom({ alphaHull: 'battlestar', omegaHull: 'dreadnought', aiEnabled: false });
      const alpha = room.ships.alpha;
      const omega = room.ships.omega;

      place(alpha, { x: 0, y: 0, z: 0 }, 0);
      // Far enough that the shortest unboosted jump does not overshoot (AI_HYPERSPACE_MAX_OVERSHOOT_M)
      place(omega, { x: 5200, y: 0, z: 0 }, Math.PI);

      expect(shouldJumpToCloseDistance(alpha, omega, room, false)).toBe(true);

      const cmd = AIHelm.update(alpha, omega, room, DT);
      expect(alpha.hyperspace.state).toBe('charging');
      expect(cmd.forward).toBeGreaterThan(0);

      // If enemy closes inside brawling range before charge finishes, jump charge cancels cleanly
      omega.body.pos.x = 1100;
      alpha.hyperspace.charge = 0.4;
      AIHelm.update(alpha, omega, room, DT);
      expect(alpha.hyperspace.state).toBe('ready');
      expect(alpha.hyperspace.charge).toBe(0);
    });

    it('180-deg broadside settle with AIHelm + RigidBody converges cleanly with < 2 deg overshoot', () => {
      const room = makeRoom({ alphaHull: 'battlestar', omegaHull: 'dreadnought', aiEnabled: false });
      const alpha = room.ships.alpha;
      const omega = room.ships.omega;

      // Alpha faces +X (0 rad); Omega is abeam (+Y at 950m). Cripple starboard broadside so
      // AIHelm presents port broadside (-Y in body frame -> requires 180 deg turn to PI rad).
      place(alpha, { x: 0, y: 0, z: 0 }, 0);
      place(omega, { x: 0, y: 950, z: 0 }, -Math.PI / 2);
      alpha.weapons.torpedoCooldown = 1e6;
      for (const t of alpha.weapons.turrets) {
        if (t.systemKey === 'weapons_laser_stbd_fwd' || t.systemKey === 'weapons_laser_stbd_aft') {
          t.hardware.health = 10;
        }
      }

      const norm = (a) => {
        let r = (a + Math.PI) % (2 * Math.PI);
        if (r < 0) r += 2 * Math.PI;
        return r - Math.PI;
      };

      let turnSign = 0;
      let crossedTarget = false;
      let maxOvershootRad = 0;

      for (let i = 0; i < 3600; i++) {
        // Keep omega fixed abeam relative to alpha so target broadside heading remains PI rad
        omega.body.pos = { x: alpha.body.pos.x, y: alpha.body.pos.y + 950, z: alpha.body.pos.z };
        omega.body.vel = { x: 0, y: 0, z: 0 };

        const cmd = AIHelm.update(alpha, omega, room, DT);
        alpha.body.commandPilot(cmd);
        alpha.body.update(DT, 1, 1, 1);

        if (turnSign === 0 && Math.abs(alpha.body.omega) > 1e-4) {
          turnSign = Math.sign(alpha.body.omega);
        }
        const errFromTarget = norm(alpha.body.angle - Math.PI);
        if (turnSign !== 0) {
          // Once angle passes PI in the initial turn direction, errFromTarget matches turnSign
          if (!crossedTarget && Math.abs(errFromTarget) < 0.5 && Math.sign(errFromTarget) === turnSign) {
            crossedTarget = true;
          }
          if (crossedTarget && Math.sign(errFromTarget) === turnSign) {
            maxOvershootRad = Math.max(maxOvershootRad, Math.abs(errFromTarget));
          }
        }
      }

      const finalErrRad = Math.abs(norm(alpha.body.angle - Math.PI));
      expect(alpha.aiHelmState.presentSide).toBe('port');
      expect(maxOvershootRad).toBeLessThan(2 * DEG);
      expect(finalErrRad).toBeLessThan(2 * DEG);
      expect(Math.abs(alpha.body.omega)).toBeLessThan(0.01);
    });
  });

  describe('AIWeapons: no railgun, 5-group laser batteries, 2x bow torpedoes, dual flak & targeting', () => {
    it('never charges/fires railgun and handles all 5 BATTLESTAR_LASER_SYSTEM_KEYS', () => {
      const room = makeRoom({ alphaHull: 'battlestar', omegaHull: 'dreadnought', aiEnabled: false });
      const alpha = room.ships.alpha;
      const omega = room.ships.omega;

      place(alpha, { x: 0, y: 0, z: 0 }, 0);
      place(omega, { x: 0, y: 950, z: 0 }, -Math.PI / 2);

      const readiness = getWeaponReadiness(alpha);
      expect(readiness.railgun).toBe(false);
      expect(readiness.laser).toBe(true);
      expect(getEffectiveLaserPower(alpha)).toBeGreaterThan(0);
      expect(getLaserCooldown(alpha)).toBe(0);

      // Pre-slew turrets onto starboard enemy
      for (let i = 0; i < 60; i++) {
        room.updateShipTurrets(alpha, omega, DT);
        alpha.weapons.update(DT, alpha.powerMap);
        AIWeapons.update(alpha, omega, room, DT);
      }

      expect(alpha.weapons.charging).toBe(false);
      expect(alpha.weapons.chargeProgress).toBe(0);
      expect(alpha.weaponsInput.chargingRailgun).toBe(false);
      expect(alpha.aiMainGunReady).toBe(false);

      const laserEvents = room.events.filter(e => e.type === 'laser_fired' && e.shipId === 'alpha');
      const railEvents = room.events.filter(e => e.type === 'railgun_fired' && e.shipId === 'alpha');
      expect(laserEvents.length).toBeGreaterThan(0);
      expect(railEvents.length).toBe(0);
    });

    it('launches 2x damage torpedoes only within ±45° bow cone and fires dual flak at inbound torpedoes', () => {
      const room = makeRoom({ alphaHull: 'battlestar', omegaHull: 'dreadnought', aiEnabled: false });
      const alpha = room.ships.alpha;
      const omega = room.ships.omega;

      // Enemy abeam (+Y) -> outside ±45° bow cone -> torpedo must NOT fire
      place(alpha, { x: 0, y: 0, z: 0 }, 0);
      place(omega, { x: 0, y: 1100, z: 0 }, -Math.PI / 2);
      expect(hasTorpedoArc(alpha, Math.PI / 2, 0)).toBe(false);

      AIWeapons.update(alpha, omega, room, DT);
      expect(room.events.filter(e => e.type === 'torpedo_launched' && e.shipId === 'alpha')).toHaveLength(0);

      // Place enemy ahead within ±45° bow cone -> torpedo launches with 2x multiplier
      place(omega, { x: 1100, y: 200, z: 0 }, Math.PI);
      expect(hasTorpedoArc(alpha, Math.atan2(200, 1100), 0)).toBe(true);
      alpha.aiWeaponsState.decisionTimer = 0;
      AIWeapons.update(alpha, omega, room, DT);

      const torp = room.projectiles.find(p => p.shooterId === 'alpha' && p.type === 'torpedo');
      expect(torp).toBeTruthy();
      expect(torp.damage).toBe(800); // 400 * 2.0

      // Inbound enemy torpedo on port side -> dual flak detonates
      alpha.aiWeaponsState.decisionTimer = 0;
      const enemyTorp = {
        id: 'omega_torp_1',
        type: 'torpedo',
        shooterId: 'omega',
        pos: { x: 0, y: -200, z: 0 },
        vel: { x: 0, y: 150, z: 0 },
        radius: 8,
        lifetime: 10,
      };
      room.projectiles.push(enemyTorp);
      AIWeapons.update(alpha, omega, room, DT);
      const flakEv = room.events.find(e => e.type === 'flak_burst' && e.shipId === 'alpha');
      expect(flakEv).toBeTruthy();
      expect(flakEv.sides).toContain('port');
    });

    it('findTacticalDerelictShot & findTacticalShatterAsteroid never pick railgun on battlestar', () => {
      const room = makeRoom({ alphaHull: 'battlestar', omegaHull: 'dreadnought', aiEnabled: false });
      const alpha = room.ships.alpha;
      const omega = room.ships.omega;

      place(alpha, { x: 0, y: 0, z: 0 }, 0);
      place(omega, { x: 1050, y: 0, z: 0 }, Math.PI);

      const derelict = { id: 'derelict_1', pos: { x: 1000, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, hp: 100, maxHp: 300, destroyed: false };
      const dShot = findTacticalDerelictShot(alpha, omega, derelict, []);
      expect(dShot).toBeTruthy();
      expect(dShot.weapon).toBe('laser');

      // Out of laser range (1700m) -> falls back to torpedo, never railgun
      place(omega, { x: 1750, y: 0, z: 0 }, Math.PI);
      derelict.pos.x = 1700;
      const dShotFar = findTacticalDerelictShot(alpha, omega, derelict, []);
      expect(dShotFar).toBeTruthy();
      expect(dShotFar.weapon).toBe('torpedo');

      const ast = { id: 'ast_1', pos: { x: 1000, y: 0, z: 0 }, radius: 140, hp: 90, destroyed: false };
      place(omega, { x: 1250, y: 0, z: 0 }, Math.PI);
      const shatter = findTacticalShatterAsteroid(alpha, omega, [ast]);
      expect(shatter).toBe(ast);
    });

    it('selectOptimalSubsystemTarget never targets weapons_railgun or shields_* on an enemy battlestar', () => {
      const room = makeRoom({ alphaHull: 'dreadnought', omegaHull: 'battlestar', aiEnabled: false });
      const alpha = room.ships.alpha;
      const omega = room.ships.omega;
      place(alpha, { x: 0, y: 0, z: 0 }, 0);
      place(omega, { x: 800, y: 0, z: 0 }, Math.PI);

      const targetKey = selectOptimalSubsystemTarget(alpha, omega, 'railgun_sniper');
      expect(targetKey).not.toBe('weapons_railgun');
      expect(targetKey.startsWith('shields_')).toBe(false);
      expect([...BATTLESTAR_LASER_SYSTEM_KEYS, 'mainDrive', 'weapons_flak_port', 'weapons_flak_starboard', 'hyperspace']).toContain(targetKey);
    });
  });

  describe('AIEngineer: 11 shieldless systems, boosts, conduit rerouting & drone repair', () => {
    it('selectStrategicEngineerBoosts skips shields_* and weapons_railgun and prioritizes bearing lasers, torpedoes, flak, and hyperspace', () => {
      const room = makeRoom({ alphaHull: 'battlestar', omegaHull: 'dreadnought', aiEnabled: false });
      const alpha = room.ships.alpha;
      const omega = room.ships.omega;
      place(alpha, { x: 0, y: 0, z: 0 }, 0);
      place(omega, { x: 0, y: 950, z: 0 }, -Math.PI / 2);

      // Mark starboard broadside turrets inArc (and prevent torpedo boost from crowding test by putting torpedo on cooldown)
      alpha.weapons.torpedoCooldown = 3.0;
      for (const t of alpha.weapons.turrets) {
        t.inArc = t.systemKey === 'weapons_laser_stbd_fwd' || t.systemKey === 'weapons_laser_stbd_aft';
      }

      const boosts = selectStrategicEngineerBoosts(alpha, omega, room);
      expect(boosts.some(k => k.startsWith('shields_'))).toBe(false);
      expect(boosts).not.toContain('weapons_railgun');
      expect(boosts).toContain('weapons_laser_stbd_fwd');
      expect(boosts).toContain('weapons_laser_stbd_aft');

      // Hyperspace charging -> urgent boost on hyperspace
      alpha.hyperspace.state = 'charging';
      const hsBoosts = selectStrategicEngineerBoosts(alpha, omega, room);
      expect(hsBoosts).toContain('hyperspace');

      // Inbound port torpedo -> boosts weapons_flak_port
      alpha.hyperspace.state = 'ready';
      room.projectiles.push({
        id: 't1',
        type: 'torpedo',
        shooterId: 'omega',
        pos: { x: 0, y: -400, z: 0 },
        vel: { x: 0, y: 150, z: 0 },
      });
      const flakBoosts = selectStrategicEngineerBoosts(alpha, omega, room);
      expect(flakBoosts).toContain('weapons_flak_port');
    });

    it('dispatches repair drones across Galactica 5 laser groups and reroutes damaged grid without touching absent keys', () => {
      const room = makeRoom({ alphaHull: 'battlestar', omegaHull: 'dreadnought', aiEnabled: false });
      const alpha = room.ships.alpha;
      const omega = room.ships.omega;
      place(alpha, { x: 0, y: 0, z: 0 }, 0);
      place(omega, { x: 0, y: 950, z: 0 }, -Math.PI / 2);

      // Damage ONLY the 4th turret inside weapons_laser_port_fwd (tests per-group min health aggregation)
      const portFwdTurrets = alpha.weapons.turrets.filter(t => t.systemKey === 'weapons_laser_port_fwd');
      portFwdTurrets[3].hardware.health = 40;

      // Rotate a tile to verify reroute also recovers when idle/needed
      alpha.grid.tiles[2][5].orientation = (alpha.grid.tiles[2][5].orientation + 1) % 4;

      // Run AIEngineer several action slots
      for (let i = 0; i < 60 * 4; i++) {
        AIEngineer.update(alpha, omega, room, DT);
      }

      const assignedTargets = alpha.drones.drones
        .filter(d => d.targetType === 'subsystem')
        .map(d => d.target);
      expect(assignedTargets).toContain('weapons_laser_port_fwd');
      expect(assignedTargets.some(k => k.startsWith('shields_') || k === 'weapons_railgun')).toBe(false);
    });
  });

  describe('Live GameRoom AI-vs-AI skirmish: battlestar vs dreadnought', () => {
    it('runs a 1200-tick AI-vs-AI skirmish cleanly with no NaN, no exceptions, and active combat exchange', () => {
      const realRandom = Math.random;
      let rs = 1337;
      Math.random = () => {
        rs = (rs + 0x6D2B79F5) >>> 0;
        let t = rs;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      try {
        const room = makeRoom({ alphaHull: 'battlestar', omegaHull: 'dreadnought', seed: 9, aiEnabled: true, clearSector: false });
        const alpha = room.ships.alpha;
        const omega = room.ships.omega;
        const events = [];
        const origEmit = room.emitEvent.bind(room);
        room.emitEvent = (ev) => {
          events.push(ev);
          return origEmit(ev);
        };

        // Start within mid-long range so hyperspace closing / pursuit and brawling exchange occur inside 1200 ticks
        place(alpha, { x: -1100, y: 0, z: 0 }, 0);
        place(omega, { x: 1100, y: 0, z: 0 }, Math.PI);

        const omegaStartTotal = omega.hullHp + Object.values(omega.shields.hp).reduce((a, b) => a + b, 0);
        const alphaStartHp = alpha.hullHp;

        for (let i = 0; i < 1200; i++) {
          room.step(DT);
          for (const ship of [alpha, omega]) {
            expect(Number.isFinite(ship.body.pos.x)).toBe(true);
            expect(Number.isFinite(ship.body.pos.y)).toBe(true);
            expect(Number.isFinite(ship.body.pos.z)).toBe(true);
            expect(Number.isFinite(ship.body.vel.x)).toBe(true);
            expect(Number.isFinite(ship.body.vel.y)).toBe(true);
            expect(Number.isFinite(ship.body.vel.z)).toBe(true);
            expect(Number.isFinite(ship.body.angle)).toBe(true);
            expect(Number.isFinite(ship.body.pitch)).toBe(true);
            expect(Number.isFinite(ship.body.rollAngle)).toBe(true);
            expect(Number.isFinite(ship.hullHp)).toBe(true);
          }
          if (alpha.hullHp <= 0 || omega.hullHp <= 0) break;
        }

        const omegaEndTotal = omega.hullHp + Object.values(omega.shields.hp).reduce((a, b) => a + b, 0);
        const alphaShots = events.filter(e => (e.type === 'laser_fired' || e.type === 'torpedo_launched') && e.shipId === 'alpha');
        const alphaRail = events.filter(e => e.type === 'railgun_fired' && e.shipId === 'alpha');

        expect(alphaRail).toHaveLength(0);
        expect(alphaShots.length).toBeGreaterThan(0);
        expect(omegaStartTotal - omegaEndTotal).toBeGreaterThan(0);
        expect(alpha.hullHp).toBeLessThanOrEqual(alphaStartHp);
        expect(alpha.shields.hasShields).toBe(false);
        expect(alpha.body.rollState).toBe(0);
      } finally {
        Math.random = realRandom;
      }
    }, 30000);

    it('AIHelm resumes at 2.0s and AIWeapons resumes at 3.5s after Galactica hyperspace jump, while ion_surge keeps 4.0s / 7.0s', () => {
      const room = makeRoom({ alphaHull: 'battlestar', omegaHull: 'dreadnought', seed: 5150, aiEnabled: false });
      const alpha = room.ships.alpha;
      const omega = room.ships.omega;
      const events = [];
      const origEmit = room.emitEvent.bind(room);
      room.emitEvent = (ev) => {
        events.push(ev);
        return origEmit(ev);
      };

      // Step 1 tick so powerMap is populated (0.70 per system on the Turn-0 dual 21x11 11-system grid -> nominal 2.0s / 3.5s)
      room.step(DT);
      place(alpha, { x: 0, y: 0, z: 0 }, 0);
      place(omega, { x: 0, y: 950, z: 0 }, -Math.PI / 2);

      // Put alpha near the end of warp jump so next step exits hyperspace into rebooting
      alpha.hyperspace.state = 'jumping';
      alpha.hyperspace.jumpTimer = 2.19;
      room.step(DT);
      expect(alpha.hyperspace.state).toBe('rebooting');
      expect(alpha.hyperspace.rebootCause).toBe('hyperspace');

      // Re-position alpha near arena edge (facing inward) so Stage 1 AIHelm boundary avoidance commands thrust once unlocked
      const edgeX = (room.sector.arenaRadius || 5250) * 0.85;
      place(alpha, { x: edgeX, y: 0, z: 0 }, Math.PI);
      place(omega, { x: edgeX, y: 950, z: 0 }, -Math.PI / 2);

      // Before 2.0s (119 ticks = 1.983s): both AIHelm and AIWeapons remain locked out
      for (let i = 0; i < 119; i++) {
        room.step(DT);
      }
      const helmBeforeStage1 = AIHelm.update(alpha, omega, room, DT);
      const wpnBeforeStage1 = AIWeapons.update(alpha, omega, room, DT);
      expect(helmBeforeStage1).toEqual({ forward: 0, strafe: 0, turn: 0, roll: 0, pitch: 0, throttle: 0, rcsForward: 0 });
      expect(wpnBeforeStage1).toEqual({ fireLaser: false, chargeRailgun: false, fireRailgun: false });
      expect(room.getShipControlAvailability(alpha).r.enginesOnline).toBe(false);
      expect(room.getShipControlAvailability(alpha).r.externalViewsOnline).toBe(false);

      // At 2.0s (120th tick): Stage 1 event emitted and engines/views online; 1 more tick crosses 2.0s float threshold cleanly so AIHelm resumes while AIWeapons remains locked out
      room.step(DT);
      expect(events.some(e => e.type === 'hyperspace_reboot_stage1' && e.shipId === 'alpha')).toBe(true);
      expect(room.getShipControlAvailability(alpha).r.enginesOnline).toBe(true);
      expect(room.getShipControlAvailability(alpha).r.externalViewsOnline).toBe(true);
      expect(room.getShipControlAvailability(alpha).r.weaponsOnline).toBe(false);

      room.step(DT);
      const helmAtStage1 = AIHelm.update(alpha, omega, room, DT);
      expect(helmAtStage1.forward).toBeGreaterThan(0);
      const wpnAtStage1 = AIWeapons.update(alpha, omega, room, DT);
      expect(wpnAtStage1).toEqual({ fireLaser: false, chargeRailgun: false, fireRailgun: false });

      // Position ships abeam inside laser range for Stage 2 weapons check
      place(alpha, { x: 0, y: 0, z: 0 }, 0);
      place(omega, { x: 0, y: 950, z: 0 }, -Math.PI / 2);

      // At 3.483s (88 more ticks = 209 total): AIWeapons still locked out
      for (let i = 0; i < 88; i++) {
        room.step(DT);
      }
      expect(room.getShipControlAvailability(alpha).r.weaponsOnline).toBe(false);
      expect(AIWeapons.update(alpha, omega, room, DT)).toEqual({ fireLaser: false, chargeRailgun: false, fireRailgun: false });

      // At 3.5s (210th tick): full reboot complete -> weapons/sensors online and AIWeapons resumes
      room.step(DT);
      expect(events.some(e => e.type === 'hyperspace_reboot_complete' && e.shipId === 'alpha')).toBe(true);
      expect(alpha.hyperspace.state).toBe('ready');
      expect(room.getShipControlAvailability(alpha).r.weaponsOnline).toBe(true);
      expect(room.getShipControlAvailability(alpha).r.sensorsOnline).toBe(true);

      // Slew turrets and run AIWeapons at Stage 2 (3.5s) -> resumes firing lasers
      events.length = 0;
      for (let i = 0; i < 60; i++) {
        room.updateShipTurrets(alpha, omega, DT);
        alpha.weapons.update(DT, alpha.powerMap);
        AIWeapons.update(alpha, omega, room, DT);
      }
      expect(events.some(e => e.type === 'laser_fired' && e.shipId === 'alpha')).toBe(true);

      // Verify ion_surge reboot on Galactica keeps AIHelm locked at 2.5s and resumes at 4.0s / 7.0s
      place(alpha, { x: edgeX, y: 0, z: 0 }, Math.PI);
      alpha.hyperspace.state = 'rebooting';
      alpha.hyperspace.rebootTimer = 2.5;
      alpha.hyperspace.rebootCause = 'ion_surge';
      room.updateShipSensorFlags(alpha, omega);
      expect(AIHelm.update(alpha, omega, room, DT)).toEqual({
        forward: 0, strafe: 0, turn: 0, roll: 0, pitch: 0, throttle: 0, rcsForward: 0,
      });

      alpha.hyperspace.rebootTimer = 4.05;
      room.updateShipSensorFlags(alpha, omega);
      expect(AIHelm.update(alpha, omega, room, DT).forward).toBeGreaterThan(0);
      expect(AIWeapons.update(alpha, omega, room, DT)).toEqual({
        fireLaser: false, chargeRailgun: false, fireRailgun: false,
      });
    });
  });
});
