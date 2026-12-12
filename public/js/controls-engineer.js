/**
 * BROADSIDE HYPERION — Engineer Control Console (14x10 Matrix & Perimeter Canvas)
 *
 * Implements an interactive 14x10 Rectangular Conduit Grid (140 tiles, 812x580)
 * centered in a 1280x820 canvas with 11 external perimeter subsystem boxes,
 * 4 corner drone management stations, dual-resource flow animation (Power Red #ef4444 & Coolant Emerald #22c55e),
 * shortest-path circulation dots with dual-carrier lateral separation and staggered phase,
 * pointer drag-and-drop drone assignment, conduit rotation, capacitor discharge, and live telemetry.
 */

import { getSafeControlFraction } from './thermal-safety.js';
import { getHullDescriptor, toWireHullKey } from '../../shared/hulls/hull-registry.js';

export const CANVAS_WIDTH = 1280;
export const CANVAS_HEIGHT = 820;
export const CANVAS_SIZE = 1280;
export const GRID_ROWS = 10;
export const GRID_COLS = 14;
export const GRID_OFFSET_X = 234;
export const GRID_OFFSET_Y = 120;
export const TILE_SIZE = 58;
export const NS_BOX_W = TILE_SIZE * 2;
export const NS_BOX_H = 104;
export const WE_BOX_W = 204;
export const WE_BOX_H = TILE_SIZE * 2;
export const BOX_GAP = 8;
export const PROTRUSION = 112;

export const DREADNOUGHT_CANVAS_WIDTH = 1480;
export const DREADNOUGHT_CANVAS_HEIGHT = 820;
export const DREADNOUGHT_GRID_ROWS = 11;
export const DREADNOUGHT_GRID_COLS = 21;
export const DREADNOUGHT_TILE_SIZE = 44;
export const DREADNOUGHT_BRIDGE_COL = 10;
export const DREADNOUGHT_BRIDGE_ROWS = [2, 5, 8];
export const DREADNOUGHT_NS_BOX_W = 120;
export const DREADNOUGHT_NS_BOX_H = 122;
export const DREADNOUGHT_WE_BOX_W = 160;
export const DREADNOUGHT_WE_BOX_H = 116;
export const DREADNOUGHT_BOX_GAP = 10;
export const DREADNOUGHT_DRONE_BOX_W = 180;

export const DOT_SPACING = 28;
export const DOT_SPEED = 48;
export const DOT_RADIUS = 3.5;
export const DOT_SPRITE_SIZE = 28;
export const ENGINEER_TARGET_FPS = 30;
export const ENGINEER_FRAME_INTERVAL_MS = 1000 / ENGINEER_TARGET_FPS;
const ENGINEER_FRAME_TOLERANCE_MS = 1.5;

/**
 * Exact 11 perimeter systems situated around the outside of the 14x10 border.
 */
export const EXTERNAL_SYSTEMS = [
  { key: 'weapons_flak', label: 'FLAK CANNONS', short: 'FLAK', side: 'N', cells: [[0, 1], [0, 2]], droneAnchor: { row: 0, col: 1.5 } },
  { key: 'shields_fore', label: 'SHIELD FORE', short: 'SHD FORE', side: 'N', cells: [[0, 6], [0, 7]], droneAnchor: { row: 0, col: 6.5 } },
  { key: 'rcs_thrusters', label: 'RCS THRUSTERS', short: 'RCS', side: 'N', cells: [[0, 11], [0, 12]], droneAnchor: { row: 0, col: 11.5 } },
  { key: 'shields_aft', label: 'SHIELD AFT', short: 'SHD AFT', side: 'S', cells: [[9, 2], [9, 3]], droneAnchor: { row: 9, col: 2.5 } },
  { key: 'main_drive', label: 'MAIN DRIVE', short: 'DRIVE', side: 'S', cells: [[9, 10], [9, 11]], droneAnchor: { row: 9, col: 10.5 } },
  { key: 'weapons_torpedo', label: 'WPN TORPEDO', short: 'TORP', side: 'W', cells: [[1, 0], [2, 0]], droneAnchor: { row: 1.5, col: 0 } },
  { key: 'shields_port', label: 'SHIELD PORT', short: 'SHD PORT', side: 'W', cells: [[4, 0], [5, 0]], droneAnchor: { row: 4.5, col: 0 } },
  { key: 'weapons_laser', label: 'WPN LASER', short: 'LASER', side: 'W', cells: [[7, 0], [8, 0]], droneAnchor: { row: 7.5, col: 0 } },
  { key: 'hyperspace', label: 'HYPERSPACE', short: 'HYPER', side: 'E', cells: [[1, 13], [2, 13]], droneAnchor: { row: 1.5, col: 13 } },
  { key: 'shields_starboard', label: 'SHIELD STBD', short: 'SHD STBD', side: 'E', cells: [[4, 13], [5, 13]], droneAnchor: { row: 4.5, col: 13 } },
  { key: 'weapons_railgun', label: 'WPN RAILGUN', short: 'RAILGUN', side: 'E', cells: [[7, 13], [8, 13]], droneAnchor: { row: 7.5, col: 13 } },
];

/**
 * Enterprise NX-01 perimeter systems: the standard 14x10 layout with the Hyperspace box relabelled `WARP`
 * (the system key and every server message stay `hyperspace`).
 */
export const NX01_EXTERNAL_SYSTEMS = EXTERNAL_SYSTEMS.map((sys) => (
  sys.key === 'hyperspace' ? { ...sys, label: 'WARP DRIVE', short: 'WARP' } : sys
));

/**
 * 16 perimeter systems arranged around the dual 10x11 joined Dreadnought matrix (21x11).
 */
