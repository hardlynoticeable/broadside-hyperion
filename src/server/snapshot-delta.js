/**
 * Snapshot delta encoder (server side).
 *
 * Deltas are relative to the previous BROADCAST (not per-client): the encoder
 * serializes each tracked path once per broadcast, compares it with the string
 * stored from the previous encode, and omits unchanged paths from the delta
 * message. The caller (app.js) decides per socket whether the delta or the full
 * message can be sent, using `seq` / `baseSeq`.
 *
 * Protocol (see PLAN.md "Protocol spec"):
 *   full : { type: 'snapshot', seq, snapshot }
 *   delta: { type: 'snapshot', seq, baseSeq, unchanged: [path, ...], snapshot }
 */

const SHIP_TRACKED_KEYS = ['grid', 'capacitorStates', 'powerMap', 'drones', 'modules', 'hyperspace', 'wormhole', 'thrusters', 'shields', 'thermal', 'mainDrive', 'weapons', 'reactorMeltdown', 'bridgeCombos'];

/**
 * Dotted paths tracked by default. The `'sector.*'` entry is a wildcard that is
 * expanded at encode time to `sector.<key>` for every key present under
 * `snapshot.sector`, and `'ships.*.<key>'` expands for every ship in `snapshot.ships`.
 * Everything not listed (events, replayFrame, projectiles, scalar fields, ...) is always sent.
 * @type {readonly string[]}
 */
export const DEFAULT_TRACKED_PATHS = Object.freeze([
  'players',
  'drydock',
  'sector.*',
  ...SHIP_TRACKED_KEYS.map((k) => `ships.*.${k}`),
]);

const wireImmutable = new WeakSet();

/**
 * Mark an object as wire-immutable. When the encoder sees the SAME reference at
 * a tracked path as in the previous encode, it reuses the stored JSON string
 * instead of calling JSON.stringify again.
 *
 * CONTRACT: a marked object (and everything reachable from it) must NEVER be
 * mutated after marking; produce a new object instead. Mutating it would make
 * the encoder report the path as unchanged and corrupt the client's state.
 * @template T
 * @param {T} obj
 * @returns {T}
 */
export function markWireImmutable(obj) {
  if (obj !== null && typeof obj === 'object') wireImmutable.add(obj);
  return obj;
}

const shipWireExtras = new WeakMap();
const strippedPowerMapCache = new WeakMap();
const strippedSetPowerMapCache = new WeakMap();

/**
 * Attaches wire-scoping helpers (gridNoCharge, capacitorStates, powerMapNoPaths)
 * to a serialized ship object without adding enumerable keys to room.getSnapshot().
 */
export function attachShipWireExtras(shipSnap, extras) {
  if (shipSnap && typeof shipSnap === 'object' && extras) {
    shipWireExtras.set(shipSnap, extras);
  }
  return shipSnap;
}

/**
 * Retrieves wire-scoping extras attached by GameRoom.serializeShip().
 */
export function getShipWireExtras(shipSnap) {
  return (shipSnap && typeof shipSnap === 'object') ? shipWireExtras.get(shipSnap) : undefined;
}

function stripPowerMapSets(powerMap) {
  if (!powerMap || typeof powerMap !== 'object') return powerMap ?? null;
  if (!('powerSideReached' in powerMap) && !('coolantSideReached' in powerMap)) {
    return powerMap;
  }
  const hit = strippedSetPowerMapCache.get(powerMap);
  if (hit) return hit;
  const copy = { ...powerMap };
  delete copy.powerSideReached;
  delete copy.coolantSideReached;
  markWireImmutable(copy);
  strippedSetPowerMapCache.set(powerMap, copy);
  return copy;
}

function stripPowerMapPaths(powerMap) {
  if (!powerMap || typeof powerMap !== 'object') return powerMap ?? null;
  const hit = strippedPowerMapCache.get(powerMap);
  if (hit) return hit;
  const copy = { ...powerMap };
  delete copy.powerSideReached;
  delete copy.coolantSideReached;
  delete copy.powerPaths;
  delete copy.coolantPaths;
  delete copy.reactorCoolantPath;
  delete copy.reactorCoolantPaths;
  markWireImmutable(copy);
  strippedPowerMapCache.set(powerMap, copy);
  return copy;
}

