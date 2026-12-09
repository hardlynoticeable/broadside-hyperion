/**
 * BROADSIDE HYPERION — Animated Cosmic Background (Black Hole Tearing a Planet Apart)
 *
 * Pure Three.js + headless-safe skybox phenomenon rendered in its own isolated
 * scene/camera pass at infinite distance (camera fixed at origin, depth cleared
 * before main world pass).
 */

import * as THREE from 'three';
import {
  MEGA_MAX_SHIPS,
  MEGA_RING_HOMOGRAPHY_INV,
  MegaTraffic,
  buildMegaAnimGlsl,
  buildMegaRingPulses,
  buildMegaSpokePulses,
  megaWrapTime,
  packMegaLights,
} from './megastructure-anim.js';

export { MEGA_ANIM_TUNING } from './megastructure-anim.js';

export const BACKDROP_DISTANCE = 780;
export const BACKDROP_BH_RADIUS = 46;
export const BACKDROP_PLANET_RADIUS = 19;
export const BACKDROP_STAR_COUNT = 2400;
export const BACKDROP_STREAM_PARTICLES = 1400;
export const BACKDROP_CRUST_CHUNKS = 48;
/** Per-face resolution of the baked sky cube map (RGBA8). */
export const SKY_CUBE_FACE_SIZE = 512;
// Uniform scale of phenomenonGroup (black hole, disk, stream, planet) about its origin.
// At 10x the system spans ~175 degrees of sky geometrically (~180 with the glow halo);
// at 1x it spanned ~37 degrees. All geometry is authored at 1x in group-local units.
export const BACKDROP_PHENOMENON_SCALE = 10;
const BACKDROP_CAMERA_FAR = 6000;
const BACKDROP_PARALLAX_MAX_OFFSET = 140;
// Tidal particle point sizes were authored for the 1x group seen from ~BACKDROP_DISTANCE;
// sizing them by refDist / viewDepth keeps them proportional to the scaled stream.
const BACKDROP_POINT_REF_DIST = BACKDROP_DISTANCE * BACKDROP_PHENOMENON_SCALE;

/**
 * Black hole centre in backdrop-root space (camera at the origin), i.e. bhPos scaled
 * by BACKDROP_PHENOMENON_SCALE and pushed out to -BACKDROP_DISTANCE.
 */
function bhRootPosition(spec, out) {
  const k = BACKDROP_PHENOMENON_SCALE;
  return out.set(spec.bhPos.x * k, spec.bhPos.y * k, spec.bhPos.z * k - BACKDROP_DISTANCE);
}

const GLSL_NOISE_3D = `
float hash31(vec3 p) {
  p = fract(p * vec3(443.8975, 397.2973, 491.1871));
  p += dot(p, p.yxz + 19.19);
  return fract((p.x + p.y) * p.z);
}

float noise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, f.x);
  float nx10 = mix(n010, n110, f.x);
  float nx01 = mix(n001, n101, f.x);
  float nx11 = mix(n011, n111, f.x);
  float nxy0 = mix(nx00, nx10, f.y);
  float nxy1 = mix(nx01, nx11, f.y);
  return mix(nxy0, nxy1, f.z);
}

float fbm3(vec3 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * noise3(p);
    p = p * 2.07 + vec3(13.1, 7.7, 5.3);
    a *= 0.5;
  }
  return v;
}
`;

const _fallbackUp = new THREE.Vector3(0, 0, 1);

function smooth01(x) {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
}

/**
 * Deterministic Mulberry32 PRNG returning floats in [0, 1).
 * @param {number} seed
 * @returns {() => number}
 */
export function createBackdropPrng(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Builds a right-handed orthonormal basis quaternion mapping local -Z to forwardDir.
 * @param {THREE.Vector3} forwardDir
 * @param {THREE.Vector3} upHint
 * @returns {THREE.Quaternion}
 */
export function computeBackdropBasisQuaternion(forwardDir, upHint) {
  const fwd = forwardDir && forwardDir.lengthSq() > 1e-10
    ? forwardDir.clone().normalize()
    : new THREE.Vector3(0, 0, -1);

  let hint = upHint && upHint.lengthSq() > 1e-10
    ? upHint.clone().normalize()
    : new THREE.Vector3(0, 1, 0);

  const right = new THREE.Vector3().crossVectors(fwd, hint);
  if (right.lengthSq() < 1e-8) {
    hint = Math.abs(fwd.z) < 0.9
      ? new THREE.Vector3(0, 0, 1)
      : new THREE.Vector3(0, 1, 0);
    right.crossVectors(fwd, hint);
    if (right.lengthSq() < 1e-8) {
      right.set(1, 0, 0);
    }
  }
  right.normalize();

  const up = new THREE.Vector3().crossVectors(right, fwd).normalize();
  const back = fwd.clone().negate();

  const basis = new THREE.Matrix4().makeBasis(right, up, back);
  return new THREE.Quaternion().setFromRotationMatrix(basis);
}

/**
 * Creates the analytic geometry specification for the black hole, shattered planet,
 * accretion disk, and C1-continuous Bezier-to-inspiral tidal stream.
 */
export function createTidalStreamSpec() {
  const bhPos = new THREE.Vector3(-92, -16, 0);
  const bhQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.24, 0.04, 0.15));
  const diskU = new THREE.Vector3(1, 0, 0).applyQuaternion(bhQuat);
  const diskNormal = new THREE.Vector3(0, 1, 0).applyQuaternion(bhQuat);
  const diskV = new THREE.Vector3(0, 0, 1).applyQuaternion(bhQuat);

  const rInner = BACKDROP_BH_RADIUS * 1.18;
  const rOuter = BACKDROP_BH_RADIUS * 4.45;
  const rJoin = BACKDROP_BH_RADIUS * 4.05;
  const thetaJoin = 0.48;
  const joinS = 0.42;
  const spiralTurns = 2.65;
  const deltaTheta = spiralTurns * Math.PI * 2;

  const rPlanet = 290;
  const thetaPlanet = -0.04;
  const planetPos = bhPos
    .clone()
    .addScaledVector(diskU, rPlanet * Math.cos(thetaPlanet))
    .addScaledVector(diskV, rPlanet * Math.sin(thetaPlanet));

  const cosJoin = Math.cos(thetaJoin);
  const sinJoin = Math.sin(thetaJoin);
  const p3 = bhPos
    .clone()
    .addScaledVector(diskU, rJoin * cosJoin)
    .addScaledVector(diskV, rJoin * sinJoin);

  const drDv = rInner - rJoin;
  const dThetaDv0 = deltaTheta * 0.65;
  const dPosDv0 = diskU
    .clone()
    .multiplyScalar(drDv * cosJoin - rJoin * dThetaDv0 * sinJoin)
    .addScaledVector(diskV, drDv * sinJoin + rJoin * dThetaDv0 * cosJoin);
  const tangentJoin = dPosDv0.clone().normalize();

  const toBH = bhPos.clone().sub(planetPos).normalize();
  const progradeAtPlanet = diskU
    .clone()
    .multiplyScalar(-Math.sin(thetaPlanet))
    .addScaledVector(diskV, Math.cos(thetaPlanet))
    .normalize();
  const p0 = planetPos.clone().addScaledVector(toBH, BACKDROP_PLANET_RADIUS * 1.14);
  const chordLen = p0.distanceTo(p3);
  const launchDir = toBH.clone().multiplyScalar(0.60).addScaledVector(progradeAtPlanet, 0.80).normalize();
  const p1 = p0.clone().addScaledVector(launchDir, chordLen * 0.36);
  const p2 = p3.clone().addScaledVector(tangentJoin, -52);

  return {
    bhPos,
    planetPos,
    rPlanet,
    thetaPlanet,
    bhQuat,
    diskU,
    diskNormal,
    diskV,
    rInner,
    rOuter,
    rJoin,
    thetaJoin,
    joinS,
    spiralTurns,
    deltaTheta,
    toBH,
    p0,
    p1,
    p2,
    p3,
  };
}

/**
 * Evaluates position, orthonormal Frenet-style frame, stream width, plasma heat, and diskBlend at s in [0, 1].
 * @param {ReturnType<typeof createTidalStreamSpec>} spec
 * @param {number} s
 * @param {object|null} [out=null]
 */
export function sampleTidalStream(spec, s, out = null) {
  const sc = Math.max(0, Math.min(1, Number.isFinite(s) ? s : 0));

  const res = out || {
    pos: new THREE.Vector3(),
    tangent: new THREE.Vector3(),
    normal: new THREE.Vector3(),
    binormal: new THREE.Vector3(),
    width: 10,
    heat: 0,
    diskBlend: 0,
  };
  if (!res.pos) res.pos = new THREE.Vector3();
  if (!res.tangent) res.tangent = new THREE.Vector3();
  if (!res.normal) res.normal = new THREE.Vector3();
  if (!res.binormal) res.binormal = new THREE.Vector3();
  if (res.diskBlend === undefined) res.diskBlend = 0;

  if (sc <= spec.joinS) {
    const u = sc / spec.joinS;
    const om = 1 - u;
    const om2 = om * om;
    const u2 = u * u;
    const b0 = om2 * om;
    const b1 = 3 * om2 * u;
    const b2 = 3 * om * u2;
    const b3 = u2 * u;

    const { p0, p1, p2, p3 } = spec;
    res.pos.set(
      b0 * p0.x + b1 * p1.x + b2 * p2.x + b3 * p3.x,
      b0 * p0.y + b1 * p1.y + b2 * p2.y + b3 * p3.y,
      b0 * p0.z + b1 * p1.z + b2 * p2.z + b3 * p3.z,
    );

    const d0 = 3 * om2;
    const d1 = 6 * om * u;
    const d2 = 3 * u2;
    const invJoin = 1 / spec.joinS;
    res.tangent.set(
      (d0 * (p1.x - p0.x) + d1 * (p2.x - p1.x) + d2 * (p3.x - p2.x)) * invJoin,
      (d0 * (p1.y - p0.y) + d1 * (p2.y - p1.y) + d2 * (p3.y - p2.y)) * invJoin,
      (d0 * (p1.z - p0.z) + d1 * (p2.z - p1.z) + d2 * (p3.z - p2.z)) * invJoin,
    );
  } else {
    const v = (sc - spec.joinS) / (1 - spec.joinS);
    const dr = spec.rInner - spec.rJoin;
    const r = spec.rJoin + dr * v;
    const theta = spec.thetaJoin + spec.deltaTheta * (0.65 * v + 0.35 * v * v);
    const dThetaDv = spec.deltaTheta * (0.65 + 0.70 * v);
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);

    const { bhPos, diskU, diskV } = spec;
    res.pos.set(
      bhPos.x + r * (cosT * diskU.x + sinT * diskV.x),
      bhPos.y + r * (cosT * diskU.y + sinT * diskV.y),
      bhPos.z + r * (cosT * diskU.z + sinT * diskV.z),
    );

    const cu = dr * cosT - r * dThetaDv * sinT;
    const cv = dr * sinT + r * dThetaDv * cosT;
    res.tangent.set(
      cu * diskU.x + cv * diskV.x,
      cu * diskU.y + cv * diskV.y,
      cu * diskU.z + cv * diskV.z,
    );
  }

  if (res.tangent.lengthSq() > 1e-10) {
    res.tangent.normalize();
  } else {
    res.tangent.set(-1, 0, 0);
  }

  // Orthonormal (normal, binormal) around tangent using diskNormal with Z fallback
  res.binormal.crossVectors(res.tangent, spec.diskNormal);
  if (res.binormal.lengthSq() < 1e-8) {
    res.binormal.crossVectors(res.tangent, _fallbackUp);
    if (res.binormal.lengthSq() < 1e-8) {
      res.binormal.set(1, 0, 0);
    }
  }
  res.binormal.normalize();
  res.normal.crossVectors(res.binormal, res.tangent).normalize();

  // Smooth width profile: 18 at s=0 -> 12 at throat (0.28) -> 30 at s=0.56 -> 11 at s=1.0
  const throatS = 0.28;
  const widenS = 0.56;
  let width;
  if (sc <= throatS) {
    width = 18 + (12 - 18) * smooth01(sc / throatS);
  } else if (sc <= widenS) {
    width = 12 + (30 - 12) * smooth01((sc - throatS) / (widenS - throatS));
  } else {
    width = 30 + (11 - 30) * smooth01((sc - widenS) / (1 - widenS));
  }
  res.width = Math.max(10, width);
  res.heat = Math.min(1, Math.max(0, 0.15 + 0.85 * Math.pow(sc, 0.85)));
  res.diskBlend = smooth01((sc - (spec.joinS - 0.08)) / 0.22);

  return res;
}

function createJaggedChunkGeometry() {
  const geo = new THREE.IcosahedronGeometry(1.0, 1);
  const posAttr = geo.attributes.position;
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    const h = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453;
    const n = h - Math.floor(h);
    const scale = 0.72 + 0.48 * n;
    posAttr.setXYZ(i, x * scale, y * scale * 0.78, z * scale);
  }
  geo.computeVertexNormals();
  return geo;
}

