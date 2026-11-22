/**
 * Command-deck POV eyes: per-class Helm and Weapons camera offsets must match the
 * documented command-deck positions and sit inside each ship's shield.
 */

import { describe, it, expect } from 'vitest';
import { SpaceRenderer, getPovEyeOffsets } from '../../public/js/renderer.js';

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

const SHIELD_RADIUS = { corvette: 28, frigate: 42 };

describe('getPovEyeOffsets', () => {
  it('returns the command-deck eyes per hull class', () => {
    expect(getPovEyeOffsets('corvette')).toEqual({ helm: { x: 16.8, z: 2.6 }, weapons: { x: 16.0, z: 3.2 } });
    expect(getPovEyeOffsets('frigate')).toEqual({ helm: { x: -1.6, z: 10.3 }, weapons: { x: -2.4, z: 11.2 } });
    expect(getPovEyeOffsets('dreadnought')).toEqual({ helm: { x: -6.5, z: 19.5 }, weapons: { x: -9, z: 20.8 } });
  });
});

describe('POV camera eyes sit on the command deck inside the shield', () => {
  for (const hullClass of ['corvette', 'frigate']) {
    it(`${hullClass}: helm and weapons cameras match the command-deck offsets and lie inside the shield`, () => {
      const renderer = new SpaceRenderer(headlessCanvas());
      const ship = { hullClass, pos: { x: 0, y: 0, z: 0 }, angle: 0, pitch: 0, rollAngle: 0 };
      const offsets = getPovEyeOffsets(hullClass);

      renderer.updateHelmCamera3D(ship);
      const helm = renderer.camera3d.position;
      expect(helm.x).toBeCloseTo(offsets.helm.x, 3);
      expect(helm.z).toBeCloseTo(offsets.helm.z, 3);
      expect(Math.hypot(helm.x, helm.y, helm.z)).toBeLessThan(SHIELD_RADIUS[hullClass]);

      renderer.updateWeaponsCamera3D(ship, 0, 0, 1);
      const weapons = renderer.camera3d.position;
      expect(weapons.x).toBeCloseTo(offsets.weapons.x, 3);
      expect(weapons.z).toBeCloseTo(offsets.weapons.z, 3);
      expect(Math.hypot(weapons.x, weapons.y, weapons.z)).toBeLessThan(SHIELD_RADIUS[hullClass]);
    });
  }
});
