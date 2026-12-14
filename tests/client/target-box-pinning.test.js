import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  WeaponsController,
  drawTargetingOverlay,
  TARGET_BOX_CLOSE_FLASH_SEC,
} from '../../public/js/controls-weapons.js';

const hadDocument = 'document' in globalThis;
const hadWindow = 'window' in globalThis;
const prevDocument = globalThis.document;
const prevWindow = globalThis.window;

afterEach(() => {
  if (hadDocument) globalThis.document = prevDocument;
  else delete globalThis.document;
  if (hadWindow) globalThis.window = prevWindow;
  else delete globalThis.window;
});

function createMockElement(tag = 'div', id = '') {
  const classes = new Set();
  const listeners = new Map();
  const children = [];
  let html = '';
  const el = {
    tagName: tag.toUpperCase(),
    id,
    type: 'button',
    textContent: '',
    disabled: false,
    dataset: {},
    style: {},
    offsetWidth: 236,
    offsetHeight: 220,
    parentNode: null,
    children,
    classList: {
      add: (...cs) => cs.forEach((c) => classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      contains: (c) => classes.has(c),
    },
    appendChild(child) {
      children.push(child);
      child.parentNode = el;
      return child;
    },
    removeChild(child) {
      const i = children.indexOf(child);
      if (i >= 0) children.splice(i, 1);
      child.parentNode = null;
      return child;
    },
    remove() {
      el.parentNode?.removeChild(el);
    },
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    removeEventListener(ev, fn) {
      const arr = listeners.get(ev);
      const i = arr ? arr.indexOf(fn) : -1;
      if (i >= 0) arr.splice(i, 1);
    },
    dispatch(ev, payload = {}) {
      const e = { preventDefault: vi.fn(), stopPropagation: vi.fn(), ...payload };
      for (const fn of listeners.get(ev) || []) fn(e);
      return e;
    },
    querySelector: () => null,
    blur: vi.fn(),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    get innerHTML() { return html; },
    set innerHTML(v) {
      html = String(v);
      if (v === '') children.length = 0;
    },
  };
  return el;
}

function createHarness() {
  const map = new Map();
  for (const id of ['space-canvas', 'weapons-target-canvas', 'weapons-target-boxes', 'weapons-active-orders', 'active-orders-list']) {
    map.set(id, createMockElement('div', id));
  }
  const ctx = {
    clearRect: vi.fn(), setTransform: vi.fn(), save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(),
    closePath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), arc: vi.fn(), stroke: vi.fn(), fill: vi.fn(),
    fillRect: vi.fn(), strokeText: vi.fn(), fillText: vi.fn(), setLineDash: vi.fn(),
  };
  const canvas = map.get('weapons-target-canvas');
  canvas.width = 1280;
  canvas.height = 720;
  canvas.getContext = () => ctx;
  const view = { width: 1280, height: 720 };
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: view.width, height: view.height });

  globalThis.document = {
    activeElement: null,
    getElementById: (id) => map.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => createMockElement(tag),
  };
  globalThis.window = { devicePixelRatio: 1, addEventListener: vi.fn(), removeEventListener: vi.fn() };

  const proj = { visible: true, override: null };
  const renderer = {
    width: 1280,
    height: 720,
    projectWorldToScreen: vi.fn((pos) => {
      const o = proj.override?.(pos);
      if (o) return o;
      return {
        visible: proj.visible,
        inFrustum: proj.visible,
        screenX: 640 + (pos.y || 0) * 0.6,
        screenY: 360 + (pos.z || 0) * 0.6,
        screenRadius: 24,
        depth: Math.hypot(pos.x, pos.y, pos.z || 0),
      };
    }),
  };
  const sent = [];
  const wc = new WeaponsController({ send: (m) => sent.push(m), renderer, myTeam: 'alpha' });
  return { map, ctx, view, proj, renderer, sent, wc, boxesEl: map.get('weapons-target-boxes') };
}