export const DREADNOUGHT_EXTERNAL_SYSTEMS = [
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

/**
 * Exact 11 perimeter systems for the Battlestar Galactica dual joined 21x11 conduit matrix
 * (mirrors BATTLESTAR_EXTERNAL_SYSTEMS in src/systems/grid-10x10.js; port systems on the left
 * sub-grid, starboard systems on the right sub-grid, North = bow, South = stern).
 */
export const BATTLESTAR_EXTERNAL_SYSTEMS = [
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

const DRONE_TARGET_ALIASES = new Map([
  ['mainDrive', 'main_drive'],
  ['flak', 'weapons_flak'],
  ['rcs', 'rcs_thrusters'],
  ['bowPort', 'rcs_thrusters'],
  ['bowStarboard', 'rcs_thrusters'],
  ['sternPort', 'rcs_thrusters'],
  ['sternStarboard', 'rcs_thrusters'],
  ['dorsalRoll', 'rcs_thrusters'],
  ['ventralRoll', 'rcs_thrusters'],
  ['bowDorsal', 'rcs_thrusters'],
  ['bowVentral', 'rcs_thrusters'],
  ['sternDorsal', 'rcs_thrusters'],
  ['sternVentral', 'rcs_thrusters'],
]);

/**
 * Resolves a drone's subsystem target key (including backend/AI aliases) to its
 * canonical 14x10 perimeter system key.
 * @param {string|null|undefined} target
 * @returns {string|null}
 */
export function resolveDroneTargetSystemKey(target) {
  if (typeof target !== 'string' || !target) return null;
  return DRONE_TARGET_ALIASES.get(target) ?? target;
}

/**
 * Clean subsystem labels for telemetry cards and boost toggles (zero decorative emojis).
 */
export const SUBSYSTEM_LABELS = {
  weapons_flak: 'FLAK CANNONS',
  weapons_flak_port: 'PORT FLAK',
  weapons_flak_starboard: 'STBD FLAK',
  shields_fore: 'FORE SHIELDS',
  rcs_thrusters: 'RCS THRUSTERS',
  shields_aft: 'AFT SHIELDS',
  main_drive: 'MAIN DRIVE',
  weapons_torpedo: 'TORPEDO TUBES',
  shields_port: 'PORT SHIELDS',
  weapons_laser: 'PULSE LASERS',
  weapons_laser_f1: 'FORE LASER 1',
  weapons_laser_f2: 'FORE LASER 2',
  weapons_laser_f3: 'FORE LASER 3',
  weapons_laser_a1: 'AFT LASER 1',
  weapons_laser_a2: 'AFT LASER 2',
  weapons_laser_fore: 'FORE HVY LAS',
  weapons_laser_port_fwd: 'PORT FWD LAS',
  weapons_laser_port_aft: 'PORT AFT LAS',
  weapons_laser_stbd_fwd: 'STBD FWD LAS',
  weapons_laser_stbd_aft: 'STBD AFT LAS',
  hyperspace: 'HYPERSPACE DRIVE',
  shields_starboard: 'STARBOARD SHIELDS',
  weapons_railgun: 'RAILGUN',
};

export const SUBSYSTEM_SHORT_LABELS = {
  weapons_flak: 'FLAK',
  weapons_flak_port: 'FLAK PRT',
  weapons_flak_starboard: 'FLAK STB',
  shields_fore: 'SHD FORE',
  rcs_thrusters: 'RCS',
  shields_aft: 'SHD AFT',
  main_drive: 'DRIVE',
  weapons_torpedo: 'TORP',
  shields_port: 'SHD PORT',
  weapons_laser: 'LASER',
  weapons_laser_f1: 'LSR F1',
  weapons_laser_f2: 'LSR F2',
  weapons_laser_f3: 'LSR F3',
  weapons_laser_a1: 'LSR A1',
  weapons_laser_a2: 'LSR A2',
  weapons_laser_fore: 'LSR FORE',
  weapons_laser_port_fwd: 'LSR PF',
  weapons_laser_port_aft: 'LSR PA',
  weapons_laser_stbd_fwd: 'LSR SF',
  weapons_laser_stbd_aft: 'LSR SA',
  hyperspace: 'HYPER',
  shields_starboard: 'SHD STBD',
  weapons_railgun: 'RAILGUN',
};

/**
 * Computes bounding rectangle for an external perimeter box protruding outside the conduit border.
 *
 * @param {object} sys - External system definition
 * @param {number} [gridOffsetX=GRID_OFFSET_X]
 * @param {number} [gridOffsetY=GRID_OFFSET_Y]
 * @param {number} [tileSize=TILE_SIZE]
 * @param {number} [protrusion=PROTRUSION]
 * @param {object|null} [dims=null]
 * @returns {{ x: number, y: number, width: number, height: number }|null}
 */
export function getPerimeterBoxRect(sys, gridOffsetX = GRID_OFFSET_X, gridOffsetY = GRID_OFFSET_Y, tileSize = TILE_SIZE, protrusion = PROTRUSION, dims = null) {
  const gridRows = dims?.gridRows ?? GRID_ROWS;
  const gridCols = dims?.gridCols ?? GRID_COLS;
  const nsBoxW = dims?.nsBoxW ?? NS_BOX_W;
  const nsBoxH = dims?.nsBoxH ?? NS_BOX_H;
  const weBoxW = dims?.weBoxW ?? WE_BOX_W;
  const weBoxH = dims?.weBoxH ?? WE_BOX_H;
  const boxGap = dims?.boxGap ?? BOX_GAP;
  const side = sys.side;
  if (side === 'N') {
    const midCol = (sys.cells[0][1] + sys.cells[1][1]) / 2 + 0.5;
    return {
      x: gridOffsetX + midCol * tileSize - nsBoxW / 2,
      y: gridOffsetY - boxGap - nsBoxH,
      width: nsBoxW,
      height: nsBoxH,
    };
  } else if (side === 'S') {
    const midCol = (sys.cells[0][1] + sys.cells[1][1]) / 2 + 0.5;
    return {
      x: gridOffsetX + midCol * tileSize - nsBoxW / 2,
      y: gridOffsetY + gridRows * tileSize + boxGap,
      width: nsBoxW,
      height: nsBoxH,
    };
  } else if (side === 'W') {
    const midRow = (sys.cells[0][0] + sys.cells[1][0]) / 2 + 0.5;
    return {
      x: gridOffsetX - boxGap - weBoxW,
      y: gridOffsetY + midRow * tileSize - weBoxH / 2,
      width: weBoxW,
      height: weBoxH,
    };
  } else if (side === 'E') {
    const midRow = (sys.cells[0][0] + sys.cells[1][0]) / 2 + 0.5;
    return {
      x: gridOffsetX + gridCols * tileSize + boxGap,
      y: gridOffsetY + midRow * tileSize - weBoxH / 2,
      width: weBoxW,
      height: weBoxH,
    };
  }
  return null;
}

/**
 * Computes bounding rectangle for corner drone management boxes (indices 0..3).
 * Order: 0 -> Bottom-Left (BL), 1 -> Bottom-Right (BR), 2 -> Top-Left (TL), 3 -> Top-Right (TR)
 *
 * @param {number} droneIndex
 * @param {number} [canvasWidth=CANVAS_WIDTH]
 * @param {number} [canvasHeight=CANVAS_HEIGHT]
 * @param {number|null} [boxWidth=null]
 * @returns {{ x: number, y: number, width: number, height: number, corner: string }}
 */
export function getCornerDroneBoxRect(droneIndex, canvasWidth = CANVAS_WIDTH, canvasHeight = CANVAS_HEIGHT, boxWidth = null) {
  const index = Number(droneIndex) % 4;
  if (boxWidth != null || canvasWidth > CANVAS_WIDTH) {
    const w = boxWidth ?? DREADNOUGHT_DRONE_BOX_W;
    const h = 116;
    const margin = 16;
    const topY = 20;
    const botY = canvasHeight - 20 - h;
    if (index === 0) return { x: margin, y: botY, width: w, height: h, corner: 'BL' };
    if (index === 1) return { x: canvasWidth - margin - w, y: botY, width: w, height: h, corner: 'BR' };
    if (index === 2) return { x: margin, y: topY, width: w, height: h, corner: 'TL' };
    return { x: canvasWidth - margin - w, y: topY, width: w, height: h, corner: 'TR' };
  }
  if (index === 0) {
    return { x: 22, y: canvasHeight - 112, width: 204, height: 104, corner: 'BL' };
  } else if (index === 1) {
    return { x: canvasWidth - 226, y: canvasHeight - 112, width: 204, height: 104, corner: 'BR' };
  } else if (index === 2) {
    return { x: 22, y: 8, width: 204, height: 104, corner: 'TL' };
  } else {
    return { x: canvasWidth - 226, y: 8, width: 204, height: 104, corner: 'TR' };
  }
}

/**
 * Canonical unordered segment representation between two points.
 *
 * @param {number} ax
 * @param {number} ay
 * @param {number} bx
 * @param {number} by
 * @returns {{ key: string, pMin: {x, y}, pMax: {x, y}, nx: number, ny: number, len: number }}
 */
export function normalizeSeg(ax, ay, bx, by) {
  const p1 = { x: Math.round(ax), y: Math.round(ay) };
  const p2 = { x: Math.round(bx), y: Math.round(by) };
  const isP1Min = p1.x < p2.x || (p1.x === p2.x && p1.y < p2.y);
  const pMin = isP1Min ? p1 : p2;
  const pMax = isP1Min ? p2 : p1;
  const key = `${pMin.x},${pMin.y}_${pMax.x},${pMax.y}`;
  const dx = pMax.x - pMin.x;
  const dy = pMax.y - pMin.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  return { key, pMin, pMax, nx, ny, len };
}

/**
 * Computes lateral offset and phase shift for dual-carrier flow dots.
 *
 * @param {'power'|'coolant'} carrierType
 * @param {boolean} isDualCarrier
 * @param {{ nx: number, ny: number }} normal
 * @returns {{ offsetX: number, offsetY: number, phase: number }}
 */
export function computeDualCarrierOffset(carrierType, isDualCarrier, normal) {
  if (!isDualCarrier || !normal) {
    return { offsetX: 0, offsetY: 0, phase: 0 };
  }
  const isPower = carrierType === 'power';
  const mag = isPower ? 3.5 : -3.5;
  const phase = isPower ? 0 : 0.5 * DOT_SPACING;
  return {
    offsetX: normal.nx * mag,
    offsetY: normal.ny * mag,
    phase,
  };
}

/**
 * Builds continuous polyline points from path descriptor:
 * Source center -> each cell center -> exit border edge -> external subsystem box.
 */
export function buildPathPolyline(pathInfo, sourcePos, gridOffsetX = GRID_OFFSET_X, gridOffsetY = GRID_OFFSET_Y, tileSize = TILE_SIZE, gridCols = GRID_COLS, gridRows = GRID_ROWS) {
  if (!pathInfo || !pathInfo.cells || !pathInfo.cells.length) return [];
  const points = [];
  for (const c of pathInfo.cells) {
    const r = Array.isArray(c) ? c[0] : (c.row ?? c.r);
    const col = Array.isArray(c) ? c[1] : (c.col ?? c.c);
    if (r !== undefined && col !== undefined) {
      points.push({
        x: gridOffsetX + col * tileSize + tileSize / 2,
        y: gridOffsetY + r * tileSize + tileSize / 2,
      });
    }
  }

  const lastCell = pathInfo.cells[pathInfo.cells.length - 1];
  const lastRow = Array.isArray(lastCell) ? lastCell[0] : (lastCell.row ?? lastCell.r);
  const lastCol = Array.isArray(lastCell) ? lastCell[1] : (lastCell.col ?? lastCell.c);
  const lastX = gridOffsetX + lastCol * tileSize + tileSize / 2;
  const lastY = gridOffsetY + lastRow * tileSize + tileSize / 2;
  const exitDir = pathInfo.exitDir;

  if (exitDir === 'N') {
    points.push({ x: lastX, y: gridOffsetY });
    points.push({ x: lastX, y: gridOffsetY - 42 });
  } else if (exitDir === 'S') {
    points.push({ x: lastX, y: gridOffsetY + gridRows * tileSize });
    points.push({ x: lastX, y: gridOffsetY + gridRows * tileSize + 42 });
  } else if (exitDir === 'W') {
    points.push({ x: gridOffsetX, y: lastY });
    points.push({ x: gridOffsetX - 42, y: lastY });
  } else if (exitDir === 'E') {
    points.push({ x: gridOffsetX + gridCols * tileSize, y: lastY });
    points.push({ x: gridOffsetX + gridCols * tileSize + 42, y: lastY });
  }
  return points;
}

/**
 * Builds continuous cell-center polyline for the internal coolant-to-reactor path.
 */
export function buildReactorCoolantPolyline(pathInfo, gridOffsetX = GRID_OFFSET_X, gridOffsetY = GRID_OFFSET_Y, tileSize = TILE_SIZE) {
  if (!pathInfo || !pathInfo.cells || pathInfo.cells.length < 2) return null;
  const poly = [];
  for (const c of pathInfo.cells) {
    const row = Array.isArray(c) ? c[0] : (c.row ?? c.r);
    const col = Array.isArray(c) ? c[1] : (c.col ?? c.c);
    if (row !== undefined && col !== undefined) {
      poly.push({
        x: gridOffsetX + col * tileSize + tileSize / 2,
        y: gridOffsetY + row * tileSize + tileSize / 2,
      });
    }
  }
  return poly.length >= 2 ? poly : null;
}

const SOURCE_PORT_DIRS = ['N', 'E', 'S', 'W'];
const SOURCE_PORT_OFFSETS = {
  N: { dr: -1, dc: 0 },
  E: { dr: 0, dc: 1 },
  S: { dr: 1, dc: 0 },
  W: { dr: 0, dc: -1 },
};
const SOURCE_PORT_OPPOSITES = { N: 'S', S: 'N', E: 'W', W: 'E' };

function getLocalConduitPorts(tile) {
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
 * Pure BFS helper computing whether each cardinal port (N/E/S/W) of a reactor or
 * coolant source tile reaches at least one active (non-disabled) external perimeter facility.
 */
export function computeSourcePortConnections(grid, sourceTile, externalSystems = EXTERNAL_SYSTEMS, disabledSystems = null) {
  const result = { N: false, E: false, S: false, W: false };
  if (
    !grid?.tiles ||
    !sourceTile ||
    sourceTile.row === undefined ||
    sourceTile.col === undefined ||
    sourceTile.status !== 'nominal' ||
    (sourceTile.empTimer || 0) > 0
  ) {
    return result;
  }

  const tiles = grid.tiles;
  const rows = grid.rows || tiles.length;
  const cols = grid.cols || tiles[0]?.length || 0;
  const systems = Array.isArray(externalSystems) ? externalSystems : EXTERNAL_SYSTEMS;
  const disabledSet = disabledSystems instanceof Set
    ? disabledSystems
    : (disabledSystems ? new Set(disabledSystems) : new Set());

  const blockedKeys = new Set();
  for (let r = 0; r < rows; r++) {
    const rowArr = tiles[r];
    if (!rowArr) continue;
    for (let c = 0; c < cols; c++) {
      const t = rowArr[c];
      if (t && (t.type === 'reactor' || t.type === 'coolant')) {
        blockedKeys.add(`${r},${c}`);
      }
    }
  }

  const startPorts = getLocalConduitPorts(sourceTile);
  const sourceKey = `${sourceTile.row},${sourceTile.col}`;

  for (const dir of SOURCE_PORT_DIRS) {
    if (!startPorts.includes(dir)) continue;

    const offset = SOURCE_PORT_OFFSETS[dir];
    const startNr = sourceTile.row + offset.dr;
    const startNc = sourceTile.col + offset.dc;
    if (startNr < 0 || startNr >= rows || startNc < 0 || startNc >= cols) continue;

    const firstKey = `${startNr},${startNc}`;
    if (blockedKeys.has(firstKey)) continue;

    const firstNbr = tiles[startNr]?.[startNc];
    const firstPorts = getLocalConduitPorts(firstNbr);
    if (!firstPorts.includes(SOURCE_PORT_OPPOSITES[dir])) continue;

    const visited = new Set([sourceKey, firstKey]);
    const queue = [{ row: startNr, col: startNc }];
    let head = 0;

    while (head < queue.length && !result[dir]) {
      const curr = queue[head++];
      const tile = tiles[curr.row]?.[curr.col];
      const ports = getLocalConduitPorts(tile);

      for (const sys of systems) {
        if (disabledSet.has(sys.key)) continue;
        if (ports.includes(sys.side) && sys.cells.some(([cr, cc]) => cr === curr.row && cc === curr.col)) {
          result[dir] = true;
          break;
        }
      }
      if (result[dir]) break;

      for (const nextDir of ports) {
        const nextOffset = SOURCE_PORT_OFFSETS[nextDir];
        const nr = curr.row + nextOffset.dr;
        const nc = curr.col + nextOffset.dc;
        if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;

        const nbrKey = `${nr},${nc}`;
        if (blockedKeys.has(nbrKey) || visited.has(nbrKey)) continue;

        const nbrPorts = getLocalConduitPorts(tiles[nr]?.[nc]);
        if (nbrPorts.includes(SOURCE_PORT_OPPOSITES[nextDir])) {
          visited.add(nbrKey);
          queue.push({ row: nr, col: nc });
        }
      }
    }
  }

  return result;
}

/**
 * Discovers shared segments between Power and Coolant shortest paths.
 */
export function computeDualCarrierSegments(powerInput, coolantInput, geometry = {}) {
  const gridOffsetX = geometry.gridOffsetX ?? GRID_OFFSET_X;
  const gridOffsetY = geometry.gridOffsetY ?? GRID_OFFSET_Y;
  const tileSize = geometry.tileSize ?? TILE_SIZE;
  const gridCols = geometry.gridCols ?? GRID_COLS;
  const gridRows = geometry.gridRows ?? GRID_ROWS;

  const powerPolylines = Array.isArray(powerInput)
    ? powerInput
    : Object.values(powerInput || {}).map(p => buildPathPolyline(p, { row: 2, col: 3 }, gridOffsetX, gridOffsetY, tileSize, gridCols, gridRows));

  const coolantPolylines = Array.isArray(coolantInput)
    ? coolantInput
    : Object.values(coolantInput || {}).map(p => buildPathPolyline(p, { row: 2, col: 10 }, gridOffsetX, gridOffsetY, tileSize, gridCols, gridRows));

  if (Array.isArray(geometry.reactorCoolantPaths) && geometry.reactorCoolantPaths.length > 0) {
    for (const rp of geometry.reactorCoolantPaths) {
      if (rp?.cells?.length > 1) {
        const rPoly = buildReactorCoolantPolyline(rp, gridOffsetX, gridOffsetY, tileSize);
        if (rPoly) {
          coolantPolylines.push(rPoly);
        }
      }
    }
  } else if (geometry.reactorCoolantPath?.cells?.length > 1) {
    const rPoly = buildReactorCoolantPolyline(geometry.reactorCoolantPath, gridOffsetX, gridOffsetY, tileSize);
    if (rPoly) {
      coolantPolylines.push(rPoly);
    }
  }

  const powerSegments = new Set();
  const segmentNormals = new Map();

  for (const poly of powerPolylines) {
    for (let i = 0; i < poly.length - 1; i++) {
      const seg = normalizeSeg(poly[i].x, poly[i].y, poly[i + 1].x, poly[i + 1].y);
      powerSegments.add(seg.key);
      if (!segmentNormals.has(seg.key)) {
        segmentNormals.set(seg.key, seg);
      }
    }
  }

  const sharedSegments = new Set();
  for (const poly of coolantPolylines) {
    for (let i = 0; i < poly.length - 1; i++) {
      const seg = normalizeSeg(poly[i].x, poly[i].y, poly[i + 1].x, poly[i + 1].y);
      if (!segmentNormals.has(seg.key)) {
        segmentNormals.set(seg.key, seg);
      }
      if (powerSegments.has(seg.key)) {
        sharedSegments.add(seg.key);
      }
    }
  }

  return {
    sharedSegments,
    powerPolylines,
    coolantPolylines,
    segmentNormals,
  };
}

/**
 * Deduplicates shared trunk segments per carrier while preserving continuous distance
 * from each carrier's source and dual-carrier lateral separation offsets.
 *
 * @param {Array<Array<{x: number, y: number}>>} powerPolylines
 * @param {Array<Array<{x: number, y: number}>>} coolantPolylines
 * @param {Set<string>} [sharedSegments]
 * @param {Map<string, object>} [segmentNormals]
 * @returns {{ power: Array<object>, coolant: Array<object> }}
 */
export function buildCarrierDotSegments(powerPolylines, coolantPolylines, sharedSegments, segmentNormals) {
  const buildForCarrier = (polylines, carrierType) => {
    const out = [];
    if (!Array.isArray(polylines) || polylines.length === 0) return out;
    const seen = new Set();

    for (const poly of polylines) {
      if (!poly || poly.length < 2) continue;
      let dist = 0;
      for (let i = 0; i < poly.length - 1; i++) {
        const pA = poly[i];
        const pB = poly[i + 1];
        const dx = pB.x - pA.x;
        const dy = pB.y - pA.y;
        const len = Math.hypot(dx, dy);
        if (len <= 0) continue;

        const x1 = Math.round(pA.x);
        const y1 = Math.round(pA.y);
        const x2 = Math.round(pB.x);
        const y2 = Math.round(pB.y);
        const isP1Min = x1 < x2 || (x1 === x2 && y1 < y2);
        const segKey = isP1Min ? `${x1},${y1}_${x2},${y2}` : `${x2},${y2}_${x1},${y1}`;
        const norm = (segmentNormals && typeof segmentNormals.get === 'function' && segmentNormals.get(segKey))
          || normalizeSeg(pA.x, pA.y, pB.x, pB.y);

        if (!seen.has(norm.key)) {
          seen.add(norm.key);
          const isDual = Boolean(sharedSegments && typeof sharedSegments.has === 'function' && sharedSegments.has(norm.key));
          const offset = isDual ? computeDualCarrierOffset(carrierType, true, norm) : null;
          out.push({
            key: norm.key,
            ax: pA.x,
            ay: pA.y,
            dx,
            dy,
            len,
            invLen: 1 / len,
            startDist: dist,
            offsetX: offset ? offset.offsetX : 0,
            offsetY: offset ? offset.offsetY : 0,
          });
        }
        dist += len;
      }
    }
    return out;
  };

  return {
    power: buildForCarrier(powerPolylines, 'power'),
    coolant: buildForCarrier(coolantPolylines, 'coolant'),
  };
}

/**
 * Ion surge scramble flash: ~4 Hz square-ish pulse, alpha between 0.25 and 0.7.
 *
 * @param {number} t - Time in seconds
 * @returns {number} Flash alpha
 */
export function getIonScrambleFlashAlpha(t = 0) {
  const s = Math.sin(2 * Math.PI * 4 * t);
  // Soft-clipped sine gives a square-ish pulse
  const sq = Math.max(-1, Math.min(1, s * 3)) * 0.5 + 0.5;
  return 0.25 + 0.45 * sq;
}

/**
 * Returns true while the ship's ion scramble alert is active.
 *
 * @param {object|null} alert - ship.ionScrambleAlert
 * @returns {boolean}
 */
export function isIonScrambleAlertActive(alert) {
  return Boolean(alert && Array.isArray(alert.tiles) && alert.tiles.length > 0 && Number(alert.remaining) > 0);
}

/**
 * True when (row, col) is one of the alert's scrambled tiles.
 *
 * @param {object|null} alert - ship.ionScrambleAlert
 * @param {number} row
 * @param {number} col
 * @returns {boolean}
 */
export function isTileIonScrambled(alert, row, col) {
  if (!isIonScrambleAlertActive(alert)) return false;
  return alert.tiles.some(t => t && t.row === row && t.col === col);
}

/**
 * Resolves current health percentage [0, 100] for an external subsystem hardware component.
 *
 * @param {object} ship
 * @param {string} subsystemKey
 * @returns {number}
 */
export function getComponentHealth(ship, subsystemKey) {
  if (!ship) return 100;
  let rawHealth = 100;
  if (subsystemKey === 'weapons_flak') {
    rawHealth = ship.weapons?.flakHealth ?? ship.weapons?.flakHardware?.health ?? 100;
  } else if (subsystemKey === 'weapons_flak_port' || subsystemKey === 'weapons_flak_starboard') {
    const side = subsystemKey === 'weapons_flak_port' ? 'port' : 'starboard';
    rawHealth = ship.weapons?.flakSides?.[side]?.health ?? ship.weapons?.flakHealth ?? ship.weapons?.flakHardware?.health ?? 100;
  } else if (subsystemKey.startsWith('shields_')) {
    const q = subsystemKey.replace('shields_', '');
    const maxHp = typeof ship.shields?.maxHp === 'object'
      ? (ship.shields.maxHp[q] || 100)
      : (ship.shields?.maxHp || 100);
    rawHealth = ship.shields?.emitterHealth?.[q] ?? ship.shields?.subsystemHealth?.[q] ?? (
      ship.shields?.hp?.[q] !== undefined ? (ship.shields.hp[q] / maxHp) * 100 : 100
    );
  } else if (subsystemKey === 'rcs_thrusters') {
    const thrusters = Object.values(ship.thrusters || {});
    if (thrusters.length > 0) {
      rawHealth = Math.min(...thrusters.map(t => t.health ?? 100));
    } else {
      rawHealth = 100;
    }
  } else if (subsystemKey === 'main_drive') {
    rawHealth = ship.mainDrive?.health ?? 100;
  } else if (subsystemKey === 'weapons_torpedo') {
    rawHealth = ship.weapons?.torpedoHealth ?? 100;
  } else if (subsystemKey.startsWith('weapons_laser_')) {
    const matchingTurrets = Array.isArray(ship.weapons?.turrets)
      ? ship.weapons.turrets.filter(tr => tr.systemKey === subsystemKey || (`weapons_${tr.id}`) === subsystemKey)
      : [];
    if (matchingTurrets.length > 0) {
      rawHealth = Math.min(...matchingTurrets.map(tr => tr.health ?? tr.hardware?.health ?? 100));
    } else {
      rawHealth = ship.weapons?.laserHealth ?? 100;
    }
  } else if (subsystemKey === 'weapons_laser') {
    rawHealth = ship.weapons?.laserHealth ?? 100;
  } else if (subsystemKey === 'weapons_railgun') {
    rawHealth = ship.weapons?.railgunHealth ?? 100;
  } else if (subsystemKey === 'hyperspace') {
    rawHealth = ship.hyperspace?.health ?? ship.ship?.hyperspace?.health ?? 100;
  }
  return Math.max(0, Math.min(100, Math.round(rawHealth)));
}

/**
 * Resolves overheated & failed thermal flags for a perimeter subsystem key.
 *
 * @param {object|null|undefined} ship
 * @param {string} subsystemKey
 * @returns {{ overheated: boolean, failed: boolean }}
 */
function getSubsystemThermalFlags(ship, subsystemKey) {
  if (!ship) return { overheated: false, failed: false };
  const t = ship.thermal || {};
  if (subsystemKey === 'weapons_flak_port' || subsystemKey === 'weapons_flak_starboard') {
    const side = subsystemKey === 'weapons_flak_port' ? 'port' : 'starboard';
    const sideObj = ship.weapons?.flakSides?.[side];
    const sThermal = t.flak?.[side] || sideObj?.thermal;
    if (sideObj || sThermal) {
      return {
        overheated: Boolean(sideObj?.overheated || sThermal?.overheated),
        failed: Boolean(sideObj?.failed || sThermal?.failed),
      };
    }
    return {
      overheated: Boolean(t.flak?.overheated || ship.weapons?.flakOverheated),
      failed: Boolean(t.flak?.failed),
    };
  }
  if (subsystemKey === 'weapons_flak') {
    return {
      overheated: Boolean(t.flak?.overheated || ship.weapons?.flakOverheated),
      failed: Boolean(t.flak?.failed),
    };
  }
  if (subsystemKey.startsWith('weapons_laser_')) {
    const turretThermal = t.turretThermal?.[subsystemKey];
    const matchingTurrets = Array.isArray(ship.weapons?.turrets)
      ? ship.weapons.turrets.filter(tr => tr.systemKey === subsystemKey || (`weapons_${tr.id}`) === subsystemKey)
      : [];
    if (turretThermal || matchingTurrets.length > 0) {
      return {
        overheated: Boolean(turretThermal?.overheated || matchingTurrets.some(tr => tr.overheated || tr.thermal?.overheated)),
        failed: Boolean(turretThermal?.failed || matchingTurrets.some(tr => tr.failed || tr.thermal?.failed)),
      };
    }
  }
  if (subsystemKey === 'weapons_laser') {
    return {
      overheated: Boolean(t.laser?.overheated || ship.weapons?.overheated),
      failed: Boolean(t.laser?.failed),
    };
  }
  if (subsystemKey === 'weapons_railgun') {
    return {
      overheated: Boolean(t.railgun?.overheated || ship.weapons?.railgunOverheated),
      failed: Boolean(t.railgun?.failed),
    };
  }
  if (subsystemKey === 'weapons_torpedo') {
    return {
      overheated: Boolean(t.torpedo?.overheated || ship.weapons?.torpedoOverheated),
      failed: Boolean(t.torpedo?.failed),
    };
  }
  if (subsystemKey === 'main_drive') {
    return {
      overheated: Boolean(t.mainDrive?.overheated || ship.mainDrive?.overheated),
      failed: Boolean(t.mainDrive?.failed || ship.mainDrive?.failed),
    };
  }
  if (subsystemKey === 'rcs_thrusters') {
    return {
      overheated: Boolean(t.rcs?.overheated),
      failed: Boolean(t.rcs?.failed),
    };
  }
  if (subsystemKey === 'hyperspace') {
    return {
      overheated: Boolean(t.hyperspace?.overheated || ship.hyperspace?.overheated),
      failed: Boolean(t.hyperspace?.failed || ship.hyperspace?.failed),
    };
  }
  if (subsystemKey.startsWith('shields_')) {
    const q = subsystemKey.replace('shields_', '');
    const shOver = t.shields?.overheated;
    const overheated = Boolean(
      t.shields?.[q]?.overheated ||
      (shOver && typeof shOver === 'object' ? shOver[q] : shOver)
    );
    const failed = Boolean(ship.shields?.failed?.[q] || t.shields?.[q]?.failed);
    return { overheated, failed };
  }
  return { overheated: false, failed: false };
}

/**
 * Summarizes individual RCS jet damage counts across all thruster banks on a ship.
 *
 * @param {object} ship
 * @returns {{ total: number, intact: number, damaged: number, broken: number }}
 */
export function getRcsThrusterDamageSummary(ship) {
  const thrusters = Object.values(ship?.thrusters || {});
  let intact = 0;
  let damaged = 0;
  let broken = 0;
  for (const t of thrusters) {
    const h = t?.health ?? 100;
    if (h <= 0) broken++;
    else if (h < 100) damaged++;
    else intact++;
  }
  return { total: thrusters.length, intact, damaged, broken };
}

/**
 * Interpolates an RGB hex color from green (100%) to yellow (50%) to red (0%).
 *
 * @param {number} hp
 * @returns {string}
 */
export function getComponentHealthColor(hp) {
  const pct = Math.max(0, Math.min(100, Number.isFinite(hp) ? hp : 100));
  let r;
  let g;
  let b;
  if (pct >= 50) {
    const t = (pct - 50) / 50;
    r = Math.round(250 + (34 - 250) * t);
    g = Math.round(204 + (197 - 204) * t);
    b = Math.round(21 + (94 - 21) * t);
  } else {
    const t = pct / 50;
    r = Math.round(239 + (250 - 239) * t);
    g = Math.round(68 + (204 - 68) * t);
    b = Math.round(68 + (21 - 68) * t);
  }
  const toHex = (n) => n.toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export class EngineerController {
  /**
   * @param {object} [options={}]
   * @param {function} [options.send] - Network send callback: send(msg)
   * @param {object} [options.sound] - SoundSynthesizer instance
   */
  constructor(options = {}) {
    this.send = typeof options === 'function' ? options : (options.send || options.sendInput || (() => {}));
    this.sound = options.sound || options.soundSynth || null;
    this.isActive = options.isActive !== undefined ? Boolean(options.isActive) : true;

    this.grid = null;
    this.drones = [];
    this.powerMap = null;
    this.ship = null;
    this.latestSnapshot = null;
    this.capacitorStates = null;
    this._capacitorStateMap = new Map();
    this._capacitorStateMapSrc = null;

    this.selectedDroneId = null;
    this.draggedDrone = null;
    this.hoveredSubsystemKey = null;
    this._pendingTap = null;

    this._animTime = 0;
    this.animTime = 0;
    this._rafId = null;
    this._forceRenderNextRaf = false;

    this._dotSprites = null;
    this._flowCache = null;
    this._staticCanvas = null;
    this._staticCtx = null;
    this._staticLayerKey = null;
    this._isBakingStatic = false;
    this._lastHudPills = null;

    this.bound = false;
    this._listeners = [];

    this.canvasWidth = CANVAS_WIDTH;
    this.canvasHeight = CANVAS_HEIGHT;
    this.canvasSize = CANVAS_WIDTH;
    this.gridOffsetX = GRID_OFFSET_X;
    this.gridOffsetY = GRID_OFFSET_Y;
    this.tileSize = TILE_SIZE;
    this.gridRows = GRID_ROWS;
    this.gridCols = GRID_COLS;
    this.protrusion = PROTRUSION;
    this.isDualGrid = false;
    this.bridgeCol = null;
    this.bridgeRows = null;
    this.nsBoxW = NS_BOX_W;
    this.nsBoxH = NS_BOX_H;
    this.weBoxW = WE_BOX_W;
    this.weBoxH = WE_BOX_H;
    this.boxGap = BOX_GAP;
    this.droneBoxW = 204;
    this.externalSystems = EXTERNAL_SYSTEMS;
    this._gridSignature = null;

    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      this.bind();
    }

    if (this.isActive) {
      this.startAnimationLoop();
    }
  }

  _getBoxDims() {
    return {
      gridRows: this.gridRows,
      gridCols: this.gridCols,
      nsBoxW: this.nsBoxW,
      nsBoxH: this.nsBoxH,
      weBoxW: this.weBoxW,
      weBoxH: this.weBoxH,
      boxGap: this.boxGap,
    };
  }

  /**
   * Switches canvas dimensions, box geometry, and system list dynamically between
   * standard 14x10 hulls and the 21x11 dual joined matrices (Yamato Dreadnought and Battlestar Galactica).
   */
  _syncGridGeometry(gridData) {
    const hullClass = gridData?.hullClass || this.ship?.hullClass || '';
    const hullDesc = hullClass ? getHullDescriptor(hullClass) : null;
    const isDual = Boolean(
      gridData?.isDualGrid ||
      (gridData?.cols === DREADNOUGHT_GRID_COLS && gridData?.rows === DREADNOUGHT_GRID_ROWS) ||
      hullDesc?.grid?.isDualGrid
    );
    const targetRows = isDual ? DREADNOUGHT_GRID_ROWS : (gridData?.rows || hullDesc?.grid?.rows || GRID_ROWS);
    const targetCols = isDual ? DREADNOUGHT_GRID_COLS : (gridData?.cols || hullDesc?.grid?.cols || GRID_COLS);
    const rawExternal = Array.isArray(gridData?.externalSystems) && gridData.externalSystems.length > 0
      ? gridData.externalSystems
      : null;
    const extKeysSig = rawExternal ? rawExternal.map(s => s?.key || '').join(',') : '';
    const nextSignature = `${targetRows}x${targetCols}|${isDual ? 1 : 0}|${hullClass}|${extKeysSig}`;

    if (nextSignature === this._gridSignature) {
      return false;
    }

    this._gridSignature = nextSignature;
    this.isDualGrid = isDual;
    if (isDual) {
      this.canvasWidth = DREADNOUGHT_CANVAS_WIDTH;
      this.canvasHeight = DREADNOUGHT_CANVAS_HEIGHT;
      this.canvasSize = DREADNOUGHT_CANVAS_WIDTH;
      this.gridRows = DREADNOUGHT_GRID_ROWS;
      this.gridCols = DREADNOUGHT_GRID_COLS;
      this.tileSize = DREADNOUGHT_TILE_SIZE;
      this.gridOffsetX = (DREADNOUGHT_CANVAS_WIDTH - DREADNOUGHT_GRID_COLS * DREADNOUGHT_TILE_SIZE) / 2;
      this.gridOffsetY = (DREADNOUGHT_CANVAS_HEIGHT - DREADNOUGHT_GRID_ROWS * DREADNOUGHT_TILE_SIZE) / 2;
      this.bridgeCol = gridData?.bridgeCol ?? DREADNOUGHT_BRIDGE_COL;
      this.bridgeRows = Array.isArray(gridData?.bridgeRows) ? gridData.bridgeRows : DREADNOUGHT_BRIDGE_ROWS;
      this.nsBoxW = DREADNOUGHT_NS_BOX_W;
      this.nsBoxH = DREADNOUGHT_NS_BOX_H;
      this.weBoxW = DREADNOUGHT_WE_BOX_W;
      this.weBoxH = DREADNOUGHT_WE_BOX_H;
      this.boxGap = DREADNOUGHT_BOX_GAP;
      this.droneBoxW = DREADNOUGHT_DRONE_BOX_W;
    } else {
      this.canvasWidth = CANVAS_WIDTH;
      this.canvasHeight = CANVAS_HEIGHT;
      this.canvasSize = CANVAS_WIDTH;
      this.gridRows = GRID_ROWS;
      this.gridCols = GRID_COLS;
      this.tileSize = TILE_SIZE;
      this.gridOffsetX = GRID_OFFSET_X;
      this.gridOffsetY = GRID_OFFSET_Y;
      this.bridgeCol = null;
      this.bridgeRows = null;
      this.nsBoxW = NS_BOX_W;
      this.nsBoxH = NS_BOX_H;
      this.weBoxW = WE_BOX_W;
      this.weBoxH = WE_BOX_H;
      this.boxGap = BOX_GAP;
      this.droneBoxW = 204;
    }

    const wireHull = hullClass ? toWireHullKey(hullClass) : '';
    if (rawExternal) {
      this.externalSystems = rawExternal.map((sys) => ({
        ...sys,
        label: sys.label || SUBSYSTEM_LABELS[sys.key] || sys.key,
        short: sys.short || SUBSYSTEM_SHORT_LABELS[sys.key] || sys.label || sys.key,
      }));
    } else if (wireHull === 'battlestar') {
      this.externalSystems = BATTLESTAR_EXTERNAL_SYSTEMS;
    } else if (wireHull === 'nx01' && !isDual) {
      this.externalSystems = NX01_EXTERNAL_SYSTEMS;
    } else if (isDual) {
      this.externalSystems = DREADNOUGHT_EXTERNAL_SYSTEMS;
    } else {
      this.externalSystems = EXTERNAL_SYSTEMS;
    }

    this._staticLayerKey = null;
    this._flowCache = null;

    if (typeof document !== 'undefined') {
      const canvas = typeof document.getElementById === 'function' ? document.getElementById('engineer-grid-canvas') : null;
      if (canvas) {
        if (canvas.width !== this.canvasWidth) canvas.width = this.canvasWidth;
        if (canvas.height !== this.canvasHeight) canvas.height = this.canvasHeight;
        canvas.classList?.toggle?.('dreadnought-grid', isDual);
      }
      const titleEl = typeof document.querySelector === 'function' ? document.querySelector('#console-engineer .panel-title') : null;
      if (titleEl) {
        titleEl.textContent = isDual
          ? (wireHull === 'battlestar' ? 'DUAL 10x11 BATTLESTAR CONDUIT MATRIX' : 'DUAL 10x11 DREADNOUGHT CONDUIT MATRIX')
          : '14x10 POWER CONDUIT MATRIX';
      }
    }
    return true;
  }

  /**
   * Starts continuous RAF render loop throttled to ~30 FPS (with immediate redraw on user interaction).
   */
  startAnimationLoop() {
    if (this._rafId || typeof requestAnimationFrame !== 'function') return;
    let lastRenderTime = -Infinity;

    const loop = (currentTime) => {
      if (!this.isActive) {
        this._rafId = null;
        return;
      }
      const elapsedMs = currentTime - lastRenderTime;
      if (this._forceRenderNextRaf || elapsedMs >= ENGINEER_FRAME_INTERVAL_MS - ENGINEER_FRAME_TOLERANCE_MS) {
        const dt = Number.isFinite(lastRenderTime)
          ? Math.min(0.1, Math.max(0, (currentTime - lastRenderTime) / 1000))
          : 0;
        lastRenderTime = currentTime;
        this._forceRenderNextRaf = false;
        this._animTime += dt;
        this.animTime = this._animTime;

        this.renderCanvas();
      }
      this._rafId = requestAnimationFrame(loop);
    };

    this._rafId = requestAnimationFrame(loop);
  }

  /**
   * Stops RAF animation loop cleanly.
   */
  stopAnimationLoop() {
    if (this._rafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this._rafId);
    }
    this._rafId = null;
  }

  /**
   * Activates or deactivates Engineer input handling.
   *
   * @param {boolean} active
   */
  setActive(active) {
    this.isActive = Boolean(active);
    if (!this.isActive) {
      this.selectedDroneId = null;
      this.draggedDrone = null;
      this.hoveredSubsystemKey = null;
      this._pendingTap = null;
      this.stopAnimationLoop();
    } else {
      this._forceRenderNextRaf = true;
      this.startAnimationLoop();
    }
  }

  /**
   * Evaluates whether engineer input is blocked due to battle outcome overlay,
   * match conclusion/replay snapshot state, or player ship destruction.
   *
   * @returns {boolean}
   */
  _isBlockedByState() {
    if (typeof document !== 'undefined') {
      const outcome = document.getElementById('battle-outcome-overlay');
      if (
        outcome &&
        (!outcome.classList || !outcome.classList.contains('hidden')) &&
        (!outcome.style || outcome.style.display !== 'none')
      ) {
        return true;
      }
    }

    if (this.latestSnapshot) {
      if (
        this.latestSnapshot.replayActive ||
        ['gameover', 'game_over', 'restarting'].includes(this.latestSnapshot.state)
      ) {
        return true;
      }
    }

    if (this.ship) {
      if (this.ship.destroyed === true || (typeof this.ship.hullHp === 'number' && this.ship.hullHp <= 0)) {
        return true;
      }
    }

    return false;
  }

  /**
   * Checks whether Engineer controller is active and permitted to process inputs.
   *
   * @returns {boolean}
   */
  canHandleInput() {
    if (!this.isActive || this._isBlockedByState()) {
      this.draggedDrone = null;
      this.hoveredSubsystemKey = null;
      this._pendingTap = null;
      return false;
    }
    if (typeof document === 'undefined') return true;

    const lobby = document.getElementById('lobby-overlay');
    if (lobby && (lobby.classList.contains('active') || lobby.style.display === 'flex')) {
      this.draggedDrone = null;
      this.hoveredSubsystemKey = null;
      this._pendingTap = null;
      return false;
    }

    const activeEl = document.activeElement;
    if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')) {
      return false;
    }

    return true;
  }

  /**
   * Maps client event coordinates to canvas space.
   */
  _getCanvasPoint(e, canvas) {
    const rect = canvas.getBoundingClientRect();
    const scaleX = (canvas.width || this.canvasWidth) / (rect.width || 1);
    const scaleY = (canvas.height || this.canvasHeight) / (rect.height || 1);
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  }

  /**
   * Binds canvas pointer events and optional fallback DOM listeners.
   */
  bind() {
    if (this.bound || typeof window === 'undefined') return;
    this.bound = true;

    const canvas = document.getElementById('engineer-grid-canvas');
    if (canvas) {
      const onPointerDown = (e) => {
        if (!this.canHandleInput()) {
          this.draggedDrone = null;
          return false;
        }
        if (typeof canvas.setPointerCapture === 'function' && e.pointerId !== undefined) {
          try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
        }
        const pt = this._getCanvasPoint(e, canvas);
        return this.handlePointerDown(pt.x, pt.y);
      };

      const onPointerMove = (e) => {
        if (!this.canHandleInput()) return false;
        const pt = this._getCanvasPoint(e, canvas);
        this.handlePointerMove(pt.x, pt.y);
      };

      const onPointerUp = (e) => {
        if (typeof canvas.releasePointerCapture === 'function' && e.pointerId !== undefined) {
          try { canvas.releasePointerCapture(e.pointerId); } catch (_) {}
        }
        if (!this.canHandleInput()) {
          this.draggedDrone = null;
          this.hoveredSubsystemKey = null;
          this._pendingTap = null;
          return false;
        }
        const pt = this._getCanvasPoint(e, canvas);
        return this.handlePointerUp(pt.x, pt.y);
      };

      const onPointerCancel = (e) => {
        if (typeof canvas.releasePointerCapture === 'function' && e.pointerId !== undefined) {
          try { canvas.releasePointerCapture(e.pointerId); } catch (_) {}
        }
        this.draggedDrone = null;
        this.hoveredSubsystemKey = null;
        this._pendingTap = null;
      };

      canvas.addEventListener('pointerdown', onPointerDown);
      canvas.addEventListener('pointermove', onPointerMove);
      canvas.addEventListener('pointerup', onPointerUp);
      canvas.addEventListener('pointercancel', onPointerCancel);

      this._listeners.push(() => {
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointermove', onPointerMove);
        canvas.removeEventListener('pointerup', onPointerUp);
        canvas.removeEventListener('pointercancel', onPointerCancel);
      });
    }

    // Optional DOM Fallback listeners for legacy unit test suites
    const repairList = document.getElementById('eng-subsystem-repair-list');
    if (repairList) {
      const onRepairClick = (e) => {
        if (!this.canHandleInput()) return false;
        const btn = e.target.closest('.btn-repair-target');
        if (!btn) return;
        e.preventDefault();
        const subsystemKey = btn.dataset.subsystem;
        if (subsystemKey) {
          this.assignDroneToSubsystem(subsystemKey);
        }
      };
      repairList.addEventListener('click', onRepairClick);
      this._listeners.push(() => repairList.removeEventListener('click', onRepairClick));
    }

    const droneList = document.getElementById('drone-list-container');
    if (droneList) {
      let lastRecallTimestamp = 0;
      const handleRecallAction = (e) => {
        if (!this.canHandleInput()) return false;
        const recallBtn = e.target.closest('.btn-recall-drone');
        if (recallBtn) {
          e.preventDefault();
          const now = Date.now();
          if (now - lastRecallTimestamp < 150) return;
          if (recallBtn.disabled || recallBtn.classList.contains('recalling')) return;
          const droneId = parseInt(recallBtn.dataset.droneId, 10);
          if (Number.isFinite(droneId)) {
            lastRecallTimestamp = now;
            this.updateDroneButtonState(recallBtn, 'returning');
            this.recallDrone(droneId);
          }
          return;
        }

        if (e.type === 'click') {
          const card = e.target.closest('.drone-card');
          if (card) {
            const droneId = parseInt(card.dataset.droneId, 10);
            if (Number.isFinite(droneId)) {
              this.selectDrone(this.selectedDroneId === droneId ? null : droneId);
            }
          }
        }
      };

      droneList.addEventListener('click', handleRecallAction);
      this._listeners.push(() => droneList.removeEventListener('click', handleRecallAction));
    }

    const boostList = document.getElementById('eng-system-boost-list');
    if (boostList) {
      const onBoostClick = (e) => {
        if (!this.canHandleInput()) return false;
        const btn = e.target.closest('.btn-boost-system');
        if (!btn) return;
        e.preventDefault();
        const subsystemKey = btn.dataset.subsystem;
        if (subsystemKey) {
          this.toggleSystemBoost(subsystemKey);
        }
      };
      boostList.addEventListener('click', onBoostClick);
      this._listeners.push(() => boostList.removeEventListener('click', onBoostClick));
    }
  }

  /**
   * Unbinds all registered listeners and cancels RAF loop.
   */
  destroy() {
    this.stopAnimationLoop();
    for (const unbind of this._listeners) {
      unbind();
    }
    this._listeners = [];
    this.bound = false;
    this.draggedDrone = null;
    this.hoveredSubsystemKey = null;
    this._pendingTap = null;
    this._staticCanvas = null;
    this._staticCtx = null;
    this._staticLayerKey = null;
    this._dotSprites = null;
    this._flowCache = null;
    this._lastHudPills = null;
  }

  /**
   * Handles canvas click event (preserved for direct unit test calls).
   */
  handleCanvasClick(e, canvas = null) {
    if (!this.canHandleInput()) {
      this.draggedDrone = null;
      return false;
    }
    const c = canvas || (typeof document !== 'undefined' ? document.getElementById('engineer-grid-canvas') : null);
    if (!c) return false;
    const pt = this._getCanvasPoint(e, c);
    return this.handleGridPointAction(pt.x, pt.y, c);
  }

  /**
   * Handles canvas touch event (preserved for direct unit test calls).
   */
  handleCanvasTouch(e, canvas = null) {
    if (!this.canHandleInput()) {
      this.draggedDrone = null;
      return false;
    }
    if (!e.touches || e.touches.length === 0) return false;
    if (typeof e.preventDefault === 'function') e.preventDefault();
    const touch = e.touches[0];
    const c = canvas || (typeof document !== 'undefined' ? document.getElementById('engineer-grid-canvas') : null);
    if (!c) return false;
    const rect = c.getBoundingClientRect();
    const scaleX = (c.width || this.canvasWidth) / (rect.width || 1);
    const scaleY = (c.height || this.canvasHeight) / (rect.height || 1);
    const x = (touch.clientX - rect.left) * scaleX;
    const y = (touch.clientY - rect.top) * scaleY;
    return this.handleGridPointAction(x, y, c);
  }

  /**
   * Handles pointerdown event at (x, y) canvas coordinates.
   */
  handlePointerDown(x, y) {
    if (!this.canHandleInput()) {
      this.draggedDrone = null;
      return false;
    }

    const W = this.canvasWidth;
    const H = this.canvasHeight;
    const drones = this.drones || [];

    const boxDims = this._getBoxDims();

    // Check corner drone boxes
    for (let i = 0; i < drones.length && i < 4; i++) {
      const drone = drones[i];
      const box = getCornerDroneBoxRect(i, W, H, this.droneBoxW);
      if (x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height) {
        // Recall button sub-rect at bottom of corner box
        const recallRect = {
          x: box.x + 12,
          y: box.y + box.height - 30,
          width: box.width - 24,
          height: 22,
        };
        const isActive = drone.state === 'moving' || drone.state === 'repairing';
        if (isActive && x >= recallRect.x && x <= recallRect.x + recallRect.width && y >= recallRect.y && y <= recallRect.y + recallRect.height) {
          this.recallDrone(drone.id);
          return true;
        }

        // Start drone drag initiation
        this.draggedDrone = {
          droneId: drone.id,
          droneIndex: i,
          startX: x,
          startY: y,
          currentX: x,
          currentY: y,
          isDragging: false,
        };
        this._forceRenderNextRaf = true;
        return true;
      }
    }

    // Store pending tap for pointerup resolution
    this._pendingTap = { x, y };
    return true;
  }

  /**
   * Handles pointermove event at (x, y) canvas coordinates.
   */
  handlePointerMove(x, y) {
    if (this.draggedDrone) {
      this.draggedDrone.currentX = x;
      this.draggedDrone.currentY = y;
      if (!this.draggedDrone.isDragging) {
        if (Math.hypot(x - this.draggedDrone.startX, y - this.draggedDrone.startY) > 8) {
          this.draggedDrone.isDragging = true;
        }
      }

      this.hoveredSubsystemKey = null;
      if (this.draggedDrone.isDragging) {
        const boxDims = this._getBoxDims();
        for (const sys of this.externalSystems) {
          if (this.isSystemDisabled(sys.key)) continue;
          const box = getPerimeterBoxRect(sys, this.gridOffsetX, this.gridOffsetY, this.tileSize, this.protrusion, boxDims);
          if (box && x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height) {
            this.hoveredSubsystemKey = sys.key;
            break;
          }
        }
      }
      this._forceRenderNextRaf = true;
    }
  }

  /**
   * Handles pointerup event at (x, y) canvas coordinates.
   */
  handlePointerUp(x, y) {
    if (this.draggedDrone) {
      const { droneId, droneIndex, isDragging } = this.draggedDrone;
      if (isDragging) {
        let droppedOnSys = false;
        const boxDims = this._getBoxDims();
        for (const sys of this.externalSystems) {
          if (this.isSystemDisabled(sys.key)) continue;
          const box = getPerimeterBoxRect(sys, this.gridOffsetX, this.gridOffsetY, this.tileSize, this.protrusion, boxDims);
          if (box && x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height) {
            this.assignDroneToSubsystem(droneId, sys.key);
            droppedOnSys = true;
            break;
          }
        }

        if (!droppedOnSys) {
          const drone = this.drones?.find(d => d.id === droneId);
          const box = getCornerDroneBoxRect(droneIndex, this.canvasWidth, this.canvasHeight, this.droneBoxW);
          if (drone && (drone.state === 'moving' || drone.state === 'repairing')) {
            if (x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height) {
              this.recallDrone(droneId);
            }
          }
        }
      } else {
        // Tapped corner box without dragging: toggle selection
        this.selectDrone(this.selectedDroneId === droneId ? null : droneId);
      }

      this.draggedDrone = null;
      this.hoveredSubsystemKey = null;
      this._forceRenderNextRaf = true;
      return true;
    }

    if (this._pendingTap) {
      const tapPt = this._pendingTap;
      this._pendingTap = null;
      this._forceRenderNextRaf = true;
      return this.handleGridPointAction(tapPt.x, tapPt.y);
    }

    return false;
  }

  /**
   * Resolves tap/click at (x, y) coordinates on 1280x820 canvas:
   * 1. Check perimeter external system boxes (drone assignment or boost toggle)
   * 2. Check 14x10 conduit grid (tile rotation, capacitor discharge)
   */
  handleGridPointAction(x, y, canvas = null) {
    if (!this.canHandleInput()) {
      this.draggedDrone = null;
      return false;
    }

    // 1. Check external perimeter system boxes
    const boxDims = this._getBoxDims();
    for (const sys of this.externalSystems) {
      const box = getPerimeterBoxRect(sys, this.gridOffsetX, this.gridOffsetY, this.tileSize, this.protrusion, boxDims);
      if (box && x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height) {
        if (this.isSystemDisabled(sys.key)) {
          return false;
        }
        if (this.selectedDroneId !== null) {
          this.assignDroneToSubsystem(this.selectedDroneId, sys.key);
          return true;
        } else {
          this.toggleSystemBoost(sys.key);
          return true;
        }
      }
    }

    // 2. Check internal conduit matrix
    if (
      x < this.gridOffsetX ||
      x >= this.gridOffsetX + this.gridCols * this.tileSize ||
      y < this.gridOffsetY ||
      y >= this.gridOffsetY + this.gridRows * this.tileSize
    ) {
      return false;
    }

    const col = Math.floor((x - this.gridOffsetX) / this.tileSize);
    const row = Math.floor((y - this.gridOffsetY) / this.tileSize);

    if (row < 0 || row >= this.gridRows || col < 0 || col >= this.gridCols) {
      return false;
    }

    if (!this.grid || !this.grid.tiles || !this.grid.tiles[row]) return false;
    const tile = this.grid.tiles[row][col];
    if (!tile || tile.type === 'void') return false;

    // Broken tiles cannot be repaired by player interaction
    if (tile.status === 'broken') {
      return false;
    }

    // Capacitor tile discharge
    if (tile.type === 'capacitor') {
      const cap = this.getTileCapacitorState(tile, row, col);
      if (cap.discharging || (tile.empTimer || 0) > 0 || (cap.charge || 0) <= 0) {
        return false;
      }
      this.dischargeCapacitor(row, col);
      return true;
    }

    // Rotatable conduits (straight, elbow, t_split)
    if (['straight', 'elbow', 't_split'].includes(tile.type)) {
      this.rotateTile(row, col);
      return true;
    }

    return false;
  }

  /**
   * Rotates conduit tile 90° clockwise.
   */
  rotateTile(row, col) {
    if (!this.canHandleInput()) {
      this.draggedDrone = null;
      return false;
    }
    this.send({
      type: 'engineer_input',
      action: 'rotate_tile',
      actionType: 'rotate_tile',
      row,
      col,
    });
    if (this.sound && typeof this.sound.playConduitClick === 'function') {
      this.sound.playConduitClick();
    }
    return true;
  }

  /**
   * Discharges capacitor energy surge.
   */
  dischargeCapacitor(row, col) {
    if (!this.canHandleInput()) {
      this.draggedDrone = null;
      return false;
    }
    this.send({
      type: 'engineer_input',
      action: 'discharge_capacitor',
      actionType: 'discharge_capacitor',
      row,
      col,
    });
    if (this.sound && typeof this.sound.playCapacitorDischarge === 'function') {
      this.sound.playCapacitorDischarge();
    }
    return true;
  }

  /**
   * Broken grid tiles cannot be repaired. Always returns false.
   */
  assignDroneToTile(droneId, row, col) {
    return false;
  }

  /**
   * Assigns drone to repair a damaged ship subsystem.
   */
  assignDroneToSubsystem(arg1, arg2) {
    if (!this.canHandleInput()) {
      this.draggedDrone = null;
      return false;
    }
    const droneId = arg2 !== undefined
      ? (arg1 || this.findFirstAvailableDroneId())
      : (this.selectedDroneId || this.findFirstAvailableDroneId());
    const subsystemKey = arg2 !== undefined ? arg2 : arg1;
    if (this.isSystemDisabled(subsystemKey)) return false;
    this.send({
      type: 'engineer_input',
      action: 'assign_drone_subsystem',
      actionType: 'assign_drone_subsystem',
      droneId,
      subsystemKey,
    });
    this.selectDrone(null);
    if (this.sound && typeof this.sound.playConduitClick === 'function') {
      this.sound.playConduitClick();
    }
    return true;
  }

  /**
   * Recalls a drone back to the Drone Bay.
   */
  recallDrone(droneId) {
    if (!this.canHandleInput()) {
      this.draggedDrone = null;
      return false;
    }
    this.send({
      type: 'engineer_input',
      action: 'recall_drone',
      actionType: 'recall_drone',
      droneId,
    });
    return true;
  }

  /**
   * Toggles emergency boost overcharge on an external perimeter subsystem.
   *
   * @param {string} subsystemKey
   * @param {boolean} [enabled]
   */
  toggleSystemBoost(subsystemKey, enabled) {
    if (!this.canHandleInput()) {
      this.draggedDrone = null;
      return false;
    }
    if (!subsystemKey || this.isSystemDisabled(subsystemKey)) return false;
    const payload = {
      type: 'engineer_input',
      action: 'toggle_boost',
      actionType: 'toggle_boost',
      subsystemKey,
    };
    if (enabled !== undefined) {
      payload.enabled = Boolean(enabled);
    }
    this.send(payload);
    if (this.sound && typeof this.sound.playBreakerToggle === 'function') {
      this.sound.playBreakerToggle();
    }
    return true;
  }

  /**
   * Finds the ID of the first idle drone.
   */
  findFirstAvailableDroneId() {
    const idleDrone = this.drones.find(d => d.state === 'idle');
    return idleDrone ? idleDrone.id : (this.drones[0]?.id || 1);
  }

  /**
   * Selects or deselects a drone for targeted assignment.
   */
  selectDrone(droneId) {
    if (droneId !== null && !this.canHandleInput()) {
      this.draggedDrone = null;
      return false;
    }
    this.selectedDroneId = droneId;
    this._forceRenderNextRaf = true;
    this.renderDroneCards();
  }

  /**
   * Returns true if a perimeter subsystem is disabled/unequipped on the current hull
   * (e.g. `weapons_laser` and `hyperspace` on Corvette, or any key in `grid.disabledSystems`).
   *
   * @param {string} subsystemKey
   * @returns {boolean}
   */
  isSystemDisabled(subsystemKey) {
    if (!subsystemKey) return false;
    const ds = this.grid?.disabledSystems ?? this.ship?.grid?.disabledSystems;
    if (ds instanceof Set && ds.has(subsystemKey)) return true;
    if (Array.isArray(ds) && ds.includes(subsystemKey)) return true;
    const rawHull = this.ship?.hullClass || this.grid?.hullClass;
    if (rawHull) {
      const desc = getHullDescriptor(rawHull);
      if (subsystemKey === 'weapons_laser' && !desc.weapons.hasLasers) return true;
      if (subsystemKey === 'hyperspace' && !desc.ftl.enabled) return true;
      if (subsystemKey === 'weapons_flak' && !desc.weapons.hasFlak) return true;
      if (subsystemKey === 'weapons_railgun' && !desc.weapons.hasRailgun) return true;
      if (subsystemKey.startsWith('shields_') && !desc.shields.enabled) return true;
    }
    return false;
  }

  /**
   * Resolves health percentage for a subsystem component on player ship.
   */
  getComponentHealth(subsystemKey) {
    return getComponentHealth(this.ship, subsystemKey);
  }

  /**
   * Applies header pill text and class mutations only when the target element or state has changed.
   */
  _syncPill(key, el, text, addClasses, removeClasses) {
    if (!el) return;
    if (!this._lastHudPills) this._lastHudPills = {};
    const sig = `${text}|${addClasses.join(',')}`;
    const prev = this._lastHudPills[key];
    if (prev && prev.el === el && prev.sig === sig && el.textContent === text) {
      return;
    }
    if (el.classList) {
      if (typeof el.classList.remove === 'function') {
        el.classList.remove(...removeClasses);
      }
      if (typeof el.classList.add === 'function') {
        for (const cls of addClasses) {
          el.classList.add(cls);
        }
      }
    }
    el.textContent = text;
    this._lastHudPills[key] = { el, sig };
  }

  /**
   * Lazily indexes `this.capacitorStates` by `"r,c"` without mutating `this.grid`.
   */
  _syncCapacitorStateMap() {
    const list = Array.isArray(this.capacitorStates) ? this.capacitorStates : null;
    if (this._capacitorStateMap && this._capacitorStateMapSrc === list) {
      return this._capacitorStateMap;
    }
    this._capacitorStateMapSrc = list;
    if (!this._capacitorStateMap) this._capacitorStateMap = new Map();
    else this._capacitorStateMap.clear();
    if (list) {
      for (let i = 0; i < list.length; i++) {
        const cs = list[i];
        if (cs && cs.r !== undefined && cs.c !== undefined) {
          this._capacitorStateMap.set(`${cs.r},${cs.c}`, cs);
        }
      }
    }
    return this._capacitorStateMap;
  }

  /**
   * Reads capacitor charge/discharge state from `capacitorStates` when present,
   * falling back to `tile` fields for legacy snapshots or unit tests.
   */
  getTileCapacitorState(tile, r = tile?.row, c = tile?.col) {
    if (tile && tile.type === 'capacitor' && r !== undefined && c !== undefined) {
      const map = this._syncCapacitorStateMap();
      const cs = map.get(`${r},${c}`);
      if (cs) {
        return {
          charge: cs.charge ?? 0,
          discharging: Boolean(cs.discharging),
          dischargeTimer: cs.dischargeTimer ?? 0,
        };
      }
    }
    return {
      charge: tile?.charge ?? 0,
      discharging: Boolean(tile?.discharging),
      dischargeTimer: tile?.dischargeTimer ?? 0,
    };
  }

  /**
   * Direct state update helper (grid, powerMap, drones, ship, capacitorStates).
   */
  update(grid, powerMap = null, drones = [], ship = null, capacitorStates = null) {
    this.grid = grid;
    this.powerMap = powerMap || grid?.lastPowerMap || {};
    this.drones = drones || [];
    if (ship) this.ship = ship;
    this.capacitorStates = Array.isArray(capacitorStates)
      ? capacitorStates
      : (Array.isArray(ship?.capacitorStates) ? ship.capacitorStates : null);
    this._syncCapacitorStateMap();
    this._syncGridGeometry(this.grid);
  }

  /**
   * Updates engineer console telemetry, grid canvas, and drone fleet stations.
   *
   * @param {object} ship - Player ship snapshot
   */
  updateHUD(ship, snapshot = null, enemyShip = null) {
    if (!ship) return;
    this.ship = ship;
    if (snapshot) this.latestSnapshot = snapshot;
    this.grid = ship.grid;
    this.drones = ship.drones || [];
    this.powerMap = ship.powerMap || ship.grid?.lastPowerMap || {};
    this.coolantMap = this.powerMap.coolantMap || this.powerMap.coolant || ship.coolantMap || {};
    this.capacitorStates = Array.isArray(ship.capacitorStates) ? ship.capacitorStates : null;
    this._syncCapacitorStateMap();
    this._syncGridGeometry(this.grid);

    if (typeof document === 'undefined') return;

    // 1. Drone Bay Status
    const droneBayPill = document.getElementById('eng-drone-bay-status');
    if (droneBayPill) {
      const reactorOnline = this.powerMap.reactorOnline !== false;
      if (!reactorOnline) {
        this._syncPill('droneBay', droneBayPill, 'DRONE BAY: OFFLINE', ['alert'], ['nominal', 'warning', 'offline', 'alert']);
      } else {
        const anyDroneActive = this.drones.some(d => d.state !== 'idle');
        this._syncPill(
          'droneBay',
          droneBayPill,
          anyDroneActive ? 'DRONE BAY: ACTIVE' : 'DRONE BAY: STANDBY',
          ['nominal'],
          ['nominal', 'warning', 'offline', 'alert']
        );
      }
    }

    // 2. Reactor Cooling Status
    const coolingEl = document.getElementById('eng-reactor-cooling');
    if (coolingEl) {
      const meltdown = ship.reactorMeltdown;
      const reactorCooled = this.powerMap ? this.powerMap.reactorCooled !== false : (ship.reactorCooled ?? true);
      const removeCooling = ['reactor-cooling-ok', 'reactor-cooling-warn', 'reactor-cooling-danger', 'nominal', 'warning', 'alert'];
      if (meltdown?.inDanger) {
        this._syncPill(
          'cooling',
          coolingEl,
          'MELTDOWN ' + (meltdown.remaining ?? 0).toFixed(1) + 's',
          ['status-pill', 'reactor-cooling-danger'],
          removeCooling
        );
      } else if (!reactorCooled) {
        this._syncPill('cooling', coolingEl, 'NO COOLANT PATH', ['status-pill', 'reactor-cooling-warn'], removeCooling);
      } else {
        this._syncPill('cooling', coolingEl, 'COOLED', ['status-pill', 'reactor-cooling-ok'], removeCooling);
      }
    }

    // 2b. Reactor Output Pool Limit Status
    const outputEl = document.getElementById('eng-reactor-output');
    if (outputEl) {
      const reactorOnline = this.powerMap ? this.powerMap.reactorOnline !== false : true;
      const removeOutput = ['nominal', 'warning', 'alert'];
      if (!reactorOnline) {
        this._syncPill('output', outputEl, 'PWR POOL: OFFLINE', ['alert'], removeOutput);
      } else {
        const used = this.powerMap?.reactorOutputUsed ?? this.powerMap?.totalPower ?? 0;
        const cap = this.powerMap?.reactorPoolCap ?? getHullDescriptor(this.ship?.hullClass || this.grid?.hullClass || (this.isDualGrid ? 'dreadnought' : 'frigate')).grid.poolCap;
        const usedPct = Math.round(used * 100);
        const capPct = Math.round(cap * 100);
        const statusCls = Boolean(this.powerMap?.poolLimited) ? 'warning' : 'nominal';
        this._syncPill('output', outputEl, `PWR POOL: ${usedPct}% / ${capPct}%`, [statusCls], removeOutput);
      }
    }

    // 3. Render Drone Fleet Cards (Safe no-op if container absent)
    this.renderDroneCards();

    // 4. Render System Power & Boost List (Safe no-op if container absent)
    this.renderSystemBoostList();

    // 4b. Update Engineer Battle Strip (Hull, Shields, Incoming Threat, Crisis, Bridge Combos)
    this._updateBattleStrip(ship, snapshot || this.latestSnapshot, enemyShip);

    // 5. Render Canvas Frame (only synchronously when the RAF loop is not running)
    if (!this._rafId) {
      this.renderCanvas();
    }
  }

  _bindBattleStrip() {
    if (this._battleStripBound || typeof document === 'undefined') return;
    const strip = document.getElementById('eng-strip-combos');
    if (!strip || typeof strip.querySelectorAll !== 'function') return;
    this._battleStripBound = true;
    strip.querySelectorAll('.eng-combo-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const comboId = btn.dataset?.combo;
        if (comboId) {
          this.send?.({ type: 'trigger_bridge_combo', comboId });
        }
      });
    });
  }

  _updateBattleStrip(ship, snapshot, enemyShip) {
    if (typeof document === 'undefined' || !ship) return;
    this._bindBattleStrip();

    const hullEl = document.getElementById('eng-strip-hull');
    if (hullEl) {
      const hp = Math.max(0, Math.round(ship.hullHp ?? 0));
      const maxHp = Math.max(1, Math.round(ship.maxHullHp ?? 1000));
      const pct = Math.round((hp / maxHp) * 100);
      hullEl.textContent = `${pct}% (${hp})`;
    }

    const shdEl = document.getElementById('eng-strip-shields');
    if (shdEl) {
      if (ship.hasShields === false || ship.shields?.hasShields === false) {
        shdEl.textContent = 'SHIELDLESS';
      } else if (ship.shields?.quadrants) {
        const quads = Object.values(ship.shields.quadrants);
        const avg = quads.length > 0
          ? Math.round(quads.reduce((s, q) => s + ((q.maxHp > 0 ? q.hp / q.maxHp : 0) * 100), 0) / quads.length)
          : 0;
        shdEl.textContent = `${avg}%`;
      }
    }

    const threatEl = document.getElementById('eng-strip-threat');
    if (threatEl) {
      const incomingTorps = (snapshot?.projectiles || []).filter(
        (p) => !p.destroyed && p.shooterId !== ship.id && (p.type === 'torpedo' || p.torpedoType) && (p.targetId === ship.id || !p.targetId)
      ).length;
      const rgCharging = Boolean(enemyShip?.weapons?.charging || (enemyShip?.weapons?.chargeProgress || 0) >= 0.4);
      if (incomingTorps > 0) {
        threatEl.textContent = `THREAT: ${incomingTorps} TORP`;
        threatEl.className = 'eng-strip-pill alert';
      } else if (rgCharging) {
        const pct = Math.round((enemyShip?.weapons?.chargeProgress || 0) * 100);
        threatEl.textContent = `THREAT: RAILGUN ${pct}%`;
        threatEl.className = 'eng-strip-pill warning';
      } else {
        threatEl.textContent = 'THREAT: NOMINAL';
        threatEl.className = 'eng-strip-pill nominal';
      }
    }

    const crisisEl = document.getElementById('eng-strip-crisis');
    if (crisisEl) {
      const wr = snapshot?.waveRaid;
      const sc = snapshot?.sectorCrisis?.active;
      if (sc) {
        crisisEl.textContent = `${sc.label} (${Math.ceil(sc.remaining || 0)}s)`;
        crisisEl.className = 'eng-strip-pill warning';
      } else if (wr?.active) {
        const ohp = wr.outpost ? Math.round((wr.outpost.hullHp / Math.max(1, wr.outpost.maxHullHp)) * 100) : 0;
        crisisEl.textContent = `WAVE ${wr.wave}/${wr.maxWaves} | OUTPOST ${ohp}%`;
        crisisEl.className = 'eng-strip-pill warning';
      } else {
        crisisEl.textContent = 'SECTOR: NOMINAL';
        crisisEl.className = 'eng-strip-pill nominal';
      }
    }

    const combosWrap = document.getElementById('eng-strip-combos');
    if (combosWrap && typeof combosWrap.querySelectorAll === 'function') {
      const cb = ship.bridgeCombos?.combos || {};
      combosWrap.querySelectorAll('.eng-combo-btn').forEach((btn) => {
        const id = btn.dataset?.combo;
        const slot = cb[id];
        const cd = slot?.cooldown || 0;
        const primed = Array.isArray(slot?.primedRoles) && slot.primedRoles.includes('engineer');
        const avail = ship.bridgeCombos?.available;
        const unavailable = Boolean(avail) && avail[id] === false;
        btn.disabled = cd > 0 || unavailable;
        btn.classList?.toggle('is-primed', primed);
        btn.classList?.toggle?.('combo-unavailable', unavailable);
        if (unavailable) {
          const reason = 'Not available on this hull';
          if (btn.title !== reason) btn.title = reason;
          btn.setAttribute?.('aria-disabled', 'true');
        } else {
          if (btn.title) btn.title = '';
          btn.removeAttribute?.('aria-disabled');
        }
      });
    }
  }

  /**
   * Formats drone target label text.
   */
  formatDroneTarget(drone) {
    if (!drone) return 'None';
    if (drone.targetType === 'tile' && drone.target) {
      return `Tile [${drone.target.row}, ${drone.target.col}]`;
    }
    if (drone.targetType === 'subsystem' && drone.target) {
      return `Sys: ${String(drone.target).toUpperCase()}`;
    }
    return 'None';
  }

  /**
   * Updates a drone recall button's disabled, text, and class state.
   */
  updateDroneButtonState(btn, state) {
    if (!btn) return;
    if (state === 'returning') {
      btn.style.display = '';
      if (btn.classList) {
        btn.classList.remove('hidden');
        btn.classList.add('recalling');
      }
      btn.className = 'btn-recall-drone recalling';
      btn.textContent = 'RECALLING';
      btn.disabled = true;
    } else if (state === 'moving' || state === 'repairing') {
      btn.style.display = '';
      if (btn.classList) {
        btn.classList.remove('hidden', 'recalling');
      }
      btn.className = 'btn-recall-drone';
      btn.textContent = 'RECALL';
      btn.disabled = false;
    } else {
      btn.style.display = 'none';
      if (btn.classList) {
        btn.classList.add('hidden');
        btn.classList.remove('recalling');
      }
      btn.className = 'btn-recall-drone hidden';
      btn.disabled = true;
    }
  }

  /**
   * Renders drone status cards in sidebar if element is present in DOM.
   */
  renderDroneCards() {
    if (typeof document === 'undefined') return;
    const container = document.getElementById('drone-list-container');
    if (!container) return;

    if (!this.drones || this.drones.length === 0) {
      container.innerHTML = '<div class="empty-drones">NO DRONES ACTIVE</div>';
      return;
    }

    if (typeof container.querySelectorAll !== 'function' || typeof container.appendChild !== 'function') {
      let html = '';
      for (const drone of this.drones) {
        const isSelected = this.selectedDroneId === drone.id;
        const stateClass = drone.stalled ? 'stalled' : drone.state;
        const stateText = drone.stalled ? 'STALLED (NO PWR)' : drone.state.toUpperCase();
        const targetInfo = this.formatDroneTarget(drone);

        let buttonHtml = '';
        if (drone.state === 'returning') {
          buttonHtml = `<button class="btn-recall-drone recalling" data-drone-id="${drone.id}" type="button" disabled>RECALLING</button>`;
        } else if (drone.state === 'moving' || drone.state === 'repairing') {
          buttonHtml = `<button class="btn-recall-drone" data-drone-id="${drone.id}" type="button">RECALL</button>`;
        } else {
          buttonHtml = `<button class="btn-recall-drone hidden" data-drone-id="${drone.id}" type="button" style="display: none;" disabled>RECALL</button>`;
        }

        html += `
        <div class="drone-card ${isSelected ? 'selected' : ''} ${stateClass}" data-drone-id="${drone.id}">
          <div class="drone-card-header">
            <span class="drone-id drone-title">UNIT ${drone.id}</span>
            <span class="drone-status-tag drone-status-pill ${stateClass}">${stateText}</span>
          </div>
          <div class="drone-detail">
            <span class="d-label">TARGET:</span>
            <span class="d-val drone-target-label">${targetInfo}</span>
          </div>
          <div class="drone-card-actions">
            ${buttonHtml}
          </div>
        </div>`;
      }
      container.innerHTML = html;
      return;
    }

    const existingCards = Array.from(container.querySelectorAll('.drone-card[data-drone-id]'));
    const existingIds = existingCards.map(c => parseInt(c.dataset.droneId, 10)).filter(Number.isFinite);
    const newIds = this.drones.map(d => d.id);

    const idsMatch = existingCards.length === this.drones.length &&
      existingIds.every((id, idx) => id === newIds[idx]);

    if (!idsMatch || container.querySelector('.empty-drones')) {
      container.innerHTML = '';
      for (const drone of this.drones) {
        const isSelected = this.selectedDroneId === drone.id;
        const stateClass = drone.stalled ? 'stalled' : drone.state;
        const stateText = drone.stalled ? 'STALLED (NO PWR)' : drone.state.toUpperCase();

        const card = document.createElement('div');
        card.className = `drone-card ${isSelected ? 'selected' : ''} ${stateClass}`;
        card.dataset.droneId = String(drone.id);

        const header = document.createElement('div');
        header.className = 'drone-card-header';

        const title = document.createElement('span');
        title.className = 'drone-id drone-title';
        title.textContent = `UNIT ${drone.id}`;

        const statusPill = document.createElement('span');
        statusPill.className = `drone-status-tag drone-status-pill ${stateClass}`;
        statusPill.textContent = stateText;

        header.appendChild(title);
        header.appendChild(statusPill);

        const detail = document.createElement('div');
        detail.className = 'drone-detail';

        const label = document.createElement('span');
        label.className = 'd-label';
        label.textContent = 'TARGET:';

        const val = document.createElement('span');
        val.className = 'd-val drone-target-label';
        val.textContent = this.formatDroneTarget(drone);

        detail.appendChild(label);
        detail.appendChild(val);

        const actions = document.createElement('div');
        actions.className = 'drone-card-actions';

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.droneId = String(drone.id);
        this.updateDroneButtonState(btn, drone.state);
        actions.appendChild(btn);

        card.appendChild(header);
        card.appendChild(detail);
        card.appendChild(actions);

        container.appendChild(card);
      }
      return;
    }

    for (const drone of this.drones) {
      const card = container.querySelector(`.drone-card[data-drone-id="${drone.id}"]`);
      if (!card) continue;

      const isSelected = this.selectedDroneId === drone.id;
      const stateClass = drone.stalled ? 'stalled' : drone.state;
      const stateText = drone.stalled ? 'STALLED (NO PWR)' : drone.state.toUpperCase();

      card.className = `drone-card ${isSelected ? 'selected' : ''} ${stateClass}`;

      const title = card.querySelector('.drone-title') || card.querySelector('.drone-id');
      if (title && title.textContent !== `UNIT ${drone.id}`) {
        title.textContent = `UNIT ${drone.id}`;
      }

      const statusPill = card.querySelector('.drone-status-pill') || card.querySelector('.drone-status-tag');
      if (statusPill) {
        statusPill.className = `drone-status-tag drone-status-pill ${stateClass}`;
        if (statusPill.textContent !== stateText) {
          statusPill.textContent = stateText;
        }
      }

      const targetVal = card.querySelector('.drone-target-label') || card.querySelector('.d-val');
      const targetText = this.formatDroneTarget(drone);
      if (targetVal && targetVal.textContent !== targetText) {
        targetVal.textContent = targetText;
      }

      let btn = card.querySelector('.btn-recall-drone');
      if (!btn) {
        const actions = card.querySelector('.drone-card-actions');
        if (actions) {
          btn = document.createElement('button');
          btn.type = 'button';
          btn.dataset.droneId = String(drone.id);
          actions.appendChild(btn);
        }
      }
      if (btn) {
        this.updateDroneButtonState(btn, drone.state);
      }
    }
  }

  /**
   * Reconciles external subsystem boost states in the PWR-03 sidebar list if present.
   */
  renderSystemBoostList() {
    if (typeof document === 'undefined') return;
    const container = document.getElementById('eng-system-boost-list');
    if (!container) return;

    const boostedArr = this.grid?.boostedSystems || this.powerMap?.boostedSystems || this.ship?.grid?.boostedSystems || [];
    const boostedSet = new Set(Array.isArray(boostedArr) ? boostedArr : []);
    const powerMap = this.powerMap || {};
    const coolantMap = this.coolantMap || powerMap.coolantMap || powerMap.coolant || {};

    const subsystems = this.externalSystems
      .filter(s => !this.isSystemDisabled(s.key))
      .map(s => s.key);
    const activeSet = new Set(subsystems);
    if (container.children) {
      for (const child of Array.from(container.children)) {
        const subKey = child?.dataset?.subsystem || (typeof child?.getAttribute === 'function' ? child.getAttribute('data-subsystem') : null);
        if (subKey && !activeSet.has(subKey) && typeof child.remove === 'function') {
          child.remove();
        }
      }
    }
    const fallbackShare = 0.8;

    for (const key of subsystems) {
      const isBoosted = boostedSet.has(key);
      const pwr = powerMap[key] !== undefined ? powerMap[key] : (powerMap.connectedCount ? (powerMap.powerPerSystem ?? fallbackShare) : 0);
      const col = coolantMap[key] !== undefined ? coolantMap[key] : (powerMap.coolantConnectedCount ? (powerMap.coolantPerSystem ?? fallbackShare) : 0);
      const isDisconnected = pwr <= 0 && col <= 0;

      let row = null;
      if (typeof container.querySelector === 'function') {
        row = container.querySelector(`.system-boost-row[data-subsystem="${key}"]`);
      }
      if (!row && container.children) {
        const childrenArr = Array.from(container.children);
        row = childrenArr.find(c => (c.dataset && c.dataset.subsystem === key) || (typeof c.getAttribute === 'function' && c.getAttribute('data-subsystem') === key));
      }

      if (!row) {
        if (typeof document.createElement !== 'function') continue;
        row = document.createElement('div');
        row.className = 'system-boost-row';
        row.dataset.subsystem = key;
        if (typeof row.setAttribute === 'function') {
          row.setAttribute('data-subsystem', key);
        }

        const meta = document.createElement('div');
        meta.className = 'sys-boost-meta';

        const name = document.createElement('span');
        name.className = 'sys-boost-name';
        name.textContent = SUBSYSTEM_LABELS[key] || key.toUpperCase();

        const readouts = document.createElement('span');
        readouts.className = 'sys-boost-readouts';

        const pwrVal = document.createElement('span');
        pwrVal.className = 'sys-pwr-val';

        const colVal = document.createElement('span');
        colVal.className = 'sys-col-val';

        readouts.appendChild(pwrVal);
        readouts.appendChild(colVal);
        meta.appendChild(name);
        meta.appendChild(readouts);

        const btn = document.createElement('button');
        btn.className = 'btn-boost-system';
        btn.dataset.subsystem = key;
        if (typeof btn.setAttribute === 'function') {
          btn.setAttribute('data-subsystem', key);
          btn.setAttribute('aria-pressed', 'false');
        }
        btn.type = 'button';
        btn.textContent = 'BOOST';

        row.appendChild(meta);
        row.appendChild(btn);
        if (typeof container.appendChild === 'function') {
          container.appendChild(row);
        }
      }

      let rowClass = 'system-boost-row';
      if (isBoosted) rowClass += ' boosted';
      if (isDisconnected) rowClass += ' disconnected';
      row.className = rowClass;

      const pwrPct = Math.round((pwr || 0) * 100);
      const colPct = Math.round((col || 0) * 100);

      let pwrEl = null;
      let colEl = null;
      if (typeof row.querySelector === 'function') {
        pwrEl = row.querySelector('.sys-pwr-val');
        colEl = row.querySelector('.sys-col-val');
      }

      if (pwrEl) {
        pwrEl.textContent = `P:${pwrPct}%`;
        const pwrBoosted = pwr > 1.0 || (isBoosted && pwr > 0);
        const pwrOffline = pwr <= 0;
        pwrEl.className = `sys-pwr-val ${pwrBoosted ? 'boosted' : (pwrOffline ? 'offline' : 'nominal')}`;
      }

      if (colEl) {
        colEl.textContent = `C:${colPct}%`;
        const colBoosted = col > 1.0 || (isBoosted && col > 0);
        const colOffline = col <= 0;
        colEl.className = `sys-col-val ${colBoosted ? 'boosted' : (colOffline ? 'offline' : 'nominal')}`;
      }

      let btn = null;
      if (typeof row.querySelector === 'function') {
        btn = row.querySelector('.btn-boost-system');
      }
      if (btn) {
        if (typeof btn.setAttribute === 'function') {
          btn.setAttribute('aria-pressed', isBoosted ? 'true' : 'false');
        }
        btn.className = `btn-boost-system ${isBoosted ? 'active' : ''}`.trim();
        btn.textContent = isBoosted ? 'BOOST ON' : 'BOOST';
      }
    }
  }

  /**
   * Lazily builds and caches a pre-rendered glowing dot sprite for a carrier ('power' or 'coolant').
   * Returns null in headless environments where document.createElement('canvas') is unavailable.
   */
  _getDotSprite(carrierType, color) {
    if (!this._dotSprites) this._dotSprites = {};
    if (this._dotSprites[carrierType] !== undefined) {
      return this._dotSprites[carrierType];
    }
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      return null;
    }
    const sCanvas = document.createElement('canvas');
    if (!sCanvas || typeof sCanvas.getContext !== 'function') {
      this._dotSprites[carrierType] = null;
      return null;
    }
    sCanvas.width = DOT_SPRITE_SIZE;
    sCanvas.height = DOT_SPRITE_SIZE;
    const sCtx = sCanvas.getContext('2d');
    if (
      !sCtx ||
      typeof sCtx.beginPath !== 'function' ||
      typeof sCtx.arc !== 'function' ||
      typeof sCtx.fill !== 'function'
    ) {
      this._dotSprites[carrierType] = null;
      return null;
    }
    const half = DOT_SPRITE_SIZE / 2;
    sCtx.beginPath();
    sCtx.arc(half, half, DOT_RADIUS, 0, Math.PI * 2);
    sCtx.fillStyle = color;
    sCtx.shadowColor = color;
    sCtx.shadowBlur = 4;
    sCtx.fill();

    const entry = { canvas: sCanvas, half };
    this._dotSprites[carrierType] = entry;
    return entry;
  }

  /**
   * Returns cached polyline and deduplicated dot-segment structures, rebuilding only when
   * powerPaths, coolantPaths, reactorCoolantPath, or grid geometry change.
   */
  _getCachedFlowData() {
    const powerPaths = this.powerMap?.powerPaths || null;
    const coolantPaths = this.powerMap?.coolantPaths || null;
    const reactorCoolantPath = this.powerMap?.reactorCoolantPath || null;
    const reactorCoolantPaths = this.powerMap?.reactorCoolantPaths || null;
    const offX = this.gridOffsetX;
    const offY = this.gridOffsetY;
    const size = this.tileSize;
    const cols = this.gridCols;
    const rows = this.gridRows;
    const geomKey = `${offX},${offY},${size},${cols},${rows}`;

    const cached = this._flowCache;
    if (
      cached &&
      cached.powerPathsRef === powerPaths &&
      cached.coolantPathsRef === coolantPaths &&
      cached.reactorCoolantPathRef === reactorCoolantPath &&
      cached.reactorCoolantPathsRef === reactorCoolantPaths &&
      cached.geomKey === geomKey
    ) {
      return cached;
    }

    const dualRes = computeDualCarrierSegments(powerPaths || {}, coolantPaths || {}, {
      gridOffsetX: offX,
      gridOffsetY: offY,
      tileSize: size,
      gridCols: cols,
      gridRows: rows,
      reactorCoolantPath,
      reactorCoolantPaths,
    });
    const dotSegments = buildCarrierDotSegments(
      dualRes.powerPolylines,
      dualRes.coolantPolylines,
      dualRes.sharedSegments,
      dualRes.segmentNormals
    );

    const next = {
      powerPathsRef: powerPaths,
      coolantPathsRef: coolantPaths,
      reactorCoolantPathRef: reactorCoolantPath,
      reactorCoolantPathsRef: reactorCoolantPaths,
      geomKey,
      dualRes,
      dotSegments,
    };
    this._flowCache = next;
    return next;
  }

  /**
   * Lazily creates or resizes the offscreen static layer canvas for caching grid tiles,
   * perimeter subsystem boxes, and corner drone boxes.
   */
  _ensureStaticCanvas(W, H) {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      return null;
    }
    if (!this._staticCanvas || this._staticCanvas.width !== W || this._staticCanvas.height !== H) {
      const c = document.createElement('canvas');
      if (!c || typeof c.getContext !== 'function') {
        return null;
      }
      c.width = W;
      c.height = H;
      const sCtx = c.getContext('2d');
      if (
        !sCtx ||
        typeof sCtx.clearRect !== 'function' ||
        typeof sCtx.fillRect !== 'function' ||
        typeof sCtx.strokeRect !== 'function' ||
        typeof sCtx.fillText !== 'function' ||
        typeof sCtx.beginPath !== 'function' ||
        typeof sCtx.arc !== 'function' ||
        typeof sCtx.stroke !== 'function' ||
        typeof sCtx.fill !== 'function'
      ) {
        return null;
      }
      this._staticCanvas = c;
      this._staticCtx = sCtx;
      this._staticLayerKey = null;
    }
    return { canvas: this._staticCanvas, ctx: this._staticCtx };
  }

  /**
   * Computes a compact state signature for the offscreen static layer.
   * Excludes continuous animation phase (_animTime), reactor/coolant source tile pulses,
   * and drone movement coordinates (currentPos) so the static layer only re-bakes on real state changes.
   */
  _computeStaticLayerKey(W, H) {
    const powerMap = this.powerMap || {};
    const coolantMap = this.coolantMap || powerMap.coolantMap || powerMap.coolant || {};
    const boostedArr = this.grid?.boostedSystems || powerMap.boostedSystems || this.ship?.grid?.boostedSystems || [];
    const boostedStr = Array.isArray(boostedArr) ? boostedArr.join(',') : '';
    const ds = this.grid?.disabledSystems ?? this.ship?.grid?.disabledSystems;
    const disabledStr = ds instanceof Set ? Array.from(ds).join(',') : (Array.isArray(ds) ? ds.join(',') : '');
    const hullStr = this.ship?.hullClass || this.grid?.hullClass || '';
    const extKeys = Array.isArray(this.externalSystems) ? this.externalSystems.map(s => s.key).join(',') : '';

    let key = `${W},${H},${this.isDualGrid ? 1 : 0},${this.gridOffsetX},${this.gridOffsetY},${this.tileSize},${this.gridRows},${this.gridCols},${this.protrusion},${hullStr},${extKeys},${disabledStr}|`;
    key += `${powerMap.reactorOnline !== false ? 1 : 0},${powerMap.poolLimited ? 1 : 0},${boostedStr}|`;

    for (let i = 0; i < this.externalSystems.length; i++) {
      const k = this.externalSystems[i].key;
      const isDisabled = this.isSystemDisabled(k);
      const pwr = powerMap[k] || 0;
      const col = coolantMap[k] || 0;
      const pwrPct = Math.round(pwr * 100);
      const colPct = Math.round(col * 100);
      const pSides = powerMap.powerSides?.[k] || 0;
      const cSides = powerMap.coolantSides?.[k] || 0;
      const cap = powerMap.powerCaps?.[k] ?? '';
      const hp = this.getComponentHealth(k);
      const tf = getSubsystemThermalFlags(this.ship, k);
      const { unsafe } = getSafeControlFraction(pwr, col);
      key += `${isDisabled ? 1 : 0},${pwrPct},${colPct},${pSides},${cSides},${cap},${hp},${tf.overheated ? 1 : 0},${tf.failed ? 1 : 0},${unsafe ? 1 : 0};`;
    }
    const rcsSum = getRcsThrusterDamageSummary(this.ship);
    key += `${rcsSum.broken},${rcsSum.damaged}|`;

    const dragSig = this.draggedDrone?.isDragging
      ? `${this.draggedDrone.droneId}:${this.hoveredSubsystemKey || ''}`
      : '';
    key += `|${this.selectedDroneId ?? ''},${dragSig}|`;

    const drones = this.drones || [];
    for (let i = 0; i < drones.length && i < 4; i++) {
      const d = drones[i];
      if (!d) continue;
      const tgt = typeof d.target === 'object' && d.target !== null
        ? `${d.target.row ?? ''}:${d.target.col ?? ''}`
        : (d.target || '');
      key += `${d.id},${d.state},${d.stalled ? 1 : 0},${d.targetType || ''},${tgt};`;
    }
    key += '|';

    const tiles = this.grid?.tiles;
    if (tiles) {
      for (let r = 0; r < this.gridRows; r++) {
        const row = tiles[r];
        if (!row) continue;
        for (let c = 0; c < this.gridCols; c++) {
          const tile = row[c];
          if (!tile) {
            key += '.;';
            continue;
          }
          if (tile.type === 'void') {
            key += 'V;';
            continue;
          }
          if (tile.type === 'reactor' || tile.type === 'coolant') {
            key += 'S;';
            continue;
          }
          const empStr = (tile.empTimer || 0) > 0 ? tile.empTimer.toFixed(1) : '';
          let capStr = '';
          let capDischarging = tile.discharging ? 1 : 0;
          if (tile.type === 'capacitor') {
            const cap = this.getTileCapacitorState(tile, r, c);
            capStr = Math.round(cap.charge || 0);
            capDischarging = cap.discharging ? 1 : 0;
          }
          key += `${tile.type},${tile.orientation ?? 0},${tile.status || ''},${tile.powerFlow ? 1 : 0},${tile.coolantFlow ? 1 : 0},${(tile.allocatedPower || 0) > 0 ? 1 : 0},${capDischarging},${capStr},${empStr};`;
        }
      }
    }

    return key;
  }

  /**
   * Draws dynamic source tiles (Reactor & Coolant pulsing cores / live meltdown countdown)
   * and zero-blur low-HP warning rings on top of the blitted static layer.
   */
  _drawDynamicOverlays(ctx) {
    const offX = this.gridOffsetX;
    const offY = this.gridOffsetY;
    const size = this.tileSize;
    const tiles = this.grid?.tiles;

    if (tiles) {
      for (let r = 0; r < this.gridRows; r++) {
        const row = tiles[r];
        if (!row) continue;
        for (let c = 0; c < this.gridCols; c++) {
          const tile = row[c];
          if (!tile || (tile.type !== 'reactor' && tile.type !== 'coolant')) continue;
          this.drawTile(ctx, tile, offX + c * size, offY + r * size, size);
        }
      }
    }

    // Subtle non-blurred pulsing warning ring for critically damaged (<= 50% HP) perimeter systems
    const pulseAlpha = 0.2 + 0.45 * (0.5 + 0.5 * Math.sin((this._animTime || 0) * 6));
    const boxDims = this._getBoxDims();
    for (let i = 0; i < this.externalSystems.length; i++) {
      const sys = this.externalSystems[i];
      if (this.isSystemDisabled(sys.key)) continue;
      const hp = this.getComponentHealth(sys.key);
      if (hp > 50) continue;
      const box = getPerimeterBoxRect(sys, offX, offY, size, this.protrusion, boxDims);
      if (!box) continue;
      const isWE = sys.side === 'W' || sys.side === 'E';
      const padX = isWE ? 10 : 6;
      const dotRadius = isWE ? 21 : 17;
      const dotX = box.x + box.width - (isWE ? padX : 5) - dotRadius;
      const dotY = isWE ? box.y + 28 : box.y + 24;

      ctx.save();
      ctx.strokeStyle = getComponentHealthColor(hp);
      ctx.globalAlpha = pulseAlpha;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(dotX, dotY, dotRadius + 2.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Helm request: flashing amber label on the hyperspace box (AI helm wants a boosted jump).
    if (this.ship?.hyperspaceBoostRequest === true) {
      const hsSys = this.externalSystems.find((sys) => sys.key === 'hyperspace');
      const hsBox = hsSys ? getPerimeterBoxRect(hsSys, offX, offY, size, this.protrusion, boxDims) : null;
      if (hsBox) {
        const flash = 0.55 + 0.45 * (0.5 + 0.5 * Math.sin((this._animTime || 0) * 8));
        ctx.save();
        ctx.globalAlpha = flash;
        ctx.fillStyle = 'rgba(7, 11, 20, 0.9)';
        ctx.fillRect(hsBox.x + 4, hsBox.y + hsBox.height - 24, hsBox.width - 8, 20);
        ctx.fillStyle = '#fbbf24';
        ctx.font = 'bold 13px monospace';
        ctx.textAlign = 'center';
        ctx.fillText('HELM REQ: BOOST', hsBox.x + hsBox.width / 2, hsBox.y + hsBox.height - 9, hsBox.width - 12);
        ctx.restore();
      }
    }
  }

  /**
   * Renders outer frame strokes around the 14x10 matrix or dual 10x11 sub-grids + bridges.
   */
  _drawMatrixBorders(ctx, offX, offY, size) {
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 2;
    if (!this.isDualGrid) {
      ctx.strokeRect(offX, offY, this.gridCols * size, this.gridRows * size);
      return;
    }

    const bCol = this.bridgeCol ?? DREADNOUGHT_BRIDGE_COL;
    const bRows = Array.isArray(this.bridgeRows) ? this.bridgeRows : DREADNOUGHT_BRIDGE_ROWS;
    const gridH = this.gridRows * size;
    // Left 10x11 sub-grid border + Right 10x11 sub-grid border
    ctx.strokeRect(offX, offY, bCol * size, gridH);
    ctx.strokeRect(offX + (bCol + 1) * size, offY, (this.gridCols - bCol - 1) * size, gridH);

    // Bridge corridor top/bottom collars in seam column 10
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = 1.5;
    const bx0 = offX + bCol * size;
    const bx1 = bx0 + size;
    for (const r of bRows) {
      const yTop = offY + r * size;
      const yBot = yTop + size;
      ctx.beginPath();
      ctx.moveTo(bx0, yTop);
      ctx.lineTo(bx1, yTop);
      ctx.moveTo(bx0, yBot);
      ctx.lineTo(bx1, yBot);
      ctx.stroke();
    }
  }

  /**
   * Renders the conduit perimeter grid canvas (1280x820 standard or 1480x820 Dreadnought dual grid).
   */
  renderCanvas() {
    if (!this.grid || !this.grid.tiles) return;
    this._syncGridGeometry(this.grid);
    const canvas = document.getElementById('engineer-grid-canvas');
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const W = canvas.width || this.canvasWidth;
    const H = canvas.height || this.canvasHeight;
    const offX = this.gridOffsetX;
    const offY = this.gridOffsetY;
    const size = this.tileSize;

    // Clear background transparently so the matrix sits directly on the console background
    if (typeof ctx.clearRect === 'function') {
      ctx.clearRect(0, 0, W, H);
    }

    const staticLayer = (typeof ctx.drawImage === 'function') ? this._ensureStaticCanvas(W, H) : null;

    if (staticLayer) {
      const staticKey = this._computeStaticLayerKey(W, H);
      if (staticKey !== this._staticLayerKey) {
        const sCtx = staticLayer.ctx;
        sCtx.clearRect(0, 0, W, H);
        this._isBakingStatic = true;
        try {
          // 1. Draw External Perimeter System Boxes & Stubs
          this.drawPerimeterSystems(sCtx);

          // 2. Draw 4 Corner Drone Boxes
          this.drawCornerDroneBoxes(sCtx);

          // 3. Draw Grid Tiles & Conduits (Reactor & Coolant draw dynamically; void skipped)
          for (let r = 0; r < this.gridRows; r++) {
            const row = this.grid.tiles[r];
            if (!row) continue;
            for (let c = 0; c < this.gridCols; c++) {
              const tile = row[c];
              if (!tile || tile.type === 'void' || tile.type === 'reactor' || tile.type === 'coolant') continue;
              const x = offX + c * size;
              const y = offY + r * size;
              this.drawTile(sCtx, tile, x, y, size);
            }
          }

          this._drawMatrixBorders(sCtx, offX, offY, size);
        } finally {
          this._isBakingStatic = false;
        }
        this._staticLayerKey = staticKey;
      }

      ctx.drawImage(staticLayer.canvas, 0, 0);
      this._drawDynamicOverlays(ctx);
    } else {
      // Fallback direct draw for headless / mock canvas contexts without drawImage
      this.drawPerimeterSystems(ctx);
      this.drawCornerDroneBoxes(ctx);

      for (let r = 0; r < this.gridRows; r++) {
        const row = this.grid.tiles[r];
        if (!row) continue;
        for (let c = 0; c < this.gridCols; c++) {
          const tile = row[c];
          if (!tile || tile.type === 'void') continue;
          const x = offX + c * size;
          const y = offY + r * size;
          this.drawTile(ctx, tile, x, y, size);
        }
      }

      this._drawMatrixBorders(ctx, offX, offY, size);
    }

    // 3b. Ion surge scrambled-tile red flash overlay
    const scrambleAlert = this.ship?.ionScrambleAlert;
    if (isIonScrambleAlertActive(scrambleAlert)) {
      const flashAlpha = getIonScrambleFlashAlpha(this._animTime || 0);
      ctx.save();
      for (const t of scrambleAlert.tiles) {
        if (!t || t.row < 0 || t.col < 0 || t.row >= this.gridRows || t.col >= this.gridCols) continue;
        const x = offX + t.col * size;
        const y = offY + t.row * size;
        ctx.fillStyle = `rgba(239, 68, 68, ${flashAlpha.toFixed(3)})`;
        ctx.fillRect(x, y, size, size);
        ctx.strokeStyle = `rgba(254, 202, 202, ${Math.min(1, flashAlpha + 0.25).toFixed(3)})`;
        ctx.lineWidth = 3;
        ctx.strokeRect(x + 1.5, y + 1.5, size - 3, size - 3);
      }
      ctx.restore();
    }

    // 4. Draw Dual Power & Coolant Circulation Dots (using cached polylines & deduplicated segments)
    const flow = this._getCachedFlowData();
    this.drawCirculationDots(
      ctx,
      flow.dualRes.powerPolylines,
      flow.dualRes.coolantPolylines,
      flow.dualRes.sharedSegments,
      flow.dualRes.segmentNormals,
      this._animTime,
      flow.dotSegments
    );

    // 5. Draw Active Repair Drones on grid
    if (this.drones) {
      for (const drone of this.drones) {
        this.drawDrone(ctx, drone);
      }
    }

    // 6. Draw Active Drag Tether & Floating Drone Glyph
    if (this.draggedDrone && this.draggedDrone.isDragging) {
      const box = getCornerDroneBoxRect(this.draggedDrone.droneIndex, W, H, this.droneBoxW);
      const startCenterX = box.x + box.width / 2;
      const startCenterY = box.y + box.height / 2;
      const curX = this.draggedDrone.currentX;
      const curY = this.draggedDrone.currentY;

      // Dashed tether line
      ctx.save();
      ctx.strokeStyle = this.hoveredSubsystemKey ? '#4ade80' : '#38bdf8';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(startCenterX, startCenterY);
      ctx.lineTo(curX, curY);
      ctx.stroke();
      ctx.restore();

      // Floating dragged drone glyph
      ctx.save();
      ctx.translate(curX, curY);
      const glowColor = this.hoveredSubsystemKey ? '#4ade80' : '#38bdf8';
      ctx.shadowColor = glowColor;
      ctx.shadowBlur = 10;
      ctx.fillStyle = glowColor;
      ctx.beginPath();
      ctx.arc(0, 0, 14, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.arc(0, 0, 10, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 11px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${this.draggedDrone.droneId}`, 0, 0);
      ctx.restore();
    }
  }

  /**
   * Draws 11 external perimeter subsystem boxes with stubs and at-a-glance scale bars.
   */
  drawPerimeterSystems(ctx) {
    const offX = this.gridOffsetX;
    const offY = this.gridOffsetY;
    const size = this.tileSize;
    const powerMap = this.powerMap || {};
    const coolantMap = this.coolantMap || powerMap.coolantMap || powerMap.coolant || {};
    const boostedArr = this.grid?.boostedSystems || this.powerMap?.boostedSystems || this.ship?.grid?.boostedSystems || [];
    const boostedSet = new Set(Array.isArray(boostedArr) ? boostedArr : []);

    const boxDims = this._getBoxDims();
    for (const sys of this.externalSystems) {
      const box = getPerimeterBoxRect(sys, offX, offY, size, this.protrusion, boxDims);
      if (!box) continue;

      const isWE = sys.side === 'W' || sys.side === 'E';
      if (this.isSystemDisabled(sys.key)) continue;

      const pwr = powerMap[sys.key] || 0;
      const col = coolantMap[sys.key] || 0;
      const powerSides = powerMap.powerSides?.[sys.key] || 0;
      const coolantSides = powerMap.coolantSides?.[sys.key] || 0;
      const isPowerActive = pwr > 0;
      const isCoolantActive = col > 0;
      const isBoosted = boostedSet.has(sys.key);
      const isDisconnected = !isPowerActive && !isCoolantActive;
      const hp = this.getComponentHealth(sys.key);
      const thermalFlags = getSubsystemThermalFlags(this.ship, sys.key);
      const { safeLimit, unsafe } = getSafeControlFraction(pwr, col);
      const isUnsafe = unsafe && pwr > 0;
      const pwrCap = powerMap.powerCaps?.[sys.key];
      const isPowerPoolThrottled = isBoosted &&
        powerSides >= 2 &&
        powerMap.reactorOnline !== false &&
        (
          (typeof pwrCap === 'number' && pwrCap > 0 && pwr < pwrCap - 1e-6) ||
          (pwrCap === undefined && Boolean(powerMap.poolLimited) && pwr < 1.2 - 1e-6)
        );
      const isPoolStarved = !isBoosted &&
        powerSides > 0 &&
        pwr <= 0 &&
        powerMap.reactorOnline !== false &&
        Boolean(powerMap.poolLimited);

      // 1. Draw connecting conduit stubs into the 2 border cells
      ctx.lineWidth = 6;
      ctx.strokeStyle = (isPowerActive && isCoolantActive)
        ? '#3b82f6'
        : (isPowerActive ? '#3b82f6' : (isCoolantActive ? '#22c55e' : '#334155'));

      for (const [cr, cc] of sys.cells) {
        const cellCenterX = offX + cc * size + size / 2;
        const cellCenterY = offY + cr * size + size / 2;

        ctx.beginPath();
        if (sys.side === 'N') {
          ctx.moveTo(cellCenterX, box.y + box.height);
          ctx.lineTo(cellCenterX, cellCenterY);
        } else if (sys.side === 'S') {
          ctx.moveTo(cellCenterX, box.y);
          ctx.lineTo(cellCenterX, cellCenterY);
        } else if (sys.side === 'W') {
          ctx.moveTo(box.x + box.width, cellCenterY);
          ctx.lineTo(cellCenterX, cellCenterY);
        } else if (sys.side === 'E') {
          ctx.moveTo(box.x, cellCenterY);
          ctx.lineTo(cellCenterX, cellCenterY);
        }
        ctx.stroke();
      }

      // 2. Box background & border
      ctx.fillStyle = '#0b1120';
      ctx.fillRect(box.x + 2, box.y + 2, box.width - 4, box.height - 4);

      if (isBoosted) {
        if (isDisconnected) {
          ctx.fillStyle = 'rgba(180, 83, 9, 0.15)';
          ctx.fillRect(box.x + 2, box.y + 2, box.width - 4, box.height - 4);
          ctx.strokeStyle = '#b45309';
        } else if (isPowerPoolThrottled) {
          ctx.fillStyle = 'rgba(251, 146, 60, 0.14)';
          ctx.fillRect(box.x + 2, box.y + 2, box.width - 4, box.height - 4);
          ctx.strokeStyle = '#fb923c';
        } else {
          ctx.fillStyle = 'rgba(245, 158, 11, 0.18)';
          ctx.fillRect(box.x + 2, box.y + 2, box.width - 4, box.height - 4);
          ctx.strokeStyle = '#f59e0b';
        }
        ctx.lineWidth = 2.5;
      } else {
        ctx.strokeStyle = isPowerActive ? '#3b82f6' : (isCoolantActive ? '#22c55e' : '#1e293b');
        ctx.lineWidth = 1.5;
      }
      ctx.strokeRect(box.x + 2, box.y + 2, box.width - 4, box.height - 4);

      // Drop target hover/drag highlight
      if (this.draggedDrone?.isDragging) {
        const isHovered = this.hoveredSubsystemKey === sys.key;
        ctx.save();
        ctx.strokeStyle = isHovered ? '#4ade80' : 'rgba(59, 130, 246, 0.45)';
        ctx.lineWidth = isHovered ? 3 : 1.5;
        if (isHovered) {
          ctx.shadowColor = '#4ade80';
          ctx.shadowBlur = 8;
        }
        ctx.strokeRect(box.x - 2, box.y - 2, box.width + 4, box.height + 4);
        ctx.restore();
      }

      // 3. Header & Status lines on the left + large 2-line-tall HP dot on the upper right
      const padX = isWE ? 10 : 6;
      const leftX = box.x + padX;
      const dotRadius = isWE ? 21 : 17;
      const dotX = box.x + box.width - (isWE ? padX : 5) - dotRadius;
      const dotY = isWE ? box.y + 28 : box.y + 24;
      const maxLeftTextW = Math.max(20, dotX - dotRadius - leftX - (isWE ? 6 : 4));

      // Line 1: Component label
      const headerY = isWE ? box.y + 18 : box.y + 16;
      ctx.font = isWE ? 'bold 15px monospace' : 'bold 11px monospace';
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(sys.short || sys.label, leftX, headerY, maxLeftTextW);

      // Line 2: Status strip (left-aligned underneath component label)
      const statusY = isWE ? box.y + 37 : box.y + 33;
      ctx.font = isWE ? 'bold 11px monospace' : 'bold 9px monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';

      const activeDrone = this.drones?.find(d => (
        (d.state === 'moving' || d.state === 'repairing') &&
        d.targetType === 'subsystem' &&
        resolveDroneTargetSystemKey(d.target) === sys.key
      ));
      const rcsSum = sys.key === 'rcs_thrusters' ? getRcsThrusterDamageSummary(this.ship) : null;

      if (activeDrone) {
        const isRepairing = activeDrone.state === 'repairing';
        const pulse = this._isBakingStatic ? 1.0 : (0.7 + 0.3 * Math.sin((this._animTime || 0) * 6));
        ctx.save();
        ctx.globalAlpha = pulse;
        ctx.fillStyle = isRepairing ? '#4ade80' : '#3b82f6';
        const label = isRepairing
          ? (rcsSum && (rcsSum.broken + rcsSum.damaged > 0) ? `REPAIRING ${rcsSum.intact}/${rcsSum.total}` : 'REPAIRING')
          : 'DRONE INBOUND';
        ctx.fillText(label, leftX, statusY, maxLeftTextW);
        ctx.restore();
      } else if (thermalFlags.failed) {
        ctx.fillStyle = '#ef4444';
        ctx.fillText('FAILED', leftX, statusY, maxLeftTextW);
      } else if (rcsSum && rcsSum.broken > 0) {
        ctx.fillStyle = '#f87171';
        ctx.fillText(`${rcsSum.broken} JET${rcsSum.broken > 1 ? 'S' : ''} DOWN`, leftX, statusY, maxLeftTextW);
      } else if (rcsSum && rcsSum.damaged > 0) {
        ctx.fillStyle = '#fbbf24';
        ctx.fillText(`${rcsSum.damaged} JET${rcsSum.damaged > 1 ? 'S' : ''} DMG`, leftX, statusY, maxLeftTextW);
      } else if (thermalFlags.overheated) {
        ctx.fillStyle = '#f59e0b';
        ctx.fillText('OVERHEATED', leftX, statusY, maxLeftTextW);
      } else if (isBoosted) {
        const canBoost = (powerSides >= 2 || coolantSides >= 2);
        if (isPowerPoolThrottled) {
          ctx.fillStyle = '#fb923c';
          ctx.fillText('POOL LIMITED', leftX, statusY, maxLeftTextW);
        } else if (canBoost) {
          ctx.fillStyle = '#f59e0b';
          ctx.fillText('BOOST', leftX, statusY, maxLeftTextW);
        } else {
          ctx.fillStyle = '#b45309';
          ctx.fillText('NEED 2 SIDES', leftX, statusY, maxLeftTextW);
        }
      } else if (isUnsafe) {
        ctx.fillStyle = '#ef4444';
        ctx.fillText('UNSAFE', leftX, statusY, maxLeftTextW);
      } else if (isPoolStarved) {
        ctx.fillStyle = '#f87171';
        ctx.fillText('POOL STARVED', leftX, statusY, maxLeftTextW);
      } else if (powerSides > 0 || coolantSides > 0) {
        ctx.fillStyle = '#64748b';
        ctx.fillText(`P:${powerSides}S · C:${coolantSides}S`, leftX, statusY, maxLeftTextW);
      }

      // 4. Large HP indicator dot (two text lines tall) with centered percentage
      const hpColor = getComponentHealthColor(hp);
      ctx.save();
      if (hp < 100) {
        ctx.shadowColor = hpColor;
        ctx.shadowBlur = hp <= 50
          ? (this._isBakingStatic ? 10 : (8 + 5 * (0.5 + 0.5 * Math.sin((this._animTime || 0) * 6))))
          : 6;
      }
      ctx.fillStyle = hpColor;
      ctx.beginPath();
      ctx.arc(dotX, dotY, dotRadius, 0, Math.PI * 2);
      ctx.fill();

      ctx.shadowBlur = 0;
      ctx.strokeStyle = hp < 100 ? 'rgba(255, 255, 255, 0.55)' : 'rgba(255, 255, 255, 0.25)';
      ctx.lineWidth = hp < 100 ? 1.5 : 1;
      ctx.stroke();

      ctx.fillStyle = '#0b1120';
      ctx.font = isWE ? 'bold 13px monospace' : 'bold 10px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${hp}%`, dotX, dotY, dotRadius * 1.75);
      ctx.restore();

      // 5. Dual Scale Bars (PWR & COL)
      const barH = 14;
      const trackX = isWE ? box.x + 40 : box.x + 28;
      const trackW = isWE ? (box.width - 40 - 54) : (box.width - 28 - 34);
      const pwrY = isWE ? box.y + 55 : box.y + 49;
      const colY = isWE ? box.y + 81 : box.y + 73;

      // PWR Bar
      ctx.font = isWE ? 'bold 12px monospace' : 'bold 10px monospace';
      ctx.fillStyle = '#3b82f6';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('PWR', box.x + (isWE ? 8 : 5), pwrY + barH / 2);

      ctx.fillStyle = '#0f172a';
      ctx.fillRect(trackX, pwrY, trackW, barH);
      ctx.strokeStyle = '#1e293b';
      ctx.lineWidth = 1;
      ctx.strokeRect(trackX, pwrY, trackW, barH);

      const clampedPwr = Math.max(0, Math.min(1.20, pwr));
      const safePart = Math.min(clampedPwr, Math.min(1.0, safeLimit));
      const safeRatio = safePart / 1.20;
      const pwrRatio = clampedPwr / 1.20;
      if (safeRatio > 0) {
        ctx.fillStyle = '#3b82f6';
        ctx.fillRect(trackX, pwrY, trackW * safeRatio, barH);
      }
      if (pwrRatio > safeRatio + 1e-6) {
        ctx.fillStyle = '#ef4444';
        ctx.fillRect(trackX + trackW * safeRatio, pwrY, trackW * (pwrRatio - safeRatio), barH);
      }

      const tick70X = trackX + trackW * (0.70 / 1.20);
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(tick70X, pwrY);
      ctx.lineTo(tick70X, pwrY + barH);
      ctx.stroke();

      const tick100X = trackX + trackW * (1.00 / 1.20);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(tick100X, pwrY);
      ctx.lineTo(tick100X, pwrY + barH);
      ctx.stroke();

      const pwrPct = Math.round(pwr * 100);
      ctx.font = isWE ? 'bold 15px monospace' : 'bold 11px monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = isUnsafe ? '#ef4444' : (pwr > 1.0 ? '#fbbf24' : (pwr > 0 ? '#3b82f6' : '#64748b'));
      ctx.fillText(`${pwrPct}%`, box.x + box.width - (isWE ? 6 : 5), pwrY + barH / 2);

      // COL Bar
      ctx.font = isWE ? 'bold 12px monospace' : 'bold 10px monospace';
      ctx.fillStyle = '#22c55e';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('COL', box.x + (isWE ? 8 : 5), colY + barH / 2);

      ctx.fillStyle = '#0f172a';
      ctx.fillRect(trackX, colY, trackW, barH);
      ctx.strokeStyle = '#1e293b';
      ctx.lineWidth = 1;
      ctx.strokeRect(trackX, colY, trackW, barH);

      const colRatio = Math.max(0, Math.min(1.0, col / 1.20));
      if (colRatio > 0) {
        ctx.fillStyle = col > 1.0 ? '#f59e0b' : '#22c55e';
        ctx.fillRect(trackX, colY, trackW * colRatio, barH);
      }

      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(tick70X, colY);
      ctx.lineTo(tick70X, colY + barH);
      ctx.stroke();

      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(tick100X, colY);
      ctx.lineTo(tick100X, colY + barH);
      ctx.stroke();

      const colPct = Math.round(col * 100);
      ctx.font = isWE ? 'bold 15px monospace' : 'bold 11px monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = col > 1.0 ? '#fbbf24' : (col > 0 ? '#22c55e' : '#64748b');
      ctx.fillText(`${colPct}%`, box.x + box.width - (isWE ? 6 : 5), colY + barH / 2);
    }
  }

  /**
   * Draws 4 corner drone management boxes (indices 0..3).
   */
  drawCornerDroneBoxes(ctx) {
    const W = this.canvasWidth;
    const H = this.canvasHeight;
    const drones = this.drones || [];

    for (let i = 0; i < drones.length && i < 4; i++) {
      const drone = drones[i];
      const box = getCornerDroneBoxRect(i, W, H, this.droneBoxW);
      const isSelected = this.selectedDroneId === drone.id;
      const isDraggingThis = this.draggedDrone && this.draggedDrone.droneId === drone.id && this.draggedDrone.isDragging;

      // Box background & border
      ctx.fillStyle = '#0b1120';
      ctx.fillRect(box.x, box.y, box.width, box.height);

      if (isSelected) {
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = 2.5;
      } else if (isDraggingThis) {
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2;
      } else {
        ctx.strokeStyle = '#1e293b';
        ctx.lineWidth = 1.5;
      }
      ctx.strokeRect(box.x, box.y, box.width, box.height);

      // Header row
      ctx.font = 'bold 15px monospace';
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(`DRONE ${drone.id}`, box.x + 12, box.y + 22);

      // Status badge on right
      let stateText = 'IDLE';
      let stateColor = '#94a3b8';
      if (drone.stalled) {
        stateText = 'STALL';
        stateColor = '#ef4444';
      } else if (drone.state === 'repairing') {
        stateText = 'REPAIR';
        stateColor = '#4ade80';
      } else if (drone.state === 'moving') {
        stateText = 'MOVING';
        stateColor = '#38bdf8';
      } else if (drone.state === 'returning') {
        stateText = 'RETURN';
        stateColor = '#f59e0b';
      }

      ctx.font = 'bold 11px monospace';
      ctx.fillStyle = stateColor;
      ctx.textAlign = 'right';
      ctx.fillText(stateText, box.x + box.width - 12, box.y + 22);

      // Target line
      ctx.font = 'bold 12px monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      if (drone.state === 'idle') {
        ctx.fillStyle = '#64748b';
        ctx.fillText('DRAG TO SYSTEM', box.x + 12, box.y + 48);
      } else {
        let tgtName = 'UNKNOWN';
        if (drone.targetType === 'subsystem' && drone.target) {
          const resolvedKey = resolveDroneTargetSystemKey(drone.target);
          const sys = this.externalSystems.find(s => s.key === resolvedKey);
          tgtName = sys ? (sys.short || sys.label) : String(drone.target).toUpperCase();
        } else if (drone.target) {
          tgtName = String(drone.target).toUpperCase();
        }
        ctx.fillStyle = '#38bdf8';
        ctx.fillText(`TARGET: ${tgtName}`, box.x + 12, box.y + 48);
      }

      // Recall button sub-rect at bottom
      const recallRect = {
        x: box.x + 12,
        y: box.y + box.height - 30,
        width: box.width - 24,
        height: 22,
      };

      if (drone.state === 'moving' || drone.state === 'repairing') {
        ctx.fillStyle = 'rgba(239, 68, 68, 0.15)';
        ctx.fillRect(recallRect.x, recallRect.y, recallRect.width, recallRect.height);
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 1;
        ctx.strokeRect(recallRect.x, recallRect.y, recallRect.width, recallRect.height);

        ctx.font = 'bold 12px monospace';
        ctx.fillStyle = '#f87171';
        ctx.textAlign = 'center';
        ctx.fillText('RECALL', recallRect.x + recallRect.width / 2, recallRect.y + recallRect.height / 2);
      } else if (drone.state === 'returning') {
        ctx.fillStyle = 'rgba(245, 158, 11, 0.1)';
        ctx.fillRect(recallRect.x, recallRect.y, recallRect.width, recallRect.height);
        ctx.strokeStyle = '#b45309';
        ctx.lineWidth = 1;
        ctx.strokeRect(recallRect.x, recallRect.y, recallRect.width, recallRect.height);

        ctx.font = 'bold 12px monospace';
        ctx.fillStyle = '#fbbf24';
        ctx.textAlign = 'center';
        ctx.fillText('RECALLING', recallRect.x + recallRect.width / 2, recallRect.y + recallRect.height / 2);
      }
    }
  }

  /**
   * Resolves cardinal port connection states (N/E/S/W) for a reactor or coolant tile.
   */
  getSourcePortStates(tile) {
    const empty = { N: false, E: false, S: false, W: false };
    if (!tile || (tile.type !== 'reactor' && tile.type !== 'coolant')) return empty;
    if (tile.row !== undefined && tile.col !== undefined) {
      const key = `${tile.row},${tile.col}`;
      const portMap = tile.type === 'reactor' ? this.powerMap?.reactorPorts : this.powerMap?.coolantPorts;
      const recorded = portMap?.[key];
      if (recorded) {
        return {
          N: Boolean(recorded.N),
          E: Boolean(recorded.E),
          S: Boolean(recorded.S),
          W: Boolean(recorded.W),
        };
      }
      if (this.grid?.tiles) {
        return computeSourcePortConnections(
          this.grid,
          tile,
          this.externalSystems,
          this.grid?.disabledSystems ?? this.ship?.grid?.disabledSystems
        );
      }
    }
    return empty;
  }

  /**
   * Draws 4 cardinal (N/E/S/W) facility connection terminals on a reactor or coolant tile
   * using fillRect and strokeRect only (zero shadowBlur or path calls).
   */
  drawSourceConnectors(ctx, x, y, size, portStates) {
    const cx = x + size / 2;
    const cy = y + size / 2;
    const inner = size * 0.32;
    const span = size * 0.5 - inner;
    const halfW = Math.max(3.5, Math.round(size * 0.085));
    const inset = 1.5;

    const rects = {
      N: [cx - halfW, y, halfW * 2, span],
      S: [cx - halfW, cy + inner, halfW * 2, span],
      W: [x, cy - halfW, span, halfW * 2],
      E: [cx + inner, cy - halfW, span, halfW * 2],
    };

    for (const dir of SOURCE_PORT_DIRS) {
      const connected = Boolean(portStates?.[dir]);
      const [rx, ry, rw, rh] = rects[dir];

      ctx.fillStyle = '#0f172a';
      ctx.fillRect(rx, ry, rw, rh);

      ctx.fillStyle = connected ? '#22c55e' : '#334155';
      if (dir === 'N' || dir === 'S') {
        ctx.fillRect(rx + inset, ry, rw - inset * 2, rh);
      } else {
        ctx.fillRect(rx, ry + inset, rw, rh - inset * 2);
      }

      ctx.strokeStyle = connected ? '#4ade80' : '#475569';
      ctx.lineWidth = 1;
      ctx.strokeRect(rx + 0.5, ry + 0.5, rw - 1, rh - 1);
    }
  }

  /**
   * Draws a single conduit tile on the 14x10 matrix.
   */
  drawTile(ctx, tile, x, y, size) {
    if (!tile || tile.type === 'void') return;
    ctx.fillStyle = '#0b1120';
    ctx.fillRect(x + 1, y + 1, size - 2, size - 2);

    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, size - 1, size - 1);

    const cx = x + size / 2;
    const cy = y + size / 2;

    const isPowered = Boolean(tile.powerFlow || (tile.allocatedPower || 0) > 0);
    const isCoolant = Boolean(tile.coolantFlow);

    let conduitColor = '#334155';
    if (isPowered && isCoolant) {
      conduitColor = '#3b82f6';
    } else if (isPowered) {
      conduitColor = '#3b82f6';
    } else if (isCoolant) {
      conduitColor = '#22c55e';
    }

    switch (tile.type) {
      case 'reactor': {
        this.drawSourceConnectors(ctx, x, y, size, this.getSourcePortStates(tile));
        const pulse = 0.8 + 0.2 * Math.sin(this._animTime * 4);
        ctx.fillStyle = `rgba(220, 38, 38, ${pulse})`;
        ctx.beginPath();
        ctx.arc(cx, cy, size * 0.36, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 2;
        ctx.stroke();

        const rStatus = Array.isArray(this.powerMap?.reactorCoolingStatus)
          ? this.powerMap.reactorCoolingStatus.find(r => r && r.row === tile.row && r.col === tile.col)
          : null;
        const isCooled = rStatus
          ? (rStatus.online === false ? true : Boolean(rStatus.cooled))
          : Boolean(this.powerMap?.reactorCooled ?? this.ship?.powerMap?.reactorCooled ?? true);
        ctx.fillStyle = isCooled ? '#10b981' : '#f59e0b';
        ctx.beginPath();
        ctx.arc(x + size - 6, y + 6, 3.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 1;
        ctx.stroke();

        const meltdown = this.ship?.reactorMeltdown;
        if (meltdown?.inDanger && (!isCooled || !rStatus)) {
          const remaining = Math.max(0, meltdown.remaining ?? 10);
          const dangerPulse = 0.7 + 0.3 * Math.sin(this._animTime * 8);
          ctx.strokeStyle = `rgba(239, 68, 68, ${dangerPulse})`;
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(cx, cy, size * 0.44, 0, Math.PI * 2);
          ctx.stroke();

          ctx.fillStyle = '#ef4444';
          ctx.font = 'bold 7px monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'bottom';
          ctx.fillText(`${remaining.toFixed(1)}s`, cx, cy + size * 0.44);

          ctx.fillStyle = '#ffffff';
          ctx.font = 'bold 8px monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('REACTOR', cx, cy - 2);
        } else if (!isCooled) {
          ctx.strokeStyle = '#f59e0b';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(cx, cy, size * 0.42, 0, Math.PI * 2);
          ctx.stroke();

          ctx.fillStyle = '#f59e0b';
          ctx.font = 'bold 7px monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'bottom';
          ctx.fillText('NO COOL', cx, cy + size * 0.44);

          ctx.fillStyle = '#ffffff';
          ctx.font = 'bold 8px monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('REACTOR', cx, cy - 2);
        } else {
          ctx.fillStyle = '#ffffff';
          ctx.font = 'bold 8px monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('REACTOR', cx, cy);
        }
        break;
      }

      case 'coolant': {
        this.drawSourceConnectors(ctx, x, y, size, this.getSourcePortStates(tile));
        const pulse = 0.8 + 0.2 * Math.sin(this._animTime * 3);
        ctx.fillStyle = `rgba(34, 197, 94, ${pulse})`;
        ctx.beginPath();
        ctx.arc(cx, cy, size * 0.36, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = '#22c55e';
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 8px monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('COOLANT', cx, cy);
        break;
      }

      case 'capacitor': {
        this.drawCapacitor(ctx, cx, cy, size, tile, conduitColor);
        break;
      }

      case 'straight': {
        this.drawStraightConduit(ctx, cx, cy, size, tile.orientation, conduitColor, isPowered, isCoolant);
        break;
      }

      case 'elbow': {
        this.drawElbowConduit(ctx, cx, cy, size, tile.orientation, conduitColor, isPowered, isCoolant);
        break;
      }

      case 't_split': {
        this.drawTSplitConduit(ctx, cx, cy, size, tile.orientation, conduitColor, isPowered, isCoolant);
        break;
      }

      case 'cross_bridge': {
        this.drawCrossBridge(ctx, cx, cy, size, conduitColor, isPowered, isCoolant);
        break;
      }

      case 'empty':
      default:
        break;
    }

    if (tile.status === 'broken' || tile.status === 'burning') {
      ctx.fillStyle = 'rgba(239, 68, 68, 0.45)';
      ctx.fillRect(x + 2, y + 2, size - 4, size - 4);

      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x + 4, y + 4);
      ctx.lineTo(x + size - 4, y + size - 4);
      ctx.moveTo(x + size - 4, y + 4);
      ctx.lineTo(x + 4, y + size - 4);
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 8px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('BROKEN', cx, cy + size * 0.28);
    }

    if ((tile.empTimer || 0) > 0) {
      ctx.fillStyle = 'rgba(147, 51, 234, 0.5)';
      ctx.fillRect(x + 2, y + 2, size - 4, size - 4);

      ctx.fillStyle = '#e9d5ff';
      ctx.font = 'bold 8px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`EMP ${(tile.empTimer).toFixed(1)}s`, cx, cy);
    }
  }

  drawStraightConduit(ctx, cx, cy, size, orientation, color, isPowered, isCoolant) {
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 8;
    ctx.beginPath();
    if (orientation === 0) {
      ctx.moveTo(cx, cy - size / 2);
      ctx.lineTo(cx, cy + size / 2);
    } else {
      ctx.moveTo(cx - size / 2, cy);
      ctx.lineTo(cx + size / 2, cy);
    }
    ctx.stroke();

    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.stroke();
  }

  drawElbowConduit(ctx, cx, cy, size, orientation, color, isPowered, isCoolant) {
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 8;
    ctx.beginPath();
    if (orientation === 0) {
      ctx.moveTo(cx, cy - size / 2);
      ctx.quadraticCurveTo(cx, cy, cx + size / 2, cy);
    } else if (orientation === 1) {
      ctx.moveTo(cx + size / 2, cy);
      ctx.quadraticCurveTo(cx, cy, cx, cy + size / 2);
    } else if (orientation === 2) {
      ctx.moveTo(cx, cy + size / 2);
      ctx.quadraticCurveTo(cx, cy, cx - size / 2, cy);
    } else {
      ctx.moveTo(cx - size / 2, cy);
      ctx.quadraticCurveTo(cx, cy, cx, cy - size / 2);
    }
    ctx.stroke();

    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.stroke();
  }

  drawTSplitConduit(ctx, cx, cy, size, orientation, color, isPowered, isCoolant) {
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 8;
    ctx.beginPath();
    if (orientation === 0) {
      ctx.moveTo(cx, cy - size / 2);
      ctx.lineTo(cx, cy + size / 2);
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + size / 2, cy);
    } else if (orientation === 1) {
      ctx.moveTo(cx - size / 2, cy);
      ctx.lineTo(cx + size / 2, cy);
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx, cy + size / 2);
    } else if (orientation === 2) {
      ctx.moveTo(cx, cy - size / 2);
      ctx.lineTo(cx, cy + size / 2);
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx - size / 2, cy);
    } else {
      ctx.moveTo(cx - size / 2, cy);
      ctx.lineTo(cx + size / 2, cy);
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx, cy - size / 2);
    }
    ctx.stroke();

    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.stroke();
  }

  drawCrossBridge(ctx, cx, cy, size, color, isPowered, isCoolant) {
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(cx, cy - size / 2);
    ctx.lineTo(cx, cy + size / 2);
    ctx.moveTo(cx - size / 2, cy);
    ctx.lineTo(cx + size / 2, cy);
    ctx.stroke();

    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.stroke();
  }

  drawCapacitor(ctx, cx, cy, size, tile, color) {
    const cap = this.getTileCapacitorState(tile);
    ctx.strokeStyle = cap.discharging ? '#eab308' : color;
    ctx.lineWidth = 2;
    ctx.strokeRect(cx - 15, cy - 15, 30, 30);

    const chargePct = Math.min(1, (cap.charge || 0) / (tile.maxCharge || 20));
    ctx.fillStyle = cap.discharging ? '#facc15' : '#3b82f6';
    ctx.fillRect(cx - 13, cy + 13 - (26 * chargePct), 26, 26 * chargePct);

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 8px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('CAP', cx, cy - 4);
    ctx.fillText(cap.discharging ? 'SURGE' : `${Math.round(cap.charge || 0)}`, cx, cy + 6);
  }

  /**
   * Draws animated shortest-path flow dots for both Power (Red #ef4444) and Coolant (Emerald #22c55e).
   * Shared conduit segments apply opposite lateral offsets (+3.5px / -3.5px) and staggered phase (0 / 14px).
   * Uses pre-rendered glowing dot sprites via drawImage when available (zero per-frame shadowBlur),
   * and deduplicates shared trunk segments per carrier.
   */
  drawCirculationDots(ctx, powerPolylines, coolantPolylines, sharedSegments, segmentNormals, animTime, precomputedSegments = null) {
    const segsByCarrier = precomputedSegments || buildCarrierDotSegments(
      powerPolylines,
      coolantPolylines,
      sharedSegments,
      segmentNormals
    );

    const drawCarrierDots = (segments, carrierType, color) => {
      if (!segments || segments.length === 0) return;

      const dotSpeed = DOT_SPEED;
      const dotSpacing = DOT_SPACING;
      const phaseShift = (carrierType === 'coolant') ? (0.5 * dotSpacing) : 0;
      const flowOffset = (((animTime || 0) * dotSpeed + phaseShift) % dotSpacing + dotSpacing) % dotSpacing;
      const sprite = (typeof ctx.drawImage === 'function') ? this._getDotSprite(carrierType, color) : null;

      if (sprite) {
        const spriteCanvas = sprite.canvas;
        const half = sprite.half;
        for (let i = 0; i < segments.length; i++) {
          const seg = segments[i];
          let localDist = ((flowOffset - seg.startDist) % dotSpacing + dotSpacing) % dotSpacing;
          for (; localDist < seg.len; localDist += dotSpacing) {
            const frac = localDist * seg.invLen;
            const dotX = seg.ax + frac * seg.dx + seg.offsetX;
            const dotY = seg.ay + frac * seg.dy + seg.offsetY;
            ctx.drawImage(spriteCanvas, dotX - half, dotY - half);
          }
        }
      } else {
        ctx.fillStyle = color;
        ctx.shadowBlur = 0;
        for (let i = 0; i < segments.length; i++) {
          const seg = segments[i];
          let localDist = ((flowOffset - seg.startDist) % dotSpacing + dotSpacing) % dotSpacing;
          for (; localDist < seg.len; localDist += dotSpacing) {
            const frac = localDist * seg.invLen;
            const dotX = seg.ax + frac * seg.dx + seg.offsetX;
            const dotY = seg.ay + frac * seg.dy + seg.offsetY;
            ctx.beginPath();
            ctx.arc(dotX, dotY, DOT_RADIUS, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
    };

    ctx.save();
    drawCarrierDots(segsByCarrier.power, 'power', '#ef4444');
    drawCarrierDots(segsByCarrier.coolant, 'coolant', '#22c55e');
    ctx.restore();
  }

  /**
   * Draws an active repair drone glyph moving across the 14x10 grid or external subsystem junctions.
   */
  drawDrone(ctx, drone) {
    const col = drone.currentPos?.col ?? drone.currentPos?.y ?? 0;
    const row = drone.currentPos?.row ?? drone.currentPos?.x ?? 0;

    const x = this.gridOffsetX + col * this.tileSize + this.tileSize / 2;
    const y = this.gridOffsetY + row * this.tileSize + this.tileSize / 2;

    ctx.save();
    ctx.translate(x, y);

    const isSelected = this.selectedDroneId === drone.id;
    ctx.fillStyle = isSelected ? '#f59e0b' : (drone.stalled ? '#ef4444' : '#06b6d4');
    ctx.beginPath();
    ctx.arc(0, 0, 10, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.arc(0, 0, 7, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 9px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${drone.id}`, 0, 0);

    ctx.restore();
  }
}
