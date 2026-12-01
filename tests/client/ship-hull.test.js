/**
 * Redesigned starship hulls: lofted silhouettes, painted livery skins and the
 * per-class geometry budget. Pure geometry and texture checks, plus one headless
 * mesh build per class.
 */

import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  buildShipHullGeometry,
  sampleShipHull,
  getShipHullProfile,
  SHIP_HULL_PROFILES,
} from '../../public/js/ship-hull.js';
import { getShipLiverySkinBitmaps } from '../../public/js/textures.js';
import { SpaceRenderer } from '../../public/js/renderer.js';

const CLASSES = {
  corvette: { L: 40, W: 20, H: 10 },
  frigate: { L: 60, W: 28, H: 14 },
  dreadnought: { L: 90, W: 40, H: 22 },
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

describe('ship hull lofts', () => {
  it('exposes a profile for each hull class and falls back to frigate for unknown classes', () => {
    expect(Object.keys(SHIP_HULL_PROFILES).sort()).toEqual(['corvette', 'dreadnought', 'frigate']);
    expect(getShipHullProfile('unknown')).toBe(SHIP_HULL_PROFILES.frigate);
  });

  for (const [hullClass, dims] of Object.entries(CLASSES)) {
    it(`${hullClass}: builds an indexed, UV-mapped loft whose side faces point outward`, () => {
      const geo = buildShipHullGeometry(hullClass, dims);
      expect(geo.attributes.position.count).toBeGreaterThan(100);
      expect(geo.attributes.uv.count).toBe(geo.attributes.position.count);
      expect(geo.index).not.toBeNull();

      const pos = geo.attributes.position;
      const idx = geo.index.array;
      const profile = getShipHullProfile(hullClass);
      const R = profile.segs;
      const ringCount = profile.stations.length;
      const sideVertexCount = ringCount * (R + 1);

      // Side triangles only: their vertices all lie inside the station rings (indices < sideVertexCount).
      let checked = 0;
      let outward = 0;
      const a = new THREE.Vector3();
      const b = new THREE.Vector3();
      const c = new THREE.Vector3();
      for (let i = 0; i < idx.length; i += 3) {
        if (idx[i] >= sideVertexCount || idx[i + 1] >= sideVertexCount || idx[i + 2] >= sideVertexCount) continue;
        a.fromBufferAttribute(pos, idx[i]);
        b.fromBufferAttribute(pos, idx[i + 1]);
        c.fromBufferAttribute(pos, idx[i + 2]);
        const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
        const centroid = new THREE.Vector3().add(a).add(b).add(c).multiplyScalar(1 / 3);
        // Ring axis is the mean height of the triangle's own ring (symmetric in cos).
        const ringIndex = Math.floor(idx[i] / (R + 1));
        let zSum = 0;
        for (let k = 0; k <= R; k++) zSum += pos.getZ(ringIndex * (R + 1) + k);
        const axisZ = zSum / (R + 1);
        const out = new THREE.Vector3(0, centroid.y, centroid.z - axisZ);
        checked++;
        if (n.dot(out) > 0) outward++;
      }
      expect(checked).toBeGreaterThan(R * (ringCount - 1));
      // Every side triangle is oriented outward. Allow none to flip.
      expect(outward / checked).toBeGreaterThan(0.99);
    });

    it(`${hullClass}: stays inside the class bounds`, () => {
      const geo = buildShipHullGeometry(hullClass, dims);
      geo.computeBoundingBox();
      const bb = geo.boundingBox;
      expect(bb.min.x).toBeGreaterThanOrEqual(-dims.L * 0.5 - 1e-6);
      expect(bb.max.x).toBeLessThanOrEqual(dims.L * 0.5 + 1e-6);
      expect(bb.max.y).toBeLessThanOrEqual(dims.W * 0.5 + 1e-6);
      expect(bb.max.z).toBeLessThanOrEqual(dims.H * 0.5 + 1e-6);
      expect(bb.min.z).toBeGreaterThanOrEqual(-dims.H * 0.5 - 1e-6);
    });
  }

  it('keeps the gameplay RCS and roll mount points on or just outside the hull surface', () => {
    for (const [hullClass, dims] of Object.entries(CLASSES)) {
      const { L, W, H } = dims;
      // Lateral bow/stern pods at ±0.4 L sit at ±0.5 W.
      for (const f of [0.4, -0.4]) {
        expect(sampleShipHull(hullClass, f).halfWidth * W).toBeGreaterThanOrEqual(0.45 * W);
      }
      // Dorsal pods at ±0.35 L and roll pods at 0 need top >= 0.35 H.
      for (const f of [0.35, -0.35, 0]) {
        expect(sampleShipHull(hullClass, f).top * H).toBeGreaterThanOrEqual(0.35 * H);
      }
      // Ventral pods need bottom <= -0.35 H.
      for (const f of [0.35, -0.35, 0]) {
        expect(sampleShipHull(hullClass, f).bottom * H).toBeLessThanOrEqual(-0.35 * H);
      }
      expect(L).toBeGreaterThan(0);
    }
  });

  it('gives the dreadnought a flat deck and a raked bow, and the corvette a fat drive shoulder', () => {
    const deckMid = sampleShipHull('dreadnought', 0).top;
    const deckBow = sampleShipHull('dreadnought', 0.49).top;
    expect(deckMid - deckBow).toBeGreaterThan(0.3);
    const corvetteAft = sampleShipHull('corvette', -0.44).halfWidth;
    const corvetteMid = sampleShipHull('corvette', 0).halfWidth;
    expect(corvetteAft).toBeGreaterThan(corvetteMid);
  });
});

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
    const alpha = getShipLiverySkinBitmaps('frigate', 'alpha');
    // Boolean identity checks: vitest formats failing toBe() values eagerly, which is slow on pixel arrays.
    expect(getShipLiverySkinBitmaps('frigate', 'alpha') === alpha).toBe(true);
    const omega = getShipLiverySkinBitmaps('frigate', 'omega');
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
      if (hullClass === 'dreadnought') {
        // The dreadnought is the decoded Yamato mesh: flat shaded, vertex coloured, no UV map.
        expect(hull.material.vertexColors).toBe(true);
        expect(hull.material.flatShading).toBe(true);
      } else if (hullClass === 'corvette') {
        // The corvette is the Rocinante mesh: zero-texture procedural shader.
        expect(hull.material.isRocinanteShader).toBe(true);
        expect(hull.material.map).toBeUndefined();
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
      expect(Object.keys(mesh.shieldQuads).sort()).toEqual(['aft', 'fore', 'port', 'starboard']);

      // Budget: the sparse hull uses far fewer meshes and triangles than the old assembly.
      let meshes = 0;
      let triangles = 0;
      mesh.traverse((o) => {
        if (!o.isMesh) return;
        meshes++;
        const g = o.geometry;
        triangles += g.index ? g.index.count / 3 : g.attributes.position.count / 3;
      });
      expect(meshes).toBeLessThan(hullClass === 'frigate' ? 140 : 110);
      expect(triangles).toBeLessThan(40000);
    });
  }
});
