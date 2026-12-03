/**
 * BROADSIDE HYPERION - Helm panel-less HUDs (RCS + shield outline, tracking, radar)
 * and tap-to-enlarge PiP insets. Sample data is made up.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import {
  HelmController,
  getShieldLineColor,
  nextExpandedPip,
} from '../../public/js/controls-helm.js';
import { SpaceRenderer } from '../../public/js/renderer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, '../../public');
const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(publicDir, 'css/style.css'), 'utf8');

function makeClassList() {
  const set = new Set();
  return {
    _c: set,
    add(...cs) { cs.forEach((c) => set.add(c)); },
    remove(...cs) { cs.forEach((c) => set.delete(c)); },
    contains(c) { return set.has(c); },
  };
}

function makeEl(id) {
  const attrs = {};
  return {
    id,
    dataset: {},
    style: {},
    classList: makeClassList(),
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return attrs[k]; },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    querySelector: () => null,
  };
}

function healthyThrusters() {
  const keys = ['bowPort', 'bowStarboard', 'sternPort', 'sternStarboard', 'dorsalRoll', 'ventralRoll',
    'bowDorsal', 'bowVentral', 'sternDorsal', 'sternVentral'];
  const t = {};
  for (const k of keys) t[k] = { health: 100, powered: true, throttle: 0 };
  return t;
}

describe('getShieldLineColor', () => {
  it('blends green -> yellow -> red by fraction', () => {
    expect(getShieldLineColor(100, 100)).toBe('hsl(120, 85%, 55%)');
    expect(getShieldLineColor(50, 100)).toBe('hsl(60, 85%, 55%)');
    expect(getShieldLineColor(0, 100)).toBe('hsl(0, 85%, 55%)');
  });

  it('clamps out-of-range hp', () => {
    expect(getShieldLineColor(150, 100)).toBe('hsl(120, 85%, 55%)');
    expect(getShieldLineColor(-20, 100)).toBe('hsl(0, 85%, 55%)');
  });

  it('is red when unpowered and grey when data is missing', () => {
    expect(getShieldLineColor(80, 100, false)).toBe('#ef4444');
    expect(getShieldLineColor(80, 100, true)).toBe('hsl(96, 85%, 55%)');
    expect(getShieldLineColor(undefined, 100)).toBe('#64748b');
    expect(getShieldLineColor(50, undefined)).toBe('#64748b');
    expect(getShieldLineColor(50, 0)).toBe('#64748b');
    expect(getShieldLineColor(NaN, 100, false)).toBe('#64748b');
  });
});

describe('HelmController.updateHUD shield outline', () => {
  const origDoc = globalThis.document;
  afterEach(() => { globalThis.document = origDoc; });

  function setup(withArcs = true) {
    const elements = new Map();
    const names = ['helm-speed', 'helm-heading', 'helm-omega', 'helm-roll-telemetry', 'helm-pitch', 'helm-alt',
      'helm-throttle', 'helm-throttle-value', 'helm-throttle-slider', 'helm-throttle-panel'];
    if (withArcs) names.push('helm-shield-fore', 'helm-shield-aft', 'helm-shield-port', 'helm-shield-starboard');
    names.forEach((id) => elements.set(id, makeEl(id)));
    globalThis.document = {
      getElementById: (id) => elements.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    return elements;
  }

  const ship = () => ({
    vel: { x: 0, y: 0, z: 0 }, pos: { x: 0, y: 0, z: 0 }, angle: 0, omega: 0, pitch: 0, rollAngle: 0, rollOmega: 0,
    mainDrive: { throttle: 0, health: 100, powered: true },
    thrusters: healthyThrusters(),
    shields: {
      hp: { fore: 160, aft: 80, port: 0, starboard: 120 },
      maxHp: { fore: 160, aft: 160, port: 160, starboard: 160 },
      online: { fore: true, aft: true, port: false, starboard: true },
    },
  });

  it('colours each arc, toggles offline and writes data-pct', () => {
    const els = setup();
    const helm = new HelmController({ send: () => {} });
    helm.updateHUD(ship());
    expect(els.get('helm-shield-fore').style.stroke).toBe('hsl(120, 85%, 55%)');
    expect(els.get('helm-shield-aft').style.stroke).toBe('hsl(60, 85%, 55%)');
    expect(els.get('helm-shield-port').style.stroke).toBe('#ef4444');
    expect(els.get('helm-shield-starboard').style.stroke).toBe('hsl(90, 85%, 55%)');
    expect(els.get('helm-shield-port').classList.contains('offline')).toBe(true);
    expect(els.get('helm-shield-fore').classList.contains('offline')).toBe(false);
    expect(els.get('helm-shield-aft').getAttribute('data-pct')).toBe('50');
    expect(els.get('helm-shield-starboard').getAttribute('data-pct')).toBe('75');
  });

  it('does not throw when arcs or shield data are missing', () => {
    setup(false);
    const helm = new HelmController({ send: () => {} });
    expect(() => helm.updateHUD(ship())).not.toThrow();
    const els = setup(true);
    const s = ship();
    delete s.shields;
    expect(() => helm.updateHUD(s)).not.toThrow();
    expect(els.get('helm-shield-fore').style.stroke).toBe('#64748b');
  });
});

describe('nextExpandedPip', () => {
  it('enlarges, switches, shrinks and ignores invalid keys', () => {
    expect(nextExpandedPip(null, 'dorsal')).toBe('dorsal');
    expect(nextExpandedPip('dorsal', 'dorsal')).toBeNull();
    expect(nextExpandedPip('dorsal', 'side')).toBe('side');
    expect(nextExpandedPip('side', 'stern')).toBe('side');
    expect(nextExpandedPip('side', 'bogus')).toBe('side');
    expect(nextExpandedPip(null, undefined)).toBeNull();
  });
});

describe('HelmController PiP expansion', () => {
  const origDoc = globalThis.document;
  afterEach(() => { globalThis.document = origDoc; });

  function setup() {
    const slots = ['dorsal', 'side'].map((k) => {
      const el = makeEl(`pip-${k}`);
      el.dataset.pip = k;
      return el;
    });
    const panel = makeEl('helm-pip-panel');
    globalThis.document = {
      getElementById: (id) => (id === 'helm-pip-panel' ? panel : null),
      querySelector: () => null,
      querySelectorAll: (sel) => (sel === '#helm-pip-panel .pip-slot' ? slots : []),
    };
    return { slots, panel };
  }

  it('keeps at most one slot expanded and syncs aria-pressed and the panel class', () => {
    const { slots, panel } = setup();
    const helm = new HelmController({ send: () => {} });
    expect(helm.expandedPip).toBeNull();

    expect(helm.togglePip('dorsal')).toBe('dorsal');
    expect(slots.map((s) => s.classList.contains('pip-expanded'))).toEqual([true, false]);
    expect(slots.map((s) => s.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
    expect(panel.classList.contains('has-expanded')).toBe(true);

    expect(helm.togglePip('side')).toBe('side');
    expect(slots.map((s) => s.classList.contains('pip-expanded'))).toEqual([false, true]);
    expect(slots.map((s) => s.getAttribute('aria-pressed'))).toEqual(['false', 'true']);

    expect(helm.togglePip('side')).toBeNull();
    expect(slots.some((s) => s.classList.contains('pip-expanded'))).toBe(false);
    expect(panel.classList.contains('has-expanded')).toBe(false);
  });

  it('ignores taps while inactive, but is not gated by battle-end state', () => {
    const { slots } = setup();
    const helm = new HelmController({ send: () => {} });
    helm.setActive(false);
    helm.togglePip('side');
    expect(helm.expandedPip).toBeNull();
    expect(slots[1].classList.contains('pip-expanded')).toBe(false);

    helm.isActive = true;
    helm.latestSnapshot = { state: 'gameover' };
    helm.togglePip('side');
    expect(helm.expandedPip).toBe('side');
  });

  it('binds click and keyboard listeners to each slot and removes them on destroy', () => {
    const { slots } = setup();
    const win = { addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const origWin = globalThis.window;
    globalThis.window = win;
    try {
      const helm = new HelmController({ send: () => {} });
      helm.bind();
      for (const slot of slots) {
        expect(slot.addEventListener).toHaveBeenCalledWith('click', expect.any(Function));
        expect(slot.addEventListener).toHaveBeenCalledWith('keydown', expect.any(Function));
      }
      const click = slots[1].addEventListener.mock.calls.find((c) => c[0] === 'click')[1];
      const stop = vi.fn();
      click({ stopPropagation: stop });
      expect(stop).toHaveBeenCalled();
      expect(helm.expandedPip).toBe('side');

      const key = slots[0].addEventListener.mock.calls.find((c) => c[0] === 'keydown')[1];
      key({ code: 'Enter', preventDefault: () => {}, stopPropagation: () => {} });
      expect(helm.expandedPip).toBe('dorsal');
      key({ code: 'KeyQ' });
      expect(helm.expandedPip).toBe('dorsal');

      helm.destroy();
      for (const slot of slots) {
        expect(slot.removeEventListener).toHaveBeenCalledWith('click', expect.any(Function));
        expect(slot.removeEventListener).toHaveBeenCalledWith('keydown', expect.any(Function));
      }
    } finally {
      globalThis.window = origWin;
    }
  });
});

describe('SpaceRenderer.copyPipToMirror', () => {
  function makeSlot(expanded) {
    const calls = [];
    const mctx = { drawImage: vi.fn((...a) => calls.push(a)), fillRect: vi.fn(), fillStyle: '' };
    const mirror = { width: 0, height: 0, getContext: () => mctx };
    const classList = makeClassList();
    if (expanded) classList.add('pip-expanded');
    return {
      el: { classList, querySelector: (s) => (s === 'canvas.pip-mirror' ? mirror : null) },
      mirror,
      mctx,
    };
  }

  it('copies the y-flipped region of the WebGL canvas into an expanded slot mirror', () => {
    const { el, mirror, mctx } = makeSlot(true);
    const src = { width: 1280, height: 720 };
    const ok = SpaceRenderer.copyPipToMirror(src, el, 560, 442, 408, 262);
    expect(ok).toBe(true);
    expect(mirror.width).toBe(408);
    expect(mirror.height).toBe(262);
    expect(mctx.drawImage).toHaveBeenCalledTimes(1);
    expect(mctx.drawImage).toHaveBeenCalledWith(src, 560, 720 - 442 - 262, 408, 262, 0, 0, 408, 262);
  });

  it('does not mirror non-expanded slots', () => {
    const { el, mctx } = makeSlot(false);
    expect(SpaceRenderer.copyPipToMirror({ width: 1280, height: 720 }, el, 0, 0, 140, 90)).toBe(false);
    expect(mctx.drawImage).not.toHaveBeenCalled();
  });

  it('swallows drawImage errors and fills dark in blackout', () => {
    const bad = makeSlot(true);
    bad.mctx.drawImage.mockImplementation(() => { throw new Error('tainted'); });
    expect(() => SpaceRenderer.copyPipToMirror({ width: 100, height: 100 }, bad.el, 0, 0, 10, 10)).not.toThrow();
    const dark = makeSlot(true);
    expect(SpaceRenderer.copyPipToMirror({ width: 100, height: 100 }, dark.el, 0, 0, 10, 10, { blackout: true })).toBe(true);
    expect(dark.mctx.fillStyle).toBe('#02040a');
    expect(dark.mctx.fillRect).toHaveBeenCalledWith(0, 0, 10, 10);
    expect(dark.mctx.drawImage).not.toHaveBeenCalled();
  });

  it('renderMultiAnglePips3D mirrors only the expanded slot', () => {
    const expanded = makeSlot(true);
    const plain = makeSlot(false);
    for (const s of [expanded, plain]) {
      s.el.getBoundingClientRect = () => ({ left: 100, right: 240, top: 20, bottom: 110, width: 140, height: 90 });
    }
    const gl = {
      setScissorTest: vi.fn(), setViewport: vi.fn(), setScissor: vi.fn(), render: vi.fn(),
      setClearColor: vi.fn(), clear: vi.fn(),
    };
    const fake = {
      webglRenderer: gl,
      canvas: { width: 1280, height: 720, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }) },
      dpr: 1, width: 1280, height: 720, scene: {},
      isExternalBlackoutActive: () => false,
      shipMeshes: new Map(),
      pipCamera: {
        aspect: 1, position: { set() {} }, up: { set() {}, copy() {} },
        updateProjectionMatrix() {}, lookAt() {}, updateMatrixWorld() {},
      },
    };
    const ignoredStern = makeSlot(false);
    ignoredStern.el.getBoundingClientRect = () => ({ left: 100, right: 240, top: 20, bottom: 110, width: 140, height: 90 });
    SpaceRenderer.prototype.renderMultiAnglePips3D.call(fake, [
      { el: expanded.el, view: 'dorsal' },
      { el: plain.el, view: 'side' },
      { el: ignoredStern.el, view: 'stern' },
    ], { team: 'alpha', pos: { x: 0, y: 0, z: 0 } });
    expect(gl.render).toHaveBeenCalledTimes(2);
    expect(expanded.mctx.drawImage).toHaveBeenCalledTimes(1);
    expect(expanded.mctx.drawImage.mock.calls[0][2]).toBe(720 - 610 - 90);
    expect(plain.mctx.drawImage).not.toHaveBeenCalled();
    expect(ignoredStern.mctx.drawImage).not.toHaveBeenCalled();
  });
});

describe('SpaceRenderer.renderArenaMiniMap background', () => {
  it('fills the radar disc with translucent rgba(7, 11, 20, 0.35)', () => {
    const fills = [];
    const ctx = new Proxy({}, {
      get(target, prop) {
        if (prop in target) return target[prop];
        return vi.fn(() => ({ addColorStop: vi.fn() }));
      },
      set(target, prop, value) {
        if (prop === 'fillStyle') fills.push(value);
        target[prop] = value;
        return true;
      },
    });
    const canvas = { width: 360, height: 360, getContext: () => ctx };
    SpaceRenderer.renderArenaMiniMap(canvas, {
      sector: { arenaRadius: 5250 },
      ships: { alpha: { pos: { x: -300, y: 0, z: 0 }, angle: 0, destroyed: false } },
    }, 'alpha');
    expect(fills).toContain('rgba(7, 11, 20, 0.35)');
    expect(fills).not.toContain('#070b14');
  });
});

describe('Helm panel-less HUD markup and CSS', () => {
  const block = (startMarker, endMarker) => {
    const a = html.indexOf(startMarker);
    expect(a).toBeGreaterThan(-1);
    const b = html.indexOf(endMarker, a);
    return html.slice(a, b);
  };

  it('RCS block has no glass-card or SYS-02 header and holds the shield outline', () => {
    const rcs = block('<div class="rcs-panel"', '<!-- Helm Controls');
    expect(html).not.toContain('SYS-02');
    expect(html).not.toMatch(/class="[^"]*rcs-panel[^"]*glass-card/);
    expect(html).not.toMatch(/class="[^"]*glass-card[^"]*rcs-panel/);
    expect(rcs).not.toContain('card-header');
    for (const q of ['fore', 'aft', 'port', 'starboard']) {
      expect(rcs).toMatch(new RegExp(`id="helm-shield-${q}"[^>]*class="helm-shield-arc"`));
    }
    expect(rcs.match(/class="rcs-light/g).length).toBe(10);
    expect(css).toMatch(/\.rcs-panel\s*\{[^}]*background:\s*none/);
    expect(css).toMatch(/\.helm-shield-arc\.offline\s*\{[^}]*stroke-dasharray/);
  });

  it('tracking HUD is panel-less on Helm only', () => {
    expect(block('id="helm-enemy-vector"', '<!-- Flight HUD')).not.toContain('TAC-01');
    expect(html).toMatch(/id="helm-enemy-vector" class="enemy-vector-card"/);
    expect(html).toMatch(/id="weapons-enemy-vector" class="[^"]*glass-card/);
    expect(css).toMatch(/#helm-enemy-vector\s*\{[^}]*background:\s*none/);
    expect(css).toMatch(/\.enemy-vector-card\s*\{[^}]*background:\s*rgba\(11, 15, 25, 0\.85\)/);
  });

  it('radar is a panel-less 360x360 HUD with responsive sizes', () => {
    expect(html).not.toContain('RAD-01');
    expect(html).toMatch(/id="helm-minimap-card" class="helm-minimap-card"/);
    expect(html).toMatch(/id="helm-minimap-canvas" width="360" height="360"/);
    expect(css).toMatch(/#helm-minimap-canvas\s*\{[^}]*width:\s*360px;[^}]*height:\s*360px/);
    expect(css).toMatch(/\.helm-minimap-card\s*\{[^}]*width:\s*360px[^}]*background:\s*none/);
    expect(css).toMatch(/@media \(max-width: 1100px\)[\s\S]*?#helm-minimap-canvas\s*\{\s*width:\s*270px/);
    expect(css).toMatch(/@media \(max-height: 650px\)[\s\S]*?#helm-minimap-canvas\s*\{\s*width:\s*240px/);
  });

  it('PiP slots are tappable buttons with a mirror canvas; base rule keeps Gotcha #18', () => {
    const panel = block('<div id="helm-pip-panel"', '<!-- Helm Enemy Vector');
    for (const k of ['dorsal', 'side']) {
      expect(panel).toMatch(new RegExp(`class="pip-slot" data-pip="${k}" role="button" tabindex="0" aria-pressed="false"[^>]*><canvas class="pip-mirror"`));
    }
    expect(panel).not.toContain('data-pip="stern"');
    expect(css).toMatch(/#helm-pip-panel \.pip-slot\s*\{[^}]*pointer-events:\s*auto/);
    expect(css).toMatch(/#helm-pip-panel \.pip-slot\.pip-expanded\s*\{[^}]*width:\s*408px;[^}]*height:\s*262px/);
    expect(css).toMatch(/#helm-pip-panel\.has-expanded\s*\{[^}]*z-index:\s*160/);
    expect(css).toMatch(/\.pip-slot\.pip-expanded \.pip-mirror\s*\{[^}]*display:\s*block/);
    expect(css).toMatch(/\n\.pip-slot\s*\{[^}]*background:\s*transparent !important[^}]*pointer-events:\s*none/);
  });

  it('contains no emojis in the edited sources', () => {
    const emoji = /\p{Extended_Pictographic}/u;
    expect(emoji.test(html)).toBe(false);
    expect(emoji.test(css)).toBe(false);
  });
});
