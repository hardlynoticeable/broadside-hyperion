/**
 * BROADSIDE HYPERION — Interactive 3D Ship Viewer Tests
 *
 * Verifies TRACKBALL_PRESETS orientation math, gimbal-lock-free 360° trackball deltas,
 * zoom/distance framing across all 3 hulls, headless ShipViewer3D lifecycle & input,
 * and shared-geometry disposal safety invariants.
 */

import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  TRACKBALL_PRESETS,
  applyTrackballDelta,
  clampZoomFactor,
  computeCameraDistance,
  ShipViewer3D,
} from '../../public/js/ship-viewer-3d.js';
import { getYamatoHullGeometry } from '../../public/js/yamato-mesh.js';
import { getNebulonHullGeometry } from '../../public/js/nebulon-mesh.js';
import { getRocinanteHullGeometry } from '../../public/js/rocinante-mesh.js';
import { getGalacticaHullGeometry } from '../../public/js/galactica-mesh.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const viewerPath = path.resolve(__dirname, '../../public/js/ship-viewer-3d.js');

const PRESET_KEYS = ['iso', 'bow', 'port', 'starboard', 'dorsal', 'ventral', 'stern'];

function createMockCanvas(width = 800, height = 500) {
  const listeners = new Map();
  return {
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    tabIndex: -1,
    style: {},
    listeners,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of listeners.get(type) || []) {
        fn(event);
      }
    },
    getBoundingClientRect() {
      return { width, height, left: 0, top: 0 };
    },
    setPointerCapture() {},
    releasePointerCapture() {},
    focus() {},
  };
}

describe('public/js/ship-viewer-3d.js source hygiene', () => {
  it('contains zero emojis', () => {
    const src = fs.readFileSync(viewerPath, 'utf8');
    expect(/\p{Extended_Pictographic}/u.test(src)).toBe(false);
  });
});

describe('TRACKBALL_PRESETS', () => {
  it('provides all 7 unit quaternions with distinct orientations', () => {
    expect(Object.keys(TRACKBALL_PRESETS).sort()).toEqual([...PRESET_KEYS].sort());

    const entries = PRESET_KEYS.map((key) => TRACKBALL_PRESETS[key]);
    for (const q of entries) {
      expect(q).toBeInstanceOf(THREE.Quaternion);
      expect(q.length()).toBeCloseTo(1, 6);
    }

    // All 7 presets must be mutually distinct orientations (dot^2 < 0.99)
    for (let i = 0; i < entries.length; i++) {
      for (let j = i + 1; j < entries.length; j++) {
        const dot = Math.abs(entries[i].dot(entries[j]));
        expect(dot).toBeLessThan(0.99);
      }
    }
  });

  it('orients ship axes accurately for Z-up camera at (0, -dist, 0)', () => {
    const apply = (presetKey, x, y, z) =>
      new THREE.Vector3(x, y, z).applyQuaternion(TRACKBALL_PRESETS[presetKey]);

    // Starboard: identity -> bow (+X) right, starboard (-Y) faces camera, dorsal (+Z) up
    expect(apply('starboard', 1, 0, 0).x).toBeCloseTo(1, 5);
    expect(apply('starboard', 0, -1, 0).y).toBeCloseTo(-1, 5);
    expect(apply('starboard', 0, 0, 1).z).toBeCloseTo(1, 5);

    // Port: +Y port faces camera, dorsal (+Z) up
    expect(apply('port', 0, 1, 0).y).toBeCloseTo(-1, 5);
    expect(apply('port', 0, 0, 1).z).toBeCloseTo(1, 5);

    // Bow: +X bow faces camera, dorsal (+Z) up
    expect(apply('bow', 1, 0, 0).y).toBeCloseTo(-1, 5);
    expect(apply('bow', 0, 0, 1).z).toBeCloseTo(1, 5);

    // Stern: -X stern faces camera, dorsal (+Z) up
    expect(apply('stern', -1, 0, 0).y).toBeCloseTo(-1, 5);
    expect(apply('stern', 0, 0, 1).z).toBeCloseTo(1, 5);

    // Dorsal: +Z dorsal faces camera, bow (+X) points right
    expect(apply('dorsal', 0, 0, 1).y).toBeCloseTo(-1, 5);
    expect(apply('dorsal', 1, 0, 0).x).toBeCloseTo(1, 5);

    // Ventral: -Z ventral faces camera, bow (+X) points right
    expect(apply('ventral', 0, 0, -1).y).toBeCloseTo(-1, 5);
    expect(apply('ventral', 1, 0, 0).x).toBeCloseTo(1, 5);

    // Iso: bow, starboard, and dorsal all face camera (-Y < 0), bow right (+X > 0), dorsal up (+Z > 0)
    const isoBow = apply('iso', 1, 0, 0);
    const isoStbd = apply('iso', 0, -1, 0);
    const isoDorsal = apply('iso', 0, 0, 1);
    expect(isoBow.x).toBeGreaterThan(0.5);
    expect(isoBow.y).toBeLessThan(-0.3);
    expect(isoStbd.y).toBeLessThan(-0.5);
    expect(isoDorsal.y).toBeLessThan(-0.2);
    expect(isoDorsal.z).toBeGreaterThan(0.8);
  });
});

