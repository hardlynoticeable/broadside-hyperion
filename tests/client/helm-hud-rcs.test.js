/**
 * BROADSIDE HYPERION — Helm flight HUD, RCS top-down diagram & RCS fault alert tests.
 *
 * Covers the pure helpers (getRcsJetStatus, getManeuverJets, computeHudLadderTransform),
 * the headless-safe canvas drawing (drawFlightHud), the updateHUD DOM wiring, the
 * rising-edge fault alert and SoundSynth.playRcsFaultAlert. Sample data is made up.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import {
  HelmController,
  HUD_PX_PER_DEG,
  RCS_JET_HEALTHY_THRESHOLD,
  computeHudLadderTransform,
  drawFlightHud,
  getRcsJetStatus,
  getManeuverJets,
} from '../../public/js/controls-helm.js';
import { SoundSynth } from '../../public/js/main.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, '../../public');

const EMOJI_PATTERN = /\p{Extended_Pictographic}/u;

const NOZZLE_KEYS = [
  'bowPort', 'bowStarboard', 'sternPort', 'sternStarboard', 'dorsalRoll', 'ventralRoll',
  'bowDorsal', 'bowVentral', 'sternDorsal', 'sternVentral',
];
const LIGHT_IDS = {
  bowPort: 'rcs-bowPort',
  bowStarboard: 'rcs-bowStarboard',
  sternPort: 'rcs-sternPort',
  sternStarboard: 'rcs-sternStarboard',
  dorsalRoll: 'rcs-dorsalRoll',
  ventralRoll: 'rcs-ventralRoll',
  bowDorsal: 'rcs-bow-dorsal',
  bowVentral: 'rcs-bow-ventral',
  sternDorsal: 'rcs-stern-dorsal',
  sternVentral: 'rcs-stern-ventral',
};

function healthyThrusters(overrides = {}) {
  const t = {};
  for (const k of NOZZLE_KEYS) t[k] = { health: 100, powered: true, throttle: 0, isFiring: false };
  return { ...t, ...overrides };
}

function makeShip(overrides = {}) {
  return {
    vel: { x: 0, y: 0, z: 50 },
    angle: 0,
    omega: 0,
    pitch: 0,
    rollAngle: 0,
    rollOmega: 0,
    pos: { x: 0, y: 0, z: 120 },
    mainDrive: { throttle: 0.4, health: 100, powered: true },
    thrusters: healthyThrusters(),
    ...overrides,
  };
}

describe('getRcsJetStatus', () => {
  it('classifies health and power', () => {
    expect(RCS_JET_HEALTHY_THRESHOLD).toBe(75);
    expect(getRcsJetStatus({ health: 100 })).toBe('nominal');
    expect(getRcsJetStatus({ health: 75 })).toBe('nominal');
    expect(getRcsJetStatus({ health: 74 })).toBe('damaged');
    expect(getRcsJetStatus({ health: 1 })).toBe('damaged');
    expect(getRcsJetStatus({ health: 0 })).toBe('offline');
    expect(getRcsJetStatus({ health: 100, powered: false })).toBe('offline');
    expect(getRcsJetStatus({ health: 100 }, 0)).toBe('offline');
    expect(getRcsJetStatus(undefined)).toBe('offline');
  });
});

describe('getManeuverJets', () => {
  const sorted = (a) => [...a].sort();

  it('maps each axis and sign to the nozzles RigidBody.commandPilot uses', () => {
    expect(sorted(getManeuverJets({ turn: 1 }))).toEqual(['bowPort', 'sternStarboard']);
    expect(sorted(getManeuverJets({ turn: -1 }))).toEqual(['bowStarboard', 'sternPort']);
    expect(sorted(getManeuverJets({ strafe: 1 }))).toEqual(['bowPort', 'sternPort']);
    expect(sorted(getManeuverJets({ strafe: -1 }))).toEqual(['bowStarboard', 'sternStarboard']);
    expect(sorted(getManeuverJets({ pitch: 1 }))).toEqual(['bowVentral', 'sternDorsal']);
    expect(sorted(getManeuverJets({ pitch: -1 }))).toEqual(['bowDorsal', 'sternVentral']);
    expect(getManeuverJets({ roll: 1 })).toEqual(['dorsalRoll']);
    expect(getManeuverJets({ roll: -1 })).toEqual(['ventralRoll']);
    expect(sorted(getManeuverJets({ rcsForward: 1 })))
      .toEqual(['bowPort', 'bowStarboard', 'sternPort', 'sternStarboard']);
    expect(sorted(getManeuverJets({ rcsForward: -1 })))
      .toEqual(['bowPort', 'bowStarboard', 'sternPort', 'sternStarboard']);
  });

  it('deduplicates combined turn and strafe', () => {
    const jets = getManeuverJets({ turn: 1, strafe: 1 });
    expect(new Set(jets).size).toBe(jets.length);
    expect(sorted(jets)).toEqual(['bowPort', 'sternPort', 'sternStarboard']);
  });

  it('selects the opposing roll jet for stopRoll based on roll direction', () => {
    expect(getManeuverJets({ stopRoll: true }, { rollOmega: 0.5 })).toEqual(['ventralRoll']);
    expect(getManeuverJets({ stopRoll: true }, { rollOmega: -0.5 })).toEqual(['dorsalRoll']);
    expect(getManeuverJets({ stopRoll: true }, { rollOmega: 0 })).toEqual([]);
  });

  it('returns nothing for zero input', () => {
    expect(getManeuverJets({ turn: 0, strafe: 0, pitch: 0, roll: 0, rcsForward: 0 })).toEqual([]);
    expect(getManeuverJets({})).toEqual([]);
  });
});

describe('computeHudLadderTransform', () => {
  it('shifts the ladder down for nose-up pitch and counter-rotates with roll', () => {
    expect(HUD_PX_PER_DEG).toBe(4);
    expect(computeHudLadderTransform((10 * Math.PI) / 180, 0).offsetY).toBeCloseTo(40, 6);
    expect(computeHudLadderTransform((-5 * Math.PI) / 180, 0).offsetY).toBeCloseTo(-20, 6);
    expect(computeHudLadderTransform(0, 0.3).rotation).toBeCloseTo(-0.3, 10);
  });
});

function createRecordingCtx({ withLineDash = true } = {}) {
  const calls = [];
  const ctx = {};
  const names = [
    'save', 'restore', 'translate', 'rotate', 'beginPath', 'moveTo', 'lineTo', 'arc',
    'stroke', 'fill', 'fillText', 'rect', 'clip', 'clearRect', 'closePath',
  ];
  for (const n of names) {
    ctx[n] = vi.fn((...args) => { calls.push([n, ...args]); });
  }
  if (withLineDash) ctx.setLineDash = vi.fn();
  return { ctx, calls };
}

describe('drawFlightHud', () => {
  it('draws with balanced save/restore and a heading label', () => {
    const { ctx, calls } = createRecordingCtx();
    const ship = makeShip({ angle: (45 * Math.PI) / 180, pitch: 0.1, rollAngle: 0.4 });
    expect(() => drawFlightHud(ctx, 440, 220, ship)).not.toThrow();
    expect(ctx.save.mock.calls.length).toBe(ctx.restore.mock.calls.length);
    expect(ctx.save.mock.calls.length).toBeGreaterThan(0);
    const labels = calls.filter((c) => c[0] === 'fillText').map((c) => c[1]);
    expect(labels).toContain('030');
    expect(labels).toContain('060');
  });

  it('tolerates a context without setLineDash and a missing ship', () => {
    const { ctx } = createRecordingCtx({ withLineDash: false });
    expect(() => drawFlightHud(ctx, 440, 220, makeShip())).not.toThrow();
    expect(() => drawFlightHud(ctx, 440, 220, null)).not.toThrow();
    expect(ctx.save.mock.calls.length).toBe(ctx.restore.mock.calls.length);
  });
});

function makeDom(extraIds = []) {
  const elements = new Map();
  const makeEl = (id) => {
    const attrs = {};
    const el = {
      id,
      textContent: '',
      disabled: false,
      dataset: {},
      style: {},
      classList: {
        _c: new Set(),
        add(...cs) { cs.forEach((c) => this._c.add(c)); },
        remove(...cs) { cs.forEach((c) => this._c.delete(c)); },
        contains(c) { return this._c.has(c); },
      },
      setAttribute(k, v) { attrs[k] = v; },
      getAttribute(k) { return attrs[k]; },
      querySelector: () => null,
    };
    elements.set(id, el);
    return el;
  };
  [
    'helm-speed', 'helm-heading', 'helm-omega', 'helm-roll-telemetry', 'helm-pitch', 'helm-alt',
    'helm-throttle', 'helm-throttle-value', 'helm-throttle-slider', 'helm-throttle-panel',
    ...Object.values(LIGHT_IDS),
    ...extraIds,
  ].forEach(makeEl);
  return {
    elements,
    makeEl,
    doc: {
      getElementById: (id) => elements.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
    },
  };
}

describe('HelmController.updateHUD flight HUD and RCS lights', () => {
  const origDoc = globalThis.document;
  afterEach(() => {
    globalThis.document = origDoc;
  });

  it('colours each light by jet status and never writes text', () => {
    const { elements, doc } = makeDom();
    globalThis.document = doc;
    const helm = new HelmController({ send: () => {} });
    const ship = makeShip({
      thrusters: healthyThrusters({
        bowPort: { health: 40, powered: true },
        sternPort: { health: 0, powered: true },
        bowStarboard: { health: 100, powered: false },
        dorsalRoll: { health: 100, powered: true, isFiring: true },
        ventralRoll: { health: 100, powered: true, throttle: 0.5 },
      }),
    });
    helm.updateHUD(ship);

    const cls = (key) => elements.get(LIGHT_IDS[key]).classList;
    expect(cls('bowPort').contains('damaged')).toBe(true);
    expect(cls('bowPort').contains('nominal')).toBe(false);
    expect(cls('sternPort').contains('offline')).toBe(true);
    expect(cls('bowStarboard').contains('offline')).toBe(true);
    expect(cls('sternStarboard').contains('nominal')).toBe(true);
    expect(cls('dorsalRoll').contains('firing')).toBe(true);
    expect(cls('dorsalRoll').contains('nominal')).toBe(true);
    expect(cls('ventralRoll').contains('firing')).toBe(true);
    expect(cls('bowDorsal').contains('firing')).toBe(false);
    expect(elements.get('rcs-bowPort').getAttribute('data-status')).toBe('damaged');
    expect(elements.get('rcs-sternPort').getAttribute('data-status')).toBe('offline');
    // kebab-case ids resolve too
    expect(cls('sternVentral').contains('nominal')).toBe(true);

    for (const id of Object.values(LIGHT_IDS)) {
      expect(elements.get(id).textContent).toBe('');
    }
    // A firing jet that is offline must not glow
    helm.updateHUD(makeShip({ thrusters: healthyThrusters({ bowPort: { health: 0, powered: true, isFiring: true } }) }));
    expect(cls('bowPort').contains('firing')).toBe(false);
    helm.destroy();
  });

  it('turns every light offline when the rcs_thrusters system has no power', () => {
    const { elements, doc } = makeDom();
    globalThis.document = doc;
    const helm = new HelmController({ send: () => {} });
    helm.updateHUD(makeShip({ powerMap: { rcs_thrusters: 0 } }));
    for (const id of Object.values(LIGHT_IDS)) {
      expect(elements.get(id).classList.contains('offline')).toBe(true);
    }
    helm.destroy();
  });

  it('keeps the telemetry text formats on the HUD readouts', () => {
    const { elements, doc } = makeDom();
    globalThis.document = doc;
    const helm = new HelmController({ send: () => {} });
    helm.updateHUD(makeShip({ angle: (45 * Math.PI) / 180, rollAngle: 0.2, rollOmega: 0.1, pitch: (5 * Math.PI) / 180 }));
    expect(elements.get('helm-speed').textContent).toBe('50.0 m/s');
    expect(elements.get('helm-heading').textContent).toBe('045.0°');
    expect(elements.get('helm-omega').textContent).toBe('0.000 rad/s');
    expect(elements.get('helm-roll-telemetry').textContent).toBe('11.5° (0.10 rad/s)');
    expect(elements.get('helm-pitch').textContent).toBe('+5.0°');
    expect(elements.get('helm-alt').textContent).toBe('+120m');
    expect(elements.get('helm-throttle').textContent).toBe('40%');
    helm.updateHUD(makeShip({ rollAngle: Math.PI }));
    expect(elements.get('helm-roll-telemetry').textContent).toContain('[INVERTED]');
    helm.destroy();
  });

  it('does not throw when the HUD canvas is missing or lacks getContext', () => {
    const { doc, makeEl } = makeDom();
    globalThis.document = doc;
    const helm = new HelmController({ send: () => {} });
    expect(() => helm.updateHUD(makeShip())).not.toThrow();

    makeEl('helm-hud-canvas');
    expect(() => helm.updateHUD(makeShip())).not.toThrow();
    helm.destroy();
  });

  it('draws on the HUD canvas when a 2D context is available', () => {
    const { doc, makeEl } = makeDom();
    globalThis.document = doc;
    const { ctx } = createRecordingCtx();
    const canvas = makeEl('helm-hud-canvas');
    canvas.width = 440;
    canvas.height = 220;
    canvas.getContext = vi.fn(() => ctx);
    const helm = new HelmController({ send: () => {} });
    helm.updateHUD(makeShip());
    expect(canvas.getContext).toHaveBeenCalledWith('2d');
    expect(ctx.fillText).toHaveBeenCalled();
    expect(ctx.save.mock.calls.length).toBe(ctx.restore.mock.calls.length);

    canvas.getContext = vi.fn(() => null);
    expect(() => helm.updateHUD(makeShip())).not.toThrow();
    helm.destroy();
  });
});

describe('HelmController RCS fault alert', () => {
  function makeHelm(shipOverrides = {}) {
    const sound = { playRcsFaultAlert: vi.fn(), playRcsHiss: vi.fn(), playConduitClick: vi.fn() };
    const sent = [];
    const helm = new HelmController({ send: (m) => sent.push(m), sound });
    let t = 10000;
    helm._now = () => t;
    helm._lastShip = makeShip({
      thrusters: healthyThrusters({ bowPort: { health: 40, powered: true } }),
      ...shipOverrides,
    });
    return { helm, sound, sent, advance: (ms) => { t += ms; } };
  }

  it('plays once on a rising edge and not while the input is held', () => {
    const { helm, sound, advance } = makeHelm();
    helm.state.turn = 1;
    helm.emitHelmInput();
    expect(sound.playRcsFaultAlert).toHaveBeenCalledTimes(1);

    advance(50);
    helm.emitHelmInput();
    advance(2000);
    helm.emitHelmInput();
    expect(sound.playRcsFaultAlert).toHaveBeenCalledTimes(1);
  });

  it('respects the 1200 ms cooldown after release and re-press', () => {
    const { helm, sound, advance } = makeHelm();
    helm.state.turn = 1;
    helm.emitHelmInput();
    helm.state.turn = 0;
    helm.emitHelmInput();
    advance(500);
    helm.state.turn = 1;
    helm.emitHelmInput();
    expect(sound.playRcsFaultAlert).toHaveBeenCalledTimes(1);

    helm.state.turn = 0;
    helm.emitHelmInput();
    advance(1300);
    helm.state.turn = 1;
    helm.emitHelmInput();
    expect(sound.playRcsFaultAlert).toHaveBeenCalledTimes(2);
  });

  it('stays silent when only healthy jets are used', () => {
    const { helm, sound } = makeHelm();
    helm.state.turn = -1; // bowStarboard + sternPort are healthy
    helm.emitHelmInput();
    expect(sound.playRcsFaultAlert).not.toHaveBeenCalled();
  });

  it('alerts for a red (health 0) jet', () => {
    const { helm, sound } = makeHelm({
      thrusters: healthyThrusters({ bowStarboard: { health: 0, powered: true } }),
    });
    helm.state.turn = -1;
    helm.emitHelmInput();
    expect(sound.playRcsFaultAlert).toHaveBeenCalledTimes(1);
  });

  it('is suppressed with no ship and during hyperspace Stage-0', () => {
    const { helm, sound } = makeHelm();
    helm.state.turn = 1;
    helm._lastShip = null;
    helm.emitHelmInput();
    expect(sound.playRcsFaultAlert).not.toHaveBeenCalled();

    helm._lastShip = makeShip({
      thrusters: healthyThrusters({ bowPort: { health: 40, powered: true } }),
      hyperspace: { state: 'rebooting', rebootTimer: 1.0, stage1Sec: 4.0 },
    });
    helm.emitHelmInput();
    expect(sound.playRcsFaultAlert).not.toHaveBeenCalled();
  });

  it('alerts when Stop Roll needs a damaged opposing roll jet', () => {
    const { helm, sound } = makeHelm({
      rollOmega: 0.6,
      thrusters: healthyThrusters({ ventralRoll: { health: 30, powered: true } }),
    });
    helm.stopRoll();
    expect(sound.playRcsFaultAlert).toHaveBeenCalledTimes(1);
  });

  it('does not alert for SAS or auto-orient commands', () => {
    const { helm, sound } = makeHelm();
    helm.emitHelmInput({ toggleSas: true });
    helm.emitHelmInput({ toggleAutoOrient: 'prograde', turn: 0, pitch: 0 });
    expect(sound.playRcsFaultAlert).not.toHaveBeenCalled();
  });
});

describe('SoundSynth.playRcsFaultAlert', () => {
  function createCtx() {
    const param = () => ({
      value: 0,
      setValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(),
      setTargetAtTime: vi.fn(),
    });
    const created = [];
    const makeNode = (kind) => {
      const node = {
        kind, type: '', frequency: param(), gain: param(),
        connect: vi.fn(), start: vi.fn(), stop: vi.fn(),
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
    };
    return { ctx, created };
  }

  it('returns false when muted or without an audio context', () => {
    const { ctx } = createCtx();
    const muted = new SoundSynth();
    muted.ctx = ctx;
    muted.muted = true;
    expect(muted.playRcsFaultAlert()).toBe(false);

    const none = new SoundSynth();
    expect(none.playRcsFaultAlert()).toBe(false);
  });

  it('returns true, stays quiet and short, and reaches the destination', () => {
    const { ctx, created } = createCtx();
    const sound = new SoundSynth();
    sound.ctx = ctx;
    sound.unlocked = true;
    expect(sound.playRcsFaultAlert()).toBe(true);

    const reaches = (node, seen = new Set()) => {
      if (node === ctx.destination) return true;
      if (!node || seen.has(node)) return false;
      seen.add(node);
      return node.connect.mock.calls.some(([t]) => reaches(t, seen));
    };
    const oscs = created.filter((n) => n.kind === 'osc');
    expect(oscs.length).toBeGreaterThan(0);
    for (const o of oscs) {
      expect(reaches(o)).toBe(true);
      expect(o.start).toHaveBeenCalled();
      expect(o.stop).toHaveBeenCalled();
      expect(o.stop.mock.calls[0][0]).toBeLessThan(0.3);
    }
    const peaks = created
      .filter((n) => n.kind === 'gain')
      .flatMap((n) => [...n.gain.setValueAtTime.mock.calls, ...n.gain.linearRampToValueAtTime.mock.calls].map((c) => c[0]));
    expect(Math.max(...peaks)).toBeLessThanOrEqual(0.08);
  });

  it('never throws when the context fails', () => {
    const sound = new SoundSynth();
    sound.ctx = { currentTime: 0, state: 'running', createOscillator: () => { throw new Error('boom'); } };
    expect(sound.playRcsFaultAlert()).toBe(false);
  });
});

describe('Helm HUD and RCS diagram markup', () => {
  const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(publicDir, 'css/style.css'), 'utf8');

  it('contains the flight HUD, canvas and all telemetry ids', () => {
    expect(html).toContain('id="helm-flight-hud"');
    expect(html).toContain('id="helm-hud-canvas"');
    for (const id of ['helm-speed', 'helm-heading', 'helm-omega', 'helm-roll-telemetry', 'helm-pitch', 'helm-alt', 'helm-throttle']) {
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).not.toContain('KINEMATIC TELEMETRY');
  });

  it('contains the RCS diagram with 10 light circles and no percentage text spans', () => {
    expect(html).toContain('id="rcs-ship-diagram"');
    for (const id of Object.values(LIGHT_IDS)) {
      expect(html).toMatch(new RegExp(`<circle id="${id}" class="rcs-light nominal"`));
    }
    expect(html).not.toContain('class="rcs-state"');
    expect(html).not.toContain('rcs-pill');
  });

  it('uses the new CSS layout and drops the obsolete rules', () => {
    expect(css).toMatch(/\.rcs-panel\s*\{[^}]*top:\s*16px;[^}]*left:\s*16px/);
    expect(css).toMatch(/\.helm-flight-hud\s*\{[^}]*top:\s*calc\(50% - 128px\)/);
    expect(css).toMatch(/\.rcs-light\.damaged\s*\{[^}]*#facc15/);
    expect(css).toMatch(/\.rcs-light\.offline\s*\{[^}]*#ef4444/);
    expect(css).not.toContain('.telemetry-top-left');
    expect(css).not.toContain('.rcs-pill');
    expect(css).not.toContain('.rcs-grid');
  });

  it('contains no emojis in the changed sources', () => {
    for (const f of ['index.html', 'css/style.css', 'js/controls-helm.js', 'js/main.js']) {
      const text = fs.readFileSync(path.join(publicDir, f), 'utf8');
      expect(EMOJI_PATTERN.test(text)).toBe(false);
    }
  });
});
