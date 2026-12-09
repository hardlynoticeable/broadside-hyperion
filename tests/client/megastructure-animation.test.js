/**
 * Megastructure backdrop animation layer (Gotcha #87): ring-plane homography, CPU ship traffic seamlessness,
 * periodic pulse/light wrap, black-hole gating, GLSL rules and the ?megaTimeScale= override.
 */
import { describe, it, expect, afterEach } from 'vitest';

import {
  CosmicBackdrop,
  GLSL_MEGA_ANIM,
  MEGA_ANIM_TUNING as REEXPORTED_TUNING,
  MEGA_IMAGE_ASPECT,
  MEGA_SPAN_X,
  megaEllipseRadius,
} from '../../public/js/cosmic-backdrop.js';
import {
  MEGA_ANIM_IMAGE_ASPECT,
  MEGA_ANIM_TUNING,
  MEGA_LIGHT_PERIODS,
  MEGA_MAX_SHIPS,
  MEGA_RING_CONTROL_POINTS,
  MEGA_RING_HOMOGRAPHY,
  MEGA_RING_HOMOGRAPHY_INV,
  MEGA_RING_RADII,
  MEGA_SPIKE_TIPS,
  MEGA_SPOKE_ANGLES,
  MegaTraffic,
  buildMegaLights,
  buildMegaRingPulses,
  buildMegaSpokePulses,
  megaImageToPlane,
  megaOcclusion,
  megaPlaneToImage,
  megaPolarToImage,
  megaPxPerSecToUv,
  megaWrapTime,
  packMegaLights,
} from '../../public/js/megastructure-anim.js';
import { getMegaTimeScaleUrlOverride, resetBackdropUrlOverrideForTests } from '../../public/js/renderer.js';

const P = MEGA_ANIM_TUNING.commonPeriodSec;
const sqDist = (ax, ay, bx, by) => Math.hypot(ax - bx, (ay - by) * MEGA_ANIM_IMAGE_ASPECT);
const divides = (period) => Math.abs(P / period - Math.round(P / period)) < 1e-9;

describe('Megastructure animation geometry', () => {
  it('shares the image aspect and exposes one tuning object', () => {
    expect(MEGA_ANIM_IMAGE_ASPECT).toBe(MEGA_IMAGE_ASPECT);
    expect(REEXPORTED_TUNING).toBe(MEGA_ANIM_TUNING);
  });

  it('homography maps the measured spoke junctions and ring points within tolerance', () => {
    MEGA_RING_CONTROL_POINTS.junctions.forEach(([x, y], k) => {
      const p = megaPolarToImage(1, MEGA_SPOKE_ANGLES[k]);
      expect(sqDist(p.x, p.y, x, y)).toBeLessThan(0.01);
    });
    const rings = { outer: MEGA_RING_RADII.outer, middle: MEGA_RING_RADII.middle, inner: MEGA_RING_RADII.inner };
    for (const [name, R] of Object.entries(rings)) {
      for (const [x, y] of MEGA_RING_CONTROL_POINTS[name]) {
        const q = megaImageToPlane(x, y);
        expect(q.w).toBeGreaterThan(0);
        expect(Math.abs(Math.hypot(q.X, q.Y) - R)).toBeLessThan(0.04);
      }
    }
    // Ring order and the plane centre near the painted core.
    expect(MEGA_RING_RADII.outer).toBeGreaterThan(MEGA_RING_RADII.middle);
    expect(MEGA_RING_RADII.middle).toBeGreaterThan(MEGA_RING_RADII.inner);
    const c = megaPlaneToImage(0, 0);
    expect(sqDist(c.x, c.y, 0.501838, 0.493464)).toBeLessThan(0.025);
  });

  it('inverse homography round-trips', () => {
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        let s = 0;
        for (let k = 0; k < 3; k++) s += MEGA_RING_HOMOGRAPHY[i][k] * MEGA_RING_HOMOGRAPHY_INV[k][j];
        expect(s).toBeCloseTo(i === j ? 1 : 0, 9);
      }
    }
    const p = megaPlaneToImage(0.3, -0.7);
    const q = megaImageToPlane(p.x, p.y);
    expect(q.X).toBeCloseTo(0.3, 9);
    expect(q.Y).toBeCloseTo(-0.7, 9);
  });

  it('spokes are distinct and the occlusion covers the tower but not the open lanes', () => {
    expect(MEGA_SPOKE_ANGLES).toHaveLength(8);
    for (let k = 1; k < 8; k++) expect(MEGA_SPOKE_ANGLES[k]).toBeGreaterThan(MEGA_SPOKE_ANGLES[k - 1] + 0.5);
    const core = megaPlaneToImage(0, 0);
    expect(megaOcclusion(core.x, core.y)).toBe(1);
    // Near side of every lane (bottom of the image) is never occluded.
    for (const o of MEGA_ANIM_TUNING.traffic.orbiters) {
      let best = null;
      for (let i = 0; i < 360; i++) {
        const p = megaPolarToImage(o.radius, (i / 360) * Math.PI * 2);
        if (!best || p.y > best.y) best = p;
      }
      expect(megaOcclusion(best.x, best.y)).toBe(0);
    }
  });

  it('running lights sit inside the structure mask, away from the tower, within uniform limits', () => {
    const lights = buildMegaLights();
    expect(lights.length).toBeGreaterThan(16);
    expect(lights.length).toBeLessThanOrEqual(32);
    for (const l of lights) {
      // Spike tips reach slightly into the mask feather (weight > 0.85 there).
      expect(megaEllipseRadius(l.x, 1 - l.y)).toBeLessThan(1.05);
      expect(megaOcclusion(l.x, l.y)).toBeLessThan(0.05);
      expect(['white', 'red', 'amber']).toContain(l.color);
      expect(MEGA_LIGHT_PERIODS).toContain(l.period);
    }
    // Every measured spike tip carries a light.
    for (const tip of MEGA_SPIKE_TIPS) {
      expect(lights.some((l) => l.x === tip.x && l.y === tip.y)).toBe(true);
    }
    const counts = { white: 0, red: 0, amber: 0 };
    for (const l of lights) counts[l.color]++;
    expect(counts.white).toBeGreaterThan(counts.red + counts.amber);
    for (const packed of packMegaLights(lights)) {
      expect(Math.abs(packed[2])).toBeGreaterThan(1);
      expect(packed[3] - Math.floor(packed[3])).toBeLessThan(1);
    }
  });
});

