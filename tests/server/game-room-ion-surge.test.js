import { describe, it, expect, beforeEach } from 'vitest';
import { GameRoom, REPLAY_EVENT_TYPES } from '../../src/server/game-room.js';
import { rollIonSurgeInterval } from '../../src/world/sector-generator.js';

const DT = 1 / 60;

function captureEvents(room, store) {
  const orig = room.emitEvent.bind(room);
  room.emitEvent = (ev) => { store.push(ev); return orig(ev); };
}

describe('GameRoom — ion nebula surge (WI-4)', () => {
  let room;
  let events;
  let nebula;

  beforeEach(() => {
    room = new GameRoom({ id: 'ion_room', seed: 42, aiEnabled: false });
    events = [];
    room.startMatch(42);
    captureEvents(room, events);
    nebula = room.sector.ionNebulae[0];
    // Keep the nebula where alpha sits so a single step covers the surge
    nebula.pos = { x: -2200, y: 0, z: 0 };
    nebula.surgeTimer = nebula.surgeInterval - DT / 2; // next step crosses the (random) interval
    // Omega parked far away and out of the nebula
    room.ships.omega.body.pos = { x: 4000, y: 4000, z: 0 };
    room.ships.omega.body.vel = { x: 0, y: 0, z: 0 };
    room.ships.alpha.body.pos = { x: -2200, y: 0, z: 0 };
    room.ships.alpha.body.vel = { x: 0, y: 0, z: 0 };
    room.ships.alpha.shields.hp = { fore: 100, aft: 30, port: 0, starboard: 200 };
  });

  it('registers ion_surge as a replay event type', () => {
    expect(REPLAY_EVENT_TYPES.has('ion_surge')).toBe(true);
  });

  it('emits ion_surge for a ship inside the nebula and halves its shields', () => {
    const alpha = room.ships.alpha;
    room.step(DT);

    const surge = events.find(e => e.type === 'ion_surge');
    expect(surge).toBeTruthy();
    expect(surge.nebulaId).toBe(nebula.id);
    expect(surge.surgeCount).toBe(1);
    expect(surge.affectedShipIds).toEqual(['alpha']);
    expect(surge.radius).toBe(nebula.radius);
    expect(surge.pos).toEqual({ x: nebula.pos.x, y: nebula.pos.y, z: nebula.pos.z });
    expect(surge.shieldDrain.alpha.fore).toBeCloseTo(50, 0);
    expect(surge.shieldDrain.alpha.aft).toBeCloseTo(15, 0);
    expect(surge.shieldDrain.alpha.port).toBeCloseTo(0, 1); // empty quadrant, allow one regen tick
    expect(surge.shieldDrain.alpha.starboard).toBeCloseTo(100, 0);
    expect(Array.isArray(surge.scrambledTiles.alpha)).toBe(true);

    // Shield HP reflects the drain (shield regeneration is ~0.03 HP per tick, so allow a tolerance)
    expect(alpha.shields.hp.fore).toBeCloseTo(50, 0);
    expect(alpha.shields.hp.aft).toBeCloseTo(15, 0);
    expect(alpha.shields.hp.starboard).toBeCloseTo(100, 0);

    expect(nebula.surgeTimer).toBeLessThan(nebula.surgeInterval);
    expect(nebula.surgeInterval).toBe(rollIonSurgeInterval(nebula.seed, nebula.id, 1));
    expect(room._replayPendingEvents).toContain(surge);
  });

  it('exposes the ion_surge event in the snapshot events and serializes nebula surge fields', () => {
    room.step(DT);
    const snap = room.getSnapshot();
    expect(snap.events.some(e => e.type === 'ion_surge' && e.affectedShipIds.includes('alpha'))).toBe(true);
    const neb = snap.sector.ionNebulae.find(n => n.id === nebula.id);
    expect(neb.surgeCount).toBe(1);
    expect(neb.surgeInterval).toBe(rollIonSurgeInterval(nebula.seed, nebula.id, 1));
    expect(neb.surgeWarningSec).toBe(3.5);
    expect(typeof neb.surgeTimer).toBe('number');
  });

  it('emits ion_surge with no affected ships when nobody is inside the nebula', () => {
    room.ships.alpha.body.pos = { x: 0, y: 4500, z: 0 };
    room.ships.alpha.shields.hp = { fore: 100, aft: 30, port: 0, starboard: 200 };
    room.step(DT);
    const surge = events.find(e => e.type === 'ion_surge');
    expect(surge).toBeTruthy();
    expect(surge.affectedShipIds).toEqual([]);
    expect(room.ships.alpha.shields.hp.fore).toBeCloseTo(100, 0);
  });

  it('a ship in hyperspace jump is immune to the surge', () => {
    const alpha = room.ships.alpha;
    alpha.hyperspace.state = 'jumping';
    const before = { ...alpha.shields.hp };
    room.step(DT);

    const surge = events.find(e => e.type === 'ion_surge');
    expect(surge).toBeTruthy();
    expect(surge.affectedShipIds).not.toContain('alpha');
    expect(surge.shieldDrain.alpha).toBeUndefined();
    expect(surge.scrambledTiles.alpha).toBeUndefined();
    expect(alpha.shields.hp.fore).toBeCloseTo(before.fore, 0);
    expect(alpha.shields.hp.starboard).toBeCloseTo(before.starboard, 0);
  });

  it('a ship in wormhole transit is immune to the surge', () => {
    const alpha = room.ships.alpha;
    alpha.wormhole.state = 'transit';
    const before = { ...alpha.shields.hp };
    room.step(DT);

    const surge = events.find(e => e.type === 'ion_surge');
    expect(surge).toBeTruthy();
    expect(surge.affectedShipIds).not.toContain('alpha');
    expect(alpha.shields.hp.fore).toBeCloseTo(before.fore, 0);
    expect(alpha.shields.hp.aft).toBeCloseTo(before.aft, 0);
  });

  it('a destroyed ship inside the nebula is not affected', () => {
    const alpha = room.ships.alpha;
    alpha.destroyed = true;
    const before = { ...alpha.shields.hp };
    room.step(DT);
    const surge = events.find(e => e.type === 'ion_surge');
    expect(surge.affectedShipIds).not.toContain('alpha');
    expect(alpha.shields.hp.fore).toBeCloseTo(before.fore, 0);
  });

  it('does not surge while the match is in the lobby', () => {
    room.state = 'lobby';
    const timerBefore = nebula.surgeTimer;
    room.step(DT);
    expect(events.some(e => e.type === 'ion_surge')).toBe(false);
    expect(nebula.surgeTimer).toBe(timerBefore);
    expect(room.ships.alpha.shields.hp.fore).toBe(100);
  });
});
