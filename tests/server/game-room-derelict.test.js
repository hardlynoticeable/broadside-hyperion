import { describe, it, expect, beforeEach } from 'vitest';
import { GameRoom, REPLAY_EVENT_TYPES } from '../../src/server/game-room.js';
import { damageDerelict } from '../../src/combat/weapons.js';

const DT = 1 / 60;

function collect(room, store) {
  const orig = room.emitEvent.bind(room);
  room.emitEvent = (ev) => { store.push(ev); return orig(ev); };
}

describe('GameRoom — destructible munitions derelict', () => {
  let room;
  let events;
  let derelict;

  beforeEach(() => {
    room = new GameRoom({ id: 'der_room', seed: 42, aiEnabled: false });
    room.startMatch(42);
    events = [];
    collect(room, events);
    room.sector.gravityWells = [];
    derelict = room.sector.munitionsDerelict;
    derelict.vel = { x: 0, y: 0, z: 0 };
    derelict.pos = { x: 0, y: 0, z: 0 };
    for (const s of [room.ships.alpha, room.ships.omega]) {
      s.body.vel = { x: 0, y: 0, z: 0 };
    }
    room.ships.alpha.body.pos = { x: -2000, y: 0, z: 0 };
    room.ships.omega.body.pos = { x: 2000, y: 0, z: 0 };
  });

  function shot(type, damage, shooterId = 'alpha') {
    room.projectiles.push({
      id: `p_${Math.random()}`,
      type,
      shooterId,
      damage,
      radius: 6,
      pos: { x: derelict.pos.x, y: derelict.pos.y, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      lifetime: 5,
    });
  }

  const ofType = (t) => events.filter((e) => e.type === t);

  it('registers the new events for replay', () => {
    for (const t of ['derelict_hit', 'derelict_destroyed', 'derelict_explosion_hit']) {
      expect(REPLAY_EVENT_TYPES.has(t)).toBe(true);
    }
  });

  it('starts at 300 HP and a laser hit reduces it and emits derelict_hit', () => {
    expect(derelict.hp).toBe(300);
    shot('laser', 18);
    room.step(DT);
    expect(derelict.hp).toBe(282);
    const hits = ofType('derelict_hit');
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ derelictId: derelict.id, hp: 282, maxHp: 300, sourceId: 'alpha', weapon: 'laser' });
    expect(derelict.destroyed).toBe(false);
  });

  it('railgun + torpedo destroy it; derelict_destroyed credits the shooter', () => {
    shot('railgun', 250);
    room.step(DT);
    expect(derelict.destroyed).toBe(false);
    shot('torpedo', 400);
    room.step(DT);
    expect(derelict.destroyed).toBe(true);
    const d = ofType('derelict_destroyed');
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ derelictId: derelict.id, radius: 300, cause: 'torpedo', killerId: 'alpha' });
    expect(derelict.blastApplied).toBe(true);
  });

  it('ship inside the blast radius takes shield damage and an explosion_hit event', () => {
    const omega = room.ships.omega;
    omega.body.pos = { x: 100, y: 0, z: 0 };
    const before = Object.values(omega.shields.hp).reduce((a, b) => a + b, 0);
    shot('torpedo', 400);
    room.step(DT);
    const after = Object.values(omega.shields.hp).reduce((a, b) => a + b, 0);
    expect(after).toBeLessThan(before);
    const hits = ofType('derelict_explosion_hit');
    expect(hits).toHaveLength(1);
    expect(hits[0].targetId).toBe('omega');
  });

  it('ship at 400 m is unaffected', () => {
    const omega = room.ships.omega;
    omega.body.pos = { x: 400, y: 0, z: 0 };
    shot('torpedo', 400);
    room.step(DT);
    expect(ofType('derelict_explosion_hit')).toHaveLength(0);
    expect(ofType('derelict_destroyed')).toHaveLength(1);
  });

  it('intangible ship (hyperspace jump) is immune', () => {
    const omega = room.ships.omega;
    omega.body.pos = { x: 100, y: 0, z: 0 };
    omega.hyperspace.state = 'jumping';
    shot('torpedo', 400);
    room.step(DT);
    expect(ofType('derelict_explosion_hit')).toHaveLength(0);
  });

  it('damages nearby asteroids and pushes debris', () => {
    const ast = room.sector.asteroids[0];
    ast.destroyed = false;
    ast.pos = { x: 200, y: 0, z: 0 };
    ast.radius = 40;
    ast.hp = ast.maxHp = 100;
    const chunk = { pos: { x: 120, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, mass: 300 };
    room.sector.dynamicDebrisChunks = [chunk];
    shot('torpedo', 400);
    room.step(DT);
    expect(ast.hp).toBeLessThan(100);
    expect(chunk.vel.x).toBeGreaterThan(0);
  });

  it('kills a 20 HP ship inside the radius with cause derelict_explosion and credits the shooter', () => {
    const omega = room.ships.omega;
    omega.body.pos = { x: 100, y: 0, z: 0 };
    omega.shields.hp = { fore: 0, aft: 0, port: 0, starboard: 0 };
    omega.hullHp = 20;
    omega.body.hullHp = 20;
    shot('torpedo', 400, 'alpha');
    room.step(DT);
    const kb = ofType('killing_blow');
    expect(kb).toHaveLength(1);
    expect(kb[0]).toMatchObject({ victimId: 'omega', cause: 'derelict_explosion', killerId: 'alpha' });
    expect(omega.destroyed).toBe(true);
    expect(room.slowMoActive).toBe(true);
    expect(room.winner).toBe('alpha');
  });

  it('detonates exactly once through a ship-explosion chain', () => {
    const alpha = room.ships.alpha;
    alpha.body.pos = { x: 60, y: 0, z: 0 };
    derelict.hp = 5;
    room.destroyShip(alpha, { cause: 'combat', killerId: 'omega' });
    expect(derelict.destroyed).toBe(true);
    expect(derelict.destroyCause).toBe('ship_explosion');
    expect(derelict.destroyedBy).toBe('omega');
    expect(ofType('derelict_destroyed')).toHaveLength(1);
    for (let i = 0; i < 10; i++) room.step(DT);
    expect(ofType('derelict_destroyed')).toHaveLength(1);
  });

  it('does not resupply after destruction and stops drifting', () => {
    damageDerelict(derelict, 1000, { cause: 'test', sourceId: 'alpha' });
    room.step(DT);
    expect(derelict.blastApplied).toBe(true);
    derelict.vel = { x: 1, y: 0, z: 0 };
    const alpha = room.ships.alpha;
    alpha.body.pos = { x: derelict.pos.x + 40, y: derelict.pos.y, z: 0 };
    alpha.body.vel = { x: 0, y: 0, z: 0 };
    alpha.weapons.magazine = 2;
    const x0 = derelict.pos.x;
    for (let i = 0; i < 400; i++) room.step(DT);
    expect(alpha.weapons.magazine).toBe(2);
    expect(derelict.pos.x).toBe(x0);
  });

  it('flak in range damages the derelict by 60 and emits derelict_hit; out of range, unpowered, uncooled, or damaged flak scales/blocks accordingly', () => {
    const alpha = room.ships.alpha;
    room.addPlayer('p1', 'Tester');
    room.joinStation('p1', 'alpha', 'weapons');
    alpha.powerMap.weapons_flak = 1.0;
    alpha.body.pos = { x: derelict.pos.x + 100, y: 0, z: 0 };
    room.handleClientMessage('p1', { type: 'weapons_input', fireFlak: true });
    expect(derelict.hp).toBe(240);
    expect(ofType('derelict_hit')).toHaveLength(1);

    // 50% flak health -> 30 damage at 100% power
    alpha.weapons.flakCooldown = 0;
    alpha.weapons.flakHardware.health = 50;
    room.handleClientMessage('p1', { type: 'weapons_input', fireFlak: true });
    expect(derelict.hp).toBe(210);
    expect(ofType('derelict_hit')).toHaveLength(2);

    // Zero power blocks flak
    alpha.weapons.flakHardware.health = 100;
    alpha.weapons.flakCooldown = 0;
    alpha.powerMap.weapons_flak = 0;
    room.handleClientMessage('p1', { type: 'weapons_input', fireFlak: true });
    expect(derelict.hp).toBe(210);
    expect(alpha.weapons.flakCooldown).toBe(0);

    // Zero coolant still fires flak (builds heat toward thermal failure)
    alpha.powerMap.weapons_flak = 1.0;
    alpha.powerMap.coolantMap.weapons_flak = 0;
    room.handleClientMessage('p1', { type: 'weapons_input', fireFlak: true });
    expect(derelict.hp).toBe(150);
    expect(alpha.weapons.flakCooldown).toBeGreaterThan(0);
    expect(alpha.weapons.flakHeat).toBeGreaterThan(0);

    // Zero health blocks flak
    alpha.weapons.flakCooldown = 0;
    alpha.weapons.flakHardware.health = 0;
    room.handleClientMessage('p1', { type: 'weapons_input', fireFlak: true });
    expect(derelict.hp).toBe(150);
    expect(alpha.weapons.flakCooldown).toBe(0);

    // Out of range does not damage derelict
    alpha.weapons.flakHardware.health = 100;
    alpha.powerMap.coolantMap.weapons_flak = 1.0;
    alpha.weapons.flakCooldown = 0;
    alpha.body.pos = { x: derelict.pos.x + 2000, y: 0, z: 0 };
    room.handleClientMessage('p1', { type: 'weapons_input', fireFlak: true });
    expect(derelict.hp).toBe(150);
  });

  it('snapshot carries derelict hp/maxHp/destroyed and a new match resets it', () => {
    shot('laser', 18);
    room.step(DT);
    const snap = room.getSnapshot();
    expect(snap.sector.munitionsDerelict).toMatchObject({ hp: 282, maxHp: 300, destroyed: false });
    damageDerelict(derelict, 1000, { cause: 'test', sourceId: 'alpha' });
    room.step(DT);
    expect(room.getSnapshot().sector.munitionsDerelict.destroyed).toBe(true);
    room.restartMatch(42);
    const fresh = room.sector.munitionsDerelict;
    expect(fresh.hp).toBe(300);
    expect(fresh.destroyed).toBe(false);
    expect(fresh.blastApplied).toBe(false);
  });
});
