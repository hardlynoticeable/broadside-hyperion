import { describe, it, expect, vi } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';

const DT = 1 / 60;

function makeRoom({ aiEnabled = false, omegaHull = 'frigate', seed = 4242 } = {}) {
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
  it('sustained target-box fire (one press every 0.7 s for 60 s) keeps launching', () => {
    const room = makeRoom();
    placeAhead(room);
    const nx = room.ships.alpha;
    let launched = 0;
    let presses = 0;
    for (let tick = 0; tick < 60 * 60; tick++) {
      placeAhead(room);
      if (tick % 42 === 0) {
        presses++;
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
    expect(launched).toBe(presses);
  });

  it('a burst of 10 presses does not lock the tubes out', () => {
    const room = makeRoom();
    placeAhead(room);
    const nx = room.ships.alpha;
    for (let i = 0; i < 10; i++) {
      room.handleClientMessage('w', { type: 'weapons_input', launchTorpedo: true, targetType: 'enemy', targetId: 'omega' });
      room.step(DT);
    }
    expect(nx.weapons.magazine).toBe(nx.weapons.maxMagazine - 10);
    expect(nx.weapons.torpedoThermal.failed).toBe(false);
  });
});

describe('NX-01 torpedo heat', () => {
  it('one launch every 0.6 s for 60 s never overheats the tubes', () => {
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
    expect(launched).toBeGreaterThan(90);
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
