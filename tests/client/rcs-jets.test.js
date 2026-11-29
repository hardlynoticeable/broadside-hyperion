/**
 * BROADSIDE HYPERION — RCS Cold-Gas Thruster Jet Verification Tests
 */

import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import { SpaceRenderer, RCS_JET_SPECS } from '../../public/js/renderer.js';
import { getRcsGasJetBitmap } from '../../public/js/textures.js';
import { getShipHullProfile, sampleShipHull } from '../../public/js/ship-hull.js';
import { getYamatoHullGeometry } from '../../public/js/yamato-mesh.js';
import { getRocinanteHullGeometry } from '../../public/js/rocinante-mesh.js';

const HULL_DIMS = {
  corvette: { L: 40, W: 20, H: 10 },
  frigate: { L: 60, W: 28, H: 14 },
  dreadnought: { L: 140, W: 20, H: 22 },
};

function createMockContext() {
  const gradStops = [];
  const gradMock = {
    addColorStop: vi.fn((offset, color) => {
      gradStops.push({ offset, color });
    }),
  };
  return {
    gradStops,
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    scale: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    createLinearGradient: vi.fn(() => gradMock),
    fillStyle: '#000000',
    strokeStyle: '#ffffff',
    lineWidth: 1,
    shadowColor: '',
    shadowBlur: 0,
  };
}

function createMockCanvas(width = 1280, height = 720) {
  const ctx = createMockContext();
  return {
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    getContext: vi.fn(() => ctx),
    getBoundingClientRect: vi.fn(() => ({ width, height, left: 0, top: 0 })),
  };
}

function measureConeExtentAlongDir(geometry, dir) {
  const pos = geometry.attributes.position;
  const [dx, dy, dz] = dir;
  let minProj = Infinity;
  let maxProj = -Infinity;
  const projs = [];
  const perps = [];

  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const proj = vx * dx + vy * dy + vz * dz;
    const perp = Math.hypot(vx - proj * dx, vy - proj * dy, vz - proj * dz);
    projs.push(proj);
    perps.push(perp);
    if (proj < minProj) minProj = proj;
    if (proj > maxProj) maxProj = proj;
  }

  let maxPerpAtMin = 0;
  let maxPerpAtMax = 0;
  for (let i = 0; i < pos.count; i++) {
    if (Math.abs(projs[i] - minProj) < 1e-3 && perps[i] > maxPerpAtMin) maxPerpAtMin = perps[i];
    if (Math.abs(projs[i] - maxProj) < 1e-3 && perps[i] > maxPerpAtMax) maxPerpAtMax = perps[i];
  }

  return { minProj, maxProj, maxPerpAtMin, maxPerpAtMax };
}

function nearestTriangleDistance(geometry, px, py, pz) {
  const point = new THREE.Vector3(px, py, pz);
  const pos = geometry.attributes.position;
  const idx = geometry.index;
  const tri = new THREE.Triangle();
  const closest = new THREE.Vector3();
  const triCount = idx ? idx.count / 3 : pos.count / 3;
  let best = Infinity;

  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    tri.a.fromBufferAttribute(pos, i0);
    tri.b.fromBufferAttribute(pos, i1);
    tri.c.fromBufferAttribute(pos, i2);
    tri.closestPointToPoint(point, closest);
    const d = point.distanceTo(closest);
    if (d < best) best = d;
  }
  return best;
}

