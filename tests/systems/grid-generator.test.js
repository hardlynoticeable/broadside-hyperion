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
  getTilePorts,
  parseLayoutCell,
} from '../../src/systems/grid-10x10.js';
import {
  buildRoutingModel,
  computeDefaultLayoutScore,
  evaluateGridRouting,
  scoreRoutingModel,
} from '../../src/systems/grid-routing.js';

const HULLS = ['corvette', 'frigate', 'dreadnought', 'battlestar'];
const SEEDS = Array.from({ length: 100 }, (_, i) => i + 1);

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

  it('gives EXACTLY 1 power + 1 coolant side everywhere, cooled reactors, fixed cells intact', () => {
    let carvedSum = 0;
    let diffSum = 0;
    let n = 0;
    let verifyFallbacks = 0;
    const problems = [];
    const t0 = performance.now();
    for (const hull of HULLS) {
      const cfg = getGridConfigForHull(hull);
      for (const seed of SEEDS) {
        const res = generateRandomGridLayoutDetailed(hull, seed);
        const { layout, carved, protectedCells } = res;
        if (res.failed) problems.push(`${hull}#${seed} generation failed`);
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
            if (pm.powerSides[sys.key] !== 1) problems.push(`${hull}#${seed} ${sys.key} power ${pm.powerSides[sys.key]}`);
            if (pm.coolantSides[sys.key] !== 1) problems.push(`${hull}#${seed} ${sys.key} coolant ${pm.coolantSides[sys.key]}`);
          }
        }
        if (!verifyGridLayout(hull, layout, { exactSides: true })) verifyFallbacks++;
      }
    }
    expect(problems).toEqual([]);
    expect(verifyFallbacks).toBe(0);
    // live (carved) cells are a minority; the layout differs from the stock one nearly everywhere
    expect(carvedSum / n).toBeLessThan(0.6);
    expect(carvedSum / n).toBeGreaterThan(0.15);
    expect(diffSum / n).toBeGreaterThan(0.5);
    // 4 hulls x 150 seeds, generate + 2 solves each: generous bound.
    expect((performance.now() - t0) / n).toBeLessThan(40);
  });

  it('uses straights only on stubs next to a source (and fixed cells), X only on live junction cells and junction upgrades', () => {
    let freeCells = 0;
    let strayStraights = 0;
    let latentX = 0;
    for (const hull of [...HULLS, 'nx01']) {
      const cfg = getGridConfigForHull(hull);
      for (const seed of SEEDS.slice(0, 60)) {
        const { layout, carved, protectedCells, stubs, latent, junctions } = generateRandomGridLayoutDetailed(hull, seed);
        for (let r = 0; r < cfg.rows; r++) {
          for (let c = 0; c < cfg.cols; c++) {
            const i = r * cfg.cols + c;
            if (protectedCells.has(i) || cfg.layout[r][c] === 'V') continue;
            freeCells++;
            const code = layout[r][c];
            if (code[0] === 'S' && !stubs.has(i)) strayStraights++;
            if (code === 'X' && !carved.has(i) && !junctions.has(i)) latentX++;
            if (latent.has(i) && !junctions.has(i)) expect(code === 'X' || code[0] === 'S').toBe(false);
          }
        }
      }
    }
    expect(latentX).toBe(0);
    // unavoidable live straights are rare (measured ~0.2% of free cells)
    expect(strayStraights / freeCells).toBeLessThan(0.01);
  });

  it('junction upgrades add only dead ports: side counts unchanged, no two added ports face each other', () => {
    const DIRS = [['N', -1, 0], ['E', 0, 1], ['S', 1, 0], ['W', 0, -1]];
    const OPP = { N: 'S', E: 'W', S: 'N', W: 'E' };
    const portsOf = (code) => {
      const p = parseLayoutCell(code);
      return p.type === 'cross_bridge' ? ['N', 'E', 'S', 'W'] : getTilePorts({ type: p.type, orientation: p.orientation, status: 'nominal' });
    };
    let seedsWithJunctions = 0;
    let total = 0;
    const problems = [];
    for (const hull of [...HULLS, 'nx01']) {
      const cfg = getGridConfigForHull(hull);
      for (const seed of SEEDS.slice(0, 40)) {
        const after = generateRandomGridLayoutDetailed(hull, seed);
        const before = generateRandomGridLayoutDetailed(hull, seed, { junctions: false });
        total++;
        if (after.junctions.size > 0) seedsWithJunctions++;
        expect(before.junctions.size).toBe(0);
        for (const mods of [{}, { engineer: 'capacitor_batteries' }]) {
          const a = new ConduitGrid10x10(hull, mods, { layout: after.layout }).solvePowerFlow();
          const b = new ConduitGrid10x10(hull, mods, { layout: before.layout }).solvePowerFlow();
          if (JSON.stringify(a.powerSides) !== JSON.stringify(b.powerSides)) problems.push(`${hull}#${seed} power sides changed`);
          if (JSON.stringify(a.coolantSides) !== JSON.stringify(b.coolantSides)) problems.push(`${hull}#${seed} coolant sides changed`);
          if (!a.reactorCooled) problems.push(`${hull}#${seed} not cooled`);
        }
        for (const i of after.junctions) {
          const r = (i / cfg.cols) | 0;
          const c = i % cfg.cols;
          const orig = portsOf(before.layout[r][c]);
          const now = portsOf(after.layout[r][c]);
          expect(now.length).toBeGreaterThan(orig.length);
          for (const [d, dr, dc] of DIRS) {
            if (orig.includes(d) || !now.includes(d)) continue; // only added ports
            const nr = r + dr;
            const nc = c + dc;
            if (nr < 0 || nr >= cfg.rows || nc < 0 || nc >= cfg.cols) continue;
            if (portsOf(after.layout[nr][nc]).includes(OPP[d])) problems.push(`${hull}#${seed} ${r},${c} added ${d} faces ${nr},${nc}`);
          }
          expect(after.stubs.has(i)).toBe(false);
          expect(after.dormant.has(i)).toBe(false);
          expect(after.carved.has(i) || after.secondaryRoutes.has(i)).toBe(true);
        }
      }
    }
    expect(problems).toEqual([]);
    expect(seedsWithJunctions / total).toBeGreaterThan(0.95);
  });

  it('stubs sit next to a source, latent/stub/carved sets are disjoint and dormant cells are non-live', () => {
    for (const hull of HULLS) {
      const cfg = getGridConfigForHull(hull);
      const sources = new Set([...cfg.reactorPositions, ...cfg.coolantPositions].map(p => p.row * cfg.cols + p.col));
      const { stubs, latent, carved, dormant } = generateRandomGridLayoutDetailed(hull, 5);
      expect(stubs.size).toBeGreaterThan(0);
      for (const i of stubs) {
        const r = (i / cfg.cols) | 0;
        const c = i % cfg.cols;
        const adj = [[r - 1, c], [r + 1, c], [r, c - 1], [r, c + 1]].some(([rr, cc]) => sources.has(rr * cfg.cols + cc));
        expect(adj).toBe(true);
        expect(latent.has(i)).toBe(false);
      }
      for (const i of latent) expect(carved.has(i)).toBe(false);
      for (const i of dormant) expect(carved.has(i) && !stubs.has(i)).toBe(false);
    }
  });

  it('most systems have a single-rotation second route (latent networks are coherent)', () => {
    const MASKS = [[5, 10], [3, 6, 12, 9], [7, 14, 13, 11]];
    let systems = 0;
    let raisable = 0;
    for (const hull of HULLS) {
      for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
        const { layout } = generateRandomGridLayoutDetailed(hull, seed);
        const grid = new ConduitGrid10x10(hull, {}, { layout });
        const model = buildRoutingModel(grid);
        const nodes = model.topo.subsystemNodes;
        const active = nodes.map((k, i) => (grid.disabledSystems.has(k) ? -1 : i)).filter(i => i >= 0);
        const hit = new Set();
        for (const i of model.candidates) {
          const m0 = model.ports[i];
          const alts = MASKS.find(list => list.includes(m0));
          if (!alts) continue;
          for (const m of alts) {
            if (m === m0) continue;
            model.ports[i] = m;
            const sc = scoreRoutingModel(model);
            for (const k of active) if (sc.powerSides[k] >= 2 || sc.coolantSides[k] >= 2) hit.add(k);
          }
          model.ports[i] = m0;
        }
        systems += active.length;
        raisable += hit.size;
      }
    }
    // measured ~90% (14x10 hulls) to ~99% (dual hulls) with junction upgrades; stock layouts give ~5%
    expect(raisable / systems).toBeGreaterThan(0.8);
  });

  it('every dormant tile has a rotation that gives some system a second side', () => {
    let total = 0;
    let useful = 0;
    for (const hull of HULLS) {
      const cfg = getGridConfigForHull(hull);
      for (const seed of [1, 2, 3, 4, 5]) {
        const { layout, dormant } = generateRandomGridLayoutDetailed(hull, seed);
        for (const i of dormant) {
          total++;
          const row = (i / cfg.cols) | 0;
          const col = i % cfg.cols;
          let found = false;
          for (const mods of [{}, { engineer: 'capacitor_batteries' }]) {
            const grid = new ConduitGrid10x10(hull, mods, { layout });
            const tile = grid.tiles[row][col];
            const n = tile.type === 'straight' ? 2 : 4;
            const o0 = tile.orientation;
            for (let o = 0; o < n && !found; o++) {
              if (o === o0) continue;
              tile.orientation = o;
              const pm = grid.solvePowerFlow();
              for (const sys of grid.externalSystems) {
                if (grid.disabledSystems.has(sys.key)) continue;
                if (pm.powerSides[sys.key] >= 2 || pm.coolantSides[sys.key] >= 2) found = true;
              }
            }
            if (found) break;
          }
          if (found) useful++;
        }
      }
    }
    expect(total).toBeGreaterThan(10);
    expect(useful / total).toBeGreaterThanOrEqual(0.9);
  });

  it('generation alone is fast', () => {
    for (const hull of HULLS) generateRandomGridLayout(hull, 'warm');
    const t0 = performance.now();
    for (let i = 0; i < 50; i++) generateRandomGridLayout('dreadnought', i);
    expect((performance.now() - t0) / 50).toBeLessThan(15);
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
      expect(verifyGridLayout(hull, layout, { exactSides: true })).toBe(true);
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
