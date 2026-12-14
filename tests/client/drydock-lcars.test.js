/**
 * BROADSIDE HYPERION — Star Trek LCARS Drydock Console Tests
 *
 * Covers:
 * - Pure label helpers (parseOptionLabel, stripLabelColon)
 * - Headless-safe DrydockLcarsController no-ops
 * - Real public/index.html Drydock DOM enhancement, idempotency, accordion drawers & auto-close
 * - Display / Graphics sliding drawer & inline pill strips
 * - Keyboard navigation (Escape, ArrowDown/ArrowUp, ArrowRight/ArrowLeft)
 * - BroadsideClient & SoundSynth.playLcarsChirp integration
 * - Static CSS, SW precache, and zero-emoji checks
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DrydockLcarsController,
  parseOptionLabel,
  stripLabelColon,
} from '../../public/js/drydock-lcars.js';
import { BroadsideClient, SoundSynth } from '../../public/js/main.js';
import { QUALITY_PREFS_KEY } from '../../public/js/quality-manager.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, '../../public');

const EMOJI_REGEX = /\p{Extended_Pictographic}/u;

/**
 * Lightweight, spec-faithful DOM implementation for exercising public/index.html
 * and DrydockLcarsController without external DOM packages.
 */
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
    }

    matches(selector) {
      const parts = selector.trim().split(',').map((p) => p.trim());
      return parts.some((sel) => {
        if (sel.startsWith('#')) return this.id === sel.slice(1);
        if (sel.startsWith('.')) return this._classSet.has(sel.slice(1));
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
        // Closing tag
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

function loadRealLobbyIntoDom() {
  const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
  const start = html.indexOf('<div id="lobby-overlay"');
  const end = html.indexOf('<!-- SCRIPT ENTRYPOINT -->');
  const lobbyMarkup = html.slice(start, end);

  const { doc, parseHtmlInto } = createMiniDom();
  const bodyMatch = html.match(/<body\s+class="([^"]*)"/);
  if (bodyMatch) doc.body.className = bodyMatch[1];
  parseHtmlInto(lobbyMarkup, doc.body);
  return doc;
}

const savedGlobals = {};
function installDomGlobals(doc) {
  for (const key of ['window', 'document']) {
    if (!(key in savedGlobals)) savedGlobals[key] = globalThis[key];
  }
  globalThis.document = doc;
  globalThis.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    location: { protocol: 'http:', host: 'localhost:3000', search: '' },
    matchMedia: () => ({ matches: false }),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const key of Object.keys(savedGlobals)) {
    if (savedGlobals[key] === undefined) delete globalThis[key];
    else globalThis[key] = savedGlobals[key];
    delete savedGlobals[key];
  }
});

