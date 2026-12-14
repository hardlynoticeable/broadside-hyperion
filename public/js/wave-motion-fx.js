/**
 * BROADSIDE HYPERION — Wave Motion Gun FX (dreadnought fixed main gun)
 *
 * Pooled, capped, headless-safe visual effects for the dreadnought's bow cannon:
 *   - charge-up at the muzzle (core glow, inward-spiralling particles, contracting rings, flickering light),
 *   - the fire sequence (blinding flash, shockwave rings, a long blue-white beam with counter-rotating helical
 *     ribbons that detaches into a fading trail, sparks along the beam),
 *   - the impact burst.
 *
 * Everything advances on REAL dt (like ship explosions), so sight stays in sync during slow-motion kill cams.
 * Per-instance geometries and materials are disposed on removal; this module creates no textures, and the
 * shared cached textures elsewhere are never touched. Snapshots are read-only (Gotcha #50).
 *
 * Event/state contract (all fields read defensively):
 *   - `railgun_fired` / `railgun_hit` events with `mainGun: true`
 *   - projectiles `{ type: 'railgun', mainGun: true, pos, id?, shooterId? }`
 *   - ship `weapons.chargeProgress` (0..1) and `weapons.charging` on dreadnought ships
 */

import * as THREE from 'three';
import { bodyToWorld } from './turret-math.js';
import { DREADNOUGHT_MAIN_GUN, DREADNOUGHT_SCALE } from './yamato-spec.js';

export const WMG_MAX_BEAMS = 2;
export const WMG_MAX_CHARGE = 4;
export const WMG_MAX_IMPACTS = 4;
/** Seconds the beam stays anchored to the muzzle before detaching into a trail. */
export const WMG_BEAM_ANCHOR_SEC = 0.6;
/** Seconds the detached trail takes to fade out. */
export const WMG_BEAM_FADE_SEC = 1.5;
export const WMG_BEAM_MAX_LENGTH = 3300;
export const WMG_SLUG_SPEED = 900;
export const WMG_IMPACT_LIFE = 1.0;
export const WMG_FLASH_LIFE = 0.5;
export const WMG_FLASH_SPHERE_LIFE = 0.35;

const CHARGE_PARTICLES = 40;
const SPARK_COUNT = 72;
const HELIX_SEGMENTS = 320;
const CHARGE_RING_COUNT = 3;
const X_AXIS = new THREE.Vector3(1, 0, 0);

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const easeOut = (u) => 1 - Math.pow(1 - clamp01(u), 3);

/** Frees every geometry and material under `root` (deduped) and detaches it. Never touches textures. */
function disposeTree(scene, root) {
  if (!root) return;
  if (scene) scene.remove(root);
  const seen = new Set();
  root.traverse((obj) => {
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

/**
 * Fixed PointLight pool, created once and added to the scene with the instance. Adding or removing a light
 * changes the scene's light count, which makes three.js recompile every lit material (a visible stall), so
 * lights are never added or removed per effect: idle lights keep intensity 0 and stay visible.
 */
function makeLightPool(scene, count, color, distance, prefix) {
  const pool = [];
  for (let i = 0; i < count; i++) {
    const light = new THREE.PointLight(color, 0, distance, 2);
    light.name = `${prefix}_${i}`;
    light.visible = true;
    scene?.add(light);
    pool.push({ light, owner: null });
  }
  return pool;
}

/** Additive round point sprites with per-point size and alpha. */
function makePointsMaterial(color) {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(color) }, uScale: { value: 700 }, uI: { value: 1 } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: `
      attribute float aSize;
      attribute float aAlpha;
      varying float vA;
      uniform float uScale;
      void main() {
        vA = aAlpha;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = clamp(aSize * uScale / max(1.0, -mv.z), 0.0, 96.0);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      precision highp float;
      uniform vec3 uColor;
      uniform float uI;
      varying float vA;
      void main() {
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        float r = dot(p, p);
        if (r > 1.0) discard;
        float g = exp(-r * 3.0);
        gl_FragColor = vec4(mix(uColor, vec3(1.0), g * 0.6) * g * vA * uI, g * vA);
      }
    `,
  });
}

function makePointsObject(count, color) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(count), 1));
  geo.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(count), 1));
  const pts = new THREE.Points(geo, makePointsMaterial(color));
  pts.frustumCulled = false;
  pts.renderOrder = 997;
  return pts;
}

function makeRingMesh(color) {
  const inner = 0.55;
  const geo = new THREE.RingGeometry(inner, 1, 64);
  geo.rotateY(Math.PI / 2); // normal along +X
  const mat = new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(color) }, uO: { value: 0 }, uInner: { value: inner } },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    vertexShader: `
      varying float vR;
      void main() {
        vR = length(position.yz);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      precision highp float;
      uniform vec3 uColor;
      uniform float uO;
      uniform float uInner;
      varying float vR;
      void main() {
        float t = clamp((vR - uInner) / (1.0 - uInner), 0.0, 1.0);
        float body = pow(smoothstep(0.0, 1.0, t), 3.0);
        float lead = smoothstep(0.88, 0.97, t) * (1.0 - smoothstep(0.97, 1.0, t));
        float v = (body * 0.7 + lead * 1.6) * uO;
        gl_FragColor = vec4(mix(uColor, vec3(1.0), clamp(lead, 0.0, 1.0) * 0.6) * v, clamp(v, 0.0, 1.0));
      }
    `,
  });
  // Keep the MeshBasicMaterial-style `opacity` API used by the update code.
  Object.defineProperty(mat, 'opacity', {
    get() { return this.uniforms.uO.value; },
    set(v) { this.uniforms.uO.value = v; },
    configurable: true,
  });
  const m = new THREE.Mesh(geo, mat);
  m.frustumCulled = false;
  m.visible = false;
  return m;
}

