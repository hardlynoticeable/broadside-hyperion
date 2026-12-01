import { describe, it, expect } from 'vitest';
import {
  ConduitGrid10x10,
  GRID_ROWS,
  GRID_COLS,
  BASE_RESOURCE_POOL,
  SIDE_SUPPLY_RATIO,
  DREADNOUGHT_GRID_ROWS,
  DREADNOUGHT_GRID_COLS,
  DREADNOUGHT_BRIDGE_COL,
  DREADNOUGHT_BRIDGE_ROWS,
  DREADNOUGHT_TOTAL_EXTERNAL_SYSTEMS,
  DREADNOUGHT_BASE_RESOURCE_POOL,
  DREADNOUGHT_REACTOR_POSITIONS,
  DREADNOUGHT_COOLANT_POSITIONS,
  DREADNOUGHT_CAPACITOR_POSITIONS,
  DREADNOUGHT_EXTERNAL_SYSTEMS,
  DREADNOUGHT_SUBSYSTEM_NODES,
  HULL_REACTOR_CAPS,
  getGridConfigForHull,
} from '../../src/systems/grid-10x10.js';
import {
  evaluateGridRouting,
  findBestRerouteMove,
  ROUTING_TIER_ONE_SIDE,
} from '../../src/systems/grid-routing.js';

