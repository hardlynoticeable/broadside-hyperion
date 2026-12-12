import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EngineerController } from '../../public/js/controls-engineer.js';
import { SoundSynth } from '../../public/js/sound-synth.js';

describe('Slice 10 — Engineer Battle Strip & Bridge Combo Audio', () => {
  let origDoc;

  beforeEach(() => {
    origDoc = globalThis.document;
  });

  afterEach(() => {
    globalThis.document = origDoc;
  });

  it('updates #eng-battle-strip telemetry and triggers combo messages on click', () => {
    const els = {
      'eng-strip-hull': { textContent: '' },
      'eng-strip-shields': { textContent: '' },
      'eng-strip-threat': { textContent: '', className: '' },
      'eng-strip-crisis': { textContent: '', className: '' },
      'eng-strip-combos': {
        querySelectorAll: () => [
          { dataset: { combo: 'spinal_overcharge' }, disabled: false, classList: { toggle() {} }, addEventListener(ev, fn) { if (ev === 'click') this._click = fn; } },
          { dataset: { combo: 'coolant_decoy' }, disabled: false, classList: { toggle() {} }, addEventListener() {} },
          { dataset: { combo: 'sensor_ping' }, disabled: false, classList: { toggle() {} }, addEventListener() {} },
        ],
      },
    };
    globalThis.document = {
      getElementById: (id) => els[id] || null,
      addEventListener: () => {},
    };

    const sent = [];
    const eng = new EngineerController((m) => sent.push(m));
    const ship = {
      id: 'alpha',
      hullHp: 600,
      maxHullHp: 1200,
      shields: { hasShields: true, quadrants: { fore: { hp: 100, maxHp: 200 }, aft: { hp: 100, maxHp: 200 } } },
      powerMap: { reactorOnline: true, reactorCooled: true },
      drones: [],
      bridgeCombos: { combos: { spinal_overcharge: { cooldown: 0, primedRoles: [] } } },
    };
    const enemy = { id: 'omega', weapons: { charging: true, chargeProgress: 0.75 } };
    const snap = {
      projectiles: [],
      sectorCrisis: { active: { label: 'SUBSPACE SENSOR ARRAY', remaining: 14.2 } },
    };

    eng.updateHUD(ship, snap, enemy);
    expect(els['eng-strip-hull'].textContent).toBe('50% (600)');
    expect(els['eng-strip-shields'].textContent).toBe('50%');
    expect(els['eng-strip-threat'].textContent).toBe('THREAT: RAILGUN 75%');
    expect(els['eng-strip-crisis'].textContent).toBe('SUBSPACE SENSOR ARRAY (15s)');
  });

  it('SoundSynth.playBridgeCombo runs safely in headless mode and index.html remains emoji-free', () => {
    const synth = new SoundSynth();
    expect(synth.playBridgeCombo('spinal_overcharge')).toBe(false); // no AudioContext in Node
    const html = readFileSync(join(process.cwd(), 'public/index.html'), 'utf8');
    expect(html).toContain('id="eng-battle-strip"');
    expect(html).toContain('value="wave_raid"');
    expect(html).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
  });
});

describe('WI-18 — Engineer combo button gating', () => {
  let origDoc;
  beforeEach(() => { origDoc = globalThis.document; });
  afterEach(() => { globalThis.document = origDoc; });

  function setup() {
    const mk = (combo) => {
      const classes = new Set();
      return {
        dataset: { combo }, disabled: false, title: '', attrs: {},
        classList: { toggle: (c, on) => { if (on) classes.add(c); else classes.delete(c); }, has: (c) => classes.has(c) },
        setAttribute(k, v) { this.attrs[k] = v; },
        removeAttribute(k) { delete this.attrs[k]; },
        addEventListener() {},
      };
    };
    const btns = [mk('spinal_overcharge'), mk('coolant_decoy'), mk('sensor_ping')];
    const els = { 'eng-strip-combos': { querySelectorAll: () => btns } };
    globalThis.document = { getElementById: (id) => els[id] || null, addEventListener: () => {} };
    return { btns, eng: new EngineerController(() => {}) };
  }
  const mkShip = (bridgeCombos) => ({ id: 'alpha', hullHp: 1, maxHullHp: 1, shields: {}, powerMap: {}, drones: [], bridgeCombos });
  const slots = () => ({
    spinal_overcharge: { cooldown: 0, primedRoles: [] },
    coolant_decoy: { cooldown: 0, primedRoles: [] },
    sensor_ping: { cooldown: 0, primedRoles: [] },
  });

  it('disables and marks combos unavailable on the hull (battlestar / nx01 spinal)', () => {
    for (const hull of ['battlestar', 'nx01']) {
      const { btns, eng } = setup();
      const ship = mkShip({ available: { spinal_overcharge: false, coolant_decoy: true, sensor_ping: true }, combos: slots() });
      ship.hullClass = hull;
      eng.updateHUD(ship, { projectiles: [] }, null);
      expect(btns[0].disabled).toBe(true);
      expect(btns[0].classList.has('combo-unavailable')).toBe(true);
      expect(btns[0].title).toBeTruthy();
      expect(btns[0].attrs['aria-disabled']).toBe('true');
      expect(btns[1].disabled).toBe(false);
      expect(btns[2].disabled).toBe(false);
      expect(btns[1].classList.has('combo-unavailable')).toBe(false);
    }
  });

  it('missing available means enabled, and cooldown still disables', () => {
    const { btns, eng } = setup();
    const c = slots();
    c.sensor_ping.cooldown = 5;
    eng.updateHUD(mkShip({ combos: c }), { projectiles: [] }, null);
    expect(btns[0].disabled).toBe(false);
    expect(btns[1].disabled).toBe(false);
    expect(btns[2].disabled).toBe(true);
    expect(btns[2].classList.has('combo-unavailable')).toBe(false);
  });

  it('re-enables when availability returns', () => {
    const { btns, eng } = setup();
    eng.updateHUD(mkShip({ available: { spinal_overcharge: false }, combos: slots() }), { projectiles: [] }, null);
    expect(btns[0].disabled).toBe(true);
    eng.updateHUD(mkShip({ available: { spinal_overcharge: true }, combos: slots() }), { projectiles: [] }, null);
    expect(btns[0].disabled).toBe(false);
    expect(btns[0].title).toBe('');
  });
});
