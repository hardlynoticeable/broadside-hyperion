/**
 * BROADSIDE HYPERION — Compound Hull Hit Volumes (Single Source of Truth)
 *
 * Pure ES module (zero Three.js, zero DOM, zero src/ or public/ imports).
 * Primitives are defined in ship body-local coordinates (+X bow, +Y starboard, +Z dorsal).
 */

import { isKnownHullKey, resolveHullKey } from './hull-registry.js';

function deepFreeze(obj) {
  if (obj === null || typeof obj !== 'object') return obj;
  Object.freeze(obj);
  for (const key of Object.keys(obj)) {
    deepFreeze(obj[key]);
  }
  return obj;
}

export const HULL_HIT_PRIMITIVES = deepFreeze({
  nx01: [
    { type: 'disc', center: { x: 35, y: 0, z: 2 }, normal: { x: 0, y: 0, z: 1 }, radius: 66, halfThickness: 12 },
    { type: 'capsule', a: { x: -105, y: -36, z: 10 }, b: { x: -20, y: -36, z: 10 }, radius: 12 },
    { type: 'capsule', a: { x: -105, y: 36, z: 10 }, b: { x: -20, y: 36, z: 10 }, radius: 12 },
    { type: 'capsule', a: { x: -45, y: 0, z: 0 }, b: { x: 15, y: 0, z: 0 }, radius: 18 },
  ],
  galactica: [
    { type: 'capsule', a: { x: -260, y: 0, z: 0 }, b: { x: 260, y: 0, z: 0 }, radius: 48 },
    { type: 'capsule', a: { x: -115, y: -92, z: -6 }, b: { x: 85, y: -92, z: -6 }, radius: 28 },
    { type: 'capsule', a: { x: -115, y: 92, z: -6 }, b: { x: 85, y: 92, z: -6 }, radius: 28 },
  ],
  nebulon_b: [
    { type: 'capsule', a: { x: 85, y: 0, z: 18 }, b: { x: 140, y: 0, z: 18 }, radius: 28 },
    { type: 'capsule', a: { x: -140, y: 0, z: 24 }, b: { x: 95, y: 0, z: 24 }, radius: 16 },
    { type: 'capsule', a: { x: -145, y: 0, z: 10 }, b: { x: -65, y: 0, z: 10 }, radius: 32 },
    { type: 'capsule', a: { x: -40, y: 0, z: -48 }, b: { x: 25, y: 0, z: -22 }, radius: 18 },
  ],
  yamato: [
    { type: 'capsule', a: { x: -140, y: 0, z: 0 }, b: { x: 145, y: 0, z: 0 }, radius: 26 },
    { type: 'capsule', a: { x: -40, y: 0, z: 22 }, b: { x: 25, y: 0, z: 28 }, radius: 16 },
    { type: 'capsule', a: { x: -155, y: 0, z: 4 }, b: { x: -100, y: 0, z: 4 }, radius: 28 },
  ],
  rocinante: [
    { type: 'capsule', a: { x: -16, y: 0, z: 0 }, b: { x: 18, y: 0, z: 0 }, radius: 7.5 },
    { type: 'sphere', center: { x: -17, y: 0, z: 0 }, radius: 10.5 },
  ],
});

/**
 * Returns the frozen compound hit primitives array for any canonical hull ID or legacy alias,
 * or null if the hull key is unknown/missing.
 *
 * @param {string|null|undefined} hullKey
 * @returns {ReadonlyArray<object>|null}
 */
export function getHullHitPrimitives(hullKey) {
  if (!isKnownHullKey(hullKey)) return null;
  return HULL_HIT_PRIMITIVES[resolveHullKey(hullKey)] || null;
}
