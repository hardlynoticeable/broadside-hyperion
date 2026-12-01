import { describe, it, expect } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';

function makeRoom() {
  const room = new GameRoom({ id: 'capsule_hit', seed: 7, aiEnabled: false });
  room.configureDrydock('alpha', { hullClass: 'dreadnought' });
  room.startMatch(7);
  const alpha = room.ships.alpha;
  const omega = room.ships.omega;
  alpha.body.pos = { x: 0, y: 0, z: 0 };
  alpha.body.vel = { x: 0, y: 0, z: 0 };
  alpha.body.angle = 0;
  alpha.body.pitch = 0;
  alpha.body.rollAngle = 0;
  alpha.body.omega = 0;
  omega.body.pos = { x: 3000, y: 3000, z: 0 };
  omega.body.vel = { x: 0, y: 0, z: 0 };
  for (const q of ['fore', 'aft', 'port', 'starboard']) {
    alpha.shields.hp[q] = alpha.shields.getQuadrantCapHp(q);
  }
  return { room, alpha, omega };
}

function laserAt(id, pos) {
  return {
    id, shooterId: 'omega', type: 'laser', damage: 18, shieldMultiplier: 2.0,
    pos: { ...pos }, vel: { x: 0, y: 0, z: 0 }, radius: 5, destroyed: false, lifetime: 5,
  };
}

describe('GameRoom capsule hit volume (dreadnought)', () => {
  it('a laser 100 m off the beam misses where the old 149.85 m sphere would hit', () => {
    const { room, alpha } = makeRoom();
    expect(alpha.hullClass).toBe('dreadnought');
    const before = { ...alpha.shields.hp };
    room.projectiles.push(laserAt('miss', { x: 0, y: 100, z: 0 }));
    room.step(1 / 60);
    expect(alpha.shields.hp).toEqual(before);
    expect(alpha.hullHp).toBe(alpha.maxHullHp);
  });

  it('a laser 58 m off the beam misses (capsule 52.33 m + bolt radius 5 = 57.33 m)', () => {
    const { room, alpha } = makeRoom();
    const before = { ...alpha.shields.hp };
    room.projectiles.push(laserAt('edge_miss', { x: 0, y: 58, z: 0 }));
    room.step(1 / 60);
    expect(alpha.shields.hp).toEqual(before);
  });

  it('a laser at the starboard hull registers on the starboard shield', () => {
    const { room, alpha } = makeRoom();
    const before = alpha.shields.hp.starboard;
    const portBefore = alpha.shields.hp.port;
    room.projectiles.push(laserAt('hit_stbd', { x: 10, y: 52, z: 0 }));
    room.step(1 / 60);
    expect(alpha.shields.hp.starboard).toBeLessThan(before);
    expect(alpha.shields.hp.port).toBe(portBefore);
  });

  it('a laser at the bow tip registers on the fore shield, stern tip on aft, -Y on port', () => {
    const cases = [
      ['fore', { x: 176, y: 0, z: 0 }],
      ['aft', { x: -176, y: 0, z: 0 }],
      ['port', { x: 0, y: -51, z: 0 }],
    ];
    for (const [quad, pos] of cases) {
      const { room, alpha } = makeRoom();
      const before = alpha.shields.hp[quad];
      room.projectiles.push(laserAt('q_' + quad, pos));
      room.step(1 / 60);
      expect(alpha.shields.hp[quad]).toBeLessThan(before);
    }
  });

  it('a stationary asteroid beside the beam at 50 m clearance does not collide', () => {
    const { room, alpha } = makeRoom();
    room.sector.asteroids = [{
      id: 'ast_beam', pos: { x: 0, y: 52.33 + 50 + 20, z: 0 }, radius: 20, hp: 500, maxHp: 500,
      destroyed: false, shapeSeed: 1, vertices: [],
    }];
    const hp = alpha.hullHp;
    const shield = { ...alpha.shields.hp };
    room.step(1 / 60);
    expect(alpha.hullHp).toBe(hp);
    expect(alpha.shields.hp).toEqual(shield);
  });
});
