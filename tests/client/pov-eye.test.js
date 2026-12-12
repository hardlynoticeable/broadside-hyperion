/**
 * Command-deck POV eyes: per-class Helm and Weapons camera offsets must match the
 * documented command-deck positions and sit inside each ship's shield.
 */

import { describe, it, expect } from 'vitest';
import { SpaceRenderer, getPovEyeOffsets } from '../../public/js/renderer.js';
import { CORVETTE_SCALE } from '../../public/js/corvette-spec.js';
import { FRIGATE_SCALE, FRIGATE_SHIELD_CAPSULE } from '../../public/js/frigate-spec.js';
import { DREADNOUGHT_SCALE, DREADNOUGHT_SHIELD_CAPSULE } from '../../public/js/dreadnought-spec.js';
import { getCapsuleShieldGeometries } from '../../public/js/yamato-mesh.js';
import { RigidBody } from '../../src/physics/rigid-body.js';
import { shipPointHit } from '../../src/physics/hull-shape.js';

function headlessCanvas() {
  return {
    width: 1280,
    height: 720,
    clientWidth: 1280,
    clientHeight: 720,
    getContext: () => null,
    getBoundingClientRect: () => ({ width: 1280, height: 720, left: 0, top: 0 }),
  };
}

const CORVETTE_SHIELD_RADIUS = Math.round(28 * CORVETTE_SCALE * 10) / 10; // 32.2

function capsuleAxisDistance(x, y, z, spec) {
  const segHalf = spec.tipHalfLength - spec.radius;
  const cx = Math.max(-segHalf, Math.min(segHalf, x));
  return Math.hypot(x - cx, y, z);
}

describe('getPovEyeOffsets', () => {
  it('returns the command-deck eyes per hull class', () => {
    expect(getPovEyeOffsets('corvette')).toEqual({
      helm: { x: 16.8 * CORVETTE_SCALE, z: 2.6 * CORVETTE_SCALE },
      weapons: { x: 16.0 * CORVETTE_SCALE, z: 3.2 * CORVETTE_SCALE },
    });
    expect(getPovEyeOffsets('frigate')).toEqual({
      helm: { x: 25.0 * FRIGATE_SCALE, z: 8.6 * FRIGATE_SCALE },
      weapons: { x: 23.8 * FRIGATE_SCALE, z: 9.4 * FRIGATE_SCALE },
    });
    expect(getPovEyeOffsets('dreadnought')).toEqual({
      helm: { x: -6.5 * DREADNOUGHT_SCALE, z: 19.5 * DREADNOUGHT_SCALE },
      weapons: { x: -9 * DREADNOUGHT_SCALE, z: 20.8 * DREADNOUGHT_SCALE },
    });
  });
});

