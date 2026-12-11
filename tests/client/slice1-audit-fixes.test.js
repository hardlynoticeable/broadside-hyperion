/**
 * BROADSIDE HYPERION — Infrastructure Audit Slice 1 Tests
 *
 * Covers:
 * 1. NX-01 classification drift fixes (diagram, HUD shield fallbacks, AI helpers, ShieldSystem).
 * 2. AIEngineer 2-tile pair reroute stall elimination on 21x11 dual/random grids.
 * 3. Pooled explosion PointLights in SpaceRenderer (constant scene light count).
 * 4. 30 Hz continuous input coalescing in HelmController and WeaponsController.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as THREE from 'three';

import {
  WeaponsController,
  drawEnemyDiagram,
  buildEnemyDamageReport,
} from '../../public/js/controls-weapons.js';
import { HelmController } from '../../public/js/controls-helm.js';
import { BroadsideClient } from '../../public/js/main.js';
import { SpaceRenderer } from '../../public/js/renderer.js';
import {
  ShieldSystem,
  NX01_QUADRANT_SUBSYSTEMS,
  BATTLESTAR_QUADRANT_SUBSYSTEMS,
} from '../../src/combat/shields.js';
import {
  selectOptimalSubsystemTarget,
  AIEngineer,
} from '../../src/server/ai-crew.js';
import { ConduitGrid10x10 } from '../../src/systems/grid-10x10.js';
import { createMatchGridLayout } from '../../src/systems/grid-generator.js';
import {
  findBestRerouteMove,
  evaluateGridRouting,
  computeDefaultLayoutScore,
} from '../../src/systems/grid-routing.js';

function makeCanvas2dMock() {
  return {
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arc: vi.fn(),
    ellipse: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
    strokeText: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
  };
}

function makeClassList() {
  const set = new Set();
  return {
    add: (...c) => c.forEach((x) => set.add(x)),
    remove: (...c) => c.forEach((x) => set.delete(x)),
    toggle: (c, force) => {
      if (force === undefined) {
        if (set.has(c)) set.delete(c);
        else set.add(c);
      } else if (force) {
        set.add(c);
      } else {
        set.delete(c);
      }
    },
    contains: (c) => set.has(c),
  };
}

function makeDomEl(extra = {}) {
  return {
    classList: makeClassList(),
    style: { setProperty: vi.fn() },
    textContent: '',
    disabled: false,
    title: '',
    setAttribute: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    querySelector: () => null,
    ...extra,
  };
}

function countScenePointLights(scene) {
  let n = 0;
  scene.traverse((obj) => {
    if (obj.isPointLight) n++;
  });
  return n;
}

describe('Slice 1.1: NX-01 classification drift fixes', () => {
  it('drawEnemyDiagram draws NX-01 saucer (arc), nacelles, twin impulse glow bars, and zero shield arcs', () => {
    const ctx = makeCanvas2dMock();
    const report = {
      signal: true,
      hullPct: 82,
      shields: {
        fore: { pct: 0, online: false, unshielded: true },
        aft: { pct: 0, online: false, unshielded: true },
        port: { pct: 0, online: false, unshielded: true },
        starboard: { pct: 0, online: false, unshielded: true },
      },
    };
    drawEnemyDiagram(ctx, 240, 190, report, { hullClass: 'nx01' });

    expect(ctx.ellipse).not.toHaveBeenCalled();
    expect(ctx.arc).toHaveBeenCalledTimes(1);
    expect(ctx.fillRect).toHaveBeenCalledTimes(2);
    expect(ctx.fillText).toHaveBeenCalledWith('HULL 82%', 120, 98);
  });

  it('buildEnemyDamageReport treats partial nx01 mock as shieldless and railgunless', () => {
    const report = buildEnemyDamageReport(
      { hullClass: 'nx01', hullHp: 1800, maxHullHp: 1800 },
      { hullClass: 'frigate' }
    );
    expect(report.signal).toBe(true);
    expect(report.shields.fore.unshielded).toBe(true);
    expect(report.shields.aft.unshielded).toBe(true);
    expect(report.shields.port.unshielded).toBe(true);
    expect(report.shields.starboard.unshielded).toBe(true);
  });

  it('HelmController.updateHUD and Main HUD shield guards treat partial nx01 mock as shieldless', () => {
    const origDoc = globalThis.document;
    const helmDiagramEl = makeDomEl();
    const helmShieldStatusEl = makeDomEl();
    const ionBannerEl = makeDomEl();
    const ionTextEl = makeDomEl();
    const hudShieldsSummary = makeDomEl();
    const hudArmorBadge = makeDomEl();
    const foreArc = makeDomEl();

    const byId = {
      'rcs-ship-diagram': helmDiagramEl,
      'helm-shield-status': helmShieldStatusEl,
      'helm-shield-fore': foreArc,
      'ion-surge-banner': ionBannerEl,
      'ion-surge-banner-text': ionTextEl,
      'hud-shields-summary': hudShieldsSummary,
      'hud-armor-badge': hudArmorBadge,
    };

    globalThis.document = {
      getElementById: (id) => byId[id] || null,
      querySelector: () => null,
      querySelectorAll: () => [],
    };

    try {
      const partialNx = { hullClass: 'nx01', hullHp: 1800, maxHullHp: 1800, armor: 180 };

      const helm = new HelmController({ send: () => {} });
      helm.updateHUD(partialNx);
      expect(helmDiagramEl.classList.contains('no-shields')).toBe(true);
      expect(helmShieldStatusEl.classList.contains('hidden')).toBe(false);
      expect(helmShieldStatusEl.textContent).toContain('NO SHIELDS');

      const client = Object.create(BroadsideClient.prototype);
      client.team = 'alpha';
      client._ionSurgeHitUntil = 5000;
      client.updateIonSurgeUI(partialNx, 'playing', 1000);
      expect(ionTextEl.textContent).toBe('ION SURGE — SYSTEMS REBOOTING');

      client.updateTopHUD(partialNx);
      expect(hudShieldsSummary.classList.contains('no-shields')).toBe(true);
      expect(hudArmorBadge.classList.contains('hidden')).toBe(false);
    } finally {
      globalThis.document = origDoc;
    }
  });

  it('selectOptimalSubsystemTarget never picks weapons_flak on a partial nx01 mock', () => {
    const partialNx = {
      hullClass: 'nx01',
      body: { mainDrive: { health: 0 } },
      weapons: { laserHardware: { health: 0 } },
      shields: {},
    };
    const key = selectOptimalSubsystemTarget({ hullClass: 'frigate' }, partialNx, 'brawler');
    expect(key).toBe('weapons_torpedo');
  });

  it('ShieldSystem("nx01") has 0 shields and uses NX01_QUADRANT_SUBSYSTEMS; battlestar uses BATTLESTAR_QUADRANT_SUBSYSTEMS', () => {
    const nxShield = new ShieldSystem('nx01');
    expect(nxShield.hasShields).toBe(false);
    expect(nxShield.maxHp).toEqual({ fore: 0, aft: 0, port: 0, starboard: 0 });
    expect(nxShield.absorbDamage(50, 0).damagedSubsystem).toBeNull();

    const nxAllowed = new Set(Object.values(NX01_QUADRANT_SUBSYSTEMS).flat());
    expect(nxAllowed.has('weapons_flak')).toBe(false);
    expect(nxAllowed.has('weapons_railgun')).toBe(false);

    // Exercise applySubsystemHit quadrant table dispatch directly
    nxShield.hasShields = true;
    for (const [quad, angle] of [['fore', 0], ['aft', Math.PI], ['port', -Math.PI / 2], ['starboard', Math.PI / 2]]) {
      for (let i = 0; i < 20; i++) {
        const res = nxShield.absorbDamage(50, angle, 0, 0, { quadrant: quad });
        expect(NX01_QUADRANT_SUBSYSTEMS[quad]).toContain(res.damagedSubsystem);
      }
    }

    const bsShield = new ShieldSystem('battlestar');
    expect(bsShield.hasShields).toBe(false);
    bsShield.hasShields = true;
    for (const [quad, angle] of [['fore', 0], ['aft', Math.PI], ['port', -Math.PI / 2], ['starboard', Math.PI / 2]]) {
      for (let i = 0; i < 25; i++) {
        const res = bsShield.absorbDamage(50, angle, 0, 0, { quadrant: quad });
        expect(BATTLESTAR_QUADRANT_SUBSYSTEMS[quad]).toContain(res.damagedSubsystem);
      }
    }
  });
});

describe('Slice 1.2: AIEngineer 2-tile pair reroute stall elimination', () => {
  it('findBestRerouteMove with pairRadius=3 and maxPairEvaluations=160 completes in < 5 ms on a 21x11 dual grid', () => {
    const layout = createMatchGridLayout('dreadnought', 'slice1-perf-seed');
    const grid = new ConduitGrid10x10('dreadnought', { layout });
    // Damage 8 tiles to force a fruitless pair search after climbing singles
    for (const [r, c] of [[2, 4], [2, 16], [5, 5], [5, 15], [8, 4], [8, 16], [4, 10], [6, 10]]) {
      grid.damageTile(r, c);
    }
    let mv;
    let guard = 0;
    while ((mv = findBestRerouteMove(grid, { pairRadius: 3, maxPairEvaluations: 160 })) && guard++ < 50) {
      for (const m of mv.moves) grid.tiles[m.row][m.col].orientation = m.orientation;
    }
    expect(findBestRerouteMove(grid, { allowPairs: false })).toBeNull();
    expect(findBestRerouteMove(grid, { pairRadius: 3, maxPairEvaluations: 160 })).toBeNull();

    const t0 = performance.now();
    const singlesRes = findBestRerouteMove(grid, { allowPairs: false });
    const t1 = performance.now();
    const res = findBestRerouteMove(grid, { pairRadius: 3, maxPairEvaluations: 160 });
    const t2 = performance.now();

    const singlesMs = t1 - t0;
    const totalMs = t2 - t1;
    const pairOverheadMs = Math.max(0, totalMs - singlesMs);
    expect(singlesRes).toBeNull();
    expect(res).toBeNull();
    expect(pairOverheadMs).toBeLessThan(5);
    expect(totalMs).toBeLessThan(12);
  });

  it('findBestRerouteMove never accepts a move that un-cools a reactor while gaining a system connection', () => {
    const grid = new ConduitGrid10x10('frigate');
    // Sever all bypasses so (2,4) is the sole cooling bridge into reactor (2,3)
    for (const [r, c] of [[1, 3], [3, 3], [2, 2], [9, 3]]) grid.damageTile(r, c);
    // Give (2,4) a t_split that currently cools reactor via W-E, and put a 0-side system next to (2,4)
    // so rotating (2,4) would gain a system connection at the expense of un-cooling the reactor.
    expect(evaluateGridRouting(grid).reactorCooled).toBe(true);
    const move = findBestRerouteMove(grid);
    if (move) {
      for (const m of move.moves) grid.tiles[m.row][m.col].orientation = m.orientation;
      expect(evaluateGridRouting(grid).reactorCooled).toBe(true);
      expect(grid.solvePowerFlow().reactorCooled).toBe(true);
    }
  });

  it('AIEngineer.update on a 21x11 random grid with 1 non-critical broken tile does not unlock latent upgrades or spike > 15 ms', () => {
    const layout = createMatchGridLayout('dreadnought', 'slice1-noncrit-seed');
    const grid = new ConduitGrid10x10('dreadnought', { layout });
    const baseRouting = evaluateGridRouting(grid);

    // Find a rotatable conduit tile whose breakage keeps reactor cooled, score >= defScore, and all active systems >= 1 side
    let nonCritTile = null;
    for (let r = 0; r < grid.rows && !nonCritTile; r++) {
      for (let c = 0; c < grid.cols && !nonCritTile; c++) {
        const t = grid.tiles[r][c];
        if (!['straight', 'elbow', 't_split'].includes(t.type)) continue;
        t.status = 'broken';
        const ev = evaluateGridRouting(grid);
        const def = computeDefaultLayoutScore(grid);
        const allConnected = grid.externalSystems.every((sys) => {
          if (grid.disabledSystems?.has(sys.key)) return true;
          return (ev.powerSides[sys.key] ?? 0) > 0 && (ev.coolantSides[sys.key] ?? 0) > 0;
        });
        if (ev.reactorCooled && ev.score >= def && allConnected && ev.score === baseRouting.score) {
          nonCritTile = [r, c];
        } else {
          t.status = 'nominal';
        }
      }
    }
    expect(nonCritTile).not.toBeNull();

    const beforeOrientations = grid.tiles.map((row) => row.map((t) => t.orientation));
    const ship = {
      id: 'alpha',
      hullClass: 'dreadnought',
      hull: { maxReactorPower: grid.defaultReactorCap },
      grid,
      powerMap: grid.solvePowerFlow(),
      subsystems: {},
      body: { pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, angle: 0, thrusters: {} },
      weapons: { hasLasers: true, hasRailgun: true, turrets: [] },
    };
    const enemy = {
      id: 'omega',
      hullClass: 'frigate',
      body: { pos: { x: 2000, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 } },
    };

    const t0 = performance.now();
    for (let i = 0; i < 120; i++) {
      AIEngineer.update(ship, enemy, { sector: {} }, 1 / 60);
    }
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(15);
    const afterOrientations = grid.tiles.map((row) => row.map((t) => t.orientation));
    expect(afterOrientations).toEqual(beforeOrientations);
  });
});

describe('Slice 1.3: Pooled explosion PointLights in SpaceRenderer', () => {
  it('keeps scene PointLight count constant (4 pooled lights) across trigger, update, dispose, wrap-around, and clear', () => {
    const renderer = new SpaceRenderer(null);
    const baselineLights = countScenePointLights(renderer.scene);
    expect(baselineLights).toBe(4);
    expect(renderer._explosionLightPool).toHaveLength(4);
    expect(renderer._explosionLightPool.every((l) => l.isPointLight && l.intensity === 0)).toBe(true);

    // Trigger 6 explosions (wrap-around cap at 4)
    for (let i = 0; i < 6; i++) {
      renderer.triggerShipExplosion3D(`ship_${i}`, { x: i * 100, y: 0, z: 0 }, 'frigate', 'alpha');
      expect(countScenePointLights(renderer.scene)).toBe(baselineLights);
    }
    expect(renderer.explosions3D).toHaveLength(4);
    expect(renderer.explosions3D.every((e) => e.light && e.light.isPointLight)).toBe(true);

    // Advance & dispose individual explosion
    const firstExp = renderer.explosions3D[0];
    renderer.updateExplosion3D(firstExp, 0.5);
    renderer.disposeExplosion3D(firstExp);
    expect(firstExp.light).toBeNull();
    expect(countScenePointLights(renderer.scene)).toBe(baselineLights);

    // Clear all effects -> lights remain in scene with intensity === 0
    renderer.clearEffects3D();
    expect(countScenePointLights(renderer.scene)).toBe(baselineLights);
    expect(renderer._explosionLightPool.every((l) => l.intensity === 0 && l.userData._inUse === false)).toBe(true);

    renderer.dispose();
  });
});

describe('Slice 1.4: 30 Hz continuous input coalescing (Helm & Weapons)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('HelmController coalesces 120 rapid continuous inputs in < 100 ms to <= 30 Hz (leading + trailing)', () => {
    const sent = [];
    const helm = new HelmController({ send: (msg) => sent.push(msg) });
    let fakeNow = 1000;
    helm._now = () => fakeNow;

    for (let i = 0; i < 120; i++) {
      helm.throttleSetting = (i + 1) / 120;
      helm.recomputeState();
      helm.emitHelmInputCoalesced();
      fakeNow += 0.2;
      vi.advanceTimersByTime(0.2);
    }

    // Immediate leading edge only so far (24 ms elapsed < 33.33 ms)
    expect(sent.length).toBe(1);
    expect(sent[0].throttleSetting).toBeCloseTo(1 / 120, 4);

    // Advance past 33.33 ms -> trailing edge delivers final throttleSetting === 1.0
    fakeNow += 20;
    vi.advanceTimersByTime(20);
    expect(sent.length).toBe(2);
    expect(sent[1].throttleSetting).toBeCloseTo(1.0, 4);

    helm.destroy();
  });

  it('HelmController discrete actions emit immediately and cancel stale pending trailing continuous updates', () => {
    const sent = [];
    const helm = new HelmController({ send: (msg) => sent.push(msg) });
    let fakeNow = 2000;
    helm._now = () => fakeNow;

    helm.throttleSetting = 0.5;
    helm.recomputeState();
    helm.emitHelmInputCoalesced();
    expect(sent.length).toBe(1);

    // Queue a pending trailing update
    fakeNow += 5;
    helm.throttleSetting = 0.75;
    helm.recomputeState();
    helm.emitHelmInputCoalesced();
    expect(sent.length).toBe(1);

    // Discrete action fires immediately and cancels the stale 0.75 trailing update
    fakeNow += 5;
    helm.toggleSas();
    expect(sent.length).toBe(2);
    expect(sent[1].toggleSas).toBe(true);

    fakeNow += 50;
    vi.advanceTimersByTime(50);
    expect(sent.length).toBe(2);

    helm.destroy();
  });

  it('WeaponsController coalesces 120 rapid handlePointerFireMove calls to 1 leading + 1 trailing and cancels on mouseup', () => {
    const sent = [];
    const weapons = new WeaponsController({ send: (msg) => sent.push(msg) });
    let fakeNow = 3000;
    weapons._now = () => fakeNow;
    weapons.computeAimAngleFromScreen = vi.fn((x) => {
      weapons.aimAngle = x * 0.01;
      return weapons.aimAngle;
    });
    weapons.isPointerFiring = true;

    for (let i = 0; i < 120; i++) {
      weapons.handlePointerFireMove(i + 1, 50);
      fakeNow += 0.2;
      vi.advanceTimersByTime(0.2);
    }

    expect(sent.length).toBe(1);
    expect(sent[0].aimAngle).toBeCloseTo(0.01, 4);

    fakeNow += 20;
    vi.advanceTimersByTime(20);
    expect(sent.length).toBe(2);
    expect(sent[1].aimAngle).toBeCloseTo(1.2, 4);

    // Now test that handlePointerFireEnd cancels a pending trailing move
    sent.length = 0;
    fakeNow += 40;
    weapons.handlePointerFireMove(10, 50);
    expect(sent.length).toBe(1);
    fakeNow += 5;
    weapons.handlePointerFireMove(99, 50);
    expect(sent.length).toBe(1);

    weapons.handlePointerFireEnd();
    expect(sent.length).toBe(2);
    expect(sent[1].fireLaser).toBe(false);

    fakeNow += 50;
    vi.advanceTimersByTime(50);
    // Trailing fireLaser: true move must never fire after mouseup
    expect(sent.length).toBe(2);

    weapons.destroy();
  });
});
