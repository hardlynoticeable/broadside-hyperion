/**
 * BROADSIDE HYPERION — Black Hole Wormhole audio, HUD banner & markup tests (Phase 25 / WI-3).
 *
 * Verifies headless-safe wormhole SoundSynth methods, event routing through
 * playWeaponEventSound, the all-crew transit / ejection banner (updateWormholeUI),
 * and the #wormhole-transit-banner markup in public/index.html.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { SoundSynth, BroadsideClient } from '../../public/js/main.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, '../../public');

const EMOJI_PATTERN = /\p{Extended_Pictographic}/u;

/**
 * Builds a minimal DOM stub that tracks the banner's class list and text.
 */
function createBannerDom() {
  const classes = new Set(['hidden']);
  const banner = {
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
    },
  };
  const text = { textContent: '' };
  const elements = {
    'wormhole-transit-banner': banner,
    'wormhole-banner-text': text,
  };
  return {
    classes,
    text,
    doc: {
      getElementById: (id) => elements[id] ?? null,
    },
  };
}

function transitShip(overrides = {}) {
  return {
    destroyed: false,
    vel: { x: 100, y: 0, z: 0 },
    wormhole: {
      state: 'transit',
      timer: 0.5,
      duration: 4.5,
      transitCount: 0,
      exitSpeed: 0,
      ...overrides,
    },
  };
}

