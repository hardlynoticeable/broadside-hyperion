import { describe, it, expect } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';

const DT = 1 / 60;

function makeRoom({ alphaHull = 'dreadnought', omegaHull = 'frigate', seed = 4242 } = {}) {
  const room = new GameRoom({ id: 'mg_room', seed, aiEnabled: false });
  room.configureDrydock('alpha', { hullClass: alphaHull });
  room.configureDrydock('omega', { hullClass: omegaHull });
  room.startMatch(seed);
  room.sector.gravityWells = [];
  room.sector.asteroids = [];
  room.addPlayer('w', 'Gunner', { team: 'alpha', station: 'weapons' });
  room.addPlayer('h', 'Pilot', { team: 'alpha', station: 'helm' });
  room.addPlayer('e', 'Eng', { team: 'alpha', station: 'engineer' });
  room.addPlayer('s', 'Spec');
  return room;
}

function place(room, alphaPos, enemyPos, angle = 0, pitch = 0) {
  const a = room.ships.alpha;
  a.body.pos.x = alphaPos.x; a.body.pos.y = alphaPos.y; a.body.pos.z = alphaPos.z;
  a.body.angle = angle; a.body.pitch = pitch; a.body.rollAngle = 0;
  a.body.vel.x = 0; a.body.vel.y = 0; a.body.vel.z = 0;
  const o = room.ships.omega;
  o.body.pos.x = enemyPos.x; o.body.pos.y = enemyPos.y; o.body.pos.z = enemyPos.z;
  o.body.vel.x = 0; o.body.vel.y = 0; o.body.vel.z = 0;
}

