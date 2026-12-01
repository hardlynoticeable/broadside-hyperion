/**
 * BROADSIDE HYPERION — Dreadnought muzzle flashes (laser turret volleys and side flak mounts).
 * Headless SpaceRenderer tests (Gotcha #54, plan items A7 / A11).
 */

import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import { SpaceRenderer, MUZZLE_FLASH_POOL } from '../../public/js/renderer.js';
import { YAMATO_MODEL } from '../../public/js/yamato-model-data.js';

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

function barrelLength(id) {
  const def = YAMATO_MODEL.turrets.find((t) => t.id === id);
  return YAMATO_MODEL.templates[def.type].barrels.length;
}

/** The event pos IS the centre-barrel muzzle: expected three-frame flash position (y flipped). */
function expectedTip(turret) {
  return new THREE.Vector3(turret.pos.x, -turret.pos.y, turret.pos.z);
}

function laserEvent(turrets, extra = {}) {
  return {
    type: 'laser_fired',
    shipId: 'alpha',
    pos: { x: 0, y: 0, z: 0 },
    aimPitch: 0,
    turrets,
    ...extra,
  };
}

const THREE_TURRETS = [
  { id: 'laser_f1', pos: { x: 17.618, y: 0, z: 5.893 }, aimAngle: 0, aimPitch: 0 },
  { id: 'laser_f3', pos: { x: -0.256, y: 0, z: 10.084 }, aimAngle: 0.3, aimPitch: 0.2 },
  { id: 'laser_a2', pos: { x: -42.123, y: 2.5, z: 6.941 }, aimAngle: Math.PI, aimPitch: 0.5 },
];

function activeSlots(renderer) {
  return (renderer.muzzleFlashes || []).filter((s) => s.active);
}

function dreadnoughtMesh(renderer, team = 'alpha') {
  const mesh = renderer.createShipMesh3D('dreadnought', team);
  mesh.position.set(100, 50, 0);
  mesh.hullRollGroup.rotation.x = 0.4;
  mesh.updateMatrixWorld(true);
  renderer.shipMeshes.set(team, mesh);
  return mesh;
}

/** Candidate flak flash positions (outward offset, through hullRollGroup) for every mount. */
function expectedFlakOrigins(mesh) {
  mesh.hullRollGroup.updateWorldMatrix(true, false);
  return mesh.userData.flakMounts.map((m) => {
    const outward = m.side === 'starboard' ? -1.5 : 1.5;
    const local = new THREE.Vector3(m.pos[0], m.pos[1] + outward, m.pos[2]);
    return mesh.hullRollGroup.localToWorld(local);
  });
}

function matchesAnyCandidate(pos, candidates, tol = 1e-4) {
  return candidates.some((c) => c.distanceTo(pos) < tol);
}

