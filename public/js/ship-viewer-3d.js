/**
 * BROADSIDE HYPERION — Interactive 360-Degree Three.js Ship Viewer
 *
 * Studio inspection viewer for Drydock ship classes (Corvette, Frigate, Dreadnought, Battlestar)
 * and team liveries (Alpha, Omega). Headless-safe in Node/Vitest (no throws when
 * canvas or WebGLRenderingContext is missing) and strictly emoji-free.
 *
 * Coordinate System (matches SpaceRenderer & buildShipMesh3D):
 *   - Camera at (0, -dist, 0) looking at (0, 0, 0) with camera.up = (0, 0, 1) (Z-up)
 *   - Screen right = +X, Screen up = +Z, Facing camera = -Y
 *   - Ship local axes: +X bow, -X stern, -Y starboard, +Y port, +Z dorsal, -Z ventral
 */

import * as THREE from 'three';
import { buildShipMesh3D, animateDriveExhaust3D } from './renderer.js';
import { SHIP_SPECS } from './ship-specs.js';
import { CANONICAL_HULL_IDS, canonicalHullKey } from '../../shared/hulls/hull-registry.js';

const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);
const SCRATCH_Q_YAW = new THREE.Quaternion();
const SCRATCH_Q_PITCH = new THREE.Quaternion();
const SCRATCH_Q_SPIN = new THREE.Quaternion();

const VALID_HULLS = new Set(CANONICAL_HULL_IDS);
const VALID_TEAMS = new Set(['alpha', 'omega']);
const DEFAULT_FOV_DEG = 42;
const VIEWPORT_FILL_RATIO = 0.72;
const MIN_ZOOM = 0.55;
const MAX_ZOOM = 2.6;
const MAX_CACHED_MODELS = 6;
const AUTO_ROTATE_RAD_PER_SEC = 0.35;

/**
 * Creates a unit quaternion representing an axis-angle rotation.
 *
 * @param {THREE.Vector3} axis
 * @param {number} angleRad
 * @returns {THREE.Quaternion}
 */
function quatFromAxisAngle(axis, angleRad) {
  return new THREE.Quaternion().setFromAxisAngle(axis, angleRad).normalize();
}

/**
 * Creates the 3/4 Star Trek TNG hero angle quaternion:
 * yaw -0.68 rad around Z, then pitch +0.36 rad around world X so bow (+X),
 * starboard (-Y), and dorsal (+Z) all face the studio camera cleanly.
 *
 * @returns {THREE.Quaternion}
 */
function buildIsoPreset() {
  const qYaw = quatFromAxisAngle(AXIS_Z, -0.68);
  const qPitch = quatFromAxisAngle(AXIS_X, 0.36);
  return qPitch.multiply(qYaw).normalize();
}

/**
 * Authoritative orientation presets for the Z-up studio camera at (0, -dist, 0).
 */
export const TRACKBALL_PRESETS = Object.freeze({
  iso: buildIsoPreset(),
  bow: quatFromAxisAngle(AXIS_Z, -Math.PI / 2),
  port: quatFromAxisAngle(AXIS_Z, Math.PI),
  starboard: new THREE.Quaternion(0, 0, 0, 1),
  dorsal: quatFromAxisAngle(AXIS_X, Math.PI / 2),
  ventral: quatFromAxisAngle(AXIS_X, -Math.PI / 2),
  stern: quatFromAxisAngle(AXIS_Z, Math.PI / 2),
});

/**
 * Applies unconstrained 360-degree trackball orbit deltas to a quaternion in-place
 * via pre-multiplied incremental world-axis rotations (zero Euler gimbal lock).
 *
 * @param {THREE.Quaternion|null|undefined} quat
 * @param {number} dxPx
 * @param {number} dyPx
 * @param {number} [sensitivity=0.0085]
 * @returns {THREE.Quaternion}
 */
