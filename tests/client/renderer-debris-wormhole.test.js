/**
 * BROADSIDE HYPERION — Debris wormhole mini-effect pool (SpaceRenderer, headless)
 */

import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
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

function fakeWell(wellId) {
  return {
    userData: {
      wellId,
      vortex: {
        visible: false,
        quaternion: { copy() {} },
        material: { uniforms: { uIntensity: { value: 0 }, uTime: { value: 0 } } },
      },
    },
  };
}

describe('debris wormhole mini-effect pool', () => {
  it('exports a pool size of 8', () => {
    expect(DEBRIS_WORMHOLE_FLASH_POOL).toBe(8);
  });

  it('20 events add exactly 8 slot groups to the scene, glare is a child of its group', () => {
    const renderer = makeRenderer();
    const before = renderer.scene.children.length;
    const events = [];
    for (let i = 0; i < 20; i++) events.push(enterEvent(`t${i}`));
    renderer.syncParticles3D(events, 0.016, false, null);

    expect(renderer.scene.children.length - before).toBe(8);
    expect(renderer.debrisWormholeFlashes.length).toBe(8);
    for (const slot of renderer.debrisWormholeFlashes) {
      expect(renderer.scene.children).toContain(slot.group);
      expect(slot.group.children).toContain(slot.mesh);
    }
  });

  it('a duplicate transitId does not spawn a second effect', () => {
    const renderer = makeRenderer();
    renderer.syncParticles3D([enterEvent('dup')], 0.016, false, null);
    expect(renderer.spawnDebrisWormholeFlash(enterEvent('dup'))).toBeNull();
    expect(activeSlots(renderer).length).toBe(1);
  });

  it('entry glare world position is ev.pos, swirl group at wellPos; exit glare at pos; missing pos falls back to wellPos', () => {
    const renderer = makeRenderer();
    const v = new THREE.Vector3();
    const enter = renderer.spawnDebrisWormholeFlash(enterEvent('e1', { pos: { x: 7, y: 590, z: 4 }, wellPos: { x: 5, y: 600, z: 9 } }));
    enter.group.updateMatrixWorld(true);
    enter.mesh.getWorldPosition(v);
    expect([v.x, v.y, v.z]).toEqual([7, -590, 4]);
    expect([enter.group.position.x, enter.group.position.y, enter.group.position.z]).toEqual([5, -600, 9]);

    const exit = renderer.spawnDebrisWormholeFlash(exitEvent('x1', { pos: { x: 1, y: 2, z: 3 } }));
    exit.group.updateMatrixWorld(true);
    exit.mesh.getWorldPosition(v);
    expect([v.x, v.y, v.z]).toEqual([1, -2, 3]);

    const noPos = renderer.spawnDebrisWormholeFlash(enterEvent('e2', { pos: undefined, wellPos: { x: 5, y: 600, z: 9 } }));
    noPos.group.updateMatrixWorld(true);
    noPos.mesh.getWorldPosition(v);
    expect([v.x, v.y, v.z]).toEqual([5, -600, 9]);
  });

  it('enter and exit use different tints', () => {
    const renderer = makeRenderer();
    const enter = renderer.spawnDebrisWormholeFlash(enterEvent('e3'));
    const exit = renderer.spawnDebrisWormholeFlash(exitEvent('x3'));
    expect(enter.mesh.material.uniforms.uTint.value.getHex()).toBe(0xbfd8ff);
    expect(exit.mesh.material.uniforms.uTint.value.getHex()).toBe(0xffe2b0);
  });

  it('glare holds at peak at 0.2 s and is dimmer at 0.5 s', () => {
    const renderer = makeRenderer();
    const enter = renderer.spawnDebrisWormholeFlash(enterEvent('p1'));
    const exit = renderer.spawnDebrisWormholeFlash(exitEvent('p2'));
    renderer._updateDebrisWormholeFlashes(0.2);
    expect(enter.mesh.material.uniforms.uI.value).toBeGreaterThan(1.0);
    expect(exit.mesh.material.uniforms.uI.value).toBeGreaterThan(1.0);
    const e02 = enter.mesh.material.uniforms.uI.value;
    renderer._updateDebrisWormholeFlashes(0.3);
    expect(enter.mesh.material.uniforms.uI.value).toBeLessThan(e02);
    expect(exit.mesh.material.uniforms.uI.value).toBeLessThan(e02);
  });

  it('after advancing past the slot life every slot is inactive, hidden and dark', () => {
    const renderer = makeRenderer();
    renderer.syncParticles3D([enterEvent('a'), exitEvent('b')], 0.016, false, null);
    expect(activeSlots(renderer).length).toBe(2);
    renderer.syncParticles3D([], 0.7, false, null);
    renderer.syncParticles3D([], 0.7, false, null);
    expect(activeSlots(renderer).length).toBe(0);
    for (const slot of renderer.debrisWormholeFlashes) {
      expect(slot.group.visible).toBe(false);
      expect(slot.mesh.material.uniforms.uI.value).toBe(0);
    }
  });

  it('entry shows swirl and not streaks; exit shows streaks and ring and not swirl', () => {
    const renderer = makeRenderer();
    const enter = renderer.spawnDebrisWormholeFlash(enterEvent('s1'));
    const exit = renderer.spawnDebrisWormholeFlash(exitEvent('s2'));
    renderer._updateDebrisWormholeFlashes(0.1);
    expect(enter.swirlGroup.visible).toBe(true);
    expect(enter.streaks.visible).toBe(false);
    expect(enter.ring.visible).toBe(true);
    expect(exit.swirlGroup.visible).toBe(false);
    expect(exit.streaks.visible).toBe(true);
    expect(exit.ring.visible).toBe(true);
    expect(enter.group.visible).toBe(true);
  });

  it('does not allocate per event: scene size and slot objects stay identical', () => {
    const renderer = makeRenderer();
    renderer.spawnDebrisWormholeFlash(enterEvent('first'));
    const count = renderer.scene.children.length;
    const snap = renderer.debrisWormholeFlashes.map((s) => [s.group, s.mesh, s.swirl, s.ring, s.streaks, s.swirl.geometry, s.streaks.geometry, s.ring.geometry, s.ring.material, s.streaks.material]);
    const ringGeo = renderer.debrisWormholeFlashes[0].ring.geometry;
    for (let i = 0; i < 30; i++) {
      renderer.spawnDebrisWormholeFlash(i % 2 ? enterEvent(`m${i}`) : exitEvent(`m${i}`));
      renderer._updateDebrisWormholeFlashes(0.05);
    }
    expect(renderer.scene.children.length).toBe(count);
    const after = renderer.debrisWormholeFlashes.map((s) => [s.group, s.mesh, s.swirl, s.ring, s.streaks, s.swirl.geometry, s.streaks.geometry, s.ring.geometry, s.ring.material, s.streaks.material]);
    for (let i = 0; i < snap.length; i++) {
      for (let j = 0; j < snap[i].length; j++) expect(after[i][j] === snap[i][j]).toBe(true);
    }
    expect(renderer.debrisWormholeFlashes.every((s) => s.ring.geometry === ringGeo)).toBe(true);
  });

  it('drives faint vortices on both wells during transit, then an after-glow on the exit well', () => {
    const renderer = makeRenderer();
    renderer.wellMeshes = new Map([[0, fakeWell(0)], [1, fakeWell(1)]]);
    renderer.syncParticles3D([enterEvent('v1')], 0.5, false, null);
    renderer.updateWormholeVortices3D({}, 0.016);
    const a = renderer.wellMeshes.get(0).userData.vortexIntensity;
    const b = renderer.wellMeshes.get(1).userData.vortexIntensity;
    expect(a).toBeGreaterThan(0);
    expect(a).toBeLessThanOrEqual(0.4);
    expect(b).toBeGreaterThan(0);
    expect(b).toBeLessThanOrEqual(0.4);

    renderer.syncParticles3D([exitEvent('v1')], 0.016, false, null);
    renderer.updateWormholeVortices3D({}, 0.016);
    expect(renderer._debrisWormholeTransitFx.length).toBe(0);
    const glow = renderer.wellMeshes.get(1).userData.vortexIntensity;
    expect(glow).toBeGreaterThan(0);
    expect(glow).toBeLessThanOrEqual(0.4);
    expect(renderer.wellMeshes.get(0).userData.vortexIntensity).toBe(0);

    renderer.syncWormholeFx3D(2.5, false);
    renderer.updateWormholeVortices3D({}, 0.016);
    expect(renderer.wellMeshes.get(1).userData.vortexIntensity).toBe(0);

    renderer.updateWormholeVortices3D({ alpha: { wormhole: { state: 'transit', timer: 1, duration: 4.5, entryWellId: 0, exitWellId: 1 } } }, 0.016);
    expect(renderer.wellMeshes.get(0).userData.vortexIntensity).toBeGreaterThan(0.6);
  });

  it('clearEffects3D hides every slot, disposes nothing, clears keys and trackers; spawning reuses the same groups', () => {
    const renderer = makeRenderer();
    renderer.syncParticles3D([enterEvent('c1'), exitEvent('c2')], 0.016, false, null);
    const groupsBefore = renderer.debrisWormholeFlashes.map((s) => s.group);
    const childCount = renderer.scene.children.length;
    let disposeCalls = 0;
    for (const s of renderer.debrisWormholeFlashes) {
      for (const m of [s.mesh.material, s.swirl.material, s.ring.material, s.streaks.material]) {
        const orig = m.dispose.bind(m);
        m.dispose = () => { disposeCalls++; orig(); };
      }
    }
    renderer.clearEffects3D();

    expect(activeSlots(renderer).length).toBe(0);
    for (const g of groupsBefore) {
      expect(g.visible).toBe(false);
      expect(renderer.scene.children).toContain(g);
    }
    expect(disposeCalls).toBe(0);
    expect(renderer.scene.children.length).toBe(childCount);
    expect(renderer._debrisWormholeFlashKeys.size).toBe(0);
    expect(renderer._debrisWormholeTransitFx).toEqual([]);

    renderer.syncParticles3D([enterEvent('c3')], 0.016, false, null);
    const reused = renderer.debrisWormholeFlashes.find((s) => s.active);
    expect(groupsBefore).toContain(reused.group);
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