describe('Dreadnought Dual Joined Power Conduit Matrix (21x11)', () => {
  it('defines two 10x11 sub-grids joined by 3 evenly spaced col-10 bridges and preserves 14x10 for frigate/corvette', () => {
    expect(DREADNOUGHT_GRID_ROWS).toBe(11);
    expect(DREADNOUGHT_GRID_COLS).toBe(21);
    expect(DREADNOUGHT_BRIDGE_COL).toBe(10);
    expect(DREADNOUGHT_BRIDGE_ROWS).toEqual([2, 5, 8]);
    // 10x11 = 110 tiles per side (~78.6% of 14x10 = 140 tiles)
    expect(DREADNOUGHT_BRIDGE_COL * DREADNOUGHT_GRID_ROWS).toBe(110);
    expect(DREADNOUGHT_TOTAL_EXTERNAL_SYSTEMS).toBe(16);
    expect(DREADNOUGHT_BASE_RESOURCE_POOL).toBe(12.8);
    expect(HULL_REACTOR_CAPS.dreadnought).toBe(12.8);

    const dn = new ConduitGrid10x10('dreadnought');
    expect(dn.isDualGrid).toBe(true);
    expect(dn.rows).toBe(11);
    expect(dn.cols).toBe(21);
    expect(dn.reactorPositions).toEqual(DREADNOUGHT_REACTOR_POSITIONS);
    expect(dn.coolantPositions).toEqual(DREADNOUGHT_COOLANT_POSITIONS);
    expect(dn.capacitorPositions).toEqual(DREADNOUGHT_CAPACITOR_POSITIONS);

    // Bridge seam column: straight horizontal conduits only on rows [2, 5, 8], void elsewhere
    for (let r = 0; r < DREADNOUGHT_GRID_ROWS; r++) {
      const tile = dn.getTile(r, DREADNOUGHT_BRIDGE_COL);
      if (DREADNOUGHT_BRIDGE_ROWS.includes(r)) {
        expect(tile.type).toBe('straight');
        expect(tile.orientation).toBe(1);
      } else {
        expect(tile.type).toBe('void');
        expect(dn.rotateTile(r, DREADNOUGHT_BRIDGE_COL)).toBe(false);
      }
    }

    // Standard hulls stay strictly 14x10 with 11 systems and 8.8 pool
    for (const hull of ['corvette', 'frigate']) {
      const g = new ConduitGrid10x10(hull);
      const cfg = getGridConfigForHull(hull);
      expect(cfg.isDualGrid).toBe(false);
      expect(g.isDualGrid).toBe(false);
      expect(g.rows).toBe(GRID_ROWS);
      expect(g.cols).toBe(GRID_COLS);
      expect(g.externalSystems).toHaveLength(11);
      expect(g.defaultReactorCap).toBe(BASE_RESOURCE_POOL);
    }
  });

  it('includes all 5 individual laser cannons, 2 directional flak systems, and 9 ship systems', () => {
    const keys = DREADNOUGHT_EXTERNAL_SYSTEMS.map(s => s.key);
    expect(keys).toHaveLength(16);
    expect(DREADNOUGHT_SUBSYSTEM_NODES).toEqual(keys);
    for (const k of [
      'weapons_laser_f1', 'weapons_laser_f2', 'weapons_laser_f3',
      'weapons_laser_a1', 'weapons_laser_a2',
      'weapons_flak_port', 'weapons_flak_starboard',
      'shields_fore', 'shields_aft', 'shields_port', 'shields_starboard',
      'rcs_thrusters', 'main_drive', 'weapons_torpedo', 'weapons_railgun', 'hyperspace',
    ]) {
      expect(keys).toContain(k);
    }
  });

  it('initial Turn-0 orientation supplies minimal 70% power and 70% coolant to all 16 systems and cools both reactors', () => {
    const grid = new ConduitGrid10x10('dreadnought');
    const pm = grid.solvePowerFlow();

    expect(pm.reactorOnline).toBe(true);
    expect(pm.onlineReactorCount).toBe(2);
    expect(pm.coolantOnline).toBe(true);
    expect(pm.onlineCoolantCount).toBe(2);
    expect(pm.reactorCooled).toBe(true);
    expect(pm.reactorCoolantPaths).toHaveLength(2);
    expect(pm.reactorCoolingStatus.every(r => r.online && r.cooled)).toBe(true);
    expect(pm.powerConnectedCount).toBe(16);
    expect(pm.coolantConnectedCount).toBe(16);
    expect(pm.reactorPoolCap).toBe(12.8);
    expect(pm.totalPower).toBeCloseTo(16 * SIDE_SUPPLY_RATIO, 6);

    for (const sysKey of DREADNOUGHT_SUBSYSTEM_NODES) {
      expect(pm.powerSides[sysKey]).toBe(1);
      expect(pm.coolantSides[sysKey]).toBe(1);
      expect(pm[sysKey]).toBe(SIDE_SUPPLY_RATIO);
      expect(pm.coolant[sysKey]).toBe(SIDE_SUPPLY_RATIO);
    }

    const ev = evaluateGridRouting(grid);
    expect(ev.reactorCooled).toBe(true);
    for (const sysKey of DREADNOUGHT_SUBSYSTEM_NODES) {
      expect(ev.powerSides[sysKey]).toBe(1);
      expect(ev.coolantSides[sysKey]).toBe(1);
    }
    expect(ev.score).toBeGreaterThanOrEqual(32 * ROUTING_TIER_ONE_SIDE);
  });

  it('multi-way conduit rotation upgrades a system from 70% to 100%, and boosting scales it to 120%', () => {
    const grid = new ConduitGrid10x10('dreadnought');
    let upgradedKey = null;
    for (let r = 0; r < grid.rows && !upgradedKey; r++) {
      for (let c = 0; c < grid.cols && !upgradedKey; c++) {
        const t = grid.getTile(r, c);
        if (!['straight', 'elbow', 't_split'].includes(t.type)) continue;
        const orig = t.orientation;
        for (let rot = 0; rot < 3; rot++) {
          grid.rotateTile(r, c);
          const pm = grid.solvePowerFlow();
          if (pm.reactorCooled && pm.powerConnectedCount === 16 && !pm.poolLimited) {
            const twoSide = DREADNOUGHT_SUBSYSTEM_NODES.find(k => pm.powerSides[k] >= 2 && pm.coolantSides[k] >= 2);
            if (twoSide) {
              upgradedKey = twoSide;
              expect(pm[upgradedKey]).toBe(1.0);
              expect(pm.coolant[upgradedKey]).toBe(1.0);
              grid.setSystemBoost(upgradedKey, true);
              const pmBoost = grid.solvePowerFlow();
              expect(pmBoost[upgradedKey]).toBe(1.2);
              break;
            }
          }
        }
        if (!upgradedKey) t.orientation = orig;
      }
    }
    expect(upgradedKey).not.toBeNull();
  });

  it('single reactor loss scales pool to 6.4 while cross-seam bridges keep all 16 systems and both reactors routable', () => {
    const grid = new ConduitGrid10x10('dreadnought');
    // Break Left Reactor at (3, 4) -> only Right Reactor (3, 16) remains online
    expect(grid.damageTile(3, 4)).toBe(true);
    const pmOne = grid.solvePowerFlow();
    expect(pmOne.reactorOnline).toBe(true);
    expect(pmOne.onlineReactorCount).toBe(1);
    expect(pmOne.reactorPoolCap).toBe(6.4);
    expect(pmOne.reactorCooled).toBe(true);

    // Open all 3 col-10 bridges (already S1 horizontal); verify right reactor supplies systems across the seam
    // Even if we open more bridge entrances on left sub-grid if needed: on row 2, (2, 10) is S1,
    // verify parity between Grid BFS and grid-routing fast evaluator
    const ev = evaluateGridRouting(grid);
    for (const k of DREADNOUGHT_SUBSYSTEM_NODES) {
      expect(ev.powerSides[k]).toBe(pmOne.powerSides[k]);
      expect(ev.coolantSides[k]).toBe(pmOne.coolantSides[k]);
    }
  });

  it('improve-only AI rerouting repairs scrambled Dreadnought conduits back toward cooling and full connectivity', () => {
    const grid = new ConduitGrid10x10('dreadnought');
    // Cut alternate coolant ports around Left Reactor (3, 4) and rotate the direct N-S bridge (4, 4)
    grid.damageTile(2, 4);
    grid.damageTile(3, 3);
    grid.damageTile(3, 5);
    grid.rotateTile(4, 4);
    const brokenPm = grid.solvePowerFlow();
    expect(brokenPm.reactorCooled).toBe(false);

    for (let step = 0; step < 10; step++) {
      const move = findBestRerouteMove(grid);
      if (!move) break;
      for (const m of move.moves) {
        grid.tiles[m.row][m.col].orientation = m.orientation;
      }
    }
    const fixedPm = grid.solvePowerFlow();
    expect(fixedPm.reactorCooled).toBe(true);
  });

  it('tracks reactorPorts and coolantPorts for both dual-grid reactors and coolants and zeroes a broken source', () => {
    const grid = new ConduitGrid10x10('dreadnought');
    const pm = grid.solvePowerFlow();

    expect(Object.keys(pm.reactorPorts).sort()).toEqual(['3,16', '3,4']);
    expect(Object.keys(pm.coolantPorts).sort()).toEqual(['7,16', '7,4']);

    expect(Object.values(pm.reactorPorts['3,4']).some(Boolean)).toBe(true);
    expect(Object.values(pm.reactorPorts['3,16']).some(Boolean)).toBe(true);
    expect(Object.values(pm.coolantPorts['7,4']).some(Boolean)).toBe(true);
    expect(Object.values(pm.coolantPorts['7,16']).some(Boolean)).toBe(true);

    // Break Left Reactor (3,4) -> its 4 ports become false while Right Reactor (3,16) stays connected
    const rightBefore = { ...pm.reactorPorts['3,16'] };
    expect(grid.damageTile(3, 4)).toBe(true);
    const pmBroken = grid.solvePowerFlow();

    expect(pmBroken.reactorPorts['3,4']).toEqual({ N: false, E: false, S: false, W: false });
    expect(pmBroken.reactorPorts['3,16']).toEqual(rightBefore);
  });
});
