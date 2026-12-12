/**
 * BROADSIDE HYPERION — Rocinante Zero-Texture Procedural GLSL ES 1.00 Hull Shader
 *
 * MeshStandardMaterial + onBeforeCompile procedural armor plating, MCRN accent
 * chevrons/stripes, carbon heat-shielding ribbing, and glowing sensor slits so
 * Rocinante responds identically to PMREM IBL and explosion PointLights.
 * Zero DataTextures, canvases, or image allocations.
 */

import * as THREE from 'three';
import { getAlliance } from '../../shared/alliances/alliance-registry.js';

export const ROCI_VERTEX_COMMON = /* glsl */ `
attribute float aRegion;

varying vec3 vRociLocalPos;
varying vec3 vRociLocalNormal;
varying float vRociRegion;
`;

export const ROCI_VERTEX_BEGIN = /* glsl */ `
vRociLocalPos = position / 1.15;
vRociLocalNormal = normalize(normal);
vRociRegion = aRegion;
`;

export const ROCI_FRAGMENT_COMMON = /* glsl */ `
uniform vec3 uTeamPrimary;
uniform vec3 uTeamAccent;

varying vec3 vRociLocalPos;
varying vec3 vRociLocalNormal;
varying float vRociRegion;

float rociHash31(vec3 p) {
  return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453);
}

float rociSeamMask(vec3 p, vec3 scaleVec, float width) {
  vec3 gp = p * scaleVec;
  vec3 fp = fract(gp);
  vec3 edge = min(fp, 1.0 - fp);
  vec3 sx = 1.0 - smoothstep(0.0, width, edge);
  // Exclude the axis aligned with surface normal so seams wrap cleanly on planes
  vec3 an = abs(vRociLocalNormal);
  float wx = (1.0 - an.x) * sx.x;
  float wy = (1.0 - an.y) * sx.y;
  float wz = (1.0 - an.z) * sx.z;
  return clamp(max(wx, max(wy, wz)), 0.0, 1.0);
}
`;

export const ROCI_FRAGMENT_COLOR = /* glsl */ `
// Macro and micro armor plate cells from local hull position
vec3 macroCell = floor(vRociLocalPos * vec3(0.36, 0.48, 0.48));
vec3 microCell = floor(vRociLocalPos * vec3(1.15, 1.45, 1.45));
float macroVar = rociHash31(macroCell) - 0.5;
float microVar = rociHash31(microCell) - 0.5;

float macroSeam = rociSeamMask(vRociLocalPos, vec3(0.36, 0.48, 0.48), 0.045);
float microSeam = rociSeamMask(vRociLocalPos, vec3(1.15, 1.45, 1.45), 0.032);
float seamDark = clamp(macroSeam * 0.72 + microSeam * 0.35, 0.0, 1.0);

// Base MCRN dark charcoal-slate armor palette (#252a33 .. #333a46)
vec3 slateBase = vec3(0.165, 0.192, 0.238);
vec3 gunmetalBase = vec3(0.118, 0.136, 0.172);
vec3 carbonBase = vec3(0.088, 0.098, 0.120);

vec3 albedo = slateBase + vec3(macroVar * 0.042 + microVar * 0.018);
float rociRoughness = 0.48 + macroVar * 0.08;
float rociMetallic = 0.68;
vec3 rociSelfGlow = vec3(0.0);

// Procedural MCRN hull stripes & forward angled chevrons
float chevronCoord = vRociLocalPos.x - abs(vRociLocalPos.y) * 1.35;
float fwdChevron = smoothstep(5.4, 5.7, chevronCoord) * (1.0 - smoothstep(6.7, 7.0, chevronCoord));
float flankStripe = (1.0 - smoothstep(0.35, 0.65, abs(vRociLocalPos.z))) *
  smoothstep(-9.2, -8.8, vRociLocalPos.x) * (1.0 - smoothstep(2.8, 3.2, vRociLocalPos.x));
float procAccent = clamp(max(fwdChevron, flankStripe), 0.0, 1.0);

if (vRociRegion > 3.5) {
  // Region 4.0: carbon heat-shielding / drive collar with crisp ribbing
  float ribAng = (abs(vRociLocalPos.y) + abs(vRociLocalPos.z) > 0.0001) ? atan(vRociLocalPos.z, vRociLocalPos.y) : 0.0;
  float rib = 0.5 + 0.5 * sin(vRociLocalPos.x * 5.2 + ribAng * 4.0);
  albedo = carbonBase + vec3(0.025, 0.028, 0.035) * rib;
  rociRoughness = 0.62;
  rociMetallic = 0.52;
} else if (vRociRegion > 2.5) {
  // Region 3.0: glowing bridge visor / sensor slits
  albedo = vec3(0.08, 0.12, 0.18);
  rociSelfGlow = mix(uTeamPrimary, uTeamAccent, 0.25) * 1.35;
  rociRoughness = 0.18;
  rociMetallic = 0.85;
} else if (vRociRegion > 1.5) {
  // Region 2.0: dark gunmetal keel / pods / struts / fairings
  albedo = gunmetalBase + vec3(macroVar * 0.028 + microVar * 0.012);
  rociRoughness = 0.54;
  rociMetallic = 0.72;
} else if (vRociRegion > 0.5) {
  // Region 1.0: MCRN team & amber/burnt-orange accent stripe bands
  vec3 bandColor = mix(uTeamAccent, uTeamPrimary, smoothstep(-1.0, 4.0, vRociLocalPos.x));
  albedo = bandColor * (0.88 + macroVar * 0.12);
  rociRoughness = 0.36;
  rociMetallic = 0.58;
} else if (procAccent > 0.05) {
  vec3 trimColor = mix(uTeamPrimary, uTeamAccent, fwdChevron);
  albedo = mix(albedo, trimColor * 0.85, procAccent * 0.90);
  rociRoughness = mix(rociRoughness, 0.36, procAccent);
}

// Darken armor seam grooves and add subtle bevel highlight along seam shoulders
float seamShoulder = clamp(macroSeam * (1.0 - smoothstep(0.45, 0.95, macroSeam)), 0.0, 1.0);
albedo = albedo * (1.0 - seamDark * 0.58) + vec3(0.055, 0.065, 0.082) * seamShoulder;

diffuseColor.rgb *= albedo;
`;

