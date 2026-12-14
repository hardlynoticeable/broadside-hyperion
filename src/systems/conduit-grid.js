/**
 * BROADSIDE HYPERION â€” 10x10 Engineer Conduit Grid (Dual-Resource Dual-Path Architecture)
 *
 * Implements a strictly 10x10 rectangular matrix (100 tiles, rows 0..9, cols 0..9)
 * managing independent Power and Coolant distribution from internal source nodes
 * (Reactor at (2,3), Coolant at (2,6)) to 11 perimeter external starship subsystems
 * via BFS shortest-path graph traversals with dynamic baseline power/coolant redistribution
 * (8/11 â‰ˆ 72.7% full-load share, 100% share when <= 8 systems connected).
 */

export const GRID_ROWS = 10;
export const GRID_COLS = 14;

import { resolveHullKey, canonicalHullKey } from '../../shared/hulls/hull-registry.js';

export const TOTAL_EXTERNAL_SYSTEMS = 11;
export const BASELINE_SHARE_RATIO = 0.8;
export const SIDE_SUPPLY_RATIO = 0.70;
export const BASE_RESOURCE_POOL = Math.round((TOTAL_EXTERNAL_SYSTEMS * BASELINE_SHARE_RATIO) * 1e9) / 1e9;
export const CAPACITOR_SURGE_POOL = 2.0;
export const BOOST_TARGET_RATIO = 1.2;
export const NOMINAL_CAP_RATIO = 1.0;
export const REACTOR_MELTDOWN_SEC = 10.0;

/**
 * Exact 11 perimeter systems situated around the outside of the 14x10 border.
 */
export const EXTERNAL_SYSTEMS = [
  { key: 'weapons_flak', label: 'FLAK CANNONS', side: 'N', cells: [[0, 1], [0, 2]], droneAnchor: { row: 0, col: 1.5 } },
  { key: 'shields_fore', label: 'SHIELD FORE', side: 'N', cells: [[0, 6], [0, 7]], droneAnchor: { row: 0, col: 6.5 } },
  { key: 'rcs_thrusters', label: 'RCS THRUSTERS', side: 'N', cells: [[0, 11], [0, 12]], droneAnchor: { row: 0, col: 11.5 } },
  { key: 'shields_aft', label: 'SHIELD AFT', side: 'S', cells: [[9, 2], [9, 3]], droneAnchor: { row: 9, col: 2.5 } },
  { key: 'main_drive', label: 'MAIN DRIVE', side: 'S', cells: [[9, 10], [9, 11]], droneAnchor: { row: 9, col: 10.5 } },
  { key: 'weapons_torpedo', label: 'WPN TORPEDO', side: 'W', cells: [[1, 0], [2, 0]], droneAnchor: { row: 1.5, col: 0 } },
  { key: 'shields_port', label: 'SHIELD PORT', side: 'W', cells: [[4, 0], [5, 0]], droneAnchor: { row: 4.5, col: 0 } },
  { key: 'weapons_laser', label: 'WPN LASER', side: 'W', cells: [[7, 0], [8, 0]], droneAnchor: { row: 7.5, col: 0 } },
  { key: 'hyperspace', label: 'HYPERSPACE', side: 'E', cells: [[1, 13], [2, 13]], droneAnchor: { row: 1.5, col: 13 } },
  { key: 'shields_starboard', label: 'SHIELD STBD', side: 'E', cells: [[4, 13], [5, 13]], droneAnchor: { row: 4.5, col: 13 } },
  { key: 'weapons_railgun', label: 'WPN RAILGUN', side: 'E', cells: [[7, 13], [8, 13]], droneAnchor: { row: 7.5, col: 13 } },
];

export const SUBSYSTEM_NODES = EXTERNAL_SYSTEMS.map(s => s.key);

/**
 * Exact 11 perimeter systems for the Battlestar Galactica dual joined 21x11 conduit matrix
 * (same topology as the Yamato: two mirrored 10x11 sub-grids at cols 0..9 / 11..20, joined across col 10).
 * Port-side systems sit on the port (left) sub-grid, starboard-side systems on the starboard (right) sub-grid,
 * North = bow, South = stern. Every slot is one the Yamato's YAMATO_EXTERNAL_SYSTEMS also uses, so
 * DUAL_GRID_LAYOUT reaches all 11 systems on Turn 0.
 */
export const GALACTICA_EXTERNAL_SYSTEMS = [
  { key: 'weapons_laser_port_fwd', label: 'PORT FWD LAS', short: 'LSR PF', side: 'N', cells: [[0, 1], [0, 2]], droneAnchor: { row: 0, col: 1.5 } },
  { key: 'weapons_laser_fore', label: 'FORE HVY LAS', short: 'LSR FORE', side: 'N', cells: [[0, 7], [0, 8]], droneAnchor: { row: 0, col: 7.5 } },
  { key: 'rcs_thrusters', label: 'RCS THRUSTERS', short: 'RCS', side: 'N', cells: [[0, 12], [0, 13]], droneAnchor: { row: 0, col: 12.5 } },
  { key: 'weapons_laser_stbd_fwd', label: 'STBD FWD LAS', short: 'LSR SF', side: 'N', cells: [[0, 18], [0, 19]], droneAnchor: { row: 0, col: 18.5 } },
  { key: 'weapons_flak_port', label: 'PORT FLAK', short: 'FLAK PRT', side: 'W', cells: [[2, 0], [3, 0]], droneAnchor: { row: 2.5, col: 0 } },
  { key: 'weapons_laser_port_aft', label: 'PORT AFT LAS', short: 'LSR PA', side: 'W', cells: [[7, 0], [8, 0]], droneAnchor: { row: 7.5, col: 0 } },
  { key: 'weapons_flak_starboard', label: 'STBD FLAK', short: 'FLAK STB', side: 'E', cells: [[2, 20], [3, 20]], droneAnchor: { row: 2.5, col: 20 } },
  { key: 'weapons_laser_stbd_aft', label: 'STBD AFT LAS', short: 'LSR SA', side: 'E', cells: [[7, 20], [8, 20]], droneAnchor: { row: 7.5, col: 20 } },
  { key: 'weapons_torpedo', label: 'WPN TORPEDO', short: 'TORP', side: 'S', cells: [[10, 1], [10, 2]], droneAnchor: { row: 10, col: 1.5 } },
  { key: 'hyperspace', label: 'HYPERSPACE', short: 'HYPER', side: 'S', cells: [[10, 15], [10, 16]], droneAnchor: { row: 10, col: 15.5 } },
  { key: 'main_drive', label: 'MAIN DRIVE', short: 'DRIVE', side: 'S', cells: [[10, 18], [10, 19]], droneAnchor: { row: 10, col: 18.5 } },
];

export const GALACTICA_SUBSYSTEM_NODES = GALACTICA_EXTERNAL_SYSTEMS.map(s => s.key);

export const CONDUIT_TYPES = [
  'straight',
  'elbow',
  't_split',
  'cross_bridge',
];

export const HULL_REACTOR_CAPS = {
  rocinante: BASE_RESOURCE_POOL,
  nebulon_b: BASE_RESOURCE_POOL,
  yamato: 12.8,
  galactica: BASE_RESOURCE_POOL,
  nx01: BASE_RESOURCE_POOL,
};

export const DUAL_GRID_ROWS = 11;
export const DUAL_GRID_COLS = 21;
export const DUAL_GRID_BRIDGE_COL = 10;
export const DUAL_GRID_BRIDGE_ROWS = Object.freeze([2, 5, 8]);
export const YAMATO_TOTAL_EXTERNAL_SYSTEMS = 16;
export const YAMATO_BASE_RESOURCE_POOL = Math.round((YAMATO_TOTAL_EXTERNAL_SYSTEMS * BASELINE_SHARE_RATIO) * 1e9) / 1e9;
HULL_REACTOR_CAPS.yamato = YAMATO_BASE_RESOURCE_POOL;
/** Battlestar dual grid: 11 systems x 0.8 = 8.8 total (4.4 per online reactor). */
export const GALACTICA_BASE_RESOURCE_POOL = Math.round((GALACTICA_EXTERNAL_SYSTEMS.length * BASELINE_SHARE_RATIO) * 1e9) / 1e9;
HULL_REACTOR_CAPS.galactica = GALACTICA_BASE_RESOURCE_POOL;

export const DUAL_GRID_REACTOR_POSITIONS = Object.freeze([
  Object.freeze({ row: 3, col: 4 }),
  Object.freeze({ row: 3, col: 16 }),
]);

export const DUAL_GRID_COOLANT_POSITIONS = Object.freeze([
  Object.freeze({ row: 7, col: 4 }),
  Object.freeze({ row: 7, col: 16 }),
]);

export const DUAL_GRID_CAPACITOR_POSITIONS = Object.freeze([
  Object.freeze({ row: 5, col: 4 }),
  Object.freeze({ row: 5, col: 16 }),
]);

/**
 * 16 perimeter systems around the dual 10x11 joined matrix (Yamato and Galactica) (cols 0..9 and 11..20).
 */
