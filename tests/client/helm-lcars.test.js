/**
 * BROADSIDE HYPERION — Helm LCARS 2.0 Holographic HUD Tests
 *
 * Covers:
 * - Helm LCARS HUD markup, spatial grouping, ARIA attributes, zero emojis & forbidden classes
 * - See-through Helm LCARS 2.0 CSS rules, shared tokens, explicit transitions & breakpoints
 * - drawFlightHud LCARS 2.0 palette, heading labels, save/restore balance & basic 2D ctx compatibility
 * - HelmController._playControlFeedback, input chirps, conduit-click fallback & stopRoll RCS hiss
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  HelmController,
  drawFlightHud,
} from '../../public/js/controls-helm.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, '../../public');

const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(publicDir, 'css/style.css'), 'utf8');
const helmJs = fs.readFileSync(path.join(publicDir, 'js/controls-helm.js'), 'utf8');

const EMOJI_REGEX = /\p{Extended_Pictographic}/u;

/**
 * Lightweight MiniDOM parser matching repo client test conventions (no external DOM packages).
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
      return this._textContent + this.children.map((c) => c.textContent).join('');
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
      if (name === 'type') this.type = strVal;
      if (name === 'value') this._value = strVal;
      if (name.startsWith('data-')) {
        const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this._dataset[camel] = strVal;
      }
    }
    getAttribute(name) {
      if (name === 'class') return this.className;
      return this.attributes.has(name) ? this.attributes.get(name) : null;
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
      const raw = event && typeof event === 'object' ? event : { type: String(event) };
      const ev = {
        type: raw.type,
        key: raw.key,
        code: raw.code,
        bubbles: raw.bubbles !== false,
        target: this,
        currentTarget: this,
        preventDefault: () => raw.preventDefault?.(),
        stopPropagation: () => raw.stopPropagation?.(),
      };
      for (const fn of [...(this.listeners.get(ev.type) || [])]) {
        fn(ev);
      }
      return true;
    }

    click() {
      this.dispatchEvent({ type: 'click', bubbles: true });
    }

    matches(selector) {
      const parts = selector.trim().split(',').map((p) => p.trim());
      return parts.some((sel) => {
        const tokens = sel.match(/(#[a-zA-Z0-9_-]+|\.[a-zA-Z0-9_-]+|[a-zA-Z0-9_-]+)/g) || [];
        if (tokens.length === 0) return false;
        return tokens.every((tok) => {
          if (tok.startsWith('#')) return this.id === tok.slice(1);
          if (tok.startsWith('.')) return this._classSet.has(tok.slice(1));
          return this.tagName.toLowerCase() === tok.toLowerCase();
        });
      });
    }

    querySelectorAll(selector) {
      const chain = selector.trim().split(/\s+/);
      if (chain.length > 1) {
        let roots = [this];
        for (const step of chain) {
          const next = [];
          for (const r of roots) {
            next.push(...r.querySelectorAll(step));
          }
          roots = [...new Set(next)];
        }
        return roots;
      }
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

function loadHelmConsoleIntoDom() {
  const start = html.indexOf('<section id="console-helm"');
  const end = html.indexOf('<!-- 2. GUNNERY CONSOLE -->');
  const helmMarkup = html.slice(start, end);
  const { doc, parseHtmlInto } = createMiniDom();
  parseHtmlInto(helmMarkup, doc.body);
  return doc;
}

const savedGlobals = {};
function installDomGlobals(doc) {
  for (const key of ['window', 'document']) {
    if (!(key in savedGlobals)) savedGlobals[key] = globalThis[key];
  }
  globalThis.document = doc;
  globalThis.window = {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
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

// ---------------------------------------------------------------------------
// Test Suite 1: Helm LCARS HUD Markup & Spatial Grouping (public/index.html)
// ---------------------------------------------------------------------------
describe('Helm LCARS HUD Markup & Spatial Grouping (public/index.html)', () => {
  it('places .helm-actions-bar.helm-lcars-deck in #console-helm without glass-card and places SAS micropill outside before #stick-left-zone', () => {
    const doc = loadHelmConsoleIntoDom();
    const consoleHelm = doc.getElementById('console-helm');
    expect(consoleHelm).not.toBeNull();

    const deck = consoleHelm.querySelector('.helm-actions-bar.helm-lcars-deck');
    expect(deck).not.toBeNull();
    expect(deck.tagName).toBe('DIV');
    expect(deck.classList.contains('glass-card')).toBe(false);

    // Ensure no helm-actions-bar carries glass-card
    const allActionBars = consoleHelm.querySelectorAll('.helm-actions-bar');
    expect(allActionBars.length).toBe(1);
    expect(allActionBars[0].classList.contains('glass-card')).toBe(false);

    // #btn-toggle-sas carries lcars-sas-micropill and sits outside the deck, before #stick-left-zone
    const sasBtn = doc.getElementById('btn-toggle-sas');
    expect(sasBtn).not.toBeNull();
    expect(sasBtn.classList.contains('lcars-sas-micropill')).toBe(true);
    expect(deck.querySelector('#btn-toggle-sas')).toBeNull();

    const stickLeft = doc.getElementById('stick-left-zone');
    expect(stickLeft).not.toBeNull();
    expect(sasBtn.parentNode).toBe(deck.parentNode);
    expect(sasBtn.parentNode).toBe(stickLeft.parentNode);

    const siblings = sasBtn.parentNode.children;
    expect(siblings.indexOf(deck)).toBeLessThan(siblings.indexOf(sasBtn));
    expect(siblings.indexOf(sasBtn)).toBeLessThan(siblings.indexOf(stickLeft));
  });

  it('groups Motion split-circle pod and Enemy 4-wedge circular orientation pod with wedge buttons and axis labels', () => {
    const doc = loadHelmConsoleIntoDom();
    const deck = doc.querySelector('#console-helm .helm-actions-bar.helm-lcars-deck');

    // Motion split-circle pod
    const motionPod = deck.querySelector('.lcars-orient-pod.lcars-orient-motion');
    expect(motionPod).not.toBeNull();
    expect(motionPod.children.map((c) => c.id || c.className)).toEqual([
      'btn-orient-prograde',
      'lcars-orient-axis',
      'btn-orient-retrograde',
    ]);
    expect(motionPod.children[0].classList.contains('lcars-dome-top')).toBe(true);
    expect(motionPod.children[1].textContent.trim()).toBe('MOTION');
    expect(motionPod.children[2].classList.contains('lcars-dome-bottom')).toBe(true);

    // Enemy 4-wedge circular pod (12/3/6/9 o'clock + ENEMY badge)
    const enemyPod = deck.querySelector('.lcars-orient-pod.lcars-orient-enemy');
    expect(enemyPod).not.toBeNull();
    expect(enemyPod.children.map((c) => c.id || c.className)).toEqual([
      'btn-orient-target',
      'btn-orient-starboard-enemy',
      'btn-orient-anti-target',
      'btn-orient-port-enemy',
      'lcars-orient-axis',
    ]);

    const expectedWedges = [
      { id: 'btn-orient-target', orient: 'target', posClass: 'lcars-wedge-top', main: 'FACE', sub: '[3]' },
      { id: 'btn-orient-starboard-enemy', orient: 'starboard_enemy', posClass: 'lcars-wedge-right', main: 'STBD', sub: '[7]' },
      { id: 'btn-orient-anti-target', orient: 'anti_target', posClass: 'lcars-wedge-bottom', main: 'OPP', sub: '[4]' },
      { id: 'btn-orient-port-enemy', orient: 'port_enemy', posClass: 'lcars-wedge-left', main: 'PORT', sub: '[6]' },
    ];
    for (let i = 0; i < expectedWedges.length; i++) {
      const btn = enemyPod.children[i];
      const spec = expectedWedges[i];
      expect(btn.id).toBe(spec.id);
      expect(btn.classList.contains('lcars-wedge')).toBe(true);
      expect(btn.classList.contains(spec.posClass)).toBe(true);
      expect(btn.getAttribute('data-orient')).toBe(spec.orient);
      expect(btn.querySelector('.btn-main')?.textContent.trim()).toBe(spec.main);
      expect(btn.querySelector('.btn-sub')?.textContent.trim()).toBe(spec.sub);
      const svg = btn.querySelector('svg.lcars-wedge-shape');
      expect(svg).not.toBeNull();
      expect(svg.getAttribute('aria-hidden')).toBe('true');
      expect(svg.querySelector('path.lcars-wedge-path')).not.toBeNull();
    }

    expect(enemyPod.children[4].textContent.trim()).toBe('ENEMY');
  });

  it('groups the 3-part Roll attitude cluster and the Tactical maneuver stack', () => {
    const doc = loadHelmConsoleIntoDom();
    const deck = doc.querySelector('#console-helm .helm-actions-bar.helm-lcars-deck');

    // Roll attitude cluster
    const rollCluster = deck.querySelector('.lcars-roll-cluster');
    expect(rollCluster).not.toBeNull();
    expect(rollCluster.children.map((c) => c.id)).toEqual([
      'btn-roll-port',
      'btn-stop-roll',
      'btn-roll-starboard',
    ]);
    expect(rollCluster.children[0].classList.contains('lcars-roll-wing')).toBe(true);
    expect(rollCluster.children[0].classList.contains('lcars-roll-port')).toBe(true);
    expect(rollCluster.children[1].classList.contains('lcars-roll-hub')).toBe(true);
    expect(rollCluster.children[2].classList.contains('lcars-roll-wing')).toBe(true);
    expect(rollCluster.children[2].classList.contains('lcars-roll-stbd')).toBe(true);

    // Tactical maneuver stack
    const tacStack = deck.querySelector('.lcars-tactical-stack');
    expect(tacStack).not.toBeNull();
    expect(tacStack.children.map((c) => c.id)).toEqual([
      'btn-turn-and-burn',
      'btn-auto-dodge',
      'btn-hyperspace',
    ]);
    expect(tacStack.children[0].classList.contains('lcars-tactical-pill')).toBe(true);
    expect(tacStack.children[1].classList.contains('lcars-tactical-pill')).toBe(true);
    expect(tacStack.children[2].getAttribute('class')).toBe('btn-tactical btn-hyperspace');
    expect(tacStack.children[2].textContent.trim()).toBe('HYPERSPACE [H]');
  });

  it('marks all decorative SVGs inside Helm deck buttons aria-hidden="true" and has zero emojis or forbidden classes', () => {
    const doc = loadHelmConsoleIntoDom();
    const deckButtons = doc.querySelectorAll('#console-helm .helm-actions-bar.helm-lcars-deck button');
    const svgs = deckButtons.flatMap((btn) => btn.querySelectorAll('svg'));
    expect(svgs.length).toBeGreaterThanOrEqual(7);
    for (const svg of svgs) {
      expect(svg.getAttribute('aria-hidden')).toBe('true');
    }

    for (const source of [html, css, helmJs]) {
      expect(EMOJI_REGEX.test(source)).toBe(false);
      expect(source).not.toMatch(/rcs-pill|rcs-grid|telemetry-top-left/);
    }
  });
});

// ---------------------------------------------------------------------------
// Test Suite 2: Helm LCARS 2.0 See-Through CSS (public/css/style.css)
// ---------------------------------------------------------------------------
describe('Helm LCARS 2.0 See-Through CSS (public/css/style.css)', () => {
  const helmSectionStart = css.indexOf('HELM LCARS 2.0 HOLOGRAPHIC HUD');
  const helmCssBlock = helmSectionStart >= 0 ? css.slice(helmSectionStart) : '';

  it('shares --lcars-* CSS custom properties across #console-helm and .modal-window.lcars-window', () => {
    const sharedBlock = css.match(/#console-helm,\s*\.modal-window\.lcars-window\s*\{([\s\S]*?)\}/);
    expect(sharedBlock).not.toBeNull();
    expect(sharedBlock[1]).toContain('--lcars-amber:');
    expect(sharedBlock[1]).toContain('--lcars-apricot:');
    expect(sharedBlock[1]).toContain('--lcars-sky:');
    expect(sharedBlock[1]).toContain('--lcars-ink:');
    expect(sharedBlock[1]).toContain('--lcars-font:');
  });

  it('keeps #console-helm .helm-actions-bar.helm-lcars-deck completely see-through and flex', () => {
    expect(helmSectionStart).toBeGreaterThan(-1);
    const deckRule = helmCssBlock.match(/#console-helm\s+\.helm-actions-bar\.helm-lcars-deck\s*\{([\s\S]*?)\}/);
    expect(deckRule).not.toBeNull();
    expect(deckRule[1]).toMatch(/display:\s*flex;/);
    expect(deckRule[1]).toMatch(/background:\s*none;/);
    expect(deckRule[1]).toMatch(/border:\s*none;/);
    expect(deckRule[1]).toMatch(/backdrop-filter:\s*none;/);
  });

  it('sets pointer-events: none on #console-helm .btn-tactical svg and defines 4-wedge clip-paths and red alert animation', () => {
    expect(helmCssBlock).toMatch(/#console-helm\s+\.btn-tactical\s+svg[\s\S]*?\{[\s\S]*?pointer-events:\s*none;/);
    expect(helmCssBlock).toContain('#console-helm .lcars-wedge-label');
    for (const pos of ['top', 'right', 'bottom', 'left']) {
      expect(helmCssBlock).toMatch(
        new RegExp(`#console-helm\\s+\\.lcars-orient-enemy\\s+\\.lcars-wedge-${pos}\\s*\\{[\\s\\S]*?clip-path:\\s*polygon\\([^)]*(?:-25%|125%)`),
      );
    }
    const enemyBaseRule = helmCssBlock.match(/#console-helm\s+\.lcars-orient-pod\.lcars-orient-enemy\s*\{([\s\S]*?)\}/);
    expect(enemyBaseRule).not.toBeNull();
    const baseW = Number(enemyBaseRule[1].match(/width:\s*(\d+)px;/)?.[1]);
    const baseH = Number(enemyBaseRule[1].match(/height:\s*(\d+)px;/)?.[1]);
    expect(baseW / baseH).toBeCloseTo(1.3, 1);
    expect(helmCssBlock).toContain('@keyframes lcarsWedgeAlertFlashRed');
    expect(helmCssBlock).toContain('#console-helm .lcars-orient-enemy .lcars-wedge.alert-flash-red .lcars-wedge-path');
  });

  it('uses explicit per-property transitions (never transition: all) and includes responsive & reduced-motion rules', () => {
    expect(helmCssBlock).not.toMatch(/transition\s*:\s*all\b/i);
    expect(helmCssBlock).toMatch(/transition:\s*background-color\b/);
    expect(helmCssBlock).toContain('@media (prefers-reduced-motion: reduce)');
    expect(helmCssBlock).toContain('@media (max-width: 1100px)');
    expect(helmCssBlock).toContain('@media (max-width: 900px)');
    expect(helmCssBlock).toContain('@media (max-height: 650px)');
  });

  it('sizes and positions #console-helm .lcars-sas-micropill compactly out of the way', () => {
    const sasRule = helmCssBlock.match(/#console-helm\s+\.lcars-sas-micropill\s*\{([\s\S]*?)\}/);
    expect(sasRule).not.toBeNull();
    expect(sasRule[1]).toMatch(/width:\s*150px;/);
    expect(sasRule[1]).toMatch(/height:\s*24px;/);
    expect(sasRule[1]).toMatch(/bottom:\s*188px;/);
  });

  it('guards .btn-throttle:not(.throttle-unsafe) so unsafe max-throttle warning styling is preserved', () => {
    expect(helmCssBlock).toMatch(
      /#console-helm\s+#helm-throttle-panel\s+\.btn-throttle:not\(\.throttle-unsafe\)\s*\{/,
    );
    expect(helmCssBlock).not.toMatch(
      /#console-helm\s+#helm-throttle-panel\s+\.btn-throttle\s*\{/,
    );
    expect(helmCssBlock).toMatch(
      /#console-helm\s+#helm-throttle-panel\s+\.btn-throttle:not\(\.throttle-unsafe\):hover:not\(\.disabled\):not\(:disabled\)|#console-helm\s+#helm-throttle-panel\s+\.btn-throttle:not\(\.throttle-unsafe\):hover:not\(:disabled\):not\(\.disabled\)/,
    );
  });

  it('preserves hyperspace transit, reboot, thermal-failed, and alert states and disables .lcars-sas-micropill explicitly', () => {
    expect(helmCssBlock).toContain(
      '#console-helm .helm-lcars-deck .btn-hyperspace:hover:not(.disabled):not(:disabled):not(.throttle-unsafe):not(.alert-flash-red)',
    );
    expect(helmCssBlock).toContain(
      '#console-helm .helm-lcars-deck .btn-hyperspace.disabled:not(.jumping):not(.reboot-stage1):not(.reboot-stage2):not(.thermal-failed)',
    );
    expect(helmCssBlock).toContain(
      '#console-helm .helm-lcars-deck .btn-hyperspace:disabled:not(.jumping):not(.reboot-stage1):not(.reboot-stage2):not(.thermal-failed)',
    );

    const jumpingRule = helmCssBlock.match(/#console-helm\s+\.helm-lcars-deck\s+\.btn-hyperspace\.jumping\s*\{([\s\S]*?)\}/);
    expect(jumpingRule).not.toBeNull();
    expect(jumpingRule[1]).toMatch(/opacity:\s*1;/);
    expect(jumpingRule[1]).toContain('var(--hyper-progress)');

    for (const stage of ['reboot-stage1', 'reboot-stage2']) {
      const stageRule = helmCssBlock.match(
        new RegExp(`#console-helm\\s+\\.helm-lcars-deck\\s+\\.btn-hyperspace\\.${stage}\\s*\\{([\\s\\S]*?)\\}`),
      );
      expect(stageRule).not.toBeNull();
      expect(stageRule[1]).toMatch(/opacity:\s*(0\.92|1);/);
      expect(stageRule[1]).toContain('var(--hyper-progress)');
    }

    const sasDisabledRule = helmCssBlock.match(
      /#console-helm\s+\.lcars-sas-micropill\.disabled,\s*#console-helm\s+\.lcars-sas-micropill:disabled\s*\{([\s\S]*?)\}/,
    );
    expect(sasDisabledRule).not.toBeNull();
    expect(sasDisabledRule[1]).toMatch(/opacity:\s*0\.36;/);
    expect(sasDisabledRule[1]).toMatch(/pointer-events:\s*none;/);
    expect(sasDisabledRule[1]).toMatch(/cursor:\s*not-allowed;/);
    expect(sasDisabledRule[1]).toMatch(/box-shadow:\s*none;/);
  });

  it('fits .lcars-tactical-stack cleanly at @media (max-width: 900px) within 380px with tight pill typography', () => {
    const mq900Start = helmCssBlock.indexOf('@media (max-width: 900px)');
    const mq650Start = helmCssBlock.indexOf('@media (max-height: 650px)');
    expect(mq900Start).toBeGreaterThan(-1);
    expect(mq650Start).toBeGreaterThan(mq900Start);
    const mq900Block = helmCssBlock.slice(mq900Start, mq650Start);

    const gap = Number(mq900Block.match(/\.helm-actions-bar\.helm-lcars-deck\s*\{[\s\S]*?gap:\s*(\d+)px;/)?.[1]);
    const podW = Number(mq900Block.match(/\.lcars-dome-bottom\s*\{[\s\S]*?width:\s*(\d+)px;/)?.[1]);
    const enemyPodW = Number(mq900Block.match(/\.lcars-orient-pod\.lcars-orient-enemy\s*\{[\s\S]*?width:\s*(\d+)px;/)?.[1]);
    const enemyPodH = Number(mq900Block.match(/\.lcars-orient-pod\.lcars-orient-enemy\s*\{[\s\S]*?height:\s*(\d+)px;/)?.[1]);
    const wingW = Number(mq900Block.match(/\.lcars-roll-wing\s*\{[\s\S]*?width:\s*(\d+)px;/)?.[1]);
    const hubW = Number(mq900Block.match(/\.lcars-roll-hub\s*\{[\s\S]*?width:\s*(\d+)px;/)?.[1]);
    const hubMargin = Number(mq900Block.match(/\.lcars-roll-hub\s*\{[\s\S]*?margin:\s*0\s+(-?\d+)px;/)?.[1]);
    const stackW = Number(mq900Block.match(/\.lcars-tactical-stack\s*\{[\s\S]*?width:\s*(\d+)px;/)?.[1]);

    expect(mq900Block).toContain('#console-helm .lcars-orient-pod svg:not(.lcars-wedge-shape)');
    expect(mq900Block).not.toMatch(/#console-helm\s+\.lcars-orient-pod\s+svg\s*\{/);
    expect(enemyPodW).toBe(78);
    expect(enemyPodW / enemyPodH).toBeCloseTo(1.3, 1);
    expect(stackW).toBeGreaterThanOrEqual(120);
    expect(stackW).toBe(124);
    const rollClusterW = wingW * 2 + hubW + hubMargin * 2;
    const totalDeckWidth = podW + enemyPodW + rollClusterW + stackW + gap * 3;
    expect(totalDeckWidth).toBeLessThanOrEqual(380);

    const pillRule = mq900Block.match(/#console-helm\s+\.lcars-tactical-pill\s*\{([\s\S]*?)\}/);
    expect(pillRule?.[1]).toMatch(/padding:\s*0\s+6px;/);
    const pillMainRule = mq900Block.match(/#console-helm\s+\.lcars-tactical-pill\s+\.btn-main\s*\{([\s\S]*?)\}/);
    expect(pillMainRule?.[1]).toMatch(/font-size:\s*7\.5px;/);
    expect(pillMainRule?.[1]).toMatch(/letter-spacing:\s*0\.01em;/);
    const pillSubRule = mq900Block.match(/#console-helm\s+\.lcars-tactical-pill\s+\.btn-sub\s*\{([\s\S]*?)\}/);
    expect(pillSubRule?.[1]).toMatch(/font-size:\s*7px;/);
    const hyperRule = mq900Block.match(/#console-helm\s+\.helm-lcars-deck\s+\.btn-hyperspace\s*\{([\s\S]*?)\}/);
    expect(hyperRule?.[1]).toMatch(/padding:\s*0\s+6px;/);
    expect(hyperRule?.[1]).toMatch(/font-size:\s*7\.5px;/);
    expect(hyperRule?.[1]).toMatch(/letter-spacing:\s*0\.01em;/);
  });
});

// ---------------------------------------------------------------------------
// Test Suite 3: drawFlightHud LCARS 2.0 Palette & Canvas Balance
// ---------------------------------------------------------------------------
describe('drawFlightHud LCARS 2.0 Palette & Canvas Balance', () => {
  const SUPPORTED_METHODS = new Set([
    'save', 'restore', 'translate', 'rotate', 'beginPath', 'moveTo', 'lineTo', 'arc',
    'stroke', 'fill', 'fillText', 'rect', 'clip', 'clearRect', 'closePath', 'setLineDash',
  ]);

  function createRecordingCtx() {
    const calls = [];
    const strokes = [];
    const fills = [];
    let _strokeStyle = '';
    let _fillStyle = '';

    const target = {
      shadowColor: '',
      shadowBlur: 0,
      lineWidth: 1,
      font: '',
      textAlign: '',
      textBaseline: '',
      get strokeStyle() {
        return _strokeStyle;
      },
      set strokeStyle(v) {
        _strokeStyle = String(v);
        strokes.push(_strokeStyle);
      },
      get fillStyle() {
        return _fillStyle;
      },
      set fillStyle(v) {
        _fillStyle = String(v);
        fills.push(_fillStyle);
      },
    };

    for (const name of SUPPORTED_METHODS) {
      target[name] = vi.fn((...args) => {
        calls.push([name, ...args]);
      });
    }

    const ctx = new Proxy(target, {
      get(obj, prop) {
        if (!(prop in obj) && typeof prop === 'string') {
          throw new Error(`Unsupported 2D canvas property/method accessed: ${prop}`);
        }
        return obj[prop];
      },
    });

    return { ctx, target, calls, strokes, fills };
  }

  it('uses LCARS sky, amber, and apricot colors, draws 030/060 at 45 deg, balances save/restore, and uses only basic 2D methods', () => {
    const { ctx, target, calls, strokes, fills } = createRecordingCtx();
    const ship = {
      angle: (45 * Math.PI) / 180,
      pitch: 0.1,
      rollAngle: 0.25,
    };

    expect(() => drawFlightHud(ctx, 440, 220, ship)).not.toThrow();

    // Balanced save / restore
    expect(target.save.mock.calls.length).toBeGreaterThan(0);
    expect(target.save.mock.calls.length).toBe(target.restore.mock.calls.length);

    // Every invoked method is in the basic supported set
    for (const [method] of calls) {
      expect(SUPPORTED_METHODS.has(method)).toBe(true);
    }

    // Heading labels at 45 deg
    const labels = calls.filter((c) => c[0] === 'fillText').map((c) => c[1]);
    expect(labels).toContain('030');
    expect(labels).toContain('060');

    // LCARS 2.0 palette strokes & fills
    const allStyles = [...strokes, ...fills];
    expect(allStyles.some((s) => s.startsWith('rgba(102, 204, 255'))).toBe(true);
    expect(allStyles.some((s) => s.startsWith('rgba(255, 153, 0'))).toBe(true);
    expect(allStyles.some((s) => s.startsWith('rgba(255, 170, 102'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Test Suite 4: HelmController._playControlFeedback & Input Chirps
// ---------------------------------------------------------------------------
describe('HelmController._playControlFeedback & Input Chirps', () => {
  function setupMinimalHelmDom() {
    const { doc } = createMiniDom();
    for (const id of ['btn-throttle-zero', 'btn-throttle-max']) {
      const btn = doc.createElement('button');
      btn.id = id;
      doc.body.appendChild(btn);
    }
    const pipPanel = doc.createElement('div');
    pipPanel.id = 'helm-pip-panel';
    doc.body.appendChild(pipPanel);
    installDomGlobals(doc);
    return doc;
  }

  it('calls sound.playLcarsChirp with select/open/close across Helm controls', () => {
    const doc = setupMinimalHelmDom();
    const sound = {
      playLcarsChirp: vi.fn(),
      playConduitClick: vi.fn(),
      playRcsHiss: vi.fn(),
    };
    const send = vi.fn();
    const helm = new HelmController({ send, sound });

    // Direct _playControlFeedback variants
    helm._playControlFeedback('select');
    helm._playControlFeedback('open');
    helm._playControlFeedback('close');
    expect(sound.playLcarsChirp).toHaveBeenNthCalledWith(1, 'select');
    expect(sound.playLcarsChirp).toHaveBeenNthCalledWith(2, 'open');
    expect(sound.playLcarsChirp).toHaveBeenNthCalledWith(3, 'close');
    expect(sound.playConduitClick).not.toHaveBeenCalled();

    sound.playLcarsChirp.mockClear();

    // Control methods -> 'select'
    helm.toggleSas();
    helm.setAutoOrient('prograde');
    helm.toggleTurnAndBurn();
    helm.toggleAutoDodge();
    helm.triggerHyperspace();
    expect(sound.playLcarsChirp).toHaveBeenCalledTimes(5);
    for (const call of sound.playLcarsChirp.mock.calls) {
      expect(call).toEqual(['select']);
    }

    // togglePip -> 'open' then 'close'
    sound.playLcarsChirp.mockClear();
    helm.togglePip('dorsal');
    helm.togglePip('dorsal');
    expect(sound.playLcarsChirp).toHaveBeenNthCalledWith(1, 'open');
    expect(sound.playLcarsChirp).toHaveBeenNthCalledWith(2, 'close');

    // Throttle CUT -> 'close', Throttle MAX -> 'open'
    sound.playLcarsChirp.mockClear();
    doc.getElementById('btn-throttle-zero').click();
    doc.getElementById('btn-throttle-max').click();
    expect(sound.playLcarsChirp).toHaveBeenNthCalledWith(1, 'close');
    expect(sound.playLcarsChirp).toHaveBeenNthCalledWith(2, 'open');

    helm.destroy();
  });

  it('falls back cleanly to playConduitClick when playLcarsChirp is absent', () => {
    const doc = setupMinimalHelmDom();
    const sound = {
      playConduitClick: vi.fn(),
      playRcsHiss: vi.fn(),
    };
    const helm = new HelmController({ send: vi.fn(), sound });

    helm._playControlFeedback('select');
    helm.toggleSas();
    doc.getElementById('btn-throttle-zero').click();
    doc.getElementById('btn-throttle-max').click();
    helm.togglePip('side');

    expect(sound.playConduitClick).toHaveBeenCalledTimes(5);

    helm.destroy();
  });

  it('keeps stopRoll() calling playRcsHiss() instead of playLcarsChirp()', () => {
    setupMinimalHelmDom();
    const sound = {
      playLcarsChirp: vi.fn(),
      playConduitClick: vi.fn(),
      playRcsHiss: vi.fn(),
    };
    const send = vi.fn();
    const helm = new HelmController({ send, sound });

    helm.stopRoll();

    expect(sound.playRcsHiss).toHaveBeenCalledTimes(1);
    expect(sound.playLcarsChirp).not.toHaveBeenCalled();
    expect(sound.playConduitClick).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'helm_input', stopRoll: true, roll: 0 }));

    helm.destroy();
  });
});
