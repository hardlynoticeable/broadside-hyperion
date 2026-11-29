/**
 * BROADSIDE HYPERION — Shader-Based Ship Explosion FX Tests (Headless)
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

import {
  GLSL_EXPLOSION_NOISE,
  attachMaterialCompat,
  EXPLOSION_RING_VERTEX_SHADER,
  EXPLOSION_RING_FRAGMENT_SHADER,
  createExplosionRingMaterial,
  EXPLOSION_PLASMA_VERTEX_SHADER,
  EXPLOSION_PLASMA_FRAGMENT_SHADER,
  createExplosionPlasmaMaterial,
  EXPLOSION_SMOKE_VERTEX_SHADER,
  EXPLOSION_SMOKE_FRAGMENT_SHADER,
  createExplosionSmokeMaterial,
  EXPLOSION_SHOCK_VERTEX_SHADER,
  EXPLOSION_SHOCK_FRAGMENT_SHADER,
  createExplosionShockMaterial,
} from '../../public/js/explosion-fx.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../../');
const explosionFxPath = path.resolve(rootDir, 'public/js/explosion-fx.js');
const EMOJI_REGEX = /\p{Extended_Pictographic}/u;

const VERTEX_SHADERS = [
  ['EXPLOSION_RING_VERTEX_SHADER', EXPLOSION_RING_VERTEX_SHADER],
  ['EXPLOSION_PLASMA_VERTEX_SHADER', EXPLOSION_PLASMA_VERTEX_SHADER],
  ['EXPLOSION_SMOKE_VERTEX_SHADER', EXPLOSION_SMOKE_VERTEX_SHADER],
  ['EXPLOSION_SHOCK_VERTEX_SHADER', EXPLOSION_SHOCK_VERTEX_SHADER],
];

const FRAGMENT_SHADERS = [
  ['EXPLOSION_RING_FRAGMENT_SHADER', EXPLOSION_RING_FRAGMENT_SHADER],
  ['EXPLOSION_PLASMA_FRAGMENT_SHADER', EXPLOSION_PLASMA_FRAGMENT_SHADER],
  ['EXPLOSION_SMOKE_FRAGMENT_SHADER', EXPLOSION_SMOKE_FRAGMENT_SHADER],
  ['EXPLOSION_SHOCK_FRAGMENT_SHADER', EXPLOSION_SHOCK_FRAGMENT_SHADER],
];

const ALL_SHADERS = [...VERTEX_SHADERS, ...FRAGMENT_SHADERS];

function stripGlslComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
}

describe('Explosion FX GLSL ES 1.00 Compliance', () => {
  it('public/js/explosion-fx.js contains zero emojis', () => {
    const source = fs.readFileSync(explosionFxPath, 'utf8');
    expect(EMOJI_REGEX.test(source)).toBe(false);
  });

  it('GLSL_EXPLOSION_NOISE defines hash31, noise3, and 3-octave fbm3 loop', () => {
    expect(GLSL_EXPLOSION_NOISE).toContain('float hash31(vec3');
    expect(GLSL_EXPLOSION_NOISE).toContain('float noise3(vec3');
    expect(GLSL_EXPLOSION_NOISE).toContain('float fbm3(vec3');
    expect(GLSL_EXPLOSION_NOISE).toContain('for (int i = 0; i < 3; i++)');
  });

  it.each(FRAGMENT_SHADERS)('%s starts with precision highp float;', (_name, shader) => {
    expect(shader.trimStart().startsWith('precision highp float;')).toBe(true);
  });

  it.each(ALL_SHADERS)('%s forbids tanh, round, in, and out keywords', (_name, shader) => {
    const clean = stripGlslComments(shader);
    expect(/\btanh\s*\(/.test(clean)).toBe(false);
    expect(/\bround\s*\(/.test(clean)).toBe(false);
    expect(/\bin\b/.test(clean)).toBe(false);
    expect(/\bout\b/.test(clean)).toBe(false);
  });

  it.each(ALL_SHADERS)('%s uses decimal points on every float literal (except for int loop)', (_name, shader) => {
    const clean = stripGlslComments(shader).replace(/for\s*\(\s*int\s+i\s*=\s*0\s*;\s*i\s*<\s*3\s*;\s*i\+\+\s*\)/g, '');
    // Match standalone numeric tokens not attached to identifier characters
    const numericTokens = clean.match(/(?<![A-Za-z0-9_.])\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(?![A-Za-z0-9_.])/g) || [];
    expect(numericTokens.length).toBeGreaterThan(0);
    for (const token of numericTokens) {
      expect(token).toContain('.');
    }
  });

  it.each(ALL_SHADERS)('%s guards every pow(base, exp) call with max(...)', (_name, shader) => {
    const clean = stripGlslComments(shader);
    const powCalls = clean.match(/\bpow\s*\([^;]+/g) || [];
    for (const call of powCalls) {
      expect(call).toMatch(/\bpow\s*\(\s*max\s*\(/);
    }
  });
});

describe('Explosion FX ShaderMaterial Factories (Headless)', () => {
  it('attachMaterialCompat maps .opacity and .color onto shader uniforms', () => {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uCustomColor: { value: new THREE.Color(0xff0000) },
        uCustomOpacity: { value: 0.42 },
      },
    });
    attachMaterialCompat(mat, 'uCustomColor', 'uCustomOpacity');

    expect(mat.opacity).toBeCloseTo(0.42, 6);
    mat.opacity = 0.75;
    expect(mat.uniforms.uCustomOpacity.value).toBeCloseTo(0.75, 6);

    expect(mat.color).toBe(mat.uniforms.uCustomColor.value);
    expect(mat.color.getHex()).toBe(0xff0000);
    mat.color.lerpColors(new THREE.Color(0x000000), new THREE.Color(0xffffff), 0.5);
    expect(mat.uniforms.uCustomColor.value.r).toBeCloseTo(0.5, 4);
    expect(mat.uniforms.uCustomColor.value.g).toBeCloseTo(0.5, 4);
    expect(mat.uniforms.uCustomColor.value.b).toBeCloseTo(0.5, 4);
    mat.dispose();
  });

  it('createExplosionRingMaterial builds a FrontSide NormalBlending ShaderMaterial with compat properties', () => {
    const mat = createExplosionRingMaterial({
      color: 0xfef08a,
      opacity: 0.85,
      tint: 0x38bdf8,
      tintMix: 0.4,
      tube: 2.25,
      seed: 1.7,
    });

    expect(mat).toBeInstanceOf(THREE.ShaderMaterial);
    expect(mat.transparent).toBe(true);
    expect(mat.depthWrite).toBe(false);
    expect(mat.blending).toBe(THREE.NormalBlending);
    expect(mat.side).toBe(THREE.FrontSide);

    expect(mat.uniforms.uColor.value.getHex()).toBe(0xfef08a);
    expect(mat.uniforms.uTint.value.getHex()).toBe(0x38bdf8);
    expect(mat.uniforms.uTintMix.value).toBeCloseTo(0.4, 6);
    expect(mat.uniforms.uTube.value).toBeCloseTo(2.25, 6);
    expect(mat.uniforms.uSeed.value).toBeCloseTo(1.7, 6);
    expect(mat.uniforms.uTime.value).toBe(0);
    expect(mat.uniforms.uProgress.value).toBe(0);

    mat.opacity = 0.3;
    expect(mat.uniforms.uOpacity.value).toBeCloseTo(0.3, 6);
    mat.color.lerp(new THREE.Color(0xffffff), 1.0);
    expect(mat.color.getHex()).toBe(0xffffff);

    expect(() => mat.dispose()).not.toThrow();
  });

  it('createExplosionPlasmaMaterial builds a domain-warped ShaderMaterial with defaults and overrides', () => {
    const def = createExplosionPlasmaMaterial();
    expect(def).toBeInstanceOf(THREE.ShaderMaterial);
    expect(def.transparent).toBe(true);
    expect(def.depthWrite).toBe(false);
    expect(def.blending).toBe(THREE.AdditiveBlending);
    expect(def.color.getHex()).toBe(0xfff4c2);
    expect(def.opacity).toBeCloseTo(0.9, 6);
    expect(def.uniforms.uNoiseScale.value).toBeCloseTo(2.8, 6);
    expect(def.uniforms.uDisplace.value).toBeCloseTo(0.14, 6);
    expect(def.uniforms.uFresnelPow.value).toBeCloseTo(1.55, 6);
    expect(def.uniforms.uHotBias.value).toBeCloseTo(0.2, 6);
    expect(def.uniforms.uCrustStrength.value).toBeCloseTo(0.85, 6);

    const cA = new THREE.Color(0xffffff);
    const cB = new THREE.Color(0xf97316);
    def.color.lerpColors(cA, cB, 0.5);
    expect(def.uniforms.uColor.value.getHex()).not.toBe(0xfff4c2);
    expect(() => def.dispose()).not.toThrow();

    const custom = createExplosionPlasmaMaterial({
      blending: THREE.NormalBlending,
      tint: 0xf43f5e,
      tintMix: 0.6,
    });
    expect(custom.blending).toBe(THREE.NormalBlending);
    expect(custom.uniforms.uTint.value.getHex()).toBe(0xf43f5e);
    expect(custom.uniforms.uTintMix.value).toBeCloseTo(0.6, 6);
    expect(() => custom.dispose()).not.toThrow();
  });

  it('createExplosionSmokeMaterial handles null, zero-length, and non-zero blastDir safely', () => {
    const matNull = createExplosionSmokeMaterial({ blastDir: null });
    expect(matNull).toBeInstanceOf(THREE.ShaderMaterial);
    expect(matNull.transparent).toBe(true);
    expect(matNull.depthWrite).toBe(false);
    expect(matNull.blending).toBe(THREE.NormalBlending);
    expect(matNull.opacity).toBe(0);
    expect(matNull.uniforms.uBlastDir.value.x).toBe(0);
    expect(matNull.uniforms.uBlastDir.value.y).toBe(1);
    expect(matNull.uniforms.uBlastDir.value.z).toBe(0);

    const matZero = createExplosionSmokeMaterial({ blastDir: new THREE.Vector3(0, 0, 0) });
    expect(matZero.uniforms.uBlastDir.value.x).toBe(0);
    expect(matZero.uniforms.uBlastDir.value.y).toBe(1);
    expect(matZero.uniforms.uBlastDir.value.z).toBe(0);

    const inputDir = new THREE.Vector3(3, 4, 0);
    const matDir = createExplosionSmokeMaterial({ blastDir: inputDir, opacity: 0.65 });
    expect(matDir.uniforms.uBlastDir.value).not.toBe(inputDir);
    expect(matDir.uniforms.uBlastDir.value.length()).toBeCloseTo(1.0, 5);
    expect(matDir.uniforms.uBlastDir.value.x).toBeCloseTo(0.6, 5);
    expect(matDir.uniforms.uBlastDir.value.y).toBeCloseTo(0.8, 5);
    expect(matDir.opacity).toBeCloseTo(0.65, 6);

    matDir.opacity = 0.2;
    expect(matDir.uniforms.uOpacity.value).toBeCloseTo(0.2, 6);

    expect(() => {
      matNull.dispose();
      matZero.dispose();
      matDir.dispose();
    }).not.toThrow();
  });

  it('createExplosionShockMaterial builds a DoubleSide AdditiveBlending ShaderMaterial', () => {
    const mat = createExplosionShockMaterial({
      color: 0xa5f3fc,
      opacity: 0.35,
      seed: 3.14,
    });

    expect(mat).toBeInstanceOf(THREE.ShaderMaterial);
    expect(mat.transparent).toBe(true);
    expect(mat.depthWrite).toBe(false);
    expect(mat.blending).toBe(THREE.AdditiveBlending);
    expect(mat.side).toBe(THREE.DoubleSide);
    expect(mat.color.getHex()).toBe(0xa5f3fc);
    expect(mat.opacity).toBeCloseTo(0.35, 6);
    expect(mat.uniforms.uSeed.value).toBeCloseTo(3.14, 6);

    mat.opacity = 0.12;
    expect(mat.uniforms.uOpacity.value).toBeCloseTo(0.12, 6);
    mat.color.lerpColors(new THREE.Color(0xffffff), new THREE.Color(0x000000), 0.25);
    expect(mat.uniforms.uColor.value.r).toBeCloseTo(0.75, 4);

    expect(() => mat.dispose()).not.toThrow();
  });
});