function makeSnap(opts = {}) {
  const {
    angle = 0,
    enemyPos = { x: 900, y: 100, z: 0 },
    enemyDestroyed = false,
    targetAvailable = true,
    derelict = { id: 'depot', pos: { x: 400, y: -200, z: 0 }, hp: 300, maxHp: 300, destroyed: false },
    asteroids = [],
  } = opts;
  return {
    state: 'playing',
    replayActive: false,
    ships: {
      alpha: {
        id: 'alpha',
        team: 'alpha',
        hullClass: 'nebulon_b',
        angle,
        pitch: 0,
        pos: { x: 0, y: 0, z: 0 },
        vel: { x: 0, y: 0, z: 0 },
        hullHp: 1000,
        sensorsOnline: true,
        targetAvailable,
        weaponsOnline: true,
        powerMap: { weapons_laser: 1, weapons_railgun: 1, weapons_torpedo: 1, weapons_flak: 1, coolantMap: { weapons_flak: 1 } },
        weapons: {
          laserHardware: { health: 100 },
          railgunHardware: { health: 100 },
          torpedoHardware: { health: 100 },
          flakHardware: { health: 100 },
          magazine: 6,
          maxMagazine: 8,
          flakCooldown: 0,
          chargeProgress: 0,
        },
      },
      omega: {
        id: 'omega',
        name: 'KRS VANGUARD',
        team: 'omega',
        hullClass: 'nebulon_b',
        pos: enemyPos,
        vel: { x: 0, y: 0, z: 0 },
        hullHp: enemyDestroyed ? 0 : 1000,
        maxHullHp: 1000,
        destroyed: enemyDestroyed,
      },
    },
    projectiles: [],
    sector: { asteroids, asteroidFragments: [], ionNebulae: [], munitionsDerelict: derelict },
  };
}

function frames(wc, snap, n, dt = 0.1) {
  for (let i = 0; i < n; i++) wc.updateTargetingOverlay(dt, snap);
}

function tap(wc, key) {
  const t = wc.trackedTargets.get(key);
  expect(t).toBeDefined();
  return wc.handleCanvasTap(t.screenX, t.screenY);
}

function asteroid(id, y) {
  return { id, pos: { x: 800, y, z: 0 }, vel: { x: 0, y: 0, z: 0 }, radius: 60, hp: 150, maxHp: 150, destroyed: false };
}