describe('Megastructure animation periodic wrap', () => {
  it('every pulse and light period divides the common period', () => {
    for (const sp of buildMegaSpokePulses()) expect(divides(sp.period)).toBe(true);
    for (const rp of buildMegaRingPulses()) {
      expect(divides(rp.period)).toBe(true);
      // The per-cycle start-angle step closes after P / period cycles.
      const turns = (rp.stepAngle * (P / rp.period)) / (Math.PI * 2);
      expect(Math.abs(turns - Math.round(turns))).toBeLessThan(1e-9);
      expect(rp.travel).toBeLessThan(rp.period);
    }
    for (const period of MEGA_LIGHT_PERIODS) expect(divides(period)).toBe(true);
    const lt = MEGA_ANIM_TUNING.lights;
    expect(lt.doubleGapSec + lt.flashSec).toBeLessThan(Math.min(...MEGA_LIGHT_PERIODS));
  });

  it('megaWrapTime stays in [0, period) and matches the double-precision remainder', () => {
    for (const t of [0, 0.5, P - 1e-9, P, P + 0.25, 3600.125, 6 * 3600 + 17.5, 1e7 + 0.75, 1e9 + 3.5]) {
      const w = megaWrapTime(t);
      expect(w).toBeGreaterThanOrEqual(0);
      expect(w).toBeLessThan(P);
      expect(Math.abs(w - (t % P))).toBeLessThan(1e-6);
    }
    expect(megaWrapTime(NaN)).toBe(0);
  });

  it('the backdrop uploads the wrapped time and never leaves [0, period)', () => {
    const b = new CosmicBackdrop();
    b.setVariant('megastructure');
    b._megaUniforms.uMegaReady.value = 1.0; // simulate the loaded painting (headless never loads it)
    b.setMegaTimeScale(600);
    for (let i = 0; i < 400; i++) {
      b.update(0.1);
      const T = b._megaUniforms.uMegaAnimT.value;
      expect(T).toBeGreaterThanOrEqual(0);
      expect(T).toBeLessThan(P);
      expect(Math.abs(T - (b.megaAnimTime % P))).toBeLessThan(1e-6);
    }
    expect(b.megaAnimTime).toBeCloseTo(400 * 0.1 * 600, 6);
    b.dispose();
  });
});

