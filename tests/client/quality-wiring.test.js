/**
 * Bridge client adaptive-quality wiring: frame cap gate, sampling rules, PiP gating,
 * event carry-over, settings selects and construction safety.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { BroadsideClient } from '../../public/js/main.js';
import { SpaceRenderer } from '../../public/js/renderer.js';
import { TICK_MS } from '../../public/js/snapshot-interpolator.js';
import { QUALITY_PREFS_KEY } from '../../public/js/quality-manager.js';

const saved = {};
let docState;
function stubGlobals({ lobbyOpen = false, hidden = false, extraEls = {} } = {}) {
  for (const k of ['window', 'document', 'WebSocket', 'requestAnimationFrame']) saved[k] = globalThis[k];
  globalThis.window = { addEventListener: () => {}, removeEventListener: () => {}, location: { protocol: 'http:', host: 'localhost:3000', search: '' } };
  docState = { classes: new Set() };
  const lobby = { classList: { contains: (c) => lobbyOpen && c === 'active' }, style: {} };
  globalThis.document = {
    hidden,
    getElementById: (id) => (id === 'lobby-overlay' ? lobby : extraEls[id] || null),
    querySelector: () => null, querySelectorAll: () => [],
    addEventListener: () => {},
    body: {
      classList: {
        add: (c) => docState.classes.add(c), remove: (c) => docState.classes.delete(c),
        toggle: (c, on) => { if (on) docState.classes.add(c); else docState.classes.delete(c); },
        contains: (c) => docState.classes.has(c),
      },
    },
  };
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const k of Object.keys(saved)) {
    if (saved[k] === undefined) delete globalThis[k]; else globalThis[k] = saved[k];
    delete saved[k];
  }
});

const mkShip = (id, x, extra = {}) => ({
  id, team: id, pos: { x, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, angle: 0, pitch: 0, rollAngle: 0,
  hyperspace: { state: 'ready' }, wormhole: { state: 'idle', transitCount: 0 }, destroyed: false, ...extra,
});
const mkSnap = (tick, extra = {}, shipExtra = {}) => ({
  tick, state: 'playing', events: [], players: [],
  ships: { alpha: mkShip('alpha', 0, shipExtra), omega: mkShip('omega', 400) },
  projectiles: [], sector: { asteroids: [], asteroidFragments: [], dynamicDebrisChunks: [], debrisChunks: [] },
  ...extra,
});
const memStorage = (initial) => {
  const data = { ...(initial || {}) };
  return { getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = String(v); }, data };
};

function setup({ prefs, station = 'helm', webgl = true, lobbyOpen = false, hidden = false, snap, clientOpts = {} } = {}) {
  stubGlobals({ lobbyOpen, hidden });
  let loop = null;
  globalThis.requestAnimationFrame = (cb) => { loop = cb; return 1; };
  const storage = memStorage(prefs ? { [QUALITY_PREFS_KEY]: JSON.stringify(prefs) } : {});
  const client = new BroadsideClient({
    wsUrl: 'ws://127.0.0.1:9999/ws', autoConnect: false, bindDOM: false, autoStartLoop: false,
    qualityStorage: storage, isTablet: false, ...clientOpts,
  });
  const s1 = snap || mkSnap(10);
  client.interpolator.reset();
  client.interpolator.push(s1, s1.tick, s1.tick * TICK_MS);
  client.currentSnapshot = s1;
  client.team = 'alpha';
  client.station = station;
  client.activeStation = station;
  client.renderer = { render: vi.fn(), resize() {}, width: 1, height: 1, canvas: null };
  if (webgl) client.renderer.webglRenderer = {};
  client.helm = { step: vi.fn(), setExpandedPip: vi.fn() };
  client.running = true;
  vi.spyOn(SpaceRenderer, 'renderArenaMiniMap').mockImplementation(() => {});
  client.startLoop();
  return { client, loop: (t) => loop(t), storage };
}

describe('quality wiring: frame cap', () => {
  it('renders every second 16.67 ms rAF frame at 30 FPS and passes ~0.033 s to helm.step', () => {
    const { client, loop } = setup({ prefs: { graphics: 'auto', frameRate: '30', pips: 'auto' } });
    expect(client._frameMinIntervalMs).toBeGreaterThan(0);
    let t = performance.now() + 1000;
    for (let i = 0; i < 20; i++) { t += 1000 / 60; loop(t); }
    const n = client.renderer.render.mock.calls.length;
    expect(n).toBeGreaterThanOrEqual(9);
    expect(n).toBeLessThanOrEqual(11);
    const dts = client.helm.step.mock.calls.slice(1).map((c) => c[0]);
    for (const d of dts) expect(d).toBeGreaterThan(0.028);
    client.running = false;
  });

  it('renders every frame when uncapped', () => {
    const { client, loop } = setup({ prefs: { graphics: 'auto', frameRate: 'unlimited', pips: 'auto' } });
    expect(client._frameMinIntervalMs).toBe(0);
    let t = performance.now() + 1000;
    for (let i = 0; i < 10; i++) { t += 1000 / 60; loop(t); }
    expect(client.renderer.render).toHaveBeenCalledTimes(10);
    client.running = false;
  });

  it('timestamps below performance.now() (old tests) still render every frame by default', () => {
    const { client, loop } = setup();
    loop(1000); loop(1016); loop(1033);
    expect(client.renderer.render).toHaveBeenCalledTimes(3);
    client.running = false;
  });
});

describe('quality wiring: PiPs', () => {
  it('pipSlots are undefined and setExpandedPip(null) is called when PiPs are off', () => {
    const { client, loop } = setup();
    client.applyQuality(client.quality.setPrefs({ pips: 'off' }).settings);
    document.querySelector = () => ({});
    loop(1000);
    expect(client.renderer.render.mock.calls[0][1].pipSlots).toBeUndefined();
    expect(client.helm.setExpandedPip).toHaveBeenCalledWith(null);
    expect(docState.classes.has('quality-pips-off')).toBe(true);
    client.running = false;
  });

  it('pipSlots are built when PiPs are enabled', () => {
    const { client, loop } = setup({ prefs: { graphics: 'high', frameRate: 'auto', pips: 'on' } });
    document.querySelector = () => ({});
    loop(1000);
    expect(client.renderer.render.mock.calls[0][1].pipSlots).toHaveLength(3);
    expect(docState.classes.has('quality-pips-off')).toBe(false);
    client.running = false;
  });
});

describe('quality wiring: sampling', () => {
  const spy = (client) => {
    const sample = vi.spyOn(client.quality, 'sample');
    const pause = vi.spyOn(client.quality, 'pause');
    return { sample, pause };
  };
  const run = (loop) => { let t = performance.now() + 1000; for (let i = 0; i < 3; i++) { t += 16.7; loop(t); } };

  it('samples a normal helm frame', () => {
    const { client, loop } = setup();
    const { sample } = spy(client);
    run(loop);
    expect(sample).toHaveBeenCalled();
    client.running = false;
  });

  it('skips engineer outside replay', () => {
    const { client, loop } = setup({ station: 'engineer' });
    const { sample, pause } = spy(client);
    run(loop);
    expect(sample).not.toHaveBeenCalled();
    expect(pause).toHaveBeenCalled();
    client.running = false;
  });

  it('skips with the lobby open', () => {
    const { client, loop } = setup({ lobbyOpen: true });
    const { sample } = spy(client);
    run(loop);
    expect(sample).not.toHaveBeenCalled();
    client.running = false;
  });

  it('skips while the tab is hidden', () => {
    const { client, loop } = setup({ hidden: true });
    const { sample } = spy(client);
    run(loop);
    expect(sample).not.toHaveBeenCalled();
    client.running = false;
  });

  it('skips without a webglRenderer', () => {
    const { client, loop } = setup({ webgl: false });
    const { sample } = spy(client);
    run(loop);
    expect(sample).not.toHaveBeenCalled();
    client.running = false;
  });

  it('skips when external views are offline', () => {
    const { client, loop } = setup({ snap: mkSnap(10, {}, { externalViewsOnline: false }) });
    const { sample } = spy(client);
    run(loop);
    expect(sample).not.toHaveBeenCalled();
    client.running = false;
  });

  it('skips the first second of replay, then samples', () => {
    const replaySnap = mkSnap(10, {
      state: 'gameover', replayActive: true,
      replayFrame: { frameIndex: 1, tick: 10, ships: { alpha: mkShip('alpha', 0), omega: mkShip('omega', 400) }, projectiles: [], events: [] },
    });
    const { client, loop } = setup({ snap: replaySnap });
    client.updateReplayCamera = vi.fn();
    const { sample } = spy(client);
    const t0 = performance.now() + 1000;
    loop(t0);
    loop(t0 + 500);
    expect(sample).not.toHaveBeenCalled();
    loop(t0 + 1100);
    expect(sample).toHaveBeenCalled();
    client.running = false;
  });
});

describe('quality wiring: event carry-over', () => {
  it('renders the events of a snapshot that arrived between two capped renders', () => {
    const { client, loop } = setup({ prefs: { graphics: 'auto', frameRate: '30', pips: 'auto' } });
    const evA = { type: 'laser_fired', id: 'a' };
    const evB = { type: 'laser_fired', id: 'b' };
    let t = performance.now() + 1000;
    loop(t);
    client.renderer.render.mockClear();
    const sA = mkSnap(12, { events: [evA] });
    const sB = mkSnap(14, { events: [evB] });
    client.handleSnapshot = BroadsideClient.prototype.handleSnapshot.bind(client);
    // Exercise only the carry logic (handleSnapshot's HUD work needs a full DOM).
    for (const s of [sA, sB]) {
      client._carryUnrenderedEvents(client.currentSnapshot);
      client.currentSnapshot = s;
      client.interpolator.push(s, s.tick, s.tick * TICK_MS);
    }
    t += 50;
    loop(t);
    const rendered = client.renderer.render.mock.calls[0][0];
    expect(rendered.events).toContain(evA);
    expect(rendered.events).toContain(evB);
    client.renderer.render.mockClear();
    t += 50;
    loop(t);
    expect(client.renderer.render.mock.calls[0][0].events).not.toContain(evA);
    client.running = false;
  });
});

describe('quality wiring: settings controls', () => {
  it('select change stores prefs, saves them and applies settings to the renderer', () => {
    const els = {};
    const mkSel = () => {
      const handlers = {};
      return { value: 'auto', blur: vi.fn(), addEventListener: (e, f) => { handlers[e] = f; }, fire: () => handlers.change() };
    };
    for (const id of ['quality-graphics-select', 'quality-fps-select', 'quality-pips-select']) els[id] = mkSel();
    els['quality-active-readout'] = { textContent: '' };
    stubGlobals({ extraEls: els });
    const storage = memStorage();
    const client = new BroadsideClient({ autoConnect: false, bindDOM: false, autoStartLoop: false, qualityStorage: storage, isTablet: false });
    client.renderer = { applyQualitySettings: vi.fn() };
    client.bindQualityControls();
    els['quality-graphics-select'].value = 'low';
    els['quality-graphics-select'].fire();
    expect(client.quality.prefs.graphics).toBe('low');
    expect(JSON.parse(storage.data[QUALITY_PREFS_KEY]).graphics).toBe('low');
    const last = client.renderer.applyQualitySettings.mock.calls.at(-1)[0];
    expect(last.pixelRatio).toBe(0.75);
    expect(client._frameMinIntervalMs).toBeGreaterThan(0);
    expect(els['quality-graphics-select'].blur).toHaveBeenCalled();
    expect(els['quality-active-readout'].textContent).toBe('ACTIVE: LOW');
    els['quality-graphics-select'].value = 'auto';
    els['quality-graphics-select'].fire();
    expect(els['quality-active-readout'].textContent).toContain('(AUTO)');
  });

  it('readout notes a 30 Hz display', () => {
    const readout = { textContent: '' };
    stubGlobals({ extraEls: { 'quality-active-readout': readout } });
    const client = new BroadsideClient({ autoConnect: false, bindDOM: false, autoStartLoop: false, qualityStorage: memStorage(), isTablet: false });
    client.applyQuality({ ...client.quality.getSettings(), displayCap30: true });
    expect(readout.textContent).toBe('ACTIVE: HIGH (AUTO) (30 HZ DISPLAY)');
  });
});

describe('quality wiring: construction safety', () => {
  it('survives throwing storage', () => {
    stubGlobals();
    const bad = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
    let client;
    expect(() => { client = new BroadsideClient({ autoConnect: false, bindDOM: false, autoStartLoop: false, qualityStorage: bad }); }).not.toThrow();
    expect(client.quality).toBeTruthy();
    expect(client._qualitySettings.tier).toBe('high');
  });

  it('survives no window and no matchMedia', () => {
    for (const k of ['window', 'document']) saved[k] = globalThis[k];
    delete globalThis.window;
    delete globalThis.document;
    let client;
    expect(() => { client = new BroadsideClient({ autoConnect: false, bindDOM: false, autoStartLoop: false }); }).not.toThrow();
    expect(client._qualitySettings).toBeTruthy();
  });

  it('tablets start at medium', () => {
    stubGlobals();
    const client = new BroadsideClient({ autoConnect: false, bindDOM: false, autoStartLoop: false, qualityStorage: memStorage(), isTablet: true });
    expect(client._qualitySettings.tier).toBe('medium');
    expect(client._qualitySettings.pipsEnabled).toBe(false);
  });
});

describe('quality wiring: vsync-aware cap and displayCap30 refresh', () => {
  it('renders at 26.7 ms cadence on a 75 Hz feed at a 30 FPS cap', () => {
    const { client, loop } = setup({ prefs: { graphics: 'auto', frameRate: '30', pips: 'auto' } });
    let t = performance.now() + 1000;
    for (let i = 0; i < 60; i++) { t += 1000 / 75; loop(t); }
    const n = client.renderer.render.mock.calls.length;
    expect(n).toBeGreaterThanOrEqual(28);
    expect(n).toBeLessThanOrEqual(31);
    expect(client._frameCapGate.vsyncMs).toBeCloseTo(1000 / 75, 1);
    client.running = false;
  });

  it('passes the vsync estimate to the controller before sampling', () => {
    const { client, loop } = setup({ prefs: { graphics: 'auto', frameRate: '30', pips: 'auto' } });
    const setV = vi.spyOn(client.quality, 'setVsyncMs');
    let t = performance.now() + 1000;
    for (let i = 0; i < 30; i++) { t += 20; loop(t); }
    expect(setV).toHaveBeenCalled();
    expect(client.quality.vsyncMs).toBeCloseTo(20, 1);
    client.running = false;
  });

  it('re-applies settings when displayCap30 flips without a tier change', () => {
    const { client, loop } = setup();
    const settings = { ...client.quality.getSettings(), displayCap30: true };
    vi.spyOn(client.quality, 'sample').mockReturnValue({ changed: false, settings, reason: 'window' });
    const apply = vi.spyOn(client, 'applyQuality');
    let t = performance.now() + 1000;
    for (let i = 0; i < 3; i++) { t += 16.7; loop(t); }
    expect(apply).toHaveBeenCalledWith(settings);
    expect(client._qualitySettings.displayCap30).toBe(true);
    client.running = false;
  });
});
