/**
 * BROADSIDE HYPERION — Kobayashi Maru Client UI & Spectator Tests (Slice 3)
 *
 * Covers:
 * - public/index.html, public/spectate.html, public/css/style.css KM HUD banner & LCARS rules
 * - main.js updateLobbyUI maxShips = 3 / minShips = 1 for kobayashi_maru
 * - main.js updateKobayashiHud (and handleSnapshot wiring)
 * - main.js updateBattleOutcomeOverlay KM rating + score breakdown + outcome class
 * - spectator.js updateBanners/updateKobayashiBanner & updateVictorOverlay KM summary
 */

import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { BroadsideClient } from '../../public/js/main.js';
import { SpectatorApp } from '../../public/js/spectator.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, '../../public');

const emojiRegex = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

function createMiniDom() {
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
      this.disabled = false;
      this.style = { display: '' };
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
          target[prop] = String(val);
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

    get value() {
      return this._value;
    }
    set value(val) {
      this._value = String(val ?? '');
    }

    setAttribute(name, val) {
      const strVal = String(val ?? '');
      this.attributes.set(name, strVal);
      if (name === 'class') this.className = strVal;
      if (name === 'value') this._value = strVal;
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

    matches(selector) {
      return selector.trim().split(',').map((p) => p.trim()).some((sel) => {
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

function loadIndexDom() {
  const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
  const kmStart = html.indexOf('<div id="km-hud-banner"');
  const kmEnd = html.indexOf('<div id="battle-outcome-overlay"');
  const outcomeStart = html.indexOf('<div id="battle-outcome-overlay"');
  const outcomeEnd = html.indexOf('<!-- DIEGETIC EXTERNAL OPTICS BLACKOUT OVERLAY -->');
  const lobbyStart = html.indexOf('<div id="lobby-overlay"');
  const lobbyEnd = html.indexOf('<!-- SCRIPT ENTRYPOINT -->');

  const { doc, parseHtmlInto } = createMiniDom();
  parseHtmlInto(html.slice(kmStart, kmEnd), doc.body);
  parseHtmlInto(html.slice(outcomeStart, outcomeEnd), doc.body);
  parseHtmlInto(html.slice(lobbyStart, lobbyEnd), doc.body);
  return doc;
}

function loadSpectateDom() {
  const html = fs.readFileSync(path.join(publicDir, 'spectate.html'), 'utf8');
  const kmStart = html.indexOf('<div id="km-hud-banner"');
  const kmEnd = html.indexOf('<div id="spectate-kill-cam"');
  const victorStart = html.indexOf('<div id="spectate-victor-overlay"');
  const victorEnd = html.indexOf('</main>');

  const { doc, parseHtmlInto } = createMiniDom();
  parseHtmlInto(html.slice(kmStart, kmEnd), doc.body);
  parseHtmlInto(html.slice(victorStart, victorEnd), doc.body);
  return doc;
}

function createClientStub() {
  const client = Object.create(BroadsideClient.prototype);
  client.playerId = 'p1';
  client.team = 'alpha_1';
  client.station = 'helm';
  client.sound = null;
  client.drydockScreenOverride = null;
  client.drydock = null;
  client.send = () => {};
  client.lastSnapshot = null;
  client.currentSnapshot = null;
  client.interpolator = { push: () => {} };
  client.updateReplayBanner = () => {};
  client.updateEngineSound = () => {};
  client.updatePreGameBanner = () => {};
  client.updateHyperspaceUI = () => {};
  client.updateWormholeUI = () => {};
  client.updateDampeningFieldUI = () => {};
  client.updateResupplyUI = () => {};
  client.updateIonSurgeUI = () => {};
  client.updateIonAudio = () => {};
  client.updateHelmThreatWarning = () => {};
  client.updateReactorMeltdownUI = () => {};
  client.reconcileServerSeat = () => {};
  client.syncStationControllers = () => {};
  client._isLobbyOpen = () => false;
  return client;
}

const origDocument = globalThis.document;

afterEach(() => {
  if (origDocument === undefined) delete globalThis.document;
  else globalThis.document = origDocument;
});

describe('Kobayashi Maru Client UI & Spectator (Slice 3)', () => {
  it('index.html, spectate.html, and style.css define LCARS KM HUD banner without transition:all or emojis', () => {
    const indexHtml = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
    const spectateHtml = fs.readFileSync(path.join(publicDir, 'spectate.html'), 'utf8');
    const cssText = fs.readFileSync(path.join(publicDir, 'css/style.css'), 'utf8');

    const viewportStart = indexHtml.indexOf('<main id="viewport-container"');
    const viewportEnd = indexHtml.indexOf('</main>');
    const viewportSlice = indexHtml.slice(viewportStart, viewportEnd);
    expect(viewportSlice).toContain('id="km-hud-banner"');
    expect(viewportSlice).toContain('id="km-hud-wave"');
    expect(viewportSlice).toContain('id="km-hud-transport"');
    expect(viewportSlice).toContain('id="km-hud-survivors"');
    expect(viewportSlice).toContain('id="km-hud-score"');
    expect(indexHtml).not.toMatch(emojiRegex);

    expect(spectateHtml).toContain('id="km-hud-banner"');
    expect(spectateHtml).toContain('id="km-hud-wave"');
    expect(spectateHtml).toContain('id="km-hud-transport"');
    expect(spectateHtml).toContain('id="km-hud-survivors"');
    expect(spectateHtml).toContain('id="km-hud-score"');
    expect(spectateHtml).not.toMatch(emojiRegex);

    const kmCssIdx = cssText.indexOf('.km-hud-banner');
    expect(kmCssIdx).toBeGreaterThan(-1);
    const kmCssSlice = cssText.slice(kmCssIdx);
    expect(kmCssSlice).toContain('var(--lcars-font)');
    expect(kmCssSlice).not.toMatch(/transition\s*:\s*all\b/);
    expect(kmCssSlice).not.toMatch(emojiRegex);
  });

  it('updateLobbyUI enforces maxShips = 3 and minShips = 1 for kobayashi_maru', () => {
    globalThis.document = loadIndexDom();
    const client = createClientStub();

    const makeSnapshot = (shipIds) => {
      const ships = {};
      const drydock = {};
      for (const id of shipIds) {
        ships[id] = { id, name: id.toUpperCase(), hullClass: 'nebulon_b', hullHp: 1200 };
        drydock[id] = { alliance: 'alpha', hullClass: 'nebulon_b', name: id.toUpperCase() };
      }
      return {
        state: 'lobby',
        matchMode: 'kobayashi_maru',
        drydockStage: 'fleet_staging',
        aiEnabled: true,
        shipOrder: shipIds,
        ships,
        drydock,
        players: [{ id: 'p1', name: 'CAPTAIN', shipId: shipIds[0], station: 'helm', isSpectator: false }],
      };
    };

    // 1 ship: 1 / 3 SHIPS, add alpha enabled, decommission disabled
    client.updateLobbyUI(makeSnapshot(['alpha_1']));
    expect(document.getElementById('fleet-ship-count').textContent).toBe('1 / 3 SHIPS');
    expect(document.getElementById('drydock-ship-count').textContent).toBe('1 / 3 SHIPS');
    expect(document.getElementById('btn-add-ship-alpha').disabled).toBe(false);
    expect(document.getElementById('btn-add-ship-omega').classList.contains('hidden')).toBe(true);
    expect(document.getElementById('btn-add-ship-sigma').classList.contains('hidden')).toBe(true);
    let removeButtons = document.querySelectorAll('.btn-remove-ship');
    expect(removeButtons.length).toBe(1);
    expect(removeButtons[0].disabled).toBe(true);

    // 2 alpha ships: 2 / 3 SHIPS, add alpha enabled, both decommission buttons enabled (minShips = 1)
    client.updateLobbyUI(makeSnapshot(['alpha_1', 'alpha_2']));
    expect(document.getElementById('fleet-ship-count').textContent).toBe('2 / 3 SHIPS');
    expect(document.getElementById('btn-add-ship-alpha').disabled).toBe(false);
    removeButtons = document.querySelectorAll('.btn-remove-ship');
    expect(removeButtons.length).toBe(2);
    expect(removeButtons.every((b) => b.disabled === false)).toBe(true);

    // 3 alpha ships: 3 / 3 SHIPS, add alpha disabled
    client.updateLobbyUI(makeSnapshot(['alpha_1', 'alpha_2', 'alpha_3']));
    expect(document.getElementById('fleet-ship-count').textContent).toBe('3 / 3 SHIPS');
    expect(document.getElementById('btn-add-ship-alpha').disabled).toBe(true);
  });

  it('updateKobayashiHud renders wave, transport hull/shields, survivors, and score during playing', () => {
    globalThis.document = loadIndexDom();
    const client = createClientStub();
    client.team = 'alpha_1';

    // Hidden in non-KM or lobby
    client.updateKobayashiHud({ state: 'lobby', matchMode: 'kobayashi_maru', kobayashiMaru: { wave: 0 } });
    const banner = document.getElementById('km-hud-banner');
    expect(banner.classList.contains('hidden')).toBe(true);

    // Active KM snapshot with wave 2 & intact transport
    client.handleSnapshot({
      tick: 120,
      state: 'playing',
      matchMode: 'kobayashi_maru',
      ships: { alpha_1: { id: 'alpha_1', hullClass: 'nebulon_b', hullHp: 1200 } },
      sector: {
        kmTransport: {
          id: 'km_transport',
          hullHp: 1800,
          maxHullHp: 2400,
          shieldHp: 400,
          maxShieldHp: 800,
          survivorsAboard: 420,
          survivorsTotal: 600,
          destroyed: false,
        },
      },
      kobayashiMaru: {
        wave: 2,
        nextWaveInSec: 18.2,
        hostilesAlive: 3,
        survivorsRescued: 180,
        score: { survivors: 1200, time: 240, kills: 300, total: 1740 },
        heroes: [{ shipId: 'alpha_1', aboard: 60, banked: 120 }],
      },
    });

    expect(banner.classList.contains('hidden')).toBe(false);
    expect(banner.classList.contains('km-transport-lost')).toBe(false);
    expect(document.getElementById('km-hud-wave').textContent).toBe('WAVE 2');
    expect(document.getElementById('km-hud-transport').textContent).toBe('HULL 75% · SHD 50%');
    expect(document.getElementById('km-hud-survivors').textContent).toBe('420 ABOARD / 60 ON SHIP / 180 RESCUED');
    expect(document.getElementById('km-hud-score').textContent).toBe('1740 PTS');

    // Wave 0 countdown & destroyed transport
    client.updateKobayashiHud({
      state: 'playing',
      matchMode: 'kobayashi_maru',
      sector: {
        kmTransport: {
          id: 'km_transport',
          hullHp: 0,
          maxHullHp: 2400,
          shieldHp: 0,
          maxShieldHp: 800,
          survivorsAboard: 0,
          survivorsTotal: 600,
          destroyed: true,
        },
      },
      kobayashiMaru: {
        wave: 0,
        nextWaveInSec: 14.3,
        hostilesAlive: 0,
        survivorsRescued: 50,
        score: { total: 560 },
        heroes: [{ shipId: 'alpha_1', aboard: 50 }],
      },
    });

    expect(banner.classList.contains('km-transport-lost')).toBe(true);
    expect(document.getElementById('km-hud-wave').textContent).toBe('NEXT WAVE 15S');
    expect(document.getElementById('km-hud-transport').textContent).toBe('LOST');
    expect(document.getElementById('km-hud-survivors').textContent).toBe('0 ABOARD / 50 ON SHIP / 50 RESCUED');
    expect(document.getElementById('km-hud-score').textContent).toBe('560 PTS');
  });

  it('updateBattleOutcomeOverlay displays KM rating, score breakdown, and outcome classes', () => {
    globalThis.document = loadIndexDom();
    const client = createClientStub();
    const overlay = document.getElementById('battle-outcome-overlay');
    const titleEl = document.getElementById('battle-outcome-title');
    const subtitleEl = document.getElementById('battle-outcome-subtitle');

    // Partial rescue with withdrawal -> outcome-victorious
    client.updateBattleOutcomeOverlay({
      state: 'gameover',
      matchMode: 'kobayashi_maru',
      winner: 'alpha',
      sector: { kmTransport: { survivorsTotal: 600 } },
      kobayashiMaru: {
        outcome: 'withdrew',
        rating: 'VALIANT EFFORT',
        survivorsRescued: 360,
        score: { survivors: 3600, time: 600, kills: 1200, total: 5400 },
      },
    });
    expect(overlay.classList.contains('hidden')).toBe(false);
    expect(overlay.classList.contains('outcome-victorious')).toBe(true);
    expect(overlay.classList.contains('outcome-destroyed')).toBe(false);
    expect(titleEl.textContent).toBe('VALIANT EFFORT');
    expect(subtitleEl.textContent).toBe('SCORE 5400 — RESCUED 360/600 (3600 PTS) · SURVIVAL 600 · KILLS 1200');

    // All lost -> outcome-destroyed
    client.updateBattleOutcomeOverlay({
      state: 'gameover',
      matchMode: 'kobayashi_maru',
      winner: 'omega',
      sector: { kmTransport: { survivorsTotal: 600 } },
      kobayashiMaru: {
        outcome: 'lost',
        rating: 'NO SURVIVORS RECOVERED',
        survivorsRescued: 0,
        score: { survivors: 0, time: 300, kills: 400, total: 700 },
      },
    });
    expect(overlay.classList.contains('outcome-destroyed')).toBe(true);
    expect(overlay.classList.contains('outcome-victorious')).toBe(false);
    expect(titleEl.textContent).toBe('NO SURVIVORS RECOVERED');
    expect(subtitleEl.textContent).toBe('SCORE 700 — RESCUED 0/600 (0 PTS) · SURVIVAL 300 · KILLS 400');
  });

  it('SpectatorApp updates KM HUD banner during playing and KM rating/score on gameover', () => {
    globalThis.document = loadSpectateDom();
    const app = Object.create(SpectatorApp.prototype);
    app.initElements();

    const banner = document.getElementById('km-hud-banner');
    app.updateBanners({
      state: 'playing',
      matchMode: 'kobayashi_maru',
      sector: {
        kmTransport: {
          hullHp: 2400,
          maxHullHp: 2400,
          shieldHp: 600,
          maxShieldHp: 800,
          survivorsAboard: 300,
          survivorsTotal: 600,
          destroyed: false,
        },
      },
      kobayashiMaru: {
        wave: 3,
        nextWaveInSec: 25,
        hostilesAlive: 2,
        survivorsRescued: 300,
        score: { total: 4120 },
        heroes: [
          { shipId: 'alpha_1', aboard: 100 },
          { shipId: 'alpha_2', aboard: 50 },
        ],
      },
    });

    expect(banner.classList.contains('hidden')).toBe(false);
    expect(document.getElementById('km-hud-wave').textContent).toBe('WAVE 3');
    expect(document.getElementById('km-hud-transport').textContent).toBe('HULL 100% · SHD 75%');
    expect(document.getElementById('km-hud-survivors').textContent).toBe('300 ABOARD / 150 ON SHIPS / 300 RESCUED');
    expect(document.getElementById('km-hud-score').textContent).toBe('4120 PTS');

    // Replay hides KM banner
    app.updateBanners({
      state: 'gameover',
      replayActive: true,
      matchMode: 'kobayashi_maru',
      kobayashiMaru: { wave: 3 },
    });
    expect(banner.classList.contains('hidden')).toBe(true);

    // Gameover victor overlay shows KM rating + score breakdown
    app.updateVictorOverlay({
      state: 'gameover',
      replayActive: false,
      matchMode: 'kobayashi_maru',
      winner: 'alpha',
      sector: { kmTransport: { survivorsTotal: 600 } },
      kobayashiMaru: {
        outcome: 'withdrew',
        rating: 'LEGENDARY RESCUE',
        survivorsRescued: 600,
        score: { survivors: 6000, time: 900, kills: 1500, total: 8400 },
      },
    });
    expect(app.elVictorOverlay.classList.contains('hidden')).toBe(false);
    expect(app.elVictorTitle.textContent).toBe('LEGENDARY RESCUE');
    expect(app.elVictorSubtitle.textContent).toBe('SCORE 8400 — RESCUED 600/600 (6000 PTS) · SURVIVAL 900 · KILLS 1500');
    expect(app.elVictorBanner.classList.contains('victor-alpha')).toBe(true);
  });
});
