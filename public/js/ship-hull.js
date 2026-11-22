/**
 * BROADSIDE HYPERION — Starship hull silhouettes (pure geometry, no DOM).
 *
 * Every hull class is ONE lofted surface instead of a pile of boxes:
 *   - stations run along the hull from stern (f = -0.5) to bow (f = +0.5),
 *   - each station is a superellipse ring whose half-width, top and bottom
 *     heights are set independently, so a flat deck, a raked bow and a
 *     rounded bilge all come from the same few numbers,
 *   - the ring is parameterised so u = 0 is the ventral keel, u = 0.25 the
 *     port (+Y) side, u = 0.5 the dorsal deck and u = 0.75 the starboard
 *     (-Y) side. The livery skin in textures.js is painted in exactly that
 *     layout, and the along-length UV is f + 0.5.
 *
 * Station format: [f, halfWidth, top, bottom] where f is a fraction of the
 * hull length L, halfWidth is a fraction of the full width W, and top/bottom
 * are fractions of the full height H (bottom is negative).
 *
 * Mount points in the renderer sit on these surfaces (RCS pods at
 * x = ±0.35..0.4 L, roll and dorsal pods at z = ±0.35 H), so the stations are
 * chosen to keep those points on or just outside the hull.
 */

import * as THREE from 'three';

// Rocinante-inspired workhorse: a stubby, utilitarian tube with a fat drive
// shoulder at the stern and a blunt snub nose with a cockpit bubble.
const CORVETTE_STATIONS = [
  [-0.50, 0.40, 0.40, -0.40],
  [-0.44, 0.50, 0.48, -0.46],
  [-0.30, 0.46, 0.44, -0.42],
  [0.00, 0.42, 0.42, -0.40],
  [0.30, 0.46, 0.46, -0.44],
  [0.40, 0.50, 0.46, -0.42],
  [0.46, 0.34, 0.38, -0.34],
  [0.50, 0.14, 0.20, -0.18],
];

// In-between: a longer hull with a moderate raked bow and a flared stern.
const FRIGATE_STATIONS = [
  [-0.50, 0.36, 0.36, -0.36],
  [-0.45, 0.46, 0.46, -0.44],
  [-0.40, 0.50, 0.48, -0.44],
  [-0.20, 0.48, 0.44, -0.42],
  [0.05, 0.44, 0.42, -0.40],
  [0.25, 0.48, 0.46, -0.42],
  [0.35, 0.50, 0.46, -0.40],
  [0.42, 0.44, 0.40, -0.34],
  [0.48, 0.20, 0.26, -0.22],
  [0.50, 0.10, 0.14, -0.12],
];

// Yamato-inspired battleship: a long, flat-decked hull with a transom stern
// and a sharp raked bow whose deck falls away from the forward turrets.
const DREADNOUGHT_STATIONS = [
  [-0.50, 0.30, 0.30, -0.34],
  [-0.46, 0.46, 0.40, -0.40],
  [-0.40, 0.50, 0.44, -0.42],
  [-0.20, 0.50, 0.45, -0.42],
  [0.00, 0.50, 0.45, -0.42],
  [0.20, 0.50, 0.45, -0.42],
  [0.30, 0.50, 0.42, -0.40],
  [0.38, 0.48, 0.36, -0.37],
  [0.42, 0.46, 0.34, -0.34],
  [0.46, 0.24, 0.22, -0.26],
  [0.49, 0.12, 0.12, -0.20],
  [0.50, 0.06, 0.06, -0.14],
];

export const SHIP_HULL_PROFILES = {
  corvette: { n: 2.4, segs: 36, stations: CORVETTE_STATIONS },
  frigate: { n: 2.8, segs: 44, stations: FRIGATE_STATIONS },
  dreadnought: { n: 3.6, segs: 56, stations: DREADNOUGHT_STATIONS },
};

export function getShipHullProfile(hullClass = 'frigate') {
  return SHIP_HULL_PROFILES[hullClass] || SHIP_HULL_PROFILES.frigate;
}

/**
 * Linear interpolation of a hull profile at fraction f (-0.5 .. 0.5).
 * Returns { halfWidth, top, bottom } as fractions of W and H.
 */