describe('Megastructure ship traffic (CPU, seamless)', () => {
  const dtFrame = 1 / 60;
  const SIX_HOURS = 6 * 3600;

  function checkStep(prev, cur, dt, maxAlphaStep) {
    for (let i = 0; i < cur.length; i++) {
      const a = prev[i];
      const s = cur[i];
      // Plain throws inside the hot loop (an expect() per ship per frame is far too slow).
      if (!(Number.isFinite(s.x) && Number.isFinite(s.y) && Number.isFinite(s.alpha))) {
        throw new Error(`ship ${i} has a non-finite state`);
      }
      const disp = sqDist(a.x, a.y, s.x, s.y);
      if (disp > 3 * s.speedUv * dt + 1e-12) {
        throw new Error(`ship ${i} (${s.kind}) jumped ${disp} > ${3 * s.speedUv * dt}`);
      }
      if (Math.abs(s.alpha - a.alpha) > maxAlphaStep) {
        throw new Error(`ship ${i} (${s.kind}) alpha popped ${a.alpha} -> ${s.alpha}`);
      }
      if (s.alpha > 0.01) {
        // Inside the structure mask (ellipse radius < 1.1 = mask weight > 0.6; the feather ends at 1.2).
        if (!(megaEllipseRadius(s.x, 1 - s.y) < 1.1)) throw new Error(`ship ${i} outside the structure mask`);
        if (s.alpha > 1 - megaOcclusion(s.x, s.y) + 1e-9) throw new Error(`ship ${i} visible inside the tower`);
      }
    }
  }
  const snap = (ships) => ships.map((s) => ({ ...s }));

  it('has a sane fleet and calibrated speed', () => {
    const tr = new MegaTraffic({ spanX: MEGA_SPAN_X, maskRadius: megaEllipseRadius });
    const ships = tr.update(0);
    expect(ships.length).toBeGreaterThanOrEqual(12);
    expect(ships.length).toBeLessThanOrEqual(MEGA_MAX_SHIPS);
    expect(ships.filter((s) => s.kind === 'shuttle').length).toBeGreaterThanOrEqual(3);
    // 0.75 px/s at a 62 degree FOV on a 1280 px view.
    const pxPerRad = 640 / Math.tan((31 * Math.PI) / 180);
    expect(tr.nominalSpeedUv * MEGA_SPAN_X * pxPerRad).toBeCloseTo(0.75, 9);
    expect(megaPxPerSecToUv(1, MEGA_SPAN_X)).toBeCloseTo(1 / (MEGA_SPAN_X * pxPerRad), 12);
    for (const s of ships) {
      const f = s.speedUv / tr.nominalSpeedUv;
      expect(f).toBeGreaterThanOrEqual(0.6 - 1e-9);
      expect(f).toBeLessThanOrEqual(1.4 + 1e-9);
    }
  });

  it('never jumps or pops over 6 hours (frame windows, coarse sweep and every shuttle trip boundary)', () => {
    // Coarse sweep across 6 h, recording shuttle trip boundaries.
    const coarse = new MegaTraffic({ spanX: MEGA_SPAN_X, maskRadius: megaEllipseRadius });
    const boundaries = [];
    let prev = snap(coarse.update(0));
    const lastK = coarse.shuttles.map((s) => s.cursor.k);
    const dtCoarse = 0.5;
    for (let t = dtCoarse; t <= SIX_HOURS; t += dtCoarse) {
      const cur = coarse.update(t);
      checkStep(prev, cur, dtCoarse, 0.25);
      coarse.shuttles.forEach((s, i) => {
        const c = s.cursor;
        if (c.k !== lastK[i]) {
          lastK[i] = c.k;
          boundaries.push(c.start, c.start + c.wait, c.start + c.wait + c.dur);
        }
      });
      prev = snap(cur);
    }
    expect(boundaries.length).toBeGreaterThan(20);

    // Frame-rate windows at the start, middle and end, plus 2 s around every trip boundary.
    const windows = [[0, 60], [3 * 3600, 3 * 3600 + 60], [SIX_HOURS - 60, SIX_HOURS]];
    for (const b of boundaries) if (b > 1 && b < SIX_HOURS - 1) windows.push([b - 1, b + 1]);
    windows.sort((a, b) => a[0] - b[0]);
    const fine = new MegaTraffic({ spanX: MEGA_SPAN_X, maskRadius: megaEllipseRadius });
    let frames = 0;
    for (const [t0, t1] of windows) {
      let p = snap(fine.update(t0));
      for (let i = 1; t0 + i * dtFrame <= t1; i++) {
        const cur = fine.update(t0 + i * dtFrame);
        checkStep(p, cur, dtFrame, 0.02);
        p = snap(cur);
        frames++;
      }
    }
    expect(frames).toBeGreaterThan(10000);
  });

  it('is a pure function of time (random access matches sequential evaluation)', () => {
    const seq = new MegaTraffic({ spanX: MEGA_SPAN_X, maskRadius: megaEllipseRadius });
    for (let t = 0; t <= 7200; t += 37) seq.update(t);
    const a = snap(seq.update(7200));
    const b = snap(new MegaTraffic({ spanX: MEGA_SPAN_X, maskRadius: megaEllipseRadius }).update(7200));
    const c = snap(seq.update(1234)); // backwards in time resets the shuttle cursors
    const d = snap(new MegaTraffic({ spanX: MEGA_SPAN_X, maskRadius: megaEllipseRadius }).update(1234));
    expect(a).toEqual(b);
    expect(c).toEqual(d);
  });

  it('orbiters move every frame and shuttles hide while docked', () => {
    const tr = new MegaTraffic({ spanX: MEGA_SPAN_X, maskRadius: megaEllipseRadius });
    const a = snap(tr.update(1000));
    const b = snap(tr.update(1010));
    let docked = 0;
    for (let i = 0; i < a.length; i++) {
      if (a[i].kind === 'orbiter') expect(sqDist(a[i].x, a[i].y, b[i].x, b[i].y)).toBeGreaterThan(0);
    }
    for (let t = 0; t < 4 * 3600; t += 5) {
      for (const s of tr.update(t)) if (s.kind === 'shuttle' && s.alpha === 0) docked++;
    }
    expect(docked).toBeGreaterThan(0);
  });
});

