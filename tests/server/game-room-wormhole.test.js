import { describe, it, expect, beforeEach } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import { calculateEscapeVelocity } from '../../src/physics/gravity.js';
import { WORMHOLE_TRANSIT_SEC, WORMHOLE_EXIT_DISTANCE } from '../../src/systems/wormhole.js';

const DT = 1 / 60;

function distTo(ship, well) {
  const p = ship.body.pos;
  return Math.hypot(p.x - well.pos.x, p.y - well.pos.y, (p.z || 0) - (well.pos.z || 0));
}

function allEvents(room, store) {
  const orig = room.emitEvent.bind(room);
  room.emitEvent = (ev) => { store.push(ev); return orig(ev); };
}

describe('GameRoom — wormhole transit (Phase 25)', () => {
  let room;
  let events;

  beforeEach(() => {
    room = new GameRoom({ id: 'wh_room', seed: 42, aiEnabled: false });
    events = [];
  });

  function startPlaying() {
    room.startMatch(42);
    allEvents(room, events);
    const [w0] = room.sector.gravityWells;
    const alpha = room.ships.alpha;
    // Keep the enemy far from everything interesting
    alpha.body.pos = { x: w0.pos.x + 30, y: w0.pos.y, z: w0.pos.z || 0 };
    alpha.body.vel = { x: 0, y: 0, z: 0 };
    return alpha;
  }

  it('serializes a fresh idle wormhole state on every ship', () => {
    room.startMatch(42);
    const snap = room.getSnapshot();
    for (const id of ['alpha', 'omega']) {
      expect(snap.ships[id].wormhole.state).toBe('idle');
      expect(snap.ships[id].wormhole.progress).toBe(0);
      expect(snap.ships[id].wormhole.transitCount).toBe(0);
    }
  });

  it('ship inside the ring in lobby does NOT transit', () => {
    const [w0] = (room.sector?.gravityWells?.length ? room.sector : (room.startMatch(42), room.sector)).gravityWells;
    room.state = 'lobby';
    const alpha = room.ships.alpha;
    alpha.body.pos = { x: w0.pos.x + 20, y: w0.pos.y, z: w0.pos.z || 0 };
    alpha.body.vel = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < 5; i++) room.step(DT);
    expect(alpha.wormhole.state).toBe('idle');
  });

  it('full transit: enter, intangible, exit at paired well with escape velocity, cooldown blocks recapture', () => {
    const alpha = startPlaying();
    const [w0, w1] = room.sector.gravityWells;
    // Bring omega somewhere harmless
    room.ships.omega.body.pos = { x: 0, y: 4000, z: 0 };
    room.ships.omega.body.vel = { x: 0, y: 0, z: 0 };

    room.step(DT);
    expect(alpha.wormhole.state).toBe('transit');
    expect(events.some(e => e.type === 'wormhole_enter' && e.shipId === 'alpha' && e.wellId === w0.id && e.exitWellId === w1.id)).toBe(true);

    // Mid-transit: frozen, intangible, systems offline, a projectile through it does nothing
    const frozen = { ...alpha.body.pos };
    const hpBefore = alpha.hullHp;
    for (let i = 0; i < 60; i++) {
      room.projectiles.push({
        id: 'test_p' + i, type: 'railgun', shooterId: 'omega', pos: { ...alpha.body.pos }, vel: { x: 0, y: 0, z: 0 },
        damage: 300, radius: 6, life: 5, destroyed: false,
      });
      room.step(DT);
    }
    expect(alpha.wormhole.state).toBe('transit');
    expect(alpha.body.pos).toEqual(frozen);
    expect(alpha.hullHp).toBe(hpBefore);
    const snap = room.getSnapshot();
    expect(snap.ships.alpha.wormhole.state).toBe('transit');
    expect(snap.ships.alpha.wormhole.progress).toBeGreaterThan(0.15);
    expect(snap.ships.alpha.weaponsOnline).toBe(false);
    expect(snap.ships.alpha.externalViewsOnline).toBe(true);

    // Finish the transit (+1 tick margin)
    const needed = Math.ceil(WORMHOLE_TRANSIT_SEC / DT) + 2;
    for (let i = 0; i < needed && alpha.wormhole.state === 'transit'; i++) room.step(DT);
    expect(alpha.wormhole.state).toBe('idle');
    const exitEv = events.find(e => e.type === 'wormhole_exit' && e.shipId === 'alpha');
    expect(exitEv).toBeTruthy();
    expect(exitEv.wellId).toBe(w1.id);

    expect(distTo(alpha, w1)).toBeCloseTo(WORMHOLE_EXIT_DISTANCE, 3);
    const speed = Math.hypot(alpha.body.vel.x, alpha.body.vel.y, alpha.body.vel.z || 0);
    expect(speed).toBeGreaterThanOrEqual(calculateEscapeVelocity(alpha.body.pos, room.sector.gravityWells));
    expect(alpha.wormhole.cooldown).toBeGreaterThan(0);

    // Not recaptured within cooldown even if teleported back into the ring
    alpha.body.pos = { x: w1.pos.x + 10, y: w1.pos.y, z: w1.pos.z || 0 };
    alpha.body.vel = { x: 0, y: 0, z: 0 };
    room.step(DT);
    expect(alpha.wormhole.state).toBe('idle');
    expect(alpha.wormhole.transitCount).toBe(1);
  });

  it('a fast ship tunnelling through the ring in one tick is captured', () => {
    const alpha = startPlaying();
    const [w0] = room.sector.gravityWells;
    room.ships.omega.body.pos = { x: 0, y: 4000, z: 0 };
    alpha.body.pos = { x: w0.pos.x - 300, y: w0.pos.y + 5, z: w0.pos.z || 0 };
    alpha.body.vel = { x: 18000, y: 0, z: 0 }; // 300 m per tick
    alpha.body.cruiseSpeed = 0;
    room.step(DT);
    expect(alpha.wormhole.state).toBe('transit');
  });

  it('restartMatch yields fresh idle wormhole state', () => {
    const alpha = startPlaying();
    room.step(DT);
    expect(alpha.wormhole.state).toBe('transit');
    room.restartMatch(7);
    expect(room.ships.alpha.wormhole.state).toBe('idle');
    expect(room.ships.alpha.wormhole.transitCount).toBe(0);
  });
});

