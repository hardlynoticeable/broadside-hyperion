/**
 * BROADSIDE HYPERION — SpaceRenderer PMREM IBL, PostFx Bloom & Deterministic Ship Explosions Tests
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as THREE from 'three';

let mockWebglRendererFactory = null;

vi.mock('three', async (importOriginal) => {
  const actual = await importOriginal();
  function WebGLRendererProxy(...args) {
    if (mockWebglRendererFactory) {
      return mockWebglRendererFactory(...args);
    }
    return new actual.WebGLRenderer(...args);
  }
  return {
    ...actual,
    WebGLRenderer: WebGLRendererProxy,
  };
});

import { SpaceRenderer } from '../../public/js/renderer.js';
import { PostFx } from '../../public/js/post-fx.js';

afterEach(() => {
  mockWebglRendererFactory = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function makeFakeWebGLRenderer({
  width = 1280,
  height = 720,
  hasFloat = true,
  hasHalfFloat = false,
  isWebGL2 = true,
  maxSamples = 4,
} = {}) {
  let currentTarget = null;
  const renderer = {
    autoClear: true,
    toneMapping: THREE.NoToneMapping,
    toneMappingExposure: 1.2,
    coordinateSystem: THREE.WebGLCoordinateSystem,
    xr: { enabled: false },
    capabilities: { isWebGL2, maxSamples },
    extensions: {
      has: vi.fn((name) => {
        if (name === 'EXT_color_buffer_float') return hasFloat;
        if (name === 'EXT_color_buffer_half_float') return hasHalfFloat;
        return false;
      }),
    },
    setPixelRatio: vi.fn(),
    setSize: vi.fn(),
    setClearColor: vi.fn(),
    getClearColor: vi.fn(() => new THREE.Color(0x000000)),
    setScissorTest: vi.fn(),
    setViewport: vi.fn(),
    setScissor: vi.fn(),
    getDrawingBufferSize: vi.fn((out) => {
      out.set(width, height);
      return out;
    }),
    getRenderTarget: vi.fn(() => currentTarget),
    getActiveCubeFace: vi.fn(() => 0),
    getActiveMipmapLevel: vi.fn(() => 0),
    setRenderTarget: vi.fn((t) => {
      currentTarget = t;
    }),
    clear: vi.fn(),
    clearDepth: vi.fn(),
    render: vi.fn(),
  };
  return renderer;
}

describe('SpaceRenderer PMREM Environment & Quality Controls', () => {
  it('initLighting3D sets scene.environment to null and environmentIntensity to 0.75', () => {
    const r = new SpaceRenderer(null);
    expect(r.scene.environment).toBeNull();
    expect(r.scene.environmentIntensity).toBe(0.75);
    expect(r.qualityBloomEnabled).toBe(true);
    expect(r._postFx).toBeNull();
    r.dispose();
  });

  it('syncEnvironmentLight3D bakes PMREM env, setBackdropEnabled(false) clears it and true restores it', () => {
    const r = new SpaceRenderer(null);
    const gl = makeFakeWebGLRenderer();
    r.webglRenderer = gl;

    const fakeEnvTex = { id: 'pmrem-env-tex' };
    const ensureEnvSpy = vi.spyOn(r.cosmicBackdrop, 'ensureEnvironmentBaked').mockImplementation(() => {
      r.cosmicBackdrop._envPMREM = { texture: fakeEnvTex, dispose: vi.fn() };
      return fakeEnvTex;
    });

    r.syncEnvironmentLight3D();
    expect(ensureEnvSpy).toHaveBeenCalledTimes(1);
    expect(ensureEnvSpy).toHaveBeenCalledWith(gl);
    expect(r.scene.environment).toBe(fakeEnvTex);

    // Calling again does not re-bake because isEnvBaked is true
    r.syncEnvironmentLight3D();
    expect(ensureEnvSpy).toHaveBeenCalledTimes(1);

    // Disabling backdrop clears scene.environment
    r.setBackdropEnabled(false);
    expect(r.qualityBackdropEnabled).toBe(false);
    expect(r.scene.environment).toBeNull();

    // syncEnvironmentLight3D stays null while backdrop is disabled
    r.syncEnvironmentLight3D();
    expect(r.scene.environment).toBeNull();

    // Re-enabling restores cached envTexture
    r.setBackdropEnabled(true);
    expect(r.qualityBackdropEnabled).toBe(true);
    expect(r.scene.environment).toBe(fakeEnvTex);

    r.dispose();
  });

  it('applyQualitySettings maps high/medium to bloom enabled and low/minimal to bloom disabled', () => {
    const r = new SpaceRenderer(null);

    // high tier
    r.applyQualitySettings({ pixelRatio: 1.5, fxScale: 1, backdropEnabled: true });
    expect(r.qualityBloomEnabled).toBe(true);

    // medium tier
    r.applyQualitySettings({ pixelRatio: 1.0, fxScale: 0.75, backdropEnabled: true });
    expect(r.qualityBloomEnabled).toBe(true);

    // low tier
    r.applyQualitySettings({ pixelRatio: 0.75, fxScale: 0.5, backdropEnabled: false });
    expect(r.qualityBloomEnabled).toBe(false);

    // minimal tier
    r.applyQualitySettings({ pixelRatio: 0.6, fxScale: 0.25, backdropEnabled: false });
    expect(r.qualityBloomEnabled).toBe(false);

    // explicit bloomEnabled overrides fxScale inference
    r.applyQualitySettings({ pixelRatio: 1.5, fxScale: 1, backdropEnabled: true, bloomEnabled: false });
    expect(r.qualityBloomEnabled).toBe(false);

    r.applyQualitySettings({ pixelRatio: 0.6, fxScale: 0.25, backdropEnabled: false, bloomEnabled: true });
    expect(r.qualityBloomEnabled).toBe(true);

    r.dispose();
  });
});

describe('SpaceRenderer PostFx Main Viewport & Context Recovery', () => {
  it('_renderMainViewport3D uses PostFx when supported & enabled, toggling linear output', () => {
    const r = new SpaceRenderer(null);
    const gl = makeFakeWebGLRenderer();
    r.webglRenderer = gl;
    const cam = new THREE.PerspectiveCamera(45, 16 / 9, 10, 60000);

    const linearTrace = [];
    const origSetLinear = r.cosmicBackdrop.setLinearOutput.bind(r.cosmicBackdrop);
    vi.spyOn(r.cosmicBackdrop, 'setLinearOutput').mockImplementation((flag) => {
      linearTrace.push(flag);
      origSetLinear(flag);
    });
    const sceneSpy = vi.spyOn(r, 'renderSceneWithBackdrop3D').mockImplementation(() => {
      linearTrace.push('renderScene');
    });

    const postFxRenderSpy = vi.spyOn(PostFx.prototype, 'render').mockImplementation(({ renderSceneFn }) => {
      renderSceneFn();
      return true;
    });

    r._renderMainViewport3D(cam, false);
    expect(r._postFx).toBeInstanceOf(PostFx);
    expect(postFxRenderSpy).toHaveBeenCalledTimes(1);
    expect(postFxRenderSpy.mock.calls[0][0].strength).toBeCloseTo(0.42, 6);
    expect(postFxRenderSpy.mock.calls[0][0].exposure).toBeCloseTo(1.2, 6);
    expect(sceneSpy).toHaveBeenCalledWith(cam);
    expect(linearTrace).toEqual([true, 'renderScene', false]);

    // Replay mode bumps bloom strength to 0.50
    r._renderMainViewport3D(cam, true);
    expect(postFxRenderSpy).toHaveBeenCalledTimes(2);
    expect(postFxRenderSpy.mock.calls[1][0].strength).toBeCloseTo(0.50, 6);

    r.dispose();
  });

  it('_renderMainViewport3D falls back to renderSceneWithBackdrop3D when bloom disabled, unsupported, or throwing', () => {
    const r = new SpaceRenderer(null);
    const gl = makeFakeWebGLRenderer();
    r.webglRenderer = gl;
    const cam = new THREE.PerspectiveCamera(45, 16 / 9, 10, 60000);

    const sceneSpy = vi.spyOn(r, 'renderSceneWithBackdrop3D').mockImplementation(() => {});
    const postFxRenderSpy = vi.spyOn(PostFx.prototype, 'render').mockImplementation(() => true);

    // 1. Disabled via qualityBloomEnabled = false
    r.setBloomEnabled(false);
    r._renderMainViewport3D(cam, false);
    expect(postFxRenderSpy).not.toHaveBeenCalled();
    expect(sceneSpy).toHaveBeenCalledTimes(1);

    // 2. Unsupported renderer (no float/half-float extension)
    r.setBloomEnabled(true);
    r.webglRenderer = makeFakeWebGLRenderer({ hasFloat: false, hasHalfFloat: false });
    r._renderMainViewport3D(cam, false);
    expect(postFxRenderSpy).not.toHaveBeenCalled();
    expect(sceneSpy).toHaveBeenCalledTimes(2);

    // 3. PostFx.render throws -> restores linear output false and falls back cleanly
    r.webglRenderer = gl;
    const setLinearSpy = vi.spyOn(r.cosmicBackdrop, 'setLinearOutput');
    postFxRenderSpy.mockImplementation(({ renderSceneFn }) => {
      renderSceneFn();
      throw new Error('boom');
    });
    sceneSpy.mockClear();
    r._renderMainViewport3D(cam, false);
    // Called once inside renderSceneFn (before throw) and once in fallback
    expect(sceneSpy).toHaveBeenCalledTimes(2);
    expect(setLinearSpy).toHaveBeenLastCalledWith(false);

    r.dispose();
  });

  it('render() uses _renderMainViewport3D for the main scene and keeps PiPs on the default framebuffer', () => {
    const r = new SpaceRenderer(null);
    const gl = makeFakeWebGLRenderer();
    r.webglRenderer = gl;

    const mainSpy = vi.spyOn(r, '_renderMainViewport3D').mockImplementation(() => {});
    const wormholeSpy = vi.spyOn(r, 'renderWormholeOverlay').mockImplementation(() => {});
    const pipSpy = vi.spyOn(r, 'renderMultiAnglePips3D').mockImplementation(() => {});

    const snap = {
      state: 'playing',
      tick: 100,
      events: [],
      projectiles: [],
      ships: {
        alpha: {
          id: 'alpha',
          team: 'alpha',
          hullClass: 'nebulon_b',
          pos: { x: 0, y: 0, z: 0 },
          vel: { x: 0, y: 0, z: 0 },
          angle: 0,
          pitch: 0,
          rollAngle: 0,
          hullHp: 1000,
          maxHullHp: 1000,
          shields: { fore: 100, aft: 100, port: 100, starboard: 100, online: { fore: true, aft: true, port: true, starboard: true } },
          hyperspace: { state: 'ready', charge: 0 },
          wormhole: { state: 'idle', transitCount: 0 },
        },
      },
      sector: { arenaRadius: 5250, asteroids: [], asteroidFragments: [], gravityWells: [], ionNebulae: [] },
    };

    const pipSlots = [{ el: {}, view: 'dorsal' }];
    r.render(snap, { cameraMode: 'helm_pov', myShipTeam: 'alpha', pipSlots, dt: 0.016 });

    expect(mainSpy).toHaveBeenCalledTimes(1);
    expect(mainSpy.mock.calls[0][1]).toBe(false);
    expect(wormholeSpy).toHaveBeenCalledTimes(1);
    expect(pipSpy).toHaveBeenCalledWith(pipSlots, snap.ships.alpha);

    r.dispose();
  });

  it('webglcontextrestored invalidates _skyCubeRT, _envPMREM, scene.environment, and _postFx', () => {
    const listeners = new Map();
    class FakeHTMLCanvasElement {
      constructor() {
        this.width = 1280;
        this.height = 720;
      }
      addEventListener(type, fn) {
        listeners.set(type, fn);
      }
    }
    vi.stubGlobal('HTMLCanvasElement', FakeHTMLCanvasElement);
    vi.stubGlobal('WebGLRenderingContext', function FakeGL() {});

    const gl = makeFakeWebGLRenderer();
    mockWebglRendererFactory = () => gl;

    const canvas = new FakeHTMLCanvasElement();
    const r = new SpaceRenderer(canvas);

    // Seed baked sky, baked PMREM env, scene.environment, and PostFx targets
    const skyRT = { dispose: vi.fn() };
    const envPMREM = { texture: { id: 'env' }, dispose: vi.fn() };
    r.cosmicBackdrop._skyCubeRT = skyRT;
    r.cosmicBackdrop._envPMREM = envPMREM;
    r.scene.environment = envPMREM.texture;
    r._postFx = new PostFx();
    const postFxInvalidateSpy = vi.spyOn(r._postFx, 'invalidate');
    const skyInvalidateSpy = vi.spyOn(r.cosmicBackdrop, 'invalidateSkyBake');
    const envInvalidateSpy = vi.spyOn(r.cosmicBackdrop, 'invalidateEnvironmentBake');

    expect(listeners.has('webglcontextrestored')).toBe(true);
    listeners.get('webglcontextrestored')();

    expect(skyInvalidateSpy).toHaveBeenCalledTimes(1);
    expect(envInvalidateSpy).toHaveBeenCalledTimes(1);
    expect(skyRT.dispose).toHaveBeenCalledTimes(1);
    expect(envPMREM.dispose).toHaveBeenCalledTimes(1);
    expect(r.scene.environment).toBeNull();
    expect(postFxInvalidateSpy).toHaveBeenCalledTimes(1);

    r.dispose();
  });

  it('dispose() cleans up _postFx and cosmicBackdrop safely in headless mode', () => {
    const r = new SpaceRenderer(null);
    r._postFx = new PostFx();
    const postFxDisposeSpy = vi.spyOn(r._postFx, 'dispose');
    const backdropDisposeSpy = vi.spyOn(r.cosmicBackdrop, 'dispose');
    r.waveMotionFx = { clear: vi.fn(), dispose: vi.fn() };
    const waveDisposeSpy = r.waveMotionFx.dispose;

    r.dispose();

    expect(postFxDisposeSpy).toHaveBeenCalledTimes(1);
    expect(r._postFx).toBeNull();
    expect(backdropDisposeSpy).toHaveBeenCalledTimes(1);
    expect(waveDisposeSpy).toHaveBeenCalledTimes(1);
    expect(r.scene.environment).toBeNull();

    // Calling dispose() a second time does not throw
    expect(() => r.dispose()).not.toThrow();
  });
});

describe('Deterministic Seeded Ship Explosions across Replay Passes', () => {
  function captureExplosionSnapshot(exp) {
    return {
      seedPhase: exp.seedPhase,
      puffs: exp.puffs.map((p) => ({
        rate: p.rate,
        size: p.size,
        pos: p.mesh.position.toArray(),
        seed: p.mesh.material.uniforms.uSeed?.value,
      })),
      rings: exp.rings.map((ring) => ring.material.uniforms.uSeed?.value),
      shockSeed: exp.shock.material.uniforms.uSeed?.value,
      secondaries: exp.secondaries.map((s) => ({
        t: s.t,
        radius: s.radius,
        pos: s.mesh.position.toArray(),
        seed: s.mesh.material.uniforms.uSeed?.value,
      })),
      smoke: exp.smoke.map((s) => ({
        startAt: s.startAt,
        size: s.size,
        vx: s.vx,
        vy: s.vy,
        vz: s.vz,
        pos: s.mesh.position.toArray(),
        color: s.mesh.material.color.toArray(),
        seed: s.mesh.material.uniforms.uSeed?.value,
      })),
      fragments: exp.fragments.map((f) => ({
        vx: f.vx,
        vy: f.vy,
        vz: f.vz,
        rx: f.rx,
        ry: f.ry,
        rz: f.rz,
        launchAt: f.launchAt,
        isEmber: f.isEmber,
        emberPhase: f.emberPhase,
        dragBase: f.dragBase,
      })),
    };
  }

  function advanceExplosionTrace(renderer, steps, dt) {
    const trace = [];
    for (let i = 0; i < steps; i++) {
      const exp = renderer.explosions3D[0];
      exp.life += dt;
      renderer.updateExplosion3D(exp, dt);
      trace.push({
        t: exp.life,
        lightIntensity: exp.light.intensity,
        emberOpacities: exp.fragments
          .filter((f) => f.isEmber)
          .map((f) => f.mesh.material.opacity),
      });
    }
    return trace;
  }

  it('produces identical explosion parameters and light/ember evolution after clearEffects3D() across passes', () => {
    const r = new SpaceRenderer(null);
    const pos = { x: 420, y: -180, z: 65 };

    // Pass 1
    r.triggerShipExplosion3D('omega', pos, 'nebulon_b', 'omega');
    expect(r.explosions3D).toHaveLength(1);
    const pass1Snap = captureExplosionSnapshot(r.explosions3D[0]);
    const pass1Trace = advanceExplosionTrace(r, 150, 1 / 60); // spans t=0..2.5s (pre + post climax)

    // Clear between replay passes
    r.clearEffects3D();
    expect(r.explosions3D).toHaveLength(0);

    // Pass 2
    r.triggerShipExplosion3D('omega', pos, 'nebulon_b', 'omega');
    expect(r.explosions3D).toHaveLength(1);
    const pass2Snap = captureExplosionSnapshot(r.explosions3D[0]);
    const pass2Trace = advanceExplosionTrace(r, 150, 1 / 60);

    expect(pass2Snap).toEqual(pass1Snap);
    expect(pass2Trace).toEqual(pass1Trace);
    // Sanity check that flicker varies over time rather than being constant
    const uniqueIntensities = new Set(pass1Trace.map((x) => x.lightIntensity));
    expect(uniqueIntensities.size).toBeGreaterThan(20);

    r.dispose();
  });
});
