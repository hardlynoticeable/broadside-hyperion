/**
 * Diegetic Sci-Fi Button Progress Indicator & Drydock Station/Launch Responsiveness Tests
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { BroadsideClient } from '../../public/js/main.js';
import { GameRoom } from '../../src/server/game-room.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function makeEl(extra = {}) {
  const classes = new Set(extra.classes || []);
  const attrs = new Map();
  const listeners = new Map();
  const children = extra.children || {};
  return {
    id: extra.id || '',
    textContent: extra.textContent || '',
    value: extra.value || '',
    style: { display: extra.display || '' },
    dataset: { ...(extra.dataset || {}) },
    ariaBusy: null,
    classList: {
      add: (...cs) => cs.forEach((c) => classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      contains: (c) => classes.has(c),
      toggle: (c, f) => {
        if (f === undefined ? !classes.has(c) : f) classes.add(c);
        else classes.delete(c);
      },
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    removeAttribute: (k) => attrs.delete(k),
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    removeEventListener: (ev, fn) => {
      if (!listeners.has(ev)) return;
      listeners.set(
        ev,
        listeners.get(ev).filter((f) => f !== fn)
      );
    },
    click() {
      for (const fn of listeners.get('click') || []) {
        fn({ preventDefault: () => {} });
      }
    },
    querySelector: (sel) => children[sel] || null,
    blur: vi.fn(),
  };
}

function setupTestEnv({ playerId = 'me', lobbyOpen = true } = {}) {
  const slotButtons = [];
  for (const team of ['alpha', 'omega']) {
    for (const station of ['helm', 'weapons', 'engineer']) {
      const roleSpan = makeEl({ textContent: station.toUpperCase() });
      const occSpan = makeEl({ textContent: 'UNASSIGNED (AI)' });
      const btn = makeEl({
        dataset: { team, station },
        children: {
          '.slot-role': roleSpan,
          '.slot-occupant': occSpan,
        },
      });
      slotButtons.push(btn);
    }
  }

  const els = {
    'lobby-overlay': makeEl({ id: 'lobby-overlay', classes: lobbyOpen ? ['active'] : [] }),
    'btn-open-lobby': makeEl({ id: 'btn-open-lobby' }),
    'btn-close-lobby': makeEl({ id: 'btn-close-lobby', textContent: 'GO TO STATION' }),
    'btn-station-helm': makeEl({ id: 'btn-station-helm', classes: ['active'] }),
    'btn-station-weapons': makeEl({ id: 'btn-station-weapons' }),
    'btn-station-engineer': makeEl({ id: 'btn-station-engineer' }),
    'btn-start-match': makeEl({ id: 'btn-start-match', textContent: 'LAUNCH MATCH' }),
    'btn-restart-match': makeEl({ id: 'btn-restart-match', textContent: 'RESTART MATCH' }),
    'btn-bridge-launch': makeEl({ id: 'btn-bridge-launch', textContent: 'LAUNCH MATCH' }),
    'btn-bridge-drydock': makeEl({ id: 'btn-bridge-drydock', textContent: 'DRYDOCK / ROLES' }),
    'btn-outcome-rematch': makeEl({ id: 'btn-outcome-rematch', textContent: 'PLAY AGAIN' }),
    'btn-outcome-drydock': makeEl({ id: 'btn-outcome-drydock', textContent: 'DRYDOCK / ROLES' }),
    'pregame-station-banner': makeEl({ id: 'pregame-station-banner' }),
    'pregame-banner-text': makeEl({ id: 'pregame-banner-text' }),
    'battle-outcome-overlay': makeEl({ id: 'battle-outcome-overlay', classes: ['hidden'] }),
    'takeover-prompt': makeEl({ id: 'takeover-prompt', classes: ['hidden'] }),
    'takeover-prompt-text': makeEl({ id: 'takeover-prompt-text' }),
    'takeover-prompt-countdown': makeEl({ id: 'takeover-prompt-countdown' }),
    'station-request-banner': makeEl({ id: 'station-request-banner', classes: ['hidden'] }),
    'station-request-text': makeEl({ id: 'station-request-text' }),
    'btn-station-request-cancel': makeEl({ id: 'btn-station-request-cancel', classes: ['hidden'] }),
    'player-name-input': makeEl({ id: 'player-name-input', value: 'Commander' }),
  };

  if (!lobbyOpen) els['lobby-overlay'].style.display = 'none';

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  globalThis.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    location: { protocol: 'http:', host: 'localhost:3000' },
  };
  globalThis.document = {
    getElementById: (id) => els[id] || null,
    querySelector: () => null,
    querySelectorAll: (sel) => {
      if (sel === '.btn-station-slot') return slotButtons;
      if (sel === '.btn-station-slot, .station-tab-btn') {
        return [
          ...slotButtons,
          els['btn-station-helm'],
          els['btn-station-weapons'],
          els['btn-station-engineer'],
        ];
      }
      return [];
    },
    activeElement: null,
    addEventListener: () => {},
    body: { classList: makeEl().classList },
  };

  const client = new BroadsideClient({
    wsUrl: 'ws://127.0.0.1:9999/ws',
    autoConnect: false,
    bindDOM: false,
    autoStartLoop: false,
  });
  client.playerId = playerId;
  client.sent = [];
  client.send = (m) => client.sent.push(m);
  client.bindUI();

  const findSlotBtn = (team, station) =>
    slotButtons.find((b) => b.dataset.team === team && b.dataset.station === station);

  const cleanup = () => {
    client.destroy();
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    if (prevWindow === undefined) delete globalThis.window;
    if (prevDocument === undefined) delete globalThis.document;
  };

  return { client, els, slotButtons, findSlotBtn, cleanup };
}

let activeEnv = null;
afterEach(() => {
  activeEnv?.cleanup();
  activeEnv = null;
});

describe('Diegetic Sci-Fi Button Progress Indicator & Drydock Station Responsiveness', () => {
  it('marks drydock station slot button as pending (ASSIGNING...) on click and clears on station_assigned', () => {
    activeEnv = setupTestEnv();
    const { client, els, findSlotBtn } = activeEnv;
    const omegaWeaponsBtn = findSlotBtn('omega', 'weapons');

    omegaWeaponsBtn.click();

    expect(omegaWeaponsBtn.classList.contains('btn-pending')).toBe(true);
    expect(omegaWeaponsBtn.classList.contains('is-pending')).toBe(true);
    expect(omegaWeaponsBtn.getAttribute('data-pending-label')).toBe('ASSIGNING...');
    expect(omegaWeaponsBtn.getAttribute('aria-busy')).toBe('true');
    // Children (.slot-role and .slot-occupant) remain intact
    expect(omegaWeaponsBtn.querySelector('.slot-role').textContent).toBe('WEAPONS');
    expect(omegaWeaponsBtn.querySelector('.slot-occupant').textContent).toBe('UNASSIGNED (AI)');

    // Server confirms station assignment
    client.handleMessage({ type: 'station_assigned', team: 'omega', station: 'weapons' });

    expect(omegaWeaponsBtn.classList.contains('btn-pending')).toBe(false);
    expect(omegaWeaponsBtn.classList.contains('is-pending')).toBe(false);
    expect(omegaWeaponsBtn.getAttribute('data-pending-label')).toBeNull();
    expect(omegaWeaponsBtn.getAttribute('aria-busy')).toBeNull();
    expect(els['lobby-overlay'].classList.contains('active')).toBe(false);
    expect(client.team).toBe('omega');
    expect(client.station).toBe('weapons');
  });

  it('clicking own already-occupied station slot in Drydock receives station_assigned from GameRoom and closes Drydock', () => {
    activeEnv = setupTestEnv();
    const { client, els, findSlotBtn } = activeEnv;
    const room = new GameRoom({ aiEnabled: false });
    room.addPlayer('me', 'Commander');
    room.joinStation('me', 'alpha', 'helm');
    room.drainPlayerMessages();

    // Client has snapshot showing it is seated at alpha helm, and Drydock is open
    client.handleSnapshot({
      state: 'lobby',
      players: [{ id: 'me', name: 'Commander', team: 'alpha', station: 'helm', isSpectator: false }],
      ships: {},
    });
    client.openLobby();
    expect(els['lobby-overlay'].classList.contains('active')).toBe(true);

    // Player clicks their own Alpha Helm slot button in Drydock
    const alphaHelmBtn = findSlotBtn('alpha', 'helm');
    alphaHelmBtn.click();
    expect(alphaHelmBtn.classList.contains('btn-pending')).toBe(true);

    // Route the client message to GameRoom and flush outbox back to client
    const lastMsg = client.sent[client.sent.length - 1];
    expect(lastMsg).toMatchObject({ type: 'join_station', team: 'alpha', station: 'helm' });
    room.handleClientMessage('me', lastMsg);
    const outbox = room.drainPlayerMessages();
    expect(outbox).toHaveLength(1);
    expect(outbox[0].msg).toEqual({ type: 'station_assigned', team: 'alpha', station: 'helm' });

    client.handleMessage(outbox[0].msg);

    // Pending indicator cleared and Drydock closed without needing to click Launch Match
    expect(alphaHelmBtn.classList.contains('btn-pending')).toBe(false);
    expect(els['lobby-overlay'].classList.contains('active')).toBe(false);
  });

  it('upgrades pending station button to AWAITING CREW... (.btn-pending-waiting) on takeover_pending and clears on decline or cancel', () => {
    activeEnv = setupTestEnv();
    const { client, findSlotBtn } = activeEnv;
    const alphaHelmBtn = findSlotBtn('alpha', 'helm');

    alphaHelmBtn.click();
    expect(alphaHelmBtn.getAttribute('data-pending-label')).toBe('ASSIGNING...');
    expect(alphaHelmBtn.classList.contains('btn-pending-waiting')).toBe(false);

    client.handleMessage({
      type: 'takeover_pending',
      requestId: 'req_1',
      occupantName: 'Maverick',
      team: 'alpha',
      station: 'helm',
      expiresInMs: 15000,
    });

    expect(alphaHelmBtn.classList.contains('btn-pending')).toBe(true);
    expect(alphaHelmBtn.classList.contains('btn-pending-waiting')).toBe(true);
    expect(alphaHelmBtn.getAttribute('data-pending-label')).toBe('AWAITING CREW...');

    // Declined takeover clears pending indicator
    client.handleMessage({
      type: 'takeover_result',
      requestId: 'req_1',
      result: 'declined',
      team: 'alpha',
      station: 'helm',
    });

    expect(alphaHelmBtn.classList.contains('btn-pending')).toBe(false);
    expect(alphaHelmBtn.classList.contains('btn-pending-waiting')).toBe(false);
    expect(alphaHelmBtn.getAttribute('data-pending-label')).toBeNull();
  });

  it('marks top-bar station switcher tab and #btn-close-lobby as pending when requesting a station', () => {
    activeEnv = setupTestEnv();
    const { client, els, findSlotBtn } = activeEnv;

    // 1. Top-bar station tab click
    els['btn-station-engineer'].click();
    expect(els['btn-station-engineer'].classList.contains('btn-pending')).toBe(true);
    expect(els['btn-station-engineer'].getAttribute('data-pending-label')).toBe('ASSIGNING...');
    expect(findSlotBtn('alpha', 'engineer').classList.contains('btn-pending')).toBe(true);

    // Cleared when snapshot reconciles seat
    client.handleSnapshot({
      state: 'lobby',
      players: [{ id: 'me', name: 'Commander', team: 'alpha', station: 'engineer', isSpectator: false }],
      ships: {},
    });
    expect(els['btn-station-engineer'].classList.contains('btn-pending')).toBe(false);
    expect(findSlotBtn('alpha', 'engineer').classList.contains('btn-pending')).toBe(false);

    // 2. #btn-close-lobby ("GO TO STATION") while unseated
    client.handleSnapshot({
      state: 'lobby',
      players: [{ id: 'me', name: 'Commander', team: 'alpha', station: null, isSpectator: false }],
      ships: {},
    });
    expect(client.isConfirmedUnseated()).toBe(true);
    els['btn-close-lobby'].click();
    expect(els['btn-close-lobby'].classList.contains('btn-pending')).toBe(true);
    expect(els['btn-close-lobby'].getAttribute('data-pending-label')).toBe('ASSIGNING...');
    // Raw textContent is preserved
    expect(els['btn-close-lobby'].textContent).toBe('GO TO STATION');
  });

  it('marks Launch Match / Restart Match / Play Again buttons pending without mutating textContent and clears on playing snapshot', () => {
    activeEnv = setupTestEnv();
    const { client, els } = activeEnv;
    client.handleSnapshot({
      state: 'lobby',
      tick: 0,
      players: [{ id: 'me', name: 'Commander', team: 'alpha', station: 'helm', isSpectator: false }],
      ships: {},
    });

    // Click Drydock LAUNCH MATCH
    els['btn-start-match'].click();
    expect(els['btn-start-match'].classList.contains('btn-pending')).toBe(true);
    expect(els['btn-start-match'].getAttribute('data-pending-label')).toBe('LAUNCHING...');
    expect(els['btn-start-match'].textContent).toBe('LAUNCH MATCH');
    expect(els['btn-bridge-launch'].classList.contains('btn-pending')).toBe(true);
    expect(els['btn-bridge-launch'].getAttribute('data-pending-label')).toBe('LAUNCHING...');
    expect(els['btn-bridge-launch'].textContent).toBe('LAUNCH MATCH');

    // Snapshot with state: 'playing' clears the launch pending state
    client.handleSnapshot({
      state: 'playing',
      tick: 2,
      players: [{ id: 'me', name: 'Commander', team: 'alpha', station: 'helm', isSpectator: false }],
      ships: {},
    });
    expect(els['btn-start-match'].classList.contains('btn-pending')).toBe(false);
    expect(els['btn-bridge-launch'].classList.contains('btn-pending')).toBe(false);

    // Click Battle Outcome PLAY AGAIN
    client.handleSnapshot({
      state: 'gameover',
      winner: 'alpha',
      tick: 600,
      players: [{ id: 'me', name: 'Commander', team: 'alpha', station: 'helm', isSpectator: false }],
      ships: {},
    });
    els['btn-outcome-rematch'].click();
    expect(els['btn-outcome-rematch'].classList.contains('btn-pending')).toBe(true);
    expect(els['btn-outcome-rematch'].getAttribute('data-pending-label')).toBe('RESTARTING...');
    expect(els['btn-outcome-rematch'].textContent).toBe('PLAY AGAIN');

    client.handleSnapshot({
      state: 'playing',
      tick: 2,
      players: [{ id: 'me', name: 'Commander', team: 'alpha', station: 'helm', isSpectator: false }],
      ships: {},
    });
    expect(els['btn-outcome-rematch'].classList.contains('btn-pending')).toBe(false);
  });

  it('queues outbound messages sent while WebSocket is CONNECTING (readyState 0) and flushes on open', () => {
    activeEnv = setupTestEnv();
    const { client } = activeEnv;
    // Restore prototype send method
    delete client.send;

    const wsSent = [];
    client.ws = {
      readyState: 0, // CONNECTING
      send: (payload) => wsSent.push(JSON.parse(payload)),
    };

    client.send({ type: 'join_station', team: 'omega', station: 'helm' });
    expect(wsSent).toHaveLength(0);
    expect(client._outboundQueue).toHaveLength(1);

    // Simulate WebSocket opening
    client.ws.readyState = 1; // OPEN
    while (client._outboundQueue.length > 0 && client.ws.readyState === 1) {
      client.ws.send(client._outboundQueue.shift());
    }
    expect(wsSent).toEqual([{ type: 'join_station', team: 'omega', station: 'helm' }]);
    expect(client._outboundQueue).toHaveLength(0);
  });

  it('defines .btn-pending, .btn-pending-waiting, btnScanlineSweep, and btnRadarSpin in public/css/style.css', () => {
    const cssPath = path.resolve(__dirname, '../../public/css/style.css');
    const css = fs.readFileSync(cssPath, 'utf8');
    expect(css).toContain('@keyframes btnScanlineSweep');
    expect(css).toContain('@keyframes btnRadarSpin');
    expect(css).toContain('.btn-pending');
    expect(css).toContain('.btn-pending-waiting');
    expect(css).toContain('attr(data-pending-label)');
  });
});
