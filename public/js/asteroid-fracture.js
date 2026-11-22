/**
 * Shared, pure (no imports, no DOM, no three) asteroid shape + fracture math.
 * Used by the browser renderer (/js/asteroid-fracture.js) and the Node server.
 *
 * Coordinate frames: "three-local" = the unrotated asteroid mesh frame in Three.js
 * axes. Physics (x, y, z) maps to Three (x, -y, z).
 */

/** Fast 32-bit FNV-1a string hash (identical to renderer.js). */
export function hashStr(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  }
  return h >>> 0;
}

/** Mulberry32 deterministic PRNG (identical to renderer.js). */
export function createPrng(seed) {
  let s = seed >>> 0;
  return function() {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Tumble rates in rad/s (three-local Euler XYZ). */
export const ASTEROID_SPIN = { x: 0.2, y: 0.15, z: 0.1 };

const TWO_PI = Math.PI * 2;

/**
 * Normalizes a shape seed: a number is used as-is (>>> 0); a string is hashed
 * with hashStr. The renderer today passes hashStr(String(id)) (a number).
 */
function seedToUint(shapeSeed) {
  return typeof shapeSeed === 'string' ? hashStr(shapeSeed) : (Number(shapeSeed) >>> 0);
}

/**
 * Mirrors renderer.js syncAsteroids3D L3325-3377: derives craters, fissures,
 * p1..p3 and freq from the PRNG in the same order.
 * @param {number|string} shapeSeed number (used directly) or string (hashStr'd)
 * @returns {{seed:number, skinVariant:number, craters:Array, fissures:Array,
 *   p1:number, p2:number, p3:number, freq:number, rng:()=>number}}
 *   `rng` is the live PRNG positioned right after `freq` so callers can keep
 *   consuming it (boulder outcrops, studs) exactly as the inline renderer does.
 */
export function buildAsteroidShape(shapeSeed) {
  const seed = seedToUint(shapeSeed);
  const aRng = createPrng(seed);
  const skinVariant = Math.abs(seed) % 4;

  const numCraters = 4 + Math.floor(aRng() * 4);
  const craters = [];
  for (let c = 0; c < numCraters; c++) {
    const theta = aRng() * Math.PI * 2;
    const phi = Math.acos(2 * aRng() - 1);
    craters.push({
      x: Math.sin(phi) * Math.cos(theta),
      y: Math.sin(phi) * Math.sin(theta),
      z: Math.cos(phi),
      depth: 0.11 + aRng() * 0.08,
      radius: 0.24 + aRng() * 0.28,
    });
  }

  const numFissures = 2 + Math.floor(aRng() * 2);
  const fissures = [];
  for (let f = 0; f < numFissures; f++) {
    const fTheta = aRng() * Math.PI * 2;
    const fPhi = Math.acos(2 * aRng() - 1);
    const fnx = Math.sin(fPhi) * Math.cos(fTheta);
    const fny = Math.sin(fPhi) * Math.sin(fTheta);
    const fnz = Math.cos(fPhi);
    const ax = Math.abs(fnx) < 0.8 ? 1 : 0;
    const ay = Math.abs(fnx) < 0.8 ? 0 : 1;
    const tLen = Math.hypot(fny * 0 - fnz * ay, fnz * ax - fnx * 0, fnx * ay - fny * ax) || 1;
    const ftx = (-fnz * ay) / tLen;
    const fty = (fnz * ax) / tLen;
    const ftz = (fnx * ay - fny * ax) / tLen;
    fissures.push({
      nx: fnx,
      ny: fny,
      nz: fnz,
      tx: ftx,
      ty: fty,
      tz: ftz,
      halfWidth: 0.085,
      depth: 0.11 + aRng() * 0.06,
      warpFreq: 6.0 + aRng() * 4.0,
      phase: aRng() * Math.PI * 2,
    });
  }

  const p1 = aRng() * Math.PI * 2;
  const p2 = aRng() * Math.PI * 2;
  const p3 = aRng() * Math.PI * 2;
  const freq = 2.0 + aRng() * 1.5;

  return { seed, skinVariant, craters, fissures, p1, p2, p3, freq, rng: aRng };
}

/**
 * Radial displacement scale for a unit direction (nx, ny, nz); mirrors
 * renderer.js L3391-3421. Clamped to [0.72, 1.18].
 */
export function asteroidRadialScale(shape, nx, ny, nz) {
  const { craters, fissures, p1, p2, p3, freq } = shape;
  const o1 = Math.sin(nx * freq + p1) * Math.cos(ny * freq + p2) * Math.sin(nz * freq + p3);
  const o2 = Math.sin(nx * freq * 2.2 + p2) * Math.sin(ny * freq * 2.2 + p3) * Math.cos(nz * freq * 2.2 + p1) * 0.5;
  const o3 = Math.cos(nx * freq * 4.0 + p3) * Math.sin(ny * freq * 4.0 + p1) * 0.25;
  let disp = 1.0 + 0.09 * o1 + 0.05 * o2 + 0.03 * o3;

  for (const cr of craters) {
    const dot = nx * cr.x + ny * cr.y + nz * cr.z;
    const distAngle = Math.acos(Math.max(-1, Math.min(1, dot)));
    if (distAngle < cr.radius) {
      const t = distAngle / cr.radius;
      if (t < 0.72) {
        const u = t / 0.72;
        disp -= (1 - u * u) * cr.depth;
      } else {
        const rimPhase = (t - 0.72) / 0.28;
        disp += Math.sin(rimPhase * Math.PI) * cr.depth * 0.42;
      }
    }
  }

  for (const fs of fissures) {
    const warp = 0.032 * Math.sin((nx * fs.tx + ny * fs.ty + nz * fs.tz) * fs.warpFreq + fs.phase);
    const planeDist = Math.abs(nx * fs.nx + ny * fs.ny + nz * fs.nz + warp);
    if (planeDist < fs.halfWidth) {
      const endMask = Math.max(0.25, 1.0 - Math.abs(nx * fs.tx + ny * fs.ty + nz * fs.tz) * 0.75);
      disp -= (1.0 - planeDist / fs.halfWidth) * fs.depth * endMask;
    }
  }

  return Math.max(0.72, Math.min(1.18, disp));
}

/** Euler angles (three-local, XYZ order) at time t: seeded phase + ASTEROID_SPIN * t. */
export function asteroidEulerAt(shapeSeed, t = 0) {
  const rng = createPrng(hashStr(String(shapeSeed) + ':spin'));
  const px = rng() * TWO_PI;
  const py = rng() * TWO_PI;
  const pz = rng() * TWO_PI;
  return {
    x: px + ASTEROID_SPIN.x * t,
    y: py + ASTEROID_SPIN.y * t,
    z: pz + ASTEROID_SPIN.z * t,
  };
}

/**
 * 3x3 rotation (flat row-major, 9) equal to the upper-left 3x3 of three's
 * Matrix4.makeRotationFromEuler(new Euler(x, y, z, 'XYZ')).
 */
export function eulerXYZToMatrix(e) {
  const a = Math.cos(e.x), b = Math.sin(e.x);
  const c = Math.cos(e.y), d = Math.sin(e.y);
  const ee = Math.cos(e.z), f = Math.sin(e.z);
  const ae = a * ee, af = a * f, be = b * ee, bf = b * f;
  return [
    c * ee, -c * f, d,
    af + be * d, ae - bf * d, -b * c,
    bf - ae * d, be + af * d, a * c,
  ];
}

/** Multiplies a row-major 3x3 matrix by a vector {x,y,z}. */
export function applyMatrix3(m, v) {
  return {
    x: m[0] * v.x + m[1] * v.y + m[2] * v.z,
    y: m[3] * v.x + m[4] * v.y + m[5] * v.z,
    z: m[6] * v.x + m[7] * v.y + m[8] * v.z,
  };
}

/** Physics (x, y, z) -> Three (x, -y, z). */
export function physicsToThree(v) {
  return { x: v.x, y: -v.y, z: v.z };
}

/** Three (x, y, z) -> physics (x, -y, z). */
export function threeToPhysics(v) {
  return { x: v.x, y: -v.y, z: v.z };
}

/** Rotates a three-local vector by `euler`, then maps into physics axes. */
export function localThreeToPhysics(vec, euler) {
  return threeToPhysics(applyMatrix3(eulerXYZToMatrix(euler), vec));
}

/**
 * Rotates a three-local vector by a row-major 3x3 matrix `m`, then maps into
 * physics axes. Equivalent to localThreeToPhysics(vec, euler) when
 * m = eulerXYZToMatrix(euler).
 * @param {{x:number,y:number,z:number}} vec
 * @param {number[]} m flat row-major 3x3
 */
export function localThreeToPhysicsM(vec, m) {
  return threeToPhysics(applyMatrix3(m, vec));
}

/** Identity quaternion {x, y, z, w}. */
export function quatIdentity() {
  return { x: 0, y: 0, z: 0, w: 1 };
}

/**
 * Hamilton product a * b (same convention as THREE.Quaternion.multiplyQuaternions).
 * @returns {{x:number,y:number,z:number,w:number}} new quaternion
 */
export function quatMultiply(a, b) {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}

/**
 * Returns a normalized copy of q. Identity when the length is ~0.
 * @param {{x:number,y:number,z:number,w:number}} q
 */
export function quatNormalize(q) {
  const len = Math.hypot(q.x, q.y, q.z, q.w);
  if (len < 1e-12) return quatIdentity();
  return { x: q.x / len, y: q.y / len, z: q.z / len, w: q.w / len };
}

/**
 * Quaternion for a rotation of `angle` radians about `axis`. The axis need not
 * be normalized; a zero-length axis yields identity.
 * @param {{x:number,y:number,z:number}} axis
 * @param {number} angle radians
 */
export function quatFromAxisAngle(axis, angle) {
  const len = Math.hypot(axis.x, axis.y, axis.z);
  if (len < 1e-12) return quatIdentity();
  const s = Math.sin(angle / 2) / len;
  return {
    x: axis.x * s,
    y: axis.y * s,
    z: axis.z * s,
    w: Math.cos(angle / 2),
  };
}

/**
 * Quaternion for Euler angles in XYZ order, matching
 * new THREE.Quaternion().setFromEuler(new THREE.Euler(e.x, e.y, e.z, 'XYZ')).
 * @param {{x:number,y:number,z:number}} e radians
 */
export function quatFromEulerXYZ(e) {
  const c1 = Math.cos(e.x / 2), c2 = Math.cos(e.y / 2), c3 = Math.cos(e.z / 2);
  const s1 = Math.sin(e.x / 2), s2 = Math.sin(e.y / 2), s3 = Math.sin(e.z / 2);
  return {
    x: s1 * c2 * c3 + c1 * s2 * s3,
    y: c1 * s2 * c3 - s1 * c2 * s3,
    z: c1 * c2 * s3 + s1 * s2 * c3,
    w: c1 * c2 * c3 - s1 * s2 * s3,
  };
}

/**
 * Upper-left 3x3 rotation of a quaternion as a flat row-major array of 9, the
 * same layout as eulerXYZToMatrix (matches the upper-left of
 * THREE.Matrix4.makeRotationFromQuaternion). Expects a unit quaternion.
 * @param {{x:number,y:number,z:number,w:number}} q
 * @returns {number[]}
 */
export function quatToMatrix3(q) {
  const xx = q.x * q.x, yy = q.y * q.y, zz = q.z * q.z;
  const xy = q.x * q.y, xz = q.x * q.z, yz = q.y * q.z;
  const wx = q.w * q.x, wy = q.w * q.y, wz = q.w * q.z;
  return [
    1 - 2 * (yy + zz), 2 * (xy - wz), 2 * (xz + wy),
    2 * (xy + wz), 1 - 2 * (xx + zz), 2 * (yz - wx),
    2 * (xz - wy), 2 * (yz + wx), 1 - 2 * (xx + yy),
  ];
}

/**
 * Maps a physics-frame angular velocity (pseudovector) into the three-local frame.
 * Physics (x, y, z) -> three (x, -y, z) is a reflection (det = -1). An angular
 * velocity is a pseudovector, so under a reflection it transforms as
 * w' = det(M) * M * w = (-wx, wy, -wz). A +z physics spin therefore becomes a
 * -z three spin (a rotation of +x toward +y in physics is toward -y in three).
 * @param {{x:number,y:number,z:number}} w physics rad/s
 */
export function physicsAngVelToThree(w) {
  return { x: -w.x, y: w.y, z: -w.z };
}

/**
 * Integrates an orientation quaternion by a physics-frame angular velocity over dt.
 * Returns a new normalized quaternion: dq(wThree * dt) * q (world-frame increment).
 * @param {{x:number,y:number,z:number,w:number}|null|undefined} q current (identity when absent)
 * @param {{x:number,y:number,z:number}} angVelPhys physics rad/s
 * @param {number} dt seconds
 */
export function integrateSpinQuat(q, angVelPhys, dt) {
  const base = q ? quatNormalize(q) : quatIdentity();
  const wThree = physicsAngVelToThree(angVelPhys);
  const angle = Math.hypot(wThree.x, wThree.y, wThree.z) * dt;
  if (!(Math.abs(angle) > 1e-12)) return base;
  const dq = quatFromAxisAngle(wThree, angle);
  return quatNormalize(quatMultiply(dq, base));
}

/**
 * Row-major 3x3 product A * B.
 * @param {number[]} a flat row-major 3x3
 * @param {number[]} b flat row-major 3x3
 * @returns {number[]}
 */
export function multiplyMatrix3(a, b) {
  const out = new Array(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
    }
  }
  return out;
}

/**
 * Three-local rotation matrix of an asteroid: optional spin quaternion (three
 * frame, applied after the tumble) times the deterministic tumble.
 * @param {number|string} shapeSeed
 * @param {number} t sector time (s)
 * @param {{x:number,y:number,z:number,w:number}} [spinQ] accumulated spin, identity when absent
 * @returns {number[]} flat row-major 3x3
 */
export function asteroidRotationMatrix(shapeSeed, t, spinQ) {
  const base = eulerXYZToMatrix(asteroidEulerAt(shapeSeed, t));
  return spinQ ? multiplyMatrix3(quatToMatrix3(spinQ), base) : base;
}

/**
 * Returns the index of the cell whose seed direction has max dot with (nx,ny,nz).
 * @param {Array<{seedDir:{x:number,y:number,z:number}}>} cells
 */
export function assignFractureCell(cells, nx, ny, nz) {
  let best = 0;
  let bestDot = -Infinity;
  for (let i = 0; i < cells.length; i++) {
    const s = cells[i].seedDir;
    const dot = nx * s.x + ny * s.y + nz * s.z;
    if (dot > bestDot) {
      bestDot = dot;
      best = i;
    }
  }
  return best;
}

function fibonacciDirs(n) {
  const out = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const th = golden * i;
    out.push({ x: Math.cos(th) * r, y, z: Math.sin(th) * r });
  }
  return out;
}

