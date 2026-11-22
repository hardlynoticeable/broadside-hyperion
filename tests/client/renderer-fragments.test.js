/**
 * BROADSIDE HYPERION - Asteroid geometry refactor, fracture fragments & deterministic tumble (headless)
 */
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  SpaceRenderer,
  hashStr,
  createPrng,
  buildAsteroidGeometry3D,
  buildFragmentGeometry3D,
} from '../../public/js/renderer.js';
import {
  asteroidEulerAt,
  computeFractureCells,
  eulerXYZToMatrix,
  applyMatrix3,
  localThreeToPhysics,
  physicsToThree,
} from '../../public/js/asteroid-fracture.js';

/** Verbatim copy of the pre-refactor inline displacement code (vertex positions only). */
function legacyAsteroidPositions(id, r) {
  const geo = new THREE.IcosahedronGeometry(r, 3);
  const aSeed = hashStr(String(id));
  const aRng = createPrng(aSeed);
  const numCraters = 4 + Math.floor(aRng() * 4);
  const craters = [];
  for (let c = 0; c < numCraters; c++) {
    const theta = aRng() * Math.PI * 2;
    const phi = Math.acos(2 * aRng() - 1);
    craters.push({
      x: Math.sin(phi) * Math.cos(theta), y: Math.sin(phi) * Math.sin(theta), z: Math.cos(phi),
      depth: 0.11 + aRng() * 0.08, radius: 0.24 + aRng() * 0.28,
    });
  }
  const numFissures = 2 + Math.floor(aRng() * 2);
  const fissures = [];
  for (let f = 0; f < numFissures; f++) {
    const fTheta = aRng() * Math.PI * 2;
    const fPhi = Math.acos(2 * aRng() - 1);
    const fnx = Math.sin(fPhi) * Math.cos(fTheta);
    const fny = Math.sin(fPhi) * Math.sin(fTheta);
    const fnz = Math.cos(fPhi);
    const ax = Math.abs(fnx) < 0.8 ? 1 : 0;
    const ay = Math.abs(fnx) < 0.8 ? 0 : 1;
    const tLen = Math.hypot(fny * 0 - fnz * ay, fnz * ax - fnx * 0, fnx * ay - fny * ax) || 1;
    fissures.push({
      nx: fnx, ny: fny, nz: fnz,
      tx: (-fnz * ay) / tLen, ty: (fnz * ax) / tLen, tz: (fnx * ay - fny * ax) / tLen,
      halfWidth: 0.085, depth: 0.11 + aRng() * 0.06, warpFreq: 6.0 + aRng() * 4.0, phase: aRng() * Math.PI * 2,
    });
  }
  const p1 = aRng() * Math.PI * 2;
  const p2 = aRng() * Math.PI * 2;
  const p3 = aRng() * Math.PI * 2;
  const freq = 2.0 + aRng() * 1.5;
  const posAttr = geo.attributes.position;
  for (let i = 0; i < posAttr.count; i++) {
    const vx = posAttr.getX(i), vy = posAttr.getY(i), vz = posAttr.getZ(i);
    const len = Math.hypot(vx, vy, vz) || 1;
    const nx = vx / len, ny = vy / len, nz = vz / len;
    const o1 = Math.sin(nx * freq + p1) * Math.cos(ny * freq + p2) * Math.sin(nz * freq + p3);
    const o2 = Math.sin(nx * freq * 2.2 + p2) * Math.sin(ny * freq * 2.2 + p3) * Math.cos(nz * freq * 2.2 + p1) * 0.5;
    const o3 = Math.cos(nx * freq * 4.0 + p3) * Math.sin(ny * freq * 4.0 + p1) * 0.25;
    let disp = 1.0 + 0.09 * o1 + 0.05 * o2 + 0.03 * o3;
    for (const cr of craters) {
      const dot = nx * cr.x + ny * cr.y + nz * cr.z;
      const distAngle = Math.acos(Math.max(-1, Math.min(1, dot)));
      if (distAngle < cr.radius) {
        const t = distAngle / cr.radius;
        if (t < 0.72) { const u = t / 0.72; disp -= (1 - u * u) * cr.depth; }
        else { const rp = (t - 0.72) / 0.28; disp += Math.sin(rp * Math.PI) * cr.depth * 0.42; }
      }
    }
    for (const fs of fissures) {
      const warp = 0.032 * Math.sin((nx * fs.tx + ny * fs.ty + nz * fs.tz) * fs.warpFreq + fs.phase);
      const planeDist = Math.abs(nx * fs.nx + ny * fs.ny + nz * fs.nz + warp);
      if (planeDist < fs.halfWidth) {
        const endMask = Math.max(0.25, 1.0 - Math.abs(nx * fs.tx + ny * fs.ty + nz * fs.tz) * 0.75);
        disp -= (1.0 - planeDist / fs.halfWidth) * fs.depth * endMask;
      }
    }
    const c = Math.max(0.72, Math.min(1.18, disp));
    posAttr.setXYZ(i, nx * r * c, ny * r * c, nz * r * c);
  }
  return Array.from(posAttr.array);
}

