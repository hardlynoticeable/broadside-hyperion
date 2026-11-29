/**
 * BROADSIDE HYPERION — PostFx & CosmicBackdrop HDR/IBL Upgrade Tests (Headless)
 */
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

import {
  BLOOM_MIP_COUNT,
  DEFAULT_BLOOM_CONFIG,
  POSTFX_FULLSCREEN_VERTEX_SHADER,
  POSTFX_EXTRACT_FRAGMENT_SHADER,
  POSTFX_DOWNSAMPLE_FRAGMENT_SHADER,
  POSTFX_UPSAMPLE_FRAGMENT_SHADER,
  POSTFX_COMPOSITE_FRAGMENT_SHADER,
  PostFx,
} from '../../public/js/post-fx.js';
import { CosmicBackdrop } from '../../public/js/cosmic-backdrop.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../../');
const postFxPath = path.resolve(rootDir, 'public/js/post-fx.js');
const swPath = path.resolve(rootDir, 'public/sw.js');
const EMOJI_REGEX = /\p{Extended_Pictographic}/u;

function makePostFxRenderer({
  width = 1280,
  height = 720,
  isWebGL2 = true,
  maxSamples = 8,
  hasFloat = true,
  hasHalfFloat = false,
} = {}) {
  const targetCalls = [];
  const renders = [];
  const scissorCalls = [];
  let currentTarget = null;

  const renderer = {
    autoClear: true,
    capabilities: { isWebGL2, maxSamples },
    extensions: {
      has: vi.fn((name) => {
        if (name === 'EXT_color_buffer_float') return hasFloat;
        if (name === 'EXT_color_buffer_half_float') return hasHalfFloat;
        return false;
      }),
    },
    getDrawingBufferSize: vi.fn((out) => {
      out.set(width, height);
      return out;
    }),
    getRenderTarget: vi.fn(() => currentTarget),
    setRenderTarget: vi.fn((t) => {
      currentTarget = t;
      targetCalls.push(t);
    }),
    setScissorTest: vi.fn((flag) => scissorCalls.push(flag)),
    render: vi.fn((scene, cam) => {
      renders.push({
        target: currentTarget,
        material: scene.children[0]?.material ?? null,
        cam,
      });
    }),
    clear: vi.fn(),
    clearDepth: vi.fn(),
    targetCalls,
    renders,
    scissorCalls,
  };
  return renderer;
}