function buildTidalStreamGeometry(spec) {
  const stations = 160;
  const maxS = 0.98;
  const angles = [0, Math.PI / 3, (2 * Math.PI) / 3];
  const vertsPerStrip = stations * 2;
  const totalVerts = angles.length * vertsPerStrip;

  const positions = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const heats = new Float32Array(totalVerts);
  const diskBlends = new Float32Array(totalVerts);
  const ribbonWeights = new Float32Array(totalVerts);
  const indices = [];

  const sample = {
    pos: new THREE.Vector3(),
    tangent: new THREE.Vector3(),
    normal: new THREE.Vector3(),
    binormal: new THREE.Vector3(),
    width: 0,
    heat: 0,
    diskBlend: 0,
  };
  const axis = new THREE.Vector3();
  const radialInDisk = new THREE.Vector3();
  const outOfPlane = new THREE.Vector3();

  for (let r = 0; r < angles.length; r++) {
    const ang = angles[r];
    const cosA = Math.cos(ang);
    const sinA = Math.sin(ang);
    const baseVertex = r * vertsPerStrip;

    for (let i = 0; i < stations; i++) {
      const sNorm = i / (stations - 1);
      const s = sNorm * maxS;
      sampleTidalStream(spec, s, sample);

      const hw = sample.width * 0.5;
      radialInDisk.crossVectors(sample.tangent, spec.diskNormal);
      if (radialInDisk.lengthSq() < 1e-8) {
        radialInDisk.copy(sample.binormal);
      } else {
        radialInDisk.normalize();
      }
      outOfPlane.crossVectors(radialInDisk, sample.tangent).normalize();

      const flatSin = sinA * (1.0 - 0.92 * sample.diskBlend);
      axis.set(
        radialInDisk.x * cosA + outOfPlane.x * flatSin,
        radialInDisk.y * cosA + outOfPlane.y * flatSin,
        radialInDisk.z * cosA + outOfPlane.z * flatSin,
      );

      const vIdx0 = baseVertex + i * 2;
      const vIdx1 = vIdx0 + 1;

      positions[vIdx0 * 3] = sample.pos.x - axis.x * hw;
      positions[vIdx0 * 3 + 1] = sample.pos.y - axis.y * hw;
      positions[vIdx0 * 3 + 2] = sample.pos.z - axis.z * hw;

      positions[vIdx1 * 3] = sample.pos.x + axis.x * hw;
      positions[vIdx1 * 3 + 1] = sample.pos.y + axis.y * hw;
      positions[vIdx1 * 3 + 2] = sample.pos.z + axis.z * hw;

      uvs[vIdx0 * 2] = sNorm;
      uvs[vIdx0 * 2 + 1] = 0;
      uvs[vIdx1 * 2] = sNorm;
      uvs[vIdx1 * 2 + 1] = 1;

      heats[vIdx0] = sample.heat;
      heats[vIdx1] = sample.heat;

      diskBlends[vIdx0] = sample.diskBlend;
      diskBlends[vIdx1] = sample.diskBlend;

      const rWeight = r === 0 ? 1.0 : 0.62 * (1.0 - sample.diskBlend);
      ribbonWeights[vIdx0] = rWeight;
      ribbonWeights[vIdx1] = rWeight;

      if (i < stations - 1) {
        const a = vIdx0;
        const b = vIdx1;
        const c = vIdx0 + 2;
        const d = vIdx1 + 2;
        indices.push(a, b, c, b, d, c);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('aHeat', new THREE.BufferAttribute(heats, 1));
  geo.setAttribute('aDiskBlend', new THREE.BufferAttribute(diskBlends, 1));
  geo.setAttribute('aRibbonWeight', new THREE.BufferAttribute(ribbonWeights, 1));
  geo.setIndex(indices);
  return geo;
}

function buildOuterTidalTailGeometry() {
  const stations = 32;
  const ribbonAngles = [0, Math.PI * 0.5];
  const vertsPerStrip = stations * 2;
  const totalVerts = ribbonAngles.length * vertsPerStrip;

  const positions = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const indices = [];

  const q0 = new THREE.Vector3(BACKDROP_PLANET_RADIUS * 0.90, 0, -2.5);
  const q1 = new THREE.Vector3(BACKDROP_PLANET_RADIUS * 1.85, 0, -20);
  const q2 = new THREE.Vector3(48, 0, -58);

  const pos = new THREE.Vector3();
  const tang = new THREE.Vector3();
  const sideA = new THREE.Vector3();
  const sideB = new THREE.Vector3();
  const upRef = new THREE.Vector3(0, 1, 0);

  for (let r = 0; r < ribbonAngles.length; r++) {
    const cosA = Math.cos(ribbonAngles[r]);
    const sinA = Math.sin(ribbonAngles[r]);
    const baseVertex = r * vertsPerStrip;

    for (let i = 0; i < stations; i++) {
      const u = i / (stations - 1);
      const om = 1 - u;

      pos.set(
        om * om * q0.x + 2 * om * u * q1.x + u * u * q2.x,
        om * om * q0.y + 2 * om * u * q1.y + u * u * q2.y,
        om * om * q0.z + 2 * om * u * q1.z + u * u * q2.z,
      );
      tang.set(
        2 * om * (q1.x - q0.x) + 2 * u * (q2.x - q1.x),
        2 * om * (q1.y - q0.y) + 2 * u * (q2.y - q1.y),
        2 * om * (q1.z - q0.z) + 2 * u * (q2.z - q1.z),
      ).normalize();

      sideA.crossVectors(tang, upRef).normalize();
      sideB.crossVectors(sideA, tang).normalize();

      const hw = 7 * (1 - 0.65 * u) * (0.4 + 0.6 * Math.sin(Math.min(1, u * 4) * Math.PI * 0.5));
      const thicknessScale = r === 0 ? 1.0 : 0.35;
      const ax = (cosA * sideA.x + sinA * sideB.x) * thicknessScale;
      const ay = (cosA * sideA.y + sinA * sideB.y) * thicknessScale;
      const az = (cosA * sideA.z + sinA * sideB.z) * thicknessScale;

      const v0 = baseVertex + i * 2;
      const v1 = v0 + 1;

      positions[v0 * 3] = pos.x - ax * hw;
      positions[v0 * 3 + 1] = pos.y - ay * hw;
      positions[v0 * 3 + 2] = pos.z - az * hw;

      positions[v1 * 3] = pos.x + ax * hw;
      positions[v1 * 3 + 1] = pos.y + ay * hw;
      positions[v1 * 3 + 2] = pos.z + az * hw;

      uvs[v0 * 2] = u;
      uvs[v0 * 2 + 1] = 0;
      uvs[v1 * 2] = u;
      uvs[v1 * 2 + 1] = 1;

      if (i < stations - 1) {
        indices.push(v0, v1, v0 + 2, v1, v1 + 2, v0 + 2);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

/**
 * Sky dome pieces shared by the procedural dome and the one-time cube bake.
 * skyBase(dir, drift): void, galactic band, nebulae and dust lanes (everything except the black-hole glow).
 * warmGlow(dir, bhDir): live black-hole glow, always evaluated per pixel (the hole moves with the camera).
 */
const GLSL_SKY_BASE = `
vec3 skyBase(vec3 dir, float drift) {
  vec3 galPole = normalize(vec3(0.28, 0.88, -0.38));
  float galLat = dot(dir, galPole);
  float bandWide = exp(-galLat * galLat * 6.5);
  float bandCore = exp(-galLat * galLat * 22.0);
  float n1 = fbm3(dir * 3.2 + vec3(0.0, drift, 0.0));
  float n2 = fbm3(dir * 7.8 + vec3(4.2, 1.9, -2.1));
  float n3 = fbm3(dir * 14.5 + vec3(-3.1, 2.7, 5.4));
  float dustRidge = 1.0 - abs(n2 * 2.0 - 1.0);
  float dustLane = smoothstep(0.35, 0.82, dustRidge) * exp(-galLat * galLat * 28.0);

  vec3 voidCol = mix(vec3(0.010, 0.016, 0.040), vec3(0.024, 0.038, 0.086), 0.5 + 0.5 * dir.y);
  vec3 bandIndigo = vec3(0.032, 0.058, 0.145) * bandWide * (0.45 + 0.55 * n1);
  vec3 bandSapphire = vec3(0.052, 0.095, 0.185) * bandCore * (0.35 + 0.65 * n3) * (1.0 - 0.68 * dustLane);
  vec3 nebulaRose = vec3(0.095, 0.034, 0.078) * bandWide * smoothstep(0.42, 0.82, n1) * (1.0 - 0.55 * dustLane);
  vec3 nebulaAmber = vec3(0.092, 0.052, 0.024) * bandCore * smoothstep(0.52, 0.88, n3) * (1.0 - 0.60 * dustLane);
  return voidCol + bandIndigo + bandSapphire + nebulaRose + nebulaAmber;
}
`;

const GLSL_SKY_WARM_GLOW = `
vec3 warmGlow(vec3 dir, vec3 bhDir) {
  float bhGlow = pow(max(1e-4, dot(dir, normalize(bhDir))), 2.5);
  return vec3(0.115, 0.048, 0.018) * bhGlow;
}
`;

// ============================================================================
// Alternate "megastructure" backdrop (Gotcha #87): a painted alien ring station
// composited into the sky dome in place of the black-hole phenomenon.
// ============================================================================

/** Client-side list of backdrop variants (mirrors src/world/sector-generator.js BACKDROP_VARIANTS). */
export const COSMIC_BACKDROP_VARIANTS = ['black_hole', 'megastructure'];
export const MEGA_IMAGE_URL = '/textures/alien-megastructure.jpg';
// All image parameters are resolution independent: positions are normalized image coordinates
// (x = u from the left, yDown = 1 - v from the top) and lengths are fractions of the image WIDTH.
// Only the aspect ratio matters, so a same-framing upscale of the texture needs no code change.
// (Measured on the 2720x1530 original.)
/** Image height / width. */
export const MEGA_IMAGE_ASPECT = 0.5625;
/** Glowing core of the station, normalized image coordinates from the top-left. */
export const MEGA_CORE_NORM = { x: 0.501838, yDown: 0.493464 };
/** Horizontal extent of the structure (outer ring incl. spikes), normalized x. */
export const MEGA_STRUCTURE_X = { left: 0.077206, right: 0.945956 };
/** Degrees of sky the structure's full width covers (same as the black-hole system). */
export const MEGA_STRUCTURE_SPAN_DEG = 175;
/** Image width in radians of sky (azimuthal equidistant), and height with square pixels. */
export const MEGA_SPAN_X = (MEGA_STRUCTURE_SPAN_DEG * Math.PI / 180)
  / (MEGA_STRUCTURE_X.right - MEGA_STRUCTURE_X.left);
export const MEGA_SPAN_Y = MEGA_SPAN_X * MEGA_IMAGE_ASPECT;
/** Texture uv of the core (flipY: v = 1 is the image top). */
export const MEGA_CORE_UV = { u: MEGA_CORE_NORM.x, v: 1 - MEGA_CORE_NORM.yDown };
/**
 * Rotated ellipse containing every part of the structure plus margin. Centre in normalized image
 * coordinates (x, yDown); semi-axes a, b as fractions of the image width; angleDeg is the major-axis
 * angle in the square-pixel frame with y down (negative = rising to the right). feather is the extra
 * normalized radius over which the mask falls from 1 to 0.
 */
export const MEGA_MASK_ELLIPSE = {
  cx: 0.521691, cy: 0.541830, a: 0.477941, b: 0.202941, angleDeg: -13, feather: 0.2,
};
/** Beyond this angle from the core the image is never sampled (back-side singularity). */
export const MEGA_THETA_FADE = { start: 2.45, end: 2.6 };
/** Width (uv) of the fade at the image border. */
export const MEGA_FRAME_FEATHER = 0.05;
/** Median raw sRGB background of the painting outside the structure (reference for the band grade). */
export const MEGA_IMAGE_BG = [0.035, 0.055, 0.082];
/** Mip bias for the low-pass local-background estimate removed in the feather band (keeps only stars). */
export const MEGA_BG_MIP_BIAS = 6;

const ACES_INPUT_MAT = [
  [0.59719, 0.35458, 0.04823],
  [0.07600, 0.90834, 0.01566],
  [0.02840, 0.13383, 0.83777],
];
const ACES_OUTPUT_MAT = [
  [1.60475, -0.53108, -0.07367],
  [-0.10208, 1.10813, -0.00605],
  [-0.00327, -0.07276, 1.07602],
];
function invert3(m) {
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
const ACES_INPUT_INV = invert3(ACES_INPUT_MAT);
const ACES_OUTPUT_INV = invert3(ACES_OUTPUT_MAT);
const mul3 = (m, v) => [
  m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
  m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
  m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
];
const ACES_LIN_MAX = 0.97;
const ACES_RRT_MAX = 0.99;

function srgbToLinear1(s) {
  const c = Math.max(0, Math.min(1, s));
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
function linearToSrgb1(c) {
  const cl = Math.max(0, c);
  return cl <= 0.0031308 ? cl * 12.92 : Math.pow(Math.max(cl, 0.0031308), 0.41666) * 1.055 - 0.055;
}
function rrtAndOdtFit1(v) {
  return (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.4329510) + 0.238081);
}
function inverseRrtAndOdtFit1(y) {
  const a = 1 - 0.983729 * y;
  const b = 0.0245786 - 0.4329510 * y;
  const c = -(0.000090537 + 0.238081 * y);
  return (-b + Math.sqrt(Math.max(0, b * b - 4 * a * c))) / (2 * a);
}

/**
 * Forward replica of the PostFx composite (public/js/post-fx.js) without bloom:
 * exposure, ACES input matrix, RRT/ODT fit, output matrix, clamp, linear -> sRGB.
 * @param {number[]} hdr linear HDR rgb
 * @param {number} [exposure=1.2]
 * @returns {number[]} sRGB [0,1]
 */
export function acesCompositeForward(hdr, exposure = 1.2) {
  const k = exposure / 0.6;
  const c = mul3(ACES_INPUT_MAT, [hdr[0] * k, hdr[1] * k, hdr[2] * k]).map(rrtAndOdtFit1);
  return mul3(ACES_OUTPUT_MAT, c).map((x) => linearToSrgb1(Math.max(0, Math.min(1, x))));
}

/**
 * HDR linear value that the PostFx composite maps back to the given sRGB texel, so the painting keeps its
 * painted brightness under ACES. Colours ACES cannot reach (rare, very saturated cyans) are desaturated
 * toward their grey in HDR space instead of being clipped per channel. Mirrored by GLSL megaInverseAces.
 * @param {number[]} srgb raw sRGB [0,1]
 * @param {number} [exposure=1.2]
 * @returns {number[]} linear HDR rgb (>= 0)
 */
export function inverseAcesComposite(srgb, exposure = 1.2) {
  const lin = srgb.map((s) => Math.min(ACES_LIN_MAX, srgbToLinear1(s)));
  const v = mul3(ACES_OUTPUT_INV, lin).map((y) => inverseRrtAndOdtFit1(Math.max(0, Math.min(ACES_RRT_MAX, y))));
  const c = mul3(ACES_INPUT_INV, v);
  const m = (c[0] + c[1] + c[2]) / 3;
  let t = 1;
  for (let i = 0; i < 3; i++) {
    if (c[i] < 0) t = Math.min(t, m / Math.max(1e-6, m - c[i]));
  }
  const k = exposure / 0.6;
  return c.map((x) => Math.max(0, m + (x - m) * t) / k);
}

/**
 * Orthonormal image basis in backdrop-root space: C = core direction, U = world up (+Z) brought into root
 * space and orthogonalized against C, R = C x U (screen right when looking toward C with up U).
 * @param {THREE.Vector3} cDir root-local core direction
 * @param {THREE.Quaternion} rootQuat current root quaternion
 * @param {{C?: THREE.Vector3, R?: THREE.Vector3, U?: THREE.Vector3}} [out]
 */
export function computeMegaBasis(cDir, rootQuat, out = {}) {
  const C = (out.C || new THREE.Vector3()).copy(cDir).normalize();
  const inv = new THREE.Quaternion().copy(rootQuat).invert();
  const U = (out.U || new THREE.Vector3()).set(0, 0, 1).applyQuaternion(inv);
  U.addScaledVector(C, -U.dot(C));
  if (U.lengthSq() < 1e-8) {
    U.set(0, 1, 0).applyQuaternion(inv);
    U.addScaledVector(C, -U.dot(C));
  }
  U.normalize();
  const R = (out.R || new THREE.Vector3()).crossVectors(C, U).normalize();
  return { C, R, U };
}

/**
 * JS replica of GLSL megaUvTheta: azimuthal equidistant projection about C.
 * @returns {{u: number, v: number, theta: number}}
 */
export function megaDirToUv(dir, basis) {
  const len = Math.hypot(dir.x, dir.y, dir.z) || 1;
  const dx = dir.x / len;
  const dy = dir.y / len;
  const dz = dir.z / len;
  const { C, R, U } = basis;
  const theta = Math.acos(Math.max(-1, Math.min(1, dx * C.x + dy * C.y + dz * C.z)));
  const tx = dx * R.x + dy * R.y + dz * R.z;
  const ty = dx * U.x + dy * U.y + dz * U.z;
  const tl = Math.hypot(tx, ty);
  const px = tl > 1e-6 ? tx * theta / tl : 0;
  const py = tl > 1e-6 ? ty * theta / tl : 0;
  return { u: MEGA_CORE_UV.u + px / MEGA_SPAN_X, v: MEGA_CORE_UV.v + py / MEGA_SPAN_Y, theta };
}

/** Inverse of megaDirToUv: sky direction (root-local) for an image uv. */
export function megaUvToDir(u, v, basis) {
  const px = (u - MEGA_CORE_UV.u) * MEGA_SPAN_X;
  const py = (v - MEGA_CORE_UV.v) * MEGA_SPAN_Y;
  const theta = Math.hypot(px, py);
  const { C, R, U } = basis;
  if (theta < 1e-9) return C.clone();
  const s = Math.sin(theta) / theta;
  return new THREE.Vector3()
    .copy(C).multiplyScalar(Math.cos(theta))
    .addScaledVector(R, px * s)
    .addScaledVector(U, py * s)
    .normalize();
}

function smoothstep1(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Image-border and back-side fade (GLSL megaFrame). */
export function megaFrameWeight(u, v, theta) {
  const e = Math.min(u, 1 - u, v, 1 - v);
  return smoothstep1(0, MEGA_FRAME_FEATHER, e) * (1 - smoothstep1(MEGA_THETA_FADE.start, MEGA_THETA_FADE.end, theta));
}

/** Normalized ellipse radius of an image uv (GLSL megaEllipseR); <= 1 is fully inside. */
export function megaEllipseRadius(u, v) {
  const e = MEGA_MASK_ELLIPSE;
  const a = e.angleDeg * Math.PI / 180;
  const dx = u - e.cx;
  const dy = ((1 - v) - e.cy) * MEGA_IMAGE_ASPECT;
  const q1 = dx * Math.cos(a) + dy * Math.sin(a);
  const q2 = -dx * Math.sin(a) + dy * Math.cos(a);
  return Math.hypot(q1 / e.a, q2 / e.b);
}

/** Structure mask (GLSL megaStructureMask): 1 inside the ellipse, feathered, times the frame weight. */
export function megaStructureMask(u, v, theta) {
  const r = megaEllipseRadius(u, v);
  return (1 - smoothstep1(1, 1 + MEGA_MASK_ELLIPSE.feather, r)) * megaFrameWeight(u, v, theta);
}

const glslF = (x) => Number(x).toFixed(8);
const glslMat3 = (m) => `mat3(vec3(${glslF(m[0][0])}, ${glslF(m[1][0])}, ${glslF(m[2][0])}), `
  + `vec3(${glslF(m[0][1])}, ${glslF(m[1][1])}, ${glslF(m[2][1])}), `
  + `vec3(${glslF(m[0][2])}, ${glslF(m[1][2])}, ${glslF(m[2][2])}))`;

/** Shared mapping + mask GLSL (sky dome fragment shaders and deep-star vertex shader). */
const GLSL_MEGA_MAP = `
uniform vec3 uMegaC;
uniform vec3 uMegaR;
uniform vec3 uMegaU;
vec3 megaUvTheta(vec3 d) {
  vec3 dn = normalize(d);
  float theta = acos(clamp(dot(dn, uMegaC), -1.0, 1.0));
  vec2 t = vec2(dot(dn, uMegaR), dot(dn, uMegaU));
  float tl = length(t);
  vec2 p = tl > 1e-6 ? t * (theta / tl) : vec2(0.0);
  return vec3(${glslF(MEGA_CORE_UV.u)} + p.x / ${glslF(MEGA_SPAN_X)}, ${glslF(MEGA_CORE_UV.v)} + p.y / ${glslF(MEGA_SPAN_Y)}, theta);
}
float megaFrame(vec3 uvt) {
  float e = min(min(uvt.x, 1.0 - uvt.x), min(uvt.y, 1.0 - uvt.y));
  return smoothstep(0.0, ${glslF(MEGA_FRAME_FEATHER)}, e) * (1.0 - smoothstep(${glslF(MEGA_THETA_FADE.start)}, ${glslF(MEGA_THETA_FADE.end)}, uvt.z));
}
float megaEllipseR(vec3 uvt) {
  float dx = uvt.x - ${glslF(MEGA_MASK_ELLIPSE.cx)};
  float dy = ((1.0 - uvt.y) - ${glslF(MEGA_MASK_ELLIPSE.cy)}) * ${glslF(MEGA_IMAGE_ASPECT)};
  float ca = ${glslF(Math.cos(MEGA_MASK_ELLIPSE.angleDeg * Math.PI / 180))};
  float sa = ${glslF(Math.sin(MEGA_MASK_ELLIPSE.angleDeg * Math.PI / 180))};
  float q1 = (dx * ca + dy * sa) / ${glslF(MEGA_MASK_ELLIPSE.a)};
  float q2 = (dy * ca - dx * sa) / ${glslF(MEGA_MASK_ELLIPSE.b)};
  return length(vec2(q1, q2));
}
float megaStructureMask(vec3 uvt) {
  return (1.0 - smoothstep(1.0, ${glslF(1 + MEGA_MASK_ELLIPSE.feather)}, megaEllipseR(uvt))) * megaFrame(uvt);
}
`;

/** Animation overlay GLSL (pulses, running lights, ship traffic); see public/js/megastructure-anim.js. */
export const GLSL_MEGA_ANIM = buildMegaAnimGlsl(glslF);

/**
 * Sky-dome composite (needs uMegaTex, uMegaReady, uExposure, uLinearize, uIntensity and GLSL_MEGA_MAP).
 * sky = procedural sky after its 0.21 clamp, before uIntensity. Returns the final fragment colour.
 */
const GLSL_MEGA_COMPOSITE = `
${GLSL_MEGA_ANIM}
uniform sampler2D uMegaTex;
uniform float uMegaReady;
uniform float uExposure;
vec3 megaSrgbToLinear(vec3 s) {
  vec3 c = clamp(s, 0.0, 1.0);
  vec3 hi = pow(clamp((c + vec3(0.055)) / 1.055, 1e-4, 1.0), vec3(2.4));
  return mix(hi, c / 12.92, vec3(lessThanEqual(c, vec3(0.04045))));
}
vec3 megaInverseAces(vec3 srgb, float exposure) {
  vec3 lin = min(megaSrgbToLinear(srgb), vec3(${glslF(ACES_LIN_MAX)}));
  vec3 y = clamp(${glslMat3(ACES_OUTPUT_INV)} * lin, 0.0, ${glslF(ACES_RRT_MAX)});
  vec3 qa = vec3(1.0) - 0.983729 * y;
  vec3 qb = vec3(0.0245786) - 0.4329510 * y;
  vec3 qc = -(vec3(0.000090537) + 0.238081 * y);
  vec3 v = (-qb + sqrt(max(vec3(0.0), qb * qb - 4.0 * qa * qc))) / (2.0 * qa);
  vec3 c = ${glslMat3(ACES_INPUT_INV)} * v;
  float m = (c.r + c.g + c.b) / 3.0;
  vec3 tv = mix(vec3(1.0), vec3(m) / max(vec3(1e-6), vec3(m) - c), vec3(lessThan(c, vec3(0.0))));
  float t = min(tv.r, min(tv.g, tv.b));
  return max(vec3(m) + (c - vec3(m)) * t, vec3(0.0)) / (exposure / 0.6);
}
vec3 megaComposite(vec3 dir, vec3 sky) {
  vec3 skyD = sky * uIntensity;
  vec3 uvt = megaUvTheta(dir);
  vec3 img = texture2D(uMegaTex, uvt.xy).rgb;
  float frame = megaFrame(uvt) * uMegaReady;
  float ell = 1.0 - smoothstep(1.0, ${glslF(1 + MEGA_MASK_ELLIPSE.feather)}, megaEllipseR(uvt));
  float m = ell * frame;
  float s = frame - m;
  // Feather-band grade: remove the painting's low-frequency background (navy wash, nebula) so only its
  // stars add over the procedural sky; never applied inside the ellipse (ell = 1 there).
  vec3 localBg = texture2D(uMegaTex, uvt.xy, ${glslF(MEGA_BG_MIP_BIAS)}).rgb;
  vec3 imgG = max(img - (1.0 - ell) * max(localBg, vec3(${glslF(MEGA_IMAGE_BG[0])}, ${glslF(MEGA_IMAGE_BG[1])}, ${glslF(MEGA_IMAGE_BG[2])})), vec3(0.0));
  vec3 stars = max(imgG - skyD, vec3(0.0));
  // Emissive animation overlay, only evaluated over the structure and weighted by the mask.
  vec3 animE = vec3(0.0);
  bool anim = uMegaAnimOn > 0.5 && m > 0.001;
  if (anim) animE = megaAnimEmission(uvt.xy, uLinearize) * m;
  if (uLinearize > 0.5) {
    vec3 skyLin = pow(clamp(skyD, 1e-4, 1.0), vec3(2.2));
    vec3 zeroHdr = megaInverseAces(vec3(0.0), uExposure);
    vec3 imgHdr = m * megaInverseAces(img, uExposure)
      + s * max(megaInverseAces(stars, uExposure) - zeroHdr, vec3(0.0));
    return (1.0 - m) * skyLin + imgHdr + animE;
  }
  vec3 disp = (1.0 - m) * skyD + m * img + s * stars;
  if (anim) disp = min(disp + animE, vec3(1.0));
  return disp;
}
`;

export class CosmicBackdrop {
  /**
   * @param {{ pixelRatio?: number }} [options={}]
   */
  constructor({ pixelRatio = 1 } = {}) {
    this.time = 0;
    this.viewMode = 'horizon';
    this.intensity = 1.0;
    this.visible = true;
    this._disposed = false;
    this._envPMREM = null;
    this._envBakeFailed = false;
    this._linearOutput = false;
    this._exposure = 1.2;
    this.variant = 'black_hole';
    this._megaTexture = null;
    this._megaLoading = false;
    this._megaLoadFailed = false;
    /** Megastructure animation clock (seconds, double precision) and its debug time scale (?megaTimeScale=). */
    this._megaAnimTime = 0;
    this._megaTimeScale = 1;
    this._megaTraffic = null;
    this.pixelRatio = Math.max(0.5, Math.min(3, Number.isFinite(pixelRatio) ? pixelRatio : 1));

    this.spec = createTidalStreamSpec();
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(45, 16 / 9, 1, BACKDROP_CAMERA_FAR);
    this.camera.position.set(0, 0, 0);

    this.root = new THREE.Group();
    this.root.name = 'cosmicBackdropRoot';
    this.scene.add(this.root);

    this.skyAnchor = new THREE.Group();
    this.skyAnchor.name = 'cosmicSkyAnchor';
    this.scene.add(this.skyAnchor);

    this._shaderMaterials = [];
    this._disposables = [];

    // Scratch allocations for zero-GC update(dt) and syncCamera(sourceCamera)
    this._specNeutralCam = new THREE.Vector3(0, -1975, 3420);
    this._horizonNeutralCam = new THREE.Vector3(0, 0, 0);
    this._tmpCamLocal = new THREE.Vector3();
    this._tmpBhWorld = new THREE.Vector3();
    this._tmpAxisX = new THREE.Vector3();
    this._tmpAxisY = new THREE.Vector3();
    this._tmpAxisZ = new THREE.Vector3();
    this._tmpQuatB = new THREE.Quaternion();
    this._tmpBasis = new THREE.Matrix4();
    this._bhQuatInv = this.spec.bhQuat.clone().invert();
    this._tmpCamBhLocal = new THREE.Vector3();

    this._tmpVecA = new THREE.Vector3();
    this._tmpVecB = new THREE.Vector3();
    this._tmpVecC = new THREE.Vector3();
    this._tmpQuat = new THREE.Quaternion();
    this._tmpMat4 = new THREE.Matrix4();
    this._tmpScale = new THREE.Vector3();
    this._sampleOut = {
      pos: new THREE.Vector3(),
      tangent: new THREE.Vector3(),
      normal: new THREE.Vector3(),
      binormal: new THREE.Vector3(),
      width: 0,
      heat: 0,
      diskBlend: 0,
    };

    this._horizonQuat = computeBackdropBasisQuaternion(
      new THREE.Vector3(0.50, 0.84, 0.22),
      new THREE.Vector3(0, 0, 1),
    );
    this._spectatorQuat = computeBackdropBasisQuaternion(
      new THREE.Vector3(0.05, 0.56, -0.827),
      new THREE.Vector3(0, 0.866, 0.5),
    );

    const bhRoot = bhRootPosition(this.spec, new THREE.Vector3());
    this._bhAngR = Math.asin(Math.min(0.99, (BACKDROP_BH_RADIUS * BACKDROP_PHENOMENON_SCALE) / bhRoot.length()));
    const bhDir = bhRoot.normalize();
    this._bhDir = bhDir;

    // Uniform objects shared by every sky-dome material and the deep stars (megastructure variant).
    this._megaBasis = { C: new THREE.Vector3(), R: new THREE.Vector3(), U: new THREE.Vector3() };
    this._megaUniforms = {
      uMegaOn: { value: 0.0 },
      uMegaReady: { value: 0.0 },
      uMegaTex: { value: null },
      uMegaC: { value: this._megaBasis.C },
      uMegaR: { value: this._megaBasis.R },
      uMegaU: { value: this._megaBasis.U },
      uWarmGlow: { value: 1.0 },
      uExposure: { value: this._exposure },
      ...this._createMegaAnimUniforms(),
    };

    this._buildSkyDome(bhDir);
    this._buildDeepStars(bhDir);
    this._buildPhenomenonGroup();

    this.setViewMode('horizon');
    this.update(0);
  }

  /** Uniforms of the megastructure animation overlay (static pulse / light tables filled once). */
  _createMegaAnimUniforms() {
    const hi = MEGA_RING_HOMOGRAPHY_INV;
    const hinv = new THREE.Matrix3().set(
      hi[0][0], hi[0][1], hi[0][2],
      hi[1][0], hi[1][1], hi[1][2],
      hi[2][0], hi[2][1], hi[2][2],
    );
    const spokes = buildMegaSpokePulses().map(
      (sp) => new THREE.Vector4(Math.cos(sp.angle), Math.sin(sp.angle), sp.period, sp.phase),
    );
    const rings = buildMegaRingPulses();
    const ringA = rings.map((rp) => new THREE.Vector4(rp.radius, rp.period, rp.phase, rp.omega));
    const ringB = rings.map((rp) => new THREE.Vector4(rp.travel, 0, rp.startAngle, rp.stepAngle));
    const lights = packMegaLights().map((l) => new THREE.Vector4(l[0], l[1], l[2], l[3]));
    const shipA = [];
    const shipB = [];
    for (let i = 0; i < MEGA_MAX_SHIPS; i++) {
      shipA.push(new THREE.Vector4(0, 0, 1, 0));
      shipB.push(new THREE.Vector4(0, 0, 0, 0));
    }
    return {
      uMegaAnimOn: { value: 0.0 },
      uMegaAnimT: { value: 0.0 },
      uMegaHinv: { value: hinv },
      uMegaSpoke: { value: spokes },
      uMegaRingPulseA: { value: ringA },
      uMegaRingPulseB: { value: ringB },
      uMegaLight: { value: lights },
      uMegaShipA: { value: shipA },
      uMegaShipB: { value: shipB },
    };
  }

  /**
   * Debug multiplier of the megastructure animation clock (?megaTimeScale=, clamped 0..600).
   * @param {number} scale
   */
  setMegaTimeScale(scale) {
    const s = Number(scale);
    this._megaTimeScale = Number.isFinite(s) ? Math.max(0, Math.min(600, s)) : 1;
    return this._megaTimeScale;
  }

  /** Megastructure animation clock in seconds. */
  get megaAnimTime() {
    return this._megaAnimTime;
  }

  /**
   * Sets the megastructure animation clock (previews / tests) and refreshes the overlay uniforms.
   * @param {number} seconds
   */
  setMegaAnimTime(seconds) {
    this._megaAnimTime = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
    this._updateMegaAnimation(0);
  }

  /** True when the overlay is drawn: megastructure variant with its painting loaded. */
  get isMegaAnimActive() {
    return this.variant === 'megastructure' && this._megaUniforms.uMegaReady.value > 0.5 && !this._disposed;
  }

  /**
   * Advances the megastructure clock and uploads the wrapped pulse/light time and CPU ship positions.
   * Does nothing (and turns the overlay off) unless the megastructure is active.
   * @param {number} dt seconds (already clamped by update)
   */
  _updateMegaAnimation(dt) {
    const u = this._megaUniforms;
    if (!this.isMegaAnimActive) {
      u.uMegaAnimOn.value = 0.0;
      return false;
    }
    this._megaAnimTime += dt * this._megaTimeScale;
    u.uMegaAnimOn.value = 1.0;
    u.uMegaAnimT.value = megaWrapTime(this._megaAnimTime);
    if (!this._megaTraffic) this._megaTraffic = new MegaTraffic({ spanX: MEGA_SPAN_X, maskRadius: megaEllipseRadius });
    const ships = this._megaTraffic.update(this._megaAnimTime);
    const A = u.uMegaShipA.value;
    const B = u.uMegaShipB.value;
    for (let i = 0; i < MEGA_MAX_SHIPS; i++) {
      const s = ships[i];
      if (s) {
        A[i].set(s.x, 1 - s.y, s.hx, s.hy);
        B[i].set(s.alpha, s.length, s.width, 0);
      } else {
        B[i].set(0, 0, 0, 0);
      }
    }
    return true;
  }

  _trackShader(mat) {
    this._shaderMaterials.push(mat);
    this._disposables.push(mat);
    return mat;
  }

  _trackGeo(geo) {
    this._disposables.push(geo);
    return geo;
  }

  _buildSkyDome(bhDir) {
    const geo = this._trackGeo(new THREE.SphereGeometry(1400, 32, 20));
    const mat = this._trackShader(new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uIntensity: { value: this.intensity },
        uBhDir: { value: bhDir.clone() },
        uLinearize: { value: this._linearOutput ? 1.0 : 0.0 },
        ...this._megaUniforms,
      },
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      transparent: false,
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        precision highp float;
        uniform float uTime;
        uniform float uIntensity;
        uniform vec3 uBhDir;
        uniform float uLinearize;
        uniform float uMegaOn;
        uniform float uWarmGlow;
        varying vec3 vDir;
        ${GLSL_NOISE_3D}
        ${GLSL_SKY_BASE}
        ${GLSL_SKY_WARM_GLOW}
        ${GLSL_MEGA_MAP}
        ${GLSL_MEGA_COMPOSITE}
        void main() {
          vec3 dir = normalize(vDir);
          vec3 col = skyBase(dir, uTime * 0.002) + warmGlow(dir, uBhDir) * uWarmGlow;
          col = min(col, vec3(0.21));
          if (uMegaOn > 0.5) {
            gl_FragColor = vec4(megaComposite(dir, col), 1.0);
            return;
          }
          vec3 outCol = col * uIntensity;
          if (uLinearize > 0.5) {
            outCol.r = pow(max(1e-4, outCol.r), 2.2);
            outCol.g = pow(max(1e-4, outCol.g), 2.2);
            outCol.b = pow(max(1e-4, outCol.b), 2.2);
          }
          gl_FragColor = vec4(outCol, 1.0);
        }
      `,
    }));

    this._skyProceduralMaterial = mat;
    this.skyDome = new THREE.Mesh(geo, mat);
    this.skyDome.name = 'cosmicSkyDome';
    this.skyDome.renderOrder = -100;
    this.skyDome.frustumCulled = false;
    this.skyAnchor.add(this.skyDome);
  }

  /** True once the sky dome samples the baked cube map instead of evaluating noise per pixel. */
  get isSkyBaked() {
    return Boolean(this._skyCubeRT);
  }

  _untrackShader(mat) {
    let i = this._shaderMaterials.indexOf(mat);
    if (i >= 0) this._shaderMaterials.splice(i, 1);
    i = this._disposables.indexOf(mat);
    if (i >= 0) this._disposables.splice(i, 1);
  }

  /**
   * Bakes the procedural sky (everything except the live black-hole glow) once into a cube render target
   * and swaps the dome to a cheap cube-sampling material. Idempotent. Returns true when baked.
   * The only visual difference from the per-pixel version is that the imperceptible uTime * 0.002 drift of
   * the first noise layer is frozen at time 0, plus RGBA8 quantization (hidden by a sub-LSB dither).
   * Fake / headless renderers lacking what CubeCamera needs keep the procedural material.
   * @param {object} renderer WebGLRenderer
   * @returns {boolean}
   */
  ensureSkyBaked(renderer) {
    if (this._disposed || !this.skyDome) return false;
    if (this._skyCubeRT) return true;
    if (this._skyBakeFailed) return false;
    if (
      !renderer
      || typeof renderer.render !== 'function'
      || typeof renderer.setRenderTarget !== 'function'
      || typeof renderer.getRenderTarget !== 'function'
      || !renderer.xr
      || typeof THREE.WebGLCubeRenderTarget !== 'function'
      || typeof THREE.CubeCamera !== 'function'
    ) {
      return false;
    }

    let cubeRT = null;
    let bakeGeo = null;
    let bakeMat = null;
    const prevAutoClear = renderer.autoClear;
    try {
      cubeRT = new THREE.WebGLCubeRenderTarget(SKY_CUBE_FACE_SIZE, {
        type: THREE.UnsignedByteType,
        format: THREE.RGBAFormat,
        generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter,
        magFilter: THREE.LinearFilter,
      });
      cubeRT.texture.colorSpace = THREE.NoColorSpace;

      bakeGeo = new THREE.SphereGeometry(1400, 32, 20);
      bakeMat = new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        depthTest: false,
        transparent: false,
        vertexShader: `
          varying vec3 vDir;
          void main() {
            vDir = normalize(position);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          precision highp float;
          varying vec3 vDir;
          ${GLSL_NOISE_3D}
          ${GLSL_SKY_BASE}
          void main() {
            vec3 dir = normalize(vDir);
            vec3 base = min(skyBase(dir, 0.0), vec3(0.21));
            gl_FragColor = vec4(base / 0.21, 1.0);
          }
        `,
      });
      const bakeScene = new THREE.Scene();
      const bakeMesh = new THREE.Mesh(bakeGeo, bakeMat);
      bakeMesh.frustumCulled = false;
      bakeScene.add(bakeMesh);

      const cubeCamera = new THREE.CubeCamera(1, BACKDROP_CAMERA_FAR, cubeRT);
      renderer.autoClear = true;
      cubeCamera.update(renderer, bakeScene); // restores the previous render target itself
      renderer.autoClear = prevAutoClear;
      bakeScene.remove(bakeMesh);
      bakeGeo.dispose();
      bakeMat.dispose();
      bakeGeo = null;
      bakeMat = null;

      const old = this.skyDome.material;
      const readMat = this._trackShader(new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uIntensity: { value: this.intensity },
          uBhDir: { value: (old.uniforms.uBhDir?.value ?? this._bhDir).clone() },
          uSky: { value: cubeRT.texture },
          uLinearize: { value: this._linearOutput ? 1.0 : 0.0 },
          ...this._megaUniforms,
        },
        side: THREE.BackSide,
        depthWrite: false,
        depthTest: false,
        transparent: false,
        vertexShader: old.vertexShader,
        fragmentShader: `
          precision highp float;
          uniform float uTime;
          uniform float uIntensity;
          uniform vec3 uBhDir;
          uniform samplerCube uSky;
          uniform float uLinearize;
          uniform float uMegaOn;
          uniform float uWarmGlow;
          varying vec3 vDir;
          ${GLSL_SKY_WARM_GLOW}
          ${GLSL_MEGA_MAP}
          ${GLSL_MEGA_COMPOSITE}
          void main() {
            vec3 dir = normalize(vDir);
            float dither = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
            vec3 col = textureCube(uSky, dir).rgb * 0.21 + vec3(dither * 0.21 / 255.0);
            col = min(col + warmGlow(dir, uBhDir) * uWarmGlow, vec3(0.21));
            if (uMegaOn > 0.5) {
              gl_FragColor = vec4(megaComposite(dir, col), 1.0);
              return;
            }
            vec3 outCol = col * uIntensity;
            if (uLinearize > 0.5) {
              outCol.r = pow(max(1e-4, outCol.r), 2.2);
              outCol.g = pow(max(1e-4, outCol.g), 2.2);
              outCol.b = pow(max(1e-4, outCol.b), 2.2);
            }
            gl_FragColor = vec4(outCol, 1.0);
          }
        `,
      }));
      this._skyCubeRT = cubeRT;
      this._skyReadMaterial = readMat;
      this.skyDome.material = readMat;
      return true;
    } catch (err) {
      renderer.autoClear = prevAutoClear;
      bakeGeo?.dispose?.();
      bakeMat?.dispose?.();
      cubeRT?.dispose?.();
      this._skyCubeRT = null;
      this._skyBakeFailed = true;
      return false;
    }
  }

  /**
   * Drops the baked cube (e.g. after a WebGL context restore) and returns to the procedural dome;
   * the next ensureSkyBaked() re-bakes.
   */
  invalidateSkyBake() {
    if (this._disposed) return;
    if (this._skyProceduralMaterial && this.skyDome) {
      const bhDir = this.skyDome.material?.uniforms?.uBhDir?.value;
      if (bhDir) this._skyProceduralMaterial.uniforms.uBhDir.value.copy(bhDir);
      this.skyDome.material = this._skyProceduralMaterial;
    }
    if (this._skyReadMaterial) {
      this._untrackShader(this._skyReadMaterial);
      this._skyReadMaterial.dispose();
      this._skyReadMaterial = null;
    }
    if (this._skyCubeRT) {
      this._skyCubeRT.dispose();
      this._skyCubeRT = null;
    }
    this._skyBakeFailed = false;
  }

  /**
   * Switches skyDome output between legacy sRGB-encoded values and linear-HDR values
   * (used when PostFx composites with ACES + linear-to-sRGB).
   * @param {boolean} enabled
   * @param {number} [exposure=1.2] PostFx tone-mapping exposure (used to invert ACES for the megastructure image)
   */
  setLinearOutput(enabled, exposure = 1.2) {
    this._linearOutput = Boolean(enabled);
    if (Number.isFinite(exposure) && exposure > 0) {
      this._exposure = exposure;
      this._megaUniforms.uExposure.value = exposure;
    }
    const val = this._linearOutput ? 1.0 : 0.0;
    if (this.skyDome?.material?.uniforms?.uLinearize) {
      this.skyDome.material.uniforms.uLinearize.value = val;
    }
    if (this._skyProceduralMaterial?.uniforms?.uLinearize) {
      this._skyProceduralMaterial.uniforms.uLinearize.value = val;
    }
  }

  /** True once a PMREM IBL environment cubemap has been baked from the cosmic sky. */
  get isEnvBaked() {
    return Boolean(this._envPMREM);
  }

  /** Prefiltered PMREM environment texture for scene IBL, or null when unbaked. */
  get envTexture() {
    return this._envPMREM?.texture ?? null;
  }

  /**
   * Bakes a dedicated HDR cosmic environment cubemap via PMREMGenerator for metallic hull IBL.
   * Safe no-op returning null on fake/headless renderers missing WebGL/PMREM capabilities.
   * @param {object} renderer WebGLRenderer
   * @returns {object|null} PMREM texture or null
   */
  ensureEnvironmentBaked(renderer) {
    if (this._disposed || this._envBakeFailed) return null;
    if (this._envPMREM) return this._envPMREM.texture;
    if (
      !renderer
      || typeof renderer.render !== 'function'
      || typeof renderer.setRenderTarget !== 'function'
      || typeof renderer.getRenderTarget !== 'function'
      || typeof renderer.getClearColor !== 'function'
      || !renderer.xr
      || !renderer.capabilities
      || typeof THREE.PMREMGenerator !== 'function'
    ) {
      return null;
    }

    let pmrem = null;
    let bakeGeo = null;
    let bakeMat = null;
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    try {
      const envScene = new THREE.Scene();
      bakeGeo = new THREE.SphereGeometry(50, 32, 20);
      bakeMat = new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        depthTest: false,
        transparent: false,
        uniforms: {
          uBhDir: { value: this._bhDir.clone() },
          uMega: { value: this.variant === 'megastructure' ? 1.0 : 0.0 },
        },
        vertexShader: `
          varying vec3 vDir;
          void main() {
            vDir = normalize(position);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          precision highp float;
          uniform vec3 uBhDir;
          uniform float uMega;
          varying vec3 vDir;
          ${GLSL_NOISE_3D}
          ${GLSL_SKY_BASE}
          ${GLSL_SKY_WARM_GLOW}
          void main() {
            vec3 dir = normalize(vDir);
            vec3 bhD = normalize(uBhDir);
            vec3 base = skyBase(dir, 0.0) * 1.45;
            if (uMega > 0.5) {
              // Megastructure: cool cyan core lobe toward the station plus a dim grey-blue broad fill.
              float coreDot = max(0.0, dot(dir, bhD));
              vec3 coreLobe = vec3(0.35, 0.70, 1.0) * pow(max(1e-4, coreDot), 18.0) * 1.6;
              vec3 coreHalo = vec3(0.30, 0.48, 0.70) * pow(max(1e-4, coreDot), 3.0) * 0.18;
              vec3 fill = vec3(0.060, 0.072, 0.095) * (0.6 + 0.4 * coreDot);
              gl_FragColor = vec4(base + coreLobe + coreHalo + fill, 1.0);
              return;
            }
            vec3 warm = warmGlow(dir, bhD) * 3.2;
            float bhDot = max(0.0, dot(dir, bhD));
            vec3 accSpec = vec3(1.0, 0.56, 0.16) * pow(max(0.0001, bhDot), 18.0) * 2.4;
            vec3 coolDir = normalize(-bhD * 0.65 + vec3(0.30, 0.60, 0.40));
            float coolDot = max(0.0, dot(dir, coolDir));
            vec3 coolRim = vec3(0.14, 0.34, 0.68) * pow(max(0.0001, coolDot), 5.0) * 0.9;
            gl_FragColor = vec4(base + warm + accSpec + coolRim, 1.0);
          }
        `,
      });
      const envMesh = new THREE.Mesh(bakeGeo, bakeMat);
      envMesh.quaternion.copy(this._horizonQuat);
      envMesh.frustumCulled = false;
      envScene.add(envMesh);

      pmrem = new THREE.PMREMGenerator(renderer);
      this._envPMREM = pmrem.fromScene(envScene, 0.018, 0.1, 100, { size: 256 });
      return this._envPMREM.texture;
    } catch {
      this._envPMREM?.dispose?.();
      this._envPMREM = null;
      this._envBakeFailed = true;
      return null;
    } finally {
      renderer.autoClear = prevAutoClear;
      renderer.setRenderTarget(prevTarget);
      pmrem?.dispose?.();
      bakeGeo?.dispose?.();
      bakeMat?.dispose?.();
    }
  }

  /**
   * Releases the baked PMREM environment texture (e.g. after WebGL context loss)
   * so the next ensureEnvironmentBaked() call re-bakes.
   */
  invalidateEnvironmentBake() {
    this._envPMREM?.dispose?.();
    this._envPMREM = null;
    this._envBakeFailed = false;
  }

  _buildDeepStars(bhDir) {
    const rng = createBackdropPrng(902107);
    const positions = new Float32Array(BACKDROP_STAR_COUNT * 3);
    const colors = new Float32Array(BACKDROP_STAR_COUNT * 3);
    const sizes = new Float32Array(BACKDROP_STAR_COUNT);
    const phases = new Float32Array(BACKDROP_STAR_COUNT);

    const galPole = new THREE.Vector3(0.28, 0.88, -0.38).normalize();
    const galU = new THREE.Vector3(1, 0, 0).cross(galPole);
    if (galU.lengthSq() < 1e-6) galU.set(0, 0, 1).cross(galPole);
    galU.normalize();
    const galV = new THREE.Vector3().crossVectors(galPole, galU).normalize();

    const galacticCount = Math.floor(BACKDROP_STAR_COUNT * 0.35);
    const radius = 1250;
    for (let i = 0; i < BACKDROP_STAR_COUNT; i++) {
      if (i < galacticCount) {
        const phi = rng() * Math.PI * 2;
        const zGal = (rng() * 2 - 1) * (0.04 + rng() * 0.34);
        const rxy = Math.sqrt(Math.max(0, 1 - zGal * zGal));
        const cx = rxy * Math.cos(phi);
        const cy = rxy * Math.sin(phi);
        positions[i * 3] = radius * (galU.x * cx + galV.x * cy + galPole.x * zGal);
        positions[i * 3 + 1] = radius * (galU.y * cx + galV.y * cy + galPole.y * zGal);
        positions[i * 3 + 2] = radius * (galU.z * cx + galV.z * cy + galPole.z * zGal);
      } else {
        const z = rng() * 2 - 1;
        const phi = rng() * Math.PI * 2;
        const rxy = Math.sqrt(Math.max(0, 1 - z * z));
        positions[i * 3] = radius * rxy * Math.cos(phi);
        positions[i * 3 + 1] = radius * rxy * Math.sin(phi);
        positions[i * 3 + 2] = radius * z;
      }

      const tint = rng();
      if (tint > 0.84) {
        colors[i * 3] = 0.62;
        colors[i * 3 + 1] = 0.84;
        colors[i * 3 + 2] = 1.0;
      } else if (tint > 0.68) {
        colors[i * 3] = 1.0;
        colors[i * 3 + 1] = 0.82;
        colors[i * 3 + 2] = 0.58;
      } else {
        colors[i * 3] = 0.93;
        colors[i * 3 + 1] = 0.95;
        colors[i * 3 + 2] = 1.0;
      }

      sizes[i] = 1.4 + Math.pow(rng(), 2.2) * 3.4;
      phases[i] = rng() * Math.PI * 2;
    }

    const geo = this._trackGeo(new THREE.BufferGeometry());
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));

    const mat = this._trackShader(new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uIntensity: { value: this.intensity },
        uPixelRatio: { value: this.pixelRatio },
        uBhDir: { value: bhDir.clone() },
        uBhAngR: { value: this._bhAngR },
        uLensing: { value: 1.0 },
        uMegaOn: this._megaUniforms.uMegaOn,
        uMegaReady: this._megaUniforms.uMegaReady,
        uMegaC: this._megaUniforms.uMegaC,
        uMegaR: this._megaUniforms.uMegaR,
        uMegaU: this._megaUniforms.uMegaU,
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      vertexShader: `
        attribute vec3 color;
        attribute float aSize;
        attribute float aPhase;
        uniform float uPixelRatio;
        uniform vec3 uBhDir;
        uniform float uBhAngR;
        uniform float uLensing;
        uniform float uMegaOn;
        uniform float uMegaReady;
        varying vec3 vColor;
        varying float vAlpha;
        varying float vPhase;
        ${GLSL_MEGA_MAP}
        void main() {
          vec3 dir = normalize(position);
          vec3 bhD = normalize(uBhDir);
          float cosAng = clamp(dot(dir, bhD), -1.0, 1.0);
          float ang = acos(cosAng);
          // Lensing radii are proportional to the black hole's apparent angular radius uBhAngR.
          float einsteinR = uBhAngR * 1.09;

          vec3 away = dir - bhD * cosAng;
          float awayLen = length(away);
          vec3 tang = awayLen > 1e-5 ? away / awayLen : vec3(0.0, 1.0, 0.0);

          float lensFade = 1.0 - smoothstep(uBhAngR * 0.77, min(2.8, uBhAngR * 7.17), ang);
          float defl = (einsteinR * einsteinR) / max(ang, uBhAngR * 0.34) * 0.62 * lensFade;
          vec3 lensedDir = normalize(dir + tang * defl);

          float shadow = smoothstep(uBhAngR * 0.905, uBhAngR * 1.075, ang);
          float ringDist = (ang - einsteinR) / (uBhAngR * 0.273);
          float ringBoost = 1.0 + 1.35 * exp(-ringDist * ringDist);

          if (uLensing < 0.5) {
            lensedDir = dir;
            shadow = 1.0;
            ringBoost = 1.0;
          }

          vColor = color;
          vAlpha = shadow * ringBoost;
          if (uMegaOn > 0.5) {
            // Procedural stars never draw on top of the painted structure.
            vAlpha *= 1.0 - megaStructureMask(megaUvTheta(dir)) * uMegaReady;
          }
          vPhase = aPhase;

          gl_Position = projectionMatrix * modelViewMatrix * vec4(lensedDir * 1250.0, 1.0);
          gl_PointSize = clamp(aSize * uPixelRatio * (0.85 + 0.3 * ringBoost), 1.0, 8.0);
        }
      `,
      fragmentShader: `
        precision highp float;
        uniform float uTime;
        uniform float uIntensity;
        varying vec3 vColor;
        varying float vAlpha;
        varying float vPhase;
        void main() {
          vec2 p = gl_PointCoord - vec2(0.5);
          float d = length(p) * 2.0;
          if (d > 1.0) discard;
          float core = exp(-d * d * 5.2);
          float twinkle = 0.74 + 0.26 * sin(uTime * 1.9 + vPhase);
          float a = core * twinkle * vAlpha * uIntensity;
          gl_FragColor = vec4(vColor * a, a);
        }
      `,
    }));

    this.deepStars = new THREE.Points(geo, mat);
    this.deepStars.name = 'cosmicDeepStars';
    this.deepStars.renderOrder = -90;
    this.deepStars.frustumCulled = false;
    this.skyAnchor.add(this.deepStars);
  }

  _buildPhenomenonGroup() {
    this.phenomenonGroup = new THREE.Group();
    this.phenomenonGroup.name = 'cosmicPhenomenon';
    this.phenomenonGroup.position.set(0, 0, -BACKDROP_DISTANCE);
    this.phenomenonGroup.scale.setScalar(BACKDROP_PHENOMENON_SCALE);
    this.root.add(this.phenomenonGroup);

    this._buildBlackHole();
    this._buildPhotonHalo();
    this._buildPlanet();
    this._buildTidalStream();
    this._buildTidalParticles();
    this._buildCrustChunks();
  }

  _buildBlackHole() {
    this.blackHoleGroup = new THREE.Group();
    this.blackHoleGroup.name = 'cosmicBlackHole';
    this.blackHoleGroup.position.copy(this.spec.bhPos);
    this.blackHoleGroup.quaternion.copy(this.spec.bhQuat);
    this.phenomenonGroup.add(this.blackHoleGroup);

    // Event horizon
    const ehGeo = this._trackGeo(new THREE.SphereGeometry(BACKDROP_BH_RADIUS, 48, 32));
    const ehMat = new THREE.MeshBasicMaterial({ color: 0x000000, depthWrite: true, depthTest: true });
    this._disposables.push(ehMat);
    this.eventHorizon = new THREE.Mesh(ehGeo, ehMat);
    this.eventHorizon.name = 'cosmicEventHorizon';
    this.eventHorizon.renderOrder = 10;
    this.blackHoleGroup.add(this.eventHorizon);

    // Accretion disk in local XZ plane
    const diskGeo = this._trackGeo(new THREE.RingGeometry(this.spec.rInner, this.spec.rOuter, 128, 16));
    diskGeo.rotateX(-Math.PI / 2);
    const diskMat = this._trackShader(new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uIntensity: { value: this.intensity },
        uInnerR: { value: this.spec.rInner },
        uOuterR: { value: this.spec.rOuter },
        uJoinR: { value: this.spec.rJoin },
        uJoinAngle: { value: this.spec.thetaJoin },
        uDeltaTheta: { value: this.spec.deltaTheta },
        uCamDirLocal: { value: new THREE.Vector3(0, 0.24, 0.97) },
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      vertexShader: `
        varying vec3 vLocalPos;
        void main() {
          vLocalPos = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        precision highp float;
        uniform float uTime;
        uniform float uIntensity;
        uniform float uInnerR;
        uniform float uOuterR;
        uniform float uJoinR;
        uniform float uJoinAngle;
        uniform float uDeltaTheta;
        uniform vec3 uCamDirLocal;
        varying vec3 vLocalPos;
        ${GLSL_NOISE_3D}
        vec2 rotate2D(vec2 v, float a) {
          float c = cos(a);
          float s = sin(a);
          return vec2(v.x * c - v.y * s, v.x * s + v.y * c);
        }
        void main() {
          float r = length(vLocalPos.xz);
          float rn = clamp((r - uInnerR) / max(1.0, uOuterR - uInnerR), 0.0, 1.0);
          vec2 dir = vLocalPos.xz / max(r, 0.001);

          // Dual-phase bounded Keplerian flow advection with modest steady rotation
          float p0 = fract(uTime * 0.085);
          float p1 = fract(uTime * 0.085 + 0.5);
          float w1 = smoothstep(0.0, 1.0, abs(2.0 * p0 - 1.0));
          float omega = 2.85 / (0.24 + rn);
          float baseRot = -0.22 * uTime;
          float shear = rn * 10.5;

          vec2 rot0 = rotate2D(dir, baseRot - omega * (p0 - 0.5) + shear);
          vec2 rot1 = rotate2D(dir, baseRot - omega * (p1 - 0.5) + shear);

          float nA0 = fbm3(vec3(rot0 * (2.2 + rn * 3.2), rn * 9.5));
          float nA1 = fbm3(vec3(rot1 * (2.2 + rn * 3.2), rn * 9.5));
          float nMacro = mix(nA0, nA1, w1);

          float nB0 = fbm3(vec3(rot0 * (5.4 + rn * 5.8) + vec2(3.1, -1.7), rn * 20.0));
          float nB1 = fbm3(vec3(rot1 * (5.4 + rn * 5.8) + vec2(3.1, -1.7), rn * 20.0));
          float nFine = mix(nB0, nB1, w1);

          // Turbulent magneto-rotational dust lanes
          float d0 = fbm3(vec3(rot0 * 3.4, rn * 17.0 + 4.7));
          float d1 = fbm3(vec3(rot1 * 3.4, rn * 17.0 + 4.7));
          float dustRaw = mix(d0, d1, w1);
          float dustRidge = 1.0 - abs(dustRaw * 2.0 - 1.0);
          float dustLane = smoothstep(0.46, 0.80, dustRidge) * smoothstep(0.05, 0.35, rn);

          // True line-of-sight relativistic Doppler beaming
          vec3 velDirLocal = vec3(-dir.y, 0.0, dir.x);
          float vLos = dot(velDirLocal, normalize(uCamDirLocal));
          float beta = 0.44 / sqrt(0.30 + rn);
          float dopplerBase = clamp(1.0 + beta * vLos, 1e-4, 2.5);
          float doppler = clamp(pow(clamp(dopplerBase, 1e-4, 2.5), 2.4), 0.24, 2.35);

          // Continuous inward-winding tidal accretion spiral arm from (uJoinR, uJoinAngle)
          float vArm = clamp((uJoinR - r) / max(1.0, uJoinR - uInnerR), 0.0, 1.0);
          float armTheta = uJoinAngle + uDeltaTheta * (0.65 * vArm + 0.35 * vArm * vArm);
          vec2 armDir = vec2(cos(armTheta), sin(armTheta));
          float armDot = dot(dir, armDir);
          float armWidthExp = mix(18.0, 5.5, vArm);
          float armFocus = exp(-max(0.0, 1.0 - armDot) * armWidthExp);
          float armOuterFade = 1.0 - smoothstep(uJoinR - 6.0, uOuterR, r);
          float armInnerFade = 1.0 - smoothstep(0.62, 1.0, vArm);
          float armFlow = 0.72 + 0.28 * nFine;
          float spiralArm = armFocus * armOuterFade * armInnerFade * armFlow;

          // Impact shock glow near stream-to-disk join point
          vec2 joinDir = vec2(cos(uJoinAngle), sin(uJoinAngle));
          float joinAngDist = max(0.0, 1.0 - dot(dir, joinDir));
          float joinRadDist = (r - uJoinR) / max(1.0, uOuterR - uInnerR);
          float impactGlow = exp(-joinAngDist * 14.0 - joinRadDist * joinRadDist * 70.0) * (0.75 + 0.25 * nMacro);

          // Rich blackbody color palette with approaching blue-white hint
          vec3 creamHot = mix(vec3(1.0, 0.96, 0.86), vec3(0.90, 0.95, 1.0), smoothstep(1.20, 2.15, doppler) * (1.0 - smoothstep(0.0, 0.35, rn)));
          vec3 goldenAmber = vec3(1.0, 0.68, 0.20);
          vec3 burntOrange = vec3(0.86, 0.26, 0.045);
          vec3 crimsonOuter = vec3(0.42, 0.055, 0.015);

          float striation = 0.64 + 0.36 * sin(rn * 38.0 + nMacro * 5.2 - nFine * 2.4);
          vec3 baseCol = mix(creamHot, goldenAmber, smoothstep(0.0, 0.28, rn));
          baseCol = mix(baseCol, burntOrange, smoothstep(0.26, 0.66, rn));
          baseCol = mix(baseCol, crimsonOuter, smoothstep(0.62, 1.0, rn));
          baseCol *= (1.0 - 0.58 * dustLane);
          baseCol = mix(baseCol, vec3(1.0, 0.96, 0.86), clamp(spiralArm * 0.56 + impactGlow * 0.72, 0.0, 1.0));
          baseCol *= mix(0.56, 1.48, smoothstep(0.24, 2.10, doppler));

          float edgeFade = smoothstep(0.0, 0.055, rn) * (1.0 - smoothstep(0.62, 1.0, rn));
          float plasmaTex = (0.56 + 0.44 * nMacro) * (0.72 + 0.28 * nFine) * striation * (1.0 - 0.60 * dustLane);
          float alpha = edgeFade * plasmaTex * clamp(0.62 + 0.68 * doppler, 0.45, 1.48);
          alpha = clamp((alpha + spiralArm * 0.48 * edgeFade + impactGlow * 0.44 * edgeFade) * uIntensity, 0.0, 0.98);

          gl_FragColor = vec4(baseCol, alpha);
        }
      `,
    }));

    this.accretionDisk = new THREE.Mesh(diskGeo, diskMat);
    this.accretionDisk.name = 'cosmicAccretionDisk';
    this.accretionDisk.renderOrder = 14;
    this.blackHoleGroup.add(this.accretionDisk);

    // Coplanar planetary debris wake in local XZ plane
    const wakeGeo = this._trackGeo(new THREE.RingGeometry(this.spec.rOuter * 0.84, this.spec.rPlanet * 1.18, 128, 8));
    wakeGeo.rotateX(-Math.PI / 2);
    const wakeMat = this._trackShader(new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uIntensity: { value: this.intensity },
        uOuterR: { value: this.spec.rOuter },
        uPlanetR: { value: this.spec.rPlanet },
        uPlanetAngle: { value: this.spec.thetaPlanet },
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      vertexShader: `
        varying vec3 vLocalPos;
        void main() {
          vLocalPos = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        precision highp float;
        uniform float uTime;
        uniform float uIntensity;
        uniform float uOuterR;
        uniform float uPlanetR;
        uniform float uPlanetAngle;
        varying vec3 vLocalPos;
        ${GLSL_NOISE_3D}
        void main() {
          float r = length(vLocalPos.xz);
          float theta = atan(vLocalPos.z, vLocalPos.x);
          float lag = mod(uPlanetAngle - theta + 6.2831853, 6.2831853);
          float lead = mod(theta - uPlanetAngle + 6.2831853, 6.2831853);
          float arcFade = exp(-lag * 1.9) * smoothstep(0.0, 0.14, lag) + exp(-lead * 9.0) * 0.45;

          float bridgeT = smoothstep(0.0, 1.5, lag);
          float targetR = mix(uPlanetR, uOuterR * 0.96, bridgeT * 0.45);
          float bandWidth = mix(22.0, 44.0, bridgeT);
          float radDiff = (r - targetR) / bandWidth;
          float radProfile = exp(-radDiff * radDiff);

          float innerBound = smoothstep(uOuterR * 0.84, uOuterR * 0.94, r);
          float outerBound = 1.0 - smoothstep(uPlanetR * 1.05, uPlanetR * 1.18, r);

          float n = fbm3(vec3(r * 0.032, theta * 3.5 - uTime * 0.08, 1.4));
          float wisps = 0.42 + 0.58 * n;

          vec3 col = mix(vec3(0.46, 0.22, 0.14), vec3(0.95, 0.42, 0.11), exp(-lag * 1.6) * 0.85);
          float rawAlpha = arcFade * radProfile * innerBound * outerBound * wisps * 0.23;
          float alpha = clamp(rawAlpha, 0.0, 0.24) * uIntensity;
          gl_FragColor = vec4(col * alpha, alpha);
        }
      `,
    }));

    this.planetOrbitalWake = new THREE.Mesh(wakeGeo, wakeMat);
    this.planetOrbitalWake.name = 'cosmicPlanetOrbitalWake';
    this.planetOrbitalWake.renderOrder = 13;
    this.blackHoleGroup.add(this.planetOrbitalWake);

    // Relativistic polar jets (flaring outward from poles)
    const jetGeo = this._trackGeo(new THREE.CylinderGeometry(20, 3.8, 340, 28, 1, true));
    const jetMat = this._trackShader(new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uIntensity: { value: this.intensity },
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      vertexShader: `
        varying vec2 vUv;
        varying vec3 vNormal;
        varying vec3 vViewDir;
        void main() {
          vUv = uv;
          vNormal = normalize(normalMatrix * normal);
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          vViewDir = normalize(-mvPos.xyz);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: `
        precision highp float;
        uniform float uTime;
        uniform float uIntensity;
        varying vec2 vUv;
        varying vec3 vNormal;
        varying vec3 vViewDir;
        void main() {
          float baseFade = smoothstep(0.0, 0.14, vUv.y);
          float tipFade = 1.0 - smoothstep(0.32, 1.0, vUv.y);
          float fresnel = pow(max(1e-4, abs(dot(normalize(vNormal), normalize(vViewDir)))), 1.8);
          float flow = 0.62 + 0.38 * sin(vUv.y * 22.0 - uTime * 5.2 + vUv.x * 12.56637);
          float stream = 0.68 + 0.32 * cos(vUv.x * 18.84955 + vUv.y * 6.0 - uTime * 2.4);
          vec3 col = mix(vec3(0.46, 0.56, 1.0), vec3(0.76, 0.90, 1.0), 1.0 - vUv.y * 0.55);
          float alpha = baseFade * tipFade * fresnel * flow * stream * 0.13 * uIntensity;
          gl_FragColor = vec4(col * alpha, alpha);
        }
      `,
    }));

    const northJet = new THREE.Mesh(jetGeo, jetMat);
    northJet.name = 'cosmicPolarJetNorth';
    northJet.position.set(0, 214, 0);
    northJet.renderOrder = 5;

    const southJet = new THREE.Mesh(jetGeo, jetMat);
    southJet.name = 'cosmicPolarJetSouth';
    southJet.position.set(0, -214, 0);
    southJet.rotation.x = Math.PI;
    southJet.renderOrder = 5;

    this.polarJets = [northJet, southJet];
    this.blackHoleGroup.add(northJet, southJet);
  }

  _buildPhotonHalo() {
    const HALO_SCALE = 9.2;
    const size = BACKDROP_BH_RADIUS * HALO_SCALE;
    const geo = this._trackGeo(new THREE.PlaneGeometry(size, size));
    const mat = this._trackShader(new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uIntensity: { value: this.intensity },
        uInnerRNorm: { value: this.spec.rInner / BACKDROP_BH_RADIUS },
        uOuterRNorm: { value: this.spec.rOuter / BACKDROP_BH_RADIUS },
        uViewElev: { value: 0.24 },
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        precision highp float;
        uniform float uTime;
        uniform float uIntensity;
        uniform float uInnerRNorm;
        uniform float uOuterRNorm;
        uniform float uViewElev;
        varying vec2 vUv;
        ${GLSL_NOISE_3D}
        vec3 blackbodyArch(float rn, float doppler) {
          vec3 creamHot = mix(vec3(1.0, 0.96, 0.86), vec3(0.90, 0.95, 1.0), smoothstep(1.15, 1.80, doppler) * (1.0 - smoothstep(0.0, 0.35, rn)));
          vec3 goldenAmber = vec3(1.0, 0.68, 0.20);
          vec3 burntOrange = vec3(0.86, 0.26, 0.045);
          vec3 crimsonOuter = vec3(0.42, 0.055, 0.015);
          vec3 col = mix(creamHot, goldenAmber, smoothstep(0.0, 0.26, rn));
          col = mix(col, burntOrange, smoothstep(0.24, 0.64, rn));
          col = mix(col, crimsonOuter, smoothstep(0.60, 1.0, rn));
          return col * mix(0.55, 1.35, smoothstep(0.38, 1.85, doppler));
        }
        void main() {
          vec2 p = (vUv - 0.5) * 9.2;
          float r = length(p);
          if (r < 0.985) {
            gl_FragColor = vec4(0.0);
            return;
          }
          float shadowMask = smoothstep(0.985, 1.008, r);
          vec2 dir = p / max(r, 0.001);
          float viewSign = uViewElev >= 0.0 ? 1.0 : -1.0;
          float sideY = p.y * viewSign;
          float dirY = dir.y * viewSign;

          float ax = abs(dir.x);
          float ay = abs(dir.y);
          float wVert = (ay * ay) / max(1e-4, ax * ax + ay * ay);

          // 1. Razor-sharp Einstein photon ring + inner relativistic gleam
          float pr = (r - 1.022) / 0.022;
          float innerGleam = exp(-max(0.0, r - 1.006) * 18.0) * 0.42;
          float ringDoppler = clamp(0.68 + 0.48 * dir.x, 0.35, 1.45);
          float photonRing = (exp(-(pr * pr)) * 0.88 + innerGleam) * ringDoppler;

          // Dual-phase bounded advection for lensed far-side bands (left-to-right)
          float ph0 = fract(uTime * 0.085);
          float ph1 = fract(uTime * 0.085 + 0.5);
          float blendW = smoothstep(0.0, 1.0, abs(2.0 * ph0 - 1.0));
          float spanNorm = max(0.1, uOuterRNorm - uInnerRNorm);
          float archDoppler = clamp(0.85 + 0.68 * dir.x + 0.22 * dir.x * (1.0 - smoothstep(1.02, 2.2, r)), 0.38, 1.85);

          // 2. Primary upper lensed arch (far-side accretion disk bent over top)
          float rDiskUpper = 1.03 + max(0.0, r - 1.03) * mix(1.0, 2.65, wVert);
          float rnUpper = clamp((rDiskUpper - uInnerRNorm) / spanNorm, 0.0, 1.0);
          float upperMask = sideY > 0.0 ? smoothstep(0.04, 0.30, dirY) : 0.0;
          float upperEnv = smoothstep(1.005, 1.035, rDiskUpper) * (1.0 - smoothstep(uOuterRNorm * 0.34, uOuterRNorm * 0.78, rDiskUpper));
          float phiTop = atan(dir.x, max(0.08, dirY));
          float omegaU = 2.6 / (0.24 + rnUpper);
          vec2 uvU0 = vec2(phiTop * 2.5 - 0.22 * uTime - (ph0 - 0.5) * omegaU + rnUpper * 6.5, rnUpper * 10.5);
          vec2 uvU1 = vec2(phiTop * 2.5 - 0.22 * uTime - (ph1 - 0.5) * omegaU + rnUpper * 6.5, rnUpper * 10.5);
          float nU = mix(fbm3(vec3(uvU0, 1.2)), fbm3(vec3(uvU1, 1.2)), blendW);
          float fU = mix(fbm3(vec3(uvU0 * 2.2, 4.7)), fbm3(vec3(uvU1 * 2.2, 4.7)), blendW);
          float striaU = 0.64 + 0.36 * sin(rnUpper * 34.0 + nU * 4.5);
          float upperArch = upperMask * upperEnv * striaU * (0.46 + 0.54 * nU) * (0.68 + 0.32 * fU) * clamp(0.48 + 0.58 * archDoppler, 0.34, 1.35);

          // 3. Secondary lower lensed crescent (underside arch hugging below shadow)
          float rDiskLower = 1.02 + max(0.0, r - 1.02) * mix(1.0, 5.4, wVert);
          float rnLower = clamp((rDiskLower - uInnerRNorm) / spanNorm, 0.0, 1.0);
          float lowerMask = sideY < 0.0 ? smoothstep(0.04, 0.28, -dirY) : 0.0;
          float lowerEnv = smoothstep(1.005, 1.045, rDiskLower) * (1.0 - smoothstep(uOuterRNorm * 0.36, uOuterRNorm * 0.76, rDiskLower));
          float phiBot = atan(dir.x, max(0.08, -dirY));
          float omegaL = 2.6 / (0.24 + rnLower);
          vec2 uvL0 = vec2(phiBot * 2.5 - 0.22 * uTime - (ph0 - 0.5) * omegaL + rnLower * 6.5, rnLower * 10.5);
          vec2 uvL1 = vec2(phiBot * 2.5 - 0.22 * uTime - (ph1 - 0.5) * omegaL + rnLower * 6.5, rnLower * 10.5);
          float nL = mix(fbm3(vec3(uvL0, 2.8)), fbm3(vec3(uvL1, 2.8)), blendW);
          float striaL = 0.64 + 0.36 * sin(rnLower * 34.0 + nL * 4.5);
          float lowerArch = lowerMask * lowerEnv * striaL * (0.46 + 0.54 * nL) * clamp(0.48 + 0.58 * archDoppler, 0.34, 1.35) * 0.56;

          // 4. Soft warm gravitational scattering corona
          float corona = exp(-max(0.0, r - 1.01) * 4.5) * 0.08;

          vec3 ringCol = vec3(1.0, 0.88, 0.62) * ringDoppler;
          vec3 upperCol = blackbodyArch(rnUpper, archDoppler);
          vec3 lowerCol = blackbodyArch(rnLower, archDoppler);
          vec3 coronaCol = vec3(0.95, 0.46, 0.14);

          vec3 col = ringCol * photonRing
            + upperCol * upperArch * 1.15
            + lowerCol * lowerArch * 1.05
            + coronaCol * corona;
          float alpha = shadowMask * clamp(photonRing + upperArch * 0.92 + lowerArch * 0.85 + corona, 0.0, 1.0) * uIntensity;
          gl_FragColor = vec4(col * shadowMask * uIntensity, alpha);
        }
      `,
    }));

    this.photonHalo = new THREE.Mesh(geo, mat);
    this.photonHalo.name = 'cosmicPhotonHalo';
    this.photonHalo.position.copy(this.spec.bhPos);
    this.photonHalo.renderOrder = 12;

    // Camera (root origin) expressed in phenomenonGroup-local units.
    const zAxis = new THREE.Vector3(0, 0, BACKDROP_DISTANCE / BACKDROP_PHENOMENON_SCALE)
      .sub(this.spec.bhPos)
      .normalize();
    const xAxis = new THREE.Vector3().crossVectors(this.spec.diskNormal, zAxis);
    if (xAxis.lengthSq() < 1e-8) {
      xAxis.set(1, 0, 0);
    } else {
      xAxis.normalize();
    }
    const yAxis = new THREE.Vector3().crossVectors(zAxis, xAxis).normalize();
    const basis = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
    this.photonHalo.quaternion.setFromRotationMatrix(basis);

    this.phenomenonGroup.add(this.photonHalo);
  }

  _buildPlanet() {
    this.planetGroup = new THREE.Group();
    this.planetGroup.name = 'cosmicPlanetGroup';
    this.planetGroup.position.copy(this.spec.planetPos);

    // Orient planetGroup coplanarly: local -X === spec.toBH, +Y === diskNormal, +Z === prograde
    const posX = this.spec.toBH.clone().normalize().negate();
    const up = this.spec.diskNormal.clone().normalize();
    const side = new THREE.Vector3().crossVectors(posX, up).normalize();
    this.planetGroup.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(posX, up, side));
    this.phenomenonGroup.add(this.planetGroup);

    const tearDropVertex = `
      uniform float uTime;
      varying vec3 vDir;
      varying vec3 vNormal;
      varying vec3 vObjNormal;
      varying vec3 vViewDir;
      varying float vBhSide;
      ${GLSL_NOISE_3D}
      void main() {
        vec3 dir = normalize(position);
        float bhSide = -dir.x;
        float frontPull = pow(max(1e-4, bhSide), 1.7) * 0.22;
        float opp = max(0.0, -bhSide);
        float backBulge = opp * opp * 0.07;
        float eqSqueeze = -0.055 * (1.0 - dir.x * dir.x);
        float shatterMask = smoothstep(-0.2, 0.85, bhSide);
        float seismic = (noise3(dir * 5.5 + vec3(uTime * 0.12, 0.0, 0.0)) - 0.5) * 0.065 * shatterMask;
        float disp = 1.0 + frontPull + backBulge + eqSqueeze + seismic;

        // Approximate displaced surface normal along the Roche-lobe pull (dDisp/dDirX)
        float frontSlope = pow(max(1e-4, bhSide), 0.7);
        float dFrontDx = bhSide > 0.001 ? (-0.374 * frontSlope) : 0.0;
        float dBackDx = dir.x > 0.0 ? (0.14 * dir.x) : 0.0;
        float dEqDx = 0.11 * dir.x;
        float dDispDx = dFrontDx + dBackDx + dEqDx;
        vec3 tangX = vec3(1.0, 0.0, 0.0) - dir.x * dir;
        vec3 objNormal = normalize(dir - (dDispDx / max(0.35, disp)) * tangX);

        vec3 displaced = position * disp;
        vec4 mvPos = modelViewMatrix * vec4(displaced, 1.0);
        vDir = dir;
        vBhSide = bhSide;
        vObjNormal = objNormal;
        vNormal = normalize(normalMatrix * objNormal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `;

    // Opaque shattered planet surface
    const surfGeo = this._trackGeo(new THREE.SphereGeometry(BACKDROP_PLANET_RADIUS, 64, 48));
    const surfMat = this._trackShader(new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uIntensity: { value: this.intensity },
      },
      depthWrite: true,
      depthTest: true,
      transparent: false,
      vertexShader: tearDropVertex,
      fragmentShader: `
        precision highp float;
        uniform float uTime;
        uniform float uIntensity;
        varying vec3 vDir;
        varying vec3 vNormal;
        varying vec3 vObjNormal;
        varying vec3 vViewDir;
        varying float vBhSide;
        ${GLSL_NOISE_3D}
        void main() {
          float nMacro = fbm3(vDir * 3.8);
          float nMid = fbm3(vDir * 7.6 + vec3(1.7, -2.1, 0.9));
          float nDetail = fbm3(vDir * 14.5);

          // Topographic crust relief gradient
          float reliefU = fbm3(vDir * 9.0 + vec3(0.06, 0.0, 0.0)) - fbm3(vDir * 9.0 - vec3(0.06, 0.0, 0.0));
          float reliefV = fbm3(vDir * 9.0 + vec3(0.0, 0.06, 0.0)) - fbm3(vDir * 9.0 - vec3(0.0, 0.06, 0.0));
          vec3 reliefN = normalize(vObjNormal + vec3(reliefU, reliefV, (nDetail - 0.5) * 0.25) * 1.45);

          // Branching molten tectonic fissures widening into tidal rupture caldera at -X
          float ridge1 = 1.0 - abs(fbm3(vDir * 2.3 + vec3(0.0, uTime * 0.008, 0.0)) * 2.0 - 1.0);
          float ridge2 = 1.0 - abs(fbm3(vDir * 5.2 + vec3(2.4, -1.3, 0.8)) * 2.0 - 1.0);

          float crack1 = smoothstep(0.89, 0.985, ridge1);
          float crack2 = smoothstep(0.91, 0.99, ridge2);
          float veins = max(crack1, crack2 * 0.72);

          float widen = smoothstep(0.15, 0.92, vBhSide);
          float wideCracks = smoothstep(0.90 - widen * 0.22, 0.98 - widen * 0.12, ridge1);
          float caldera = smoothstep(0.78, 0.98, vBhSide) * (0.45 + 0.55 * nDetail);
          float molten = clamp(max(max(veins * (0.20 + 0.80 * smoothstep(-0.35, 0.65, vBhSide)), wideCracks), caldera), 0.0, 1.0);

          // Rocky basalt / iron-silicate crust albedo with crater-ridge occlusion
          vec3 darkBasalt = vec3(0.055, 0.055, 0.072);
          vec3 silicateCrust = vec3(0.19, 0.115, 0.092);
          vec3 highlandDust = vec3(0.28, 0.18, 0.13);
          vec3 crustAlbedo = mix(darkBasalt, silicateCrust, smoothstep(0.28, 0.72, nMacro));
          crustAlbedo = mix(crustAlbedo, highlandDust, smoothstep(0.55, 0.88, nMid) * 0.55);
          crustAlbedo *= (0.72 + 0.52 * nDetail);

          // Extended-source golden-amber accretion illumination (-X) wrapping softly past terminator
          vec3 lDisk = normalize(vec3(-1.0, -0.05, 0.16));
          float ndl = dot(reliefN, lDisk);
          float softDiff = smoothstep(-0.32, 0.88, ndl);
          float directDiff = max(0.0, ndl);
          vec3 diskLight = vec3(1.0, 0.64, 0.24) * (0.62 * softDiff + 0.92 * directDiff);

          // Deep space nightside (+X) with cool starlight rim
          float ndv = max(0.0, dot(normalize(vNormal), normalize(vViewDir)));
          float spaceRim = pow(clamp(1.0 - ndv, 1e-4, 1.0), 2.6);
          vec3 nightAmbient = vec3(0.032, 0.048, 0.088);
          vec3 starRim = vec3(0.16, 0.28, 0.48) * spaceRim * (1.0 - widen * 0.65);
          vec3 crustLit = crustAlbedo * (nightAmbient + diskLight) + starRim;

          // Incandescent magma glow inside fissures & caldera
          float pulse = 0.88 + 0.12 * sin(uTime * 2.2 + nDetail * 6.0);
          vec3 lavaCol = mix(vec3(0.78, 0.10, 0.01), vec3(1.0, 0.46, 0.06), smoothstep(0.0, 0.60, molten));
          lavaCol = mix(lavaCol, vec3(1.0, 0.90, 0.52), smoothstep(0.68, 1.0, molten));

          vec3 col = mix(crustLit, lavaCol * 1.24 * pulse, molten);
          gl_FragColor = vec4(col * uIntensity, 1.0);
        }
      `,
    }));

    this.planetSurface = new THREE.Mesh(surfGeo, surfMat);
    this.planetSurface.name = 'cosmicPlanetSurface';
    this.planetSurface.renderOrder = 10;
    this.planetGroup.add(this.planetSurface);

    // Stripping atmosphere rim glow (cool sapphire-teal dark limb -> superheated orange-gold toward -X)
    const atmoGeo = this._trackGeo(new THREE.SphereGeometry(BACKDROP_PLANET_RADIUS * 1.09, 48, 32));
    const atmoMat = this._trackShader(new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uIntensity: { value: this.intensity },
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      vertexShader: tearDropVertex,
      fragmentShader: `
        precision highp float;
        uniform float uTime;
        uniform float uIntensity;
        varying vec3 vDir;
        varying vec3 vNormal;
        varying vec3 vObjNormal;
        varying vec3 vViewDir;
        varying float vBhSide;
        void main() {
          float ndv = abs(dot(normalize(vNormal), normalize(vViewDir)));
          float fresnel = pow(clamp(1.0 - ndv, 1e-4, 1.0), 2.6);
          float bhBlend = smoothstep(-0.38, 0.48, vBhSide);
          float darkSide = smoothstep(0.35, -0.55, vBhSide);
          vec3 coolLimb = vec3(0.14, 0.62, 0.84);
          vec3 hotLimb = vec3(1.0, 0.56, 0.14);
          vec3 col = mix(coolLimb, hotLimb, bhBlend);
          float flicker = 0.88 + 0.12 * sin(uTime * 2.1 + vDir.y * 5.0);
          float alpha = fresnel * (0.34 * darkSide + 0.72 * bhBlend + 0.16) * flicker * uIntensity;
          gl_FragColor = vec4(col * alpha, alpha);
        }
      `,
    }));

    this.planetAtmosphere = new THREE.Mesh(atmoGeo, atmoMat);
    this.planetAtmosphere.name = 'cosmicPlanetAtmosphere';
    this.planetAtmosphere.renderOrder = 13;
    this.planetGroup.add(this.planetAtmosphere);

    // Outer tidal debris/ash tail off the far +X limb
    const tailGeo = this._trackGeo(buildOuterTidalTailGeometry());
    const tailMat = this._trackShader(new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uIntensity: { value: this.intensity },
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        precision highp float;
        uniform float uTime;
        uniform float uIntensity;
        varying vec2 vUv;
        ${GLSL_NOISE_3D}
        void main() {
          float crossFade = pow(max(1e-4, sin(vUv.y * 3.14159265)), 1.4);
          float lenFade = smoothstep(0.0, 0.12, vUv.x) * (1.0 - smoothstep(0.25, 1.0, vUv.x));
          float n = fbm3(vec3(vUv.x * 5.5 - uTime * 0.25, vUv.y * 3.0, 1.7));
          vec3 col = mix(vec3(0.95, 0.36, 0.09), vec3(0.42, 0.22, 0.20), vUv.x);
          float alpha = crossFade * lenFade * (0.35 + 0.65 * n) * 0.55 * uIntensity;
          gl_FragColor = vec4(col * alpha, alpha);
        }
      `,
    }));

    this.outerTidalTail = new THREE.Mesh(tailGeo, tailMat);
    this.outerTidalTail.name = 'cosmicOuterTidalTail';
    this.outerTidalTail.renderOrder = 14;
    this.planetGroup.add(this.outerTidalTail);
  }

  _buildTidalStream() {
    const geo = this._trackGeo(buildTidalStreamGeometry(this.spec));
    const mat = this._trackShader(new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uIntensity: { value: this.intensity },
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      vertexShader: `
        attribute float aHeat;
        attribute float aDiskBlend;
        attribute float aRibbonWeight;
        varying vec2 vUv;
        varying float vHeat;
        varying float vDiskBlend;
        varying float vRibbonWeight;
        void main() {
          vUv = uv;
          vHeat = aHeat;
          vDiskBlend = aDiskBlend;
          vRibbonWeight = aRibbonWeight;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        precision highp float;
        uniform float uTime;
        uniform float uIntensity;
        varying vec2 vUv;
        varying float vHeat;
        varying float vDiskBlend;
        varying float vRibbonWeight;
        ${GLSL_NOISE_3D}
        void main() {
          float edge = pow(max(1e-4, sin(vUv.y * 3.14159265)), 1.25);
          float ends = smoothstep(0.0, 0.025, vUv.x) * (1.0 - smoothstep(0.42, 0.82, vUv.x));

          float flowPos = vUv.x * 8.0 - uTime * (0.75 + vUv.x * 0.65);
          float braid1 = 0.5 + 0.5 * sin(flowPos * 4.2 + vUv.y * 9.42477);
          float braid2 = 0.5 + 0.5 * cos(flowPos * 6.5 - vUv.y * 6.28318);
          float n = fbm3(vec3(vUv.x * 10.0 - uTime * 1.1, vUv.y * 4.5, 2.3));

          float streamFilament = (0.55 + 0.45 * n) * (0.68 + 0.32 * braid1 * braid2);

          float shearCoord = vUv.y * 18.0 + vUv.x * 14.0 - uTime * 2.4;
          float fineRings = 0.55 + 0.45 * sin(shearCoord + n * 3.5);
          float nShear = fbm3(vec3(vUv.x * 18.0 - uTime * 1.8, vUv.y * 11.0 + vUv.x * 4.0, 5.1));
          float ringFilament = (0.52 + 0.48 * nShear) * fineRings;

          float filament = mix(streamFilament, ringFilament, vDiskBlend);
          vec3 rockyEmber = vec3(0.58, 0.14, 0.03);
          vec3 hotAmber = vec3(1.0, 0.54, 0.14);
          vec3 goldenWhite = vec3(1.0, 0.94, 0.74);
          vec3 col = mix(rockyEmber, hotAmber, smoothstep(0.06, 0.50, vHeat));
          col = mix(col, goldenWhite, smoothstep(0.50, 0.95, vHeat));

          float impactDist = (vUv.x - 0.42) / 0.055;
          float impactHotspot = exp(-impactDist * impactDist) * smoothstep(0.32, 0.39, vUv.x) * (1.0 - smoothstep(0.45, 0.52, vUv.x));
          col = mix(col, vec3(1.0, 0.97, 0.88), clamp(impactHotspot * 0.85, 0.0, 1.0));

          float alpha = edge * ends * filament * vRibbonWeight * (0.76 + 0.48 * vHeat + 0.38 * impactHotspot) * mix(1.0, 0.78, vDiskBlend) * uIntensity;
          alpha = clamp(alpha, 0.0, 1.0);
          gl_FragColor = vec4(col * alpha * 1.35, alpha);
        }
      `,
    }));

    this.tidalStreamMesh = new THREE.Mesh(geo, mat);
    this.tidalStreamMesh.name = 'cosmicTidalStream';
    this.tidalStreamMesh.renderOrder = 15;
    this.tidalStreamMesh.frustumCulled = false;
    this.phenomenonGroup.add(this.tidalStreamMesh);
  }

  _buildTidalParticles() {
    const rng = createBackdropPrng(424242);
    const positions = new Float32Array(BACKDROP_STREAM_PARTICLES * 3);
    const seeds = new Float32Array(BACKDROP_STREAM_PARTICLES * 4);
    const sizes = new Float32Array(BACKDROP_STREAM_PARTICLES);

    for (let i = 0; i < BACKDROP_STREAM_PARTICLES; i++) {
      seeds[i * 4] = rng();
      seeds[i * 4 + 1] = 0.045 + rng() * 0.075;
      seeds[i * 4 + 2] = rng() * Math.PI * 2;
      seeds[i * 4 + 3] = (rng() * 2 - 1);
      sizes[i] = 1.2 + rng() * 2.4;
    }

    const geo = this._trackGeo(new THREE.BufferGeometry());
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));

    const mat = this._trackShader(new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uIntensity: { value: this.intensity },
        uPixelRatio: { value: this.pixelRatio },
        uPointRefDist: { value: BACKDROP_POINT_REF_DIST },
        uP0: { value: this.spec.p0.clone() },
        uP1: { value: this.spec.p1.clone() },
        uP2: { value: this.spec.p2.clone() },
        uP3: { value: this.spec.p3.clone() },
        uBhPos: { value: this.spec.bhPos.clone() },
        uDiskU: { value: this.spec.diskU.clone() },
        uDiskV: { value: this.spec.diskV.clone() },
        uDiskNormal: { value: this.spec.diskNormal.clone() },
        uJoinS: { value: this.spec.joinS },
        uRInner: { value: this.spec.rInner },
        uRJoin: { value: this.spec.rJoin },
        uThetaJoin: { value: this.spec.thetaJoin },
        uDeltaTheta: { value: this.spec.deltaTheta },
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      vertexShader: `
        attribute vec4 aSeed;
        attribute float aSize;
        uniform float uTime;
        uniform float uPixelRatio;
        uniform float uPointRefDist;
        uniform vec3 uP0;
        uniform vec3 uP1;
        uniform vec3 uP2;
        uniform vec3 uP3;
        uniform vec3 uBhPos;
        uniform vec3 uDiskU;
        uniform vec3 uDiskV;
        uniform vec3 uDiskNormal;
        uniform float uJoinS;
        uniform float uRInner;
        uniform float uRJoin;
        uniform float uThetaJoin;
        uniform float uDeltaTheta;
        varying float vHeat;
        varying float vAlpha;
        varying float vTempVar;
        void main() {
          float s = fract(aSeed.x + uTime * aSeed.y);
          vec3 pos;
          vec3 tang;
          if (s <= uJoinS) {
            float u = s / uJoinS;
            float om = 1.0 - u;
            pos = om*om*om * uP0 + 3.0*om*om*u * uP1 + 3.0*om*u*u * uP2 + u*u*u * uP3;
            tang = normalize(3.0*om*om*(uP1 - uP0) + 6.0*om*u*(uP2 - uP1) + 3.0*u*u*(uP3 - uP2));
          } else {
            float v = (s - uJoinS) / (1.0 - uJoinS);
            float dr = uRInner - uRJoin;
            float r = uRJoin + dr * v;
            float theta = uThetaJoin + uDeltaTheta * (0.65 * v + 0.35 * v * v);
            float dThetaDv = uDeltaTheta * (0.65 + 0.70 * v);
            float cs = cos(theta);
            float sn = sin(theta);
            pos = uBhPos + r * (cs * uDiskU + sn * uDiskV);
            tang = normalize((dr * cs - r * dThetaDv * sn) * uDiskU + (dr * sn + r * dThetaDv * cs) * uDiskV);
          }

          vec3 binorm = normalize(cross(tang, uDiskNormal));
          vec3 norm = normalize(cross(binorm, tang));

          float diskBlend = smoothstep(uJoinS - 0.08, uJoinS + 0.14, s);
          float width = mix(16.0, 26.0, diskBlend) * (1.0 - 0.45 * smoothstep(0.65, 1.0, s));
          float swirlAng = aSeed.z + s * 14.0 - uTime * 1.6;
          float outScatter = cos(swirlAng) * mix(0.85, 0.04, diskBlend);
          float inScatter = sin(swirlAng) * mix(1.0, 1.45, diskBlend);
          vec3 offset = (outScatter * norm + inScatter * binorm) * (width * 0.48 * aSeed.w);
          pos += offset;

          vHeat = clamp(0.15 + 0.85 * pow(max(1e-4, s), 0.85), 0.0, 1.0);
          vAlpha = smoothstep(0.0, 0.06, s) * (1.0 - smoothstep(0.38, 0.62, s));
          vTempVar = 0.5 + 0.5 * sin(aSeed.z * 2.0);

          vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
          gl_Position = projectionMatrix * mvPos;
          // Perspective point size: authored pixel size at uPointRefDist world units (scaled group).
          float persp = uPointRefDist / max(1.0, -mvPos.z);
          gl_PointSize = clamp(aSize * uPixelRatio * (0.75 + 0.45 * vHeat) * persp, 1.0, 48.0);
        }
      `,
      fragmentShader: `
        precision highp float;
        uniform float uIntensity;
        varying float vHeat;
        varying float vAlpha;
        varying float vTempVar;
        void main() {
          vec2 p = gl_PointCoord - vec2(0.5);
          float d = length(p) * 2.0;
          if (d > 1.0) discard;
          float glow = exp(-d * d * 4.5);
          vec3 emberCol = mix(vec3(0.88, 0.24, 0.04), vec3(1.0, 0.48, 0.10), vTempVar);
          vec3 hotCol = mix(vec3(1.0, 0.82, 0.48), vec3(1.0, 0.96, 0.86), vTempVar);
          vec3 col = mix(emberCol, hotCol, vHeat);
          float a = glow * vAlpha * 0.68 * uIntensity;
          gl_FragColor = vec4(col * a, a);
        }
      `,
    }));

    this.tidalParticles = new THREE.Points(geo, mat);
    this.tidalParticles.name = 'cosmicTidalParticles';
    this.tidalParticles.renderOrder = 16;
    this.tidalParticles.frustumCulled = false;
    this.phenomenonGroup.add(this.tidalParticles);
  }

  _buildCrustChunks() {
    const geo = this._trackGeo(createJaggedChunkGeometry());
    this._chunkHeatArray = new Float32Array(BACKDROP_CRUST_CHUNKS);
    this._chunkHeatAttr = new THREE.InstancedBufferAttribute(this._chunkHeatArray, 1);
    geo.setAttribute('aChunkHeat', this._chunkHeatAttr);

    const mat = this._trackShader(new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uIntensity: { value: this.intensity },
        uBhPos: { value: this.spec.bhPos.clone() },
      },
      depthWrite: true,
      depthTest: true,
      transparent: false,
      vertexShader: `
        attribute float aChunkHeat;
        varying float vChunkHeat;
        varying vec3 vPhenomNormal;
        varying vec3 vPhenomPos;
        varying vec3 vLocalPos;
        void main() {
          vChunkHeat = aChunkHeat;
          vLocalPos = position;
          vec4 mvPosition = vec4(position, 1.0);
          vec3 transformedNormal = normal;
          #ifdef USE_INSTANCING
            mat4 instMat = instanceMatrix;
            mvPosition = instMat * mvPosition;
            vec3 invSq = vec3(
              1.0 / max(1e-6, dot(instMat[0].xyz, instMat[0].xyz)),
              1.0 / max(1e-6, dot(instMat[1].xyz, instMat[1].xyz)),
              1.0 / max(1e-6, dot(instMat[2].xyz, instMat[2].xyz))
            );
            transformedNormal = mat3(instMat) * (invSq * transformedNormal);
          #endif
          vPhenomPos = mvPosition.xyz;
          vPhenomNormal = normalize(transformedNormal);
          gl_Position = projectionMatrix * modelViewMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        precision highp float;
        uniform float uTime;
        uniform float uIntensity;
        uniform vec3 uBhPos;
        varying float vChunkHeat;
        varying vec3 vPhenomNormal;
        varying vec3 vPhenomPos;
        varying vec3 vLocalPos;
        ${GLSL_NOISE_3D}
        void main() {
          vec3 nrm = normalize(vPhenomNormal);
          vec3 toBh = normalize(uBhPos - vPhenomPos);
          float diff = max(0.0, dot(nrm, toBh));
          float n = fbm3(vLocalPos * 3.4);
          float fissure = smoothstep(0.84 - vChunkHeat * 0.12, 0.97, 1.0 - abs(n * 2.0 - 1.0));
          vec3 basalt = vec3(0.11, 0.085, 0.095) * (0.30 + 1.25 * diff);
          vec3 magma = mix(vec3(0.92, 0.22, 0.03), vec3(1.0, 0.72, 0.25), vChunkHeat);
          vec3 col = mix(basalt, magma * (0.85 + 0.55 * vChunkHeat), fissure * (0.35 + 0.65 * vChunkHeat));
          gl_FragColor = vec4(col * uIntensity, 1.0);
        }
      `,
    }));

    this.crustChunks = new THREE.InstancedMesh(geo, mat, BACKDROP_CRUST_CHUNKS);
    this.crustChunks.name = 'cosmicCrustChunks';
    this.crustChunks.renderOrder = 11;
    this.crustChunks.frustumCulled = false;
    this._disposables.push(this.crustChunks);

    const rng = createBackdropPrng(778899);
    this._chunkDefs = [];
    for (let i = 0; i < BACKDROP_CRUST_CHUNKS; i++) {
      const ax = new THREE.Vector3(rng() * 2 - 1, rng() * 2 - 1, rng() * 2 - 1);
      if (ax.lengthSq() < 1e-4) ax.set(0, 1, 0);
      ax.normalize();
      this._chunkDefs.push({
        sOffset: i / BACKDROP_CRUST_CHUNKS + rng() * 0.015,
        speed: 0.032 + rng() * 0.042,
        swirlAngle: rng() * Math.PI * 2,
        swirlSpeed: (rng() > 0.5 ? 1 : -1) * (0.6 + rng() * 1.4),
        radialFrac: 0.18 + rng() * 0.72,
        baseScale: 0.55 + rng() * 0.85,
        rotAxis: ax,
        spinSpeed: 0.5 + rng() * 1.8,
        phase: rng() * Math.PI * 2,
      });
    }

    this.phenomenonGroup.add(this.crustChunks);
  }

  /**
   * Switches backdrop orientation and brightness between 'horizon' and 'spectator'.
   * @param {'horizon'|'spectator'} mode
   */
  setViewMode(mode) {
    const next = mode === 'spectator' ? 'spectator' : 'horizon';
    this.viewMode = next;
    if (next === 'spectator') {
      this.root.quaternion.copy(this._spectatorQuat);
      this.intensity = 0.78;
    } else {
      this.root.quaternion.copy(this._horizonQuat);
      this.intensity = 1.0;
    }
    if (this.skyAnchor) {
      this.skyAnchor.quaternion.copy(this.root.quaternion);
      this.skyAnchor.updateMatrixWorld(true);
    }
    this.root.updateMatrixWorld(true);
    computeMegaBasis(this._bhDir, this.root.quaternion, this._megaBasis);
    for (let i = 0; i < this._shaderMaterials.length; i++) {
      const uniforms = this._shaderMaterials[i].uniforms;
      if (uniforms && uniforms.uIntensity) {
        uniforms.uIntensity.value = this.intensity;
      }
    }
  }

  /**
   * Selects the backdrop variant: 'black_hole' (animated phenomenon, default) or 'megastructure'
   * (painted alien station composited into the sky dome). Unknown values fall back to 'black_hole'.
   * Idempotent and cheap when unchanged.
   * @param {string} variant
   * @returns {string} the active variant
   */
  setVariant(variant) {
    const next = COSMIC_BACKDROP_VARIANTS.includes(variant) ? variant : 'black_hole';
    if (next === this.variant || this._disposed) return this.variant;
    this.variant = next;
    const mega = next === 'megastructure';
    if (this.phenomenonGroup) this.phenomenonGroup.visible = !mega;
    this._megaUniforms.uMegaOn.value = mega ? 1.0 : 0.0;
    this._megaUniforms.uWarmGlow.value = mega ? 0.0 : 1.0;
    if (this.deepStars?.material?.uniforms?.uLensing) {
      this.deepStars.material.uniforms.uLensing.value = mega ? 0.0 : 1.0;
    }
    if (mega) this._ensureMegaTexture();
    else this._megaUniforms.uMegaAnimOn.value = 0.0;
    this.invalidateEnvironmentBake();
    return this.variant;
  }

  /** True once the megastructure painting has loaded and is composited. */
  get isMegaTextureReady() {
    return this._megaUniforms.uMegaReady.value > 0.5;
  }

  /**
   * Loads the megastructure painting once (browser only; headless never loads and never throws).
   */
  _ensureMegaTexture() {
    if (this._megaTexture || this._megaLoading || this._megaLoadFailed || this._disposed) return;
    if (
      typeof document === 'undefined'
      || typeof document.createElementNS !== 'function'
      || typeof THREE.TextureLoader !== 'function'
    ) {
      return;
    }
    this._megaLoading = true;
    try {
      const loader = new THREE.TextureLoader();
      loader.load(
        MEGA_IMAGE_URL,
        (tex) => {
          this._megaLoading = false;
          if (this._disposed) {
            tex.dispose();
            return;
          }
          tex.colorSpace = THREE.NoColorSpace; // sampled as raw sRGB values
          tex.generateMipmaps = true;
          tex.minFilter = THREE.LinearMipmapLinearFilter;
          tex.magFilter = THREE.LinearFilter;
          tex.wrapS = THREE.ClampToEdgeWrapping;
          tex.wrapT = THREE.ClampToEdgeWrapping;
          tex.anisotropy = 8;
          tex.needsUpdate = true;
          this._megaTexture = tex;
          this._megaUniforms.uMegaTex.value = tex;
          this._megaUniforms.uMegaReady.value = 1.0;
        },
        undefined,
        () => {
          this._megaLoading = false;
          this._megaLoadFailed = true;
        },
      );
    } catch {
      this._megaLoading = false;
      this._megaLoadFailed = true;
    }
  }

  /**
   * Controls visibility of the cosmic backdrop root and sky anchor.
   * @param {boolean} visible
   */
  setVisible(visible) {
    this.visible = Boolean(visible);
    if (this.root) {
      this.root.visible = this.visible;
    }
    if (this.skyAnchor) {
      this.skyAnchor.visible = this.visible;
    }
  }

  /**
   * Updates device pixel ratio scaling for point-sprite star & particle shaders.
   * @param {number} dpr
   */
  setPixelRatio(dpr) {
    const clamped = Math.max(0.5, Math.min(3, Number.isFinite(dpr) ? dpr : 1));
    this.pixelRatio = clamped;
    for (let i = 0; i < this._shaderMaterials.length; i++) {
      const uniforms = this._shaderMaterials[i].uniforms;
      if (uniforms && uniforms.uPixelRatio) {
        uniforms.uPixelRatio.value = clamped;
      }
    }
  }

  /**
   * Synchronizes backdrop camera orientation, lens, parallax offset, skyAnchor, photonHalo, and lensing uBhDir
   * with the main scene camera using zero per-frame heap allocations.
   * @param {THREE.PerspectiveCamera} sourceCamera
   */
  syncCamera(sourceCamera) {
    if (!sourceCamera) return;
    const sp = sourceCamera.position;
    if (sp && Number.isFinite(sp.x) && Number.isFinite(sp.y) && Number.isFinite(sp.z)) {
      const neutral = this.viewMode === 'spectator' ? this._specNeutralCam : this._horizonNeutralCam;
      const scale = this.viewMode === 'spectator' ? 0.055 : 0.014;
      this._tmpVecA.set(
        (sp.x - neutral.x) * scale,
        (sp.y - neutral.y) * scale,
        (sp.z - neutral.z) * scale,
      );
      const len = this._tmpVecA.length();
      if (len > 1e-6) {
        // Kept well inside the scaled disk's nearest approach (~237 units) so the camera never enters it.
        const maxOffset = BACKDROP_PARALLAX_MAX_OFFSET;
        const scaledLen = maxOffset * Math.tanh(len / maxOffset);
        this.camera.position.copy(this._tmpVecA).multiplyScalar(scaledLen / len);
      } else {
        this.camera.position.set(0, 0, 0);
      }
    } else {
      this.camera.position.set(0, 0, 0);
    }

    if (sourceCamera.quaternion) {
      this.camera.quaternion.copy(sourceCamera.quaternion);
    }
    const nextFov = Number.isFinite(sourceCamera.fov) && sourceCamera.fov > 0 ? sourceCamera.fov : 45;
    const nextAspect = Number.isFinite(sourceCamera.aspect) && sourceCamera.aspect > 0 ? sourceCamera.aspect : (16 / 9);
    this.camera.fov = nextFov;
    this.camera.aspect = nextAspect;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld(true);

    if (this.skyAnchor) {
      this.skyAnchor.position.copy(this.camera.position);
      this.skyAnchor.quaternion.copy(this.root.quaternion);
      this.skyAnchor.updateMatrixWorld(true);
    }

    this._tmpQuatB.copy(this.root.quaternion).invert();
    this._tmpCamLocal.copy(this.camera.position).applyQuaternion(this._tmpQuatB);
    // Root space -> phenomenonGroup-local space (undo position, then uniform scale).
    this._tmpCamLocal.z += BACKDROP_DISTANCE;
    this._tmpCamLocal.multiplyScalar(1 / BACKDROP_PHENOMENON_SCALE);
    this._tmpAxisZ.copy(this._tmpCamLocal).sub(this.spec.bhPos).normalize();

    if (this.photonHalo) {
      this._tmpAxisX.crossVectors(this.spec.diskNormal, this._tmpAxisZ);
      if (this._tmpAxisX.lengthSq() < 1e-8) {
        this._tmpAxisX.set(1, 0, 0);
      } else {
        this._tmpAxisX.normalize();
      }
      this._tmpAxisY.crossVectors(this._tmpAxisZ, this._tmpAxisX).normalize();
      this._tmpBasis.makeBasis(this._tmpAxisX, this._tmpAxisY, this._tmpAxisZ);
      this.photonHalo.quaternion.setFromRotationMatrix(this._tmpBasis);
      if (this.photonHalo.material?.uniforms?.uViewElev) {
        this.photonHalo.material.uniforms.uViewElev.value = this.spec.diskNormal.dot(this._tmpAxisZ);
      }
    }

    if (this.accretionDisk?.material?.uniforms?.uCamDirLocal) {
      this._tmpCamBhLocal.copy(this._tmpAxisZ).applyQuaternion(this._bhQuatInv).normalize();
      this.accretionDisk.material.uniforms.uCamDirLocal.value.copy(this._tmpCamBhLocal);
    }

    bhRootPosition(this.spec, this._tmpBhWorld);
    this._tmpBhWorld
      .applyQuaternion(this.root.quaternion)
      .sub(this.camera.position)
      .applyQuaternion(this._tmpQuatB);
    const bhDist = this._tmpBhWorld.length();
    if (bhDist > 1e-6) {
      this._bhAngR = Math.asin(Math.min(0.99, (BACKDROP_BH_RADIUS * BACKDROP_PHENOMENON_SCALE) / bhDist));
    }
    this._tmpBhWorld.normalize();

    if (this.skyDome?.material?.uniforms?.uBhDir) {
      this.skyDome.material.uniforms.uBhDir.value.copy(this._tmpBhWorld);
    }
    if (this.deepStars?.material?.uniforms?.uBhDir) {
      this.deepStars.material.uniforms.uBhDir.value.copy(this._tmpBhWorld);
    }
    if (this.deepStars?.material?.uniforms?.uBhAngR) {
      this.deepStars.material.uniforms.uBhAngR.value = this._bhAngR;
    }
  }

  /**
   * Advances cosmic backdrop animation and updates instanced planetary crust chunks with zero heap allocations.
   * @param {number} [dt=0.016]
   */
  update(dt = 0.016) {
    if (this._disposed) return;
    const safeDt = Number.isFinite(dt) ? Math.max(0, Math.min(0.1, dt)) : 0;
    this.time += safeDt;

    for (let i = 0; i < this._shaderMaterials.length; i++) {
      const uniforms = this._shaderMaterials[i].uniforms;
      if (uniforms && uniforms.uTime) {
        uniforms.uTime.value = this.time;
      }
      if (uniforms && uniforms.uIntensity) {
        uniforms.uIntensity.value = this.intensity;
      }
    }

    this._updateMegaAnimation(safeDt);

    if (this.crustChunks && this._chunkDefs && this.phenomenonGroup?.visible !== false) {
      const sample = this._sampleOut;
      const pos = this._tmpVecA;
      const quat = this._tmpQuat;
      const spinQuat = this._tmpQuatB;
      const basis = this._tmpBasis;
      const spinAxis = this._tmpAxisZ;
      const scaleVec = this._tmpScale;
      const mat4 = this._tmpMat4;

      for (let i = 0; i < BACKDROP_CRUST_CHUNKS; i++) {
        const def = this._chunkDefs[i];
        const rawS = def.sOffset + this.time * def.speed;
        const sWrapped = rawS - Math.floor(rawS);
        const s = 0.01 + sWrapped * 0.69;

        sampleTidalStream(this.spec, s, sample);

        const swirl = def.swirlAngle + this.time * def.swirlSpeed + s * 6.0;
        const cosSw = Math.cos(swirl);
        const sinSw = Math.sin(swirl);
        const offsetR = sample.width * 0.42 * def.radialFrac;
        const outPlaneFactor = 1.0 - 0.94 * sample.diskBlend;

        pos.set(
          sample.pos.x + (cosSw * outPlaneFactor * sample.normal.x + sinSw * sample.binormal.x) * offsetR,
          sample.pos.y + (cosSw * outPlaneFactor * sample.normal.y + sinSw * sample.binormal.y) * offsetR,
          sample.pos.z + (cosSw * outPlaneFactor * sample.normal.z + sinSw * sample.binormal.z) * offsetR,
        );

        basis.makeBasis(sample.binormal, sample.normal, sample.tangent);
        quat.setFromRotationMatrix(basis);
        spinAxis.set(0, 0, 1);
        spinQuat.setFromAxisAngle(spinAxis, def.phase + this.time * def.spinSpeed);
        quat.multiply(spinQuat);

        const spawnIn = smooth01(sWrapped / 0.08);
        const ablate = 1.0 - smooth01((s - 0.50) / 0.18);
        const sc = Math.max(0.001, def.baseScale * spawnIn * ablate);
        scaleVec.set(sc * 0.85, sc * 0.85, sc * (1.20 + 0.35 * sample.heat));

        mat4.compose(pos, quat, scaleVec);
        this.crustChunks.setMatrixAt(i, mat4);
        this._chunkHeatArray[i] = sample.heat;
      }

      this.crustChunks.instanceMatrix.needsUpdate = true;
      this._chunkHeatAttr.needsUpdate = true;
    }
  }

  /**
   * Releases all GPU geometries, shader materials, and scene graph nodes.
   */
  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    this._skyCubeRT?.dispose?.();
    this._skyCubeRT = null;
    this._skyReadMaterial = null;
    this._envPMREM?.dispose?.();
    this._envPMREM = null;
    this._megaTexture?.dispose?.();
    this._megaTexture = null;
    this._megaUniforms.uMegaTex.value = null;
    this._megaUniforms.uMegaReady.value = 0.0;
    for (let i = 0; i < this._disposables.length; i++) {
      this._disposables[i]?.dispose?.();
    }
    this._disposables.length = 0;
    this._shaderMaterials.length = 0;
    if (this.scene && this.root) {
      this.scene.remove(this.root);
    }
    if (this.scene && this.skyAnchor) {
      this.scene.remove(this.skyAnchor);
    }
  }
}
