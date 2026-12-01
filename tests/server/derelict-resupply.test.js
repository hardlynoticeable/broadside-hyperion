import { describe, it, expect } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import { RigidBody } from '../../src/physics/rigid-body.js';
import { WeaponSystem } from '../../src/combat/weapons.js';
import {
  derelictResupplyGap,
  updateMunitionsDerelict,
  DERELICT_RESUPPLY_RANGE_M,
  DERELICT_RESUPPLY_INTERVAL_SEC,
} from '../../src/world/sector-generator.js';

// Depot surface radius (DERELICT_HIT_RADIUS, weapons.js)
const DEPOT_SURFACE_R = 125;

function makeDepot(x = 0, y = 0) {
  return {
    id: 'derelict_alpha',
    pos: { x, y, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    resupplyRange: DERELICT_RESUPPLY_RANGE_M,
    resupplyInterval: DERELICT_RESUPPLY_INTERVAL_SEC,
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
    expect(derelictResupplyGap({ pos: { x: 0, y: 220, z: 0 } }, depot)).toBeCloseTo(95, 6);
  });

  it('floors the gap at zero when the hulls touch or overlap', () => {
    const depot = makeDepot(0, 0);
    expect(derelictResupplyGap({ pos: { x: 0, y: 20, z: 0 } }, depot)).toBe(0);
  });

  it('subtracts the sphere contact radius (length * 0.4) for corvette and capsule radius for frigate', () => {
    const corvette = new RigidBody('corvette');
    corvette.pos = { x: 0, y: 0, z: 0 };
    const depot = makeDepot(0, 300);
    const expectedCorv = 300 - corvette.length * 0.4 - DEPOT_SURFACE_R;
    expect(derelictResupplyGap(corvette, depot)).toBeCloseTo(expectedCorv, 6);
    expect(derelictResupplyGap({ body: corvette, pos: corvette.pos }, depot)).toBeCloseTo(expectedCorv, 6);

    const frigate = new RigidBody('frigate');
    frigate.pos = { x: 0, y: 0, z: 0 };
    const expectedFrig = 300 - frigate.hull.shieldCapsule.radius - DEPOT_SURFACE_R;
    expect(derelictResupplyGap(frigate, depot)).toBeCloseTo(expectedFrig, 6);
    expect(derelictResupplyGap({ body: frigate, pos: frigate.pos }, depot)).toBeCloseTo(expectedFrig, 6);
  });

  it('uses the dreadnought capsule: bow-on is closer than broadside at the same centre distance', () => {
    const body = new RigidBody('dreadnought');
    body.pos = { x: 0, y: 0, z: 0 };
    body.angle = 0;
    body.pitch = 0;
    body.rollAngle = 0;
    const { radius: capsuleR, tipHalfLength } = body.hull.shieldCapsule;

    // Bow-on: the depot sits off the nose at 400 m. Nearest axis point is bow end (tipHalfLength - capsuleR).
    const bowOn = derelictResupplyGap(body, makeDepot(400, 0));
    expect(bowOn).toBeCloseTo(400 - tipHalfLength - DEPOT_SURFACE_R, 6);

    // Broadside: the depot sits off the flank at 400 m, nearest axis point is the centre.
    const broadside = derelictResupplyGap(body, makeDepot(0, 400));
    expect(broadside).toBeCloseTo(400 - capsuleR - DEPOT_SURFACE_R, 6);
    expect(bowOn).toBeLessThan(broadside);
  });
});

