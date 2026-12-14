/**
 * BROADSIDE HYPERION — Drydock Ship Info & 3D Model Inspector (MSD) Tests
 *
 * Covers:
 * - Headless-safe DrydockShipInfoController.init() & idempotency
 * - Real public/index.html MSD panel integration via #btn-ship-info, #btn-inspect-alpha, #btn-inspect-omega
 * - Hull & team switching, category filtering, 3D camera presets & visual toggles, LCARS chirps
 * - Exact spec content for Rocinante, Nebulon-B, and Yamato + equipped Drydock module effects
 * - Escape key handling without bubbling past #lcars-ship-info-panel
 * - BroadsideClient lifecycle integration (open/closeLobby, updateLobbyUI, destroy)
 * - Static CSS, Service Worker precache, and zero-emoji audits
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DrydockShipInfoController } from '../../public/js/drydock-ship-info.js';
import { getShipSpec } from '../../public/js/ship-specs.js';
import { BroadsideClient } from '../../public/js/main.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, '../../public');

const EMOJI_REGEX = /\p{Extended_Pictographic}/u;

/**
 * Lightweight spec-faithful DOM implementation matching drydock-lcars.test.js.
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
        width: '',
        touchAction: '',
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
      let immediateStopped = false;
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
        stopImmediatePropagation: () => {
          immediateStopped = true;
          stopped = true;
          raw.stopImmediatePropagation?.();
        },
      };

      let cur = this;
      while (cur) {
        ev.currentTarget = cur;
        const list = cur.listeners.get(ev.type) || [];
        for (const fn of [...list]) {
          fn(ev);
          if (immediateStopped) break;
        }
        if (stopped || ev.bubbles === false) break;
        cur = cur.parentNode;
      }

      if (!stopped && ev.bubbles !== false) {
        for (const fn of [...(docListeners.get(ev.type) || [])]) {
          fn(ev);
          if (immediateStopped) break;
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
  vi.restoreAllMocks();
  for (const key of Object.keys(savedGlobals)) {
    if (savedGlobals[key] === undefined) delete globalThis[key];
    else globalThis[key] = savedGlobals[key];
    delete savedGlobals[key];
  }
});

describe('Drydock Ship Info & 3D Model Inspector (MSD)', () => {
  it('init() is headless-safe without DOM or createElement and idempotent on real index.html', () => {
    for (const key of ['window', 'document']) {
      if (!(key in savedGlobals)) savedGlobals[key] = globalThis[key];
    }
    delete globalThis.document;

    const headlessCtrl = new DrydockShipInfoController();
    expect(headlessCtrl.init()).toBe(false);
    expect(headlessCtrl.open()).toBe(false);
    headlessCtrl.close();
    headlessCtrl.destroy();

    globalThis.document = { getElementById: () => null };
    const bareCtrl = new DrydockShipInfoController();
    expect(bareCtrl.init()).toBe(false);

    const doc = loadRealLobbyIntoDom();
    installDomGlobals(doc);
    const ctrl = new DrydockShipInfoController();
    expect(ctrl.init()).toBe(true);
    expect(ctrl.init()).toBe(false);
    ctrl.destroy();
  });

  it('populates MSD spec blocks & stat bars accurately for Rocinante, Nebulon-B, and Yamato', () => {
    const doc = loadRealLobbyIntoDom();
    installDomGlobals(doc);

    const sounds = [];
    const openStates = [];
    const viewerStub = {
      open: vi.fn(),
      close: vi.fn(),
      setModel: vi.fn(),
      setPresetView: vi.fn(() => true),
      setAutoRotate: vi.fn(),
      setShowShields: vi.fn(),
      setShowDrives: vi.fn(),
      destroy: vi.fn(),
    };

    const ctrl = new DrydockShipInfoController({
      onSound: (k) => sounds.push(k),
      onOpenChange: (isOpen) => openStates.push(isOpen),
      getTeamLoadout: (team) => (
        team === 'omega'
          ? {
              hullClass: 'dreadnought',
              modules: {
                helm: 'reinforced_prow',
                weapons: 'emp_torpedoes',
                engineer: 'capacitor_batteries',
              },
            }
          : {
              hullClass: 'frigate',
              modules: {
                helm: 'overdrive_rcs',
                weapons: 'heavy_torpedoes',
                engineer: 'standard_drones',
              },
            }
      ),
      viewerFactory: () => viewerStub,
    });

    expect(ctrl.init()).toBe(true);
    expect(ctrl.isOpen()).toBe(false);

    // Open for Alpha (Nebulon-B)
    ctrl.open({ team: 'alpha', sourceTeam: 'alpha' });
    expect(ctrl.isOpen()).toBe(true);
    expect(openStates.at(-1)).toBe(true);
    expect(sounds.at(-1)).toBe('open');

    const lcarsWin = doc.querySelector('.lcars-window');
    const panel = doc.getElementById('lcars-ship-info-panel');
    const panelTag = doc.getElementById('lcars-panel-tag');
    const btnShipInfo = doc.getElementById('btn-ship-info');

    expect(lcarsWin.dataset.lcarsView).toBe('ship-info');
    expect(panel.classList.contains('hidden')).toBe(false);
    expect(panelTag.textContent).toBe('STARSHIP TECHNICAL DATABASE // MSD-47');
    expect(btnShipInfo.textContent).toBe('RETURN TO DRYDOCK');
    expect(btnShipInfo.classList.contains('active')).toBe(true);
    expect(viewerStub.open).toHaveBeenCalledWith('frigate', 'alpha');
    expect(viewerStub.setAutoRotate).toHaveBeenCalledWith(true);
    expect(viewerStub.setShowShields).toHaveBeenCalledWith(false);
    expect(viewerStub.setShowDrives).toHaveBeenCalledWith(false);

    // Nebulon-B details
    expect(doc.getElementById('msd-loadout-context').textContent).toBe('ALPHA OUTFIT');
    expect(doc.getElementById('msd-viewport-class-tag').textContent).toContain('NEBULON-B');
    expect(doc.getElementById('msd-stat-bars').querySelectorAll('.lcars-msd-bar-row')).toHaveLength(6);

    const dossier = doc.getElementById('msd-dossier-body');
    expect(dossier.textContent).toContain('4x TURRETS');
    expect(dossier.textContent).toContain('FORE 300');
    expect(dossier.textContent).toContain('14x10 [140 tiles]');
    expect(dossier.textContent).toContain('56,700 N');

    // Switch to Rocinante (Corvette)
    ctrl.setHull('corvette');
    expect(sounds.at(-1)).toBe('select');
    expect(viewerStub.setModel).toHaveBeenCalledWith('corvette', 'alpha');
    expect(doc.getElementById('msd-loadout-context').textContent).toBe('BASELINE HULL');
    expect(doc.getElementById('msd-viewport-class-tag').textContent).toContain('ROCINANTE');
    expect(dossier.textContent).toContain('NONE — UNEQUIPPED');
    expect(dossier.textContent).toContain('6x ARTICULATED PDC');

    // Switch to Omega (Yamato with EMP Torpedoes + Capacitor Batteries)
    ctrl.open({ team: 'omega', sourceTeam: 'omega' });
    expect(viewerStub.open).toHaveBeenLastCalledWith('dreadnought', 'omega');
    expect(doc.getElementById('msd-loadout-context').textContent).toBe('OMEGA OUTFIT');
    expect(doc.getElementById('msd-viewport-class-tag').textContent).toContain('YAMATO');
    expect(dossier.textContent).toContain('WAVE MOTION GUN');
    expect(dossier.textContent).toContain('Dual 21x11 [223 active tiles, 3 bridges]');
    expect(dossier.textContent).toContain('EMP TORPEDOES');
    expect(dossier.textContent).toContain('CAPACITOR BATTERIES');

    // Switch livery only
    ctrl.setTeam('alpha');
    expect(viewerStub.setModel).toHaveBeenLastCalledWith('dreadnought', 'alpha');
    expect(sounds.at(-1)).toBe('select');

    // Category filtering
    const blocks = dossier.querySelectorAll('.lcars-msd-block');
    expect(blocks).toHaveLength(6);

    ctrl.setCategory('armament');
    expect(blocks.filter((b) => !b.classList.contains('hidden'))).toHaveLength(1);
    expect(blocks.find((b) => !b.classList.contains('hidden')).dataset.msdBlockCat).toBe('armament');

    ctrl.setCategory('hull');
    expect(blocks.filter((b) => !b.classList.contains('hidden'))).toHaveLength(2);

    ctrl.setCategory('propulsion');
    expect(blocks.filter((b) => !b.classList.contains('hidden'))).toHaveLength(1);

    ctrl.setCategory('engineering');
    expect(blocks.filter((b) => !b.classList.contains('hidden'))).toHaveLength(2);

    ctrl.setCategory('all');
    expect(blocks.filter((b) => !b.classList.contains('hidden'))).toHaveLength(6);

    // Camera presets & visual toggles via DOM clicks
    const viewPills = panel.querySelectorAll('.lcars-msd-view-pill');
    const isoBtn = viewPills.find((b) => b.dataset.msdView === 'iso');
    const dorsalBtn = viewPills.find((b) => b.dataset.msdView === 'dorsal');
    dorsalBtn.click();
    expect(viewerStub.setPresetView).toHaveBeenCalledWith('dorsal');
    expect(dorsalBtn.classList.contains('active')).toBe(true);

    doc.getElementById('btn-msd-autorotate').click();
    expect(ctrl.autoRotate).toBe(false);
    expect(viewerStub.setAutoRotate).toHaveBeenCalledWith(false);

    doc.getElementById('btn-msd-shields').click();
    expect(ctrl.showShields).toBe(true);
    expect(viewerStub.setShowShields).toHaveBeenCalledWith(true);

    doc.getElementById('btn-msd-drives').click();
    expect(ctrl.showDrives).toBe(true);
    expect(viewerStub.setShowDrives).toHaveBeenCalledWith(true);

    // Syncing viewer state from onStateChange (Space / manual orbit / dblclick)
    ctrl._syncViewerStateUi({ autoRotate: true });
    expect(ctrl.autoRotate).toBe(true);
    expect(doc.getElementById('btn-msd-autorotate').classList.contains('active')).toBe(true);
    expect(doc.getElementById('btn-msd-autorotate').getAttribute('aria-pressed')).toBe('true');

    ctrl._syncViewerStateUi({ autoRotate: false, presetKey: null });
    expect(ctrl.autoRotate).toBe(false);
    expect(doc.getElementById('btn-msd-autorotate').classList.contains('active')).toBe(false);
    expect(doc.getElementById('btn-msd-autorotate').getAttribute('aria-pressed')).toBe('false');
    expect(ctrl.activeView).toBeNull();
    expect(dorsalBtn.classList.contains('active')).toBe(false);

    ctrl._syncViewerStateUi({ presetKey: 'iso' });
    expect(ctrl.activeView).toBe('iso');
    expect(isoBtn.classList.contains('active')).toBe(true);
    expect(isoBtn.getAttribute('aria-pressed')).toBe('true');

    // Close restores outfitting view and plays 'close' chirp
    ctrl.close();
    expect(ctrl.isOpen()).toBe(false);
    expect(lcarsWin.dataset.lcarsView).toBe('outfitting');
    expect(panel.classList.contains('hidden')).toBe(true);
    expect(panelTag.textContent).toBe('DRYDOCK COMMAND');
    expect(btnShipInfo.textContent).toBe('SHIP SPECS');
    expect(btnShipInfo.classList.contains('active')).toBe(false);
    expect(viewerStub.close).toHaveBeenCalled();
    expect(sounds.at(-1)).toBe('close');
    expect(openStates.at(-1)).toBe(false);

    ctrl.destroy();
    expect(viewerStub.destroy).toHaveBeenCalled();
  });

  it('closes MSD on Escape without bubbling past #lcars-ship-info-panel', () => {
    const doc = loadRealLobbyIntoDom();
    installDomGlobals(doc);

    const ctrl = new DrydockShipInfoController({
      viewerFactory: () => ({
        open: vi.fn(),
        close: vi.fn(),
        setModel: vi.fn(),
        setPresetView: vi.fn(() => true),
        setAutoRotate: vi.fn(),
        setShowShields: vi.fn(),
        setShowDrives: vi.fn(),
        destroy: vi.fn(),
      }),
    });
    ctrl.init();
    ctrl.open({ hullClass: 'frigate', team: 'alpha' });

    let bubbledToLobby = false;
    let bubbledToDoc = false;
    doc.getElementById('lobby-overlay').addEventListener('keydown', () => {
      bubbledToLobby = true;
    });
    doc.addEventListener('keydown', () => {
      bubbledToDoc = true;
    });

    const panel = doc.getElementById('lcars-ship-info-panel');
    panel.dispatchEvent({ type: 'keydown', key: 'Escape', bubbles: true });

    expect(ctrl.isOpen()).toBe(false);
    expect(doc.querySelector('.lcars-window').dataset.lcarsView).toBe('outfitting');
    expect(bubbledToLobby).toBe(false);
    expect(bubbledToDoc).toBe(false);

    ctrl.destroy();
  });

  it('integrates with BroadsideClient buttons, closeLobby, updateLobbyUI, and destroy', () => {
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
    client.send = vi.fn();
    client.bindUI();

    expect(client.shipInfo).toBeTruthy();
    expect(client.shipInfo.isOpen()).toBe(false);

    // Opening a Drydock drawer first, then opening shipInfo auto-closes the drawer
    client.drydockLcars.openDrawer('alpha-hull-select');
    expect(client.drydockLcars.drawers.get('alpha-hull-select').open).toBe(true);

    doc.getElementById('btn-inspect-omega').click();
    expect(client.shipInfo.isOpen()).toBe(true);
    expect(client.shipInfo.team).toBe('omega');
    expect(client.shipInfo.sourceTeam).toBe('omega');
    expect(client.drydockLcars.drawers.get('alpha-hull-select').open).toBe(false);

    // Server snapshot updates Omega modules while preserving 3D orientation
    const beforeQuat = client.shipInfo.viewer.orientation.clone();
    client.updateLobbyUI({
      state: 'lobby',
      aiEnabled: true,
      players: [],
      drydock: {
        alpha: {
          hullClass: 'frigate',
          modules: { helm: 'overdrive_rcs', weapons: 'heavy_torpedoes', engineer: 'standard_drones' },
        },
        omega: {
          hullClass: 'dreadnought',
          modules: { helm: 'reaction_wheel', weapons: 'swarm_missiles', engineer: 'turbo_drones' },
        },
      },
    });
    expect(client.shipInfo.hullClass).toBe('dreadnought');
    expect(doc.getElementById('msd-dossier-body').textContent).toContain('SWARM MISSILES');
    expect(doc.getElementById('msd-dossier-body').textContent).toContain('TURBO DRONES');
    expect(client.shipInfo.viewer.orientation.dot(beforeQuat)).toBeCloseTo(1, 5);

    // #btn-ship-info toggles closed
    doc.getElementById('btn-ship-info').click();
    expect(client.shipInfo.isOpen()).toBe(false);

    // #btn-ship-info toggles open for active team (alpha)
    client.team = 'alpha';
    doc.getElementById('btn-ship-info').click();
    expect(client.shipInfo.isOpen()).toBe(true);
    expect(client.shipInfo.team).toBe('alpha');

    // #btn-inspect-alpha opens alpha directly
    client.shipInfo.close({ silent: true });
    doc.getElementById('btn-inspect-alpha').click();
    expect(client.shipInfo.isOpen()).toBe(true);
    expect(client.shipInfo.sourceTeam).toBe('alpha');

    // Keyboard Space & dblclick on the real ShipViewer3D canvas sync back to MSD UI pills
    const canvas = doc.getElementById('ship-info-canvas');
    const btnAutoRotate = doc.getElementById('btn-msd-autorotate');
    const isoPill = doc.querySelector('.lcars-msd-view-pill[data-msd-view="iso"]')
      || doc.getElementById('lcars-ship-info-panel').querySelectorAll('.lcars-msd-view-pill')
        .find((b) => b.dataset.msdView === 'iso');
    const bowPill = doc.getElementById('lcars-ship-info-panel').querySelectorAll('.lcars-msd-view-pill')
      .find((b) => b.dataset.msdView === 'bow');
    bowPill.click();
    expect(bowPill.classList.contains('active')).toBe(true);

    canvas.dispatchEvent({ type: 'keydown', key: ' ', bubbles: false });
    expect(client.shipInfo.autoRotate).toBe(false);
    expect(btnAutoRotate.classList.contains('active')).toBe(false);
    expect(btnAutoRotate.getAttribute('aria-pressed')).toBe('false');

    canvas.dispatchEvent({ type: 'dblclick', bubbles: false });
    expect(client.shipInfo.activeView).toBe('iso');
    expect(isoPill.classList.contains('active')).toBe(true);
    expect(isoPill.getAttribute('aria-pressed')).toBe('true');
    expect(bowPill.classList.contains('active')).toBe(false);

    // BroadsideClient.handleResize() resizes the open 3D viewer, and skips when closed
    const viewerResizeSpy = vi.spyOn(client.shipInfo.viewer, 'resize');
    client.handleResize();
    expect(viewerResizeSpy).toHaveBeenCalledTimes(1);

    // closeLobby() closes shipInfo and pauses viewer
    client.closeLobby({ force: true });
    expect(client.shipInfo.isOpen()).toBe(false);
    expect(client.shipInfo.viewer.getState().active).toBe(false);
    viewerResizeSpy.mockClear();
    client.handleResize();
    expect(viewerResizeSpy).not.toHaveBeenCalled();

    // destroy() cleans up shipInfo
    const shipInfoRef = client.shipInfo;
    client.destroy();
    expect(client.shipInfo).toBeNull();
    expect(shipInfoRef._initialized).toBe(false);
  });

  it('passes static HTML/CSS constraints, Service Worker precache, and zero-emoji checks', () => {
    const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(publicDir, 'css/style.css'), 'utf8');
    const jsInfo = fs.readFileSync(path.join(publicDir, 'js/drydock-ship-info.js'), 'utf8');
    const jsSpecs = fs.readFileSync(path.join(publicDir, 'js/ship-specs.js'), 'utf8');
    const jsViewer = fs.readFileSync(path.join(publicDir, 'js/ship-viewer-3d.js'), 'utf8');
    const jsMain = fs.readFileSync(path.join(publicDir, 'js/main.js'), 'utf8');
    const sw = fs.readFileSync(path.join(publicDir, 'sw.js'), 'utf8');

    for (const content of [html, css, jsInfo, jsSpecs, jsViewer, jsMain, sw]) {
      expect(EMOJI_REGEX.test(content)).toBe(false);
    }

    // Never use transition: all in the new MSD CSS section
    const msdCssStart = css.indexOf('STAR TREK TNG / LCARS MSD STARSHIP TECHNICAL DATABASE');
    expect(msdCssStart).toBeGreaterThan(-1);
    const msdCss = css.slice(msdCssStart);
    expect(msdCss).not.toMatch(/transition\s*:\s*all\b/);

    // Verify zero innerHTML in drydock-ship-info.js
    expect(jsInfo).not.toContain('innerHTML');

    // Service Worker precache keeps CACHE_VERSION and includes all 3 new JS files
    expect(sw).toContain("const CACHE_VERSION = 'broadside-hyperion-v1';");
    expect(sw).toContain("'/js/ship-specs.js'");
    expect(sw).toContain("'/js/ship-viewer-3d.js'");
    expect(sw).toContain("'/js/drydock-ship-info.js'");

    // Forbidden elements must not exist inside #lobby-overlay
    const doc = loadRealLobbyIntoDom();
    const lobby = doc.getElementById('lobby-overlay');
    for (const forbidden of [
      '.hull-meter-block',
      '#hud-hull-text',
      '#hud-hull-bar',
      '#hud-shields-summary',
      '.lcars-station-nav',
      '.lcars-station-pill',
    ]) {
      expect(lobby.querySelector(forbidden)).toBeNull();
    }
  });

  it('adds GALACTICA battlestar pill and renders unshielded, railgun-free MSD dossier cleanly without emojis', () => {
    const doc = loadRealLobbyIntoDom();
    installDomGlobals(doc);

    const viewerStub = {
      open: vi.fn(),
      close: vi.fn(),
      setModel: vi.fn(),
      setPresetView: vi.fn(() => true),
      setAutoRotate: vi.fn(),
      setShowShields: vi.fn(),
      setShowDrives: vi.fn(),
      destroy: vi.fn(),
    };

    const ctrl = new DrydockShipInfoController({
      viewerFactory: () => viewerStub,
    });
    expect(ctrl.init()).toBe(true);
    ctrl.open({ hullClass: 'frigate', team: 'alpha' });

    const panel = doc.getElementById('lcars-ship-info-panel');
    const hullPills = panel.querySelectorAll('.lcars-msd-hull-pill');
    const galPill = hullPills.find((p) => p.dataset.msdHull === 'battlestar');
    expect(galPill).toBeDefined();
    expect(galPill.textContent).toContain('GALACTICA');
    expect(EMOJI_REGEX.test(galPill.textContent)).toBe(false);

    // Click the GALACTICA hull pill
    galPill.click();
    expect(ctrl.hullClass).toBe('battlestar');
    expect(galPill.classList.contains('active')).toBe(true);
    expect(galPill.getAttribute('aria-pressed')).toBe('true');
    expect(viewerStub.setModel).toHaveBeenCalledWith('battlestar', 'alpha');
    expect(doc.getElementById('msd-viewport-class-tag').textContent).toBe('BS-75 // GALACTICA (BATTLESTAR)');

    const dossier = doc.getElementById('msd-dossier-body');
    const text = dossier.textContent;
    expect(EMOJI_REGEX.test(text)).toBe(false);
    expect(text).toContain('600 x 248 x 89 m');
    expect(text).toContain('11,000 t');
    expect(text).toContain('330,000 N');
    expect(text).toContain('56,000 N BASE');
    expect(text).toContain('0.50x SCALE');
    expect(text).toContain('NO SHIELDS — HEAVY ARMOR (4200 HP / 180 ARMOR)');
    expect(text).toContain('36x TURRETS');
    expect(text).toContain('4x POINT-DEFENSE FLAK');
    expect(text).toContain('2x BOW TORPEDO TUBES');
    expect(text).toContain('4 NOZZLES');
    expect(text).not.toContain('PRIMARY HEAVY GUN');
    expect(text).not.toContain('HEAVY GUN BALLISTICS');

    // Shields and Drives toggles work cleanly on battlestar
    doc.getElementById('btn-msd-shields').click();
    expect(viewerStub.setShowShields).toHaveBeenCalledWith(true);
    doc.getElementById('btn-msd-drives').click();
    expect(viewerStub.setShowDrives).toHaveBeenCalledWith(true);

    // Explicit _buildDossierBlocks verification for corvette (no FTL) vs battlestar (halved recovery)
    const corvPropBlock = ctrl._buildDossierBlocks(getShipSpec('corvette')).find((b) => b.id === 'propulsion');
    expect(corvPropBlock.title).toBe('PROPULSION & ATTITUDE');
    expect(corvPropBlock.rows.find((r) => r.label === 'HYPERSPACE DRIVE')?.value).toBe(
      'NONE — UNEQUIPPED (NO FTL JUMP CAPABILITY)'
    );

    const bsPropBlock = ctrl._buildDossierBlocks(getShipSpec('battlestar')).find((b) => b.id === 'propulsion');
    expect(bsPropBlock.title).toBe('PROPULSION, ATTITUDE & HYPERSPACE');
    expect(bsPropBlock.rows.find((r) => r.label === 'STAGED POST-JUMP REBOOT')?.value).toBe(
      '2.0s / 3.5s NOMINAL (1.5s / 2.75s BOOSTED | 2.5s / 4.25s DAMAGED)'
    );

    ctrl.destroy();
  });

  it('lists JUMP RANGE and JUMP ACCURACY rows for FTL hulls and omits them for the corvette', () => {
    const doc = loadRealLobbyIntoDom();
    installDomGlobals(doc);
    const ctrl = new DrydockShipInfoController({ viewerFactory: () => ({ destroy: vi.fn() }) });
    const rowsFor = (hull) => ctrl._buildDossierBlocks(getShipSpec(hull)).find((b) => b.id === 'propulsion').rows;

    for (const hull of ['frigate', 'dreadnought']) {
      const rows = rowsFor(hull);
      expect(rows.find((r) => r.label === 'JUMP ENVELOPE')).toBeUndefined();
      const range = rows.find((r) => r.label === 'JUMP RANGE');
      expect(range.value).toContain('1,800 - 6,300 m');
      expect(range.value).toContain('~4,425 m @ 70%');
      expect(range.value).toContain('~5,550 m @ 100%');
      expect(range.value).toContain('~6,300 m @ 120% BOOST');
      expect(range.value).toContain('450 m');
      const acc = rows.find((r) => r.label === 'JUMP ACCURACY');
      expect(acc.value).toBe('+- 8 deg OF HELM HEADING AT 100% DRIVE HEALTH, WIDENING TO +- 60 deg AT 0%');
    }

    const corv = rowsFor('corvette');
    expect(corv.some((r) => r.label === 'JUMP RANGE' || r.label === 'JUMP ACCURACY')).toBe(false);
  });
});

describe('Drydock Ship Info accepts any alliance ship id', () => {
  it('accepts alpha_2 and sigma, rejects junk ids', () => {
    const doc = loadRealLobbyIntoDom();
    installDomGlobals(doc);
    const viewerStub = {
      open: vi.fn(), close: vi.fn(), setModel: vi.fn(), setPresetView: vi.fn(() => true),
      setAutoRotate: vi.fn(), setShowShields: vi.fn(), setShowDrives: vi.fn(), destroy: vi.fn(),
    };
    const ctrl = new DrydockShipInfoController({ viewerFactory: () => viewerStub });
    expect(ctrl.init()).toBe(true);
    ctrl.open({ team: 'alpha_2', sourceTeam: 'alpha_2' });
    expect(ctrl.team).toBe('alpha_2');
    expect(ctrl.setTeam('sigma')).toBe(true);
    expect(ctrl.team).toBe('sigma');
    expect(ctrl.setTeam('sigma_2')).toBe(true);
    expect(ctrl.setTeam('omega_3')).toBe(true);
    expect(ctrl.setTeam('junk')).toBe(false);
    expect(ctrl.setTeam('junk_2')).toBe(false);
    expect(ctrl.setTeam('alpha_x')).toBe(false);
    expect(ctrl.team).toBe('omega_3');
    ctrl.destroy();
  });

  it('hides drydock screens when data-lcars-view="ship-info" is active in style.css', () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), 'public/css/style.css'), 'utf8');
    expect(css).toContain('.lcars-window[data-lcars-view="ship-info"] #drydock-screen-ship');
    expect(css).toContain('.lcars-window:not([data-lcars-view="ship-info"])[data-drydock-screen="ship"] #drydock-screen-ship');
    expect(css).toContain('.lcars-window:not([data-lcars-view="ship-info"])[data-drydock-screen="fleet"] #drydock-screen-fleet');
    expect(css).toContain('.lcars-window:not([data-lcars-view="ship-info"])[data-drydock-screen="mode"] #drydock-screen-mode');
  });
});
