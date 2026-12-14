/**
 * Slice 5C — Depth-Buffer & Client Polish tests:
 * 1. POV/Replay/PiP cameras use near >= 3.5 (4.0 m)
 * 2. Lazy Voronoi pre-slice queue populates _fractureCellsCache one item per frame in render()
 * 3. WeaponsController._getTargetCanvasDpr() respects renderer.qualityPixelRatioCap and defaults to max 1.5
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { SpaceRenderer } from '../../public/js/renderer.js';
import { WeaponsController } from '../../public/js/controls-weapons.js';

const savedGlobals = {};
function stubGlobals({ devicePixelRatio = 1, elements = {} } = {}) {
  for (const key of ['window', 'document']) {
    if (!(key in savedGlobals)) savedGlobals[key] = globalThis[key];
  }
  globalThis.window = {
    devicePixelRatio,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  globalThis.document = {
    getElementById: (id) => elements[id] || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: vi.fn(),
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

function createMockContext() {
  const noop = vi.fn();
  const gradMock = { addColorStop: vi.fn() };
  return {
    save: noop, restore: noop, translate: noop, rotate: noop, scale: noop, setTransform: noop,
    beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop, quadraticCurveTo: noop,
    bezierCurveTo: noop, arc: noop, rect: noop, clearRect: noop, fillRect: noop, strokeRect: noop,
    fill: noop, stroke: noop, setLineDash: noop, fillText: noop, strokeText: noop,
    createRadialGradient: vi.fn(() => gradMock),
    createLinearGradient: vi.fn(() => gradMock),
  };
}

function createMockCanvas(width = 1280, height = 720) {
  const ctx = createMockContext();
  return {
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    getContext: vi.fn(() => ctx),
    getBoundingClientRect: vi.fn(() => ({ width, height, left: 0, top: 0 })),
  };
}

describe('Slice 5C: Depth-buffer near plane', () => {
  it('sets near >= 3.5 (4.0) on pipCamera at construction and in renderMultiAnglePips3D', () => {
    const renderer = new SpaceRenderer(createMockCanvas());
    expect(renderer.pipCamera.near).toBe(4.0);
    expect(renderer.pipCamera.near).toBeGreaterThanOrEqual(3.5);

    // Even if pipCamera was reset/recreated during PiP rendering, near stays 4.0
    renderer.pipCamera = null;
    const gl = {
      setViewport: vi.fn(), setScissor: vi.fn(), setScissorTest: vi.fn(),
      setClearColor: vi.fn(), clear: vi.fn(), render: vi.fn(),
      getRenderTarget: vi.fn(() => null), setRenderTarget: vi.fn(),
    };
    const slotEl = {
      getBoundingClientRect: () => ({ left: 20, right: 160, top: 20, bottom: 110, width: 140, height: 90 }),
      classList: { contains: () => true },
      getContext: () => null,
    };
    renderer.webglRenderer = gl;
    renderer.canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1280, height: 720 });
    renderer.renderMultiAnglePips3D([{ el: slotEl, view: 'dorsal' }], {
      team: 'alpha',
      pos: { x: 0, y: 0, z: 0 },
      angle: 0,
      hullClass: 'nebulon_b',
    });
    expect(renderer.pipCamera.near).toBe(4.0);
  });

  it('sets near = 4.0 on camera3d across helm_pov, weapons_pov, and bsg_replay modes', () => {
    const renderer = new SpaceRenderer(createMockCanvas());
    const myShip = {
      team: 'alpha',
      hullClass: 'nebulon_b',
      pos: { x: 0, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      angle: 0,
      pitch: 0,
      rollAngle: 0,
      hullHp: 1000,
    };

    renderer.updateHelmCamera3D(myShip);
    expect(renderer.camera3d.near).toBe(4.0);
    expect(renderer.camera3d.near).toBeGreaterThanOrEqual(3.5);

    renderer.updateWeaponsCamera3D(myShip, 0.5, 0.1, 1.2);
    expect(renderer.camera3d.near).toBe(4.0);
    expect(renderer.camera3d.near).toBeGreaterThanOrEqual(3.5);

    renderer.updateBsgReplayCamera3D({ ships: {} }, 1 / 60);
    expect(renderer.camera3d.near).toBe(4.0);

    renderer.updateBsgReplayCamera3D({
      ships: {
        alpha: myShip,
        omega: { ...myShip, team: 'omega', pos: { x: 600, y: 200, z: 20 } },
      },
      replayPass: 1,
    }, 1 / 60);
    expect(renderer.camera3d.near).toBe(4.0);
    expect(renderer.camera3d.near).toBeGreaterThanOrEqual(3.5);
  });
});

describe('Slice 5C: Lazy Voronoi pre-slicing', () => {
  it('enqueues uncached asteroid shapeKeys once in syncAsteroids3D and drains 1 per frame in render()', () => {
    const renderer = new SpaceRenderer(createMockCanvas());
    const asteroids = [
      { id: 'ast_1', shapeSeed: 101, radius: 90, pos: { x: 200, y: 0, z: 0 }, destroyed: false },
      { id: 'ast_2', shapeSeed: 202, radius: 110, pos: { x: -200, y: 50, z: 0 }, destroyed: false },
      { id: 'ast_3', shapeSeed: 303, radius: 130, pos: { x: 0, y: 300, z: 0 }, destroyed: false },
      // Duplicate shapeKey with ast_1 should be deduplicated
      { id: 'ast_4', shapeSeed: 101, radius: 90, pos: { x: 400, y: -100, z: 0 }, destroyed: false },
    ];

    renderer.syncAsteroids3D(asteroids, 0.016, 1.0);
    expect(renderer._fracturePreSliceQueue).toHaveLength(3);
    expect(renderer._fractureCellsCache.size).toBe(0);

    // Re-syncing existing meshes does not duplicate queue items
    renderer.syncAsteroids3D(asteroids, 0.016, 1.016);
    expect(renderer._fracturePreSliceQueue).toHaveLength(3);

    const mkSnap = (tick) => ({
      tick,
      state: 'playing',
      ships: {
        alpha: { team: 'alpha', hullClass: 'nebulon_b', pos: { x: 0, y: 0, z: 0 }, angle: 0, pitch: 0, rollAngle: 0 },
      },
      sector: { asteroids, asteroidFragments: [], time: 1.0 + tick * 0.016 },
      projectiles: [],
      events: [],
    });

    // Frame 1: drains exactly 1 item
    renderer.render(mkSnap(1), { cameraMode: 'spectator', dt: 0.016 });
    expect(renderer._fractureCellsCache.size).toBe(1);
    expect(renderer._fractureCellsCache.has('101:90')).toBe(true);
    expect(renderer._fracturePreSliceQueue).toHaveLength(2);

    // Frame 2: drains 2nd item
    renderer.render(mkSnap(2), { cameraMode: 'spectator', dt: 0.016 });
    expect(renderer._fractureCellsCache.size).toBe(2);
    expect(renderer._fractureCellsCache.has('202:110')).toBe(true);
    expect(renderer._fracturePreSliceQueue).toHaveLength(1);

    // Frame 3: drains 3rd item
    renderer.render(mkSnap(3), { cameraMode: 'spectator', dt: 0.016 });
    expect(renderer._fractureCellsCache.size).toBe(3);
    expect(renderer._fractureCellsCache.has('303:130')).toBe(true);
    expect(renderer._fracturePreSliceQueue).toHaveLength(0);
    expect(renderer._fractureCellsCache.get('101:90').cells.length).toBeGreaterThanOrEqual(4);
  });

  it('skips enqueueing asteroids whose shapeKey is already in _fractureCellsCache', () => {
    const renderer = new SpaceRenderer(createMockCanvas());
    renderer._fractureCellsCache.set('555:80', { count: 4, seeds: [], cells: [] });
    renderer.syncAsteroids3D([
      { id: 'ast_cached', shapeSeed: 555, radius: 80, pos: { x: 0, y: 0, z: 0 }, destroyed: false },
    ], 0.016, 0);
    expect(renderer._fracturePreSliceQueue).toHaveLength(0);
  });
});

describe('Slice 5C: WeaponsController #weapons-target-canvas DPR cap', () => {
  it('defaults max DPR to 1.5 when renderer has no cap set', () => {
    stubGlobals({ devicePixelRatio: 3 });
    const wcNoRenderer = new WeaponsController({ send: vi.fn(), myTeam: 'alpha', bindDOM: false });
    expect(wcNoRenderer._getTargetCanvasDpr()).toBe(1.5);

    const wcNullCap = new WeaponsController({
      send: vi.fn(),
      renderer: { qualityPixelRatioCap: null },
      myTeam: 'alpha',
      bindDOM: false,
    });
    expect(wcNullCap._getTargetCanvasDpr()).toBe(1.5);

    stubGlobals({ devicePixelRatio: 1 });
    expect(wcNullCap._getTargetCanvasDpr()).toBe(1);
  });

  it('respects renderer.qualityPixelRatioCap and renderer.dpr, clamped to [1, cap]', () => {
    stubGlobals({ devicePixelRatio: 2.5 });
    const renderer = { qualityPixelRatioCap: 1.25, dpr: 1.25 };
    const wc = new WeaponsController({ send: vi.fn(), renderer, myTeam: 'alpha', bindDOM: false });
    expect(wc._getTargetCanvasDpr()).toBe(1.25);

    // Lower cap below 1 clamps to floor 1 for crisp HUD text
    renderer.qualityPixelRatioCap = 0.75;
    renderer.dpr = 0.75;
    expect(wc._getTargetCanvasDpr()).toBe(1);

    // Falls back to renderer.dpr when qualityPixelRatioCap is null
    renderer.qualityPixelRatioCap = null;
    renderer.dpr = 1.2;
    expect(wc._getTargetCanvasDpr()).toBe(1.2);
  });

  it('sizes #weapons-target-canvas using _getTargetCanvasDpr() in _getOverlayContext and updateTargetingOverlay', () => {
    const ctx = createMockContext();
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ctx,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 500 }),
    };
    stubGlobals({ devicePixelRatio: 3, elements: { 'weapons-target-canvas': canvas } });

    const renderer = { width: 1000, height: 500, qualityPixelRatioCap: 1.25, dpr: 1.25 };
    const wc = new WeaponsController({ send: vi.fn(), renderer, myTeam: 'alpha', bindDOM: false });

    const surface = wc._getOverlayContext();
    expect(surface).toBeTruthy();
    expect(canvas.width).toBe(1250);
    expect(canvas.height).toBe(625);
    expect(ctx.setTransform).toHaveBeenCalledWith(1.25, 0, 0, 1.25, 0, 0);

    // Reset canvas size and verify updateTargetingOverlay applies the same DPR cap
    canvas.width = 0;
    canvas.height = 0;
    renderer.qualityPixelRatioCap = null;
    renderer.dpr = null;
    wc.updateTargetingOverlay(0.016, {
      state: 'playing',
      ships: {
        alpha: { team: 'alpha', pos: { x: 0, y: 0, z: 0 }, angle: 0, pitch: 0, rollAngle: 0, weapons: {} },
      },
      sector: { asteroids: [], asteroidFragments: [] },
    });
    expect(canvas.width).toBe(1500);
    expect(canvas.height).toBe(750);
  });
});
