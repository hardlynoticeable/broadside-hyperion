import { describe, it, expect } from 'vitest';
import {
  KM_CONFIG, createKmState, createCivilianTransport, isHoldingStation, stepKmTransfers, stepKmWaves,
  planWave, damageTransport, recordHostileDestroyed, markHeroDestroyed, withdrawHero,
  stepRocinanteWithdrawal, computeKmScore, getKmRating, evaluateKmEnd, serializeKm, serializeTransport,
} from '../../src/systems/kobayashi-maru.js';
import { createPrng, hashStr } from '../../public/js/asteroid-fracture.js';

const hero = (id, over = {}) => ({
  id, hullClass: 'nebulon_b', length: 300, pos: { x: 400, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, ...over,
});

function runWaves(seed, seconds, live = 0) {
  const s = createKmState({ seed, heroIds: ['alpha'] });
  const log = [];
  for (let t = 0; t < seconds * 10; t++) {
    const r = stepKmWaves(s, 0.1, live);
    for (const sp of r.spawns) log.push(sp);
    for (const e of r.events) log.push(e);
  }
  return log;
}

describe('Kobayashi Maru module', () => {
  it('is deterministic per seed and differs across seeds', () => {
    expect(runWaves(7, 200)).toEqual(runWaves(7, 200));
    expect(runWaves(7, 200)).not.toEqual(runWaves(8, 200));
  });

  it('wave sizes and hull pools follow the table', () => {
    const p = createPrng(hashStr('x'));
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => planWave(n, p).count)).toEqual([2, 2, 3, 3, 4, 4, 5, 5, 6, 6]);
    for (let i = 0; i < 40; i++) {
      expect(planWave(1, p).hulls.every((h) => h === 'rocinante')).toBe(true);
      expect(planWave(3, p).hulls.every((h) => ['rocinante', 'nebulon_b'].includes(h))).toBe(true);
      expect(planWave(5, p).hulls.every((h) => ['nebulon_b', 'nx01'].includes(h))).toBe(true);
      expect(planWave(7, p).hulls.every((h) => ['nebulon_b', 'nx01', 'yamato'].includes(h))).toBe(true);
    }
    expect(planWave(6, p).hpScale).toBe(1);
    expect(planWave(7, p).hpScale).toBeCloseTo(1.06);
    expect(planWave(30, p).hpScale).toBe(1.6);
  });

  it('first wave at 30 s then every 40 s; bearings never repeat the last pair', () => {
    const log = runWaves(3, 200).filter((e) => e.type === 'km_wave_incoming');
    expect(log.map((e) => e.wave)).toEqual([1, 2, 3, 4, 5]);
    for (let i = 1; i < log.length; i++) {
      const a = [...log[i - 1].bearings].sort().join();
      expect([...log[i].bearings].sort().join()).not.toBe(a);
    }
    const s = createKmState({ seed: 1, heroIds: ['a'] });
    let first = null;
    for (let t = 0; t < 400; t++) {
      if (stepKmWaves(s, 0.1, 0).events.length && !first) first = s.elapsedSec;
    }
    expect(first).toBeCloseTo(30, 0);
  });

  it('spawns one per 3 s and respects the 4 live cap', () => {
    const s = createKmState({ seed: 5, heroIds: ['a'] });
    s.nextWaveSec = 0.05;
    const times = [];
    for (let t = 0; t < 100; t++) {
      const r = stepKmWaves(s, 0.1, 0);
      if (r.spawns.length) times.push(s.elapsedSec);
    }
    expect(times.length).toBe(2);
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(2.9);
    const c = createKmState({ seed: 5, heroIds: ['a'] });
    c.nextWaveSec = 0.05;
    let spawned = 0;
    for (let t = 0; t < 200; t++) spawned += stepKmWaves(c, 0.1, 4).spawns.length;
    expect(spawned).toBe(0);
    expect(c.queue.length).toBe(2);
  });

  it('spawn data is clamped inside 0.8 arena and targets alternate', () => {
    const s = createKmState({ seed: 9, heroIds: ['a'] });
    s.nextWaveSec = 0.05;
    const sp = [];
    for (let t = 0; t < 200; t++) sp.push(...stepKmWaves(s, 0.1, 0).spawns);
    expect(sp[0].targetPref).toBe('transport');
    expect(sp[1].targetPref).toBe('hero');
    expect(sp[0].shipId).toBe('omega_km1_0');
    expect(sp[0].name).toBe('KRS RAIDER-1');
    for (const p of sp) {
      const x = 900 + Math.cos(p.bearingRad) * p.distance;
      const y = Math.sin(p.bearingRad) * p.distance;
      expect(Math.hypot(x, y, p.z)).toBeLessThanOrEqual(0.8 * 7875 + 1e-6);
      expect(Math.abs(p.z)).toBeLessThanOrEqual(400);
    }
  });

  it('holding station needs gap, speed, reactor and tangibility', () => {
    const t = createCivilianTransport();
    expect(isHoldingStation(hero('a'), t)).toBe(true);
    expect(isHoldingStation(hero('a', { pos: { x: -3000, y: 0, z: 0 } }), t)).toBe(false);
    expect(isHoldingStation(hero('a', { vel: { x: 20, y: 0, z: 0 } }), t)).toBe(false);
    expect(isHoldingStation(hero('a', { vel: { x: 19, y: 0, z: 0 } }), t)).toBe(true);
    expect(isHoldingStation(hero('a', { reactorOnline: false }), t)).toBe(false);
    expect(isHoldingStation(hero('a', { destroyed: true }), t)).toBe(false);
    expect(isHoldingStation(hero('a', { withdrawn: true }), t)).toBe(false);
    expect(isHoldingStation(hero('a', { hyperspace: { state: 'jumping' } }), t)).toBe(false);
  });

  it('transfers 5/s with fractional accumulation, stops at capacity', () => {
    const t = createCivilianTransport();
    const s = createKmState({ seed: 1, heroIds: [{ id: 'a', hullClass: 'rocinante' }] });
    const h = hero('a', { hullClass: 'rocinante' });
    const ev = stepKmTransfers(s, t, [h], 0.1);
    expect(ev).toEqual([{ type: 'km_transfer', shipId: 'a', holding: true }]);
    for (let i = 0; i < 9; i++) stepKmTransfers(s, t, [h], 0.1);
    expect(s.heroes.a.aboard).toBe(5);
    for (let i = 0; i < 1000; i++) stepKmTransfers(s, t, [h], 0.1);
    expect(s.heroes.a.aboard).toBe(150);
    expect(t.survivorsAboard).toBe(450);
    expect(t.holdingShipIds).toEqual(['a']);
  });

  it('transfer stops when out of range', () => {
    const t = createCivilianTransport();
    const s = createKmState({ seed: 1, heroIds: [{ id: 'a', hullClass: 'nebulon_b' }] });
    stepKmTransfers(s, t, [hero('a', { pos: { x: -5000, y: 0, z: 0 } })], 5);
    expect(s.heroes.a.aboard).toBe(0);
    const ev = stepKmTransfers(s, t, [hero('a')], 1);
    expect(ev.length).toBe(1);
    const ev2 = stepKmTransfers(s, t, [hero('a', { vel: { x: 25, y: 0, z: 0 } })], 1);
    expect(ev2).toEqual([{ type: 'km_transfer', shipId: 'a', holding: false }]);
  });

  it('destroyed heroes lose survivors, withdrawal banks them', () => {
    const t = createCivilianTransport();
    const s = createKmState({ seed: 1, heroIds: [{ id: 'a', hullClass: 'nebulon_b' }, { id: 'b', hullClass: 'nebulon_b' }] });
    for (let i = 0; i < 100; i++) stepKmTransfers(s, t, [hero('a'), hero('b')], 0.1);
    expect(s.heroes.a.aboard).toBe(50);
    const lost = markHeroDestroyed(s, 'a');
    expect(lost[0]).toMatchObject({ type: 'km_survivors_lost', count: 50, cause: 'hero_destroyed' });
    expect(s.survivorsLost).toBe(50);
    const w = withdrawHero(s, 'b');
    expect(w).toEqual([{ type: 'km_hero_withdrawn', shipId: 'b', banked: 50 }]);
    expect(computeKmScore(s).rescued).toBe(50);
    expect(withdrawHero(s, 'b')).toEqual([]);
  });

  it('transport damage: shield then hull, destruction loses survivors', () => {
    const t = createCivilianTransport();
    expect(damageTransport(t, 1000)).toEqual({ shieldAbsorbed: 800, hullDamage: 200, destroyedNow: false });
    expect(damageTransport(t, 5000).destroyedNow).toBe(true);
    expect(t.hullHp).toBe(0);
    const s = createKmState({ seed: 1, heroIds: ['a'] });
    const ev = stepKmTransfers(s, t, [], 1);
    expect(ev.map((e) => e.type)).toEqual(['km_transport_destroyed', 'km_survivors_lost']);
    expect(s.survivorsLost).toBe(600);
    expect(stepKmTransfers(s, t, [], 1)).toEqual([]);
  });

  it('corvette withdraws after 5 s in the dampening band', () => {
    const s = createKmState({ seed: 1, heroIds: [{ id: 'c', hullClass: 'rocinante' }] });
    const inBand = { id: 'c', hullClass: 'rocinante', pos: { x: 7000, y: 0, z: 0 } };
    let ev = [];
    for (let i = 0; i < 49; i++) ev = ev.concat(stepRocinanteWithdrawal(s, inBand, 0.1, 7875));
    expect(ev).toEqual([]);
    ev = stepRocinanteWithdrawal(s, inBand, 0.2, 7875);
    expect(ev[0].type).toBe('km_hero_withdrawn');
    const s2 = createKmState({ seed: 1, heroIds: [{ id: 'c', hullClass: 'rocinante' }] });
    stepRocinanteWithdrawal(s2, inBand, 4, 7875);
    stepRocinanteWithdrawal(s2, { ...inBand, pos: { x: 100, y: 0, z: 0 } }, 1, 7875);
    expect(stepRocinanteWithdrawal(s2, inBand, 4, 7875)).toEqual([]);
  });

  it('score math and rating thresholds are exact', () => {
    const s = createKmState({ seed: 1, heroIds: ['a'] });
    s.heroes.a.banked = 100;
    s.elapsedSec = 61.9;
    recordHostileDestroyed(s, 'rocinante');
    recordHostileDestroyed(s, 'nx01');
    recordHostileDestroyed(s, 'nebulon_b');
    recordHostileDestroyed(s, 'yamato');
    recordHostileDestroyed(s, 'galactica');
    expect(computeKmScore(s)).toEqual({ survivors: 1000, time: 122, kills: 1350, total: 2472, rescued: 100 });
    expect(s.hostilesDestroyed).toBe(5);
    expect(getKmRating(0)).toBe('NO SURVIVORS RECOVERED');
    expect(getKmRating(0.2499)).toBe('TRAGIC LOSS');
    expect(getKmRating(0.25)).toBe('PARTIAL RESCUE');
    expect(getKmRating(0.5999)).toBe('PARTIAL RESCUE');
    expect(getKmRating(0.6)).toBe('VALIANT EFFORT');
    expect(getKmRating(0.9999)).toBe('VALIANT EFFORT');
    expect(getKmRating(1)).toBe('LEGENDARY RESCUE');
  });

  it('end outcomes: withdrew, lost, simulation_ended', () => {
    const a = createKmState({ seed: 1, heroIds: ['a', 'b'] });
    withdrawHero(a, 'a');
    expect(evaluateKmEnd(a).ended).toBe(false);
    markHeroDestroyed(a, 'b');
    const r = evaluateKmEnd(a);
    expect(r.outcome).toBe('withdrew');
    expect(r.events[0]).toMatchObject({ type: 'km_mission_end', outcome: 'withdrew' });
    expect(evaluateKmEnd(a).events).toEqual([]);
    const b = createKmState({ seed: 1, heroIds: ['a'] });
    markHeroDestroyed(b, 'a');
    expect(evaluateKmEnd(b).outcome).toBe('lost');
    expect(b.rating).toBe('NO SURVIVORS RECOVERED');
    const c = createKmState({ seed: 1, heroIds: ['a'] });
    c.elapsedSec = 1799;
    expect(evaluateKmEnd(c).ended).toBe(false);
    c.elapsedSec = 1800;
    expect(evaluateKmEnd(c).outcome).toBe('simulation_ended');
  });

  it('serializes the KM wire shape', () => {
    const t = createCivilianTransport();
    const s = createKmState({ seed: 1, heroIds: [{ id: 'a', hullClass: 'nebulon_b' }] });
    stepKmTransfers(s, t, [hero('a')], 1);
    const w = serializeKm(s);
    expect(Object.keys(w)).toEqual(['elapsedSec', 'wave', 'nextWaveInSec', 'hostilesAlive', 'hostilesDestroyed',
      'survivorsRescued', 'survivorsLost', 'score', 'heroes', 'ended', 'outcome', 'rating']);
    expect(Object.keys(w.score)).toEqual(['survivors', 'time', 'kills', 'total']);
    expect(w.heroes[0]).toEqual({ shipId: 'a', aboard: 5, capacity: 250, banked: 0, state: 'active', holding: true });
    expect(serializeTransport(t).pos).toEqual({ x: 900, y: 0, z: 0 });
    expect(serializeTransport(t).holdingShipIds).toEqual(['a']);
    expect(KM_CONFIG.transport.radius).toBe(120);
  });
});