export function sampleShipHull(hullClass, f) {
  const { stations } = getShipHullProfile(hullClass);
  const clampedF = Math.max(stations[0][0], Math.min(stations[stations.length - 1][0], f));
  for (let i = 0; i < stations.length - 1; i++) {
    const a = stations[i];
    const b = stations[i + 1];
    if (clampedF >= a[0] && clampedF <= b[0]) {
      const span = b[0] - a[0] || 1;
      const t = (clampedF - a[0]) / span;
      return {
        halfWidth: a[1] + (b[1] - a[1]) * t,
        top: a[2] + (b[2] - a[2]) * t,
        bottom: a[3] + (b[3] - a[3]) * t,
      };
    }
  }
  const last = stations[stations.length - 1];
  return { halfWidth: last[1], top: last[2], bottom: last[3] };
}

/**
 * Evaluates a point on the starboard/port superellipse hull cross-section at
 * along-hull fraction f (-0.5 .. 0.5) and normalized vertical fraction zFrac (-1 .. 1).
 * Returns { y, z, hw, zc, hh } in metres (+y is the positive flank magnitude).
 */
export function sampleShipHullPointAtZFrac(hullClass, f, { W = 28, H = 14 } = {}, zFrac = 0) {
  const profile = getShipHullProfile(hullClass);
  const { halfWidth, top, bottom } = sampleShipHull(hullClass, f);
  const hw = halfWidth * W;
  const zt = top * H;
  const zb = bottom * H;
  const zc = (zt + zb) / 2;
  const hh = (zt - zb) / 2;
  const zf = Math.max(-1, Math.min(1, zFrac));
  const n = profile.n;
  const y = hw * Math.pow(Math.max(0, 1 - Math.pow(Math.abs(zf), n)), 1 / n);
  return { y, z: zc + zf * hh, hw, zc, hh };
}

/**
 * Evaluates the dorsal (side >= 0) or ventral (side < 0) hull surface Z coordinate
 * at along-hull fraction f (-0.5 .. 0.5) and lateral offset y in metres.
 */
export function sampleShipHullZAtY(hullClass, f, { W = 28, H = 14 } = {}, y = 0, side = 1) {
  const profile = getShipHullProfile(hullClass);
  const { halfWidth, top, bottom } = sampleShipHull(hullClass, f);
  const hw = halfWidth * W;
  const zt = top * H;
  const zb = bottom * H;
  const zc = (zt + zb) / 2;
  const hh = (zt - zb) / 2;
  const yn = Math.min(1, Math.abs(y) / Math.max(1e-6, hw));
  const n = profile.n;
  const dz = hh * Math.pow(Math.max(0, 1 - Math.pow(yn, n)), 1 / n);
  return zc + (side >= 0 ? dz : -dz);
}

const signedPow = (v, p) => Math.sign(v) * Math.pow(Math.abs(v), p);

/**
 * Builds the hull loft in hull-local coordinates (x forward, y port, z dorsal).
 * Side rings are indexed station-major; each end is capped with its own
 * vertices so the transom and the bow tip keep crisp shading.
 */
