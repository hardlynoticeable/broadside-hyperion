/**
 * Redesigned starship hulls: lofted silhouettes, painted livery skins and the
 * per-class geometry budget. Pure geometry and texture checks, plus one headless
 * mesh build per class.
 */

import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { getShipLiverySkinBitmaps } from '../../public/js/textures.js';
import { SpaceRenderer } from '../../public/js/renderer.js';

const CLASSES = {
  rocinante: { L: 40, W: 20, H: 10 },
  nebulon_b: { L: 60, W: 28, H: 14 },
  yamato: { L: 90, W: 40, H: 22 },
};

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

describe('painted livery skins', () => {
  for (const hullClass of Object.keys(CLASSES)) {
    it(`${hullClass}: returns map, bump and roughness textures at the painted resolution`, () => {
      const skin = getShipLiverySkinBitmaps(hullClass, 'alpha');
      expect(skin.map.image.width).toBeGreaterThan(0);
      expect(skin.map.image.data.length).toBe(skin.map.image.width * skin.map.image.height * 4);
      expect(skin.bumpMap.image.data.length).toBe(skin.map.image.data.length);
      expect(skin.roughnessMap.image.data.length).toBe(skin.map.image.data.length);
      expect(skin.map.colorSpace).toBe(THREE.SRGBColorSpace);
    });
  }

  it('is cached per class and team, and the team colour changes the paint', () => {
    const alpha = getShipLiverySkinBitmaps('nebulon_b', 'alpha');
    // Boolean identity checks: vitest formats failing toBe() values eagerly, which is slow on pixel arrays.
    expect(getShipLiverySkinBitmaps('nebulon_b', 'alpha') === alpha).toBe(true);
    const omega = getShipLiverySkinBitmaps('nebulon_b', 'omega');
    expect(omega === alpha).toBe(false);
    let diff = 0;
    const a = alpha.map.image.data;
    const o = omega.map.image.data;
    for (let i = 0; i < a.length; i += 4) {
      if (a[i] !== o[i] || a[i + 2] !== o[i + 2]) diff++;
    }
    expect(diff).toBeGreaterThan(1000);
  });
});

describe('redesigned ship meshes', () => {
  for (const hullClass of Object.keys(CLASSES)) {
    it(`${hullClass}: builds one hull mesh, keeps every gameplay handle, and stays within the geometry budget`, () => {
      const renderer = new SpaceRenderer(headlessCanvas());
      const mesh = renderer.createShipMesh3D(hullClass, 'alpha');

      const hull = mesh.hullRollGroup.children.find((c) => c.name === 'hull');
      expect(hull).toBeDefined();
      if (hullClass === 'yamato') {
        // The dreadnought is the decoded Yamato mesh: flat shaded, vertex coloured, no UV map.
        expect(hull.material.vertexColors).toBe(true);
        expect(hull.material.flatShading).toBe(true);
      } else if (hullClass === 'rocinante') {
        // The corvette is the Rocinante mesh: zero-texture procedural shader.
        expect(hull.material.isRocinanteShader).toBe(true);
        expect(hull.material.isMeshStandardMaterial).toBe(true);
        expect(hull.material.map).toBeNull();
      } else {
        // The frigate is the decoded Nebulon-B mesh: flat shaded, vertex coloured, 4 turrets, 4 PDCs, 7 plumes.
        expect(hull.material.vertexColors).toBe(true);
        expect(hull.material.flatShading).toBe(true);
        expect(hull.material.map).toBeNull();
        expect(mesh.turretGroup.visible).toBe(false);
        expect(mesh.userData.fixedMainGun).toBe(true);
        expect(Object.keys(mesh.nebulonTurrets)).toHaveLength(4);
        expect(mesh.nebulonPdcs).toHaveLength(4);
        expect(mesh.enginePlumes).toHaveLength(7);
      }

      // Gameplay handles that the render loop and the tests depend on.
      expect(mesh.rcsPods.size).toBe(10);
      expect(mesh.gimbalPivotGroup).toBeDefined();
      expect(mesh.railgunGroup).toBeDefined();
      expect(mesh.turretGroup.name).toBe('turretGroup');
      expect(mesh.barrelRecoilGroup.name).toBe('barrelRecoilGroup');
      if (hullClass === 'rocinante') {
        expect(mesh.hasShields).toBe(false);
        expect(mesh.shieldQuads).toBeNull();
      } else {
        expect(Object.keys(mesh.shieldQuads).sort()).toEqual(['aft', 'fore', 'port', 'starboard']);
      }

      // Budget: the sparse hull uses far fewer meshes and triangles than the old assembly.
      let meshes = 0;
      let triangles = 0;
      mesh.traverse((o) => {
        if (!o.isMesh) return;
        meshes++;
        const g = o.geometry;
        triangles += g.index ? g.index.count / 3 : g.attributes.position.count / 3;
      });
      expect(meshes).toBeLessThan(hullClass === 'nebulon_b' ? 140 : 110);
      expect(triangles).toBeLessThan(40000);
    });
  }
});
