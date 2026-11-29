/**
 * BROADSIDE HYPERION — Shader-Based Ship Explosion FX Materials
 *
 * Pure Three.js GLSL ES 1.00 shaders & headless-safe ShaderMaterial factories for:
 *   1. Toroidal shockwave plasma rings (TorusGeometry, zero UV seam)
 *   2. Domain-warped blackbody plasma spheres (seamless 3D unit-sphere coordinates)
 *   3. Post-climax smoke & internal-ember clouds (blast-center directional lighting)
 *   4. Spherical supersonic shockwave shell (Fresnel + Mach-front edge + wisps)
 *
 * Zero DOM or WebGL-context assumptions. Zero emojis.
 */

import * as THREE from 'three';

/**
 * Strict GLSL ES 1.00 3D value noise & 3-octave FBM shared across explosion shaders.
 */
export const GLSL_EXPLOSION_NOISE = `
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
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 3; i++) {
    sum += amp * noise3(p);
    p = p * 2.07 + vec3(17.1, 31.7, 11.3);
    amp *= 0.5;
  }
  return sum * 1.142857;
}
`;

const GLSL_BLACKBODY_4 = `
vec3 blackbody4(float cool) {
  float c = clamp(cool, 0.0, 1.0) * 3.0;
  vec3 c0 = vec3(1.0, 0.99, 0.94);
  vec3 c1 = vec3(1.0, 0.87, 0.28);
  vec3 c2 = vec3(0.98, 0.45, 0.09);
  vec3 c3 = vec3(0.72, 0.11, 0.11);
  vec3 ab = mix(c0, c1, clamp(c, 0.0, 1.0));
  vec3 bc = mix(c1, c2, clamp(c - 1.0, 0.0, 1.0));
  vec3 cd = mix(c2, c3, clamp(c - 2.0, 0.0, 1.0));
  float s1 = step(1.0, c);
  float s2 = step(2.0, c);
  return mix(mix(ab, bc, s1), cd, s2);
}
`;

/**
 * Exposes `.opacity` (get/set) and `.color` (get/set) on a ShaderMaterial
 * backed by its shader uniforms, matching MeshBasicMaterial ergonomics.
 *
 * @param {THREE.ShaderMaterial} mat
 * @param {string} [colorUniform='uColor']
 * @param {string} [opacityUniform='uOpacity']
 * @returns {THREE.ShaderMaterial}
 */
export function attachMaterialCompat(mat, colorUniform = 'uColor', opacityUniform = 'uOpacity') {
  Object.defineProperty(mat, 'opacity', {
    configurable: true,
    enumerable: true,
    get() {
      return mat.uniforms[opacityUniform].value;
    },
    set(value) {
      mat.uniforms[opacityUniform].value = value;
    },
  });

  Object.defineProperty(mat, 'color', {
    configurable: true,
    enumerable: true,
    get() {
      return mat.uniforms[colorUniform].value;
    },
    set(value) {
      const target = mat.uniforms[colorUniform].value;
      if (value && value.isColor) {
        target.copy(value);
      } else if (value !== undefined && value !== null) {
        target.set(value);
      }
    },
  });

  return mat;
}

// ---------------------------------------------------------------------------
// 1. Toroidal Shockwave Plasma Rings
// ---------------------------------------------------------------------------

export const EXPLOSION_RING_VERTEX_SHADER = `
uniform float uTime;
uniform float uProgress;
uniform float uTube;
uniform float uSeed;

varying float vTheta;
varying float vPhi;
varying float vRadialOut;
varying vec3 vNormal;
varying vec3 vViewDir;

void main() {
  float theta = uv.x * 6.2831853;
  float phi = uv.y * 6.2831853;
  vTheta = theta;
  vPhi = phi;

  vec2 xyDir = length(position.xy) > 0.0001 ? normalize(position.xy) : vec2(1.0, 0.0);
  vRadialOut = dot(normalize(normal), vec3(xyDir, 0.0));

  float prog = clamp(uProgress, 0.0, 1.0);
  float ph = uTime * 2.2 + uSeed * 6.2831853;
  float billow =
    0.55 * sin(theta * 3.0 + phi * 2.0 + ph) +
    0.30 * cos(theta * 5.0 - phi * 3.0 - ph * 1.3) +
    0.15 * sin(theta * 8.0 + phi * 5.0 + ph * 1.7);
  float dispScale = uTube * (0.18 + 0.36 * prog);
  vec3 displaced = position + normal * (billow * dispScale);

  vec4 mvPos = modelViewMatrix * vec4(displaced, 1.0);
  vNormal = normalize(normalMatrix * normal);
  vViewDir = normalize(-mvPos.xyz);
  gl_Position = projectionMatrix * mvPos;
}
`;

