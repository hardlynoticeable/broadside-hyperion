/**
 * BROADSIDE HYPERION — Engineer Power Conduit Matrix Rendering Performance Tests
 *
 * Verifies the 5 rendering optimizations for the 1280x820 Power Conduit Matrix:
 * 1. Pre-rendered glowing dot sprites (zero per-frame shadowBlur) & deduplicated trunk segments
 * 2. 30 FPS RAF loop throttling + skipping synchronous renderCanvas() in updateHUD() while RAF is active
 * 3. Cached polyline / deduplicated segment computation (_getCachedFlowData)
 * 4. Offscreen 1280x820 static layer caching for 14x10 tiles, perimeter boxes & corner drone boxes
 * 5. Secondary cleanups: idempotent clearTargetingOverlay, lobby-open check for updateLobbyUI,
 *    dirty-checked header pill DOM writes, and disabled backdrop-filter in engineer-mode CSS.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { ConduitGrid10x10 } from '../../src/systems/grid-10x10.js';
import {
  EngineerController,
  computeDualCarrierSegments,
  buildCarrierDotSegments,
  DOT_SPACING,
  DOT_SPRITE_SIZE,
  ENGINEER_TARGET_FPS,
  ENGINEER_FRAME_INTERVAL_MS,
} from '../../public/js/controls-engineer.js';
import { WeaponsController } from '../../public/js/controls-weapons.js';
import { BroadsideClient } from '../../public/js/main.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, '../../public');

function createSpyCanvas(width = 1280, height = 820) {
  const state = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowColor: '',
    shadowBlur: 0,
    globalAlpha: 1,
  };
  const stack = [];
  const stats = {
    shadowDraws: 0,
    drawImageCalls: 0,
    fillTextCalls: 0,
    clearRectCalls: 0,
    fillCalls: 0,
    strokeCalls: 0,
    fillRectCalls: 0,
    strokeRectCalls: 0,
    drawImages: [],
  };

  const ctx = {
    get fillStyle() { return state.fillStyle; },
    set fillStyle(v) { state.fillStyle = v; },
    get strokeStyle() { return state.strokeStyle; },
    set strokeStyle(v) { state.strokeStyle = v; },
    get lineWidth() { return state.lineWidth; },
    set lineWidth(v) { state.lineWidth = v; },
    get font() { return state.font; },
    set font(v) { state.font = v; },
    get textAlign() { return state.textAlign; },
    set textAlign(v) { state.textAlign = v; },
    get textBaseline() { return state.textBaseline; },
    set textBaseline(v) { state.textBaseline = v; },
    get shadowColor() { return state.shadowColor; },
    set shadowColor(v) { state.shadowColor = v; },
    get shadowBlur() { return state.shadowBlur; },
    set shadowBlur(v) { state.shadowBlur = v; },
    get globalAlpha() { return state.globalAlpha; },
    set globalAlpha(v) { state.globalAlpha = v; },
    save: vi.fn(() => stack.push({ ...state })),
    restore: vi.fn(() => Object.assign(state, stack.pop() || {})),
    clearRect: vi.fn(() => { stats.clearRectCalls++; }),
    fillRect: vi.fn(() => {
      stats.fillRectCalls++;
      if (state.shadowBlur > 0) stats.shadowDraws++;
    }),
    strokeRect: vi.fn(() => {
      stats.strokeRectCalls++;
      if (state.shadowBlur > 0) stats.shadowDraws++;
    }),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(() => {
      stats.fillCalls++;
      if (state.shadowBlur > 0) stats.shadowDraws++;
    }),
    stroke: vi.fn(() => {
      stats.strokeCalls++;
      if (state.shadowBlur > 0) stats.shadowDraws++;
    }),
    fillText: vi.fn(() => {
      stats.fillTextCalls++;
      if (state.shadowBlur > 0) stats.shadowDraws++;
    }),
    drawImage: vi.fn((img, x, y) => {
      stats.drawImageCalls++;
      stats.drawImages.push({ img, x, y });
      if (state.shadowBlur > 0) stats.shadowDraws++;
    }),
    translate: vi.fn(),
    setLineDash: vi.fn(),
    setTransform: vi.fn(),
  };

  const canvas = {
    width,
    height,
    getContext: vi.fn(() => ctx),
  };

  return { canvas, ctx, stats, state };
}

describe('Power Conduit Matrix Rendering Optimizations', () => {
  const origDocument = globalThis.document;
  const origWindow = globalThis.window;
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;

  afterEach(() => {
    globalThis.document = origDocument;
    globalThis.window = origWindow;
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCaf;
    if (origDocument === undefined) delete globalThis.document;
    if (origWindow === undefined) delete globalThis.window;
    if (origRaf === undefined) delete globalThis.requestAnimationFrame;
    if (origCaf === undefined) delete globalThis.cancelAnimationFrame;
  });

  it('1. buildCarrierDotSegments deduplicates overlapping trunk segments while preserving continuous startDist and dual-carrier offsets', () => {
    const grid = new ConduitGrid10x10('frigate', {});
    const pm = grid.solvePowerFlow();
    const dualRes = computeDualCarrierSegments(pm.powerPaths, pm.coolantPaths, {
      reactorCoolantPath: pm.reactorCoolantPath,
    });

    let rawPowerSegs = 0;
    let rawCoolantSegs = 0;
    for (const poly of dualRes.powerPolylines) rawPowerSegs += Math.max(0, poly.length - 1);
    for (const poly of dualRes.coolantPolylines) rawCoolantSegs += Math.max(0, poly.length - 1);

    const dedup = buildCarrierDotSegments(
      dualRes.powerPolylines,
      dualRes.coolantPolylines,
      dualRes.sharedSegments,
      dualRes.segmentNormals
    );

    expect(rawPowerSegs).toBeGreaterThan(140);
    expect(rawCoolantSegs).toBeGreaterThan(180);
    expect(dedup.power.length).toBeLessThan(rawPowerSegs * 0.65);
    expect(dedup.coolant.length).toBeLessThan(rawCoolantSegs * 0.65);

    // Every canonical segment key appears at most once per carrier
    const powerKeys = new Set(dedup.power.map((s) => s.key));
    const coolantKeys = new Set(dedup.coolant.map((s) => s.key));
    expect(powerKeys.size).toBe(dedup.power.length);
    expect(coolantKeys.size).toBe(dedup.coolant.length);

    // Shared dual-carrier segments have non-zero opposite lateral offsets (+/- 3.5px)
    const sharedKey = Array.from(dualRes.sharedSegments)[0];
    const pSeg = dedup.power.find((s) => s.key === sharedKey);
    const cSeg = dedup.coolant.find((s) => s.key === sharedKey);
    expect(pSeg).toBeDefined();
    expect(cSeg).toBeDefined();
    expect(Math.hypot(pSeg.offsetX, pSeg.offsetY)).toBeCloseTo(3.5, 4);
    expect(Math.hypot(cSeg.offsetX, cSeg.offsetY)).toBeCloseTo(3.5, 4);
    expect(Math.hypot(pSeg.offsetX - cSeg.offsetX, pSeg.offsetY - cSeg.offsetY)).toBeCloseTo(7.0, 4);

    // Branched paths sharing a trunk segment preserve continuous startDist across the junction
    const branchPoly1 = [{ x: 100, y: 100 }, { x: 158, y: 100 }, { x: 216, y: 100 }];
    const branchPoly2 = [{ x: 100, y: 100 }, { x: 158, y: 100 }, { x: 158, y: 158 }];
    const branchSegs = buildCarrierDotSegments([branchPoly1, branchPoly2], [], new Set(), new Map());
    expect(branchSegs.power).toHaveLength(3);
    expect(branchSegs.power[0].startDist).toBeCloseTo(0, 5);
    expect(branchSegs.power[1].startDist).toBeCloseTo(58, 5);
    expect(branchSegs.power[2].startDist).toBeCloseTo(58, 5);
  });

  it('2. drawCirculationDots stamps pre-rendered dot sprites via drawImage with ZERO per-frame shadowBlur draws', () => {
    const createdCanvases = [];
    const main = createSpyCanvas(1280, 820);
    globalThis.document = {
      getElementById: (id) => (id === 'engineer-grid-canvas' ? main.canvas : null),
      createElement: vi.fn((tag) => {
        if (tag === 'canvas') {
          const c = createSpyCanvas(DOT_SPRITE_SIZE, DOT_SPRITE_SIZE);
          createdCanvases.push(c);
          return c.canvas;
        }
        return null;
      }),
    };

    const grid = new ConduitGrid10x10('frigate', {});
    const pm = grid.solvePowerFlow();
    const eng = new EngineerController({ isActive: false });
    eng.grid = grid.serialize();
    eng.powerMap = pm;
    eng.coolantMap = pm.coolantMap;

    const flow = eng._getCachedFlowData();
    eng.drawCirculationDots(
      main.ctx,
      flow.dualRes.powerPolylines,
      flow.dualRes.coolantPolylines,
      flow.dualRes.sharedSegments,
      flow.dualRes.segmentNormals,
      0.5,
      flow.dotSegments
    );

    // Two dot sprite canvases built once (power + coolant), each with 1 shadowBlur fill
    expect(createdCanvases).toHaveLength(2);
    expect(createdCanvases[0].stats.shadowDraws).toBe(1);
    expect(createdCanvases[1].stats.shadowDraws).toBe(1);

    // Main canvas context has ZERO shadowBlur draws and ~345 drawImage stamps (down from 695)
    expect(main.stats.shadowDraws).toBe(0);
    expect(main.stats.drawImageCalls).toBeGreaterThan(300);
    expect(main.stats.drawImageCalls).toBeLessThan(400);

    // Second frame reuses cached dot sprites without creating new canvases
    eng.drawCirculationDots(
      main.ctx,
      flow.dualRes.powerPolylines,
      flow.dualRes.coolantPolylines,
      flow.dualRes.sharedSegments,
      flow.dualRes.segmentNormals,
      0.55,
      flow.dotSegments
    );
    expect(createdCanvases).toHaveLength(2);
    expect(main.stats.shadowDraws).toBe(0);
    eng.destroy();
  });

  it('3. _getCachedFlowData caches polylines and dot segments across frames until powerMap path references change', () => {
    const grid = new ConduitGrid10x10('frigate', {});
    const pm = grid.solvePowerFlow();
    const eng = new EngineerController({ isActive: false });
    eng.powerMap = pm;

    const first = eng._getCachedFlowData();
    const second = eng._getCachedFlowData();
    expect(second).toBe(first);

    // Mutate grid and re-solve -> new powerPaths reference invalidates cache
    grid.rotateTile(1, 1);
    eng.powerMap = grid.solvePowerFlow();
    const third = eng._getCachedFlowData();
    expect(third).not.toBe(first);
    eng.destroy();
  });

  it('4. Offscreen static layer cache bakes 14x10 tiles, perimeter boxes & corner drone boxes once and blits on subsequent frames', () => {
    const main = createSpyCanvas(1280, 820);
    const offscreenCanvases = [];
    globalThis.document = {
      getElementById: (id) => (id === 'engineer-grid-canvas' ? main.canvas : null),
      createElement: vi.fn((tag) => {
        if (tag === 'canvas') {
          const c = createSpyCanvas(1280, 820);
          offscreenCanvases.push(c);
          return c.canvas;
        }
        return null;
      }),
    };

    const grid = new ConduitGrid10x10('frigate', {});
    const pm = grid.solvePowerFlow();
    const eng = new EngineerController({ isActive: false });
    eng.grid = grid.serialize();
    eng.powerMap = pm;
    eng.coolantMap = pm.coolantMap;
    eng.drones = [
      { id: 1, state: 'moving', targetType: 'subsystem', target: 'main_drive', currentPos: { row: 2, col: 3 } },
    ];
    eng.ship = {
      mainDrive: { health: 45 },
      weapons: { laserHealth: 100, railgunHealth: 100, torpedoHealth: 100, flakHealth: 100 },
      shields: { subsystemHealth: { fore: 100, aft: 100, port: 100, starboard: 100 } },
    };

    const perimSpy = vi.spyOn(eng, 'drawPerimeterSystems');
    const cornerSpy = vi.spyOn(eng, 'drawCornerDroneBoxes');
    const tileSpy = vi.spyOn(eng, 'drawTile');

    // Render 10 animation frames while the drone moves across the grid
    for (let f = 0; f < 10; f++) {
      eng._animTime = f * 0.033;
      eng.drones[0].currentPos = { row: 2 + f * 0.5, col: 3 + f * 0.5 };
      eng.renderCanvas();
    }

    // Perimeter systems & corner drone boxes baked ONLY ONCE across all 10 frames!
    expect(perimSpy).toHaveBeenCalledTimes(1);
    expect(cornerSpy).toHaveBeenCalledTimes(1);
    // Frame 1 baked 138 non-source tiles + 2 dynamic source tiles (140); frames 2..10 drew only 2 source tiles each (9 * 2 = 18) -> 158 total instead of 1400!
    expect(tileSpy).toHaveBeenCalledTimes(138 + 10 * 2);
    // Main canvas received zero shadowBlur draws across all 10 frames (even with mainDrive at 45% HP!)
    expect(main.stats.shadowDraws).toBe(0);

    // Rotating a tile invalidates the static layer and re-bakes once
    eng.grid.tiles[0][0].orientation = (eng.grid.tiles[0][0].orientation + 1) % 4;
    eng.renderCanvas();
    expect(perimSpy).toHaveBeenCalledTimes(2);

    // Changing subsystem HP invalidates the static layer and re-bakes once
    eng.ship.mainDrive.health = 30;
    eng.renderCanvas();
    expect(perimSpy).toHaveBeenCalledTimes(3);

    eng.destroy();
  });

  it('5. startAnimationLoop throttles steady-state rendering to ~30 FPS on 60Hz and 120Hz displays and skips synchronous renderCanvas in updateHUD', () => {
    expect(ENGINEER_TARGET_FPS).toBe(30);
    expect(ENGINEER_FRAME_INTERVAL_MS).toBeCloseTo(33.333, 2);

    let rafCb = null;
    let nextRafId = 1;
    globalThis.requestAnimationFrame = vi.fn((cb) => {
      rafCb = cb;
      return nextRafId++;
    });
    globalThis.cancelAnimationFrame = vi.fn();
    globalThis.document = {
      getElementById: () => null,
      querySelectorAll: () => [],
    };

    const eng = new EngineerController({ isActive: true });
    const renderSpy = vi.spyOn(eng, 'renderCanvas').mockImplementation(() => {});

    // While RAF is active (_rafId != null), updateHUD does NOT synchronously call renderCanvas()
    eng.updateHUD({ grid: { tiles: [] }, drones: [], powerMap: { reactorOnline: true } });
    expect(renderSpy).toHaveBeenCalledTimes(0);

    // Simulate 1 second of 120Hz RAF ticks (120 callbacks at 8.333ms intervals)
    for (let i = 0; i < 120; i++) {
      rafCb(i * (1000 / 120));
    }
    // Should render ~30 frames (not 120!)
    expect(renderSpy.mock.calls.length).toBeGreaterThanOrEqual(29);
    expect(renderSpy.mock.calls.length).toBeLessThanOrEqual(31);

    // User interaction sets _forceRenderNextRaf -> renders immediately on the very next 8.33ms tick
    const countBefore = renderSpy.mock.calls.length;
    eng.selectDrone(1);
    rafCb(1005);
    expect(renderSpy.mock.calls.length).toBe(countBefore + 1);

    // When RAF is stopped (_rafId === null), updateHUD renders synchronously for headless callers
    eng.stopAnimationLoop();
    eng.updateHUD({ grid: { tiles: [] }, drones: [], powerMap: { reactorOnline: true } });
    expect(renderSpy.mock.calls.length).toBe(countBefore + 2);

    eng.destroy();
  });

  it('6. updateHUD skips redundant header pill DOM mutations when status text and classes are unchanged', () => {
    const removeSpy = vi.fn();
    const addSpy = vi.fn();
    const pillEl = {
      textContent: '',
      classList: {
        remove: removeSpy,
        add: addSpy,
      },
    };
    globalThis.document = {
      getElementById: (id) => (id === 'eng-reactor-output' ? pillEl : null),
      querySelectorAll: () => [],
    };

    const eng = new EngineerController({ isActive: false });
    const shipSnap = {
      grid: { tiles: [] },
      powerMap: { reactorOnline: true, reactorOutputUsed: 8.0, reactorPoolCap: 8.8, poolLimited: false },
    };

    eng.updateHUD(shipSnap);
    expect(pillEl.textContent).toBe('PWR POOL: 800% / 880%');
    expect(addSpy).toHaveBeenCalledTimes(1);

    // Calling updateHUD again with identical state performs zero DOM classList mutations
    eng.updateHUD(shipSnap);
    eng.updateHUD(shipSnap);
    expect(addSpy).toHaveBeenCalledTimes(1);
    expect(removeSpy).toHaveBeenCalledTimes(1);

    // Changing pool state updates the pill once
    eng.updateHUD({
      grid: { tiles: [] },
      powerMap: { reactorOnline: true, reactorOutputUsed: 8.8, reactorPoolCap: 8.8, poolLimited: true },
    });
    expect(pillEl.textContent).toBe('PWR POOL: 880% / 880%');
    expect(addSpy).toHaveBeenCalledTimes(2);
    eng.destroy();
  });

  it('7. WeaponsController.clearTargetingOverlay is idempotent across consecutive frames', () => {
    const targetSpy = createSpyCanvas(1280, 720);
    globalThis.document = {
      getElementById: (id) => {
        if (id === 'weapons-target-canvas') return targetSpy.canvas;
        return null;
      },
    };

    const weapons = new WeaponsController({ isActive: false });
    weapons.clearTargetingOverlay();
    expect(targetSpy.stats.clearRectCalls).toBe(1);

    // Repeated calls on subsequent frames while already cleared are O(1) no-ops
    weapons.clearTargetingOverlay();
    weapons.clearTargetingOverlay();
    expect(targetSpy.stats.clearRectCalls).toBe(1);

    // Selecting a target resets the cleared flag so the next clearTargetingOverlay executes
    weapons.trackedTargets.set('enemy:omega', { key: 'enemy:omega', type: 'enemy', name: 'OMEGA', distance: 500 });
    weapons.selectTarget('enemy:omega');
    weapons.clearTargetingOverlay();
    expect(targetSpy.stats.clearRectCalls).toBe(2);
    weapons.destroy();
  });

  it('8. BroadsideClient.handleSnapshot skips updateLobbyUI when #lobby-overlay is closed and refreshes on openLobby', () => {
    const classes = new Set();
    const lobbyEl = {
      style: { display: 'none' },
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
      },
    };
    globalThis.document = {
      getElementById: (id) => (id === 'lobby-overlay' ? lobbyEl : null),
      querySelector: () => null,
      querySelectorAll: () => [],
      body: { classList: { toggle: () => {}, remove: () => {} } },
    };

    const client = Object.create(BroadsideClient.prototype);
    client.team = 'alpha';
    client.station = 'engineer';
    client.interpolator = { push: () => {}, reset: () => {} };
    client.updateReplayBanner = () => {};
    client.updateEngineSound = () => {};
    client.updatePreGameBanner = () => {};
    client.updateHyperspaceUI = () => {};
    client.updateWormholeUI = () => {};
    client.updateDampeningFieldUI = () => {};
    client.updateIonSurgeUI = () => {};
    client.updateIonAudio = () => {};
    client.updateBattleOutcomeOverlay = () => {};
    client.updateReactorMeltdownUI = () => {};
    client.reconcileServerSeat = () => {};
    client.syncStationControllers = () => {};
    client.withLiveAsteroidMotion = (s) => s;
    client.updateLobbyUI = vi.fn();

    const snap = { state: 'playing', ships: { alpha: { hullHp: 1000 } } };
    client.handleSnapshot(snap);
    expect(client.updateLobbyUI).not.toHaveBeenCalled();

    // Opening the lobby refreshes updateLobbyUI immediately and enables updates on subsequent snapshots
    client.openLobby();
    expect(client.updateLobbyUI).toHaveBeenCalledTimes(1);
    client.handleSnapshot(snap);
    expect(client.updateLobbyUI).toHaveBeenCalledTimes(2);
  });

  it('9. style.css disables backdrop-filter on .hud-bar and .pregame-station-banner in body.engineer-mode:not(.replay-mode)', () => {
    const css = fs.readFileSync(path.join(publicDir, 'css', 'style.css'), 'utf8');
    expect(css).toMatch(
      /body\.engineer-mode:not\(\.replay-mode\)\s+\.hud-bar,\s*body\.engineer-mode:not\(\.replay-mode\)\s+\.pregame-station-banner\s*\{[^}]*backdrop-filter:\s*none/s
    );
  });
});
