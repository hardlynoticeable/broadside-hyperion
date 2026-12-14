/**
 * BROADSIDE HYPERION — True 3D (Three.js) Tactical Space Renderer
 *
 * Implements a dual-mode rendering pipeline:
 * - Authoritative 3D Scene Graph (Three.js):
 *   - Perspective Camera tilted at 30° tactical pitch with dynamic orbital sweep during 5x slow-mo kill-cam
 *   - Intricate Multi-Layered Capital Starships (Corvette, Frigate, Dreadnought)
 *   - True 3D Barrel Roll on hullRollGroup around longitudinal X-axis
 *   - Articulated 3D hardware: rotating/recoiling turrets, glowing spinal railgun, 6 RCS nozzle pods with ConeGeometry plumes, multi-cone fusion plasma plumes, radiator fin arrays ramping from dark gunmetal to white-hot
 *   - 4-Quadrant 3D Geodesic Hex Shields with WireframeGeometry lattice
 *   - 3D Polyhedral tumbling asteroids with flat shading, dark craters & crystal ore veins
 *   - 3D Singularities with black event horizon, lensed photon-ring billboard, natural blackbody Keplerian accretion disk (stacked soft annuli, Doppler beaming) & faint synchrotron polar jets
 *   - Volumetric-style ion storm nebulae, tumbling debris chunks & orbital munitions derelict
 * - WebGLRenderer in real browser environments with ACESFilmicToneMapping & high performance
 * - 3D-projected fallback rendering onto 2D canvas context for test/headless environments
 * - Static Helper: renderMiniGrid10x10 for Engineer & Spectator PiP Overlays
 * - ZERO Solar Flares and ZERO Asteroid Shadows
 */

import * as THREE from 'three';
import {
  normalizeGeometryUVs,
  applySphericalUVs,
  getAsteroidSkinBitmaps,
  getOreCrystalSkinBitmaps,
  getHullPanelDataTexture,
  getShipHullSkinBitmaps,
  getArmorPlateSkinBitmaps,
  getTeamLiverySkinBitmaps,
  getGreebleSkinBitmaps,
  getCanopyGlassSkinBitmaps,
  getNozzleSkinBitmaps,
  getRadiatorSkinBitmaps,
  getShieldHexSkinBitmap,
  getPlumePlasmaSkinBitmap,
  getRcsGasJetBitmap,
  getDebrisSkinBitmaps,
  getDerelictHullSkinBitmaps,
  getSolarPanelSkinBitmaps,
  getHazardStripeSkinBitmaps,
  getAccretionDiskSkinBitmap,
  getFractureInteriorSkinBitmaps,
  getDustPuffSpriteBitmap,
  getNebulaPuffSpriteBitmaps,
  getNebulaFlashSpriteBitmap,
  getShipLiverySkinBitmaps,
} from './textures.js';
import {
  buildAsteroidShape,
  asteroidRadialScale,
  asteroidEulerAt,
  computeFractureCells,
  assignFractureCell,
} from './asteroid-fracture.js';

import { YAMATO_MODEL } from './yamato-model-data.js';
import { WaveMotionFx } from './wave-motion-fx.js';
import { CosmicBackdrop, COSMIC_BACKDROP_VARIANTS } from './cosmic-backdrop.js';

let _backdropUrlOverride; // undefined until read once; null when absent

/**
 * Session-only `?backdrop=black_hole|megastructure` override, read once (headless-safe).
 * @returns {string|null}
 */
export function getBackdropUrlOverride() {
  if (_backdropUrlOverride !== undefined) return _backdropUrlOverride;
  _backdropUrlOverride = null;
  try {
    if (typeof location !== 'undefined' && location && typeof location.search === 'string'
      && typeof URLSearchParams === 'function') {
      const v = new URLSearchParams(location.search).get('backdrop');
      if (v && COSMIC_BACKDROP_VARIANTS.includes(v)) _backdropUrlOverride = v;
    }
  } catch {
    _backdropUrlOverride = null;
  }
  return _backdropUrlOverride;
}

/** Test hook: forget the cached URL override so the next call re-reads location. */
export function resetBackdropUrlOverrideForTests() {
  _backdropUrlOverride = undefined;
  _megaTimeScaleUrlOverride = undefined;
}

let _megaTimeScaleUrlOverride; // undefined until read once

/**
 * Session-only `?megaTimeScale=<n>` debug multiplier of the megastructure animation clock (previews slow
 * traffic fast). Read once, headless-safe; default 1, clamped to 0..600.
 * @returns {number}
 */
export function getMegaTimeScaleUrlOverride() {
  if (_megaTimeScaleUrlOverride !== undefined) return _megaTimeScaleUrlOverride;
  _megaTimeScaleUrlOverride = 1;
  try {
    if (typeof location !== 'undefined' && location && typeof location.search === 'string'
      && typeof URLSearchParams === 'function') {
      const raw = new URLSearchParams(location.search).get('megaTimeScale');
      const v = raw === null || raw === '' ? NaN : Number(raw);
      if (Number.isFinite(v)) _megaTimeScaleUrlOverride = Math.max(0, Math.min(600, v));
    }
  } catch {
    _megaTimeScaleUrlOverride = 1;
  }
  return _megaTimeScaleUrlOverride;
}

/**
 * Backdrop variant for a snapshot: URL override, else the server's sector.backdrop, else 'black_hole'.
 * @param {object} snapshot
 * @returns {string}
 */
export function resolveBackdropVariant(snapshot) {
  const override = getBackdropUrlOverride();
  if (override) return override;
  const v = snapshot?.sector?.backdrop;
  return COSMIC_BACKDROP_VARIANTS.includes(v) ? v : 'black_hole';
}
import { PostFx } from './post-fx.js';
import { getShipAlliance, getLiveryTeam } from './alliances.js';
import { getAlliance } from '../../shared/alliances/alliance-registry.js';
import {
  createExplosionRingMaterial,
  createExplosionPlasmaMaterial,
  createExplosionShockMaterial,
  createExplosionSmokeMaterial,
} from './explosion-fx.js';
import {
  getYamatoHullGeometry,
  sampleYamatoHull,
  sampleYamatoWidthAtZ,
  sampleYamatoDeckZAtY,
  buildYamatoTurrets,
  buildYamatoFlak,
  buildYamatoTorpedoTubes,
  applyYamatoTurretPoses,
  getCapsuleShieldGeometries,
} from './yamato-mesh.js';
import { turretBodyDir } from './turret-math.js';
import { DREADNOUGHT_TURRETS, DREADNOUGHT_SHIELD_CAPSULE, DREADNOUGHT_SCALE } from './yamato-spec.js';
import { CORVETTE_DIMS, CORVETTE_SCALE, CORVETTE_PDC_MOUNTS, computePdcMountAim } from './rocinante-spec.js';
import { createRocinanteHullMaterial } from './rocinante-shader.js';
import {
  getRocinanteHullGeometry,
  buildRocinanteDriveBell,
  buildRocinantePdcs,
  buildRocinanteRailgun,
  buildRocinanteTorpedoTubes,
  sampleRocinanteSurface,
} from './rocinante-mesh.js';
import {
  FRIGATE_DIMS,
  FRIGATE_SCALE,
  FRIGATE_SHIELD_CAPSULE,
  FRIGATE_TURRETS,
  FRIGATE_TURRET_BARRELS,
  FRIGATE_FIXED_RAILGUN,
  FRIGATE_PDC_MOUNTS,
} from './nebulon-spec.js';
import { NEBULON_MODEL } from './nebulon-model-data.js';
import {
  getNebulonHullGeometry,
  buildNebulonTurrets,
  applyNebulonTurretPoses,
  buildNebulonPdcs,
  buildNebulonRailgun,
  buildNebulonTorpedoTubes,
  sampleNebulonSurface,
  getNebulonMountPoints,
} from './nebulon-mesh.js';
import {
  BATTLESTAR_DIMS,
  BATTLESTAR_TURRETS,
  BATTLESTAR_TURRET_BARRELS,
  BATTLESTAR_PDC_MOUNTS,
  BATTLESTAR_TORPEDO_TUBES,
} from './galactica-spec.js';
import { GALACTICA_MODEL } from './galactica-model-data.js';
import {
  getGalacticaHullGeometry,
  buildGalacticaTurrets,
  applyGalacticaTurretPoses,
  buildGalacticaPdcs,
  buildGalacticaTorpedoTubes,
  sampleGalacticaSurface,
} from './galactica-mesh.js';
import {
  NX01_DIMS,
  NX01_TURRETS,
  NX01_TURRET_BARRELS,
  NX01_POV_EYES,
  NX01_IMPULSE_ENGINES,
} from './nx01-spec.js';
import {
  getNx01HullGeometry,
  buildNx01GlowParts,
  createNx01HullMaterial,
  buildNx01Turrets,
  applyNx01TurretPoses,
  buildNx01TorpedoTubes,
  sampleNx01Surface,
} from './nx01-mesh.js';

/** Dreadnought (Yamato) ship-local dimensions: length / beam / height in metres. */
const DREADNOUGHT_DIMS = { L: YAMATO_MODEL.length, W: 20 * DREADNOUGHT_SCALE, H: 22 * DREADNOUGHT_SCALE };

/**
 * POV eye offsets (ship-local x forward, z up) for the Helm and Weapons cameras.
 * The eyes sit on each ship's command deck and inside its shield: dreadnought on the Yamato
 * bridge tower forward face (inside the capsule), frigate on the Nebulon-B forward pod
 * upper bridge brow (inside the capsule), corvette in the nose cockpit canopy,
 * battlestar on the Galactica alligator-head bridge brow and upper dorsal CIC spire.
 * @param {string} hullClass
 * @returns {{ helm: { x: number, z: number }, weapons: { x: number, z: number } }}
 */
export function getPovEyeOffsets(hullClass) {
  if (hullClass === 'nx01') {
    return {
      helm: { x: NX01_POV_EYES.helm.x, z: NX01_POV_EYES.helm.z },
      weapons: { x: NX01_POV_EYES.weapons.x, z: NX01_POV_EYES.weapons.z },
    };
  }
  if (hullClass === 'battlestar') {
    return {
      helm: { x: 205, z: 30 },
      weapons: { x: 15, z: 48 },
    };
  }
  if (hullClass === 'dreadnought') {
    return {
      helm: { x: -6.5 * DREADNOUGHT_SCALE, z: 19.5 * DREADNOUGHT_SCALE },
      weapons: { x: -9 * DREADNOUGHT_SCALE, z: 20.8 * DREADNOUGHT_SCALE },
    };
  }
  if (hullClass === 'corvette') {
    return {
      helm: { x: 16.8 * CORVETTE_SCALE, z: 2.6 * CORVETTE_SCALE },
      weapons: { x: 16.0 * CORVETTE_SCALE, z: 3.2 * CORVETTE_SCALE },
    };
  }
  return {
    helm: { x: 25.0 * FRIGATE_SCALE, z: 8.6 * FRIGATE_SCALE },
    weapons: { x: 23.8 * FRIGATE_SCALE, z: 9.4 * FRIGATE_SCALE },
  };
}

/** Cap on the WebGL backing-store pixel ratio (fill-rate saver on high-DPI tablets). */
export const MAX_RENDER_PIXEL_RATIO = 1.5;
/** Floor for the quality-driven WebGL pixel ratio (the canvas is CSS-stretched below 1). */
export const MIN_RENDER_PIXEL_RATIO = 0.5;
/** 20 Hz refresh interval (ms) for PiP WebGLRenderTargets. */
export const PIP_REFRESH_INTERVAL_MS = 50;
export const PIP_TARGET_WIDTH = 256;
export const PIP_TARGET_HEIGHT = 192;

const ROCK_BIT_INSTANCED_CAPACITY = 128;
const DEBRIS_INSTANCED_CAPACITY = 64;
const SPARK_INSTANCED_CAPACITY = 160;

export const BSG_HULL_RADII = { corvette: 46, frigate: 300, dreadnought: Math.round(90 * DREADNOUGHT_SCALE), battlestar: 360, nx01: 130 };

export const RCS_JET_SPECS = {
  corvette:    { nozzleScale: 0.71, plumeLength: 7.5,  outerRadius: 1.67, coreLengthRatio: 0.64, coreRadiusRatio: 0.42 },
  frigate:     { nozzleScale: 3.0,  plumeLength: 32.0, outerRadius: 6.8,  coreLengthRatio: 0.64, coreRadiusRatio: 0.42 },
  dreadnought: { nozzleScale: 2.75, plumeLength: 28.5, outerRadius: 5.7,  coreLengthRatio: 0.64, coreRadiusRatio: 0.42 },
  battlestar:  { nozzleScale: 4.4,  plumeLength: 48.0, outerRadius: 9.5,  coreLengthRatio: 0.64, coreRadiusRatio: 0.42 },
  nx01:        { nozzleScale: 2.2,  plumeLength: 24.0, outerRadius: 5.0,  coreLengthRatio: 0.64, coreRadiusRatio: 0.42 },
};
const RCS_PLUME_OUTER_OPACITY = 0.11;
const RCS_PLUME_CORE_OPACITY = 0.19;

function orientGeometryAlongDir(geo, dir) {
  const [dx, dy, dz] = dir;
  if (dx === 0 && dy === 1 && dz === 0) return geo;
  if (dx === 0 && dy === -1 && dz === 0) return geo.rotateZ(Math.PI);
  if (dx === 0 && dy === 0 && dz === 1) return geo.rotateX(Math.PI / 2);
  if (dx === 0 && dy === 0 && dz === -1) return geo.rotateX(-Math.PI / 2);
  const q = new THREE.Quaternion().setFromUnitVectors(
    new THREE.Vector3(0, 1, 0),
    new THREE.Vector3(dx, dy, dz).normalize()
  );
  return geo.applyQuaternion(q);
}

function createRcsPlumeConeGeo(radius, height, dir) {
  const geo = new THREE.ConeGeometry(radius, height, 16, 2, true);
  geo.rotateX(Math.PI);             // apex (point) at y = -h/2, wide open rim at y = +h/2
  geo.translate(0, height / 2, 0);  // apex at (0, 0, 0), wide open rim at (0, +h, 0)
  orientGeometryAlongDir(geo, dir); // apex stays at (0, 0, 0), expands outward along +dir
  return geo;
}

function getEffectiveMainThrottle(ship) {
  const md = ship?.mainDrive;
  if (
    !md ||
    md.isFiring === false ||
    md.powered === false ||
    (md.health !== undefined && md.health <= 0) ||
    (ship?.powerMap?.main_drive !== undefined && ship.powerMap.main_drive <= 0)
  ) {
    return 0;
  }
  return md.throttle || (md.isFiring ? 1.0 : 0);
}

// ---------------------------------------------------------------------------
// Main-drive exhaust: outline-free additive plasma shader + nozzle gleam sprite
// ---------------------------------------------------------------------------
// The cones are open-ended and their shader fades alpha to zero at the silhouette
// (view-dependent Fresnel) and along the length, so no cone edge or cap outline is
// ever visible. The core writes HDR values (> 1) so PostFx bloom turns it into a
// bright gleam; a camera-facing glare sprite at each nozzle adds the lens flare.

/** Visual gimbal smoothing: critically damped spring, ~98% settled after 0.5 s. */
export const GIMBAL_VISUAL_OMEGA = 12.0;

/**
 * One critically damped spring step (exact for any dt, so it is stable at 30 FPS).
 * Mutates and returns `state` ({ value, vel }).
 */
export function stepCriticalSpring(state, target, dt, omega = GIMBAL_VISUAL_OMEGA) {
  const h = Math.max(0, Math.min(0.25, Number.isFinite(dt) ? dt : 0));
  const d = state.value - target;
  const tmp = (state.vel + omega * d) * h;
  const e = Math.exp(-omega * h);
  state.value = target + (d + tmp) * e;
  state.vel = (state.vel - omega * tmp) * e;
  return state;
}

const DRIVE_EXHAUST_VERTEX_SHADER = `
varying vec3 vNormalV;
varying vec3 vViewPos;
varying float vAxial;
void main() {
  vAxial = uv.y;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vViewPos = mv.xyz;
  vNormalV = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * mv;
}
`;

const DRIVE_EXHAUST_FRAGMENT_SHADER = `
uniform vec3 uColor;
uniform float uTime;
uniform float uIntensity;
uniform float uCore;
uniform float uSeed;
varying vec3 vNormalV;
varying vec3 vViewPos;
varying float vAxial;
void main() {
  vec3 n = normalize(vNormalV);
  vec3 v = normalize(-vViewPos);
  float facing = clamp(abs(dot(n, v)), 0.0, 1.0);
  float rim = facing * facing * (3.0 - 2.0 * facing);
  rim = pow(max(rim, 1e-4), mix(2.2, 1.2, uCore));
  float t = clamp(vAxial, 0.0, 1.0);
  float lenFade = pow(max(1.0 - t, 1e-4), mix(2.4, 1.5, uCore));
  float lip = smoothstep(0.0, 0.05, t);
  float flick = 0.86 + 0.14 * sin(uTime * 47.0 + uSeed) * sin(uTime * 29.0 + uSeed * 1.7);
  float band = 0.5 + 0.5 * cos(t * 30.0 - uTime * 22.0 + uSeed);
  float diamonds = 0.78 + 0.45 * band * band * band * band * (1.0 - t) * uCore;
  float a = rim * lenFade * lip * flick * diamonds * uIntensity;
  float whiteness = mix(0.55 * exp(-t * 3.5), exp(-t * 1.4), uCore);
  vec3 hot = vec3(1.0, 0.97, 0.92);
  vec3 col = mix(uColor, hot, clamp(whiteness, 0.0, 1.0));
  float hdr = mix(1.1, 3.4, uCore) * (1.0 + 1.8 * exp(-t * 7.0));
  gl_FragColor = vec4(col * a * hdr, 1.0);
}
`;

const _driveExhaustGeoCache = new Map();

/** Open-ended cone, wide base at x = 0 (the nozzle), apex at x = -len (the tail). Shared, never dispose. */
function getDriveExhaustConeGeo(radius, len, radial = 24) {
  const key = `${radius.toFixed(3)}:${len.toFixed(3)}:${radial}`;
  let geo = _driveExhaustGeoCache.get(key);
  if (!geo) {
    geo = new THREE.ConeGeometry(radius, len, radial, 12, true);
    geo.rotateZ(Math.PI / 2);
    geo.translate(-len * 0.5, 0, 0);
    _driveExhaustGeoCache.set(key, geo);
  }
  return geo;
}

function createDriveExhaustMaterial(colorHex, isCore, seed = 0) {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(colorHex) },
      uTime: { value: 0 },
      uIntensity: { value: 1 },
      uCore: { value: isCore ? 1 : 0 },
      uSeed: { value: seed },
    },
    vertexShader: DRIVE_EXHAUST_VERTEX_SHADER,
    fragmentShader: DRIVE_EXHAUST_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  mat.userData.driveExhaust = true;
  return mat;
}

let _driveGlareTexture = null;

/** Cached 128x128 nozzle gleam: hot core, soft halo, long horizontal lens streak. Never dispose. */
export function getDriveGlareTexture() {
  if (_driveGlareTexture) return _driveGlareTexture;
  const size = 128;
  const border = 4;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      if (x < border || y < border || x >= size - border || y >= size - border) continue;
      const dx = ((x + 0.5) / size) * 2 - 1;
      const dy = ((y + 0.5) / size) * 2 - 1;
      const r = Math.hypot(dx, dy);
      const edge = Math.pow(Math.max(0, 1 - dx * dx), 2) * Math.pow(Math.max(0, 1 - dy * dy), 2);
      const core = Math.exp(-r * r * 60);
      const halo = 0.45 * Math.exp(-r * 4.5) * Math.max(0, 1 - r);
      const streakH = 0.85 * Math.exp(-Math.abs(dy) * 70) * Math.exp(-Math.abs(dx) * 1.8);
      const streakV = 0.22 * Math.exp(-Math.abs(dx) * 110) * Math.exp(-Math.abs(dy) * 4.5);
      const val = Math.min(1, (core + halo + streakH + streakV) * edge);
      const c = Math.round(255 * val);
      data[i] = c;
      data[i + 1] = c;
      data[i + 2] = c;
      data[i + 3] = c;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  _driveGlareTexture = tex;
  return tex;
}

function _noRaycast() {}

/** Adds one nozzle gleam sprite to the drive plume group and records it for animation. */
function addDriveGlare(group, list, x, y, z, size, colorHex) {
  const tint = new THREE.Color(colorHex).lerp(new THREE.Color(0xffffff), 0.55);
  const mat = new THREE.SpriteMaterial({
    map: getDriveGlareTexture(),
    color: tint,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.name = 'driveGlare';
  sprite.raycast = _noRaycast;
  sprite.position.set(x, y, z);
  sprite.scale.set(size, size, 1);
  sprite.renderOrder = 996;
  group.add(sprite);
  list.push({ sprite, size, seed: list.length * 1.913 });
  return sprite;
}

/**
 * Advances a ship mesh's main-drive exhaust FX (shader time, intensity, gleam sprites).
 * Call after the drive plume group's scale is set for the frame.
 */
export function animateDriveExhaust3D(mesh, dt, throttle) {
  const fx = mesh?.userData?.driveExhaust;
  if (!fx) return;
  fx.time = (fx.time || 0) + Math.max(0, Number.isFinite(dt) ? dt : 0);
  const thr = Math.max(0, Math.min(1.25, throttle || 0));
  const intensity = thr > 0.01 ? 0.35 + 0.65 * Math.min(1, thr) : 0;
  for (const mat of fx.materials) {
    mat.uniforms.uTime.value = fx.time;
    mat.uniforms.uIntensity.value = intensity * (thr > 1 ? thr : 1);
  }
  const sx = Math.max(0.05, Math.abs(mesh.drivePlumeGroup?.scale?.x || 1));
  for (const g of fx.glares) {
    const flick = 0.9 + 0.1 * Math.sin(fx.time * 37 + g.seed) * Math.sin(fx.time * 23 + g.seed * 2.3);
    const s = g.size * (0.75 + 0.35 * Math.min(1, thr)) * flick;
    g.sprite.scale.set(s / sx, s, 1);
    g.sprite.material.opacity = Math.min(1, intensity * 1.05) * flick;
  }
}

function isRcsPlumeActive(ship, th) {
  if (!th) return false;
  if (ship?.powerMap?.rcs_thrusters !== undefined && ship.powerMap.rcs_thrusters <= 0) return false;
  if (th.isFiring === false || th.powered === false) return false;
  if (th.health !== undefined && th.health <= 0) return false;
  return Boolean(th.isFiring || (th.throttle && th.throttle > 0));
}

/**
 * Evaluates whether external optical viewport blackout is active (<4.0s during hyperspace exit reboot).
 *
 * @param {object} myShip
 * @param {string} cameraMode
 * @returns {boolean}
 */
export function isExternalBlackoutActive(myShip, cameraMode) {
  if (cameraMode === 'spectator' || cameraMode === 'bsg_replay') return false;
  const hs = myShip?.hyperspace;
  const stage1Sec = hs?.stage1Sec ?? (myShip?.hullClass === 'battlestar' && hs?.rebootCause !== 'ion_surge' ? 2.0 : 4.0);
  return hs?.state === 'rebooting' && (hs.rebootTimer ?? 0) < stage1Sec;
}

// --- SEEDED PRNG & PROCEDURAL HULL TEXTURE HELPERS (HEADLESS-SAFE) ---

/**
 * Fast 32-bit FNV-1a string hash.
 * @param {string} str
 * @returns {number} 32-bit unsigned integer
 */
export function hashStr(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  }
  return h >>> 0;
}

// --- PHOTON-TORPEDO ENERGY BALL (Gotcha #64) ---

export const PHOTON_FLARE_SIZE = 46;
const PHOTON_TRAIL_LENGTH = 28;
const PHOTON_TRAIL_RADIUS = 4;
const PHOTON_PULSE_AMPLITUDE = 0.1;
const PHOTON_PULSE_RATE = Math.PI * 2 * 5;
export const PHOTON_TORPEDO_STYLES = {
  standard: { key: 'standard', tint: 0xff4d1a, size: 1.0 },
  heavy_torpedoes: { key: 'heavy_torpedoes', tint: 0xff1f3d, size: 1.35 },
  emp_torpedoes: { key: 'emp_torpedoes', tint: 0x4da6ff, size: 1.0 },
  swarm_missiles: { key: 'swarm_missiles', tint: 0xffb020, size: 0.75 },
};
const _photonScratchQ1 = new THREE.Quaternion();
const _photonScratchQ2 = new THREE.Quaternion();
const _PHOTON_AXIS_Z = new THREE.Vector3(0, 0, 1);

export const PHOTON_FLARE_VERTEX_SHADER = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';
// Strict GLSL ES 1.00: no tanh/round/in/out, every float literal has a decimal point.
export const PHOTON_FLARE_FRAGMENT_SHADER = `
  precision highp float;
  uniform float uTime;
  uniform vec3 uTint;
  uniform float uSeed;
  varying vec2 vUv;
  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    float edge = 1.0 - smoothstep(0.8, 1.0, r);
    float theta = atan(p.y, p.x);
    float core = exp(-r * 18.0);
    float glow = exp(-r * 5.0);
    float rays = 0.0;
    for (int i = 0; i < 11; i++) {
      float fi = float(i);
      float h = fract(sin(fi * 12.9898 + uSeed * 78.233) * 43758.5453);
      float h2 = fract(sin(fi * 39.3468 + uSeed * 11.135) * 24634.6345);
      float a = fi * 0.5712 + h * 0.35 + uTime * (0.25 + 0.2 * h2);
      float d = abs(mod(theta - a + 3.14159265, 6.2831853) - 3.14159265);
      float flick = 0.65 + 0.35 * sin(uTime * (38.0 + 26.0 * h2) + fi * 3.1 + uSeed * 6.0);
      float len = (0.3 + 0.6 * h) * flick;
      float ray = exp(-d * (46.0 + 40.0 * h2)) * (1.0 - smoothstep(0.0, len, r));
      rays += ray * (0.55 + 0.45 * h);
    }
    float streak = exp(-abs(p.y) * 38.0) * exp(-abs(p.x) * 2.2) * 0.35;
    float v = (core * 2.2 + glow * 0.9 + rays * 0.9 * exp(-r * 1.2) + streak) * edge;
    vec3 col = mix(uTint, vec3(1.0), clamp(core * 1.6 + glow * 0.25 + rays * 0.15, 0.0, 1.0));
    gl_FragColor = vec4(col * v, clamp(v, 0.0, 1.0) * edge);
  }
`;

function createPhotonFlareMaterial(tint) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uTint: { value: new THREE.Color(tint) },
      uSeed: { value: (tint % 997) / 997 },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: PHOTON_FLARE_VERTEX_SHADER,
    fragmentShader: PHOTON_FLARE_FRAGMENT_SHADER,
  });
}

// --- BLACK HOLE (GRAVITY WELL) LOOK: natural accretion disk, lensed photon ring, faint jets ---
// Strict GLSL ES 1.00 (Gotcha #58): no tanh/round/in/out, every float literal has a decimal point,
// every pow() base is strictly positive.

const BH_NOISE_GLSL = `
  float bhH3(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float bhVn(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(bhH3(i), bhH3(i + vec3(1.0, 0.0, 0.0)), f.x), mix(bhH3(i + vec3(0.0, 1.0, 0.0)), bhH3(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
      mix(mix(bhH3(i + vec3(0.0, 0.0, 1.0)), bhH3(i + vec3(1.0, 0.0, 1.0)), f.x), mix(bhH3(i + vec3(0.0, 1.0, 1.0)), bhH3(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
      f.z);
  }
  float bhFbm(vec3 p) {
    return 0.5 * bhVn(p) + 0.27 * bhVn(p * 2.07 + 3.7) + 0.15 * bhVn(p * 4.13 + 9.1) + 0.08 * bhVn(p * 8.31 + 17.3);
  }
`;

/** Disk ring inner / outer radius as multiples of the event horizon radius. */
export const BLACK_HOLE_DISK_INNER = 1.35;
export const BLACK_HOLE_DISK_OUTER = 5.5;
/** Stacked disk layers: offset along the local disk normal (x horizon), radial scale, alpha, outer-flare weight. */
export const BLACK_HOLE_DISK_LAYERS = [
  { z: 0.0, scale: 1.0, alpha: 0.6, flare: 0.0 },
  { z: 0.13, scale: 1.03, alpha: 0.32, flare: 0.6 },
  { z: -0.13, scale: 1.03, alpha: 0.32, flare: 0.6 },
  { z: 0.3, scale: 1.08, alpha: 0.14, flare: 1.0 },
  { z: -0.3, scale: 1.08, alpha: 0.14, flare: 1.0 },
];

export const BLACK_HOLE_DISK_VERTEX_SHADER = `
  varying vec2 vPos;
  varying float vDopp;
  void main() {
    vPos = position.xy;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    // Orbital tangent (view space) dotted with the camera direction: positive approaching, negative receding.
    vec3 tang = normalize((modelViewMatrix * vec4(-position.y, position.x, 0.0, 0.0)).xyz);
    vDopp = dot(tang, normalize(-mv.xyz));
    gl_Position = projectionMatrix * mv;
  }
`;

export const BLACK_HOLE_DISK_FRAGMENT_SHADER = `
  precision highp float;
  uniform float uTime;
  uniform float uInner;
  uniform float uOuter;
  uniform float uAlpha;
  uniform float uFlare;
  uniform float uSeed;
  varying vec2 vPos;
  varying float vDopp;
  ${BH_NOISE_GLSL}
  float diskNoise(float ang, float lr, float s) {
    vec3 q = vec3(cos(ang) * 1.6, sin(ang) * 1.6, lr * 6.0) + vec3(s * 1.7, s * 3.1, s * 0.9);
    float w = bhFbm(q * 0.7 + vec3(11.0, 5.0, 2.0));
    q.z += (w - 0.5) * 2.2;
    float base = bhFbm(q);
    float fil = bhFbm(vec3(cos(ang) * 3.0, sin(ang) * 3.0, lr * 22.0) + vec3(s, w * 1.5, 5.0));
    float ridge = 1.0 - abs(2.0 * fil - 1.0);
    ridge = ridge * ridge * ridge;
    return base * 0.75 + ridge * 0.55;
  }
  void main() {
    float rad = length(vPos);
    float rr = max(rad / uInner, 1.0);
    float x = clamp((rad - uInner) / (uOuter - uInner), 0.0, 1.0);
    float a = atan(vPos.y, vPos.x);
    float lr = log(rr);
    // Differential Keplerian rotation: omega ~ r^-1.5. Two staggered phases crossfade so the
    // shear stays bounded (each phase resets, with a new seed, while its weight is zero).
    float omega = 0.9 * pow(rr, -1.5);
    float period = 12.0;
    float ph1 = fract(uTime / period);
    float ph2 = fract(uTime / period + 0.5);
    float s1 = uSeed + floor(uTime / period) * 7.13;
    float s2 = uSeed + floor(uTime / period + 0.5) * 7.13 + 3.7;
    float n1 = diskNoise(a - omega * ph1 * period, lr, s1);
    float n2 = diskNoise(a - omega * ph2 * period, lr, s2);
    float w1 = 1.0 - abs(2.0 * ph1 - 1.0);
    float n = n1 * w1 + n2 * (1.0 - w1);

    // Blackbody temperature ramp: white-hot inner edge -> gold -> orange -> dusty red-brown.
    vec3 col = mix(vec3(1.0, 0.95, 0.85), vec3(1.0, 0.72, 0.35), smoothstep(0.0, 0.18, x));
    col = mix(col, vec3(0.95, 0.42, 0.12), smoothstep(0.15, 0.5, x));
    col = mix(col, vec3(0.45, 0.12, 0.04), smoothstep(0.45, 0.95, x));
    float bright = 0.12 + 2.6 * pow(rr, -1.6);

    // Relativistic Doppler beaming (orbital speed ~ r^-0.5): approaching side brighter and whiter.
    float beta = clamp(vDopp, -1.0, 1.0) * pow(rr, -0.5);
    bright *= 1.0 + 0.6 * beta;
    col = mix(col, vec3(1.0, 0.97, 0.94), clamp(beta, 0.0, 1.0) * 0.35);
    col *= mix(vec3(1.0), vec3(1.0, 0.78, 0.6), clamp(-beta, 0.0, 1.0) * 0.5);

    float innerFade = smoothstep(0.0, 0.06, x);
    float outerFade = 1.0 - smoothstep(0.45, 1.0, x + (n - 0.5) * 0.3);
    float layerW = mix(1.0, smoothstep(0.08, 0.6, x), uFlare);
    float lum = bright * (0.3 + 0.9 * n) * innerFade * outerFade * layerW * uAlpha;
    gl_FragColor = vec4(col * max(lum, 0.0), 1.0);
  }
`;

export const BLACK_HOLE_RING_VERTEX_SHADER = 'varying vec2 vPos; void main() { vPos = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';

export const BLACK_HOLE_RING_FRAGMENT_SHADER = `
  precision highp float;
  uniform float uTime;
  uniform float uHorizon;
  uniform vec3 uColor;
  varying vec2 vPos;
  ${BH_NOISE_GLSL}
  void main() {
    float rn = length(vPos) / uHorizon;
    float a = atan(vPos.y, vPos.x);
    float outside = smoothstep(0.98, 1.02, rn);
    // Thin warm-white photon ring with slight flicker.
    float flick = 0.82 + 0.18 * bhVn(vec3(cos(a) * 3.0, sin(a) * 3.0, uTime * 1.7));
    float d = (rn - 1.07) / 0.022;
    float ring = exp(-d * d) * 2.6 * flick;
    // Broad lensed image of the far side of the disk (gold/amber), falling off smoothly.
    float halo = smoothstep(1.03, 1.2, rn) * exp(-(rn - 1.1) * 2.4) * (1.0 - smoothstep(1.7, 2.2, rn));
    halo *= 0.32 * (0.7 + 0.3 * bhVn(vec3(cos(a) * 2.0, sin(a) * 2.0, rn * 3.0 - uTime * 0.3)));
    vec3 col = uColor * ring + vec3(1.0, 0.68, 0.3) * halo;
    gl_FragColor = vec4(col * outside, 1.0);
  }
`;

export const BLACK_HOLE_JET_VERTEX_SHADER = `
  varying vec2 vUv;
  varying float vFacing;
  void main() {
    vUv = uv;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vFacing = abs(dot(normalize(normalMatrix * normal), normalize(-mv.xyz)));
    gl_Position = projectionMatrix * mv;
  }
`;

export const BLACK_HOLE_JET_FRAGMENT_SHADER = `
  precision highp float;
  uniform float uTime;
  uniform vec3 uColor;
  varying vec2 vUv;
  varying float vFacing;
  void main() {
    float s = 1.0 - vUv.y;
    float lenFade = smoothstep(0.0, 0.08, s) * pow(1.0 - s + 0.001, 1.6);
    float knots = 0.72 + 0.28 * sin(s * 30.0 - uTime * 5.0 + sin(vUv.x * 6.2831853) * 0.8);
    float edge = pow(vFacing + 0.001, 1.5);
    float lum = 0.22 * lenFade * knots * edge;
    gl_FragColor = vec4(uColor * lum, 1.0);
  }
`;

/**
 * Builds the natural accretion disk: the primary mid-plane annulus mesh (tilted PI/3, returned) with the
 * extra stacked layers as children. All layers share one RingGeometry; each has its own ShaderMaterial.
 * `material.map` on the primary layer is the (unused by the shader) accretion skin DataTexture.
 */
function createBlackHoleAccretionDisk(horizon, diskTex, seedBase = 0) {
  const inner = horizon * BLACK_HOLE_DISK_INNER;
  const outer = horizon * BLACK_HOLE_DISK_OUTER;
  const geo = new THREE.RingGeometry(inner, outer, 128, 8);
  const materials = [];
  const makeMat = (layer, i) => {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uInner: { value: inner },
        uOuter: { value: outer },
        uAlpha: { value: layer.alpha },
        uFlare: { value: layer.flare },
        uSeed: { value: seedBase + i * 4.37 },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      vertexShader: BLACK_HOLE_DISK_VERTEX_SHADER,
      fragmentShader: BLACK_HOLE_DISK_FRAGMENT_SHADER,
    });
    mat.map = diskTex;
    materials.push(mat);
    return mat;
  };
  const primary = new THREE.Mesh(geo, makeMat(BLACK_HOLE_DISK_LAYERS[0], 0));
  primary.name = 'accretionDisk';
  for (let i = 1; i < BLACK_HOLE_DISK_LAYERS.length; i++) {
    const layer = BLACK_HOLE_DISK_LAYERS[i];
    const m = new THREE.Mesh(geo, makeMat(layer, i));
    m.position.z = layer.z * horizon;
    m.scale.setScalar(layer.scale);
    primary.add(m);
  }
  primary.rotation.x = Math.PI / 3;
  primary.userData.diskMaterials = materials;
  return primary;
}

/** Camera-facing photon ring + lensing halo billboard; base size baked into the geometry (scale stays ~1). */
function createBlackHolePhotonRing(horizon) {
  const uColor = new THREE.Color(0xfff0d8);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uHorizon: { value: horizon },
      uColor: { value: uColor },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: BLACK_HOLE_RING_VERTEX_SHADER,
    fragmentShader: BLACK_HOLE_RING_FRAGMENT_SHADER,
  });
  // updateWormholeVortices3D drives `material.color` (setHex/lerp): alias it to the uniform's Color.
  mat.color = mat.uniforms.uColor.value;
  const ring = new THREE.Mesh(new THREE.PlaneGeometry(horizon * 4.5, horizon * 4.5), mat);
  ring.name = 'photonRing';
  ring.frustumCulled = false;
  return ring;
}

/** Faint open-ended bluish-white synchrotron jet; apex at the pole, widening outward along +/-Z. */
function createBlackHoleJet(horizon, sign, jetTex) {
  const length = horizon * 6.0;
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: new THREE.Color(0xcfe3ff) },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    vertexShader: BLACK_HOLE_JET_VERTEX_SHADER,
    fragmentShader: BLACK_HOLE_JET_FRAGMENT_SHADER,
  });
  mat.map = jetTex;
  const jet = new THREE.Mesh(new THREE.ConeGeometry(horizon * 0.25, length, 16, 1, true), mat);
  // ConeGeometry apex is +Y. North (+Z) jet: +Y -> -Z puts the apex at the pole; south mirrors it.
  jet.rotateX(sign > 0 ? -Math.PI / 2 : Math.PI / 2);
  jet.position.set(0, 0, sign * (horizon * 0.9 + length / 2));
  return jet;
}

// --- ION NEBULA SURGE HELPERS ---

const NEBULA_WHITE_CYAN = new THREE.Color(0xe0f7ff);

/**
 * Surge warning factor 0..1 rising over the last surgeWarningSec before the next surge.
 * @param {object} neb nebula snapshot entry
 * @returns {number}
 */
export function getNebulaSurgeWarning(neb) {
  if (!neb || typeof neb.surgeTimer !== 'number' || !Number.isFinite(neb.surgeTimer)) return 0;
  const interval = Number.isFinite(neb.surgeInterval) ? neb.surgeInterval : 12;
  const warnSec = Number.isFinite(neb.surgeWarningSec) && neb.surgeWarningSec > 0 ? neb.surgeWarningSec : 3.5;
  return Math.min(1, Math.max(0, (neb.surgeTimer - (interval - warnSec)) / warnSec));
}

/**
 * Deterministic storm-cell flash intensity 0..1 for a cell at time t (seconds) and warning factor.
 * @param {number} cellIndex
 * @param {number} t
 * @param {number} warn 0..1
 * @returns {number}
 */
export function computeNebulaCellFlash(cellIndex, t, warn) {
  const w = Math.min(1, Math.max(0, warn || 0));
  const rate = 0.25 + 7.75 * w * w;
  const phase = hashStr(`ph${cellIndex}`) / 4294967296;
  const c = Math.max(0, t) * rate + phase;
  const cycle = Math.floor(c);
  const elapsed = (c - cycle) / rate;
  const chance = 0.2 + 0.8 * w;
  if (hashStr(`${cellIndex}:${cycle}`) / 4294967296 >= chance) return 0;
  const amp = 0.35 + 0.65 * w;
  const attack = Math.min(1, elapsed / 0.01);
  return amp * attack * Math.exp(-elapsed / 0.04);
}

const NEBULA_BOLT_POOL = 24;
const NEBULA_BOLT_LEVELS = 6;
const NEBULA_BOLT_PTS = (1 << NEBULA_BOLT_LEVELS) + 1; // 65
const NEBULA_BRANCH_LEVELS = 3;
const NEBULA_BRANCH_PTS = (1 << NEBULA_BRANCH_LEVELS) + 1; // 9
const NEBULA_RIBBON_VERTS = NEBULA_BOLT_PTS * 2 + 3 * NEBULA_BRANCH_PTS * 2; // main + 3 branches, 2 verts per point
const NEBULA_RIBBON_INDICES = ((NEBULA_BOLT_PTS - 1) + 3 * (NEBULA_BRANCH_PTS - 1)) * 6;

/**
 * Bolts per second for a nebula: idle ~0.3/s, building to 15/s at full warning,
 * ~25/s for 1.2 s after a surge, decaying back over 0.6 s.
 * @param {number} warn 0..1
 * @param {number} [secondsSinceSurge] Infinity when no recent surge
 * @returns {number}
 */
export function getNebulaBoltRate(warn, secondsSinceSurge = Infinity) {
  const w = Math.min(1, Math.max(0, warn || 0));
  const base = 0.3 + 0.7 * Math.min(1, w * 20) + 14 * w * w;
  const s = secondsSinceSurge;
  if (!(s >= 0) || s >= 1.8) return base;
  if (s < 1.2) return 25;
  const f = (s - 1.2) / 0.6;
  return 25 + (base - 25) * f;
}

/**
 * Recursive midpoint displacement from A to B into out (2^levels + 1 points, xyz packed).
 * Perpendicular offset ~0.2 x current segment length, shrinking with the segments.
 * @returns {number} point count
 */
export function generateNebulaBoltPath(out, a, b, rng, levels = NEBULA_BOLT_LEVELS) {
  const n = (1 << levels) + 1;
  out[0] = a[0]; out[1] = a[1]; out[2] = a[2];
  const last = (n - 1) * 3;
  out[last] = b[0]; out[last + 1] = b[1]; out[last + 2] = b[2];
  for (let lvl = 0; lvl < levels; lvl++) {
    const seg = (n - 1) >> lvl;
    const half = seg >> 1;
    for (let i = 0; i < n - 1; i += seg) {
      const i0 = i * 3, i1 = (i + seg) * 3, im = (i + half) * 3;
      let dx = out[i1] - out[i0], dy = out[i1 + 1] - out[i0 + 1], dz = out[i1 + 2] - out[i0 + 2];
      const len = Math.hypot(dx, dy, dz) || 1e-6;
      dx /= len; dy /= len; dz /= len;
      let rx = rng() - 0.5, ry = rng() - 0.5, rz = rng() - 0.5;
      const dot = rx * dx + ry * dy + rz * dz;
      rx -= dot * dx; ry -= dot * dy; rz -= dot * dz;
      const rl = Math.hypot(rx, ry, rz) || 1;
      const off = 0.2 * len * (0.85 + 0.15 * rng());
      out[im] = (out[i0] + out[i1]) / 2 + (rx / rl) * off;
      out[im + 1] = (out[i0 + 1] + out[i1 + 1]) / 2 + (ry / rl) * off;
      out[im + 2] = (out[i0 + 2] + out[i1 + 2]) / 2 + (rz / rl) * off;
    }
  }
  return n;
}

/**
 * Assigns a texture variant (0..variantCount-1) and initial rotation (0..2π) to each 3D puff
 * position so nearby sprites avoid reusing the same variant and are rotated away from their
 * closest spatial neighbors and closest same-variant neighbors.
 *
 * @param {Array<[number, number, number]>} positions
 * @param {() => number} [rng=Math.random]
 * @param {number} [variantCount=4]
 * @returns {Array<{ variant: number, rotation: number }>}
 */
export function assignNebulaPuffAppearances(positions, rng = Math.random, variantCount = 4) {
  const n = positions ? positions.length : 0;
  if (n === 0) return [];
  const vCount = Math.max(1, variantCount | 0);
  const TWO_PI = Math.PI * 2;
  const angDiff = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

  const dist = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i++) {
    const pi = positions[i];
    for (let j = i + 1; j < n; j++) {
      const pj = positions[j];
      const d = Math.hypot(pi[0] - pj[0], pi[1] - pj[1], pi[2] - pj[2]);
      dist[i][j] = d;
      dist[j][i] = d;
    }
  }

  const sortedNeighbors = Array.from({ length: n }, (_, i) => {
    const arr = [];
    for (let j = 0; j < n; j++) {
      if (j !== i) arr.push(j);
    }
    arr.sort((a, b) => (dist[i][a] - dist[i][b]) || (a - b));
    return arr;
  });

  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => {
    const ra = Math.hypot(positions[a][0], positions[a][1], positions[a][2]);
    const rb = Math.hypot(positions[b][0], positions[b][1], positions[b][2]);
    return (ra - rb) || (a - b);
  });

  let nnSum = 0;
  for (let i = 0; i < n; i++) {
    if (sortedNeighbors[i].length > 0) nnSum += dist[i][sortedNeighbors[i][0]];
  }
  const scaleRef = n > 1 && nnSum > 0 ? nnSum / n : 1;

  // 1. Spatial variant anti-clustering (center-out greedy graph coloring)
  const variants = new Array(n).fill(-1);
  const counts = new Array(vCount).fill(0);
  for (const i of order) {
    const assigned = sortedNeighbors[i].filter((j) => variants[j] !== -1);
    let bestV = 0;
    let bestScore = Infinity;
    for (let v = 0; v < vCount; v++) {
      let score = counts[v] * 0.01 + rng() * 1e-4;
      for (let r = 0; r < assigned.length; r++) {
        const j = assigned[r];
        if (variants[j] === v) {
          score += r < 3 ? 1000 / (r + 1) : 1 / (dist[i][j] / scaleRef + 0.1);
        }
      }
      if (score < bestScore) {
        bestScore = score;
        bestV = v;
      }
    }
    variants[i] = bestV;
    counts[bestV]++;
  }

  // 2. Neighbor-repelled orientation assignment
  const nearestSame = new Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    for (const j of sortedNeighbors[i]) {
      if (variants[j] === variants[i]) {
        nearestSame[i] = j;
        break;
      }
    }
  }

  const mutualNN = Array.from({ length: n }, () => []);
  const sameVariantMutualNN = Array.from({ length: n }, () => []);
  const repel = Array.from({ length: n }, () => []);

  for (let i = 0; i < n; i++) {
    const nnSet = new Set();
    if (sortedNeighbors[i].length > 0) nnSet.add(sortedNeighbors[i][0]);
    for (let j = 0; j < n; j++) {
      if (j !== i && sortedNeighbors[j][0] === i) nnSet.add(j);
    }
    mutualNN[i] = Array.from(nnSet);

    const svSet = new Set();
    if (nearestSame[i] !== -1) svSet.add(nearestSame[i]);
    for (let j = 0; j < n; j++) {
      if (j !== i && nearestSame[j] === i) svSet.add(j);
    }
    sameVariantMutualNN[i] = Array.from(svSet);

    const repSet = new Set([...mutualNN[i], ...sameVariantMutualNN[i], ...sortedNeighbors[i].slice(0, 3)]);
    repel[i] = Array.from(repSet);
  }

  const STEPS = 72;
  const phases = Array.from({ length: n }, () => rng() * (TWO_PI / STEPS));
  const rotations = new Array(n).fill(null);

  const scoreCandidate = (i, theta, activeOnly) => {
    let minNN = Math.PI;
    for (const j of mutualNN[i]) {
      if (activeOnly && rotations[j] === null) continue;
      const d = angDiff(theta, rotations[j]);
      if (d < minNN) minNN = d;
    }
    let minSame = Math.PI;
    for (const j of sameVariantMutualNN[i]) {
      if (activeOnly && rotations[j] === null) continue;
      const d = angDiff(theta, rotations[j]);
      if (d < minSame) minSame = d;
    }
    let minAll = Math.PI;
    let sumAll = 0;
    let countAll = 0;
    for (const j of repel[i]) {
      if (activeOnly && rotations[j] === null) continue;
      const d = angDiff(theta, rotations[j]);
      if (d < minAll) minAll = d;
      sumAll += d;
      countAll++;
    }
    if (countAll === 0) return 0;
    const minCrit = Math.min(minNN, minSame);
    const avgAll = sumAll / countAll;
    return minCrit * 3.0 + minNN * 0.8 + minSame * 0.8 + minAll * 1.0 + avgAll * 0.1;
  };

  for (const i of order) {
    const hasAssigned = repel[i].some((j) => rotations[j] !== null);
    if (!hasAssigned) {
      rotations[i] = rng() * TWO_PI;
      continue;
    }
    let bestTheta = phases[i];
    let bestScore = -Infinity;
    for (let k = 0; k < STEPS; k++) {
      const theta = ((k / STEPS) * TWO_PI + phases[i]) % TWO_PI;
      const s = scoreCandidate(i, theta, true);
      if (s > bestScore) {
        bestScore = s;
        bestTheta = theta;
      }
    }
    rotations[i] = bestTheta;
  }

  for (let pass = 0; pass < 6; pass++) {
    for (const i of order) {
      if (repel[i].length === 0) continue;
      let bestTheta = rotations[i];
      let bestScore = -Infinity;
      for (let k = 0; k < STEPS; k++) {
        const theta = ((k / STEPS) * TWO_PI + phases[i]) % TWO_PI;
        const s = scoreCandidate(i, theta, false);
        if (s > bestScore) {
          bestScore = s;
          bestTheta = theta;
        }
      }
      rotations[i] = bestTheta;
    }
  }

  return positions.map((_, i) => ({ variant: variants[i], rotation: rotations[i] }));
}

/**
 * Mulberry32 deterministic PRNG generator.
 * @param {number} seed
 * @returns {() => number} Returns float in [0, 1)
 */
export function createPrng(seed) {
  let s = seed >>> 0;
  return function() {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export { getHullPanelDataTexture };

// Rock bits (dynamic debris with kind 'rock') fade and shrink over the last ROCK_BIT_FADE_SEC of ttl.
const ROCK_BIT_FADE_SEC = 1.5;
// Asteroid breakup dust clouds (stage 1 = asteroid_destroyed, stage 2 = asteroid_fragment_destroyed).
const DUST_PUFF_CAP = 200;
const DUST_PUFF_OPACITY = 0.9;
const DUST_PUFF_COLOR = 0xc8b8a6;
const DUST_FLASH_COLOR = 0xffd9a0;
// Fixed pool of reusable glare sprites for debris_wormhole_enter / debris_wormhole_exit flashes.
export const DEBRIS_WORMHOLE_FLASH_POOL = 8;
const DEBRIS_WORMHOLE_FLASH_KEY_CAP = 512;
const DWF_DIR = new THREE.Vector3();
const DWF_U = new THREE.Vector3();
const DWF_V = new THREE.Vector3();
const DWF_Z = new THREE.Vector3(0, 0, 1);
// Dreadnought muzzle flashes (laser_fired.turrets at the barrel tip, flak_burst at the side mounts).
// One shared pool of glare sprites; when full, the oldest active flash is reused. Real dt, never disposed.
export const MUZZLE_FLASH_POOL = 16;
const MUZZLE_FLASH_LASER_LIFE = 0.1;
const MUZZLE_FLASH_FLAK_LIFE = 0.12;
const MUZZLE_FLASH_LASER_SIZE = 5;
const MUZZLE_FLASH_FLAK_SIZE = 4;
const MUZZLE_FLASH_LASER_TINT = 0x38bdf8;
const MUZZLE_FLASH_FLAK_TINT = 0xfbbf24;
const MUZZLE_FLASH_ATTACK_SEC = 0.015;
const MUZZLE_FLASH_PEAK = 1.6;
// Flak mount flashes: 8 mounts (4 per side, evenly spread along the hull), pushed 1.5 m outward.
const FLAK_MOUNT_FLASH_COUNT = 8;
const FLAK_MOUNT_OUTWARD_M = 1.5;
const FLAK_MOUNT_SPARKS_EACH = 2;

const TURRET_STREAK_CORE_R = 0.25;
const TURRET_STREAK_CORE_LEN = 14;
const TURRET_STREAK_GLOW_R = 0.7;
const TURRET_STREAK_GLOW_LEN = 16;

/** Lateral barrel offsets (m) of a dreadnought, frigate, or battlestar turret; a single centre barrel when unknown. */
function turretBarrelOffsets(id) {
  const yamatoDef = YAMATO_MODEL.turrets?.find((t) => t.id === id);
  if (yamatoDef) {
    const offs = YAMATO_MODEL.templates[yamatoDef.type]?.barrels?.offsets;
    if (Array.isArray(offs) && offs.length) return offs;
  }
  const frigateDef = FRIGATE_TURRETS.find((t) => t.id === id);
  if (frigateDef) {
    const offs = FRIGATE_TURRET_BARRELS[frigateDef.kind]?.offsets;
    if (Array.isArray(offs) && offs.length) return offs;
  }
  if (NX01_TURRETS.some((t) => t.id === id)) return NX01_TURRET_BARRELS.nx01.offsets;
  const galacticaDef = BATTLESTAR_TURRETS.find((t) => t.id === id);
  if (galacticaDef) {
    const offs = BATTLESTAR_TURRET_BARRELS[galacticaDef.kind]?.offsets;
    if (Array.isArray(offs) && offs.length) return offs;
  }
  return [0];
}

// Stage 1 is a thick, slow cloud that hides the swap from the intact asteroid to its medium chunks:
// a dense core holds fully opaque for `hold` s while the chunks (6-12 m/s, server FRAGMENT_BURST_SPEED)
// are still inside it, then the cloud thins slowly (opacity (1 - e)^fadePow) so the chunks emerge
// gradually. `core` puffs sit at the centre (offset <= coreOffset * r, diameter coreScale * r);
// the rest form a shell (offset shellOffset * r, diameter shellScale * r). Speeds are m/s.
const DUST_STAGE_SPECS = {
  1: {
    count: 24, core: 6, life: 3.2, hold: 0.6, flashSec: 0.3, fadePow: 1.6, grow: 0.7,
    coreOffset: [0, 0.25], coreScale: [2.4, 2.8], coreSpeed: [1, 3],
    shellOffset: [0.35, 0.95], shellScale: [1.4, 2.2], shellSpeed: [3, 9],
  },
  2: {
    count: 6, core: 0, life: 0.8, hold: 0.08, flashSec: 0, fadePow: 3, grow: 0.8,
    coreOffset: [0, 0], coreScale: [0, 0], coreSpeed: [0, 0],
    shellOffset: [0, 0.5], shellScale: [1.6, 2.6], shellSpeed: [8, 20],
  },
};

const EXPLOSION_COLOR_WHITE = new THREE.Color(0xffffff);
const EXPLOSION_COLOR_YELLOW = new THREE.Color(0xfde047);
const EXPLOSION_COLOR_ORANGE = new THREE.Color(0xf97316);
const EXPLOSION_COLOR_RED = new THREE.Color(0xb91c1c);
const ENGULF_GLOW_START = new THREE.Color(0xf97316);
const ENGULF_GLOW_END = new THREE.Color(0xfef08a);
const HULL_EXPLOSION_LENGTHS = { corvette: 46, frigate: 300, dreadnought: 333, battlestar: 600, nx01: 225 };
const HULL_EXPLOSION_SCALES = { corvette: 0.75, frigate: 2.2, dreadnought: 2.5, battlestar: 3.6, nx01: 1.7 };
const WARP_GLOW_WHITE = new THREE.Color(0xeaf6ff);
const WARP_GLOW_AMBER = new THREE.Color(0xffd27a);
const EXPLOSION_LIGHT_HOT = new THREE.Color(0xfff1b8);
const EXPLOSION_LIGHT_COOL = new THREE.Color(0xea580c);

/**
 * Merges multiple BufferGeometries (matching position, normal, uv, and optional vertex color)
 * into a single non-indexed BufferGeometry and disposes the temporary input geometries.
 */
function mergeAsteroidGeometries(geos, vertexColorsHex = null) {
  if (!geos || geos.length === 0) return null;
  const normalized = [];
  let totalVerts = 0;
  const needColor = Array.isArray(vertexColorsHex);

  for (let i = 0; i < geos.length; i++) {
    const src = geos[i];
    if (!src || !src.attributes?.position) continue;
    const g = src.index ? src.toNonIndexed() : src;
    if (g !== src && typeof src.dispose === 'function') src.dispose();
    if (!g.attributes.normal) g.computeVertexNormals();
    normalized.push({ g, hex: needColor ? vertexColorsHex[i] : null });
    totalVerts += g.attributes.position.count;
  }
  if (totalVerts === 0) return null;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const colors = needColor ? new Float32Array(totalVerts * 3) : null;
  const tmpColor = needColor ? new THREE.Color() : null;

  let offset = 0;
  for (const { g, hex } of normalized) {
    const pos = g.attributes.position;
    const nrm = g.attributes.normal;
    const uv = g.attributes.uv;
    const count = pos.count;

    positions.set(pos.array.subarray(0, count * 3), offset * 3);
    if (nrm) normals.set(nrm.array.subarray(0, count * 3), offset * 3);
    if (uv) uvs.set(uv.array.subarray(0, count * 2), offset * 2);
    if (colors) {
      tmpColor.setHex(hex ?? 0xffffff);
      for (let v = 0; v < count; v++) {
        const ci = (offset + v) * 3;
        colors[ci] = tmpColor.r;
        colors[ci + 1] = tmpColor.g;
        colors[ci + 2] = tmpColor.b;
      }
    }
    offset += count;
    if (typeof g.dispose === 'function') g.dispose();
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  if (colors) out.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/**
 * Builds the base displaced (non-indexed, 320 triangle) asteroid icosahedron and
 * returns it with the seeded shape (whose `rng` continues for outcrop decorations).
 * @param {number} shapeSeed
 * @param {number} radius
 */
function buildAsteroidBase(shapeSeed, radius) {
  const geo = new THREE.IcosahedronGeometry(radius, 3);
  const shape = buildAsteroidShape(shapeSeed);

  // Displace vertices as a pure function of normalized direction (nx, ny, nz)
  // so coincident seam vertices get the exact same radial scale, preventing cracks!
  const posAttr = geo.attributes.position;
  for (let i = 0; i < posAttr.count; i++) {
    const vx = posAttr.getX(i);
    const vy = posAttr.getY(i);
    const vz = posAttr.getZ(i);
    const len = Math.hypot(vx, vy, vz) || 1;
    const nx = vx / len;
    const ny = vy / len;
    const nz = vz / len;
    const clamped = asteroidRadialScale(shape, nx, ny, nz);
    posAttr.setXYZ(i, nx * radius * clamped, ny * radius * clamped, nz * radius * clamped);
  }
  applySphericalUVs(geo);
  geo.computeVertexNormals();
  return { geo, shape };
}

/**
 * Builds the displaced, textured asteroid geometry for a given shape seed and radius.
 * @param {number} shapeSeed
 * @param {number} radius
 * @returns {THREE.BufferGeometry}
 */
export function buildAsteroidGeometry3D(shapeSeed, radius) {
  return buildAsteroidBase(shapeSeed, radius).geo;
}

/**
 * Builds one fracture-cell fragment geometry: the cell's outer surface triangles
 * (material group 0) closed by a fan to the parent origin (interior, group 1),
 * translated so the mesh origin is the cell pivot.
 * @param {number} shapeSeed
 * @param {number} radius
 * @param {{cells:Array<{pivotLocal:{x:number,y:number,z:number},seedDir:object}>}} cells computeFractureCells result
 * @param {number} cellIndex
 * @returns {THREE.BufferGeometry}
 */
export function buildFragmentGeometry3D(shapeSeed, radius, cells, cellIndex) {
  const { geo: base } = buildAsteroidBase(shapeSeed, radius);
  const pos = base.attributes.position;
  const uvA = base.attributes.uv;
  const nrmA = base.attributes.normal;
  const pivot = cells.cells[cellIndex].pivotLocal;
  const triCount = pos.count / 3;

  const outerTris = [];
  for (let t = 0; t < triCount; t++) {
    let cx = 0, cy = 0, cz = 0;
    for (let k = 0; k < 3; k++) {
      cx += pos.getX(t * 3 + k);
      cy += pos.getY(t * 3 + k);
      cz += pos.getZ(t * 3 + k);
    }
    const l = Math.hypot(cx, cy, cz) || 1;
    if (assignFractureCell(cells.cells, cx / l, cy / l, cz / l) === cellIndex) outerTris.push(t);
  }

  const keyOf = (i) => `${Math.round(pos.getX(i) * 1e4)},${Math.round(pos.getY(i) * 1e4)},${Math.round(pos.getZ(i) * 1e4)}`;
  // Directed edge counts keyed by welded endpoints.
  const edges = new Map();
  for (const t of outerTris) {
    for (let k = 0; k < 3; k++) {
      const ia = t * 3 + k;
      const ib = t * 3 + ((k + 1) % 3);
      const ka = keyOf(ia), kb = keyOf(ib);
      const fwd = `${ka}|${kb}`;
      const rev = `${kb}|${ka}`;
      if (edges.has(rev)) edges.delete(rev);
      else edges.set(fwd, { ia, ib });
    }
  }

  const positions = [];
  const uvs = [];
  const normals = [];
  for (const t of outerTris) {
    for (let k = 0; k < 3; k++) {
      const i = t * 3 + k;
      positions.push(pos.getX(i) - pivot.x, pos.getY(i) - pivot.y, pos.getZ(i) - pivot.z);
      uvs.push(uvA.getX(i), uvA.getY(i));
      normals.push(nrmA.getX(i), nrmA.getY(i), nrmA.getZ(i));
    }
  }
  const outerCount = outerTris.length * 3;

  // Interior fan: boundary edge a->b in an outer triangle is closed by (b, a, origin),
  // traversing the shared edge in the opposite direction for consistent outward winding.
  const O = { x: -pivot.x, y: -pivot.y, z: -pivot.z };
  const uvScale = 3.0 / Math.max(1, radius);
  for (const { ia, ib } of edges.values()) {
    const a = { x: pos.getX(ia) - pivot.x, y: pos.getY(ia) - pivot.y, z: pos.getZ(ia) - pivot.z };
    const b = { x: pos.getX(ib) - pivot.x, y: pos.getY(ib) - pivot.y, z: pos.getZ(ib) - pivot.z };
    const tri = [b, a, O];
    const e1 = { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
    const e2 = { x: O.x - b.x, y: O.y - b.y, z: O.z - b.z };
    let nx = e1.y * e2.z - e1.z * e2.y;
    let ny = e1.z * e2.x - e1.x * e2.z;
    let nz = e1.x * e2.y - e1.y * e2.x;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
    for (const p of tri) {
      positions.push(p.x, p.y, p.z);
      normals.push(nx, ny, nz);
      if (ax >= ay && ax >= az) uvs.push(p.y * uvScale, p.z * uvScale);
      else if (ay >= az) uvs.push(p.x * uvScale, p.z * uvScale);
      else uvs.push(p.x * uvScale, p.y * uvScale);
    }
  }
  const totalCount = positions.length / 3;

  base.dispose();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(normals), 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uvs), 2));
  geo.addGroup(0, outerCount, 0);
  geo.addGroup(outerCount, totalCount - outerCount, 1);
  geo.userData.outerVertexCount = outerCount;
  return geo;
}

export const MAX_VELOCITY_MOTES = 180;
export const MAX_HULL_SCARS_PER_SHIP = 16;

let _hullScarMat = null;
function getHullScarMaterial() {
  if (_hullScarMat) return _hullScarMat;
  _hullScarMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute float aBirthTime;
      varying vec2 vUv;
      varying float vBirthTime;
      void main() {
        vUv = uv;
        vBirthTime = aBirthTime;
        vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec2 vUv;
      varying float vBirthTime;
      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        if (r > 1.0) discard;
        float age = max(0.0, uTime - vBirthTime);
        float ember = exp(-age * 0.45) * smoothstep(0.95, 0.15, r);
        float charMask = smoothstep(1.0, 0.28, r);
        vec3 charCol = vec3(0.05, 0.05, 0.06);
        vec3 emberCol = mix(vec3(0.95, 0.25, 0.05), vec3(1.0, 0.78, 0.25), smoothstep(0.65, 0.0, r));
        vec3 col = mix(charCol, emberCol, clamp(ember * 1.15, 0.0, 1.0));
        float alpha = clamp(charMask * 0.88, 0.0, 1.0);
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.DoubleSide,
  });
  return _hullScarMat;
}

/**
 * Attaches analytic asteroid-eclipse shading to a MeshStandardMaterial without
 * clobbering any existing onBeforeCompile or customProgramCacheKey (e.g. Rocinante).
 *
 * @param {THREE.Material} mat
 * @param {{ value: number }} eclipseUniform
 * @returns {THREE.Material}
 */
export function attachEclipseUniform(mat, eclipseUniform) {
  if (!mat || !eclipseUniform) return mat;
  mat.userData = mat.userData || {};
  if (mat.userData._eclipseAttached) {
    mat.userData.uEclipseFactor = eclipseUniform;
    return mat;
  }
  mat.userData._eclipseAttached = true;
  mat.userData.uEclipseFactor = eclipseUniform;

  const prevOnBeforeCompile = typeof mat.onBeforeCompile === 'function' ? mat.onBeforeCompile : null;
  const prevCacheKey = typeof mat.customProgramCacheKey === 'function' ? mat.customProgramCacheKey : null;

  mat.customProgramCacheKey = function () {
    const base = prevCacheKey ? String(prevCacheKey.call(this) || '') : '';
    return `${base}|eclipse-v1`;
  };

  mat.onBeforeCompile = function (shader, renderer) {
    if (prevOnBeforeCompile) {
      prevOnBeforeCompile.call(this, shader, renderer);
    }
    shader.uniforms = shader.uniforms || {};
    shader.uniforms.uEclipseFactor = eclipseUniform;
    if (shader.fragmentShader && !shader.fragmentShader.includes('uEclipseFactor')) {
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uEclipseFactor;')
        .replace(
          '#include <lights_fragment_begin>',
          '#include <lights_fragment_begin>\nreflectedLight.directDiffuse *= mix(0.28, 1.0, uEclipseFactor);\nreflectedLight.directSpecular *= mix(0.15, 1.0, uEclipseFactor);'
        );
    }
  };

  return mat;
}

/**
 * Evaluates umbral/penumbral eclipse cones cast by asteroids along sunDir in 3D space.
 *
 * @param {{ x: number, y: number, z: number }} shipPos3D - Ship position in Three.js coordinates
 * @param {Array<object>} asteroids - Asteroid entries (snapshot `{ pos, radius }` or Three.js `{ position, userData }`)
 * @param {{ x: number, y: number, z: number }} sunDir - Normalized direction vector toward the sun in Three.js coordinates
 * @returns {number} Factor in [0.08, 1.0]
 */
export function computeAsteroidEclipseFactor(shipPos3D, asteroids, sunDir) {
  if (!shipPos3D || !Array.isArray(asteroids) || asteroids.length === 0 || !sunDir) return 1.0;

  const sLen = Math.hypot(sunDir.x || 0, sunDir.y || 0, sunDir.z || 0);
  if (sLen < 1e-6) return 1.0;
  const dx = (sunDir.x || 0) / sLen;
  const dy = (sunDir.y || 0) / sLen;
  const dz = (sunDir.z || 0) / sLen;

  const sx = shipPos3D.x || 0;
  const sy = shipPos3D.y || 0;
  const sz = shipPos3D.z || 0;

  let minFactor = 1.0;
  for (let i = 0; i < asteroids.length; i++) {
    const ast = asteroids[i];
    if (!ast || ast.destroyed) continue;
    const r = Number(ast.radius ?? ast.userData?.radius);
    if (!(r > 0)) continue;

    let ax, ay, az;
    if (ast.position) {
      ax = ast.position.x || 0;
      ay = ast.position.y || 0;
      az = ast.position.z || 0;
    } else if (ast.pos) {
      ax = ast.pos.x || 0;
      ay = -(ast.pos.y || 0);
      az = ast.pos.z || 0;
    } else {
      ax = ast.x || 0;
      ay = ast.y || 0;
      az = ast.z || 0;
    }

    const rx = ax - sx;
    const ry = ay - sy;
    const rz = az - sz;
    const t = rx * dx + ry * dy + rz * dz;
    if (t <= 0) continue;

    const lenSq = rx * rx + ry * ry + rz * rz;
    const perpSq = Math.max(0, lenSq - t * t);
    const penumbraR = r * 1.18 + Math.min(r * 1.2, t * 0.03);
    if (perpSq >= penumbraR * penumbraR) continue;

    const perp = Math.sqrt(perpSq);
    const umbraR = Math.max(0, r * 0.78 - t * 0.008);
    const span = Math.max(1e-4, penumbraR - umbraR);
    const u = Math.max(0, Math.min(1, (perp - umbraR) / span));
    const smooth = u * u * (3 - 2 * u);
    const factor = 0.08 + 0.92 * smooth;
    if (factor < minFactor) {
      minFactor = factor;
      if (minFactor <= 0.08) return 0.08;
    }
  }
  return minFactor;
}

/**
 * Builds high-detail class-specific 3D starship mesh group.
 *
 * @param {string} hullClass - 'corvette' | 'frigate' | 'dreadnought'
 * @param {string} team - livery key: 'alpha' | 'omega' | 'sigma' (unknown -> alpha)
 * @returns {THREE.Group}
 */
/**
 * Alliance id of a ship, falling back to its snapshot key when the record carries no alliance/id/team.
 */
function allianceOfShip(ship, key = null) {
  if (!ship) return getShipAlliance(key ? { id: key } : null);
  if (ship.alliance || ship.id || ship.team || key == null) return getShipAlliance(ship);
  return getShipAlliance({ id: key });
}

/**
 * D18: true when hostiles should be drawn in their own alliance colour:
 * matchMode '1v1v1' / '2v2v2', or ships of 3 different alliances present.
 */
export function isThreeAllianceView(matchMode, shipList = []) {
  if (matchMode === '1v1v1' || matchMode === '2v2v2') return true;
  const set = new Set();
  for (const s of shipList) if (s) set.add(allianceOfShip(s));
  return set.size >= 3;
}

export function buildShipMesh3D(hullClass = 'frigate', team = 'alpha') {
  // `team` is a livery key ('alpha' | 'omega' | 'sigma'); unknown keys fall back to alpha via the registry.
  const teamColorHex = getAlliance(team).colorHex;

  let L = FRIGATE_DIMS.L, W = FRIGATE_DIMS.W, H = FRIGATE_DIMS.H;
  if (hullClass === 'corvette') {
    L = CORVETTE_DIMS.L; W = CORVETTE_DIMS.W; H = CORVETTE_DIMS.H;
  } else if (hullClass === 'dreadnought') {
    L = DREADNOUGHT_DIMS.L; W = DREADNOUGHT_DIMS.W; H = DREADNOUGHT_DIMS.H;
  } else if (hullClass === 'battlestar') {
    L = BATTLESTAR_DIMS.L; W = BATTLESTAR_DIMS.W; H = BATTLESTAR_DIMS.H;
  } else if (hullClass === 'nx01') {
    L = NX01_DIMS.L; W = NX01_DIMS.W; H = NX01_DIMS.H;
  }
  const isNx01 = hullClass === 'nx01';
  const isYamato = hullClass === 'dreadnought';
  const isRocinante = hullClass === 'corvette';
  const isNebulon = hullClass === 'frigate';
  const isGalactica = hullClass === 'battlestar';

  const shipGroup = new THREE.Group();
  shipGroup.name = `ship_${hullClass}_${team}`;
  shipGroup.rotation.order = 'ZYX';

  const eclipseUniform = { value: 1.0 };
  shipGroup.userData.eclipseUniform = eclipseUniform;

  const shieldImpacts = [
    new THREE.Vector4(0, 0, 0, -1),
    new THREE.Vector4(0, 0, 0, -1),
    new THREE.Vector4(0, 0, 0, -1),
    new THREE.Vector4(0, 0, 0, -1),
  ];
  shipGroup.userData.shieldImpacts = shieldImpacts;
  shipGroup.userData.shieldImpactCursor = 0;

  const hullRollGroup = new THREE.Group();
  hullRollGroup.name = 'hullRollGroup';
  hullRollGroup.rotation.order = 'ZYX';
  shipGroup.add(hullRollGroup);
  shipGroup.hullRollGroup = hullRollGroup;

  const shieldGroup = new THREE.Group();
  shieldGroup.name = 'shieldGroup';
  // Shields are hull-fixed: they ride the hull roll group so a rolled ship keeps each
  // quadrant on the same physical side the server uses for hit mapping.
  hullRollGroup.add(shieldGroup);
  shipGroup.shieldGroup = shieldGroup;

  // Painted skins. The hull carries most of the detail (panels, livery, windows,
  // stencils, drive staining), so the geometry below stays deliberately sparse.
  // (Yamato, Nebulon-B & Galactica are vertex coloured; Rocinante uses a zero-texture procedural shader.)
  const hullSkin = (isYamato || isRocinante || isNebulon || isGalactica || isNx01) ? null : getShipLiverySkinBitmaps(hullClass, team);
  const armorSkin = getArmorPlateSkinBitmaps();
  const liverySkin = getTeamLiverySkinBitmaps(team);
  const greebleSkin = getGreebleSkinBitmaps();
  const canopySkin = getCanopyGlassSkinBitmaps(team);
  const nozzleSkin = getNozzleSkinBitmaps();
  const radiatorSkin = getRadiatorSkinBitmaps();
  const plumeTex = getPlumePlasmaSkinBitmap();
  const shieldHexTex = getShieldHexSkinBitmap();

  // Hull surface helpers, sampled from the same profile the loft is built from.
  const hwAt = isYamato
    ? (x) => sampleYamatoHull(x).halfWidth
    : isRocinante
      ? (x, z = 0) => Math.abs(sampleRocinanteSurface([x, 0, z], [0, 1, 0]).y)
      : isNebulon
        ? (x, z = 0) => Math.abs(sampleNebulonSurface([x, 0, z], [0, 1, 0]).y)
        : isGalactica
          ? (x, z = 0) => Math.abs(sampleGalacticaSurface([x, 0, z], [0, 1, 0]).y)
          : isNx01
            ? (x, z = 0) => Math.abs(sampleNx01Surface([x, 0, z], [0, 1, 0]).y)
            : () => W * 0.5;
  const topAt = isYamato
    ? (x) => sampleYamatoHull(x).top
    : isRocinante
      ? (x, y = 0) => sampleRocinanteSurface([x, y, 0], [0, 0, 1]).z
      : isNebulon
        ? (x, y = 0) => sampleNebulonSurface([x, y, 0], [0, 0, 1]).z
        : isGalactica
          ? (x, y = 0) => sampleGalacticaSurface([x, y, 0], [0, 0, 1]).z
          : isNx01
            ? (x, y = 0) => sampleNx01Surface([x, y, 0], [0, 0, 1]).z
            : () => H * 0.5;
  const botAt = isYamato
    ? (x) => sampleYamatoHull(x).bottom
    : isRocinante
      ? (x, y = 0) => sampleRocinanteSurface([x, y, 0], [0, 0, -1]).z
      : isNebulon
        ? (x, y = 0) => sampleNebulonSurface([x, y, 0], [0, 0, -1]).z
        : isGalactica
          ? (x, y = 0) => sampleGalacticaSurface([x, y, 0], [0, 0, -1]).z
          : isNx01
            ? (x, y = 0) => sampleNx01Surface([x, y, 0], [0, 0, -1]).z
            : () => -H * 0.5;

  // Materials
  const mainHullMat = isYamato
    ? new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      flatShading: true,
      roughness: 0.6,
      metalness: 0.4,
    })
    : isRocinante
      ? createRocinanteHullMaterial(team)
      : isNx01
        ? createNx01HullMaterial(team)
      : (isNebulon || isGalactica)
        ? new THREE.MeshStandardMaterial({
          color: 0xffffff,
          vertexColors: true,
          flatShading: !isGalactica,
          roughness: isGalactica ? 0.62 : 0.58,
          metalness: isGalactica ? 0.38 : 0.42,
        })
        : new THREE.MeshStandardMaterial({
          color: 0xffffff,
          map: hullSkin.map,
          bumpMap: hullSkin.bumpMap,
          bumpScale: 0.45,
          roughnessMap: hullSkin.roughnessMap,
          roughness: 0.9,
          metalness: 0.35,
        });

  const armorPlateMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    map: armorSkin.map,
    bumpMap: armorSkin.bumpMap,
    bumpScale: 0.45,
    roughnessMap: armorSkin.roughnessMap,
    roughness: 0.55,
    metalness: 0.8,
  });

  const teamAccentMat = new THREE.MeshStandardMaterial({
    color: teamColorHex,
    map: liverySkin.map,
    bumpMap: liverySkin.bumpMap,
    bumpScale: 0.45,
    roughnessMap: liverySkin.roughnessMap,
    roughness: 0.35,
    metalness: 0.7,
    emissive: teamColorHex,
    emissiveMap: liverySkin.map,
    emissiveIntensity: 0.3,
  });

  const darkGreebleMat = new THREE.MeshStandardMaterial({
    color: 0xcbd5e1,
    map: greebleSkin.map,
    bumpMap: greebleSkin.bumpMap,
    bumpScale: 0.45,
    roughnessMap: greebleSkin.roughnessMap,
    roughness: 0.85,
    metalness: 0.5,
  });

  const canopyMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: canopySkin.map,
    bumpMap: canopySkin.bumpMap,
    bumpScale: 0.45,
    emissive: teamColorHex,
    emissiveMap: canopySkin.emissiveMap,
    emissiveIntensity: 0.8,
    roughness: 0.15,
    metalness: 0.9,
  });

  const darkNozzleMat = new THREE.MeshStandardMaterial({
    color: 0xd1d5db,
    map: nozzleSkin.map,
    bumpMap: nozzleSkin.bumpMap,
    bumpScale: 0.45,
    roughnessMap: nozzleSkin.roughnessMap,
    roughness: 0.75,
    metalness: 0.85,
  });

  attachEclipseUniform(mainHullMat, eclipseUniform);
  attachEclipseUniform(armorPlateMat, eclipseUniform);
  attachEclipseUniform(teamAccentMat, eclipseUniform);
  attachEclipseUniform(darkGreebleMat, eclipseUniform);
  attachEclipseUniform(darkNozzleMat, eclipseUniform);

  // Glowing radiator material (colour and intensity ramp with heat)
  const radiatorMaterial = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    map: radiatorSkin.map,
    bumpMap: radiatorSkin.bumpMap,
    bumpScale: 0.45,
    roughnessMap: radiatorSkin.roughnessMap,
    emissive: 0x000000,
    emissiveIntensity: 0,
    roughness: 0.45,
    metalness: 0.85,
  });
  shipGroup.radiatorMaterial = radiatorMaterial;
  hullRollGroup.radiatorMaterial = radiatorMaterial;

  // Running navigation lights & animated dorsal/ventral strobe beacon
  const navStrobeMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 1.0,
  });
  shipGroup.userData.navStrobeMat = navStrobeMat;
  hullRollGroup.userData.navStrobeMat = navStrobeMat;

  // ONE lofted hull surface carries the silhouette, livery, panels and windows.
  // (Dreadnought: Yamato mesh; Rocinante: low-poly procedural shader mesh; Frigate: Nebulon-B mesh; Battlestar: Galactica mesh.)
  const hullMesh = new THREE.Mesh(
    isYamato
      ? getYamatoHullGeometry()
      : (isRocinante
        ? getRocinanteHullGeometry()
        : (isNebulon
          ? getNebulonHullGeometry()
          : (isGalactica ? getGalacticaHullGeometry() : (isNx01 ? getNx01HullGeometry() : new THREE.BoxGeometry(L, W, H))))),
    mainHullMat
  );
  hullMesh.name = 'hull';
  hullRollGroup.add(hullMesh);

  // Port navigation light (Red, +Y in local coords)
  const navLightR = isRocinante ? 1.0 * CORVETTE_SCALE : (isGalactica ? 3.2 : 2.5);
  const navSideY = hwAt(-0.05 * L) + (isRocinante ? 0.3 * CORVETTE_SCALE : 0.75);
  const navLightZ = isYamato ? sampleYamatoHull(-0.05 * L).zAtHalfWidth : (isRocinante ? 0 : H * 0.08);
  const portNavLight = new THREE.Mesh(new THREE.SphereGeometry(navLightR, 8, 8), new THREE.MeshBasicMaterial({ color: 0xef4444 }));
  portNavLight.name = 'navLight_port';
  portNavLight.position.set(-L * 0.05, navSideY, navLightZ);
  hullRollGroup.add(portNavLight);

  // Starboard navigation light (Green, -Y in local coords)
  const stbdNavLight = new THREE.Mesh(new THREE.SphereGeometry(navLightR, 8, 8), new THREE.MeshBasicMaterial({ color: 0x22c55e }));
  stbdNavLight.name = 'navLight_starboard';
  stbdNavLight.position.set(-L * 0.05, -navSideY, navLightZ);
  hullRollGroup.add(stbdNavLight);

  // Pulsing white dorsal & ventral beacon
  const dorsalStrobe = new THREE.Mesh(new THREE.SphereGeometry(navLightR, 8, 8), navStrobeMat);
  dorsalStrobe.name = 'strobe_dorsal';
  const strobeOffset = isRocinante ? 0.6 * CORVETTE_SCALE : 1.5;
  const dorsalBeaconZ = topAt(-0.12 * L) + strobeOffset;
  dorsalStrobe.position.set(-L * 0.12, 0, dorsalBeaconZ);
  hullRollGroup.add(dorsalStrobe);

  const ventralStrobe = new THREE.Mesh(new THREE.SphereGeometry(navLightR, 8, 8), navStrobeMat);
  ventralStrobe.name = 'strobe_ventral';
  ventralStrobe.position.set(-L * 0.12, 0, botAt(-0.12 * L) - strobeOffset);
  hullRollGroup.add(ventralStrobe);

  if (isNebulon) {
    portNavLight.position.copy(sampleNebulonSurface([18.0 * FRIGATE_SCALE, 0, 4.5 * FRIGATE_SCALE], [0, 1, 0]));
    stbdNavLight.position.copy(sampleNebulonSurface([18.0 * FRIGATE_SCALE, 0, 4.5 * FRIGATE_SCALE], [0, -1, 0]));
    dorsalStrobe.position.copy(sampleNebulonSurface([-7.0 * FRIGATE_SCALE, 0, 0], [0, 0, 1]));
    ventralStrobe.position.copy(sampleNebulonSurface([-7.0 * FRIGATE_SCALE, 0, 0], [0, 0, -1]));
  } else if (isNx01) {
    portNavLight.position.copy(sampleNx01Surface([25, 0, 2], [0, 1, 0]));
    stbdNavLight.position.copy(sampleNx01Surface([25, 0, 2], [0, -1, 0]));
    dorsalStrobe.position.copy(sampleNx01Surface([-5, 0, 0], [0, 0, 1]));
    ventralStrobe.position.copy(sampleNx01Surface([-60, 0, 0], [0, 0, -1]));
  } else if (isGalactica) {
    portNavLight.position.copy(sampleGalacticaSurface([200, 0, -15], [0, 1, 0]));
    stbdNavLight.position.copy(sampleGalacticaSurface([200, 0, -15], [0, -1, 0]));
    dorsalStrobe.position.copy(sampleGalacticaSurface([-18, 0, 0], [0, 0, 1]));
    ventralStrobe.position.copy(sampleGalacticaSurface([-18, 0, 0], [0, 0, -1]));
  }

  // Engine gimbal articulation group, pinned at the stern drive
  // (Dreadnought: Yamato engine nozzle; Rocinante: Epstein bell throat; Frigate: Nebulon-B stern engine cluster; Battlestar: Galactica 4-nozzle bay.)
  const galNozzles = GALACTICA_MODEL.engineNozzles || [];
  const gimbalMountX = isYamato
    ? YAMATO_MODEL.engineNozzle.pos[0]
    : (isRocinante
      ? -15.5 * CORVETTE_SCALE
      : (isNebulon
        ? -26.5 * FRIGATE_SCALE
        : (isGalactica ? (galNozzles[0]?.pos?.[0] ?? -289.882) : (isNx01 ? NX01_IMPULSE_ENGINES[0].x : -L * 0.44))));
  const gimbalMountZ = isYamato
    ? YAMATO_MODEL.engineNozzle.pos[2]
    : (isNebulon
      ? 4.46 * FRIGATE_SCALE
      : (isGalactica ? (galNozzles[0]?.pos?.[2] ?? 13.198) : (isNx01 ? NX01_IMPULSE_ENGINES[0].z - 0.5 : 0)));
  const gimbalPivotGroup = new THREE.Group();
  gimbalPivotGroup.name = 'gimbalPivotGroup';
  gimbalPivotGroup.rotation.order = 'ZYX';
  gimbalPivotGroup.position.set(gimbalMountX, 0, gimbalMountZ);
  hullRollGroup.add(gimbalPivotGroup);
  shipGroup.gimbalPivotGroup = gimbalPivotGroup;
  shipGroup.userData.gimbalPivotGroup = gimbalPivotGroup;
  hullRollGroup.userData.gimbalPivotGroup = gimbalPivotGroup;

  // The Yamato mesh carries its own engine nozzle, so the dreadnought skips the collar,
  // drive bells and flank louvres below.
  const plasmaMat = new THREE.MeshBasicMaterial({ color: teamColorHex, map: plumeTex });
  let engineGlowMat = null;
  if (!isYamato) {
    if (isRocinante) {
      const rociBell = buildRocinanteDriveBell(darkNozzleMat, plasmaMat);
      rociBell.position.x = -gimbalMountX;
      gimbalPivotGroup.add(rociBell);

      const louvreGeo = new THREE.BoxGeometry(L * 0.1, W * 0.03, H * 0.32);
      for (const sign of [1, -1]) {
        const surf = sampleRocinanteSurface([-L * 0.22, 0, 0], [0, sign, 0]);
        const louvre = new THREE.Mesh(louvreGeo, radiatorMaterial);
        louvre.position.set(-L * 0.22, surf.y + sign * (W * 0.01), surf.z);
        hullRollGroup.add(louvre);
      }
    } else if (isNebulon) {
      // 7 stern engine nozzles + glowing throats mounted relative to gimbalPivotGroup
      const nozzles = NEBULON_MODEL.engineNozzles || [];
      for (const n of nozzles) {
        const nr = Math.max(0.65 * FRIGATE_SCALE, Math.min(0.95 * FRIGATE_SCALE, (n.radius || 0.246 * FRIGATE_SCALE) * 3.0));
        const collarLen = 1.6 * FRIGATE_SCALE;
        const collarGeo = new THREE.CylinderGeometry(nr * 0.78, nr, collarLen, 12, 1, true);
        collarGeo.rotateZ(Math.PI / 2);
        const throatGeo = new THREE.RingGeometry(nr * 0.42, nr * 0.78, 12);
        throatGeo.rotateY(Math.PI / 2);
        const nx = n.pos[0] - gimbalMountX;
        const ny = n.pos[1];
        const nz = n.pos[2] - gimbalMountZ;
        const collar = new THREE.Mesh(collarGeo, darkNozzleMat);
        collar.position.set(nx + collarLen * 0.35, ny, nz);
        gimbalPivotGroup.add(collar);
        const throat = new THREE.Mesh(throatGeo, plasmaMat);
        throat.position.set(nx - 0.12 * FRIGATE_SCALE, ny, nz);
        gimbalPivotGroup.add(throat);
      }

      // Flank radiator vents along the midsection spar
      const louvreGeo = new THREE.BoxGeometry(L * 0.11, 0.28 * FRIGATE_SCALE, 1.35 * FRIGATE_SCALE);
      for (const sign of [1, -1]) {
        const surf = sampleNebulonSurface([-10.0 * FRIGATE_SCALE, 0, 6.1 * FRIGATE_SCALE], [0, sign, 0]);
        const louvre = new THREE.Mesh(louvreGeo, radiatorMaterial);
        louvre.position.set(-10.0 * FRIGATE_SCALE, surf.y + sign * 0.08 * FRIGATE_SCALE, surf.z);
        hullRollGroup.add(louvre);
      }
    } else if (isNx01) {
      // Emissive deflector dish, Bussard collectors, nacelle grilles & impulse engines
      const glow = buildNx01GlowParts();
      hullRollGroup.add(glow.group);
      shipGroup.nx01Glow = glow.materials;
      hullRollGroup.nx01Glow = glow.materials;
      // Team livery is painted into the NX-01 skin (rim band), so no extra stripe meshes are needed.
    } else if (isGalactica) {
      engineGlowMat = new THREE.MeshBasicMaterial({
        color: teamColorHex,
        map: plumeTex,
        transparent: true,
        opacity: 0.9,
      });
      shipGroup.engineGlowMat = engineGlowMat;
      for (const n of galNozzles) {
        const nr = n.radius || 11.0;
        const throatGeo = new THREE.CircleGeometry(nr * 0.72, 14);
        throatGeo.rotateY(-Math.PI / 2);
        const nx = n.pos[0] - gimbalMountX;
        const ny = n.pos[1];
        const nz = n.pos[2] - gimbalMountZ;
        const throat = new THREE.Mesh(throatGeo, engineGlowMat);
        throat.position.set(nx - 0.5, ny, nz);
        gimbalPivotGroup.add(throat);
      }
    } else {
      // Gimbal collar ring around the drive housing
      const gimbalCollar = new THREE.Mesh(new THREE.TorusGeometry(W * 0.26, 1.2, 8, 16), darkGreebleMat);
      gimbalCollar.rotateY(Math.PI / 2);
      gimbalPivotGroup.add(gimbalCollar);

      // Drive bells: open fusion nozzles with a glowing throat ring, parented to the gimbal.
      const bellSpecs = { r: W * 0.13, len: L * 0.08, pts: [[W * 0.2, 0], [-W * 0.2, 0]] };
      const bellGeo = new THREE.CylinderGeometry(bellSpecs.r * 0.78, bellSpecs.r, bellSpecs.len, 16, 1, true);
      bellGeo.rotateZ(Math.PI / 2);
      const throatGeo = new THREE.RingGeometry(bellSpecs.r * 0.55, bellSpecs.r * 0.8, 16);
      throatGeo.rotateY(Math.PI / 2);
      const bellX = -L * 0.5 - gimbalMountX + 0.01 * L;
      for (const [py, pz] of bellSpecs.pts) {
        const bell = new THREE.Mesh(bellGeo, darkNozzleMat);
        bell.position.set(bellX, py, pz);
        gimbalPivotGroup.add(bell);
        const throat = new THREE.Mesh(throatGeo, plasmaMat);
        throat.position.set(bellX - bellSpecs.len * 0.5 + 0.2, py, pz);
        gimbalPivotGroup.add(throat);
      }

      // Side radiator louvres (heat glow): thin vents set flush into the flank
      const louvreGeo = new THREE.BoxGeometry(L * 0.1, W * 0.03, H * 0.36);
      for (const sign of [1, -1]) {
        const louvre = new THREE.Mesh(louvreGeo, radiatorMaterial);
        louvre.position.set(-L * 0.22, sign * (hwAt(-L * 0.22) + W * 0.01), 0);
        hullRollGroup.add(louvre);
      }
    }
  }

  // --- CLASS-SPECIFIC SUPERSTRUCTURE ---
  if (hullClass === 'corvette') {
    const S = CORVETTE_SCALE;
    // Rocinante-style dorsal comms dish seated flush on the mid-hull dorsal spine (clear of aft PDC).
    const dishGroup = new THREE.Group();
    dishGroup.name = 'commsDish';
    const dishBase = new THREE.Mesh(new THREE.CylinderGeometry(0.65 * S, 0.95 * S, 1.1 * S, 8), darkGreebleMat);
    const dishBowl = new THREE.Mesh(new THREE.ConeGeometry(1.6 * S, 0.8 * S, 10, 1, true), teamAccentMat);
    dishBowl.rotateX(-Math.PI / 4);
    dishBowl.position.set(0, 0, 0.95 * S);
    dishGroup.add(dishBase);
    dishGroup.add(dishBowl);
    dishGroup.position.set(-4.0 * S, 0, topAt(-4.0 * S) + 0.45 * S);
    hullRollGroup.add(dishGroup);
    shipGroup.userData.commsDish = dishGroup;
  }

  // Dreadnought, Rocinante & Nebulon-B: legacy ventral turret is hidden (kept for handle compatibility)
  // and the railgun is FIXED to the bow/chin. All weapon mounts stay under hullRollGroup.
  let turretGroup;
  let barrelRecoilGroup;
  let railgunGroup;
  let galacticaTurretHouseMat = null;
  let nx01TurretHouseMat = null;
  if (isYamato) {
    turretGroup = new THREE.Group();
    turretGroup.name = 'turretGroup';
    turretGroup.rotation.order = 'ZYX';
    turretGroup.visible = false;
    hullRollGroup.add(turretGroup);
    barrelRecoilGroup = new THREE.Group();
    barrelRecoilGroup.name = 'barrelRecoilGroup';
    turretGroup.add(barrelRecoilGroup);
    shipGroup.turretGroup = turretGroup;
    hullRollGroup.turretGroup = turretGroup;
    shipGroup.barrelRecoilGroup = barrelRecoilGroup;

    railgunGroup = new THREE.Group();
    railgunGroup.name = 'railgunGroup';
    const muzzle = YAMATO_MODEL.mainGunMuzzle.pos;
    railgunGroup.position.set(muzzle[0], muzzle[1], muzzle[2]);
    hullRollGroup.add(railgunGroup);
    shipGroup.railgunGroup = railgunGroup;
    hullRollGroup.railgunGroup = railgunGroup;
    shipGroup.userData.fixedMainGun = true;
  } else if (isRocinante) {
    turretGroup = new THREE.Group();
    turretGroup.name = 'turretGroup';
    turretGroup.rotation.order = 'ZYX';
    turretGroup.visible = false;
    hullRollGroup.add(turretGroup);
    barrelRecoilGroup = new THREE.Group();
    barrelRecoilGroup.name = 'barrelRecoilGroup';
    turretGroup.add(barrelRecoilGroup);
    shipGroup.turretGroup = turretGroup;
    hullRollGroup.turretGroup = turretGroup;
    shipGroup.barrelRecoilGroup = barrelRecoilGroup;

    const breechMat = new THREE.MeshStandardMaterial({
      color: 0xf3e8ff,
      map: greebleSkin.map,
      bumpMap: greebleSkin.bumpMap,
      bumpScale: 0.45,
      emissive: 0xc084fc,
      emissiveMap: plumeTex,
      emissiveIntensity: 1.2,
      roughness: 0.25,
      metalness: 0.9,
    });
    railgunGroup = buildRocinanteRailgun(armorPlateMat, darkGreebleMat, breechMat);
    hullRollGroup.add(railgunGroup);
    shipGroup.railgunGroup = railgunGroup;
    hullRollGroup.railgunGroup = railgunGroup;
    shipGroup.userData.fixedMainGun = true;

    const rocinantePdcs = buildRocinantePdcs(armorPlateMat, darkNozzleMat, darkGreebleMat);
    for (const pdc of rocinantePdcs) hullRollGroup.add(pdc.group);
    shipGroup.rocinantePdcs = rocinantePdcs;
    hullRollGroup.rocinantePdcs = rocinantePdcs;
    shipGroup.pdcTurrets = rocinantePdcs;
    hullRollGroup.pdcTurrets = rocinantePdcs;

    const torpedoTubes = buildRocinanteTorpedoTubes(darkGreebleMat, teamAccentMat);
    hullRollGroup.add(torpedoTubes);
    shipGroup.torpedoTubesGroup = torpedoTubes;
    hullRollGroup.torpedoTubesGroup = torpedoTubes;
  } else if (isNebulon) {
    turretGroup = new THREE.Group();
    turretGroup.name = 'turretGroup';
    turretGroup.rotation.order = 'ZYX';
    turretGroup.visible = false;
    hullRollGroup.add(turretGroup);
    barrelRecoilGroup = new THREE.Group();
    barrelRecoilGroup.name = 'barrelRecoilGroup';
    turretGroup.add(barrelRecoilGroup);
    shipGroup.turretGroup = turretGroup;
    hullRollGroup.turretGroup = turretGroup;
    shipGroup.barrelRecoilGroup = barrelRecoilGroup;

    const breechMat = new THREE.MeshStandardMaterial({
      color: 0xf3e8ff,
      map: greebleSkin.map,
      bumpMap: greebleSkin.bumpMap,
      bumpScale: 0.45,
      emissive: 0xc084fc,
      emissiveMap: plumeTex,
      emissiveIntensity: 1.2,
      roughness: 0.25,
      metalness: 0.9,
    });
    railgunGroup = buildNebulonRailgun(armorPlateMat, darkGreebleMat, breechMat);
    hullRollGroup.add(railgunGroup);
    shipGroup.railgunGroup = railgunGroup;
    hullRollGroup.railgunGroup = railgunGroup;
    shipGroup.userData.fixedMainGun = true;

    const nebulonTurrets = buildNebulonTurrets(armorPlateMat, darkNozzleMat, teamAccentMat);
    for (const t of Object.values(nebulonTurrets)) hullRollGroup.add(t.group);
    shipGroup.nebulonTurrets = nebulonTurrets;
    hullRollGroup.nebulonTurrets = nebulonTurrets;

    const nebulonPdcs = buildNebulonPdcs(armorPlateMat, darkNozzleMat, darkGreebleMat);
    for (const pdc of nebulonPdcs) hullRollGroup.add(pdc.group);
    shipGroup.nebulonPdcs = nebulonPdcs;
    hullRollGroup.nebulonPdcs = nebulonPdcs;
    shipGroup.pdcTurrets = nebulonPdcs;
    hullRollGroup.pdcTurrets = nebulonPdcs;

    const torpedoTubes = buildNebulonTorpedoTubes(darkGreebleMat, teamAccentMat);
    hullRollGroup.add(torpedoTubes);
    shipGroup.torpedoTubesGroup = torpedoTubes;
    hullRollGroup.torpedoTubesGroup = torpedoTubes;
  } else if (isNx01) {
    turretGroup = new THREE.Group();
    turretGroup.name = 'turretGroup';
    turretGroup.rotation.order = 'ZYX';
    turretGroup.visible = false;
    hullRollGroup.add(turretGroup);
    barrelRecoilGroup = new THREE.Group();
    barrelRecoilGroup.name = 'barrelRecoilGroup';
    turretGroup.add(barrelRecoilGroup);
    shipGroup.turretGroup = turretGroup;
    hullRollGroup.turretGroup = turretGroup;
    shipGroup.barrelRecoilGroup = barrelRecoilGroup;

    // NX-01 has NO railgun and NO flak: phase cannons (lasers) and photonic torpedoes only.
    railgunGroup = null;
    shipGroup.railgunGroup = null;
    hullRollGroup.railgunGroup = null;
    shipGroup.userData.hasRailgun = false;
    shipGroup.userData.hasFlak = false;

    nx01TurretHouseMat = new THREE.MeshStandardMaterial({
      color: 0xb8c0cc,
      flatShading: true,
      roughness: 0.5,
      metalness: 0.45,
      emissive: 0x1e293b,
      emissiveIntensity: 0.2,
    });
    const nx01MuzzleMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(teamColorHex).lerp(new THREE.Color(0xffffff), 0.72),
    });
    const nx01Turrets = buildNx01Turrets(nx01TurretHouseMat, darkNozzleMat, nx01MuzzleMat);
    for (const t of Object.values(nx01Turrets)) hullRollGroup.add(t.group);
    shipGroup.nx01Turrets = nx01Turrets;
    hullRollGroup.nx01Turrets = nx01Turrets;

    const torpedoTubes = buildNx01TorpedoTubes(darkGreebleMat, new THREE.MeshBasicMaterial({ color: 0xfff1d6 }));
    hullRollGroup.add(torpedoTubes);
    shipGroup.torpedoTubesGroup = torpedoTubes;
    hullRollGroup.torpedoTubesGroup = torpedoTubes;
  } else if (isGalactica) {
    turretGroup = new THREE.Group();
    turretGroup.name = 'turretGroup';
    turretGroup.rotation.order = 'ZYX';
    turretGroup.visible = false;
    hullRollGroup.add(turretGroup);
    barrelRecoilGroup = new THREE.Group();
    barrelRecoilGroup.name = 'barrelRecoilGroup';
    turretGroup.add(barrelRecoilGroup);
    shipGroup.turretGroup = turretGroup;
    hullRollGroup.turretGroup = turretGroup;
    shipGroup.barrelRecoilGroup = barrelRecoilGroup;

    // Galactica has NO railgun
    railgunGroup = null;
    shipGroup.railgunGroup = null;
    hullRollGroup.railgunGroup = null;
    shipGroup.userData.hasRailgun = false;

    galacticaTurretHouseMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      flatShading: true,
      roughness: 0.52,
      metalness: 0.42,
      emissive: 0x1e293b,
      emissiveIntensity: 0.22,
    });
    const galacticaMuzzleMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(teamColorHex).lerp(new THREE.Color(0xffffff), 0.72),
    });
    const galacticaTurrets = buildGalacticaTurrets(galacticaTurretHouseMat, darkNozzleMat, galacticaMuzzleMat, { instanced: true });
    for (const t of Object.values(galacticaTurrets)) hullRollGroup.add(t.group);
    if (galacticaTurrets._instancedGroup) hullRollGroup.add(galacticaTurrets._instancedGroup);
    shipGroup.galacticaTurrets = galacticaTurrets;
    hullRollGroup.galacticaTurrets = galacticaTurrets;

    const galacticaPdcs = buildGalacticaPdcs(armorPlateMat, darkNozzleMat, darkGreebleMat);
    for (const pdc of galacticaPdcs) hullRollGroup.add(pdc.group);
    shipGroup.galacticaPdcs = galacticaPdcs;
    hullRollGroup.galacticaPdcs = galacticaPdcs;
    shipGroup.pdcTurrets = galacticaPdcs;
    hullRollGroup.pdcTurrets = galacticaPdcs;

    const torpedoTubes = buildGalacticaTorpedoTubes(darkGreebleMat, teamAccentMat);
    hullRollGroup.add(torpedoTubes);
    shipGroup.torpedoTubesGroup = torpedoTubes;
    hullRollGroup.torpedoTubesGroup = torpedoTubes;

    // Subtle team livery accents along the outboard flight-pod shoulders & aft hull spine
    const stripeGeo = new THREE.BoxGeometry(58, 1.4, 0.8);
    for (const sign of [1, -1]) {
      const podTop = sampleGalacticaSurface([20, sign * 98, 0], [0, 0, 1]);
      const stripe = new THREE.Mesh(stripeGeo, teamAccentMat);
      stripe.name = sign > 0 ? 'teamStripe_port' : 'teamStripe_starboard';
      stripe.position.set(20, sign * 98, podTop.z + 0.35);
      hullRollGroup.add(stripe);
    }
    const dorsalStripeGeo = new THREE.BoxGeometry(72, 6.0, 0.8);
    const dorsalStripePos = sampleGalacticaSurface([-120, 0, 0], [0, 0, 1]);
    const dorsalStripe = new THREE.Mesh(dorsalStripeGeo, teamAccentMat);
    dorsalStripe.name = 'teamStripe_dorsal';
    dorsalStripe.position.set(-120, 0, dorsalStripePos.z + 0.35);
    hullRollGroup.add(dorsalStripe);
  } else {
    // Rotating multi-barrel turret on the ventral side, aimed by the weapons station.
    // It hangs below the keel so it stays clear of the dorsal railgun and the RCS pods.
    turretGroup = new THREE.Group();
    turretGroup.name = 'turretGroup';
    turretGroup.rotation.order = 'ZYX';
    turretGroup.position.set(L * 0.05, 0, botAt(L * 0.05));
    hullRollGroup.add(turretGroup);

    const turretHousing = new THREE.Mesh(new THREE.CylinderGeometry(W * 0.16, W * 0.2, H * 0.22, 16), armorPlateMat);
    turretHousing.rotation.x = Math.PI / 2;
    turretHousing.position.set(0, 0, -H * 0.04);
    turretGroup.add(turretHousing);

    // Sloped mantlet shield
    const mantlet = new THREE.Mesh(new THREE.BoxGeometry(L * 0.08, W * 0.22, H * 0.18), armorPlateMat);
    mantlet.position.set(L * 0.06, 0, -H * 0.04);
    mantlet.rotation.y = -0.25;
    turretGroup.add(mantlet);

    // Coaxial optical sensor pod with a cyan lens
    const sensorBox = new THREE.Mesh(new THREE.BoxGeometry(L * 0.06, W * 0.06, H * 0.08), darkGreebleMat);
    sensorBox.position.set(L * 0.08, 0, -H * 0.14);
    const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 0.5, 8), new THREE.MeshBasicMaterial({ color: 0x06b6d4, map: canopySkin.map }));
    lens.rotateZ(-Math.PI / 2);
    lens.position.set(L * 0.03 + 0.3, 0, 0);
    sensorBox.add(lens);
    turretGroup.add(sensorBox);

    // Twin barrels, cooling shrouds and muzzle collars share one recoil group.
    barrelRecoilGroup = new THREE.Group();
    barrelRecoilGroup.name = 'barrelRecoilGroup';
    barrelRecoilGroup.position.set(0, 0, -H * 0.04);
    turretGroup.add(barrelRecoilGroup);
    const barrelGeo = new THREE.CylinderGeometry(0.9, 0.9, L * 0.25, 8);
    barrelGeo.rotateZ(-Math.PI / 2);
    for (const sy of [-W * 0.06, W * 0.06]) {
      const barrel = new THREE.Mesh(barrelGeo, darkNozzleMat);
      barrel.position.set(L * 0.12, sy, 0);
      barrelRecoilGroup.add(barrel);
    }
    const shroudGeo = new THREE.CylinderGeometry(1.3, 1.3, L * 0.12, 8);
    shroudGeo.rotateZ(-Math.PI / 2);
    for (const sy of [-W * 0.06, W * 0.06]) {
      const shroud = new THREE.Mesh(shroudGeo, darkGreebleMat);
      shroud.position.set(L * 0.06, sy, 0);
      barrelRecoilGroup.add(shroud);
    }
    const muzzleGeo = new THREE.CylinderGeometry(1.2, 1.2, L * 0.04, 8);
    muzzleGeo.rotateZ(-Math.PI / 2);
    for (const sy of [-W * 0.06, W * 0.06]) {
      const muzzle = new THREE.Mesh(muzzleGeo, armorPlateMat);
      muzzle.position.set(L * 0.24, sy, 0);
      barrelRecoilGroup.add(muzzle);
    }
    shipGroup.turretGroup = turretGroup;
    hullRollGroup.turretGroup = turretGroup;
    shipGroup.barrelRecoilGroup = barrelRecoilGroup;

    // Heavy railgun on the forward deck (gameplay-facing: pivots at railgunGroup origin)
    railgunGroup = new THREE.Group();
    railgunGroup.name = 'railgunGroup';
    railgunGroup.position.set(L * 0.12, 0, topAt(L * 0.12) + 0.6);

    // Heavy armored trunnion mount
    const trunnion = new THREE.Mesh(new THREE.BoxGeometry(L * 0.14, 4.2, 3.6), armorPlateMat);
    trunnion.position.set(-L * 0.05, 0, 0);
    railgunGroup.add(trunnion);

    // Heavy twin-rail barrel along +X
    const railMat = new THREE.MeshStandardMaterial({
      color: 0xd8e2ee,
      map: armorSkin.map,
      bumpMap: armorSkin.bumpMap,
      bumpScale: 0.45,
      roughnessMap: armorSkin.roughnessMap,
      roughness: 0.4,
      metalness: 0.85,
    });
    const railGeo = new THREE.BoxGeometry(L * 0.36, 1.2, 1.4);
    railGeo.translate(L * 0.18, 0, 0);
    const railUpper = new THREE.Mesh(railGeo, railMat);
    railUpper.position.set(0, -1.2, 0);
    const railLower = new THREE.Mesh(railGeo, railMat);
    railLower.position.set(0, 1.2, 0);
    railgunGroup.add(railUpper);
    railgunGroup.add(railLower);

    // Twin magnetic accelerator coils
    const coilGeo = new THREE.TorusGeometry(2.0, 0.45, 8, 16);
    coilGeo.rotateY(Math.PI / 2);
    const coilMat = new THREE.MeshStandardMaterial({
      color: 0xd8e2ee,
      map: greebleSkin.map,
      bumpMap: greebleSkin.bumpMap,
      bumpScale: 0.45,
      roughnessMap: greebleSkin.roughnessMap,
      roughness: 0.45,
      metalness: 0.8,
    });
    const coil1 = new THREE.Mesh(coilGeo, coilMat);
    coil1.position.set(L * 0.12, 0, 0);
    const coil2 = new THREE.Mesh(coilGeo, coilMat);
    coil2.position.set(L * 0.24, 0, 0);
    railgunGroup.add(coil1);
    railgunGroup.add(coil2);

    // Slotted muzzle brake prongs at barrel tip
    const brakeGeo = new THREE.BoxGeometry(L * 0.06, 0.6, 2.2);
    const brakePort = new THREE.Mesh(brakeGeo, armorPlateMat);
    brakePort.position.set(L * 0.38, -1.2, 0);
    const brakeStbd = new THREE.Mesh(brakeGeo, armorPlateMat);
    brakeStbd.position.set(L * 0.38, 1.2, 0);
    railgunGroup.add(brakePort);
    railgunGroup.add(brakeStbd);

    // Glowing breech capacitor along +X
    const breechMat = new THREE.MeshStandardMaterial({
      color: 0xf3e8ff,
      map: greebleSkin.map,
      bumpMap: greebleSkin.bumpMap,
      bumpScale: 0.45,
      emissive: 0xc084fc,
      emissiveMap: plumeTex,
      emissiveIntensity: 1.2,
      roughness: 0.25,
      metalness: 0.9,
    });
    const breechMesh = new THREE.Mesh(new THREE.BoxGeometry(L * 0.12, 3.2, 3.0), breechMat);
    railgunGroup.add(breechMesh);

    hullRollGroup.add(railgunGroup);
    shipGroup.railgunGroup = railgunGroup;
    hullRollGroup.railgunGroup = railgunGroup;
  }

  // 10 RCS thruster pods (6 translation/yaw/roll + 4 pitch). Each pod's nozzle(s) and
  // cold-gas plumes sit flush on the actual hull surface (with balanced counter-jets on
  // roll couples and twin vents straddling dorsal weapons on Corvette/Frigate bow and
  // Yamato stern).
  const rcsPods = new Map();
  const rcsSpec = RCS_JET_SPECS[hullClass] || RCS_JET_SPECS.frigate;
  const rcsGasTex = getRcsGasJetBitmap();
  const ns = rcsSpec.nozzleScale;
  const nozzleLen = 1.4 * ns;
  const nozzleBaseR = 0.72 * ns;
  const nozzleTipR = 0.45 * ns;
  const nozzleExitDist = nozzleLen * 0.75 - 0.12 * ns;

  let mounts;
  if (isYamato) {
    const S = DREADNOUGHT_SCALE;
    const sBow = sampleYamatoHull(0.4 * L);
    const sStern = sampleYamatoHull(-0.4 * L);
    const sternTop = sampleYamatoHull(-0.35 * L).top;
    const bowPortPos = [0.4 * L, sampleYamatoWidthAtZ(0.4 * L, sBow.zAtHalfWidth, 1), sBow.zAtHalfWidth];
    const bowStbdPos = [0.4 * L, -sampleYamatoWidthAtZ(0.4 * L, sBow.zAtHalfWidth, -1), sBow.zAtHalfWidth];
    const sternPortPos = [-0.4 * L, sampleYamatoWidthAtZ(-0.4 * L, sStern.zAtHalfWidth, 1), sStern.zAtHalfWidth];
    const sternStbdPos = [-0.4 * L, -sampleYamatoWidthAtZ(-0.4 * L, sStern.zAtHalfWidth, -1), sStern.zAtHalfWidth];
    const drPri = [0, sampleYamatoWidthAtZ(0, 2.2 * S, 1), 2.2 * S];
    const drCnt = [0, -sampleYamatoWidthAtZ(0, -3.5 * S, -1), -3.5 * S];
    const vrPri = [0, sampleYamatoWidthAtZ(0, -3.5 * S, 1), -3.5 * S];
    const vrCnt = [0, -sampleYamatoWidthAtZ(0, 2.2 * S, -1), 2.2 * S];
    const bdPos = [0.35 * L, 0, sampleYamatoDeckZAtY(0.35 * L, 0, 1)];
    const bvPos = [0.35 * L, 0, sampleYamatoDeckZAtY(0.35 * L, 0, -1)];
    const sdPodPos = [-0.35 * L, 0, sternTop];
    const sdPortPos = [-0.35 * L, 3.5 * S, sampleYamatoDeckZAtY(-0.35 * L, 3.5 * S, 1)];
    const sdStbdPos = [-0.35 * L, -3.5 * S, sampleYamatoDeckZAtY(-0.35 * L, -3.5 * S, 1)];
    const svPos = [-0.35 * L, 0, sampleYamatoDeckZAtY(-0.35 * L, 0, -1)];

    mounts = [
      { id: 'bowPort', pos: bowPortPos, dir: [0, 1, 0], emitters: [{ pos: bowPortPos, dir: [0, 1, 0] }] },
      { id: 'bowStarboard', pos: bowStbdPos, dir: [0, -1, 0], emitters: [{ pos: bowStbdPos, dir: [0, -1, 0] }] },
      { id: 'sternPort', pos: sternPortPos, dir: [0, 1, 0], emitters: [{ pos: sternPortPos, dir: [0, 1, 0] }] },
      { id: 'sternStarboard', pos: sternStbdPos, dir: [0, -1, 0], emitters: [{ pos: sternStbdPos, dir: [0, -1, 0] }] },
      { id: 'dorsalRoll', pos: drPri, dir: [0, 1, 0], emitters: [{ pos: drPri, dir: [0, 1, 0] }, { pos: drCnt, dir: [0, -1, 0] }] },
      { id: 'ventralRoll', pos: vrPri, dir: [0, 1, 0], emitters: [{ pos: vrPri, dir: [0, 1, 0] }, { pos: vrCnt, dir: [0, -1, 0] }] },
      { id: 'bowDorsal', pos: bdPos, dir: [0, 0, 1], emitters: [{ pos: bdPos, dir: [0, 0, 1] }] },
      { id: 'bowVentral', pos: bvPos, dir: [0, 0, -1], emitters: [{ pos: bvPos, dir: [0, 0, -1] }] },
      { id: 'sternDorsal', pos: sdPodPos, dir: [0, 0, 1], emitters: [{ pos: sdPortPos, dir: [0, 0, 1] }, { pos: sdStbdPos, dir: [0, 0, 1] }] },
      { id: 'sternVentral', pos: svPos, dir: [0, 0, -1], emitters: [{ pos: svPos, dir: [0, 0, -1] }] },
    ];
  } else if (isRocinante) {
    const S = CORVETTE_SCALE;
    const toArr = (v) => [v.x, v.y, v.z];
    const bowPortPos = toArr(sampleRocinanteSurface([15.0 * S, 0, -1.3 * S], [0, 1, 0]));
    const bowStbdPos = toArr(sampleRocinanteSurface([15.0 * S, 0, -1.3 * S], [0, -1, 0]));
    const sternPortPos = toArr(sampleRocinanteSurface([-13.5 * S, 0, 0], [0, 1, 0]));
    const sternStbdPos = toArr(sampleRocinanteSurface([-13.5 * S, 0, 0], [0, -1, 0]));
    const drPri = toArr(sampleRocinanteSurface([0, 3.0 * S, 3.2 * S], [0, 1, 0]));
    const drCnt = toArr(sampleRocinanteSurface([0, -3.0 * S, -3.2 * S], [0, -1, 0]));
    const vrPri = toArr(sampleRocinanteSurface([0, 3.0 * S, -3.2 * S], [0, 1, 0]));
    const vrCnt = toArr(sampleRocinanteSurface([0, -3.0 * S, 3.2 * S], [0, -1, 0]));
    const bdPodPos = toArr(sampleRocinanteSurface([10.5 * S, 0, 0], [0, 0, 1]));
    const bdPortPos = toArr(sampleRocinanteSurface([10.5 * S, 2.9 * S, 0], [0, 0, 1]));
    const bdStbdPos = toArr(sampleRocinanteSurface([10.5 * S, -2.9 * S, 0], [0, 0, 1]));
    const bvPos = toArr(sampleRocinanteSurface([14.0 * S, 0, -1.5 * S], [0, 0, -1]));
    const sdPos = toArr(sampleRocinanteSurface([-13.5 * S, 0, 0], [0, 0, 1]));
    const svPos = toArr(sampleRocinanteSurface([-13.5 * S, 0, 0], [0, 0, -1]));

    mounts = [
      { id: 'bowPort', pos: bowPortPos, dir: [0, 1, 0], emitters: [{ pos: bowPortPos, dir: [0, 1, 0] }] },
      { id: 'bowStarboard', pos: bowStbdPos, dir: [0, -1, 0], emitters: [{ pos: bowStbdPos, dir: [0, -1, 0] }] },
      { id: 'sternPort', pos: sternPortPos, dir: [0, 1, 0], emitters: [{ pos: sternPortPos, dir: [0, 1, 0] }] },
      { id: 'sternStarboard', pos: sternStbdPos, dir: [0, -1, 0], emitters: [{ pos: sternStbdPos, dir: [0, -1, 0] }] },
      { id: 'dorsalRoll', pos: drPri, dir: [0, 1, 0], emitters: [{ pos: drPri, dir: [0, 1, 0] }, { pos: drCnt, dir: [0, -1, 0] }] },
      { id: 'ventralRoll', pos: vrPri, dir: [0, 1, 0], emitters: [{ pos: vrPri, dir: [0, 1, 0] }, { pos: vrCnt, dir: [0, -1, 0] }] },
      { id: 'bowDorsal', pos: bdPodPos, dir: [0, 0, 1], emitters: [{ pos: bdPortPos, dir: [0, 0, 1] }, { pos: bdStbdPos, dir: [0, 0, 1] }] },
      { id: 'bowVentral', pos: bvPos, dir: [0, 0, -1], emitters: [{ pos: bvPos, dir: [0, 0, -1] }] },
      { id: 'sternDorsal', pos: sdPos, dir: [0, 0, 1], emitters: [{ pos: sdPos, dir: [0, 0, 1] }] },
      { id: 'sternVentral', pos: svPos, dir: [0, 0, -1], emitters: [{ pos: svPos, dir: [0, 0, -1] }] },
    ];
  } else if (isNebulon) {
    const S = FRIGATE_SCALE;
    const toArr = (v) => [v.x, v.y, v.z];
    const bowPortPos = toArr(sampleNebulonSurface([21.5 * S, 0, 1.5 * S], [0, 1, 0]));
    const bowStbdPos = toArr(sampleNebulonSurface([21.5 * S, 0, 1.5 * S], [0, -1, 0]));
    const sternPortPos = toArr(sampleNebulonSurface([-24.5 * S, 0, 4.2 * S], [0, 1, 0]));
    const sternStbdPos = toArr(sampleNebulonSurface([-24.5 * S, 0, 4.2 * S], [0, -1, 0]));
    const drPri = toArr(sampleNebulonSurface([19.0 * S, 0, 6.0 * S], [0, 1, 0]));
    const drCnt = toArr(sampleNebulonSurface([19.0 * S, 0, -4.0 * S], [0, -1, 0]));
    const vrPri = toArr(sampleNebulonSurface([19.0 * S, 0, -4.0 * S], [0, 1, 0]));
    const vrCnt = toArr(sampleNebulonSurface([19.0 * S, 0, 6.0 * S], [0, -1, 0]));
    const bdPodPos = toArr(sampleNebulonSurface([20.5 * S, 0, 0], [0, 0, 1]));
    const bdPortPos = toArr(sampleNebulonSurface([20.5 * S, 2.8 * S, 0], [0, 0, 1]));
    const bdStbdPos = toArr(sampleNebulonSurface([20.5 * S, -2.8 * S, 0], [0, 0, 1]));
    const bvPodPos = toArr(sampleNebulonSurface([20.5 * S, 2.6 * S, 0], [0, 0, -1]));
    const bvPortPos = bvPodPos;
    const bvStbdPos = toArr(sampleNebulonSurface([20.5 * S, -2.6 * S, 0], [0, 0, -1]));
    const sdPos = toArr(sampleNebulonSurface([-24.5 * S, 0, 0], [0, 0, 1]));
    const svPos = toArr(sampleNebulonSurface([-24.5 * S, 0, 0], [0, 0, -1]));

    mounts = [
      { id: 'bowPort', pos: bowPortPos, dir: [0, 1, 0], emitters: [{ pos: bowPortPos, dir: [0, 1, 0] }] },
      { id: 'bowStarboard', pos: bowStbdPos, dir: [0, -1, 0], emitters: [{ pos: bowStbdPos, dir: [0, -1, 0] }] },
      { id: 'sternPort', pos: sternPortPos, dir: [0, 1, 0], emitters: [{ pos: sternPortPos, dir: [0, 1, 0] }] },
      { id: 'sternStarboard', pos: sternStbdPos, dir: [0, -1, 0], emitters: [{ pos: sternStbdPos, dir: [0, -1, 0] }] },
      { id: 'dorsalRoll', pos: drPri, dir: [0, 1, 0], emitters: [{ pos: drPri, dir: [0, 1, 0] }, { pos: drCnt, dir: [0, -1, 0] }] },
      { id: 'ventralRoll', pos: vrPri, dir: [0, 1, 0], emitters: [{ pos: vrPri, dir: [0, 1, 0] }, { pos: vrCnt, dir: [0, -1, 0] }] },
      { id: 'bowDorsal', pos: bdPodPos, dir: [0, 0, 1], emitters: [{ pos: bdPortPos, dir: [0, 0, 1] }, { pos: bdStbdPos, dir: [0, 0, 1] }] },
      { id: 'bowVentral', pos: bvPodPos, dir: [0, 0, -1], emitters: [{ pos: bvPortPos, dir: [0, 0, -1] }, { pos: bvStbdPos, dir: [0, 0, -1] }] },
      { id: 'sternDorsal', pos: sdPos, dir: [0, 0, 1], emitters: [{ pos: sdPos, dir: [0, 0, 1] }] },
      { id: 'sternVentral', pos: svPos, dir: [0, 0, -1], emitters: [{ pos: svPos, dir: [0, 0, -1] }] },
    ];
  } else if (isNx01) {
    const toArr = (v) => [v.x, v.y, v.z];
    const bowPortPos = toArr(sampleNx01Surface([60, 0, 0], [0, 1, 0]));
    const bowStbdPos = toArr(sampleNx01Surface([60, 0, 0], [0, -1, 0]));
    // Stern quads ride the warp nacelle outboard / inboard flanks (physical lever arm aft of the CoM).
    const sternPortPos = toArr(sampleNx01Surface([-60, 0, 16.7], [0, 1, 0]));
    const sternStbdPos = toArr(sampleNx01Surface([-60, 0, 16.7], [0, -1, 0]));
    const drPri = toArr(sampleNx01Surface([40, 0, 1.5], [0, 1, 0]));
    const drCnt = toArr(sampleNx01Surface([40, 0, -1.5], [0, -1, 0]));
    const vrPri = toArr(sampleNx01Surface([40, 0, -1.5], [0, 1, 0]));
    const vrCnt = toArr(sampleNx01Surface([40, 0, 1.5], [0, -1, 0]));
    const bdPos = toArr(sampleNx01Surface([75, 0, 0], [0, 0, 1]));
    const bvPos = toArr(sampleNx01Surface([75, 0, 0], [0, 0, -1]));
    const sdPos = toArr(sampleNx01Surface([-30, 28, 0], [0, 0, 1]));
    const svPos = toArr(sampleNx01Surface([-30, 28, 0], [0, 0, -1]));
    const sdPos2 = toArr(sampleNx01Surface([-30, -28, 0], [0, 0, 1]));
    const svPos2 = toArr(sampleNx01Surface([-30, -28, 0], [0, 0, -1]));

    mounts = [
      { id: 'bowPort', pos: bowPortPos, dir: [0, 1, 0], emitters: [{ pos: bowPortPos, dir: [0, 1, 0] }] },
      { id: 'bowStarboard', pos: bowStbdPos, dir: [0, -1, 0], emitters: [{ pos: bowStbdPos, dir: [0, -1, 0] }] },
      { id: 'sternPort', pos: sternPortPos, dir: [0, 1, 0], emitters: [{ pos: sternPortPos, dir: [0, 1, 0] }] },
      { id: 'sternStarboard', pos: sternStbdPos, dir: [0, -1, 0], emitters: [{ pos: sternStbdPos, dir: [0, -1, 0] }] },
      { id: 'dorsalRoll', pos: drPri, dir: [0, 1, 0], emitters: [{ pos: drPri, dir: [0, 1, 0] }, { pos: drCnt, dir: [0, -1, 0] }] },
      { id: 'ventralRoll', pos: vrPri, dir: [0, 1, 0], emitters: [{ pos: vrPri, dir: [0, 1, 0] }, { pos: vrCnt, dir: [0, -1, 0] }] },
      { id: 'bowDorsal', pos: bdPos, dir: [0, 0, 1], emitters: [{ pos: bdPos, dir: [0, 0, 1] }] },
      { id: 'bowVentral', pos: bvPos, dir: [0, 0, -1], emitters: [{ pos: bvPos, dir: [0, 0, -1] }] },
      { id: 'sternDorsal', pos: sdPos, dir: [0, 0, 1], emitters: [{ pos: sdPos, dir: [0, 0, 1] }, { pos: sdPos2, dir: [0, 0, 1] }] },
      { id: 'sternVentral', pos: svPos, dir: [0, 0, -1], emitters: [{ pos: svPos, dir: [0, 0, -1] }, { pos: svPos2, dir: [0, 0, -1] }] },
    ];
  } else if (isGalactica) {
    const toArr = (v) => [v.x, v.y, v.z];
    const bowPortPos = toArr(sampleGalacticaSurface([230, 0, -15], [0, 1, 0]));
    const bowStbdPos = toArr(sampleGalacticaSurface([230, 0, -15], [0, -1, 0]));
    const sternPortPos = toArr(sampleGalacticaSurface([-230, 0, 10], [0, 1, 0]));
    const sternStbdPos = toArr(sampleGalacticaSurface([-230, 0, 10], [0, -1, 0]));
    const drPri = toArr(sampleGalacticaSurface([15.5, 0, 15], [0, 1, 0]));
    const drCnt = toArr(sampleGalacticaSurface([15.5, 0, -25], [0, -1, 0]));
    const vrPri = toArr(sampleGalacticaSurface([15.5, 0, -25], [0, 1, 0]));
    const vrCnt = toArr(sampleGalacticaSurface([15.5, 0, 15], [0, -1, 0]));
    const bdPos = toArr(sampleGalacticaSurface([225, 0, 0], [0, 0, 1]));
    const bvPos = toArr(sampleGalacticaSurface([225, 0, 0], [0, 0, -1]));
    const sdPos = toArr(sampleGalacticaSurface([-225, 0, 0], [0, 0, 1]));
    const svPos = toArr(sampleGalacticaSurface([-225, 0, 0], [0, 0, -1]));

    mounts = [
      { id: 'bowPort', pos: bowPortPos, dir: [0, 1, 0], emitters: [{ pos: bowPortPos, dir: [0, 1, 0] }] },
      { id: 'bowStarboard', pos: bowStbdPos, dir: [0, -1, 0], emitters: [{ pos: bowStbdPos, dir: [0, -1, 0] }] },
      { id: 'sternPort', pos: sternPortPos, dir: [0, 1, 0], emitters: [{ pos: sternPortPos, dir: [0, 1, 0] }] },
      { id: 'sternStarboard', pos: sternStbdPos, dir: [0, -1, 0], emitters: [{ pos: sternStbdPos, dir: [0, -1, 0] }] },
      { id: 'dorsalRoll', pos: drPri, dir: [0, 1, 0], emitters: [{ pos: drPri, dir: [0, 1, 0] }, { pos: drCnt, dir: [0, -1, 0] }] },
      { id: 'ventralRoll', pos: vrPri, dir: [0, 1, 0], emitters: [{ pos: vrPri, dir: [0, 1, 0] }, { pos: vrCnt, dir: [0, -1, 0] }] },
      { id: 'bowDorsal', pos: bdPos, dir: [0, 0, 1], emitters: [{ pos: bdPos, dir: [0, 0, 1] }] },
      { id: 'bowVentral', pos: bvPos, dir: [0, 0, -1], emitters: [{ pos: bvPos, dir: [0, 0, -1] }] },
      { id: 'sternDorsal', pos: sdPos, dir: [0, 0, 1], emitters: [{ pos: sdPos, dir: [0, 0, 1] }] },
      { id: 'sternVentral', pos: svPos, dir: [0, 0, -1], emitters: [{ pos: svPos, dir: [0, 0, -1] }] },
    ];
  } else {
    const bowPortPos = [0.4 * L, 0.5 * W, 0];
    const bowStbdPos = [0.4 * L, -0.5 * W, 0];
    const sternPortPos = [-0.4 * L, 0.5 * W, 0];
    const sternStbdPos = [-0.4 * L, -0.5 * W, 0];
    const drPri = [0, 0.5 * W, 0.5 * H];
    const drCnt = [0, -0.5 * W, -0.5 * H];
    const vrPri = [0, 0.5 * W, -0.5 * H];
    const vrCnt = [0, -0.5 * W, 0.5 * H];
    const bdPos = [0.4 * L, 0, 0.5 * H];
    const bvPos = [0.4 * L, 0, -0.5 * H];
    const sdPos = [-0.4 * L, 0, 0.5 * H];
    const svPos = [-0.4 * L, 0, -0.5 * H];

    mounts = [
      { id: 'bowPort', pos: bowPortPos, dir: [0, 1, 0], emitters: [{ pos: bowPortPos, dir: [0, 1, 0] }] },
      { id: 'bowStarboard', pos: bowStbdPos, dir: [0, -1, 0], emitters: [{ pos: bowStbdPos, dir: [0, -1, 0] }] },
      { id: 'sternPort', pos: sternPortPos, dir: [0, 1, 0], emitters: [{ pos: sternPortPos, dir: [0, 1, 0] }] },
      { id: 'sternStarboard', pos: sternStbdPos, dir: [0, -1, 0], emitters: [{ pos: sternStbdPos, dir: [0, -1, 0] }] },
      { id: 'dorsalRoll', pos: drPri, dir: [0, 1, 0], emitters: [{ pos: drPri, dir: [0, 1, 0] }, { pos: drCnt, dir: [0, -1, 0] }] },
      { id: 'ventralRoll', pos: vrPri, dir: [0, 1, 0], emitters: [{ pos: vrPri, dir: [0, 1, 0] }, { pos: vrCnt, dir: [0, -1, 0] }] },
      { id: 'bowDorsal', pos: bdPos, dir: [0, 0, 1], emitters: [{ pos: bdPos, dir: [0, 0, 1] }] },
      { id: 'bowVentral', pos: bvPos, dir: [0, 0, -1], emitters: [{ pos: bvPos, dir: [0, 0, -1] }] },
      { id: 'sternDorsal', pos: sdPos, dir: [0, 0, 1], emitters: [{ pos: sdPos, dir: [0, 0, 1] }] },
      { id: 'sternVentral', pos: svPos, dir: [0, 0, -1], emitters: [{ pos: svPos, dir: [0, 0, -1] }] },
    ];
  }

  for (const m of mounts) {
    const podGroup = new THREE.Group();
    podGroup.name = `rcsPod_${m.id}`;
    podGroup.position.set(m.pos[0], m.pos[1], m.pos[2]);
    podGroup.userData.id = m.id;
    podGroup.userData.dir = m.dir;

    const emitterNozzles = [];
    const emitterPlumes = [];

    for (let idx = 0; idx < m.emitters.length; idx++) {
      const em = m.emitters[idx];
      const lx = em.pos[0] - m.pos[0];
      const ly = em.pos[1] - m.pos[1];
      const lz = em.pos[2] - m.pos[2];

      // Compact thruster nozzle with wider base seated in hull skin and narrower tip facing space
      const nozzleGeo = new THREE.CylinderGeometry(nozzleTipR, nozzleBaseR, nozzleLen, 10);
      nozzleGeo.translate(0, nozzleLen * 0.25, 0);
      orientGeometryAlongDir(nozzleGeo, em.dir);
      const nozzleMesh = new THREE.Mesh(nozzleGeo, darkNozzleMat);
      nozzleMesh.position.set(lx, ly, lz);
      podGroup.add(nozzleMesh);
      emitterNozzles.push(nozzleMesh);

      // Open-ended outer mist cone: apex faces ship inside nozzle tip, expands outward into space
      const outerGeo = createRcsPlumeConeGeo(rcsSpec.outerRadius, rcsSpec.plumeLength, em.dir);
      const outerMat = new THREE.MeshBasicMaterial({
        color: 0xdbeafe,
        map: rcsGasTex,
        transparent: true,
        opacity: RCS_PLUME_OUTER_OPACITY,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const outerMesh = new THREE.Mesh(outerGeo, outerMat);
      outerMesh.name = idx === 0 ? 'plume' : 'plume_aux';
      outerMesh.position.set(
        lx + em.dir[0] * nozzleExitDist,
        ly + em.dir[1] * nozzleExitDist,
        lz + em.dir[2] * nozzleExitDist
      );
      outerMesh.visible = false;
      outerMesh.userData.baseOpacity = RCS_PLUME_OUTER_OPACITY;
      outerMesh.userData.dir = em.dir;

      // Inner dense cold-gas Mach core cone (inherits visibility and apex-pinned scaling)
      const coreGeo = createRcsPlumeConeGeo(
        rcsSpec.outerRadius * rcsSpec.coreRadiusRatio,
        rcsSpec.plumeLength * rcsSpec.coreLengthRatio,
        em.dir
      );
      const coreMat = new THREE.MeshBasicMaterial({
        color: 0xf0f9ff,
        map: rcsGasTex,
        transparent: true,
        opacity: RCS_PLUME_CORE_OPACITY,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const coreMesh = new THREE.Mesh(coreGeo, coreMat);
      coreMesh.name = 'plumeCore';
      coreMesh.userData.baseOpacity = RCS_PLUME_CORE_OPACITY;
      outerMesh.add(coreMesh);

      podGroup.add(outerMesh);
      emitterPlumes.push({ mesh: outerMesh, coreMesh, dir: em.dir });
    }

    hullRollGroup.add(podGroup);
    const podObj = {
      group: podGroup,
      housing: emitterNozzles[0],
      nozzle: emitterNozzles[0],
      plume: emitterPlumes[0].mesh,
      plumes: emitterPlumes,
      nozzles: emitterNozzles,
      id: m.id,
      dir: m.dir,
    };
    rcsPods.set(m.id, podObj);
    rcsPods[m.id] = podObj;
  }
  shipGroup.rcsPods = rcsPods;
  hullRollGroup.rcsPods = rcsPods;

  // Main drive: layered plasma plumes + engine PointLight, parented to gimbalPivotGroup
  const drivePlumeGroup = new THREE.Group();
  drivePlumeGroup.name = 'drivePlumeGroup';
  // (Dreadnought: at nozzle; Rocinante: at Epstein bell exit; Nebulon-B: at 7-nozzle stern plane; Battlestar: at 4-nozzle bay.)
  const nebExitX = NEBULON_MODEL.engineNozzles?.[0]?.pos?.[0] ?? (-28.847 * FRIGATE_SCALE);
  drivePlumeGroup.position.set(
    (isYamato || isGalactica || isNx01) ? 0 : (isRocinante ? -20.0 * CORVETTE_SCALE - gimbalMountX : (isNebulon ? nebExitX - gimbalMountX : -L * 0.48 - gimbalMountX)),
    0,
    0
  );
  // Each nozzle: an outline-free HDR core + wider outer plasma sheath (shader fades the
  // silhouette and the tail), plus a camera-facing gleam sprite at the nozzle mouth.
  const exhaustNozzles = [];
  if (isNebulon) {
    for (const n of (NEBULON_MODEL.engineNozzles || [])) {
      const nr = Math.max(0.65 * FRIGATE_SCALE, Math.min(0.95 * FRIGATE_SCALE, (n.radius || 0.246 * FRIGATE_SCALE) * 3.0));
      exhaustNozzles.push({
        x: n.pos[0] - nebExitX, y: n.pos[1], z: n.pos[2] - gimbalMountZ, radius: nr,
        coreR: nr * 0.62, coreLen: L * 0.24, outerR: nr * 1.3, outerLen: L * 0.40,
      });
    }
  } else if (isNx01) {
    // Twin impulse engines at the saucer aft edge (physics y -> three -y)
    for (const e of NX01_IMPULSE_ENGINES) {
      const nr = 4.2;
      exhaustNozzles.push({
        x: e.x - 2.2 - gimbalMountX, y: -e.y, z: e.z - 0.5 - gimbalMountZ, radius: nr,
        coreR: nr * 0.55, coreLen: L * 0.2, outerR: nr * 1.2, outerLen: L * 0.36,
      });
    }
  } else if (isGalactica) {
    for (const n of galNozzles) {
      const nr = n.radius || 11.0;
      exhaustNozzles.push({
        x: n.pos[0] - gimbalMountX, y: n.pos[1], z: n.pos[2] - gimbalMountZ, radius: nr,
        coreR: nr * 0.58, coreLen: nr * 11.0, outerR: nr * 1.2, outerLen: nr * 18.5,
      });
    }
  } else {
    const plumeCoreR = isYamato ? YAMATO_MODEL.engineNozzle.radius * 0.6 : (isRocinante ? 1.85 * CORVETTE_SCALE : W * 0.12);
    const plumeOuterR = isYamato ? YAMATO_MODEL.engineNozzle.radius : (isRocinante ? 3.2 * CORVETTE_SCALE : W * 0.22);
    exhaustNozzles.push({
      x: 0, y: 0, z: 0, radius: plumeOuterR,
      coreR: plumeCoreR, coreLen: L * 0.35, outerR: plumeOuterR * 1.15, outerLen: L * 0.58,
    });
  }

  const driveExhaust = { time: 0, materials: [], glares: [] };
  const coreExhaustMat = createDriveExhaustMaterial(teamColorHex, true, 0.0);
  const outerExhaustMat = createDriveExhaustMaterial(teamColorHex, false, 2.7);
  driveExhaust.materials.push(coreExhaustMat, outerExhaustMat);
  const exhaustPlumes = [];
  for (const nz of exhaustNozzles) {
    const outerMesh = new THREE.Mesh(getDriveExhaustConeGeo(nz.outerR, nz.outerLen), outerExhaustMat);
    outerMesh.name = 'driveExhaustOuter';
    outerMesh.position.set(nz.x, nz.y, nz.z);
    outerMesh.renderOrder = 994;
    outerMesh.frustumCulled = false;
    drivePlumeGroup.add(outerMesh);

    const coreMesh = new THREE.Mesh(getDriveExhaustConeGeo(nz.coreR, nz.coreLen), coreExhaustMat);
    coreMesh.name = 'driveExhaustCore';
    coreMesh.position.set(nz.x, nz.y, nz.z);
    coreMesh.renderOrder = 995;
    coreMesh.frustumCulled = false;
    drivePlumeGroup.add(coreMesh);

    addDriveGlare(drivePlumeGroup, driveExhaust.glares, nz.x - nz.radius * 0.5, nz.y, nz.z, nz.radius * 6.5, teamColorHex);
    exhaustPlumes.push({ coreMesh, outerMesh, radius: nz.radius });
  }
  shipGroup.userData.driveExhaust = driveExhaust;
  if (isNebulon) {
    shipGroup.enginePlumes = exhaustPlumes;
  } else if (isNx01 || isGalactica) {
    shipGroup.mainDrivePlumes = exhaustPlumes;
    shipGroup.enginePlumes = exhaustPlumes;
  }

  const engineLight = new THREE.PointLight(teamColorHex, 0, hullClass === 'corvette' ? 280 : (isGalactica ? 1000 : (isNx01 ? 500 : 600)));
  engineLight.position.set(-L * 0.1, 0, 0);
  drivePlumeGroup.add(engineLight);

  gimbalPivotGroup.add(drivePlumeGroup);
  shipGroup.drivePlumeGroup = drivePlumeGroup;
  shipGroup.engineLight = engineLight;

  // 4-quadrant geodesic hex shields (shieldGroup)
  // Dreadnought only: five articulated laser turrets, 30 instanced flak guns and team running
  // lights. All of them live under hullRollGroup so the own-ship POV hiding (and the PiP
  // restore) treats them like the rest of the hull.
  let yamatoTurretHouseMat = null;
  if (isYamato) {
    yamatoTurretHouseMat = new THREE.MeshStandardMaterial({
      color: 0xdbeafe,
      vertexColors: true,
      flatShading: true,
      roughness: 0.46,
      metalness: 0.18,
      emissive: 0x1e293b,
      emissiveIntensity: 0.28,
    });
    const barrelMats = {};
    for (const [type] of Object.entries(YAMATO_MODEL.templates)) {
      const isMain = type === 'main';
      barrelMats[type] = new THREE.MeshStandardMaterial({
        color: isMain ? 0xe2e8f0 : 0xcbd5e1,
        flatShading: false,
        roughness: isMain ? 0.34 : 0.36,
        metalness: 0.22,
        emissive: 0x334155,
        emissiveIntensity: isMain ? 0.38 : 0.36,
      });
    }
    const yamatoMuzzleTipMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(teamColorHex).lerp(new THREE.Color(0xffffff), 0.72),
    });
    const yamatoTurrets = buildYamatoTurrets(yamatoTurretHouseMat, barrelMats, yamatoMuzzleTipMat);
    for (const t of Object.values(yamatoTurrets)) hullRollGroup.add(t.yawGroup);
    shipGroup.yamatoTurrets = yamatoTurrets;

    const flak = buildYamatoFlak(new THREE.MeshStandardMaterial({
      color: 0x9aa4b2,
      flatShading: true,
      roughness: 0.6,
      metalness: 0.5,
    }));
    hullRollGroup.add(flak);
    shipGroup.userData.flakMounts = flak.userData.flakMounts;
    shipGroup.userData.yamatoFlak = flak;

    const torpedoTubes = buildYamatoTorpedoTubes(darkGreebleMat, teamAccentMat);
    hullRollGroup.add(torpedoTubes);
    shipGroup.torpedoTubesGroup = torpedoTubes;
    hullRollGroup.torpedoTubesGroup = torpedoTubes;

    // Team identity: small emissive running lights on the hull skin (bow, stern, bridge top).
    const teamLights = new THREE.Group();
    teamLights.name = 'teamLights';
    const teamLightGeo = new THREE.SphereGeometry(0.45 * DREADNOUGHT_SCALE, 8, 6);
    const teamLightMat = new THREE.MeshBasicMaterial({ color: teamColorHex });
    for (const lx of [60 * DREADNOUGHT_SCALE, -60 * DREADNOUGHT_SCALE]) {
      const sec = sampleYamatoHull(lx);
      for (const side of [1, -1]) {
        const lamp = new THREE.Mesh(teamLightGeo, teamLightMat);
        lamp.position.set(lx, side * Math.max(0, sec.halfWidth - 0.1 * DREADNOUGHT_SCALE), sec.zAtHalfWidth);
        teamLights.add(lamp);
      }
    }
    const towerLamp = new THREE.Mesh(teamLightGeo, teamLightMat);
    towerLamp.position.set(-13 * DREADNOUGHT_SCALE, 0, sampleYamatoHull(-13 * DREADNOUGHT_SCALE).top + 0.4 * DREADNOUGHT_SCALE);
    teamLights.add(towerLamp);
    hullRollGroup.add(teamLights);
  }

  if (isGalactica || isNx01 || isRocinante) {
    // Battlestar Galactica, NX-01, and Rocinante have NO shields: keep shieldGroup empty and mark hasShields = false.
    shieldGroup.visible = false;
    shieldGroup.userData.quads = null;
    shipGroup.shieldQuads = null;
    shipGroup.hasShields = false;
    shipGroup.userData.hasShields = false;
  } else {
    // (Dreadnought & Frigate: capsule zones from getCapsuleShieldGeometries(), not sphere patches.)
    const capsuleSpec = isYamato ? DREADNOUGHT_SHIELD_CAPSULE : (isNebulon ? FRIGATE_SHIELD_CAPSULE : null);
    const capsuleGeos = capsuleSpec ? getCapsuleShieldGeometries(capsuleSpec) : null;
    const shieldRadius = Math.round(28 * CORVETTE_SCALE * 10) / 10; // 32.2 for corvette
    // SphereGeometry patches are centred on local -X at rotateZ(0). Ship nose is +X and
    // starboard is -Y (three.js space mirrors sim +Y), so each patch is rotated to match:
    // fore -> +X, aft -> -X, starboard -> -Y, port -> +Y.
    // Port and starboard extend phi across [-π/2, +π/2] so they wrap all the way up (+Z)
    // and down (-Z) to meet at the dorsal/ventral midline (y = 0) while leaving fore (+X)
    // and aft (-X) uncapped.
    const quads = [
      { key: 'fore', angle: Math.PI, phiStart: -Math.PI / 4, phiLength: Math.PI / 2 },
      { key: 'starboard', angle: Math.PI / 2, phiStart: -Math.PI / 2, phiLength: Math.PI },
      { key: 'aft', angle: 0, phiStart: -Math.PI / 4, phiLength: Math.PI / 2 },
      { key: 'port', angle: -Math.PI / 2, phiStart: -Math.PI / 2, phiLength: Math.PI },
    ];

    const shieldQuads = {};
    for (const q of quads) {
      const quadGroup = new THREE.Group();
      quadGroup.name = `shield_${q.key}`;

      let segGeo;
      if (capsuleGeos) {
        segGeo = capsuleGeos[q.key];
      } else {
        segGeo = new THREE.SphereGeometry(shieldRadius, 16, 8, q.phiStart, q.phiLength, Math.PI * 0.2, Math.PI * 0.6);
        segGeo.rotateZ(q.angle);
      }

      const segMat = new THREE.ShaderMaterial({
        uniforms: {
          uMap: { value: shieldHexTex },
          uColor: { value: new THREE.Color(teamColorHex) },
          uOpacity: { value: 0.10 },
          uTime: { value: 0 },
          uImpacts: { value: shieldImpacts },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          varying vec3 vLocalPos;
          void main() {
            vUv = uv;
            vLocalPos = position;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform sampler2D uMap;
          uniform vec3 uColor;
          uniform float uOpacity;
          uniform float uTime;
          uniform vec4 uImpacts[4];
          varying vec2 vUv;
          varying vec3 vLocalPos;
          void main() {
            vec4 tex = texture2D(uMap, vUv);
            float rippleBoost = 0.0;
            for (int i = 0; i < 4; i++) {
              vec4 imp = uImpacts[i];
              if (imp.w >= 0.0) {
                float age = uTime - imp.w;
                if (age >= 0.0 && age < 0.75) {
                  float dist = distance(vLocalPos, imp.xyz);
                  float waveFront = age * 140.0;
                  float ring = exp(-pow((dist - waveFront) * 0.09, 2.0));
                  float core = exp(-dist * 0.05) * max(0.0, 1.0 - age * 2.5);
                  float fade = 1.0 - (age / 0.75);
                  rippleBoost += (ring * 0.9 + core * 0.6) * fade;
                }
              }
            }
            float alpha = clamp(uOpacity * tex.a + rippleBoost * 0.65, 0.0, 0.95);
            vec3 col = mix(uColor * tex.rgb, vec3(0.85, 0.96, 1.0), clamp(rippleBoost * 0.7, 0.0, 1.0));
            gl_FragColor = vec4(col, alpha);
          }
        `,
        transparent: true,
        side: THREE.FrontSide,
        depthWrite: false,
      });
      segMat.map = shieldHexTex;
      segMat.opacity = 0.10;
      const segMesh = new THREE.Mesh(segGeo, segMat);
      quadGroup.add(segMesh);

      const wireGeo = new THREE.WireframeGeometry(segGeo);
      const wireMat = new THREE.LineBasicMaterial({
        color: teamColorHex,
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
      });
      const wireMesh = new THREE.LineSegments(wireGeo, wireMat);
      quadGroup.add(wireMesh);

      shieldGroup.add(quadGroup);
      shieldQuads[q.key] = { group: quadGroup, surface: segMesh, wire: wireMesh };
    }
    shieldGroup.userData.quads = shieldQuads;
    shipGroup.shieldQuads = shieldQuads;
    shipGroup.hasShields = true;
    shipGroup.userData.hasShields = true;
  }

  // Baseline material configs for Edge Dampening Field amber-gold hull glow
  shipGroup.userData.hullGlowMaterials = [
    { mat: mainHullMat, baseColor: isNx01 ? 0xffffff : 0x000000, baseIntensity: isNx01 ? 1.0 : 0 },
    { mat: armorPlateMat, baseColor: 0x000000, baseIntensity: 0 },
    { mat: teamAccentMat, baseColor: teamColorHex, baseIntensity: 0.3 },
  ];
  if (isYamato) {
    shipGroup.userData.hullGlowMaterials.push({ mat: yamatoTurretHouseMat, baseColor: 0x1e293b, baseIntensity: 0.28 });
  } else if (isGalactica && galacticaTurretHouseMat) {
    shipGroup.userData.hullGlowMaterials.push({ mat: galacticaTurretHouseMat, baseColor: 0x1e293b, baseIntensity: 0.22 });
  } else if (isNx01 && nx01TurretHouseMat) {
    shipGroup.userData.hullGlowMaterials.push({ mat: nx01TurretHouseMat, baseColor: 0x1e293b, baseIntensity: 0.2 });
  }
  hullRollGroup.userData.hullGlowMaterials = shipGroup.userData.hullGlowMaterials;

  // Outer amber-gold translucent aura mesh attached directly to shipGroup
  // (kept outside hullRollGroup.children so own-ship POV hiding invariants are preserved)
  const auraGeo = new THREE.SphereGeometry(1, 20, 14);
  const auraMat = new THREE.MeshBasicMaterial({
    color: 0xfbbf24,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const dampeningAuraMesh = new THREE.Mesh(auraGeo, auraMat);
  dampeningAuraMesh.name = 'dampeningAuraMesh';
  // (Dreadnought: Yamato is 333 m long with a tall bridge tower, so the ellipsoid is taller.)
  if (isGalactica) dampeningAuraMesh.scale.set(L * 0.62, W * 0.65, H * 1.15);
  else if (isYamato) dampeningAuraMesh.scale.set(L * 0.66, W * 0.85, H * 1.3);
  else if (isNx01) dampeningAuraMesh.scale.set(L * 0.58, W * 0.52, H * 1.3);
  else if (isNebulon) dampeningAuraMesh.scale.set(L * 0.66, W * 0.85, H * 0.95);
  else dampeningAuraMesh.scale.set(L * 0.68, W * 0.78, H * 0.95);
  dampeningAuraMesh.visible = false;
  shipGroup.add(dampeningAuraMesh);
  shipGroup.dampeningAuraMesh = dampeningAuraMesh;
  hullRollGroup.dampeningAuraMesh = dampeningAuraMesh;

  // Attach eclipse shading to class-specific turret/railgun/flak standard materials
  for (const entry of shipGroup.userData.hullGlowMaterials) {
    if (entry?.mat && entry.mat.isMeshStandardMaterial) {
      attachEclipseUniform(entry.mat, eclipseUniform);
    }
  }
  const excludedShadowRoots = new Set([shieldGroup, drivePlumeGroup]);
  for (const pod of rcsPods.values()) {
    if (pod?.group) excludedShadowRoots.add(pod.group);
  }
  const markShipShadows = (node) => {
    if (!node || excludedShadowRoots.has(node)) return;
    if (node.name === 'teamLights' || node.name === 'nx01Glow'
        || node.name?.startsWith('navLight_') || node.name?.startsWith('strobe_')) {
      return;
    }
    if (node.isMesh) {
      const mat = node.material;
      if (mat?.isMeshStandardMaterial) {
        attachEclipseUniform(mat, eclipseUniform);
      }
      const isAdditiveOrBasic = mat && (mat.isMeshBasicMaterial || mat.blending === THREE.AdditiveBlending);
      if (!isAdditiveOrBasic) {
        node.castShadow = true;
        node.receiveShadow = true;
      }
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) markShipShadows(child);
    }
  };
  markShipShadows(hullRollGroup);

  // Pooled persistent hull impact scar decals (InstancedMesh on hullRollGroup)
  const scarGeo = new THREE.PlaneGeometry(1, 1);
  const scarBirths = new Float32Array(MAX_HULL_SCARS_PER_SHIP);
  const scarBirthAttr = new THREE.InstancedBufferAttribute(scarBirths, 1);
  scarGeo.setAttribute('aBirthTime', scarBirthAttr);
  const scarInst = new THREE.InstancedMesh(scarGeo, getHullScarMaterial(), MAX_HULL_SCARS_PER_SHIP);
  scarInst.name = 'hullScarsInstanced';
  scarInst.count = 0;
  scarInst.frustumCulled = false;
  scarInst.castShadow = false;
  scarInst.receiveShadow = false;
  hullRollGroup.add(scarInst);
  shipGroup.userData.hullScars = {
    mesh: scarInst,
    birthAttr: scarBirthAttr,
    cursor: 0,
    count: 0,
    dims: { L, W, H },
  };

  return shipGroup;
}

export class SpaceRenderer {
  /**
   * @param {HTMLCanvasElement} canvas
   */
  constructor(canvas) {
    this.canvas = canvas;
    this.width = canvas ? (canvas.width || 1280) : 1280;
    this.height = canvas ? (canvas.height || 720) : 720;
    // Quality hooks (adaptive quality): optional pixel-ratio cap, FX budget scale, backdrop & bloom switches.
    this.qualityPixelRatioCap = null;
    this.dpr = this._computeRenderPixelRatio();
    this.qualityTier = 'high';
    this.fxScale = 1;
    this.qualityFxScale = 1;
    this.qualityBackdropEnabled = true;
    this.qualityBloomEnabled = true;
    this._postFx = null;
    this._sunDir = new THREE.Vector3(1500, -2000, 3000).normalize();

    // Simulation & Animation Timers
    this.animTime = 0;
    this.lastFrameTime = performance.now();

    // Camera State
    this.cameraPos = { x: 0, y: 0 };
    this.zoom = 1.0;

    // 1. Full Three.js 3D Authoritative Scene Graph
    this.scene = new THREE.Scene();
    this.camera3d = new THREE.PerspectiveCamera(45, this.width / Math.max(1, this.height), 10, 60000);
    this.shipMeshes = new Map();
    this.asteroidMeshes = new Map();
    this._fractureCellsCache = new Map();
    this._fracturePreSliceQueue = [];
    this._fracturePreSliceQueuedKeys = new Set();
    this.wellMeshes = new Map();
    this.nebulaMeshes = new Map();
    this.nebulaBoltStrikes = 0;
    this.recentNebulaStrikes = [];
    this.debrisMeshes = new Map();
    this.projectileMeshes = new Map();
    this._photonTorpedoAssets = null;
    this._photonTorpedoClock = 0;
    this.derelictMesh = null;
    this.arenaMesh = null;
    this.leadReticleMesh = null;

    // 3D Explosions and Particle FX
    this.explosions3D = [];
    this.explodedShips = new Set();
    this.dustPuffs = [];
    this._dustSpawnKeys = new Set();
    this.explosionShake = 0;
    this.particles3D = [];
    this.bsgReplayCam = this.createBsgReplayState();
    this._lastSnapshotTick = null;
    this._wasReplayActive = false;
    this._lastReplayPass = 0;

    // Headless-safe Hyperspace VFX State
    this.warpFlashes = [];
    this._lastWarpEnterCount = new Map();
    this._lastWarpExitCount = new Map();
    this._shipHyperspaceStates = new Map();
    this._wasWarpJumping = false;
    this.warpStreaks3d = null;
    this._warpStreakDefs = [];

    // Wormhole transit VFX (POV tunnel overlay, entry/exit FX, vortex flare)
    this.initWormholeOverlay();

    // 3D Scene Lighting
    this.initLighting3D();

    // 3D Background Starfield Dome & PiP Camera
    this.initStarfield3D();
    this.initCosmicBackdrop3D();
    this.initWarpStreaks3D();
    this.initVelocityMotes3D();
    this.pipCamera = new THREE.PerspectiveCamera(44, 1, 4.0, 40000);

    // 2. Dual-Mode WebGL / 2D Canvas Fallback
    this.webglRenderer = null;
    this.ctx = null;

    const isCanvasElement = typeof HTMLCanvasElement !== 'undefined' && canvas instanceof HTMLCanvasElement;
    const hasWebGLContext = typeof WebGLRenderingContext !== 'undefined';

    if (isCanvasElement && hasWebGLContext) {
      try {
        this.webglRenderer = new THREE.WebGLRenderer({
          canvas,
          antialias: true,
          powerPreference: 'high-performance',
        });
        this.webglRenderer.toneMapping = THREE.ACESFilmicToneMapping;
        this.webglRenderer.toneMappingExposure = 1.2;
        this.webglRenderer.setPixelRatio(this.dpr);
        this.webglRenderer.setSize(this.width, this.height, false);
        // The baked sky cube, PMREM environment, and PostFx RTs live in GPU memory; rebuild after restore.
        if (typeof canvas.addEventListener === 'function') {
          canvas.addEventListener('webglcontextrestored', () => {
            this.cosmicBackdrop?.invalidateSkyBake?.();
            this.cosmicBackdrop?.invalidateEnvironmentBake?.();
            if (this.scene) this.scene.environment = null;
            this._postFx?.invalidate?.();
          });
        }
      } catch (e) {
        this.webglRenderer = null;
      }
    }

    if (!this.webglRenderer) {
      this.ctx = (canvas && typeof canvas.getContext === 'function')
        ? canvas.getContext('2d', { alpha: false })
        : null;
    }

    this.setShadowMapEnabled(this.qualityTier === 'high');

    // Parallax Stars & Dust Specks (for deep space background)
    this.initBackgroundStars();

    // Persistent Particles
    this.fxParticles = [];
  }

  /**
   * Initializes 3D scene lighting (ambient, key directional, and cyan rim light).
   */
  initLighting3D() {
    this.scene.environment = null;
    this.scene.environmentIntensity = 0.75;

    this.ambientLight = new THREE.AmbientLight(0x1a2333, 1.2);
    this.scene.add(this.ambientLight);

    this.dirLight = new THREE.DirectionalLight(0xffffff, 2.4);
    this.dirLight.position.set(1500, -2000, 3000);
    this.scene.add(this.dirLight);
    this.scene.add(this.dirLight.target);

    this.rimLight = new THREE.DirectionalLight(0x38bdf8, 1.4);
    this.rimLight.position.set(-2000, 1500, -1000);
    this.scene.add(this.rimLight);

    this._initExplosionLightPool();
  }

  /**
   * Pre-allocates 4 permanent explosion PointLights on this.scene (intensity 0) so
   * ship explosions never mutate the scene's light count or trigger mid-combat shader recompiles.
   */
  _initExplosionLightPool() {
    if (Array.isArray(this._explosionLightPool) && this._explosionLightPool.length > 0) return;
    this._explosionLightPool = [];
    for (let i = 0; i < 4; i++) {
      const light = new THREE.PointLight(0xfff1b8, 0, 3000);
      light.userData = light.userData || {};
      light.userData._inUse = false;
      light._inUse = false;
      this.scene?.add?.(light);
      this._explosionLightPool.push(light);
    }
  }

  /**
   * Acquires an unused pooled PointLight and positions it in world space.
   */
  _acquireExplosionLight(pos, scale = 1) {
    if (!Array.isArray(this._explosionLightPool) || this._explosionLightPool.length === 0) {
      this._initExplosionLightPool();
    }
    const slot = this._explosionLightPool.find((l) => !l.userData?._inUse && !l._inUse) || null;
    if (!slot) return null;
    if (slot.userData) slot.userData._inUse = true;
    slot._inUse = true;
    slot.intensity = 0;
    slot.distance = 3000 * scale;
    slot.color?.setHex?.(0xfff1b8);
    slot.position?.set?.(pos?.x || 0, -(pos?.y || 0), pos?.z || 0);
    return slot;
  }

  /**
   * Resets a pooled explosion PointLight back to dormant (intensity 0) without removing it from scene.
   */
  _releaseExplosionLight(light) {
    if (!light) return;
    light.intensity = 0;
    if (light.userData) light.userData._inUse = false;
    light._inUse = false;
  }

  /**
   * Clears and disposes active 3D particle and explosion effects from scene.
   */
  clearEffects3D() {
    if (this.fragmentMeshes) {
      for (const m of this.fragmentMeshes.values()) this._disposeFragmentMesh(m);
      this.fragmentMeshes.clear();
    }
    for (const exp of this.explosions3D) {
      this.disposeExplosion3D(exp);
    }
    this.explosions3D = [];
    if (Array.isArray(this._explosionLightPool)) {
      for (const light of this._explosionLightPool) {
        this._releaseExplosionLight(light);
      }
    }
    this.explosionShake = 0;
    if (this.waveMotionFx) this.waveMotionFx.clear();

    for (const p of this.particles3D) {
      this._disposeParticle(p);
    }
    this.particles3D = [];
    if (this._sparkInstancedMesh) {
      this._sparkInstancedMesh.count = 0;
    }
    if (this._rockBitInstancedMesh) {
      this._rockBitInstancedMesh.count = 0;
    }
    if (this._debrisGirderInstanced) {
      this._debrisGirderInstanced.count = 0;
    }
    if (this._debrisArmorInstanced) {
      this._debrisArmorInstanced.count = 0;
    }
    if (this._debrisStrutInstanced) {
      this._debrisStrutInstanced.count = 0;
    }
    if (this.debrisMeshes) {
      this.debrisMeshes.clear();
    }

    if (Array.isArray(this.warpFlashes)) {
      for (const flash of this.warpFlashes) {
        if (flash?.mesh && this.scene) {
          this.scene.remove(flash.mesh);
          flash.mesh.geometry?.dispose();
          flash.mesh.material?.dispose();
        }
      }
      this.warpFlashes = [];
    }

    if (Array.isArray(this.wormholeFx)) {
      for (const fx of this.wormholeFx) this.disposeWormholeFx(fx);
      this.wormholeFx = [];
    }
    if (Array.isArray(this._wormholeExitGlows)) this._wormholeExitGlows = [];
    // Pooled debris flashes are hidden and kept for reuse (never disposed here).
    if (Array.isArray(this.debrisWormholeFlashes)) {
      for (const slot of this.debrisWormholeFlashes) {
        slot.active = false;
        slot.group.visible = false;
        slot.mesh.visible = false;
        slot.mesh.material.uniforms.uI.value = 0;
      }
    }
    if (this._debrisWormholeFlashKeys) this._debrisWormholeFlashKeys.clear();
    this._debrisWormholeTransitFx = [];
    // Pooled dreadnought muzzle flashes are hidden and kept for reuse (never disposed here).
    if (Array.isArray(this.muzzleFlashes)) {
      for (const slot of this.muzzleFlashes) {
        slot.active = false;
        slot.mesh.visible = false;
        slot.mesh.material.uniforms.uI.value = 0;
      }
    }
    if (this.wormholeOverlayState) {
      Object.assign(this.wormholeOverlayState, { phase: 'off', t: 0, exitT: 0, opacity: 0, flash: 0, entry: 0, exitLight: 0, progress: 0, roll: 0 });
      if (this.wormholeOverlay) {
        const u = this.wormholeOverlay.uniforms;
        u.uOpacity.value = 0; u.uFlash.value = 0; u.uProgress.value = 0; u.uEntry.value = 0; u.uExitLight.value = 0;
      }
    }

    if (this.warpStreaks3d) {
      this.warpStreaks3d.visible = false;
    }
    if (this.velocityMotes3d) {
      this.velocityMotes3d.visible = false;
    }
    if (this.shipMeshes) {
      for (const mesh of this.shipMeshes.values()) {
        this._resetShipVfx3D(mesh);
      }
    }
    if (this.starfield3d) {
      this.starfield3d.visible = true;
    }
    if (this.cosmicBackdrop) {
      this.cosmicBackdrop.setVisible(true);
    }

    if (this._kmTransportGroup3D) this._kmTransportGroup3D.visible = false;
    if (this._outpostGroup3D) this._outpostGroup3D.visible = false;
    if (this._crisisBeacon3D) this._crisisBeacon3D.visible = false;
    this.explodedShips.clear();

    if (this.dustPuffs) {
      for (const p of this.dustPuffs) this._removeDustPuff(p);
      this.dustPuffs = [];
    }
    if (this._dustSpawnKeys) this._dustSpawnKeys.clear();

    if (this.nebulaPulses) {
      for (const p of this.nebulaPulses) this._disposeNebulaPulse(p);
      this.nebulaPulses = [];
    }
    if (this._nebulaSurgeSeen) this._nebulaSurgeSeen.clear();
    if (this.nebulaMeshes) {
      for (const g of this.nebulaMeshes.values()) this._disposeNebulaGroup(g);
      this.nebulaMeshes.clear();
    }
    this.recentNebulaStrikes = [];
    if (this._nebula2dPulse) this._nebula2dPulse.clear();
    this._sparkEventSeen = new WeakSet();
    this._muzzleEventSeen = new WeakSet();
    if (this._shipHyperspaceStates) this._shipHyperspaceStates.clear();
    if (this._shipWormholeStates) this._shipWormholeStates.clear();
    this._sectorClock = undefined;
  }

  /**
   * Spawns a one-shot asteroid breakup dust cloud (sprites only; cached textures are shared and never disposed).
   * Deduplicated by key, so re-processing the same snapshot events spawns once.
   * @param {string} key dedupe key, e.g. `asteroid_destroyed:<id>`
   * @param {{x:number,y:number,z:number}} posPhysics physics-frame centre
   * @param {number} radius parent radius (m)
   * @param {1|2} stage 1 = asteroid (24 puffs incl. 6 dense core puffs + flash core), 2 = fragment (6 puffs)
   * @returns {boolean} true when a new cloud was spawned
   */
  spawnDustCloud3D(key, posPhysics = {}, radius = 100, stage = 1) {
    if (!this.dustPuffs) this.dustPuffs = [];
    if (!this._dustSpawnKeys) this._dustSpawnKeys = new Set();
    if (this._dustSpawnKeys.has(key)) return false;
    this._dustSpawnKeys.add(key);

    const spec = DUST_STAGE_SPECS[stage === 2 ? 2 : 1];
    const r = Number.isFinite(radius) && radius > 0 ? radius : 100;
    const cx = posPhysics?.x ?? 0;
    const cy = -(posPhysics?.y ?? 0);
    const cz = posPhysics?.z ?? 0;
    const rng = createPrng(hashStr(String(key)));
    const lerp = (range, t) => range[0] + (range[1] - range[0]) * t;
    const puffCount = this._fxCount(spec.count, Math.max(2, spec.core));

    for (let i = 0; i < puffCount; i++) {
      const isCore = i < spec.core;
      const theta = rng() * Math.PI * 2;
      const cosPhi = 2 * rng() - 1;
      const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
      const dir = new THREE.Vector3(sinPhi * Math.cos(theta), sinPhi * Math.sin(theta), cosPhi);
      const offset = dir.clone().multiplyScalar(lerp(isCore ? spec.coreOffset : spec.shellOffset, rng()) * r);
      const speed = lerp(isCore ? spec.coreSpeed : spec.shellSpeed, rng());
      const baseScale = r * lerp(isCore ? spec.coreScale : spec.shellScale, rng());

      const material = new THREE.SpriteMaterial({
        map: getDustPuffSpriteBitmap(i % 3).map,
        transparent: true,
        depthWrite: false,
        blending: THREE.NormalBlending,
        color: DUST_PUFF_COLOR,
        opacity: DUST_PUFF_OPACITY,
      });
      material.rotation = rng() * Math.PI * 2;
      const sprite = new THREE.Sprite(material);
      sprite.position.set(cx + offset.x, cy + offset.y, cz + offset.z);
      sprite.scale.set(baseScale, baseScale, 1);
      this.scene.add(sprite);
      this.dustPuffs.push({
        kind: 'puff',
        sprite,
        material,
        life: 0,
        maxLife: spec.life,
        hold: spec.hold,
        fadePow: spec.fadePow,
        grow: spec.grow,
        baseScale,
        vel: dir.multiplyScalar(speed),
      });
    }

    if (spec.flashSec > 0) {
      const flashMat = new THREE.SpriteMaterial({
        map: getDustPuffSpriteBitmap(1).map,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        color: DUST_FLASH_COLOR,
        opacity: 1,
      });
      const flash = new THREE.Sprite(flashMat);
      const fScale = 0.9 * r * 2;
      flash.position.set(cx, cy, cz);
      flash.scale.set(fScale, fScale, 1);
      this.scene.add(flash);
      this.dustPuffs.push({
        kind: 'flash',
        sprite: flash,
        material: flashMat,
        life: 0,
        maxLife: spec.flashSec,
        hold: 0,
        baseScale: fScale,
        vel: new THREE.Vector3(),
      });
    }

    while (this.dustPuffs.length > this._fxCount(DUST_PUFF_CAP, 50)) {
      this._removeDustPuff(this.dustPuffs.shift());
    }
    return true;
  }

  /**
   * Removes one dust puff from the scene and disposes its (per-puff) material only.
   * @param {object} p
   */
  _removeDustPuff(p) {
    if (!p) return;
    if (p.sprite) this.scene?.remove(p.sprite);
    p.material?.dispose?.();
  }

  /**
   * Advances dust clouds on the real-time clock: hold, ease-out fade, grow to 1.8x, drift outward.
   * @param {number} dt real seconds
   */
  updateDustClouds3D(dt = 0) {
    if (!this.dustPuffs || this.dustPuffs.length === 0) return;
    const live = [];
    for (const p of this.dustPuffs) {
      p.life += dt;
      if (p.life >= p.maxLife) {
        this._removeDustPuff(p);
        continue;
      }
      if (p.kind === 'flash') {
        p.material.opacity = Math.max(0, 1 - p.life / p.maxLife);
      } else {
        p.sprite.position.addScaledVector(p.vel, dt);
        let op = DUST_PUFF_OPACITY;
        if (p.life > p.hold) {
          const e = Math.min(1, (p.life - p.hold) / (p.maxLife - p.hold));
          op = DUST_PUFF_OPACITY * Math.pow(1 - e, p.fadePow ?? 3);
        }
        p.material.opacity = Math.max(0, op);
        const s = p.baseScale * (1 + (p.grow ?? 0.8) * Math.min(1, p.life / p.maxLife));
        p.sprite.scale.set(s, s, 1);
      }
      live.push(p);
    }
    this.dustPuffs = live;
  }

  /**
   * Initializes 3D background starfield dome with THREE.Points.
   * Provides rich spatial motion cues for 1st-person POV cameras (helm_pov / weapons_pov).
   */
  initStarfield3D() {
    const starCount = 1200;
    const positions = new Float32Array(starCount * 3);
    const colors = new Float32Array(starCount * 3);

    for (let i = 0; i < starCount; i++) {
      const radius = 9500 + Math.random() * 2500;
      const theta = Math.random() * Math.PI * 2;
      const phi = (Math.random() - 0.5) * Math.PI;

      positions[i * 3] = radius * Math.cos(phi) * Math.cos(theta);
      positions[i * 3 + 1] = radius * Math.cos(phi) * Math.sin(theta);
      positions[i * 3 + 2] = (Math.random() - 0.5) * 6000;

      const isCyan = Math.random() > 0.85;
      const isAmber = !isCyan && Math.random() > 0.75;
      if (isCyan) {
        colors[i * 3] = 0.49; colors[i * 3 + 1] = 0.83; colors[i * 3 + 2] = 0.99;
      } else if (isAmber) {
        colors[i * 3] = 0.98; colors[i * 3 + 1] = 0.75; colors[i * 3 + 2] = 0.45;
      } else {
        colors[i * 3] = 0.9; colors[i * 3 + 1] = 0.93; colors[i * 3 + 2] = 1.0;
      }
    }

    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    starGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const starMat = new THREE.PointsMaterial({
      size: 2,
      vertexColors: true,
      sizeAttenuation: false,
      transparent: true,
      opacity: 0.85,
    });
    this.starfield3d = new THREE.Points(starGeo, starMat);
    this.scene.add(this.starfield3d);
  }

  /**
   * Initializes the isolated infinite-distance cosmic backdrop (black hole tearing a planet apart).
   */
  initCosmicBackdrop3D() {
    this.cosmicBackdrop = new CosmicBackdrop({ pixelRatio: this.dpr });
    this.cosmicBackdrop.setMegaTimeScale(getMegaTimeScaleUrlOverride());
  }

  /**
   * Synchronizes the scene's PMREM environment map with the cosmic backdrop state.
   * @param {object} [r=this.webglRenderer]
   */
  syncEnvironmentLight3D(r = this.webglRenderer) {
    if (!this.scene) return;
    if (this.qualityBackdropEnabled === false) {
      this.scene.environment = null;
      return;
    }
    if (this.cosmicBackdrop) {
      if (!this.cosmicBackdrop.isEnvBaked && r) {
        this.cosmicBackdrop.ensureEnvironmentBaked(r);
      }
      this.scene.environment = this.cosmicBackdrop.envTexture;
    }
  }

  /**
   * Two-pass skybox + depth-cleared world render preserving renderer.scene isolation.
   * @param {THREE.Camera} cam
   */
  renderSceneWithBackdrop3D(cam) {
    const r = this.webglRenderer;
    if (!r || !cam) return;
    const backdrop = this.cosmicBackdrop;
    if (backdrop && this.qualityBackdropEnabled !== false) {
      this.syncEnvironmentLight3D(r);
    }
    const canTwoPass = typeof r.clear === 'function' && typeof r.clearDepth === 'function';
    if (!backdrop || !backdrop.visible || !canTwoPass || this.qualityBackdropEnabled === false) {
      r.render(this.scene, cam);
      return;
    }
    backdrop.syncCamera(cam);
    const prevAutoClear = r.autoClear;
    const prevStarfieldVis = this.starfield3d ? this.starfield3d.visible : false;
    r.autoClear = false;
    try {
      r.clear(true, true, true);
      // One-time bake of the procedural sky into a cube map (idempotent, no-op on fakes).
      if (typeof backdrop.ensureSkyBaked === 'function') backdrop.ensureSkyBaked(r);
      r.render(backdrop.scene, backdrop.camera);
      r.clearDepth();
      if (this.starfield3d) this.starfield3d.visible = false;
      r.render(this.scene, cam);
    } finally {
      r.autoClear = prevAutoClear;
      if (this.starfield3d) this.starfield3d.visible = prevStarfieldVis;
    }
  }

  /**
   * Renders the main 3D viewport through the HDR PostFx bloom pipeline when supported and enabled,
   * otherwise falling back directly to the default framebuffer.
   * @param {THREE.Camera} cam
   * @param {boolean} [isReplay=false]
   */
  _renderMainViewport3D(cam, isReplay = false) {
    const r = this.webglRenderer;
    if (!r) return;
    const useBloom = this.qualityBloomEnabled !== false && PostFx.isSupported(r);
    if (useBloom) {
      try {
        if (!this._postFx) this._postFx = new PostFx();
        const ok = this._postFx.render({
          renderer: r,
          exposure: r.toneMappingExposure ?? 1.2,
          strength: isReplay ? 0.50 : 0.42,
          renderSceneFn: () => {
            this.cosmicBackdrop?.setLinearOutput?.(true, r.toneMappingExposure ?? 1.2);
            try {
              this.renderSceneWithBackdrop3D(cam);
            } finally {
              this.cosmicBackdrop?.setLinearOutput?.(false);
            }
          },
        });
        if (ok !== false) return;
      } catch {
        this.cosmicBackdrop?.setLinearOutput?.(false);
      }
    }
    this.renderSceneWithBackdrop3D(cam);
  }

  /**
   * Initializes 3D Star Trek style warp star-streaks tunnel using THREE.LineSegments.
   * 240 radial streaks = 480 vertices around active camera.
   */
  initWarpStreaks3D() {
    if (!this.scene || typeof THREE === 'undefined') return;

    const streakCount = 240;
    const vertexCount = streakCount * 2;
    const positions = new Float32Array(vertexCount * 3);
    const colors = new Float32Array(vertexCount * 3);
    this._warpStreakDefs = [];

    for (let i = 0; i < streakCount; i++) {
      const theta = (i / streakCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.15;
      const radius = 25 + Math.random() * 260;
      const rx = Math.cos(theta) * radius;
      const ry = Math.sin(theta) * radius;
      const zDist = -2000 + Math.random() * 4000;
      const speed = 3800 + Math.random() * 4000;

      this._warpStreakDefs.push({ rx, ry, zDist, speed });

      // Head vertex color: pure white or bright cyan
      const headColor = Math.random() > 0.4 ? [0.95, 0.98, 1.0] : [0.49, 0.83, 0.99];
      // Tail vertex color: cyan to indigo
      const tailColor = Math.random() > 0.5 ? [0.22, 0.74, 0.97] : [0.39, 0.35, 0.95];

      const cIdx = i * 6;
      colors[cIdx] = headColor[0];
      colors[cIdx + 1] = headColor[1];
      colors[cIdx + 2] = headColor[2];

      colors[cIdx + 3] = tailColor[0];
      colors[cIdx + 4] = tailColor[1];
      colors[cIdx + 5] = tailColor[2];
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const mat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.warpStreaks3d = new THREE.LineSegments(geo, mat);
    this.warpStreaks3d.visible = false;
    this.scene.add(this.warpStreaks3d);
  }

  /**
   * Spawns a Cherenkov warp flash burst at the given position.
   * Headless-safe pure array push with optional 3D mesh.
   *
   * @param {object} pos
   * @param {number} [color=0x7dd3fc]
   * @returns {object|null}
   */
  spawnWarpFlash(pos, color = 0x7dd3fc) {
    if (!pos) return null;
    const flash = {
      x: pos.x || 0,
      y: pos.y || 0,
      z: pos.z || 0,
      age: 0,
      maxAge: 0.65,
      color,
      mesh: null,
    };

    if (this.scene && typeof THREE !== 'undefined') {
      try {
        const geo = new THREE.SphereGeometry(24, 8, 8);
        const mat = new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.95,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        flash.mesh = new THREE.Mesh(geo, mat);
        flash.mesh.position.set(flash.x, -flash.y, flash.z);
        this.scene.add(flash.mesh);
      } catch (e) {
        flash.mesh = null;
      }
    }

    this.warpFlashes.push(flash);
    if (this.warpFlashes.length > 40) {
      const oldest = this.warpFlashes.shift();
      if (oldest?.mesh && this.scene) {
        this.scene.remove(oldest.mesh);
        oldest.mesh.geometry?.dispose();
        oldest.mesh.material?.dispose();
      }
    }
    return flash;
  }

  /**
   * Updates and prunes active warp flashes in 3D.
   *
   * @param {number} [dt=0.016]
   */
  syncWarpFlashes3D(dt = 0.016) {
    if (!Array.isArray(this.warpFlashes)) return;
    for (let i = this.warpFlashes.length - 1; i >= 0; i--) {
      const flash = this.warpFlashes[i];
      flash.age += dt;
      const progress = flash.age / flash.maxAge;
      if (progress >= 1.0) {
        if (flash.mesh && this.scene) {
          this.scene.remove(flash.mesh);
          flash.mesh.geometry?.dispose();
          flash.mesh.material?.dispose();
        }
        this.warpFlashes.splice(i, 1);
      } else {
        if (flash.mesh) {
          const scale = 1.0 + progress * 7.0;
          flash.mesh.scale.set(scale, scale, scale);
          if (flash.mesh.material) {
            flash.mesh.material.opacity = Math.max(0, 0.95 * (1.0 - progress));
          }
        }
      }
    }
  }

  // ==========================================================================
  // WORMHOLE TRANSIT VISUALS (POV tunnel overlay, spaghettification, entry/exit FX, vortex flare)
  // ==========================================================================

  /**
   * Converts a physics {x,y,z} point into a Three.js Vector3 (x, -y, z).
   */
  _whV(p) {
    return new THREE.Vector3(p?.x || 0, -(p?.y || 0), p?.z || 0);
  }

  /**
   * Builds the full-screen "time vortex" overlay (separate scene + ortho camera, one reusable ShaderMaterial).
   * Headless-safe: constructs THREE objects only (no compile, no DOM).
   */
  initWormholeOverlay() {
    this.wormholeOverlayState = {
      phase: 'off',
      t: 0,
      exitT: 0,
      opacity: 0,
      flash: 0,
      entry: 0,
      exitLight: 0,
      progress: 0,
      roll: 0,
    };
    this.wormholeFx = [];
    this._shipWormholeStates = new Map();
    this._shipWormholeLast = new Map();
    this._wormholeExitGlows = [];
    this._wormholeFovActive = false;

    const uniforms = {
      uTime: { value: 0 },
      uProgress: { value: 0 },
      uOpacity: { value: 0 },
      uFlash: { value: 0 },
      uEntry: { value: 0 },
      uExitLight: { value: 0 },
      uCenter: { value: new THREE.Vector2(0, 0) },
      uAspect: { value: this.width / Math.max(1, this.height) },
    };
    const material = new THREE.ShaderMaterial({
      uniforms,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: `
        precision highp float;
        uniform float uTime;
        uniform float uProgress;
        uniform float uOpacity;
        uniform float uFlash;
        uniform float uEntry;
        uniform float uExitLight;
        uniform vec2 uCenter;
        uniform float uAspect;
        varying vec2 vUv;

        float hash3(vec3 p) {
          p = fract(p * 0.3183099 + 0.1);
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }
        float hash1(float n) { return fract(sin(n * 127.1) * 43758.5453); }
        float vnoise(vec3 x) {
          vec3 i = floor(x);
          vec3 f = fract(x);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(mix(hash3(i), hash3(i + vec3(1.0, 0.0, 0.0)), f.x),
                mix(hash3(i + vec3(0.0, 1.0, 0.0)), hash3(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
            mix(mix(hash3(i + vec3(0.0, 0.0, 1.0)), hash3(i + vec3(1.0, 0.0, 1.0)), f.x),
                mix(hash3(i + vec3(0.0, 1.0, 1.0)), hash3(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
            f.z);
        }
        float fbm4(vec3 p) {
          float a = 0.5;
          float s = 0.0;
          for (int i = 0; i < 4; i++) {
            s += a * vnoise(p);
            p = p * 2.03 + vec3(7.1, 3.7, 1.3);
            a *= 0.5;
          }
          return s;
        }
        float fbm3(vec3 p) {
          float a = 0.5;
          float s = 0.0;
          for (int i = 0; i < 3; i++) {
            s += a * vnoise(p);
            p = p * 2.11 + vec3(3.3, 9.1, 5.7);
            a *= 0.5;
          }
          return s;
        }
        // Bright anamorphic streak + radial rays around the origin (used by the entrance and exit bursts).
        float lightRays(vec2 p, float r, float a) {
          float spokes = pow(0.5 + 0.5 * cos(a * 11.0 + 0.7), 14.0) * 0.6
                       + pow(0.5 + 0.5 * cos(a * 5.0 - 0.4), 20.0) * 0.5;
          float rays = spokes * exp(-r * 1.6);
          float streak = exp(-abs(p.y) * 22.0) * exp(-abs(p.x) * 0.9);
          float core = exp(-r * 3.2);
          return core * 1.4 + rays * 1.1 + streak * 1.3;
        }
        void main() {
          vec2 p = vUv * 2.0 - 1.0;
          p.x *= uAspect;
          float t = uTime;
          vec2 pc = p - uCenter;
          float r = length(pc);
          float a = atan(pc.y, pc.x);
          float rs = r + 0.035;

          // Forward rush: depth coordinate scrolls toward the viewer.
          float depth = 0.42 / rs + t * 2.1;
          // Spiral twist that tightens toward the vanishing point, plus a slow counter-sway.
          float tw = a + 2.6 / (r + 0.22) + t * 0.34 + 0.35 * sin(t * 0.6);

          // Layer 1 (near wall): domain-warped billows.
          vec3 q1 = vec3(cos(tw) * 2.6, sin(tw) * 2.6, depth * 1.25);
          float w = fbm3(q1 * 0.7 + vec3(0.0, 0.0, t * 0.35));
          float n1 = fbm4(q1 + vec3(w * 2.2, (1.0 - w) * 1.7, w * 1.3));
          // Layer 2 (far wall): slower, counter-twisting, larger scale.
          float tw2 = -a * 1.0 + 1.9 / (r + 0.3) - t * 0.22;
          vec3 q2 = vec3(cos(tw2) * 3.2, sin(tw2) * 3.2, depth * 0.7 + 13.0);
          float n2 = fbm3(q2 + vec3(w * 1.2));

          // High contrast cloud: dark voids between bright billows.
          float c1 = smoothstep(0.34, 0.74, n1);
          float c2 = smoothstep(0.38, 0.78, n2);
          float ridge = pow(1.0 - abs(2.0 * n1 - 1.0), 14.0);
          float fil = pow(1.0 - abs(2.0 * w - 1.0), 16.0);
          float ridge2 = pow(1.0 - abs(2.0 * n2 - 1.0), 14.0);

          vec3 voidCol = vec3(0.004, 0.008, 0.045);
          vec3 indigo = vec3(0.07, 0.07, 0.40);
          vec3 blue = vec3(0.06, 0.28, 0.85);
          vec3 cyan = vec3(0.30, 0.90, 1.00);
          vec3 amber = vec3(1.00, 0.46, 0.06);
          vec3 gold = vec3(1.00, 0.84, 0.38);
          vec3 violet = vec3(0.50, 0.20, 0.95);

          vec3 cloud = mix(indigo, blue, smoothstep(0.30, 0.65, n1));
          cloud = mix(cloud, cyan, smoothstep(0.55, 0.85, n1));
          vec3 far = mix(indigo, violet, smoothstep(0.45, 0.85, n2) * (0.4 + 0.6 * w));
          vec3 col = voidCol;
          col = mix(col, far * 0.8, c2 * 0.8);
          col = mix(col, cloud * 1.15, c1);
          col += amber * (ridge * 1.5 + fil * 1.2) * (0.25 + 0.75 * c1);
          col += gold * pow(ridge, 2.0) * 0.9 * c1 + gold * ridge2 * 0.35;
          col = pow(col, vec3(1.18));

          // Lightning: sparse blue-white forks that flash briefly along the walls.
          float cell = floor(depth * 0.35) + floor(a * 0.9 + 3.0) * 17.0;
          float slot = floor(t * 7.0);
          float on = step(0.955, hash1(cell * 3.17 + slot * 1.13));
          vec3 lq = vec3(cos(a) * 14.0, sin(a) * 14.0, depth * 2.6);
          float bolt = 1.0 - abs(2.0 * vnoise(lq * 1.6 + vec3(0.0, 0.0, slot)) - 1.0);
          float fork = pow(bolt, 90.0) * 2.2 + pow(bolt, 14.0) * 0.12;
          col += vec3(0.78, 0.92, 1.0) * fork * on * smoothstep(0.12, 0.4, r) * (1.0 - smoothstep(0.9, 1.5, r));

          // Occasional bright pulse rings racing past.
          float ph = fract(t * 0.42);
          float rr1 = 0.04 + 1.5 * ph * ph;
          float ph2 = fract(t * 0.42 + 0.5);
          float rr2 = 0.04 + 1.5 * ph2 * ph2;
          float pulse = exp(-pow((r - rr1) * 11.0, 2.0)) * (1.0 - ph)
                      + exp(-pow((r - rr2) * 11.0, 2.0)) * (1.0 - ph2) * 0.7;
          col += vec3(0.45, 0.80, 1.0) * pulse * (0.15 + 0.85 * c1) * 0.8;

          // Distance glow at the vanishing point (deep blue bleeding through, never a black hole).
          float fog = smoothstep(0.0, 0.5, r);
          vec3 deepGlow = vec3(0.10, 0.22, 0.65) * (0.8 + 0.5 * w) + amber * 0.12 * exp(-r * 9.0);
          col = mix(deepGlow * 0.8, col, fog);

          // Subtle chromatic aberration toward the screen edge.
          float lum = dot(col, vec3(0.299, 0.587, 0.114));
          col += vec3(0.07, -0.015, 0.09) * lum * smoothstep(0.3, 1.5, r);
          col *= 1.0 - 0.4 * smoothstep(0.8, 1.7, length(p));

          // Exit: a brilliant light at the tunnel end grows to fill the screen.
          float e = clamp(uExitLight, 0.0, 1.0);
          float eg = e * e * exp(-r * (7.0 - 5.2 * e)) * 3.2;
          col += vec3(0.80, 0.90, 1.0) * eg + vec3(1.0, 0.78, 0.45) * eg * 0.25 * exp(-r * 4.0);
          col += vec3(0.85, 0.93, 1.0) * lightRays(pc, r, a) * e * e * 0.6;
          col = mix(col, vec3(0.92, 0.96, 1.0), smoothstep(0.82, 1.0, e) * 0.9);

          // Entrance burst: blooms to near-white with radial rays and an anamorphic streak.
          float en = clamp(uEntry, 0.0, 1.0);
          col = mix(col, vec3(0.90, 0.95, 1.0), smoothstep(0.35, 1.0, en) * 0.94);
          col += vec3(0.70, 0.84, 1.0) * lightRays(p, length(p), atan(p.y, p.x)) * en;

          // Exit burst: peak white fading out with lingering lens rays and bloom.
          float fl = clamp(uFlash, 0.0, 1.0);
          col = mix(col, vec3(0.93, 0.96, 1.0), smoothstep(0.15, 0.8, fl) * 0.95);
          col += vec3(0.75, 0.88, 1.0) * lightRays(p, length(p), atan(p.y, p.x)) * fl * 0.8;

          float alpha = clamp(max(max(uOpacity, uEntry), uFlash), 0.0, 1.0);
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    const geometry = new THREE.PlaneGeometry(2, 2);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 999;
    const scene = new THREE.Scene();
    scene.add(mesh);
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.wormholeOverlay = { scene, camera, mesh, material, uniforms };
  }

  /**
   * Advances the POV time-vortex envelope + FOV punch (client-side state machine; headless safe).
   * Transit (duration D, default 4.5 s): entrance burst peaks by ~0.2 s, holds, dissolves into the vortex by
   * ~0.8 s; vortex fully visible mid-transit; in the last 1.2 s a light at the tunnel end grows to fill the
   * screen. After transit -> idle: a peak-white burst fades over ~0.9 s to reveal space.
   */
  updateWormholeOverlay(myShip, cameraMode, dt = 0.016) {
    const st = this.wormholeOverlayState;
    if (!st) return;
    const EXIT_FADE_SEC = 0.9;
    const clamp01 = (v) => Math.max(0, Math.min(1, v));
    const smooth01 = (v) => { const c = clamp01(v); return c * c * (3 - 2 * c); };
    const isPov = cameraMode === 'helm_pov' || cameraMode === 'weapons_pov';
    const wh = myShip?.wormhole;
    const transit = Boolean(isPov && wh && wh.state === 'transit');

    if (!isPov) {
      st.phase = 'off';
    } else if (transit) {
      const duration = Number(wh.duration) > 0 ? Number(wh.duration) : 4.5;
      st.t = Math.max(0, Number.isFinite(wh.timer) ? wh.timer : st.t + dt);
      st.phase = 'transit';
      st.progress = clamp01(Number.isFinite(wh.progress) ? wh.progress : st.t / duration);
      st.opacity = smooth01(st.t / 0.5);
      // Entrance burst: fast bloom, short hold, slow dissolve into the vortex.
      st.entry = st.t < 0.2 ? smooth01(st.t / 0.2) : (st.t < 0.35 ? 1 : 1 - smooth01((st.t - 0.35) / 0.45));
      st.exitLight = smooth01((st.t - (duration - 1.2)) / 1.2);
      st.flash = 0;
      st.exitT = 0;
      // Gentle continuous camera roll throughout the trip.
      st.roll = smooth01(st.t / 0.6) * (0.38 * Math.sin(st.t * 0.95) + 0.12 * Math.sin(st.t * 2.4 + 1.0));
    } else if (st.phase === 'transit') {
      st.phase = 'exit';
      st.exitT = 0;
      st.progress = 1;
      st.entry = 0;
      st.exitLight = 1;
    }

    if (st.phase === 'exit') {
      st.exitT += dt;
      const f = clamp01(st.exitT / EXIT_FADE_SEC);
      st.flash = 1 - smooth01(f);
      st.exitLight = 1 - smooth01(st.exitT / 0.3);
      st.opacity = 1 - smooth01(st.exitT / 0.35);
      st.roll *= Math.exp(-dt * 5.0);
      if (st.exitT >= EXIT_FADE_SEC) st.phase = 'off';
    }
    if (st.phase === 'off') {
      st.opacity = 0;
      st.flash = 0;
      st.entry = 0;
      st.exitLight = 0;
      st.roll = 0;
      st.progress = 0;
      st.t = 0;
      st.exitT = 0;
    }

    const u = this.wormholeOverlay?.uniforms;
    if (u) {
      u.uTime.value = this.animTime || 0;
      u.uProgress.value = st.progress;
      u.uOpacity.value = st.opacity;
      u.uFlash.value = st.flash;
      u.uEntry.value = st.entry;
      u.uExitLight.value = st.exitLight;
      // The vanishing point drifts on a slow Lissajous path so the tunnel appears to bend.
      const ct = st.phase === 'transit' ? st.t : 0;
      const sway = st.phase === 'transit' ? smooth01(ct / 0.8) : 0;
      u.uCenter.value.set(
        sway * (0.2 * Math.sin(ct * 0.7) + 0.06 * Math.sin(ct * 1.9 + 0.5)),
        sway * (0.14 * Math.sin(ct * 0.9 + 1.2) + 0.05 * Math.sin(ct * 2.3))
      );
      u.uAspect.value = this.width / Math.max(1, this.height);
    }

    // FOV punch (only overrides while the effect is active; POV cameras re-set fov every frame).
    if (st.phase !== 'off' && this.camera3d) {
      const e = st.phase === 'transit'
        ? smooth01(st.t / 0.4) * (0.94 + 0.06 * Math.sin(st.t * 2.0))
        : Math.pow(1 - smooth01(st.exitT / EXIT_FADE_SEC), 2);
      const base = this.camera3d.fov;
      this.camera3d.fov = base + (100 - base) * e;
      this.camera3d.updateProjectionMatrix();
      if (Math.abs(st.roll) > 0.001) {
        this.camera3d.rotateZ(st.roll);
        this.camera3d.updateMatrixWorld();
      }
      this._wormholeFovActive = true;
    } else if (this._wormholeFovActive) {
      this._wormholeFovActive = false;
      if (this.camera3d && !isPov && cameraMode !== 'bsg_replay') {
        this.camera3d.fov = 45;
        this.camera3d.updateProjectionMatrix();
      }
    }
  }

  /**
   * Renders the tunnel overlay on top of the main WebGL pass (no-op headless / when invisible).
   */
  renderWormholeOverlay() {
    const st = this.wormholeOverlayState;
    if (!this.webglRenderer || !this.wormholeOverlay || !st) return;
    if (st.opacity <= 0.002 && st.flash <= 0.002 && st.entry <= 0.002) return;
    const r = this.webglRenderer;
    const prevAuto = r.autoClear;
    r.autoClear = false;
    try {
      if (typeof r.clearDepth === 'function') r.clearDepth();
      r.render(this.wormholeOverlay.scene, this.wormholeOverlay.camera);
    } finally {
      r.autoClear = prevAuto;
    }
  }

  /**
   * Camera-facing additive glare sprite (radial glow + cross rays + anamorphic streak). Intensity via uI.
   */
  _makeWormholeGlare(tint = 0xcfe3ff) {
    const mat = new THREE.ShaderMaterial({
      uniforms: { uI: { value: 0 }, uTint: { value: new THREE.Color(tint) } },
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `
        precision highp float;
        uniform float uI;
        uniform vec3 uTint;
        varying vec2 vUv;
        void main() {
          vec2 p = vUv * 2.0 - 1.0;
          float r = length(p);
          float edge = 1.0 - smoothstep(0.75, 1.0, r);
          float glow = exp(-r * 5.5) * 1.5 + exp(-r * 14.0) * 2.0;
          float cross = (exp(-abs(p.x) * 55.0) + exp(-abs(p.y) * 55.0)) * exp(-r * 2.6);
          vec2 d = vec2(p.x + p.y, p.x - p.y) * 0.7071;
          float diag = (exp(-abs(d.x) * 70.0) + exp(-abs(d.y) * 70.0)) * exp(-r * 4.0) * 0.45;
          float streak = exp(-abs(p.y) * 40.0) * exp(-abs(p.x) * 1.4) * 0.9;
          float v = (glow + cross * 0.9 + diag + streak) * edge * uI;
          vec3 col = mix(uTint, vec3(1.0), clamp(v * 0.35, 0.0, 1.0));
          gl_FragColor = vec4(col * v, clamp(v, 0.0, 1.0));
        }
      `,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 998;
    mesh.visible = false;
    return mesh;
  }

  /**
   * Lazily creates the fixed pool of debris wormhole FX slots (DEBRIS_WORMHOLE_FLASH_POOL). Each slot is a
   * miniature of the ship wormhole effect: glare, infall swirl (entry), ring, and streaks (exit), all in one
   * group added to the scene once. Nothing is created per event or per frame; nothing is ever disposed.
   *
   * @returns {Array<object>|null} Pool slots, or null when there is no scene.
   */
  _ensureDebrisWormholeFlashPool() {
    if (!this.scene) return null;
    if (!Array.isArray(this.debrisWormholeFlashes)) {
      this.debrisWormholeFlashes = [];
      if (!this._debrisWormholeRingGeo) this._debrisWormholeRingGeo = new THREE.TorusGeometry(1, 0.04, 6, 40);
      for (let i = 0; i < DEBRIS_WORMHOLE_FLASH_POOL; i++) {
        let seed = (i + 1) * 2654435761 % 4294967296;
        const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
        const group = new THREE.Group();
        group.name = 'debrisWormholeFx';
        group.visible = false;

        const mesh = this._makeWormholeGlare(0xbfd8ff);
        group.add(mesh);

        const SW = 24;
        const swirlPos = new Float32Array(SW * 3);
        const swirlGeo = new THREE.BufferGeometry();
        swirlGeo.setAttribute('position', new THREE.BufferAttribute(swirlPos, 3));
        const swirlMat = new THREE.PointsMaterial({
          color: 0xc4b5fd, size: 5, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
        });
        const swirl = new THREE.Points(swirlGeo, swirlMat);
        swirl.frustumCulled = false;
        const swirlGroup = new THREE.Group();
        swirlGroup.rotation.x = Math.PI / 3;
        swirlGroup.add(swirl);
        group.add(swirlGroup);
        const r0 = new Float32Array(SW), a0 = new Float32Array(SW), spd = new Float32Array(SW), hh = new Float32Array(SW);
        for (let k = 0; k < SW; k++) {
          r0[k] = 30 + rnd() * 60;
          a0[k] = rnd() * Math.PI * 2;
          spd[k] = 0.6 + rnd() * 0.6;
          hh[k] = (rnd() * 2 - 1) * 8;
        }

        const ringMat = new THREE.MeshBasicMaterial({
          color: 0xe9d5ff, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
        });
        const ring = new THREE.Mesh(this._debrisWormholeRingGeo, ringMat);
        ring.frustumCulled = false;
        ring.visible = false;
        group.add(ring);

        const NS = 12;
        const streakPos = new Float32Array(NS * 6);
        const streakGeo = new THREE.BufferGeometry();
        streakGeo.setAttribute('position', new THREE.BufferAttribute(streakPos, 3));
        const streakMat = new THREE.LineBasicMaterial({
          color: 0xdbeafe, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
        });
        const streaks = new THREE.LineSegments(streakGeo, streakMat);
        streaks.frustumCulled = false;
        streaks.visible = false;
        group.add(streaks);
        const sSpread = new Float32Array(NS), sAz = new Float32Array(NS), sSpeed = new Float32Array(NS), sLen = new Float32Array(NS);
        for (let k = 0; k < NS; k++) {
          sSpread[k] = rnd() * 0.4;
          sAz[k] = rnd() * Math.PI * 2;
          sSpeed[k] = 300 + rnd() * 600;
          sLen[k] = 60 + rnd() * 140;
        }

        this.scene.add(group);
        this.debrisWormholeFlashes.push({
          group, mesh, swirl, swirlGroup, ring, streaks,
          swirlPos, streakPos, r0, a0, spd, hh, sSpread, sAz, sSpeed, sLen,
          sDir: new Float32Array(NS * 3),
          active: false, kind: 'enter', age: 0, life: 0, size: 0, ringMax: 0, transitId: null,
        });
      }
    }
    if (!this._debrisWormholeFlashKeys) this._debrisWormholeFlashKeys = new Set();
    if (!Array.isArray(this._debrisWormholeTransitFx)) this._debrisWormholeTransitFx = [];
    if (!Array.isArray(this._wormholeExitGlows)) this._wormholeExitGlows = [];
    return this.debrisWormholeFlashes;
  }

  /**
   * Spawns the miniature wormhole effect for a debris wormhole enter (glare at the chunk's vanish point,
   * infall swirl + ring at the well) or exit (glare, ring and streaks at the exit point). Deduplicated by
   * `${type}:${transitId}`. Uses an idle pool slot, or steals the oldest active one.
   *
   * @param {object} ev - debris_wormhole_enter or debris_wormhole_exit event.
   * @returns {object|null} The pool slot used, or null when skipped.
   */
  spawnDebrisWormholeFlash(ev) {
    const pool = this._ensureDebrisWormholeFlashPool();
    if (!pool || !ev) return null;
    const isEnter = ev.type === 'debris_wormhole_enter';
    const base = isEnter ? (ev.wellPos ?? ev.pos) : ev.pos;
    if (!base) return null;

    const key = `${ev.type}:${ev.transitId}`;
    if (this._debrisWormholeFlashKeys.has(key)) return null;
    if (this._debrisWormholeFlashKeys.size >= DEBRIS_WORMHOLE_FLASH_KEY_CAP) this._debrisWormholeFlashKeys.clear();
    this._debrisWormholeFlashKeys.add(key);

    let slot = pool.find((s) => !s.active) || null;
    if (!slot) {
      slot = pool[0];
      for (const s of pool) if (s.age > slot.age) slot = s;
    }

    const radius = ev.radius || 12;
    slot.kind = isEnter ? 'enter' : 'exit';
    slot.transitId = ev.transitId;
    slot.age = 0;
    slot.size = Math.min(600, Math.max(50, radius * 8));
    slot.mesh.material.uniforms.uTint.value.setHex(isEnter ? 0xbfd8ff : 0xffe2b0);
    slot.mesh.material.uniforms.uI.value = 0;
    slot.mesh.visible = false;
    slot.group.position.set(base.x || 0, -(base.y || 0), base.z || 0);
    slot.group.visible = true;

    if (isEnter) {
      slot.life = 1.0;
      slot.ringMax = 120 + radius * 3;
      if (ev.wellPos && ev.pos) {
        slot.mesh.position.set((ev.pos.x || 0) - (ev.wellPos.x || 0), -((ev.pos.y || 0) - (ev.wellPos.y || 0)), (ev.pos.z || 0) - (ev.wellPos.z || 0));
      } else {
        slot.mesh.position.set(0, 0, 0);
      }
      slot.swirlGroup.visible = true;
      slot.streaks.visible = false;
      slot.ring.quaternion.identity();
      slot.ring.visible = false;
    } else {
      slot.life = 0.9;
      slot.ringMax = 150 + radius * 4;
      slot.mesh.position.set(0, 0, 0);
      slot.swirlGroup.visible = false;
      const d = ev.exitDir;
      DWF_DIR.set(d?.x || 0, -(d?.y || 0), d?.z || 0);
      if (DWF_DIR.lengthSq() < 1e-9) DWF_DIR.set(1, 0, 0);
      DWF_DIR.normalize();
      slot.ring.quaternion.setFromUnitVectors(DWF_Z, DWF_DIR);
      slot.ring.visible = false;
      // Orthonormal basis perpendicular to the exit direction, then a fixed cone of streak directions.
      if (Math.abs(DWF_DIR.y) < 0.9) DWF_U.set(0, 1, 0); else DWF_U.set(1, 0, 0);
      DWF_V.crossVectors(DWF_DIR, DWF_U).normalize();
      DWF_U.crossVectors(DWF_V, DWF_DIR).normalize();
      for (let k = 0; k < 12; k++) {
        const cs = Math.cos(slot.sSpread[k]);
        const sn = Math.sin(slot.sSpread[k]);
        const ca = Math.cos(slot.sAz[k]) * sn;
        const sa = Math.sin(slot.sAz[k]) * sn;
        slot.sDir[k * 3] = DWF_DIR.x * cs + DWF_U.x * ca + DWF_V.x * sa;
        slot.sDir[k * 3 + 1] = DWF_DIR.y * cs + DWF_U.y * ca + DWF_V.y * sa;
        slot.sDir[k * 3 + 2] = DWF_DIR.z * cs + DWF_U.z * ca + DWF_V.z * sa;
      }
      slot.streaks.visible = true;
      slot.streakPos.fill(0);
      slot.streaks.geometry.attributes.position.needsUpdate = true;
      slot.streaks.material.opacity = 1;
    }
    slot.active = true;

    // Well vortex bookkeeping (faint glow while a chunk is in transit, after-glow once it leaves).
    const tr = this._debrisWormholeTransitFx;
    if (isEnter) {
      tr.push({ transitId: ev.transitId, entryWellId: ev.wellId, exitWellId: ev.exitWellId, age: 0 });
      if (tr.length > 16) tr.shift();
    } else {
      for (let i = tr.length - 1; i >= 0; i--) if (tr[i].transitId === ev.transitId) tr.splice(i, 1);
      if (ev.wellId !== undefined && ev.wellId !== null) {
        this._wormholeExitGlows.push({ wellId: ev.wellId, age: 0, peak: 0.35 });
        if (this._wormholeExitGlows.length > 8) this._wormholeExitGlows.shift();
      }
    }
    return slot;
  }

  /**
   * Advances the pooled debris wormhole FX: glare envelope (holds at peak through the interpolation delay),
   * entry swirl, ring, exit streaks. Allocation-free per frame.
   *
   * @param {number} dt - Real frame time in seconds (not slow-mo scaled).
   */
  _updateDebrisWormholeFlashes(dt) {
    const tr = this._debrisWormholeTransitFx;
    if (Array.isArray(tr)) {
      for (let i = tr.length - 1; i >= 0; i--) {
        tr[i].age += dt;
        if (tr[i].age > 5.5) tr.splice(i, 1);
      }
    }
    const pool = this.debrisWormholeFlashes;
    if (!Array.isArray(pool)) return;
    const GL = 0.7;
    for (const slot of pool) {
      if (!slot.active) continue;
      slot.age += dt;
      const age = slot.age;
      const u = slot.mesh.material.uniforms;
      if (age >= slot.life) {
        slot.active = false;
        slot.group.visible = false;
        slot.mesh.visible = false;
        u.uI.value = 0;
        continue;
      }
      // Glare
      let env;
      if (age >= GL) env = 0;
      else if (age < 0.25) env = Math.min(1, age / 0.05);
      else { const f = 1 - (age - 0.25) / (GL - 0.25); env = f > 0 ? f * f : 0; }
      u.uI.value = env * 1.4;
      slot.mesh.visible = u.uI.value > 0.01;
      const s = slot.size * (0.8 + 0.3 * age / GL);
      slot.mesh.scale.set(s, s, 1);
      if (this.camera3d) slot.mesh.quaternion.copy(this.camera3d.quaternion);

      // Ring
      const ur = age / 0.7;
      if (ur > 0 && ur < 1) {
        const e = 1 - (1 - ur) * (1 - ur);
        slot.ring.visible = true;
        slot.ring.scale.setScalar(Math.max(0.001, 20 + (slot.ringMax - 20) * e));
        slot.ring.material.opacity = 0.6 * (1 - ur);
        if (slot.kind === 'enter' && this.camera3d) slot.ring.quaternion.copy(this.camera3d.quaternion);
      } else {
        slot.ring.visible = false;
      }

      if (slot.kind === 'enter') {
        const pos = slot.swirlPos;
        for (let i = 0; i < 24; i++) {
          const q = Math.min(1, age * slot.spd[i]);
          const rem = 1 - q;
          const rr = slot.r0[i] * rem * Math.sqrt(rem) + 2;
          const ang = slot.a0[i] + age * (2 + 40 / (rr + 10));
          pos[i * 3] = Math.cos(ang) * rr;
          pos[i * 3 + 1] = Math.sin(ang) * rr;
          pos[i * 3 + 2] = slot.hh[i] * rr / slot.r0[i];
        }
        slot.swirl.geometry.attributes.position.needsUpdate = true;
        const t = age / slot.life;
        slot.swirl.material.opacity = Math.max(0, 1 - t * t * t);
      } else {
        const sp = slot.streakPos;
        for (let k = 0; k < 12; k++) {
          const head = slot.sSpeed[k] * age;
          const tail = Math.max(0, head - slot.sLen[k]);
          const dx = slot.sDir[k * 3], dy = slot.sDir[k * 3 + 1], dz = slot.sDir[k * 3 + 2];
          sp[k * 6] = dx * tail; sp[k * 6 + 1] = dy * tail; sp[k * 6 + 2] = dz * tail;
          sp[k * 6 + 3] = dx * head; sp[k * 6 + 4] = dy * head; sp[k * 6 + 5] = dz * head;
        }
        slot.streaks.geometry.attributes.position.needsUpdate = true;
        slot.streaks.material.opacity = Math.max(0, 1 - age / slot.life);
      }
    }
  }

  /**
   * Lazily creates the shared dreadnought muzzle flash pool (MUZZLE_FLASH_POOL glare sprites) and the
   * per-event dedupe set. Never creates sprites per event.
   *
   * @returns {Array<object>|null} Pool slots, or null when there is no scene.
   */
  _ensureMuzzleFlashPool() {
    if (!this.scene) return null;
    if (!Array.isArray(this.muzzleFlashes)) {
      this.muzzleFlashes = [];
      for (let i = 0; i < MUZZLE_FLASH_POOL; i++) {
        const mesh = this._makeWormholeGlare(MUZZLE_FLASH_LASER_TINT);
        this.scene.add(mesh);
        this.muzzleFlashes.push({ mesh, age: 0, life: 0, active: false });
      }
    }
    if (!this._muzzleEventSeen) this._muzzleEventSeen = new WeakSet();
    return this.muzzleFlashes;
  }

  /**
   * Starts one pooled muzzle flash at a three-frame world position. Uses an idle slot, or steals the oldest.
   *
   * @param {Array<object>} pool - Slots from _ensureMuzzleFlashPool().
   * @param {{x:number,y:number,z:number}} p - Three-frame world position.
   * @param {number} tint - Glare tint.
   * @param {number} size - Sprite size in metres.
   * @param {number} life - Lifetime in seconds.
   */
  _startMuzzleFlash(pool, p, tint, size, life) {
    let slot = pool.find((s) => !s.active) || null;
    if (!slot) {
      slot = pool[0];
      for (const s of pool) if (s.age > slot.age) slot = s;
    }
    slot.life = life;
    slot.age = 0;
    slot.active = true;
    slot.size = size;
    slot.mesh.material.uniforms.uTint.value.setHex(tint);
    slot.mesh.material.uniforms.uI.value = 0;
    slot.mesh.position.set(p.x, p.y, p.z);
    slot.mesh.scale.set(size, size, 1);
    slot.mesh.visible = true;
  }

  /**
   * Dreadnought laser volley: one muzzle flash per turret entry of `laser_fired`, placed at the centre-barrel muzzle (the bolt origin) plus the two side barrels. Physics (x, y, z) maps to three (x, -y, z).
   * Deduplicated per event object. Frigates and corvettes have no `turrets`, so they create nothing.
   *
   * @param {object} ev - laser_fired event.
   * @returns {number} Number of flashes started.
   */
  spawnTurretMuzzleFlashes(ev) {
    if (!ev || ev.type !== 'laser_fired' || !Array.isArray(ev.turrets) || ev.turrets.length === 0) return 0;
    const pool = this._ensureMuzzleFlashPool();
    if (!pool || this._muzzleEventSeen.has(ev)) return 0;
    this._muzzleEventSeen.add(ev);

    const shipMesh = ev.shipId && this.shipMeshes ? this.shipMeshes.get(ev.shipId) : null;
    if (shipMesh) {
      (shipMesh.group || shipMesh).updateMatrixWorld(true);
    }
    let started = 0;
    const muzzleVec = new THREE.Vector3();
    for (const t of ev.turrets) {
      if (!t) continue;
      const offs = turretBarrelOffsets(t.id);
      const yamTurret = shipMesh?.yamatoTurrets?.[t.id];
      if (yamTurret?.elevGroup) {
        const yOffs = Array.isArray(yamTurret.barrelOffsets) && yamTurret.barrelOffsets.length
          ? yamTurret.barrelOffsets
          : offs;
        const muzzleLocal = yamTurret.muzzleLocal || yamTurret.elevGroup.userData?.muzzleLocal;
        const mx = muzzleLocal?.x ?? yamTurret.barrelLength ?? 0;
        const mz = muzzleLocal?.z ?? 0;
        const sideSize = yOffs.includes(0) ? MUZZLE_FLASH_LASER_SIZE * 0.7 : MUZZLE_FLASH_LASER_SIZE * 0.8;
        for (const off of yOffs) {
          muzzleVec.set(mx, off, mz).applyMatrix4(yamTurret.elevGroup.matrixWorld);
          this._startMuzzleFlash(
            pool,
            muzzleVec,
            MUZZLE_FLASH_LASER_TINT,
            off === 0 ? MUZZLE_FLASH_LASER_SIZE : sideSize,
            MUZZLE_FLASH_LASER_LIFE
          );
          started++;
        }
        continue;
      }

      const fDef = FRIGATE_TURRETS.find((ft) => ft.id === t.id);
      const nebTurret = fDef && shipMesh?.nebulonTurrets?.[t.id];
      if (nebTurret?.elevGroup) {
        const len = FRIGATE_TURRET_BARRELS[fDef.kind]?.length ?? FRIGATE_TURRET_BARRELS.nebulon.length;
        const sideSize = offs.includes(0) ? MUZZLE_FLASH_LASER_SIZE * 0.7 : MUZZLE_FLASH_LASER_SIZE * 0.8;
        for (const off of offs) {
          muzzleVec.set(len, off, 0).applyMatrix4(nebTurret.elevGroup.matrixWorld);
          this._startMuzzleFlash(
            pool,
            muzzleVec,
            MUZZLE_FLASH_LASER_TINT,
            off === 0 ? MUZZLE_FLASH_LASER_SIZE : sideSize,
            MUZZLE_FLASH_LASER_LIFE
          );
          started++;
        }
        continue;
      }

      const nxDef = NX01_TURRETS.find((nt) => nt.id === t.id);
      const nxTurret = nxDef && shipMesh?.nx01Turrets?.[t.id];
      if (nxTurret?.elevGroup) {
        const len = NX01_TURRET_BARRELS.nx01.length;
        for (const off of offs) {
          muzzleVec.set(len, off, 0).applyMatrix4(nxTurret.elevGroup.matrixWorld);
          this._startMuzzleFlash(pool, muzzleVec, MUZZLE_FLASH_LASER_TINT, MUZZLE_FLASH_LASER_SIZE * 0.8, MUZZLE_FLASH_LASER_LIFE);
          started++;
        }
        continue;
      }

      const bDef = BATTLESTAR_TURRETS.find((bt) => bt.id === t.id);
      const galTurret = bDef && shipMesh?.galacticaTurrets?.[t.id];
      if (galTurret?.elevGroup) {
        const len = BATTLESTAR_TURRET_BARRELS[bDef.kind]?.length ?? BATTLESTAR_TURRET_BARRELS.broadside_pd.length;
        const flashSize = bDef.kind === 'fore_heavy' ? MUZZLE_FLASH_LASER_SIZE : MUZZLE_FLASH_LASER_SIZE * 0.7;
        for (const off of offs) {
          muzzleVec.set(len, off, 0).applyMatrix4(galTurret.elevGroup.matrixWorld);
          this._startMuzzleFlash(
            pool,
            muzzleVec,
            MUZZLE_FLASH_LASER_TINT,
            flashSize,
            MUZZLE_FLASH_LASER_LIFE
          );
          started++;
        }
        continue;
      }

      const p = t.pos;
      if (!p) continue;
      const mDef = fDef || bDef || nxDef;
      let tx = 0;
      let ty = 1;
      let tz = 0;
      {
        const ap = t.aimPitch || 0;
        const aa = t.aimAngle || 0;
        const dx = Math.cos(ap) * Math.cos(aa);
        const dy = Math.cos(ap) * Math.sin(aa);
        const dz = Math.sin(ap);
        if (mDef?.normal) {
          // Physics lateral = bolt x mount.normal; convert to Three.js (x, -y, z).
          const [nx, ny, nz] = mDef.normal;
          const vx = dy * nz - dz * ny;
          const vy = dz * nx - dx * nz;
          const vz = dx * ny - dy * nx;
          const vLen = Math.hypot(vx, vy, vz) || 1;
          tx = vx / vLen;
          ty = -vy / vLen;
          tz = vz / vLen;
        } else {
          // Physics +Y is starboard, so port is (dy, -dx, 0) -> Three.js (dy/hl, dx/hl, 0).
          const hl = Math.hypot(dx, dy) || 1;
          tx = dy / hl;
          ty = dx / hl;
          tz = 0;
        }
      }
      const z0 = p.z || 0;
      if (offs.includes(0)) {
        this._startMuzzleFlash(pool, { x: p.x, y: -p.y, z: z0 }, MUZZLE_FLASH_LASER_TINT, MUZZLE_FLASH_LASER_SIZE, MUZZLE_FLASH_LASER_LIFE);
        started++;
      }
      const sideSize = offs.includes(0) ? MUZZLE_FLASH_LASER_SIZE * 0.7 : MUZZLE_FLASH_LASER_SIZE * 0.8;
      for (const off of offs) {
        if (off === 0) continue;
        this._startMuzzleFlash(
          pool,
          { x: p.x + tx * off, y: -p.y + ty * off, z: z0 + tz * off },
          MUZZLE_FLASH_LASER_TINT,
          sideSize,
          MUZZLE_FLASH_LASER_LIFE
        );
        started++;
      }
    }
    return started;
  }

  /**
   * Spawns a cyan muzzle flash from MUZZLE_FLASH_POOL and muzzle sparks for a Corvette/Frigate
   * fixed-bow/chin railgun shot (`!ev.mainGun`), using `mesh.railgunGroup.barrelTipLocal`
   * transformed by `matrixWorld`, or falling back to `ev.muzzlePos` when mesh is absent.
   *
   * @param {object} ev - railgun_fired event.
   * @returns {number} 1 if spawned, 0 otherwise.
   */
  spawnRailgunMuzzleFlash(ev) {
    if (!ev || ev.type !== 'railgun_fired' || ev.mainGun) return 0;
    const pool = this._ensureMuzzleFlashPool();
    if (!pool || this._muzzleEventSeen.has(ev)) return 0;
    this._muzzleEventSeen.add(ev);

    const mesh = ev.shipId && this.shipMeshes ? this.shipMeshes.get(ev.shipId) : null;
    let muzzleWorld = null;
    if (mesh?.railgunGroup?.barrelTipLocal) {
      (mesh.group || mesh).updateMatrixWorld(true);
      muzzleWorld = mesh.railgunGroup.barrelTipLocal.clone().applyMatrix4(mesh.railgunGroup.matrixWorld);
    } else if (ev.muzzlePos) {
      muzzleWorld = { x: ev.muzzlePos.x ?? 0, y: -(ev.muzzlePos.y ?? 0), z: ev.muzzlePos.z ?? 0 };
    } else if (ev.pos) {
      muzzleWorld = { x: ev.pos.x ?? 0, y: -(ev.pos.y ?? 0), z: ev.pos.z ?? 0 };
    }
    if (!muzzleWorld) return 0;

    this._startMuzzleFlash(pool, muzzleWorld, MUZZLE_FLASH_LASER_TINT, MUZZLE_FLASH_LASER_SIZE * 1.25, MUZZLE_FLASH_FLAK_LIFE);
    if (this.scene) {
      const sparkCount = this._fxCount(4, 1);
      const aa = ev.aimAngle ?? 0;
      const ap = ev.aimPitch ?? 0;
      const dirX = Math.cos(ap) * Math.cos(aa);
      const dirY = -Math.cos(ap) * Math.sin(aa);
      const dirZ = Math.sin(ap);
      for (let i = 0; i < sparkCount; i++) {
        const mat = new THREE.MeshBasicMaterial({
          color: i % 2 === 0 ? 0x38bdf8 : 0xe0f2fe,
          transparent: true,
          opacity: 0.95,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const pMesh = new THREE.Mesh(this._getSparkGeometries().octa, mat);
        pMesh.scale.setScalar(0.65 + Math.random() * 0.45);
        pMesh.position.set(muzzleWorld.x, muzzleWorld.y, muzzleWorld.z);
        const spd = 110 + Math.random() * 140;
        this.scene.add(pMesh);
        this.particles3D.push({
          mesh: pMesh,
          vx: dirX * spd + (Math.random() - 0.5) * 90,
          vy: dirY * spd + (Math.random() - 0.5) * 90,
          vz: dirZ * spd + (Math.random() - 0.5) * 90,
          rx: (Math.random() - 0.5) * 8,
          ry: (Math.random() - 0.5) * 8,
          rz: (Math.random() - 0.5) * 8,
          life: 0,
          maxLife: 0.22 + Math.random() * 0.16,
          baseOpacity: mat.opacity,
        });
      }
      while (this.particles3D.length > this._fxCount(150, 30)) {
        const oldest = this.particles3D.shift();
        this._disposeParticle(oldest);
      }
    }
    return 1;
  }

  /**
   * Spawns an amber muzzle flash from MUZZLE_FLASH_POOL at the active torpedo tube world
   * position (`ev.tubePos`, physics frame -> Three.js frame).
   *
   * @param {object} ev - torpedo_launched event.
   * @returns {number} 1 if spawned, 0 otherwise.
   */
  spawnTorpedoMuzzleFlash(ev) {
    if (!ev || ev.type !== 'torpedo_launched' || !ev.tubePos) return 0;
    const pool = this._ensureMuzzleFlashPool();
    if (!pool || this._muzzleEventSeen.has(ev)) return 0;
    this._muzzleEventSeen.add(ev);
    const p = { x: ev.tubePos.x ?? 0, y: -(ev.tubePos.y ?? 0), z: ev.tubePos.z ?? 0 };
    this._startMuzzleFlash(pool, p, MUZZLE_FLASH_FLAK_TINT, MUZZLE_FLASH_FLAK_SIZE, MUZZLE_FLASH_FLAK_LIFE);
    return 1;
  }

  /**
   * Dreadnought flak burst: picks FLAK_MOUNT_FLASH_COUNT side mounts (alternating sides, spread along the hull),
   * transforms each through the ship's hullRollGroup, pushes it outward, and starts a muzzle flash there.
   * Returns the chosen world origins so the caller can add sparks. Other hulls (no flakMounts) return [].
   * Deduplicated per event object.
   *
   * @param {object} ev - flak_burst event (shipId names the shooter's mesh).
   * @returns {THREE.Vector3[]} World-space (three frame) mount origins, empty when nothing was spawned.
   */
  spawnFlakMountMuzzleFlashes(ev) {
    if (!ev || ev.type !== 'flak_burst') return [];
    const mesh = this.shipMeshes ? this.shipMeshes.get(ev.shipId) : null;
    const pdcs = mesh?.pdcTurrets || mesh?.rocinantePdcs || mesh?.nebulonPdcs || mesh?.galacticaPdcs;
    if (Array.isArray(pdcs) && pdcs.length > 0 && mesh.hullRollGroup) {
      const pool = this._ensureMuzzleFlashPool();
      if (!pool || this._muzzleEventSeen.has(ev)) return [];
      this._muzzleEventSeen.add(ev);
      const pdcIdSet = Array.isArray(ev.pdcIds) ? new Set(ev.pdcIds) : null;
      if (pdcIdSet && pdcIdSet.size === 0) return [];
      mesh.hullRollGroup.updateWorldMatrix(true, true);
      const origins = [];
      let flashIdx = 0;
      for (let i = 0; i < pdcs.length; i++) {
        const pdc = pdcs[i];
        if (pdcIdSet && !pdcIdSet.has(pdc.id)) continue;
        const world = pdc.barrelTipLocal.clone();
        pdc.elevGroup.localToWorld(world);
        const tint = flashIdx % 2 === 0 ? MUZZLE_FLASH_FLAK_TINT : MUZZLE_FLASH_LASER_TINT;
        this._startMuzzleFlash(pool, world, tint, MUZZLE_FLASH_FLAK_SIZE, MUZZLE_FLASH_FLAK_LIFE);
        origins.push(world);
        flashIdx++;
      }
      return origins;
    }
    const mounts = mesh?.userData?.flakMounts;
    if (!Array.isArray(mounts) || mounts.length === 0 || !mesh.hullRollGroup) return [];
    const pool = this._ensureMuzzleFlashPool();
    if (!pool || this._muzzleEventSeen.has(ev)) return [];
    this._muzzleEventSeen.add(ev);

    const port = [];
    const stbd = [];
    mounts.forEach((m, i) => (m.side === 'starboard' ? stbd : port).push({ m, i }));
    const byX = (a, b) => a.m.pos[0] - b.m.pos[0];
    port.sort(byX);
    stbd.sort(byX);
    const perSide = FLAK_MOUNT_FLASH_COUNT / 2;
    const chosen = [];
    const requestedSides = Array.isArray(ev.sides) && ev.sides.length > 0 ? new Set(ev.sides) : null;
    const sideLists = [];
    if (!requestedSides || requestedSides.has('port')) sideLists.push(port);
    if (!requestedSides || requestedSides.has('starboard')) sideLists.push(stbd);
    for (const list of sideLists) {
      if (list.length === 0) continue;
      for (let k = 0; k < perSide; k++) chosen.push(list[Math.floor(((k + 0.5) * list.length) / perSide)]);
    }

    mesh.hullRollGroup.updateWorldMatrix(true, false);
    const origins = [];
    const local = new THREE.Vector3();
    for (const { m } of chosen) {
      const outward = m.side === 'starboard' ? -FLAK_MOUNT_OUTWARD_M : FLAK_MOUNT_OUTWARD_M;
      local.set(m.pos[0], m.pos[1] + outward, m.pos[2]);
      mesh.hullRollGroup.localToWorld(local);
      const world = local.clone();
      this._startMuzzleFlash(pool, world, MUZZLE_FLASH_FLAK_TINT, MUZZLE_FLASH_FLAK_SIZE, MUZZLE_FLASH_FLAK_LIFE);
      origins.push(world);
    }
    return origins;
  }

  /**
   * Advances the pooled muzzle flashes on real dt: attack/decay envelope, camera-facing scale, and hides
   * slots whose life has elapsed.
   *
   * @param {number} dt - Real frame time in seconds (not slow-mo scaled).
   */
  _updateMuzzleFlashes(dt) {
    const pool = this.muzzleFlashes;
    if (!Array.isArray(pool)) return;
    for (const slot of pool) {
      if (!slot.active) continue;
      slot.age += dt;
      const t = slot.age / slot.life;
      const u = slot.mesh.material.uniforms;
      if (t >= 1) {
        slot.active = false;
        slot.mesh.visible = false;
        u.uI.value = 0;
        continue;
      }
      const envelope = Math.min(1, slot.age / MUZZLE_FLASH_ATTACK_SEC) * (1 - t);
      u.uI.value = envelope * MUZZLE_FLASH_PEAK;
      if (this.camera3d) slot.mesh.quaternion.copy(this.camera3d.quaternion);
    }
  }

  /**
   * Adds a few small hot sparks at each flak mount origin (the mount puffs of a dreadnought burst).
   * Uses the same particle list as the generic burst, so it obeys the particle cap and slow-mo.
   *
   * @param {THREE.Vector3[]} origins - From spawnFlakMountMuzzleFlashes().
   */
  spawnFlakMountSparks(origins) {
    if (!this.scene || !Array.isArray(origins)) return;
    for (const o of origins) {
      for (let s = 0; s < FLAK_MOUNT_SPARKS_EACH; s++) {
        const size = 0.6 + Math.random() * 0.6;
        const spd = 60 + Math.random() * 120;
        const theta = Math.random() * Math.PI * 2;
        const phi = (Math.random() - 0.5) * Math.PI;
        this._spawnSparkParticle(
          o.x,
          o.y,
          o.z,
          spd * Math.cos(phi) * Math.cos(theta),
          spd * Math.cos(phi) * Math.sin(theta),
          spd * Math.sin(phi),
          (Math.random() - 0.5) * 8,
          (Math.random() - 0.5) * 8,
          (Math.random() - 0.5) * 8,
          size,
          s % 2 === 0 ? 0xfbbf24 : 0xf43f5e,
          0.35 + Math.random() * 0.25,
          0.95
        );
      }
    }
  }

  /**
   * Registers an FX entry (cap 24) and adds its group to the scene.
   */
  _addWormholeFx(fx) {
    if (!fx || !fx.group) return null;
    this.wormholeFx.push(fx);
    if (this.scene) this.scene.add(fx.group);
    while (this.wormholeFx.length > 24) {
      this.disposeWormholeFx(this.wormholeFx.shift());
    }
    return fx;
  }

  disposeWormholeFx(fx) {
    if (!fx || !fx.group) return;
    if (this.scene) this.scene.remove(fx.group);
    fx.group.traverse((o) => {
      if (o.geometry && typeof o.geometry.dispose === 'function') o.geometry.dispose();
      const m = o.material;
      if (Array.isArray(m)) m.forEach((x) => x && x.dispose && x.dispose());
      else if (m && typeof m.dispose === 'function') m.dispose();
    });
  }

  /**
   * Entry FX at the entry well: infalling swirl, lensing flash, Einstein ring flare/collapse.
   */
  spawnWormholeEntryFx(ship) {
    const wh = ship?.wormhole || {};
    const p = wh.entryWellPos || wh.entryPos || ship?.pos;
    if (!p) return null;
    const group = new THREE.Group();
    group.name = 'wormholeEntryFx';
    group.position.copy(this._whV(p));

    // Infalling particle swirl in the accretion-disk plane (the disk is tilted PI/3 about X).
    const N = 120;
    const pos = new Float32Array(N * 3);
    const r0 = new Float32Array(N);
    const a0 = new Float32Array(N);
    const spd = new Float32Array(N);
    const hh = new Float32Array(N);
    const rnd = (i, k) => { const s = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453; return s - Math.floor(s); };
    for (let i = 0; i < N; i++) {
      r0[i] = 70 + rnd(i, 1) * 170;
      a0[i] = rnd(i, 2) * Math.PI * 2;
      spd[i] = 0.45 + rnd(i, 3) * 0.55;
      hh[i] = (rnd(i, 4) - 0.5) * 24;
    }
    const swirlGeo = new THREE.BufferGeometry();
    swirlGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const swirlMat = new THREE.PointsMaterial({
      color: 0xffc98a, size: 9, transparent: true, opacity: 1,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const swirl = new THREE.Points(swirlGeo, swirlMat);
    swirl.frustumCulled = false;
    const swirlGroup = new THREE.Group();
    swirlGroup.rotation.x = Math.PI / 3;
    swirlGroup.add(swirl);
    group.add(swirlGroup);

    // Burst of light at the entry hole once the ship has been swallowed (~0.8 s).
    const glare = this._makeWormholeGlare(0xbfd8ff);
    group.add(glare);
    const burstLight = new THREE.PointLight(0xa5c8ff, 0, 3500);
    group.add(burstLight);

    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(1, 0.035, 8, 64),
      new THREE.MeshBasicMaterial({ color: 0xfff0d8, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false })
    );
    group.add(ring);

    const BURST_AT = 0.8;
    const fx = {
      kind: 'wormholeEntry',
      group,
      age: 0,
      maxAge: 3.2,
      pos2d: { x: p.x || 0, y: p.y || 0 },
      update: (self) => {
        const age = self.age;
        const u = Math.min(1, age / 1.6);
        for (let i = 0; i < N; i++) {
          const q = Math.min(1, age * spd[i] * 0.9);
          const rr = r0[i] * Math.pow(1 - q, 1.5) + 4;
          const ang = a0[i] + age * (2 + 60 / (rr + 10));
          pos[i * 3] = Math.cos(ang) * rr;
          pos[i * 3 + 1] = Math.sin(ang) * rr;
          pos[i * 3 + 2] = hh[i] * (rr / r0[i]);
        }
        swirlGeo.attributes.position.needsUpdate = true;
        swirlMat.opacity = Math.max(0, 1 - u * u * u);
        const ba = age - BURST_AT;
        const b = ba < 0 ? 0 : (ba < 0.2 ? ba / 0.2 : Math.exp(-(ba - 0.2) * 1.5));
        glare.visible = b > 0.01;
        glare.material.uniforms.uI.value = b;
        glare.scale.setScalar(900 + 700 * b);
        if (this.camera3d) glare.quaternion.copy(this.camera3d.quaternion);
        burstLight.intensity = 18 * b * b;
        const ur = Math.min(1, Math.max(0, ba) / 1.4);
        ring.visible = ba > 0 && ur < 1;
        ring.scale.setScalar(Math.max(0.001, 60 + 520 * (1 - Math.pow(1 - ur, 2))));
        ring.material.opacity = 0.9 * (1 - ur);
        if (this.camera3d) ring.quaternion.copy(this.camera3d.quaternion);
      },
    };
    fx.update(fx);
    return this._addWormholeFx(fx);
  }

  /**
   * Exit FX at the exit point: blue-white flash + light, shockwave rings, streak cone, ion wake.
   */
  spawnWormholeExitFx(ship, shipKey, cachedWh = null) {
    const wh = { ...(cachedWh || {}), ...(ship?.wormhole || {}) };
    if (cachedWh) {
      for (const k of ['exitPos', 'exitDir', 'exitWellPos', 'exitWellId']) {
        if (cachedWh[k] != null) wh[k] = cachedWh[k];
      }
    }
    const p = wh.exitPos || ship?.pos || wh.exitWellPos;
    if (!p) return null;
    const d = wh.exitDir || { x: 1, y: 0, z: 0 };
    const dirT = this._whV(d);
    if (dirT.lengthSq() < 1e-6) dirT.set(1, 0, 0);
    dirT.normalize();

    const group = new THREE.Group();
    group.name = 'wormholeExitFx';
    group.position.copy(this._whV(p));

    const flash = new THREE.Mesh(
      new THREE.SphereGeometry(1, 12, 12),
      new THREE.MeshBasicMaterial({ color: 0xbfd8ff, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false })
    );
    group.add(flash);
    const glare = this._makeWormholeGlare(0xbfd8ff);
    group.add(glare);
    const light = new THREE.PointLight(0xa5c8ff, 30, 4000);
    group.add(light);

    const ringColors = [0xffffff, 0x93c5fd, 0xc084fc];
    const rings = ringColors.map((c, i) => {
      const m = new THREE.Mesh(
        new THREE.TorusGeometry(1, 0.03, 8, 64),
        new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false })
      );
      m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dirT);
      m.userData.delay = i * 0.08;
      m.visible = false;
      group.add(m);
      return m;
    });

    // Streak cone along exitDir.
    const S = 90;
    const up = Math.abs(dirT.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
    const bx = new THREE.Vector3().crossVectors(dirT, up).normalize();
    const by = new THREE.Vector3().crossVectors(dirT, bx).normalize();
    const rnd = (i, k) => { const s = Math.sin(i * 37.719 + k * 11.131) * 24634.6345; return s - Math.floor(s); };
    const dirs = [];
    const speeds = new Float32Array(S);
    const lens = new Float32Array(S);
    for (let i = 0; i < S; i++) {
      const spread = rnd(i, 1) * 0.45;
      const az = rnd(i, 2) * Math.PI * 2;
      const v = dirT.clone().multiplyScalar(Math.cos(spread))
        .addScaledVector(bx, Math.sin(spread) * Math.cos(az))
        .addScaledVector(by, Math.sin(spread) * Math.sin(az));
      dirs.push(v.normalize());
      speeds[i] = 700 + rnd(i, 3) * 1800;
      lens[i] = 250 + rnd(i, 4) * 600;
    }
    const conePos = new Float32Array(S * 6);
    const coneGeo = new THREE.BufferGeometry();
    coneGeo.setAttribute('position', new THREE.BufferAttribute(conePos, 3));
    const coneMat = new THREE.LineBasicMaterial({ color: 0xdbeafe, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false });
    const cone = new THREE.LineSegments(coneGeo, coneMat);
    cone.frustumCulled = false;
    group.add(cone);

    const fx = {
      kind: 'wormholeExit',
      group,
      age: 0,
      maxAge: 2.4,
      pos2d: { x: p.x || 0, y: p.y || 0 },
      update: (self) => {
        const age = self.age;
        const uf = Math.min(1, age / 1.0);
        flash.visible = uf < 1;
        flash.scale.setScalar(80 + 600 * uf);
        flash.material.opacity = Math.pow(1 - uf, 1.5);
        const gb = Math.exp(-age * 1.6) * Math.min(1, age / 0.05 + 0.2);
        glare.visible = gb > 0.01;
        glare.material.uniforms.uI.value = gb;
        glare.scale.setScalar(1400 + 900 * (1 - gb));
        if (this.camera3d) glare.quaternion.copy(this.camera3d.quaternion);
        light.intensity = 30 * Math.pow(Math.max(0, 1 - age / 1.6), 2);
        for (const rm of rings) {
          const ur = (age - rm.userData.delay) / 1.8;
          rm.visible = ur > 0 && ur < 1;
          if (rm.visible) {
            rm.scale.setScalar(30 + 1700 * (1 - Math.pow(1 - ur, 2)));
            rm.material.opacity = 0.9 * (1 - ur);
          }
        }
        for (let i = 0; i < S; i++) {
          const head = speeds[i] * age;
          const tail = Math.max(0, head - lens[i]);
          const dv = dirs[i];
          conePos[i * 6] = dv.x * tail; conePos[i * 6 + 1] = dv.y * tail; conePos[i * 6 + 2] = dv.z * tail;
          conePos[i * 6 + 3] = dv.x * head; conePos[i * 6 + 4] = dv.y * head; conePos[i * 6 + 5] = dv.z * head;
        }
        coneGeo.attributes.position.needsUpdate = true;
        coneMat.opacity = Math.max(0, 1 - age / self.maxAge);
      },
    };
    fx.update(fx);
    this._addWormholeFx(fx);

    // Fading ion wake following the ship for ~1.5 s.
    const W = 48;
    const wakePos = new Float32Array(W * 3);
    const wakeGeo = new THREE.BufferGeometry();
    wakeGeo.setAttribute('position', new THREE.BufferAttribute(wakePos, 3));
    wakeGeo.setDrawRange(0, 0);
    const wakeMat = new THREE.LineBasicMaterial({ color: 0x93c5fd, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false });
    const wake = new THREE.Line(wakeGeo, wakeMat);
    wake.frustumCulled = false;
    const wakeGroup = new THREE.Group();
    wakeGroup.name = 'wormholeWakeFx';
    wakeGroup.add(wake);
    const hist = [this._whV(p)];
    const wakeFx = {
      kind: 'wormholeWake',
      group: wakeGroup,
      age: 0,
      maxAge: 2.2,
      update: (self) => {
        const mesh = this.shipMeshes ? this.shipMeshes.get(shipKey) : null;
        const cur = mesh ? mesh.position.clone() : hist[hist.length - 1];
        if (cur.distanceToSquared(hist[hist.length - 1]) > 16) hist.push(cur.clone());
        while (hist.length > W) hist.shift();
        for (let i = 0; i < hist.length; i++) {
          wakePos[i * 3] = hist[i].x; wakePos[i * 3 + 1] = hist[i].y; wakePos[i * 3 + 2] = hist[i].z;
        }
        wakeGeo.setDrawRange(0, hist.length);
        wakeGeo.attributes.position.needsUpdate = true;
        wakeMat.opacity = Math.max(0, 0.9 * (1 - self.age / self.maxAge));
      },
    };
    wakeFx.update(wakeFx);
    this._addWormholeFx(wakeFx);

    if (wh.exitWellId !== undefined && wh.exitWellId !== null) {
      this._wormholeExitGlows.push({ wellId: wh.exitWellId, age: 0 });
      if (this._wormholeExitGlows.length > 8) this._wormholeExitGlows.shift();
    }
    return fx;
  }

  /**
   * Ages and prunes wormhole FX and exit glows. Slow-mo scales FX time like syncParticles3D.
   */
  syncWormholeFx3D(dt = 0.016, slowMoActive = false) {
    const effDt = slowMoActive ? dt * 0.55 : dt;
    for (let i = this.wormholeFx.length - 1; i >= 0; i--) {
      const fx = this.wormholeFx[i];
      fx.age += effDt;
      if (fx.age >= fx.maxAge) {
        this.disposeWormholeFx(fx);
        this.wormholeFx.splice(i, 1);
      } else if (typeof fx.update === 'function') {
        fx.update(fx);
      }
    }
    for (let i = this._wormholeExitGlows.length - 1; i >= 0; i--) {
      this._wormholeExitGlows[i].age += effDt;
      if (this._wormholeExitGlows[i].age >= 2.2) this._wormholeExitGlows.splice(i, 1);
    }
  }

  /**
   * Handles per-ship wormhole state transitions (entry/exit FX spawn exactly once per transition).
   */
  handleWormholeTransition(shipKey, ship) {
    const prev = this._shipWormholeStates.get(shipKey);
    const curr = ship?.wormhole?.state;
    if (curr === 'transit') this._shipWormholeLast.set(shipKey, ship.wormhole);
    if (prev === curr) return;
    if (curr === 'transit' && prev !== 'transit') {
      if (prev !== undefined || (ship.wormhole.timer ?? 0) < 0.3) this.spawnWormholeEntryFx(ship);
    } else if (prev === 'transit' && curr !== 'transit') {
      this.spawnWormholeExitFx(ship, shipKey, this._shipWormholeLast.get(shipKey));
    }
    this._shipWormholeStates.set(shipKey, curr);
  }

  /**
   * Drives per-well vortex flare disks and photon ring pulse from active transits / recent exits.
   */
  updateWormholeVortices3D(ships = {}, dt = 0.016) {
    const target = new Map();
    const bump = (id, v) => {
      if (id === undefined || id === null) return;
      const k = String(id);
      target.set(k, Math.max(target.get(k) || 0, v));
    };
    for (const ship of Object.values(ships || {})) {
      const wh = ship?.wormhole;
      if (!wh || wh.state !== 'transit') continue;
      const t = Number(wh.timer) || 0;
      const dur = Number(wh.duration) > 0 ? Number(wh.duration) : 4.5;
      const prog = Math.max(0, Math.min(1, Number.isFinite(wh.progress) ? wh.progress : t / dur));
      const ramp = Math.min(1, t / 0.35);
      bump(wh.entryWellId, ramp * (0.7 + 0.3 * Math.exp(-t * 1.2)));
      bump(wh.exitWellId, ramp * (0.4 + 0.6 * prog * prog));
    }
    for (const g of this._wormholeExitGlows) {
      bump(g.wellId, (g.peak ?? 1) * Math.pow(Math.max(0, 1 - g.age / 2.2), 1.5));
    }
    if (Array.isArray(this._debrisWormholeTransitFx)) {
      for (const d of this._debrisWormholeTransitFx) {
        const ramp = Math.min(1, d.age / 0.35);
        const p = Math.min(1, d.age / 4.5);
        bump(d.entryWellId, ramp * (0.22 + 0.13 * Math.exp(-d.age * 1.2)));
        bump(d.exitWellId, ramp * (0.10 + 0.22 * p * p));
      }
    }
    for (const mesh of this.wellMeshes.values()) {
      const vortex = mesh.userData?.vortex;
      if (!vortex) continue;
      const id = mesh.userData.wellId;
      const intensity = id === undefined ? 0 : (target.get(String(id)) || 0);
      mesh.userData.vortexIntensity = intensity;
      vortex.visible = intensity > 0.01;
      vortex.material.uniforms.uIntensity.value = intensity;
      vortex.material.uniforms.uTime.value = this.animTime || 0;
      if (vortex.visible && this.camera3d) vortex.quaternion.copy(this.camera3d.quaternion);
      const ring = mesh.userData.photonRing;
      if (ring && ring.material) {
        const pulse = 0.5 + 0.5 * Math.sin((this.animTime || 0) * 10);
        ring.scale.setScalar(1 + 0.18 * intensity * (0.6 + 0.4 * pulse));
        ring.material.color.setHex(0xfff0d8).lerp(new THREE.Color(0xffffff), Math.min(1, intensity));
      }
    }
  }

  /**
   * 2D fallback: POV tunnel approximation (rings + spiral arms) and exit flash.
   */
  drawWormholeOverlay2D(ctx, width, height) {
    const st = this.wormholeOverlayState;
    if (!ctx || !st || (st.opacity <= 0.002 && st.flash <= 0.002)) return;
    ctx.save();
    if (typeof ctx.setTransform === 'function') ctx.setTransform(1, 0, 0, 1, 0, 0);
    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2;
    const t = this.animTime || 0;
    ctx.globalAlpha = st.opacity;
    ctx.fillStyle = '#05010f';
    ctx.fillRect(0, 0, width, height);
    if (typeof ctx.arc === 'function' && typeof ctx.stroke === 'function') {
      for (let i = 0; i < 14; i++) {
        const f = ((i / 14) + t * 0.6) % 1;
        const rr = f * f * maxR;
        ctx.globalAlpha = st.opacity * (0.25 + 0.6 * f);
        ctx.strokeStyle = i % 2 ? 'rgba(125, 211, 252, 0.9)' : 'rgba(192, 132, 252, 0.9)';
        ctx.lineWidth = 1 + f * 5;
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(1, rr), 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(244, 114, 182, 0.7)';
      for (let k = 0; k < 6; k++) {
        ctx.globalAlpha = st.opacity * 0.6;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        for (let s = 1; s <= 24; s++) {
          const ang = k * Math.PI / 3 + s * 0.18 + t * 1.5;
          const rr = (s / 24) * maxR;
          ctx.lineTo(cx + Math.cos(ang) * rr, cy + Math.sin(ang) * rr);
        }
        ctx.stroke();
      }
    }
    if (st.flash > 0.002) {
      ctx.globalAlpha = Math.min(1, st.flash);
      ctx.fillStyle = '#dbeafe';
      ctx.fillRect(0, 0, width, height);
    }
    ctx.restore();
  }

  /**
   * 2D fallback: expanding flash rings at wormhole entry/exit points (world transform active).
   */
  drawWormholeFx2D(ctx) {
    if (!ctx || !Array.isArray(this.wormholeFx)) return;
    if (typeof ctx.arc !== 'function' || typeof ctx.stroke !== 'function') return;
    for (const fx of this.wormholeFx) {
      if (!fx.pos2d) continue;
      const u = Math.min(1, fx.age / fx.maxAge);
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - u);
      ctx.strokeStyle = fx.kind === 'wormholeExit' ? '#bfdbfe' : '#e9d5ff';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(fx.pos2d.x, fx.pos2d.y, 30 + u * 380, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  /**
   * Updates 3D Star Trek warp streaks tunnel and camera FOV during hyperspace jump.
   *
   * @param {object} myShip
   * @param {string} cameraMode
   * @param {number} [dt=0.016]
   */
  updateWarpStreaks3D(myShip, cameraMode, dt = 0.016) {
    if (!this.scene || typeof THREE === 'undefined') return;

    const isSpectator = cameraMode === 'spectator' || cameraMode === 'bsg_replay';
    const isJumping = !isSpectator && myShip?.hyperspace?.state === 'jumping';

    if (!isJumping) {
      if (this.warpStreaks3d) {
        this.warpStreaks3d.visible = false;
      }
      if (this.starfield3d) {
        this.starfield3d.visible = true;
      }
      if (this.cosmicBackdrop) {
        this.cosmicBackdrop.setVisible(true);
      }
      if (this._wasWarpJumping) {
        this._wasWarpJumping = false;
        // Strictly reset camera3d.fov = 45 whenever not jumping (unless BSG replay zoom / weapons zoom is active)
        if (this.camera3d && cameraMode !== 'bsg_replay' && cameraMode !== 'weapons_pov') {
          this.camera3d.fov = 45;
          this.camera3d.updateProjectionMatrix();
        }
      }
      return;
    }

    this._wasWarpJumping = true;
    if (this.starfield3d) {
      this.starfield3d.visible = false;
    }
    if (this.cosmicBackdrop) {
      this.cosmicBackdrop.setVisible(false);
    }

    if (!this.warpStreaks3d) {
      this.initWarpStreaks3D();
    }
    if (!this.warpStreaks3d) return;
    this.warpStreaks3d.visible = true;

    const jt = Math.max(0, Math.min(2.2, myShip.hyperspace?.jumpTimer ?? 0));
    const jumpDuration = 2.2;

    // Modulate camera3d.fov: ramp 45° -> 78° over first 0.45s of jump, hold dramatic wide warp stretch in transit, snap back 78° -> 45° over final 0.35s
    let targetFov = 78;
    if (jt < 0.45) {
      const p = jt / 0.45;
      targetFov = 45 + p * (78 - 45);
    } else if (jt > jumpDuration - 0.35) {
      const p = Math.max(0, (jumpDuration - jt) / 0.35);
      targetFov = 45 + p * (78 - 45);
    }
    if (this.camera3d) {
      this.camera3d.fov = targetFov;
      this.camera3d.updateProjectionMatrix();
    }

    const angle = myShip.angle || 0;
    const pitch = myShip.pitch || 0;
    const roll = myShip.rollAngle !== undefined ? myShip.rollAngle : ((myShip.rollState || 0) * Math.PI);

    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const cosP = Math.cos(pitch);
    const sinP = Math.sin(pitch);
    const cosR = Math.cos(roll);
    const sinR = Math.sin(roll);

    const F3 = new THREE.Vector3(cosA * cosP, -sinA * cosP, sinP).normalize();
    const U3 = new THREE.Vector3(
      -cosA * sinP * cosR - sinA * sinR,
      sinA * sinP * cosR - cosA * sinR,
      cosP * cosR
    ).normalize();
    const R3 = new THREE.Vector3().crossVectors(F3, U3).normalize();

    // Tail elongation: 90m -> 980m scaling smoothly from jumpTimer across jumpDuration (2.2s)
    const tailElongation = 90 + (jt / jumpDuration) * (980 - 90);

    const camPos = this.camera3d ? this.camera3d.position : new THREE.Vector3();
    const posAttr = this.warpStreaks3d.geometry.attributes.position;
    const posArr = posAttr.array;

    const streakCount = this._warpStreakDefs ? this._warpStreakDefs.length : 240;
    for (let i = 0; i < streakCount; i++) {
      const def = this._warpStreakDefs[i];
      // Scroll streak past camera rapidly (3800..7800 m/s)
      def.zDist -= def.speed * dt;
      if (def.zDist < -2200) {
        def.zDist += 4400;
      }

      const headX = camPos.x + F3.x * def.zDist + R3.x * def.rx + U3.x * def.ry;
      const headY = camPos.y + F3.y * def.zDist + R3.y * def.rx + U3.y * def.ry;
      const headZ = camPos.z + F3.z * def.zDist + R3.z * def.rx + U3.z * def.ry;

      const tailX = headX + F3.x * tailElongation;
      const tailY = headY + F3.y * tailElongation;
      const tailZ = headZ + F3.z * tailElongation;

      const idx = i * 6;
      posArr[idx] = headX;
      posArr[idx + 1] = headY;
      posArr[idx + 2] = headZ;
      posArr[idx + 3] = tailX;
      posArr[idx + 4] = tailY;
      posArr[idx + 5] = tailZ;
    }

    posAttr.needsUpdate = true;
  }

  /**
   * Helper evaluating whether external optical viewport blackout is active (<4.0s during hyperspace exit reboot).
   */
  isExternalBlackoutActive(myShip, cameraMode) {
    return isExternalBlackoutActive(myShip, cameraMode);
  }

  static isExternalBlackoutActive(myShip, cameraMode) {
    return isExternalBlackoutActive(myShip, cameraMode);
  }

  /**
   * Initializes multi-layered background starfield and space dust.
   */
  initBackgroundStars() {
    this.distantNebulae = [
      { x: -1400, y: -900, radius: 900, color: 'rgba(56, 189, 248, 0.05)' },
      { x: 1200, y: 800, radius: 1100, color: 'rgba(192, 132, 252, 0.06)' },
      { x: -600, y: 1400, radius: 800, color: 'rgba(244, 63, 94, 0.04)' },
      { x: 1800, y: -1200, radius: 1000, color: 'rgba(16, 185, 129, 0.04)' },
    ];

    // Layer 2: 180 Twinkling Background Stars
    this.stars = [];
    for (let i = 0; i < 180; i++) {
      this.stars.push({
        x: (Math.random() - 0.5) * 8000,
        y: (Math.random() - 0.5) * 8000,
        radius: 0.6 + Math.random() * 1.5,
        twinkleSpeed: 1.5 + Math.random() * 3.0,
        twinklePhase: Math.random() * Math.PI * 2,
        color: Math.random() > 0.8 ? '#93c5fd' : (Math.random() > 0.6 ? '#fed7aa' : '#ffffff'),
      });
    }

    // Layer 3: 100 Foreground Space Dust Specks
    this.dustSpecks = [];
    for (let i = 0; i < 100; i++) {
      this.dustSpecks.push({
        x: (Math.random() - 0.5) * 4000,
        y: (Math.random() - 0.5) * 4000,
        size: 1.0 + Math.random() * 1.5,
        alpha: 0.2 + Math.random() * 0.4,
      });
    }
  }

  /**
   * Render pixel ratio: min(MAX_RENDER_PIXEL_RATIO, devicePixelRatio), further capped by the quality
   * manager when set, and never below MIN_RENDER_PIXEL_RATIO.
   * @returns {number}
   */
  _computeRenderPixelRatio() {
    const deviceRatio = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
    let ratio = Math.min(MAX_RENDER_PIXEL_RATIO, deviceRatio || 1);
    const cap = this.qualityPixelRatioCap;
    if (Number.isFinite(cap) && cap > 0) ratio = Math.min(ratio, cap);
    return Math.max(MIN_RENDER_PIXEL_RATIO, ratio);
  }

  /**
   * Applies a quality pixel-ratio cap (null or invalid = no cap) to the WebGL buffer live.
   * @param {number|null} cap
   * @returns {boolean} true when the applied ratio changed
   */
  setQualityPixelRatio(cap) {
    this.qualityPixelRatioCap = Number.isFinite(cap) && cap > 0 ? cap : null;
    const next = this._computeRenderPixelRatio();
    if (next === this.dpr) return false;
    this.dpr = next;
    if (this.webglRenderer) {
      this.webglRenderer.setPixelRatio(this.dpr);
      this.webglRenderer.setSize(this.width, this.height, false);
    }
    if (this.cosmicBackdrop) {
      this.cosmicBackdrop.setPixelRatio(this.dpr);
    }
    return true;
  }

  /**
   * Scales the optional FX budgets (sparks, dust, explosions, nebula puffs). 1 = full, unchanged counts.
   * @param {number} scale
   */
  setFxScale(scale) {
    const s = Number.isFinite(scale) ? scale : 1;
    this.fxScale = Math.min(1, Math.max(0.1, s));
    this.qualityFxScale = this.fxScale;
  }

  /**
   * Scaled count for an FX budget: max(min, round(base * fxScale)). At fxScale 1 this returns base
   * (or min when base is below it).
   * @param {number} base
   * @param {number} [min=1]
   * @returns {number}
   */
  _fxCount(base, min = 1) {
    return Math.max(min, Math.round(base * (this.fxScale ?? 1)));
  }

  /**
   * Shows or hides the cosmic backdrop at render time (the quality setting wins over setVisible).
   * @param {boolean} enabled
   */
  setBackdropEnabled(enabled) {
    this.qualityBackdropEnabled = enabled !== false;
    if (!this.qualityBackdropEnabled && this.scene) {
      this.scene.environment = null;
    } else if (this.qualityBackdropEnabled && this.scene && this.cosmicBackdrop?.envTexture) {
      this.scene.environment = this.cosmicBackdrop.envTexture;
    }
  }

  /**
   * Enables or disables HDR bloom post-processing on the main 3D viewport.
   * @param {boolean} enabled
   */
  setBloomEnabled(enabled) {
    this.qualityBloomEnabled = enabled !== false;
  }

  /**
   * Enables or disables WebGL shadow map rendering and key directional shadow casting.
   * @param {boolean} enabled
   */
  setShadowMapEnabled(enabled) {
    const on = Boolean(enabled);
    if (this.webglRenderer?.shadowMap) {
      this.webglRenderer.shadowMap.enabled = on;
      this.webglRenderer.shadowMap.autoUpdate = on;
      this.webglRenderer.shadowMap.type = THREE.PCFSoftShadowMap;
    }
    if (this.dirLight) {
      this.dirLight.castShadow = on;
      if (on && this.dirLight.shadow) {
        this.dirLight.shadow.mapSize.set(1024, 1024);
        this.dirLight.shadow.bias = -0.0008;
        this.dirLight.shadow.normalBias = 0.4;
        if (this.dirLight.shadow.camera) {
          this.dirLight.shadow.camera.near = 200;
          this.dirLight.shadow.camera.far = 3000;
          this.dirLight.shadow.camera.updateProjectionMatrix?.();
        }
      }
    }
  }

  /**
   * Applies all quality settings in one call.
   * @param {{ pixelRatio?: number|null, fxScale?: number, backdropEnabled?: boolean, bloomEnabled?: boolean, tier?: string, shadowsEnabled?: boolean }} settings
   */
  applyQualitySettings({ pixelRatio, fxScale, backdropEnabled, bloomEnabled, tier, shadowsEnabled } = {}) {
    if (tier === 'high' || tier === 'medium' || tier === 'low' || tier === 'minimal') {
      this.qualityTier = tier;
    } else if (Number.isFinite(fxScale)) {
      this.qualityTier = fxScale >= 1.0
        ? 'high'
        : (fxScale >= 0.75 ? 'medium' : (fxScale >= 0.5 ? 'low' : 'minimal'));
    }
    this.setQualityPixelRatio(pixelRatio);
    this.setFxScale(fxScale);
    this.setBackdropEnabled(backdropEnabled);
    this.setBloomEnabled(
      bloomEnabled !== undefined
        ? bloomEnabled
        : (Number.isFinite(fxScale) ? fxScale >= 0.75 : this.qualityBloomEnabled),
    );
    this.setShadowMapEnabled(
      shadowsEnabled !== undefined ? Boolean(shadowsEnabled) : this.qualityTier === 'high',
    );
  }

  /**
   * Pre-allocates 3D star-dust velocity motes around the camera (LineSegments, 180 motes).
   */
  initVelocityMotes3D() {
    if (!this.scene || typeof THREE === 'undefined' || this.velocityMotes3d) return;

    const count = MAX_VELOCITY_MOTES;
    const vertCount = count * 2;
    const positions = new Float32Array(vertCount * 3);
    const endpoints = new Float32Array(vertCount);
    const offsets = [];

    for (let i = 0; i < count; i++) {
      offsets.push({
        ox: Math.random() * 200,
        oy: Math.random() * 200,
        oz: Math.random() * 200,
      });
      endpoints[i * 2] = 0.0;
      endpoints[i * 2 + 1] = 1.0;
    }
    this._velocityMoteOffsets = offsets;

    const geo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(positions, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', posAttr);
    geo.setAttribute('aEndpoint', new THREE.BufferAttribute(endpoints, 1));
    geo.setDrawRange(0, 0);

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uOpacity: { value: 0.75 },
      },
      vertexShader: /* glsl */ `
        attribute float aEndpoint;
        varying float vEndpoint;
        void main() {
          vEndpoint = aEndpoint;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        varying float vEndpoint;
        void main() {
          float alpha = mix(0.05, 0.85, vEndpoint) * uOpacity;
          vec3 col = mix(vec3(0.42, 0.70, 0.98), vec3(0.92, 0.97, 1.0), vEndpoint);
          gl_FragColor = vec4(col, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this.velocityMotes3d = new THREE.LineSegments(geo, mat);
    this.velocityMotes3d.name = 'velocityMotes3d';
    this.velocityMotes3d.frustumCulled = false;
    this.velocityMotes3d.visible = false;
    this.scene.add(this.velocityMotes3d);
  }

  /**
   * Updates 3D star-dust velocity motes wrapped around the active camera and stretched opposite ship velocity.
   * @param {object|null} ship
   * @param {number} [dt=0.016]
   * @param {string|null} [cameraMode=null]
   */
  updateVelocityMotes3D(ship, dt = 0.016, cameraMode = null) {
    if (!this.velocityMotes3d) return;
    const fxScale = Number.isFinite(this.qualityFxScale) ? this.qualityFxScale : (this.fxScale ?? 1);
    const activeCount = (this.qualityTier === 'minimal' || fxScale <= 0.25)
      ? 0
      : Math.round(MAX_VELOCITY_MOTES * Math.max(0, Math.min(1, fxScale)));

    const blackout = this.isExternalBlackoutActive(ship, cameraMode);
    const jumping = ship?.hyperspace?.state === 'jumping';
    if (activeCount === 0 || blackout || jumping || !ship?.pos || !this.camera3d) {
      this.velocityMotes3d.visible = false;
      return;
    }

    const vx = ship.vel?.x || 0;
    const vy = -(ship.vel?.y || 0);
    const vz = ship.vel?.z || 0;
    const spd = Math.hypot(vx, vy, vz);
    const tailLen = spd > 0.5 ? Math.min(18, spd * 0.06) : 0.25;
    let tx = 0;
    let ty = 0;
    let tz = 0;
    if (spd > 0.5) {
      tx = -(vx / spd) * tailLen;
      ty = -(vy / spd) * tailLen;
      tz = -(vz / spd) * tailLen;
    } else {
      tx = -tailLen;
    }

    const cx = this.camera3d.position.x || 0;
    const cy = this.camera3d.position.y || 0;
    const cz = this.camera3d.position.z || 0;

    const geo = this.velocityMotes3d.geometry;
    const posAttr = geo.attributes.position;
    const arr = posAttr.array;
    const offsets = this._velocityMoteOffsets || [];

    for (let i = 0; i < activeCount; i++) {
      const off = offsets[i];
      if (!off) break;
      const hx = cx + ((((off.ox - cx) % 200) + 200) % 200) - 100;
      const hy = cy + ((((off.oy - cy) % 200) + 200) % 200) - 100;
      const hz = cz + ((((off.oz - cz) % 200) + 200) % 200) - 100;

      const idx = i * 6;
      arr[idx] = hx + tx;
      arr[idx + 1] = hy + ty;
      arr[idx + 2] = hz + tz;
      arr[idx + 3] = hx;
      arr[idx + 4] = hy;
      arr[idx + 5] = hz;
    }

    posAttr.needsUpdate = true;
    geo.setDrawRange(0, activeCount * 2);
    if (this.velocityMotes3d.material?.uniforms?.uOpacity) {
      this.velocityMotes3d.material.uniforms.uOpacity.value = 0.25 + 0.75 * Math.min(1, spd / 150);
    }
    this.velocityMotes3d.visible = true;
  }

  /**
   * Triggers a shield impact ripple at a Three.js world-space contact position.
   * @param {string} shipId
   * @param {{ x: number, y: number, z: number }} worldPos3D
   * @returns {boolean}
   */
  triggerShieldRipple3D(shipId, worldPos3D) {
    if (!shipId || !worldPos3D) return false;
    const mesh = this.shipMeshes?.get(shipId);
    if (!mesh || mesh.hasShields === false || !Array.isArray(mesh.userData?.shieldImpacts)) return false;

    const target = mesh.hullRollGroup || mesh;
    target.updateWorldMatrix?.(true, false);
    const localPos = new THREE.Vector3(worldPos3D.x || 0, worldPos3D.y || 0, worldPos3D.z || 0);
    if (typeof target.worldToLocal === 'function') {
      target.worldToLocal(localPos);
    }

    const impacts = mesh.userData.shieldImpacts;
    const cursor = (mesh.userData.shieldImpactCursor || 0) % impacts.length;
    impacts[cursor].set(localPos.x, localPos.y, localPos.z, this.animTime || 0);
    mesh.userData.shieldImpactCursor = (cursor + 1) % impacts.length;
    return true;
  }

  /**
   * Spawns a persistent cooling-ember hull scar decal on the target ship's hullRollGroup.
   * @param {string} shipId
   * @param {{ x: number, y: number, z: number }} worldPos3D
   * @param {string} [evType='laser_hit']
   * @returns {boolean}
   */
  spawnHullScar3D(shipId, worldPos3D, evType = 'laser_hit') {
    if (!shipId || !worldPos3D) return false;
    const fxScale = Number.isFinite(this.qualityFxScale) ? this.qualityFxScale : (this.fxScale ?? 1);
    const maxScars = (this.qualityTier === 'minimal' || fxScale <= 0)
      ? 0
      : Math.max(1, Math.min(MAX_HULL_SCARS_PER_SHIP, Math.round(MAX_HULL_SCARS_PER_SHIP * fxScale)));
    if (maxScars <= 0) return false;

    const mesh = this.shipMeshes?.get(shipId);
    const scars = mesh?.userData?.hullScars;
    if (!mesh || !scars || !scars.mesh) return false;

    const target = mesh.hullRollGroup || mesh;
    target.updateWorldMatrix?.(true, false);
    const localPos = new THREE.Vector3(worldPos3D.x || 0, worldPos3D.y || 0, worldPos3D.z || 0);
    if (typeof target.worldToLocal === 'function') {
      target.worldToLocal(localPos);
    }

    const normal = localPos.clone();
    if (normal.lengthSq() < 1e-6) {
      normal.set(0, 0, 1);
    } else {
      normal.normalize();
    }
    localPos.addScaledVector(normal, 0.35);

    const baseByType = evType === 'torpedo_hit'
      ? 14
      : (evType === 'railgun_hit' ? 12 : (evType === 'collision' ? 10 : (evType === 'hull_scrape' ? 9 : 7)));
    const hullLen = scars.dims?.L || 150;
    const hullScale = Math.max(0.55, Math.min(1.8, hullLen / 220));
    const size = baseByType * hullScale;

    if (!this._scarScratchQuat) this._scarScratchQuat = new THREE.Quaternion();
    if (!this._scarScratchMat) this._scarScratchMat = new THREE.Matrix4();
    if (!this._scarScratchScale) this._scarScratchScale = new THREE.Vector3();
    if (!this._scarScratchZ) this._scarScratchZ = new THREE.Vector3(0, 0, 1);
    if (!this._scarScratchRoll) this._scarScratchRoll = new THREE.Quaternion();

    this._scarScratchQuat.setFromUnitVectors(this._scarScratchZ, normal);
    this._scarScratchRoll.setFromAxisAngle(normal, Math.random() * Math.PI * 2);
    this._scarScratchQuat.premultiply(this._scarScratchRoll);
    this._scarScratchScale.set(size, size, 1);
    this._scarScratchMat.compose(localPos, this._scarScratchQuat, this._scarScratchScale);

    const idx = (scars.cursor || 0) % maxScars;
    scars.mesh.setMatrixAt(idx, this._scarScratchMat);
    scars.mesh.instanceMatrix.needsUpdate = true;

    const birthTime = this.animTime || 0;
    scars.birthAttr.setX(idx, birthTime);
    scars.birthAttr.needsUpdate = true;

    scars.count = Math.min(maxScars, (scars.count || 0) + 1);
    scars.mesh.count = scars.count;
    scars.cursor = (idx + 1) % maxScars;

    if (scars.mesh.material?.uniforms?.uTime) {
      scars.mesh.material.uniforms.uTime.value = birthTime;
    }
    return true;
  }

  /**
   * Resolves ship id(s) associated with a hit event for shield ripples and hull scars.
   * @param {object} ev
   * @param {THREE.Vector3} worldPos3D
   * @returns {string[]}
   */
  _resolveHitShipIds(ev, worldPos3D) {
    const ids = [];
    if (ev.targetId) ids.push(ev.targetId);
    if (ev.shipId && ev.shipId !== ev.targetId) ids.push(ev.shipId);
    if (Array.isArray(ev.shipIds)) {
      for (const id of ev.shipIds) {
        if (id && !ids.includes(id)) ids.push(id);
      }
    }
    if (ids.length === 0 && ev.subType === 'ship_ship') {
      for (const key of this.shipMeshes.keys()) ids.push(key);
    }
    if (ids.length === 0 && this.shipMeshes.size > 0) {
      let bestId = null;
      let bestDist = Infinity;
      for (const [id, mesh] of this.shipMeshes.entries()) {
        if (!mesh || !mesh.visible) continue;
        const r = (BSG_HULL_RADII[mesh.userData?.hullClass] || 150) * 1.4;
        const d = mesh.position.distanceTo(worldPos3D);
        if (d <= r && d < bestDist) {
          bestDist = d;
          bestId = id;
        }
      }
      if (bestId) ids.push(bestId);
    }
    return ids;
  }

  /**
   * Resets pooled per-ship VFX (hull scars, shield impact ripples, and subsystem electrical arcs).
   * @param {THREE.Group} mesh
   */
  _resetShipVfx3D(mesh) {
    if (!mesh?.userData) return;
    if (mesh.userData.hullScars) {
      mesh.userData.hullScars.count = 0;
      mesh.userData.hullScars.cursor = 0;
      if (mesh.userData.hullScars.mesh) {
        mesh.userData.hullScars.mesh.count = 0;
      }
    }
    if (Array.isArray(mesh.userData.shieldImpacts)) {
      for (const imp of mesh.userData.shieldImpacts) {
        if (imp) imp.set(0, 0, 0, -1);
      }
      mesh.userData.shieldImpactCursor = 0;
    }
    if (mesh.userData.subsystemArcs) {
      const { lines, geo } = mesh.userData.subsystemArcs;
      if (lines) lines.visible = false;
      if (geo) geo.setDrawRange(0, 0);
      mesh.userData.subsystemArcs.timer = 0;
      mesh.userData.subsystemArcs.lastActiveCount = 0;
    }
  }

  /**
   * Updates pooled jagged electrical arcs on failed subsystems for a ship mesh.
   * @param {THREE.Group} mesh
   * @param {object} ship
   * @param {number} [dt=0.016]
   */
  updateSubsystemArcs3D(mesh, ship, dt = 0.016) {
    if (!mesh || !mesh.hullRollGroup) return;
    const fxScale = Number.isFinite(this.qualityFxScale) ? this.qualityFxScale : (this.fxScale ?? 1);
    if (this.qualityTier === 'minimal' || fxScale <= 0.25 || !ship || ship.destroyed) {
      if (mesh.userData?.subsystemArcs) {
        mesh.userData.subsystemArcs.lines.visible = false;
        mesh.userData.subsystemArcs.lines.geometry.setDrawRange(0, 0);
      }
      return;
    }

    const hc = ship.hullClass || mesh.userData?.hullClass || 'frigate';
    let L = FRIGATE_DIMS.L, W = FRIGATE_DIMS.W, H = FRIGATE_DIMS.H;
    if (hc === 'corvette') { L = CORVETTE_DIMS.L; W = CORVETTE_DIMS.W; H = CORVETTE_DIMS.H; }
    else if (hc === 'dreadnought') { L = DREADNOUGHT_DIMS.L; W = DREADNOUGHT_DIMS.W; H = DREADNOUGHT_DIMS.H; }
    else if (hc === 'battlestar') { L = BATTLESTAR_DIMS.L; W = BATTLESTAR_DIMS.W; H = BATTLESTAR_DIMS.H; }
    else if (hc === 'nx01') { L = NX01_DIMS.L; W = NX01_DIMS.W; H = NX01_DIMS.H; }

    const anchors = [];
    if (ship.thermal?.mainDrive?.failed) anchors.push([-0.42 * L, 0, 0]);
    if (ship.thermal?.rcs?.failed) anchors.push([0.28 * L, 0.25 * W, 0]);
    if (ship.thermal?.laser?.failed) anchors.push([0.05 * L, 0, -0.25 * H]);
    if (ship.thermal?.railgun?.failed) anchors.push([0.22 * L, 0, 0.22 * H]);
    if (ship.thermal?.torpedo?.failed) anchors.push([0.36 * L, -0.15 * W, 0]);
    if (ship.thermal?.flak?.failed) anchors.push([-0.10 * L, -0.32 * W, 0.15 * H]);
    if (ship.hyperspace?.failed) anchors.push([-0.28 * L, 0.12 * W, 0.20 * H]);
    if (ship.shields?.failed) anchors.push([0, 0, 0.35 * H]);
    if (ship.sensorsOnline === false) anchors.push([-0.08 * L, 0, 0.42 * H]);

    if (anchors.length === 0) {
      if (mesh.userData?.subsystemArcs) {
        mesh.userData.subsystemArcs.lines.visible = false;
        mesh.userData.subsystemArcs.lines.geometry.setDrawRange(0, 0);
        mesh.userData.subsystemArcs.lastActiveCount = 0;
      }
      return;
    }

    if (!mesh.userData.subsystemArcs) {
      const arcSlots = 4;
      const segsPerArc = 6;
      const vertCount = arcSlots * segsPerArc * 2;
      const positions = new Float32Array(vertCount * 3);
      const geo = new THREE.BufferGeometry();
      const posAttr = new THREE.BufferAttribute(positions, 3);
      posAttr.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('position', posAttr);
      geo.setDrawRange(0, 0);

      const mat = new THREE.LineBasicMaterial({
        color: 0xbfefff,
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const lines = new THREE.LineSegments(geo, mat);
      lines.name = 'subsystemArcs';
      lines.frustumCulled = false;
      mesh.hullRollGroup.add(lines);
      mesh.userData.subsystemArcs = {
        lines,
        geo,
        posAttr,
        mat,
        timer: 1,
        stepCount: 0,
        lastActiveCount: 0,
      };
    }

    const arcState = mesh.userData.subsystemArcs;
    const activeCount = Math.min(4, anchors.length);
    const stepInterval = 1 / 14;
    arcState.timer += Math.max(0, dt || 0);
    const shouldRegen = arcState.timer >= stepInterval || arcState.lastActiveCount !== activeCount;
    if (shouldRegen) {
      arcState.timer = arcState.timer >= stepInterval ? (arcState.timer % stepInterval) : 0;
      arcState.stepCount = (arcState.stepCount || 0) + 1;
      arcState.lastActiveCount = activeCount;

      const arr = arcState.posAttr.array;
      const span = Math.max(4.5, Math.min(30, L * 0.08));
      const jitter = span * 0.38;

      for (let s = 0; s < activeCount; s++) {
        const a = anchors[(s + arcState.stepCount) % anchors.length];
        const sx = a[0] + (Math.random() - 0.5) * span * 0.35;
        const sy = a[1] + (Math.random() - 0.5) * span * 0.35;
        const sz = a[2] + (Math.random() - 0.5) * span * 0.35;
        const ex = a[0] + (Math.random() - 0.5) * span * 1.4;
        const ey = a[1] + (Math.random() - 0.5) * span * 1.4;
        const ez = a[2] + (Math.random() - 0.5) * span * 1.4;

        // 6 segments -> 7 vertices along displaced path
        let px = sx, py = sy, pz = sz;
        for (let seg = 0; seg < 6; seg++) {
          const tNext = (seg + 1) / 6;
          const isEnd = seg === 5;
          const nx = isEnd ? ex : (sx + (ex - sx) * tNext + (Math.random() - 0.5) * jitter);
          const ny = isEnd ? ey : (sy + (ey - sy) * tNext + (Math.random() - 0.5) * jitter);
          const nz = isEnd ? ez : (sz + (ez - sz) * tNext + (Math.random() - 0.5) * jitter);

          const base = (s * 12 + seg * 2) * 3;
          arr[base] = px;
          arr[base + 1] = py;
          arr[base + 2] = pz;
          arr[base + 3] = nx;
          arr[base + 4] = ny;
          arr[base + 5] = nz;
          px = nx;
          py = ny;
          pz = nz;
        }
      }
      arcState.posAttr.needsUpdate = true;
      arcState.geo.setDrawRange(0, activeCount * 6 * 2);
    }

    arcState.lines.visible = true;
  }

  /**
   * Releases GPU render targets, backdrop resources, and active 3D effects (headless-safe).
   */
  dispose() {
    this._postFx?.dispose?.();
    this._postFx = null;
    this.cosmicBackdrop?.dispose?.();
    if (this.scene) this.scene.environment = null;
    this.clearEffects3D();
    this.waveMotionFx?.dispose?.();

    if (this._sparkInstancedMesh) {
      this.scene?.remove(this._sparkInstancedMesh);
      this._sparkInstancedMesh.material?.dispose?.();
      this._sparkInstancedMesh = null;
    }
    this._sparkGeoOcta?.dispose?.();
    this._sparkGeoOcta = null;
    this._sparkGeoBox?.dispose?.();
    this._sparkGeoBox = null;

    if (this._rockBitInstancedMesh) {
      this.scene?.remove(this._rockBitInstancedMesh);
      this._rockBitInstancedMesh.geometry?.dispose?.();
      this._rockBitInstancedMesh.material?.dispose?.();
      this._rockBitInstancedMesh = null;
    }
    for (const instKey of ['_debrisGirderInstanced', '_debrisArmorInstanced', '_debrisStrutInstanced']) {
      const inst = this[instKey];
      if (inst) {
        this.scene?.remove(inst);
        inst.geometry?.dispose?.();
        this[instKey] = null;
      }
    }
    this._debrisGirderMat?.dispose?.();
    this._debrisGirderMat = null;
    this._debrisArmorMat?.dispose?.();
    this._debrisArmorMat = null;

    if (this._asteroidOreCrystalMats) {
      for (const m of this._asteroidOreCrystalMats.values()) m?.dispose?.();
      this._asteroidOreCrystalMats.clear();
    }
    this._asteroidOreVertexMat?.dispose?.();
    this._asteroidOreVertexMat = null;
    this._asteroidFissureMat?.dispose?.();
    this._asteroidFissureMat = null;

    if (this._pipTargets) {
      for (const entry of this._pipTargets.values()) entry?.rt?.dispose?.();
      this._pipTargets.clear();
    }
    this._pipBlitGeo?.dispose?.();
    this._pipBlitGeo = null;
    this._pipBlitMat?.dispose?.();
    this._pipBlitMat = null;

    if (this.velocityMotes3d) {
      this.scene?.remove?.(this.velocityMotes3d);
      this.velocityMotes3d.geometry?.dispose?.();
      this.velocityMotes3d.material?.dispose?.();
      this.velocityMotes3d = null;
    }
    if (this.shipMeshes) {
      for (const mesh of this.shipMeshes.values()) {
        mesh.userData?.hullScars?.mesh?.geometry?.dispose?.();
        mesh.userData?.subsystemArcs?.geo?.dispose?.();
        mesh.userData?.subsystemArcs?.mat?.dispose?.();
      }
    }
  }

  /**
   * Resizes canvas buffer and updates perspective camera aspect.
   */
  resize() {
    if (!this.canvas) return;
    const rect = this.canvas.parentElement?.getBoundingClientRect() || (this.canvas.getBoundingClientRect ? this.canvas.getBoundingClientRect() : {});
    this.width = Math.max(1, Math.floor(rect.width || (typeof window !== 'undefined' ? window.innerWidth : 800)));
    this.height = Math.max(1, Math.floor(rect.height || (typeof window !== 'undefined' ? window.innerHeight - 54 : 600)));
    this.dpr = this._computeRenderPixelRatio();

    if (this.camera3d) {
      this.camera3d.aspect = this.width / this.height;
      this.camera3d.updateProjectionMatrix();
    }

    if (this.webglRenderer) {
      this.webglRenderer.setPixelRatio(this.dpr);
      this.webglRenderer.setSize(this.width, this.height, false);
    } else {
      if (this.canvas) {
        this.canvas.width = this.width;
        this.canvas.height = this.height;
      }
      if (this.ctx && this.ctx.setTransform && this.ctx.scale) {
        // 2D fallback keeps its original scale (not affected by the quality cap)
        const fallbackDpr = Math.min(MAX_RENDER_PIXEL_RATIO, (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1);
        this.ctx.setTransform(1, 0, 0, 1, 0, 0);
        this.ctx.scale(fallbackDpr, fallbackDpr);
      }
    }
    if (this.cosmicBackdrop) {
      this.cosmicBackdrop.setPixelRatio(this.dpr);
    }
  }

  /**
   * Updates 3D perspective camera with coordinate mapping and tactical tilt.
   *
   * Maps 2D world coords (x, y) to 3D (x, -y, z).
   * Tilts camera at 30° from vertical along -Y and +Z.
   * During slowMoActive, pitches to 38° with smooth orbital azimuth sweep.
   *
   * @param {object} cameraPos - 2D/3D center { x, y, z? }
   * @param {number} zoom - Viewport zoom factor
   * @param {boolean} slowMoActive - Killing Blow slow-mo flag
   * @param {object|null} [cameraAngles=null] - Optional { pitch, azimuth } in radians
   */
  updateCamera3D(cameraPos, zoom, slowMoActive, cameraAngles = null) {
    if (!this.camera3d) return;

    const targetAspect = this.width / Math.max(1, this.height);
    if (this.camera3d.fov !== 45 || this.camera3d.near !== 10 || Math.abs((this.camera3d.aspect || 0) - targetAspect) > 1e-4) {
      this.camera3d.fov = 45;
      this.camera3d.near = 10;
      this.camera3d.aspect = targetAspect;
      this.camera3d.updateProjectionMatrix();
    }

    const targetX = cameraPos.x || 0;
    const targetY = -(cameraPos.y || 0);
    const targetZ = cameraPos.z || 0;

    const aspect = this.width / Math.max(1, this.height);
    const effectiveHeight = aspect < 1 ? (this.height / Math.max(0.55, aspect)) : this.height;

    const fovRad = (this.camera3d.fov * Math.PI) / 180;
    const clampedZoom = Math.max(0.02, Math.min(2.5, zoom || 1.0));
    const distance = (effectiveHeight / clampedZoom) / (2 * Math.tan(fovRad / 2));

    const pitchAngle = Number.isFinite(cameraAngles?.pitch)
      ? cameraAngles.pitch
      : ((slowMoActive ? 38 : 30) * Math.PI / 180);
    const azimuth = Number.isFinite(cameraAngles?.azimuth)
      ? cameraAngles.azimuth
      : (slowMoActive ? this.animTime * 0.45 : 0);

    const sinPitch = Math.sin(pitchAngle);
    const cosPitch = Math.cos(pitchAngle);

    const offsetX = Math.sin(azimuth) * distance * sinPitch;
    const offsetY = -Math.cos(azimuth) * distance * sinPitch;
    const offsetZ = distance * cosPitch;

    this.camera3d.position.set(targetX + offsetX, targetY + offsetY, targetZ + offsetZ);
    if (cameraAngles != null || azimuth !== 0) {
      this.camera3d.up.set(0, 0, 1);
    } else {
      this.camera3d.up.set(0, 1, 0);
    }
    this.camera3d.lookAt(targetX, targetY, targetZ);
    this.camera3d.updateMatrixWorld();
  }

  /**
   * Updates 3D camera for Helm forward POV.
   * Positioned on dorsal bridge over prow, looking forward along heading,
   * with horizon banking synchronized to continuous ship rollAngle and pitch.
   *
   * @param {object} myShip
   */
  updateHelmCamera3D(myShip) {
    if (!this.camera3d || !myShip) return;

    this.camera3d.fov = 62;
    this.camera3d.near = 4.0;
    this.camera3d.aspect = this.width / Math.max(1, this.height);
    this.camera3d.updateProjectionMatrix();

    const hullClass = myShip.hullClass || 'frigate';
    const eye = getPovEyeOffsets(hullClass).helm;

    const sx = myShip.pos?.x || 0;
    const sy = -(myShip.pos?.y || 0);
    const sz = myShip.pos?.z || 0;
    const angle = myShip.angle || 0;
    const pitch = myShip.pitch || 0;
    const roll = myShip.rollAngle !== undefined ? myShip.rollAngle : ((myShip.rollState || 0) * Math.PI);

    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const cosP = Math.cos(pitch);
    const sinP = Math.sin(pitch);
    const cosR = Math.cos(roll);
    const sinR = Math.sin(roll);

    // Forward vector F3 and Up vector U3 from ZYX rotation:
    const F3 = new THREE.Vector3(cosA * cosP, -sinA * cosP, sinP);
    const U3 = new THREE.Vector3(
      -cosA * sinP * cosR - sinA * sinR,
      sinA * sinP * cosR - cosA * sinR,
      cosP * cosR
    );

    // Command-deck helm camera mount (per-class offsets from getPovEyeOffsets)
    const camPos = new THREE.Vector3(sx, sy, sz)
      .addScaledVector(F3, eye.x)
      .addScaledVector(U3, eye.z);
    this.camera3d.position.copy(camPos);

    // Look exactly along the nose (F3) so the centre of the view, and the Flight
    // HUD boresight dot drawn there, is the direction the ship is pointing.
    const lookDist = 900;
    const target = camPos.clone().addScaledVector(F3, lookDist);

    this.camera3d.up.copy(U3).normalize();
    this.camera3d.lookAt(target);
    this.camera3d.updateMatrixWorld();
  }

  /**
   * Updates 3D camera for Weapons free-look POV.
   * Positioned at the command-deck eye (getPovEyeOffsets), looking toward gunnerWorldAngle,
   * gently banked by ship roll so maneuvers feel visceral.
   *
   * @param {object} myShip
   * @param {number} gunnerWorldAngle
   * @param {number} [pitchOffset=0]
   */
  updateWeaponsCamera3D(myShip, gunnerWorldAngle, pitchOffset = 0, weaponsZoom = 1.0) {
    if (!this.camera3d || !myShip) return;

    const safeZoom = Math.max(0.6, Math.min(5.0, Number.isFinite(weaponsZoom) ? weaponsZoom : 1.0));
    const halfBaseRad = (62 * Math.PI) / 360;
    const fovDeg = (2 * Math.atan(Math.tan(halfBaseRad) / safeZoom) * 180) / Math.PI;
    this.camera3d.fov = Math.max(12, Math.min(95, fovDeg));
    this.camera3d.near = 4.0;
    this.camera3d.aspect = this.width / Math.max(1, this.height);
    this.camera3d.updateProjectionMatrix();

    const hullClass = myShip.hullClass || 'frigate';
    const eye = getPovEyeOffsets(hullClass).weapons;

    const sx = myShip.pos?.x || 0;
    const sy = -(myShip.pos?.y || 0);
    const sz = myShip.pos?.z || 0;
    const angle = myShip.angle || 0;
    const pitch = myShip.pitch || 0;
    const roll = (myShip.rollAngle !== undefined ? myShip.rollAngle : ((myShip.rollState || 0) * Math.PI)) * 0.5;

    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const cosP = Math.cos(pitch);
    const sinP = Math.sin(pitch);
    const cosR = Math.cos(roll);
    const sinR = Math.sin(roll);

    const F3 = new THREE.Vector3(cosA * cosP, -sinA * cosP, sinP);
    const U3 = new THREE.Vector3(
      -cosA * sinP * cosR - sinA * sinR,
      sinA * sinP * cosR - cosA * sinR,
      cosP * cosR
    );

    // Command-deck weapons camera mount (per-class offsets from getPovEyeOffsets)
    const camPos = new THREE.Vector3(sx, sy, sz)
      .addScaledVector(F3, eye.x)
      .addScaledVector(U3, eye.z);
    this.camera3d.position.copy(camPos);

    const a = gunnerWorldAngle;
    const pEff = Math.max(-1.39, Math.min(1.39, -0.03 + (pitchOffset || 0)));
    const cosEff = Math.cos(pEff);
    const sinEff = Math.sin(pEff);

    const lookDist = 900;
    const lookDir = new THREE.Vector3(cosEff * Math.cos(a), -cosEff * Math.sin(a), sinEff);
    const target = camPos.clone().addScaledVector(lookDir, lookDist);

    const cosG = Math.cos(a);
    const sinG = Math.sin(a);
    const upVec = new THREE.Vector3(
      -cosG * sinP * cosR - sinG * sinR,
      sinG * sinP * cosR - cosG * sinR,
      cosP * cosR
    );

    this.camera3d.up.copy(upVec).normalize();
    this.camera3d.lookAt(target);
    this.camera3d.updateMatrixWorld();
  }

  /**
   * Creates initial state object for the Battlestar Galactica (2003) 3D replay camera director.
   * @returns {object}
   */
  createBsgReplayState() {
    return {
      active: false,
      lastBeat: -1,
      lastPass: 1,
      isTie: false,
      sideSign: 1,
      trackedProjId: null,
      pos: new THREE.Vector3(0, -300, 80),
      lookAt: new THREE.Vector3(0, 0, 0),
      fov: 50,
      dutchRoll: 0,
      shakeIntensity: 0,
      shakeTime: 0,
      initialized: false,
    };
  }

  /**
   * Resets the BSG replay camera state.
   */
  resetBsgReplayCamera() {
    this.bsgReplayCam = this.createBsgReplayState();
  }

  /**
   * Resolves the replay's final killer/victim pair, or null (caller keeps the legacy two-ship logic).
   * Order: snapshot.replayFocus { killerId, victimId }, then the last killing_blow in the replay events.
   */
  _resolveReplayFocus(snapshot, ships) {
    const valid = (killerId, victimId) => (
      typeof killerId === 'string' && typeof victimId === 'string' && killerId !== victimId
      && ships[killerId] && ships[victimId]
        ? { killerId, victimId, attacker: ships[killerId], victim: ships[victimId] }
        : null
    );
    const rf = snapshot?.replayFocus;
    if (rf) {
      const f = valid(rf.killerId, rf.victimId);
      if (f) return f;
    }
    const lists = [snapshot?.events, snapshot?.replayFrame?.events];
    for (const list of lists) {
      if (!Array.isArray(list)) continue;
      for (let i = list.length - 1; i >= 0; i--) {
        const ev = list[i];
        if (ev && ev.type === 'killing_blow') {
          const f = valid(ev.killerId, ev.victimId);
          if (f) return f;
        }
      }
    }
    return null;
  }

  /**
   * Updates 3D camera using the BSG (2003) dynamic Zoic Studios camera director:
   * 4 editorial beats (Broadside tracking, Ordnance flyby/whip-pan, Telephoto crash-zoom, Destruction orbit),
   * organic multi-frequency handheld weave, event trauma impulse/decay, safe standoff avoidance, and Dutch tilt.
   *
   * @param {object} snapshot
   * @param {number} [dt=1/60]
   */
  updateBsgReplayCamera3D(snapshot, dt = 1 / 60) {
    if (!this.camera3d) return;
    if (!this.bsgReplayCam) {
      this.bsgReplayCam = this.createBsgReplayState();
    }
    const state = this.bsgReplayCam;

    const safeNum = (v, fb = 0) => (Number.isFinite(v) ? v : fb);
    const simToThree = (p) => new THREE.Vector3(safeNum(p?.x), -safeNum(p?.y), safeNum(p?.z));
    const stepDt = Math.max(0.001, Math.min(0.1, safeNum(dt, 1 / 60)));

    state.active = true;
    state.shakeTime += stepDt;

    // Decay trauma
    state.shakeIntensity *= Math.exp(-3.2 * stepDt);
    if (state.shakeIntensity < 0.001) state.shakeIntensity = 0;

    const ships = snapshot?.ships || {};
    const shipEntries = Object.entries(ships).filter(([_, s]) => Boolean(s));
    const pass = Math.max(1, Math.min(3, Math.round(safeNum(snapshot?.replayPass, 1))));

    // Zero-ships fallback
    if (shipEntries.length === 0) {
      state.pos.set(0, -300, 80);
      state.lookAt.set(0, 0, 0);
      state.fov = 48;
      state.dutchRoll = 0;
      state.lastPass = pass;
      state.initialized = true;

      this.camera3d.fov = 48;
      this.camera3d.near = 4.0;
      this.camera3d.aspect = this.width / Math.max(1, this.height);
      this.camera3d.updateProjectionMatrix();
      this.camera3d.position.set(0, -300, 80);
      this.camera3d.up.set(0, 0, 1);
      this.camera3d.lookAt(0, 0, 0);
      this.camera3d.updateMatrixWorld();
      return;
    }

    // Resolve attacker, victim, ordered s1/s2, and tie state
    let attacker = null;
    let victim = null;
    let attackerTeam = 'alpha';
    let victimTeam = 'omega';
    let ship1 = null;
    let ship2 = null;
    let team1 = 'alpha';
    let team2 = 'omega';
    let isTie = false;

    if (shipEntries.length >= 2) {
      let t1 = 'alpha';
      let s1 = ships.alpha;
      let t2 = 'omega';
      let s2 = ships.omega;
      if (!s1 || !s2) {
        [t1, s1] = shipEntries[0];
        [t2, s2] = shipEntries[1];
      }
      ship1 = s1;
      ship2 = s2;
      team1 = t1;
      team2 = t2;

      const s1Dead = Boolean(s1 && (s1.destroyed || (typeof s1.hullHp === 'number' && s1.hullHp <= 0)));
      const s2Dead = Boolean(s2 && (s2.destroyed || (typeof s2.hullHp === 'number' && s2.hullHp <= 0)));

      isTie = Boolean(shipEntries.length >= 2 && (snapshot?.winner === 'tie' || (s1Dead && s2Dead) || state.isTie));
      if (isTie) state.isTie = true;

      if (s1Dead && !s2Dead) {
        victim = s1; victimTeam = t1;
        attacker = s2; attackerTeam = t2;
      } else if (s2Dead && !s1Dead) {
        victim = s2; victimTeam = t2;
        attacker = s1; attackerTeam = t1;
      } else if (snapshot?.winner === t1 || snapshot?.winner === t2
        || snapshot?.winner === allianceOfShip(s1, t1) || snapshot?.winner === allianceOfShip(s2, t2)) {
        if (snapshot.winner === t1 || (snapshot.winner !== t2 && snapshot.winner === allianceOfShip(s1, t1))) {
          attacker = s1; attackerTeam = t1;
          victim = s2; victimTeam = t2;
        } else {
          attacker = s2; attackerTeam = t2;
          victim = s1; victimTeam = t1;
        }
      } else {
        const r1 = safeNum(s1.hullHp, 1000) / (safeNum(s1.maxHullHp, 1000) || 1000);
        const r2 = safeNum(s2.hullHp, 1000) / (safeNum(s2.maxHullHp, 1000) || 1000);
        if (r1 < r2) {
          victim = s1; victimTeam = t1;
          attacker = s2; attackerTeam = t2;
        } else {
          victim = s2; victimTeam = t2;
          attacker = s1; attackerTeam = t1;
        }
      }
    } else {
      // Single-ship fallback
      const [onlyTeam, onlyShip] = shipEntries[0];
      attacker = onlyShip; attackerTeam = onlyTeam;
      victim = onlyShip; victimTeam = onlyTeam;
      ship1 = onlyShip; team1 = onlyTeam;
      ship2 = onlyShip; team2 = onlyTeam;
    }

    // D34a: frame the FINAL killing_blow killer and victim (replayFocus, else last killing_blow event).
    const focus = this._resolveReplayFocus(snapshot, ships);
    if (focus) {
      attacker = focus.attacker; attackerTeam = focus.killerId;
      victim = focus.victim; victimTeam = focus.victimId;
      ship1 = attacker; team1 = attackerTeam;
      ship2 = victim; team2 = victimTeam;
      const isDead = (sh) => Boolean(sh && (sh.destroyed || (typeof sh.hullHp === 'number' && sh.hullHp <= 0)));
      isTie = Boolean(snapshot?.winner === 'tie' || state.isTie || (isDead(attacker) && isDead(victim)));
      if (isTie) state.isTie = true;
    }

    const a = safeNum(attacker.angle, 0);
    const pAngle = safeNum(attacker.pitch, 0);
    const F3 = new THREE.Vector3(
      Math.cos(a) * Math.cos(pAngle),
      -Math.sin(a) * Math.cos(pAngle),
      Math.sin(pAngle)
    );

    const attackerPos = simToThree(attacker.pos);
    const victimPos = simToThree(victim.pos);
    const s1Pos = simToThree(ship1.pos);
    const s2Pos = simToThree(ship2.pos);

    const aR = BSG_HULL_RADII[attacker.hullClass] || 60;
    const vR = BSG_HULL_RADII[victim.hullClass] || 60;
    const r1 = BSG_HULL_RADII[ship1.hullClass] || 60;
    const r2 = BSG_HULL_RADII[ship2.hullClass] || 60;

    let engageVec = victimPos.clone().sub(attackerPos);
    if (engageVec.lengthSq() < 1e-4) {
      engageVec = (F3.lengthSq() > 1e-4 ? F3.clone() : new THREE.Vector3(1, 0, 0));
    }
    const engageDir = engageVec.normalize();
    const worldUp = new THREE.Vector3(0, 0, 1);

    let perpRight = new THREE.Vector3().crossVectors(engageDir, worldUp);
    if (perpRight.lengthSq() < 1e-4) {
      perpRight.set(0, -1, 0);
    }
    perpRight.normalize();

    const perpUp = new THREE.Vector3().crossVectors(perpRight, engageDir).normalize();

    let s1ToS2Vec = s2Pos.clone().sub(s1Pos);
    if (s1ToS2Vec.lengthSq() < 1e-4) {
      s1ToS2Vec = engageDir.clone();
    }
    const s1ToS2Dir = s1ToS2Vec.normalize();
    let s1ToS2Right = new THREE.Vector3().crossVectors(s1ToS2Dir, worldUp);
    if (s1ToS2Right.lengthSq() < 1e-4) s1ToS2Right = perpRight.clone();
    s1ToS2Right.normalize();
    const s1ToS2Up = new THREE.Vector3().crossVectors(s1ToS2Right, s1ToS2Dir).normalize();

    if (!state.initialized) {
      const tickVal = Math.round(safeNum(snapshot?.tick, 0));
      state.sideSign = (Math.abs(tickVal + (victimTeam === 'omega' ? 1 : 0)) % 2 === 0) ? 1 : -1;
    }
    const sideSign = state.sideSign || 1;

    // Compute progress p (0..1)
    let p = 0;
    if (Number.isFinite(snapshot?.replayProgress)) {
      p = snapshot.replayProgress;
    } else if (Number.isFinite(snapshot?.replayFrame?.progress)) {
      p = snapshot.replayFrame.progress;
    } else if (Number.isFinite(snapshot?.replayFrameIndex) && Number.isFinite(snapshot?.replayFrameCount)) {
      p = snapshot.replayFrameIndex / Math.max(1, snapshot.replayFrameCount - 1);
    } else if (Number.isFinite(snapshot?.replayFrame?.index) && Number.isFinite(snapshot?.replayFrame?.count)) {
      p = snapshot.replayFrame.index / Math.max(1, snapshot.replayFrame.count - 1);
    } else if (Number.isFinite(snapshot?.replayFrame?.frameIndex) && Number.isFinite(snapshot?.replayFrame?.frameCount)) {
      p = snapshot.replayFrame.frameIndex / Math.max(1, snapshot.replayFrame.frameCount - 1);
    }
    p = Math.max(0, Math.min(1, safeNum(p, 0)));

    const smoothstep = (x) => {
      const c = Math.max(0, Math.min(1, safeNum(x, 0)));
      return c * c * (3 - 2 * c);
    };

    const computeTwoShipFrame = (posA, posB, radA, radB, sideDir, upFrac, fovDeg) => {
      const midpoint = posA.clone().add(posB).multiplyScalar(0.5);
      const maxR = Math.max(radA, radB);
      const aspect = this.width / Math.max(1, this.height);
      const vFovHalf = THREE.MathUtils.degToRad(fovDeg * 0.5);
      const hFovHalf = Math.atan(Math.tan(vFovHalf) * aspect);

      const sDir = sideDir.clone();
      if (sDir.lengthSq() > 1e-6) sDir.normalize();
      else sDir.copy(perpRight);

      const offsetDir = sDir.clone().addScaledVector(perpUp, upFrac);
      if (offsetDir.lengthSq() < 1e-6) offsetDir.copy(perpRight);
      offsetDir.normalize();

      const camFwd = offsetDir.clone().negate();
      const camRight = new THREE.Vector3().crossVectors(camFwd, worldUp);
      if (camRight.lengthSq() < 1e-4) camRight.copy(perpRight);
      camRight.normalize();
      const camUp = new THREE.Vector3().crossVectors(camRight, camFwd).normalize();

      const halfVec = posA.clone().sub(posB).multiplyScalar(0.5);
      const hProj = Math.abs(halfVec.dot(camRight)) + maxR * 2.2;
      const vProj = Math.abs(halfVec.dot(camUp)) + maxR * 2.2;
      const depthShrink = Math.abs(halfVec.dot(camFwd));

      const tanH = Math.max(0.08, Math.tan(hFovHalf) * 0.78);
      const tanV = Math.max(0.08, Math.tan(vFovHalf) * 0.78);
      const camDist = Math.min(
        16000,
        Math.max(2.6 * maxR + 90, hProj / tanH + depthShrink, vProj / tanV + depthShrink)
      );

      return {
        pos: midpoint.clone().addScaledVector(offsetDir, camDist),
        lookAt: midpoint.clone(),
        neededDist: camDist,
      };
    };

    const pickTrackedProjectile = (preferredShooterTeam) => {
      const projs = Array.isArray(snapshot?.projectiles) ? snapshot.projectiles : [];
      let chosen = null;

      if (state.trackedProjId !== null && state.trackedProjId !== undefined) {
        chosen = projs.find((pr) => pr && pr.id === state.trackedProjId) || null;
      }

      if (!chosen && projs.length > 0) {
        const typeRank = {
          torpedo: 4,
          swarm_missiles: 4,
          missile: 4,
          railgun: 3,
          slug: 3,
          laser: 2,
          beam: 2,
          flak: 1,
          flak_burst: 1,
        };

        let bestScore = -1;
        for (const pr of projs) {
          if (!pr) continue;
          const rank = typeRank[pr.type] || 0;
          const isPreferred = (pr.shooterId === preferredShooterTeam || pr.team === preferredShooterTeam || pr.shooter === preferredShooterTeam);
          const score = rank * 10 + (isPreferred ? 5 : 0);
          if (score > bestScore) {
            bestScore = score;
            chosen = pr;
          }
        }
      }

      if (chosen && chosen.id !== undefined && chosen.id !== null) {
        state.trackedProjId = chosen.id;
      }
      return chosen;
    };

    let beat = 0;
    let u = 0;
    if (p < 0.28) {
      beat = 0;
      u = Math.max(0, Math.min(1, p / 0.28));
    } else if (p < 0.58) {
      beat = 1;
      u = Math.max(0, Math.min(1, (p - 0.28) / 0.30));
    } else if (p < 0.82) {
      beat = 2;
      u = Math.max(0, Math.min(1, (p - 0.58) / 0.24));
    } else {
      beat = 3;
      u = Math.max(0, Math.min(1, (p - 0.82) / 0.18));
    }

    if (pass !== state.lastPass || beat !== 1) {
      state.trackedProjId = null;
    }

    let desiredPos;
    let desiredLook;
    let desiredFov;
    let desiredRoll;

    if (pass === 1) {
      if (!isTie) {
        if (beat === 0) {
          // Pass 1 Beat 0: Attacker Broadside / Wingman Tracking Shot
          desiredPos = attackerPos.clone()
            .addScaledVector(perpRight, (1.85 * aR + 40) * sideSign)
            .addScaledVector(engageDir, (-0.9 + 1.5 * u) * aR)
            .addScaledVector(perpUp, (-0.22 + 0.40 * u) * aR);

          if (attackerPos.distanceToSquared(victimPos) < 1e-4) {
            desiredLook = attackerPos.clone().addScaledVector(engageDir, 120);
          } else {
            desiredLook = attackerPos.clone().lerp(victimPos, 0.18 + 0.22 * u);
          }

          desiredFov = 52 - 10 * smoothstep(u);
          desiredRoll = -0.14 * sideSign + 0.04 * Math.sin(u * Math.PI);
        } else if (beat === 1) {
          // Pass 1 Beat 1: Ordnance Flyby / Crossfire Chase & Whip-Pan
          const chosenProj = pickTrackedProjectile(attackerTeam);

          if (chosenProj) {
            const projPos = simToThree(chosenProj.pos);
            const projVel = simToThree(chosenProj.vel);
            const projDir = projVel.lengthSq() > 1e-4 ? projVel.normalize() : engageDir.clone();
            let projSide = new THREE.Vector3().crossVectors(projDir, worldUp);
            if (projSide.lengthSq() < 1e-4) {
              projSide.copy(perpRight);
            }
            projSide.normalize();

            if (u < 0.65) {
              const w = u / 0.65;
              desiredPos = projPos.clone()
                .addScaledVector(projDir, -(75 - 45 * w))
                .addScaledVector(projSide, 32 * sideSign)
                .addScaledVector(perpUp, -10 + 18 * w);
              desiredLook = projPos.clone().lerp(victimPos, 0.35 + 0.55 * w);
            } else {
              desiredPos = victimPos.clone()
                .addScaledVector(engageDir, -2.2 * vR)
                .addScaledVector(perpRight, 1.1 * vR * sideSign)
                .addScaledVector(perpUp, 0.15 * vR);
              desiredLook = victimPos.clone();
            }
          } else {
            desiredPos = victimPos.clone()
              .addScaledVector(engageDir, (-2.6 + 4.4 * u) * vR)
              .addScaledVector(perpRight, (1.65 * vR + 25) * sideSign)
              .addScaledVector(perpUp, (-0.18 + 0.35 * u) * vR);
            desiredLook = victimPos.clone();
          }

          desiredFov = 56 - 8 * smoothstep(u);
          desiredRoll = 0.21 * sideSign * Math.sin(u * Math.PI * 0.85 + 0.2);
        } else if (beat === 2) {
          // Pass 1 Beat 2: Telephoto Crash-Zoom ("Snap-Zoom") on Impact
          desiredPos = victimPos.clone()
            .addScaledVector(engageDir, -3.1 * vR)
            .addScaledVector(perpRight, -2.4 * vR * sideSign)
            .addScaledVector(perpUp, (-0.32 + 0.20 * u) * vR);

          desiredLook = victimPos.clone().addScaledVector(perpRight, Math.sin(state.shakeTime * 7.5) * 3.5);

          const crash = 1 - Math.exp(-9.0 * u);
          const overshoot = Math.sin(u * Math.PI * 2.2) * Math.exp(-5.5 * u) * 3.2;
          desiredFov = Math.max(18, Math.min(60, 56 - 34 * crash - overshoot));
          desiredRoll = -0.17 * sideSign;
        } else {
          // Pass 1 Beat 3: Hero Low-Angle Destruction Orbit & Shockwave Recoil
          const rOrbit = (2.1 + 0.9 * u) * vR + 30;
          const theta = (-0.7 + 1.45 * u) * sideSign;
          const radial = engageDir.clone().multiplyScalar(-Math.cos(theta)).addScaledVector(perpRight, Math.sin(theta));

          desiredPos = victimPos.clone()
            .addScaledVector(radial, rOrbit)
            .addScaledVector(perpUp, (-0.42 + 0.18 * u) * vR);

          desiredLook = victimPos.clone().addScaledVector(perpUp, 0.12 * vR);
          desiredFov = 34 + 16 * smoothstep(u);
          desiredRoll = 0.16 * sideSign * (1 - 0.4 * u);
        }
      } else {
        // Pass 1 Tie Framing
        if (beat === 0) {
          // Track Ship 1 (s1) broadside looking toward s2
          desiredPos = s1Pos.clone()
            .addScaledVector(s1ToS2Right, (1.85 * r1 + 40) * sideSign)
            .addScaledVector(s1ToS2Dir, (-0.9 + 1.5 * u) * r1)
            .addScaledVector(s1ToS2Up, (-0.22 + 0.40 * u) * r1);
          desiredLook = s1Pos.distanceToSquared(s2Pos) < 1e-4
            ? s1Pos.clone().addScaledVector(s1ToS2Dir, 120)
            : s1Pos.clone().lerp(s2Pos, 0.18 + 0.22 * u);
          desiredFov = 52 - 10 * smoothstep(u);
          desiredRoll = -0.14 * sideSign + 0.04 * Math.sin(u * Math.PI);
        } else if (beat === 1) {
          // Track Ship 2 (s2) broadside looking toward s1 (or incoming ordnance toward s2)
          const chosenProj = pickTrackedProjectile(team1);
          if (chosenProj && u < 0.65) {
            const projPos = simToThree(chosenProj.pos);
            const projVel = simToThree(chosenProj.vel);
            const projDir = projVel.lengthSq() > 1e-4 ? projVel.normalize() : s1ToS2Dir.clone();
            let projSide = new THREE.Vector3().crossVectors(projDir, worldUp);
            if (projSide.lengthSq() < 1e-4) projSide.copy(s1ToS2Right);
            projSide.normalize();
            const w = u / 0.65;
            desiredPos = projPos.clone()
              .addScaledVector(projDir, -(75 - 45 * w))
              .addScaledVector(projSide, 32 * sideSign)
              .addScaledVector(s1ToS2Up, -10 + 18 * w);
            desiredLook = projPos.clone().lerp(s2Pos, 0.35 + 0.55 * w);
          } else {
            desiredPos = s2Pos.clone()
              .addScaledVector(s1ToS2Dir, (2.4 - 4.0 * u) * r2)
              .addScaledVector(s1ToS2Right, (1.65 * r2 + 25) * sideSign)
              .addScaledVector(s1ToS2Up, (-0.18 + 0.35 * u) * r2);
            desiredLook = s2Pos.clone().lerp(s1Pos, 0.20);
          }
          desiredFov = 56 - 8 * smoothstep(u);
          desiredRoll = 0.21 * sideSign * Math.sin(u * Math.PI * 0.85 + 0.2);
        } else if (beat === 2) {
          // Two-ship mutual destruction crash-frame from sideSign perpendicular flank
          desiredFov = 50 - 14 * smoothstep(u);
          const frame = computeTwoShipFrame(
            s1Pos, s2Pos, r1, r2,
            s1ToS2Right.clone().multiplyScalar(sideSign),
            0.16 + 0.08 * u,
            desiredFov
          );
          desiredPos = frame.pos;
          desiredLook = frame.lookAt;
          desiredRoll = -0.12 * sideSign;
        } else {
          // Elevated orbital sweep around midpoint framing both wrecks together
          const theta = (-0.55 + 1.15 * u) * sideSign;
          const orbitSide = s1ToS2Right.clone().multiplyScalar(Math.cos(theta) * sideSign)
            .addScaledVector(s1ToS2Dir, Math.sin(theta));
          desiredFov = 42 + 10 * smoothstep(u);
          const frame = computeTwoShipFrame(s1Pos, s2Pos, r1, r2, orbitSide, 0.28 + 0.14 * u, desiredFov);
          desiredPos = frame.pos;
          desiredLook = frame.lookAt;
          desiredRoll = 0.14 * sideSign * (1 - 0.4 * u);
        }
      }
    } else if (pass === 2) {
      // Pass 2: Tactical Reverse & Gun-Cam
      if (!isTie) {
        if (beat === 0) {
          // Victim stern over-the-shoulder shot looking past victim toward attacker
          desiredPos = victimPos.clone()
            .addScaledVector(engageDir, 2.5 * vR + 35)
            .addScaledVector(perpRight, -1.35 * vR * sideSign)
            .addScaledVector(perpUp, (0.75 + 0.15 * u) * vR + 18);
          desiredLook = victimPos.clone().lerp(attackerPos, 0.30 + 0.25 * u);
          desiredFov = 46 - 4 * smoothstep(u);
          desiredRoll = 0.11 * sideSign;
        } else if (beat === 1) {
          // Attacker dorsal gun-cam looking over attacker turrets toward victim
          desiredPos = attackerPos.clone()
            .addScaledVector(engageDir, (-0.35 + 0.25 * u) * aR)
            .addScaledVector(perpRight, -0.35 * aR * sideSign)
            .addScaledVector(perpUp, 0.85 * aR + 18);
          desiredLook = attackerPos.clone().lerp(victimPos, 0.72 + 0.20 * u);
          desiredFov = 42;
          desiredRoll = -0.09 * sideSign;
        } else if (beat === 2) {
          // Opposite-flank (-sideSign) high-dive snap-cut on victim (fov 44 -> 26)
          desiredPos = victimPos.clone()
            .addScaledVector(engageDir, (-1.8 + 0.8 * u) * vR)
            .addScaledVector(perpRight, (2.3 * vR + 30) * (-sideSign))
            .addScaledVector(perpUp, (1.85 - 0.85 * u) * vR);
          desiredLook = victimPos.clone();
          desiredFov = 44 - 18 * smoothstep(u);
          desiredRoll = 0.18 * sideSign;
        } else {
          // Opposite-flank (-sideSign) dorsal pull-back framing victim wreck with attacker in background
          desiredPos = victimPos.clone()
            .addScaledVector(engageDir, (2.1 + 1.6 * u) * vR + 30)
            .addScaledVector(perpRight, (2.2 + 0.9 * u) * vR * (-sideSign))
            .addScaledVector(perpUp, (1.1 + 0.65 * u) * vR);
          desiredLook = victimPos.clone().lerp(attackerPos, 0.22 + 0.12 * u);
          desiredFov = 40 + 14 * smoothstep(u);
          desiredRoll = -0.13 * sideSign * (1 - 0.35 * u);
        }
      } else {
        // Pass 2 Tie Framing
        if (beat === 0) {
          // Ship 2 (s2) close-up from -sideSign flank looking toward s1
          desiredPos = s2Pos.clone()
            .addScaledVector(s1ToS2Right, (1.75 * r2 + 35) * (-sideSign))
            .addScaledVector(s1ToS2Dir, (0.8 - 1.3 * u) * r2)
            .addScaledVector(s1ToS2Up, (0.45 + 0.25 * u) * r2);
          desiredLook = s2Pos.clone().lerp(s1Pos, 0.22 + 0.18 * u);
          desiredFov = 44 - 4 * smoothstep(u);
          desiredRoll = 0.12 * sideSign;
        } else if (beat === 1) {
          // Ship 1 (s1) close-up from -sideSign flank looking toward s2
          desiredPos = s1Pos.clone()
            .addScaledVector(s1ToS2Right, (1.75 * r1 + 35) * (-sideSign))
            .addScaledVector(s1ToS2Dir, (-0.8 + 1.3 * u) * r1)
            .addScaledVector(s1ToS2Up, (0.50 - 0.20 * u) * r1);
          desiredLook = s1Pos.clone().lerp(s2Pos, 0.22 + 0.22 * u);
          desiredFov = 42;
          desiredRoll = -0.12 * sideSign;
        } else if (beat === 2) {
          // Opposite-flank (-sideSign) two-ship crash-frame (fov 48 -> 38)
          desiredFov = 48 - 10 * smoothstep(u);
          const frame = computeTwoShipFrame(
            s1Pos, s2Pos, r1, r2,
            s1ToS2Right.clone().multiplyScalar(-sideSign),
            0.32 - 0.12 * u,
            desiredFov
          );
          desiredPos = frame.pos;
          desiredLook = frame.lookAt;
          desiredRoll = 0.16 * sideSign;
        } else {
          // High bird's-eye steep diagonal pull-out over midpoint framing both wrecks together
          desiredFov = 44 + 10 * smoothstep(u);
          const diagDir = s1ToS2Right.clone().multiplyScalar(-0.78 * sideSign)
            .addScaledVector(s1ToS2Dir, 0.62).normalize();
          const frame = computeTwoShipFrame(s1Pos, s2Pos, r1, r2, diagDir, 0.85 + 0.35 * u, desiredFov);
          desiredPos = frame.pos;
          desiredLook = frame.lookAt;
          desiredRoll = -0.10 * sideSign;
        }
      }
    } else {
      // Pass 3: Wide Broadside Panorama & Low-Pass Flyby
      if (!isTie) {
        if (beat === 0) {
          // Wide two-ship establishing broadside
          desiredFov = 50 - 4 * smoothstep(u);
          const broadDir = perpRight.clone().multiplyScalar(sideSign)
            .addScaledVector(engageDir, -0.18 + 0.36 * u).normalize();
          const frame = computeTwoShipFrame(attackerPos, victimPos, aR, vR, broadDir, 0.22, desiredFov);
          desiredPos = frame.pos;
          desiredLook = frame.lookAt;
          desiredRoll = -0.07 * sideSign;
        } else if (beat === 1) {
          // Low-belly under-hull flyby sweeping beneath victim
          desiredPos = victimPos.clone()
            .addScaledVector(engageDir, (-2.8 + 5.6 * u) * vR)
            .addScaledVector(perpRight, 1.15 * vR * sideSign)
            .addScaledVector(perpUp, -0.95 * vR);
          desiredLook = victimPos.clone().addScaledVector(perpUp, 0.15 * vR);
          desiredFov = 58 - 6 * smoothstep(u);
          desiredRoll = 0.20 * sideSign * (0.5 - u);
        } else if (beat === 2) {
          // Bow-quarter head-on impact shot looking back across victim's bow
          desiredPos = victimPos.clone()
            .addScaledVector(engageDir, (2.6 - 0.5 * u) * vR + 25)
            .addScaledVector(perpRight, 1.45 * vR * sideSign)
            .addScaledVector(perpUp, (0.35 - 0.18 * u) * vR);
          desiredLook = victimPos.clone().lerp(attackerPos, 0.15);
          desiredFov = 40 - 10 * smoothstep(u);
          desiredRoll = -0.15 * sideSign;
        } else {
          // Wide two-ship aftermath drift with slow pan
          desiredFov = 48 + 6 * smoothstep(u);
          const driftTheta = (0.25 + 0.55 * u) * sideSign;
          const driftDir = perpRight.clone().multiplyScalar(Math.cos(driftTheta) * sideSign)
            .addScaledVector(engageDir, Math.sin(driftTheta)).normalize();
          const frame = computeTwoShipFrame(attackerPos, victimPos, aR, vR, driftDir, 0.30 + 0.15 * u, desiredFov);
          desiredPos = frame.pos;
          desiredLook = frame.lookAt;
          desiredRoll = 0.08 * sideSign;
        }
      } else {
        // Pass 3 Tie Framing
        if (beat === 0) {
          // Wide two-ship broadside (sideSign flank)
          desiredFov = 50 - 4 * smoothstep(u);
          const broadDir = s1ToS2Right.clone().multiplyScalar(sideSign)
            .addScaledVector(s1ToS2Dir, -0.15 + 0.30 * u).normalize();
          const frame = computeTwoShipFrame(s1Pos, s2Pos, r1, r2, broadDir, 0.20, desiredFov);
          desiredPos = frame.pos;
          desiredLook = frame.lookAt;
          desiredRoll = -0.08 * sideSign;
        } else if (beat === 1) {
          // Low-belly under-pass sweeping beneath midpoint framing both ships together
          desiredFov = 54;
          const underDir = s1ToS2Right.clone().multiplyScalar(sideSign)
            .addScaledVector(s1ToS2Dir, -0.35 + 0.70 * u).normalize();
          const frame = computeTwoShipFrame(s1Pos, s2Pos, r1, r2, underDir, -0.45, desiredFov);
          desiredPos = frame.pos;
          desiredLook = frame.lookAt;
          desiredRoll = 0.15 * sideSign * (0.5 - u);
        } else if (beat === 2) {
          // Elevated bow-quarter two-shot framing both ships' destruction together
          desiredFov = 46;
          const bowQuarterDir = s1ToS2Dir.clone().multiplyScalar(0.5)
            .addScaledVector(s1ToS2Right, 0.86 * sideSign).normalize();
          const frame = computeTwoShipFrame(s1Pos, s2Pos, r1, r2, bowQuarterDir, 0.36, desiredFov);
          desiredPos = frame.pos;
          desiredLook = frame.lookAt;
          desiredRoll = -0.14 * sideSign;
        } else {
          // Wide diagonal orbital aftermath keeping both blast clouds/wrecks in frame together
          desiredFov = 48 + 6 * smoothstep(u);
          const orbitAngle = (-0.4 + 0.9 * u) * sideSign;
          const orbitDir = s1ToS2Right.clone().multiplyScalar(Math.cos(orbitAngle) * sideSign)
            .addScaledVector(s1ToS2Dir, Math.sin(orbitAngle)).normalize();
          const frame = computeTwoShipFrame(s1Pos, s2Pos, r1, r2, orbitDir, 0.42 + 0.14 * u, desiredFov);
          desiredPos = frame.pos;
          desiredLook = frame.lookAt;
          desiredRoll = 0.09 * sideSign;
        }
      }
    }

    // Hard cut vs smooth damping
    if (!state.initialized || beat !== state.lastBeat || pass !== state.lastPass) {
      state.pos.copy(desiredPos);
      state.lookAt.copy(desiredLook);
      state.fov = desiredFov;
      state.dutchRoll = desiredRoll;
      state.lastBeat = beat;
      state.lastPass = pass;
      state.initialized = true;
      state.shakeIntensity = Math.min(1.5, state.shakeIntensity + 0.12);
    } else {
      const k = (pass === 1 && beat === 1 && u >= 0.65) ? 16 : 10;
      const damp = 1 - Math.exp(-k * stepDt);
      state.pos.lerp(desiredPos, damp);
      state.lookAt.lerp(desiredLook, damp);
      state.fov += (desiredFov - state.fov) * damp;
      state.dutchRoll += (desiredRoll - state.dutchRoll) * damp;
    }

    // Finite / NaN guards
    if (!Number.isFinite(state.pos.x) || !Number.isFinite(state.pos.y) || !Number.isFinite(state.pos.z)) {
      state.pos.set(0, -300, 80);
    }
    if (!Number.isFinite(state.lookAt.x) || !Number.isFinite(state.lookAt.y) || !Number.isFinite(state.lookAt.z)) {
      state.lookAt.set(0, 0, 0);
    }
    if (!Number.isFinite(state.fov)) state.fov = 50;
    if (!Number.isFinite(state.dutchRoll)) state.dutchRoll = 0;

    // Event Trauma / Shake Impulse
    const traumaMap = {
      killing_blow: 0.95,
      ship_destroyed: 0.95,
      torpedo_hit: 0.60,
      railgun_hit: 0.55,
      shield_collapse: 0.45,
      collision: 0.40,
      flak_burst: 0.25,
      asteroid_destroyed: 0.25,
      derelict_destroyed: 0.35,
      laser_hit: 0.15,
      torpedo_launched: 0.12,
      railgun_fired: 0.12,
      ion_surge: 0.3,
    };

    if (Array.isArray(snapshot?.events)) {
      for (const ev of snapshot.events) {
        const type = typeof ev === 'string' ? ev : ev?.type;
        if (type && traumaMap[type] !== undefined) {
          state.shakeIntensity = Math.min(1.5, state.shakeIntensity + traumaMap[type]);
        }
      }
    }

    // Handheld Weave, Shake Offset & Dutch Roll
    let baseFwd = state.lookAt.clone().sub(state.pos);
    if (baseFwd.lengthSq() < 1e-4) baseFwd = engageDir.clone();
    baseFwd.normalize();

    let baseRight = new THREE.Vector3().crossVectors(baseFwd, worldUp);
    if (baseRight.lengthSq() < 1e-4) baseRight = perpRight.clone();
    baseRight.normalize();

    const baseUp = new THREE.Vector3().crossVectors(baseRight, baseFwd).normalize();

    const t = state.shakeTime;
    const weaveRight = Math.sin(t * 1.1) * 0.7 + Math.sin(t * 2.3) * 0.35 + Math.sin(t * 4.7) * 0.15;
    const weaveUp = Math.cos(t * 0.9) * 0.65 + Math.cos(t * 2.1) * 0.35 + Math.cos(t * 5.3) * 0.20;

    const shake = state.shakeIntensity;
    const shakeSq = shake * shake;
    const joltRight = shakeSq * 18 * (Math.sin(t * 23.7) * 0.7 + Math.sin(t * 41.3) * 0.3);
    const joltUp = shakeSq * 18 * (Math.cos(t * 29.1) * 0.7 + Math.cos(t * 37.7) * 0.3);

    const dist = state.pos.distanceTo(state.lookAt);
    const lookJoltRight = shakeSq * 0.045 * dist * Math.sin(t * 17.3);
    const lookJoltUp = shakeSq * 0.045 * dist * Math.cos(t * 21.1);

    const rollShiver = shake * Math.sin(t * 19.3) * 0.06;
    const effRoll = state.dutchRoll + rollShiver;

    const finalPos = state.pos.clone()
      .addScaledVector(baseRight, weaveRight + joltRight)
      .addScaledVector(baseUp, weaveUp + joltUp);

    const finalLook = state.lookAt.clone()
      .addScaledVector(baseRight, lookJoltRight)
      .addScaledVector(baseUp, lookJoltUp);

    // Safe Standoff
    for (const [_, ship] of Object.entries(ships)) {
      if (!ship || !ship.pos) continue;
      const shipPos = simToThree(ship.pos);
      const minR = (BSG_HULL_RADII[ship.hullClass] || 60) + 25;
      const d = finalPos.distanceTo(shipPos);
      if (d < minR) {
        let pushDir = finalPos.clone().sub(shipPos);
        if (pushDir.lengthSq() < 1e-4) {
          pushDir = perpRight.clone();
        } else {
          pushDir.normalize();
        }
        finalPos.copy(shipPos).addScaledVector(pushDir, minR);
      }
    }

    const asteroids = snapshot?.sector?.asteroids || [];
    for (const ast of asteroids) {
      if (!ast || ast.destroyed || !ast.pos) continue;
      const astPos = simToThree(ast.pos);
      const minAstR = safeNum(ast.radius, 40) * 1.25 + 20;
      const d = finalPos.distanceTo(astPos);
      if (d < minAstR) {
        let pushDir = finalPos.clone().sub(astPos);
        if (pushDir.lengthSq() < 1e-4) {
          pushDir = perpRight.clone();
        } else {
          pushDir.normalize();
        }
        finalPos.copy(astPos).addScaledVector(pushDir, minAstR);
      }
    }

    // Apply to camera3d
    let camFwd = finalLook.clone().sub(finalPos);
    if (camFwd.lengthSq() < 1e-4) camFwd = engageDir.clone();
    camFwd.normalize();

    let camRight = new THREE.Vector3().crossVectors(camFwd, worldUp);
    if (camRight.lengthSq() < 1e-4) camRight = perpRight.clone();
    camRight.normalize();

    const camUp = new THREE.Vector3().crossVectors(camRight, camFwd).normalize();
    const rolledUp = camUp.clone().multiplyScalar(Math.cos(effRoll)).addScaledVector(camRight, Math.sin(effRoll)).normalize();

    const finalFov = Math.max(15, Math.min(75, safeNum(state.fov, 50)));

    this.camera3d.fov = finalFov;
    this.camera3d.near = 4.0;
    this.camera3d.aspect = this.width / Math.max(1, this.height);
    this.camera3d.updateProjectionMatrix();

    this.camera3d.position.copy(finalPos);
    this.camera3d.up.copy(rolledUp);
    this.camera3d.lookAt(finalLook);
    this.camera3d.updateMatrixWorld();
  }

  /**
   * Builds high-detail class-specific 3D starship mesh group.
   *
   * @param {string} hullClass - 'corvette' | 'frigate' | 'dreadnought'
   * @param {string} team - 'alpha' | 'omega'
   * @returns {THREE.Group}
   */
  createShipMesh3D(hullClass = 'frigate', team = 'alpha') {
    return buildShipMesh3D(hullClass, team);
  }

  /**
   * Disposes only the per-mesh resources a ship mesh owns (hull scars, subsystem arcs).
   * Shared cached geometries, materials and textures are never disposed (Gotcha #64/#67).
   */
  _disposeShipMeshOwned3D(mesh) {
    mesh?.userData?.hullScars?.mesh?.geometry?.dispose?.();
    mesh?.userData?.subsystemArcs?.geo?.dispose?.();
    mesh?.userData?.subsystemArcs?.mat?.dispose?.();
  }

  /** Removes meshes and per-ship trackers for ship ids absent from the snapshot's ships. */
  _pruneStaleShips3D(ships) {
    if (!this.shipMeshes || this.shipMeshes.size === 0) return;
    for (const [id, mesh] of Array.from(this.shipMeshes.entries())) {
      if (ships && Object.prototype.hasOwnProperty.call(ships, id) && ships[id]) continue;
      this.scene?.remove?.(mesh);
      this._disposeShipMeshOwned3D(mesh);
      this.shipMeshes.delete(id);
      this.explodedShips?.delete?.(id);
      this._shipHyperspaceStates?.delete?.(id);
      this._shipWormholeStates?.delete?.(id);
    }
  }

  /**
   * Syncs Arena perimeter in 3D scene.
   */
  syncArena3D(radius = 7875) {
    if (!this.arenaMesh || this.arenaMesh.userData.radius !== radius) {
      if (this.arenaMesh) {
        this.scene.remove(this.arenaMesh);
        if (this.arenaMesh.userData.innerGroup) {
          this.scene.remove(this.arenaMesh.userData.innerGroup);
        }
        if (this.arenaMesh.userData.beaconGroup) {
          this.scene.remove(this.arenaMesh.userData.beaconGroup);
        }
      }
      const geo = new THREE.RingGeometry(radius - 4, radius + 4, 128);
      const mat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.25,
        side: THREE.DoubleSide,
      });
      this.arenaMesh = new THREE.Mesh(geo, mat);
      this.arenaMesh.userData.radius = radius;
      this.scene.add(this.arenaMesh);

      // Translucent z = 0 orbital reference rings / equatorial grid
      const innerGroup = new THREE.Group();
      innerGroup.name = 'orbitalReferenceRings';
      const refMat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.08,
        side: THREE.DoubleSide,
      });
      for (const frac of [0.33, 0.66]) {
        const r = radius * frac;
        const ringMesh = new THREE.Mesh(new THREE.RingGeometry(r - 2, r + 2, 96), refMat);
        innerGroup.add(ringMesh);
      }
      this.scene.add(innerGroup);
      this.arenaMesh.userData.innerGroup = innerGroup;

      // Navigation beacon pylons / boundary marker buoys spaced evenly around arenaRadius perimeter ring
      const beaconGroup = new THREE.Group();
      beaconGroup.name = 'arenaBeaconPylons';
      const numBeacons = 24;
      const pylonSkin = getDerelictHullSkinBitmaps();
      const pylonMat = new THREE.MeshStandardMaterial({
        color: 0xd8e2ee,
        map: pylonSkin.map,
        bumpMap: pylonSkin.bumpMap,
        bumpScale: 0.6,
        roughnessMap: pylonSkin.roughnessMap,
        roughness: 0.65,
        metalness: 0.8,
      });
      const pylonLightMat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.9,
      });
      const amberLightMat = new THREE.MeshBasicMaterial({
        color: 0xf59e0b,
        transparent: true,
        opacity: 0.9,
      });

      for (let i = 0; i < numBeacons; i++) {
        const theta = (i / numBeacons) * Math.PI * 2;
        const bx = Math.cos(theta) * radius;
        const by = Math.sin(theta) * radius;

        const buoy = new THREE.Group();
        buoy.position.set(bx, by, 0);

        // Vertical pylon mast extending above and below orbital plane
        const mastGeo = new THREE.CylinderGeometry(2.5, 3.5, 60, 8);
        mastGeo.rotateX(Math.PI / 2);
        const mastMesh = new THREE.Mesh(mastGeo, pylonMat);
        buoy.add(mastMesh);

        // Floating sensor toroidal collar ring
        const collarGeo = new THREE.TorusGeometry(8, 1.4, 8, 16);
        const collarMesh = new THREE.Mesh(collarGeo, pylonMat);
        buoy.add(collarMesh);

        // Navigational beacon strobes (dorsal + ventral)
        const lightMat = (i % 4 === 0) ? amberLightMat : pylonLightMat;
        const strobeTop = new THREE.Mesh(new THREE.SphereGeometry(3.0, 8, 8), lightMat);
        strobeTop.position.set(0, 0, 32);
        buoy.add(strobeTop);

        const strobeBottom = new THREE.Mesh(new THREE.SphereGeometry(3.0, 8, 8), lightMat);
        strobeBottom.position.set(0, 0, -32);
        buoy.add(strobeBottom);

        beaconGroup.add(buoy);
      }
      this.scene.add(beaconGroup);
      this.arenaMesh.userData.beaconGroup = beaconGroup;
    }
  }

  /**
   * Syncs 3D Polyhedral Tumbling Asteroids with crater facets, crystal ore veins, and destruction states.
   */
  syncAsteroids3D(asteroids = [], dt = 0.016, sectorTime) {
    if (!asteroids) return;
    this._latestAsteroids = asteroids;

    // Smoothed local sector clock for deterministic, server-synced tumble.
    const useSectorClock = Number.isFinite(sectorTime);
    if (useSectorClock) {
      if (!Number.isFinite(this._sectorClock)) {
        this._sectorClock = sectorTime;
      } else {
        this._sectorClock += dt;
        if (Math.abs(sectorTime - this._sectorClock) > 0.2) this._sectorClock = sectorTime;
      }
    }

    const activeIds = new Set();
    for (const ast of asteroids) {
      const id = ast.id || `ast_${ast.pos?.x || 0}_${ast.pos?.y || 0}`;

      // Skip and remove destroyed asteroids
      if (ast.destroyed) {
        const existing = this.asteroidMeshes.get(id);
        if (existing) {
          this._disposeAsteroidMesh(existing);
          this.asteroidMeshes.delete(id);
        }
        continue;
      }
      activeIds.add(id);
      let mesh = this.asteroidMeshes.get(id);

      const r = ast.radius || 100;
      const shapeSeed = (typeof ast.shapeSeed === 'number') ? ast.shapeSeed : hashStr(String(id));
      const shapeKey = `${shapeSeed}:${r}`;
      if (mesh && mesh.userData.shapeKey !== shapeKey) {
        this._disposeAsteroidMesh(mesh);
        this.asteroidMeshes.delete(id);
        mesh = null;
      }

      if (!mesh) {
        const base = buildAsteroidBase(shapeSeed, r);
        const aRng = base.shape.rng;
        const astSkin = getAsteroidSkinBitmaps(base.shape.skinVariant);

        const mat = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          map: astSkin.map,
          bumpMap: astSkin.bumpMap,
          bumpScale: 1.85,
          roughnessMap: astSkin.roughnessMap,
          roughness: 0.9,
          metalness: 0.15,
          flatShading: false,
        });

        const rockGeos = [base.geo];
        const tmpPos = new THREE.Vector3();
        const tmpEuler = new THREE.Euler();
        const tmpQuat = new THREE.Quaternion();
        const tmpScale = new THREE.Vector3(1, 1, 1);
        const tmpMat4 = new THREE.Matrix4();

        // 3-6 seeded rocky surface boulder outcrops merged directly into the asteroid geometry
        const numOutcrops = 3 + Math.floor(aRng() * 4);
        for (let b = 0; b < numOutcrops; b++) {
          const theta = aRng() * Math.PI * 2;
          const phi = Math.acos(2 * aRng() - 1);
          const bx = Math.sin(phi) * Math.cos(theta);
          const by = Math.sin(phi) * Math.sin(theta);
          const bz = Math.cos(phi);
          const bRadius = r * (0.08 + aRng() * 0.08);
          const bGeo = new THREE.DodecahedronGeometry(bRadius, 0);
          applySphericalUVs(bGeo);
          tmpPos.set(bx * r * 0.92, by * r * 0.92, bz * r * 0.92);
          tmpEuler.set(aRng() * Math.PI, aRng() * Math.PI, aRng() * Math.PI);
          tmpQuat.setFromEuler(tmpEuler);
          tmpMat4.compose(tmpPos, tmpQuat, tmpScale);
          bGeo.applyMatrix4(tmpMat4);
          rockGeos.push(bGeo);
        }

        // Glowing 3D Crystal Ore Clusters & fissure accents (merged per distinct ore type / 1 fissure mesh)
        const crystalsByType = new Map();
        const allCrystals = [];
        const allCrystalColors = [];
        const fissureGeos = [];
        const fissureColors = [];

        if (ast.oreVeins) {
          for (const vein of ast.oreVeins) {
            const oreType = vein.type === 'plasma_crystal'
              ? 'plasma_crystal'
              : (vein.type === 'titanium' ? 'titanium' : 'gold');
            const vColor = oreType === 'plasma_crystal'
              ? 0xc084fc
              : (oreType === 'titanium' ? 0x7dd3fc : 0xfbbf24);

            const dist = r * (vein.depth || 0.6);
            const vAngle = vein.angle || 0;
            const vx = Math.cos(vAngle) * dist;
            const vy = Math.sin(vAngle) * dist;
            const vz = r * 0.3;

            let bucket = crystalsByType.get(oreType);
            if (!bucket) {
              bucket = [];
              crystalsByType.set(oreType, bucket);
            }

            const crystalCount = 2 + (Math.abs(hashStr(String(vein.type || 'ore'))) % 2);
            for (let k = 0; k < crystalCount; k++) {
              const vGeo = new THREE.OctahedronGeometry(r * (0.08 + k * 0.02));
              tmpPos.set(vx + (k - 0.5) * r * 0.06, vy + (k % 2 === 0 ? 1 : -1) * r * 0.04, vz);
              tmpEuler.set(0.25 * (k + 1), 0.35 * (k - 1), 0.45 * k);
              tmpQuat.setFromEuler(tmpEuler);
              tmpMat4.compose(tmpPos, tmpQuat, tmpScale);
              vGeo.applyMatrix4(tmpMat4);
              bucket.push(vGeo);
              allCrystals.push(vGeo);
              allCrystalColors.push(vColor);
            }

            const fissureGeo = new THREE.BoxGeometry(r * 0.16, r * 0.04, r * 0.02);
            fissureGeo.translate(vx, vy, vz - r * 0.02);
            fissureGeos.push(fissureGeo);
            fissureColors.push(vColor);
          }
        }

        // Subtle mineral crystal & ridge studs on large asteroids (merged into rock or titanium crystal bucket)
        if (r >= 50) {
          const numStuds = 3 + Math.floor(aRng() * 3);
          for (let s = 0; s < numStuds; s++) {
            const sTheta = aRng() * Math.PI * 2;
            const sPhi = Math.acos(2 * aRng() - 1);
            const sx = Math.sin(sPhi) * Math.cos(sTheta);
            const sy = Math.sin(sPhi) * Math.sin(sTheta);
            const sz = Math.cos(sPhi);
            const sGeo = (s % 2 === 0)
              ? new THREE.ConeGeometry(r * 0.05, r * 0.12, 5)
              : new THREE.BoxGeometry(r * 0.08, r * 0.04, r * 0.06);
            tmpPos.set(sx * r * 0.95, sy * r * 0.95, sz * r * 0.95);
            tmpEuler.set(aRng() * Math.PI, aRng() * Math.PI, aRng() * Math.PI);
            tmpQuat.setFromEuler(tmpEuler);
            tmpMat4.compose(tmpPos, tmpQuat, tmpScale);
            sGeo.applyMatrix4(tmpMat4);

            if (s % 3 === 0 && (crystalsByType.has('titanium') || crystalsByType.size < 2)) {
              let tiBucket = crystalsByType.get('titanium');
              if (!tiBucket) {
                tiBucket = [];
                crystalsByType.set('titanium', tiBucket);
              }
              tiBucket.push(sGeo);
              allCrystals.push(sGeo);
              allCrystalColors.push(0x0ea5e9);
            } else {
              applySphericalUVs(sGeo);
              rockGeos.push(sGeo);
            }
          }
        }

        const mergedRockGeo = mergeAsteroidGeometries(rockGeos) || base.geo;
        mesh = new THREE.Mesh(mergedRockGeo, mat);
        mesh.userData.id = id;
        mesh.userData.shapeKey = shapeKey;
        mesh.userData.shapeSeed = shapeSeed;

        if (crystalsByType.size > 2 && allCrystals.length > 0) {
          const mergedCrystalGeo = mergeAsteroidGeometries(allCrystals, allCrystalColors);
          if (mergedCrystalGeo) {
            const cMesh = new THREE.Mesh(mergedCrystalGeo, this._getAsteroidOreVertexMaterial());
            cMesh.name = 'oreCrystals_merged';
            mesh.add(cMesh);
          }
        } else {
          for (const [oreType, geos] of crystalsByType.entries()) {
            const cGeo = mergeAsteroidGeometries(geos);
            if (!cGeo) continue;
            const cMesh = new THREE.Mesh(cGeo, this._getAsteroidOreCrystalMaterial(oreType));
            cMesh.name = `oreCrystals_${oreType}`;
            mesh.add(cMesh);
          }
        }

        if (fissureGeos.length > 0) {
          const fGeo = mergeAsteroidGeometries(fissureGeos, fissureColors);
          if (fGeo) {
            const fMesh = new THREE.Mesh(fGeo, this._getAsteroidFissureMaterial());
            fMesh.name = 'oreFissures';
            mesh.add(fMesh);
          }
        }

        this.asteroidMeshes.set(id, mesh);
        this.scene.add(mesh);

        if (!this._fractureCellsCache?.has(shapeKey)) {
          this._enqueueFracturePreSlice(shapeSeed, r, shapeKey);
        }
      }

      // Position in 3D: (x, -y, z)
      mesh.position.set(ast.pos?.x ?? ast.x ?? 0, -(ast.pos?.y ?? ast.y ?? 0), ast.pos?.z ?? ast.z ?? 0);

      // Slow 3D Tumbling Rotation
      if (useSectorClock) {
        const e = asteroidEulerAt(mesh.userData.shapeSeed, this._sectorClock);
        if (ast.spinQ) {
          // Server-driven orientation: spinQ * base tumble (A14). Scratch objects avoid per-frame allocation.
          if (!this._scratchEuler) this._scratchEuler = new THREE.Euler();
          if (!this._scratchQuatA) this._scratchQuatA = new THREE.Quaternion();
          if (!this._scratchQuatB) this._scratchQuatB = new THREE.Quaternion();
          this._scratchEuler.set(e.x, e.y, e.z, 'XYZ');
          this._scratchQuatA.setFromEuler(this._scratchEuler);
          this._scratchQuatB.set(ast.spinQ.x, ast.spinQ.y, ast.spinQ.z, ast.spinQ.w);
          mesh.quaternion.multiplyQuaternions(this._scratchQuatB, this._scratchQuatA);
        } else {
          mesh.rotation.set(e.x, e.y, e.z, 'XYZ');
        }
      } else {
        mesh.rotation.x += dt * 0.2;
        mesh.rotation.y += dt * 0.15;
        mesh.rotation.z += dt * 0.1;
      }

      // Damage emissive tint when (ast.hp / ast.maxHp) < 0.75
      if (ast.hp !== undefined && ast.maxHp !== undefined && ast.maxHp > 0 && mesh.material) {
        const hpRatio = ast.hp / ast.maxHp;
        if (hpRatio < 0.75) {
          mesh.material.emissive.setHex(0xea580c);
          mesh.material.emissiveIntensity = (0.75 - hpRatio) * 1.5;
        } else {
          mesh.material.emissive.setHex(0x000000);
          mesh.material.emissiveIntensity = 0;
        }
      }
    }

    // Prune stale asteroid meshes
    for (const [id, mesh] of this.asteroidMeshes.entries()) {
      if (!activeIds.has(id)) {
        this._disposeAsteroidMesh(mesh);
        this.asteroidMeshes.delete(id);
      }
    }
  }

  /**
   * Queues an uncached asteroid shapeKey for lazy Voronoi pre-slicing (deduplicated).
   */
  _enqueueFracturePreSlice(shapeSeed, radius, shapeKey) {
    if (!shapeKey) return;
    if (!this._fracturePreSliceQueue) this._fracturePreSliceQueue = [];
    if (!this._fracturePreSliceQueuedKeys) this._fracturePreSliceQueuedKeys = new Set();
    if (this._fractureCellsCache?.has(shapeKey) || this._fracturePreSliceQueuedKeys.has(shapeKey)) return;
    this._fracturePreSliceQueuedKeys.add(shapeKey);
    this._fracturePreSliceQueue.push({ shapeSeed, radius, shapeKey });
  }

  /**
   * Computes Voronoi fracture cells for at most one queued asteroid per frame.
   */
  _drainFracturePreSliceQueue() {
    if (!this._fracturePreSliceQueue || this._fracturePreSliceQueue.length === 0) return false;
    if (!this._fractureCellsCache) this._fractureCellsCache = new Map();
    while (this._fracturePreSliceQueue.length > 0) {
      const item = this._fracturePreSliceQueue.shift();
      if (!item || !item.shapeKey) continue;
      this._fracturePreSliceQueuedKeys?.delete(item.shapeKey);
      if (this._fractureCellsCache.has(item.shapeKey)) continue;
      this._fractureCellsCache.set(item.shapeKey, computeFractureCells(item.shapeSeed, item.radius));
      return true;
    }
    return false;
  }

  /** Lazily caches one shared ore-crystal MeshStandardMaterial per ore type. */
  _getAsteroidOreCrystalMaterial(oreType) {
    if (!this._asteroidOreCrystalMats) this._asteroidOreCrystalMats = new Map();
    const key = oreType === 'plasma_crystal' ? 'plasma_crystal' : (oreType === 'titanium' ? 'titanium' : 'gold');
    if (this._asteroidOreCrystalMats.has(key)) return this._asteroidOreCrystalMats.get(key);
    const oreSkin = getOreCrystalSkinBitmaps(key);
    const vColor = key === 'plasma_crystal' ? 0xc084fc : (key === 'titanium' ? 0x7dd3fc : 0xfbbf24);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: oreSkin.map,
      bumpMap: oreSkin.bumpMap,
      bumpScale: 0.5,
      emissive: vColor,
      emissiveMap: oreSkin.emissiveMap,
      emissiveIntensity: 1.4,
      roughness: 0.25,
      metalness: 0.8,
    });
    this._asteroidOreCrystalMats.set(key, mat);
    return mat;
  }

  /** Lazily caches a vertex-colored crystal material used when an asteroid carries >2 ore types. */
  _getAsteroidOreVertexMaterial() {
    if (this._asteroidOreVertexMat) return this._asteroidOreVertexMat;
    const oreSkin = getOreCrystalSkinBitmaps('titanium');
    this._asteroidOreVertexMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: oreSkin.map,
      bumpMap: oreSkin.bumpMap,
      bumpScale: 0.5,
      emissive: 0xe2e8f0,
      emissiveMap: oreSkin.emissiveMap,
      emissiveIntensity: 1.1,
      roughness: 0.25,
      metalness: 0.8,
    });
    return this._asteroidOreVertexMat;
  }

  /** Lazily caches the shared glowing fissure material for all asteroid ore veins. */
  _getAsteroidFissureMaterial() {
    if (this._asteroidFissureMat) return this._asteroidFissureMat;
    const oreSkin = getOreCrystalSkinBitmaps('gold');
    this._asteroidFissureMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: oreSkin.map,
      emissive: 0xfbbf24,
      emissiveMap: oreSkin.emissiveMap,
      emissiveIntensity: 0.9,
    });
    return this._asteroidFissureMat;
  }

  /** Removes an asteroid mesh and disposes its per-asteroid geometries and root material (shared crystal/fissure materials stay cached). */
  _disposeAsteroidMesh(mesh) {
    if (!mesh) return;
    this.scene?.remove(mesh);
    mesh.geometry?.dispose?.();
    mesh.material?.dispose?.();
    if (Array.isArray(mesh.children)) {
      for (const child of mesh.children) {
        child.geometry?.dispose?.();
      }
    }
  }

  /**
   * Syncs medium-chunk asteroid fragment meshes (one per Voronoi fracture cell).
   * @param {Array<object>} fragments snapshot.sector.asteroidFragments
   */
  syncAsteroidFragments3D(fragments = []) {
    if (!this.fragmentMeshes) this.fragmentMeshes = new Map();
    if (!this._fragGeoCache) this._fragGeoCache = new Map();
    if (!this._fractureCellsCache) this._fractureCellsCache = new Map();
    const active = new Set();
    const usedGeoKeys = new Set();

    for (const frag of (fragments || [])) {
      if (!frag || frag.destroyed || frag.id === undefined) continue;
      const shapeSeed = typeof frag.shapeSeed === 'number' ? frag.shapeSeed : hashStr(String(frag.parentId ?? frag.id));
      const parentRadius = frag.parentRadius || 100;
      const shapeKey = `${shapeSeed}:${parentRadius}`;
      const geoKey = `${shapeKey}:${frag.cellIndex}`;
      let cells = this._fractureCellsCache.get(shapeKey);
      if (!cells) {
        cells = computeFractureCells(shapeSeed, parentRadius);
        this._fractureCellsCache.set(shapeKey, cells);
      }
      if (!cells.cells[frag.cellIndex]) continue;
      active.add(frag.id);
      usedGeoKeys.add(geoKey);

      let mesh = this.fragmentMeshes.get(frag.id);
      if (mesh && mesh.userData.geoKey !== geoKey) {
        this._disposeFragmentMesh(mesh);
        this.fragmentMeshes.delete(frag.id);
        mesh = null;
      }
      if (!mesh) {
        let geo = this._fragGeoCache.get(geoKey);
        if (!geo) {
          geo = buildFragmentGeometry3D(shapeSeed, parentRadius, cells, frag.cellIndex);
          this._fragGeoCache.set(geoKey, geo);
        }
        const astSkin = getAsteroidSkinBitmaps(buildAsteroidShape(shapeSeed).skinVariant);
        const outer = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          map: astSkin.map,
          bumpMap: astSkin.bumpMap,
          bumpScale: 1.85,
          roughnessMap: astSkin.roughnessMap,
          roughness: 0.9,
          metalness: 0.15,
          flatShading: false,
        });
        const inSkin = getFractureInteriorSkinBitmaps();
        const inner = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          map: inSkin.map,
          bumpMap: inSkin.bumpMap,
          bumpScale: 1.4,
          roughnessMap: inSkin.roughnessMap,
          roughness: 0.95,
          metalness: 0.1,
          emissive: 0xffffff,
          emissiveMap: inSkin.emissiveMap,
          emissiveIntensity: 1.6,
        });
        mesh = new THREE.Mesh(geo, [outer, inner]);
        mesh.userData.id = frag.id;
        mesh.userData.geoKey = geoKey;
        mesh.userData.sharedGeometry = true;
        this.fragmentMeshes.set(frag.id, mesh);
        this.scene.add(mesh);
      }

      const p = frag.pos || { x: 0, y: 0, z: 0 };
      mesh.position.set(p.x, -p.y, p.z);
      const age = frag.age || 0;
      const e = asteroidEulerAt(shapeSeed, frag.breakTime || 0);
      const qBase = new THREE.Quaternion().setFromEuler(new THREE.Euler(e.x, e.y, e.z, 'XYZ'));
      if (frag.parentSpinQ) {
        // Parent asteroid's server-driven orientation: qSpin * parentSpinQ * qBase (A14).
        const ps = frag.parentSpinQ;
        qBase.premultiply(new THREE.Quaternion(ps.x, ps.y, ps.z, ps.w));
      }
      const ax = frag.spinAxis || { x: 0, y: 0, z: 1 };
      const axis = new THREE.Vector3(ax.x, ax.y, ax.z);
      if (axis.lengthSq() > 1e-12) {
        axis.normalize();
        const qSpin = new THREE.Quaternion().setFromAxisAngle(axis, (frag.spinRate || 0) * age);
        mesh.quaternion.copy(qSpin.multiply(qBase));
      } else {
        mesh.quaternion.copy(qBase);
      }
      const innerMat = Array.isArray(mesh.material) ? mesh.material[1] : null;
      if (innerMat) innerMat.emissiveIntensity = 1.6 * Math.max(0, 1 - age / 2.0);
    }

    for (const [id, mesh] of this.fragmentMeshes.entries()) {
      if (!active.has(id)) {
        this._disposeFragmentMesh(mesh);
        this.fragmentMeshes.delete(id);
      }
    }
    for (const [key, geo] of this._fragGeoCache.entries()) {
      if (!usedGeoKeys.has(key)) {
        geo.dispose();
        this._fragGeoCache.delete(key);
      }
    }
  }

  /** Removes a fragment mesh and disposes its materials (never the shared cached textures or geometry). */
  _disposeFragmentMesh(mesh) {
    this.scene.remove(mesh);
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) m?.dispose?.();
  }

  /**
   * Syncs 3D Black Hole Singularities: black event horizon, camera-facing photon ring/lensing billboard,
   * stacked-annulus Keplerian accretion disk (natural blackbody palette, Doppler beaming) & faint polar jets.
   */
  syncGravityWells3D(wells = [], dt = 0.016) {
    if (!wells) return;

    for (let w = 0; w < wells.length; w++) {
      const well = wells[w];
      const id = `well_${w}`;
      const horizon = well.eventHorizonRadius || 87.5;
      let mesh = this.wellMeshes.get(id);

      if (!mesh || mesh.userData.horizon !== horizon) {
        if (mesh) {
          this.scene.remove(mesh);
          // Per-well geometries/materials only; material.dispose() never touches the shared cached textures.
          mesh.traverse((o) => { o.geometry?.dispose?.(); o.material?.dispose?.(); });
        }
        mesh = new THREE.Group();
        mesh.userData.horizon = horizon;

        // 1. Black event horizon sphere
        const horizonMesh = new THREE.Mesh(
          new THREE.SphereGeometry(horizon, 32, 32),
          new THREE.MeshBasicMaterial({ color: 0x000000 })
        );
        mesh.add(horizonMesh);

        // 2. Camera-facing photon ring + lensed far-side halo (billboard, oriented each frame)
        const photonRing = createBlackHolePhotonRing(horizon);
        mesh.add(photonRing);
        mesh.userData.photonRing = photonRing;

        // 3. Natural accretion disk: stacked soft annuli (tilted PI/3), Keplerian shader swirl
        const diskTex = getAccretionDiskSkinBitmap();
        const jetTex = getPlumePlasmaSkinBitmap();
        const accretionDisk = createBlackHoleAccretionDisk(horizon, diskTex, (w * 13.7) % 97);
        mesh.add(accretionDisk);
        mesh.userData.accretionDisk = accretionDisk;

        // 4. Faint relativistic polar jets (+Z and -Z)
        const jetNorth = createBlackHoleJet(horizon, 1, jetTex);
        const jetSouth = createBlackHoleJet(horizon, -1, jetTex);
        mesh.add(jetNorth);
        mesh.add(jetSouth);
        mesh.userData.jets = [jetNorth, jetSouth];

        // 5. Wormhole vortex flare (camera-facing additive spiral disk, hidden while idle)
        const vortexMat = new THREE.ShaderMaterial({
          uniforms: { uTime: { value: 0 }, uIntensity: { value: 0 } },
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
          fragmentShader: `
            precision highp float;
            uniform float uTime;
            uniform float uIntensity;
            varying vec2 vUv;
            float h3(vec3 p) {
              p = fract(p * 0.3183099 + 0.1);
              p *= 17.0;
              return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
            }
            float vn(vec3 x) {
              vec3 i = floor(x);
              vec3 f = fract(x);
              f = f * f * (3.0 - 2.0 * f);
              return mix(
                mix(mix(h3(i), h3(i + vec3(1.0, 0.0, 0.0)), f.x), mix(h3(i + vec3(0.0, 1.0, 0.0)), h3(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
                mix(mix(h3(i + vec3(0.0, 0.0, 1.0)), h3(i + vec3(1.0, 0.0, 1.0)), f.x), mix(h3(i + vec3(0.0, 1.0, 1.0)), h3(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
                f.z);
            }
            float fb(vec3 p) {
              return 0.55 * vn(p) + 0.3 * vn(p * 2.1 + 3.7) + 0.15 * vn(p * 4.3 + 9.1);
            }
            void main() {
              vec2 p = vUv * 2.0 - 1.0;
              float r = length(p);
              float a = atan(p.y, p.x);
              float tw = a + 5.5 * (1.0 - r) + log(r + 0.04) * 1.6 - uTime * 1.3;
              vec3 q = vec3(cos(tw) * 1.7, sin(tw) * 1.7, r * 4.5 - uTime * 1.1);
              float n = fb(q);
              float w = fb(q * 0.8 + vec3(n * 2.0, 4.0, uTime * 0.2));
              float c = smoothstep(0.30, 0.75, n);
              float ridge = pow(1.0 - abs(2.0 * w - 1.0), 8.0);
              vec3 blue = vec3(0.08, 0.30, 0.95);
              vec3 cyan = vec3(0.35, 0.90, 1.0);
              vec3 amber = vec3(1.0, 0.50, 0.08);
              vec3 col = mix(blue, cyan, smoothstep(0.5, 0.85, n)) * c * 1.5 + amber * ridge * 1.3 * (0.3 + 0.7 * c);
              float fade = (1.0 - smoothstep(0.55, 1.0, r)) * smoothstep(0.04, 0.2, r);
              float core = exp(-r * 9.0) * 1.2;
              col += vec3(0.7, 0.85, 1.0) * core;
              float alpha = (fade * (0.2 + 0.8 * c + ridge * 0.5) + core) * uIntensity;
              gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
            }
          `,
        });
        const vortex = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), vortexMat);
        vortex.scale.set(horizon * 24, horizon * 24, 1);
        vortex.visible = false;
        vortex.frustumCulled = false;
        mesh.add(vortex);
        mesh.userData.vortex = vortex;

        this.wellMeshes.set(id, mesh);
        this.scene.add(mesh);
      }

      mesh.userData.wellId = well.id !== undefined ? well.id : w;
      mesh.position.set(well.pos?.x ?? well.x ?? 0, -(well.pos?.y ?? well.y ?? 0), well.pos?.z ?? well.z ?? 0);
      const bhTime = (mesh.userData.bhTime || 0) + (Number.isFinite(dt) ? dt : 0);
      mesh.userData.bhTime = bhTime;
      const disk = mesh.userData.accretionDisk;
      if (disk) {
        const mats = disk.userData?.diskMaterials;
        if (mats) for (const m of mats) m.uniforms.uTime.value = bhTime;
        // Swirl comes from the shader; only a very slow bulk rotation here.
        disk.rotation.z -= dt * 0.02;
      }
      const ring = mesh.userData.photonRing;
      if (ring) {
        if (ring.material?.uniforms?.uTime) ring.material.uniforms.uTime.value = bhTime;
        if (this.camera3d) ring.quaternion.copy(this.camera3d.quaternion);
      }
      const jets = mesh.userData.jets;
      if (jets) for (const j of jets) if (j.material?.uniforms?.uTime) j.material.uniforms.uTime.value = bhTime;
    }
  }

  /**
   * Builds one ion nebula group: 25 billboard puffs (1 central core + 24 distributed, each tied to its
   * nearest storm cell with neighbor-varied variants & orientations) and a pool of camera-facing
   * lightning ribbon meshes. Shared cached textures are referenced, never owned.
   */
  _buildNebulaGroup(neb, key) {
    const group = new THREE.Group();
    const radius = neb.radius || 500;
    const rng = createPrng(hashStr(String(neb.id ?? key)));
    group.userData.key = key;
    group.userData.radius = radius;
    group.userData.nebulaId = neb.id ?? key;

    // Virtual storm cells (no visible sprites): lightning kicks and flash timing only
    const cells = [];
    for (let i = 0; i < 10; i++) {
      const p = this._nebulaRandPoint(rng, radius, [0, 0, 0]);
      cells.push({ x: p[0], y: p[1], z: p[2], kick: 0 });
    }
    group.userData.cells = cells;

    // 25 billboard puffs (1 central core + 24 distributed), each assigned to its nearest storm cell
    const palette = [0x38bdf8, 0x6366f1, 0x8b5cf6, 0x22d3ee];
    const puffSpecs = [
      { pos: [0, 0, 0], scale: radius * 1.45, color: 0x38bdf8, opacity: 0.28, isCore: true },
    ];
    for (let i = 0; i < 24; i++) {
      const color = palette[Math.floor(rng() * palette.length)];
      const opacity = 0.18 + rng() * 0.17;
      const p = this._nebulaRandPoint(rng, radius * 1.06, [0, 0, 0]);
      const scale = radius * (0.35 + rng() * 0.45) * 1.6;
      puffSpecs.push({ pos: [p[0], p[1], p[2]], scale, color, opacity, isCore: false });
    }
    const appearances = assignNebulaPuffAppearances(puffSpecs.map((s) => s.pos), rng, 4);
    const puffs = [];
    for (let i = 0; i < puffSpecs.length; i++) {
      const spec = puffSpecs[i];
      const app = appearances[i];
      const mat = new THREE.SpriteMaterial({
        map: getNebulaPuffSpriteBitmaps(app.variant).map,
        color: spec.color,
        transparent: true,
        opacity: spec.opacity,
        depthWrite: false,
        blending: THREE.NormalBlending,
        rotation: app.rotation,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.position.set(spec.pos[0], spec.pos[1], spec.pos[2]);
      sprite.scale.setScalar(spec.scale);
      let cell = 0, bd = Infinity;
      for (let c = 0; c < cells.length; c++) {
        const d = Math.hypot(cells[c].x - spec.pos[0], cells[c].y - spec.pos[1], cells[c].z - spec.pos[2]);
        if (d < bd) { bd = d; cell = c; }
      }
      puffs.push({
        sprite,
        cell,
        lit: 0,
        baseOpacity: spec.opacity,
        baseColor: new THREE.Color(spec.color),
        isCore: spec.isCore,
        variant: app.variant,
        baseRotation: app.rotation,
        wobbleSpeed: 0.18 + rng() * 0.24,
        wobbleAmp: 0.10,
        wobbleDir: rng() < 0.5 ? 1 : -1,
      });
      group.add(sprite);
    }
    group.userData.puffs = puffs;
    group.userData.swirlRate = (rng() < 0.5 ? 1 : -1) * (0.025 + rng() * 0.02);
    group.userData.swirlAge = 0;

    // Pooled lightning ribbons (geometry buffers updated in place)
    const index = new Uint16Array(NEBULA_RIBBON_INDICES);
    const bolts = [];
    const makeRibbon = (color) => {
      const geo = new THREE.BufferGeometry();
      const attr = new THREE.BufferAttribute(new Float32Array(NEBULA_RIBBON_VERTS * 3), 3);
      attr.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('position', attr);
      geo.setIndex(new THREE.BufferAttribute(index, 1));
      geo.setDrawRange(0, 0);
      const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
        color, transparent: true, opacity: 0, blending: THREE.AdditiveBlending,
        depthWrite: false, side: THREE.DoubleSide,
      }));
      mesh.frustumCulled = false;
      mesh.visible = false;
      group.add(mesh);
      return { geo, attr, mesh };
    };
    for (let i = 0; i < NEBULA_BOLT_POOL; i++) {
      const glow = makeRibbon(0x818cf8);
      const core = makeRibbon(0xf0f9ff);
      bolts.push({
        core: core.mesh, glow: glow.mesh, coreGeo: core.geo, glowGeo: glow.geo,
        coreAttr: core.attr, glowAttr: glow.attr,
        active: false, age: 0, life: 0.1, strobes: 2, strobeIdx: -1,
        a: [0, 0, 0], b: [0, 0, 0], mid: [0, 0, 0], intensity: 1,
        mainPts: new Float32Array(NEBULA_BOLT_PTS * 3),
        branchPts: new Float32Array(3 * NEBULA_BRANCH_PTS * 3), branchCount: 0,
        pointCount: 0, pathLength: 0, straight: 0, coreWidth: 0, indexCount: 0,
      });
    }
    group.userData.bolts = bolts;
    group.userData.boltRng = createPrng(hashStr(`bolt${key}`));
    group.userData.boltAcc = 0;
    group.userData.sinceSurge = Infinity;
    group.userData.forceFlash = 0;
    group.userData.flare = 0;
    return group;
  }

  _disposeNebulaGroup(group) {
    if (!group) return;
    this.scene.remove(group);
    group.traverse((o) => {
      if (o.isSprite) {
        o.material?.dispose();
      } else if (o.geometry) {
        o.geometry.dispose();
        o.material?.dispose();
      }
    });
  }

  /** Generates a fresh jagged path (main + 1-3 branches) for a bolt. Ribbon geometry is built per frame. */
  _regenerateNebulaBolt(group, bolt) {
    const rng = group.userData.boltRng;
    const mp = bolt.mainPts;
    bolt.pointCount = generateNebulaBoltPath(mp, bolt.a, bolt.b, rng);
    let pl = 0;
    for (let i = 1; i < bolt.pointCount; i++) {
      pl += Math.hypot(mp[i * 3] - mp[i * 3 - 3], mp[i * 3 + 1] - mp[i * 3 - 2], mp[i * 3 + 2] - mp[i * 3 - 1]);
    }
    bolt.pathLength = pl;
    bolt.straight = Math.hypot(bolt.b[0] - bolt.a[0], bolt.b[1] - bolt.a[1], bolt.b[2] - bolt.a[2]);

    // 1-3 forking side branches: shorter, angled away from the main bolt
    const nb = 1 + Math.floor(rng() * 3);
    bolt.branchCount = nb;
    const tmp = this._nebulaBranchScratch || (this._nebulaBranchScratch = new Float32Array(NEBULA_BRANCH_PTS * 3));
    for (let k = 0; k < nb; k++) {
      const idx = 8 + Math.floor(rng() * (bolt.pointCount - 16));
      const tx = mp[(idx + 1) * 3] - mp[(idx - 1) * 3];
      const ty = mp[(idx + 1) * 3 + 1] - mp[(idx - 1) * 3 + 1];
      const tz = mp[(idx + 1) * 3 + 2] - mp[(idx - 1) * 3 + 2];
      const tl = Math.hypot(tx, ty, tz) || 1;
      const len = bolt.straight * (0.15 + 0.25 * rng());
      const ex = mp[idx * 3] + (tx / tl) * len * 0.4 + (rng() - 0.5) * len * 1.6;
      const ey = mp[idx * 3 + 1] + (ty / tl) * len * 0.4 + (rng() - 0.5) * len * 1.6;
      const ez = mp[idx * 3 + 2] + (tz / tl) * len * 0.4 + (rng() - 0.5) * len * 1.0;
      generateNebulaBoltPath(tmp, [mp[idx * 3], mp[idx * 3 + 1], mp[idx * 3 + 2]], [ex, ey, ez], rng, NEBULA_BRANCH_LEVELS);
      bolt.branchPts.set(tmp, k * NEBULA_BRANCH_PTS * 3);
    }
  }

  /**
   * Writes a camera-facing ribbon (vertex pairs expanded perpendicular to segment and view direction)
   * for one polyline into positions/indices. Returns updated { v, i } cursors.
   */
  _writeRibbon(pos, idx, cur, pts, base, count, width, cam) {
    const half = width / 2;
    const v0 = cur.v;
    for (let k = 0; k < count; k++) {
      const o = base + k * 3;
      const p0 = base + Math.max(0, k - 1) * 3, p1 = base + Math.min(count - 1, k + 1) * 3;
      let dx = pts[p1] - pts[p0], dy = pts[p1 + 1] - pts[p0 + 1], dz = pts[p1 + 2] - pts[p0 + 2];
      const vx = cam[0] - pts[o], vy = cam[1] - pts[o + 1], vz = cam[2] - pts[o + 2];
      let nx = dy * vz - dz * vy, ny = dz * vx - dx * vz, nz = dx * vy - dy * vx;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx = (nx / nl) * half; ny = (ny / nl) * half; nz = (nz / nl) * half;
      const w = (cur.v) * 3;
      pos[w] = pts[o] - nx; pos[w + 1] = pts[o + 1] - ny; pos[w + 2] = pts[o + 2] - nz;
      pos[w + 3] = pts[o] + nx; pos[w + 4] = pts[o + 1] + ny; pos[w + 5] = pts[o + 2] + nz;
      cur.v += 2;
    }
    for (let k = 0; k < count - 1; k++) {
      const a = v0 + k * 2;
      const q = cur.i;
      idx[q] = a; idx[q + 1] = a + 1; idx[q + 2] = a + 2;
      idx[q + 3] = a + 1; idx[q + 4] = a + 3; idx[q + 5] = a + 2;
      cur.i += 6;
    }
  }

  /** Rebuilds an active bolt's core and glow ribbons for the current camera. */
  _buildNebulaBoltRibbons(group, bolt) {
    const r = group.userData.radius;
    const cp = this.camera3d?.position;
    const cam = cp ? [cp.x - group.position.x, cp.y - group.position.y, cp.z - group.position.z] : [0, 0, 1e4];
    const dist = Math.hypot(cam[0] - bolt.mid[0], cam[1] - bolt.mid[1], cam[2] - bolt.mid[2]);
    const coreW = Math.max(0.006 * r, dist * 0.0025);
    bolt.coreWidth = coreW;
    const sets = [
      { attr: bolt.coreAttr, geo: bolt.coreGeo, w: coreW },
      { attr: bolt.glowAttr, geo: bolt.glowGeo, w: coreW * 3.5 },
    ];
    for (const set of sets) {
      const cur = { v: 0, i: 0 };
      const idx = set.geo.index.array;
      this._writeRibbon(set.attr.array, idx, cur, bolt.mainPts, 0, bolt.pointCount, set.w, cam);
      for (let k = 0; k < bolt.branchCount; k++) {
        this._writeRibbon(set.attr.array, idx, cur, bolt.branchPts, k * NEBULA_BRANCH_PTS * 3, NEBULA_BRANCH_PTS, set.w * 0.6, cam);
      }
      set.attr.needsUpdate = true;
      set.geo.index.needsUpdate = true;
      set.geo.setDrawRange(0, cur.i);
      bolt.indexCount = cur.i;
    }
  }

  _nebulaRandPoint(rng, radius, out) {
    const u = rng() * 2 - 1, th = rng() * Math.PI * 2, rr = Math.cbrt(rng()) * 0.8 * radius;
    const sq = Math.sqrt(Math.max(0, 1 - u * u));
    out[0] = rr * sq * Math.cos(th); out[1] = rr * sq * Math.sin(th); out[2] = rr * u * 0.6;
    return out;
  }

  /**
   * Activates a pooled bolt. kind 'long' spans 0.6-1.8 r through the cloud; 'short' hops near a storm cell.
   * @returns {boolean} false when the pool is exhausted
   */
  _spawnNebulaBolt(group, kind) {
    const ud = group.userData;
    const bolt = ud.bolts.find((b) => !b.active);
    if (!bolt) return false;
    const rng = ud.boltRng;
    const r = ud.radius;
    if (kind === 'long') {
      for (let tries = 0; tries < 10; tries++) {
        this._nebulaRandPoint(rng, r, bolt.a);
        const th = rng() * Math.PI * 2, u = (rng() * 2 - 1) * 0.6;
        const sq = Math.sqrt(1 - u * u);
        const len = r * (0.6 + 1.2 * rng());
        bolt.b[0] = bolt.a[0] + Math.cos(th) * sq * len;
        bolt.b[1] = bolt.a[1] + Math.sin(th) * sq * len;
        bolt.b[2] = bolt.a[2] + u * len * 0.6;
        const en = Math.hypot(bolt.b[0], bolt.b[1], bolt.b[2] / 0.6);
        if (en <= 1.0 * r) break;
      }
    } else {
      const cell = ud.cells[Math.floor(rng() * ud.cells.length)];
      bolt.a[0] = cell.x; bolt.a[1] = cell.y; bolt.a[2] = cell.z;
      const ang = rng() * Math.PI * 2, d = r * (0.25 + 0.35 * rng());
      bolt.b[0] = bolt.a[0] + Math.cos(ang) * d; bolt.b[1] = bolt.a[1] + Math.sin(ang) * d; bolt.b[2] = bolt.a[2] + (rng() - 0.5) * d * 0.6;
      cell.kick = 1;
    }
    bolt.mid[0] = (bolt.a[0] + bolt.b[0]) / 2; bolt.mid[1] = (bolt.a[1] + bolt.b[1]) / 2; bolt.mid[2] = (bolt.a[2] + bolt.b[2]) / 2;
    bolt.active = true;
    bolt.age = 0;
    bolt.life = 0.06 + rng() * 0.12;
    bolt.strobes = 2 + Math.floor(rng() * 2);
    bolt.strobeIdx = -1;
    bolt.intensity = kind === 'long' ? 0.9 + 0.1 * rng() : 0.55 + 0.35 * rng();
    bolt.core.visible = true;
    bolt.glow.visible = true;
    // Light up the puffs around the bolt's midpoint (cloud lit from inside)
    for (const p of ud.puffs) {
      const d = Math.hypot(p.sprite.position.x - bolt.mid[0], p.sprite.position.y - bolt.mid[1], p.sprite.position.z - bolt.mid[2]);
      if (d < 0.55 * r) p.lit = Math.max(p.lit, bolt.intensity * (1 - d / (0.55 * r)));
    }
    const len = Math.hypot(bolt.a[0] - bolt.b[0], bolt.a[1] - bolt.b[1], bolt.a[2] - bolt.b[2]);
    this.nebulaBoltStrikes++;
    this.recentNebulaStrikes.push({
      nebulaId: ud.nebulaId, t: this.animTime, length: len,
      intensity: Math.min(1, bolt.intensity * (0.3 + 0.7 * len / (1.8 * r))),
    });
    if (this.recentNebulaStrikes.length > 32) this.recentNebulaStrikes.shift();
    return true;
  }

  /** Advances active bolts and rebuilds their ribbons; returns the number still active. */
  _updateNebulaBolts(group, dt) {
    const ud = group.userData;
    let active = 0;
    for (const bolt of ud.bolts) {
      if (!bolt.active) continue;
      bolt.age += dt;
      if (bolt.age >= bolt.life) {
        bolt.active = false;
        bolt.core.visible = false;
        bolt.glow.visible = false;
        bolt.core.material.opacity = 0;
        bolt.glow.material.opacity = 0;
        bolt.coreGeo.setDrawRange(0, 0);
        bolt.glowGeo.setDrawRange(0, 0);
        continue;
      }
      active++;
      const phase = (bolt.age / bolt.life) * bolt.strobes;
      const idx = Math.floor(phase);
      if (idx !== bolt.strobeIdx) {
        bolt.strobeIdx = idx;
        this._regenerateNebulaBolt(group, bolt);
      }
      this._buildNebulaBoltRibbons(group, bolt);
      const s = phase - idx;
      const k = bolt.intensity * Math.pow(1 - s, 1.5) * (0.75 + 0.25 * ud.boltRng());
      bolt.core.material.opacity = Math.min(1, k);
      bolt.glow.material.opacity = Math.min(1, k * 0.35);
    }
    return active;
  }

  _disposeNebulaPulse(p) {
    this.scene?.remove(p.mesh);
    p.mesh.material?.dispose();
  }

  _spawnNebulaPulse(group, radius) {
    if (!this.nebulaPulses) this.nebulaPulses = [];
    if (!this._nebulaPulseGeo) this._nebulaPulseGeo = new THREE.SphereGeometry(1, 32, 16);
    if (this.nebulaPulses.length >= 6) this._disposeNebulaPulse(this.nebulaPulses.shift());
    const mesh = new THREE.Mesh(
      this._nebulaPulseGeo,
      new THREE.MeshBasicMaterial({
        color: 0x7dd3fc,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    mesh.position.copy(group.position);
    mesh.scale.setScalar(radius * 0.3);
    this.scene.add(mesh);
    this.nebulaPulses.push({ mesh, age: 0, life: 0.9, radius });
    group.userData.forceFlash = 0.25;
    group.userData.flare = 1;
    group.userData.sinceSurge = 0;
    for (let i = 0; i < this._fxCount(20, 6); i++) this._spawnNebulaBolt(group, 'long');
  }

  /**
   * Syncs 3D Ion Storm Nebulae: layered cloud puffs, filaments, storm-cell flashes, and surge pulses.
   */
  syncNebulae3D(nebulae = [], dt = 0.016) {
    if (!nebulae) return;
    if (!this._nebulaSurgeSeen) this._nebulaSurgeSeen = new Map();
    const t = this.animTime;

    for (let n = 0; n < nebulae.length; n++) {
      const neb = nebulae[n];
      const id = neb.id || `neb_${n}`;
      const radius = neb.radius || 500;
      const key = `${id}:${radius}`;
      let group = this.nebulaMeshes.get(id);

      if (group && group.userData.key !== key) {
        this._disposeNebulaGroup(group);
        group = null;
      }
      if (!group) {
        group = this._buildNebulaGroup({ ...neb, id }, key);
        this.nebulaMeshes.set(id, group);
        this.scene.add(group);
      }

      group.position.set(neb.pos?.x ?? neb.x ?? 0, -(neb.pos?.y ?? neb.y ?? 0), neb.pos?.z ?? neb.z ?? 0);

      // Surge pulse (state-driven)
      const count = neb.surgeCount;
      if (typeof count === 'number') {
        const seen = this._nebulaSurgeSeen.get(id);
        if (seen !== undefined && count > seen) this._spawnNebulaPulse(group, radius);
        this._nebulaSurgeSeen.set(id, count);
      }

      const ud = group.userData;
      const warn = getNebulaSurgeWarning(neb);
      ud.forceFlash = Math.max(0, ud.forceFlash - dt);
      ud.flare = Math.max(0, ud.flare - dt / 0.6);
      const boost = 1 + 0.6 * warn + 1.2 * ud.flare;
      ud.sinceSurge += dt;
      ud.boltAcc += getNebulaBoltRate(warn, ud.sinceSurge) * dt * Math.max(0.35, this.fxScale ?? 1);
      while (ud.boltAcc >= 1) {
        ud.boltAcc -= 1;
        if (!this._spawnNebulaBolt(group, ud.sinceSurge < 1.8 || ud.boltRng() < 0.15 ? 'long' : 'short')) { ud.boltAcc = 0; break; }
      }
      const activeBolts = this._updateNebulaBolts(group, dt);
      const lit = Math.min(1, activeBolts / 8);
      const forced = ud.forceFlash > 0;

      ud.swirlAge = (ud.swirlAge || 0) + dt;
      const swirlOffset = ud.swirlAge * (ud.swirlRate || 0);
      const cellFlash = ud.cells.map((c, i) => {
        c.kick = Math.max(0, c.kick - dt / 0.15);
        return forced ? 1 : Math.max(computeNebulaCellFlash(i, t, warn), c.kick);
      });
      // FX budget: the core puff (index 0) always shows; distributed puffs past the budget are hidden.
      const keepPuffs = this._fxCount(24, 6);
      for (let j = 0; j < ud.puffs.length; j++) {
        const p = ud.puffs[j];
        p.sprite.material.rotation = p.baseRotation + swirlOffset + Math.sin(ud.swirlAge * p.wobbleSpeed) * p.wobbleAmp * p.wobbleDir;
        p.lit = Math.max(0, p.lit - dt / 0.18);
        p.sprite.visible = p.isCore || j <= keepPuffs;
        if (!p.sprite.visible) continue;
        const f = Math.min(1, Math.max(cellFlash[p.cell], p.lit));
        p.sprite.material.opacity = Math.min(0.7, p.baseOpacity * boost * (1 + f) + (p.isCore ? 0.08 * lit : 0));
        p.sprite.material.color.copy(p.baseColor)
          .lerp(NEBULA_WHITE_CYAN, Math.min(1, 0.35 * warn + 0.4 * ud.flare + 0.85 * f));
      }
    }

    // Advance surge pulse shells
    if (this.nebulaPulses && this.nebulaPulses.length) {
      for (const p of this.nebulaPulses) {
        p.age += dt;
        const f = Math.min(1, p.age / p.life);
        const ease = 1 - (1 - f) * (1 - f);
        p.mesh.scale.setScalar(p.radius * (0.3 + 0.9 * ease));
        p.mesh.material.opacity = 0.9 * (1 - ease);
      }
      this.nebulaPulses = this.nebulaPulses.filter((p) => {
        if (p.age >= p.life) { this._disposeNebulaPulse(p); return false; }
        return true;
      });
    }
  }

  /**
   * Syncs 3D Debris Chunks with stale chunk pruning.
   */
  syncDebrisAndMines3D(sector = {}, ships = {}, dt = 0.016) {
    // Handle either sector object or direct debrisChunks array
    // debrisChunks holds only field chunks; dynamic chunks (incl. rock bits) are in dynamicDebrisChunks.
    const chunks = Array.isArray(sector)
      ? sector
      : [...(sector.debrisChunks || []), ...(sector.dynamicDebrisChunks || [])];

    let hasRockChunk = false;
    let hasFieldChunk = false;
    for (let c = 0; c < chunks.length; c++) {
      if (chunks[c]?.kind === 'rock') hasRockChunk = true;
      else hasFieldChunk = true;
      if (hasRockChunk && hasFieldChunk) break;
    }
    const rockInst = (this._rockBitInstancedMesh || hasRockChunk) ? this._ensureRockBitInstancedMesh() : null;
    const { girderInst, armorInst, strutInst } = (this._debrisGirderInstanced || hasFieldChunk)
      ? this._ensureDebrisInstancedMeshes()
      : { girderInst: null, armorInst: null, strutInst: null };

    if (!this._debrisScratchPos) this._debrisScratchPos = new THREE.Vector3();
    if (!this._debrisScratchQuat) this._debrisScratchQuat = new THREE.Quaternion();
    if (!this._debrisScratchScale) this._debrisScratchScale = new THREE.Vector3();
    if (!this._debrisScratchMatA) this._debrisScratchMatA = new THREE.Matrix4();
    if (!this._debrisScratchMatB) this._debrisScratchMatB = new THREE.Matrix4();
    if (!this._debrisScratchColor) this._debrisScratchColor = new THREE.Color();

    const activeChunkIds = new Set();
    let rockIdx = 0;
    let debIdx = 0;

    for (let c = 0; c < chunks.length; c++) {
      const chunk = chunks[c];
      const id = chunk.id || (chunk.pos ? `chunk_${chunk.pos.x}_${chunk.pos.y}` : `chunk_${c}`);
      activeChunkIds.add(id);
      let carrier = this.debrisMeshes.get(id);

      if (chunk.kind === 'rock') {
        const radius = chunk.radius || 10;
        if (!carrier) {
          const seed = hashStr(String(id));
          const rng = createPrng(seed);
          carrier = new THREE.Object3D();
          carrier.userData.rock = true;
          carrier.userData.id = id;
          carrier.userData.radius = radius;
          const shade = 0.8 + rng() * 0.2;
          carrier.userData.shade = shade;
          carrier.userData.ttlFade = 1;
          carrier.rotation.set(rng() * Math.PI, rng() * Math.PI, rng() * Math.PI);
          this.debrisMeshes.set(id, carrier);
        }
        carrier.userData.radius = radius;
        carrier.position.set(chunk.pos?.x ?? chunk.x ?? 0, -(chunk.pos?.y ?? chunk.y ?? 0), chunk.pos?.z ?? chunk.z ?? 0);
        carrier.rotation.x += dt * 0.5;
        carrier.rotation.y += dt * 0.3;
        if (typeof chunk.omega === 'number') carrier.rotation.z += dt * chunk.omega;

        let ttlFade = 1;
        let scaleFactor = 1;
        if (typeof chunk.ttl === 'number' && chunk.ttl <= ROCK_BIT_FADE_SEC) {
          ttlFade = Math.max(0, chunk.ttl / ROCK_BIT_FADE_SEC);
          scaleFactor = Math.max(0.05, ttlFade);
        }
        carrier.scale.setScalar(scaleFactor);
        carrier.userData.ttlFade = ttlFade;

        if (rockInst && rockIdx < ROCK_BIT_INSTANCED_CAPACITY) {
          this._debrisScratchQuat.setFromEuler(carrier.rotation);
          this._debrisScratchScale.setScalar(radius * scaleFactor);
          this._debrisScratchMatA.compose(carrier.position, this._debrisScratchQuat, this._debrisScratchScale);
          rockInst.setMatrixAt(rockIdx, this._debrisScratchMatA);
          const tone = (carrier.userData.shade ?? 0.9) * (0.35 + 0.65 * ttlFade);
          this._debrisScratchColor.setRGB(tone * 0.89, tone * 0.91, tone * 0.94);
          rockInst.setColorAt(rockIdx, this._debrisScratchColor);
          rockIdx++;
        }
        continue;
      }

      if (!carrier) {
        const cr = chunk.radius || 10;
        const group = new THREE.Group();
        group.name = `debris_${id}`;

        const dSeed = hashStr(String(id));
        const dRng = createPrng(dSeed);
        const eul = new THREE.Euler();
        const quat = new THREE.Quaternion();
        const pos = new THREE.Vector3();
        const scl = new THREE.Vector3();

        // 1. Twisted structural girder/hull plate (unit BoxGeometry scaled to cr * (1.6, 0.45, 0.25))
        pos.set(0, 0, 0);
        eul.set((dRng() - 0.5) * 0.6, (dRng() - 0.5) * 0.6, (dRng() - 0.5) * 0.6);
        quat.setFromEuler(eul);
        scl.set(cr * 1.6, cr * 0.45, cr * 0.25);
        const girderMat4 = new THREE.Matrix4().compose(pos, quat, scl);

        // 2. Angled armor fragment (unit BoxGeometry scaled to cr * (1.0, 0.8, 0.35))
        pos.set((dRng() - 0.5) * cr * 0.4, (dRng() - 0.5) * cr * 0.4, cr * 0.2);
        eul.set(dRng() * 0.8, dRng() * 0.8, dRng() * 0.8);
        quat.setFromEuler(eul);
        scl.set(cr * 1.0, cr * 0.8, cr * 0.35);
        const armorMat4 = new THREE.Matrix4().compose(pos, quat, scl);

        // 3. Snapped spar / pipe strut (unit CylinderGeometry(0.1, 0.12, 1, 6) scaled by (cr, cr*1.4, cr))
        eul.set(Math.PI / 3 + dRng() * 0.4, 0, dRng() * Math.PI);
        quat.setFromEuler(eul);
        pos.set(0, 0, -cr * 0.1);
        scl.set(cr, cr * 1.4, cr);
        const strutMat4 = new THREE.Matrix4().compose(pos, quat, scl);

        group.userData.partMatrices = {
          girder: girderMat4,
          armor: armorMat4,
          strut: strutMat4,
        };
        carrier = group;
        this.debrisMeshes.set(id, carrier);
      }

      carrier.position.set(chunk.pos?.x ?? chunk.x ?? 0, -(chunk.pos?.y ?? chunk.y ?? 0), chunk.pos?.z ?? chunk.z ?? 0);
      carrier.rotation.x += dt * 0.5;
      carrier.rotation.y += dt * 0.3;

      if (girderInst && armorInst && strutInst && debIdx < DEBRIS_INSTANCED_CAPACITY) {
        carrier.updateMatrix();
        const pm = carrier.userData.partMatrices;
        this._debrisScratchMatB.multiplyMatrices(carrier.matrix, pm.girder);
        girderInst.setMatrixAt(debIdx, this._debrisScratchMatB);
        this._debrisScratchMatB.multiplyMatrices(carrier.matrix, pm.armor);
        armorInst.setMatrixAt(debIdx, this._debrisScratchMatB);
        this._debrisScratchMatB.multiplyMatrices(carrier.matrix, pm.strut);
        strutInst.setMatrixAt(debIdx, this._debrisScratchMatB);
        debIdx++;
      }
    }

    if (rockInst) {
      rockInst.count = rockIdx;
      if (rockIdx > 0) {
        rockInst.instanceMatrix.needsUpdate = true;
        if (rockInst.instanceColor) rockInst.instanceColor.needsUpdate = true;
      }
    }
    if (girderInst && armorInst && strutInst) {
      girderInst.count = debIdx;
      armorInst.count = debIdx;
      strutInst.count = debIdx;
      if (debIdx > 0) {
        girderInst.instanceMatrix.needsUpdate = true;
        armorInst.instanceMatrix.needsUpdate = true;
        strutInst.instanceMatrix.needsUpdate = true;
      }
    }

    // Prune stale debris carriers
    for (const id of this.debrisMeshes.keys()) {
      if (!activeChunkIds.has(id)) {
        this.debrisMeshes.delete(id);
      }
    }
  }

  /** Lazily creates the shared InstancedMesh for rock-bit debris (capacity 128). */
  _ensureRockBitInstancedMesh() {
    if (this._rockBitInstancedMesh) return this._rockBitInstancedMesh;
    if (!this.scene) return null;
    const rng = createPrng(1337);
    const geo = new THREE.DodecahedronGeometry(1, 0);
    const scaleByKey = new Map();
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const key = `${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`;
      let s = scaleByKey.get(key);
      if (s === undefined) {
        s = 0.75 + rng() * 0.45;
        scaleByKey.set(key, s);
      }
      pos.setXYZ(i, x * s, y * s, z * s);
    }
    applySphericalUVs(geo);
    geo.computeVertexNormals();

    const skin = getAsteroidSkinBitmaps(0);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: skin.map,
      bumpMap: skin.bumpMap,
      bumpScale: 1.3,
      roughnessMap: skin.roughnessMap,
      roughness: 0.92,
      metalness: 0.15,
      flatShading: false,
    });
    const inst = new THREE.InstancedMesh(geo, mat, ROCK_BIT_INSTANCED_CAPACITY);
    inst.name = 'rockBitsInstanced';
    inst.count = 0;
    inst.frustumCulled = false;
    this.scene.add(inst);
    this._rockBitInstancedMesh = inst;
    return inst;
  }

  /** Lazily creates the 3 shared InstancedMeshes for field debris chunks (capacity 64 each). */
  _ensureDebrisInstancedMeshes() {
    if (this._debrisGirderInstanced) {
      return {
        girderInst: this._debrisGirderInstanced,
        armorInst: this._debrisArmorInstanced,
        strutInst: this._debrisStrutInstanced,
      };
    }
    if (!this.scene) return { girderInst: null, armorInst: null, strutInst: null };
    const { girderMat, armorMat } = this._getDebrisChunkMaterials();

    const girderInst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), girderMat, DEBRIS_INSTANCED_CAPACITY);
    girderInst.name = 'debrisGirdersInstanced';
    girderInst.count = 0;
    girderInst.frustumCulled = false;
    this.scene.add(girderInst);

    const armorInst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), armorMat, DEBRIS_INSTANCED_CAPACITY);
    armorInst.name = 'debrisArmorInstanced';
    armorInst.count = 0;
    armorInst.frustumCulled = false;
    this.scene.add(armorInst);

    const strutInst = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.1, 0.12, 1, 6), girderMat, DEBRIS_INSTANCED_CAPACITY);
    strutInst.name = 'debrisStrutsInstanced';
    strutInst.count = 0;
    strutInst.frustumCulled = false;
    this.scene.add(strutInst);

    this._debrisGirderInstanced = girderInst;
    this._debrisArmorInstanced = armorInst;
    this._debrisStrutInstanced = strutInst;
    return { girderInst, armorInst, strutInst };
  }

  /** Lazily builds the girder and armor materials shared by every debris-field chunk. */
  _getDebrisChunkMaterials() {
    if (!this._debrisGirderMat) {
      const debrisSkin = getDebrisSkinBitmaps();
      const armorSkin = getArmorPlateSkinBitmaps();
      this._debrisGirderMat = new THREE.MeshStandardMaterial({
        color: 0xd8e2ee,
        map: debrisSkin.map,
        bumpMap: debrisSkin.bumpMap,
        bumpScale: 0.85,
        roughnessMap: debrisSkin.roughnessMap,
        roughness: 0.82,
        metalness: 0.55,
      });
      this._debrisArmorMat = new THREE.MeshStandardMaterial({
        color: 0xe2e8f0,
        map: armorSkin.map,
        bumpMap: armorSkin.bumpMap,
        bumpScale: 0.8,
        roughnessMap: armorSkin.roughnessMap,
        roughness: 0.65,
        metalness: 0.7,
      });
    }
    return { girderMat: this._debrisGirderMat, armorMat: this._debrisArmorMat };
  }

  /**
   * Builds a small rock bit: a dodecahedron with seeded per-vertex displacement (coincident
   * vertices share one scale) skinned with a cached asteroid bitmap.
   * @param {string|number} id debris chunk id
   * @param {number} radius
   * @returns {THREE.Mesh}
   */
  buildRockBitMesh(id, radius) {
    const seed = hashStr(String(id));
    const rng = createPrng(seed);
    const geo = new THREE.DodecahedronGeometry(radius, 0);
    const scaleByKey = new Map();
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const key = `${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`;
      let s = scaleByKey.get(key);
      if (s === undefined) {
        s = 0.75 + rng() * 0.45;
        scaleByKey.set(key, s);
      }
      pos.setXYZ(i, x * s, y * s, z * s);
    }
    applySphericalUVs(geo);
    geo.computeVertexNormals();

    const skin = getAsteroidSkinBitmaps(seed % 4);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      map: skin.map,
      bumpMap: skin.bumpMap,
      bumpScale: 1.3,
      roughnessMap: skin.roughnessMap,
      roughness: 0.92,
      metalness: 0.15,
      flatShading: false,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.userData.rock = true;
    mesh.userData.id = id;
    mesh.rotation.set(rng() * Math.PI, rng() * Math.PI, rng() * Math.PI);
    return mesh;
  }

  /**
   * Fades and shrinks a rock bit over its last ROCK_BIT_FADE_SEC of ttl.
   * @param {THREE.Mesh} mesh
   * @param {number} ttl remaining seconds (ignored when not a number)
   */
  _applyRockBitTtlFade(mesh, ttl) {
    const mat = mesh.material;
    if (typeof ttl !== 'number' || ttl > ROCK_BIT_FADE_SEC) {
      mesh.scale.setScalar(1);
      if (mat.transparent || mat.opacity !== 1) {
        mat.transparent = false;
        mat.opacity = 1;
      }
      return;
    }
    const f = Math.max(0, ttl / ROCK_BIT_FADE_SEC);
    mesh.scale.setScalar(Math.max(0.05, f));
    mat.transparent = true;
    mat.opacity = f;
  }

  /**
   * Syncs 3D Kobayashi Maru Civilian Transport (freighter hull, shield bubble, 500 m holding-station ring).
   */
  _syncKmTransport3D(transport, dt = 0.016) {
    if (!this.scene) return;
    if (!transport || transport.destroyed || !transport.pos) {
      if (this._kmTransportGroup3D) this._kmTransportGroup3D.visible = false;
      return;
    }
    if (!this._kmTransportGroup3D) {
      const grp = new THREE.Group();
      grp.name = 'km_transport';

      const slateMat = new THREE.MeshStandardMaterial({ color: 0x475569, metalness: 0.65, roughness: 0.4 });
      const amberMat = new THREE.MeshStandardMaterial({ color: 0xd97706, emissive: 0x78350f, emissiveIntensity: 0.25, metalness: 0.45, roughness: 0.45 });
      const bridgeMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, emissive: 0x38bdf8, emissiveIntensity: 0.35, metalness: 0.55, roughness: 0.32 });

      const spine = new THREE.Mesh(new THREE.BoxGeometry(165, 34, 30), slateMat);
      grp.add(spine);

      const prow = new THREE.Mesh(new THREE.BoxGeometry(36, 26, 24), amberMat);
      prow.position.set(96, 0, -2);
      grp.add(prow);

      const engineBlock = new THREE.Mesh(new THREE.BoxGeometry(34, 42, 34), slateMat);
      engineBlock.position.set(-92, 0, 0);
      grp.add(engineBlock);

      const podGeo = new THREE.CylinderGeometry(13, 13, 40, 12);
      for (const px of [-32, 16, 60]) {
        for (const side of [-1, 1]) {
          const pod = new THREE.Mesh(podGeo, px === 16 ? slateMat : amberMat);
          pod.rotation.z = Math.PI / 2;
          pod.position.set(px, side * 26, -2);
          grp.add(pod);
        }
      }

      const bridge = new THREE.Mesh(new THREE.BoxGeometry(34, 24, 24), bridgeMat);
      bridge.position.set(-56, 0, 24);
      grp.add(bridge);

      const mast = new THREE.Mesh(new THREE.CylinderGeometry(2, 4, 16, 8), amberMat);
      mast.rotation.x = Math.PI / 2;
      mast.position.set(-56, 0, 42);
      grp.add(mast);

      const baseRadius = transport.radius || 120;
      const shield = new THREE.Mesh(
        new THREE.SphereGeometry(baseRadius, 24, 16),
        new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.11, depthWrite: false, wireframe: true })
      );
      grp.add(shield);

      const holdRingMat = new THREE.MeshBasicMaterial({
        color: 0x64748b,
        transparent: true,
        opacity: 0.28,
        depthWrite: false,
      });
      const holdRing = new THREE.Mesh(
        new THREE.TorusGeometry(baseRadius + 500, 3, 8, 48),
        holdRingMat
      );
      grp.add(holdRing);

      grp.userData.shield = shield;
      grp.userData.holdRing = holdRing;
      grp.userData.holdRingMat = holdRingMat;
      grp.userData.pulsePhase = 0;
      this.scene.add(grp);
      this._kmTransportGroup3D = grp;
    }

    const grp = this._kmTransportGroup3D;
    grp.visible = true;
    grp.position.set(transport.pos.x ?? 0, -(transport.pos.y ?? 0), transport.pos.z ?? 0);
    if (grp.userData.shield) {
      grp.userData.shield.visible = (transport.shieldHp ?? 0) > 0;
    }
    const holding = Array.isArray(transport.holdingShipIds) && transport.holdingShipIds.length > 0;
    const stepDt = Number.isFinite(dt) ? dt : 0.016;
    grp.userData.pulsePhase = (grp.userData.pulsePhase || 0) + stepDt * (holding ? 3.2 : 1.1);
    const pulse = 0.5 + 0.5 * Math.sin(grp.userData.pulsePhase);
    if (grp.userData.holdRing) {
      grp.userData.holdRing.rotation.z += stepDt * (holding ? 0.35 : 0.1);
      const s = holding ? 1 + 0.012 * Math.sin(grp.userData.pulsePhase) : 1;
      grp.userData.holdRing.scale.set(s, s, 1);
    }
    if (grp.userData.holdRingMat) {
      grp.userData.holdRingMat.color.setHex(holding ? 0x2dd4bf : 0x64748b);
      grp.userData.holdRingMat.opacity = holding ? (0.55 + pulse * 0.25) : (0.22 + pulse * 0.08);
    }
  }

  /**
   * Syncs 3D Orbital Munitions Derelict (+3 Torpedoes Resupply Station).
   */
  _syncOutpost3D(outpost, dt = 0.016) {
    if (!this.scene) return;
    if (!outpost || outpost.destroyed || !outpost.pos) {
      if (this._outpostGroup3D) this._outpostGroup3D.visible = false;
      return;
    }
    if (!this._outpostGroup3D) {
      const grp = new THREE.Group();
      const core = new THREE.Mesh(
        new THREE.CylinderGeometry(55, 75, 90, 8),
        new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.65, roughness: 0.35 })
      );
      core.rotation.x = Math.PI / 2;
      grp.add(core);
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(130, 12, 10, 32),
        new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0284c7, emissiveIntensity: 0.45, metalness: 0.5, roughness: 0.3 })
      );
      grp.add(ring);
      const shield = new THREE.Mesh(
        new THREE.SphereGeometry(outpost.radius || 140, 24, 16),
        new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.09, depthWrite: false, wireframe: true })
      );
      grp.add(shield);
      grp.userData.ring = ring;
      grp.userData.shield = shield;
      this.scene.add(grp);
      this._outpostGroup3D = grp;
    }
    this._outpostGroup3D.visible = true;
    this._outpostGroup3D.position.set(outpost.pos.x ?? 0, -(outpost.pos.y ?? 0), outpost.pos.z ?? 0);
    if (this._outpostGroup3D.userData.ring) {
      this._outpostGroup3D.userData.ring.rotation.z = outpost.dockingRingAngle || 0;
    }
    if (this._outpostGroup3D.userData.shield) {
      this._outpostGroup3D.userData.shield.visible = (outpost.shieldHp ?? 0) > 0;
    }
  }

  _syncCrisisBeacon3D(crisis, dt = 0.016) {
    if (!this.scene) return;
    if (!crisis || !crisis.pos) {
      if (this._crisisBeacon3D) this._crisisBeacon3D.visible = false;
      return;
    }
    if (!this._crisisBeacon3D) {
      const grp = new THREE.Group();
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(1, 0.025, 8, 48),
        new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.45, depthWrite: false })
      );
      grp.add(ring);
      grp.userData.ring = ring;
      this.scene.add(grp);
      this._crisisBeacon3D = grp;
    }
    const r = Math.max(50, crisis.radius || 350);
    this._crisisBeacon3D.visible = true;
    this._crisisBeacon3D.position.set(crisis.pos.x ?? 0, -(crisis.pos.y ?? 0), crisis.pos.z ?? 0);
    this._crisisBeacon3D.scale.set(r, r, r);
    if (this._crisisBeacon3D.userData.ring) {
      this._crisisBeacon3D.userData.ring.rotation.z += dt * 0.4;
    }
  }

  syncDerelict3D(derelict, ships = {}, dt = 0.016) {
    if (!derelict) return;

    if (!this.derelictMesh) {
      const group = new THREE.Group();

      // 1. Multi-section broken cargo station hull
      const derelictHullSkin = getDerelictHullSkinBitmaps();
      const derelictGreebleSkin = getGreebleSkinBitmaps();
      const derelictNozzleSkin = getNozzleSkinBitmaps();
      const solarSkin = getSolarPanelSkinBitmaps();
      const hazardSkin = getHazardStripeSkinBitmaps();

      // Central industrial hull section
      const hullMat = new THREE.MeshStandardMaterial({
        color: 0xd8e2ee,
        map: derelictHullSkin.map,
        bumpMap: derelictHullSkin.bumpMap,
        bumpScale: 0.85,
        roughnessMap: derelictHullSkin.roughnessMap,
        roughness: 0.65,
        metalness: 0.78,
      });
      const mainHull = new THREE.Mesh(new THREE.BoxGeometry(56, 40, 24), hullMat);
      group.add(mainHull);

      // Structural transverse hull ribs wrapping central and secondary hull
      const derelictRibMat = new THREE.MeshStandardMaterial({
        color: 0xd8e2ee,
        map: derelictHullSkin.map,
        bumpMap: derelictHullSkin.bumpMap,
        bumpScale: 0.75,
        roughnessMap: derelictHullSkin.roughnessMap,
        roughness: 0.55,
        metalness: 0.8,
      });
      for (let rx = -20; rx <= 20; rx += 10) {
        const hRib = new THREE.Mesh(new THREE.BoxGeometry(2.0, 42, 26), derelictRibMat);
        hRib.position.set(rx, 0, 0);
        group.add(hRib);
      }
      for (let srx = -10; srx <= 10; srx += 10) {
        const sRib = new THREE.Mesh(new THREE.BoxGeometry(1.6, 30, 22), derelictRibMat);
        sRib.position.set(-38 + srx, 12, -4);
        sRib.rotation.set(0.1, 0.15, -0.2);
        group.add(sRib);
      }

      // Secondary broken cargo/habitat section
      const secondaryHull = new THREE.Mesh(
        new THREE.BoxGeometry(32, 28, 20),
        new THREE.MeshStandardMaterial({
          color: 0xe2e8f0,
          map: derelictHullSkin.map,
          bumpMap: derelictHullSkin.bumpMap,
          bumpScale: 0.8,
          roughnessMap: derelictHullSkin.roughnessMap,
          roughness: 0.72,
          metalness: 0.6,
        })
      );
      secondaryHull.position.set(-38, 12, -4);
      secondaryHull.rotation.set(0.1, 0.15, -0.2);
      group.add(secondaryHull);

      // Reinforced docking girder trusses connecting the sections
      const trussMat = new THREE.MeshStandardMaterial({
        color: 0xd8e2ee,
        map: derelictGreebleSkin.map,
        bumpMap: derelictGreebleSkin.bumpMap,
        bumpScale: 0.7,
        roughnessMap: derelictGreebleSkin.roughnessMap,
        roughness: 0.55,
        metalness: 0.8,
      });
      for (const tz of [-6, 6]) {
        const truss = new THREE.Mesh(new THREE.BoxGeometry(18, 3, 3), trussMat);
        truss.position.set(-23, 10, tz);
        group.add(truss);
      }

      // 2. 4 amber-striped cylindrical ordnance canister racks
      const rackPositions = [
        [18, -22, 6],
        [18, -22, -6],
        [-18, -22, 6],
        [-18, -22, -6],
      ];
      const canisterMat = new THREE.MeshStandardMaterial({
        color: 0xe2e8f0,
        map: derelictNozzleSkin.map,
        bumpMap: derelictNozzleSkin.bumpMap,
        bumpScale: 0.6,
        roughnessMap: derelictNozzleSkin.roughnessMap,
        roughness: 0.45,
        metalness: 0.75,
      });
      const stripeMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: hazardSkin.map,
        bumpMap: hazardSkin.bumpMap,
        bumpScale: 0.5,
        emissive: 0xf59e0b,
        emissiveMap: hazardSkin.map,
        emissiveIntensity: 0.8,
        roughness: 0.35,
        metalness: 0.8,
      });

      for (const [rx, ry, rz] of rackPositions) {
        const canister = new THREE.Mesh(new THREE.CylinderGeometry(3.5, 3.5, 18, 12), canisterMat);
        canister.rotateX(Math.PI / 2);
        canister.position.set(rx, ry, rz);

        // Amber warning stripe ring
        const stripe = new THREE.Mesh(new THREE.CylinderGeometry(3.6, 3.6, 4.0, 12), stripeMat);
        stripe.position.set(0, 0, 0);
        canister.add(stripe);

        group.add(canister);
      }

      // 3. 2 solar / radiator truss wing paddles (BoxGeometry)
      const paddleMat = new THREE.MeshStandardMaterial({
        color: 0xe2e8f0,
        map: solarSkin.map,
        bumpMap: solarSkin.bumpMap,
        bumpScale: 0.65,
        roughnessMap: solarSkin.roughnessMap,
        emissive: 0x0f172a,
        roughness: 0.25,
        metalness: 0.9,
      });
      const paddlePort = new THREE.Mesh(new THREE.BoxGeometry(20, 48, 1.2), paddleMat);
      paddlePort.position.set(0, 46, 0);
      group.add(paddlePort);

      const paddleStbd = new THREE.Mesh(new THREE.BoxGeometry(20, 48, 1.2), paddleMat);
      paddleStbd.position.set(0, -46, 0);
      group.add(paddleStbd);

      // Glowing amber docking guide beacons
      const guideMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });
      for (const gx of [-24, 24]) {
        for (const gy of [-16, 16]) {
          const guide = new THREE.Mesh(new THREE.SphereGeometry(1.2, 8, 8), guideMat);
          guide.position.set(gx, gy, 13);
          group.add(guide);
        }
      }

      // Rotating Docking Ring (TorusGeometry)
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(32, 3.5, 16, 32),
        new THREE.MeshStandardMaterial({
          color: 0xffffff,
          map: hazardSkin.map,
          bumpMap: hazardSkin.bumpMap,
          bumpScale: 0.6,
          roughness: 0.5,
          metalness: 0.65,
        })
      );
      // Docking ring perimeter navigation lights (alternating amber / cyan)
      const ringLightAmberMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b });
      const ringLightCyanMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
      for (let i = 0; i < 8; i++) {
        const rAngle = (i / 8) * Math.PI * 2;
        const rlx = Math.cos(rAngle) * 32;
        const rly = Math.sin(rAngle) * 32;
        const rLight = new THREE.Mesh(new THREE.SphereGeometry(1.0, 8, 8), (i % 2 === 0) ? ringLightAmberMat : ringLightCyanMat);
        rLight.position.set(rlx, rly, 3.2);
        ring.add(rLight);
      }
      group.add(ring);
      group.userData.ring = ring;
      // Guide / beacon materials flickered when the derelict is below 50% HP
      group.userData.flickerMats = [guideMat, ringLightAmberMat, ringLightCyanMat];
      for (const m of group.userData.flickerMats) m.userData.baseColor = m.color.clone();

      // Resupply Range Ring (108..110 * 2.5 = 270..275 m world radius = 125 hit radius + 150 resupply range)
      const tractorRing = new THREE.Mesh(
        new THREE.RingGeometry(108, 110, 64),
        new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.3, side: THREE.DoubleSide })
      );
      group.add(tractorRing);
      group.scale.setScalar(2.5);

      this.derelictMesh = group;
      this.scene.add(this.derelictMesh);
    }

    const dx = derelict.pos?.x ?? derelict.x ?? 0;
    const dy = -(derelict.pos?.y ?? derelict.y ?? 0);
    const dz = derelict.pos?.z ?? derelict.z ?? 0;
    this.derelictMesh.position.set(dx, dy, dz);

    // Destroyed: hide the whole group (hull, docking ring, guide beacons, tractor-beam ring).
    // A reset match sends destroyed === false again, which shows it.
    const destroyed = derelict.destroyed === true;
    this.derelictMesh.visible = !destroyed;

    if (this.derelictMesh.userData.ring) {
      this.derelictMesh.userData.ring.rotation.z += dt * 0.4;
    }

    const hp = Number(derelict.hp);
    const rawMaxHp = Number(derelict.maxHp);
    const maxHp = Number.isFinite(rawMaxHp) && rawMaxHp > 0 ? rawMaxHp : 450;
    const damaged = !destroyed && Number.isFinite(hp) && maxHp > 0 && hp / maxHp < 0.5;
    this._updateDerelictFlicker(this.derelictMesh.userData, damaged);
  }

  /**
   * Irregular guide-light flicker (random dropouts toggling at ~6-10 Hz) while the derelict is badly damaged.
   * Restores the base colours as soon as it is no longer damaged.
   */
  _updateDerelictFlicker(ud, damaged) {
    const mats = ud?.flickerMats;
    if (!mats) return;
    if (!damaged) {
      if (ud.flickerActive) {
        for (const m of mats) m.color.copy(m.userData.baseColor);
        ud.flickerActive = false;
      }
      return;
    }
    ud.flickerActive = true;
    const now = this.animTime || 0;
    if (now >= (ud.flickerNextAt ?? 0)) {
      ud.flickerOn = Math.random() > 0.3;
      ud.flickerNextAt = now + 0.07 + Math.random() * 0.06;
    }
    const level = ud.flickerOn === false ? 0.1 : 1.0;
    for (const m of mats) m.color.copy(m.userData.baseColor).multiplyScalar(level);
  }

  /**
   * Syncs 3D Starships (Alpha & Omega), barrel roll rotation, RCS, plumes, radiators, shields & reticles.
   */
  syncShips3D(ships = {}, options = {}, dt = 0.016) {
    if (!ships) return;

    const cameraMode = options?.cameraMode || 'spectator';
    const myTeam = options?.myShipTeam || options?.team || 'alpha';

    const liveryCtx = this._liveryContext || {};
    const liveryOrder = Array.isArray(options?.shipOrder) ? options.shipOrder : (Array.isArray(liveryCtx.shipOrder) ? liveryCtx.shipOrder : Object.keys(ships));
    const liveryMode = options?.matchMode ?? liveryCtx.matchMode;

    for (const [team, ship] of Object.entries(ships)) {
      if (!ship) continue;
      let mesh = this.shipMeshes.get(team);

      // B7: livery key from the ship's alliance (ffa cycles alpha/omega/sigma by order index).
      const livery = getLiveryTeam(
        (ship.alliance || ship.id || ship.team) ? ship : { id: team },
        Math.max(0, liveryOrder.indexOf(team)),
        liveryMode,
      );

      // A mesh with no recorded livery key (built before livery tracking, or injected) is
      // adopted as-is; only a known, different livery key forces a rebuild.
      const liveryChanged = mesh && mesh.userData.liveryTeam !== undefined && mesh.userData.liveryTeam !== livery;
      if (!mesh || mesh.userData.hullClass !== (ship.hullClass || 'frigate') || liveryChanged) {
        if (mesh) {
          this.scene.remove(mesh);
          this._disposeShipMeshOwned3D(mesh);
        }
        mesh = this.createShipMesh3D(ship.hullClass || 'frigate', livery);
        mesh.userData.hullClass = ship.hullClass || 'frigate';
        mesh.userData.liveryTeam = livery;
        this.shipMeshes.set(team, mesh);
        this.scene.add(mesh);
      } else if (mesh.userData.liveryTeam === undefined) {
        mesh.userData.liveryTeam = livery;
      }

      if (ship.destroyed) {
        this._resetShipVfx3D(mesh);
        const rollAngle = ship.rollAngle !== undefined
          ? ship.rollAngle
          : ((ship.rollState || 0) * Math.PI);
        if (!this.explodedShips.has(team)) {
          const expPos = ship.pos || { x: mesh.position.x, y: -mesh.position.y, z: mesh.position.z };
          this.triggerShipExplosion3D(team, expPos, ship.hullClass || 'frigate', livery, {
            angle: ship.angle || 0,
            pitch: ship.pitch || 0,
            rollAngle,
          });
        }
        const activeExp = this.explosions3D.find(e => e.id === team);
        const engulfDone = !activeExp || activeExp.life >= activeExp.climaxAt + 0.12;
        mesh.visible = !engulfDone;

        const auraMesh = mesh.dampeningAuraMesh || mesh.hullRollGroup?.dampeningAuraMesh;
        if (auraMesh) auraMesh.visible = false;
        const glowMats = mesh.userData?.hullGlowMaterials || mesh.hullRollGroup?.userData?.hullGlowMaterials;

        if (!engulfDone) {
          if (ship.pos) {
            mesh.position.set(ship.pos.x || 0, -(ship.pos.y || 0), ship.pos.z || 0);
          }
          mesh.rotation.order = 'ZYX';
          mesh.rotation.z = -(ship.angle || 0);
          mesh.rotation.y = -(ship.pitch || 0);
          mesh.scale.set(1, 1, 1);
          if (mesh.hullRollGroup) {
            mesh.hullRollGroup.rotation.order = 'ZYX';
            mesh.hullRollGroup.rotation.x = rollAngle;
          }
          if (activeExp?.group) {
            activeExp.group.position.copy(mesh.position);
          }

          const shipTeam = ship.team || team;
          const isOwnShipInPov = (cameraMode === 'helm_pov' || cameraMode === 'weapons_pov') && shipTeam === myTeam;
          if (mesh.hullRollGroup && Array.isArray(mesh.hullRollGroup.children)) {
            for (const child of mesh.hullRollGroup.children) {
              if (child === mesh.shieldGroup) {
                child.visible = false;
              } else {
                child.visible = !isOwnShipInPov;
              }
            }
          }
          if (mesh.userData?.subsystemArcs?.lines) {
            mesh.userData.subsystemArcs.lines.visible = false;
          }
          if (mesh.shieldQuads) {
            for (const qObj of Object.values(mesh.shieldQuads)) {
              if (qObj?.group) qObj.group.visible = false;
            }
          }
          if (mesh.drivePlumeGroup) mesh.drivePlumeGroup.visible = false;
          if (mesh.engineLight) mesh.engineLight.intensity = 0;
          if (mesh.rcsPods) {
            for (const pod of mesh.rcsPods.values()) {
              const entries = pod.plumes || [{ mesh: pod.plume }];
              for (const entry of entries) {
                if (entry.mesh) entry.mesh.visible = false;
              }
            }
          }
          if (mesh.userData?.navStrobeMat) mesh.userData.navStrobeMat.opacity = 0;

          if (glowMats) {
            const engulfRatio = Math.max(0, Math.min(1, activeExp.life / Math.max(0.01, activeExp.climaxAt)));
            for (const entry of glowMats) {
              if (entry.mat && entry.mat.emissive) {
                entry.mat.emissive.lerpColors(ENGULF_GLOW_START, ENGULF_GLOW_END, engulfRatio);
                entry.mat.emissiveIntensity = 0.8 + 1.8 * engulfRatio;
              }
            }
          }
        } else if (glowMats) {
          for (const entry of glowMats) {
            if (entry.mat && entry.mat.emissive) {
              entry.mat.emissive.setHex(entry.baseColor);
              entry.mat.emissiveIntensity = entry.baseIntensity;
            }
          }
        }
        continue;
      }
      this.explodedShips.delete(team);

      if (ship.pos === null) {
        mesh.visible = false;
        continue;
      }

      // State transitions for Cherenkov flashes
      const shipKey = ship.team || team;
      const prevState = this._shipHyperspaceStates ? this._shipHyperspaceStates.get(shipKey) : undefined;
      const currState = ship.hyperspace?.state;
      if (prevState !== currState) {
        if (currState === 'jumping' && ship.pos) {
          this.spawnWarpFlash(ship.pos, 0x7dd3fc);
        } else if (currState === 'rebooting' && prevState === 'jumping' && ship.pos) {
          this.spawnWarpFlash(ship.pos, 0x38bdf8);
        }
        if (this._shipHyperspaceStates) {
          this._shipHyperspaceStates.set(shipKey, currState);
        }
      }

      this.handleWormholeTransition(shipKey, ship);

      // 1. Position & Heading in 3D: (x, -y, z), rotation.z = -ship.angle, rotation.y = -ship.pitch
      mesh.position.set(ship.pos?.x || 0, -(ship.pos?.y || 0), ship.pos?.z || 0);
      mesh.rotation.order = 'ZYX';
      mesh.rotation.z = -(ship.angle || 0);
      mesh.rotation.y = -(ship.pitch || 0);

      const angle = ship.angle || 0;
      const pitch = ship.pitch || 0;
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      const cosP = Math.cos(pitch);
      const sinP = Math.sin(pitch);
      const F3 = new THREE.Vector3(cosA * cosP, -sinA * cosP, sinP);

      if (ship.hyperspace?.state === 'jumping') {
        const jt = ship.hyperspace.jumpTimer ?? 0;
        if (jt < 0.40) {
          const p = jt / 0.40;
          mesh.scale.set(1 + p * 6.5, Math.max(0.35, 1 - p * 0.45), Math.max(0.35, 1 - p * 0.45));
          mesh.position.addScaledVector(F3, p * p * 1800);
          mesh.visible = true;
        } else {
          mesh.visible = false;
        }
      } else if (ship.hyperspace?.state === 'rebooting' && (ship.hyperspace.rebootTimer ?? 0) < 0.45) {
        const rt = ship.hyperspace.rebootTimer ?? 0;
        const u = Math.max(0, 1 - rt / 0.45);
        mesh.visible = true;
        mesh.scale.set(1 + u * u * 5.0, Math.max(0.5, 1 - u * 0.3), Math.max(0.5, 1 - u * 0.3));
      } else {
        mesh.scale.set(1, 1, 1);
        mesh.visible = !ship.destroyed;
      }

      // Wormhole spaghettification: ease-in pull toward the entry well, stretch along nose, then vanish.
      let wormholeTint = 0;
      const isWormholeTransit = ship.wormhole?.state === 'transit';
      if (isWormholeTransit) {
        const wt = Number(ship.wormhole.timer) || 0;
        const wu = Math.max(0, Math.min(1, wt / 0.8));
        const we = wu * wu;
        const wp = ship.wormhole.entryWellPos || ship.wormhole.entryPos || ship.pos || {};
        const sp = ship.pos || {};
        mesh.position.set(
          (sp.x || 0) + ((wp.x || 0) - (sp.x || 0)) * we,
          -((sp.y || 0) + ((wp.y || 0) - (sp.y || 0)) * we),
          (sp.z || 0) + ((wp.z || 0) - (sp.z || 0)) * we
        );
        const sy = Math.max(0.05, 1 - 0.95 * we);
        mesh.scale.set(1 + 3 * we, sy, sy);
        mesh.visible = wt < 0.8;
        wormholeTint = wt < 0.8 ? Math.max(0.15, we) : 0;
      }

      // 2. True 3D Barrel Roll on hullRollGroup around longitudinal X-axis
      const rollAngle = ship.rollAngle !== undefined
        ? ship.rollAngle
        : ((ship.rollState || 0) * Math.PI);
      mesh.hullRollGroup.rotation.order = 'ZYX';
      mesh.hullRollGroup.rotation.x = rollAngle;

      // 3. Turret & Heavy Railgun Rotation
      if (mesh.turretGroup) {
        const turretAngle = ship.weapons?.turretAngle !== undefined ? ship.weapons.turretAngle : (ship.turretAngle !== undefined ? ship.turretAngle : (ship.angle || 0));
        const turretPitch = ship.weapons?.turretPitch !== undefined ? ship.weapons.turretPitch : (ship.pitch || 0);
        mesh.turretGroup.rotation.order = 'ZYX';
        mesh.turretGroup.rotation.z = -(turretAngle - (ship.angle || 0));
        mesh.turretGroup.rotation.y = -(turretPitch - (ship.pitch || 0));
      }
      // Dreadnought & Frigate laser turrets: physics body-frame yaw (+ starboard) / elev (+ up) per turret.
      // Missing data keeps the rest pose.
      if (mesh.yamatoTurrets) {
        applyYamatoTurretPoses(mesh.yamatoTurrets, ship.weapons?.turrets);
      }
      if (mesh.nebulonTurrets) {
        applyNebulonTurretPoses(mesh.nebulonTurrets, ship.weapons?.turrets);
      }
      if (mesh.galacticaTurrets) {
        applyGalacticaTurretPoses(mesh.galacticaTurrets, ship.weapons?.turrets);
      }
      if (mesh.nx01Turrets) {
        applyNx01TurretPoses(mesh.nx01Turrets, ship.weapons?.turrets);
      }
      // NX-01 warp nacelles: grilles and Bussard collectors brighten while the warp drive charges or jumps.
      if (mesh.nx01Glow) {
        const hsState = ship.hyperspace?.state;
        const warp = hsState === 'jumping' ? 1 : (hsState === 'charging' ? Math.max(0.25, Math.min(1, Number(ship.hyperspace?.charge) || 0)) : 0);
        mesh.nx01Glow.grille.color.setHex(0x4db8ff).lerp(WARP_GLOW_WHITE, warp * 0.85);
        mesh.nx01Glow.bussard.color.setHex(0xff4a1f).lerp(WARP_GLOW_AMBER, warp * 0.7);
      }
      // Articulated PDC turrets (Rocinante 6x, Nebulon-B 4x, or Galactica 4x): apply server poses when present,
      // otherwise track nearest incoming enemy torpedo within 1200m or fall back to gunner aim.
      const pdcTurrets = mesh.pdcTurrets || mesh.rocinantePdcs || mesh.nebulonPdcs || mesh.galacticaPdcs;
      if (Array.isArray(pdcTurrets) && pdcTurrets.length > 0) {
        const serverPdcs = Array.isArray(ship.weapons?.pdcs) && ship.weapons.pdcs.length > 0
          ? ship.weapons.pdcs
          : null;
        if (serverPdcs) {
          for (const p of serverPdcs) {
            if (!p) continue;
            const pdc = pdcTurrets.find((t) => t.id === p.id);
            if (!pdc) continue;
            const azGroup = pdc.azimuthGroup || pdc.yawGroup;
            if (azGroup && Number.isFinite(p.yaw)) azGroup.rotation.z = -p.yaw;
            if (pdc.elevGroup && Number.isFinite(p.elev)) pdc.elevGroup.rotation.y = -p.elev;
          }
        } else {
          const projectiles = Array.isArray(options?.projectiles) ? options.projectiles : (this._latestProjectiles || []);
          const sx = ship.pos?.x || 0;
          const sy = ship.pos?.y || 0;
          const sz = ship.pos?.z || 0;
          let nearestTorp = null;
          let bestDistSq = 1200 * 1200;
          for (let i = 0; i < projectiles.length; i++) {
            const p = projectiles[i];
            if (!p || p.type !== 'torpedo' || !p.pos) continue;
            if (p.shooterId === ship.id || p.shooterId === (ship.team || team)) continue;
            const dx = (p.pos.x || 0) - sx;
            const dy = (p.pos.y || 0) - sy;
            const dz = (p.pos.z || 0) - sz;
            const dSq = dx * dx + dy * dy + dz * dz;
            if (dSq <= bestDistSq) {
              bestDistSq = dSq;
              nearestTorp = p;
            }
          }
          let wx, wy, wz;
          if (nearestTorp) {
            wx = (nearestTorp.pos.x || 0) - sx;
            wy = (nearestTorp.pos.y || 0) - sy;
            wz = (nearestTorp.pos.z || 0) - sz;
          } else {
            const aimYaw = ship.weapons?.turretAngle ?? ship.turretAngle ?? ship.weapons?.railgunTargetAngle ?? angle;
            const aimPitch = ship.weapons?.turretPitch ?? pitch;
            wx = Math.cos(aimYaw) * Math.cos(aimPitch);
            wy = Math.sin(aimYaw) * Math.cos(aimPitch);
            wz = Math.sin(aimPitch);
          }
          if (!this._pdcScratch) {
            this._pdcScratch = {
              v: new THREE.Vector3(),
              e: new THREE.Euler(0, 0, 0, 'ZYX'),
              qShip: new THREE.Quaternion(),
              qRoll: new THREE.Quaternion(),
              xAxis: new THREE.Vector3(1, 0, 0),
            };
          }
          const sc = this._pdcScratch;
          sc.v.set(wx, -wy, wz);
          if (sc.v.lengthSq() > 1e-10) {
            sc.v.normalize();
            sc.e.set(0, -pitch, -angle, 'ZYX');
            sc.qShip.setFromEuler(sc.e);
            sc.qRoll.setFromAxisAngle(sc.xAxis, rollAngle);
            sc.qShip.multiply(sc.qRoll).invert();
            sc.v.applyQuaternion(sc.qShip);
          } else {
            sc.v.set(1, 0, 0);
          }
          const bodyDir = { x: sc.v.x, y: -sc.v.y, z: sc.v.z };
          const maxStep = Math.max(0.05, 10.0 * Math.max(0.016, dt));
          for (const pdc of pdcTurrets) {
            const azGroup = pdc.azimuthGroup || pdc.yawGroup;
            if (!azGroup || !pdc.elevGroup) continue;
            const aim = computePdcMountAim(pdc.mount, bodyDir);
            const targetAz = -aim.yaw;
            const targetEl = -aim.elev;
            const dAz = Math.atan2(Math.sin(targetAz - azGroup.rotation.z), Math.cos(targetAz - azGroup.rotation.z));
            const dEl = Math.atan2(Math.sin(targetEl - pdc.elevGroup.rotation.y), Math.cos(targetEl - pdc.elevGroup.rotation.y));
            azGroup.rotation.z += Math.max(-maxStep, Math.min(maxStep, dAz));
            pdc.elevGroup.rotation.y += Math.max(-maxStep, Math.min(maxStep, dEl));
          }
        }
      }
      // The dreadnought & corvette main guns are FIXED to the hull, so railgunGroup never rotates.
      if (mesh.railgunGroup && mesh.userData.fixedMainGun) {
        mesh.railgunGroup.rotation.set(0, 0, 0);
      } else if (mesh.railgunGroup) {
        const railgunAngle = ship.weapons?.railgunAngle ?? ship.weapons?.turretAngle ?? ship.angle ?? 0;
        const railgunPitch = ship.weapons?.railgunPitch ?? ship.weapons?.turretPitch ?? ship.pitch ?? 0;
        mesh.railgunGroup.rotation.order = 'ZYX';
        mesh.railgunGroup.rotation.z = -(railgunAngle - (ship.angle || 0));
        mesh.railgunGroup.rotation.y = -(railgunPitch - (ship.pitch || 0));
      }

      // 4. RCS Pods Plume Visibility & Subtle Cold-Gas Animation
      const thrusters = ship.thrusters || {};
      if (mesh.rcsPods) {
        for (const [podId, pod] of mesh.rcsPods.entries()) {
          const th = thrusters[podId];
          const entries = pod.plumes || [{ mesh: pod.plume, coreMesh: null, dir: pod.dir }];
          if (isRcsPlumeActive(ship, th)) {
            const rawThrottle = th?.throttle;
            const effThrottle = Math.max(0.18, Math.min(1.0, Number.isFinite(rawThrottle) ? rawThrottle : 1.0));
            const lenScale = (0.45 + 0.55 * effThrottle) * (0.90 + Math.random() * 0.20);
            const radScale = (0.72 + 0.28 * effThrottle) * (0.94 + Math.random() * 0.12);
            const opScale = (0.45 + 0.55 * effThrottle) * (0.88 + Math.random() * 0.24);
            for (const entry of entries) {
              const outerMesh = entry.mesh;
              if (!outerMesh) continue;
              outerMesh.visible = true;
              const [dx, dy, dz] = entry.dir || pod.dir || [0, 1, 0];
              outerMesh.scale.set(
                radScale + (lenScale - radScale) * Math.abs(dx),
                radScale + (lenScale - radScale) * Math.abs(dy),
                radScale + (lenScale - radScale) * Math.abs(dz)
              );
              if (outerMesh.material) {
                outerMesh.material.opacity = (outerMesh.userData.baseOpacity ?? RCS_PLUME_OUTER_OPACITY) * opScale;
              }
              if (entry.coreMesh?.material) {
                entry.coreMesh.material.opacity = (entry.coreMesh.userData.baseOpacity ?? RCS_PLUME_CORE_OPACITY) * opScale;
              }
            }
          } else {
            for (const entry of entries) {
              if (entry.mesh) entry.mesh.visible = false;
            }
          }
        }
      }

      // 5. Main Drive Engine Gimbal Articulation, Plasma Plume & Dynamic Engine PointLight
      const gimbalPivot = mesh.userData.gimbalPivotGroup || mesh.gimbalPivotGroup;
      if (gimbalPivot) {
        const gimbalYaw = ship.mainDrive?.gimbalYaw || 0;
        const gimbalPitch = ship.mainDrive?.gimbalPitch || 0;
        // Visual gimbal eases toward the server angle over ~0.5 s (critically damped);
        // a freshly built mesh snaps to the current angle.
        let gs = mesh.userData.gimbalSmooth;
        if (!gs) {
          gs = mesh.userData.gimbalSmooth = {
            yaw: { value: gimbalYaw, vel: 0 },
            pitch: { value: gimbalPitch, vel: 0 },
          };
        } else {
          stepCriticalSpring(gs.yaw, gimbalYaw, dt);
          stepCriticalSpring(gs.pitch, gimbalPitch, dt);
        }
        gimbalPivot.rotation.order = 'ZYX';
        gimbalPivot.rotation.z = gs.yaw.value;
        gimbalPivot.rotation.y = gs.pitch.value;
      }

      const throttle = getEffectiveMainThrottle(ship);
      if (mesh.drivePlumeGroup) {
        if (throttle > 0.01) {
          mesh.drivePlumeGroup.visible = true;
          mesh.drivePlumeGroup.scale.set((0.35 + 0.65 * throttle) * (1.0 + Math.random() * 0.08), 1, 1);
          animateDriveExhaust3D(mesh, dt, throttle);
          if (mesh.engineLight) mesh.engineLight.intensity = throttle * 4.0;
          if (mesh.engineGlowMat) mesh.engineGlowMat.opacity = 0.45 + 0.5 * Math.min(1, throttle);
        } else {
          mesh.drivePlumeGroup.visible = false;
          if (mesh.engineLight) mesh.engineLight.intensity = 0;
          if (mesh.engineGlowMat) mesh.engineGlowMat.opacity = 0.2;
        }
      }

      // 6. Glowing Radiator Fin Arrays (emissive ramp with weapon heat)
      const heat = ship.weapons?.heat || 0;
      const maxHeat = ship.weapons?.maxHeat || 100;
      const heatRatio = Math.min(1.0, heat / maxHeat);
      if (mesh.radiatorMaterial) {
        if (heatRatio > 0.7) {
          mesh.radiatorMaterial.emissive.setHex(0xffffff);
          mesh.radiatorMaterial.emissiveIntensity = 2.0 + (heatRatio - 0.7) * 4.0;
        } else if (heatRatio > 0.3) {
          mesh.radiatorMaterial.emissive.setHex(0xf97316);
          mesh.radiatorMaterial.emissiveIntensity = heatRatio * 2.2;
        } else if (heatRatio > 0.05) {
          mesh.radiatorMaterial.emissive.setHex(0x451a03);
          mesh.radiatorMaterial.emissiveIntensity = heatRatio * 1.5;
        } else {
          mesh.radiatorMaterial.emissive.setHex(0x000000);
          mesh.radiatorMaterial.emissiveIntensity = 0;
        }
      }

      // 7. 4-Quadrant Shield Opacity (skipped cleanly on unshielded hulls such as battlestar, nx01, corvette)
      const hasShields = ship.hasShields !== false && ship.hullClass !== 'battlestar' && ship.hullClass !== 'nx01' && ship.hullClass !== 'corvette' && mesh.hasShields !== false && Boolean(mesh.shieldQuads);
      const shields = ship.shields || { hp: { fore: 100, aft: 100, port: 100, starboard: 100 } };
      const maxHp = shields.maxHp || { fore: 100, aft: 100, port: 100, starboard: 100 };
      const quads = mesh.shieldQuads || {};
      const shipTeam = ship.team || team;
      const isOwnShipInPov = (cameraMode === 'helm_pov' || cameraMode === 'weapons_pov') && shipTeam === myTeam;

      if (mesh.hullRollGroup && Array.isArray(mesh.hullRollGroup.children)) {
        for (const child of mesh.hullRollGroup.children) {
          if (child === mesh.shieldGroup) {
            child.visible = hasShields;
          } else {
            child.visible = !isOwnShipInPov;
          }
        }
      }

      if (hasShields) {
        const hsRebootDur = ship.hyperspace?.rebootDuration ?? (ship.hullClass === 'battlestar' && ship.hyperspace?.rebootCause !== 'ion_surge' ? 3.5 : 7.0);
        for (const [key, qObj] of Object.entries(quads)) {
          const isOnline = ship.shields?.online
            ? ship.shields.online[key] !== false
            : !(ship.hyperspace?.state === 'jumping' || (ship.hyperspace?.state === 'rebooting' && (ship.hyperspace.rebootTimer ?? 0) < hsRebootDur));
          const hp = isOnline ? (shields.hp ? (shields.hp[key] || 0) : 0) : 0;
          const max = maxHp[key] || 100;
          const hpRatio = max > 0 ? Math.max(0, Math.min(1, hp / max)) : 0;

          if (qObj.surface && qObj.surface.material) {
            qObj.surface.material.side = isOwnShipInPov ? THREE.DoubleSide : THREE.FrontSide;
          }

          if (!isOnline || hp <= 0) {
            qObj.group.visible = false;
            qObj.surface.material.opacity = 0;
            if (qObj.surface.material.uniforms?.uOpacity) qObj.surface.material.uniforms.uOpacity.value = 0;
            qObj.wire.material.opacity = 0;
          } else {
            qObj.group.visible = true;
            if (isOwnShipInPov) {
              const surfOp = hpRatio * 0.03;
              qObj.surface.material.opacity = surfOp;
              if (qObj.surface.material.uniforms?.uOpacity) qObj.surface.material.uniforms.uOpacity.value = surfOp;
              qObj.wire.material.opacity = hpRatio * 0.08;
            } else {
              const surfOp = hpRatio * 0.10;
              qObj.surface.material.opacity = surfOp;
              if (qObj.surface.material.uniforms?.uOpacity) qObj.surface.material.uniforms.uOpacity.value = surfOp;
              qObj.wire.material.opacity = hpRatio * 0.16;
            }
          }
          if (qObj.surface.material.uniforms?.uTime) {
            qObj.surface.material.uniforms.uTime.value = this.animTime || 0;
          }
        }
      }

      // 7b. Analytic asteroid eclipse darkening (lerp smoothly toward cone factor)
      if (mesh.userData?.eclipseUniform) {
        const asteroids = options?.asteroids || this._latestAsteroids;
        const targetEclipse = computeAsteroidEclipseFactor(mesh.position, asteroids, this._sunDir);
        const curEclipse = mesh.userData.eclipseUniform.value;
        const lerpAlpha = 1 - Math.exp(-Math.max(0, dt || 0) * 8);
        mesh.userData.eclipseUniform.value = curEclipse + (targetEclipse - curEclipse) * lerpAlpha;
      }

      // 7c. Update shared hull scar cooling-ember clock & broken-subsystem electrical arcs
      if (mesh.userData?.hullScars?.mesh?.material?.uniforms?.uTime) {
        mesh.userData.hullScars.mesh.material.uniforms.uTime.value = this.animTime || 0;
      }
      this.updateSubsystemArcs3D(mesh, ship, dt);
      if (isOwnShipInPov && mesh.userData?.subsystemArcs?.lines) {
        mesh.userData.subsystemArcs.lines.visible = false;
      }

      // 8. Rotating Radar Dish & Nav Strobe Animations
      if (mesh.userData.radarDish) {
        mesh.userData.radarDish.rotation.z += dt * 2.0;
      }
      if (mesh.userData.commsDish) {
        mesh.userData.commsDish.rotation.z += dt * 1.0;
      }
      if (mesh.userData.navStrobeMat) {
        const strobePulse = 0.2 + 0.8 * Math.pow(Math.max(0, Math.sin(this.animTime * Math.PI * 2)), 6);
        mesh.userData.navStrobeMat.opacity = strobePulse;
      }

      // 9. Edge Dampening Field Amber-Gold Hull Glow & Translucent Aura
      const dampFactor = Math.max(0, Math.min(1, Number(ship.dampeningFactor ?? (ship.inDampeningField ? 1 : 0)) || 0));
      const isDampeningActive = dampFactor > 0 && mesh.visible && !isWormholeTransit && !(ship.hyperspace?.state === 'jumping' && (ship.hyperspace.jumpProgress ?? 0) >= 0.4);
      const pulse = 0.85 + 0.15 * Math.sin((this.animTime || 0) * 5.0);

      const glowMaterials = mesh.userData?.hullGlowMaterials || mesh.hullRollGroup?.userData?.hullGlowMaterials;
      if (glowMaterials) {
        for (const entry of glowMaterials) {
          if (entry.mat && entry.mat.emissive) {
            if (wormholeTint > 0) {
              entry.mat.emissive.setHex(0xc4b5fd);
              entry.mat.emissiveIntensity = (entry.baseIntensity || 0) + wormholeTint * 2.2;
            } else if (isDampeningActive) {
              entry.mat.emissive.setHex(0xf59e0b);
              entry.mat.emissiveIntensity = (entry.baseIntensity || 0) + dampFactor * 0.95 * pulse;
            } else {
              entry.mat.emissive.setHex(entry.baseColor);
              entry.mat.emissiveIntensity = entry.baseIntensity;
            }
          }
        }
      }

      const auraMesh = mesh.dampeningAuraMesh || mesh.hullRollGroup?.dampeningAuraMesh;
      if (auraMesh) {
        auraMesh.rotation.order = 'ZYX';
        auraMesh.rotation.x = rollAngle;
        auraMesh.visible = isDampeningActive;
        if (auraMesh.material) {
          const auraExtOpacity = 0.28 * dampFactor * pulse;
          const auraPovOpacity = 0.10 * dampFactor * pulse;
          auraMesh.userData = auraMesh.userData || {};
          auraMesh.userData.externalOpacity = auraExtOpacity;
          auraMesh.userData.povOpacity = auraPovOpacity;
          auraMesh.material.side = isOwnShipInPov ? THREE.BackSide : THREE.FrontSide;
          auraMesh.material.opacity = isOwnShipInPov ? auraPovOpacity : auraExtOpacity;
        }
      }
    }
  }

  /**
   * Syncs 3D Ballistic Projectiles (Lasers, Railguns, Torpedoes, Flak).
   */
  syncProjectiles3D(projectiles = [], dt = 0.016) {
    if (!projectiles) return;

    this._photonTorpedoClock = (this._photonTorpedoClock || 0) + dt;

    const activeIds = new Set();
    for (let i = 0; i < projectiles.length; i++) {
      const proj = projectiles[i];
      const id = proj.id || `proj_${i}`;
      activeIds.add(id);
      let mesh = this.projectileMeshes.get(id);

      if (mesh && mesh.userData.projType && proj.type && mesh.userData.projType !== proj.type) {
        this.scene.remove(mesh);
        this.projectileMeshes.delete(id);
        mesh = null;
      } else if (mesh && proj.type === 'laser' && Boolean(mesh.userData.turretStreak) !== Boolean(proj.turretId)) {
        this.scene.remove(mesh);
        this.projectileMeshes.delete(id);
        mesh = null;
      } else if (mesh && proj.type === 'torpedo' && mesh.userData.torpedoType !== proj.torpedoType) {
        this.scene.remove(mesh);
        this.projectileMeshes.delete(id);
        mesh = null;
      }

      if (!mesh) {
        if (proj.type === 'laser' && proj.turretId) {
          // Dreadnought turret bolt: slim triple streak, tail at the projectile (the muzzle at spawn),
          // extending FORWARD along +X (velocity) so it never covers the turret.
          const group = new THREE.Group();
          const offsets = turretBarrelOffsets(proj.turretId);
          const streak = this._getProjectileAssets().turretStreak();
          for (const off of offsets) {
            const core = new THREE.Mesh(streak.coreGeo, streak.coreMat);
            core.position.y = off;
            const glow = new THREE.Mesh(streak.glowGeo, streak.glowMat);
            glow.position.y = off;
            group.add(core, glow);
          }
          group.userData.turretStreak = true;
          mesh = group;
        } else if (proj.type === 'laser') {
          const group = new THREE.Group();
          const laser = this._getProjectileAssets().laser();
          group.add(new THREE.Mesh(laser.coreGeo, laser.coreMat));
          group.add(new THREE.Mesh(laser.glowGeo, laser.glowMat));
          mesh = group;
        } else if (proj.type === 'railgun') {
          const group = new THREE.Group();
          const isMainGun = proj.mainGun === true;
          const radius = isMainGun ? 9 : (proj.radius || 6);
          const slug = this._getProjectileAssets().railgun(isMainGun, radius);

          // High-density spherical core (Wave Motion Gun slug: blue-white)
          group.add(new THREE.Mesh(slug.coreGeo, slug.coreMat));
          // Outer plasma halo sphere
          group.add(new THREE.Mesh(slug.haloGeo, slug.haloMat));
          if (slug.outerGeo) group.add(new THREE.Mesh(slug.outerGeo, slug.outerMat));

          mesh = group;
        } else if (proj.type === 'torpedo') {
          // Photon-torpedo energy ball: shared geometries/materials (never disposed per torpedo).
          const assets = this._getPhotonTorpedoAssets();
          const spec = assets.getSpec(proj.torpedoType);
          const group = new THREE.Group();
          const core = new THREE.Mesh(assets.coreGeo, assets.coreMat);
          const halo = new THREE.Mesh(assets.haloGeo, spec.haloMat);
          const flare = new THREE.Mesh(assets.flareGeo, spec.flareMat);
          flare.scale.set(PHOTON_FLARE_SIZE * spec.size, PHOTON_FLARE_SIZE * spec.size, 1);
          flare.renderOrder = 997;
          flare.frustumCulled = false;
          const trail = new THREE.Mesh(assets.trailGeo, spec.trailMat);
          trail.scale.set(spec.size, spec.size, spec.size);
          group.add(core, halo, flare, trail);

          const idHash = hashStr(String(id));
          group.userData.photonTorpedo = true;
          group.userData.flare = flare;
          group.userData.flareAngle = (idHash / 4294967296) * Math.PI * 2;
          group.userData.pulsePhase = (((idHash >>> 7) % 1024) / 1024) * Math.PI * 2;
          group.userData.torpedoType = proj.torpedoType;
          mesh = group;
        } else {
          mesh = new THREE.Mesh(
            new THREE.SphereGeometry(proj.radius || 30, 16, 16),
            new THREE.MeshBasicMaterial({ color: 0xf43f5e, wireframe: true, transparent: true, opacity: 0.7 })
          );
        }

        mesh.userData.projType = proj.type;
        this.projectileMeshes.set(id, mesh);
        this.scene.add(mesh);
      }

      const px = proj.pos?.x ?? proj.x ?? 0;
      const py = -(proj.pos?.y ?? proj.y ?? 0);
      const pz = proj.pos?.z ?? proj.z ?? 0;
      mesh.position.set(px, py, pz);

      const vx = proj.vel?.x ?? proj.vx ?? 0;
      const vy = -(proj.vel?.y ?? proj.vy ?? 0);
      const vz = proj.vel?.z ?? proj.vz ?? 0;
      const vh = Math.hypot(vx, vy);
      mesh.rotation.order = 'ZYX';
      mesh.rotation.z = Math.atan2(vy, vx);
      mesh.rotation.y = -Math.atan2(vz, Math.max(1e-4, vh));

      if (mesh.userData.photonTorpedo) {
        const pulse = 1 + PHOTON_PULSE_AMPLITUDE * Math.sin(this._photonTorpedoClock * PHOTON_PULSE_RATE + mesh.userData.pulsePhase);
        mesh.scale.set(pulse, pulse, pulse);
        const flare = mesh.userData.flare;
        if (flare && this.camera3d) {
          // flare world quaternion = camera quaternion * rotZ(angle); group is a direct scene child.
          _photonScratchQ1.copy(mesh.quaternion).invert();
          _photonScratchQ2.setFromAxisAngle(_PHOTON_AXIS_Z, mesh.userData.flareAngle);
          flare.quaternion.copy(_photonScratchQ1).multiply(this.camera3d.quaternion).multiply(_photonScratchQ2);
        }
      }
    }

    for (const [id, mesh] of this.projectileMeshes.entries()) {
      if (!activeIds.has(id)) {
        this.scene.remove(mesh);
        this.projectileMeshes.delete(id);
      }
    }

    // One uTime step per call for every shared flare material (never per torpedo).
    if (this._photonTorpedoAssets) this._photonTorpedoAssets.advance(dt);
  }

  /**
   * Shared geometries and materials for laser, turret-streak and railgun projectiles. Built lazily, keyed
   * by the projectile's variant (railgun by `${isMainGun}:${radius}`), and never disposed on prune or in
   * clearEffects3D, so every projectile of one kind reuses the same GPU resources.
   */
  _getProjectileAssets() {
    if (this._projectileAssets) return this._projectileAssets;
    let turret = null;
    let laser = null;
    const railgunCache = new Map();
    this._projectileAssets = {
      turretStreak() {
        if (!turret) {
          const coreGeo = new THREE.CylinderGeometry(TURRET_STREAK_CORE_R, TURRET_STREAK_CORE_R, TURRET_STREAK_CORE_LEN, 6);
          coreGeo.rotateZ(Math.PI / 2);
          coreGeo.translate(TURRET_STREAK_CORE_LEN / 2, 0, 0);
          const glowGeo = new THREE.CylinderGeometry(TURRET_STREAK_GLOW_R, TURRET_STREAK_GLOW_R, TURRET_STREAK_GLOW_LEN, 8);
          glowGeo.rotateZ(Math.PI / 2);
          glowGeo.translate(TURRET_STREAK_GLOW_LEN / 2, 0, 0);
          turret = {
            coreGeo,
            glowGeo,
            coreMat: new THREE.MeshBasicMaterial({ color: 0xffffff }),
            glowMat: new THREE.MeshBasicMaterial({
              color: 0x38bdf8,
              transparent: true,
              opacity: 0.55,
              blending: THREE.AdditiveBlending,
              depthWrite: false,
            }),
          };
        }
        return turret;
      },
      laser() {
        if (!laser) {
          const coreGeo = new THREE.CylinderGeometry(1.0, 1.0, 28, 8);
          coreGeo.rotateZ(Math.PI / 2);
          const glowGeo = new THREE.CylinderGeometry(2.5, 2.5, 32, 8);
          glowGeo.rotateZ(Math.PI / 2);
          laser = {
            coreGeo,
            glowGeo,
            coreMat: new THREE.MeshBasicMaterial({ color: 0xffffff }),
            glowMat: new THREE.MeshBasicMaterial({
              color: 0x38bdf8,
              transparent: true,
              opacity: 0.65,
              blending: THREE.AdditiveBlending,
              depthWrite: false,
            }),
          };
        }
        return laser;
      },
      railgun(isMainGun, radius) {
        const key = `${isMainGun}:${radius}`;
        let set = railgunCache.get(key);
        if (!set) {
          set = {
            coreGeo: new THREE.SphereGeometry(radius, 16, 16),
            coreMat: new THREE.MeshBasicMaterial({ color: isMainGun ? 0xeaf6ff : 0xc084fc }),
            haloGeo: new THREE.SphereGeometry(radius * (isMainGun ? 2.0 : 1.45), 16, 16),
            haloMat: new THREE.MeshBasicMaterial({
              color: isMainGun ? 0x38bdf8 : 0x818cf8,
              transparent: true,
              opacity: isMainGun ? 0.6 : 0.5,
              blending: THREE.AdditiveBlending,
              depthWrite: false,
            }),
            outerGeo: null,
            outerMat: null,
          };
          if (isMainGun) {
            set.outerGeo = new THREE.SphereGeometry(radius * 3.4, 16, 16);
            set.outerMat = new THREE.MeshBasicMaterial({
              color: 0x0ea5e9,
              transparent: true,
              opacity: 0.25,
              blending: THREE.AdditiveBlending,
              depthWrite: false,
            });
          }
          railgunCache.set(key, set);
        }
        return set;
      },
    };
    return this._projectileAssets;
  }

  /**
   * Lazily builds the shared photon-torpedo assets: geometries once, one material set per torpedo type.
   * These are shared by every torpedo mesh and are never disposed with a torpedo.
   */
  _getPhotonTorpedoAssets() {
    if (this._photonTorpedoAssets) return this._photonTorpedoAssets;
    const trailGeo = new THREE.ConeGeometry(PHOTON_TRAIL_RADIUS, PHOTON_TRAIL_LENGTH, 12, 1, true);
    trailGeo.rotateZ(Math.PI / 2); // apex +Y -> -X
    trailGeo.translate(-PHOTON_TRAIL_LENGTH / 2, 0, 0); // base at the ball, tip at -length
    const specs = new Map();
    const assets = {
      coreGeo: new THREE.SphereGeometry(2.2, 16, 12),
      haloGeo: new THREE.SphereGeometry(5.5, 16, 12),
      flareGeo: new THREE.PlaneGeometry(1, 1),
      trailGeo,
      coreMat: new THREE.MeshBasicMaterial({ color: 0xfff4e8 }),
      specs,
      getSpec(torpedoType) {
        const def = PHOTON_TORPEDO_STYLES[torpedoType] || PHOTON_TORPEDO_STYLES.standard;
        let spec = specs.get(def.key);
        if (!spec) {
          const additive = (opacity, extra = {}) => new THREE.MeshBasicMaterial({
            color: def.tint,
            transparent: true,
            opacity,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            ...extra,
          });
          spec = {
            tint: def.tint,
            size: def.size,
            haloMat: additive(0.55),
            trailMat: additive(0.3, { side: THREE.DoubleSide }),
            flareMat: createPhotonFlareMaterial(def.tint),
          };
          specs.set(def.key, spec);
        }
        return spec;
      },
      advance(dt) {
        for (const spec of specs.values()) spec.flareMat.uniforms.uTime.value += dt;
      },
    };
    this._photonTorpedoAssets = assets;
    return assets;
  }

  /**
   * Adds camera-shake trauma from an explosion beat, attenuated by distance from the 3D camera.
   */
  addExplosionTrauma(exp, amount) {
    const cam = this.camera3d;
    if (!cam || !exp || !exp.group) return;
    const d = cam.position.distanceTo(exp.group.position);
    const ratio = d / (1500 * exp.scale);
    const k = 1 / (1 + ratio * ratio);
    this.explosionShake = Math.min(1.5, (this.explosionShake || 0) + amount * k);
  }

  /**
   * Removes an explosion from the scene and disposes its per-explosion geometries and materials.
   * Shared cached textures (e.g. debris skin maps) are intentionally never disposed.
   */
  disposeExplosion3D(exp) {
    if (!exp) return;
    if (exp.light) {
      this._releaseExplosionLight(exp.light);
      exp.light = null;
    }
    if (exp.group) {
      this.scene.remove(exp.group);
      const seen = new Set();
      exp.group.traverse((obj) => {
        const geo = obj.geometry;
        if (geo && !seen.has(geo)) {
          seen.add(geo);
          geo.dispose?.();
        }
        const mats = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : []);
        for (const m of mats) {
          if (!seen.has(m)) {
            seen.add(m);
            m.dispose?.();
          }
        }
      });
    }
  }

  /**
   * Triggers an authoritative, staged 3D ship destruction: initial blast, a chain of
   * 9 accelerating secondary detonations, a climax at t=1.6s (core, shockwave shell,
   * extra rings, second fragment wave) and a smoke tail. Runs on a real-time clock.
   */
  triggerShipExplosion3D(shipId, pos, hullClass = 'frigate', team = 'alpha', options = null) {
    if (this.explodedShips.has(shipId)) return;
    this.explodedShips.add(shipId);

    const rng = createPrng(hashStr(`${shipId}:${hullClass}:${team}`));
    const seedPhase = rng() * Math.PI * 2;

    // Optional { scale, color, angle, pitch, rollAngle }: scale multiplies every size/radius/velocity,
    // color tints glare, rings and fireball, and custom scale disables hull-length distribution (e.g. derelict).
    const hasCustomScale = options?.scale !== undefined;
    const optScale = Number.isFinite(options?.scale) ? options.scale : 1;
    const tintHex = options?.color !== undefined ? options.color : null;
    const baseHullScale = HULL_EXPLOSION_SCALES[hullClass] ?? HULL_EXPLOSION_SCALES.frigate;
    const scale = baseHullScale * optScale;
    const L = hasCustomScale ? 0 : (HULL_EXPLOSION_LENGTHS[hullClass] ?? HULL_EXPLOSION_LENGTHS.frigate);
    const refMesh = !hasCustomScale ? this.shipMeshes?.get(shipId) : null;
    const shipAngle = Number.isFinite(options?.angle)
      ? options.angle
      : (refMesh ? -(refMesh.rotation?.z || 0) : 0);
    const shipPitch = Number.isFinite(options?.pitch)
      ? options.pitch
      : (refMesh ? -(refMesh.rotation?.y || 0) : 0);
    const shipRoll = Number.isFinite(options?.rollAngle)
      ? options.rollAngle
      : (refMesh?.hullRollGroup?.rotation?.x || 0);
    const hullQuat = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(0, -shipPitch, -shipAngle, 'ZYX')
    ).multiply(
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), shipRoll)
    );
    const teamColorHex = tintHex !== null ? tintHex : getAlliance(team).colorHex;
    const CLIMAX_T = 1.6;

    // Cap concurrent explosions
    while (this.explosions3D.length >= this._fxCount(4, 1)) {
      this.disposeExplosion3D(this.explosions3D.shift());
    }

    const group = new THREE.Group();
    group.name = `explosion_${shipId}`;
    group.position.set(pos?.x || 0, -(pos?.y || 0), pos?.z || 0);

    const unitSphere = new THREE.SphereGeometry(1, 24, 18);
    const addMat = (color, opacity) => new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const plasmaTint = tintHex !== null ? tintHex : teamColorHex;
    const plasmaTintMix = tintHex !== null ? 0.35 : 0.10;
    const addPlasmaSphere = (opts, visible = true) => {
      const mat = createExplosionPlasmaMaterial({
        tint: plasmaTint,
        tintMix: plasmaTintMix,
        ...opts,
      });
      const m = new THREE.Mesh(unitSphere, mat);
      m.visible = visible;
      group.add(m);
      return m;
    };
    const randInSphere = (r) => {
      for (let n = 0; n < 8; n++) {
        const x = (rng() * 2 - 1);
        const y = (rng() * 2 - 1);
        const z = (rng() * 2 - 1);
        if (x * x + y * y + z * z <= 1) return { x: x * r, y: y * r, z: z * r };
      }
      return { x: 0, y: 0, z: 0 };
    };
    const hullDistributedPos = (alongFrac, radialScale) => {
      let lx, ly, lz;
      if (L > 0) {
        lx = alongFrac * L;
        const theta = rng() * Math.PI * 2;
        const r = Math.sqrt(rng()) * radialScale;
        ly = r * Math.cos(theta);
        lz = r * Math.sin(theta);
      } else {
        const sOff = randInSphere(radialScale);
        lx = sOff.x;
        ly = sOff.y;
        lz = sOff.z;
      }
      const v = new THREE.Vector3(lx, ly, lz).applyQuaternion(hullQuat);
      return { x: v.x, y: v.y, z: v.z };
    };

    // 1. Blast core and outer fireball
    const core = addPlasmaSphere({
      color: 0xffffff,
      opacity: 1.0,
      noiseScale: 2.6,
      displace: 0.06,
      fresnelPow: 1.8,
      hotBias: 0.55,
      crustStrength: 0.15,
    });
    core.scale.setScalar(20 * scale);
    const fireball = addPlasmaSphere({
      color: 0xfff4c2,
      opacity: 0.9,
      noiseScale: 2.8,
      displace: 0.14,
      fresnelPow: 1.55,
      hotBias: 0.20,
      crustStrength: 0.85,
    });
    fireball.scale.setScalar(40 * scale);

    // 1b. Turbulent fireball puffs (distributed across [-0.40 * L, +0.40 * L])
    const puffs = [];
    for (let i = 0; i < this._fxCount(10, 3); i++) {
      const mesh = addPlasmaSphere({
        color: 0xffe9a8,
        opacity: 0.55,
        noiseScale: 3.2,
        displace: 0.18,
        fresnelPow: 1.75,
        hotBias: 0.10,
        crustStrength: 0.92,
        seed: (i + 1) * 0.173 + rng() * 0.05,
      });
      const off = hullDistributedPos((rng() * 2 - 1) * 0.40, L > 0 ? 0.07 * L : 30 * scale);
      mesh.position.set(off.x, off.y, off.z);
      puffs.push({ mesh, rate: 0.7 + rng() * 0.6, size: (0.7 + rng() * 0.6) });
    }

    // 2. Flash glare (camera-facing additive sprite)
    const glare = this._makeWormholeGlare(tintHex !== null ? tintHex : 0xffe2b0);
    glare.visible = false;
    group.add(glare);

    // 3. Dynamic PointLight (pooled on scene; never added to exp.group)
    const light = this._acquireExplosionLight(pos, scale);
    if (light) {
      light.intensity = 60 * scale;
    }

    // 4. Shockwave rings: 2 initial, 2 climax rings
    const makeRing = (radius, tube, color, opacity, visible, ringIndex) => {
      const mat = createExplosionRingMaterial({
        color,
        opacity,
        tint: teamColorHex,
        tintMix: (ringIndex === 1 || ringIndex === 2) ? 0.55 : (tintHex !== null ? 0.35 : 0.12),
        tube,
        seed: 0.13 * ringIndex + rng() * 0.07,
      });
      const mesh = new THREE.Mesh(new THREE.TorusGeometry(radius, tube, 14, 64), mat);
      mesh.visible = visible;
      group.add(mesh);
      return mesh;
    };
    const ring1 = makeRing(12 * scale, 1.5 * scale, 0xfef08a, 0.85, true, 0);
    const ring2 = makeRing(14 * scale, 1.5 * scale, teamColorHex, 0.75, true, 1);
    ring2.rotation.x = Math.PI / 3;
    ring2.rotation.y = Math.PI / 4;
    const ring3 = makeRing(30 * scale, 3.0 * scale, teamColorHex, 0.8, false, 2);
    const ring4 = makeRing(26 * scale, 2.5 * scale, 0xffffff, 0.7, false, 3);
    ring4.rotation.x = Math.PI / 2.4;
    ring4.rotation.y = -Math.PI / 5;

    // 5. Climax core and spherical shockwave shell
    const climaxCore = addPlasmaSphere({
      color: 0xffffff,
      opacity: 1.0,
      noiseScale: 2.6,
      displace: 0.06,
      fresnelPow: 1.8,
      hotBias: 0.55,
      crustStrength: 0.15,
    }, false);
    const shock = new THREE.Mesh(
      unitSphere,
      createExplosionShockMaterial({
        color: new THREE.Color(teamColorHex).lerp(new THREE.Color(0xffffff), 0.55),
        opacity: 0.35,
        seed: rng(),
      })
    );
    shock.visible = false;
    group.add(shock);

    // 6. Secondary detonation chain (accelerating, distributed across bow, midships, and stern)
    const secBins = [0, 1, 2, 3, 4, 5, 6, 7, 8];
    for (let k = secBins.length - 1; k > 0; k--) {
      const j = Math.floor(rng() * (k + 1));
      const tmp = secBins[k];
      secBins[k] = secBins[j];
      secBins[j] = tmp;
    }
    const secondaries = [];
    for (let i = 0; i < 9; i++) {
      const t = 0.1 + 1.45 * (1 - Math.pow(1 - i / 9, 1.8));
      const mesh = addPlasmaSphere({
        color: 0xffffff,
        opacity: 1.0,
        noiseScale: 2.6,
        displace: 0.08,
        fresnelPow: 1.75,
        hotBias: 0.50,
        crustStrength: 0.25,
        seed: (i + 1) * 0.27 + rng() * 0.08,
      }, false);
      const alongFrac = ((secBins[i] + 0.15 + rng() * 0.7) / 9 - 0.5) * 0.90;
      const off = hullDistributedPos(alongFrac, L > 0 ? Math.max(8 * scale, 0.08 * L) : 45 * scale);
      mesh.position.set(off.x, off.y, off.z);
      secondaries.push({ mesh, t, radius: (8 + 14 * i / 8) * scale, fired: false });
    }

    // 7. Smoke / plasma cloud (normal blending, appears after climax along hull footprint)
    const smokeBins = [0, 1, 2, 3, 4, 5];
    for (let k = smokeBins.length - 1; k > 0; k--) {
      const j = Math.floor(rng() * (k + 1));
      const tmp = smokeBins[k];
      smokeBins[k] = smokeBins[j];
      smokeBins[j] = tmp;
    }
    const smoke = [];
    const smokeA = new THREE.Color(0x1e1b2e);
    const smokeB = new THREE.Color(0x3b2f4a);
    for (let i = 0; i < 6; i++) {
      const alongFrac = ((smokeBins[i] + 0.15 + rng() * 0.7) / 6 - 0.5) * 0.80;
      const off = hullDistributedPos(alongFrac, L > 0 ? 0.12 * L : 80 * scale);
      const mat = createExplosionSmokeMaterial({
        color: smokeA.clone().lerp(smokeB, rng()),
        opacity: 0,
        tint: tintHex !== null ? tintHex : 0xff7a1a,
        tintMix: 0.35,
        seed: 0.21 * i + rng() * 0.1,
        blastDir: new THREE.Vector3(-off.x, -off.y, -off.z),
        displace: 0.16,
      });
      const mesh = new THREE.Mesh(unitSphere, mat);
      mesh.visible = false;
      mesh.position.set(off.x, off.y, off.z);
      group.add(mesh);
      smoke.push({
        mesh,
        startAt: CLIMAX_T + 0.08 * i,
        size: (180 + rng() * 140) * scale,
        vx: (rng() - 0.5) * 20 * scale,
        vy: (rng() - 0.5) * 20 * scale,
        vz: (rng() - 0.5) * 20 * scale,
      });
    }

    // 8. Tumbling wreckage shards, hull chunks and embers (half launch at the climax)
    const debrisSkin = getDebrisSkinBitmaps();
    const FRAG_COUNT = 2 * this._fxCount(24, 6);
    const halfFrags = FRAG_COUNT / 2;
    const fragments = [];
    for (let i = 0; i < FRAG_COUNT; i++) {
      const secondWave = i >= halfFrags;
      const waveIdx = secondWave ? (i - halfFrags) : i;
      const isHullChunk = i % 2 === 0 && (secondWave ? waveIdx < Math.max(8, Math.floor(halfFrags * 0.65)) : waveIdx < 6);
      let fragMesh;
      const baseOpacity = 0.95;
      const isEmber = i % 2 !== 0;
      if (!isEmber) {
        const dims = isHullChunk ? [12, 8, 2.5] : [4, 2.5, 0.8];
        const plateGeo = new THREE.BoxGeometry(dims[0] * scale, dims[1] * scale, dims[2] * scale);
        const plateMat = new THREE.MeshBasicMaterial({
          color: 0xe2e8f0,
          map: debrisSkin.map,
          transparent: true,
          opacity: baseOpacity,
        });
        fragMesh = new THREE.Mesh(plateGeo, plateMat);
      } else {
        const sparkGeo = new THREE.OctahedronGeometry(2 * scale);
        const sparkColor = (i % 4 === 1) ? 0xfbbf24 : 0xf97316;
        fragMesh = new THREE.Mesh(sparkGeo, addMat(sparkColor, baseOpacity));
      }

      const alongFrac = secondWave ? (rng() * 2 - 1) * 0.45 : (rng() * 2 - 1) * 0.35;
      const fragOff = hullDistributedPos(alongFrac, L > 0 ? 0.06 * L : 8 * scale);
      fragMesh.position.set(fragOff.x, fragOff.y, fragOff.z);

      let speed = isHullChunk ? (15 + rng() * 30) * scale : (60 + rng() * 180) * scale;
      if (secondWave) speed *= isHullChunk ? 1.1 : 1.6;
      const theta = (i / FRAG_COUNT) * Math.PI * 2 + (rng() - 0.5) * 0.3;
      const phi = (rng() - 0.5) * Math.PI;
      const vx = speed * Math.cos(phi) * Math.cos(theta);
      const vy = speed * Math.cos(phi) * Math.sin(theta);
      const vz = speed * Math.sin(phi);
      const spin = isHullChunk ? 1.0 : 6;
      const rx = (rng() - 0.5) * spin;
      const ry = (rng() - 0.5) * spin;
      const rz = (rng() - 0.5) * spin;

      fragMesh.visible = !secondWave;
      group.add(fragMesh);
      fragments.push({
        mesh: fragMesh, vx, vy, vz, rx, ry, rz, baseOpacity,
        launchAt: secondWave ? CLIMAX_T : 0,
        isEmber,
        emberPhase: rng() * Math.PI * 2,
        dragBase: isHullChunk ? 0.995 : 0.96,
      });
    }

    this.scene.add(group);
    const entry = {
      id: shipId,
      group,
      core,
      fireball,
      light,
      rings: [ring1, ring2, ring3, ring4],
      fragments,
      puffs,
      glare,
      climaxCore,
      shock,
      secondaries,
      smoke,
      seedPhase,
      climaxAt: CLIMAX_T,
      climaxFired: false,
      lightBump: 0,
      life: 0,
      maxLife: 7.0,
      scale,
      tint: tintHex !== null ? new THREE.Color(tintHex) : null,
    };
    this.explosions3D.push(entry);
    this.addExplosionTrauma(entry, 0.6);

    // 2D fallback burst particles
    const x = pos?.x || 0;
    const y = -(pos?.y || 0);
    for (let p = 0; p < 70; p++) {
      const angle = rng() * Math.PI * 2;
      const spd = 50 + rng() * 260;
      this.fxParticles.push({
        x, y,
        vx: Math.cos(angle) * spd,
        vy: Math.sin(angle) * spd,
        life: 1.2 + rng() * 1.8,
        maxLife: 3.0,
        color: p % 2 === 0 ? '#fbbf24' : '#f97316',
      });
    }
  }

  /**
   * Advances one staged explosion by real dt (exp.life already advanced).
   */
  updateExplosion3D(exp, dt) {
    const t = exp.life;
    const sc = exp.scale;
    const tc = t - exp.climaxAt; // time since climax (negative before)
    const clamp01 = (v) => Math.max(0, Math.min(1, v));
    const smooth = (v) => { const c = clamp01(v); return c * c * (3 - 2 * c); };
    const easeOut = (v) => 1 - Math.pow(1 - clamp01(v), 2);
    const cool = (target, u) => {
      const c = clamp01(u) * 3;
      if (c < 1) target.lerpColors(EXPLOSION_COLOR_WHITE, EXPLOSION_COLOR_YELLOW, c);
      else if (c < 2) target.lerpColors(EXPLOSION_COLOR_YELLOW, EXPLOSION_COLOR_ORANGE, c - 1);
      else target.lerpColors(EXPLOSION_COLOR_ORANGE, EXPLOSION_COLOR_RED, c - 2);
    };
    const stepUniforms = (mesh, progress) => {
      const uniforms = mesh?.material?.uniforms;
      if (!uniforms) return;
      if (uniforms.uTime) uniforms.uTime.value += dt;
      if (uniforms.uProgress) uniforms.uProgress.value = clamp01(progress);
    };

    // Climax beat
    if (!exp.climaxFired && t >= exp.climaxAt) {
      exp.climaxFired = true;
      exp.lightBump += 60 * sc;
      this.addExplosionTrauma(exp, 1.0);
      exp.climaxCore.visible = true;
      exp.shock.visible = true;
      exp.rings[2].visible = true;
      exp.rings[3].visible = true;
      for (const s of exp.smoke) s.mesh.visible = true;
    }

    // Secondary detonations
    for (const sec of exp.secondaries) {
      if (!sec.fired && t >= sec.t) {
        sec.fired = true;
        sec.mesh.visible = true;
        exp.lightBump += 25 * sc;
        this.addExplosionTrauma(exp, 0.12);
      }
      if (sec.fired) {
        const u = t - sec.t;
        if (u > 0.7) {
          sec.mesh.visible = false;
        } else {
          sec.mesh.scale.setScalar(Math.max(0.001, sec.radius * easeOut(u / 0.18)));
          sec.mesh.material.opacity = u < 0.18 ? 1.0 : Math.max(0, 1.0 - (u - 0.18) / 0.5);
          sec.mesh.material.color.lerpColors(EXPLOSION_COLOR_WHITE, EXPLOSION_COLOR_ORANGE, clamp01(u / 0.68));
          stepUniforms(sec.mesh, u / 0.7);
        }
      }
    }

    // Core
    if (exp.core) {
      exp.core.scale.setScalar((20 + 60 * easeOut(t / 1.0)) * sc);
      exp.core.material.opacity = Math.max(0, 1.0 - smooth((t - 0.1) / 1.4));
      exp.core.visible = exp.core.material.opacity > 0.002;
      stepUniforms(exp.core, t / 1.5);
    }

    // Fireball (cools white -> yellow -> orange -> red)
    if (exp.fireball) {
      const grow = 40 + 160 * easeOut(t / 3.0) + 120 * easeOut(tc / 1.2);
      exp.fireball.scale.setScalar(grow * sc);
      cool(exp.fireball.material.color, t / 4.5);
      if (exp.tint) exp.fireball.material.color.lerp(exp.tint, 0.35);
      exp.fireball.material.opacity = 0.9 * (1.0 - smooth((t - 2.0) / 2.6));
      exp.fireball.visible = exp.fireball.material.opacity > 0.002;
      stepUniforms(exp.fireball, t / 4.6);
    }
    for (const puff of exp.puffs) {
      const age = t / puff.rate;
      puff.mesh.scale.setScalar((18 + 80 * easeOut(age / 3.0)) * puff.size * sc);
      cool(puff.mesh.material.color, age / 4.0);
      if (exp.tint) puff.mesh.material.color.lerp(exp.tint, 0.35);
      puff.mesh.material.opacity = 0.55 * (1.0 - smooth((age - 1.2) / 2.6));
      puff.mesh.visible = puff.mesh.material.opacity > 0.002;
      stepUniforms(puff.mesh, age / 3.8);
    }

    // Climax core and shockwave shell
    if (exp.climaxFired) {
      exp.climaxCore.scale.setScalar(Math.max(0.001, 160 * sc * easeOut(tc / 0.5)));
      exp.climaxCore.material.opacity = Math.max(0, 1.0 - smooth(tc / 1.0));
      exp.climaxCore.visible = exp.climaxCore.material.opacity > 0.002;
      stepUniforms(exp.climaxCore, tc / 1.0);

      exp.shock.scale.setScalar(Math.max(0.001, 700 * sc * easeOut(tc / 1.6)));
      exp.shock.material.opacity = 0.35 * Math.max(0, 1.0 - tc / 1.6);
      exp.shock.visible = tc < 1.6;
      stepUniforms(exp.shock, tc / 1.6);
    }

    // Rings
    const r = exp.rings;
    for (let i = 0; i < r.length; i++) {
      if (i < 2) {
        const u = t / 3.5;
        const s = 1 + 24 * sc * easeOut(u);
        r[i].scale.setScalar(s);
        r[i].material.opacity = Math.max(0, (i === 0 ? 0.85 : 0.75) * (1.0 - u));
        r[i].visible = u < 1;
        stepUniforms(r[i], t / 3.5);
      } else if (exp.climaxFired) {
        const u = tc / 2.4;
        r[i].scale.setScalar(1 + 40 * sc * easeOut(u));
        r[i].material.opacity = Math.max(0, (i === 2 ? 0.8 : 0.7) * (1.0 - u));
        r[i].visible = u < 1;
        stepUniforms(r[i], tc / 2.4);
      }
    }

    // Glare: spike at t=0 and at the climax
    if (exp.glare) {
      const i1 = 2.2 * Math.pow(Math.max(0, 1 - t / 0.35), 2);
      const i2 = tc >= 0 ? 3.0 * Math.pow(Math.max(0, 1 - tc / 0.6), 2) : 0;
      const inten = Math.max(i1, i2);
      exp.glare.visible = inten > 0.01;
      if (exp.glare.visible) {
        exp.glare.material.uniforms.uI.value = inten;
        const size = (i2 > i1 ? 1400 : 700) * sc;
        exp.glare.scale.set(size, size, 1);
        if (this.camera3d) exp.glare.quaternion.copy(this.camera3d.quaternion);
      }
    }

    // Light: flickering crescendo, climax spike, decay to zero by t=4
    if (exp.light) {
      exp.lightBump *= Math.exp(-8 * dt);
      const flicker = 0.5 + 0.5 * (0.65 * Math.sin(t * 47.0 + (exp.seedPhase || 0)) + 0.35 * Math.sin(t * 89.0 + (exp.seedPhase || 0) * 1.7));
      let inten;
      if (!exp.climaxFired) {
        inten = 60 * sc * (0.45 + 0.55 * Math.exp(-t * 2.5)) * (0.75 + 0.25 * flicker);
      } else {
        inten = 120 * sc * Math.exp(-tc * 1.6) * (1 - smooth(tc / 2.4)) * (0.85 + 0.15 * flicker);
      }
      inten += exp.lightBump;
      if (t >= 4.0) inten = 0;
      exp.light.intensity = Math.max(0, inten);
      exp.light.color.lerpColors(EXPLOSION_LIGHT_HOT, EXPLOSION_LIGHT_COOL, clamp01(t / 4.0));
    }

    // Smoke tail
    for (const s of exp.smoke) {
      const age = t - s.startAt;
      if (age < 0) continue;
      s.mesh.position.x += s.vx * dt;
      s.mesh.position.y += s.vy * dt;
      s.mesh.position.z += s.vz * dt;
      const span = Math.max(0.1, exp.maxLife - s.startAt);
      s.mesh.scale.setScalar(Math.max(0.001, s.size * (0.3 + 0.7 * easeOut(age / 3.0))));
      s.mesh.material.opacity = 0.75 * smooth(age / 0.6) * (1.0 - smooth(age / span));
      stepUniforms(s.mesh, age / span);
    }

    // Fragments
    const baseDrag = dt * 60;
    for (const frag of exp.fragments) {
      if (t < frag.launchAt) continue;
      frag.mesh.visible = true;
      const drag = Math.pow(frag.dragBase, baseDrag);
      frag.mesh.position.x += frag.vx * dt;
      frag.mesh.position.y += frag.vy * dt;
      frag.mesh.position.z += frag.vz * dt;
      frag.mesh.rotation.x += frag.rx * dt;
      frag.mesh.rotation.y += frag.ry * dt;
      frag.mesh.rotation.z += frag.rz * dt;
      frag.vx *= drag;
      frag.vy *= drag;
      frag.vz *= drag;
      const age = t - frag.launchAt;
      const fadeSpan = Math.max(0.1, exp.maxLife - frag.launchAt - 1.5);
      let op = frag.baseOpacity * (1.0 - smooth((age - 1.5) / fadeSpan));
      if (frag.isEmber) op *= 0.6 + 0.4 * (0.5 + 0.5 * Math.sin(t * 34.0 + (frag.emberPhase || 0)));
      frag.mesh.material.opacity = Math.max(0, op);
    }
  }

  /**
   * Maps an asteroid / fragment destruction event to a dust cloud. Position and radius come from
   * the event when present, otherwise from the matching sector record.
   * @param {object} ev asteroid_destroyed | asteroid_fragment_destroyed
   * @param {object|null} sector
   */
  spawnBreakupDustFromEvent(ev, sector = null) {
    const isFragment = ev.type === 'asteroid_fragment_destroyed';
    const id = isFragment ? (ev.fragmentId ?? ev.id) : (ev.asteroidId ?? ev.id);
    const list = (isFragment ? sector?.asteroidFragments : sector?.asteroids) || [];
    const rec = id !== undefined ? list.find(r => r && r.id === id) : null;
    const pos = ev.pos ?? rec?.pos ?? { x: 0, y: 0, z: 0 };
    const radius = ev.radius ?? rec?.radius ?? (isFragment ? 20 : 100);
    const idPart = id !== undefined ? id : `${Math.round(pos.x ?? 0)}_${Math.round(pos.y ?? 0)}_${Math.round(pos.z ?? 0)}`;
    this.spawnDustCloud3D(`${ev.type}:${idPart}`, pos, radius, isFragment ? 2 : 1);
  }

  /**
   * Syncs 3D Dynamic Particle FX from instantaneous combat events and advances
   * all active explosions and debris in 3D scene.
   */
  syncParticles3D(events = [], dt = 0.016, slowMoActive = false, sector = null) {
    const effDt = slowMoActive ? dt * 0.55 : dt;

    // 1. Process new combat events
    if (events && events.length > 0) {
      for (const ev of events) {
        if (!ev) continue;

        if (ev.type === 'debris_wormhole_enter' || ev.type === 'debris_wormhole_exit') {
          this.spawnDebrisWormholeFlash(ev);
          continue;
        }

        // Dreadnought/Frigate laser volley: muzzle flash at each turret barrel tip (no-op for other hulls)
        if (ev.type === 'laser_fired') {
          this.spawnTurretMuzzleFlashes(ev);
          continue;
        }

        // Corvette/Frigate railgun muzzle flash & sparks (Main Gun uses WaveMotionFx)
        if (ev.type === 'railgun_fired') {
          if (!ev.mainGun) this.spawnRailgunMuzzleFlash(ev);
          continue;
        }

        // Bow torpedo tube launch flash
        if (ev.type === 'torpedo_launched') {
          if (ev.tubePos) this.spawnTorpedoMuzzleFlash(ev);
          continue;
        }

        if (ev.type === 'killing_blow') {
          const victimId = ev.victimId || ev.shipId || 'unknown';
          const team = ev.victimTeam || (victimId.includes('omega') ? 'omega' : 'alpha');
          this.triggerShipExplosion3D(victimId, ev.pos, ev.hullClass || 'frigate', team);
          continue;
        }

        if (ev.type === 'derelict_destroyed') {
          // Keyed per derelict (never a ship id); explodedShips dedupes re-processed events.
          const derelictKey = `derelict:${ev.derelictId ?? 'munitions'}`;
          this.triggerShipExplosion3D(derelictKey, ev.pos, 'corvette', 'alpha', { scale: 0.6, color: 0xf59e0b });
          continue;
        }

        if (ev.type === 'km_hostile_warp_in') {
          if (!this._sparkEventSeen) this._sparkEventSeen = new WeakSet();
          if (this._sparkEventSeen.has(ev)) continue;
          this._sparkEventSeen.add(ev);
          this.spawnWarpFlash(ev.pos, 0xf43f5e);
          continue;
        }

        if (ev.type === 'km_transport_destroyed') {
          const transportKey = `km_transport:${ev.transportId ?? 'km_transport'}`;
          this.triggerShipExplosion3D(transportKey, ev.pos, 'frigate', 'alpha', { scale: 0.85, color: 0xf59e0b });
          continue;
        }

        if (ev.type === 'asteroid_destroyed' || ev.type === 'asteroid_fragment_destroyed') {
          this.spawnBreakupDustFromEvent(ev, sector);
        }

        const hitEventTypes = [
          'torpedo_hit',
          'railgun_hit',
          'laser_hit',
          'asteroid_hit',
          'asteroid_destroyed',
          'derelict_hit',
          'km_transport_hit',
          'flak_burst',
          'collision',
          'hull_scrape',
        ];

        // Dreadnought flak: mount flashes and sparks are added on top of the generic burst below
        const flakMountOrigins = ev.type === 'flak_burst' ? this.spawnFlakMountMuzzleFlashes(ev) : [];

        if (hitEventTypes.includes(ev.type)) {
          // The same events array is re-processed on every animation frame until the next snapshot;
          // each event object spawns its sparks exactly once.
          if (!this._sparkEventSeen) this._sparkEventSeen = new WeakSet();
          if (this._sparkEventSeen.has(ev)) continue;
          this._sparkEventSeen.add(ev);

          let count = 8;
          let colors = [0xfbbf24, 0xf97316];
          let minSpd = 60;
          let maxSpd = 180;
          let minLife = 0.4;
          let maxLife = 0.8;
          let particleType = 'spark';

          if (ev.type === 'torpedo_hit') {
            count = 10;
            colors = [0xf97316, 0xfbbf24, 0xf43f5e];
            minSpd = 80;
            maxSpd = 240;
            minLife = 0.5;
            maxLife = 1.0;
          } else if (ev.type === 'railgun_hit') {
            count = 8;
            colors = [0xc084fc, 0x818cf8, 0xffffff];
            minSpd = 120;
            maxSpd = 300;
            minLife = 0.3;
            maxLife = 0.7;
          } else if (ev.type === 'laser_hit') {
            count = 6;
            colors = [0x38bdf8, 0xffffff];
            minSpd = 60;
            maxSpd = 180;
            minLife = 0.3;
            maxLife = 0.6;
          } else if (ev.type === 'asteroid_hit') {
            count = ev.oreCleave?.hit ? 10 : 6;
            colors = ev.oreCleave?.hit ? [0xfbbf24, 0x38bdf8, 0xffffff] : [0x94a3b8, 0x64748b];
            minSpd = 40;
            maxSpd = 120;
            particleType = ev.oreCleave?.hit ? 'spark' : 'chunk';
            minLife = 0.4;
            maxLife = 0.8;
          } else if (ev.type === 'asteroid_destroyed') {
            count = 14;
            colors = ev.oreCleave?.hit ? [0xfbbf24, 0x38bdf8, 0xffffff] : [0x94a3b8, 0x64748b, 0xd97706];
            minSpd = 60;
            maxSpd = 240;
            particleType = 'chunk';
            minLife = 0.6;
            maxLife = 1.2;
          } else if (ev.type === 'derelict_hit') {
            count = 8;
            colors = [0xfbbf24, 0xf59e0b];
            minSpd = 70;
            maxSpd = 200;
            minLife = 0.4;
            maxLife = 0.9;
          } else if (ev.type === 'km_transport_hit') {
            count = 8;
            colors = (ev.shieldHp ?? 0) > 0 ? [0x38bdf8, 0xfbbf24, 0xffffff] : [0xfbbf24, 0xf97316];
            minSpd = 70;
            maxSpd = 210;
            minLife = 0.35;
            maxLife = 0.85;
          } else if (ev.type === 'flak_burst') {
            const radiusScale = Math.max(0.75, (ev.radius || 300) / 200);
            const effScale = Math.max(0.35, Math.min(1.4, ev.effectiveness ?? 1));
            count = Math.max(10, Math.round(10 * radiusScale));
            colors = [0xf43f5e, 0xfbbf24];
            minSpd = 80 * effScale * radiusScale;
            maxSpd = 200 * effScale * radiusScale;
            minLife = 0.45 * Math.min(1.5, Math.sqrt(radiusScale));
            maxLife = 0.85 * Math.min(1.5, Math.sqrt(radiusScale));
          } else if (ev.type === 'collision') {
            count = 8;
            colors = [0xfef08a, 0xf97316];
            minSpd = 50;
            maxSpd = 160;
            minLife = 0.4;
            maxLife = 0.8;
          } else if (ev.type === 'hull_scrape') {
            count = 8;
            colors = [0xfef08a, 0xf97316, 0xffffff];
            minSpd = 70;
            maxSpd = Math.min(260, 110 + (ev.speed || 40) * 1.2);
            minLife = 0.25;
            maxLife = 0.55;
          }

          count = this._fxCount(count, 2);
          const px = ev.pos?.x ?? 0;
          const py = -(ev.pos?.y ?? 0);
          const pz = ev.pos?.z ?? 0;

          if (typeof this._resolveHitShipIds === 'function'
              && (ev.type === 'laser_hit' || ev.type === 'railgun_hit' || ev.type === 'torpedo_hit'
                  || ev.type === 'collision' || ev.type === 'hull_scrape')) {
            if (!this._hitVfxScratchPos) this._hitVfxScratchPos = new THREE.Vector3();
            this._hitVfxScratchPos.set(px, py, pz);
            const hitShipIds = this._resolveHitShipIds(ev, this._hitVfxScratchPos);
            for (let hi = 0; hi < hitShipIds.length; hi++) {
              const sid = hitShipIds[hi];
              this.triggerShieldRipple3D?.(sid, this._hitVfxScratchPos);
              this.spawnHullScar3D?.(sid, this._hitVfxScratchPos, ev.type);
            }
          }

          let biasX = 0;
          let biasY = 0;
          let biasZ = 0;
          if (ev.type === 'hull_scrape') {
            const tx = ev.tangentVel?.x ?? 0;
            const ty = -(ev.tangentVel?.y ?? 0);
            const tz = ev.tangentVel?.z ?? 0;
            const nx = ev.normal?.x ?? 0;
            const ny = -(ev.normal?.y ?? 0);
            const nz = ev.normal?.z ?? 0;
            const bx = tx * 0.85 + nx * 0.45;
            const by = ty * 0.85 + ny * 0.45;
            const bz = tz * 0.85 + nz * 0.45;
            const bMag = Math.hypot(bx, by, bz);
            if (bMag > 1e-6) {
              biasX = bx / bMag;
              biasY = by / bMag;
              biasZ = bz / bMag;
            }
          }

          for (let p = 0; p < count; p++) {
            const color = colors[p % colors.length];
            const size = 1.0 + Math.random() * 2.0;
            const spd = minSpd + Math.random() * (maxSpd - minSpd);
            const theta = Math.random() * Math.PI * 2;
            const phi = (Math.random() - 0.5) * Math.PI;
            const pLife = minLife + Math.random() * (maxLife - minLife);
            let vx = spd * Math.cos(phi) * Math.cos(theta);
            let vy = spd * Math.cos(phi) * Math.sin(theta);
            let vz = spd * Math.sin(phi);
            if (ev.type === 'hull_scrape' && (biasX !== 0 || biasY !== 0 || biasZ !== 0)) {
              const dx = vx * 0.35 + biasX * spd * 0.85;
              const dy = vy * 0.35 + biasY * spd * 0.85;
              const dz = vz * 0.35 + biasZ * spd * 0.85;
              const dMag = Math.hypot(dx, dy, dz) || 1;
              vx = (dx / dMag) * spd;
              vy = (dy / dMag) * spd;
              vz = (dz / dMag) * spd;
            }
            this._spawnSparkParticle(
              px,
              py,
              pz,
              vx,
              vy,
              vz,
              (Math.random() - 0.5) * 8,
              (Math.random() - 0.5) * 8,
              (Math.random() - 0.5) * 8,
              size,
              color,
              pLife,
              particleType === 'chunk' ? 0.9 : 0.95
            );
          }

          // Cap active 3D particles at 150
          while (this.particles3D.length > this._fxCount(150, 30)) {
            const oldest = this.particles3D.shift();
            this._disposeParticle(oldest);
          }

          // 2D fallback particles
          for (let p = 0; p < Math.min(8, count); p++) {
            this.fxParticles.push({
              x: px, y: py,
              vx: (Math.random() - 0.5) * 120,
              vy: (Math.random() - 0.5) * 120,
              life: 0.6,
              maxLife: 0.6,
              color: '#fbbf24',
            });
          }

          this.spawnFlakMountSparks(flakMountOrigins);
          if (ev.type === 'flak_burst' && Array.isArray(ev.pdcMuzzles) && ev.targetPos && this.scene) {
            const tx = ev.targetPos.x ?? 0;
            const ty = -(ev.targetPos.y ?? 0);
            const tz = ev.targetPos.z ?? 0;
            const useMountOrigins = flakMountOrigins.length === ev.pdcMuzzles.length;
            for (let mi = 0; mi < ev.pdcMuzzles.length; mi++) {
              const m = ev.pdcMuzzles[mi];
              if (!m?.pos && !useMountOrigins) continue;
              const origin = useMountOrigins ? flakMountOrigins[mi] : null;
              const ox = origin ? origin.x : (m.pos.x ?? 0);
              const oy = origin ? origin.y : -(m.pos.y ?? 0);
              const oz = origin ? origin.z : (m.pos.z ?? 0);
              const dx = tx - ox;
              const dy = ty - oy;
              const dz = tz - oz;
              const dist = Math.hypot(dx, dy, dz);
              if (dist < 1e-3) continue;
              const nx = dx / dist;
              const ny = dy / dist;
              const nz = dz / dist;
              const spd = Math.min(1400, Math.max(450, dist / 0.2));
              this._spawnSparkParticle(
                ox, oy, oz,
                nx * spd, ny * spd, nz * spd,
                0, 0, 0,
                0.8,
                0xfbbf24,
                0.18,
                0.95
              );
            }
            while (this.particles3D.length > this._fxCount(150, 30)) {
              const oldest = this.particles3D.shift();
              this._disposeParticle(oldest);
            }
          }
        }
      }
    }

    // 2. Advance active 3D explosions
    // Explosions run on the real-time clock (dt), independent of slow-motion dilation.
    this.explosionShake = (this.explosionShake || 0) * Math.exp(-2.5 * dt);
    if (this.explosionShake < 0.001) this.explosionShake = 0;
    const activeExplosions = [];
    for (const exp of this.explosions3D) {
      exp.life += dt;
      if (exp.life >= exp.maxLife) {
        this.disposeExplosion3D(exp);
        continue;
      }
      this.updateExplosion3D(exp, dt);
      activeExplosions.push(exp);
    }
    this.explosions3D = activeExplosions;

    // 3. Advance pooled debris wormhole flashes (real dt, not slow-mo)
    this._updateDebrisWormholeFlashes(dt);
    // 3b. Advance pooled dreadnought muzzle flashes (real dt)
    this._updateMuzzleFlashes(dt);

    // 4. Advance active 3D particles & sync to _sparkInstancedMesh
    const activeParticles = [];
    for (const p of this.particles3D) {
      p.life += effDt;
      if (p.life >= p.maxLife) {
        this._disposeParticle(p);
        continue;
      }
      p.mesh.position.x += p.vx * effDt;
      p.mesh.position.y += p.vy * effDt;
      p.mesh.position.z += p.vz * effDt;
      p.mesh.rotation.x += p.rx * effDt;
      p.mesh.rotation.y += p.ry * effDt;
      p.mesh.rotation.z += p.rz * effDt;
      const progress = p.life / p.maxLife;
      if (p.mesh.material && p.mesh.material.transparent) {
        p.mesh.material.opacity = Math.max(0, p.baseOpacity * (1.0 - progress));
      }
      activeParticles.push(p);
    }
    this.particles3D = activeParticles;

    const sparkInst = (this._sparkInstancedMesh || activeParticles.length > 0)
      ? this._ensureSparkInstancedMesh()
      : null;
    if (sparkInst) {
      if (!this._sparkScratchQuat) this._sparkScratchQuat = new THREE.Quaternion();
      if (!this._sparkScratchMat4) this._sparkScratchMat4 = new THREE.Matrix4();
      if (!this._sparkScratchColor) this._sparkScratchColor = new THREE.Color();
      const count = Math.min(SPARK_INSTANCED_CAPACITY, activeParticles.length);
      for (let i = 0; i < count; i++) {
        const p = activeParticles[i];
        this._sparkScratchQuat.setFromEuler(p.mesh.rotation);
        this._sparkScratchMat4.compose(p.mesh.position, this._sparkScratchQuat, p.mesh.scale);
        sparkInst.setMatrixAt(i, this._sparkScratchMat4);
        const fade = Math.max(0, 1.0 - (p.life / (p.maxLife || 1)));
        const baseColor = p.mesh.material?.color;
        if (baseColor) {
          this._sparkScratchColor.copy(baseColor).multiplyScalar(fade);
        } else {
          this._sparkScratchColor.setRGB(fade, fade, fade);
        }
        sparkInst.setColorAt(i, this._sparkScratchColor);
      }
      sparkInst.count = count;
      if (count > 0) {
        sparkInst.instanceMatrix.needsUpdate = true;
        if (sparkInst.instanceColor) sparkInst.instanceColor.needsUpdate = true;
      }
    }
  }

  /** Lazily creates the shared additive InstancedMesh for spark particles (capacity 160). */
  _ensureSparkInstancedMesh() {
    if (this._sparkInstancedMesh) return this._sparkInstancedMesh;
    if (!this.scene) return null;
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const inst = new THREE.InstancedMesh(this._getSparkGeometries().octa, mat, SPARK_INSTANCED_CAPACITY);
    inst.name = 'sparkParticlesInstanced';
    inst.count = 0;
    inst.frustumCulled = false;
    this.scene.add(inst);
    this._sparkInstancedMesh = inst;
    return inst;
  }

  /** Spawns a lightweight Object3D spark particle entry synced into _sparkInstancedMesh. */
  _spawnSparkParticle(px, py, pz, vx, vy, vz, rx, ry, rz, size, colorHex, maxLife, baseOpacity = 0.95) {
    const pObj = new THREE.Object3D();
    pObj.position.set(px, py, pz);
    pObj.scale.setScalar(size);
    pObj.material = {
      color: new THREE.Color(colorHex),
      opacity: baseOpacity,
      transparent: true,
    };
    this.particles3D.push({
      mesh: pObj,
      vx, vy, vz,
      rx, ry, rz,
      life: 0,
      maxLife,
      baseOpacity,
    });
  }

  /**
   * Lazily builds the shared unit spark geometries (scaled per particle).
   */
  _getSparkGeometries() {
    if (!this._sparkGeoOcta) {
      this._sparkGeoOcta = new THREE.OctahedronGeometry(1);
      this._sparkGeoBox = new THREE.BoxGeometry(1, 1, 1);
    }
    return { octa: this._sparkGeoOcta, box: this._sparkGeoBox };
  }

  /** No-op cleanup hook for lightweight instanced particle entries. */
  _disposeParticle(_p) {}

  /**
   * Wave Motion Gun FX (dreadnought main gun charge, beam and impact). Created lazily the first time a
   * snapshot needs them; advanced on real dt. See public/js/wave-motion-fx.js.
   */
  syncWaveMotionFx3D(snapshot, dt, myTeam, cameraMode) {
    if (!this.waveMotionFx) {
      // Create as soon as a main-gun ship exists (not on the first charge), so the fixed
      // light pool is added at match start and never changes the light count mid-combat.
      const hasMainGunShip = Object.values(snapshot?.ships || {}).some((s) => WaveMotionFx.isMainGunShip(s));
      if (!this.scene || !(hasMainGunShip || WaveMotionFx.snapshotNeedsFx(snapshot))) return;
      this.waveMotionFx = new WaveMotionFx({
        scene: this.scene,
        shipMeshes: this.shipMeshes,
        getCamera: () => this.camera3d,
        makeGlare: (tint) => this._makeWormholeGlare(tint),
        addTrauma: (amount, pos) => {
          const cam = this.camera3d;
          const d = cam && pos ? cam.position.distanceTo(pos) : 0;
          const ratio = d / 2500;
          const k = 1 / (1 + ratio * ratio);
          this.explosionShake = Math.min(1.5, (this.explosionShake || 0) + amount * k);
        },
      });
    }
    this.waveMotionFx.update(snapshot, dt, { myTeam, cameraMode });
  }

  /**
   * Main 60FPS render loop entrypoint.
   *
   * @param {object} snapshot - Complete authoritative game room snapshot
   * @param {object} [options={}] - Viewport and station options
   */
  render(snapshot, options = {}) {
    if (!snapshot) return;

    if (options && options.pos && !options.cameraPos) {
      options = {
        cameraPos: options.pos,
        myShipTeam: options.team,
        zoom: options.zoom || this.zoom,
      };
    }

    this.backdropVariant = resolveBackdropVariant(snapshot);
    if (this.cosmicBackdrop && typeof this.cosmicBackdrop.setVariant === 'function') {
      this.cosmicBackdrop.setVariant(this.backdropVariant);
    }

    const isReplay = Boolean(snapshot.replayActive || (snapshot.replayFrame && snapshot.replayFrame.isReplay) || snapshot.isReplay);
    const replayPass = isReplay ? Math.max(1, Math.round(Number(snapshot.replayPass) || 1)) : 0;
    const passChanged = isReplay && this._wasReplayActive && replayPass !== this._lastReplayPass;
    if ((isReplay && !this._wasReplayActive) || (!isReplay && this._wasReplayActive) || passChanged) {
      this.resetBsgReplayCamera();
    }
    if (snapshot.state === 'lobby' || (typeof snapshot.tick === 'number' && this._lastSnapshotTick !== null && snapshot.tick < this._lastSnapshotTick) || (isReplay && !this._wasReplayActive) || passChanged) {
      this.clearEffects3D();
    }
    this._wasReplayActive = isReplay;
    this._lastReplayPass = replayPass;
    this._lastSnapshotTick = typeof snapshot.tick === 'number' ? snapshot.tick : this._lastSnapshotTick;

    const cameraMode = options.cameraMode || (isReplay ? 'bsg_replay' : 'spectator');
    if (cameraMode !== 'bsg_replay' && this.bsgReplayCam?.active) {
      this.resetBsgReplayCamera();
    }
    const myTeam = options.myShipTeam || options.team || 'alpha';
    const myShip = snapshot.ships ? snapshot.ships[myTeam] : null;

    const now = performance.now();
    const dt = options.dt !== undefined ? options.dt : Math.min(0.1, (now - this.lastFrameTime) / 1000);
    this.lastFrameTime = now;
    this.animTime += dt;

    let cameraPos = options.cameraPos || (myShip?.pos ? myShip.pos : this.cameraPos);
    const zoom = Math.max(0.02, Math.min(2.5, options.zoom || this.zoom));
    this.cameraPos = cameraPos;
    this.zoom = zoom;

    const sector = snapshot.sector || {};

    // 1. ALWAYS update the 3D Three.js Authoritative Scene Graph
    if (cameraMode === 'helm_pov' && myShip) {
      this.updateHelmCamera3D(myShip);
    } else if (cameraMode === 'weapons_pov' && myShip) {
      const gunnerAngle = options.gunnerWorldAngle ?? options.aimAngle ?? myShip.weapons?.turretAngle ?? myShip.turretAngle ?? myShip.angle ?? 0;
      this.updateWeaponsCamera3D(myShip, gunnerAngle, options.pitchOffset || 0, options.weaponsZoom ?? 1.0);
    } else if (cameraMode === 'bsg_replay') {
      this.updateBsgReplayCamera3D(snapshot, dt);
    } else {
      this.updateCamera3D(cameraPos, zoom, snapshot.slowMoActive, options.cameraAngles);
    }

    if (!options.cameraPos && cameraMode === 'bsg_replay' && this.bsgReplayCam?.initialized) {
      cameraPos = { x: this.bsgReplayCam.lookAt.x, y: -this.bsgReplayCam.lookAt.y };
      this.cameraPos = cameraPos;
    }

    this.syncWarpFlashes3D(dt);
    this.updateWarpStreaks3D(myShip, cameraMode, dt);
    const moteShip = (cameraMode === 'spectator' && (!myShip || myShip.destroyed))
      ? (Object.values(snapshot.ships || {}).find((s) => s && !s.destroyed && s.pos) || myShip)
      : myShip;
    this.updateVelocityMotes3D(moteShip, dt, cameraMode);
    if (this.cosmicBackdrop) {
      this.cosmicBackdrop.setViewMode(cameraMode === 'spectator' ? 'spectator' : 'horizon');
      if (this.qualityBackdropEnabled !== false) {
        this.cosmicBackdrop.update(snapshot.slowMoActive ? dt * 0.25 : dt);
      }
    }
    this.updateWormholeOverlay(myShip, cameraMode, dt);
    this.syncWormholeFx3D(dt, Boolean(snapshot.slowMoActive));

    // External View < 4.0s Reboot Blackout check
    if (this.isExternalBlackoutActive(myShip, cameraMode)) {
      if (this.webglRenderer) {
        this.webglRenderer.setClearColor(0x02040a, 1.0);
        this.webglRenderer.clear();
        if (options.pipSlots && myShip) {
          this.renderMultiAnglePips3D(options.pipSlots, myShip);
        }
        return;
      }
      if (this.ctx) {
        this.renderFallback2D(snapshot, options, cameraPos, zoom, dt, cameraMode, myShip);
        return;
      }
    }

    this.syncArena3D(sector.arenaRadius || 7875);
    this.syncAsteroids3D(sector.asteroids, dt, sector.time);
    this.syncAsteroidFragments3D(sector.asteroidFragments || []);
    this._drainFracturePreSliceQueue();
    this.syncGravityWells3D(sector.gravityWells, dt);
    this.syncNebulae3D(sector.ionNebulae, dt);
    this.syncDebrisAndMines3D(sector, snapshot.ships, dt);
    this.syncDerelict3D(sector.munitionsDerelict, snapshot.ships, dt);
    this._syncOutpost3D(snapshot?.waveRaid?.active ? snapshot.waveRaid.outpost : null, dt);
    this._syncKmTransport3D(snapshot?.sector?.kmTransport || null, dt);
    this._syncCrisisBeacon3D(snapshot?.sectorCrisis?.active || null, dt);
    this._latestProjectiles = snapshot.projectiles || [];
    this._latestAsteroids = sector.asteroids || [];
    this._liveryContext = { shipOrder: snapshot.shipOrder, matchMode: snapshot.matchMode };
    // B8: drop meshes and per-ship trackers for ships that left the snapshot (full snapshots only).
    if (snapshot.ships) this._pruneStaleShips3D(snapshot.ships);
    this.syncShips3D(snapshot.ships, options, dt);
    this.updateWormholeVortices3D(snapshot.ships, dt);
    this.syncProjectiles3D(snapshot.projectiles, dt);
    this.syncParticles3D(snapshot.events, dt, Boolean(snapshot.slowMoActive), sector);
    this.syncWaveMotionFx3D(snapshot, dt, myTeam, cameraMode);
    this.updateDustClouds3D(dt);

    // Lock directional shadow map frustum tightly to the focal ship when shadows are enabled
    if (this.dirLight?.castShadow && this.dirLight?.target) {
      let focalShip = (cameraMode !== 'spectator' && myShip && myShip.pos && !myShip.destroyed) ? myShip : null;
      if (!focalShip && snapshot.ships) {
        let bestDistSq = Infinity;
        const camPos = this.camera3d?.position;
        for (const s of Object.values(snapshot.ships)) {
          if (!s || !s.pos) continue;
          if (focalShip && !focalShip.destroyed && s.destroyed) continue;
          const dx = (s.pos.x || 0) - (camPos?.x || 0);
          const dy = -(s.pos.y || 0) - (camPos?.y || 0);
          const dz = (s.pos.z || 0) - (camPos?.z || 0);
          const dSq = dx * dx + dy * dy + dz * dz;
          if (!focalShip || (focalShip.destroyed && !s.destroyed) || dSq < bestDistSq) {
            bestDistSq = dSq;
            focalShip = s;
          }
        }
      }
      if (focalShip?.pos) {
        const tx = focalShip.pos.x || 0;
        const ty = -(focalShip.pos.y || 0);
        const tz = focalShip.pos.z || 0;
        const sunDir = this._sunDir || new THREE.Vector3(1500, -2000, 3000).normalize();
        this.dirLight.target.position.set(tx, ty, tz);
        this.dirLight.target.updateMatrixWorld?.();
        this.dirLight.position.set(tx + sunDir.x * 1500, ty + sunDir.y * 1500, tz + sunDir.z * 1500);
        const shipRadius = BSG_HULL_RADII[focalShip.hullClass] || focalShip.radius || 150;
        const bound = Math.max(120, shipRadius * 1.4);
        const sc = this.dirLight.shadow?.camera;
        if (sc) {
          sc.left = -bound;
          sc.right = bound;
          sc.top = bound;
          sc.bottom = -bound;
          sc.near = 200;
          sc.far = 3000;
          sc.updateProjectionMatrix?.();
        }
      }
    }

    // 2. WebGL Mode: Real high-performance 3D rendering
    if (this.webglRenderer) {
      // Explosion camera shake: jitter applied only around the render call, then restored exactly
      const shakeAmt = Math.min(1.5, this.explosionShake || 0);
      const cam = this.camera3d;
      if (shakeAmt > 0.005 && cam && cameraMode !== 'bsg_replay') {
        const savedPos = cam.position.clone();
        const savedQuat = cam.quaternion.clone();
        const mag = shakeAmt * shakeAmt * 14;
        const tm = performance.now() * 0.001;
        cam.position.x += mag * (Math.sin(tm * 47.3) + 0.6 * Math.sin(tm * 91.7 + 1.3));
        cam.position.y += mag * (Math.sin(tm * 53.1 + 2.1) + 0.6 * Math.sin(tm * 83.9));
        cam.position.z += mag * (Math.sin(tm * 61.7 + 4.2) + 0.6 * Math.sin(tm * 97.3 + 0.7));
        cam.rotateZ(shakeAmt * shakeAmt * 0.02 * Math.sin(tm * 39.3 + 0.5));
        try {
          this._renderMainViewport3D(cam, isReplay);
        } finally {
          cam.position.copy(savedPos);
          cam.quaternion.copy(savedQuat);
          cam.updateMatrixWorld?.(true);
        }
      } else {
        this._renderMainViewport3D(this.camera3d, isReplay);
      }
      this.renderWormholeOverlay();
      if (options.pipSlots && myShip) {
        this.renderMultiAnglePips3D(options.pipSlots, myShip);
      }
      return;
    }

    // 3. Fallback / Test Mode (2D Canvas Context)
    if (this.ctx) {
      this.renderFallback2D(snapshot, options, cameraPos, zoom, dt, cameraMode, myShip);
    }
  }

  /**
   * Renders 3D-projected tactical wireframe/shaded polyhedral pass onto 2D canvas context.
   * Zero solar flare overlays and zero asteroid shadow code.
   */
  renderFallback2D(snapshot, options, cameraPos, zoom, dt, cameraMode = 'spectator', myShip = null) {
    if (!options?.cameraPos && cameraMode === 'bsg_replay' && this.bsgReplayCam?.initialized) {
      cameraPos = { x: this.bsgReplayCam.lookAt.x, y: -this.bsgReplayCam.lookAt.y };
    }
    const ctx = this.ctx;
    const width = this.width;
    const height = this.height;
    if (!ctx) return;

    // External View < 4.0s Reboot Blackout: dark void & skip all world/entity drawing
    if (this.isExternalBlackoutActive(myShip, cameraMode)) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = '#02040a';
      ctx.fillRect(0, 0, width, height);
      ctx.restore();
      return;
    }

    // 1. Clear Deep Space Background
    ctx.fillStyle = '#070b14';
    ctx.fillRect(0, 0, width, height);

    // 1b. Cosmic Phenomenon Backdrop (black hole tearing a planet apart)
    const isJumping2D = cameraMode !== 'spectator' && myShip?.hyperspace?.state === 'jumping';
    if (!isJumping2D) {
      this.drawCosmicBackdrop2D(ctx, width, height, cameraPos);
    }

    // 2. Parallax Distant Nebulae & Twinkling Stars
    this.drawParallaxStars(ctx, width, height, cameraPos, zoom);

    // 2D Warp Streaks during jumping for non-spectator
    if (cameraMode !== 'spectator' && myShip?.hyperspace?.state === 'jumping') {
      const jt = myShip.hyperspace.jumpTimer ?? 0;
      const tailScale = 0.5 + Math.min(1.0, jt / 2.2) * 1.5;
      const cx = width / 2;
      const cy = height / 2;
      const num2dStreaks = 80;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      for (let i = 0; i < num2dStreaks; i++) {
        const angle = (i / num2dStreaks) * Math.PI * 2 + ((i * 17) % 11) * 0.05;
        const speed = 400 + ((i * 37) % 500);
        const dist = ((this.animTime * speed + i * 43) % (Math.max(width, height) * 0.85)) + 20;
        const len = (40 + ((i * 23) % 80)) * tailScale;
        const x1 = cx + Math.cos(angle) * dist;
        const y1 = cy + Math.sin(angle) * dist;
        const x2 = cx + Math.cos(angle) * (dist + len);
        const y2 = cy + Math.sin(angle) * (dist + len);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.strokeStyle = (i % 3 === 0) ? 'rgba(255, 255, 255, 0.9)' : ((i % 3 === 1) ? 'rgba(125, 211, 252, 0.8)' : 'rgba(99, 102, 241, 0.7)');
        ctx.lineWidth = 1.5 + (i % 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 3. World Transformations
    ctx.save();
    ctx.translate(width / 2, height / 2);

    if (cameraMode === 'helm_pov' && myShip) {
      ctx.rotate(-myShip.angle - Math.PI / 2);
      ctx.scale(zoom, zoom);
      ctx.translate(-myShip.pos.x, -myShip.pos.y);
    } else if (cameraMode === 'weapons_pov' && myShip) {
      const gunnerAngle = options.gunnerWorldAngle ?? options.aimAngle ?? myShip.weapons?.turretAngle ?? myShip.turretAngle ?? myShip.angle ?? 0;
      const wZoom = Math.max(0.6, Math.min(5.0, options.weaponsZoom || zoom || 1));
      ctx.rotate(-gunnerAngle - Math.PI / 2);
      ctx.scale(wZoom, wZoom);
      ctx.translate(-myShip.pos.x, -myShip.pos.y);
    } else {
      ctx.scale(zoom, zoom);
      ctx.translate(-cameraPos.x, -cameraPos.y);
    }

    const sector = snapshot.sector || {};

    // 4. Arena Boundary
    this.drawArenaBoundary(ctx, sector.arenaRadius || 7875);

    // 5. Gravity Wells
    if (sector.gravityWells) {
      for (const well of sector.gravityWells) {
        this.drawGravityWell(ctx, well);
      }
    }

    // 6. Ion Storm Nebulae
    if (sector.ionNebulae) {
      for (const nebula of sector.ionNebulae) {
        this.drawIonNebula(ctx, nebula);
      }
    }

    // 7. Craggy Polyhedral Asteroids (Zero Shadows)
    if (sector.asteroids) {
      for (const ast of sector.asteroids) {
        if (ast.destroyed) continue;
        this.drawAsteroid(ctx, ast);
      }
    }

    // 7b. Medium asteroid breakup fragments (skip destroyed)
    if (sector.asteroidFragments) {
      for (const frag of sector.asteroidFragments) {
        if (!frag || frag.destroyed) continue;
        this.drawAsteroidFragment(ctx, frag);
      }
    }

    // 8. Debris Fields & Chunks
    this.drawDebrisFieldsAndChunks(ctx, sector);

    // 9. Munitions Derelict
    if (sector.munitionsDerelict) {
      if (!sector.munitionsDerelict.destroyed) {
        this.drawMunitionsDerelict(ctx, sector.munitionsDerelict, snapshot.ships);
      }
    }

    // 10. Ballistic Projectiles
    if (snapshot.projectiles) {
      for (const proj of snapshot.projectiles) {
        this.drawProjectile(ctx, proj);
      }
    }

    // 12. Dynamic Particles
    this.updateAndDrawParticles(ctx, dt, snapshot.events);

    // 13. Starships
    const isPovMode = cameraMode === 'helm_pov' || cameraMode === 'weapons_pov';
    if (snapshot.ships) {
      const order2d = Array.isArray(snapshot.shipOrder) ? snapshot.shipOrder : Object.keys(snapshot.ships);
      for (const [shipKey, ship2d] of Object.entries(snapshot.ships)) {
        if (!ship2d) continue;
        const liv = getLiveryTeam(
          (ship2d.alliance || ship2d.id || ship2d.team) ? ship2d : { id: shipKey },
          Math.max(0, order2d.indexOf(shipKey)),
          snapshot.matchMode,
        );
        this.drawShip(ctx, ship2d, getAlliance(liv).color, options.myShipTeam === shipKey, isPovMode && options.myShipTeam === shipKey, shipKey);
      }
    }

    // 14. Combat Lead Targeting Reticle
    if (options.showLeadReticle && options.myShipTeam && snapshot.ships) {
      const myShip = snapshot.ships[options.myShipTeam];
      if (myShip) {
        const lead = options.leadReticle || myShip.leadTarget;
        if (lead) {
          this.drawLeadReticle(ctx, myShip, lead);
        }
      }
    }

    // 13b. Wormhole entry/exit flash rings
    this.drawWormholeFx2D(ctx);

    ctx.restore();

    // 15. Screen-Space Overlays (Slow-Mo Kill Cam Chromatic Edge only — Zero Solar Flare)
    this.drawScreenSpaceHazardOverlays(ctx, width, height, snapshot.slowMoActive);
    this.drawWormholeOverlay2D(ctx, width, height);
  }

  // ==========================================================================
  // PARALLAX BACKGROUND & SPACE DUST
  // ==========================================================================

  // ==========================================================================
  // DEEP SPACE BACKGROUND & COSMIC PHENOMENON (FALLBACK 2D)
  // ==========================================================================

  /**
   * 2D fallback rendering of the black hole tearing a planet apart.
   * Uses only mock-safe 2D canvas primitives (no ctx.ellipse).
   */
  drawCosmicBackdrop2D(ctx, width, height, cameraPos = { x: 0, y: 0 }) {
    if (this.backdropVariant === 'megastructure') {
      // Megastructure variant: no black hole, only a faint cool glow where the station hangs.
      const s = Math.min(width, height) / 720;
      const gx = width * 0.5 - (cameraPos?.x || 0) * 0.045;
      const gy = height * 0.44 - (cameraPos?.y || 0) * 0.045;
      const glow = ctx.createRadialGradient(gx, gy, 0, gx, gy, 300 * s);
      glow.addColorStop(0, 'rgba(120, 200, 255, 0.14)');
      glow.addColorStop(0.5, 'rgba(70, 110, 170, 0.06)');
      glow.addColorStop(1, 'rgba(7, 11, 20, 0)');
      ctx.save();
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(gx, gy, 300 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }
    const pxOff = -(cameraPos?.x || 0) * 0.045;
    const pyOff = -(cameraPos?.y || 0) * 0.045;
    const scale = Math.min(width, height) / 720;
    const bhX = width * 0.34 + pxOff;
    const bhY = height * 0.44 + pyOff;
    const bhR = 38 * scale;
    const plR = 16 * scale;
    const diskTilt = -0.17;
    const plDist = bhR * 6.30;
    const cosTilt = Math.cos(diskTilt);
    const sinTilt = Math.sin(diskTilt);
    const plX = bhX + cosTilt * plDist;
    const plY = bhY + sinTilt * plDist;

    ctx.save();

    // Subtle deep-space backdrop glow
    const bgGlow = ctx.createRadialGradient(bhX, bhY, bhR * 0.5, bhX, bhY, 320 * scale);
    bgGlow.addColorStop(0, 'rgba(255, 130, 42, 0.16)');
    bgGlow.addColorStop(0.45, 'rgba(88, 42, 130, 0.09)');
    bgGlow.addColorStop(1, 'rgba(7, 11, 20, 0)');
    ctx.fillStyle = bgGlow;
    ctx.beginPath();
    ctx.arc(bhX, bhY, 320 * scale, 0, Math.PI * 2);
    ctx.fill();

    // Subtle gravitationally lensed upper arch behind event horizon
    ctx.save();
    ctx.translate(bhX, bhY);
    ctx.rotate(diskTilt);
    ctx.scale(1, 0.88);
    const lensArchGrad = ctx.createRadialGradient(0, 0, bhR * 1.02, 0, 0, bhR * 2.15);
    lensArchGrad.addColorStop(0, 'rgba(255, 232, 185, 0.48)');
    lensArchGrad.addColorStop(0.45, 'rgba(255, 132, 36, 0.28)');
    lensArchGrad.addColorStop(1, 'rgba(180, 42, 10, 0)');
    ctx.fillStyle = lensArchGrad;
    ctx.beginPath();
    ctx.arc(0, 0, bhR * 2.15, Math.PI, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Back half of tilted accretion disk (scaled circle instead of ctx.ellipse)
    ctx.save();
    ctx.translate(bhX, bhY);
    ctx.rotate(diskTilt);
    ctx.scale(1, 0.30);
    const diskGrad = ctx.createRadialGradient(0, 0, bhR * 1.15, 0, 0, bhR * 4.3);
    diskGrad.addColorStop(0, 'rgba(255, 244, 212, 0.78)');
    diskGrad.addColorStop(0.35, 'rgba(255, 132, 34, 0.54)');
    diskGrad.addColorStop(0.75, 'rgba(170, 34, 10, 0.24)');
    diskGrad.addColorStop(1, 'rgba(110, 18, 5, 0)');
    ctx.fillStyle = diskGrad;
    ctx.beginPath();
    ctx.arc(0, 0, bhR * 4.3, Math.PI, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Coplanar tidal plasma stream curving from planet limb into front-right of accretion disk
    const startX = plX - cosTilt * plR * 0.92;
    const startY = plY - sinTilt * plR * 0.92;
    const endX = bhX + cosTilt * bhR * 1.35 - sinTilt * bhR * 0.36;
    const endY = bhY + sinTilt * bhR * 1.35 + cosTilt * bhR * 0.36;
    const streamGrad = ctx.createLinearGradient(startX, startY, endX, endY);
    streamGrad.addColorStop(0, 'rgba(210, 68, 18, 0.56)');
    streamGrad.addColorStop(0.45, 'rgba(255, 162, 48, 0.76)');
    streamGrad.addColorStop(1, 'rgba(255, 244, 210, 0.88)');
    ctx.strokeStyle = streamGrad;
    ctx.lineWidth = Math.max(2, 13 * scale);
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.bezierCurveTo(
      plX - cosTilt * plDist * 0.28 - sinTilt * bhR * 0.72,
      plY - sinTilt * plDist * 0.28 + cosTilt * bhR * 0.72,
      bhX + cosTilt * bhR * 3.15 - sinTilt * bhR * 1.05,
      bhY + sinTilt * bhR * 3.15 + cosTilt * bhR * 1.05,
      endX,
      endY,
    );
    ctx.stroke();

    // Shattered planet body & molten fissure rim aligned along diskTilt
    const plGrad = ctx.createRadialGradient(
      plX - cosTilt * plR * 0.55,
      plY - sinTilt * plR * 0.55,
      plR * 0.15,
      plX,
      plY,
      plR * 1.05,
    );
    plGrad.addColorStop(0, '#ff8c24');
    plGrad.addColorStop(0.42, '#7c2d12');
    plGrad.addColorStop(0.85, '#1e1b26');
    plGrad.addColorStop(1, '#0d1322');
    ctx.fillStyle = plGrad;
    ctx.beginPath();
    ctx.arc(plX, plY, plR, 0, Math.PI * 2);
    ctx.fill();

    // Event horizon & photon ring
    ctx.fillStyle = '#000000';
    ctx.beginPath();
    ctx.arc(bhX, bhY, bhR, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = 'rgba(255, 226, 162, 0.88)';
    ctx.lineWidth = Math.max(1.5, 2.5 * scale);
    ctx.beginPath();
    ctx.arc(bhX, bhY, bhR * 1.035, 0, Math.PI * 2);
    ctx.stroke();

    // Front half of tilted accretion disk
    ctx.save();
    ctx.translate(bhX, bhY);
    ctx.rotate(diskTilt);
    ctx.scale(1, 0.30);
    ctx.fillStyle = diskGrad;
    ctx.beginPath();
    ctx.arc(0, 0, bhR * 4.3, 0, Math.PI);
    ctx.fill();
    ctx.restore();

    ctx.restore();
  }

  drawParallaxStars(ctx, width, height, cameraPos, zoom) {
    for (const neb of this.distantNebulae) {
      const px = width / 2 + (neb.x - cameraPos.x * 0.05) * zoom;
      const py = height / 2 + (neb.y - cameraPos.y * 0.05) * zoom;
      const pr = neb.radius * zoom;
      const grad = ctx.createRadialGradient(px, py, 0, px, py, pr);
      grad.addColorStop(0, neb.color);
      grad.addColorStop(1, 'transparent');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(px, py, pr, 0, Math.PI * 2);
      ctx.fill();
    }

    for (const star of this.stars) {
      const sx = ((star.x - cameraPos.x * 0.15) % width + width) % width;
      const sy = ((star.y - cameraPos.y * 0.15) % height + height) % height;
      const twinkle = 0.4 + 0.6 * Math.sin(this.animTime * star.twinkleSpeed + star.twinklePhase);

      ctx.fillStyle = star.color;
      ctx.globalAlpha = Math.max(0.1, twinkle);
      ctx.beginPath();
      ctx.arc(sx, sy, star.radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1.0;

    ctx.fillStyle = '#94a3b8';
    for (const d of this.dustSpecks) {
      const dx = ((d.x - cameraPos.x * 0.4) % width + width) % width;
      const dy = ((d.y - cameraPos.y * 0.4) % height + height) % height;
      ctx.globalAlpha = d.alpha;
      ctx.fillRect(dx, dy, d.size, d.size);
    }
    ctx.globalAlpha = 1.0;
  }

  // ==========================================================================
  // ARENA & SECTOR CELESTIAL HAZARDS (FALLBACK 2D)
  // ==========================================================================

  drawArenaBoundary(ctx, radius) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
    ctx.setLineDash([20, 15]);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(0, 0, radius + 20, 0, Math.PI * 2);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(239, 68, 68, 0.2)';
    ctx.setLineDash([]);
    ctx.stroke();
    ctx.restore();
  }

  drawGravityWell(ctx, well) {
    const x = well.pos?.x ?? well.x ?? 0;
    const y = well.pos?.y ?? well.y ?? 0;
    const pullRadius = well.pullRadius || 1500;
    const horizon = well.eventHorizonRadius || 87.5;

    ctx.save();
    ctx.translate(x, y);

    const ringCount = 4;
    for (let i = 1; i <= ringCount; i++) {
      const ringRadius = horizon + (pullRadius - horizon) * (i / ringCount);
      const pulse = Math.sin(this.animTime * 2.5 - i * 0.8) * 4;
      ctx.beginPath();
      ctx.arc(0, 0, ringRadius + pulse, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(214, 120, 48, ${0.12 - i * 0.02})`;
      ctx.lineWidth = 2;
      ctx.setLineDash([12, 18]);
      ctx.stroke();
    }

    ctx.rotate(-this.animTime * 0.8);
    for (let a = 0; a < 6; a++) {
      ctx.beginPath();
      const armAngle = (a / 6) * Math.PI * 2;
      ctx.moveTo(Math.cos(armAngle) * horizon, Math.sin(armAngle) * horizon);
      ctx.quadraticCurveTo(
        Math.cos(armAngle + 1.2) * (horizon * 2.5),
        Math.sin(armAngle + 1.2) * (horizon * 2.5),
        Math.cos(armAngle + 2.2) * (horizon * 4.5),
        Math.sin(armAngle + 2.2) * (horizon * 4.5)
      );
      ctx.strokeStyle = 'rgba(240, 150, 60, 0.25)';
      ctx.lineWidth = 3;
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.arc(0, 0, horizon, 0, Math.PI * 2);
    ctx.fillStyle = '#000000';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#fff0d8';
    ctx.shadowColor = '#f59e0b';
    ctx.shadowBlur = 18;
    ctx.stroke();
    ctx.restore();
  }

  drawIonNebula(ctx, nebula) {
    const x = nebula.pos?.x ?? nebula.x ?? 0;
    const y = nebula.pos?.y ?? nebula.y ?? 0;
    const radius = nebula.radius || 500;

    ctx.save();
    ctx.translate(x, y);

    const puffCount = 5;
    for (let p = 0; p < puffCount; p++) {
      const angle = (p / puffCount) * Math.PI * 2 + this.animTime * 0.15;
      const dist = radius * 0.35;
      const px = Math.cos(angle) * dist;
      const py = Math.sin(angle) * dist;
      const pRadius = radius * 0.75;

      const grad = ctx.createRadialGradient(px, py, 0, px, py, pRadius);
      grad.addColorStop(0, 'rgba(56, 189, 248, 0.14)');
      grad.addColorStop(0.5, 'rgba(147, 51, 234, 0.08)');
      grad.addColorStop(1, 'transparent');

      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(px, py, pRadius, 0, Math.PI * 2);
      ctx.fill();
    }

    if (Math.sin(this.animTime * 4.0 + (nebula.id?.charCodeAt(0) || 0)) > 0.4) {
      ctx.beginPath();
      let lx = (Math.sin(this.animTime * 3) - 0.5) * radius * 0.5;
      let ly = (Math.cos(this.animTime * 2) - 0.5) * radius * 0.5;
      ctx.moveTo(lx, ly);
      for (let s = 0; s < 4; s++) {
        lx += (Math.random() - 0.5) * 80;
        ly += (Math.random() - 0.5) * 80;
        ctx.lineTo(lx, ly);
      }
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.7)';
      ctx.lineWidth = 2;
      ctx.shadowColor = '#38bdf8';
      ctx.shadowBlur = 12;
      ctx.stroke();
    }

    // Surge warning flashes: small jagged cyan-white strokes at seeded cell positions
    const warn = getNebulaSurgeWarning(nebula);
    const nid = String(nebula.id ?? `${Math.round(x)}_${Math.round(y)}`);
    const crng = createPrng(hashStr(nid));
    for (let i = 0; i < 6; i++) {
      const cx = (crng() - 0.5) * radius * 1.3;
      const cy = (crng() - 0.5) * radius * 1.3;
      const jag = [crng(), crng(), crng(), crng()];
      const a = computeNebulaCellFlash(i, this.animTime, warn);
      if (a < 0.05) continue;
      ctx.save();
      ctx.globalAlpha = Math.min(1, a);
      ctx.strokeStyle = '#e0f7ff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      let lx = cx, ly = cy;
      ctx.moveTo(lx, ly);
      for (let s = 0; s < 4; s++) {
        lx += (jag[s] - 0.5) * radius * 0.25;
        ly += (jag[(s + 1) % 4] - 0.5) * radius * 0.25;
        ctx.lineTo(lx, ly);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Zigzag lightning polylines (more at surge)
    {
      const sst = this._nebula2dPulse?.get(nid);
      const since = sst ? this.animTime - sst.start : Infinity;
      const nBolts = since < 1.2 ? 10 : Math.min(6, Math.round(getNebulaBoltRate(warn) * 0.3));
      const slot = Math.floor(this.animTime * 14);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (let b = 0; b < nBolts; b++) {
        const brng = createPrng(hashStr(`${nid}:${slot}:${b}`));
        let px = (brng() - 0.5) * radius * 1.4, py = (brng() - 0.5) * radius * 1.4;
        const ang = brng() * Math.PI * 2;
        const segs = 14;
        const step = radius * (0.4 + brng() * 0.6) / segs;
        ctx.globalAlpha = 0.5 + brng() * 0.5;
        ctx.beginPath();
        ctx.moveTo(px, py);
        for (let k = 0; k < segs; k++) {
          px += Math.cos(ang) * step + (brng() - 0.5) * step * 1.4;
          py += Math.sin(ang) * step + (brng() - 0.5) * step * 1.4;
          ctx.lineTo(px, py);
        }
        ctx.strokeStyle = 'rgba(129, 140, 248, 0.35)';
        ctx.lineWidth = 8;
        ctx.stroke();
        ctx.strokeStyle = '#f0f9ff';
        ctx.lineWidth = 2.5;
        ctx.stroke();
      }
      ctx.restore();
    }

    // Ring pulse on surge
    if (!this._nebula2dPulse) this._nebula2dPulse = new Map();
    const st = this._nebula2dPulse.get(nid) || { seen: undefined, start: -10 };
    if (typeof nebula.surgeCount === 'number') {
      if (st.seen !== undefined && nebula.surgeCount > st.seen) st.start = this.animTime;
      st.seen = nebula.surgeCount;
    }
    this._nebula2dPulse.set(nid, st);
    const pf = (this.animTime - st.start) / 0.9;
    if (pf >= 0 && pf < 1) {
      const ease = 1 - (1 - pf) * (1 - pf);
      ctx.beginPath();
      ctx.arc(0, 0, radius * (0.3 + 0.9 * ease), 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(125, 211, 252, ${(0.9 * (1 - ease)).toFixed(3)})`;
      ctx.lineWidth = 4;
      ctx.stroke();
    }

    ctx.restore();
  }

  /**
   * Draws craggy faceted asteroid without solar flares or shadow cones.
   */
  /**
   * Draws a breakup fragment as a simple seeded irregular grey polygon.
   * @param {CanvasRenderingContext2D} ctx
   * @param {object} frag
   */
  drawAsteroidFragment(ctx, frag) {
    const x = frag.pos?.x ?? 0;
    const y = frag.pos?.y ?? 0;
    const r = frag.radius || 20;
    const rng = createPrng(hashStr(String(frag.id ?? `${Math.round(x)}_${Math.round(y)}`)));
    const sides = 7;

    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2 + (rng() - 0.5) * 0.4;
      const rr = r * (0.7 + rng() * 0.3);
      const px = Math.cos(a) * rr;
      const py = Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fillStyle = '#64748b';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#334155';
    ctx.stroke();
    ctx.restore();
  }

  drawAsteroid(ctx, ast) {
    const x = ast.pos?.x ?? ast.x ?? 0;
    const y = ast.pos?.y ?? ast.y ?? 0;
    const r = ast.radius || 100;

    ctx.save();
    ctx.translate(x, y);

    const astGrad = ctx.createLinearGradient(r * 0.5, -r * 0.5, -r * 0.5, r * 0.5);
    astGrad.addColorStop(0, '#475569');
    astGrad.addColorStop(0.6, '#1e293b');
    astGrad.addColorStop(1, '#0f172a');

    ctx.beginPath();
    if (ast.vertices && ast.vertices.length > 2) {
      const first = ast.vertices[0];
      ctx.moveTo(first.x - x, first.y - y);
      for (let i = 1; i < ast.vertices.length; i++) {
        ctx.lineTo(ast.vertices[i].x - x, ast.vertices[i].y - y);
      }
    } else {
      ctx.arc(0, 0, r, 0, Math.PI * 2);
    }
    ctx.closePath();
    ctx.fillStyle = astGrad;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#334155';
    ctx.stroke();

    // Procedural 2D fissures and impact craters
    const aSeed2d = hashStr(String(ast.id || `${Math.round(x)}_${Math.round(y)}`));
    const rng2d = createPrng(aSeed2d);

    const numFissures2d = 2 + Math.floor(rng2d() * 2);
    for (let f = 0; f < numFissures2d; f++) {
      const fAngle = rng2d() * Math.PI * 2;
      const startR = r * (0.1 + rng2d() * 0.25);
      const endR = r * (0.62 + rng2d() * 0.16);
      let cx = Math.cos(fAngle) * startR;
      let cy = Math.sin(fAngle) * startR;
      const dx = Math.cos(fAngle + (rng2d() - 0.5) * 0.5) * (endR - startR);
      const dy = Math.sin(fAngle + (rng2d() - 0.5) * 0.5) * (endR - startR);

      ctx.beginPath();
      ctx.moveTo(cx, cy);
      for (let seg = 1; seg <= 3; seg++) {
        const t = seg / 3;
        const jx = (rng2d() - 0.5) * r * 0.14;
        const jy = (rng2d() - 0.5) * r * 0.14;
        cx = Math.cos(fAngle) * startR + dx * t + jx;
        cy = Math.sin(fAngle) * startR + dy * t + jy;
        ctx.lineTo(cx, cy);
        if (seg === 2 && rng2d() > 0.35) {
          // Branch fissure
          const bAng = fAngle + (rng2d() > 0.5 ? 0.65 : -0.65);
          const bLen = r * (0.14 + rng2d() * 0.12);
          ctx.lineTo(cx + Math.cos(bAng) * bLen, cy + Math.sin(bAng) * bLen);
          ctx.moveTo(cx, cy);
        }
      }
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.72)';
      ctx.lineWidth = Math.max(1, r * 0.025);
      ctx.stroke();
    }

    const numCraters2d = 4 + Math.floor(rng2d() * 3);
    for (let c = 0; c < numCraters2d; c++) {
      const cAngle = rng2d() * Math.PI * 2;
      const cDist = r * (0.15 + rng2d() * 0.45);
      const crR = r * (0.09 + rng2d() * 0.13);
      const cx = Math.cos(cAngle) * cDist;
      const cy = Math.sin(cAngle) * cDist;

      // Crater pit shadow
      ctx.beginPath();
      ctx.arc(cx, cy, crR, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.48)';
      ctx.fill();

      // Sunlit raised crater rim
      ctx.beginPath();
      ctx.arc(cx, cy, crR, -Math.PI * 0.85, Math.PI * 0.15);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.42)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    if (ast.oreVeins) {
      for (const vein of ast.oreVeins) {
        ctx.save();
        ctx.rotate(vein.angle || 0);
        ctx.beginPath();
        const vDist = r * (vein.depth || 0.5);
        ctx.arc(vDist, 0, 5, 0, Math.PI * 2);

        if (vein.type === 'plasma_crystal') {
          ctx.fillStyle = '#c084fc';
          ctx.shadowColor = '#a855f7';
          ctx.shadowBlur = 8;
        } else if (vein.type === 'titanium') {
          ctx.fillStyle = '#7dd3fc';
          ctx.shadowColor = '#38bdf8';
          ctx.shadowBlur = 8;
        } else {
          ctx.fillStyle = '#fbbf24';
          ctx.shadowColor = '#f59e0b';
          ctx.shadowBlur = 6;
        }
        ctx.fill();
        ctx.restore();
      }
    }

    ctx.restore();
  }

  // ==========================================================================
  // DEBRIS & DERELICT (FALLBACK 2D)
  // ==========================================================================

  drawDebrisFieldsAndChunks(ctx, sector) {
    if (sector.debrisFields) {
      for (const f of sector.debrisFields) {
        const fx = f.pos?.x ?? f.x ?? 0;
        const fy = f.pos?.y ?? f.y ?? 0;
        ctx.save();
        ctx.beginPath();
        ctx.arc(fx, fy, f.radius || 400, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(100, 116, 139, 0.18)';
        ctx.setLineDash([8, 12]);
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      }
    }

    const chunks = [...(sector.debrisChunks || []), ...(sector.dynamicDebrisChunks || [])];
    for (const chunk of chunks) {
      const cx = chunk.pos?.x ?? chunk.x ?? 0;
      const cy = chunk.pos?.y ?? chunk.y ?? 0;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(chunk.angle || 0);

      ctx.beginPath();
      if (chunk.vertices && chunk.vertices.length > 2) {
        ctx.moveTo(chunk.vertices[0].x, chunk.vertices[0].y);
        for (let v = 1; v < chunk.vertices.length; v++) {
          ctx.lineTo(chunk.vertices[v].x, chunk.vertices[v].y);
        }
      } else {
        const cr = chunk.radius || 8;
        ctx.rect(-cr, -cr, cr * 2, cr * 2);
      }
      ctx.closePath();
      ctx.fillStyle = '#334155';
      ctx.fill();
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
    }
  }

  drawMunitionsDerelict(ctx, derelict, ships) {
    const dx = derelict.pos?.x ?? derelict.x ?? 0;
    const dy = derelict.pos?.y ?? derelict.y ?? 0;
    // Ring sits at the hull surface gap plus the depot's hit radius (approximate surface range).
    const DERELICT_HIT_RADIUS_2D = 125;
    const resupplyRange = DERELICT_HIT_RADIUS_2D + (derelict.resupplyRange ?? 150);
    const S = 2.5;

    ctx.save();
    ctx.translate(dx, dy);

    const rangePulse = 0.25 + 0.15 * Math.sin(this.animTime * 3);
    ctx.beginPath();
    ctx.arc(0, 0, resupplyRange, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(56, 189, 248, ${rangePulse})`;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([8, 8]);
    ctx.stroke();

    ctx.rotate(this.animTime * 0.05);
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(-28 * S, -20 * S, 56 * S, 40 * S);
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 2;
    ctx.strokeRect(-28 * S, -20 * S, 56 * S, 40 * S);

    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(-18 * S, -14 * S, 8 * S, 28 * S);
    ctx.fillRect(10 * S, -14 * S, 8 * S, 28 * S);

    ctx.beginPath();
    ctx.arc(0, 0, 4 * S, 0, Math.PI * 2);
    ctx.fillStyle = Math.sin(this.animTime * 4) > 0 ? '#fbbf24' : '#78350f';
    ctx.fill();

    if (derelict.progressByShip) {
      const interval = derelict.resupplyInterval || 1.0;
      for (const [shipTeam, progress] of Object.entries(derelict.progressByShip)) {
        if (progress > 0) {
          const frac = Math.min(1, progress / interval);
          ctx.beginPath();
          ctx.arc(0, 0, 36 * S, -Math.PI / 2, -Math.PI / 2 + frac * Math.PI * 2);
          ctx.strokeStyle = getAlliance(getShipAlliance({ id: shipTeam })).color;
          ctx.lineWidth = 4;
          ctx.stroke();
        }
      }
    }

    ctx.restore();
  }

  // ==========================================================================
  // PROJECTILES & WEAPON BALLISTICS (FALLBACK 2D)
  // ==========================================================================

  drawProjectile(ctx, proj) {
    const px = proj.pos?.x ?? proj.x ?? 0;
    const py = proj.pos?.y ?? proj.y ?? 0;
    const vx = proj.vel?.x ?? proj.vx ?? 0;
    const vy = proj.vel?.y ?? proj.vy ?? 0;
    const angle = Math.atan2(vy, vx);

    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(angle);

    if (proj.type === 'laser') {
      ctx.beginPath();
      ctx.moveTo(-18, 0);
      ctx.lineTo(12, 0);
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = '#38bdf8';
      ctx.shadowColor = '#0284c7';
      ctx.shadowBlur = 8;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(-12, 0);
      ctx.lineTo(10, 0);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
    } else if (proj.type === 'railgun') {
      const r = proj.radius || 6;
      ctx.strokeStyle = '#ffffff';
      ctx.fillStyle = '#c084fc';
      ctx.lineWidth = 2;
      ctx.shadowColor = '#a855f7';
      ctx.shadowBlur = 14;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (proj.type === 'torpedo') {
      // Photon-torpedo energy ball: tail opposite velocity (canvas is already rotated to the velocity).
      const style = PHOTON_TORPEDO_STYLES[proj.torpedoType] || PHOTON_TORPEDO_STYLES.standard;
      const tint = `#${style.tint.toString(16).padStart(6, '0')}`;
      const br = 9 * style.size;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(-26 * style.size, 0);
      ctx.strokeStyle = tint;
      ctx.lineWidth = 4;
      ctx.globalAlpha = 0.35;
      ctx.stroke();
      ctx.globalAlpha = 1.0;

      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1;
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        const sl = br * (k % 2 === 0 ? 2.4 : 1.6);
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * br * 0.5, Math.sin(a) * br * 0.5);
        ctx.lineTo(Math.cos(a) * sl, Math.sin(a) * sl);
        ctx.stroke();
      }

      if (typeof ctx.createRadialGradient === 'function') {
        const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, br);
        grad.addColorStop(0, '#ffffff');
        grad.addColorStop(0.35, tint);
        grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = grad;
      } else {
        ctx.fillStyle = tint;
      }
      ctx.beginPath();
      ctx.arc(0, 0, br, 0, Math.PI * 2);
      ctx.fill();
    } else if (proj.type === 'flak') {
      ctx.beginPath();
      ctx.arc(0, 0, proj.radius || 30, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(244, 63, 94, 0.7)';
      ctx.lineWidth = 3;
      ctx.stroke();
    }

    ctx.restore();
  }

  // ==========================================================================
  // STARSHIP RENDERING (FALLBACK 2D & MOCK TESTS)
  // ==========================================================================

  /**
   * Draws starship with articulated turrets, 6 RCS gas plumes, heat radiator vents,
   * 180° roll foreshortening animation, and 4-quadrant hexagonal shields.
   * Also ensures 3D mesh roll rotation is kept synchronized.
   */
  drawShip(ctx, ship, teamColor, isPlayerShip, hideHull = false, shipKey = null) {
    if (!ship || ship.pos === null) return;
    const team = shipKey || ((teamColor === '#38bdf8' || ship.team === 'alpha') ? 'alpha' : 'omega');
    if (ship.destroyed) {
      const activeExp = this.explosions3D.find(e => e.id === team);
      if (!activeExp || activeExp.life >= activeExp.climaxAt + 0.12) return;
    }

    if (ship.hyperspace?.state === 'jumping') {
      const jt = ship.hyperspace.jumpTimer ?? 0;
      if (jt >= 0.40) return;
    }
    if (ship.wormhole?.state === 'transit' && (ship.wormhole.timer ?? 0) >= 0.8) return;

    // Sync 3D hullRollGroup rotation if mesh exists
    const mesh = this.shipMeshes.get(team);
    if (mesh && mesh.hullRollGroup) {
      const rollAngle = ship.rollAngle !== undefined
        ? ship.rollAngle
        : ((ship.rollState || 0) * Math.PI);
      mesh.hullRollGroup.rotation.x = rollAngle;
    }

    if (!ctx) return;

    ctx.save();
    ctx.translate(ship.pos?.x || 0, ship.pos?.y || 0);
    ctx.rotate(ship.angle || 0);

    // Visual Roll Foreshortening Animation
    let lateralScale = 1.0;
    if (ship.rollAngle !== undefined) {
      lateralScale = Math.cos(ship.rollAngle);
    } else if (ship.rollState === 1) {
      lateralScale = -1.0;
    }

    if (ship.hyperspace?.state === 'jumping') {
      const jt = ship.hyperspace.jumpTimer ?? 0;
      const p = Math.max(0, Math.min(1.0, jt / 0.40));
      if (p > 0) {
        ctx.translate(p * p * 1800, 0);
      }
      ctx.scale(1 + p * 6.5, Math.max(0.35, (1 - p * 0.45) * lateralScale));
      // Warp stretch Cherenkov flash
      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, 40 * (1 + p * 2), 0, Math.PI * 2);
      ctx.fillStyle = `rgba(125, 211, 252, ${Math.max(0, 0.8 * (1 - p))})`;
      ctx.fill();
      ctx.restore();
    } else if (ship.hyperspace?.state === 'rebooting' && (ship.hyperspace.rebootTimer ?? 0) < 0.45) {
      const rt = ship.hyperspace.rebootTimer ?? 0;
      const u = Math.max(0, 1 - rt / 0.45);
      ctx.scale(1 + u * u * 5.0, Math.max(0.5, (1 - u * 0.3) * lateralScale));
      // Arrival snap flash
      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, 45 * (1 + u * 1.5), 0, Math.PI * 2);
      ctx.fillStyle = `rgba(56, 189, 248, ${Math.max(0, 0.7 * u)})`;
      ctx.fill();
      ctx.restore();
    } else {
      ctx.scale(1.0, lateralScale);
    }

    const hullClass = ship.hullClass || 'frigate';

    // Edge Dampening Field subtle amber-gold glow halo (2D fallback)
    const dampFactor = Math.max(0, Math.min(1, Number(ship.dampeningFactor ?? (ship.inDampeningField ? 1 : 0)) || 0));
    if (dampFactor > 0) {
      const haloRadius = (BSG_HULL_RADII[hullClass] || 60) * 0.9;
      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, haloRadius, 0, Math.PI * 2);
      if (typeof ctx.createRadialGradient === 'function') {
        const grad = ctx.createRadialGradient(0, 0, haloRadius * 0.2, 0, 0, haloRadius);
        grad.addColorStop(0, `rgba(245, 158, 11, ${(0.32 * dampFactor).toFixed(3)})`);
        grad.addColorStop(0.65, `rgba(251, 191, 36, ${(0.18 * dampFactor).toFixed(3)})`);
        grad.addColorStop(1, 'rgba(251, 191, 36, 0)');
        ctx.fillStyle = grad;
      } else {
        ctx.fillStyle = `rgba(245, 158, 11, ${(0.18 * dampFactor).toFixed(3)})`;
      }
      ctx.fill();
      ctx.restore();
    }

    if (!hideHull) {
      if (!ship.destroyed) {
        this.drawMainDrivePlume(ctx, ship, hullClass);
        this.drawRcsThrusterPlumes(ctx, ship, hullClass);
      }
      this.drawHullPlates(ctx, ship, hullClass, teamColor);
      this.drawRadiatorHeatVents(ctx, ship, hullClass);
      this.drawCockpitAndRunningLights(ctx, ship, hullClass);
      this.drawArticulatedTurrets(ctx, ship, hullClass);
    }
    if (!ship.destroyed && ship.hasShields !== false && hullClass !== 'battlestar' && hullClass !== 'nx01' && hullClass !== 'corvette') {
      this.drawHexagonalShields(ctx, ship, hullClass, teamColor);
    }

    ctx.restore();
  }

  drawMainDrivePlume(ctx, ship, hullClass) {
    const throttle = getEffectiveMainThrottle(ship);
    if (throttle <= 0) return;

    const lFactor = hullClass === 'battlestar'
      ? BATTLESTAR_DIMS.L / 2
      : (hullClass === 'dreadnought' ? DREADNOUGHT_DIMS.L / 2 : (hullClass === 'corvette' ? CORVETTE_DIMS.L / 2 : (hullClass === 'nx01' ? NX01_DIMS.L / 2 : FRIGATE_DIMS.L / 2)));
    const plumeLength = (lFactor + Math.random() * 12) * throttle;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(-lFactor, -8);
    ctx.lineTo(-lFactor - plumeLength, 0);
    ctx.lineTo(-lFactor, 8);
    ctx.closePath();

    const plumeGrad = ctx.createLinearGradient(-lFactor, 0, -lFactor - plumeLength, 0);
    plumeGrad.addColorStop(0, '#ffffff');
    plumeGrad.addColorStop(0.3, '#38bdf8');
    plumeGrad.addColorStop(0.8, '#6366f1');
    plumeGrad.addColorStop(1, 'transparent');

    ctx.fillStyle = plumeGrad;
    ctx.shadowColor = '#38bdf8';
    ctx.shadowBlur = 16;
    ctx.fill();
    ctx.restore();
  }

  drawRcsThrusterPlumes(ctx, ship, radiusOrClass) {
    const thrusters = ship.thrusters || {};
    let hullClass = 'frigate';
    if (typeof radiusOrClass === 'string') {
      hullClass = radiusOrClass;
    } else if (ship.hullClass) {
      hullClass = ship.hullClass;
    }
    const L = hullClass === 'battlestar'
      ? BATTLESTAR_DIMS.L
      : (hullClass === 'dreadnought' ? DREADNOUGHT_DIMS.L : (hullClass === 'corvette' ? CORVETTE_DIMS.L : (hullClass === 'nx01' ? NX01_DIMS.L : FRIGATE_DIMS.L)));
    const W = hullClass === 'battlestar'
      ? BATTLESTAR_DIMS.W
      : (hullClass === 'dreadnought' ? DREADNOUGHT_DIMS.W : (hullClass === 'corvette' ? CORVETTE_DIMS.W : (hullClass === 'nx01' ? NX01_DIMS.W : FRIGATE_DIMS.W)));

    const mounts = [
      { id: 'bowPort', x: L * 0.4, y: -W * 0.5, angle: Math.PI },
      { id: 'bowStarboard', x: L * 0.4, y: W * 0.5, angle: 0 },
      { id: 'sternPort', x: -L * 0.4, y: -W * 0.5, angle: Math.PI },
      { id: 'sternStarboard', x: -L * 0.4, y: W * 0.5, angle: 0 },
      { id: 'dorsalRoll', x: 0, y: 0, angle: Math.PI },
      { id: 'ventralRoll', x: 0, y: 0, angle: Math.PI },
    ];
    this.rcsMounts2d = mounts;

    for (const m of mounts) {
      const th = thrusters[m.id];
      if (!th) continue;

      ctx.save();
      ctx.translate(m.x, m.y);
      ctx.rotate(m.angle);

      if (isRcsPlumeActive(ship, th)) {
        const effThrottle = Math.max(0.2, Math.min(1.0, Number.isFinite(th.throttle) ? th.throttle : 1.0));
        const len = (7 + 5 * effThrottle) + Math.random() * 2;
        const spread = 2.2 + 1.0 * effThrottle;
        const peakAlpha = 0.24 * (0.45 + 0.55 * effThrottle);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(-spread, len);
        ctx.lineTo(spread, len);
        ctx.closePath();
        if (typeof ctx.createLinearGradient === 'function') {
          const grad = ctx.createLinearGradient(0, 0, 0, len);
          grad.addColorStop(0, `rgba(232, 244, 255, ${peakAlpha.toFixed(3)})`);
          grad.addColorStop(0.5, `rgba(200, 224, 248, ${(peakAlpha * 0.45).toFixed(3)})`);
          grad.addColorStop(1, 'rgba(185, 212, 238, 0)');
          ctx.fillStyle = grad;
        } else {
          ctx.fillStyle = `rgba(220, 238, 255, ${(peakAlpha * 0.6).toFixed(3)})`;
        }
        ctx.shadowBlur = 0;
        ctx.fill();
      }

      if (th.health !== undefined && th.health < 50) {
        if (Math.random() < 0.3) {
          ctx.beginPath();
          ctx.arc((Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6, 2, 0, Math.PI * 2);
          ctx.fillStyle = '#fbbf24';
          ctx.fill();
        }
      }
      ctx.restore();
    }
  }

  drawHullPlates(ctx, ship, hullClass, teamColor) {
    ctx.save();

    let halfL = FRIGATE_DIMS.L / 2;
    let halfW = FRIGATE_DIMS.W / 2;
    if (hullClass === 'corvette') {
      halfL = CORVETTE_DIMS.L / 2; halfW = CORVETTE_DIMS.W / 2;
    } else if (hullClass === 'dreadnought') {
      halfL = DREADNOUGHT_DIMS.L / 2; halfW = DREADNOUGHT_DIMS.W / 2;
    } else if (hullClass === 'battlestar') {
      halfL = BATTLESTAR_DIMS.L / 2; halfW = BATTLESTAR_DIMS.W / 2;
    } else if (hullClass === 'nx01') {
      halfL = NX01_DIMS.L / 2; halfW = NX01_DIMS.W / 2;
    }

    ctx.beginPath();
    if (hullClass === 'corvette') {
      // Sleek stepped Rocinante silhouette + aft drive pods + Epstein drive bell
      const s = CORVETTE_SCALE;
      ctx.moveTo(18 * s, 0);
      ctx.lineTo(15.5 * s, 2.55 * s);
      ctx.lineTo(12 * s, 3.4 * s);
      ctx.lineTo(4.3 * s, 3.85 * s);
      ctx.lineTo(4 * s, 5.15 * s);
      ctx.lineTo(-8.4 * s, 5.15 * s);
      ctx.lineTo(-8.4 * s, 5.8 * s);
      ctx.lineTo(-13.9 * s, 5.8 * s);
      ctx.lineTo(-14.75 * s, 3.8 * s);
      ctx.lineTo(-17.1 * s, 3.76 * s);
      ctx.lineTo(-17.1 * s, 2.5 * s);
      ctx.lineTo(-20 * s, 3.45 * s);
      ctx.lineTo(-20 * s, -3.45 * s);
      ctx.lineTo(-17.1 * s, -2.5 * s);
      ctx.lineTo(-17.1 * s, -3.76 * s);
      ctx.lineTo(-14.75 * s, -3.8 * s);
      ctx.lineTo(-13.9 * s, -5.8 * s);
      ctx.lineTo(-8.4 * s, -5.8 * s);
      ctx.lineTo(-8.4 * s, -5.15 * s);
      ctx.lineTo(4 * s, -5.15 * s);
      ctx.lineTo(4.3 * s, -3.85 * s);
      ctx.lineTo(12 * s, -3.4 * s);
      ctx.lineTo(15.5 * s, -2.55 * s);
    } else if (hullClass === 'dreadnought') {
      // Yamato silhouette: pointed bow, widest amidships, narrow stern.
      ctx.moveTo(halfL, 0);
      ctx.lineTo(halfL * 0.8, halfW * 0.45);
      ctx.lineTo(halfL * 0.45, halfW * 0.9);
      ctx.lineTo(halfL * 0.1, halfW);
      ctx.lineTo(-halfL * 0.6, halfW);
      ctx.lineTo(-halfL * 0.9, halfW * 0.6);
      ctx.lineTo(-halfL, halfW * 0.4);
      ctx.lineTo(-halfL, -halfW * 0.4);
      ctx.lineTo(-halfL * 0.9, -halfW * 0.6);
      ctx.lineTo(-halfL * 0.6, -halfW);
      ctx.lineTo(halfL * 0.1, -halfW);
      ctx.lineTo(halfL * 0.45, -halfW * 0.9);
      ctx.lineTo(halfL * 0.8, -halfW * 0.45);
    } else if (hullClass === 'battlestar') {
      // Original Series Battlestar Galactica: alligator head bow, twin outboard flight pods, tapered aft engine bay
      ctx.moveTo(halfL, 0);
      ctx.lineTo(255, 58);
      ctx.lineTo(135, 72);
      ctx.lineTo(90, 56);
      ctx.lineTo(85, halfW);
      ctx.lineTo(-145, halfW);
      ctx.lineTo(-165, 68);
      ctx.lineTo(-275, 56);
      ctx.lineTo(-halfL, 48);
      ctx.lineTo(-halfL, -48);
      ctx.lineTo(-275, -56);
      ctx.lineTo(-165, -68);
      ctx.lineTo(-145, -halfW);
      ctx.lineTo(85, -halfW);
      ctx.lineTo(90, -56);
      ctx.lineTo(135, -72);
      ctx.lineTo(255, -58);
    } else if (hullClass === 'nx01') {
      // Enterprise NX-01: round saucer, slim engineering hull and two long nacelles on pylons
      const segs = 20;
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const px = 40 + 72 * Math.cos(a);
        const py = 67 * Math.sin(a);
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.moveTo(-10, 18);
      ctx.lineTo(-112, 12);
      ctx.lineTo(-112, -12);
      ctx.lineTo(-10, -18);
      ctx.closePath();
      ctx.moveTo(-20, 59);
      ctx.lineTo(-112, 59);
      ctx.lineTo(-112, 45);
      ctx.lineTo(-20, 45);
      ctx.closePath();
      ctx.moveTo(-20, -59);
      ctx.lineTo(-112, -59);
      ctx.lineTo(-112, -45);
      ctx.lineTo(-20, -45);
    } else {
      // EF76 Nebulon-B Escort Frigate: hammerhead forward pod, narrow spar, flared stern engine block
      const s = FRIGATE_SCALE;
      ctx.moveTo(30 * s, 0);
      ctx.lineTo(28 * s, 3.8 * s);
      ctx.lineTo(22 * s, 6.2 * s);
      ctx.lineTo(14 * s, 6.0 * s);
      ctx.lineTo(10 * s, 2.2 * s);
      ctx.lineTo(8 * s, 1.4 * s);
      ctx.lineTo(-15 * s, 1.4 * s);
      ctx.lineTo(-19 * s, 4.6 * s);
      ctx.lineTo(-24 * s, 5.6 * s);
      ctx.lineTo(-30 * s, 4.8 * s);
      ctx.lineTo(-30 * s, -4.8 * s);
      ctx.lineTo(-24 * s, -5.6 * s);
      ctx.lineTo(-19 * s, -4.6 * s);
      ctx.lineTo(-15 * s, -1.4 * s);
      ctx.lineTo(8 * s, -1.4 * s);
      ctx.lineTo(10 * s, -2.2 * s);
      ctx.lineTo(14 * s, -6.0 * s);
      ctx.lineTo(22 * s, -6.2 * s);
      ctx.lineTo(28 * s, -3.8 * s);
    }
    ctx.closePath();

    ctx.fillStyle = '#1e293b';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = teamColor;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(halfL * 0.5, 0);
    ctx.lineTo(-halfL * 0.4, 0);
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.restore();
  }

  drawRadiatorHeatVents(ctx, ship, hullClass) {
    const heat = ship.weapons?.heat || 0;
    const maxHeat = ship.weapons?.maxHeat || 100;
    const heatRatio = Math.min(1.0, heat / maxHeat);

    let ventColor = 'rgba(68, 64, 60, 0.6)';
    if (heatRatio > 0.7) {
      ventColor = `rgba(255, 255, 255, ${0.8 + 0.2 * Math.sin(this.animTime * 10)})`;
    } else if (heatRatio > 0.3) {
      ventColor = `rgba(249, 115, 22, ${0.5 + heatRatio * 0.5})`;
    }

    ctx.save();
    ctx.fillStyle = ventColor;
    if (heatRatio > 0.5) {
      ctx.shadowColor = '#ea580c';
      ctx.shadowBlur = heatRatio * 12;
    }

    const halfL = hullClass === 'battlestar'
      ? BATTLESTAR_DIMS.L / 2
      : (hullClass === 'dreadnought' ? DREADNOUGHT_DIMS.L / 2 : (hullClass === 'corvette' ? CORVETTE_DIMS.L / 2 : (hullClass === 'nx01' ? NX01_DIMS.L / 2 : FRIGATE_DIMS.L / 2)));
    for (let f = 0; f < 3; f++) {
      const rx = -halfL * 0.4 - f * 4;
      ctx.fillRect(rx, -6, 2, 4);
      ctx.fillRect(rx, 2, 2, 4);
    }
    ctx.restore();
  }

  drawCockpitAndRunningLights(ctx, ship, hullClass) {
    const halfL = hullClass === 'battlestar'
      ? BATTLESTAR_DIMS.L / 2
      : (hullClass === 'dreadnought' ? DREADNOUGHT_DIMS.L / 2 : (hullClass === 'corvette' ? CORVETTE_DIMS.L / 2 : (hullClass === 'nx01' ? NX01_DIMS.L / 2 : FRIGATE_DIMS.L / 2)));
    const halfW = hullClass === 'battlestar'
      ? BATTLESTAR_DIMS.W / 2
      : (hullClass === 'dreadnought' ? DREADNOUGHT_DIMS.W / 2 : (hullClass === 'corvette' ? CORVETTE_DIMS.W / 2 : (hullClass === 'nx01' ? NX01_DIMS.W / 2 : FRIGATE_DIMS.W / 2)));

    ctx.save();
    ctx.beginPath();
    ctx.arc(halfL * 0.4, 0, 3, 0, Math.PI * 2);
    ctx.fillStyle = '#38bdf8';
    ctx.shadowColor = '#38bdf8';
    ctx.shadowBlur = 6;
    ctx.fill();

    const strobe = Math.sin(this.animTime * Math.PI * 2) > 0.6;
    if (strobe) {
      ctx.beginPath();
      ctx.arc(-halfL * 0.3, -halfW, 2, 0, Math.PI * 2);
      ctx.fillStyle = '#ef4444';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(-halfL * 0.3, halfW, 2, 0, Math.PI * 2);
      ctx.fillStyle = '#10b981';
      ctx.fill();
    }
    ctx.restore();
  }

  drawArticulatedTurrets(ctx, ship, hullClass) {
    if (hullClass === 'dreadnought') {
      // Five laser turrets at their physical mounts (2D +y = starboard, like the physics frame).
      const poses = Array.isArray(ship.weapons?.turrets) ? ship.weapons.turrets : [];
      const S = DREADNOUGHT_SCALE;
      ctx.save();
      for (const t of DREADNOUGHT_TURRETS) {
        const pose = poses.find((p) => p && p.id === t.id);
        const yaw = pose && Number.isFinite(pose.yaw) ? pose.yaw : (t.restYaw ?? 0);
        const elev = pose && Number.isFinite(pose.elev) ? pose.elev : (t.restElev ?? 0);
        const dir = turretBodyDir(yaw, elev, t);
        const xyLen = Math.hypot(dir.x, dir.y);
        const xyYaw = xyLen > 1e-6 ? Math.atan2(dir.y, dir.x) : (t.restYaw ?? 0);
        const isMain = t.kind === 'main';
        const offsets = isMain ? [-1.5 * S, 0, 1.5 * S] : [-1.0 * S, 0, 1.0 * S];
        const bLen = (isMain ? 9.5 : 6.0) * S * xyLen;
        const houseR = (isMain ? 3.8 : 2.9) * S;
        ctx.save();
        ctx.translate(t.x, t.y);
        ctx.rotate(xyYaw);
        ctx.fillStyle = '#94a3b8';
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.arc(0, 0, houseR, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#e2e8f0';
        for (const off of offsets) {
          ctx.fillRect(0.6 * S, off - 0.55 * S, bLen, 1.1 * S);
        }
        ctx.restore();
      }
      ctx.restore();
      return;
    }
    if (hullClass === 'corvette') {
      // Fixed bow railgun rails + 6 small PDC turret pips
      const S = CORVETTE_SCALE;
      const pdcPoses = Array.isArray(ship.weapons?.pdcs) ? ship.weapons.pdcs : [];
      ctx.save();
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(14 * S, -1.1 * S, 5.6 * S, 0.7 * S);
      ctx.fillRect(14 * S, 0.4 * S, 5.6 * S, 0.7 * S);
      for (const m of CORVETTE_PDC_MOUNTS) {
        const pose = pdcPoses.find((p) => p && p.id === m.id);
        const yaw = pose && Number.isFinite(pose.yaw) ? pose.yaw : (m.restYaw ?? 0);
        const elev = pose && Number.isFinite(pose.elev) ? pose.elev : (m.restElev ?? 0);
        const dir = turretBodyDir(yaw, elev, m);
        const xyLen = Math.hypot(dir.x, dir.y);
        const xyYaw = xyLen > 1e-6 ? Math.atan2(dir.y, dir.x) : 0;
        ctx.save();
        ctx.translate(m.x, m.y);
        ctx.rotate(xyYaw);
        ctx.fillStyle = '#475569';
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 0.7;
        ctx.beginPath();
        ctx.arc(0, 0, 1.15 * S, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(0.2 * S, -0.35 * S, 1.5 * S * Math.max(0.2, xyLen), 0.7 * S);
        ctx.restore();
      }
      ctx.restore();
      return;
    }
    if (hullClass === 'frigate') {
      // Fixed chin railgun + 4 articulated twin laser turrets + 4 flak PD turrets
      const poses = Array.isArray(ship.weapons?.turrets) ? ship.weapons.turrets : [];
      ctx.save();
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(FRIGATE_FIXED_RAILGUN.x - 2.9, -0.59, 5.8, 0.34);
      ctx.fillRect(FRIGATE_FIXED_RAILGUN.x - 2.9, 0.25, 5.8, 0.34);
      for (const m of FRIGATE_PDC_MOUNTS) {
        ctx.save();
        ctx.translate(m.x, m.y);
        ctx.fillStyle = '#475569';
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 0.6;
        ctx.beginPath();
        ctx.arc(0, 0, 0.9, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
      for (const t of FRIGATE_TURRETS) {
        const pose = poses.find((p) => p && p.id === t.id);
        const yaw = pose && Number.isFinite(pose.yaw) ? pose.yaw : (t.restYaw ?? 0);
        const elev = pose && Number.isFinite(pose.elev) ? pose.elev : (t.restElev ?? 0);
        const dir = turretBodyDir(yaw, elev, t);
        const xyLen = Math.hypot(dir.x, dir.y);
        const xyYaw = xyLen > 1e-6 ? Math.atan2(dir.y, dir.x) : Math.atan2(t.restDir?.[1] ?? 0, t.restDir?.[0] ?? 1);
        ctx.save();
        ctx.translate(t.x, t.y);
        ctx.rotate(xyYaw);
        ctx.fillStyle = '#94a3b8';
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 0.6;
        ctx.beginPath();
        ctx.arc(0, 0, 0.85, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#e2e8f0';
        for (const off of FRIGATE_TURRET_BARRELS.nebulon.offsets) {
          ctx.fillRect(0.2, off - 0.08, FRIGATE_TURRET_BARRELS.nebulon.length * xyLen, 0.16);
        }
        ctx.restore();
      }
      ctx.restore();
      return;
    }
    if (hullClass === 'nx01') {
      // 4 articulated phase cannons; no railgun, no flak.
      const poses = Array.isArray(ship.weapons?.turrets) ? ship.weapons.turrets : [];
      ctx.save();
      for (const t of NX01_TURRETS) {
        const pose = poses.find((p) => p && p.id === t.id);
        const yaw = pose && Number.isFinite(pose.yaw) ? pose.yaw : (t.restYaw ?? 0);
        const elev = pose && Number.isFinite(pose.elev) ? pose.elev : (t.restElev ?? 0);
        const dir = turretBodyDir(yaw, elev, t);
        const xyLen = Math.hypot(dir.x, dir.y);
        const xyYaw = xyLen > 1e-6 ? Math.atan2(dir.y, dir.x) : Math.atan2(t.restDir?.[1] ?? 0, t.restDir?.[0] ?? 1);
        ctx.save();
        ctx.translate(t.x, t.y);
        ctx.rotate(xyYaw);
        ctx.fillStyle = '#94a3b8';
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 0.6;
        ctx.beginPath();
        ctx.arc(0, 0, 2.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#e2e8f0';
        for (const off of NX01_TURRET_BARRELS.nx01.offsets) {
          ctx.fillRect(0.4, off - 0.2, NX01_TURRET_BARRELS.nx01.length * xyLen, 0.4);
        }
        ctx.restore();
      }
      ctx.restore();
      return;
    }
    if (hullClass === 'battlestar') {
      // 36 twin laser turrets (4 fore heavy + 32 broadside batteries) + 4 flak PD mounts; no railgun.
      const poses = Array.isArray(ship.weapons?.turrets) ? ship.weapons.turrets : [];
      ctx.save();
      for (const m of BATTLESTAR_PDC_MOUNTS) {
        ctx.save();
        ctx.translate(m.x, m.y);
        ctx.fillStyle = '#475569';
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.arc(0, 0, 2.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
      for (const t of BATTLESTAR_TURRETS) {
        const pose = poses.find((p) => p && p.id === t.id);
        const yaw = pose && Number.isFinite(pose.yaw) ? pose.yaw : (t.restYaw ?? 0);
        const elev = pose && Number.isFinite(pose.elev) ? pose.elev : (t.restElev ?? 0);
        const dir = turretBodyDir(yaw, elev, t);
        const xyLen = Math.hypot(dir.x, dir.y);
        const xyYaw = xyLen > 1e-6 ? Math.atan2(dir.y, dir.x) : Math.atan2(t.restDir?.[1] ?? 0, t.restDir?.[0] ?? 1);
        const isHeavy = t.kind === 'fore_heavy';
        const barrelSpec = BATTLESTAR_TURRET_BARRELS[t.kind] || BATTLESTAR_TURRET_BARRELS.broadside_pd;
        ctx.save();
        ctx.translate(t.x, t.y);
        ctx.rotate(xyYaw);
        ctx.fillStyle = '#94a3b8';
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 0.7;
        ctx.beginPath();
        ctx.arc(0, 0, isHeavy ? 2.4 : 1.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#e2e8f0';
        for (const off of barrelSpec.offsets) {
          ctx.fillRect(0.4, off - 0.25, barrelSpec.length * xyLen, 0.5);
        }
        ctx.restore();
      }
      ctx.restore();
      return;
    }
    const turretAngle = ship.turretAngle !== undefined ? ship.turretAngle : 0;
    const halfL = hullClass === 'corvette' ? CORVETTE_DIMS.L / 2 : FRIGATE_DIMS.L / 2;

    ctx.save();
    ctx.translate(halfL * 0.1, 0);

    ctx.beginPath();
    ctx.arc(0, 0, 6, 0, Math.PI * 2);
    ctx.fillStyle = '#334155';
    ctx.fill();
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.rotate(turretAngle - (ship.angle || 0));
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, -2, 14, 4);

    ctx.restore();
  }

  drawHexagonalShields(ctx, ship, hullClass, teamColor) {
    if (ship?.hasShields === false || hullClass === 'battlestar' || hullClass === 'nx01' || hullClass === 'corvette') return;
    const shields = ship.shields || { hp: { fore: 100, aft: 100, port: 100, starboard: 100 } };
    const maxHp = shields.maxHp || { fore: 100, aft: 100, port: 100, starboard: 100 };
    const capsuleSpec = hullClass === 'dreadnought'
      ? DREADNOUGHT_SHIELD_CAPSULE
      : (hullClass === 'frigate' ? FRIGATE_SHIELD_CAPSULE : null);
    const isCapsule = Boolean(capsuleSpec);
    const radius = isCapsule ? capsuleSpec.radius : Math.round(26 * CORVETTE_SCALE * 10) / 10;
    const capSeg = isCapsule ? (capsuleSpec.tipHalfLength - capsuleSpec.radius) : 0;
    // Capsule (stadium) outline for dreadnought & frigate, one piece per quadrant (2D +y = starboard).
    const capsulePath = (key) => {
      const q = Math.PI / 4;
      if (key === 'fore') { ctx.moveTo(capSeg, 0); ctx.arc(capSeg, 0, radius, -q, q); return; }
      if (key === 'aft') { ctx.moveTo(-capSeg, 0); ctx.arc(-capSeg, 0, radius, Math.PI - q, Math.PI + q); return; }
      if (key === 'starboard') {
        ctx.arc(capSeg, 0, radius, q, Math.PI / 2);
        ctx.lineTo(-capSeg, radius);
        ctx.arc(-capSeg, 0, radius, Math.PI / 2, Math.PI - q);
        return;
      }
      ctx.arc(capSeg, 0, radius, -q, -Math.PI / 2, true);
      ctx.lineTo(-capSeg, -radius);
      ctx.arc(-capSeg, 0, radius, -Math.PI / 2, -(Math.PI - q), true);
    };

    const quadrants = [
      { key: 'fore', start: -Math.PI / 4, end: Math.PI / 4 },
      { key: 'starboard', start: Math.PI / 4, end: (3 * Math.PI) / 4 },
      { key: 'aft', start: (3 * Math.PI) / 4, end: (5 * Math.PI) / 4 },
      { key: 'port', start: (5 * Math.PI) / 4, end: (7 * Math.PI) / 4 },
    ];

    ctx.save();
    const hsRebootDur = ship.hyperspace?.rebootDuration ?? (ship.hullClass === 'battlestar' && ship.hyperspace?.rebootCause !== 'ion_surge' ? 3.5 : 7.0);
    for (const q of quadrants) {
      const isOnline = ship.shields?.online
        ? ship.shields.online[q.key] !== false
        : !(ship.hyperspace?.state === 'jumping' || (ship.hyperspace?.state === 'rebooting' && (ship.hyperspace.rebootTimer ?? 0) < hsRebootDur));
      const hp = isOnline ? (shields.hp ? (shields.hp[q.key] || 0) : 0) : 0;
      const max = maxHp[q.key] || 100;
      if (hp <= 0 || !isOnline) continue;

      const hpRatio = max > 0 ? Math.max(0, Math.min(1, hp / max)) : 0;
      const strokeAlpha = 0.25 * hpRatio;
      const fillAlpha = 0.10 * hpRatio;

      ctx.beginPath();
      if (isCapsule) {
        capsulePath(q.key);
      } else {
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, radius, q.start, q.end);
      }
      ctx.closePath();
      ctx.fillStyle = `rgba(56, 189, 248, ${fillAlpha})`;
      ctx.fill();

      ctx.beginPath();
      if (isCapsule) {
        capsulePath(q.key);
      } else {
        ctx.arc(0, 0, radius, q.start, q.end);
      }
      ctx.lineWidth = 3;
      ctx.strokeStyle = `rgba(56, 189, 248, ${strokeAlpha})`;
      ctx.shadowColor = teamColor;
      ctx.shadowBlur = 10;
      ctx.stroke();
    }
    ctx.restore();
  }

  // ==========================================================================
  // RETICLE & COMBAT FX OVERLAYS
  // ==========================================================================

  drawLeadReticle(ctx, ship, target) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(ship.pos?.x || 0, ship.pos?.y || 0);
    ctx.lineTo(target.x, target.y);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
    ctx.setLineDash([6, 6]);
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.translate(target.x, target.y);
    ctx.beginPath();
    ctx.moveTo(0, -12);
    ctx.lineTo(12, 0);
    ctx.lineTo(0, 12);
    ctx.lineTo(-12, 0);
    ctx.closePath();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([]);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(0, 0, 2.5, 0, Math.PI * 2);
    ctx.fillStyle = '#38bdf8';
    ctx.fill();
    ctx.restore();
  }

  updateAndDrawParticles(ctx, dt, events = []) {
    for (const ev of events) {
      if (ev.type === 'flak_burst' || ev.type === 'torpedo_hit') {
        const x = ev.pos?.x ?? 0;
        const y = ev.pos?.y ?? 0;
        for (let p = 0; p < 8; p++) {
          this.fxParticles.push({
            x, y,
            vx: (Math.random() - 0.5) * 120,
            vy: (Math.random() - 0.5) * 120,
            life: 0.6,
            maxLife: 0.6,
            color: '#fbbf24',
          });
        }
      }
    }

    for (let i = this.fxParticles.length - 1; i >= 0; i--) {
      const p = this.fxParticles[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.life -= dt;
      if (p.life <= 0) {
        this.fxParticles.splice(i, 1);
        continue;
      }
      ctx.beginPath();
      ctx.arc(p.x, p.y, 2, 0, Math.PI * 2);
      ctx.fillStyle = p.color;
      ctx.globalAlpha = p.life / p.maxLife;
      ctx.fill();
    }
    ctx.globalAlpha = 1.0;
  }

  drawScreenSpaceHazardOverlays(ctx, width, height, slowMoActive) {
    if (slowMoActive) {
      ctx.save();
      ctx.strokeStyle = 'rgba(239, 68, 68, 0.4)';
      ctx.lineWidth = 12;
      ctx.strokeRect(0, 0, width, height);
      ctx.restore();
    }
  }

  // ==========================================================================
  // STATIC HELPER: RENDER 10x10 MINI GRID (FOR ENGINEER & SPECTATOR PIP)
  // ==========================================================================

  /**
   * Renders the 10x10 conduit matrix onto any canvas context.
   *
   * @param {CanvasRenderingContext2D} ctx
   * @param {object} gridData - Serialized 10x10 grid from ship.grid
   * @param {Array} drones - Array of active drones from ship.drones
   * @param {number} x - Target x offset
   * @param {number} y - Target y offset
   * @param {number} size - Square dimension in px
   * @param {string} teamColor - Alpha or Omega accent color
   */
  static renderMiniGrid10x10(ctx, gridData, drones = [], x = 0, y = 0, size = 620, teamColor = '#38bdf8') {
    if (!ctx || !gridData) return;

    ctx.save();
    ctx.translate(x, y);

    ctx.fillStyle = '#090e18';
    ctx.fillRect(0, 0, size, size);

    const rows = gridData.rows || gridData.tiles?.length || 10;
    const cols = gridData.cols || gridData.tiles?.[0]?.length || 14;

    const cellSize = Math.min(size / cols, size / rows);
    const gridW = cols * cellSize;
    const gridH = rows * cellSize;
    const offsetX = (size - gridW) / 2;
    const offsetY = (size - gridH) / 2;

    const tiles = gridData.tiles || [];
    const powerMap = gridData.lastPowerMap || gridData.powerMap || {};

    const drawMiniSourceConnectors = (tx, ty, tileType, r, c) => {
      if (cellSize < 10) return;
      const portMap = tileType === 'reactor' ? powerMap.reactorPorts : powerMap.coolantPorts;
      const ports = portMap?.[`${r},${c}`];
      const cw = Math.max(3, Math.round(cellSize * 0.22));
      const halfW = cw / 2;
      const cx = tx + cellSize / 2;
      const cy = ty + cellSize / 2;
      const rects = {
        N: [cx - halfW, ty, cw, 2],
        E: [tx + cellSize - 2, cy - halfW, 2, cw],
        S: [cx - halfW, ty + cellSize - 2, cw, 2],
        W: [tx, cy - halfW, 2, cw],
      };
      for (const dir of ['N', 'E', 'S', 'W']) {
        ctx.fillStyle = ports?.[dir] ? '#22c55e' : '#334155';
        const [rx, ry, rw, rh] = rects[dir];
        ctx.fillRect(rx, ry, rw, rh);
      }
    };

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const tile = tiles[r]?.[c];
        if (!tile || tile.type === 'void') continue;

        const tx = offsetX + c * cellSize;
        const ty = offsetY + r * cellSize;

        ctx.fillStyle = '#0f172a';
        ctx.fillRect(tx + 1, ty + 1, cellSize - 2, cellSize - 2);

        if (tile.type === 'reactor') {
          // Reactor at (2,3) — red #ef4444
          ctx.fillStyle = '#dc2626';
          ctx.fillRect(tx + 2, ty + 2, cellSize - 4, cellSize - 4);
          ctx.strokeStyle = '#ef4444';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(tx + 2, ty + 2, cellSize - 4, cellSize - 4);
          drawMiniSourceConnectors(tx, ty, 'reactor', r, c);

          ctx.fillStyle = '#ffffff';
          ctx.font = `bold ${Math.floor(cellSize * 0.3)}px monospace`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('R', tx + cellSize / 2, ty + cellSize / 2);
        } else if (tile.type === 'coolant') {
          // Coolant at (2,10) (or legacy (2,6)) — green #22c55e
          ctx.fillStyle = '#16a34a';
          ctx.fillRect(tx + 2, ty + 2, cellSize - 4, cellSize - 4);
          ctx.strokeStyle = '#22c55e';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(tx + 2, ty + 2, cellSize - 4, cellSize - 4);
          drawMiniSourceConnectors(tx, ty, 'coolant', r, c);

          ctx.fillStyle = '#ffffff';
          ctx.font = `bold ${Math.floor(cellSize * 0.3)}px monospace`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('C', tx + cellSize / 2, ty + cellSize / 2);
        } else if (tile.type === 'capacitor') {
          // Capacitor — amber #eab308 / #facc15
          ctx.fillStyle = tile.discharging ? '#eab308' : '#334155';
          ctx.fillRect(tx + 3, ty + 3, cellSize - 6, cellSize - 6);
          ctx.strokeStyle = '#facc15';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(tx + 3, ty + 3, cellSize - 6, cellSize - 6);

          ctx.fillStyle = '#ffffff';
          ctx.font = `bold ${Math.floor(cellSize * 0.22)}px monospace`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('CAP', tx + cellSize / 2, ty + cellSize / 2);
        } else {
          // Conduits: check powerFlow and coolantFlow
          const hasPower = Boolean(tile.powerFlow || (tile.allocatedPower || 0) > 0);
          const hasCoolant = Boolean(tile.coolantFlow);

          if (hasPower && hasCoolant) {
            // Medium blue + green dual dots
            ctx.fillStyle = '#3b82f6';
            ctx.beginPath();
            ctx.arc(tx + cellSize * 0.35, ty + cellSize / 2, cellSize * 0.16, 0, Math.PI * 2);
            ctx.fill();

            ctx.fillStyle = '#22c55e';
            ctx.beginPath();
            ctx.arc(tx + cellSize * 0.65, ty + cellSize / 2, cellSize * 0.16, 0, Math.PI * 2);
            ctx.fill();
          } else if (hasPower) {
            ctx.fillStyle = '#3b82f6';
            ctx.beginPath();
            ctx.arc(tx + cellSize / 2, ty + cellSize / 2, cellSize * 0.2, 0, Math.PI * 2);
            ctx.fill();
          } else if (hasCoolant) {
            ctx.fillStyle = '#22c55e';
            ctx.beginPath();
            ctx.arc(tx + cellSize / 2, ty + cellSize / 2, cellSize * 0.2, 0, Math.PI * 2);
            ctx.fill();
          } else {
            ctx.fillStyle = '#334155';
            ctx.beginPath();
            ctx.arc(tx + cellSize / 2, ty + cellSize / 2, cellSize * 0.15, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        // Broken status overlay
        if (tile.status === 'broken' || tile.status === 'burning') {
          ctx.fillStyle = 'rgba(239, 68, 68, 0.6)';
          ctx.fillRect(tx + 1, ty + 1, cellSize - 2, cellSize - 2);
        } else if (tile.empTimer > 0) {
          ctx.fillStyle = 'rgba(192, 132, 252, 0.5)';
          ctx.fillRect(tx + 1, ty + 1, cellSize - 2, cellSize - 2);
        }

        ctx.strokeStyle = 'rgba(51, 65, 85, 0.4)';
        ctx.lineWidth = 1;
        ctx.strokeRect(tx, ty, cellSize, cellSize);
      }
    }

    // Perimeter system status indicators around outer edges
    const coolantMap = powerMap.coolantMap || powerMap.coolant || {};
    const extSystems = gridData.externalSystems || [
      { key: 'weapons_flak', label: 'FLAK CANNONS', short: 'FLAK', side: 'N', cells: [[0, 1], [0, 2]] },
      { key: 'shields_fore', label: 'SHIELD FORE', short: 'SHD FORE', side: 'N', cells: [[0, 6], [0, 7]] },
      { key: 'rcs_thrusters', label: 'RCS THRUSTERS', short: 'RCS', side: 'N', cells: [[0, 11], [0, 12]] },
      { key: 'shields_aft', label: 'SHIELD AFT', short: 'SHD AFT', side: 'S', cells: [[9, 2], [9, 3]] },
      { key: 'main_drive', label: 'MAIN DRIVE', short: 'DRIVE', side: 'S', cells: [[9, 10], [9, 11]] },
      { key: 'weapons_torpedo', label: 'WPN TORPEDO', short: 'TORP', side: 'W', cells: [[1, 0], [2, 0]] },
      { key: 'shields_port', label: 'SHIELD PORT', short: 'SHD PORT', side: 'W', cells: [[4, 0], [5, 0]] },
      { key: 'weapons_laser', label: 'WPN LASER', short: 'LASER', side: 'W', cells: [[7, 0], [8, 0]] },
      { key: 'hyperspace', label: 'HYPERSPACE', short: 'HYPER', side: 'E', cells: [[1, 13], [2, 13]] },
      { key: 'shields_starboard', label: 'SHIELD STBD', short: 'SHD STBD', side: 'E', cells: [[4, 13], [5, 13]] },
      { key: 'weapons_railgun', label: 'WPN RAILGUN', short: 'RAILGUN', side: 'E', cells: [[7, 13], [8, 13]] },
    ];

    const ds = gridData.disabledSystems;
    const disabledSet = new Set(ds instanceof Set ? ds : (Array.isArray(ds) ? ds : []));
    const hullClass = gridData.hullClass ?? gridData.ship?.hullClass;
    if (hullClass === 'corvette') {
      disabledSet.add('weapons_laser');
      disabledSet.add('hyperspace');
    }

    for (const sys of extSystems) {
      if (disabledSet.has(sys.key)) continue;
      const isDisabled = false;
      const pActive = !isDisabled && (powerMap[sys.key] || 0) > 0;
      const cActive = !isDisabled && (coolantMap[sys.key] || 0) > 0;
      const sysColor = isDisabled
        ? '#1e293b'
        : ((pActive && cActive) ? '#3b82f6' : (pActive ? '#3b82f6' : (cActive ? '#22c55e' : '#334155')));

      for (const [r, c] of sys.cells) {
        ctx.fillStyle = sysColor;
        if (sys.side === 'N') {
          ctx.fillRect(offsetX + c * cellSize, offsetY, cellSize, 2);
        } else if (sys.side === 'S') {
          ctx.fillRect(offsetX + c * cellSize, offsetY + gridH - 2, cellSize, 2);
        } else if (sys.side === 'W') {
          ctx.fillRect(offsetX, offsetY + r * cellSize, 2, cellSize);
        } else if (sys.side === 'E') {
          ctx.fillRect(offsetX + gridW - 2, offsetY + r * cellSize, 2, cellSize);
        }
      }

      if (typeof ctx.fillText === 'function' && (sys.short || sys.label) && Array.isArray(sys.cells) && sys.cells.length > 0) {
        const firstCell = sys.cells[0];
        const lastCell = sys.cells[sys.cells.length - 1];
        const midR = (firstCell[0] + lastCell[0]) / 2;
        const midC = (firstCell[1] + lastCell[1]) / 2;
        const lx = offsetX + midC * cellSize + cellSize / 2;
        const ly = offsetY + midR * cellSize + cellSize / 2;
        ctx.save();
        ctx.fillStyle = '#ffffff';
        ctx.font = `bold ${Math.max(6, Math.floor(cellSize * 0.22))}px monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(sys.short || sys.label, lx, ly);
        ctx.restore();
      }
    }

    // Drones
    for (const drone of drones) {
      if (!drone.currentPos) continue;
      const dx = offsetX + (drone.currentPos.col ?? drone.currentPos.x ?? 0) * cellSize + cellSize / 2;
      const dy = offsetY + (drone.currentPos.row ?? drone.currentPos.y ?? 0) * cellSize + cellSize / 2;

      ctx.beginPath();
      ctx.arc(dx, dy, cellSize * 0.3, 0, Math.PI * 2);
      ctx.fillStyle = '#10b981';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    ctx.restore();
  }

  /**
   * Helper alias for renderMiniGrid10x10.
   */
  drawEngineerGrid(ctx, gridData, size = 620, drones = []) {
    return SpaceRenderer.renderMiniGrid10x10(ctx, gridData, drones, 0, 0, size);
  }

  static drawEngineerGrid(ctx, gridData, size = 620, drones = []) {
    return SpaceRenderer.renderMiniGrid10x10(ctx, gridData, drones, 0, 0, size);
  }

  // ==========================================================================
  // PIP VIEWER & RAYCASTING TACTICAL HELPERS
  // ==========================================================================

  /**
   * Copies the just-rendered scissor region of the WebGL canvas into an expanded
   * PiP slot's DOM mirror canvas (so DOM above the WebGL canvas cannot cover it).
   * WebGL viewport y is bottom-up; drawImage source y is top-down.
   *
   * @param {HTMLCanvasElement} sourceCanvas - the WebGL canvas
   * @param {HTMLElement} slotEl - the .pip-slot element
   * @param {number} vx - viewport x in backing pixels
   * @param {number} vy - viewport y (bottom-up) in backing pixels
   * @param {number} vw
   * @param {number} vh
   * @param {{ blackout?: boolean }} [opts]
   * @returns {boolean} true if a copy/fill happened
   */
  static copyPipToMirror(sourceCanvas, slotEl, vx, vy, vw, vh, opts = {}) {
    try {
      if (!sourceCanvas || !slotEl || !slotEl.classList || !slotEl.classList.contains('pip-expanded')) return false;
      if (typeof slotEl.querySelector !== 'function') return false;
      const mirror = slotEl.querySelector('canvas.pip-mirror');
      if (!mirror || typeof mirror.getContext !== 'function') return false;
      if (!(vw > 0) || !(vh > 0)) return false;
      if (mirror.width !== vw) mirror.width = vw;
      if (mirror.height !== vh) mirror.height = vh;
      const mctx = mirror.getContext('2d');
      if (!mctx) return false;
      if (opts.blackout) {
        mctx.fillStyle = '#02040a';
        mctx.fillRect(0, 0, vw, vh);
        return true;
      }
      mctx.drawImage(sourceCanvas, vx, sourceCanvas.height - vy - vh, vw, vh, 0, 0, vw, vh);
      return true;
    } catch (_err) {
      return false;
    }
  }

  /**
   * Composites a PiP WebGLRenderTarget texture onto a screen viewport rect using a lightweight
   * fullscreen quad pass (with optional horizontal `mirror` UV flip).
   *
   * @param {THREE.Texture} texture
   * @param {number} vx - CSS px x
   * @param {number} vy - CSS px y (bottom-up)
   * @param {number} vw - CSS px width
   * @param {number} vh - CSS px height
   * @param {{ mirror?: boolean }} [opts]
   */
  _blitPipTarget3D(texture, vx, vy, vw, vh, opts = {}) {
    const r = this.webglRenderer;
    if (!r || !texture) return;
    if (!this._pipBlitScene) {
      this._pipBlitCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      this._pipBlitGeo = new THREE.PlaneGeometry(2, 2);
      this._pipBlitMat = new THREE.ShaderMaterial({
        uniforms: {
          tDiffuse: { value: null },
          uMirror: { value: 0.0 },
        },
        vertexShader: `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = vec4(position.xy, 0.0, 1.0);
          }
        `,
        fragmentShader: `
          precision highp float;
          uniform sampler2D tDiffuse;
          uniform float uMirror;
          varying vec2 vUv;
          void main() {
            vec2 uv = vUv;
            if (uMirror > 0.5) uv.x = 1.0 - uv.x;
            gl_FragColor = texture2D(tDiffuse, uv);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }
        `,
        depthTest: false,
        depthWrite: false,
        transparent: false,
      });
      this._pipBlitMesh = new THREE.Mesh(this._pipBlitGeo, this._pipBlitMat);
      this._pipBlitMesh.frustumCulled = false;
      this._pipBlitScene = new THREE.Scene();
      this._pipBlitScene.add(this._pipBlitMesh);
    }

    this._pipBlitMat.uniforms.tDiffuse.value = texture;
    this._pipBlitMat.uniforms.uMirror.value = opts && opts.mirror ? 1.0 : 0.0;

    r.setViewport(vx, vy, vw, vh);
    r.setScissor(vx, vy, vw, vh);
    r.setScissorTest(true);
    const prevAutoClear = r.autoClear;
    r.autoClear = false;
    try {
      r.render(this._pipBlitScene, this._pipBlitCamera);
    } finally {
      r.autoClear = prevAutoClear;
    }
  }

  /**
   * Single-context multi-angle ship PiP rendering using 256x192 WebGLRenderTargets refreshed at
   * 20 Hz (PIP_REFRESH_INTERVAL_MS = 50) and composited onto the PiP viewport rects.
   *
   * @param {Array<{ el: HTMLElement, view: 'dorsal'|'side', mirror?: boolean }>} pipSlots
   * @param {object} myShip
   */
  renderMultiAnglePips3D(pipSlots = [], myShip) {
    if (!this.webglRenderer || !pipSlots || !pipSlots.length || !myShip) return;
    if (!this.canvas || !this.canvas.getBoundingClientRect) return;

    const r = this.webglRenderer;
    const canvasRect = this.canvas.getBoundingClientRect();

    // External View < 4.0s Reboot Blackout: clear active PiP viewports to #02040a and skip scene rendering
    if (this.isExternalBlackoutActive(myShip, 'pip')) {
      if (this._pipTargets) {
        for (const entry of this._pipTargets.values()) entry.lastRefreshMs = -Infinity;
      }
      r.setScissorTest(true);
      try {
        for (const slot of pipSlots) {
          if (!slot || !slot.el || !slot.el.getBoundingClientRect) continue;
          const rect = slot.el.getBoundingClientRect();
          if (rect.width <= 4 || rect.height <= 4) continue;
          const x = rect.left - canvasRect.left;
          const y = canvasRect.height - (rect.bottom - canvasRect.top);
          // three.js multiplies viewport/scissor by the pixel ratio itself: pass CSS px.
          r.setViewport(x, y, rect.width, rect.height);
          r.setScissor(x, y, rect.width, rect.height);
          r.setClearColor(0x02040a, 1.0);
          r.clear();
          if (typeof slot.el.getContext === 'function') {
            const pipCtx = slot.el.getContext('2d');
            if (pipCtx) {
              pipCtx.fillStyle = '#02040a';
              pipCtx.fillRect(0, 0, slot.el.width || rect.width, slot.el.height || rect.height);
            }
          }
        }
      } finally {
        r.setScissorTest(false);
        r.setViewport(0, 0, this.width, this.height);
      }
      return;
    }

    if (!this.pipCamera) {
      this.pipCamera = new THREE.PerspectiveCamera(44, 1, 4.0, 40000);
    }

    const shipX = myShip.pos?.x || 0;
    const shipY = -(myShip.pos?.y || 0);
    const shipZ = myShip.pos?.z || 0;
    const angle = myShip.angle || 0;

    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);

    // Longer hulls (600 m battlestar, 333 m dreadnought, 300 m frigate) need the PiP cameras pulled back to keep the ship in frame.
    const pipScale = myShip.hullClass === 'battlestar'
      ? 7.2
      : (myShip.hullClass === 'dreadnought' ? 4.0 : (myShip.hullClass === 'frigate' ? 3.8 : (myShip.hullClass === 'nx01' ? 2.9 : 1.15)));
    const myTeam = myShip.team || 'alpha';
    const myMesh = this.shipMeshes ? this.shipMeshes.get(myTeam) : null;
    const myAura = myMesh ? (myMesh.dampeningAuraMesh || myMesh.hullRollGroup?.dampeningAuraMesh) : null;

    let savedVisibility = null;
    let savedAura = null;
    const revealOwnShipForPip = () => {
      if (savedVisibility === null && myMesh && myMesh.hullRollGroup) {
        savedVisibility = myMesh.hullRollGroup.children.map((c) => ({ child: c, visible: c.visible }));
        for (const entry of savedVisibility) entry.child.visible = true;
      }
      if (savedAura === null && myAura && myAura.material && myAura.visible) {
        savedAura = { side: myAura.material.side, opacity: myAura.material.opacity };
        myAura.material.side = THREE.FrontSide;
        myAura.material.opacity = myAura.userData?.externalOpacity ?? (savedAura.side === THREE.BackSide ? savedAura.opacity * 2.8 : savedAura.opacity);
      }
    };

    const positionPipCamera = (view, aspect) => {
      this.pipCamera.near = 4.0;
      this.pipCamera.aspect = aspect;
      this.pipCamera.updateProjectionMatrix();
      if (view === 'dorsal') {
        this.pipCamera.position.set(shipX, shipY, shipZ + 180 * pipScale);
        this.pipCamera.up.set(cosA, -sinA, 0);
        this.pipCamera.lookAt(shipX, shipY, shipZ);
      } else {
        this.pipCamera.position.set(shipX - sinA * 120 * pipScale, shipY - cosA * 120 * pipScale, shipZ + 20 * pipScale);
        this.pipCamera.up.set(0, 0, 1);
        this.pipCamera.lookAt(shipX, shipY, shipZ);
      }
      this.pipCamera.updateMatrixWorld();
    };

    const useRenderTarget = typeof r.setRenderTarget === 'function' && typeof THREE.WebGLRenderTarget === 'function';
    const blitFn = this._blitPipTarget3D || SpaceRenderer.prototype._blitPipTarget3D;

    try {
      if (useRenderTarget) {
        if (!this._pipTargets) this._pipTargets = new Map();
        const nowMs = (typeof performance !== 'undefined' && typeof performance.now === 'function')
          ? performance.now()
          : Date.now();

        for (const slot of pipSlots) {
          if (!slot || !slot.el || !slot.el.getBoundingClientRect) continue;
          if (slot.view !== 'dorsal' && slot.view !== 'side') continue;
          const rect = slot.el.getBoundingClientRect();
          if (rect.width <= 4 || rect.height <= 4) continue;

          const x = rect.left - canvasRect.left;
          const y = canvasRect.height - (rect.bottom - canvasRect.top);
          const aspect = rect.width / rect.height;

          let entry = this._pipTargets.get(slot.view);
          if (!entry) {
            const rt = new THREE.WebGLRenderTarget(PIP_TARGET_WIDTH, PIP_TARGET_HEIGHT, {
              minFilter: THREE.LinearFilter,
              magFilter: THREE.LinearFilter,
              format: THREE.RGBAFormat,
              depthBuffer: true,
              stencilBuffer: false,
            });
            entry = { rt, lastRefreshMs: -Infinity };
            this._pipTargets.set(slot.view, entry);
          }

          if ((nowMs - entry.lastRefreshMs) >= PIP_REFRESH_INTERVAL_MS) {
            revealOwnShipForPip();
            positionPipCamera(slot.view, aspect);

            const prevTarget = typeof r.getRenderTarget === 'function' ? r.getRenderTarget() : null;
            r.setScissorTest(false);
            r.setRenderTarget(entry.rt);
            try {
              const skyCubeTex = (this.cosmicBackdrop?.visible && this.qualityBackdropEnabled !== false)
                ? this.cosmicBackdrop._skyCubeRT?.texture
                : null;
              if (skyCubeTex && this.scene) {
                const prevBg = this.scene.background;
                const prevStarVis = this.starfield3d ? this.starfield3d.visible : false;
                this.scene.background = skyCubeTex;
                if (this.starfield3d) this.starfield3d.visible = false;
                try {
                  r.render(this.scene, this.pipCamera);
                } finally {
                  this.scene.background = prevBg;
                  if (this.starfield3d) this.starfield3d.visible = prevStarVis;
                }
              } else {
                const prevBackdropMode = this.cosmicBackdrop ? this.cosmicBackdrop.viewMode : null;
                if (this.cosmicBackdrop) this.cosmicBackdrop.setViewMode('horizon');
                try {
                  if (typeof this.renderSceneWithBackdrop3D === 'function') {
                    this.renderSceneWithBackdrop3D(this.pipCamera);
                  } else {
                    r.render(this.scene, this.pipCamera);
                  }
                } finally {
                  if (this.cosmicBackdrop && prevBackdropMode) {
                    this.cosmicBackdrop.setViewMode(prevBackdropMode);
                  }
                }
              }
              entry.lastRefreshMs = nowMs;
            } finally {
              r.setRenderTarget(prevTarget);
            }
          }

          blitFn.call(this, entry.rt.texture, x, y, rect.width, rect.height, { mirror: Boolean(slot.mirror) });
        }
      } else {
        // Legacy fallback for minimal test mock renderers lacking setRenderTarget
        revealOwnShipForPip();
        const prevBackdropMode = this.cosmicBackdrop ? this.cosmicBackdrop.viewMode : null;
        if (this.cosmicBackdrop) this.cosmicBackdrop.setViewMode('horizon');
        r.setScissorTest(true);
        try {
          for (const slot of pipSlots) {
            if (!slot || !slot.el || !slot.el.getBoundingClientRect) continue;
            if (slot.view !== 'dorsal' && slot.view !== 'side') continue;
            const rect = slot.el.getBoundingClientRect();
            if (rect.width <= 4 || rect.height <= 4) continue;

            const x = rect.left - canvasRect.left;
            const y = canvasRect.height - (rect.bottom - canvasRect.top);
            const aspect = rect.width / rect.height;

            positionPipCamera(slot.view, aspect);
            r.setViewport(x, y, rect.width, rect.height);
            r.setScissor(x, y, rect.width, rect.height);
            if (typeof this.renderSceneWithBackdrop3D === 'function') {
              this.renderSceneWithBackdrop3D(this.pipCamera);
            } else {
              r.render(this.scene, this.pipCamera);
            }
          }
        } finally {
          if (this.cosmicBackdrop && prevBackdropMode) {
            this.cosmicBackdrop.setViewMode(prevBackdropMode);
          }
        }
      }
    } finally {
      r.setScissorTest(false);
      r.setViewport(0, 0, this.width, this.height);
      if (savedVisibility) {
        for (const entry of savedVisibility) {
          entry.child.visible = entry.visible;
        }
      }
      if (savedAura && myAura && myAura.material) {
        myAura.material.side = savedAura.side;
        myAura.material.opacity = savedAura.opacity;
      }
    }
  }

  /**
   * Returns the nearest live hostile ship (any other alliance than myTeam's) hit by the ray, or null.
   * Returns the snapshot's own ship objects (never copies).
   */
  _pickHostileShipOnRay(ray, snapshot, myTeam) {
    const ships = snapshot?.ships;
    if (!ships) return null;
    const mine = getShipAlliance(ships[myTeam] || { id: myTeam });
    let best = null;
    let bestDist = Infinity;
    for (const [key, ship] of Object.entries(ships)) {
      if (!ship || key === myTeam || !ship.pos || ship.destroyed) continue;
      const alliance = getShipAlliance((ship.alliance || ship.id || ship.team) ? ship : { id: key });
      if (alliance === mine) continue;
      const center = new THREE.Vector3(ship.pos.x, -ship.pos.y, ship.pos.z || 0);
      const radius = (ship.radius || BSG_HULL_RADII[ship.hullClass] || 150) * 1.1;
      if (!ray.intersectsSphere(new THREE.Sphere(center, radius))) continue;
      const d = ray.origin.distanceTo(center);
      if (d < bestDist) { best = ship; bestDist = d; }
    }
    return best;
  }

  /**
   * Projects screen coordinates into a 3D aiming vector (aimAngle, aimPitch)
   * by raycasting against targets (enemy ship, asteroids) or the orbital plane.
   *
   * @param {number} clientX
   * @param {number} clientY
   * @param {object} snapshot
   * @param {string} [myTeam='alpha']
   * @returns {{ aimAngle: number, aimPitch: number, targetX?: number, targetY?: number, targetZ?: number, targetType?: string, target?: object }}
   */
  screenToAim3D(clientX, clientY, snapshot, myTeam = 'alpha') {
    const myShip = snapshot?.ships?.[myTeam];
    const myPos = myShip?.pos || { x: 0, y: 0, z: 0 };
    const myX = myPos.x || 0;
    const myY = myPos.y || 0;
    const myZ = myPos.z || 0;

    let targetX = myX + Math.cos(myShip?.angle || 0) * 1000;
    let targetY = myY + Math.sin(myShip?.angle || 0) * 1000;
    let targetZ = myZ;
    let targetType = undefined;
    let target = undefined;

    if (this.webglRenderer && this.camera3d && this.canvas?.getBoundingClientRect) {
      const rect = this.canvas.getBoundingClientRect();
      const ndcX = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
      const ndcY = -(((clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1);

      const raycaster = new THREE.Raycaster();
      raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera3d);

      let hit = false;

      // 1. Check every hostile ship sphere (nearest along the ray wins)
      const enemyShip = myShip?.targetAvailable !== false
        ? this._pickHostileShipOnRay(raycaster.ray, snapshot, myTeam)
        : null;
      if (enemyShip) {
        {
          targetX = enemyShip.pos.x;
          targetY = enemyShip.pos.y;
          targetZ = enemyShip.pos.z || 0;
          targetType = 'ship';
          target = enemyShip;
          hit = true;
        }
      }

      // 2. Check asteroids
      if (!hit && snapshot?.sector?.asteroids) {
        for (const ast of snapshot.sector.asteroids) {
          if (ast.destroyed) continue;
          const astThree = new THREE.Vector3(ast.pos?.x ?? ast.x ?? 0, -(ast.pos?.y ?? ast.y ?? 0), ast.pos?.z ?? ast.z ?? 0);
          const sphere = new THREE.Sphere(astThree, ast.radius || 100);
          if (raycaster.ray.intersectsSphere(sphere)) {
            targetX = ast.pos?.x ?? ast.x ?? 0;
            targetY = ast.pos?.y ?? ast.y ?? 0;
            targetZ = ast.pos?.z ?? ast.z ?? 0;
            targetType = 'asteroid';
            target = ast;
            hit = true;
            break;
          }
        }
      }

      // 3. Raycast onto ship elevation plane or z = 0
      if (!hit) {
        const orig = raycaster.ray.origin;
        const dir = raycaster.ray.direction;
        const planeZ = myZ;
        if (Math.abs(dir.z) > 1e-5) {
          const t = (planeZ - orig.z) / dir.z;
          if (t > 0) {
            targetX = orig.x + dir.x * t;
            targetY = -(orig.y + dir.y * t);
            targetZ = planeZ;
            hit = true;
          }
        }
        if (!hit) {
          targetX = orig.x + dir.x * 1200;
          targetY = -(orig.y + dir.y * 1200);
          targetZ = orig.z + dir.z * 1200;
        }
      }
    } else {
      const p = this.screenToWorldOnPlane(clientX, clientY, snapshot, myTeam);
      targetX = p.x;
      targetY = p.y;
      targetZ = p.z || 0;
      targetType = p.targetType;
      target = p.target;
    }

    const dx = targetX - myX;
    const dy = targetY - myY;
    const dz = targetZ - myZ;
    const distHoriz = Math.hypot(dx, dy);

    const aimAngle = Math.atan2(dy, dx);
    const MAX_PITCH_RAD = (80 * Math.PI) / 180;
    let aimPitch = Math.atan2(dz, Math.max(1, distHoriz));
    aimPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, aimPitch));

    return {
      aimAngle,
      aimPitch,
      targetX,
      targetY,
      targetZ,
      targetType,
      target,
    };
  }

  /**
   * Projects click/tap screen coordinates onto the game plane (Z = 0 or planeZ) or entities.
   *
   * @param {number} clientX
   * @param {number} clientY
   * @param {object|number} [snapshotOrPlaneZ]
   * @param {string} [myTeam='alpha']
   * @param {number} [planeZ=0]
   * @returns {{ x: number, y: number, z?: number, targetType?: string, target?: object }}
   */
  screenToWorldOnPlane(clientX, clientY, snapshotOrPlaneZ, myTeam = 'alpha', planeZ = 0) {
    let snapshot = null;
    let targetZ = 0;
    if (typeof snapshotOrPlaneZ === 'number') {
      targetZ = snapshotOrPlaneZ;
    } else if (snapshotOrPlaneZ && typeof snapshotOrPlaneZ === 'object') {
      snapshot = snapshotOrPlaneZ;
      if (typeof planeZ === 'number') targetZ = planeZ;
    }

    if (this.webglRenderer && this.camera3d && this.canvas?.getBoundingClientRect) {
      const rect = this.canvas.getBoundingClientRect();
      const ndcX = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
      const ndcY = -(((clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1);

      const raycaster = new THREE.Raycaster();
      raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera3d);

      const myShip = snapshot?.ships?.[myTeam];

      // 1. Check every hostile ship sphere if targetAvailable is not false
      const enemyShip = myShip?.targetAvailable !== false
        ? this._pickHostileShipOnRay(raycaster.ray, snapshot, myTeam)
        : null;
      if (enemyShip) {
        {
          return { x: enemyShip.pos.x, y: enemyShip.pos.y, z: enemyShip.pos.z || 0, targetType: 'ship', target: enemyShip };
        }
      }

      // 2. Check active asteroids
      if (snapshot?.sector?.asteroids) {
        for (const ast of snapshot.sector.asteroids) {
          if (ast.destroyed) continue;
          const astPos = new THREE.Vector3(ast.pos?.x ?? ast.x ?? 0, -(ast.pos?.y ?? ast.y ?? 0), ast.pos?.z ?? ast.z ?? 0);
          const sphere = new THREE.Sphere(astPos, ast.radius || 100);
          if (raycaster.ray.intersectsSphere(sphere)) {
            return { x: ast.pos?.x ?? ast.x ?? 0, y: ast.pos?.y ?? ast.y ?? 0, z: ast.pos?.z ?? ast.z ?? 0, targetType: 'asteroid', target: ast };
          }
        }
      }

      // 3. Intersect Z = targetZ plane
      const orig = raycaster.ray.origin;
      const dir = raycaster.ray.direction;
      if (Math.abs(dir.z) > 1e-5) {
        const t = (targetZ - orig.z) / dir.z;
        if (t > 0) {
          return { x: orig.x + dir.x * t, y: -(orig.y + dir.y * t), z: targetZ };
        }
      }

      return { x: orig.x + dir.x * 800, y: -(orig.y + dir.y * 800), z: orig.z + dir.z * 800 };
    }

    // 2D Fallback
    const rect = (this.canvas && this.canvas.getBoundingClientRect)
      ? this.canvas.getBoundingClientRect()
      : { left: 0, top: 0, width: this.width, height: this.height };
    const cx = clientX - (rect.left || 0);
    const cy = clientY - (rect.top || 0);
    const worldX = (cx - this.width / 2) / (this.zoom || 1) + (this.cameraPos.x || 0);
    const worldY = (cy - this.height / 2) / (this.zoom || 1) + (this.cameraPos.y || 0);
    return { x: worldX, y: worldY, z: targetZ };
  }

  /**
   * Projects enemy ship position to screen or clamps to viewport edge with indicator arrow angle.
   *
   * @param {object} myShip
   * @param {object} enemyShip
   * @param {{ width: number, height: number }} [viewportRect]
   * @returns {{ visible: boolean, screenX?: number, screenY?: number, arrowAngleRad?: number, inFrustum?: boolean, distanceMeters?: number }}
   */
  projectShipsToViewportEdges(myShip, visibleShips = [], designatedTargetId = null, viewportRect = null, matchMode = undefined) {
    if (!myShip || !myShip.pos || myShip.sensorsOnline === false || myShip.hyperspace?.state === 'jumping') {
      return [];
    }
    const list = Array.isArray(visibleShips) ? visibleShips : [];
    const results = [];
    const myAlliance = myShip.alliance || myShip.team || myShip.id;
    const threeAlliance = isThreeAllianceView(matchMode, [myShip, ...list]);
    for (const target of list) {
      if (!target || !target.pos || target.destroyed || target.id === myShip.id) continue;
      if (target.hyperspace?.state === 'jumping') continue;
      const targetAlliance = target.alliance || target.team || target.id;
      const isAlly = targetAlliance === myAlliance;
      if (!isAlly && (myShip.targetAvailable === false || target.enemyHiddenInNebula === true)) continue;
      if (!isAlly && Array.isArray(myShip.visibleHostileIds) && !myShip.visibleHostileIds.includes(target.id)) continue;

      const proj = this._projectSingleShipEdge(myShip, target, viewportRect);
      if (!proj.visible) continue;

      const d = proj.distanceMeters || 0;
      const t = Math.max(0, Math.min(1, (d - 1500) / (6500 - 1500)));
      const scale = 1.35 - t * (1.35 - 0.65);
      let opacity = 0.95 - t * (0.95 - 0.35);
      const isDesignated = Boolean(designatedTargetId && target.id === designatedTargetId && !isAlly);
      if (isDesignated) {
        opacity = Math.max(opacity, 0.75);
      }
      const color = isDesignated
        ? '#fbbf24'
        : (threeAlliance ? getAlliance(getShipAlliance(target)).color : (isAlly ? '#38bdf8' : '#f43f5e'));
      results.push({
        ...proj,
        shipId: target.id,
        name: target.name || target.id,
        isAlly,
        isDesignated,
        tag: isDesignated ? 'TGT' : null,
        color,
        scale,
        opacity,
      });
    }
    return results;
  }

  projectEnemyToViewportEdge(myShip, enemyShip, viewportRect) {
    if (!myShip || !myShip.pos || !enemyShip || !enemyShip.pos || enemyShip.destroyed || myShip.targetAvailable === false) {
      return { visible: false };
    }
    return this._projectSingleShipEdge(myShip, enemyShip, viewportRect);
  }

  _projectSingleShipEdge(myShip, enemyShip, viewportRect) {
    if (!myShip || !myShip.pos || !enemyShip || !enemyShip.pos || enemyShip.destroyed) {
      return { visible: false };
    }

    const w = viewportRect?.width || this.width || 1280;
    const h = viewportRect?.height || this.height || 720;
    const pad = 36;
    const centerX = w / 2;
    const centerY = h / 2;

    const dxWorld = enemyShip.pos.x - myShip.pos.x;
    const dyWorld = enemyShip.pos.y - myShip.pos.y;
    const dzWorld = (enemyShip.pos.z || 0) - (myShip.pos.z || 0);
    const distanceMeters = Math.hypot(dxWorld, dyWorld, dzWorld);

    if (this.camera3d) {
      this.camera3d.updateMatrixWorld();
      const enemyThreePos = new THREE.Vector3(enemyShip.pos.x, -enemyShip.pos.y, enemyShip.pos.z || 0);

      // Camera view space: -Z is forward, +X is right, +Y is up
      const v = enemyThreePos.clone().applyMatrix4(this.camera3d.matrixWorldInverse);
      const vz = v.z;

      let screenX, screenY;
      let inFrustum = false;

      if (vz < -0.5) {
        // In front of camera
        const projected = enemyThreePos.clone().project(this.camera3d);
        screenX = (projected.x * 0.5 + 0.5) * w;
        screenY = (-projected.y * 0.5 + 0.5) * h;
        inFrustum = (projected.x >= -1 && projected.x <= 1 && projected.y >= -1 && projected.y <= 1 && projected.z >= -1 && projected.z <= 1);
      } else {
        // Behind camera: avoid negative-W NDC flip by projecting outwards along view direction
        const dirX = Math.abs(v.x) < 1e-4 && Math.abs(v.y) < 1e-4 ? 0 : v.x;
        const dirY = Math.abs(v.x) < 1e-4 && Math.abs(v.y) < 1e-4 ? 1 : -v.y;
        screenX = centerX + dirX * 10000;
        screenY = centerY + dirY * 10000;
        inFrustum = false;
      }

      let edgeX = screenX;
      let edgeY = screenY;

      if (!inFrustum || screenX < pad || screenX > w - pad || screenY < pad || screenY > h - pad) {
        const dx = screenX - centerX;
        const dy = screenY - centerY;
        const maxHalfW = Math.max(10, w / 2 - pad);
        const maxHalfH = Math.max(10, h / 2 - pad);
        const scaleX = Math.abs(dx) > 1e-6 ? maxHalfW / Math.abs(dx) : 1e9;
        const scaleY = Math.abs(dy) > 1e-6 ? maxHalfH / Math.abs(dy) : 1e9;
        const scale = Math.min(scaleX, scaleY);
        edgeX = centerX + dx * scale;
        edgeY = centerY + dy * scale;
      }

      const arrowAngleRad = Math.atan2(edgeY - centerY, edgeX - centerX);
      const isInside = Boolean(inFrustum && screenX >= pad && screenX <= w - pad && screenY >= pad && screenY <= h - pad);

      return {
        visible: true,
        screenX: edgeX,
        screenY: edgeY,
        arrowAngleRad,
        inFrustum: isInside,
        distanceMeters,
      };
    }

    // 2D Fallback
    const angleToEnemy = Math.atan2(dyWorld, dxWorld);
    const relAngle = angleToEnemy - (myShip.angle || 0) + Math.PI / 2;
    const maxR = Math.min(w / 2 - pad, h / 2 - pad);
    const edgeX = centerX + Math.cos(relAngle) * maxR;
    const edgeY = centerY + Math.sin(relAngle) * maxR;

    return {
      visible: true,
      screenX: edgeX,
      screenY: edgeY,
      arrowAngleRad: Math.atan2(edgeY - centerY, edgeX - centerX),
      inFrustum: false,
      distanceMeters,
    };
  }

  /**
   * Expresses a physics-frame world direction in the last rendered camera's view space
   * (three.js camera frame: +X right, +Y up, -Z forward), for infinite-distance markers.
   * Returns null without a 3D camera (2D fallback).
   *
   * @param {{ x: number, y: number, z?: number }} dirPhysics
   * @returns {{ x: number, y: number, z: number, fov: number, aspect: number }|null}
   */
  getCameraViewDirection(dirPhysics) {
    if (!dirPhysics || !this.camera3d) return null;
    this.camera3d.updateMatrixWorld();
    const v = new THREE.Vector3(dirPhysics.x ?? 0, -(dirPhysics.y ?? 0), dirPhysics.z ?? 0);
    v.transformDirection(this.camera3d.matrixWorldInverse);
    return { x: v.x, y: v.y, z: v.z, fov: this.camera3d.fov || 62, aspect: this.camera3d.aspect || 1 };
  }

  /**
   * Projects a 3D physics world position and radius into 2D viewport pixel coordinates.
   *
   * @param {{ x: number, y: number, z?: number }} worldPos
   * @param {number} [worldRadius=0]
   * @param {{ width?: number, height?: number }} [viewportRect=null]
   * @returns {{ visible: boolean, inFrustum: boolean, screenX: number, screenY: number, screenRadius: number, depth: number }}
   */
  projectWorldToScreen(worldPos, worldRadius = 0, viewportRect = null) {
    if (!worldPos) {
      return { visible: false, inFrustum: false, screenX: -9999, screenY: -9999, screenRadius: 0, depth: 0 };
    }

    const w = viewportRect?.width || this.width || 1280;
    const h = viewportRect?.height || this.height || 720;
    const wx = worldPos.x ?? 0;
    const wy = worldPos.y ?? 0;
    const wz = worldPos.z ?? 0;

    if (this.camera3d) {
      this.camera3d.updateMatrixWorld();
      const threePos = new THREE.Vector3(wx, -wy, wz);
      const viewPos = threePos.clone().applyMatrix4(this.camera3d.matrixWorldInverse);
      const depth = -viewPos.z;
      if (depth <= 1) {
        return { visible: false, inFrustum: false, screenX: -9999, screenY: -9999, screenRadius: 0, depth };
      }

      const p = threePos.project(this.camera3d);
      const screenX = (p.x * 0.5 + 0.5) * w;
      const screenY = (-p.y * 0.5 + 0.5) * h;
      const inFrustum = (
        p.x >= -1.02 && p.x <= 1.02 &&
        p.y >= -1.02 && p.y <= 1.02 &&
        p.z >= -1 && p.z <= 1
      );
      const fovRad = ((this.camera3d.fov || 62) * Math.PI) / 180;
      const focalPx = (h * 0.5) / Math.max(1e-4, Math.tan(fovRad * 0.5));
      const screenRadius = (Math.max(0, worldRadius || 0) / Math.max(1, depth)) * focalPx;

      return { visible: true, inFrustum, screenX, screenY, screenRadius, depth };
    }

    const zoom = this.zoom || 1;
    const camX = this.cameraPos?.x || 0;
    const camY = this.cameraPos?.y || 0;
    const camZ = this.cameraPos?.z || 0;
    const screenX = w * 0.5 + (wx - camX) * zoom;
    const screenY = h * 0.5 + (wy - camY) * zoom;
    const inFrustum = screenX >= -24 && screenX <= w + 24 && screenY >= -24 && screenY <= h + 24;
    const depth = Math.hypot(wx - camX, wy - camY, wz - camZ);
    return {
      visible: true,
      inFrustum,
      screenX,
      screenY,
      screenRadius: Math.max(0, worldRadius || 0) * zoom,
      depth,
    };
  }

  // ==========================================================================
  // STATIC HELPER: RENDER ARENA MINI-MAP RADAR
  // ==========================================================================

  /**
   * Static renderer for tactical 3D tilted perspective arena radar mini-map.
   *
   * @param {HTMLCanvasElement} canvas
   * @param {object} snapshot
   * @param {string} [myTeam='alpha']
   */
  static renderArenaMiniMap(canvas, snapshot, myTeam = 'alpha') {
    if (!canvas || typeof canvas.getContext !== 'function') return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width || 160;
    const h = canvas.height || 160;
    const ARENA_RADIUS = snapshot?.sector?.arenaRadius || 7875;
    const cx = w / 2;
    const cy = h / 2;
    const rX = Math.min(w, h) / 2 - 4;
    const tiltY = 0.62;
    const rY = rX * tiltY;
    const scale = rX / ARENA_RADIUS;

    ctx.save();
    if (ctx.clearRect) {
      ctx.clearRect(0, 0, w, h);
    }

    // Helper: draw tilted ellipse using polylines (compatible with environments without ctx.ellipse)
    const drawTiltedCircle = (centerX, centerY, radiusX, radiusY, segments = 32) => {
      ctx.beginPath();
      for (let i = 0; i <= segments; i++) {
        const theta = (i / segments) * Math.PI * 2;
        const px = centerX + Math.cos(theta) * radiusX;
        const py = centerY + Math.sin(theta) * radiusY;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    };

    // Helper: 3D entity projection to tilted orbital disc
    const project3D = (pos) => {
      const x = pos?.x ?? 0;
      const y = pos?.y ?? 0;
      const z = pos?.z ?? 0;
      const bx = cx + x * scale;
      const by = cy + (y * scale) * tiltY;
      const ex = bx;
      const ey = by - (z * scale) * 0.75;
      return { bx, by, ex, ey, x, y, z };
    };

    // Helper: draw elevation stem for entities above or below orbital plane
    const drawStem = (p, color) => {
      if (Math.abs(p.z) > 15) {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        if (typeof ctx.setLineDash === 'function') ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(p.bx, p.by);
        ctx.lineTo(p.ex, p.ey);
        ctx.stroke();
        if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(p.bx, p.by, 1.2, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.restore();
      }
    };

    // Background disk
    drawTiltedCircle(cx, cy, rX, rY);
    ctx.fillStyle = 'rgba(7, 11, 20, 0.35)';
    ctx.fill();

    // Radar perimeter ring
    drawTiltedCircle(cx, cy, rX, rY);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.4)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Inner range rings
    for (let ring = 1; ring <= 2; ring++) {
      drawTiltedCircle(cx, cy, (rX * ring) / 3, (rY * ring) / 3);
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.15)';
      ctx.lineWidth = 1;
      if (typeof ctx.setLineDash === 'function') ctx.setLineDash([4, 6]);
      ctx.stroke();
    }
    if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);

    // Crosshairs on reference plane
    ctx.beginPath();
    ctx.moveTo(cx - rX, cy);
    ctx.lineTo(cx + rX, cy);
    ctx.moveTo(cx, cy - rY);
    ctx.lineTo(cx, cy + rY);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.12)';
    ctx.lineWidth = 1;
    ctx.stroke();

    const ships = snapshot?.ships || {};
    const isSpectator = myTeam === 'spectator';
    const myShip = isSpectator ? null : ships[myTeam];
    const sensorsOffline = !isSpectator && myShip && (myShip.hyperspace?.state === 'jumping' || myShip.sensorsOnline === false);

    // Radar Minimap Gating: render clean dark radar dial with 'SENSORS REBOOTING' text and omit all contacts
    if (sensorsOffline) {
      if (typeof ctx.fillText === 'function') {
        ctx.save();
        ctx.fillStyle = '#f59e0b';
        ctx.font = 'bold 9px monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('SENSORS REBOOTING', cx, cy);
        ctx.restore();
      }
      ctx.restore();
      return;
    }

    const sector = snapshot?.sector || {};

    // Gravity Wells
    if (sector.gravityWells) {
      for (const well of sector.gravityWells) {
        const p = project3D(well.pos || well);
        drawStem(p, 'rgba(192, 132, 252, 0.4)');

        const pullRx = Math.max(3, (well.pullRadius || 1500) * scale);
        const pullRy = Math.max(2, pullRx * tiltY);
        drawTiltedCircle(p.ex, p.ey, pullRx, pullRy);
        ctx.strokeStyle = 'rgba(192, 132, 252, 0.25)';
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(p.ex, p.ey, 2, 0, Math.PI * 2);
        ctx.fillStyle = '#c084fc';
        ctx.fill();
      }
    }

    // Ion Nebulae
    if (sector.ionNebulae) {
      for (const neb of sector.ionNebulae) {
        const p = project3D(neb.pos || neb);
        drawStem(p, 'rgba(56, 189, 248, 0.3)');

        const nebRx = Math.max(4, (neb.radius || 500) * scale);
        const nebRy = Math.max(2.5, nebRx * tiltY);
        drawTiltedCircle(p.ex, p.ey, nebRx, nebRy);
        ctx.fillStyle = 'rgba(56, 189, 248, 0.15)';
        ctx.fill();
      }
    }

    // Munitions Derelict
    if (sector.munitionsDerelict && !sector.munitionsDerelict.destroyed) {
      const d = sector.munitionsDerelict;
      const p = project3D(d.pos || d);
      drawStem(p, 'rgba(245, 158, 11, 0.4)');
      ctx.beginPath();
      ctx.arc(p.ex, p.ey, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = '#f59e0b';
      ctx.fill();
    }

    // Asteroids (skip destroyed)
    if (sector.asteroids) {
      for (const ast of sector.asteroids) {
        if (ast.destroyed) continue;
        const p = project3D(ast.pos || ast);
        drawStem(p, 'rgba(100, 116, 139, 0.4)');
        ctx.beginPath();
        ctx.arc(p.ex, p.ey, Math.max(1, (ast.radius || 100) * scale), 0, Math.PI * 2);
        ctx.fillStyle = '#64748b';
        ctx.fill();
      }
    }

    // Asteroid breakup fragments (skip destroyed)
    if (sector.asteroidFragments) {
      for (const frag of sector.asteroidFragments) {
        if (!frag || frag.destroyed) continue;
        const p = project3D(frag.pos || frag);
        ctx.beginPath();
        ctx.arc(p.ex, p.ey, 1.5, 0, Math.PI * 2);
        ctx.fillStyle = '#94a3b8';
        ctx.fill();
      }
    }

    // Debris chunks
    if (sector.debrisChunks || sector.dynamicDebrisChunks) {
      ctx.fillStyle = '#475569';
      for (const chunk of [...(sector.debrisChunks || []), ...(sector.dynamicDebrisChunks || [])]) {
        const p = project3D(chunk.pos || chunk);
        ctx.fillRect(p.ex - 0.75, p.ey - 0.75, 1.5, 1.5);
      }
    }

    // Outpost Hyperion (Co-Op Wave Raid) & Sector Crisis Beacon
    const outpost = snapshot?.waveRaid?.active ? snapshot.waveRaid.outpost : null;
    if (outpost && !outpost.destroyed && outpost.pos) {
      const op = project3D(outpost.pos);
      drawStem(op, '#38bdf8');
      ctx.save();
      ctx.beginPath();
      ctx.arc(op.ex, op.ey, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = '#38bdf8';
      ctx.fill();
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();
    }
    const kmTransport = sector.kmTransport;
    if (kmTransport && !kmTransport.destroyed && kmTransport.pos) {
      const kp = project3D(kmTransport.pos);
      const holding = Array.isArray(kmTransport.holdingShipIds) && kmTransport.holdingShipIds.length > 0;
      const holdRx = Math.max(5, ((kmTransport.radius || 120) + 500) * scale);
      const holdRy = Math.max(3, holdRx * tiltY);
      drawStem(kp, '#fbbf24');
      ctx.save();
      drawTiltedCircle(kp.ex, kp.ey, holdRx, holdRy);
      ctx.strokeStyle = holding ? 'rgba(45, 212, 191, 0.85)' : 'rgba(56, 189, 248, 0.45)';
      ctx.lineWidth = holding ? 1.5 : 1;
      if (typeof ctx.setLineDash === 'function') ctx.setLineDash([3, 3]);
      ctx.stroke();
      if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);

      ctx.beginPath();
      ctx.moveTo(kp.ex, kp.ey - 5);
      ctx.lineTo(kp.ex + 5, kp.ey);
      ctx.lineTo(kp.ex, kp.ey + 5);
      ctx.lineTo(kp.ex - 5, kp.ey);
      ctx.closePath();
      ctx.fillStyle = '#fbbf24';
      ctx.fill();
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();
    }
    const activeCrisis = snapshot?.sectorCrisis?.active;
    if (activeCrisis && activeCrisis.pos) {
      const cp = project3D(activeCrisis.pos);
      const crRx = Math.max(4, (activeCrisis.radius || 350) * scale);
      const crRy = Math.max(2.5, crRx * tiltY);
      drawTiltedCircle(cp.ex, cp.ey, crRx, crRy);
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.75)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // Own Ship
    if (myShip && !myShip.destroyed) {
      const p = project3D(myShip.pos);
      const sAngle = myShip.angle || 0;
      const myColor = getAlliance(allianceOfShip(myShip, myTeam)).color;

      drawStem(p, myColor);

      // Camera FOV cone (60° forward)
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(p.ex, p.ey);
      ctx.arc(p.ex, p.ey, 24, sAngle - Math.PI / 6, sAngle + Math.PI / 6);
      ctx.closePath();
      ctx.fillStyle = 'rgba(56, 189, 248, 0.12)';
      ctx.fill();
      ctx.restore();

      // Own Ship Chevron pointing myShip.angle
      ctx.save();
      ctx.translate(p.ex, p.ey);
      ctx.rotate(sAngle);
      ctx.beginPath();
      ctx.moveTo(5, 0);
      ctx.lineTo(-4, -3.5);
      ctx.lineTo(-2, 0);
      ctx.lineTo(-4, 3.5);
      ctx.closePath();
      ctx.fillStyle = myColor;
      ctx.fill();
      ctx.restore();

      // Elevation text tag
      if (Math.abs(p.z) > 25 && typeof ctx.fillText === 'function') {
        ctx.save();
        ctx.fillStyle = myColor;
        ctx.font = '8px monospace';
        const zSign = p.z > 0 ? '+' : '';
        ctx.fillText(`${zSign}${Math.round(p.z)}m`, p.ex + 7, p.ey - 3);
        ctx.restore();
      }
    }

    // Other Ships (Allies & Visible Hostiles)
    const myAlliance = myShip ? (myShip.alliance || myShip.team || myShip.id) : 'alpha';
    const threeAlliance = isThreeAllianceView(snapshot?.matchMode, Object.values(ships));
    const designatedId = myShip?.designatedTargetId || null;
    const hasVisibleList = Array.isArray(myShip?.visibleHostileIds);
    const nowSec = typeof performance !== 'undefined' ? performance.now() * 0.001 : 0;

    for (const otherShip of Object.values(ships)) {
      if (!otherShip || !otherShip.pos || otherShip.destroyed) continue;
      if (myShip && otherShip.id === myShip.id) continue;

      const otherJumping = otherShip.hyperspace?.state === 'jumping';
      if (otherJumping) continue;

      const otherAlliance = otherShip.alliance || otherShip.team || otherShip.id;
      const isAlly = !isSpectator && Boolean(myShip) && otherAlliance === myAlliance;
      const canSee = isSpectator || isAlly || (
        myShip
          ? (myShip.targetAvailable !== false && (!hasVisibleList || myShip.visibleHostileIds.includes(otherShip.id)))
          : true
      );
      if (!canSee) continue;

      const ep = project3D(otherShip.pos);
      const shipColor = threeAlliance
        ? getAlliance(getShipAlliance(otherShip)).color
        : (isSpectator
          ? (otherAlliance === 'alpha' ? '#38bdf8' : '#f43f5e')
          : (isAlly ? '#38bdf8' : '#f43f5e'));

      drawStem(ep, shipColor);

      ctx.save();
      ctx.beginPath();
      ctx.arc(ep.ex, ep.ey, 3, 0, Math.PI * 2);
      ctx.fillStyle = shipColor;
      ctx.fill();

      // Ring around ship
      ctx.beginPath();
      ctx.arc(ep.ex, ep.ey, 5.5, 0, Math.PI * 2);
      ctx.strokeStyle = shipColor;
      ctx.lineWidth = 1;
      ctx.stroke();

      // Gunnery designated target rotating diamond + TGT tag
      if (!isAlly && designatedId && otherShip.id === designatedId) {
        ctx.save();
        ctx.translate(ep.ex, ep.ey);
        ctx.rotate((nowSec * 1.4) + Math.PI / 4);
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(-6, -6, 12, 12);
        ctx.restore();
        if (typeof ctx.fillText === 'function') {
          ctx.fillStyle = '#fbbf24';
          ctx.font = 'bold 7px monospace';
          ctx.fillText('TGT', ep.ex + 7, ep.ey + 7);
        }
      }

      // Relative delta Z readout
      const dz = (otherShip.pos?.z || 0) - (myShip?.pos?.z || 0);
      if (Math.abs(dz) > 20 && typeof ctx.fillText === 'function') {
        ctx.fillStyle = shipColor;
        ctx.font = '8px monospace';
        const dzSign = dz > 0 ? '+' : '';
        ctx.fillText(`ΔZ ${dzSign}${Math.round(dz)}m`, ep.ex + 7, ep.ey - 3);
      }
      ctx.restore();
    }

    ctx.restore();
  }
}
