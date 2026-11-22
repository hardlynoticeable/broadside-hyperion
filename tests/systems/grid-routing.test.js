/**
 * Grid routing evaluator and improve-only reroute search (src/systems/grid-routing.js).
 */
import { describe, it, expect } from 'vitest';
import { ConduitGrid10x10, SUBSYSTEM_NODES, GRID_ROWS, GRID_COLS } from '../../src/systems/grid-10x10.js';
import {
  evaluateGridRouting,
  findBestRerouteMove,
  computeGridSignature,
  ROUTING_SCORE_COOLED,
  ROUTING_TIER_ONE_SIDE,
  ROUTING_TIER_TWO_PLUS,
} from '../../src/systems/grid-routing.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ROTATABLE = new Set(['straight', 'elbow', 't_split']);

function snapshotTiles(grid) {
  return JSON.stringify(grid.tiles);
}

function applyMove(grid, move) {
  for (const m of move.moves) grid.tiles[m.row][m.col].orientation = m.orientation;
}

function randomGrid(rand) {
  const grid = new ConduitGrid10x10('frigate');
  for (const row of grid.tiles) {
    for (const t of row) {
      if (ROTATABLE.has(t.type)) t.orientation = Math.floor(rand() * 4);
    }
  }
  const broken = Math.floor(rand() * 16);
  for (let i = 0; i < broken; i++) {
    grid.tiles[Math.floor(rand() * GRID_ROWS)][Math.floor(rand() * GRID_COLS)].status = 'broken';
  }
  const emp = Math.floor(rand() * 7);
  for (let i = 0; i < emp; i++) {
    grid.tiles[Math.floor(rand() * GRID_ROWS)][Math.floor(rand() * GRID_COLS)].empTimer = 5;
  }
  if (rand() < 0.1) grid.tiles[2][3].status = 'broken';
  if (rand() < 0.1) grid.tiles[2][10].empTimer = 3;
  if (rand() < 0.1) grid.tiles[2][10].status = 'broken';
  if (rand() < 0.1) grid.tiles[2][3].empTimer = 3;
  return grid;
}

describe('grid-routing: parity with solvePowerFlow (T1)', () => {
  it('matches reactorCooled and per-system side counts on 300 seeded random grids', () => {
    const rand = mulberry32(20261116);
    for (let n = 0; n < 300; n++) {
      const grid = randomGrid(rand);
      const fast = evaluateGridRouting(grid);
      const slow = grid.solvePowerFlow();
      expect(fast.reactorCooled).toBe(slow.reactorCooled);
      for (const key of SUBSYSTEM_NODES) {
        expect(fast.powerSides[key]).toBe(slow.powerSides[key]);
        expect(fast.coolantSides[key]).toBe(slow.coolantSides[key]);
      }
    }
  });

  it('scores the default grid as fully cooled with every system on 2+ sides or per tier rules', () => {
    const res = evaluateGridRouting(new ConduitGrid10x10('frigate'));
    expect(res.reactorCooled).toBe(true);
    let expected = ROUTING_SCORE_COOLED;
    for (const key of SUBSYSTEM_NODES) {
      for (const sides of [res.powerSides[key], res.coolantSides[key]]) {
        expected += sides === 0 ? 0 : sides === 1 ? ROUTING_TIER_ONE_SIDE : ROUTING_TIER_TWO_PLUS;
      }
    }
    expect(res.score).toBe(expected);
  });
});

describe('grid-routing: purity (T2)', () => {
  it('does not mutate the grid in evaluateGridRouting or findBestRerouteMove', () => {
    const rand = mulberry32(99);
    for (let n = 0; n < 20; n++) {
      const grid = randomGrid(rand);
      const before = snapshotTiles(grid);
      evaluateGridRouting(grid);
      findBestRerouteMove(grid);
      findBestRerouteMove(grid, { allowPairs: false });
      computeGridSignature(grid);
      expect(snapshotTiles(grid)).toBe(before);
    }
  });
});

