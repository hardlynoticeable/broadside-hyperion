/**
 * Kobayashi Maru (no-win rescue) pure simulation module (PLAN.md D25-D33, "KM wire").
 * No game-room wiring lives here; WI-20 calls these functions from game-room.js.
 * All randomness comes from createPrng(hashStr(`${seed}:km`)); never Math.random, never the sector rng.
 *
 * Hero/ship-like inputs: { id, pos, vel, hullClass, destroyed?, withdrawn?, reactorOnline?, hyperspace?, wormhole?, body? }.
 *
 * API (all return plain data; `events` are { type, ...payload } per the KM wire):
 *   createCivilianTransport(pos?)                    -> transport (id 'km_transport')
 *   createKmState({ seed, heroIds, center? })        -> state; heroIds are ids or { id, hullClass }
 *   isHoldingStation(hero, transport)                -> boolean (gap <= 500 m, rel speed < 20 m/s, reactor online, tangible)
 *   stepKmTransfers(state, transport, heroes, dt)    -> events (km_transfer, km_survivors_lost, km_transport_destroyed);
 *                                                       also updates transport.holdingShipIds and detects transport loss
 *   stepKmWaves(state, dt, liveHostileCount)         -> { spawns:[{ wave, slot, shipId, name, hullClass, bearingRad,
 *                                                       distance, z, hpScale, targetPref:'transport'|'hero' }], events }
 *                                                       (advances state.elapsedSec; events: km_wave_incoming. WI-20 emits
 *                                                       km_hostile_warp_in { shipId, pos } once it has built the ship)
 *   planWave(n, prng, lastBearings?)                 -> { wave, count, hulls[], bearings[2], hpScale }
 *   damageTransport(transport, amount)               -> { shieldAbsorbed, hullDamage, destroyedNow }
 *   recordHostileDestroyed(state, hullClass)         -> points awarded
 *   markHeroDestroyed(state, heroId)                 -> events (km_survivors_lost when it held survivors)
 *   withdrawHero(state, heroId)                      -> events (km_hero_withdrawn { shipId, banked })
 *   stepRocinanteWithdrawal(state, hero, dt, arenaRadius) -> events (withdraws after 5 s in the dampening band)
 *   computeKmScore(state)                            -> { survivors, time, kills, total, rescued }
 *   getKmRating(fraction)                            -> rating string
 *   evaluateKmEnd(state, elapsedCapSec = 1800)       -> { ended, outcome, events } (km_mission_end once)
 *   serializeKm(state)                               -> top-level `kobayashiMaru` wire object
 *   serializeTransport(transport)                    -> `sector.kmTransport` wire object
 */
import { isHull, canonicalHullKey } from '../../shared/hulls/hull-registry.js';
import { createPrng, hashStr } from '../../public/js/asteroid-fracture.js';
import { pointDistanceToHull } from '../physics/hull-shape.js';
import { isShipIntangible } from './wormhole.js';

export const KM_CONFIG = Object.freeze({
  transport: Object.freeze({
    id: 'km_transport',
    name: 'CIVILIAN TRANSPORT KOBAYASHI MARU',
    radius: 120,
    hullHp: 2400,
    shieldHp: 800,
    pos: Object.freeze({ x: 900, y: 0, z: 0 }),
    survivorsTotal: 600,
  }),
  hold: Object.freeze({ maxGapM: 500, maxRelSpeed: 20, transferPerSec: 5 }),
  capacity: Object.freeze({ rocinante: 150, nx01: 200, nebulon_b: 250, yamato: 350, galactica: 500 }),
  waves: Object.freeze({
    firstWaveSec: 30,
    intervalSec: 40,
    maxLiveHostiles: 4,
    spawnIntervalSec: 3,
    bearingCount: 8,
    minDistance: 2600,
    maxDistance: 3200,
    zRange: 400,
    arenaClampFraction: 0.8,
    arenaRadius: 7875,
    hpScaleStartWave: 7,
    hpScalePerWave: 0.06,
    hpScaleCap: 1.6,
  }),
  killPoints: Object.freeze({ rocinante: 100, nx01: 150, nebulon_b: 200, yamato: 400, galactica: 500 }),
  score: Object.freeze({ perSurvivor: 10, perSecond: 2 }),
  withdrawal: Object.freeze({ rocinanteDwellSec: 5, dampeningWidth: 1125 }),
  missionCapSec: 1800,
  rating: Object.freeze({
    none: 'NO SURVIVORS RECOVERED',
    tragic: 'TRAGIC LOSS',
    partial: 'PARTIAL RESCUE',
    valiant: 'VALIANT EFFORT',
    legendary: 'LEGENDARY RESCUE',
  }),
});

const num = (v, d = 0) => (Number.isFinite(v) ? v : d);
const round1 = (v) => Math.round(v * 10) / 10;

