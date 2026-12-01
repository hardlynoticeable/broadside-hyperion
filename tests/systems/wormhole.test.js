import { describe, it, expect } from 'vitest';
import {
  WORMHOLE_TRANSIT_SEC,
  WORMHOLE_EXIT_DISTANCE,
  WORMHOLE_ESCAPE_MARGIN,
  WORMHOLE_REENTRY_COOLDOWN_SEC,
  createWormholeState,
  isShipIntangible,
  applyWormholeRestrictions,
  findWormholeEntry,
  beginWormholeTransit,
  updateWormholeState,
  completeWormholeTransit,
} from '../../src/systems/wormhole.js';
import { generateSector, WORMHOLE_RING_RADIUS } from '../../src/world/sector-generator.js';
import { HULL_CLASSES } from '../../src/physics/constants.js';
import { applyGravity, calculateEscapeVelocity, calculateGravityPotential } from '../../src/physics/gravity.js';
import { getHyperspaceRestrictions } from '../../src/systems/hyperspace.js';

function makeWells() {
  return [
    { id: 'w0', pairId: 'w1', wormholeRadius: 40, pos: { x: 0, y: 0, z: 0 }, mass: 400, epsilon: 25 },
    { id: 'w1', pairId: 'w0', wormholeRadius: 40, pos: { x: 2000, y: 0, z: 0 }, mass: 400, epsilon: 25 },
  ];
}

function makeShip(pos, vel = { x: 0, y: 0, z: 0 }, angle = 0) {
  return {
    id: 'alpha',
    wormhole: createWormholeState(),
    hyperspace: { state: 'ready' },
    body: {
      pos: { ...pos }, vel: { ...vel }, angle, pitch: 0,
      omega: 1, pitchOmega: 1, rollOmega: 1,
      sasPid: { integralError: 5 }, sasPitchPid: { integralError: 5 },
      autoOrientMode: 'prograde', turnAndBurn: true,
    },
  };
}

describe('wormhole detection', () => {
  it('detects a ship inside the ring', () => {
    const wells = makeWells();
    const hit = findWormholeEntry({ x: 60, y: 0, z: 0 }, { x: 30, y: 0, z: 0 }, wells);
    expect(hit.entryWell.id).toBe('w0');
    expect(hit.exitWell.id).toBe('w1');
  });

  it('swept segment catches a fast ship tunnelling through in one tick', () => {
    const wells = makeWells();
    // Endpoints are both well outside 40 m but the segment passes 10 m from the centre
    const hit = findWormholeEntry({ x: -300, y: 10, z: 0 }, { x: 300, y: 10, z: 0 }, wells);
    expect(hit?.entryWell.id).toBe('w0');
  });

  it('does not trigger outside the radius', () => {
    const wells = makeWells();
    expect(findWormholeEntry({ x: -300, y: 41, z: 0 }, { x: 300, y: 41, z: 0 }, wells)).toBeNull();
  });

  it('does not trigger without a paired well', () => {
    const wells = [{ id: 'solo', pos: { x: 0, y: 0, z: 0 }, mass: 400 }];
    expect(findWormholeEntry({ x: 10, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }, wells)).toBeNull();
    const orphan = [{ id: 'a', pairId: 'missing', pos: { x: 0, y: 0, z: 0 } }];
    expect(findWormholeEntry({ x: 10, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }, orphan)).toBeNull();
  });

  it('supports wells with flat x/y/z coordinates and default radius', () => {
    const wells = [
      { id: 'a', pairId: 'b', x: 0, y: 0, z: 0 },
      { id: 'b', pairId: 'a', x: 1000, y: 0, z: 0 },
    ];
    expect(findWormholeEntry({ x: 50, y: 0, z: 0 }, { x: 39, y: 0, z: 0 }, wells)?.entryWell.id).toBe('a');
  });

  it('3D: respects z offset', () => {
    const wells = makeWells();
    expect(findWormholeEntry({ x: 0, y: 0, z: 100 }, { x: 0, y: 0, z: 60 }, wells)).toBeNull();
    expect(findWormholeEntry({ x: 0, y: 0, z: 100 }, { x: 0, y: 0, z: 30 }, wells)).not.toBeNull();
  });
});

