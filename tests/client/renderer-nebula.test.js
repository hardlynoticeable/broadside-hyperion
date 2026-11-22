/**
 * BROADSIDE HYPERION - Ion nebula overhaul: surge warning, storm-cell flashes, surge pulses (headless)
 */
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { SpaceRenderer, getNebulaSurgeWarning, computeNebulaCellFlash, getNebulaBoltRate, generateNebulaBoltPath, assignNebulaPuffAppearances } from '../../public/js/renderer.js';

function makeCtx() {
  const target = { fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1, shadowBlur: 0, shadowColor: '' };
  const proxy = new Proxy(target, {
    get(t, p) { return p in t ? t[p] : () => proxy; },
    set(t, p, v) { t[p] = v; return true; },
  });
  return proxy;
}

const neb = (over = {}) => ({
  id: 'neb_t', pos: { x: 100, y: 200, z: 0 }, radius: 800,
  surgeInterval: 12, surgeWarningSec: 3.5, surgeTimer: 0, surgeCount: 0, ...over,
});
const snap = (n) => ({ state: 'playing', tick: 1, events: [], sector: { asteroids: [], ionNebulae: [n] }, ships: {} });

function countEdges(warn) {
  let edges = 0;
  for (let cell = 0; cell < 10; cell++) {
    let prev = false;
    for (let ms = 0; ms < 1000; ms++) {
      const on = computeNebulaCellFlash(cell, 5 + ms / 1000, warn) > 0.5;
      if (on && !prev) edges++;
      prev = on;
    }
  }
  return edges;
}

describe('nebula helpers', () => {
  it('getNebulaSurgeWarning ramps over the last warning window', () => {
    expect(getNebulaSurgeWarning(neb({ surgeTimer: 0 }))).toBe(0);
    expect(getNebulaSurgeWarning(neb({ surgeTimer: 8.4 }))).toBe(0);
    expect(getNebulaSurgeWarning(neb({ surgeTimer: 10.25 }))).toBeCloseTo(0.5, 5);
    expect(getNebulaSurgeWarning(neb({ surgeTimer: 12 }))).toBe(1);
    expect(getNebulaSurgeWarning({})).toBe(0);
    expect(getNebulaSurgeWarning(null)).toBe(0);
    expect(getNebulaSurgeWarning({ surgeTimer: 12 })).toBe(1);
  });

  it('computeNebulaCellFlash is deterministic, bounded, and flashes far more often near the surge', () => {
    expect(computeNebulaCellFlash(3, 7.123, 0.5)).toBe(computeNebulaCellFlash(3, 7.123, 0.5));
    for (let ms = 0; ms < 2000; ms++) {
      const v = computeNebulaCellFlash(2, ms / 1000, 0);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(0.35 + 1e-9);
    }
    const low = countEdges(0.1);
    const high = countEdges(0.97);
    expect(high).toBeGreaterThan(0);
    expect(high).toBeGreaterThanOrEqual(3 * low);
  });
});