describe('Megastructure animation gating', () => {
  it('black-hole mode keeps the overlay off and does no CPU traffic work', () => {
    const b = new CosmicBackdrop();
    for (let i = 0; i < 10; i++) b.update(0.1);
    expect(b._megaUniforms.uMegaAnimOn.value).toBe(0);
    expect(b._megaUniforms.uMegaAnimT.value).toBe(0);
    expect(b._megaTraffic).toBeNull();
    expect(b.megaAnimTime).toBe(0);
    expect(b.isMegaAnimActive).toBe(false);
    b.dispose();
  });

  it('stays off until the painting is ready, then animates; switching back turns it off', () => {
    const b = new CosmicBackdrop();
    b.setVariant('megastructure');
    b.update(0.1);
    expect(b._megaUniforms.uMegaAnimOn.value).toBe(0);
    expect(b._megaTraffic).toBeNull();

    b._megaUniforms.uMegaReady.value = 1.0;
    b.update(0.1);
    expect(b._megaUniforms.uMegaAnimOn.value).toBe(1);
    expect(b._megaTraffic).not.toBeNull();
    const A = b._megaUniforms.uMegaShipA.value;
    const B = b._megaUniforms.uMegaShipB.value;
    expect(A).toHaveLength(MEGA_MAX_SHIPS);
    const ships = b._megaTraffic.ships;
    expect(A[0].x).toBeCloseTo(ships[0].x, 12);
    expect(A[0].y).toBeCloseTo(1 - ships[0].y, 12);
    expect(B[0].x).toBeCloseTo(ships[0].alpha, 12);
    for (let i = ships.length; i < MEGA_MAX_SHIPS; i++) expect(B[i].x).toBe(0);

    b.setMegaAnimTime(3600);
    expect(b.megaAnimTime).toBe(3600);
    expect(b._megaUniforms.uMegaAnimT.value).toBe(0);

    b.setVariant('black_hole');
    expect(b._megaUniforms.uMegaAnimOn.value).toBe(0);
    const t = b.megaAnimTime;
    b.update(0.1);
    expect(b.megaAnimTime).toBe(t);
    expect(b._megaUniforms.uMegaAnimOn.value).toBe(0);
    b.dispose();
  });

  it('shares the overlay uniforms with both sky materials and keeps arrays within WebGL limits', () => {
    const b = new CosmicBackdrop();
    const u = b._megaUniforms;
    expect(b.skyDome.material.uniforms.uMegaShipA).toBe(u.uMegaShipA);
    expect(b.skyDome.material.uniforms.uMegaAnimOn).toBe(u.uMegaAnimOn);
    for (const key of ['uMegaSpoke', 'uMegaRingPulseA', 'uMegaRingPulseB', 'uMegaLight', 'uMegaShipA', 'uMegaShipB']) {
      expect(u[key].value.length).toBeLessThanOrEqual(32);
    }
    expect(b.skyDome.material.fragmentShader).toContain('megaAnimEmission');
    // The deep stars need nothing new.
    expect(b.deepStars.material.uniforms.uMegaAnimOn).toBeUndefined();
    b.dispose();
  });

  it('setMegaTimeScale clamps to 0..600', () => {
    const b = new CosmicBackdrop();
    expect(b.setMegaTimeScale(10)).toBe(10);
    expect(b.setMegaTimeScale(-3)).toBe(0);
    expect(b.setMegaTimeScale(1e6)).toBe(600);
    expect(b.setMegaTimeScale('nope')).toBe(1);
    b.dispose();
  });
});

