import { describe, it, expect, vi } from 'vitest';
import { ConduitGrid10x10 } from '../../src/systems/grid-10x10.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TILE_FIELDS = ['powerFlow', 'coolantFlow', 'allocatedPower', 'empTimer', 'charge', 'discharging', 'dischargeTimer'];

function tileSnapshot(g) {
  const out = [];
  for (const row of g.tiles) for (const t of row) out.push(TILE_FIELDS.map((f) => t[f]));
  return out;
}

function expectTilesEqual(a, b) {
  expect(tileSnapshot(a)).toEqual(tileSnapshot(b));
}

function expectMapsEqual(a, b) {
  expect(a).toEqual(b);
  expect(a.reactorCoolantPaths).toEqual(b.reactorCoolantPaths);
  expect(a.reactorCoolingStatus).toEqual(b.reactorCoolingStatus);
}

function applyMutation(grid, kind, rng, pick) {
  const { r, c, v } = pick;
  const tile = grid.tiles[r][c];
  switch (kind) {
    case 0: grid.rotateTile(r, c); break;
    case 1: grid.damageTile(r, c); break;
    case 2: grid.repairTile(r, c); break;
    case 3: if (tile.type !== 'void') tile.empTimer = v < 0.5 ? 0 : 0.3 + v * 4; break;
    case 4: grid.applyIonStormSurge(rng); break;
    case 5: grid.toggleSystemBoost(grid.subsystemNodes[Math.floor(v * grid.subsystemNodes.length)]); break;
    case 6: {
      for (const row of grid.tiles) for (const t of row) if (t.type === 'capacitor') { grid.dischargeCapacitor(t.row, t.col); return; }
      break;
    }
    case 7: {
      const rt = grid.getTile(grid.reactorPos.row, grid.reactorPos.col);
      rt.coolantPort = v < 0.3 ? undefined : ['N', 'E', 'S', 'W'][Math.floor(v * 4) % 4];
      break;
    }
    case 8: {
      const key = grid.subsystemNodes[Math.floor(v * grid.subsystemNodes.length)];
      if (grid.disabledSystems.has(key)) grid.disabledSystems.delete(key);
      else grid.disabledSystems.add(key);
      break;
    }
    case 9: grid.applyEmpBlast(r, c, 0.5 + v * 3); break;
    default: break; // no mutation
  }
}

const LOADOUTS = [
  ['corvette', {}],
  ['frigate', {}],
  ['battlestar', {}],
  ['dreadnought', {}],
  ['frigate', { engineer: 'capacitor_batteries' }],
];