describe('3D nebula group', () => {
  it('has no envelope spheres and builds 25 DataTexture puff sprites including a central core puff', () => {
    const r = new SpaceRenderer(null);
    r.syncNebulae3D([neb()], 0.016);
    const g = r.nebulaMeshes.get('neb_t');
    const spheres = g.children.filter((c) => c.isMesh && c.geometry?.type === 'SphereGeometry');
    expect(spheres.length).toBe(0);
    expect(g.userData.envelopes).toBeUndefined();
    const sprites = g.children.filter((c) => c.isSprite);
    expect(sprites.length).toBe(25);
    for (const s of sprites) expect(s.material.map?.isDataTexture).toBe(true);
    const corePuff = g.userData.puffs.find((p) => p.isCore);
    expect(corePuff).toBeDefined();
    expect(corePuff.sprite.position.x).toBe(0);
    expect(corePuff.sprite.position.y).toBe(0);
    expect(corePuff.sprite.position.z).toBe(0);
    expect(corePuff.sprite.scale.x).toBeCloseTo(800 * 1.45, 5);
  });

  it('orients each puff differently from its spatial neighbors and same-variant neighbors, and preserves separation over time', () => {
    const angDiff = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
    const dist3 = (a, b) => Math.hypot(
      a.sprite.position.x - b.sprite.position.x,
      a.sprite.position.y - b.sprite.position.y,
      a.sprite.position.z - b.sprite.position.z
    );

    expect(assignNebulaPuffAppearances([])).toEqual([]);

    for (let s = 0; s < 8; s++) {
      const id = `neb_${s}`;
      const r = new SpaceRenderer(null);
      r.syncNebulae3D([neb({ id })], 0);
      const g = r.nebulaMeshes.get(id);
      const puffs = g.userData.puffs;
      expect(puffs.length).toBe(25);

      // Central core puff (index 0) differs in texture variant from its 3 closest spatial neighbors
      const coreNeighbors = puffs
        .slice(1)
        .sort((a, b) => dist3(puffs[0], a) - dist3(puffs[0], b))
        .slice(0, 3);
      for (const cn of coreNeighbors) {
        expect(cn.variant).not.toBe(puffs[0].variant);
      }

      for (let i = 0; i < puffs.length; i++) {
        let nn = -1, nnDist = Infinity;
        let sv = -1, svDist = Infinity;
        for (let j = 0; j < puffs.length; j++) {
          if (j === i) continue;
          const d = dist3(puffs[i], puffs[j]);
          if (d < nnDist) { nnDist = d; nn = j; }
          if (puffs[j].variant === puffs[i].variant && d < svDist) { svDist = d; sv = j; }
        }
        expect(nn).toBeGreaterThanOrEqual(0);
        expect(angDiff(puffs[i].sprite.material.rotation, puffs[nn].sprite.material.rotation)).toBeGreaterThanOrEqual(0.4);
        if (sv !== -1) {
          expect(angDiff(puffs[i].sprite.material.rotation, puffs[sv].sprite.material.rotation)).toBeGreaterThanOrEqual(0.4);
        }
      }
    }

    // Verify rotations animate over time while maintaining neighbor separation
    const r = new SpaceRenderer(null);
    r.syncNebulae3D([neb({ id: 'neb_0' })], 0);
    const puffs = r.nebulaMeshes.get('neb_0').userData.puffs;
    const initialRotations = puffs.map((p) => p.sprite.material.rotation);

    for (let step = 0; step < 480; step++) {
      r.syncNebulae3D([neb({ id: 'neb_0' })], 0.25);
    }

    for (let i = 0; i < puffs.length; i++) {
      expect(puffs[i].sprite.material.rotation).not.toBeCloseTo(initialRotations[i], 3);
      let nn = -1, nnDist = Infinity;
      let sv = -1, svDist = Infinity;
      for (let j = 0; j < puffs.length; j++) {
        if (j === i) continue;
        const d = dist3(puffs[i], puffs[j]);
        if (d < nnDist) { nnDist = d; nn = j; }
        if (puffs[j].variant === puffs[i].variant && d < svDist) { svDist = d; sv = j; }
      }
      expect(angDiff(puffs[i].sprite.material.rotation, puffs[nn].sprite.material.rotation)).toBeGreaterThanOrEqual(0.2);
      if (sv !== -1) {
        expect(angDiff(puffs[i].sprite.material.rotation, puffs[sv].sprite.material.rotation)).toBeGreaterThanOrEqual(0.2);
      }
    }
  });

  it('has no static filament lines and no storm-cell flash discs', () => {
    const r = new SpaceRenderer(null);
    r.syncNebulae3D([neb()], 0.016);
    const g = r.nebulaMeshes.get('neb_t');
    expect(g.children.filter((c) => c.isLine || c.isLineSegments).length).toBe(0);
    for (const sp of g.children.filter((c) => c.isSprite)) {
      expect(sp.material.blending).toBe(THREE.NormalBlending);
    }
    expect(g.userData.filaments).toBeUndefined();
    expect(g.userData.flashes).toBeUndefined();
  });

  it('rebuilds the group when the radius changes', () => {
    const r = new SpaceRenderer(null);
    r.syncNebulae3D([neb({ radius: 700 })], 0.016);
    const g1 = r.nebulaMeshes.get('neb_t');
    r.syncNebulae3D([neb({ radius: 700 })], 0.016);
    expect(r.nebulaMeshes.get('neb_t')).toBe(g1);
    r.syncNebulae3D([neb({ radius: 900 })], 0.016);
    expect(r.nebulaMeshes.get('neb_t')).not.toBe(g1);
  });

  it('spawns exactly one pulse per surgeCount increase and removes it after ~1s', () => {
    const r = new SpaceRenderer(null);
    r.render(snap(neb({ surgeCount: 0 })), { dt: 0.016 });
    expect(r.nebulaPulses?.length ?? 0).toBe(0);
    const s1 = snap(neb({ surgeCount: 1 }));
    for (let i = 0; i < 5; i++) r.render(s1, { dt: 0.016 });
    expect(r.nebulaPulses.length).toBe(1);
    expect(r.nebulaPulses[0].mesh.material.blending).toBe(THREE.AdditiveBlending);
    r.render(s1, { dt: 0.6 });
    r.render(s1, { dt: 0.6 });
    expect(r.nebulaPulses.length).toBe(0);
  });

  it('clearEffects3D disposes pulses and resets the surge baseline', () => {
    const r = new SpaceRenderer(null);
    r.render(snap(neb({ surgeCount: 0 })), { dt: 0.016 });
    r.render(snap(neb({ surgeCount: 1 })), { dt: 0.016 });
    expect(r.nebulaPulses.length).toBe(1);
    const mat = r.nebulaPulses[0].mesh.material;
    let disposed = false;
    mat.addEventListener('dispose', () => { disposed = true; });
    r.clearEffects3D();
    expect(disposed).toBe(true);
    expect(r.nebulaPulses.length).toBe(0);
    expect(r._nebulaSurgeSeen.size).toBe(0);
    // first sighting after reset is a baseline, not a pulse
    r.render(snap(neb({ surgeCount: 5 })), { dt: 0.016 });
    expect(r.nebulaPulses.length).toBe(0);
  });
});

