import { describe, it, expect } from 'vitest';
import { applyReplayFrameToSector, applyAsteroidMotion } from '../../public/js/replay-sector.js';
import { SpaceRenderer } from '../../public/js/renderer.js';

function liveSector() {
  return {
    time: 50,
    arenaRadius: 5250,
    asteroids: [
      { id: 'a1', pos: { x: 0, y: 0, z: 0 }, radius: 100, destroyed: true },
      { id: 'a2', pos: { x: 500, y: 0, z: 0 }, radius: 80, destroyed: false },
    ],
    asteroidFragments: [{ id: 'live_f', pos: { x: 1, y: 1, z: 1 } }],
    dynamicDebrisChunks: [{ id: 'dyn_live', kind: 'rock', pos: { x: 9, y: 9, z: 9 }, radius: 5 }],
    debrisChunks: [
      { id: 'static_1', pos: { x: 2, y: 2, z: 2 }, radius: 6 },
    ],
    munitionsDerelict: { id: 'd', pos: { x: 3, y: 3, z: 0 }, hp: 0, maxHp: 300, destroyed: true, radius: 35 },
    ionNebulae: [{ id: 'n1', radius: 700, surgeTimer: 9, surgeInterval: 14, surgeWarningSec: 3.5, surgeCount: 4 }],
  };
}

function frame() {
  return {
    sectorTime: 12.5,
    destroyedAsteroidIds: ['a2'],
    asteroidFragments: [{ id: 'rf_f', shapeSeed: 7, parentRadius: 100, cellIndex: 0, pos: { x: 5, y: 5, z: 5 }, radius: 40, spinAxis: { x: 0, y: 0, z: 1 }, spinRate: 1, breakTime: 1, age: 0.2 }],
    debris: [{ id: 'rf_d', kind: 'rock', pos: { x: 7, y: 7, z: 7 }, radius: 8, angle: 0, ttl: 20, maxTtl: 30 }],
    derelict: { pos: { x: 4, y: 4, z: 0 }, hp: 120, maxHp: 300, destroyed: false },
    nebulae: [{ id: 'n1', surgeTimer: 1, surgeInterval: 14, surgeWarningSec: 3.5, surgeCount: 1 }],
  };
}

describe('applyReplayFrameToSector', () => {
  it('non-sticky mode follows the frame exactly (a1 revived, a2 destroyed)', () => {
    const out = applyReplayFrameToSector(liveSector(), frame(), { stickyDestroyed: false });
    expect(out.asteroids.find(a => a.id === 'a1').destroyed).toBe(false);
    expect(out.asteroids.find(a => a.id === 'a2').destroyed).toBe(true);
  });

  it('sticky mode never revives a destroyed asteroid', () => {
    const out = applyReplayFrameToSector(liveSector(), frame(), { stickyDestroyed: true });
    expect(out.asteroids.find(a => a.id === 'a1').destroyed).toBe(true);
    expect(out.asteroids.find(a => a.id === 'a2').destroyed).toBe(true);
  });

  it('replaces fragments, debris, derelict, nebula timers and time', () => {
    const out = applyReplayFrameToSector(liveSector(), frame());
    expect(out.asteroidFragments.map(f => f.id)).toEqual(['rf_f']);
    expect(out.dynamicDebrisChunks.map(c => c.id)).toEqual(['rf_d']);
    expect(out.debrisChunks.map(c => c.id)).toEqual(['static_1']);
    expect(out.munitionsDerelict).toMatchObject({ hp: 120, destroyed: false, radius: 35, id: 'd' });
    expect(out.ionNebulae[0]).toMatchObject({ surgeTimer: 1, surgeCount: 1, radius: 700 });
    expect(out.time).toBe(12.5);
    expect(out.arenaRadius).toBe(5250);
  });

  it('does not mutate its inputs', () => {
    const sector = liveSector();
    const rf = frame();
    const s0 = JSON.stringify(sector);
    const r0 = JSON.stringify(rf);
    const out = applyReplayFrameToSector(sector, rf);
    expect(out).not.toBe(sector);
    expect(JSON.stringify(sector)).toBe(s0);
    expect(JSON.stringify(rf)).toBe(r0);
  });

  it('older frames without the new fields leave live values alone', () => {
    const sector = liveSector();
    const out = applyReplayFrameToSector(sector, { destroyedAsteroidIds: [] });
    expect(out.asteroidFragments).toBe(sector.asteroidFragments);
    expect(out.dynamicDebrisChunks).toBe(sector.dynamicDebrisChunks);
    expect(out.debrisChunks).toBe(sector.debrisChunks);
    expect(out.munitionsDerelict).toBe(sector.munitionsDerelict);
    expect(out.ionNebulae).toBe(sector.ionNebulae);
    expect(out.time).toBe(50);
  });

  it('returns input unchanged for missing sector or frame', () => {
    expect(applyReplayFrameToSector(null, frame())).toBeNull();
    const s = liveSector();
    expect(applyReplayFrameToSector(s, null)).toBe(s);
  });

  it('SpaceRenderer.render accepts the merged sector (fragments + debris) without throwing', () => {
    const renderer = new SpaceRenderer(null);
    const sector = applyReplayFrameToSector(liveSector(), frame());
    const snapshot = { state: 'gameover', tick: 1, events: [], ships: {}, projectiles: [], sector };
    expect(() => renderer.render(snapshot, { dt: 0.016 })).not.toThrow();
    expect(renderer.fragmentMeshes.size).toBe(1);
    expect(renderer.debrisMeshes.has('rf_d')).toBe(true);
  });
});

