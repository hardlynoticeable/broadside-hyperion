/**
 * NX-01 (Enterprise) procedural audio: routing by hull class, loop lifecycle, headless safety.
 */
import { describe, it, expect, vi } from 'vitest';
import { SoundSynth, BroadsideClient } from '../../public/js/main.js';

function makeFakeAudioContext() {
  const live = { count: 0 };
  const gains = [];
  const param = () => ({
    value: 0,
    setValueAtTime() {},
    linearRampToValueAtTime() {},
    exponentialRampToValueAtTime() {},
    setTargetAtTime: vi.fn(),
    cancelScheduledValues() {},
  });
  const node = (extra = {}) => ({ connect() {}, disconnect() {}, ...extra });
  const ctx = {
    currentTime: 0,
    sampleRate: 8000,
    state: 'running',
    destination: node(),
    resume() {},
    createBuffer(ch, len) {
      return { getChannelData: () => new Float32Array(len) };
    },
    createGain: () => { const g = node({ gain: param() }); gains.push(g); return g; },
    createBiquadFilter: () => node({ frequency: param(), Q: param(), type: '' }),
    createDynamicsCompressor: () => node({ threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() }),
    createConvolver: () => node({ buffer: null }),
    createOscillator: () => {
      live.count++;
      return node({ frequency: param(), type: '', start() {}, stop() { live.count--; } });
    },
    createBufferSource: () => {
      live.count++;
      return node({ buffer: null, loop: false, playbackRate: param(), start() {}, stop() { live.count--; } });
    },
  };
  return { ctx, live, gains };
}

function makeClient(ships = {}) {
  const client = Object.create(BroadsideClient.prototype);
  client.team = 'alpha';
  client.currentSnapshot = { ships };
  const names = [
    'playLaserZap', 'playNx01PhaseCannon', 'playTorpedoLaunch', 'playNx01PhotonicTorpedoLaunch',
    'playNx01PhotonicTorpedoImpact', 'playWarpEngage', 'playNx01WarpEngage', 'playWarpExitBoom', 'playNx01WarpExit',
  ];
  client.sound = { playAtVolume: vi.fn((v, fn) => fn()) };
  for (const n of names) client.sound[n] = vi.fn(() => true);
  return client;
}

describe('NX-01 audio routing', () => {
  const ships = { alpha: { hullClass: 'nx01' }, omega: { hullClass: 'nebulon_b' } };

  it('nx01 laser_fired uses the phase cannon only', () => {
    const c = makeClient(ships);
    c.playWeaponEventSound({ type: 'laser_fired', shipId: 'alpha' });
    expect(c.sound.playNx01PhaseCannon).toHaveBeenCalledTimes(1);
    expect(c.sound.playLaserZap).not.toHaveBeenCalled();
  });

  it('frigate laser_fired is unchanged', () => {
    const c = makeClient(ships);
    c.playWeaponEventSound({ type: 'laser_fired', shipId: 'omega' });
    expect(c.sound.playLaserZap).toHaveBeenCalledTimes(1);
    expect(c.sound.playNx01PhaseCannon).not.toHaveBeenCalled();
  });

  it('torpedo launch routes by shooter hull', () => {
    const c = makeClient(ships);
    c.playWeaponEventSound({ type: 'torpedo_launched', shipId: 'alpha' });
    c.playWeaponEventSound({ type: 'torpedo_launched', shipId: 'omega' });
    expect(c.sound.playNx01PhotonicTorpedoLaunch).toHaveBeenCalledTimes(1);
    expect(c.sound.playTorpedoLaunch).toHaveBeenCalledTimes(1);
  });

  it('torpedo_hit plays the photonic impact only when the shooter is nx01', () => {
    const c = makeClient(ships);
    c.playWeaponEventSound({ type: 'torpedo_hit', targetId: 'omega' });
    expect(c.sound.playNx01PhotonicTorpedoImpact).toHaveBeenCalledTimes(1);
    c.playWeaponEventSound({ type: 'torpedo_hit', targetId: 'alpha' });
    expect(c.sound.playNx01PhotonicTorpedoImpact).toHaveBeenCalledTimes(1);
  });

  it('warp enter/exit route by hull', () => {
    const c = makeClient(ships);
    c.playWeaponEventSound({ type: 'hyperspace_enter', shipId: 'alpha' });
    c.playWeaponEventSound({ type: 'hyperspace_exit', shipId: 'alpha' });
    expect(c.sound.playNx01WarpEngage).toHaveBeenCalledTimes(1);
    expect(c.sound.playNx01WarpExit).toHaveBeenCalledTimes(1);
    expect(c.sound.playWarpEngage).not.toHaveBeenCalled();
    c.playWeaponEventSound({ type: 'hyperspace_enter', shipId: 'omega' });
    c.playWeaponEventSound({ type: 'hyperspace_exit', shipId: 'omega' });
    expect(c.sound.playWarpEngage).toHaveBeenCalledTimes(1);
    expect(c.sound.playWarpExitBoom).toHaveBeenCalledTimes(1);
  });

  it('replay frame ships are used when the live snapshot lacks the ship', () => {
    const c = makeClient({});
    c.currentSnapshot = { replayFrame: { ships: { alpha: { hullClass: 'nx01' } } } };
    c.playWeaponEventSound({ type: 'laser_fired', shipId: 'alpha' });
    expect(c.sound.playNx01PhaseCannon).toHaveBeenCalledTimes(1);
  });

  it('engine routing: nx01 drives the impulse hum, others the default engine', () => {
    const c = Object.create(BroadsideClient.prototype);
    c.team = 'alpha';
    c.sound = { updateEngine: vi.fn(), updateNx01Impulse: vi.fn() };
    const md = { throttle: 0.5, powered: true, health: 100 };
    c.updateEngineSound({ state: 'playing', ships: { alpha: { hullClass: 'nx01', mainDrive: md } } });
    expect(c.sound.updateNx01Impulse).toHaveBeenLastCalledWith(0.5);
    expect(c.sound.updateEngine).toHaveBeenLastCalledWith(0);
    c.updateEngineSound({ state: 'playing', ships: { alpha: { hullClass: 'nebulon_b', mainDrive: md } } });
    expect(c.sound.updateNx01Impulse).toHaveBeenLastCalledWith(0);
    expect(c.sound.updateEngine).toHaveBeenLastCalledWith(0.5);
  });
});

