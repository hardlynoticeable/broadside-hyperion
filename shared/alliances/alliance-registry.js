/**
 * BROADSIDE HYPERION - Alliance (Team) Registry (Single Source of Truth)
 *
 * Pure ES module (zero Three.js, zero DOM, zero src/ or public/ imports).
 * Shared by the Node server (src/) and browser consoles (served at /shared/alliances/).
 */

function deepFreeze(obj) {
  if (obj === null || typeof obj !== 'object') return obj;
  Object.freeze(obj);
  for (const key of Object.keys(obj)) {
    deepFreeze(obj[key]);
  }
  return obj;
}

export const ALLIANCES = deepFreeze({
  alpha: {
    id: 'alpha',
    display: 'TEAM ALPHA',
    faction: 'TERRAN SECTOR COMMAND',
    prefix: 'UNS',
    color: '#38bdf8',
    colorHex: 0x38bdf8,
    rgb: [56, 189, 248],
    accentHex: 0xf59e0b,
    names: ['UNS HYPERION', 'UNS VALKYRIE', 'UNS RESOLUTE'],
    extraName: 'UNS WING',
  },
  omega: {
    id: 'omega',
    display: 'TEAM OMEGA',
    faction: 'KORATH COMBAT FLOTILLA',
    prefix: 'KRS',
    color: '#f43f5e',
    colorHex: 0xf43f5e,
    rgb: [244, 63, 94],
    accentHex: 0xea580c,
    names: ['KRS VANGUARD', 'KRS NEMESIS', 'KRS TYRANT'],
    extraName: 'KRS RAIDER',
  },
  sigma: {
    id: 'sigma',
    display: 'TEAM SIGMA',
    faction: 'AURELIAN CONCORD',
    prefix: 'ACS',
    color: '#14b8a6',
    colorHex: 0x14b8a6,
    rgb: [20, 184, 166],
    accentHex: 0xe2e8f0,
    names: ['ACS MERIDIAN', 'ACS SENTINEL', 'ACS HALCYON'],
    extraName: 'ACS WARDEN',
  },
});

export const ALLIANCE_IDS = Object.freeze(['alpha', 'omega', 'sigma']);
export const MAX_SHIPS_TOTAL = 6;
export const MAX_SHIPS_PER_ALLIANCE = 3;

/** Returns the alliance record for an id; unknown ids fall back to alpha. */
export function getAlliance(id) {
  return Object.prototype.hasOwnProperty.call(ALLIANCES, id) ? ALLIANCES[id] : ALLIANCES.alpha;
}

/** Alliances that field ships in a match mode. */
export function getModeAlliances(matchMode) {
  switch (matchMode) {
    case '1v1v1':
    case '2v2v2':
    case 'ffa':
      return ['alpha', 'omega', 'sigma'];
    default:
      return ['alpha', 'omega'];
  }
}