describe('updateMunitionsDerelict resupply range (150 m surface gap)', () => {
  it('docks and resupplies 1 torpedo/sec at a 145 m gap', () => {
    const depot = makeDepot(0, 0);
    const ship = makePlainShip('ship_95', 0, DEPOT_SURFACE_R + 145);
    const events = runFor(depot, [ship], 3.0);
    expect(events).toEqual([
      { type: 'resupply_complete', shipId: 'ship_95', amount: 1, magazine: 3 },
      { type: 'resupply_complete', shipId: 'ship_95', amount: 1, magazine: 4 },
      { type: 'resupply_complete', shipId: 'ship_95', amount: 1, magazine: 5 },
    ]);
    expect(ship.weapons.magazine).toBe(5);
  });

  it('includes a gap of exactly 150 m', () => {
    const depot = makeDepot(0, 0);
    const ship = makePlainShip('ship_100', 0, DEPOT_SURFACE_R + 150);
    const events = runFor(depot, [ship], 3.0);
    expect(events).toHaveLength(3);
    expect(events.map(e => e.magazine)).toEqual([3, 4, 5]);
    expect(ship.weapons.magazine).toBe(5);
  });

  it('never docks at a 155 m gap and reports no status', () => {
    const depot = makeDepot(0, 0);
    const ship = makePlainShip('ship_105', 0, DEPOT_SURFACE_R + 155);
    const events = runFor(depot, [ship], 3.0);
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
    const events = runFor(depot, [ship], 3.0);
    expect(events).toHaveLength(0);
    expect(ship.weapons.magazine).toBe(ship.weapons.maxMagazine + 6);
    expect(ship.resupplyStatus.state).toBe('full');
    expect(ship.resupplyStatus.progress).toBe(0);
    expect(depot.progressByShip.ship_full).toBe(0);
  });

  it('caps mid-tick at maxMagazine + 6, emits only 1 event, and clears remainder progress', () => {
    const depot = makeDepot(0, 0);
    const ship = makePlainShip('ship_cap', 0, 100);
    ship.weapons.magazine = ship.weapons.maxMagazine + 5;
    const events = updateMunitionsDerelict(depot, [ship], 2.5);
    expect(events).toEqual([
      {
        type: 'resupply_complete',
        shipId: 'ship_cap',
        amount: 1,
        magazine: ship.weapons.maxMagazine + 6,
      },
    ]);
    expect(ship.weapons.magazine).toBe(ship.weapons.maxMagazine + 6);
    expect(ship.resupplyStatus.state).toBe('full');
    expect(ship.resupplyStatus.progress).toBe(0);
    expect(ship.resupplyStatus.timeRemaining).toBe(0);
    expect(depot.progressByShip.ship_cap).toBe(0);
  });
});

