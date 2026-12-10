/**
 * BROADSIDE HYPERION — Enterprise NX-01 hull skin (albedo + emissive atlas).
 *
 * Pure, headless-safe: every pixel is written into Uint8Array RGBA buffers (no DOM, no canvas), then wrapped into
 * cached THREE.DataTexture objects through `createBitmapDataTexture` (textures.js conventions: sRGB maps, mipmaps,
 * anisotropy 4). One 2048x1024 atlas (layout and UV projections in `nx01-atlas.js`, baked into `NX01_MODEL` by
 * `scripts/build-nx01-model.mjs`) carries all surface detail so the mesh can stay at ~7,500 triangles.
 *
 * Layers: Starfleet light grey with a gentle blue-grey tonal drift, the saucer panel detail (the optimised
 * `/textures/nx01-saucer-aztec.jpg`, a radial aztec panel map, loaded at runtime in browsers; a procedural radial
 * aztec stand-in is used headless and until the JPEG arrives), fine panel lines, lit window rows, "ENTERPRISE" /
 * "NX-01" / "UNITED EARTH STARFLEET" lettering, blue nacelle warp grilles and strips, red Bussard domes, a bronze
 * deflector dish, red-orange impulse exhausts, red port / green starboard running lights and a team stripe.
 * The base image is painted once (~100 ms); each team only recolours its stripes (a few ms).
 * Shared cached textures must never be disposed.
 */

import * as THREE from 'three';
import { createBitmapDataTexture } from './textures.js';
import { NX01_MODEL } from './nx01-model-data.js';
import {
  NX01_ATLAS_W,
  NX01_ATLAS_H,
  NX01_SAUCER,
  NX01_NACELLE_AXIS,
  NX01_RECTS,
  NX01_RIM_Z,
  NX01_MISC_PX_PER_M,
  NX01_MISC_X_HALF,
  NX01_MISC_Y_HALF,
  NX01_MISC_Z_LO,
  NX01_PLAN_PX_PER_M,
  nx01DorsalPx,
  nx01VentralPx,
  nx01RimPx,
  nx01ImpulsePx,
} from './nx01-atlas.js';

export { NX01_ATLAS_W, NX01_ATLAS_H, NX01_PLAN_PX_PER_M };

export const NX01_AZTEC_URL = '/textures/nx01-saucer-aztec.jpg';
const AZTEC_SIZE = 1024;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function hash2(a, b, s) {
  let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263) ^ Math.imul(s | 0, 1013904223);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const clamp = (v, a, b) => (v < a ? a : (v > b ? b : v));
const HULL_EM = 14;

function makeNoiseGrid(n, seed) {
  const g = new Float32Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) g[y * n + x] = hash2(x, y, seed) * 2 - 1;
  return g;
}
const NOISE_N = 64;
const NOISE_A = makeNoiseGrid(NOISE_N, 11);
const NOISE_B = makeNoiseGrid(NOISE_N, 23);

/** Bilinear lattice noise in [-1, 1], tiled. */
function lattice(grid, x, y) {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const i0 = ((x0 % NOISE_N) + NOISE_N) % NOISE_N, j0 = ((y0 % NOISE_N) + NOISE_N) % NOISE_N;
  const i1 = (i0 + 1) % NOISE_N, j1 = (j0 + 1) % NOISE_N;
  const a = grid[j0 * NOISE_N + i0], b = grid[j0 * NOISE_N + i1];
  const c = grid[j1 * NOISE_N + i0], d = grid[j1 * NOISE_N + i1];
  return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
}

// ---------------------------------------------------------------------------
// Block font (5x7)
// ---------------------------------------------------------------------------

