/**
 * Client-side snapshot delta handling for BroadsideClient and SpectatorApp (headless).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { BroadsideClient } from '../../public/js/main.js';
import { SpectatorApp } from '../../public/js/spectator.js';

const fullMsg = () => ({
  type: 'snapshot', seq: 1,
  snapshot: { state: 'playing', ships: { alpha: { grid: { g: 1 }, hp: 10 } }, sector: { asteroids: [{ id: 'a' }], time: 1 } },
});
const deltaMsg = (baseSeq = 1, seq = 2) => ({
  type: 'snapshot', seq, baseSeq,
  unchanged: ['ships.alpha.grid', 'sector.asteroids'],
  snapshot: { state: 'playing', ships: { alpha: { hp: 9 } }, sector: { time: 2 } },
});

const saved = {};
function stubGlobals() {
  for (const k of ['window', 'document', 'WebSocket']) saved[k] = globalThis[k];
  globalThis.window = { addEventListener: () => {}, removeEventListener: () => {}, location: { protocol: 'http:', host: 'localhost:3000' } };
  globalThis.document = {
    getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
    addEventListener: () => {}, body: { classList: { add() {}, remove() {}, toggle() {}, contains: () => false } },
  };
}
afterEach(() => {
  vi.useRealTimers();
  for (const k of Object.keys(saved)) {
    if (saved[k] === undefined) delete globalThis[k]; else globalThis[k] = saved[k];
    delete saved[k];
  }
});

function makeClient() {
  stubGlobals();
  const client = new BroadsideClient({ wsUrl: 'ws://127.0.0.1:9999/ws', autoConnect: false, bindDOM: false, autoStartLoop: false });
  client.handleSnapshot = vi.fn();
  client.sent = [];
  client.send = (m) => client.sent.push(m);
  return client;
}

describe('BroadsideClient snapshot deltas', () => {
  it('reconstructs a delta from the previous full snapshot', () => {
    const c = makeClient();
    c.handleMessage(fullMsg());
    c.handleMessage(deltaMsg());
    expect(c.handleSnapshot).toHaveBeenCalledTimes(2);
    const second = c.handleSnapshot.mock.calls[1][0];
    expect(second.ships.alpha.grid).toEqual({ g: 1 });
    expect(second.ships.alpha.hp).toBe(9);
    expect(second.sector.asteroids).toEqual([{ id: 'a' }]);
    expect(c.sent).toEqual([]);
    c.destroy();
  });

  it('requests one rate-limited resync on baseSeq mismatch, then recovers on a full', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const c = makeClient();
    c.handleMessage(fullMsg());
    c.handleMessage(deltaMsg(5, 6));
    expect(c.handleSnapshot).toHaveBeenCalledTimes(1);
    expect(c.sent).toEqual([{ type: 'snapshot_resync' }]);
    vi.setSystemTime(1200);
    c.handleMessage(deltaMsg(5, 7));
    expect(c.sent.length).toBe(1);
    vi.setSystemTime(1600);
    c.handleMessage(deltaMsg(5, 8));
    expect(c.sent.length).toBe(2);
    c.handleMessage({ ...fullMsg(), seq: 9 });
    expect(c.handleSnapshot).toHaveBeenCalledTimes(2);
    c.destroy();
  });

  it('welcome then a delta before any full requests a resync', () => {
    const c = makeClient();
    c.handleMessage({ type: 'welcome', playerId: 'p', snapshot: { state: 'lobby', ships: {} } });
    expect(c.handleSnapshot).toHaveBeenCalledTimes(1);
    c.handleMessage(deltaMsg(1, 2));
    expect(c.handleSnapshot).toHaveBeenCalledTimes(1);
    expect(c.sent).toEqual([{ type: 'snapshot_resync' }]);
    c.destroy();
  });

  it('legacy snapshot without seq still reaches handleSnapshot', () => {
    const c = makeClient();
    const snapshot = { state: 'playing', ships: {} };
    c.handleMessage({ type: 'snapshot', snapshot });
    expect(c.handleSnapshot).toHaveBeenCalledWith(snapshot);
    c.destroy();
  });

  it('connect() resets the decoder', () => {
    const c = makeClient();
    c.handleMessage(fullMsg());
    expect(c.snapshotDecoder.lastSeq).toBe(1);
    globalThis.WebSocket = class { constructor() { this.readyState = 0; } };
    c.connect();
    expect(c.snapshotDecoder.base).toBeNull();
    expect(c.snapshotDecoder.lastSeq).toBeNull();
    c.handleMessage(deltaMsg(1, 2));
    expect(c.handleSnapshot).toHaveBeenCalledTimes(1);
    c.destroy();
  });
});

describe('SpectatorApp snapshot deltas', () => {
  function makeSpectator() {
    stubGlobals();
    const sockets = [];
    globalThis.WebSocket = class {
      constructor() { this.readyState = 1; this.sent = []; sockets.push(this); }
      send(m) { this.sent.push(JSON.parse(m)); }
      close() {}
    };
    const app = Object.create(SpectatorApp.prototype);
    app.handleSnapshot = vi.fn();
    app.connectWebSocket();
    const ws = sockets[0];
    const feed = (m) => ws.onmessage({ data: JSON.stringify(m) });
    return { app, ws, feed };
  }

  it('reconstructs full then delta', () => {
    const { app, feed } = makeSpectator();
    feed(fullMsg());
    feed(deltaMsg());
    expect(app.handleSnapshot).toHaveBeenCalledTimes(2);
    const second = app.handleSnapshot.mock.calls[1][0];
    expect(second.ships.alpha.grid).toEqual({ g: 1 });
    expect(second.sector.asteroids).toEqual([{ id: 'a' }]);
  });

  it('sends one snapshot_resync on mismatch within 500 ms', () => {
    const { app, ws, feed } = makeSpectator();
    feed(fullMsg());
    feed(deltaMsg(9, 10));
    feed(deltaMsg(9, 11));
    expect(app.handleSnapshot).toHaveBeenCalledTimes(1);
    expect(ws.sent.filter((m) => m.type === 'snapshot_resync').length).toBe(1);
  });

  it('keeps the msg.data fallback', () => {
    const { app, feed } = makeSpectator();
    const data = { state: 'lobby', ships: {} };
    feed({ type: 'snapshot', data });
    expect(app.handleSnapshot).toHaveBeenCalledWith(data);
  });
});
