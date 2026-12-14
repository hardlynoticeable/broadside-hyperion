/**
 * Co-Op Wave Raid ("Defense of Outpost Hyperion") simulation module.
 * Pure deterministic helpers for Outpost Hyperion state, damage, docking ring healing,
 * and 5-wave escalating raider + Wave 5 boss definitions.
 */

export const WAVE_RAID_MAX_WAVES = 5;
export const OUTPOST_MAX_HP = 3000;
export const OUTPOST_MAX_SHIELD = 1200;
export const OUTPOST_RADIUS = 140;
export const OUTPOST_DOCKING_RADIUS = 280;
export const WAVE_INTERMISSION_SEC = 8;

export const WAVE_DEFINITIONS = Object.freeze([
  Object.freeze({
    wave: 1,
    label: 'WAVE 1 — SCOUT VANGUARD',
    ships: Object.freeze([{ hullClass: 'rocinante' }, { hullClass: 'rocinante' }]),
  }),
  Object.freeze({
    wave: 2,
    label: 'WAVE 2 — FRIGATE SKIRMISHERS',
    ships: Object.freeze([{ hullClass: 'nebulon_b' }, { hullClass: 'nebulon_b' }, { hullClass: 'rocinante' }]),
  }),
  Object.freeze({
    wave: 3,
    label: 'WAVE 3 — HEAVY ASSAULT WING',
    ships: Object.freeze([{ hullClass: 'nebulon_b' }, { hullClass: 'nebulon_b' }, { hullClass: 'nebulon_b' }, { hullClass: 'rocinante' }]),
  }),
  Object.freeze({
    wave: 4,
    label: 'WAVE 4 — DREADNOUGHT STRIKE GROUP',
    ships: Object.freeze([{ hullClass: 'yamato' }, { hullClass: 'nebulon_b' }, { hullClass: 'nebulon_b' }]),
  }),
  Object.freeze({
    wave: 5,
    label: 'WAVE 5 — COMMAND DREADNOUGHT BOSS',
    ships: Object.freeze([
      { hullClass: 'yamato', isBoss: true, hpMultiplier: 1.4, name: 'KRS LEVIATHAN' },
      { hullClass: 'nebulon_b' },
      { hullClass: 'nebulon_b' },
    ]),
  }),
]);

export function createOutpostHyperion(pos = { x: 0, y: 0, z: 0 }) {
  return {
    id: 'outpost_hyperion',
    name: 'OUTPOST HYPERION',
    alliance: 'alpha',
    pos: { x: pos.x ?? 0, y: pos.y ?? 0, z: pos.z ?? 0 },
    radius: OUTPOST_RADIUS,
    dockingRadius: OUTPOST_DOCKING_RADIUS,
    hullHp: OUTPOST_MAX_HP,
    maxHullHp: OUTPOST_MAX_HP,
    shieldHp: OUTPOST_MAX_SHIELD,
    maxShieldHp: OUTPOST_MAX_SHIELD,
    destroyed: false,
    dockingRingAngle: 0,
  };
}

export function createWaveRaidState(seed = 12345) {
  return {
    active: true,
    seed,
    wave: 0,
    maxWaves: WAVE_RAID_MAX_WAVES,
    phase: 'intermission',
    waveTimer: 3,
    outpost: createOutpostHyperion({ x: 0, y: 0, z: 0 }),
    banner: 'DEFEND OUTPOST HYPERION — WAVE 1 INBOUND',
    raidersRemaining: 0,
    bossId: null,
  };
}

export function damageOutpost(outpost, amount) {
  if (!outpost || outpost.destroyed || !(amount > 0)) {
    return { shieldAbsorbed: 0, hullDamage: 0, destroyedNow: false };
  }
  let remaining = amount;
  let shieldAbsorbed = 0;
  if (outpost.shieldHp > 0) {
    shieldAbsorbed = Math.min(outpost.shieldHp, remaining);
    outpost.shieldHp = Math.max(0, outpost.shieldHp - shieldAbsorbed);
    remaining -= shieldAbsorbed;
  }
  let hullDamage = 0;
  let destroyedNow = false;
  if (remaining > 0) {
    hullDamage = Math.min(outpost.hullHp, remaining);
    outpost.hullHp = Math.max(0, outpost.hullHp - hullDamage);
    if (outpost.hullHp <= 0) {
      outpost.hullHp = 0;
      outpost.destroyed = true;
      destroyedNow = true;
    }
  }
  return { shieldAbsorbed, hullDamage, destroyedNow };
}

