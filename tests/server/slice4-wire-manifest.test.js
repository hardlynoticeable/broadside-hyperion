import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { WebSocket } from 'ws';
import { GameRoom } from '../../src/server/game-room.js';
import { createAppServer } from '../../src/server/app.js';
import {
  createSnapshotDeltaEncoder,
  packProjectileTuple,
  packTurretTuple,
  resolveAudienceKey,
  scopeSnapshotForAudience,
} from '../../src/server/snapshot-delta.js';
import { SnapshotDeltaDecoder, advanceDebrisFieldChunks } from '../../public/js/snapshot-delta.js';
import { applyBlastToDebris } from '../../src/combat/weapons.js';

const DT = 1 / 60;
const TIMEOUT_MS = 4000;

function makeRoom(seed = 4242, extra = {}) {
  const room = new GameRoom({ id: `slice4_${seed}`, seed, aiEnabled: false, ...extra });
  room.startMatch(seed);
  return room;
}

describe('Slice 4 — Match manifest, wire stripping & tuple packing', () => {
  it('increments matchId on startMatch and caches immutable manifest per match', () => {
    const room = new GameRoom({ id: 'manifest_room', seed: 1001, aiEnabled: false });
    expect(room.matchId).toBe(1);
    const m1 = room.getMatchManifest();
    expect(m1.matchId).toBe(1);
    expect(m1.seed).toBe(1001);
    expect(m1.arenaRadius).toBe(room.sector.arenaRadius);
    expect(m1.backdrop).toBe(room.sector.backdrop || 'black_hole');
    expect(m1.asteroids.length).toBe(room.sector.asteroids.length);
    expect(m1.asteroids[0].initialPos).toEqual({
      x: Math.round(room.sector.asteroids[0].pos.x * 10) / 10,
      y: Math.round(room.sector.asteroids[0].pos.y * 10) / 10,
      z: Math.round((room.sector.asteroids[0].pos.z || 0) * 10) / 10,
    });
    expect(Array.isArray(m1.asteroids[0].vertices)).toBe(true);
    expect(Array.isArray(m1.asteroids[0].oreVeins)).toBe(true);
    expect(m1.gravityWells.length).toBe(room.sector.gravityWells.length);
    expect(m1.debrisFields.length).toBe(room.sector.debrisFields.length);
    expect(m1.debrisFields[0].chunks.length).toBe(room.sector.debrisFields[0].debrisChunks.length);
    expect(room.getMatchManifest()).toBe(m1);

    room.startMatch(2002);
    expect(room.matchId).toBe(2);
    const m2 = room.getMatchManifest();
    expect(m2).not.toBe(m1);
    expect(m2.matchId).toBe(2);
    expect(m2.seed).toBe(2002);
  });

  it('packs turrets into 4-element (idle/healthy) or 7-element tuples and projectiles with trimmed trailing defaults', () => {
    const idle = packTurretTuple({
      id: 'laser_f1',
      systemKey: 'weapons_laser_f1',
      yaw: 0.25,
      elev: 0.5,
      inArc: true,
      onTarget: false,
      firing: false,
      disabled: false,
      powered: true,
      health: 100,
      heat: 0,
      overheated: false,
      failed: false,
      cooldown: 0,
    });
    expect(idle).toEqual(['laser_f1', 500, 1000, 1 | 16]);

    const hot = packTurretTuple({
      id: 'laser_a1',
      yaw: -0.1,
      elev: 0.3,
      inArc: true,
      onTarget: true,
      firing: true,
      disabled: false,
      powered: true,
      health: 75,
      heat: 84.32,
      overheated: true,
      failed: false,
      cooldown: 0.456,
    });
    expect(hot).toEqual(['laser_a1', -200, 600, 1 | 2 | 4 | 16 | 32, 75, 8432, 456]);

    const simpleProj = packProjectileTuple({
      id: 'p1',
      type: 'laser',
      shooterId: 'alpha',
      pos: { x: 10.1, y: -20.2, z: 0 },
      vel: { x: 100, y: 0, z: 0 },
      aimAngle: 0.5,
      aimPitch: 0,
      radius: 6,
      lifetime: 1.5,
    });
    expect(simpleProj.length).toBe(13);

    const turretProj = packProjectileTuple({
      id: 'p2',
      type: 'laser',
      shooterId: 'alpha',
      pos: { x: 1, y: 2, z: 3 },
      vel: { x: 4, y: 5, z: 6 },
      aimAngle: null,
      aimPitch: 0.1,
      radius: 8,
      lifetime: 2.0,
      mainGun: true,
      turretId: 'laser_f1',
    });
    expect(turretProj).toEqual(['p2', 'laser', 'alpha', 10, 20, 30, 40, 50, 60, null, 200, 8, 200, 1, null, 'laser_f1']);
  });

  it('strips static sector arrays, compacts asteroids, and packs live + replay turrets and projectiles in scopeSnapshotForAudience', () => {
    const room = makeRoom(4242);
    room.configureDrydock('alpha', { hullClass: 'dreadnought' });
    room.startMatch(4242);
    room.projectiles.push({
      id: 'p_live',
      type: 'laser',
      shooterId: 'alpha',
      pos: { x: 12.34, y: -45.67, z: 0 },
      vel: { x: 500, y: 0, z: 0 },
      aimAngle: 0.25,
      aimPitch: 0.05,
      radius: 6,
      lifetime: 1.25,
      turretId: 'laser_f1',
    });
    room.step(DT);
    room.recordReplayFrame(true);
    room.startReplay();

    const full = room.getSnapshot({ drainEvents: false });
    const fullBefore = JSON.stringify(full);
    const scoped = scopeSnapshotForAudience(full, 'alpha:crew', { room });

    // Original room.getSnapshot() remains untouched & backward-compatible
    expect(JSON.stringify(full)).toBe(fullBefore);
    expect(full.sector.gravityWells.length).toBeGreaterThan(0);
    expect(full.sector.debrisFields.length).toBeGreaterThan(0);
    expect(full.sector.debrisChunks.length).toBeGreaterThan(0);

    // Stripped & compacted on wire
    expect(scoped.sector.gravityWells).toBeUndefined();
    expect(scoped.sector.debrisFields).toBeUndefined();
    expect(scoped.sector.debrisChunks).toBeUndefined();
    expect(scoped.sector.asteroids.length).toBe(full.sector.asteroids.length);
    for (const a of scoped.sector.asteroids) {
      expect(a.vertices).toBeUndefined();
      expect(a.oreVeins).toBeUndefined();
      expect(typeof a.id).toBe('string');
      expect(a.pos).toBeDefined();
      expect(typeof a.hp).toBe('number');
    }

    expect(Array.isArray(scoped.projectiles[0])).toBe(true);
    expect(Array.isArray(scoped.ships.alpha.weapons.turrets[0])).toBe(true);
    expect(Array.isArray(scoped.replayFrame.projectiles[0])).toBe(true);
    expect(Array.isArray(scoped.replayFrame.ships.alpha.weapons.turrets[0])).toBe(true);

    // wireCompact: false keeps legacy object form
    const uncompacted = scopeSnapshotForAudience(full, 'alpha:crew', { room, wireCompact: false });
    expect(uncompacted.sector.gravityWells).toBeDefined();
    expect(Array.isArray(uncompacted.projectiles[0])).toBe(false);
  });

  it('rounds ship kinematics in serializeShip to 0.1 m and 0.0005 rad', () => {
    const room = makeRoom(5151);
    const s = room.ships.alpha;
    s.body.pos = { x: 100.14, y: -200.26, z: 3.33 };
    s.body.vel = { x: 12.34, y: -5.67, z: 0.89 };
    s.body.angle = 0.123456;
    s.body.pitch = -0.04321;
    s.body.rollAngle = 0.77777;
    s.body.omega = 0.01234;
    s.body.pitchOmega = -0.00444;
    s.body.rollOmega = 0.00999;
    s.turretAngle = 0.33333;
    s.weapons.turretPitch = -0.11111;

    const wire = room.serializeShip(s);
    expect(wire.pos).toEqual({ x: 100.1, y: -200.3, z: 3.3 });
    expect(wire.vel).toEqual({ x: 12.3, y: -5.7, z: 0.9 });
    for (const val of [wire.angle, wire.pitch, wire.rollAngle, wire.omega, wire.pitchOmega, wire.rollOmega, wire.turretAngle, wire.turretPitch]) {
      expect(Math.abs(val * 2000 - Math.round(val * 2000))).toBeLessThan(1e-9);
    }
  });
});

