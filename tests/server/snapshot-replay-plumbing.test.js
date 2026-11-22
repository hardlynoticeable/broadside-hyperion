/**
 * WI-7: compact snapshot wire format and extended replay frames.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';

const DT = 1 / 60;

function railgunAt(room, pos, tag) {
  room.projectiles.push({
    id: `p_${tag}`,
    type: 'railgun',
    shooterId: 'alpha',
    pos: { x: pos.x, y: pos.y, z: pos.z || 0 },
    vel: { x: 0, y: 0, z: 0 },
    damage: 250,
    radius: 6,
    lifetime: 5,
  });
}

function makeRoom() {
  const room = new GameRoom({ id: 'wi7', seed: 12345, aiEnabled: false });
  room.startMatch(12345);
  room.sector.gravityWells = [];
  room.ships.alpha.body.pos = { x: -4000, y: 0, z: 0 };
  room.ships.omega.body.pos = { x: 4000, y: 0, z: 0 };
  room.step(DT);
  return room;
}

describe('compact snapshot', () => {
  let room;
  beforeEach(() => { room = makeRoom(); });

  it('all-shattered snapshot grows by < 60 KB over the fresh one (seed 12345)', () => {
    const fresh = JSON.stringify(room.getSnapshot()).length;
    for (const a of room.sector.asteroids) {
      railgunAt(room, a.pos, a.id);
      room.step(DT);
    }
    room.step(DT);
    const snap = room.getSnapshot();
    expect(snap.sector.asteroidFragments.length).toBeGreaterThan(0);
    const grown = JSON.stringify(snap).length;
    expect(grown - fresh).toBeLessThan(60 * 1024);
  });

  it('fragments carry only renderer-read fields', () => {
    railgunAt(room, room.sector.asteroids[0].pos, 'a0');
    room.step(DT);
    const f = room.getSnapshot().sector.asteroidFragments[0];
    expect(Object.keys(f).sort()).toEqual(
      ['age', 'breakTime', 'cellIndex', 'id', 'parentRadius', 'pos', 'radius', 'shapeSeed', 'spinAxis', 'spinRate'].sort(),
    );
    expect(f).not.toHaveProperty('vel');
    expect(f).not.toHaveProperty('hp');
    expect(Math.abs(f.pos.x * 10 - Math.round(f.pos.x * 10))).toBeLessThan(1e-6);
  });

  it('rock bits have no vertices/vel; destroyed asteroids have no vertices', () => {
    const ast = room.sector.asteroids[0];
    railgunAt(room, ast.pos, 'a0');
    room.step(DT);
    const snap = room.getSnapshot();
    const rock = snap.sector.dynamicDebrisChunks.find(c => c.kind === 'rock');
    expect(rock).toBeDefined();
    for (const k of ['id', 'kind', 'pos', 'radius', 'angle', 'ttl', 'maxTtl']) expect(rock).toHaveProperty(k);
    expect(rock).not.toHaveProperty('vertices');
    expect(rock).not.toHaveProperty('vel');
    const dead = snap.sector.asteroids.find(a => a.id === ast.id);
    expect(dead.destroyed).toBe(true);
    expect(dead).not.toHaveProperty('vertices');
    expect(dead.pos).toBeDefined();
    expect(dead.radius).toBeGreaterThan(0);
    // live asteroids keep their polygon for the 2D fallback
    const live = snap.sector.asteroids.find(a => !a.destroyed);
    expect(Array.isArray(live.vertices)).toBe(true);
  });

  it('debris fields send ring data only; static debris chunks still present', () => {
    const snap = room.getSnapshot();
    for (const f of snap.sector.debrisFields) {
      expect(f).toHaveProperty('pos');
      expect(f).toHaveProperty('radius');
      expect(f).not.toHaveProperty('debrisChunks');
    }
    expect(snap.sector.debrisChunks.length).toBeGreaterThan(0);
  });
});

describe('replay frame sector fields', () => {
  it('captures sectorTime, fragments, debris, derelict and nebulae after shatter + derelict kill', () => {
    const room = makeRoom();
    railgunAt(room, room.sector.asteroids[0].pos, 'a0');
    room.step(DT);
    const d = room.sector.munitionsDerelict;
    d.hp = 0;
    d.destroyed = true;

    const rf = room.captureReplayFrame([]);
    expect(rf.sectorTime).toBeGreaterThan(0);
    expect(rf.asteroidFragments.length).toBeGreaterThan(0);
    expect(Object.keys(rf.asteroidFragments[0])).not.toContain('vel');
    expect(rf.debris.length).toBeGreaterThan(0);
    for (const k of ['id', 'pos', 'radius', 'kind', 'angle', 'ttl', 'maxTtl']) expect(rf.debris[0]).toHaveProperty(k);
    expect(rf.derelict).toMatchObject({ destroyed: true, hp: 0, maxHp: d.maxHp });
    expect(rf.derelict.pos).toBeDefined();
    expect(rf.nebulae.length).toBe(room.sector.ionNebulae.length);
    for (const k of ['id', 'surgeTimer', 'surgeInterval', 'surgeWarningSec', 'surgeCount']) expect(rf.nebulae[0]).toHaveProperty(k);
    expect(rf.destroyedAsteroidIds).toContain(room.sector.asteroids[0].id);
    expect(() => JSON.stringify(rf)).not.toThrow();
  });

  it('recorded frames during play carry the new fields', () => {
    const room = makeRoom();
    railgunAt(room, room.sector.asteroids[0].pos, 'a0');
    for (let i = 0; i < 4; i++) room.step(DT);
    const last = room.replayBuffer[room.replayBuffer.length - 1];
    expect(last).toHaveProperty('sectorTime');
    expect(last.asteroidFragments.length).toBeGreaterThan(0);
  });
});
