/**
 * Adaptive quality wiring in SpectatorApp (headless): frame cap gate, sampling, event carry-over,
 * the Graphics / Frame-rate selects on /spectate, and the SELECT key guard.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { SpectatorApp } from '../../public/js/spectator.js';
import { frameCapMinIntervalMs, SPECTATE_QUALITY_PREFS_KEY } from '../../public/js/quality-manager.js';

const saved = {};
const TICK_MS = 1000 / 60;

function makeStorage() {
  const data = new Map();
  return {
    data,
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: vi.fn((k, v) => data.set(k, String(v))),
  };
}

function makeSelect(id) {
  const handlers = {};
  return {
    id,
    value: 'auto',
    blur: vi.fn(),
    addEventListener: (type, fn) => { handlers[type] = fn; },
    fire: (type, event) => handlers[type](event),
  };
}

function stubGlobals({ selects = {}, storage = makeStorage() } = {}) {
  for (const k of ['window', 'document', 'WebSocket', 'requestAnimationFrame', 'Audio']) saved[k] = globalThis[k];
  globalThis.window = {
    addEventListener: () => {}, removeEventListener: () => {},
    location: { protocol: 'http:', host: 'localhost:3000', search: '' },
    localStorage: storage,
  };
  globalThis.document = {
    getElementById: (id) => selects[id] || null,
    querySelector: () => null, querySelectorAll: () => [],
    addEventListener: () => {}, hidden: false,
    body: { classList: { add() {}, remove() {}, toggle() {}, contains: () => false } },
  };
  globalThis.requestAnimationFrame = vi.fn(() => 1);
  return storage;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const k of ['window', 'document', 'WebSocket', 'requestAnimationFrame', 'Audio']) {
    if (saved[k] === undefined) delete globalThis[k]; else globalThis[k] = saved[k];
    delete saved[k];
  }
});

const mkShip = (id, x) => ({
  id, team: id, pos: { x, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, angle: 0, pitch: 0, rollAngle: 0,
  hyperspace: { state: 'ready' }, wormhole: { state: 'idle', transitCount: 0 }, destroyed: false,
});
const mkSnap = (tick, x, extra = {}) => ({
  tick, state: 'playing', events: [], players: [],
  ships: { alpha: mkShip('alpha', x), omega: mkShip('omega', 400) },
  projectiles: [], sector: { asteroids: [], asteroidFragments: [], dynamicDebrisChunks: [], debrisChunks: [] },
  ...extra,
});

function makeRenderer(extra = {}) {
  return {
    render: vi.fn(), resize() {}, clearEffects3D() {}, resetBsgReplayCamera() {},
    applyQualitySettings: vi.fn(), ...extra,
  };
}

describe('SpectatorApp quality frame cap', () => {
  it('renders once for back-to-back capped frames and uses real dt across the skipped frames', () => {
    stubGlobals();
    const renderer = makeRenderer();
    const app = new SpectatorApp({ renderer, connectWebSocket: false, initPwa: false });
    app._frameMinIntervalMs = frameCapMinIntervalMs(30);
    app.getActiveRenderSnapshot = () => mkSnap(1, 0);
    app.updateCamera = () => {};
    const clock = vi.spyOn(performance, 'now');

    clock.mockReturnValue(1000); app.renderLoop();
    clock.mockReturnValue(1005); app.renderLoop();
    clock.mockReturnValue(1016); app.renderLoop();
    expect(renderer.render).toHaveBeenCalledTimes(1);

    clock.mockReturnValue(1040); app.renderLoop();
    expect(renderer.render).toHaveBeenCalledTimes(2);
    expect(renderer.render.mock.calls[1][1].dt).toBeCloseTo(0.04, 5);
  });

  it('renders every call for an Object.create instance with no frame cap', () => {
    stubGlobals();
    const app = Object.create(SpectatorApp.prototype);
    const renderer = makeRenderer();
    app.renderer = renderer;
    app.getActiveRenderSnapshot = () => mkSnap(1, 0);
    app.updateCamera = () => {};
    const clock = vi.spyOn(performance, 'now');
    clock.mockReturnValue(1000); app.renderLoop();
    clock.mockReturnValue(1001); app.renderLoop();
    clock.mockReturnValue(1002); app.renderLoop();
    expect(renderer.render).toHaveBeenCalledTimes(3);
    expect(app._frameMinIntervalMs).toBeUndefined();
  });

  it('carries events from a snapshot replaced before any render into the next capped render', () => {
    stubGlobals();
    const renderer = makeRenderer();
    const app = new SpectatorApp({ renderer, connectWebSocket: false, initPwa: false });
    app.applyQuality({ pixelRatio: 1, frameCap: 30, fxScale: 1, backdropEnabled: true });
    const clock = vi.spyOn(performance, 'now');
    const e1 = { type: 'laser_fired', id: 'e1' };
    const e2 = { type: 'laser_fired', id: 'e2' };

    clock.mockReturnValue(1000);
    app.handleSnapshot(mkSnap(10, 0));
    app.renderLoop();
    expect(renderer.render).toHaveBeenCalledTimes(1);

    app.handleSnapshot(mkSnap(11, 1, { events: [e1] }));
    app.handleSnapshot(mkSnap(12, 2, { events: [e2] }));
    clock.mockReturnValue(1100);
    app.renderLoop();
    expect(renderer.render).toHaveBeenCalledTimes(2);
    const events = renderer.render.mock.calls[1][0].events;
    expect(events).toContain(e1);
    expect(events).toContain(e2);
  });

  it('applyQuality pushes tier settings to the renderer and sets the frame gate', () => {
    stubGlobals();
    const renderer = makeRenderer();
    const app = new SpectatorApp({ renderer, connectWebSocket: false, initPwa: false });
    app.applyQuality({ pixelRatio: 0.75, frameCap: 30, fxScale: 0.5, backdropEnabled: true });
    expect(renderer.applyQualitySettings).toHaveBeenLastCalledWith({ pixelRatio: 0.75, fxScale: 0.5, backdropEnabled: true, tier: undefined });
    expect(app._frameMinIntervalMs).toBeCloseTo(frameCapMinIntervalMs(30), 5);
    app.applyQuality({ pixelRatio: 1.5, frameCap: 0, fxScale: 1, backdropEnabled: true });
    expect(app._frameMinIntervalMs).toBe(0);
  });
});

describe('SpectatorApp quality selects and key guard', () => {
  it('a select change saves prefs under the spectator key and applies the tier', () => {
    const graphics = makeSelect('spectate-quality-graphics-select');
    const fps = makeSelect('spectate-quality-fps-select');
    const storage = stubGlobals({
      selects: { 'spectate-quality-graphics-select': graphics, 'spectate-quality-fps-select': fps },
    });
    const renderer = makeRenderer();
    new SpectatorApp({ renderer, connectWebSocket: false, initPwa: false });
    expect(graphics.value).toBe('auto');
    expect(fps.value).toBe('auto');

    graphics.value = 'medium';
    graphics.fire('change', { target: graphics });

    expect(storage.setItem).toHaveBeenCalled();
    const [key, raw] = storage.setItem.mock.calls[storage.setItem.mock.calls.length - 1];
    expect(key).toBe(SPECTATE_QUALITY_PREFS_KEY);
    expect(JSON.parse(raw)).toEqual({ graphics: 'medium', frameRate: 'auto', pips: 'auto' });
    expect(renderer.applyQualitySettings).toHaveBeenLastCalledWith({ pixelRatio: 1.0, fxScale: 0.75, backdropEnabled: true, tier: 'medium' });
    expect(graphics.blur).toHaveBeenCalled();

    fps.value = '30';
    fps.fire('change', { target: fps });
    const last = JSON.parse(storage.setItem.mock.calls[storage.setItem.mock.calls.length - 1][1]);
    expect(last.frameRate).toBe('30');
    expect(last.graphics).toBe('medium');
  });

  it('restores saved prefs into the selects on construction', () => {
    const graphics = makeSelect('spectate-quality-graphics-select');
    const fps = makeSelect('spectate-quality-fps-select');
    const storage = makeStorage();
    storage.data.set(SPECTATE_QUALITY_PREFS_KEY, JSON.stringify({ graphics: 'low', frameRate: '30' }));
    stubGlobals({ selects: { 'spectate-quality-graphics-select': graphics, 'spectate-quality-fps-select': fps }, storage });
    new SpectatorApp({ renderer: makeRenderer(), connectWebSocket: false, initPwa: false });
    expect(graphics.value).toBe('low');
    expect(fps.value).toBe('30');
  });

  it('ArrowUp with a SELECT target does not change the music volume', () => {
    stubGlobals();
    const app = new SpectatorApp({ renderer: makeRenderer(), connectWebSocket: false, initPwa: false });
    const before = app.musicVolume;
    const preventDefault = vi.fn();
    app.handleKeyDown({ key: 'ArrowUp', target: { tagName: 'SELECT' }, preventDefault });
    expect(app.musicVolume).toBe(before);
    expect(preventDefault).not.toHaveBeenCalled();

    app.handleKeyDown({ key: 'ArrowUp', target: { tagName: 'BODY' }, preventDefault });
    expect(app.musicVolume).toBeGreaterThan(before);
  });
});

describe('SpectatorApp vsync-aware cap and FPS-only changes', () => {
  it('renders at 26.7 ms cadence on a 75 Hz feed at a 30 FPS cap', () => {
    stubGlobals();
    const renderer = makeRenderer();
    const app = new SpectatorApp({ renderer, connectWebSocket: false, initPwa: false });
    app.applyQuality({ pixelRatio: 1, frameCap: 30, fxScale: 1, backdropEnabled: true });
    app.getActiveRenderSnapshot = () => mkSnap(1, 0);
    app.updateCamera = () => {};
    const clock = vi.spyOn(performance, 'now');
    for (let i = 0; i < 30; i++) {
      clock.mockReturnValue(1000 + i * (1000 / 75));
      app.renderLoop();
    }
    const n = renderer.render.mock.calls.length;
    expect(n).toBeGreaterThanOrEqual(14);
    expect(n).toBeLessThanOrEqual(16);
  });

  it('an FPS-only change sends only frameRate and keeps an Auto tier that had stepped down', () => {
    const graphics = makeSelect('spectate-quality-graphics-select');
    const fps = makeSelect('spectate-quality-fps-select');
    stubGlobals({ selects: { 'spectate-quality-graphics-select': graphics, 'spectate-quality-fps-select': fps } });
    const app = new SpectatorApp({ renderer: makeRenderer(), connectWebSocket: false, initPwa: false });
    const setPrefs = vi.spyOn(app.quality, 'setPrefs');
    app.quality.tier = 'low';
    fps.value = '30';
    fps.fire('change', { target: fps });
    expect(setPrefs).toHaveBeenLastCalledWith({ frameRate: '30' });
    expect(app.quality.tier).toBe('low');

    graphics.value = 'medium';
    graphics.fire('change', { target: graphics });
    expect(setPrefs).toHaveBeenLastCalledWith({ graphics: 'medium' });
  });
});
