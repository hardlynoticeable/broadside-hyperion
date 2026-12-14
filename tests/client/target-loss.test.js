import { describe, it, expect, vi, afterEach } from 'vitest';
import { WeaponsController } from '../../public/js/controls-weapons.js';
import {
  collectTargetOccluders,
  findTargetOccluder,
  TARGET_OCCLUSION_LOSS_SEC,
  TARGET_OCCLUSION_RADIUS_SCALE,
  FRAGMENT_OCCLUSION_RADIUS_SCALE,
} from '../../public/js/gunnery-targeting.js';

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
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1280, height: 720 });

  globalThis.document = {
    activeElement: null,
    getElementById: (id) => map.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => createMockElement(tag),
  };
  globalThis.window = { devicePixelRatio: 1, addEventListener: vi.fn(), removeEventListener: vi.fn() };

  const renderer = {
    width: 1280,
    height: 720,
    projectWorldToScreen: vi.fn((pos) => ({
      visible: true,
      inFrustum: true,
      screenX: 640 + (pos.y || 0) * 0.6,
      screenY: 360 + (pos.z || 0) * 0.6,
      screenRadius: 24,
      depth: Math.hypot(pos.x, pos.y, pos.z || 0),
    })),
  };
  const wc = new WeaponsController({ send: () => {}, renderer, myTeam: 'alpha' });
  return { wc };
}

// Enemy at (900, 100); a rock at (450, 50) with radius 60 sits right on the line of sight.
const COVER = { id: 'cover', pos: { x: 450, y: 50, z: 0 }, vel: { x: 0, y: 0, z: 0 }, radius: 60, hp: 150, maxHp: 150, destroyed: false };
const COVER_AWAY = { ...COVER, pos: { x: 450, y: 600, z: 0 } };

function makeSnap(opts = {}) {
  const {
    enemyPos = { x: 900, y: 100, z: 0 },
    targetAvailable = true,
    enemyInNebula = false,
    enemyWormhole = null,
    asteroids = [],
    fragments = [],
    events = [],
  } = opts;
  return {
    state: 'playing',
    replayActive: false,
    events,
    ships: {
      alpha: {
        id: 'alpha',
        team: 'alpha',
        hullClass: 'nebulon_b',
        angle: 0,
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
        hullHp: 1000,
        maxHullHp: 1000,
        destroyed: false,
        inNebula: enemyInNebula,
        wormhole: enemyWormhole,
      },
    },
    projectiles: [],
    sector: { asteroids, asteroidFragments: fragments, ionNebulae: [], munitionsDerelict: null },
  };
}

function frames(wc, snap, seconds, dt = 0.1) {
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) wc.updateTargetingOverlay(dt, snap);
}

function openBox(wc, key) {
  const t = wc.trackedTargets.get(key);
  expect(t).toBeDefined();
  wc.handleCanvasTap(t.screenX, t.screenY);
  expect(wc.openTargetBoxes.has(key)).toBe(true);
  return wc.openTargetBoxes.get(key).el;
}

