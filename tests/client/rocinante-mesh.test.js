/**
 * BROADSIDE HYPERION — Rocinante Corvette 3D Mesh, Zero-Texture Shader & PDC Tests
 */

import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { SpaceRenderer, MUZZLE_FLASH_POOL } from '../../public/js/renderer.js';
import {
  ROCINANTE_SCALE,
  ROCINANTE_PDC_MOUNTS,
  ROCINANTE_FIXED_RAILGUN,
  ROCINANTE_TORPEDO_TUBES,
} from '../../public/js/rocinante-spec.js';
import {
  ROCI_VERTEX_COMMON,
  ROCI_VERTEX_BEGIN,
  ROCI_FRAGMENT_COMMON,
  ROCI_FRAGMENT_COLOR,
  ROCI_FRAGMENT_ROUGHNESS,
  ROCI_FRAGMENT_METALNESS,
  ROCI_FRAGMENT_EMISSIVE,
  patchRocinanteShader,
  createRocinanteHullMaterial,
} from '../../public/js/rocinante-shader.js';
import {
  getRocinanteHullGeometry,
  buildRocinanteDriveBell,
  buildRocinantePdcs,
  buildRocinanteRailgun,
  buildRocinanteTorpedoTubes,
  sampleRocinanteSurface,
} from '../../public/js/rocinante-mesh.js';
import { WaveMotionFx } from '../../public/js/wave-motion-fx.js';

function createHeadlessCanvas(width = 1280, height = 720) {
  return {
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    getContext: () => null,
    getBoundingClientRect: () => ({ width, height, left: 0, top: 0 }),
  };
}

function countTrianglesInGeometry(geo) {
  if (!geo || !geo.attributes?.position) return 0;
  return geo.index ? geo.index.count / 3 : geo.attributes.position.count / 3;
}

