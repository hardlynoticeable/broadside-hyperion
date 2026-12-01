/**
 * BROADSIDE HYPERION — Rocinante Zero-Texture Procedural GLSL ES 1.00 Hull Shader
 *
 * Pure procedural armor plating, MCRN accent chevrons/stripes, carbon heat-shielding
 * ribbing, glowing sensor slits, and Blinn-Phong metallic lighting matching SpaceRenderer.
 * Zero DataTextures, canvases, or image allocations.
 */

import * as THREE from 'three';

export const ROCI_VERTEX_SHADER = /* glsl */ `
attribute float aRegion;

varying vec3 vLocalPos;
varying vec3 vLocalNormal;
varying vec3 vNormal;
varying vec3 vViewPos;
varying vec3 vKeyDir;
varying vec3 vRimDir;
varying float vRegion;

void main() {
  vLocalPos = position / 1.15;
  vLocalNormal = normalize(normal);
  vNormal = normalize(normalMatrix * normal);
  vRegion = aRegion;

  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  vViewPos = -mvPos.xyz;

  // Match SpaceRenderer.initLighting3D() directional key & rim lights
  vKeyDir = normalize((viewMatrix * vec4(1500.0, -2000.0, 3000.0, 0.0)).xyz);
  vRimDir = normalize((viewMatrix * vec4(-2000.0, 1500.0, -1000.0, 0.0)).xyz);

  gl_Position = projectionMatrix * mvPos;
}
`;

export const ROCI_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uColor;
uniform vec3 uEmissive;
uniform float uEmissiveIntensity;
uniform float uOpacity;
uniform vec3 uTeamPrimary;
uniform vec3 uTeamAccent;

varying vec3 vLocalPos;
varying vec3 vLocalNormal;
varying vec3 vNormal;
varying vec3 vViewPos;
varying vec3 vKeyDir;
varying vec3 vRimDir;
varying float vRegion;

float rociHash31(vec3 p) {
  return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453);
}

float rociSeamMask(vec3 p, vec3 scaleVec, float width) {
  vec3 gp = p * scaleVec;
  vec3 fp = fract(gp);
  vec3 edge = min(fp, 1.0 - fp);
  vec3 sx = 1.0 - smoothstep(0.0, width, edge);
  // Exclude the axis aligned with surface normal so seams wrap cleanly on planes
  vec3 an = abs(vLocalNormal);
  float wx = (1.0 - an.x) * sx.x;
  float wy = (1.0 - an.y) * sx.y;
  float wz = (1.0 - an.z) * sx.z;
  return clamp(max(wx, max(wy, wz)), 0.0, 1.0);
}