export const EXPLOSION_RING_FRAGMENT_SHADER = `
precision highp float;

uniform vec3 uColor;
uniform float uOpacity;
uniform vec3 uTint;
uniform float uTintMix;
uniform float uSeed;
uniform float uTime;
uniform float uProgress;

varying float vTheta;
varying float vPhi;
varying float vRadialOut;
varying vec3 vNormal;
varying vec3 vViewDir;

${GLSL_EXPLOSION_NOISE}
${GLSL_BLACKBODY_4}

void main() {
  float ct = cos(vTheta);
  float st = sin(vTheta);
  float cp = cos(vPhi);
  float sp = sin(vPhi);

  vec3 p = vec3(
    ct * (2.6 + 0.85 * cp),
    st * (2.6 + 0.85 * cp),
    sp * 1.45
  ) + vec3(uSeed * 3.7, uSeed * 1.9, uTime * 0.65);

  vec3 warp = vec3(
    fbm3(p + vec3(0.0, uTime * 0.4, 0.0)),
    fbm3(p + vec3(5.2, 1.3, -uTime * 0.35)),
    fbm3(p + vec3(-2.7, 7.1, uTime * 0.3))
  );
  float w = fbm3(p + 1.35 * warp);

  float streak = pow(max(0.0001, 1.0 - abs(2.0 * w - 1.0)), 4.5);
  float fresnel = pow(max(0.0001, abs(dot(normalize(vNormal), normalize(vViewDir)))), 1.65);
  float shockFront = smoothstep(-0.25, 0.85, vRadialOut);

  float prog = clamp(uProgress, 0.0, 1.0);
  float coolVal = clamp(prog * 0.95 + (1.0 - w) * 0.28 - streak * 0.32 - shockFront * 0.14, 0.0, 1.0);
  vec3 bb = blackbody4(coolVal);
  vec3 tintTarget = mix(uColor, uTint, clamp(uTintMix, 0.0, 1.0));
  vec3 col = mix(bb, tintTarget * (0.45 + 0.85 * bb), 0.38 + 0.32 * clamp(uTintMix, 0.0, 1.0));
  col += vec3(1.0, 0.95, 0.82) * streak * (0.65 - 0.35 * prog) * (0.4 + 0.6 * shockFront);

  float breakup = smoothstep(
    clamp(prog * 1.15 - 0.35, 0.0, 0.92),
    clamp(prog * 1.15 + 0.18, 0.08, 1.0),
    w + 0.25 * streak + 0.22 * shockFront
  );
  float alpha = clamp(uOpacity, 0.0, 1.0)
    * fresnel
    * (0.35 + 0.65 * shockFront)
    * (0.45 + 0.55 * w + 0.35 * streak)
    * breakup;

  if (alpha < 0.002) discard;
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
}
`;

/**
 * Creates a toroidal plasma shockwave ShaderMaterial tailored for TorusGeometry.
 */
export function createExplosionRingMaterial({
  color = 0xfef08a,
  opacity = 0.85,
  tint = null,
  tintMix = 0.0,
  tube = 1.5,
  seed = 0.0,
} = {}) {
  const baseColor = new THREE.Color(color);
  const tintColor = tint !== null && tint !== undefined ? new THREE.Color(tint) : baseColor.clone();
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: baseColor },
      uOpacity: { value: opacity },
      uTint: { value: tintColor },
      uTintMix: { value: tint !== null && tint !== undefined ? tintMix : 0.0 },
      uTube: { value: tube },
      uSeed: { value: seed },
      uTime: { value: 0.0 },
      uProgress: { value: 0.0 },
    },
    vertexShader: EXPLOSION_RING_VERTEX_SHADER,
    fragmentShader: EXPLOSION_RING_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    side: THREE.FrontSide,
  });
  return attachMaterialCompat(mat, 'uColor', 'uOpacity');
}

// ---------------------------------------------------------------------------
// 2. Domain-Warped Blackbody Plasma Spheres
// ---------------------------------------------------------------------------

