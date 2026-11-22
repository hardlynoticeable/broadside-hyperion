import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { WebSocket } from 'ws';
import { GameRoom, STATION_REQUEST_TIMEOUT_MS } from '../../src/server/game-room.js';
import { createAppServer } from '../../src/server/app.js';

function makeRoom() {
  const clock = { t: 1000 };
  const room = new GameRoom({ aiEnabled: false, now: () => clock.t });
  return { room, clock };
}

function addSeated(room, id, name, team, station) {
  room.addPlayer(id, name);
  room.joinStation(id, team, station);
  room.drainPlayerMessages();
}

function msgsFor(out, playerId, type) {
  return out.filter((o) => o.playerId === playerId && o.msg.type === type).map((o) => o.msg);
}

describe('Station takeover consent', () => {
  let room;
  let clock;
  beforeEach(() => {
    ({ room, clock } = makeRoom());
  });

  it('S1: free seat is taken at once', () => {
    room.addPlayer('A', 'Ann');
    expect(room.requestStation('A', 'alpha', 'helm')).toBe('seated');
    expect(room.players.get('A').station).toBe('helm');
    const out = room.drainPlayerMessages();
    expect(msgsFor(out, 'A', 'station_assigned')[0]).toMatchObject({ team: 'alpha', station: 'helm' });
  });

  it('S2: occupied seat from drydock creates a pending request', () => {
    addSeated(room, 'B', 'Bob', 'alpha', 'helm');
    room.addPlayer('A', 'Ann');
    expect(room.requestStation('A', 'alpha', 'helm')).toBe('pending');
    expect(room.players.get('A').station).toBeNull();
    expect(room.players.get('B').station).toBe('helm');
    const out = room.drainPlayerMessages();
    const req = msgsFor(out, 'B', 'takeover_request')[0];
    expect(req.ifAccepted).toBeNull();
    expect(req.requesterName).toBe('Ann');
    expect(req.expiresInMs).toBe(STATION_REQUEST_TIMEOUT_MS);
    expect(msgsFor(out, 'A', 'takeover_pending')[0].occupantName).toBe('Bob');
  });

  it('S3: accept from drydock displaces occupant to drydock', () => {
    addSeated(room, 'B', 'Bob', 'alpha', 'helm');
    room.addPlayer('A', 'Ann');
    room.requestStation('A', 'alpha', 'helm');
    const id = msgsFor(room.drainPlayerMessages(), 'B', 'takeover_request')[0].requestId;
    expect(room.respondToStationRequest('B', id, true)).toBe(true);
    expect(room.players.get('A').station).toBe('helm');
    expect(room.players.get('B').station).toBeNull();
    const out = room.drainPlayerMessages();
    expect(msgsFor(out, 'B', 'station_assigned')[0]).toMatchObject({ station: null, reason: 'displaced', byName: 'Ann' });
    expect(msgsFor(out, 'A', 'station_assigned')[0].station).toBe('helm');
    expect(msgsFor(out, 'A', 'takeover_result')[0].result).toBe('accepted');
    expect(msgsFor(out, 'B', 'takeover_result')[0].result).toBe('accepted');
  });

  it('S4: accept swaps when requester is seated', () => {
    addSeated(room, 'B', 'Bob', 'alpha', 'helm');
    addSeated(room, 'A', 'Ann', 'alpha', 'weapons');
    room.requestStation('A', 'alpha', 'helm');
    const req = msgsFor(room.drainPlayerMessages(), 'B', 'takeover_request')[0];
    expect(req.ifAccepted).toEqual({ team: 'alpha', station: 'weapons' });
    room.respondToStationRequest('B', req.requestId, true);
    expect(room.players.get('A').station).toBe('helm');
    expect(room.players.get('B').station).toBe('weapons');
    expect(msgsFor(room.drainPlayerMessages(), 'B', 'station_assigned')[0]).toMatchObject({ station: 'weapons', reason: 'swapped' });
  });

  it('S5: requester moving elsewhere cancels the old request', () => {
    addSeated(room, 'B', 'Bob', 'alpha', 'helm');
    addSeated(room, 'A', 'Ann', 'alpha', 'weapons');
    room.requestStation('A', 'alpha', 'helm');
    room.drainPlayerMessages();
    expect(room.requestStation('A', 'alpha', 'engineer')).toBe('seated');
    expect(room.stationRequests.size).toBe(0);
    const out = room.drainPlayerMessages();
    expect(msgsFor(out, 'B', 'takeover_result')[0].result).toBe('cancelled');
    expect(room.players.get('B').station).toBe('helm');
    expect(room.players.get('A').station).toBe('engineer');
  });

  it('S6: decline moves nobody and tells both', () => {
    addSeated(room, 'B', 'Bob', 'alpha', 'helm');
    room.addPlayer('A', 'Ann');
    room.requestStation('A', 'alpha', 'helm');
    const id = msgsFor(room.drainPlayerMessages(), 'B', 'takeover_request')[0].requestId;
    expect(room.respondToStationRequest('B', id, false)).toBe(true);
    expect(room.players.get('A').station).toBeNull();
    expect(room.players.get('B').station).toBe('helm');
    const out = room.drainPlayerMessages();
    expect(msgsFor(out, 'A', 'takeover_result')[0].result).toBe('declined');
    expect(msgsFor(out, 'B', 'takeover_result')[0].result).toBe('declined');
  });

  it('S7: request expires via step() in lobby', () => {
    addSeated(room, 'B', 'Bob', 'alpha', 'helm');
    room.addPlayer('A', 'Ann');
    room.requestStation('A', 'alpha', 'helm');
    room.drainPlayerMessages();
    clock.t += 5000;
    room.step();
    expect(room.stationRequests.size).toBe(1);
    clock.t += STATION_REQUEST_TIMEOUT_MS - 5000 + 1;
    expect(room.state).toBe('lobby');
    room.step();
    expect(room.stationRequests.size).toBe(0);
    const out = room.drainPlayerMessages();
    expect(msgsFor(out, 'A', 'takeover_result')[0].result).toBe('expired');
    expect(msgsFor(out, 'B', 'takeover_result')[0].result).toBe('expired');
    expect(room.players.get('B').station).toBe('helm');
    expect(room.players.get('A').station).toBeNull();
  });

  it('S8: second requester for the same seat is told busy', () => {
    addSeated(room, 'B', 'Bob', 'alpha', 'helm');
    room.addPlayer('A', 'Ann');
    room.addPlayer('C', 'Cy');
    room.requestStation('A', 'alpha', 'helm');
    room.drainPlayerMessages();
    expect(room.requestStation('C', 'alpha', 'helm')).toBe('busy');
    const out = room.drainPlayerMessages();
    expect(msgsFor(out, 'C', 'takeover_result')[0].result).toBe('busy');
    expect(room.stationRequests.size).toBe(1);
    expect([...room.stationRequests.values()][0].requesterId).toBe('A');
  });

  it('S9: non-occupant cannot answer', () => {
    addSeated(room, 'B', 'Bob', 'alpha', 'helm');
    room.addPlayer('A', 'Ann');
    room.addPlayer('C', 'Cy');
    room.requestStation('A', 'alpha', 'helm');
    const id = msgsFor(room.drainPlayerMessages(), 'B', 'takeover_request')[0].requestId;
    expect(room.respondToStationRequest('C', id, true)).toBe(false);
    expect(room.handleClientMessage('A', { type: 'station_takeover_response', requestId: id, accept: true })).toBe(false);
    expect(room.stationRequests.size).toBe(1);
    expect(room.players.get('B').station).toBe('helm');
    expect(room.players.get('A').station).toBeNull();
  });

  it('S10: disconnects cancel the request and notify the other side', () => {
    addSeated(room, 'B', 'Bob', 'alpha', 'helm');
    room.addPlayer('A', 'Ann');
    room.requestStation('A', 'alpha', 'helm');
    room.drainPlayerMessages();
    room.removePlayer('B');
    let out = room.drainPlayerMessages();
    expect(msgsFor(out, 'A', 'takeover_result')[0].result).toBe('cancelled');
    expect(room.stationRequests.size).toBe(0);

    addSeated(room, 'D', 'Dee', 'omega', 'helm');
    room.addPlayer('E', 'Eve');
    room.requestStation('E', 'omega', 'helm');
    room.drainPlayerMessages();
    room.removePlayer('E');
    out = room.drainPlayerMessages();
    expect(msgsFor(out, 'D', 'takeover_result')[0].result).toBe('cancelled');
    expect(room.stationRequests.size).toBe(0);
  });

  it('S11: occupant leaving the seat cancels the request', () => {
    addSeated(room, 'B', 'Bob', 'alpha', 'helm');
    room.addPlayer('A', 'Ann');
    room.requestStation('A', 'alpha', 'helm');
    room.drainPlayerMessages();
    expect(room.requestStation('B', 'alpha', 'engineer')).toBe('seated');
    expect(room.stationRequests.size).toBe(0);
    const out = room.drainPlayerMessages();
    expect(msgsFor(out, 'A', 'takeover_result')[0].result).toBe('cancelled');
    expect(room.players.get('A').station).toBeNull();
  });

  it('S12: requester can cancel', () => {
    addSeated(room, 'B', 'Bob', 'alpha', 'helm');
    room.addPlayer('A', 'Ann');
    room.requestStation('A', 'alpha', 'helm');
    const id = msgsFor(room.drainPlayerMessages(), 'B', 'takeover_request')[0].requestId;
    expect(room.handleClientMessage('A', { type: 'station_takeover_cancel', requestId: id })).toBe(true);
    const out = room.drainPlayerMessages();
    expect(msgsFor(out, 'B', 'takeover_result')[0].result).toBe('cancelled');
    expect(msgsFor(out, 'A', 'takeover_result')[0].result).toBe('cancelled');
    expect(room.stationRequests.size).toBe(0);
  });

  it('S13: switch_station to occupied seat does not seat; free seat does', () => {
    addSeated(room, 'B', 'Bob', 'alpha', 'helm');
    room.addPlayer('A', 'Ann');
    expect(room.handleClientMessage('A', { type: 'switch_station', station: 'helm' })).toBe(true);
    expect(room.players.get('A').station).toBeNull();
    expect(room.players.get('B').station).toBe('helm');
    expect(room.handleClientMessage('A', { type: 'switch_station', station: 'weapons' })).toBe(true);
    expect(room.players.get('A').station).toBe('weapons');
    expect(room.handleClientMessage('A', { type: 'join_station', team: 'omega', station: 'bogus' })).toBe(false);
  });

  it('S14: never two humans on one seat under random operations', () => {
    let seed = 12345;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const ids = ['P1', 'P2', 'P3', 'P4'];
    ids.forEach((id) => room.addPlayer(id, id));
    const teams = ['alpha', 'omega'];
    const stations = ['helm', 'weapons', 'engineer'];
    const pick = (a) => a[Math.floor(rnd() * a.length)];
    for (let i = 0; i < 600; i++) {
      const id = pick(ids);
      const op = rnd();
      if (op < 0.5) {
        room.handleClientMessage(id, { type: 'switch_station', team: pick(teams), station: pick(stations) });
      } else if (op < 0.8) {
        const reqs = [...room.stationRequests.values()];
        if (reqs.length) {
          const r = pick(reqs);
          room.handleClientMessage(r.occupantId, { type: 'station_takeover_response', requestId: r.id, accept: rnd() < 0.7 });
        }
      } else if (op < 0.88) {
        room.handleClientMessage(id, { type: 'station_takeover_cancel' });
      } else if (op < 0.94) {
        clock.t += 8000;
        room.step();
      } else {
        room.registerSpectator(id);
        room.joinStation(id, pick(teams), pick(stations));
      }
      const seen = new Set();
      for (const p of room.players.values()) {
        if (p.isSpectator || !p.station) continue;
        const key = `${p.team}:${p.station}`;
        expect(seen.has(key)).toBe(false);
        seen.add(key);
      }
    }
  });
});