const GLYPHS = {
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  N: ['#...#', '##..#', '##..#', '#.#.#', '#..##', '#..##', '#...#'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  I: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '#####'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
  U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  0: ['.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.'],
  1: ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  '-': ['.....', '.....', '.....', '#####', '.....', '.....', '.....'],
  ' ': ['.....', '.....', '.....', '.....', '.....', '.....', '.....'],
};

/** Width in pixels of `text` at `scale` with `gap` pixels between letters. */
export function nx01TextWidth(text, scale, gap) {
  return text.length * 5 * scale + (text.length - 1) * gap;
}

function drawText(ctx, text, cx, cy, scale, gap, color, emissive = null) {
  const tw = nx01TextWidth(text, scale, gap);
  const th = 7 * scale;
  const x0 = Math.round(cx - tw / 2);
  const y0 = Math.round(cy - th / 2);
  for (let ci = 0; ci < text.length; ci++) {
    const g = GLYPHS[text[ci]];
    if (!g) continue;
    const gx = x0 + ci * (5 * scale + gap);
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 5; c++) {
        if (g[r][c] !== '#') continue;
        for (let sy = 0; sy < scale; sy++) {
          for (let sx = 0; sx < scale; sx++) {
            const px = gx + c * scale + sx;
            const py = y0 + r * scale + sy;
            if (px < 0 || py < 0 || px >= NX01_ATLAS_W || py >= NX01_ATLAS_H) continue;
            const i = (py * NX01_ATLAS_W + px) * 4;
            ctx.map[i] = color[0]; ctx.map[i + 1] = color[1]; ctx.map[i + 2] = color[2];
            if (emissive) { ctx.em[i] = emissive[0]; ctx.em[i + 1] = emissive[1]; ctx.em[i + 2] = emissive[2]; }
          }
        }
      }
    }
  }
  return { x0, y0, x1: x0 + tw, y1: y0 + th };
}

// ---------------------------------------------------------------------------
// Pixel plumbing
// ---------------------------------------------------------------------------

function setPx(ctx, x, y, mr, mg, mb, er, eg, eb) {
  if (x < 0 || y < 0 || x >= NX01_ATLAS_W || y >= NX01_ATLAS_H) return;
  const i = (y * NX01_ATLAS_W + x) * 4;
  ctx.map[i] = mr; ctx.map[i + 1] = mg; ctx.map[i + 2] = mb;
  if (er !== undefined) { ctx.em[i] = er; ctx.em[i + 1] = eg; ctx.em[i + 2] = eb; }
}

function fillRect(ctx, x0, y0, x1, y1, m, e) {
  const xa = Math.max(0, Math.round(x0)), xb = Math.min(NX01_ATLAS_W, Math.round(x1));
  const ya = Math.max(0, Math.round(y0)), yb = Math.min(NX01_ATLAS_H, Math.round(y1));
  for (let y = ya; y < yb; y++) {
    for (let x = xa; x < xb; x++) {
      const i = (y * NX01_ATLAS_W + x) * 4;
      ctx.map[i] = m[0]; ctx.map[i + 1] = m[1]; ctx.map[i + 2] = m[2];
      if (e) { ctx.em[i] = e[0]; ctx.em[i + 1] = e[1]; ctx.em[i + 2] = e[2]; }
    }
  }
}

/** Multiplies the albedo of a rect by `f` (panel lines, weathering). */
function shadeRect(ctx, x0, y0, x1, y1, f) {
  const xa = Math.max(0, Math.round(x0)), xb = Math.min(NX01_ATLAS_W, Math.round(x1));
  const ya = Math.max(0, Math.round(y0)), yb = Math.min(NX01_ATLAS_H, Math.round(y1));
  for (let y = ya; y < yb; y++) {
    for (let x = xa; x < xb; x++) {
      const i = (y * NX01_ATLAS_W + x) * 4;
      ctx.map[i] *= f; ctx.map[i + 1] *= f; ctx.map[i + 2] *= f;
    }
  }
}

const HULL = [201, 205, 212];
const HULL_BLUE = [172, 182, 198];
const INK = [60, 68, 84];
const WINDOW_EM = [255, 226, 150];
const WINDOW_MAP = [230, 214, 160];

// ---------------------------------------------------------------------------
// Aztec panel detail
// ---------------------------------------------------------------------------

let _aztec = null; // Uint8Array 1024x1024 greyscale (browser, once the JPEG loaded)

/** Procedural radial aztec stand-in in 0..1 (rings of unevenly sized plates), headless and pre-load. */
function aztecProc(rPx, theta) {
  const ringW = 22;
  const ring = Math.floor(rPx / ringW);
  const rin = rPx - ring * ringW;
  const segs = Math.max(6, Math.round((2 * Math.PI * (ring + 0.5) * ringW) / 70));
  const a = (theta + Math.PI) / (2 * Math.PI) + hash2(ring, 3, 9) * 0.37;
  const sf = (a - Math.floor(a)) * segs;
  const seg = Math.floor(sf);
  let v = 0.5 + (hash2(ring, seg, 5) - 0.5) * 0.34;
  const lineR = rin < 0.8 ? 1 : 0;
  const lineA = (sf - seg) * (2 * Math.PI * (ring + 0.5) * ringW / segs) < 0.8 ? 1 : 0;
  if (lineR || lineA) v *= 0.7;
  return v;
}

