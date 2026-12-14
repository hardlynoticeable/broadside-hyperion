/**
 * BROADSIDE HYPERION — Kobayashi Maru Client Renderer Tests (Slice 2)
 *
 * Verifies:
 * - _syncKmTransport3D lazy 3D freighter hull, shield bubble, holding-station ring & visibility
 * - render() syncing sector.kmTransport
 * - SpaceRenderer.renderArenaMiniMap 2D radar diamond + holding-station ring
 * - syncParticles3D handling km_hostile_warp_in, km_transport_hit, and km_transport_destroyed
 */
import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import { SpaceRenderer } from '../../public/js/renderer.js';

function createMockContext() {
  const gradMock = { addColorStop: vi.fn() };
  return {
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    scale: vi.fn(),
    setTransform: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    bezierCurveTo: vi.fn(),
    arc: vi.fn(),
    rect: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    setLineDash: vi.fn(),
    fillText: vi.fn(),
    createRadialGradient: vi.fn(() => gradMock),
    createLinearGradient: vi.fn(() => gradMock),
    fillStyle: '#000000',
    strokeStyle: '#ffffff',
    lineWidth: 1,
    globalAlpha: 1.0,
    font: '',
    textAlign: '',
    textBaseline: '',
  };
}

function createMockCanvas(width = 200, height = 200) {
  const ctx = createMockContext();
  return {
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    getContext: vi.fn(() => ctx),
    getBoundingClientRect: vi.fn(() => ({ width, height, left: 0, top: 0 })),
    _ctx: ctx,
  };
}