describe('Station takeover over WebSocket (app.js)', () => {
  let appServer;
  let port;
  beforeEach(async () => {
    port = 19000 + Math.floor(Math.random() * 900);
    appServer = createAppServer({ port, listen: true, autoStartLoop: false });
    await new Promise((resolve) => appServer.server.once('listening', resolve));
  });
  afterEach(async () => {
    if (appServer) await appServer.close();
  });

  function connect() {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const received = [];
    const waiters = [];
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      received.push(msg);
      for (const w of [...waiters]) {
        if (w.pred(msg)) {
          waiters.splice(waiters.indexOf(w), 1);
          w.resolve(msg);
        }
      }
    });
    const waitFor = (pred) => {
      const found = received.find(pred);
      if (found) return Promise.resolve(found);
      return new Promise((resolve) => waiters.push({ pred, resolve }));
    };
    return { ws, waitFor };
  }

  it('S15: request, accept and result messages reach the right sockets', async () => {
    const a = connect();
    const b = connect();
    const wa = await a.waitFor((m) => m.type === 'welcome');
    const wb = await b.waitFor((m) => m.type === 'welcome');

    a.ws.send(JSON.stringify({ type: 'join_station', team: 'alpha', station: 'helm' }));
    await a.waitFor((m) => m.type === 'station_assigned');

    b.ws.send(JSON.stringify({ type: 'join_station', team: 'alpha', station: 'helm' }));
    const req = await a.waitFor((m) => m.type === 'takeover_request');
    expect(req.ifAccepted).toBeNull();
    await b.waitFor((m) => m.type === 'takeover_pending');

    a.ws.send(JSON.stringify({ type: 'station_takeover_response', requestId: req.requestId, accept: true }));
    const bAssigned = await b.waitFor((m) => m.type === 'station_assigned');
    expect(bAssigned).toMatchObject({ team: 'alpha', station: 'helm' });
    const aAssigned = await a.waitFor((m) => m.type === 'station_assigned' && m.station === null);
    expect(aAssigned.reason).toBe('displaced');
    expect(appServer.room.players.get(wb.playerId).station).toBe('helm');
    expect(appServer.room.players.get(wa.playerId).station).toBeNull();

    a.ws.close();
    b.ws.close();
  });
});
