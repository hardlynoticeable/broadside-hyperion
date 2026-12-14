import { describe, it, expect } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import {
  AIEngineer,
  HULL_FLIGHT_DOCTRINES,
  selectOptimalSubsystemTarget,
  selectStrategicEngineerBoosts,
  choosePresentedSide,
} from '../../src/server/ai-crew.js';

const DT = 1 / 60;

function makeRoom({ alphaHull = 'nx01', omegaHull = 'nebulon_b', seed = 4242, aiEnabled = true } = {}) {
  const room = new GameRoom({ id: 'ai_nx01', seed, aiEnabled, randomizeGrid: true });
  room.configureDrydock('alpha', { hullClass: alphaHull });
  room.configureDrydock('omega', { hullClass: omegaHull });
  room.startMatch(seed);
  room.state = 'playing';
  return room;
}

describe('NX-01 AI crew', () => {
  it('has a calm no-strafe bow-facing doctrine', () => {
    const d = HULL_FLIGHT_DOCTRINES.nx01;
    expect(d.allowTacticalStrafe).toBe(false);
    expect(d.preferBowFacing).toBe(true);
    expect(d.dGain).toBe(0.45);
  });

  it('keeps the bow presented to the enemy', () => {
    const room = makeRoom();
    const ship = room.ships.alpha;
    const state = { t: 0, presentSide: 'aft', presentSince: 0 };
    expect(choosePresentedSide(state, ship, false, false, false, true)).toBe('fore');
  });

  it('never targets flak, railgun or shields on an NX-01', () => {
    const room = makeRoom();
    const nx = room.ships.alpha;
    const fr = room.ships.omega;
    for (const stance of ['brawler', 'railgun_sniper', 'flank_weak_quad', 'evasive_regen']) {
      const key = selectOptimalSubsystemTarget(fr, nx, stance);
      expect(key).not.toMatch(/^weapons_flak/);
      expect(key).not.toBe('weapons_railgun');
      expect(key).not.toMatch(/^shields_/);
    }
  });

  it('engineer boosts skip disabled systems', () => {
    const room = makeRoom();
    const nx = room.ships.alpha;
    const disabled = new Set(['weapons_flak', 'weapons_railgun', 'shields_fore', 'shields_aft', 'shields_port', 'shields_starboard']);
    const boosts = selectStrategicEngineerBoosts(nx, room.ships.omega, room) || [];
    for (const b of boosts) expect(disabled.has(b)).toBe(false);
    expect(typeof AIEngineer.update).toBe('function');
  });

  it('duel vs a Nebulon-B: no exceptions, torpedoes launched at human pace, no flak or railgun from the NX-01, no NaN', () => {
    const room = makeRoom();
    const nx = room.ships.alpha;
    const launchTicks = [];
    let flak = 0;
    let railgun = 0;
    for (let tick = 0; tick < 4000; tick++) {
      room.step(DT);
      for (const e of room.recentEventsBuffer || []) {
        if (e.shipId !== nx.id) continue;
        if (e.type === 'torpedo_launched') launchTicks.push(tick);
        if (e.type === 'flak_burst') flak++;
        if (e.type === 'railgun_fired') railgun++;
      }
      room.recentEventsBuffer = [];
      if (tick % 500 === 0) {
        for (const v of [nx.body.pos.x, nx.body.pos.y, nx.body.pos.z, nx.body.angle, nx.hullHp]) {
          expect(Number.isFinite(v)).toBe(true);
        }
      }
      if (room.state !== 'playing') break;
    }
    expect(Number.isFinite(nx.body.pos.x)).toBe(true);
    expect(flak).toBe(0);
    expect(railgun).toBe(0);
    expect(launchTicks.length).toBeGreaterThan(0);
    // At most one torpedo per 0.6 s gunner decision (allow a 1-tick tolerance).
    for (let i = 1; i < launchTicks.length; i++) {
      expect((launchTicks[i] - launchTicks[i - 1]) * DT).toBeGreaterThanOrEqual(0.6 - 2 * DT);
    }
    expect(nx.weapons.magazine).toBeLessThanOrEqual(125);
  });

  it('NX-01 vs NX-01 runs without exceptions', () => {
    const room = makeRoom({ omegaHull: 'nx01', seed: 99 });
    expect(() => { for (let i = 0; i < 1500; i++) room.step(DT); }).not.toThrow();
  });
});