export function createCivilianTransport(pos = KM_CONFIG.transport.pos) {
  const t = KM_CONFIG.transport;
  return {
    id: t.id,
    name: t.name,
    pos: { x: num(pos?.x, t.pos.x), y: num(pos?.y, t.pos.y), z: num(pos?.z, t.pos.z) },
    vel: { x: 0, y: 0, z: 0 },
    radius: t.radius,
    hullHp: t.hullHp,
    maxHullHp: t.hullHp,
    shieldHp: t.shieldHp,
    maxShieldHp: t.shieldHp,
    survivorsAboard: t.survivorsTotal,
    survivorsTotal: t.survivorsTotal,
    destroyed: false,
    holdingShipIds: [],
  };
}

function makeHero(entry) {
  const id = typeof entry === 'string' ? entry : entry.id;
  const hullClass = typeof entry === 'string' ? null : entry.hullClass ?? null;
  return {
    id,
    hullClass,
    capacity: hullClass ? KM_CONFIG.capacity[canonicalHullKey(hullClass)] ?? 0 : 0,
    aboard: 0,
    banked: 0,
    frac: 0,
    state: 'active',
    holding: false,
    dwell: 0,
  };
}

export function createKmState({ seed = 12345, heroIds = [], center = KM_CONFIG.transport.pos } = {}) {
  const heroes = {};
  for (const e of heroIds) {
    const h = makeHero(e);
    heroes[h.id] = h;
  }
  return {
    seed,
    prng: createPrng(hashStr(`${seed}:km`)),
    center: { x: num(center?.x), y: num(center?.y), z: num(center?.z) },
    elapsedSec: 0,
    wave: 0,
    nextWaveSec: KM_CONFIG.waves.firstWaveSec,
    spawnCooldown: 0,
    queue: [],
    lastBearings: null,
    raiderCounter: 0,
    hostilesAlive: 0,
    hostilesDestroyed: 0,
    killScore: 0,
    survivorsLost: 0,
    transportLost: false,
    heroes,
    ended: false,
    outcome: null,
    rating: null,
  };
}

function getHero(state, id) {
  return state.heroes[id] || null;
}

export function isHoldingStation(hero, transport) {
  if (!hero || !transport || transport.destroyed) return false;
  if (hero.destroyed || hero.withdrawn || isShipIntangible(hero)) return false;
  if (hero.reactorOnline === false) return false;
  const gap = pointDistanceToHull(hero, transport.pos) - transport.radius;
  if (gap > KM_CONFIG.hold.maxGapM) return false;
  const v = hero.vel || hero.body?.vel || { x: 0, y: 0, z: 0 };
  const tv = transport.vel || { x: 0, y: 0, z: 0 };
  const rel = Math.hypot(num(v.x) - num(tv.x), num(v.y) - num(tv.y), num(v.z) - num(tv.z));
  return rel < KM_CONFIG.hold.maxRelSpeed; // AC: stops "at 20 m/s or more"
}

export function stepKmTransfers(state, transport, heroes, dt) {
  const events = [];
  if (state.ended) return events;
  if (transport.destroyed && !state.transportLost) {
    state.transportLost = true;
    const lost = transport.survivorsAboard;
    transport.survivorsAboard = 0;
    state.survivorsLost += lost;
    events.push({ type: 'km_transport_destroyed', pos: { ...transport.pos } });
    if (lost > 0) events.push({ type: 'km_survivors_lost', count: lost, cause: 'transport_destroyed' });
  }
  const holders = [];
  for (const ship of heroes || []) {
    const h = getHero(state, ship?.id);
    if (!h || h.state !== 'active') continue;
    if (!h.hullClass && ship.hullClass) {
      h.hullClass = ship.hullClass;
      h.capacity = KM_CONFIG.capacity[canonicalHullKey(ship.hullClass)] ?? 0;
    }
    const holding = isHoldingStation(ship, transport);
    if (holding !== h.holding) {
      h.holding = holding;
      events.push({ type: 'km_transfer', shipId: h.id, holding });
    }
    if (!holding) {
      h.frac = 0;
      continue;
    }
    holders.push(h.id);
    if (h.aboard >= h.capacity || transport.survivorsAboard <= 0) continue;
    h.frac += KM_CONFIG.hold.transferPerSec * Math.max(0, dt);
    const whole = Math.floor(h.frac);
    if (whole > 0) {
      const moved = Math.min(whole, h.capacity - h.aboard, transport.survivorsAboard);
      h.aboard += moved;
      transport.survivorsAboard -= moved;
      h.frac -= whole;
      if (h.aboard >= h.capacity) h.frac = 0;
    }
  }
  transport.holdingShipIds = holders;
  return events;
}

