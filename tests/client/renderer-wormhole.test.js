/**
 * BROADSIDE HYPERION — Wormhole transit visuals (SpaceRenderer, headless)
 */

import { describe, it, expect, vi } from 'vitest';
import { SpaceRenderer } from '../../public/js/renderer.js';

function createMockCanvas(width = 1280, height = 720) {
  const noop = vi.fn();
  const grad = { addColorStop: vi.fn() };
  const ctx = {
    save: noop, restore: noop, translate: noop, rotate: noop, scale: noop, setTransform: noop,
    beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop, quadraticCurveTo: noop,
    bezierCurveTo: noop, arc: noop, rect: noop, clearRect: noop, fillRect: noop, strokeRect: noop,
    fill: noop, stroke: noop, setLineDash: noop, fillText: noop,
    createRadialGradient: vi.fn(() => grad), createLinearGradient: vi.fn(() => grad),
    fillStyle: '#000', strokeStyle: '#fff', lineWidth: 1, shadowColor: '', shadowBlur: 0,
    globalAlpha: 1, font: '', textAlign: '',
  };
  return {
    width, height, clientWidth: width, clientHeight: height,
    getContext: vi.fn(() => ctx),
    getBoundingClientRect: vi.fn(() => ({ width, height, left: 0, top: 0 })),
    ctx,
  };
}

const WELLS = [
  { id: 0, pairId: 1, pos: { x: 0, y: 1000, z: 0 }, eventHorizonRadius: 35, wormholeRadius: 40 },
  { id: 1, pairId: 0, pos: { x: 0, y: -1000, z: 0 }, eventHorizonRadius: 35, wormholeRadius: 40 },
];

function idleWormhole() {
  return { state: 'idle', timer: 0, duration: 4.5, progress: 0, cooldown: 0, transitCount: 0 };
}

function transitWormhole(timer) {
  return {
    state: 'transit',
    timer,
    duration: 4.5,
    progress: Math.min(1, timer / 4.5),
    entryWellId: 0,
    exitWellId: 1,
    entryPos: { x: 10, y: 990, z: 0 },
    entryWellPos: { x: 0, y: 1000, z: 0 },
    exitWellPos: { x: 0, y: -1000, z: 0 },
    exitPos: { x: 0, y: -850, z: 0 },
    exitDir: { x: 0, y: 1, z: 0 },
    exitSpeed: 700,
    cooldown: 0,
    transitCount: 1,
  };
}