/**
 * Resolves the broadcast audience key for a connected player.
 * @param {{ isSpectator?: boolean, team?: string|null, station?: string|null } | null | undefined} player
 * @returns {string}
 */
export function resolveAudienceKey(player) {
  const shipKey = player?.shipId || player?.team;
  if (!player || player.isSpectator || !shipKey || !player.station) {
    return 'public';
  }
  if (player.station === 'engineer') {
    return `${shipKey}:engineer`;
  }
  return `${shipKey}:crew`;
}

/**
 * Pack a serialized turret object into a compact 4-element (healthy/idle) or 7-element tuple.
 * `[id, yawQ, elevQ, flags (, health, heatC, cooldownMs)]`
 */
export function packTurretTuple(t) {
  if (Array.isArray(t)) return t;
  const yawQ = Math.round((t.yaw || 0) * 2000);
  const elevQ = Math.round((t.elev || 0) * 2000);
  const powered = t.powered !== undefined ? Boolean(t.powered) : true;
  const flags =
    (t.inArc ? 1 : 0) |
    (t.onTarget ? 2 : 0) |
    (t.firing ? 4 : 0) |
    (t.disabled ? 8 : 0) |
    (powered ? 16 : 0) |
    (t.overheated ? 32 : 0) |
    (t.failed ? 64 : 0);
  const health = t.health ?? 100;
  const heat = t.heat ?? 0;
  const cooldown = t.cooldown ?? 0;
  if (health === 100 && !heat && !cooldown) {
    return [t.id, yawQ, elevQ, flags];
  }
  return [
    t.id,
    yawQ,
    elevQ,
    flags,
    Math.round(health),
    Math.round(heat * 100),
    Math.round(cooldown * 1000),
  ];
}

/**
 * Pack a serialized projectile object into a compact tuple, trimming trailing default 0/null
 * entries after index 12 (lifetime).
 */
export function packProjectileTuple(p) {
  if (Array.isArray(p)) return p;
  const tuple = [
    p.id,
    p.type,
    p.shooterId,
    Math.round(p.pos.x * 10),
    Math.round(p.pos.y * 10),
    Math.round((p.pos.z || 0) * 10),
    Math.round(p.vel.x * 10),
    Math.round(p.vel.y * 10),
    Math.round((p.vel.z || 0) * 10),
    p.aimAngle != null ? Math.round(p.aimAngle * 2000) : null,
    Math.round((p.aimPitch || 0) * 2000),
    p.radius,
    p.lifetime != null ? Math.round(p.lifetime * 100) : null,
    p.mainGun ? 1 : 0,
    p.torpedoType ?? null,
    p.turretId ?? null,
  ];
  while (tuple.length > 13) {
    const last = tuple[tuple.length - 1];
    if (last === 0 || last === null || last === undefined) {
      tuple.pop();
    } else {
      break;
    }
  }
  return tuple;
}

// ---------------------------------------------------------------------------
// Slim ship views (WI-09): non-own ships (allies included) and every ship on the
// 'public' (/spectate) audience carry only the fields clients read for ships
// that are not the viewer's own. See tests/server/slim-views.test.js.
// ---------------------------------------------------------------------------

const WEAPONS_SLIM_DROP = new Set([
  'railgunHeat', 'torpedoHeat', 'railgunLocalAngle', 'railgunLocalPitch', 'railgunTargetPitch',
  'railgunSlewRate', 'aimPitch', 'cooldown', 'stabilizerHealth', 'stabilizerPowered',
  'stabilizerPower', 'targetedSubsystem',
]);
const SLIM_ANGLE_KEYS = new Set(['railgunAngle', 'railgunTargetAngle', 'railgunPitch']);
const WEAPONS_SLIM_COOLDOWNS = new Set(['railgunCooldown', 'torpedoCooldown', 'flakCooldown']);
const THERMAL_SLIM_SYSTEMS = ['rcs', 'mainDrive', 'sas', 'laser', 'railgun', 'torpedo', 'flak', 'shields'];