export const YAMATO_EXTERNAL_SYSTEMS = [
  { key: 'weapons_laser_f1', label: 'LASER FORE 1', short: 'LSR F1', side: 'N', cells: [[0, 1], [0, 2]], droneAnchor: { row: 0, col: 1.5 } },
  { key: 'shields_fore', label: 'SHIELD FORE', short: 'SHD FORE', side: 'N', cells: [[0, 4], [0, 5]], droneAnchor: { row: 0, col: 4.5 } },
  { key: 'weapons_laser_f2', label: 'LASER FORE 2', short: 'LSR F2', side: 'N', cells: [[0, 7], [0, 8]], droneAnchor: { row: 0, col: 7.5 } },
  { key: 'weapons_laser_a1', label: 'LASER AFT 1', short: 'LSR A1', side: 'N', cells: [[0, 12], [0, 13]], droneAnchor: { row: 0, col: 12.5 } },
  { key: 'rcs_thrusters', label: 'RCS THRUSTERS', short: 'RCS', side: 'N', cells: [[0, 15], [0, 16]], droneAnchor: { row: 0, col: 15.5 } },
  { key: 'weapons_laser_a2', label: 'LASER AFT 2', short: 'LSR A2', side: 'N', cells: [[0, 18], [0, 19]], droneAnchor: { row: 0, col: 18.5 } },
  { key: 'weapons_flak_port', label: 'PORT FLAK', short: 'FLAK PRT', side: 'W', cells: [[2, 0], [3, 0]], droneAnchor: { row: 2.5, col: 0 } },
  { key: 'shields_port', label: 'SHIELD PORT', short: 'SHD PORT', side: 'W', cells: [[7, 0], [8, 0]], droneAnchor: { row: 7.5, col: 0 } },
  { key: 'weapons_flak_starboard', label: 'STBD FLAK', short: 'FLAK STB', side: 'E', cells: [[2, 20], [3, 20]], droneAnchor: { row: 2.5, col: 20 } },
  { key: 'shields_starboard', label: 'SHIELD STBD', short: 'SHD STBD', side: 'E', cells: [[7, 20], [8, 20]], droneAnchor: { row: 7.5, col: 20 } },
  { key: 'weapons_torpedo', label: 'WPN TORPEDO', short: 'TORP', side: 'S', cells: [[10, 1], [10, 2]], droneAnchor: { row: 10, col: 1.5 } },
  { key: 'weapons_laser_f3', label: 'LASER FORE 3', short: 'LSR F3', side: 'S', cells: [[10, 4], [10, 5]], droneAnchor: { row: 10, col: 4.5 } },
  { key: 'weapons_railgun', label: 'MAIN GUN', short: 'MAIN GUN', side: 'S', cells: [[10, 7], [10, 8]], droneAnchor: { row: 10, col: 7.5 } },
  { key: 'shields_aft', label: 'SHIELD AFT', short: 'SHD AFT', side: 'S', cells: [[10, 12], [10, 13]], droneAnchor: { row: 10, col: 12.5 } },
  { key: 'hyperspace', label: 'HYPERSPACE', short: 'HYPER', side: 'S', cells: [[10, 15], [10, 16]], droneAnchor: { row: 10, col: 15.5 } },
  { key: 'main_drive', label: 'MAIN DRIVE', short: 'DRIVE', side: 'S', cells: [[10, 18], [10, 19]], droneAnchor: { row: 10, col: 18.5 } },
];

export const YAMATO_SUBSYSTEM_NODES = YAMATO_EXTERNAL_SYSTEMS.map(s => s.key);

export const PORT_DIRECTIONS = ['N', 'E', 'S', 'W'];

export const OPPOSITE_DIR = {
  N: 'S',
  S: 'N',
  E: 'W',
  W: 'E',
};

export const DIR_OFFSETS = {
  N: { dr: -1, dc: 0 },
  S: { dr: 1, dc: 0 },
  E: { dr: 0, dc: 1 },
  W: { dr: 0, dc: -1 },
};

/**
 * Verified 14x10 (10 rows x 14 cols) default matrix matching the 14x10 conduit diagram.
 * Reactor (2,3) and Coolant (2,10) both reach 11/11 external systems on turn 0. The upside-down T at (9,3) joins the
 * bottom row, which also gives the reactor a west cooling route ((9,3) -> column 1 -> (3,2) -> (2,2) -> reactor W port)
 * in addition to the direct row-2 bridge and the north/south bypasses.
 */
export const DEFAULT_GRID_LAYOUT = [
  ['E3', 'S0', 'T2', 'T0', 'T1', 'T2', 'S0', 'T0', 'T1', 'T1', 'T2', 'E0', 'T1', 'E2'],
  ['E1', 'T2', 'E0', 'T1', 'E3', 'E0', 'S1', 'E3', 'E3', 'E2', 'E0', 'T3', 'T2', 'E0'],
  ['E3', 'E0', 'X',  'REC', 'S1', 'S1', 'S1', 'S1', 'S1', 'S1', 'COL', 'X',  'T2', 'S0'],
  ['E1', 'T1', 'T3', 'E0', 'T1', 'T1', 'E0', 'S1', 'S1', 'E2', 'S0',  'S1', 'T3', 'E2'],
  ['E3', 'X',  'E0', 'S0', 'S1', 'S0', 'S0', 'E3', 'X',  'S1', 'S0',  'E3', 'X',  'T0'],
  ['E1', 'T2', 'E0', 'E0', 'T1', 'T2', 'E3', 'E3', 'T1', 'T3', 'T2',  'E3', 'T1', 'T3'],
  ['S0', 'X',  'E2', 'T3', 'E1', 'T0', 'T1', 'E0', 'S0', 'X',  'T1',  'E0', 'X',  'S0'],
  ['T1', 'X',  'T3', 'T1', 'S0', 'T0', 'S0', 'S0', 'S0', 'E0', 'S0',  'S0', 'S0', 'E3'],
  ['E2', 'X',  'E0', 'E1', 'T0', 'S0', 'T3', 'T1', 'X',  'S1', 'T3',  'E2', 'X',  'T1'],
  ['E2', 'T0', 'T1', 'T3', 'T3', 'T2', 'S1', 'E1', 'E3', 'S0', 'T1',  'S0', 'E0', 'E3'],
];

/**
 * Left 10x11 sub-grid for the dual joined matrix (Yamato and Galactica).
 * Mirrors horizontally across col 10 (where rows 2, 5, 8 have straight E-W bridge tiles 'S1' and
 * remaining rows are 'V' void cells). On Turn 0, every external system receives 1 side power
 * and 1 side coolant, and both Reactors are cooled.
 */
const DUAL_GRID_LEFT_LAYOUT = [
  ['E1', 'T3', 'T3', 'T2', 'T3', 'T3', 'S1', 'T3', 'T3', 'E2'],
  ['T0', 'X',  'T1', 'T2', 'T0', 'T1', 'X',  'T1', 'X',  'T2'],
  ['T2', 'T1', 'E3', 'E2', 'T3', 'T0', 'T3', 'E1', 'T1', 'T2'],
  ['T2', 'X',  'T1', 'T1', 'REC', 'T1', 'X',  'T2', 'T0', 'T2'],
  ['T0', 'E3', 'T0', 'E2', 'S0', 'T0', 'E3', 'T0', 'E1', 'T2'],
  ['T0', 'T3', 'X',  'T2', 'X',  'T0', 'X',  'T3', 'T1', 'T2'],
  ['T0', 'E2', 'T0', 'E3', 'S0', 'T0', 'E2', 'T0', 'E0', 'T2'],
  ['T2', 'X',  'T3', 'T3', 'COL', 'T3', 'X',  'T2', 'T0', 'T2'],
  ['T2', 'T3', 'E2', 'E3', 'T1', 'T0', 'T1', 'E0', 'T3', 'T2'],
  ['T0', 'X',  'T3', 'T2', 'T0', 'T3', 'X',  'T3', 'X',  'T2'],
  ['E0', 'T1', 'T1', 'T2', 'T1', 'T1', 'S1', 'T1', 'T1', 'E3'],
];

const MIRROR_CELL_MAP = {
  E0: 'E3',
  E3: 'E0',
  E1: 'E2',
  E2: 'E1',
  T0: 'T2',
  T2: 'T0',
};

function mirrorDualGridCell(code) {
  return MIRROR_CELL_MAP[code] || code;
}

export const DUAL_GRID_LAYOUT = DUAL_GRID_LEFT_LAYOUT.map((leftRow, r) => [
  ...leftRow,
  DUAL_GRID_BRIDGE_ROWS.includes(r) ? 'S1' : 'V',
  ...Array.from({ length: 10 }, (_, c) => mirrorDualGridCell(leftRow[9 - c])),
]);

// Dual-grid hulls build their own config (fresh object per call); every other hull uses the single 14x10 grid.
const DUAL_GRID_CONFIG_BUILDERS = {
  yamato: () => ({
    isDualGrid: true,
    rows: DUAL_GRID_ROWS,
    cols: DUAL_GRID_COLS,
    bridgeCol: DUAL_GRID_BRIDGE_COL,
    bridgeRows: DUAL_GRID_BRIDGE_ROWS,
    layout: DUAL_GRID_LAYOUT,
    externalSystems: YAMATO_EXTERNAL_SYSTEMS,
    subsystemNodes: YAMATO_SUBSYSTEM_NODES,
    reactorPositions: DUAL_GRID_REACTOR_POSITIONS,
    coolantPositions: DUAL_GRID_COOLANT_POSITIONS,
    capacitorPositions: DUAL_GRID_CAPACITOR_POSITIONS,
    baseResourcePool: YAMATO_BASE_RESOURCE_POOL,
  }),
  galactica: () => ({
    isDualGrid: true,
    rows: DUAL_GRID_ROWS,
    cols: DUAL_GRID_COLS,
    bridgeCol: DUAL_GRID_BRIDGE_COL,
    bridgeRows: DUAL_GRID_BRIDGE_ROWS,
    layout: DUAL_GRID_LAYOUT,
    externalSystems: GALACTICA_EXTERNAL_SYSTEMS,
    subsystemNodes: GALACTICA_SUBSYSTEM_NODES,
    reactorPositions: DUAL_GRID_REACTOR_POSITIONS,
    coolantPositions: DUAL_GRID_COOLANT_POSITIONS,
    capacitorPositions: DUAL_GRID_CAPACITOR_POSITIONS,
    baseResourcePool: GALACTICA_BASE_RESOURCE_POOL,
  }),
};

