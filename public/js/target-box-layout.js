/**
 * BROADSIDE HYPERION - Target option box layout (pure, no DOM, no three import).
 *
 * Pinned gunnery target boxes live in vertical columns anchored to the left or right edge of
 * the viewport. Column 0 touches the edge; column k sits k * (boxWidth + gap) toward the centre.
 * `boxes` are plain records `{ key, side: 'left'|'right', column, top, height }`.
 */

export const TARGET_BOX_GAP = 8;
export const TARGET_BOX_MARGIN = 12;
export const TARGET_BOX_CENTER_CLEARANCE = 40;

const EPS = 1e-6;
const MAX_COLUMNS = 8;

/**
 * Builds the layout configuration.
 *
 * @param {{ width?: number, height?: number, boxWidth?: number, obstacles?: Array<{left:number,top:number,width:number,height:number}>, rightAnchorX?: number }} [opts]
 * @returns {{ width: number, height: number, boxWidth: number, obstacles: Array<object>, rightAnchorX: number, gap: number, margin: number }}
 */
export function buildTargetBoxLayoutConfig({ width = 1280, height = 720, boxWidth, obstacles = [], rightAnchorX } = {}) {
  const w = Math.max(1, Number.isFinite(width) ? width : 1280);
  const h = Math.max(1, Number.isFinite(height) ? height : 720);
  const bw = Number.isFinite(boxWidth) && boxWidth > 0 ? boxWidth : (w <= 1100 ? 212 : 228);
  const deckWidth = w <= 1100 ? 210 : 236;
  const anchor = Number.isFinite(rightAnchorX) ? rightAnchorX : w - 16 - deckWidth - TARGET_BOX_GAP;
  return {
    width: w,
    height: h,
    boxWidth: bw,
    obstacles: Array.isArray(obstacles) ? obstacles.filter((o) => o && o.width > 0 && o.height > 0) : [],
    rightAnchorX: anchor,
    gap: TARGET_BOX_GAP,
    margin: TARGET_BOX_MARGIN,
  };
}

/**
 * Left pixel of a column.
 */
export function getTargetBoxColumnX(side, column, cfg) {
  const step = cfg.boxWidth + cfg.gap;
  if (side === 'right') return cfg.rightAnchorX - cfg.boxWidth - column * step;
  return cfg.margin + column * step;
}

/**
 * A column is allowed while it stays clear of the screen centre.
 */
export function isTargetBoxColumnAllowed(side, column, cfg) {
  const x = getTargetBoxColumnX(side, column, cfg);
  if (side === 'right') {
    return x >= cfg.width / 2 + TARGET_BOX_CENTER_CLEARANCE && x >= 0;
  }
  return x + cfg.boxWidth <= cfg.width / 2 - TARGET_BOX_CENTER_CLEARANCE;
}

function subtractInterval(intervals, lo, hi) {
  const out = [];
  for (const [a, b] of intervals) {
    if (hi <= a + EPS || lo >= b - EPS) {
      out.push([a, b]);
      continue;
    }
    if (lo > a + EPS) out.push([a, lo]);
    if (hi < b - EPS) out.push([hi, b]);
  }
  return out;
}

/**
 * Free vertical intervals of a column after removing the HUD obstacles (no boxes considered).
 *
 * @returns {Array<[number, number]>}
 */
export function getTargetBoxColumnFreeIntervals(side, column, cfg) {
  const x = getTargetBoxColumnX(side, column, cfg);
  const x2 = x + cfg.boxWidth;
  let intervals = [[cfg.margin, cfg.height - cfg.margin]];
  for (const o of cfg.obstacles) {
    const oL = o.left - cfg.gap;
    const oR = o.left + o.width + cfg.gap;
    if (oL < x2 - EPS && oR > x + EPS) {
      intervals = subtractInterval(intervals, o.top - cfg.gap, o.top + o.height + cfg.gap);
    }
  }
  return intervals.filter(([a, b]) => b - a > EPS);
}

