import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { evaluateRailgunThreat } from '../../public/js/threat-warning.js';
import { HelmController, getManeuverJets } from '../../public/js/controls-helm.js';
import { BroadsideClient, SoundSynth } from '../../public/js/main.js';
import { computeTargetLeadAim } from '../../public/js/gunnery-targeting.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');
const publicDir = path.join(rootDir, 'public');
const EMOJI_PATTERN = /\p{Extended_Pictographic}/u;

function createMockElement(tag = 'div', id = '') {
  const classes = new Set();
  const listeners = new Map();
  const children = new Map();
  const btnMain = { textContent: '', classList: { add: vi.fn(), remove: vi.fn(), contains: vi.fn(() => false) } };
  const btnSub = { textContent: '' };
  children.set('.btn-main', btnMain);
  children.set('.btn-sub', btnSub);

  return {
    tagName: tag.toUpperCase(),
    id,
    textContent: '',
    value: '0',
    disabled: false,
    dataset: {},
    style: { setProperty: vi.fn() },
    classList: {
      add: (...cs) => cs.forEach((c) => classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      toggle: (c, force) => (force ? classes.add(c) : classes.delete(c)),
      contains: (c) => classes.has(c),
    },
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    removeEventListener: (ev, fn) => {
      const arr = listeners.get(ev);
      if (arr) {
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      }
    },
    dispatch: (ev, eventObj = {}) => {
      const payload = { preventDefault: vi.fn(), stopPropagation: vi.fn(), ...eventObj };
      for (const fn of listeners.get(ev) || []) fn(payload);
      return payload;
    },
    querySelector: (sel) => children.get(sel) || null,
    setAttribute: vi.fn(),
    blur: vi.fn(),
  };
}

function createAudioMock() {
  const createdOscs = [];
  const createdFilters = [];
  const createdGains = [];
  const ctx = {
    currentTime: 10.0,
    state: 'running',
    destination: {},
    resume: vi.fn(),
    createOscillator: vi.fn(() => {
      const osc = {
        type: 'sine',
        frequency: { setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() },
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
      createdOscs.push(osc);
      return osc;
    }),
    createGain: vi.fn(() => {
      const g = {
        gain: { value: 1, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
        connect: vi.fn(),
      };
      createdGains.push(g);
      return g;
    }),
    createBiquadFilter: vi.fn(() => {
      const f = {
        type: 'lowpass',
        frequency: { setValueAtTime: vi.fn() },
        connect: vi.fn(),
      };
      createdFilters.push(f);
      return f;
    }),
  };
  return { ctx, createdOscs, createdFilters, createdGains };
}

describe('Helm Railgun Threat Warning, Audio RWR, Heave & Auto-Dodge UI', () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;

  afterEach(() => {
    globalThis.document = origDoc;
    globalThis.window = origWin;
  });

  describe('1. Pure evaluateRailgunThreat Escalation & Gating', () => {
    const makeShip = (overrides = {}) => ({
      pos: { x: 0, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      angle: 0,
      pitch: 0,
      hullHp: 1000,
      destroyed: false,
      sensorsOnline: true,
      targetAvailable: true,
      weaponsOnline: true,
      weapons: { charging: false, chargeProgress: 0, railgunHealth: 100 },
      ...overrides,
    });

    it('stays inactive during non-playing states, replay, idle/broken/jammed/out-of-range enemy railguns, or nebula/sensor loss', () => {
      const myShip = makeShip({ pos: { x: 2000, y: 0, z: 0 } });
      const enemy = makeShip({
        hullClass: 'dreadnought',
        pos: { x: 0, y: 0, z: 0 },
        weapons: { charging: true, chargeProgress: 0.5, railgunHealth: 100, mainGun: { fixed: true } },
      });

      expect(evaluateRailgunThreat(myShip, enemy, { state: 'lobby', replayActive: false }).active).toBe(false);
      expect(evaluateRailgunThreat(myShip, enemy, { state: 'playing', replayActive: true }).active).toBe(false);
      expect(evaluateRailgunThreat(makeShip({ pos: myShip.pos, sensorsOnline: false }), enemy, { state: 'playing', replayActive: false }).active).toBe(false);
      expect(evaluateRailgunThreat(makeShip({ pos: myShip.pos, inNebula: true }), enemy, { state: 'playing', replayActive: false }).active).toBe(false);
      expect(evaluateRailgunThreat(myShip, { ...enemy, weaponsOnline: false }, { state: 'playing', replayActive: false }).active).toBe(false);
      expect(evaluateRailgunThreat(myShip, { ...enemy, weapons: { ...enemy.weapons, railgunHealth: 0 } }, { state: 'playing', replayActive: false }).active).toBe(false);
      expect(evaluateRailgunThreat(myShip, { ...enemy, weapons: { ...enemy.weapons, railgunJammed: true } }, { state: 'playing', replayActive: false }).active).toBe(false);
      expect(evaluateRailgunThreat(myShip, { ...enemy, weapons: { charging: false, chargeProgress: 0 } }, { state: 'playing', replayActive: false }).active).toBe(false);

      // Range cutoff: 5000m > Frigate 4500m, whereas 6000m <= Dreadnought 6750m
      const farFrigate = makeShip({ hullClass: 'frigate', weapons: { charging: true, chargeProgress: 0.6, railgunHealth: 100 } });
      expect(evaluateRailgunThreat(makeShip({ pos: { x: 5000, y: 0, z: 0 } }), farFrigate, { state: 'playing', replayActive: false }).active).toBe(false);
      expect(evaluateRailgunThreat(makeShip({ pos: { x: 6000, y: 0, z: 0 } }), enemy, { state: 'playing', replayActive: false }).active).toBe(true);
      expect(evaluateRailgunThreat(makeShip({ pos: { x: 7000, y: 0, z: 0 } }), enemy, { state: 'playing', replayActive: false }).active).toBe(false);
    });

    it('escalates toneHz and harmonicMix as charge increases and peaks when armed', () => {
      const myShip = makeShip({ pos: { x: 2000, y: 0, z: 0 } });
      const snap = { state: 'playing', replayActive: false };

      const t20 = evaluateRailgunThreat(myShip, makeShip({
        hullClass: 'dreadnought',
        weapons: { charging: true, chargeProgress: 0.2, mainGun: { fixed: true } },
      }), snap);
      const t85 = evaluateRailgunThreat(myShip, makeShip({
        hullClass: 'dreadnought',
        weapons: { charging: true, chargeProgress: 0.85, mainGun: { fixed: true } },
      }), snap);
      const tArmed = evaluateRailgunThreat(myShip, makeShip({
        hullClass: 'dreadnought',
        weapons: { charging: false, chargeProgress: 1.0, mainGun: { fixed: true } },
      }), snap);

      expect(t20.toneHz).toBeLessThan(t85.toneHz);
      expect(t85.toneHz).toBeLessThan(tArmed.toneHz);
      expect(t20.harmonicMix).toBeLessThan(t85.harmonicMix);
      expect(t85.harmonicMix).toBeLessThan(tArmed.harmonicMix);
      expect(tArmed.armed).toBe(true);
    });

    it('shortens beepIntervalMs as enemy gun moves into our direct LOS or 900 m/s lead sights and separates Dreadnought bow vs Frigate turret aim', () => {
      const myShip = makeShip({ pos: { x: 2000, y: 0, z: 0 } });
      const snap = { state: 'playing', replayActive: false };

      const wide = evaluateRailgunThreat(myShip, makeShip({
        hullClass: 'dreadnought',
        angle: Math.PI / 3, // 60 deg off
        weapons: { charging: true, chargeProgress: 0.6, railgunAngle: 0, mainGun: { fixed: true } }, // Dreadnought ignores turret field
      }), snap);
      const near = evaluateRailgunThreat(myShip, makeShip({
        hullClass: 'dreadnought',
        angle: (12 * Math.PI) / 180,
        weapons: { charging: true, chargeProgress: 0.6, mainGun: { fixed: true } },
      }), snap);
      const deadOn = evaluateRailgunThreat(myShip, makeShip({
        hullClass: 'dreadnought',
        angle: 0,
        weapons: { charging: true, chargeProgress: 0.6, mainGun: { fixed: true } },
      }), snap);

      expect(wide.sightErrDeg).toBeCloseTo(60, 0);
      expect(wide.beepIntervalMs).toBeGreaterThan(near.beepIntervalMs);
      expect(near.beepIntervalMs).toBeGreaterThan(deadOn.beepIntervalMs);
      expect(deadOn.inSights).toBe(true);
      expect(deadOn.beepIntervalMs).toBeLessThanOrEqual(110);

      // Lead-vector threat: target moving perpendicular at 140 m/s; enemy aiming at exact lead point triggers inSights
      const movingTarget = makeShip({ pos: { x: 2500, y: 0, z: 500 }, vel: { x: 0, y: 140, z: 0 } });
      const frigate = makeShip({ hullClass: 'frigate', angle: Math.PI, weapons: { charging: true, chargeProgress: 0.7 } });
      const lead = computeTargetLeadAim(frigate.pos, frigate.vel, movingTarget.pos, movingTarget.vel, 900, true);
      frigate.weapons.railgunAngle = lead.aimAngle;
      frigate.weapons.railgunPitch = lead.aimPitch;

      const leadThreat = evaluateRailgunThreat(movingTarget, frigate, snap);
      expect(leadThreat.active).toBe(true);
      expect(leadThreat.inSights).toBe(true);
      expect(leadThreat.sightErrDeg).toBeLessThan(1.0);
    });
  });

  describe('2. SoundSynth & BroadsideClient Helm-Only RWR Gating', () => {
    it('plays EnemyRailgunWarningBeep cleanly with filter + harmonic and gracefully handles mocks without createBiquadFilter', () => {
      const synth = new SoundSynth();
      const fullMock = createAudioMock();
      synth.ctx = fullMock.ctx;

      const okLow = synth.playEnemyRailgunWarningBeep({
        active: true, chargeProgress: 0.1, armed: false, toneHz: 580, harmonicMix: 0, beepDurationSec: 0.06, gain: 0.08,
      });
      expect(okLow).toBe(true);
      expect(fullMock.createdOscs).toHaveLength(1);
      expect(fullMock.createdFilters).toHaveLength(1);

      const okHigh = synth.playEnemyRailgunWarningBeep({
        active: true, chargeProgress: 1.0, armed: true, toneHz: 1360, harmonicMix: 1.0, beepDurationSec: 0.045, gain: 0.2,
      });
      expect(okHigh).toBe(true);
      expect(fullMock.createdOscs).toHaveLength(3); // +2 (core + sawtooth harmonic)

      const bareMock = createAudioMock();
      delete bareMock.ctx.createBiquadFilter;
      synth.ctx = bareMock.ctx;
      expect(synth.playEnemyRailgunWarningBeep({
        active: true, chargeProgress: 0.9, armed: false, toneHz: 1100, harmonicMix: 0.8, beepDurationSec: 0.05, gain: 0.14,
      })).toBe(true);
    });

    it('fires threat warning beeps on Helm seat cadence only and silences on Weapons/Engineer switch', () => {
      const playEnemyRailgunWarningBeep = vi.fn(() => true);
      const client = Object.create(BroadsideClient.prototype);
      client.team = 'alpha';
      client.station = 'helm';
      client.sound = { playEnemyRailgunWarningBeep, stopIonScrambleKlaxon: vi.fn() };
      client.isConfirmedUnseated = () => false;
      client._isLobbyOpen = () => false;
      client._isBattleEndedOrReplay = () => false;
      client.weapons = null;

      const snap = {
        state: 'playing',
        replayActive: false,
        ships: {
          alpha: { pos: { x: 1800, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, sensorsOnline: true, targetAvailable: true },
          omega: {
            hullClass: 'dreadnought',
            pos: { x: 0, y: 0, z: 0 },
            vel: { x: 0, y: 0, z: 0 },
            angle: 0,
            pitch: 0,
            weaponsOnline: true,
            weapons: { charging: true, chargeProgress: 0.8, mainGun: { fixed: true } },
          },
        },
      };

      // Fires immediately on first active Helm update at t=1000
      client.updateHelmThreatWarning(snap.ships.alpha, snap.ships.omega, snap, 1000);
      expect(playEnemyRailgunWarningBeep).toHaveBeenCalledTimes(1);

      // Too soon (t=1050 < 1095ms) -> no second beep yet
      expect(client.driveHelmThreatBeep(1050)).toBe(false);
      // Interval elapsed (t=1110) -> fires second beep
      expect(client.driveHelmThreatBeep(1110)).toBe(true);
      expect(playEnemyRailgunWarningBeep).toHaveBeenCalledTimes(2);

      // Switching away to Weapons clears active threat and suppresses beeps
      client.switchStation('weapons', false);
      expect(client.driveHelmThreatBeep(2000)).toBe(false);
      client.updateHelmThreatWarning(snap.ships.alpha, snap.ships.omega, snap, 2500);
      expect(playEnemyRailgunWarningBeep).toHaveBeenCalledTimes(2);
    });
  });

  describe('3. HelmController Heave, Auto-Dodge Button/Hotkey & Threat Pill UI', () => {
    it('maps KeyF/KeyC to heave and ventral/dorsal maneuver jets and triggers Auto-Dodge via #btn-auto-dodge and Digit5', () => {
      const elements = new Map();
      for (const id of [
        'btn-auto-dodge', 'helm-railgun-threat', 'helm-railgun-threat-label', 'helm-railgun-threat-detail',
        'helm-enemy-vector', 'helm-enemy-status', 'helm-enemy-arrow', 'helm-enemy-bearing', 'helm-enemy-velocity',
        'btn-toggle-sas', 'btn-turn-and-burn', 'btn-hyperspace',
        'btn-orient-prograde', 'btn-orient-retrograde', 'btn-orient-target', 'btn-orient-anti-target',
        'btn-orient-port-enemy', 'btn-orient-starboard-enemy',
      ]) {
        elements.set(id, createMockElement('div', id));
      }

      const winListeners = new Map();
      globalThis.document = {
        activeElement: null,
        getElementById: (id) => elements.get(id) || null,
        querySelector: () => null,
        querySelectorAll: () => [],
      };
      globalThis.window = {
        addEventListener: (ev, fn) => {
          if (!winListeners.has(ev)) winListeners.set(ev, []);
          winListeners.get(ev).push(fn);
        },
        removeEventListener: vi.fn(),
      };

      expect(getManeuverJets({ heave: 1 })).toEqual(['bowVentral', 'sternVentral']);
      expect(getManeuverJets({ heave: -1 })).toEqual(['bowDorsal', 'sternDorsal']);

      const sent = [];
      const conduitClick = vi.fn();
      const helm = new HelmController({
        send: (msg) => sent.push(msg),
        sound: { playConduitClick: conduitClick },
      });
      helm.bind();
      helm.setActive(true);

      // KeyF -> heave +1, KeyC -> heave -1
      helm.handleKeyDown({ code: 'KeyF', preventDefault: vi.fn(), target: null });
      expect(helm.state.heave).toBe(1.0);
      expect(sent.at(-1).heave).toBe(1.0);

      helm.handleKeyUp({ code: 'KeyF', target: null });
      helm.handleKeyDown({ code: 'KeyC', preventDefault: vi.fn(), target: null });
      expect(helm.state.heave).toBe(-1.0);
      helm.handleKeyUp({ code: 'KeyC', target: null });
      expect(helm.state.heave).toBe(0);

      // Click #btn-auto-dodge and press Digit5
      elements.get('btn-auto-dodge').dispatch('click');
      expect(sent.at(-1).toggleAutoDodge).toBe(true);
      expect(conduitClick).toHaveBeenCalledTimes(1);

      helm.handleKeyDown({ code: 'Digit5', preventDefault: vi.fn(), target: null });
      expect(sent.filter((m) => m.toggleAutoDodge)).toHaveLength(2);

      // Click & hotkeys for broadside enemy auto-orient wedges (Digit6/Numpad6, Digit7/Numpad7)
      elements.get('btn-orient-port-enemy').dispatch('click');
      expect(sent.at(-1).toggleAutoOrient).toBe('port_enemy');
      elements.get('btn-orient-starboard-enemy').dispatch('click');
      expect(sent.at(-1).toggleAutoOrient).toBe('starboard_enemy');

      helm.handleKeyDown({ code: 'Digit6', preventDefault: vi.fn(), target: null });
      expect(sent.at(-1).toggleAutoOrient).toBe('port_enemy');
      helm.handleKeyDown({ code: 'Numpad6', preventDefault: vi.fn(), target: null });
      expect(sent.at(-1).toggleAutoOrient).toBe('port_enemy');
      helm.handleKeyDown({ code: 'Digit7', preventDefault: vi.fn(), target: null });
      expect(sent.at(-1).toggleAutoOrient).toBe('starboard_enemy');
      helm.handleKeyDown({ code: 'Numpad7', preventDefault: vi.fn(), target: null });
      expect(sent.at(-1).toggleAutoOrient).toBe('starboard_enemy');

      // updateHUD syncs #btn-auto-dodge and #helm-railgun-threat banner
      helm.latestSnapshot = { state: 'playing', replayActive: false };
      helm.updateHUD(
        {
          pos: { x: 1800, y: 0, z: 0 },
          vel: { x: 0, y: 0, z: 0 },
          angle: 0,
          autoDodge: true,
          sasActive: true,
          powerMap: { rcs_thrusters: 1, main_drive: 1 },
          thrusters: { bowPort: { health: 100 } },
        },
        {
          hullClass: 'dreadnought',
          pos: { x: 0, y: 0, z: 0 },
          vel: { x: 0, y: 0, z: 0 },
          angle: 0,
          pitch: 0,
          weaponsOnline: true,
          weapons: { charging: true, chargeProgress: 1.0, mainGun: { fixed: true } },
        },
      );

      const adBtn = elements.get('btn-auto-dodge');
      expect(adBtn.classList.contains('active')).toBe(true);
      expect(adBtn.querySelector('.btn-main').textContent).toBe('EVADING (CANCEL)');

      const threatEl = elements.get('helm-railgun-threat');
      expect(threatEl.classList.contains('hidden')).toBe(false);
      expect(threatEl.classList.contains('in-sights')).toBe(true);
      expect(threatEl.classList.contains('armed')).toBe(true);
      expect(elements.get('helm-railgun-threat-label').textContent).toBe('WMG ARMED');

      // Disables Auto-Dodge button when all 10 thrusters are offline
      const deadThrusters = {};
      for (const k of ['bowPort', 'bowStarboard', 'sternPort', 'sternStarboard', 'dorsalRoll', 'ventralRoll', 'bowDorsal', 'bowVentral', 'sternDorsal', 'sternVentral']) {
        deadThrusters[k] = { health: 0 };
      }
      helm.updateHUD({ pos: { x: 1800, y: 0, z: 0 }, autoDodge: false, powerMap: { rcs_thrusters: 1 }, thrusters: deadThrusters }, null);
      expect(adBtn.disabled).toBe(true);
      expect(adBtn.classList.contains('disabled')).toBe(true);
      expect(threatEl.classList.contains('hidden')).toBe(true);
      expect(elements.get('btn-orient-port-enemy').classList.contains('alert-flash-red')).toBe(true);
      expect(elements.get('btn-orient-starboard-enemy').classList.contains('alert-flash-red')).toBe(true);

      // Broadside enemy wedges sync .active and disable under nebula / no-target / sensors-offline / systemsRestricted
      helm.updateHUD({
        pos: { x: 1800, y: 0, z: 0 },
        autoOrientMode: 'port_enemy',
        powerMap: { rcs_thrusters: 1 },
        thrusters: { bowPort: { health: 100 } },
      }, null);
      expect(elements.get('btn-orient-port-enemy').classList.contains('active')).toBe(true);
      expect(elements.get('btn-orient-port-enemy').disabled).toBe(false);
      expect(elements.get('btn-orient-port-enemy').classList.contains('alert-flash-red')).toBe(false);

      for (const flagPatch of [
        { inNebula: true },
        { targetAvailable: false },
        { sensorsOnline: false },
        { wormhole: { state: 'transit' } },
      ]) {
        helm.updateHUD({
          pos: { x: 1800, y: 0, z: 0 },
          autoOrientMode: 'starboard_enemy',
          powerMap: { rcs_thrusters: 1 },
          thrusters: { bowPort: { health: 100 } },
          ...flagPatch,
        }, null);
        expect(elements.get('btn-orient-starboard-enemy').classList.contains('active')).toBe(true);
        expect(elements.get('btn-orient-port-enemy').disabled).toBe(true);
        expect(elements.get('btn-orient-port-enemy').classList.contains('disabled')).toBe(true);
        expect(elements.get('btn-orient-starboard-enemy').disabled).toBe(true);
        expect(elements.get('btn-orient-starboard-enemy').classList.contains('disabled')).toBe(true);
      }
    });

    it('keeps all modified client/CSS/HTML/SW files free of emojis and caches threat-warning.js in sw.js', () => {
      const files = [
        'js/threat-warning.js',
        'js/controls-helm.js',
        'js/main.js',
        'js/controls-engineer.js',
        'index.html',
        'css/style.css',
        'sw.js',
      ];
      for (const rel of files) {
        const content = fs.readFileSync(path.join(publicDir, rel), 'utf8');
        expect(EMOJI_PATTERN.test(content), `${rel} contains emoji`).toBe(false);
      }
      const sw = fs.readFileSync(path.join(publicDir, 'sw.js'), 'utf8');
      expect(sw).toContain("'/js/threat-warning.js'");
    });
  });
});