/**
 * Returns the conduit matrix topology specification for a hull class.
 * @param {string} hullClass
 */
export function getGridConfigForHull(hullClass = 'nebulon_b') {
  const build = DUAL_GRID_CONFIG_BUILDERS[resolveHullKey(hullClass, null)];
  if (build) return build();
  return {
    isDualGrid: false,
    rows: GRID_ROWS,
    cols: GRID_COLS,
    bridgeCol: null,
    bridgeRows: null,
    layout: DEFAULT_GRID_LAYOUT,
    externalSystems: EXTERNAL_SYSTEMS,
    subsystemNodes: SUBSYSTEM_NODES,
    reactorPositions: [{ row: 2, col: 3 }],
    coolantPositions: [{ row: 2, col: 10 }],
    capacitorPositions: [{ row: 3, col: 4 }, { row: 4, col: 4 }],
    baseResourcePool: BASE_RESOURCE_POOL,
  };
}

const NO_SHIELD_SYSTEMS = ['shields_fore', 'shields_aft', 'shields_port', 'shields_starboard'];

// Disabled systems per canonical hull id; other hulls disable nothing.
const HULL_DISABLED_SYSTEMS = {
  rocinante: ['weapons_laser', 'hyperspace', ...NO_SHIELD_SYSTEMS],
  nx01: ['weapons_flak', 'weapons_railgun', ...NO_SHIELD_SYSTEMS],
};

/**
 * Systems a hull does not have (skipped by routing, boosts and drones).
 * @param {string} hullClass
 * @returns {string[]}
 */
export function getDisabledSystemsForHull(hullClass) {
  const list = HULL_DISABLED_SYSTEMS[resolveHullKey(hullClass, null)];
  return list ? [...list] : [];
}

/**
 * Parses shorthand string cell code into { type, orientation }
 * @param {string} code
 * @returns {{ type: string, orientation: number }}
 */
export function parseLayoutCell(code) {
  if (!code || code === '.') {
    return { type: 'empty', orientation: 0 };
  }
  if (code === 'V' || code === 'VOID') {
    return { type: 'void', orientation: 0 };
  }
  if (code === 'REC') {
    return { type: 'reactor', orientation: 0 };
  }
  if (code === 'COL') {
    return { type: 'coolant', orientation: 0 };
  }
  if (code === 'X') {
    return { type: 'cross_bridge', orientation: 0 };
  }
  const typeChar = code[0];
  const ori = parseInt(code.slice(1), 10) || 0;
  if (typeChar === 'S') return { type: 'straight', orientation: ori };
  if (typeChar === 'E') return { type: 'elbow', orientation: ori };
  if (typeChar === 'T') return { type: 't_split', orientation: ori };
  return { type: 'empty', orientation: 0 };
}

/**
 * Returns directional ports available on a tile based on type and orientation.
 * Broken tiles, void tiles, and EMP-disabled tiles return [] (blocking all conduction).
 * @param {object} tile
 * @returns {Array<string>} list of open port directions ['N', 'E', 'S', 'W']
 */
export function getTilePorts(tile) {
  if (!tile || !tile.type || tile.type === 'empty' || tile.type === 'void') return [];
  if (tile.status === 'broken' || (tile.empTimer && tile.empTimer > 0)) return [];

  switch (tile.type) {
    case 'straight':
      return (tile.orientation % 2 === 0) ? ['N', 'S'] : ['E', 'W'];
    case 'elbow': {
      const ori = ((tile.orientation % 4) + 4) % 4;
      if (ori === 0) return ['N', 'E'];
      if (ori === 1) return ['E', 'S'];
      if (ori === 2) return ['S', 'W'];
      return ['W', 'N'];
    }
    case 't_split': {
      const ori = ((tile.orientation % 4) + 4) % 4;
      if (ori === 0) return ['N', 'E', 'S'];
      if (ori === 1) return ['E', 'S', 'W'];
      if (ori === 2) return ['S', 'W', 'N'];
      return ['W', 'N', 'E'];
    }
    case 'cross_bridge':
    case 'reactor':
    case 'coolant':
    case 'capacitor':
      return ['N', 'E', 'S', 'W'];
    default:
      return [];
  }
}

/**
 * Rounds a floating-point value to 9 decimal places to eliminate IEEE 754 precision artifacts.
 * @param {number} val
 * @returns {number}
 */
export function cleanFloat(val) {
  if (typeof val !== 'number' || Number.isNaN(val)) return 0;
  const res = Math.round(val * 1e9) / 1e9;
  return Object.is(res, -0) ? 0 : res;
}

/**
 * Water-fills a finite resource budget across an array of items with individual caps.
 *
 * @param {Array<{ key: string, cap: number }>} items - Array of items with individual capacity limits
 * @param {number} budget - Resource budget to distribute
 * @param {Object<string, number>} outAllocations - Allocation object mutated in place
 * @returns {number} Unused remaining budget (cleanFloat)
 */
export function waterFillGroup(items, budget, outAllocations) {
  if (!items || items.length === 0) {
    return Math.max(0, cleanFloat(budget));
  }
  const active = items.filter(it => it && it.cap > 0);
  if (active.length === 0 || budget <= 0) {
    for (const it of items) {
      if (outAllocations && it && it.key && outAllocations[it.key] === undefined) {
        outAllocations[it.key] = 0;
      }
    }
    return Math.max(0, cleanFloat(budget));
  }

  const totalDemand = active.reduce((s, it) => s + it.cap, 0);
  if (totalDemand <= budget + 1e-9) {
    for (const it of active) {
      outAllocations[it.key] = cleanFloat(it.cap);
    }
    return Math.max(0, cleanFloat(budget - totalDemand));
  }

  const sorted = [...active].sort((a, b) => a.cap - b.cap);
  let remBudget = budget;
  for (let i = 0; i < sorted.length; i++) {
    const remCount = sorted.length - i;
    const evenShare = remBudget / remCount;
    if (sorted[i].cap <= evenShare + 1e-12) {
      outAllocations[sorted[i].key] = cleanFloat(sorted[i].cap);
      remBudget = Math.max(0, remBudget - sorted[i].cap);
    } else {
      for (let j = i; j < sorted.length; j++) {
        outAllocations[sorted[j].key] = Math.min(cleanFloat(sorted[j].cap), cleanFloat(evenShare));
      }
      return 0;
    }
  }
  return Math.max(0, cleanFloat(remBudget));
}

/**
 * Pure allocation helper to distribute a finite resource pool across connected perimeter systems,
 * prioritizing boosted systems up to boostTarget (1.20) and distributing remaining pool among unboosted systems.
 * Disconnected systems receive 0 and do not consume pool budget.
 *
 * @param {Set<string>|null} reachedSet - Set of connected subsystem keys
 * @param {number} totalPool - Available resource pool (e.g. 8.0)
 * @param {Set<string>|Array<string>|null} boostedSystems - Boosted subsystem keys
 * @param {number} [boostTarget=BOOST_TARGET_RATIO] - Target allocation for boosted systems (1.2)
 * @param {number} [nominalCap=NOMINAL_CAP_RATIO] - Maximum nominal cap for unboosted systems (1.0)
 * @param {Object<string, number>|null} [systemCaps=null] - Optional per-system capacity caps
 * @returns {{
 *   allocations: Object<string, number>,
 *   boostedShare: number,
 *   unboostedShare: number,
 *   boostedConnectedCount: number,
 *   unboostedConnectedCount: number
 * }}
 */