function makeShip(team, wormhole) {
  return {
    team,
    hullClass: 'nebulon_b',
    pos: { x: 10, y: 990, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    angle: 0,
    pitch: 0,
    rollAngle: 0,
    hullHp: 100,
    destroyed: false,
    wormhole,
  };
}

function makeSnap(tick, wormhole) {
  return {
    state: 'playing',
    tick,
    events: [],
    projectiles: [],
    ships: {
      alpha: makeShip('alpha', wormhole),
      omega: { ...makeShip('omega', idleWormhole()), pos: { x: 500, y: 0, z: 0 } },
    },
    sector: { arenaRadius: 5250, gravityWells: WELLS, asteroids: [], ionNebulae: [] },
  };
}

function count(renderer, kind) {
  return renderer.wormholeFx.filter((f) => f.kind === kind).length;
}

describe('SpaceRenderer wormhole visuals', () => {
  it('builds the tunnel overlay in a separate scene with required uniforms', () => {
    const r = new SpaceRenderer(createMockCanvas());
    expect(r.wormholeOverlay.scene).not.toBe(r.scene);
    expect(r.wormholeOverlay.camera.isOrthographicCamera).toBe(true);
    for (const k of ['uTime', 'uProgress', 'uOpacity', 'uFlash', 'uEntry', 'uExitLight', 'uCenter', 'uAspect']) {
      expect(r.wormholeOverlay.uniforms[k]).toBeDefined();
    }
    expect(r.scene.children.includes(r.wormholeOverlay.mesh)).toBe(false);
  });

  it('spawns entry and exit FX exactly once per transition (spectator)', () => {
    const r = new SpaceRenderer(createMockCanvas());
    const opts = { cameraMode: 'spectator', myShipTeam: 'alpha', dt: 0.05 };
    r.render(makeSnap(1, idleWormhole()), opts);
    expect(count(r, 'wormholeEntry')).toBe(0);
    r.render(makeSnap(2, transitWormhole(0.05)), opts);
    r.render(makeSnap(3, transitWormhole(0.1)), opts);
    r.render(makeSnap(4, transitWormhole(0.15)), opts);
    expect(count(r, 'wormholeEntry')).toBe(1);
    expect(count(r, 'wormholeExit')).toBe(0);
    r.render(makeSnap(5, idleWormhole()), opts);
    r.render(makeSnap(6, idleWormhole()), opts);
    expect(count(r, 'wormholeExit')).toBe(1);
    expect(count(r, 'wormholeWake')).toBe(1);
    expect(count(r, 'wormholeEntry')).toBe(1);
  });

  it('spaghettifies then hides the hull mid-transit and restores it afterwards', () => {
    const r = new SpaceRenderer(createMockCanvas());
    const opts = { cameraMode: 'spectator', myShipTeam: 'alpha', dt: 0.05 };
    r.render(makeSnap(1, idleWormhole()), opts);
    const mesh = r.shipMeshes.get('alpha');
    expect(mesh.visible).toBe(true);
    r.render(makeSnap(2, transitWormhole(0.4)), opts);
    expect(mesh.visible).toBe(true);
    expect(mesh.scale.x).toBeGreaterThan(1.2);
    expect(mesh.scale.y).toBeLessThan(1);
    r.render(makeSnap(3, transitWormhole(1.2)), opts);
    expect(mesh.visible).toBe(false);
    r.render(makeSnap(4, idleWormhole()), opts);
    expect(mesh.visible).toBe(true);
    expect(mesh.scale.x).toBe(1);
    expect(mesh.scale.y).toBe(1);
    expect(mesh.scale.z).toBe(1);
  });

  it('expires FX after their lifetime and clears them on clearEffects3D', () => {
    const r = new SpaceRenderer(createMockCanvas());
    const opts = { cameraMode: 'spectator', myShipTeam: 'alpha', dt: 0.1 };
    r.render(makeSnap(1, idleWormhole()), opts);
    r.render(makeSnap(2, transitWormhole(0.1)), opts);
    r.render(makeSnap(3, idleWormhole()), opts);
    expect(r.wormholeFx.length).toBeGreaterThan(0);
    const groups = r.wormholeFx.map((f) => f.group);
    for (let i = 0; i < 45; i++) r.render(makeSnap(4 + i, idleWormhole()), opts);
    expect(r.wormholeFx.length).toBe(0);
    for (const g of groups) expect(r.scene.children.includes(g)).toBe(false);

    r.render(makeSnap(50, transitWormhole(0.1)), opts);
    expect(r.wormholeFx.length).toBeGreaterThan(0);
    r.clearEffects3D();
    expect(r.wormholeFx.length).toBe(0);
  });

  it('shows vortex flare on both wells during transit and hides it when idle', () => {
    const r = new SpaceRenderer(createMockCanvas());
    const opts = { cameraMode: 'spectator', myShipTeam: 'alpha', dt: 0.05 };
    r.render(makeSnap(1, idleWormhole()), opts);
    const vort = () => [...r.wellMeshes.values()].map((m) => m.userData.vortex.visible);
    expect(vort()).toEqual([false, false]);
    r.render(makeSnap(2, transitWormhole(1.2)), opts);
    expect(vort()).toEqual([true, true]);
    r.render(makeSnap(3, idleWormhole()), opts);
    expect(vort()[1]).toBe(true);
    for (let i = 0; i < 60; i++) r.render(makeSnap(4 + i, idleWormhole()), opts);
    expect(vort()).toEqual([false, false]);
  });

  it('helm_pov: overlay envelope fades in, flashes on exit, fades out, and fov is restored', () => {
    const r = new SpaceRenderer(createMockCanvas());
    const opts = { cameraMode: 'helm_pov', myShipTeam: 'alpha', dt: 0.05 };
    const u = r.wormholeOverlay.uniforms;
    r.render(makeSnap(1, idleWormhole()), opts);
    const baseFov = r.camera3d.fov;
    expect(u.uOpacity.value).toBe(0);

    r.render(makeSnap(2, transitWormhole(0.05)), opts);
    const early = u.uOpacity.value;
    expect(early).toBeGreaterThan(0);
    expect(early).toBeLessThan(0.5);
    expect(r.camera3d.fov).toBeGreaterThan(baseFov);

    r.render(makeSnap(3, transitWormhole(1.5)), opts);
    expect(u.uOpacity.value).toBeCloseTo(1, 5);
    expect(u.uProgress.value).toBeGreaterThan(0.3);
    expect(u.uFlash.value).toBe(0);
    expect(r.camera3d.fov).toBeGreaterThan(baseFov + 0.85 * (100 - baseFov));
    expect(r.camera3d.fov).toBeLessThanOrEqual(100);
    expect(u.uEntry.value).toBe(0);
    expect(u.uExitLight.value).toBe(0);

    r.render(makeSnap(4, idleWormhole()), opts);
    expect(u.uFlash.value).toBeGreaterThan(0.5);
    expect(u.uOpacity.value).toBeGreaterThan(0);
    expect(u.uOpacity.value).toBeLessThan(1);

    for (let i = 0; i < 20; i++) r.render(makeSnap(5 + i, idleWormhole()), opts);
    expect(u.uOpacity.value).toBe(0);
    expect(u.uFlash.value).toBe(0);
    expect(r.camera3d.fov).toBeCloseTo(baseFov, 5);
  });

  it('helm_pov: entrance light burst peaks early then dissolves into the vortex', () => {
    const r = new SpaceRenderer(createMockCanvas());
    const opts = { cameraMode: 'helm_pov', myShipTeam: 'alpha', dt: 0.05 };
    const u = r.wormholeOverlay.uniforms;
    r.render(makeSnap(1, idleWormhole()), opts);
    r.render(makeSnap(2, transitWormhole(0.1)), opts);
    const rising = u.uEntry.value;
    r.render(makeSnap(3, transitWormhole(0.25)), opts);
    const peak = u.uEntry.value;
    expect(peak).toBeCloseTo(1, 5);
    expect(peak).toBeGreaterThan(rising);
    r.render(makeSnap(4, transitWormhole(0.6)), opts);
    const decaying = u.uEntry.value;
    expect(decaying).toBeLessThan(peak);
    expect(decaying).toBeGreaterThan(0);
    r.render(makeSnap(5, transitWormhole(0.9)), opts);
    expect(u.uEntry.value).toBe(0);
    expect(u.uOpacity.value).toBeCloseTo(1, 5);
  });

  it('helm_pov: exit light rises only during the last 1.2 s, peaks at transit end, centre drifts, roll oscillates', () => {
    const r = new SpaceRenderer(createMockCanvas());
    const opts = { cameraMode: 'helm_pov', myShipTeam: 'alpha', dt: 0.05 };
    const u = r.wormholeOverlay.uniforms;
    r.render(makeSnap(1, idleWormhole()), opts);
    r.render(makeSnap(2, transitWormhole(2.0)), opts);
    expect(u.uExitLight.value).toBe(0);
    const c2 = { x: u.uCenter.value.x, y: u.uCenter.value.y };
    r.render(makeSnap(3, transitWormhole(3.6)), opts);
    const mid = u.uExitLight.value;
    expect(mid).toBeGreaterThan(0.1);
    expect(mid).toBeLessThan(0.9);
    expect(Math.hypot(u.uCenter.value.x - c2.x, u.uCenter.value.y - c2.y)).toBeGreaterThan(0.001);
    r.render(makeSnap(4, transitWormhole(4.49)), opts);
    expect(u.uExitLight.value).toBeGreaterThan(0.99);
    expect(Math.abs(r.wormholeOverlayState.roll)).toBeLessThan(0.6);
    const rolls = new Set();
    for (let i = 0; i < 6; i++) {
      r.render(makeSnap(5 + i, transitWormhole(1.0 + i * 0.5)), opts);
      rolls.add(Math.round(r.wormholeOverlayState.roll * 1000));
    }
    expect(rolls.size).toBeGreaterThan(3);
  });

  it('helm_pov: post-exit burst starts at peak white, fades over ~0.9 s, and restores fov', () => {
    const r = new SpaceRenderer(createMockCanvas());
    const opts = { cameraMode: 'helm_pov', myShipTeam: 'alpha', dt: 0.05 };
    const u = r.wormholeOverlay.uniforms;
    r.render(makeSnap(1, idleWormhole()), opts);
    const baseFov = r.camera3d.fov;
    r.render(makeSnap(2, transitWormhole(4.4)), opts);
    r.render(makeSnap(3, idleWormhole()), opts);
    expect(u.uFlash.value).toBeGreaterThan(0.9);
    for (let i = 0; i < 8; i++) r.render(makeSnap(4 + i, idleWormhole()), opts);
    const mid = u.uFlash.value;
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(0.9);
    for (let i = 0; i < 12; i++) r.render(makeSnap(20 + i, idleWormhole()), opts);
    expect(u.uFlash.value).toBe(0);
    expect(u.uOpacity.value).toBe(0);
    expect(r.camera3d.fov).toBeCloseTo(baseFov, 5);
  });

  it('spectator: entry burst glare appears after swallowing and FX are disposed on clear', () => {
    const r = new SpaceRenderer(createMockCanvas());
    const opts = { cameraMode: 'spectator', myShipTeam: 'alpha', dt: 0.1 };
    r.render(makeSnap(1, idleWormhole()), opts);
    r.render(makeSnap(2, transitWormhole(0.1)), opts);
    const entry = r.wormholeFx.find((f) => f.kind === 'wormholeEntry');
    expect(entry).toBeTruthy();
    expect(entry.maxAge).toBeGreaterThan(2.5);
    const glareOf = () => entry.group.children.find((c) => c.material?.uniforms?.uI);
    expect(glareOf().visible).toBe(false);
    for (let i = 0; i < 10; i++) r.render(makeSnap(3 + i, transitWormhole(0.2 + i * 0.1)), opts);
    expect(glareOf().material.uniforms.uI.value).toBeGreaterThan(0.2);
    r.clearEffects3D();
    expect(r.wormholeFx.length).toBe(0);
  });

  it('spectator: both wells keep a visible vortex for the whole transit, exit brightening toward the end', () => {
    const r = new SpaceRenderer(createMockCanvas());
    const opts = { cameraMode: 'spectator', myShipTeam: 'alpha', dt: 0.05 };
    r.render(makeSnap(1, idleWormhole()), opts);
    const inten = () => [...r.wellMeshes.values()].map((m) => m.userData.vortexIntensity);
    r.render(makeSnap(2, transitWormhole(2.0)), opts);
    const [a0, b0] = inten();
    expect(a0).toBeGreaterThan(0.6);
    expect(b0).toBeGreaterThan(0.3);
    r.render(makeSnap(3, transitWormhole(4.4)), opts);
    const [a1, b1] = inten();
    expect(a1).toBeGreaterThan(0.6);
    expect(b1).toBeGreaterThan(b0);
  });

  it('switching to spectator mid-effect resets overlay and fov to 45', () => {
    const r = new SpaceRenderer(createMockCanvas());
    r.render(makeSnap(1, idleWormhole()), { cameraMode: 'helm_pov', myShipTeam: 'alpha', dt: 0.05 });
    r.render(makeSnap(2, transitWormhole(1.0)), { cameraMode: 'helm_pov', myShipTeam: 'alpha', dt: 0.05 });
    r.render(makeSnap(3, transitWormhole(1.1)), { cameraMode: 'spectator', myShipTeam: 'alpha', dt: 0.05 });
    expect(r.wormholeOverlay.uniforms.uOpacity.value).toBe(0);
    expect(r.camera3d.fov).toBe(45);
  });

  it('weapons_pov does not throw and does not leave the fov stuck', () => {
    const r = new SpaceRenderer(createMockCanvas());
    const opts = { cameraMode: 'weapons_pov', myShipTeam: 'alpha', dt: 0.05 };
    r.render(makeSnap(1, idleWormhole()), opts);
    const base = r.camera3d.fov;
    r.render(makeSnap(2, transitWormhole(1.0)), opts);
    expect(r.camera3d.fov).toBeGreaterThan(base);
    for (let i = 0; i < 20; i++) r.render(makeSnap(3 + i, idleWormhole()), opts);
    expect(r.camera3d.fov).toBeCloseTo(base, 5);
  });

  it('2D fallback draws POV tunnel and flash rings without throwing', () => {
    const canvas = createMockCanvas();
    const r = new SpaceRenderer(canvas);
    const opts = { cameraMode: 'helm_pov', myShipTeam: 'alpha', dt: 0.05 };
    r.render(makeSnap(1, idleWormhole()), opts);
    expect(() => r.render(makeSnap(2, transitWormhole(1.0)), opts)).not.toThrow();
    expect(canvas.ctx.arc).toBeDefined();
    expect(() => r.render(makeSnap(3, idleWormhole()), opts)).not.toThrow();
  });
});