export const ROCI_FRAGMENT_ROUGHNESS = /* glsl */ `
roughnessFactor = rociRoughness;
`;

export const ROCI_FRAGMENT_METALNESS = /* glsl */ `
metalnessFactor = rociMetallic;
`;

export const ROCI_FRAGMENT_EMISSIVE = /* glsl */ `
totalEmissiveRadiance += rociSelfGlow;
`;

/**
 * Injects the Rocinante procedural MCRN armor chunks into a Three.js
 * MeshStandardMaterial shader object during `onBeforeCompile`.
 *
 * @param {{ vertexShader: string, fragmentShader: string, uniforms: Record<string, { value: any }> }} shader
 * @param {Record<string, { value: any }>} [uniforms]
 */
export function patchRocinanteShader(shader, uniforms) {
  if (uniforms) {
    shader.uniforms = shader.uniforms || {};
    if (uniforms.uTeamPrimary) shader.uniforms.uTeamPrimary = uniforms.uTeamPrimary;
    if (uniforms.uTeamAccent) shader.uniforms.uTeamAccent = uniforms.uTeamAccent;
  }

  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${ROCI_VERTEX_COMMON}`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>\n${ROCI_VERTEX_BEGIN}`);

  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${ROCI_FRAGMENT_COMMON}`)
    .replace('#include <color_fragment>', `#include <color_fragment>\n${ROCI_FRAGMENT_COLOR}`)
    .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\n${ROCI_FRAGMENT_ROUGHNESS}`)
    .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>\n${ROCI_FRAGMENT_METALNESS}`)
    .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${ROCI_FRAGMENT_EMISSIVE}`);

  return shader;
}

/**
 * Creates a zero-texture MeshStandardMaterial with `onBeforeCompile` MCRN trim
 * for the Rocinante hull, supporting PMREM IBL, PointLights, and SpaceRenderer's
 * hullGlowMaterials (edge dampening / wormhole tint) natively.
 *
 * @param {'alpha'|'omega'|'sigma'} [team='alpha']
 * @returns {THREE.MeshStandardMaterial}
 */
export function createRocinanteHullMaterial(team = 'alpha') {
  const alliance = getAlliance(team);
  const teamPrimary = new THREE.Color(alliance.colorHex);
  const teamAccent = new THREE.Color(alliance.accentHex);

  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0x000000,
    emissiveIntensity: 0,
    roughness: 1.0,
    metalness: 1.0,
    transparent: false,
  });

  mat.isRocinanteShader = true;
  mat.userData.rociUniforms = {
    uTeamPrimary: { value: teamPrimary },
    uTeamAccent: { value: teamAccent },
  };
  mat.customProgramCacheKey = () => 'rocinante-hull-v1';
  mat.onBeforeCompile = (shader) => patchRocinanteShader(shader, mat.userData.rociUniforms);

  return mat;
}