export const EXPLOSION_PLASMA_VERTEX_SHADER = `
uniform float uTime;
uniform float uProgress;
uniform float uSeed;
uniform float uDisplace;

varying vec3 vDir;
varying vec3 vNormal;
varying vec3 vViewDir;

void main() {
  vec3 dir = normalize(position);
  vDir = dir;

  float prog = clamp(uProgress, 0.0, 1.0);
  float ph = uTime * 2.4 + uSeed * 6.2831853;
  float boil =
    0.50 * sin(dir.x * 5.3 + ph) * cos(dir.y * 4.7 - ph * 0.8) +
    0.32 * sin(dir.y * 8.1 - dir.z * 6.9 + ph * 1.25) +
    0.18 * cos(dir.z * 11.7 + dir.x * 9.3 - ph * 1.6);

  vec3 displaced = position + normal * (boil * uDisplace * (0.25 + 0.75 * prog));
  vec4 mvPos = modelViewMatrix * vec4(displaced, 1.0);
  vNormal = normalize(normalMatrix * normal);
  vViewDir = normalize(-mvPos.xyz);
  gl_Position = projectionMatrix * mvPos;
}
`;

export const EXPLOSION_PLASMA_FRAGMENT_SHADER = `
precision highp float;

uniform vec3 uColor;
uniform float uOpacity;
uniform vec3 uTint;
uniform float uTintMix;
uniform float uSeed;
uniform float uNoiseScale;
uniform float uFresnelPow;
uniform float uHotBias;
uniform float uCrustStrength;
uniform float uTime;
uniform float uProgress;

varying vec3 vDir;
varying vec3 vNormal;
varying vec3 vViewDir;

${GLSL_EXPLOSION_NOISE}
${GLSL_BLACKBODY_4}

void main() {
  vec3 dir = normalize(vDir);
  float prog = clamp(uProgress, 0.0, 1.0);

  vec3 p = dir * uNoiseScale + vec3(uSeed * 7.3, uSeed * 13.1, uTime * 0.45);
  vec3 warp = vec3(
    fbm3(p + vec3(0.0, uTime * 0.35, 0.0)),
    fbm3(p + vec3(4.7, -uTime * 0.3, 2.3)),
    fbm3(p + vec3(-3.1, 6.2, uTime * 0.25))
  );
  float n = fbm3(p + 1.45 * warp);

  float ridge = pow(max(0.0001, 1.0 - abs(2.0 * n - 1.0)), 3.2);
  float fresnel = pow(max(0.0001, abs(dot(normalize(vNormal), normalize(vViewDir)))), max(0.0001, uFresnelPow));

  float heat = clamp((1.0 - prog) * 0.85 + uHotBias + ridge * 0.42 - (1.0 - n) * 0.35, 0.0, 1.0);
  vec3 bb = blackbody4(1.0 - heat);
  vec3 tintColor = mix(uColor, uTint, clamp(uTintMix, 0.0, 1.0));
  vec3 col = mix(bb, bb * tintColor * 1.15, 0.35 + 0.35 * clamp(uTintMix, 0.0, 1.0));
  col += vec3(1.0, 0.96, 0.88) * ridge * (0.45 + 0.45 * (1.0 - prog));

  float crustCut = smoothstep(0.18, 0.56, n + ridge * 0.25 - prog * 0.25);
  float crustMask = mix(1.0, crustCut, clamp(uCrustStrength, 0.0, 1.0) * (0.25 + 0.75 * prog));
  col *= mix(0.22, 1.0, crustMask);

  float alpha = clamp(uOpacity, 0.0, 1.0)
    * fresnel
    * mix(0.45, 1.0, crustMask)
    * (0.55 + 0.45 * n + 0.25 * ridge);

  if (alpha < 0.002) discard;
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
}
`;

/**
 * Creates a seamless 3D domain-warped blackbody plasma sphere ShaderMaterial.
 */
export function createExplosionPlasmaMaterial({
  color = 0xfff4c2,
  opacity = 0.9,
  tint = null,
  tintMix = 0.0,
  seed = 0.0,
  noiseScale = 2.8,
  displace = 0.14,
  fresnelPow = 1.55,
  hotBias = 0.2,
  crustStrength = 0.85,
  blending = THREE.AdditiveBlending,
} = {}) {
  const baseColor = new THREE.Color(color);
  const tintColor = tint !== null && tint !== undefined ? new THREE.Color(tint) : baseColor.clone();
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: baseColor },
      uOpacity: { value: opacity },
      uTint: { value: tintColor },
      uTintMix: { value: tint !== null && tint !== undefined ? tintMix : 0.0 },
      uSeed: { value: seed },
      uNoiseScale: { value: noiseScale },
      uDisplace: { value: displace },
      uFresnelPow: { value: fresnelPow },
      uHotBias: { value: hotBias },
      uCrustStrength: { value: crustStrength },
      uTime: { value: 0.0 },
      uProgress: { value: 0.0 },
    },
    vertexShader: EXPLOSION_PLASMA_VERTEX_SHADER,
    fragmentShader: EXPLOSION_PLASMA_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    blending,
  });
  return attachMaterialCompat(mat, 'uColor', 'uOpacity');
}

