/**
 * Wiring of SnapshotInterpolator into BroadsideClient, SpectatorApp and the service worker (headless).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { BroadsideClient } from '../../public/js/main.js';
import { SpectatorApp } from '../../public/js/spectator.js';
import { TICK_MS } from '../../public/js/snapshot-interpolator.js';

const saved = {};
function stubGlobals() {
  for (const k of ['window', 'document', 'WebSocket', 'requestAnimationFrame']) saved[k] = globalThis[k];
  globalThis.window = { addEventListener: () => {}, removeEventListener: () => {}, location: { protocol: 'http:', host: 'localhost:3000' } };
  globalThis.document = {
    getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
    addEventListener: () => {}, body: { classList: { add() {}, remove() {}, toggle() {}, contains: () => false } },
  };
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const k of Object.keys(saved)) {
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

describe('BroadsideClient interpolation wiring', () => {
  it('pushes live snapshots and renders an interpolated snapshot', () => {
    stubGlobals();
    let loop = null;
    globalThis.requestAnimationFrame = (cb) => { loop = cb; return 1; };
    const client = new BroadsideClient({ wsUrl: 'ws://127.0.0.1:9999/ws', autoConnect: false, bindDOM: false, autoStartLoop: false });
    expect(client.interpolator).toBeDefined();
    expect(client.replayInterpolator.requirePlaying).toBe(false);
    const pushSpy = vi.spyOn(client.interpolator, 'push');
    const s1 = mkSnap(10, 0);
    const s2 = mkSnap(12, 20);
    // Heavy HUD work is irrelevant here; only the push and the render path matter.
    for (const s of [s1, s2]) {
      try { client.handleSnapshot(s); } catch (e) { /* headless HUD */ }
    }
    expect(pushSpy).toHaveBeenCalledTimes(2);
    // Control sample times precisely
    client.interpolator.reset();
    client.interpolator.push(s1, 10, 10 * TICK_MS);
    client.interpolator.push(s2, 12, 12 * TICK_MS);
    client.currentSnapshot = s2;
    client.team = 'alpha';
    client.station = 'weapons';
    client.activeStation = 'weapons';
    client.running = true;
    const render = vi.fn();
    client.renderer = { render, width: 1, height: 1, canvas: null };
    client.startLoop();
    loop(11 * TICK_MS + 40);
    expect(render).toHaveBeenCalledTimes(1);
    const rendered = render.mock.calls[0][0];
    expect(rendered).not.toBe(s2);
    expect(rendered.ships.alpha.pos.x).toBeGreaterThan(0);
    expect(rendered.ships.alpha.pos.x).toBeLessThan(20);
    expect(rendered.ships.alpha.pos.x).toBeCloseTo(10, 5);
    expect(rendered.events).toBe(s2.events);
    expect(s2.ships.alpha.pos.x).toBe(20);
    client.running = false;
  });

  it('replay frames feed the replay interpolator once per frame index', () => {
    stubGlobals();
    let loop = null;
    globalThis.requestAnimationFrame = (cb) => { loop = cb; return 1; };
    const client = new BroadsideClient({ wsUrl: 'ws://127.0.0.1:9999/ws', autoConnect: false, bindDOM: false, autoStartLoop: false });
    const replaySnap = (frameIndex, x) => ({
      ...mkSnap(500, 0), state: 'gameover', replayActive: true,
      replayFrame: { frameIndex, tick: frameIndex * 2, ships: { alpha: mkShip('alpha', x), omega: mkShip('omega', 400) }, projectiles: [], events: [{ type: 'e' + frameIndex }] },
    });
    const pushSpy = vi.spyOn(client.replayInterpolator, 'push');
    client.renderer = { render: vi.fn(), width: 1, height: 1, canvas: null };
    client.running = true;
    client.team = 'alpha';
    client.startLoop();
    client.currentSnapshot = replaySnap(5, 0);
    loop(1000);
    loop(1016);
    client.currentSnapshot = replaySnap(6, 20);
    loop(1033);
    expect(pushSpy).toHaveBeenCalledTimes(2);
    const first = client.renderer.render.mock.calls[0][0];
    const second = client.renderer.render.mock.calls[1][0];
    expect(first.events.length).toBe(1);
    expect(second.events).toEqual([]);
    client.running = false;
  });
});

describe('SpectatorApp interpolation wiring', () => {
  it('returns an interpolated snapshot in live play and keeps replay events authoritative', () => {
    stubGlobals();
    const app = new SpectatorApp({ renderer: { render: vi.fn(), clearEffects3D() {}, resetBsgReplayCamera() {} } });
    const s1 = mkSnap(10, 0);
    const s2 = mkSnap(12, 20);
    app.interpolator.push(s1, 10, 10 * TICK_MS);
    app.interpolator.push(s2, 12, 12 * TICK_MS);
    app.lastSnapshot = s2;
    const out = app.getActiveRenderSnapshot(11 * TICK_MS + 40);
    expect(out).not.toBe(s2);
    expect(out.ships.alpha.pos.x).toBeCloseTo(10, 5);
    expect(out.events).toBe(s2.events);

    const replay = {
      ...mkSnap(500, 0), state: 'gameover', replayActive: true,
      replayFrame: { frameIndex: 3, tick: 6, ships: { alpha: mkShip('alpha', 5), omega: mkShip('omega', 400) }, projectiles: [], events: [{ type: 'r' }] },
    };
    app.lastSnapshot = replay;
    const rOut = app.getActiveRenderSnapshot(1000);
    expect(rOut.events).toEqual([{ type: 'r' }]);
    expect(app.replayInterpolator.samples.length).toBe(1);
    app.getActiveRenderSnapshot(1010);
    expect(app.replayInterpolator.samples.length).toBe(1);
  });
});

describe('service worker', () => {
  it('precaches the snapshot interpolator module', () => {
    const sw = fs.readFileSync(path.resolve(__dirname, '../../public/sw.js'), 'utf8');
    expect(sw).toContain("'/js/snapshot-interpolator.js'");
  });
});
