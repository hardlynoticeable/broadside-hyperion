/**
 * BROADSIDE HYPERION — Helm HUD dirty checks.
 *
 * updateHUD runs on every ~30 Hz snapshot. Unchanged RCS lights, shield arcs and
 * readout text must not be written again. Sample data is made up.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';

import { HelmController } from '../../public/js/controls-helm.js';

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
const SHIELD_QUADS = ['fore', 'aft', 'port', 'starboard'];
const READOUT_IDS = [
  'helm-speed', 'helm-heading', 'helm-omega', 'helm-roll-telemetry',
  'helm-pitch', 'helm-alt', 'helm-throttle',
];

function healthyThrusters(overrides = {}) {
  const t = {};
  for (const k of NOZZLE_KEYS) t[k] = { health: 100, powered: true, throttle: 0, isFiring: false };
  return { ...t, ...overrides };
}

function healthyShields() {
  return {
    hp: { fore: 160, aft: 160, port: 160, starboard: 160 },
    maxHp: { fore: 160, aft: 160, port: 160, starboard: 160 },
    online: { fore: true, aft: true, port: true, starboard: true },
  };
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
    shields: healthyShields(),
    ...overrides,
  };
}

/**
 * Minimal DOM: every element records classList add/remove, setAttribute and
 * textContent writes so tests can count real DOM work.
 */
function makeDom() {
  const elements = new Map();
  const makeEl = (id) => {
    const attrs = {};
    let text = '';
    const counts = { textWrites: 0 };
    const el = {
      id,
      disabled: false,
      dataset: {},
      style: {},
      counts,
      get textContent() { return text; },
      set textContent(v) { counts.textWrites += 1; text = v; },
      classList: {
        _c: new Set(),
        add: vi.fn(function add(...cs) { cs.forEach((c) => this._c.add(c)); }),
        remove: vi.fn(function remove(...cs) { cs.forEach((c) => this._c.delete(c)); }),
        contains(c) { return this._c.has(c); },
      },
      setAttribute: vi.fn((k, v) => { attrs[k] = v; }),
      getAttribute: (k) => attrs[k],
      querySelector: () => null,
    };
    elements.set(id, el);
    return el;
  };
  [
    ...READOUT_IDS,
    'helm-throttle-value', 'helm-throttle-slider', 'helm-throttle-panel',
    ...Object.values(LIGHT_IDS),
    ...SHIELD_QUADS.map((q) => `helm-shield-${q}`),
  ].forEach(makeEl);
  return {
    elements,
    doc: {
      getElementById: (id) => elements.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
    },
  };
}