describe('updateMunitionsDerelict status states (A4)', () => {
  it('reports docking with progress and time remaining while holding', () => {
    const depot = makeDepot(0, 0);
    const ship = makePlainShip('ship_dock', 0, DEPOT_SURFACE_R + 50);
    runFor(depot, [ship], 0.4);
    expect(ship.resupplyStatus.state).toBe('docking');
    expect(ship.resupplyStatus.progress).toBeCloseTo(0.4, 6);
    expect(ship.resupplyStatus.timeRemaining).toBeCloseTo(0.6, 6);
    expect(ship.resupplyStatus.relSpeed).toBeCloseTo(0, 6);
    expect(ship.resupplyStatus.maxRelSpeed).toBeUndefined();
    expect(ship.resupplyStatus.gap).toBeCloseTo(50, 6);
  });

  it('refills at 1/s during high-speed flyby and resets immediately when leaving range', () => {
    const depot = makeDepot(0, 0);
    const ship = makePlainShip('ship_flyby', -140, 0, { vx: 80 });
    const allEvents = [];
    // Simulate motion across the depot at 80 m/s in 0.1 s steps
    for (let i = 0; i < 35; i++) {
      ship.pos.x += ship.vel.x * 0.1;
      allEvents.push(...updateMunitionsDerelict(depot, [ship], 0.1));
    }
    // Total chord within 275 m centre radius is 550 m -> at least 3.5 s inside range -> 3 torpedoes
    expect(allEvents.length).toBeGreaterThanOrEqual(3);
    expect(ship.weapons.magazine).toBe(2 + allEvents.length);
    // At t = 3.5 s, x = -140 + 280 = 140 (still within 275 m); move past 275 m to exit range
    ship.pos.x = 350;
    updateMunitionsDerelict(depot, [ship], 0.1);
    expect(ship.resupplyStatus).toBeNull();
    expect(depot.progressByShip.ship_flyby).toBe(0);
  });

  it('preserves sub-second remainder across ticks and fires next torpedo when completed', () => {
    const depot = makeDepot(0, 0);
    const ship = makePlainShip('ship_rem', 0, 100);
    const e1 = updateMunitionsDerelict(depot, [ship], 2.5);
    expect(e1).toHaveLength(2);
    expect(ship.weapons.magazine).toBe(4);
    expect(depot.progressByShip.ship_rem).toBeCloseTo(0.5, 6);

    const e2 = updateMunitionsDerelict(depot, [ship], 0.5);
    expect(e2).toHaveLength(1);
    expect(ship.weapons.magazine).toBe(5);
    expect(depot.progressByShip.ship_rem).toBeCloseTo(0, 6);
  });

  it('reports unpowered when the reactor is offline, resets progress, and requires no cargo_tractor key', () => {
    const depot = makeDepot(0, 0);
    const ship = makePlainShip('ship_dead', 0, 100, { reactorOnline: false });
    expect(ship.powerMap.cargo_tractor).toBeUndefined();
    runFor(depot, [ship], 0.4);
    expect(ship.resupplyStatus.state).toBe('unpowered');
    expect(ship.resupplyStatus.timeRemaining).toBeCloseTo(1.0, 6);
    expect(depot.progressByShip.ship_dead).toBe(0);

    // Online reactor with no cargo_tractor key resupplies normally
    ship.powerMap = { reactorOnline: true };
    const events = runFor(depot, [ship], 1.0);
    expect(events).toHaveLength(1);
    expect(ship.weapons.magazine).toBe(3);
  });

  it('clears the status when the ship leaves range', () => {
    const depot = makeDepot(0, 0);
    const ship = makePlainShip('ship_leave', 0, 100);
    runFor(depot, [ship], 0.5);
    expect(ship.resupplyStatus).not.toBeNull();
    expect(depot.progressByShip.ship_leave).toBeCloseTo(0.5, 6);
    ship.pos = { x: 0, y: 400, z: 0 };
    updateMunitionsDerelict(depot, [ship], 0.1);
    expect(ship.resupplyStatus).toBeNull();
    expect(depot.progressByShip.ship_leave).toBe(0);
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
      timeRemaining: 0.84444,
      relSpeed: 2.36,
      gap: 61.7,
    };
    const wire = room.serializeShip(alpha).resupply;
    expect(wire).toEqual({
      state: 'docking',
      progress: 0.12,
      timeRemaining: 0.8,
      relSpeed: 2.4,
      gap: 62,
    });
    expect(wire.maxRelSpeed).toBeUndefined();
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
    const shipRadius = alpha.body.hull?.hitShape === 'capsule'
      ? alpha.body.hull.shieldCapsule.radius
      : alpha.body.length * 0.4;
    const centreDist = 80 + shipRadius + DEPOT_SURFACE_R;
    alpha.body.pos = { x: centreDist, y: 0, z: 0 };
    alpha.weapons.magazine = 2;

    for (let i = 0; i < 24; i++) room.step(1 / 60);
    const wire = room.serializeShip(alpha).resupply;
    expect(wire.state).toBe('docking');
    expect(wire.gap).toBe(80);
    expect(wire.progress).toBeCloseTo(0.4, 1);

    for (let i = 0; i < 36; i++) room.step(1 / 60);
    expect(alpha.weapons.magazine).toBe(3);

    for (let i = 0; i < 120; i++) room.step(1 / 60);
    expect(alpha.weapons.magazine).toBe(5);

    alpha.body.pos = { x: centreDist + 500, y: 0, z: 0 };
    room.step(1 / 60);
    expect(room.serializeShip(alpha).resupply).toBeNull();
  });

  it('stops refill and resets partial progress when an in-range ship becomes intangible', () => {
    const room = new GameRoom({ id: 'resupply_intangible', seed: 42, aiEnabled: false });
    room.startMatch(42);
    room.sector.gravityWells = [];
    room.sector.asteroids = [];
    const depot = room.sector.munitionsDerelict;
    depot.pos = { x: 0, y: 0, z: 0 };
    depot.vel = { x: 0, y: 0, z: 0 };

    const alpha = room.ships.alpha;
    alpha.body.vel = { x: 0, y: 0, z: 0 };
    const shipRadius = alpha.body.hull?.hitShape === 'capsule'
      ? alpha.body.hull.shieldCapsule.radius
      : alpha.body.length * 0.4;
    const centreDist = 60 + shipRadius + DEPOT_SURFACE_R;
    alpha.body.pos = { x: centreDist, y: 0, z: 0 };
    alpha.weapons.magazine = 2;

    for (let i = 0; i < 30; i++) room.step(1 / 60);
    expect(depot.progressByShip[alpha.id]).toBeCloseTo(0.5, 2);
    expect(room.serializeShip(alpha).resupply.state).toBe('docking');

    // Ship enters wormhole transit (becomes intangible) mid-refill
    alpha.wormhole.state = 'transit';
    alpha.wormhole.timer = 0;
    alpha.wormhole.duration = 4.5;
    room.step(1 / 60);

    expect(depot.progressByShip[alpha.id]).toBe(0);
    expect(room.serializeShip(alpha).resupply).toBeNull();
    expect(alpha.weapons.magazine).toBe(2);
  });
});
