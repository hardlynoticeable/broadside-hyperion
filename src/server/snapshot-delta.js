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
const SHIP_TRACKED_KEYS = ['grid', 'powerMap', 'drones', 'modules', 'hyperspace', 'wormhole', 'thrusters'];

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

  function reset() {
    seq = 0;
    stored = new Map();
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
    const unchanged = [];
    const omitted = [];

    for (const path of paths) {
      const parts = path.split('.');
      const parent = resolve(snapshot, parts.slice(0, -1));
      if (parent === null || typeof parent !== 'object') continue;
      const value = parent[parts[parts.length - 1]];
      if (value === undefined) continue;
      const str = JSON.stringify(value);
      if (baseSeq !== null && stored.get(path) === str) {
        unchanged.push(path);
        omitted.push(parts);
      }
      nextStored.set(path, str);
    }
    stored = nextStored;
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