describe('applyTrackballDelta', () => {
  it('rotates smoothly across full 360 degrees yaw and pitch without gimbal lock or NaN', () => {
    const q = new THREE.Quaternion();
    const sensitivity = 0.01;
    const fullTurnPx = (2 * Math.PI) / sensitivity;
    const steps = 100;

    // Full 360-degree pitch past +/-90 and +/-180 degrees
    for (let i = 0; i < steps; i++) {
      applyTrackballDelta(q, 0, fullTurnPx / steps, sensitivity);
      expect(Number.isFinite(q.x)).toBe(true);
      expect(Number.isFinite(q.y)).toBe(true);
      expect(Number.isFinite(q.z)).toBe(true);
      expect(Number.isFinite(q.w)).toBe(true);
      expect(q.length()).toBeCloseTo(1, 6);
    }
    // After full 360 pitch rotation, orientation returns to identity (up to sign flip q == -q)
    expect(Math.abs(q.dot(new THREE.Quaternion()))).toBeCloseTo(1, 5);

    // Full 360-degree yaw combined with arbitrary pitch
    applyTrackballDelta(q, 0, 120, sensitivity);
    const beforeYaw = q.clone();
    for (let i = 0; i < steps; i++) {
      applyTrackballDelta(q, fullTurnPx / steps, 0, sensitivity);
      expect(q.length()).toBeCloseTo(1, 6);
    }
    expect(Math.abs(q.dot(beforeYaw))).toBeCloseTo(1, 5);
  });

  it('handles non-finite inputs without producing NaN', () => {
    const q = TRACKBALL_PRESETS.iso.clone();
    const out = applyTrackballDelta(q, Number.NaN, Infinity, Number.NaN);
    expect(out).toBe(q);
    expect(Number.isFinite(out.x)).toBe(true);
    expect(out.length()).toBeCloseTo(1, 6);
  });
});

describe('clampZoomFactor and computeCameraDistance', () => {
  it('clamps zoom within [0.55, 2.6] and handles non-finite values', () => {
    expect(clampZoomFactor(0.1)).toBe(0.55);
    expect(clampZoomFactor(0.55)).toBe(0.55);
    expect(clampZoomFactor(1.4)).toBe(1.4);
    expect(clampZoomFactor(2.6)).toBe(2.6);
    expect(clampZoomFactor(9.0)).toBe(2.6);
    expect(clampZoomFactor(Number.NaN)).toBe(1.0);
  });

  it('scales framing distance across corvette < frigate <= dreadnought and inversely with zoom', () => {
    const dCorv = computeCameraDistance('corvette', 1.0, 42);
    const dFrig = computeCameraDistance('frigate', 1.0, 42);
    const dDread = computeCameraDistance('dreadnought', 1.0, 42);

    expect(dCorv).toBeGreaterThan(46);
    expect(dCorv).toBeLessThan(dFrig);
    expect(dFrig).toBeLessThanOrEqual(dDread);

    // Zooming in halves distance at 2.0x zoom
    expect(computeCameraDistance('frigate', 2.0, 42)).toBeCloseTo(dFrig / 2.0, 6);
    // Zooming out increases distance
    expect(computeCameraDistance('dreadnought', 0.55, 42)).toBeCloseTo(dDread / 0.55, 6);
  });
});