export function allocateResourcePool(
  reachedSet,
  totalPool,
  boostedSystems,
  boostTarget = BOOST_TARGET_RATIO,
  nominalCap = NOMINAL_CAP_RATIO,
  systemCaps = null,
  subsystemNodes = SUBSYSTEM_NODES
) {
  const nodes = Array.isArray(subsystemNodes) && subsystemNodes.length > 0 ? subsystemNodes : SUBSYSTEM_NODES;
  const isConnected = (key) => Boolean(reachedSet && reachedSet.has(key));
  const isBoosted = (key) => {
    if (!boostedSystems) return false;
    if (boostedSystems instanceof Set || typeof boostedSystems.has === 'function') {
      return boostedSystems.has(key);
    }
    if (Array.isArray(boostedSystems)) {
      return boostedSystems.includes(key);
    }
    return false;
  };

  let b = 0;
  let u = 0;
  for (const key of nodes) {
    if (isConnected(key)) {
      if (isBoosted(key)) {
        b++;
      } else {
        u++;
      }
    }
  }

  let boostedShare = 0;
  let unboostedShare = 0;

  if (totalPool <= 0 || b + u === 0) {
    boostedShare = 0;
    unboostedShare = 0;
  } else if (b === 0) {
    boostedShare = 0;
    unboostedShare = Math.min(nominalCap, totalPool / u);
  } else if (b * boostTarget <= totalPool) {
    boostedShare = boostTarget;
    const remPool = Math.max(0, totalPool - b * boostTarget);
    unboostedShare = u > 0 ? Math.min(nominalCap, remPool / u) : 0;
  } else {
    boostedShare = Math.min(boostTarget, totalPool / b);
    unboostedShare = 0;
  }

  const allocations = {};
  for (const key of nodes) {
    if (!isConnected(key)) {
      allocations[key] = 0;
    } else if (isBoosted(key)) {
      const cap = (systemCaps && typeof systemCaps[key] === 'number') ? systemCaps[key] : boostedShare;
      allocations[key] = cleanFloat(Math.min(cap, boostedShare));
    } else {
      const cap = (systemCaps && typeof systemCaps[key] === 'number') ? systemCaps[key] : unboostedShare;
      allocations[key] = cleanFloat(Math.min(cap, unboostedShare));
    }
  }

  return {
    allocations,
    boostedShare: cleanFloat(boostedShare),
    unboostedShare: cleanFloat(unboostedShare),
    boostedConnectedCount: b,
    unboostedConnectedCount: u,
  };
}

/**
 * Allocates power or coolant based on the number of conduit connection sides per subsystem.
 * Single-side connection: 0.70 (SIDE_SUPPLY_RATIO), even if boosted.
 * Two or more sides: 1.20 (BOOST_TARGET_RATIO) if boosted or surging on 2+ sides, else 1.00 (NOMINAL_CAP_RATIO).
 *
 * @param {object} sideCounts - Map of systemKey -> count of connected sides (0..4+)
 * @param {Set<string>|Array<string>|null} boostedSystems - Set or array of boosted system keys
 * @param {number} [surgeCount=0] - Number of surging capacitors
 * @param {Array<string>} [subsystemNodes=SUBSYSTEM_NODES] - List of system keys
 * @returns {object} Map of systemKey -> allocated ratio
 */
export function allocateSideSupply(sideCounts, boostedSystems, surgeCount = 0, subsystemNodes = SUBSYSTEM_NODES) {
  const nodes = Array.isArray(subsystemNodes) && subsystemNodes.length > 0 ? subsystemNodes : SUBSYSTEM_NODES;
  const isBoosted = (key) => {
    if (!boostedSystems) return false;
    if (boostedSystems instanceof Set || typeof boostedSystems.has === 'function') {
      return boostedSystems.has(key);
    }
    if (Array.isArray(boostedSystems)) {
      return boostedSystems.includes(key);
    }
    return false;
  };

  const allocations = {};
  for (const sysKey of nodes) {
    const sides = sideCounts?.[sysKey] || 0;
    if (sides <= 0) {
      allocations[sysKey] = 0;
      continue;
    }
    const effectiveSides = sides + (surgeCount || 0);
    if (effectiveSides === 1) {
      allocations[sysKey] = SIDE_SUPPLY_RATIO;
    } else if (effectiveSides >= 2) {
      const boosted = isBoosted(sysKey);
      allocations[sysKey] = (boosted || (surgeCount > 0 && sides >= 2)) ? BOOST_TARGET_RATIO : NOMINAL_CAP_RATIO;
    } else {
      allocations[sysKey] = 0;
    }
  }

  Object.defineProperty(allocations, 'allocations', {
    value: allocations,
    enumerable: false,
    configurable: true,
  });

  return allocations;
}

/**
 * Allocates reactor power from a finite output pool using priority water-filling.
 * Boosted subsystems have strict priority over unboosted subsystems up to their per-side caps.
 *
 * @param {object} sideCounts - Map of systemKey -> count of connected sides (0..4+)
 * @param {number} totalPool - Available reactor pool limit (e.g. 8.8 or 12.8)
 * @param {Set<string>|Array<string>|null} boostedSystems - Set or array of boosted system keys
 * @param {number} [surgeCount=0] - Number of surging capacitors
 * @param {Array<string>} [subsystemNodes=SUBSYSTEM_NODES] - List of system keys
 * @returns {object} Subsystem power allocations with attached metadata
 */
export function allocatePowerPool(sideCounts, totalPool, boostedSystems, surgeCount = 0, subsystemNodes = SUBSYSTEM_NODES) {
  const nodes = Array.isArray(subsystemNodes) && subsystemNodes.length > 0 ? subsystemNodes : SUBSYSTEM_NODES;
  const powerCaps = allocateSideSupply(sideCounts, boostedSystems, surgeCount, nodes);
  const allocations = {};
  for (const k of nodes) {
    allocations[k] = 0;
  }

  const pool = typeof totalPool === 'number' ? totalPool : 0;

  if (pool > 0) {
    const isBoosted = (key) => {
      if (!boostedSystems) return false;
      if (boostedSystems instanceof Set || typeof boostedSystems.has === 'function') {
        return boostedSystems.has(key);
      }
      if (Array.isArray(boostedSystems)) {
        return boostedSystems.includes(key);
      }
      return false;
    };

    const boostedItems = [];
    const unboostedItems = [];

    for (const key of nodes) {
      const cap = powerCaps[key] || 0;
      if (cap > 0) {
        if (isBoosted(key)) {
          boostedItems.push({ key, cap });
        } else {
          unboostedItems.push({ key, cap });
        }
      }
    }

    const remAfterBoost = waterFillGroup(boostedItems, pool, allocations);
    waterFillGroup(unboostedItems, remAfterBoost, allocations);
  }

  const poolCap = cleanFloat(Math.max(0, pool));
  const rawOutputUsed = cleanFloat(nodes.reduce((s, k) => s + (allocations[k] || 0), 0));
  const reactorOutputUsed = (rawOutputUsed > poolCap && rawOutputUsed - poolCap <= 1e-7) ? poolCap : rawOutputUsed;
  const poolRemaining = cleanFloat(Math.max(0, poolCap - reactorOutputUsed));

  Object.defineProperties(allocations, {
    allocations: {
      value: allocations,
      enumerable: false,
      configurable: true,
    },
    powerCaps: {
      value: powerCaps,
      enumerable: false,
      configurable: true,
    },
    reactorPoolCap: {
      value: poolCap,
      enumerable: false,
      configurable: true,
    },
    reactorOutputUsed: {
      value: reactorOutputUsed,
      enumerable: false,
      configurable: true,
    },
    reactorPoolRemaining: {
      value: poolRemaining,
      enumerable: false,
      configurable: true,
    },
  });

  return allocations;
}

// --- Flow topology cache -------------------------------------------------
// solvePowerFlow runs for every ship on every tick, but the topology it traces
// (tile types / orientations / status / EMP / sources / disabled systems) almost never
// changes between ticks. The traces are memoized per grid in these module-level WeakMaps
// (never on the grid, so serialize() and deep-equality on grids are unaffected).
// The topology signature is recomputed from LIVE tile state on every call (tests mutate
// tiles directly, so no version counters).
// NOTE: cached trace results are SHARED BY REFERENCE across successive powerMaps and
// must be treated as read-only by every consumer.
const FLOW_CACHES = new WeakMap();
const FLOW_STATS = new WeakMap();
const FLOW_TYPE_CODES = {
  empty: 1, void: 2, straight: 3, elbow: 4, t_split: 5,
  cross_bridge: 6, reactor: 7, coolant: 8, capacitor: 9,
};
const FLOW_PORT_CODES = { N: 1, E: 2, S: 3, W: 4 };

function fillFlowSignature(grid, buf) {
  const rows = grid.rows;
  const cols = grid.cols;
  let i = 0;
  buf[i++] = rows;
  buf[i++] = cols;
  buf[i++] = grid.isDualGrid ? 1 : 0;
  const rp = grid.reactorPos;
  const cp = grid.coolantPos;
  buf[i++] = rp?.row ?? -1; buf[i++] = rp?.col ?? -1; buf[i++] = rp?.r ?? -1; buf[i++] = rp?.c ?? -1;
  buf[i++] = cp?.row ?? -1; buf[i++] = cp?.col ?? -1; buf[i++] = cp?.r ?? -1; buf[i++] = cp?.c ?? -1;
  const rps = grid.reactorPositions;
  buf[i++] = rps.length;
  for (let k = 0; k < rps.length; k++) { buf[i++] = rps[k].row; buf[i++] = rps[k].col; }
  const cps = grid.coolantPositions;
  buf[i++] = cps.length;
  for (let k = 0; k < cps.length; k++) { buf[i++] = cps[k].row; buf[i++] = cps[k].col; }
  for (let r = 0; r < rows; r++) {
    const row = grid.tiles[r];
    for (let c = 0; c < cols; c++) {
      const t = row[c];
      buf[i++] = FLOW_TYPE_CODES[t.type] || 15;
      buf[i++] = t.orientation;
      const st = t.status === 'nominal' ? 0 : (t.status === 'broken' ? 1 : 2);
      buf[i++] = st | ((t.empTimer > 0 ? 1 : 0) << 2) | ((FLOW_PORT_CODES[t.coolantPort] || (t.coolantPort ? 9 : 0)) << 3);
    }
  }
  return i;
}

function flowSignatureLength(grid) {
  return 13 + 2 * grid.reactorPositions.length + 2 * grid.coolantPositions.length + 3 * grid.rows * grid.cols + 2;
}