/**
 * Volatile slim fields (turret poses, railgun angles, RCS plume flicker) of OTHER ships refresh at most every
 * SLIM_VOLATILE_HOLD broadcasts (30 Hz / 5 = 6 Hz) unless a structural field (health, power, flags, charge...)
 * changed. The snapshot interpolator bridges the steps.
 */
export const SLIM_VOLATILE_HOLD = 5;
const slimHoldCaches = new WeakMap();

function holdVolatile(holdScope, shipId, field, built, structuralView) {
  // Without a scope (a GameRoom) nothing is held, so values are always exact.
  if (built === null || typeof built !== 'object' || !holdScope || typeof holdScope !== 'object') return built;
  let slimHoldCache = slimHoldCaches.get(holdScope);
  if (!slimHoldCache) {
    slimHoldCache = new Map();
    slimHoldCaches.set(holdScope, slimHoldCache);
  }
  const key = `${shipId}:${field}`;
  const sig = JSON.stringify(structuralView(built));
  const hit = slimHoldCache.get(key);
  if (hit && hit.sig === sig && hit.age < SLIM_VOLATILE_HOLD - 1) {
    hit.age++;
    return hit.obj;
  }
  markWireImmutable(built);
  slimHoldCache.set(key, { sig, obj: built, age: 0 });
  return built;
}

function weaponsStructure(w) {
  const out = { ...w };
  delete out.railgunAngle;
  delete out.railgunTargetAngle;
  delete out.railgunPitch;
  if (Array.isArray(out.turrets)) {
    // inArc / onTarget / firing (flag bits 1|2|4) flicker with every aim change, so they are held like the poses.
    out.turrets = out.turrets.map((t) => (Array.isArray(t) ? [t[0], t[3] & ~7, t[4]] : { ...t, yaw: 0, elev: 0, inArc: false, onTarget: false, firing: false }));
  }
  if (out.mainGun && typeof out.mainGun === 'object') out.mainGun = { ...out.mainGun, alignErr: 0, inCone: false };
  if (Array.isArray(out.pdcs)) out.pdcs = out.pdcs.map((d) => ({ id: d.id }));
  return out;
}

function thrustersStructure(th) {
  const out = {};
  for (const k of Object.keys(th)) out[k] = [th[k]?.health, th[k]?.powered];
  return out;
}

const slimShipCache = new WeakMap();
const slimShipCacheCompact = new WeakMap();
const slimWireCache = new Map();

const round = (v, dp) => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return v;
  const m = 10 ** dp;
  return Math.round(v * m) / m;
};

/** Returns a previously emitted (identical JSON) object so the encoder can use its identity short-circuit. */
function stableWire(shipId, field, obj) {
  if (obj === null || typeof obj !== 'object') return obj;
  const key = `${shipId}:${field}`;
  const json = JSON.stringify(obj);
  const hit = slimWireCache.get(key);
  if (hit && hit.json === json) return hit.obj;
  markWireImmutable(obj);
  slimWireCache.set(key, { json, obj });
  return obj;
}

function slimTurret(t, compact) {
  if (Array.isArray(t)) {
    // [id, yawQ, elevQ, flags (, health, heatC, cooldownMs)] -> drop heat and cooldown, 0.002 rad angles
    const row = t.length > 5 ? t.slice(0, 5) : t.slice();
    row[1] = Math.round(row[1] / 4) * 4;
    row[2] = Math.round(row[2] / 4) * 4;
    return row;
  }
  if (!t || typeof t !== 'object') return t;
  if (compact) return slimTurret(packTurretTuple({ ...t, heat: 0, cooldown: 0 }), true);
  const { heat, cooldown, ...rest } = t;
  return { ...rest, yaw: round(rest.yaw, 3), elev: round(rest.elev, 3) };
}