describe('Phase 25: Wormhole audio, HUD banner & markup', () => {
  const origDocument = globalThis.document;

  afterEach(() => {
    globalThis.document = origDocument;
  });

  it('SoundSynth wormhole methods exist and are headless-safe', () => {
    const sound = new SoundSynth();
    expect(typeof sound.playWormholeEnter).toBe('function');
    expect(typeof sound.playWormholeExit).toBe('function');
    expect(() => sound.playWormholeEnter()).not.toThrow();
    expect(() => sound.playWormholeExit()).not.toThrow();
    expect(sound.playWormholeEnter()).toBe(false);
    expect(sound.playWormholeExit()).toBe(false);
    expect(() => sound.stopAllLoops()).not.toThrow();
  });

  it('SoundSynth wormhole methods build one-shot nodes against a mock AudioContext', () => {
    const createParam = () => ({
      value: 0,
      setValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(),
    });
    const createNode = () => ({
      type: '',
      frequency: createParam(),
      gain: createParam(),
      Q: createParam(),
      buffer: null,
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    });
    const oscillators = [];
    const ctx = {
      currentTime: 0,
      sampleRate: 8000,
      destination: {},
      state: 'running',
      createOscillator: vi.fn(() => { const n = createNode(); oscillators.push(n); return n; }),
      createGain: vi.fn(() => createNode()),
      createBiquadFilter: vi.fn(() => createNode()),
      createBufferSource: vi.fn(() => createNode()),
      createBuffer: vi.fn((ch, len) => ({ getChannelData: () => new Float32Array(len) })),
    };

    const sound = new SoundSynth();
    sound.ctx = ctx;
    sound.unlocked = true;

    expect(sound.playWormholeEnter()).toBe(true);
    // Groan saws + LFO, sub-bass, tremolo LFO, and two shimmer sines
    expect(oscillators.length).toBe(8);
    oscillators.forEach((osc) => {
      expect(osc.start).toHaveBeenCalled();
      expect(osc.stop).toHaveBeenCalled();
    });

    oscillators.length = 0;
    expect(sound.playWormholeExit()).toBe(true);
    // Drop and chirp
    expect(oscillators.length).toBe(2);
    expect(oscillators[1].frequency.exponentialRampToValueAtTime).toHaveBeenCalledWith(2400, expect.any(Number));
  });

  it('playWeaponEventSound routes wormhole_enter and wormhole_exit to the matching SoundSynth methods', () => {
    const client = Object.create(BroadsideClient.prototype);
    client.team = 'alpha';
    client.sound = {
      playAtVolume: vi.fn((volume, fn) => fn()),
      playWormholeEnter: vi.fn(() => true),
      playWormholeExit: vi.fn(() => true),
    };

    client.playWeaponEventSound({ type: 'wormhole_enter', shipId: 'alpha' });
    expect(client.sound.playWormholeEnter).toHaveBeenCalledTimes(1);
    expect(client.sound.playWormholeExit).not.toHaveBeenCalled();

    client.playWeaponEventSound({ type: 'wormhole_exit', shipId: 'omega' });
    expect(client.sound.playWormholeExit).toHaveBeenCalledTimes(1);
    // Enemy ship event plays at reduced volume
    expect(client.sound.playAtVolume).toHaveBeenLastCalledWith(0.35, expect.any(Function));
  });

  it('updateWormholeUI is a headless-safe no-op without a document', () => {
    const client = new BroadsideClient({ wsUrl: 'ws://127.0.0.1:9999/ws', autoStartLoop: false });
    delete globalThis.document;
    expect(() => client.updateWormholeUI(transitShip(), 'playing')).not.toThrow();
  });

  it('updateWormholeUI is a no-op when the banner element is missing', () => {
    const client = new BroadsideClient({ wsUrl: 'ws://127.0.0.1:9999/ws', autoStartLoop: false });
    globalThis.document = { getElementById: () => null };
    expect(() => client.updateWormholeUI(transitShip(), 'playing')).not.toThrow();
    expect(() => client.updateWormholeUI(null, 'playing')).not.toThrow();
  });

  it('updateWormholeUI shows transit countdown only while transiting in playing phase', () => {
    const client = new BroadsideClient({ wsUrl: 'ws://127.0.0.1:9999/ws', autoStartLoop: false });
    const dom = createBannerDom();
    globalThis.document = dom.doc;

    client.updateWormholeUI(transitShip({ timer: 0.5 }), 'playing', 1000);
    expect(dom.classes.has('hidden')).toBe(false);
    expect(dom.text.textContent).toBe('WORMHOLE TRANSIT — EXIT IN 4.0s');

    // Hidden in lobby, gameover, replay, and when destroyed
    for (const phase of ['lobby', 'gameover', 'replay']) {
      client.updateWormholeUI(transitShip(), phase, 1000);
      expect(dom.classes.has('hidden')).toBe(true);
    }
    client.updateWormholeUI({ ...transitShip(), destroyed: true }, 'playing', 1000);
    expect(dom.classes.has('hidden')).toBe(true);

    // Hidden when not in transit
    client.updateWormholeUI({ vel: {}, wormhole: { state: 'idle', transitCount: 0 } }, 'playing', 1000);
    expect(dom.classes.has('hidden')).toBe(true);
  });

  it('updateWormholeUI flashes EJECTED speed for 2.5s after transitCount increases', () => {
    const client = new BroadsideClient({ wsUrl: 'ws://127.0.0.1:9999/ws', autoStartLoop: false });
    const dom = createBannerDom();
    globalThis.document = dom.doc;

    // Seed the transit counter, then complete a transit
    client.updateWormholeUI({ vel: {}, wormhole: { state: 'idle', transitCount: 0 } }, 'playing', 0);
    const exitedShip = {
      destroyed: false,
      vel: { x: 0, y: 0, z: 0 },
      wormhole: { state: 'idle', transitCount: 1, exitSpeed: 642.4 },
    };

    client.updateWormholeUI(exitedShip, 'playing', 5000);
    expect(dom.classes.has('hidden')).toBe(false);
    expect(dom.classes.has('wormhole-banner-ejected')).toBe(true);
    expect(dom.text.textContent).toBe('EJECTED — 642 M/S');

    client.updateWormholeUI(exitedShip, 'playing', 7400);
    expect(dom.classes.has('hidden')).toBe(false);

    client.updateWormholeUI(exitedShip, 'playing', 7600);
    expect(dom.classes.has('hidden')).toBe(true);
  });

  it('wormhole banner text contains no emoji characters', () => {
    const client = new BroadsideClient({ wsUrl: 'ws://127.0.0.1:9999/ws', autoStartLoop: false });
    const dom = createBannerDom();
    globalThis.document = dom.doc;

    client.updateWormholeUI(transitShip(), 'playing', 1000);
    expect(EMOJI_PATTERN.test(dom.text.textContent)).toBe(false);

    client.updateWormholeUI({ vel: { x: 3 }, wormhole: { state: 'idle', transitCount: 1, exitSpeed: 0 } }, 'playing', 1000);
    expect(EMOJI_PATTERN.test(dom.text.textContent)).toBe(false);
  });

  it('index.html contains the wormhole transit banner and text element without emoji', () => {
    const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
    expect(html).toContain('id="wormhole-transit-banner"');
    expect(html).toContain('id="wormhole-banner-text"');

    const start = html.indexOf('id="wormhole-transit-banner"');
    const end = html.indexOf('</div>', html.indexOf('id="wormhole-banner-text"'));
    const bannerMarkup = html.slice(start, end);
    expect(EMOJI_PATTERN.test(bannerMarkup)).toBe(false);
  });
});

