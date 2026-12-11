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

const SHIP_TRACKED_KEYS = ['grid', 'capacitorStates', 'powerMap', 'drones', 'modules', 'hyperspace', 'wormhole', 'thrusters'];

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

/**
 * Produces a shallow-cloned snapshot tailored for a specific broadcast audience.
 * Never mutates `fullSnapshot`.
 * @param {object} fullSnapshot
 * @param {string} audienceKey
 * @param {{ room?: object, wireCompact?: boolean }} [options]
 * @returns {object}
 */
export function scopeSnapshotForAudience(fullSnapshot, audienceKey, { room, wireCompact = true } = {}) {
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
    if (path.startsWith('ships.*.')) {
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