function countTrianglesInObject(root) {
  let total = 0;
  root.traverse((obj) => {
    if (obj.isMesh && obj.geometry) {
      total += countTrianglesInGeometry(obj.geometry);
    }
  });
  return total;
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

describe('Rocinante 3D Mesh, Procedural Shader & PDC Integration', () => {
  it('keeps total Rocinante triangle count dramatically below STL (<= 2,500 tris across hull + drive + 6 PDCs + railgun)', () => {
    const hullGeo = getRocinanteHullGeometry();
    expect(hullGeo.attributes.aRegion).toBeDefined();
    expect(hullGeo.attributes.normal).toBeDefined();
    expect(hullGeo.attributes.uv).toBeDefined();

    const mat = createRocinanteHullMaterial('alpha');
    const driveBell = buildRocinanteDriveBell(mat, mat);
    const pdcs = buildRocinantePdcs(mat, mat, mat);
    const railgun = buildRocinanteRailgun(mat, mat, mat);

    let totalTris = countTrianglesInGeometry(hullGeo);
    totalTris += countTrianglesInObject(driveBell);
    for (const p of pdcs) totalTris += countTrianglesInObject(p.group);
    totalTris += countTrianglesInObject(railgun);

    expect(totalTris).toBeGreaterThan(350);
    expect(totalTris).toBeLessThanOrEqual(2500);
  });

  it('passes strict GLSL ES 1.00 lint, injects PBR chunks via onBeforeCompile, and uses zero textures', () => {
    const chunks = [
      ROCI_VERTEX_COMMON,
      ROCI_VERTEX_BEGIN,
      ROCI_FRAGMENT_COMMON,
      ROCI_FRAGMENT_COLOR,
      ROCI_FRAGMENT_ROUGHNESS,
      ROCI_FRAGMENT_METALNESS,
      ROCI_FRAGMENT_EMISSIVE,
    ];
    for (const src of chunks) {
      expect(src).not.toMatch(/\bin\b/);
      expect(src).not.toMatch(/\bout\b/);
      expect(src).not.toMatch(/\btanh\b/);
      expect(src).not.toMatch(/\bround\b/);
    }

    const alphaMat = createRocinanteHullMaterial('alpha');
    const omegaMat = createRocinanteHullMaterial('omega');
    for (const mat of [alphaMat, omegaMat]) {
      expect(mat.isMeshStandardMaterial).toBe(true);
      expect(mat.isRocinanteShader).toBe(true);
      expect(mat.map).toBeNull();
      expect(mat.bumpMap).toBeNull();
      expect(mat.roughnessMap).toBeNull();
      expect(mat.emissiveMap).toBeNull();
      expect(mat.customProgramCacheKey()).toBe('rocinante-hull-v1');
      // Ensure no texture uniform exists
      for (const u of Object.values(mat.userData.rociUniforms)) {
        expect(u.value?.isTexture).not.toBe(true);
      }

      const shader = {
        vertexShader: THREE.ShaderLib.standard.vertexShader,
        fragmentShader: THREE.ShaderLib.standard.fragmentShader,
        uniforms: {},
      };
      mat.onBeforeCompile(shader);
      expect(shader.uniforms.uTeamPrimary).toBe(mat.userData.rociUniforms.uTeamPrimary);
      expect(shader.uniforms.uTeamAccent).toBe(mat.userData.rociUniforms.uTeamAccent);
      expect(shader.vertexShader).toContain('attribute float aRegion;');
      expect(shader.vertexShader).toContain('vRociLocalPos = position / 1.15;');
      expect(shader.fragmentShader).toContain('uniform vec3 uTeamPrimary;');
      expect(shader.fragmentShader).toContain('uniform vec3 uTeamAccent;');
      expect(shader.fragmentShader).toContain('diffuseColor.rgb *= albedo;');
      expect(shader.fragmentShader).toContain('roughnessFactor = rociRoughness;');
      expect(shader.fragmentShader).toContain('metalnessFactor = rociMetallic;');
      expect(shader.fragmentShader).toContain('totalEmissiveRadiance += rociSelfGlow;');
    }

    const directShader = patchRocinanteShader(
      {
        vertexShader: THREE.ShaderLib.standard.vertexShader,
        fragmentShader: THREE.ShaderLib.standard.fragmentShader,
        uniforms: {},
      },
      alphaMat.userData.rociUniforms
    );
    expect(directShader.vertexShader).toContain('vRociRegion = aRegion;');
    expect(directShader.fragmentShader).toContain('rociSeamMask');

    expect(alphaMat.userData.rociUniforms.uTeamPrimary.value.getHex()).not.toBe(
      omegaMat.userData.rociUniforms.uTeamPrimary.value.getHex()
    );
  });

  it('registers mainHullMat in hullGlowMaterials and updates emissive / emissiveIntensity cleanly', () => {
    const renderer = new SpaceRenderer(createHeadlessCanvas());
    const mesh = renderer.createShipMesh3D('rocinante', 'alpha');
    const hull = mesh.hullRollGroup.children.find((c) => c.name === 'hull');
    expect(hull).toBeDefined();
    expect(hull.material.isMeshStandardMaterial).toBe(true);
    expect(hull.material.isRocinanteShader).toBe(true);

    const glowMats = mesh.userData.hullGlowMaterials;
    expect(glowMats.some((entry) => entry.mat === hull.material)).toBe(true);

    hull.material.emissive.setHex(0xf59e0b);
    hull.material.emissiveIntensity = 0.9;
    expect(hull.material.emissive.getHex()).toBe(0xf59e0b);
    expect(hull.material.emissiveIntensity).toBeCloseTo(0.9, 5);

    renderer.syncShips3D({
      alpha: {
        id: 'alpha',
        team: 'alpha',
        hullClass: 'rocinante',
        pos: { x: 0, y: 0, z: 0 },
        angle: 0,
        pitch: 0,
        rollAngle: 0,
        dampeningFactor: 1,
      },
    });
    expect(hull.material.emissive.getHex()).toBe(0xf59e0b);
    expect(hull.material.emissiveIntensity).toBeGreaterThan(0.5);
  });

  it('builds 6 PDC turret groups matching ROCINANTE_PDC_MOUNTS, tracks an incoming torpedo, and flashes on flak_burst', () => {
    const renderer = new SpaceRenderer(createHeadlessCanvas());
    const mesh = renderer.createShipMesh3D('rocinante', 'alpha');
    expect(Array.isArray(mesh.rocinantePdcs)).toBe(true);
    expect(mesh.rocinantePdcs.length).toBe(6);
    expect(mesh.rocinantePdcs.map((p) => p.id)).toEqual(ROCINANTE_PDC_MOUNTS.map((m) => m.id));

    for (const pdc of mesh.rocinantePdcs) {
      expect(pdc.group.parent).toBe(mesh.hullRollGroup);
      expect(pdc.azimuthGroup).toBeDefined();
      expect(pdc.elevGroup).toBeDefined();
      expect(pdc.barrelTipLocal).toBeInstanceOf(THREE.Vector3);
    }

    // Track an incoming enemy torpedo off the starboard-dorsal flank within 1200m
    const ships = {
      alpha: {
        id: 'alpha',
        team: 'alpha',
        hullClass: 'rocinante',
        pos: { x: 0, y: 0, z: 0 },
        angle: 0,
        pitch: 0,
        rollAngle: 0,
      },
    };
    const projectiles = [
      { id: 'torp_1', type: 'torpedo', shooterId: 'omega', pos: { x: 0, y: 400, z: 250 } },
    ];
    for (let i = 0; i < 20; i++) {
      renderer.syncShips3D(ships, { projectiles }, 0.05);
    }

    const syncedMesh = renderer.shipMeshes.get('alpha');
    const dorsalAft = syncedMesh.rocinantePdcs.find((p) => p.id === 'pdc_dorsal_aft');
    // Starboard (+Y physics) corresponds to negative azimuth rotation.z, dorsal (+Z) negative elev rotation.y
    expect(dorsalAft.azimuthGroup.rotation.z).toBeCloseTo(-Math.PI / 2, 2);
    expect(dorsalAft.elevGroup.rotation.y).toBeLessThan(-0.3);

    // Trigger flak_burst -> spawns muzzle flashes at all 6 PDC barrel tips via MUZZLE_FLASH_POOL
    const ev = { type: 'flak_burst', shipId: 'alpha', pos: { x: 0, y: 0, z: 0 }, radius: 220 };
    renderer.syncParticles3D([ev], 0.02, false, null);
    const activeFlashes = (renderer.muzzleFlashes || []).filter((s) => s.active);
    expect(activeFlashes.length).toBe(6);
    expect(renderer.muzzleFlashes.length).toBe(MUZZLE_FLASH_POOL);

    // Deduplicated across repeated frames with the same event object
    expect(renderer.spawnFlakMountMuzzleFlashes(ev)).toEqual([]);
  });

  it('keeps Corvette bow railgun fixed at rotation (0,0,0) and never activates WaveMotionFx', () => {
    const renderer = new SpaceRenderer(createHeadlessCanvas());
    const mesh = renderer.createShipMesh3D('rocinante', 'omega');
    expect(mesh.userData.fixedMainGun).toBe(true);
    expect(mesh.railgunGroup.position.x).toBeCloseTo(ROCINANTE_FIXED_RAILGUN.x, 3);
    expect(mesh.railgunGroup.position.z).toBeCloseTo(ROCINANTE_FIXED_RAILGUN.z, 3);
    expect(mesh.railgunGroup.children.length).toBeGreaterThanOrEqual(3);

    const corvetteShip = {
      id: 'omega',
      team: 'omega',
      hullClass: 'rocinante',
      pos: { x: 100, y: 0, z: 0 },
      angle: 0.4,
      pitch: 0.1,
      rollAngle: 0.2,
      weapons: {
        railgunAngle: 1.5,
        railgunPitch: 0.4,
        chargeProgress: 0.9,
        charging: true,
        mainGun: { fixed: true, waveMotion: false },
      },
    };

    expect(WaveMotionFx.isMainGunShip(corvetteShip)).toBe(false);

    const snap = {
      state: 'playing',
      tick: 5,
      events: [],
      projectiles: [],
      sector: { asteroids: [], asteroidFragments: [] },
      ships: { omega: corvetteShip },
    };
    for (let i = 0; i < 10; i++) {
      renderer.render(snap, { cameraMode: 'spectator', myShipTeam: 'omega', dt: 0.016 });
    }

    const synced = renderer.shipMeshes.get('omega');
    expect(synced.railgunGroup.rotation.x).toBe(0);
    expect(synced.railgunGroup.rotation.y).toBe(0);
    expect(synced.railgunGroup.rotation.z).toBe(0);
    expect(synced.railgunGroup.barrelTipLocal).toBeInstanceOf(THREE.Vector3);
    expect(synced.railgunGroup.barrelTipLocal.x).toBeCloseTo(
      ROCINANTE_FIXED_RAILGUN.muzzleX - ROCINANTE_FIXED_RAILGUN.x,
      6
    );
    expect(synced.railgunGroup.barrelTipLocal.x).toBeCloseTo(3.65 * ROCINANTE_SCALE, 6);
    expect(renderer.waveMotionFx).toBeFalsy();
  });

  it('builds bow cheek torpedo tube apertures at ROCINANTE_TORPEDO_TUBES with all geometry at x <= muzzleX', () => {
    const mat = createRocinanteHullMaterial('alpha');
    const torpGroup = buildRocinanteTorpedoTubes(mat, mat);
    expect(torpGroup.children).toHaveLength(ROCINANTE_TORPEDO_TUBES.tubes.length);
    torpGroup.updateMatrixWorld(true);

    for (let i = 0; i < ROCINANTE_TORPEDO_TUBES.tubes.length; i++) {
      const spec = ROCINANTE_TORPEDO_TUBES.tubes[i];
      const port = torpGroup.children[i];
      expect(port.position.x).toBeCloseTo(spec.x, 5);
      expect(port.position.y).toBeCloseTo(-spec.y, 5);
      expect(port.position.z).toBeCloseTo(spec.z, 5);
      const box = new THREE.Box3().setFromObject(port);
      expect(box.max.x).toBeLessThanOrEqual(spec.x + 1e-6);
    }
  });

  it('seats all 10 Rocinante RCS thruster nozzles < 0.15m from getRocinanteHullGeometry()', () => {
    const renderer = new SpaceRenderer(createHeadlessCanvas());
    const mesh = renderer.createShipMesh3D('rocinante', 'alpha');
    const rociGeo = getRocinanteHullGeometry();

    expect(mesh.rcsPods.size).toBe(10);
    for (const [, pod] of mesh.rcsPods.entries()) {
      for (const nozzle of pod.nozzles) {
        const x = pod.group.position.x + nozzle.position.x;
        const y = pod.group.position.y + nozzle.position.y;
        const z = pod.group.position.z + nozzle.position.z;
        expect(nearestTriangleDistance(rociGeo, x, y, z)).toBeLessThan(0.15);
      }
    }

    // Verify sampleRocinanteSurface helper returns points right on the hull
    const s = sampleRocinanteSurface([0, 0, 0], [0, 1, 0]);
    expect(nearestTriangleDistance(rociGeo, s.x, s.y, s.z)).toBeLessThan(0.05);
  });
});