describe('wormhole state & restrictions', () => {
  it('createWormholeState matches contract', () => {
    const s = createWormholeState();
    expect(s.state).toBe('idle');
    expect(s.duration).toBe(WORMHOLE_TRANSIT_SEC);
    expect(s.cooldown).toBe(0);
    expect(s.transitCount).toBe(0);
  });

  it('isShipIntangible covers hyperspace jumping and wormhole transit', () => {
    expect(isShipIntangible(null)).toBe(false);
    expect(isShipIntangible({})).toBe(false);
    expect(isShipIntangible({ hyperspace: { state: 'ready' }, wormhole: { state: 'idle' } })).toBe(false);
    expect(isShipIntangible({ hyperspace: { state: 'jumping' } })).toBe(true);
    expect(isShipIntangible({ wormhole: { state: 'transit' } })).toBe(true);
  });

  it('applyWormholeRestrictions blacks out systems only during transit', () => {
    const ship = makeShip({ x: 0, y: 0, z: 0 });
    const base = getHyperspaceRestrictions(ship);
    expect(applyWormholeRestrictions(base, ship)).toBe(base);
    ship.wormhole.state = 'transit';
    const r = applyWormholeRestrictions(base, ship);
    for (const k of ['enginesOnline', 'rcsOnline', 'sasOnline', 'shieldsOnline', 'weaponsOnline',
      'targetingOnline', 'sensorsOnline', 'dronesOnline', 'hyperspaceOnline']) {
      expect(r[k]).toBe(false);
    }
    expect(r.externalViewsOnline).toBe(true);
    expect(r.wormholeTransit).toBe(true);
  });
});

describe('wormhole transit lifecycle', () => {
  it('begin freezes the ship and records entry/exit data', () => {
    const wells = makeWells();
    const ship = makeShip({ x: 30, y: 0, z: 0 }, { x: 0, y: 100, z: 0 });
    beginWormholeTransit(ship, wells[0], wells[1]);
    expect(ship.wormhole.state).toBe('transit');
    expect(ship.wormhole.entryWellId).toBe('w0');
    expect(ship.wormhole.exitWellId).toBe('w1');
    expect(ship.body.vel).toEqual({ x: 0, y: 0, z: 0 });
    expect(ship.wormhole.exitDir.y).toBeCloseTo(1, 5);
    expect(ship.wormhole.entryPos).toEqual({ x: 30, y: 0, z: 0 });
  });

  it('timer advances and returns exit after the duration; cooldown decrements', () => {
    const wells = makeWells();
    const ship = makeShip({ x: 30, y: 0, z: 0 }, { x: 0, y: 100, z: 0 });
    beginWormholeTransit(ship, wells[0], wells[1]);
    let exited = false;
    let t = 0;
    while (!exited && t < 10) {
      exited = updateWormholeState(ship, 1 / 60).includes('exit');
      t += 1 / 60;
    }
    expect(exited).toBe(true);
    expect(t).toBeGreaterThanOrEqual(WORMHOLE_TRANSIT_SEC - 0.02);
    expect(t).toBeLessThan(WORMHOLE_TRANSIT_SEC + 0.05);
    completeWormholeTransit(ship, wells);
    expect(ship.wormhole.cooldown).toBe(WORMHOLE_REENTRY_COOLDOWN_SEC);
    updateWormholeState(ship, 1);
    expect(ship.wormhole.cooldown).toBeCloseTo(WORMHOLE_REENTRY_COOLDOWN_SEC - 1, 6);
  });

  it('complete places ship at exit well, oriented, with >= escape velocity', () => {
    const wells = makeWells();
    const ship = makeShip({ x: 30, y: 0, z: 0 }, { x: 0, y: 100, z: 0 });
    beginWormholeTransit(ship, wells[0], wells[1]);
    const res = completeWormholeTransit(ship, wells);
    const d = Math.hypot(ship.body.pos.x - 2000, ship.body.pos.y, ship.body.pos.z);
    expect(d).toBeCloseTo(WORMHOLE_EXIT_DISTANCE, 5);
    const esc = calculateEscapeVelocity(res.pos, wells);
    const speed = Math.hypot(ship.body.vel.x, ship.body.vel.y, ship.body.vel.z);
    expect(speed).toBeCloseTo(esc * WORMHOLE_ESCAPE_MARGIN, 5);
    expect(res.speed).toBeCloseTo(speed, 5);
    expect(ship.body.angle).toBeCloseTo(Math.atan2(res.exitDir.y, res.exitDir.x), 6);
    expect(ship.body.omega).toBe(0);
    expect(ship.body.pitchOmega).toBe(0);
    expect(ship.body.rollOmega).toBe(0);
    expect(ship.body.sasPid.integralError).toBe(0);
    expect(ship.body.autoOrientMode).toBeNull();
    expect(ship.body.turnAndBurn).toBe(false);
    expect(ship.wormhole.state).toBe('idle');
    expect(ship.wormhole.transitCount).toBe(1);
  });

  it('falls back to nose heading when entry speed < 1 m/s', () => {
    const wells = makeWells();
    const ship = makeShip({ x: 30, y: 0, z: 0 }, { x: 0.2, y: 0, z: 0 }, Math.PI / 2);
    ship.body.pitch = 0;
    beginWormholeTransit(ship, wells[0], wells[1]);
    expect(ship.wormhole.exitDir.x).toBeCloseTo(0, 5);
    expect(ship.wormhole.exitDir.y).toBeCloseTo(1, 5);
  });

  it('anti-ping-pong deflects an exit pointing back at the entry well', () => {
    const wells = makeWells();
    // Entering w0 heading in +X means exit from w1 would point toward... entry is at -X from exit well
    const ship = makeShip({ x: 30, y: 0, z: 0 }, { x: -200, y: 0, z: 0 });
    beginWormholeTransit(ship, wells[0], wells[1]);
    const u = { x: -1, y: 0, z: 0 }; // exit well -> entry well
    const d = ship.wormhole.exitDir;
    const dot = d.x * u.x + d.y * u.y + d.z * u.z;
    expect(dot).toBeLessThanOrEqual(0.3 + 1e-9);
    expect(Math.hypot(d.x, d.y, d.z)).toBeCloseTo(1, 6);
  });

  it('exit direction already away from entry well is unchanged', () => {
    const wells = makeWells();
    const ship = makeShip({ x: 30, y: 0, z: 0 }, { x: 200, y: 0, z: 0 });
    beginWormholeTransit(ship, wells[0], wells[1]);
    expect(ship.wormhole.exitDir).toEqual({ x: 1, y: 0, z: 0 });
  });
});