function aztecAt(u, v, rPx, theta) {
  if (_aztec) {
    const x = clamp(u, 0, AZTEC_SIZE - 1.001), y = clamp(v, 0, AZTEC_SIZE - 1.001);
    const x0 = x | 0, y0 = y | 0;
    const fx = x - x0, fy = y - y0;
    const i = y0 * AZTEC_SIZE + x0;
    const a = _aztec[i], b = _aztec[i + 1], c = _aztec[i + AZTEC_SIZE], d = _aztec[i + AZTEC_SIZE + 1];
    return ((a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy) / 255;
  }
  return aztecProc(rPx, theta);
}

function paintSaucerPlan(ctx, rect, ventral) {
  const cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2;
  const rDisc = NX01_SAUCER.radius * NX01_PLAN_PX_PER_M;
  const k = (AZTEC_SIZE / 2) / rDisc;
  const W = NX01_ATLAS_W;
  // Evaluated per 2x2 block (the plan is ~4 px per source texel, so no visible detail is lost) to stay cold-start cheap.
  for (let y = rect.y; y < rect.y + rect.h; y += 2) {
    for (let x = rect.x; x < rect.x + rect.w; x += 2) {
      const dx = x + 1 - cx, dy = y + 1 - cy;
      const r = Math.hypot(dx, dy);
      const theta = Math.atan2(dy, dx);
      const t = lattice(NOISE_A, x / 46, y / 46) * 0.6 + lattice(NOISE_B, x / 15, y / 15) * 0.4;
      // blue-grey tonal drift (low frequency, subtle)
      const mix = clamp(0.5 + 0.5 * t, 0, 1) * 0.35;
      const r0 = HULL[0] + (HULL_BLUE[0] - HULL[0]) * mix;
      const g0 = HULL[1] + (HULL_BLUE[1] - HULL[1]) * mix;
      const b0 = HULL[2] + (HULL_BLUE[2] - HULL[2]) * mix;
      const g = r < rDisc + 4
        ? aztecAt((ventral ? -dx : dx) * k + AZTEC_SIZE / 2, dy * k + AZTEC_SIZE / 2, r, theta)
        : 0.5;
      const f = 0.78 + 0.5 * g;
      const cr = clamp(r0 * f, 0, 255), cg = clamp(g0 * f, 0, 255), cb = clamp(b0 * f, 0, 255);
      for (let yy = y; yy < Math.min(y + 2, rect.y + rect.h); yy++) {
        for (let xx = x; xx < Math.min(x + 2, rect.x + rect.w); xx++) {
          const i = (yy * W + xx) * 4;
          ctx.map[i] = cr; ctx.map[i + 1] = cg; ctx.map[i + 2] = cb; ctx.map[i + 3] = 255;
        }
      }
    }
  }
}

function paintWindowRing(ctx, ventral, rM, spacingM, a0, a1, seed) {
  const toPx = ventral ? nx01VentralPx : nx01DorsalPx;
  const n = Math.floor(((a1 - a0) * rM) / spacingM);
  for (let k = 0; k < n; k++) {
    if (hash2(k, seed, 77) < 0.16) continue; // dark windows
    const th = a0 + ((a1 - a0) * k) / n;
    const x = NX01_SAUCER.xc + Math.cos(th) * rM;
    const y = Math.sin(th) * rM;
    const [px, py] = toPx(x, y);
    setPx(ctx, Math.round(px), Math.round(py), WINDOW_MAP[0], WINDOW_MAP[1], WINDOW_MAP[2], WINDOW_EM[0], WINDOW_EM[1], WINDOW_EM[2]);
    setPx(ctx, Math.round(px) + 1, Math.round(py), WINDOW_MAP[0], WINDOW_MAP[1], WINDOW_MAP[2], WINDOW_EM[0] * 0.8, WINDOW_EM[1] * 0.8, WINDOW_EM[2] * 0.8);
  }
}

// ---------------------------------------------------------------------------
// Region painters
// ---------------------------------------------------------------------------

function paintDorsal(ctx, info) {
  const r = NX01_RECTS.dorsal;
  paintSaucerPlan(ctx, r, false);
  // window rings near the saucer edge (forward 300 degrees)
  paintWindowRing(ctx, false, 62.2, 2.3, -2.7, 2.7, 1);
  paintWindowRing(ctx, false, 59.6, 2.9, -2.6, 2.6, 2);
  // lettering: ENTERPRISE across the forward plateau, NX-01 on each flank (letters upright, bow up)
  info.dorsalName = drawText(ctx, 'ENTERPRISE', ...pxOf(nx01DorsalPx(70, 0)), 3, 3, INK);
  const [rx, ry] = nx01DorsalPx(14, 47);
  info.dorsalRegistry = drawText(ctx, 'NX-01', rx, ry, 3, 3, INK);
  const [lx, ly] = nx01DorsalPx(14, -47);
  info.dorsalRegistryStbd = drawText(ctx, 'NX-01', lx, ly, 3, 3, INK);
}

function paintVentral(ctx, info) {
  const r = NX01_RECTS.ventral;
  paintSaucerPlan(ctx, r, true);
  paintWindowRing(ctx, true, 62.2, 2.6, -2.7, 2.7, 3);
  // deflector dish: bronze / gold disc with concentric rings, faintly glowing
  const [dx, dy] = nx01VentralPx(49, 0);
  const rIn = 6.2 * NX01_PLAN_PX_PER_M, rOut = 8.6 * NX01_PLAN_PX_PER_M;
  for (let y = Math.floor(dy - rOut - 1); y <= Math.ceil(dy + rOut + 1); y++) {
    for (let x = Math.floor(dx - rOut - 1); x <= Math.ceil(dx + rOut + 1); x++) {
      const d = Math.hypot(x + 0.5 - dx, y + 0.5 - dy);
      if (d > rOut) continue;
      const i = (y * NX01_ATLAS_W + x) * 4;
      if (d < rIn) {
        const ring = 0.5 + 0.5 * Math.cos(d * 0.9);
        const k = 0.55 + 0.45 * (1 - d / rIn) + ring * 0.12;
        ctx.map[i] = 210 * k; ctx.map[i + 1] = 150 * k; ctx.map[i + 2] = 70 * k;
        ctx.em[i] = 255 * k; ctx.em[i + 1] = 170 * k; ctx.em[i + 2] = 60 * k;
      } else {
        const k = 0.6 + 0.4 * Math.cos((d - rIn) * 1.4);
        ctx.map[i] = 96 * k; ctx.map[i + 1] = 84 * k; ctx.map[i + 2] = 76 * k;
        ctx.em[i] = 20; ctx.em[i + 1] = 16; ctx.em[i + 2] = 10;
      }
    }
  }
  // lettering as seen from below
  info.ventralName = drawText(ctx, 'ENTERPRISE', ...pxOf(nx01VentralPx(92, 0)), 3, 3, INK);
  const [vx, vy] = nx01VentralPx(12, -46);
  info.ventralRegistry = drawText(ctx, 'NX-01', vx, vy, 3, 3, INK);
  const [px2, py2] = nx01VentralPx(12, 46);
  info.ventralRegistryPort = drawText(ctx, 'NX-01', px2, py2, 3, 3, INK);
  info.ventralLegend = drawText(ctx, 'UNITED EARTH STARFLEET', ...pxOf(nx01VentralPx(70, 0)), 1, 1, [84, 94, 112]);
}

const pxOf = (p) => [p[0], p[1]];

function paintRim(ctx, stripe, info) {
  const r = NX01_RECTS.rim;
  const W = NX01_ATLAS_W;
  for (let y = r.y; y < r.y + r.h; y++) {
    for (let x = r.x; x < r.x + r.w; x++) {
      const t = lattice(NOISE_A, x / 40, y / 24) * 0.5 + lattice(NOISE_B, x / 9, y / 9) * 0.5;
      const f = 0.86 + 0.07 * t;
      const i = (y * W + x) * 4;
      ctx.map[i] = HULL[0] * f; ctx.map[i + 1] = HULL[1] * f; ctx.map[i + 2] = HULL[2] * f; ctx.map[i + 3] = 255;
    }
  }
  // panel seams
  for (let x = r.x; x < r.x + r.w; x += 24 + ((x * 7) % 5)) shadeRect(ctx, x, r.y, x + 1, r.y + r.h, 0.78);
  for (const z of [4.4, -2.2, -4.6]) {
    const yy = nx01RimPx(0, z)[1];
    shadeRect(ctx, r.x, yy, r.x + r.w, yy + 1, 0.74);
  }
  // window rows (lit), forward arc only
  const a0 = nx01RimPx(-2.75, 0)[0], a1 = nx01RimPx(2.75, 0)[0];
  const rows = [{ z: 2.6, step: 7 }, { z: 1.2, step: 7 }, { z: -0.4, step: 9 }];
  rows.forEach((row, ri) => {
    const yy = Math.round(nx01RimPx(0, row.z)[1]);
    for (let x = a0; x < a1; x += row.step) {
      if (hash2(Math.round(x), ri, 31) < 0.2) continue;
      setPx(ctx, Math.round(x), yy, WINDOW_MAP[0], WINDOW_MAP[1], WINDOW_MAP[2], WINDOW_EM[0], WINDOW_EM[1], WINDOW_EM[2]);
      setPx(ctx, Math.round(x) + 1, yy, WINDOW_MAP[0], WINDOW_MAP[1], WINDOW_MAP[2], WINDOW_EM[0], WINDOW_EM[1], WINDOW_EM[2]);
      setPx(ctx, Math.round(x), yy + 1, WINDOW_MAP[0], WINDOW_MAP[1], WINDOW_MAP[2], WINDOW_EM[0] * 0.7, WINDOW_EM[1] * 0.7, WINDOW_EM[2] * 0.7);
    }
  });
  // team stripe
  const sy0 = Math.round(nx01RimPx(0, -0.9)[1]);
  const sy1 = Math.round(nx01RimPx(0, -1.7)[1]);
  for (let y = sy0; y < sy1; y++) for (let x = r.x + 2; x < r.x + r.w - 2; x++) stripe.push((y * W + x) * 4);
  // running lights: red port (+y, theta +90 deg), green starboard (theta -90 deg), white aft-facing at the bow
  const lights = [
    { th: Math.PI / 2, m: [255, 40, 40], e: [255, 30, 30] },
    { th: -Math.PI / 2, m: [60, 255, 90], e: [40, 255, 80] },
    { th: 0, m: [255, 255, 255], e: [255, 255, 255] },
  ];
  for (const l of lights) {
    const [lx, ly] = nx01RimPx(l.th, 1.4);
    for (let dy = -3; dy <= 3; dy++) for (let dx = -4; dx <= 4; dx++) {
      const d = Math.hypot(dx / 1.4, dy);
      if (d > 3) continue;
      const k = 1 - d / 3.4;
      setPx(ctx, Math.round(lx) + dx, Math.round(ly) + dy, l.m[0], l.m[1], l.m[2], l.e[0] * k, l.e[1] * k, l.e[2] * k);
    }
  }
  info.rim = { ...r };
}

function paintNacelle(ctx, rect, side, stripe, info) {
  const W = NX01_ATLAS_W;
  const len = NX01_NACELLE_AXIS.xFront - NX01_NACELLE_AXIS.xAft;
  const uOf = (x) => rect.x + ((NX01_NACELLE_AXIS.xFront - x) / len) * rect.w;
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    const rowF = (y - rect.y) / rect.h; // 0 inboard seam .. outboard .. 1
    const shadeV = 0.9 + 0.1 * Math.sin(rowF * Math.PI * 2 - Math.PI / 2);
    for (let x = rect.x; x < rect.x + rect.w; x++) {
      const t = lattice(NOISE_A, x / 60, y / 20) * 0.5 + lattice(NOISE_B, x / 11, y / 11) * 0.5;
      const mix = clamp(0.5 + 0.5 * t, 0, 1) * 0.3;
      const f = 0.96 * shadeV;
      const i = (y * W + x) * 4;
      ctx.map[i] = (HULL[0] + (HULL_BLUE[0] - HULL[0]) * mix) * f;
      ctx.map[i + 1] = (HULL[1] + (HULL_BLUE[1] - HULL[1]) * mix) * f;
      ctx.map[i + 2] = (HULL[2] + (HULL_BLUE[2] - HULL[2]) * mix) * f;
      ctx.map[i + 3] = 255;
    }
  }
  const rowOf = (a) => rect.y + ((a + Math.PI) / (2 * Math.PI)) * rect.h;
  // panel seams along and around
  for (let x = uOf(-32); x < rect.x + rect.w; x += 17) shadeRect(ctx, x, rect.y, x + 1, rect.y + rect.h, 0.8);
  for (let k = 1; k < 8; k++) { const y = rect.y + (k * rect.h) / 8; shadeRect(ctx, rect.x + 30, y, rect.x + rect.w, y + 1, 0.86); }
  // Bussard dome (front of the nacelle): red glowing gradient
  const uB = uOf(-19.2);
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    for (let x = rect.x; x < uB; x++) {
      const k = 0.55 + 0.45 * (1 - (x - rect.x) / (uB - rect.x));
      const j = 0.85 + 0.15 * Math.sin((y - rect.y) * 0.5);
      setPx(ctx, x, y, 150 * k, 20, 14, 255 * k * j, 36 * k, 18 * k);
    }
  }
  // warp grille band: louvred blue
  const uG0 = uB, uG1 = uOf(-31.9);
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    for (let x = Math.round(uG0); x < uG1; x++) {
      const lv = ((x - uG0) % 4) < 2.2 ? 1 : 0.18;
      setPx(ctx, x, y, 34 + 40 * lv, 70 + 80 * lv, 130 + 100 * lv, 40 * lv, 110 * lv, 255 * lv);
    }
  }
  fillRect(ctx, uG0 - 1, rect.y, uG0, rect.y + rect.h, [70, 74, 84]);
  fillRect(ctx, uG1, rect.y, uG1 + 2, rect.y + rect.h, [70, 74, 84]);
  // long warp-field strips: outboard (angle 0) and inboard (seam), plus upper-outboard
  for (const a of [0, Math.PI * 0.75, -Math.PI * 0.75]) {
    const yc = rowOf(a);
    const x0 = uOf(-37), x1 = uOf(-100);
    for (let x = Math.round(x0); x < x1; x++) {
      const gap = ((x - x0) % 46) > 40 ? 0.1 : 1;
      for (let dy = -2; dy <= 2; dy++) {
        const yy = Math.round(yc + dy);
        if (yy < rect.y || yy >= rect.y + rect.h) continue;
        const k = (dy === 0 ? 1 : (Math.abs(dy) === 1 ? 0.8 : 0.35)) * gap;
        setPx(ctx, x, yy, 40 + 60 * k, 90 + 110 * k, 150 + 100 * k, 30 * k, 110 * k, 255 * k);
      }
    }
  }
  // running lights: red on the port nacelle, green on the starboard nacelle (on the outboard shoulder)
  const nav = side > 0 ? { m: [255, 40, 40], e: [255, 30, 30] } : { m: [60, 255, 90], e: [40, 255, 80] };
  const nyc = rowOf(Math.PI / 4);
  const nxc = uOf(-40);
  for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
    const d = Math.hypot(dx, dy);
    if (d > 3.6) continue;
    const k = 1 - d / 4;
    setPx(ctx, Math.round(nxc) + dx, Math.round(nyc) + dy, nav.m[0], nav.m[1], nav.m[2], nav.e[0] * k, nav.e[1] * k, nav.e[2] * k);
  }
  // white aft strobe at the tail
  const sy = Math.round(rowOf(Math.PI / 2)), sx = Math.round(uOf(-110));
  for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
    const d = Math.hypot(dx, dy);
    if (d <= 3) setPx(ctx, sx + dx, sy + dy, 255, 255, 255, 255 * (1 - d / 3.6), 255 * (1 - d / 3.6), 255 * (1 - d / 3.6));
  }
  // team stripe band
  const b0 = Math.round(uOf(-92)), b1 = Math.round(uOf(-96));
  for (let y = rect.y; y < rect.y + rect.h; y++) for (let x = b0; x < b1; x++) stripe.push((y * W + x) * 4);
  info[side > 0 ? 'nacellePort' : 'nacelleStbd'] = { ...rect };
}

