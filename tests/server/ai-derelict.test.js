import { describe, it, expect, beforeEach } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import { AIWeapons, findTacticalDerelictShot } from '../../src/server/ai-crew.js';
import { DERELICT_EXPLOSION_SPEC } from '../../src/combat/weapons.js';

const DT = 1 / 60;

function makeDerelict(overrides = {}) {
  return {
    id: 'derelict_test',
    pos: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    hp: 450,
    maxHp: 450,
    destroyed: false,
    ...overrides,
  };
}

describe('findTacticalDerelictShot (pure)', () => {
  let room;
  let alpha;
  let omega;
  let derelict;

  beforeEach(() => {
    room = new GameRoom({ id: 'ai_derelict_pure', seed: 42, aiEnabled: false });
    room.startMatch(42);
    alpha = room.ships.alpha;
    omega = room.ships.omega;
    alpha.body.vel = { x: 0, y: 0, z: 0 };
    omega.body.vel = { x: 0, y: 0, z: 0 };
    alpha.body.pos = { x: -900, y: 0, z: 0 };
    omega.body.pos = { x: 200, y: 0, z: 0 };
    alpha.powerMap = { ...alpha.powerMap, weapons_laser: 1, weapons_railgun: 1 };
    alpha.targetAvailable = true;
    alpha.sensorsOnline = true;
    derelict = makeDerelict();
  });

  it('returns the shot when the enemy is 200 m from the derelict and self is 900 m away with clear LOS', () => {
    const shot = findTacticalDerelictShot(alpha, omega, derelict, []);
    expect(shot).not.toBeNull();
    expect(shot.target).toBe(derelict);
    expect(shot.weapon).toBe('laser');
    expect(shot.aimPos).toBeDefined();
    expect(Number.isFinite(shot.aimPos.x)).toBe(true);
    expect(Number.isFinite(shot.aimPos.y)).toBe(true);
  });

  it('returns null when self is 300 m from the derelict (too close)', () => {
    alpha.body.pos = { x: -300, y: 0, z: 0 };
    expect(findTacticalDerelictShot(alpha, omega, derelict, [])).toBeNull();
  });

  it('returns null when the enemy is 700 m from the derelict (outside the blast)', () => {
    omega.body.pos = { x: 700, y: 0, z: 0 };
    expect(findTacticalDerelictShot(alpha, omega, derelict, [])).toBeNull();
  });

  it('returns null when the derelict is destroyed', () => {
    derelict.destroyed = true;
    derelict.hp = 0;
    expect(findTacticalDerelictShot(alpha, omega, derelict, [])).toBeNull();
  });

  it('returns null when the derelict is missing', () => {
    expect(findTacticalDerelictShot(alpha, omega, null, [])).toBeNull();
  });

  it('returns null when an asteroid blocks line of sight', () => {
    const blocker = { id: 'blk', pos: { x: -450, y: 0, z: 0 }, radius: 100, destroyed: false };
    expect(findTacticalDerelictShot(alpha, omega, derelict, [blocker])).toBeNull();
  });

  it('returns null when the enemy is intangible (hyperspace jump or wormhole transit)', () => {
    omega.hyperspace = { state: 'jumping' };
    expect(findTacticalDerelictShot(alpha, omega, derelict, [])).toBeNull();
    omega.hyperspace = { state: 'ready' };
    omega.wormhole = { state: 'transit' };
    expect(findTacticalDerelictShot(alpha, omega, derelict, [])).toBeNull();
  });

  it('returns null when the enemy is destroyed or has no hull', () => {
    omega.hullHp = 0;
    expect(findTacticalDerelictShot(alpha, omega, derelict, [])).toBeNull();
  });

  it('returns null when the enemy is not known to the friendly sensors', () => {
    alpha.targetAvailable = false;
    expect(findTacticalDerelictShot(alpha, omega, derelict, [])).toBeNull();
    alpha.targetAvailable = true;
    alpha.sensorsOnline = false;
    expect(findTacticalDerelictShot(alpha, omega, derelict, [])).toBeNull();
  });

  it('uses the laser within 1200 m', () => {
    alpha.body.pos = { x: -1100, y: 0, z: 0 };
    const shot = findTacticalDerelictShot(alpha, omega, derelict, []);
    expect(shot?.weapon).toBe('laser');
  });

  it('uses the railgun beyond laser range but within railgun range', () => {
    alpha.body.pos = { x: -1500, y: 0, z: 0 };
    const shot = findTacticalDerelictShot(alpha, omega, derelict, []);
    expect(shot?.weapon).toBe('railgun');
  });

  it('returns null beyond railgun range', () => {
    alpha.body.pos = { x: -2400, y: 0, z: 0 };
    expect(findTacticalDerelictShot(alpha, omega, derelict, [])).toBeNull();
  });

  it('prefers the railgun for a finishing shot on a derelict at or below railgun damage', () => {
    derelict.hp = 200;
    const shot = findTacticalDerelictShot(alpha, omega, derelict, []);
    expect(shot?.weapon).toBe('railgun');
  });

  it('exports the safety distances it relies on', () => {
    expect(DERELICT_EXPLOSION_SPEC.radius).toBe(600);
  });
});