function slimWeapons(w, compact) {
  if (!w || typeof w !== 'object') return w ?? null;
  const out = {};
  for (const k of Object.keys(w)) {
    if (WEAPONS_SLIM_DROP.has(k)) continue;
    const v = w[k];
    if (k === 'turrets' && Array.isArray(v)) out.turrets = v.map((t) => slimTurret(t, compact));
    else if (WEAPONS_SLIM_COOLDOWNS.has(k)) out[k] = round(v, 1);
    else if (k === 'heat') out[k] = Math.round(v);
    else if (SLIM_ANGLE_KEYS.has(k)) out[k] = round(v, 2);
    else if (k === 'pdcs' && Array.isArray(v)) out.pdcs = v.map((d) => (d && typeof d === 'object' ? { ...d, ...(typeof d.yaw === 'number' ? { yaw: round(d.yaw, 2) } : {}), ...(typeof d.elev === 'number' ? { elev: round(d.elev, 2) } : {}) } : d));
    else if (k === 'mainGun' && v && typeof v === 'object') out[k] = { ...v, ...(typeof v.alignErr === 'number' ? { alignErr: round(v.alignErr, 2) } : {}) };
    else out[k] = v;
  }
  return out;
}

function slimThermal(th) {
  if (!th || typeof th !== 'object') return th ?? null;
  const out = {};
  for (const k of THERMAL_SLIM_SYSTEMS) {
    const e = th[k];
    if (e && typeof e === 'object') out[k] = { overheated: e.overheated, failed: e.failed };
  }
  return out;
}

function slimShields(sh) {
  if (!sh || typeof sh !== 'object') return sh ?? null;
  const out = {};
  if ('hasShields' in sh) out.hasShields = sh.hasShields;
  if (sh.hp && typeof sh.hp === 'object') {
    out.hp = {};
    for (const q of Object.keys(sh.hp)) out.hp[q] = round(sh.hp[q], 0);
  }
  for (const k of ['maxHp', 'failed', 'online', 'emitterHealth']) {
    if (sh[k] !== undefined) out[k] = sh[k];
  }
  return out;
}

function slimThrusters(th) {
  if (!th || typeof th !== 'object') return th ?? null;
  const out = {};
  for (const k of Object.keys(th)) {
    const j = th[k];
    out[k] = j && typeof j === 'object'
      ? { health: Math.round(j.health ?? 0), powered: j.powered, throttle: round(Math.round((j.throttle ?? 0) * 2) / 2, 1), isFiring: j.isFiring }
      : j;
  }
  return out;
}

function slimMainDrive(md) {
  if (!md || typeof md !== 'object') return md ?? null;
  return {
    health: Math.round(md.health ?? 0),
    powered: md.powered,
    throttle: round(Math.round((md.throttle ?? 0) * 4) / 4, 2),
    isFiring: md.isFiring,
    gimbalYaw: round(Math.round((md.gimbalYaw ?? 0) * 5) / 5, 1),
    gimbalPitch: round(Math.round((md.gimbalPitch ?? 0) * 5) / 5, 1),
    overheated: md.overheated,
    failed: md.failed,
  };
}

const slimPowerMapCache = new WeakMap();
function slimPowerMap(pm) {
  if (!pm || typeof pm !== 'object') return pm ?? null;
  const hit = slimPowerMapCache.get(pm);
  if (hit) return hit;
  const out = {};
  for (const k of Object.keys(pm)) {
    const v = pm[k];
    if (v === null || typeof v !== 'object') out[k] = typeof v === 'number' ? round(v, 3) : v;
  }
  markWireImmutable(out);
  slimPowerMapCache.set(pm, out);
  return out;
}

/**
 * Builds the slim wire view of a (non-own) serialized ship. Memoized per source ship object, so all
 * audiences of one broadcast share it. Never mutates `shipSnap`.
 * @param {object} shipSnap ship snapshot (grid/powerMap paths may already be stripped)
 * @returns {object}
 */