describe('NX-01 SoundSynth methods', () => {
  it('are headless-safe without an AudioContext', () => {
    const s = new SoundSynth();
    expect(s.playNx01PhaseCannon()).toBe(false);
    expect(s.playNx01PhotonicTorpedoLaunch()).toBe(false);
    expect(s.playNx01PhotonicTorpedoImpact()).toBe(false);
    expect(s.playNx01WarpEngage()).toBe(false);
    expect(s.playNx01WarpExit()).toBe(false);
    expect(s.updateNx01WarpCharge(true, 0.5)).toBe(false);
    expect(s.updateNx01Impulse(0.5)).toBe(false);
    expect(() => s.stopAllLoops()).not.toThrow();
  });

  it('one-shots build nodes, respect mute and battle-ended gating, and rate limit the phase cannon', () => {
    const s = new SoundSynth();
    const { ctx, live } = makeFakeAudioContext();
    s.ctx = ctx;
    expect(s.playNx01PhaseCannon()).toBe(true);
    ctx.currentTime = 0.02;
    expect(s.playNx01PhaseCannon()).toBe(false);
    ctx.currentTime = 0.1;
    expect(s.playNx01PhaseCannon()).toBe(true);
    expect(s.playNx01PhotonicTorpedoLaunch()).toBe(true);
    expect(s.playNx01PhotonicTorpedoImpact()).toBe(true);
    expect(s.playNx01WarpEngage()).toBe(true);
    expect(s.playNx01WarpExit()).toBe(true);
    s.battleEndedFn = () => true;
    expect(s.playNx01WarpExit()).toBe(false);
    s.battleEndedFn = null;
    s.muted = true;
    expect(s.playNx01PhotonicTorpedoLaunch()).toBe(false);
  });

  it('impulse hum starts once, tracks throttle, and cleans up', () => {
    vi.useFakeTimers();
    try {
      const s = new SoundSynth();
      const { ctx } = makeFakeAudioContext();
      s.ctx = ctx;
      expect(s.updateNx01Impulse(0)).toBe(false);
      expect(s.nx01Impulse).toBeFalsy();
      expect(s.updateNx01Impulse(0.2)).toBe(true);
      const first = s.nx01Impulse;
      expect(first).toBeTruthy();
      s.updateNx01Impulse(1.0);
      expect(s.nx01Impulse).toBe(first);
      const calls = first.gain.gain.setTargetAtTime.mock.calls;
      expect(calls[calls.length - 1][0]).toBeCloseTo(0.12, 5);
      expect(calls[0][0]).toBeLessThan(calls[calls.length - 1][0]);
      s.stopAllLoops();
      expect(s.nx01Impulse).toBeNull();
      vi.advanceTimersByTime(500);
    } finally {
      vi.useRealTimers();
    }
  });

  it('warp charge never stacks and stopAllLoops releases it', () => {
    vi.useFakeTimers();
    try {
      const s = new SoundSynth();
      const { ctx, live } = makeFakeAudioContext();
      s.ctx = ctx;
      expect(s.updateNx01WarpCharge(true, 0.3)).toBe(true);
      const voices = live.count;
      expect(s.updateNx01WarpCharge(true, 0.8)).toBe(true);
      expect(live.count).toBe(voices);
      s.stopAllLoops();
      expect(s.nx01WarpCharge).toBeNull();
      vi.advanceTimersByTime(500);
      expect(live.count).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
