import { describe, it, expect, beforeEach } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import { generateSector } from '../../src/world/sector-generator.js';

const DT = 1 / 60;

function setup(seed = 12345) {
  const room = new GameRoom({ id: 'ast_coll', seed, aiEnabled: false });
  room.startMatch(seed);
  const events = [];
  const orig = room.emitEvent.bind(room);
  room.emitEvent = (ev) => { events.push(ev); return orig(ev); };
  return { room, events };
}

function isolate(room, { asteroids = [], fragments = [], debris = [], wells = [] } = {}) {
  room.sector.asteroids = asteroids;
  room.sector.asteroidFragments = fragments;
  room.sector.dynamicDebrisChunks = debris;
  room.sector.gravityWells = wells;
  room.sector.debrisFields = [];
  room.sector.munitionsDerelict = null;
  room.sector.ionNebulae = [];
}

function stepN(room, n) {
  for (let i = 0; i < n; i++) room.step(DT);
}

function makeFragment(id, pos, vel, radius) {
  return {
    id, shapeSeed: 7, parentRadius: 200, cellIndex: 0,
    pos: { ...pos }, vel: { ...vel }, radius,
    hp: Math.round(radius * 2.5), maxHp: Math.round(radius * 2.5),
    mass: 2.0 * radius ** 3, age: 5, breakTime: 0,
    spinAxis: { x: 0, y: 0, z: 1 }, spinRate: 0.3,
  };
}

function relocate(room, ast, pos) {
  // Rebuild from a fresh generator record so vertices match the new position.
  const fresh = generateSector(room.seed).asteroids.find((a) => a.id === ast.id) || ast;
  fresh.pos = { ...fresh.pos };
  const dx = pos.x - fresh.pos.x, dy = pos.y - fresh.pos.y, dz = pos.z - (fresh.pos.z || 0);
  fresh.pos = { ...pos };
  if (Array.isArray(fresh.vertices)) {
    fresh.vertices = fresh.vertices.map((v) => ({ x: v.x + dx, y: v.y + dy, z: (v.z || 0) + dz }));
  }
  return fresh;
}

function freshAsteroid(room, pos, minRadius = 0) {
  const gen = generateSector(room.seed).asteroids.filter((a) => a.radius >= minRadius);
  return relocate(room, gen[0], pos);
}