function paintMisc(ctx, info) {
  const W = NX01_ATLAS_W;
  const regs = [NX01_RECTS.planM, NX01_RECTS.sideY, NX01_RECTS.sideX, NX01_RECTS.impulse];
  for (const rect of regs) {
    for (let y = rect.y; y < rect.y + rect.h; y++) {
      for (let x = rect.x; x < rect.x + rect.w; x++) {
        const t = lattice(NOISE_A, x / 30, y / 30) * 0.5 + lattice(NOISE_B, x / 8, y / 8) * 0.5;
        const mix = clamp(0.5 + 0.5 * t, 0, 1) * 0.4;
        const cellx = Math.floor((x - rect.x) / 26), celly = Math.floor((y - rect.y) / 18);
        const f = 0.84 + 0.2 * hash2(cellx, celly, 13);
        const i = (y * W + x) * 4;
        ctx.map[i] = (HULL[0] + (HULL_BLUE[0] - HULL[0]) * mix) * f;
        ctx.map[i + 1] = (HULL[1] + (HULL_BLUE[1] - HULL[1]) * mix) * f;
        ctx.map[i + 2] = (HULL[2] + (HULL_BLUE[2] - HULL[2]) * mix) * f;
        ctx.map[i + 3] = 255;
        if ((x - rect.x) % 26 === 0 || (y - rect.y) % 18 === 0) { ctx.map[i] *= 0.74; ctx.map[i + 1] *= 0.74; ctx.map[i + 2] *= 0.74; }
      }
    }
  }
  // impulse exhausts on the rear faces of the booms (region bounding boxes in the three frame)
  const rects = [];
  for (const key of ['impulse_port', 'impulse_stbd']) {
    const b = NX01_MODEL.regionInfo?.[key];
    if (!b || !b.triangles) continue;
    const lo = nx01ImpulsePx(key === 'impulse_port' ? b.max[1] : b.min[1], b.min[2]);
    const hi = nx01ImpulsePx(key === 'impulse_port' ? b.min[1] : b.max[1], b.max[2]);
    const u0 = Math.min(lo[0], hi[0]), u1 = Math.max(lo[0], hi[0]);
    const v0 = Math.min(lo[1], hi[1]), v1 = Math.max(lo[1], hi[1]);
    rects.push({ u0, u1, v0, v1 });
  }
  for (const q of rects) {
    const mu = (q.u1 - q.u0) * 0.08, mv = (q.v1 - q.v0) * 0.1;
    const x0 = Math.round(q.u0 + mu), x1 = Math.round(q.u1 - mu), y0 = Math.round(q.v0 + mv), y1 = Math.round(q.v1 - mv);
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const cu = (x - (x0 + x1) / 2) / ((x1 - x0) / 2 || 1), cv = (y - (y0 + y1) / 2) / ((y1 - y0) / 2 || 1);
        const k = clamp(1 - (cu * cu + cv * cv) * 0.7, 0.2, 1);
        const louvre = (y - y0) % 4 < 1 ? 0.55 : 1;
        setPx(ctx, x, y, 120 * k, 40 * k, 20 * k, 255 * k * louvre, 110 * k * louvre, 40 * k * louvre);
      }
    }
    fillRect(ctx, x0 - 1, y0 - 1, x1 + 1, y0, [58, 62, 72]);
    fillRect(ctx, x0 - 1, y1, x1 + 1, y1 + 1, [58, 62, 72]);
  }
  info.impulseRects = rects;
}