export function applyTrackballDelta(quat, dxPx, dyPx, sensitivity = 0.0085) {
  const out = quat || new THREE.Quaternion();
  const sens = Number.isFinite(sensitivity) ? sensitivity : 0.0085;
  const dx = Number.isFinite(dxPx) ? dxPx : 0;
  const dy = Number.isFinite(dyPx) ? dyPx : 0;

  if (dx !== 0) {
    SCRATCH_Q_YAW.setFromAxisAngle(AXIS_Z, dx * sens);
    out.premultiply(SCRATCH_Q_YAW);
  }
  if (dy !== 0) {
    SCRATCH_Q_PITCH.setFromAxisAngle(AXIS_X, dy * sens);
    out.premultiply(SCRATCH_Q_PITCH);
  }
  return out.normalize();
}

/**
 * Clamps the interactive zoom factor within [min, max].
 *
 * @param {number} zoom
 * @param {number} [min=0.55]
 * @param {number} [max=2.6]
 * @returns {number}
 */
export function clampZoomFactor(zoom, min = MIN_ZOOM, max = MAX_ZOOM) {
  const lo = Number.isFinite(min) ? min : MIN_ZOOM;
  const hi = Number.isFinite(max) && max >= lo ? max : MAX_ZOOM;
  const z = Number.isFinite(zoom) ? zoom : 1.0;
  return Math.max(lo, Math.min(hi, z));
}

/**
 * Computes studio camera distance along -Y so the full bounding sphere of the
 * selected hull fills ~68-75% of the viewport regardless of rotation angle.
 *
 * @param {string} [hullClass='nebulon_b']
 * @param {number} [zoom=1.0]
 * @param {number} [fovDeg=42]
 * @returns {number}
 */
export function computeCameraDistance(hullClass = 'nebulon_b', zoom = 1.0, fovDeg = DEFAULT_FOV_DEG) {
  const spec = SHIP_SPECS[canonicalHullKey(hullClass)] || SHIP_SPECS.nebulon_b;
  const { length, width, height } = spec.dimensions;
  const boundingRadius = 0.5 * Math.hypot(length, width, height);
  const safeFov = Number.isFinite(fovDeg) && fovDeg > 1 && fovDeg < 179 ? fovDeg : DEFAULT_FOV_DEG;
  const halfFovRad = (safeFov * 0.5) * (Math.PI / 180);
  const baseDistance = boundingRadius / (Math.tan(halfFovRad) * VIEWPORT_FILL_RATIO);
  return baseDistance / clampZoomFactor(zoom);
}

/**
 * Normalizes hullClass to one of 'rocinante' | 'nebulon_b' | 'yamato' | 'galactica'.
 *
 * @param {string} hullClass
 * @returns {'rocinante'|'nebulon_b'|'yamato'|'galactica'|'nx01'}
 */
function normalizeHullClass(hullClass) {
  const key = canonicalHullKey(hullClass);
  return VALID_HULLS.has(key) ? key : 'nebulon_b';
}

/**
 * Normalizes team to 'alpha' | 'omega'.
 *
 * @param {string} team
 * @returns {'alpha'|'omega'}
 */
function normalizeTeam(team) {
  return VALID_TEAMS.has(team) ? team : 'alpha';
}

/**
 * Checks whether the user prefers reduced motion.
 *
 * @returns {boolean}
 */
function prefersReducedMotion() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Interactive 360-degree Three.js studio ship inspector for Drydock.
 */
export class ShipViewer3D {
  /**
   * @param {object} [options]
   * @param {HTMLCanvasElement|null} [options.canvas=null]
   * @param {((state: object) => void)|null} [options.onStateChange=null]
   */
  constructor({ canvas = null, onStateChange = null } = {}) {
    this.canvas = canvas || null;
    this.onStateChange = typeof onStateChange === 'function' ? onStateChange : null;

    this.hullClass = 'nebulon_b';
    this.team = 'alpha';
    this.zoom = 1.0;
    this.autoRotate = true;
    this.showShields = true;
    this.showDrives = true;

    this.orientation = TRACKBALL_PRESETS.iso.clone();
    this._slerpTarget = null;
    this._presetKey = 'iso';

    this._active = false;
    this._destroyed = false;
    this._webglAvailable = false;
    this._contextLost = false;
    this._sceneInitialized = false;
    this._rendererInitialized = false;
    this._inputBound = false;

    this._rafId = null;
    this._lastTimeMs = 0;
    this._animTime = 0;
    this._isDragging = false;
    this._activePointers = new Map();
    this._lastPinchDist = null;
    this._listeners = [];

    this._scene = null;
    this._camera = null;
    this._shipPivot = null;
    this._gridGroup = null;
    this._webglRenderer = null;
    this._activeMesh = null;
    this._modelCache = new Map();
    this._ownDisposables = { geometries: [], materials: [] };

    this._boundTick = (nowMs) => this._tick(nowMs);
  }

