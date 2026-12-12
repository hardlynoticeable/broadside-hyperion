// Mission catalog: pure data for the MISSION SELECT screen (no DOM, no three, no src/ imports).
//
// Card shape:
//   id                  string, stable card id
//   title               string, uppercase LCARS title
//   modes               string[], match modes; primary first
//   sizeOptions         [{ mode, label }] size pill choices, [] when none
//   briefing            string, 2-3 short in-universe sentences
//   recommendedPlayers  string, e.g. '2-6 PLAYERS'
//   diagram             data only, rendered to SVG elsewhere:
//                       { alliances: string[], objective: 'transport'|'outpost'|null,
//                         arrows: [{ from, to }] }
//                       'from'/'to' name an alliance id or the objective ('objective').

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}

export const MISSIONS = deepFreeze([
  {
    id: 'duel',
    title: 'DUEL',
    modes: ['1v1'],
    sizeOptions: [],
    briefing:
      'TWO CAPTAINS, ONE SECTOR. NO ALLIES, NO RETREAT. THE LAST HULL STANDING OWNS THE VOID.',
    recommendedPlayers: '2-6 PLAYERS',
    diagram: { alliances: ['alpha', 'omega'], objective: null, arrows: [{ from: 'alpha', to: 'omega' }, { from: 'omega', to: 'alpha' }] },
  },
  {
    id: 'squadron',
    title: 'SQUADRON BATTLE',
    modes: ['2v2', '3v3'],
    sizeOptions: [{ mode: '2v2', label: '2v2' }, { mode: '3v3', label: '3v3' }],
    briefing:
      'TWO FLEETS CLOSE ACROSS OPEN SPACE. COORDINATE FIRE, COVER YOUR WINGMEN AND BREAK THE ENEMY LINE.',
    recommendedPlayers: '4-18 PLAYERS',
    diagram: { alliances: ['alpha', 'omega'], objective: null, arrows: [{ from: 'alpha', to: 'omega' }, { from: 'omega', to: 'alpha' }] },
  },
  {
    id: 'three_way',
    title: 'THREE-WAY WAR',
    modes: ['1v1v1', '2v2v2'],
    sizeOptions: [{ mode: '1v1v1', label: '1v1v1' }, { mode: '2v2v2', label: '2v2v2' }],
    briefing:
      'THREE POWERS CLAIM ONE SECTOR. EVERY ALLIANCE IS A TARGET AND EVERY TRUCE IS TEMPORARY. STRIKE THE WEAK AND WATCH YOUR BACK.',
    recommendedPlayers: '3-18 PLAYERS',
    diagram: {
      alliances: ['alpha', 'omega', 'sigma'],
      objective: null,
      arrows: [{ from: 'alpha', to: 'omega' }, { from: 'omega', to: 'sigma' }, { from: 'sigma', to: 'alpha' }],
    },
  },
  {
    id: 'ffa',
    title: 'FREE-FOR-ALL',
    modes: ['ffa'],
    sizeOptions: [],
    briefing:
      'EVERY SHIP FOR ITSELF. NO ALLIANCES, NO MERCY. SURVIVE THE MELEE.',
    recommendedPlayers: '3-6 SHIPS',
    diagram: { alliances: ['alpha', 'omega', 'sigma'], objective: null, arrows: [] },
  },
  {
    id: 'outpost_defense',
    title: 'OUTPOST DEFENSE',
    modes: ['wave_raid'],
    sizeOptions: [],
    briefing:
      'OUTPOST HYPERION IS UNDER SIEGE. HOLD THE LINE AGAINST ESCALATING WAVES OF RAIDERS. THE STATION MUST NOT FALL.',
    recommendedPlayers: '1-9 PLAYERS',
    diagram: { alliances: ['alpha', 'omega'], objective: 'outpost', arrows: [{ from: 'omega', to: 'objective' }, { from: 'alpha', to: 'omega' }] },
  },
  {
    id: 'kobayashi_maru',
    title: 'KOBAYASHI MARU',
    modes: ['kobayashi_maru'],
    sizeOptions: [],
    briefing:
      'A CRIPPLED CIVILIAN TRANSPORT DRIFTS DEAD IN SPACE. HOLD STATION TO TAKE SURVIVORS ABOARD WHILE RAIDERS SWARM IN. THIS RESCUE CANNOT BE WON, ONLY SURVIVED.',
    recommendedPlayers: '1-9 PLAYERS',
    diagram: { alliances: ['alpha', 'omega'], objective: 'transport', arrows: [{ from: 'alpha', to: 'objective' }, { from: 'omega', to: 'objective' }] },
  },
]);

export const MISSION_MODE_LABELS = Object.freeze({
  '1v1': '1V1 DUEL',
  '2v2': '2V2 SQUAD',
  '3v3': '3V3 FLEET',
  ffa: 'FFA (4 SHIPS)',
  coop: 'CO-OP RAID',
  wave_raid: 'WAVE RAID (OUTPOST)',
  '1v1v1': '1V1V1 THREE-WAY',
  '2v2v2': '2V2V2 THREE-WAY',
  kobayashi_maru: 'KOBAYASHI MARU',
});

export function getMissionForMode(matchMode) {
  return MISSIONS.find((m) => m.modes.includes(matchMode)) || null;
}

export function getMissionTitle(matchMode) {
  if (matchMode === 'coop') return 'CO-OP SKIRMISH';
  const m = getMissionForMode(matchMode);
  return m ? m.title : '';
}
