import { describe, it, expect, vi, afterEach } from 'vitest';
import { WeaponsController } from '../../public/js/controls-weapons.js';
import { ASTEROID_DETECT_RANGE } from '../../public/js/gunnery-targeting.js';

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

/**
 * Builds a WeaponsController with a fake renderer. `vis.hidden(pos)` returns true when a world
 * position should project outside the camera frustum on this frame.
 */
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

  const vis = { hidden: () => false };
  const renderer = {
    width: 1280,
    height: 720,
    projectWorldToScreen: vi.fn((pos) => {
      const off = vis.hidden(pos);
      return {
        visible: true,
        inFrustum: !off,
        screenX: 640 + (pos.y || 0) * 0.6,
        screenY: 360 + (pos.z || 0) * 0.6,
        screenRadius: 24,
        depth: Math.hypot(pos.x, pos.y, pos.z || 0),
      };
    }),
  };
  const wc = new WeaponsController({ send: () => {}, renderer, myTeam: 'alpha' });
  return { wc, vis };
}

// Corvette alpha at the origin; enemy 900 m away on +Y; asteroids placed per test.
function makeSnap({ enemyPos = { x: 900, y: 100, z: 0 }, targetAvailable = true, asteroids = [] } = {}) {
  return {
    state: 'playing',
    replayActive: false,
    events: [],
    ships: {
      alpha: {
        id: 'alpha',
        team: 'alpha',
        hullClass: 'rocinante',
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
        inNebula: false,
        wormhole: null,
      },
    },
    projectiles: [],
    sector: { asteroids, asteroidFragments: [], ionNebulae: [], munitionsDerelict: null },
  };
}

function rock(id, pos) {
  return { id, pos, vel: { x: 0, y: 0, z: 0 }, radius: 60, hp: 150, maxHp: 150, destroyed: false };
}

const DT = 0.05;

function runFrames(wc, snap, seconds) {
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) wc.updateTargetingOverlay(DT, snap);
}

function acquire(wc, snap, key) {
  for (let i = 0; i < 200; i++) {
    wc.updateTargetingOverlay(DT, snap);
    const t = wc.trackedTargets.get(key);
    if (t?.acquired) return t;
  }
  throw new Error(`target ${key} never acquired`);
}

describe('target lock memory (T1)', () => {
  it('T1.1: an acquired enemy that leaves the frustum for 1 s is kept locked and returns locked', () => {
    const { wc, vis } = createHarness();
    const snap = makeSnap();
    const before = acquire(wc, snap, 'enemy:omega');
    const oldX = before.screenX;
    const oldY = before.screenY;

    vis.hidden = () => true;
    for (let i = 0; i < 20; i++) {
      wc.updateTargetingOverlay(DT, snap);
      const t = wc.trackedTargets.get('enemy:omega');
      expect(t).toBeDefined();
      expect(t.acquired).toBe(true);
      expect(t.acquireProgress).toBe(1);
      expect(t.offscreenGrace).toBeGreaterThan(0);
    }
    // While away it is not hit-testable at its old spot.
    expect(wc.hitTestTarget(oldX, oldY)).toBeNull();

    vis.hidden = () => false;
    wc.updateTargetingOverlay(DT, snap);
    const back = wc.trackedTargets.get('enemy:omega');
    expect(back).toBeDefined();
    expect(back.acquired).toBe(true);
    expect(back.acquireProgress).toBe(1);
    expect(back.offscreenGrace || 0).toBe(0);
    expect(wc.hitTestTarget(back.screenX, back.screenY)).not.toBeNull();
  });

  it('T1.2: a target that was not yet acquired is dropped after 0.3 s off-screen', () => {
    const { wc, vis } = createHarness();
    const snap = makeSnap();
    wc.updateTargetingOverlay(DT, snap);
    expect(wc.trackedTargets.get('enemy:omega')?.acquired).toBe(false);

    vis.hidden = () => true;
    runFrames(wc, snap, 0.2);
    expect(wc.trackedTargets.has('enemy:omega')).toBe(true);
    runFrames(wc, snap, 0.1);
    expect(wc.trackedTargets.has('enemy:omega')).toBe(false);
  });

  it('T1.3: an acquired asteroid beyond the rock detect range, off-screen with no box, is dropped after 0.25 s', () => {
    const { wc, vis } = createHarness();
    const near = rock('r1', { x: 0, y: 3000, z: 0 });
    const snap = makeSnap({ asteroids: [near] });
    acquire(wc, snap, 'asteroid:r1');

    // Push the rock past the corvette's rock detect range (max of ASTEROID_DETECT_RANGE and railgun range).
    const farPos = { x: 0, y: ASTEROID_DETECT_RANGE + 1500, z: 0 };
    const far = { ...snap, sector: { ...snap.sector, asteroids: [rock('r1', farPos)] } };
    vis.hidden = () => true;

    runFrames(wc, far, 0.2);
    expect(wc.trackedTargets.has('asteroid:r1')).toBe(true);
    runFrames(wc, far, 0.1);
    expect(wc.trackedTargets.has('asteroid:r1')).toBe(false);
  });

  it('T1.4: an acquired enemy that stops being a sensor candidate is dropped at once', () => {
    const { wc } = createHarness();
    const snap = makeSnap();
    acquire(wc, snap, 'enemy:omega');

    const lost = makeSnap({ targetAvailable: false });
    wc.updateTargetingOverlay(DT, lost);
    expect(wc.trackedTargets.has('enemy:omega')).toBe(false);
  });
});
