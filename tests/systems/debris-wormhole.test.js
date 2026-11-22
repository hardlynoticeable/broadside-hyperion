import { describe, it, expect } from 'vitest';
import {
  computeWormholeExitDir,
  findDebrisWormholeEntry,
  beginDebrisWormholeTransit,
  completeDebrisWormholeTransit,
  DEBRIS_WORMHOLE_MAX_TRANSITS,
  WORMHOLE_EXIT_DISTANCE,
  WORMHOLE_ESCAPE_MARGIN,
  WORMHOLE_TRANSIT_SEC,
} from '../../src/systems/wormhole.js';
import { calculateEscapeVelocity } from '../../src/physics/gravity.js';
import { updateAsteroidFragments } from '../../src/world/sector-generator.js';

const wells = () => [
  { id: 'a', pairId: 'b', pos: { x: 0, y: 0, z: 0 }, mass: 4e6, wormholeRadius: 40 },
  { id: 'b', pairId: 'a', pos: { x: 3000, y: 0, z: 0 }, mass: 4e6, wormholeRadius: 40 },
];
const len = v => Math.hypot(v.x, v.y, v.z);

describe('computeWormholeExitDir', () => {
  const A = { x: 0, y: 0, z: 0 };
  const B = { x: 3000, y: 0, z: 0 };
  it('uses the normalized velocity direction', () => {
    const d = computeWormholeExitDir({ x: 0, y: 10, z: 0 }, { x: 1, y: 0, z: 0 }, A, B);
    expect(d.x).toBeCloseTo(0); expect(d.y).toBeCloseTo(1);
  });
  it('falls back when nearly stationary', () => {
    const d = computeWormholeExitDir({ x: 0.2, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, A, B);
    expect(d).toEqual({ x: 0, y: 0, z: 1 });
  });
  it('pushes away from the entry well (anti-ping-pong)', () => {
    // entry well is in -X direction from exit well; heading -X must be deflected
    const d = computeWormholeExitDir({ x: -50, y: 5, z: 0 }, { x: 1, y: 0, z: 0 }, A, B);
    expect(len(d)).toBeCloseTo(1);
    expect(-d.x).toBeLessThanOrEqual(0.3 + 1e-9);
  });
});

describe('findDebrisWormholeEntry', () => {
  it('hits when the segment crosses the ring', () => {
    const r = findDebrisWormholeEntry({ x: 100, y: 10, z: 0 }, { x: -100, y: 0, z: 0 }, 1, wells());
    expect(r.entryWell.id).toBe('a');
    expect(r.exitWell.id).toBe('b');
  });
  it('misses outside the ring', () => {
    expect(findDebrisWormholeEntry({ x: 100, y: 60, z: 0 }, { x: -100, y: 0, z: 0 }, 1, wells())).toBeNull();
  });
  it('ignores unpaired wells', () => {
    const w = wells(); delete w[0].pairId;
    expect(findDebrisWormholeEntry({ x: 20, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 1, w)).toBeNull();
  });
  it('catches a fast chunk that would tunnel past in one step', () => {
    const r = findDebrisWormholeEntry({ x: 500, y: 0, z: 0 }, { x: -60000, y: 0, z: 0 }, 1 / 60, wells());
    expect(r).not.toBeNull();
  });
});

describe('begin/completeDebrisWormholeTransit', () => {
  it('holds then ejects at exitWell + dir*150 with 1.15x escape velocity', () => {
    const w = wells();
    const item = { id: 1, pos: { x: 30, y: 0, z: 0 }, vel: { x: 0, y: 40, z: 0 }, radius: 10 };
    const rec = beginDebrisWormholeTransit(item, 'fragment', w[0], w[1], 7);
    expect(rec.transitId).toBe(7);
    expect(rec.duration).toBe(WORMHOLE_TRANSIT_SEC);
    expect(item.vel).toEqual({ x: 0, y: 0, z: 0 });
    expect(DEBRIS_WORMHOLE_MAX_TRANSITS).toBe(64);
    const out = completeDebrisWormholeTransit(rec, w);
    expect(Math.hypot(item.pos.x - 3000, item.pos.y, item.pos.z)).toBeCloseTo(WORMHOLE_EXIT_DISTANCE);
    expect(out.speed).toBeCloseTo(calculateEscapeVelocity(rec.exitPos, w) * WORMHOLE_ESCAPE_MARGIN);
    expect(len(item.vel)).toBeCloseTo(out.speed);
    expect(item.wormholeEjected).toBe(true);
  });
  it('does not flag debris kind', () => {
    const w = wells();
    const item = { id: 2, pos: { x: 30, y: 0, z: 0 }, vel: { x: 0, y: 40, z: 0 }, radius: 5 };
    completeDebrisWormholeTransit(beginDebrisWormholeTransit(item, 'debris', w[0], w[1], 1), w);
    expect(item.wormholeEjected).toBeUndefined();
  });
});

describe('updateAsteroidFragments drift drag', () => {
  it('skips drag for wormholeEjected fragments only', () => {
    const mk = ej => ({ id: 1, pos: { x: 0, y: 0, z: 0 }, vel: { x: 100, y: 0, z: 0 }, radius: 10, age: 0, spinAxis: { x: 0, y: 0, z: 1 }, spinRate: 0.1, wormholeEjected: ej });
    const a = mk(true), b = mk(false);
    for (let i = 0; i < 60; i++) updateAsteroidFragments([a, b], 1 / 60, [], 5250);
    expect(a.vel.x).toBeCloseTo(100);
    expect(b.vel.x).toBeLessThan(95);
  });
});
