/**
 * BROADSIDE HYPERION — Debris wormhole glare flash pool (SpaceRenderer, headless)
 */

import { describe, it, expect } from 'vitest';
import { SpaceRenderer, DEBRIS_WORMHOLE_FLASH_POOL } from '../../public/js/renderer.js';

function makeRenderer() {
  return new SpaceRenderer(null);
}

function enterEvent(transitId, extra = {}) {
  return {
    type: 'debris_wormhole_enter',
    transitId,
    debrisId: `chunk_${transitId}`,
    debrisKind: 'rock',
    pos: { x: 10, y: 990, z: 0 },
    radius: 12,
    wellId: 0,
    exitWellId: 1,
    wellPos: { x: 0, y: 1000, z: 0 },
    ...extra,
  };
}

function exitEvent(transitId, extra = {}) {
  return {
    type: 'debris_wormhole_exit',
    transitId,
    debrisId: `chunk_${transitId}`,
    debrisKind: 'rock',
    pos: { x: 1, y: -850, z: 3 },
    radius: 12,
    wellId: 1,
    exitDir: { x: 0, y: 1, z: 0 },
    speed: 700,
    ...extra,
  };
}

function activeSlots(renderer) {
  return renderer.debrisWormholeFlashes.filter((s) => s.active);
}

describe('debris wormhole glare flash pool', () => {
  it('exports a pool size of 8', () => {
    expect(DEBRIS_WORMHOLE_FLASH_POOL).toBe(8);
  });

  it('20 events with distinct transitIds add exactly 8 pool meshes to the scene', () => {
    const renderer = makeRenderer();
    const before = renderer.scene.children.length;

    const events = [];
    for (let i = 0; i < 20; i++) events.push(enterEvent(`t${i}`));
    renderer.syncParticles3D(events, 0.016, false, null);

    expect(renderer.scene.children.length - before).toBe(8);
    expect(renderer.debrisWormholeFlashes.length).toBe(8);
    for (const slot of renderer.debrisWormholeFlashes) {
      expect(renderer.scene.children).toContain(slot.mesh);
    }
  });

  it('a duplicate transitId does not spawn a second flash', () => {
    const renderer = makeRenderer();
    renderer.syncParticles3D([enterEvent('dup')], 0.016, false, null);
    const second = renderer.spawnDebrisWormholeFlash(enterEvent('dup'));

    expect(second).toBeNull();
    expect(activeSlots(renderer).length).toBe(1);
  });

  it('enter flash is placed at wellPos mapped to (x, -y, z) and exit flash at pos', () => {
    const renderer = makeRenderer();
    const enter = renderer.spawnDebrisWormholeFlash(enterEvent('e1', { wellPos: { x: 5, y: 600, z: 9 } }));
    const exit = renderer.spawnDebrisWormholeFlash(exitEvent('x1', { pos: { x: 1, y: 2, z: 3 } }));

    expect(enter.mesh.position.x).toBe(5);
    expect(enter.mesh.position.y).toBe(-600);
    expect(enter.mesh.position.z).toBe(9);
    expect(exit.mesh.position.x).toBe(1);
    expect(exit.mesh.position.y).toBe(-2);
    expect(exit.mesh.position.z).toBe(3);
  });

  it('enter and exit flashes use different tints', () => {
    const renderer = makeRenderer();
    const enter = renderer.spawnDebrisWormholeFlash(enterEvent('e2'));
    const exit = renderer.spawnDebrisWormholeFlash(exitEvent('x2'));

    const enterHex = enter.mesh.material.uniforms.uTint.value.getHex();
    const exitHex = exit.mesh.material.uniforms.uTint.value.getHex();
    expect(enterHex).toBe(0xbfd8ff);
    expect(exitHex).toBe(0xffe2b0);
    expect(enterHex).not.toBe(exitHex);
  });

  it('after advancing more than 0.7 s every slot is hidden', () => {
    const renderer = makeRenderer();
    renderer.syncParticles3D([enterEvent('a'), exitEvent('b')], 0.016, false, null);
    expect(activeSlots(renderer).length).toBe(2);

    renderer.syncParticles3D([], 0.4, false, null);
    renderer.syncParticles3D([], 0.4, false, null);

    expect(activeSlots(renderer).length).toBe(0);
    for (const slot of renderer.debrisWormholeFlashes) {
      expect(slot.mesh.visible).toBe(false);
      expect(slot.mesh.material.uniforms.uI.value).toBe(0);
    }
  });

  it('clearEffects3D hides the pool without disposing or removing it, and spawning reuses the same meshes', () => {
    const renderer = makeRenderer();
    renderer.syncParticles3D([enterEvent('c1'), exitEvent('c2')], 0.016, false, null);
    const meshesBefore = renderer.debrisWormholeFlashes.map((s) => s.mesh);
    const childCount = renderer.scene.children.length;
    let disposeCalls = 0;
    for (const mesh of meshesBefore) {
      const original = mesh.material.dispose.bind(mesh.material);
      mesh.material.dispose = () => { disposeCalls++; original(); };
    }

    renderer.clearEffects3D();

    expect(activeSlots(renderer).length).toBe(0);
    for (const mesh of meshesBefore) {
      expect(mesh.visible).toBe(false);
      expect(renderer.scene.children).toContain(mesh);
    }
    expect(disposeCalls).toBe(0);
    expect(renderer.scene.children.length).toBe(childCount);

    renderer.syncParticles3D([enterEvent('c3')], 0.016, false, null);
    const reused = renderer.debrisWormholeFlashes.find((s) => s.active);
    expect(meshesBefore).toContain(reused.mesh);
    expect(renderer.debrisWormholeFlashes.map((s) => s.mesh)).toEqual(meshesBefore);
    expect(renderer.scene.children.length).toBe(childCount);
  });

  it('a renderer with no scene does not throw', () => {
    const renderer = makeRenderer();
    renderer.scene = null;

    expect(() => renderer.syncParticles3D([enterEvent('n1'), exitEvent('n2')], 0.016, false, null)).not.toThrow();
    expect(renderer.spawnDebrisWormholeFlash(enterEvent('n3'))).toBeNull();
    expect(() => renderer.clearEffects3D()).not.toThrow();
  });
});