export function buildSlimShipView(shipSnap, { compact = false, holdScope = null } = {}) {
  if (!shipSnap || typeof shipSnap !== 'object') return shipSnap;
  const cache = compact ? slimShipCacheCompact : slimShipCache;
  const hit = cache.get(shipSnap);
  if (hit) return hit;
  const id = shipSnap.id ?? shipSnap.team ?? '?';
  const out = {
    ...shipSnap,
    grid: null,
    capacitorStates: null,
    drones: null,
    leadTarget: null,
    bridgeCombos: null,
    powerMap: slimPowerMap(shipSnap.powerMap),
  };
  if ('weapons' in shipSnap) out.weapons = holdVolatile(holdScope, `${id}:${compact ? 'c' : 'o'}`, 'weapons', slimWeapons(shipSnap.weapons, compact), (w) => (w ? weaponsStructure(w) : w));
  if ('thermal' in shipSnap) out.thermal = stableWire(id, 'thermal', slimThermal(shipSnap.thermal));
  if ('shields' in shipSnap) out.shields = stableWire(id, 'shields', slimShields(shipSnap.shields));
  if ('thrusters' in shipSnap) out.thrusters = holdVolatile(holdScope, id, 'thrusters', slimThrusters(shipSnap.thrusters), (t) => thrustersStructure(t));
  if ('mainDrive' in shipSnap) out.mainDrive = holdVolatile(holdScope, id, 'mainDrive', slimMainDrive(shipSnap.mainDrive), (m) => (m ? { health: m.health, powered: m.powered, overheated: m.overheated, failed: m.failed } : m));
  cache.set(shipSnap, out);
  return out;
}

/**
 * Produces a shallow-cloned snapshot tailored for a specific broadcast audience.
 * Never mutates `fullSnapshot`.
 * @param {object} fullSnapshot
 * @param {string} audienceKey
 * @param {{ room?: object, wireCompact?: boolean, slimOtherShips?: boolean }} [options]
 * @returns {object}
 */
