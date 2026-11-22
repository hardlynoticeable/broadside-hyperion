import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  asteroidEulerAt,
  eulerXYZToMatrix,
  localThreeToPhysics,
  localThreeToPhysicsM,
  quatIdentity,
  quatMultiply,
  quatNormalize,
  quatFromAxisAngle,
  quatFromEulerXYZ,
  quatToMatrix3,
  physicsAngVelToThree,
  integrateSpinQuat,
  multiplyMatrix3,
  asteroidRotationMatrix,
} from '../../public/js/asteroid-fracture.js';

/** Deterministic pseudo-random sequence for test inputs (not the module PRNG). */
function sampleRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const toThreeQuat = (q) => new THREE.Quaternion(q.x, q.y, q.z, q.w);
const fromThreeQuat = (q) => ({ x: q.x, y: q.y, z: q.z, w: q.w });

function expectArrayClose(actual, expected, tol) {
  expect(actual.length).toBe(expected.length);
  for (let i = 0; i < expected.length; i++) {
    expect(Math.abs(actual[i] - expected[i])).toBeLessThanOrEqual(tol);
  }
}

function threeMatrixToFlat(m) {
  const e = m.elements; // column-major
  return [e[0], e[4], e[8], e[1], e[5], e[9], e[2], e[6], e[10]];
}

describe('quaternion math matches THREE', () => {
  const rng = sampleRng(2026);
  const randAngle = () => (rng() * 2 - 1) * Math.PI * 2;
  const randEuler = () => ({ x: randAngle(), y: randAngle(), z: randAngle() });
  const randAxis = () => ({ x: rng() * 2 - 1, y: rng() * 2 - 1, z: rng() * 2 - 1 });

  it('quatIdentity is the identity quaternion', () => {
    expect(quatIdentity()).toEqual({ x: 0, y: 0, z: 0, w: 1 });
  });

  it('quatFromEulerXYZ matches THREE setFromEuler(XYZ) for random inputs', () => {
    for (let i = 0; i < 25; i++) {
      const e = randEuler();
      const ref = new THREE.Quaternion().setFromEuler(new THREE.Euler(e.x, e.y, e.z, 'XYZ'));
      const q = quatFromEulerXYZ(e);
      expect(Math.abs(q.x - ref.x)).toBeLessThan(1e-9);
      expect(Math.abs(q.y - ref.y)).toBeLessThan(1e-9);
      expect(Math.abs(q.z - ref.z)).toBeLessThan(1e-9);
      expect(Math.abs(q.w - ref.w)).toBeLessThan(1e-9);
    }
  });

  it('quatMultiply matches THREE multiplyQuaternions for random inputs', () => {
    for (let i = 0; i < 25; i++) {
      const a = quatFromEulerXYZ(randEuler());
      const b = quatFromAxisAngle(randAxis(), randAngle());
      const ref = new THREE.Quaternion().multiplyQuaternions(toThreeQuat(a), toThreeQuat(b));
      const q = quatMultiply(a, b);
      expect(Math.abs(q.x - ref.x)).toBeLessThan(1e-9);
      expect(Math.abs(q.y - ref.y)).toBeLessThan(1e-9);
      expect(Math.abs(q.z - ref.z)).toBeLessThan(1e-9);
      expect(Math.abs(q.w - ref.w)).toBeLessThan(1e-9);
    }
  });

  it('quatFromAxisAngle matches THREE setFromAxisAngle (unnormalized axis too)', () => {
    for (let i = 0; i < 25; i++) {
      const axis = randAxis();
      const angle = randAngle();
      const ref = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(axis.x, axis.y, axis.z).normalize(),
        angle,
      );
      const q = quatFromAxisAngle(axis, angle);
      expect(Math.abs(q.x - ref.x)).toBeLessThan(1e-9);
      expect(Math.abs(q.y - ref.y)).toBeLessThan(1e-9);
      expect(Math.abs(q.z - ref.z)).toBeLessThan(1e-9);
      expect(Math.abs(q.w - ref.w)).toBeLessThan(1e-9);
    }
  });

  it('quatFromAxisAngle with a zero axis returns identity', () => {
    expect(quatFromAxisAngle({ x: 0, y: 0, z: 0 }, 1.3)).toEqual(quatIdentity());
  });

  it('quatNormalize returns a unit quaternion and identity for a zero quaternion', () => {
    const n = quatNormalize({ x: 0, y: 0, z: 0, w: 5 });
    expect(n).toEqual({ x: 0, y: 0, z: 0, w: 1 });
    const q = quatNormalize({ x: 1, y: 2, z: 3, w: 4 });
    expect(Math.hypot(q.x, q.y, q.z, q.w)).toBeCloseTo(1, 12);
    expect(quatNormalize({ x: 0, y: 0, z: 0, w: 0 })).toEqual(quatIdentity());
  });

  it('quatToMatrix3 matches THREE makeRotationFromQuaternion (upper-left 3x3)', () => {
    for (let i = 0; i < 25; i++) {
      const q = quatFromEulerXYZ(randEuler());
      const ref = new THREE.Matrix4().makeRotationFromQuaternion(toThreeQuat(q));
      expectArrayClose(quatToMatrix3(q), threeMatrixToFlat(ref).slice(0, 9), 1e-9);
    }
  });

  it('quatToMatrix3 of quatFromEulerXYZ equals eulerXYZToMatrix', () => {
    for (let i = 0; i < 25; i++) {
      const e = randEuler();
      expectArrayClose(quatToMatrix3(quatFromEulerXYZ(e)), eulerXYZToMatrix(e), 1e-9);
    }
  });

  it('multiplyMatrix3 matches THREE Matrix3 multiplication', () => {
    const a = eulerXYZToMatrix(randEuler());
    const b = eulerXYZToMatrix(randEuler());
    const ref = new THREE.Matrix3().fromArray([
      a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8],
    ]).multiply(new THREE.Matrix3().fromArray([
      b[0], b[3], b[6], b[1], b[4], b[7], b[2], b[5], b[8],
    ]));
    const out = threeMatrixToFlat(new THREE.Matrix4().setFromMatrix3(ref));
    expectArrayClose(multiplyMatrix3(a, b), out, 1e-9);
  });
});