export function planWave(n, prng, lastBearings = null) {
  const W = KM_CONFIG.waves;
  const count = 2 + Math.floor((n - 1) / 2);
  let pool;
  if (n <= 2) pool = ['rocinante'];
  else if (n <= 4) pool = ['rocinante', 'nebulon_b'];
  else if (n <= 6) pool = ['nebulon_b', 'nx01'];
  else if (n <= 8) pool = ['nebulon_b', 'nx01', 'yamato'];
  else pool = ['nebulon_b', 'nx01', 'yamato', 'galactica'];
  const hulls = [];
  for (let i = 0; i < count; i++) hulls.push(pool[Math.min(pool.length - 1, Math.floor(prng() * pool.length))]);
  let a;
  let b;
  let guard = 0;
  do {
    a = Math.min(W.bearingCount - 1, Math.floor(prng() * W.bearingCount));
    b = Math.min(W.bearingCount - 2, Math.floor(prng() * (W.bearingCount - 1)));
    if (b >= a) b += 1;
    guard += 1;
  } while (lastBearings && guard < 50 && ((a === lastBearings[0] && b === lastBearings[1]) || (a === lastBearings[1] && b === lastBearings[0])));
  const hpScale = n >= W.hpScaleStartWave ? Math.min(W.hpScaleCap, 1 + W.hpScalePerWave * (n - (W.hpScaleStartWave - 1))) : 1;
  return { wave: n, count, hulls, bearings: [a, b], hpScale };
}

export function stepKmWaves(state, dt, liveHostileCount = 0) {
  const W = KM_CONFIG.waves;
  const out = { spawns: [], events: [] };
  if (state.ended) return out;
  state.elapsedSec += dt;
  state.hostilesAlive = liveHostileCount;
  state.nextWaveSec -= dt;
  state.spawnCooldown = Math.max(0, state.spawnCooldown - dt);
  if (state.nextWaveSec <= 0) {
    state.nextWaveSec += W.intervalSec;
    state.wave += 1;
    const plan = planWave(state.wave, state.prng, state.lastBearings);
    state.lastBearings = plan.bearings;
    out.events.push({ type: 'km_wave_incoming', wave: plan.wave, count: plan.count, bearings: plan.bearings.map((i) => (i * 2 * Math.PI) / W.bearingCount) });
    for (let slot = 0; slot < plan.count; slot++) {
      const bearingRad = (plan.bearings[slot % 2] * 2 * Math.PI) / W.bearingCount;
      let distance = W.minDistance + state.prng() * (W.maxDistance - W.minDistance);
      const z = (state.prng() * 2 - 1) * W.zRange;
      const limit = W.arenaClampFraction * W.arenaRadius;
      const cx = state.center.x + Math.cos(bearingRad) * distance;
      const cy = state.center.y + Math.sin(bearingRad) * distance;
      const r = Math.hypot(cx, cy, state.center.z + z);
      if (r > limit) distance = Math.max(0, distance - (r - limit));
      state.raiderCounter += 1;
      state.queue.push({
        wave: plan.wave,
        slot,
        shipId: `omega_km${plan.wave}_${slot}`,
        name: `KRS RAIDER-${state.raiderCounter}`,
        hullClass: plan.hulls[slot],
        bearingRad,
        distance,
        z,
        hpScale: plan.hpScale,
        targetPref: slot % 2 === 0 ? 'transport' : 'hero',
      });
    }
  }
  if (state.queue.length > 0 && state.spawnCooldown <= 0 && liveHostileCount < W.maxLiveHostiles) {
    out.spawns.push(state.queue.shift());
    state.spawnCooldown = W.spawnIntervalSec;
    state.hostilesAlive = liveHostileCount + 1;
  }
  return out;
}

export function damageTransport(transport, amount) {
  if (!transport || transport.destroyed || !(amount > 0)) return { shieldAbsorbed: 0, hullDamage: 0, destroyedNow: false };
  const shieldAbsorbed = Math.min(transport.shieldHp, amount);
  transport.shieldHp -= shieldAbsorbed;
  const hullDamage = Math.min(transport.hullHp, amount - shieldAbsorbed);
  transport.hullHp -= hullDamage;
  let destroyedNow = false;
  if (transport.hullHp <= 0) {
    transport.hullHp = 0;
    transport.destroyed = true;
    destroyedNow = true;
  }
  return { shieldAbsorbed, hullDamage, destroyedNow };
}

export function recordHostileDestroyed(state, hullClass) {
  const pts = KM_CONFIG.killPoints[canonicalHullKey(hullClass)] ?? 0;
  state.hostilesDestroyed += 1;
  state.killScore += pts;
  state.hostilesAlive = Math.max(0, state.hostilesAlive - 1);
  return pts;
}