/**
 * Mock AudioContext for playShipExplosion. Every created node is logged in creation order
 * so tests can inspect automation and pair crash filters with their gain stages.
 */
function createExplosionContext({ compressor = true, waveshaper = true, convolver = true } = {}) {
  const createParam = () => ({
    value: 0,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
    setTargetAtTime: vi.fn(),
  });
  const created = [];
  const makeNode = (kind) => {
    const node = {
      kind,
      type: '',
      frequency: createParam(),
      gain: createParam(),
      Q: createParam(),
      threshold: createParam(),
      knee: createParam(),
      ratio: createParam(),
      attack: createParam(),
      release: createParam(),
      buffer: null,
      curve: null,
      oversample: 'none',
      loop: false,
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    };
    created.push(node);
    return node;
  };
  const ctx = {
    currentTime: 0,
    sampleRate: 8000,
    destination: {},
    state: 'running',
    createOscillator: vi.fn(() => makeNode('osc')),
    createGain: vi.fn(() => makeNode('gain')),
    createBiquadFilter: vi.fn(() => makeNode('filter')),
    createBufferSource: vi.fn(() => makeNode('source')),
    createBuffer: vi.fn((ch, len) => ({ numberOfChannels: ch, getChannelData: () => new Float32Array(len) })),
  };
  if (compressor) {
    ctx.createDynamicsCompressor = vi.fn(() => makeNode('compressor'));
  }
  if (waveshaper) {
    ctx.createWaveShaper = vi.fn(() => makeNode('waveshaper'));
  }
  if (convolver) {
    ctx.createConvolver = vi.fn(() => makeNode('convolver'));
  }
  return { ctx, created };
}

