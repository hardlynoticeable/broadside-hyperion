/**
 * BROADSIDE HYPERION - render pixel-ratio cap and PiP viewport units.
 * three.js multiplies setViewport/setScissor by the renderer pixel ratio itself,
 * so the renderer must pass CSS px; only the mirror copy reads backing pixels.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { SpaceRenderer, MAX_RENDER_PIXEL_RATIO } from '../../public/js/renderer.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('render pixel ratio cap', () => {
  it('caps a devicePixelRatio of 3 at MAX_RENDER_PIXEL_RATIO', () => {
    expect(MAX_RENDER_PIXEL_RATIO).toBe(1.5);
    vi.stubGlobal('window', { devicePixelRatio: 3, innerWidth: 800, innerHeight: 600 });
    const r = new SpaceRenderer(null);
    expect(r.dpr).toBe(1.5);
  });

  it('keeps low ratios unchanged', () => {
    vi.stubGlobal('window', { devicePixelRatio: 1, innerWidth: 800, innerHeight: 600 });
    expect(new SpaceRenderer(null).dpr).toBe(1);
  });
});

describe('renderMultiAnglePips3D viewport units at dpr 2', () => {
  function makeFake(blackout) {
    const gl = {
      setScissorTest: vi.fn(), setViewport: vi.fn(), setScissor: vi.fn(), render: vi.fn(),
      setClearColor: vi.fn(), clear: vi.fn(),
    };
    const el = {
      getBoundingClientRect: () => ({ left: 100, right: 240, top: 20, bottom: 110, width: 140, height: 90 }),
      classList: { contains: () => true },
      getContext: () => null,
    };
    const fake = {
      webglRenderer: gl,
      canvas: { width: 2560, height: 1440, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }) },
      dpr: 2, width: 1280, height: 720, scene: {},
      isExternalBlackoutActive: () => blackout,
      shipMeshes: new Map(),
      pipCamera: {
        aspect: 1, position: { set() {} }, up: { set() {}, copy() {} },
        updateProjectionMatrix() {}, lookAt() {}, updateMatrixWorld() {},
      },
    };
    return { gl, el, fake };
  }

  for (const blackout of [false, true]) {
    it(`passes CSS px to three.js and 2x px to the mirror (${blackout ? 'blackout' : 'normal'})`, () => {
      const { gl, el, fake } = makeFake(blackout);
      const spy = vi.spyOn(SpaceRenderer, 'copyPipToMirror').mockImplementation(() => {});
      SpaceRenderer.prototype.renderMultiAnglePips3D.call(fake, [{ el, view: 'dorsal' }],
        { team: 'alpha', pos: { x: 0, y: 0, z: 0 } });
      // y = 720 - 110 = 610 (WebGL y is bottom-up)
      expect(gl.setViewport.mock.calls[0]).toEqual([100, 610, 140, 90]);
      expect(gl.setScissor.mock.calls[0]).toEqual([100, 610, 140, 90]);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0].slice(2, 6)).toEqual([200, 1220, 280, 180]);
      expect(gl.setViewport.mock.calls.at(-1)).toEqual([0, 0, 1280, 720]);
      expect(gl.setScissorTest.mock.calls.at(-1)).toEqual([false]);
    });
  }
});