  /**
   * Lazily constructs the Three.js scene, Z-up camera, studio lights, pivot,
   * and LCARS tactical orbital ring. Safe in headless Node environments.
   *
   * @private
   */
  _ensureScene() {
    if (this._sceneInitialized || this._destroyed) return;

    this._scene = new THREE.Scene();
    this._scene.background = new THREE.Color(0x02040a);

    this._camera = new THREE.PerspectiveCamera(DEFAULT_FOV_DEG, 16 / 9, 1, 8000);
    this._camera.up.set(0, 0, 1);

    const ambient = new THREE.AmbientLight(0x1e293b, 1.45);
    this._scene.add(ambient);

    const keyLight = new THREE.DirectionalLight(0xffffff, 2.4);
    keyLight.position.set(1500, -2000, 3000);
    this._scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 1.4);
    rimLight.position.set(-2000, 1500, -1000);
    this._scene.add(rimLight);

    const hemiFill = new THREE.HemisphereLight(0x93c5fd, 0x334155, 0.75);
    this._scene.add(hemiFill);

    this._shipPivot = new THREE.Group();
    this._shipPivot.name = 'shipViewerPivot';
    this._shipPivot.quaternion.copy(this.orientation);
    this._scene.add(this._shipPivot);

    this._gridGroup = this._buildTacticalRingGroup();
    this._shipPivot.add(this._gridGroup);

