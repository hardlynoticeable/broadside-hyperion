import { describe, it, expect, beforeEach } from 'vitest';
import {
  ConduitGrid10x10,
  GRID_ROWS,
  GRID_COLS,
  TOTAL_EXTERNAL_SYSTEMS,
  BASELINE_SHARE_RATIO,
  SIDE_SUPPLY_RATIO,
  BASE_RESOURCE_POOL,
  CAPACITOR_SURGE_POOL,
  BOOST_TARGET_RATIO,
  NOMINAL_CAP_RATIO,
  REACTOR_MELTDOWN_SEC,
  HULL_REACTOR_CAPS,
  allocateResourcePool,
  allocateSideSupply,
  allocatePowerPool,
  cleanFloat,
  waterFillGroup,
  EXTERNAL_SYSTEMS,
  SUBSYSTEM_NODES,
  CONDUIT_TYPES,
  DEFAULT_GRID_LAYOUT,
  getTilePorts,
} from '../../src/systems/grid-10x10.js';

describe('ConduitGrid10x10 — Core Dual-Resource 14x10 Grid & Dynamic Redistribution', () => {
  let grid;

  beforeEach(() => {
    grid = new ConduitGrid10x10('frigate');
  });

  describe('1. Grid Dimensions & Tile Matrix (Strict 14x10 = 140 tiles)', () => {
    it('has exactly 10 rows and 14 columns', () => {
      expect(GRID_ROWS).toBe(10);
      expect(GRID_COLS).toBe(14);
      expect(grid.tiles.length).toBe(10);
      for (let r = 0; r < 10; r++) {
        expect(grid.tiles[r].length).toBe(14);
      }
    });

    it('all 140 tiles have valid initial properties', () => {
      let count = 0;
      for (let r = 0; r < 10; r++) {
        for (let c = 0; c < 14; c++) {
          const tile = grid.getTile(r, c);
          expect(tile).not.toBeNull();
          expect(tile.row).toBe(r);
          expect(tile.col).toBe(c);
          expect(tile.status).toBe('nominal');
          expect(tile.empTimer).toBe(0);
          expect(typeof tile.type).toBe('string');
          count++;
        }
      }
      expect(count).toBe(140);
    });

    it('returns null for out-of-bounds coordinates', () => {
      expect(grid.getTile(-1, 0)).toBeNull();
      expect(grid.getTile(0, 14)).toBeNull();
      expect(grid.getTile(10, 5)).toBeNull();
      expect(grid.setTile(-1, 0, {})).toBeNull();
    });

    it('defines exact 11 perimeter external systems around the border', () => {
      expect(TOTAL_EXTERNAL_SYSTEMS).toBe(11);
      expect(EXTERNAL_SYSTEMS.length).toBe(11);
      expect(SUBSYSTEM_NODES.length).toBe(11);

      const expectedKeys = [
        'weapons_flak',
        'shields_fore',
        'rcs_thrusters',
        'shields_aft',
        'main_drive',
        'weapons_torpedo',
        'shields_port',
        'weapons_laser',
        'hyperspace',
        'shields_starboard',
        'weapons_railgun',
      ];
      expect(SUBSYSTEM_NODES).not.toContain('sas_computer');
      for (const k of expectedKeys) {
        expect(SUBSYSTEM_NODES).toContain(k);
        const sys = EXTERNAL_SYSTEMS.find(s => s.key === k);
        expect(sys).toBeDefined();
        expect(['N', 'S', 'E', 'W']).toContain(sys.side);
        expect(sys.cells.length).toBe(2);
        expect(sys.droneAnchor).toBeDefined();
      }

      const foreSys = EXTERNAL_SYSTEMS.find(s => s.key === 'shields_fore');
      expect(foreSys.cells).toEqual([[0, 6], [0, 7]]);
      const rcsSys = EXTERNAL_SYSTEMS.find(s => s.key === 'rcs_thrusters');
      expect(rcsSys.cells).toEqual([[0, 11], [0, 12]]);
      const aftSys = EXTERNAL_SYSTEMS.find(s => s.key === 'shields_aft');
      expect(aftSys.cells).toEqual([[9, 2], [9, 3]]);
      const mainSys = EXTERNAL_SYSTEMS.find(s => s.key === 'main_drive');
      expect(mainSys.cells).toEqual([[9, 10], [9, 11]]);
      const stbdSys = EXTERNAL_SYSTEMS.find(s => s.key === 'shields_starboard');
      expect(stbdSys.cells).toEqual([[4, 13], [5, 13]]);
      const railSys = EXTERNAL_SYSTEMS.find(s => s.key === 'weapons_railgun');
      expect(railSys.cells).toEqual([[7, 13], [8, 13]]);
      const hyperspaceSys = EXTERNAL_SYSTEMS.find(s => s.key === 'hyperspace');
      expect(hyperspaceSys.side).toBe('E');
      expect(hyperspaceSys.cells).toEqual([[1, 13], [2, 13]]);
      expect(hyperspaceSys.droneAnchor).toEqual({ row: 1.5, col: 13 });
    });

    it('places reactor at (2,3) and coolant at (2,10)', () => {
      expect(grid.reactorPos).toEqual({ row: 2, col: 3 });
      expect(grid.coolantPos).toEqual({ row: 2, col: 10 });

      const reactorTile = grid.getTile(2, 3);
      expect(reactorTile.type).toBe('reactor');

      const coolantTile = grid.getTile(2, 10);
      expect(coolantTile.type).toBe('coolant');
    });

    it('correctly reports open directional ports via getTilePorts', () => {
      expect(getTilePorts({ type: 'straight', orientation: 0, status: 'nominal', empTimer: 0 })).toEqual(['N', 'S']);
      expect(getTilePorts({ type: 'straight', orientation: 1, status: 'nominal', empTimer: 0 })).toEqual(['E', 'W']);

      expect(getTilePorts({ type: 'elbow', orientation: 0, status: 'nominal', empTimer: 0 })).toEqual(['N', 'E']);
      expect(getTilePorts({ type: 'elbow', orientation: 1, status: 'nominal', empTimer: 0 })).toEqual(['E', 'S']);
      expect(getTilePorts({ type: 'elbow', orientation: 2, status: 'nominal', empTimer: 0 })).toEqual(['S', 'W']);
      expect(getTilePorts({ type: 'elbow', orientation: 3, status: 'nominal', empTimer: 0 })).toEqual(['W', 'N']);

      expect(getTilePorts({ type: 't_split', orientation: 0, status: 'nominal', empTimer: 0 })).toEqual(['N', 'E', 'S']);
      expect(getTilePorts({ type: 't_split', orientation: 1, status: 'nominal', empTimer: 0 })).toEqual(['E', 'S', 'W']);
      expect(getTilePorts({ type: 't_split', orientation: 2, status: 'nominal', empTimer: 0 })).toEqual(['S', 'W', 'N']);
      expect(getTilePorts({ type: 't_split', orientation: 3, status: 'nominal', empTimer: 0 })).toEqual(['W', 'N', 'E']);

      expect(getTilePorts({ type: 'cross_bridge', orientation: 0, status: 'nominal', empTimer: 0 })).toEqual(['N', 'E', 'S', 'W']);
      expect(getTilePorts({ type: 'reactor', orientation: 0, status: 'nominal', empTimer: 0 })).toEqual(['N', 'E', 'S', 'W']);
      expect(getTilePorts({ type: 'coolant', orientation: 0, status: 'nominal', empTimer: 0 })).toEqual(['N', 'E', 'S', 'W']);
      expect(getTilePorts({ type: 'capacitor', orientation: 0, status: 'nominal', empTimer: 0 })).toEqual(['N', 'E', 'S', 'W']);

      expect(getTilePorts({ type: 'empty', orientation: 0, status: 'nominal', empTimer: 0 })).toEqual([]);
      expect(getTilePorts({ type: 'straight', orientation: 0, status: 'broken', empTimer: 0 })).toEqual([]);
      expect(getTilePorts({ type: 'straight', orientation: 0, status: 'nominal', empTimer: 5.0 })).toEqual([]);
    });
  });

  describe('2. Turn 0 Dual-Path BFS Reachability & Per-Side Supply', () => {
    it('both Reactor (2,3) reaches 11/11 systems (weapons_flak 3 sides, 5 systems 2 sides, 5 systems 1 side) without crossing Coolant (2,10)', () => {
      const powerRes = grid.traceResourcePaths(grid.reactorPos, grid.coolantPos);
      expect(powerRes.reached.size).toBe(11);
      expect(powerRes.reachableTiles.has('2,10')).toBe(false);
      for (const k of SUBSYSTEM_NODES) {
        expect(powerRes.reached.has(k)).toBe(true);
        expect(powerRes.paths[k]).toBeDefined();
        expect(powerRes.paths[k].cells.length).toBeGreaterThan(1);
      }
      // (9,3) is a T (W,N,E) so the bottom row bridges the diagram and feeds extra sides
      const twoSidePower = ['shields_aft', 'main_drive', 'weapons_torpedo', 'shields_port', 'weapons_laser'];
      expect(powerRes.sideCounts.weapons_flak).toBe(3);
      for (const k of SUBSYSTEM_NODES) {
        if (k === 'weapons_flak') continue;
        expect(powerRes.sideCounts[k]).toBe(twoSidePower.includes(k) ? 2 : 1);
      }
    });

    it('Coolant (2,10) reaches 11/11 external systems on turn 0 (weapons_flak 2 sides, others 1 side) without crossing Reactor (2,3)', () => {
      const coolantRes = grid.traceResourcePaths(grid.coolantPos, grid.reactorPos);
      expect(coolantRes.reached.size).toBe(11);
      expect(coolantRes.reachableTiles.has('2,3')).toBe(false);

      for (const k of SUBSYSTEM_NODES) {
        expect(coolantRes.reached.has(k)).toBe(true);
        expect(coolantRes.sideCounts[k]).toBe(k === 'weapons_flak' ? 2 : 1);
        expect(coolantRes.paths[k]).toBeDefined();
      }
    });

    it('solves default power and coolant flow with per-side supply allocations', () => {
      const powerMap = grid.solvePowerFlow();

      expect(powerMap.reactorOnline).toBe(true);
      expect(powerMap.coolantOnline).toBe(true);
      expect(powerMap.powerConnectedCount).toBe(11);
      expect(powerMap.coolantConnectedCount).toBe(11);

      // Power: 5 one-side systems are capped at 0.70 (= 3.5 total); the other 6 systems
      // (weapons_flak 3 sides, 5 systems with 2 sides) split the remaining 8.8 - 3.5 = 5.3 pool
      const oneSidePower = ['shields_fore', 'rcs_thrusters', 'hyperspace', 'shields_starboard', 'weapons_railgun'];
      for (const k of SUBSYSTEM_NODES) {
        if (oneSidePower.includes(k)) {
          expect(powerMap[k]).toBe(SIDE_SUPPLY_RATIO);
        } else {
          expect(powerMap[k]).toBeCloseTo(5.3 / 6, 6);
        }
      }
      expect(powerMap.poolLimited).toBe(true);

      // Coolant is not pool-limited: weapons_flak has 2 sides -> 1.0, other 10 have 1 side -> 0.70
      expect(powerMap.coolantMap.weapons_flak).toBe(1.0);
      for (const k of SUBSYSTEM_NODES) {
        if (k !== 'weapons_flak') {
          expect(powerMap.coolantMap[k]).toBe(SIDE_SUPPLY_RATIO);
        }
      }

      // Reconstructed paths exist for reached systems
      expect(Object.keys(powerMap.powerPaths).length).toBe(11);
      expect(Object.keys(powerMap.coolantPaths).length).toBe(11);
    });
  });

  describe('3. Dynamic Redistribution & Multi-Side Routing', () => {
    it('rotating Row 2 horizontal S1 bridge pipes or perimeter pipes connects additional sides and unlocks 1.00 (unboosted) and 1.20 (boosted)', () => {
      // weapons_flak already has 3 sides on turn 0: unboosted is water-filled from the 8.8 pool
      // (5 one-side systems take 0.70 each = 3.5; remaining 5.3 is shared by 6 systems)
      let powerMap = grid.solvePowerFlow();
      expect(powerMap.weapons_flak).toBeCloseTo(5.3 / 6, 6);

      // Boosting weapons_flak with 3 sides yields 1.20!
      grid.setSystemBoost('weapons_flak', true);
      powerMap = grid.solvePowerFlow();
      expect(powerMap.weapons_flak).toBe(BOOST_TARGET_RATIO); // 1.20

      // weapons_railgun has 1 side on turn 0: boosting it remains capped at 0.70
      grid.setSystemBoost('weapons_railgun', true);
      powerMap = grid.solvePowerFlow();
      expect(powerMap.weapons_railgun).toBe(SIDE_SUPPLY_RATIO); // 0.70
    });

    it('boosting a system with only 1 side connected keeps it capped at 0.70, while 2+ sides on Power yields 1.20 Power and Coolant stays capped at 1.00', () => {
      // weapons_railgun has 1 side on Power and 1 side on Coolant: boost is capped at 0.70 on both
      grid.setSystemBoost('weapons_railgun', true);
      let powerMap = grid.solvePowerFlow();
      expect(powerMap.weapons_railgun).toBe(SIDE_SUPPLY_RATIO); // 0.70
      expect(powerMap.coolantMap.weapons_railgun).toBe(SIDE_SUPPLY_RATIO); // 0.70

      // weapons_flak has 3 sides on Power and 2 sides on Coolant: boost unlocks 1.20 on Power while Coolant caps at 1.00
      grid.setSystemBoost('weapons_flak', true);
      powerMap = grid.solvePowerFlow();
      expect(powerMap.weapons_flak).toBe(1.20);
      expect(powerMap.coolantMap.weapons_flak).toBe(1.0);
    });

    it('zeros all power if reactor is broken or EMP-disabled', () => {
      grid.damageTile(2, 3);
      const powerMap = grid.solvePowerFlow();

      expect(powerMap.reactorOnline).toBe(false);
      expect(powerMap.totalPower).toBe(0);
      expect(powerMap.powerPerSystem).toBe(0);
      for (const k of SUBSYSTEM_NODES) {
        expect(powerMap[k]).toBe(0);
      }
      // Coolant remains unaffected
      expect(powerMap.coolantOnline).toBe(true);
      expect(powerMap.coolantConnectedCount).toBe(11);
    });

    it('zeros all coolant if coolant is broken or EMP-disabled', () => {
      grid.damageTile(2, 10);
      const powerMap = grid.solvePowerFlow();

      expect(powerMap.coolantOnline).toBe(false);
      expect(powerMap.totalCoolant).toBe(0);
      expect(powerMap.coolantPerSystem).toBe(0);
      for (const k of SUBSYSTEM_NODES) {
        expect(powerMap.coolantMap[k]).toBe(0);
      }
      // Reactor power remains unaffected
      expect(powerMap.reactorOnline).toBe(true);
      expect(powerMap.powerConnectedCount).toBe(11);
    });

    it('non-re-entry test: verifies flow from one side of Reactor cannot re-enter Reactor to exit another side', () => {
      const powerRes = grid.traceResourcePaths(grid.reactorPos, grid.coolantPos);
      expect(powerRes.reachableTiles.has('2,3')).toBe(true);
      for (const key of Object.keys(powerRes.paths)) {
        const p = powerRes.paths[key];
        const secondCellOnwards = p.cells.slice(1);
        const containsSource = secondCellOnwards.some(pt => pt.row === 2 && pt.col === 3);
        expect(containsSource).toBe(false);
      }
    });
  });

  describe('4. Capacitor Batteries Module & Surge Discharge', () => {
    it('spawns 2 capacitors at (3,4) and (4,4) with clean N-S isolation', () => {
      const capGrid = new ConduitGrid10x10('frigate', { engineer: 'capacitor_batteries' });
      const cap1 = capGrid.getTile(3, 4);
      const cap2 = capGrid.getTile(4, 4);

      expect(cap1.type).toBe('capacitor');
      expect(cap2.type).toBe('capacitor');
      expect(cap1.charge).toBe(20);
      expect(cap2.charge).toBe(20);

      // Verify capacitor tile ports
      const ports1 = capGrid.getTilePorts(cap1);
      expect(ports1).toEqual(['N', 'E', 'S', 'W']);
    });

    it('discharging capacitor adds auxiliary feed (+1 side -> 1.0 cap on 1-side connected systems, 1.2 cap on 2+-side connected systems; 0 stays 0); expires after 12s', () => {
      const capGrid = new ConduitGrid10x10('frigate', { engineer: 'capacitor_batteries' });

      // Before discharge: 6 systems (incl. weapons_flak) have 2+ sides and share 8.8 - 5 * 0.70 = 5.3;
      // rcs_thrusters is one of the 5 one-side systems -> 0.70
      let powerMap = capGrid.solvePowerFlow();
      expect(powerMap.weapons_flak).toBeCloseTo(5.3 / 6, 6);
      expect(powerMap.rcs_thrusters).toBe(0.70);

      // Discharge capacitor at [3, 4]
      const discharged = capGrid.dischargeCapacitor(3, 4);
      expect(discharged).toBe(true);

      // Surge adds +1 effective side:
      // weapons_flak (3 sides -> 4 effective sides >= 2 && sides >= 2) -> 1.20 cap!
      // rcs_thrusters (1 side -> 2 effective sides >= 2, unboosted) -> 1.00 cap!
      // With 1 capacitor discharged, effectiveReactorPool is 8.8 + 2.0 = 10.80.
      // Total unboosted demand is 6 * 1.20 + 5 * 1.00 = 12.20 > 10.80.
      // All 11 unboosted systems water-fill to 10.8 / 11!
      powerMap = capGrid.solvePowerFlow(undefined, 0);
      expect(powerMap.totalPower).toBeCloseTo(10.8, 5);
      expect(powerMap.weapons_flak).toBeCloseTo(10.8 / 11, 5);
      expect(powerMap.rcs_thrusters).toBeCloseTo(10.8 / 11, 5);
      expect(powerMap.poolLimited).toBe(true);

      // Disconnect rcs_thrusters: 0 sides stays 0 even during capacitor surge.
      // Breaking rcs_thrusters' perimeter tiles also strands hyperspace (both 0 cap). Remaining demand is
      // 6 two-plus-side systems * 1.20 + 3 one-side systems (fore, starboard, railgun) * 1.00 = 10.20 <= 10.80,
      // so the pool is no longer limiting and every active system reaches its full cap!
      capGrid.damageTile(0, 11);
      capGrid.damageTile(0, 12);
      powerMap = capGrid.solvePowerFlow(undefined, 0);
      expect(powerMap.rcs_thrusters).toBe(0);
      expect(powerMap.hyperspace).toBe(0);
      expect(powerMap.weapons_flak).toBe(1.20);
      expect(powerMap.totalPower).toBe(10.20);
      expect(powerMap.poolLimited).toBe(false);

      // Advance 10 seconds (still active)
      powerMap = capGrid.solvePowerFlow(undefined, 10.0);
      expect(powerMap.weapons_flak).toBe(1.20);

      // Advance past 12 seconds total (10.0 + 3.0 = 13.0 > 12.0s -> discharge expires)
      powerMap = capGrid.solvePowerFlow(undefined, 3.0);
      expect(powerMap.weapons_flak).toBe(1.0);
      expect(capGrid.getTile(3, 4).discharging).toBe(false);
    });

    it('boosting weapons_flak or discharging 2 capacitors unlocks 1.20 and 1.00 under surge', () => {
      // Case A: Discharging 1 capacitor + boosting weapons_flak gives weapons_flak priority 1.20
      const capGrid1 = new ConduitGrid10x10('frigate', { engineer: 'capacitor_batteries' });
      capGrid1.setSystemBoost('weapons_flak', true);
      capGrid1.dischargeCapacitor(3, 4);
      const powerMap1 = capGrid1.solvePowerFlow(undefined, 0);
      expect(powerMap1.reactorPoolCap).toBe(10.8);
      expect(powerMap1.weapons_flak).toBe(1.20); // Priority boost receives full 1.20
      expect(powerMap1.rcs_thrusters).toBeCloseTo((10.8 - 1.2) / 10, 5); // 0.96 for each of 10 unboosted
      expect(powerMap1.totalPower).toBe(10.8);

      // Case B: Discharging 2 capacitors raises reactorPoolCap to 8.8 + 4.0 = 12.8 >= 12.2 demand (6 two-plus-side systems * 1.20 + 5 one-side systems * 1.00)
      const capGrid2 = new ConduitGrid10x10('frigate', { engineer: 'capacitor_batteries' });
      capGrid2.dischargeCapacitor(3, 4);
      capGrid2.dischargeCapacitor(4, 4);
      const powerMap2 = capGrid2.solvePowerFlow(undefined, 0);
      expect(powerMap2.reactorPoolCap).toBe(12.8);
      expect(powerMap2.weapons_flak).toBe(1.20);
      expect(powerMap2.shields_aft).toBe(1.20); // 2 sides + surge
      expect(powerMap2.rcs_thrusters).toBe(1.00); // 1 side + surge
      expect(powerMap2.totalPower).toBe(12.20);
      expect(powerMap2.poolLimited).toBe(false);
    });

    it('cannot discharge broken or EMP-disabled capacitor', () => {
      const capGrid = new ConduitGrid10x10('frigate', { engineer: 'capacitor_batteries' });
      capGrid.damageTile(3, 4);
      expect(capGrid.dischargeCapacitor(3, 4)).toBe(false);
    });
  });

  describe('5. Tile Rotation, Damage, EMP, and Misaligned Tile Repair', () => {
    it('rotates rotatable pipes clockwise and rejects rotation on reactor, coolant, capacitor, empty, or broken tiles', () => {
      const elbow = grid.getTile(0, 0);
      expect(elbow.type).toBe('elbow');
      expect(elbow.orientation).toBe(3);
      expect(grid.rotateTile(0, 0)).toBe(true);
      expect(elbow.orientation).toBe(0);

      grid.setTile(1, 1, { type: 'straight', orientation: 0 });
      expect(grid.rotateTile(1, 1)).toBe(true);
      expect(grid.getTile(1, 1).orientation).toBe(1);
      expect(grid.rotateTile(1, 1)).toBe(true);
      expect(grid.getTile(1, 1).orientation).toBe(0);

      expect(grid.rotateTile(grid.reactorPos.row, grid.reactorPos.col)).toBe(false);
      expect(grid.rotateTile(grid.coolantPos.row, grid.coolantPos.col)).toBe(false);

      grid.setTile(3, 9, { type: 'empty' });
      expect(grid.rotateTile(3, 9)).toBe(false);

      grid.damageTile(0, 0);
      expect(grid.rotateTile(0, 0)).toBe(false);
    });

    it('damageRandomTiles damages specified count of valid non-source tiles', () => {
      const damaged = grid.damageRandomTiles(3);
      expect(damaged.length).toBe(3);
      for (const d of damaged) {
        expect(grid.getTile(d.row, d.col).status).toBe('broken');
        expect(grid.getTile(d.row, d.col).type).not.toBe('reactor');
        expect(grid.getTile(d.row, d.col).type).not.toBe('coolant');
        expect(grid.getTile(d.row, d.col).type).not.toBe('empty');
      }
    });

    it('applyEmpBlast disables 3x3 region for specified duration and decays over dt', () => {
      const affected = grid.applyEmpBlast(4, 5, 8.0);
      expect(affected.length).toBe(9);

      grid.solvePowerFlow(undefined, 4.0);
      expect(grid.getTile(4, 5).empTimer).toBeCloseTo(4.0, 2);

      grid.solvePowerFlow(undefined, 4.5);
      expect(grid.getTile(4, 5).empTimer).toBe(0);
    });

    it('repairOneMisalignedTile restores a pipe rotated by Ion Storm back to DEFAULT_GRID_LAYOUT', () => {
      const tile = grid.getTile(0, 0);
      expect(tile.orientation).toBe(3);

      grid.rotateTile(0, 0);
      expect(tile.orientation).toBe(0);

      const repaired = grid.repairOneMisalignedTile();
      expect(repaired).toBe(true);
      expect(tile.orientation).toBe(3);

      expect(grid.repairOneMisalignedTile()).toBe(false);
    });
  });

  describe('6. Serialization', () => {
    it('serialize outputs complete snapshot matching Phase 23 architecture', () => {
      grid.solvePowerFlow();
      const snapshot = grid.serialize();

      expect(snapshot.rows).toBe(10);
      expect(snapshot.cols).toBe(14);
      expect(snapshot.hullClass).toBe('frigate');
      expect(snapshot.reactorPos).toEqual({ row: 2, col: 3 });
      expect(snapshot.coolantPos).toEqual({ row: 2, col: 10 });
      expect(snapshot.externalSystems.length).toBe(11);
      expect(snapshot.tiles.length).toBe(10);
      expect(snapshot.tiles[0].length).toBe(14);
      expect(snapshot.lastPowerMap).toBeDefined();
      expect(snapshot.lastPowerMap.powerConnectedCount).toBe(11);
      expect(snapshot.lastPowerMap.coolantConnectedCount).toBe(11);
      expect(snapshot.boostedSystems).toEqual([]);
    });
  });

  describe('7. Subsystem Boost Redistribution (Phase 13 Slice 1)', () => {
    describe('allocateResourcePool pure helper', () => {
      it('exports canonical boost constants', () => {
        expect(BOOST_TARGET_RATIO).toBe(1.2);
        expect(NOMINAL_CAP_RATIO).toBe(1.0);
      });

      it('allocates baseline unboosted shares when no systems are boosted', () => {
        const reached = new Set(SUBSYSTEM_NODES);
        const res = allocateResourcePool(reached, 8.0, new Set());

        expect(res.boostedConnectedCount).toBe(0);
        expect(res.unboostedConnectedCount).toBe(11);
        expect(res.boostedShare).toBe(0);
        expect(res.unboostedShare).toBeCloseTo(8.0 / 11, 5);
        for (const k of SUBSYSTEM_NODES) {
          expect(res.allocations[k]).toBeCloseTo(8.0 / 11, 5);
        }
      });

      it('handles single system boost (1.20 on boosted, 6.8 / 10 = 0.68 on unboosted, exact sum === 8.0)', () => {
        const reached = new Set(SUBSYSTEM_NODES);
        const boosted = new Set(['main_drive']);
        const res = allocateResourcePool(reached, 8.0, boosted);

        expect(res.boostedConnectedCount).toBe(1);
        expect(res.unboostedConnectedCount).toBe(10);
        expect(res.boostedShare).toBe(1.2);
        expect(res.unboostedShare).toBeCloseTo(0.68, 5);

        expect(res.allocations.main_drive).toBe(1.2);
        for (const k of SUBSYSTEM_NODES) {
          if (k !== 'main_drive') {
            expect(res.allocations[k]).toBeCloseTo(0.68, 5);
          }
        }

        const sum = SUBSYSTEM_NODES.reduce((acc, k) => acc + res.allocations[k], 0);
        expect(sum).toBeCloseTo(8.0, 5);
      });

      it('handles multiple systems boosted (2 and 6 systems at 1.20, sum === 8.0)', () => {
        const reached = new Set(SUBSYSTEM_NODES);

        const boosted2 = new Set(['main_drive', 'weapons_railgun']);
        const res2 = allocateResourcePool(reached, 8.0, boosted2);
        expect(res2.boostedConnectedCount).toBe(2);
        expect(res2.unboostedConnectedCount).toBe(9);
        expect(res2.boostedShare).toBe(1.2);
        expect(res2.unboostedShare).toBeCloseTo((8.0 - 2.4) / 9, 5);
        expect(res2.allocations.main_drive).toBe(1.2);
        expect(res2.allocations.weapons_railgun).toBe(1.2);
        expect(res2.allocations.weapons_flak).toBeCloseTo((8.0 - 2.4) / 9, 5);
        const sum2 = SUBSYSTEM_NODES.reduce((acc, k) => acc + res2.allocations[k], 0);
        expect(sum2).toBeCloseTo(8.0, 5);

        const boosted6 = new Set([
          'main_drive',
          'weapons_railgun',
          'weapons_laser',
          'weapons_torpedo',
          'shields_fore',
          'shields_aft',
        ]);
        const res6 = allocateResourcePool(reached, 8.0, boosted6);
        expect(res6.boostedConnectedCount).toBe(6);
        expect(res6.unboostedConnectedCount).toBe(5);
        expect(res6.boostedShare).toBe(1.2);
        expect(res6.unboostedShare).toBeCloseTo((8.0 - 7.2) / 5, 5);
        const sum6 = SUBSYSTEM_NODES.reduce((acc, k) => acc + res6.allocations[k], 0);
        expect(sum6).toBeCloseTo(8.0, 5);
      });

      it('strictly conserves finite pool during over-saturation (7, 8, 10, 11 boosted on 8.0 pool -> 8.0 / b, unboosted 0)', () => {
        const reached = new Set(SUBSYSTEM_NODES);

        const boosted7 = new Set(SUBSYSTEM_NODES.slice(0, 7));
        const res7 = allocateResourcePool(reached, 8.0, boosted7);
        expect(res7.boostedConnectedCount).toBe(7);
        expect(res7.unboostedConnectedCount).toBe(4);
        expect(res7.boostedShare).toBeCloseTo(8.0 / 7, 5);
        expect(res7.unboostedShare).toBe(0);
        const sum7 = SUBSYSTEM_NODES.reduce((acc, k) => acc + res7.allocations[k], 0);
        expect(sum7).toBeCloseTo(8.0, 5);

        const boosted8 = new Set(SUBSYSTEM_NODES.slice(0, 8));
        const res8 = allocateResourcePool(reached, 8.0, boosted8);
        expect(res8.boostedConnectedCount).toBe(8);
        expect(res8.unboostedConnectedCount).toBe(3);
        expect(res8.boostedShare).toBeCloseTo(8.0 / 8, 5);
        expect(res8.unboostedShare).toBe(0);
        const sum8 = SUBSYSTEM_NODES.reduce((acc, k) => acc + res8.allocations[k], 0);
        expect(sum8).toBeCloseTo(8.0, 5);

        const boosted10 = new Set(SUBSYSTEM_NODES.slice(0, 10));
        const res10 = allocateResourcePool(reached, 8.0, boosted10);
        expect(res10.boostedConnectedCount).toBe(10);
        expect(res10.unboostedConnectedCount).toBe(1);
        expect(res10.boostedShare).toBeCloseTo(8.0 / 10, 5);
        expect(res10.unboostedShare).toBe(0);
        const sum10 = SUBSYSTEM_NODES.reduce((acc, k) => acc + res10.allocations[k], 0);
        expect(sum10).toBeCloseTo(8.0, 5);

        const boosted11 = new Set(SUBSYSTEM_NODES);
        const res11 = allocateResourcePool(reached, 8.0, boosted11);
        expect(res11.boostedConnectedCount).toBe(11);
        expect(res11.unboostedConnectedCount).toBe(0);
        expect(res11.boostedShare).toBeCloseTo(8.0 / 11, 5);
        expect(res11.unboostedShare).toBe(0);
        const sum11 = SUBSYSTEM_NODES.reduce((acc, k) => acc + res11.allocations[k], 0);
        expect(sum11).toBeCloseTo(8.0, 5);
      });

      it('allocates 0 to all when pool <= 0 or when no systems are reached', () => {
        const reached = new Set(SUBSYSTEM_NODES);
        const resZeroPool = allocateResourcePool(reached, 0, new Set(['main_drive']));
        expect(resZeroPool.boostedShare).toBe(0);
        expect(resZeroPool.unboostedShare).toBe(0);
        for (const k of SUBSYSTEM_NODES) {
          expect(resZeroPool.allocations[k]).toBe(0);
        }

        const resEmptyReached = allocateResourcePool(new Set(), 8.0, new Set(['main_drive']));
        expect(resEmptyReached.boostedConnectedCount).toBe(0);
        expect(resEmptyReached.unboostedConnectedCount).toBe(0);
        expect(resEmptyReached.boostedShare).toBe(0);
        expect(resEmptyReached.unboostedShare).toBe(0);
      });

      it('supports capacitor surge (totalPool = 10.0) with multi-boost', () => {
        const reached = new Set(SUBSYSTEM_NODES);
        const boosted8 = new Set(SUBSYSTEM_NODES.slice(0, 8));
        const res = allocateResourcePool(reached, 10.0, boosted8);

        expect(res.boostedConnectedCount).toBe(8);
        expect(res.unboostedConnectedCount).toBe(3);
        expect(res.boostedShare).toBe(1.2);
        expect(res.unboostedShare).toBeCloseTo((10.0 - 9.6) / 3, 5);
        const sum = SUBSYSTEM_NODES.reduce((acc, k) => acc + res.allocations[k], 0);
        expect(sum).toBeCloseTo(10.0, 5);
      });

      it('ensures disconnected systems receive 0 and do NOT consume pool budget', () => {
        const reached = new Set(['main_drive', 'weapons_railgun', 'weapons_laser', 'shields_fore', 'shields_aft']);
        const boosted = new Set(['main_drive', 'rcs_thrusters']);

        const res = allocateResourcePool(reached, 8.0, boosted);
        expect(res.boostedConnectedCount).toBe(1);
        expect(res.unboostedConnectedCount).toBe(4);
        expect(res.allocations.rcs_thrusters).toBe(0);
        expect(res.allocations.main_drive).toBe(1.2);

        expect(res.allocations.weapons_railgun).toBe(1.0);
        expect(res.allocations.weapons_laser).toBe(1.0);
        expect(res.allocations.shields_fore).toBe(1.0);
        expect(res.allocations.shields_aft).toBe(1.0);
      });
    });

    describe('ConduitGrid10x10 boost management methods', () => {
      it('initializes with an empty boostedSystems Set', () => {
        expect(grid.boostedSystems).toBeInstanceOf(Set);
        expect(grid.boostedSystems.size).toBe(0);
      });

      it('setSystemBoost sets and clears boost state and validates subsystem keys', () => {
        expect(grid.setSystemBoost('bogus', true)).toBe(false);
        expect(grid.setSystemBoost('bogus', false)).toBe(false);

        expect(grid.setSystemBoost('main_drive', true)).toBe(true);
        expect(grid.isSystemBoosted('main_drive')).toBe(true);
        expect(grid.boostedSystems.has('main_drive')).toBe(true);

        expect(grid.setSystemBoost('main_drive', false)).toBe(true);
        expect(grid.isSystemBoosted('main_drive')).toBe(false);
        expect(grid.boostedSystems.has('main_drive')).toBe(false);
      });

      it('toggleSystemBoost toggles boost membership and rejects invalid keys', () => {
        expect(grid.toggleSystemBoost('invalid_key')).toBe(false);

        expect(grid.toggleSystemBoost('weapons_railgun')).toBe(true);
        expect(grid.isSystemBoosted('weapons_railgun')).toBe(true);

        expect(grid.toggleSystemBoost('weapons_railgun')).toBe(true);
        expect(grid.isSystemBoosted('weapons_railgun')).toBe(false);
      });

      it('clearBoosts removes all active boosts', () => {
        grid.setSystemBoost('main_drive', true);
        grid.setSystemBoost('weapons_railgun', true);
        grid.setSystemBoost('shields_fore', true);
        expect(grid.boostedSystems.size).toBe(3);

        grid.clearBoosts();
        expect(grid.boostedSystems.size).toBe(0);
        expect(grid.isSystemBoosted('main_drive')).toBe(false);
      });

      it('initGrid resets boostedSystems back to empty Set', () => {
        grid.setSystemBoost('weapons_flak', true);
        expect(grid.boostedSystems.size).toBe(1);

        grid.initGrid();
        expect(grid.boostedSystems.size).toBe(0);
        expect(grid.isSystemBoosted('weapons_flak')).toBe(false);
      });
    });

    describe('ConduitGrid10x10 solvePowerFlow with boost redistribution', () => {
      it('solves power and coolant flow with single system boost', () => {
        // weapons_flak has 3 sides on power, 2 sides on coolant
        grid.setSystemBoost('weapons_flak', true);
        const powerMap = grid.solvePowerFlow();

        expect(powerMap.weapons_flak).toBe(1.2);
        expect(powerMap.coolantMap.weapons_flak).toBe(1.0);

        // Boost claims 1.2 first; 5 one-side systems stay at 0.70 (3.5); remaining
        // 8.8 - 1.2 - 3.5 = 4.1 water-fills across the 5 unboosted two-side systems (0.82 each)
        const twoSidePower = ['shields_aft', 'main_drive', 'weapons_torpedo', 'shields_port', 'weapons_laser'];
        for (const k of SUBSYSTEM_NODES) {
          if (k === 'weapons_flak') continue;
          if (twoSidePower.includes(k)) {
            expect(powerMap[k]).toBeCloseTo(0.82, 6);
          } else {
            expect(powerMap[k]).toBe(0.70);
          }
          expect(powerMap.coolantMap[k]).toBe(0.70);
        }

        expect(powerMap.boostedSystems).toEqual(['weapons_flak']);

        const tile = grid.getTile(2, 3);
        expect(tile.powerFlow).toBe(true);
      });

      it('sets boosted allocation to 1.2 for systems with 2+ sides when boosted', () => {
        grid.setSystemBoost('weapons_flak', true);
        const powerMap = grid.solvePowerFlow();

        expect(powerMap.boostedSystems).toContain('weapons_flak');
        expect(powerMap.weapons_flak).toBe(1.2);
      });

      it('handles asymmetric disconnection (boosted system with broken Power path and intact Coolant path)', () => {
        // Damaging border cells [0, 1] and [0, 2] severs Power and Coolant to weapons_flak
        grid.damageTile(0, 1);
        grid.damageTile(0, 2);
        grid.setSystemBoost('weapons_flak', true);

        const powerMap = grid.solvePowerFlow();
        expect(powerMap.weapons_flak).toBe(0);
        expect(powerMap.powerConnectedCount).toBeLessThan(11);
      });

      it('includes boostedSystems in serialization snapshot', () => {
        grid.setSystemBoost('weapons_laser', true);
        grid.setSystemBoost('shields_aft', true);
        grid.solvePowerFlow();

        const snapshot = grid.serialize();
        expect(snapshot.boostedSystems).toContain('weapons_laser');
        expect(snapshot.boostedSystems).toContain('shields_aft');
        expect(snapshot.boostedSystems.length).toBe(2);
      });
    });
  });

  describe('8. Reactor Cooling Reachability & Meltdown Protection (Phase 23 Slice 1)', () => {
    it('exports canonical REACTOR_MELTDOWN_SEC === 10.0', () => {
      expect(REACTOR_MELTDOWN_SEC).toBe(10.0);
    });

    it('confirms default layout yields reactorCooled === true with valid path from [2, 10] to [2, 3] under standard drones', () => {
      const powerMap = grid.solvePowerFlow();

      expect(powerMap.reactorCooled).toBe(true);
      expect(powerMap.reactorCoolantPath).not.toBeNull();
      expect(Array.isArray(powerMap.reactorCoolantPath.cells)).toBe(true);
      expect(powerMap.reactorCoolantPath.cells.length).toBeGreaterThanOrEqual(2);

      // Path starts at Coolant [2, 10] and terminates at Reactor [2, 3]
      expect(powerMap.reactorCoolantPath.cells[0]).toEqual([2, 10]);
      expect(powerMap.reactorCoolantPath.cells[powerMap.reactorCoolantPath.cells.length - 1]).toEqual([2, 3]);

      // Direct call traceCoolantToReactor() also matches
      const directTrace = grid.traceCoolantToReactor();
      expect(directTrace.connected).toBe(true);
      expect(directTrace.path.cells[0]).toEqual([2, 10]);
      expect(directTrace.path.cells[directTrace.path.cells.length - 1]).toEqual([2, 3]);

      expect(powerMap.powerConnectedCount).toBe(11);
      expect(powerMap.coolantConnectedCount).toBe(11);

      // Preserves forbidden-node invariant: traceResourcePaths does not traverse into (2,3) for coolant
      const coolantRes = grid.traceResourcePaths(grid.coolantPos, grid.reactorPos);
      expect(coolantRes.reachableTiles.has('2,3')).toBe(false);
      expect(coolantRes.reached.size).toBe(11);
    });

    it('confirms default layout yields reactorCooled === true under capacitor_batteries module', () => {
      const capGrid = new ConduitGrid10x10('frigate', { engineer: 'capacitor_batteries' });
      const powerMap = capGrid.solvePowerFlow();

      expect(powerMap.reactorCooled).toBe(true);
      expect(powerMap.reactorCoolantPath).not.toBeNull();
      expect(powerMap.reactorCoolantPath.cells[0]).toEqual([2, 10]);
      expect(powerMap.reactorCoolantPath.cells[powerMap.reactorCoolantPath.cells.length - 1]).toEqual([2, 3]);

      expect(powerMap.powerConnectedCount).toBe(11);
      expect(powerMap.coolantConnectedCount).toBe(11);
      const coolantRes = capGrid.traceResourcePaths(capGrid.coolantPos, capGrid.reactorPos);
      expect(coolantRes.reachableTiles.has('2,3')).toBe(false);
      expect(coolantRes.reached.size).toBe(11);
    });

    it('disconnects reactor cooling when rotating bridge tile (2,4) and restores on rotating back', () => {
      // (2,4) is an S1 straight pipe. 1 rotation changes E-W to N-S, severing the direct bridge.
      expect(grid.rotateTile(2, 4)).toBe(true);

      // Rotating (2,4) alone keeps cooling intact via indirect North path [1, 3] -> [2, 3]
      let powerMap = grid.solvePowerFlow();
      expect(powerMap.reactorCooled).toBe(true);
      expect(powerMap.reactorCoolantPath).not.toBeNull();
      const cells = powerMap.reactorCoolantPath.cells;
      expect(cells[cells.length - 2]).toEqual([1, 3]);

      // Now sever the indirect bypasses as well (North, South, and the West route via (9,3) -> (3,1) -> (3,2) -> (2,2))
      grid.rotateTile(1, 4);
      grid.rotateTile(3, 3);
      grid.rotateTile(3, 2);

      powerMap = grid.solvePowerFlow();
      expect(powerMap.reactorCooled).toBe(false);
      expect(powerMap.reactorCoolantPath).toBeNull();
      expect(grid.traceCoolantToReactor()).toEqual({ connected: false, path: null });

      // Rotating (2,4) back restores the direct Row 2 bridge [2,10]..[2,3]
      expect(grid.rotateTile(2, 4)).toBe(true);

      powerMap = grid.solvePowerFlow();
      expect(powerMap.reactorCooled).toBe(true);
      expect(powerMap.reactorCoolantPath).not.toBeNull();
      expect(powerMap.reactorCoolantPath.cells[0]).toEqual([2, 10]);
      expect(powerMap.reactorCoolantPath.cells[powerMap.reactorCoolantPath.cells.length - 1]).toEqual([2, 3]);
      expect(powerMap.reactorCoolantPath.cells[powerMap.reactorCoolantPath.cells.length - 2]).toEqual([2, 4]);
    });

    it('disconnects reactor cooling when rotating bridge tile (2,5) and restores on rotating back', () => {
      // (2,5) is an S1 straight pipe. 1 rotation changes E-W to N-S, severing the direct bridge.
      expect(grid.rotateTile(2, 5)).toBe(true);

      // Rotating (2,5) alone keeps cooling intact via indirect path
      let powerMap = grid.solvePowerFlow();
      expect(powerMap.reactorCooled).toBe(true);
      expect(powerMap.reactorCoolantPath).not.toBeNull();

      // Now sever indirect bypasses (North, South, and West via (3,2))
      grid.rotateTile(1, 4);
      grid.rotateTile(3, 3);
      grid.rotateTile(3, 2);

      powerMap = grid.solvePowerFlow();
      expect(powerMap.reactorCooled).toBe(false);
      expect(powerMap.reactorCoolantPath).toBeNull();

      // 1 more rotation on (2,5) restores it back to E-W direct bridge!
      expect(grid.rotateTile(2, 5)).toBe(true);

      powerMap = grid.solvePowerFlow();
      expect(powerMap.reactorCooled).toBe(true);
      expect(powerMap.reactorCoolantPath).not.toBeNull();
      expect(powerMap.reactorCoolantPath.cells[0]).toEqual([2, 10]);
      expect(powerMap.reactorCoolantPath.cells[powerMap.reactorCoolantPath.cells.length - 1]).toEqual([2, 3]);
      expect(powerMap.reactorCoolantPath.cells[powerMap.reactorCoolantPath.cells.length - 2]).toEqual([2, 4]);
    });

    it('disconnects reactor cooling when breaking bridge tile (2,5) and restores on repair', () => {
      grid.damageTile(2, 5);

      // Breaking (2,5) alone keeps cooling intact via indirect path
      let powerMap = grid.solvePowerFlow();
      expect(powerMap.reactorCooled).toBe(true);
      expect(powerMap.reactorCoolantPath).not.toBeNull();

      // Sever indirect bypasses (North, South, and West via (3,2))
      grid.rotateTile(1, 4);
      grid.rotateTile(3, 3);
      grid.rotateTile(3, 2);

      powerMap = grid.solvePowerFlow();
      expect(powerMap.reactorCooled).toBe(false);
      expect(powerMap.reactorCoolantPath).toBeNull();

      // Repairing (2,5) restores direct bridge
      grid.repairTile(2, 5);

      powerMap = grid.solvePowerFlow();
      expect(powerMap.reactorCooled).toBe(true);
      expect(powerMap.reactorCoolantPath).not.toBeNull();
      expect(powerMap.reactorCoolantPath.cells[0]).toEqual([2, 10]);
      expect(powerMap.reactorCoolantPath.cells[powerMap.reactorCoolantPath.cells.length - 1]).toEqual([2, 3]);
      expect(powerMap.reactorCoolantPath.cells[powerMap.reactorCoolantPath.cells.length - 2]).toEqual([2, 4]);
    });

    it('disconnects reactor cooling when coolant node (2,10) is broken or offline and restores on repair', () => {
      grid.damageTile(2, 10);

      let powerMap = grid.solvePowerFlow();
      expect(powerMap.coolantOnline).toBe(false);
      expect(powerMap.reactorCooled).toBe(false);
      expect(powerMap.reactorCoolantPath).toBeNull();

      grid.repairTile(2, 10);

      powerMap = grid.solvePowerFlow();
      expect(powerMap.coolantOnline).toBe(true);
      expect(powerMap.reactorCooled).toBe(true);
      expect(powerMap.reactorCoolantPath).not.toBeNull();
      expect(powerMap.reactorCoolantPath.cells[0]).toEqual([2, 10]);
      expect(powerMap.reactorCoolantPath.cells[powerMap.reactorCoolantPath.cells.length - 1]).toEqual([2, 3]);
    });

    it('disconnects reactor cooling when reactor node (2,3) is broken or offline and restores on repair', () => {
      grid.damageTile(2, 3);

      let powerMap = grid.solvePowerFlow();
      expect(powerMap.reactorOnline).toBe(false);
      expect(powerMap.reactorCooled).toBe(false);
      expect(powerMap.reactorCoolantPath).toBeNull();

      grid.repairTile(2, 3);

      powerMap = grid.solvePowerFlow();
      expect(powerMap.reactorOnline).toBe(true);
      expect(powerMap.reactorCooled).toBe(true);
      expect(powerMap.reactorCoolantPath).not.toBeNull();
    });

    it('disables reactor cooling under EMP blast on (2,5) with 8.0s duration and auto-recovers after dt > 8.0s', () => {
      // The (9,3) T tile opens a West cooling route into the reactor outside the EMP radius, so break it first
      grid.damageTile(9, 3);

      // Apply 8.0s EMP blast centered on conduit (2, 5) which disables the Row 2 bridge
      grid.applyEmpBlast(2, 5, 8.0);

      // Immediate tick (dt = 0): EMP active, cooling severed
      let powerMap = grid.solvePowerFlow(undefined, 0);
      expect(grid.getTile(2, 5).empTimer).toBe(8.0);
      expect(powerMap.reactorCooled).toBe(false);
      expect(powerMap.reactorCoolantPath).toBeNull();

      // Tick dt = 4.0s (still 4.0s remaining): still disabled
      powerMap = grid.solvePowerFlow(undefined, 4.0);
      expect(grid.getTile(2, 5).empTimer).toBeCloseTo(4.0, 2);
      expect(powerMap.reactorCooled).toBe(false);
      expect(powerMap.reactorCoolantPath).toBeNull();

      // Tick dt = 4.5s (total elapsed 8.5s > 8.0s): empTimer reaches 0 and auto-recovers
      powerMap = grid.solvePowerFlow(undefined, 4.5);
      expect(grid.getTile(2, 5).empTimer).toBe(0);
      expect(powerMap.reactorCooled).toBe(true);
      expect(powerMap.reactorCoolantPath).not.toBeNull();
      expect(powerMap.reactorCoolantPath.cells[0]).toEqual([2, 10]);
      expect(powerMap.reactorCoolantPath.cells[powerMap.reactorCoolantPath.cells.length - 1]).toEqual([2, 3]);
    });

    it('coolant reaches reactor via indirect North (N) intake when direct Row 2 bridge is broken', () => {
      // Break direct Row 2 bridge tile (2,4)
      grid.damageTile(2, 4);

      const powerMap = grid.solvePowerFlow();
      expect(powerMap.reactorCooled).toBe(true);
      expect(powerMap.reactorCoolantPath).not.toBeNull();
      const cells = powerMap.reactorCoolantPath.cells;
      expect(cells[0]).toEqual([2, 10]);
      expect(cells[cells.length - 1]).toEqual([2, 3]);
      expect(cells[cells.length - 2]).toEqual([1, 3]);
      // Direct bridge tile (2,4) is NOT in the path
      expect(cells.some(c => c[0] === 2 && c[1] === 4)).toBe(false);

      const directTrace = grid.traceCoolantToReactor();
      expect(directTrace.connected).toBe(true);
      expect(directTrace.path.cells[directTrace.path.cells.length - 2]).toEqual([1, 3]);
    });

    it('coolant reaches reactor via indirect South (S) intake when East and North paths are severed', () => {
      grid.damageTile(2, 4); // sever East
      grid.damageTile(1, 3); // sever North

      const powerMap = grid.solvePowerFlow();
      expect(powerMap.reactorCooled).toBe(true);
      expect(powerMap.reactorCoolantPath).not.toBeNull();
      const cells = powerMap.reactorCoolantPath.cells;
      expect(cells[0]).toEqual([2, 10]);
      expect(cells[cells.length - 1]).toEqual([2, 3]);
      expect(cells[cells.length - 2]).toEqual([3, 3]);

      const directTrace = grid.traceCoolantToReactor();
      expect(directTrace.connected).toBe(true);
      expect(directTrace.path.cells[directTrace.path.cells.length - 2]).toEqual([3, 3]);
    });

    it('coolant reaches reactor via indirect West (W) intake when East, North, and South paths are severed', () => {
      grid.damageTile(2, 4); // sever East
      grid.damageTile(1, 3); // sever North
      grid.damageTile(3, 3); // sever South

      // Rotate pipes to complete West loop around to (2,2) -> (2,3)
      for (let i = 0; i < 2; i++) grid.rotateTile(9, 7);
      for (let i = 0; i < 3; i++) grid.rotateTile(8, 3);
      for (let i = 0; i < 1; i++) grid.rotateTile(8, 4);

      const powerMap = grid.solvePowerFlow();
      expect(powerMap.reactorCooled).toBe(true);
      expect(powerMap.reactorCoolantPath).not.toBeNull();
      const cells = powerMap.reactorCoolantPath.cells;
      expect(cells[0]).toEqual([2, 10]);
      expect(cells[cells.length - 1]).toEqual([2, 3]);
      expect(cells[cells.length - 2]).toEqual([2, 2]);

      const directTrace = grid.traceCoolantToReactor();
      expect(directTrace.connected).toBe(true);
      expect(directTrace.path.cells[directTrace.path.cells.length - 2]).toEqual([2, 2]);

      // Invariant: traceResourcePaths does not enter (2,3) for external system reachability
      const coolantRes = grid.traceResourcePaths(grid.coolantPos, grid.reactorPos);
      expect(coolantRes.reachableTiles.has('2,3')).toBe(false);
    });

    it('disconnects cooling when all paths (direct and indirect) to reactor are severed', () => {
      grid.damageTile(2, 4); // East
      grid.damageTile(1, 3); // North
      grid.damageTile(3, 3); // South
      grid.damageTile(2, 2); // West (the (9,3) T tile feeds a West route via (3,1) -> (3,2) -> (2,2))

      const powerMap = grid.solvePowerFlow();
      expect(powerMap.reactorCooled).toBe(false);
      expect(powerMap.reactorCoolantPath).toBeNull();

      const directTrace = grid.traceCoolantToReactor();
      expect(directTrace).toEqual({ connected: false, path: null });
    });

    it('explicit reactorTile.coolantPort override restricts intake to specified port', () => {
      // Sever direct East bridge (2,4); North and South indirect paths remain intact
      grid.damageTile(2, 4);
      expect(grid.traceCoolantToReactor().connected).toBe(true);

      // Setting explicit coolantPort = 'E' restricts intake to East, which is severed
      grid.getTile(2, 3).coolantPort = 'E';
      expect(grid.traceCoolantToReactor().connected).toBe(false);
      expect(grid.solvePowerFlow().reactorCooled).toBe(false);

      // Setting explicit coolantPort = 'N' matches the intact North path
      grid.getTile(2, 3).coolantPort = 'N';
      expect(grid.traceCoolantToReactor().connected).toBe(true);
      expect(grid.solvePowerFlow().reactorCooled).toBe(true);

      // Removing override restores default behavior (any open port allowed)
      delete grid.getTile(2, 3).coolantPort;
      expect(grid.traceCoolantToReactor().connected).toBe(true);
      expect(grid.solvePowerFlow().reactorCooled).toBe(true);
    });
  });

  describe('9. Reactor Output Pool Limit (8.80 = 80% x 11) & Priority Water-Filling', () => {
    it('defines canonical constants BASE_RESOURCE_POOL === 8.8 and per-hull HULL_REACTOR_CAPS (12.8 on dreadnought)', () => {
      expect(BASE_RESOURCE_POOL).toBe(8.8);
      expect(HULL_REACTOR_CAPS.corvette).toBe(8.8);
      expect(HULL_REACTOR_CAPS.frigate).toBe(8.8);
      expect(HULL_REACTOR_CAPS.dreadnought).toBe(12.8);

      expect(new ConduitGrid10x10('corvette').defaultReactorCap).toBe(8.8);
      expect(new ConduitGrid10x10('frigate').defaultReactorCap).toBe(8.8);
      expect(new ConduitGrid10x10('dreadnought').defaultReactorCap).toBe(12.8);
    });

    it('11 systems with 2+ sides connected and 0 boosts -> every system gets exact 0.8, totalPower === 8.8, poolLimited === true', () => {
      const sideCounts11 = {};
      for (const k of SUBSYSTEM_NODES) {
        sideCounts11[k] = 2;
      }

      const alloc = allocatePowerPool(sideCounts11, 8.8, new Set());
      expect(alloc.reactorPoolCap).toBe(8.8);
      expect(alloc.reactorOutputUsed).toBe(8.8);
      expect(alloc.reactorPoolRemaining).toBe(0);

      for (const k of SUBSYSTEM_NODES) {
        expect(alloc[k]).toBe(0.8);
        expect(alloc.powerCaps[k]).toBe(1.0);
      }

      // End-to-end grid test
      const testGrid = new ConduitGrid10x10('frigate');
      testGrid.traceResourcePaths = (src, forb) => {
        if (src.row === 2 && src.col === 3) {
          return {
            sideReached: { N: new Set(SUBSYSTEM_NODES), E: new Set(SUBSYSTEM_NODES), S: new Set(), W: new Set() },
            sideCounts: sideCounts11,
            reached: new Set(SUBSYSTEM_NODES),
            reachableTiles: new Set(),
            paths: {},
          };
        }
        return {
          sideReached: { N: new Set(), E: new Set(), S: new Set(), W: new Set() },
          sideCounts: SUBSYSTEM_NODES.reduce((acc, k) => { acc[k] = 0; return acc; }, {}),
          reached: new Set(),
          reachableTiles: new Set(),
          paths: {},
        };
      };

      const powerMap = testGrid.solvePowerFlow();
      expect(powerMap.reactorBasePool).toBe(8.8);
      expect(powerMap.reactorPoolCap).toBe(8.8);
      expect(powerMap.reactorOutputUsed).toBe(8.8);
      expect(powerMap.totalPower).toBe(8.8);
      expect(powerMap.reactorPoolRemaining).toBe(0);
      expect(powerMap.poolLimited).toBe(true);

      for (const k of SUBSYSTEM_NODES) {
        expect(powerMap[k]).toBe(0.8);
      }
    });

    it('coolant with 11 systems on 2+ sides (plus boosted) -> 1.0 nominal, 1.2 boosted (totalCoolant > 8.8, NOT capped by reactor limit)', () => {
      const sideCounts11 = {};
      for (const k of SUBSYSTEM_NODES) {
        sideCounts11[k] = 2;
      }

      const testGrid = new ConduitGrid10x10('frigate');
      testGrid.setSystemBoost('main_drive', true);
      testGrid.setSystemBoost('weapons_laser', true);

      testGrid.traceResourcePaths = (src, forb) => {
        return {
          sideReached: { N: new Set(SUBSYSTEM_NODES), E: new Set(SUBSYSTEM_NODES), S: new Set(), W: new Set() },
          sideCounts: sideCounts11,
          reached: new Set(SUBSYSTEM_NODES),
          reachableTiles: new Set(),
          paths: {},
        };
      };

      const powerMap = testGrid.solvePowerFlow();
      // Power is capped at 8.8
      expect(powerMap.totalPower).toBeCloseTo(8.8, 5);
      expect(powerMap.poolLimited).toBe(true);

      // Coolant has NO pool limit, and is capped at 1.0 per system even when boosted: 11 * 1.0 = 11.0 > 8.8
      expect(powerMap.coolantMap.main_drive).toBe(1.0);
      expect(powerMap.coolantMap.weapons_laser).toBe(1.0);
      expect(powerMap.coolantMap.weapons_flak).toBe(1.0);
      expect(powerMap.totalCoolant).toBe(11);
      expect(powerMap.totalCoolant).toBeGreaterThan(8.8);
    });

    it('priority boost + water-filling: 2 boosted (2+ sides) get 1.2, 9 unboosted (2+ sides) get cleanFloat(6.4 / 9)', () => {
      const sideCounts11 = {};
      for (const k of SUBSYSTEM_NODES) {
        sideCounts11[k] = 2;
      }
      const boosted2 = new Set(['main_drive', 'weapons_railgun']);

      const alloc = allocatePowerPool(sideCounts11, 8.8, boosted2);
      expect(alloc.main_drive).toBe(1.2);
      expect(alloc.weapons_railgun).toBe(1.2);

      const expectedUnboosted = cleanFloat(6.4 / 9);
      for (const k of SUBSYSTEM_NODES) {
        if (!boosted2.has(k)) {
          expect(alloc[k]).toBe(expectedUnboosted);
        }
      }

      expect(alloc.reactorPoolCap).toBe(8.8);
      expect(alloc.reactorOutputUsed).toBeCloseTo(8.8, 5);
      expect(alloc.reactorPoolRemaining).toBeCloseTo(0, 5);
    });

    it('1 boosted on 1 side (cap = 0.70) + 10 unboosted on 2+ sides -> 1-side boosted gets 0.70, remaining 8.10 splits across 10 unboosted (0.81 each), totalPower === 8.8', () => {
      const sideCounts = {};
      sideCounts.weapons_flak = 1; // 1 side -> cap is 0.70 even if boosted
      for (const k of SUBSYSTEM_NODES) {
        if (k !== 'weapons_flak') sideCounts[k] = 2; // 2+ sides -> cap is 1.00
      }

      const boosted1 = new Set(['weapons_flak']);
      const alloc = allocatePowerPool(sideCounts, 8.8, boosted1);

      // weapons_flak gets 0.70 without consuming 1.20
      expect(alloc.weapons_flak).toBe(0.70);
      expect(alloc.powerCaps.weapons_flak).toBe(0.70);

      // Remaining 8.10 / 10 = 0.81 each
      for (const k of SUBSYSTEM_NODES) {
        if (k !== 'weapons_flak') {
          expect(alloc[k]).toBe(0.81);
          expect(alloc.powerCaps[k]).toBe(1.00);
        }
      }

      expect(alloc.reactorOutputUsed).toBe(8.8);
      expect(alloc.reactorPoolRemaining).toBe(0);
    });

    it('disconnected boosted (0 sides) gets 0 and consumes no pool', () => {
      const sideCounts = {};
      sideCounts.weapons_flak = 0; // Disconnected
      for (const k of SUBSYSTEM_NODES) {
        if (k !== 'weapons_flak') sideCounts[k] = 2; // 2+ sides -> 1.00 cap
      }

      const boosted1 = new Set(['weapons_flak']);
      const alloc = allocatePowerPool(sideCounts, 8.8, boosted1);

      expect(alloc.weapons_flak).toBe(0);
      expect(alloc.powerCaps.weapons_flak).toBe(0);

      // Remaining 8.80 / 10 = 0.88 each
      for (const k of SUBSYSTEM_NODES) {
        if (k !== 'weapons_flak') {
          expect(alloc[k]).toBe(0.88);
        }
      }

      expect(alloc.reactorOutputUsed).toBe(8.8);
      expect(alloc.reactorPoolRemaining).toBe(0);
    });

    it('over-saturated heterogeneous boosted group: 2 at 1 side + 7 at 2+ sides -> 0.70 each for the 2, cleanFloat(7.4 / 7) each for the 7, 0 for unboosted, totalPower === 8.8', () => {
      const sideCounts = {};
      sideCounts.weapons_flak = 1;
      sideCounts.rcs_thrusters = 1;
      for (const k of SUBSYSTEM_NODES) {
        if (k !== 'weapons_flak' && k !== 'rcs_thrusters') sideCounts[k] = 2;
      }

      // 9 boosted systems total: 2 at 1 side, 7 at 2+ sides
      const boosted9 = new Set([
        'weapons_flak',
        'rcs_thrusters',
        'shields_fore',
        'shields_aft',
        'shields_port',
        'shields_starboard',
        'weapons_laser',
        'weapons_railgun',
        'main_drive',
      ]);
      // 2 unboosted systems: weapons_torpedo, hyperspace

      const alloc = allocatePowerPool(sideCounts, 8.8, boosted9);

      expect(alloc.weapons_flak).toBe(0.70);
      expect(alloc.rcs_thrusters).toBe(0.70);

      const expected7 = cleanFloat(7.4 / 7);
      for (const k of boosted9) {
        if (k !== 'weapons_flak' && k !== 'rcs_thrusters') {
          expect(alloc[k]).toBe(expected7);
        }
      }

      // Unboosted receive 0
      expect(alloc.weapons_torpedo).toBe(0);
      expect(alloc.hyperspace).toBe(0);

      expect(alloc.reactorOutputUsed).toBeCloseTo(8.8, 5);
      expect(alloc.reactorPoolRemaining).toBeCloseTo(0, 5);
    });

    it('capacitor surge: 1 discharging capacitor sets reactorPoolCap === 10.8; 2 discharging capacitors set 12.8; disconnecting/expiring drops back to 8.8', () => {
      const capGrid = new ConduitGrid10x10('frigate', { engineer: 'capacitor_batteries' });

      // Default baseline: no surge
      let powerMap = capGrid.solvePowerFlow();
      expect(powerMap.reactorBasePool).toBe(8.8);
      expect(powerMap.reactorPoolCap).toBe(8.8);
      expect(powerMap.capacitorSurgingCount).toBe(0);

      // Discharge 1 capacitor at (3, 4)
      expect(capGrid.dischargeCapacitor(3, 4)).toBe(true);
      powerMap = capGrid.solvePowerFlow(undefined, 0);
      expect(powerMap.capacitorSurgingCount).toBe(1);
      expect(powerMap.reactorPoolCap).toBe(10.8);

      // Discharge 2nd capacitor at (4, 4)
      expect(capGrid.dischargeCapacitor(4, 4)).toBe(true);
      powerMap = capGrid.solvePowerFlow(undefined, 0);
      expect(powerMap.capacitorSurgingCount).toBe(2);
      expect(powerMap.reactorPoolCap).toBe(12.8);

      // Disconnect / damage 1 capacitor at (4, 4) -> drops back to 1 surging (10.8)
      capGrid.damageTile(4, 4);
      powerMap = capGrid.solvePowerFlow(undefined, 0);
      expect(powerMap.capacitorSurgingCount).toBe(1);
      expect(powerMap.reactorPoolCap).toBe(10.8);

      // Disconnect / damage remaining capacitor at (3, 4) -> drops back to 0 surging (8.8)
      capGrid.damageTile(3, 4);
      powerMap = capGrid.solvePowerFlow(undefined, 0);
      expect(powerMap.capacitorSurgingCount).toBe(0);
      expect(powerMap.reactorPoolCap).toBe(8.8);
    });

    it('matches the updated 14x10 diagram tiles in rows 3-5 while preserving 11/11 Power and 11/11 Coolant reachability', () => {
      expect(DEFAULT_GRID_LAYOUT[3][6]).toBe('E0');
      expect(DEFAULT_GRID_LAYOUT[3][7]).toBe('S1');
      expect(DEFAULT_GRID_LAYOUT[3][9]).toBe('E2');
      expect(DEFAULT_GRID_LAYOUT[4][4]).toBe('S1');
      expect(DEFAULT_GRID_LAYOUT[4][6]).toBe('S0');
      expect(DEFAULT_GRID_LAYOUT[4][7]).toBe('E3');
      expect(DEFAULT_GRID_LAYOUT[4][8]).toBe('X');
      expect(DEFAULT_GRID_LAYOUT[4][11]).toBe('E3');
      expect(DEFAULT_GRID_LAYOUT[4][12]).toBe('X');
      expect(DEFAULT_GRID_LAYOUT[5][6]).toBe('E3');
      expect(DEFAULT_GRID_LAYOUT[5][7]).toBe('E3');

      expect(grid.getTile(4, 4).type).toBe('straight');
      expect(grid.getTile(4, 6).type).toBe('straight');
      expect(grid.getTile(4, 8).type).toBe('cross_bridge');
      expect(grid.getTile(3, 7).type).toBe('straight');
      expect(grid.getTile(3, 7).orientation).toBe(1);

      const powerMap = grid.solvePowerFlow();
      expect(powerMap.powerConnectedCount).toBe(11);
      expect(powerMap.coolantConnectedCount).toBe(11);
      expect(powerMap.reactorCooled).toBe(true);
    });

    it('has no blank tiles in the default layout', () => {
      for (const row of DEFAULT_GRID_LAYOUT) {
        for (const code of row) {
          expect(code).not.toBe('.');
        }
      }
    });

    it('strictly bounds totalPower <= reactorPoolCap across 0..11 boosted systems on a full 2+-side topology while keeping coolant uncapped', () => {
      const testGrid = new ConduitGrid10x10('frigate');
      expect(testGrid.rotateTile(1, 2)).toBe(true);

      const baseline = testGrid.solvePowerFlow();
      for (const k of SUBSYSTEM_NODES) {
        expect(baseline.powerSides[k]).toBeGreaterThanOrEqual(2);
        expect(baseline.coolantSides[k]).toBeGreaterThanOrEqual(2);
      }

      for (let b = 0; b <= SUBSYSTEM_NODES.length; b++) {
        testGrid.clearBoosts();
        const boosted = new Set(SUBSYSTEM_NODES.slice(0, b));
        for (const k of boosted) {
          testGrid.setSystemBoost(k, true);
        }

        const pm = testGrid.solvePowerFlow();
        expect(pm.reactorPoolCap).toBe(8.8);
        expect(pm.totalPower).toBeLessThanOrEqual(pm.reactorPoolCap);
        expect(pm.reactorOutputUsed).toBeLessThanOrEqual(pm.reactorPoolCap);
        expect(pm.totalPower).toBeCloseTo(8.8, 5);
        expect(pm.reactorOutputUsed).toBeCloseTo(8.8, 5);
        expect(pm.reactorPoolRemaining).toBeCloseTo(0, 5);
        expect(pm.poolLimited).toBe(true);

        if (b >= 1 && b <= 7) {
          const expectedUnboosted = cleanFloat((8.8 - 1.2 * b) / (11 - b));
          for (const k of SUBSYSTEM_NODES) {
            expect(pm[k]).toBe(boosted.has(k) ? 1.2 : expectedUnboosted);
          }
        } else if (b >= 8) {
          const expectedBoosted = cleanFloat(8.8 / b);
          expect(expectedBoosted).toBeLessThan(1.2);
          for (const k of SUBSYSTEM_NODES) {
            expect(pm[k]).toBe(boosted.has(k) ? expectedBoosted : 0);
          }
        } else {
          for (const k of SUBSYSTEM_NODES) {
            expect(pm[k]).toBe(0.8);
          }
        }

        // Coolant remains uncapped by the reactor pool and capped at 1.0 per system across all 0..11 boosts
        for (const k of SUBSYSTEM_NODES) {
          expect(pm.coolantMap[k]).toBe(1.0);
        }
        expect(pm.totalCoolant).toBe(11);
      }
    });

    it('caps over-subscribed capacitor surges strictly within effective reactorPoolCap (10.8 and 12.8)', () => {
      const sideCounts11 = {};
      for (const k of SUBSYSTEM_NODES) {
        sideCounts11[k] = 2;
      }

      // 1 surging capacitor -> pool 10.8, 10 boosted (2+ sides) get 1.08 (< 1.2), 1 unboosted gets 0
      const boosted10 = new Set(SUBSYSTEM_NODES.slice(0, 10));
      const alloc1 = allocatePowerPool(sideCounts11, 10.8, boosted10, 1);
      expect(alloc1.reactorPoolCap).toBe(10.8);
      expect(alloc1.reactorOutputUsed).toBeLessThanOrEqual(10.8);
      expect(alloc1.reactorOutputUsed).toBe(10.8);
      expect(alloc1.reactorPoolRemaining).toBe(0);
      for (const k of SUBSYSTEM_NODES) {
        if (boosted10.has(k)) {
          expect(alloc1[k]).toBe(1.08);
          expect(alloc1[k]).toBeLessThan(1.2);
        } else {
          expect(alloc1[k]).toBe(0);
        }
      }

      // 2 surging capacitors -> pool 12.8, all 11 boosted get cleanFloat(12.8 / 11) (< 1.2)
      const boosted11 = new Set(SUBSYSTEM_NODES);
      const alloc2 = allocatePowerPool(sideCounts11, 12.8, boosted11, 2);
      expect(alloc2.reactorPoolCap).toBe(12.8);
      expect(alloc2.reactorOutputUsed).toBeLessThanOrEqual(12.8);
      expect(alloc2.reactorOutputUsed).toBe(12.8);
      expect(alloc2.reactorPoolRemaining).toBe(0);
      const expected11 = cleanFloat(12.8 / 11);
      expect(expected11).toBeLessThan(1.2);
      for (const k of SUBSYSTEM_NODES) {
        expect(alloc2[k]).toBe(expected11);
      }
    });
  });

  describe('Reactor & Coolant 4-port facility connections (portConnected / reactorPorts / coolantPorts)', () => {
    it('computes Turn-0 DEFAULT_GRID_LAYOUT port states for reactor (2,3) and coolant (2,10) and survives JSON serialization', () => {
      const grid = new ConduitGrid10x10('frigate');
      const pm = grid.solvePowerFlow();

      expect(pm.reactorPorts['2,3']).toEqual({ N: true, E: false, S: true, W: true });
      expect(pm.coolantPorts['2,10']).toEqual({ N: false, E: true, S: true, W: false });

      const roundTripped = JSON.parse(JSON.stringify(pm));
      expect(roundTripped.reactorPorts['2,3']).toEqual({ N: true, E: false, S: true, W: true });
      expect(roundTripped.coolantPorts['2,10']).toEqual({ N: false, E: true, S: true, W: false });
    });

    it('disconnecting a single port path flips only that port to false', () => {
      const grid = new ConduitGrid10x10('frigate');
      grid.damageTile(1, 3); // directly North of reactor (2,3)
      grid.damageTile(3, 10); // directly South of coolant (2,10)
      const pm = grid.solvePowerFlow();

      expect(pm.reactorPorts['2,3']).toEqual({ N: false, E: false, S: true, W: true });
      expect(pm.coolantPorts['2,10']).toEqual({ N: false, E: true, S: false, W: false });
    });

    it('does not mark a port connected on Corvette when its only reachable facility is disabled weapons_laser', () => {
      const buildLaserOnlyGrid = (hullClass) => {
        const g = new ConduitGrid10x10(hullClass);
        for (let r = 0; r < g.rows; r++) {
          for (let c = 0; c < g.cols; c++) {
            const t = g.tiles[r][c];
            if (t.type !== 'reactor' && t.type !== 'coolant') {
              t.type = 'empty';
              t.orientation = 0;
            }
          }
        }
        // Path from reactor (2,3) W port -> (2,2) E1 -> (3..6,2) S0 -> (7,2) E3 -> (7,1) S1 -> (7,0) S1 -> weapons_laser
        g.tiles[2][2] = { ...g.tiles[2][2], type: 'elbow', orientation: 1, status: 'nominal', empTimer: 0 };
        for (let r = 3; r <= 6; r++) {
          g.tiles[r][2] = { ...g.tiles[r][2], type: 'straight', orientation: 0, status: 'nominal', empTimer: 0 };
        }
        g.tiles[7][2] = { ...g.tiles[7][2], type: 'elbow', orientation: 3, status: 'nominal', empTimer: 0 };
        g.tiles[7][1] = { ...g.tiles[7][1], type: 'straight', orientation: 1, status: 'nominal', empTimer: 0 };
        g.tiles[7][0] = { ...g.tiles[7][0], type: 'straight', orientation: 1, status: 'nominal', empTimer: 0 };
        return g;
      };

      const frigatePm = buildLaserOnlyGrid('frigate').solvePowerFlow();
      expect(frigatePm.reactorPorts['2,3']).toEqual({ N: false, E: false, S: false, W: true });

      const corvettePm = buildLaserOnlyGrid('corvette').solvePowerFlow();
      expect(corvettePm.reactorPorts['2,3']).toEqual({ N: false, E: false, S: false, W: false });
    });

    it('broken or EMP-disabled reactor/coolant sets all 4 ports on that source to false', () => {
      const gBroken = new ConduitGrid10x10('frigate');
      gBroken.damageTile(2, 3);
      const pmBroken = gBroken.solvePowerFlow();
      expect(pmBroken.reactorPorts['2,3']).toEqual({ N: false, E: false, S: false, W: false });
      expect(pmBroken.coolantPorts['2,10']).toEqual({ N: false, E: true, S: true, W: false });

      const gEmp = new ConduitGrid10x10('frigate');
      gEmp.tiles[2][10].empTimer = 5.0;
      const pmEmp = gEmp.solvePowerFlow(null, 0);
      expect(pmEmp.coolantPorts['2,10']).toEqual({ N: false, E: false, S: false, W: false });
      expect(pmEmp.reactorPorts['2,3']).toEqual({ N: true, E: false, S: true, W: true });
    });
  });
});