describe('Slice 4 — WebSocket welcome, match_init & SnapshotDeltaDecoder hydration', () => {
  let appServer;
  let room;
  let port;
  let clients;

  beforeEach(async () => {
    clients = [];
    room = new GameRoom({ id: 'slice4_ws', seed: 1234, aiEnabled: false });
    room.configureDrydock('alpha', { hullClass: 'dreadnought' });
    room.configureDrydock('omega', { hullClass: 'battlestar' });
    room.startMatch(1234);
    port = 19200 + Math.floor(Math.random() * 600);
    appServer = createAppServer({ port, listen: true, autoStartLoop: false, room });
    await new Promise((resolve) => appServer.server.once('listening', resolve));
  });

  afterEach(async () => {
    for (const c of clients) {
      try { c.ws.terminate(); } catch (e) { /* ignore */ }
    }
    if (appServer) await appServer.close();
  });

  function waitUntil(c, cond) {
    return new Promise((resolve, reject) => {
      if (cond()) return resolve();
      const timer = setTimeout(() => {
        c.waiters = c.waiters.filter((w) => w !== check);
        reject(new Error('timeout waiting for condition'));
      }, TIMEOUT_MS);
      const check = () => {
        if (cond()) {
          clearTimeout(timer);
          c.waiters = c.waiters.filter((w) => w !== check);
          resolve();
        }
      };
      c.waiters.push(check);
    });
  }

  async function connect() {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const c = { ws, welcome: null, matchInits: [], snaps: [], waiters: [] };
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'welcome') c.welcome = msg;
      else if (msg.type === 'match_init') c.matchInits.push(msg);
      else if (msg.type === 'snapshot') c.snaps.push(msg);
      for (const w of [...c.waiters]) w();
    });
    clients.push(c);
    await waitUntil(c, () => c.welcome !== null);
    return c;
  }

  it('sends manifest on welcome, match_init on restart, and hydrates everything on the client decoder', async () => {
    const c = await connect();
    expect(c.welcome.manifest).toBeDefined();
    expect(c.welcome.manifest.matchId).toBe(room.matchId);
    expect(c.welcome.snapshot.sector.gravityWells).toBeUndefined();

    const decoder = new SnapshotDeltaDecoder();
    decoder.acceptWelcome(c.welcome.snapshot, c.welcome.manifest);
    expect(decoder.base.sector.gravityWells.length).toBe(room.sector.gravityWells.length);
    expect(decoder.base.sector.debrisFields.length).toBe(room.sector.debrisFields.length);
    expect(decoder.base.sector.debrisChunks.length).toBe(room.sector.debrisFields.flatMap((f) => f.debrisChunks).length);
    expect(decoder.base.sector.asteroids[0].vertices.length).toBeGreaterThan(0);
    expect(decoder.base.sector.asteroids[0].oreVeins.length).toBeGreaterThan(0);

    // Move an asteroid slightly, spawn a projectile, advance ticks, and broadcast
    const ast0 = room.sector.asteroids[0];
    ast0.pos.x += 12;
    ast0.pos.y -= 8;
    ast0.awake = true;
    room.projectiles.push({
      id: 'proj_rt',
      type: 'torpedo',
      torpedoType: 'emp',
      shooterId: 'alpha',
      pos: { x: 50, y: -30, z: 5 },
      vel: { x: 200, y: 100, z: 0 },
      aimAngle: 0.4,
      aimPitch: 0.05,
      radius: 10,
      lifetime: 4.5,
      turretId: 'laser_f1',
    });

    for (let i = 0; i < 4; i++) room.step(DT);
    appServer.broadcastSnapshot();
    await waitUntil(c, () => c.snaps.length >= 1);

    const rebuilt = decoder.apply(c.snaps[0]);
    expect(rebuilt).not.toBeNull();
    expect(rebuilt.sector.gravityWells.length).toBe(room.sector.gravityWells.length);
    expect(rebuilt.sector.debrisFields.length).toBe(room.sector.debrisFields.length);
    expect(rebuilt.sector.debrisChunks.length).toBeGreaterThan(0);

    // Translated asteroid vertices match moved anchor pos
    const rebuiltAst0 = rebuilt.sector.asteroids.find((a) => a.id === ast0.id);
    const mAst0 = c.welcome.manifest.asteroids.find((a) => a.id === ast0.id);
    expect(rebuiltAst0.oreVeins).toEqual(mAst0.oreVeins);
    expect(rebuiltAst0.vertices[0].x).toBeCloseTo(
      mAst0.vertices[0].x + (rebuiltAst0.pos.x - mAst0.initialPos.x),
      1
    );

    // Unpacked turrets & systemKeys on Dreadnought and Battlestar
    expect(rebuilt.ships.alpha.weapons.turrets[0].systemKey).toBe('weapons_laser_f1');
    expect(rebuilt.ships.alpha.weapons.turrets[0].powered).toBe(true);
    expect(rebuilt.ships.omega.weapons.turrets.some((t) => t.systemKey === 'weapons_laser_fore')).toBe(true);
    expect(rebuilt.ships.omega.weapons.turrets.some((t) => t.systemKey === 'weapons_laser_port_fwd')).toBe(true);

    // Unpacked projectile
    const rebuiltProj = rebuilt.projectiles.find((p) => p.id === 'proj_rt');
    expect(rebuiltProj).toBeDefined();
    expect(rebuiltProj.torpedoType).toBe('emp');
    expect(rebuiltProj.turretId).toBe('laser_f1');

    // Delta tick keeps hydrated fields intact
    room.step(DT);
    room.step(DT);
    appServer.broadcastSnapshot();
    await waitUntil(c, () => c.snaps.length >= 2);
    expect(Array.isArray(c.snaps[1].unchanged)).toBe(true);
    const rebuilt2 = decoder.apply(c.snaps[1]);
    expect(rebuilt2.sector.gravityWells.length).toBe(room.sector.gravityWells.length);
    expect(rebuilt2.sector.asteroids[0].vertices.length).toBeGreaterThan(0);

    // Match restart emits match_init with new matchId and resets encoder seq
    room.restartMatch(9999);
    room.step(DT);
    room.step(DT);
    appServer.broadcastSnapshot();
    await waitUntil(c, () => c.matchInits.length >= 1 && c.snaps.length >= 3);
    expect(c.matchInits[0].manifest.matchId).toBe(room.matchId);
    expect(c.snaps[2].unchanged).toBeUndefined();
    decoder.acceptManifest(c.matchInits[0].manifest);
    const rebuilt3 = decoder.apply(c.snaps[2]);
    expect(rebuilt3).not.toBeNull();
    expect(rebuilt3.sector.gravityWells.length).toBe(room.sector.gravityWells.length);
  });
});