describe('ShipViewer3D headless lifecycle and controls', () => {
  it('executes full lifecycle without throwing when canvas and WebGL are missing', () => {
    const states = [];
    const viewer = new ShipViewer3D({
      canvas: null,
      onStateChange: (s) => states.push(s),
    });

    expect(viewer.getState()).toMatchObject({
      active: false,
      hullClass: 'frigate',
      team: 'alpha',
      zoom: 1.0,
      autoRotate: true,
      showShields: true,
      showDrives: true,
      webglAvailable: false,
      contextLost: false,
    });

    viewer.open('corvette', 'omega');
    expect(viewer.getState().active).toBe(true);
    expect(viewer.getState().hullClass).toBe('corvette');
    expect(viewer.getState().team).toBe('omega');
    expect(viewer._modelCache.size).toBe(1);

    viewer.setModel('dreadnought', 'alpha');
    expect(viewer.getState().hullClass).toBe('dreadnought');
    expect(viewer.getState().team).toBe('alpha');
    expect(viewer._modelCache.size).toBe(2);

    // Cache hit when switching back
    viewer.setModel('corvette', 'omega');
    expect(viewer._modelCache.size).toBe(2);

    expect(viewer.setPresetView('dorsal')).toBe(true);
    expect(viewer.setPresetView('nonexistent')).toBe(false);
    expect(Math.abs(viewer.orientation.dot(TRACKBALL_PRESETS.dorsal))).toBeCloseTo(1, 5);

    viewer.setAutoRotate(false);
    viewer.setShowShields(false);
    viewer.setShowDrives(false);
    viewer.setZoom(1.8);
    viewer.resize();

    expect(viewer.getState()).toMatchObject({
      active: true,
      autoRotate: false,
      showShields: false,
      showDrives: false,
      zoom: 1.8,
    });
    expect(viewer._activeMesh.shieldGroup.visible).toBe(false);
    expect(viewer._activeMesh.drivePlumeGroup.visible).toBe(false);
    expect(viewer._activeMesh.engineLight.intensity).toBe(0);

    viewer.setShowShields(true);
    viewer.setShowDrives(true);
    expect(viewer._activeMesh.shieldGroup.visible).toBe(false); // corvette is shieldless
    expect(viewer._activeMesh.drivePlumeGroup.visible).toBe(true);
    expect(viewer._activeMesh.engineLight.intensity).toBeGreaterThan(0);

    viewer.setModel('dreadnought', 'alpha');
    expect(viewer._activeMesh.shieldGroup.visible).toBe(true);

    viewer.close();
    expect(viewer.getState().active).toBe(false);

    viewer.destroy();
    expect(states.length).toBeGreaterThan(0);
  });

  it('handles pointer drag, pinch zoom, wheel, dblclick, keyboard, window resize, and unbinds on destroy', () => {
    const prevWindow = globalThis.window;
    const winListeners = new Map();
    globalThis.window = {
      devicePixelRatio: 1,
      matchMedia: () => ({ matches: false }),
      addEventListener(type, fn) {
        if (!winListeners.has(type)) winListeners.set(type, new Set());
        winListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        winListeners.get(type)?.delete(fn);
      },
      dispatch(type, event = {}) {
        for (const fn of winListeners.get(type) || []) fn(event);
      },
    };

    try {
      const canvas = createMockCanvas(900, 600);
      const viewer = new ShipViewer3D({ canvas });
      const resizeSpy = vi.spyOn(viewer, 'resize');

      expect(viewer.getState().presetKey).toBe('iso');
      viewer.open('frigate', 'alpha');
      expect(winListeners.get('resize')?.size).toBe(1);
      resizeSpy.mockClear();

      // Window resize invokes viewer.resize() while active, and ignores when closed
      globalThis.window.dispatch('resize');
      expect(resizeSpy).toHaveBeenCalledTimes(1);
      viewer.close();
      globalThis.window.dispatch('resize');
      expect(resizeSpy).toHaveBeenCalledTimes(1);
      viewer.open('frigate', 'alpha');

      // setPresetView updates presetKey; manual pointer drag clears presetKey to null
      expect(viewer.setPresetView('bow')).toBe(true);
      expect(viewer.getState().presetKey).toBe('bow');

      const startQuat = viewer.orientation.clone();
      canvas.dispatch('pointerdown', { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 100, clientY: 100 });
      canvas.dispatch('pointermove', { pointerId: 1, pointerType: 'mouse', clientX: 180, clientY: 130 });
      canvas.dispatch('pointerup', { pointerId: 1, pointerType: 'mouse' });
      expect(Math.abs(viewer.orientation.dot(startQuat))).toBeLessThan(0.99);
      expect(viewer.getState().presetKey).toBeNull();

      // Two-finger pinch zoom
      canvas.dispatch('pointerdown', { pointerId: 10, pointerType: 'touch', clientX: 100, clientY: 100 });
      canvas.dispatch('pointerdown', { pointerId: 11, pointerType: 'touch', clientX: 200, clientY: 100 });
      canvas.dispatch('pointermove', { pointerId: 11, pointerType: 'touch', clientX: 300, clientY: 100, preventDefault() {} });
      expect(viewer.getState().zoom).toBeCloseTo(2.0, 4);
      canvas.dispatch('pointerup', { pointerId: 10, pointerType: 'touch' });
      canvas.dispatch('pointerup', { pointerId: 11, pointerType: 'touch' });

      // Wheel zoom out
      const zoomBeforeWheel = viewer.getState().zoom;
      canvas.dispatch('wheel', { deltaY: 200, preventDefault() {} });
      expect(viewer.getState().zoom).toBeLessThan(zoomBeforeWheel);

      // Keyboard controls: Space toggles autoRotate, ArrowRight orbits & clears presetKey
      canvas.dispatch('keydown', { code: 'Space', key: ' ', preventDefault() {} });
      expect(viewer.getState().autoRotate).toBe(false);
      expect(viewer.setPresetView('bow')).toBe(true);
      expect(viewer.getState().presetKey).toBe('bow');
      const beforeArrow = viewer.orientation.clone();
      canvas.dispatch('keydown', { code: 'ArrowRight', preventDefault() {} });
      expect(Math.abs(viewer.orientation.dot(beforeArrow))).toBeLessThan(0.999);
      expect(viewer.getState().presetKey).toBeNull();

      // Double click resets orientation and presetKey to 'iso'
      canvas.dispatch('dblclick', {});
      expect(Math.abs(viewer.orientation.dot(TRACKBALL_PRESETS.iso))).toBeCloseTo(1, 5);
      expect(viewer.getState().presetKey).toBe('iso');

      // Unbinds all canvas and window listeners on destroy
      viewer.destroy();
      for (const set of canvas.listeners.values()) {
        expect(set.size).toBe(0);
      }
      expect(winListeners.get('resize')?.size).toBe(0);
    } finally {
      if (prevWindow === undefined) delete globalThis.window;
      else globalThis.window = prevWindow;
    }
  });

  it('never calls .dispose() on shared hull geometries when destroy() runs after caching models', () => {
    const yamatoGeo = getYamatoHullGeometry();
    const nebulonGeo = getNebulonHullGeometry();
    const rociGeo = getRocinanteHullGeometry();

    const yamatoDisposeSpy = vi.spyOn(yamatoGeo, 'dispose');
    const nebulonDisposeSpy = vi.spyOn(nebulonGeo, 'dispose');
    const rociDisposeSpy = vi.spyOn(rociGeo, 'dispose');

    const viewer = new ShipViewer3D();
    viewer.open('corvette', 'alpha');
    viewer.setModel('frigate', 'alpha');
    viewer.setModel('dreadnought', 'alpha');
    viewer.setModel('corvette', 'omega');
    viewer.setModel('frigate', 'omega');
    viewer.setModel('dreadnought', 'omega');
    expect(viewer._modelCache.size).toBe(6);

    viewer.destroy();

    expect(yamatoDisposeSpy).not.toHaveBeenCalled();
    expect(nebulonDisposeSpy).not.toHaveBeenCalled();
    expect(rociDisposeSpy).not.toHaveBeenCalled();

    yamatoDisposeSpy.mockRestore();
    nebulonDisposeSpy.mockRestore();
    rociDisposeSpy.mockRestore();
  });

  it('frames, orbits, and toggles battlestar (Galactica 600m) with 36 turrets, 4 PDCs, 4 drives, and 0 shields', () => {
    const dDread = computeCameraDistance('dreadnought', 1.0, 42);
    const dBattlestar = computeCameraDistance('battlestar', 1.0, 42);
    expect(dBattlestar).toBeGreaterThan(dDread);
    expect(dBattlestar).toBeGreaterThan(600);
    expect(computeCameraDistance('battlestar', 0.55, 42)).toBeLessThan(8000);

    const galGeo = getGalacticaHullGeometry();
    const galDisposeSpy = vi.spyOn(galGeo, 'dispose');

    const canvas = createMockCanvas(900, 600);
    const viewer = new ShipViewer3D({ canvas });
    viewer.open('battlestar', 'alpha');

    expect(viewer.getState().hullClass).toBe('battlestar');
    expect(viewer._camera.position.y).toBeCloseTo(-dBattlestar, 4);

    const mesh = viewer._activeMesh;
    expect(Object.keys(mesh.galacticaTurrets).length).toBe(36);
    expect(mesh.pdcTurrets.length).toBe(4);
    expect(mesh.mainDrivePlumes.length).toBe(4);
    expect(mesh.shieldGroup.children.length).toBe(0);
    expect(mesh.shieldQuads).toBeNull();
    expect(mesh.hasShields).toBe(false);

    // Toggling SHIELDS on unshielded hull never throws and keeps shieldGroup hidden
    viewer.setShowShields(true);
    expect(mesh.shieldGroup.visible).toBe(false);
    viewer.setShowShields(false);
    expect(mesh.shieldGroup.visible).toBe(false);

    // DRIVES toggle + tick animate all 4 engineNozzles plumes
    viewer.setShowDrives(false);
    expect(mesh.drivePlumeGroup.visible).toBe(false);
    expect(mesh.engineLight.intensity).toBe(0);
    viewer.setShowDrives(true);
    expect(mesh.drivePlumeGroup.visible).toBe(true);
    expect(mesh.engineLight.intensity).toBeGreaterThan(0);

    viewer._tick(1000);
    viewer._tick(1016);
    expect(mesh.drivePlumeGroup.scale.x).not.toBe(1);

    // Orbiting works cleanly on battlestar
    const startQuat = viewer.orientation.clone();
    canvas.dispatch('pointerdown', { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 50, clientY: 50 });
    canvas.dispatch('pointermove', { pointerId: 1, pointerType: 'mouse', clientX: 130, clientY: 90 });
    canvas.dispatch('pointerup', { pointerId: 1, pointerType: 'mouse' });
    expect(Math.abs(viewer.orientation.dot(startQuat))).toBeLessThan(0.99);

    viewer.destroy();
    expect(galDisposeSpy).not.toHaveBeenCalled();
    galDisposeSpy.mockRestore();
  });
});
