import { describe, it, expect } from 'vitest';
import {
  TARGET_BOX_GAP,
  TARGET_BOX_MARGIN,
  TARGET_BOX_CENTER_CLEARANCE,
  buildTargetBoxLayoutConfig,
  getTargetBoxColumnX,
  isTargetBoxColumnAllowed,
  getTargetBoxColumnFreeIntervals,
  findTargetBoxSlot,
  placeTargetBox,
  planTargetBoxRearrangement,
  repackTargetBoxSide,
} from '../../public/js/target-box-layout.js';

const TAC = { left: 16, top: 16, width: 250, height: 84 };
const CAM = { left: 16, top: 720 - 16 - 230, width: 176, height: 230 };
const DECK = { left: 1028, top: 16, width: 236, height: 600 };

function makeCfg(overrides = {}) {
  return buildTargetBoxLayoutConfig({
    width: 1280,
    height: 720,
    boxWidth: 228,
    obstacles: [TAC, CAM, DECK],
    rightAnchorX: DECK.left - TARGET_BOX_GAP,
    ...overrides,
  });
}

const box = (key, side, column, top, height) => ({ key, side, column, top, height });

function rectOf(side, column, top, height, cfg) {
  const left = getTargetBoxColumnX(side, column, cfg);
  return { left, top, width: cfg.boxWidth, height };
}

function overlaps(a, b) {
  return a.left < b.left + b.width && a.left + a.width > b.left && a.top < b.top + b.height && a.top + a.height > b.top;
}

describe('target-box-layout constants and columns', () => {
  it('exports the documented constants', () => {
    expect(TARGET_BOX_GAP).toBe(8);
    expect(TARGET_BOX_MARGIN).toBe(12);
    expect(TARGET_BOX_CENTER_CLEARANCE).toBe(40);
  });

  it('computes column x per side and the centre-clearance rule', () => {
    const cfg = makeCfg();
    expect(getTargetBoxColumnX('left', 0, cfg)).toBe(12);
    expect(getTargetBoxColumnX('left', 1, cfg)).toBe(12 + 228 + 8);
    expect(getTargetBoxColumnX('right', 0, cfg)).toBe(1020 - 228);
    expect(getTargetBoxColumnX('right', 1, cfg)).toBe(1020 - 228 - 236);
    expect(isTargetBoxColumnAllowed('left', 1, cfg)).toBe(true);
    expect(isTargetBoxColumnAllowed('left', 2, cfg)).toBe(false);
    expect(isTargetBoxColumnAllowed('right', 0, cfg)).toBe(true);
    expect(isTargetBoxColumnAllowed('right', 1, cfg)).toBe(false);
  });

  it('cuts HUD obstacles out of a column free interval', () => {
    const cfg = makeCfg();
    const left0 = getTargetBoxColumnFreeIntervals('left', 0, cfg);
    expect(left0).toEqual([[16 + 84 + 8, CAM.top - 8]]);
    const right0 = getTargetBoxColumnFreeIntervals('right', 0, cfg);
    expect(right0).toEqual([[12, 708]]);
  });
});

describe('placeTargetBox', () => {
  it('L1: first boxes go to the roomier side, on screen, clear of obstacles, each other and the centre', () => {
    const cfg = makeCfg();
    const boxes = [];
    const rects = [];
    for (let i = 0; i < 2; i++) {
      const p = placeTargetBox(boxes, 150, cfg, 'left');
      expect(p.side).toBe('right');
      const r = { left: p.left, top: p.top, width: cfg.boxWidth, height: 150 };
      expect(r.left).toBeGreaterThanOrEqual(0);
      expect(r.left + r.width).toBeLessThanOrEqual(1280);
      expect(r.top).toBeGreaterThanOrEqual(12);
      expect(r.top + r.height).toBeLessThanOrEqual(720 - 12);
      expect(r.left).toBeGreaterThanOrEqual(640 + TARGET_BOX_CENTER_CLEARANCE);
      for (const o of [TAC, CAM, DECK]) expect(overlaps(r, o)).toBe(false);
      for (const q of rects) expect(overlaps(r, q)).toBe(false);
      rects.push(r);
      boxes.push(box(`b${i}`, p.side, p.column, p.top, 150));
    }
  });

  it('L2: a side tie is resolved by the preferred side', () => {
    const cfg = buildTargetBoxLayoutConfig({ width: 1280, height: 720, boxWidth: 228, obstacles: [], rightAnchorX: 1268 });
    expect(placeTargetBox([], 150, cfg, 'left').side).toBe('left');
    expect(placeTargetBox([], 150, cfg, 'right').side).toBe('right');
  });

  it('L3: a full column 0 sends the next box to the other side column 0 before any column 1', () => {
    const cfg = makeCfg();
    const boxes = [box('r1', 'right', 0, 12, 340), box('r2', 'right', 0, 360, 340)];
    const p = placeTargetBox(boxes, 150, cfg, 'right');
    expect(p.side).toBe('left');
    expect(p.column).toBe(0);
    expect(p.top).toBe(108);
  });

  it('L4: a new box of equal or smaller height takes the gap left by a removed box', () => {
    const cfg = makeCfg();
    const boxes = [
      box('l', 'left', 0, 108, 358),
      box('a', 'right', 0, 12, 150),
      box('c', 'right', 0, 328, 150),
    ];
    const p = placeTargetBox(boxes, 140, cfg, 'right');
    expect(p.side).toBe('right');
    expect(p.column).toBe(0);
    expect(p.top).toBe(170);
    expect(findTargetBoxSlot('right', 0, 150, boxes, cfg)).toBe(170);
  });

  it('L8: overflow places the box on screen when both sides are full', () => {
    const cfg = makeCfg();
    const boxes = [
      box('r1', 'right', 0, 12, 340),
      box('r2', 'right', 0, 360, 340),
      box('l1', 'left', 0, 108, 350),
      box('l2', 'left', 1, 108, 590),
    ];
    const p = placeTargetBox(boxes, 150, cfg, 'left');
    expect(p.side).toBe('left');
    expect(p.column).toBe(2);
    expect(p.left).toBeGreaterThanOrEqual(0);
    expect(p.left + cfg.boxWidth).toBeLessThanOrEqual(1280);
    expect(p.top).toBeGreaterThanOrEqual(12);
    expect(p.top + 150).toBeLessThanOrEqual(708);
  });
});

