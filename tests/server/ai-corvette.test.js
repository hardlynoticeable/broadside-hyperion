import { describe, it, expect } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import { AIEngineer, selectOptimalSubsystemTarget } from '../../src/server/ai-crew.js';

const DT = 1 / 60;

describe('Corvette AI Crew', () => {
  it('Corvette AI aligns bow for fixed railgun, fires railgun_fired without mainGun: true, and never emits laser_fired', () => {
    const room = new GameRoom({ id: 'ai_corv_duel', seed: 1337, aiEnabled: true });
    room.configureDrydock('alpha', { hullClass: 'rocinante' });
    room.configureDrydock('omega', { hullClass: 'nebulon_b' });
    room.startMatch(1337);
    room.sector.gravityWells = [];
    room.sector.asteroids = [];

    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    alpha.body.pos = { x: -700, y: 0, z: 0 };
    alpha.body.angle = Math.PI * 0.6; // starts off-axis so AIHelm must align bow
    omega.body.pos = { x: 700, y: 0, z: 0 };
    omega.body.angle = Math.PI;

    const alphaEvents = [];
    for (let i = 0; i < 600; i++) {
      room.step(DT);
      const snap = room.getSnapshot();
      for (const ev of snap.events) {
        if (ev.shipId === 'alpha') alphaEvents.push(ev);
      }
      if (alpha.destroyed || omega.destroyed) break;
    }

    const alphaLasers = alphaEvents.filter(e => e.type === 'laser_fired');
    const alphaRailguns = alphaEvents.filter(e => e.type === 'railgun_fired');

    expect(alphaLasers).toHaveLength(0);
    expect(alphaRailguns.length).toBeGreaterThan(0);
    for (const ev of alphaRailguns) {
      expect(ev.mainGun).toBeUndefined();
    }
  });

  it('Corvette AIEngineer never boosts or assigns repair drones to weapons_laser and skips weapons_laser on enemy corvettes', () => {
    const room = new GameRoom({ id: 'ai_corv_eng', seed: 99, aiEnabled: false });
    room.configureDrydock('alpha', { hullClass: 'rocinante' });
    room.configureDrydock('omega', { hullClass: 'rocinante' });
    room.startMatch(99);

    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    alpha.weapons.laserHardware.health = 10; // simulate stale value; Corvette must still ignore it
    alpha.weapons.railgunHardware.health = 100;
    alpha.body.mainDrive.health = 100;

    // Step AIEngineer across multiple action slots
    for (let i = 0; i < 600; i++) {
      AIEngineer.update(alpha, omega, room, DT);
      expect(alpha.grid.boostedSystems.has('weapons_laser')).toBe(false);
      for (const d of alpha.drones.drones) {
        expect(d.target).not.toBe('weapons_laser');
      }
    }

    // selectOptimalSubsystemTarget skips weapons_laser and hyperspace when enemy is a corvette
    omega.weapons.railgunHardware.health = 0;
    omega.body.mainDrive.health = 0;
    omega.hyperspace.state = 'charging'; // even if forced, Corvette has no hyperspace drive
    const sub = selectOptimalSubsystemTarget(alpha, omega, 'brawler');
    expect(sub).not.toBe('weapons_laser');
    expect(sub).not.toBe('hyperspace');
    expect(sub).toBe('weapons_flak');
  });

  it('Corvette AIEngineer never boosts or assigns repair drones to hyperspace', () => {
    const room = new GameRoom({ id: 'ai_corv_no_hs', seed: 101, aiEnabled: false });
    room.configureDrydock('alpha', { hullClass: 'rocinante' });
    room.configureDrydock('omega', { hullClass: 'rocinante' });
    room.startMatch(101);

    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    alpha.hyperspace.state = 'charging'; // stale forced state must still be ignored by AIEngineer
    alpha.hyperspace.health = 10;
    alpha.weapons.railgunHardware.health = 100;
    alpha.weapons.torpedoHardware.health = 100;
    alpha.weapons.flakHardware.health = 100;
    alpha.body.mainDrive.health = 100;

    for (let i = 0; i < 600; i++) {
      AIEngineer.update(alpha, omega, room, DT);
      expect(alpha.grid.boostedSystems.has('hyperspace')).toBe(false);
      for (const d of alpha.drones.drones) {
        expect(d.target).not.toBe('hyperspace');
      }
    }
  });
});