function columnIntervalsWithBoxes(side, column, boxes, cfg, ignoreKey) {
  let intervals = getTargetBoxColumnFreeIntervals(side, column, cfg);
  for (const b of boxes) {
    if (b.key === ignoreKey || b.side !== side || b.column !== column) continue;
    intervals = subtractInterval(intervals, b.top - cfg.gap, b.top + b.height + cfg.gap);
  }
  return intervals;
}

/**
 * First fit (topmost gap) for a box of `height` in a column, or null.
 */
export function findTargetBoxSlot(side, column, height, boxes, cfg, ignoreKey) {
  const intervals = columnIntervalsWithBoxes(side, column, boxes || [], cfg, ignoreKey);
  for (const [a, b] of intervals) {
    if (b - a + EPS >= height) return a;
  }
  return null;
}

function remainingFree(side, column, boxes, cfg) {
  return columnIntervalsWithBoxes(side, column, boxes, cfg, undefined).reduce((s, [a, b]) => s + (b - a), 0);
}

function lowestFit(side, height, boxes, cfg) {
  for (let c = 0; c < MAX_COLUMNS; c++) {
    if (!isTargetBoxColumnAllowed(side, c, cfg)) break;
    const top = findTargetBoxSlot(side, c, height, boxes, cfg);
    if (top != null) return { column: c, top, free: remainingFree(side, c, boxes, cfg) };
  }
  return null;
}

function onScreenColumn(side, column, cfg) {
  const x = getTargetBoxColumnX(side, column, cfg);
  return x >= 0 && x + cfg.boxWidth <= cfg.width;
}

/**
 * Chooses side, column and top for a new box.
 *
 * @returns {{ side: 'left'|'right', column: number, top: number, left: number }}
 */
export function placeTargetBox(boxes, height, cfg, preferredSide = 'right') {
  const list = boxes || [];
  const pref = preferredSide === 'left' ? 'left' : 'right';
  const other = pref === 'left' ? 'right' : 'left';
  const cand = { left: lowestFit('left', height, list, cfg), right: lowestFit('right', height, list, cfg) };

  const make = (side, c) => ({ side, column: c.column, top: c.top, left: getTargetBoxColumnX(side, c.column, cfg) });

  if (cand.left && cand.right) {
    if (cand.left.column !== cand.right.column) {
      return make(cand.left.column < cand.right.column ? 'left' : 'right', cand.left.column < cand.right.column ? cand.left : cand.right);
    }
    if (Math.abs(cand.left.free - cand.right.free) > 1) {
      return cand.left.free > cand.right.free ? make('left', cand.left) : make('right', cand.right);
    }
    return make(pref, cand[pref]);
  }
  if (cand.left) return make('left', cand.left);
  if (cand.right) return make('right', cand.right);

  // Overflow: neither side has an allowed column with room.
  const count = (s) => list.filter((b) => b.side === s).length;
  let side = pref;
  if (count(other) < count(pref)) side = other;
  const highest = list.filter((b) => b.side === side).reduce((m, b) => Math.max(m, b.column), -1);
  const column = highest + 1;
  if (onScreenColumn(side, column, cfg)) {
    const top = findTargetBoxSlot(side, column, height, list, cfg);
    const clamped = Math.max(cfg.margin, Math.min(Math.max(cfg.margin, cfg.height - cfg.margin - height), top ?? cfg.margin));
    return { side, column, top: clamped, left: getTargetBoxColumnX(side, column, cfg) };
  }
  return { side: pref, column: 0, top: cfg.margin, left: getTargetBoxColumnX(pref, 0, cfg) };
}

function firstFit(side, height, placed, cfg, maxColumn, requireAllowed) {
  for (let c = 0; c <= maxColumn; c++) {
    if (requireAllowed && !isTargetBoxColumnAllowed(side, c, cfg)) continue;
    const top = findTargetBoxSlot(side, c, height, placed, cfg);
    if (top != null) return { column: c, top };
  }
  return null;
}

function byColumnThenTop(a, b) {
  return a.column - b.column || a.top - b.top;
}