describe('asteroid collisions (server integration)', () => {
  let room, events;
  beforeEach(() => {
    ({ room, events } = setup());
  });

  it('a fragment hitting an intact asteroid damages both and emits asteroid_collision', () => {
    const ast = freshAsteroid(room, { x: 0, y: 0, z: 0 });
    const r = ast.radius;
    const frag = makeFragment('frag_t1', { x: -(r + 60), y: 0, z: 0 }, { x: 30, y: 0, z: 0 }, 25);
    isolate(room, { asteroids: [ast], fragments: [frag] });
    const hp0 = ast.hp ?? ast.maxHp ?? Math.round(r * 2.5);
    for (let i = 0; i < 120 && !events.some((e) => e.type === 'asteroid_collision'); i++) {
      room.step(DT);
    }
    const ev = events.find((e) => e.type === 'asteroid_collision');
    expect(ev).toBeTruthy();
    expect(ev.damage).toBeGreaterThan(0);
    expect(ast.awake).toBe(true);
    expect(ast.hp).toBeLessThan(hp0);
    expect(frag.hp).toBeLessThan(Math.round(25 * 2.5));
  });

  it('a fast heavy fragment breaks a small asteroid with cause collision', () => {
    const ast = freshAsteroid(room, { x: 0, y: 0, z: 0 });
    const r = ast.radius;
    ast.hp = 5;
    const frag = makeFragment('frag_t2', { x: -(r + 80), y: 0, z: 0 }, { x: 120, y: 0, z: 0 }, 60);
    frag.hp = frag.maxHp = 100000;
    isolate(room, { asteroids: [ast], fragments: [frag] });
    stepN(room, 120);
    const ev = events.find((e) => e.type === 'asteroid_destroyed' && e.cause === 'collision');
    expect(ev).toBeTruthy();
    expect(ast.destroyed).toBe(true);
    expect(room.sector.asteroidFragments.some((f) => f.parentId === ast.id)).toBe(true);
  });

  it('ship ram wakes the asteroid slightly and bounces the ship', () => {
    const ast = freshAsteroid(room, { x: 0, y: 0, z: 0 });
    isolate(room, { asteroids: [ast] });
    const ship = room.ships.alpha;
    const rShip = ship.body.hull?.hitShape === 'capsule'
      ? ship.body.hull.shieldCapsule.radius
      : (ship.body.length || 60) * 0.4;
    ship.body.angle = Math.PI / 2;
    ship.body.pos.x = -(ast.radius + rShip - 4);
    ship.body.pos.y = 0;
    ship.body.pos.z = 0;
    ship.body.vel.x = 40; ship.body.vel.y = 0; ship.body.vel.z = 0;
    ship.body.omega = 0;
    stepN(room, 2);
    expect(ast.awake).toBe(true);
    const sp = Math.hypot(ast.vel.x, ast.vel.y, ast.vel.z);
    expect(sp).toBeGreaterThan(0);
    expect(sp).toBeLessThan(1);
    expect(ship.body.vel.x).toBeLessThan(0);
  });

  it('a glancing ram spins the asteroid', () => {
    const ast = freshAsteroid(room, { x: 0, y: 0, z: 0 });
    isolate(room, { asteroids: [ast] });
    const ship = room.ships.alpha;
    const rShip = ship.body.hull?.hitShape === 'capsule'
      ? ship.body.hull.shieldCapsule.radius
      : (ship.body.length || 60) * 0.4;
    const halfAxis = ship.body.hull?.hitShape === 'capsule'
      ? Math.max(0, ship.body.hull.shieldCapsule.tipHalfLength - rShip)
      : 0;
    ship.body.angle = 0;
    // Offset sideways so the contact normal at the bow hemisphere is oblique to the ship's velocity.
    const off = (ast.radius + rShip) * 0.8;
    ship.body.pos.x = -Math.sqrt((ast.radius + rShip - 3) ** 2 - off * off) - halfAxis;
    ship.body.pos.y = off;
    ship.body.pos.z = 0;
    ship.body.vel.x = 40; ship.body.vel.y = 0; ship.body.vel.z = 0;
    ship.body.omega = 0;
    stepN(room, 2);
    expect(ast.awake).toBe(true);
    expect(Math.hypot(ast.angVel.x, ast.angVel.y, ast.angVel.z)).toBeGreaterThan(0);
  });

  it('asteroids with no contact stay asleep for 600 ticks', () => {
    stepN(room, 600);
    for (const a of room.sector.asteroids) {
      expect(a.awake).toBeFalsy();
    }
  });

  it('an awake asteroid outside any pull radius keeps constant velocity', () => {
    const ast = freshAsteroid(room, { x: 0, y: 3000, z: 0 });
    isolate(room, { asteroids: [ast] });
    ast.vel = { x: 5, y: 0, z: 0 };
    ast.awake = true;
    ensureBody(ast);
    stepN(room, 300);
    expect(ast.vel.x).toBeCloseTo(5, 6);
    expect(ast.vel.y).toBeCloseTo(0, 6);
    expect(ast.pos.x).toBeCloseTo(5 * 300 * DT, 3);
  });

  it('wire form: sleeping asteroids have no server fields; awake ones are rounded with spinQ', () => {
    const gen = generateSector(room.seed).asteroids;
    const snap = room.getSnapshot({ drainEvents: false });
    const wire = snap.sector.asteroids[0];
    for (const k of ['vel', 'angVel', 'mass', 'inertia', 'awake']) expect(wire).not.toHaveProperty(k);
    expect(Object.keys(wire).sort()).toEqual(Object.keys(gen[0]).sort());

    const ast = room.sector.asteroids[0];
    ast.pos = { x: ast.pos.x + 0.123456, y: ast.pos.y, z: ast.pos.z || 0 };
    ensureBody(ast);
    ast.awake = true;
    ast.spinQ = { x: 0.123456789, y: 0, z: 0, w: 0.99 };
    const snap2 = room.getSnapshot({ drainEvents: false });
    const w2 = snap2.sector.asteroids[0];
    expect(w2).not.toHaveProperty('vel');
    // Anchored: first awake serialization fixes pos/spinQ; live values travel in asteroidMotion.
    expect(w2.pos.x).toBe(Math.round(ast.pos.x * 10) / 10);
    expect(w2.spinQ.x).toBe(0.1235);
    const m2 = snap2.sector.asteroidMotion.find((m) => m.id === ast.id);
    expect(m2.pos.x).toBe(Math.round(ast.pos.x * 10) / 10);
    expect(m2.spinQ.x).toBe(0.1235);

    // Small drift: sector.asteroids entry stays identical, motion follows.
    const anchorJson = JSON.stringify(w2);
    ast.pos = { x: ast.pos.x + 7.3, y: ast.pos.y, z: ast.pos.z || 0 };
    ast.vertices = ast.vertices.map((v) => ({ x: v.x + 7.3, y: v.y, z: v.z }));
    ast.spinQ = { x: 0.2, y: 0.1, z: 0, w: 0.97 };
    const snap3 = room.getSnapshot({ drainEvents: false });
    expect(JSON.stringify(snap3.sector.asteroids[0])).toBe(anchorJson);
    const m3 = snap3.sector.asteroidMotion.find((m) => m.id === ast.id);
    expect(m3.pos.x).toBe(Math.round(ast.pos.x * 10) / 10);
    expect(m3.spinQ.x).toBe(0.2);

    // Large drift (> 50 m): re-anchored.
    ast.pos = { x: ast.pos.x + 80, y: ast.pos.y, z: ast.pos.z || 0 };
    const snap4 = room.getSnapshot({ drainEvents: false });
    expect(snap4.sector.asteroids[0].pos.x).toBe(Math.round(ast.pos.x * 10) / 10);
  });

  it('wire form: an asteroid anchored before it spins does not leak its live spinQ into sector.asteroids', () => {
    const ast = room.sector.asteroids[0];
    ensureBody(ast);
    ast.awake = true;
    // First awake serialization happens while the asteroid has no spin yet.
    const anchorJson = JSON.stringify(room.getSnapshot({ drainEvents: false }).sector.asteroids[0]);
    expect(JSON.parse(anchorJson)).not.toHaveProperty('spinQ');
    // Now it starts spinning; the live quaternion changes every tick.
    ast.spinQ = { x: 0.01, y: 0, z: 0, w: 0.99995 };
    const s1 = room.getSnapshot({ drainEvents: false });
    ast.spinQ = { x: 0.02, y: 0, z: 0, w: 0.9998 };
    const s2 = room.getSnapshot({ drainEvents: false });
    expect(JSON.stringify(s1.sector.asteroids[0])).toBe(anchorJson);
    expect(JSON.stringify(s2.sector.asteroids[0])).toBe(anchorJson);
    expect(s2.sector.asteroidMotion.find((m) => m.id === ast.id).spinQ.x).toBe(0.02);
  });

  it('snapshot-delta encoder omits sector.asteroids while an asteroid drifts slowly', async () => {
    const { createSnapshotDeltaEncoder } = await import('../../src/server/snapshot-delta.js');
    const ast = room.sector.asteroids[0];
    ensureBody(ast);
    ast.awake = true;
    const enc = createSnapshotDeltaEncoder();
    enc.encode(room.getSnapshot({ drainEvents: false }));
    ast.pos = { x: ast.pos.x + 3, y: ast.pos.y, z: ast.pos.z || 0 };
    const e2 = enc.encode(room.getSnapshot({ drainEvents: false }));
    const delta = JSON.parse(e2.deltaJson);
    expect(delta.unchanged).toContain('sector.asteroids');
    expect(delta.snapshot.sector.asteroids).toBeUndefined();
    expect(delta.snapshot.sector.asteroidMotion.length).toBeGreaterThan(0);
  });

  it('a torpedo hit wakes and pushes an asteroid, and replay carries asteroidMotion', () => {
    const ast = freshAsteroid(room, { x: 0, y: 0, z: 0 }, 150);
    ast.hp = ast.maxHp = 100000;
    isolate(room, { asteroids: [ast] });
    room.projectiles = [{
      id: 'torp_t', type: 'torpedo', torpedoType: 'standard', shooterId: 'alpha',
      pos: { x: -(ast.radius + 10), y: 0, z: 0 }, vel: { x: 100, y: 0, z: 0 },
      radius: 6, damage: 50, lifetime: 10, aimAngle: 0, aimPitch: 0,
    }];
    stepN(room, 3);
    expect(ast.awake).toBe(true);
    expect(ast.vel.x).toBeGreaterThan(0);
    const frame = room.captureReplayFrame([]);
    expect(frame.asteroidMotion.some((m) => m.id === ast.id)).toBe(true);
  });

  it('an awake asteroid entering a paired well transits and returns ejected', () => {
    // Isolate wormhole transit from Roche tidal shattering (ROCHE_LIMIT_RADIUS=260 > wormholeRadius=100).
    const wells = room.sector.gravityWells.map((w) => ({ ...w, rocheRadius: -1e6 }));
    const well = wells.find((w) => w.pairId);
    expect(well).toBeTruthy();
    const wp = well.pos;
    const ast = freshAsteroid(room, { x: wp.x - 150, y: wp.y, z: wp.z || 0 }, 0);
    isolate(room, { asteroids: [ast], wells });
    ast.vel = { x: 100, y: 0, z: 0 };
    ast.awake = true;
    ensureBody(ast);
    ast.vel = { x: 100, y: 0, z: 0 };
    events.length = 0;
    stepN(room, 90);
    const enter = events.find((e) => e.type === 'debris_wormhole_enter' && e.debrisKind === 'asteroid');
    expect(enter).toBeTruthy();
    expect(room.sector.asteroids.includes(ast)).toBe(false);
    stepN(room, Math.ceil(4.5 / DT) + 5);
    expect(events.some((e) => e.type === 'debris_wormhole_exit' && e.debrisKind === 'asteroid')).toBe(true);
    expect(room.sector.asteroids.includes(ast)).toBe(true);
    expect(ast.wormholeEjected).toBe(true);
  });

  it('an asteroid exits a wormhole slowly (<= 20 m/s), outside the exit pull radius, and stays slow', () => {
    // Isolate wormhole transit from Roche tidal shattering (ROCHE_LIMIT_RADIUS=260 > wormholeRadius=100).
    const wells = room.sector.gravityWells.map((w) => ({ ...w, rocheRadius: -1e6 }));
    const well = wells.find((w) => w.pairId);
    const exitWell = wells.find((w) => w.id === well.pairId);
    const wp = well.pos;
    const ast = freshAsteroid(room, { x: wp.x - 150, y: wp.y, z: wp.z || 0 }, 0);
    isolate(room, { asteroids: [ast], wells });
    ensureBody(ast);
    ast.awake = true;
    ast.vel = { x: 100, y: 0, z: 0 };
    events.length = 0;
    stepN(room, 90);
    stepN(room, Math.ceil(4.5 / DT) + 5);
    const exit = events.find((e) => e.type === 'debris_wormhole_exit' && e.debrisKind === 'asteroid');
    expect(exit).toBeTruthy();
    expect(exit.speed).toBeLessThanOrEqual(20 + 1e-9);
    expect(room.sector.asteroids.includes(ast)).toBe(true);
    const ep = exitWell.pos;
    const dist = () => Math.hypot(ast.pos.x - ep.x, ast.pos.y - ep.y, ast.pos.z - (ep.z || 0));
    expect(dist()).toBeGreaterThanOrEqual((exitWell.pullRadius ?? 750) + ast.radius + 49);
    expect(Math.hypot(ast.vel.x, ast.vel.y, ast.vel.z)).toBeLessThanOrEqual(20.5);
    stepN(room, 600);
    expect(Math.hypot(ast.vel.x, ast.vel.y, ast.vel.z)).toBeLessThan(25);
  });
});

function ensureBody(ast) {
  const r = ast.radius;
  ast.mass = ast.mass ?? 2.0 * r ** 3;
  ast.inertia = ast.inertia ?? 0.4 * ast.mass * r * r;
  ast.vel = ast.vel || { x: 0, y: 0, z: 0 };
  ast.angVel = ast.angVel || { x: 0, y: 0, z: 0 };
}