export function scopeSnapshotForAudience(fullSnapshot, audienceKey, { room, wireCompact = true, slimOtherShips = false } = {}) {
  if (!fullSnapshot || typeof fullSnapshot !== 'object' || !fullSnapshot.ships) {
    return fullSnapshot;
  }

  const compact = Boolean(wireCompact && room?.getMatchManifest);
  const key = typeof audienceKey === 'string' && audienceKey ? audienceKey : 'public';
  const isPublic = key === 'public' || !key.includes(':');
  const [ownTeam, role] = isPublic ? [null, null] : key.split(':');
  const isEngineer = !isPublic && role === 'engineer';

  const ships = { ...fullSnapshot.ships };
  for (const team of Object.keys(ships)) {
    const shipSnap = ships[team];
    if (!shipSnap) continue;
    if (slimOtherShips && (isPublic || team !== ownTeam)) {
      ships[team] = buildSlimShipView(shipSnap, { compact, holdScope: room });
      continue;
    }
    const extras = getShipWireExtras(shipSnap);
    const weaponsOverride =
      compact && Array.isArray(shipSnap.weapons?.turrets)
        ? {
            weapons: {
              ...shipSnap.weapons,
              turrets: shipSnap.weapons.turrets.map(packTurretTuple),
            },
          }
        : null;

    if (!isPublic && isEngineer && team === ownTeam) {
      let gridNoCharge = extras?.gridNoCharge;
      let capacitorStates = extras?.capacitorStates;
      if (gridNoCharge === undefined && room?.ships?.[team]?.grid && typeof room.serializeGridWireNoCharge === 'function') {
        gridNoCharge = room.serializeGridWireNoCharge(room.ships[team].grid);
      }
      if (capacitorStates === undefined && room?.ships?.[team]?.grid && typeof room.serializeCapacitorStates === 'function') {
        capacitorStates = room.serializeCapacitorStates(room.ships[team].grid);
      }
      const powerMap = stripPowerMapSets(shipSnap.powerMap);
      ships[team] = {
        ...shipSnap,
        ...(gridNoCharge !== undefined ? { grid: gridNoCharge } : {}),
        capacitorStates: capacitorStates !== undefined ? capacitorStates : (shipSnap.capacitorStates ?? null),
        powerMap,
        ...(weaponsOverride || {}),
      };
    } else {
      let strippedPowerMap = extras?.powerMapNoPaths;
      if (strippedPowerMap === undefined) {
        strippedPowerMap = stripPowerMapPaths(shipSnap.powerMap);
      }
      ships[team] = {
        ...shipSnap,
        grid: null,
        capacitorStates: null,
        powerMap: strippedPowerMap,
        ...(weaponsOverride || {}),
      };
    }
  }

  if (!isPublic && ownTeam && ships[ownTeam]) {
    const ownShip = ships[ownTeam];
    const ownAlliance = ownShip.alliance || ownShip.team || ownTeam;
    const hasVisibleList = Array.isArray(ownShip.visibleHostileIds);
    for (const otherId of Object.keys(ships)) {
      if (otherId === ownTeam) continue;
      const otherShip = ships[otherId];
      if (!otherShip) continue;
      const otherAlliance = otherShip.alliance || otherShip.team || otherId;
      if (otherAlliance === ownAlliance) continue; // Allies remain visible
      const hidden = ownShip.sensorsOnline === false
        || ownShip.targetAvailable === false
        || ownShip.enemyHiddenInNebula === true
        || otherShip.enemyHiddenInNebula === true
        || (hasVisibleList && !ownShip.visibleHostileIds.includes(otherId));
      if (!hidden) continue;
      ships[otherId] = {
        ...otherShip,
        pos: null,
        vel: null,
        angle: 0,
        omega: 0,
        pitch: 0,
        pitchOmega: 0,
        rollAngle: 0,
        rollOmega: 0,
        drones: null,
        activeOrders: null,
        ...(otherShip.weapons ? { weapons: { ...otherShip.weapons, activeOrders: null } } : {}),
        ...(otherShip.hyperspace
          ? { hyperspace: { ...otherShip.hyperspace, originPos: null, destinationPos: null } }
          : {}),
      };
    }
  }

  if (!compact) {
    return {
      ...fullSnapshot,
      ships,
    };
  }

  let sector = fullSnapshot.sector;
  if (sector && typeof sector === 'object') {
    const nextSector = { ...sector };
    delete nextSector.gravityWells;
    delete nextSector.debrisFields;
    delete nextSector.debrisChunks;
    if (Array.isArray(sector.asteroids)) {
      nextSector.asteroids = sector.asteroids.map((a) => ({
        id: a.id,
        pos: a.pos,
        hp: a.hp,
        ...(a.destroyed ? { destroyed: true } : {}),
        ...(a.spinQ ? { spinQ: a.spinQ } : {}),
      }));
    }
    sector = nextSector;
  }

  const projectiles = Array.isArray(fullSnapshot.projectiles)
    ? fullSnapshot.projectiles.map(packProjectileTuple)
    : fullSnapshot.projectiles;

  let replayFrame = fullSnapshot.replayFrame;
  if (replayFrame && typeof replayFrame === 'object') {
    let rfShips = replayFrame.ships;
    if (rfShips && typeof rfShips === 'object') {
      let changed = false;
      const nextRfShips = { ...rfShips };
      for (const team of Object.keys(nextRfShips)) {
        const rs = nextRfShips[team];
        if (rs?.weapons && Array.isArray(rs.weapons.turrets)) {
          nextRfShips[team] = {
            ...rs,
            weapons: {
              ...rs.weapons,
              turrets: rs.weapons.turrets.map(packTurretTuple),
            },
          };
          changed = true;
        }
      }
      if (changed) rfShips = nextRfShips;
    }
    replayFrame = {
      ...replayFrame,
      ...(Array.isArray(replayFrame.projectiles)
        ? { projectiles: replayFrame.projectiles.map(packProjectileTuple) }
        : {}),
      ships: rfShips,
    };
  }

  return {
    ...fullSnapshot,
    ships,
    projectiles,
    sector,
    replayFrame,
  };
}

/**
 * Expand wildcard entries (`<parent>.*`) against the given snapshot.
 * @param {readonly string[]} trackedPaths
 * @param {object} snapshot
 * @returns {string[]}
 */
