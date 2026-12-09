import { describe, it, expect } from 'vitest';
import {
  ConduitGrid10x10,
  BASE_RESOURCE_POOL,
  CAPACITOR_SURGE_POOL,
  DREADNOUGHT_GRID_ROWS,
  DREADNOUGHT_GRID_COLS,
  DREADNOUGHT_BRIDGE_COL,
  DREADNOUGHT_BRIDGE_ROWS,
  DREADNOUGHT_GRID_LAYOUT,
  DREADNOUGHT_REACTOR_POSITIONS,
  DREADNOUGHT_COOLANT_POSITIONS,
  DREADNOUGHT_CAPACITOR_POSITIONS,
  DREADNOUGHT_EXTERNAL_SYSTEMS,
  DREADNOUGHT_BASE_RESOURCE_POOL,
  BATTLESTAR_EXTERNAL_SYSTEMS,
  BATTLESTAR_SUBSYSTEM_NODES,
  BATTLESTAR_BASE_RESOURCE_POOL,
  HULL_REACTOR_CAPS,
  EXTERNAL_SYSTEMS,
  getGridConfigForHull,
} from '../../src/systems/grid-10x10.js';
import { evaluateGridRouting, findBestRerouteMove } from '../../src/systems/grid-routing.js';
import { DroneManager } from '../../src/systems/drones.js';
import { HULL_CLASSES } from '../../src/physics/constants.js';
import { GameRoom } from '../../src/server/game-room.js';
import { AIEngineer } from '../../src/server/ai-crew.js';
import {
  EngineerController,
  BATTLESTAR_EXTERNAL_SYSTEMS as CLIENT_BATTLESTAR_EXTERNAL_SYSTEMS,
  DREADNOUGHT_CANVAS_WIDTH,
  DREADNOUGHT_CANVAS_HEIGHT,
} from '../../public/js/controls-engineer.js';

const DT = 1 / 60;

const EXPECTED_CELLS = {
  weapons_laser_port_fwd: { side: 'N', cells: [[0, 1], [0, 2]], short: 'LSR PF' },
  weapons_laser_fore: { side: 'N', cells: [[0, 7], [0, 8]], short: 'LSR FORE' },
  rcs_thrusters: { side: 'N', cells: [[0, 12], [0, 13]], short: 'RCS' },
  weapons_laser_stbd_fwd: { side: 'N', cells: [[0, 18], [0, 19]], short: 'LSR SF' },
  weapons_flak_port: { side: 'W', cells: [[2, 0], [3, 0]], short: 'FLAK PRT' },
  weapons_laser_port_aft: { side: 'W', cells: [[7, 0], [8, 0]], short: 'LSR PA' },
  weapons_flak_starboard: { side: 'E', cells: [[2, 20], [3, 20]], short: 'FLAK STB' },
  weapons_laser_stbd_aft: { side: 'E', cells: [[7, 20], [8, 20]], short: 'LSR SA' },
  weapons_torpedo: { side: 'S', cells: [[10, 1], [10, 2]], short: 'TORP' },
  hyperspace: { side: 'S', cells: [[10, 15], [10, 16]], short: 'HYPER' },
  main_drive: { side: 'S', cells: [[10, 18], [10, 19]], short: 'DRIVE' },
};

function expectParity(grid) {
  const pm = grid.solvePowerFlow();
  const ev = evaluateGridRouting(grid);
  expect(ev.reactorCooled).toBe(pm.reactorCooled);
  for (const k of BATTLESTAR_SUBSYSTEM_NODES) {
    expect(ev.powerSides[k]).toBe(pm.powerSides[k]);
    expect(ev.coolantSides[k]).toBe(pm.coolantSides[k]);
  }
  return pm;
}

