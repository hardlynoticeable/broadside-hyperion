/**
 * Megastructure backdrop animation layer (Gotcha #87).
 *
 * Emissive overlays drawn in the sky-dome shaders on top of the composited painting: energy pulses along the
 * 8 spokes and around the two inner rings, blinking running lights on junctions and spike tips, and slow ship
 * traffic (ring-lane orbiters and junction-to-junction shuttles).
 *
 * Pure module (no three.js import, no DOM). All positions are normalized image coordinates of the painting
 * (x from the left, yDown from the top, both 0..1); lengths in "square-pixel uv" are fractions of the image
 * WIDTH (dy = dyDown * aspect). Never add pixel sizes: the texture may be any same-framing resolution.
 *
 * Geometry: the three rings are circles in one plane seen in perspective. MEGA_RING_HOMOGRAPHY maps the ring
 * plane (X, Y in outer-ring radii, spoke 0 = the top junction, angles increasing clockwise in the image) to
 * image (x, yDown). It was fitted (least squares, free per-spoke angles, common ring radii) to the control
 * points in MEGA_RING_CONTROL_POINTS measured on the painting.
 *
 * Timing: ship positions are computed on the CPU in double precision from the accumulated animation time.
 * Pulses and lights are periodic: every period divides MEGA_ANIM_TUNING.commonPeriodSec, and the GPU only
 * sees the time wrapped modulo that period (computed in double precision), so the wrap is invisible and the
 * shader never loses float precision, however long the session.
 */

/** Image height / width (must equal MEGA_IMAGE_ASPECT in cosmic-backdrop.js; a test pins it). */
export const MEGA_ANIM_IMAGE_ASPECT = 0.5625;

/** Every tuning value of the animation layer. */
export const MEGA_ANIM_TUNING = {
  /** All pulse / light periods divide this; the shader sees time modulo it. */
  commonPeriodSec: 240,
  /** Reference view used to express speeds and sizes in screen pixels. */
  refFovDeg: 62,
  refViewWidthPx: 1280,
  /** Overall emission gains: HDR (PostFx on, added in linear HDR) and display (PostFx off, added then clamped). */
  hdrGain: 1.0,
  ldrGain: 1.0,
  pulses: {
    color: [0.35, 0.78, 1.0],
    /** Peak head brightness (HDR linear / display). */
    intensityHdr: 0.30,
    intensityLdr: 0.30,
    /** Gaussian half-width across the path, head sharpness and exponential tail length (ring-plane units). */
    widthPlane: 0.0065,
    ringWidthPlane: 0.010,
    headPlane: 0.010,
    tailPlane: 0.06,
    /** Spoke pulses: start at the outer junction, drain into the tower base. */
    spokeStartRadius: 1.0,
    spokeEndRadius: 0.37,
    spokeTravelSec: 4.0,
    /** One pulse per spoke per period (seconds, each divides commonPeriodSec); phases are fractions of the period. */
    spokePeriodsSec: [16, 10, 24, 12, 20, 8, 30, 15],
    spokePhases: [0.13, 0.71, 0.42, 0.05, 0.88, 0.37, 0.62, 0.24],
    /** Ring pulses: fade in, travel travelSec at angular speed omega (rad/s, sign = direction), fade out. */
    ringPulses: [
      { ring: 'middle', periodSec: 12, phase: 0.30, travelSec: 7, omega: 0.42, startAngle: 0.4, stepTurns: 7 },
      { ring: 'middle', periodSec: 20, phase: 0.75, travelSec: 9, omega: -0.36, startAngle: 3.6, stepTurns: 5 },
      { ring: 'inner', periodSec: 15, phase: 0.55, travelSec: 6, omega: -0.55, startAngle: 2.2, stepTurns: 3 },
      { ring: 'inner', periodSec: 24, phase: 0.10, travelSec: 8, omega: 0.48, startAngle: 5.0, stepTurns: 1 },
    ],
    /** Fade in / out time of a ring pulse inside its travel window. */
    ringFadeSec: 1.4,
  },
  lights: {
    /** Gaussian radius of the light core and of its halo (square-pixel uv; ~1.2 px and ~4 px at the reference view). */
    coreUv: 0.00034,
    haloUv: 0.0011,
    haloGain: 0.16,
    flashSec: 0.15,
    doubleGapSec: 0.32,
    intensityHdr: 2.4,
    intensityLdr: 0.95,
    colors: {
      white: [1.0, 0.97, 0.92],
      red: [1.0, 0.16, 0.10],
      amber: [1.0, 0.60, 0.16],
    },
  },
  traffic: {
    /** Nominal on-screen speed at the reference view, and per-ship variation. */
    speedPxPerSec: 0.75,
    speedFactorRange: [0.6, 1.4],
    /** Ring-lane orbiters: radius (outer-ring units), direction (+1 clockwise in the image), start angle, size. */
    orbiters: [
      { radius: 0.80, dir: 1, angle: 0.3, size: 1.0 },
      { radius: 0.83, dir: -1, angle: 1.9, size: 0.85 },
      { radius: 0.86, dir: 1, angle: 3.4, size: 1.1 },
      { radius: 0.78, dir: -1, angle: 4.6, size: 0.9 },
      { radius: 0.82, dir: 1, angle: 5.7, size: 0.8 },
      { radius: 0.52, dir: -1, angle: 2.6, size: 0.8 },
      { radius: 0.54, dir: 1, angle: 1.2, size: 0.75 },
      { radius: 0.53, dir: 1, angle: 3.9, size: 0.85 },
      { radius: 1.15, dir: -1, angle: 2.0, size: 1.15 },
      { radius: 1.17, dir: 1, angle: 4.1, size: 1.0 },
      { radius: 1.14, dir: 1, angle: 0.9, size: 1.05 },
    ],
    /**
     * Ships fade out between these structure-mask ellipse radii (the outer lanes graze the mask feather at the
     * far left / right ends; the shader also weights every overlay by the mask).
     */
    maskFade: [1.04, 1.1],
    shuttleCount: 4,
    /** Shuttle undock / dock fade, and the hashed wait at a junction between trips. */
    fadeSec: 4.0,
    waitSecRange: [20, 110],
    /** Ship glint length / width at size 1 and a perspective factor of 1 (square-pixel uv). */
    lengthUv: 0.0058,
    widthUv: 0.0012,
    /** Height above the deck (ring-plane units, drawn as an upward image offset). */
    deckLiftPlane: 0.018,
    hullColor: [0.78, 0.82, 0.88],
    engineColor: [0.62, 0.82, 1.0],
    hullIntensityHdr: 0.42,
    hullIntensityLdr: 0.50,
    engineIntensityHdr: 0.9,
    engineIntensityLdr: 0.55,
    /** Engine point radius as a fraction of the ship length. */
    engineRadiusFrac: 0.06,
  },
  occlusion: {
    /** Feather of the tower-rim ellipse (normalized ellipse radius) and of the tower footprint disc (plane units). */
    ellipseFeather: 0.12,
    towerRadius: 0.36,
    towerFeather: 0.04,
  },
};

