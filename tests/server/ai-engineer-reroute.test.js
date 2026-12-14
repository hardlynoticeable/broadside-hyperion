/**
 * AIEngineer improve-only conduit rerouting: never reverts player reroutes to DEFAULT_GRID_LAYOUT.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import {
  AIEngineer,
  AI_ENGINEER_REROUTE_INTERVAL_SEC,
  AI_ENGINEER_REROUTE_URGENT_SEC,
} from '../../src/server/ai-crew.js';
import { DEFAULT_GRID_LAYOUT, parseLayoutCell, GRID_ROWS, GRID_COLS } from '../../src/systems/conduit-grid.js';
import { evaluateGridRouting, findBestRerouteMove } from '../../src/systems/grid-routing.js';

const DT = 1 / 60;
const ROTATABLE = new Set(['straight', 'elbow', 't_split']);

function orientations(grid) {
  return grid.tiles.map(row => row.map(t => `${t.type}:${t.orientation}:${t.status}`));
}

function applyMove(grid, move) {
  for (const m of move.moves) grid.tiles[m.row][m.col].orientation = m.orientation;
}

function countDiffFromDefault(grid) {
  let diff = 0;
  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      const t = grid.tiles[r][c];
      const p = parseLayoutCell(DEFAULT_GRID_LAYOUT[r][c]);
      if (t.status === 'nominal' && ROTATABLE.has(t.type) && t.orientation !== p.orientation) diff++;
    }
  }
  return diff;
}

function freshRoom(seed) {
  const room = new GameRoom({ id: `ai_reroute_${seed}`, seed, aiEnabled: false });
  room.startMatch(seed);
  return room;
}

describe('AIEngineer improve-only rerouting', () => {
  let room;
  let ship;
  let enemy;

  beforeEach(() => {
    room = freshRoom(1234);
    ship = room.ships.alpha;
    enemy = room.ships.omega;
  });

  it('leaves a healthy default grid untouched even though a higher-scoring layout exists', () => {
    const grid = ship.grid;
    expect(findBestRerouteMove(grid)).not.toBeNull(); // default layout is not a global optimum
    const before = orientations(grid);
    for (let i = 0; i < 300; i++) AIEngineer.update(ship, enemy, room, DT);
    expect(orientations(grid)).toEqual(before);
  });

  it('T4: preserves a player reroute around broken tiles (does not revert to default layout)', () => {
    const grid = ship.grid;
    for (const [r, c] of [[2, 6], [1, 6], [3, 10]]) grid.damageTile(r, c);
    const scoreBroken = evaluateGridRouting(grid).score;

    // Player reroute: climb to a local optimum
    let mv;
    let guard = 0;
    while ((mv = findBestRerouteMove(grid)) && guard++ < 50) applyMove(grid, mv);
    const scoreRerouted = evaluateGridRouting(grid).score;
    expect(scoreRerouted).toBeGreaterThan(scoreBroken);
    expect(countDiffFromDefault(grid)).toBeGreaterThan(0);

    ship.powerMap = grid.solvePowerFlow();
    const before = orientations(grid);
    const powerCount = ship.powerMap.powerConnectedCount;
    const coolantCount = ship.powerMap.coolantConnectedCount;

    for (let i = 0; i < 600; i++) {
      AIEngineer.update(ship, enemy, room, DT);
    }

    expect(orientations(grid)).toEqual(before);
    const after = grid.solvePowerFlow();
    expect(after.powerConnectedCount).toBe(powerCount);
    expect(after.coolantConnectedCount).toBe(coolantCount);
  });

  it('routes around battle damage on an untouched default layout (no player reroute)', () => {
    const grid = ship.grid;
    for (const [r, c] of [[2, 6], [1, 6], [3, 10]]) grid.damageTile(r, c);
    ship.powerMap = grid.solvePowerFlow();
    expect(countDiffFromDefault(grid)).toBe(0);
    const scoreBroken = evaluateGridRouting(grid).score;
    expect(findBestRerouteMove(grid)).not.toBeNull(); // precondition: an improving reroute exists

    for (let i = 0; i < 600; i++) AIEngineer.update(ship, enemy, room, DT);

    expect(evaluateGridRouting(grid).score).toBeGreaterThan(scoreBroken);
    expect(findBestRerouteMove(grid)).toBeNull(); // climbed to a local optimum within 10 s
  });

  it('T5: never lowers the routing score and never touches broken tiles', () => {
    const grid = ship.grid;
    for (const [r, c] of [[2, 6], [4, 10], [1, 12], [6, 5]]) grid.damageTile(r, c);
    // Deterministically scramble ~10 rotatable tiles
    let k = 0;
    for (let r = 0; r < GRID_ROWS && k < 10; r++) {
      for (let c = 0; c < GRID_COLS && k < 10; c++) {
        const t = grid.tiles[r][c];
        if (ROTATABLE.has(t.type) && t.status === 'nominal' && (r * 7 + c * 3) % 5 === 0) {
          t.orientation = (t.orientation + 1 + (k % 3)) % 4;
          k++;
        }
      }
    }
    ship.powerMap = grid.solvePowerFlow();

    const brokenBefore = [];
    grid.tiles.forEach((row, r) => row.forEach((t, c) => {
      if (t.status === 'broken') brokenBefore.push([r, c, t.orientation]);
    }));

    let prev = evaluateGridRouting(grid).score;
    const start = prev;
    for (let i = 0; i < 600; i++) {
      AIEngineer.update(ship, enemy, room, DT);
      const now = evaluateGridRouting(grid).score;
      expect(now).toBeGreaterThanOrEqual(prev);
      prev = now;
    }
    expect(prev).toBeGreaterThanOrEqual(start);
    for (const [r, c, o] of brokenBefore) {
      expect(grid.tiles[r][c].status).toBe('broken');
      expect(grid.tiles[r][c].orientation).toBe(o);
    }
  });

  it('T6: after a fruitless search the settled signature is cached and stays set', () => {
    const grid = ship.grid;
    for (const [r, c] of [[2, 6], [1, 6], [3, 10]]) grid.damageTile(r, c);
    let mv;
    let guard = 0;
    while ((mv = findBestRerouteMove(grid)) && guard++ < 50) applyMove(grid, mv);
    ship.powerMap = grid.solvePowerFlow();

    // Human-paced: boost changes use the shared action budget first (1 s each), so give it time to settle
    for (let i = 0; i < 60 * 6; i++) AIEngineer.update(ship, enemy, room, DT);
    const sig = ship.aiEngineerState.settledSignature;
    expect(typeof sig).toBe('string');
    for (let i = 0; i < 60; i++) {
      AIEngineer.update(ship, enemy, room, DT);
      expect(ship.aiEngineerState.settledSignature).toBe(sig);
    }

    // A new change to the grid invalidates the cache and lets the AI search again
    grid.damageTile(5, 5);
    for (let i = 0; i < 60; i++) AIEngineer.update(ship, enemy, room, DT);
    expect(ship.aiEngineerState.settledSignature).not.toBe(sig);
  });

  it('T7: acts at most once per cadence window and recovers the score after harmful rotations', () => {
    const grid = ship.grid;
    const baseline = evaluateGridRouting(grid).score;

    // Several harmful rotations on the default grid
    const targets = [[1, 4], [3, 5], [5, 8], [6, 3], [4, 11]];
    for (const [r, c] of targets) grid.rotateTile(r, c);
    ship.powerMap = grid.solvePowerFlow();
    const damaged = evaluateGridRouting(grid);
    expect(damaged.score).toBeLessThan(baseline);

    let moves = 0;
    let lastMoveTime = null;
    let time = 0;
    let before = orientations(grid);
    for (let i = 0; i < 60 * 12; i++) {
      AIEngineer.update(ship, enemy, room, DT);
      time += DT;
      const now = orientations(grid);
      const changed = now.some((row, r) => row.some((v, c) => v !== before[r][c]));
      if (changed) {
        moves++;
        if (lastMoveTime !== null) {
          const minGap = AI_ENGINEER_REROUTE_URGENT_SEC;
          expect(time - lastMoveTime).toBeGreaterThanOrEqual(minGap - 2 * DT);
        }
        lastMoveTime = time;
        before = now;
      }
    }
    expect(moves).toBeGreaterThan(0);
    expect(evaluateGridRouting(grid).score).toBeGreaterThanOrEqual(baseline);
  });

  it('T7: the first move happens on the first update and the next waits for the cooldown', () => {
    const grid = ship.grid;
    // Cooled reactor, but some harmful rotations so several moves are needed
    for (const [r, c] of [[1, 4], [3, 5], [5, 8], [6, 3]]) grid.rotateTile(r, c);
    ship.powerMap = grid.solvePowerFlow();
    expect(ship.powerMap.reactorCooled).toBe(true);
    const before = orientations(grid);

    // The first action slot goes to the boost set (one change per slot); the first reroute follows within a few slots
    let afterFirst = before;
    let ticks = 0;
    while (ticks++ < 60 * 6) {
      AIEngineer.update(ship, enemy, room, DT);
      afterFirst = orientations(grid);
      if (JSON.stringify(afterFirst) !== JSON.stringify(before)) break;
    }
    expect(afterFirst).not.toEqual(before);

    // Within the next ~0.4 s no further change
    for (let i = 0; i < 20; i++) AIEngineer.update(ship, enemy, room, DT);
    expect(orientations(grid)).toEqual(afterFirst);
    expect(AI_ENGINEER_REROUTE_INTERVAL_SEC).toBeGreaterThan(AI_ENGINEER_REROUTE_URGENT_SEC);
  });

  it('restores reactor cooling in one update when a rotated (2,4) and broken bypasses cut cooling', () => {
    const grid = ship.grid;
    grid.rotateTile(2, 4);
    for (const [r, c] of [[1, 3], [3, 3], [2, 2], [9, 3]]) grid.damageTile(r, c);
    ship.powerMap = grid.solvePowerFlow();
    expect(ship.powerMap.reactorCooled).toBe(false);

    AIEngineer.update(ship, enemy, room, DT);
    expect(ship.powerMap.reactorCooled).toBe(true);
  });
});
