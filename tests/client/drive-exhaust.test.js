import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  SpaceRenderer,
  buildShipMesh3D,
  stepCriticalSpring,
  animateDriveExhaust3D,
  getDriveGlareTexture,
  GIMBAL_VISUAL_OMEGA,
} from '../../public/js/renderer.js';

function mockCanvas() {
  return {
    width: 800,
    height: 600,
    clientWidth: 800,
    clientHeight: 600,
    style: {},
    getContext: () => null,
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
  };
}

function frigateShip(gimbalYaw, gimbalPitch) {
  return {
    team: 'alpha',
    hullClass: 'nebulon_b',
    pos: { x: 0, y: 0, z: 0 },
    angle: 0,
    pitch: 0,
    mainDrive: { throttle: 0.8, gimbalYaw, gimbalPitch, isFiring: true },
  };
}

describe('Main drive exhaust FX', () => {
  it('critically damped spring settles ~98% in 0.5 s without overshoot', () => {
    const s = { value: 0, vel: 0 };
    let maxV = 0;
    let at250 = 0;
    for (let i = 0; i < 30; i++) {
      stepCriticalSpring(s, 1, 1 / 60);
      maxV = Math.max(maxV, s.value);
      if (i === 14) at250 = s.value;
    }
    expect(GIMBAL_VISUAL_OMEGA).toBeGreaterThan(0);
    expect(at250).toBeGreaterThan(0.6);
    expect(at250).toBeLessThan(0.95);
    expect(s.value).toBeGreaterThan(0.97);
    expect(maxV).toBeLessThanOrEqual(1.0000001);
  });

  it('spring is frame-rate independent (30 vs 60 FPS)', () => {
    const a = { value: 0, vel: 0 };
    const b = { value: 0, vel: 0 };
    for (let i = 0; i < 15; i++) stepCriticalSpring(a, 1, 1 / 30);
    for (let i = 0; i < 30; i++) stepCriticalSpring(b, 1, 1 / 60);
    expect(a.value).toBeCloseTo(b.value, 6);
  });

  it('visual gimbal snaps on first sync, then eases to a new angle over ~0.5 s', () => {
    const r = new SpaceRenderer(mockCanvas());
    r.syncShips3D({ alpha: frigateShip(0.25, -0.15) }, {}, 1 / 60);
    const pivot = r.shipMeshes.get('alpha').gimbalPivotGroup;
    expect(pivot.rotation.z).toBeCloseTo(0.25, 4);

    r.syncShips3D({ alpha: frigateShip(-0.25, 0.15) }, {}, 1 / 60);
    // One frame later it has barely moved
    expect(pivot.rotation.z).toBeGreaterThan(0.2);
    for (let i = 0; i < 14; i++) r.syncShips3D({ alpha: frigateShip(-0.25, 0.15) }, {}, 1 / 60);
    // Partway through at 0.25 s
    expect(pivot.rotation.z).toBeLessThan(0.0);
    expect(pivot.rotation.z).toBeGreaterThan(-0.25);
    for (let i = 0; i < 15; i++) r.syncShips3D({ alpha: frigateShip(-0.25, 0.15) }, {}, 1 / 60);
    // Essentially there by 0.5 s
    expect(pivot.rotation.z).toBeCloseTo(-0.25, 1);
    expect(pivot.rotation.y).toBeCloseTo(0.15, 1);
  });

  it('exhaust cones are open-ended additive shaders (no cap outline) with a gleam sprite per nozzle', () => {
    for (const hc of ['rocinante', 'nebulon_b', 'yamato', 'galactica', 'nx01']) {
      const mesh = buildShipMesh3D(hc, 'alpha');
      const fx = mesh.userData.driveExhaust;
      expect(fx).toBeDefined();
      let cones = 0;
      mesh.drivePlumeGroup.traverse((c) => {
        if (c.isMesh) {
          cones++;
          expect(c.geometry.parameters.openEnded).toBe(true);
          expect(c.material.isShaderMaterial).toBe(true);
          expect(c.material.blending).toBe(THREE.AdditiveBlending);
          expect(c.material.depthWrite).toBe(false);
        }
      });
      expect(cones).toBeGreaterThanOrEqual(2);
      expect(fx.glares.length).toBe(cones / 2);
    }
  });

  it('shader follows GLSL ES 1.00 rules and fades the silhouette', () => {
    const mesh = buildShipMesh3D('nebulon_b', 'alpha');
    const frag = mesh.userData.driveExhaust.materials[0].fragmentShader;
    expect(frag).toMatch(/dot\(n, v\)/);
    expect(frag).not.toMatch(/\btanh\b|\bround\(|\bin vec|\bout vec/);
  });

  it('animateDriveExhaust3D drives intensity, time and gleam opacity from throttle', () => {
    const mesh = buildShipMesh3D('rocinante', 'alpha');
    animateDriveExhaust3D(mesh, 0.1, 1.0);
    const fx = mesh.userData.driveExhaust;
    expect(fx.materials[0].uniforms.uTime.value).toBeCloseTo(0.1, 6);
    expect(fx.materials[0].uniforms.uIntensity.value).toBeGreaterThan(0.9);
    expect(fx.glares[0].sprite.material.opacity).toBeGreaterThan(0.5);
    animateDriveExhaust3D(mesh, 0.1, 0);
    expect(fx.materials[0].uniforms.uIntensity.value).toBe(0);
    expect(fx.glares[0].sprite.material.opacity).toBe(0);
  });

  it('gleam texture is cached and has a zero-alpha border', () => {
    const tex = getDriveGlareTexture();
    expect(getDriveGlareTexture() === tex).toBe(true);
    expect(tex.generateMipmaps).toBe(false);
    const d = tex.image.data;
    let borderMax = 0;
    for (let x = 0; x < 128; x++) borderMax = Math.max(borderMax, d[x * 4 + 3], d[(127 * 128 + x) * 4 + 3]);
    expect(borderMax).toBe(0);
    expect(d[(64 * 128 + 64) * 4 + 3]).toBeGreaterThan(200);
  });
});
