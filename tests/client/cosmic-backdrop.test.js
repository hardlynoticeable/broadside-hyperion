/**
 * BROADSIDE HYPERION — Animated Cosmic Background Tests (Headless)
 */
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

import {
  BACKDROP_DISTANCE,
  BACKDROP_BH_RADIUS,
  BACKDROP_PLANET_RADIUS,
  BACKDROP_STAR_COUNT,
  BACKDROP_STREAM_PARTICLES,
  BACKDROP_CRUST_CHUNKS,
  createBackdropPrng,
  computeBackdropBasisQuaternion,
  createTidalStreamSpec,
  sampleTidalStream,
  CosmicBackdrop,
} from '../../public/js/cosmic-backdrop.js';
import { SpaceRenderer } from '../../public/js/renderer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../../');
const backdropSourcePath = path.resolve(rootDir, 'public/js/cosmic-backdrop.js');
const EMOJI_REGEX = /\p{Extended_Pictographic}/u;

function createMockCanvas2D(width = 1280, height = 720) {
  const calls = [];
  const gradStub = { addColorStop: vi.fn() };
  const target = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    shadowBlur: 0,
    shadowColor: '',
    font: '',
    textAlign: '',
    textBaseline: '',
    save: vi.fn(() => calls.push('save')),
    restore: vi.fn(() => calls.push('restore')),
    translate: vi.fn(() => calls.push('translate')),
    rotate: vi.fn(() => calls.push('rotate')),
    scale: vi.fn(() => calls.push('scale')),
    setTransform: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    bezierCurveTo: vi.fn(() => calls.push('bezierCurveTo')),
    arc: vi.fn(() => calls.push('arc')),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    clearRect: vi.fn(),
    fillText: vi.fn(),
    strokeText: vi.fn(),
    setLineDash: vi.fn(),
    createRadialGradient: vi.fn(() => gradStub),
    createLinearGradient: vi.fn(() => gradStub),
    measureText: vi.fn(() => ({ width: 20 })),
  };
  const canvas = {
    width,
    height,
    getContext: vi.fn(() => target),
    getBoundingClientRect: vi.fn(() => ({ left: 0, top: 0, width, height, right: width, bottom: height })),
  };
  return { canvas, ctx: target, calls };
}