describe('AIWeapons derelict shooting (integration)', () => {
  let room;
  let alpha;
  let omega;
  let derelict;
  let events;

  beforeEach(() => {
    room = new GameRoom({ id: 'ai_derelict_int', seed: 42, aiEnabled: false });
    room.startMatch(42);
    events = [];
    const orig = room.emitEvent.bind(room);
    room.emitEvent = (ev) => { events.push(ev); return orig(ev); };
    room.sector.gravityWells = [];
    room.sector.asteroids = [];
    derelict = room.sector.munitionsDerelict;
    derelict.pos = { x: 0, y: 0, z: 0 };
    derelict.vel = { x: 0, y: 0, z: 0 };
    derelict.hp = 450;
    derelict.maxHp = 450;
    derelict.destroyed = false;
    alpha = room.ships.alpha;
    omega = room.ships.omega;
    for (const s of [alpha, omega]) {
      s.body.vel = { x: 0, y: 0, z: 0 };
    }
    alpha.body.pos = { x: -900, y: 0, z: 0 };
    alpha.body.angle = 0;
    alpha.body.pitch = 0;
    alpha.body.rollAngle = 0;
    omega.body.pos = { x: 200, y: 0, z: 0 };
    alpha.weapons.updateTurrets(1.0, alpha.body, 0, 0, 900, alpha.powerMap);
  });

  it('aims the turret at the derelict and fires a projectile toward it', () => {
    AIWeapons.update(alpha, omega, room, DT);
    expect(Math.abs(alpha.turretAngle)).toBeLessThan(0.01);
    const shot = room.projectiles.find((p) => p.type === 'laser' || p.type === 'railgun');
    expect(shot).toBeDefined();
    expect(shot.shooterId).toBe('alpha');
    expect(room.projectiles.some((p) => p.type === 'torpedo')).toBe(false);
  });

  it('shoots the derelict, destroys it, and damages the enemy caught in the blast', () => {
    const maxTicks = 60 * 60;
    for (let i = 0; i < maxTicks; i++) {
      AIWeapons.update(alpha, omega, room, DT);
      room.step(DT);
      if (derelict.destroyed) break;
    }

    const hits = events.filter((e) => e.type === 'derelict_hit' && e.sourceId === 'alpha');
    expect(hits.length).toBeGreaterThan(0);
    expect(derelict.destroyed).toBe(true);

    const destroyed = events.filter((e) => e.type === 'derelict_destroyed');
    expect(destroyed).toHaveLength(1);
    expect(destroyed[0].killerId).toBe('alpha');

    // Let the blast resolve (it applies within the same tick as destruction)
    const blastHits = events.filter((e) => e.type === 'derelict_explosion_hit' && e.targetId === 'omega');
    expect(blastHits.length).toBeGreaterThan(0);
  });

  it('does not shoot the derelict when the friendly ship is inside the safety radius', () => {
    // Off-axis so normal enemy fire from alpha to omega does not cross the derelict
    alpha.body.pos = { x: -300, y: 200, z: 0 };
    omega.body.pos = { x: 0, y: 200, z: 0 };
    for (let i = 0; i < 120; i++) {
      AIWeapons.update(alpha, omega, room, DT);
      room.step(DT);
    }
    expect(events.filter((e) => e.type === 'derelict_hit' && e.sourceId === 'alpha')).toHaveLength(0);
  });
});
