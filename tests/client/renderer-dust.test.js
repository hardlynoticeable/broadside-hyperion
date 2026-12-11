/**
 * BROADSIDE HYPERION - Asteroid breakup dust clouds, rock bits (TTL fade) and 2D/minimap fragments (headless)
 */
import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import { SpaceRenderer } from '../../public/js/renderer.js';
import { getDustPuffSpriteBitmap } from '../../public/js/textures.js';

/** Deep no-op 2D context: every unknown method returns the proxy, `fill` is counted. */
function makeCtx() {
  const calls = { fill: 0 };
  const target = {
    fillStyle: '#000000', strokeStyle: '#ffffff', lineWidth: 1, globalAlpha: 1,
    font: '', textAlign: '', shadowBlur: 0, shadowColor: '', calls,
  };
  const proxy = new Proxy(target, {
    get(t, p) {
      if (p in t) return t[p];
      if (p === 'fill') return () => { t.calls.fill++; return proxy; };
      return () => proxy;
    },
    set(t, p, v) { t[p] = v; return true; },
  });
  return proxy;
}

function makeRenderer({ withCtx = false } = {}) {
  const ctx = makeCtx();
  const canvas = withCtx
    ? { width: 1280, height: 720, getContext: () => ctx }
    : null;
  const renderer = new SpaceRenderer(canvas);
  return { renderer, ctx };
}

const POS = { x: 100, y: 200, z: 300 };