// ---------------------------------------------------------------------------
// 3. Post-Climax Smoke & Internal-Ember Clouds
// ---------------------------------------------------------------------------

export const EXPLOSION_SMOKE_VERTEX_SHADER = `
uniform float uTime;
uniform float uProgress;
uniform float uSeed;
uniform float uDisplace;

varying vec3 vDir;
varying vec3 vNormal;
varying vec3 vViewDir;

void main() {
  vec3 dir = normalize(position);
  vDir = dir;

  float prog = clamp(uProgress, 0.0, 1.0);
  float ph = uTime * 1.3 + uSeed * 6.2831853;
  float billow =
    0.55 * sin(dir.x * 4.1 + ph) * cos(dir.z * 3.7 - ph * 0.7) +
    0.30 * sin(dir.y * 6.3 + dir.x * 5.1 + ph * 1.1) +
    0.15 * cos(dir.z * 8.9 - dir.y * 7.3 - ph * 1.4);

  vec3 displaced = position + normal * (billow * uDisplace * (0.35 + 0.65 * prog));
  vec4 mvPos = modelViewMatrix * vec4(displaced, 1.0);
  vNormal = normalize(normalMatrix * normal);
  vViewDir = normalize(-mvPos.xyz);
  gl_Position = projectionMatrix * mvPos;
}
`;

export const EXPLOSION_SMOKE_FRAGMENT_SHADER = `
precision highp float;

uniform vec3 uColor;
uniform float uOpacity;
uniform vec3 uTint;
uniform float uTintMix;
uniform float uSeed;
uniform vec3 uBlastDir;
uniform float uTime;
uniform float uProgress;

varying vec3 vDir;
varying vec3 vNormal;
varying vec3 vViewDir;

${GLSL_EXPLOSION_NOISE}

void main() {
  vec3 dir = normalize(vDir);
  float prog = clamp(uProgress, 0.0, 1.0);
  vec3 blastAxis = normalize(uBlastDir + vec3(0.0, 0.00001, 0.0));
  float centerFacing = pow(max(0.0001, clamp(dot(dir, -blastAxis) * 0.5 + 0.5, 0.0, 1.0)), 1.75);

  vec3 p = dir * 2.4 + vec3(uSeed * 9.1, uSeed * 4.3, uTime * 0.22);
  vec3 warp = vec3(
    fbm3(p + vec3(0.0, uTime * 0.15, 0.0)),
    fbm3(p + vec3(3.9, 1.7, -uTime * 0.12)),
    fbm3(p + vec3(-4.2, 5.1, uTime * 0.14))
  );
  float n = fbm3(p + 1.25 * warp);

  float crack = pow(max(0.0001, 1.0 - abs(2.0 * n - 1.0)), 3.6);
  float emberHeat = crack * centerFacing * (1.0 - prog * 0.88);

  vec3 soot = mix(uColor * 0.45, uColor * 1.15, n);
  vec3 emberCol = mix(uTint, vec3(1.0, 0.82, 0.42), clamp(emberHeat * 1.4, 0.0, 1.0));
  vec3 col = mix(soot, emberCol, clamp(emberHeat * (0.75 + clamp(uTintMix, 0.0, 1.0)), 0.0, 1.0));

  float fresnel = pow(max(0.0001, abs(dot(normalize(vNormal), normalize(vViewDir)))), 1.45);
  float density = smoothstep(0.15, 0.78, n + 0.25 * (1.0 - prog));
  float alpha = clamp(uOpacity, 0.0, 1.0) * fresnel * density;

  if (alpha < 0.002) discard;
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
}
`;

/**
 * Creates a post-climax smoke & internal-ember ShaderMaterial.
 */