/** Whole base atlas (team independent) plus the pixel indices of the team stripes. */
function buildBase() {
  const ctx = { map: new Uint8Array(NX01_ATLAS_W * NX01_ATLAS_H * 4), em: new Uint8Array(NX01_ATLAS_W * NX01_ATLAS_H * 4) };
  for (let i = 0; i < ctx.map.length; i += 4) {
    ctx.map[i] = HULL[0]; ctx.map[i + 1] = HULL[1]; ctx.map[i + 2] = HULL[2]; ctx.map[i + 3] = 255;
    ctx.em[i] = HULL_EM; ctx.em[i + 1] = HULL_EM; ctx.em[i + 2] = HULL_EM + 2; ctx.em[i + 3] = 255;
  }
  const stripe = [];
  const info = {};
  paintDorsal(ctx, info);
  paintVentral(ctx, info);
  paintRim(ctx, stripe, info);
  paintNacelle(ctx, NX01_RECTS.nacP, 1, stripe, info);
  paintNacelle(ctx, NX01_RECTS.nacS, -1, stripe, info);
  paintMisc(ctx, info);
  // dim hull emissive floor under the plain plating (keeps the belly readable in shadow)
  return { map: ctx.map, em: ctx.em, stripe: Int32Array.from(stripe), info };
}