describe('GameRoom - asteroid chunks through wormholes', () => {
  let room;
  let events;

  beforeEach(() => {
    room = new GameRoom({ id: 'dwh_room', seed: 42, aiEnabled: false });
    events = [];
  });

  function setup() {
    room.startMatch(42);
    allEvents(room, events);
    const wells = room.sector.gravityWells;
    const w0 = wells.find(w => w.pairId);
    const w1 = wells.find(w => w.id === w0.pairId);
    // Keep ships far away from the wells and out of the way.
    room.ships.alpha.body.pos = { x: 0, y: 0, z: 1200 };
    room.ships.omega.body.pos = { x: 0, y: 0, z: -1200 };
    return { w0, w1 };
  }

  function toward(w, dist = 70) {
    return {
      pos: { x: w.pos.x + dist, y: w.pos.y, z: w.pos.z || 0 },
      vel: { x: -100, y: 0, z: 0 },
    };
  }

  function addChunks(w0) {
    const frag = {
      id: 'frag_t', shapeSeed: 1, parentRadius: 50, cellIndex: 0, radius: 12, hp: 30, maxHp: 30,
      spinAxis: { x: 0, y: 0, z: 1 }, spinRate: 0.3, breakTime: 0, age: 0, ...toward(w0),
    };
    const bit = { id: 'bit_t', kind: 'rock', radius: 6, mass: 10, ttl: 50, maxTtl: 50, ...toward(w0, 90) };
    room.sector.asteroidFragments.push(frag);
    room.sector.dynamicDebrisChunks.push(bit);
    return { frag, bit };
  }

  const inSnap = (id) => {
    const s = room.getSnapshot().sector;
    return [...(s.asteroidFragments || []), ...(s.dynamicDebrisChunks || [])].some(c => c.id === id);
  };

  it('chunks vanish at the ring, reappear at the paired well after ~4.5 s', () => {
    const { w0, w1 } = setup();
    const { frag, bit } = addChunks(w0);
    expect(room.state).toBe('playing');
    for (let i = 0; i < 20; i++) room.step(DT);
    expect(room.sector.asteroidFragments.includes(frag)).toBe(false);
    expect(room.sector.dynamicDebrisChunks.includes(bit)).toBe(false);
    expect(inSnap('frag_t')).toBe(false);
    expect(inSnap('bit_t')).toBe(false);
    expect(room.debrisWormholeTransits.length).toBe(2);
    const enters = events.filter(e => e.type === 'debris_wormhole_enter');
    expect(enters.map(e => e.debrisKind).sort()).toEqual(['debris', 'fragment']);
    expect(enters[0].transitId).not.toBe(enters[1].transitId);

    for (let i = 0; i < 280; i++) room.step(DT);
    const exits = events.filter(e => e.type === 'debris_wormhole_exit');
    expect(exits.length).toBe(2);
    expect(room.debrisWormholeTransits.length).toBe(0);
    for (const ex of exits) {
      expect(ex.speed).toBeGreaterThanOrEqual(calculateEscapeVelocity(ex.pos, room.sector.gravityWells) - 1e-6);
      expect(ex.wellId).toBe(w1.id);
    }
    expect(room.sector.asteroidFragments.includes(frag)).toBe(true);
    expect(room.sector.dynamicDebrisChunks.includes(bit)).toBe(true);
    const exitDist = Math.hypot(frag.pos.x - w1.pos.x, frag.pos.y - w1.pos.y, (frag.pos.z || 0) - (w1.pos.z || 0));
    expect(exitDist).toBeGreaterThanOrEqual(WORMHOLE_EXIT_DISTANCE - 1);
    expect(exitDist).toBeLessThan(WORMHOLE_EXIT_DISTANCE + 450);
    expect(frag.wormholeEjected).toBe(true);
    expect(inSnap('frag_t')).toBe(true);
  });

  it('no transit in lobby', () => {
    const { w0 } = setup();
    room.state = 'lobby';
    const { frag } = addChunks(w0);
    for (let i = 0; i < 10; i++) room.step(DT);
    expect(room.debrisWormholeTransits.length).toBe(0);
    expect(events.some(e => e.type === 'debris_wormhole_enter')).toBe(false);
    expect(room.sector.asteroidFragments.includes(frag) || frag.destroyed).toBe(true);
  });

  it('caps the hold list at 64 and swallows extras', () => {
    const { w0 } = setup();
    for (let i = 0; i < 70; i++) {
      room.sector.dynamicDebrisChunks.push({
        id: 'cap_' + i, kind: 'rock', radius: 4, mass: 5, ttl: 50, maxTtl: 50, ...toward(w0, 60 + i * 0.1),
      });
    }
    for (let i = 0; i < 20; i++) room.step(DT);
    expect(room.debrisWormholeTransits.length).toBe(64);
    expect(events.filter(e => e.type === 'debris_wormhole_enter').length).toBeGreaterThanOrEqual(70);
  });

  it('resets the hold list on match restart', () => {
    const { w0 } = setup();
    addChunks(w0);
    for (let i = 0; i < 20; i++) room.step(DT);
    expect(room.debrisWormholeTransits.length).toBeGreaterThan(0);
    room.startMatch(42);
    expect(room.debrisWormholeTransits.length).toBe(0);
  });
});
