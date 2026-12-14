import { describe, it, expect, vi } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import {
  updateMunitionsDerelict,
  DERELICT_RESUPPLY_RANGE_M,
  DERELICT_RESUPPLY_INTERVAL_SEC,
} from '../../src/world/sector-generator.js';

const DT = 1 / 60;

function makeRoom({ aiEnabled = false, omegaHull = 'nebulon_b', seed = 4242 } = {}) {
  const room = new GameRoom({ id: 'nx_torp', seed, gridSeed: seed, arenaPreset: 'duel', aiEnabled, randomizeGrid: true });
  room.configureDrydock('alpha', { hullClass: 'nx01' });
  room.configureDrydock('omega', { hullClass: omegaHull });
  room.startMatch(seed);
  room.state = 'playing';
  room.sector.gravityWells = [];
  room.sector.asteroids = [];
  if (!aiEnabled) {
    room.addPlayer('w', 'Gunner', { team: 'alpha', station: 'weapons' });
  }
  return room;
}

function placeAhead(room, dist = 1500) {
  const a = room.ships.alpha;
  a.body.pos.x = 0; a.body.pos.y = 0; a.body.pos.z = 0;
  a.body.angle = 0; a.body.pitch = 0; a.body.rollAngle = 0;
  a.body.vel.x = 0; a.body.vel.y = 0; a.body.vel.z = 0;
  const o = room.ships.omega;
  o.body.pos.x = dist; o.body.pos.y = 0; o.body.pos.z = 0;
  o.body.vel.x = 0; o.body.vel.y = 0; o.body.vel.z = 0;
}

function launchEvents(room, sink) {
  for (const e of room.events || []) if (e.type === 'torpedo_launched' && e.shipId === 'alpha') sink.push(e);
  for (const e of room.recentEventsBuffer || []) if (e.type === 'torpedo_launched' && e.shipId === 'alpha') sink.push(e);
}

describe('NX-01 torpedoes from the Gunnery target box', () => {
  it('fires 6 tubes in rapid succession, then blocks until a tube completes its 10s reload', () => {
    const room = makeRoom();
    placeAhead(room);
    const nx = room.ships.alpha;
    const startMag = nx.weapons.magazine;
    expect(nx.weapons.maxMagazine).toBe(125);
    expect(startMag).toBe(Math.round(125 * (2 / 3)));
    expect(nx.weapons.torpedoTubes).toHaveLength(6);
    expect(nx.weapons.torpedoTubeCooldowns).toHaveLength(6);

    // Fire 6 tubes back-to-back (0s inter-tube delay)
    for (let i = 0; i < 6; i++) {
      room.handleClientMessage('w', { type: 'weapons_input', launchTorpedo: true, targetType: 'enemy', targetId: 'omega' });
      room.step(DT);
    }
    expect(nx.weapons.magazine).toBe(startMag - 6);
    expect(nx.weapons.torpedoThermal.failed).toBe(false);

    // 7th press immediately is blocked because all 6 tubes are reloading
    room.handleClientMessage('w', { type: 'weapons_input', launchTorpedo: true, targetType: 'enemy', targetId: 'omega' });
    expect(nx.weapons.magazine).toBe(startMag - 6);

    // Advance 15 seconds (covers 10s reload even at 70% default grid power) -> tubes reload and fire again
    for (let tick = 0; tick < 60 * 15; tick++) {
      placeAhead(room);
      room.step(DT);
      room.projectiles.length = 0;
    }
    room.handleClientMessage('w', { type: 'weapons_input', launchTorpedo: true, targetType: 'enemy', targetId: 'omega' });
    expect(nx.weapons.magazine).toBe(startMag - 7);
  });

  it('starts each tube 10s reload immediately upon firing independently', () => {
    const room = makeRoom();
    placeAhead(room);
    const nx = room.ships.alpha;

    // Fire tube 0 at t=0
    room.handleClientMessage('w', { type: 'weapons_input', launchTorpedo: true, targetType: 'enemy', targetId: 'omega' });
    expect(nx.weapons.torpedoTubeCooldowns[0]).toBe(10);
    expect(nx.weapons.torpedoTubeCooldowns[1]).toBe(0);

    // Step 2s -> tube 0 has ticked down while tube 1 is still 0; firing tube 1 starts its own 10s timer
    for (let i = 0; i < 120; i++) room.step(DT);
    room.handleClientMessage('w', { type: 'weapons_input', launchTorpedo: true, targetType: 'enemy', targetId: 'omega' });
    expect(nx.weapons.torpedoTubeCooldowns[0]).toBeLessThan(9.0);
    expect(nx.weapons.torpedoTubeCooldowns[1]).toBe(10);
  });

  it('sustained target-box fire over 60s launches 24+ torpedoes without overheating', () => {
    const room = makeRoom();
    placeAhead(room);
    const nx = room.ships.alpha;
    let launched = 0;
    for (let tick = 0; tick < 60 * 60; tick++) {
      placeAhead(room);
      if (tick % 42 === 0) {
        const before = nx.weapons.magazine;
        room.handleClientMessage('w', {
          type: 'weapons_input', launchTorpedo: true, targetType: 'enemy', targetId: 'omega',
        });
        if (nx.weapons.magazine < before) launched++;
      }
      room.step(DT);
      room.projectiles.length = 0;
      room.ships.omega.hullHp = room.ships.omega.maxHullHp ?? 9999;
    }
    expect(nx.weapons.torpedoThermal.failed).toBe(false);
    expect(nx.weapons.torpedoThermal.overheated).toBe(false);
    expect(launched).toBeGreaterThanOrEqual(24);
  });
});

