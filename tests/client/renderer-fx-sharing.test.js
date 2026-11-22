/**
 * BROADSIDE HYPERION - Renderer FX sharing (WI-5): hit-spark dedupe per event object, shared spark
 * geometry with per-particle materials, shared projectile assets, and debris-field material sharing.
 */
import { describe, it, expect, vi } from 'vitest';
import { SpaceRenderer } from '../../public/js/renderer.js';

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

function makeRenderer() {
  return new SpaceRenderer(headlessCanvas());
}

function hit(x = 10) {
  return { type: 'torpedo_hit', pos: { x, y: 0, z: 0 } };
}

describe('hit-spark dedupe (per event object)', () => {
  it('spawns a given events array only once when it is re-processed on later frames', () => {
    const renderer = makeRenderer();
    const events = [hit(10)];

    renderer.syncParticles3D(events, 0);
    const afterFirst = renderer.particles3D.length;
    expect(afterFirst).toBeGreaterThan(0);

    renderer.syncParticles3D(events, 0);
    renderer.syncParticles3D(events, 0);
    expect(renderer.particles3D.length).toBe(afterFirst);
  });

  it('spawns sparks again for a new array holding new event objects', () => {
    const renderer = makeRenderer();
    renderer.syncParticles3D([hit(10)], 0);
    const afterFirst = renderer.particles3D.length;

    renderer.syncParticles3D([hit(10)], 0);
    expect(renderer.particles3D.length).toBe(afterFirst * 2);
  });
});

describe('shared spark geometry', () => {
  it('gives every spark the same geometry and sizes it through mesh.scale', () => {
    const renderer = makeRenderer();
    renderer.syncParticles3D([hit(10), hit(20)], 0);

    const sparks = renderer.particles3D.map((p) => p.mesh);
    expect(sparks.length).toBeGreaterThan(1);
    for (const mesh of sparks) {
      expect(mesh.geometry).toBe(sparks[0].geometry);
      expect(mesh.scale.x).toBe(mesh.scale.y);
      expect(mesh.scale.y).toBe(mesh.scale.z);
      expect(mesh.scale.x).toBeGreaterThanOrEqual(1.0);
      expect(mesh.scale.x).toBeLessThanOrEqual(3.0);
    }
    // One material per particle (opacity fades independently)
    expect(sparks[0].material).not.toBe(sparks[1].material);
  });

  it('disposes an expired spark material but never the shared geometry', () => {
    const renderer = makeRenderer();
    renderer.syncParticles3D([hit(10)], 0);
    const spark = renderer.particles3D[0].mesh;
    const matDispose = vi.spyOn(spark.material, 'dispose');
    const geoDispose = vi.spyOn(spark.geometry, 'dispose');

    renderer.syncParticles3D([], 10);

    expect(renderer.particles3D.length).toBe(0);
    expect(matDispose).toHaveBeenCalled();
    expect(geoDispose).not.toHaveBeenCalled();
    expect(renderer.scene.children).not.toContain(spark);
  });

  it('disposes the oldest spark material when the 150-particle cap shifts it out', () => {
    const renderer = makeRenderer();
    renderer.syncParticles3D([hit(0)], 0);
    const oldest = renderer.particles3D[0].mesh;
    const matDispose = vi.spyOn(oldest.material, 'dispose');

    const many = [];
    for (let i = 0; i < 30; i++) many.push(hit(i * 10));
    renderer.syncParticles3D(many, 0);

    expect(renderer.particles3D.length).toBeLessThanOrEqual(150);
    expect(matDispose).toHaveBeenCalled();
    expect(renderer.scene.children).not.toContain(oldest);
  });

  it('clearEffects3D removes sparks, disposes their materials and keeps the shared geometry', () => {
    const renderer = makeRenderer();
    renderer.syncParticles3D([hit(10)], 0);
    const spark = renderer.particles3D[0].mesh;
    const geo = spark.geometry;
    const matDispose = vi.spyOn(spark.material, 'dispose');
    const geoDispose = vi.spyOn(geo, 'dispose');

    renderer.clearEffects3D();

    expect(renderer.particles3D.length).toBe(0);
    expect(renderer.scene.children).not.toContain(spark);
    expect(matDispose).toHaveBeenCalled();
    expect(geoDispose).not.toHaveBeenCalled();
    expect(renderer._getSparkGeometries().octa).toBe(geo);
  });
});

