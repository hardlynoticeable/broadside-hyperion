/**
 * BROADSIDE HYPERION - Munitions derelict visuals: hide when destroyed, damage flicker,
 * scaled amber destruction explosion (keyed per derelict), hit sparks and 2D/minimap skip (headless)
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { SpaceRenderer } from '../../public/js/renderer.js';

/** Deep no-op 2D context: every unknown method returns the proxy. Records arc() calls. */
function makeCtx(record = null) {
  const target = {
    fillStyle: '#000000', strokeStyle: '#ffffff', lineWidth: 1, globalAlpha: 1,
    font: '', textAlign: '', shadowBlur: 0, shadowColor: '',
  };
  const proxy = new Proxy(target, {
    get(t, p) {
      if (p in t) return t[p];
      if (p === 'arc' && record) return (...args) => { record.arcs.push(args); return proxy; };
      return () => proxy;
    },
    set(t, p, v) { t[p] = v; return true; },
  });
  return proxy;
}

function makeRenderer({ withCtx = false, record = null } = {}) {
  const ctx = makeCtx(record);
  const canvas = withCtx
    ? { width: 1280, height: 720, getContext: () => ctx }
    : null;
  const renderer = new SpaceRenderer(canvas);
  return { renderer, ctx };
}

const POS = { x: 400, y: -250, z: 30 };

function derelictRecord(overrides = {}) {
  return { pos: POS, hp: 300, maxHp: 300, destroyed: false, ...overrides };
}

