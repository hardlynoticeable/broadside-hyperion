import { describe, it, expect } from 'vitest';
import {
  ARENA_RADIUS,
  HULL_CLASSES,
  RCS_THRUSTER_KEYS,
  RCS_TRANSLATION_SCALE,
  getRcsTranslationScale,
} from '../../src/physics/constants.js';
import { RigidBody } from '../../src/physics/rigid-body.js';
import { computeAutoDodgeCommand } from '../../src/physics/auto-dodge.js';
import { GameRoom } from '../../src/server/game-room.js';

const DT = 1 / 60;

describe('Two-Use RCS, Maneuverability Hierarchy & Auto-Dodge Evasion', () => {
  describe('1. Corvette > Frigate > Dreadnought Maneuverability Hierarchy', () => {
    it('scales translational RCS authority strictly Corvette > Frigate > Dreadnought while preserving rotational thruster constants', () => {
      expect(RCS_THRUSTER_KEYS).toHaveLength(10);
      expect(getRcsTranslationScale('corvette')).toBeGreaterThan(getRcsTranslationScale('frigate'));
      expect(getRcsTranslationScale('frigate')).toBeGreaterThan(getRcsTranslationScale('dreadnought'));
      expect(RCS_TRANSLATION_SCALE.corvette).toBe(1.15);
      expect(RCS_TRANSLATION_SCALE.frigate).toBe(0.80);
      expect(RCS_TRANSLATION_SCALE.dreadnought).toBe(0.55);

      // Rotational thruster baseline torque check remains unscaled
      const corv = new RigidBody('corvette', { modules: { helm: 'none' } });
      const frig = new RigidBody('frigate', { modules: { helm: 'none' } });
      const dread = new RigidBody('dreadnought', { modules: { helm: 'none' } });
      corv.sasActive = false;
      frig.sasActive = false;
      dread.sasActive = false;
      corv.fireThruster('bowPort', 1.0);
      frig.fireThruster('bowPort', 1.0);
      dread.fireThruster('bowPort', 1.0);
      corv.update(DT);
      frig.update(DT);
      dread.update(DT);
      expect(corv.rcsThrust).toBe(HULL_CLASSES.corvette.rcsThrust);
      expect(frig.rcsThrust).toBe(HULL_CLASSES.frigate.rcsThrust);
      expect(dread.rcsThrust).toBe(HULL_CLASSES.dreadnought.rcsThrust);
      expect((corv.omega / DT) * corv.inertia).toBeCloseTo(corv.rcsThrust * corv.thrusterMounts.bowPort.rx, 1);
      expect((frig.omega / DT) * frig.inertia).toBeCloseTo(frig.rcsThrust * frig.thrusterMounts.bowPort.rx, 1);
      expect((dread.omega / DT) * dread.inertia).toBeCloseTo(dread.rcsThrust * dread.thrusterMounts.bowPort.rx, 1);
    });

    it('orders single-tick yaw, pitch, roll, strafe, heave, and axial RCS acceleration strictly Corvette > Frigate > Dreadnought', () => {
      const measure = (hullClass, pilotCmd) => {
        const b = new RigidBody(hullClass);
        b.sasActive = false;
        b.commandPilot(pilotCmd);
        b.update(DT);
        return b;
      };

      // Yaw
      const yC = measure('corvette', { turn: 1.0 });
      const yF = measure('frigate', { turn: 1.0 });
      const yD = measure('dreadnought', { turn: 1.0 });
      expect(Math.abs(yC.omega)).toBeGreaterThan(Math.abs(yF.omega));
      expect(Math.abs(yF.omega)).toBeGreaterThan(Math.abs(yD.omega));

      // Pitch
      const pC = measure('corvette', { pitch: 1.0 });
      const pF = measure('frigate', { pitch: 1.0 });
      const pD = measure('dreadnought', { pitch: 1.0 });
      expect(Math.abs(pC.pitchOmega)).toBeGreaterThan(Math.abs(pF.pitchOmega));
      expect(Math.abs(pF.pitchOmega)).toBeGreaterThan(Math.abs(pD.pitchOmega));

      // Roll
      const rC = measure('corvette', { roll: 1.0 });
      const rF = measure('frigate', { roll: 1.0 });
      const rD = measure('dreadnought', { roll: 1.0 });
      expect(Math.abs(rC.rollOmega)).toBeGreaterThan(Math.abs(rF.rollOmega));
      expect(Math.abs(rF.rollOmega)).toBeGreaterThan(Math.abs(rD.rollOmega));

      // Lateral Strafe
      const sC = measure('corvette', { strafe: 1.0 });
      const sF = measure('frigate', { strafe: 1.0 });
      const sD = measure('dreadnought', { strafe: 1.0 });
      expect(Math.abs(sC.vel.y)).toBeGreaterThan(Math.abs(sF.vel.y));
      expect(Math.abs(sF.vel.y)).toBeGreaterThan(Math.abs(sD.vel.y));

      // Vertical Heave (+Z)
      const hC = measure('corvette', { heave: 1.0 });
      const hF = measure('frigate', { heave: 1.0 });
      const hD = measure('dreadnought', { heave: 1.0 });
      expect(hC.vel.z).toBeGreaterThan(hF.vel.z);
      expect(hF.vel.z).toBeGreaterThan(hD.vel.z);

      // Axial Forward RCS
      const aC = measure('corvette', { rcsForward: 1.0 });
      const aF = measure('frigate', { rcsForward: 1.0 });
      const aD = measure('dreadnought', { rcsForward: 1.0 });
      expect(aC.vel.x).toBeGreaterThan(aF.vel.x);
      expect(aF.vel.x).toBeGreaterThan(aD.vel.x);
    });

    it('gives Corvette decisive 1.2s railgun-evasion lateral displacement compared to Frigate and Dreadnought', () => {
      const displaceAfter = (hullClass, seconds) => {
        const b = new RigidBody(hullClass);
        b.sasActive = false;
        const steps = Math.round(seconds / DT);
        for (let i = 0; i < steps; i++) {
          b.commandPilot({ strafe: 1.0 });
          b.update(DT);
        }
        return Math.abs(b.pos.y);
      };

      const dCorv = displaceAfter('corvette', 1.2);
      const dFrig = displaceAfter('frigate', 1.2);
      const dDread = displaceAfter('dreadnought', 1.2);

      expect(dCorv).toBeGreaterThan(25); // Comfortably clears Dreadnought 9m slug + 22m capsule radius
      expect(dCorv).toBeGreaterThan(dFrig * 1.4);
      expect(dFrig).toBeGreaterThan(dDread * 1.3);
    });
  });

  describe('2. 3D Heave, Diagonal Normalization & SAS Headroom Fix', () => {
    it('drives +Z upward heave with ventral jets and -Z downward heave with dorsal jets', () => {
      const up = new RigidBody('corvette');
      up.sasActive = false;
      up.commandPilot({ heave: 1.0 });
      up.update(DT);
      expect(up.vel.z).toBeGreaterThan(0);
      expect(up.thrusters.bowVentral.throttle).toBeGreaterThan(0);
      expect(up.thrusters.sternVentral.throttle).toBeGreaterThan(0);
      expect(up.thrusters.bowDorsal.throttle).toBe(0);
      expect(up.thrusters.sternDorsal.throttle).toBe(0);
      expect(Math.abs(up.pitchOmega)).toBeLessThan(1e-6);

      const down = new RigidBody('corvette');
      down.sasActive = false;
      down.commandPilot({ heave: -1.0 });
      down.update(DT);
      expect(down.vel.z).toBeLessThan(0);
      expect(down.thrusters.bowDorsal.throttle).toBeGreaterThan(0);
      expect(down.thrusters.sternDorsal.throttle).toBeGreaterThan(0);
      expect(down.thrusters.bowVentral.throttle).toBe(0);
      expect(down.thrusters.sternVentral.throttle).toBe(0);
      expect(Math.abs(down.pitchOmega)).toBeLessThan(1e-6);
    });

    it('normalizes diagonal horizontal keyboard (rcsForward=1, strafe=1) thrust so it does not exceed unit axis authority', () => {
      const pureStrafe = new RigidBody('frigate');
      pureStrafe.sasActive = false;
      pureStrafe.commandPilot({ strafe: 1.0, rcsForward: 0 });
      pureStrafe.update(DT);
      const pureAccel = Math.hypot(pureStrafe.vel.x, pureStrafe.vel.y);

      const diag = new RigidBody('frigate');
      diag.sasActive = false;
      diag.commandPilot({ strafe: 1.0, rcsForward: 1.0 });
      diag.update(DT);
      const diagMag = Math.hypot(diag.vel.x, diag.vel.y);

      // Diagonal vector sum must not exceed 1.01x axial/strafe single-axis maximum
      expect(diagMag).toBeLessThanOrEqual(pureAccel * 1.01);
      expect(diag.vel.x).toBeGreaterThan(0);
      expect(diag.vel.y).toBeGreaterThan(0);
    });

    it('prevents SAS from double-firing lateral/vertical banks beyond 1.0 throttle during full strafe or heave', () => {
      const b = new RigidBody('corvette');
      b.sasActive = true;
      b.omega = 0.6; // active yaw spin to fight
      b.pitchOmega = 0.6; // active pitch spin to fight

      b.commandPilot({ strafe: 1.0, heave: 1.0, turn: 0, pitch: 0 });
      // Lateral thrusters must remain clamped <= 1.0 total even under heavy damping demand
      expect(b.thrusters.bowPort.throttle).toBeLessThanOrEqual(1.0 + 1e-6);
      expect(b.thrusters.sternPort.throttle).toBeLessThanOrEqual(1.0 + 1e-6);
      expect(b.thrusters.bowVentral.throttle).toBeLessThanOrEqual(1.0 + 1e-6);
      expect(b.thrusters.sternVentral.throttle).toBeLessThanOrEqual(1.0 + 1e-6);
    });
  });

  describe('3. Pure computeAutoDodgeCommand 3D Evasion Controller', () => {
    it('fires transverse 3D evasion perpendicular to an incoming 900 m/s railgun slug on collision course', () => {
      const body = new RigidBody('corvette');
      body.pos = { x: 0, y: 0, z: 0 };
      body.vel = { x: 0, y: 0, z: 0 };
      body.angle = 0;

      const ship = { id: 'alpha', hullClass: 'corvette', body, sensorsOnline: true, targetAvailable: true };
      const enemy = {
        id: 'omega',
        hullClass: 'dreadnought',
        destroyed: false,
        hullHp: 2400,
        body: new RigidBody('dreadnought'),
        weaponsOnline: true,
        weapons: { charging: false, chargeProgress: 0 },
      };
      enemy.body.pos = { x: 1800, y: 0, z: 0 };

      const roomState = {
        sector: { asteroids: [], asteroidFragments: [], gravityWells: [], arenaRadius: 5250 },
        projectiles: [
          {
            id: 'slug_1',
            type: 'railgun',
            shooterId: 'omega',
            pos: { x: 1200, y: 2, z: 0 },
            vel: { x: -900, y: 0, z: 0 },
            radius: 9,
            destroyed: false,
          },
        ],
      };

      const cmd = computeAutoDodgeCommand(ship, enemy, roomState, DT);
      expect(cmd.activeThreat).toBe('incoming_slug');
      expect(cmd.turn).toBe(0);
      expect(cmd.pitch).toBe(0);
      expect(cmd.turnReason).toBe('none');
      expect(Math.hypot(cmd.strafe, cmd.heave, cmd.rcsForward)).toBeGreaterThan(0.5);
    });

    it('executes enemy-charging jinks with orbital bias vs nearby Dreadnought and avoids asteroids', () => {
      const body = new RigidBody('corvette');
      body.pos = { x: 0, y: 0, z: 0 };
      const ship = { id: 'alpha', hullClass: 'corvette', body, sensorsOnline: true, targetAvailable: true };

      const enemyBody = new RigidBody('dreadnought');
      enemyBody.pos = { x: 800, y: 0, z: 0 };
      const enemy = {
        id: 'omega',
        hullClass: 'dreadnought',
        destroyed: false,
        hullHp: 2400,
        body: enemyBody,
        weaponsOnline: true,
        weapons: { charging: true, chargeProgress: 0.5 },
      };

      const roomState = {
        sector: {
          arenaRadius: 5250,
          gravityWells: [],
          asteroidFragments: [],
          asteroids: [
            // Block +Y and -Y closely so heuristic checks safe perpendicular (-/+Z heave or fallback)
            { id: 'ast_y1', pos: { x: 0, y: 120, z: 0 }, radius: 110, destroyed: false },
          ],
        },
        projectiles: [],
      };

      const cmd1 = computeAutoDodgeCommand(ship, enemy, roomState, DT);
      expect(cmd1.activeThreat).toBe('enemy_charging');
      expect(cmd1.turn).toBe(0);
      expect(cmd1.pitch).toBe(0);
      expect(cmd1.turnReason).toBe('none');
      expect(Math.hypot(cmd1.strafe, cmd1.heave, cmd1.rcsForward)).toBeGreaterThan(0.4);

      // Crossing 0.85 charge snaps jink flip sign
      const prevFlip = ship._autoDodgeFlipSign || 1;
      enemy.weapons.chargeProgress = 0.88;
      computeAutoDodgeCommand(ship, enemy, roomState, DT);
      expect(ship._autoDodgeFlipSign).toBe(-prevFlip);
    });

    it('steers away from broken thruster axis and falls back safely when idle without enemy lock', () => {
      const body = new RigidBody('corvette');
      body.thrusters.bowPort.health = 0;
      body.thrusters.sternPort.health = 0;

      const ship = { id: 'alpha', hullClass: 'corvette', body, sensorsOnline: false, targetAvailable: false };
      const cmd = computeAutoDodgeCommand(ship, null, null, 0.2);
      expect(cmd.activeThreat).toBe('weave');
      // Starboard positive strafe uses bowPort + sternPort (0 HP), so strafe must not rely on broken +Y bank
      expect(cmd.strafe).toBeLessThanOrEqual(0);
    });

    it('suppresses reverse rcsForward when both front RCS jets are destroyed', () => {
      const body = new RigidBody('corvette');
      body.pos = { x: 0, y: 0, z: 0 };
      body.vel = { x: 0, y: 0, z: 0 };
      body.angle = 0;
      body.thrusters.bowPort.health = 0;
      body.thrusters.bowStarboard.health = 0;

      const ship = { id: 'alpha', hullClass: 'corvette', body, sensorsOnline: true, targetAvailable: true };
      const enemyBody = new RigidBody('corvette');
      enemyBody.pos = { x: 0, y: 600, z: 0 };
      const enemy = { id: 'omega', hullClass: 'corvette', destroyed: false, hullHp: 600, body: enemyBody, weaponsOnline: true, weapons: {} };
      const roomState = {
        sector: {
          arenaRadius: 5250,
          gravityWells: [],
          asteroidFragments: [],
          asteroids: [
            { id: 'ast_fwd', pos: { x: 180, y: 0, z: 0 }, radius: 100, destroyed: false },
          ],
        },
        projectiles: [
          {
            id: 'slug_rev',
            type: 'railgun',
            shooterId: 'omega',
            pos: { x: 0, y: 1200, z: 0 },
            vel: { x: 0, y: -900, z: 0 },
            radius: 9,
            destroyed: false,
          },
        ],
      };

      const cmd = computeAutoDodgeCommand(ship, enemy, roomState, DT);
      expect(cmd.rcsForward).toBeGreaterThanOrEqual(0);
    });
  });

  describe('4. Auto-Dodge Mutual Exclusivity & Gating (RigidBody & GameRoom)', () => {
    it('enforces mutual exclusivity between autoDodge, autoOrientMode, and turnAndBurn on RigidBody', () => {
      const b = new RigidBody('corvette');
      b.setAutoOrientMode('target');
      expect(b.autoOrientMode).toBe('target');

      // Enabling autoDodge cancels autoOrientMode & turnAndBurn
      b.startAutoDodge();
      expect(b.autoDodge).toBe(true);
      expect(b.autoOrientMode).toBeNull();
      expect(b.turnAndBurn).toBe(false);

      // Enabling Face Enemy cancels autoDodge
      b.setAutoOrientMode('target');
      expect(b.autoOrientMode).toBe('target');
      expect(b.autoDodge).toBe(false);

      // Enabling autoDodge then Turn & Burn cancels autoDodge
      b.startAutoDodge();
      expect(b.autoDodge).toBe(true);
      b.vel = { x: 100, y: 0, z: 0 };
      b.startTurnAndBurn();
      expect(b.turnAndBurn).toBe(true);
      expect(b.autoDodge).toBe(false);
    });

    it('cancels autoDodge on manual helm steering/translation and when RCS power is 0 in GameRoom', () => {
      const room = new GameRoom({ id: 'autododge_room', seed: 11, aiEnabled: false });
      room.configureDrydock('alpha', { hullClass: 'corvette' });
      room.configureDrydock('omega', { hullClass: 'dreadnought' });
      room.startMatch(11);
      room.addPlayer('h_alpha', 'HelmAlpha', { team: 'alpha', station: 'helm' });

      const alpha = room.ships.alpha;
      const omega = room.ships.omega;
      alpha.body.pos = { x: -1200, y: 0, z: 0 };
      omega.body.pos = { x: 1200, y: 0, z: 0 };
      omega.weapons.charging = true;
      omega.weapons.chargeProgress = 0.6;

      // Turn on Face Enemy first, then Auto-Dodge -> Face Enemy turns off
      room.handleClientMessage('h_alpha', { type: 'helm_input', toggleAutoOrient: 'target' });
      expect(alpha.body.autoOrientMode).toBe('target');

      room.handleClientMessage('h_alpha', { type: 'helm_input', toggleAutoDodge: true });
      expect(alpha.body.autoDodge).toBe(true);
      expect(alpha.body.autoOrientMode).toBeNull();
      expect(alpha.body.turnAndBurn).toBe(false);

      // Step room: snapshot exposes autoDodge and ship starts translating via RCS
      room.step(DT);
      const snap = room.getSnapshot();
      expect(snap.ships.alpha.autoDodge).toBe(true);

      // Activating Auto-Orient turns off Auto-Dodge
      room.handleClientMessage('h_alpha', { type: 'helm_input', toggleAutoOrient: 'prograde' });
      expect(alpha.body.autoOrientMode).toBe('prograde');
      expect(alpha.body.autoDodge).toBe(false);

      // Enable Auto-Dodge again, then send manual heave -> cancels Auto-Dodge
      room.handleClientMessage('h_alpha', { type: 'helm_input', toggleAutoDodge: true });
      expect(alpha.body.autoDodge).toBe(true);
      room.handleClientMessage('h_alpha', { type: 'helm_input', heave: 1.0 });
      expect(alpha.body.autoDodge).toBe(false);

      // Enable Auto-Dodge, then unpower all RCS -> update cancels autoDodge
      room.handleClientMessage('h_alpha', { type: 'helm_input', toggleAutoDodge: true });
      expect(alpha.body.autoDodge).toBe(true);
      alpha.body.update(DT, 0, 1, 1);
      expect(alpha.body.autoDodge).toBe(false);
    });
  });

  describe('5. Heading Preservation & Conservatively Gated Turn-Override Triggers', () => {
    const emptySector = (extra = {}) => ({
      arenaRadius: ARENA_RADIUS,
      gravityWells: [],
      asteroids: [],
      asteroidFragments: [],
      ...extra,
    });

    it('holds heading (turn === 0, pitch === 0) and uses pure strafe/heave when facing enemy across weave, enemy_charging, and incoming_slug', () => {
      const body = new RigidBody('corvette');
      body.pos = { x: 0, y: 0, z: 0 };
      body.vel = { x: 0, y: 0, z: 0 };
      body.angle = 0;

      const ship = { id: 'alpha', hullClass: 'corvette', body, sensorsOnline: true, targetAvailable: true };
      const enemyBody = new RigidBody('frigate');
      enemyBody.pos = { x: 2000, y: 0, z: 0 };
      const enemy = {
        id: 'omega',
        hullClass: 'frigate',
        destroyed: false,
        hullHp: 1200,
        body: enemyBody,
        weaponsOnline: true,
        weapons: { charging: false, chargeProgress: 0 },
      };
      const room = { sector: emptySector(), projectiles: [] };

      for (let i = 0; i < 6; i++) {
        const cmd = computeAutoDodgeCommand(ship, enemy, room, 0.15);
        expect(cmd.activeThreat).toBe('weave');
        expect(cmd.turn).toBe(0);
        expect(cmd.pitch).toBe(0);
        expect(cmd.turnReason).toBe('none');
        expect(Math.abs(cmd.rcsForward)).toBeLessThan(0.05);
        expect(Math.hypot(cmd.strafe, cmd.heave)).toBeGreaterThan(0.4);
      }

      enemy.weapons.charging = true;
      enemy.weapons.chargeProgress = 0.6;
      const chargeCmd = computeAutoDodgeCommand(ship, enemy, room, DT);
      expect(chargeCmd.activeThreat).toBe('enemy_charging');
      expect(chargeCmd.turn).toBe(0);
      expect(chargeCmd.pitch).toBe(0);
      expect(chargeCmd.turnReason).toBe('none');
      expect(Math.abs(chargeCmd.rcsForward)).toBeLessThan(0.05);
      expect(Math.hypot(chargeCmd.strafe, chargeCmd.heave)).toBeGreaterThan(0.6);

      room.projectiles.push({
        id: 'slug_face',
        type: 'railgun',
        shooterId: 'omega',
        pos: { x: 1800, y: 12, z: 0 },
        vel: { x: -900, y: 0, z: 0 },
        radius: 9,
        destroyed: false,
      });
      const slugCmd = computeAutoDodgeCommand(ship, enemy, room, DT);
      expect(slugCmd.activeThreat).toBe('incoming_slug');
      expect(slugCmd.turn).toBe(0);
      expect(slugCmd.pitch).toBe(0);
      expect(slugCmd.turnReason).toBe('none');
      expect(slugCmd.strafe).toBeLessThan(-0.9);
      expect(Math.abs(slugCmd.rcsForward)).toBeLessThan(0.05);
    });

    it('holds Battlestar broadside (angle = -PI/2) without turning and evades via rcsForward + heave', () => {
      const body = new RigidBody('battlestar');
      body.pos = { x: 0, y: 0, z: 0 };
      body.vel = { x: 0, y: 0, z: 0 };
      body.angle = -Math.PI / 2;

      const ship = { id: 'alpha', hullClass: 'battlestar', body, sensorsOnline: true, targetAvailable: true };
      const enemyBody = new RigidBody('dreadnought');
      enemyBody.pos = { x: 2500, y: 0, z: 0 };
      const enemy = {
        id: 'omega',
        hullClass: 'dreadnought',
        destroyed: false,
        hullHp: 2400,
        body: enemyBody,
        weaponsOnline: true,
        weapons: { charging: false, chargeProgress: 0 },
      };
      const room = { sector: emptySector(), projectiles: [] };

      const weaveCmd = computeAutoDodgeCommand(ship, enemy, room, 0.25);
      expect(weaveCmd.turn).toBe(0);
      expect(weaveCmd.pitch).toBe(0);
      expect(weaveCmd.turnReason).toBe('none');
      expect(Math.abs(weaveCmd.strafe)).toBeLessThan(0.05);
      expect(Math.hypot(weaveCmd.rcsForward, weaveCmd.heave)).toBeGreaterThan(0.4);

      enemy.weapons.charging = true;
      enemy.weapons.chargeProgress = 0.7;
      const chargeCmd = computeAutoDodgeCommand(ship, enemy, room, 0.25);
      expect(chargeCmd.turn).toBe(0);
      expect(chargeCmd.pitch).toBe(0);
      expect(chargeCmd.turnReason).toBe('none');
      expect(Math.abs(chargeCmd.strafe)).toBeLessThan(0.05);
      expect(Math.hypot(chargeCmd.rcsForward, chargeCmd.heave)).toBeGreaterThan(0.6);

      room.projectiles.push({
        id: 'slug_broadside',
        type: 'railgun',
        shooterId: 'omega',
        pos: { x: 2000, y: 0, z: 12 },
        vel: { x: -900, y: 0, z: 0 },
        radius: 9,
        destroyed: false,
      });
      const slugCmd = computeAutoDodgeCommand(ship, enemy, room, DT);
      expect(slugCmd.activeThreat).toBe('incoming_slug');
      expect(slugCmd.turn).toBe(0);
      expect(slugCmd.pitch).toBe(0);
      expect(slugCmd.turnReason).toBe('none');
      expect(slugCmd.heave).toBeLessThan(-0.9);
      expect(Math.abs(slugCmd.strafe)).toBeLessThan(0.05);
    });

    it('holds heading for healthy Dreadnought and Battlestar facing an unavoidable center-mass slug', () => {
      for (const hullClass of ['dreadnought', 'battlestar']) {
        const body = new RigidBody(hullClass);
        body.pos = { x: 0, y: 0, z: 0 };
        body.vel = { x: 0, y: 0, z: 0 };
        body.angle = 0;

        const ship = { id: 'alpha', hullClass, body, sensorsOnline: true, targetAvailable: true };
        const enemyBody = new RigidBody('frigate');
        enemyBody.pos = { x: 2500, y: 0, z: 0 };
        const enemy = { id: 'omega', hullClass: 'frigate', destroyed: false, hullHp: 1200, body: enemyBody, weaponsOnline: true, weapons: {} };
        const room = {
          sector: emptySector(),
          projectiles: [{
            id: `slug_${hullClass}`,
            type: 'railgun',
            shooterId: 'omega',
            pos: { x: 900, y: 0, z: 0 },
            vel: { x: -900, y: 0, z: 0 },
            radius: 9,
            destroyed: false,
          }],
        };

        const cmd = computeAutoDodgeCommand(ship, enemy, room, DT);
        expect(cmd.activeThreat).toBe('incoming_slug');
        expect(cmd.turn).toBe(0);
        expect(cmd.pitch).toBe(0);
        expect(cmd.turnReason).toBe('none');
      }
    });

    it('Trigger 1 (damaged_jets): holds heading when only one lateral side is dead, turns toward healthy axis when lateral + vertical evasion axes are crippled', () => {
      // Case A: Only starboard-pushing lateral banks dead (bowPort + sternPort), Port & Heave healthy -> holds heading
      const oneSideBody = new RigidBody('corvette');
      oneSideBody.thrusters.bowPort.health = 0;
      oneSideBody.thrusters.sternPort.health = 0;
      const oneSideShip = { id: 'alpha', hullClass: 'corvette', body: oneSideBody, sensorsOnline: true, targetAvailable: true };
      const enemyBody = new RigidBody('corvette');
      enemyBody.pos = { x: 1800, y: 0, z: 0 };
      const enemy = { id: 'omega', hullClass: 'corvette', destroyed: false, hullHp: 600, body: enemyBody, weaponsOnline: true, weapons: {} };
      const roomClear = { sector: emptySector(), projectiles: [] };

      for (let i = 0; i < 6; i++) {
        const cmd = computeAutoDodgeCommand(oneSideShip, enemy, roomClear, 0.25);
        expect(cmd.turn).toBe(0);
        expect(cmd.pitch).toBe(0);
        expect(cmd.turnReason).toBe('none');
      }

      // Case B: Starboard + dorsal/ventral crippled and Port (-Y) blocked by asteroid -> bestPerpCap < 0.25, turns healthy -Y toward +Y
      const crippledBody = new RigidBody('corvette');
      crippledBody.thrusters.bowPort.health = 0;
      crippledBody.thrusters.sternPort.health = 0;
      crippledBody.thrusters.bowDorsal.health = 0;
      crippledBody.thrusters.sternDorsal.health = 0;
      crippledBody.thrusters.bowVentral.health = 0;
      crippledBody.thrusters.sternVentral.health = 0;
      const crippledShip = { id: 'alpha2', hullClass: 'corvette', body: crippledBody, sensorsOnline: true, targetAvailable: true };
      const roomBlocked = {
        sector: emptySector({
          asteroids: [{ id: 'block_port', pos: { x: 0, y: -150, z: 0 }, radius: 100, destroyed: false }],
        }),
        projectiles: [],
      };

      const cmdCrippled = computeAutoDodgeCommand(crippledShip, enemy, roomBlocked, 0.4);
      expect(cmdCrippled.turnReason).toBe('damaged_jets');
      expect(Math.abs(cmdCrippled.turn)).toBeGreaterThan(0.1);
    });

    it('Trigger 2 (urgent_slug) Subcase 2A: turns when slugPerpWorld jets are crippled and alternate healthy jets can clear in time', () => {
      const body = new RigidBody('corvette');
      body.pos = { x: 0, y: 0, z: 0 };
      body.vel = { x: 0, y: 0, z: 0 };
      body.angle = 0;
      body.thrusters.bowPort.health = 0;
      body.thrusters.sternPort.health = 0;
      body.thrusters.bowDorsal.health = 0;
      body.thrusters.sternDorsal.health = 0;
      body.thrusters.bowVentral.health = 0;
      body.thrusters.sternVentral.health = 0;

      const ship = { id: 'alpha', hullClass: 'corvette', body, sensorsOnline: true, targetAvailable: true };
      const enemyBody = new RigidBody('frigate');
      enemyBody.pos = { x: 3000, y: 0, z: 0 };
      const enemy = { id: 'omega', hullClass: 'frigate', destroyed: false, hullHp: 1200, body: enemyBody, weaponsOnline: true, weapons: {} };
      const room = {
        sector: emptySector(),
        projectiles: [{
          id: 'slug_2a',
          type: 'railgun',
          shooterId: 'omega',
          pos: { x: 2700, y: -10, z: 0 },
          vel: { x: -900, y: 0, z: 0 },
          radius: 9,
          destroyed: false,
        }],
      };

      const cmd = computeAutoDodgeCommand(ship, enemy, room, DT);
      expect(cmd.activeThreat).toBe('incoming_slug');
      expect(cmd.turnReason).toBe('urgent_slug');
      expect(Math.abs(cmd.turn)).toBeGreaterThan(0.1);
    });

    it('Trigger 2 (urgent_slug) Subcase 2B: broadside capsule hulls (Frigate and Dreadnought) turn edge-on for a grazing tip slug', () => {
      for (const [hullClass, tipX, startY] of [['frigate', 120, 900], ['dreadnought', 140, 1800]]) {
        const body = new RigidBody(hullClass);
        body.pos = { x: 0, y: 0, z: 0 };
        body.vel = { x: 0, y: 0, z: 0 };
        body.angle = 0;

        const ship = { id: 'alpha', hullClass, body, sensorsOnline: true, targetAvailable: true };
        const enemyBody = new RigidBody('frigate');
        enemyBody.pos = { x: 0, y: 2200, z: 0 };
        const enemy = { id: 'omega', hullClass: 'frigate', destroyed: false, hullHp: 1200, body: enemyBody, weaponsOnline: true, weapons: {} };
        const room = {
          sector: emptySector(),
          projectiles: [{
            id: `slug_2b_${hullClass}`,
            type: 'railgun',
            shooterId: 'omega',
            pos: { x: tipX, y: startY, z: 0 },
            vel: { x: 0, y: -900, z: 0 },
            radius: 9,
            destroyed: false,
          }],
        };

        const cmd = computeAutoDodgeCommand(ship, enemy, room, DT);
        expect(cmd.activeThreat).toBe('incoming_slug');
        expect(cmd.turnReason).toBe('urgent_slug');
        expect(Math.abs(cmd.turn)).toBeGreaterThan(0.1);
      }
    });

    it('Trigger 3 (hazard_escape): triggers for imminent asteroid with mainDrive, deep black-hole gravity trap, and arena-rim breach, while ignoring benign asteroids', () => {
      // 1. Imminent asteroid collision with mainDrive throttling into it
      const astBody = new RigidBody('corvette');
      astBody.pos = { x: 0, y: 0, z: 0 };
      astBody.vel = { x: 260, y: 0, z: 0 };
      astBody.angle = 0;
      astBody.mainDrive.throttle = 1.0;
      const astShip = { id: 'alpha', hullClass: 'corvette', body: astBody, sensorsOnline: false, targetAvailable: false };
      const astRoom = {
        sector: emptySector({
          asteroids: [{ id: 'ast_hit', pos: { x: 320, y: 0, z: 0 }, radius: 140, destroyed: false }],
        }),
        projectiles: [],
      };
      const astCmd = computeAutoDodgeCommand(astShip, null, astRoom, DT);
      expect(astCmd.turnReason).toBe('hazard_escape');
      expect(Math.abs(astCmd.turn)).toBeGreaterThan(0.1);

      // 2. Deep black-hole gravity trap
      const bhBody = new RigidBody('dreadnought');
      bhBody.pos = { x: 0, y: 0, z: 0 };
      bhBody.vel = { x: 120, y: 0, z: 0 };
      bhBody.angle = 0;
      const bhShip = { id: 'alpha_bh', hullClass: 'dreadnought', body: bhBody, sensorsOnline: false, targetAvailable: false };
      const bhRoom = {
        sector: emptySector({
          gravityWells: [{ pos: { x: 320, y: 0, z: 0 }, mass: 1500, wormholeRadius: 100, pullRadius: 1500 }],
        }),
        projectiles: [],
      };
      const bhCmd = computeAutoDodgeCommand(bhShip, null, bhRoom, DT);
      expect(bhCmd.turnReason).toBe('hazard_escape');
      expect(Math.abs(bhCmd.turn)).toBeGreaterThan(0.1);

      // 3. Arena-rim breach
      const rimBody = new RigidBody('corvette');
      rimBody.pos = { x: ARENA_RADIUS * 0.94, y: 0, z: 0 };
      rimBody.vel = { x: 240, y: 0, z: 0 };
      rimBody.angle = 0;
      const rimShip = { id: 'alpha_rim', hullClass: 'corvette', body: rimBody, sensorsOnline: false, targetAvailable: false };
      const rimCmd = computeAutoDodgeCommand(rimShip, null, { sector: emptySector(), projectiles: [] }, DT);
      expect(rimCmd.turnReason).toBe('hazard_escape');
      expect(Math.abs(rimCmd.turn)).toBeGreaterThan(0.1);

      // 4. Benign nearby asteroid (flyby with generous clearance) keeps turn === 0, pitch === 0
      const safeBody = new RigidBody('corvette');
      safeBody.pos = { x: 0, y: 0, z: 0 };
      safeBody.vel = { x: 180, y: 0, z: 0 };
      safeBody.angle = 0;
      const safeShip = { id: 'alpha_safe', hullClass: 'corvette', body: safeBody, sensorsOnline: false, targetAvailable: false };
      const safeRoom = {
        sector: emptySector({
          asteroids: [{ id: 'ast_benign', pos: { x: 300, y: 400, z: 0 }, radius: 100, destroyed: false }],
        }),
        projectiles: [],
      };
      const safeCmd = computeAutoDodgeCommand(safeShip, null, safeRoom, DT);
      expect(safeCmd.turn).toBe(0);
      expect(safeCmd.pitch).toBe(0);
      expect(safeCmd.turnReason).toBe('none');
    });

    it('keeps turn === 0 when all rotational yaw jets are dead even under trigger conditions', () => {
      // 1. Dead yaw jets on arena-rim breach never command yaw (turn === 0), and if pitch jets are also dead -> turnReason === 'none'
      const body = new RigidBody('corvette', { modules: { helm: 'none' } });
      body.pos = { x: ARENA_RADIUS * 0.95, y: 0, z: 0 };
      body.vel = { x: 240, y: 0, z: 0 };
      body.angle = 0;
      body.thrusters.bowPort.health = 0;
      body.thrusters.sternStarboard.health = 0;
      body.thrusters.bowStarboard.health = 0;
      body.thrusters.sternPort.health = 0;

      const ship = { id: 'alpha', hullClass: 'corvette', body, sensorsOnline: false, targetAvailable: false };
      const pitchOnlyCmd = computeAutoDodgeCommand(ship, null, { sector: emptySector(), projectiles: [] }, DT);
      expect(pitchOnlyCmd.turn).toBe(0);

      body.thrusters.bowDorsal.health = 0;
      body.thrusters.sternDorsal.health = 0;
      body.thrusters.bowVentral.health = 0;
      body.thrusters.sternVentral.health = 0;
      const allDeadCmd = computeAutoDodgeCommand(ship, null, { sector: emptySector(), projectiles: [] }, DT);
      expect(allDeadCmd.turn).toBe(0);
      expect(allDeadCmd.pitch).toBe(0);
      expect(allDeadCmd.turnReason).toBe('none');

      // 2. Dead yaw jets on Subcase 2B broadside capsule hull keep turn === 0 and turnReason === 'none'
      const frig = new RigidBody('frigate', { modules: { helm: 'none' } });
      frig.angle = 0;
      frig.thrusters.bowPort.health = 0;
      frig.thrusters.sternStarboard.health = 0;
      frig.thrusters.bowStarboard.health = 0;
      frig.thrusters.sternPort.health = 0;
      const frigShip = { id: 'frig_dead_yaw', hullClass: 'frigate', body: frig, sensorsOnline: true, targetAvailable: true };
      const slugCmd = computeAutoDodgeCommand(frigShip, null, {
        sector: emptySector(),
        projectiles: [{
          id: 'slug_dead_yaw',
          type: 'railgun',
          shooterId: 'omega',
          pos: { x: 120, y: 900, z: 0 },
          vel: { x: 0, y: -900, z: 0 },
          radius: 9,
          destroyed: false,
        }],
      }, DT);
      expect(slugCmd.turn).toBe(0);
      expect(slugCmd.turnReason).toBe('none');
    });

    it('maintains hysteresis stability across enter/exit boundaries and reserves strafe headroom so RigidBody produces yaw torque', () => {
      // Hysteresis check on arena rim
      const body = new RigidBody('corvette');
      body.pos = { x: ARENA_RADIUS * 0.94, y: 0, z: 0 };
      body.vel = { x: 240, y: 0, z: 0 };
      body.angle = 0;
      const ship = { id: 'alpha', hullClass: 'corvette', body, sensorsOnline: false, targetAvailable: false };
      const room = { sector: emptySector(), projectiles: [] };

      const enterCmd = computeAutoDodgeCommand(ship, null, room, 0.05);
      expect(enterCmd.turnReason).toBe('hazard_escape');
      expect(Math.abs(enterCmd.turn)).toBeGreaterThan(0.1);
      expect(Math.abs(enterCmd.strafe)).toBeLessThanOrEqual(0.65);

      // Brief flicker below rim velocity threshold while holdTimer > 0 holds turnReason
      body.vel.x = 5;
      const holdCmd = computeAutoDodgeCommand(ship, null, room, 0.10);
      expect(holdCmd.turnReason).toBe('hazard_escape');
      expect(Math.abs(holdCmd.turn)).toBeGreaterThan(0.1);
      expect(Math.abs(holdCmd.strafe)).toBeLessThanOrEqual(0.65);

      // Move well inside arena and advance past holdTimer -> exits cleanly
      body.pos = { x: ARENA_RADIUS * 0.70, y: 0, z: 0 };
      body.vel = { x: 0, y: 0, z: 0 };
      const exitCmd = computeAutoDodgeCommand(ship, null, room, 0.40);
      expect(exitCmd.turnReason).toBe('none');
      expect(exitCmd.turn).toBe(0);

      // Headroom reservation check in RigidBody: Trigger 2B broadside Frigate
      const frig = new RigidBody('frigate');
      frig.pos = { x: 0, y: 0, z: 0 };
      frig.vel = { x: 0, y: 0, z: 0 };
      frig.angle = 0;
      frig.startAutoDodge();
      const frigShip = { id: 'frig', hullClass: 'frigate', body: frig, sensorsOnline: true, targetAvailable: true };
      const slugRoom = {
        sector: emptySector(),
        projectiles: [{
          id: 'slug_headroom',
          type: 'railgun',
          shooterId: 'omega',
          pos: { x: 120, y: 900, z: 0 },
          vel: { x: 0, y: -900, z: 0 },
          radius: 9,
          destroyed: false,
        }],
      };
      const dodgeCmd = computeAutoDodgeCommand(frigShip, null, slugRoom, DT);
      expect(Math.abs(dodgeCmd.turn)).toBeGreaterThan(0.1);
      expect(Math.abs(dodgeCmd.strafe)).toBeLessThanOrEqual(0.65);

      frig.commandPilot({
        strafe: dodgeCmd.strafe,
        heave: dodgeCmd.heave,
        rcsForward: dodgeCmd.rcsForward,
        turn: dodgeCmd.turn,
        pitch: dodgeCmd.pitch,
        _fromAutoDodge: true,
      });
      frig.update(DT);
      expect(Math.abs(frig.omega)).toBeGreaterThan(0);
    });
  });
});
