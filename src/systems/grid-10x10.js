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

export const CONDUIT_TYPES = [
  'straight',
  'elbow',
  't_split',
  'cross_bridge',
];

export const HULL_REACTOR_CAPS = {
  corvette: BASE_RESOURCE_POOL,
  frigate: BASE_RESOURCE_POOL,
  dreadnought: BASE_RESOURCE_POOL,
};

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
 * Parses shorthand string cell code into { type, orientation }
 * @param {string} code
 * @returns {{ type: string, orientation: number }}
 */
export function parseLayoutCell(code) {
  if (!code || code === '.') {
    return { type: 'empty', orientation: 0 };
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
 * Broken tiles and EMP-disabled tiles return [] (blocking all conduction).
 * @param {object} tile
 * @returns {Array<string>} list of open port directions ['N', 'E', 'S', 'W']
 */
export function getTilePorts(tile) {
  if (!tile || !tile.type || tile.type === 'empty') return [];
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
  systemCaps = null
) {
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
  for (const key of SUBSYSTEM_NODES) {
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
  for (const key of SUBSYSTEM_NODES) {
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
 * @param {object} sideCounts - Map of systemKey -> count of connected sides (0..4)
 * @param {Set<string>|Array<string>|null} boostedSystems - Set or array of boosted system keys
 * @param {number} [surgeCount=0] - Number of surging capacitors
 * @returns {object} Map of systemKey -> allocated ratio
 */
export function allocateSideSupply(sideCounts, boostedSystems, surgeCount = 0) {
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
  for (const sysKey of SUBSYSTEM_NODES) {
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
 * @param {object} sideCounts - Map of systemKey -> count of connected sides (0..4)
 * @param {number} totalPool - Available reactor pool limit (e.g. 8.8)
 * @param {Set<string>|Array<string>|null} boostedSystems - Set or array of boosted system keys
 * @param {number} [surgeCount=0] - Number of surging capacitors
 * @returns {object} Subsystem power allocations with attached metadata
 */
export function allocatePowerPool(sideCounts, totalPool, boostedSystems, surgeCount = 0) {
  const powerCaps = allocateSideSupply(sideCounts, boostedSystems, surgeCount);
  const allocations = {};
  for (const k of SUBSYSTEM_NODES) {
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

    for (const key of SUBSYSTEM_NODES) {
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
  const rawOutputUsed = cleanFloat(SUBSYSTEM_NODES.reduce((s, k) => s + (allocations[k] || 0), 0));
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

export class ConduitGrid10x10 {
  /**
   * @param {string} hullClass - 'corvette' | 'frigate' | 'dreadnought'
   * @param {object} drydockModules - e.g. { engineer: 'standard_drones' | 'turbo_drones' | 'capacitor_batteries' }
   */
  constructor(hullClass = 'frigate', drydockModules = {}) {
    this.hullClass = hullClass;
    this.drydockModules = { ...drydockModules };
    this.defaultReactorCap = HULL_REACTOR_CAPS[hullClass] ?? BASE_RESOURCE_POOL;

    this.reactorPos = { row: 2, col: 3 };
    this.coolantPos = { row: 2, col: 10 };

    this.subsystemLocations = {};
    for (const sys of EXTERNAL_SYSTEMS) {
      this.subsystemLocations[sys.key] = {
        row: sys.droneAnchor.row,
        col: sys.droneAnchor.col,
      };
    }

    this.boostedSystems = new Set();
    this.lastPowerMap = null;
    this.initGrid();
  }

  /**
   * Initialize 10x10 grid with default layout and optional capacitor drydock modules
   */
  initGrid() {
    if (this.boostedSystems) {
      this.boostedSystems.clear();
    } else {
      this.boostedSystems = new Set();
    }

    this.tiles = Array.from({ length: GRID_ROWS }, (_, r) =>
      Array.from({ length: GRID_COLS }, (_, c) => {
        const parsed = parseLayoutCell(DEFAULT_GRID_LAYOUT[r][c]);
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
    this.setTile(this.reactorPos.row, this.reactorPos.col, {
      type: 'reactor',
      orientation: 0,
    });
    this.setTile(this.coolantPos.row, this.coolantPos.col, {
      type: 'coolant',
      orientation: 0,
    });

    // Capacitor batteries module: replace slots [3, 4] and [4, 4] with capacitors
    if (this.drydockModules?.engineer === 'capacitor_batteries') {
      this.setTile(3, 4, {
        type: 'capacitor',
        orientation: 0,
        charge: 20,
        maxCharge: 20,
      });
      this.setTile(4, 4, {
        type: 'capacitor',
        orientation: 0,
        charge: 20,
        maxCharge: 20,
      });
    }
  }

  /**
   * Get tile by coordinates
   */
  getTile(row, col) {
    if (row < 0 || row >= GRID_ROWS || col < 0 || col >= GRID_COLS) {
      return null;
    }
    return this.tiles[row][col];
  }

  /**
   * Set or update tile at coordinates
   */
  setTile(row, col, tileData) {
    if (row < 0 || row >= GRID_ROWS || col < 0 || col >= GRID_COLS) {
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
   * Rejects rotation on reactor, coolant, capacitor, empty, or broken tiles.
   */
  rotateTile(row, col) {
    const tile = this.getTile(row, col);
    if (!tile) return false;
    if (tile.status === 'broken') return false;
    if (tile.type === 'reactor' || tile.type === 'coolant' || tile.type === 'capacitor' || tile.type === 'empty' || tile.type === 'cross_bridge') {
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
    if (!SUBSYSTEM_NODES.includes(systemKey)) {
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
    if (!SUBSYSTEM_NODES.includes(systemKey)) {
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
   * Damage tile: broken tiles block all conduction and cannot be rotated
   */
  damageTile(row, col) {
    const tile = this.getTile(row, col);
    if (!tile) return false;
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
   * Damage random eligible non-source tiles (excludes empty, reactor, coolant, and already broken)
   */
  damageRandomTiles(count = 1, rng = Math.random) {
    const candidates = [];
    for (let r = 0; r < GRID_ROWS; r++) {
      for (let c = 0; c < GRID_COLS; c++) {
        const t = this.tiles[r][c];
        if (t.type !== 'empty' && t.type !== 'reactor' && t.type !== 'coolant' && t.status !== 'broken') {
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
    for (let r = 0; r < GRID_ROWS; r++) {
      for (let c = 0; c < GRID_COLS; c++) {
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
   * Finds a tile whose orientation !== DEFAULT_GRID_LAYOUT[r][c].orientation (only rotatable pipes)
   * and restores its default orientation, returning true, else false.
   */
  repairOneMisalignedTile() {
    for (let r = 0; r < GRID_ROWS; r++) {
      for (let c = 0; c < GRID_COLS; c++) {
        const defaultParsed = parseLayoutCell(DEFAULT_GRID_LAYOUT[r][c]);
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
   * EMP Blast: disables conduction in a 3x3 region for `duration` seconds
   */
  applyEmpBlast(centerRow, centerCol, duration = 8.0) {
    const affected = [];
    for (let r = Math.max(0, centerRow - 1); r <= Math.min(GRID_ROWS - 1, centerRow + 1); r++) {
      for (let c = Math.max(0, centerCol - 1); c <= Math.min(GRID_COLS - 1, centerCol + 1); c++) {
        const tile = this.tiles[r][c];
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
   * Traces resource flow from sourcePos using independent BFS per open side, never visiting forbiddenPos.
   * Discovers reached external systems and reconstructs shortest path cells.
   *
   * @param {{ row: number, col: number }} sourcePos
   * @param {{ row: number, col: number }} forbiddenPos
   * @returns {{ sideReached: object, sideCounts: object, reached: Set<string>, reachableTiles: Set<string>, paths: object }}
   */
  traceResourcePaths(sourcePos, forbiddenPos) {
    const sideReached = {
      N: new Set(),
      E: new Set(),
      S: new Set(),
      W: new Set(),
    };
    const reached = new Set();
    const reachableTiles = new Set();
    const paths = {};

    const startTile = this.getTile(sourcePos.row, sourcePos.col);
    if (!startTile || startTile.status !== 'nominal' || (startTile.empTimer && startTile.empTimer > 0)) {
      const sideCounts = {};
      for (const key of SUBSYSTEM_NODES) {
        sideCounts[key] = 0;
      }
      return { sideReached, sideCounts, reached, reachableTiles, paths };
    }

    // startTile is nominal and not EMP'd
    reachableTiles.add(`${sourcePos.row},${sourcePos.col}`);
    const startPorts = this.getTilePorts(startTile);

    for (const dir of PORT_DIRECTIONS) {
      if (!startPorts.includes(dir)) continue;

      const offset = DIR_OFFSETS[dir];
      const startNr = sourcePos.row + offset.dr;
      const startNc = sourcePos.col + offset.dc;

      if (startNr < 0 || startNr >= GRID_ROWS || startNc < 0 || startNc >= GRID_COLS) continue;
      if (forbiddenPos && startNr === forbiddenPos.row && startNc === forbiddenPos.col) continue;

      const firstNbr = this.getTile(startNr, startNc);
      if (!firstNbr || firstNbr.status !== 'nominal' || (firstNbr.empTimer && firstNbr.empTimer > 0)) {
        continue;
      }
      const firstPorts = this.getTilePorts(firstNbr);
      if (!firstPorts.includes(OPPOSITE_DIR[dir])) {
        continue;
      }

      // Pre-seed visited with sourcePos so paths cannot re-enter sourcePos to leak out another side
      const visited = new Set([
        `${sourcePos.row},${sourcePos.col}`,
        `${startNr},${startNc}`,
      ]);
      const parentMap = new Map();
      parentMap.set(`${startNr},${startNc}`, { row: sourcePos.row, col: sourcePos.col });
      const queue = [{ row: startNr, col: startNc }];

      while (queue.length > 0) {
        const curr = queue.shift();
        const currKey = `${curr.row},${curr.col}`;
        reachableTiles.add(currKey);

        const tile = this.getTile(curr.row, curr.col);
        const ports = this.getTilePorts(tile);

        // Check perimeter external border connections
        for (const sys of EXTERNAL_SYSTEMS) {
          if (ports.includes(sys.side)) {
            const isBorderCell = sys.cells.some(([cr, cc]) => cr === curr.row && cc === curr.col);
            if (isBorderCell) {
              sideReached[dir].add(sys.key);
              reached.add(sys.key);

              // Reconstruct path from sourcePos to this border exit cell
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

        // Explore neighbors through open matching ports
        for (const nextDir of ports) {
          const nextOffset = DIR_OFFSETS[nextDir];
          const nr = curr.row + nextOffset.dr;
          const nc = curr.col + nextOffset.dc;

          if (nr < 0 || nr >= GRID_ROWS || nc < 0 || nc >= GRID_COLS) continue;
          if (forbiddenPos && nr === forbiddenPos.row && nc === forbiddenPos.col) continue;

          const nbrKey = `${nr},${nc}`;
          if (visited.has(nbrKey)) continue;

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

    const sideCounts = {};
    for (const key of SUBSYSTEM_NODES) {
      let count = 0;
      for (const dir of PORT_DIRECTIONS) {
        if (sideReached[dir].has(key)) {
          count++;
        }
      }
      sideCounts[key] = count;
    }

    return { sideReached, sideCounts, reached, reachableTiles, paths };
  }

  /**
   * Traces BFS reachability from Coolant (2,10) to Reactor (2,3).
   * Coolant can enter via any open reactor port (N, E, S, W) via shortest BFS path
   * (or via an explicit reactorTile.coolantPort override if configured).
   * Coolant cannot pass through the reactor to other tiles.
   *
   * @returns {{ connected: boolean, path: { cells: Array<[number, number]> } | null }}
   */
  traceCoolantToReactor() {
    const cRow = this.coolantPos.r !== undefined ? this.coolantPos.r : this.coolantPos.row;
    const cCol = this.coolantPos.c !== undefined ? this.coolantPos.c : this.coolantPos.col;
    const rRow = this.reactorPos.r !== undefined ? this.reactorPos.r : this.reactorPos.row;
    const rCol = this.reactorPos.c !== undefined ? this.reactorPos.c : this.reactorPos.col;

    const coolantTile = this.getTile(cRow, cCol);
    const reactorTile = this.getTile(rRow, rCol);

    if (
      !coolantTile ||
      coolantTile.status !== 'nominal' ||
      (coolantTile.empTimer && coolantTile.empTimer > 0) ||
      !reactorTile ||
      reactorTile.status !== 'nominal' ||
      (reactorTile.empTimer && reactorTile.empTimer > 0)
    ) {
      return { connected: false, path: null };
    }

    const queue = [{ row: cRow, col: cCol }];
    const visited = new Set([`${cRow},${cCol}`]);
    const parentMap = new Map(); // key `${r},${c}` -> { row, col }

    while (queue.length > 0) {
      const curr = queue.shift();
      const tile = this.getTile(curr.row, curr.col);
      const ports = this.getTilePorts(tile);

      for (const dir of ports) {
        const offset = DIR_OFFSETS[dir];
        const nr = curr.row + offset.dr;
        const nc = curr.col + offset.dc;

        if (nr < 0 || nr >= GRID_ROWS || nc < 0 || nc >= GRID_COLS) continue;

        // Check if neighbor is the reactor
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
            return { connected: true, path: { cells } };
          }
          continue;
        }

        const nbrKey = `${nr},${nc}`;
        if (visited.has(nbrKey)) continue;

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

    return { connected: false, path: null };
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
    for (let r = 0; r < GRID_ROWS; r++) {
      for (let c = 0; c < GRID_COLS; c++) {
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
    const reactorTile = this.getTile(this.reactorPos.row, this.reactorPos.col);
    const coolantTile = this.getTile(this.coolantPos.row, this.coolantPos.col);

    const reactorOnline = Boolean(
      reactorTile && reactorTile.status === 'nominal' && (!reactorTile.empTimer || reactorTile.empTimer <= 0)
    );
    const coolantOnline = Boolean(
      coolantTile && coolantTile.status === 'nominal' && (!coolantTile.empTimer || coolantTile.empTimer <= 0)
    );

    // 3. Trace Resource Paths
    const powerRes = reactorOnline
      ? this.traceResourcePaths(this.reactorPos, this.coolantPos)
      : {
          sideReached: { N: new Set(), E: new Set(), S: new Set(), W: new Set() },
          sideCounts: SUBSYSTEM_NODES.reduce((acc, k) => { acc[k] = 0; return acc; }, {}),
          reached: new Set(),
          reachableTiles: new Set(),
          paths: {},
        };

    const coolantRes = coolantOnline
      ? this.traceResourcePaths(this.coolantPos, this.reactorPos)
      : {
          sideReached: { N: new Set(), E: new Set(), S: new Set(), W: new Set() },
          sideCounts: SUBSYSTEM_NODES.reduce((acc, k) => { acc[k] = 0; return acc; }, {}),
          reached: new Set(),
          reachableTiles: new Set(),
          paths: {},
        };

    // 4. Update discharging capacitors boost & recharge idle capacitors
    let capacitorSurgingCount = 0;
    if (reactorOnline) {
      for (let r = 0; r < GRID_ROWS; r++) {
        for (let c = 0; c < GRID_COLS; c++) {
          const tile = this.tiles[r][c];
          if (tile.type === 'capacitor') {
            const isReachable = powerRes.reachableTiles.has(`${r},${c}`);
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

    // 5. Side-Supply & Pool Allocation
    const basePool = (poolOverride !== null && poolOverride !== undefined)
      ? Math.max(0, Number(poolOverride) || 0)
      : (this.defaultReactorCap ?? BASE_RESOURCE_POOL);

    const isReactorDisabled = !reactorOnline || poolOverride === 0 || basePool <= 0;
    const effectiveReactorPool = isReactorDisabled ? 0 : cleanFloat(basePool + capacitorSurgingCount * CAPACITOR_SURGE_POOL);

    const zeroMap = SUBSYSTEM_NODES.reduce((acc, k) => { acc[k] = 0; return acc; }, {});

    const powerAlloc = isReactorDisabled
      ? zeroMap
      : allocatePowerPool(powerRes.sideCounts, effectiveReactorPool, this.boostedSystems, capacitorSurgingCount);

    const coolantAlloc = !coolantOnline
      ? zeroMap
      : allocateSideSupply(coolantRes.sideCounts, this.boostedSystems, 0);

    let totalPower = 0;
    let totalCoolant = 0;
    const powerMap = {};
    const coolantMap = {};

    for (const sysKey of SUBSYSTEM_NODES) {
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

    const reactorCoolant = this.traceCoolantToReactor();
    powerMap.reactorCooled = reactorCoolant.connected;
    powerMap.reactorCoolantPath = reactorCoolant.path;

    powerMap.powerPaths = powerRes.paths;
    powerMap.coolantPaths = coolantRes.paths;
    powerMap.boostedSystems = Array.from(this.boostedSystems);
    powerMap.capacitorSurgingCount = capacitorSurgingCount;

    powerMap.reactorBasePool = isReactorDisabled ? 0 : cleanFloat(basePool);
    powerMap.reactorPoolCap = effectiveReactorPool;
    powerMap.reactorOutputUsed = totalPower;
    powerMap.reactorPoolRemaining = Math.max(0, cleanFloat(effectiveReactorPool - totalPower));
    powerMap.powerCaps = powerAlloc.powerCaps || { ...zeroMap };
    powerMap.poolLimited = !isReactorDisabled &&
      totalPower >= effectiveReactorPool - 1e-6 &&
      SUBSYSTEM_NODES.some(k => (powerMap[k] || 0) < ((powerMap.powerCaps?.[k] || 0) - 1e-6));

    // 6. Update tile flow indicators
    for (let r = 0; r < GRID_ROWS; r++) {
      for (let c = 0; c < GRID_COLS; c++) {
        const tile = this.tiles[r][c];
        const tileKey = `${r},${c}`;
        tile.powerFlow = powerRes.reachableTiles.has(tileKey);
        tile.coolantFlow = coolantRes.reachableTiles.has(tileKey);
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
      rows: GRID_ROWS,
      cols: GRID_COLS,
      hullClass: this.hullClass,
      reactorPos: { ...this.reactorPos },
      coolantPos: { ...this.coolantPos },
      externalSystems: EXTERNAL_SYSTEMS,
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

export const ConduitGrid = ConduitGrid10x10;