function normalize(v) {
  const l = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / l, y: v.y / l, z: v.z / l };
}

function randomUnit(rng) {
  const th = rng() * TWO_PI;
  const z = 2 * rng() - 1;
  const r = Math.sqrt(Math.max(0, 1 - z * z));
  return { x: r * Math.cos(th), y: r * Math.sin(th), z };
}

function rotateAxisAngle(v, k, ang) {
  // Rodrigues rotation of v about unit axis k.
  const c = Math.cos(ang), s = Math.sin(ang);
  const kv = k.x * v.x + k.y * v.y + k.z * v.z;
  const cx = k.y * v.z - k.z * v.y;
  const cy = k.z * v.x - k.x * v.z;
  const cz = k.x * v.y - k.y * v.x;
  return {
    x: v.x * c + cx * s + k.x * kv * (1 - c),
    y: v.y * c + cy * s + k.y * kv * (1 - c),
    z: v.z * c + cz * s + k.z * kv * (1 - c),
  };
}

const FRACTURE_SAMPLE_COUNT = 600;

/**
 * Deterministic Voronoi-style fracture of an asteroid into 4..6 cells, all in the
 * three-local frame of the unrotated mesh.
 * @param {number|string} shapeSeed
 * @param {number} radius asteroid radius
 * @returns {{count:number, seeds:Array, cells:Array<{index:number, seedDir:object,
 *   pivotLocal:object, boundRadius:number, volumeFrac:number}>}}
 */
