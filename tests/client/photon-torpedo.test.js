/**
 * BROADSIDE HYPERION — Photon-torpedo energy-ball torpedoes (public/js/renderer.js, Gotcha #64).
 */

import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import {
  SpaceRenderer,
  hashStr,
  PHOTON_FLARE_FRAGMENT_SHADER,
} from '../../public/js/renderer.js';

function createMockContext() {
  const noop = vi.fn();
  const gradMock = { addColorStop: vi.fn() };
  return {
    save: noop, restore: noop, translate: noop, rotate: noop, scale: noop, setTransform: noop,
    beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop, quadraticCurveTo: noop,
    bezierCurveTo: noop, arc: noop, rect: noop, clearRect: noop, fillRect: noop, strokeRect: noop,
    fill: noop, stroke: noop, setLineDash: noop, fillText: noop,
    createRadialGradient: vi.fn(() => gradMock),
    createLinearGradient: vi.fn(() => gradMock),
    fillStyle: '#000000', strokeStyle: '#ffffff', lineWidth: 1, shadowColor: '', shadowBlur: 0,
    globalAlpha: 1.0, font: '', textAlign: '',
  };
}

function createMockCanvas(width = 1280, height = 720) {
  const ctx = createMockContext();
  return {
    width, height, clientWidth: width, clientHeight: height,
    getContext: vi.fn(() => ctx),
    getBoundingClientRect: vi.fn(() => ({ width, height, left: 0, top: 0 })),
  };
}

function torp(id, torpedoType, extra = {}) {
  return { id, type: 'torpedo', torpedoType, pos: { x: 10, y: 20, z: 5 }, vel: { x: 100, y: 0, z: 0 }, ...extra };
}

function makeRenderer() {
  return new SpaceRenderer(createMockCanvas());
}

