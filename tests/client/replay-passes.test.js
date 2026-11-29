/**
 * 3-pass instant replay transitions for BroadsideClient and SpectatorApp:
 * - Pass transitions (1 -> 2 -> 3 -> inactive) reset interpolator, frame/audio dedupe, carry events, and camera state
 * - Asteroid revival at pass start (stickyDestroyed: false) and re-destruction on exact frame
 * - Camera pass banner text (CAMERA N/M vs FINAL IMPACT fallback)
 * - Frame-0 audio & render event replay on 1-frame and multi-frame replays across passes
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { BroadsideClient } from '../../public/js/main.js';
import { SpectatorApp } from '../../public/js/spectator.js';

const saved = {};
function stubGlobals(elements = {}, selectors = {}) {
  for (const k of ['window', 'document', 'WebSocket', 'requestAnimationFrame']) {
    saved[k] = globalThis[k];
  }
  globalThis.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    location: { protocol: 'http:', host: 'localhost:3000' },
  };
  globalThis.document = {
    getElementById: (id) => elements[id] || null,
    querySelector: (sel) => selectors[sel] || null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    body: { classList: { add() {}, remove() {}, toggle() {}, contains: () => false } },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const k of Object.keys(saved)) {
    if (saved[k] === undefined) delete globalThis[k];
    else globalThis[k] = saved[k];
    delete saved[k];
  }
});

const mkClassList = () => {
  const set = new Set();
  return {
    add: vi.fn((...c) => c.forEach(x => set.add(x))),
    remove: vi.fn((...c) => c.forEach(x => set.delete(x))),
    toggle: vi.fn((c, force) => {
      if (force === undefined) {
        if (set.has(c)) set.delete(c); else set.add(c);
      } else if (force) set.add(c);
      else set.delete(c);
    }),
    contains: (c) => set.has(c),
  };
};

const mkShip = (id, x, destroyed = false) => ({
  id,
  team: id,
  pos: { x, y: 0, z: 0 },
  vel: { x: 0, y: 0, z: 0 },
  angle: 0,
  pitch: 0,
  rollAngle: 0,
  hyperspace: { state: 'ready', charge: 0 },
  wormhole: { state: 'idle', transitCount: 0 },
  shields: { online: { fore: true, aft: true, port: true, starboard: true } },
  destroyed,
  hullHp: destroyed ? 0 : 1000,
});

function mkReplaySnap(opts = {}) {
  const { frameIndex = 0, destroyedAsteroidIds = [], events = [], replayActive = true, asteroids = null } = opts;
  const pass = 'pass' in opts ? opts.pass : 1;
  const totalPasses = 'totalPasses' in opts ? opts.totalPasses : 3;
  return {
    state: 'gameover',
    winner: 'alpha',
    tick: 500,
    replayActive,
    replayComplete: !replayActive,
    ...(pass !== undefined ? { replayPass: pass } : {}),
    ...(totalPasses !== undefined ? { replayTotalPasses: totalPasses } : {}),
    replayProgress: frameIndex === 0 ? 0 : 1,
    events: [],
    players: [],
    ships: { alpha: mkShip('alpha', -100), omega: mkShip('omega', 100, true) },
    projectiles: [],
    sector: {
      arenaRadius: 5250,
      asteroids: asteroids || [
        { id: 'ast_1', pos: { x: 200, y: 0, z: 0 }, radius: 80, destroyed: true },
        { id: 'ast_2', pos: { x: -200, y: 0, z: 0 }, radius: 60, destroyed: false },
      ],
      asteroidFragments: [],
      dynamicDebrisChunks: [],
      debrisChunks: [],
    },
    replayFrame: replayActive
      ? {
          frameIndex,
          tick: 400 + frameIndex * 2,
          slowMoActive: true,
          ships: { alpha: mkShip('alpha', -100 + frameIndex * 10), omega: mkShip('omega', 100 - frameIndex * 10) },
          projectiles: [],
          events,
          destroyedAsteroidIds,
        }
      : null,
  };
}

describe('BroadsideClient 3-pass instant replay', () => {
  it('resets interpolator, frame/audio dedupe, carry events, and updates banner across pass 1 -> 2 -> 3 -> inactive', () => {
    const labelEl = { textContent: '' };
    const bannerEl = {
      classList: mkClassList(),
      querySelector: vi.fn((sel) => (sel === '.replay-banner-label' ? labelEl : null)),
    };
    const fillEl = { style: { width: '0%' } };
    stubGlobals(
      { 'replay-hud-banner': bannerEl, 'replay-progress-fill': fillEl },
      { '.replay-banner-label': labelEl },
    );

    const client = new BroadsideClient({ wsUrl: 'ws://127.0.0.1:9999/ws', autoConnect: false, bindDOM: false, autoStartLoop: false });
    client.team = 'alpha';
    const playShipExplosion = vi.fn();
    client.sound.playShipExplosion = playShipExplosion;
    const resetSpy = vi.spyOn(client.replayInterpolator, 'reset');

    // Pass 1, frame 0 -> frame 5 (killing_blow)
    const p1f0 = mkReplaySnap({ pass: 1, totalPasses: 3, frameIndex: 0, destroyedAsteroidIds: [] });
    client.handleSnapshot(p1f0);
    expect(labelEl.textContent).toBe('INSTANT REPLAY — CAMERA 1/3');
    expect(resetSpy).toHaveBeenCalledTimes(1);
    expect(client._lastReplayPass).toBe(1);

    const p1f5 = mkReplaySnap({
      pass: 1,
      totalPasses: 3,
      frameIndex: 5,
      destroyedAsteroidIds: ['ast_1'],
      events: [{ type: 'killing_blow', shipId: 'omega', victimId: 'omega', pos: { x: 100, y: 0 } }],
    });
    client.handleSnapshot(p1f5);
    expect(playShipExplosion).toHaveBeenCalledTimes(1);
    expect(client._lastReplayAudioFrameIndex).toBe(5);
    client._lastReplayFrameIndex = 5;
    client._replayCamInitialized = true;
    client._carryRenderEvents = [{ type: 'stale_pass1' }];
    client._lastReplayInterpFrame = '1:5';

    // Transition to Pass 2, frame 0
    const p2f0 = mkReplaySnap({ pass: 2, totalPasses: 3, frameIndex: 0, destroyedAsteroidIds: [] });
    // Inspect state right as updateReplayBanner transitions
    const updateSpy = vi.spyOn(client, 'updateReplayBanner');
    client.handleSnapshot(p2f0);
    expect(updateSpy).toHaveBeenCalled();
    expect(labelEl.textContent).toBe('INSTANT REPLAY — CAMERA 2/3');
    expect(resetSpy).toHaveBeenCalledTimes(2);
    expect(client._lastReplayPass).toBe(2);
    expect(client._lastReplayFrameIndex).toBe(-1);
    expect(client._replayCamInitialized).toBe(false);
    expect(client._carryRenderEvents).toEqual([]);
    expect(client._lastReplayInterpFrame).toBeUndefined();

    // Pass 2 frame 5 replays killing_blow audio
    client.handleSnapshot(mkReplaySnap({
      pass: 2,
      totalPasses: 3,
      frameIndex: 5,
      destroyedAsteroidIds: ['ast_1'],
      events: [{ type: 'killing_blow', shipId: 'omega', victimId: 'omega', pos: { x: 100, y: 0 } }],
    }));
    expect(playShipExplosion).toHaveBeenCalledTimes(2);

    // Transition to Pass 3, frame 0
    client.handleSnapshot(mkReplaySnap({ pass: 3, totalPasses: 3, frameIndex: 0, destroyedAsteroidIds: [] }));
    expect(labelEl.textContent).toBe('INSTANT REPLAY — CAMERA 3/3');
    expect(resetSpy).toHaveBeenCalledTimes(3);
    expect(client._lastReplayPass).toBe(3);

    // Pass 3 frame 5 replays killing_blow audio
    client.handleSnapshot(mkReplaySnap({
      pass: 3,
      totalPasses: 3,
      frameIndex: 5,
      events: [{ type: 'killing_blow', shipId: 'omega', victimId: 'omega', pos: { x: 100, y: 0 } }],
    }));
    expect(playShipExplosion).toHaveBeenCalledTimes(3);

    // Transition to inactive
    client.handleSnapshot(mkReplaySnap({ pass: 3, totalPasses: 3, replayActive: false }));
    expect(client._wasReplayActive).toBe(false);
    expect(client._lastReplayPass).toBe(0);
    expect(bannerEl.classList.contains('hidden')).toBe(true);
    expect(labelEl.textContent).toBe('INSTANT REPLAY — FINAL IMPACT');
  });

  it('keeps INSTANT REPLAY — FINAL IMPACT when replayTotalPasses is omitted and replays 1-frame killing_blow audio on every pass', () => {
    const labelEl = { textContent: '' };
    const bannerEl = {
      classList: mkClassList(),
      querySelector: vi.fn((sel) => (sel === '.replay-banner-label' ? labelEl : null)),
    };
    stubGlobals({ 'replay-hud-banner': bannerEl }, { '.replay-banner-label': labelEl });

    const client = new BroadsideClient({ wsUrl: 'ws://127.0.0.1:9999/ws', autoConnect: false, bindDOM: false, autoStartLoop: false });
    client.team = 'alpha';
    const playShipExplosion = vi.fn();
    client.sound.playShipExplosion = playShipExplosion;

    // Legacy snapshot without replayTotalPasses keeps FINAL IMPACT
    client.updateReplayBanner(mkReplaySnap({ pass: 1, totalPasses: undefined, frameIndex: 0 }));
    expect(labelEl.textContent).toBe('INSTANT REPLAY — FINAL IMPACT');

    // Reset to non-replay then test 1-frame (frameIndex: 0) across 3 passes
    client.updateReplayBanner(mkReplaySnap({ replayActive: false }));

    const kbEvent = [{ type: 'killing_blow', shipId: 'omega', victimId: 'omega', pos: { x: 100, y: 0 } }];
    client.handleSnapshot(mkReplaySnap({ pass: 1, totalPasses: 3, frameIndex: 0, events: kbEvent }));
    // Duplicate snapshot of Pass 1 frame 0 must NOT double-trigger audio
    client.handleSnapshot(mkReplaySnap({ pass: 1, totalPasses: 3, frameIndex: 0, events: kbEvent }));
    expect(playShipExplosion).toHaveBeenCalledTimes(1);

    // Pass 2 frame 0 triggers audio again
    client.handleSnapshot(mkReplaySnap({ pass: 2, totalPasses: 3, frameIndex: 0, events: kbEvent }));
    expect(playShipExplosion).toHaveBeenCalledTimes(2);

    // Pass 3 frame 0 triggers audio again
    client.handleSnapshot(mkReplaySnap({ pass: 3, totalPasses: 3, frameIndex: 0, events: kbEvent }));
    expect(playShipExplosion).toHaveBeenCalledTimes(3);
  });

  it('startLoop resets replayInterpolator on pass changes, pushes 1-frame passes cleanly, and revives asteroids at pass 2 frame 0', () => {
    let loopCb = null;
    stubGlobals();
    globalThis.requestAnimationFrame = (cb) => { loopCb = cb; return 1; };

    const client = new BroadsideClient({ wsUrl: 'ws://127.0.0.1:9999/ws', autoConnect: false, bindDOM: false, autoStartLoop: false });
    client.team = 'alpha';
    client.running = true;
    const render = vi.fn();
    client.renderer = { render, width: 1280, height: 720, canvas: null };
    const pushSpy = vi.spyOn(client.replayInterpolator, 'push');
    const resetSpy = vi.spyOn(client.replayInterpolator, 'reset');

    client.startLoop();

    // Pass 1 frame 0 (asteroid ast_1 intact in replayFrame, though destroyed in live sector)
    client.currentSnapshot = mkReplaySnap({
      pass: 1,
      totalPasses: 3,
      frameIndex: 0,
      destroyedAsteroidIds: [],
      events: [{ type: 'laser_fired', shipId: 'alpha' }],
    });
    loopCb(1000);
    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect(render.mock.calls[0][0].sector.asteroids.find(a => a.id === 'ast_1').destroyed).toBe(false);
    expect(render.mock.calls[0][0].events).toHaveLength(1);

    // Pass 1 frame 1 destroys ast_1
    client.currentSnapshot = mkReplaySnap({
      pass: 1,
      totalPasses: 3,
      frameIndex: 1,
      destroyedAsteroidIds: ['ast_1'],
      events: [],
    });
    loopCb(1033);
    expect(pushSpy).toHaveBeenCalledTimes(2);
    expect(render.mock.calls[1][0].sector.asteroids.find(a => a.id === 'ast_1').destroyed).toBe(true);

    // Pass 2 frame 0: interpolator resets, frame 0 pushes again, and ast_1 is revived!
    client.currentSnapshot = mkReplaySnap({
      pass: 2,
      totalPasses: 3,
      frameIndex: 0,
      destroyedAsteroidIds: [],
      events: [{ type: 'laser_fired', shipId: 'alpha' }],
    });
    loopCb(1066);
    expect(resetSpy).toHaveBeenCalledTimes(2); // once entering replay, once on pass 1 -> 2
    expect(pushSpy).toHaveBeenCalledTimes(3);
    expect(client._lastReplayInterpFrame).toBe('2:0');
    expect(render.mock.calls[2][0].sector.asteroids.find(a => a.id === 'ast_1').destroyed).toBe(false);
    expect(render.mock.calls[2][0].events).toHaveLength(1);

    // Pass 3 frame 0 (1-frame test transition from Pass 2 frame 0 directly to Pass 3 frame 0)
    client.currentSnapshot = mkReplaySnap({
      pass: 3,
      totalPasses: 3,
      frameIndex: 0,
      destroyedAsteroidIds: [],
      events: [{ type: 'killing_blow', shipId: 'omega' }],
    });
    loopCb(1100);
    expect(resetSpy).toHaveBeenCalledTimes(3);
    expect(pushSpy).toHaveBeenCalledTimes(4);
    expect(client._lastReplayInterpFrame).toBe('3:0');
    expect(render.mock.calls[3][0].events).toHaveLength(1);

    client.running = false;
  });
});

describe('SpectatorApp 3-pass instant replay', () => {
  function createSpectator() {
    stubGlobals();
    const statusLabel = { textContent: '' };
    const elMatchStatus = { querySelector: vi.fn((sel) => (sel === '.status-label' ? statusLabel : null)) };
    const elReplayBanner = { classList: mkClassList(), textContent: '' };
    const elKillCam = { classList: mkClassList() };
    const elVictorOverlay = { classList: mkClassList() };
    const btnStartDemo = { classList: mkClassList(), textContent: '' };
    const renderer = {
      width: 1280,
      height: 720,
      render: vi.fn(),
      clearEffects3D: vi.fn(),
      resetBsgReplayCamera: vi.fn(),
    };
    const app = new SpectatorApp({ renderer, connectWebSocket: false });
    app.elMatchStatus = elMatchStatus;
    app.elReplayBanner = elReplayBanner;
    app.elKillCam = elKillCam;
    app.elVictorOverlay = elVictorOverlay;
    app.btnStartDemo = btnStartDemo;
    return { app, renderer, statusLabel, elReplayBanner };
  }

  it('resets effects, BSG camera, interpolator, and frame-0 event dedupe across pass 1 -> 2 -> 3 -> inactive', () => {
    const { app, renderer, statusLabel, elReplayBanner } = createSpectator();
    const interpResetSpy = vi.spyOn(app.replayInterpolator, 'reset');
    const interpPushSpy = vi.spyOn(app.replayInterpolator, 'push');

    // Pass 1, frame 0
    const p1f0 = mkReplaySnap({
      pass: 1,
      totalPasses: 3,
      frameIndex: 0,
      destroyedAsteroidIds: [],
      events: [{ type: 'killing_blow', victimId: 'omega', pos: { x: 100, y: 0 } }],
    });
    app.handleSnapshot(p1f0);
    expect(renderer.clearEffects3D).toHaveBeenCalledTimes(1);
    expect(renderer.resetBsgReplayCamera).toHaveBeenCalledTimes(0);
    expect(interpResetSpy).toHaveBeenCalledTimes(1);
    expect(elReplayBanner.textContent).toBe('INSTANT REPLAY — CAMERA 1/3');
    expect(statusLabel.textContent).toBe('INSTANT REPLAY — CAMERA 1/3');

    app.renderLoop();
    expect(renderer.render).toHaveBeenCalledTimes(1);
    expect(renderer.render.mock.calls[0][0].events).toHaveLength(1);
    expect(interpPushSpy).toHaveBeenCalledTimes(1);

    // Same frame again at 60Hz -> events deduplicated
    app.renderLoop();
    expect(renderer.render).toHaveBeenCalledTimes(2);
    expect(renderer.render.mock.calls[1][0].events).toEqual([]);
    expect(interpPushSpy).toHaveBeenCalledTimes(1);

    // Pass 1, frame 2 destroys ast_1
    app.handleSnapshot(mkReplaySnap({
      pass: 1,
      totalPasses: 3,
      frameIndex: 2,
      destroyedAsteroidIds: ['ast_1'],
      events: [{ type: 'asteroid_destroyed', id: 'ast_1' }],
    }));
    app.renderLoop();
    expect(renderer.render.mock.calls[2][0].sector.asteroids.find(a => a.id === 'ast_1').destroyed).toBe(true);
    app._carryRenderEvents = [{ type: 'stale_carry' }];

    // Pass 2, frame 0 -> clears effects, resets BSG camera, resets interpolator, revives ast_1, fires frame 0 events!
    app.handleSnapshot(mkReplaySnap({
      pass: 2,
      totalPasses: 3,
      frameIndex: 0,
      destroyedAsteroidIds: [],
      events: [{ type: 'killing_blow', victimId: 'omega', pos: { x: 100, y: 0 } }],
    }));
    expect(renderer.clearEffects3D).toHaveBeenCalledTimes(2);
    expect(renderer.resetBsgReplayCamera).toHaveBeenCalledTimes(1);
    expect(interpResetSpy).toHaveBeenCalledTimes(2);
    expect(app._lastRenderReplayFrameIndex).toBe(-1);
    expect(app._carryRenderEvents).toEqual([]);
    expect(elReplayBanner.textContent).toBe('INSTANT REPLAY — CAMERA 2/3');
    expect(statusLabel.textContent).toBe('INSTANT REPLAY — CAMERA 2/3');

    app.renderLoop();
    expect(renderer.render).toHaveBeenCalledTimes(4);
    expect(renderer.render.mock.calls[3][0].events).toHaveLength(1);
    expect(renderer.render.mock.calls[3][0].sector.asteroids.find(a => a.id === 'ast_1').destroyed).toBe(false);
    expect(interpPushSpy).toHaveBeenCalledTimes(3);

    // Pass 2, frame 2 re-destroys ast_1
    app.handleSnapshot(mkReplaySnap({
      pass: 2,
      totalPasses: 3,
      frameIndex: 2,
      destroyedAsteroidIds: ['ast_1'],
      events: [],
    }));
    app.renderLoop();
    expect(renderer.render.mock.calls[4][0].sector.asteroids.find(a => a.id === 'ast_1').destroyed).toBe(true);

    // Pass 3, frame 0 (also tests direct 1-frame jump when frameIndex is 0)
    app.handleSnapshot(mkReplaySnap({
      pass: 3,
      totalPasses: 3,
      frameIndex: 0,
      destroyedAsteroidIds: [],
      events: [{ type: 'laser_fired', shipId: 'alpha' }],
    }));
    expect(renderer.clearEffects3D).toHaveBeenCalledTimes(3);
    expect(renderer.resetBsgReplayCamera).toHaveBeenCalledTimes(2);
    expect(interpResetSpy).toHaveBeenCalledTimes(3);
    expect(elReplayBanner.textContent).toBe('INSTANT REPLAY — CAMERA 3/3');
    expect(statusLabel.textContent).toBe('INSTANT REPLAY — CAMERA 3/3');

    app.renderLoop();
    expect(renderer.render.mock.calls[5][0].events).toHaveLength(1);
    expect(renderer.render.mock.calls[5][0].sector.asteroids.find(a => a.id === 'ast_1').destroyed).toBe(false);

    // Transition to inactive
    app.handleSnapshot(mkReplaySnap({ pass: 3, totalPasses: 3, replayActive: false }));
    expect(renderer.resetBsgReplayCamera).toHaveBeenCalledTimes(3);
    expect(app._wasReplayActive).toBe(false);
    expect(app._lastReplayPass).toBe(0);
    expect(elReplayBanner.classList.contains('hidden')).toBe(true);
    expect(elReplayBanner.textContent).toBe('INSTANT REPLAY — FINAL IMPACT');
  });

  it('preserves INSTANT REPLAY — FINAL IMPACT when replayTotalPasses is omitted', () => {
    const { app, statusLabel, elReplayBanner } = createSpectator();
    app.handleSnapshot(mkReplaySnap({ pass: undefined, totalPasses: undefined, frameIndex: 0 }));
    expect(statusLabel.textContent).toBe('INSTANT REPLAY — FINAL IMPACT');
    expect(elReplayBanner.textContent).toBe('INSTANT REPLAY — FINAL IMPACT');
  });
});