describe('ConduitGrid10x10 flow cache', () => {
  describe('T1 differential fuzz (cache on vs flowCacheEnabled = false)', () => {
    for (const [hull, modules] of LOADOUTS) {
      it(`${hull} ${JSON.stringify(modules)} matches uncached output`, () => {
        const a = new ConduitGrid10x10(hull, modules);
        const b = new ConduitGrid10x10(hull, modules);
        b.flowCacheEnabled = false;
        const rng = mulberry32(1234 + hull.length);
        const rngA = mulberry32(99);
        const rngB = mulberry32(99);
        const dts = [0, 1 / 60, 0.5, 3];
        for (let step = 0; step < 300; step++) {
          const kind = Math.floor(rng() * 14);
          const pick = {
            r: Math.floor(rng() * a.rows),
            c: Math.floor(rng() * a.cols),
            v: rng(),
          };
          const rngMut = kind === 4 ? [rngA, rngB] : [rng, rng];
          applyMutation(a, kind, rngMut[0], pick);
          applyMutation(b, kind, rngMut[1], pick);
          const dt = dts[Math.floor(rng() * dts.length)];
          const pool = rng() < 0.15 ? 4 + rng() * 6 : null;
          const ma = a.solvePowerFlow(pool, dt);
          const mb = b.solvePowerFlow(pool, dt);
          expectMapsEqual(ma, mb);
          expectTilesEqual(a, b);
        }
        expect(a._flowCacheStats.hits).toBeGreaterThan(0);
        expect(a._flowCacheStats.misses).toBeGreaterThan(0);
      });
    }
  });

  describe('T2 cache hits and invalidation', () => {
    it('traces once for 100 unchanged solves, re-traces on rotation and EMP expiry', () => {
      const spy = vi.spyOn(ConduitGrid10x10.prototype, 'traceResourcePaths');
      try {
        const g = new ConduitGrid10x10('frigate');
        for (let i = 0; i < 100; i++) g.solvePowerFlow(null, 1 / 60);
        expect(spy).toHaveBeenCalledTimes(2); // power + coolant, once

        spy.mockClear();
        let rotated = false;
        for (let r = 0; r < g.rows && !rotated; r++) {
          for (let c = 0; c < g.cols && !rotated; c++) {
            if (g.tiles[r][c].type === 'elbow') rotated = g.rotateTile(r, c);
          }
        }
        expect(rotated).toBe(true);
        g.solvePowerFlow(null, 1 / 60);
        g.solvePowerFlow(null, 1 / 60);
        expect(spy).toHaveBeenCalledTimes(2);

        spy.mockClear();
        g.applyEmpBlast(5, 5, 1.0);
        g.solvePowerFlow(null, 0.4);
        expect(spy).toHaveBeenCalledTimes(2);
        spy.mockClear();
        g.solvePowerFlow(null, 0.4); // still EMP'd (0.2 left), unchanged
        expect(spy).toHaveBeenCalledTimes(0);
        g.solvePowerFlow(null, 0.4); // expires
        expect(spy).toHaveBeenCalledTimes(2);
      } finally {
        spy.mockRestore();
      }
    });

    it('boost toggles and capacitor discharge do not re-trace but change output', () => {
      const spy = vi.spyOn(ConduitGrid10x10.prototype, 'traceResourcePaths');
      try {
        const g = new ConduitGrid10x10('frigate', { engineer: 'capacitor_batteries' });
        const base = g.solvePowerFlow(null, 0);
        spy.mockClear();
        const baseTotal = base.totalPower;
        g.setSystemBoost(g.subsystemNodes[0], true);
        const boosted = g.solvePowerFlow(null, 0);
        expect(boosted.boostedSystems).toContain(g.subsystemNodes[0]);
        const cap = g.tiles.flat().find((t) => t.type === 'capacitor');
        expect(g.dischargeCapacitor(cap.row, cap.col)).toBe(true);
        const surged = g.solvePowerFlow(null, 0);
        expect(surged.reactorPoolCap).toBeGreaterThanOrEqual(boosted.reactorPoolCap);
        expect(typeof baseTotal).toBe('number');
        expect(spy).toHaveBeenCalledTimes(0);
      } finally {
        spy.mockRestore();
      }
    });
  });

  describe('T3 mock safety', () => {
    it('instance override of traceResourcePaths is called on every solve', () => {
      const g = new ConduitGrid10x10('frigate');
      const orig = ConduitGrid10x10.prototype.traceResourcePaths;
      let calls = 0;
      g.traceResourcePaths = function (...args) {
        calls++;
        return orig.apply(this, args);
      };
      for (let i = 0; i < 5; i++) g.solvePowerFlow(null, 0);
      expect(calls).toBe(10);
    });
  });

  describe('T4 direct tile mutation invalidates', () => {
    it('changing a tile orientation directly changes the traced result', () => {
      const g = new ConduitGrid10x10('frigate');
      const ref = new ConduitGrid10x10('frigate');
      ref.flowCacheEnabled = false;
      g.solvePowerFlow(null, 0);
      let target = null;
      for (let r = 0; r < g.rows && !target; r++) {
        for (let c = 0; c < g.cols && !target; c++) {
          if (g.tiles[r][c].type === 'elbow') target = [r, c];
        }
      }
      const [r, c] = target;
      for (let i = 0; i < 4; i++) {
        g.tiles[r][c].orientation = (g.tiles[r][c].orientation + 1) % 4;
        ref.tiles[r][c].orientation = (ref.tiles[r][c].orientation + 1) % 4;
        expectMapsEqual(g.solvePowerFlow(null, 0), ref.solvePowerFlow(null, 0));
        expectTilesEqual(g, ref);
      }
      // Also status and type mutations made without any API call
      g.tiles[r][c].status = 'broken';
      ref.tiles[r][c].status = 'broken';
      expectMapsEqual(g.solvePowerFlow(null, 0), ref.solvePowerFlow(null, 0));
    });
  });

  describe('T5 serialize unaffected', () => {
    it('serialize keys are identical with and without cache use and contain no cache data', () => {
      const g = new ConduitGrid10x10('frigate');
      const keysBefore = Object.keys(g.serialize()).sort();
      g.solvePowerFlow(null, 0);
      g.solvePowerFlow(null, 0);
      const s = g.serialize();
      expect(Object.keys(s).sort()).toEqual(keysBefore);
      expect(JSON.stringify(s)).not.toMatch(/flowCache|_flowCacheStats|powerReach/);
      expect(Object.keys(g)).not.toContain('flowCacheEnabled');
    });
  });
});