// ---------------------------------------------------------------------------
// Caches, teams, textures, aztec JPEG loading
// ---------------------------------------------------------------------------

let _base = null;
const _bitmaps = new Map();
const _textures = new Map();

function teamRgb(team) {
  return team === 'omega' ? [244, 63, 94] : [56, 189, 248];
}

function paintTeam(bundle, team) {
  bundle.map.set(_base.map);
  bundle.emissive.set(_base.em);
  const c = teamRgb(team);
  const idx = _base.stripe;
  for (let k = 0; k < idx.length; k++) {
    const i = idx[k];
    bundle.map[i] = c[0] * 0.62; bundle.map[i + 1] = c[1] * 0.62; bundle.map[i + 2] = c[2] * 0.62;
    bundle.emissive[i] = c[0] * 0.12; bundle.emissive[i + 1] = c[1] * 0.12; bundle.emissive[i + 2] = c[2] * 0.12;
  }
  bundle.info = _base.info;
}

/**
 * Raw RGBA atlas arrays for a team (cached): `{ width, height, map, emissive, info }`.
 * `info` holds the pixel bounding boxes of the painted lettering and the impulse / rim rects.
 */
export function getNx01SkinBitmaps(team = 'alpha') {
  const key = team === 'omega' ? 'omega' : 'alpha';
  if (_bitmaps.has(key)) return _bitmaps.get(key);
  if (!_base) _base = buildBase();
  const bundle = {
    width: NX01_ATLAS_W,
    height: NX01_ATLAS_H,
    map: new Uint8Array(_base.map.length),
    emissive: new Uint8Array(_base.em.length),
    info: _base.info,
  };
  paintTeam(bundle, key);
  _bitmaps.set(key, bundle);
  return bundle;
}