describe('manual gunnery server protocol', () => {
  it('releaseRailgun with boresight flies along the bow and leaves weaponsInput.aim untouched', () => {
    for (const hull of ['dreadnought', 'frigate', 'corvette']) {
      const room = makeRoom({ alphaHull: hull });
      place(room, { x: 0, y: 0, z: 0 }, { x: -4000, y: 3000, z: 0 }, 0.3, 0.1);
      room.handleClientMessage('w', { type: 'weapons_input', aimAngle: 2.0, aimPitch: -0.4 });
      const ship = room.ships.alpha;
      ship.weapons.chargeProgress = 1.0;
      ship.weapons.railgunCooldown = 0;
      room.handleClientMessage('w', { type: 'weapons_input', releaseRailgun: true, boresight: true });
      const slug = room.projectiles.find((p) => p.type === 'railgun' && p.shooterId === 'alpha');
      expect(slug, hull).toBeTruthy();
      expect(slug.aimAngle).toBeCloseTo(0.3, 3);
      expect(slug.aimPitch).toBeCloseTo(0.1, 3);
      expect(ship.weaponsInput.aimAngle).toBeCloseTo(2.0, 6);
      expect(ship.weaponsInput.aimPitch).toBeCloseTo(-0.4, 6);
    }
  });

  it('a plain release on a fixed-bow hull still follows the gunner aim (boresight is opt-in)', () => {
    const room = makeRoom({ alphaHull: 'dreadnought' });
    place(room, { x: 0, y: 0, z: 0 }, { x: -4000, y: 3000, z: 0 }, 0, 0);
    room.handleClientMessage('w', { type: 'weapons_input', aimAngle: 0.01, aimPitch: 0 });
    const ship = room.ships.alpha;
    ship.weapons.chargeProgress = 1.0;
    ship.weapons.railgunCooldown = 0;
    room.handleClientMessage('w', { type: 'weapons_input', releaseRailgun: true });
    const slug = room.projectiles.find((p) => p.type === 'railgun' && p.shooterId === 'alpha');
    expect(slug.aimAngle).toBeCloseTo(0.01, 3);
  });

  it('dumbfire torpedo flies straight along the bow and never homes on the enemy', () => {
    const room = makeRoom({ alphaHull: 'dreadnought' });
    // Enemy far off to the north-west of a ship whose bow points east.
    place(room, { x: 0, y: 0, z: 0 }, { x: 600, y: 2500, z: 0 }, 0, 0);
    room.handleClientMessage('w', { type: 'weapons_input', launchTorpedo: true, dumbfire: true });
    const torp = room.projectiles.find((p) => p.type === 'torpedo' && p.shooterId === 'alpha');
    expect(torp).toBeTruthy();
    expect(torp.targetId).toBeNull();
    expect(torp.targetType).toBe('none');
    expect(Math.atan2(torp.vel.y, torp.vel.x)).toBeCloseTo(0, 6);
    const ev = room.getSnapshot().events.find((e) => e.type === 'torpedo_launched');
    expect(ev.targetType).toBe('none');
    for (let i = 0; i < 180; i++) room.step(DT);
    expect(Math.atan2(torp.vel.y, torp.vel.x)).toBeCloseTo(0, 6);
    expect(Math.abs(torp.vel.z || 0)).toBeLessThan(1e-6);
  });

  it('dumbfire torpedo still damages a ship in its path and never hits the shooter', () => {
    const room = makeRoom({ alphaHull: 'dreadnought', omegaHull: 'corvette' });
    place(room, { x: 0, y: 0, z: 0 }, { x: 900, y: 0, z: 0 }, 0, 0);
    const enemy = room.ships.omega;
    const hullBefore = enemy.hullHp;
    const shieldsBefore = JSON.stringify(enemy.shields.hp ?? enemy.shields.quadrants ?? {});
    const alphaHullBefore = room.ships.alpha.hullHp;
    room.handleClientMessage('w', { type: 'weapons_input', launchTorpedo: true, dumbfire: true });
    let hit = false;
    for (let i = 0; i < 60 * 12; i++) {
      room.step(DT);
      const evs = room.getSnapshot().events;
      if (evs.some((e) => e.type === 'torpedo_hit')) hit = true;
    }
    const changed = enemy.hullHp < hullBefore
      || JSON.stringify(enemy.shields.hp ?? enemy.shields.quadrants ?? {}) !== shieldsBefore;
    expect(hit || changed).toBe(true);
    expect(room.ships.alpha.hullHp).toBe(alphaHullBefore);
  });

  it('dumbfire respects the torpedo cooldown and magazine', () => {
    const room = makeRoom({ alphaHull: 'frigate' });
    place(room, { x: 0, y: 0, z: 0 }, { x: 3000, y: 3000, z: 0 }, 0, 0);
    room.handleClientMessage('w', { type: 'weapons_input', launchTorpedo: true, dumbfire: true });
    room.handleClientMessage('w', { type: 'weapons_input', launchTorpedo: true, dumbfire: true });
    expect(room.projectiles.filter((p) => p.type === 'torpedo' && p.shooterId === 'alpha')).toHaveLength(1);
  });

  it('boresight and dumbfire follow body yaw / pitch with a non-zero roll', () => {
    for (const hull of ['dreadnought', 'frigate', 'corvette']) {
      const room = makeRoom({ alphaHull: hull });
      place(room, { x: 0, y: 0, z: 0 }, { x: -4000, y: 3000, z: 0 }, 0.4, 0.15);
      room.ships.alpha.body.rollAngle = 1.1;
      room.handleClientMessage('w', { type: 'weapons_input', aimAngle: -1.0, aimPitch: 0.3 });
      room.ships.alpha.weapons.chargeProgress = 1.0;
      room.ships.alpha.weapons.railgunCooldown = 0;
      room.handleClientMessage('w', { type: 'weapons_input', releaseRailgun: true, boresight: true });
      const slug = room.projectiles.find((p) => p.type === 'railgun' && p.shooterId === 'alpha');
      expect(slug, hull).toBeTruthy();
      expect(slug.aimAngle).toBeCloseTo(0.4, 3);
      expect(slug.aimPitch).toBeCloseTo(0.15, 3);
      room.handleClientMessage('w', { type: 'weapons_input', launchTorpedo: true, dumbfire: true });
      const torp = room.projectiles.find((p) => p.type === 'torpedo' && p.shooterId === 'alpha');
      expect(torp, hull).toBeTruthy();
      expect(Math.atan2(torp.vel.y, torp.vel.x)).toBeCloseTo(0.4, 2);
      expect(torp.vel.z).toBeGreaterThan(0);
      expect(torp.targetId).toBeNull();
    }
  });

  it('station isolation: only the weapons seat can send boresight / dumbfire', () => {
    const room = makeRoom({ alphaHull: 'dreadnought' });
    place(room, { x: 0, y: 0, z: 0 }, { x: 4000, y: 4000, z: 0 });
    room.ships.alpha.weapons.chargeProgress = 1.0;
    for (const id of ['h', 'e', 's']) {
      expect(room.handleClientMessage(id, { type: 'weapons_input', launchTorpedo: true, dumbfire: true })).toBe(false);
      expect(room.handleClientMessage(id, { type: 'weapons_input', releaseRailgun: true, boresight: true })).toBe(false);
    }
    expect(room.projectiles.filter((p) => p.shooterId === 'alpha')).toHaveLength(0);
  });
});
