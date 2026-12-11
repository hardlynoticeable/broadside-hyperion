import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { WebSocket } from 'ws';
import { GameRoom } from '../../src/server/game-room.js';
import { createAppServer } from '../../src/server/app.js';
import { SnapshotDeltaDecoder } from '../../public/js/snapshot-delta.js';

const TIMEOUT_MS = 3000;

describe('Snapshot delta broadcast, resync and backpressure', () => {
  let appServer;
  let room;
  let port;
  let clients;

  beforeEach(async () => {
    clients = [];
    room = new GameRoom({ aiEnabled: false });
    port = 19000 + Math.floor(Math.random() * 900);
    appServer = createAppServer({ port, listen: true, autoStartLoop: false, room });
    await new Promise((resolve) => appServer.server.once('listening', resolve));
  });

  afterEach(async () => {
    for (const c of clients) {
      try { c.ws.terminate(); } catch (e) { /* ignore */ }
    }
    if (appServer) await appServer.close();
  });

  async function connect() {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const c = { ws, welcome: null, snaps: [], other: [], waiters: [] };
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'welcome') c.welcome = msg;
      else if (msg.type === 'snapshot') c.snaps.push(msg);
      else c.other.push(msg);
      for (const w of [...c.waiters]) w();
    });
    clients.push(c);
    await waitUntil(c, () => c.welcome !== null);
    return c;
  }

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

  /** Step the room, broadcast, and wait until every given client has `count` snapshots. */
  async function tickAndBroadcast(targets, expected) {
    room.step(1 / 60);
    room.step(1 / 60);
    appServer.broadcastSnapshot();
    await Promise.all(targets.map((c, i) => waitUntil(c, () => c.snaps.length >= expected[i])));
  }

  it('sends a full snapshot first, then steady-state deltas that omit the grid', async () => {
    room.startMatch(1234);
    const c = await connect();
    await tickAndBroadcast([c], [1]);
    await tickAndBroadcast([c], [2]);
    await tickAndBroadcast([c], [3]);

    const [first, second, third] = c.snaps;
    expect(typeof first.seq).toBe('number');
    expect(first.unchanged).toBeUndefined();
    expect(second.baseSeq).toBe(first.seq);
    expect(third.baseSeq).toBe(second.seq);
    expect(Array.isArray(third.unchanged)).toBe(true);
    expect(third.unchanged).toContain('ships.alpha.grid');
    expect(third.snapshot.ships.alpha.grid).toBeUndefined();
  });

  it('lets a SnapshotDeltaDecoder reconstruct the authoritative snapshot', async () => {
    room.startMatch(1234);
    const c = await connect();
    const decoder = new SnapshotDeltaDecoder();
    decoder.acceptWelcome(c.welcome.snapshot);

    // Seat client as alpha engineer so it receives alpha's grid (no-charge) + capacitorStates
    room.handleClientMessage(c.welcome.playerId, { type: 'switch_station', team: 'alpha', station: 'engineer' });

    for (let i = 1; i <= 4; i++) {
      await tickAndBroadcast([c], [i]);
      const rebuilt = decoder.apply(c.snaps[i - 1]);
      expect(rebuilt).not.toBeNull();
      const truth = room.getSnapshot({ drainEvents: false });
      expect(rebuilt.tick).toBe(truth.tick);
      expect(rebuilt.ships.alpha.grid).toEqual(JSON.parse(JSON.stringify(room.serializeGridWireNoCharge(room.ships.alpha.grid))));
      expect(rebuilt.ships.alpha.capacitorStates).toEqual(room.serializeCapacitorStates(room.ships.alpha.grid));
      expect(rebuilt.ships.omega.grid).toBeNull();
    }
  });

  it('snapshot_resync forces a full snapshot for that client only', async () => {
    room.startMatch(1234);
    const a = await connect();
    const b = await connect();
    await tickAndBroadcast([a, b], [1, 1]);
    await tickAndBroadcast([a, b], [2, 2]);

    a.ws.send(JSON.stringify({ type: 'snapshot_resync' }));
    // Give the server a moment to process the message before the next broadcast
    await new Promise((r) => setTimeout(r, 100));
    await tickAndBroadcast([a, b], [3, 3]);

    expect(a.snaps[2].unchanged).toBeUndefined();
    expect(Array.isArray(b.snaps[2].unchanged)).toBe(true);
    expect(b.snaps[2].baseSeq).toBe(b.snaps[1].seq);
  });

  it('skips a backed-up client and resyncs it with a full snapshot once drained', async () => {
    room.startMatch(1234);
    const a = await connect();
    const b = await connect();
    await tickAndBroadcast([a, b], [1, 1]);
    await tickAndBroadcast([a, b], [2, 2]);

    const serverSocket = [...appServer.wss.clients].find((s) => s.playerId === a.welcome.playerId);
    expect(serverSocket).toBeTruthy();
    const before = appServer.getBroadcastStats();
    Object.defineProperty(serverSocket, 'bufferedAmount', { get: () => 10_000_000, configurable: true });

    await tickAndBroadcast([b], [3]);
    await new Promise((r) => setTimeout(r, 100));
    expect(a.snaps.length).toBe(2);
    expect(appServer.getBroadcastStats().skipped).toBe(before.skipped + 1);

    delete serverSocket.bufferedAmount;
    await tickAndBroadcast([a, b], [3, 4]);
    expect(a.snaps[2].unchanged).toBeUndefined();
    expect(typeof a.snaps[2].seq).toBe('number');
    expect(Array.isArray(b.snaps[3].unchanged)).toBe(true);
  });

  it('gives a client connecting mid-stream a full snapshot first', async () => {
    room.startMatch(1234);
    const a = await connect();
    await tickAndBroadcast([a], [1]);
    await tickAndBroadcast([a], [2]);

    const late = await connect();
    await tickAndBroadcast([a, late], [3, 1]);
    expect(late.snaps[0].unchanged).toBeUndefined();
    expect(typeof late.snaps[0].seq).toBe('number');
    expect(Array.isArray(a.snaps[2].unchanged)).toBe(true);
  });

  it('does not drain buffered events on welcome', async () => {
    room.startMatch(1234);
    room.recentEventsBuffer.push({ type: 'test_evt' });
    const c = await connect();
    expect(room.recentEventsBuffer.some((e) => e.type === 'test_evt')).toBe(true);

    await tickAndBroadcast([c], [1]);
    const events = c.snaps[0].snapshot.events || [];
    expect(events.some((e) => e.type === 'test_evt')).toBe(true);
  });

  it('scopes welcome and broadcasts: non-engineers & public omit grid and powerPaths', async () => {
    room.startMatch(1234);
    const specWs = new WebSocket(`ws://127.0.0.1:${port}?role=spectator`);
    const spec = { ws: specWs, welcome: null, snaps: [], other: [], waiters: [] };
    specWs.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'welcome') spec.welcome = msg;
      else if (msg.type === 'snapshot') spec.snaps.push(msg);
      else spec.other.push(msg);
      for (const w of [...spec.waiters]) w();
    });
    clients.push(spec);
    await waitUntil(spec, () => spec.welcome !== null);

    const helm = await connect();
    const eng = await connect();
    room.handleClientMessage(helm.welcome.playerId, { type: 'switch_station', team: 'alpha', station: 'helm' });
    room.handleClientMessage(eng.welcome.playerId, { type: 'switch_station', team: 'alpha', station: 'engineer' });

    // Welcome for public omits grid & powerPaths
    expect(spec.welcome.snapshot.ships.alpha.grid).toBeNull();
    expect(spec.welcome.snapshot.ships.omega.grid).toBeNull();
    expect(spec.welcome.snapshot.ships.alpha.powerMap.powerPaths).toBeUndefined();
    expect(spec.welcome.snapshot.ships.alpha.powerMap.powerSideReached).toBeUndefined();

    await tickAndBroadcast([spec, helm, eng], [1, 1, 1]);

    // Spectator ('public'): both grids null, no powerPaths
    const specSnap = spec.snaps[0].snapshot;
    expect(specSnap.ships.alpha.grid).toBeNull();
    expect(specSnap.ships.omega.grid).toBeNull();
    expect(specSnap.ships.alpha.capacitorStates).toBeNull();
    expect(specSnap.ships.alpha.powerMap.powerPaths).toBeUndefined();
    expect(specSnap.ships.alpha.powerMap.coolantPaths).toBeUndefined();
    expect(specSnap.ships.alpha.powerMap.reactorCoolantPath).toBeUndefined();
    expect(specSnap.ships.alpha.powerMap.reactorCoolantPaths).toBeUndefined();

    // Alpha Helm ('alpha:crew'): both grids null, no powerPaths
    const helmSnap = helm.snaps[0].snapshot;
    expect(helmSnap.ships.alpha.grid).toBeNull();
    expect(helmSnap.ships.omega.grid).toBeNull();
    expect(helmSnap.ships.alpha.powerMap.powerPaths).toBeUndefined();
    expect(helmSnap.ships.omega.powerMap.powerPaths).toBeUndefined();

    // Alpha Engineer ('alpha:engineer'): owns alpha.grid + capacitorStates + powerPaths, omega stripped
    const engSnap = eng.snaps[0].snapshot;
    expect(engSnap.ships.alpha.grid).toBeTruthy();
    expect(Array.isArray(engSnap.ships.alpha.capacitorStates)).toBe(true);
    expect(engSnap.ships.alpha.powerMap.powerPaths).toBeDefined();
    expect(engSnap.ships.alpha.powerMap.powerSideReached).toBeUndefined();
    expect(engSnap.ships.omega.grid).toBeNull();
    expect(engSnap.ships.omega.capacitorStates).toBeNull();
    expect(engSnap.ships.omega.powerMap.powerPaths).toBeUndefined();
  });

  it('forces a full snapshot resync immediately when a client switches station/audience', async () => {
    room.startMatch(1234);
    const c = await connect();
    const decoder = new SnapshotDeltaDecoder();
    decoder.acceptWelcome(c.welcome.snapshot);

    room.handleClientMessage(c.welcome.playerId, { type: 'switch_station', team: 'alpha', station: 'helm' });
    await tickAndBroadcast([c], [1]);
    await tickAndBroadcast([c], [2]);
    expect(c.snaps[0].unchanged).toBeUndefined();
    expect(Array.isArray(c.snaps[1].unchanged)).toBe(true);
    expect(decoder.apply(c.snaps[0]).ships.alpha.grid).toBeNull();
    expect(decoder.apply(c.snaps[1]).ships.alpha.grid).toBeNull();

    // Switch Helm -> Engineer: must receive a FULL snapshot with alpha.grid
    room.handleClientMessage(c.welcome.playerId, { type: 'switch_station', team: 'alpha', station: 'engineer' });
    await tickAndBroadcast([c], [3]);
    expect(c.snaps[2].unchanged).toBeUndefined();
    const engSnap = decoder.apply(c.snaps[2]);
    expect(engSnap.ships.alpha.grid).toBeTruthy();
    expect(engSnap.ships.alpha.powerMap.powerPaths).toBeDefined();

    // Subsequent tick for Engineer is a delta again
    await tickAndBroadcast([c], [4]);
    expect(Array.isArray(c.snaps[3].unchanged)).toBe(true);
    expect(decoder.apply(c.snaps[3]).ships.alpha.grid).toBeTruthy();

    // Switch Engineer -> Weapons: must receive a FULL snapshot with grid === null
    room.handleClientMessage(c.welcome.playerId, { type: 'switch_station', team: 'alpha', station: 'weapons' });
    await tickAndBroadcast([c], [5]);
    expect(c.snaps[4].unchanged).toBeUndefined();
    expect(decoder.apply(c.snaps[4]).ships.alpha.grid).toBeNull();
  });

  it('redacts enemy ship telemetry for crew audiences during nebula/sensor blackout while keeping public & room.getSnapshot unredacted', async () => {
    room.startMatch(1234);
    const specWs = new WebSocket(`ws://127.0.0.1:${port}?role=spectator`);
    const spec = { ws: specWs, welcome: null, snaps: [], other: [], waiters: [] };
    specWs.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'welcome') spec.welcome = msg;
      else if (msg.type === 'snapshot') spec.snaps.push(msg);
      else spec.other.push(msg);
      for (const w of [...spec.waiters]) w();
    });
    clients.push(spec);
    await waitUntil(spec, () => spec.welcome !== null);

    const helm = await connect();
    room.handleClientMessage(helm.welcome.playerId, { type: 'switch_station', team: 'alpha', station: 'helm' });

    // Place omega inside an ion nebula while alpha is outside
    room.sector.ionNebulae = [{ id: 'neb_test', pos: { x: room.ships.omega.body.pos.x, y: room.ships.omega.body.pos.y, z: 0 }, radius: 1500 }];
    room.ships.omega.inNebula = true;
    room.ships.alpha.inNebula = false;
    room.ships.omega.hyperspace.originPos = { x: 100, y: 200, z: 0 };
    room.ships.omega.hyperspace.destinationPos = { x: 300, y: 400, z: 0 };

    await tickAndBroadcast([spec, helm], [1, 1]);

    const helmOmega = helm.snaps[0].snapshot.ships.omega;
    expect(helmOmega.pos).toBeNull();
    expect(helmOmega.vel).toBeNull();
    expect(helmOmega.angle).toBe(0);
    expect(helmOmega.omega).toBe(0);
    expect(helmOmega.pitch).toBe(0);
    expect(helmOmega.pitchOmega).toBe(0);
    expect(helmOmega.rollAngle).toBe(0);
    expect(helmOmega.rollOmega).toBe(0);
    expect(helmOmega.drones).toBeNull();
    expect(helmOmega.activeOrders).toBeNull();
    expect(helmOmega.weapons.activeOrders).toBeNull();
    expect(helmOmega.hyperspace.originPos).toBeNull();
    expect(helmOmega.hyperspace.destinationPos).toBeNull();

    // Spectator ('public') still sees omega's real position
    const specOmega = spec.snaps[0].snapshot.ships.omega;
    expect(specOmega.pos).not.toBeNull();
    expect(typeof specOmega.pos.x).toBe('number');

    // room.getSnapshot() remains backward-compatible and unredacted
    const truth = room.getSnapshot({ drainEvents: false });
    expect(truth.ships.omega.pos).not.toBeNull();
    expect(truth.ships.omega.drones).toBeTruthy();
  });

  it('streams replayActive snapshots seamlessly to public spectators and crew', async () => {
    room.startMatch(1234);
    const spec = await connect();
    const helm = await connect();
    room.handleClientMessage(helm.welcome.playerId, { type: 'switch_station', team: 'alpha', station: 'helm' });

    for (let i = 0; i < 6; i++) room.step(1 / 60);
    room.startReplay();
    expect(room.replayActive).toBe(true);

    await tickAndBroadcast([spec, helm], [1, 1]);
    expect(spec.snaps[0].snapshot.replayActive).toBe(true);
    expect(spec.snaps[0].snapshot.replayFrame).toBeTruthy();
    expect(helm.snaps[0].snapshot.replayActive).toBe(true);
    expect(helm.snaps[0].snapshot.replayFrame).toBeTruthy();
  });
});
