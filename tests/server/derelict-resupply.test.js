import { describe, it, expect } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import { RigidBody } from '../../src/physics/rigid-body.js';
import { WeaponSystem } from '../../src/combat/weapons.js';
import {
  derelictResupplyGap,
  updateMunitionsDerelict,
  DERELICT_RESUPPLY_RANGE_M,
} from '../../src/world/sector-generator.js';

// Depot surface radius (DERELICT_HIT_RADIUS, weapons.js)
const DEPOT_SURFACE_R = 50;

function makeDepot(x = 0, y = 0) {
  return {
    id: 'derelict_alpha',
    pos: { x, y, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    resupplyRange: DERELICT_RESUPPLY_RANGE_M,
    maxRelativeSpeed: 15,
    requiredTractorTime: 5.0,
    progressByShip: {},
    destroyed: false,
  };
}

function makePlainShip(id, x, y, { vx = 0, reactorOnline = true } = {}) {
  const weapons = new WeaponSystem('frigate');
  weapons.magazine = 2;
  return {
    id,
    pos: { x, y, z: 0 },
    vel: { x: vx, y: 0, z: 0 },
    powerMap: { reactorOnline },
    weapons,
  };
}

// Runs `seconds` of simulation in 0.1 s steps and collects every event
function runFor(derelict, ships, seconds) {
  const events = [];
  const steps = Math.round(seconds / 0.1);
  for (let i = 0; i < steps; i++) {
    events.push(...updateMunitionsDerelict(derelict, ships, 0.1));
  }
  return events;
}

describe('derelictResupplyGap (surface gap, hull-aware)', () => {
  it('plain objects without hull info use the depot centre minus the depot surface radius', () => {
    const depot = makeDepot(0, 0);
    expect(derelictResupplyGap({ pos: { x: 0, y: 145, z: 0 } }, depot)).toBeCloseTo(95, 6);
  });

  it('floors the gap at zero when the hulls touch or overlap', () => {
    const depot = makeDepot(0, 0);
    expect(derelictResupplyGap({ pos: { x: 0, y: 20, z: 0 } }, depot)).toBe(0);
  });

  it('subtracts the sphere contact radius (length * 0.4) for corvette and frigate hulls', () => {
    const body = new RigidBody('frigate');
    body.pos = { x: 0, y: 0, z: 0 };
    const depot = makeDepot(0, 300);
    const expected = 300 - body.length * 0.4 - DEPOT_SURFACE_R;
    expect(derelictResupplyGap(body, depot)).toBeCloseTo(expected, 6);
    // A GameRoom-style entity wraps the body and resolves to the same gap
    expect(derelictResupplyGap({ body, pos: body.pos }, depot)).toBeCloseTo(expected, 6);
  });

  it('uses the dreadnought capsule: bow-on is closer than broadside at the same centre distance', () => {
    const body = new RigidBody('dreadnought');
    body.pos = { x: 0, y: 0, z: 0 };
    body.angle = 0;
    body.pitch = 0;
    body.rollAngle = 0;
    const capsuleR = body.hull.shieldCapsule.radius;

    // Bow-on: the depot sits off the nose. The nearest axis point is the bow end, 148 m away.
    const bowOn = derelictResupplyGap(body, makeDepot(200, 0));
    expect(bowOn).toBeCloseTo(200 - 52 - capsuleR - DEPOT_SURFACE_R, 6);

    // Broadside: the depot sits off the flank, nearest axis point is the centre, 200 m away.
    const broadside = derelictResupplyGap(body, makeDepot(0, 200));
    expect(broadside).toBeCloseTo(200 - capsuleR - DEPOT_SURFACE_R, 6);
    expect(bowOn).toBeLessThan(broadside);
  });
});

describe('updateMunitionsDerelict resupply range (100 m surface gap)', () => {
  it('docks and resupplies at a 95 m gap', () => {
    const depot = makeDepot(0, 0);
    const ship = makePlainShip('ship_95', 0, 145);
    const events = runFor(depot, [ship], 6.0);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      type: 'resupply_complete',
      shipId: 'ship_95',
      amount: 3,
      magazine: 5,
    });
    expect(ship.weapons.magazine).toBe(5);
  });

  it('includes a gap of exactly 100 m', () => {
    const depot = makeDepot(0, 0);
    const ship = makePlainShip('ship_100', 0, 150);
    const events = runFor(depot, [ship], 6.0);
    expect(events).toHaveLength(1);
    expect(ship.weapons.magazine).toBe(5);
  });

  it('never docks at a 105 m gap and reports no status', () => {
    const depot = makeDepot(0, 0);
    const ship = makePlainShip('ship_105', 0, 155);
    const events = runFor(depot, [ship], 6.0);
    expect(events).toHaveLength(0);
    expect(ship.weapons.magazine).toBe(2);
    expect(ship.resupplyStatus).toBeNull();
  });
});

describe('updateMunitionsDerelict full magazine (A3)', () => {
  it('reports full, runs no timer and resupplies nothing when at maxMagazine + 6', () => {
    const depot = makeDepot(0, 0);
    const ship = makePlainShip('ship_full', 0, 100);
    ship.weapons.magazine = ship.weapons.maxMagazine + 6;
    const events = runFor(depot, [ship], 6.0);
    expect(events).toHaveLength(0);
    expect(ship.weapons.magazine).toBe(ship.weapons.maxMagazine + 6);
    expect(ship.resupplyStatus.state).toBe('full');
    expect(ship.resupplyStatus.progress).toBe(0);
    expect(depot.progressByShip.ship_full).toBe(0);
  });
});

