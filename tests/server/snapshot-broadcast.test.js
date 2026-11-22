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

    for (let i = 1; i <= 4; i++) {
      await tickAndBroadcast([c], [i]);
      const rebuilt = decoder.apply(c.snaps[i - 1]);
      expect(rebuilt).not.toBeNull();
      const truth = room.getSnapshot({ drainEvents: false });
      expect(rebuilt.tick).toBe(truth.tick);
      // Compare in wire form (snapshot contains Sets, which JSON flattens)
      expect(JSON.parse(JSON.stringify(rebuilt.ships.alpha.grid))).toEqual(JSON.parse(JSON.stringify(truth.ships.alpha.grid)));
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
});
