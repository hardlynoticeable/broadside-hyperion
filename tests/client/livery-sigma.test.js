import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import {
  getTeamLiverySkinBitmaps,
  getCanopyGlassSkinBitmaps,
  getShipLiverySkinBitmaps,
} from '../../public/js/textures.js';
import { getNx01SkinBitmaps } from '../../public/js/nx01-skin.js';
import { createRocinanteHullMaterial } from '../../public/js/rocinante-shader.js';

const data = (bundle) => Object.values(bundle).filter((v) => v && v.image).map((v) => v.image.data);
const hash = (...arrs) => {
  const x = createHash('sha256');
  for (const a of arrs) x.update(a);
  return x.digest('hex').slice(0, 16);
};

// Hashes computed from the ORIGINAL two-way (alpha/omega) code before WI-08.
const ORIGINAL = {
  'team:alpha': 'e40c351fc5687a52',
  'canopy:alpha': '49530796d34600c7',
  'ship:corvette:alpha': 'c7763007dd15d9ee',
  'ship:frigate:alpha': 'f7195f130155b6f3',
  'ship:dreadnought:alpha': '7fb6f7299deaa3ef',
  'ship:battlestar:alpha': 'f7195f130155b6f3',
  'nx01:alpha': 'dc4b3821e56300ad',
  'team:omega': '0372b3d11078057c',
  'canopy:omega': '49530796d34600c7',
  'ship:corvette:omega': 'ddebc9887d8c02bc',
  'ship:frigate:omega': 'dd566af15522821f',
  'ship:dreadnought:omega': 'ce8e23e8eb650c3a',
  'ship:battlestar:omega': 'dd566af15522821f',
  'nx01:omega': '06e380690188549c',
};

function currentHashes(t) {
  const out = {};
  out[`team:${t}`] = hash(...data(getTeamLiverySkinBitmaps(t)));
  out[`canopy:${t}`] = hash(...data(getCanopyGlassSkinBitmaps(t)));
  for (const cls of ['corvette', 'frigate', 'dreadnought', 'battlestar']) {
    out[`ship:${cls}:${t}`] = hash(...data(getShipLiverySkinBitmaps(cls, t)));
  }
  const n = getNx01SkinBitmaps(t);
  out[`nx01:${t}`] = hash(n.map, n.emissive);
  return out;
}

describe('WI-08 sigma livery', () => {
  it('alpha and omega bitmaps are bit-identical to the original code', () => {
    const got = { ...currentHashes('alpha'), ...currentHashes('omega') };
    expect(got).toEqual(ORIGINAL);
  });

  it('unknown keys behave as alpha', () => {
    expect(getTeamLiverySkinBitmaps('bogus')).toBe(getTeamLiverySkinBitmaps('alpha'));
    expect(getShipLiverySkinBitmaps('frigate', 'bogus')).toBe(getShipLiverySkinBitmaps('frigate', 'alpha'));
    expect(getCanopyGlassSkinBitmaps(undefined)).toBe(getCanopyGlassSkinBitmaps('alpha'));
    expect(getNx01SkinBitmaps('bogus')).toBe(getNx01SkinBitmaps('alpha'));
  });

  it('sigma has its own cached bundle distinct from alpha and omega', () => {
    expect(getTeamLiverySkinBitmaps('sigma')).toBe(getTeamLiverySkinBitmaps('sigma'));
    expect(getTeamLiverySkinBitmaps('sigma')).not.toBe(getTeamLiverySkinBitmaps('alpha'));
    expect(getCanopyGlassSkinBitmaps('sigma')).not.toBe(getCanopyGlassSkinBitmaps('alpha'));
    expect(getCanopyGlassSkinBitmaps('sigma')).toBe(getCanopyGlassSkinBitmaps('sigma'));
    expect(getNx01SkinBitmaps('sigma')).toBe(getNx01SkinBitmaps('sigma'));
    expect(getNx01SkinBitmaps('sigma')).not.toBe(getNx01SkinBitmaps('alpha'));
    const s = hash(...data(getTeamLiverySkinBitmaps('sigma')));
    expect(s !== ORIGINAL['team:alpha'] && s !== ORIGINAL['team:omega']).toBe(true);
    for (const cls of ['corvette', 'frigate', 'dreadnought']) {
      const sg = getShipLiverySkinBitmaps(cls, 'sigma');
      expect(sg).toBe(getShipLiverySkinBitmaps(cls, 'sigma'));
      const h = hash(...data(sg));
      expect(h !== ORIGINAL[`ship:${cls}:alpha`] && h !== ORIGINAL[`ship:${cls}:omega`]).toBe(true);
    }
  });

  it('sigma ship livery has teal-dominant team pixels, not blue or red', () => {
    const count = (team) => {
      const px = getShipLiverySkinBitmaps('frigate', team).map.image.data;
      let teal = 0; let blue = 0; let red = 0;
      for (let i = 0; i < px.length; i += 4) {
        const [r, g, b] = [px[i], px[i + 1], px[i + 2]];
        if (g > 90 && g > r + 40 && b > r + 30 && Math.abs(g - b) < 30) teal++;
        else if (b > 120 && b > g + 30 && b > r + 80) blue++;
        else if (r > 120 && r > g + 80 && r > b + 60) red++;
      }
      return { teal, blue, red };
    };
    const sigma = count('sigma');
    const alpha = count('alpha');
    expect(sigma.teal).toBeGreaterThan(200);
    expect(sigma.teal).toBeGreaterThan(sigma.blue);
    expect(sigma.teal).toBeGreaterThan(sigma.red);
    expect(alpha.teal).toBeLessThan(sigma.teal);
  });

  it('NX-01 sigma stripe pixels are teal', () => {
    const sg = getNx01SkinBitmaps('sigma');
    const al = getNx01SkinBitmaps('alpha');
    let diff = 0; let tealPx = 0;
    for (let i = 0; i < sg.map.length; i += 4) {
      if (sg.map[i] !== al.map[i] || sg.map[i + 1] !== al.map[i + 1] || sg.map[i + 2] !== al.map[i + 2]) {
        diff++;
        // teal 0.62 scaled: (12, 114, 103)
        if (sg.map[i + 1] > sg.map[i] + 60 && Math.abs(sg.map[i + 1] - sg.map[i + 2]) < 25) tealPx++;
      }
    }
    expect(diff).toBeGreaterThan(0);
    expect(tealPx).toBe(diff);
  });

  it('Rocinante shader picks registry colours (silver accent for sigma, unknown = alpha)', () => {
    const hex = (m, k) => m.userData.rociUniforms[k].value.getHex();
    const a = createRocinanteHullMaterial('alpha');
    const o = createRocinanteHullMaterial('omega');
    const s = createRocinanteHullMaterial('sigma');
    const u = createRocinanteHullMaterial('bogus');
    expect([hex(a, 'uTeamPrimary'), hex(a, 'uTeamAccent')]).toEqual([0x38bdf8, 0xf59e0b]);
    expect([hex(o, 'uTeamPrimary'), hex(o, 'uTeamAccent')]).toEqual([0xf43f5e, 0xea580c]);
    expect([hex(s, 'uTeamPrimary'), hex(s, 'uTeamAccent')]).toEqual([0x14b8a6, 0xe2e8f0]);
    expect([hex(u, 'uTeamPrimary'), hex(u, 'uTeamAccent')]).toEqual([0x38bdf8, 0xf59e0b]);
  });
});
