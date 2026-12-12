import { describe, it, expect } from 'vitest';
import { MISSIONS, MISSION_MODE_LABELS, getMissionForMode, getMissionTitle } from '../../public/js/missions.js';
import { MATCH_MODES } from '../../src/server/game-room.js';
import { ALLIANCE_IDS } from '../../shared/alliances/alliance-registry.js';

const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

function collectStrings(v, out = []) {
  if (typeof v === 'string') out.push(v);
  else if (v && typeof v === 'object') for (const k of Object.keys(v)) { out.push(k); collectStrings(v[k], out); }
  return out;
}

describe('missions catalog', () => {
  it('has 6 cards in order', () => {
    expect(MISSIONS.map((m) => m.title)).toEqual([
      'DUEL', 'SQUADRON BATTLE', 'THREE-WAY WAR', 'FREE-FOR-ALL', 'OUTPOST DEFENSE', 'KOBAYASHI MARU',
    ]);
    expect(MISSIONS.map((m) => m.modes[0])).toEqual(['1v1', '2v2', '1v1v1', 'ffa', 'wave_raid', 'kobayashi_maru']);
  });

  it('cards have required fields', () => {
    for (const m of MISSIONS) {
      expect(typeof m.id).toBe('string');
      expect(m.briefing.length).toBeGreaterThan(20);
      expect(m.recommendedPlayers).toMatch(/PLAYERS|SHIPS/);
      expect(Array.isArray(m.diagram.alliances)).toBe(true);
      expect(Array.isArray(m.diagram.arrows)).toBe(true);
      for (const s of m.sizeOptions) expect(m.modes).toContain(s.mode);
    }
  });

  it('labels every mode including all MATCH_MODES', () => {
    for (const mode of ['1v1', '2v2', '3v3', 'ffa', 'coop', 'wave_raid', '1v1v1', '2v2v2', 'kobayashi_maru']) {
      expect(typeof MISSION_MODE_LABELS[mode]).toBe('string');
    }
    for (const mode of MATCH_MODES) expect(MISSION_MODE_LABELS[mode]).toBeTruthy();
  });

  it('getMissionForMode resolves size pill modes', () => {
    for (const m of MISSIONS) {
      for (const mode of m.modes) expect(getMissionForMode(mode)).toBe(m);
    }
    expect(getMissionForMode('3v3').title).toBe('SQUADRON BATTLE');
    expect(getMissionForMode('2v2v2').title).toBe('THREE-WAY WAR');
  });

  it('coop and unknown have no card', () => {
    expect(getMissionForMode('coop')).toBeNull();
    expect(getMissionForMode('nope')).toBeNull();
    expect(getMissionTitle('coop')).toBe('CO-OP SKIRMISH');
    expect(getMissionTitle('wave_raid')).toBe('OUTPOST DEFENSE');
  });

  it('is deeply frozen', () => {
    expect(Object.isFrozen(MISSIONS)).toBe(true);
    expect(Object.isFrozen(MISSION_MODE_LABELS)).toBe(true);
    for (const m of MISSIONS) {
      expect(Object.isFrozen(m)).toBe(true);
      expect(Object.isFrozen(m.modes)).toBe(true);
      expect(Object.isFrozen(m.diagram)).toBe(true);
    }
  });

  it('contains no emojis', () => {
    const strings = [...collectStrings(MISSIONS), ...collectStrings(MISSION_MODE_LABELS)];
    for (const s of strings) expect(EMOJI.test(s)).toBe(false);
  });
  it('diagram alliances and arrow endpoints are registry alliance ids', () => {
    for (const m of MISSIONS) {
      for (const a of m.diagram.alliances) expect(ALLIANCE_IDS).toContain(a);
      for (const arrow of m.diagram.arrows) {
        for (const end of [arrow.from, arrow.to]) {
          if (end === 'objective') expect(m.diagram.objective).not.toBeNull();
          else expect(m.diagram.alliances).toContain(end);
        }
      }
    }
  });
});
