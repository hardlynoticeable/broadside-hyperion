/**
 * Pure client alliance helpers (no DOM, no three).
 *
 * getVictorLabels(snapshot) returns:
 *   { kind: 'none' | 'win' | 'tie',   // none: no winner yet
 *     winner: string|null,            // snapshot.winner (alliance id, or ship id in ffa)
 *     alliance: string|null,          // winning alliance id (null for tie / none)
 *     title: string,                  // e.g. 'VICTOR: UNS HYPERION' or 'TIE'
 *     subtitle: string,               // e.g. 'TEAM ALPHA VICTORY'
 *     banner: string }                // 'victor-alpha' | 'victor-omega' | 'victor-sigma' | ''
 */
import {
  ALLIANCE_IDS,
  getAlliance,
  getModeAlliances,
} from '../../shared/alliances/alliance-registry.js';

const FFA_LIVERY = ['alpha', 'omega', 'sigma'];

function isKnownAlliance(id) {
  return typeof id === 'string' && ALLIANCE_IDS.includes(id);
}

export function getShipAlliance(ship) {
  if (!ship) return 'alpha';
  if (isKnownAlliance(ship.alliance)) return ship.alliance;
  const id = typeof ship.id === 'string' ? ship.id : (typeof ship.team === 'string' ? ship.team : '');
  const prefix = id.split('_')[0];
  return isKnownAlliance(prefix) ? prefix : 'alpha';
}

export function isAllied(a, b) {
  return getShipAlliance(a) === getShipAlliance(b);
}

function shipList(snapshot) {
  const ships = snapshot?.ships;
  if (!ships) return [];
  const list = Array.isArray(ships) ? ships : Object.keys(ships).map((k) => {
    const s = ships[k];
    return s && s.id === undefined ? { ...s, id: k } : s;
  });
  return list.filter(Boolean);
}

export function getAllianceShips(snapshot, alliance) {
  return shipList(snapshot).filter((s) => getShipAlliance(s) === alliance);
}

export function getHostileShips(snapshot, me) {
  const mine = getShipAlliance(me);
  const myId = me?.id;
  return shipList(snapshot).filter((s) => getShipAlliance(s) !== mine && (myId === undefined || s.id !== myId));
}

export function getLiveryTeam(ship, index, matchMode) {
  if (matchMode === 'ffa') {
    const i = Number.isFinite(index) ? Math.max(0, Math.floor(index)) : 0;
    return FFA_LIVERY[i % FFA_LIVERY.length];
  }
  return getShipAlliance(ship);
}

export function getAllianceColor(alliance) {
  return getAlliance(alliance).color;
}

export function getAllianceDisplayName(alliance) {
  return getAlliance(alliance).display;
}

export function getAllianceFaction(alliance) {
  return getAlliance(alliance).faction;
}

function defaultNameForId(id, alliance) {
  const a = getAlliance(alliance);
  const ffa = /^ship_(\d+)$/.exec(id || '');
  if (ffa) return `VANGUARD-${parseInt(ffa[1], 10)}`;
  const m = /^(?:[a-z]+)_(\d+)$/.exec(id || '');
  if (!m) {
    return id === alliance || !id ? a.names[0] : null;
  }
  const n = parseInt(m[1], 10);
  if (n >= 1 && n <= a.names.length) return a.names[n - 1];
  return `${a.extraName}-${n}`;
}

export function getShipDisplayName(ship) {
  if (!ship) return getAlliance('alpha').names[0];
  if (typeof ship.name === 'string' && ship.name) return ship.name;
  const alliance = getShipAlliance(ship);
  const id = typeof ship.id === 'string' ? ship.id : ship.team;
  const byId = defaultNameForId(id, alliance);
  if (byId) return byId;
  if (typeof id === 'string' && id) return id.toUpperCase().replace(/_/g, '-');
  return getAlliance(alliance).names[0];
}

function isFfa(snapshot) {
  return snapshot?.matchMode === 'ffa';
}

export function isWinner(snapshot, myShipId) {
  const w = snapshot?.winner;
  if (!w || w === 'tie') return false;
  if (isFfa(snapshot)) return w === myShipId;
  const mine = snapshot?.ships?.[myShipId];
  const myAlliance = getShipAlliance(mine || { id: myShipId });
  return myAlliance === w;
}

export function getVictorLabels(snapshot) {
  const w = snapshot?.winner;
  if (!w) {
    return { kind: 'none', winner: null, alliance: null, title: '', subtitle: '', banner: '' };
  }
  if (w === 'tie') {
    return {
      kind: 'tie', winner: 'tie', alliance: null,
      title: 'TIE', subtitle: 'MUTUAL DESTRUCTION \u2014 NO SURVIVORS', banner: '',
    };
  }
  if (isFfa(snapshot)) {
    const ship = snapshot?.ships?.[w] || { id: w };
    const alliance = getShipAlliance(ship);
    return {
      kind: 'win', winner: w, alliance,
      title: `VICTOR: ${getShipDisplayName(ship)}`,
      subtitle: 'FREE-FOR-ALL VICTORY',
      banner: '',
    };
  }
  const alliance = isKnownAlliance(w) ? w : getShipAlliance({ id: w });
  const a = getAlliance(alliance);
  const mode = snapshot?.matchMode;
  const oneVsOne = mode === undefined || mode === '1v1';
  const oneVsOneShip = oneVsOne ? snapshot?.ships?.[alliance] : null;
  const title = oneVsOne
    ? `VICTOR: ${oneVsOneShip ? getShipDisplayName(oneVsOneShip) : a.names[0]}`
    : `VICTOR: ${a.faction}`;
  return {
    kind: 'win', winner: w, alliance,
    title,
    subtitle: `${a.display} VICTORY`,
    banner: `victor-${alliance}`,
  };
}

export { getModeAlliances };