describe('SpaceRenderer — Kobayashi Maru Slice 2', () => {
  it('lazily builds and syncs 3D transport hull, shield bubble, and holding-station ring', () => {
    const renderer = new SpaceRenderer(null);
    const transport = {
      id: 'km_transport',
      pos: { x: 900, y: 120, z: -40 },
      radius: 120,
      hullHp: 2400,
      maxHullHp: 2400,
      shieldHp: 800,
      maxShieldHp: 800,
      holdingShipIds: [],
      destroyed: false,
    };

    renderer._syncKmTransport3D(transport, 0.05);
    const grp = renderer._kmTransportGroup3D;
    expect(grp).toBeInstanceOf(THREE.Group);
    expect(renderer.scene.children).toContain(grp);
    expect(grp.visible).toBe(true);
    expect(grp.position.x).toBe(900);
    expect(grp.position.y).toBe(-120);
    expect(grp.position.z).toBe(-40);

    // Shield bubble visible when shieldHp > 0
    expect(grp.userData.shield).toBeDefined();
    expect(grp.userData.shield.visible).toBe(true);
    expect(grp.userData.shield.geometry).toBeInstanceOf(THREE.SphereGeometry);

    // Holding-station ring idle color (dimmer slate)
    expect(grp.userData.holdRing).toBeDefined();
    expect(grp.userData.holdRing.geometry).toBeInstanceOf(THREE.TorusGeometry);
    const rotBefore = grp.userData.holdRing.rotation.z;
    expect(grp.userData.holdRingMat.color.getHex()).toBe(0x64748b);

    // Freighter hull uses MeshStandardMaterial
    const stdMeshes = grp.children.filter((c) => c.material instanceof THREE.MeshStandardMaterial);
    expect(stdMeshes.length).toBeGreaterThanOrEqual(5);

    // Active holding ship switches ring to bright cyan/emerald and drops shield when shieldHp <= 0
    renderer._syncKmTransport3D({
      ...transport,
      shieldHp: 0,
      holdingShipIds: ['alpha'],
    }, 0.1);
    expect(grp.userData.shield.visible).toBe(false);
    expect(grp.userData.holdRingMat.color.getHex()).toBe(0x2dd4bf);
    expect(grp.userData.holdRing.rotation.z).toBeGreaterThan(rotBefore);

    // Destroyed or missing transport hides group
    renderer._syncKmTransport3D({ ...transport, destroyed: true }, 0.016);
    expect(grp.visible).toBe(false);

    renderer._syncKmTransport3D(transport, 0.016);
    expect(grp.visible).toBe(true);
    renderer._syncKmTransport3D(null, 0.016);
    expect(grp.visible).toBe(false);
  });

  it('calls _syncKmTransport3D during render() with snapshot.sector.kmTransport', () => {
    const canvas = createMockCanvas(1280, 720);
    const renderer = new SpaceRenderer(canvas);
    const spy = vi.spyOn(renderer, '_syncKmTransport3D');

    const kmTransport = {
      id: 'km_transport',
      pos: { x: 900, y: 0, z: 0 },
      radius: 120,
      shieldHp: 800,
      holdingShipIds: ['alpha'],
      destroyed: false,
    };

    renderer.render({
      state: 'playing',
      tick: 1,
      ships: {},
      projectiles: [],
      events: [],
      sector: {
        arenaRadius: 7875,
        asteroids: [],
        kmTransport,
      },
    }, { cameraMode: 'spectator', dt: 0.016 });

    expect(spy).toHaveBeenCalledWith(kmTransport, expect.any(Number));
    expect(renderer._kmTransportGroup3D?.visible).toBe(true);
  });

  it('draws 2D tactical radar marker + holding ring for non-destroyed kmTransport', () => {
    const canvas = createMockCanvas(200, 200);
    const ctx = canvas._ctx;

    SpaceRenderer.renderArenaMiniMap(canvas, {
      ships: {},
      sector: {
        arenaRadius: 7875,
        kmTransport: {
          id: 'km_transport',
          pos: { x: 900, y: 0, z: 0 },
          radius: 120,
          holdingShipIds: ['alpha'],
          destroyed: false,
        },
      },
    }, 'spectator');

    const fillMoves = ctx.moveTo.mock.calls.length;
    expect(ctx.fillStyle).toBe('#fbbf24');
    expect(fillMoves).toBeGreaterThan(4);
    expect(ctx.strokeStyle).toBe('#38bdf8');

    // Destroyed transport should not draw the amber/cyan marker
    const canvasDestroyed = createMockCanvas(200, 200);
    const ctxDestroyed = canvasDestroyed._ctx;
    SpaceRenderer.renderArenaMiniMap(canvasDestroyed, {
      ships: {},
      sector: {
        arenaRadius: 7875,
        kmTransport: {
          id: 'km_transport',
          pos: { x: 900, y: 0, z: 0 },
          radius: 120,
          holdingShipIds: [],
          destroyed: true,
        },
      },
    }, 'spectator');
    expect(ctxDestroyed.moveTo.mock.calls.length).toBeLessThan(fillMoves);
  });

  it('handles km_hostile_warp_in, km_transport_hit, and km_transport_destroyed in syncParticles3D with deduplication', () => {
    const renderer = new SpaceRenderer(null);
    const warpSpy = vi.spyOn(renderer, 'spawnWarpFlash');
    const expSpy = vi.spyOn(renderer, 'triggerShipExplosion3D');

    const warpEv = { type: 'km_hostile_warp_in', shipId: 'omega_km1_0', pos: { x: 2500, y: 400, z: 50 } };
    const hitEv = { type: 'km_transport_hit', pos: { x: 900, y: 100, z: 0 }, hullHp: 2200, shieldHp: 0 };
    const destroyEv = { type: 'km_transport_destroyed', pos: { x: 900, y: 100, z: 0 } };

    renderer.syncParticles3D([warpEv, hitEv], 0.016);
    expect(warpSpy).toHaveBeenCalledTimes(1);
    expect(warpSpy).toHaveBeenCalledWith(warpEv.pos, 0xf43f5e);
    expect(renderer.particles3D.length).toBeGreaterThan(0);

    const particleCountAfterFirst = renderer.particles3D.length;
    // Re-processing same event objects on subsequent frames must dedupe
    renderer.syncParticles3D([warpEv, hitEv], 0.016);
    expect(warpSpy).toHaveBeenCalledTimes(1);
    expect(renderer.particles3D.length).toBe(particleCountAfterFirst);

    renderer.syncParticles3D([destroyEv], 0.016);
    expect(expSpy).toHaveBeenCalledWith(
      'km_transport:km_transport',
      destroyEv.pos,
      'nebulon_b',
      'alpha',
      expect.objectContaining({ color: 0xf59e0b })
    );
    expect(renderer.explodedShips.has('km_transport:km_transport')).toBe(true);
  });
});