describe('planTargetBoxRearrangement', () => {
  it('L5: removing the only column-0 box moves the column-1 box down to column 0 and nothing else', () => {
    const cfg = makeCfg();
    const boxes = [box('B', 'left', 1, 108, 150), box('R', 'right', 0, 12, 150)];
    const plan = planTargetBoxRearrangement(boxes, cfg);
    expect(plan).toEqual([{ key: 'B', side: 'left', column: 0, top: 108, left: 12 }]);
  });

  it('L6: no column reduction gives an empty plan (gaps stay)', () => {
    const cfg = makeCfg();
    const boxes = [box('B', 'right', 0, 170, 150)];
    expect(planTargetBoxRearrangement(boxes, cfg)).toEqual([]);
    expect(planTargetBoxRearrangement([], cfg)).toEqual([]);
  });

  it('L7: only a full repack frees the highest column', () => {
    const cfg = makeCfg();
    // Right column 0 has two 200 px boxes with fragmented gaps; column 1 box needs 250 px.
    const noObs = buildTargetBoxLayoutConfig({ width: 1280, height: 720, boxWidth: 228, obstacles: [], rightAnchorX: 1020 });
    const boxes = [
      box('A', 'left', 0, 12, 200),
      box('B', 'left', 0, 400, 200),
      box('C', 'left', 1, 12, 250),
    ];
    const plan = planTargetBoxRearrangement(boxes, noObs);
    const byKey = Object.fromEntries(plan.map((m) => [m.key, m]));
    expect(byKey.C.column).toBe(0);
    expect(byKey.B.column).toBe(0);
    expect(byKey.B.top).toBe(220);
    expect(byKey.C.top).toBe(428);
    expect(byKey.A).toBeUndefined();
    expect(plan.every((m) => m.side === 'left')).toBe(true);
    void cfg;
  });

  it('L7: when neither minimal move nor repack reduces columns the plan is empty', () => {
    const noObs = buildTargetBoxLayoutConfig({ width: 1280, height: 720, boxWidth: 228, obstacles: [], rightAnchorX: 1020 });
    const boxes = [
      box('A', 'left', 0, 12, 340),
      box('B', 'left', 0, 360, 340),
      box('C', 'left', 1, 12, 150),
    ];
    expect(planTargetBoxRearrangement(boxes, noObs)).toEqual([]);
  });

  it('L8: never moves a box across sides', () => {
    const cfg = makeCfg();
    const boxes = [
      box('L1', 'left', 1, 108, 150),
      box('L2', 'left', 1, 270, 150),
      box('R1', 'right', 0, 12, 150),
    ];
    const plan = planTargetBoxRearrangement(boxes, cfg);
    expect(plan.length).toBeGreaterThan(0);
    for (const m of plan) {
      const orig = boxes.find((b) => b.key === m.key);
      expect(m.side).toBe(orig.side);
    }
    for (const m of plan) expect(m.key.startsWith('L')).toBe(true);
  });
});

describe('repackTargetBoxSide', () => {
  it('repacks one side from column 0 and leaves the other side alone', () => {
    const cfg = makeCfg();
    const boxes = [box('A', 'left', 1, 108, 150), box('R', 'right', 0, 300, 150)];
    const moves = repackTargetBoxSide(boxes, 'left', cfg);
    expect(moves).toEqual([{ key: 'A', side: 'left', column: 0, top: 108, left: 12 }]);
  });
});