/**
 * Installs the greyscale aztec map (1024 x 1024 bytes, e.g. the decoded `nx01-saucer-aztec.jpg`) and repaints every
 * existing atlas IN PLACE (bitmaps and DataTextures keep their identity; textures are flagged for re-upload).
 */
export function applyNx01Aztec(gray) {
  if (!gray || gray.length < AZTEC_SIZE * AZTEC_SIZE) return false;
  _aztec = gray;
  _base = buildBase();
  for (const [team, bundle] of _bitmaps) {
    paintTeam(bundle, team);
    const tex = _textures.get(team);
    if (tex) { tex.map.needsUpdate = true; tex.emissiveMap.needsUpdate = true; }
  }
  return true;
}

export function hasNx01Aztec() {
  return _aztec !== null;
}

let _aztecRequested = false;
/** Browser only: fetches the optimised JPEG once and calls `applyNx01Aztec`. Safe no-op headless. */
export function loadNx01Aztec(url = NX01_AZTEC_URL) {
  if (_aztecRequested) return;
  if (typeof document === 'undefined' || typeof document.createElement !== 'function' || typeof Image === 'undefined') return;
  _aztecRequested = true;
  try {
    const img = new Image();
    img.onload = () => {
      try {
        const cv = document.createElement('canvas');
        cv.width = AZTEC_SIZE; cv.height = AZTEC_SIZE;
        const g = cv.getContext('2d', { willReadFrequently: true });
        g.drawImage(img, 0, 0, AZTEC_SIZE, AZTEC_SIZE);
        const px = g.getImageData(0, 0, AZTEC_SIZE, AZTEC_SIZE).data;
        const gray = new Uint8Array(AZTEC_SIZE * AZTEC_SIZE);
        for (let i = 0; i < gray.length; i++) gray[i] = px[i * 4];
        applyNx01Aztec(gray);
      } catch (_e) { /* keep the procedural stand-in */ }
    };
    img.onerror = () => { _aztecRequested = false; };
    img.src = url;
  } catch (_e) {
    _aztecRequested = false;
  }
}

/** Cached `{ map, emissiveMap }` DataTextures per team. Never dispose them (shared by every NX-01 mesh). */
export function getNx01SkinTextures(team = 'alpha') {
  const key = team === 'omega' ? 'omega' : 'alpha';
  if (_textures.has(key)) return _textures.get(key);
  const bm = getNx01SkinBitmaps(key);
  const opts = { wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping, srgb: true, anisotropy: 4 };
  const out = {
    map: createBitmapDataTexture(bm.map, bm.width, bm.height, opts),
    emissiveMap: createBitmapDataTexture(bm.emissive, bm.width, bm.height, opts),
  };
  _textures.set(key, out);
  loadNx01Aztec();
  return out;
}