function diffMoves(original, finalById, cfg) {
  const moves = [];
  for (const b of original) {
    const f = finalById.get(b.key);
    if (!f) continue;
    const left = getTargetBoxColumnX(f.side, f.column, cfg);
    // `left` is optional on records; when present a changed column x (e.g. after a resize) counts as a move.
    const leftChanged = Number.isFinite(b.left) && Math.abs(b.left - left) > EPS;
    if (f.side !== b.side || f.column !== b.column || Math.abs(f.top - b.top) > EPS || leftChanged) {
      moves.push({ key: b.key, side: f.side, column: f.column, top: f.top, left });
    }
  }
  return moves;
}

/**
 * Plans moves that reduce the number of used columns on each side (never crossing sides).
 * Returns only boxes whose position changes; empty when nothing reduces columns.
 */
export function planTargetBoxRearrangement(boxes, cfg) {
  const list = boxes || [];
  const finalById = new Map();
  for (const side of ['left', 'right']) {
    let work = list.filter((b) => b.side === side).map((b) => ({ ...b }));
    let guard = 0;
    while (work.length && guard++ < MAX_COLUMNS * 2) {
      const used = work.reduce((m, b) => Math.max(m, b.column), -1) + 1;
      if (used <= 1) break;
      const maxCol = used - 2;

      // (1) Minimal move: highest column into gaps of lower columns, others fixed.
      const top = work.filter((b) => b.column === used - 1).sort(byColumnThenTop);
      const fixed = work.filter((b) => b.column !== used - 1);
      const placed = fixed.map((b) => ({ ...b }));
      let ok = true;
      for (const b of top) {
        const fit = firstFit(side, b.height, placed, cfg, maxCol, false);
        if (!fit) { ok = false; break; }
        const nb = { ...b, column: fit.column, top: fit.top };
        placed.push(nb);
      }
      if (ok) {
        work = placed;
        continue;
      }

      // (2) Full repack of the side; accept only if it frees the highest column.
      const ordered = [...work].sort(byColumnThenTop);
      const repacked = [];
      ok = true;
      for (const b of ordered) {
        const fit = firstFit(side, b.height, repacked, cfg, maxCol, false);
        if (!fit) { ok = false; break; }
        repacked.push({ ...b, column: fit.column, top: fit.top });
      }
      if (!ok) break;
      work = repacked;
    }
    for (const b of work) finalById.set(b.key, b);
  }
  return diffMoves(list, finalById, cfg);
}

/**
 * Fully repacks one side (first fit from column 0, ordered by column then top). Used on resize.
 * Boxes that cannot be placed keep their current position.
 */
export function repackTargetBoxSide(boxes, side, cfg) {
  const list = boxes || [];
  const sideBoxes = list.filter((b) => b.side === side).sort(byColumnThenTop);
  const placed = [];
  const finalById = new Map();
  for (const b of sideBoxes) {
    let fit = firstFit(side, b.height, placed, cfg, MAX_COLUMNS - 1, true);
    if (!fit) {
      for (let c = 0; c < MAX_COLUMNS && !fit; c++) {
        if (!onScreenColumn(side, c, cfg)) continue;
        const top = findTargetBoxSlot(side, c, b.height, placed, cfg);
        if (top != null) fit = { column: c, top };
      }
    }
    const nb = fit ? { ...b, column: fit.column, top: fit.top } : { ...b };
    placed.push(nb);
    finalById.set(b.key, nb);
  }
  return diffMoves(sideBoxes, finalById, cfg);
}

/**
 * Places a new box on a FIXED side (no side switching). Used when boxes are grouped by team.
 * Falls back to the first free slot of column 0 (or its region top) when every allowed column is full.
 *
 * @returns {{ side: 'left'|'right', column: number, top: number, left: number }}
 */
export function placeTargetBoxOnSide(boxes, height, cfg, side) {
  const s = side === 'left' ? 'left' : 'right';
  const fit = lowestFit(s, height, boxes || [], cfg);
  if (fit) return { side: s, column: fit.column, top: fit.top, left: getTargetBoxColumnX(s, fit.column, cfg) };
  const free = getTargetBoxColumnFreeIntervals(s, 0, cfg);
  const top = free.length ? free[0][0] : cfg.margin;
  return { side: s, column: 0, top, left: getTargetBoxColumnX(s, 0, cfg) };
}