describe('Star Trek LCARS Drydock Console', () => {
  it('parses parenthesized option labels and strips label colons', () => {
    expect(parseOptionLabel('NEBULON-B (FRIGATE / 1200 HP)')).toEqual({
      main: 'NEBULON-B',
      meta: 'FRIGATE / 1200 HP',
    });
    expect(parseOptionLabel('AUTO')).toEqual({ main: 'AUTO', meta: '' });
    expect(parseOptionLabel('  REACTION WHEEL (INTERNAL TORQUE)  ')).toEqual({
      main: 'REACTION WHEEL',
      meta: 'INTERNAL TORQUE',
    });
    expect(stripLabelColon('GUNNERY MODULE:')).toBe('GUNNERY MODULE');
    expect(stripLabelColon('  HELM PIPS: ')).toBe('HELM PIPS');
  });

  it('no-ops cleanly in headless environments without document or createElement', () => {
    for (const key of ['window', 'document']) {
      if (!(key in savedGlobals)) savedGlobals[key] = globalThis[key];
    }
    delete globalThis.document;
    const ctrl1 = new DrydockLcarsController();
    expect(ctrl1.init()).toBe(false);

    globalThis.document = { getElementById: () => null };
    const ctrl2 = new DrydockLcarsController();
    expect(ctrl2.init()).toBe(false);
    ctrl2.syncAll();
    ctrl2.closeAll();
    ctrl2.destroy();
  });

  it('enhances all 12 outfitting rows (8 legacy + 4 Screen 3 ship-outfit) from real public/index.html and is idempotent on re-init', () => {
    const doc = loadRealLobbyIntoDom();
    installDomGlobals(doc);

    const ctrl = new DrydockLcarsController({ autoCloseDelayMs: 0 });
    expect(ctrl.init()).toBe(true);
    expect(ctrl.drawers.size).toBe(12);
    expect(ctrl.graphicsStrips.size).toBe(3);

    // Re-init does not duplicate drawers
    expect(ctrl.init()).toBe(false);
    expect(doc.querySelectorAll('.lcars-pill-drawer')).toHaveLength(12);
    expect(doc.querySelectorAll('.lcars-strip-row')).toHaveLength(3);

    // Screen 3 .ship-outfit-row drawers are enhanced with group 'ship'
    const shipHullDrawer = ctrl.drawers.get('ship-hull-select');
    expect(shipHullDrawer).toBeTruthy();
    expect(shipHullDrawer.group).toBe('ship');
    expect(shipHullDrawer.mainEl.textContent).toBe('NEBULON-B');
    expect(shipHullDrawer.metaEl.textContent).toBe('FRIGATE / 1200 HP');
    expect(ctrl.drawers.get('ship-mod-helm')?.group).toBe('ship');
    expect(ctrl.drawers.get('ship-mod-weapons')?.group).toBe('ship');
    expect(ctrl.drawers.get('ship-mod-engineer')?.group).toBe('ship');

    // Native selects and labels are visually hidden via accessible class, not removed
    const alphaHull = doc.getElementById('alpha-hull-select');
    expect(alphaHull.classList.contains('lcars-native-select')).toBe(true);
    expect(alphaHull.getAttribute('aria-hidden')).toBe('true');
    expect(alphaHull.getAttribute('tabindex')).toBe('-1');

    const drawer = ctrl.drawers.get('alpha-hull-select');
    expect(drawer.mainEl.textContent).toBe('NEBULON-B');
    expect(drawer.metaEl.textContent).toBe('FRIGATE / 1200 HP');
    expect(drawer.optionButtons.map((b) => b.style.getPropertyValue('--lcars-opt-idx'))).toEqual(['0', '1', '2', '3', '4']);
    expect(drawer.optionButtons[1].classList.contains('is-selected')).toBe(true);
    expect(drawer.optionButtons[1].getAttribute('aria-selected')).toBe('true');

    // Zero-height clip wrappers exist on both outfitting drawers and #lcars-graphics-tray
    expect(drawer.tray.querySelector('.lcars-drawer-clip')).toBeTruthy();
    expect(doc.getElementById('lcars-graphics-tray').querySelector('.lcars-drawer-clip')).toBeTruthy();

    ctrl.destroy();
  });

  it('integrates remaining top-bar controls cleanly into #lobby-overlay without hull or shield integrity', () => {
    const doc = loadRealLobbyIntoDom();
    expect(doc.body.classList.contains('drydock-open')).toBe(true);

    const lobby = doc.getElementById('lobby-overlay');
    expect(lobby.querySelector('#lobby-title').textContent).toBe('BROADSIDE HYPERION');
    expect(lobby.querySelector('#lcars-ship-badge').textContent).toBe('UNS HYPERION (FRIGATE)');

    expect(lobby.querySelector('.lcars-station-nav')).toBeNull();
    expect(lobby.querySelectorAll('.lcars-station-pill')).toHaveLength(0);

    const spectateLink = lobby.querySelector('#lcars-link-spectate');
    expect(spectateLink).toBeTruthy();
    expect(spectateLink.getAttribute('href')).toBe('/spectate');
    expect(lobby.querySelector('#btn-install-app')).toBeTruthy();
    expect(lobby.querySelector('#btn-close-lobby')).toBeTruthy();

    // Hull integrity & shield summary must NOT be duplicated inside #lobby-overlay
    expect(lobby.querySelector('.hull-meter-block')).toBeNull();
    expect(lobby.querySelector('#hud-hull-text')).toBeNull();
    expect(lobby.querySelector('#hud-hull-bar')).toBeNull();
    expect(lobby.querySelector('#hud-shields-summary')).toBeNull();
  });

  it('slides drawers open/closed with accordion behavior within the same team and independent across teams', () => {
    const doc = loadRealLobbyIntoDom();
    installDomGlobals(doc);

    const sounds = [];
    const ctrl = new DrydockLcarsController({ onSound: (s) => sounds.push(s), autoCloseDelayMs: 120 });
    ctrl.init();

    const alphaHull = ctrl.drawers.get('alpha-hull-select');
    const alphaHelm = ctrl.drawers.get('alpha-mod-helm');
    const omegaHull = ctrl.drawers.get('omega-hull-select');

    // Open Alpha Hull
    alphaHull.trigger.click();
    expect(alphaHull.open).toBe(true);
    expect(alphaHull.el.dataset.open).toBe('true');
    expect(alphaHull.trigger.getAttribute('aria-expanded')).toBe('true');
    expect(alphaHull.tray.getAttribute('aria-hidden')).toBe('false');
    expect(sounds).toEqual(['open']);

    // Open Omega Hull -> Alpha Hull stays open (different group)
    omegaHull.trigger.click();
    expect(alphaHull.open).toBe(true);
    expect(omegaHull.open).toBe(true);
    expect(sounds).toEqual(['open', 'open']);

    // Open Alpha Helm -> Alpha Hull closes silently (accordion within same group), Omega Hull stays open
    alphaHelm.trigger.click();
    expect(alphaHull.open).toBe(false);
    expect(alphaHelm.open).toBe(true);
    expect(omegaHull.open).toBe(true);
    expect(sounds).toEqual(['open', 'open', 'open']);

    // Click Alpha Helm trigger again -> closes with 'close' chirp
    alphaHelm.trigger.click();
    expect(alphaHelm.open).toBe(false);
    expect(alphaHelm.trigger.getAttribute('aria-expanded')).toBe('false');
    expect(alphaHelm.tray.getAttribute('aria-hidden')).toBe('true');
    expect(sounds).toEqual(['open', 'open', 'open', 'close']);

    ctrl.destroy();
  });

  it('selecting an option pill updates native <select>, dispatches change, flashes trigger, and auto-closes', () => {
    vi.useFakeTimers();
    const doc = loadRealLobbyIntoDom();
    installDomGlobals(doc);

    const sounds = [];
    const ctrl = new DrydockLcarsController({ onSound: (s) => sounds.push(s), autoCloseDelayMs: 120 });
    ctrl.init();

    const alphaHullSelect = doc.getElementById('alpha-hull-select');
    let changeCount = 0;
    alphaHullSelect.addEventListener('change', () => { changeCount += 1; });

    const drawer = ctrl.drawers.get('alpha-hull-select');
    drawer.trigger.click();
    expect(drawer.open).toBe(true);

    // Click Dreadnought option pill (index 2)
    drawer.optionButtons[2].click();

    expect(alphaHullSelect.value).toBe('dreadnought');
    expect(changeCount).toBe(1);
    expect(drawer.mainEl.textContent).toBe('YAMATO');
    expect(drawer.metaEl.textContent).toBe('DREADNOUGHT / 2400 HP');
    expect(drawer.optionButtons[2].classList.contains('is-selected')).toBe(true);
    expect(drawer.optionButtons[2].getAttribute('aria-selected')).toBe('true');
    expect(drawer.optionButtons[1].classList.contains('is-selected')).toBe(false);
    expect(drawer.trigger.classList.contains('lcars-flash')).toBe(true);
    expect(sounds).toEqual(['open', 'select']);

    // Still open immediately, closes smoothly after 120ms, flash clears by 280ms
    expect(drawer.open).toBe(true);
    vi.advanceTimersByTime(120);
    expect(drawer.open).toBe(false);
    vi.advanceTimersByTime(200);
    expect(drawer.trigger.classList.contains('lcars-flash')).toBe(false);

    ctrl.destroy();
  });

  it('syncSelect updates labels from external <select> mutations without closing an open drawer and dirty-checks', () => {
    const doc = loadRealLobbyIntoDom();
    installDomGlobals(doc);

    const ctrl = new DrydockLcarsController({ autoCloseDelayMs: 0 });
    ctrl.init();

    const omegaWeaponsSelect = doc.getElementById('omega-mod-weapons');
    const drawer = ctrl.drawers.get('omega-mod-weapons');
    drawer.trigger.click();
    expect(drawer.open).toBe(true);

    // Unchanged value returns false (dirty check)
    expect(ctrl.syncSelect('omega-mod-weapons')).toBe(false);

    // Simulate snapshot update changing native select value
    omegaWeaponsSelect.value = 'swarm_missiles';
    expect(ctrl.syncSelect('omega-mod-weapons')).toBe(true);
    expect(drawer.mainEl.textContent).toBe('SWARM MISSILES');
    expect(drawer.metaEl.textContent).toBe('16 MISSILES');
    expect(drawer.open).toBe(true);

    ctrl.destroy();
  });

  it('operates the Display / Graphics sliding drawer and inline pill strips', () => {
    const doc = loadRealLobbyIntoDom();
    installDomGlobals(doc);

    const sounds = [];
    const ctrl = new DrydockLcarsController({ onSound: (s) => sounds.push(s) });
    ctrl.init();

    const gfxContainer = doc.getElementById('graphics-settings');
    const gfxTrigger = doc.getElementById('btn-toggle-graphics-drawer');
    const gfxTray = doc.getElementById('lcars-graphics-tray');
    const gfxSelect = doc.getElementById('quality-graphics-select');

    let gfxChanged = 0;
    gfxSelect.addEventListener('change', () => { gfxChanged += 1; });

    expect(gfxContainer.dataset.open).toBe('false');
    gfxTrigger.click();
    expect(gfxContainer.dataset.open).toBe('true');
    expect(gfxTrigger.getAttribute('aria-expanded')).toBe('true');
    expect(gfxTray.getAttribute('aria-hidden')).toBe('false');

    const gfxStrip = ctrl.graphicsStrips.get('quality-graphics-select');
    const lowPill = gfxStrip.optionButtons.find((b) => b.dataset.value === 'low');
    lowPill.click();

    expect(gfxSelect.value).toBe('low');
    expect(gfxChanged).toBe(1);
    expect(lowPill.classList.contains('is-selected')).toBe(true);
    expect(lowPill.getAttribute('aria-checked')).toBe('true');
    expect(sounds).toEqual(['open', 'select']);

    gfxTrigger.click();
    expect(gfxContainer.dataset.open).toBe('false');
    expect(sounds).toEqual(['open', 'select', 'close']);

    ctrl.destroy();
  });

  it('supports keyboard ArrowDown/ArrowUp cycling, Escape closing, and closeAll()', () => {
    const doc = loadRealLobbyIntoDom();
    installDomGlobals(doc);

    const ctrl = new DrydockLcarsController({ autoCloseDelayMs: 0 });
    ctrl.init();

    const drawer = ctrl.drawers.get('alpha-hull-select');
    drawer.trigger.click();
    drawer.trigger.focus();

    // ArrowDown moves focus through option pills
    drawer.el.dispatchEvent({ type: 'keydown', key: 'ArrowDown', bubbles: true });
    expect(doc.activeElement).toBe(drawer.optionButtons[0]);
    drawer.el.dispatchEvent({ type: 'keydown', key: 'ArrowDown', bubbles: true });
    expect(doc.activeElement).toBe(drawer.optionButtons[1]);
    drawer.el.dispatchEvent({ type: 'keydown', key: 'ArrowUp', bubbles: true });
    expect(doc.activeElement).toBe(drawer.optionButtons[0]);

    // Escape closes active drawer and returns focus to trigger
    let escapedPastDrawer = false;
    doc.addEventListener('keydown', () => { escapedPastDrawer = true; });
    drawer.el.dispatchEvent({ type: 'keydown', key: 'Escape', bubbles: true });
    expect(drawer.open).toBe(false);
    expect(doc.activeElement).toBe(drawer.trigger);
    expect(escapedPastDrawer).toBe(false);

    // Document-level Escape closes graphics drawer and outfitting drawers
    ctrl.openDrawer('omega-hull-select');
    ctrl.setGraphicsDrawerOpen(true, { silent: true });
    doc.dispatchEvent({ type: 'keydown', key: 'Escape', stopPropagation: () => {} });
    expect(ctrl.drawers.get('omega-hull-select').open).toBe(false);
    expect(ctrl.graphicsDrawer.open).toBe(false);

    // closeAll() closes everything cleanly
    ctrl.openDrawer('alpha-mod-engineer');
    ctrl.setGraphicsDrawerOpen(true, { silent: true });
    ctrl.closeAll({ silent: true });
    expect(ctrl.drawers.get('alpha-mod-engineer').open).toBe(false);
    expect(ctrl.graphicsDrawer.open).toBe(false);

    ctrl.destroy();
  });

  it('integrates with BroadsideClient (loadout sync, quality prefs, closeLobby retraction) and SoundSynth.playLcarsChirp', () => {
    const doc = loadRealLobbyIntoDom();
    installDomGlobals(doc);

    const store = {};
    const storage = {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
    };

    const client = new BroadsideClient({
      autoConnect: false,
      bindDOM: false,
      autoStartLoop: false,
      qualityStorage: storage,
      isTablet: false,
    });
    const sent = [];
    client.send = (m) => sent.push(m);
    client.bindUI();

    expect(client.drydockLcars).toBeTruthy();
    expect(client.drydockLcars.drawers.size).toBe(12);

    // 1. Clicking an LCARS outfitting option pill sends drydock_loadout
    const alphaHullDrawer = client.drydockLcars.drawers.get('alpha-hull-select');
    alphaHullDrawer.trigger.click();
    alphaHullDrawer.optionButtons[2].click(); // dreadnought
    expect(sent.at(-1)).toEqual({
      type: 'drydock_loadout',
      team: 'alpha',
      hullClass: 'dreadnought',
      modules: {
        helm: 'overdrive_rcs',
        weapons: 'heavy_torpedoes',
        engineer: 'standard_drones',
      },
    });

    // 2. Clicking a graphics LCARS pill updates quality prefs & readout
    const gfxStrip = client.drydockLcars.graphicsStrips.get('quality-graphics-select');
    gfxStrip.optionButtons.find((b) => b.dataset.value === 'medium').click();
    expect(client.quality.prefs.graphics).toBe('medium');
    expect(JSON.parse(store[QUALITY_PREFS_KEY]).graphics).toBe('medium');
    expect(doc.getElementById('quality-active-readout').textContent).toBe('ACTIVE: MEDIUM');

    // 3. Server snapshot updates LCARS trigger text via updateLobbyUI
    client.updateLobbyUI({
      state: 'lobby',
      aiEnabled: true,
      players: [],
      drydock: {
        alpha: {
          hullClass: 'corvette',
          modules: { helm: 'reaction_wheel', weapons: 'emp_torpedoes', engineer: 'turbo_drones' },
        },
        omega: {
          hullClass: 'dreadnought',
          modules: { helm: 'reinforced_prow', weapons: 'swarm_missiles', engineer: 'capacitor_batteries' },
        },
      },
    });
    expect(client.drydockLcars.drawers.get('alpha-hull-select').mainEl.textContent).toBe('ROCINANTE');
    expect(client.drydockLcars.drawers.get('omega-hull-select').mainEl.textContent).toBe('YAMATO');
    expect(doc.getElementById('lcars-ship-badge').textContent).toBe('UNS HYPERION (CORVETTE)');

    // 3a. Deployed player on Screen 3 syncs #ship-* LCARS drawers from snapshot.drydock[me.shipId]
    client.playerId = 'p1';
    client.updateLobbyUI({
      state: 'lobby',
      drydockStage: 'fleet_staging',
      matchMode: '1v1',
      shipOrder: ['alpha', 'omega'],
      aiEnabled: true,
      players: [{ id: 'p1', name: 'Commander', shipId: 'omega', team: 'omega', station: null, isSpectator: false }],
      drydock: {
        alpha: {
          hullClass: 'corvette',
          modules: { helm: 'reaction_wheel', weapons: 'emp_torpedoes', engineer: 'turbo_drones' },
        },
        omega: {
          hullClass: 'dreadnought',
          modules: { helm: 'reinforced_prow', weapons: 'swarm_missiles', engineer: 'capacitor_batteries' },
        },
      },
    });
    expect(client.drydockLcars.drawers.get('ship-hull-select').mainEl.textContent).toBe('YAMATO');
    expect(client.drydockLcars.drawers.get('ship-mod-helm').mainEl.textContent).toBe('REINFORCED PROW');
    expect(client.drydockLcars.drawers.get('ship-mod-weapons').mainEl.textContent).toBe('SWARM MISSILES');
    expect(client.drydockLcars.drawers.get('ship-mod-engineer').mainEl.textContent).toBe('CAPACITOR BATTERIES');

    // Selecting Screen 3 LCARS option pill sends drydock_loadout for deployed shipId
    const shipHullDrawer = client.drydockLcars.drawers.get('ship-hull-select');
    shipHullDrawer.trigger.click();
    shipHullDrawer.optionButtons[3].click(); // battlestar
    expect(sent.at(-1)).toMatchObject({
      type: 'drydock_loadout',
      team: 'omega',
      shipId: 'omega',
      hullClass: 'battlestar',
    });

    // 3b. updateTopHUD syncs #lcars-ship-badge alongside team switch
    client.team = 'omega';
    client.updateTopHUD({ hullClass: 'dreadnought', hullHp: 2400, maxHullHp: 2400 });
    const shipBadge = doc.getElementById('lcars-ship-badge');
    expect(shipBadge.textContent).toBe('KRS VANGUARD (DREADNOUGHT)');
    expect(shipBadge.classList.contains('lcars-ship-omega')).toBe(true);

    // 3c. Station slot buttons request station, show .btn-pending, clear on station_assigned, and toggle body.drydock-open
    client.team = 'alpha';
    client.playerId = 'p1';
    const weaponsSlot = doc.querySelectorAll('.btn-station-slot').find(
      (b) => b.dataset.team === 'alpha' && b.dataset.station === 'weapons'
    );
    weaponsSlot.click();
    expect(sent.at(-1)).toMatchObject({ type: 'join_station', team: 'alpha', station: 'weapons', name: 'Commander' });
    expect(weaponsSlot.classList.contains('btn-pending')).toBe(true);

    client.handleMessage({ type: 'station_assigned', team: 'alpha', station: 'weapons' });
    expect(weaponsSlot.classList.contains('btn-pending')).toBe(false);
    expect(doc.body.classList.contains('drydock-open')).toBe(false);

    client.openLobby();
    expect(doc.body.classList.contains('drydock-open')).toBe(true);

    // 4. closeLobby retracts any open LCARS drawers and removes body.drydock-open
    client.drydockLcars.openDrawer('omega-mod-weapons');
    client.drydockLcars.setGraphicsDrawerOpen(true, { silent: true });
    client.closeLobby({ force: true });
    expect(client.drydockLcars.drawers.get('omega-mod-weapons').open).toBe(false);
    expect(client.drydockLcars.graphicsDrawer.open).toBe(false);
    expect(doc.body.classList.contains('drydock-open')).toBe(false);

    // 5. SoundSynth.playLcarsChirp plays all 3 variants and respects muted
    const synth = new SoundSynth();
    const oscStarts = [];
    synth.ctx = {
      currentTime: 0,
      destination: {},
      createOscillator: () => ({
        type: 'sine',
        frequency: { setValueAtTime: vi.fn() },
        connect: vi.fn(),
        start: (t) => oscStarts.push(t),
        stop: vi.fn(),
      }),
      createGain: () => ({
        gain: {
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
      }),
    };
    expect(synth.playLcarsChirp('open')).toBe(true);
    expect(synth.playLcarsChirp('close')).toBe(true);
    expect(synth.playLcarsChirp('select')).toBe(true);
    expect(oscStarts).toHaveLength(3);

    synth.muted = true;
    expect(synth.playLcarsChirp('select')).toBe(false);

    client.destroy();
  });

  it('passes static LCARS CSS, Service Worker precache, and zero-emoji audits', () => {
    const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(publicDir, 'css/style.css'), 'utf8');
    const js = fs.readFileSync(path.join(publicDir, 'js/drydock-lcars.js'), 'utf8');
    const sw = fs.readFileSync(path.join(publicDir, 'sw.js'), 'utf8');

    for (const content of [html, css, js, sw]) {
      expect(EMOJI_REGEX.test(content)).toBe(false);
    }

    expect(html).toMatch(/<body\s+class="theme-dark drydock-open">/);
    expect(html).toContain('class="modal-window glass-card lcars-window"');
    expect(html).toContain('id="lcars-ship-badge"');
    expect(html).toContain('id="lcars-link-spectate"');
    expect(html).toContain('id="btn-toggle-graphics-drawer"');
    expect(html).toContain('id="lcars-graphics-tray"');

    expect(css).toMatch(/#lobby-overlay\.modal-overlay\s*\{[\s\S]*?top:\s*0;[\s\S]*?background:\s*#000000;/);
    expect(css).toContain('body.drydock-open #top-hud-bar');
    expect(css).toContain('.modal-window.lcars-window');
    expect(css).toContain('.lcars-elbow-top');
    expect(css).toContain('.lcars-elbow-bottom');
    expect(css).toContain('.lcars-drawer-clip');
    expect(css).toContain('.lcars-drawer-tray');
    expect(css).toContain('scrollbar-gutter: stable;');
    expect(css).toContain('grid-template-rows: 0fr');
    expect(css).toContain('grid-template-rows: 1fr');
    expect(css).toContain('grid-template-rows 340ms cubic-bezier(0.32, 0.72, 0, 1)');
    expect(css).toContain('translateX(-28px)');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toContain('.lcars-option-pill');

    expect(sw).toContain("const CACHE_VERSION = 'broadside-hyperion-v1';");
    expect(sw).toContain("'/js/drydock-lcars.js'");
  });

  it('supports alert, deploy, and launch variants in SoundSynth.playLcarsChirp and guards muted/null ctx', () => {
    const synth = new SoundSynth();
    const freqCalls = [];
    const stops = [];
    synth.ctx = {
      currentTime: 10,
      destination: {},
      createOscillator: () => ({
        type: 'sine',
        frequency: { setValueAtTime: (f, t) => freqCalls.push([f, Number(t.toFixed(4))]) },
        connect: vi.fn(),
        start: vi.fn(),
        stop: (t) => stops.push(Number(t.toFixed(4))),
      }),
      createGain: () => ({
        gain: {
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
      }),
    };

    expect(synth.playLcarsChirp('alert')).toBe(true);
    expect(freqCalls.slice(0, 2).map(([f]) => f)).toEqual([980, 740]);
    expect(stops[0]).toBeCloseTo(10.09, 3);

    freqCalls.length = 0;
    stops.length = 0;
    expect(synth.playLcarsChirp('deploy')).toBe(true);
    expect(freqCalls.slice(0, 2).map(([f]) => f)).toEqual([1180, 1560]);
    expect(stops[0]).toBeCloseTo(10.08, 3);

    freqCalls.length = 0;
    stops.length = 0;
    expect(synth.playLcarsChirp('launch')).toBe(true);
    expect(freqCalls.map(([f]) => f)).toEqual([1040, 1320, 1760]);
    expect(stops[0]).toBeCloseTo(10.12, 3);

    synth.muted = true;
    expect(synth.playLcarsChirp('launch')).toBe(false);

    synth.muted = false;
    synth.ctx = null;
    synth.initContext = () => null;
    expect(synth.playLcarsChirp('alert')).toBe(false);
  });

  it('includes Starfleet LCARS Drydock Polish Slice 1 telemetry, diagrams, and interactive stage buttons while preserving row counts', () => {
    const doc = loadRealLobbyIntoDom();
    const lobby = doc.getElementById('lobby-overlay');

    expect(lobby.querySelectorAll('.drydock-row')).toHaveLength(8);
    expect(lobby.querySelectorAll('.ship-outfit-row')).toHaveLength(5);
    expect(lobby.querySelector('#ship-name-input')).toBeTruthy();
    expect(lobby.querySelectorAll('.lcars-graphics-row')).toHaveLength(3);

    expect(lobby.querySelector('#lcars-ops-telemetry')?.textContent).toBe('STARDATE 47810.4 // OPS READY');
    expect(lobby.querySelector('.lcars-header-bars')).toBeTruthy();

    const callsignGroup = lobby.querySelector('.callsign-bar')?.querySelector('.lcars-callsign-group');
    expect(callsignGroup?.querySelector('.lcars-commbadge-pip')).toBeTruthy();
    expect(callsignGroup?.querySelector('.lcars-id-code')?.textContent).toBe('ID-01');

    const stageNav = lobby.querySelector('#drydock-stage-nav');
    const stageSteps = stageNav?.querySelectorAll('.drydock-stage-step') || [];
    expect(stageSteps).toHaveLength(3);
    expect(stageSteps.every((el) => el.tagName === 'BUTTON' && el.getAttribute('type') === 'button')).toBe(true);
    expect(stageSteps.map((el) => el.getAttribute('data-stage'))).toEqual(['mode', 'fleet', 'ship']);

    for (const modeId of ['btn-mode-teams', 'btn-mode-ffa', 'btn-mode-kobayashi']) {
      const card = lobby.querySelector(`#${modeId}`);
      const svg = card.querySelector('.drydock-mode-diagram');
      expect(svg?.tagName).toBe('SVG');
      expect(svg?.getAttribute('viewBox')).toBe('0 0 180 64');
      expect(card.querySelector('.drydock-mode-rules')).toBeTruthy();
    }

    const backConfirm = lobby.querySelector('#drydock-back-confirm');
    expect(backConfirm?.querySelector('.lcars-alert-code')?.textContent).toBe('COND-2 // ALERT');
    const unassigned = lobby.querySelector('#drydock-unassigned-players');
    expect(unassigned?.querySelector('.lcars-id-code')?.textContent).toBe('STBY-02');
    expect(unassigned?.querySelector('.unassigned-label')?.textContent).toBe('STANDBY PERSONNEL MANIFEST');
    expect(lobby.querySelector('#drydock-unassigned-list')?.querySelector('.unassigned-empty')).toBeTruthy();

    expect(lobby.querySelector('#deployed-ship-registry')?.textContent).toBe('NCC-1701');
    expect(lobby.querySelector('#ship-header-crew-pips')).toBeTruthy();
    expect(lobby.querySelector('#btn-ship-info')?.textContent).toBe('VESSEL SPECS / MSD');
    expect(lobby.querySelector('#btn-change-ship')?.textContent).toBe('CHANGE VESSEL');

    const stationSlots = lobby.querySelector('#ship-station-slots')?.querySelectorAll('.btn-ship-station-slot') || [];
    expect(stationSlots).toHaveLength(3);
    expect(stationSlots.map((s) => s.querySelector('.slot-subrole')?.textContent)).toEqual([
      'FLIGHT & VECTORING',
      'TACTICAL & ORDNANCE',
      'POWER & DAMAGE CTRL',
    ]);
    expect(stationSlots.every((s) => s.querySelector('.slot-action-tag')?.textContent === 'OPEN')).toBe(true);

    expect(lobby.querySelector('#ship-live-telemetry')).toBeTruthy();
    expect(lobby.querySelector('#telemetry-hull-val')).toBeTruthy();
    expect(lobby.querySelector('#telemetry-shields-val')).toBeTruthy();
    expect(lobby.querySelector('#telemetry-propulsion-val')).toBeTruthy();
    expect(lobby.querySelector('#telemetry-armament-val')).toBeTruthy();
  });
});