describe('updateMunitionsDerelict status states (A4)', () => {
  it('reports docking with progress and time remaining while holding', () => {
    const depot = makeDepot(0, 0);
    const ship = makePlainShip('ship_dock', 0, 100);
    runFor(depot, [ship], 1.0);
    expect(ship.resupplyStatus.state).toBe('docking');
    expect(ship.resupplyStatus.progress).toBeCloseTo(0.2, 6);
    expect(ship.resupplyStatus.timeRemaining).toBeCloseTo(4.0, 6);
    expect(ship.resupplyStatus.relSpeed).toBeCloseTo(0, 6);
    expect(ship.resupplyStatus.maxRelSpeed).toBe(15);
    expect(ship.resupplyStatus.gap).toBeCloseTo(50, 6);
  });

  it('reports too_fast above the relative speed limit and resets progress', () => {
    const depot = makeDepot(0, 0);
    const ship = makePlainShip('ship_fast', 0, 100, { vx: 20 });
    runFor(depot, [ship], 1.0);
    expect(ship.resupplyStatus.state).toBe('too_fast');
    expect(ship.resupplyStatus.relSpeed).toBeCloseTo(20, 6);
    expect(ship.resupplyStatus.progress).toBe(0);
    expect(depot.progressByShip.ship_fast).toBe(0);
  });

  it('reports unpowered when the reactor is offline', () => {
    const depot = makeDepot(0, 0);
    const ship = makePlainShip('ship_dead', 0, 100, { reactorOnline: false });
    runFor(depot, [ship], 1.0);
    expect(ship.resupplyStatus.state).toBe('unpowered');
    expect(ship.resupplyStatus.timeRemaining).toBeCloseTo(5.0, 6);
  });

  it('clears the status when the ship leaves range', () => {
    const depot = makeDepot(0, 0);
    const ship = makePlainShip('ship_leave', 0, 100);
    runFor(depot, [ship], 1.0);
    expect(ship.resupplyStatus).not.toBeNull();
    ship.pos = { x: 0, y: 400, z: 0 };
    updateMunitionsDerelict(depot, [ship], 0.1);
    expect(ship.resupplyStatus).toBeNull();
  });

  it('clears the status for a destroyed ship or a destroyed depot', () => {
    const depot = makeDepot(0, 0);
    const ship = makePlainShip('ship_dead_hull', 0, 100);
    ship.destroyed = true;
    updateMunitionsDerelict(depot, [ship], 0.1);
    expect(ship.resupplyStatus).toBeNull();

    const other = makePlainShip('ship_other', 0, 100);
    updateMunitionsDerelict(depot, [other], 0.1);
    expect(other.resupplyStatus).not.toBeNull();
    depot.destroyed = true;
    updateMunitionsDerelict(depot, [other], 0.1);
    expect(other.resupplyStatus).toBeNull();
  });
});

describe('GameRoom resupply wire field and live docking', () => {
  it('serializes resupply with rounded numbers, or null when out of range', () => {
    const room = new GameRoom({ id: 'resupply_wire', seed: 42, aiEnabled: false });
    room.startMatch(42);
    const alpha = room.ships.alpha;

    alpha.resupplyStatus = null;
    expect(room.serializeShip(alpha).resupply).toBeNull();

    alpha.resupplyStatus = {
      state: 'docking',
      progress: 0.123456,
      timeRemaining: 3.94444,
      relSpeed: 2.36,
      maxRelSpeed: 15,
      gap: 61.7,
    };
    expect(room.serializeShip(alpha).resupply).toEqual({
      state: 'docking',
      progress: 0.12,
      timeRemaining: 3.9,
      relSpeed: 2.4,
      maxRelSpeed: 15,
      gap: 62,
    });
  });

  it('docks a live ship at an 80 m surface gap within the match loop and clears status on exit', () => {
    const room = new GameRoom({ id: 'resupply_live', seed: 42, aiEnabled: false });
    room.startMatch(42);
    room.sector.gravityWells = [];
    room.sector.asteroids = [];
    const depot = room.sector.munitionsDerelict;
    depot.pos = { x: 0, y: 0, z: 0 };
    depot.vel = { x: 0, y: 0, z: 0 };

    const alpha = room.ships.alpha;
    alpha.body.vel = { x: 0, y: 0, z: 0 };
    const centreDist = 80 + alpha.body.length * 0.4 + DEPOT_SURFACE_R;
    alpha.body.pos = { x: centreDist, y: 0, z: 0 };
    alpha.weapons.magazine = 2;

    for (let i = 0; i < 60; i++) room.step(1 / 60);
    const wire = room.serializeShip(alpha).resupply;
    expect(wire.state).toBe('docking');
    expect(wire.gap).toBe(80);
    expect(wire.progress).toBeCloseTo(0.2, 1);

    for (let i = 0; i < 280; i++) room.step(1 / 60);
    expect(alpha.weapons.magazine).toBe(5);

    alpha.body.pos = { x: centreDist + 500, y: 0, z: 0 };
    room.step(1 / 60);
    expect(room.serializeShip(alpha).resupply).toBeNull();
  });
});
