/**
 * Cross-check: server fragment placement + client fragment meshes reassemble the parent asteroid.
 */
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { buildAsteroidGeometry3D, buildFragmentGeometry3D } from '../../public/js/renderer.js';
import {
  asteroidEulerAt,
  computeFractureCells,
  eulerXYZToMatrix,
  applyMatrix3,
  physicsToThree,
} from '../../public/js/asteroid-fracture.js';
import { generateSector, createAsteroidFragments, createSeededRng } from '../../src/world/sector-generator.js';

describe('server fragments vs client geometry', () => {
  it('every fragment outer vertex matches a parent vertex', () => {
    const T = 7.3;
    const sector = generateSector(12345);
    for (const ast of sector.asteroids.slice(0, 3)) {
      const { shapeSeed, radius: r } = ast;
      const frags = createAsteroidFragments(ast, { breakTime: T, rng: createSeededRng(11) });
      const cells = computeFractureCells(shapeSeed, r);
      expect(frags.length).toBe(cells.count);
      const euler = asteroidEulerAt(shapeSeed, T);
      const m = eulerXYZToMatrix(euler);
      const P3 = physicsToThree(ast.pos);

      const pg = buildAsteroidGeometry3D(shapeSeed, r).attributes.position;
      const parentWorld = [];
      // Base displaced icosahedron: 320 triangles = 960 vertices
      for (let i = 0; i < Math.min(960, pg.count); i++) {
        const v = applyMatrix3(m, { x: pg.getX(i), y: pg.getY(i), z: pg.getZ(i) });
        parentWorld.push([v.x + P3.x, v.y + P3.y, v.z + P3.z]);
      }
      const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(euler.x, euler.y, euler.z, 'XYZ'));
      for (let c = 0; c < cells.count; c++) {
        const f3 = physicsToThree(frags[c].pos);
        const geo = buildFragmentGeometry3D(shapeSeed, r, cells, c);
        const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial());
        mesh.position.set(f3.x, f3.y, f3.z);
        mesh.quaternion.copy(quat);
        mesh.updateMatrixWorld(true);
        const p = geo.attributes.position;
        const v = new THREE.Vector3();
        for (let i = 0; i < geo.userData.outerVertexCount; i++) {
          v.set(p.getX(i), p.getY(i), p.getZ(i)).applyMatrix4(mesh.matrixWorld);
          const best = parentWorld.reduce((d, w) => Math.min(d, Math.hypot(w[0] - v.x, w[1] - v.y, w[2] - v.z)), Infinity);
          expect(best).toBeLessThan(1e-3);
        }
      }
    }
  });
});