function expandPaths(trackedPaths, snapshot) {
  const out = [];
  for (const path of trackedPaths) {
    if (path.startsWith('ships.*.') && path.endsWith('.*')) {
      const parentSuffix = path.slice('ships.*.'.length, -2);
      const shipsObj = snapshot?.ships;
      if (shipsObj && typeof shipsObj === 'object') {
        for (const shipId of Object.keys(shipsObj)) {
          const parent = shipsObj[shipId]?.[parentSuffix];
          if (parent && typeof parent === 'object' && !Array.isArray(parent)) {
            for (const key of Object.keys(parent)) out.push(`ships.${shipId}.${parentSuffix}.${key}`);
          }
        }
      }
    } else if (path.startsWith('ships.*.')) {
      const suffix = path.slice('ships.*.'.length);
      const shipsObj = snapshot?.ships;
      if (shipsObj && typeof shipsObj === 'object') {
        for (const shipId of Object.keys(shipsObj)) out.push(`ships.${shipId}.${suffix}`);
      }
    } else if (path.endsWith('.*')) {
      const parentPath = path.slice(0, -2);
      const parent = resolve(snapshot, parentPath.split('.'));
      if (parent && typeof parent === 'object') {
        for (const key of Object.keys(parent)) out.push(`${parentPath}.${key}`);
      }
    } else {
      out.push(path);
    }
  }
  return out;
}

/** Walk `parts` from `root`; returns undefined when any step is missing. */
function resolve(root, parts) {
  let cur = root;
  for (const part of parts) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

/**
 * @param {{ trackedPaths?: readonly string[] }} [options]
 * @returns {{
 *   encode: (snapshot: object) => { seq: number, baseSeq: number|null, deltaJson: string, getFullJson: () => string },
 *   reset: () => void
 * }}
 */
export function createSnapshotDeltaEncoder({ trackedPaths = DEFAULT_TRACKED_PATHS } = {}) {
  let seq = 0;
  /** @type {Map<string, string>} path -> JSON string from the previous encode */
  let stored = new Map();
  /** @type {Map<string, object>} path -> marked-immutable value reference from the previous encode */
  let storedRef = new Map();

  function reset() {
    seq = 0;
    stored = new Map();
    storedRef = new Map();
    lastSeq = null;
  }
  let lastSeq = null;

  /**
   * Encode one broadcast. Never mutates `snapshot`.
   * @param {object} snapshot full snapshot (as returned by GameRoom.getSnapshot)
   */
  function encode(snapshot) {
    const baseSeq = lastSeq;
    seq += 1;
    const thisSeq = seq;
    const paths = expandPaths(trackedPaths, snapshot);
    const nextStored = new Map();
    const nextRef = new Map();
    const unchanged = [];
    const omitted = [];

    for (const path of paths) {
      const parts = path.split('.');
      const parent = resolve(snapshot, parts.slice(0, -1));
      if (parent === null || typeof parent !== 'object') continue;
      const value = parent[parts[parts.length - 1]];
      if (value === undefined) continue;
      const immutable = typeof value === 'object' && value !== null && wireImmutable.has(value);
      let str;
      if (immutable && storedRef.get(path) === value && stored.has(path)) {
        str = stored.get(path);
      } else {
        str = JSON.stringify(value);
      }
      if (baseSeq !== null && stored.get(path) === str) {
        unchanged.push(path);
        omitted.push(parts);
      }
      nextStored.set(path, str);
      if (immutable) nextRef.set(path, value);
    }
    stored = nextStored;
    storedRef = nextRef;
    lastSeq = thisSeq;

    let fullJson = null;
    const getFullJson = () => {
      if (fullJson === null) fullJson = JSON.stringify({ type: 'snapshot', seq: thisSeq, snapshot });
      return fullJson;
    };

    let deltaJson;
    if (baseSeq === null) {
      deltaJson = getFullJson();
    } else {
      // Shallow-copy only the objects along omitted paths, then delete the leaf keys.
      const rootCopy = { ...snapshot };
      const copies = new Map([['', rootCopy]]);
      const copyOf = (parts) => {
        const key = parts.join('.');
        let c = copies.get(key);
        if (c) return c;
        const parentCopy = copyOf(parts.slice(0, -1));
        c = { ...parentCopy[parts[parts.length - 1]] };
        parentCopy[parts[parts.length - 1]] = c;
        copies.set(key, c);
        return c;
      };
      for (const parts of omitted) {
        delete copyOf(parts.slice(0, -1))[parts[parts.length - 1]];
      }
      deltaJson = JSON.stringify({
        type: 'snapshot',
        seq: thisSeq,
        baseSeq,
        unchanged,
        snapshot: rootCopy,
      });
    }

    return { seq: thisSeq, baseSeq, deltaJson, getFullJson };
  }

  return { encode, reset };
}
