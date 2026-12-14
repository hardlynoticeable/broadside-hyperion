/**
 * BROADSIDE HYPERION - adaptive quality hooks on SpaceRenderer (headless):
 * pixel-ratio cap (S2), FX budget scale (S1) and cosmic backdrop switch (S3).
 * At fxScale 1 and no cap every count and behaviour must match the pre-quality renderer.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as THREE from 'three';
import { SpaceRenderer, MIN_RENDER_PIXEL_RATIO, MAX_RENDER_PIXEL_RATIO, PIP_REFRESH_INTERVAL_MS } from '../../public/js/renderer.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const POS = { x: 100, y: 200, z: 300 };

function makeFakeGl() {
  return {
    setPixelRatio: vi.fn(),
    setSize: vi.fn(),
    render: vi.fn(),
    clear: vi.fn(),
    clearDepth: vi.fn(),
    setClearColor: vi.fn(),
    setScissorTest: vi.fn(),
    setViewport: vi.fn(),
    setScissor: vi.fn(),
    autoClear: true,
  };
}

function makeRenderer(dpr = 1) {
  vi.stubGlobal('window', { devicePixelRatio: dpr, innerWidth: 800, innerHeight: 600 });
  return new SpaceRenderer(null);
}

const dustSnapshot = (events) => ({
  state: 'playing',
  tick: 10,
  events,
  sector: { asteroids: [], asteroidFragments: [] },
  ships: {},
});

describe('S2: quality pixel-ratio cap', () => {
  it('exports MIN_RENDER_PIXEL_RATIO 0.5 next to the 1.5 max', () => {
    expect(MIN_RENDER_PIXEL_RATIO).toBe(0.5);
    expect(MAX_RENDER_PIXEL_RATIO).toBe(1.5);
  });

  it('setQualityPixelRatio(0.75) on dpr 2 gives 0.75, then null restores 1.5, cap 3 is ignored', () => {
    const r = makeRenderer(2);
    expect(r.dpr).toBe(1.5);
    r.webglRenderer = makeFakeGl();
    r.cosmicBackdrop = { setPixelRatio: vi.fn() };

    expect(r.setQualityPixelRatio(0.75)).toBe(true);
    expect(r.dpr).toBe(0.75);
    expect(r.webglRenderer.setPixelRatio).toHaveBeenLastCalledWith(0.75);
    expect(r.webglRenderer.setSize).toHaveBeenLastCalledWith(r.width, r.height, false);
    expect(r.cosmicBackdrop.setPixelRatio).toHaveBeenLastCalledWith(0.75);

    expect(r.setQualityPixelRatio(null)).toBe(true);
    expect(r.dpr).toBe(1.5);
    expect(r.webglRenderer.setPixelRatio).toHaveBeenLastCalledWith(1.5);

    expect(r.setQualityPixelRatio(3)).toBe(false);
    expect(r.dpr).toBe(1.5);
  });

  it('invalid caps mean no cap and the ratio never drops below MIN_RENDER_PIXEL_RATIO', () => {
    const r = makeRenderer(2);
    r.setQualityPixelRatio(0.75);
    r.setQualityPixelRatio(NaN);
    expect(r.qualityPixelRatioCap).toBeNull();
    expect(r.dpr).toBe(1.5);
    r.setQualityPixelRatio(0.1);
    expect(r.dpr).toBe(MIN_RENDER_PIXEL_RATIO);
    expect(r.setQualityPixelRatio(-2)).toBe(true);
    expect(r.dpr).toBe(1.5);
  });

  it('resize() re-applies the cap to the WebGL buffer and the backdrop', () => {
    const r = makeRenderer(2);
    r.canvas = {
      width: 10, height: 10,
      parentElement: { getBoundingClientRect: () => ({ width: 640, height: 360 }) },
      getBoundingClientRect: () => ({ width: 640, height: 360 }),
    };
    r.webglRenderer = makeFakeGl();
    r.cosmicBackdrop = { setPixelRatio: vi.fn() };
    r.setQualityPixelRatio(0.75);
    r.webglRenderer.setPixelRatio.mockClear();

    r.resize();
    expect(r.dpr).toBe(0.75);
    expect(r.webglRenderer.setPixelRatio).toHaveBeenCalledWith(0.75);
    expect(r.cosmicBackdrop.setPixelRatio).toHaveBeenLastCalledWith(0.75);
  });

  it('a 2D fallback resize keeps the original device scale instead of the cap', () => {
    const r = makeRenderer(2);
    const ctx = { setTransform: vi.fn(), scale: vi.fn() };
    r.canvas = {
      width: 10, height: 10,
      parentElement: { getBoundingClientRect: () => ({ width: 640, height: 360 }) },
      getBoundingClientRect: () => ({ width: 640, height: 360 }),
    };
    r.ctx = ctx;
    r.webglRenderer = null;
    r.setQualityPixelRatio(0.75);
    r.resize();
    expect(ctx.scale).toHaveBeenLastCalledWith(1.5, 1.5);
  });

  it('applyQualitySettings calls the pixel ratio, FX and backdrop setters together', () => {
    const r = makeRenderer(2);
    r.webglRenderer = makeFakeGl();
    r.applyQualitySettings({ pixelRatio: 0.6, fxScale: 0.25, backdropEnabled: false });
    expect(r.dpr).toBe(0.6);
    expect(r.webglRenderer.setPixelRatio).toHaveBeenLastCalledWith(0.6);
    expect(r.fxScale).toBe(0.25);
    expect(r.qualityBackdropEnabled).toBe(false);
  });

  it('renderMultiAnglePips3D at dpr 0.75 keeps CSS px for three.js, uses WebGLRenderTarget and throttles refreshes to 20 Hz', () => {
    vi.useFakeTimers();
    vi.setSystemTime(2000);
    const gl = makeFakeGl();
    gl._rt = null;
    gl.setRenderTarget = vi.fn((rt) => { gl._rt = rt; });
    gl.getRenderTarget = vi.fn(() => gl._rt);

    const el = {
      getBoundingClientRect: () => ({ left: 100, right: 240, top: 20, bottom: 110, width: 140, height: 90 }),
      classList: { contains: () => true },
      getContext: () => null,
    };
    const fake = {
      webglRenderer: gl,
      canvas: { width: 1920, height: 1080, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }) },
      dpr: 0.75, width: 1280, height: 720, scene: new THREE.Scene(),
      isExternalBlackoutActive: () => false,
      shipMeshes: new Map(),
      pipCamera: {
        aspect: 1, position: { set() {} }, up: { set() {}, copy() {} },
        updateProjectionMatrix() {}, lookAt() {}, updateMatrixWorld() {},
      },
    };
    const copySpy = vi.spyOn(SpaceRenderer, 'copyPipToMirror');

    // First call refreshes the 256x192 WebGLRenderTarget and blits in CSS px
    SpaceRenderer.prototype.renderMultiAnglePips3D.call(fake, [{ el, view: 'dorsal' }],
      { team: 'alpha', pos: { x: 0, y: 0, z: 0 } });
    expect(copySpy).not.toHaveBeenCalled();
    expect(fake._pipTargets.get('dorsal').rt.width).toBe(256);
    expect(fake._pipTargets.get('dorsal').rt.height).toBe(192);
    expect(gl.setRenderTarget).toHaveBeenCalledWith(fake._pipTargets.get('dorsal').rt);
    expect(gl.setViewport.mock.calls[0]).toEqual([100, 610, 140, 90]);
    expect(gl.setScissor.mock.calls[0]).toEqual([100, 610, 140, 90]);
    expect(gl.render).toHaveBeenCalledTimes(2); // 1 render into RT + 1 blit quad pass

    // Second call within 50 ms skips RT re-render (20 Hz throttle) and only blits
    vi.advanceTimersByTime(16);
    SpaceRenderer.prototype.renderMultiAnglePips3D.call(fake, [{ el, view: 'dorsal' }],
      { team: 'alpha', pos: { x: 0, y: 0, z: 0 } });
    expect(gl.render).toHaveBeenCalledTimes(3); // +1 blit pass only

    // After PIP_REFRESH_INTERVAL_MS (50 ms), RT refreshes again
    vi.advanceTimersByTime(PIP_REFRESH_INTERVAL_MS);
    SpaceRenderer.prototype.renderMultiAnglePips3D.call(fake, [{ el, view: 'dorsal' }],
      { team: 'alpha', pos: { x: 0, y: 0, z: 0 } });
    expect(gl.render).toHaveBeenCalledTimes(5); // +1 RT render + 1 blit pass
    vi.useRealTimers();
  });
});

describe('S1: FX budget scale', () => {
  it('setFxScale clamps to [0.1, 1] and treats non-finite input as 1', () => {
    const r = makeRenderer(1);
    expect(r.fxScale).toBe(1);
    r.setFxScale(0);
    expect(r.fxScale).toBe(0.1);
    r.setFxScale(5);
    expect(r.fxScale).toBe(1);
    r.setFxScale(NaN);
    expect(r.fxScale).toBe(1);
    r.setFxScale(0.5);
    expect(r.fxScale).toBe(0.5);
  });

  it('_fxCount is the identity at fxScale 1 and honours the minimum', () => {
    const r = makeRenderer(1);
    expect(r._fxCount(24, 6)).toBe(24);
    expect(r._fxCount(10, 3)).toBe(10);
    expect(r._fxCount(150, 30)).toBe(150);
    r.setFxScale(0.5);
    expect(r._fxCount(24, 6)).toBe(12);
    expect(r._fxCount(4, 1)).toBe(2);
    r.setFxScale(0.25);
    expect(r._fxCount(24, 6)).toBe(6);
    expect(r._fxCount(4, 1)).toBe(1);
  });

  it('dust clouds: fxScale 0.5 gives 12 stage-1 puffs (first 6 core) and 3 stage-2 puffs', () => {
    const r = makeRenderer(1);
    r.setFxScale(0.5);
    r.spawnDustCloud3D('dust_half_1', POS, 100, 1);
    const puffs = r.dustPuffs.filter((p) => p.kind === 'puff');
    expect(puffs.length).toBe(12);
    const core = puffs.filter((p) => p.baseScale > 2.3 * 100);
    expect(core.length).toBe(6);
    expect(r.dustPuffs.filter((p) => p.kind === 'flash').length).toBe(1);

    r.spawnDustCloud3D('dust_half_2', POS, 100, 2);
    expect(r.dustPuffs.filter((p) => p.kind === 'puff').length).toBe(12 + 3);
  });

  it('dust clouds at fxScale 1 keep 24 + 6 puffs', () => {
    const r = makeRenderer(1);
    r.spawnDustCloud3D('dust_full_1', POS, 100, 1);
    expect(r.dustPuffs.filter((p) => p.kind === 'puff').length).toBe(24);
    r.spawnDustCloud3D('dust_full_2', POS, 100, 2);
    expect(r.dustPuffs.filter((p) => p.kind === 'puff').length).toBe(30);
  });

  it('dust puff cap is 100 at fxScale 0.5 and 200 at fxScale 1', () => {
    const half = makeRenderer(1);
    half.setFxScale(0.5);
    for (let i = 0; i < 20; i++) half.spawnDustCloud3D(`cap_half_${i}`, POS, 100, 1);
    expect(half.dustPuffs.length).toBe(100);

    const full = makeRenderer(1);
    for (let i = 0; i < 20; i++) full.spawnDustCloud3D(`cap_full_${i}`, POS, 100, 1);
    expect(full.dustPuffs.length).toBe(200);
  });

  it('repeated torpedo_hit sparks respect the particle cap: 75 at fxScale 0.5, 150 at 1', () => {
    const events = Array.from({ length: 40 }, (_, i) => ({ type: 'torpedo_hit', id: `t${i}`, pos: POS }));

    const half = makeRenderer(1);
    half.setFxScale(0.5);
    half.syncParticles3D(events, 0, false, null);
    expect(half.particles3D.length).toBe(75);

    const full = makeRenderer(1);
    full.syncParticles3D(events, 0, false, null);
    expect(full.particles3D.length).toBe(150);
  });

  it('a hit event spawns half as many sparks at fxScale 0.5 (10 -> 5)', () => {
    const ev = [{ type: 'torpedo_hit', id: 'one', pos: POS }];
    const half = makeRenderer(1);
    half.setFxScale(0.5);
    half.syncParticles3D(ev, 0, false, null);
    expect(half.particles3D.length).toBe(5);

    const full = makeRenderer(1);
    full.syncParticles3D(ev, 0, false, null);
    expect(full.particles3D.length).toBe(10);
  });

  it('explosions: concurrency 2 and 24 fragments at fxScale 0.5, 4 and 48 at fxScale 1', () => {
    const half = makeRenderer(1);
    half.setFxScale(0.5);
    for (let i = 0; i < 5; i++) half.triggerShipExplosion3D(`half_${i}`, POS, 'nebulon_b', 'alpha');
    expect(half.explosions3D.length).toBe(2);
    expect(half.explosions3D.at(-1).fragments.length).toBe(24);
    expect(half.explosions3D.at(-1).puffs.length).toBe(5);

    const full = makeRenderer(1);
    for (let i = 0; i < 5; i++) full.triggerShipExplosion3D(`full_${i}`, POS, 'nebulon_b', 'alpha');
    expect(full.explosions3D.length).toBe(4);
    expect(full.explosions3D.at(-1).fragments.length).toBe(48);
    expect(full.explosions3D.at(-1).puffs.length).toBe(10);
  });

  it('explosion fireball puffs drop to 3 at fxScale 0.25', () => {
    const r = makeRenderer(1);
    r.setFxScale(0.25);
    r.triggerShipExplosion3D('quarter_1', POS, 'rocinante', 'alpha');
    expect(r.explosions3D.at(-1).puffs.length).toBe(3);
    expect(r.explosions3D.at(-1).fragments.length).toBe(12);
  });

  it('nebula: fxScale 0.25 keeps the core and 6 distributed puffs visible, all 25 objects remain', () => {
    const neb = {
      id: 'neb_q', pos: { x: 0, y: 0, z: 0 }, radius: 800,
      surgeInterval: 12, surgeWarningSec: 3.5, surgeTimer: 0, surgeCount: 0,
    };
    const r = makeRenderer(1);
    r.setFxScale(0.25);
    r.syncNebulae3D([neb], 0);
    const g = r.nebulaMeshes.get('neb_q');
    const puffs = g.userData.puffs;
    expect(puffs.length).toBe(25);
    expect(puffs.every((p) => p.sprite.parent === g)).toBe(true);
    expect(puffs.filter((p) => p.sprite.visible).length).toBe(7);
    expect(puffs[0].sprite.visible).toBe(true);
    expect(puffs[7].sprite.visible).toBe(false);
  });

  it('nebula: fxScale 1 keeps all 25 puffs visible', () => {
    const neb = {
      id: 'neb_f', pos: { x: 0, y: 0, z: 0 }, radius: 800,
      surgeInterval: 12, surgeWarningSec: 3.5, surgeTimer: 0, surgeCount: 0,
    };
    const r = makeRenderer(1);
    r.syncNebulae3D([neb], 0.016);
    const puffs = r.nebulaMeshes.get('neb_f').userData.puffs;
    expect(puffs.filter((p) => p.sprite.visible).length).toBe(25);
  });

  it('nebula bolt accumulation is scaled by max(0.35, fxScale): no bolt at 0.25, one at 1', () => {
    const neb = {
      id: 'neb_b', pos: { x: 0, y: 0, z: 0 }, radius: 800,
      surgeInterval: 12, surgeWarningSec: 3.5, surgeTimer: 12, surgeCount: 0,
    };
    const full = makeRenderer(1);
    full.syncNebulae3D([neb], 0);
    const spyFull = vi.spyOn(full, '_spawnNebulaBolt');
    full.syncNebulae3D([neb], 0.1);
    expect(spyFull).toHaveBeenCalledTimes(1);

    const low = makeRenderer(1);
    low.setFxScale(0.25);
    low.syncNebulae3D([neb], 0);
    const spyLow = vi.spyOn(low, '_spawnNebulaBolt');
    low.syncNebulae3D([neb], 0.1);
    expect(spyLow).toHaveBeenCalledTimes(0);
  });
});

describe('S3: backdrop switch', () => {
  function attachFakeWebGL(r) {
    r.webglRenderer = makeFakeGl();
    vi.spyOn(r.cosmicBackdrop, 'ensureSkyBaked').mockImplementation(() => {});
    r.starfield3d = new THREE.Points();
    return r.webglRenderer;
  }

  it('disabled backdrop renders the world in one pass with the legacy starfield visible', () => {
    const r = makeRenderer(1);
    const gl = attachFakeWebGL(r);
    const starSeen = [];
    gl.render.mockImplementation(() => starSeen.push(r.starfield3d.visible));
    const cam = new THREE.PerspectiveCamera();

    r.setBackdropEnabled(false);
    r.clearEffects3D();
    r.renderSceneWithBackdrop3D(cam);

    expect(gl.render).toHaveBeenCalledTimes(1);
    expect(gl.render.mock.calls[0][0]).toBe(r.scene);
    expect(gl.clear).not.toHaveBeenCalled();
    expect(gl.clearDepth).not.toHaveBeenCalled();
    expect(starSeen).toEqual([true]);
    expect(r.starfield3d.visible).toBe(true);
  });

  it('re-enabling the backdrop restores the two-pass render', () => {
    const r = makeRenderer(1);
    const gl = attachFakeWebGL(r);
    const cam = new THREE.PerspectiveCamera();

    r.setBackdropEnabled(false);
    r.renderSceneWithBackdrop3D(cam);
    expect(gl.render).toHaveBeenCalledTimes(1);

    gl.render.mockClear();
    r.setBackdropEnabled(true);
    r.renderSceneWithBackdrop3D(cam);
    expect(gl.clear).toHaveBeenCalledTimes(1);
    expect(gl.clearDepth).toHaveBeenCalledTimes(1);
    expect(gl.render).toHaveBeenCalledTimes(2);
    expect(gl.render.mock.calls[0][0]).toBe(r.cosmicBackdrop.scene);
    expect(gl.render.mock.calls[1][0]).toBe(r.scene);
  });

  it('render() skips cosmicBackdrop.update while disabled and resumes when enabled', () => {
    const r = makeRenderer(1);
    const snap = dustSnapshot([]);
    const updateSpy = vi.spyOn(r.cosmicBackdrop, 'update');

    r.setBackdropEnabled(false);
    r.render(snap, { dt: 0.016 });
    expect(updateSpy).not.toHaveBeenCalled();

    r.setBackdropEnabled(true);
    r.render(snap, { dt: 0.016 });
    expect(updateSpy).toHaveBeenCalledTimes(1);
  });

  it('setBackdropEnabled treats only an explicit false as off', () => {
    const r = makeRenderer(1);
    r.setBackdropEnabled(undefined);
    expect(r.qualityBackdropEnabled).toBe(true);
    r.setBackdropEnabled(false);
    expect(r.qualityBackdropEnabled).toBe(false);
  });
});

describe('quality defaults', () => {
  it('a new renderer is at full quality with no cap', () => {
    const r = makeRenderer(1);
    expect(r.fxScale).toBe(1);
    expect(r.qualityBackdropEnabled).toBe(true);
    expect(r.qualityPixelRatioCap).toBeNull();
  });

  it('dpr 2 starts at MAX_RENDER_PIXEL_RATIO exactly as before', () => {
    expect(makeRenderer(2).dpr).toBe(1.5);
  });
});