const SEEDS = [11, 4242, 987654321, hashStr('sector:ast_7'), hashStr('another:ast_0')];

describe('buildAsteroidGeometry3D refactor', () => {
  it('reproduces the pre-refactor inline vertex positions exactly for 3 ids', () => {
    for (const id of ['ast_3', 'ast_17', 'rock_alpha']) {
      const legacy = legacyAsteroidPositions(id, 130);
      const geo = buildAsteroidGeometry3D(hashStr(String(id)), 130);
      const now = Array.from(geo.attributes.position.array);
      expect(now.length).toBe(legacy.length);
      expect(now.length / 9).toBe(320);
      for (let i = 0; i < now.length; i++) expect(now[i]).toBe(legacy[i]);
    }
  });
});

function weldEdgeCounts(geo) {
  const pos = geo.attributes.position;
  const key = (i) => `${Math.round(pos.getX(i) * 1e4)},${Math.round(pos.getY(i) * 1e4)},${Math.round(pos.getZ(i) * 1e4)}`;
  const counts = new Map();
  for (let t = 0; t < pos.count / 3; t++) {
    for (let k = 0; k < 3; k++) {
      const a = key(t * 3 + k), b = key(t * 3 + ((k + 1) % 3));
      const e = a < b ? `${a}|${b}` : `${b}|${a}`;
      counts.set(e, (counts.get(e) || 0) + 1);
    }
  }
  return counts;
}

describe('fragment geometry', () => {
  it('outer triangles of all cells sum to 320 and every cell is watertight', () => {
    for (const seed of SEEDS) {
      const r = 120;
      const cells = computeFractureCells(seed, r);
      let outerTris = 0;
      for (let c = 0; c < cells.count; c++) {
        const g = buildFragmentGeometry3D(seed, r, cells, c);
        outerTris += g.userData.outerVertexCount / 3;
        for (const n of weldEdgeCounts(g).values()) expect(n).toBe(2);
      }
      expect(outerTris).toBe(320);
    }
  });

  it('chunks make up the asteroid: fragment outer vertices match the parent world vertices', () => {
    const T = 12.34;
    for (const seed of SEEDS) {
      const r = 150;
      const cells = computeFractureCells(seed, r);
      const euler = asteroidEulerAt(seed, T);
      const m = eulerXYZToMatrix(euler);
      const P = { x: 410, y: -220, z: 35 }; // physics coords
      const P3 = physicsToThree(P);

      const parent = buildAsteroidGeometry3D(seed, r).attributes.position;
      const parentWorld = [];
      for (let i = 0; i < parent.count; i++) {
        const v = applyMatrix3(m, { x: parent.getX(i), y: parent.getY(i), z: parent.getZ(i) });
        parentWorld.push([v.x + P3.x, v.y + P3.y, v.z + P3.z]);
      }
      const keyOf = (v) => v.map((n) => Math.round(n * 1e3)).join(',');
      const parentSet = new Set(parentWorld.map(keyOf));

      const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(euler.x, euler.y, euler.z, 'XYZ'));
      let total = 0;
      for (let c = 0; c < cells.count; c++) {
        const pivotPhys = localThreeToPhysics(cells.cells[c].pivotLocal, euler);
        const fragPhys = { x: P.x + pivotPhys.x, y: P.y + pivotPhys.y, z: P.z + pivotPhys.z };
        const fp3 = physicsToThree(fragPhys);
        const geo = buildFragmentGeometry3D(seed, r, cells, c);
        const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial());
        mesh.position.set(fp3.x, fp3.y, fp3.z);
        mesh.quaternion.copy(quat);
        mesh.updateMatrixWorld(true);
        const outerCount = geo.userData.outerVertexCount;
        const p = geo.attributes.position;
        const v = new THREE.Vector3();
        for (let i = 0; i < outerCount; i++) {
          v.set(p.getX(i), p.getY(i), p.getZ(i)).applyMatrix4(mesh.matrixWorld);
          const best = parentWorld.reduce((d, w) => Math.min(d, Math.hypot(w[0] - v.x, w[1] - v.y, w[2] - v.z)), Infinity);
          expect(best).toBeLessThan(1e-3);
          total++;
        }
      }
      expect(total).toBe(parent.count);
      expect(parentSet.size).toBeGreaterThan(0);
    }
  });
});

