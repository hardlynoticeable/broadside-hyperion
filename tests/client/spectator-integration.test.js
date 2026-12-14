/**
 * BROADSIDE HYPERION — Spectator Engagement, Camera Director & Boxes Integration Tests
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SpectatorApp } from '../../public/js/spectator.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const swPath = path.resolve(__dirname, '../../public/sw.js');

const savedGlobals = {};

function stubHeadlessBrowser() {
  for (const key of ['window', 'document', 'requestAnimationFrame', 'Audio']) {
    savedGlobals[key] = globalThis[key];
  }
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    location: { protocol: 'http:', host: 'localhost:3000', search: '' },
  };
  globalThis.document = {
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    hidden: false,
    body: { classList: { add() {}, remove() {}, toggle() {}, contains: () => false } },
  };
  globalThis.requestAnimationFrame = vi.fn(() => 1);
}

function makeMockEl(tagName = 'div') {
  const classes = new Set();
  const children = [];
  const el = {
    tagName: tagName.toUpperCase(),
    children,
    style: {},
    dataset: {},
    textContent: '',
    offsetWidth: 0,
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, force) => {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (force) {
          classes.add(c);
        } else {
          classes.delete(c);
        }
      },
      contains: (c) => classes.has(c),
    },
    appendChild: (child) => {
      children.push(child);
      return child;
    },
    removeChild: (child) => {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
    },
    remove: () => {
      // Detach handled by boxes map in headless tests
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 228, height: 104 }),
  };
  return el;
}

function makeMock2dCanvas(width = 1280, height = 720) {
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    setLineDash: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arc: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
  };
  return {
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    getContext: vi.fn(() => ctx),
    getBoundingClientRect: vi.fn(() => ({ left: 0, top: 0, width, height })),
    _ctx: ctx,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  SpectatorApp.resetMusicOwnerLock();
  for (const key of Object.keys(savedGlobals)) {
    if (savedGlobals[key] === undefined) delete globalThis[key];
    else globalThis[key] = savedGlobals[key];
    delete savedGlobals[key];
  }
});

describe('SpectatorApp Integration (Engagement, Camera Director, Boxes & Multi-Alliance)', () => {
  it('supports lazy getters on Object.create(SpectatorApp.prototype) without calling constructor', () => {
    const app = Object.create(SpectatorApp.prototype);
    expect(app.engagementTracker).toBeDefined();
    expect(app.cameraDirector).toBeDefined();
    expect(app.engagementBoxes).toBeDefined();
    expect(app.engagementTracker).toBe(app.engagementTracker);
    expect(app.cameraDirector).toBe(app.cameraDirector);
    expect(app.engagementBoxes).toBe(app.engagementBoxes);
  });

  it('updates cameraAngles via SpectatorCameraDirector and forwards them to renderer.render', () => {
    stubHeadlessBrowser();
    const canvas = makeMock2dCanvas(1280, 720);
    const renderer = {
      width: 1280,
      height: 720,
      render: vi.fn(),
      resize: vi.fn(),
      clearEffects3D: vi.fn(),
      resetBsgReplayCamera: vi.fn(),
      applyQualitySettings: vi.fn(),
      projectWorldToScreen: vi.fn((pos) => ({
        visible: true,
        inFrustum: true,
        screenX: 640 + (pos.x || 0) * 0.1,
        screenY: 360 - (pos.y || 0) * 0.1,
        screenRadius: 24,
      })),
    };

    const app = Object.create(SpectatorApp.prototype);
    app.canvas = canvas;
    app.renderer = renderer;
    app.cameraPos = { x: 0, y: 0, z: 0 };
    app.targetCameraPos = { x: 0, y: 0, z: 0 };
    app.zoom = 0.22;
    app.targetZoom = 0.22;
    app.cameraAngles = null;
    app._lastEngagementState = null;

    const snap1 = {
      tick: 60,
      state: 'playing',
      ships: {
        alpha: { id: 'alpha', team: 'alpha', alliance: 'alpha', pos: { x: -800, y: 0, z: 0 }, hullHp: 900, maxHullHp: 1000 },
        omega: { id: 'omega', team: 'omega', alliance: 'omega', pos: { x: 800, y: 0, z: 0 }, hullHp: 900, maxHullHp: 1000 },
      },
      projectiles: [],
      events: [{ type: 'laser_fired', shipId: 'alpha', targetId: 'omega' }],
      sector: { arenaRadius: 7875 },
    };

    const perfSpy = vi.spyOn(performance, 'now');
    perfSpy.mockReturnValue(1000);
    app.handleSnapshot(snap1);
    app.renderLoop();

    expect(renderer.render).toHaveBeenCalledTimes(1);
    const opts1 = renderer.render.mock.calls[0][1];
    expect(opts1.cameraAngles).toBeDefined();
    expect(Number.isFinite(opts1.cameraAngles.azimuth)).toBe(true);
    expect(Number.isFinite(opts1.cameraAngles.pitch)).toBe(true);
    expect(app.cameraAngles).toEqual(opts1.cameraAngles);

    // Advance frame clock by 50ms: orbit azimuth should advance and forward updated angles
    const snap2 = { ...snap1, tick: 63, events: [] };
    perfSpy.mockReturnValue(1050);
    app.handleSnapshot(snap2);
    app.renderLoop();

    expect(renderer.render).toHaveBeenCalledTimes(2);
    const opts2 = renderer.render.mock.calls[1][1];
    expect(opts2.cameraAngles.azimuth).toBeGreaterThan(opts1.cameraAngles.azimuth);
  });

  it('updates engagementBoxes with active engagement state during renderLoop', () => {
    stubHeadlessBrowser();
    const spaceCanvas = makeMock2dCanvas(1280, 720);
    const boxCanvas = makeMock2dCanvas(1280, 720);
    const boxContainer = makeMockEl('div');
    const mockDoc = {
      createElement: (tag) => makeMockEl(tag),
      getElementById: (id) => {
        if (id === 'spectate-engagement-boxes') return boxContainer;
        if (id === 'spectate-engagement-canvas') return boxCanvas;
        return null;
      },
      querySelector: () => null,
    };

    const renderer = {
      width: 1280,
      height: 720,
      render: vi.fn(),
      resize: vi.fn(),
      clearEffects3D: vi.fn(),
      resetBsgReplayCamera: vi.fn(),
      applyQualitySettings: vi.fn(),
      projectWorldToScreen: vi.fn((pos) => ({
        visible: true,
        inFrustum: true,
        screenX: 640 + (pos.x || 0) * 0.2,
        screenY: 360 - (pos.y || 0) * 0.2,
        screenRadius: 28,
      })),
    };

    const app = Object.create(SpectatorApp.prototype);
    app.canvas = spaceCanvas;
    app.renderer = renderer;

    // Seed boxes instance backed by our mock DOM
    const { SpectatorEngagementBoxes } = app.engagementBoxes.constructor
      ? { SpectatorEngagementBoxes: app.engagementBoxes.constructor }
      : {};
    app._engagementBoxes = new SpectatorEngagementBoxes({
      doc: mockDoc,
      container: boxContainer,
      canvas: boxCanvas,
      hudCornerEl: null,
    });
    const boxesSpy = vi.spyOn(app._engagementBoxes, 'update');

    const snap = {
      tick: 120,
      state: 'playing',
      ships: {
        alpha: { id: 'alpha', name: 'UNS HYPERION', alliance: 'alpha', hullClass: 'nebulon_b', pos: { x: -600, y: 0, z: 0 }, hullHp: 850, maxHullHp: 1000 },
        omega: { id: 'omega', name: 'KRS VANGUARD', alliance: 'omega', hullClass: 'nebulon_b', pos: { x: 600, y: 0, z: 0 }, hullHp: 780, maxHullHp: 1000 },
        gamma: { id: 'gamma', name: 'IDLE SCOUT', alliance: 'gamma', hullClass: 'rocinante', pos: { x: -3500, y: 2000, z: 0 }, hullHp: 500, maxHullHp: 500 },
      },
      projectiles: [],
      events: [{ type: 'laser_fired', shipId: 'alpha', targetId: 'omega' }],
      sector: { arenaRadius: 7875 },
    };

    vi.spyOn(performance, 'now').mockReturnValue(2000);
    app.handleSnapshot(snap);
    app.renderLoop();

    expect(boxesSpy).toHaveBeenCalledTimes(1);
    const [, passedEngagement, passedRenderer, passedRect] = boxesSpy.mock.calls[0];
    expect(passedEngagement).toBeDefined();
    expect(passedEngagement.hasEngagements).toBe(true);
    expect(passedEngagement.activeShipIds.has('alpha')).toBe(true);
    expect(passedEngagement.activeShipIds.has('omega')).toBe(true);
    expect(passedEngagement.activeShipIds.has('gamma')).toBe(false);
    expect(passedRenderer).toBe(renderer);
    expect(passedRect).toEqual({ left: 0, top: 0, width: 1280, height: 720 });

    // Only the 2 engaging ships should get telemetry cards
    expect(app._engagementBoxes.boxes.has('alpha')).toBe(true);
    expect(app._engagementBoxes.boxes.has('omega')).toBe(true);
    expect(app._engagementBoxes.boxes.has('gamma')).toBe(false);
    expect(boxContainer.children.length).toBe(2);
  });

  it('resets tracker, camera director, and boxes on lobby reset, tick jump back, and replay transitions', () => {
    const app = Object.create(SpectatorApp.prototype);
    app.renderer = {
      width: 1280,
      height: 720,
      clearEffects3D: vi.fn(),
      resetBsgReplayCamera: vi.fn(),
    };

    const trackerReset = vi.spyOn(app.engagementTracker, 'reset');
    const directorReset = vi.spyOn(app.cameraDirector, 'reset');
    const boxesClear = vi.spyOn(app.engagementBoxes, 'clear');

    // Initial playing snapshot at tick 100
    app.handleSnapshot({
      tick: 100,
      state: 'playing',
      ships: {
        alpha: { id: 'alpha', alliance: 'alpha', pos: { x: -500, y: 0, z: 0 }, hullHp: 1000 },
        omega: { id: 'omega', alliance: 'omega', pos: { x: 500, y: 0, z: 0 }, hullHp: 1000 },
      },
      events: [{ type: 'laser_fired', shipId: 'alpha', targetId: 'omega' }],
    });
    expect(trackerReset).toHaveBeenCalledTimes(0);

    // Tick jump back (100 -> 20) triggers full reset
    app.handleSnapshot({
      tick: 20,
      state: 'playing',
      ships: {
        alpha: { id: 'alpha', alliance: 'alpha', pos: { x: -500, y: 0, z: 0 }, hullHp: 1000 },
        omega: { id: 'omega', alliance: 'omega', pos: { x: 500, y: 0, z: 0 }, hullHp: 1000 },
      },
      events: [],
    });
    expect(trackerReset).toHaveBeenCalledTimes(1);
    expect(directorReset).toHaveBeenCalledTimes(1);
    expect(boxesClear).toHaveBeenCalledTimes(1);

    // Entering replay triggers full reset
    app.handleSnapshot({
      tick: 200,
      state: 'playing',
      replayActive: true,
      replayPass: 1,
      replayFrame: {
        frameIndex: 0,
        tick: 50,
        ships: {
          alpha: { id: 'alpha', alliance: 'alpha', pos: { x: -100, y: 0, z: 0 }, hullHp: 1000 },
          omega: { id: 'omega', alliance: 'omega', pos: { x: 100, y: 0, z: 0 }, hullHp: 50 },
        },
        events: [],
      },
      sector: {},
    });
    expect(trackerReset).toHaveBeenCalledTimes(2);
    expect(directorReset).toHaveBeenCalledTimes(2);
    expect(boxesClear).toHaveBeenCalledTimes(2);

    // Exiting replay triggers full reset
    app.handleSnapshot({
      tick: 210,
      state: 'gameover',
      winner: 'alpha',
      replayActive: false,
      ships: {
        alpha: { id: 'alpha', alliance: 'alpha', pos: { x: -100, y: 0, z: 0 }, hullHp: 1000 },
        omega: { id: 'omega', alliance: 'omega', pos: { x: 100, y: 0, z: 0 }, hullHp: 0, destroyed: true },
      },
      sector: {},
    });
    expect(trackerReset).toHaveBeenCalledTimes(3);
    expect(directorReset).toHaveBeenCalledTimes(3);
    expect(boxesClear).toHaveBeenCalledTimes(3);

    // Returning to lobby triggers full reset once, and repeated lobby snapshots do not re-reset
    app.handleSnapshot({ tick: 215, state: 'lobby', ships: {} });
    expect(trackerReset).toHaveBeenCalledTimes(4);
    expect(directorReset).toHaveBeenCalledTimes(4);
    expect(boxesClear).toHaveBeenCalledTimes(4);

    app.handleSnapshot({ tick: 217, state: 'lobby', ships: {} });
    expect(trackerReset).toHaveBeenCalledTimes(4);
  });

  it('formats alpha, omega, multi-alliance (gamma/delta/epsilon/zeta/raider), FFA ship name, and tie victor labels cleanly', () => {
    const label = { textContent: '' };
    const elMatchStatus = { querySelector: vi.fn(() => label) };
    const elVictorOverlay = { classList: { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() } };
    const elVictorTitle = { textContent: '' };
    const elVictorSubtitle = { textContent: '' };
    const elVictorBanner = { classList: { toggle: vi.fn() } };

    const app = Object.create(SpectatorApp.prototype);
    app.elMatchStatus = elMatchStatus;
    app.elVictorOverlay = elVictorOverlay;
    app.elVictorTitle = elVictorTitle;
    app.elVictorSubtitle = elVictorSubtitle;
    app.elVictorBanner = elVictorBanner;

    // 1. Alpha & Omega preserved
    app.updateMatchStatus({ state: 'gameover', winner: 'alpha' });
    app.updateVictorOverlay({ state: 'gameover', winner: 'alpha' });
    expect(label.textContent).toBe('VICTORY — UNS HYPERION');
    expect(elVictorTitle.textContent).toBe('VICTOR: UNS HYPERION');
    expect(elVictorSubtitle.textContent).toBe('TEAM ALPHA VICTORY');

    app.updateMatchStatus({ state: 'gameover', winner: 'omega' });
    app.updateVictorOverlay({ state: 'gameover', winner: 'omega' });
    expect(label.textContent).toBe('VICTORY — KRS VANGUARD');
    expect(elVictorTitle.textContent).toBe('VICTOR: KRS VANGUARD');
    expect(elVictorSubtitle.textContent).toBe('TEAM OMEGA VICTORY');

    // 2. Single-ship alliance (gamma) uses ship name & TEAM GAMMA VICTORY
    const gammaSnap = {
      state: 'gameover',
      winner: 'gamma',
      ships: {
        gamma: { id: 'gamma', alliance: 'gamma', name: 'UCS VALKYRIE', hullHp: 640, destroyed: false },
      },
    };
    app.updateMatchStatus(gammaSnap);
    app.updateVictorOverlay(gammaSnap);
    expect(label.textContent).toBe('VICTORY — UCS VALKYRIE');
    expect(elVictorTitle.textContent).toBe('VICTOR: UCS VALKYRIE');
    expect(elVictorSubtitle.textContent).toBe('TEAM GAMMA VICTORY');
    expect(elVictorBanner.classList.toggle).toHaveBeenCalledWith('victor-gamma', true);

    // 3. Multi-ship alliance (delta) falls back to alliance label when multiple ships belong to it
    const deltaSnap = {
      state: 'gameover',
      winner: 'delta',
      ships: {
        d1: { id: 'd1', alliance: 'delta', name: 'DELTA ONE', hullHp: 400 },
        d2: { id: 'd2', alliance: 'delta', name: 'DELTA TWO', hullHp: 300 },
      },
    };
    app.updateMatchStatus(deltaSnap);
    app.updateVictorOverlay(deltaSnap);
    expect(label.textContent).toBe('VICTORY — DELTA');
    expect(elVictorTitle.textContent).toBe('VICTOR: DELTA');
    expect(elVictorSubtitle.textContent).toBe('TEAM DELTA VICTORY');
    expect(elVictorBanner.classList.toggle).toHaveBeenCalledWith('victor-gamma', false);
    expect(elVictorBanner.classList.toggle).toHaveBeenCalledWith('victor-delta', true);

    // 4. Raider / epsilon / zeta alliances without ship metadata
    for (const alliance of ['epsilon', 'zeta', 'raider']) {
      const snap = { state: 'gameover', winner: alliance };
      app.updateMatchStatus(snap);
      app.updateVictorOverlay(snap);
      expect(label.textContent).toBe(`VICTORY — ${alliance.toUpperCase()}`);
      expect(elVictorTitle.textContent).toBe(`VICTOR: ${alliance.toUpperCase()}`);
      expect(elVictorSubtitle.textContent).toBe(`TEAM ${alliance.toUpperCase()} VICTORY`);
    }

    // 5. FFA winning ship by ship id
    const ffaSnap = {
      state: 'gameover',
      winner: 'ship_4',
      ships: {
        ship_4: { id: 'ship_4', name: 'USS DEFIANT', hullHp: 520, destroyed: false },
      },
    };
    app.updateMatchStatus(ffaSnap);
    app.updateVictorOverlay(ffaSnap);
    expect(label.textContent).toBe('VICTORY — USS DEFIANT');
    expect(elVictorTitle.textContent).toBe('VICTOR: USS DEFIANT');
    expect(elVictorSubtitle.textContent).toBe('USS DEFIANT VICTORY');

    // 6. Tie
    const tieSnap = { state: 'gameover', winner: 'tie' };
    app.updateMatchStatus(tieSnap);
    app.updateVictorOverlay(tieSnap);
    expect(label.textContent).toBe('MATCH CONCLUDED — TIE');
    expect(elVictorTitle.textContent).toBe('TIE');
    expect(elVictorSubtitle.textContent).toBe('MUTUAL DESTRUCTION — NO SURVIVORS');
  });

  it('precaches spectator-engagement.js, spectator-camera.js, and spectator-boxes.js in public/sw.js APP_SHELL_ASSETS', () => {
    const swSrc = fs.readFileSync(swPath, 'utf8');
    const match = swSrc.match(/const\s+APP_SHELL_ASSETS\s*=\s*\[([\s\S]*?)\];/);
    expect(match).not.toBeNull();
    const block = match[1];
    expect(block).toContain("'/js/spectator-engagement.js'");
    expect(block).toContain("'/js/spectator-camera.js'");
    expect(block).toContain("'/js/spectator-boxes.js'");
  });
});
