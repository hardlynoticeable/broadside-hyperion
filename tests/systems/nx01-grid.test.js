import { describe, it, expect } from 'vitest';
import {
  ConduitGrid10x10,
  getDisabledSystemsForHull,
  HULL_REACTOR_CAPS,
} from '../../src/systems/grid-10x10.js';
import { createMatchGridLayout, verifyGridLayout } from '../../src/systems/grid-generator.js';
import { evaluateGridRouting } from '../../src/systems/grid-routing.js';

const DISABLED = ['weapons_flak', 'weapons_railgun', 'shields_fore', 'shields_aft', 'shields_port', 'shields_starboard'];
const ACTIVE = ['weapons_laser', 'weapons_torpedo', 'hyperspace', 'rcs_thrusters', 'main_drive'];

describe('NX-01 14x10 Engineering grid', () => {
  it('disables flak, railgun and all shield systems', () => {
    expect([...getDisabledSystemsForHull('nx01')].sort()).toEqual([...DISABLED].sort());
    const grid = new ConduitGrid10x10('nx01');
    expect(grid.rows).toBe(10);
    expect(grid.cols).toBe(14);
    expect(grid.isDualGrid).toBeFalsy();
    for (const k of DISABLED) expect(grid.disabledSystems.has(k)).toBe(true);
    for (const k of ACTIVE) expect(grid.disabledSystems.has(k)).toBe(false);
    expect(HULL_REACTOR_CAPS.nx01).toBe(8.8);
  });

  it('default layout powers and cools the 5 active systems and gives 0 to disabled ones', () => {
    const grid = new ConduitGrid10x10('nx01');
    const pm = grid.solvePowerFlow(8.8, 0);
    for (const k of ACTIVE) {
      expect(pm.powerSides[k]).toBeGreaterThanOrEqual(1);
      expect(pm.coolantSides[k]).toBeGreaterThanOrEqual(1);
      expect(pm[k]).toBeGreaterThan(0);
    }
    for (const k of DISABLED) expect(pm[k] ?? 0).toBe(0);
    expect(pm.reactorCooled).toBe(true);
    // The pool is shared by 5 systems, so none is starved.
    for (const k of ACTIVE) expect(pm[k]).toBeGreaterThanOrEqual(0.7);
  });

  it('30 random per-match layouts verify and keep the 5 active systems connected', () => {
    for (let i = 1; i <= 30; i++) {
      const layout = createMatchGridLayout('nx01', `nx01-seed-${i}`);
      expect(verifyGridLayout('nx01', layout)).toBe(true);
      const grid = new ConduitGrid10x10('nx01', {}, { layout });
      const pm = grid.solvePowerFlow(8.8, 0);
      expect(pm.reactorCooled).toBe(true);
      for (const k of ACTIVE) {
        expect(pm.powerSides[k]).toBeGreaterThanOrEqual(1);
        expect(pm.coolantSides[k]).toBeGreaterThanOrEqual(1);
      }
      for (const k of DISABLED) expect(pm[k] ?? 0).toBe(0);
    }
  });

  it('routing evaluator ignores disabled systems and does not share a topology cache with the frigate', () => {
    const nx = new ConduitGrid10x10('nx01');
    const fr = new ConduitGrid10x10('frigate');
    const sNx = evaluateGridRouting(nx).score;
    const sFr = evaluateGridRouting(fr).score;
    expect(sNx).toBeLessThan(sFr);
    const pm = nx.solvePowerFlow(8.8, 0);
    // Same-dimension frigate evaluated afterwards still sees all 11 systems.
    expect(Object.keys(fr.solvePowerFlow(8.8, 0).powerSides)).toContain('shields_fore');
    expect(pm.powerSides.shields_fore ?? 0).toBe(0);
  });

  it('boosting a disabled system is ignored', () => {
    const grid = new ConduitGrid10x10('nx01');
    grid.toggleBoost?.('weapons_flak');
    const pm = grid.solvePowerFlow(8.8, 0);
    expect(pm.weapons_flak ?? 0).toBe(0);
  });
});