/** Ring-plane -> image (x, yDown) homography, row major (fitted to MEGA_RING_CONTROL_POINTS). */
export const MEGA_RING_HOMOGRAPHY = [
  [0.26119273, 0.27793429, 0.50007694],
  [-0.18557331, -0.00246063, 0.45348679],
  [0.20778998, -0.10028546, 1.0],
];
/** Ring centreline radii in outer-ring units. */
export const MEGA_RING_RADII = { outer: 1.0, middle: 0.6351, inner: 0.4165 };
/** Plane angles of the 8 spokes (radians; 0 = top junction, increasing clockwise in the image). */
export const MEGA_SPOKE_ANGLES = [0.0, 0.74875, 1.5617, 2.34584, 3.06893, 3.79999, 4.68741, 5.44659];
/**
 * Measured control points (normalized image x, yDown): the 8 outer spoke junctions in spoke order, and
 * points on the outer / middle / inner ring deck centrelines.
 */
export const MEGA_RING_CONTROL_POINTS = {
  junctions: [[0.63088, 0.21569], [0.80882, 0.30327], [0.87132, 0.50327], [0.65809, 0.73856],
    [0.33088, 0.81046], [0.13603, 0.6732], [0.19706, 0.42092], [0.38603, 0.2719]],
  outer: [[0.69118, 0.22222], [0.76471, 0.26013], [0.86765, 0.39216], [0.87353, 0.44444],
    [0.29412, 0.33333], [0.22059, 0.39216]],
  middle: [[0.7375, 0.43137], [0.71912, 0.37908], [0.64706, 0.30458], [0.26618, 0.52288], [0.46176, 0.65359]],
  inner: [[0.64853, 0.44967], [0.34853, 0.49542], [0.4875, 0.58824]],
};
/**
 * Central tower rim (the tall cylinder around the core): rotated ellipse, centre in normalized (x, yDown),
 * semi-axes as fractions of the image width, angle in the square-pixel frame (y down). Anything on the far
 * side of the lanes that projects inside it is behind the tower.
 */