describe('Slice 4 — Deterministic debris drift & perturbation promotion', () => {
  it('advances untouched field chunks deterministically at sector.time and promotes blasted/collided chunks', () => {
    const room = makeRoom(4242);
    const manifest = room.getMatchManifest();
    const df0 = room.sector.debrisFields[0];
    expect(df0.debrisChunks.length).toBeGreaterThan(2);
    const initialCount = df0.debrisChunks.length;
    const blastTarget = df0.debrisChunks[0];
    const collideTarget = df0.debrisChunks[1];

    // Step 10 ticks untouched: server positions match client advanceDebrisFieldChunks
    for (let i = 0; i < 10; i++) room.step(DT);
    const clientChunks = advanceDebrisFieldChunks(manifest.debrisFields, room.sector.time, room.sector.perturbedDebrisIds);
    const matchServer = df0.debrisChunks[2];
    const matchClient = clientChunks.find((c) => c.id === matchServer.id);
    expect(matchClient).toBeDefined();
    expect(matchClient.pos.x).toBeCloseTo(matchServer.pos.x, 1);
    expect(matchClient.pos.y).toBeCloseTo(matchServer.pos.y, 1);
    expect(matchClient.angle).toBeCloseTo(matchServer.angle, 1);

    // 1) Blast perturbation via applyBlastToDebris
    const pushed = applyBlastToDebris(
      room.sector.debrisFields,
      room.sector.dynamicDebrisChunks,
      { x: blastTarget.pos.x, y: blastTarget.pos.y, z: blastTarget.pos.z || 0 },
      { radius: 100, impulse: 500000 },
      Math.random
    );
    expect(pushed).toBeGreaterThanOrEqual(1);
    expect(blastTarget.perturbed).toBe(true);

    room.step(DT);
    expect(df0.debrisChunks.some((c) => c.id === blastTarget.id)).toBe(false);
    expect(room.sector.dynamicDebrisChunks.some((c) => c.id === blastTarget.id)).toBe(true);
    expect(room.sector.perturbedDebrisIds).toContain(blastTarget.id);

    // 2) Ship collision perturbation
    room.ships.alpha.body.pos = { x: collideTarget.pos.x, y: collideTarget.pos.y, z: collideTarget.pos.z || 0 };
    room.ships.alpha.body.vel = { x: 40, y: 0, z: 0 };
    room.step(DT);
    expect(df0.debrisChunks.some((c) => c.id === collideTarget.id)).toBe(false);
    expect(room.sector.dynamicDebrisChunks.some((c) => c.id === collideTarget.id)).toBe(true);
    expect(room.sector.perturbedDebrisIds).toContain(collideTarget.id);
    expect(df0.debrisChunks.length).toBeLessThan(initialCount);

    // Client reconstruction omits all perturbed IDs so there are zero duplicates
    const afterClientChunks = advanceDebrisFieldChunks(manifest.debrisFields, room.sector.time, room.sector.perturbedDebrisIds);
    expect(afterClientChunks.some((c) => c.id === blastTarget.id)).toBe(false);
    expect(afterClientChunks.some((c) => c.id === collideTarget.id)).toBe(false);
  });
});