/** Open unit cylinder along +X spanning x in [0, 1]. */
function makeUnitBeamGeometry(segments = 20) {
  const geo = new THREE.CylinderGeometry(1, 1, 1, segments, 1, true);
  geo.rotateZ(-Math.PI / 2);
  geo.translate(0.5, 0, 0);
  return geo;
}

function makeGlowMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uI: { value: 0 }, uTint: { value: new THREE.Color(0x3aa8ff) } },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    vertexShader: `
      varying vec3 vN;
      varying vec3 vV;
      varying float vT;
      void main() {
        vN = normalize(normalMatrix * normal);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vV = normalize(-mv.xyz);
        vT = position.x;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      precision highp float;
      uniform float uI;
      uniform vec3 uTint;
      varying vec3 vN;
      varying vec3 vV;
      varying float vT;
      void main() {
        float f = pow(abs(dot(normalize(vN), normalize(vV))), 1.4);
        float head = 1.0 - smoothstep(0.94, 1.0, vT);
        float v = f * head * uI;
        vec3 col = mix(uTint, vec3(1.0), clamp(f * 0.55, 0.0, 1.0)) * v;
        gl_FragColor = vec4(col, clamp(v, 0.0, 1.0));
      }
    `,
  });
}

function makeHelixGeometry(segments = HELIX_SEGMENTS) {
  const geo = new THREE.BufferGeometry();
  const n = (segments + 1) * 2;
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  const aT = new Float32Array(n);
  const aSide = new Float32Array(n);
  const idx = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    aT[i * 2] = t;
    aSide[i * 2] = -1;
    aT[i * 2 + 1] = t;
    aSide[i * 2 + 1] = 1;
    if (i < segments) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  geo.setAttribute('aT', new THREE.BufferAttribute(aT, 1));
  geo.setAttribute('aSide', new THREE.BufferAttribute(aSide, 1));
  geo.setIndex(idx);
  return geo;
}

