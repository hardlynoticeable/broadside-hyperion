import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import * as R from '../../public/js/renderer.js';
import {
  hashStr, createPrng, ASTEROID_SPIN, buildAsteroidShape, asteroidRadialScale,
  asteroidEulerAt, eulerXYZToMatrix, applyMatrix3, localThreeToPhysics,
  physicsToThree, threeToPhysics, computeFractureCells, assignFractureCell,
} from '../../public/js/asteroid-fracture.js';

const rnd = createPrng(777);
const randDir = () => {
  const th = rnd() * Math.PI * 2;
  const z = 2 * rnd() - 1;
  const r = Math.sqrt(1 - z * z);
  return [r * Math.cos(th), r * Math.sin(th), z];
};

describe('asteroid-fracture', () => {
  it('hashStr/createPrng match renderer.js', () => {
    expect(typeof R.hashStr).toBe('function');
    for (const s of ['ast_1', '', 'abc:frac', 'zz']) expect(hashStr(s)).toBe(R.hashStr(s));
    const a = createPrng(12345), b = R.createPrng(12345);
    for (let i = 0; i < 50; i++) expect(a()).toBe(b());
  });

  it('computeFractureCells is deterministic', () => {
    expect(computeFractureCells(4242, 120)).toEqual(computeFractureCells(4242, 120));
  });

  it('N in 4..6, volumeFrac sums to 1, pivots inside, cells non-empty', () => {
    const seen = new Set();
    for (let s = 0; s < 50; s++) {
      const seed = hashStr('seed' + s);
      const radius = 40 + s;
      const f = computeFractureCells(seed, radius);
      seen.add(f.count);
      expect(f.count).toBeGreaterThanOrEqual(4);
      expect(f.count).toBeLessThanOrEqual(6);
      expect(f.cells.length).toBe(f.count);
      expect(f.seeds.length).toBe(f.count);
      const sum = f.cells.reduce((a, c) => a + c.volumeFrac, 0);
      expect(Math.abs(sum - 1)).toBeLessThan(1e-9);
      for (const c of f.cells) {
        expect(Math.hypot(c.pivotLocal.x, c.pivotLocal.y, c.pivotLocal.z)).toBeLessThan(radius);
        expect(c.volumeFrac).toBeGreaterThan(0);
        expect(c.boundRadius).toBeGreaterThan(0);
      }
      // non-empty: re-sample directions; each cell must claim at least one
      const claimed = new Set();
      for (let i = 0; i < 2000; i++) {
        const [x, y, z] = randDir();
        claimed.add(assignFractureCell(f.cells, x, y, z));
      }
      expect(claimed.size).toBe(f.count);
    }
    expect(seen.size).toBeGreaterThan(1);
  });

  it('eulerXYZToMatrix equals THREE makeRotationFromEuler', () => {
    for (let i = 0; i < 20; i++) {
      const e = { x: rnd() * 6.28, y: rnd() * 6.28, z: rnd() * 6.28 };
      const m4 = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(e.x, e.y, e.z, 'XYZ'));
      const el = m4.elements; // column-major
      const expected = [el[0], el[4], el[8], el[1], el[5], el[9], el[2], el[6], el[10]];
      const m = eulerXYZToMatrix(e);
      for (let k = 0; k < 9; k++) expect(m[k]).toBeCloseTo(expected[k], 12);
    }
  });

  it('localThreeToPhysics rotates then flips y', () => {
    const e = { x: 0.3, y: 1.1, z: 2.0 };
    const v = { x: 1, y: 2, z: 3 };
    const r = applyMatrix3(eulerXYZToMatrix(e), v);
    expect(localThreeToPhysics(v, e)).toEqual({ x: r.x, y: -r.y, z: r.z });
    expect(threeToPhysics(physicsToThree({ x: 1, y: 2, z: 3 }))).toEqual({ x: 1, y: 2, z: 3 });
  });

  it('asteroidRadialScale stays within [0.72, 1.18]', () => {
    for (let s = 0; s < 20; s++) {
      const shape = buildAsteroidShape(hashStr('r' + s));
      for (let i = 0; i < 2000; i++) {
        const [x, y, z] = randDir();
        const v = asteroidRadialScale(shape, x, y, z);
        expect(v).toBeGreaterThanOrEqual(0.72);
        expect(v).toBeLessThanOrEqual(1.18);
      }
    }
  });

  it('buildAsteroidShape accepts number or string and is deterministic', () => {
    const a = buildAsteroidShape(hashStr('ast_9'));
    const b = buildAsteroidShape('ast_9');
    expect(a.p1).toBe(b.p1);
    expect(a.craters).toEqual(b.craters);
    expect(a.craters.length).toBeGreaterThanOrEqual(4);
    expect(a.fissures.length).toBeGreaterThanOrEqual(2);
  });

  it('asteroidEulerAt is deterministic and spins linearly', () => {
    const e0 = asteroidEulerAt(99, 0);
    expect(asteroidEulerAt(99, 0)).toEqual(e0);
    for (const k of ['x', 'y', 'z']) {
      expect(e0[k]).toBeGreaterThanOrEqual(0);
      expect(e0[k]).toBeLessThan(Math.PI * 2);
    }
    const e = asteroidEulerAt(99, 7.5);
    for (const k of ['x', 'y', 'z']) expect(e[k] - e0[k]).toBeCloseTo(ASTEROID_SPIN[k] * 7.5, 12);
  });
});