describe('dreadnought laser turret muzzle flashes', () => {
  it('a dreadnought laser_fired with 3 turret entries creates 3 centre-barrel flashes at the muzzle plus 6 side-barrel flashes (y flipped)', () => {
    const renderer = makeRenderer();
    renderer.syncParticles3D([laserEvent(THREE_TURRETS)], 0, false, null);

    const active = activeSlots(renderer);
    expect(active.length).toBe(9);
    const expected = THREE_TURRETS.map(expectedTip);
    for (const e of expected) {
      const hit = active.find((s) => s.mesh.position.distanceTo(e) < 1e-4);
      expect(hit).toBeDefined();
    }
  });

  it('the centre flash sits exactly at the event pos (the muzzle) with y flipped from physics', () => {
    const renderer = makeRenderer();
    const t = { id: 'laser_f1', pos: { x: 17.618, y: 3, z: 5.893 }, aimAngle: 0, aimPitch: 0 };
    renderer.syncParticles3D([laserEvent([t])], 0, false, null);
    const slot = activeSlots(renderer).find((x) => Math.abs(x.mesh.position.y + 3) < 1e-4);
    expect(slot.mesh.position.x).toBeCloseTo(17.618, 4);
    expect(slot.mesh.position.y).toBeCloseTo(-3, 4);
    expect(slot.mesh.position.z).toBeCloseTo(5.893, 4);
  });

  it('repeated render calls with the same event object do not create more flashes', () => {
    const renderer = makeRenderer();
    const ev = laserEvent(THREE_TURRETS);
    renderer.syncParticles3D([ev], 0, false, null);
    renderer.syncParticles3D([ev], 0, false, null);
    renderer.syncParticles3D([ev], 0.01, false, null);
    expect(activeSlots(renderer).length).toBe(9);
    expect(renderer.spawnTurretMuzzleFlashes(ev)).toBe(0);
  });

  it('flashes expire after their life (0.1 s) and are hidden', () => {
    const renderer = makeRenderer();
    renderer.syncParticles3D([laserEvent(THREE_TURRETS)], 0.05, false, null);
    expect(activeSlots(renderer).length).toBe(9);
    renderer.syncParticles3D([], 0.06, false, null);
    expect(activeSlots(renderer).length).toBe(0);
    for (const slot of renderer.muzzleFlashes) {
      expect(slot.mesh.visible).toBe(false);
      expect(slot.mesh.material.uniforms.uI.value).toBe(0);
    }
  });

  it('the pool is capped: 40 volleys of 5 turrets never exceed MUZZLE_FLASH_POOL meshes', () => {
    expect(MUZZLE_FLASH_POOL).toBe(16);
    const renderer = makeRenderer();
    const before = renderer.scene.children.length;
    const events = [];
    for (let i = 0; i < 40; i++) {
      events.push(laserEvent(THREE_TURRETS.concat([THREE_TURRETS[0], THREE_TURRETS[1]]), { shipId: `s${i}` }));
    }
    renderer.syncParticles3D(events, 0, false, null);

    expect(renderer.muzzleFlashes.length).toBe(16);
    expect(renderer.scene.children.length - before).toBe(16);
    expect(activeSlots(renderer).length).toBe(16);
  });

  it('a frigate laser_fired (no turrets) creates no turret flashes', () => {
    const renderer = makeRenderer();
    const frigateEv = { type: 'laser_fired', shipId: 'omega', pos: { x: 1, y: 2, z: 0 }, aimPitch: 0 };
    renderer.syncParticles3D([frigateEv], 0, false, null);
    expect(renderer.spawnTurretMuzzleFlashes(frigateEv)).toBe(0);
    expect(activeSlots(renderer).length).toBe(0);
  });
});

describe('dreadnought flak mount muzzle flashes', () => {
  it('a dreadnought flak_burst creates 8 mount flashes at the outward mount world positions', () => {
    const renderer = makeRenderer();
    const mesh = dreadnoughtMesh(renderer, 'alpha');
    const candidates = expectedFlakOrigins(mesh);

    renderer.syncParticles3D([{ type: 'flak_burst', shipId: 'alpha', pos: { x: 100, y: 50, z: 0 }, destroyedProjectiles: 0 }], 0, false, null);

    const active = activeSlots(renderer);
    expect(active.length).toBe(8);
    for (const s of active) {
      expect(matchesAnyCandidate(s.mesh.position, candidates)).toBe(true);
    }
    // Eight distinct mounts (4 per side), not one mount repeated
    const distinct = new Set(active.map((s) => `${s.mesh.position.x.toFixed(4)},${s.mesh.position.y.toFixed(4)},${s.mesh.position.z.toFixed(4)}`));
    expect(distinct.size).toBe(8);
  });

  it('the generic flak burst is kept: particles are still emitted at the ship centre', () => {
    const renderer = makeRenderer();
    dreadnoughtMesh(renderer, 'alpha');
    renderer.syncParticles3D([{ type: 'flak_burst', shipId: 'alpha', pos: { x: 100, y: 50, z: 0 }, destroyedProjectiles: 0 }], 0, false, null);
    const centred = renderer.particles3D.filter((p) => Math.abs(p.mesh.position.x - 100) < 1e-6 && Math.abs(p.mesh.position.y + 50) < 1e-6);
    expect(centred.length).toBeGreaterThanOrEqual(10);
  });

  it('a repeated flak_burst event object does not create more mount flashes', () => {
    const renderer = makeRenderer();
    dreadnoughtMesh(renderer, 'alpha');
    const ev = { type: 'flak_burst', shipId: 'alpha', pos: { x: 100, y: 50, z: 0 }, destroyedProjectiles: 0 };
    renderer.syncParticles3D([ev], 0, false, null);
    renderer.syncParticles3D([ev], 0, false, null);
    expect(activeSlots(renderer).length).toBe(8);
  });

  it('a frigate flak_burst creates 4 mount flashes at its 4 articulated PDC barrel tips while a hull without flak mounts creates 0', () => {
    const renderer = makeRenderer();
    const frigate = renderer.createShipMesh3D('frigate', 'omega');
    frigate.position.set(-40, 20, 0);
    frigate.updateMatrixWorld(true);
    renderer.shipMeshes.set('omega', frigate);

    expect(frigate.nebulonPdcs).toHaveLength(4);
    const expectedPdcTips = frigate.nebulonPdcs.map((pdc) => pdc.elevGroup.localToWorld(pdc.barrelTipLocal.clone()));

    renderer.syncParticles3D([{ type: 'flak_burst', shipId: 'omega', pos: { x: -40, y: 20, z: 0 }, destroyedProjectiles: 0 }], 0, false, null);
    const frigateFlashes = activeSlots(renderer);
    expect(frigateFlashes.length).toBe(4);
    for (const s of frigateFlashes) {
      expect(matchesAnyCandidate(s.mesh.position, expectedPdcTips)).toBe(true);
    }

    renderer.clearEffects3D();
    const bareHull = renderer.createShipMesh3D('custom', 'alpha');
    expect(bareHull.userData.flakMounts).toBeUndefined();
    expect(bareHull.rocinantePdcs).toBeUndefined();
    expect(bareHull.nebulonPdcs).toBeUndefined();
    renderer.shipMeshes.set('alpha', bareHull);
    renderer.syncParticles3D([{ type: 'flak_burst', shipId: 'alpha', pos: { x: 0, y: 0, z: 0 }, destroyedProjectiles: 0 }], 0, false, null);
    expect(activeSlots(renderer).length).toBe(0);
  });
});