export const MEGA_TOWER_ELLIPSE = { cx: 0.49338, cy: 0.37778, a: 0.12941, b: 0.05368, angleDeg: -5 };
/** Measured spike / antenna tips (normalized x, yDown) with their running-light colours. */
export const MEGA_SPIKE_TIPS = [
  { x: 0.65846, y: 0.17059, color: 'red' },
  { x: 0.64191, y: 0.17778, color: 'white' },
  { x: 0.86765, y: 0.2651, color: 'white' },
  { x: 0.88404, y: 0.27686, color: 'red' },
  { x: 0.94537, y: 0.53098, color: 'red' },
  { x: 0.92684, y: 0.55281, color: 'white' },
  { x: 0.7, y: 0.8, color: 'amber' },
  { x: 0.69706, y: 0.81699, color: 'white' },
  { x: 0.28015, y: 0.88497, color: 'red' },
  { x: 0.09706, y: 0.68105, color: 'white' },
  { x: 0.07794, y: 0.71895, color: 'red' },
  { x: 0.13934, y: 0.42745, color: 'amber' },
  { x: 0.15478, y: 0.44641, color: 'white' },
  { x: 0.36647, y: 0.23817, color: 'red' },
];
/** Light periods (seconds; each divides commonPeriodSec). */
export const MEGA_LIGHT_PERIODS = [1.5, 2.0, 2.4, 2.5, 3.0, 3.2, 4.0];
export const MEGA_MAX_SHIPS = 16;

// ----------------------------------------------------------------------------------------------------------
// Geometry helpers
// ----------------------------------------------------------------------------------------------------------

function invert3x3(m) {
  const [a, b, c] = m[0];
  const [d, e, f] = m[1];
  const [g, h, i] = m[2];
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [
    [A / det, -(b * i - c * h) / det, (b * f - c * e) / det],
    [B / det, (a * i - c * g) / det, -(a * f - c * d) / det],
    [C / det, -(a * h - b * g) / det, (a * e - b * d) / det],
  ];
}

/** Image (x, yDown) -> ring plane homography (inverse of MEGA_RING_HOMOGRAPHY). */
export const MEGA_RING_HOMOGRAPHY_INV = invert3x3(MEGA_RING_HOMOGRAPHY);

/** Ring plane (X, Y) -> image {x, yDown}. */
export function megaPlaneToImage(X, Y, out = {}) {
  const h = MEGA_RING_HOMOGRAPHY;
  const w = h[2][0] * X + h[2][1] * Y + h[2][2];
  out.x = (h[0][0] * X + h[0][1] * Y + h[0][2]) / w;
  out.y = (h[1][0] * X + h[1][1] * Y + h[1][2]) / w;
  return out;
}

/** Image (x, yDown) -> ring plane {X, Y, w}; w <= 0 means the point is beyond the plane's horizon. */
export function megaImageToPlane(x, yDown, out = {}) {
  const h = MEGA_RING_HOMOGRAPHY_INV;
  const w = h[2][0] * x + h[2][1] * yDown + h[2][2];
  out.w = w;
  out.X = (h[0][0] * x + h[0][1] * yDown + h[0][2]) / w;
  out.Y = (h[1][0] * x + h[1][1] * yDown + h[1][2]) / w;
  return out;
}

/** Image point of a plane polar position. */
export function megaPolarToImage(r, angle, out = {}) {
  return megaPlaneToImage(r * Math.cos(angle), r * Math.sin(angle), out);
}

/** Local image scale (square-pixel uv per ring-plane unit, geometric mean of both axes) at a plane point. */
const _scaleP0 = {};
const _scalePx = {};
const _scalePy = {};
export function megaPlaneScale(X, Y) {
  const e = 1e-4;
  const p0 = megaPlaneToImage(X, Y, _scaleP0);
  const px = megaPlaneToImage(X + e, Y, _scalePx);
  const py = megaPlaneToImage(X, Y + e, _scalePy);
  const ax = px.x - p0.x;
  const ay = (px.y - p0.y) * MEGA_ANIM_IMAGE_ASPECT;
  const bx = py.x - p0.x;
  const by = (py.y - p0.y) * MEGA_ANIM_IMAGE_ASPECT;
  return Math.sqrt(Math.abs(ax * by - ay * bx)) / e;
}

function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Normalized radius of an image point in the tower-rim ellipse (<= 1 inside). */
export function megaTowerEllipseRadius(x, yDown) {
  const e = MEGA_TOWER_ELLIPSE;
  const a = (e.angleDeg * Math.PI) / 180;
  const dx = x - e.cx;
  const dy = (yDown - e.cy) * MEGA_ANIM_IMAGE_ASPECT;
  const q1 = dx * Math.cos(a) + dy * Math.sin(a);
  const q2 = -dx * Math.sin(a) + dy * Math.cos(a);
  return Math.hypot(q1 / e.a, q2 / e.b);
}