describe('RCS Cold-Gas Thruster Jets (3D & 2D)', () => {
  it('orients every plume cone across all 10 pods and all 3 hull classes with apex facing the ship and wide rim outward', () => {
    const renderer = new SpaceRenderer(createMockCanvas());

    for (const hullClass of ['corvette', 'frigate', 'dreadnought']) {
      const spec = RCS_JET_SPECS[hullClass];
      const mesh = renderer.createShipMesh3D(hullClass, 'alpha');
      expect(mesh.rcsPods.size).toBe(10);

      for (const [, pod] of mesh.rcsPods.entries()) {
        expect(pod.plumes.length).toBeGreaterThanOrEqual(1);
        for (const entry of pod.plumes) {
          const outer = entry.mesh;
          const core = entry.coreMesh;
          expect(core).toBeDefined();
          expect(outer.children).toContain(core);

          // Outer mist cone: apex at local 0, expanding outward along +entry.dir
          const outerExt = measureConeExtentAlongDir(outer.geometry, entry.dir);
          expect(outerExt.minProj).toBeCloseTo(0, 3);
          expect(outerExt.maxProj).toBeCloseTo(spec.plumeLength, 3);
          expect(outerExt.maxPerpAtMin).toBeLessThan(0.01);
          expect(outerExt.maxPerpAtMax).toBeCloseTo(spec.outerRadius, 2);

          // Inner Mach core cone: apex at local 0, expanding outward along +entry.dir
          const expectedCoreLen = spec.plumeLength * spec.coreLengthRatio;
          const expectedCoreRad = spec.outerRadius * spec.coreRadiusRatio;
          const coreExt = measureConeExtentAlongDir(core.geometry, entry.dir);
          expect(coreExt.minProj).toBeCloseTo(0, 3);
          expect(coreExt.maxProj).toBeCloseTo(expectedCoreLen, 3);
          expect(coreExt.maxPerpAtMin).toBeLessThan(0.01);
          expect(coreExt.maxPerpAtMax).toBeCloseTo(expectedCoreRad, 2);
        }
      }
    }
  });

  it('uses open-ended cones with additive transparent subtle cold-gas materials and symmetric nozzles', () => {
    const renderer = new SpaceRenderer(createMockCanvas());
    const gasTex = getRcsGasJetBitmap();

    for (const hullClass of ['corvette', 'frigate', 'dreadnought']) {
      const mesh = renderer.createShipMesh3D(hullClass, 'omega');
      for (const [, pod] of mesh.rcsPods.entries()) {
        for (let i = 0; i < pod.plumes.length; i++) {
          const { mesh: outer, coreMesh: core, dir } = pod.plumes[i];
          const nozzle = pod.nozzles[i];

          // Open-ended cones (no solid end cap)
          expect(outer.geometry.parameters.openEnded).toBe(true);
          expect(core.geometry.parameters.openEnded).toBe(true);

          // Subtle cold-gas material settings
          expect(outer.material.transparent).toBe(true);
          expect(outer.material.depthWrite).toBe(false);
          expect(outer.material.blending).toBe(THREE.AdditiveBlending);
          expect(outer.material.side).toBe(THREE.DoubleSide);
          expect(outer.material.map).toBe(gasTex);
          expect(outer.userData.baseOpacity).toBeLessThanOrEqual(0.16);

          expect(core.material.transparent).toBe(true);
          expect(core.material.depthWrite).toBe(false);
          expect(core.material.blending).toBe(THREE.AdditiveBlending);
          expect(core.material.side).toBe(THREE.DoubleSide);
          expect(core.material.map).toBe(gasTex);
          expect(core.userData.baseOpacity).toBeLessThanOrEqual(0.24);
          expect(core.userData.baseOpacity).toBeGreaterThan(outer.userData.baseOpacity);

          // Nozzle geometry always has wider base toward hull (-dir) and narrower tip toward space (+dir)
          const nozExt = measureConeExtentAlongDir(nozzle.geometry, dir);
          expect(nozExt.maxPerpAtMin).toBeGreaterThan(nozExt.maxPerpAtMax);

          // Plume apex sits forward of the nozzle base along +dir (at nozzle tip)
          const delta = new THREE.Vector3().subVectors(outer.position, nozzle.position);
          const axialOffset = delta.x * dir[0] + delta.y * dir[1] + delta.z * dir[2];
          expect(axialOffset).toBeGreaterThan(0);
        }
      }
    }
  });

  it('seats all emitters flush on the Frigate superellipse hull and clears the dorsal railgun', () => {
    const renderer = new SpaceRenderer(createMockCanvas());

    for (const hullClass of ['frigate']) {
      const { L, W, H } = HULL_DIMS[hullClass];
      const profile = getShipHullProfile(hullClass);
      const mesh = renderer.createShipMesh3D(hullClass, 'alpha');

      for (const [podId, pod] of mesh.rcsPods.entries()) {
        for (const nozzle of pod.nozzles) {
          const x = pod.group.position.x + nozzle.position.x;
          const y = pod.group.position.y + nozzle.position.y;
          const z = pod.group.position.z + nozzle.position.z;

          const { halfWidth, top, bottom } = sampleShipHull(hullClass, x / L);
          const hw = halfWidth * W;
          const zt = top * H;
          const zb = bottom * H;
          const zc = (zt + zb) / 2;
          const hh = (zt - zb) / 2;

          const superellipseVal =
            Math.pow(Math.abs(y) / hw, profile.n) +
            Math.pow(Math.abs(z - zc) / hh, profile.n);
          expect(Math.abs(superellipseVal - 1)).toBeLessThan(0.05);

          // Roll pods sit on hull shoulders, not detached at bounding corners (hw, top/bot)
          if (podId === 'dorsalRoll' || podId === 'ventralRoll') {
            expect(Math.abs(y)).toBeLessThan(hw - 0.5);
            expect(Math.abs(z)).toBeLessThan(Math.max(Math.abs(zt), Math.abs(zb)) - 0.5);
          }
        }
      }

      // Twin bowDorsal vents straddle the railgun (y in [-2.5, +2.5])
      const bowDorsal = mesh.rcsPods.get('bowDorsal');
      expect(bowDorsal.plumes.length).toBe(2);
      for (const nozzle of bowDorsal.nozzles) {
        const worldY = bowDorsal.group.position.y + nozzle.position.y;
        expect(Math.abs(worldY)).toBeGreaterThan(2.6);
      }
    }
  });

  it('seats all Rocinante corvette emitters flush (< 0.15m) on the hull mesh with twin bowDorsal vents', () => {
    const renderer = new SpaceRenderer(createMockCanvas());
    const mesh = renderer.createShipMesh3D('corvette', 'alpha');
    const rociGeo = getRocinanteHullGeometry();

    for (const [, pod] of mesh.rcsPods.entries()) {
      for (const nozzle of pod.nozzles) {
        const x = pod.group.position.x + nozzle.position.x;
        const y = pod.group.position.y + nozzle.position.y;
        const z = pod.group.position.z + nozzle.position.z;
        const dist = nearestTriangleDistance(rociGeo, x, y, z);
        expect(dist).toBeLessThan(0.15);
      }
    }

    const bowDorsal = mesh.rcsPods.get('bowDorsal');
    expect(bowDorsal.plumes.length).toBe(2);
    for (const nozzle of bowDorsal.nozzles) {
      const worldY = bowDorsal.group.position.y + nozzle.position.y;
      expect(Math.abs(worldY)).toBeGreaterThan(2.6);
    }
  });

  it('seats all Yamato dreadnought emitters flush (< 0.15m) on the hull mesh with keel bowVentral and turret-clearing twin sternDorsal vents', () => {
    const renderer = new SpaceRenderer(createMockCanvas());
    const mesh = renderer.createShipMesh3D('dreadnought', 'alpha');
    const yamatoGeo = getYamatoHullGeometry();

    for (const [, pod] of mesh.rcsPods.entries()) {
      for (const nozzle of pod.nozzles) {
        const x = pod.group.position.x + nozzle.position.x;
        const y = pod.group.position.y + nozzle.position.y;
        const z = pod.group.position.z + nozzle.position.z;
        const dist = nearestTriangleDistance(yamatoGeo, x, y, z);
        expect(dist).toBeLessThan(0.15);
      }
    }

    const bowVentral = mesh.rcsPods.get('bowVentral');
    expect(bowVentral.group.position.z).toBeLessThan(-5);

    const sternDorsal = mesh.rcsPods.get('sternDorsal');
    expect(sternDorsal.plumes.length).toBe(2);
    for (const nozzle of sternDorsal.nozzles) {
      const y = sternDorsal.group.position.y + nozzle.position.y;
      expect(Math.abs(y)).toBeGreaterThan(2.5);
    }
  });

  it('implements pure-torque balanced roll couples (dorsalRoll and ventralRoll) and toggles both jets together', () => {
    const renderer = new SpaceRenderer(createMockCanvas());

    for (const hullClass of ['corvette', 'frigate', 'dreadnought']) {
      const mesh = renderer.createShipMesh3D(hullClass, 'alpha');

      const dPod = mesh.rcsPods.get('dorsalRoll');
      const vPod = mesh.rcsPods.get('ventralRoll');
      expect(dPod.plumes.length).toBe(2);
      expect(vPod.plumes.length).toBe(2);

      // Net lateral exhaust = 0 and matching signed X roll torque (r x (-dir)).x
      for (const [pod, expectedSign] of [[dPod, +1], [vPod, -1]]) {
        let sumDirY = 0;
        for (let i = 0; i < pod.plumes.length; i++) {
          const dir = pod.plumes[i].dir;
          const nozzle = pod.nozzles[i];
          const z = pod.group.position.z + nozzle.position.z;
          const tauX = -z * (-dir[1]); // (r x F).x = r.y * F.z - r.z * F.y with F.z = 0, F.y = -dir[1]
          expect(tauX * expectedSign).toBeGreaterThan(0);
          sumDirY += dir[1];
        }
        expect(sumDirY).toBe(0);
      }

      // syncShips3D toggles both primary & counter plumes together
      renderer.syncShips3D({
        alpha: {
          hullClass,
          pos: { x: 0, y: 0, z: 0 },
          angle: 0,
          thrusters: {
            dorsalRoll: { isFiring: true, throttle: 0.9, health: 100, powered: true },
            ventralRoll: { isFiring: false, throttle: 0, health: 100, powered: true },
          },
        },
      });
      const synced = renderer.shipMeshes.get('alpha');
      expect(synced.rcsPods.get('dorsalRoll').plumes.every(p => p.mesh.visible)).toBe(true);
      expect(synced.rcsPods.get('ventralRoll').plumes.every(p => !p.mesh.visible)).toBe(true);
    }
  });

  it('caches cold-gas jet texture with ClampToEdge on T, no mipmaps, bright apex (v=1) and zero-alpha zero-RGB far rim (v=0)', () => {
    const t1 = getRcsGasJetBitmap();
    const t2 = getRcsGasJetBitmap();
    expect(t1).toBe(t2);
    expect(t1.isDataTexture).toBe(true);
    expect(t1.wrapS).toBe(THREE.RepeatWrapping);
    expect(t1.wrapT).toBe(THREE.ClampToEdgeWrapping);
    expect(t1.generateMipmaps).toBe(false);
    expect(t1.minFilter).toBe(THREE.LinearFilter);
    expect(t1.colorSpace).toBe(THREE.SRGBColorSpace);

    const { width, height, data } = t1.image;
    expect(width).toBe(128);
    expect(height).toBe(128);

    // Row 0 is UV.v = 0 (far open rim): strictly 0 RGBA everywhere
    for (let x = 0; x < width; x++) {
      const idx = x * 4;
      expect(data[idx]).toBe(0);
      expect(data[idx + 1]).toBe(0);
      expect(data[idx + 2]).toBe(0);
      expect(data[idx + 3]).toBe(0);
    }

    // Row height - 1 is UV.v = 1 (nozzle apex): high alpha
    let minApexAlpha = 255;
    for (let x = 0; x < width; x++) {
      const a = data[((height - 1) * width + x) * 4 + 3];
      if (a < minApexAlpha) minApexAlpha = a;
    }
    expect(minApexAlpha).toBeGreaterThan(100);
  });

  it('scales axial plume length and opacity with throttle while keeping apex anchored, and hides all plumes when RCS power is 0', () => {
    const renderer = new SpaceRenderer(createMockCanvas());
    const baseShip = {
      hullClass: 'corvette',
      pos: { x: 0, y: 0, z: 0 },
      angle: 0,
      powerMap: { rcs_thrusters: 1 },
      thrusters: {
        bowPort: { isFiring: true, throttle: 0.2, health: 100, powered: true },
        dorsalRoll: { isFiring: true, throttle: 0.2, health: 100, powered: true },
      },
    };

    const randSpy = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    try {
      renderer.syncShips3D({ alpha: baseShip });
      const mesh = renderer.shipMeshes.get('alpha');
      const bowPod = mesh.rcsPods.get('bowPort');
      const lowPos = bowPod.plume.position.clone();
      const lowScaleY = bowPod.plume.scale.y;
      const lowOpacity = bowPod.plume.material.opacity;

      renderer.syncShips3D({
        alpha: {
          ...baseShip,
          thrusters: {
            bowPort: { isFiring: true, throttle: 1.0, health: 100, powered: true },
            dorsalRoll: { isFiring: true, throttle: 1.0, health: 100, powered: true },
          },
        },
      });
      expect(bowPod.plume.position.distanceTo(lowPos)).toBeCloseTo(0, 5);
      expect(bowPod.plume.scale.y).toBeGreaterThan(lowScaleY);
      expect(bowPod.plume.material.opacity).toBeGreaterThan(lowOpacity);

      // Cut RCS power -> primary and counter plumes both hide
      renderer.syncShips3D({
        alpha: {
          ...baseShip,
          powerMap: { rcs_thrusters: 0 },
          thrusters: {
            bowPort: { isFiring: true, throttle: 1.0, health: 100, powered: true },
            dorsalRoll: { isFiring: true, throttle: 1.0, health: 100, powered: true },
          },
        },
      });
      expect(bowPod.plume.visible).toBe(false);
      for (const entry of mesh.rcsPods.get('dorsalRoll').plumes) {
        expect(entry.mesh.visible).toBe(false);
      }
    } finally {
      randSpy.mockRestore();
    }
  });

  it('draws 2D fallback RCS jets with apex at (0, 0) facing ship, expanding outward with soft gradient fade', () => {
    const canvas = createMockCanvas();
    const renderer = new SpaceRenderer(canvas);
    const ctx = createMockContext();

    renderer.drawRcsThrusterPlumes(
      ctx,
      {
        hullClass: 'corvette',
        thrusters: {
          bowPort: { isFiring: true, throttle: 1.0 },
          bowStarboard: { isFiring: true, throttle: 0.5 },
        },
      },
      'corvette'
    );

    expect(ctx.moveTo).toHaveBeenCalledWith(0, 0);
    expect(ctx.lineTo.mock.calls.length).toBeGreaterThanOrEqual(4);
    for (const [lx, ly] of ctx.lineTo.mock.calls) {
      expect(Math.abs(lx)).toBeGreaterThan(1.5);
      expect(ly).toBeGreaterThan(5);
    }
    expect(ctx.shadowBlur).toBe(0);
    expect(ctx.gradStops.some((s) => s.offset === 1 && s.color.endsWith(', 0)'))).toBe(true);

    expect(renderer.rcsMounts2d.find((m) => m.id === 'bowPort').angle).toBe(Math.PI);
    expect(renderer.rcsMounts2d.find((m) => m.id === 'bowStarboard').angle).toBe(0);
  });
});