describe('wormhole escape physics (real sector wells)', () => {
  it('ship ejected at 1.15x escape velocity keeps positive energy and moves away', () => {
    const sector = generateSector(42);
    const wells = sector.gravityWells;
    expect(wells.length).toBe(2);
    const [entry, exit] = wells;
    const ship = makeShip({ x: entry.pos.x + 20, y: entry.pos.y, z: entry.pos.z }, { x: 50, y: 0, z: 0 });
    beginWormholeTransit(ship, entry, exit);
    completeWormholeTransit(ship, wells);

    const dist = () => Math.hypot(
      ship.body.pos.x - exit.pos.x, ship.body.pos.y - exit.pos.y, ship.body.pos.z - exit.pos.z);
    const energy = () => 0.5 * (ship.body.vel.x ** 2 + ship.body.vel.y ** 2 + ship.body.vel.z ** 2)
      + calculateGravityPotential(ship.body.pos, wells);
    expect(energy()).toBeGreaterThan(0);

    const dt = 1 / 60;
    for (let i = 0; i < 30 * 60; i++) {
      applyGravity(ship.body, wells, dt);
      ship.body.pos.x += ship.body.vel.x * dt;
      ship.body.pos.y += ship.body.vel.y * dt;
      ship.body.pos.z += ship.body.vel.z * dt;
    }
    expect(energy()).toBeGreaterThan(0);
    expect(dist()).toBeGreaterThan(1000);
  });

  it('333 m dreadnought exiting a 100 m wormhole at WORMHOLE_EXIT_DISTANCE (375 m) clears stern outside wormholeRadius without re-triggering', () => {
    const dreadSpec = HULL_CLASSES.dreadnought;
    expect(dreadSpec.length).toBe(333);
    expect(WORMHOLE_RING_RADIUS).toBe(100);
    expect(WORMHOLE_EXIT_DISTANCE).toBe(375);

    const wells = [
      { id: 'w0', pairId: 'w1', wormholeRadius: WORMHOLE_RING_RADIUS, pos: { x: 0, y: 0, z: 0 }, mass: 1000, pullRadius: 1500, epsilon: 62.5 },
      { id: 'w1', pairId: 'w0', wormholeRadius: WORMHOLE_RING_RADIUS, pos: { x: 2400, y: 0, z: 0 }, mass: 1000, pullRadius: 1500, epsilon: 62.5 },
    ];
    const ship = makeShip({ x: 30, y: 0, z: 0 }, { x: 100, y: 0, z: 0 });
    ship.hullClass = 'dreadnought';
    ship.body.length = dreadSpec.length;
    ship.body.hull = dreadSpec;

    beginWormholeTransit(ship, wells[0], wells[1]);
    const res = completeWormholeTransit(ship, wells);

    const centerDist = Math.hypot(
      ship.body.pos.x - wells[1].pos.x,
      ship.body.pos.y - wells[1].pos.y,
      ship.body.pos.z - wells[1].pos.z
    );
    expect(centerDist).toBeCloseTo(WORMHOLE_EXIT_DISTANCE, 5);

    // Stern distance from exit well centre along exitDir (ship nose points along exitDir)
    const halfLength = dreadSpec.length / 2; // 166.5 m
    const sternDist = centerDist - halfLength;
    const capsuleSternTipDist = centerDist - dreadSpec.shieldCapsule.tipHalfLength;
    expect(sternDist).toBeGreaterThan(WORMHOLE_RING_RADIUS);
    expect(capsuleSternTipDist).toBeGreaterThan(WORMHOLE_RING_RADIUS);

    // Stepping forward from exitPos does not re-trigger wormhole entry
    const dt = 1 / 60;
    const prevPos = { ...ship.body.pos };
    const nextPos = {
      x: ship.body.pos.x + res.vel.x * dt,
      y: ship.body.pos.y + res.vel.y * dt,
      z: ship.body.pos.z + res.vel.z * dt,
    };
    expect(ship.wormhole.cooldown).toBe(WORMHOLE_REENTRY_COOLDOWN_SEC);
    expect(findWormholeEntry(prevPos, nextPos, wells)).toBeNull();
  });
});
