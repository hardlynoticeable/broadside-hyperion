import { describe, it, expect, beforeEach } from 'vitest';
import { GameRoom, REPLAY_EVENT_TYPES } from '../../src/server/game-room.js';
import { createAsteroidFragments, DYNAMIC_DEBRIS_MAX } from '../../src/world/sector-generator.js';
import { hasLineOfSight } from '../../src/server/ai-crew.js';
import { isPointEmptySpace } from '../../src/systems/hyperspace.js';

const DT = 1 / 60;

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0));
}

function shotAt(room, type, pos, extra = {}) {
  room.projectiles.push({
    id: `${type}_${room.projectiles.length}_${Math.random()}`,
    type,
    shooterId: 'alpha',
    pos: { x: pos.x, y: pos.y, z: pos.z || 0 },
    vel: { x: 0, y: 0, z: 0 },
    damage: type === 'railgun' ? 250 : (type === 'laser' ? 18 : 400),
    radius: 6,
    lifetime: 5,
    ...extra,
  });
}

describe('GameRoom asteroid fracture integration', () => {
  let room;
  let events;

  beforeEach(() => {
    room = new GameRoom({ id: 'frac_room', seed: 12345, aiEnabled: false });
    room.startMatch(12345);
    room.sector.gravityWells = [];
    events = [];
    const orig = room.emitEvent.bind(room);
    room.emitEvent = (ev) => { events.push(ev); return orig(ev); };
    // Keep ships far from the action
    room.ships.alpha.body.pos = { x: -4000, y: 0, z: 0 };
    room.ships.omega.body.pos = { x: 4000, y: 0, z: 0 };
  });

  function shatterFirstAsteroid() {
    const ast = room.sector.asteroids[0];
    shotAt(room, 'railgun', ast.pos);
    room.step(DT);
    return ast;
  }

  it('REPLAY_EVENT_TYPES includes fragment events', () => {
    expect(REPLAY_EVENT_TYPES.has('asteroid_fragment_hit')).toBe(true);
    expect(REPLAY_EVENT_TYPES.has('asteroid_fragment_destroyed')).toBe(true);
  });

  it('initialises sector time and fragments, and advances time while playing', () => {
    expect(room.sector.time).toBe(0);
    expect(room.sector.asteroidFragments).toEqual([]);
    room.step(DT);
    room.step(DT);
    expect(room.sector.time).toBeCloseTo(2 * DT, 6);
  });

  it('railgun destruction spawns 4-6 fragments and reports fragmentIds', () => {
    const ast = shatterFirstAsteroid();
    expect(ast.destroyed).toBe(true);
    const frags = room.sector.asteroidFragments;
    expect(frags.length).toBeGreaterThanOrEqual(4);
    expect(frags.length).toBeLessThanOrEqual(6);
    const ev = events.find((e) => e.type === 'asteroid_destroyed');
    expect(ev.fragmentIds).toEqual(frags.map((f) => f.id));
    expect(ev.radius).toBe(ast.radius);
    expect(ev.debrisCount).toBeGreaterThanOrEqual(4);
  });

  it('fragments drift apart over 3 seconds', () => {
    shatterFirstAsteroid();
    const frags = room.sector.asteroidFragments;
    const pairs = [];
    for (let i = 0; i < frags.length; i++) for (let j = i + 1; j < frags.length; j++) pairs.push([i, j]);
    const before = pairs.map(([i, j]) => dist(frags[i].pos, frags[j].pos));
    for (let k = 0; k < 180; k++) room.step(DT);
    const after = pairs.map(([i, j]) => dist(frags[i].pos, frags[j].pos));
    const grown = after.filter((d, k) => d > before[k]).length;
    expect(grown).toBe(pairs.length);
  });

  it('laser hits damage a fragment without destroying it', () => {
    shatterFirstAsteroid();
    events.length = 0;
    const frag = room.sector.asteroidFragments[0];
    const hpBefore = frag.hp;
    shotAt(room, 'laser', frag.pos);
    const laser = room.projectiles[room.projectiles.length - 1];
    room.step(DT);
    const ev = events.find((e) => e.type === 'asteroid_fragment_hit');
    expect(ev).toBeDefined();
    expect(ev.fragmentId).toBe(frag.id);
    expect(ev.parentId).toBe(frag.parentId);
    expect(frag.hp).toBeLessThan(hpBefore);
    expect(room.sector.asteroidFragments).toContain(frag);
    expect(laser.destroyed).toBe(true);
  });

  it('railgun destroys a fragment into 6-8 rock bits and removes it', () => {
    shatterFirstAsteroid();
    events.length = 0;
    const frag = room.sector.asteroidFragments[0];
    const countBefore = room.sector.asteroidFragments.length;
    const chunksBefore = room.sector.dynamicDebrisChunks.length;
    shotAt(room, 'railgun', frag.pos);
    room.step(DT);
    const ev = events.find((e) => e.type === 'asteroid_fragment_destroyed');
    expect(ev).toBeDefined();
    expect(ev.fragmentId).toBe(frag.id);
    expect(ev.cause).toBe('railgun');
    expect(ev.debrisCount).toBeGreaterThanOrEqual(6);
    expect(ev.debrisCount).toBeLessThanOrEqual(8);
    expect(room.sector.asteroidFragments.length).toBe(countBefore - 1);
    expect(room.sector.asteroidFragments).not.toContain(frag);
    const added = room.sector.dynamicDebrisChunks.slice(chunksBefore);
    expect(added.length).toBeGreaterThanOrEqual(6);
    expect(added.every((c) => c.kind === 'rock')).toBe(true);
  });

  it('fragments are not deflection targets (not in debris list)', () => {
    shatterFirstAsteroid();
    for (const f of room.sector.asteroidFragments) {
      expect(room.sector.dynamicDebrisChunks).not.toContain(f);
    }
  });

  it('ship collides with a fragment: shields absorb first, hull untouched', () => {
    const ast = room.sector.asteroids[0];
    room.sector.asteroids = [];
    room.sector.debrisFields = [];
    room.sector.ionNebulae = [];
    const [frag] = createAsteroidFragments(ast, { breakTime: 0, rng: () => 0.5 });
    frag.pos = { x: 0, y: 3000, z: 0 };
    frag.vel = { x: 0, y: 0, z: 0 };
    room.sector.asteroidFragments = [frag];

    const ship = room.ships.alpha;
    const rShip = ship.body.hull?.hitShape === 'capsule'
      ? ship.body.hull.shieldCapsule.radius
      : (ship.body.length || 60) * 0.4;
    ship.body.pos = { x: frag.pos.x - (rShip + frag.radius - 2), y: frag.pos.y, z: 0 };
    ship.body.vel = { x: 80, y: 0, z: 0 };
    const hullBefore = ship.hullHp;
    const quads = ['fore', 'aft', 'port', 'starboard'];
    const shieldSum = () => quads.reduce((s, q) => s + (ship.shields.hp?.[q] ?? ship.shields.quadrants?.[q]?.hp ?? 0), 0);
    const shieldsBefore = shieldSum();

    room.step(DT);

    expect(ship.hullHp).toBe(hullBefore);
    expect(shieldSum()).toBeLessThan(shieldsBefore);
    expect(frag.vel.x).toBeGreaterThan(0);
  });

  it('rock bits expire after their ttl and the cap holds', () => {
    shatterFirstAsteroid();
    const chunk = room.sector.dynamicDebrisChunks[0];
    chunk.ttl = 0.05;
    for (let k = 0; k < 10; k++) room.step(DT);
    expect(room.sector.dynamicDebrisChunks).not.toContain(chunk);

    const many = [];
    for (let i = 0; i < 300; i++) {
      many.push({ id: `c${i}`, pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, angle: 0, omega: 0, radius: 5, kind: 'rock', ttl: 50, maxTtl: 50 });
    }
    room.pushDynamicChunks(many);
    expect(room.sector.dynamicDebrisChunks.length).toBe(DYNAMIC_DEBRIS_MAX);
    room.step(DT);
    expect(room.sector.dynamicDebrisChunks.length).toBeLessThanOrEqual(DYNAMIC_DEBRIS_MAX);
  });

  it('snapshot carries sector time, fragments, shapeSeed and chunk kind/ttl', () => {
    shatterFirstAsteroid();
    room.step(DT);
    const snap = room.getSnapshot();
    expect(snap.sector.time).toBeGreaterThan(0);
    expect(snap.sector.asteroidFragments.length).toBe(room.sector.asteroidFragments.length);
    const f = snap.sector.asteroidFragments[0];
    for (const k of ['id', 'cellIndex', 'shapeSeed', 'parentRadius', 'pos', 'radius', 'spinAxis', 'spinRate', 'breakTime', 'age']) {
      expect(f).toHaveProperty(k);
    }
    expect(snap.sector.asteroids[0].shapeSeed).toBeDefined();
    const chunk = snap.sector.dynamicDebrisChunks[0];
    expect(chunk.kind).toBe('rock');
    expect(typeof chunk.ttl).toBe('number');
    expect(typeof chunk.maxTtl).toBe('number');
    expect(() => JSON.stringify(snap)).not.toThrow();
  });

  it('restartMatch clears fragments and resets sector time', () => {
    shatterFirstAsteroid();
    room.step(DT);
    expect(room.sector.asteroidFragments.length).toBeGreaterThan(0);
    room.restartMatch(777);
    expect(room.sector.asteroidFragments).toEqual([]);
    expect(room.sector.time).toBe(0);
  });

  it('ship-explosion blast near an asteroid produces fragments and fragmentIds', () => {
    const ast = room.sector.asteroids[0];
    ast.hp = 1;
    const ship = room.ships.alpha;
    ship.body.pos = { x: ast.pos.x + ast.radius + 20, y: ast.pos.y, z: ast.pos.z || 0 };
    room.applyShipExplosionBlast(ship);
    expect(ast.destroyed).toBe(true);
    const ev = events.find((e) => e.type === 'asteroid_destroyed' && e.asteroidId === ast.id);
    expect(ev).toBeDefined();
    expect(ev.cause).toBe('ship_explosion');
    expect(ev.fragmentIds.length).toBeGreaterThanOrEqual(4);
    expect(ev.fragmentIds).toEqual(room.sector.asteroidFragments.filter((f) => f.parentId === ast.id).map((f) => f.id));
  });
});

describe('fracture AI / hyperspace awareness', () => {
  const frag = { id: 'f', pos: { x: 0, y: 0, z: 0 }, radius: 30, destroyed: false };

  it('hasLineOfSight is blocked by a fragment between two ships', () => {
    const a = { x: -500, y: 0, z: 0 };
    const b = { x: 500, y: 0, z: 0 };
    expect(hasLineOfSight(a, b, [])).toBe(true);
    expect(hasLineOfSight(a, b, [frag])).toBe(false);
    expect(hasLineOfSight(a, b, [{ ...frag, destroyed: true }])).toBe(true);
  });

  it('isPointEmptySpace rejects points next to a live fragment', () => {
    const sector = { arenaRadius: 5250, asteroidFragments: [{ ...frag, pos: { x: 1000, y: 0, z: 0 } }] };
    expect(isPointEmptySpace({ x: 1050, y: 0, z: 0 }, 30, null, sector, [], 0)).toBe(false);
    expect(isPointEmptySpace({ x: 2500, y: 0, z: 0 }, 30, null, sector, [], 0)).toBe(true);
  });
});