describe('CosmicBackdrop Pure Math Helpers', () => {
  it('createBackdropPrng produces deterministic floats in [0, 1)', () => {
    const a = createBackdropPrng(12345);
    const b = createBackdropPrng(12345);
    const c = createBackdropPrng(54321);

    const seqA = Array.from({ length: 16 }, () => a());
    const seqB = Array.from({ length: 16 }, () => b());
    const seqC = Array.from({ length: 16 }, () => c());

    expect(seqA).toEqual(seqB);
    expect(seqA).not.toEqual(seqC);
    for (const v of seqA) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('computeBackdropBasisQuaternion builds right-handed orthonormal basis mapping -Z to forwardDir', () => {
    const dirs = [
      new THREE.Vector3(0.50, 0.84, 0.22),
      new THREE.Vector3(0.05, 0.56, -0.827),
      new THREE.Vector3(0, 0, 1), // collinear with (0, 0, 1) upHint
      new THREE.Vector3(1, -2, 0.5),
    ];

    for (const dir of dirs) {
      const q = computeBackdropBasisQuaternion(dir, new THREE.Vector3(0, 0, 1));
      const fwdExpected = dir.clone().normalize();

      const mappedNegZ = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
      const mappedX = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
      const mappedY = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
      const mappedZ = new THREE.Vector3(0, 0, 1).applyQuaternion(q);

      expect(mappedNegZ.distanceTo(fwdExpected)).toBeLessThan(1e-5);
      expect(mappedX.length()).toBeCloseTo(1, 5);
      expect(mappedY.length()).toBeCloseTo(1, 5);
      expect(mappedZ.length()).toBeCloseTo(1, 5);
      expect(Math.abs(mappedX.dot(mappedY))).toBeLessThan(1e-5);
      expect(Math.abs(mappedY.dot(mappedZ))).toBeLessThan(1e-5);
      expect(Math.abs(mappedX.dot(mappedZ))).toBeLessThan(1e-5);

      // Right-handed check: X cross Y == Z
      const crossXY = new THREE.Vector3().crossVectors(mappedX, mappedY);
      expect(crossXY.distanceTo(mappedZ)).toBeLessThan(1e-5);
    }
  });

  it('createTidalStreamSpec sets valid geometry and orthonormal disk basis', () => {
    const spec = createTidalStreamSpec();
    expect(BACKDROP_PLANET_RADIUS).toBeLessThan(BACKDROP_BH_RADIUS * 0.5);
    expect(spec.joinS).toBe(0.42);
    expect(spec.rInner).toBeCloseTo(BACKDROP_BH_RADIUS * 1.18, 6);
    expect(spec.rOuter).toBeCloseTo(BACKDROP_BH_RADIUS * 4.45, 6);
    expect(spec.rJoin).toBeCloseTo(BACKDROP_BH_RADIUS * 4.05, 6);
    expect(spec.spiralTurns).toBeGreaterThanOrEqual(2.5);
    expect(spec.diskU.length()).toBeCloseTo(1, 6);
    expect(spec.diskNormal.length()).toBeCloseTo(1, 6);
    expect(spec.diskV.length()).toBeCloseTo(1, 6);
    expect(Math.abs(spec.diskU.dot(spec.diskNormal))).toBeLessThan(1e-6);
    expect(Math.abs(spec.diskU.dot(spec.diskV))).toBeLessThan(1e-6);
  });

  it('sampleTidalStream satisfies start pos, C1 continuity at joinS, monotonic inspiral, Keplerian acceleration, diskBlend, and out reuse', () => {
    const spec = createTidalStreamSpec();

    const start = sampleTidalStream(spec, 0);
    expect(start.pos.distanceTo(spec.p0)).toBeLessThan(1e-5);
    expect(start.pos.distanceTo(spec.planetPos)).toBeCloseTo(BACKDROP_PLANET_RADIUS * 1.14, 4);
    expect(start.diskBlend).toBe(0);

    // C1 continuity across joinS
    const left = sampleTidalStream(spec, spec.joinS - 1e-5);
    const right = sampleTidalStream(spec, spec.joinS + 1e-5);
    expect(left.pos.distanceTo(right.pos)).toBeLessThan(0.05);
    expect(left.tangent.dot(right.tangent)).toBeGreaterThan(0.9999);

    // Monotonic inspiral for s in [joinS, 1], monotonic heat & diskBlend, width >= 10, orthonormal frame
    let prevR = Infinity;
    let prevHeat = -Infinity;
    let prevDiskBlend = -Infinity;
    const reused = {
      pos: new THREE.Vector3(),
      tangent: new THREE.Vector3(),
      normal: new THREE.Vector3(),
      binormal: new THREE.Vector3(),
      width: 0,
      heat: 0,
      diskBlend: 0,
    };

    for (let i = 0; i <= 40; i++) {
      const s = i / 40;
      const res = sampleTidalStream(spec, s, reused);
      expect(res).toBe(reused);
      expect(Number.isFinite(res.pos.x)).toBe(true);
      expect(Number.isFinite(res.pos.y)).toBe(true);
      expect(Number.isFinite(res.pos.z)).toBe(true);
      expect(res.tangent.length()).toBeCloseTo(1, 5);
      expect(res.normal.length()).toBeCloseTo(1, 5);
      expect(res.binormal.length()).toBeCloseTo(1, 5);
      expect(Math.abs(res.tangent.dot(res.normal))).toBeLessThan(1e-5);
      expect(Math.abs(res.tangent.dot(res.binormal))).toBeLessThan(1e-5);
      expect(Math.abs(res.normal.dot(res.binormal))).toBeLessThan(1e-5);
      expect(res.width).toBeGreaterThanOrEqual(10);
      expect(res.heat).toBeGreaterThanOrEqual(prevHeat - 1e-9);
      expect(res.diskBlend).toBeGreaterThanOrEqual(prevDiskBlend - 1e-9);
      prevHeat = res.heat;
      prevDiskBlend = res.diskBlend;

      if (s >= spec.joinS) {
        const r = res.pos.distanceTo(spec.bhPos);
        expect(r).toBeLessThanOrEqual(prevR + 1e-4);
        prevR = r;
      }
    }
    expect(prevR).toBeCloseTo(spec.rInner, 3);
    expect(sampleTidalStream(spec, 1).diskBlend).toBe(1);

    // Keplerian angular acceleration across v in [0, 1]
    const angleAtV = (v) => {
      const s = spec.joinS + v * (1 - spec.joinS);
      const p = sampleTidalStream(spec, s).pos.clone().sub(spec.bhPos);
      return Math.atan2(p.dot(spec.diskV), p.dot(spec.diskU));
    };
    const unwrapDiff = (a1, a0) => {
      let d = a1 - a0;
      while (d < 0) d += Math.PI * 2;
      return d;
    };
    const dThetaEarly = unwrapDiff(angleAtV(0.1), angleAtV(0.0));
    const dThetaMid = unwrapDiff(angleAtV(0.55), angleAtV(0.45));
    const dThetaLate = unwrapDiff(angleAtV(1.0), angleAtV(0.9));
    expect(dThetaMid).toBeGreaterThan(dThetaEarly);
    expect(dThetaLate).toBeGreaterThan(dThetaMid);
  });

  it('maintains exact orbital coplanarity across planet, control points, and full tidal stream s in [0, 1]', () => {
    const spec = createTidalStreamSpec();
    expect(spec.rPlanet).toBe(290);
    expect(spec.thetaPlanet).toBe(-0.04);

    const planeOffset = (pt) => Math.abs(pt.clone().sub(spec.bhPos).dot(spec.diskNormal));
    expect(planeOffset(spec.planetPos)).toBeLessThan(1e-4);
    expect(planeOffset(spec.p0)).toBeLessThan(1e-4);
    expect(planeOffset(spec.p1)).toBeLessThan(1e-4);
    expect(planeOffset(spec.p2)).toBeLessThan(1e-4);
    expect(planeOffset(spec.p3)).toBeLessThan(1e-4);

    for (let i = 0; i <= 100; i++) {
      const s = i / 100;
      const sample = sampleTidalStream(spec, s);
      expect(planeOffset(sample.pos)).toBeLessThan(1e-4);
    }
  });

  it('exhibits monotonic radial infall and prograde orbital advance across both bridge [0, joinS] and spiral [joinS, 1]', () => {
    const spec = createTidalStreamSpec();
    const getRadiusAndUnwrappedTheta = (s, prevTheta) => {
      const rel = sampleTidalStream(spec, s).pos.clone().sub(spec.bhPos);
      const r = rel.length();
      let theta = Math.atan2(rel.dot(spec.diskV), rel.dot(spec.diskU));
      if (prevTheta !== null) {
        while (theta < prevTheta - Math.PI) theta += Math.PI * 2;
        while (theta > prevTheta + Math.PI) theta -= Math.PI * 2;
      }
      return { r, theta };
    };

    let prevR = Infinity;
    let prevTheta = null;
    for (let i = 0; i <= 100; i++) {
      const s = i / 100;
      const { r, theta } = getRadiusAndUnwrappedTheta(s, prevTheta);
      expect(r).toBeLessThanOrEqual(prevR + 1e-4);
      if (prevTheta !== null) {
        expect(theta).toBeGreaterThanOrEqual(prevTheta - 1e-5);
      }
      prevR = r;
      prevTheta = theta;
    }

    // Explicitly verify non-trivial prograde advance across bridge [0, joinS] and spiral [joinS, 1]
    const bridgeStart = getRadiusAndUnwrappedTheta(0, null);
    const bridgeEnd = getRadiusAndUnwrappedTheta(spec.joinS, bridgeStart.theta);
    expect(bridgeEnd.r).toBeLessThan(bridgeStart.r);
    expect(bridgeEnd.theta).toBeGreaterThan(bridgeStart.theta);

    const spiralEndTheta = prevTheta;
    expect(prevR).toBeLessThan(bridgeEnd.r);
    expect(spiralEndTheta).toBeGreaterThan(bridgeEnd.theta + Math.PI * 4);
  });
});

describe('CosmicBackdrop Scene & Shaders', () => {
  it('source files contain zero emojis and follow GLSL ES 1.00 rules', () => {
    const src = fs.readFileSync(backdropSourcePath, 'utf8');
    expect(EMOJI_REGEX.test(src)).toBe(false);

    const backdrop = new CosmicBackdrop({ pixelRatio: 1.5 });
    for (const mat of backdrop._shaderMaterials) {
      expect(mat.fragmentShader).toContain('precision highp float;');
      expect(mat.fragmentShader).not.toMatch(/\btanh\s*\(/);
      expect(mat.fragmentShader).not.toMatch(/\bround\s*\(/);
      expect(mat.fragmentShader).not.toMatch(/\btexture\s*\(/);
      expect(mat.vertexShader).not.toMatch(/^\s*(in|out)\s+/m);
      expect(mat.fragmentShader).not.toMatch(/^\s*(in|out)\s+/m);

      for (const shaderSrc of [mat.vertexShader, mat.fragmentShader]) {
        expect(shaderSrc).not.toMatch(/pow\s*\(\s*\(r\s*-/);
        expect(shaderSrc).not.toMatch(/pow\s*\(\s*1\.0\s*-\s*max\s*\(/);
        expect(shaderSrc).not.toMatch(/pow\s*\(\s*max\s*\(\s*0\.0\s*,/);
        for (const match of shaderSrc.matchAll(/\bpow\s*\(([^;]+)\)/g)) {
          const argStr = match[1];
          const hasPositiveFloor =
            argStr.startsWith('max(1e-4,') ||
            (argStr.startsWith('clamp(') && /,\s*1e-4\s*,/.test(argStr));
          expect(hasPositiveFloor).toBe(true);
        }
      }
    }

    expect(backdrop.photonHalo.material.fragmentShader).not.toMatch(/pow\s*\(\s*\(r\s*-/);
    expect(backdrop.deepStars.material.depthTest).toBe(true);
    expect(backdrop.skyDome.material.depthWrite).toBe(false);
    expect(backdrop.crustChunks.material.vertexShader).toContain('#ifdef USE_INSTANCING');
    backdrop.dispose();
  });

  it('builds complete isolated scene hierarchy and transforms planet -X toward black hole', () => {
    const backdrop = new CosmicBackdrop({ pixelRatio: 2 });

    expect(backdrop.scene).toBeInstanceOf(THREE.Scene);
    expect(backdrop.camera).toBeInstanceOf(THREE.PerspectiveCamera);
    expect(backdrop.camera.position.length()).toBe(0);
    expect(backdrop.root.name).toBe('cosmicBackdropRoot');

    expect(backdrop.skyDome.isMesh).toBe(true);
    expect(backdrop.deepStars.isPoints).toBe(true);
    expect(backdrop.deepStars.geometry.attributes.position.count).toBe(BACKDROP_STAR_COUNT);

    expect(backdrop.phenomenonGroup.position.z).toBe(-BACKDROP_DISTANCE);
    expect(backdrop.eventHorizon.isMesh).toBe(true);
    expect(backdrop.accretionDisk.isMesh).toBe(true);
    expect(backdrop.polarJets).toHaveLength(2);
    expect(backdrop.photonHalo.isMesh).toBe(true);
    expect(backdrop.planetSurface.isMesh).toBe(true);
    expect(backdrop.planetAtmosphere.isMesh).toBe(true);
    expect(backdrop.outerTidalTail.isMesh).toBe(true);
    expect(backdrop.tidalStreamMesh.isMesh).toBe(true);
    expect(backdrop.tidalParticles.isPoints).toBe(true);
    expect(backdrop.tidalParticles.geometry.attributes.position.count).toBe(BACKDROP_STREAM_PARTICLES);

    expect(backdrop.crustChunks).toBeInstanceOf(THREE.InstancedMesh);
    expect(backdrop.crustChunks.count).toBe(BACKDROP_CRUST_CHUNKS);
    expect(backdrop.crustChunks.geometry.getAttribute('aChunkHeat')).toBeInstanceOf(THREE.InstancedBufferAttribute);

    // Local -X on planetGroup points along spec.toBH
    const planetNegX = new THREE.Vector3(-1, 0, 0).applyQuaternion(backdrop.planetGroup.quaternion);
    expect(planetNegX.distanceTo(backdrop.spec.toBH)).toBeLessThan(1e-5);

    backdrop.dispose();
  });

  it('update(dt) advances time/uniforms/chunks and clamps invalid dt', () => {
    const backdrop = new CosmicBackdrop();
    const initialMat = new THREE.Matrix4();
    backdrop.crustChunks.getMatrixAt(0, initialMat);

    backdrop.update(0.05);
    expect(backdrop.time).toBeCloseTo(0.05, 6);
    expect(backdrop.accretionDisk.material.uniforms.uTime.value).toBeCloseTo(0.05, 6);

    const nextMat = new THREE.Matrix4();
    backdrop.crustChunks.getMatrixAt(0, nextMat);
    expect(nextMat.equals(initialMat)).toBe(false);

    // Bad dt clamping
    backdrop.update(NaN);
    expect(backdrop.time).toBeCloseTo(0.05, 6);
    backdrop.update(-2.0);
    expect(backdrop.time).toBeCloseTo(0.05, 6);
    backdrop.update(Infinity);
    expect(backdrop.time).toBeCloseTo(0.05, 6);
    backdrop.update(5.0);
    expect(backdrop.time).toBeCloseTo(0.15, 6);

    backdrop.dispose();
  });

  it('setViewMode aligns phenomenon direction for horizon and spectator views', () => {
    const backdrop = new CosmicBackdrop();

    backdrop.setViewMode('spectator');
    expect(backdrop.viewMode).toBe('spectator');
    expect(backdrop.intensity).toBeCloseTo(0.78, 5);
    const specDir = new THREE.Vector3(0, 0, -1).applyQuaternion(backdrop.root.quaternion);
    const targetSpec = new THREE.Vector3(0, 0.5, -0.866).normalize();
    expect(specDir.dot(targetSpec)).toBeGreaterThan(0.92);

    backdrop.setViewMode('horizon');
    expect(backdrop.viewMode).toBe('horizon');
    expect(backdrop.intensity).toBeCloseTo(1.0, 5);
    const horDir = new THREE.Vector3(0, 0, -1).applyQuaternion(backdrop.root.quaternion);
    expect(horDir.z).toBeGreaterThanOrEqual(0.1);
    expect(horDir.z).toBeLessThanOrEqual(0.4);

    backdrop.dispose();
  });

  it('syncCamera, setPixelRatio, setVisible, and dispose behave safely', () => {
    const backdrop = new CosmicBackdrop();
    const srcCam = new THREE.PerspectiveCamera(62, 2.0, 10, 5000);
    srcCam.position.set(999, -500, 250);
    srcCam.quaternion.setFromEuler(new THREE.Euler(0.2, 0.4, -0.1));

    backdrop.syncCamera(srcCam);
    expect(backdrop.camera.position.length()).toBeGreaterThan(0);
    expect(backdrop.camera.position.length()).toBeLessThan(285);
    expect(backdrop.skyAnchor.position.distanceTo(backdrop.camera.position)).toBeLessThan(1e-6);
    expect(backdrop.camera.quaternion.angleTo(srcCam.quaternion)).toBeLessThan(1e-6);
    expect(backdrop.camera.fov).toBe(62);
    expect(backdrop.camera.aspect).toBe(2.0);

    backdrop.setPixelRatio(5);
    expect(backdrop.pixelRatio).toBe(3);
    expect(backdrop.deepStars.material.uniforms.uPixelRatio.value).toBe(3);

    backdrop.setVisible(false);
    expect(backdrop.visible).toBe(false);
    expect(backdrop.root.visible).toBe(false);
    expect(backdrop.skyAnchor.visible).toBe(false);

    const chunkDisposeSpy = vi.spyOn(backdrop.crustChunks, 'dispose');
    backdrop.dispose();
    expect(chunkDisposeSpy).toHaveBeenCalledTimes(1);
    expect(backdrop._disposed).toBe(true);
    expect(backdrop.scene.children).toHaveLength(0);
    // Safe idempotent dispose & update after dispose
    expect(() => backdrop.dispose()).not.toThrow();
    expect(() => backdrop.update(0.016)).not.toThrow();
  });

  it('syncCamera handles spectator lateral pan, zoom, dynamic lensing/halo, and extreme coordinate clamping', () => {
    const backdrop = new CosmicBackdrop();
    backdrop.setViewMode('spectator');

    const srcCam = new THREE.PerspectiveCamera(50, 16 / 9, 1, 20000);
    srcCam.position.set(-2000, -1975, 3420);
    backdrop.syncCamera(srcCam);
    const leftX = backdrop.camera.position.x;
    const leftBhDir = backdrop.skyDome.material.uniforms.uBhDir.value.clone();
    const leftStarBhDir = backdrop.deepStars.material.uniforms.uBhDir.value.clone();
    const leftHaloQuat = backdrop.photonHalo.quaternion.clone();
    expect(backdrop.skyAnchor.position.distanceTo(backdrop.camera.position)).toBeLessThan(1e-6);
    expect(leftBhDir.distanceTo(leftStarBhDir)).toBeLessThan(1e-6);

    srcCam.position.set(2000, -1975, 3420);
    backdrop.syncCamera(srcCam);
    const rightX = backdrop.camera.position.x;
    const rightBhDir = backdrop.skyDome.material.uniforms.uBhDir.value.clone();
    const rightHaloQuat = backdrop.photonHalo.quaternion.clone();
    expect(rightX - leftX).toBeGreaterThan(50);
    expect(backdrop.skyAnchor.position.distanceTo(backdrop.camera.position)).toBeLessThan(1e-6);
    expect(rightBhDir.distanceTo(leftBhDir)).toBeGreaterThan(1e-3);
    expect(rightHaloQuat.angleTo(leftHaloQuat)).toBeGreaterThan(1e-3);

    // Spectator zoom moves backdrop.camera.position closer to phenomenonGroup
    const phenomWorldPos = new THREE.Vector3();
    backdrop.phenomenonGroup.getWorldPosition(phenomWorldPos);

    srcCam.position.set(0, -1975, 3420);
    backdrop.syncCamera(srcCam);
    const neutralDist = backdrop.camera.position.distanceTo(phenomWorldPos);

    srcCam.position.set(0, -987, 1710);
    backdrop.syncCamera(srcCam);
    const zoomedDist = backdrop.camera.position.distanceTo(phenomWorldPos);
    expect(zoomedDist).toBeLessThan(neutralDist);

    // Extreme camera coordinates remain smoothly bounded < 285
    srcCam.position.set(1e6, -1e6, 1e6);
    backdrop.syncCamera(srcCam);
    expect(backdrop.camera.position.length()).toBeLessThan(285);

    backdrop.dispose();
  });

  it('aligns planet local +Y to diskNormal, -X to toBH, and keeps outerTidalTail coplanar in local XZ trailing retrograde', () => {
    const backdrop = new CosmicBackdrop();
    const planetPosY = new THREE.Vector3(0, 1, 0).applyQuaternion(backdrop.planetGroup.quaternion);
    const planetNegX = new THREE.Vector3(-1, 0, 0).applyQuaternion(backdrop.planetGroup.quaternion);
    expect(planetPosY.distanceTo(backdrop.spec.diskNormal)).toBeLessThan(1e-5);
    expect(planetNegX.distanceTo(backdrop.spec.toBH)).toBeLessThan(1e-5);

    const posAttr = backdrop.outerTidalTail.geometry.getAttribute('position');
    let maxAbsY = 0;
    let minZ = Infinity;
    for (let i = 0; i < posAttr.count; i++) {
      maxAbsY = Math.max(maxAbsY, Math.abs(posAttr.getY(i)));
      minZ = Math.min(minZ, posAttr.getZ(i));
    }
    expect(maxAbsY).toBeLessThanOrEqual(4);
    expect(minZ).toBeLessThan(-30);

    backdrop.dispose();
  });

  it('tracks planetOrbitalWake, flares polarJets outward, and dynamically updates accretionDisk uCamDirLocal and photonHalo uViewElev in syncCamera', () => {
    const backdrop = new CosmicBackdrop();

    expect(backdrop.planetOrbitalWake.isMesh).toBe(true);
    expect(backdrop.planetOrbitalWake.parent).toBe(backdrop.blackHoleGroup);
    expect(backdrop._shaderMaterials).toContain(backdrop.planetOrbitalWake.material);
    expect(backdrop._disposables).toContain(backdrop.planetOrbitalWake.material);
    expect(backdrop._disposables).toContain(backdrop.planetOrbitalWake.geometry);

    for (const jet of backdrop.polarJets) {
      expect(jet.geometry.parameters.radiusTop).toBeGreaterThan(jet.geometry.parameters.radiusBottom);
    }

    const srcCam = new THREE.PerspectiveCamera(50, 16 / 9, 1, 20000);
    backdrop.setViewMode('spectator');
    srcCam.position.set(-1500, -1975, 3420);
    backdrop.syncCamera(srcCam);
    const camDir1 = backdrop.accretionDisk.material.uniforms.uCamDirLocal.value.clone();
    const viewElev1 = backdrop.photonHalo.material.uniforms.uViewElev.value;

    srcCam.position.set(1800, 1400, 1200);
    backdrop.syncCamera(srcCam);
    const camDir2 = backdrop.accretionDisk.material.uniforms.uCamDirLocal.value.clone();
    const viewElev2 = backdrop.photonHalo.material.uniforms.uViewElev.value;

    expect(camDir1.length()).toBeCloseTo(1, 5);
    expect(camDir2.length()).toBeCloseTo(1, 5);
    expect(camDir1.distanceTo(camDir2)).toBeGreaterThan(1e-2);
    // The 10x-scaled phenomenon (BACKDROP_PHENOMENON_SCALE) sits ~1.5x farther away, so the same
    // parallax swings the halo view elevation less (~0.0067 here, was > 0.01 at 1x).
    expect(Math.abs(viewElev1 - viewElev2)).toBeGreaterThan(3e-3);

    backdrop.dispose();
  });
});

describe('SpaceRenderer Integration with CosmicBackdrop', () => {
  it('initializes cosmicBackdrop without polluting renderer.scene.children', () => {
    const renderer = new SpaceRenderer(null);
    expect(renderer.cosmicBackdrop).toBeInstanceOf(CosmicBackdrop);

    const hasBackdropNode = renderer.scene.children.some(
      (c) => c === renderer.cosmicBackdrop.root || c.name === 'cosmicBackdropRoot',
    );
    expect(hasBackdropNode).toBe(false);
    // 3 base scene lights (ambient, dir, rim) + 4 permanently mounted pooled explosion PointLights
    expect(renderer.scene.children.filter((c) => c.isLight).length).toBe(7);
  });

  it('updates viewMode, slowMo dilation, and hyperspace visibility during render()', () => {
    const { canvas } = createMockCanvas2D();
    const renderer = new SpaceRenderer(canvas);

    const snap = {
      state: 'playing',
      tick: 10,
      slowMoActive: false,
      sector: { asteroids: [], gravityWells: [], ionNebulae: [] },
      ships: {
        alpha: {
          team: 'alpha',
          pos: { x: 0, y: 0, z: 0 },
          vel: { x: 0, y: 0, z: 0 },
          angle: 0,
          pitch: 0,
          rollAngle: 0,
          hull: 100,
          maxHull: 100,
          hyperspace: { state: 'ready', jumpTimer: 0 },
        },
      },
      projectiles: [],
      events: [],
    };

    renderer.render(snap, { cameraMode: 'helm_pov', myShipTeam: 'alpha', dt: 0.04 });
    expect(renderer.cosmicBackdrop.viewMode).toBe('horizon');
    expect(renderer.cosmicBackdrop.visible).toBe(true);
    expect(renderer.cosmicBackdrop.time).toBeCloseTo(0.04, 6);

    // Slow-mo dilation (0.25x) and spectator mode
    renderer.render({ ...snap, tick: 11, slowMoActive: true }, { cameraMode: 'spectator', dt: 0.04 });
    expect(renderer.cosmicBackdrop.viewMode).toBe('spectator');
    expect(renderer.cosmicBackdrop.time).toBeCloseTo(0.05, 6);

    // Hyperspace jumping hides backdrop for non-spectator
    snap.ships.alpha.hyperspace = { state: 'jumping', jumpTimer: 0.5 };
    renderer.render({ ...snap, tick: 12 }, { cameraMode: 'helm_pov', myShipTeam: 'alpha', dt: 0.02 });
    expect(renderer.cosmicBackdrop.visible).toBe(false);

    // Exiting hyperspace restores backdrop visibility
    snap.ships.alpha.hyperspace = { state: 'ready', jumpTimer: 0 };
    renderer.render({ ...snap, tick: 13 }, { cameraMode: 'helm_pov', myShipTeam: 'alpha', dt: 0.02 });
    expect(renderer.cosmicBackdrop.visible).toBe(true);
  });

  it('keeps cosmicBackdrop.time advancing across repeated lobby renders (clearEffects3D)', () => {
    const { canvas } = createMockCanvas2D();
    const renderer = new SpaceRenderer(canvas);

    const lobbySnap = {
      state: 'lobby',
      tick: 0,
      sector: {},
      ships: {},
      projectiles: [],
      events: [],
    };

    renderer.render(lobbySnap, { dt: 0.05 });
    const t1 = renderer.cosmicBackdrop.time;
    expect(t1).toBeCloseTo(0.05, 6);

    renderer.render(lobbySnap, { dt: 0.05 });
    const t2 = renderer.cosmicBackdrop.time;
    expect(t2).toBeCloseTo(0.10, 6);
    expect(renderer.cosmicBackdrop.visible).toBe(true);
    expect(renderer.cosmicBackdrop._disposed).toBe(false);
  });

  it('renderSceneWithBackdrop3D executes two-pass order and restores autoClear even on throw', () => {
    const renderer = new SpaceRenderer(null);
    const callOrder = [];
    const mockWebGL = {
      autoClear: true,
      clear: vi.fn((c, d, s) => callOrder.push(['clear', c, d, s])),
      clearDepth: vi.fn(() => callOrder.push(['clearDepth'])),
      render: vi.fn((scene) => {
        if (scene === renderer.cosmicBackdrop.scene) {
          callOrder.push(['renderBackdrop']);
        } else if (scene === renderer.scene) {
          callOrder.push(['renderMain']);
        }
      }),
    };
    renderer.webglRenderer = mockWebGL;

    const cam = new THREE.PerspectiveCamera(50, 1.5, 1, 10000);
    cam.position.set(100, 200, 300);

    renderer.renderSceneWithBackdrop3D(cam);
    expect(callOrder).toEqual([
      ['clear', true, true, true],
      ['renderBackdrop'],
      ['clearDepth'],
      ['renderMain'],
    ]);
    expect(mockWebGL.autoClear).toBe(true);

    // Restore autoClear even if render throws
    mockWebGL.autoClear = true;
    mockWebGL.render.mockImplementationOnce(() => {
      throw new Error('simulated WebGL failure');
    });
    expect(() => renderer.renderSceneWithBackdrop3D(cam)).toThrow('simulated WebGL failure');
    expect(mockWebGL.autoClear).toBe(true);
  });

  it('renderSceneWithBackdrop3D temporarily hides renderer.starfield3d during main pass and restores on success and exception', () => {
    const renderer = new SpaceRenderer(null);
    expect(renderer.starfield3d).toBeTruthy();
    renderer.starfield3d.visible = true;

    let observedStarfieldInMainPass = null;
    const mockWebGL = {
      autoClear: true,
      clear: vi.fn(),
      clearDepth: vi.fn(),
      render: vi.fn((scene) => {
        if (scene === renderer.scene) {
          observedStarfieldInMainPass = renderer.starfield3d.visible;
        }
      }),
    };
    renderer.webglRenderer = mockWebGL;

    const cam = new THREE.PerspectiveCamera(50, 1.5, 1, 10000);
    renderer.renderSceneWithBackdrop3D(cam);
    expect(observedStarfieldInMainPass).toBe(false);
    expect(renderer.starfield3d.visible).toBe(true);

    // Also restore if main render throws
    renderer.starfield3d.visible = true;
    mockWebGL.render.mockImplementation((scene) => {
      if (scene === renderer.scene) {
        expect(renderer.starfield3d.visible).toBe(false);
        throw new Error('main render failure');
      }
    });
    expect(() => renderer.renderSceneWithBackdrop3D(cam)).toThrow('main render failure');
    expect(renderer.starfield3d.visible).toBe(true);
  });

  it('renderMultiAnglePips3D forces horizon mode for PiPs and restores spectator mode in finally', () => {
    const { canvas } = createMockCanvas2D();
    const renderer = new SpaceRenderer(canvas);
    const mockWebGL = {
      autoClear: true,
      setScissorTest: vi.fn(),
      setViewport: vi.fn(),
      setScissor: vi.fn(),
      clear: vi.fn(),
      clearDepth: vi.fn(),
      render: vi.fn(),
    };
    renderer.webglRenderer = mockWebGL;
    renderer.cosmicBackdrop.setViewMode('spectator');

    const observedModes = [];
    mockWebGL.render.mockImplementation((scene) => {
      if (scene === renderer.cosmicBackdrop.scene) {
        observedModes.push(renderer.cosmicBackdrop.viewMode);
      }
    });

    const pipSlot = {
      view: 'dorsal',
      el: {
        getBoundingClientRect: () => ({ left: 10, top: 10, width: 120, height: 90, right: 130, bottom: 100 }),
      },
    };
    const myShip = { team: 'alpha', pos: { x: 0, y: 0, z: 0 }, angle: 0, pitch: 0, rollAngle: 0 };

    renderer.renderMultiAnglePips3D([pipSlot], myShip);
    expect(observedModes).toEqual(['horizon']);
    expect(renderer.cosmicBackdrop.viewMode).toBe('spectator');
  });

  it('renderFallback2D draws cosmic backdrop cleanly without ctx.ellipse', () => {
    const { canvas, ctx, calls } = createMockCanvas2D();
    expect(ctx.ellipse).toBeUndefined();

    const renderer = new SpaceRenderer(canvas);
    const snap = {
      state: 'playing',
      tick: 5,
      sector: { asteroids: [], gravityWells: [], ionNebulae: [] },
      ships: {
        alpha: {
          team: 'alpha',
          pos: { x: 0, y: 0, z: 0 },
          vel: { x: 0, y: 0, z: 0 },
          angle: 0,
          pitch: 0,
          rollAngle: 0,
          hull: 100,
          maxHull: 100,
          hyperspace: { state: 'ready' },
        },
      },
      projectiles: [],
      events: [],
    };

    expect(() => renderer.render(snap, { cameraMode: 'helm_pov', myShipTeam: 'alpha', dt: 0.016 })).not.toThrow();
    expect(calls).toContain('bezierCurveTo');
    expect(calls).toContain('arc');
  });
});
