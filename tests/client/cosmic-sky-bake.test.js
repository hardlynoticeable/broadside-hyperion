/**
 * BROADSIDE HYPERION - Cosmic sky dome cube-map bake (headless, fake renderer)
 */
import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';

import { CosmicBackdrop, SKY_CUBE_FACE_SIZE } from '../../public/js/cosmic-backdrop.js';
import { SpaceRenderer } from '../../public/js/renderer.js';

/** Minimal surface used by THREE.CubeCamera.update. */
function makeFakeRenderer() {
  const r = {
    autoClear: false,
    coordinateSystem: THREE.WebGLCoordinateSystem,
    xr: { enabled: false },
    _target: null,
    renders: [],
    setTargetCalls: [],
    getRenderTarget() { return this._target; },
    getActiveCubeFace() { return 0; },
    getActiveMipmapLevel() { return 0; },
    setRenderTarget(t, face = 0) { this._target = t; this.setTargetCalls.push([t, face]); },
    render: vi.fn(function (scene, cam) { r.renders.push({ scene, cam, autoClear: r.autoClear }); }),
    clear: vi.fn(),
    clearDepth: vi.fn(),
  };
  return r;
}

describe('Cosmic sky cube bake', () => {
  it('exports a 512 face size', () => {
    expect(SKY_CUBE_FACE_SIZE).toBe(512);
  });

  it('T1: starts procedural and not baked', () => {
    const b = new CosmicBackdrop();
    expect(b.skyDome.material.fragmentShader).toContain('fbm3');
    expect(b.isSkyBaked).toBe(false);
    b.dispose();
  });

  it('T2: bakes once into six faces and swaps the dome to a cube-sampling material', () => {
    const b = new CosmicBackdrop();
    const r = makeFakeRenderer();
    r._target = 'prevTarget';
    let bakeMatSeen = null;
    r.render.mockImplementation((scene) => {
      r.renders.push({ scene });
      const mesh = scene.children.find((c) => c.isMesh);
      if (mesh) bakeMatSeen = mesh.material;
    });
    const proceduralMat = b.skyDome.material;

    expect(b.ensureSkyBaked(r)).toBe(true);
    expect(r.render).toHaveBeenCalledTimes(6);
    expect(r.renders.every((x) => x.scene !== b.scene)).toBe(true);
    expect(r.setTargetCalls.slice(0, 6).map((c) => c[1])).toEqual([0, 1, 2, 3, 4, 5]);
    expect(r._target).toBe('prevTarget'); // previous render target restored
    expect(r.autoClear).toBe(false);
    expect(b.isSkyBaked).toBe(true);

    expect(b.ensureSkyBaked(r)).toBe(true);
    expect(r.render).toHaveBeenCalledTimes(6);

    const read = b.skyDome.material;
    expect(read).not.toBe(proceduralMat);
    expect(read.fragmentShader).toContain('samplerCube');
    expect(read.fragmentShader).not.toContain('fbm3');
    expect(read.uniforms.uSky.value).toBe(b._skyCubeRT.texture);
    expect(read.uniforms.uIntensity).toBeDefined();
    expect(read.uniforms.uBhDir.value.length()).toBeCloseTo(1, 5);
    expect(read.uniforms.uTime).toBeDefined();
    expect(read.depthWrite).toBe(false);
    expect(read.depthTest).toBe(false);
    expect(read.side).toBe(THREE.BackSide);
    expect(b._skyCubeRT.width).toBe(SKY_CUBE_FACE_SIZE);
    expect(b._skyCubeRT.texture.type).toBe(THREE.UnsignedByteType);

    expect(bakeMatSeen.fragmentShader).toContain('fbm3');
    expect(bakeMatSeen.fragmentShader).not.toContain('uBhDir');
    b.dispose();
  });

  it('T3: syncCamera updates the read material uBhDir after baking', () => {
    const b = new CosmicBackdrop();
    b.setViewMode('spectator');
    b.ensureSkyBaked(makeFakeRenderer());
    const cam = new THREE.PerspectiveCamera(50, 16 / 9, 1, 20000);
    cam.position.set(-2000, -1975, 3420);
    b.syncCamera(cam);
    const a = b.skyDome.material.uniforms.uBhDir.value.clone();
    cam.position.set(2000, -1975, 3420);
    b.syncCamera(cam);
    expect(b.skyDome.material.uniforms.uBhDir.value.distanceTo(a)).toBeGreaterThan(1e-3);
    b.dispose();
  });

  it('T4: intensity changes reach the read material', () => {
    const b = new CosmicBackdrop();
    b.ensureSkyBaked(makeFakeRenderer());
    b.setViewMode('spectator');
    expect(b.skyDome.material.uniforms.uIntensity.value).toBeCloseTo(0.78, 6);
    b.update(0.016);
    expect(b.skyDome.material.uniforms.uIntensity.value).toBeCloseTo(0.78, 6);
    b.dispose();
  });

  it('T5: invalidate restores procedural, disposes the cube, and re-bakes on demand', () => {
    const b = new CosmicBackdrop();
    const r = makeFakeRenderer();
    b.ensureSkyBaked(r);
    const rt = b._skyCubeRT;
    const spy = vi.spyOn(rt, 'dispose');
    b.invalidateSkyBake();
    expect(spy).toHaveBeenCalled();
    expect(b.isSkyBaked).toBe(false);
    expect(b.skyDome.material.fragmentShader).toContain('fbm3');
    expect(b._shaderMaterials.some((m) => m.fragmentShader.includes('samplerCube'))).toBe(false);
    r.render.mockClear();
    expect(b.ensureSkyBaked(r)).toBe(true);
    expect(r.render).toHaveBeenCalledTimes(6);
    expect(b._skyCubeRT).not.toBe(rt);
    b.dispose();
  });

  it('T6: unsupported renderers keep the procedural material', () => {
    const b = new CosmicBackdrop();
    expect(b.ensureSkyBaked(null)).toBe(false);
    expect(b.ensureSkyBaked({ render() {} })).toBe(false);
    expect(b.skyDome.material.fragmentShader).toContain('fbm3');
    const broken = makeFakeRenderer();
    broken.render = () => { throw new Error('boom'); };
    expect(b.ensureSkyBaked(broken)).toBe(false);
    expect(b.isSkyBaked).toBe(false);
    expect(b.skyDome.material.fragmentShader).toContain('fbm3');
    b.dispose();
  });

  it('T7: shaders follow GLSL ES 1.00 rules and use textureCube', () => {
    const b = new CosmicBackdrop();
    let bake = null;
    const r = makeFakeRenderer();
    r.render.mockImplementation((scene) => {
      const m = scene.children.find((c) => c.isMesh);
      if (m) bake = m.material;
    });
    b.ensureSkyBaked(r);
    const read = b.skyDome.material;
    expect(read.fragmentShader).toContain('textureCube(');
    for (const mat of [bake, read]) {
      for (const src of [mat.vertexShader, mat.fragmentShader]) {
        expect(src).not.toMatch(/\btanh\s*\(/);
        expect(src).not.toMatch(/\bround\s*\(/);
        expect(src).not.toMatch(/^\s*(in|out)\s+/m);
        expect(src).not.toMatch(/\btexture\s*\(/);
      }
      expect(mat.fragmentShader).toContain('precision highp float;');
    }
    b.dispose();
  });

  it('T8: renderSceneWithBackdrop3D bakes only in the two-pass branch', () => {
    const renderer = new SpaceRenderer(null);
    const spy = vi.spyOn(renderer.cosmicBackdrop, 'ensureSkyBaked');
    const cam = new THREE.PerspectiveCamera(50, 1.5, 1, 10000);
    renderer.webglRenderer = { autoClear: true, render: vi.fn() };
    renderer.renderSceneWithBackdrop3D(cam);
    expect(spy).not.toHaveBeenCalled();
    renderer.webglRenderer = {
      autoClear: true, clear: vi.fn(), clearDepth: vi.fn(), render: vi.fn(),
    };
    renderer.renderSceneWithBackdrop3D(cam);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('dispose releases the cube render target', () => {
    const b = new CosmicBackdrop();
    b.ensureSkyBaked(makeFakeRenderer());
    const spy = vi.spyOn(b._skyCubeRT, 'dispose');
    b.dispose();
    expect(spy).toHaveBeenCalled();
  });
});