describe('dreadnought muzzle flash pool lifecycle', () => {
  it('clearEffects3D hides the pool without disposing pool materials, meshes or cached textures', () => {
    const renderer = makeRenderer();
    dreadnoughtMesh(renderer, 'alpha');
    renderer.syncParticles3D([laserEvent(THREE_TURRETS), { type: 'flak_burst', shipId: 'alpha', pos: { x: 100, y: 50, z: 0 }, destroyedProjectiles: 0 }], 0, false, null);
    expect(activeSlots(renderer).length).toBeGreaterThan(0);

    const pooled = renderer.muzzleFlashes.map((s) => s.mesh);
        let materialDisposals = 0;
    for (const mesh of pooled) {
      const original = mesh.material.dispose.bind(mesh.material);
      mesh.material.dispose = () => { materialDisposals++; original(); };
    }
    const textureSpy = vi.spyOn(THREE.Texture.prototype, 'dispose');

    try {
      renderer.clearEffects3D();
      expect(activeSlots(renderer).length).toBe(0);
      for (const mesh of pooled) {
        expect(mesh.visible).toBe(false);
        expect(renderer.scene.children).toContain(mesh);
      }
      expect(materialDisposals).toBe(0);
      expect(textureSpy).not.toHaveBeenCalled();

      renderer.syncParticles3D([laserEvent(THREE_TURRETS)], 0, false, null);
      expect(activeSlots(renderer).length).toBe(9);
      expect(renderer.muzzleFlashes.length).toBe(pooled.length);
      renderer.muzzleFlashes.forEach((s, i) => expect(s.mesh).toBe(pooled[i]));
    } finally {
      textureSpy.mockRestore();
    }
  });

  it('a renderer with no scene does not throw', () => {
    const renderer = makeRenderer();
    renderer.scene = null;
    expect(() => renderer.syncParticles3D([laserEvent(THREE_TURRETS)], 0.016, false, null)).not.toThrow();
    expect(() => renderer.clearEffects3D()).not.toThrow();
  });
});

describe('dreadnought turret laser streaks', () => {
  it('a laser with turretId renders a triple streak starting at the projectile; generic lasers are unchanged', () => {
    const renderer = makeRenderer();
    const base = { type: 'laser', pos: { x: 10, y: 4, z: 3 }, vel: { x: 600, y: 0, z: 0 } };
    renderer.syncProjectiles3D([{ ...base, id: 'a', turretId: 'laser_f1' }, { ...base, id: 'b' }], 0.016);
    const a = renderer.projectileMeshes.get('a');
    const b = renderer.projectileMeshes.get('b');
    expect(a.userData.turretStreak).toBe(true);
    expect(a.children.length).toBe(6);
    expect(b.userData.turretStreak).toBeUndefined();
    expect(b.children.length).toBe(2);
    // recycled id switches mesh type
    renderer.syncProjectiles3D([{ ...base, id: 'a' }], 0.016);
    expect(renderer.projectileMeshes.get('a').userData.turretStreak).toBeUndefined();
  });
});
