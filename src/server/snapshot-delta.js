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

const TEAMS = ['alpha', 'omega'];
const SHIP_TRACKED_KEYS = ['grid', 'capacitorStates', 'powerMap', 'drones', 'modules', 'hyperspace', 'wormhole', 'thrusters'];

/**
 * Dotted paths tracked by default. The `'sector.*'` entry is a wildcard that is
 * expanded at encode time to `sector.<key>` for every key present under
 * `snapshot.sector`. Everything not listed (events, replayFrame, projectiles,
 * scalar fields, ...) is always sent.
 * @type {readonly string[]}
 */
export const DEFAULT_TRACKED_PATHS = Object.freeze([
  'players',
  'drydock',
  'sector.*',
  ...TEAMS.flatMap((t) => SHIP_TRACKED_KEYS.map((k) => `ships.${t}.${k}`)),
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
  if (!player || player.isSpectator || !player.team || !player.station) {
    return 'public';
  }
  if (player.station === 'engineer') {
    return `${player.team}:engineer`;
  }
  return `${player.team}:crew`;
}

/**
 * Produces a shallow-cloned snapshot tailored for a specific broadcast audience.
 * Never mutates `fullSnapshot`.
 * @param {object} fullSnapshot
 * @param {string} audienceKey
 * @param {{ room?: object }} [options]
 * @returns {object}
 */
export function scopeSnapshotForAudience(fullSnapshot, audienceKey, { room } = {}) {
  if (!fullSnapshot || typeof fullSnapshot !== 'object' || !fullSnapshot.ships) {
    return fullSnapshot;
  }

  const key = typeof audienceKey === 'string' && audienceKey ? audienceKey : 'public';
  const isPublic = key === 'public' || !key.includes(':');
  const [ownTeam, role] = isPublic ? [null, null] : key.split(':');
  const isEngineer = !isPublic && role === 'engineer';
  const enemyTeam = ownTeam === 'alpha' ? 'omega' : (ownTeam === 'omega' ? 'alpha' : null);

  const ships = { ...fullSnapshot.ships };
  for (const team of Object.keys(ships)) {
    const shipSnap = ships[team];
    if (!shipSnap) continue;
    const extras = getShipWireExtras(shipSnap);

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
      };
    }
  }

  if (!isPublic && ownTeam && enemyTeam) {
    const ownShip = ships[ownTeam];
    const enemyShip = ships[enemyTeam];
    if (
      ownShip &&
      enemyShip &&
      (ownShip.targetAvailable === false || ownShip.enemyHiddenInNebula === true || enemyShip.enemyHiddenInNebula === true)
    ) {
      ships[enemyTeam] = {
        ...enemyShip,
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
        ...(enemyShip.weapons ? { weapons: { ...enemyShip.weapons, activeOrders: null } } : {}),
        ...(enemyShip.hyperspace
          ? { hyperspace: { ...enemyShip.hyperspace, originPos: null, destinationPos: null } }
          : {}),
      };
    }
  }

  return {
    ...fullSnapshot,
    ships,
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
    if (path.endsWith('.*')) {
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
