/**
 * BROADSIDE HYPERION - Server-driven asteroid orientation (spinQ) in the renderer (headless)
 */
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { SpaceRenderer } from '../../public/js/renderer.js';
import { asteroidEulerAt } from '../../public/js/asteroid-fracture.js';

function makeRenderer() {
  return new SpaceRenderer(null);
}

function baseQuat(seed, t) {
  const e = asteroidEulerAt(seed, t);
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(e.x, e.y, e.z, 'XYZ'));
}

function spinQFromAxis(axis, angle) {
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(...axis).normalize(), angle);
  return { x: q.x, y: q.y, z: q.z, w: q.w };
}

function expectQuatClose(actual, expected, digits = 6) {
  for (const k of ['x', 'y', 'z', 'w']) {
    expect(actual[k]).toBeCloseTo(expected[k], digits);
  }
}

describe('asteroid spinQ orientation', () => {
  const seed = 31337;
  const t = 42.5;

  it('sets mesh quaternion to spinQ * base tumble when spinQ is present', () => {
    const r = makeRenderer();
    const spinQ = spinQFromAxis([1, 2, 3], 0.9);
    const ast = [{ id: 'ast_s', pos: { x: 0, y: 0, z: 0 }, radius: 80, shapeSeed: seed, spinQ }];
    r.syncAsteroids3D(ast, 0.016, t);
    const mesh = r.asteroidMeshes.get('ast_s');
    const sq = new THREE.Quaternion(spinQ.x, spinQ.y, spinQ.z, spinQ.w);
    const expected = sq.multiply(baseQuat(seed, t));
    expectQuatClose(mesh.quaternion, expected);
  });

  it('keeps the plain Euler result when spinQ is absent', () => {
    const r = makeRenderer();
    const ast = [{ id: 'ast_n', pos: { x: 0, y: 0, z: 0 }, radius: 80, shapeSeed: seed }];
    r.syncAsteroids3D(ast, 0.016, t);
    const mesh = r.asteroidMeshes.get('ast_n');
    const e = asteroidEulerAt(seed, t);
    expect(mesh.rotation.x).toBeCloseTo(e.x, 9);
    expect(mesh.rotation.y).toBeCloseTo(e.y, 9);
    expect(mesh.rotation.z).toBeCloseTo(e.z, 9);
    expect(mesh.rotation.order).toBe('XYZ');
    expectQuatClose(mesh.quaternion, baseQuat(seed, t));
  });

  it('returns to the plain Euler result when spinQ is removed', () => {
    const r = makeRenderer();
    const spinQ = spinQFromAxis([0, 1, 0], 0.4);
    r.syncAsteroids3D([{ id: 'ast_t', pos: { x: 0, y: 0, z: 0 }, radius: 80, shapeSeed: seed, spinQ }], 0.016, t);
    r.syncAsteroids3D([{ id: 'ast_t', pos: { x: 0, y: 0, z: 0 }, radius: 80, shapeSeed: seed }], 0, t);
    const e = asteroidEulerAt(seed, t);
    expect(r.asteroidMeshes.get('ast_t').rotation.x).toBeCloseTo(e.x, 9);
    expect(r.asteroidMeshes.get('ast_t').rotation.z).toBeCloseTo(e.z, 9);
  });

  it('fragment with parentSpinQ gets qSpin * parentSpinQ * base', () => {
    const r = makeRenderer();
    const parentSpinQ = spinQFromAxis([1, -1, 0.5], 1.1);
    const frag = {
      id: 'f_ps', parentId: 'ast_1', cellIndex: 0, cellCount: 4, shapeSeed: 777, parentRadius: 100,
      pos: { x: 10, y: 20, z: 5 }, vel: { x: 0, y: 0, z: 0 }, radius: 40,
      spinAxis: { x: 0, y: 0, z: 1 }, spinRate: 0.8, breakTime: 3, age: 0.5, destroyed: false,
      parentSpinQ,
    };
    r.syncAsteroidFragments3D([frag]);
    const actual = r.fragmentMeshes.get('f_ps').quaternion;
    const qSpin = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.8 * 0.5);
    const pq = new THREE.Quaternion(parentSpinQ.x, parentSpinQ.y, parentSpinQ.z, parentSpinQ.w);
    const expected = qSpin.multiply(pq).multiply(baseQuat(777, 3));
    expectQuatClose(actual, expected);
  });

  it('fragment without parentSpinQ keeps qSpin * base', () => {
    const r = makeRenderer();
    const frag = {
      id: 'f_np', parentId: 'ast_1', cellIndex: 0, cellCount: 4, shapeSeed: 777, parentRadius: 100,
      pos: { x: 10, y: 20, z: 5 }, vel: { x: 0, y: 0, z: 0 }, radius: 40,
      spinAxis: { x: 0, y: 0, z: 1 }, spinRate: 0.8, breakTime: 3, age: 0.5, destroyed: false,
    };
    r.syncAsteroidFragments3D([frag]);
    const qSpin = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.8 * 0.5);
    expectQuatClose(r.fragmentMeshes.get('f_np').quaternion, qSpin.multiply(baseQuat(777, 3)));
  });
});
