import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  getNebulaPuffSpriteBitmaps,
  getNebulaFlashSpriteBitmap,
  getDustPuffSpriteBitmap,
  getFractureInteriorSkinBitmaps,
} from '../../public/js/textures.js';

const SIZE = 128;

function pixelAt(tex, x, y) {
  const { data, width } = tex.image;
  const i = (y * width + x) * 4;
  return [data[i], data[i + 1], data[i + 2], data[i + 3]];
}

function corners(tex) {
  const w = tex.image.width;
  const h = tex.image.height;
  return [pixelAt(tex, 0, 0), pixelAt(tex, w - 1, 0), pixelAt(tex, 0, h - 1), pixelAt(tex, w - 1, h - 1)];
}

function centre(tex) {
  return pixelAt(tex, tex.image.width >> 1, tex.image.height >> 1);
}

function expectSpriteTexture(tex) {
  expect(tex).toBeInstanceOf(THREE.DataTexture);
  expect(tex.image.width).toBe(SIZE);
  expect(tex.image.height).toBe(SIZE);
  expect(tex.wrapS).toBe(THREE.ClampToEdgeWrapping);
  expect(tex.wrapT).toBe(THREE.ClampToEdgeWrapping);
  expect(tex.generateMipmaps).toBe(false);
  expect(tex.minFilter).toBe(THREE.LinearFilter);
  expect(tex.magFilter).toBe(THREE.LinearFilter);
  expect(tex.colorSpace).toBe(THREE.SRGBColorSpace);
  expect(tex.version).toBeGreaterThan(0);
  expectBorderBandTransparent(tex);
}

/** Every texel within 8 px of any edge must have alpha 0 and RGB 0. */
function expectBorderBandTransparent(tex) {
  const { data, width, height } = tex.image;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (Math.min(x, y, width - 1 - x, height - 1 - y) >= 8) continue;
      const i = (y * width + x) * 4;
      if (data[i + 3] !== 0 || data[i] !== 0 || data[i + 1] !== 0 || data[i + 2] !== 0) {
        throw new Error(`border texel (${x},${y}) not fully transparent: ${data[i]},${data[i + 1]},${data[i + 2]},${data[i + 3]}`);
      }
    }
  }
}

function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

describe('sprite edge alpha', () => {
  it('nebula puffs, flash and dust sprites have alpha 0 on all four edges and an 8px band', () => {
    for (let v = 0; v < 4; v++) expectBorderBandTransparent(getNebulaPuffSpriteBitmaps(v).map);
    expectBorderBandTransparent(getNebulaFlashSpriteBitmap());
    for (let v = 0; v < 3; v++) expectBorderBandTransparent(getDustPuffSpriteBitmap(v).map);
  });
});

describe('getNebulaPuffSpriteBitmaps', () => {
  it('returns 128x128 clamped sprite maps with real alpha falloff', () => {
    const { map } = getNebulaPuffSpriteBitmaps(0);
    expectSpriteTexture(map);
    for (const px of corners(map)) expect(px[3]).toBe(0);
    expect(centre(map)[3]).toBeGreaterThan(128);
  });

  it('keeps colour near white so SpriteMaterial.color can tint it', () => {
    const [r, g, b] = centre(getNebulaPuffSpriteBitmaps(0).map);
    expect(Math.min(r, g, b)).toBeGreaterThan(190);
  });

  it('caches each variant and returns the same object on repeat calls', () => {
    for (let v = 0; v < 4; v++) {
      const a = getNebulaPuffSpriteBitmaps(v);
      const b = getNebulaPuffSpriteBitmaps(v);
      expect(a).toBe(b);
      expect(a.map).toBe(b.map);
    }
  });

  it('variants differ in pixel data', () => {
    const maps = [0, 1, 2, 3].map((v) => getNebulaPuffSpriteBitmaps(v).map.image.data);
    for (let i = 0; i < maps.length; i++) {
      for (let j = i + 1; j < maps.length; j++) {
        expect(sameBytes(maps[i], maps[j])).toBe(false);
      }
    }
  });
});

describe('getNebulaFlashSpriteBitmap', () => {
  it('returns a 128x128 clamped sprite with a bright core and transparent corners', () => {
    const map = getNebulaFlashSpriteBitmap();
    expectSpriteTexture(map);
    for (const px of corners(map)) expect(px[3]).toBe(0);
    expect(centre(map)[3]).toBeGreaterThan(128);
  });

  it('is cached (identity)', () => {
    expect(getNebulaFlashSpriteBitmap()).toBe(getNebulaFlashSpriteBitmap());
  });

  it('has jagged filaments: some alpha well away from the core', () => {
    const data = getNebulaFlashSpriteBitmap().image.data;
    let filamentPixels = 0;
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        const dx = x + 0.5 - SIZE / 2;
        const dy = y + 0.5 - SIZE / 2;
        const dist = Math.hypot(dx, dy);
        const a = data[(y * SIZE + x) * 4 + 3];
        if (dist > 14 && dist < 56 && a > 200) filamentPixels++;
      }
    }
    expect(filamentPixels).toBeGreaterThan(10);
  });
});