describe('Battlestar Galactica Dual Joined 21x11 Power Conduit Matrix', () => {
  it('uses the dual 21x11 topology with 2 reactors, 2 coolant tanks, 2 capacitor slots and 3 col-10 bridges', () => {
    const cfg = getGridConfigForHull('battlestar');
    expect(cfg.isDualGrid).toBe(true);
    expect(cfg.rows).toBe(DREADNOUGHT_GRID_ROWS);
    expect(cfg.cols).toBe(DREADNOUGHT_GRID_COLS);
    expect(cfg.layout).toBe(DREADNOUGHT_GRID_LAYOUT);
    expect(cfg.externalSystems).toBe(BATTLESTAR_EXTERNAL_SYSTEMS);
    expect(cfg.baseResourcePool).toBe(8.8);

    const grid = new ConduitGrid10x10('battlestar', { engineer: 'capacitor_batteries' });
    expect(grid.isDualGrid).toBe(true);
    expect(grid.rows).toBe(11);
    expect(grid.cols).toBe(21);
    expect(grid.bridgeCol).toBe(DREADNOUGHT_BRIDGE_COL);
    expect(grid.bridgeRows).toEqual([...DREADNOUGHT_BRIDGE_ROWS]);
    expect(grid.reactorPositions).toEqual(DREADNOUGHT_REACTOR_POSITIONS.map(p => ({ ...p })));
    expect(grid.coolantPositions).toEqual(DREADNOUGHT_COOLANT_POSITIONS.map(p => ({ ...p })));
    for (const p of DREADNOUGHT_REACTOR_POSITIONS) expect(grid.getTile(p.row, p.col).type).toBe('reactor');
    for (const p of DREADNOUGHT_COOLANT_POSITIONS) expect(grid.getTile(p.row, p.col).type).toBe('coolant');
    for (const p of DREADNOUGHT_CAPACITOR_POSITIONS) expect(grid.getTile(p.row, p.col).type).toBe('capacitor');
    for (let r = 0; r < 11; r++) {
      const t = grid.getTile(r, 10);
      if (DREADNOUGHT_BRIDGE_ROWS.includes(r)) {
        expect(t.type).toBe('straight');
      } else {
        expect(t.type).toBe('void');
      }
    }

    const ser = grid.serialize();
    expect(ser.isDualGrid).toBe(true);
    expect(ser.hullClass).toBe('battlestar');
    expect(ser.externalSystems.map(s => s.key)).toEqual(BATTLESTAR_SUBSYSTEM_NODES);
  });

  it('places all 11 Galactica systems on Yamato perimeter slots, port systems on the port sub-grid and starboard on the starboard sub-grid', () => {
    expect(BATTLESTAR_EXTERNAL_SYSTEMS).toHaveLength(11);
    expect(BATTLESTAR_SUBSYSTEM_NODES.some(k => k.startsWith('shields_'))).toBe(false);
    expect(BATTLESTAR_SUBSYSTEM_NODES).not.toContain('weapons_railgun');

    const yamatoSlots = new Set(DREADNOUGHT_EXTERNAL_SYSTEMS.map(s => `${s.side}:${JSON.stringify(s.cells)}`));
    for (const sys of BATTLESTAR_EXTERNAL_SYSTEMS) {
      const exp = EXPECTED_CELLS[sys.key];
      expect(exp, sys.key).toBeDefined();
      expect(sys.side).toBe(exp.side);
      expect(sys.cells).toEqual(exp.cells);
      expect(sys.short).toBe(exp.short);
      expect(yamatoSlots.has(`${sys.side}:${JSON.stringify(sys.cells)}`)).toBe(true);

      const cols = sys.cells.map(([, c]) => c);
      if (sys.key.includes('port')) {
        expect(Math.max(...cols)).toBeLessThan(DREADNOUGHT_BRIDGE_COL);
      }
      if (sys.key.includes('stbd') || sys.key.includes('starboard')) {
        expect(Math.min(...cols)).toBeGreaterThan(DREADNOUGHT_BRIDGE_COL);
      }
    }

    // Client mirror matches the server definition exactly
    expect(CLIENT_BATTLESTAR_EXTERNAL_SYSTEMS).toEqual(BATTLESTAR_EXTERNAL_SYSTEMS);
  });

  it('Turn 0 supplies 70% power and 70% coolant (1 side) to all 11 systems and cools both reactors', () => {
    const grid = new ConduitGrid10x10('battlestar');
    const pm = grid.solvePowerFlow(HULL_CLASSES.battlestar.maxReactorPower, 0);
    expect(pm.reactorOnline).toBe(true);
    expect(pm.reactorCooled).toBe(true);
    expect(pm.onlineReactorCount).toBe(2);
    expect(pm.reactorCoolingStatus).toHaveLength(2);
    expect(pm.reactorCoolingStatus.every(r => r.online && r.cooled)).toBe(true);
    expect(pm.powerConnectedCount).toBe(11);
    expect(pm.coolantConnectedCount).toBe(11);
    for (const k of BATTLESTAR_SUBSYSTEM_NODES) {
      expect(pm.powerSides[k]).toBe(1);
      expect(pm.coolantSides[k]).toBe(1);
      expect(pm[k]).toBe(0.7);
      expect(pm.coolantMap[k]).toBe(0.7);
    }
    expect(Object.keys(pm.reactorPorts).sort()).toEqual(['3,16', '3,4']);
    expect(Object.keys(pm.coolantPorts).sort()).toEqual(['7,16', '7,4']);
  });

  it('keeps the 8.8 reactor pool (4.4 per online reactor) and halves it when one reactor is lost', () => {
    expect(BATTLESTAR_BASE_RESOURCE_POOL).toBe(8.8);
    expect(BATTLESTAR_BASE_RESOURCE_POOL).toBe(BASE_RESOURCE_POOL);
    expect(HULL_REACTOR_CAPS.battlestar).toBe(8.8);
    expect(HULL_CLASSES.battlestar.maxReactorPower).toBe(8.8);

    const grid = new ConduitGrid10x10('battlestar');
    expect(grid.defaultReactorCap).toBe(8.8);
    expect(grid.solvePowerFlow().reactorPoolCap).toBe(8.8);

    expect(grid.damageTile(3, 4)).toBe(true);
    const pmOne = grid.solvePowerFlow(HULL_CLASSES.battlestar.maxReactorPower, 0);
    expect(pmOne.reactorOnline).toBe(true);
    expect(pmOne.onlineReactorCount).toBe(1);
    expect(pmOne.reactorPoolCap).toBe(4.4);
    expect(pmOne.totalPower).toBeLessThanOrEqual(4.4 + 1e-9);
    expectParity(grid);

    expect(grid.damageTile(3, 16)).toBe(true);
    const pmNone = grid.solvePowerFlow(HULL_CLASSES.battlestar.maxReactorPower, 0);
    expect(pmNone.reactorOnline).toBe(false);
    expect(pmNone.totalPower).toBe(0);
  });

  it('capacitor discharge adds the +2.0 surge to the pool', () => {
    const grid = new ConduitGrid10x10('battlestar', { engineer: 'capacitor_batteries' });
    grid.solvePowerFlow();
    let discharged = false;
    for (const p of DREADNOUGHT_CAPACITOR_POSITIONS) {
      const t = grid.getTile(p.row, p.col);
      t.charge = t.maxCharge || 20;
      if (grid.dischargeCapacitor(p.row, p.col)) discharged = true;
    }
    expect(discharged).toBe(true);
    const pm = grid.solvePowerFlow();
    expect(pm.capacitorSurgingCount).toBeGreaterThanOrEqual(1);
    expect(pm.reactorPoolCap).toBeCloseTo(8.8 + pm.capacitorSurgingCount * CAPACITOR_SURGE_POOL, 9);
  });

  it('evaluateGridRouting matches solvePowerFlow on default, rotated and damaged battlestar grids', () => {
    const grid = new ConduitGrid10x10('battlestar');
    expectParity(grid);

    // Deterministic pseudo-random rotations and damage
    let seed = 12345;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    for (let round = 0; round < 40; round++) {
      const r = Math.floor(rnd() * grid.rows);
      const c = Math.floor(rnd() * grid.cols);
      if (rnd() < 0.2) grid.damageTile(r, c);
      else grid.rotateTile(r, c);
      expectParity(grid);
    }
  });

  it('keeps routing topology separate from the Yamato (distinct systems, same dimensions)', () => {
    const dn = new ConduitGrid10x10('dreadnought');
    const bs = new ConduitGrid10x10('battlestar');
    const dnEval = evaluateGridRouting(dn);
    const bsEval = evaluateGridRouting(bs);
    expect(Object.keys(dnEval.powerSides)).toContain('shields_fore');
    expect(Object.keys(dnEval.powerSides)).toHaveLength(16);
    expect(Object.keys(bsEval.powerSides).sort()).toEqual([...BATTLESTAR_SUBSYSTEM_NODES].sort());
    // Re-evaluating the Yamato afterwards still uses Yamato topology
    expect(Object.keys(evaluateGridRouting(dn).powerSides)).toHaveLength(16);
  });

  it('improve-only rerouting restores cooling on a damaged battlestar grid', () => {
    const grid = new ConduitGrid10x10('battlestar');
    grid.damageTile(2, 4);
    grid.damageTile(3, 3);
    grid.damageTile(3, 5);
    grid.rotateTile(4, 4);
    expect(grid.solvePowerFlow().reactorCooled).toBe(false);

    for (let step = 0; step < 10; step++) {
      const move = findBestRerouteMove(grid);
      if (!move) break;
      for (const m of move.moves) grid.tiles[m.row][m.col].orientation = m.orientation;
    }
    expect(grid.solvePowerFlow().reactorCooled).toBe(true);
  });

  it('AIEngineer reroutes a damaged battlestar grid in a live room', () => {
    const room = new GameRoom({ id: 'bs_dual_grid', seed: 4242, aiEnabled: false });
    room.configureDrydock('alpha', { hullClass: 'battlestar' });
    room.configureDrydock('omega', { hullClass: 'frigate' });
    room.startMatch(4242);
    room.state = 'playing';
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    expect(alpha.grid.isDualGrid).toBe(true);
    expect(alpha.grid.hullClass).toBe('battlestar');

    alpha.grid.damageTile(2, 4);
    alpha.grid.damageTile(3, 3);
    alpha.grid.damageTile(3, 5);
    alpha.grid.rotateTile(4, 4);
    alpha.powerMap = alpha.grid.solvePowerFlow(alpha.hull?.maxReactorPower || alpha.grid.defaultReactorCap, 0);
    expect(alpha.powerMap.reactorCooled).toBe(false);

    for (let i = 0; i < 60 * 8; i++) {
      AIEngineer.update(alpha, omega, room, DT);
    }
    const pm = alpha.grid.solvePowerFlow(alpha.hull?.maxReactorPower || alpha.grid.defaultReactorCap, 0);
    expect(pm.reactorCooled).toBe(true);
  });

  it('assigns drones to all 11 Galactica systems at their dual-grid anchors', () => {
    const grid = new ConduitGrid10x10('battlestar');
    for (const sys of BATTLESTAR_EXTERNAL_SYSTEMS) {
      const dm = new DroneManager('standard_drones', { homePos: { row: 5, col: 10, x: 5, y: 10 } });
      expect(dm.assignToSubsystem(1, sys.key, grid), sys.key).toBe(true);
      expect(dm.drones[0].targetPos).toEqual({
        row: sys.droneAnchor.row,
        col: sys.droneAnchor.col,
        x: sys.droneAnchor.row,
        y: sys.droneAnchor.col,
      });
    }
    const dm = new DroneManager('standard_drones');
    expect(dm.assignToSubsystem(1, 'shields_fore', grid)).toBe(false);
    expect(dm.assignToSubsystem(1, 'weapons_railgun', grid)).toBe(false);
  });

  it('engineer console switches to the 1480x820 dual-grid canvas with the Galactica systems', () => {
    const eng = new EngineerController({ sendFn: () => {}, isActive: false });
    const wire = new ConduitGrid10x10('battlestar').serialize();
    expect(eng._syncGridGeometry(wire)).toBe(true);
    expect(eng.isDualGrid).toBe(true);
    expect(eng.canvasWidth).toBe(DREADNOUGHT_CANVAS_WIDTH);
    expect(eng.canvasHeight).toBe(DREADNOUGHT_CANVAS_HEIGHT);
    expect(eng.canvasWidth).toBe(1480);
    expect(eng.canvasHeight).toBe(820);
    expect(eng.gridRows).toBe(11);
    expect(eng.gridCols).toBe(21);
    expect(eng.externalSystems.map(s => s.key)).toEqual(BATTLESTAR_SUBSYSTEM_NODES);

    // Without an externalSystems list the battlestar fallback still wins over the Yamato list
    const eng2 = new EngineerController({ sendFn: () => {}, isActive: false });
    eng2._syncGridGeometry({ rows: 11, cols: 21, isDualGrid: true, hullClass: 'battlestar' });
    expect(eng2.externalSystems.map(s => s.key)).toEqual(BATTLESTAR_SUBSYSTEM_NODES);

    // Switching to the Yamato rebuilds geometry with its own 16 systems
    expect(eng._syncGridGeometry(new ConduitGrid10x10('dreadnought').serialize())).toBe(true);
    expect(eng.externalSystems.map(s => s.key)).toEqual(DREADNOUGHT_EXTERNAL_SYSTEMS.map(s => s.key));
  });

  it('leaves the Yamato, frigate and corvette grids unchanged', () => {
    const dn = new ConduitGrid10x10('dreadnought');
    expect(dn.externalSystems).toBe(DREADNOUGHT_EXTERNAL_SYSTEMS);
    expect(dn.defaultReactorCap).toBe(DREADNOUGHT_BASE_RESOURCE_POOL);
    expect(dn.defaultReactorCap).toBe(12.8);

    for (const hull of ['frigate', 'corvette']) {
      const g = new ConduitGrid10x10(hull);
      expect(g.isDualGrid).toBe(false);
      expect(g.rows).toBe(10);
      expect(g.cols).toBe(14);
      expect(g.externalSystems).toBe(EXTERNAL_SYSTEMS);
      expect(g.defaultReactorCap).toBe(8.8);
    }
  });
});
