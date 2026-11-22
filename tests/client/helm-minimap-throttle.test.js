/**
 * Helm minimap redraw throttle: renderArenaMiniMap runs only when the raw snapshot changes
 * (or a station switch / resize marks it dirty), not on every requestAnimationFrame.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { BroadsideClient } from '../../public/js/main.js';
import { SpaceRenderer } from '../../public/js/renderer.js';
import { TICK_MS } from '../../public/js/snapshot-interpolator.js';

const saved = {};
function stubGlobals(miniCanvas) {
  for (const k of ['window', 'document', 'WebSocket', 'requestAnimationFrame']) saved[k] = globalThis[k];
  globalThis.window = { addEventListener: () => {}, removeEventListener: () => {}, location: { protocol: 'http:', host: 'localhost:3000' } };
  globalThis.document = {
    getElementById: (id) => (id === 'helm-minimap-canvas' ? miniCanvas : null),
    querySelector: () => null, querySelectorAll: () => [],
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
const mkSnap = (tick, x) => ({
  tick, state: 'playing', events: [], players: [],
  ships: { alpha: mkShip('alpha', x), omega: mkShip('omega', 400) },
  projectiles: [], sector: { asteroids: [], asteroidFragments: [], dynamicDebrisChunks: [], debrisChunks: [] },
});

function setup() {
  const miniCanvas = { width: 240, height: 240 };
  stubGlobals(miniCanvas);
  let loop = null;
  globalThis.requestAnimationFrame = (cb) => { loop = cb; return 1; };
  const client = new BroadsideClient({ wsUrl: 'ws://127.0.0.1:9999/ws', autoConnect: false, bindDOM: false, autoStartLoop: false });
  const s1 = mkSnap(10, 0);
  client.interpolator.reset();
  client.interpolator.push(s1, 10, 10 * TICK_MS);
  client.currentSnapshot = s1;
  client.team = 'alpha';
  client.station = 'helm';
  client.activeStation = 'helm';
  client.renderer = { render: vi.fn(), resize() {}, width: 1, height: 1, canvas: null };
  client.running = true;
  const draw = vi.spyOn(SpaceRenderer, 'renderArenaMiniMap').mockImplementation(() => {});
  client.startLoop();
  return { client, loop: (t) => loop(t), draw, s1 };
}

describe('Helm minimap redraw throttle', () => {
  it('draws once for several frames with the same snapshot', () => {
    const { client, loop, draw } = setup();
    loop(1000);
    loop(1016);
    loop(1033);
    expect(draw).toHaveBeenCalledTimes(1);
    expect(draw.mock.calls[0][1]).toBe(client.currentSnapshot);
    expect(draw.mock.calls[0][2]).toBe('alpha');
    client.running = false;
  });

  it('draws again when a new snapshot arrives', () => {
    const { client, loop, draw } = setup();
    loop(1000);
    loop(1016);
    client.currentSnapshot = mkSnap(12, 20);
    loop(1033);
    loop(1050);
    expect(draw).toHaveBeenCalledTimes(2);
    expect(draw.mock.calls[1][1]).toBe(client.currentSnapshot);
    client.running = false;
  });

  it('_minimapDirty forces a redraw of the same snapshot once', () => {
    const { client, loop, draw } = setup();
    loop(1000);
    expect(draw).toHaveBeenCalledTimes(1);
    client._minimapDirty = true;
    loop(1016);
    loop(1033);
    expect(draw).toHaveBeenCalledTimes(2);
    expect(client._minimapDirty).toBe(false);
    client.running = false;
  });

  it('switchStation marks the minimap dirty', () => {
    const { client, loop, draw } = setup();
    loop(1000);
    client.switchStation('helm', false);
    expect(client._minimapDirty).toBe(true);
    loop(1016);
    expect(draw).toHaveBeenCalledTimes(2);
    client.running = false;
  });
});