describe('getDustPuffSpriteBitmap', () => {
  const LIGHT = [138, 127, 116];
  const DARK = [91, 82, 74];
  const TOL = 14;

  it('returns 128x128 clamped sprite maps with transparent corners', () => {
    const { map } = getDustPuffSpriteBitmap(0);
    expectSpriteTexture(map);
    for (const px of corners(map)) expect(px[3]).toBe(0);
    expect(centre(map)[3]).toBeGreaterThan(0);
  });

  it('centre RGB stays within the warm grey-brown palette family', () => {
    for (let v = 0; v < 3; v++) {
      const [r, g, b] = centre(getDustPuffSpriteBitmap(v).map);
      expect(r).toBeGreaterThanOrEqual(DARK[0] - TOL);
      expect(r).toBeLessThanOrEqual(LIGHT[0] + TOL);
      expect(g).toBeGreaterThanOrEqual(DARK[1] - TOL);
      expect(g).toBeLessThanOrEqual(LIGHT[1] + TOL);
      expect(b).toBeGreaterThanOrEqual(DARK[2] - TOL);
      expect(b).toBeLessThanOrEqual(LIGHT[2] + TOL);
      // warm: red channel dominates blue
      expect(r).toBeGreaterThan(b);
    }
  });

  it('caches each variant and returns the same object on repeat calls', () => {
    for (let v = 0; v < 3; v++) {
      expect(getDustPuffSpriteBitmap(v)).toBe(getDustPuffSpriteBitmap(v));
    }
  });

  it('variants differ in pixel data', () => {
    const a = getDustPuffSpriteBitmap(0).map.image.data;
    const b = getDustPuffSpriteBitmap(1).map.image.data;
    const c = getDustPuffSpriteBitmap(2).map.image.data;
    expect(sameBytes(a, b)).toBe(false);
    expect(sameBytes(b, c)).toBe(false);
    expect(sameBytes(a, c)).toBe(false);
  });
});

describe('getFractureInteriorSkinBitmaps', () => {
  it('returns 256x128 map, bump, roughness and emissive DataTextures', () => {
    const bundle = getFractureInteriorSkinBitmaps();
    for (const key of ['map', 'bumpMap', 'roughnessMap', 'emissiveMap']) {
      expect(bundle[key]).toBeInstanceOf(THREE.DataTexture);
      expect(bundle[key].image.width).toBe(256);
      expect(bundle[key].image.height).toBe(128);
      expect(bundle[key].generateMipmaps).toBe(true);
      expect(bundle[key].minFilter).toBe(THREE.LinearMipmapLinearFilter);
      expect(bundle[key].magFilter).toBe(THREE.LinearFilter);
      expect(bundle[key].version).toBeGreaterThan(0);
      expect(bundle[key].wrapS).toBe(THREE.RepeatWrapping);
      expect(bundle[key].wrapT).toBe(THREE.RepeatWrapping);
    }
  });

  it('uses SRGB for albedo and emissive, NoColorSpace for bump and roughness', () => {
    const bundle = getFractureInteriorSkinBitmaps();
    expect(bundle.map.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(bundle.emissiveMap.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(bundle.bumpMap.colorSpace).toBe(THREE.NoColorSpace);
    expect(bundle.roughnessMap.colorSpace).toBe(THREE.NoColorSpace);
  });

  it('is cached (identity)', () => {
    const a = getFractureInteriorSkinBitmaps();
    const b = getFractureInteriorSkinBitmaps();
    expect(a).toBe(b);
    expect(a.map).toBe(b.map);
    expect(a.emissiveMap).toBe(b.emissiveMap);
  });

  it('emissive map has near-black pixels and bright orange ember pixels', () => {
    const data = getFractureInteriorSkinBitmaps().emissiveMap.image.data;
    let nearBlack = 0;
    let orange = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      if (r < 12 && g < 12 && b < 12) nearBlack++;
      // hot orange: strong red, mid green, low blue
      if (r > 200 && g > 60 && g < 230 && b < 120 && r > g) orange++;
    }
    const total = data.length / 4;
    expect(nearBlack / total).toBeGreaterThan(0.5);
    expect(orange).toBeGreaterThan(20);
  });

  it('albedo is darker than the emissive ember colour and has mineral glints', () => {
    const data = getFractureInteriorSkinBitmaps().map.image.data;
    let maxLum = 0;
    let sumLum = 0;
    const total = data.length / 4;
    for (let i = 0; i < data.length; i += 4) {
      const lum = 0.3 * data[i] + 0.59 * data[i + 1] + 0.11 * data[i + 2];
      sumLum += lum;
      if (lum > maxLum) maxLum = lum;
    }
    expect(sumLum / total).toBeLessThan(110);
    expect(maxLum).toBeGreaterThan(150);
  });
});