describe('Slice 4 — 7-client 30 Hz wire benchmark', () => {
  it('stays well below 500 KiB/s per-client delta bandwidth across 7 clients over 60 broadcasts', () => {
    const room = new GameRoom({ id: 'bench7', seed: 7777, aiEnabled: true });
    room.configureDrydock('alpha', { hullClass: 'dreadnought' });
    room.configureDrydock('omega', { hullClass: 'dreadnought' });
    room.startMatch(7777);

    const clients = [
      { id: 'a_helm', team: 'alpha', station: 'helm', isSpectator: false },
      { id: 'a_weap', team: 'alpha', station: 'weapons', isSpectator: false },
      { id: 'a_eng', team: 'alpha', station: 'engineer', isSpectator: false },
      { id: 'o_helm', team: 'omega', station: 'helm', isSpectator: false },
      { id: 'o_weap', team: 'omega', station: 'weapons', isSpectator: false },
      { id: 'o_eng', team: 'omega', station: 'engineer', isSpectator: false },
      { id: 'spec_1', team: null, station: null, isSpectator: true },
    ];
    for (const c of clients) {
      room.addPlayer(c.id, c.id, { team: c.team, station: c.station, isSpectator: c.isSpectator });
    }

    const audienceEncoders = new Map();
    const getEncoder = (key) => {
      let enc = audienceEncoders.get(key);
      if (!enc) {
        enc = createSnapshotDeltaEncoder();
        audienceEncoders.set(key, enc);
      }
      return enc;
    };

    let totalDeltaBytes = 0;
    let totalFullBytes = 0;
    const broadcasts = 60; // 2 s at 30 Hz (120 sim ticks)

    for (let b = 0; b < broadcasts; b++) {
      room.step(DT);
      room.step(DT);
      const fullSnap = room.getSnapshot();
      const byAudience = new Map();
      for (const c of clients) {
        const key = resolveAudienceKey(c);
        byAudience.set(key, (byAudience.get(key) || 0) + 1);
      }
      for (const [key, count] of byAudience.entries()) {
        const scoped = scopeSnapshotForAudience(fullSnap, key, { room });
        const enc = getEncoder(key).encode(scoped);
        if (b > 0) {
          totalDeltaBytes += enc.deltaJson.length * count;
        }
        totalFullBytes += enc.getFullJson().length * count;
      }
    }

    const durationSec = broadcasts / 30; // 2.0 s
    const totalDeltaBytesPerSec = totalDeltaBytes / durationSec;
    const avgDeltaBytesPerSec = totalDeltaBytes / clients.length / durationSec;
    const avgFullBytesPerSec = totalFullBytes / clients.length / durationSec;
    console.log(
      `Slice 4 7-client benchmark (2s @ 30Hz): perClientDelta=${Math.round(avgDeltaBytesPerSec / 1024)} KiB/s, total7=${Math.round(totalDeltaBytesPerSec / 1024)} KiB/s, perClientFull=${Math.round(avgFullBytesPerSec / 1024)} KiB/s`
    );
    expect(avgDeltaBytesPerSec).toBeLessThan(500 * 1024);
  });
});
