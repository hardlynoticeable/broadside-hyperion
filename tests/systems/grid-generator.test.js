/**
 * Seeded random Engineering matrix generator (src/systems/grid-generator.js).
 */
import { describe, it, expect } from 'vitest';
import {
  generateRandomGridLayout,
  generateRandomGridLayoutDetailed,
  createMatchGridLayout,
  verifyGridLayout,
} from '../../src/systems/grid-generator.js';
import {
  ConduitGrid10x10,
  getGridConfigForHull,
  parseLayoutCell,
} from '../../src/systems/grid-10x10.js';
import {
  computeDefaultLayoutScore,
  evaluateGridRouting,
} from '../../src/systems/grid-routing.js';

const HULLS = ['corvette', 'frigate', 'dreadnought', 'battlestar'];
const SEEDS = Array.from({ length: 150 }, (_, i) => i + 1);

function flat(layout) {
  return layout.map(r => r.join(',')).join('|');
}

describe('generateRandomGridLayout', () => {
  it('is deterministic per (hull, seed) and differs across seeds', () => {
    for (const hull of HULLS) {
      expect(flat(generateRandomGridLayout(hull, 7))).toBe(flat(generateRandomGridLayout(hull, 7)));
      expect(flat(generateRandomGridLayout(hull, 7))).not.toBe(flat(generateRandomGridLayout(hull, 8)));
    }
  });

  it('guarantees 1 power + 1 coolant side everywhere and cooled reactors, with fixed cells intact', () => {
    let carvedSum = 0;
    let diffSum = 0;
    let n = 0;
    let verifyFallbacks = 0;
    const problems = [];
    const t0 = performance.now();
    for (const hull of HULLS) {
      const cfg = getGridConfigForHull(hull);
      for (const seed of SEEDS) {
        const { layout, carved, protectedCells } = generateRandomGridLayoutDetailed(hull, seed);
        if (layout.length !== cfg.rows || layout.some(row => row.length !== cfg.cols)) problems.push(`${hull}#${seed} dims`);
        let free = 0;
        let differing = 0;
        for (let r = 0; r < cfg.rows; r++) {
          for (let c = 0; c < cfg.cols; c++) {
            const code = layout[r][c];
            if (parseLayoutCell(code).type === 'empty') problems.push(`${hull}#${seed} empty ${r},${c}`);
            const i = r * cfg.cols + c;
            if (protectedCells.has(i) || cfg.layout[r][c] === 'V') {
              if (code !== cfg.layout[r][c]) problems.push(`${hull}#${seed} fixed cell ${r},${c} changed`);
            } else {
              free++;
              if (code !== cfg.layout[r][c]) differing++;
            }
          }
        }
        carvedSum += carved.size / free;
        diffSum += differing / free;
        n++;
        for (const mods of [{}, { engineer: 'capacitor_batteries' }]) {
          const grid = new ConduitGrid10x10(hull, mods, { layout });
          const pm = grid.solvePowerFlow();
          if (!pm.reactorCooled || pm.reactorCoolingStatus.some(s => !s.cooled)) problems.push(`${hull}#${seed} reactor not cooled`);
          for (const sys of grid.externalSystems) {
            if (grid.disabledSystems.has(sys.key)) continue;
            if (!(pm.powerSides[sys.key] >= 1)) problems.push(`${hull}#${seed} ${sys.key} power`);
            if (!(pm.coolantSides[sys.key] >= 1)) problems.push(`${hull}#${seed} ${sys.key} coolant`);
          }
        }
        if (!verifyGridLayout(hull, layout)) verifyFallbacks++;
      }
    }
    expect(problems).toEqual([]);
    expect(verifyFallbacks).toBe(0);
    expect(carvedSum / n).toBeLessThan(0.7);
    expect(diffSum / n).toBeGreaterThan(0.5);
    // 4 hulls x 150 seeds x 2 grids/verifications: generous bound, individual generation is a few ms.
    expect((performance.now() - t0) / n).toBeLessThan(40);
  });

  it('generation alone is fast', () => {
    for (const hull of HULLS) generateRandomGridLayout(hull, 'warm');
    const t0 = performance.now();
    for (let i = 0; i < 50; i++) generateRandomGridLayout('dreadnought', i);
    expect((performance.now() - t0) / 50).toBeLessThan(5);
  });

  it('scramble changes only carved cells and still parses', () => {
    for (const hull of HULLS) {
      const cfg = getGridConfigForHull(hull);
      const base = generateRandomGridLayoutDetailed(hull, 11);
      const scr = generateRandomGridLayoutDetailed(hull, 11, { scramble: 6 });
      let changed = 0;
      for (let r = 0; r < cfg.rows; r++) {
        for (let c = 0; c < cfg.cols; c++) {
          expect(parseLayoutCell(scr.layout[r][c]).type).not.toBe('empty');
          if (scr.layout[r][c] !== base.layout[r][c]) {
            changed++;
            expect(base.carved.has(r * cfg.cols + c)).toBe(true);
          }
        }
      }
      expect(changed).toBeGreaterThan(0);
      expect(changed).toBeLessThanOrEqual(6);
    }
  });

  it('createMatchGridLayout returns a verified layout', () => {
    for (const hull of HULLS) {
      const layout = createMatchGridLayout(hull, 'abc');
      expect(verifyGridLayout(hull, layout)).toBe(true);
      expect(flat(layout)).toBe(flat(generateRandomGridLayout(hull, 'abc')));
    }
  });
});

describe('routing topology cache is keyed by layout', () => {
  it('default-layout score matches a fresh grid of each layout', () => {
    for (const hull of ['frigate', 'dreadnought']) {
      for (const seed of [1, 2, 3]) {
        const layout = generateRandomGridLayout(hull, seed);
        const grid = new ConduitGrid10x10(hull, {}, { layout });
        expect(computeDefaultLayoutScore(grid)).toBe(evaluateGridRouting(grid).score);
      }
      const stock = new ConduitGrid10x10(hull);
      expect(computeDefaultLayoutScore(stock)).toBe(evaluateGridRouting(stock).score);
    }
  });
});
