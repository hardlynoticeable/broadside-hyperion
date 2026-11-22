/**
 * BROADSIDE HYPERION — Ion surge HUD, voice alert, lightning audio, derelict sounds,
 * and engineer scramble flash / klaxon tests (WI-12).
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { SoundSynth, BroadsideClient } from '../../public/js/main.js';
import {
  getIonScrambleFlashAlpha,
  isIonScrambleAlertActive,
  isTileIonScrambled,
  EngineerController,
} from '../../public/js/controls-engineer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, '../../public');
const EMOJI_PATTERN = /\p{Extended_Pictographic}/u;

function makeDom(ids) {
  const els = {};
  for (const id of ids) {
    const classes = new Set(['hidden']);
    els[id] = {
      textContent: '',
      style: {},
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
      },
    };
  }
  return { els, doc: { getElementById: (id) => els[id] ?? null } };
}

function makeClient(overrides = {}) {
  const client = Object.create(BroadsideClient.prototype);
  client.team = 'alpha';
  client.station = 'helm';
  client.sound = {
    playVoiceAlert: vi.fn(() => true),
    playIonCrackle: vi.fn(() => true),
    playIonSurgeThunder: vi.fn(() => true),
    startIonSurgeBuzz: vi.fn(() => true),
    stopIonSurgeBuzz: vi.fn(() => true),
    playIonScrambleKlaxon: vi.fn(() => true),
    stopIonScrambleKlaxon: vi.fn(() => true),
    playDerelictExplosion: vi.fn(() => true),
    playFlakDetonation: vi.fn(() => true),
    playAtVolume: vi.fn((v, fn) => fn()),
  };
  Object.assign(client, overrides);
  return client;
}

function liveSnapshot(shipOverrides = {}, extra = {}) {
  return {
    state: 'playing',
    ships: {
      alpha: { destroyed: false, hullHp: 500, pos: { x: 0, y: 0, z: 0 }, angle: 0, ...shipOverrides },
      omega: { destroyed: false, hullHp: 500, pos: { x: 3000, y: 0, z: 0 } },
    },
    sector: { ionNebulae: [{ id: 'n1', pos: { x: 0, y: 0, z: 0 }, radius: 1000 }] },
    ...extra,
  };
}

describe('Ion surge banner (updateIonSurgeUI)', () => {
  const origDocument = globalThis.document;
  afterEach(() => { globalThis.document = origDocument; });

  it('shows the countdown while a warning is active', () => {
    const { els, doc } = makeDom(['ion-surge-banner', 'ion-surge-banner-text']);
    globalThis.document = doc;
    const client = makeClient();
    client.updateIonSurgeUI({ destroyed: false, ionSurgeWarning: { nebulaId: 'n1', timeToSurge: 2.4 } }, 'playing');
    expect(els['ion-surge-banner'].classList.contains('hidden')).toBe(false);
    expect(els['ion-surge-banner-text'].textContent).toBe('ION SURGE IMMINENT — 2.4s');
  });

  it('shows the post-hit text for 2.5 s after an ion_surge that affected my ship, then hides', () => {
    const { els, doc } = makeDom(['ion-surge-banner', 'ion-surge-banner-text']);
    globalThis.document = doc;
    const client = makeClient();
    client.handleIonLiveEvent({ type: 'ion_surge', affectedShipIds: ['alpha'] }, 10000);
    const ship = { destroyed: false, ionSurgeWarning: null };
    client.updateIonSurgeUI(ship, 'playing', 11000);
    expect(els['ion-surge-banner-text'].textContent).toBe('ION SURGE — SHIELDS -50% / SYSTEMS REBOOTING');
    expect(els['ion-surge-banner'].classList.contains('hidden')).toBe(false);
    client.updateIonSurgeUI(ship, 'playing', 12600);
    expect(els['ion-surge-banner'].classList.contains('hidden')).toBe(true);
  });

  it('does not show the post-hit text when my ship was not affected', () => {
    const { els, doc } = makeDom(['ion-surge-banner', 'ion-surge-banner-text']);
    globalThis.document = doc;
    const client = makeClient();
    client.handleIonLiveEvent({ type: 'ion_surge', affectedShipIds: ['omega'] }, 10000);
    client.updateIonSurgeUI({ destroyed: false, ionSurgeWarning: null }, 'playing', 10500);
    expect(els['ion-surge-banner'].classList.contains('hidden')).toBe(true);
  });

  it('is hidden outside playing and when destroyed', () => {
    const { els, doc } = makeDom(['ion-surge-banner', 'ion-surge-banner-text']);
    globalThis.document = doc;
    const client = makeClient();
    const warn = { nebulaId: 'n1', timeToSurge: 1.0 };
    client.updateIonSurgeUI({ destroyed: false, ionSurgeWarning: warn }, 'playing');
    expect(els['ion-surge-banner'].classList.contains('hidden')).toBe(false);
    client.updateIonSurgeUI({ destroyed: false, ionSurgeWarning: warn }, 'gameover');
    expect(els['ion-surge-banner'].classList.contains('hidden')).toBe(true);
    client.updateIonSurgeUI({ destroyed: false, ionSurgeWarning: warn }, 'playing');
    client.updateIonSurgeUI({ destroyed: true, ionSurgeWarning: warn }, 'playing');
    expect(els['ion-surge-banner'].classList.contains('hidden')).toBe(true);
  });
});

describe('Reboot wording by cause (updateHyperspaceUI)', () => {
  const origDocument = globalThis.document;
  afterEach(() => { globalThis.document = origDocument; });

  const ids = ['hyperspace-status-banner', 'hyperspace-banner-text', 'hyperspace-blackout-overlay',
    'hyperspace-blackout-bar', 'hyperspace-blackout-timers', 'hyperspace-blackout-title'];

  it('uses ION SURGE REBOOT wording for rebootCause ion_surge', () => {
    const { els, doc } = makeDom(ids);
    globalThis.document = doc;
    const client = makeClient();
    const ship = (t) => ({ destroyed: false, hyperspace: { state: 'rebooting', rebootTimer: t, rebootCause: 'ion_surge' } });
    client.updateHyperspaceUI(ship(1.0), 'playing');
    expect(els['hyperspace-banner-text'].textContent).toBe('ION SURGE REBOOT — ENGINES ONLINE IN 3.0s');
    expect(els['hyperspace-blackout-title'].textContent).toContain('ION SURGE');
    expect(els['hyperspace-blackout-overlay'].classList.contains('hidden')).toBe(false);
    client.updateHyperspaceUI(ship(5.0), 'playing');
    expect(els['hyperspace-banner-text'].textContent).toBe('ION SURGE REBOOT — FULL SYSTEMS IN 2.0s');
    expect(els['hyperspace-blackout-overlay'].classList.contains('hidden')).toBe(true);
  });

  it('keeps hyperspace wording for hyperspace reboots', () => {
    const { els, doc } = makeDom(ids);
    globalThis.document = doc;
    const client = makeClient();
    client.updateHyperspaceUI({ destroyed: false, hyperspace: { state: 'rebooting', rebootTimer: 1.0, rebootCause: 'hyperspace' } }, 'playing');
    expect(els['hyperspace-banner-text'].textContent).toContain('HYPERSPACE EXIT');
    expect(els['hyperspace-blackout-title'].textContent).not.toContain('ION');
  });
});

describe('Voice alert routing', () => {
  it('plays only when voiceStation matches my seat (helm)', () => {
    const client = makeClient({ station: 'helm' });
    client.handleIonLiveEvent({ type: 'ion_surge_warning', shipId: 'alpha', voiceStation: 'helm' });
    expect(client.sound.playVoiceAlert).toHaveBeenCalledWith('ion-surge-imminent');
  });

  it('does not play at weapons when voiceStation is helm, and plays at weapons when it is weapons', () => {
    const client = makeClient({ station: 'weapons' });
    client.handleIonLiveEvent({ type: 'ion_surge_warning', shipId: 'alpha', voiceStation: 'helm' });
    expect(client.sound.playVoiceAlert).not.toHaveBeenCalled();
    client.handleIonLiveEvent({ type: 'ion_surge_warning', shipId: 'alpha', voiceStation: 'weapons' });
    expect(client.sound.playVoiceAlert).toHaveBeenCalledTimes(1);
  });

  it('ignores the enemy ship event and unseated / spectator clients', () => {
    const client = makeClient({ station: 'helm' });
    client.handleIonLiveEvent({ type: 'ion_surge_warning', shipId: 'omega', voiceStation: 'helm' });
    expect(client.sound.playVoiceAlert).not.toHaveBeenCalled();

    const spectator = makeClient({ station: null });
    spectator.handleIonLiveEvent({ type: 'ion_surge_warning', shipId: 'alpha', voiceStation: 'helm' });
    expect(spectator.sound.playVoiceAlert).not.toHaveBeenCalled();

    const unseated = makeClient({ station: 'helm' });
    unseated.isConfirmedUnseated = () => true;
    unseated.handleIonLiveEvent({ type: 'ion_surge_warning', shipId: 'alpha', voiceStation: 'helm' });
    expect(unseated.sound.playVoiceAlert).not.toHaveBeenCalled();
  });

  it('SoundSynth.playVoiceAlert is headless-safe, rejects bad ids and respects battle-ended gating', () => {
    const sound = new SoundSynth();
    expect(sound.playVoiceAlert('ion-surge-imminent')).toBe(false);
    expect(sound.playVoiceAlert('../evil')).toBe(false);
    expect(() => sound.preloadVoiceAlert('ion-surge-imminent')).not.toThrow();
  });

  it('decodes once into a cached AudioBuffer, plays at 0.9 gain, and never overlaps itself', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }));
    const origFetch = globalThis.fetch;
    globalThis.fetch = fetchMock;
    try {
      const sources = [];
      const gains = [];
      const ctx = {
        currentTime: 0,
        destination: {},
        state: 'running',
        decodeAudioData: vi.fn(async () => ({ duration: 1.6 })),
        createBufferSource: vi.fn(() => { const s = { connect: vi.fn(), disconnect: vi.fn(), start: vi.fn() }; sources.push(s); return s; }),
        createGain: vi.fn(() => { const g = { gain: { value: 0 }, connect: vi.fn(), disconnect: vi.fn() }; gains.push(g); return g; }),
      };
      const sound = new SoundSynth();
      sound.ctx = ctx;
      expect(sound.playVoiceAlert('ion-surge-imminent')).toBe(true);
      expect(sound.playVoiceAlert('ion-surge-imminent')).toBe(false);
      await new Promise((r) => setTimeout(r, 10));
      expect(fetchMock).toHaveBeenCalledWith('/audio/voice/ion-surge-imminent.mp3');
      expect(sources.length).toBe(1);
      expect(sources[0].start).toHaveBeenCalled();
      expect(gains[0].gain.value).toBe(0.9);
      // Finish playback, then play again: cached, no second fetch/decode
      sources[0].onended();
      expect(sound.playVoiceAlert('ion-surge-imminent')).toBe(true);
      await new Promise((r) => setTimeout(r, 10));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(ctx.decodeAudioData).toHaveBeenCalledTimes(1);
      expect(sources.length).toBe(2);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('is suppressed when the battle-ended gate is set', () => {
    const sound = new SoundSynth();
    sound.ctx = { currentTime: 0, decodeAudioData: vi.fn() };
    sound.battleEndedFn = () => true;
    expect(sound.playVoiceAlert('ion-surge-imminent')).toBe(false);
  });

  it('ships the voice mp3 and lists it in the service worker shell', () => {
    expect(fs.existsSync(path.join(publicDir, 'audio/voice/ion-surge-imminent.mp3'))).toBe(true);
    expect(fs.readFileSync(path.join(publicDir, 'sw.js'), 'utf8')).toContain('/audio/voice/ion-surge-imminent.mp3');
  });
});

describe('Lightning crackle driver (driveIonCrackles)', () => {
  const strike = (nebulaId, intensity = 0.8) => ({ nebulaId, t: 0, length: 500, intensity });

  it('plays one crackle per new strike in a nearby nebula', () => {
    const client = makeClient();
    client.renderer = { nebulaBoltStrikes: 2, recentNebulaStrikes: [strike('n1'), strike('n1')] };
    client._lastNebulaStrikeCount = 0;
    expect(client.driveIonCrackles(liveSnapshot())).toBe(2);
    expect(client.sound.playIonCrackle).toHaveBeenCalledTimes(2);
    // No new strikes: nothing more
    expect(client.driveIonCrackles(liveSnapshot())).toBe(0);
    expect(client.sound.playIonCrackle).toHaveBeenCalledTimes(2);
  });

  it('plays none for a far nebula and fades near the 1.5 r edge', () => {
    const client = makeClient();
    client.renderer = { nebulaBoltStrikes: 1, recentNebulaStrikes: [strike('n1')] };
    client._lastNebulaStrikeCount = 0;
    const far = liveSnapshot({ pos: { x: 1600, y: 0, z: 0 } });
    expect(client.driveIonCrackles(far)).toBe(0);

    client.renderer = { nebulaBoltStrikes: 2, recentNebulaStrikes: [strike('n1', 1)] };
    client._lastNebulaStrikeCount = 1;
    const edge = liveSnapshot({ pos: { x: 1250, y: 0, z: 0 } });
    client.driveIonCrackles(edge);
    const intensity = client.sound.playIonCrackle.mock.calls[0][0];
    expect(intensity).toBeCloseTo(0.5, 5);
  });

  it('handles ring-buffer wrap by playing at most the entries still held', () => {
    const client = makeClient();
    const ring = Array.from({ length: 32 }, () => strike('n1'));
    client.renderer = { nebulaBoltStrikes: 100, recentNebulaStrikes: ring };
    client._lastNebulaStrikeCount = 10;
    expect(client.driveIonCrackles(liveSnapshot())).toBe(32);
  });

  it('is silent outside live play and ignores the backlog on first call', () => {
    const client = makeClient();
    client.renderer = { nebulaBoltStrikes: 5, recentNebulaStrikes: [strike('n1')] };
    expect(client.driveIonCrackles(liveSnapshot())).toBe(0);
    client.renderer.nebulaBoltStrikes = 6;
    expect(client.driveIonCrackles(liveSnapshot({}, { state: 'gameover' }))).toBe(0);
    expect(client.sound.playIonCrackle).not.toHaveBeenCalled();
  });
});

function createAudioMock() {
  const param = () => ({
    value: 0,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
    setTargetAtTime: vi.fn(),
    cancelScheduledValues: vi.fn(),
  });
  const created = { sources: [], oscs: [], gains: [], convolvers: [], compressors: [] };
  const node = (extra = {}) => ({
    type: '', frequency: param(), gain: param(), Q: param(), pan: param(), buffer: null, curve: null, loop: false,
    connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), ...extra,
  });
  const ctx = {
    currentTime: 0,
    sampleRate: 8000,
    destination: {},
    state: 'running',
    createOscillator: vi.fn(() => { const n = node(); created.oscs.push(n); return n; }),
    createGain: vi.fn(() => { const n = node(); created.gains.push(n); return n; }),
    createBiquadFilter: vi.fn(() => node()),
    createBufferSource: vi.fn(() => { const n = node(); created.sources.push(n); return n; }),
    createBuffer: vi.fn((ch, len) => ({ getChannelData: () => new Float32Array(len) })),
    createStereoPanner: vi.fn(() => node()),
    createWaveShaper: vi.fn(() => node()),
    createConvolver: vi.fn(() => { const n = node(); created.convolvers.push(n); return n; }),
    createDynamicsCompressor: vi.fn(() => {
      const n = node({ threshold: param(), ratio: param(), attack: param(), release: param() });
      created.compressors.push(n);
      return n;
    }),
  };
  return { ctx, created };
}

describe('SoundSynth ion storm audio', () => {
  it('is headless-safe', () => {
    const s = new SoundSynth();
    expect(s.playIonCrackle(1, 0)).toBe(false);
    expect(s.startIonSurgeBuzz(3)).toBe(false);
    expect(s.stopIonSurgeBuzz()).toBe(false);
    expect(s.playIonSurgeThunder(1)).toBe(false);
    expect(s.playDerelictExplosion()).toBe(false);
    expect(s.playIonScrambleKlaxon()).toBe(false);
    expect(() => s.stopAllLoops()).not.toThrow();
  });

  it('builds one shared bus (gain 0.6, compressor -12 dB 6:1, one convolver)', () => {
    const { ctx, created } = createAudioMock();
    const s = new SoundSynth();
    s.ctx = ctx;
    s.playIonCrackle(1, 0.3);
    s.playIonCrackle(1, -0.3);
    expect(created.compressors.length).toBe(1);
    expect(created.convolvers.length).toBe(1);
    expect(created.compressors[0].threshold.value).toBe(-12);
    expect(created.compressors[0].ratio.value).toBe(6);
    expect(created.compressors[0].attack.value).toBeCloseTo(0.003);
    expect(created.compressors[0].release.value).toBeCloseTo(0.15);
    expect(s.ionStormBus.input.gain.value).toBe(0.6);
  });

  it('caps live crackle voices at 24 and frees them on ended', () => {
    const { ctx, created } = createAudioMock();
    const s = new SoundSynth();
    s.ctx = ctx;
    for (let i = 0; i < 40; i++) s.playIonCrackle(1, 0);
    expect(s._ionVoices).toBeGreaterThanOrEqual(24);
    expect(s._ionVoices).toBeLessThanOrEqual(25);
    expect(s.playIonCrackle(1, 0)).toBe(false);
    for (const src of created.sources) src.onended?.();
    expect(s._ionVoices).toBe(0);
    expect(s.playIonCrackle(1, 0)).toBe(true);
  });

  it('buzz is a single instance, ramps over timeToSurge, and stops with a ramp', () => {
    vi.useFakeTimers();
    try {
      const { ctx, created } = createAudioMock();
      const s = new SoundSynth();
      s.ctx = ctx;
      expect(s.startIonSurgeBuzz(2.0)).toBe(true);
      const oscCount = created.oscs.length;
      expect(s.startIonSurgeBuzz(2.0)).toBe(true);
      expect(created.oscs.length).toBe(oscCount);
      const env = s.ionBuzz.env;
      expect(env.gain.linearRampToValueAtTime).toHaveBeenCalledWith(0.15, 2.0);
      expect(s.stopIonSurgeBuzz(0.2)).toBe(true);
      expect(s.ionBuzz).toBe(null);
      expect(s.stopIonSurgeBuzz()).toBe(false);
      vi.advanceTimersByTime(400);
      created.oscs.forEach((o) => expect(o.stop).toHaveBeenCalled());
    } finally {
      vi.useRealTimers();
    }
  });

  it('stopAllLoops stops the buzz and klaxon', () => {
    vi.useFakeTimers();
    try {
      const { ctx } = createAudioMock();
      const s = new SoundSynth();
      s.ctx = ctx;
      s.startIonSurgeBuzz(3);
      s.playIonScrambleKlaxon();
      s.stopAllLoops();
      expect(s.ionBuzz).toBe(null);
      expect(s.ionKlaxonNodes).toBe(null);
    } finally {
      vi.useRealTimers();
    }
  });

  it('thunder builds crack, body, rumble layers and a crackle burst; derelict explosion builds nodes', () => {
    const { ctx, created } = createAudioMock();
    const s = new SoundSynth();
    s.ctx = ctx;
    expect(s.playIonSurgeThunder(1)).toBe(true);
    expect(created.sources.length).toBeGreaterThan(10);
    expect(s.playIonSurgeThunder(0)).toBe(false);
    created.sources.length = 0;
    expect(s.playDerelictExplosion()).toBe(true);
    expect(created.sources.length).toBeGreaterThanOrEqual(15);
  });
});

describe('Ion / derelict event sound routing', () => {
  it('ion_surge thunder gain: 1.0 hit, 0.35 near, skipped far', () => {
    const client = makeClient({ currentSnapshot: liveSnapshot() });
    client.playWeaponEventSound({ type: 'ion_surge', affectedShipIds: ['alpha'], pos: { x: 0, y: 0, z: 0 }, radius: 1000 });
    expect(client.sound.playIonSurgeThunder).toHaveBeenLastCalledWith(1.0);

    client.playWeaponEventSound({ type: 'ion_surge', affectedShipIds: ['omega'], pos: { x: 2500, y: 0, z: 0 }, radius: 1000 });
    expect(client.sound.playIonSurgeThunder).toHaveBeenLastCalledWith(0.35);

    client.sound.playIonSurgeThunder.mockClear();
    client.playWeaponEventSound({ type: 'ion_surge', affectedShipIds: ['omega'], pos: { x: 5000, y: 0, z: 0 }, radius: 1000 });
    expect(client.sound.playIonSurgeThunder).not.toHaveBeenCalled();
  });

  it('derelict_destroyed plays the explosion scaled by distance', () => {
    const client = makeClient({ currentSnapshot: liveSnapshot() });
    client.playWeaponEventSound({ type: 'derelict_destroyed', pos: { x: 300, y: 0, z: 0 } });
    expect(client.sound.playAtVolume.mock.calls[0][0]).toBe(1.0);
    client.playWeaponEventSound({ type: 'derelict_destroyed', pos: { x: 3000, y: 0, z: 0 } });
    expect(client.sound.playAtVolume.mock.calls[1][0]).toBeCloseTo(0.3, 5);
    expect(client.sound.playDerelictExplosion).toHaveBeenCalledTimes(2);
  });

  it('derelict_hit uses a quiet impact; derelict_explosion_hit only for my ship', () => {
    const client = makeClient({ currentSnapshot: liveSnapshot() });
    client.playWeaponEventSound({ type: 'derelict_hit', pos: { x: 0, y: 0, z: 0 } });
    expect(client.sound.playAtVolume.mock.calls[0][0]).toBeLessThan(1);
    expect(client.sound.playFlakDetonation).toHaveBeenCalledTimes(1);
    client.playWeaponEventSound({ type: 'derelict_explosion_hit', targetId: 'omega' });
    expect(client.sound.playFlakDetonation).toHaveBeenCalledTimes(1);
    client.playWeaponEventSound({ type: 'derelict_explosion_hit', targetId: 'alpha' });
    expect(client.sound.playFlakDetonation).toHaveBeenCalledTimes(2);
  });
});

describe('Buzz and engineer klaxon driver (updateIonAudio)', () => {
  const warnShip = { destroyed: false, hullHp: 400, ionSurgeWarning: { nebulaId: 'n1', timeToSurge: 3.0 } };

  it('starts the buzz with the warning, stops when it clears, and on battle end', () => {
    const client = makeClient();
    client.updateIonAudio(warnShip, { state: 'playing' });
    expect(client.sound.startIonSurgeBuzz).toHaveBeenCalledWith(3.0);
    client.updateIonAudio(warnShip, { state: 'playing' });
    expect(client.sound.startIonSurgeBuzz).toHaveBeenCalledTimes(1);
    client.updateIonAudio({ ...warnShip, ionSurgeWarning: null }, { state: 'playing' });
    expect(client.sound.stopIonSurgeBuzz).toHaveBeenCalledTimes(1);

    client.updateIonAudio(warnShip, { state: 'playing' });
    client.updateIonAudio(warnShip, { state: 'gameover' });
    expect(client.sound.stopIonSurgeBuzz).toHaveBeenCalledTimes(2);
  });

  it('klaxon pulses at ~1 Hz only for the engineer seat and stops when the alert clears', () => {
    const alertShip = { destroyed: false, hullHp: 400, ionScrambleAlert: { tiles: [{ row: 1, col: 2 }], remaining: 4 } };
    const helm = makeClient({ station: 'helm' });
    helm.updateIonAudio(alertShip, { state: 'playing' }, 0);
    expect(helm.sound.playIonScrambleKlaxon).not.toHaveBeenCalled();

    const eng = makeClient({ station: 'engineer' });
    eng.updateIonAudio(alertShip, { state: 'playing' }, 0);
    eng.updateIonAudio(alertShip, { state: 'playing' }, 500);
    eng.updateIonAudio(alertShip, { state: 'playing' }, 1100);
    expect(eng.sound.playIonScrambleKlaxon).toHaveBeenCalledTimes(2);
    eng.updateIonAudio({ ...alertShip, ionScrambleAlert: null }, { state: 'playing' }, 1200);
    expect(eng.sound.stopIonScrambleKlaxon).toHaveBeenCalled();
    eng.sound.playIonScrambleKlaxon.mockClear();
    eng.updateIonAudio(alertShip, { state: 'gameover' }, 5000);
    expect(eng.sound.playIonScrambleKlaxon).not.toHaveBeenCalled();
  });
});

describe('Engineer scrambled-tile flash', () => {
  it('alert helpers: active only while tiles present and remaining > 0', () => {
    const alert = { tiles: [{ row: 1, col: 2 }, { row: 3, col: 4 }], remaining: 3 };
    expect(isIonScrambleAlertActive(alert)).toBe(true);
    expect(isIonScrambleAlertActive(null)).toBe(false);
    expect(isIonScrambleAlertActive({ ...alert, remaining: 0 })).toBe(false);
    expect(isTileIonScrambled(alert, 1, 2)).toBe(true);
    expect(isTileIonScrambled(alert, 2, 2)).toBe(false);
    expect(isTileIonScrambled(null, 1, 2)).toBe(false);
  });

  it('flash alpha pulses at ~4 Hz within 0.25..0.7', () => {
    let min = 1;
    let max = 0;
    for (let i = 0; i < 400; i++) {
      const a = getIonScrambleFlashAlpha(i / 400);
      min = Math.min(min, a);
      max = Math.max(max, a);
    }
    expect(min).toBeGreaterThanOrEqual(0.25 - 1e-9);
    expect(max).toBeLessThanOrEqual(0.7 + 1e-9);
    expect(max - min).toBeGreaterThan(0.4);
    // Period 0.25 s
    expect(getIonScrambleFlashAlpha(0.03)).toBeCloseTo(getIonScrambleFlashAlpha(0.28), 6);
  });

  it('renderCanvas overlays red flashes only while the alert is present', () => {
    const fills = [];
    const ctx = new Proxy({}, {
      get(target, prop) {
        if (prop === 'fillRect') return (x, y, w, h) => fills.push({ x, y, w, h, style: target.fillStyle });
        if (prop in target) return target[prop];
        return () => {};
      },
      set(target, prop, value) { target[prop] = value; return true; },
    });
    const canvas = { width: 1280, height: 820, getContext: () => ctx };
    const origDocument = globalThis.document;
    globalThis.document = { getElementById: (id) => (id === 'engineer-grid-canvas' ? canvas : null) };
    try {
      const eng = Object.create(EngineerController.prototype);
      eng.grid = { tiles: [] };
      eng.gridRows = 0;
      eng.gridCols = 0;
      eng.gridOffsetX = 234;
      eng.gridOffsetY = 120;
      eng.tileSize = 58;
      eng._animTime = 0.02;
      eng.canvasWidth = 1280;
      eng.canvasHeight = 820;
      eng.powerMap = {};
      eng.drones = [];
      eng.drawPerimeterSystems = () => {};
      eng.drawCornerDroneBoxes = () => {};
      eng.drawCirculationDots = () => {};
      eng.gridRows = 10;
      eng.gridCols = 14;
      eng.drawTile = () => {};
      eng.grid.tiles = Array.from({ length: 10 }, () => Array(14).fill(null));

      eng.ship = { ionScrambleAlert: { tiles: [{ row: 2, col: 5 }], remaining: 3 } };
      eng.renderCanvas();
      const red = fills.filter((f) => String(f.style).startsWith('rgba(239, 68, 68'));
      expect(red.length).toBe(1);
      expect(red[0].x).toBe(234 + 5 * 58);
      expect(red[0].y).toBe(120 + 2 * 58);

      fills.length = 0;
      eng.ship = { ionScrambleAlert: null };
      eng.renderCanvas();
      expect(fills.filter((f) => String(f.style).startsWith('rgba(239, 68, 68')).length).toBe(0);
    } finally {
      globalThis.document = origDocument;
    }
  });
});

describe('Markup', () => {
  it('index.html has #ion-surge-banner and zero emojis in new markup and CSS', () => {
    const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
    expect(html).toContain('id="ion-surge-banner"');
    expect(html).toContain('id="ion-surge-banner-text"');
    expect(EMOJI_PATTERN.test(html)).toBe(false);
    const css = fs.readFileSync(path.join(publicDir, 'css/style.css'), 'utf8');
    expect(css).toContain('.ion-surge-banner');
    expect(EMOJI_PATTERN.test(css)).toBe(false);
  });
});