function buildReachGrid(grid, keySet) {
  const arr = new Uint8Array(grid.rows * grid.cols);
  for (const key of keySet) {
    const comma = key.indexOf(',');
    const r = Number(key.slice(0, comma));
    const c = Number(key.slice(comma + 1));
    arr[r * grid.cols + c] = 1;
  }
  return arr;
}

export class ConduitGrid {
  /**
   * Test-only counters for the flow topology cache: { hits, misses }.
   */
  get _flowCacheStats() {
    let s = FLOW_STATS.get(this);
    if (!s) {
      s = { hits: 0, misses: 0 };
      FLOW_STATS.set(this, s);
    }
    return s;
  }

  /**
   * @param {string} hullClass - 'rocinante' | 'nebulon_b' | 'yamato' | 'galactica'
   * @param {object} drydockModules - e.g. { engineer: 'standard_drones' | 'turbo_drones' | 'capacitor_batteries' }
   * @param {{ layout?: string[][] }} [options] - optional replacement default layout (must match rows x cols)
   */
  constructor(hullClass = 'nebulon_b', drydockModules = {}, { layout = null } = {}) {
    hullClass = canonicalHullKey(hullClass);
    this.hullClass = hullClass;
    this.drydockModules = { ...drydockModules };
    const cfg = getGridConfigForHull(hullClass);
    this.isDualGrid = cfg.isDualGrid;
    this.rows = cfg.rows;
    this.cols = cfg.cols;
    this.bridgeCol = cfg.bridgeCol;
    this.bridgeRows = cfg.bridgeRows ? [...cfg.bridgeRows] : null;
    const layoutOk = Array.isArray(layout) && layout.length === cfg.rows &&
      layout.every(row => Array.isArray(row) && row.length === cfg.cols);
    this.defaultLayout = layoutOk ? layout : cfg.layout;
    this.externalSystems = cfg.externalSystems;
    this.subsystemNodes = cfg.subsystemNodes;
    this.reactorPositions = cfg.reactorPositions.map(p => ({ ...p }));
    this.coolantPositions = cfg.coolantPositions.map(p => ({ ...p }));
    this.capacitorPositions = cfg.capacitorPositions.map(p => ({ ...p }));
    this.baseResourcePool = cfg.baseResourcePool;
    this.defaultReactorCap = HULL_REACTOR_CAPS[hullClass] ?? cfg.baseResourcePool ?? BASE_RESOURCE_POOL;

    this.reactorPos = { ...this.reactorPositions[0] };
    this.coolantPos = { ...this.coolantPositions[0] };

    this.subsystemLocations = {};
    for (const sys of this.externalSystems) {
      this.subsystemLocations[sys.key] = {
        row: sys.droneAnchor.row,
        col: sys.droneAnchor.col,
      };
    }

    this.boostedSystems = new Set();
    this.disabledSystems = new Set(getDisabledSystemsForHull(hullClass));
    this.lastPowerMap = null;
    this.initGrid();
  }

  /**
   * Initialize grid with default layout and optional capacitor drydock modules
   */
  initGrid() {
    if (this.boostedSystems) {
      this.boostedSystems.clear();
    } else {
      this.boostedSystems = new Set();
    }

    this.tiles = Array.from({ length: this.rows }, (_, r) =>
      Array.from({ length: this.cols }, (_, c) => {
        const parsed = parseLayoutCell(this.defaultLayout[r][c]);
        return {
          id: `${r}_${c}`,
          row: r,
          col: c,
          type: parsed.type,
          orientation: parsed.orientation,
          status: 'nominal',
          empTimer: 0,
          allocatedPower: 0,
          powerFlow: false,
          coolantFlow: false,
          charge: 0,
          maxCharge: 20,
          discharging: false,
          dischargeTimer: 0,
        };
      })
    );

    // Explicitly confirm reactor and coolant placements
    for (const rPos of this.reactorPositions) {
      this.setTile(rPos.row, rPos.col, {
        type: 'reactor',
        orientation: 0,
      });
    }
    for (const cPos of this.coolantPositions) {
      this.setTile(cPos.row, cPos.col, {
        type: 'coolant',
        orientation: 0,
      });
    }

    // Capacitor batteries module: [3,4]/[4,4] on 14x10; [5,4]/[5,16] center spines on the dual grid
    if (this.drydockModules?.engineer === 'capacitor_batteries') {
      for (const capPos of this.capacitorPositions) {
        this.setTile(capPos.row, capPos.col, {
          type: 'capacitor',
          orientation: 0,
          charge: 20,
          maxCharge: 20,
        });
      }
    }
  }

  /**
   * Get tile by coordinates
   */
  getTile(row, col) {
    if (row < 0 || row >= this.rows || col < 0 || col >= this.cols) {
      return null;
    }
    return this.tiles[row][col];
  }

  /**
   * Set or update tile at coordinates
   */
  setTile(row, col, tileData) {
    if (row < 0 || row >= this.rows || col < 0 || col >= this.cols) {
      return null;
    }
    const current = this.tiles[row][col];
    this.tiles[row][col] = {
      ...current,
      ...tileData,
      row,
      col,
    };
    return this.tiles[row][col];
  }

  /**
   * Rotate a rotatable conduit tile 90 degrees clockwise.
   * Rejects rotation on reactor, coolant, capacitor, empty, void, cross_bridge, or broken tiles.
   */
  rotateTile(row, col) {
    const tile = this.getTile(row, col);
    if (!tile) return false;
    if (tile.status === 'broken') return false;
    if (
      tile.type === 'reactor' ||
      tile.type === 'coolant' ||
      tile.type === 'capacitor' ||
      tile.type === 'empty' ||
      tile.type === 'void' ||
      tile.type === 'cross_bridge'
    ) {
      return false;
    }

    if (tile.type === 'straight') {
      tile.orientation = (tile.orientation + 1) % 2;
      return true;
    }
    if (tile.type === 'elbow' || tile.type === 't_split') {
      tile.orientation = (tile.orientation + 1) % 4;
      return true;
    }
    return false;
  }

  /**
   * Discharge capacitor on demand for +2.0 temporary power surge for 12 seconds
   */
  dischargeCapacitor(row, col) {
    const tile = this.getTile(row, col);
    if (!tile || tile.type !== 'capacitor') return false;
    if (tile.status === 'broken' || tile.empTimer > 0) return false;
    if (tile.discharging || (tile.charge || 0) <= 0) return false;

    const maxCharge = tile.maxCharge || 20;
    tile.discharging = true;
    tile.dischargeTimer = cleanFloat(12.0 * Math.min(1, tile.charge / maxCharge));
    return true;
  }

  /**
   * Set boost state for an external subsystem.
   * @param {string} systemKey
   * @param {boolean} [enabled=true]
   * @returns {boolean} True if systemKey is valid, false otherwise
   */
  setSystemBoost(systemKey, enabled = true) {
    if (this.disabledSystems?.has(systemKey) || !this.subsystemNodes.includes(systemKey)) {
      return false;
    }
    if (enabled) {
      this.boostedSystems.add(systemKey);
    } else {
      this.boostedSystems.delete(systemKey);
    }
    return true;
  }

  /**
   * Toggle boost state for an external subsystem.
   * @param {string} systemKey
   * @returns {boolean} True if systemKey is valid, false otherwise
   */
  toggleSystemBoost(systemKey) {
    if (this.disabledSystems?.has(systemKey) || !this.subsystemNodes.includes(systemKey)) {
      return false;
    }
    if (this.boostedSystems.has(systemKey)) {
      this.boostedSystems.delete(systemKey);
    } else {
      this.boostedSystems.add(systemKey);
    }
    return true;
  }

  /**
   * Check if a subsystem is currently boosted.
   * @param {string} systemKey
   * @returns {boolean}
   */
  isSystemBoosted(systemKey) {
    return this.boostedSystems.has(systemKey);
  }

  /**
   * Clear all active system boosts.
   */
  clearBoosts() {
    this.boostedSystems.clear();
  }

  /**
   * Damage tile: broken tiles block all conduction and cannot be rotated.
   * Void seam tiles are non-existent structural gaps and cannot be broken.
   */
  damageTile(row, col) {
    const tile = this.getTile(row, col);
    if (!tile || tile.type === 'void') return false;
    tile.status = 'broken';
    return true;
  }

  /**
   * Repair tile back to nominal status
   */
  repairTile(row, col) {
    const tile = this.getTile(row, col);
    if (!tile) return false;
    tile.status = 'nominal';
    return true;
  }

