import { describe, it, expect } from 'vitest';
import {
  getShipAlliance, isAllied, getHostileShips, getAllianceShips, getLiveryTeam,
  getAllianceColor, getAllianceDisplayName, getAllianceFaction, getShipDisplayName,
  isWinner, getVictorLabels,
} from '../../public/js/alliances.js';

describe('alliances helper', () => {
  it('resolves alliance from field, id prefix, or fallback', () => {
    expect(getShipAlliance({ id: 'alpha_2' })).toBe('alpha');
    expect(getShipAlliance({ id: 'sigma_3' })).toBe('sigma');
    expect(getShipAlliance({ id: 'omega_w2_1' })).toBe('omega');
    expect(getShipAlliance({ id: 'ship_1' })).toBe('alpha');
    expect(getShipAlliance({ id: 'zzz_1' })).toBe('alpha');
    expect(getShipAlliance({ id: 'ship_1', alliance: 'sigma' })).toBe('sigma');
    expect(getShipAlliance(null)).toBe('alpha');
  });
  it('allied and hostile filtering', () => {
    const snap = { ships: { alpha_1: { id: 'alpha_1' }, alpha_2: { id: 'alpha_2' }, omega_1: { id: 'omega_1' }, sigma_1: { id: 'sigma_1' } } };
    expect(isAllied(snap.ships.alpha_1, snap.ships.alpha_2)).toBe(true);
    expect(isAllied(snap.ships.alpha_1, snap.ships.omega_1)).toBe(false);
    expect(getHostileShips(snap, snap.ships.alpha_1).map((s) => s.id)).toEqual(['omega_1', 'sigma_1']);
    expect(getAllianceShips(snap, 'alpha').map((s) => s.id)).toEqual(['alpha_1', 'alpha_2']);
  });
  it('livery cycles in ffa only', () => {
    const s = { id: 'ship_4' };
    expect([0, 1, 2, 3, 4].map((i) => getLiveryTeam(s, i, 'ffa'))).toEqual(['alpha', 'omega', 'sigma', 'alpha', 'omega']);
    expect(getLiveryTeam({ id: 'omega_2' }, 5, '2v2')).toBe('omega');
  });
  it('colors and names', () => {
    expect(getAllianceColor('sigma')).toBe('#14b8a6');
    expect(getAllianceDisplayName('omega')).toBe('TEAM OMEGA');
    expect(getAllianceFaction('alpha')).toBe('TERRAN SECTOR COMMAND');
    expect(getShipDisplayName({ id: 'alpha_2' })).toBe('UNS VALKYRIE');
    expect(getShipDisplayName({ id: 'omega' })).toBe('KRS VANGUARD');
    expect(getShipDisplayName({ id: 'sigma_3' })).toBe('ACS HALCYON');
    expect(getShipDisplayName({ id: 'alpha_5' })).toBe('UNS WING-5');
    expect(getShipDisplayName({ id: 'ship_2', name: 'VANGUARD-2' })).toBe('VANGUARD-2');
    expect(getShipDisplayName({ id: 'ship_2' })).toBe('VANGUARD-2');
    expect(getShipDisplayName({ id: 'mystery_x' })).toBe('MYSTERY-X');
  });
  it('isWinner', () => {
    const snap = { winner: 'alpha', ships: { alpha_2: { id: 'alpha_2' }, omega_1: { id: 'omega_1' } } };
    expect(isWinner(snap, 'alpha_2')).toBe(true);
    expect(isWinner(snap, 'omega_1')).toBe(false);
    expect(isWinner({ winner: 'sigma', ships: { sigma_1: { id: 'sigma_1' } } }, 'sigma_1')).toBe(true);
    expect(isWinner({ matchMode: 'ffa', winner: 'ship_3' }, 'ship_3')).toBe(true);
    expect(isWinner({ matchMode: 'ffa', winner: 'ship_3' }, 'ship_1')).toBe(false);
    expect(isWinner({ winner: 'tie' }, 'alpha')).toBe(false);
    expect(isWinner({ winner: null }, 'alpha')).toBe(false);
  });
  it('1v1 victor labels are exact', () => {
    const a = getVictorLabels({ winner: 'alpha', matchMode: '1v1' });
    expect(a.title).toBe('VICTOR: UNS HYPERION');
    expect(a.subtitle).toBe('TEAM ALPHA VICTORY');
    expect(a.banner).toBe('victor-alpha');
    const custom = getVictorLabels({
      winner: 'alpha',
      matchMode: '1v1',
      ships: {
        alpha: { id: 'alpha', name: 'USS DEFIANT' },
        omega: { id: 'omega', name: 'IKS ROTARRAN' },
      },
    });
    expect(custom.title).toBe('VICTOR: USS DEFIANT');
    expect(custom.subtitle).toBe('TEAM ALPHA VICTORY');
    expect(custom.banner).toBe('victor-alpha');
    const fallbackNoShips = getVictorLabels({ winner: 'omega', matchMode: '1v1' });
    expect(fallbackNoShips.title).toBe('VICTOR: KRS VANGUARD');
    const o = getVictorLabels({ winner: 'omega' });
    expect(o.title).toBe('VICTOR: KRS VANGUARD');
    expect(o.subtitle).toBe('TEAM OMEGA VICTORY');
    const t = getVictorLabels({ winner: 'tie' });
    expect(t.kind).toBe('tie');
    expect(t.title).toBe('TIE');
    expect(t.subtitle).toBe('MUTUAL DESTRUCTION \u2014 NO SURVIVORS');
    expect(getVictorLabels({ winner: null }).kind).toBe('none');
  });
  it('multi-ship victor labels', () => {
    const s = getVictorLabels({ winner: 'sigma', matchMode: '1v1v1' });
    expect(s.title).toBe('VICTOR: AURELIAN CONCORD');
    expect(s.subtitle).toBe('TEAM SIGMA VICTORY');
    expect(getVictorLabels({ winner: 'alpha', matchMode: '2v2' }).title).toBe('VICTOR: TERRAN SECTOR COMMAND');
    const f = getVictorLabels({ winner: 'ship_2', matchMode: 'ffa', ships: { ship_2: { id: 'ship_2', name: 'VANGUARD-2' } } });
    expect(f.title).toBe('VICTOR: VANGUARD-2');
  });
});
