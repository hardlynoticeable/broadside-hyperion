/**
 * BROADSIDE HYPERION — Enterprise NX-01 texture atlas layout and UV projections.
 *
 * Pure (no three, no DOM). Shared by `scripts/build-nx01-model.mjs` (bakes per-vertex UVs into
 * `nx01-model-data.js`), `nx01-skin.js` (paints the atlas) and the tests, so geometry and paint agree.
 *
 * Coordinates are the ship-local three.js frame of `NX01_MODEL`: +X bow, +Y PORT, +Z dorsal, metres.
 * Atlas pixels are in DATA-ROW space (row 0 = first row of the Uint8Array = v 0; DataTexture is not flipped).
 *
 * Layout (2048 x 1024):
 *   dorsal   0..768   x 0..768     saucer plan view from above (bow up, starboard right); the aztec JPG goes here
 *   ventral  768..1536 x 0..768    saucer plan view from below (bow up, port right)
 *   rim      0..1536  x 768..960   saucer outer wall, cylindrical (angle about the saucer centre, height)
 *   nacP/S   1536..2048 x 0..384   nacelles, cylindrical (x along the length, angle about the nacelle axis)
 *   planM    1536..2048 x 384..684 booms / pylons / governor / impulse bells, top and bottom faces (plan x, y)
 *   sideY    1536..2048 x 684..784 same parts, faces looking along +-Y (x, z)
 *   sideX    1536..2048 x 784..884 same parts, faces looking along +-X (y, z)
 *   impulse  1536..2048 x 884..1024 impulse bells only (port half / starboard half), planar (|y|, z)
 */

export const NX01_ATLAS_W = 2048;
export const NX01_ATLAS_H = 1024;

/** Saucer disc fitted to the model: centre x, outer radius, half extent of the planar square regions. */
export const NX01_SAUCER = Object.freeze({ xc: 47, radius: 66.5, half: 68 });

/** Nacelle axis (|y|, z) and extent along x. */
export const NX01_NACELLE_AXIS = Object.freeze({ y: 55.7, z: 16.7, xFront: -14.5, xAft: -112.5 });

export const NX01_RECTS = Object.freeze({
  dorsal: Object.freeze({ x: 0, y: 0, w: 768, h: 768 }),
  ventral: Object.freeze({ x: 768, y: 0, w: 768, h: 768 }),
  rim: Object.freeze({ x: 0, y: 768, w: 1536, h: 192 }),
  nacP: Object.freeze({ x: 1536, y: 0, w: 512, h: 192 }),
  nacS: Object.freeze({ x: 1536, y: 192, w: 512, h: 192 }),
  planM: Object.freeze({ x: 1536, y: 384, w: 512, h: 300 }),
  sideY: Object.freeze({ x: 1536, y: 684, w: 512, h: 100 }),
  sideX: Object.freeze({ x: 1536, y: 784, w: 512, h: 100 }),
  // impulse engine bells only: left half = port (+y), right half = starboard (-y); planar (|y|, z) projection
  impulse: Object.freeze({ x: 1536, y: 884, w: 512, h: 140 }),
});

/** Impulse-bell planar projection: centre |y|, half width, z range (metres). */
export const NX01_IMPULSE_PROJ = Object.freeze({ yc: 28, yHalf: 12, zLo: -6, zHi: 15 });

/** Rim strip: height range (z, m) mapped to the rect height. */
export const NX01_RIM_Z = Object.freeze({ lo: -7, hi: 9 });
/** Box-projected parts: pixels per metre in the misc column. */
export const NX01_MISC_PX_PER_M = 512 / 226;
export const NX01_MISC_X_HALF = 113;
export const NX01_MISC_Y_HALF = 66;
export const NX01_MISC_Z_LO = -11;

/** Per-triangle region ids stored in `NX01_MODEL.regions`. */
export const NX01_REGION = Object.freeze({
  SAUCER_TOP: 0,
  SAUCER_BOTTOM: 1,
  RIM: 2,
  BOOM: 3,
  NACELLE: 4,
  GRILLE: 5,
  BUSSARD: 6,
  DEFLECTOR: 7,
  IMPULSE: 8,
  PYLON: 9,
  MISC: 10,
  BRIDGE: 11,
});
export const NX01_REGION_NAMES = Object.freeze(Object.keys(NX01_REGION).map((k) => k.toLowerCase()));

