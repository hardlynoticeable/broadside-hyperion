/**
 * BROADSIDE HYPERION — Main Client Application & Station Router
 *
 * Coordinates WebSocket connection, 30Hz snapshot ingestion with 60FPS client-side
 * dead-reckoning interpolation, procedural Web Audio sound synthesis, diegetic station
 * consoles (Helm, Weapons, Engineer), and Lobby / Drydock fleet configuration.
 */

import { HelmController, usesWarpWording } from './controls-helm.js';
import { WeaponsController } from './controls-weapons.js';
import { EngineerController } from './controls-engineer.js';
import { SpaceRenderer } from './renderer.js';
import { initPwa } from './pwa.js';
import { DrydockLcarsController } from './drydock-lcars.js';
import { DrydockShipInfoController } from './drydock-ship-info.js';
import { applyReplayFrameToSector, applyAsteroidMotion } from './replay-sector.js';
import { SnapshotDeltaDecoder } from './snapshot-delta.js';
import { SnapshotInterpolator } from './snapshot-interpolator.js';
import { evaluateRailgunThreat } from './threat-warning.js';
import {
  QualityController, detectTabletDevice, getDefaultQualityStorage, loadQualityPrefs, saveQualityPrefs,
  parseQualityUrlOverride, frameCapMinIntervalMs, shouldRenderFrame, FrameCapGate,
} from './quality-manager.js';
import {
  getHullDescriptor,
  hullHasHyperspace,
  hullHasRailgun,
  hullHasShields,
  toWireHullKey,
} from '../../shared/hulls/hull-registry.js';

/**
 * Procedural Web Audio API Sound Synthesizer.
 * Generates zero-dependency sci-fi sound effects directly in code.
 */
/** Voice alert ids preloaded on the first user gesture (see docs/voice-alerts.md). */
export const VOICE_ALERT_IDS = ['ion-surge-imminent'];

/** Wave Motion Gun charge tone: targets for progress 0..1 (ready = 1, steady with a slow pulse). */
export const WMG_CHARGE_WATCHDOG_MS = 45000;
const WMG_CHARGE_TC = 0.15;
export function mainGunChargeLevels(progress) {
  const p = Math.max(0, Math.min(1, Number(progress) || 0));
  const ready = p >= 1;
  return {
    lpHz: 260 * Math.pow(4200 / 260, p),
    oscMul: Math.pow(950 / 70, p),
    whine: ready ? 0.10 : 0.03 + 0.17 * p,
    bpHz: 400 * Math.pow(8, p),
    noise: ready ? 0.05 : 0.0001 + 0.16 * p,
    subHz: 38 + 14 * p,
    lfoHz: ready ? 1.2 : 2 * Math.pow(7, p),
    lfoDepth: ready ? 0.08 : 0.2,
  };
}

export class SoundSynth {
  constructor() {
    this.ctx = null;
    this.unlocked = false;
    this.muted = false;
    this.railgunCharge = null;
    this.mainGunCharge = null;
    this.mainGunShip = false;
    this.reactorClaxxonNodes = null;
    this.ionBuzz = null;
    this.ionKlaxonNodes = null;
    this.ionStormBus = null;
    this._ionVoices = 0;
    this.battleEndedFn = null;
  }

