import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  getNx01HullGeometry,
  getNx01HullTriangleCount,
  buildNx01Turrets,
  applyNx01TurretPoses,
  getNx01TurretMuzzleLocal,
  sampleNx01Surface,
} from '../../public/js/nx01-mesh.js';
import {
  getNx01SkinBitmaps,
  getNx01SkinTextures,
  NX01_ATLAS_W,
  NX01_ATLAS_H,
} from '../../public/js/nx01-skin.js';
import { NX01_TURRETS } from '../../public/js/nx01-spec.js';
import { NX01_RECTS } from '../../public/js/nx01-atlas.js';
import { getNx01TriangleRegions } from '../../public/js/nx01-mesh.js';
import { buildShipMesh3D } from '../../public/js/renderer.js';

describe('NX-01 STL-derived mesh', () => {
  it('stays inside the triangle budget with finite, cached geometry', () => {
    const g = getNx01HullGeometry();
    expect(getNx01HullGeometry()).toBe(g);
    const tris = getNx01HullTriangleCount();
    expect(tris).toBeGreaterThanOrEqual(6000);
    expect(tris).toBeLessThanOrEqual(12000);
    const pos = g.getAttribute('position').array;
    let finite = true;
    for (let i = 0; i < pos.length; i++) if (!Number.isFinite(pos[i])) { finite = false; break; }
    expect(finite).toBe(true);
    expect(g.getAttribute('uv')).toBeTruthy();
    // Exactly 225 m long (bow tip to aft nacelle end), real proportions.
    g.computeBoundingBox();
    const bb = g.boundingBox;
    expect(bb.max.x - bb.min.x).toBeCloseTo(225, 1);
    expect(bb.max.y - bb.min.y).toBeGreaterThan(125);
    expect(bb.max.y - bb.min.y).toBeLessThan(140);
    const uv = g.getAttribute('uv').array;
    let uvOk = true;
    for (let i = 0; i < uv.length; i++) if (!(uv[i] >= -0.001 && uv[i] <= 1.001)) { uvOk = false; break; }
    expect(uvOk).toBe(true);
  });

  it('builds 4 turrets whose mounts sit on the hull surface', () => {
    const turrets = buildNx01Turrets(new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial());
    expect(Object.keys(turrets)).toHaveLength(4);
    for (const def of NX01_TURRETS) {
      const t = turrets[def.id];
      expect(t).toBeTruthy();
      const n = { x: def.normal[0], y: def.normal[1], z: def.normal[2] };
      const hit = sampleNx01Surface(def.x, -def.y, def.z, { x: n.x, y: -n.y, z: n.z });
      const d = hit.distanceTo(new THREE.Vector3(def.x, -def.y, def.z));
      expect(d).toBeLessThan(1.5);
    }
  });

  it('poses turrets and reports a finite muzzle', () => {
    const turrets = buildNx01Turrets(new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial());
    const id = NX01_TURRETS[0].id;
    applyNx01TurretPoses(turrets, [{ id, yaw: 0.4, elev: 0.3 }]);
    expect(turrets[id].yawGroup.rotation.z).toBeCloseTo(-0.4, 6);
    expect(turrets[id].elevGroup.rotation.y).toBeCloseTo(-0.3, 6);
    const m = getNx01TurretMuzzleLocal(turrets[id]);
    expect([m.x, m.y, m.z].every(Number.isFinite)).toBe(true);
  });

  it('buildShipMesh3D("nx01") is shieldless with 4 turrets and no railgun/PDCs', () => {
    const geomBefore = getNx01HullGeometry();
    const mesh = buildShipMesh3D('nx01', 'alpha');
    expect(mesh.hasShields).toBe(false);
    expect(mesh.shieldQuads == null).toBe(true);
    expect(mesh.shieldGroup.children.length).toBe(0);
    expect(Object.keys(mesh.nx01Turrets)).toHaveLength(4);
    expect(mesh.railgunGroup == null).toBe(true);
    expect(mesh.pdcTurrets == null || mesh.pdcTurrets.length === 0 || Object.keys(mesh.pdcTurrets).length === 0).toBe(true);
    expect(getNx01HullGeometry()).toBe(geomBefore);
    expect(geomBefore.getAttribute('position').count).toBeGreaterThan(0);
  });

  it('paints a 2048x1024 skin with lettering ink and emissive windows, cached per team', () => {
    const t0 = Date.now();
    const a = getNx01SkinBitmaps('alpha');
    const ms = Date.now() - t0;
    expect(ms).toBeLessThan(3000);
    expect(a.width).toBe(NX01_ATLAS_W);
    expect(a.height).toBe(NX01_ATLAS_H);
    expect(getNx01SkinBitmaps('alpha')).toBe(a);
    expect(getNx01SkinBitmaps('omega') === a).toBe(false);
    expect(getNx01SkinTextures('alpha').map === getNx01SkinTextures('alpha').map).toBe(true);
    let lit = 0;
    for (let i = 0; i < a.emissive.length; i += 4) {
      if (a.emissive[i] + a.emissive[i + 1] + a.emissive[i + 2] > 200) lit++;
    }
    expect(lit).toBeGreaterThan(500);
    for (const key of ['dorsalName', 'dorsalRegistry', 'ventralName', 'ventralRegistry']) {
      const b = a.info[key];
      expect(b, key).toBeTruthy();
      expect(b.x1 - b.x0).toBeGreaterThan(8);
      expect(b.y1 - b.y0).toBeGreaterThan(3);
      let ink = 0;
      for (let y = b.y0; y < b.y1; y++) {
        for (let x = b.x0; x < b.x1; x++) {
          const o = (y * a.width + x) * 4;
          if (a.map[o] < 70 && a.map[o + 1] < 80 && a.map[o + 2] < 90) ink++;
        }
      }
      expect(ink, key).toBeGreaterThan(20);
    }
  });

  it('keeps impulse-bell UVs in their own atlas rect and nothing else samples it', () => {
    const g = getNx01HullGeometry();
    const uv = g.getAttribute('uv').array;
    const idx = g.index.array;
    const regions = getNx01TriangleRegions();
    const r = NX01_RECTS.impulse;
    const inRect = (u, v) => {
      const px = u * NX01_ATLAS_W, py = v * NX01_ATLAS_H;
      return px >= r.x - 0.5 && px <= r.x + r.w + 0.5 && py >= r.y - 0.5 && py <= r.y + r.h + 0.5;
    };
    let impulse = 0;
    for (let t = 0; t < idx.length / 3; t++) {
      let all = true, any = false;
      for (let k = 0; k < 3; k++) {
        const i = idx[t * 3 + k];
        const hit = inRect(uv[i * 2], uv[i * 2 + 1]);
        all = all && hit; any = any || hit;
      }
      if (regions[t] === 8) { impulse++; expect(all).toBe(true); } else expect(any).toBe(false);
    }
    expect(impulse).toBeGreaterThan(50);
  });
});