describe('grid-routing: search correctness (T3)', () => {
  it('returns null or a strictly improving move on the default grid', () => {
    const grid = new ConduitGrid10x10('frigate');
    const move = findBestRerouteMove(grid);
    if (move) {
      expect(move.toScore).toBeGreaterThan(move.fromScore);
      applyMove(grid, move);
      expect(evaluateGridRouting(grid).score).toBe(move.toScore);
    } else {
      expect(move).toBeNull();
    }
  });

  it('restores reactor cooling when (2,4) is rotated and the bypasses are broken', () => {
    const grid = new ConduitGrid10x10('frigate');
    grid.rotateTile(2, 4);
    grid.damageTile(1, 3);
    grid.damageTile(3, 3);
    grid.damageTile(2, 2);
    const before = evaluateGridRouting(grid);
    // (9,3) west route may still cool the reactor; sever it too so the precondition is solid
    if (before.reactorCooled) grid.damageTile(9, 3);
    expect(evaluateGridRouting(grid).reactorCooled).toBe(false);

    const move = findBestRerouteMove(grid);
    expect(move).not.toBeNull();
    expect(move.toScore).toBeGreaterThan(move.fromScore);
    applyMove(grid, move);
    expect(evaluateGridRouting(grid).reactorCooled).toBe(true);
    expect(grid.solvePowerFlow().reactorCooled).toBe(true);
  });

  it('never moves broken, EMP, empty, reactor, coolant, capacitor or cross_bridge tiles', () => {
    const rand = mulberry32(4242);
    for (let n = 0; n < 40; n++) {
      const grid = new ConduitGrid10x10('frigate', { engineer: 'capacitor_batteries' });
      for (const row of grid.tiles) {
        for (const t of row) {
          if (ROTATABLE.has(t.type)) t.orientation = Math.floor(rand() * 4);
        }
      }
      for (let i = 0; i < 10; i++) {
        grid.tiles[Math.floor(rand() * GRID_ROWS)][Math.floor(rand() * GRID_COLS)].status = 'broken';
        grid.tiles[Math.floor(rand() * GRID_ROWS)][Math.floor(rand() * GRID_COLS)].empTimer = 4;
      }
      const move = findBestRerouteMove(grid);
      if (!move) continue;
      expect(move.moves.length).toBeLessThanOrEqual(2);
      for (const m of move.moves) {
        const t = grid.tiles[m.row][m.col];
        expect(ROTATABLE.has(t.type)).toBe(true);
        expect(t.status).toBe('nominal');
        expect(t.empTimer > 0).toBe(false);
        expect(m.orientation).not.toBe(t.orientation);
      }
    }
  });

  it('finds an adjacent pair when no single rotation improves (seeded scenario)', () => {
    const rand = mulberry32(2);
    const grid = new ConduitGrid10x10('frigate');
    for (const row of grid.tiles) {
      for (const t of row) {
        if (ROTATABLE.has(t.type) && rand() < 0.1) t.orientation = Math.floor(rand() * 4);
      }
    }
    for (let i = 0; i < 4; i++) {
      grid.tiles[Math.floor(rand() * GRID_ROWS)][Math.floor(rand() * GRID_COLS)].status = 'broken';
    }
    // Climb to a local optimum on single moves only
    let mv;
    let guard = 0;
    while ((mv = findBestRerouteMove(grid, { allowPairs: false })) && guard++ < 200) applyMove(grid, mv);

    expect(findBestRerouteMove(grid, { allowPairs: false })).toBeNull();
    const pair = findBestRerouteMove(grid, { allowPairs: true });
    expect(pair).not.toBeNull();
    expect(pair.moves).toHaveLength(2);
    const [a, b] = pair.moves;
    expect(Math.abs(a.row - b.row) + Math.abs(a.col - b.col)).toBe(1);
    expect(pair.toScore).toBeGreaterThan(pair.fromScore);
    applyMove(grid, pair);
    expect(evaluateGridRouting(grid).score).toBe(pair.toScore);
  });

  it('is deterministic for identical grids', () => {
    const g1 = randomGrid(mulberry32(5));
    const g2 = randomGrid(mulberry32(5));
    expect(findBestRerouteMove(g1)).toEqual(findBestRerouteMove(g2));
    expect(computeGridSignature(g1)).toBe(computeGridSignature(g2));
  });

  it('signature changes when orientation, status or EMP state changes', () => {
    const grid = new ConduitGrid10x10('frigate');
    const s0 = computeGridSignature(grid);
    grid.rotateTile(4, 2);
    const s1 = computeGridSignature(grid);
    expect(s1).not.toBe(s0);
    grid.damageTile(4, 2);
    const s2 = computeGridSignature(grid);
    expect(s2).not.toBe(s1);
    grid.tiles[5][5].empTimer = 3;
    expect(computeGridSignature(grid)).not.toBe(s2);
  });
});

describe('grid-routing: performance (T6)', () => {
  it('completes a full singles + pairs search (no improving move) within 50 ms', () => {
    // Heavily damaged grid, climbed to a local optimum so the full pair search runs
    const rand = mulberry32(31337);
    const grid = new ConduitGrid10x10('frigate');
    for (let i = 0; i < 30; i++) {
      grid.tiles[Math.floor(rand() * GRID_ROWS)][Math.floor(rand() * GRID_COLS)].status = 'broken';
    }
    let mv;
    let guard = 0;
    while ((mv = findBestRerouteMove(grid)) && guard++ < 200) applyMove(grid, mv);
    expect(findBestRerouteMove(grid)).toBeNull();

    const t0 = performance.now();
    const res = findBestRerouteMove(grid);
    const ms = performance.now() - t0;
    expect(res).toBeNull();
    console.log(`grid-routing worst-case fruitless full search: ${ms.toFixed(2)} ms`);
    expect(ms).toBeLessThan(50);
  });
});