describe('HelmController.updateHUD dirty checks', () => {
  const origDoc = globalThis.document;
  afterEach(() => {
    globalThis.document = origDoc;
  });

  it('does not rewrite RCS light classes when the ship is unchanged', () => {
    const { elements, doc } = makeDom();
    globalThis.document = doc;
    const helm = new HelmController({ send: () => {} });
    const ship = makeShip({
      thrusters: healthyThrusters({
        bowPort: { health: 40, powered: true },
        dorsalRoll: { health: 100, powered: true, isFiring: true },
      }),
    });

    helm.updateHUD(ship);
    const light = elements.get(LIGHT_IDS.bowPort);
    const firingLight = elements.get(LIGHT_IDS.dorsalRoll);
    expect(light.classList.contains('damaged')).toBe(true);
    expect(firingLight.classList.contains('firing')).toBe(true);

    for (const id of Object.values(LIGHT_IDS)) {
      const el = elements.get(id);
      el.classList.add.mockClear();
      el.classList.remove.mockClear();
      el.setAttribute.mockClear();
    }

    helm.updateHUD(makeShip({
      thrusters: healthyThrusters({
        bowPort: { health: 40, powered: true },
        dorsalRoll: { health: 100, powered: true, isFiring: true },
      }),
    }));

    for (const id of Object.values(LIGHT_IDS)) {
      const el = elements.get(id);
      expect(el.classList.add).not.toHaveBeenCalled();
      expect(el.classList.remove).not.toHaveBeenCalled();
      expect(el.setAttribute).not.toHaveBeenCalled();
    }
  });

  it('updates only the light whose thruster health changed', () => {
    const { elements, doc } = makeDom();
    globalThis.document = doc;
    const helm = new HelmController({ send: () => {} });

    helm.updateHUD(makeShip());
    for (const id of Object.values(LIGHT_IDS)) {
      const el = elements.get(id);
      el.classList.add.mockClear();
      el.classList.remove.mockClear();
    }

    helm.updateHUD(makeShip({ thrusters: healthyThrusters({ sternPort: { health: 0, powered: true } }) }));

    const changed = elements.get(LIGHT_IDS.sternPort);
    expect(changed.classList.add).toHaveBeenCalledWith('offline');
    expect(changed.classList.contains('offline')).toBe(true);
    expect(changed.classList.contains('nominal')).toBe(false);
    expect(changed.getAttribute('data-status')).toBe('offline');

    for (const key of NOZZLE_KEYS) {
      if (key === 'sternPort') continue;
      const el = elements.get(LIGHT_IDS[key]);
      expect(el.classList.add).not.toHaveBeenCalled();
      expect(el.classList.remove).not.toHaveBeenCalled();
    }
  });

  it('re-applies a light after its firing state changes', () => {
    const { elements, doc } = makeDom();
    globalThis.document = doc;
    const helm = new HelmController({ send: () => {} });

    helm.updateHUD(makeShip());
    const light = elements.get(LIGHT_IDS.bowDorsal);
    expect(light.classList.contains('firing')).toBe(false);

    helm.updateHUD(makeShip({ thrusters: healthyThrusters({ bowDorsal: { health: 100, powered: true, isFiring: true } }) }));
    expect(light.classList.contains('firing')).toBe(true);

    helm.updateHUD(makeShip({ thrusters: healthyThrusters({ bowDorsal: { health: 100, powered: true, isFiring: false } }) }));
    expect(light.classList.contains('firing')).toBe(false);
    expect(light.classList.contains('nominal')).toBe(true);
  });

  it('skips shield arc writes when unchanged and updates only the arc that changed', () => {
    const { elements, doc } = makeDom();
    globalThis.document = doc;
    const helm = new HelmController({ send: () => {} });

    helm.updateHUD(makeShip());
    for (const q of SHIELD_QUADS) {
      const el = elements.get(`helm-shield-${q}`);
      el.classList.add.mockClear();
      el.classList.remove.mockClear();
      el.setAttribute.mockClear();
    }

    const shields = healthyShields();
    shields.hp.port = 40;
    shields.online.aft = false;
    helm.updateHUD(makeShip({ shields }));

    const port = elements.get('helm-shield-port');
    expect(port.setAttribute).toHaveBeenCalledWith('data-pct', '25');
    expect(port.style.stroke).toBeTruthy();

    const aft = elements.get('helm-shield-aft');
    expect(aft.classList.contains('offline')).toBe(true);

    for (const q of ['fore', 'starboard']) {
      const el = elements.get(`helm-shield-${q}`);
      expect(el.setAttribute).not.toHaveBeenCalled();
      expect(el.classList.add).not.toHaveBeenCalled();
      expect(el.classList.remove).not.toHaveBeenCalled();
    }
  });

  it('keeps readout text correct and does not rewrite unchanged readouts', () => {
    const { elements, doc } = makeDom();
    globalThis.document = doc;
    const helm = new HelmController({ send: () => {} });
    const ship = makeShip({ pos: { x: 0, y: 0, z: 120 } });

    helm.updateHUD(ship);
    expect(elements.get('helm-speed').textContent).toBe('50.0 m/s');
    expect(elements.get('helm-heading').textContent).toBe('000.0°');
    expect(elements.get('helm-omega').textContent).toBe('0.000 rad/s');
    expect(elements.get('helm-roll-telemetry').textContent).toBe('0.0° (0.00 rad/s)');
    expect(elements.get('helm-pitch').textContent).toBe('+0.0°');
    expect(elements.get('helm-alt').textContent).toBe('+120m');
    expect(elements.get('helm-throttle').textContent).toBe('40%');

    const writesBefore = READOUT_IDS.map((id) => elements.get(id).counts.textWrites);
    helm.updateHUD(makeShip({ pos: { x: 0, y: 0, z: 120 } }));
    const writesAfter = READOUT_IDS.map((id) => elements.get(id).counts.textWrites);
    expect(writesAfter).toEqual(writesBefore);

    helm.updateHUD(makeShip({ pos: { x: 0, y: 0, z: -7 }, omega: 0.5 }));
    expect(elements.get('helm-alt').textContent).toBe('-7m');
    expect(elements.get('helm-omega').textContent).toBe('0.500 rad/s');
    expect(elements.get('helm-speed').textContent).toBe('50.0 m/s');
    expect(elements.get('helm-speed').counts.textWrites).toBe(writesBefore[0]);
  });
});