describe('POV camera eyes sit on the command deck inside the shield', () => {
  it('corvette: helm and weapons cameras match the command-deck offsets and lie inside the compound hull', () => {
    const renderer = new SpaceRenderer(headlessCanvas());
    const ship = { hullClass: 'corvette', pos: { x: 0, y: 0, z: 0 }, angle: 0, pitch: 0, rollAngle: 0 };
    const body = new RigidBody('corvette');
    const offsets = getPovEyeOffsets('corvette');

    renderer.updateHelmCamera3D(ship);
    const helm = renderer.camera3d.position;
    expect(helm.x).toBeCloseTo(offsets.helm.x, 3);
    expect(helm.z).toBeCloseTo(offsets.helm.z, 3);
    expect(Math.hypot(helm.x, helm.y, helm.z)).toBeLessThan(CORVETTE_SHIELD_RADIUS);
    expect(shipPointHit(body, { x: helm.x, y: -helm.y, z: helm.z }, 0)).toBe(true);

    renderer.updateWeaponsCamera3D(ship, 0, 0, 1);
    const weapons = renderer.camera3d.position;
    expect(weapons.x).toBeCloseTo(offsets.weapons.x, 3);
    expect(weapons.z).toBeCloseTo(offsets.weapons.z, 3);
    expect(Math.hypot(weapons.x, weapons.y, weapons.z)).toBeLessThan(CORVETTE_SHIELD_RADIUS);
    expect(shipPointHit(body, { x: weapons.x, y: -weapons.y, z: weapons.z }, 0)).toBe(true);
  });

  for (const [hullClass, spec] of [
    ['frigate', FRIGATE_SHIELD_CAPSULE],
    ['dreadnought', DREADNOUGHT_SHIELD_CAPSULE],
  ]) {
    it(`${hullClass}: helm and weapons cameras match offsets and lie strictly inside the shield capsule`, () => {
      const renderer = new SpaceRenderer(headlessCanvas());
      const ship = { hullClass, pos: { x: 0, y: 0, z: 0 }, angle: 0, pitch: 0, rollAngle: 0 };
      const body = new RigidBody(hullClass);
      const offsets = getPovEyeOffsets(hullClass);

      renderer.updateHelmCamera3D(ship);
      const helm = renderer.camera3d.position.clone();
      expect(helm.x).toBeCloseTo(offsets.helm.x, 3);
      expect(helm.z).toBeCloseTo(offsets.helm.z, 3);
      expect(capsuleAxisDistance(helm.x, helm.y, helm.z, spec)).toBeLessThan(spec.radius);
      expect(shipPointHit(body, { x: helm.x, y: -helm.y, z: helm.z }, 0)).toBe(true);

      renderer.updateWeaponsCamera3D(ship, 0, 0, 1);
      const weapons = renderer.camera3d.position.clone();
      expect(weapons.x).toBeCloseTo(offsets.weapons.x, 3);
      expect(weapons.z).toBeCloseTo(offsets.weapons.z, 3);
      expect(capsuleAxisDistance(weapons.x, weapons.y, weapons.z, spec)).toBeLessThan(spec.radius);
      expect(shipPointHit(body, { x: weapons.x, y: -weapons.y, z: weapons.z }, 0)).toBe(true);

      // Posed / translated ship: POV eye transformed to physics world stays inside the capsule
      const posed = { hullClass, pos: { x: 400, y: -250, z: 120 }, angle: 0.9, pitch: 0.35, rollAngle: 0.7 };
      const posedBody = new RigidBody(hullClass, { x: 400, y: -250, z: 120, angle: 0.9, pitch: 0.35, rollAngle: 0.7 });
      renderer.updateHelmCamera3D(posed);
      const pHelm = renderer.camera3d.position;
      expect(shipPointHit(posedBody, { x: pHelm.x, y: -pHelm.y, z: pHelm.z }, 0)).toBe(true);
    });
  }
});

describe('getCapsuleShieldGeometries caching', () => {
  it('caches Frigate and Dreadnought capsule shield geometries separately by spec', () => {
    const frigA = getCapsuleShieldGeometries(FRIGATE_SHIELD_CAPSULE);
    const frigB = getCapsuleShieldGeometries({ radius: 62, tipHalfLength: 162 });
    const dreadA = getCapsuleShieldGeometries(DREADNOUGHT_SHIELD_CAPSULE);
    const dreadB = getCapsuleShieldGeometries({ radius: 52.33, tipHalfLength: 176.01 });

    expect(frigA).toBe(frigB);
    expect(dreadA).toBe(dreadB);
    expect(frigA).not.toBe(dreadA);

    for (const zone of ['fore', 'aft', 'port', 'starboard']) {
      expect(frigA[zone]).not.toBe(dreadA[zone]);
      frigA[zone].computeBoundingBox();
      dreadA[zone].computeBoundingBox();
    }
    expect(frigA.port.boundingBox.max.y).toBeCloseTo(62, 2);
    expect(dreadA.port.boundingBox.max.y).toBeCloseTo(52.33, 2);
    expect(frigA.fore.boundingBox.max.x).toBeCloseTo(162, 2);
    expect(dreadA.fore.boundingBox.max.x).toBeCloseTo(176.01, 2);
  });
});