describe('asteroidRotationMatrix', () => {
  it('equals eulerXYZToMatrix(asteroidEulerAt) exactly when spinQ is absent', () => {
    for (const seed of [1, 42, 12345, 987654]) {
      for (const t of [0, 0.5, 17.25]) {
        const expected = eulerXYZToMatrix(asteroidEulerAt(seed, t));
        expect(asteroidRotationMatrix(seed, t, undefined)).toEqual(expected);
      }
    }
  });

  it('equals the tumble matrix to 1e-12 with identity spinQ', () => {
    const expected = eulerXYZToMatrix(asteroidEulerAt(777, 3.5));
    expectArrayClose(asteroidRotationMatrix(777, 3.5, quatIdentity()), expected, 1e-12);
  });

  it('applies spinQ on top of the tumble (spinQ * base)', () => {
    const spinQ = quatFromAxisAngle({ x: 0.2, y: -0.4, z: 0.9 }, 0.8);
    const e = asteroidEulerAt(31, 2.0);
    const ref = new THREE.Matrix4().makeRotationFromQuaternion(toThreeQuat(spinQ));
    const baseRef = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(e.x, e.y, e.z, 'XYZ'));
    const combined = new THREE.Matrix4().multiplyMatrices(ref, baseRef);
    expectArrayClose(asteroidRotationMatrix(31, 2.0, spinQ), threeMatrixToFlat(combined), 1e-9);
  });
});