function makeRenderer() {
  return new SpaceRenderer(null);
}

describe('syncAsteroidFragments3D', () => {
  const frag = (id, extra = {}) => ({
    id, parentId: 'ast_1', cellIndex: 0, cellCount: 4, shapeSeed: 777, parentRadius: 100,
    pos: { x: 10, y: 20, z: 5 }, vel: { x: 0, y: 0, z: 0 }, radius: 40,
    spinAxis: { x: 0, y: 0, z: 1 }, spinRate: 1.0, breakTime: 3, age: 0.5, destroyed: false, ...extra,
  });

  it('creates and removes meshes by id and disposes materials on removal', () => {
    const r = makeRenderer();
    r.syncAsteroidFragments3D([frag('f0'), frag('f1', { cellIndex: 1 })]);
    expect(r.fragmentMeshes.size).toBe(2);
    const m0 = r.fragmentMeshes.get('f0');
    expect(m0.position.y).toBeCloseTo(-20);
    expect(Array.isArray(m0.material)).toBe(true);
    let disposed = 0;
    for (const mat of m0.material) mat.addEventListener('dispose', () => disposed++);
    r.syncAsteroidFragments3D([frag('f1', { cellIndex: 1 })]);
    expect(r.fragmentMeshes.has('f0')).toBe(false);
    expect(disposed).toBe(2);
    expect(r.scene.children.includes(m0)).toBe(false);
    r.syncAsteroidFragments3D([frag('f1', { destroyed: true, cellIndex: 1 })]);
    expect(r.fragmentMeshes.size).toBe(0);
    expect(r._fragGeoCache.size).toBe(0);
  });

  it('fades the interior ember emissive with age', () => {
    const r = makeRenderer();
    r.syncAsteroidFragments3D([frag('f0', { age: 0 })]);
    expect(r.fragmentMeshes.get('f0').material[1].emissiveIntensity).toBeCloseTo(1.6);
    r.syncAsteroidFragments3D([frag('f0', { age: 3 })]);
    expect(r.fragmentMeshes.get('f0').material[1].emissiveIntensity).toBe(0);
  });
});

describe('deterministic asteroid tumble', () => {
  const ast = [{ id: 'ast_1', pos: { x: 0, y: 0, z: 0 }, radius: 80, shapeSeed: 31337 }];

  it('same sectorTime gives the same rotation on separate renderers', () => {
    const a = makeRenderer();
    const b = makeRenderer();
    a.syncAsteroids3D(ast, 0.016, 42.5);
    b.syncAsteroids3D(ast, 0.5, 42.5);
    const ra = a.asteroidMeshes.get('ast_1').rotation;
    const rb = b.asteroidMeshes.get('ast_1').rotation;
    const e = asteroidEulerAt(31337, 42.5);
    expect(ra.x).toBeCloseTo(e.x, 9);
    expect(ra.y).toBeCloseTo(e.y, 9);
    expect(ra.z).toBeCloseTo(e.z, 9);
    expect([rb.x, rb.y, rb.z]).toEqual([ra.x, ra.y, ra.z]);
  });

  it('snaps the local clock on large jumps and advances smoothly otherwise', () => {
    const r = makeRenderer();
    r.syncAsteroids3D(ast, 0.016, 10);
    r.syncAsteroids3D(ast, 0.016, 10.033);
    expect(r._sectorClock).toBeCloseTo(10.016);
    r.syncAsteroids3D(ast, 0.016, 20);
    expect(r._sectorClock).toBe(20);
  });

  it('without sectorTime keeps incremental rotation', () => {
    const r = makeRenderer();
    r.syncAsteroids3D(ast, 1.0);
    const rot = r.asteroidMeshes.get('ast_1').rotation;
    expect(rot.x).toBeCloseTo(0.2);
    r.syncAsteroids3D(ast, 1.0);
    expect(rot.y).toBeCloseTo(0.3);
  });

  it('rebuilds the mesh when the shape key changes', () => {
    const r = makeRenderer();
    r.syncAsteroids3D(ast, 0.016);
    const m1 = r.asteroidMeshes.get('ast_1');
    r.syncAsteroids3D([{ ...ast[0], shapeSeed: 5 }], 0.016);
    expect(r.asteroidMeshes.get('ast_1')).not.toBe(m1);
  });
});