describe('2D nebula fallback', () => {
  it('draws a warning nebula and a surge ring without throwing', () => {
    const ctx = makeCtx();
    const r = new SpaceRenderer({ width: 1280, height: 720, getContext: () => ctx });
    r.animTime = 5;
    expect(() => r.drawIonNebula(ctx, neb({ surgeTimer: 11.9, surgeCount: 0 }))).not.toThrow();
    expect(() => r.drawIonNebula(ctx, neb({ surgeTimer: 0.1, surgeCount: 1 }))).not.toThrow();
  });
});

describe('nebula lightning bolts', () => {
  const activeBolts = (r) => r.nebulaMeshes.get('neb_t').userData.bolts.filter((b) => b.active);

  it('bolt rate builds with warning and peaks after a surge', () => {
    expect(getNebulaBoltRate(1)).toBeGreaterThanOrEqual(10 * getNebulaBoltRate(0.1));
    expect(getNebulaBoltRate(0)).toBeCloseTo(0.3, 5);
    expect(getNebulaBoltRate(0, 0.5)).toBe(25);
    expect(getNebulaBoltRate(0, 5)).toBeCloseTo(0.3, 5);
  });

  it('surge spawns at least 18 active bolts in one frame and never exceeds the pool', () => {
    const r = new SpaceRenderer(null);
    r.render(snap(neb({ surgeCount: 0 })), { dt: 0.016 });
    r.render(snap(neb({ surgeCount: 1 })), { dt: 0.016 });
    expect(activeBolts(r).length).toBeGreaterThanOrEqual(18);
    for (let i = 0; i < 60; i++) {
      r.render(snap(neb({ surgeCount: 1 })), { dt: 0.016 });
      expect(activeBolts(r).length).toBeLessThanOrEqual(24);
    }
    expect(r.nebulaBoltStrikes).toBeGreaterThanOrEqual(18);
    expect(r.recentNebulaStrikes.length).toBeLessThanOrEqual(32);
    expect(r.recentNebulaStrikes[0]).toHaveProperty('nebulaId');
  });

  it('surge spawns >= 18 active bolt ribbon meshes that are indexed triangle geometry at least as wide as the formula', () => {
    const r = new SpaceRenderer(null);
    r.render(snap(neb({ surgeCount: 0 })), { dt: 0.016 });
    r.render(snap(neb({ surgeCount: 1 })), { dt: 0.016 });
    const g = r.nebulaMeshes.get('neb_t');
    const visible = g.userData.bolts.filter((b) => b.core.visible && b.core.isMesh && b.coreGeo.drawRange.count > 0);
    expect(visible.length).toBeGreaterThanOrEqual(18);
    const radius = 800;
    for (const b of visible) {
      expect(b.coreGeo.index).toBeTruthy();
      expect(b.coreGeo.drawRange.count % 3).toBe(0);
      const pos = b.coreGeo.attributes.position.array;
      const w = Math.hypot(pos[0] - pos[3], pos[1] - pos[4], pos[2] - pos[5]);
      expect(w).toBeGreaterThanOrEqual(0.006 * radius * 0.999);
      expect(w).toBeCloseTo(b.coreWidth, 3);
      expect(b.glowGeo.attributes.position.array[0]).not.toBe(undefined);
      expect(b.core.material.blending).toBe(THREE.AdditiveBlending);
    }
  });

  it('bolt paths zigzag with >= 32 points and path >= 1.3x straight distance', () => {
    const r = new SpaceRenderer(null);
    r.render(snap(neb({ surgeCount: 0 })), { dt: 0.016 });
    r.render(snap(neb({ surgeCount: 1 })), { dt: 0.016 });
    for (const b of activeBolts(r)) {
      expect(b.pointCount).toBeGreaterThanOrEqual(32);
      expect(b.pathLength).toBeGreaterThanOrEqual(1.3 * b.straight);
    }
    const out = new Float32Array(65 * 3);
    let seed = 1;
    const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 50; i++) {
      generateNebulaBoltPath(out, [0, 0, 0], [500, 0, 0], rng);
      let pl = 0;
      for (let k = 1; k < 65; k++) pl += Math.hypot(out[k * 3] - out[k * 3 - 3], out[k * 3 + 1] - out[k * 3 - 2], out[k * 3 + 2] - out[k * 3 - 1]);
      expect(pl).toBeGreaterThanOrEqual(650);
    }
  });

  it('clearEffects3D disposes bolt geometry and materials', () => {
    const r = new SpaceRenderer(null);
    r.render(snap(neb({ surgeCount: 0 })), { dt: 0.016 });
    const bolt = r.nebulaMeshes.get('neb_t').userData.bolts[0];
    let geoDisposed = false, matDisposed = false;
    bolt.coreGeo.addEventListener('dispose', () => { geoDisposed = true; });
    bolt.core.material.addEventListener('dispose', () => { matDisposed = true; });
    r.clearEffects3D();
    expect(geoDisposed).toBe(true);
    expect(matDisposed).toBe(true);
    expect(r.nebulaMeshes.size).toBe(0);
  });
});