export function createExplosionSmokeMaterial({
  color = 0x2c2338,
  opacity = 0.0,
  tint = 0xff7a1a,
  tintMix = 0.25,
  seed = 0.0,
  blastDir = null,
  displace = 0.16,
} = {}) {
  let safeBlastDir;
  if (blastDir && typeof blastDir.x === 'number') {
    const vec = new THREE.Vector3(blastDir.x, blastDir.y || 0, blastDir.z || 0);
    safeBlastDir = vec.lengthSq() < 1e-6 ? new THREE.Vector3(0, 1, 0) : vec.normalize();
  } else {
    safeBlastDir = new THREE.Vector3(0, 1, 0);
  }

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(color) },
      uOpacity: { value: opacity },
      uTint: { value: new THREE.Color(tint) },
      uTintMix: { value: tintMix },
      uSeed: { value: seed },
      uBlastDir: { value: safeBlastDir },
      uDisplace: { value: displace },
      uTime: { value: 0.0 },
      uProgress: { value: 0.0 },
    },
    vertexShader: EXPLOSION_SMOKE_VERTEX_SHADER,
    fragmentShader: EXPLOSION_SMOKE_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
  });
  return attachMaterialCompat(mat, 'uColor', 'uOpacity');
}

// ---------------------------------------------------------------------------
// 4. Spherical Supersonic Shockwave Shell
// ---------------------------------------------------------------------------

export const EXPLOSION_SHOCK_VERTEX_SHADER = `
uniform float uTime;
uniform float uProgress;
uniform float uSeed;

varying vec3 vDir;
varying vec3 vNormal;
varying vec3 vViewDir;

void main() {
  vec3 dir = normalize(position);
  vDir = dir;

  float prog = clamp(uProgress, 0.0, 1.0);
  float ph = uTime * 3.0 + uSeed * 6.2831853;
  float ripple = 0.015 * sin(dir.x * 9.0 + dir.y * 7.0 + ph) * (1.0 - prog * 0.5);
  vec3 displaced = position + normal * ripple;

  vec4 mvPos = modelViewMatrix * vec4(displaced, 1.0);
  vNormal = normalize(normalMatrix * normal);
  vViewDir = normalize(-mvPos.xyz);
  gl_Position = projectionMatrix * mvPos;
}
`;

export const EXPLOSION_SHOCK_FRAGMENT_SHADER = `
precision highp float;

uniform vec3 uColor;
uniform float uOpacity;
uniform float uSeed;
uniform float uTime;
uniform float uProgress;

varying vec3 vDir;
varying vec3 vNormal;
varying vec3 vViewDir;

${GLSL_EXPLOSION_NOISE}

void main() {
  vec3 dir = normalize(vDir);
  float prog = clamp(uProgress, 0.0, 1.0);

  float ndotv = abs(dot(normalize(vNormal), normalize(vViewDir)));
  float rim = clamp(1.0 - ndotv, 0.0, 1.0);
  float fresnel = pow(max(0.0001, rim), 2.4);
  float machEdge = pow(max(0.0001, rim), 7.5) * 1.85;

  vec3 p = dir * 3.6 + vec3(uSeed * 5.7, uSeed * 8.9, uTime * 0.85);
  float warp = fbm3(p + vec3(2.1, 4.3, 1.7));
  float wisp = fbm3(p + vec3(warp * 1.1));
  float shimmer = pow(max(0.0001, wisp), 1.8) * (0.28 + 0.72 * fresnel);

  vec3 col = mix(uColor, vec3(1.0, 1.0, 1.0), clamp(machEdge * 0.6 + shimmer * 0.35, 0.0, 1.0));
  float env = clamp(fresnel * (0.45 + 0.75 * wisp) + machEdge + shimmer * 0.25, 0.0, 1.4);
  float alpha = clamp(uOpacity, 0.0, 1.0) * env * (1.0 - prog * 0.35);

  if (alpha < 0.001) discard;
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
}
`;

/**
 * Creates a spherical supersonic shockwave shell ShaderMaterial.
 */
export function createExplosionShockMaterial({
  color = 0xffffff,
  opacity = 0.35,
  seed = 0.0,
} = {}) {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(color) },
      uOpacity: { value: opacity },
      uSeed: { value: seed },
      uTime: { value: 0.0 },
      uProgress: { value: 0.0 },
    },
    vertexShader: EXPLOSION_SHOCK_VERTEX_SHADER,
    fragmentShader: EXPLOSION_SHOCK_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  return attachMaterialCompat(mat, 'uColor', 'uOpacity');
}
