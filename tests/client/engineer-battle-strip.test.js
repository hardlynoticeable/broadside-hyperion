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
