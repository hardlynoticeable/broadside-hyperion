/**
 * BROADSIDE HYPERION — Engineering drone repair prompt (flashing idle drones + soft tone).
 *
 * Covers the trigger rule, the "DRAG TO REPAIR SYSTEM" text swap, the static-layer key flag,
 * the once-per-beat tone and the SoundSynth voice. All data is made up.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ConduitGrid10x10 } from '../../src/systems/grid-10x10.js';
import {
  EngineerController,
  getDroneRepairPromptState,
  REPAIR_PROMPT_PERIOD_SEC,
} from '../../public/js/controls-engineer.js';
import { SoundSynth } from '../../public/js/sound-synth.js';

function createSpyCanvas(width = 1280, height = 820) {
  const state = { fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: 'left', textBaseline: 'alphabetic', shadowColor: '', shadowBlur: 0, globalAlpha: 1, globalCompositeOperation: 'source-over' };
  const stats = { shadowDraws: 0, texts: [] };
  const sd = () => { if (state.shadowBlur > 0) stats.shadowDraws++; };
  const ctx = {
    save: vi.fn(), restore: vi.fn(), clearRect: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(), arc: vi.fn(), translate: vi.fn(), setLineDash: vi.fn(), setTransform: vi.fn(),
    fillRect: vi.fn(sd), strokeRect: vi.fn(sd), fill: vi.fn(sd), stroke: vi.fn(sd), drawImage: vi.fn(sd),
    fillText: vi.fn((t) => { stats.texts.push(String(t)); sd(); }),
  };
  for (const k of Object.keys(state)) {
    Object.defineProperty(ctx, k, { get: () => state[k], set: (v) => { state[k] = v; } });
  }
  return { canvas: { width, height, getContext: () => ctx }, ctx, stats };
}

function makeController({ flakHealth = 40, drones, reactorOnline = true, snapState = 'playing', sound = null } = {}) {
  const grid = new ConduitGrid10x10('frigate', {});
  const pm = grid.solvePowerFlow();
  pm.reactorOnline = reactorOnline;
  const eng = new EngineerController({ isActive: true, sound });
  const ship = { hullClass: 'frigate', hullHp: 1000, weapons: { flakHealth } };
  eng.update(
    grid.serialize(),
    pm,
    drones ?? [
      { id: 1, state: 'idle' },
      { id: 2, state: 'idle' },
    ],
    ship
  );
  eng.latestSnapshot = { state: snapState };
  return eng;
}

describe('getDroneRepairPromptState (pure trigger)', () => {
  const systems = [{ key: 'weapons_flak' }, { key: 'main_drive' }];
  const run = (over = {}) =>
    getDroneRepairPromptState({
      drones: [{ id: 1, state: 'idle' }],
      externalSystems: systems,
      powerMap: { reactorOnline: true },
      isDisabled: () => false,
      getHealth: (k) => (k === 'weapons_flak' ? 50 : 100),
      ...over,
    });

  it('is off with no damage and on with damage and an idle drone', () => {
    expect(run({ getHealth: () => 100 }).active).toBe(false);
    const on = run();
    expect(on.active).toBe(true);
    expect(on.availableIds).toEqual([1]);
  });

  it('is off when the only damaged system already has a drone assigned', () => {
    const drones = [
      { id: 1, state: 'idle' },
      { id: 2, state: 'moving', targetType: 'subsystem', target: 'weapons_flak' },
    ];
    expect(run({ drones }).active).toBe(false);
    drones[1].state = 'repairing';
    expect(run({ drones }).active).toBe(false);
    // A drone on a different system does not cover the damaged one.
    drones[1].target = 'main_drive';
    expect(run({ drones }).active).toBe(true);
  });

  it('is off when the reactor is offline', () => {
    expect(run({ powerMap: { reactorOnline: false } }).active).toBe(false);
  });

  it('ignores disabled systems', () => {
    expect(run({ isDisabled: (k) => k === 'weapons_flak' }).active).toBe(false);
  });

  it('stalled and busy drones do not flash', () => {
    expect(run({ drones: [{ id: 1, state: 'idle', stalled: true }] }).active).toBe(false);
    expect(run({ drones: [{ id: 1, state: 'moving', target: 'main_drive' }] }).active).toBe(false);
    const s = run({
      drones: [{ id: 1, state: 'idle', stalled: true }, { id: 2, state: 'idle' }, { id: 3, state: 'returning' }],
    });
    expect(s.availableIds).toEqual([2]);
  });
});

describe('EngineerController repair prompt', () => {
  const origDocument = globalThis.document;
  afterEach(() => {
    globalThis.document = origDocument;
    if (origDocument === undefined) delete globalThis.document;
  });

  it('requires a live playing match and an unblocked seat', () => {
    expect(makeController()._getRepairPrompt().active).toBe(true);
    expect(makeController({ snapState: 'lobby' })._getRepairPrompt().active).toBe(false);
    expect(makeController({ snapState: 'gameover' })._getRepairPrompt().active).toBe(false);
    const eng = makeController();
    eng.latestSnapshot = { state: 'playing', replayActive: true };
    expect(eng._getRepairPrompt().active).toBe(false);
    const dead = makeController();
    dead.ship.destroyed = true;
    expect(dead._getRepairPrompt().active).toBe(false);
    expect(makeController({ reactorOnline: false })._getRepairPrompt().active).toBe(false);
  });

  it('swaps DRAG TO SYSTEM for DRAG TO REPAIR SYSTEM only on available drones while active', () => {
    const eng = makeController({
      drones: [
        { id: 1, state: 'idle' },
        { id: 2, state: 'idle', stalled: true },
        { id: 3, state: 'moving', targetType: 'subsystem', target: 'main_drive' },
      ],
    });
    const a = createSpyCanvas();
    eng.drawCornerDroneBoxes(a.ctx);
    expect(a.stats.texts.filter((t) => t === 'DRAG TO REPAIR SYSTEM')).toHaveLength(1);
    expect(a.stats.texts.filter((t) => t === 'DRAG TO SYSTEM')).toHaveLength(1);

    const calm = makeController({ flakHealth: 100 });
    const b = createSpyCanvas();
    calm.drawCornerDroneBoxes(b.ctx);
    expect(b.stats.texts).not.toContain('DRAG TO REPAIR SYSTEM');
    expect(b.stats.texts.filter((t) => t === 'DRAG TO SYSTEM')).toHaveLength(2);
  });

  it('static layer key changes when the prompt toggles', () => {
    const eng = makeController();
    const on = eng._computeStaticLayerKey(1280, 820);
    eng.latestSnapshot = { state: 'lobby' };
    const off = eng._computeStaticLayerKey(1280, 820);
    expect(on).not.toBe(off);
    eng.latestSnapshot = { state: 'playing' };
    // Animation time never enters the key.
    eng._animTime = 123.4;
    expect(eng._computeStaticLayerKey(1280, 820)).toBe(on);
  });

  function renderHarness(eng) {
    const main = createSpyCanvas();
    globalThis.document = {
      getElementById: (id) => (id === 'engineer-grid-canvas' ? main.canvas : null),
      createElement: vi.fn((tag) => (tag === 'canvas' ? createSpyCanvas().canvas : null)),
    };
    return main;
  }

  it('plays the tone once per 1.2 s beat, immediately on the first flash, with no shadowBlur', () => {
    const sound = { playDroneRepairPrompt: vi.fn() };
    const eng = makeController({ sound });
    const main = renderHarness(eng);
    const dt = 1 / 30;
    let t = 5.0;
    for (let i = 0; i < Math.round(3.9 * 30); i++) {
      eng._animTime = t;
      eng.renderCanvas();
      t += dt;
    }
    // Beats at +0, +1.2, +2.4, +3.6 s.
    expect(sound.playDroneRepairPrompt).toHaveBeenCalledTimes(4);
    expect(REPAIR_PROMPT_PERIOD_SEC).toBeCloseTo(1.2, 5);
    expect(main.stats.shadowDraws).toBe(0);
    // Repeated renders on the same frame never double fire.
    eng.renderCanvas();
    eng.renderCanvas();
    expect(sound.playDroneRepairPrompt).toHaveBeenCalledTimes(4);
  });

  it('makes no calls while inactive and replays immediately after the prompt turns off and on', () => {
    const sound = { playDroneRepairPrompt: vi.fn() };
    const eng = makeController({ flakHealth: 100, sound });
    renderHarness(eng);
    for (let i = 0; i < 90; i++) {
      eng._animTime = i / 30;
      eng.renderCanvas();
    }
    expect(sound.playDroneRepairPrompt).not.toHaveBeenCalled();

    eng.ship.weapons.flakHealth = 30;
    eng._animTime = 3.1;
    eng.renderCanvas();
    expect(sound.playDroneRepairPrompt).toHaveBeenCalledTimes(1);
    eng._animTime = 3.5;
    eng.renderCanvas();
    expect(sound.playDroneRepairPrompt).toHaveBeenCalledTimes(1);

    eng.ship.weapons.flakHealth = 100;
    eng._animTime = 3.6;
    eng.renderCanvas();
    eng.ship.weapons.flakHealth = 30;
    eng._animTime = 3.7;
    eng.renderCanvas();
    expect(sound.playDroneRepairPrompt).toHaveBeenCalledTimes(2);
  });

  it('is silent for an inactive controller or a missing sound', () => {
    const sound = { playDroneRepairPrompt: vi.fn() };
    const eng = makeController({ sound });
    eng.isActive = false;
    renderHarness(eng);
    eng.renderCanvas();
    expect(sound.playDroneRepairPrompt).not.toHaveBeenCalled();
    const noSound = makeController();
    renderHarness(noSound);
    expect(() => noSound.renderCanvas()).not.toThrow();
  });
});

describe('SoundSynth.playDroneRepairPrompt', () => {
  function fakeAudio() {
    const oscs = [];
    const gains = [];
    const mkParam = () => ({
      setValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(),
    });
    const ctx = {
      currentTime: 10,
      destination: {},
      createOscillator: vi.fn(() => {
        const o = { type: '', frequency: mkParam(), connect: vi.fn(), start: vi.fn(), stop: vi.fn() };
        oscs.push(o);
        return o;
      }),
      createGain: vi.fn(() => {
        const g = { gain: mkParam(), connect: vi.fn() };
        gains.push(g);
        return g;
      }),
    };
    return { ctx, oscs, gains };
  }

  function makeSynth(ctx) {
    const synth = Object.create(SoundSynth.prototype);
    synth.initContext = () => ctx;
    synth.dest = () => ctx.destination;
    synth.muted = false;
    return synth;
  }

  it('plays a soft two-partial sine ping, honours mute and never stacks', () => {
    const a = fakeAudio();
    const synth = makeSynth(a.ctx);
    expect(synth.playDroneRepairPrompt()).toBe(true);
    expect(a.oscs).toHaveLength(2);
    expect(a.oscs.every((o) => o.type === 'sine')).toBe(true);
    expect(a.oscs[0].frequency.setValueAtTime).toHaveBeenCalledWith(740, 10);
    expect(a.oscs[1].frequency.setValueAtTime).toHaveBeenCalledWith(1110, 10);
    const peak = a.gains[0].gain.linearRampToValueAtTime.mock.calls[0];
    expect(peak[0]).toBeLessThanOrEqual(0.06);
    expect(peak[1]).toBeCloseTo(10.01, 5);

    // Still sounding: a second call is ignored.
    a.ctx.currentTime = 10.1;
    expect(synth.playDroneRepairPrompt()).toBe(false);
    expect(a.oscs).toHaveLength(2);
    // After the envelope ends it plays again.
    a.ctx.currentTime = 11.3;
    expect(synth.playDroneRepairPrompt()).toBe(true);
    expect(a.oscs).toHaveLength(4);

    synth.muted = true;
    a.ctx.currentTime = 20;
    expect(synth.playDroneRepairPrompt()).toBe(false);
  });

  it('is headless safe without an audio context', () => {
    const synth = Object.create(SoundSynth.prototype);
    synth.initContext = () => null;
    expect(synth.playDroneRepairPrompt()).toBe(false);
  });
});