function laserProjectile(id, x) {
  return { id, type: 'laser', pos: { x, y: 0, z: 0 }, vel: { x: 600, y: 0, z: 0 }, radius: 2 };
}

describe('shared projectile assets', () => {
  it('gives two laser projectiles with different ids the same geometry and material', () => {
    const renderer = makeRenderer();
    renderer.syncProjectiles3D([laserProjectile('a', 0), laserProjectile('b', 50)], 0.016);

    const a = renderer.projectileMeshes.get('a');
    const b = renderer.projectileMeshes.get('b');
    expect(a).not.toBe(b);
    expect(a.children[0].geometry).toBe(b.children[0].geometry);
    expect(a.children[0].material).toBe(b.children[0].material);
    expect(a.children[1].geometry).toBe(b.children[1].geometry);
    expect(a.children[1].material).toBe(b.children[1].material);
  });

  it('keeps laser dimensions, colours and opacities unchanged', () => {
    const renderer = makeRenderer();
    renderer.syncProjectiles3D([laserProjectile('a', 0)], 0.016);
    const [core, glow] = renderer.projectileMeshes.get('a').children;
    expect(core.geometry.parameters.radiusTop).toBe(1.0);
    expect(core.geometry.parameters.height).toBe(28);
    expect(glow.geometry.parameters.radiusTop).toBe(2.5);
    expect(glow.geometry.parameters.height).toBe(32);
    expect(core.material.color.getHex()).toBe(0xffffff);
    expect(glow.material.color.getHex()).toBe(0x38bdf8);
    expect(glow.material.opacity).toBe(0.65);
    expect(glow.material.blending).toBe(2); // THREE.AdditiveBlending
  });

  it('shares railgun geometry and material between slugs of the same radius and keys main-gun slugs apart', () => {
    const renderer = makeRenderer();
    const slug = (id, extra = {}) => ({ id, type: 'railgun', pos: { x: 0, y: 0, z: 0 }, vel: { x: 900, y: 0, z: 0 }, radius: 6, ...extra });
    renderer.syncProjectiles3D([slug('r1'), slug('r2'), slug('m1', { mainGun: true, radius: 9 })], 0.016);

    const r1 = renderer.projectileMeshes.get('r1');
    const r2 = renderer.projectileMeshes.get('r2');
    const m1 = renderer.projectileMeshes.get('m1');
    expect(r1.children[0].geometry).toBe(r2.children[0].geometry);
    expect(r1.children[0].material).toBe(r2.children[0].material);
    expect(r1.children[1].material).toBe(r2.children[1].material);
    expect(m1.children[0].material).not.toBe(r1.children[0].material);
    expect(m1.children).toHaveLength(3);
  });

  it('does not dispose shared projectile geometry or material when a laser is pruned', () => {
    const renderer = makeRenderer();
    renderer.syncProjectiles3D([laserProjectile('a', 0), laserProjectile('b', 50)], 0.016);
    const a = renderer.projectileMeshes.get('a');
    const geoSpy = vi.spyOn(a.children[0].geometry, 'dispose');
    const matSpy = vi.spyOn(a.children[0].material, 'dispose');

    renderer.syncProjectiles3D([laserProjectile('b', 50)], 0.016);

    expect(renderer.projectileMeshes.has('a')).toBe(false);
    expect(geoSpy).not.toHaveBeenCalled();
    expect(matSpy).not.toHaveBeenCalled();
  });
});