function snapshotWith(derelict, events = []) {
  return {
    state: 'playing',
    tick: 10,
    events,
    sector: { asteroids: [], asteroidFragments: [], munitionsDerelict: derelict },
    ships: {},
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('munitions derelict 3D visibility', () => {
  it('is visible while not destroyed, hidden when destroyed, and visible again after a reset', () => {
    const { renderer } = makeRenderer();

    renderer.syncDerelict3D(derelictRecord(), {}, 0.016);
    expect(renderer.derelictMesh).toBeTruthy();
    expect(renderer.derelictMesh.visible).toBe(true);

    renderer.syncDerelict3D(derelictRecord({ hp: 0, destroyed: true }), {}, 0.016);
    expect(renderer.derelictMesh.visible).toBe(false);

    renderer.syncDerelict3D(derelictRecord({ hp: 300, destroyed: false }), {}, 0.016);
    expect(renderer.derelictMesh.visible).toBe(true);
  });

  it('hides the tractor ring and guide lights together with the hull', () => {
    const { renderer } = makeRenderer();
    renderer.syncDerelict3D(derelictRecord({ hp: 0, destroyed: true }), {}, 0.016);
    const group = renderer.derelictMesh;
    const children = group.children;
    expect(children.length).toBeGreaterThan(0);
    expect(group.visible).toBe(false);
    for (const child of children) {
      // Children inherit visibility through the group; none may be forced visible on their own.
      expect(child.visible).toBe(true);
    }
  });

  it('flickers guide lights below 50% HP and restores base colours when healthy again', () => {
    const { renderer } = makeRenderer();
    const randSpy = vi.spyOn(Math, 'random').mockReturnValue(0.1); // always a dropout frame
    renderer.syncDerelict3D(derelictRecord({ hp: 100, maxHp: 300 }), {}, 0.05);
    const mats = renderer.derelictMesh.userData.flickerMats;
    expect(mats.length).toBeGreaterThan(0);
    const base = mats[0].userData.baseColor.clone();

    renderer.animTime = 1.0;
    renderer.syncDerelict3D(derelictRecord({ hp: 100, maxHp: 300 }), {}, 0.05);
    expect(mats[0].color.r).toBeLessThan(base.r * 0.5);

    randSpy.mockReturnValue(0.9); // lit frame
    renderer.animTime = 2.0;
    renderer.syncDerelict3D(derelictRecord({ hp: 100, maxHp: 300 }), {}, 0.05);
    expect(mats[0].color.r).toBeCloseTo(base.r, 5);

    renderer.syncDerelict3D(derelictRecord({ hp: 300, maxHp: 300 }), {}, 0.05);
    expect(mats[0].color.r).toBeCloseTo(base.r, 5);
    expect(mats[0].color.g).toBeCloseTo(base.g, 5);
  });

  it('does not flicker at 50% HP or above', () => {
    const { renderer } = makeRenderer();
    renderer.syncDerelict3D(derelictRecord({ hp: 150, maxHp: 300 }), {}, 0.05);
    const mat = renderer.derelictMesh.userData.flickerMats[0];
    const base = mat.userData.baseColor.clone();
    expect(mat.color.r).toBeCloseTo(base.r, 5);
    expect(renderer.derelictMesh.userData.flickerActive).toBeFalsy();
  });
});

describe('munitions derelict destruction explosion', () => {
  it('derelict_destroyed rendered for 5 frames creates exactly one explosion keyed derelict:<id>', () => {
    const { renderer } = makeRenderer();
    const ev = { type: 'derelict_destroyed', derelictId: 'munitions_1', pos: POS, radius: 300, cause: 'railgun', killerId: 'alpha' };
    const snap = snapshotWith(derelictRecord({ hp: 0, destroyed: true }), [ev]);
    for (let i = 0; i < 5; i++) renderer.render(snap, { dt: 0.016 });

    const matches = renderer.explosions3D.filter(e => e.id === 'derelict:munitions_1');
    expect(matches.length).toBe(1);
  });

  it('uses the scale option: derelict explosion is 0.6x the default corvette explosion', () => {
    const { renderer } = makeRenderer();
    renderer.triggerShipExplosion3D('ref_corvette', POS, 'rocinante', 'alpha');
    renderer.triggerShipExplosion3D('derelict:ref', POS, 'rocinante', 'alpha', { scale: 0.6, color: 0xf59e0b });
    for (const exp of renderer.explosions3D) {
      exp.life += 0.016;
      renderer.updateExplosion3D(exp, 0.016);
    }
    const ref = renderer.explosions3D.find(e => e.id === 'ref_corvette');
    const der = renderer.explosions3D.find(e => e.id === 'derelict:ref');
    expect(der.scale).toBeCloseTo(ref.scale * 0.6, 5);
    expect(der.core.scale.x).toBeCloseTo(ref.core.scale.x * 0.6, 3);
    expect(der.fireball.scale.x).toBeLessThan(ref.fireball.scale.x);
  });

  it('default ship explosion calls without options are unchanged (no tint, base corvette scale)', () => {
    const { renderer } = makeRenderer();
    renderer.triggerShipExplosion3D('alpha', POS, 'rocinante', 'alpha');
    const exp = renderer.explosions3D.find(e => e.id === 'alpha');
    expect(exp.scale).toBeCloseTo(0.75, 5);
    expect(exp.tint).toBeNull();
  });

  it('is idempotent by key: re-triggering the same derelict key does not add a second explosion', () => {
    const { renderer } = makeRenderer();
    renderer.triggerShipExplosion3D('derelict:x', POS, 'rocinante', 'alpha', { scale: 0.6, color: 0xf59e0b });
    renderer.triggerShipExplosion3D('derelict:x', POS, 'rocinante', 'alpha', { scale: 0.6, color: 0xf59e0b });
    expect(renderer.explosions3D.filter(e => e.id === 'derelict:x').length).toBe(1);
  });

  it('does not collide with ship explosion bookkeeping (ship id alpha still triggers after derelict)', () => {
    const { renderer } = makeRenderer();
    renderer.triggerShipExplosion3D('derelict:munitions_1', POS, 'rocinante', 'alpha', { scale: 0.6, color: 0xf59e0b });
    renderer.triggerShipExplosion3D('alpha', POS, 'nebulon_b', 'alpha');
    expect(renderer.explosions3D.some(e => e.id === 'alpha')).toBe(true);
    expect(renderer.explodedShips.has('derelict:munitions_1')).toBe(true);
  });
});

describe('derelict hit sparks and camera trauma', () => {
  it('derelict_hit spawns amber sparks without throwing', () => {
    const { renderer } = makeRenderer();
    const before = renderer.particles3D.length;
    const ev = { type: 'derelict_hit', derelictId: 'munitions_1', pos: POS, hp: 200, maxHp: 300, sourceId: 'alpha', weapon: 'railgun' };
    expect(() => renderer.render(snapshotWith(derelictRecord({ hp: 200 }), [ev]), { dt: 0.016 })).not.toThrow();
    expect(renderer.particles3D.length).toBeGreaterThan(before);
  });

  it('derelict_destroyed adds camera shake trauma (BSG replay camera trauma map)', () => {
    // One ship so the camera skips the zero-ships fallback and reaches the trauma map.
    const ships = { alpha: { pos: { x: -900, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, hullHp: 500, angle: 0 } };
    const withShip = (events) => ({ ...snapshotWith(derelictRecord({ hp: 0, destroyed: true }), events), ships });

    const quiet = makeRenderer().renderer;
    quiet.updateBsgReplayCamera3D(withShip([]), 0.016);
    const quietShake = quiet.bsgReplayCam.shakeIntensity;

    const hit = makeRenderer().renderer;
    const ev = { type: 'derelict_destroyed', derelictId: 'munitions_1', pos: POS, radius: 300 };
    hit.updateBsgReplayCamera3D(withShip([ev]), 0.016);
    expect(hit.bsgReplayCam.shakeIntensity).toBeGreaterThan(quietShake + 0.2);
  });
});

describe('derelict 2D fallback and minimap', () => {
  it('renderFallback2D does not draw a destroyed derelict but does draw a live one', () => {
    const { renderer } = makeRenderer({ withCtx: true });
    const spy = vi.spyOn(renderer, 'drawMunitionsDerelict');

    const destroyed = snapshotWith(derelictRecord({ hp: 0, destroyed: true }));
    expect(() => renderer.renderFallback2D(destroyed, {}, { x: 0, y: 0, z: 0 }, 1, 0.016, 'spectator', null)).not.toThrow();
    expect(spy).not.toHaveBeenCalled();

    const live = snapshotWith(derelictRecord());
    renderer.renderFallback2D(live, {}, { x: 0, y: 0, z: 0 }, 1, 0.016, 'spectator', null);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('renderArenaMiniMap does not draw the destroyed derelict dot', () => {
    const countDerelictDots = (destroyed) => {
      const record = { arcs: [] };
      const ctx = makeCtx(record);
      const canvas = { width: 160, height: 160, getContext: () => ctx };
      const snap = snapshotWith(derelictRecord({ destroyed }));
      expect(() => SpaceRenderer.renderArenaMiniMap(canvas, snap, 'alpha')).not.toThrow();
      return record.arcs.filter(a => a[2] === 2.5).length;
    };
    const live = countDerelictDots(false);
    const dead = countDerelictDots(true);
    expect(live).toBe(dead + 1);
  });
});