export function stepOutpostDocking(outpost, alphaShips = [], dt = 1 / 60, allowHeal = false) {
  if (!outpost || outpost.destroyed) return [];
  outpost.dockingRingAngle = (outpost.dockingRingAngle + dt * 0.45) % (Math.PI * 2);
  if (outpost.shieldHp < outpost.maxShieldHp) {
    outpost.shieldHp = Math.min(outpost.maxShieldHp, outpost.shieldHp + 15 * dt);
  }
  if (!allowHeal) return [];

  const healed = [];
  for (const ship of alphaShips) {
    if (!ship || ship.destroyed || (ship.hullHp !== undefined && ship.hullHp <= 0) || !ship.body?.pos) continue;
    const dx = ship.body.pos.x - outpost.pos.x;
    const dy = ship.body.pos.y - outpost.pos.y;
    const dz = (ship.body.pos.z || 0) - (outpost.pos.z || 0);
    if (Math.hypot(dx, dy, dz) <= outpost.dockingRadius) {
      if (ship.hullHp < ship.maxHullHp) {
        ship.hullHp = Math.min(ship.maxHullHp, ship.hullHp + 12 * dt);
        ship.body.hullHp = ship.hullHp;
      }
      if (ship.shields?.hasShields !== false && ship.shields?.quadrants) {
        for (const q of Object.values(ship.shields.quadrants)) {
          if (q && q.hp < q.maxHp) {
            q.hp = Math.min(q.maxHp, q.hp + 20 * dt);
          }
        }
      }
      healed.push(ship.id);
    }
  }
  return healed;
}

export function serializeWaveRaid(wr) {
  if (!wr) return null;
  return {
    active: Boolean(wr.active),
    wave: wr.wave,
    maxWaves: wr.maxWaves,
    phase: wr.phase,
    waveTimer: Math.round((wr.waveTimer || 0) * 10) / 10,
    banner: wr.banner || null,
    raidersRemaining: wr.raidersRemaining || 0,
    bossId: wr.bossId || null,
    outpost: wr.outpost
      ? {
          id: wr.outpost.id,
          name: wr.outpost.name,
          pos: {
            x: Math.round(wr.outpost.pos.x * 10) / 10,
            y: Math.round(wr.outpost.pos.y * 10) / 10,
            z: Math.round((wr.outpost.pos.z || 0) * 10) / 10,
          },
          radius: wr.outpost.radius,
          dockingRadius: wr.outpost.dockingRadius,
          hullHp: Math.round(wr.outpost.hullHp),
          maxHullHp: wr.outpost.maxHullHp,
          shieldHp: Math.round(wr.outpost.shieldHp),
          maxShieldHp: wr.outpost.maxShieldHp,
          destroyed: Boolean(wr.outpost.destroyed),
          dockingRingAngle: Math.round((wr.outpost.dockingRingAngle || 0) * 1000) / 1000,
        }
      : null,
  };
}

/**
 * Objective target proxy (WI-11). Wraps a stationary objective entity (Wave Raid outpost,
 * Kobayashi Maru transport) so ship-shaped AI code (`runAICrewForShip`, `AIHelm`, `AIWeapons`,
 * `selectBestHostileTarget`) can aim at it. Live view: `hullHp`, `maxHullHp`, `destroyed`,
 * `body.pos` and `weapons.hasRailgun` read through to `entity` on every access, so one proxy can be
 * created once and kept. The proxy is never a ship: it has no stations, no grid and `isObjective: true`.
 * Damage must still be applied to the underlying entity by the caller (GameRoom).
 *
 * @param {object} entity - needs `pos`, `radius`, `hullHp`, `maxHullHp`, `destroyed`
 * @param {{ alliance?: string, id?: string }} [opts]
 */
export function createObjectiveTargetProxy(entity, { alliance, id } = {}) {
  const e = entity || {};
  const body = {
    vel: { x: 0, y: 0, z: 0 },
    angle: 0,
    pitch: 0,
    rollAngle: 0,
    omega: 0,
    pitchOmega: 0,
    rollOmega: 0,
    mass: 1e9,
    length: (e.radius || OUTPOST_RADIUS) * 2,
    radius: e.radius || OUTPOST_RADIUS,
  };
  Object.defineProperty(body, 'pos', { enumerable: true, get: () => e.pos });
  Object.defineProperty(body, 'id', { enumerable: true, get: () => (id ?? e.id ?? 'objective') });
  const weapons = {
    turrets: [],
    flakSides: [],
    hasRailgun: false,
    chargeProgress: 0,
    charging: false,
  };
  const proxy = {
    id: id ?? e.id ?? 'objective',
    name: e.name || 'OBJECTIVE',
    alliance: alliance ?? e.alliance ?? 'alpha',
    team: alliance ?? e.alliance ?? 'alpha',
    hullClass: 'objective',
    isObjective: true,
    radius: e.radius || OUTPOST_RADIUS,
    body,
    weapons,
    hyperspace: { state: 'ready' },
    inNebula: false,
    weaponsOnline: false,
    sensorsOnline: false,
    targetAvailable: true,
    wormhole: { state: 'idle' },
  };
  Object.defineProperty(proxy, 'pos', { enumerable: true, get: () => e.pos });
  Object.defineProperty(proxy, 'vel', { enumerable: true, get: () => body.vel });
  Object.defineProperty(proxy, 'hullHp', { enumerable: true, get: () => e.hullHp });
  Object.defineProperty(proxy, 'maxHullHp', { enumerable: true, get: () => e.maxHullHp });
  Object.defineProperty(proxy, 'destroyed', {
    enumerable: true,
    get: () => Boolean(e.destroyed) || (e.hullHp !== undefined && e.hullHp <= 0),
  });
  return proxy;
}
