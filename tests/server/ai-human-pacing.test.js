/**
 * Human-paced AI crew: gunner decisions every 0.6 s, one engineer action per 1.0 s (0.5 s in a meltdown).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import {
  AIWeapons,
  AIEngineer,
  AI_GUNNER_DECISION_INTERVAL_SEC,
  AI_ENGINEER_ACTION_INTERVAL_SEC,
  AI_ENGINEER_ACTION_URGENT_SEC,
  AI_ENGINEER_REROUTE_INTERVAL_SEC,
  AI_ENGINEER_REROUTE_URGENT_SEC,
} from '../../src/server/ai-crew.js';

const DT = 1 / 60;

function makeRoom(seed, id) {
  const room = new GameRoom({ id, seed, aiEnabled: false });
  room.startMatch(seed);
  return room;
}

function placeDuel(room, dist) {
  const alpha = room.ships.alpha;
  const omega = room.ships.omega;
  alpha.body.pos = { x: 0, y: 0, z: 0 };
  alpha.body.vel = { x: 0, y: 0, z: 0 };
  alpha.body.angle = 0;
  alpha.body.pitch = 0;
  alpha.body.rollAngle = 0;
  omega.body.pos = { x: dist, y: 0, z: 0 };
  omega.body.vel = { x: 0, y: 0, z: 0 };
  alpha.targetAvailable = true;
  alpha.sensorsOnline = true;
  room.projectiles = [];
  room.events = [];
  room.sector.asteroids = [];
  room.sector.asteroidFragments = [];
  room.sector.munitionsDerelict = null;
  alpha.weapons.updateTurrets(DT, alpha.body, 0, 0, dist, alpha.powerMap);
  return { alpha, omega };
}

describe('constants', () => {
  it('exports the pacing constants and keeps the reroute aliases', () => {
    expect(AI_GUNNER_DECISION_INTERVAL_SEC).toBe(0.6);
    expect(AI_ENGINEER_ACTION_INTERVAL_SEC).toBe(1.0);
    expect(AI_ENGINEER_ACTION_URGENT_SEC).toBe(0.5);
    expect(AI_ENGINEER_REROUTE_INTERVAL_SEC).toBe(AI_ENGINEER_ACTION_INTERVAL_SEC);
    expect(AI_ENGINEER_REROUTE_URGENT_SEC).toBe(AI_ENGINEER_ACTION_URGENT_SEC);
  });
});

describe('T2: AIWeapons decision ticks', () => {
  let room;
  let alpha;
  let omega;

  beforeEach(() => {
    room = makeRoom(77, 'pace_gunner');
    ({ alpha, omega } = placeDuel(room, 700));
    alpha.powerMap = { ...alpha.powerMap, weapons_flak: 1.0, weapons_laser: 1, weapons_railgun: 1, weapons_torpedo: 1 };
  });

  it('flak waits for the next decision tick, then fires within 0.6 s', () => {
    AIWeapons.update(alpha, omega, room, DT); // first update decides immediately
    alpha.weapons.flakCooldown = 0;
    const torp = {
      id: 'enemy_torp', type: 'torpedo', shooterId: 'omega',
      pos: { x: 0, y: 120, z: 0 }, vel: { x: 0, y: -200, z: 0 }, radius: 8, lifetime: 5,
    };
    room.projectiles.push(torp);
    AIWeapons.update(alpha, omega, room, DT);
    expect(torp.destroyed).toBeFalsy();
    let t = DT;
    while (!torp.destroyed && t < 2) {
      AIWeapons.update(alpha, omega, room, DT);
      t += DT;
    }
    expect(torp.destroyed).toBe(true);
    expect(t).toBeLessThanOrEqual(AI_GUNNER_DECISION_INTERVAL_SEC + 2 * DT);
  });

  it('torpedo launches and railgun releases are spaced at least one decision interval apart', () => {
    const launches = [];
    const releases = [];
    let t = 0;
    for (let i = 0; i < 60 * 10; i++) {
      alpha.weapons.update(DT, alpha.powerMap);
      const ev0 = room.events.length;
      AIWeapons.update(alpha, omega, room, DT);
      t += DT;
      for (const ev of room.events.slice(ev0)) {
        if (ev.type === 'torpedo_launched') launches.push(t);
        if (ev.type === 'railgun_fired') releases.push(t);
      }
      room.projectiles = room.projectiles.filter((p) => p.type === 'torpedo' ? false : true).slice(-4);
    }
    expect(launches.length).toBeGreaterThan(1);
    for (let i = 1; i < launches.length; i++) {
      expect(launches[i] - launches[i - 1]).toBeGreaterThanOrEqual(AI_GUNNER_DECISION_INTERVAL_SEC - 2 * DT);
    }
    for (let i = 1; i < releases.length; i++) {
      expect(releases[i] - releases[i - 1]).toBeGreaterThanOrEqual(AI_GUNNER_DECISION_INTERVAL_SEC - 2 * DT);
    }
  });

  it('lasers keep firing on sustain ticks at cooldown rate', () => {
    const shots = [];
    let t = 0;
    for (let i = 0; i < 60 * 3; i++) {
      alpha.weapons.update(DT, alpha.powerMap);
      room.updateShipTurrets(alpha, omega, DT);
      const n0 = room.projectiles.filter((p) => p.type === 'laser').length;
      AIWeapons.update(alpha, omega, room, DT);
      t += DT;
      if (room.projectiles.filter((p) => p.type === 'laser').length > n0) shots.push(t);
    }
    expect(shots.length).toBeGreaterThanOrEqual(4);
    const gaps = shots.slice(1).map((s, i) => s - shots[i]);
    expect(Math.min(...gaps)).toBeLessThan(AI_GUNNER_DECISION_INTERVAL_SEC);
  });

  it('firing stops the same tick when the enemy is destroyed or sensors are lost', () => {
    for (let i = 0; i < 20; i++) {
      alpha.weapons.update(DT, alpha.powerMap);
      AIWeapons.update(alpha, omega, room, DT);
    }
    expect(alpha.aiWeaponsState.plan).not.toBeNull();
    omega.destroyed = true;
    alpha.weapons.cooldown = 0;
    const n0 = room.projectiles.length;
    AIWeapons.update(alpha, omega, room, DT);
    expect(room.projectiles.length).toBe(n0);
    expect(alpha.aiWeaponsState.plan).toBeNull();

    omega.destroyed = false;
    for (let i = 0; i < 60; i++) {
      alpha.weapons.update(DT, alpha.powerMap);
      AIWeapons.update(alpha, omega, room, DT);
    }
    expect(alpha.aiWeaponsState.plan).not.toBeNull();
    alpha.sensorsOnline = false;
    alpha.weapons.cooldown = 0;
    const n1 = room.projectiles.length;
    AIWeapons.update(alpha, omega, room, DT);
    expect(room.projectiles.length).toBe(n1);
    expect(alpha.aiWeaponsState.plan).toBeNull();
    expect(alpha.weaponsInput?.firingLaser ?? false).toBe(false);
  });
});

describe('T3: AIEngineer action budget', () => {
  it('a stance needing 3 boost changes takes at least 2 s (one change per second)', () => {
    const room = makeRoom(88, 'pace_eng_boost');
    const ship = room.ships.alpha;
    const enemy = room.ships.omega;
    room.sector.asteroids = [];
    ship.body.pos = { x: 0, y: 0, z: 0 };
    ship.body.angle = 0;
    enemy.body.pos = { x: 1500, y: 0, z: 0 };
    ship.hyperspace.state = 'charging';
    ship.weapons.charging = true;
    ship.weapons.chargeProgress = 0.2;
    ship.shields.hp.fore = 30;
    ship.grid.clearBoosts();
    const key = () => [...ship.grid.boostedSystems].sort().join(',');
    const changes = [];
    let last = key();
    let t = 0;
    for (let i = 0; i < 60 * 5; i++) {
      AIEngineer.update(ship, enemy, room, DT);
      t += DT;
      const k = key();
      if (k !== last) {
        changes.push(t);
        last = k;
      }
    }
    expect(ship.grid.boostedSystems.size).toBe(3);
    expect([...ship.grid.boostedSystems].sort()).toEqual(['hyperspace', 'shields_fore', 'weapons_railgun']);
    expect(changes.length).toBe(3);
    expect(changes[2] - changes[0]).toBeGreaterThanOrEqual(2 * AI_ENGINEER_ACTION_INTERVAL_SEC - 3 * DT);
    for (let i = 1; i < changes.length; i++) {
      expect(changes[i] - changes[i - 1]).toBeGreaterThanOrEqual(AI_ENGINEER_ACTION_INTERVAL_SEC - 2 * DT);
    }
  });

  it('two damaged subsystems get their drones at least 1 s apart', () => {
    const room = makeRoom(89, 'pace_eng_drone');
    const ship = room.ships.alpha;
    const enemy = room.ships.omega;
    ship.aiTactical = { stance: 'railgun_sniper', distEnemy: 2000 };
    for (const k of ['weapons_railgun', 'main_drive', 'rcs_thrusters']) ship.grid.setSystemBoost(k, true);
    ship.weapons.railgunHardware.health = 40;
    ship.weapons.laserHardware.health = 40;
    const tasked = () => ship.drones.drones.filter((d) => d.state !== 'idle' && d.targetType === 'subsystem').length;
    const times = [];
    let last = 0;
    let t = 0;
    for (let i = 0; i < 60 * 4; i++) {
      AIEngineer.update(ship, enemy, room, DT);
      t += DT;
      const n = tasked();
      if (n > last) times.push(t);
      last = n;
    }
    expect(times.length).toBe(2);
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(AI_ENGINEER_ACTION_INTERVAL_SEC - 2 * DT);
  });

  it('an uncooled reactor reroutes on the urgent 0.5 s budget, then the next action follows 0.5 s later', () => {
    const room = makeRoom(90, 'pace_eng_melt');
    const ship = room.ships.alpha;
    const enemy = room.ships.omega;
    ship.grid.rotateTile(2, 4);
    for (const [r, c] of [[1, 3], [3, 3], [2, 2], [9, 3]]) ship.grid.damageTile(r, c);
    ship.powerMap = ship.grid.solvePowerFlow();
    expect(ship.powerMap.reactorCooled).toBe(false);
    ship.weapons.railgunHardware.health = 40;
    const before = ship.grid.tiles[2][4].orientation;

    AIEngineer.update(ship, enemy, room, DT);
    expect(ship.grid.tiles[2][4].orientation).not.toBe(before);
    expect(ship.powerMap.reactorCooled).toBe(true);
    expect(ship.aiEngineerState.actionCooldown).toBeCloseTo(AI_ENGINEER_ACTION_URGENT_SEC, 5);
    // Cooldown gate: nothing else within 0.4 s
    for (let i = 0; i < 24; i++) AIEngineer.update(ship, enemy, room, DT);
    expect(ship.drones.drones.some((d) => d.state !== 'idle' && d.target === 'weapons_railgun')).toBe(false);
  });

  it('does not consume the budget when no action is needed', () => {
    const room = makeRoom(91, 'pace_eng_idle');
    const ship = room.ships.alpha;
    const enemy = room.ships.omega;
    ship.grid.clearBoosts();
    ship.powerMap = ship.grid.solvePowerFlow(ship.hull?.maxReactorPower || ship.grid.defaultReactorCap, 0);
    for (let i = 0; i < 30; i++) AIEngineer.update(ship, enemy, room, DT);
    expect(ship.aiEngineerState.actionCooldown).toBe(0);
  });
});
