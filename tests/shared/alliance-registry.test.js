import { describe, it, expect } from 'vitest';
import * as idx from '../../shared/alliances/index.js';
import {
  ALLIANCES, ALLIANCE_IDS, getAlliance, getModeAlliances, MAX_SHIPS_TOTAL, MAX_SHIPS_PER_ALLIANCE,
} from '../../shared/alliances/alliance-registry.js';

function deepFrozen(o) {
  if (o === null || typeof o !== 'object') return true;
  return Object.isFrozen(o) && Object.keys(o).every((k) => deepFrozen(o[k]));
}

describe('alliance registry', () => {
  it('is deep frozen and re-exported', () => {
    expect(deepFrozen(ALLIANCES)).toBe(true);
    expect(Object.isFrozen(ALLIANCE_IDS)).toBe(true);
    expect(idx.ALLIANCES).toBe(ALLIANCES);
  });
  it('has the exact ids and limits', () => {
    expect(ALLIANCE_IDS).toEqual(['alpha', 'omega', 'sigma']);
    expect(Object.keys(ALLIANCES)).toEqual(ALLIANCE_IDS);
    expect(MAX_SHIPS_TOTAL).toBe(6);
    expect(MAX_SHIPS_PER_ALLIANCE).toBe(3);
    expect(ALLIANCES.sigma.faction).toBe('AURELIAN CONCORD');
    expect(ALLIANCES.omega.names[0]).toBe('KRS VANGUARD');
  });
  it('colorHex and rgb agree with color', () => {
    for (const a of Object.values(ALLIANCES)) {
      expect(parseInt(a.color.slice(1), 16)).toBe(a.colorHex);
      expect((a.colorHex >> 16) & 255).toBe(a.rgb[0]);
      expect((a.colorHex >> 8) & 255).toBe(a.rgb[1]);
      expect(a.colorHex & 255).toBe(a.rgb[2]);
    }
  });
  it('getAlliance falls back to alpha', () => {
    expect(getAlliance('sigma').id).toBe('sigma');
    expect(getAlliance('nope')).toBe(ALLIANCES.alpha);
    expect(getAlliance(undefined)).toBe(ALLIANCES.alpha);
    expect(getAlliance('toString')).toBe(ALLIANCES.alpha);
  });
  it('getModeAlliances', () => {
    for (const m of ['1v1', '2v2', '3v3', 'coop', 'wave_raid', 'kobayashi_maru']) {
      expect(getModeAlliances(m)).toEqual(['alpha', 'omega']);
    }
    for (const m of ['1v1v1', '2v2v2', 'ffa']) {
      expect(getModeAlliances(m)).toEqual(['alpha', 'omega', 'sigma']);
    }
  });
  it('sigma hue is distinct from friendly greens and alpha (D15)', () => {
    const hue = ([r, g, b]) => {
      r /= 255; g /= 255; b /= 255;
      const mx = Math.max(r, g, b); const d = mx - Math.min(r, g, b);
      let h;
      if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
      return (h * 60 + 360) % 360;
    };
    const dist = (a, b) => { const d = Math.abs(a - b) % 360; return Math.min(d, 360 - d); };
    const s = hue(ALLIANCES.sigma.rgb);
    expect(dist(s, hue([0x22, 0xc5, 0x5e]))).toBeGreaterThanOrEqual(25);
    expect(dist(s, hue([0x4a, 0xde, 0x80]))).toBeGreaterThanOrEqual(25);
    expect(dist(s, hue(ALLIANCES.alpha.rgb))).toBeGreaterThanOrEqual(24);
  });
});