describe('Megastructure animation GLSL', () => {
  it('follows the GLSL ES 1.00 rules', () => {
    const src = GLSL_MEGA_ANIM;
    expect(src).not.toMatch(/\btanh\s*\(/);
    expect(src).not.toMatch(/\bround\s*\(/);
    expect(src).not.toMatch(/\btexture\s*\(/);
    expect(src).not.toMatch(/\bpow\s*\(/);
    expect(src).not.toMatch(/^\s*(in|out)\s+/m);
    expect(src).not.toMatch(/\b(in|out|inout)\s+(float|vec[234]|mat[34]|int)\b/);
    // Every number literal is a decimaled float, except loop counters and array sizes.
    const stripped = src
      .replace(/for\s*\([^)]*\)/g, 'for()')
      .replace(/\[\s*\d+\s*\]/g, '[]')
      .replace(/\d+\.\d*(e[-+]?\d+)?|\d+e[-+]?\d+/g, 'F');
    const bare = stripped.match(/(?<![\w.])\d+(?![\w.])/g);
    expect(bare).toBeNull();
    // Loops have constant bounds.
    for (const m of src.matchAll(/for\s*\(([^)]*)\)/g)) {
      expect(m[1]).toMatch(/^int i = 0; i < \d+; i\+\+$/);
    }
    // Uniform arrays stay small.
    for (const m of src.matchAll(/uniform vec4 \w+\[(\d+)\]/g)) expect(Number(m[1])).toBeLessThanOrEqual(32);
  });
});

describe('?megaTimeScale= URL override', () => {
  afterEach(() => {
    delete globalThis.location;
    resetBackdropUrlOverrideForTests();
  });

  it('defaults to 1 headless and parses / clamps the query once', () => {
    delete globalThis.location;
    resetBackdropUrlOverrideForTests();
    expect(getMegaTimeScaleUrlOverride()).toBe(1);

    globalThis.location = { search: '?megaTimeScale=120' };
    resetBackdropUrlOverrideForTests();
    expect(getMegaTimeScaleUrlOverride()).toBe(120);
    globalThis.location = { search: '?megaTimeScale=5' };
    expect(getMegaTimeScaleUrlOverride()).toBe(120); // read once

    globalThis.location = { search: '?megaTimeScale=99999' };
    resetBackdropUrlOverrideForTests();
    expect(getMegaTimeScaleUrlOverride()).toBe(600);
    globalThis.location = { search: '?megaTimeScale=-4' };
    resetBackdropUrlOverrideForTests();
    expect(getMegaTimeScaleUrlOverride()).toBe(0);
    globalThis.location = { search: '?megaTimeScale=abc' };
    resetBackdropUrlOverrideForTests();
    expect(getMegaTimeScaleUrlOverride()).toBe(1);
  });
});
