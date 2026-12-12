/**
 * WI-13: multi-ship gameplay fixes in main.js (outcome overlay, enemy selection, loadouts).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { BroadsideClient } from '../../public/js/main.js';

function makeEl() {
  const classes = new Set(['hidden']);
  return {
    textContent: '',
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      contains: (c) => classes.has(c),
    },
    has: (c) => classes.has(c),
  };
}

function setupDom() {
  const els = {
    'battle-outcome-overlay': makeEl(),
    'battle-outcome-title': makeEl(),
    'battle-outcome-subtitle': makeEl(),
  };
  globalThis.document = { getElementById: (id) => els[id] || null };
  return els;
}

function makeClient(team) {
  const c = Object.create(BroadsideClient.prototype);
  c.team = team;
  return c;
}

function ships(ids) {
  const out = {};
  for (const id of ids) out[id] = { id, hullHp: 100 };
  return out;
}

afterEach(() => { delete globalThis.document; });

describe('updateBattleOutcomeOverlay multi-ship', () => {
  it('alpha_2 wins when alliance alpha wins', () => {
    const els = setupDom();
    const c = makeClient('alpha_2');
    c.updateBattleOutcomeOverlay({
      state: 'gameover', winner: 'alpha', matchMode: '2v2',
      ships: ships(['alpha_1', 'alpha_2', 'omega_1', 'omega_2']),
    });
    expect(els['battle-outcome-overlay'].has('outcome-victorious')).toBe(true);
    expect(els['battle-outcome-title'].textContent).toBe('Victorious');
  });

  it('omega_3 loses when alliance alpha wins and names the victor', () => {
    const els = setupDom();
    const c = makeClient('omega_2');
    c.updateBattleOutcomeOverlay({
      state: 'gameover', winner: 'alpha', matchMode: '2v2',
      ships: ships(['alpha_1', 'alpha_2', 'omega_1', 'omega_2']),
    });
    expect(els['battle-outcome-overlay'].has('outcome-destroyed')).toBe(true);
    expect(els['battle-outcome-title'].textContent).toBe('Destroyed');
    expect(els['battle-outcome-subtitle'].textContent).toContain('DESTROYED BY');
  });

  it('sigma winner in a 3-alliance match', () => {
    const els = setupDom();
    const s = ships(['alpha_1', 'omega_1', 'sigma_1']);
    const win = makeClient('sigma_1');
    win.updateBattleOutcomeOverlay({ state: 'gameover', winner: 'sigma', matchMode: '3v3', ships: s });
    expect(els['battle-outcome-overlay'].has('outcome-victorious')).toBe(true);
    const lose = makeClient('alpha_1');
    lose.updateBattleOutcomeOverlay({ state: 'gameover', winner: 'sigma', matchMode: '3v3', ships: s });
    expect(els['battle-outcome-overlay'].has('outcome-destroyed')).toBe(true);
  });

  it('FFA compares ship id', () => {
    const els = setupDom();
    const s = ships(['ship_1', 'ship_2', 'ship_3']);
    makeClient('ship_2').updateBattleOutcomeOverlay({ state: 'gameover', winner: 'ship_2', matchMode: 'ffa', ships: s });
    expect(els['battle-outcome-overlay'].has('outcome-victorious')).toBe(true);
    makeClient('ship_1').updateBattleOutcomeOverlay({ state: 'gameover', winner: 'ship_2', matchMode: 'ffa', ships: s });
    expect(els['battle-outcome-overlay'].has('outcome-destroyed')).toBe(true);
  });

  it('1v1 strings and tie path are unchanged', () => {
    const els = setupDom();
    const s = ships(['alpha', 'omega']);
    makeClient('omega').updateBattleOutcomeOverlay({ state: 'gameover', winner: 'alpha', ships: s });
    expect(els['battle-outcome-subtitle'].textContent).toBe('CATASTROPHIC HULL COLLAPSE — DESTROYED BY UNS HYPERION');
    makeClient('alpha').updateBattleOutcomeOverlay({ state: 'gameover', winner: 'tie', ships: s });
    expect(els['battle-outcome-overlay'].has('outcome-draw')).toBe(true);
    expect(els['battle-outcome-title'].textContent).toBe('Tie');
  });
});

describe('enemy selection and loadouts', () => {
  it('_getEnemyShip picks a living hostile for alpha_2 and sigma', () => {
    const snap = { ships: {
      alpha_1: { id: 'alpha_1' }, alpha_2: { id: 'alpha_2' },
      omega_1: { id: 'omega_1', destroyed: true, hullHp: 0 }, sigma_1: { id: 'sigma_1', hullHp: 50 },
    } };
    expect(makeClient('alpha_2')._getEnemyShip(snap).id).toBe('sigma_1');
    expect(makeClient('sigma_1')._getEnemyShip(snap).id).toMatch(/^alpha_/);
  });
});
