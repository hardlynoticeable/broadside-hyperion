/**
 * BROADSIDE HYPERION -- Procedural Web Audio API Sound Synthesizer
 *
 * Generates zero-dependency sci-fi sound effects, continuous loops, and voice alert
 * playback directly in code. Headless-safe and strictly emoji-free.
 */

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
   * Soft sine ping (about 740 Hz plus a quiet fifth) played once per flash beat while idle
   * Engineering drones are waiting to be dragged onto a damaged system.
   */
  playDroneRepairPrompt() {
    const ctx = this.initContext();
    if (!ctx || this.muted) return false;

    try {
      const now = ctx.currentTime || 0;
      // Never stack: a ping still sounding blocks the next one (beats are 1.2 s apart, pings last 0.25 s).
      if (this._dronePromptUntil !== undefined && now < this._dronePromptUntil) return false;
      this._dronePromptUntil = now + 0.26;

      const master = ctx.createGain();
      master.gain.setValueAtTime(0.0001, now);
      if (typeof master.gain.linearRampToValueAtTime === 'function') {
        master.gain.linearRampToValueAtTime(0.05, now + 0.01);
      } else {
        master.gain.setValueAtTime(0.05, now + 0.01);
      }
      master.gain.exponentialRampToValueAtTime(0.001, now + 0.23);
      master.connect(this.dest(ctx));

      const partials = [[740, 1.0], [1110, 0.3]];
      for (const [freq, level] of partials) {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now);
        const g = ctx.createGain();
        g.gain.setValueAtTime(level, now);
        osc.connect(g);
        g.connect(master);
        osc.start(now);
        osc.stop(now + 0.25);
      }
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
   * Star Trek LCARS console dual/triple-tone chirp for drawer, alert, deploy, and launch cues.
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
      let f3 = null;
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
      } else if (variant === 'alert') {
        f1 = 980;
        f2 = 740;
        dur = 0.08;
        peakGain = 0.085;
      } else if (variant === 'deploy') {
        f1 = 1180;
        f2 = 1560;
        dur = 0.07;
        peakGain = 0.075;
      } else if (variant === 'launch') {
        f1 = 1040;
        f2 = 1320;
        f3 = 1760;
        dur = 0.11;
        peakGain = 0.085;
      }

      osc.frequency.setValueAtTime(f1, now);
      if (f3 !== null) {
        osc.frequency.setValueAtTime(f2, now + dur * 0.34);
        osc.frequency.setValueAtTime(f3, now + dur * 0.68);
      } else {
        osc.frequency.setValueAtTime(f2, now + dur * 0.45);
      }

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
   * Metallic hull-groan & friction-grind synth for oblique scraping collisions.
   *
   * @param {number} [intensity=0.7] - Normalized scrape intensity (0..1)
   * @returns {boolean}
   */
  playHullScrape(intensity = 0.7) {
    if (this.muted) return false;
    if (typeof this.battleEndedFn === 'function' && this.battleEndedFn()) return false;
    const ctx = this.initContext();
    if (!ctx) return false;

    try {
      const now = ctx.currentTime || 0;
      const level = Math.max(0.15, Math.min(1, Number(intensity) || 0.7));
      const dur = 1.0;
      const dest = this.dest(ctx);

      const master = ctx.createGain();
      master.gain.setValueAtTime(0.0001, now);
      master.gain.linearRampToValueAtTime(0.28 * level, now + 0.06);
      master.gain.exponentialRampToValueAtTime(0.18 * level, now + 0.55);
      master.gain.exponentialRampToValueAtTime(0.0008, now + dur);
      master.connect(dest);

      // Slow LFO pitch warp across the metallic groan oscillators
      const lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(2.6, now);
      const lfoGain = ctx.createGain();
      lfoGain.gain.setValueAtTime(6.5, now);
      lfo.connect(lfoGain);

      const groanFilter = ctx.createBiquadFilter();
      groanFilter.type = 'lowpass';
      groanFilter.frequency.setValueAtTime(420 + 260 * level, now);
      groanFilter.frequency.exponentialRampToValueAtTime(160, now + dur);
      groanFilter.Q.setValueAtTime(3.2, now);
      groanFilter.connect(master);

      const oscSpecs = [
        { type: 'sawtooth', f0: 62, f1: 55, gain: 0.38 },
        { type: 'triangle', f0: 93, f1: 81, gain: 0.34 },
        { type: 'sawtooth', f0: 136, f1: 112, gain: 0.24 },
      ];
      for (const spec of oscSpecs) {
        const osc = ctx.createOscillator();
        osc.type = spec.type;
        osc.frequency.setValueAtTime(spec.f0, now);
        osc.frequency.exponentialRampToValueAtTime(spec.f1, now + dur);
        lfoGain.connect(osc.frequency);
        const og = ctx.createGain();
        og.gain.setValueAtTime(spec.gain, now);
        osc.connect(og);
        og.connect(groanFilter);
        osc.start(now);
        osc.stop(now + dur + 0.04);
      }
      lfo.start(now);
      lfo.stop(now + dur + 0.04);

      // Bandpass-filtered noise grind (300-1200 Hz)
      const noise = ctx.createBufferSource();
      noise.buffer = typeof this.getNoiseBuffer === 'function'
        ? this.getNoiseBuffer('white')
        : this.createNoiseBuffer(dur);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(360 + 720 * level, now);
      bp.frequency.exponentialRampToValueAtTime(320, now + dur);
      bp.Q.setValueAtTime(2.4, now);
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.0001, now);
      ng.gain.linearRampToValueAtTime(0.45 * level, now + 0.04);
      ng.gain.exponentialRampToValueAtTime(0.001, now + dur * 0.92);
      noise.connect(bp);
      bp.connect(ng);
      ng.connect(master);
      noise.start(now);
      noise.stop(now + dur);

      return true;
    } catch (e) {
      return false;
    }
  }

  playBridgeCombo(comboId = 'spinal_overcharge') {
    if (this.muted) return false;
    if (typeof this.battleEndedFn === 'function' && this.battleEndedFn()) return false;
    const ctx = this.initContext();
    if (!ctx) return false;
    try {
      const now = ctx.currentTime;
      const dest = this.dest(ctx);
      const notes = comboId === 'coolant_decoy'
        ? [520, 660, 880]
        : (comboId === 'sensor_ping' ? [740, 1110, 1480] : [330, 495, 660, 990]);
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = comboId === 'sensor_ping' ? 'sine' : 'triangle';
        const t0 = now + idx * 0.055;
        osc.frequency.setValueAtTime(freq, t0);
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.linearRampToValueAtTime(0.14, t0 + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.26);
        osc.connect(gain);
        gain.connect(dest);
        osc.start(t0);
        osc.stop(t0 + 0.28);
      });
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
