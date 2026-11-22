/**
 * BROADSIDE HYPERION - Wave Motion Gun FX (dreadnought main gun charge, beam, impact) and audio (headless)
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { SpaceRenderer } from '../../public/js/renderer.js';
import { SoundSynth, WMG_CHARGE_WATCHDOG_MS, mainGunChargeLevels } from '../../public/js/main.js';
import {
  WMG_MAX_BEAMS,
  WMG_MAX_CHARGE,
  WMG_BEAM_ANCHOR_SEC,
  WMG_BEAM_FADE_SEC,
} from '../../public/js/wave-motion-fx.js';

afterEach(() => {
  vi.restoreAllMocks();
});

function makeShip(team, hullClass, extra = {}) {
  const x = team === 'alpha' ? -1000 : 1000;
  return {
    id: team,
    team,
    hullClass,
    destroyed: false,
    hullHp: 2400,
    pos: { x, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    angle: team === 'alpha' ? 0 : Math.PI,
    pitch: 0,
    rollAngle: 0,
    ...extra,
    weapons: { chargeProgress: 0, charging: false, ...(extra.weapons || {}) },
  };
}

function makeSnapshot({ ships, events = [], projectiles = [] }) {
  return {
    state: 'playing',
    tick: 10,
    events,
    projectiles,
    sector: { asteroids: [], asteroidFragments: [] },
    ships,
  };
}

const OPTS = { cameraMode: 'spectator', myShipTeam: 'alpha' };

function step(renderer, snapshot, dt = 0.016) {
  renderer.render(snapshot, { ...OPTS, dt });
}

function slug(id, x, extra = {}) {
  return { id, type: 'railgun', mainGun: true, radius: 9, shooterId: 'alpha', pos: { x, y: 0, z: 5 }, vel: { x: 900, y: 0, z: 0 }, ...extra };
}

function fireEvent(extra = {}) {
  return { type: 'railgun_fired', shipId: 'alpha', mainGun: true, pos: { x: -1000, y: 0, z: 0 }, railgunAngle: 0, railgunPitch: 0, ...extra };
}

function stats(renderer) {
  return renderer.waveMotionFx ? renderer.waveMotionFx.getStats() : { beams: 0, charges: 0, impacts: 0 };
}

describe('Wave Motion Gun charge-up', () => {
  it('appears at 0.5, scales up at 0.9, and is removed once charge returns to 0', () => {
    const renderer = new SpaceRenderer(null);
    const ships = (p, charging = true) => ({
      alpha: makeShip('alpha', 'dreadnought', { weapons: { chargeProgress: p, charging } }),
      omega: makeShip('omega', 'frigate'),
    });

    for (let i = 0; i < 20; i++) step(renderer, makeSnapshot({ ships: ships(0.5) }));
    expect(stats(renderer).charges).toBe(1);
    const c = renderer.waveMotionFx.charges.get('alpha');
    const glareMid = c.glare.scale.x;
    const lightMid = c.light.intensity;
    expect(c.glare.visible).toBe(true);
    expect(lightMid).toBeGreaterThan(0);

    for (let i = 0; i < 20; i++) step(renderer, makeSnapshot({ ships: ships(0.9) }));
    expect(c.glare.scale.x).toBeGreaterThan(glareMid);
    expect(c.light.intensity).toBeGreaterThan(lightMid * 0.9);

    for (let i = 0; i < 60; i++) step(renderer, makeSnapshot({ ships: ships(0, false) }));
    expect(stats(renderer).charges).toBe(0);
    expect(renderer.scene.children.some((o) => o.name === 'wmg_charge_alpha')).toBe(false);
  });

  it('fades out when charging stops without firing', () => {
    const renderer = new SpaceRenderer(null);
    const mk = (charging) => ({
      alpha: makeShip('alpha', 'dreadnought', { weapons: { chargeProgress: 0.6, charging } }),
      omega: makeShip('omega', 'frigate'),
    });
    for (let i = 0; i < 10; i++) step(renderer, makeSnapshot({ ships: mk(true) }));
    expect(stats(renderer).charges).toBe(1);
    for (let i = 0; i < 60; i++) step(renderer, makeSnapshot({ ships: mk(false) }));
    expect(stats(renderer).charges).toBe(0);
  });

  it('is not created for a frigate railgun charge', () => {
    const renderer = new SpaceRenderer(null);
    const ships = {
      alpha: makeShip('alpha', 'frigate', { weapons: { chargeProgress: 0.8, charging: true } }),
      omega: makeShip('omega', 'frigate'),
    };
    for (let i = 0; i < 10; i++) step(renderer, makeSnapshot({ ships }));
    expect(stats(renderer).charges).toBe(0);
  });
});

describe('Wave Motion Gun beam', () => {
  const ships = () => ({ alpha: makeShip('alpha', 'dreadnought'), omega: makeShip('omega', 'dreadnought') });

  it('one mainGun railgun_fired event creates exactly one beam, deduped across repeated renders', () => {
    const renderer = new SpaceRenderer(null);
    const snap = makeSnapshot({ ships: ships(), events: [fireEvent()], projectiles: [slug('s1', -900)] });
    for (let i = 0; i < 10; i++) step(renderer, snap);
    expect(stats(renderer).beams).toBe(1);
  });

  it('beam length grows as the tracked projectile moves', () => {
    const renderer = new SpaceRenderer(null);
    const ev = fireEvent();
    step(renderer, makeSnapshot({ ships: ships(), events: [ev], projectiles: [slug('s1', -900)] }));
    const beam = renderer.waveMotionFx.beams[0];
    const len1 = beam.length;
    step(renderer, makeSnapshot({ ships: ships(), projectiles: [slug('s1', -500)] }));
    const len2 = beam.length;
    step(renderer, makeSnapshot({ ships: ships(), projectiles: [slug('s1', 200)] }));
    expect(len2).toBeGreaterThan(len1);
    expect(beam.length).toBeGreaterThan(len2);
    expect(beam.projId).toBe('s1');
  });

  it('detaches after the anchor time and is gone after about 2.5 s of real dt', () => {
    const renderer = new SpaceRenderer(null);
    step(renderer, makeSnapshot({ ships: ships(), events: [fireEvent()], projectiles: [slug('s1', -900)] }));
    const beam = renderer.waveMotionFx.beams[0];
    const quiet = makeSnapshot({ ships: ships(), projectiles: [slug('s1', 0)] });
    for (let i = 0; i < 40; i++) step(renderer, quiet, 0.016); // ~0.64 s
    expect(beam.frozen).toBe(true);
    expect(stats(renderer).beams).toBe(1);
    for (let i = 0; i < 150; i++) step(renderer, quiet, 0.016); // ~2.4 s more
    expect(stats(renderer).beams).toBe(0);
    expect(WMG_BEAM_ANCHOR_SEC + WMG_BEAM_FADE_SEC).toBeLessThan(2.5);
  });

  it('holds the cap of 2 beams', () => {
    const renderer = new SpaceRenderer(null);
    const fire = (team) => makeSnapshot({
      ships: ships(),
      events: [fireEvent({ shipId: team })],
      projectiles: [slug(`s_${team}`, -900, { shooterId: team })],
    });
    step(renderer, fire('alpha'));
    step(renderer, fire('omega'));
    expect(stats(renderer).beams).toBe(2);
    // A third shot from alpha (after the dedupe window) evicts the oldest
    for (let i = 0; i < 30; i++) step(renderer, makeSnapshot({ ships: ships() }), 0.016);
    step(renderer, makeSnapshot({ ships: ships(), events: [fireEvent()], projectiles: [slug('s3', -900)] }));
    expect(stats(renderer).beams).toBeLessThanOrEqual(WMG_MAX_BEAMS);
    expect(WMG_MAX_BEAMS).toBe(2);
  });

  it('a frigate railgun shot (no mainGun) creates no Wave Motion FX', () => {
    const renderer = new SpaceRenderer(null);
    const ev = { type: 'railgun_fired', shipId: 'alpha', pos: { x: -1000, y: 0, z: 0 } };
    const snap = makeSnapshot({
      ships: { alpha: makeShip('alpha', 'frigate'), omega: makeShip('omega', 'frigate') },
      events: [ev],
      projectiles: [{ id: 'r1', type: 'railgun', radius: 6, shooterId: 'alpha', pos: { x: -900, y: 0, z: 0 }, vel: { x: 1000, y: 0, z: 0 } }],
    });
    for (let i = 0; i < 5; i++) step(renderer, snap);
    expect(stats(renderer)).toEqual({ beams: 0, charges: 0, impacts: 0 });
    expect(renderer.waveMotionFx).toBeFalsy();
  });

  it('mainGun slugs render with a bigger, blue-white core and halo', () => {
    const renderer = new SpaceRenderer(null);
    renderer.syncProjectiles3D([slug('s1', 0)], 0.016);
    const mesh = renderer.projectileMeshes.get('s1');
    expect(mesh.children.length).toBe(3);
    expect(mesh.children[0].geometry.parameters.radius).toBe(9);
    expect(mesh.children[0].material.color.getHex()).toBe(0xeaf6ff);
  });
});

describe('Wave Motion Gun impact', () => {
  it('a mainGun railgun_hit creates one impact, capped at 4, gone after 1 s', () => {
    const renderer = new SpaceRenderer(null);
    const ships = { alpha: makeShip('alpha', 'dreadnought'), omega: makeShip('omega', 'dreadnought') };
    const hit = (x) => ({ type: 'railgun_hit', targetId: 'omega', mainGun: true, pos: { x, y: 0, z: 0 } });
    const snap = makeSnapshot({ ships, events: [hit(0)] });
    for (let i = 0; i < 5; i++) step(renderer, snap);
    expect(stats(renderer).impacts).toBe(1);
    step(renderer, makeSnapshot({ ships, events: [hit(10), hit(20), hit(30), hit(40), hit(50)] }));
    expect(stats(renderer).impacts).toBe(4);
    for (let i = 0; i < 70; i++) step(renderer, makeSnapshot({ ships }), 0.016);
    expect(stats(renderer).impacts).toBe(0);
  });
});

describe('clearEffects3D', () => {
  it('removes every Wave Motion FX and never disposes cached textures', () => {
    const renderer = new SpaceRenderer(null);
    const ships = {
      alpha: makeShip('alpha', 'dreadnought', { weapons: { chargeProgress: 0.7, charging: true } }),
      omega: makeShip('omega', 'dreadnought'),
    };
    const snap = makeSnapshot({
      ships,
      events: [fireEvent(), { type: 'railgun_hit', targetId: 'omega', mainGun: true, pos: { x: 0, y: 0, z: 0 } }],
      projectiles: [slug('s1', -900)],
    });
    for (let i = 0; i < 5; i++) step(renderer, snap);
    const s = stats(renderer);
    expect(s.beams).toBe(1);
    expect(s.charges).toBe(1);
    expect(s.impacts).toBe(1);

    const textureDisposals = [];
    renderer.scene.traverse((o) => {
      const m = o.material;
      for (const tex of [m?.map, m?.bumpMap, m?.roughnessMap, m?.emissiveMap]) {
        if (tex && typeof tex.dispose === 'function') {
          const spy = vi.spyOn(tex, 'dispose');
          textureDisposals.push(spy);
        }
      }
    });

    renderer.clearEffects3D();
    expect(stats(renderer)).toEqual({ beams: 0, charges: 0, impacts: 0 });
    expect(renderer.scene.children.some((o) => /^wmg_/.test(o.name))).toBe(false);
    for (const spy of textureDisposals) expect(spy).not.toHaveBeenCalled();
  });
});

/** Minimal Web Audio mock that counts live oscillators and buffer sources. */
function makeFakeAudioContext() {
  const live = { count: 0 };
  const param = () => ({
    value: 0,
    setValueAtTime() {},
    linearRampToValueAtTime() {},
    exponentialRampToValueAtTime() {},
    setTargetAtTime() {},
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
    createGain: () => node({ gain: param() }),
    createBiquadFilter: () => node({ frequency: param(), Q: param(), type: '' }),
    createDynamicsCompressor: () => node({ threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() }),
    createConvolver: () => node({ buffer: null }),
    createOscillator: () => {
      live.count++;
      return node({
        frequency: param(),
        type: '',
        start() {},
        stop() { live.count--; },
      });
    },
    createBufferSource: () => {
      live.count++;
      return node({ buffer: null, loop: false, start() {}, stop() { live.count--; } });
    },
  };
  return { ctx, live };
}

describe('SoundSynth Wave Motion Gun audio', () => {
  it('is headless-safe without an AudioContext', () => {
    const synth = new SoundSynth();
    expect(synth.playMainGunFire()).toBe(false);
    expect(synth.playMainGunImpact()).toBe(false);
    expect(synth.startMainGunCharge()).toBe(false);
    expect(synth.stopMainGunCharge(true)).toBe(false);
    expect(synth.mainGunCharge).toBeNull();
    expect(() => synth.stopAllLoops()).not.toThrow();
  });

  it('charge never stacks: restarting replaces the running instance, stop clears it', () => {
    vi.useFakeTimers();
    try {
      const synth = new SoundSynth();
      const { ctx } = makeFakeAudioContext();
      synth.ctx = ctx;
      expect(synth.startMainGunCharge()).toBe(true);
      const first = synth.mainGunCharge;
      expect(first).toBeTruthy();
      expect(synth.startMainGunCharge()).toBe(true);
      expect(synth.mainGunCharge).not.toBe(first);
      expect(first.timerId).toBeNull();
      expect(synth.stopMainGunCharge()).toBe(true);
      expect(synth.mainGunCharge).toBeNull();
      expect(synth.stopMainGunCharge()).toBe(false);
      vi.runAllTimers();
    } finally {
      vi.useRealTimers();
    }
  });

  it('fire plays with a context, respects mute, and stopAllLoops stops the charge', () => {
    vi.useFakeTimers();
    try {
      const synth = new SoundSynth();
      const { ctx } = makeFakeAudioContext();
      synth.ctx = ctx;
      expect(synth.playMainGunFire()).toBe(true);
      expect(synth.playMainGunImpact()).toBe(true);
      synth.startMainGunCharge();
      synth.stopAllLoops();
      expect(synth.mainGunCharge).toBeNull();
      synth.muted = true;
      expect(synth.playMainGunFire()).toBe(false);
      expect(synth.startMainGunCharge()).toBe(false);
      vi.runAllTimers();
    } finally {
      vi.useRealTimers();
    }
  });

  it('the generic railgun charge hum is suppressed for the dreadnought main gun', () => {
    const synth = new SoundSynth();
    const { ctx } = makeFakeAudioContext();
    synth.ctx = ctx;
    synth.mainGunShip = true;
    expect(synth.playRailgunCharge()).toBe(false);
    synth.mainGunShip = false;
    vi.useFakeTimers();
    try {
      expect(synth.playRailgunCharge()).toBe(true);
      synth.stopRailgunCharge(true);
      vi.runAllTimers();
    } finally {
      vi.useRealTimers();
    }
  });
});

function countPointLights(scene) {
  let n = 0;
  scene.traverse((o) => { if (o.isPointLight) n++; });
  return n;
}

function wmgLights(scene) {
  const out = [];
  scene.traverse((o) => { if (o.isPointLight && /^pool_wmg_light_/.test(o.name)) out.push(o); });
  return out;
}

describe('Wave Motion Gun fixed light pool', () => {
  it('the scene PointLight count is constant across charge, fire, impact, expiry and clear, and lights return to 0', () => {
    const renderer = new SpaceRenderer(null);
    const ships = (p, charging = true) => ({
      alpha: makeShip('alpha', 'dreadnought', { weapons: { chargeProgress: p, charging } }),
      omega: makeShip('omega', 'frigate'),
    });
    const hit = (t) => ({ type: 'railgun_hit', targetId: 'omega', mainGun: true, pos: { x: 0, y: 0, z: 0 }, t });

    step(renderer, makeSnapshot({ ships: ships(0.5) }));
    const baseline = countPointLights(renderer.scene);
    expect(wmgLights(renderer.scene).length).toBe(WMG_MAX_CHARGE + WMG_MAX_BEAMS);

    // Charge start and build-up
    for (let i = 0; i < 20; i++) step(renderer, makeSnapshot({ ships: ships(0.9) }));
    expect(countPointLights(renderer.scene)).toBe(baseline);
    const chargeLight = renderer.waveMotionFx.charges.get('alpha').light;
    expect(chargeLight.intensity).toBeGreaterThan(0);
    expect(chargeLight.visible).toBe(true);

    // Fire: a flash light is borrowed while the charge is still held
    step(renderer, makeSnapshot({ ships: ships(0.9), events: [fireEvent()], projectiles: [slug('s1', -900)] }));
    expect(countPointLights(renderer.scene)).toBe(baseline);
    expect(wmgLights(renderer.scene).some((l) => /flash/.test(l.name) && l.intensity > 0)).toBe(true);

    // Impact
    step(renderer, makeSnapshot({ ships: ships(0, false), events: [hit(0)] }));
    expect(countPointLights(renderer.scene)).toBe(baseline);

    // Expiry: the charge fades out and the beam and flash end after their anchor plus fade time
    for (let i = 0; i < 300; i++) step(renderer, makeSnapshot({ ships: ships(0, false) }));
    expect(renderer.waveMotionFx.getStats()).toEqual({ beams: 0, charges: 0, impacts: 0 });
    expect(countPointLights(renderer.scene)).toBe(baseline);
    for (const l of wmgLights(renderer.scene)) expect(l.intensity).toBe(0);

    // clear(): repeat a charge and a fire, then clear while lit
    step(renderer, makeSnapshot({ ships: ships(0.7) }));
    step(renderer, makeSnapshot({ ships: ships(0.7), events: [fireEvent()], projectiles: [slug('s2', -900)] }));
    expect(wmgLights(renderer.scene).some((l) => l.intensity > 0)).toBe(true);
    renderer.clearEffects3D();
    expect(countPointLights(renderer.scene)).toBe(baseline);
    for (const l of wmgLights(renderer.scene)) {
      expect(l.intensity).toBe(0);
      expect(l.visible).toBe(true);
    }
  });

  it('dispose() removes the pooled lights from the scene and turns update into a no-op', () => {
    const renderer = new SpaceRenderer(null);
    const ships = { alpha: makeShip('alpha', 'dreadnought', { weapons: { chargeProgress: 0.5, charging: true } }), omega: makeShip('omega', 'frigate') };
    step(renderer, makeSnapshot({ ships }));
    const fx = renderer.waveMotionFx;
    const before = countPointLights(renderer.scene);
    fx.dispose();
    expect(countPointLights(renderer.scene)).toBe(before - (WMG_MAX_CHARGE + WMG_MAX_BEAMS));
    expect(wmgLights(renderer.scene).length).toBe(0);
    expect(() => fx.update(makeSnapshot({ ships }), 0.016)).not.toThrow();
    expect(fx.getStats().charges).toBe(0);
  });
});

/** Recording Web Audio mock: every setTargetAtTime / ramp call is kept per AudioParam. */
function makeToneAudioContext() {
  const created = { osc: 0 };
  const param = () => ({
    value: 0,
    targets: [],
    rampCalls: 0,
    setValueAtTime(v) { this.value = v; },
    linearRampToValueAtTime() { this.rampCalls++; },
    exponentialRampToValueAtTime() { this.rampCalls++; },
    setTargetAtTime(v) { this.targets.push(v); },
    cancelScheduledValues() {},
  });
  const node = (extra = {}) => ({ connect() {}, disconnect() {}, ...extra });
  const ctx = {
    currentTime: 0,
    sampleRate: 8000,
    state: 'running',
    destination: node(),
    resume() {},
    createBuffer(ch, len) { return { getChannelData: () => new Float32Array(len) }; },
    createGain: () => node({ gain: param() }),
    createBiquadFilter: () => node({ frequency: param(), Q: param(), type: '' }),
    createDynamicsCompressor: () => node({ threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() }),
    createConvolver: () => node({ buffer: null }),
    createOscillator: () => {
      created.osc++;
      return node({ frequency: param(), type: '', start() {}, stop() {} });
    },
    createBufferSource: () => node({ buffer: null, loop: false, start() {}, stop() {} }),
  };
  return { ctx, created };
}

describe('Wave Motion Gun charge tone follows real progress', () => {
  it('retargets the sweep with progress, holds a ready tone at 1, and never starts new nodes', () => {
    const synth = new SoundSynth();
    const { ctx, created } = makeToneAudioContext();
    synth.ctx = ctx;
    expect(synth.startMainGunCharge()).toBe(true);
    const handle = synth.mainGunCharge;
    const t = handle.tone;
    expect(t.lp.frequency.rampCalls).toBe(0);
    expect(t.lp.frequency.value).toBeCloseTo(260, 3);
    const oscsAfterStart = created.osc;

    expect(synth.updateMainGunCharge(0.2)).toBe(true);
    synth.updateMainGunCharge(0.6);
    synth.updateMainGunCharge(0.9);
    const f = t.lp.frequency.targets;
    expect(f.length).toBe(3);
    expect(f[1]).toBeGreaterThan(f[0]);
    expect(f[2]).toBeGreaterThan(f[1]);
    const w = t.whineGain.gain.targets;
    expect(w[2]).toBeGreaterThan(w[0]);
    expect(t.sub.frequency.targets[2]).toBeGreaterThan(t.sub.frequency.targets[0]);

    // Ready: steady tone with a slow pulse, identical targets on every later call
    synth.updateMainGunCharge(1);
    const lfoAtReady = t.lfo.frequency.targets[t.lfo.frequency.targets.length - 1];
    expect(lfoAtReady).toBeCloseTo(1.2, 3);
    const countBefore = t.lp.frequency.targets.length;
    synth.updateMainGunCharge(1);
    synth.updateMainGunCharge(1.4);
    const fReady = t.lp.frequency.targets;
    expect(fReady.length).toBe(countBefore + 2);
    expect(fReady[fReady.length - 1]).toBe(fReady[fReady.length - 2]);

    // Never stacks: updates reuse the running handle and create no oscillators
    expect(synth.mainGunCharge).toBe(handle);
    expect(created.osc).toBe(oscsAfterStart);
    expect(t.lp.frequency.rampCalls).toBe(0);

    expect(synth.stopMainGunCharge(true)).toBe(true);
    expect(synth.updateMainGunCharge(0.5)).toBe(false);
  });

  it('update is a headless no-op without a context or charge', () => {
    const synth = new SoundSynth();
    expect(synth.updateMainGunCharge(0.5)).toBe(false);
    const { ctx } = makeToneAudioContext();
    synth.ctx = ctx;
    expect(synth.updateMainGunCharge(0.5)).toBe(false);
  });

  it('the watchdog ends a charge that is never fired or cancelled', () => {
    vi.useFakeTimers();
    try {
      const synth = new SoundSynth();
      const { ctx } = makeToneAudioContext();
      synth.ctx = ctx;
      expect(synth.startMainGunCharge()).toBe(true);
      vi.advanceTimersByTime(WMG_CHARGE_WATCHDOG_MS - 1);
      expect(synth.mainGunCharge).toBeTruthy();
      vi.advanceTimersByTime(2);
      expect(synth.mainGunCharge).toBeNull();
      vi.runAllTimers();
    } finally {
      vi.useRealTimers();
    }
  });

  it('the charge levels rise monotonically with progress and stay steady at ready', () => {
    const a = mainGunChargeLevels(0);
    const b = mainGunChargeLevels(0.5);
    const c = mainGunChargeLevels(0.99);
    expect(b.lpHz).toBeGreaterThan(a.lpHz);
    expect(c.lpHz).toBeGreaterThan(b.lpHz);
    expect(b.subHz).toBeGreaterThan(a.subHz);
    expect(mainGunChargeLevels(1)).toEqual(mainGunChargeLevels(1.5));
  });
});


describe('Wave Motion Gun charge hidden in own POV', () => {
  const charging = (team) => makeShip(team, 'dreadnought', { weapons: { chargeProgress: 0.6, charging: true } });
  const snap = (ships) => makeSnapshot({ ships: { alpha: charging('alpha'), omega: ships.omega ?? makeShip('omega', 'frigate') } });

  for (const cameraMode of ['helm_pov', 'weapons_pov']) {
    it(`hides the own ship's charge glow in ${cameraMode}`, () => {
      const renderer = new SpaceRenderer(null);
      for (let i = 0; i < 10; i++) step(renderer, snap({}), 0.016);
      renderer.render(snap({}), { cameraMode, myShipTeam: 'alpha', dt: 0.016 });
      const c = renderer.waveMotionFx.charges.get('alpha');
      expect(c).toBeDefined();
      expect(c.group.visible).toBe(false);
      if (c.light) expect(c.light.intensity).toBe(0);
    });
  }

  it("keeps the own ship's charge glow visible in the spectator view", () => {
    const renderer = new SpaceRenderer(null);
    for (let i = 0; i < 10; i++) step(renderer, snap({}), 0.016);
    renderer.render(snap({}), { cameraMode: 'spectator', myShipTeam: 'alpha', dt: 0.016 });
    const c = renderer.waveMotionFx.charges.get('alpha');
    expect(c.group.visible).toBe(true);
  });

  it("keeps the enemy's charge glow visible in the own helm POV", () => {
    const renderer = new SpaceRenderer(null);
    const ships = () => ({
      alpha: makeShip('alpha', 'frigate'),
      omega: makeShip('omega', 'dreadnought', { weapons: { chargeProgress: 0.6, charging: true } }),
    });
    for (let i = 0; i < 10; i++) renderer.render(makeSnapshot({ ships: ships() }), { cameraMode: 'helm_pov', myShipTeam: 'alpha', dt: 0.016 });
    const c = renderer.waveMotionFx.charges.get('omega');
    expect(c).toBeDefined();
    expect(c.group.visible).toBe(true);
  });
});