describe('findTargetOccluder / collectTargetOccluders (pure)', () => {
  const from = { x: 0, y: 0, z: 0 };
  const target = { key: 'enemy:omega', pos: { x: 1000, y: 0, z: 0 } };
  const rock = (key, x, y, z, radius) => ({ key, pos: { x, y, z }, radius });

  it('O1: a sphere straddling the line between observer and target blocks it', () => {
    expect(findTargetOccluder(from, target, [rock('asteroid:a', 500, 20, 0, 60)])?.key).toBe('asteroid:a');
  });

  it('O2: a sphere off the line, or only grazing it within the shrink margin, does not block', () => {
    expect(findTargetOccluder(from, target, [rock('asteroid:a', 500, 200, 0, 60)])).toBeNull();
    const grazing = 60 * TARGET_OCCLUSION_RADIUS_SCALE + 1;
    expect(findTargetOccluder(from, target, [rock('asteroid:a', 500, grazing, 0, 60)])).toBeNull();
  });

  it('O3: the target itself, a rock beyond the target, and a rock behind the observer never block', () => {
    expect(findTargetOccluder(from, { key: 'asteroid:a', pos: { x: 500, y: 0, z: 0 } }, [rock('asteroid:a', 500, 0, 0, 60)])).toBeNull();
    expect(findTargetOccluder(from, target, [rock('asteroid:b', 1400, 0, 0, 60)])).toBeNull();
    expect(findTargetOccluder(from, target, [rock('asteroid:c', -300, 0, 0, 60)])).toBeNull();
  });

  it('O4: cover that contains the observer or the target centre is ignored (touching is not hiding)', () => {
    expect(findTargetOccluder(from, target, [rock('asteroid:a', 30, 0, 0, 60)])).toBeNull();
    expect(findTargetOccluder(from, target, [rock('asteroid:b', 980, 0, 0, 60)])).toBeNull();
  });

  it('O5: occlusion works in 3D (a rock above the line does not block, one on it does)', () => {
    const t3 = { key: 'enemy:omega', pos: { x: 1000, y: 0, z: 400 } };
    expect(findTargetOccluder(from, t3, [rock('asteroid:a', 500, 0, 200, 60)])?.key).toBe('asteroid:a');
    expect(findTargetOccluder(from, t3, [rock('asteroid:a', 500, 0, 0, 60)])).toBeNull();
  });

  it('O6: occluders are intact asteroids, medium fragments and the intact derelict, keyed like targets', () => {
    const occ = collectTargetOccluders({
      sector: {
        asteroids: [{ id: 'a1', pos: { x: 1, y: 0, z: 0 }, radius: 50 }, { id: 'a2', pos: { x: 2, y: 0, z: 0 }, radius: 50, destroyed: true }],
        asteroidFragments: [{ id: 'f1', pos: { x: 3, y: 0, z: 0 }, radius: 20 }, { id: 'f2', pos: { x: 4, y: 0, z: 0 }, radius: 20, destroyed: true }],
        munitionsDerelict: { id: 'depot', pos: { x: 5, y: 0, z: 0 } },
      },
    });
    expect(occ.map((o) => o.key)).toEqual(['asteroid:a1', 'fragment:f1', 'derelict:depot']);
    expect(occ[2].radius).toBeGreaterThan(0);
    expect(collectTargetOccluders({ sector: { munitionsDerelict: { id: 'd', pos: { x: 0, y: 0, z: 0 }, destroyed: true } } })).toEqual([]);
  });

  it('O7: fragments block only with their solid core (0.74 x radius); asteroids keep the 0.9 rim shrink', () => {
    expect(FRAGMENT_OCCLUSION_RADIUS_SCALE).toBeCloseTo(0.74, 5);
    const occFor = (kind, offset) => collectTargetOccluders({
      sector: kind === 'fragment'
        ? { asteroidFragments: [{ id: 'f', pos: { x: 500, y: offset, z: 0 }, radius: 100 }] }
        : { asteroids: [{ id: 'a', pos: { x: 500, y: offset, z: 0 }, radius: 100 }] },
    });
    // A line passing 80 m from the centre: inside an asteroid's 90 m, outside a fragment's 74 m core.
    expect(findTargetOccluder(from, target, occFor('asteroid', 80))?.key).toBe('asteroid:a');
    expect(findTargetOccluder(from, target, occFor('fragment', 80))).toBeNull();
    // Through the fragment's core it still blocks.
    expect(findTargetOccluder(from, target, occFor('fragment', 60))?.key).toBe('fragment:f');
  });
});