  /**
   * Initializes or resumes the AudioContext on first user interaction.
   */
  initContext() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        this.ctx.resume();
      }
      return this.ctx;
    }

    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;

    try {
      this.ctx = new AudioCtx();
      this.unlocked = true;
    } catch (e) {
      // AudioContext unavailable
    }
    return this.ctx;
  }

  /**
   * Unlocks audio on user gesture.
   */
  unlock() {
    this.initContext();
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume();
    }
    // Warm the decoded voice alert cache on the first user gesture
    for (const id of VOICE_ALERT_IDS) {
      try { this.preloadVoiceAlert(id); } catch (e) {}
    }
  }

  /**
   * Generates a white noise buffer.
   */
  createNoiseBuffer(duration = 0.5) {
    const ctx = this.initContext();
    if (!ctx) return null;

    const bufferSize = ctx.sampleRate * duration;
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  /**
   * RCS compressed-gas thruster hiss.
   */
  playRcsHiss() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;

    try {
      const now = ctx.currentTime;
      const noise = ctx.createBufferSource();
      noise.buffer = this.createNoiseBuffer(0.2);

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1200, now);
      filter.Q.setValueAtTime(2.5, now);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.18, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);

      noise.connect(filter);
      filter.connect(gain);
      gain.connect(this.dest(ctx));

      noise.start(now);
      noise.stop(now + 0.2);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Slight two-tone warning chirp when a manoeuvre uses a damaged RCS jet.
   */
  playRcsFaultAlert() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;

    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.setValueAtTime(660, now + 0.08);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.07, now + 0.01);
      gain.gain.setValueAtTime(0.07, now + 0.07);
      gain.gain.linearRampToValueAtTime(0.05, now + 0.09);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);

      osc.connect(gain);
      gain.connect(this.dest(ctx));

      osc.start(now);
      osc.stop(now + 0.24);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Urgent descending fault chirp when a ship subsystem suffers thermal failure.
   */
  playSystemFailedAlert() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;

    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(780, now);
      osc.frequency.setValueAtTime(520, now + 0.09);
      osc.frequency.setValueAtTime(360, now + 0.18);

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(2200, now);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.11, now + 0.015);
      gain.gain.setValueAtTime(0.1, now + 0.16);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.dest(ctx));

      osc.start(now);
      osc.stop(now + 0.36);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Helm RWR warning beep when an enemy railgun or Wave Motion Gun is charging
   * in range. Pitch and harmonic bite rise with chargeProgress, while repetition
   * frequency rises as own ship enters the enemy's sights.
   */
  playEnemyRailgunWarningBeep(threat) {
    const ctx = this.initContext();
    if (!ctx || this.muted || !threat?.active) return false;

    try {
      const now = ctx.currentTime;
      const dur = Math.max(0.03, Number(threat.beepDurationSec) || 0.055);
      const baseHz = Math.max(200, Number(threat.toneHz) || 640);
      const targetGain = Math.max(0.02, Number(threat.gain) || 0.08);
      const charge = Math.max(0, Math.min(1, Number(threat.chargeProgress) || 0));
      const harmMix = Math.max(0, Math.min(1, Number(threat.harmonicMix) || 0));

      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(baseHz, now);
      if (threat.armed && typeof osc.frequency.linearRampToValueAtTime === 'function') {
        osc.frequency.linearRampToValueAtTime(baseHz * 1.04, now + dur);
      }

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(targetGain, now + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0005, now + dur);

      let inputNode = gain;
      if (typeof ctx.createBiquadFilter === 'function') {
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(900 + 3600 * charge, now);
        filter.connect(gain);
        inputNode = filter;
      }

      osc.connect(inputNode);
      gain.connect(this.dest(ctx));

      if (harmMix > 0.02) {
        const harmOsc = ctx.createOscillator();
        harmOsc.type = threat.armed ? 'sawtooth' : 'square';
        harmOsc.frequency.setValueAtTime(baseHz * (threat.armed ? 1.505 : 2.0), now);
        const harmGain = ctx.createGain();
        harmGain.gain.setValueAtTime(Math.max(0.0001, targetGain * 0.42 * harmMix), now);
        harmOsc.connect(harmGain);
        harmGain.connect(inputNode);
        harmOsc.start(now);
        harmOsc.stop(now + dur + 0.015);
      }

      osc.start(now);
      osc.stop(now + dur + 0.015);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Quiet rising two-tone blip when the weapons depot restocks own torpedoes.
   */
  playResupplyComplete() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;

    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(660, now);
      osc.frequency.setValueAtTime(990, now + 0.07);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.06, now + 0.01);
      gain.gain.setValueAtTime(0.06, now + 0.07);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);

      osc.connect(gain);
      gain.connect(this.dest(ctx));

      osc.start(now);
      osc.stop(now + 0.22);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Twin Pulse Laser firing zap.
   */
  playLaserZap() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;

    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(850, now);
      osc.frequency.exponentialRampToValueAtTime(110, now + 0.12);

      gain.gain.setValueAtTime(0.2, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);

      osc.connect(gain);
      gain.connect(this.dest(ctx));

      osc.start(now);
      osc.stop(now + 0.13);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Heavy Railgun hold-to-charge hum.
   */
  playRailgunCharge() {
    // The dreadnought's fixed Wave Motion Gun has its own charge sound (startMainGunCharge).
    if (this.mainGunShip || this.railgunDisabled) return false;
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;

    try {
      this.stopRailgunCharge(true);

      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(55, now);
      osc.frequency.exponentialRampToValueAtTime(260, now + 1.2);

      gain.gain.setValueAtTime(0.05, now);
      gain.gain.linearRampToValueAtTime(0.25, now + 1.2);

      osc.connect(gain);
      gain.connect(this.dest(ctx));

      osc.start(now);
      osc.stop(now + 1.25);

      const handle = { osc, gain, timerId: null };
      handle.timerId = setTimeout(() => {
        if (this.railgunCharge === handle) {
          this.railgunCharge = null;
        }
        try {
          osc.disconnect();
        } catch (e) {}
        try {
          gain.disconnect();
        } catch (e) {}
      }, 1260);
      this.railgunCharge = handle;

      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Smoothly stops and cleans up active railgun charge oscillator.
   */
  stopRailgunCharge(immediate = false) {
    if (!this.railgunCharge) return false;

    const rc = this.railgunCharge;
    this.railgunCharge = null;

    if (rc.timerId) {
      clearTimeout(rc.timerId);
      rc.timerId = null;
    }

    try {
      const now = this.ctx?.currentTime || 0;
      if (rc.gain?.gain?.setTargetAtTime) {
        rc.gain.gain.setTargetAtTime(0, now, immediate ? 0.005 : 0.02);
      } else if (rc.gain?.gain) {
        rc.gain.gain.value = 0;
      }
    } catch (e) {
      try {
        if (rc.gain?.gain) rc.gain.gain.value = 0;
      } catch (err) {}
    }

    const cleanupDelay = immediate ? 30 : 80;
    setTimeout(() => {
      try {
        rc.osc?.stop?.();
      } catch (e) {}
      try {
        rc.osc?.disconnect?.();
      } catch (e) {}
      try {
        rc.gain?.disconnect?.();
      } catch (e) {}
    }, cleanupDelay);

    return true;
  }

  /**
   * Wave Motion Gun charge: a rising whine (two detuned oscillators through an opening lowpass), a filtered
   * pink-noise swell and a sub throb. The sweep is driven by the real charge progress through
   * updateMainGunCharge(progress) (called every snapshot), not a fixed timer, so the whine ends with the
   * charge. At full charge it holds a quiet steady ready tone with a slow pulse until fire or cancel.
   * Single instance: starting again replaces the running one. Returns true when started, false without
   * audio or when muted.
   */
  startMainGunCharge() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;

    try {
      this.stopMainGunCharge(true);

      const now = ctx.currentTime;
      const init = mainGunChargeLevels(0);
      const master = ctx.createGain();
      master.gain.setValueAtTime(0.0001, now);
      master.gain.linearRampToValueAtTime(0.9, now + 0.25);
      master.connect(this.dest(ctx));

      const nodes = [master];
      const sources = [];

      // Rising whine: two detuned oscillators through an opening lowpass
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(init.lpHz, now);
      lp.Q.value = 1.2;
      const whineGain = ctx.createGain();
      whineGain.gain.setValueAtTime(init.whine, now);
      lp.connect(whineGain);
      whineGain.connect(master);
      nodes.push(lp, whineGain);

      const oscs = [];
      [['triangle', 1.0], ['sawtooth', 1.011]].forEach(([type, detune]) => {
        const osc = ctx.createOscillator();
        osc.type = type;
        osc.frequency.setValueAtTime(70 * detune, now);
        osc.connect(lp);
        osc.start(now);
        sources.push(osc);
        nodes.push(osc);
        oscs.push({ osc, base: 70 * detune });
      });

      // Filtered noise swell
      let tone = { lp, whineGain, oscs, bp: null, noiseGain: null, sub: null, lfo: null, lfoDepth: null };
      const noiseBuf = this.getNoiseBuffer('pink');
      if (noiseBuf) {
        const noise = ctx.createBufferSource();
        noise.buffer = noiseBuf;
        noise.loop = true;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(init.bpHz, now);
        bp.Q.value = 1.4;
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(init.noise, now);
        noise.connect(bp);
        bp.connect(ng);
        ng.connect(master);
        noise.start(now);
        sources.push(noise);
        nodes.push(noise, bp, ng);
        tone = { ...tone, bp, noiseGain: ng };
      }

      // Sub throb whose rate speeds up with charge (LFO 2 -> 14 Hz modulating the sub amplitude)
      const sub = ctx.createOscillator();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(init.subHz, now);
      const subGain = ctx.createGain();
      subGain.gain.value = 0.22;
      const lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(init.lfoHz, now);
      const lfoDepth = ctx.createGain();
      lfoDepth.gain.value = init.lfoDepth;
      lfo.connect(lfoDepth);
      lfoDepth.connect(subGain.gain);
      sub.connect(subGain);
      subGain.connect(master);
      sub.start(now);
      lfo.start(now);
      sources.push(sub, lfo);
      nodes.push(sub, subGain, lfo, lfoDepth);
      tone = { ...tone, sub, lfo, lfoDepth };

      const handle = { master, nodes, sources, tone, timerId: null };
      // Safety net only: the charge normally ends by fire or cancel (stop paths in handleSnapshot / stopAllLoops).
      handle.timerId = setTimeout(() => {
        handle.timerId = null;
        if (this.mainGunCharge === handle) this.stopMainGunCharge(false);
      }, WMG_CHARGE_WATCHDOG_MS);
      this.mainGunCharge = handle;
      return true;
    } catch (e) {
      this.mainGunCharge = null;
      return false;
    }
  }

  /**
   * Drives the running Wave Motion Gun charge tone from the real charge progress (0..1). Uses
   * setTargetAtTime only, so repeated calls retarget the existing nodes and never start new ones.
   * Returns false when no charge is running (or without audio).
   */
  updateMainGunCharge(progress) {
    const h = this.mainGunCharge;
    const ctx = this.ctx;
    if (!h || !h.tone || !ctx) return false;
    try {
      const now = ctx.currentTime;
      const t = h.tone;
      const lv = mainGunChargeLevels(progress);
      const tc = WMG_CHARGE_TC;
      t.lp.frequency.setTargetAtTime(lv.lpHz, now, tc);
      for (const o of t.oscs) o.osc.frequency.setTargetAtTime(o.base * lv.oscMul, now, tc);
      t.whineGain.gain.setTargetAtTime(lv.whine, now, tc);
      if (t.bp) t.bp.frequency.setTargetAtTime(lv.bpHz, now, tc);
      if (t.noiseGain) t.noiseGain.gain.setTargetAtTime(lv.noise, now, tc);
      if (t.sub) t.sub.frequency.setTargetAtTime(lv.subHz, now, tc);
      if (t.lfo) t.lfo.frequency.setTargetAtTime(lv.lfoHz, now, tc);
      if (t.lfoDepth) t.lfoDepth.gain.setTargetAtTime(lv.lfoDepth, now, tc);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Stops the Wave Motion Gun charge whine (fade out; immediate = short ramp).
   */
  stopMainGunCharge(immediate = false) {
    const h = this.mainGunCharge;
    if (!h) return false;
    this.mainGunCharge = null;

    if (h.timerId) {
      clearTimeout(h.timerId);
      h.timerId = null;
    }

    try {
      const now = this.ctx?.currentTime || 0;
      if (h.master?.gain?.setTargetAtTime) {
        h.master.gain.cancelScheduledValues?.(now);
        h.master.gain.setTargetAtTime(0, now, immediate ? 0.005 : 0.05);
      } else if (h.master?.gain) {
        h.master.gain.value = 0;
      }
    } catch (e) {
      try { if (h.master?.gain) h.master.gain.value = 0; } catch (err) {}
    }

    setTimeout(() => {
      for (const s of h.sources || []) {
        try { s.stop?.(); } catch (e) {}
      }
      for (const n of h.nodes || []) {
        try { n.disconnect?.(); } catch (e) {}
      }
    }, immediate ? 40 : 300);
    return true;
  }

  /**
   * Wave Motion Gun discharge: a huge sub drop (80 -> 25 Hz), a bright crack, a ~2.5 s roaring noise body
   * (band-passed pink and brown noise with a falling filter) and a shimmering high tail, through the shared
   * compressor and reverb send pattern.
   */
  playMainGunFire() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;

    try {
      const now = ctx.currentTime;

      const master = ctx.createGain();
      master.gain.value = 0.95;
      if (typeof ctx.createDynamicsCompressor === 'function') {
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -14;
        comp.knee.value = 6;
        comp.ratio.value = 8;
        comp.attack.value = 0.003;
        comp.release.value = 0.3;
        master.connect(comp);
        comp.connect(this.dest(ctx));
      } else {
        master.connect(this.dest(ctx));
      }

      let reverbSend = null;
      if (typeof ctx.createConvolver === 'function') {
        reverbSend = ctx.createGain();
        reverbSend.gain.value = 0.3;
        const convolver = ctx.createConvolver();
        convolver.buffer = this.getReverbImpulse();
        const ret = ctx.createGain();
        ret.gain.value = 0.8;
        reverbSend.connect(convolver);
        convolver.connect(ret);
        ret.connect(master);
      }
      const toReverb = (node) => { if (reverbSend) node.connect(reverbSend); };

      // 1. Deep sub drop
      const sub = ctx.createOscillator();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(80, now);
      sub.frequency.exponentialRampToValueAtTime(25, now + 1.6);
      const subGain = ctx.createGain();
      subGain.gain.setValueAtTime(1.0, now);
      subGain.gain.exponentialRampToValueAtTime(0.001, now + 2.2);
      sub.connect(subGain);
      subGain.connect(master);
      sub.start(now);
      sub.stop(now + 2.25);

      // 2. Bright crack
      const crackBuf = this.getNoiseBuffer('white');
      if (crackBuf) {
        const crack = ctx.createBufferSource();
        crack.buffer = crackBuf;
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 1800;
        const cg = ctx.createGain();
        cg.gain.setValueAtTime(0.9, now);
        cg.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
        crack.connect(hp);
        hp.connect(cg);
        cg.connect(master);
        toReverb(cg);
        crack.start(now);
        crack.stop(now + 0.25);
      }

      // 3. Long roaring body (about 2.5 s): pink bandpass with a falling centre, brown lowpass underneath
      const pinkBuf = this.getNoiseBuffer('pink');
      if (pinkBuf) {
        const roar = ctx.createBufferSource();
        roar.buffer = pinkBuf;
        roar.loop = true;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(2600, now);
        bp.frequency.exponentialRampToValueAtTime(220, now + 2.5);
        bp.Q.value = 0.9;
        const rg = ctx.createGain();
        rg.gain.setValueAtTime(0.0001, now);
        rg.gain.linearRampToValueAtTime(0.85, now + 0.06);
        rg.gain.exponentialRampToValueAtTime(0.001, now + 2.6);
        roar.connect(bp);
        bp.connect(rg);
        rg.connect(master);
        toReverb(rg);
        roar.start(now);
        roar.stop(now + 2.65);
      }
      const brownBuf = this.getNoiseBuffer('brown');
      if (brownBuf) {
        const body = ctx.createBufferSource();
        body.buffer = brownBuf;
        body.loop = true;
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(900, now);
        lp.frequency.exponentialRampToValueAtTime(90, now + 2.4);
        const bg = ctx.createGain();
        bg.gain.setValueAtTime(0.8, now);
        bg.gain.exponentialRampToValueAtTime(0.001, now + 2.6);
        body.connect(lp);
        lp.connect(bg);
        bg.connect(master);
        body.start(now);
        body.stop(now + 2.65);
      }

      // 4. Shimmering high tail: detuned high sines with a fast shimmer
      [2400, 2417, 3600].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now);
        osc.frequency.exponentialRampToValueAtTime(freq * 0.6, now + 2.6);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, now + 0.05);
        g.gain.linearRampToValueAtTime(0.05 - i * 0.012, now + 0.3);
        g.gain.exponentialRampToValueAtTime(0.0005, now + 2.8);
        osc.connect(g);
        g.connect(master);
        toReverb(g);
        osc.start(now);
        osc.stop(now + 2.85);
      });
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Wave Motion Gun slug impact: a short sub thud and a roaring noise burst (about 1.2 s).
   */
  playMainGunImpact() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;

    try {
      const now = ctx.currentTime;
      const sub = ctx.createOscillator();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(90, now);
      sub.frequency.exponentialRampToValueAtTime(28, now + 0.9);
      const sg = ctx.createGain();
      sg.gain.setValueAtTime(0.9, now);
      sg.gain.exponentialRampToValueAtTime(0.001, now + 1.2);
      sub.connect(sg);
      sg.connect(this.dest(ctx));
      sub.start(now);
      sub.stop(now + 1.25);

      const buf = this.getNoiseBuffer('brown');
      if (buf) {
        const n = ctx.createBufferSource();
        n.buffer = buf;
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(2200, now);
        lp.frequency.exponentialRampToValueAtTime(120, now + 1.1);
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.8, now);
        ng.gain.exponentialRampToValueAtTime(0.001, now + 1.2);
        n.connect(lp);
        lp.connect(ng);
        ng.connect(this.dest(ctx));
        n.start(now);
        n.stop(now + 1.25);
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Heavy Railgun hypersonic crack.
   */
  playRailgunFire() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;

    try {
      const now = ctx.currentTime;

      // Heavy low punch
      const sub = ctx.createOscillator();
      const subGain = ctx.createGain();
      sub.type = 'triangle';
      sub.frequency.setValueAtTime(120, now);
      sub.frequency.exponentialRampToValueAtTime(30, now + 0.35);
      subGain.gain.setValueAtTime(0.4, now);
      subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
      sub.connect(subGain);
      subGain.connect(this.dest(ctx));
      sub.start(now);
      sub.stop(now + 0.36);

      // Supersonic noise snap
      const snap = ctx.createBufferSource();
      snap.buffer = this.createNoiseBuffer(0.1);
      const snapGain = ctx.createGain();
      snapGain.gain.setValueAtTime(0.3, now);
      snapGain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
      snap.connect(snapGain);
      snapGain.connect(this.dest(ctx));
      snap.start(now);
      snap.stop(now + 0.09);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Homing Torpedo launch thump & whoosh.
   */
  playTorpedoLaunch() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;

    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(140, now);
      osc.frequency.exponentialRampToValueAtTime(60, now + 0.3);

      gain.gain.setValueAtTime(0.25, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);

      osc.connect(gain);
      gain.connect(this.dest(ctx));

      osc.start(now);
      osc.stop(now + 0.32);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Point-Defense Flak burst detonation boom.
   */
  playFlakDetonation() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;

    try {
      const now = ctx.currentTime;
      const noise = ctx.createBufferSource();
      noise.buffer = this.createNoiseBuffer(0.5);

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(300, now);
      filter.frequency.exponentialRampToValueAtTime(60, now + 0.4);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.35, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);

      noise.connect(filter);
      filter.connect(gain);
      gain.connect(this.dest(ctx));

      noise.start(now);
      noise.stop(now + 0.5);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Conduit rotation click.
   */
  playConduitClick() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;

    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(1600, now);
      gain.gain.setValueAtTime(0.12, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);

      osc.connect(gain);
      gain.connect(this.dest(ctx));

      osc.start(now);
      osc.stop(now + 0.05);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Star Trek LCARS console dual-tone chirp for drawer open/close and pill selection.
   */
  playLcarsChirp(variant = 'select') {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;

    try {
      const now = ctx.currentTime || 0;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';

      let f1 = 1480;
      let f2 = 1760;
      let dur = 0.05;
      let peakGain = 0.07;

      if (variant === 'open') {
        f1 = 1040;
        f2 = 1380;
        dur = 0.055;
        peakGain = 0.065;
      } else if (variant === 'close') {
        f1 = 1220;
        f2 = 880;
        dur = 0.048;
        peakGain = 0.06;
      }

      osc.frequency.setValueAtTime(f1, now);
      osc.frequency.setValueAtTime(f2, now + dur * 0.45);

      gain.gain.setValueAtTime(0.0001, now);
      if (typeof gain.gain.linearRampToValueAtTime === 'function') {
        gain.gain.linearRampToValueAtTime(peakGain, now + 0.006);
      } else {
        gain.gain.setValueAtTime(peakGain, now + 0.006);
      }
      gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

      osc.connect(gain);
      gain.connect(this.dest(ctx));

      osc.start(now);
      osc.stop(now + dur + 0.01);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Circuit breaker toggle snap.
   */
  playBreakerToggle() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;

    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'square';
      osc.frequency.setValueAtTime(340, now);
      gain.gain.setValueAtTime(0.15, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);

      osc.connect(gain);
      gain.connect(this.dest(ctx));

      osc.start(now);
      osc.stop(now + 0.07);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Capacitor energy surge discharge buzz.
   */
  playCapacitorDischarge() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;

    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(220, now);
      osc.frequency.linearRampToValueAtTime(660, now + 0.35);

      gain.gain.setValueAtTime(0.2, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);

      osc.connect(gain);
      gain.connect(this.dest(ctx));

      osc.start(now);
      osc.stop(now + 0.36);
      return true;
    } catch (e) {
      return false;
    }
  }




  /**
   * Returns the audio sink for new sounds: a per-call volume bus when set by playAtVolume(),
   * otherwise the context destination.
   */
  dest(ctx) {
    return this._bus || ctx.destination;
  }

  /**
   * Runs a sound-playing function with all of its nodes routed through a volume bus.
   *
   * @param {number} volume - linear gain 0..1
   * @param {Function} fn - sound player to invoke synchronously
   */
  playAtVolume(volume, fn) {
    const ctx = this.initContext();
    if (!ctx || this.muted || volume >= 0.999) return fn();
    const bus = ctx.createGain();
    bus.gain.value = Math.max(0, volume);
    bus.connect(ctx.destination);
    this._bus = bus;
    try {
      return fn();
    } finally {
      this._bus = null;
    }
  }

  /**
   * Continuous main-engine rocket roar driven by throttle (0..1). Call every snapshot;
   * pass 0 to silence. Lazily builds a looping noise voice (no harmonic-rich
   * oscillators, so there is no periodic "putt-putt"):
   *   - roar: brown noise through a lowpass that opens with throttle (deep body)
   *   - blast: white noise through a wide bandpass (tearing exhaust hiss, grows with throttle)
   *   - sub: brown noise band-limited to ~18-55 Hz (felt rumble, swells with throttle)
   *   - floor: pure 26-34 Hz sine (smooth infrasonic pressure, no harmonics)
   *   - turbulence: very slowly played brown noise modulating the master gain
   */
  updateEngine(throttle = 0) {
    const ctx = this.initContext();
    if (!ctx) return false;
    const level = this.muted ? 0 : Math.max(0, Math.min(1, Number(throttle) || 0));

    try {
      if (!this.engine) {
        if (level <= 0.001) return false;
        const brown = this.getNoiseBuffer('brown');
        const white = this.getNoiseBuffer('white');
        const loopSource = (buffer, rate = 1) => {
          const src = ctx.createBufferSource();
          src.buffer = buffer;
          src.loop = true;
          src.playbackRate.value = rate;
          return src;
        };
        // Random start offsets decorrelate layers that share a cached buffer
        const startAt = (src) => src.start(0, Math.random() * 1.9);

        const gain = ctx.createGain();
        gain.gain.value = 0;
        // Turbulence stage: base 1.0, slow random wobble added to its gain param
        const turbulence = ctx.createGain();
        turbulence.gain.value = 1.0;
        gain.connect(turbulence);
        turbulence.connect(ctx.destination);

        const roarSrc = loopSource(brown);
        const roarFilter = ctx.createBiquadFilter();
        roarFilter.type = 'lowpass';
        roarFilter.frequency.value = 300;
        roarFilter.Q.value = 0.5;
        const roarGain = ctx.createGain();
        roarGain.gain.value = 1.0;
        roarSrc.connect(roarFilter);
        roarFilter.connect(roarGain);
        roarGain.connect(gain);

        const blastSrc = loopSource(white);
        const blastFilter = ctx.createBiquadFilter();
        blastFilter.type = 'bandpass';
        blastFilter.frequency.value = 700;
        blastFilter.Q.value = 0.45;
        const blastGain = ctx.createGain();
        blastGain.gain.value = 0.05;
        blastSrc.connect(blastFilter);
        blastFilter.connect(blastGain);
        blastGain.connect(gain);

        // Felt sub-bass (~20-55 Hz): brown noise through two cascaded lowpasses
        // (24 dB/oct) so only bone-shaking rumble remains, with a highpass at 18 Hz
        // to drop inaudible DC drift that would waste speaker excursion.
        const subSrc = loopSource(brown);
        const subLp1 = ctx.createBiquadFilter();
        subLp1.type = 'lowpass';
        subLp1.frequency.value = 55;
        subLp1.Q.value = 0.7;
        const subLp2 = ctx.createBiquadFilter();
        subLp2.type = 'lowpass';
        subLp2.frequency.value = 55;
        subLp2.Q.value = 0.7;
        const subHp = ctx.createBiquadFilter();
        subHp.type = 'highpass';
        subHp.frequency.value = 18;
        subHp.Q.value = 0.7;
        const subGain = ctx.createGain();
        subGain.gain.value = 1.5;
        subSrc.connect(subLp1);
        subLp1.connect(subLp2);
        subLp2.connect(subHp);
        subHp.connect(subGain);
        subGain.connect(gain);

        // Steady infrasonic foundation: a pure sine has no harmonics, so it is a
        // smooth pressure you feel rather than a pulsing "putt-putt" tone.
        const floorOsc = ctx.createOscillator();
        floorOsc.type = 'sine';
        floorOsc.frequency.value = 28;
        const floorGain = ctx.createGain();
        floorGain.gain.value = 0.3;
        floorOsc.connect(floorGain);
        floorGain.connect(gain);
        floorOsc.start();

        // Brown noise slowed 40x gives smooth random fluctuation of a few Hz
        const wobbleSrc = loopSource(brown, 0.025);
        const wobbleDepth = ctx.createGain();
        wobbleDepth.gain.value = 0.18;
        wobbleSrc.connect(wobbleDepth);
        wobbleDepth.connect(turbulence.gain);

        [roarSrc, blastSrc, subSrc, wobbleSrc].forEach(startAt);
        this.engine = { gain, roarFilter, blastFilter, blastGain, wobbleDepth, subGain, floorOsc, floorGain };
      }

      const now = ctx.currentTime;
      const e = this.engine;
      e.gain.gain.setTargetAtTime(level * 0.3, now, 0.15);
      e.roarFilter.frequency.setTargetAtTime(220 + level * 700, now, 0.2);
      e.blastFilter.frequency.setTargetAtTime(600 + level * 1400, now, 0.2);
      e.blastGain.gain.setTargetAtTime(0.04 + level * level * 0.16, now, 0.2);
      e.wobbleDepth.gain.setTargetAtTime(0.12 + level * 0.12, now, 0.3);
      // Sub-bass swells harder than the rest as throttle opens
      e.subGain.gain.setTargetAtTime(1.5 + level * 2.0, now, 0.3);
      e.floorGain.gain.setTargetAtTime(0.25 + level * 0.45, now, 0.3);
      e.floorOsc.frequency.setTargetAtTime(26 + level * 8, now, 0.4);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Killing blow slow-motion time dilation drone.
   */
  playKillCamSlowMo() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;

    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(90, now);
      osc.frequency.exponentialRampToValueAtTime(45, now + 1.2);

      gain.gain.setValueAtTime(0.3, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 1.2);

      osc.connect(gain);
      gain.connect(this.dest(ctx));

      osc.start(now);
      osc.stop(now + 1.25);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Cached 2 s noise buffer per kind ('white', 'brown' or 'pink'), shared by looping sources.
   * 'pink' uses Paul Kellet's economy filter (darker and less hissy than white).
   */
  getNoiseBuffer(kind = 'white') {
    const ctx = this.initContext();
    if (!ctx) return null;
    if (!this._noiseCache) this._noiseCache = {};
    if (this._noiseCache[kind]) return this._noiseCache[kind];

    const length = Math.floor(ctx.sampleRate * 2);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      if (kind === 'brown') {
        last = (last + 0.02 * white) / 1.02;
        data[i] = last * 3.5;
      } else if (kind === 'pink') {
        b0 = 0.99765 * b0 + white * 0.0990460;
        b1 = 0.96300 * b1 + white * 0.2965164;
        b2 = 0.57000 * b2 + white * 1.0526913;
        data[i] = (b0 + b1 + b2 + white * 0.1848) * 0.11;
      } else {
        data[i] = white;
      }
    }
    this._noiseCache[kind] = buffer;
    return buffer;
  }

  /**
   * Cached 2.2 s stereo synthetic reverb impulse response (decaying noise).
   */
  getReverbImpulse() {
    const ctx = this.initContext();
    if (!ctx) return null;
    if (this._reverbIR) return this._reverbIR;

    const length = Math.floor(ctx.sampleRate * 2.2);
    const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        const t = i / ctx.sampleRate;
        const env = Math.pow(1 - i / length, 2.5) * Math.exp(-3 * t);
        data[i] = (Math.random() * 2 - 1) * env;
      }
    }
    this._reverbIR = buffer;
    return buffer;
  }

  /**
   * Ship destruction explosion (PLAN.md W1). Timeline in seconds from now:
   * 0.0 initial boom; 0.1-1.6 crescendo (rising pink bed, 150-600 Hz brown body, 40
   * irregular accelerating thud/clatter grains and a last-0.45 s riser, saturated through
   * a tanh WaveShaper with a convolver reverb send) over a swelling sub rumble; 1.6
   * climax boom and crack; 1.8-5.5 debris ticks (crack and ticks also feed the reverb);
   * the rumble decays out by 7.0.
   */
  playShipExplosion() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;

    try {
      const now = ctx.currentTime;
      const climax = now + 1.6;

      const master = ctx.createGain();
      master.gain.value = 0.9;
      if (typeof ctx.createDynamicsCompressor === 'function') {
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -12;
        comp.knee.value = 6;
        comp.ratio.value = 8;
        comp.attack.value = 0.003;
        comp.release.value = 0.25;
        master.connect(comp);
        comp.connect(this.dest(ctx));
      } else {
        master.connect(this.dest(ctx));
      }

      // Reverb send (skipped entirely when the context has no ConvolverNode)
      let reverbSend = null;
      if (typeof ctx.createConvolver === 'function') {
        reverbSend = ctx.createGain();
        reverbSend.gain.value = 0.22;
        const convolver = ctx.createConvolver();
        convolver.buffer = this.getReverbImpulse();
        const reverbReturn = ctx.createGain();
        reverbReturn.gain.value = 0.8;
        reverbSend.connect(convolver);
        convolver.connect(reverbReturn);
        reverbReturn.connect(master);
      }
      const toReverb = (node) => {
        if (reverbSend) node.connect(reverbSend);
      };

      // Crescendo bus: gentle tanh saturation when a WaveShaper is available
      const crescBus = ctx.createGain();
      crescBus.gain.value = 1.0;
      if (typeof ctx.createWaveShaper === 'function') {
        const shaper = ctx.createWaveShaper();
        const curve = new Float32Array(1024);
        const norm = Math.tanh(3);
        for (let i = 0; i < 1024; i++) {
          const x = (i / 1023) * 2 - 1;
          curve[i] = Math.tanh(3 * x) / norm;
        }
        shaper.curve = curve;
        shaper.oversample = '4x';
        const crescOut = ctx.createGain();
        crescOut.gain.value = 0.85;
        crescBus.connect(shaper);
        shaper.connect(crescOut);
        crescOut.connect(master);
      } else {
        crescBus.connect(master);
      }
      toReverb(crescBus);

      // 1. Initial boom (t = 0)
      const boomOsc = ctx.createOscillator();
      boomOsc.type = 'sine';
      boomOsc.frequency.setValueAtTime(140, now);
      boomOsc.frequency.exponentialRampToValueAtTime(30, now + 1.0);
      const boomGain = ctx.createGain();
      boomGain.gain.setValueAtTime(0.9, now);
      boomGain.gain.exponentialRampToValueAtTime(0.001, now + 1.4);
      boomOsc.connect(boomGain);
      boomGain.connect(master);
      boomOsc.start(now);
      boomOsc.stop(now + 1.45);

      const blastNoise = ctx.createBufferSource();
      blastNoise.buffer = this.getNoiseBuffer('white');
      const blastLp = ctx.createBiquadFilter();
      blastLp.type = 'lowpass';
      blastLp.frequency.setValueAtTime(2400, now);
      blastLp.frequency.exponentialRampToValueAtTime(160, now + 0.9);
      const blastGain = ctx.createGain();
      blastGain.gain.setValueAtTime(0.7, now);
      blastGain.gain.exponentialRampToValueAtTime(0.001, now + 1.0);
      blastNoise.connect(blastLp);
      blastLp.connect(blastGain);
      blastGain.connect(master);
      blastNoise.start(now);
      blastNoise.stop(now + 1.05);

      // 2. Deep sub rumble (0-7 s): brown noise bed, beating 31/34.5 Hz sines, 5.5 Hz shudder
      const rumbleGain = ctx.createGain();
      rumbleGain.gain.setValueAtTime(0.0001, now);
      rumbleGain.gain.exponentialRampToValueAtTime(0.55, climax);
      rumbleGain.gain.setValueAtTime(0.55, climax + 0.6);
      rumbleGain.gain.exponentialRampToValueAtTime(0.001, now + 7.0);

      const rumbleNoise = ctx.createBufferSource();
      rumbleNoise.buffer = this.getNoiseBuffer('brown');
      rumbleNoise.loop = true;
      const rumbleLp = ctx.createBiquadFilter();
      rumbleLp.type = 'lowpass';
      rumbleLp.frequency.value = 110;
      rumbleLp.Q.value = 0.7;
      rumbleNoise.connect(rumbleLp);
      rumbleLp.connect(rumbleGain);
      rumbleNoise.start(now);
      rumbleNoise.stop(now + 7.1);

      [31, 34.5].forEach((freq) => {
        const sub = ctx.createOscillator();
        sub.type = 'sine';
        sub.frequency.value = freq;
        const subGain = ctx.createGain();
        subGain.gain.value = 0.35;
        sub.connect(subGain);
        subGain.connect(rumbleGain);
        sub.start(now);
        sub.stop(now + 7.1);
      });

      // Series tremolo stage (base 0.8 +/- 0.2) so the shudder scales with the rumble
      // envelope and fades out with it instead of riding on top of the near-silent tail.
      const rumbleTremolo = ctx.createGain();
      rumbleTremolo.gain.value = 0.8;
      rumbleGain.connect(rumbleTremolo);
      rumbleTremolo.connect(master);

      const shudder = ctx.createOscillator();
      shudder.type = 'sine';
      shudder.frequency.value = 5.5;
      const shudderDepth = ctx.createGain();
      shudderDepth.gain.value = 0.2;
      shudder.connect(shudderDepth);
      shudderDepth.connect(rumbleTremolo.gain);
      shudder.start(now);
      shudder.stop(now + 7.1);

      // 3. Crashing crescendo (0.1-1.6 s): pink bed + low-mid body + riser + 40 random grains,
      // all through crescBus (tanh saturation, reverb send).
      const bedNoise = ctx.createBufferSource();
      bedNoise.buffer = this.getNoiseBuffer('pink');
      bedNoise.loop = true;
      const bedBp = ctx.createBiquadFilter();
      bedBp.type = 'bandpass';
      bedBp.Q.value = 0.9;
      bedBp.frequency.setValueAtTime(300, now + 0.1);
      bedBp.frequency.exponentialRampToValueAtTime(4200, climax);
      const bedGain = ctx.createGain();
      bedGain.gain.setValueAtTime(0.0001, now);
      bedGain.gain.setValueAtTime(0.015, now + 0.1);
      bedGain.gain.exponentialRampToValueAtTime(0.32, climax);
      bedGain.gain.exponentialRampToValueAtTime(0.001, climax + 0.3);
      bedNoise.connect(bedBp);
      bedBp.connect(bedGain);
      bedGain.connect(crescBus);
      bedNoise.start(now, Math.random() * 1.5);
      bedNoise.stop(climax + 0.35);

      const bodyNoise = ctx.createBufferSource();
      bodyNoise.buffer = this.getNoiseBuffer('brown');
      bodyNoise.loop = true;
      const bodyBp = ctx.createBiquadFilter();
      bodyBp.type = 'bandpass';
      bodyBp.Q.value = 0.7;
      bodyBp.frequency.setValueAtTime(150, now + 0.1);
      bodyBp.frequency.exponentialRampToValueAtTime(600, climax);
      const bodyGain = ctx.createGain();
      bodyGain.gain.setValueAtTime(0.0001, now);
      bodyGain.gain.exponentialRampToValueAtTime(0.4, climax);
      bodyGain.gain.exponentialRampToValueAtTime(0.001, climax + 0.6);
      bodyNoise.connect(bodyBp);
      bodyBp.connect(bodyGain);
      bodyGain.connect(crescBus);
      bodyNoise.start(now, Math.random() * 1.5);
      bodyNoise.stop(climax + 0.65);

      // Riser: swells into the climax then cuts abruptly (reversed-swell feel)
      const riserNoise = ctx.createBufferSource();
      riserNoise.buffer = this.getNoiseBuffer('pink');
      riserNoise.loop = true;
      const riserHp = ctx.createBiquadFilter();
      riserHp.type = 'highpass';
      riserHp.frequency.setValueAtTime(200, climax - 0.45);
      riserHp.frequency.exponentialRampToValueAtTime(6000, climax);
      const riserGain = ctx.createGain();
      riserGain.gain.setValueAtTime(0.0001, climax - 0.45);
      riserGain.gain.exponentialRampToValueAtTime(0.22, climax);
      riserGain.gain.setValueAtTime(0.0001, climax + 0.02);
      riserNoise.connect(riserHp);
      riserHp.connect(riserGain);
      riserGain.connect(crescBus);
      riserNoise.start(climax - 0.45, Math.random() * 1.5);
      riserNoise.stop(climax + 0.05);

      // Grains: irregular, accelerating times that get louder with progress
      const GRAIN_COUNT = 40;
      const grainTimes = [];
      for (let i = 0; i < GRAIN_COUNT; i++) {
        const u = (i + 0.5) / GRAIN_COUNT;
        const base = 0.1 + 1.48 * (1 - Math.pow(1 - u, 2.2));
        const gap = 1.48 * 2.2 * Math.pow(1 - u, 1.2) / GRAIN_COUNT;
        const jittered = base + (Math.random() - 0.5) * 0.9 * gap;
        grainTimes.push(Math.min(1.58, Math.max(0.1, jittered)));
      }
      grainTimes.sort((a, b) => a - b);
      grainTimes.forEach((offset) => {
        const t = now + offset;
        const p = (offset - 0.1) / 1.5;
        const thud = Math.random() < 0.25;
        const attack = 0.002 + Math.random() * 0.006;
        let length;
        let filter;
        const grain = ctx.createBufferSource();
        filter = ctx.createBiquadFilter();
        if (thud) {
          grain.buffer = this.getNoiseBuffer('brown');
          filter.type = 'lowpass';
          filter.frequency.value = 180 + Math.random() * 420;
          filter.Q.value = 0.7;
          length = 0.08 + Math.random() * 0.12;
        } else {
          grain.buffer = this.getNoiseBuffer('pink');
          filter.type = 'bandpass';
          filter.frequency.value = 800 * Math.pow(3000 / 800, Math.random());
          filter.Q.value = 0.8 + Math.random() * 1.7;
          length = 0.02 + Math.random() * 0.13;
        }
        let peak = (0.05 + 0.28 * Math.pow(p, 1.5)) * (0.6 + 0.4 * Math.random());
        if (thud) peak *= 1.6;
        const end = t + attack + length;
        const grainGain = ctx.createGain();
        grainGain.gain.setValueAtTime(0.0001, t);
        grainGain.gain.exponentialRampToValueAtTime(peak, t + attack);
        grainGain.gain.exponentialRampToValueAtTime(0.001, end);
        grain.loop = true;
        grain.connect(filter);
        filter.connect(grainGain);
        grainGain.connect(crescBus);
        grain.start(t, Math.random() * 1.9);
        grain.stop(end + 0.03);
      });

      // 4. Climax (1.6 s): sub boom, gritty square, noise crack
      const climaxOsc = ctx.createOscillator();
      climaxOsc.type = 'sine';
      climaxOsc.frequency.setValueAtTime(95, climax);
      climaxOsc.frequency.exponentialRampToValueAtTime(22, climax + 2.6);
      const climaxGain = ctx.createGain();
      climaxGain.gain.setValueAtTime(1.0, climax);
      climaxGain.gain.exponentialRampToValueAtTime(0.001, climax + 3.0);
      climaxOsc.connect(climaxGain);
      climaxGain.connect(master);
      climaxOsc.start(climax);
      climaxOsc.stop(climax + 3.05);

      const grit = ctx.createOscillator();
      grit.type = 'square';
      grit.frequency.setValueAtTime(55, climax);
      grit.frequency.exponentialRampToValueAtTime(25, climax + 1.8);
      const gritLp = ctx.createBiquadFilter();
      gritLp.type = 'lowpass';
      gritLp.frequency.value = 180;
      const gritGain = ctx.createGain();
      gritGain.gain.setValueAtTime(0.35, climax);
      gritGain.gain.exponentialRampToValueAtTime(0.001, climax + 1.8);
      grit.connect(gritLp);
      gritLp.connect(gritGain);
      gritGain.connect(master);
      grit.start(climax);
      grit.stop(climax + 1.85);

      const crackNoise = ctx.createBufferSource();
      crackNoise.buffer = this.getNoiseBuffer('white');
      crackNoise.loop = true;
      const crackLp = ctx.createBiquadFilter();
      crackLp.type = 'lowpass';
      crackLp.frequency.setValueAtTime(7000, climax);
      crackLp.frequency.exponentialRampToValueAtTime(90, climax + 2.8);
      const crackGain = ctx.createGain();
      crackGain.gain.setValueAtTime(0.95, climax);
      crackGain.gain.exponentialRampToValueAtTime(0.001, climax + 3.0);
      crackNoise.connect(crackLp);
      crackLp.connect(crackGain);
      crackGain.connect(master);
      toReverb(crackGain);
      crackNoise.start(climax);
      crackNoise.stop(climax + 3.05);

      // 5. Debris tail (climax + 0.2 .. now + 5.5): sparse metallic ticks
      const tailStart = climax + 0.2;
      const tailEnd = now + 5.5;
      const tickTimes = [];
      for (let k = 0; k < 10; k++) {
        tickTimes.push(tailStart + Math.random() * (tailEnd - tailStart));
      }
      tickTimes.sort((a, b) => a - b);
      tickTimes.forEach((t, k) => {
        const peak = 0.18 - 0.15 * (k / 9);
        const decay = 0.06 + Math.random() * 0.06;
        const end = t + 0.003 + decay;

        const tick = ctx.createBufferSource();
        tick.buffer = this.getNoiseBuffer('white');
        const tickBp = ctx.createBiquadFilter();
        tickBp.type = 'bandpass';
        tickBp.frequency.value = 2500 + Math.random() * 3500;
        tickBp.Q.value = 6;
        const tickGain = ctx.createGain();
        tickGain.gain.setValueAtTime(0.0001, t);
        tickGain.gain.exponentialRampToValueAtTime(peak, t + 0.003);
        tickGain.gain.exponentialRampToValueAtTime(0.001, end);
        tick.connect(tickBp);
        tickBp.connect(tickGain);
        tickGain.connect(master);
        toReverb(tickGain);
        tick.start(t, Math.random() * 1.5);
        tick.stop(end + 0.05);
      });

      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Continuous ascending warp charge hum (110Hz + charge * 130Hz).
   * Gentle harmonic triangle + filtered sine tracking charging progress continuously.
   */
  updateWarpChargeSound(active, charge = 0, muted = false) {
    const isMuted = this.muted || muted;
    if (!active || isMuted || charge <= 0) {
      if (this.warpCharge) {
        try {
          const now = this.ctx?.currentTime || 0;
          this.warpCharge.gain.gain.setTargetAtTime(0, now, 0.08);
          const wc = this.warpCharge;
          this.warpCharge = null;
          setTimeout(() => {
            try {
              wc.osc1?.stop();
              wc.osc2?.stop();
              wc.gain?.disconnect();
            } catch (e) {}
          }, 200);
        } catch (e) {
          this.warpCharge = null;
        }
      }
      return false;
    }

    const ctx = this.initContext();
    if (!ctx) return false;

    try {
      const now = ctx.currentTime;
      const progress = Math.max(0, Math.min(1, Number(charge) || 0));

      if (!this.warpCharge) {
        const osc1 = ctx.createOscillator();
        osc1.type = 'triangle';
        const osc2 = ctx.createOscillator();
        osc2.type = 'sine';
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(450, now);
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.001, now);

        osc1.connect(filter);
        osc2.connect(filter);
        filter.connect(gain);
        gain.connect(this.dest(ctx));

        osc1.start(now);
        osc2.start(now);
        this.warpCharge = { osc1, osc2, filter, gain };
      }

      const freq = 110 + progress * 130;
      this.warpCharge.osc1.frequency.setTargetAtTime(freq, now, 0.08);
      this.warpCharge.osc2.frequency.setTargetAtTime(freq * 0.5, now, 0.08);
      this.warpCharge.filter.frequency.setTargetAtTime(350 + progress * 400, now, 0.08);
      this.warpCharge.gain.gain.setTargetAtTime(0.22, now, 0.08);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Star Trek TNG/Kelvin warp jump engagement.
   * Ascending warp core build sweep (55Hz -> 320Hz), high shimmer harmonic (triangle 440Hz -> 1320Hz),
   * bandpass noise swoosh (300Hz -> 3600Hz), culminating around +0.42s in downward snap/thump (880Hz -> 62Hz).
   */
  playWarpEngage() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;

    try {
      const now = ctx.currentTime;

      // 1. Ascending warp core build sweep (55Hz -> 320Hz)
      const core = ctx.createOscillator();
      const coreGain = ctx.createGain();
      core.type = 'sawtooth';
      core.frequency.setValueAtTime(55, now);
      core.frequency.exponentialRampToValueAtTime(320, now + 0.42);
      coreGain.gain.setValueAtTime(0.05, now);
      coreGain.gain.linearRampToValueAtTime(0.28, now + 0.40);
      coreGain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
      core.connect(coreGain);
      coreGain.connect(this.dest(ctx));
      core.start(now);
      core.stop(now + 0.46);

      // 2. High shimmer harmonic (triangle 440Hz -> 1320Hz)
      const shimmer = ctx.createOscillator();
      const shimmerGain = ctx.createGain();
      shimmer.type = 'triangle';
      shimmer.frequency.setValueAtTime(440, now);
      shimmer.frequency.exponentialRampToValueAtTime(1320, now + 0.42);
      shimmerGain.gain.setValueAtTime(0.02, now);
      shimmerGain.gain.linearRampToValueAtTime(0.18, now + 0.38);
      shimmerGain.gain.exponentialRampToValueAtTime(0.001, now + 0.44);
      shimmer.connect(shimmerGain);
      shimmerGain.connect(this.dest(ctx));
      shimmer.start(now);
      shimmer.stop(now + 0.45);

      // 3. Bandpass noise swoosh (300Hz -> 3600Hz)
      const noise = ctx.createBufferSource();
      noise.buffer = this.createNoiseBuffer(0.5);
      const noiseFilter = ctx.createBiquadFilter();
      noiseFilter.type = 'bandpass';
      noiseFilter.frequency.setValueAtTime(300, now);
      noiseFilter.frequency.exponentialRampToValueAtTime(3600, now + 0.42);
      noiseFilter.Q.setValueAtTime(3.0, now);
      const noiseGain = ctx.createGain();
      noiseGain.gain.setValueAtTime(0.05, now);
      noiseGain.gain.linearRampToValueAtTime(0.25, now + 0.40);
      noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.46);
      noise.connect(noiseFilter);
      noiseFilter.connect(noiseGain);
      noiseGain.connect(this.dest(ctx));
      noise.start(now);
      noise.stop(now + 0.48);

      // 4. Downward Star Trek warp snap/thump around +0.42s (880Hz -> 62Hz)
      const snap = ctx.createOscillator();
      const snapGain = ctx.createGain();
      snap.type = 'sine';
      snap.frequency.setValueAtTime(880, now + 0.40);
      snap.frequency.exponentialRampToValueAtTime(62, now + 0.58);
      snapGain.gain.setValueAtTime(0.001, now);
      snapGain.gain.setValueAtTime(0.35, now + 0.41);
      snapGain.gain.exponentialRampToValueAtTime(0.001, now + 0.62);
      snap.connect(snapGain);
      snapGain.connect(this.dest(ctx));
      snap.start(now + 0.40);
      snap.stop(now + 0.64);

      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Starts smooth subspace warp thrum (68Hz + softly modulated bandpass noise).
   * Active only while ship is in warp transit ('jumping').
   */
  startWarpTravelSound() {
    if (this.muted) return false;
    const ctx = this.initContext();
    if (!ctx) return false;

    if (this.warpTravel) return true;

    try {
      const now = ctx.currentTime;

      const sub = ctx.createOscillator();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(68, now);

      const subGain = ctx.createGain();
      subGain.gain.setValueAtTime(0.2, now);

      const noise = ctx.createBufferSource();
      noise.buffer = this.createNoiseBuffer(2.0);
      noise.loop = true;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(180, now);
      filter.Q.setValueAtTime(2.0, now);

      const noiseGain = ctx.createGain();
      noiseGain.gain.setValueAtTime(0.08, now);

      const masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(0.001, now);
      masterGain.gain.linearRampToValueAtTime(0.22, now + 0.2);

      sub.connect(subGain);
      subGain.connect(masterGain);
      noise.connect(filter);
      filter.connect(noiseGain);
      noiseGain.connect(masterGain);
      masterGain.connect(this.dest(ctx));

      sub.start(now);
      noise.start(now);
      this.warpTravel = { sub, noise, masterGain };
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Stops continuous subspace warp thrum.
   */
  stopWarpTravelSound() {
    if (!this.warpTravel) return;
    try {
      const wt = this.warpTravel;
      this.warpTravel = null;
      const now = this.ctx?.currentTime || 0;
      wt.masterGain.gain.setTargetAtTime(0, now, 0.05);
      setTimeout(() => {
        try {
          wt.sub?.stop();
          wt.noise?.stop();
          wt.masterGain?.disconnect();
        } catch (e) {}
      }, 100);
    } catch (e) {
      this.warpTravel = null;
    }
  }

  /**
   * Heavy de-warp deceleration sub-bass drop (220Hz -> 36Hz) + power-down sag (520Hz -> 75Hz).
   */
  playWarpExitBoom() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;

    try {
      const now = ctx.currentTime;

      // 1. Sub-bass deceleration drop (220Hz -> 36Hz)
      const sub = ctx.createOscillator();
      const subGain = ctx.createGain();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(220, now);
      sub.frequency.exponentialRampToValueAtTime(36, now + 0.45);
      subGain.gain.setValueAtTime(0.38, now);
      subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.52);
      sub.connect(subGain);
      subGain.connect(this.dest(ctx));
      sub.start(now);
      sub.stop(now + 0.54);

      // 2. Power-down sag (520Hz -> 75Hz)
      const sag = ctx.createOscillator();
      const sagGain = ctx.createGain();
      sag.type = 'sawtooth';
      sag.frequency.setValueAtTime(520, now);
      sag.frequency.exponentialRampToValueAtTime(75, now + 0.4);
      sagGain.gain.setValueAtTime(0.18, now);
      sagGain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
      sag.connect(sagGain);
      sagGain.connect(this.dest(ctx));
      sag.start(now);
      sag.stop(now + 0.46);

      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Black hole wormhole entry (~4.5s): deep sub-bass drop (90Hz -> 25Hz) under a slow tremolo,
   * a high-Q bandpass noise whoosh sweeping up (200Hz -> 3kHz), and a shimmering pair of
   * detuned high sines (1200Hz / 1207Hz) fading in for an eerie, cosmic character.
   */
  playWormholeEnter() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;

    try {
      const now = ctx.currentTime;
      const dur = 4.5;

      // 0. Slow wavering groan: detuned saws through a sweeping lowpass with a slow LFO
      const groanFilter = ctx.createBiquadFilter();
      groanFilter.type = 'lowpass';
      groanFilter.Q.setValueAtTime(6.0, now);
      groanFilter.frequency.setValueAtTime(180, now);
      groanFilter.frequency.linearRampToValueAtTime(900, now + 1.8);
      groanFilter.frequency.linearRampToValueAtTime(260, now + 3.4);
      groanFilter.frequency.linearRampToValueAtTime(1400, now + dur);
      const groanGain = ctx.createGain();
      groanGain.gain.setValueAtTime(0.001, now);
      groanGain.gain.linearRampToValueAtTime(0.09, now + 0.9);
      groanGain.gain.setValueAtTime(0.09, now + 3.4);
      groanGain.gain.exponentialRampToValueAtTime(0.001, now + dur);
      const groanLfo = ctx.createOscillator();
      const groanLfoDepth = ctx.createGain();
      groanLfo.type = 'sine';
      groanLfo.frequency.setValueAtTime(0.55, now);
      groanLfoDepth.gain.setValueAtTime(7, now);
      groanLfo.connect(groanLfoDepth);
      groanFilter.connect(groanGain);
      groanGain.connect(this.dest(ctx));
      [55, 55.7, 82.6].forEach((freq) => {
        const saw = ctx.createOscillator();
        saw.type = 'sawtooth';
        saw.frequency.setValueAtTime(freq, now);
        saw.frequency.linearRampToValueAtTime(freq * 1.5, now + 2.2);
        saw.frequency.linearRampToValueAtTime(freq * 0.9, now + dur);
        groanLfoDepth.connect(saw.detune);
        saw.connect(groanFilter);
        saw.start(now);
        saw.stop(now + dur + 0.05);
      });
      groanLfo.start(now);
      groanLfo.stop(now + dur + 0.05);

      // 1. Deep sub-bass drop (90Hz -> 25Hz) with slow tremolo
      const sub = ctx.createOscillator();
      const subEnv = ctx.createGain();
      const tremolo = ctx.createGain();
      const lfo = ctx.createOscillator();
      const lfoDepth = ctx.createGain();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(90, now);
      sub.frequency.exponentialRampToValueAtTime(25, now + dur);
      subEnv.gain.setValueAtTime(0.001, now);
      subEnv.gain.exponentialRampToValueAtTime(0.42, now + 0.9);
      subEnv.gain.setValueAtTime(0.42, now + 3.9);
      subEnv.gain.exponentialRampToValueAtTime(0.001, now + dur);
      tremolo.gain.setValueAtTime(0.7, now);
      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(1.8, now);
      lfoDepth.gain.setValueAtTime(0.3, now);
      lfo.connect(lfoDepth);
      lfoDepth.connect(tremolo.gain);
      sub.connect(subEnv);
      subEnv.connect(tremolo);
      tremolo.connect(this.dest(ctx));
      sub.start(now);
      sub.stop(now + dur + 0.05);
      lfo.start(now);
      lfo.stop(now + dur + 0.05);

      // 2. High-Q bandpass noise whoosh (200Hz -> 3kHz)
      const noise = ctx.createBufferSource();
      noise.buffer = this.createNoiseBuffer(dur + 0.1);
      const noiseFilter = ctx.createBiquadFilter();
      noiseFilter.type = 'bandpass';
      noiseFilter.frequency.setValueAtTime(200, now);
      noiseFilter.frequency.exponentialRampToValueAtTime(3000, now + dur);
      noiseFilter.Q.setValueAtTime(8.0, now);
      const noiseGain = ctx.createGain();
      noiseGain.gain.setValueAtTime(0.02, now);
      noiseGain.gain.linearRampToValueAtTime(0.22, now + 3.8);
      noiseGain.gain.exponentialRampToValueAtTime(0.001, now + dur);
      noise.connect(noiseFilter);
      noiseFilter.connect(noiseGain);
      noiseGain.connect(this.dest(ctx));
      noise.start(now);
      noise.stop(now + dur + 0.1);

      // 3. Shimmering detuned high sines (1200Hz / 1207Hz) fading in
      [1200, 1207].forEach((freq) => {
        const shimmer = ctx.createOscillator();
        const shimmerGain = ctx.createGain();
        shimmer.type = 'sine';
        shimmer.frequency.setValueAtTime(freq, now);
        shimmerGain.gain.setValueAtTime(0.001, now);
        shimmerGain.gain.linearRampToValueAtTime(0.05, now + 3.4);
        shimmerGain.gain.exponentialRampToValueAtTime(0.001, now + dur);
        shimmer.connect(shimmerGain);
        shimmerGain.connect(this.dest(ctx));
        shimmer.start(now);
        shimmer.stop(now + dur + 0.05);
      });

      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Black hole wormhole exit eruption: heavy low-passed noise boom plus a sine drop (140Hz -> 30Hz),
   * and a bright upward chirp (400Hz -> 2400Hz) with a fast decay.
   */
  playWormholeExit() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;

    try {
      const now = ctx.currentTime;

      // 1. Heavy low-passed noise boom
      const boom = ctx.createBufferSource();
      boom.buffer = this.createNoiseBuffer(1.6);
      const boomFilter = ctx.createBiquadFilter();
      boomFilter.type = 'lowpass';
      boomFilter.frequency.setValueAtTime(1400, now);
      boomFilter.frequency.exponentialRampToValueAtTime(140, now + 1.5);
      const boomGain = ctx.createGain();
      boomGain.gain.setValueAtTime(0.7, now);
      boomGain.gain.exponentialRampToValueAtTime(0.001, now + 1.6);
      boom.connect(boomFilter);
      boomFilter.connect(boomGain);
      boomGain.connect(this.dest(ctx));
      boom.start(now);
      boom.stop(now + 1.62);

      // 2. Sine drop (140Hz -> 30Hz)
      const drop = ctx.createOscillator();
      const dropGain = ctx.createGain();
      drop.type = 'sine';
      drop.frequency.setValueAtTime(140, now);
      drop.frequency.exponentialRampToValueAtTime(28, now + 1.6);
      dropGain.gain.setValueAtTime(0.6, now);
      dropGain.gain.exponentialRampToValueAtTime(0.001, now + 1.7);
      drop.connect(dropGain);
      dropGain.connect(this.dest(ctx));
      drop.start(now);
      drop.stop(now + 1.72);

      // 3. Bright upward chirp (400Hz -> 2400Hz)
      const chirp = ctx.createOscillator();
      const chirpGain = ctx.createGain();
      chirp.type = 'triangle';
      chirp.frequency.setValueAtTime(400, now);
      chirp.frequency.exponentialRampToValueAtTime(2400, now + 0.35);
      chirpGain.gain.setValueAtTime(0.001, now);
      chirpGain.gain.linearRampToValueAtTime(0.2, now + 0.04);
      chirpGain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
      chirp.connect(chirpGain);
      chirpGain.connect(this.dest(ctx));
      chirp.start(now);
      chirp.stop(now + 0.47);

      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Two-tone rising Starfleet bridge startup chime (330Hz -> 495Hz).
   */
  playRebootStage1() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;

    try {
      const now = ctx.currentTime;

      // Tone 1: 330 Hz
      const osc1 = ctx.createOscillator();
      const gain1 = ctx.createGain();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(330, now);
      gain1.gain.setValueAtTime(0.2, now);
      gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
      osc1.connect(gain1);
      gain1.connect(this.dest(ctx));
      osc1.start(now);
      osc1.stop(now + 0.18);

      // Tone 2: 495 Hz
      const osc2 = ctx.createOscillator();
      const gain2 = ctx.createGain();
      osc2.type = 'sine';
      osc2.frequency.setValueAtTime(495, now + 0.14);
      gain2.gain.setValueAtTime(0.001, now);
      gain2.gain.setValueAtTime(0.22, now + 0.14);
      gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.36);
      osc2.connect(gain2);
      gain2.connect(this.dest(ctx));
      osc2.start(now + 0.14);
      osc2.stop(now + 0.38);

      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Crisp 3-note ascending C5-E5-G5 harmonic chime (523.25Hz, 659.25Hz, 783.99Hz).
   */
  playRebootComplete() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;

    try {
      const now = ctx.currentTime;
      const notes = [
        { freq: 523.25, time: 0.0, dur: 0.14 },
        { freq: 659.25, time: 0.11, dur: 0.14 },
        { freq: 783.99, time: 0.22, dur: 0.26 },
      ];

      for (const n of notes) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(n.freq, now + n.time);
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.setValueAtTime(0.22, now + n.time);
        gain.gain.exponentialRampToValueAtTime(0.001, now + n.time + n.dur);
        osc.connect(gain);
        gain.connect(this.dest(ctx));
        osc.start(now + n.time);
        osc.stop(now + n.time + n.dur + 0.02);
      }

      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Urgent two-tone klaxon horn blast for reactor meltdown warning (~0.42s duration).
   * Headless-safe, non-overlapping.
   */
  playReactorClaxxon() {
    if (this.muted) return false;
    const ctx = this.initContext() || this.ctx;
    if (!ctx) return false;

    try {
      this.stopReactorClaxxon(true);

      const now = ctx.currentTime || 0;
      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const filter = typeof ctx.createBiquadFilter === 'function' ? ctx.createBiquadFilter() : null;
      const gain = ctx.createGain();

      // Tone 1: Sawtooth 440 Hz -> 392 Hz
      osc1.type = 'sawtooth';
      if (osc1.frequency?.setValueAtTime) {
        osc1.frequency.setValueAtTime(440, now);
        if (typeof osc1.frequency.setValueAtTime === 'function') {
          osc1.frequency.setValueAtTime(392, now + 0.20);
        }
      } else if (osc1.frequency) {
        osc1.frequency.value = 440;
      }

      // Tone 2: Triangle 587 Hz -> 523 Hz
      osc2.type = 'triangle';
      if (osc2.frequency?.setValueAtTime) {
        osc2.frequency.setValueAtTime(587, now);
        if (typeof osc2.frequency.setValueAtTime === 'function') {
          osc2.frequency.setValueAtTime(523, now + 0.20);
        }
      } else if (osc2.frequency) {
        osc2.frequency.value = 587;
      }

      if (filter) {
        filter.type = 'lowpass';
        if (filter.frequency?.setValueAtTime) {
          filter.frequency.setValueAtTime(1400, now);
        }
      }

      if (gain.gain?.setValueAtTime) {
        gain.gain.setValueAtTime(0.001, now);
        if (typeof gain.gain.linearRampToValueAtTime === 'function') {
          gain.gain.linearRampToValueAtTime(0.28, now + 0.03);
          if (typeof gain.gain.setValueAtTime === 'function') {
            gain.gain.setValueAtTime(0.28, now + 0.36);
          }
          if (typeof gain.gain.exponentialRampToValueAtTime === 'function') {
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
          }
        } else {
          gain.gain.value = 0.28;
        }
      } else if (gain.gain) {
        gain.gain.value = 0.28;
      }

      if (filter) {
        osc1.connect?.(filter);
        osc2.connect?.(filter);
        filter.connect?.(gain);
      } else {
        osc1.connect?.(gain);
        osc2.connect?.(gain);
      }

      const destNode = this.masterGain || this.dest(ctx);
      if (destNode) {
        gain.connect?.(destNode);
      }

      if (typeof osc1.start === 'function') osc1.start(now);
      if (typeof osc2.start === 'function') osc2.start(now);
      if (typeof osc1.stop === 'function') osc1.stop(now + 0.44);
      if (typeof osc2.stop === 'function') osc2.stop(now + 0.44);

      const handle = { osc1, osc2, filter, gain, timerId: null };
      handle.timerId = setTimeout(() => {
        if (this.reactorClaxxonNodes === handle) {
          this.reactorClaxxonNodes = null;
        }
        try { osc1.stop?.(); } catch (e) {}
        try { osc2.stop?.(); } catch (e) {}
        try { osc1.disconnect?.(); } catch (e) {}
        try { osc2.disconnect?.(); } catch (e) {}
        try { filter?.disconnect?.(); } catch (e) {}
        try { gain.disconnect?.(); } catch (e) {}
      }, 450);

      this.reactorClaxxonNodes = handle;
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Stops active reactor claxxon audio nodes immediately or smoothly.
   */
  stopReactorClaxxon(immediate = false) {
    if (!this.reactorClaxxonNodes) return false;

    const clax = this.reactorClaxxonNodes;
    this.reactorClaxxonNodes = null;

    if (clax.timerId) {
      clearTimeout(clax.timerId);
      clax.timerId = null;
    }

    try {
      const now = this.ctx?.currentTime || 0;
      if (clax.gain?.gain?.setTargetAtTime) {
        clax.gain.gain.setTargetAtTime(0, now, immediate ? 0.005 : 0.02);
      } else if (clax.gain?.gain) {
        clax.gain.gain.value = 0;
      }
    } catch (e) {
      try {
        if (clax.gain?.gain) clax.gain.gain.value = 0;
      } catch (err) {}
    }

    const cleanupDelay = immediate ? 15 : 60;
    setTimeout(() => {
      try { clax.osc1?.stop?.(); } catch (e) {}
      try { clax.osc2?.stop?.(); } catch (e) {}
      try { clax.osc1?.disconnect?.(); } catch (e) {}
      try { clax.osc2?.disconnect?.(); } catch (e) {}
      try { clax.filter?.disconnect?.(); } catch (e) {}
      try { clax.gain?.disconnect?.(); } catch (e) {}
    }, cleanupDelay);

    return true;
  }

  // ---------------------------------------------------------------------------
  // Ion storm lightning audio, voice alerts, derelict explosion, scramble klaxon
  // ---------------------------------------------------------------------------

  /**
   * Shared ion storm bus: Gain(0.6) -> DynamicsCompressor(-12 dB, 6:1, 3 ms, 150 ms) -> destination,
   * plus one ConvolverNode reverb send (generated 2.5 s stereo exponential-noise IR, wet 0.3).
   * Created lazily. Returns { input, reverb } or null when unavailable.
   */
  getIonStormBus() {
    const ctx = this.initContext() || this.ctx;
    if (!ctx) return null;
    if (this.ionStormBus && this.ionStormBus.ctx === ctx) return this.ionStormBus;
    try {
      const input = ctx.createGain();
      input.gain.value = 0.6;
      let tail = input;
      if (typeof ctx.createDynamicsCompressor === 'function') {
        const comp = ctx.createDynamicsCompressor();
        if (comp.threshold) comp.threshold.value = -12;
        if (comp.ratio) comp.ratio.value = 6;
        if (comp.attack) comp.attack.value = 0.003;
        if (comp.release) comp.release.value = 0.15;
        input.connect(comp);
        tail = comp;
      }
      tail.connect(ctx.destination);

      let reverb = null;
      if (typeof ctx.createConvolver === 'function') {
        const conv = ctx.createConvolver();
        const length = Math.max(1, Math.floor(ctx.sampleRate * 2.5));
        const ir = ctx.createBuffer(2, length, ctx.sampleRate);
        for (let ch = 0; ch < 2; ch++) {
          const data = ir.getChannelData(ch);
          for (let i = 0; i < length; i++) {
            const t = i / ctx.sampleRate;
            data[i] = (Math.random() * 2 - 1) * Math.exp(-3.2 * t);
          }
        }
        conv.buffer = ir;
        const wet = ctx.createGain();
        wet.gain.value = 0.3;
        conv.connect(wet);
        wet.connect(input);
        reverb = conv;
      }
      this.ionStormBus = { ctx, input, reverb };
    } catch (e) {
      this.ionStormBus = null;
    }
    return this.ionStormBus;
  }

  /**
   * One short filtered-noise crackle voice scheduled at `when` (audio-context seconds).
   * Counts toward the 24-voice cap until the source ends.
   */
  _ionCrackleVoice(ctx, bus, when, opts) {
    const src = ctx.createBufferSource();
    src.buffer = this.getNoiseBuffer('white');
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = opts.freq;
    bp.Q.value = opts.q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(Math.max(0.0005, opts.peak), when);
    g.gain.exponentialRampToValueAtTime(0.0005, when + opts.dur);
    let tail = g;
    let panner = null;
    if (typeof ctx.createStereoPanner === 'function') {
      panner = ctx.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, opts.pan));
    }
    src.connect(bp);
    bp.connect(g);
    if (panner) { g.connect(panner); tail = panner; }
    tail.connect(bus.input);
    if (bus.reverb && opts.send > 0) {
      const send = ctx.createGain();
      send.gain.value = opts.send;
      tail.connect(send);
      send.connect(bus.reverb);
      opts.sendNode = send;
    }
    this._ionVoices = (this._ionVoices || 0) + 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this._ionVoices = Math.max(0, (this._ionVoices || 0) - 1);
      try { src.disconnect?.(); } catch (e) {}
      try { bp.disconnect?.(); } catch (e) {}
      try { g.disconnect?.(); } catch (e) {}
      try { panner?.disconnect?.(); } catch (e) {}
      try { opts.sendNode?.disconnect?.(); } catch (e) {}
    };
    src.onended = release;
    src.start(when, Math.random() * 1.9);
    src.stop(when + opts.dur + 0.02);
    return src;
  }

  /**
   * Electric crackle: 5-30 ms white-noise slice through a random 1.5-6 kHz bandpass, exponential
   * decay, panned; 50% chance of a quieter, lower re-strike 10-40 ms later. Max 24 live voices.
   *
   * @param {number} [intensity=1] - 0..1 loudness scale
   * @param {number} [pan=0] - -1..1 stereo position
   * @param {number} [delay=0] - seconds from now
   * @returns {boolean}
   */
  playIonCrackle(intensity = 1, pan = 0, delay = 0) {
    if (this.muted) return false;
    const ctx = this.initContext() || this.ctx;
    if (!ctx) return false;
    if ((this._ionVoices || 0) >= 24) return false;
    try {
      const bus = this.getIonStormBus();
      if (!bus) return false;
      const k = Math.max(0, Math.min(1, Number(intensity) || 0));
      if (k <= 0.001) return false;
      const when = (ctx.currentTime || 0) + Math.max(0, delay);
      const dur = 0.005 + Math.random() * 0.025;
      this._ionCrackleVoice(ctx, bus, when, {
        dur, freq: 1500 + Math.random() * 4500, q: 3 + Math.random() * 5,
        peak: (0.05 + Math.random() * 0.25) * k, pan, send: 0.5,
      });
      if (Math.random() < 0.5 && (this._ionVoices || 0) < 24) {
        const gap = 0.01 + Math.random() * 0.03;
        this._ionCrackleVoice(ctx, bus, when + dur + gap, {
          dur: dur * 0.8, freq: 1000 + Math.random() * 2500, q: 3 + Math.random() * 3,
          peak: (0.03 + Math.random() * 0.12) * k, pan, send: 0.5,
        });
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Warning buzz that builds toward the surge: detuned saws (60-120 Hz + 2x) through a lowpass
   * sweeping 400 -> 1200 Hz, 8 -> 40 Hz amplitude LFO (depth 0.3), ring-modulated 2-4 kHz noise
   * shimmer, overall 0.02 -> 0.15. Single instance; ramps are spread over `timeToSurge` seconds.
   *
   * @param {number} [timeToSurge=3.5]
   * @returns {boolean}
   */
  startIonSurgeBuzz(timeToSurge = 3.5) {
    if (this.muted) return false;
    const ctx = this.initContext() || this.ctx;
    if (!ctx) return false;
    if (this.ionBuzz) return true;
    try {
      const bus = this.getIonStormBus();
      if (!bus) return false;
      const T = Math.max(0.3, Number(timeToSurge) || 3.5);
      const now = ctx.currentTime || 0;
      const f0 = 60 + Math.random() * 60;

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.02, now);
      env.gain.linearRampToValueAtTime(0.15, now + T);
      env.connect(bus.input);

      const am = ctx.createGain();
      am.gain.value = 0.7;
      am.connect(env);

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.Q.value = 2 + Math.random() * 4;
      lp.frequency.setValueAtTime(400, now);
      lp.frequency.linearRampToValueAtTime(1200, now + T);
      lp.connect(am);

      const osc1 = ctx.createOscillator();
      osc1.type = 'sawtooth';
      osc1.frequency.value = f0;
      const osc2 = ctx.createOscillator();
      osc2.type = 'sawtooth';
      osc2.frequency.value = f0 * 2;
      osc1.connect(lp);
      osc2.connect(lp);

      const lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(8, now);
      lfo.frequency.linearRampToValueAtTime(40, now + T);
      const lfoDepth = ctx.createGain();
      lfoDepth.gain.value = 0.3;
      lfo.connect(lfoDepth);
      if (am.gain) lfoDepth.connect(am.gain);

      // Ring-modulated bandpassed noise shimmer
      const noise = ctx.createBufferSource();
      noise.buffer = this.getNoiseBuffer('white');
      noise.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 2000 + Math.random() * 2000;
      bp.Q.value = 3;
      const ring = ctx.createGain();
      ring.gain.value = 0;
      const ringOsc = ctx.createOscillator();
      ringOsc.type = 'sine';
      ringOsc.frequency.value = 300;
      if (ring.gain) ringOsc.connect(ring.gain);
      const shimmer = ctx.createGain();
      shimmer.gain.setValueAtTime(0.01, now);
      shimmer.gain.linearRampToValueAtTime(0.06, now + T);
      noise.connect(bp);
      bp.connect(ring);
      ring.connect(shimmer);
      shimmer.connect(bus.input);

      osc1.start(now);
      osc2.start(now);
      lfo.start(now);
      ringOsc.start(now);
      noise.start(now, Math.random() * 1.9);

      this.ionBuzz = { env, am, lp, osc1, osc2, lfo, lfoDepth, noise, bp, ring, ringOsc, shimmer, timerId: null };
      return true;
    } catch (e) {
      this.ionBuzz = null;
      return false;
    }
  }

  /**
   * Stops the warning buzz with a short ramp (default 0.2 s) and releases its nodes.
   */
  stopIonSurgeBuzz(ramp = 0.2) {
    const b = this.ionBuzz;
    if (!b) return false;
    this.ionBuzz = null;
    const r = Math.max(0.005, Number(ramp) || 0.2);
    try {
      const now = this.ctx?.currentTime || 0;
      for (const node of [b.env, b.shimmer]) {
        const p = node?.gain;
        if (!p) continue;
        try { p.cancelScheduledValues?.(now); } catch (e) {}
        if (p.setTargetAtTime) p.setTargetAtTime(0, now, r / 4);
        else p.value = 0;
      }
    } catch (e) {}
    setTimeout(() => {
      for (const n of [b.osc1, b.osc2, b.lfo, b.noise, b.ringOsc]) {
        try { n?.stop?.(); } catch (e) {}
      }
      for (const n of Object.values(b)) {
        try { n?.disconnect?.(); } catch (e) {}
      }
    }, Math.round(r * 1000) + 40);
    return true;
  }

  /**
   * Surge thunder: sharp saturated crack, 6-12 staggered bandpass body bursts, brown-noise rumble
   * (lowpass sweeping 400 -> 60 Hz, half-wave rectified) with two delayed low-passed copies, per-layer
   * random pan and jitter, reverb send, plus ~12 crackles over 1.2 s.
   *
   * @param {number} [gain=1] - 0..1 overall level (1.0 hit, 0.35 near miss)
   * @returns {boolean}
   */
  playIonSurgeThunder(gain = 1) {
    if (this.muted) return false;
    const ctx = this.initContext() || this.ctx;
    if (!ctx) return false;
    const level = Math.max(0, Math.min(1, Number(gain) || 0));
    if (level <= 0.001) return false;
    try {
      const bus = this.getIonStormBus();
      if (!bus) return false;
      const now = ctx.currentTime || 0;
      const nodes = [];
      let pending = 0;
      const finish = () => {
        pending -= 1;
        if (pending <= 0) {
          for (const n of nodes) { try { n.disconnect?.(); } catch (e) {} }
        }
      };
      const master = ctx.createGain();
      master.gain.value = level;
      master.connect(bus.input);
      nodes.push(master);

      const route = (node, pan, send = 0.35) => {
        let tail = node;
        if (typeof ctx.createStereoPanner === 'function') {
          const p = ctx.createStereoPanner();
          p.pan.value = pan;
          node.connect(p);
          nodes.push(p);
          tail = p;
        }
        tail.connect(master);
        if (bus.reverb && send > 0) {
          const s = ctx.createGain();
          s.gain.value = send * level;
          tail.connect(s);
          s.connect(bus.reverb);
          nodes.push(s);
        }
        nodes.push(node);
      };
      const shaper = (curveFn, drive) => {
        if (typeof ctx.createWaveShaper !== 'function') return null;
        const ws = ctx.createWaveShaper();
        const curve = new Float32Array(1024);
        for (let i = 0; i < 1024; i++) curve[i] = curveFn((i / 511.5 - 1) * drive);
        ws.curve = curve;
        nodes.push(ws);
        return ws;
      };
      const addSource = (src) => {
        pending += 1;
        src.onended = finish;
        nodes.push(src);
      };
      const jitter = () => (Math.random() - 0.5) * 0.06;
      const rpan = () => (Math.random() * 2 - 1) * 0.6;

      // Crack
      {
        const t0 = now + Math.max(0, jitter());
        const src = ctx.createBufferSource();
        src.buffer = this.getNoiseBuffer('white');
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 1500 + Math.random() * 1000;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0005, t0);
        g.gain.linearRampToValueAtTime(0.8, t0 + 0.001);
        g.gain.exponentialRampToValueAtTime(0.0005, t0 + 0.06 + Math.random() * 0.06);
        src.connect(hp);
        hp.connect(g);
        const ws = shaper(Math.tanh, 3 + Math.random() * 2);
        let tail = g;
        if (ws) { g.connect(ws); tail = ws; }
        nodes.push(hp, g);
        route(tail, rpan());
        addSource(src);
        src.start(t0, Math.random() * 1.9);
        src.stop(t0 + 0.12);
      }

      // Body: staggered bandpassed clap bursts
      {
        const count = 6 + Math.floor(Math.random() * 7);
        let t = now + 0.02;
        for (let i = 0; i < count; i++) {
          const src = ctx.createBufferSource();
          src.buffer = this.getNoiseBuffer('white');
          const bp = ctx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.value = Math.random() * 1200 + 100;
          bp.Q.value = 7 + Math.random() * 3;
          const g = ctx.createGain();
          const peak = 0.2 + Math.random() * 0.3;
          g.gain.setValueAtTime(peak, t);
          g.gain.exponentialRampToValueAtTime(0.0005, t + 0.12);
          src.connect(bp);
          bp.connect(g);
          nodes.push(bp);
          route(g, rpan());
          addSource(src);
          src.start(t, Math.random() * 1.9);
          src.stop(t + 0.14);
          t += 0.02 + Math.random() * 0.06;
          if (t > now + 0.55) t = now + 0.55;
        }
      }

      // Rumble and delayed copies
      const rumble = (delay, lpStart, level2, dur) => {
        const t0 = now + delay + Math.max(0, jitter());
        const src = ctx.createBufferSource();
        src.buffer = this.getNoiseBuffer('brown');
        src.loop = true;
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(lpStart, t0);
        lp.frequency.exponentialRampToValueAtTime(60, t0 + Math.max(0.5, dur - 0.5));
        const g = ctx.createGain();
        g.gain.setValueAtTime(level2, t0);
        g.gain.linearRampToValueAtTime(0.0005, t0 + dur);
        src.connect(lp);
        const ws = shaper((x) => Math.max(x, 0), 1);
        let tail = lp;
        if (ws) { lp.connect(ws); tail = ws; }
        tail.connect(g);
        nodes.push(lp);
        route(g, rpan(), 0.4);
        addSource(src);
        src.start(t0, Math.random() * 1.9);
        src.stop(t0 + dur + 0.05);
      };
      rumble(0, 400, 1.0, 3.0);
      rumble(0.15 + Math.random() * 0.25, 250, 0.5, 3.0);
      rumble(0.6 + Math.random() * 0.4, 120, 0.3, 3.0);

      // Crackle burst over 1.2 s
      for (let i = 0; i < 12; i++) {
        this.playIonCrackle(level * (0.5 + Math.random() * 0.5), rpan() * 1.3, (i / 12) * 1.2 + Math.random() * 0.05);
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Derelict munitions explosion (~2.5 s): deep boom, sharp crack, brown rumble, sharp secondary
   * pops from cooking-off ammunition and debris ticks. Routed through dest() so playAtVolume() scales it.
   */
  playDerelictExplosion() {
    if (this.muted) return false;
    const ctx = this.initContext() || this.ctx;
    if (!ctx) return false;
    try {
      const now = ctx.currentTime || 0;
      const out = this.dest(ctx);

      // Boom
      const boom = ctx.createOscillator();
      boom.type = 'sine';
      boom.frequency.setValueAtTime(110, now);
      boom.frequency.exponentialRampToValueAtTime(34, now + 1.2);
      const boomGain = ctx.createGain();
      boomGain.gain.setValueAtTime(0.7, now);
      boomGain.gain.exponentialRampToValueAtTime(0.001, now + 1.4);
      boom.connect(boomGain);
      boomGain.connect(out);
      boom.start(now);
      boom.stop(now + 1.5);

      // Crack
      const crack = ctx.createBufferSource();
      crack.buffer = this.getNoiseBuffer('white');
      const crackFilter = ctx.createBiquadFilter();
      crackFilter.type = 'bandpass';
      crackFilter.frequency.value = 2400;
      crackFilter.Q.value = 0.8;
      const crackGain = ctx.createGain();
      crackGain.gain.setValueAtTime(0.5, now);
      crackGain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
      crack.connect(crackFilter);
      crackFilter.connect(crackGain);
      crackGain.connect(out);
      crack.start(now, Math.random() * 1.9);
      crack.stop(now + 0.35);

      // Rumble
      const rum = ctx.createBufferSource();
      rum.buffer = this.getNoiseBuffer('brown');
      const rumFilter = ctx.createBiquadFilter();
      rumFilter.type = 'lowpass';
      rumFilter.frequency.setValueAtTime(420, now);
      rumFilter.frequency.exponentialRampToValueAtTime(70, now + 2.4);
      const rumGain = ctx.createGain();
      rumGain.gain.setValueAtTime(0.55, now);
      rumGain.gain.exponentialRampToValueAtTime(0.001, now + 2.5);
      rum.connect(rumFilter);
      rumFilter.connect(rumGain);
      rumGain.connect(out);
      rum.start(now, Math.random() * 1.9);
      rum.stop(now + 2.55);

      // Secondary ammunition pops and debris ticks
      const popCount = 6;
      for (let i = 0; i < popCount + 8; i++) {
        const isPop = i < popCount;
        const t = now + (isPop ? 0.12 + Math.random() * 1.7 : 0.6 + Math.random() * 1.8);
        const src = ctx.createBufferSource();
        src.buffer = this.getNoiseBuffer('white');
        const f = ctx.createBiquadFilter();
        f.type = isPop ? 'highpass' : 'bandpass';
        f.frequency.value = isPop ? 1600 + Math.random() * 1200 : 1200 + Math.random() * 2500;
        if (!isPop) f.Q.value = 4;
        const g = ctx.createGain();
        const peak = isPop ? 0.35 + Math.random() * 0.25 : 0.06 + Math.random() * 0.08;
        const dur = isPop ? 0.05 + Math.random() * 0.05 : 0.012;
        g.gain.setValueAtTime(peak, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + dur);
        src.connect(f);
        f.connect(g);
        g.connect(out);
        src.start(t, Math.random() * 1.9);
        src.stop(t + dur + 0.02);
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Engineer-only ion scramble klaxon: one two-tone blast (~0.4 s) per beat. The client pulses it ~1 Hz.
   */
  playIonScrambleKlaxon() {
    if (this.muted) return false;
    const ctx = this.initContext() || this.ctx;
    if (!ctx) return false;
    try {
      this.stopIonScrambleKlaxon(true);
      const now = ctx.currentTime || 0;
      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      osc1.type = 'square';
      osc1.frequency.setValueAtTime(740, now);
      osc1.frequency.setValueAtTime(520, now + 0.2);
      osc2.type = 'triangle';
      osc2.frequency.setValueAtTime(988, now);
      osc2.frequency.setValueAtTime(700, now + 0.2);
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 1800;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.2, now + 0.03);
      gain.gain.setValueAtTime(0.2, now + 0.34);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.4);
      osc1.connect(filter);
      osc2.connect(filter);
      filter.connect(gain);
      gain.connect(this.dest(ctx));
      osc1.start(now);
      osc2.start(now);
      osc1.stop(now + 0.42);
      osc2.stop(now + 0.42);
      const handle = { osc1, osc2, filter, gain, timerId: null };
      handle.timerId = setTimeout(() => {
        if (this.ionKlaxonNodes === handle) this.ionKlaxonNodes = null;
        for (const n of [osc1, osc2, filter, gain]) {
          try { n.disconnect?.(); } catch (e) {}
        }
      }, 450);
      this.ionKlaxonNodes = handle;
      return true;
    } catch (e) {
      return false;
    }
  }

  stopIonScrambleKlaxon(immediate = false) {
    const k = this.ionKlaxonNodes;
    if (!k) return false;
    this.ionKlaxonNodes = null;
    if (k.timerId) clearTimeout(k.timerId);
    try {
      const now = this.ctx?.currentTime || 0;
      if (k.gain?.gain?.setTargetAtTime) k.gain.gain.setTargetAtTime(0, now, immediate ? 0.005 : 0.02);
      else if (k.gain?.gain) k.gain.gain.value = 0;
    } catch (e) {}
    setTimeout(() => {
      for (const n of [k.osc1, k.osc2]) { try { n?.stop?.(); } catch (e) {} }
      for (const n of [k.osc1, k.osc2, k.filter, k.gain]) { try { n?.disconnect?.(); } catch (e) {} }
    }, immediate ? 15 : 60);
    return true;
  }

  /**
   * Returns the URL for a voice alert id, or null when the id is not a safe slug.
   */
  getVoiceAlertUrl(id) {
    return typeof id === 'string' && /^[a-z0-9-]+$/.test(id) ? `/audio/voice/${id}.mp3` : null;
  }

  /**
   * Loads and decodes a voice alert once (cached AudioBuffer). Falls back to a cached HTMLAudioElement
   * when fetch / decodeAudioData is unavailable or fails. Headless-safe: resolves null.
   */
  preloadVoiceAlert(id) {
    const url = this.getVoiceAlertUrl(id);
    if (!url) return Promise.resolve(null);
    if (!this._voiceBuffers) this._voiceBuffers = new Map();
    if (this._voiceBuffers.has(id)) return this._voiceBuffers.get(id);
    const ctx = this.ctx;
    if (!ctx || typeof ctx.decodeAudioData !== 'function' || typeof fetch !== 'function') {
      return Promise.resolve(null);
    }
    const p = (async () => {
      try {
        const res = await fetch(url);
        if (!res || (res.ok === false)) throw new Error('voice fetch failed');
        const data = await res.arrayBuffer();
        const decoded = ctx.decodeAudioData(data);
        const buffer = decoded && typeof decoded.then === 'function' ? await decoded : decoded;
        return buffer || null;
      } catch (e) {
        this._voiceBuffers.delete(id);
        return null;
      }
    })();
    this._voiceBuffers.set(id, p);
    return p;
  }

  /**
   * Plays a spoken starship-computer alert (docs/voice-alerts.md): `/audio/voice/<id>.mp3`.
   * Decoded once into a cached AudioBuffer and played at a fixed gain (0.9) straight to the output,
   * bypassing SFX ducking buses. Falls back to a cached HTMLAudioElement. Never overlaps itself.
   *
   * @param {string} id - Alert id, e.g. 'ion-surge-imminent'
   * @returns {boolean} true when playback started or was queued
   */
  playVoiceAlert(id) {
    if (this.muted) return false;
    const url = this.getVoiceAlertUrl(id);
    if (!url) return false;
    if (typeof this.battleEndedFn === 'function' && this.battleEndedFn()) return false;
    if (!this._voicePlaying) this._voicePlaying = new Set();
    if (this._voicePlaying.has(id)) return false;

    const ctx = this.initContext() || this.ctx;
    const playElement = () => {
      if (typeof Audio !== 'function') return false;
      try {
        if (!this._voiceAudio) this._voiceAudio = new Map();
        let el = this._voiceAudio.get(id);
        if (!el) {
          el = new Audio(url);
          el.preload = 'auto';
          this._voiceAudio.set(id, el);
        }
        el.volume = 0.9;
        el.currentTime = 0;
        this._voicePlaying.add(id);
        el.onended = () => this._voicePlaying.delete(id);
        const r = el.play();
        if (r && typeof r.catch === 'function') r.catch(() => this._voicePlaying.delete(id));
        return true;
      } catch (e) {
        this._voicePlaying.delete(id);
        return false;
      }
    };

    if (!ctx || typeof ctx.decodeAudioData !== 'function' || typeof fetch !== 'function') {
      return playElement();
    }

    const requestedAt = Date.now();
    this._voicePlaying.add(id);
    this.preloadVoiceAlert(id).then((buffer) => {
      if (!this._voicePlaying.has(id)) return;
      const stale = Date.now() - requestedAt > 2500;
      const gated = typeof this.battleEndedFn === 'function' && this.battleEndedFn();
      if (!buffer || stale || gated || this.muted) {
        this._voicePlaying.delete(id);
        if (!buffer && !stale && !gated) playElement();
        return;
      }
      try {
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        const g = ctx.createGain();
        g.gain.value = 0.9;
        src.connect(g);
        g.connect(ctx.destination);
        src.onended = () => {
          this._voicePlaying.delete(id);
          try { src.disconnect?.(); } catch (e) {}
          try { g.disconnect?.(); } catch (e) {}
        };
        this._voiceSource = src;
        src.start(ctx.currentTime || 0);
      } catch (e) {
        this._voicePlaying.delete(id);
      }
    });
    return true;
  }

  // ---------------------------------------------------------------------------
  // NX-01 (Star Trek: Enterprise flavoured) procedural sounds. Original synthesis only.
  // ---------------------------------------------------------------------------

  /**
   * Builds the shared output chain for one NX-01 one-shot: master gain -> optional compressor -> dest,
   * plus an optional reverb send (shared cached impulse). Returns null when nodes are unavailable.
   */
  _nx01Chain(ctx, level = 0.8, reverb = 0.25) {
    const master = ctx.createGain();
    master.gain.value = level;
    if (typeof ctx.createDynamicsCompressor === 'function') {
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.knee.value = 8;
      comp.ratio.value = 6;
      comp.attack.value = 0.003;
      comp.release.value = 0.25;
      master.connect(comp);
      comp.connect(this.dest(ctx));
    } else {
      master.connect(this.dest(ctx));
    }
    let send = null;
    if (reverb > 0 && typeof ctx.createConvolver === 'function') {
      send = ctx.createGain();
      send.gain.value = reverb;
      const convolver = ctx.createConvolver();
      convolver.buffer = this.getReverbImpulse();
      const ret = ctx.createGain();
      ret.gain.value = 0.8;
      send.connect(convolver);
      convolver.connect(ret);
      ret.connect(master);
    }
    return { master, send };
  }

  /** Short bandpassed noise burst helper. Returns the source node (already started). */
  _nx01NoiseBurst(ctx, dest, kind, t0, dur, f0, f1, q, peak) {
    const src = ctx.createBufferSource();
    src.buffer = this.getNoiseBuffer(kind);
    const filt = ctx.createBiquadFilter();
    filt.type = 'bandpass';
    filt.Q.value = q;
    filt.frequency.setValueAtTime(f0, t0);
    filt.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(peak, t0 + Math.min(0.02, dur * 0.2));
    g.gain.exponentialRampToValueAtTime(0.0005, t0 + dur);
    src.connect(filt);
    filt.connect(g);
    g.connect(dest);
    src.start(t0, Math.random() * 1.5);
    src.stop(t0 + dur + 0.02);
    return src;
  }

  /**
   * NX-01 phase cannon: short punchy bright bolt (~0.35 s). Two detuned saw/square oscillators sweep
   * ~2.4 kHz -> ~600 Hz in ~0.18 s through a resonant bandpass with a fast sweep, plus a crackle noise
   * layer and a ring-modulated metallic shimmer tail. Per-shot pitch jitter; rate limited to ~60 ms.
   */
  playNx01PhaseCannon() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;
    if (typeof this.battleEndedFn === 'function' && this.battleEndedFn()) return false;

    try {
      const now = ctx.currentTime;
      if (this._nx01LastPhaseT !== undefined && now - this._nx01LastPhaseT < 0.06 && now >= this._nx01LastPhaseT) return false;
      this._nx01LastPhaseT = now;

      const jitter = 0.94 + Math.random() * 0.12;
      const { master, send } = this._nx01Chain(ctx, 0.7, 0.15);

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 6;
      bp.frequency.setValueAtTime(3200 * jitter, now);
      bp.frequency.exponentialRampToValueAtTime(700 * jitter, now + 0.18);
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.5, now + 0.004);
      env.gain.exponentialRampToValueAtTime(0.08, now + 0.12);
      env.gain.exponentialRampToValueAtTime(0.0005, now + 0.2);
      bp.connect(env);
      env.connect(master);
      if (send) env.connect(send);

      const mk = (type, detune) => {
        const o = ctx.createOscillator();
        o.type = type;
        o.frequency.setValueAtTime(2400 * jitter * detune, now);
        o.frequency.exponentialRampToValueAtTime(600 * jitter * detune, now + 0.18);
        o.connect(bp);
        o.start(now);
        o.stop(now + 0.22);
      };
      mk('sawtooth', 1.0);
      mk('square', 1.012);

      // Crackle: short bright noise
      this._nx01NoiseBurst(ctx, master, 'white', now, 0.12, 5200, 1800, 1.2, 0.22);

      // Metallic ring-mod shimmer tail
      const carrier = ctx.createOscillator();
      carrier.type = 'sine';
      carrier.frequency.setValueAtTime(1500 * jitter, now);
      carrier.frequency.exponentialRampToValueAtTime(900 * jitter, now + 0.35);
      const modOsc = ctx.createOscillator();
      modOsc.type = 'sine';
      modOsc.frequency.value = 410 * jitter;
      const ring = ctx.createGain();
      ring.gain.value = 0;
      modOsc.connect(ring.gain);
      const tail = ctx.createGain();
      tail.gain.setValueAtTime(0.0001, now + 0.03);
      tail.gain.linearRampToValueAtTime(0.16, now + 0.07);
      tail.gain.exponentialRampToValueAtTime(0.0005, now + 0.35);
      carrier.connect(ring);
      ring.connect(tail);
      tail.connect(master);
      if (send) tail.connect(send);
      carrier.start(now);
      modOsc.start(now);
      carrier.stop(now + 0.37);
      modOsc.stop(now + 0.37);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * NX-01 photonic torpedo launch: hollow resonant thoom (sine 120 -> 50 Hz, ~0.25 s), filtered noise
   * whoosh, and a glassy descending chime (detuned sines ~1.5 kHz -> 900 Hz with fast vibrato, ~0.9 s)
   * sent through the reverb.
   */
  playNx01PhotonicTorpedoLaunch() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;
    if (typeof this.battleEndedFn === 'function' && this.battleEndedFn()) return false;

    try {
      const now = ctx.currentTime;
      const { master, send } = this._nx01Chain(ctx, 0.75, 0.4);

      const thump = ctx.createOscillator();
      thump.type = 'sine';
      thump.frequency.setValueAtTime(120, now);
      thump.frequency.exponentialRampToValueAtTime(50, now + 0.25);
      const tg = ctx.createGain();
      tg.gain.setValueAtTime(0.0001, now);
      tg.gain.linearRampToValueAtTime(0.5, now + 0.01);
      tg.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
      thump.connect(tg);
      tg.connect(master);
      thump.start(now);
      thump.stop(now + 0.3);

      this._nx01NoiseBurst(ctx, master, 'pink', now, 0.5, 300, 2200, 0.8, 0.2);

      const base = [1500, 1507, 1893];
      for (let i = 0; i < base.length; i++) {
        const o = ctx.createOscillator();
        o.type = 'sine';
        const f = base[i];
        o.frequency.setValueAtTime(f, now + 0.03);
        o.frequency.exponentialRampToValueAtTime(f * 0.6, now + 0.93);
        const vib = ctx.createOscillator();
        vib.type = 'sine';
        vib.frequency.value = 9 + i * 1.7;
        const vibDepth = ctx.createGain();
        vibDepth.gain.value = f * 0.015;
        vib.connect(vibDepth);
        vibDepth.connect(o.frequency);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, now + 0.03);
        g.gain.linearRampToValueAtTime(0.07, now + 0.06);
        g.gain.exponentialRampToValueAtTime(0.0005, now + 0.93);
        o.connect(g);
        g.connect(master);
        if (send) g.connect(send);
        o.start(now + 0.03);
        vib.start(now + 0.03);
        o.stop(now + 0.95);
        vib.stop(now + 0.95);
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * NX-01 photonic torpedo detonation: crisp bright crack and low thump with a sparkly high tail
   * (randomised high sine pings through the reverb).
   */
  playNx01PhotonicTorpedoImpact() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;
    if (typeof this.battleEndedFn === 'function' && this.battleEndedFn()) return false;

    try {
      const now = ctx.currentTime;
      const { master, send } = this._nx01Chain(ctx, 0.8, 0.45);

      this._nx01NoiseBurst(ctx, master, 'white', now, 0.25, 6000, 900, 0.7, 0.45);
      const thud = ctx.createOscillator();
      thud.type = 'sine';
      thud.frequency.setValueAtTime(140, now);
      thud.frequency.exponentialRampToValueAtTime(40, now + 0.3);
      const tg = ctx.createGain();
      tg.gain.setValueAtTime(0.5, now);
      tg.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
      thud.connect(tg);
      tg.connect(master);
      thud.start(now);
      thud.stop(now + 0.34);

      for (let i = 0; i < 7; i++) {
        const t = now + 0.04 + i * 0.07 + Math.random() * 0.03;
        const o = ctx.createOscillator();
        o.type = 'sine';
        o.frequency.value = 2400 + Math.random() * 2800;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.07 * (1 - i / 9), t + 0.005);
        g.gain.exponentialRampToValueAtTime(0.0005, t + 0.25);
        o.connect(g);
        g.connect(master);
        if (send) g.connect(send);
        o.start(t);
        o.stop(t + 0.27);
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * NX-01 warp reactor charge: continuous rising two-tone pulsing whine with a low throb tracking charge 0..1.
   * Single voice (never stacks); call every snapshot, pass active=false to release.
   */
  updateNx01WarpCharge(active, charge = 0, muted = false) {
    const isMuted = this.muted || muted;
    if (!active || isMuted || charge <= 0) {
      if (this.nx01WarpCharge) {
        const wc = this.nx01WarpCharge;
        this.nx01WarpCharge = null;
        try {
          const now = this.ctx?.currentTime || 0;
          wc.gain.gain.setTargetAtTime(0, now, 0.08);
          setTimeout(() => {
            try {
              wc.oscA?.stop();
              wc.oscB?.stop();
              wc.throb?.stop();
              wc.lfo?.stop();
              wc.gain?.disconnect();
            } catch (e) {}
          }, 250);
        } catch (e) {}
      }
      return false;
    }
    const ctx = this.initContext();
    if (!ctx) return false;

    try {
      const now = ctx.currentTime;
      const p = Math.max(0, Math.min(1, Number(charge) || 0));
      if (!this.nx01WarpCharge) {
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.0001, now);
        gain.connect(this.dest(ctx));
        const filt = ctx.createBiquadFilter();
        filt.type = 'lowpass';
        filt.frequency.value = 900;
        filt.connect(gain);
        const oscA = ctx.createOscillator();
        oscA.type = 'sawtooth';
        const oscB = ctx.createOscillator();
        oscB.type = 'triangle';
        oscA.connect(filt);
        oscB.connect(filt);
        const throb = ctx.createOscillator();
        throb.type = 'sine';
        throb.frequency.value = 48;
        const throbGain = ctx.createGain();
        throbGain.gain.value = 0.5;
        throb.connect(throbGain);
        throbGain.connect(gain);
        // Pulse LFO on the master gain (warp reactor spinning up)
        const lfo = ctx.createOscillator();
        lfo.type = 'sine';
        lfo.frequency.value = 2;
        const lfoDepth = ctx.createGain();
        lfoDepth.gain.value = 0.05;
        lfo.connect(lfoDepth);
        lfoDepth.connect(gain.gain);
        oscA.start(now);
        oscB.start(now);
        throb.start(now);
        lfo.start(now);
        this.nx01WarpCharge = { oscA, oscB, throb, lfo, lfoDepth, filt, gain };
      }
      const w = this.nx01WarpCharge;
      w.oscA.frequency.setTargetAtTime(160 + p * 520, now, 0.1);
      w.oscB.frequency.setTargetAtTime((160 + p * 520) * 1.5, now, 0.1);
      w.filt.frequency.setTargetAtTime(600 + p * 2200, now, 0.1);
      w.lfo.frequency.setTargetAtTime(2 + p * 9, now, 0.1);
      w.lfoDepth.gain.setTargetAtTime(0.03 + p * 0.05, now, 0.1);
      w.gain.gain.setTargetAtTime(0.12 + p * 0.08, now, 0.1);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * NX-01 "go to warp": quick rising whoosh (~0.5 s) into a deep boom, with a bright flash shimmer.
   */
  playNx01WarpEngage() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;
    if (typeof this.battleEndedFn === 'function' && this.battleEndedFn()) return false;

    try {
      const now = ctx.currentTime;
      const { master, send } = this._nx01Chain(ctx, 0.85, 0.35);

      this._nx01NoiseBurst(ctx, master, 'pink', now, 0.55, 200, 5000, 1.0, 0.45);
      const rise = ctx.createOscillator();
      rise.type = 'sawtooth';
      rise.frequency.setValueAtTime(90, now);
      rise.frequency.exponentialRampToValueAtTime(1400, now + 0.5);
      const rf = ctx.createBiquadFilter();
      rf.type = 'lowpass';
      rf.frequency.setValueAtTime(400, now);
      rf.frequency.exponentialRampToValueAtTime(5000, now + 0.5);
      const rg = ctx.createGain();
      rg.gain.setValueAtTime(0.02, now);
      rg.gain.linearRampToValueAtTime(0.22, now + 0.48);
      rg.gain.exponentialRampToValueAtTime(0.001, now + 0.56);
      rise.connect(rf);
      rf.connect(rg);
      rg.connect(master);
      rise.start(now);
      rise.stop(now + 0.58);

      const t1 = now + 0.5;
      const boom = ctx.createOscillator();
      boom.type = 'sine';
      boom.frequency.setValueAtTime(110, t1);
      boom.frequency.exponentialRampToValueAtTime(30, t1 + 1.0);
      const bg = ctx.createGain();
      bg.gain.setValueAtTime(0.0001, t1);
      bg.gain.linearRampToValueAtTime(0.7, t1 + 0.015);
      bg.gain.exponentialRampToValueAtTime(0.001, t1 + 1.1);
      boom.connect(bg);
      bg.connect(master);
      boom.start(t1);
      boom.stop(t1 + 1.15);

      for (const f of [2600, 3900, 5200]) {
        const o = ctx.createOscillator();
        o.type = 'sine';
        o.frequency.setValueAtTime(f, t1);
        o.frequency.exponentialRampToValueAtTime(f * 0.5, t1 + 0.6);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t1);
        g.gain.linearRampToValueAtTime(0.06, t1 + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0005, t1 + 0.6);
        o.connect(g);
        g.connect(master);
        if (send) g.connect(send);
        o.start(t1);
        o.stop(t1 + 0.62);
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * NX-01 drop out of warp: descending whoosh plus a soft thump.
   */
  playNx01WarpExit() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;
    if (typeof this.battleEndedFn === 'function' && this.battleEndedFn()) return false;

    try {
      const now = ctx.currentTime;
      const { master } = this._nx01Chain(ctx, 0.75, 0.25);
      this._nx01NoiseBurst(ctx, master, 'pink', now, 0.7, 4500, 150, 0.9, 0.4);
      const sweep = ctx.createOscillator();
      sweep.type = 'sawtooth';
      sweep.frequency.setValueAtTime(1100, now);
      sweep.frequency.exponentialRampToValueAtTime(70, now + 0.6);
      const sf = ctx.createBiquadFilter();
      sf.type = 'lowpass';
      sf.frequency.setValueAtTime(3500, now);
      sf.frequency.exponentialRampToValueAtTime(200, now + 0.6);
      const sg = ctx.createGain();
      sg.gain.setValueAtTime(0.16, now);
      sg.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
      sweep.connect(sf);
      sf.connect(sg);
      sg.connect(master);
      sweep.start(now);
      sweep.stop(now + 0.67);

      const t1 = now + 0.45;
      const thump = ctx.createOscillator();
      thump.type = 'sine';
      thump.frequency.setValueAtTime(90, t1);
      thump.frequency.exponentialRampToValueAtTime(38, t1 + 0.3);
      const tg = ctx.createGain();
      tg.gain.setValueAtTime(0.0001, t1);
      tg.gain.linearRampToValueAtTime(0.35, t1 + 0.01);
      tg.gain.exponentialRampToValueAtTime(0.001, t1 + 0.35);
      thump.connect(tg);
      tg.connect(master);
      thump.start(t1);
      thump.stop(t1 + 0.37);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * NX-01 impulse hum: continuous warm sawtooth chord (~55 / 82 Hz) through a lowpass with a slow LFO.
   * Gain follows throttle (0..1, max 0.12). Single voice; throttle 0 releases and tears it down.
   */
  updateNx01Impulse(throttle = 0) {
    const level = this.muted ? 0 : Math.max(0, Math.min(1, Number(throttle) || 0));
    if (level <= 0.001) {
      if (this.nx01Impulse) {
        const h = this.nx01Impulse;
        this.nx01Impulse = null;
        try {
          const now = this.ctx?.currentTime || 0;
          h.gain.gain.setTargetAtTime(0, now, 0.1);
          setTimeout(() => {
            try {
              h.oscA?.stop();
              h.oscB?.stop();
              h.lfo?.stop();
              h.gain?.disconnect();
            } catch (e) {}
          }, 300);
        } catch (e) {}
      }
      return false;
    }
    const ctx = this.initContext();
    if (!ctx) return false;

    try {
      const now = ctx.currentTime;
      if (!this.nx01Impulse) {
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.0001, now);
        gain.connect(ctx.destination);
        const filt = ctx.createBiquadFilter();
        filt.type = 'lowpass';
        filt.frequency.value = 220;
        filt.Q.value = 0.7;
        filt.connect(gain);
        const oscA = ctx.createOscillator();
        oscA.type = 'sawtooth';
        oscA.frequency.value = 55;
        const oscB = ctx.createOscillator();
        oscB.type = 'sawtooth';
        oscB.frequency.value = 82.4;
        oscA.connect(filt);
        oscB.connect(filt);
        const lfo = ctx.createOscillator();
        lfo.type = 'sine';
        lfo.frequency.value = 0.35;
        const lfoDepth = ctx.createGain();
        lfoDepth.gain.value = 40;
        lfo.connect(lfoDepth);
        lfoDepth.connect(filt.frequency);
        oscA.start(now);
        oscB.start(now);
        lfo.start(now);
        this.nx01Impulse = { oscA, oscB, lfo, lfoDepth, filt, gain };
      }
      const h = this.nx01Impulse;
      h.gain.gain.setTargetAtTime(0.03 + level * 0.09, now, 0.2);
      h.filt.frequency.setTargetAtTime(180 + level * 260, now, 0.3);
      h.oscA.frequency.setTargetAtTime(55 + level * 4, now, 0.4);
      h.oscB.frequency.setTargetAtTime(82.4 + level * 6, now, 0.4);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Stops all active continuous sound loops (railgun charge, claxxon, engine, warp charge, warp transit).
   */
  stopAllLoops() {
    this.stopRailgunCharge(true);
    this.stopMainGunCharge(true);
    this.stopReactorClaxxon(true);
    this.stopIonSurgeBuzz(0.05);
    this.stopIonScrambleKlaxon(true);
    if (typeof this.updateEngine === 'function') this.updateEngine(0);
    if (typeof this.updateWarpChargeSound === 'function') this.updateWarpChargeSound(false, 0);
    if (typeof this.stopWarpTravelSound === 'function') this.stopWarpTravelSound();
    this.updateNx01WarpCharge(false, 0);
    this.updateNx01Impulse(0);
  }
}

export const MELTDOWN_PULSE_PERIOD_SEC = 1.0;

/**
 * User-facing uppercase display names keyed by internal station ID.
 */
export const STATION_DISPLAY_NAMES = Object.freeze({
  helm: 'HELM',
  weapons: 'GUNNERY',
  engineer: 'ENGINEERING',
});

/**
 * Formats an internal station ID ('helm' | 'weapons' | 'engineer') into its display name.
 *
 * @param {string} station
 * @returns {string}
 */
export function formatStationName(station) {
  const key = String(station || '').toLowerCase();
  return STATION_DISPLAY_NAMES[key] || String(station || '').toUpperCase();
}

/**
 * Resolves which bridge station owns the reactor meltdown claxxon audio.
 * Precedence hierarchy: helm > weapons > engineer.
 *
 * @param {Array} players - Snapshot players list
 * @param {string} team - Team ID ('alpha' or 'omega')
 * @param {string|null} [fallbackStation=null] - Fallback station from ship.claxxonStation
 * @returns {string|null}
 */
export function resolveClaxxonStation(players, team, fallbackStation = null) {
  if (Array.isArray(players)) {
    const crew = players.filter(p => p && !p.isSpectator && p.team === team && p.station);
    if (crew.some(p => p.station === 'helm')) return 'helm';
    if (crew.some(p => p.station === 'weapons')) return 'weapons';
    if (crew.some(p => p.station === 'engineer')) return 'engineer';
  }
  return fallbackStation ?? null;
}

/**
 * Main Client Application Coordinator.
 */
export class BroadsideClient {
  constructor(options = {}) {
    this.wsUrl = options.wsUrl || this.resolveWebSocketUrl();
    this.ws = null;
    this.connected = false;
    this.snapshotDecoder = new SnapshotDeltaDecoder();
    this._lastResyncAt = 0;

    this.playerId = null;
    this.player = null;
    this.team = 'alpha';
    this.station = 'helm';

    // Station takeover consent state
    this.pendingTakeover = null;
    this.incomingTakeover = null;
    this.pendingStationRequest = null;
    this.pendingMatchAction = null;
    this._outboundQueue = [];
    this._noticeTimer = null;
    this._countdownTimer = null;
    this._wasSeated = false;

    this.sound = new SoundSynth();
    this.sound.battleEndedFn = () => this._isBattleEndedOrReplay() || this._isOwnShipDestroyed();
    this._ionSurgeHitUntil = 0;
    this._ionBuzzOn = false;
    this._ionKlaxonBeatAt = -Infinity;
    this._lastNebulaStrikeCount = undefined;

    // Snapshot interpolation state
    this.lastSnapshot = null;
    this.currentSnapshot = null;
    this.lastSnapshotTime = 0;
    // Server-tick timeline interpolation (live play) and a second instance for the 30Hz replay frames
    this.interpolator = new SnapshotInterpolator();
    this.replayInterpolator = new SnapshotInterpolator({ requirePlaying: false });
    this._interpReplayMode = false;
    this._lastReplayInterpFrame = undefined;

    // Adaptive render quality (never allowed to break construction)
    this._qualitySettings = null;
    this._frameMinIntervalMs = 0;
    this._qualityReplayStartAt = -Infinity;
    this._carryRenderEvents = [];
    this._lastRenderedSnapshot = null;
    this._qualityStorage = null;
    this.quality = null;
    try {
      this._qualityStorage = options.qualityStorage ?? getDefaultQualityStorage();
      this.quality = new QualityController({
        isTablet: options.isTablet ?? detectTabletDevice(),
        prefs: loadQualityPrefs(this._qualityStorage),
        urlOverride: parseQualityUrlOverride(globalThis.window?.location?.search),
        log: (reason, settings) => {
          try { console.info(`[quality] ${reason}`, settings); } catch (e) { /* ignore */ }
        },
      });
      this._qualitySettings = this.quality.getSettings();
      this._frameMinIntervalMs = frameCapMinIntervalMs(this._qualitySettings.frameCap);
      try { console.info('[quality] start', this._qualitySettings); } catch (e) { /* ignore */ }
    } catch (e) {
      this.quality = null;
    }

    // Controllers
    this.helm = null;
    this.weapons = null;
    this.engineer = null;
    this.renderer = null;

    this.camera = { x: 0, y: 0, z: 0, zoom: 1 };
    this.running = false;
    this._listeners = [];
    this.pwa = null;
    this.drydockLcars = null;
    this.shipInfo = null;

    // Replay tracking & camera state
    this._wasReplayActive = false;
    this._lastReplayPass = 0;
    this._lastLoopReplayPass = 0;
    this._lastReplayFrameIndex = -1;
    this._lastReplayFrameKey = null;
    this._lastReplayAudioFrameIndex = -1;
    this._lastReplayAudioKey = null;
    this.replayCamera = { x: 0, y: 0, z: 0, zoom: 0.25 };
    this._replayCamInitialized = false;

    // Reactor meltdown alert & claxxon beat state
    this._lastMeltdownBeat = -1;
    this._meltdownBeatTimeMs = null;
    this._meltdownActive = false;

    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      this.init();
    }
  }

  get myStation() {
    return this.station;
  }

  set myStation(val) {
    this.station = val;
  }

  get myTeam() {
    return this.team;
  }

  set myTeam(val) {
    this.team = val;
  }

  /**
   * Resolves WebSocket URL based on window location.
   */
  resolveWebSocketUrl() {
    if (typeof window === 'undefined' || !window.location) {
      return 'ws://localhost:3000/ws';
    }
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${window.location.host}/ws`;
  }

  /**
   * Handles window resize / orientationchange for main SpaceRenderer and active 3D Ship Inspector.
   */
  handleResize() {
    this.renderer?.resize();
    if (this.shipInfo?.isOpen?.()) this.shipInfo.viewer?.resize?.();
    this._minimapDirty = true;
    setTimeout(() => {
      this.renderer?.resize();
      if (this.shipInfo?.isOpen?.()) this.shipInfo.viewer?.resize?.();
    }, 100);
  }

  /**
   * Initializes application, controllers, audio unlock, and connects WebSocket.
   */
  init() {
    if (!this.pwa) {
      this.pwa = initPwa();
    }

    // Unlock Web Audio on first user interaction
    const unlockAudio = () => {
      this.sound.unlock();
      window.removeEventListener('pointerdown', unlockAudio);
      window.removeEventListener('keydown', unlockAudio);
      window.removeEventListener('touchstart', unlockAudio);
    };
    window.addEventListener('pointerdown', unlockAudio);
    window.addEventListener('keydown', unlockAudio);
    window.addEventListener('touchstart', unlockAudio);

    // Initialize Station Controllers
    const sendFn = (msg) => this.send(msg);

    this.helm = new HelmController({ send: sendFn, sound: this.sound, isActive: this.station === 'helm' });
    this.helmController = this.helm;
    this.weapons = new WeaponsController({
      send: sendFn,
      sound: this.sound,
      getCamera: () => this.camera,
      renderer: this.renderer,
      myTeam: this.team,
      isActive: this.station === 'weapons',
    });
    this.weaponsController = this.weapons;
    this.engineer = new EngineerController({ send: sendFn, sound: this.sound, isActive: this.station === 'engineer' });
    this.engineerController = this.engineer;

    // Initialize Viewport Canvas Renderer if available
    const canvas = document.getElementById('space-canvas');
    if (canvas && SpaceRenderer) {
      try {
        this.renderer = new SpaceRenderer(canvas);
        if (this.weapons) this.weapons.renderer = this.renderer;
      } catch (e) {
        // SpaceRenderer initialization fallback
      }
    }

    // Initial resize and deferred layout stabilization
    this.renderer?.resize();
    if (this._qualitySettings) this.applyQuality(this._qualitySettings);
    if (typeof requestAnimationFrame !== 'undefined') {
      requestAnimationFrame(() => this.renderer?.resize());
    }

    // Window resize & orientationchange listeners with 100ms deferred re-measure for tablets
    const handleResize = () => this.handleResize();
    window.addEventListener('resize', handleResize);
    window.addEventListener('orientationchange', handleResize);
    this._listeners.push(() => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('orientationchange', handleResize);
    });

    // ResizeObserver on #viewport-container for aspect ratio tracking
    const viewportEl = document.getElementById('viewport-container');
    if (typeof ResizeObserver !== 'undefined' && viewportEl) {
      this.resizeObserver = new ResizeObserver(() => {
        this.renderer?.resize();
        this._minimapDirty = true;
      });
      this.resizeObserver.observe(viewportEl);
    }

    // Bind UI controls
    this.bindUI();

    // Initial station controller synchronization
    this.syncStationControllers();
    if (typeof document !== 'undefined') {
      document.body?.classList?.toggle('engineer-mode', this.station === 'engineer');
    }

    // Connect WebSocket
    this.connect();

    // Start 60 FPS Render / Interpolation Loop
    this.running = true;
    this.startLoop();
  }

  /**
   * Connects to authoritative server WebSocket.
   */
  connect() {
    if (typeof WebSocket === 'undefined') return;

    this.snapshotDecoder.reset();
    this.interpolator?.reset();
    this.replayInterpolator?.reset();
    this._lastReplayInterpFrame = undefined;
    try {
      this.ws = new WebSocket(this.wsUrl);
    } catch (e) {
      return;
    }

    this.ws.onopen = () => {
      this.connected = true;
      const openState = typeof WebSocket !== 'undefined' ? WebSocket.OPEN : 1;
      while (this._outboundQueue.length > 0 && this.ws && this.ws.readyState === openState) {
        this.ws.send(this._outboundQueue.shift());
      }
    };

    this.ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        this.handleMessage(msg);
      } catch (err) {
        // Ignore unparseable frames
      }
    };

    this.ws.onclose = () => {
      this.connected = false;
      this._outboundQueue = [];
      this.clearStationButtonPending();
      this.clearMatchActionPending();
      // Reconnect after 1.5 seconds
      setTimeout(() => {
        if (this.running) this.connect();
      }, 1500);
    };
  }

  /**
   * Sends JSON message payload over WebSocket, queuing messages sent while CONNECTING.
   */
  send(msg) {
    if (!this.ws) return;
    const openState = typeof WebSocket !== 'undefined' ? WebSocket.OPEN : 1;
    const connectingState = typeof WebSocket !== 'undefined' ? WebSocket.CONNECTING : 0;
    if (this.ws.readyState === openState) {
      this.ws.send(JSON.stringify(msg));
    } else if (this.ws.readyState === connectingState) {
      if (this._outboundQueue.length < 16) {
        this._outboundQueue.push(JSON.stringify(msg));
      }
    }
  }

  /**
   * Handles incoming network messages from server.
   */
  handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case 'welcome': {
        this.playerId = msg.playerId;
        this.player = msg.player;
        if (msg.player?.team) this.team = msg.player.team;
        if (msg.player?.station) this.switchStation(msg.player.station, false);
        if (msg.manifest && !msg.snapshot) {
          this.snapshotDecoder.acceptManifest(msg.manifest);
        }
        if (msg.snapshot) {
          this.snapshotDecoder.acceptWelcome(msg.snapshot, msg.manifest);
          this.handleSnapshot(msg.snapshot);
        }
        break;
      }

      case 'match_init': {
        if (msg.manifest) {
          this.snapshotDecoder.acceptManifest(msg.manifest);
        }
        break;
      }

      case 'snapshot': {
        if (!msg.snapshot) break;
        const full = this.snapshotDecoder.apply(msg);
        if (full) {
          this.handleSnapshot(full);
        } else {
          const now = Date.now();
          if (now - this._lastResyncAt >= 500) {
            this._lastResyncAt = now;
            this.send({ type: 'snapshot_resync' });
          }
        }
        break;
      }

      case 'station_assigned': {
        this.handleStationAssigned(msg);
        break;
      }

      case 'takeover_request': {
        this.showTakeoverPrompt(msg);
        break;
      }

      case 'takeover_pending': {
        this.showStationRequestPending(msg);
        break;
      }

      case 'takeover_result': {
        this.handleTakeoverResult(msg);
        break;
      }

      default:
        break;
    }
  }

  /**
   * Returns this client's entry in the authoritative snapshot player list, or null.
   */
  getMyServerPlayer(snapshot = this.currentSnapshot) {
    if (!this.playerId || !Array.isArray(snapshot?.players)) return null;
    return snapshot.players.find((p) => p && p.id === this.playerId) || null;
  }

  /**
   * True when the server confirms this client is connected, not a spectator, and holds no station.
   */
  isConfirmedUnseated(snapshot = this.currentSnapshot) {
    const me = this.getMyServerPlayer(snapshot);
    return Boolean(this.playerId && me && !me.isSpectator && !me.station);
  }

  /**
   * Applies the diegetic sci-fi progress indicator (.btn-pending) to a button element
   * without mutating textContent or removing child nodes.
   */
  setButtonPending(btn, label = 'WORKING...', options = {}) {
    if (!btn) return false;
    btn.classList?.add?.('btn-pending', 'is-pending');
    if (options.waiting) {
      btn.classList?.add?.('btn-pending-waiting');
    } else {
      btn.classList?.remove?.('btn-pending-waiting');
    }
    if (btn.dataset && typeof btn.dataset === 'object') {
      btn.dataset.pendingLabel = label;
    }
    btn.setAttribute?.('data-pending-label', label);
    btn.setAttribute?.('aria-busy', 'true');
    btn.ariaBusy = 'true';
    return true;
  }

  /**
   * Clears the diegetic sci-fi progress indicator (.btn-pending) from a button element.
   */
  clearButtonPending(btn) {
    if (!btn) return false;
    btn.classList?.remove?.('btn-pending', 'is-pending', 'btn-pending-waiting');
    if (btn.dataset && typeof btn.dataset === 'object' && 'pendingLabel' in btn.dataset) {
      delete btn.dataset.pendingLabel;
    }
    btn.removeAttribute?.('data-pending-label');
    btn.removeAttribute?.('aria-busy');
    btn.ariaBusy = null;
    return true;
  }

  /**
   * Marks the station slot button (and optional top-bar tab / trigger button) as pending
   * while awaiting server station assignment or crew takeover consent.
   */
  setStationButtonPending(team, station, label = 'ASSIGNING...', options = {}) {
    this.clearStationButtonPending();
    const buttons = [];
    if (typeof document !== 'undefined') {
      const slotBtns = document.querySelectorAll?.('.btn-station-slot') || [];
      for (const btn of slotBtns) {
        if (btn && btn.dataset?.team === team && btn.dataset?.station === station && !buttons.includes(btn)) {
          buttons.push(btn);
        }
      }
      if (options.includeTab || team === this.team) {
        const tabBtn = document.getElementById?.(`btn-station-${station}`);
        if (tabBtn && !buttons.includes(tabBtn)) {
          buttons.push(tabBtn);
        }
      }
    }
    if (options.sourceBtn && !buttons.includes(options.sourceBtn)) {
      buttons.push(options.sourceBtn);
    }
    for (const btn of buttons) {
      this.setButtonPending(btn, label, options);
    }
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 5000;
    const timerId = setTimeout(() => {
      this.clearStationButtonPending();
    }, timeoutMs);
    if (typeof timerId?.unref === 'function') timerId.unref();
    this.pendingStationRequest = {
      team,
      station,
      label,
      waiting: Boolean(options.waiting),
      buttons,
      timerId,
    };
  }

  /**
   * Clears any active station button pending indicator and cancels its safety timeout.
   */
  clearStationButtonPending() {
    if (this.pendingStationRequest) {
      if (this.pendingStationRequest.timerId) {
        clearTimeout(this.pendingStationRequest.timerId);
      }
      for (const btn of this.pendingStationRequest.buttons || []) {
        this.clearButtonPending(btn);
      }
      this.pendingStationRequest = null;
    }
    if (typeof document !== 'undefined') {
      const slotOrTabs = document.querySelectorAll?.('.btn-station-slot, .station-tab-btn') || [];
      for (const btn of slotOrTabs) {
        if (btn?.classList?.contains?.('btn-pending') || btn?.classList?.contains?.('is-pending')) {
          this.clearButtonPending(btn);
        }
      }
      const closeBtn = document.getElementById?.('btn-close-lobby');
      if (closeBtn?.classList?.contains?.('btn-pending') || closeBtn?.classList?.contains?.('is-pending')) {
        this.clearButtonPending(closeBtn);
      }
    }
  }

  /**
   * Sends a match launch or restart command and activates the diegetic button progress indicator
   * until the authoritative snapshot confirms the match is live.
   */
  triggerMatchAction(actionType, sourceBtn = null) {
    const label = actionType === 'restart_match' ? 'RESTARTING...' : 'LAUNCHING...';
    this.clearMatchActionPending();
    const buttons = [];
    if (sourceBtn) {
      buttons.push(sourceBtn);
    }
    if (typeof document !== 'undefined') {
      const bridgeLaunchBtn = document.getElementById?.('btn-bridge-launch');
      if (bridgeLaunchBtn && !buttons.includes(bridgeLaunchBtn)) {
        buttons.push(bridgeLaunchBtn);
      }
      if (actionType === 'restart_match') {
        const rematchBtn = document.getElementById?.('btn-outcome-rematch');
        if (rematchBtn && !buttons.includes(rematchBtn)) {
          buttons.push(rematchBtn);
        }
        const restartBtn = document.getElementById?.('btn-restart-match');
        if (restartBtn && !buttons.includes(restartBtn)) {
          buttons.push(restartBtn);
        }
      } else {
        const startBtn = document.getElementById?.('btn-start-match');
        if (startBtn && !buttons.includes(startBtn)) {
          buttons.push(startBtn);
        }
      }
    }
    for (const btn of buttons) {
      this.setButtonPending(btn, label);
    }
    const timerId = setTimeout(() => {
      this.clearMatchActionPending();
    }, 5000);
    if (typeof timerId?.unref === 'function') timerId.unref();
    this.pendingMatchAction = {
      type: actionType,
      label,
      prevState: this.currentSnapshot?.state ?? null,
      prevTick: this.currentSnapshot?.tick ?? null,
      prevSeed: this.currentSnapshot?.sector?.seed ?? null,
      startedAt: Date.now(),
      buttons,
      timerId,
    };
    this.send({ type: actionType });
    this.closeLobby();
  }

  /**
   * Clears any active match launch/restart button pending indicator.
   */
  clearMatchActionPending() {
    if (!this.pendingMatchAction) return;
    if (this.pendingMatchAction.timerId) {
      clearTimeout(this.pendingMatchAction.timerId);
    }
    for (const btn of this.pendingMatchAction.buttons || []) {
      this.clearButtonPending(btn);
    }
    this.pendingMatchAction = null;
  }

  /**
   * Requests a station. Server-confirmed once a playerId exists; local optimistic switch otherwise.
   */
  requestStation(team, station, options = {}) {
    if (!['helm', 'weapons', 'engineer'].includes(station)) return;
    let name;
    if (typeof document !== 'undefined') {
      const v = document.getElementById('player-name-input')?.value;
      if (typeof v === 'string' && v.trim()) name = v.trim();
    }
    if (!this.playerId) {
      this.team = team;
      this.switchStation(station, false);
      this.send({ type: 'join_station', team, station, name: name || 'Commander' });
      this.closeLobby();
      return;
    }
    this.setStationButtonPending(team, station, 'ASSIGNING...', options);
    const msg = { type: 'join_station', team, station };
    if (name) msg.name = name;
    this.send(msg);
  }

  _setHidden(id, hidden) {
    if (typeof document === 'undefined') return null;
    const el = document.getElementById(id);
    if (el?.classList) {
      if (hidden) el.classList.add('hidden');
      else el.classList.remove('hidden');
    }
    return el || null;
  }

  _setText(id, text) {
    if (typeof document === 'undefined') return;
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  }

  _stationLabel(team, station) {
    return `${String(team || '').toUpperCase()} ${formatStationName(station)}`.trim();
  }

  _stopCountdown() {
    if (this._countdownTimer) {
      clearInterval(this._countdownTimer);
      this._countdownTimer = null;
    }
  }

  _startCountdown() {
    this._stopCountdown();
    this.updateTakeoverCountdown();
    if (typeof setInterval === 'function') {
      this._countdownTimer = setInterval(() => this.updateTakeoverCountdown(), 250);
      if (typeof this._countdownTimer?.unref === 'function') this._countdownTimer.unref();
    }
  }

  updateTakeoverCountdown() {
    const nowMs = Date.now();
    if (this.incomingTakeover) {
      const secs = Math.max(0, Math.ceil((this.incomingTakeover.expiresAt - nowMs) / 1000));
      this._setText('takeover-prompt-countdown', `Auto-decline in ${secs}s`);
    }
    if (this.pendingTakeover) {
      const secs = Math.max(0, Math.ceil((this.pendingTakeover.expiresAt - nowMs) / 1000));
      const p = this.pendingTakeover;
      this._setText(
        'station-request-text',
        `Waiting for ${p.occupantName || 'player'} to accept ${this._stationLabel(p.team, p.station)}... (${secs}s)`
      );
    }
    if (!this.incomingTakeover && !this.pendingTakeover) this._stopCountdown();
  }

  /**
   * Shows a short-lived informational notice in the request banner.
   */
  showNotice(text) {
    if (typeof document === 'undefined') return;
    this._setText('station-request-text', text);
    this._setHidden('btn-station-request-cancel', true);
    this._setHidden('station-request-banner', false);
    if (this._noticeTimer) clearTimeout(this._noticeTimer);
    this._noticeTimer = setTimeout(() => {
      this._noticeTimer = null;
      if (!this.pendingTakeover) this._setHidden('station-request-banner', true);
    }, 5000);
    if (typeof this._noticeTimer?.unref === 'function') this._noticeTimer.unref();
  }

  showTakeoverPrompt(msg) {
    this.incomingTakeover = {
      requestId: msg.requestId,
      expiresAt: Date.now() + (Number(msg.expiresInMs) || 15000),
    };
    const target = this._stationLabel(msg.team, msg.station);
    let text = `${msg.requesterName || 'A player'} wants your station (${target}). `;
    if (msg.ifAccepted) {
      text += `Accepting moves you to ${this._stationLabel(msg.ifAccepted.team, msg.ifAccepted.station)}.`;
    } else {
      text += 'Accepting returns you to the drydock.';
    }
    this._setText('takeover-prompt-text', text);
    this._setHidden('takeover-prompt', false);
    this._startCountdown();
  }

  hideTakeoverPrompt() {
    this.incomingTakeover = null;
    this._setHidden('takeover-prompt', true);
    if (!this.pendingTakeover) this._stopCountdown();
  }

  respondToTakeover(accept) {
    const inc = this.incomingTakeover;
    if (inc) this.send({ type: 'station_takeover_response', requestId: inc.requestId, accept: Boolean(accept) });
    this.hideTakeoverPrompt();
  }

  showStationRequestPending(msg) {
    const expiresInMs = Number(msg.expiresInMs) || 15000;
    this.pendingTakeover = {
      requestId: msg.requestId,
      occupantName: msg.occupantName,
      team: msg.team,
      station: msg.station,
      expiresAt: Date.now() + expiresInMs,
    };
    const prevCloseBtn = this.pendingStationRequest?.buttons?.find((b) => b?.id === 'btn-close-lobby') || null;
    this.setStationButtonPending(msg.team, msg.station, 'AWAITING CREW...', {
      waiting: true,
      includeTab: msg.team === this.team,
      sourceBtn: prevCloseBtn,
      timeoutMs: expiresInMs + 1000,
    });
    this._setHidden('btn-station-request-cancel', false);
    this._setHidden('station-request-banner', false);
    this._startCountdown();
  }

  cancelStationRequest() {
    this.clearStationButtonPending();
    if (!this.pendingTakeover) return;
    this.send({ type: 'station_takeover_cancel', requestId: this.pendingTakeover.requestId });
  }

  handleStationAssigned(msg) {
    this.clearStationButtonPending();
    if (msg.station) {
      this.team = msg.team || this.team;
      if (this.player) {
        this.player.team = this.team;
        this.player.station = msg.station;
      }
      const me = this.getMyServerPlayer(this.currentSnapshot);
      if (me) {
        me.team = this.team;
        me.station = msg.station;
      }
      this._wasSeated = true;
      this.switchStation(msg.station, false);
      // Force: the latest snapshot predates this assignment and still lists us as unseated.
      this.closeLobby({ force: true });
      if (msg.byName) {
        this.showNotice(
          `${msg.byName} took your station. You are now at ${this._stationLabel(msg.team, msg.station)}.`
        );
      }
    } else {
      if (this.player) {
        this.player.station = null;
      }
      const me = this.getMyServerPlayer(this.currentSnapshot);
      if (me) {
        me.station = null;
      }
      this._wasSeated = false;
      this.openLobby();
      if (msg.byName) {
        this.showNotice(`${msg.byName} took your station. You have been returned to the drydock.`);
      }
    }
  }

  handleTakeoverResult(msg) {
    if (this.incomingTakeover && (!msg.requestId || this.incomingTakeover.requestId === msg.requestId)) {
      this.hideTakeoverPrompt();
    }
    const wasMine = this.pendingTakeover && (!msg.requestId || this.pendingTakeover.requestId === msg.requestId);
    const matchesPendingBtn =
      this.pendingStationRequest &&
      (!msg.team || this.pendingStationRequest.team === msg.team) &&
      (!msg.station || this.pendingStationRequest.station === msg.station);
    if (wasMine) {
      const occ = this.pendingTakeover.occupantName || 'The player';
      this.pendingTakeover = null;
      this.clearStationButtonPending();
      if (!this.incomingTakeover) this._stopCountdown();
      const target = this._stationLabel(msg.team, msg.station);
      let text = null;
      switch (msg.result) {
        case 'declined': text = `${occ} declined your request for ${target}.`; break;
        case 'expired': text = `${occ} did not respond. Request for ${target} expired.`; break;
        case 'cancelled':
          // 'replaced' means this client just asked for a different station; no notice needed.
          if (msg.reason !== 'replaced') {
            text = msg.reason ? `Request cancelled: ${msg.reason}` : `Request for ${target} cancelled.`;
          }
          break;
        case 'busy': text = `${target} has another request pending.`; break;
        default: break;
      }
      if (text) this.showNotice(text);
      else this._setHidden('station-request-banner', true);
    } else if (msg.result === 'busy') {
      this.clearStationButtonPending();
      this.showNotice(`${this._stationLabel(msg.team, msg.station)} has another request pending.`);
    } else if (matchesPendingBtn && msg.reason !== 'replaced') {
      this.clearStationButtonPending();
    }
  }

  /**
   * Adopts the server-authoritative seat for this client.
   */
  reconcileServerSeat(snapshot) {
    const me = this.getMyServerPlayer(snapshot);
    if (!me || me.isSpectator) return;
    if (me.station) {
      if (['helm', 'weapons', 'engineer'].includes(me.station) && (me.station !== this.station || (me.team && me.team !== this.team))) {
        if (me.team) this.team = me.team;
        this.switchStation(me.station, false);
      }
      if (
        this.pendingStationRequest &&
        !this.pendingTakeover &&
        me.station === this.pendingStationRequest.station &&
        (!me.team || me.team === this.pendingStationRequest.team)
      ) {
        this.clearStationButtonPending();
        this.closeLobby({ force: true });
      }
      this._wasSeated = true;
    } else {
      if (this._wasSeated && !snapshot?.replayActive) this.openLobby();
      this._wasSeated = false;
    }
  }

  /**
   * Returns true while the Drydock / Lobby modal overlay is open.
   */
  _isLobbyOpen() {
    if (typeof document === 'undefined') return false;
    const lobbyEl = document.getElementById('lobby-overlay');
    return Boolean(
      lobbyEl &&
      ((typeof lobbyEl.classList?.contains === 'function' && lobbyEl.classList.contains('active')) ||
        lobbyEl.style?.display === 'flex')
    );
  }

  /**
   * Opens the Drydock / Lobby modal overlay.
   */
  openLobby() {
    if (typeof document === 'undefined') return;
    const lobbyOverlay = document.getElementById('lobby-overlay');
    const btnOpenLobby = document.getElementById('btn-open-lobby');
    if (lobbyOverlay) {
      lobbyOverlay.classList.add('active');
      lobbyOverlay.style.display = 'flex';
    }
    document.body?.classList?.add?.('drydock-open');
    if (btnOpenLobby) {
      btnOpenLobby.classList.add('active');
    }
    if (this.currentSnapshot) {
      this.updateLobbyUI(this.currentSnapshot);
    }
    this.drydockLcars?.syncAll?.();
    this.shipInfo?.syncFromDrydock?.();
    this.syncStationControllers();
  }

  /**
   * Closes the Drydock / Lobby modal overlay.
   */
  closeLobby(options = {}) {
    if (typeof document === 'undefined') return;
    if (!options?.force && this.isConfirmedUnseated()) return;
    this.drydockLcars?.closeAll?.({ silent: true });
    this.shipInfo?.close?.({ silent: true });
    const lobbyOverlay = document.getElementById('lobby-overlay');
    const btnOpenLobby = document.getElementById('btn-open-lobby');
    if (lobbyOverlay) {
      lobbyOverlay.classList.remove('active');
      lobbyOverlay.style.display = 'none';
    }
    document.body?.classList?.remove?.('drydock-open');
    if (btnOpenLobby) {
      btnOpenLobby.classList.remove('active');
    }
    this.syncStationControllers();
    this.renderer?.resize();
  }

  /**
   * Toggles the Drydock / Lobby modal overlay.
   */
  toggleLobby() {
    if (typeof document === 'undefined') return;
    const lobbyOverlay = document.getElementById('lobby-overlay');
    if (lobbyOverlay && (lobbyOverlay.classList.contains('active') || lobbyOverlay.style.display === 'flex')) {
      this.closeLobby();
    } else {
      this.openLobby();
    }
  }

  /**
   * Safely checks whether the battle outcome overlay is currently visible in the DOM.
   *
   * @returns {boolean}
   */
  _isOutcomeOverlayVisible() {
    if (typeof document === 'undefined') return false;
    const el = document.getElementById('battle-outcome-overlay');
    if (!el) return false;
    const isHidden = typeof el.classList?.contains === 'function' ? el.classList.contains('hidden') : false;
    const isDisplayNone = el.style && el.style.display === 'none';
    return !isHidden && !isDisplayNone;
  }

  /**
   * Helper returning whether the current match has ended or replay is active.
   * Returns false when snapshot is null or match state is 'lobby'.
   */
  _isBattleEndedOrReplay(snapshot = this.currentSnapshot) {
    if (this._isOutcomeOverlayVisible()) {
      if (this._meltdownActive) this.updateReactorMeltdownUI(null);
      return true;
    }
    const isEnded = Boolean(snapshot?.replayActive || snapshot?.state === 'gameover' || snapshot?.state === 'game_over' || snapshot?.state === 'restarting');
    if (isEnded && this._meltdownActive) {
      this.updateReactorMeltdownUI(snapshot);
    }
    return isEnded;
  }

  /**
   * Helper returning whether own ship is destroyed or reduced to 0 hull integrity.
   */
  _isOwnShipDestroyed(snapshot = this.currentSnapshot) {
    const shipsSource = (snapshot?.replayActive && snapshot?.replayFrame?.ships) ? snapshot.replayFrame.ships : snapshot?.ships;
    const myShip = shipsSource?.[this.team];
    return Boolean(myShip && (myShip.destroyed === true || (myShip.hullHp !== undefined && myShip.hullHp <= 0)));
  }

  /**
   * Synchronizes station controller activation and top HUD / station telemetry.
   */
  syncStationControllers(snapshot = this.currentSnapshot) {
    const lobbyEl = typeof document !== 'undefined' ? document.getElementById('lobby-overlay') : null;
    const lobbyOpen = Boolean(lobbyEl && (lobbyEl.classList.contains('active') || lobbyEl.style.display === 'flex'));
    const isReplay = Boolean(snapshot?.replayActive);
    const battleEnded = this._isBattleEndedOrReplay(snapshot);
    const shipsSource = (isReplay && snapshot?.replayFrame?.ships) ? snapshot.replayFrame.ships : snapshot?.ships;
    const myShip = shipsSource?.[this.team];
    const enemyTeam = this.team === 'alpha' ? 'omega' : 'alpha';
    const enemyShip = shipsSource?.[enemyTeam];
    const shipDestroyed = this._isOwnShipDestroyed(snapshot);

    if (snapshot) {
      if (this.helm) {
        this.helm.latestSnapshot = snapshot;
        if (myShip) this.helm._lastShip = myShip;
      }
      if (this.weapons) {
        this.weapons.latestSnapshot = snapshot;
        this.weapons.myTeam = this.team;
        if (myShip) this.weapons._lastShip = myShip;
      }
      if (this.engineer) {
        this.engineer.latestSnapshot = snapshot;
        if (myShip) {
          this.engineer.ship = myShip;
          this.engineer.capacitorStates = Array.isArray(myShip.capacitorStates) ? myShip.capacitorStates : null;
        }
      }
    }

    if (lobbyOpen || !this.station || battleEnded || shipDestroyed || this.isConfirmedUnseated(snapshot)) {
      this.helm?.setActive(false);
      this.weapons?.setActive(false);
      this.engineer?.setActive(false);
    } else {
      this.helm?.setActive(this.station === 'helm');
      this.weapons?.setActive(this.station === 'weapons');
      this.engineer?.setActive(this.station === 'engineer');
    }

    if (!snapshot) return;

    this.updateTopHUD(myShip);

    const helmCtrl = this.helmController || this.helm;
    if (helmCtrl && this.station === 'helm') {
      helmCtrl.updateHUD(myShip, enemyShip);
    }
    if (this.weapons && this.station === 'weapons') {
      this.weapons.updateHUD(myShip, enemyShip);
    }
    if (this.engineer && this.station === 'engineer') {
      this.engineer.updateHUD(myShip);
    }
  }

  /**
   * Constructs shallow-cloned render snapshot for instant replay playback.
   * Feeds replayFrame ships, projectiles, tick, and non-destructively maps destroyed asteroids.
   * Deduplicates replay frame events to fire particle bursts exactly once per unique frameIndex.
   */
  buildReplayRenderSnapshot(snapshot) {
    if (!snapshot?.replayActive || !snapshot?.replayFrame) {
      return snapshot;
    }
    const rf = snapshot.replayFrame;
    const replayPass = Math.max(1, Math.round(Number(snapshot.replayPass) || 1));
    const frameIdx = rf.frameIndex !== undefined ? rf.frameIndex : rf.tick;
    const frameKey = `${replayPass}:${frameIdx}`;
    const isNewFrame = frameIdx !== this._lastReplayFrameIndex || frameKey !== this._lastReplayFrameKey;
    if (isNewFrame) {
      this._lastReplayFrameIndex = frameIdx;
      this._lastReplayFrameKey = frameKey;
    }

    const sector = applyReplayFrameToSector(snapshot.sector, rf, { stickyDestroyed: false });

    const replayShips = {};
    if (rf.ships) {
      for (const [id, s] of Object.entries(rf.ships)) {
        if (!s) continue;
        const rebootScale = (s.hullClass && s.hyperspace?.rebootCause !== 'ion_surge')
          ? getHullDescriptor(s.hullClass).ftl.rebootScale
          : 1.0;
        const rebootDuration = s.hyperspace?.rebootDuration ?? (7.0 * rebootScale);
        const stage1Sec = s.hyperspace?.stage1Sec ?? (4.0 * rebootScale);
        replayShips[id] = {
          ...s,
          hyperspace: {
            ...(s.hyperspace || { state: 'ready', charge: 0 }),
            rebootDuration,
            stage1Sec,
          },
          sensorsOnline: s.sensorsOnline ?? (s.hyperspace?.state !== 'jumping' && (s.hyperspace?.state !== 'rebooting' || (s.hyperspace?.rebootTimer ?? 0) >= rebootDuration)),
          externalViewsOnline: s.externalViewsOnline ?? (s.hyperspace?.state !== 'jumping' && (s.hyperspace?.state !== 'rebooting' || (s.hyperspace?.rebootTimer ?? 0) >= stage1Sec)),
          shields: {
            ...(s.shields || {}),
            online: s.shields?.online || { fore: true, aft: true, port: true, starboard: true },
          },
        };
      }
    }

    return {
      ...snapshot,
      tick: rf.tick ?? snapshot.tick,
      slowMoActive: rf.slowMoActive ?? snapshot.slowMoActive,
      ships: rf.ships ? replayShips : snapshot.ships,
      projectiles: rf.projectiles || [],
      events: isNewFrame ? (rf.events || []) : [],
      sector,
    };
  }

  /**
   * Updates replay broadcast camera: frames both ships cleanly at start,
   * then smoothly zooms (<= 1.15) onto the doomed/destroyed victim ship.
   */
  updateReplayCamera(replaySnapshot, dt) {
    if (!replaySnapshot?.ships) return;
    const alpha = replaySnapshot.ships.alpha;
    const omega = replaySnapshot.ships.omega;

    // Determine doomed/destroyed victim ship
    let victim = null;
    if (alpha && (alpha.hullHp <= 0 || (replaySnapshot.winner === 'omega' && alpha.hullHp <= (omega?.hullHp ?? 1000)))) {
      victim = alpha;
    } else if (omega && (omega.hullHp <= 0 || (replaySnapshot.winner === 'alpha' && omega.hullHp <= (alpha?.hullHp ?? 1000)))) {
      victim = omega;
    } else if (replaySnapshot.winner === 'alpha') {
      victim = omega;
    } else if (replaySnapshot.winner === 'omega') {
      victim = alpha;
    }

    const hasBoth = Boolean(alpha?.pos && omega?.pos);
    const midX = hasBoth ? (alpha.pos.x + omega.pos.x) / 2 : (alpha?.pos?.x || omega?.pos?.x || 0);
    const midY = hasBoth ? (alpha.pos.y + omega.pos.y) / 2 : (alpha?.pos?.y || omega?.pos?.y || 0);
    const midZ = hasBoth ? ((alpha.pos.z || 0) + (omega.pos.z || 0)) / 2 : (alpha?.pos?.z || omega?.pos?.z || 0);

    const dist = hasBoth ? Math.hypot(alpha.pos.x - omega.pos.x, alpha.pos.y - omega.pos.y, (alpha.pos.z || 0) - (omega.pos.z || 0)) : 1000;
    const fitZoom = Math.max(0.15, Math.min(0.55, 1200 / (dist + 600)));

    if (!this._replayCamInitialized) {
      this.replayCamera.x = midX;
      this.replayCamera.y = midY;
      this.replayCamera.z = midZ;
      this.replayCamera.zoom = fitZoom;
      this._replayCamInitialized = true;
      return;
    }

    let targetX = midX;
    let targetY = midY;
    let targetZ = midZ;
    let targetZoom = fitZoom;

    if (victim?.pos && (victim.hullHp <= 0 || replaySnapshot.slowMoActive)) {
      targetX = victim.pos.x;
      targetY = victim.pos.y;
      targetZ = victim.pos.z || 0;
      targetZoom = Math.min(1.15, 0.95);
    }

    const lerpRate = Math.min(1.0, (dt || 0.016) * 2.5);
    this.replayCamera.x += (targetX - this.replayCamera.x) * lerpRate;
    this.replayCamera.y += (targetY - this.replayCamera.y) * lerpRate;
    this.replayCamera.z += (targetZ - this.replayCamera.z) * lerpRate;
    this.replayCamera.zoom += (targetZoom - this.replayCamera.zoom) * lerpRate;
    this.replayCamera.zoom = Math.min(1.15, Math.max(0.15, this.replayCamera.zoom));
  }

  /**
   * Updates replay mode class on body, toggles #replay-hud-banner, and updates progress fill.
   */
  updateReplayBanner(snapshot) {
    const isReplay = Boolean(snapshot?.replayActive);
    const replayPass = isReplay ? Math.max(1, Math.round(Number(snapshot?.replayPass) || 1)) : 0;
    const passChanged = isReplay && this._wasReplayActive && replayPass !== this._lastReplayPass;

    if ((isReplay && !this._wasReplayActive) || passChanged) {
      if (isReplay && !this._wasReplayActive && typeof this.closeLobby === 'function') {
        this.closeLobby({ force: true });
      }
      this._lastReplayFrameIndex = -1;
      this._lastReplayFrameKey = null;
      this._lastReplayAudioFrameIndex = -1;
      this._lastReplayAudioKey = null;
      this._replayCamInitialized = false;
      if (Array.isArray(this._carryRenderEvents)) {
        this._carryRenderEvents = [];
      }
      this.replayInterpolator?.reset?.();
      this._lastReplayInterpFrame = undefined;
    } else if (!isReplay && this._wasReplayActive) {
      this._lastReplayFrameIndex = -1;
      this._lastReplayFrameKey = null;
      this._lastReplayAudioFrameIndex = -1;
      this._lastReplayAudioKey = null;
      this._replayCamInitialized = false;
    }
    this._wasReplayActive = isReplay;
    this._lastReplayPass = replayPass;

    if (typeof document !== 'undefined') {
      document.body?.classList?.toggle('replay-mode', isReplay);

      const banner = document.getElementById('replay-hud-banner');
      if (banner) {
        if (isReplay) {
          banner.classList.remove('hidden');
        } else {
          banner.classList.add('hidden');
        }
      }

      const label = banner?.querySelector?.('.replay-banner-label') || document.querySelector?.('.replay-banner-label');
      if (label) {
        const totalPasses = Math.round(Number(snapshot?.replayTotalPasses) || 0);
        label.textContent = (isReplay && replayPass >= 1 && totalPasses > 1)
          ? `INSTANT REPLAY — CAMERA ${replayPass}/${totalPasses}`
          : 'INSTANT REPLAY — FINAL IMPACT';
      }

      const fill = document.getElementById('replay-progress-fill');
      if (fill) {
        const pct = Math.max(0, Math.min(100, Math.round((snapshot?.replayProgress || 0) * 100)));
        fill.style.width = `${pct}%`;
      }
    }
  }

  /**
   * Updates battle conclusion overlay: displays Victorious or Destroyed banner
   * when battle concludes, keeping exact casing with zero decorative emojis.
   */
  updateBattleOutcomeOverlay(snapshot) {
    if (typeof document === 'undefined') return;

    const overlay = document.getElementById('battle-outcome-overlay');
    if (!overlay) return;

    const isGameOver = snapshot?.state === 'gameover' || snapshot?.state === 'game_over';
    if (!isGameOver || snapshot?.replayActive) {
      overlay.classList.add('hidden');
      overlay.classList.remove('outcome-victorious', 'outcome-destroyed', 'outcome-draw');
      return;
    }

    overlay.classList.remove('hidden', 'outcome-victorious', 'outcome-destroyed', 'outcome-draw');

    const titleEl = document.getElementById('battle-outcome-title');
    const subtitleEl = document.getElementById('battle-outcome-subtitle');

    if (snapshot.winner === 'alpha' || snapshot.winner === 'omega') {
      const isWinner = this.team === snapshot.winner;
      overlay.classList.add(isWinner ? 'outcome-victorious' : 'outcome-destroyed');
      if (titleEl) {
        titleEl.textContent = isWinner ? 'Victorious' : 'Destroyed';
      }
      if (subtitleEl) {
        if (isWinner) {
          subtitleEl.textContent = 'HOSTILE VESSEL ELIMINATED — SECTOR CONTROL SECURED';
        } else {
          const enemyShipName = snapshot.winner === 'omega' ? 'KRS VANGUARD' : 'UNS HYPERION';
          const myShip = snapshot?.ships?.[this.team];
          if (myShip?.reactorMeltdown?.exploded) {
            subtitleEl.textContent = 'CATASTROPHIC HULL COLLAPSE — REACTOR CORE MELTDOWN';
          } else {
            subtitleEl.textContent = `CATASTROPHIC HULL COLLAPSE — DESTROYED BY ${enemyShipName}`;
          }
        }
      }
    } else {
      overlay.classList.add('outcome-draw');
      if (titleEl) {
        titleEl.textContent = 'Tie';
      }
      if (subtitleEl) {
        subtitleEl.textContent = 'MUTUAL DESTRUCTION — NO COMBAT SURVIVORS';
      }
    }
  }

  /**
   * Updates lobby station slot buttons, AI toggle, and drydock selects from snapshot.
   */
  updateLobbyUI(snapshot) {
    if (!snapshot || typeof document === 'undefined') return;

    // 1. Update station slots
    const slotButtons = document.querySelectorAll('.btn-station-slot');
    const players = Array.isArray(snapshot.players) ? snapshot.players : [];

    slotButtons.forEach((btn) => {
      const team = btn.dataset.team;
      const station = btn.dataset.station;
      const occupant = players.find(
        (p) => p.team === team && p.station === station && !p.isSpectator
      );
      const occupantSpan = btn.querySelector('.slot-occupant');

      if (occupant) {
        btn.classList.add('occupied');
        if (occupant.id === this.playerId) {
          btn.classList.add('selected');
          if (occupantSpan) occupantSpan.textContent = `${occupant.name} (YOU)`;
        } else {
          btn.classList.remove('selected');
          if (occupantSpan) occupantSpan.textContent = occupant.name;
        }
      } else {
        btn.classList.remove('occupied');
        btn.classList.remove('selected');
        if (occupantSpan) {
          occupantSpan.textContent =
            snapshot.aiEnabled !== false ? 'UNASSIGNED (AI)' : 'UNASSIGNED';
        }
      }
    });

    // 2. Sync AI Bots toggle
    const toggleBots = document.getElementById('toggle-ai-bots');
    if (toggleBots && document.activeElement !== toggleBots) {
      toggleBots.checked = snapshot.aiEnabled !== false;
    }

    // 2b. Sync Arena Preset selector
    const arenaPresetSelect = document.getElementById('arena-preset-select');
    if (arenaPresetSelect) {
      if (snapshot.arenaPreset && document.activeElement !== arenaPresetSelect) {
        arenaPresetSelect.value = snapshot.arenaPreset;
      }
      arenaPresetSelect.disabled = snapshot.state !== 'lobby';
    }

    // 3. Sync Drydock dropdowns
    if (snapshot.drydock) {
      for (const team of ['alpha', 'omega']) {
        const teamConfig = snapshot.drydock[team];
        if (!teamConfig) continue;

        const hullSelect = document.getElementById(`${team}-hull-select`);
        if (hullSelect && document.activeElement !== hullSelect && teamConfig.hullClass) {
          hullSelect.value = teamConfig.hullClass;
        }

        const modHelm = document.getElementById(`${team}-mod-helm`);
        if (modHelm && document.activeElement !== modHelm && teamConfig.modules?.helm) {
          modHelm.value = teamConfig.modules.helm;
        }

        const modWeapons = document.getElementById(`${team}-mod-weapons`);
        if (modWeapons && document.activeElement !== modWeapons && teamConfig.modules?.weapons) {
          modWeapons.value = teamConfig.modules.weapons;
        }

        const modEngineer = document.getElementById(`${team}-mod-engineer`);
        if (modEngineer && document.activeElement !== modEngineer && teamConfig.modules?.engineer) {
          modEngineer.value = teamConfig.modules.engineer;
        }
      }
      this.drydockLcars?.syncAll?.();
      this.shipInfo?.syncFromDrydock?.();
    }

    // 4. Sync integrated LCARS top-bar ship badge
    const lcarsShipBadge = document.getElementById('lcars-ship-badge');
    if (lcarsShipBadge) {
      const teamKey = this.team === 'omega' ? 'omega' : 'alpha';
      const teamLabel = teamKey === 'alpha' ? 'UNS HYPERION' : 'KRS VANGUARD';
      const hullName = (
        snapshot.drydock?.[teamKey]?.hullClass ||
        snapshot.ships?.[teamKey]?.hullClass ||
        'frigate'
      ).toUpperCase();
      lcarsShipBadge.textContent = `${teamLabel} (${hullName})`;
      lcarsShipBadge.className = `lcars-ship-badge lcars-ship-${teamKey}`;
    }
  }

  /**
   * Updates the all-crew black hole wormhole transit banner. Shows the remaining transit time while
   * the own ship is in wormhole transit, then flashes an ejection readout for 2.5s after exit.
   * Ejection is detected from `wormhole.transitCount` increasing between snapshots.
   *
   * @param {object} [myShip] - Own ship snapshot
   * @param {string} [gamePhase='playing'] - Current game phase ('playing'|'lobby'|'gameover'|'replay')
   * @param {number} [now=Date.now()] - Current time in ms (injectable for tests)
   */
  updateWormholeUI(myShip, gamePhase = 'playing', now = Date.now()) {
    if (typeof document === 'undefined') return;

    const bannerEl = document.getElementById('wormhole-transit-banner');
    const bannerTextEl = document.getElementById('wormhole-banner-text');

    const wh = myShip?.wormhole;
    const isPlaying = gamePhase === 'playing' && !myShip?.destroyed;

    const count = Number(wh?.transitCount ?? 0);
    if (this._wormholeCount !== undefined && count > this._wormholeCount && isPlaying) {
      const vel = myShip?.vel || {};
      const fallbackSpeed = Math.hypot(vel.x || 0, vel.y || 0, vel.z || 0);
      this._wormholeEjectUntil = now + 2500;
      this._wormholeEjectSpeed = Number(wh?.exitSpeed) > 0 ? Number(wh.exitSpeed) : fallbackSpeed;
    }
    this._wormholeCount = count;

    if (!bannerEl) return;

    if (!isPlaying) {
      this._wormholeEjectUntil = 0;
      bannerEl.classList.add('hidden');
      return;
    }

    if (wh?.state === 'transit') {
      const duration = Number(wh.duration) || 2.4;
      const remaining = Math.max(0, duration - (Number(wh.timer) || 0));
      this._wormholeEjectUntil = 0;
      bannerEl.classList.remove('hidden');
      bannerEl.classList.remove('wormhole-banner-ejected');
      if (bannerTextEl) {
        bannerTextEl.textContent = `WORMHOLE TRANSIT — EXIT IN ${remaining.toFixed(1)}s`;
      }
    } else if (this._wormholeEjectUntil && now < this._wormholeEjectUntil) {
      bannerEl.classList.remove('hidden');
      bannerEl.classList.add('wormhole-banner-ejected');
      if (bannerTextEl) {
        bannerTextEl.textContent = `EJECTED — ${Math.round(this._wormholeEjectSpeed || 0)} M/S`;
      }
    } else {
      this._wormholeEjectUntil = 0;
      bannerEl.classList.add('hidden');
    }
  }

  /**
   * Updates all-crew Hyperspace HUD status banner and external optics blackout overlay.
   *
   * @param {object} [myShip] - Own ship snapshot
   * @param {string} [gamePhase='playing'] - Current game phase ('playing'|'lobby'|'gameover'|'replay')
   */
  updateHyperspaceUI(myShip, gamePhase = 'playing') {
    if (typeof document === 'undefined') return;

    const bannerEl = document.getElementById('hyperspace-status-banner');
    const bannerTextEl = document.getElementById('hyperspace-banner-text');
    const blackoutEl = document.getElementById('hyperspace-blackout-overlay');
    const blackoutBar = document.getElementById('hyperspace-blackout-bar');
    const blackoutTimers = document.getElementById('hyperspace-blackout-timers');
    const blackoutTitle = document.getElementById('hyperspace-blackout-title');

    const hs = myShip?.hyperspace;
    const isPlaying = gamePhase === 'playing';
    const hasHyperspace = !(myShip?.hasHyperspace === false || hs?.hasHyperspace === false || (myShip?.hullClass && !hullHasHyperspace(myShip.hullClass)));
    const rebootScale = (myShip?.hullClass && hs?.rebootCause !== 'ion_surge')
      ? getHullDescriptor(myShip.hullClass).ftl.rebootScale
      : 1.0;
    const stage1 = hs?.stage1Sec || (4.0 * rebootScale);
    const total = hs?.rebootDuration || (7.0 * rebootScale);

    if (bannerEl) {
      if (!isPlaying || !hs || hs.state === 'ready' || myShip?.destroyed || (!hasHyperspace && (hs.state === 'charging' || hs.state === 'jumping'))) {
        bannerEl.classList.add('hidden');
      } else if (hs.state === 'charging') {
        bannerEl.classList.remove('hidden');
        if (bannerTextEl) {
          bannerTextEl.textContent = usesWarpWording(myShip)
            ? `WARP DRIVE CHARGING: ${Math.round((hs.charge || 0) * 100)}%`
            : `HYPERSPACE CHARGING: ${Math.round((hs.charge || 0) * 100)}%`;
        }
      } else if (hs.state === 'jumping') {
        bannerEl.classList.remove('hidden');
        if (bannerTextEl) {
          bannerTextEl.textContent = 'WARP TRANSIT ACTIVE';
        }
      } else if (hs.state === 'rebooting') {
        bannerEl.classList.remove('hidden');
        const t = hs.rebootTimer ?? 0;
        if (bannerTextEl) {
          if (hs.rebootCause === 'ion_surge') {
            if (t < stage1) {
              bannerTextEl.textContent = `ION SURGE REBOOT — ENGINES ONLINE IN ${(stage1 - t).toFixed(1)}s`;
            } else {
              bannerTextEl.textContent = `ION SURGE REBOOT — FULL SYSTEMS IN ${(total - t).toFixed(1)}s`;
            }
          } else if (t < stage1) {
            bannerTextEl.textContent = `${usesWarpWording(myShip) ? 'WARP EXIT' : 'HYPERSPACE EXIT'} — SHIP REBOOTING (VIEWS/ENGINES ${(stage1 - t).toFixed(1)}s · ALL ${(total - t).toFixed(1)}s)`;
          } else {
            const hasShields = myShip?.hasShields !== false && myShip?.shields?.hasShields !== false && (!myShip?.hullClass || hullHasShields(myShip.hullClass));
            bannerTextEl.textContent = hasShields
              ? `VIEWS & DRIVE ONLINE — REBOOTING SHIELDS / WPN / TGT (${(total - t).toFixed(1)}s)`
              : `VIEWS & DRIVE ONLINE — REBOOTING WPN / TGT (${(total - t).toFixed(1)}s)`;
          }
        }
      } else {
        bannerEl.classList.add('hidden');
      }
    }

    if (blackoutEl) {
      const showBlackout = isPlaying && !myShip?.destroyed && hs?.state === 'rebooting' && (hs.rebootTimer ?? 0) < stage1;
      if (showBlackout) {
        blackoutEl.classList.remove('hidden');
        const t = hs.rebootTimer ?? 0;
        const isIon = hs.rebootCause === 'ion_surge';
        if (blackoutTitle) {
          blackoutTitle.textContent = isIon
            ? 'ION SURGE — EXTERNAL OPTICS OFFLINE — SHIP REBOOTING'
            : 'EXTERNAL OPTICS OFFLINE — SHIP REBOOTING';
        }
        const pct = Math.max(0, Math.min(100, (t / stage1) * 100));
        if (blackoutBar) {
          blackoutBar.style.width = `${pct.toFixed(1)}%`;
        }
        if (blackoutTimers) {
          blackoutTimers.textContent = `VIEWS / DRIVE / RCS: ${(stage1 - t).toFixed(1)}s · ALL SYSTEMS: ${(total - t).toFixed(1)}s`;
        }
      } else {
        blackoutEl.classList.add('hidden');
      }
    }
  }

  /**
   * Updates the ion surge banner: countdown while this ship is inside a charging nebula, then a
   * 2.5 s post-hit notice after an ion_surge that affected this ship.
   *
   * @param {object} [myShip] - Own ship snapshot
   * @param {string} [gamePhase='playing']
   * @param {number} [now=Date.now()] - Current time in ms (injectable for tests)
   */
  updateIonSurgeUI(myShip, gamePhase = 'playing', now = Date.now()) {
    if (typeof document === 'undefined') return;
    const bannerEl = document.getElementById('ion-surge-banner');
    const textEl = document.getElementById('ion-surge-banner-text');
    const isPlaying = gamePhase === 'playing' && Boolean(myShip) && !myShip.destroyed;
    if (!isPlaying) this._ionSurgeHitUntil = 0;
    if (!bannerEl) return;

    const warning = isPlaying ? myShip.ionSurgeWarning : null;
    if (isPlaying && this._ionSurgeHitUntil && now < this._ionSurgeHitUntil) {
      bannerEl.classList.remove('hidden');
      bannerEl.classList.add('ion-surge-banner-hit');
      const hasShields = myShip?.hasShields !== false && myShip?.shields?.hasShields !== false && (!myShip?.hullClass || hullHasShields(myShip.hullClass));
      if (textEl) {
        textEl.textContent = hasShields
          ? 'ION SURGE — SHIELDS -50% / SYSTEMS REBOOTING'
          : 'ION SURGE — SYSTEMS REBOOTING';
      }
    } else if (warning) {
      this._ionSurgeHitUntil = 0;
      bannerEl.classList.remove('hidden');
      bannerEl.classList.remove('ion-surge-banner-hit');
      const t = Math.max(0, Number(warning.timeToSurge) || 0);
      if (textEl) textEl.textContent = `ION SURGE IMMINENT — ${t.toFixed(1)}s`;
    } else {
      this._ionSurgeHitUntil = 0;
      bannerEl.classList.add('hidden');
      bannerEl.classList.remove('ion-surge-banner-hit');
    }
  }

  /**
   * Handles live (non-replay) ion events that drive HUD and voice state.
   * `ion_surge` starts the post-hit banner for affected ships; `ion_surge_warning` plays the spoken
   * alert only at the station the server picked (`voiceStation`) for this client's own ship.
   */
  handleIonLiveEvent(ev, now = Date.now()) {
    if (!ev) return;
    if (ev.type === 'ion_surge') {
      if (Array.isArray(ev.affectedShipIds) && ev.affectedShipIds.includes(this.team)) {
        this._ionSurgeHitUntil = now + 2500;
      }
    } else if (ev.type === 'ion_surge_warning') {
      if (ev.shipId !== this.team) return;
      if (!this.station || ev.voiceStation !== this.station) return;
      if (this.isConfirmedUnseated?.()) return;
      this.sound?.playVoiceAlert?.('ion-surge-imminent');
    }
  }

  /**
   * Starts/stops the ion warning buzz and the engineer scramble klaxon from own-ship state.
   * Both are silent outside live play, after destruction, and during battle end / replay.
   */
  updateIonAudio(myShip, snapshot, nowMs = (typeof performance !== 'undefined' ? performance.now() : Date.now())) {
    if (!this.sound) return;
    const live = Boolean(
      snapshot?.state === 'playing' && !snapshot?.replayActive && myShip && !myShip.destroyed &&
      !(myShip.hullHp !== undefined && myShip.hullHp <= 0) && !this._isBattleEndedOrReplay(snapshot)
    );

    const warning = live ? myShip.ionSurgeWarning : null;
    if (warning) {
      if (!this._ionBuzzOn) {
        this._ionBuzzOn = Boolean(this.sound.startIonSurgeBuzz?.(warning.timeToSurge));
      }
    } else if (this._ionBuzzOn) {
      this._ionBuzzOn = false;
      this.sound.stopIonSurgeBuzz?.();
    }

    const alert = myShip?.ionScrambleAlert;
    const alertOn = live && this.station === 'engineer' && !this.isConfirmedUnseated?.(snapshot) &&
      Boolean(alert) && Number(alert.remaining) > 0;
    if (alertOn) {
      const last = this._ionKlaxonBeatAt ?? -Infinity;
      if (nowMs - last >= 1000) {
        this._ionKlaxonBeatAt = nowMs;
        this.sound.playIonScrambleKlaxon?.();
      }
    } else {
      this._ionKlaxonBeatAt = -Infinity;
      this.sound.stopIonScrambleKlaxon?.(true);
    }
  }

  /**
   * Evaluates enemy railgun / Wave Motion Gun charge & aim threat for the Helm
   * station and triggers an immediate warning beep when active.
   */
  updateHelmThreatWarning(myShip, enemyShip, snapshot, nowMs) {
    const activeSeat = this.station === 'helm' &&
      !this.isConfirmedUnseated?.(snapshot) &&
      !this._isLobbyOpen?.() &&
      !this._isBattleEndedOrReplay?.(snapshot);
    if (!activeSeat) {
      this._activeRailgunThreat = null;
      this._lastThreatBeepAt = -Infinity;
      return;
    }

    const threat = evaluateRailgunThreat(myShip, enemyShip, snapshot);
    if (!threat?.active) {
      this._activeRailgunThreat = null;
      this._lastThreatBeepAt = -Infinity;
      return;
    }

    this._activeRailgunThreat = threat;
    this.driveHelmThreatBeep(nowMs);
  }

  /**
   * Fires the periodic Helm enemy-railgun warning tone according to the current
   * threat repetition interval.
   */
  driveHelmThreatBeep(nowMs) {
    const threat = this._activeRailgunThreat;
    if (!threat?.active || this.station !== 'helm') return false;
    const now = Number.isFinite(nowMs)
      ? nowMs
      : ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now());
    const last = this._lastThreatBeepAt ?? -Infinity;
    const intervalMs = Math.max(50, Number(threat.beepIntervalMs) || 500);
    if (now - last < intervalMs) return false;

    this._lastThreatBeepAt = now;
    return Boolean(this.sound?.playEnemyRailgunWarningBeep?.(threat));
  }

  /**
   * Plays one crackle per new renderer lightning strike in a nebula this ship is inside, or within
   * 1.5 radii of (full volume inside, fading to silence at 1.5 r). Reads the renderer's
   * `recentNebulaStrikes` ring buffer using the monotonic `nebulaBoltStrikes` counter, so buffer
   * wrap-around never replays old strikes. Live play only.
   */
  driveIonCrackles(snapshot = this.currentSnapshot) {
    const r = this.renderer;
    if (!r || !this.sound) return 0;
    const count = Number(r.nebulaBoltStrikes) || 0;
    const last = this._lastNebulaStrikeCount;
    this._lastNebulaStrikeCount = count;
    if (last === undefined || last === null) return 0;
    const fresh = count - last;
    if (fresh <= 0) return 0;

    const ship = snapshot?.ships?.[this.team];
    const live = Boolean(
      snapshot?.state === 'playing' && !snapshot?.replayActive && ship && !ship.destroyed &&
      !(ship.hullHp !== undefined && ship.hullHp <= 0) && !this._isBattleEndedOrReplay(snapshot)
    );
    const ring = Array.isArray(r.recentNebulaStrikes) ? r.recentNebulaStrikes : [];
    if (!live || !ship?.pos || ring.length === 0) return 0;
    const nebulae = snapshot?.sector?.ionNebulae || [];

    let played = 0;
    const strikes = ring.slice(-Math.min(fresh, ring.length));
    for (const strike of strikes) {
      const neb = nebulae.find((n) => n.id === strike.nebulaId);
      if (!neb?.pos || !(neb.radius > 0)) continue;
      const dx = neb.pos.x - ship.pos.x;
      const dy = neb.pos.y - ship.pos.y;
      const dz = (neb.pos.z || 0) - (ship.pos.z || 0);
      const d = Math.hypot(dx, dy, dz);
      let factor = 1;
      if (d > neb.radius) factor = 1 - (d - neb.radius) / (0.5 * neb.radius);
      if (factor <= 0) continue;
      let pan = (Math.random() * 2 - 1) * 0.8;
      if (d > 0.2 * neb.radius) {
        const a = ship.angle || 0;
        pan = Math.max(-0.8, Math.min(0.8, ((dx * Math.sin(a) - dy * Math.cos(a)) / Math.hypot(dx, dy)) * 0.8));
        if (!Number.isFinite(pan)) pan = 0;
      }
      const intensity = Math.max(0.05, Math.min(1, Number(strike.intensity) || 0.5)) * factor;
      if (this.sound.playIonCrackle?.(intensity, pan)) played++;
    }
    return played;
  }

  /**
   * Position of this client's ship in a snapshot (live or replay frame), or null.
   */
  _getMyShipPos(snapshot = this.currentSnapshot) {
    const ships = (snapshot?.replayActive && snapshot?.replayFrame?.ships) ? snapshot.replayFrame.ships : snapshot?.ships;
    return ships?.[this.team]?.pos || null;
  }

  /**
   * Updates all-crew Edge Dampening Field HUD status banner.
   *
   * @param {object} [myShip] - Own ship snapshot
   * @param {string} [gamePhase='playing'] - Current game phase ('playing'|'lobby'|'gameover'|'replay')
   */
  updateDampeningFieldUI(myShip, gamePhase = 'playing') {
    if (typeof document === 'undefined') return;

    const bannerEl = document.getElementById('dampening-field-banner');
    const bannerTextEl = document.getElementById('dampening-banner-text');

    const factor = Math.max(0, Math.min(1, Number(myShip?.dampeningFactor ?? (myShip?.inDampeningField ? 1 : 0)) || 0));
    const isVisible = gamePhase === 'playing' && !myShip?.destroyed && myShip?.hyperspace?.state !== 'jumping' && myShip?.externalViewsOnline !== false && factor > 0;

    if (bannerEl) {
      if (isVisible) {
        bannerEl.classList.remove('hidden');
        if (bannerTextEl) {
          bannerTextEl.textContent = `DAMPENING FIELD — -${(factor * 10).toFixed(1)}%/s DRAG`;
        }
      } else {
        bannerEl.classList.add('hidden');
      }
    }
  }

  /**
   * Handles a live resupply_complete event. Only this team's own restock raises
   * the notice and chirp; other ships' restocks are silent for this client.
   *
   * @param {object} ev - Event from the authoritative snapshot
   * @param {number} [now] - Clock in ms
   */
  handleResupplyLiveEvent(ev, now = Date.now()) {
    if (ev?.type !== 'resupply_complete' || ev.shipId !== this.team) return;
    const RESUPPLY_RESTOCK_NOTICE_MS = 500;
    const amount = Number(ev.amount);
    this._resupplyRestockedUntil = now + RESUPPLY_RESTOCK_NOTICE_MS;
    this._resupplyRestockedAmount = Number.isFinite(amount) && amount > 0 ? amount : 1;
    this._resupplyRestockedMagazine = Number.isFinite(Number(ev.magazine)) ? Number(ev.magazine) : null;
    this.sound?.playResupplyComplete?.();
  }

  /**
   * Updates the weapons depot resupply banner (#resupply-banner).
   * Shows the depot docking status while the own ship is in range, a 0.5 s
   * restocked notice after a live resupply_complete, and is hidden otherwise.
   * DOM writes are skipped when the rendered state is unchanged.
   *
   * @param {object} [myShip] - Own ship snapshot
   * @param {string} [gamePhase='playing'] - Current game phase ('playing'|'lobby'|'gameover'|'replay')
   * @param {number} [now] - Clock in ms
   */
  updateResupplyUI(myShip, gamePhase = 'playing', now = Date.now()) {
    if (typeof document === 'undefined') return;

    const bannerEl = document.getElementById('resupply-banner');
    const bannerTextEl = document.getElementById('resupply-banner-text');
    if (!bannerEl) return;

    const alive = Boolean(myShip) && !myShip.destroyed && !(myShip.hullHp !== undefined && myShip.hullHp <= 0);
    const live = gamePhase === 'playing' && alive;
    if (!live) {
      this._resupplyRestockedUntil = 0;
    }

    let visible = false;
    let text = '';
    let restocked = false;
    const rs = live ? myShip.resupply : null;

    if (live && this._resupplyRestockedUntil && now < this._resupplyRestockedUntil) {
      visible = true;
      restocked = true;
      const magazine = this._resupplyRestockedMagazine;
      text = `TORPEDOES RESTOCKED +${this._resupplyRestockedAmount || 1}`
        + (magazine !== null && magazine !== undefined ? ` (MAGAZINE ${magazine})` : '');
    } else if (rs && typeof rs === 'object') {
      visible = true;
      if (rs.state === 'docking') {
        text = `WEAPONS DEPOT — LOADING TORPEDOES ${Math.max(0, Number(rs.timeRemaining) || 0).toFixed(1)}s`;
      } else if (rs.state === 'unpowered') {
        text = 'WEAPONS DEPOT IN RANGE — REACTOR OFFLINE';
      } else if (rs.state === 'full') {
        text = 'WEAPONS DEPOT — MAGAZINE FULL';
      } else {
        visible = false;
      }
    }

    const key = `${visible}|${restocked}|${text}`;
    if (key === this._resupplyRenderKey) return;
    this._resupplyRenderKey = key;

    if (!visible) {
      bannerEl.classList.add('hidden');
      bannerEl.classList.remove('resupply-banner-restocked');
      return;
    }
    bannerEl.classList.remove('hidden');
    if (restocked) {
      bannerEl.classList.add('resupply-banner-restocked');
    } else {
      bannerEl.classList.remove('resupply-banner-restocked');
    }
    if (bannerTextEl) {
      bannerTextEl.textContent = text;
    }
  }

  /**
   * Determines whether this client instance is the designated crew member
   * to play the reactor meltdown claxxon horn audio.
   * Priority: helm > weapons > engineer.
   *
   * @param {object} snapshot
   * @returns {boolean}
   */
  shouldPlayReactorClaxxon(snapshot) {
    if (!snapshot || snapshot.state !== 'playing' || snapshot.replayActive || !this.myStation || !this.myTeam) {
      return false;
    }
    const myShip = snapshot.ships?.[this.myTeam];
    if (!myShip || myShip.destroyed || (myShip.hullHp !== undefined && myShip.hullHp <= 0) || !myShip.reactorMeltdown?.inDanger) {
      return false;
    }
    const owner = resolveClaxxonStation(snapshot.players, this.myTeam, myShip.claxxonStation);
    return owner === this.myStation;
  }

  /**
   * Updates reactor meltdown alert banner, full-screen red pulsing border,
   * and triggers the station-routed claxxon audio on beat boundaries.
   *
   * @param {object} snapshot
   * @param {number} [nowMs]
   */
  updateReactorMeltdownUI(snapshot, nowMs = (typeof performance !== 'undefined' ? performance.now() : Date.now())) {
    const myShip = snapshot?.ships?.[this.myTeam];
    const inDanger = Boolean(
      snapshot?.state === 'playing' &&
      !snapshot?.replayActive &&
      myShip &&
      !myShip.destroyed &&
      (myShip.hullHp === undefined || myShip.hullHp > 0) &&
      myShip.reactorMeltdown?.inDanger === true
    );

    const borderEl = typeof document !== 'undefined' ? document.getElementById('reactor-meltdown-border') : null;
    const bannerEl = typeof document !== 'undefined' ? document.getElementById('reactor-meltdown-banner') : null;
    const bannerTextEl = typeof document !== 'undefined' ? document.getElementById('reactor-meltdown-banner-text') : null;

    if (!inDanger) {
      if (borderEl) {
        borderEl.classList.add('hidden');
        borderEl.classList.remove('active');
        borderEl.style.setProperty('--meltdown-pulse', '0');
      }
      if (bannerEl) {
        bannerEl.classList.add('hidden');
        bannerEl.classList.remove('active');
      }
      this._lastMeltdownBeat = -1;
      this._meltdownBeatTimeMs = null;
      this._meltdownActive = false;
      this.sound?.stopReactorClaxxon?.();
      return;
    }

    if (borderEl) {
      borderEl.classList.remove('hidden');
      borderEl.classList.add('active');
    }
    if (bannerEl) {
      bannerEl.classList.remove('hidden');
      bannerEl.classList.add('active');
    }

    const meltdown = myShip.reactorMeltdown;
    const remStr = Math.max(0, meltdown.remaining ?? 10).toFixed(1);
    if (bannerTextEl) {
      bannerTextEl.textContent = `REACTOR COOLING LOST — MELTDOWN IN ${remStr}s`;
    }

    const timerVal = Math.max(0, meltdown.timer || 0);
    const beatIdx = Math.floor(timerVal / MELTDOWN_PULSE_PERIOD_SEC);

    if (beatIdx !== this._lastMeltdownBeat) {
      this._lastMeltdownBeat = beatIdx;
      this._meltdownBeatTimeMs = nowMs;
      this._meltdownActive = true;
      if (borderEl) {
        borderEl.style.setProperty('--meltdown-pulse', '1.000');
      }
      if (this.shouldPlayReactorClaxxon(snapshot)) {
        this.sound?.playReactorClaxxon?.();
      } else {
        this.sound?.stopReactorClaxxon?.();
      }
    } else if (!this.shouldPlayReactorClaxxon(snapshot)) {
      this.sound?.stopReactorClaxxon?.();
    }
  }

  /**
   * Modulates the --meltdown-pulse CSS property on #reactor-meltdown-border
   * smoothly across the 1.0-second beat cycle in the 60FPS animation loop.
   *
   * @param {number} [nowMs]
   */
  updateReactorMeltdownPulse(nowMs = (typeof performance !== 'undefined' ? performance.now() : Date.now())) {
    if (!this._meltdownActive) return;
    const elapsedSec = Math.max(0, (nowMs - (this._meltdownBeatTimeMs ?? nowMs)) / 1000);
    const phase = (elapsedSec % MELTDOWN_PULSE_PERIOD_SEC) / MELTDOWN_PULSE_PERIOD_SEC;
    const pulse = Math.exp(-phase * 4.0);
    const borderEl = typeof document !== 'undefined' ? document.getElementById('reactor-meltdown-border') : null;
    if (borderEl) {
      borderEl.style.setProperty('--meltdown-pulse', pulse.toFixed(3));
    }
  }

  /**
   * Updates pre-game bridge standby banner text and actions.
   */
  updatePreGameBanner(snapshot) {
    if (!snapshot || typeof document === 'undefined') return;

    const banner = document.getElementById('pregame-station-banner');
    const textEl = document.getElementById('pregame-banner-text');
    const launchBtn = document.getElementById('btn-bridge-launch');
    if (!banner) return;

    if (snapshot.replayActive) {
      banner.classList.add('hidden');
      return;
    }

    if (snapshot.state === 'lobby') {
      banner.classList.remove('hidden');
      if (textEl) {
        const shipName = this.team === 'alpha' ? 'UNS HYPERION' : 'KRS VANGUARD';
        textEl.textContent = `PRE-FLIGHT STATION CHECK — ${shipName} [${formatStationName(this.station)}] READY`;
      }
      if (launchBtn) {
        launchBtn.textContent = 'LAUNCH MATCH';
      }
    } else if (snapshot.state === 'playing') {
      banner.classList.add('hidden');
    } else if (snapshot.state === 'gameover' || snapshot.state === 'game_over') {
      banner.classList.remove('hidden');
      if (textEl) {
        if (snapshot.winner === 'alpha' || snapshot.winner === 'omega') {
          const winnerName = snapshot.winner === 'omega' ? 'KRS VANGUARD' : 'UNS HYPERION';
          textEl.textContent = `MATCH COMPLETE — ${winnerName} VICTORY`;
        } else {
          textEl.textContent = 'MATCH COMPLETE — TIE';
        }
      }
      if (launchBtn) {
        launchBtn.textContent = 'START NEW MATCH';
      }
    }
  }

  /** Hull class of a ship id from the live snapshot (falls back to the replay frame). */
  _getShipHullClass(shipId) {
    const snap = this.currentSnapshot;
    return snap?.ships?.[shipId]?.hullClass || snap?.replayFrame?.ships?.[shipId]?.hullClass || null;
  }

  /**
   * Plays the sound for a weapon-fire event. Every crew station hears it: the player's own
   * ship at full volume, the enemy ship at reduced volume.
   */
  playWeaponEventSound(ev) {
    if (!ev || !this.sound) return;
    const players = {
      laser_fired: 'playLaserZap',
      railgun_fired: 'playRailgunFire',
      torpedo_launched: 'playTorpedoLaunch',
      flak_burst: 'playFlakDetonation',
      hyperspace_enter: 'playWarpEngage',
      hyperspace_exit: 'playWarpExitBoom',
      hyperspace_reboot_stage1: 'playRebootStage1',
      hyperspace_reboot_complete: 'playRebootComplete',
      wormhole_enter: 'playWormholeEnter',
      wormhole_exit: 'playWormholeExit',
      killing_blow: 'playShipExplosion',
    };
    if (this.playIonOrDerelictEventSound(ev)) return;

    if (ev.type === 'system_failed') {
      if (ev.shipId === this.team) {
        if (typeof this.sound.playSystemFailedAlert === 'function') {
          this.sound.playSystemFailedAlert();
        } else {
          this.sound.playRcsFaultAlert?.();
        }
      }
      return;
    }

    // Wave Motion Gun: full volume for every crew of both ships, live and in replay.
    if (ev.mainGun === true && (ev.type === 'railgun_fired' || ev.type === 'railgun_hit')) {
      if (ev.type === 'railgun_fired') {
        if (ev.shipId === this.team) this.sound.stopMainGunCharge?.(true);
        this.sound.playMainGunFire?.();
      } else {
        this.sound.playMainGunImpact?.();
      }
      return;
    }
    let method = players[ev.type];
    // NX-01 (Enterprise) variants: chosen by the hull class of the ship that caused the event.
    const nx01Methods = {
      laser_fired: 'playNx01PhaseCannon',
      torpedo_launched: 'playNx01PhotonicTorpedoLaunch',
      hyperspace_enter: 'playNx01WarpEngage',
      hyperspace_exit: 'playNx01WarpExit',
    };
    if (ev.type === 'torpedo_hit') {
      // torpedo_hit carries only the target; the shooter is the other team.
      const shooter = ev.shooterId || (ev.targetId === 'alpha' ? 'omega' : ev.targetId === 'omega' ? 'alpha' : null);
      if (shooter && this._getShipHullClass(shooter) === 'nx01' && typeof this.sound.playNx01PhotonicTorpedoImpact === 'function') {
        const own = !ev.targetId || ev.targetId === this.team || shooter === this.team;
        const v = own ? 1.0 : 0.35;
        if (typeof this.sound.playAtVolume === 'function') this.sound.playAtVolume(v, () => this.sound.playNx01PhotonicTorpedoImpact());
        else this.sound.playNx01PhotonicTorpedoImpact();
      }
      return;
    }
    if (nx01Methods[ev.type] && ev.shipId && this._getShipHullClass(ev.shipId) === 'nx01' && typeof this.sound[nx01Methods[ev.type]] === 'function') {
      method = nx01Methods[ev.type];
    }
    if (!method || typeof this.sound[method] !== 'function') return;

    const own = !ev.shipId || ev.shipId === this.team;
    const volume = own ? 1.0 : 0.35;
    if (typeof this.sound.playAtVolume === 'function') {
      this.sound.playAtVolume(volume, () => this.sound[method]());
    } else {
      this.sound[method]();
    }
  }

  /**
   * Sounds for ion surge thunder and derelict events. Returns true when the event type was handled
   * (even if silenced by distance).
   *
   * - ion_surge: thunder at gain 1.0 when this ship was hit, 0.35 within 3 radii of the nebula, else silent.
   * - derelict_destroyed: explosion, full within 600 m fading to 0.3 at 2500 m.
   * - derelict_hit: reduced-gain impact; derelict_explosion_hit: impact when it hit this ship.
   */
  playIonOrDerelictEventSound(ev) {
    const sound = this.sound;
    if (!ev || !sound) return false;
    const pos = this._getMyShipPos();
    const dist = (p) => (pos && p ? Math.hypot((p.x || 0) - pos.x, (p.y || 0) - pos.y, (p.z || 0) - (pos.z || 0)) : null);

    if (ev.type === 'ion_surge') {
      let gain = 0;
      if (Array.isArray(ev.affectedShipIds) && ev.affectedShipIds.includes(this.team)) {
        gain = 1.0;
      } else {
        const d = dist(ev.pos);
        if (d !== null && ev.radius > 0 && d <= 3 * ev.radius) gain = 0.35;
      }
      if (gain > 0) sound.playIonSurgeThunder?.(gain);
      return true;
    }
    if (ev.type === 'derelict_destroyed') {
      const d = dist(ev.pos);
      let vol = 1.0;
      if (d !== null && d > 600) vol = Math.max(0.3, 1 - 0.7 * Math.min(1, (d - 600) / 1900));
      if (typeof sound.playAtVolume === 'function') {
        sound.playAtVolume(vol, () => sound.playDerelictExplosion?.());
      } else {
        sound.playDerelictExplosion?.();
      }
      return true;
    }
    if (ev.type === 'derelict_hit' || ev.type === 'derelict_explosion_hit') {
      if (ev.type === 'derelict_explosion_hit' && ev.targetId !== this.team) return true;
      const vol = ev.type === 'derelict_hit' ? 0.4 : 1.0;
      if (typeof sound.playAtVolume === 'function') {
        sound.playAtVolume(vol, () => sound.playFlakDetonation?.());
      } else {
        sound.playFlakDetonation?.();
      }
      return true;
    }
    return false;
  }

  /**
   * Drives the continuous main-engine rumble from the player's own ship throttle.
   * Silent during replay, lobby, game over, or when the ship is destroyed.
   */
  updateEngineSound(snapshot) {
    if (!this.sound || typeof this.sound.updateEngine !== 'function') return;
    const ship = snapshot?.ships?.[this.team];
    const live = snapshot?.state === 'playing' && !snapshot?.replayActive && ship && !ship.destroyed;
    const md = ship?.mainDrive;
    const mdActive = Boolean(
      live &&
      md &&
      md.isFiring !== false &&
      md.powered !== false &&
      (md.health === undefined || md.health > 0) &&
      (ship.powerMap?.main_drive === undefined || ship.powerMap.main_drive > 0) &&
      ship.wormhole?.state !== 'transit'
    );
    const throttle = mdActive ? (md.throttle || 0) : 0;
    if (ship?.hullClass === 'nx01') {
      // NX-01: smooth impulse hum instead of the default rocket roar.
      this.sound.updateEngine(0);
      this.sound.updateNx01Impulse?.(throttle);
      return;
    }
    this.sound.updateNx01Impulse?.(0);
    this.sound.updateEngine(throttle);
  }

  /**
   * Ingests 30Hz snapshot and dispatches telemetry to HUD and station consoles.
   */
  /** Merge sector.asteroidMotion into a copy of the snapshot (snapshots are read-only); same object when none. */
  withLiveAsteroidMotion(snapshot) {
    if (!snapshot?.sector) return snapshot;
    // During replay the replay frame supplies asteroid motion; the live overlay would be wrong for past frames.
    if (snapshot.replayActive && snapshot.replayFrame) return snapshot;
    const sector = applyAsteroidMotion(snapshot.sector);
    return sector === snapshot.sector ? snapshot : { ...snapshot, sector };
  }

  /** While frame-capped, keep one-shot events of snapshots that were never rendered (renderer dedupes by identity). */
  _carryUnrenderedEvents(prev) {
    if (!prev || prev === this._lastRenderedSnapshot) return;
    let evs = null;
    if (prev.replayActive && prev.replayFrame) {
      if (prev.replayFrame.frameIndex !== this._lastReplayFrameIndex) evs = prev.replayFrame.events;
    } else {
      evs = prev.events;
    }
    if (!Array.isArray(evs) || evs.length === 0) return;
    const carry = this._carryRenderEvents || (this._carryRenderEvents = []);
    for (const ev of evs) {
      if (!carry.includes(ev)) carry.push(ev);
    }
    if (carry.length > 256) carry.splice(0, carry.length - 256);
  }

  _withCarriedEvents(renderSnap) {
    this._lastRenderedSnapshot = this.currentSnapshot;
    const carry = this._carryRenderEvents;
    if (!carry || carry.length === 0) return renderSnap;
    const merged = { ...renderSnap, events: carry.concat(renderSnap.events || []) };
    this._carryRenderEvents = [];
    return merged;
  }

  handleSnapshot(snapshot) {
    snapshot = this.withLiveAsteroidMotion(snapshot);
    if (this._frameMinIntervalMs > 0) this._carryUnrenderedEvents(this.currentSnapshot);
    this.lastSnapshot = this.currentSnapshot;
    this.currentSnapshot = snapshot;
    this.lastSnapshotTime = performance.now();
    this.interpolator.push(snapshot, undefined, this.lastSnapshotTime);

    // 1. Update Replay mode transition & banner
    this.updateReplayBanner(snapshot);

    // 2. Process one-shot audio events (own ship at full volume, enemy ship fainter)
    if (snapshot.replayActive && snapshot.replayFrame) {
      const rf = snapshot.replayFrame;
      const replayPass = Math.max(1, Math.round(Number(snapshot.replayPass) || 1));
      const frameIdx = rf.frameIndex !== undefined ? rf.frameIndex : rf.tick;
      if (typeof rf?.frameIndex === 'number' && typeof this._lastReplayAudioFrameIndex === 'number' && rf.frameIndex < this._lastReplayAudioFrameIndex) {
        this._lastReplayAudioFrameIndex = -1;
        this._lastReplayAudioKey = null;
      }
      const audioKey = `${replayPass}:${frameIdx}`;
      if (frameIdx !== this._lastReplayAudioFrameIndex && audioKey !== this._lastReplayAudioKey) {
        this._lastReplayAudioFrameIndex = frameIdx;
        this._lastReplayAudioKey = audioKey;
        if (Array.isArray(rf.events)) {
          for (const ev of rf.events) this.playWeaponEventSound(ev);
        }
      }
    } else if (snapshot.state === 'playing' && snapshot.events && snapshot.events.length > 0) {
      for (const ev of snapshot.events) {
        this.playWeaponEventSound(ev);
        this.handleIonLiveEvent(ev);
        this.handleResupplyLiveEvent(ev);
      }
    }

    // 2b. Engine rumble for own ship, audible to every crew station
    this.updateEngineSound(snapshot);

    // 2c. Continuous warp sounds for own ship (charge hum & travel thrum)
    const myShip = snapshot?.ships?.[this.team];
    if (this.sound) {
      const isDestroyed = !myShip || myShip.destroyed || (myShip.hullHp !== undefined && myShip.hullHp <= 0);
      const live = Boolean(snapshot?.state === 'playing' && !snapshot?.replayActive && !isDestroyed);
      if (!live) {
        this.sound.stopRailgunCharge?.();
      }
      // Dreadnought: the Wave Motion Gun charge has its own whine; suppress the generic railgun charge hum.
      // Corvette fixed bow railgun uses the standard railgun charge hum (waveMotion is false).
      // Battlestar carries no railgun at all: suppress both railgun and main-gun charge audio.
      const hasRailgun = Boolean(
        myShip &&
        myShip.hasRailgun !== false &&
        myShip.weapons?.hasRailgun !== false &&
        (!myShip.hullClass || hullHasRailgun(myShip.hullClass))
      );
      this.sound.railgunDisabled = Boolean(myShip && !hasRailgun);
      if (!hasRailgun) {
        this.sound.stopRailgunCharge?.(true);
      }
      const isMainGunShip = Boolean(myShip && hasRailgun && getHullDescriptor(myShip.hullClass).weapons.isWaveMotionGun);
      this.sound.mainGunShip = isMainGunShip;
      // Stays on through full charge (the ready tone) until the gun fires or charging is cancelled.
      const mainGunCharged = (myShip?.weapons?.chargeProgress ?? 0) >= 1.0;
      const mainGunPowered = (myShip?.powerMap?.weapons_railgun ?? 1) > 0 || mainGunCharged;
      const mainGunCharging = Boolean(
        live &&
        isMainGunShip &&
        myShip.weaponsOnline !== false &&
        myShip.weapons?.charging &&
        (myShip.weapons?.railgunHealth ?? 100) > 0 &&
        mainGunPowered
      );
      if (mainGunCharging) {
        if (!this._wasMainGunCharging && !this.sound.mainGunCharge) this.sound.startMainGunCharge?.();
        this.sound.updateMainGunCharge?.(myShip.weapons?.chargeProgress ?? 0);
      } else if (this.sound.mainGunCharge) {
        this.sound.stopMainGunCharge?.();
      }
      this._wasMainGunCharging = mainGunCharging;
      const hs = myShip?.hyperspace;
      const hasHyperspace = !(myShip?.hasHyperspace === false || hs?.hasHyperspace === false || (myShip?.hullClass && !hullHasHyperspace(myShip.hullClass)));
      const isCharging = Boolean(live && hasHyperspace && hs?.state === 'charging');
      const nx01Warp = myShip?.hullClass ? toWireHullKey(myShip.hullClass) === 'nx01' : false;
      if (nx01Warp && typeof this.sound.updateNx01WarpCharge === 'function') {
        this.sound.updateWarpChargeSound?.(false, 0);
        this.sound.updateNx01WarpCharge(isCharging, isCharging ? (hs?.charge || 0) : 0);
      } else {
        this.sound.updateNx01WarpCharge?.(false, 0);
        if (typeof this.sound.updateWarpChargeSound === 'function') {
          this.sound.updateWarpChargeSound(isCharging, isCharging ? (hs?.charge || 0) : 0);
        }
      }
      if (typeof this.sound.startWarpTravelSound === 'function' && typeof this.sound.stopWarpTravelSound === 'function') {
        if (live && hasHyperspace && hs?.state === 'jumping') {
          this.sound.startWarpTravelSound();
        } else {
          this.sound.stopWarpTravelSound();
        }
      }
    }

    // 3. DOM Alerts (if in browser)
    if (typeof document !== 'undefined') {
      const killCamBanner = document.getElementById('kill-cam-banner');
      if (killCamBanner) {
        if (snapshot.slowMoActive && !snapshot.replayActive) {
          if (killCamBanner.classList.contains('hidden')) {
            killCamBanner.classList.remove('hidden');
            this.sound.playKillCamSlowMo();
          }
        } else {
          killCamBanner.classList.add('hidden');
        }
      }
    }

    // 4. Update UI and controllers
    if (this.pendingMatchAction && snapshot?.state === 'playing' && !snapshot?.replayActive) {
      const p = this.pendingMatchAction;
      const transitionedToPlaying = p.prevState !== 'playing';
      const restartedWhilePlaying =
        p.prevState === 'playing' &&
        (p.prevTick === null ||
          (typeof snapshot.tick === 'number' && (snapshot.tick <= p.prevTick || snapshot.tick <= 20)) ||
          (snapshot.sector?.seed !== undefined && snapshot.sector?.seed !== p.prevSeed));
      if (transitionedToPlaying || restartedWhilePlaying) {
        this.clearMatchActionPending();
      }
    }
    if (this._isLobbyOpen()) {
      this.updateLobbyUI(snapshot);
    }
    this.updatePreGameBanner(snapshot);
    this.updateHyperspaceUI(myShip, snapshot?.replayActive ? 'replay' : snapshot?.state);
    this.updateWormholeUI(myShip, snapshot?.replayActive ? 'replay' : snapshot?.state);
    this.updateDampeningFieldUI(myShip, snapshot?.replayActive ? 'replay' : snapshot?.state);
    this.updateResupplyUI(myShip, snapshot?.replayActive ? 'replay' : snapshot?.state);
    this.updateIonSurgeUI(myShip, snapshot?.replayActive ? 'replay' : snapshot?.state);
    this.updateIonAudio(myShip, snapshot);
    this.updateHelmThreatWarning(
      myShip,
      snapshot?.ships?.[this.team === 'alpha' ? 'omega' : 'alpha'],
      snapshot,
      this.lastSnapshotTime,
    );
    this.updateBattleOutcomeOverlay(snapshot);
    this.updateReactorMeltdownUI(snapshot);
    this.reconcileServerSeat(snapshot);
    this.syncStationControllers(snapshot);
  }

  /**
   * Updates ship callsign, hull integrity bar, and 4-quadrant shield summary.
   */
  updateTopHUD(ship) {
    if (!ship || typeof document === 'undefined') return;

    // Callsign badge
    const nameEl = document.getElementById('hud-ship-name');
    if (nameEl) {
      const teamLabel = this.team === 'alpha' ? 'UNS HYPERION' : 'KRS VANGUARD';
      nameEl.textContent = `${teamLabel} (${ship.hullClass?.toUpperCase() || 'FRIGATE'})`;
      nameEl.className = `badge-value text-team-${this.team}`;
    }

    const lcarsShipBadge = document.getElementById('lcars-ship-badge');
    if (lcarsShipBadge) {
      const teamLabel = this.team === 'alpha' ? 'UNS HYPERION' : 'KRS VANGUARD';
      lcarsShipBadge.textContent = `${teamLabel} (${ship.hullClass?.toUpperCase() || 'FRIGATE'})`;
      lcarsShipBadge.className = `lcars-ship-badge lcars-ship-${this.team}`;
    }

    // Hull integrity bar
    const hullHp = ship.hullHp ?? 1000;
    const maxHullHp = ship.maxHullHp ?? 1000;
    const hullBar = document.getElementById('hud-hull-bar');
    if (hullBar) {
      const pct = Math.min(100, Math.max(0, (hullHp / maxHullHp) * 100));
      hullBar.style.width = `${pct}%`;
    }

    const hullText = document.getElementById('hud-hull-text');
    if (hullText) {
      hullText.textContent = `${Math.round(hullHp)} / ${maxHullHp}`;
    }

    // 4-quadrant shields summary mini grid (or heavy armor readout for unshielded hulls)
    const hasShields = ship.hasShields !== false &&
      ship.shields?.hasShields !== false &&
      (!ship.hullClass || hullHasShields(ship.hullClass));
    const shieldsSummary = document.getElementById('hud-shields-summary');
    const armorBadge = document.getElementById('hud-armor-badge');
    if (shieldsSummary) {
      shieldsSummary.classList?.toggle?.('no-shields', !hasShields);
    }
    if (armorBadge) {
      if (!hasShields) {
        armorBadge.classList?.remove?.('hidden');
        armorBadge.textContent = `ARMOR ${Math.round(ship.armor ?? 180)}`;
      } else {
        armorBadge.classList?.add?.('hidden');
      }
    }
    const shields = ship.shields?.hp || {};
    const quads = ['fore', 'port', 'starboard', 'aft'];
    for (const quad of quads) {
      const quadEl = document.querySelector(`.shield-quad[data-quad="${quad}"]`);
      const el = document.querySelector(`.shield-quad[data-quad="${quad}"] .q-val`);
      if (!hasShields) {
        if (quadEl) {
          quadEl.classList?.add?.('hidden');
          if (quadEl.style) quadEl.style.display = 'none';
        }
        if (el) {
          el.textContent = 'N/A';
          el.classList?.remove?.('offline');
        }
        continue;
      }
      if (quadEl) {
        quadEl.classList?.remove?.('hidden');
        if (quadEl.style) quadEl.style.display = '';
      }
      if (el) {
        const isOnline = ship.shields?.online ? ship.shields.online[quad] !== false : true;
        if (!isOnline) {
          el.textContent = 'OFF';
          el.classList.add('offline');
        } else {
          el.textContent = Math.round(shields[quad] ?? 0);
          el.classList.remove('offline');
        }
      }
    }
  }

  /**
   * Binds station tabs, lobby overlay, drydock selects, and match buttons.
   */
  /**
   * Applies resolved quality settings to the renderer, PiP visibility and the drydock readout.
   */
  applyQuality(settings) {
    if (!settings) return;
    const prevPips = this._qualitySettings?.pipsEnabled;
    this._qualitySettings = settings;
    this._frameMinIntervalMs = frameCapMinIntervalMs(settings.frameCap);
    try {
      this.renderer?.applyQualitySettings?.({
        pixelRatio: settings.pixelRatio,
        fxScale: settings.fxScale,
        backdropEnabled: settings.backdropEnabled,
      });
    } catch (e) { /* renderer hooks must never break the client */ }
    if (typeof document === 'undefined') return;
    const pipsOff = settings.pipsEnabled === false;
    try {
      document.body?.classList?.toggle?.('quality-pips-off', pipsOff);
    } catch (e) { /* ignore */ }
    if (pipsOff && prevPips !== false) {
      try { this.helm?.setExpandedPip?.(null); } catch (e) { /* ignore */ }
    }
    const readout = document.getElementById?.('quality-active-readout');
    if (readout) {
      let text = `ACTIVE: ${String(settings.tier || '').toUpperCase()}`;
      if (settings.mode === 'auto') text += ' (AUTO)';
      if (settings.displayCap30) text += ' (30 HZ DISPLAY)';
      readout.textContent = text;
    }
  }

  bindQualityControls() {
    if (typeof document === 'undefined' || !this.quality) return;
    const fields = [
      ['quality-graphics-select', 'graphics'],
      ['quality-fps-select', 'frameRate'],
      ['quality-pips-select', 'pips'],
    ];
    for (const [id, key] of fields) {
      const el = document.getElementById?.(id);
      if (!el) continue;
      if (this.quality.prefs && this.quality.prefs[key] !== undefined) el.value = this.quality.prefs[key];
      if (typeof el.addEventListener !== 'function') continue;
      el.addEventListener('change', () => {
        const res = this.quality.setPrefs({ [key]: el.value });
        saveQualityPrefs(this._qualityStorage, this.quality.prefs);
        this.applyQuality(res?.settings || this.quality.getSettings());
        if (typeof el.blur === 'function') el.blur();
      });
    }
    this.applyQuality(this.quality.getSettings());
  }

  bindUI() {
    this.bindQualityControls();
    if (typeof document !== 'undefined') {
      document.body?.classList?.toggle?.('drydock-open', this._isLobbyOpen());
    }
    // 1. Station switching buttons
    const stations = ['helm', 'weapons', 'engineer'];
    for (const st of stations) {
      const btn = document.getElementById(`btn-station-${st}`);
      if (btn) {
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          if (this.playerId) {
            this.requestStation(this.team, st, { sourceBtn: btn, includeTab: true });
            btn.blur?.();
          } else {
            this.switchStation(st, true);
            this.closeLobby();
          }
        });
      }
    }

    // 2. Lobby modal overlay toggle
    const btnOpenLobby = document.getElementById('btn-open-lobby');
    const btnCloseLobby = document.getElementById('btn-close-lobby');

    if (btnOpenLobby) {
      btnOpenLobby.addEventListener('click', (e) => {
        e.preventDefault();
        this.toggleLobby();
      });
    }

    if (btnCloseLobby) {
      btnCloseLobby.addEventListener('click', (e) => {
        e.preventDefault();
        if (this.isConfirmedUnseated()) {
          this.requestStation(this.team, this.station, { sourceBtn: btnCloseLobby, includeTab: true });
        } else {
          this.closeLobby();
        }
      });
    }

    const btnTakeoverAccept = document.getElementById('btn-takeover-accept');
    if (btnTakeoverAccept) {
      btnTakeoverAccept.addEventListener('click', (e) => {
        e.preventDefault?.();
        this.respondToTakeover(true);
        btnTakeoverAccept.blur?.();
      });
    }
    const btnTakeoverDecline = document.getElementById('btn-takeover-decline');
    if (btnTakeoverDecline) {
      btnTakeoverDecline.addEventListener('click', (e) => {
        e.preventDefault?.();
        this.respondToTakeover(false);
        btnTakeoverDecline.blur?.();
      });
    }
    const btnRequestCancel = document.getElementById('btn-station-request-cancel');
    if (btnRequestCancel) {
      btnRequestCancel.addEventListener('click', (e) => {
        e.preventDefault?.();
        this.cancelStationRequest();
        btnRequestCancel.blur?.();
      });
    }

    // Pre-game Bridge banner buttons
    const btnBridgeDrydock = document.getElementById('btn-bridge-drydock');
    if (btnBridgeDrydock) {
      btnBridgeDrydock.addEventListener('click', (e) => {
        e.preventDefault();
        this.openLobby();
      });
    }

    const btnBridgeLaunch = document.getElementById('btn-bridge-launch');
    if (btnBridgeLaunch) {
      btnBridgeLaunch.addEventListener('click', (e) => {
        e.preventDefault();
        const actionType =
          this.currentSnapshot?.state === 'gameover' || this.currentSnapshot?.state === 'game_over'
            ? 'restart_match'
            : 'start_match';
        this.triggerMatchAction(actionType, btnBridgeLaunch);
      });
    }

    // 3. Station Slot Joining Buttons
    const slotButtons = document.querySelectorAll('.btn-station-slot');
    slotButtons.forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        const team = btn.dataset.team;
        const station = btn.dataset.station;
        this.requestStation(team, station, { sourceBtn: btn });
        btn.blur?.();
      });
    });

    // 4. Drydock loadout dropdowns
    this.bindDrydockSelects('alpha');
    this.bindDrydockSelects('omega');

    // Enhance Drydock controls into Star Trek LCARS pill drawers (headless-safe)
    if (!this.drydockLcars || !this.drydockLcars._initialized) {
      this.drydockLcars?.destroy?.();
      this.drydockLcars = new DrydockLcarsController({
        onSound: (kind) => this.sound?.playLcarsChirp?.(kind),
      });
      this.drydockLcars.init();
    } else {
      this.drydockLcars.syncAll();
    }

    // Starship Technical Database / MSD Ship Info inspector (headless-safe)
    if (!this.shipInfo || !this.shipInfo._initialized) {
      this.shipInfo?.destroy?.();
      this.shipInfo = new DrydockShipInfoController({
        onSound: (kind) => this.sound?.playLcarsChirp?.(kind),
        onOpenChange: (isOpen) => {
          if (isOpen) {
            this.drydockLcars?.closeAll?.({ silent: true });
          }
        },
        getTeamLoadout: (team) => {
          const t = team === 'omega' ? 'omega' : 'alpha';
          return {
            hullClass: document.getElementById(`${t}-hull-select`)?.value || 'frigate',
            modules: {
              helm: document.getElementById(`${t}-mod-helm`)?.value || 'overdrive_rcs',
              weapons: document.getElementById(`${t}-mod-weapons`)?.value || 'heavy_torpedoes',
              engineer: document.getElementById(`${t}-mod-engineer`)?.value || 'standard_drones',
            },
          };
        },
      });
      this.shipInfo.init();
    }

    const btnShipInfo = document.getElementById('btn-ship-info');
    if (btnShipInfo && !btnShipInfo.dataset?.msdBound) {
      if (btnShipInfo.dataset) btnShipInfo.dataset.msdBound = '1';
      btnShipInfo.addEventListener('click', (e) => {
        e.preventDefault();
        if (this.shipInfo?.isOpen()) {
          this.shipInfo.close();
        } else {
          const activeTeam = this.team === 'omega' ? 'omega' : 'alpha';
          this.shipInfo?.open({ team: activeTeam, sourceTeam: activeTeam });
        }
        btnShipInfo.blur?.();
      });
    }

    for (const inspectTeam of ['alpha', 'omega']) {
      const inspectBtn = document.getElementById(`btn-inspect-${inspectTeam}`);
      if (inspectBtn && !inspectBtn.dataset?.msdBound) {
        if (inspectBtn.dataset) inspectBtn.dataset.msdBound = '1';
        inspectBtn.addEventListener('click', (e) => {
          e.preventDefault();
          this.shipInfo?.open({ team: inspectTeam, sourceTeam: inspectTeam });
          inspectBtn.blur?.();
        });
      }
    }

    // 5. Match Launch / Restart / AI Bot controls
    const toggleBots = document.getElementById('toggle-ai-bots');
    if (toggleBots) {
      toggleBots.addEventListener('change', () => {
        this.sound?.playLcarsChirp?.('select');
        this.send({
          type: 'toggle_bots',
          enabled: toggleBots.checked,
        });
      });
    }

    const arenaPresetSelect = document.getElementById('arena-preset-select');
    if (arenaPresetSelect) {
      arenaPresetSelect.addEventListener('change', () => {
        this.sound?.playLcarsChirp?.('select');
        this.send({
          type: 'set_arena_preset',
          preset: arenaPresetSelect.value,
        });
      });
    }

    const btnStartMatch = document.getElementById('btn-start-match');
    if (btnStartMatch) {
      btnStartMatch.addEventListener('click', () => {
        this.triggerMatchAction('start_match', btnStartMatch);
      });
    }

    const btnRestartMatch = document.getElementById('btn-restart-match');
    if (btnRestartMatch) {
      btnRestartMatch.addEventListener('click', () => {
        this.triggerMatchAction('restart_match', btnRestartMatch);
      });
    }

    // Battle Outcome Overlay actions
    const btnOutcomeRematch = document.getElementById('btn-outcome-rematch');
    if (btnOutcomeRematch) {
      btnOutcomeRematch.addEventListener('click', (e) => {
        e.preventDefault();
        this.triggerMatchAction('restart_match', btnOutcomeRematch);
      });
    }

    const btnOutcomeDrydock = document.getElementById('btn-outcome-drydock');
    if (btnOutcomeDrydock) {
      btnOutcomeDrydock.addEventListener('click', (e) => {
        e.preventDefault();
        this.openLobby();
      });
    }
  }

  /**
   * Binds drydock configuration selects for a team.
   */
  bindDrydockSelects(team) {
    const hullSelect = document.getElementById(`${team}-hull-select`);
    const modHelm = document.getElementById(`${team}-mod-helm`);
    const modWeapons = document.getElementById(`${team}-mod-weapons`);
    const modEngineer = document.getElementById(`${team}-mod-engineer`);

    const onDrydockChange = () => {
      this.send({
        type: 'drydock_loadout',
        team,
        hullClass: hullSelect?.value || 'frigate',
        modules: {
          helm: modHelm?.value || 'overdrive_rcs',
          weapons: modWeapons?.value || 'heavy_torpedoes',
          engineer: modEngineer?.value || 'standard_drones',
        },
      });
      this.shipInfo?.syncFromDrydock?.();
    };

    [hullSelect, modHelm, modWeapons, modEngineer].forEach((el) => {
      if (el) el.addEventListener('change', onDrydockChange);
    });
  }

  /**
   * Switches active station console (Helm, Weapons, Engineer).
   */
  switchStation(newStation, notifyServer = true) {
    if (!['helm', 'weapons', 'engineer'].includes(newStation)) return;
    this.station = newStation;
    if (newStation !== 'engineer') this.sound?.stopIonScrambleKlaxon?.(true);
    if (newStation !== 'helm') {
      this._activeRailgunThreat = null;
      this._lastThreatBeepAt = -Infinity;
    }

    // Update switcher tabs and console visibility if DOM is present
    if (typeof document !== 'undefined') {
      document.body?.classList?.toggle('engineer-mode', newStation === 'engineer');
      if (newStation === 'engineer') {
        const indEl = document.getElementById('enemy-edge-indicator');
        if (indEl) {
          indEl.classList.add('hidden');
          indEl.style.display = 'none';
        }
        this._enemyEdgeHidden = true;
      }
      ['helm', 'weapons', 'engineer'].forEach((st) => {
        const tab = document.getElementById(`btn-station-${st}`);
        if (tab) {
          if (st === newStation) tab.classList.add('active');
          else tab.classList.remove('active');
        }

        const consoleEl = document.getElementById(`console-${st}`);
        if (consoleEl) {
          if (st === newStation) consoleEl.classList.add('active');
          else consoleEl.classList.remove('active');
        }
      });
    }

    if (newStation !== 'weapons') {
      this.weapons?.clearTargetingOverlay?.();
    }

    if (notifyServer) {
      this.send({
        type: 'switch_station',
        team: this.team,
        station: newStation,
      });
    }

    this.syncStationControllers(this.currentSnapshot);
    if (this.currentSnapshot) {
      this.updatePreGameBanner(this.currentSnapshot);
      this.updateReplayBanner(this.currentSnapshot);
      this.updateBattleOutcomeOverlay(this.currentSnapshot);
    }

    this.renderer?.resize();
    this._minimapDirty = true;
    if (!this._isBattleEndedOrReplay(this.currentSnapshot) && !this._isOwnShipDestroyed(this.currentSnapshot)) {
      this.sound?.playConduitClick?.();
    }
  }

  /** Feeds the adaptive quality controller from a rendered frame, or pauses it when the sample would be unrepresentative. */
  sampleQuality(now, interval, workStart, rendered) {
    const q = this.quality;
    if (!q) return;
    try {
      const snap = this.currentSnapshot;
      const replay = Boolean(snap?.replayActive && snap?.replayFrame);
      const station = this.activeStation || this.station;
      const ok = rendered
        && Boolean(this.renderer?.webglRenderer)
        && !(typeof document !== 'undefined' && document.hidden === true)
        && !this._isLobbyOpen()
        && Boolean(snap)
        && !(station === 'engineer' && !replay)
        && !(replay && now - this._qualityReplayStartAt < 1000)
        && snap.ships?.[this.team]?.externalViewsOnline !== false;
      if (!ok) {
        q.pause();
        return;
      }
      q.setVsyncMs?.(this._frameCapGate?.vsyncMs ?? null);
      const r = q.sample(interval, performance.now() - workStart);
      if (r?.changed || (r?.settings && r.settings.displayCap30 !== this._qualitySettings?.displayCap30)) {
        this.applyQuality(r.settings);
      }
    } catch (e) { /* quality sampling must never break rendering */ }
  }

  /**
   * Starts client-side 60 FPS dead-reckoning and rendering loop.
   */
  startLoop() {
    let lastRenderTime = performance.now();
    const gate = new FrameCapGate();
    this._frameCapGate = gate;

    const loop = (now) => {
      if (!this.running) return;

      gate.noteFrame(now);
      const capFps = this._qualitySettings?.frameCap || 0;
      const capActive = (this._frameMinIntervalMs || 0) > 0 && capFps > 0;
      if (capActive ? !gate.shouldRender(now, lastRenderTime, capFps) : !shouldRenderFrame(now, lastRenderTime, this._frameMinIntervalMs || 0)) {
        this.updateReactorMeltdownPulse(now);
        this.driveHelmThreatBeep(now);
        requestAnimationFrame(loop);
        return;
      }
      const interval = now - lastRenderTime;
      const dt = Math.min(0.1, interval / 1000);
      lastRenderTime = now;
      const workStart = performance.now();
      let sampleOk = false;

      // Render interpolated space canvas
      if (this.renderer && this.currentSnapshot) {
        if (this.currentSnapshot.replayActive && this.currentSnapshot.replayFrame) {
          if (!this._wasReplayActive && (this.activeStation || this.station) === 'engineer') {
            this.renderer?.resize();
          }
          this._wasReplayActive = true;
          const replayPass = Math.max(1, Math.round(Number(this.currentSnapshot.replayPass) || 1));
          if (!this._interpReplayMode) {
            this._interpReplayMode = true;
            this._qualityReplayStartAt = now;
            this._lastLoopReplayPass = replayPass;
            this.interpolator.reset();
            this.replayInterpolator.reset();
            this._lastReplayInterpFrame = undefined;
          } else if (replayPass !== this._lastLoopReplayPass) {
            this._lastLoopReplayPass = replayPass;
            this._qualityReplayStartAt = now;
            this.replayInterpolator?.reset?.();
            this._lastReplayInterpFrame = undefined;
            this._replayCamInitialized = false;
            this._lastReplayFrameIndex = -1;
            this._lastReplayFrameKey = null;
          }
          const builtSnap = this.buildReplayRenderSnapshot(this.currentSnapshot);
          const rfNow = this.currentSnapshot.replayFrame;
          const frameKey = rfNow.frameIndex !== undefined ? rfNow.frameIndex : rfNow.tick;
          const passFrameKey = `${replayPass}:${frameKey}`;
          if (passFrameKey !== this._lastReplayInterpFrame) {
            this._lastReplayInterpFrame = passFrameKey;
            const replayTick = rfNow.frameIndex !== undefined ? rfNow.frameIndex * 2 : rfNow.tick;
            this.replayInterpolator.push(builtSnap, replayTick, now);
          }
          const renderSnap = this._withCarriedEvents(this.replayInterpolator.apply(builtSnap, now));
          this.updateReplayCamera(renderSnap, dt);
          sampleOk = true;

          if (typeof document !== 'undefined' && !this._enemyEdgeHidden) {
            const indEl = document.getElementById('enemy-edge-indicator');
            if (indEl) indEl.classList.add('hidden');
            this._enemyEdgeHidden = true;
          }

          this.renderer.render(renderSnap, {
            cameraPos: this.replayCamera,
            zoom: this.replayCamera.zoom || 0.25,
            myShipTeam: this.team,
            cameraMode: 'bsg_replay',
            dt,
            showLeadReticle: false,
            leadReticle: null,
            pipSlots: undefined,
          });
          this.weapons?.clearTargetingOverlay?.();
        } else {
          this._wasReplayActive = false;
          this._lastLoopReplayPass = 0;
          if (this._interpReplayMode) {
            this._interpReplayMode = false;
            this.interpolator.reset();
            this.replayInterpolator.reset();
            this._lastReplayInterpFrame = undefined;
          }
          const currentStation = this.activeStation || this.station;
          if (currentStation !== 'engineer') {
            const renderSnap = this._withCarriedEvents(this.interpolator.apply(this.currentSnapshot, now));
            sampleOk = true;
            const myShip = renderSnap.ships?.[this.team];
            const enemyTeam = this.team === 'alpha' ? 'omega' : 'alpha';
            const enemyShip = renderSnap.ships?.[enemyTeam];

            if (myShip?.pos) {
              this.camera.x = myShip.pos.x;
              this.camera.y = myShip.pos.y;
              this.camera.z = myShip.pos.z || 0;
            }

            // Advance helm throttle ramping & controls step
            if (this.station === 'helm' && this.helm) {
              this.helm.step(dt);
              this.driveHelmThreatBeep(now);
            }

            // Sync weapons context and update free-look orientation
            if (this.weapons) {
              this.weapons.renderer = this.renderer;
              this.weapons.latestSnapshot = this.currentSnapshot;
              this.weapons.myTeam = this.team;
              if (this.station === 'weapons') {
                this.weapons.updateGunnerView(dt, myShip, enemyShip);
              }
            }

            // Render Helm Sector Radar mini-map
            if (this.station === 'helm' && typeof document !== 'undefined') {
              const miniCanvas = document.getElementById('helm-minimap-canvas');
              // Only redraw when the input changed: a new raw snapshot, or a forced redraw (station switch / resize).
              if (miniCanvas && (this.currentSnapshot !== this._lastMinimapSnapshot || this._minimapDirty)) {
                SpaceRenderer.renderArenaMiniMap(miniCanvas, this.currentSnapshot, this.team);
                this._lastMinimapSnapshot = this.currentSnapshot;
                this._minimapDirty = false;
              }
            }

            // Render Enemy Edge Indicator
            const sensorsOffline = myShip?.sensorsOnline === false || !myShip?.targetAvailable || enemyShip?.hyperspace?.state === 'jumping' || myShip?.hyperspace?.state === 'jumping';
            if (this.station === 'helm' && typeof this.renderer.projectEnemyToViewportEdge === 'function' && typeof document !== 'undefined') {
              const viewportRect = this.renderer.canvas?.getBoundingClientRect
                ? this.renderer.canvas.getBoundingClientRect()
                : { width: this.renderer.width, height: this.renderer.height };
              const edgeInfo = !sensorsOffline ? this.renderer.projectEnemyToViewportEdge(myShip, enemyShip, viewportRect) : null;
              const indEl = document.getElementById('enemy-edge-indicator');
              const lobbyEl = document.getElementById('lobby-overlay');
              const lobbyOpen = Boolean(lobbyEl && (lobbyEl.classList.contains('active') || lobbyEl.style.display === 'flex'));

              if (indEl) {
                if (!lobbyOpen && !sensorsOffline && edgeInfo?.visible && !edgeInfo.inFrustum) {
                  indEl.classList.remove('hidden');
                  indEl.style.display = '';
                  indEl.style.left = `${edgeInfo.screenX}px`;
                  indEl.style.top = `${edgeInfo.screenY}px`;
                  const arrowEl = indEl.querySelector('.edge-arrow-icon') || indEl;
                  arrowEl.style.transform = `rotate(${edgeInfo.arrowAngleRad + Math.PI / 2}rad)`;
                  const distEl = document.getElementById('enemy-edge-dist');
                  if (distEl) {
                    distEl.textContent = `${Math.round(edgeInfo.distanceMeters || 0)}m`;
                  }
                  this._enemyEdgeHidden = false;
                } else if (!this._enemyEdgeHidden) {
                  indEl.classList.add('hidden');
                  indEl.style.display = 'none';
                  this._enemyEdgeHidden = true;
                }
              }
            } else if (typeof document !== 'undefined' && !this._enemyEdgeHidden) {
              const indEl = document.getElementById('enemy-edge-indicator');
              if (indEl) {
                indEl.classList.add('hidden');
                indEl.style.display = 'none';
              }
              this._enemyEdgeHidden = true;
            }

            const cameraMode = currentStation === 'helm'
              ? 'helm_pov'
              : (currentStation === 'weapons'
                  ? 'weapons_pov'
                  : 'spectator');
            let pipSlots = undefined;
            if (this.station === 'helm' && this._qualitySettings?.pipsEnabled !== false && typeof document !== 'undefined') {
              pipSlots = [
                { el: document.querySelector('.pip-slot[data-pip="dorsal"]'), view: 'dorsal' },
                { el: document.querySelector('.pip-slot[data-pip="side"]'), view: 'side' },
              ].filter((s) => s.el);
            }
            const gunnerWorldAngle = this.weapons ? this.weapons.getGunnerWorldAngle(myShip) : (myShip?.angle || 0);
            const pitchOffset = this.weapons?.gunnerPitchOffset || 0;
            const weaponsZoom = this.weapons?.weaponsZoom ?? 1.0;
            // Manual gunnery hides the 3D lead reticle (the server's ship.leadTarget fallback too).
            const manualGunnery = currentStation === 'weapons' && Boolean(this.weapons?.manualMode);
            const leadReticle = (this.weapons && !manualGunnery) ? this.weapons.getLeadReticle() : null;

            this.renderer.render(renderSnap, {
              cameraPos: this.camera,
              zoom: this.camera.zoom || 1.0,
              myShipTeam: this.team,
              cameraMode,
              pipSlots,
              gunnerWorldAngle,
              pitchOffset,
              weaponsZoom,
              showLeadReticle: !manualGunnery && (this.station === 'weapons' || Boolean(leadReticle)),
              leadReticle,
            });
            const battleEnded = this._isBattleEndedOrReplay(this.currentSnapshot);
            if (currentStation === 'weapons' && this.weapons && !battleEnded) {
              // Single owner of the gunnery overlay canvas: pentagons (auto), PROW / STERN markers, manual crosshair.
              if (typeof this.weapons.renderGunneryOverlay === 'function') {
                this.weapons.renderGunneryOverlay(dt, renderSnap);
              } else {
                this.weapons.updateTargetingOverlay?.(dt, renderSnap);
              }
            } else {
              this.weapons?.clearTargetingOverlay?.();
            }
            this.driveIonCrackles(this.currentSnapshot);
          } else if (typeof document !== 'undefined') {
            this._carryRenderEvents = [];
            this._lastRenderedSnapshot = this.currentSnapshot;
            this.weapons?.clearTargetingOverlay?.();
            if (!this._enemyEdgeHidden) {
              const indEl = document.getElementById('enemy-edge-indicator');
              if (indEl) {
                indEl.classList.add('hidden');
                indEl.style.display = 'none';
              }
              this._enemyEdgeHidden = true;
            }
          }
        }
      }

      this.sampleQuality(now, interval, workStart, sampleOk);
      this.updateReactorMeltdownPulse(now);
      requestAnimationFrame(loop);
    };

    if (typeof requestAnimationFrame !== 'undefined') {
      requestAnimationFrame(loop);
    }
  }

  /**
   * Cleanly shuts down client, sockets, and controllers.
   */
  destroy() {
    this.running = false;
    this._stopCountdown();
    this.clearStationButtonPending();
    this.clearMatchActionPending();
    this._outboundQueue = [];
    if (this._noticeTimer) {
      clearTimeout(this._noticeTimer);
      this._noticeTimer = null;
    }
    this.updateReactorMeltdownUI(null);
    if (typeof document !== 'undefined') {
      document.body?.classList?.remove('replay-mode');
      document.body?.classList?.remove('engineer-mode');
      document.body?.classList?.remove('drydock-open');
    }
    if (this.ws) {
      try { this.ws.close(); } catch (e) {}
    }
    if (this.resizeObserver) {
      try { this.resizeObserver.disconnect(); } catch (e) {}
      this.resizeObserver = null;
    }
    for (const unbind of this._listeners) {
      unbind();
    }
    this._listeners = [];

    if (this.helm) {
      this.helm.setActive(false);
      this.helm.destroy();
    }
    if (this.weapons) {
      this.weapons.setActive(false);
      this.weapons.destroy();
    }
    if (this.engineer) {
      this.engineer.setActive(false);
      this.engineer.destroy();
    }
    this._activeRailgunThreat = null;
    this._lastThreatBeepAt = -Infinity;
    if (this.sound) {
      this.sound.stopAllLoops?.();
      if (typeof this.sound.updateWarpChargeSound === 'function') {
        this.sound.updateWarpChargeSound(false, 0);
      }
      if (typeof this.sound.stopWarpTravelSound === 'function') {
        this.sound.stopWarpTravelSound();
      }
    }
    if (this.pwa) {
      this.pwa.destroy();
      this.pwa = null;
    }
    if (this.drydockLcars) {
      this.drydockLcars.destroy();
      this.drydockLcars = null;
    }
    if (this.shipInfo) {
      this.shipInfo.destroy();
      this.shipInfo = null;
    }
  }
}

export function bootstrapBroadsideClient() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  if (!window.broadsideApp && document.getElementById('space-canvas')) {
    window.broadsideApp = new BroadsideClient();
  }
  return window.broadsideApp || null;
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', () => bootstrapBroadsideClient());
  } else {
    bootstrapBroadsideClient();
  }
}