// ---------------------------------------------------------------------------
// Forward projections: world metres -> atlas pixels [px, py]
// ---------------------------------------------------------------------------

/** Dorsal plan: bow up, starboard (-y) right. */
export function nx01DorsalPx(x, y) {
  const r = NX01_RECTS.dorsal;
  const s = r.w / (2 * NX01_SAUCER.half);
  return [r.x + r.w / 2 - y * s, r.y + r.h / 2 - (x - NX01_SAUCER.xc) * s];
}

/** Ventral plan as seen from below with the bow up: port (+y) right. */
export function nx01VentralPx(x, y) {
  const r = NX01_RECTS.ventral;
  const s = r.w / (2 * NX01_SAUCER.half);
  return [r.x + r.w / 2 + y * s, r.y + r.h / 2 - (x - NX01_SAUCER.xc) * s];
}

/** Pixels per metre of the saucer plan regions. */
export const NX01_PLAN_PX_PER_M = 768 / (2 * NX01_SAUCER.half);

/** Rim: `theta` = atan2(y, x - xc) (unwrapped by the caller), z in metres. */
export function nx01RimPx(theta, z) {
  const r = NX01_RECTS.rim;
  const u = (theta + Math.PI) / (2 * Math.PI);
  const v = (NX01_RIM_Z.hi - z) / (NX01_RIM_Z.hi - NX01_RIM_Z.lo);
  return [r.x + Math.min(1, Math.max(0, u)) * r.w, r.y + Math.min(1, Math.max(0, v)) * r.h];
}

/** Nacelle: along-length fraction from x, angle about the axis measured from the INBOARD direction (0..2pi). */
export function nx01NacelleAngle(y, z) {
  const out = Math.abs(y) - NX01_NACELLE_AXIS.y;
  return Math.atan2(z - NX01_NACELLE_AXIS.z, out); // (-pi, pi], seam on the inboard side
}

export function nx01NacellePx(side, x, angle) {
  const r = side > 0 ? NX01_RECTS.nacP : NX01_RECTS.nacS;
  const len = NX01_NACELLE_AXIS.xFront - NX01_NACELLE_AXIS.xAft;
  const u = (NX01_NACELLE_AXIS.xFront - x) / len;
  const v = (angle + Math.PI) / (2 * Math.PI);
  return [r.x + Math.min(1, Math.max(0, u)) * r.w, r.y + Math.min(1, Math.max(0, v)) * r.h];
}

/** Box projection into the misc column (plan: bow left, port up); `axis` = dominant normal axis 0 (x), 1 (y), 2 (z, sign picks top / bottom). */
export function nx01MiscPx(axis, x, y, z) {
  const s = NX01_MISC_PX_PER_M;
  if (axis === 2) {
    const r = NX01_RECTS.planM;
    return [r.x + (NX01_MISC_X_HALF - x) * s, r.y + (NX01_MISC_Y_HALF - y) * s];
  }
  if (axis === 1) {
    const r = NX01_RECTS.sideY;
    return [r.x + (NX01_MISC_X_HALF - x) * s, r.y + Math.min(r.h, (z - NX01_MISC_Z_LO) * s)];
  }
  const r = NX01_RECTS.sideX;
  return [r.x + (NX01_MISC_Y_HALF - y) * s, r.y + Math.min(r.h, (z - NX01_MISC_Z_LO) * s)];
}

/** Impulse bell projection; port (y > 0) fills the left half, starboard the right half. */
export function nx01ImpulsePx(y, z) {
  const P = NX01_IMPULSE_PROJ, r = NX01_RECTS.impulse, hw = r.w / 2;
  const half = y > 0 ? 0 : 1;
  const u = Math.min(1, Math.max(0, (P.yc + P.yHalf - Math.abs(y)) / (2 * P.yHalf)));
  const v = Math.min(1, Math.max(0, (z - P.zLo) / (P.zHi - P.zLo)));
  return [r.x + half * hw + u * hw, r.y + v * r.h];
}

export function nx01PxToUv(p) {
  return [p[0] / NX01_ATLAS_W, p[1] / NX01_ATLAS_H];
}