describe('asteroid breakup dust clouds', () => {
  it('rendering the same asteroid_destroyed snapshot 5 times spawns exactly 24 puffs + 1 flash core', () => {
    const { renderer } = makeRenderer();
    const snapshot = {
      state: 'playing',
      tick: 10,
      events: [{ type: 'asteroid_destroyed', asteroidId: 'ast_dust_1', pos: POS, radius: 120 }],
      sector: { asteroids: [], asteroidFragments: [] },
      ships: {},
    };
    for (let i = 0; i < 5; i++) renderer.render(snapshot, { dt: 0.016 });

    const puffs = renderer.dustPuffs.filter(p => p.kind === 'puff');
    const flashes = renderer.dustPuffs.filter(p => p.kind === 'flash');
    expect(puffs.length).toBe(24);
    expect(flashes.length).toBe(1);
    expect(flashes[0].material.blending).toBe(THREE.AdditiveBlending);
    expect(puffs[0].material.blending).toBe(THREE.NormalBlending);
  });

  it('stage 2 (asteroid_fragment_destroyed) spawns 6 puffs and no flash core', () => {
    const { renderer } = makeRenderer();
    renderer.syncParticles3D(
      [{ type: 'asteroid_fragment_destroyed', fragmentId: 'frag_dust_1', pos: POS, radius: 30 }],
      0.016,
      false,
      null,
    );
    expect(renderer.dustPuffs.length).toBe(6);
    expect(renderer.dustPuffs.every(p => p.kind === 'puff')).toBe(true);
    expect(renderer.dustPuffs[0].maxLife).toBeCloseTo(0.8, 5);
  });

  it('stage-1 puffs hold ~0.9 opacity through 0.6 s, thin gradually, and are removed after 3.2 s', () => {
    const { renderer } = makeRenderer();
    renderer.spawnDustCloud3D('asteroid_destroyed:fade_1', POS, 100, 1);

    renderer.updateDustClouds3D(0.05);
    const puffs = renderer.dustPuffs.filter(p => p.kind === 'puff');
    expect(puffs.length).toBe(24);
    for (const p of puffs) expect(p.material.opacity).toBeCloseTo(0.9, 2);

    renderer.updateDustClouds3D(0.5); // t = 0.55 s: still fully opaque while the chunks are inside
    for (const p of renderer.dustPuffs.filter(q => q.kind === 'puff')) {
      expect(p.material.opacity).toBeCloseTo(0.9, 2);
    }

    renderer.updateDustClouds3D(0.65); // t = 1.20 s: thinning but still dense
    for (const p of renderer.dustPuffs.filter(q => q.kind === 'puff')) {
      expect(p.material.opacity).toBeGreaterThan(0.5);
      expect(p.material.opacity).toBeLessThan(0.9);
    }

    renderer.updateDustClouds3D(0.8); // t = 2.00 s
    for (const p of renderer.dustPuffs.filter(q => q.kind === 'puff')) {
      expect(p.material.opacity).toBeLessThan(0.35);
    }

    renderer.updateDustClouds3D(1.3); // t = 3.30 s
    expect(renderer.dustPuffs.length).toBe(0);
    expect(renderer.scene.children.filter(c => c.isSprite).length).toBe(0);
  });

  it('stage-1 cloud has a dense core of 6 large central puffs that drift slowly', () => {
    const { renderer } = makeRenderer();
    renderer.spawnDustCloud3D('asteroid_destroyed:core_1', POS, 100, 1);
    const puffs = renderer.dustPuffs.filter(p => p.kind === 'puff');
    const centre = new THREE.Vector3(POS.x, -POS.y, POS.z);
    const core = puffs.slice(0, 6);
    for (const p of core) {
      expect(p.sprite.position.distanceTo(centre)).toBeLessThanOrEqual(25 + 1e-6);
      expect(p.baseScale).toBeGreaterThanOrEqual(240);
      expect(p.vel.length()).toBeLessThanOrEqual(3 + 1e-6);
    }
    for (const p of puffs.slice(6)) {
      const d = p.sprite.position.distanceTo(centre);
      expect(d).toBeGreaterThanOrEqual(35 - 1e-6);
      expect(d).toBeLessThanOrEqual(95 + 1e-6);
      expect(p.vel.length()).toBeLessThanOrEqual(9 + 1e-6);
    }
  });

  it('caps live puffs at 200 by dropping the oldest', () => {
    const { renderer } = makeRenderer();
    for (let i = 0; i < 15; i++) {
      renderer.spawnDustCloud3D(`asteroid_destroyed:cap_${i}`, POS, 100, 1);
    }
    expect(renderer.dustPuffs.length).toBeLessThanOrEqual(200);
    expect(renderer.dustPuffs.length).toBe(200);
    // Oldest cloud (cap_0) was dropped first; the newest cloud's flash core survives
    expect(renderer.dustPuffs[renderer.dustPuffs.length - 1].kind).toBe('flash');
  });

  it('clearEffects3D removes all puffs and resets the dedupe set so the same event spawns again', () => {
    const { renderer } = makeRenderer();
    const ev = { type: 'asteroid_destroyed', asteroidId: 'ast_clear_1', pos: POS, radius: 100 };
    renderer.syncParticles3D([ev], 0.016, false, null);
    expect(renderer.dustPuffs.length).toBe(25);

    renderer.clearEffects3D();
    expect(renderer.dustPuffs.length).toBe(0);
    expect(renderer.scene.children.filter(c => c.isSprite).length).toBe(0);

    renderer.syncParticles3D([ev], 0.016, false, null);
    expect(renderer.dustPuffs.length).toBe(25);
  });

  it('never disposes the shared cached dust texture', () => {
    const { renderer } = makeRenderer();
    const tex = getDustPuffSpriteBitmap(0).map;
    const spy = vi.spyOn(tex, 'dispose');

    renderer.spawnDustCloud3D('asteroid_destroyed:tex_1', POS, 100, 1);
    renderer.updateDustClouds3D(3.3);
    renderer.spawnDustCloud3D('asteroid_destroyed:tex_2', POS, 100, 1);
    renderer.clearEffects3D();

    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('rock bits (kind: rock debris)', () => {
  it('renders kind rock via _rockBitInstancedMesh and metal chunks via debris InstancedMeshes', () => {
    const { renderer } = makeRenderer();
    renderer.syncDebrisAndMines3D({
      debrisChunks: [
        { id: 'rock_a', kind: 'rock', pos: { x: 1, y: 2, z: 3 }, radius: 10, ttl: 30 },
        { id: 'metal_a', pos: { x: 4, y: 5, z: 6 }, radius: 10 },
      ],
    }, {}, 0.016);

    const rock = renderer.debrisMeshes.get('rock_a');
    expect(rock).toBeDefined();
    expect(rock.userData.rock).toBe(true);
    expect(rock.scale.x).toBe(1);
    expect(renderer._rockBitInstancedMesh.isInstancedMesh).toBe(true);
    expect(renderer._rockBitInstancedMesh.geometry.type).toBe('DodecahedronGeometry');
    expect(renderer._rockBitInstancedMesh.count).toBe(1);

    const metal = renderer.debrisMeshes.get('metal_a');
    expect(metal.isGroup).toBe(true);
    expect(metal.isMesh).toBeFalsy();
    expect(renderer._debrisGirderInstanced.count).toBe(1);
    expect(renderer._debrisArmorInstanced.count).toBe(1);
    expect(renderer._debrisStrutInstanced.count).toBe(1);
  });

  it('fades a rock bit to ~0.5 ttlFade at ttl 0.75 and shrinks it', () => {
    const { renderer } = makeRenderer();
    renderer.syncDebrisAndMines3D({
      debrisChunks: [{ id: 'rock_fade', kind: 'rock', pos: { x: 0, y: 0, z: 0 }, radius: 10, ttl: 0.75 }],
    }, {}, 0.016);
    const rock = renderer.debrisMeshes.get('rock_fade');
    expect(rock.userData.ttlFade).toBeCloseTo(0.5, 5);
    expect(rock.scale.x).toBeCloseTo(0.5, 5);
  });
});

describe('2D fallback with asteroid fragments', () => {
  it('draws fragments (skipping destroyed ones) without throwing', () => {
    const { renderer, ctx } = makeRenderer({ withCtx: true });
    const snapshot = {
      state: 'playing',
      ships: {},
      projectiles: [],
      sector: {
        asteroids: [],
        asteroidFragments: [
          { id: 'frag_2d_1', parentId: 'ast_2d', pos: { x: 10, y: 20, z: 0 }, radius: 30, destroyed: false },
          { id: 'frag_2d_2', parentId: 'ast_2d', pos: { x: -10, y: 5, z: 0 }, radius: 20, destroyed: true },
        ],
      },
    };
    expect(() => renderer.renderFallback2D(snapshot, {}, { x: 0, y: 0 }, 1, 0.016, 'spectator', null)).not.toThrow();
    expect(ctx.calls.fill).toBeGreaterThan(0);
  });
});
