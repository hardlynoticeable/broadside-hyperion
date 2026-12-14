/**
 * BROADSIDE HYPERION — 3-Tier Drydock Client Flow Tests (Slice 4)
 *
 * Covers:
 * - resolveDrydockScreen(snapshot, me) routing to 'mode' | 'fleet' | 'ship' in 'lobby', 'playing', and 'gameover'
 * - #player-name-input callsign persistence, debounced & immediate update_name sync across all 3 screens
 * - Screen 1 mode card clicks ('teams', 'ffa', 'kobayashi_maru') sending select_mode
 * - Screen 2 #btn-back-to-modes opening #drydock-back-confirm, cancel, and #btn-confirm-back-modes sending back_to_mode_select { confirmed: true }
 * - Screen 2 deploy_to_ship, Screen 3 leave_ship, start_match gating/dispatch, and #btn-outcome-drydock sending return_to_mode_select
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BroadsideClient,
  CREW_NAME_HISTORY_STORAGE_KEY,
  PLAYER_NAME_STORAGE_KEY,
  VESSEL_NAME_STORAGE_KEY,
  resolveDrydockScreen,
} from '../../public/js/main.js';
import { HULL_DIAGRAM_SPECS } from '../../public/js/hull-diagram.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, '../../public');

function createMiniDom() {
  const docListeners = new Map();

  class MiniElement {
    constructor(tagName, ownerDoc) {
      this.tagName = tagName.toUpperCase();
      this.ownerDocument = ownerDoc;
      this.parentNode = null;
      this.children = [];
      this.attributes = new Map();
      this.listeners = new Map();
      this._classSet = new Set();
      this._dataset = {};
      this._textContent = '';
      this._value = '';
      this._checked = false;
      this.type = '';
      this.disabled = false;
      this.styleProps = new Map();
      this.style = {
        display: '',
        setProperty: (k, v) => this.styleProps.set(k, String(v)),
        getPropertyValue: (k) => this.styleProps.get(k) || '',
      };
      this.classList = {
        add: (...cs) => cs.forEach((c) => { if (c) this._classSet.add(c); }),
        remove: (...cs) => cs.forEach((c) => this._classSet.delete(c)),
        contains: (c) => this._classSet.has(c),
        toggle: (c, force) => {
          const on = force === undefined ? !this._classSet.has(c) : Boolean(force);
          if (on) this._classSet.add(c);
          else this._classSet.delete(c);
          return on;
        },
      };
      this.dataset = new Proxy(this._dataset, {
        set: (target, prop, val) => {
          const strVal = String(val);
          target[prop] = strVal;
          const attrName = `data-${String(prop).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
          this.attributes.set(attrName, strVal);
          return true;
        },
        get: (target, prop) => target[prop],
      });
    }

    get id() {
      return this.attributes.get('id') || '';
    }
    set id(val) {
      this.setAttribute('id', val);
    }

    get className() {
      return Array.from(this._classSet).join(' ');
    }
    set className(val) {
      this._classSet = new Set(String(val || '').split(/\s+/).filter(Boolean));
    }

    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this.children.map((c) => c.textContent).join('');
    }
    set textContent(val) {
      this.children = [];
      this._textContent = String(val ?? '');
    }

    get options() {
      if (this.tagName !== 'SELECT') return undefined;
      return this.children.filter((c) => c.tagName === 'OPTION');
    }

    get value() {
      if (this.tagName === 'SELECT') {
        if (this._value) return this._value;
        const opts = this.options;
        const sel = opts.find((o) => o.attributes.has('selected')) || opts[0];
        return sel ? sel.value : '';
      }
      if (this.tagName === 'OPTION') {
        return this.attributes.has('value') ? this.attributes.get('value') : this.textContent;
      }
      return this._value;
    }
    set value(val) {
      this._value = String(val ?? '');
    }

    get checked() {
      return this._checked;
    }
    set checked(val) {
      this._checked = Boolean(val);
    }

    setAttribute(name, val) {
      const strVal = String(val ?? '');
      this.attributes.set(name, strVal);
      if (name === 'class') this.className = strVal;
      if (name === 'type') this.type = strVal;
      if (name === 'value') this._value = strVal;
      if (name === 'checked') this._checked = true;
      if (name.startsWith('data-')) {
        const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this._dataset[camel] = strVal;
      }
    }
    getAttribute(name) {
      if (name === 'class') return this.className;
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }
    removeAttribute(name) {
      this.attributes.delete(name);
    }

    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      if (!this.listeners.has(type)) return;
      this.listeners.set(type, this.listeners.get(type).filter((f) => f !== fn));
    }

    dispatchEvent(event) {
      let stopped = false;
      const raw = event && typeof event === 'object' ? event : { type: String(event) };
      const ev = {
        type: raw.type,
        key: raw.key,
        bubbles: raw.bubbles !== false,
        target: this,
        currentTarget: this,
        preventDefault: () => raw.preventDefault?.(),
        stopPropagation: () => {
          stopped = true;
          raw.stopPropagation?.();
        },
      };

      let cur = this;
      while (cur) {
        ev.currentTarget = cur;
        const list = cur.listeners.get(ev.type) || [];
        for (const fn of [...list]) {
          fn(ev);
        }
        if (stopped || ev.bubbles === false) break;
        cur = cur.parentNode;
      }

      if (!stopped && ev.bubbles !== false) {
        for (const fn of [...(docListeners.get(ev.type) || [])]) {
          fn(ev);
        }
      }
      return true;
    }

    click() {
      this.dispatchEvent({ type: 'click', bubbles: true });
    }

    focus() {
      this.ownerDocument.activeElement = this;
    }

    blur() {
      if (this.ownerDocument.activeElement === this) {
        this.ownerDocument.activeElement = null;
      }
      this.dispatchEvent({ type: 'blur', bubbles: false });
    }

    matches(selector) {
      const parts = selector.trim().split(',').map((p) => p.trim());
      return parts.some((sel) => {
        if (sel.startsWith('#')) return this.id === sel.slice(1);
        if (sel.startsWith('.')) return this._classSet.has(sel.slice(1));
        if (sel.startsWith('[') && sel.endsWith(']')) {
          const inner = sel.slice(1, -1);
          const eqIdx = inner.indexOf('=');
          if (eqIdx === -1) return this.attributes.has(inner);
          const attr = inner.slice(0, eqIdx).trim();
          const val = inner.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
          return this.attributes.get(attr) === val;
        }
        return this.tagName.toLowerCase() === sel.toLowerCase();
      });
    }

    querySelectorAll(selector) {
      const out = [];
      const visit = (node) => {
        for (const child of node.children) {
          if (child.matches(selector)) out.push(child);
          visit(child);
        }
      };
      visit(this);
      return out;
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  }

  const doc = {
    activeElement: null,
    hidden: false,
    body: null,
    createElement(tag) {
      return new MiniElement(tag, doc);
    },
    getElementById(id) {
      const visit = (node) => {
        if (node.id === id) return node;
        for (const child of node.children) {
          const found = visit(child);
          if (found) return found;
        }
        return null;
      };
      return doc.body ? visit(doc.body) : null;
    },
    querySelector(sel) {
      return doc.body ? doc.body.querySelector(sel) : null;
    },
    querySelectorAll(sel) {
      return doc.body ? doc.body.querySelectorAll(sel) : [];
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      if (!docListeners.has(type)) return;
      docListeners.set(type, docListeners.get(type).filter((f) => f !== fn));
    },
    dispatchEvent(ev) {
      for (const fn of [...(docListeners.get(ev.type) || [])]) {
        fn(ev);
      }
    },
  };
  doc.body = new MiniElement('body', doc);

  function parseHtmlInto(htmlFragment, parent) {
    const stack = [parent];
    const voidTags = new Set(['input', 'meta', 'link', 'br', 'hr', 'img']);
    const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)>|<([a-zA-Z0-9-]+)([^>]*)>|([^<]+)/g;
    let match;
    while ((match = tokenRe.exec(htmlFragment)) !== null) {
      if (match[1]) {
        const closing = match[1].toLowerCase();
        for (let i = stack.length - 1; i > 0; i--) {
          if (stack[i].tagName.toLowerCase() === closing) {
            stack.length = i;
            break;
          }
        }
      } else if (match[2]) {
        const tag = match[2].toLowerCase();
        const attrText = match[3] || '';
        const el = doc.createElement(tag);
        const attrRe = /([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g;
        let am;
        while ((am = attrRe.exec(attrText)) !== null) {
          el.setAttribute(am[1], am[2] ?? '');
        }
        stack[stack.length - 1].appendChild(el);
        if (!voidTags.has(tag) && !attrText.trim().endsWith('/')) {
          stack.push(el);
        }
      } else if (match[4]) {
        const decoded = match[4].replace(/&amp;/g, '&');
        if (decoded.trim()) {
          stack[stack.length - 1]._textContent += decoded;
        }
      }
    }
  }

  return { doc, parseHtmlInto };
}

function loadRealDrydockAndOutcomeDom() {
  const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
  const outcomeStart = html.indexOf('<div id="battle-outcome-overlay"');
  const outcomeEnd = html.indexOf('<!-- DIEGETIC EXTERNAL OPTICS BLACKOUT OVERLAY -->');
  const noticeStart = html.indexOf('<div id="station-request-banner"');
  const lobbyStart = html.indexOf('<div id="lobby-overlay"');
  const lobbyEnd = html.indexOf('<!-- SCRIPT ENTRYPOINT -->');

  const { doc, parseHtmlInto } = createMiniDom();
  const bodyMatch = html.match(/<body\s+class="([^"]*)"/);
  if (bodyMatch) doc.body.className = bodyMatch[1];
  parseHtmlInto(html.slice(outcomeStart, outcomeEnd), doc.body);
  if (noticeStart !== -1 && noticeStart < lobbyStart) {
    parseHtmlInto(html.slice(noticeStart, lobbyStart), doc.body);
  }
  parseHtmlInto(html.slice(lobbyStart, lobbyEnd), doc.body);
  return doc;
}

function makeLobbySnapshot({
  state = 'lobby',
  drydockStage = 'mode_select',
  matchMode = '1v1',
  shipOrder = ['alpha', 'omega'],
  players = [],
  ships = {
    alpha: { id: 'alpha', name: 'UNS HYPERION', hullClass: 'nebulon_b', hullHp: 1200 },
    omega: { id: 'omega', name: 'KRS VANGUARD', hullClass: 'nebulon_b', hullHp: 1200 },
  },
  drydock = {
    alpha: {
      hullClass: 'nebulon_b',
      alliance: 'alpha',
      name: 'UNS HYPERION',
      modules: { helm: 'overdrive_rcs', weapons: 'heavy_torpedoes', engineer: 'standard_drones' },
    },
    omega: {
      hullClass: 'nebulon_b',
      alliance: 'omega',
      name: 'KRS VANGUARD',
      modules: { helm: 'overdrive_rcs', weapons: 'heavy_torpedoes', engineer: 'standard_drones' },
    },
  },
} = {}) {
  return {
    state,
    drydockStage,
    matchMode,
    shipOrder,
    aiEnabled: true,
    friendlyFire: true,
    players,
    ships,
    drydock,
  };
}

let activeSetup = null;
function setupClientEnv({ playerId = 'me', initialStoredName = null, initialStoredVesselName = null } = {}) {
  const doc = loadRealDrydockAndOutcomeDom();
  const store = new Map();
  if (initialStoredName) store.set(PLAYER_NAME_STORAGE_KEY, initialStoredName);
  if (initialStoredVesselName) store.set(VESSEL_NAME_STORAGE_KEY, initialStoredVesselName);

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;

  globalThis.document = doc;
  globalThis.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    location: { protocol: 'http:', host: 'localhost:3000', search: '' },
    matchMedia: () => ({ matches: false }),
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
  };

  const client = new BroadsideClient({
    wsUrl: 'ws://127.0.0.1:9999/ws',
  });
  client.playerId = playerId;
  client.sent = [];
  client.send = (msg) => client.sent.push(msg);

  const cleanup = () => {
    client.destroy();
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
  };

  activeSetup = { client, doc, store, cleanup };
  return activeSetup;
}

afterEach(() => {
  vi.useRealTimers();
  activeSetup?.cleanup();
  activeSetup = null;
});

describe('3-Tier Drydock Client Flow (Slice 4)', () => {
  it('resolveDrydockScreen routes cleanly to mode, fleet, and ship across lobby, playing, and gameover', () => {
    expect(resolveDrydockScreen(null, null)).toBe('mode');

    // Lobby: mode_select -> 'mode' regardless of shipId
    expect(resolveDrydockScreen({ state: 'lobby', drydockStage: 'mode_select' }, null)).toBe('mode');
    expect(resolveDrydockScreen({ state: 'lobby', drydockStage: 'mode_select' }, { id: 'me', shipId: 'alpha' })).toBe('mode');

    // Lobby: fleet_staging -> 'fleet' until deployed to a shipId, then 'ship'
    expect(resolveDrydockScreen({ state: 'lobby', drydockStage: 'fleet_staging' }, null)).toBe('fleet');
    expect(resolveDrydockScreen({ state: 'lobby', drydockStage: 'fleet_staging' }, { id: 'me', shipId: null })).toBe('fleet');
    expect(resolveDrydockScreen({ state: 'lobby', drydockStage: 'fleet_staging' }, { id: 'me', shipId: 'omega' })).toBe('ship');

    // Playing: undeployed -> 'fleet', deployed -> 'ship'
    expect(resolveDrydockScreen({ state: 'playing', drydockStage: 'fleet_staging' }, null)).toBe('fleet');
    expect(resolveDrydockScreen({ state: 'playing', drydockStage: 'fleet_staging' }, { id: 'me', shipId: '' })).toBe('fleet');
    expect(resolveDrydockScreen({ state: 'playing', drydockStage: 'fleet_staging' }, { id: 'me', shipId: 'alpha' })).toBe('ship');

    // Gameover: mode_select or undeployed -> 'mode', deployed without mode_select -> 'ship'
    expect(resolveDrydockScreen({ state: 'gameover', drydockStage: 'mode_select' }, { id: 'me', shipId: 'alpha' })).toBe('mode');
    expect(resolveDrydockScreen({ state: 'gameover', drydockStage: 'fleet_staging' }, { id: 'me', shipId: null })).toBe('mode');
    expect(resolveDrydockScreen({ state: 'gameover', drydockStage: 'fleet_staging' }, { id: 'me', shipId: 'alpha' })).toBe('ship');
  });

  it('syncs #player-name-input callsign across mode, fleet, and ship screens via update_name and localStorage', () => {
    vi.useFakeTimers();
    const { client, doc, store } = setupClientEnv({ initialStoredName: 'Starbuck' });
    const nameInput = doc.getElementById('player-name-input');
    expect(nameInput.value).toBe('Starbuck');

    // Type a new callsign (truncated to 16 chars) and trigger debounced input
    nameInput.focus();
    nameInput.value = '  Apollo-Command-99  ';
    nameInput.dispatchEvent({ type: 'input', bubbles: true });
    expect(store.get(PLAYER_NAME_STORAGE_KEY)).toBe('Apollo-Command-9');

    // Server snapshot arrives while user is still typing: must NOT clobber input
    client.updateLobbyUI(makeLobbySnapshot({
      drydockStage: 'mode_select',
      players: [{ id: 'me', name: 'Commander', shipId: null, team: null, station: null, isSpectator: false }],
    }));
    expect(nameInput.value).toBe('  Apollo-Command-99  ');

    // Debounce fires update_name
    vi.advanceTimersByTime(260);
    expect(client.sent).toContainEqual({ type: 'update_name', name: 'Apollo-Command-9' });

    // Immediate change/blur sync with a fresh callsign
    client.sent.length = 0;
    nameInput.value = 'Adama';
    nameInput.blur();
    expect(client.sent).toContainEqual({ type: 'update_name', name: 'Adama' });
    expect(store.get(PLAYER_NAME_STORAGE_KEY)).toBe('Adama');

    // Across Screen 1 (mode), Screen 2 (fleet), and Screen 3 (ship), updateLobbyUI preserves/syncs callsign
    for (const stageCfg of [
      { drydockStage: 'mode_select', shipId: null, expectedScreen: 'mode' },
      { drydockStage: 'fleet_staging', shipId: null, expectedScreen: 'fleet' },
      { drydockStage: 'fleet_staging', shipId: 'alpha', expectedScreen: 'ship' },
    ]) {
      client.updateLobbyUI(makeLobbySnapshot({
        drydockStage: stageCfg.drydockStage,
        players: [{
          id: 'me',
          name: 'Adama',
          shipId: stageCfg.shipId,
          team: stageCfg.shipId,
          station: null,
          isSpectator: false,
        }],
      }));
      expect(doc.querySelector('.lcars-window').dataset.drydockScreen).toBe(stageCfg.expectedScreen);
      expect(nameInput.value).toBe('Adama');
    }
  });

  it('Screen 1 mode cards (teams, ffa, kobayashi_maru) send select_mode and highlight active mode', () => {
    const { client, doc } = setupClientEnv();
    const btnTeams = doc.getElementById('btn-mode-teams');
    const btnFfa = doc.getElementById('btn-mode-ffa');
    const btnKm = doc.getElementById('btn-mode-kobayashi');

    btnTeams.click();
    btnFfa.click();
    btnKm.click();

    expect(client.sent).toEqual([
      { type: 'select_mode', mode: 'teams' },
      { type: 'select_mode', mode: 'ffa' },
      { type: 'select_mode', mode: 'kobayashi_maru' },
    ]);

    client.updateLobbyUI(makeLobbySnapshot({ drydockStage: 'mode_select', matchMode: 'ffa' }));
    expect(btnFfa.classList.contains('is-active')).toBe(true);
    expect(btnTeams.classList.contains('is-active')).toBe(false);
    expect(btnKm.classList.contains('is-active')).toBe(false);
    expect(btnTeams.disabled).toBe(false);

    // Mode cards disable while playing
    client.updateLobbyUI(makeLobbySnapshot({ state: 'playing', drydockStage: 'fleet_staging', matchMode: '1v1' }));
    expect(btnTeams.disabled).toBe(true);
    expect(btnFfa.disabled).toBe(true);
    expect(btnKm.disabled).toBe(true);
  });

  it('Screen 2 #btn-back-to-modes opens #drydock-back-confirm and #btn-confirm-back-modes sends back_to_mode_select', () => {
    const { client, doc } = setupClientEnv();
    const btnBack = doc.getElementById('btn-back-to-modes');
    const confirmBar = doc.getElementById('drydock-back-confirm');
    const btnCancel = doc.getElementById('btn-cancel-back-modes');
    const btnConfirm = doc.getElementById('btn-confirm-back-modes');

    // Stage to Screen 2 (fleet)
    client.updateLobbyUI(makeLobbySnapshot({ drydockStage: 'fleet_staging' }));
    expect(doc.querySelector('.lcars-window').dataset.drydockScreen).toBe('fleet');
    expect(confirmBar.classList.contains('hidden')).toBe(true);

    // Click BACK TO MODES -> opens inline confirmation without sending yet
    btnBack.click();
    expect(confirmBar.classList.contains('hidden')).toBe(false);
    expect(client.sent).toEqual([]);

    // Cancel closes confirmation without sending
    btnCancel.click();
    expect(confirmBar.classList.contains('hidden')).toBe(true);
    expect(client.sent).toEqual([]);

    // Re-open and confirm -> closes banner and sends confirmed: true
    btnBack.click();
    expect(confirmBar.classList.contains('hidden')).toBe(false);
    btnConfirm.click();
    expect(confirmBar.classList.contains('hidden')).toBe(true);
    expect(client.sent).toEqual([{ type: 'back_to_mode_select', confirmed: true }]);
  });

  it('handles Screen 2 deploy_to_ship, Screen 3 leave_ship, start_match, and #btn-outcome-drydock return_to_mode_select', () => {
    const { client, doc } = setupClientEnv({ initialStoredName: 'Viper-1' });
    const btnStart = doc.getElementById('btn-start-match');
    const btnChangeShip = doc.getElementById('btn-change-ship');
    const btnBackFleet = doc.getElementById('btn-back-to-fleet');
    const btnOutcomeDrydock = doc.getElementById('btn-outcome-drydock');
    const lobbyOverlay = doc.getElementById('lobby-overlay');

    // 1. Screen 2 (fleet_staging, undeployed): LAUNCH MATCH disabled; clicking DEPLOY TO SHIP sends deploy_to_ship
    client.updateLobbyUI(makeLobbySnapshot({
      drydockStage: 'fleet_staging',
      players: [{ id: 'me', name: 'Viper-1', shipId: null, team: null, station: null, isSpectator: false }],
    }));
    expect(doc.querySelector('.lcars-window').dataset.drydockScreen).toBe('fleet');
    expect(btnStart.disabled).toBe(true);

    const omegaDeployBtn = doc.querySelectorAll('.btn-deploy-ship').find((b) => b.dataset.shipId === 'omega');
    expect(omegaDeployBtn).toBeTruthy();
    omegaDeployBtn.click();
    expect(client.sent).toContainEqual({ type: 'deploy_to_ship', shipId: 'omega', name: 'Viper-1' });

    // 2. Screen 3 (deployed to omega): LAUNCH MATCH enabled; #btn-change-ship and #btn-back-to-fleet send leave_ship
    client.sent.length = 0;
    client.updateLobbyUI(makeLobbySnapshot({
      drydockStage: 'fleet_staging',
      players: [{ id: 'me', name: 'Viper-1', shipId: 'omega', team: 'omega', station: null, isSpectator: false }],
    }));
    expect(doc.querySelector('.lcars-window').dataset.drydockScreen).toBe('ship');
    expect(btnStart.disabled).toBe(false);

    btnChangeShip.click();
    btnBackFleet.click();
    expect(client.sent).toEqual([
      { type: 'leave_ship' },
      { type: 'leave_ship' },
    ]);

    // 3. Clicking LAUNCH MATCH sends start_match and closes lobby
    client.sent.length = 0;
    btnStart.click();
    expect(client.sent).toContainEqual({ type: 'start_match' });
    expect(lobbyOverlay.classList.contains('active')).toBe(false);

    // 4. Outcome Drydock button sends return_to_mode_select and opens lobby
    client.sent.length = 0;
    btnOutcomeDrydock.click();
    expect(client.sent).toContainEqual({ type: 'return_to_mode_select' });
    expect(lobbyOverlay.classList.contains('active')).toBe(true);
  });

  it('updates #lcars-ops-telemetry, clickable .drydock-stage-step breadcrumbs, and LCARS audio-tactile chirps', () => {
    const { client, doc } = setupClientEnv({ initialStoredName: 'Kara' });
    const chirpSpy = vi.spyOn(client.sound, 'playLcarsChirp');
    const opsTelemetry = doc.getElementById('lcars-ops-telemetry');
    const stepMode = doc.querySelectorAll('.drydock-stage-step').find((b) => b.dataset.stage === 'mode');
    const stepFleet = doc.querySelectorAll('.drydock-stage-step').find((b) => b.dataset.stage === 'fleet');
    const stepShip = doc.querySelectorAll('.drydock-stage-step').find((b) => b.dataset.stage === 'ship');
    const confirmBar = doc.getElementById('drydock-back-confirm');

    // Lobby mode -> fleet -> ship telemetry
    client.updateLobbyUI(makeLobbySnapshot({ state: 'lobby', drydockStage: 'mode_select' }));
    expect(opsTelemetry.textContent).toBe('LOBBY // MODE SELECT');

    client.updateLobbyUI(makeLobbySnapshot({ state: 'lobby', drydockStage: 'fleet_staging' }));
    expect(opsTelemetry.textContent).toBe('LOBBY // FLEET STAGING');

    // Clicking #btn-back-to-modes plays 'alert'
    chirpSpy.mockClear();
    doc.getElementById('btn-back-to-modes').click();
    expect(chirpSpy).toHaveBeenCalledWith('alert');
    doc.getElementById('btn-cancel-back-modes').click();

    // Clicking 01 MODE breadcrumb on fleet opens #drydock-back-confirm + 'alert'
    chirpSpy.mockClear();
    stepMode.click();
    expect(confirmBar.classList.contains('hidden')).toBe(false);
    expect(chirpSpy).toHaveBeenCalledWith('alert');

    // Deploying to vessel plays 'deploy'
    chirpSpy.mockClear();
    const alphaDeploy = doc.querySelectorAll('.btn-deploy-ship').find((b) => b.dataset.shipId === 'alpha');
    alphaDeploy.click();
    expect(chirpSpy).toHaveBeenCalledWith('deploy');

    // Screen 3 ship outfitting
    client.updateLobbyUI(makeLobbySnapshot({
      state: 'lobby',
      drydockStage: 'fleet_staging',
      players: [{ id: 'me', name: 'Kara', shipId: 'alpha', team: 'alpha', station: null, isSpectator: false }],
    }));
    expect(opsTelemetry.textContent).toBe('LOBBY // SHIP OUTFITTING');

    // Clicking 03 SHIP OUTFIT when deployed is a no-op
    client.sent.length = 0;
    chirpSpy.mockClear();
    stepShip.click();
    expect(client.sent).toEqual([]);
    expect(chirpSpy).not.toHaveBeenCalled();

    // Clicking 02 FLEET on ship sends leave_ship + 'select'
    stepFleet.click();
    expect(client.sent).toEqual([{ type: 'leave_ship' }]);
    expect(chirpSpy).toHaveBeenCalledWith('select');

    // Clicking 01 MODE on ship in lobby sends leave_ship + 'alert'
    client.sent.length = 0;
    chirpSpy.mockClear();
    stepMode.click();
    expect(client.sent).toEqual([{ type: 'leave_ship' }]);
    expect(chirpSpy).toHaveBeenCalledWith('alert');

    // Claiming a station plays 'deploy'
    chirpSpy.mockClear();
    const helmSlot = doc.querySelectorAll('.btn-ship-station-slot').find((b) => b.dataset.station === 'helm');
    helmSlot.click();
    expect(chirpSpy).toHaveBeenCalledWith('deploy');

    // Launching match plays 'launch'
    chirpSpy.mockClear();
    doc.getElementById('btn-start-match').click();
    expect(chirpSpy).toHaveBeenCalledWith('launch');

    // Live ops & post-action telemetry + mode breadcrumb locked during playing
    client.updateLobbyUI(makeLobbySnapshot({
      state: 'playing',
      drydockStage: 'fleet_staging',
      players: [{ id: 'me', name: 'Kara', shipId: 'alpha', team: 'alpha', station: 'helm', isSpectator: false }],
    }));
    expect(opsTelemetry.textContent).toBe('LIVE OPS // IN COMBAT');
    client.sent.length = 0;
    stepMode.click();
    expect(client.sent).toEqual([]);

    client.updateLobbyUI(makeLobbySnapshot({
      state: 'gameover',
      drydockStage: 'mode_select',
    }));
    expect(opsTelemetry.textContent).toBe('POST-ACTION // MODE SELECT');
  });

  it('renders Screen 2 specs badges, 3-pip crew readiness, YOU ARE HERE badge, and refreshes when modules change', () => {
    const { client, doc } = setupClientEnv({ initialStoredName: 'Lee' });
    const snap = makeLobbySnapshot({
      drydockStage: 'fleet_staging',
      players: [
        { id: 'me', name: 'Lee', shipId: 'alpha', team: 'alpha', station: 'helm', isSpectator: false },
        { id: 'p2', name: 'Helo', shipId: 'alpha', team: 'alpha', station: 'weapons', isSpectator: false },
      ],
    });
    snap.aiEnabled = true;
    client.updateLobbyUI(snap);

    const cards = doc.querySelectorAll('.fleet-ship-card');
    expect(cards.length).toBe(2);
    const alphaCard = cards.find((c) => c.dataset.shipId === 'alpha');
    const omegaCard = cards.find((c) => c.dataset.shipId === 'omega');

    expect(alphaCard.querySelector('.fleet-ship-specs-badge').textContent).toBe('FRIGATE // 1200 HP');
    expect(alphaCard.querySelector('.fleet-you-badge').textContent).toBe('YOU ARE HERE');
    expect(omegaCard.querySelector('.fleet-you-badge')).toBeNull();
    expect(alphaCard.querySelector('.btn-deploy-ship').textContent).toBe('DEPLOYED');
    expect(omegaCard.querySelector('.btn-deploy-ship').textContent).toBe('DEPLOY TO VESSEL');
    expect(alphaCard.querySelector('.btn-remove-ship').textContent).toBe('DECOMMISSION');

    const alphaPips = alphaCard.querySelectorAll('.fleet-crew-pip');
    expect(alphaPips.length).toBe(3);
    expect(alphaPips[0].classList.contains('is-you')).toBe(true);
    expect(alphaPips[0].textContent).toContain('HELM');
    expect(alphaPips[0].textContent).toContain('Lee');
    expect(alphaPips[1].classList.contains('is-occupied')).toBe(true);
    expect(alphaPips[1].textContent).toContain('GUN');
    expect(alphaPips[1].textContent).toContain('Helo');
    expect(alphaPips[2].classList.contains('is-ai')).toBe(true);
    expect(alphaPips[2].textContent).toContain('ENG');
    expect(alphaPips[2].textContent).toContain('AI');

    // When AI disabled, unassigned pip shows OPEN (.is-open); module changes bust fleetKey cache
    const snapNoAi = makeLobbySnapshot({
      drydockStage: 'fleet_staging',
      players: [
        { id: 'me', name: 'Lee', shipId: 'alpha', team: 'alpha', station: 'helm', isSpectator: false },
      ],
    });
    snapNoAi.aiEnabled = false;
    snapNoAi.drydock.omega.hullClass = 'yamato';
    snapNoAi.drydock.omega.modules.helm = 'reinforced_prow';
    client.updateLobbyUI(snapNoAi);

    const updatedCards = doc.querySelectorAll('.fleet-ship-card');
    const updatedAlpha = updatedCards.find((c) => c.dataset.shipId === 'alpha');
    const updatedOmega = updatedCards.find((c) => c.dataset.shipId === 'omega');
    expect(updatedOmega.querySelector('.fleet-ship-specs-badge').textContent).toBe('DREADNOUGHT // 2400 HP');
    const engPip = updatedAlpha.querySelectorAll('.fleet-crew-pip')[2];
    expect(engPip.classList.contains('is-open')).toBe(true);
    expect(engPip.textContent).toContain('OPEN');
  });

  it('updates Screen 3 registry, header crew pips, slot action tags, and live telemetry across hulls & local select edits', () => {
    const { client, doc } = setupClientEnv({ initialStoredName: 'Boomer' });

    const snap = makeLobbySnapshot({
      drydockStage: 'fleet_staging',
      players: [
        { id: 'me', name: 'Boomer', shipId: 'alpha', team: 'alpha', station: 'helm', isSpectator: false },
        { id: 'p2', name: 'Hotdog', shipId: 'alpha', team: 'alpha', station: 'weapons', isSpectator: false },
      ],
    });
    client.updateLobbyUI(snap);

    expect(doc.getElementById('deployed-ship-registry').textContent).toBe('EF-76-01');
    const headerPips = doc.getElementById('ship-header-crew-pips').querySelectorAll('.ship-header-pip');
    expect(headerPips.length).toBe(3);
    expect(headerPips[0].classList.contains('is-you')).toBe(true);
    expect(headerPips[1].classList.contains('is-occupied')).toBe(true);
    expect(headerPips[2].classList.contains('is-ai')).toBe(true);

    const slots = doc.getElementById('ship-station-slots').querySelectorAll('.btn-ship-station-slot');
    expect(slots[0].querySelector('.slot-action-tag').textContent).toBe('ACTIVE');
    expect(slots[1].querySelector('.slot-action-tag').textContent).toBe('SWAP');
    expect(slots[2].querySelector('.slot-action-tag').textContent).toBe('AI AUTO-CREW');

    // When AI is disabled, open slot action tag reads CLAIM
    snap.aiEnabled = false;
    client.updateLobbyUI(snap);
    expect(slots[2].querySelector('.slot-action-tag').textContent).toBe('CLAIM');

    // Live telemetry for Frigate
    expect(doc.getElementById('telemetry-hull-val').textContent).toContain('1200 HP');
    expect(doc.getElementById('telemetry-shields-val').textContent).toContain('900 HP');
    expect(doc.getElementById('telemetry-propulsion-val').textContent).toContain('RCS +35%');
    expect(doc.getElementById('telemetry-armament-val').textContent).toContain('CHIN RAILGUN');

    // Local <select> change to Battlestar (shieldless, no railgun) updates telemetry immediately
    const hullSelect = doc.getElementById('ship-hull-select');
    hullSelect.value = 'galactica';
    hullSelect.dispatchEvent({ type: 'change', bubbles: true });
    expect(doc.getElementById('telemetry-hull-val').textContent).toContain('4200 HP');
    expect(doc.getElementById('telemetry-shields-val').textContent).toContain('SHIELDLESS');
    expect(doc.getElementById('telemetry-armament-val').textContent).not.toContain('RAILGUN');
    expect(doc.getElementById('telemetry-armament-val').textContent).toContain('FLAK');

    // Local <select> change to NX-01 (shieldless, no railgun, no flak) and Corvette (shieldless, no lasers)
    hullSelect.value = 'nx01';
    hullSelect.dispatchEvent({ type: 'change', bubbles: true });
    expect(doc.getElementById('telemetry-shields-val').textContent).toContain('SHIELDLESS');
    expect(doc.getElementById('telemetry-armament-val').textContent).toContain('PHASE CANNONS');
    expect(doc.getElementById('telemetry-armament-val').textContent).not.toContain('FLAK');

    hullSelect.value = 'rocinante';
    hullSelect.dispatchEvent({ type: 'change', bubbles: true });
    expect(doc.getElementById('telemetry-hull-val').textContent).toContain('600 HP');
    expect(doc.getElementById('telemetry-armament-val').textContent).toContain('FIXED BOW RAILGUN');
    expect(doc.getElementById('telemetry-armament-val').textContent).not.toContain('LASERS');
  });

  it('renders Screen 2 .fleet-ship-visual-row with .drydock-hull-svg matching data-hull and .fleet-ship-meta', () => {
    const { client, doc } = setupClientEnv({ initialStoredName: 'Starbuck' });
    const snap = makeLobbySnapshot({
      drydockStage: 'fleet_staging',
      shipOrder: ['alpha', 'omega', 'ship_3'],
      ships: {
        alpha: { id: 'alpha', name: 'UNS HYPERION', hullClass: 'nebulon_b', hullHp: 1200 },
        omega: { id: 'omega', name: 'KRS VANGUARD', hullClass: 'yamato', hullHp: 2400 },
        ship_3: { id: 'ship_3', name: 'GALACTICA', hullClass: 'galactica', hullHp: 4200 },
      },
      drydock: {
        alpha: { hullClass: 'nebulon_b', alliance: 'alpha', name: 'UNS HYPERION', modules: {} },
        omega: { hullClass: 'yamato', alliance: 'omega', name: 'KRS VANGUARD', modules: {} },
        ship_3: { hullClass: 'galactica', alliance: 'ffa', name: 'GALACTICA', modules: {} },
      },
    });
    client.updateLobbyUI(snap);

    const cards = doc.querySelectorAll('.fleet-ship-card');
    expect(cards.length).toBe(3);

    const expected = [
      { id: 'alpha', hull: 'nebulon_b' },
      { id: 'omega', hull: 'yamato' },
      { id: 'ship_3', hull: 'galactica' },
    ];
    for (const { id, hull } of expected) {
      const card = cards.find((c) => c.dataset.shipId === id);
      const visualRow = card.querySelector('.fleet-ship-visual-row');
      expect(visualRow).toBeTruthy();
      const svg = visualRow.querySelector('.drydock-hull-svg');
      expect(svg).toBeTruthy();
      expect(svg.classList.contains('fleet-ship-svg')).toBe(true);
      expect(svg.getAttribute('data-hull')).toBe(hull);
      expect(svg.querySelector('.drydock-hull-outline').getAttribute('d')).toBe(HULL_DIAGRAM_SPECS[hull].outlinePath);
      const meta = visualRow.querySelector('.fleet-ship-meta');
      expect(meta).toBeTruthy();
      expect(meta.querySelector('.fleet-ship-hull')).toBeTruthy();
      expect(meta.querySelector('.fleet-ship-specs-badge')).toBeTruthy();
    }
  });

  it('updates Screen 3 #deployed-ship-hull-svg data-hull, data-alliance, and path d from snapshot and #ship-hull-select', () => {
    const { client, doc } = setupClientEnv({ initialStoredName: 'Apollo' });
    const headerSvg = doc.getElementById('deployed-ship-hull-svg');
    const outlinePath = doc.getElementById('deployed-ship-hull-outline');
    const detailPath = doc.getElementById('deployed-ship-hull-detail');
    const hullSelect = doc.getElementById('ship-hull-select');

    // Deployed to Omega (legacy 'dreadnought' input -> yamato)
    const snap = makeLobbySnapshot({
      drydockStage: 'fleet_staging',
      players: [{ id: 'me', name: 'Apollo', shipId: 'omega', team: 'omega', station: 'helm', isSpectator: false }],
    });
    snap.drydock.omega.hullClass = 'dreadnought';
    client.updateLobbyUI(snap);

    expect(headerSvg.getAttribute('data-hull')).toBe('yamato');
    expect(headerSvg.dataset.alliance).toBe('omega');
    expect(outlinePath.getAttribute('d')).toBe(HULL_DIAGRAM_SPECS.yamato.outlinePath);
    expect(detailPath.getAttribute('d')).toBe(HULL_DIAGRAM_SPECS.yamato.detailPath);

    // Changing #ship-hull-select updates header SVG immediately before server round-trip
    hullSelect.value = 'corvette';
    hullSelect.dispatchEvent({ type: 'change', bubbles: true });
    expect(headerSvg.getAttribute('data-hull')).toBe('rocinante');
    expect(headerSvg.dataset.alliance).toBe('omega');
    expect(outlinePath.getAttribute('d')).toBe(HULL_DIAGRAM_SPECS.rocinante.outlinePath);
    expect(detailPath.getAttribute('d')).toBe(HULL_DIAGRAM_SPECS.rocinante.detailPath);

    // Selecting NX-01 updates to nx01
    hullSelect.value = 'nx01';
    hullSelect.dispatchEvent({ type: 'change', bubbles: true });
    expect(headerSvg.getAttribute('data-hull')).toBe('nx01');
    expect(outlinePath.getAttribute('d')).toBe(HULL_DIAGRAM_SPECS.nx01.outlinePath);
  });

  it('renders Screen 3 #ship-fleet-overview with crew roles, YOU ARE HERE, AI/empty labels, and .btn-switch-ship dispatch', () => {
    const { client, doc } = setupClientEnv({ initialStoredName: 'Adama' });
    const chirpSpy = vi.spyOn(client.sound, 'playLcarsChirp');
    const snap = makeLobbySnapshot({
      drydockStage: 'fleet_staging',
      matchMode: '2v2',
      shipOrder: ['alpha', 'alpha_2', 'omega', 'omega_2'],
      ships: {
        alpha: { id: 'alpha', name: 'GALACTICA', hullClass: 'galactica', hullHp: 4200 },
        alpha_2: { id: 'alpha_2', name: 'PEGASUS', hullClass: 'yamato', hullHp: 2400 },
        omega: { id: 'omega', name: 'BASESTAR-1', hullClass: 'nebulon_b', hullHp: 1200 },
        omega_2: { id: 'omega_2', name: 'RAIDER-LEAD', hullClass: 'rocinante', hullHp: 600 },
      },
      drydock: {
        alpha: { hullClass: 'galactica', alliance: 'alpha', name: 'GALACTICA', modules: {} },
        alpha_2: { hullClass: 'yamato', alliance: 'alpha', name: 'PEGASUS', modules: {} },
        omega: { hullClass: 'nebulon_b', alliance: 'omega', name: 'BASESTAR-1', modules: {} },
        omega_2: { hullClass: 'rocinante', alliance: 'omega', name: 'RAIDER-LEAD', modules: {} },
      },
      players: [
        { id: 'me', name: 'Adama', shipId: 'alpha', team: 'alpha', station: 'helm', isSpectator: false },
        { id: 'p2', name: 'Tigh', shipId: 'alpha', team: 'alpha', station: 'weapons', isSpectator: false },
        { id: 'p3', name: 'Chief', shipId: 'alpha', team: 'alpha', station: 'engineer', isSpectator: false },
        { id: 'p4', name: 'Cain', shipId: 'alpha_2', team: 'alpha', station: null, isSpectator: false },
        { id: 'spec', name: 'Observer', shipId: null, team: null, station: null, isSpectator: true },
      ],
    });
    snap.aiEnabled = true;
    client.updateLobbyUI(snap);

    const overview = doc.getElementById('ship-fleet-overview');
    const cards = overview.querySelectorAll('.ship-overview-card');
    expect(cards.length).toBe(4);

    // Deployed ship (alpha)
    const alphaCard = cards.find((c) => c.dataset.shipId === 'alpha');
    expect(alphaCard.classList.contains('is-deployed')).toBe(true);
    expect(alphaCard.querySelector('.ship-overview-name').textContent).toBe('GALACTICA');
    expect(alphaCard.querySelector('.fleet-you-badge').textContent).toBe('YOU ARE HERE');
    expect(alphaCard.querySelector('.ship-overview-svg').getAttribute('data-hull')).toBe('galactica');
    expect(alphaCard.querySelector('.btn-switch-ship')).toBeNull();

    const alphaPills = alphaCard.querySelectorAll('.ship-overview-crew-pill');
    expect(alphaPills.length).toBe(3);
    expect(alphaPills[0].textContent).toBe('Adama (HELM)');
    expect(alphaPills[0].dataset.station).toBe('helm');
    expect(alphaPills[0].classList.contains('is-you')).toBe(true);
    expect(alphaPills[1].textContent).toBe('Tigh (GUN)');
    expect(alphaPills[1].dataset.station).toBe('weapons');
    expect(alphaPills[1].classList.contains('is-you')).toBe(false);
    expect(alphaPills[2].textContent).toBe('Chief (ENG)');
    expect(alphaPills[2].dataset.station).toBe('engineer');

    // Unseated player on alpha_2
    const alpha2Card = cards.find((c) => c.dataset.shipId === 'alpha_2');
    expect(alpha2Card.querySelector('.fleet-you-badge')).toBeNull();
    const alpha2Pills = alpha2Card.querySelectorAll('.ship-overview-crew-pill');
    expect(alpha2Pills.length).toBe(1);
    expect(alpha2Pills[0].textContent).toBe('Cain (UNSEATED)');
    expect(alpha2Pills[0].dataset.station).toBe('unseated');

    // 0-human ship with AI enabled -> AI CREW ONLY; switch button sends deploy_to_ship
    const omegaCard = cards.find((c) => c.dataset.shipId === 'omega');
    expect(omegaCard.classList.contains('is-omega')).toBe(true);
    expect(omegaCard.querySelector('.ship-overview-crew-empty').textContent).toBe('AI CREW ONLY');
    const switchBtn = omegaCard.querySelector('.btn-switch-ship');
    expect(switchBtn).toBeTruthy();
    expect(switchBtn.disabled).toBe(false);

    client.sent.length = 0;
    chirpSpy.mockClear();
    switchBtn.click();
    expect(chirpSpy).toHaveBeenCalledWith('deploy');
    expect(client.sent).toContainEqual({ type: 'deploy_to_ship', shipId: 'omega', name: 'Adama' });

    // Playing state with destroyed ship + AI disabled -> NO CREW, .is-destroyed, disabled switch button
    snap.state = 'playing';
    snap.aiEnabled = false;
    snap.ships.omega.destroyed = true;
    snap.ships.omega.hullHp = 0;
    client.updateLobbyUI(snap);

    const updatedOmega = overview.querySelectorAll('.ship-overview-card').find((c) => c.dataset.shipId === 'omega');
    expect(updatedOmega.classList.contains('is-destroyed')).toBe(true);
    expect(updatedOmega.querySelector('.ship-overview-crew-empty').textContent).toBe('NO CREW');
    expect(updatedOmega.querySelector('.btn-switch-ship').disabled).toBe(true);
  });

  it('remembers crew member names across sessions in localStorage + datalist and re-syncs on reconnect welcome', () => {
    const { client, doc } = setupClientEnv({ initialStoredName: 'Picard' });
    const storage = globalThis.window.localStorage;
    const datalist = doc.getElementById('crew-name-history');
    expect(datalist).toBeTruthy();

    // Update name twice to build MRU crew history
    const nameInput = doc.getElementById('player-name-input');
    nameInput.value = 'Riker';
    nameInput.dispatchEvent({ type: 'change', bubbles: true });
    nameInput.value = 'Data';
    nameInput.dispatchEvent({ type: 'blur', bubbles: true });

    const history = JSON.parse(storage.getItem(CREW_NAME_HISTORY_STORAGE_KEY));
    expect(history.slice(0, 2)).toEqual(['Data', 'Riker']);
    expect(storage.getItem(PLAYER_NAME_STORAGE_KEY)).toBe('Data');
    expect(datalist.children.map((o) => o.value)).toEqual(['Data', 'Riker']);

    // Simulate WebSocket reconnect / server restart where server greets with default 'Commander'
    client.sent.length = 0;
    client.handleMessage({
      type: 'welcome',
      playerId: 'p_reconnected',
      player: { id: 'p_reconnected', name: 'Commander', shipId: null, team: null, station: null },
    });
    expect(client.sent).toContainEqual({ type: 'update_name', name: 'Data' });
  });

  it('shows only context-appropriate footer buttons and stage steps across mode, fleet, ship, playing, and gameover', () => {
    const { client, doc } = setupClientEnv();
    const btnStart = doc.getElementById('btn-start-match');
    const btnRestart = doc.getElementById('btn-restart-match');
    const btnEnter = doc.getElementById('btn-enter-battle');
    const btnClose = doc.getElementById('btn-close-lobby');
    const stageSteps = doc.getElementById('drydock-stage-nav').querySelectorAll('.drydock-stage-step');
    const stepMode = stageSteps.find((s) => s.dataset.stage === 'mode');
    const stepFleet = stageSteps.find((s) => s.dataset.stage === 'fleet');
    const stepShip = stageSteps.find((s) => s.dataset.stage === 'ship');

    // Initial HTML before first snapshot: all 4 footer buttons hidden
    expect(btnStart.classList.contains('hidden')).toBe(true);
    expect(btnRestart.classList.contains('hidden')).toBe(true);
    expect(btnEnter.classList.contains('hidden')).toBe(true);
    expect(btnClose.classList.contains('hidden')).toBe(true);

    // 1. Screen 1 (mode) in lobby: all 4 footer buttons hidden; fleet & ship steps disabled
    client.updateLobbyUI(makeLobbySnapshot({ state: 'lobby', drydockStage: 'mode_select' }));
    expect(btnStart.classList.contains('hidden')).toBe(true);
    expect(btnRestart.classList.contains('hidden')).toBe(true);
    expect(btnEnter.classList.contains('hidden')).toBe(true);
    expect(btnClose.classList.contains('hidden')).toBe(true);
    expect(stepFleet.disabled).toBe(true);
    expect(stepShip.disabled).toBe(true);

    // 2. Screen 1 (mode) in gameover: only Restart Match is shown
    client.updateLobbyUI(makeLobbySnapshot({ state: 'gameover', drydockStage: 'mode_select' }));
    expect(btnRestart.classList.contains('hidden')).toBe(false);
    expect(btnStart.classList.contains('hidden')).toBe(true);
    expect(btnEnter.classList.contains('hidden')).toBe(true);
    expect(btnClose.classList.contains('hidden')).toBe(true);

    // 3. Screen 2 (fleet) in lobby (undeployed): all 4 footer buttons hidden; 01 MODE enabled, 03 SHIP disabled
    client.updateLobbyUI(makeLobbySnapshot({ state: 'lobby', drydockStage: 'fleet_staging' }));
    expect(btnStart.classList.contains('hidden')).toBe(true);
    expect(btnRestart.classList.contains('hidden')).toBe(true);
    expect(btnEnter.classList.contains('hidden')).toBe(true);
    expect(btnClose.classList.contains('hidden')).toBe(true);
    expect(stepMode.disabled).toBe(false);
    expect(stepShip.disabled).toBe(true);

    // 4. Screen 3 (ship) in lobby (deployed): only Launch Match is shown & enabled
    client.updateLobbyUI(makeLobbySnapshot({
      state: 'lobby',
      drydockStage: 'fleet_staging',
      players: [{ id: 'me', name: 'Commander', shipId: 'alpha', team: 'alpha', station: null, isSpectator: false }],
    }));
    expect(btnStart.classList.contains('hidden')).toBe(false);
    expect(btnStart.disabled).toBe(false);
    expect(btnRestart.classList.contains('hidden')).toBe(true);
    expect(btnEnter.classList.contains('hidden')).toBe(true);
    expect(btnClose.classList.contains('hidden')).toBe(true);

    // 5. Screen 3 (ship) in playing (seated): Restart Match & Join Station shown; Launch Match & Return to Bridge hidden
    client.updateLobbyUI(makeLobbySnapshot({
      state: 'playing',
      drydockStage: 'fleet_staging',
      players: [{ id: 'me', name: 'Commander', shipId: 'alpha', team: 'alpha', station: 'helm', isSpectator: false }],
    }));
    expect(btnStart.classList.contains('hidden')).toBe(true);
    expect(btnRestart.classList.contains('hidden')).toBe(false);
    expect(btnEnter.classList.contains('hidden')).toBe(false);
    expect(btnClose.classList.contains('hidden')).toBe(true);
  });

  it('syncs #ship-name-input from snapshot.drydock[shipId].name and disables outside lobby', () => {
    const { client, doc } = setupClientEnv({ initialStoredName: 'Sisko' });
    const shipNameInput = doc.getElementById('ship-name-input');
    expect(shipNameInput).toBeTruthy();

    const snap = makeLobbySnapshot({
      state: 'lobby',
      drydockStage: 'fleet_staging',
      players: [{ id: 'me', name: 'Sisko', shipId: 'alpha', team: 'alpha', station: 'helm', isSpectator: false }],
    });
    snap.drydock.alpha.name = 'USS DEFIANT';
    snap.ships.alpha.name = 'USS DEFIANT';
    client.updateLobbyUI(snap);

    expect(shipNameInput.value).toBe('USS DEFIANT');
    expect(shipNameInput.disabled).toBe(false);

    // Focused input is not clobbered by incoming snapshots
    shipNameInput.focus();
    shipNameInput.value = 'USS SAO PAULO';
    snap.drydock.alpha.name = 'UNS HYPERION';
    client.updateLobbyUI(snap);
    expect(shipNameInput.value).toBe('USS SAO PAULO');

    // Disables when match leaves lobby
    shipNameInput.blur();
    snap.state = 'playing';
    client.updateLobbyUI(snap);
    expect(shipNameInput.disabled).toBe(true);
    expect(shipNameInput.value).toBe('UNS HYPERION');
  });

  it('sends set_ship_name on #ship-name-input submit and persists to localStorage on snapshot confirmation', () => {
    const { client, doc, store } = setupClientEnv({ initialStoredName: 'Sisko' });
    const shipNameInput = doc.getElementById('ship-name-input');

    const snap = makeLobbySnapshot({
      state: 'lobby',
      drydockStage: 'fleet_staging',
      players: [{ id: 'me', name: 'Sisko', shipId: 'alpha', team: 'alpha', station: 'helm', isSpectator: false }],
    });
    client.updateLobbyUI(snap);
    expect(shipNameInput.value).toBe('UNS HYPERION');

    // Submit via change
    client.sent.length = 0;
    shipNameInput.value = '  USS DEFIANT  ';
    shipNameInput.dispatchEvent({ type: 'change', bubbles: true });
    expect(client.sent).toEqual([{ type: 'set_ship_name', shipId: 'alpha', name: 'USS DEFIANT' }]);
    // Not yet persisted until confirmed by server snapshot
    expect(store.has(VESSEL_NAME_STORAGE_KEY)).toBe(false);

    // Snapshot confirms name -> persisted to localStorage
    snap.drydock.alpha.name = 'USS DEFIANT';
    snap.ships.alpha.name = 'USS DEFIANT';
    client.updateLobbyUI(snap);
    expect(store.get(VESSEL_NAME_STORAGE_KEY)).toBe('USS DEFIANT');

    // Pressing Enter submits a newly edited name without duplicate sends
    client.sent.length = 0;
    shipNameInput.focus();
    shipNameInput.value = 'USS VALIANT';
    shipNameInput.dispatchEvent({ type: 'keydown', key: 'Enter', bubbles: true });
    expect(client.sent).toEqual([{ type: 'set_ship_name', shipId: 'alpha', name: 'USS VALIANT' }]);

    snap.drydock.alpha.name = 'USS VALIANT';
    snap.ships.alpha.name = 'USS VALIANT';
    client.updateLobbyUI(snap);
    expect(store.get(VESSEL_NAME_STORAGE_KEY)).toBe('USS VALIANT');

    // Clearing vessel name removes localStorage entry and sends empty name
    client.sent.length = 0;
    shipNameInput.value = '   ';
    shipNameInput.dispatchEvent({ type: 'change', bubbles: true });
    expect(store.has(VESSEL_NAME_STORAGE_KEY)).toBe(false);
    expect(client.sent).toEqual([{ type: 'set_ship_name', shipId: 'alpha', name: '' }]);
  });

  it('includes preferredShipName from localStorage on welcome, deploy_to_ship, and add_ship', () => {
    const { client, doc } = setupClientEnv({
      initialStoredName: 'Janeway',
      initialStoredVesselName: 'USS VOYAGER',
    });

    // 1. welcome sends set_preferred_ship_name
    client.sent.length = 0;
    client.handleMessage({
      type: 'welcome',
      playerId: 'me',
      player: { id: 'me', name: 'Janeway', shipId: null, team: null, station: null },
    });
    expect(client.sent).toContainEqual({ type: 'set_preferred_ship_name', name: 'USS VOYAGER' });

    // 2. deploy_to_ship includes preferredShipName
    client.updateLobbyUI(makeLobbySnapshot({
      drydockStage: 'fleet_staging',
      players: [{ id: 'me', name: 'Janeway', shipId: null, team: null, station: null, isSpectator: false }],
    }));
    client.sent.length = 0;
    const alphaDeployBtn = doc.querySelectorAll('.btn-deploy-ship').find((b) => b.dataset.shipId === 'alpha');
    alphaDeployBtn.click();
    expect(client.sent).toContainEqual({
      type: 'deploy_to_ship',
      shipId: 'alpha',
      name: 'Janeway',
      preferredShipName: 'USS VOYAGER',
    });

    // 3. add_ship includes preferredShipName
    client.sent.length = 0;
    doc.getElementById('btn-add-ship-alpha').click();
    expect(client.sent).toContainEqual({
      type: 'add_ship',
      alliance: 'alpha',
      preferredShipName: 'USS VOYAGER',
    });
  });

  it('handles ship_name_rejected by showing notice and restoring #ship-name-input.value', () => {
    const { client, doc, store } = setupClientEnv({
      initialStoredName: 'Riker',
      initialStoredVesselName: 'USS TITAN',
    });
    const shipNameInput = doc.getElementById('ship-name-input');

    const snap = makeLobbySnapshot({
      state: 'lobby',
      drydockStage: 'fleet_staging',
      players: [{ id: 'me', name: 'Riker', shipId: 'alpha', team: 'alpha', station: 'helm', isSpectator: false }],
    });
    snap.drydock.alpha.name = 'USS TITAN';
    snap.ships.alpha.name = 'USS TITAN';
    client.updateLobbyUI(snap);

    shipNameInput.value = 'KRS VANGUARD';
    shipNameInput.dispatchEvent({ type: 'change', bubbles: true });
    expect(client.sent).toContainEqual({ type: 'set_ship_name', shipId: 'alpha', name: 'KRS VANGUARD' });

    client.handleMessage({
      type: 'ship_name_rejected',
      shipId: 'alpha',
      reason: 'Name already in use by another vessel',
    });

    expect(doc.getElementById('station-request-text').textContent).toBe('Name already in use by another vessel');
    expect(doc.getElementById('station-request-banner').classList.contains('hidden')).toBe(false);
    expect(shipNameInput.value).toBe('USS TITAN');
    expect(store.get(VESSEL_NAME_STORAGE_KEY)).toBe('USS TITAN');
  });
});