describe('gunnery target loss and reacquisition', () => {
  it('L1: a target behind cover keeps its box for 2 s, then is lost (amber flash, pentagon gone)', () => {
    const { wc } = createHarness();
    frames(wc, makeSnap(), 1.0);
    const el = openBox(wc, 'enemy:omega');

    const covered = makeSnap({ asteroids: [COVER] });
    frames(wc, covered, TARGET_OCCLUSION_LOSS_SEC - 0.1);
    expect(wc.openTargetBoxes.get('enemy:omega')?.closing).toBeFalsy();
    expect(wc.trackedTargets.has('enemy:omega')).toBe(true);

    frames(wc, covered, 0.2);
    expect(wc.trackedTargets.has('enemy:omega')).toBe(false);
    expect(el.classList.contains('target-box-flash-out-of-view')).toBe(true);
    expect(el.classList.contains('target-box-flash-destroyed')).toBe(false);

    frames(wc, covered, 0.5);
    expect(wc.openTargetBoxes.has('enemy:omega')).toBe(false);
  });

  it('L2: a lost target stays lost while still behind cover, then reacquires from zero when back in sight', () => {
    const { wc } = createHarness();
    frames(wc, makeSnap(), 1.0);
    openBox(wc, 'enemy:omega');
    frames(wc, makeSnap({ asteroids: [COVER] }), 5.0);
    expect(wc.trackedTargets.has('enemy:omega')).toBe(false);

    const clear = makeSnap({ asteroids: [COVER_AWAY] });
    wc.updateTargetingOverlay(0.1, clear);
    const t = wc.trackedTargets.get('enemy:omega');
    expect(t).toBeDefined();
    expect(t.acquired).toBe(false);
    expect(t.acquireProgress).toBeLessThan(0.2);
    expect(wc.openTargetBoxes.has('enemy:omega')).toBe(false);

    frames(wc, clear, 1.0);
    expect(wc.trackedTargets.get('enemy:omega').acquired).toBe(true);
  });

  it('L3: short breaks in cover reset the timer, so repeated brief occlusions never lose the target', () => {
    const { wc } = createHarness();
    frames(wc, makeSnap(), 1.0);
    openBox(wc, 'enemy:omega');
    for (let i = 0; i < 4; i++) {
      frames(wc, makeSnap({ asteroids: [COVER] }), 1.5);
      frames(wc, makeSnap({ asteroids: [COVER_AWAY] }), 0.2);
    }
    expect(wc.trackedTargets.get('enemy:omega')?.acquired).toBe(true);
    expect(wc.openTargetBoxes.get('enemy:omega')?.closing).toBeFalsy();
  });

  it('L4: occlusion also drops targets without a box (pentagon only)', () => {
    const { wc } = createHarness();
    frames(wc, makeSnap(), 1.0);
    expect(wc.trackedTargets.has('enemy:omega')).toBe(true);
    frames(wc, makeSnap({ asteroids: [COVER] }), TARGET_OCCLUSION_LOSS_SEC + 0.3);
    expect(wc.trackedTargets.has('enemy:omega')).toBe(false);
    // The cover rock itself is still a target.
    expect(wc.trackedTargets.has('asteroid:cover')).toBe(true);
  });

  it('L5: a fragment swallowed by a wormhole closes as hidden (not destroyed) and reacquires on exit', () => {
    const { wc } = createHarness();
    const frag = { id: 'f1', pos: { x: 600, y: -400, z: 0 }, vel: { x: 0, y: 0, z: 0 }, radius: 22, hp: 50, maxHp: 50 };
    frames(wc, makeSnap({ fragments: [frag] }), 1.0);
    const el = openBox(wc, 'fragment:f1');

    const enter = { type: 'debris_wormhole_enter', transitId: 1, debrisId: 'f1', debrisKind: 'fragment', pos: frag.pos };
    wc.updateTargetingOverlay(0.1, makeSnap({ events: [enter] }));
    expect(el.classList.contains('target-box-flash-out-of-view')).toBe(true);
    expect(el.classList.contains('target-box-flash-destroyed')).toBe(false);
    frames(wc, makeSnap(), 3.0);
    expect(wc.openTargetBoxes.has('fragment:f1')).toBe(false);

    const out = { ...frag, pos: { x: 700, y: -500, z: 0 } };
    const exit = { type: 'debris_wormhole_exit', transitId: 1, debrisId: 'f1', debrisKind: 'fragment', pos: out.pos };
    wc.updateTargetingOverlay(0.1, makeSnap({ fragments: [out], events: [exit] }));
    const t = wc.trackedTargets.get('fragment:f1');
    expect(t).toBeDefined();
    expect(t.acquired).toBe(false);
  });

  it('L6: control: a fragment that vanishes without a wormhole event still closes as destroyed', () => {
    const { wc } = createHarness();
    const frag = { id: 'f2', pos: { x: 600, y: -400, z: 0 }, vel: { x: 0, y: 0, z: 0 }, radius: 22, hp: 50, maxHp: 50 };
    frames(wc, makeSnap({ fragments: [frag] }), 1.0);
    const el = openBox(wc, 'fragment:f2');
    wc.updateTargetingOverlay(0.1, makeSnap());
    expect(el.classList.contains('target-box-flash-destroyed')).toBe(true);
  });

  it('L7: an enemy entering an ion cloud is lost and reacquires from zero after leaving it', () => {
    const { wc } = createHarness();
    frames(wc, makeSnap(), 1.0);
    const el = openBox(wc, 'enemy:omega');
    frames(wc, makeSnap({ targetAvailable: false, enemyInNebula: true }), 3.0);
    expect(el.classList.contains('target-box-flash-out-of-view')).toBe(true);
    expect(wc.trackedTargets.has('enemy:omega')).toBe(false);

    wc.updateTargetingOverlay(0.1, makeSnap());
    expect(wc.trackedTargets.get('enemy:omega')?.acquired).toBe(false);
    frames(wc, makeSnap(), 1.0);
    expect(wc.trackedTargets.get('enemy:omega')?.acquired).toBe(true);
  });

  it('L8: an enemy in wormhole transit is lost and reacquires from zero after it exits', () => {
    const { wc } = createHarness();
    frames(wc, makeSnap(), 1.0);
    const el = openBox(wc, 'enemy:omega');
    frames(wc, makeSnap({ targetAvailable: false, enemyWormhole: { state: 'transit' } }), 4.5);
    expect(el.classList.contains('target-box-flash-out-of-view')).toBe(true);
    expect(wc.trackedTargets.has('enemy:omega')).toBe(false);

    wc.updateTargetingOverlay(0.1, makeSnap({ enemyPos: { x: 1500, y: -300, z: 0 }, enemyWormhole: { state: 'idle' } }));
    expect(wc.trackedTargets.get('enemy:omega')?.acquired).toBe(false);
  });
});