export function computeFractureCells(shapeSeed, radius) {
  const shape = buildAsteroidShape(shapeSeed);
  const rng = createPrng(hashStr(String(shapeSeed) + ':frac'));
  const n = 4 + Math.floor(rng() * 3);
  const base = fibonacciDirs(n);
  const axis = randomUnit(rng);
  const angle = rng() * TWO_PI;
  const rotated = base.map((d) => rotateAxisAngle(d, axis, angle));

  const samples = fibonacciDirs(FRACTURE_SAMPLE_COUNT).map((d) => {
    const s = radius * asteroidRadialScale(shape, d.x, d.y, d.z);
    return { d, s, p: { x: d.x * s, y: d.y * s, z: d.z * s }, w: s * s * s };
  });

  let seeds = null;
  let assign = null;
  for (let attempt = 0; attempt < 24; attempt++) {
    const trial = attempt === 23
      ? rotated // final deterministic fallback: unjittered, well-spread
      : rotated.map((d) => normalize({
        x: d.x + (rng() * 2 - 1) * 0.25,
        y: d.y + (rng() * 2 - 1) * 0.25,
        z: d.z + (rng() * 2 - 1) * 0.25,
      }));
    const cellsTmp = trial.map((sd) => ({ seedDir: sd }));
    const counts = new Array(n).fill(0);
    const a = samples.map((sm) => {
      const idx = assignFractureCell(cellsTmp, sm.d.x, sm.d.y, sm.d.z);
      counts[idx]++;
      return idx;
    });
    if (counts.every((c) => c > 0)) {
      seeds = trial;
      assign = a;
      break;
    }
  }

  const sumW = new Array(n).fill(0);
  const sumP = Array.from({ length: n }, () => ({ x: 0, y: 0, z: 0 }));
  let totalW = 0;
  samples.forEach((sm, i) => {
    const c = assign[i];
    sumW[c] += sm.w;
    totalW += sm.w;
    sumP[c].x += 0.75 * sm.p.x * sm.w;
    sumP[c].y += 0.75 * sm.p.y * sm.w;
    sumP[c].z += 0.75 * sm.p.z * sm.w;
  });

  const cells = [];
  for (let c = 0; c < n; c++) {
    const pivot = {
      x: sumP[c].x / sumW[c],
      y: sumP[c].y / sumW[c],
      z: sumP[c].z / sumW[c],
    };
    let bound = Math.hypot(pivot.x, pivot.y, pivot.z);
    samples.forEach((sm, i) => {
      if (assign[i] !== c) return;
      const dist = Math.hypot(sm.p.x - pivot.x, sm.p.y - pivot.y, sm.p.z - pivot.z);
      if (dist > bound) bound = dist;
    });
    cells.push({
      index: c,
      seedDir: seeds[c],
      pivotLocal: pivot,
      boundRadius: bound,
      volumeFrac: sumW[c] / totalW,
    });
  }

  return { count: n, seeds, cells };
}