describe('PostFx module & shaders', () => {
  it('exports expected constants and has zero emojis or DOM access', () => {
    const src = fs.readFileSync(postFxPath, 'utf8');
    expect(EMOJI_REGEX.test(src)).toBe(false);
    expect(src).not.toMatch(/\bdocument\b|\bwindow\b/);
    expect(BLOOM_MIP_COUNT).toBe(5);
    expect(DEFAULT_BLOOM_CONFIG).toEqual({
      threshold: 0.85,
      softKnee: 0.35,
      strength: 0.42,
      radius: 1.0,
    });
  });

  it('all shaders strictly follow GLSL ES 1.00 rules', () => {
    const frags = [
      POSTFX_EXTRACT_FRAGMENT_SHADER,
      POSTFX_DOWNSAMPLE_FRAGMENT_SHADER,
      POSTFX_UPSAMPLE_FRAGMENT_SHADER,
      POSTFX_COMPOSITE_FRAGMENT_SHADER,
    ];
    for (const frag of frags) {
      expect(frag).toContain('precision highp float;');
      expect(frag).toContain('texture2D(');
      expect(frag).toContain('gl_FragColor');
    }
    for (const src of [POSTFX_FULLSCREEN_VERTEX_SHADER, ...frags]) {
      expect(src).not.toMatch(/\btanh\s*\(/);
      expect(src).not.toMatch(/\bround\s*\(/);
      expect(src).not.toMatch(/^\s*(in|out)\s+/m);
      expect(src).not.toMatch(/\btexture\s*\(/);
    }
  });

  it('PostFx.isSupported checks renderer APIs and float/half-float extensions', () => {
    expect(PostFx.isSupported(null)).toBe(false);
    expect(PostFx.isSupported({ render() {} })).toBe(false);
    expect(PostFx.isSupported(makePostFxRenderer({ hasFloat: false, hasHalfFloat: false }))).toBe(false);
    expect(PostFx.isSupported(makePostFxRenderer({ hasFloat: true, hasHalfFloat: false }))).toBe(true);
    expect(PostFx.isSupported(makePostFxRenderer({ hasFloat: false, hasHalfFloat: true }))).toBe(true);

    const noExt = makePostFxRenderer();
    delete noExt.extensions;
    expect(PostFx.isSupported(noExt)).toBe(true);
  });

  it('allocates HalfFloat targets, executes 10-pass bloom pipeline, and restores renderer state', () => {
    const pfx = new PostFx();
    const renderer = makePostFxRenderer({ width: 1280, height: 720, isWebGL2: true, maxSamples: 8 });
    const prevTarget = { id: 'previous' };
    renderer.setRenderTarget(prevTarget);
    renderer.targetCalls.length = 0;

    let sceneDrawnIntoHdr = false;
    const ok = pfx.render({
      renderer,
      exposure: 1.3,
      strength: 0.5,
      renderSceneFn: () => {
        sceneDrawnIntoHdr = renderer.getRenderTarget() === pfx._hdrSceneRT;
      },
    });

    expect(ok).toBe(true);
    expect(sceneDrawnIntoHdr).toBe(true);
    expect(renderer.scissorCalls).toEqual([false]);
    expect(renderer.getRenderTarget()).toBe(prevTarget);
    expect(renderer.autoClear).toBe(true);

    expect(pfx._hdrSceneRT.width).toBe(1280);
    expect(pfx._hdrSceneRT.height).toBe(720);
    expect(pfx._hdrSceneRT.samples).toBe(4);
    expect(pfx._hdrSceneRT.texture.type).toBe(THREE.HalfFloatType);
    expect(pfx._hdrSceneRT.texture.colorSpace).toBe(THREE.LinearSRGBColorSpace);
    expect(pfx._hdrSceneRT.depthBuffer).toBe(true);
    expect(pfx._hdrSceneRT.stencilBuffer).toBe(false);

    expect(pfx._downRTs.map((rt) => [rt.width, rt.height])).toEqual([
      [640, 360],
      [320, 180],
      [160, 90],
      [80, 45],
      [40, 22],
    ]);
    expect(pfx._upRTs.map((rt) => [rt.width, rt.height])).toEqual([
      [640, 360],
      [320, 180],
      [160, 90],
      [80, 45],
    ]);
    for (const rt of [...pfx._downRTs, ...pfx._upRTs]) {
      expect(rt.texture.type).toBe(THREE.HalfFloatType);
      expect(rt.texture.colorSpace).toBe(THREE.LinearSRGBColorSpace);
      expect(rt.depthBuffer).toBe(false);
    }

    // 1 extract + 4 downsample + 4 upsample + 1 composite = 10 quad renders
    expect(renderer.renders).toHaveLength(10);
    expect(renderer.renders[0].target).toBe(pfx._downRTs[0]);
    expect(renderer.renders[0].material).toBe(pfx._extractMat);
    expect(renderer.renders[4].target).toBe(pfx._downRTs[4]);
    expect(renderer.renders[4].material).toBe(pfx._downMat);
    expect(renderer.renders[5].target).toBe(pfx._upRTs[3]);
    expect(renderer.renders[5].material).toBe(pfx._upMat);
    expect(renderer.renders[8].target).toBe(pfx._upRTs[0]);
    expect(renderer.renders[8].material).toBe(pfx._upMat);
    expect(renderer.renders[9].target).toBe(null);
    expect(renderer.renders[9].material).toBe(pfx._compositeMat);
    expect(pfx._compositeMat.uniforms.uExposure.value).toBeCloseTo(1.3, 6);
    expect(pfx._compositeMat.uniforms.uBloomStrength.value).toBeCloseTo(0.5, 6);

    // Resizing disposes old RTs and reallocates; tiny 4x4 clamps mips to 1x1
    const oldHdr = pfx._hdrSceneRT;
    const disposeSpy = vi.spyOn(oldHdr, 'dispose');
    renderer.getDrawingBufferSize.mockImplementation((out) => out.set(4, 4));
    pfx.render({ renderer, renderSceneFn: () => {} });
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(pfx._downRTs.map((rt) => [rt.width, rt.height])).toEqual([
      [2, 2],
      [1, 1],
      [1, 1],
      [1, 1],
      [1, 1],
    ]);

    pfx.dispose();
  });

  it('guards 0-size buffers and restores state when renderSceneFn throws', () => {
    const pfx = new PostFx();
    const zeroRenderer = makePostFxRenderer({ width: 0, height: 720 });
    expect(pfx.render({ renderer: zeroRenderer, renderSceneFn: () => {} })).toBe(false);

    const renderer = makePostFxRenderer({ width: 320, height: 240 });
    const prevTarget = { id: 'restoreMe' };
    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = false;

    expect(() =>
      pfx.render({
        renderer,
        renderSceneFn: () => {
          throw new Error('scene render fail');
        },
      })
    ).toThrow('scene render fail');

    expect(renderer.getRenderTarget()).toBe(prevTarget);
    expect(renderer.autoClear).toBe(false);
    pfx.dispose();
  });
});

describe('CosmicBackdrop linear output & PMREM environment bake', () => {
  it('setLinearOutput toggles uLinearize on procedural and baked read materials only', () => {
    const b = new CosmicBackdrop();
    expect(b.skyDome.material.uniforms.uLinearize.value).toBe(0.0);
    expect(b.skyDome.material.fragmentShader).toContain('pow(max(1e-4, outCol.r), 2.2)');

    b.setLinearOutput(true);
    expect(b.skyDome.material.uniforms.uLinearize.value).toBe(1.0);

    let bakeMatSeen = null;
    const r = {
      autoClear: false,
      coordinateSystem: THREE.WebGLCoordinateSystem,
      xr: { enabled: false },
      _target: null,
      getRenderTarget() { return this._target; },
      getActiveCubeFace() { return 0; },
      getActiveMipmapLevel() { return 0; },
      setRenderTarget(t) { this._target = t; },
      render(scene) {
        const m = scene.children.find((c) => c.isMesh);
        if (m) bakeMatSeen = m.material;
      },
      clear() {},
      clearDepth() {},
    };
    b.ensureSkyBaked(r);
    expect(b.skyDome.material.uniforms.uLinearize.value).toBe(1.0);
    expect(bakeMatSeen.fragmentShader).not.toContain('uLinearize');

    b.setLinearOutput(false);
    expect(b.skyDome.material.uniforms.uLinearize.value).toBe(0.0);
    expect(b._skyProceduralMaterial.uniforms.uLinearize.value).toBe(0.0);

    b.dispose();
  });

  it('ensureEnvironmentBaked guards incomplete renderers and invalidates/disposes cleanly', () => {
    const b = new CosmicBackdrop();
    expect(b.isEnvBaked).toBe(false);
    expect(b.envTexture).toBe(null);

    // Missing getClearColor / capabilities returns null safely
    expect(b.ensureEnvironmentBaked(null)).toBe(null);
    expect(b.ensureEnvironmentBaked({ render() {} })).toBe(null);
    expect(b.isEnvBaked).toBe(false);

    // Fake PMREM via spy on THREE.PMREMGenerator prototype
    const fakeTex = { id: 'pmremTex' };
    const fakePMREM = {
      texture: fakeTex,
      dispose: vi.fn(),
    };
    const fromSceneSpy = vi.spyOn(THREE.PMREMGenerator.prototype, 'fromScene').mockReturnValue(fakePMREM);
    const pmremDisposeSpy = vi.spyOn(THREE.PMREMGenerator.prototype, 'dispose').mockImplementation(() => {});

    try {
      const prevTarget = { id: 'prev' };
      const capableRenderer = {
        autoClear: false,
        xr: { enabled: false },
        capabilities: { isWebGL2: true },
        _target: prevTarget,
        render: vi.fn(),
        setRenderTarget: vi.fn(function (t) { this._target = t; }),
        getRenderTarget: vi.fn(function () { return this._target; }),
        getClearColor: vi.fn(() => new THREE.Color(0x000000)),
      };

      const tex = b.ensureEnvironmentBaked(capableRenderer);
      expect(tex).toBe(fakeTex);
      expect(b.isEnvBaked).toBe(true);
      expect(b.envTexture).toBe(fakeTex);
      expect(capableRenderer._target).toBe(prevTarget);
      expect(capableRenderer.autoClear).toBe(false);
      expect(fromSceneSpy).toHaveBeenCalledTimes(1);
      expect(pmremDisposeSpy).toHaveBeenCalledTimes(1);

      // Idempotent second call
      expect(b.ensureEnvironmentBaked(capableRenderer)).toBe(fakeTex);
      expect(fromSceneSpy).toHaveBeenCalledTimes(1);

      b.invalidateEnvironmentBake();
      expect(fakePMREM.dispose).toHaveBeenCalledTimes(1);
      expect(b.isEnvBaked).toBe(false);
      expect(b.envTexture).toBe(null);
    } finally {
      fromSceneSpy.mockRestore();
      pmremDisposeSpy.mockRestore();
      b.dispose();
    }
  });
});

describe('Service Worker post-fx precache registration', () => {
  it('lists /js/post-fx.js immediately after /js/explosion-fx.js', () => {
    const sw = fs.readFileSync(swPath, 'utf8');
    expect(sw).toContain("const CACHE_VERSION = 'broadside-hyperion-v1';");
    const explosionIdx = sw.indexOf("'/js/explosion-fx.js'");
    const postFxIdx = sw.indexOf("'/js/post-fx.js'");
    expect(explosionIdx).toBeGreaterThan(-1);
    expect(postFxIdx).toBeGreaterThan(explosionIdx);
  });
});