export function buildShipHullGeometry(hullClass, { L = 60, W = 28, H = 14 } = {}) {
  const profile = getShipHullProfile(hullClass);
  const stations = profile.stations;
  const R = profile.segs;
  const S = stations.length;
  const e = 2 / profile.n;

  const positions = [];
  const uvs = [];
  const indices = [];

  // Side rings: S rings of R+1 vertices (seam duplicated for clean UVs).
  for (let i = 0; i < S; i++) {
    const [f, a, top, bottom] = stations[i];
    const x = f * L;
    const hw = a * W;
    const zt = top * H;
    const zb = bottom * H;
    const zc = (zt + zb) / 2;
    const hh = (zt - zb) / 2;
    const t = f + 0.5;
    for (let k = 0; k <= R; k++) {
      const phi = (k / R) * Math.PI * 2;
      const s = Math.sin(phi);
      const c = Math.cos(phi);
      positions.push(x, hw * signedPow(s, e), zc - hh * signedPow(c, e));
      uvs.push(t, k / R);
    }
  }

  const ringIndex = (i, k) => i * (R + 1) + k;
  for (let i = 0; i < S - 1; i++) {
    for (let k = 0; k < R; k++) {
      const a0 = ringIndex(i, k);
      const a1 = a0 + 1;
      const b0 = ringIndex(i + 1, k);
      const b1 = b0 + 1;
      indices.push(a0, b0, a1, a1, b0, b1);
    }
  }

  // End caps: a fan from the cap centre around a private copy of the end ring.
  const addCap = (stationIndex, sign) => {
    const [f, a, top, bottom] = stations[stationIndex];
    const x = f * L;
    const hw = a * W;
    const zc = ((top + bottom) / 2) * H;
    const hh = ((top - bottom) / 2) * H;
    const t = f + 0.5;
    const centre = positions.length / 3;
    positions.push(x, 0, zc);
    uvs.push(t, 0.5);
    const ringStart = positions.length / 3;
    for (let k = 0; k <= R; k++) {
      const phi = (k / R) * Math.PI * 2;
      positions.push(x, hw * signedPow(Math.sin(phi), e), zc - hh * signedPow(Math.cos(phi), e));
      uvs.push(t, k / R);
    }
    for (let k = 0; k < R; k++) {
      const p0 = ringStart + k;
      const p1 = p0 + 1;
      if (sign > 0) indices.push(centre, p0, p1);
      else indices.push(centre, p1, p0);
    }
  };
  addCap(0, -1);
  addCap(S - 1, 1);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  // Averaging the seam pair keeps the side-ring shading continuous across u = 0 / 1.
  const normals = geometry.attributes.normal;
  for (let i = 0; i < S; i++) {
    const p0 = ringIndex(i, 0);
    const p1 = ringIndex(i, R);
    const nx = normals.getX(p0) + normals.getX(p1);
    const ny = normals.getY(p0) + normals.getY(p1);
    const nz = normals.getZ(p0) + normals.getZ(p1);
    const len = Math.hypot(nx, ny, nz) || 1;
    normals.setXYZ(p0, nx / len, ny / len, nz / len);
    normals.setXYZ(p1, nx / len, ny / len, nz / len);
  }
  normals.needsUpdate = true;

  // Make sure every side triangle faces outward. The loft winding was built
  // for a consistent orientation; flip the whole index set if the first side
  // triangle points inward (this protects against a sign mistake in one
  // place silently back-facing the whole hull).
  const first = [indices[0], indices[1], indices[2]];
  const pa = new THREE.Vector3().fromBufferAttribute(geometry.attributes.position, first[0]);
  const pb = new THREE.Vector3().fromBufferAttribute(geometry.attributes.position, first[1]);
  const pc = new THREE.Vector3().fromBufferAttribute(geometry.attributes.position, first[2]);
  const faceN = new THREE.Vector3().subVectors(pb, pa).cross(new THREE.Vector3().subVectors(pc, pa));
  const centroid = new THREE.Vector3().add(pa).add(pb).add(pc).multiplyScalar(1 / 3);
  // Ring axis height is the mean height of the first ring (symmetric in cos).
  let zRingSum = 0;
  for (let k = 0; k <= R; k++) zRingSum += positions[ringIndex(0, k) * 3 + 2];
  const axisZ = zRingSum / (R + 1);
  const outward = new THREE.Vector3(0, centroid.y, centroid.z - axisZ);
  if (faceN.dot(outward) < 0) {
    for (let i = 0; i < indices.length; i += 3) {
      const tmp = indices[i + 1];
      indices[i + 1] = indices[i + 2];
      indices[i + 2] = tmp;
    }
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    // Re-apply seam averaging after the rebuild.
    const n2 = geometry.attributes.normal;
    for (let i = 0; i < S; i++) {
      const p0 = ringIndex(i, 0);
      const p1 = ringIndex(i, R);
      const nx = n2.getX(p0) + n2.getX(p1);
      const ny = n2.getY(p0) + n2.getY(p1);
      const nz = n2.getZ(p0) + n2.getZ(p1);
      const len = Math.hypot(nx, ny, nz) || 1;
      n2.setXYZ(p0, nx / len, ny / len, nz / len);
      n2.setXYZ(p1, nx / len, ny / len, nz / len);
    }
    n2.needsUpdate = true;
  }

  return geometry;
}

/**
 * Unit tapered block for towers and bridge islands. It is a four-sided frustum
 * whose sides are axis-aligned, with its axis along +Z. Scale it by
 * (halfX / 0.7071, halfY / 0.7071, height) to size it.
 */
const TAPERED_BLOCK_CACHE = new Map();
export function getTaperedBlockGeometry(taper = 0.8) {
  const key = taper.toFixed(3);
  if (TAPERED_BLOCK_CACHE.has(key)) return TAPERED_BLOCK_CACHE.get(key);
  const geo = new THREE.CylinderGeometry(taper, 1, 1, 4, 1);
  geo.rotateY(Math.PI / 4);
  geo.rotateX(Math.PI / 2);
  TAPERED_BLOCK_CACHE.set(key, geo);
  return geo;
}