function makeHelixMaterial(dir, phase) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uLen: { value: 1 },
      uRad: { value: 13 * DREADNOUGHT_SCALE },
      uTime: { value: 0 },
      uDir: { value: dir },
      uPhase: { value: phase },
      uPitch: { value: 160 },
      uWidth: { value: 7 },
      uFade: { value: 0 },
      uColor: { value: new THREE.Color(0x9fdcff) },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    vertexShader: `
      attribute float aT;
      attribute float aSide;
      uniform float uLen, uRad, uTime, uDir, uPhase, uPitch, uWidth, uFade;
      varying float vA;
      void main() {
        float x = aT * uLen;
        float a = uPhase + uDir * (x / uPitch * 6.2831853 + uTime * 8.0);
        vec3 p = vec3(x + aSide * uWidth, uRad * cos(a), uRad * sin(a));
        vA = uFade * (0.45 + 0.55 * (1.0 - aT * 0.6)) * smoothstep(0.0, 0.02, aT);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: `
      precision highp float;
      uniform vec3 uColor;
      varying float vA;
      void main() {
        gl_FragColor = vec4(uColor * vA * 2.4, clamp(vA * 1.3, 0.0, 1.0));
      }
    `,
  });
}

export class WaveMotionFx {
  /**
   * @param {object} host
   * @param {THREE.Scene} host.scene
   * @param {Map<string, THREE.Object3D>} host.shipMeshes - ship team -> mesh (with `railgunGroup`)
   * @param {() => THREE.Camera|null} host.getCamera
   * @param {() => THREE.Mesh} host.makeGlare - creates a camera-facing additive glare mesh (uI, uTint uniforms)
   * @param {(amount: number, pos: THREE.Vector3, shipId?: string) => void} [host.addTrauma]
   */
  constructor(host) {
    this.host = host;
    this.charges = new Map();
    this.beams = [];
    this.impacts = [];
    this.clock = 0;
    this._seenEvents = new WeakSet();
    this._lastHit = null;
    this._tmpV = new THREE.Vector3();
    this._tmpQ = new THREE.Quaternion();
    this._disposed = false;
    // Fixed light sets: one per charge slot and one per beam slot. Created once here, never added/removed later.
    this._chargeLights = makeLightPool(host.scene, WMG_MAX_CHARGE, 0x8fd0ff, 360, 'pool_wmg_light_charge');
    this._flashLights = makeLightPool(host.scene, WMG_MAX_BEAMS, 0xbfe4ff, 900, 'pool_wmg_light_flash');
  }

  get scene() { return this.host.scene; }

  getStats() {
    return { beams: this.beams.length, charges: this.charges.size, impacts: this.impacts.length };
  }

  /** Borrows a free light slot for `owner`, or null when every slot is in use. */
  _acquireLight(pool, owner) {
    const slot = pool.find((s) => s.owner === null);
    if (!slot) return null;
    slot.owner = owner;
    return slot;
  }

  /** Returns a borrowed light to its pool at intensity 0 (the light itself stays in the scene). */
  _releaseLight(slot) {
    if (!slot) return;
    slot.owner = null;
    slot.light.intensity = 0;
  }

  _removeBeam(beam) {
    this._releaseLight(beam.flashSlot);
    beam.flashSlot = null;
    disposeTree(this.scene, beam.root);
  }

  /** Removes and disposes every effect and resets every pooled light to intensity 0 (lights are kept). */
  clear() {
    for (const c of this.charges.values()) this._disposeCharge(c);
    this.charges.clear();
    for (const b of this.beams) this._removeBeam(b);
    this.beams = [];
    for (const i of this.impacts) disposeTree(this.scene, i.root);
    this.impacts = [];
    this._lastHit = null;
    for (const s of this._chargeLights) this._releaseLight(s);
    for (const s of this._flashLights) this._releaseLight(s);
  }

  /**
   * Final teardown: clear(), then remove the pooled lights from the scene. The renderer only calls clear();
   * call dispose() when the scene itself is torn down. Afterwards update() is a no-op.
   */
  dispose() {
    this.clear();
    for (const s of [...this._chargeLights, ...this._flashLights]) {
      s.light.parent?.remove(s.light);
    }
    this._disposed = true;
  }

  // ---------------------------------------------------------------------------------------------
  // Frame entry point
  // ---------------------------------------------------------------------------------------------

  /**
   * @param {object} snapshot
   * @param {number} dt - REAL frame time in seconds
   * @param {{ myTeam?: string, cameraMode?: string }} [opts]
   */
  update(snapshot, dt, opts = {}) {
    if (this._disposed) return;
    const d = Number.isFinite(dt) ? Math.max(0, Math.min(10, dt)) : 0;
    this.clock += d;
    if (!snapshot) return;
    this._handleEvents(snapshot.events, snapshot, opts);
    this._syncCharge(snapshot, d, opts);
    this._updateBeams(snapshot, d);
    this._updateImpacts(d);
  }

  /** True when the snapshot has anything that should create these effects (used for lazy creation). */
  static snapshotNeedsFx(snapshot) {
    if (!snapshot) return false;
    if (Array.isArray(snapshot.events)) {
      for (const ev of snapshot.events) if (ev && ev.mainGun === true) return true;
    }
    for (const ship of Object.values(snapshot.ships || {})) {
      if (WaveMotionFx.isMainGunShip(ship) && (ship.weapons?.chargeProgress ?? 0) > 0.02) return true;
    }
    return false;
  }

  static isMainGunShip(ship) {
    return Boolean(ship && (ship.hullClass === 'dreadnought' || ship.weapons?.mainGun?.waveMotion === true));
  }

  // ---------------------------------------------------------------------------------------------
  // Geometry helpers
  // ---------------------------------------------------------------------------------------------

  /** Returns { pos, quat, dir } of the ship's bow muzzle in three-frame world space, or null. */
  _getMuzzle(shipId) {
    const mesh = this.host.shipMeshes?.get(shipId);
    const rg = mesh?.railgunGroup;
    if (!mesh || !rg) return null;
    mesh.updateMatrixWorld?.(true);
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    rg.getWorldPosition(pos);
    rg.getWorldQuaternion(quat);
    const dir = X_AXIS.clone().applyQuaternion(quat);
    return { pos, quat, dir, visible: mesh.visible !== false };
  }

  _eventMuzzle(ev) {
    const a = ev.railgunAngle ?? 0;
    const p = ev.railgunPitch ?? 0;
    const dir = new THREE.Vector3(Math.cos(a) * Math.cos(p), -Math.sin(a) * Math.cos(p), Math.sin(p));
    const base = ev.pos || { x: 0, y: 0, z: 0 };
    const off = bodyToWorld(
      { x: DREADNOUGHT_MAIN_GUN.x, y: DREADNOUGHT_MAIN_GUN.y, z: DREADNOUGHT_MAIN_GUN.z },
      { angle: a, pitch: p }
    );
    const pos = new THREE.Vector3((base.x || 0) + off.x, -((base.y || 0) + off.y), (base.z || 0) + off.z);
    const quat = new THREE.Quaternion().setFromUnitVectors(X_AXIS, dir);
    return { pos, quat, dir, visible: true };
  }

  /** Distance from the active camera, or Infinity when no camera exists. */
  _camDist(pos) {
    const cam = this.host.getCamera?.();
    return cam?.position ? cam.position.distanceTo(pos) : Infinity;
  }

  /** Glare size cap and intensity scale so a camera close to the effect is never blinded. */
  _povLimits(pos, size) {
    const d = this._camDist(pos);
    if (!Number.isFinite(d)) return { size, k: 1 };
    return { size: Math.min(size, Math.max(6, d * 0.9)), k: Math.max(0.12, Math.min(1, (d - 6) / 36)) };
  }

  _faceCamera(mesh) {
    const cam = this.host.getCamera?.();
    if (cam?.quaternion) mesh.quaternion.copy(cam.quaternion);
  }

  // ---------------------------------------------------------------------------------------------
  // Charge-up
  // ---------------------------------------------------------------------------------------------

  _createCharge(team) {
    const group = new THREE.Group();
    group.name = `wmg_charge_${team}`;

    const points = makePointsObject(CHARGE_PARTICLES, 0x7cc8ff);
    group.add(points);

    const rings = [];
    for (let i = 0; i < CHARGE_RING_COUNT; i++) {
      const ring = makeRingMesh(0x7cc8ff);
      group.add(ring);
      rings.push(ring);
    }

    // Borrowed from the fixed pool; positioned in world space each frame (see _updateCharge).
    const lightSlot = this._acquireLight(this._chargeLights, team);
    const light = lightSlot ? lightSlot.light : null;

    const glare = this.host.makeGlare(0x9fd8ff);
    group.add(glare);

    const part = [];
    for (let i = 0; i < CHARGE_PARTICLES; i++) {
      part.push({
        phase: Math.random(),
        ang: Math.random() * Math.PI * 2,
        rad: (14 + Math.random() * 26) * DREADNOUGHT_SCALE,
        ahead: (25 + Math.random() * 15) * DREADNOUGHT_SCALE,
        spin: 3 + Math.random() * 4,
      });
    }

    this.scene.add(group);
    return { team, group, points, rings, light, lightSlot, glare, part, level: 0, progress: 0, t: 0, target: 0 };
  }

  _disposeCharge(c) {
    this._releaseLight(c.lightSlot);
    c.lightSlot = null;
    c.light = null;
    disposeTree(this.scene, c.group);
  }

  _syncCharge(snapshot, dt, opts) {
    const ships = snapshot.ships || {};
    for (const [team, ship] of Object.entries(ships)) {
      let target = 0;
      let progress = 0;
      if (WaveMotionFx.isMainGunShip(ship) && !ship.destroyed && (ship.hullHp === undefined || ship.hullHp > 0)) {
        progress = clamp01(Number(ship.weapons?.chargeProgress) || 0);
        const charging = ship.weapons?.charging;
        const weaponPermitted = ship.weaponsOnline !== false && (ship.weapons?.railgunHealth ?? 100) > 0;
        const poweredOrCharged = (ship.powerMap?.weapons_railgun ?? 1) > 0 || progress >= 1;
        if (weaponPermitted && poweredOrCharged && progress > 0.02 && (charging !== false || progress >= 1)) {
          target = progress;
        }
      }

      let c = this.charges.get(team);
      if (!c && target > 0) {
        while (this.charges.size >= WMG_MAX_CHARGE) {
          const oldest = this.charges.keys().next().value;
          this._disposeCharge(this.charges.get(oldest));
          this.charges.delete(oldest);
        }
        c = this._createCharge(team);
        this.charges.set(team, c);
      }
      if (!c) continue;

      c.target = target;
      if (target > 0) c.progress = target;
      const rate = target > 0 ? 5 : 6;
      c.level = target > 0
        ? Math.min(1, c.level + rate * dt)
        : Math.max(0, c.level - rate * dt);
      if (target === 0 && c.level <= 0.001) {
        this._disposeCharge(c);
        this.charges.delete(team);
        continue;
      }
      c.t += dt;
      // The own ship's charge glow is hidden in Helm/Gunnery POV so it never blocks the forward view;
      // external views and the enemy's charge are unaffected.
      const hideInPov = (opts?.cameraMode === 'helm_pov' || opts?.cameraMode === 'weapons_pov') && opts?.myTeam === team;
      this._updateCharge(c, dt, hideInPov);
    }

    // Ships that disappeared from the snapshot
    for (const [team, c] of [...this.charges.entries()]) {
      if (!ships[team]) {
        this._disposeCharge(c);
        this.charges.delete(team);
      }
    }
  }

  _updateCharge(c, dt, hidden = false) {
    const muzzle = this._getMuzzle(c.team);
    if (hidden || !muzzle || !muzzle.visible) {
      c.group.visible = false;
      if (c.light) c.light.intensity = 0;
      return;
    }
    c.group.visible = true;
    c.group.position.copy(muzzle.pos);
    c.group.quaternion.copy(muzzle.quat);
    c.group.updateMatrixWorld?.(true);

    const p = c.progress;
    const level = c.level;
    const ready = p >= 1;

    // Core glow: grows with progress, pulses faster near full, slow steady pulse when ready.
    const pulseHz = ready ? 2.5 : 3 + 9 * p;
    const pulse = ready ? 0.12 * Math.sin(c.t * pulseHz) : 0.18 * Math.sin(c.t * pulseHz * 1.3) * p;
    const baseSize = (ready ? 78 : 12 + 56 * p) * DREADNOUGHT_SCALE;
    const lim = this._povLimits(muzzle.pos, baseSize * (1 + pulse));
    const u = c.glare.material.uniforms;
    u.uI.value = level * (ready ? 2.3 + pulse : 0.45 + 1.4 * p + pulse) * lim.k;
    c.glare.scale.set(lim.size, lim.size, 1);
    c.glare.position.set(1.5 * DREADNOUGHT_SCALE, 0, 0);
    c.glare.visible = level > 0.01;
    // Camera-facing in world space: cancel the group's rotation.
    const cam = this.host.getCamera?.();
    if (cam?.quaternion) {
      c.glare.quaternion.copy(c.group.quaternion).invert().multiply(cam.quaternion);
    }

    // Inward-spiralling particles
    const posAttr = c.points.geometry.getAttribute('position');
    const sizeAttr = c.points.geometry.getAttribute('aSize');
    const alphaAttr = c.points.geometry.getAttribute('aAlpha');
    const rate = 0.6 + 1.0 * p;
    const activeN = Math.max(0, Math.round(CHARGE_PARTICLES * (0.2 + 0.8 * p)));
    for (let i = 0; i < CHARGE_PARTICLES; i++) {
      const pt = c.part[i];
      if (i >= activeN) {
        alphaAttr.array[i] = 0;
        sizeAttr.array[i] = 0;
        posAttr.array[i * 3] = 1;
        posAttr.array[i * 3 + 1] = 0;
        posAttr.array[i * 3 + 2] = 0;
        continue;
      }
      const s = (c.t * rate + pt.phase) % 1;
      const e = s * s;
      const radial = pt.rad * Math.pow(1 - e, 1.2);
      const ang = pt.ang + s * pt.spin + c.t * 2;
      posAttr.array[i * 3] = 1 + pt.ahead * (1 - e);
      posAttr.array[i * 3 + 1] = radial * Math.cos(ang);
      posAttr.array[i * 3 + 2] = radial * Math.sin(ang);
      sizeAttr.array[i] = (1.2 + 1.6 * s) * (0.6 + 0.8 * p);
      alphaAttr.array[i] = Math.min(1, s * 6) * (0.4 + 0.6 * s) * level;
    }
    posAttr.needsUpdate = true;
    sizeAttr.needsUpdate = true;
    alphaAttr.needsUpdate = true;

    // Contracting rings in front of the bow
    for (let i = 0; i < c.rings.length; i++) {
      const ring = c.rings[i];
      const ph = (c.t * (0.6 + 0.9 * p) + i / c.rings.length) % 1;
      const r = (2 + 26 * (1 - ph)) * DREADNOUGHT_SCALE;
      ring.visible = level > 0.01;
      ring.position.set((2 + 22 * (1 - ph)) * DREADNOUGHT_SCALE, 0, 0);
      ring.scale.set(r, r, r);
      ring.material.opacity = level * (0.15 + 0.55 * p) * Math.sin(Math.PI * ph);
    }

    // Flickering muzzle light (the pooled light sits 4*S m ahead of the muzzle, along the nose)
    if (c.light) {
      const flicker = 0.8 + 0.2 * Math.sin(c.t * 37) + 0.1 * Math.sin(c.t * 91 + 1.7);
      c.light.position.copy(muzzle.pos).addScaledVector(muzzle.dir, 4 * DREADNOUGHT_SCALE);
      c.light.intensity = level * (3000 + 7000 * p) * flicker * (ready ? 1.0 + 0.1 * Math.sin(c.t * 2.5) : 1) * lim.k;
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Events
  // ---------------------------------------------------------------------------------------------

  _handleEvents(events, snapshot, opts) {
    if (!Array.isArray(events) || events.length === 0) return;
    for (const ev of events) {
      if (!ev || ev.mainGun !== true) continue;
      if (this._seenEvents.has(ev)) continue;
      this._seenEvents.add(ev);
      if (ev.type === 'railgun_fired') this._spawnBeam(ev, opts);
      else if (ev.type === 'railgun_hit') this._spawnImpact(ev);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Beam
  // ---------------------------------------------------------------------------------------------

  _spawnBeam(ev, opts) {
    const shipId = ev.shipId;
    // A second event for the same ship within a fraction of a second is the same shot.
    if (this.beams.some((b) => b.shipId === shipId && b.age < 0.3)) return null;

    const muzzle = this._getMuzzle(shipId) || this._eventMuzzle(ev);
    while (this.beams.length >= WMG_MAX_BEAMS) {
      this._removeBeam(this.beams.shift());
    }

    const root = new THREE.Group();
    root.name = `wmg_beam_${shipId}`;

    const beamGroup = new THREE.Group();
    root.add(beamGroup);

    const unit = makeUnitBeamGeometry();
    const core = new THREE.Mesh(unit, new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    }));
    core.frustumCulled = false;
    const glow = new THREE.Mesh(unit, makeGlowMaterial());
    glow.frustumCulled = false;
    glow.renderOrder = 996;
    const halo = new THREE.Mesh(unit, makeGlowMaterial());
    halo.material.uniforms.uTint.value.setHex(0x2a7cff);
    halo.frustumCulled = false;
    halo.renderOrder = 995;
    beamGroup.add(halo);
    beamGroup.add(core);
    beamGroup.add(glow);
    const headFlare = this.host.makeGlare(0xcfe8ff);
    root.add(headFlare);

    const helixGeo = makeHelixGeometry();
    const helixA = new THREE.Mesh(helixGeo, makeHelixMaterial(1, 0));
    const helixB = new THREE.Mesh(helixGeo, makeHelixMaterial(-1, Math.PI));
    helixA.frustumCulled = false;
    helixB.frustumCulled = false;
    helixA.renderOrder = 997;
    helixB.renderOrder = 997;
    beamGroup.add(helixA);
    beamGroup.add(helixB);

    // Shockwave rings (world-anchored at the spawn muzzle, perpendicular to the nose)
    const ringGroup = new THREE.Group();
    ringGroup.position.copy(muzzle.pos);
    ringGroup.quaternion.copy(muzzle.quat);
    const ring1 = makeRingMesh(0xbfe6ff);
    const ring2 = makeRingMesh(0x5fb4ff);
    ring1.visible = true;
    ring2.visible = true;
    ringGroup.add(ring1);
    ringGroup.add(ring2);
    root.add(ringGroup);

    // Sparks
    const sparks = makePointsObject(SPARK_COUNT, 0xbfe6ff);
    sparks.material.uniforms.uI.value = 2.5;
    root.add(sparks);
    const sparkDefs = [];
    for (let i = 0; i < SPARK_COUNT; i++) {
      const a = Math.random() * Math.PI * 2;
      sparkDefs.push({
        t: Math.random(),
        ca: Math.cos(a),
        sa: Math.sin(a),
        off: Math.random() * 6,
        vr: 15 + Math.random() * 45,
        va: (Math.random() - 0.5) * 60,
        life: 0.8 + Math.random() * 0.7,
      });
    }

    // Blinding muzzle flash
    const flashGlare = this.host.makeGlare(0xcfe8ff);
    flashGlare.position.copy(muzzle.pos);
    root.add(flashGlare);
    // Borrowed from the fixed flash pool (world space; intensity driven in _updateBeam, 0 when released).
    const flashSlot = this._acquireLight(this._flashLights, shipId);
    const flashLight = flashSlot ? flashSlot.light : null;
    if (flashLight) flashLight.position.copy(muzzle.pos);
    const flashSphere = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }));
    flashSphere.position.copy(muzzle.pos);
    flashSphere.frustumCulled = false;
    root.add(flashSphere);

    this.scene.add(root);

    const beam = {
      shipId,
      root,
      beamGroup,
      core,
      glow,
      halo,
      headFlare,
      helixA,
      helixB,
      ring1,
      ring2,
      sparks,
      sparkDefs,
      flashGlare,
      flashLight,
      flashSlot,
      flashSphere,
      age: 0,
      origin: muzzle.pos.clone(),
      noseDir: muzzle.dir.clone(),
      dir: muzzle.dir.clone(),
      end: muzzle.pos.clone().addScaledVector(muzzle.dir, 2),
      length: 2,
      frozen: false,
      projId: null,
      slugSeen: false,
      slugLost: false,
      lastSlug: null,
      impactChecked: false,
      spawnPos: muzzle.pos.clone(),
    };
    this.beams.push(beam);

    // Camera trauma: stronger for the shooter's crew, falling off with distance.
    const own = opts && opts.myTeam && opts.myTeam === shipId;
    this.host.addTrauma?.(own ? 0.55 : 0.3, muzzle.pos, shipId);
    return beam;
  }

  _findSlug(beam, projectiles) {
    if (!Array.isArray(projectiles)) return null;
    const cands = [];
    for (const p of projectiles) {
      if (!p || p.type !== 'railgun' || p.mainGun !== true) continue;
      if (p.shooterId !== undefined && beam.shipId !== undefined && p.shooterId !== beam.shipId) continue;
      cands.push(p);
    }
    if (beam.projId !== null) {
      return cands.find((p) => p.id === beam.projId) || null;
    }
    if (cands.length === 0) return null;
    const claimed = new Set(this.beams.filter((b) => b !== beam && b.projId !== null).map((b) => b.projId));
    let best = null;
    let bestD = Infinity;
    const ex = beam.lastSlug || beam.origin;
    for (const p of cands) {
      if (p.id !== undefined && claimed.has(p.id)) continue;
      const px = p.pos?.x ?? 0;
      const py = -(p.pos?.y ?? 0);
      const pz = p.pos?.z ?? 0;
      const d = Math.hypot(px - ex.x, py - ex.y, pz - ex.z);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
    if (best && best.id !== undefined) beam.projId = best.id;
    return best;
  }

  _updateBeams(snapshot, dt) {
    const alive = [];
    for (const beam of this.beams) {
      beam.age += dt;
      const total = WMG_BEAM_ANCHOR_SEC + WMG_BEAM_FADE_SEC;
      if (beam.age >= total) {
        this._removeBeam(beam);
        continue;
      }
      alive.push(beam);
      this._updateBeam(beam, snapshot, dt);
    }
    this.beams = alive;
  }

  _updateBeam(beam, snapshot, dt) {
    const anchored = beam.age < WMG_BEAM_ANCHOR_SEC;

    if (anchored) {
      const muzzle = this._getMuzzle(beam.shipId);
      if (muzzle) {
        beam.origin.copy(muzzle.pos);
        beam.noseDir.copy(muzzle.dir);
      }

      const slug = this._findSlug(beam, snapshot?.projectiles);
      if (slug) {
        const sp = slug.pos || {};
        const slugPos = new THREE.Vector3(sp.x ?? 0, -(sp.y ?? 0), sp.z ?? 0);
        beam.end.copy(slugPos);
        beam.lastSlug = slugPos;
        beam.slugSeen = true;
      } else if (beam.slugSeen) {
        beam.slugLost = true;
        if (beam.lastSlug) beam.end.copy(beam.lastSlug);
      } else {
        beam.end.copy(beam.origin).addScaledVector(beam.noseDir, Math.min(WMG_BEAM_MAX_LENGTH, WMG_SLUG_SPEED * beam.age));
      }

      const diff = this._tmpV.copy(beam.end).sub(beam.origin);
      let len = diff.length();
      if (len > 1e-3) beam.dir.copy(diff).multiplyScalar(1 / len);
      else beam.dir.copy(beam.noseDir);
      if (len > WMG_BEAM_MAX_LENGTH) {
        len = WMG_BEAM_MAX_LENGTH;
        beam.end.copy(beam.origin).addScaledVector(beam.dir, len);
      }
      beam.length = Math.max(2, len);

      if (beam.slugLost && !beam.impactChecked) {
        beam.impactChecked = true;
        this._impactFromLostSlug(beam, snapshot);
      }
    } else if (!beam.frozen) {
      beam.frozen = true; // detached: stays in world space
    }

    const u = anchored ? 0 : clamp01((beam.age - WMG_BEAM_ANCHOR_SEC) / WMG_BEAM_FADE_SEC);
    const rise = clamp01(beam.age / 0.05);
    const flicker = anchored ? 0.9 + 0.1 * Math.sin(beam.age * 90) : 1;
    const env = rise * Math.pow(1 - u, 1.6) * flicker;
    const coreEnv = rise * Math.pow(1 - u, 2.5);

    beam.beamGroup.position.copy(beam.origin);
    beam.beamGroup.quaternion.setFromUnitVectors(X_AXIS, beam.dir);

    const widen = 1 + 0.5 * u;
    const grow = clamp01(beam.age / 0.1);
    const glowR = 17 * DREADNOUGHT_SCALE * (0.3 + 0.7 * grow) * widen;
    const haloR = 38 * DREADNOUGHT_SCALE * (0.3 + 0.7 * grow) * widen;
    const coreR = 4 * DREADNOUGHT_SCALE * (0.4 + 0.6 * grow) * (1 - 0.4 * u);
    beam.core.scale.set(beam.length, coreR, coreR);
    beam.core.material.opacity = Math.min(1, coreEnv);
    beam.glow.scale.set(beam.length, glowR, glowR);
    beam.glow.material.uniforms.uI.value = env * 1.7;
    beam.halo.scale.set(beam.length, haloR, haloR);
    beam.halo.material.uniforms.uI.value = env * 0.45;

    // Bright flare at the beam head
    const headLim = this._povLimits(beam.end, 320 * DREADNOUGHT_SCALE * (0.5 + 0.5 * grow));
    beam.headFlare.visible = env > 0.01;
    beam.headFlare.position.copy(beam.end);
    beam.headFlare.scale.set(headLim.size, headLim.size, 1);
    beam.headFlare.material.uniforms.uI.value = 2.0 * env * headLim.k;
    this._faceCamera(beam.headFlare);

    for (const h of [beam.helixA, beam.helixB]) {
      const hu = h.material.uniforms;
      hu.uLen.value = beam.length;
      hu.uRad.value = 13 * DREADNOUGHT_SCALE * (0.5 + 0.5 * grow) * (1 + 0.4 * u);
      hu.uTime.value = beam.age;
      hu.uFade.value = env;
    }

    // Shockwave rings
    const r1u = clamp01(beam.age / 0.7);
    const r2u = clamp01(beam.age / 1.4);
    const r1 = Math.max(0.01, 300 * DREADNOUGHT_SCALE * easeOut(r1u));
    const r2 = Math.max(0.01, 450 * DREADNOUGHT_SCALE * easeOut(r2u));
    beam.ring1.scale.set(r1, r1, r1);
    beam.ring2.scale.set(r2, r2, r2);
    beam.ring1.material.opacity = 0.8 * Math.pow(1 - r1u, 1.5);
    beam.ring2.material.opacity = 0.55 * Math.pow(1 - r2u, 1.5);
    beam.ring1.visible = r1u < 1;
    beam.ring2.visible = r2u < 1;

    // Sparks along the beam
    this._updateSparks(beam);

    // Flash: glare + short strong light
    const fu = clamp01(beam.age / WMG_FLASH_LIFE);
    const fenv = clamp01(beam.age / 0.03) * Math.pow(1 - fu, 2);
    const lim = this._povLimits(beam.spawnPos, 400 * DREADNOUGHT_SCALE * (0.7 + 0.5 * fu));
    beam.flashGlare.visible = fu < 1;
    beam.flashGlare.material.uniforms.uI.value = 3.4 * fenv * lim.k;

    // Blinding white sphere at the muzzle
    const su = clamp01(beam.age / WMG_FLASH_SPHERE_LIFE);
    const slim = this._povLimits(beam.spawnPos, 70 * DREADNOUGHT_SCALE);
    const sr = Math.max(0.5, Math.min(slim.size * 0.5, (25 + 45 * easeOut(su)) * DREADNOUGHT_SCALE));
    beam.flashSphere.visible = su < 1;
    beam.flashSphere.scale.set(sr, sr, sr);
    beam.flashSphere.material.opacity = 0.95 * clamp01(beam.age / 0.02) * Math.pow(1 - su, 1.5) * slim.k;
    beam.flashGlare.scale.set(lim.size, lim.size, 1);
    this._faceCamera(beam.flashGlare);
    if (beam.flashLight) beam.flashLight.intensity = 60000 * fenv * lim.k;
  }

  _updateSparks(beam) {
    const posAttr = beam.sparks.geometry.getAttribute('position');
    const sizeAttr = beam.sparks.geometry.getAttribute('aSize');
    const alphaAttr = beam.sparks.geometry.getAttribute('aAlpha');
    // Perpendicular basis around the beam axis
    const d = beam.dir;
    const ref = Math.abs(d.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
    const pu = new THREE.Vector3().crossVectors(d, ref).normalize();
    const pv = new THREE.Vector3().crossVectors(d, pu).normalize();
    const span = Math.min(beam.length, 900);
    for (let i = 0; i < SPARK_COUNT; i++) {
      const s = beam.sparkDefs[i];
      const life = s.life;
      const a = beam.age / life;
      if (a >= 1) {
        alphaAttr.array[i] = 0;
        sizeAttr.array[i] = 0;
        continue;
      }
      const radial = s.off + s.vr * beam.age;
      const along = s.t * span + s.va * beam.age;
      posAttr.array[i * 3] = beam.origin.x + d.x * along + (pu.x * s.ca + pv.x * s.sa) * radial;
      posAttr.array[i * 3 + 1] = beam.origin.y + d.y * along + (pu.y * s.ca + pv.y * s.sa) * radial;
      posAttr.array[i * 3 + 2] = beam.origin.z + d.z * along + (pu.z * s.ca + pv.z * s.sa) * radial;
      alphaAttr.array[i] = Math.pow(1 - a, 1.5);
      sizeAttr.array[i] = 14;
    }
    posAttr.needsUpdate = true;
    sizeAttr.needsUpdate = true;
    alphaAttr.needsUpdate = true;
  }

  // ---------------------------------------------------------------------------------------------
  // Impact
  // ---------------------------------------------------------------------------------------------

  _impactFromLostSlug(beam, snapshot) {
    const p = beam.lastSlug;
    if (!p) return;
    if (this._lastHit && this.clock - this._lastHit.t < 0.6 && this._lastHit.pos.distanceTo(p) < 400) return;
    for (const [team, ship] of Object.entries(snapshot?.ships || {})) {
      if (!ship || team === beam.shipId || !ship.pos) continue;
      const d = Math.hypot((ship.pos.x || 0) - p.x, -(ship.pos.y || 0) - p.y, (ship.pos.z || 0) - p.z);
      if (d < 160) {
        this._spawnImpactAt(p.clone());
        return;
      }
    }
  }

  _spawnImpact(ev) {
    const pos = ev.pos;
    if (!pos) return null;
    const v = new THREE.Vector3(pos.x || 0, -(pos.y || 0), pos.z || 0);
    this._lastHit = { t: this.clock, pos: v.clone() };
    return this._spawnImpactAt(v);
  }

  _spawnImpactAt(v) {
    while (this.impacts.length >= WMG_MAX_IMPACTS) {
      disposeTree(this.scene, this.impacts.shift().root);
    }
    // Impacts use no PointLight (glare, shell and ring only), so the light set never changes for them.
    const root = new THREE.Group();
    root.name = 'wmg_impact';
    root.position.copy(v);

    const glare = this.host.makeGlare(0xcfe8ff);
    root.add(glare);

    const sphereGeo = new THREE.SphereGeometry(1, 16, 12);
    const mkSphere = (color) => new THREE.Mesh(sphereGeo, new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }));
    const shell = mkSphere(0x8fd0ff);
    const hot = mkSphere(0xffffff);
    root.add(shell);
    root.add(hot);

    const ring = makeRingMesh(0xbfe6ff);
    ring.visible = true;
    root.add(ring);

    this.scene.add(root);
    const imp = { root, glare, shell, hot, ring, age: 0, pos: v.clone() };
    this.impacts.push(imp);
    this._updateImpact(imp, 0);
    return imp;
  }

  _updateImpacts(dt) {
    const alive = [];
    for (const imp of this.impacts) {
      imp.age += dt;
      if (imp.age >= WMG_IMPACT_LIFE) {
        disposeTree(this.scene, imp.root);
        continue;
      }
      this._updateImpact(imp, dt);
      alive.push(imp);
    }
    this.impacts = alive;
  }

  _updateImpact(imp, dt) {
    const u = clamp01(imp.age / WMG_IMPACT_LIFE);
    const lim = this._povLimits(imp.pos, 520 * (0.5 + 0.5 * easeOut(u)));
    imp.glare.visible = true;
    imp.glare.material.uniforms.uI.value = 2.6 * Math.pow(1 - u, 2) * lim.k;
    imp.glare.scale.set(lim.size, lim.size, 1);
    this._faceCamera(imp.glare);
    imp.glare.quaternion.premultiply(this._tmpQ.copy(imp.root.quaternion).invert());

    const rs = 8 + 82 * easeOut(clamp01(u / 0.7));
    imp.shell.scale.set(rs, rs, rs);
    imp.shell.material.opacity = 0.7 * Math.pow(1 - u, 1.5);
    const hu = clamp01(u / 0.3);
    const hs = 4 + 31 * easeOut(hu);
    imp.hot.scale.set(hs, hs, hs);
    imp.hot.material.opacity = 0.95 * (1 - hu);

    const rr = 10 + 250 * easeOut(u);
    imp.ring.scale.set(rr, rr, rr);
    imp.ring.material.opacity = 0.8 * Math.pow(1 - u, 1.5);
    this._faceCamera(imp.ring);
    // The ring geometry's normal is +X, so rotate camera-facing so +X looks at the camera.
    imp.ring.rotateY(-Math.PI / 2);
  }
}