describe('Ship explosion audio (playShipExplosion)', () => {
  it('routes every oscillator and source (including the sub rumble) through to the destination', () => {
    const combos = [];
    for (const compressor of [true, false]) {
      for (const waveshaper of [true, false]) {
        for (const convolver of [true, false]) combos.push({ compressor, waveshaper, convolver });
      }
    }
    for (const combo of combos) {
      const { ctx, created } = createExplosionContext(combo);
      const sound = new SoundSynth();
      sound.ctx = ctx;
      sound.unlocked = true;
      expect(sound.playShipExplosion()).toBe(true);
      expect(created.some((n) => n.kind === 'waveshaper')).toBe(combo.waveshaper);
      expect(created.some((n) => n.kind === 'convolver')).toBe(combo.convolver);

      // Map AudioParams back to their owning node so LFO -> param edges count as reaching that node.
      const paramOwner = new Map();
      for (const node of created) {
        for (const key of ['frequency', 'gain', 'Q', 'threshold', 'knee', 'ratio', 'attack', 'release']) {
          paramOwner.set(node[key], node);
        }
      }
      const reachesDestination = (node, seen = new Set()) => {
        if (node === ctx.destination) return true;
        if (!node || seen.has(node)) return false;
        seen.add(node);
        return node.connect.mock.calls.some(([target]) =>
          reachesDestination(paramOwner.get(target) || target, seen));
      };

      const generators = created.filter((n) => n.kind === 'osc' || n.kind === 'source');
      expect(generators.length).toBeGreaterThan(0);
      for (const gen of generators) {
        expect(reachesDestination(gen)).toBe(true);
      }
      // The sub rumble sines (31 Hz and 34.5 Hz) must be audible, not orphaned.
      const subs = created.filter((n) => n.kind === 'osc' && (n.frequency.value === 31 || n.frequency.value === 34.5));
      expect(subs.length).toBe(2);
    }
  });

  it('returns true and starts and stops every oscillator and source, with a compressor', () => {
    const { ctx, created } = createExplosionContext({ compressor: true });
    const sound = new SoundSynth();
    sound.ctx = ctx;
    sound.unlocked = true;

    expect(sound.playShipExplosion()).toBe(true);
    const sources = created.filter((n) => n.kind === 'osc' || n.kind === 'source');
    expect(sources.length).toBeGreaterThan(0);
    sources.forEach((node) => {
      expect(node.start).toHaveBeenCalled();
      expect(node.stop).toHaveBeenCalled();
    });

    // Master gain feeds the compressor, which feeds the destination
    const compressorNode = created.find((n) => n.kind === 'compressor');
    expect(compressorNode).toBeDefined();
    expect(compressorNode.connect).toHaveBeenCalledWith(ctx.destination);
    expect(created.length).toBeLessThan(200);
  });

  it('works without createDynamicsCompressor and routes master straight to the destination', () => {
    const { ctx, created } = createExplosionContext({ compressor: false });
    const sound = new SoundSynth();
    sound.ctx = ctx;
    sound.unlocked = true;

    expect(sound.playShipExplosion()).toBe(true);
    const sources = created.filter((n) => n.kind === 'osc' || n.kind === 'source');
    sources.forEach((node) => {
      expect(node.start).toHaveBeenCalled();
      expect(node.stop).toHaveBeenCalled();
    });
    expect(created.some((n) => n.kind === 'compressor')).toBe(false);
    // The first gain node created is the master bus and must reach the destination
    const master = created.find((n) => n.kind === 'gain');
    expect(master.connect).toHaveBeenCalledWith(ctx.destination);
  });

  it('returns false when muted or when there is no audio context', () => {
    const { ctx } = createExplosionContext();
    const muted = new SoundSynth();
    muted.ctx = ctx;
    muted.unlocked = true;
    muted.muted = true;
    expect(muted.playShipExplosion()).toBe(false);
    expect(ctx.createOscillator).not.toHaveBeenCalled();

    const headless = new SoundSynth();
    expect(() => headless.playShipExplosion()).not.toThrow();
    expect(headless.playShipExplosion()).toBe(false);
  });

  it('returns false instead of throwing when the audio graph fails', () => {
    const { ctx } = createExplosionContext();
    ctx.createOscillator = vi.fn(() => { throw new Error('boom'); });
    const sound = new SoundSynth();
    sound.ctx = ctx;
    sound.unlocked = true;
    expect(sound.playShipExplosion()).toBe(false);
  });

  it('has a deep bass sweep at or below 35 Hz', () => {
    const { ctx, created } = createExplosionContext();
    const sound = new SoundSynth();
    sound.ctx = ctx;
    sound.unlocked = true;
    sound.playShipExplosion();

    const oscillators = created.filter((n) => n.kind === 'osc');
    const deepest = oscillators.some((osc) =>
      osc.frequency.exponentialRampToValueAtTime.mock.calls.some(([value]) => value <= 35)
    );
    expect(deepest).toBe(true);
  });

  it('the crescendo is 40 irregular, accelerating grains that grow louder', () => {
    let seed = 12345;
    const rngSpy = vi.spyOn(Math, 'random').mockImplementation(() => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    });
    try {
      const { ctx, created } = createExplosionContext();
      const sound = new SoundSynth();
      sound.ctx = ctx;
      sound.unlocked = true;
      sound.playShipExplosion();

      // Grain = looping source -> (lowpass | bandpass with a static frequency) -> gain, started in the crescendo window
      const grains = [];
      created.forEach((node) => {
        if (node.kind !== 'source' || !node.start.mock.calls.length) return;
        const t = node.start.mock.calls[0][0];
        if (t < 0.1 || t >= 1.6 || !node.connect.mock.calls.length) return;
        const filter = node.connect.mock.calls[0][0];
        if (filter.kind !== 'filter' || filter.type === 'highpass' || !(filter.frequency.value > 0)) return;
        const gainNode = filter.connect.mock.calls[0][0];
        grains.push({ t, peak: gainNode.gain.exponentialRampToValueAtTime.mock.calls[0][0] });
      });

      expect(grains.length).toBe(40);
      grains.sort((a, b) => a.t - b.t);
      grains.forEach((g) => {
        expect(g.t).toBeGreaterThanOrEqual(0.1);
        expect(g.t).toBeLessThan(1.6);
      });

      const early = grains.filter((g) => g.t < 0.85).length;
      const late = grains.filter((g) => g.t >= 0.85).length;
      expect(late).toBeGreaterThan(early);

      const gaps = [];
      for (let i = 1; i < grains.length; i++) gaps.push(grains[i].t - grains[i - 1].t);
      expect(new Set(gaps.map((g) => g.toFixed(6))).size).toBeGreaterThan(1);

      const mean = (arr) => arr.reduce((s, g) => s + g.peak, 0) / arr.length;
      expect(mean(grains.slice(-10))).toBeGreaterThan(2 * mean(grains.slice(0, 10)));
    } finally {
      rngSpy.mockRestore();
    }
  });

  it('adds saturation and reverb buses with the cached impulse response', () => {
    const { ctx, created } = createExplosionContext();
    const sound = new SoundSynth();
    sound.ctx = ctx;
    sound.unlocked = true;
    expect(sound.playShipExplosion()).toBe(true);

    const shaper = created.find((n) => n.kind === 'waveshaper');
    expect(shaper.curve.length).toBe(1024);
    expect(shaper.oversample).toBe('4x');
    const convolver = created.find((n) => n.kind === 'convolver');
    expect(convolver.buffer).toBe(sound.getReverbImpulse());
    expect(sound.getReverbImpulse()).toBe(sound.getReverbImpulse());
  });

  it('the crescendo noise bed sweeps its bandpass upward to 4200 Hz', () => {
    const { ctx, created } = createExplosionContext();
    const sound = new SoundSynth();
    sound.ctx = ctx;
    sound.unlocked = true;
    sound.playShipExplosion();

    const bed = created.find((n) => n.kind === 'filter' && n.type === 'bandpass' && n.Q.value === 0.9);
    expect(bed).toBeDefined();
    expect(bed.frequency.exponentialRampToValueAtTime).toHaveBeenCalledWith(4200, expect.any(Number));
  });

  it('caches noise buffers per kind', () => {
    const { ctx } = createExplosionContext();
    const sound = new SoundSynth();
    sound.ctx = ctx;
    sound.unlocked = true;

    const white = sound.getNoiseBuffer('white');
    expect(sound.getNoiseBuffer('white')).toBe(white);
    const brown = sound.getNoiseBuffer('brown');
    expect(brown).not.toBe(white);
    expect(sound.getNoiseBuffer('brown')).toBe(brown);
    const pink = sound.getNoiseBuffer('pink');
    expect(pink).not.toBe(white);
    expect(pink).not.toBe(brown);
    expect(sound.getNoiseBuffer('pink')).toBe(pink);
    expect(ctx.createBuffer).toHaveBeenCalledTimes(3);
  });

  it('playWeaponEventSound maps killing_blow to playShipExplosion at full volume', () => {
    const client = Object.create(BroadsideClient.prototype);
    client.team = 'alpha';
    client.sound = {
      playAtVolume: vi.fn((volume, fn) => fn()),
      playShipExplosion: vi.fn(() => true),
    };

    client.playWeaponEventSound({ type: 'killing_blow', victimId: 'omega' });
    expect(client.sound.playShipExplosion).toHaveBeenCalledTimes(1);
    expect(client.sound.playAtVolume).toHaveBeenLastCalledWith(1.0, expect.any(Function));
  });
});