describe('Photon-torpedo energy ball', () => {
  it('T2: uses the per-type tint, with heavy > standard > swarm flare size', () => {
    const r = makeRenderer();
    r.syncProjectiles3D([
      torp('std', 'standard_torpedoes'),
      torp('none', undefined),
      torp('heavy', 'heavy_torpedoes'),
      torp('emp', 'emp_torpedoes'),
      torp('swarm', 'swarm_missiles'),
    ], 0.016);
    const expected = { std: 0xff4d1a, none: 0xff4d1a, heavy: 0xff1f3d, emp: 0x4da6ff, swarm: 0xffb020 };
    for (const [id, hex] of Object.entries(expected)) {
      const g = r.projectileMeshes.get(id);
      expect(g.userData.photonTorpedo).toBe(true);
      expect(g.userData.flare.material.uniforms.uTint.value.getHex()).toBe(hex);
      const halo = g.children.find((c) => c.geometry?.parameters?.radius === 5.5);
      expect(halo.material.color.getHex()).toBe(hex);
    }
    const size = (id) => r.projectileMeshes.get(id).userData.flare.scale.x;
    expect(size('heavy')).toBeGreaterThan(size('std'));
    expect(size('std')).toBeGreaterThan(size('swarm'));
    const flare = r.projectileMeshes.get('std').userData.flare;
    expect(flare.renderOrder).toBe(997);
    expect(flare.frustumCulled).toBe(false);
  });

  it('T3: same-type torpedoes share geometry and materials; different types differ', () => {
    const r = makeRenderer();
    r.syncProjectiles3D([torp('a', 'emp_torpedoes'), torp('b', 'emp_torpedoes'), torp('c', 'heavy_torpedoes')], 0.016);
    const a = r.projectileMeshes.get('a');
    const b = r.projectileMeshes.get('b');
    const c = r.projectileMeshes.get('c');
    expect(a.userData.flare.material === b.userData.flare.material).toBe(true);
    expect(a.userData.flare.geometry === b.userData.flare.geometry).toBe(true);
    expect(a.userData.flare.material === c.userData.flare.material).toBe(false);
    for (let i = 0; i < a.children.length; i++) {
      expect(a.children[i].geometry === b.children[i].geometry).toBe(true);
      expect(a.children[i].material === b.children[i].material).toBe(true);
    }
  });

  it('T4: uTime advances by dt once per syncProjectiles3D call', () => {
    const r = makeRenderer();
    r.syncProjectiles3D([torp('a', 'emp_torpedoes'), torp('b', 'emp_torpedoes')], 0.1);
    const mat = r.projectileMeshes.get('a').userData.flare.material;
    const t0 = mat.uniforms.uTime.value;
    r.syncProjectiles3D([torp('a', 'emp_torpedoes'), torp('b', 'emp_torpedoes')], 0.25);
    expect(mat.uniforms.uTime.value - t0).toBeCloseTo(0.25, 9);
  });

  it('T6: shared assets survive torpedo removal and type change', () => {
    const r = makeRenderer();
    r.syncProjectiles3D([torp('a', 'emp_torpedoes')], 0.016);
    const first = r.projectileMeshes.get('a');
    const mat = first.userData.flare.material;
    const dispose = vi.spyOn(mat, 'dispose');
    r.syncProjectiles3D([torp('a', 'swarm_missiles')], 0.016);
    expect(r.projectileMeshes.get('a')).not.toBe(first);
    r.syncProjectiles3D([], 0.016);
    expect(r.projectileMeshes.size).toBe(0);
    r.clearEffects3D?.();
    expect(dispose).not.toHaveBeenCalled();
  });

  it('T5: flare world quaternion equals camera quaternion * rotZ(per-id angle)', () => {
    const r = makeRenderer();
    r.camera3d.quaternion.setFromEuler(new THREE.Euler(0.7, -1.1, 0.4, 'XYZ')).normalize();
    r.syncProjectiles3D([torp('bb', 'standard_torpedoes', { vel: { x: 100, y: 100, z: 100 } })], 0.016);
    r.scene.updateMatrixWorld(true);
    const g = r.projectileMeshes.get('bb');
    const angle = g.userData.flareAngle;
    expect(angle).toBeCloseTo((hashStr('bb') / 4294967296) * Math.PI * 2, 9);
    const want = r.camera3d.quaternion.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), angle));
    const got = g.userData.flare.getWorldQuaternion(new THREE.Quaternion());
    expect(Math.abs(got.dot(want))).toBeGreaterThan(1 - 1e-6);
    // Plane normal (+Z) parallel to the camera view axis (+Z of the camera frame).
    const n = new THREE.Vector3(0, 0, 1).applyQuaternion(got);
    const camZ = new THREE.Vector3(0, 0, 1).applyQuaternion(r.camera3d.quaternion);
    expect(Math.abs(n.dot(camZ))).toBeGreaterThan(1 - 1e-6);
  });

  it('T7: flare shader obeys strict GLSL ES 1.00 literal rules', () => {
    const src = PHOTON_FLARE_FRAGMENT_SHADER;
    expect(src).not.toMatch(/\btanh\s*\(/);
    expect(src).not.toMatch(/\bround\s*\(/);
    expect(src).not.toMatch(/^\s*(in|out)\s/m);
    expect(src).toContain('1.0 - smoothstep(0.8, 1.0, r)');
    const stripped = src
      .replace(/for \(int i = 0; i < 11; i\+\+\)/g, '')
      .replace(/\b[A-Za-z_]\w*/g, ' ');
    const bareInts = stripped.match(/(?<![\w.])\d+(?![\w.])/g) || [];
    expect(bareInts).toEqual([]);
    expect(src).toContain('uTime');
    expect(src).toContain('uTint');
    expect(src).toContain('uSeed');
  });

  it('T8: 2D fallback draws a radial-gradient ball and never calls ellipse', () => {
    const r = makeRenderer();
    const ctx = createMockContext();
    ctx.ellipse = vi.fn();
    r.drawProjectile(ctx, torp('x', 'emp_torpedoes', { pos: { x: 0, y: 0 } }));
    expect(ctx.createRadialGradient).toHaveBeenCalled();
    expect(ctx.ellipse).not.toHaveBeenCalled();
    const bare = createMockContext();
    delete bare.createRadialGradient;
    expect(() => r.drawProjectile(bare, torp('y', undefined, { pos: { x: 0, y: 0 } }))).not.toThrow();
  });
});
