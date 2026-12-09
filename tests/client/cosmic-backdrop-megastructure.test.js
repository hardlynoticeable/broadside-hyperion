/**
 * Alternate "megastructure" skybox backdrop (Gotcha #87): variant switching, sky mapping,
 * structure mask, inverse ACES round trip and renderer wiring.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import * as THREE from 'three';

import {
  CosmicBackdrop,
  COSMIC_BACKDROP_VARIANTS,
  MEGA_CORE_UV,
  MEGA_CORE_NORM,
  MEGA_IMAGE_ASPECT,
  MEGA_STRUCTURE_X,
  MEGA_STRUCTURE_SPAN_DEG,
  MEGA_SPAN_X,
  MEGA_SPAN_Y,
  computeMegaBasis,
  megaDirToUv,
  megaUvToDir,
  megaStructureMask,
  megaEllipseRadius,
  inverseAcesComposite,
  acesCompositeForward,
} from '../../public/js/cosmic-backdrop.js';
import {
  SpaceRenderer,
  resolveBackdropVariant,
  resetBackdropUrlOverrideForTests,
} from '../../public/js/renderer.js';
import { BACKDROP_VARIANTS } from '../../src/world/sector-generator.js';

const DEG = Math.PI / 180;

function createMockCanvas2D(width = 1280, height = 720) {
  const calls = [];
  const gradStub = { addColorStop: vi.fn() };
  const noop = () => {};
  const target = {
    fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1, shadowBlur: 0, shadowColor: '',
    font: '', textAlign: '', textBaseline: '',
    save: noop, restore: noop, translate: noop, rotate: noop, scale: noop, setTransform: noop,
    beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop,
    bezierCurveTo: vi.fn(() => calls.push('bezierCurveTo')),
    arc: vi.fn(() => calls.push('arc')),
    fill: noop, stroke: noop, fillRect: noop, strokeRect: noop, clearRect: noop, fillText: noop,
    strokeText: noop, setLineDash: noop,
    createRadialGradient: vi.fn(() => gradStub),
    createLinearGradient: vi.fn(() => gradStub),
    measureText: vi.fn(() => ({ width: 20 })),
  };
  const canvas = {
    width,
    height,
    getContext: vi.fn(() => target),
    getBoundingClientRect: vi.fn(() => ({ left: 0, top: 0, width, height, right: width, bottom: height })),
  };
  return { canvas, ctx: target, calls };
}

function baseSnapshot(backdrop) {
  const sector = { asteroids: [], gravityWells: [], ionNebulae: [] };
  if (backdrop !== undefined) sector.backdrop = backdrop;
  return {
    state: 'playing',
    tick: 10,
    slowMoActive: false,
    sector,
    ships: {
      alpha: {
        team: 'alpha', pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 },
        angle: 0, pitch: 0, rollAngle: 0, hull: 100, maxHull: 100,
        hyperspace: { state: 'ready', jumpTimer: 0 },
      },
    },
    projectiles: [],
    events: [],
  };
}

describe('CosmicBackdrop.setVariant', () => {
  it('defaults to black_hole with the phenomenon visible and megastructure uniforms off', () => {
    const b = new CosmicBackdrop();
    expect(b.variant).toBe('black_hole');
    expect(b.phenomenonGroup.visible).toBe(true);
    const u = b.skyDome.material.uniforms;
    expect(u.uMegaOn.value).toBe(0);
    expect(u.uWarmGlow.value).toBe(1);
    expect(u.uMegaReady.value).toBe(0);
    expect(b.deepStars.material.uniforms.uLensing.value).toBe(1);
    b.dispose();
  });

  it('switches to megastructure and back, toggling visibility, glow, lensing and the image', () => {
    const b = new CosmicBackdrop();
    expect(b.setVariant('megastructure')).toBe('megastructure');
    expect(b.variant).toBe('megastructure');
    expect(b.phenomenonGroup.visible).toBe(false);
    const sky = b.skyDome.material.uniforms;
    const stars = b.deepStars.material.uniforms;
    expect(sky.uMegaOn.value).toBe(1);
    expect(sky.uWarmGlow.value).toBe(0);
    expect(stars.uLensing.value).toBe(0);
    expect(stars.uMegaOn.value).toBe(1);
    // Sky dome and stars share the same uniform objects.
    expect(stars.uMegaOn).toBe(sky.uMegaOn);
    expect(stars.uMegaC).toBe(sky.uMegaC);

    expect(b.setVariant('black_hole')).toBe('black_hole');
    expect(b.phenomenonGroup.visible).toBe(true);
    expect(sky.uMegaOn.value).toBe(0);
    expect(sky.uWarmGlow.value).toBe(1);
    expect(stars.uLensing.value).toBe(1);
    b.dispose();
  });

  it('is idempotent (no env re-bake when unchanged) and maps unknown values to black_hole', () => {
    const b = new CosmicBackdrop();
    const spy = vi.spyOn(b, 'invalidateEnvironmentBake');
    b.setVariant('black_hole');
    expect(spy).not.toHaveBeenCalled();
    b.setVariant('megastructure');
    b.setVariant('megastructure');
    expect(spy).toHaveBeenCalledTimes(1);
    b.setVariant('wormhole');
    expect(b.variant).toBe('black_hole');
    b.setVariant(undefined);
    expect(b.variant).toBe('black_hole');
    expect(spy).toHaveBeenCalledTimes(2);
    b.dispose();
  });

  it('never loads the texture headless and never throws (with or without a fake document)', () => {
    const b = new CosmicBackdrop();
    expect(typeof document).toBe('undefined');
    expect(() => b.setVariant('megastructure')).not.toThrow();
    expect(b._megaTexture).toBe(null);
    expect(b._megaLoading).toBe(false);
    expect(b.isMegaTextureReady).toBe(false);

    const b2 = new CosmicBackdrop();
    globalThis.document = {};
    try {
      expect(() => b2.setVariant('megastructure')).not.toThrow();
      expect(b2._megaLoading).toBe(false);
    } finally {
      delete globalThis.document;
    }
    b.dispose();
    b2.dispose();
  });

  it('skips the crust chunk instance update while the phenomenon is hidden', () => {
    const b = new CosmicBackdrop();
    b.setVariant('megastructure');
    const v0 = b.crustChunks.instanceMatrix.version;
    b.update(0.05);
    expect(b.crustChunks.instanceMatrix.version).toBe(v0);
    b.setVariant('black_hole');
    b.update(0.05);
    expect(b.crustChunks.instanceMatrix.version).toBeGreaterThan(v0);
    b.dispose();
  });

  it('setLinearOutput uploads the PostFx exposure', () => {
    const b = new CosmicBackdrop();
    b.setLinearOutput(true, 1.4);
    expect(b.skyDome.material.uniforms.uExposure.value).toBeCloseTo(1.4, 9);
    expect(b.skyDome.material.uniforms.uLinearize.value).toBe(1);
    b.setLinearOutput(false);
    expect(b.skyDome.material.uniforms.uLinearize.value).toBe(0);
    b.dispose();
  });

  it('client variant list mirrors the server list', () => {
    expect(COSMIC_BACKDROP_VARIANTS).toEqual(BACKDROP_VARIANTS);
  });
});

describe('Megastructure sky mapping (JS replica of the GLSL)', () => {
  const modes = ['horizon', 'spectator'];

  it('maps the core direction to the core uv and spans 175 degrees across the structure', () => {
    expect(MEGA_CORE_UV.u).toBeCloseTo(MEGA_CORE_NORM.x, 9);
    expect(MEGA_CORE_UV.v).toBeCloseTo(1 - MEGA_CORE_NORM.yDown, 9);
    expect(MEGA_SPAN_Y / MEGA_SPAN_X).toBeCloseTo(MEGA_IMAGE_ASPECT, 9);
    expect(MEGA_IMAGE_ASPECT).toBeCloseTo(1530 / 2720, 9);
    for (const mode of modes) {
      const b = new CosmicBackdrop();
      b.setViewMode(mode);
      const basis = b._megaBasis;
      expect(basis.C.angleTo(b._bhDir)).toBeLessThan(1e-9);
      const core = megaDirToUv(b._bhDir, basis);
      expect(core.u).toBeCloseTo(MEGA_CORE_UV.u, 9);
      expect(core.v).toBeCloseTo(MEGA_CORE_UV.v, 9);
      expect(core.theta).toBeCloseTo(0, 6);

      const leftU = MEGA_STRUCTURE_X.left;
      const rightU = MEGA_STRUCTURE_X.right;
      const dL = megaUvToDir(leftU, MEGA_CORE_UV.v, basis);
      const dR = megaUvToDir(rightU, MEGA_CORE_UV.v, basis);
      const thL = dL.angleTo(basis.C);
      const thR = dR.angleTo(basis.C);
      expect((thL + thR) / DEG).toBeCloseTo(MEGA_STRUCTURE_SPAN_DEG, 6);
      // Tips sit on opposite sides of the core along R.
      expect(dL.dot(basis.R)).toBeLessThan(0);
      expect(dR.dot(basis.R)).toBeGreaterThan(0);
      // Round trip uv -> dir -> uv.
      const back = megaDirToUv(dR, basis);
      expect(back.u).toBeCloseTo(rightU, 9);
      expect(back.v).toBeCloseTo(MEGA_CORE_UV.v, 9);
      b.dispose();
    }
  });

  it('is not mirrored: image right is camera right and image up is world up, in both view modes', () => {
    for (const mode of modes) {
      const b = new CosmicBackdrop();
      b.setViewMode(mode);
      const q = b.root.quaternion;
      const { C, R, U } = b._megaBasis;
      const wC = C.clone().applyQuaternion(q);
      const wR = R.clone().applyQuaternion(q);
      const wU = U.clone().applyQuaternion(q);
      // A camera looking at the core with up = world +Z has right = forward x up.
      const camRight = new THREE.Vector3().crossVectors(wC, new THREE.Vector3(0, 0, 1)).normalize();
      expect(wR.dot(camRight)).toBeGreaterThan(0.999);
      expect(wU.z).toBeGreaterThan(0);
      // Moving up the image (higher v) moves up in world space; moving right moves toward camera right.
      const up = megaUvToDir(MEGA_CORE_UV.u, MEGA_CORE_UV.v + 0.05, b._megaBasis).applyQuaternion(q);
      expect(up.z).toBeGreaterThan(wC.z);
      const right = megaUvToDir(MEGA_CORE_UV.u + 0.05, MEGA_CORE_UV.v, b._megaBasis).applyQuaternion(q);
      expect(right.dot(camRight)).toBeGreaterThan(0);
      // Camera-style frame: right x up = back (-forward), as for a three.js camera looking along C.
      expect(R.clone().cross(U).dot(C)).toBeLessThan(-0.999);
      b.dispose();
    }
  });

  it('holds no pixel-size constants (resolution independent)', () => {
    const src = fs.readFileSync(new URL('../../public/js/cosmic-backdrop.js', import.meta.url), 'utf8');
    expect(src).not.toMatch(/\b2720\b(?!x)/);
    expect(src).not.toMatch(/\b1530\b/);
  });

  it('computeMegaBasis is orthonormal', () => {
    const b = new CosmicBackdrop();
    const basis = computeMegaBasis(b._bhDir, b.root.quaternion);
    expect(basis.C.length()).toBeCloseTo(1, 9);
    expect(basis.R.length()).toBeCloseTo(1, 9);
    expect(basis.U.length()).toBeCloseTo(1, 9);
    expect(Math.abs(basis.C.dot(basis.R))).toBeLessThan(1e-9);
    expect(Math.abs(basis.C.dot(basis.U))).toBeLessThan(1e-9);
    expect(Math.abs(basis.R.dot(basis.U))).toBeLessThan(1e-9);
    b.dispose();
  });

  it('structure mask is opaque over every measured structure extreme and zero far outside / off-image', () => {
    // Pixel positions measured on the 2720x1530 original, normalized here (the code holds no pixel sizes).
    const W = 2720;
    const H = 1530;
    const extremes = [
      [210, 1101], [2573, 810], [2470, 582], [1793, 256], [755, 1410], [1440, 1365],
      [290, 852], [1365, 755], [305, 1010], [2440, 760], [1700, 290], [840, 1360],
    ];
    for (const [x, y] of extremes) {
      const u = x / W;
      const v = 1 - y / H;
      expect(megaEllipseRadius(u, v)).toBeLessThan(1);
      expect(megaStructureMask(u, v, 1.0)).toBeCloseTo(1, 6);
    }
    // Image corners are outside the ellipse + feather.
    expect(megaStructureMask(0.02, 0.02, 1.0)).toBe(0);
    expect(megaStructureMask(0.98, 0.98, 1.0)).toBe(0);
    // Off-image and back-side are zero.
    expect(megaStructureMask(-0.1, 0.5, 1.0)).toBe(0);
    expect(megaStructureMask(0.5, 0.5, 2.7)).toBe(0);
  });
});

describe('Inverse ACES composite', () => {
  const errOf = (srgb, exposure) => {
    const out = acesCompositeForward(inverseAcesComposite(srgb, exposure), exposure);
    return Math.max(...out.map((x, i) => Math.abs(x - srgb[i])));
  };

  it('round trips greys 0.02..0.95 within 1.5/255 at several exposures', () => {
    for (const exposure of [1.0, 1.2, 1.5]) {
      for (let s = 0.02; s <= 0.951; s += 0.01) {
        expect(errOf([s, s, s], exposure)).toBeLessThan(1.5 / 255);
      }
    }
  });

  it('round trips a colour grid 0.02..0.95 (channel spread <= 0.2) within 1.5/255', () => {
    const vals = [0.02, 0.1, 0.18, 0.25, 0.33, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95];
    let n = 0;
    for (const r of vals) for (const g of vals) for (const b of vals) {
      if (Math.max(r, g, b) - Math.min(r, g, b) > 0.2) continue;
      expect(errOf([r, g, b], 1.2)).toBeLessThan(1.5 / 255);
      n++;
    }
    expect(n).toBeGreaterThan(100);
  });

  it('round trips the painting palette (navy sky, grey hull, blue glow) within 1.5/255', () => {
    const palette = [
      [0.035, 0.055, 0.082], [0.024, 0.031, 0.047], [0.30, 0.31, 0.33], [0.62, 0.63, 0.66],
      [0.86, 0.87, 0.88], [0.25, 0.45, 0.60], [0.45, 0.70, 0.80], [0.20, 0.18, 0.30],
    ];
    for (const c of palette) expect(errOf(c, 1.2)).toBeLessThan(1.5 / 255);
  });

  it('stays finite and non-negative for out-of-gamut colours', () => {
    for (const c of [[0.02, 0.95, 0.95], [0.95, 0.02, 0.02], [0, 0, 0], [1, 1, 1]]) {
      const hdr = inverseAcesComposite(c, 1.2);
      for (const x of hdr) {
        expect(Number.isFinite(x)).toBe(true);
        expect(x).toBeGreaterThanOrEqual(0);
      }
    }
  });
});

describe('SpaceRenderer drives the backdrop variant from the snapshot', () => {
  afterEach(() => {
    delete globalThis.location;
    resetBackdropUrlOverrideForTests();
  });

  it('follows snapshot.sector.backdrop and defaults to black_hole', () => {
    resetBackdropUrlOverrideForTests();
    const { canvas } = createMockCanvas2D();
    const renderer = new SpaceRenderer(canvas);
    renderer.render(baseSnapshot('megastructure'), { cameraMode: 'helm_pov', myShipTeam: 'alpha', dt: 0.02 });
    expect(renderer.cosmicBackdrop.variant).toBe('megastructure');
    expect(renderer.cosmicBackdrop.phenomenonGroup.visible).toBe(false);
    renderer.render({ ...baseSnapshot('black_hole'), tick: 11 }, { cameraMode: 'spectator', dt: 0.02 });
    expect(renderer.cosmicBackdrop.variant).toBe('black_hole');
    renderer.render({ ...baseSnapshot('megastructure'), tick: 12 }, { cameraMode: 'spectator', dt: 0.02 });
    renderer.render({ ...baseSnapshot(undefined), tick: 13 }, { cameraMode: 'spectator', dt: 0.02 });
    expect(renderer.cosmicBackdrop.variant).toBe('black_hole');
  });

  it('?backdrop= URL override wins over the snapshot (read once, invalid ignored)', () => {
    globalThis.location = { search: '?backdrop=megastructure' };
    resetBackdropUrlOverrideForTests();
    expect(resolveBackdropVariant({ sector: { backdrop: 'black_hole' } })).toBe('megastructure');
    globalThis.location = { search: '?backdrop=nonsense' };
    resetBackdropUrlOverrideForTests();
    expect(resolveBackdropVariant({ sector: { backdrop: 'megastructure' } })).toBe('megastructure');
    expect(resolveBackdropVariant({ sector: {} })).toBe('black_hole');
    expect(resolveBackdropVariant(null)).toBe('black_hole');
  });

  it('2D fallback skips the black hole drawing for the megastructure variant', () => {
    const { canvas, ctx, calls } = createMockCanvas2D();
    const renderer = new SpaceRenderer(canvas);
    renderer.backdropVariant = 'megastructure';
    renderer.drawCosmicBackdrop2D(ctx, 1280, 720, { x: 0, y: 0 });
    expect(calls).not.toContain('bezierCurveTo');
    expect(calls).toContain('arc');
    renderer.backdropVariant = 'black_hole';
    renderer.drawCosmicBackdrop2D(ctx, 1280, 720, { x: 0, y: 0 });
    expect(calls).toContain('bezierCurveTo');
  });
});
