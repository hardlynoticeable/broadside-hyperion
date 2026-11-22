/**
 * Station takeover consent: client-side seat reconciliation and prompt UI (headless mock DOM).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { BroadsideClient } from '../../public/js/main.js';

function makeEl(extra = {}) {
  const classes = new Set(extra.classes || []);
  return {
    textContent: '',
    value: '',
    style: { display: '' },
    dataset: {},
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle: (c, f) => { if (f === undefined ? !classes.has(c) : f) classes.add(c); else classes.delete(c); },
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    blur: vi.fn(),
  };
}

function setup({ playerId = 'me', lobbyOpen = true } = {}) {
  const els = {
    'lobby-overlay': makeEl({ classes: lobbyOpen ? ['active'] : [] }),
    'btn-open-lobby': makeEl(),
    'takeover-prompt': makeEl({ classes: ['hidden'] }),
    'takeover-prompt-text': makeEl(),
    'takeover-prompt-countdown': makeEl(),
    'station-request-banner': makeEl({ classes: ['hidden'] }),
    'station-request-text': makeEl(),
    'btn-station-request-cancel': makeEl({ classes: ['hidden'] }),
  };
  if (!lobbyOpen) els['lobby-overlay'].style.display = 'none';
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  globalThis.window = { addEventListener: () => {}, removeEventListener: () => {}, location: { protocol: 'http:', host: 'localhost:3000' } };
  globalThis.document = {
    getElementById: (id) => els[id] || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    activeElement: null,
    addEventListener: () => {},
    body: { classList: makeEl().classList },
  };
  const client = new BroadsideClient({ wsUrl: 'ws://127.0.0.1:9999/ws', autoConnect: false, bindDOM: false, autoStartLoop: false });
  client.playerId = playerId;
  client.sent = [];
  client.send = (m) => client.sent.push(m);
  client._restore = () => {
    client.destroy();
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    if (prevWindow === undefined) delete globalThis.window;
    if (prevDocument === undefined) delete globalThis.document;
  };
  return { client, els };
}

const snapWith = (me) => ({ state: 'lobby', players: [{ id: 'me', name: 'Me', isSpectator: false, ...me }], ships: {} });
let current = null;
afterEach(() => { current?.client._restore(); current = null; });

describe('station takeover client', () => {
  it('C1 requestStation with playerId sends join_station without switching locally', () => {
    current = setup();
    const { client } = current;
    client.station = 'helm';
    client.requestStation('omega', 'weapons');
    expect(client.sent).toEqual([{ type: 'join_station', team: 'omega', station: 'weapons' }]);
    expect(client.station).toBe('helm');
    expect(client.team).toBe('alpha');
  });

  it('C2 requestStation without playerId keeps the old local switch', () => {
    current = setup({ playerId: null });
    const { client } = current;
    client.requestStation('omega', 'weapons');
    expect(client.station).toBe('weapons');
    expect(client.team).toBe('omega');
    expect(client.sent).toContainEqual({ type: 'join_station', team: 'omega', station: 'weapons', name: 'Commander' });
  });

  it('C3 takeover_request shows prompt; ACCEPT sends response and hides it', () => {
    current = setup();
    const { client, els } = current;
    client.handleMessage({ type: 'takeover_request', requestId: 'r1', requesterName: 'Maverick', team: 'alpha', station: 'helm', ifAccepted: null, expiresInMs: 15000 });
    expect(els['takeover-prompt'].classList.contains('hidden')).toBe(false);
    expect(els['takeover-prompt-text'].textContent).toContain('Maverick');
    expect(els['takeover-prompt-text'].textContent).toContain('drydock');
    client.respondToTakeover(true);
    expect(client.sent).toContainEqual({ type: 'station_takeover_response', requestId: 'r1', accept: true });
    expect(els['takeover-prompt'].classList.contains('hidden')).toBe(true);
    expect(client.incomingTakeover).toBeNull();
  });

  it('C4 station_assigned with null station opens the lobby and shows a notice', () => {
    current = setup({ lobbyOpen: false });
    const { client, els } = current;
    client.handleMessage({ type: 'station_assigned', team: 'alpha', station: null, byName: 'Maverick', reason: 'displaced' });
    expect(els['lobby-overlay'].classList.contains('active')).toBe(true);
    expect(els['station-request-banner'].classList.contains('hidden')).toBe(false);
    expect(els['station-request-text'].textContent).toContain('Maverick');
    expect(els['station-request-text'].textContent).toContain('drydock');
  });

  it('C5 station_assigned with a station switches and closes the lobby', () => {
    current = setup();
    const { client, els } = current;
    client.handleMessage({ type: 'station_assigned', team: 'omega', station: 'engineer' });
    expect(client.station).toBe('engineer');
    expect(client.team).toBe('omega');
    expect(els['lobby-overlay'].classList.contains('active')).toBe(false);
  });

  it('C5b station_assigned closes the lobby even when the latest snapshot still lists me as unseated', () => {
    current = setup();
    const { client, els } = current;
    client.handleSnapshot(snapWith({ team: 'alpha', station: null }));
    expect(client.isConfirmedUnseated()).toBe(true);
    client.handleMessage({ type: 'station_assigned', team: 'alpha', station: 'helm' });
    expect(client.station).toBe('helm');
    expect(els['lobby-overlay'].classList.contains('active')).toBe(false);
  });

  it('C5c swap notice names the new seat, not the station that was taken', () => {
    current = setup({ lobbyOpen: false });
    const { client, els } = current;
    client.handleMessage({ type: 'station_assigned', team: 'omega', station: 'weapons', byName: 'Maverick', reason: 'swapped' });
    expect(els['station-request-text'].textContent).toBe('Maverick took your station. You are now at OMEGA GUNNERY.');
  });

  it('C5d takeover prompt maps weapons to GUNNERY and engineer to ENGINEERING', () => {
    current = setup({ lobbyOpen: false });
    const { client, els } = current;
    client.handleMessage({
      type: 'takeover_request',
      requestId: 'r-names',
      requesterName: 'Viper',
      team: 'alpha',
      station: 'weapons',
      ifAccepted: { team: 'omega', station: 'engineer' },
      expiresInMs: 15000,
    });
    expect(els['takeover-prompt-text'].textContent).toContain('ALPHA GUNNERY');
    expect(els['takeover-prompt-text'].textContent).toContain('OMEGA ENGINEERING');
  });

  it('C6 unseated snapshot deactivates controllers, opens lobby; closeLobby needs force', () => {
    current = setup({ lobbyOpen: false });
    const { client, els } = current;
    client.station = 'helm';
    client.handleSnapshot(snapWith({ team: 'alpha', station: 'helm' }));
    expect(client._wasSeated).toBe(true);
    client.handleSnapshot(snapWith({ team: 'alpha', station: null }));
    expect(client.isConfirmedUnseated()).toBe(true);
    expect(els['lobby-overlay'].classList.contains('active')).toBe(true);
    for (const c of [client.helm, client.weapons, client.engineer]) {
      if (c) expect(c.isActive).toBeFalsy();
    }
    client.closeLobby();
    expect(els['lobby-overlay'].classList.contains('active')).toBe(true);
    client.closeLobby({ force: true });
    expect(els['lobby-overlay'].classList.contains('active')).toBe(false);
  });

  it('C7 snapshot placing me at weapons switches the local station', () => {
    current = setup();
    const { client } = current;
    client.station = 'helm';
    client.handleSnapshot(snapWith({ team: 'omega', station: 'weapons' }));
    expect(client.station).toBe('weapons');
    expect(client.team).toBe('omega');
  });

  it('C8 takeover_result declined clears the pending banner and shows a notice', () => {
    current = setup();
    const { client, els } = current;
    client.handleMessage({ type: 'takeover_pending', requestId: 'r2', occupantName: 'Iceman', team: 'alpha', station: 'helm', expiresInMs: 15000 });
    expect(client.pendingTakeover).not.toBeNull();
    expect(els['btn-station-request-cancel'].classList.contains('hidden')).toBe(false);
    expect(els['station-request-text'].textContent).toContain('Iceman');
    client.cancelStationRequest();
    expect(client.sent).toContainEqual({ type: 'station_takeover_cancel', requestId: 'r2' });
    client.handleMessage({ type: 'takeover_result', requestId: 'r2', result: 'declined', team: 'alpha', station: 'helm' });
    expect(client.pendingTakeover).toBeNull();
    expect(els['btn-station-request-cancel'].classList.contains('hidden')).toBe(true);
    expect(els['station-request-text'].textContent.toLowerCase()).toContain('declined');
  });
});
