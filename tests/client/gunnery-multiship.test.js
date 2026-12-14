import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { WeaponsController } from '../../public/js/controls-weapons.js';

function mockEl(id) {
  const classes = new Set();
  return {
    id,
    disabled: false,
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle: (c, on) => {
        const want = on === undefined ? !classes.has(c) : Boolean(on);
        if (want) classes.add(c); else classes.delete(c);
        return want;
      },
    },
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
    blur() {},
  };
}

function ship(id, x, over = {}) {
  return {
    id,
    team: id,
    hullClass: 'rocinante',
    pos: { x, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    angle: 0,
    hullHp: 500,
    maxHullHp: 500,
    ...over,
  };
}

function setup(myOver = {}) {
  const map = new Map(['btn-sensor-sweep', 'weapons-spinal-cue'].map((id) => [id, mockEl(id)]));
  globalThis.document = {
    activeElement: null,
    hidden: false,
    getElementById: (id) => map.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => mockEl('x'),
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.window = { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
  const sent = [];
  const wc = new WeaponsController({ send: (m) => sent.push(m), myTeam: 'alpha_2' });
  wc.isActive = true;
  const me = ship('alpha_2', 0, myOver);
  const snap = {
    state: 'playing',
    replayActive: false,
    events: [],
    ships: {
      alpha_1: ship('alpha_1', 100),
      alpha_2: me,
      omega_1: ship('omega_1', 3000),
      omega_2: ship('omega_2', 1200),
    },
  };
  wc.latestSnapshot = snap;
  wc.updateHUD(me);
  return { wc, sent, map, snap, me };
}

const key = (code, extra = {}) => ({ code, preventDefault() {}, ...extra });

afterEach(() => {
  delete globalThis.document;
  delete globalThis.window;
});

describe('Gunnery multi-ship enemy resolution (B3)', () => {
  it('an alpha_2 player resolves the designated omega_2 target', () => {
    const { wc, snap, me } = setup({ designatedTargetId: 'omega_2' });
    snap.ships.alpha_2 = me;
    expect(wc._resolveEnemyShipForView(me).id).toBe('omega_2');
  });

  it('falls back to the nearest hostile, never an ally, when nothing is designated', () => {
    const { wc, me } = setup();
    expect(wc._resolveEnemyShipForView(me).id).toBe('omega_2');
  });

  it('ignores a designated id that is allied or destroyed', () => {
    const { wc, snap } = setup({ designatedTargetId: 'alpha_1' });
    expect(wc._resolveEnemyShipForView(snap.ships.alpha_2).id).toBe('omega_2');
    snap.ships.omega_2.destroyed = true;
    const me2 = { ...snap.ships.alpha_2, designatedTargetId: 'omega_2' };
    expect(wc._resolveEnemyShipForView(me2).id).toBe('omega_1');
  });

  it('box loss for an enemy target is keyed by its ship id', () => {
    const { wc, snap } = setup();
    const view = { key: 'enemy:omega_2', type: 'enemy', id: 'omega_2' };
    expect(wc._classifyBoxLoss(view, snap)).toBe('hidden');
    snap.ships.omega_2.destroyed = true;
    expect(wc._classifyBoxLoss(view, snap)).toBe('destroyed');
    expect(wc._classifyBoxLoss({ ...view, id: 'omega_1' }, snap)).toBe('hidden');
  });

  it('updateHUD stores ships under their own ids', () => {
    const { wc } = setup();
    const e = ship('omega_2', 1200);
    wc.updateHUD(wc._lastShip, e);
    expect(wc.latestSnapshot.ships.omega_2).toBe(e);
    expect(wc.latestSnapshot.ships.alpha_2.id).toBe('alpha_2');
  });
});

describe('Gunnery SENSOR SWEEP [V] (D4)', () => {
  it('V sends the sensor_ping arm message', () => {
    const { wc, sent } = setup();
    wc.handleKeyDown(key('KeyV'));
    expect(sent).toContainEqual({ type: 'trigger_bridge_combo', comboId: 'sensor_ping' });
  });

  it('V is ignored with Ctrl, Meta or Alt', () => {
    const { wc, sent } = setup();
    wc.handleKeyDown(key('KeyV', { ctrlKey: true }));
    wc.handleKeyDown(key('KeyV', { metaKey: true }));
    wc.handleKeyDown(key('KeyV', { altKey: true }));
    expect(sent.length).toBe(0);
  });

  it('button is disabled and V sends nothing when the combo is unavailable', () => {
    const bc = {
      available: { spinal_overcharge: false, coolant_decoy: true, sensor_ping: false },
      combos: {
        spinal_overcharge: { cooldown: 0, activeTimer: 0, primedRoles: ['engineer', 'helm'] },
        sensor_ping: { cooldown: 0, activeTimer: 0, primedRoles: [] },
      },
    };
    const { wc, sent, map } = setup({ bridgeCombos: bc });
    expect(map.get('btn-sensor-sweep').disabled).toBe(true);
    wc.handleKeyDown(key('KeyV'));
    expect(sent.length).toBe(0);
    expect(map.get('weapons-spinal-cue').classList.contains('hidden')).toBe(true);
  });

  it('button is enabled when available and the spinal cue shows once Engineering and Helm are primed', () => {
    const bc = {
      available: { spinal_overcharge: true, coolant_decoy: true, sensor_ping: true },
      combos: {
        spinal_overcharge: { cooldown: 0, activeTimer: 0, primedRoles: ['engineer', 'helm'] },
        sensor_ping: { cooldown: 0, activeTimer: 0, primedRoles: [] },
      },
    };
    const { wc, map, me } = setup({ bridgeCombos: bc });
    expect(map.get('btn-sensor-sweep').disabled).toBe(false);
    expect(map.get('weapons-spinal-cue').classList.contains('hidden')).toBe(false);
    wc.updateHUD({ ...me, bridgeCombos: { ...bc, combos: { ...bc.combos, spinal_overcharge: { cooldown: 5, primedRoles: ['engineer', 'helm'] } } } });
    expect(map.get('weapons-spinal-cue').classList.contains('hidden')).toBe(true);
  });
});

describe('Combo markup (D4, D5)', () => {
  const html = readFileSync('public/index.html', 'utf8');
  it('has the Gunnery combo elements and the hidden Helm cue chip', () => {
    expect(html).toContain('id="btn-sensor-sweep"');
    expect(html).toContain('SENSOR SWEEP [V]');
    expect(html).toContain('id="weapons-spinal-cue"');
    expect(html).toMatch(/id="helm-combo-cue"[^>]*class="helm-combo-cue hidden"/);
  });
});