export function markHeroDestroyed(state, heroId) {
  const events = [];
  const h = getHero(state, heroId);
  if (!h || h.state !== 'active') return events;
  h.state = 'destroyed';
  h.holding = false;
  const lost = h.aboard;
  h.aboard = 0;
  h.frac = 0;
  state.survivorsLost += lost;
  if (lost > 0) events.push({ type: 'km_survivors_lost', count: lost, cause: 'hero_destroyed', shipId: heroId });
  return events;
}

export function withdrawHero(state, heroId) {
  const events = [];
  const h = getHero(state, heroId);
  if (!h || h.state !== 'active') return events;
  h.state = 'withdrawn';
  h.holding = false;
  h.banked += h.aboard;
  h.aboard = 0;
  h.frac = 0;
  events.push({ type: 'km_hero_withdrawn', shipId: heroId, banked: h.banked });
  return events;
}

export function stepRocinanteWithdrawal(state, hero, dt, arenaRadius) {
  const h = getHero(state, hero?.id);
  if (!h || h.state !== 'active' || state.ended) return [];
  if (!isHull(hero.hullClass, 'rocinante') && // ship-specific: only the Rocinante withdraws
    hero.hasHyperspace !== false) return [];
  const p = hero.pos || { x: 0, y: 0, z: 0 };
  const r = Math.hypot(num(p.x), num(p.y), num(p.z));
  if (r >= arenaRadius - KM_CONFIG.withdrawal.dampeningWidth) h.dwell += dt;
  else h.dwell = 0;
  if (h.dwell >= KM_CONFIG.withdrawal.rocinanteDwellSec) return withdrawHero(state, h.id);
  return [];
}

function rescuedCount(state) {
  let n = 0;
  for (const h of Object.values(state.heroes)) {
    n += h.banked;
    if (h.state === 'active') n += h.aboard;
  }
  return n;
}

export function computeKmScore(state) {
  const rescued = rescuedCount(state);
  const survivors = rescued * KM_CONFIG.score.perSurvivor;
  const time = Math.floor(state.elapsedSec) * KM_CONFIG.score.perSecond;
  const kills = state.killScore;
  return { survivors, time, kills, total: survivors + time + kills, rescued };
}

export function getKmRating(fraction) {
  const R = KM_CONFIG.rating;
  if (!(fraction > 0)) return R.none;
  if (fraction < 0.25) return R.tragic;
  if (fraction < 0.6) return R.partial;
  if (fraction < 1) return R.valiant;
  return R.legendary;
}

export function evaluateKmEnd(state, elapsedCapSec = KM_CONFIG.missionCapSec) {
  if (state.ended) return { ended: true, outcome: state.outcome, events: [] };
  const list = Object.values(state.heroes);
  let outcome = null;
  if (list.length > 0 && list.every((h) => h.state !== 'active')) {
    outcome = list.some((h) => h.state === 'withdrawn') ? 'withdrew' : 'lost';
  } else if (state.elapsedSec >= elapsedCapSec) {
    outcome = 'simulation_ended';
  }
  if (!outcome) return { ended: false, outcome: null, events: [] };
  state.ended = true;
  state.outcome = outcome;
  const score = computeKmScore(state);
  state.rating = getKmRating(score.rescued / KM_CONFIG.transport.survivorsTotal >= 1 ? 1 : score.rescued / KM_CONFIG.transport.survivorsTotal);
  const { rescued, ...wireScore } = score;
  return { ended: true, outcome, events: [{ type: 'km_mission_end', outcome, score: wireScore }] };
}

export function serializeTransport(transport) {
  if (!transport) return null;
  const p = transport.pos;
  return {
    id: transport.id,
    name: transport.name,
    pos: { x: round1(p.x), y: round1(p.y), z: round1(p.z) },
    radius: transport.radius,
    hullHp: Math.round(transport.hullHp),
    maxHullHp: transport.maxHullHp,
    shieldHp: Math.round(transport.shieldHp),
    maxShieldHp: transport.maxShieldHp,
    survivorsAboard: transport.survivorsAboard,
    survivorsTotal: transport.survivorsTotal,
    destroyed: Boolean(transport.destroyed),
    holdingShipIds: [...(transport.holdingShipIds || [])],
  };
}

export function serializeKm(state) {
  if (!state) return null;
  const { rescued, ...score } = computeKmScore(state);
  return {
    elapsedSec: round1(state.elapsedSec),
    wave: state.wave,
    nextWaveInSec: round1(Math.max(0, state.nextWaveSec)),
    hostilesAlive: state.hostilesAlive,
    hostilesDestroyed: state.hostilesDestroyed,
    survivorsRescued: rescued,
    survivorsLost: state.survivorsLost,
    score,
    heroes: Object.values(state.heroes).map((h) => ({
      shipId: h.id,
      aboard: h.aboard,
      capacity: h.capacity,
      banked: h.banked,
      state: h.state,
      holding: h.holding,
    })),
    ended: state.ended,
    outcome: state.outcome,
    rating: state.rating,
  };
}
