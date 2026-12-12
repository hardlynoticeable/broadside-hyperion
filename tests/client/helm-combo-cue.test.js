import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { HelmController, computeComboCue } from '../../public/js/controls-helm.js';

function mkEl() {
  const classes = new Set(['hidden']);
  return {
    textContent: '',
    classList: {
      toggle: (c, on) => { if (on === undefined ? !classes.has(c) : on) classes.add(c); else classes.delete(c); },
      contains: (c) => classes.has(c),
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
    },
    style: {},
  };
}

function combos(over = {}) {
  const base = {
    spinal_overcharge: { cooldown: 0, activeTimer: 0, primedRoles: [] },
    coolant_decoy: { cooldown: 0, activeTimer: 0, primedRoles: [] },
    sensor_ping: { cooldown: 0, activeTimer: 0, primedRoles: [] },
  };
  for (const [k, v] of Object.entries(over)) base[k] = { ...base[k], ...v };
  return base;
}

describe('computeComboCue', () => {
  it('is null with no data, nothing primed, or destroyed', () => {
    expect(computeComboCue(null)).toBeNull();
    expect(computeComboCue({})).toBeNull();
    expect(computeComboCue({ bridgeCombos: { combos: combos() } })).toBeNull();
    expect(computeComboCue({ destroyed: true, bridgeCombos: { combos: combos({ coolant_decoy: { primedRoles: ['engineer'] } }) } })).toBeNull();
  });

  it('asks the helm to complete when helm is the only missing role', () => {
    const cue = computeComboCue({ bridgeCombos: { combos: combos({ spinal_overcharge: { primedRoles: ['engineer', 'weapons'] } }) } });
    expect(cue).toEqual({ label: 'SPINAL OVERCHARGE', detail: 'ENG + GUN PRIMED — HELM TO COMPLETE' });
    const cue2 = computeComboCue({ bridgeCombos: { combos: combos({ coolant_decoy: { primedRoles: ['engineer'] } }) } });
    expect(cue2.label).toBe('COOLANT DECOY');
    expect(cue2.detail).toBe('ENG PRIMED — HELM TO COMPLETE');
  });

  it('lists primed roles and what is awaited otherwise', () => {
    const cue = computeComboCue({ bridgeCombos: { combos: combos({ sensor_ping: { primedRoles: ['weapons'] } }) } });
    expect(cue).toEqual({ label: 'SENSOR PING', detail: 'GUN PRIMED — AWAITING ENG' });
    const cue2 = computeComboCue({ bridgeCombos: { combos: combos({ coolant_decoy: { primedRoles: ['helm'] } }) } });
    expect(cue2.detail).toBe('HELM PRIMED — AWAITING ENG');
  });

  it('shows cooldown seconds rounded up', () => {
    const cue = computeComboCue({ bridgeCombos: { combos: combos({ sensor_ping: { cooldown: 11.2 } }) } });
    expect(cue).toEqual({ label: 'SENSOR PING', detail: 'COOLDOWN 12s' });
  });

  it('skips combos marked unavailable', () => {
    const ship = {
      bridgeCombos: {
        available: { spinal_overcharge: false, coolant_decoy: true, sensor_ping: true },
        combos: combos({ spinal_overcharge: { primedRoles: ['engineer', 'weapons'] } }),
      },
    };
    expect(computeComboCue(ship)).toBeNull();
  });
});

describe('HelmController combo cue DOM', () => {
  let origDoc;
  let els;
  beforeEach(() => {
    origDoc = globalThis.document;
    els = { 'helm-combo-cue': mkEl(), 'helm-combo-cue-label': mkEl(), 'helm-combo-cue-detail': mkEl() };
    globalThis.document = { getElementById: (id) => els[id] || null, addEventListener() {} };
  });
  afterEach(() => { globalThis.document = origDoc; });

  const primedShip = () => ({ bridgeCombos: { combos: combos({ spinal_overcharge: { primedRoles: ['engineer', 'weapons'] } }) } });

  it('shows, updates and hides the chip', () => {
    const helm = new HelmController(() => {});
    helm.isActive = true;
    helm._updateComboCue(primedShip());
    expect(els['helm-combo-cue'].classList.contains('hidden')).toBe(false);
    expect(els['helm-combo-cue-label'].textContent).toBe('SPINAL OVERCHARGE');
    expect(els['helm-combo-cue-detail'].textContent).toBe('ENG + GUN PRIMED — HELM TO COMPLETE');
    helm._updateComboCue({ bridgeCombos: { combos: combos({ spinal_overcharge: { cooldown: 12 } }) } });
    expect(els['helm-combo-cue-detail'].textContent).toBe('COOLDOWN 12s');
    helm._updateComboCue({ bridgeCombos: { combos: combos() } });
    expect(els['helm-combo-cue'].classList.contains('hidden')).toBe(true);
  });

  it('hides when inactive or after battle end', () => {
    const helm = new HelmController(() => {});
    helm.isActive = true;
    helm._updateComboCue(primedShip());
    helm.isActive = false;
    helm._updateComboCue(primedShip());
    expect(els['helm-combo-cue'].classList.contains('hidden')).toBe(true);
    helm.isActive = true;
    helm.latestSnapshot = { state: 'gameover' };
    helm._updateComboCue(primedShip());
    expect(els['helm-combo-cue'].classList.contains('hidden')).toBe(true);
  });

  it('writes the DOM only on change', () => {
    const helm = new HelmController(() => {});
    helm.isActive = true;
    helm._updateComboCue(primedShip());
    let writes = 0;
    const el = els['helm-combo-cue-detail'];
    let v = el.textContent;
    Object.defineProperty(el, 'textContent', { get: () => v, set: (x) => { writes++; v = x; } });
    helm._updateComboCue(primedShip());
    helm._updateComboCue(primedShip());
    expect(writes).toBe(0);
  });

  it('is a no-op headless', () => {
    globalThis.document = undefined;
    const helm = new HelmController(() => {});
    expect(() => helm._updateComboCue(primedShip())).not.toThrow();
  });
});