describe('pinned target boxes (C1-C12)', () => {
  it('C1: each tapped target gets its own box; reselecting does not move anything', () => {
    const { wc, boxesEl } = createHarness();
    const snap = makeSnap();
    frames(wc, snap, 3);

    tap(wc, 'enemy:omega');
    expect(boxesEl.children).toHaveLength(1);
    const first = wc.openTargetBoxes.get('enemy:omega');
    const firstTransform = first.el.style.transform;
    expect(firstTransform).toMatch(/^translate3d\(/);
    expect(first.el.classList.contains('is-selected-box')).toBe(true);

    tap(wc, 'derelict:depot');
    expect(boxesEl.children).toHaveLength(2);
    const second = wc.openTargetBoxes.get('derelict:depot');
    expect(wc.selectedTargetKey).toBe('derelict:depot');
    expect(second.el.classList.contains('is-selected-box')).toBe(true);
    expect(first.el.classList.contains('is-selected-box')).toBe(false);
    expect(first.el.style.transform).toBe(firstTransform);
    expect(second.el.style.transform).not.toBe(firstTransform);
    expect(first.el.dataset.targetKey).toBe('enemy:omega');

    const secondTransform = second.el.style.transform;
    tap(wc, 'enemy:omega');
    expect(boxesEl.children).toHaveLength(2);
    expect(wc.selectedTargetKey).toBe('enemy:omega');
    expect(first.el.classList.contains('is-selected-box')).toBe(true);
    expect(first.el.style.transform).toBe(firstTransform);
    expect(second.el.style.transform).toBe(secondTransform);
    wc.destroy();
  });

  it('C2: boxes do not follow their targets', () => {
    const { wc } = createHarness();
    frames(wc, makeSnap(), 3);
    tap(wc, 'enemy:omega');
    const view = wc.openTargetBoxes.get('enemy:omega');
    const before = view.el.style.transform;
    for (let i = 0; i < 10; i++) {
      frames(wc, makeSnap({ enemyPos: { x: 900, y: 100 - i * 30, z: i * 10 } }), 1, 0.05);
    }
    expect(view.el.style.transform).toBe(before);
    wc.destroy();
  });

  it('C3: tapping empty space keeps boxes and selection', () => {
    const { wc, boxesEl } = createHarness();
    const snap = makeSnap();
    frames(wc, snap, 3);
    tap(wc, 'enemy:omega');
    tap(wc, 'derelict:depot');
    expect(wc.handleCanvasTap(5, 700)).toBeNull();
    expect(boxesEl.children).toHaveLength(2);
    expect(wc.selectedTargetKey).toBe('derelict:depot');
    expect(wc.openTargetBoxes.size).toBe(2);
    wc.destroy();
  });

  it('C4: an off-screen target in front keeps its box, loses its connector and keeps updating', () => {
    const { wc, ctx, proj, boxesEl } = createHarness();
    frames(wc, makeSnap(), 12);
    tap(wc, 'enemy:omega');
    frames(wc, makeSnap(), 1);
    ctx.lineTo.mockClear();
    frames(wc, makeSnap(), 1);
    const visibleLines = ctx.lineTo.mock.calls.length;

    proj.visible = false;
    for (let i = 0; i < 20; i++) {
      frames(wc, makeSnap({ enemyPos: { x: 900 + i * 10, y: 100, z: 0 } }), 1, 0.1);
    }
    expect(boxesEl.children).toHaveLength(1);
    expect(wc.openTargetBoxes.get('enemy:omega').closing).toBeNull();
    const tracked = wc.trackedTargets.get('enemy:omega');
    expect(tracked).toBeDefined();
    expect(tracked.offscreenGrace).toBeGreaterThan(0);
    expect(tracked.distance).toBeCloseTo(Math.hypot(900 + 19 * 10, 100, 0), 3);
    expect(wc._getBoxLinks()).toHaveLength(0);

    ctx.lineTo.mockClear();
    frames(wc, makeSnap({ enemyPos: { x: 1090, y: 100, z: 0 } }), 1);
    expect(ctx.lineTo.mock.calls.length).toBeLessThan(visibleLines);
    wc.destroy();
  });

  it('C5: destroyed targets flash red, then the box is removed', () => {
    const { wc, boxesEl } = createHarness();
    frames(wc, makeSnap(), 3);
    tap(wc, 'enemy:omega');
    tap(wc, 'derelict:depot');
    const enemyView = wc.openTargetBoxes.get('enemy:omega');
    const enemyEl = enemyView.el;

    const destroyed = makeSnap({
      enemyDestroyed: true,
      derelict: { id: 'depot', pos: { x: 400, y: -200, z: 0 }, hp: 0, maxHp: 300, destroyed: true },
    });
    frames(wc, destroyed, 1, 0.1);
    expect(enemyEl.classList.contains('target-box-flashing')).toBe(true);
    expect(enemyEl.classList.contains('target-box-flash-destroyed')).toBe(true);
    expect(wc.openTargetBoxes.get('derelict:depot').el.classList.contains('target-box-flash-destroyed')).toBe(true);
    expect(wc.selectedTargetKey).toBeNull();

    frames(wc, destroyed, 3, 0.1);
    expect(wc.openTargetBoxes.has('enemy:omega')).toBe(true);
    frames(wc, destroyed, 1, 0.1);
    expect(TARGET_BOX_CLOSE_FLASH_SEC).toBeCloseTo(0.36, 5);
    expect(wc.openTargetBoxes.has('enemy:omega')).toBe(false);
    expect(wc.openTargetBoxes.has('derelict:depot')).toBe(false);
    expect(boxesEl.children).toHaveLength(0);
    wc.destroy();
  });

  it('C6: a target hidden from sensors flashes out-of-view and is removed', () => {
    const { wc, boxesEl } = createHarness();
    frames(wc, makeSnap(), 3);
    tap(wc, 'enemy:omega');
    tap(wc, 'derelict:depot');
    const enemyEl = wc.openTargetBoxes.get('enemy:omega').el;

    const hidden = makeSnap({ targetAvailable: false });
    frames(wc, hidden, 1, 0.1);
    expect(enemyEl.classList.contains('target-box-flashing')).toBe(true);
    expect(enemyEl.classList.contains('target-box-flash-out-of-view')).toBe(true);
    expect(enemyEl.classList.contains('target-box-flash-destroyed')).toBe(false);
    // The derelict is still detected, so its box stays
    expect(wc.openTargetBoxes.get('derelict:depot').closing).toBeNull();
    frames(wc, hidden, 3, 0.1);
    expect(wc.openTargetBoxes.has('enemy:omega')).toBe(true);
    frames(wc, hidden, 1, 0.1);
    expect(wc.openTargetBoxes.has('enemy:omega')).toBe(false);
    expect(boxesEl.children).toHaveLength(1);
    wc.destroy();
  });

  // Target behind the gunner's camera: the real renderer reports depth <= 0 (not visible).
  const behindCamera = (proj) => {
    proj.override = (pos) => (pos.x === 900 && pos.y === 100
      ? { visible: false, inFrustum: false, screenX: -9999, screenY: -9999, screenRadius: 0, depth: -900 }
      : null);
  };

  it('C7: a target in the ship rear AND behind the gunner camera for 0.5 s closes its box; rear-opened boxes survive until they cross', () => {
    const bearing = Math.atan2(100, 900);
    const behindAngle = bearing - (120 * Math.PI) / 180;

    {
      const { wc, proj } = createHarness();
      frames(wc, makeSnap(), 3);
      tap(wc, 'enemy:omega');
      const el = wc.openTargetBoxes.get('enemy:omega').el;
      behindCamera(proj);
      frames(wc, makeSnap({ angle: behindAngle }), 4, 0.1);
      expect(wc.openTargetBoxes.get('enemy:omega').closing).toBeNull();
      frames(wc, makeSnap({ angle: behindAngle }), 1, 0.1);
      expect(el.classList.contains('target-box-flash-out-of-view')).toBe(true);
      frames(wc, makeSnap({ angle: behindAngle }), 4, 0.1);
      expect(wc.openTargetBoxes.has('enemy:omega')).toBe(false);
      wc.destroy();
    }

    {
      const { wc, proj } = createHarness();
      const rear = makeSnap({ angle: behindAngle });
      frames(wc, rear, 3);
      tap(wc, 'enemy:omega');
      behindCamera(proj);
      frames(wc, rear, 10, 0.1);
      expect(wc.openTargetBoxes.get('enemy:omega').closing).toBeNull();

      frames(wc, makeSnap({ angle: 0 }), 1, 0.1);
      expect(wc.openTargetBoxes.get('enemy:omega').wasInFront).toBe(true);
      expect(wc.openTargetBoxes.get('enemy:omega').closing).toBeNull();
      frames(wc, rear, 5, 0.1);
      expect(wc.openTargetBoxes.get('enemy:omega').closing).not.toBeNull();
      wc.destroy();
    }
  });

  it('C7b: the hull turning away never closes the box of a target the gunner is looking at', () => {
    const bearing = Math.atan2(100, 900);
    const { wc } = createHarness();
    frames(wc, makeSnap(), 3);
    tap(wc, 'enemy:omega');
    // Gunner keeps the camera on the enemy (default mock: on screen, depth > 0) while the helm
    // swings the nose 120 and then 180 degrees away for several seconds.
    frames(wc, makeSnap({ angle: bearing - (120 * Math.PI) / 180 }), 30, 0.1);
    frames(wc, makeSnap({ angle: bearing + Math.PI }), 30, 0.1);
    expect(wc.openTargetBoxes.get('enemy:omega').closing).toBeNull();
    wc.destroy();
  });

  it('C7c: a target flickering across the beam (shorter than the dwell) keeps its box', () => {
    const bearing = Math.atan2(100, 900);
    const { wc, proj } = createHarness();
    frames(wc, makeSnap(), 3);
    tap(wc, 'enemy:omega');
    behindCamera(proj);
    for (let i = 0; i < 10; i++) {
      frames(wc, makeSnap({ angle: bearing - (95 * Math.PI) / 180 }), 4, 0.1); // 0.4 s just behind
      frames(wc, makeSnap({ angle: bearing - (85 * Math.PI) / 180 }), 1, 0.1); // back in front
    }
    expect(wc.openTargetBoxes.get('enemy:omega').closing).toBeNull();
    wc.destroy();
  });

  function openFive() {
    const h = createHarness();
    const snap = makeSnap({ asteroids: [asteroid('a1', -420), asteroid('a2', -300), asteroid('a3', 300)] });
    frames(h.wc, snap, 3);
    for (const key of ['enemy:omega', 'derelict:depot', 'asteroid:a1', 'asteroid:a2', 'asteroid:a3']) {
      tap(h.wc, key);
    }
    h.snap = snap;
    return h;
  }

  it('C8: rearrangement waits for a mouse hover to end; touch hover does not block', () => {
    {
      const h = openFive();
      const { wc } = h;
      const a1 = wc.openTargetBoxes.get('asteroid:a1');
      const a3 = wc.openTargetBoxes.get('asteroid:a3');
      expect(a1.side).toBe('left');
      expect(a1.column).toBe(0);
      expect(a3.side).toBe('left');
      expect(a3.column).toBe(1);
      const before = a3.el.style.transform;

      a3.el.dispatch('pointerenter', { pointerType: 'mouse' });
      wc.closeTargetBox('asteroid:a1');
      expect(wc._boxRearrangePending).toBe(true);
      expect(a3.el.style.transform).toBe(before);
      frames(wc, h.snap, 2, 0.016);
      expect(a3.el.style.transform).toBe(before);
      expect(wc._boxRearrangePending).toBe(true);

      a3.el.dispatch('pointerleave', { pointerType: 'mouse' });
      frames(wc, h.snap, 1, 0.016);
      expect(a3.column).toBe(0);
      expect(a3.side).toBe('left');
      expect(a3.el.style.transform).not.toBe(before);
      expect(wc._boxRearrangePending).toBe(false);
      wc.destroy();
    }

    {
      const h = openFive();
      const { wc } = h;
      const a3 = wc.openTargetBoxes.get('asteroid:a3');
      a3.el.dispatch('pointerenter', { pointerType: 'touch' });
      wc.closeTargetBox('asteroid:a1');
      expect(a3.column).toBe(0);
      expect(wc._boxRearrangePending).toBe(false);
      wc.destroy();
    }
  });

  it('C9: nothing is rearranged when it would not reduce the number of columns', () => {
    const { wc } = createHarness();
    frames(wc, makeSnap(), 3);
    tap(wc, 'enemy:omega');
    tap(wc, 'derelict:depot');
    const enemy = wc.openTargetBoxes.get('enemy:omega');
    const depot = wc.openTargetBoxes.get('derelict:depot');
    expect(enemy.side).toBe(depot.side);
    expect(enemy.column).toBe(0);
    expect(depot.column).toBe(0);
    const before = depot.el.style.transform;
    wc.closeTargetBox('enemy:omega');
    frames(wc, makeSnap(), 2, 0.016);
    expect(depot.el.style.transform).toBe(before);
    expect(wc._boxRearrangePending).toBe(false);
    wc.destroy();
  });

  it('C10: Escape closes only the selected box, X closes another, and [1] targets the selected box', () => {
    const { wc, sent, boxesEl } = createHarness();
    const snap = makeSnap();
    frames(wc, snap, 12);
    tap(wc, 'enemy:omega');
    tap(wc, 'derelict:depot');

    wc.handleKeyDown({ code: 'Digit1', preventDefault: vi.fn() });
    expect(sent.some((m) => m.laserOrder && m.laserOrder.targetId === 'depot')).toBe(true);
    sent.length = 0;
    tap(wc, 'enemy:omega');
    wc.handleKeyDown({ code: 'Digit1', preventDefault: vi.fn() });
    expect(sent.some((m) => m.laserOrder && m.laserOrder.targetId === 'omega')).toBe(true);

    wc.handleKeyDown({ code: 'Escape', preventDefault: vi.fn() });
    expect(wc.selectedTargetKey).toBeNull();
    expect(wc.openTargetBoxes.has('enemy:omega')).toBe(false);
    expect(wc.openTargetBoxes.has('derelict:depot')).toBe(true);
    expect(boxesEl.children).toHaveLength(1);

    // Closing a box never cancels active fire orders
    expect(wc._isTargetInActiveOrders('enemy:omega')).toBe(true);

    wc.openTargetBoxes.get('derelict:depot').closeBtn.dispatch('click');
    expect(wc.openTargetBoxes.size).toBe(0);
    expect(boxesEl.children).toHaveLength(0);
    wc.destroy();
  });

  it('C11: clearTargetingOverlay removes every box immediately without a flash', () => {
    const { wc, boxesEl } = createHarness();
    frames(wc, makeSnap(), 3);
    tap(wc, 'enemy:omega');
    tap(wc, 'derelict:depot');
    expect(boxesEl.children).toHaveLength(2);
    wc.clearTargetingOverlay();
    expect(boxesEl.children).toHaveLength(0);
    expect(wc.openTargetBoxes.size).toBe(0);
    expect(wc.selectedTargetKey).toBeNull();
    wc.destroy();
  });

  it('C11b: without document.createElement only state is kept (no DOM, no crash)', () => {
    const { wc } = createHarness();
    delete globalThis.document.createElement;
    frames(wc, makeSnap(), 3);
    tap(wc, 'enemy:omega');
    const view = wc.openTargetBoxes.get('enemy:omega');
    expect(view).toBeDefined();
    expect(view.el).toBeNull();
    expect(wc.selectedTargetKey).toBe('enemy:omega');
    wc.destroy();
  });

  it('C12: drawTargetingOverlay draws one connector per boxLink and still supports the legacy boxRect', () => {
    const run = (opts) => {
      let lines = 0;
      const ctx = {
        clearRect: vi.fn(), save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), closePath: vi.fn(),
        moveTo: vi.fn(), lineTo: vi.fn(() => { lines++; }), arc: vi.fn(), stroke: vi.fn(), fill: vi.fn(),
        fillRect: vi.fn(), strokeText: vi.fn(), fillText: vi.fn(), setLineDash: vi.fn(),
      };
      drawTargetingOverlay(ctx, 1280, 720, {
        targets: [
          { key: 'enemy:omega', type: 'enemy', id: 'omega', label: 'E', distance: 900, screenX: 640, screenY: 300, pentagonRadius: 30, acquireProgress: 0.5, acquired: false, spinAngle: 0 },
          { key: 'derelict:depot', type: 'derelict', id: 'depot', label: 'D', distance: 400, screenX: 500, screenY: 400, pentagonRadius: 30, acquireProgress: 0.5, acquired: false, spinAngle: 0 },
        ],
        ...opts,
      });
      return lines;
    };
    const base = run({});
    const two = run({
      boxLinks: [
        { key: 'enemy:omega', rect: { left: 790, top: 12, width: 236, height: 220 }, side: 'right', selected: true },
        { key: 'derelict:depot', rect: { left: 12, top: 108, width: 236, height: 220 }, side: 'left', selected: false },
      ],
    });
    expect(two - base).toBe(4);
    const legacy = run({ selectedKey: 'enemy:omega', boxRect: { left: 790, top: 12, width: 236, height: 220 } });
    expect(legacy - base).toBe(2);
  });

  it('repacks boxes on resize and keeps them on screen', () => {
    const { wc, view } = createHarness();
    frames(wc, makeSnap(), 3);
    tap(wc, 'enemy:omega');
    tap(wc, 'derelict:depot');
    view.width = 1000;
    view.height = 700;
    frames(wc, makeSnap(), 1, 0.016);
    for (const v of wc.openTargetBoxes.values()) {
      expect(v.left).toBeGreaterThanOrEqual(0);
      expect(v.left + 236).toBeLessThanOrEqual(1000);
    }
    wc.destroy();
  });
});