void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(vViewPos);

  // Macro and micro armor plate cells from local hull position
  vec3 macroCell = floor(vLocalPos * vec3(0.36, 0.48, 0.48));
  vec3 microCell = floor(vLocalPos * vec3(1.15, 1.45, 1.45));
  float macroVar = rociHash31(macroCell) - 0.5;
  float microVar = rociHash31(microCell) - 0.5;

  float macroSeam = rociSeamMask(vLocalPos, vec3(0.36, 0.48, 0.48), 0.045);
  float microSeam = rociSeamMask(vLocalPos, vec3(1.15, 1.45, 1.45), 0.032);
  float seamDark = clamp(macroSeam * 0.72 + microSeam * 0.35, 0.0, 1.0);

  // Base MCRN dark charcoal-slate armor palette (#252a33 .. #333a46)
  vec3 slateBase = vec3(0.165, 0.192, 0.238);
  vec3 gunmetalBase = vec3(0.118, 0.136, 0.172);
  vec3 carbonBase = vec3(0.088, 0.098, 0.120);

  vec3 albedo = slateBase + vec3(macroVar * 0.042 + microVar * 0.018);
  float roughness = 0.48 + macroVar * 0.08;
  float metallic = 0.68;
  vec3 selfGlow = vec3(0.0);

  // Procedural MCRN hull stripes & forward angled chevrons
  float chevronCoord = vLocalPos.x - abs(vLocalPos.y) * 1.35;
  float fwdChevron = smoothstep(5.4, 5.7, chevronCoord) * (1.0 - smoothstep(6.7, 7.0, chevronCoord));
  float flankStripe = (1.0 - smoothstep(0.35, 0.65, abs(vLocalPos.z))) *
    smoothstep(-9.2, -8.8, vLocalPos.x) * (1.0 - smoothstep(2.8, 3.2, vLocalPos.x));
  float procAccent = clamp(max(fwdChevron, flankStripe), 0.0, 1.0);

  if (vRegion > 3.5) {
    // Region 4.0: carbon heat-shielding / drive collar with crisp ribbing
    float ribAng = (abs(vLocalPos.y) + abs(vLocalPos.z) > 0.0001) ? atan(vLocalPos.z, vLocalPos.y) : 0.0;
    float rib = 0.5 + 0.5 * sin(vLocalPos.x * 5.2 + ribAng * 4.0);
    albedo = carbonBase + vec3(0.025, 0.028, 0.035) * rib;
    roughness = 0.62;
    metallic = 0.52;
  } else if (vRegion > 2.5) {
    // Region 3.0: glowing bridge visor / sensor slits
    albedo = vec3(0.08, 0.12, 0.18);
    selfGlow = mix(uTeamPrimary, uTeamAccent, 0.25) * 1.35;
    roughness = 0.18;
    metallic = 0.85;
  } else if (vRegion > 1.5) {
    // Region 2.0: dark gunmetal keel / pods / struts / fairings
    albedo = gunmetalBase + vec3(macroVar * 0.028 + microVar * 0.012);
    roughness = 0.54;
    metallic = 0.72;
  } else if (vRegion > 0.5) {
    // Region 1.0: MCRN team & amber/burnt-orange accent stripe bands
    vec3 bandColor = mix(uTeamAccent, uTeamPrimary, smoothstep(-1.0, 4.0, vLocalPos.x));
    albedo = bandColor * (0.88 + macroVar * 0.12);
    roughness = 0.36;
    metallic = 0.58;
  } else if (procAccent > 0.05) {
    vec3 trimColor = mix(uTeamPrimary, uTeamAccent, fwdChevron);
    albedo = mix(albedo, trimColor * 0.85, procAccent * 0.90);
    roughness = mix(roughness, 0.36, procAccent);
  }

  // Darken armor seam grooves and add subtle bevel highlight along seam shoulders
  float seamShoulder = clamp(macroSeam * (1.0 - smoothstep(0.45, 0.95, macroSeam)), 0.0, 1.0);
  albedo = albedo * (1.0 - seamDark * 0.58) + vec3(0.055, 0.065, 0.082) * seamShoulder;

  // Blinn-Phong key + cool rim + hemisphere ambient
  vec3 L1 = normalize(vKeyDir);
  vec3 L2 = normalize(vRimDir);
  vec3 H1 = normalize(L1 + V);
  vec3 H2 = normalize(L2 + V);

  float ndl1 = max(dot(N, L1), 0.0);
  float ndl2 = max(dot(N, L2), 0.0);
  float shininess = mix(96.0, 20.0, clamp(roughness, 0.05, 1.0));

  float spec1 = pow(max(0.0001, dot(N, H1)), shininess) * mix(0.35, 1.25, metallic);
  float spec2 = pow(max(0.0001, dot(N, H2)), shininess * 0.75) * 0.45;

  // Hemisphere ambient matching space key/cool-rim contrast
  float hemi = 0.5 + 0.5 * N.z;
  vec3 ambient = mix(vec3(0.045, 0.060, 0.095), vec3(0.110, 0.145, 0.210), hemi);

  // Grazing Fresnel rim sheen
  float fresnel = pow(max(0.0001, 1.0 - max(dot(N, V), 0.0)), 3.2);
  vec3 fresnelCol = mix(vec3(0.16, 0.24, 0.34), uTeamPrimary, 0.28) * fresnel * 0.38;

  vec3 keyColor = vec3(1.0, 0.99, 0.97) * 1.45;
  vec3 rimColor = vec3(0.220, 0.741, 0.973) * 0.72;

  vec3 lit = albedo * (ambient + keyColor * ndl1 + rimColor * ndl2);
  vec3 specTint = mix(vec3(1.0), albedo * 1.8 + vec3(0.25), metallic * 0.65);
  lit += specTint * (keyColor * spec1 * 0.55 + rimColor * spec2 * 0.45);
  lit += fresnelCol + selfGlow;
  lit = lit * uColor + uEmissive * uEmissiveIntensity;

  gl_FragColor = vec4(lit, uOpacity);
}
`;

/**
 * Creates a zero-texture ShaderMaterial for the Rocinante hull, exposing standard
 * `.color`, `.emissive`, `.emissiveIntensity`, `.opacity` properties so SpaceRenderer's
 * hullGlowMaterials (edge dampening / wormhole tint) drives it identically to MeshStandardMaterial.
 *
 * @param {'alpha'|'omega'} [team='alpha']
 * @returns {THREE.ShaderMaterial}
 */
export function createRocinanteHullMaterial(team = 'alpha') {
  const isAlpha = team !== 'omega';
  const colorObj = new THREE.Color(0xffffff);
  const emissiveObj = new THREE.Color(0x000000);
  const teamPrimary = new THREE.Color(isAlpha ? 0x38bdf8 : 0xf43f5e);
  const teamAccent = new THREE.Color(isAlpha ? 0xf59e0b : 0xea580c);

  const mat = new THREE.ShaderMaterial({
    vertexShader: ROCI_VERTEX_SHADER,
    fragmentShader: ROCI_FRAGMENT_SHADER,
    uniforms: {
      uColor: { value: colorObj },
      uEmissive: { value: emissiveObj },
      uEmissiveIntensity: { value: 0 },
      uOpacity: { value: 1.0 },
      uTeamPrimary: { value: teamPrimary },
      uTeamAccent: { value: teamAccent },
    },
    transparent: false,
  });

  mat.isRocinanteShader = true;
  mat.color = colorObj;
  mat.emissive = emissiveObj;

  Object.defineProperty(mat, 'emissiveIntensity', {
    configurable: true,
    enumerable: true,
    get() {
      return mat.uniforms.uEmissiveIntensity.value;
    },
    set(v) {
      mat.uniforms.uEmissiveIntensity.value = Number.isFinite(v) ? v : 0;
    },
  });

  Object.defineProperty(mat, 'opacity', {
    configurable: true,
    enumerable: true,
    get() {
      return mat.uniforms.uOpacity.value;
    },
    set(v) {
      mat.uniforms.uOpacity.value = Number.isFinite(v) ? v : 1.0;
    },
  });

  return mat;
}