const _occPlane = {};
/**
 * Tower / core occlusion of an image point (1 = hidden behind the tower or inside its footprint, 0 = visible).
 * JS replica of GLSL megaAnimOcclusion.
 */
export function megaOcclusion(x, yDown) {
  const o = MEGA_ANIM_TUNING.occlusion;
  const ell = 1 - smoothstep(1, 1 + o.ellipseFeather, megaTowerEllipseRadius(x, yDown));
  const p = megaImageToPlane(x, yDown, _occPlane);
  const disc = p.w > 0 ? 1 - smoothstep(o.towerRadius, o.towerRadius + o.towerFeather, Math.hypot(p.X, p.Y)) : 0;
  return Math.max(ell, disc);
}

/** Converts an on-screen speed at the reference view (px/s) into square-pixel uv per second. */
export function megaPxPerSecToUv(pxPerSec, spanX) {
  const t = MEGA_ANIM_TUNING;
  const pxPerRad = (t.refViewWidthPx / 2) / Math.tan(((t.refFovDeg / 2) * Math.PI) / 180);
  return pxPerSec / (pxPerRad * spanX);
}

/** Small deterministic hash -> [0, 1). */
export function megaHash01(a, b = 0, c = 0) {
  let h = (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul((b | 0) + 0x7f4a7c15, 0x85ebca6b)
    ^ Math.imul((c | 0) + 0x165667b1, 0xc2b2ae35)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Lifted (above-deck) image position of a plane point, in normalized (x, yDown). */
function liftedImage(X, Y, out) {
  megaPlaneToImage(X, Y, out);
  const lift = MEGA_ANIM_TUNING.traffic.deckLiftPlane * megaPlaneScale(X, Y);
  out.y -= lift / MEGA_ANIM_IMAGE_ASPECT;
  return out;
}

/** Shuttle network nodes: spoke junctions on the three rings. */
const RING_LIST = [MEGA_RING_RADII.outer, MEGA_RING_RADII.middle, MEGA_RING_RADII.inner];
function nodeId(spoke, ring) {
  return ring * 8 + spoke;
}
function nodePlane(id) {
  const ring = Math.floor(id / 8);
  const spoke = id % 8;
  const r = RING_LIST[ring];
  const a = MEGA_SPOKE_ANGLES[spoke];
  return { X: r * Math.cos(a), Y: r * Math.sin(a), ring, spoke };
}
/** Neighbours: along the spoke to the adjacent ring, or a chord to the adjacent spoke on the outer / middle ring. */
export function megaShuttleNeighbors(id) {
  const ring = Math.floor(id / 8);
  const spoke = id % 8;
  const out = [];
  if (ring > 0) out.push(nodeId(spoke, ring - 1));
  if (ring < 2) out.push(nodeId(spoke, ring + 1));
  if (ring < 2) {
    out.push(nodeId((spoke + 1) % 8, ring));
    out.push(nodeId((spoke + 7) % 8, ring));
  }
  return out;
}

/** Perimeter (square-pixel uv) of a ring-plane circle of radius r. */
function lanePerimeterUv(r) {
  const n = 720;
  let sum = 0;
  const a = {};
  const b = {};
  megaPolarToImage(r, 0, a);
  for (let i = 1; i <= n; i++) {
    megaPolarToImage(r, (i / n) * Math.PI * 2, b);
    sum += Math.hypot(b.x - a.x, (b.y - a.y) * MEGA_ANIM_IMAGE_ASPECT);
    a.x = b.x;
    a.y = b.y;
  }
  return sum;
}

/** Mean local plane scale, used to normalize the perspective size factor of ships. */
const REFERENCE_PLANE_SCALE = megaPlaneScale(0.8, 0) * 0.5 + megaPlaneScale(-0.8, 0) * 0.5;

/**
 * CPU ship traffic (double precision). update(t) fills `ships` (one record per ship) for the absolute
 * animation time t (seconds); positions are a pure function of t, so the result never depends on the frame
 * rate, and shuttles iterate their deterministic trip schedule from a cached cursor.
 */
export class MegaTraffic {
  /**
   * @param {{ spanX: number, maskRadius?: (u: number, v: number) => number }} opts spanX = image width in
   *   radians of sky (MEGA_SPAN_X); maskRadius = structure-mask ellipse radius of a texture uv
   *   (megaEllipseRadius), used to fade ships out before they leave the structure
   */
  constructor({ spanX, maskRadius = null }) {
    const tr = MEGA_ANIM_TUNING.traffic;
    this.maskRadius = typeof maskRadius === 'function' ? maskRadius : null;
    this.nominalSpeedUv = megaPxPerSecToUv(tr.speedPxPerSec, spanX);
    const [fMin, fMax] = tr.speedFactorRange;
    this.orbiters = tr.orbiters.map((o, i) => {
      const factor = fMin + (fMax - fMin) * megaHash01(i, 11);
      const speedUv = this.nominalSpeedUv * factor;
      return {
        ...o,
        speedUv,
        omega: (speedUv * Math.PI * 2) / lanePerimeterUv(o.radius),
      };
    });
    this.shuttles = [];
    for (let i = 0; i < tr.shuttleCount; i++) {
      const factor = fMin + (fMax - fMin) * megaHash01(i, 23);
      this.shuttles.push({
        index: i,
        speedUv: this.nominalSpeedUv * factor,
        size: 0.75 + 0.3 * megaHash01(i, 29),
        cursor: null,
      });
    }
    const count = this.orbiters.length + this.shuttles.length;
    if (count > MEGA_MAX_SHIPS) throw new Error('too many megastructure ships');
    this.ships = [];
    for (let i = 0; i < count; i++) {
      this.ships.push({ x: 0, y: 0, hx: 1, hy: 0, alpha: 0, length: 0, width: 0, speedUv: 0, kind: '' });
    }
    this._a = {};
    this._b = {};
  }

  /** First trip of shuttle i (starts before t = 0 so shuttles are spread over their schedules). */
  _firstTrip(s) {
    const start = -megaHash01(s.index, 31) * 400;
    const node = Math.floor(megaHash01(s.index, 37) * 16); // outer or middle ring junction
    return this._planTrip(s, 0, node, start);
  }

  _planTrip(s, k, node, start) {
    const tr = MEGA_ANIM_TUNING.traffic;
    const [wMin, wMax] = tr.waitSecRange;
    const wait = wMin + (wMax - wMin) * megaHash01(s.index, k, 41);
    const nb = megaShuttleNeighbors(node);
    const next = nb[Math.min(nb.length - 1, Math.floor(megaHash01(s.index, k, 43) * nb.length))];
    const a = nodePlane(node);
    const b = nodePlane(next);
    const pa = liftedImage(a.X, a.Y, {});
    const pb = liftedImage(b.X, b.Y, {});
    const len = Math.hypot(pb.x - pa.x, (pb.y - pa.y) * MEGA_ANIM_IMAGE_ASPECT);
    const dur = Math.max(2 * tr.fadeSec + 1, len / s.speedUv);
    return { k, node, next, start, wait, dur, a, b };
  }

  _tripAt(s, t) {
    if (!s.cursor || t < s.cursor.start) s.cursor = this._firstTrip(s);
    let c = s.cursor;
    let guard = 0;
    while (t >= c.start + c.wait + c.dur && guard < 100000) {
      c = this._planTrip(s, c.k + 1, c.next, c.start + c.wait + c.dur);
      guard++;
    }
    s.cursor = c;
    return c;
  }

  /**
   * @param {number} t absolute animation time (seconds, double precision)
   * @returns {object[]} ships
   */
  update(t) {
    const tr = MEGA_ANIM_TUNING.traffic;
    const tt = Number.isFinite(t) ? t : 0;
    const a = this._a;
    const b = this._b;
    let n = 0;
    for (let i = 0; i < this.orbiters.length; i++) {
      const o = this.orbiters[i];
      let ang = (o.angle + o.dir * o.omega * tt) % (Math.PI * 2);
      if (ang < 0) ang += Math.PI * 2;
      const X = o.radius * Math.cos(ang);
      const Y = o.radius * Math.sin(ang);
      const e = 1e-3 * o.dir;
      liftedImage(X, Y, a);
      liftedImage(o.radius * Math.cos(ang + e), o.radius * Math.sin(ang + e), b);
      this._write(this.ships[n++], a, b, 1, o.size, X, Y, o.speedUv, 'orbiter');
    }
    for (let i = 0; i < this.shuttles.length; i++) {
      const s = this.shuttles[i];
      const c = this._tripAt(s, tt);
      const tau = tt - c.start;
      const dx = c.b.X - c.a.X;
      const dy = c.b.Y - c.a.Y;
      let u = 0;
      let alpha = 0;
      if (tau > c.wait) {
        const tf = tau - c.wait;
        u = Math.min(1, tf / c.dur);
        alpha = Math.min(smoothstep(0, tr.fadeSec, tf), smoothstep(0, tr.fadeSec, c.dur - tf));
      }
      const X = c.a.X + dx * u;
      const Y = c.a.Y + dy * u;
      liftedImage(X, Y, a);
      liftedImage(X + dx * 1e-3, Y + dy * 1e-3, b);
      this._write(this.ships[n++], a, b, alpha, s.size, X, Y, s.speedUv, 'shuttle');
    }
    return this.ships;
  }

  _write(ship, a, b, alpha, size, X, Y, speedUv, kind) {
    const tr = MEGA_ANIM_TUNING.traffic;
    const hx = b.x - a.x;
    const hy = -(b.y - a.y) * MEGA_ANIM_IMAGE_ASPECT; // square-pixel, +v (up)
    const hl = Math.hypot(hx, hy);
    if (hl > 1e-12) {
      ship.hx = hx / hl;
      ship.hy = hy / hl;
    }
    const persp = Math.max(0.6, Math.min(1.3, megaPlaneScale(X, Y) / REFERENCE_PLANE_SCALE));
    ship.x = a.x;
    ship.y = a.y;
    let vis = 1 - megaOcclusion(a.x, a.y);
    if (this.maskRadius) vis *= 1 - smoothstep(tr.maskFade[0], tr.maskFade[1], this.maskRadius(a.x, 1 - a.y));
    ship.alpha = alpha * vis;
    ship.length = tr.lengthUv * size * persp;
    ship.width = tr.widthUv * size * persp;
    ship.speedUv = speedUv;
    ship.kind = kind;
  }
}

/** Colour index used by the light uniform packing (integer part of .w). */
export const MEGA_LIGHT_COLOR_INDEX = { white: 0, red: 1, amber: 2 };

/**
 * Light uniform packing: (u, v, period (negative = double blink), colourIndex + phase) where phase is in [0, 1).
 * @returns {number[][]}
 */
export function packMegaLights(lights = buildMegaLights()) {
  return lights.map((l) => [
    l.x,
    1 - l.y,
    l.double ? -l.period : l.period,
    MEGA_LIGHT_COLOR_INDEX[l.color] + Math.min(0.999, l.phase),
  ]);
}

/** Running lights: spike tips plus every visible outer and middle spoke junction. */
export function buildMegaLights() {
  const lights = [];
  const periods = MEGA_LIGHT_PERIODS;
  const add = (x, y, color, i) => {
    // Lights anywhere near the tower are dropped (they would sit on hidden structure).
    if (megaOcclusion(x, y) > 0.02) return;
    lights.push({
      x,
      y,
      color,
      period: periods[Math.floor(megaHash01(i, 53) * periods.length)],
      phase: megaHash01(i, 59),
      double: megaHash01(i, 61) < 0.35,
    });
  };
  let i = 0;
  for (const tip of MEGA_SPIKE_TIPS) add(tip.x, tip.y, tip.color, i++);
  for (let ring = 0; ring < 2; ring++) {
    const r = ring === 0 ? MEGA_RING_RADII.outer : MEGA_RING_RADII.middle;
    for (let k = 0; k < 8; k++) {
      const p = megaPolarToImage(r, MEGA_SPOKE_ANGLES[k], {});
      const lift = 0.012 * megaPlaneScale(r * Math.cos(MEGA_SPOKE_ANGLES[k]), r * Math.sin(MEGA_SPOKE_ANGLES[k]));
      add(p.x, p.y - lift / MEGA_ANIM_IMAGE_ASPECT, (k + ring) % 5 === 2 ? 'amber' : 'white', i++);
    }
  }
  return lights;
}

/** Spoke pulse schedule (one entry per spoke). */
export function buildMegaSpokePulses() {
  const p = MEGA_ANIM_TUNING.pulses;
  return MEGA_SPOKE_ANGLES.map((angle, k) => ({ angle, period: p.spokePeriodsSec[k], phase: p.spokePhases[k] }));
}

/**
 * Ring pulse schedule. Each cycle starts stepAngle further round; stepAngle = 2 pi * stepTurns / cycles so the
 * start angle is periodic over the common period too.
 */
export function buildMegaRingPulses() {
  const t = MEGA_ANIM_TUNING;
  return t.pulses.ringPulses.map((rp) => {
    const cycles = t.commonPeriodSec / rp.periodSec;
    return {
      radius: MEGA_RING_RADII[rp.ring],
      period: rp.periodSec,
      phase: rp.phase,
      travel: rp.travelSec,
      omega: rp.omega,
      startAngle: rp.startAngle,
      stepAngle: (Math.PI * 2 * rp.stepTurns) / cycles,
    };
  });
}

/** Animation time wrapped into [0, commonPeriodSec), in double precision. */
export function megaWrapTime(t) {
  const P = MEGA_ANIM_TUNING.commonPeriodSec;
  if (!Number.isFinite(t)) return 0;
  const w = t - Math.floor(t / P) * P;
  return w >= P || w < 0 ? 0 : w;
}

// ----------------------------------------------------------------------------------------------------------
// GLSL (GLSL ES 1.00). Needs a `glslF` float formatter so every literal is decimaled.
// ----------------------------------------------------------------------------------------------------------

/**
 * Builds the overlay GLSL shared by both sky-dome materials. Defines `vec3 megaAnimEmission(vec2 uv, float hdr)`.
 * @param {(x: number) => string} f float literal formatter
 */
export function buildMegaAnimGlsl(f) {
  const t = MEGA_ANIM_TUNING;
  const p = t.pulses;
  const l = t.lights;
  const tr = t.traffic;
  const o = t.occlusion;
  const e = MEGA_TOWER_ELLIPSE;
  const lightCount = buildMegaLights().length;
  const ringCount = p.ringPulses.length;
  const shipCount = MEGA_MAX_SHIPS;
  const ea = (e.angleDeg * Math.PI) / 180;
  const v3 = (c) => `vec3(${f(c[0])}, ${f(c[1])}, ${f(c[2])})`;
  const spokeSpeed = (p.spokeStartRadius - p.spokeEndRadius) / p.spokeTravelSec;
  const spokeActive = p.spokeTravelSec + (5 * p.tailPlane) / spokeSpeed;
  return `
uniform float uMegaAnimOn;
uniform float uMegaAnimT;
uniform mat3 uMegaHinv;
uniform vec4 uMegaSpoke[8];
uniform vec4 uMegaRingPulseA[${ringCount}];
uniform vec4 uMegaRingPulseB[${ringCount}];
uniform vec4 uMegaLight[${lightCount}];
uniform vec4 uMegaShipA[${shipCount}];
uniform vec4 uMegaShipB[${shipCount}];
float megaAnimOcclusion(vec2 img, float planeR) {
  float dx = img.x - ${f(e.cx)};
  float dy = (img.y - ${f(e.cy)}) * ${f(MEGA_ANIM_IMAGE_ASPECT)};
  float q1 = (dx * ${f(Math.cos(ea))} + dy * ${f(Math.sin(ea))}) / ${f(e.a)};
  float q2 = (dy * ${f(Math.cos(ea))} - dx * ${f(Math.sin(ea))}) / ${f(e.b)};
  float ell = 1.0 - smoothstep(1.0, ${f(1 + o.ellipseFeather)}, length(vec2(q1, q2)));
  float disc = 1.0 - smoothstep(${f(o.towerRadius)}, ${f(o.towerRadius + o.towerFeather)}, planeR);
  return max(ell, disc);
}
float megaFlash(float x) {
  float s = clamp(x / ${f(l.flashSec)}, 0.0, 1.0);
  float b = 4.0 * s * (1.0 - s);
  return b * b;
}
vec3 megaAnimEmission(vec2 uv, float hdr) {
  vec2 img = vec2(uv.x, 1.0 - uv.y);
  vec3 hp = uMegaHinv * vec3(img, 1.0);
  float T = uMegaAnimT;
  vec3 col = vec3(0.0);
  float pulse = 0.0;
  float planeR = 10.0;
  if (hp.z > 1e-4) {
    vec2 P = hp.xy / hp.z;
    planeR = length(P);
    // Spoke pulses: inward from the outer junction to the tower base.
    if (planeR > ${f(p.spokeEndRadius - 0.05)} && planeR < ${f(p.spokeStartRadius + 0.06)}) {
      for (int i = 0; i < 8; i++) {
        vec4 s = uMegaSpoke[i];
        float along = dot(P, s.xy);
        if (along <= 0.0) continue;
        float lat = abs(P.x * s.y - P.y * s.x);
        if (lat > ${f(4 * p.widthPlane)}) continue;
        float tau = mod(T + s.w * s.z, s.z);
        if (tau > ${f(spokeActive)}) continue;
        float rh = ${f(p.spokeStartRadius)} - ${f(spokeSpeed)} * tau;
        float d = along - rh;
        float a = d >= 0.0 ? exp(-d / ${f(p.tailPlane)}) : exp(-(d * d) / ${f(p.headPlane * p.headPlane)});
        a *= smoothstep(${f(p.spokeEndRadius)}, ${f(p.spokeEndRadius + 0.1)}, along);
        a *= 1.0 - smoothstep(${f(p.spokeStartRadius - 0.03)}, ${f(p.spokeStartRadius + 0.03)}, along);
        pulse += a * exp(-(lat * lat) / ${f(p.widthPlane * p.widthPlane)});
      }
    }
    // Ring pulses around the middle and inner rings.
    float ang = atan(P.y, P.x);
    for (int i = 0; i < ${ringCount}; i++) {
      vec4 A = uMegaRingPulseA[i];
      float lat = abs(planeR - A.x);
      if (lat > ${f(4 * p.ringWidthPlane)}) continue;
      vec4 B = uMegaRingPulseB[i];
      float cyc = T / A.y + A.z;
      float k = floor(cyc);
      float tau = (cyc - k) * A.y;
      if (tau > B.x) continue;
      float env = smoothstep(0.0, ${f(p.ringFadeSec)}, tau) * (1.0 - smoothstep(B.x - ${f(p.ringFadeSec)}, B.x, tau));
      float head = B.z + k * B.w + A.w * tau;
      float dirS = A.w >= 0.0 ? 1.0 : -1.0;
      float dAng = mod(dirS * (head - ang) + ${f(Math.PI)}, ${f(2 * Math.PI)}) - ${f(Math.PI)};
      float d = dAng * A.x;
      float a = d >= 0.0 ? exp(-d / ${f(p.tailPlane)}) : exp(-(d * d) / ${f(p.headPlane * p.headPlane)});
      pulse += env * a * exp(-(lat * lat) / ${f(p.ringWidthPlane * p.ringWidthPlane)});
    }
  }
  if (pulse > 0.0) {
    float vis = 1.0 - megaAnimOcclusion(img, planeR);
    col += ${v3(p.color)} * pulse * vis * mix(${f(p.intensityLdr)}, ${f(p.intensityHdr)}, hdr);
  }
  // Running lights.
  float lightGain = mix(${f(l.intensityLdr)}, ${f(l.intensityHdr)}, hdr);
  for (int i = 0; i < ${lightCount}; i++) {
    vec4 A = uMegaLight[i];
    vec2 q = vec2(uv.x - A.x, (uv.y - A.y) * ${f(MEGA_ANIM_IMAGE_ASPECT)});
    float d2 = dot(q, q);
    if (d2 > ${f(9 * l.haloUv * l.haloUv)}) continue;
    float per = abs(A.z);
    float ci = floor(A.w);
    float tau = mod(T + (A.w - ci) * per, per);
    float fl = megaFlash(tau);
    if (A.z < 0.0) fl = max(fl, megaFlash(tau - ${f(l.doubleGapSec)}));
    if (fl <= 0.0) continue;
    vec3 lc = ci < 0.5 ? ${v3(l.colors.white)} : (ci < 1.5 ? ${v3(l.colors.red)} : ${v3(l.colors.amber)});
    float shape = exp(-d2 / ${f(l.coreUv * l.coreUv)}) + ${f(l.haloGain)} * exp(-d2 / ${f(l.haloUv * l.haloUv)});
    col += lc * (fl * shape * lightGain);
  }
  // Ship traffic (positions from the CPU).
  float hullGain = mix(${f(tr.hullIntensityLdr)}, ${f(tr.hullIntensityHdr)}, hdr);
  float engGain = mix(${f(tr.engineIntensityLdr)}, ${f(tr.engineIntensityHdr)}, hdr);
  for (int i = 0; i < ${shipCount}; i++) {
    vec4 B = uMegaShipB[i];
    if (B.x < 0.003) continue;
    vec4 A = uMegaShipA[i];
    vec2 q = vec2(uv.x - A.x, (uv.y - A.y) * ${f(MEGA_ANIM_IMAGE_ASPECT)});
    if (dot(q, q) > B.y * B.y) continue;
    float al = dot(q, A.zw);
    float ac = A.z * q.y - A.w * q.x;
    float hl = 0.5 * B.y;
    float hw = 0.5 * B.z;
    float ax = clamp(al / hl, -1.0, 1.0);
    float taper = 1.0 - 0.4 * max(ax, 0.0);
    float rr = length(vec2(al / hl, ac / (hw * taper)));
    float body = 1.0 - smoothstep(0.55, 1.0, rr);
    float shade = (0.72 + 0.28 * ax) * (0.82 + 0.18 * sin(ax * 9.0)) * (1.0 - 0.3 * smoothstep(0.2, 0.9, abs(ac) / hw));
    float er = B.y * ${f(tr.engineRadiusFrac)};
    vec2 eq = vec2(al + hl * 0.92, ac);
    float eng = exp(-dot(eq, eq) / (er * er));
    col += B.x * (${v3(tr.hullColor)} * (body * shade * hullGain) + ${v3(tr.engineColor)} * (eng * engGain));
  }
  return col * mix(${f(t.ldrGain)}, ${f(t.hdrGain)}, hdr);
}
`;
}