describe('applyReplayFrameToSector asteroidMotion', () => {
  function deepFreeze(o) {
    Object.values(o).forEach((v) => { if (v && typeof v === 'object') deepFreeze(v); });
    return Object.freeze(o);
  }
  function motionSector() {
    return {
      time: 1,
      asteroids: [
        {
          id: 'm1', pos: { x: 100, y: 0, z: 0 }, radius: 90,
          vertices: [{ x: 110, y: 0, z: 0 }, { x: 100, y: 10, z: 0 }, { x: 90, y: 0, z: 0 }],
        },
        { id: 'm2', pos: { x: -300, y: 50, z: 0 }, radius: 60, vertices: [{ x: -300, y: 60, z: 0 }] },
      ],
    };
  }

  it('overlays pos and spinQ by id and translates vertices by the pos delta', () => {
    const out = applyReplayFrameToSector(motionSector(), {
      asteroidMotion: [{ id: 'm1', pos: { x: 130, y: -5, z: 2 }, spinQ: { x: 0, y: 0, z: 0.7071, w: 0.7071 } }],
    });
    const m1 = out.asteroids.find((a) => a.id === 'm1');
    expect(m1.pos).toEqual({ x: 130, y: -5, z: 2 });
    expect(m1.spinQ).toEqual({ x: 0, y: 0, z: 0.7071, w: 0.7071 });
    expect(m1.vertices).toEqual([{ x: 140, y: -5, z: 2 }, { x: 130, y: 5, z: 2 }, { x: 120, y: -5, z: 2 }]);
    const m2 = out.asteroids.find((a) => a.id === 'm2');
    expect(m2.pos).toEqual({ x: -300, y: 50, z: 0 });
    expect(m2.spinQ).toBeUndefined();
  });

  it('does not mutate the input sector or frame', () => {
    const sector = deepFreeze(motionSector());
    const rf = deepFreeze({
      asteroidMotion: [{ id: 'm1', pos: { x: 130, y: -5, z: 2 }, spinQ: { x: 0, y: 0, z: 0, w: 1 } }],
    });
    const before = JSON.stringify(sector);
    const out = applyReplayFrameToSector(sector, rf);
    expect(JSON.stringify(sector)).toBe(before);
    expect(out).not.toBe(sector);
    expect(out.asteroids[0]).not.toBe(sector.asteroids[0]);
    expect(out.asteroids[1]).toBe(sector.asteroids[1]);
  });

  it('frames without asteroidMotion leave asteroids unchanged', () => {
    const sector = motionSector();
    const out = applyReplayFrameToSector(sector, { sectorTime: 3 });
    expect(out.asteroids).toBe(sector.asteroids);
    const out2 = applyReplayFrameToSector(sector, { asteroidMotion: [] });
    expect(out2.asteroids).toEqual(sector.asteroids);
    expect(out2.asteroids[0]).toBe(sector.asteroids[0]);
  });
});

describe('applyAsteroidMotion', () => {
  it('returns the same object when motion is missing or empty', () => {
    const sector = liveSector();
    expect(applyAsteroidMotion(sector)).toBe(sector);
    const empty = { ...sector, asteroidMotion: [] };
    expect(applyAsteroidMotion(empty)).toBe(empty);
  });

  it('copies moved asteroids, translates vertices and never mutates the input', () => {
    const sector = {
      asteroids: [{ id: 'm1', pos: { x: 100, y: 0, z: 0 }, vertices: [{ x: 101, y: 0, z: 0 }] }, { id: 'm2', pos: { x: 0, y: 0, z: 0 } }],
      asteroidMotion: [{ id: 'm1', pos: { x: 130, y: 0, z: 0 }, spinQ: { x: 0, y: 0, z: 0, w: 1 } }],
    };
    const out = applyAsteroidMotion(sector);
    expect(out).not.toBe(sector);
    expect(out.asteroids[0].pos.x).toBe(130);
    expect(out.asteroids[0].vertices[0].x).toBe(131);
    expect(out.asteroids[0].spinQ.w).toBe(1);
    expect(out.asteroids[1]).toBe(sector.asteroids[1]);
    expect(sector.asteroids[0].pos.x).toBe(100);
    expect(sector.asteroids[0].vertices[0].x).toBe(101);
  });
});

describe('live asteroid motion is not applied during replay (WI-8)', () => {
  it('main.js and spectator.js withLiveAsteroidMotion leave replay snapshots untouched', async () => {
    const fs = await import('node:fs');
    for (const f of ['public/js/main.js', 'public/js/spectator.js']) {
      const src = fs.readFileSync(f, 'utf8');
      const m = src.match(/withLiveAsteroidMotion\(snapshot\) \{[\s\S]*?\n  \}/);
      expect(m).toBeTruthy();
      expect(m[0]).toMatch(/replayActive && snapshot\.replayFrame\) return snapshot/);
    }
  });
});