describe('physics angular velocity mapping', () => {
  it('physicsAngVelToThree flips x and z (reflection of the pseudovector)', () => {
    expect(physicsAngVelToThree({ x: 1, y: 2, z: 3 })).toEqual({ x: -1, y: 2, z: -3 });
  });

  it('a +z physics spin moves a point from +x toward physics +y (counter-clockwise)', () => {
    const q = integrateSpinQuat(null, { x: 0, y: 0, z: 1 }, 0.01);
    const m = quatToMatrix3(q);
    // three-local point (1, 0, 0) rotated by the spin, then mapped to physics axes
    const p = localThreeToPhysicsM({ x: 1, y: 0, z: 0 }, m);
    expect(p.y).toBeGreaterThan(0);
    expect(p.x).toBeLessThan(1);
    expect(Math.abs(p.z)).toBeLessThan(1e-12);
    // Physics +y is three -y, so the three-frame point moves toward negative y.
    const threeRot = applyRowMajor(m, { x: 1, y: 0, z: 0 });
    expect(threeRot.y).toBeLessThan(0);
  });

  it('integrateSpinQuat matches a physics-frame reference rotation by the same angle', () => {
    const w = { x: 0.3, y: -0.2, z: 0.9 };
    const dt = 0.05;
    const q = integrateSpinQuat(null, w, dt);
    const wThree = physicsAngVelToThree(w);
    const axis = new THREE.Vector3(wThree.x, wThree.y, wThree.z).normalize();
    const ref = new THREE.Quaternion().setFromAxisAngle(axis, Math.hypot(w.x, w.y, w.z) * dt);
    expect(Math.abs(q.x - ref.x)).toBeLessThan(1e-12);
    expect(Math.abs(q.y - ref.y)).toBeLessThan(1e-12);
    expect(Math.abs(q.z - ref.z)).toBeLessThan(1e-12);
    expect(Math.abs(q.w - ref.w)).toBeLessThan(1e-12);
  });

  it('integrateSpinQuat composes with an existing q as dq * q and stays normalized', () => {
    const q0 = quatFromEulerXYZ({ x: 0.4, y: -1.1, z: 2.0 });
    const w = { x: 0, y: 0, z: 0.5 };
    const dt = 0.1;
    const q = integrateSpinQuat(q0, w, dt);
    const dq = quatFromAxisAngle(physicsAngVelToThree(w), 0.5 * dt);
    const ref = quatMultiply(dq, q0);
    const len = Math.hypot(ref.x, ref.y, ref.z, ref.w);
    expect(Math.abs(q.x - ref.x / len)).toBeLessThan(1e-12);
    expect(Math.abs(q.w - ref.w / len)).toBeLessThan(1e-12);
    expect(Math.hypot(q.x, q.y, q.z, q.w)).toBeCloseTo(1, 12);
  });

  it('integrateSpinQuat with zero spin returns a normalized copy of q (or identity)', () => {
    const q = { x: 0, y: 0, z: 0, w: 2 };
    expect(integrateSpinQuat(q, { x: 0, y: 0, z: 0 }, 0.1)).toEqual({ x: 0, y: 0, z: 0, w: 1 });
    expect(integrateSpinQuat(undefined, { x: 0, y: 0, z: 0 }, 0.1)).toEqual(quatIdentity());
  });
});

describe('localThreeToPhysicsM', () => {
  it('equals localThreeToPhysics(vec, euler) for the matching Euler angles', () => {
    const rng = sampleRng(99);
    for (let i = 0; i < 25; i++) {
      const e = { x: rng() * 6, y: rng() * 6, z: rng() * 6 };
      const v = { x: rng() * 2 - 1, y: rng() * 2 - 1, z: rng() * 2 - 1 };
      const a = localThreeToPhysicsM(v, eulerXYZToMatrix(e));
      const b = localThreeToPhysics(v, e);
      expect(Math.abs(a.x - b.x)).toBeLessThan(1e-12);
      expect(Math.abs(a.y - b.y)).toBeLessThan(1e-12);
      expect(Math.abs(a.z - b.z)).toBeLessThan(1e-12);
    }
  });
});

/** Applies a row-major 3x3 to a vector (test-local helper). */
function applyRowMajor(m, v) {
  return {
    x: m[0] * v.x + m[1] * v.y + m[2] * v.z,
    y: m[3] * v.x + m[4] * v.y + m[5] * v.z,
    z: m[6] * v.x + m[7] * v.y + m[8] * v.z,
  };
}