describe('NX-01 torpedo heat', () => {
  it('repeated salvoes over 60 s never overheat the tubes', () => {
    const room = makeRoom();
    const nx = room.ships.alpha;
    let peak = 0;
    let launched = 0;
    for (let tick = 0; tick < 60 * 60; tick++) {
      placeAhead(room);
      if (tick % 36 === 0) {
        const b = nx.weapons.magazine;
        room.handleClientMessage('w', { type: 'weapons_input', launchTorpedo: true, targetType: 'enemy', targetId: 'omega' });
        if (nx.weapons.magazine < b) launched++;
      }
      room.step(DT);
      room.projectiles.length = 0;
      peak = Math.max(peak, nx.weapons.torpedoThermal.heat);
      expect(nx.weapons.torpedoThermal.overheated).toBe(false);
    }
    expect(launched).toBeGreaterThanOrEqual(24);
    expect(peak).toBeLessThan(100);
  });
});

describe('NX-01 torpedo lead vs. launch cone', () => {
  it('launches at a crossing target that is inside the cone by bearing even when the intercept lead is outside it', () => {
    const room = makeRoom();
    const nx = room.ships.alpha;
    const o = room.ships.omega;
    // Target 1500 m away at 38 deg off the bow, crossing outward at 120 m/s: the lead solution swings past 45 deg.
    const brg = (38 * Math.PI) / 180;
    nx.body.pos.x = 0; nx.body.pos.y = 0; nx.body.pos.z = 0; nx.body.angle = 0; nx.body.pitch = 0;
    nx.body.vel.x = 0; nx.body.vel.y = 0; nx.body.vel.z = 0;
    o.body.pos.x = 1500 * Math.cos(brg); o.body.pos.y = 1500 * Math.sin(brg); o.body.pos.z = 0;
    o.body.vel.x = -120 * Math.sin(brg); o.body.vel.y = 120 * Math.cos(brg); o.body.vel.z = 0;
    const before = nx.weapons.magazine;
    room.handleClientMessage('w', { type: 'weapons_input', launchTorpedo: true, targetType: 'enemy', targetId: 'omega' });
    expect(nx.weapons.magazine).toBe(before - 1);
    const torp = room.projectiles.find((p) => p.type === 'torpedo' && p.shooterId === 'alpha');
    expect(torp).toBeTruthy();
    expect(torp.targetId).toBe('omega');
  });
});

describe('NX-01 AI gunner torpedoes', () => {
  it('launches torpedoes steadily over a 90 s duel (not just a few then silence)', () => {
    let s = 4242 >>> 0;
    vi.spyOn(Math, 'random').mockImplementation(() => {
      s = (s + 0x6D2B79F5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    });
    try {
      const room = makeRoom({ aiEnabled: true });
      const nx = room.ships.alpha;
      const ticks = [];
      for (let tick = 0; tick < 60 * 90; tick++) {
        room.step(DT);
        const sink = [];
        for (const e of room.events || []) if (e.type === 'torpedo_launched' && e.shipId === 'alpha') sink.push(e);
        for (let i = 0; i < sink.length; i++) ticks.push(tick);
        if (room.state !== 'playing') break;
      }
      // eslint-disable-next-line no-console
      console.log('AI nx01 launches', ticks.length, 'state', room.state, 'heat', nx.weapons.torpedoThermal.heat, 'failed', nx.weapons.torpedoThermal.failed, 'hw', nx.weapons.torpedoHardware.health);
      expect(ticks.length).toBeGreaterThan(5);
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe('NX-01 starting torpedo complement and depot resupply', () => {
  it('starts at two-thirds of its complement (83 / 125) and resupplies to 100% (125) at the depot', () => {
    const room = makeRoom();
    const nx = room.ships.alpha;
    expect(nx.weapons.maxMagazine).toBe(125);
    expect(nx.weapons.magazine).toBe(83);

    const depot = {
      id: 'derelict_test',
      pos: { x: nx.body.pos.x, y: nx.body.pos.y, z: nx.body.pos.z || 0 },
      vel: { x: 0, y: 0, z: 0 },
      resupplyRange: DERELICT_RESUPPLY_RANGE_M,
      resupplyInterval: DERELICT_RESUPPLY_INTERVAL_SEC,
      progressByShip: {},
      destroyed: false,
    };

    const neededForFull = nx.weapons.maxMagazine - nx.weapons.magazine; // 42
    for (let sec = 0; sec < neededForFull; sec++) {
      updateMunitionsDerelict(depot, [nx], DERELICT_RESUPPLY_INTERVAL_SEC);
    }
    expect(nx.weapons.magazine).toBe(125);
  });
});