    this._sceneInitialized = true;
    this._updateGridScale();
    this._updateCameraDistance();
  }

  /**
   * Builds the subtle LCARS tactical orbital ring and cardinal crosshair ticks
   * with unit radius (scaled per hull class). All created geometries/materials
   * are registered in `_ownDisposables` for safe cleanup in `destroy()`.
   *
   * @private
   * @returns {THREE.Group}
   */
  _buildTacticalRingGroup() {
    const group = new THREE.Group();
    group.name = 'tacticalOrbitalRing';

    const buildCirclePoints = (radius, segments = 96) => {
      const pts = [];
      for (let i = 0; i < segments; i++) {
        const theta = (i / segments) * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.cos(theta) * radius, Math.sin(theta) * radius, 0));
      }
      return pts;
    };

    const outerGeo = new THREE.BufferGeometry().setFromPoints(buildCirclePoints(1.0, 96));
    const outerMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
    });
    const outerRing = new THREE.LineLoop(outerGeo, outerMat);
    outerRing.name = 'tacticalRingOuter';
    group.add(outerRing);

    const innerGeo = new THREE.BufferGeometry().setFromPoints(buildCirclePoints(0.72, 72));
    const innerMat = new THREE.LineBasicMaterial({
      color: 0xf59e0b,
      transparent: true,
      opacity: 0.2,
      depthWrite: false,
    });
    const innerRing = new THREE.LineLoop(innerGeo, innerMat);
    innerRing.name = 'tacticalRingInner';
    group.add(innerRing);

    const tickPositions = [];
    for (let i = 0; i < 8; i++) {
      const angle = (i * Math.PI) / 4;
      const isCardinal = i % 2 === 0;
      const r0 = isCardinal ? 0.88 : 0.94;
      const r1 = isCardinal ? 1.08 : 1.03;
      tickPositions.push(
        Math.cos(angle) * r0, Math.sin(angle) * r0, 0,
        Math.cos(angle) * r1, Math.sin(angle) * r1, 0
      );
    }
    const tickGeo = new THREE.BufferGeometry();
    tickGeo.setAttribute('position', new THREE.Float32BufferAttribute(tickPositions, 3));
    const tickMat = new THREE.LineBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
    });
    const ticks = new THREE.LineSegments(tickGeo, tickMat);
    ticks.name = 'tacticalCrosshairTicks';
    group.add(ticks);

    this._ownDisposables.geometries.push(outerGeo, innerGeo, tickGeo);
    this._ownDisposables.materials.push(outerMat, innerMat, tickMat);

    return group;
  }

  /**
   * Lazily initializes Three.js WebGLRenderer when running in a browser with WebGL.
   *
   * @private
   */
  _ensureWebGL() {
    if (this._rendererInitialized || this._destroyed) return;
    this._rendererInitialized = true;

    const canvas = this.canvas;
    const isCanvasElement = typeof HTMLCanvasElement !== 'undefined' && canvas instanceof HTMLCanvasElement;
    const hasWebGL = typeof WebGLRenderingContext !== 'undefined';

    if (!isCanvasElement || !hasWebGL) {
      this._webglAvailable = false;
      return;
    }

    try {
      this._webglRenderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance',
      });
      this._webglRenderer.toneMapping = THREE.ACESFilmicToneMapping;
      this._webglRenderer.toneMappingExposure = 1.2;
      this._webglRenderer.setClearColor(0x02040a, 1.0);
      this._webglAvailable = true;

      this._trackListener(canvas, 'webglcontextlost', (event) => {
        event?.preventDefault?.();
        this._contextLost = true;
        this._emitState();
      });

      this._trackListener(canvas, 'webglcontextrestored', () => {
        this._contextLost = false;
        this.resize();
        this._emitState();
      });
    } catch (_err) {
      this._webglRenderer = null;
      this._webglAvailable = false;
    }
  }

  /**
   * Registers an event listener with automatic cleanup handle for `destroy()`.
   *
   * @private
   */
  _trackListener(target, type, handler, options) {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, handler, options);
    this._listeners.push(() => {
      target.removeEventListener?.(type, handler, options);
    });
  }

  /**
   * Binds pointer, pinch-touch, wheel, double-click, and keyboard controls.
   *
   * @private
   */
  _bindInput() {
    if (this._inputBound || !this.canvas || this._destroyed) return;
    const canvas = this.canvas;
    this._inputBound = true;

    if (canvas.style) {
      canvas.style.touchAction = 'none';
    }
    if (typeof canvas.tabIndex === 'number' && canvas.tabIndex < 0) {
      canvas.tabIndex = 0;
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      this._trackListener(window, 'resize', () => {
        if (this._active) this.resize();
      });
    }

    this._trackListener(canvas, 'pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      this._activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try {
        canvas.setPointerCapture?.(e.pointerId);
      } catch (_err) {
        // Ignore synthetic pointer ids in tests
      }
      this._slerpTarget = null;
      this._isDragging = true;

      if (this._activePointers.size >= 2) {
        this._lastPinchDist = this._computePinchDistance();
      } else {
        this._lastPinchDist = null;
      }

      if (typeof canvas.focus === 'function') {
        try {
          canvas.focus({ preventScroll: true });
        } catch (_err) {
          canvas.focus();
        }
      }
    });

    this._trackListener(canvas, 'pointermove', (e) => {
      if (!this._activePointers.has(e.pointerId)) return;
      const prev = this._activePointers.get(e.pointerId);
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      this._activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this._activePointers.size === 1) {
        if (dx !== 0 || dy !== 0) {
          applyTrackballDelta(this.orientation, dx, dy);
          this._syncPivotOrientation();
          if (this._presetKey !== null) {
            this._presetKey = null;
            this._emitState();
          }
        }
      } else if (this._activePointers.size >= 2) {
        e.preventDefault?.();
        const dist = this._computePinchDistance();
        if (this._lastPinchDist > 0 && dist > 0) {
          this.setZoom(this.zoom * (dist / this._lastPinchDist));
        }
        this._lastPinchDist = dist;
      }
    });

    const onPointerEnd = (e) => {
      this._activePointers.delete(e.pointerId);
      try {
        canvas.releasePointerCapture?.(e.pointerId);
      } catch (_err) {
        // Ignore if not captured
      }
      if (this._activePointers.size < 2) {
        this._lastPinchDist = null;
      }
      if (this._activePointers.size === 0) {
        this._isDragging = false;
      }
    };

    this._trackListener(canvas, 'pointerup', onPointerEnd);
    this._trackListener(canvas, 'pointercancel', onPointerEnd);

    this._trackListener(canvas, 'wheel', (e) => {
      e.preventDefault?.();
      const deltaY = Number.isFinite(e.deltaY) ? e.deltaY : 0;
      const factor = Math.exp(-deltaY * 0.0012);
      this.setZoom(this.zoom * factor);
    }, { passive: false });

    this._trackListener(canvas, 'dblclick', () => {
      this.setPresetView('iso');
    });

    this._trackListener(canvas, 'keydown', (e) => {
      const code = e.code || e.key;
      let handled = true;
      if (code === 'ArrowLeft') {
        this._slerpTarget = null;
        this._presetKey = null;
        applyTrackballDelta(this.orientation, -28, 0);
        this._syncPivotOrientation();
        this._emitState();
      } else if (code === 'ArrowRight') {
        this._slerpTarget = null;
        this._presetKey = null;
        applyTrackballDelta(this.orientation, 28, 0);
        this._syncPivotOrientation();
        this._emitState();
      } else if (code === 'ArrowUp') {
        this._slerpTarget = null;
        this._presetKey = null;
        applyTrackballDelta(this.orientation, 0, -28);
        this._syncPivotOrientation();
        this._emitState();
      } else if (code === 'ArrowDown') {
        this._slerpTarget = null;
        this._presetKey = null;
        applyTrackballDelta(this.orientation, 0, 28);
        this._syncPivotOrientation();
        this._emitState();
      } else if (code === 'Equal' || code === 'NumpadAdd' || e.key === '+') {
        this.setZoom(this.zoom * 1.15);
      } else if (code === 'Minus' || code === 'NumpadSubtract' || e.key === '-') {
        this.setZoom(this.zoom / 1.15);
      } else if (code === 'Space' || e.key === ' ') {
        this.setAutoRotate(!this.autoRotate);
      } else {
        handled = false;
      }
      if (handled) {
        e.preventDefault?.();
      }
    });
  }

  /**
   * Unbinds all DOM event listeners.
   *
   * @private
   */
  _unbindInput() {
    while (this._listeners.length > 0) {
      const unbind = this._listeners.pop();
      unbind();
    }
    this._activePointers.clear();
    this._lastPinchDist = null;
    this._isDragging = false;
    this._inputBound = false;
  }

  /**
   * Computes pixel distance between the first two active touch pointers.
   *
   * @private
   * @returns {number}
   */
  _computePinchDistance() {
    const it = this._activePointers.values();
    const p1 = it.next().value;
    const p2 = it.next().value;
    if (!p1 || !p2) return 0;
    return Math.hypot(p2.x - p1.x, p2.y - p1.y);
  }

  /**
   * Updates tactical ring scale to match the active ship's bounding dimensions.
   *
   * @private
   */
  _updateGridScale() {
    if (!this._gridGroup) return;
    const spec = SHIP_SPECS[this.hullClass] || SHIP_SPECS.nebulon_b;
    const { length, width, height } = spec.dimensions;
    const boundingRadius = 0.5 * Math.hypot(length, width, height);
    const ringRadius = Math.max(length * 0.66, boundingRadius * 1.14);
    this._gridGroup.scale.setScalar(ringRadius);
  }

  /**
   * Positions the Z-up studio camera along -Y at the framed inspection distance.
   *
   * @private
   */
  _updateCameraDistance() {
    if (!this._camera) return;
    let dist = computeCameraDistance(this.hullClass, this.zoom, this._camera.fov);
    if (this._camera.aspect > 0 && this._camera.aspect < 1) {
      dist /= Math.max(0.55, this._camera.aspect);
    }
    this._camera.position.set(0, -dist, 0);
    this._camera.lookAt(0, 0, 0);
  }

  /**
   * Copies `this.orientation` onto `_shipPivot.quaternion` when scene is ready.
   *
   * @private
   */
  _syncPivotOrientation() {
    if (this._shipPivot) {
      this._shipPivot.quaternion.copy(this.orientation);
    }
  }

  /**
   * Applies shield and drive plume visibility toggles onto a ship mesh group.
   *
   * @private
   * @param {THREE.Group|null} mesh
   */
  _applyMeshVisualFlags(mesh) {
    if (!mesh) return;

    const hasShields = mesh.hasShields !== false && Boolean(mesh.shieldQuads);
    const shieldsVisible = hasShields && Boolean(this.showShields);

    if (mesh.shieldGroup) {
      mesh.shieldGroup.visible = shieldsVisible;
    }
    if (mesh.shieldQuads) {
      for (const qObj of Object.values(mesh.shieldQuads)) {
        if (qObj?.group) qObj.group.visible = shieldsVisible;
        if (qObj?.surface?.material) qObj.surface.material.opacity = shieldsVisible ? 0.10 : 0;
        if (qObj?.wire?.material) qObj.wire.material.opacity = shieldsVisible ? 0.16 : 0;
      }
    }

    if (mesh.drivePlumeGroup) {
      mesh.drivePlumeGroup.visible = Boolean(this.showDrives);
      if (!this.showDrives) {
        mesh.drivePlumeGroup.scale.set(1, 1, 1);
      }
    }
    if (mesh.engineLight) {
      mesh.engineLight.intensity = this.showDrives ? 2.0 : 0;
    }
    if (mesh.engineGlowMat) {
      mesh.engineGlowMat.opacity = this.showDrives ? 0.9 : 0.2;
    }

    if (mesh.rcsPods) {
      for (const pod of mesh.rcsPods.values()) {
        const entries = pod.plumes || [{ mesh: pod.plume }];
        for (const entry of entries) {
          if (entry?.mesh) entry.mesh.visible = false;
        }
      }
    }
  }

  /**
   * Emits a shallow state snapshot to `onStateChange`.
   *
   * @private
   */
  _emitState() {
    if (this.onStateChange) {
      this.onStateChange(this.getState());
    }
  }

  /**
   * Schedules the next animation frame while active.
   *
   * @private
   */
  _scheduleFrame() {
    if (!this._active || this._destroyed || this._rafId !== null) return;
    if (typeof requestAnimationFrame !== 'function') return;
    this._rafId = requestAnimationFrame(this._boundTick);
  }

  /**
   * Cancels any scheduled animation frame.
   *
   * @private
   */
  _cancelFrame() {
    if (this._rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this._rafId);
    }
    this._rafId = null;
  }

  /**
   * Per-frame animation and render tick.
   *
   * @private
   * @param {number} nowMs
   */
  _tick(nowMs) {
    this._rafId = null;
    if (!this._active || this._destroyed) return;

    const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
    const dt = this._lastTimeMs > 0
      ? Math.min(0.05, Math.max(0, (ts - this._lastTimeMs) / 1000))
      : 1 / 60;
    this._lastTimeMs = ts;
    this._animTime += dt;

    if (this._slerpTarget) {
      const alpha = 1 - Math.exp(-10 * dt);
      this.orientation.slerp(this._slerpTarget, alpha).normalize();
      if (this.orientation.angleTo(this._slerpTarget) < 0.002) {
        this.orientation.copy(this._slerpTarget);
        this._slerpTarget = null;
      }
      this._syncPivotOrientation();
    } else if (this.autoRotate && !this._isDragging && dt > 0) {
      SCRATCH_Q_SPIN.setFromAxisAngle(AXIS_Z, dt * AUTO_ROTATE_RAD_PER_SEC);
      this.orientation.premultiply(SCRATCH_Q_SPIN).normalize();
      this._syncPivotOrientation();
    }

    const mesh = this._activeMesh;
    if (mesh) {
      if (mesh.userData?.navStrobeMat) {
        mesh.userData.navStrobeMat.opacity =
          0.2 + 0.8 * Math.pow(Math.max(0, Math.sin(this._animTime * Math.PI * 2)), 6);
      }
      if (mesh.userData?.radarDish) {
        mesh.userData.radarDish.rotation.z += dt * 2.0;
      }
      if (mesh.userData?.commsDish) {
        mesh.userData.commsDish.rotation.z += dt * 1.0;
      }
      if (mesh.drivePlumeGroup && this.showDrives) {
        mesh.drivePlumeGroup.visible = true;
        const pulse = 0.88 + 0.1 * Math.sin(this._animTime * 14);
        mesh.drivePlumeGroup.scale.set(pulse, 1, 1);
        animateDriveExhaust3D(mesh, dt, 1.0);
        if (mesh.engineLight) {
          mesh.engineLight.intensity = 1.9 + 0.25 * Math.sin(this._animTime * 14);
        }
        if (mesh.engineGlowMat) {
          mesh.engineGlowMat.opacity = 0.78 + 0.18 * Math.sin(this._animTime * 14);
        }
      }
    }

    if (this._webglRenderer && !this._contextLost && this._scene && this._camera) {
      this._webglRenderer.render(this._scene, this._camera);
    }

    this._scheduleFrame();
  }

  /**
   * Opens the viewer, lazily initializes scene/WebGL/input, displays the target
   * ship, and starts the animation loop.
   *
   * @param {string} [hullClass=this.hullClass]
   * @param {string} [team=this.team]
   * @returns {ShipViewer3D}
   */
  open(hullClass = this.hullClass, team = this.team) {
    if (this._destroyed) return this;
    this._ensureScene();
    this._ensureWebGL();
    this._bindInput();

    this._active = true;
    this._lastTimeMs = 0;
    this.setModel(hullClass, team);
    this.resize();
    this._emitState();
    this._scheduleFrame();
    return this;
  }

  /**
   * Closes the viewer and immediately cancels its animation loop so zero
   * GPU or CPU work runs while hidden.
   *
   * @returns {ShipViewer3D}
   */
  close() {
    this._active = false;
    this._cancelFrame();
    this._emitState();
    return this;
  }

  /**
   * Switches the inspected hull class and team livery, caching up to 6
   * `buildShipMesh3D` groups by `${hullClass}:${team}`.
   *
   * @param {string} [hullClass='nebulon_b']
   * @param {string} [team='alpha']
   * @returns {ShipViewer3D}
   */
  setModel(hullClass = 'nebulon_b', team = 'alpha') {
    if (this._destroyed) return this;
    const nextHull = normalizeHullClass(hullClass);
    const nextTeam = normalizeTeam(team);
    this.hullClass = nextHull;
    this.team = nextTeam;

    if (this._sceneInitialized && this._shipPivot) {
      const key = `${nextHull}:${nextTeam}`;
      let mesh = this._modelCache.get(key);
      if (!mesh) {
        if (this._modelCache.size >= MAX_CACHED_MODELS) {
          const oldestKey = this._modelCache.keys().next().value;
          const oldestMesh = this._modelCache.get(oldestKey);
          if (oldestMesh && oldestMesh === this._activeMesh) {
            this._shipPivot.remove(oldestMesh);
            this._activeMesh = null;
          }
          this._modelCache.delete(oldestKey);
        }
        mesh = buildShipMesh3D(nextHull, nextTeam);
        this._modelCache.set(key, mesh);
      }

      if (this._activeMesh && this._activeMesh !== mesh) {
        this._activeMesh.visible = false;
        this._shipPivot.remove(this._activeMesh);
      }
      mesh.visible = true;
      if (mesh.parent !== this._shipPivot) {
        this._shipPivot.add(mesh);
      }
      this._activeMesh = mesh;
      this._applyMeshVisualFlags(mesh);
      this._updateGridScale();
      this._updateCameraDistance();
    }

    this._emitState();
    return this;
  }

  /**
   * Transitions toward one of the named `TRACKBALL_PRESETS` views (slerps smoothly
   * when active, or snaps immediately if `prefers-reduced-motion` or inactive).
   *
   * @param {string} presetKey
   * @returns {boolean} True if the preset key existed
   */
  setPresetView(presetKey) {
    const preset = TRACKBALL_PRESETS[presetKey];
    if (!preset) return false;
    this._presetKey = presetKey;

    if (prefersReducedMotion() || !this._active || typeof requestAnimationFrame !== 'function') {
      this._slerpTarget = null;
      this.orientation.copy(preset);
      this._syncPivotOrientation();
    } else {
      this._slerpTarget = preset.clone();
    }

    this._emitState();
    return true;
  }

  /**
   * Sets interactive zoom factor (clamped to [0.55, 2.6]) and updates camera distance.
   *
   * @param {number} zoom
   * @returns {ShipViewer3D}
   */
  setZoom(zoom) {
    const nextZoom = clampZoomFactor(zoom);
    if (nextZoom !== this.zoom) {
      this.zoom = nextZoom;
      this._updateCameraDistance();
      this._emitState();
    }
    return this;
  }

  /**
   * Enables or disables turntable auto-rotation.
   *
   * @param {boolean} enabled
   * @returns {ShipViewer3D}
   */
  setAutoRotate(enabled) {
    this.autoRotate = Boolean(enabled);
    this._emitState();
    return this;
  }

  /**
   * Toggles the 4-quadrant geodesic shield shell visibility.
   *
   * @param {boolean} enabled
   * @returns {ShipViewer3D}
   */
  setShowShields(enabled) {
    this.showShields = Boolean(enabled);
    this._applyMeshVisualFlags(this._activeMesh);
    this._emitState();
    return this;
  }

  /**
   * Toggles main engine plasma plume and engine point-light visibility.
   *
   * @param {boolean} enabled
   * @returns {ShipViewer3D}
   */
  setShowDrives(enabled) {
    this.showDrives = Boolean(enabled);
    this._applyMeshVisualFlags(this._activeMesh);
    this._emitState();
    return this;
  }

  /**
   * Returns a plain snapshot of current viewer state.
   *
   * @returns {{
   *   active: boolean,
   *   hullClass: string,
   *   team: string,
   *   presetKey: string|null,
   *   zoom: number,
   *   autoRotate: boolean,
   *   showShields: boolean,
   *   showDrives: boolean,
   *   webglAvailable: boolean,
   *   contextLost: boolean,
   * }}
   */
  getState() {
    return {
      active: this._active,
      hullClass: this.hullClass,
      team: this.team,
      presetKey: this._presetKey,
      zoom: this.zoom,
      autoRotate: this.autoRotate,
      showShields: this.showShields,
      showDrives: this.showDrives,
      webglAvailable: this._webglAvailable,
      contextLost: this._contextLost,
    };
  }

  /**
   * Synchronizes camera aspect ratio, framing distance, and WebGLRenderer size
   * with the canvas dimensions.
   *
   * @returns {ShipViewer3D}
   */
  resize() {
    let width = 640;
    let height = 420;
    const canvas = this.canvas;
    if (canvas) {
      const rect = typeof canvas.getBoundingClientRect === 'function' ? canvas.getBoundingClientRect() : null;
      const cw = canvas.clientWidth || rect?.width || canvas.width || 0;
      const ch = canvas.clientHeight || rect?.height || canvas.height || 0;
      if (cw > 0) width = Math.round(cw);
      if (ch > 0) height = Math.round(ch);
    }
    width = Math.max(1, width);
    height = Math.max(1, height);

    if (this._camera) {
      this._camera.aspect = width / height;
      this._camera.updateProjectionMatrix();
      this._updateCameraDistance();
    }

    if (this._webglRenderer) {
      const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
      this._webglRenderer.setPixelRatio(dpr);
      this._webglRenderer.setSize(width, height, false);
    }

    return this;
  }

  /**
   * Stops animation loop, unbinds all listeners, disposes ONLY this viewer's
   * own tactical ring geometries/materials and WebGLRenderer (never touching
   * shared ship geometries or textures).
   */
  destroy() {
    if (this._destroyed) return;
    this.close();
    this._unbindInput();

    if (this._shipPivot && this._activeMesh) {
      this._shipPivot.remove(this._activeMesh);
    }
    this._activeMesh = null;
    this._modelCache.clear();

    for (const geo of this._ownDisposables.geometries) {
      geo?.dispose?.();
    }
    for (const mat of this._ownDisposables.materials) {
      mat?.dispose?.();
    }
    this._ownDisposables.geometries.length = 0;
    this._ownDisposables.materials.length = 0;

    if (this._webglRenderer) {
      this._webglRenderer.dispose?.();
      this._webglRenderer = null;
    }

    this._scene = null;
    this._camera = null;
    this._shipPivot = null;
    this._gridGroup = null;
    this._sceneInitialized = false;
    this._destroyed = true;
  }
}