  /**
   * Damage random eligible non-source tiles (excludes empty, void, reactor, coolant, and already broken)
   */
  damageRandomTiles(count = 1, rng = Math.random) {
    const candidates = [];
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const t = this.tiles[r][c];
        if (t.type !== 'empty' && t.type !== 'void' && t.type !== 'reactor' && t.type !== 'coolant' && t.status !== 'broken') {
          candidates.push(t);
        }
      }
    }
    const damaged = [];
    const toDamage = Math.min(count, candidates.length);
    for (let i = 0; i < toDamage; i++) {
      const idx = Math.min(candidates.length - 1, Math.max(0, Math.floor(rng() * candidates.length)));
      const chosen = candidates.splice(idx, 1)[0];
      if (chosen) {
        chosen.status = 'broken';
        damaged.push({ row: chosen.row, col: chosen.col });
      }
    }
    return damaged;
  }

  /**
   * Ion Storm Surge: randomly rotates 1 or 2 rotatable unbroken conduit tiles by 90 degrees
   */
  applyIonStormSurge(rng = Math.random) {
    const rotatables = [];
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const t = this.tiles[r][c];
        if (['straight', 'elbow', 't_split'].includes(t.type) && t.status !== 'broken') {
          rotatables.push(t);
        }
      }
    }
    if (rotatables.length === 0) return [];

    const numToRotate = Math.min(rotatables.length, rng() > 0.5 ? 2 : 1);
    const rotated = [];
    for (let i = 0; i < numToRotate; i++) {
      const idx = Math.floor(rng() * rotatables.length);
      const chosen = rotatables.splice(idx, 1)[0];
      this.rotateTile(chosen.row, chosen.col);
      rotated.push({ row: chosen.row, col: chosen.col });
    }
    return rotated;
  }

  /**
   * Finds a tile whose orientation !== defaultLayout[r][c].orientation (only rotatable pipes)
   * and restores its default orientation, returning true, else false.
   */
  repairOneMisalignedTile() {
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const defaultParsed = parseLayoutCell(this.defaultLayout[r][c]);
        if (['straight', 'elbow', 't_split'].includes(defaultParsed.type)) {
          const tile = this.tiles[r][c];
          if (tile.type === defaultParsed.type && tile.orientation !== defaultParsed.orientation) {
            tile.orientation = defaultParsed.orientation;
            return true;
          }
        }
      }
    }
    return false;
  }

  /**
   * EMP Blast: disables conduction in a 3x3 region for `duration` seconds (skips void gaps)
   */
  applyEmpBlast(centerRow, centerCol, duration = 8.0) {
    const affected = [];
    for (let r = Math.max(0, centerRow - 1); r <= Math.min(this.rows - 1, centerRow + 1); r++) {
      for (let c = Math.max(0, centerCol - 1); c <= Math.min(this.cols - 1, centerCol + 1); c++) {
        const tile = this.tiles[r][c];
        if (tile.type === 'void') continue;
        tile.empTimer = Math.max(tile.empTimer, duration);
        affected.push(tile);
      }
    }
    return affected;
  }

  /**
   * Helper returning port directions available on a tile
   */
  getTilePorts(tile) {
    return getTilePorts(tile);
  }

  /**
   * Traces resource flow from one or more sourcePos nodes using independent BFS per open side
   * of each online source, never visiting forbiddenPos nodes or other same-resource source nodes.
   * Discovers reached external systems and reconstructs shortest path cells.
   *
   * @param {{ row: number, col: number }|Array<{ row: number, col: number }>} sourcePosOrList
   * @param {{ row: number, col: number }|Array<{ row: number, col: number }>|null} forbiddenPosOrList
   * @returns {{ sideReached: object, sideCounts: object, reached: Set<string>, reachableTiles: Set<string>, paths: object, portConnected: object }}
   */
  traceResourcePaths(sourcePosOrList, forbiddenPosOrList) {
    const sources = Array.isArray(sourcePosOrList)
      ? sourcePosOrList
      : (sourcePosOrList ? [sourcePosOrList] : []);
    const forbidden = Array.isArray(forbiddenPosOrList)
      ? forbiddenPosOrList
      : (forbiddenPosOrList ? [forbiddenPosOrList] : []);

    const sideReached = {
      N: new Set(),
      E: new Set(),
      S: new Set(),
      W: new Set(),
    };
    const reached = new Set();
    const reachableTiles = new Set();
    const paths = {};
    const portConnected = {};
    const sideTokensBySys = {};
    for (const key of this.subsystemNodes) {
      sideTokensBySys[key] = new Set();
    }

    const blockedKeys = new Set();
    for (const s of sources) {
      if (s) {
        const key = `${s.row},${s.col}`;
        blockedKeys.add(key);
        portConnected[key] = { N: false, E: false, S: false, W: false };
      }
    }
    for (const f of forbidden) {
      if (f) blockedKeys.add(`${f.row},${f.col}`);
    }

    for (let srcIdx = 0; srcIdx < sources.length; srcIdx++) {
      const sourcePos = sources[srcIdx];
      if (!sourcePos) continue;
      const sourceKey = `${sourcePos.row},${sourcePos.col}`;
      const startTile = this.getTile(sourcePos.row, sourcePos.col);
      if (!startTile || startTile.status !== 'nominal' || (startTile.empTimer && startTile.empTimer > 0)) {
        continue;
      }

      reachableTiles.add(sourceKey);
      const startPorts = this.getTilePorts(startTile);

      for (const dir of PORT_DIRECTIONS) {
        if (!startPorts.includes(dir)) continue;

        const offset = DIR_OFFSETS[dir];
        const startNr = sourcePos.row + offset.dr;
        const startNc = sourcePos.col + offset.dc;

        if (startNr < 0 || startNr >= this.rows || startNc < 0 || startNc >= this.cols) continue;
        const firstKey = `${startNr},${startNc}`;
        if (blockedKeys.has(firstKey)) continue;

        const firstNbr = this.getTile(startNr, startNc);
        if (!firstNbr || firstNbr.status !== 'nominal' || (firstNbr.empTimer && firstNbr.empTimer > 0)) {
          continue;
        }
        const firstPorts = this.getTilePorts(firstNbr);
        if (!firstPorts.includes(OPPOSITE_DIR[dir])) {
          continue;
        }

        const visited = new Set([sourceKey, firstKey]);
        const parentMap = new Map();
        parentMap.set(firstKey, { row: sourcePos.row, col: sourcePos.col });
        const queue = [{ row: startNr, col: startNc }];
        const sideToken = `${srcIdx}:${dir}`;

        while (queue.length > 0) {
          const curr = queue.shift();
          const currKey = `${curr.row},${curr.col}`;
          reachableTiles.add(currKey);

          const tile = this.getTile(curr.row, curr.col);
          const ports = this.getTilePorts(tile);

          for (const sys of this.externalSystems) {
            if (this.disabledSystems?.has(sys.key)) continue;
            if (ports.includes(sys.side)) {
              const isBorderCell = sys.cells.some(([cr, cc]) => cr === curr.row && cc === curr.col);
              if (isBorderCell) {
                portConnected[sourceKey][dir] = true;
                sideReached[dir].add(sys.key);
                sideTokensBySys[sys.key]?.add(sideToken);
                reached.add(sys.key);

                const pathCells = [];
                let trace = { row: curr.row, col: curr.col };
                while (trace) {
                  pathCells.push({ row: trace.row, col: trace.col });
                  trace = parentMap.get(`${trace.row},${trace.col}`);
                }
                pathCells.reverse();

                if (!paths[sys.key] || pathCells.length < paths[sys.key].cells.length) {
                  paths[sys.key] = {
                    cells: pathCells,
                    exitDir: sys.side,
                    entryRow: curr.row,
                    entryCol: curr.col,
                  };
                }
              }
            }
          }

          for (const nextDir of ports) {
            const nextOffset = DIR_OFFSETS[nextDir];
            const nr = curr.row + nextOffset.dr;
            const nc = curr.col + nextOffset.dc;

            if (nr < 0 || nr >= this.rows || nc < 0 || nc >= this.cols) continue;
            const nbrKey = `${nr},${nc}`;
            if (blockedKeys.has(nbrKey) || visited.has(nbrKey)) continue;

            const nbrTile = this.getTile(nr, nc);
            if (!nbrTile || nbrTile.status !== 'nominal' || (nbrTile.empTimer && nbrTile.empTimer > 0)) {
              continue;
            }

            const nbrPorts = this.getTilePorts(nbrTile);
            if (nbrPorts.includes(OPPOSITE_DIR[nextDir])) {
              visited.add(nbrKey);
              parentMap.set(nbrKey, { row: curr.row, col: curr.col });
              queue.push({ row: nr, col: nc });
            }
          }
        }
      }
    }

    const sideCounts = {};
    for (const key of this.subsystemNodes) {
      sideCounts[key] = sideTokensBySys[key]?.size || 0;
    }

    return { sideReached, sideCounts, reached, reachableTiles, paths, portConnected };
  }

  /**
   * Traces BFS reachability from online Coolant tank(s) to every online Reactor.
   * Coolant can enter via any open reactor port (or reactorTile.coolantPort if set).
   *
   * @returns {{ connected: boolean, path: { cells: Array<[number, number]> } | null, paths: Array<{ cells: Array<[number, number]> }>, reactorStatus: Array<object> }}
   */
  traceCoolantToReactor() {
    const reactors = this.isDualGrid
      ? this.reactorPositions
      : [{ row: this.reactorPos.r !== undefined ? this.reactorPos.r : this.reactorPos.row, col: this.reactorPos.c !== undefined ? this.reactorPos.c : this.reactorPos.col }];
    const coolants = this.isDualGrid
      ? this.coolantPositions
      : [{ row: this.coolantPos.r !== undefined ? this.coolantPos.r : this.coolantPos.row, col: this.coolantPos.c !== undefined ? this.coolantPos.c : this.coolantPos.col }];

    const blockedSet = new Set();
    for (const r of reactors) blockedSet.add(`${r.row},${r.col}`);
    for (const c of coolants) blockedSet.add(`${c.row},${c.col}`);

    const onlineCoolants = coolants.filter((cPos) => {
      const t = this.getTile(cPos.row, cPos.col);
      return t && t.status === 'nominal' && (!t.empTimer || t.empTimer <= 0);
    });

    const reactorStatus = [];
    const paths = [];

    for (const rPos of reactors) {
      const rRow = rPos.row;
      const rCol = rPos.col;
      const reactorTile = this.getTile(rRow, rCol);
      const rOnline = Boolean(reactorTile && reactorTile.status === 'nominal' && (!reactorTile.empTimer || reactorTile.empTimer <= 0));
      if (!rOnline || onlineCoolants.length === 0) {
        reactorStatus.push({ row: rRow, col: rCol, online: rOnline, cooled: false, path: null });
        continue;
      }

      const queue = [];
      const visited = new Set();
      const parentMap = new Map();
      for (const cPos of onlineCoolants) {
        const key = `${cPos.row},${cPos.col}`;
        if (!visited.has(key)) {
          visited.add(key);
          queue.push({ row: cPos.row, col: cPos.col });
        }
      }

      let foundPath = null;
      while (queue.length > 0 && !foundPath) {
        const curr = queue.shift();
        const tile = this.getTile(curr.row, curr.col);
        const ports = this.getTilePorts(tile);

        for (const dir of ports) {
          const offset = DIR_OFFSETS[dir];
          const nr = curr.row + offset.dr;
          const nc = curr.col + offset.dc;

          if (nr < 0 || nr >= this.rows || nc < 0 || nc >= this.cols) continue;

          if (nr === rRow && nc === rCol) {
            const reactorPorts = this.getTilePorts(reactorTile);
            const entryPort = OPPOSITE_DIR[dir];
            const portAllowed = !reactorTile.coolantPort || entryPort === reactorTile.coolantPort;
            if (portAllowed && reactorPorts.includes(entryPort)) {
              parentMap.set(`${nr},${nc}`, { row: curr.row, col: curr.col });
              const cells = [];
              let trace = { row: nr, col: nc };
              while (trace) {
                const cell = [trace.row, trace.col];
                Object.defineProperties(cell, {
                  row: { value: trace.row, enumerable: false },
                  col: { value: trace.col, enumerable: false },
                });
                cells.push(cell);
                trace = parentMap.get(`${trace.row},${trace.col}`);
              }
              cells.reverse();
              foundPath = { cells };
              break;
            }
            continue;
          }

          const nbrKey = `${nr},${nc}`;
          if (blockedSet.has(nbrKey) || visited.has(nbrKey)) continue;

          const nbrTile = this.getTile(nr, nc);
          if (!nbrTile || nbrTile.status !== 'nominal' || (nbrTile.empTimer && nbrTile.empTimer > 0)) {
            continue;
          }

          const nbrPorts = this.getTilePorts(nbrTile);
          if (nbrPorts.includes(OPPOSITE_DIR[dir])) {
            visited.add(nbrKey);
            parentMap.set(nbrKey, { row: curr.row, col: curr.col });
            queue.push({ row: nr, col: nc });
          }
        }
      }

      if (foundPath) paths.push(foundPath);
      reactorStatus.push({
        row: rRow,
        col: rCol,
        online: true,
        cooled: Boolean(foundPath),
        path: foundPath,
      });
    }

    const onlineReactors = reactorStatus.filter(r => r.online);
    const connected = onlineReactors.length > 0 && onlineReactors.every(r => r.cooled);
    if (!this.isDualGrid) {
      const res = {
        connected,
        path: paths[0] || null,
      };
      Object.defineProperties(res, {
        paths: { value: paths, enumerable: false, configurable: true },
        reactorStatus: { value: reactorStatus, enumerable: false, configurable: true },
      });
      return res;
    }
    return {
      connected,
      path: paths[0] || null,
      paths,
      reactorStatus,
    };
  }

  /**
   * Returns the cached trace entry when the live topology signature is unchanged, else null
   * (the fresh signature is parked in the cache holder for _storeFlowCache).
   */
  _lookupFlowCache() {
    let holder = FLOW_CACHES.get(this);
    if (!holder) {
      holder = { sig: null, sigLen: 0, scratch: null, entry: null, extRef: null, nodesRef: null, disabled: [] };
      FLOW_CACHES.set(this, holder);
    }
    const need = flowSignatureLength(this);
    if (!holder.scratch || holder.scratch.length !== need) {
      holder.scratch = new Float64Array(need);
    }
    const n = fillFlowSignature(this, holder.scratch);
    let same = Boolean(holder.entry) && holder.sig && holder.sigLen === n &&
      holder.extRef === this.externalSystems && holder.nodesRef === this.subsystemNodes;
    if (same) {
      const a = holder.sig;
      const b = holder.scratch;
      for (let i = 0; i < n; i++) {
        if (a[i] !== b[i]) { same = false; break; }
      }
    }
    if (same) {
      const dis = this.disabledSystems;
      const stored = holder.disabled;
      if ((dis ? dis.size : 0) !== stored.length) {
        same = false;
      } else if (dis) {
        for (let i = 0; i < stored.length; i++) {
          if (!dis.has(stored[i])) { same = false; break; }
        }
      }
    }
    const stats = this._flowCacheStats;
    if (same) {
      stats.hits++;
      return holder.entry;
    }
    stats.misses++;
    holder.pendingLen = n;
    return null;
  }

  _storeFlowCache(parts) {
    const holder = FLOW_CACHES.get(this);
    const entry = {
      powerRes: parts.powerRes,
      coolantRes: parts.coolantRes,
      reactorCoolant: parts.reactorCoolant,
      powerReach: buildReachGrid(this, parts.powerRes.reachableTiles),
      coolantReach: buildReachGrid(this, parts.coolantRes.reachableTiles),
    };
    // Swap scratch into sig (scratch gets reallocated on the next lookup if shared).
    holder.sig = holder.scratch;
    holder.scratch = null;
    holder.sigLen = holder.pendingLen;
    holder.extRef = this.externalSystems;
    holder.nodesRef = this.subsystemNodes;
    holder.disabled = Array.from(this.disabledSystems || []);
    holder.entry = entry;
    return entry;
  }

  /**
   * Solves power and coolant flow via dual BFS path tracing and dynamic side-supply allocation.
   * @param {number|null} [poolOverride=null] - Overriding total power pool
   * @param {number} [dt=0] - Simulation delta time in seconds
   * @returns {object} Power and coolant distribution snapshot
   */
  solvePowerFlow(poolOverride = null, dt = 0) {
    const delta = typeof dt === 'number' ? dt : 0;

    // 1. Advance timers & discharge capacitors
    const capRechargeDt = new Map();
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const tile = this.tiles[r][c];
        if (tile.empTimer > 0) {
          tile.empTimer = Math.max(0, tile.empTimer - delta);
        }
        if (tile.type === 'capacitor' && tile.discharging) {
          const prevTimer = tile.dischargeTimer || 0;
          tile.dischargeTimer = Math.max(0, prevTimer - delta);
          const maxCharge = tile.maxCharge || 20;
          tile.charge = cleanFloat(Math.max(0, maxCharge * (tile.dischargeTimer / 12.0)));
          if (tile.dischargeTimer <= 0) {
            tile.discharging = false;
            tile.charge = 0;
            capRechargeDt.set(tile, Math.max(0, delta - prevTimer));
          }
        }
      }
    }

    // 2. Determine source nominal statuses
    const reactors = this.isDualGrid ? this.reactorPositions : [this.reactorPos];
    const coolants = this.isDualGrid ? this.coolantPositions : [this.coolantPos];
    const onlineReactors = reactors.filter((p) => {
      const t = this.getTile(p.row, p.col);
      return Boolean(t && t.status === 'nominal' && (!t.empTimer || t.empTimer <= 0));
    });
    const onlineCoolants = coolants.filter((p) => {
      const t = this.getTile(p.row, p.col);
      return Boolean(t && t.status === 'nominal' && (!t.empTimer || t.empTimer <= 0));
    });

    const onlineReactorCount = onlineReactors.length;
    const totalReactorCount = Math.max(1, reactors.length);
    const onlineCoolantCount = onlineCoolants.length;
    const totalCoolantCount = Math.max(1, coolants.length);
    const reactorOnline = onlineReactorCount > 0;
    const coolantOnline = onlineCoolantCount > 0;

    // 3. Trace Resource Paths
    const emptyRes = () => ({
      sideReached: { N: new Set(), E: new Set(), S: new Set(), W: new Set() },
      sideCounts: this.subsystemNodes.reduce((acc, k) => { acc[k] = 0; return acc; }, {}),
      reached: new Set(),
      reachableTiles: new Set(),
      paths: {},
      portConnected: {},
    });

    const useFlowCache = this.flowCacheEnabled !== false &&
      this.traceResourcePaths === ConduitGrid.prototype.traceResourcePaths &&
      this.traceCoolantToReactor === ConduitGrid.prototype.traceCoolantToReactor;
    let flowEntry = null;
    if (useFlowCache) {
      flowEntry = this._lookupFlowCache();
      if (!flowEntry) {
        flowEntry = this._storeFlowCache({
          powerRes: reactorOnline
            ? this.traceResourcePaths(
                this.isDualGrid ? onlineReactors : this.reactorPos,
                this.isDualGrid ? coolants : this.coolantPos
              )
            : emptyRes(),
          coolantRes: coolantOnline
            ? this.traceResourcePaths(
                this.isDualGrid ? onlineCoolants : this.coolantPos,
                this.isDualGrid ? reactors : this.reactorPos
              )
            : emptyRes(),
          reactorCoolant: this.traceCoolantToReactor(),
        });
      }
    }

    const powerRes = flowEntry
      ? flowEntry.powerRes
      : (reactorOnline
        ? this.traceResourcePaths(
            this.isDualGrid ? onlineReactors : this.reactorPos,
            this.isDualGrid ? coolants : this.coolantPos
          )
        : emptyRes());

    const coolantRes = flowEntry
      ? flowEntry.coolantRes
      : (coolantOnline
        ? this.traceResourcePaths(
            this.isDualGrid ? onlineCoolants : this.coolantPos,
            this.isDualGrid ? reactors : this.reactorPos
          )
        : emptyRes());
    const powerReach = flowEntry ? flowEntry.powerReach : null;
    const coolantReach = flowEntry ? flowEntry.coolantReach : null;
    const gridCols = this.cols;

    // 4. Update discharging capacitors boost & recharge idle capacitors
    let capacitorSurgingCount = 0;
    if (reactorOnline) {
      for (let r = 0; r < this.rows; r++) {
        for (let c = 0; c < this.cols; c++) {
          const tile = this.tiles[r][c];
          if (tile.type === 'capacitor') {
            const isReachable = powerReach
              ? powerReach[r * gridCols + c] === 1
              : powerRes.reachableTiles.has(`${r},${c}`);
            if (tile.discharging && tile.status === 'nominal' && tile.empTimer <= 0 && isReachable) {
              capacitorSurgingCount++;
            } else if (!tile.discharging && tile.status === 'nominal' && tile.empTimer <= 0 && isReachable) {
              const effDt = capRechargeDt.has(tile) ? capRechargeDt.get(tile) : delta;
              tile.charge = Math.min(tile.maxCharge || 20, (tile.charge || 0) + (effDt > 0 ? 5 * effDt : 0));
            }
          }
        }
      }
    }

    // 5. Side-Supply & Pool Allocation (pool scales proportionally by online reactors on dual grid)
    const nominalBasePool = (poolOverride !== null && poolOverride !== undefined)
      ? Math.max(0, Number(poolOverride) || 0)
      : (this.defaultReactorCap ?? this.baseResourcePool ?? BASE_RESOURCE_POOL);
    const basePool = cleanFloat(nominalBasePool * (onlineReactorCount / totalReactorCount));

    const isReactorDisabled = !reactorOnline || poolOverride === 0 || basePool <= 0;
    const effectiveReactorPool = isReactorDisabled ? 0 : cleanFloat(basePool + capacitorSurgingCount * CAPACITOR_SURGE_POOL);

    const zeroMap = this.subsystemNodes.reduce((acc, k) => { acc[k] = 0; return acc; }, {});

    const powerAlloc = isReactorDisabled
      ? zeroMap
      : allocatePowerPool(powerRes.sideCounts, effectiveReactorPool, this.boostedSystems, capacitorSurgingCount, this.subsystemNodes);

    const coolantAlloc = !coolantOnline
      ? zeroMap
      : allocateSideSupply(coolantRes.sideCounts, null, 0, this.subsystemNodes);

    let totalPower = 0;
    let totalCoolant = 0;
    const powerMap = {};
    const coolantMap = {};

    for (const sysKey of this.subsystemNodes) {
      const p = cleanFloat(powerAlloc[sysKey] || 0);
      const c = cleanFloat(coolantAlloc[sysKey] || 0);
      powerMap[sysKey] = p;
      coolantMap[sysKey] = c;
      totalPower += p;
      totalCoolant += c;
    }

    const rawTotalPower = cleanFloat(totalPower);
    totalPower = (!isReactorDisabled && rawTotalPower > effectiveReactorPool && rawTotalPower - effectiveReactorPool <= 1e-7)
      ? effectiveReactorPool
      : rawTotalPower;
    totalCoolant = cleanFloat(totalCoolant);

    const powerConnectedCount = powerRes.reached.size;
    const coolantConnectedCount = coolantRes.reached.size;

    const powerPerSystem = powerConnectedCount > 0 ? cleanFloat(totalPower / powerConnectedCount) : 0;
    const coolantPerSystem = coolantConnectedCount > 0 ? cleanFloat(totalCoolant / coolantConnectedCount) : 0;

    // Populate powerMap
    powerMap.coolantMap = coolantMap;
    powerMap.coolant = coolantMap; // backwards compatibility
    powerMap.powerSides = powerRes.sideCounts;
    powerMap.coolantSides = coolantRes.sideCounts;
    powerMap.powerSideReached = powerRes.sideReached;
    powerMap.coolantSideReached = coolantRes.sideReached;
    powerMap.powerConnectedCount = powerConnectedCount;
    powerMap.connectedCount = powerConnectedCount; // backwards compatibility
    powerMap.coolantConnectedCount = coolantConnectedCount;
    powerMap.powerPerSystem = powerPerSystem;
    powerMap.coolantPerSystem = coolantPerSystem;
    powerMap.totalPower = totalPower;
    powerMap.totalCoolant = totalCoolant;
    powerMap.reactorOnline = reactorOnline;
    powerMap.coolantOnline = coolantOnline;
    powerMap.onlineReactorCount = onlineReactorCount;
    powerMap.totalReactorCount = totalReactorCount;
    powerMap.onlineCoolantCount = onlineCoolantCount;
    powerMap.totalCoolantCount = totalCoolantCount;

    const reactorCoolant = flowEntry ? flowEntry.reactorCoolant : this.traceCoolantToReactor();
    powerMap.reactorCooled = reactorCoolant.connected;
    powerMap.reactorCoolantPath = reactorCoolant.path;
    powerMap.reactorCoolantPaths = reactorCoolant.paths;
    powerMap.reactorCoolingStatus = reactorCoolant.reactorStatus;

    powerMap.powerPaths = powerRes.paths;
    powerMap.coolantPaths = coolantRes.paths;
    const buildPortMap = (positions, rawPortMap) => {
      const out = {};
      for (const p of positions) {
        if (!p) continue;
        const k = `${p.row},${p.col}`;
        const src = rawPortMap?.[k];
        out[k] = {
          N: Boolean(src?.N),
          E: Boolean(src?.E),
          S: Boolean(src?.S),
          W: Boolean(src?.W),
        };
      }
      return out;
    };
    powerMap.reactorPorts = buildPortMap(reactors, powerRes?.portConnected);
    powerMap.coolantPorts = buildPortMap(coolants, coolantRes?.portConnected);
    powerMap.boostedSystems = Array.from(this.boostedSystems);
    powerMap.capacitorSurgingCount = capacitorSurgingCount;

    powerMap.reactorBasePool = isReactorDisabled ? 0 : basePool;
    powerMap.reactorPoolCap = effectiveReactorPool;
    powerMap.reactorOutputUsed = totalPower;
    powerMap.reactorPoolRemaining = Math.max(0, cleanFloat(effectiveReactorPool - totalPower));
    powerMap.powerCaps = powerAlloc.powerCaps || { ...zeroMap };
    powerMap.poolLimited = !isReactorDisabled &&
      totalPower >= effectiveReactorPool - 1e-6 &&
      this.subsystemNodes.some(k => (powerMap[k] || 0) < ((powerMap.powerCaps?.[k] || 0) - 1e-6));

    // 6. Update tile flow indicators
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const tile = this.tiles[r][c];
        if (tile.type === 'void') {
          tile.powerFlow = false;
          tile.coolantFlow = false;
          tile.allocatedPower = 0;
          continue;
        }
        if (powerReach) {
          const idx = r * gridCols + c;
          tile.powerFlow = powerReach[idx] === 1;
          tile.coolantFlow = coolantReach[idx] === 1;
        } else {
          const tileKey = `${r},${c}`;
          tile.powerFlow = powerRes.reachableTiles.has(tileKey);
          tile.coolantFlow = coolantRes.reachableTiles.has(tileKey);
        }
        tile.allocatedPower = tile.powerFlow ? powerPerSystem : 0;
      }
    }

    this.lastPowerMap = powerMap;
    return powerMap;
  }

  /**
   * Serialize grid state for network transmission and snapshot broadcasting
   */
  serialize() {
    return {
      rows: this.rows,
      cols: this.cols,
      isDualGrid: this.isDualGrid,
      bridgeCol: this.bridgeCol,
      bridgeRows: this.bridgeRows ? [...this.bridgeRows] : null,
      hullClass: this.hullClass,
      reactorPos: { ...this.reactorPos },
      coolantPos: { ...this.coolantPos },
      reactorPositions: this.reactorPositions.map(p => ({ ...p })),
      coolantPositions: this.coolantPositions.map(p => ({ ...p })),
      externalSystems: this.externalSystems,
      disabledSystems: Array.from(this.disabledSystems || []),
      boostedSystems: Array.from(this.boostedSystems),
      tiles: this.tiles.map(row =>
        row.map(tile => ({
          row: tile.row,
          col: tile.col,
          type: tile.type,
          orientation: tile.orientation,
          status: tile.status,
          empTimer: tile.empTimer,
          allocatedPower: tile.allocatedPower,
          powerFlow: tile.powerFlow,
          coolantFlow: tile.coolantFlow,
          charge: tile.charge,
          maxCharge: tile.maxCharge,
          discharging: tile.discharging,
          dischargeTimer: tile.dischargeTimer,
        }))
      ),
      lastPowerMap: this.lastPowerMap,
    };
  }
}
