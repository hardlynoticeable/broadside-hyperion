/**
 * BROADSIDE HYPERION — Slice 3b: Merged Geometry, InstancedMesh & 20 Hz WebGLRenderTarget PiPs
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as THREE from 'three';
import {
  SpaceRenderer,
  PIP_REFRESH_INTERVAL_MS,
  PIP_TARGET_WIDTH,
  PIP_TARGET_HEIGHT,
} from '../../public/js/renderer.js';
import {
  buildGalacticaTurrets,
  applyGalacticaTurretPoses,
} from '../../public/js/galactica-mesh.js';

function makeHeadlessCanvas() {
  return {
    width: 1280,
    height: 720,
    clientWidth: 1280,
    clientHeight: 720,
    getContext: () => null,
    getBoundingClientRect: () => ({ width: 1280, height: 720, left: 0, top: 0 }),
  };
}

function makeRenderer() {
  return new SpaceRenderer(makeHeadlessCanvas());
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Slice 3b.1: Static asteroid sub-parts merged geometry', () => {
  it('merges boulders + ridge studs into the root mesh and reduces per-asteroid mesh count to <= 4', () => {
    const renderer = makeRenderer();
    const ast1 = {
      id: 'ast_merged_1',
      shapeSeed: 42,
      pos: { x: 100, y: -50, z: 10 },
      radius: 90,
      oreVeins: [
        { type: 'gold', angle: 0.4, depth: 0.55 },
        { type: 'plasma_crystal', angle: 2.1, depth: 0.6 },
      ],
    };
    const ast2 = {
      id: 'ast_merged_2',
      shapeSeed: 99,
      pos: { x: -200, y: 80, z: 0 },
      radius: 110,
      oreVeins: [
        { type: 'gold', angle: 1.0, depth: 0.5 },
        { type: 'plasma_crystal', angle: 2.5, depth: 0.65 },
        { type: 'titanium', angle: 4.1, depth: 0.7 },
      ],
    };

    renderer.syncAsteroids3D([ast1, ast2], 0.016);

    for (const ast of [ast1, ast2]) {
      const root = renderer.asteroidMeshes.get(ast.id);
      expect(root).toBeDefined();
      expect(root.isMesh).toBe(true);
      expect(root.geometry.attributes.position).toBeDefined();
      expect(root.geometry.attributes.normal).toBeDefined();
      expect(root.geometry.attributes.uv).toBeDefined();

      let meshCount = 0;
      root.traverse((obj) => {
        if (obj.isMesh) meshCount++;
      });
      expect(meshCount).toBeLessThanOrEqual(4);
    }

    // Shared fissure material is reused across asteroids (never re-allocated per asteroid)
    const fissure1 = renderer.asteroidMeshes.get('ast_merged_1').children.find((c) => c.name === 'oreFissures');
    const fissure2 = renderer.asteroidMeshes.get('ast_merged_2').children.find((c) => c.name === 'oreFissures');
    expect(fissure1).toBeDefined();
    expect(fissure2).toBeDefined();
    expect(fissure1.material).toBe(fissure2.material);

    // Shared crystal material per ore type on ast1
    const gold1 = renderer.asteroidMeshes.get('ast_merged_1').children.find((c) => c.name === 'oreCrystals_gold');
    expect(gold1).toBeDefined();
    expect(gold1.material).toBe(renderer._getAsteroidOreCrystalMaterial('gold'));
  });
});

describe('Slice 3b.2: Rock bits & debris chunks InstancedMesh', () => {
  it('renders rock bits and debris-field chunks via InstancedMesh while keeping debrisMeshes carriers off-scene', () => {
    const renderer = makeRenderer();
    renderer.syncDebrisAndMines3D({
      debrisChunks: [
        { id: 'field_1', pos: { x: 20, y: 30, z: 0 }, radius: 14 },
        { id: 'field_2', pos: { x: -40, y: 10, z: 5 }, radius: 18 },
      ],
      dynamicDebrisChunks: [
        { id: 'rock_1', kind: 'rock', pos: { x: 5, y: 6, z: 7 }, radius: 10, ttl: 20 },
        { id: 'rock_fade', kind: 'rock', pos: { x: 0, y: 0, z: 0 }, radius: 10, ttl: 0.75 },
      ],
    }, {}, 0.016);

    // Carriers remain tracked on debrisMeshes, NOT added directly to scene
    expect(renderer.debrisMeshes.has('field_1')).toBe(true);
    expect(renderer.debrisMeshes.has('rock_1')).toBe(true);
    expect(renderer.scene.children).not.toContain(renderer.debrisMeshes.get('field_1'));
    expect(renderer.scene.children).not.toContain(renderer.debrisMeshes.get('rock_1'));

    // InstancedMeshes exist on scene with exact instance counts
    expect(renderer._rockBitInstancedMesh?.isInstancedMesh).toBe(true);
    expect(renderer._rockBitInstancedMesh.count).toBe(2);
    expect(renderer._rockBitInstancedMesh.instanceColor).toBeDefined();
    expect(renderer.scene.children).toContain(renderer._rockBitInstancedMesh);

    expect(renderer._debrisGirderInstanced?.isInstancedMesh).toBe(true);
    expect(renderer._debrisArmorInstanced?.isInstancedMesh).toBe(true);
    expect(renderer._debrisStrutInstanced?.isInstancedMesh).toBe(true);
    expect(renderer._debrisGirderInstanced.count).toBe(2);
    expect(renderer._debrisArmorInstanced.count).toBe(2);
    expect(renderer._debrisStrutInstanced.count).toBe(2);
    expect(renderer.scene.children).toContain(renderer._debrisGirderInstanced);

    // TTL fade still shrinks rock bit carrier
    expect(renderer.debrisMeshes.get('rock_fade').scale.x).toBeCloseTo(0.5, 5);

    // clearEffects3D resets counts to 0
    renderer.clearEffects3D();
    expect(renderer._rockBitInstancedMesh.count).toBe(0);
    expect(renderer._debrisGirderInstanced.count).toBe(0);
    expect(renderer._debrisArmorInstanced.count).toBe(0);
    expect(renderer._debrisStrutInstanced.count).toBe(0);

    // dispose cleans up
    renderer.dispose();
    expect(renderer._rockBitInstancedMesh).toBeNull();
    expect(renderer._debrisGirderInstanced).toBeNull();
  });
});

describe('Slice 3b.3: Particles InstancedMesh', () => {
  it('syncs sparks to _sparkInstancedMesh with lightweight Object3D entries off-scene', () => {
    const renderer = makeRenderer();
    renderer.syncParticles3D([{ type: 'torpedo_hit', pos: { x: 10, y: 20, z: 30 } }], 0.016, false, null);

    expect(renderer.particles3D.length).toBeGreaterThan(0);
    for (const p of renderer.particles3D) {
      expect(p.mesh.isObject3D).toBe(true);
      expect(p.mesh.material).toBeDefined();
      expect(p.mesh.material.color.isColor).toBe(true);
      expect(renderer.scene.children).not.toContain(p.mesh);
    }

    const inst = renderer._sparkInstancedMesh;
    expect(inst?.isInstancedMesh).toBe(true);
    expect(inst.geometry).toBe(renderer._getSparkGeometries().octa);
    expect(inst.material.blending).toBe(THREE.AdditiveBlending);
    expect(inst.count).toBe(renderer.particles3D.length);
    expect(inst.instanceColor).toBeDefined();
    expect(renderer.scene.children).toContain(inst);

    renderer.clearEffects3D();
    expect(renderer.particles3D.length).toBe(0);
    expect(inst.count).toBe(0);
  });
});

describe('Slice 3b.4: Galactica 36 turrets InstancedMesh', () => {
  it('creates <= 6 InstancedMeshes with instanced: true while preserving 36 turret entries and pose updates', () => {
    const matA = new THREE.MeshStandardMaterial();
    const matB = new THREE.MeshStandardMaterial();
    const matC = new THREE.MeshBasicMaterial();

    const turrets = buildGalacticaTurrets(matA, matB, matC, { instanced: true });
    expect(Object.keys(turrets)).toHaveLength(36);
    expect(turrets._instancedGroup).toBeDefined();

    let instCount = 0;
    turrets._instancedGroup.traverse((o) => {
      if (o.isInstancedMesh) instCount++;
    });
    expect(instCount).toBeGreaterThanOrEqual(4);
    expect(instCount).toBeLessThanOrEqual(6);

    // Individual turret hierarchies contain 0 Mesh children
    for (const t of Object.values(turrets)) {
      let childMeshes = 0;
      t.group.traverse((o) => { if (o.isMesh) childMeshes++; });
      expect(childMeshes).toBe(0);
    }

    // Pose updates propagate to InstancedMesh matrices
    const before = new THREE.Matrix4();
    const after = new THREE.Matrix4();
    const foreHeavyInst = turrets._instancedMeshes.fore_heavy.barrel;
    const foreIdx = turrets._instancedRecords.laser_fore_dp.index;
    foreHeavyInst.getMatrixAt(foreIdx, before);

    applyGalacticaTurretPoses(turrets, [{ id: 'laser_fore_dp', yaw: 0.45, elev: 0.3 }]);
    expect(turrets.laser_fore_dp.azimuthGroup.rotation.z).toBeCloseTo(-0.45, 5);
    expect(turrets.laser_fore_dp.elevGroup.rotation.y).toBeCloseTo(-0.3, 5);
    foreHeavyInst.getMatrixAt(foreIdx, after);
    expect(after.elements).not.toEqual(before.elements);

    // SpaceRenderer builds battlestar with instanced turrets on hullRollGroup
    const renderer = makeRenderer();
    const ship = renderer.createShipMesh3D('battlestar', 'alpha');
    expect(ship.galacticaTurrets._instancedGroup).toBeDefined();
    expect(ship.hullRollGroup.children).toContain(ship.galacticaTurrets._instancedGroup);
  });
});

describe('Slice 3b.5: 20 Hz WebGLRenderTarget PiPs', () => {
  it('uses 256x192 WebGLRenderTarget per view, throttles refreshes to 20 Hz, reuses _skyCubeRT, and never calls copyPipToMirror', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);

    const renderer = makeRenderer();
    const renderCalls = [];
    const gl = {
      autoClear: true,
      _rt: null,
      setRenderTarget: vi.fn((rt) => { gl._rt = rt; }),
      getRenderTarget: vi.fn(() => gl._rt),
      setScissorTest: vi.fn(),
      setViewport: vi.fn(),
      setScissor: vi.fn(),
      setClearColor: vi.fn(),
      clear: vi.fn(),
      clearDepth: vi.fn(),
      render: vi.fn((scene) => {
        renderCalls.push({ rt: gl._rt, scene, bg: scene?.background ?? null });
      }),
    };
    renderer.webglRenderer = gl;
    const skyCubeTex = { isCubeTexture: true };
    renderer.cosmicBackdrop._skyCubeRT = { texture: skyCubeTex };

    const copySpy = vi.spyOn(SpaceRenderer, 'copyPipToMirror');

    const slotDorsal = {
      view: 'dorsal',
      el: {
        classList: { contains: () => false },
        getBoundingClientRect: () => ({ left: 100, right: 240, top: 20, bottom: 110, width: 140, height: 90 }),
      },
    };
    const slotSide = {
      view: 'side',
      el: {
        classList: { contains: () => true },
        getBoundingClientRect: () => ({ left: 250, right: 658, top: 20, bottom: 282, width: 408, height: 262 }),
      },
    };
    const myShip = { team: 'alpha', pos: { x: 0, y: 0, z: 0 }, angle: 0 };

    // Frame 1 (t = 1000ms): both PiP render targets refresh once, then blit once each
    renderer.renderMultiAnglePips3D([slotDorsal, slotSide], myShip);
    expect(copySpy).not.toHaveBeenCalled();

    const dorsalRT = renderer._pipTargets.get('dorsal').rt;
    const sideRT = renderer._pipTargets.get('side').rt;
    expect(dorsalRT.isWebGLRenderTarget).toBe(true);
    expect(dorsalRT.width).toBe(PIP_TARGET_WIDTH);
    expect(dorsalRT.height).toBe(PIP_TARGET_HEIGHT);
    expect(sideRT.width).toBe(256);
    expect(sideRT.height).toBe(192);

    const sceneRenders1 = renderCalls.filter((c) => c.scene === renderer.scene);
    const blitRenders1 = renderCalls.filter((c) => c.scene === renderer._pipBlitScene);
    expect(sceneRenders1).toHaveLength(2);
    expect(sceneRenders1[0].bg).toBe(skyCubeTex); // Reused sky cube, no backdrop.scene render
    expect(renderCalls.some((c) => c.scene === renderer.cosmicBackdrop.scene)).toBe(false);
    expect(blitRenders1).toHaveLength(2);
    expect(renderer.scene.background).toBeNull(); // Restored cleanly

    // Frame 2 (t = 1016ms, < 50ms): throttled — skips scene render, still blits cached textures
    renderCalls.length = 0;
    vi.advanceTimersByTime(16);
    renderer.renderMultiAnglePips3D([slotDorsal, slotSide], myShip);
    expect(renderCalls.filter((c) => c.scene === renderer.scene)).toHaveLength(0);
    expect(renderCalls.filter((c) => c.scene === renderer._pipBlitScene)).toHaveLength(2);

    // Frame 3 (t = 1055ms, >= PIP_REFRESH_INTERVAL_MS = 50ms): refreshes both targets again
    renderCalls.length = 0;
    vi.advanceTimersByTime(PIP_REFRESH_INTERVAL_MS - 10);
    renderer.renderMultiAnglePips3D([slotDorsal, slotSide], myShip);
    expect(renderCalls.filter((c) => c.scene === renderer.scene)).toHaveLength(2);
    expect(renderCalls.filter((c) => c.scene === renderer._pipBlitScene)).toHaveLength(2);
    expect(copySpy).not.toHaveBeenCalled();
  });
});
