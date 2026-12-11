/**
 * BROADSIDE HYPERION — Slice 8: High-Impact Space VFX Tests
 *
 * Covers:
 * - Quality-tier resolution & shadow-map toggling
 * - Analytic asteroid eclipse shadowing (computeAsteroidEclipseFactor & attachEclipseUniform)
 * - Rocinante onBeforeCompile & customProgramCacheKey chaining
 * - High-tier self-shadow map mesh flags & focal-ship frustum locking
 * - 3D star-dust velocity motes (wrapping, tail cap, blackout/jumping/minimal gating)
 * - Shield impact ripples (uImpacts[4] ring buffer wrap + unshielded no-op)
 * - Persistent hull scar decals (pool cap MAX_HULL_SCARS_PER_SHIP, qualityFxScale/minimal gating)
 * - Broken-subsystem electrical arcs (lazy LineSegments, anchor mapping, ~14 Hz regen, minimal gating)
 * - Event wiring in syncParticles3D & cleanup in clearEffects3D(), ship destruction, and dispose()
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as THREE from 'three';
import {
  SpaceRenderer,
  buildShipMesh3D,
  attachEclipseUniform,
  computeAsteroidEclipseFactor,
  MAX_VELOCITY_MOTES,
  MAX_HULL_SCARS_PER_SHIP,
  BSG_HULL_RADII,
} from '../../public/js/renderer.js';
import { createRocinanteHullMaterial } from '../../public/js/rocinante-shader.js';

afterEach(() => {
  vi.restoreAllMocks();
});

function createHeadlessRenderer() {
  return new SpaceRenderer(null);
}

describe('Slice 8 — High-Impact Space VFX', () => {
  describe('computeAsteroidEclipseFactor', () => {
    const sunDir = new THREE.Vector3(1, 0, 0);

    it('returns 1.0 when no asteroids or ship is sunward of all asteroids', () => {
      expect(computeAsteroidEclipseFactor({ x: 0, y: 0, z: 0 }, [], sunDir)).toBe(1.0);
      // Asteroid is behind ship relative to sun (-X when sun is +X)
      const behind = [{ pos: { x: -400, y: 0, z: 0 }, radius: 120 }];
      expect(computeAsteroidEclipseFactor({ x: 0, y: 0, z: 0 }, behind, sunDir)).toBe(1.0);
    });

    it('returns deep umbra (~0.08) directly behind an asteroid and smoothly transitions across penumbra to 1.0', () => {
      const ast = [{ pos: { x: 400, y: 0, z: 0 }, radius: 100 }];
      const umbra = computeAsteroidEclipseFactor({ x: 0, y: 0, z: 0 }, ast, sunDir);
      expect(umbra).toBeCloseTo(0.08, 3);

      const mid = computeAsteroidEclipseFactor({ x: 0, y: 100, z: 0 }, ast, sunDir);
      expect(mid).toBeGreaterThan(0.08);
      expect(mid).toBeLessThan(1.0);

      const clear = computeAsteroidEclipseFactor({ x: 0, y: 200, z: 0 }, ast, sunDir);
      expect(clear).toBe(1.0);
    });

    it('ignores destroyed asteroids and takes the minimum factor across multiple asteroids', () => {
      const asteroids = [
        { pos: { x: 400, y: 0, z: 0 }, radius: 100, destroyed: true },
        { pos: { x: 600, y: 95, z: 0 }, radius: 100 },
        { pos: { x: 300, y: 0, z: 0 }, radius: 80 },
      ];
      expect(computeAsteroidEclipseFactor({ x: 0, y: 0, z: 0 }, asteroids, sunDir)).toBeCloseTo(0.08, 3);
    });
  });

  describe('attachEclipseUniform & Rocinante shader chaining', () => {
    it('preserves Rocinante onBeforeCompile & customProgramCacheKey while injecting GLSL ES 1.00 eclipse uniform', () => {
      const mat = createRocinanteHullMaterial('alpha');
      const eclipseUniform = { value: 0.42 };
      attachEclipseUniform(mat, eclipseUniform);

      expect(mat.customProgramCacheKey()).toBe('rocinante-hull-v1|eclipse-v1');

      const shader = {
        vertexShader: THREE.ShaderLib.standard.vertexShader,
        fragmentShader: THREE.ShaderLib.standard.fragmentShader,
        uniforms: {},
      };
      mat.onBeforeCompile(shader, null);

      // Rocinante uniforms & chunks preserved
      expect(shader.uniforms.uTeamPrimary).toBe(mat.userData.rociUniforms.uTeamPrimary);
      expect(shader.uniforms.uTeamAccent).toBe(mat.userData.rociUniforms.uTeamAccent);
      expect(shader.fragmentShader).toContain('rociSeamMask');

      // Eclipse uniform & lighting scaling injected in strict GLSL ES 1.00
      expect(shader.uniforms.uEclipseFactor).toBe(eclipseUniform);
      expect(shader.fragmentShader).toContain('uniform float uEclipseFactor;');
      expect(shader.fragmentShader).toContain('reflectedLight.directDiffuse *= mix(0.28, 1.0, uEclipseFactor);');
      expect(shader.fragmentShader).toContain('reflectedLight.directSpecular *= mix(0.15, 1.0, uEclipseFactor);');
      expect(shader.fragmentShader).not.toMatch(/\bin\b/);
      expect(shader.fragmentShader).not.toMatch(/\bout\b/);
      expect(shader.fragmentShader).not.toMatch(/\btanh\b/);
      expect(shader.fragmentShader).not.toMatch(/\bround\b/);
    });

    it('attaches eclipseUniform to buildShipMesh3D and sets castShadow/receiveShadow excluding FX groups', () => {
      const mesh = buildShipMesh3D('dreadnought', 'alpha');
      expect(mesh.userData.eclipseUniform).toEqual({ value: 1.0 });

      const hull = mesh.hullRollGroup.children.find((c) => c.name === 'hull');
      expect(hull.castShadow).toBe(true);
      expect(hull.receiveShadow).toBe(true);
      expect(hull.material.customProgramCacheKey()).toContain('|eclipse-v1');

      // Shield quads, drive plumes, RCS plumes, and teamLights must NOT cast/receive shadows
      for (const q of Object.values(mesh.shieldQuads)) {
        expect(q.surface.castShadow).toBe(false);
        expect(q.surface.receiveShadow).toBe(false);
      }
      mesh.drivePlumeGroup.traverse((c) => {
        if (c.isMesh) {
          expect(c.castShadow).toBe(false);
          expect(c.receiveShadow).toBe(false);
        }
      });
      for (const pod of mesh.rcsPods.values()) {
        pod.group.traverse((c) => {
          if (c.isMesh) {
            expect(c.castShadow).toBe(false);
            expect(c.receiveShadow).toBe(false);
          }
        });
      }
      const teamLights = mesh.hullRollGroup.children.find((c) => c.name === 'teamLights');
      expect(teamLights).toBeDefined();
      teamLights.traverse((c) => {
        if (c.isMesh) {
          expect(c.castShadow).toBe(false);
          expect(c.receiveShadow).toBe(false);
        }
      });
    });

    it('syncShips3D smoothly lerps eclipseUniform toward asteroid eclipse factor', () => {
      const r = createHeadlessRenderer();
      const sunDir = r._sunDir.clone();
      const ast = { id: 'a1', pos: { x: sunDir.x * 400, y: -sunDir.y * 400, z: sunDir.z * 400 }, radius: 120 };
      const ships = {
        alpha: { id: 'alpha', team: 'alpha', hullClass: 'corvette', pos: { x: 0, y: 0, z: 0 }, angle: 0, pitch: 0, rollAngle: 0 },
      };
      r.syncShips3D(ships, { asteroids: [ast] }, 0.1);
      const mesh = r.shipMeshes.get('alpha');
      expect(mesh.userData.eclipseUniform.value).toBeLessThan(1.0);
      expect(mesh.userData.eclipseUniform.value).toBeGreaterThan(0.08);
    });
  });

  describe('Quality-tier shadow & velocity mote gating', () => {
    it('enables dirLight shadow map only on high tier (or shadowsEnabled override) and updates WebGL shadowMap', () => {
      const r = createHeadlessRenderer();
      r.webglRenderer = {
        setPixelRatio: vi.fn(),
        setSize: vi.fn(),
        shadowMap: { enabled: false, autoUpdate: false, type: null },
        render: vi.fn(),
        clear: vi.fn(),
        setClearColor: vi.fn(),
      };

      expect(r.qualityTier).toBe('high');
      expect(r.dirLight.castShadow).toBe(true);
      expect(r.scene.children).toContain(r.dirLight.target);

      r.applyQualitySettings({ tier: 'medium', fxScale: 0.75 });
      expect(r.qualityTier).toBe('medium');
      expect(r.dirLight.castShadow).toBe(false);
      expect(r.webglRenderer.shadowMap.enabled).toBe(false);

      r.applyQualitySettings({ fxScale: 1.0 }); // infers 'high'
      expect(r.qualityTier).toBe('high');
      expect(r.dirLight.castShadow).toBe(true);
      expect(r.webglRenderer.shadowMap.enabled).toBe(true);
      expect(r.webglRenderer.shadowMap.type).toBe(THREE.PCFSoftShadowMap);
      expect(r.dirLight.shadow.mapSize.x).toBe(1024);
      expect(r.dirLight.shadow.bias).toBe(-0.0008);
      expect(r.dirLight.shadow.normalBias).toBe(0.4);

      r.applyQualitySettings({ tier: 'low', shadowsEnabled: true });
      expect(r.dirLight.castShadow).toBe(true);
    });

    it('locks dirLight target & tight shadow camera ortho bounds to focal ship during render()', () => {
      const r = createHeadlessRenderer();
      r.applyQualitySettings({ tier: 'high', fxScale: 1.0 });
      const snap = {
        state: 'playing',
        tick: 10,
        ships: {
          alpha: { id: 'alpha', team: 'alpha', hullClass: 'dreadnought', pos: { x: 500, y: 200, z: -50 }, vel: { x: 100, y: 0, z: 0 }, angle: 0, pitch: 0, rollAngle: 0 },
          omega: { id: 'omega', team: 'omega', hullClass: 'corvette', pos: { x: -800, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, angle: 0, pitch: 0, rollAngle: 0 },
        },
        projectiles: [],
        events: [],
        sector: { asteroids: [], asteroidFragments: [] },
      };

      r.render(snap, { cameraMode: 'helm_pov', myShipTeam: 'alpha', dt: 0.016 });

      expect(r.dirLight.target.position.x).toBeCloseTo(500, 3);
      expect(r.dirLight.target.position.y).toBeCloseTo(-200, 3);
      expect(r.dirLight.target.position.z).toBeCloseTo(-50, 3);
      expect(r.dirLight.position.x).toBeCloseTo(500 + r._sunDir.x * 1500, 2);
      const expectedBound = Math.max(120, BSG_HULL_RADII.dreadnought * 1.4);
      expect(r.dirLight.shadow.camera.right).toBeCloseTo(expectedBound, 3);
      expect(r.dirLight.shadow.camera.left).toBeCloseTo(-expectedBound, 3);
    });

    it('pre-allocates 180 velocity motes, scales drawRange by quality, caps tails at 18m, and hides on minimal/blackout/jumping', () => {
      const r = createHeadlessRenderer();
      expect(r.velocityMotes3d).toBeDefined();
      expect(r.velocityMotes3d.isLineSegments).toBe(true);
      expect(r.velocityMotes3d.geometry.attributes.position.count).toBe(MAX_VELOCITY_MOTES * 2);
      expect(r.velocityMotes3d.geometry.attributes.aEndpoint.getX(0)).toBe(0);
      expect(r.velocityMotes3d.geometry.attributes.aEndpoint.getX(1)).toBe(1);

      // Verify GLSL ES 1.00 compliance
      const vs = r.velocityMotes3d.material.vertexShader;
      const fs = r.velocityMotes3d.material.fragmentShader;
      for (const s of [vs, fs]) {
        expect(s).not.toMatch(/\bin\b/);
        expect(s).not.toMatch(/\bout\b/);
        expect(s).not.toMatch(/\btanh\b/);
      }

      const fastShip = {
        pos: { x: 0, y: 0, z: 0 },
        vel: { x: 1000, y: 0, z: 0 },
        hyperspace: { state: 'ready' },
      };
      r.camera3d.position.set(100, 50, 25);
      r.applyQualitySettings({ tier: 'high', fxScale: 1.0 });
      r.updateVelocityMotes3D(fastShip, 0.016, 'helm_pov');
      expect(r.velocityMotes3d.visible).toBe(true);
      expect(r.velocityMotes3d.geometry.drawRange.count).toBe(MAX_VELOCITY_MOTES * 2);

      // Tail stretched opposite +X velocity, capped at 18m
      const posAttr = r.velocityMotes3d.geometry.attributes.position;
      const tailX = posAttr.getX(0);
      const headX = posAttr.getX(1);
      expect(headX - tailX).toBeCloseTo(18, 4);

      // Medium tier scales mote count to 75%
      r.applyQualitySettings({ tier: 'medium', fxScale: 0.75 });
      r.updateVelocityMotes3D(fastShip, 0.016, 'helm_pov');
      expect(r.velocityMotes3d.geometry.drawRange.count).toBe(Math.round(MAX_VELOCITY_MOTES * 0.75) * 2);

      // Jumping hides motes
      r.applyQualitySettings({ tier: 'high', fxScale: 1.0 });
      r.updateVelocityMotes3D({ ...fastShip, hyperspace: { state: 'jumping' } }, 0.016, 'helm_pov');
      expect(r.velocityMotes3d.visible).toBe(false);

      // Minimal tier hides motes
      r.applyQualitySettings({ tier: 'minimal', fxScale: 0.25 });
      r.updateVelocityMotes3D(fastShip, 0.016, 'helm_pov');
      expect(r.velocityMotes3d.visible).toBe(false);
    });
  });

  describe('Shield ripples, persistent hull scars & broken-subsystem arcs', () => {
    it('triggerShieldRipple3D wraps uImpacts[4] cursor and no-ops on unshielded ships', () => {
      const r = createHeadlessRenderer();
      r.syncShips3D({
        alpha: { id: 'alpha', team: 'alpha', hullClass: 'frigate', pos: { x: 0, y: 0, z: 0 }, angle: 0, pitch: 0, rollAngle: 0 },
        omega: { id: 'omega', team: 'omega', hullClass: 'battlestar', pos: { x: 500, y: 0, z: 0 }, angle: 0, pitch: 0, rollAngle: 0 },
      });

      const alphaMesh = r.shipMeshes.get('alpha');
      expect(alphaMesh.shieldQuads.fore.surface.material.isShaderMaterial).toBe(true);
      expect(alphaMesh.shieldQuads.fore.surface.material.fragmentShader).toContain('uImpacts[4]');

      // Fire 5 ripples -> wraps index 0..3 -> 0
      for (let i = 0; i < 5; i++) {
        r.animTime = 10 + i;
        expect(r.triggerShieldRipple3D('alpha', { x: 20 + i, y: 0, z: 0 })).toBe(true);
      }
      const impacts = alphaMesh.userData.shieldImpacts;
      expect(impacts[0].w).toBe(14);
      expect(impacts[1].w).toBe(11);
      expect(impacts[2].w).toBe(12);
      expect(impacts[3].w).toBe(13);
      expect(alphaMesh.userData.shieldImpactCursor).toBe(1);

      // Battlestar (unshielded) cleanly no-ops
      expect(r.triggerShieldRipple3D('omega', { x: 500, y: 0, z: 0 })).toBe(false);
    });

    it('spawnHullScar3D caps at MAX_HULL_SCARS_PER_SHIP (16) and spawns 0 on minimal tier', () => {
      const r = createHeadlessRenderer();
      r.syncShips3D({
        alpha: { id: 'alpha', team: 'alpha', hullClass: 'corvette', pos: { x: 0, y: 0, z: 0 }, angle: 0, pitch: 0, rollAngle: 0 },
      });

      r.applyQualitySettings({ tier: 'minimal', fxScale: 0.25 });
      expect(r.spawnHullScar3D('alpha', { x: 10, y: 0, z: 5 }, 'laser_hit')).toBe(false);
      const alphaMesh = r.shipMeshes.get('alpha');
      expect(alphaMesh.userData.hullScars.mesh.count).toBe(0);

      r.applyQualitySettings({ tier: 'high', fxScale: 1.0 });
      for (let i = 0; i < 25; i++) {
        r.animTime = i * 0.1;
        expect(r.spawnHullScar3D('alpha', { x: 10, y: i % 5, z: 5 }, 'railgun_hit')).toBe(true);
      }
      expect(alphaMesh.userData.hullScars.mesh.count).toBe(MAX_HULL_SCARS_PER_SHIP);
      expect(alphaMesh.userData.hullScars.mesh.material.polygonOffset).toBe(true);
      expect(alphaMesh.userData.hullScars.mesh.material.polygonOffsetFactor).toBe(-2);
    });

    it('syncParticles3D wires shield ripples & hull scars on hit events', () => {
      const r = createHeadlessRenderer();
      r.syncShips3D({
        alpha: { id: 'alpha', team: 'alpha', hullClass: 'frigate', pos: { x: 0, y: 0, z: 0 }, angle: 0, pitch: 0, rollAngle: 0 },
      });
      r.animTime = 4.2;
      r.syncParticles3D([
        { type: 'laser_hit', targetId: 'alpha', pos: { x: 25, y: 0, z: 0 } },
        { type: 'hull_scrape', shipIds: ['alpha'], pos: { x: -10, y: 5, z: 0 } },
      ], 0.016, false, null);

      const alphaMesh = r.shipMeshes.get('alpha');
      expect(alphaMesh.userData.shieldImpacts[0].w).toBeCloseTo(4.2, 5);
      expect(alphaMesh.userData.hullScars.mesh.count).toBe(2);
    });

    it('updateSubsystemArcs3D draws 4x6 segments for failed systems and clears on minimal or healthy', () => {
      const r = createHeadlessRenderer();
      const ship = {
        id: 'alpha',
        team: 'alpha',
        hullClass: 'frigate',
        pos: { x: 0, y: 0, z: 0 },
        angle: 0,
        pitch: 0,
        rollAngle: 0,
        sensorsOnline: false,
        thermal: {
          mainDrive: { failed: true },
          rcs: { failed: true },
          laser: { failed: true },
          railgun: { failed: true },
          torpedo: { failed: true },
        },
      };
      r.syncShips3D({ alpha: ship }, {}, 0.1);
      const mesh = r.shipMeshes.get('alpha');
      const arcs = mesh.userData.subsystemArcs;
      expect(arcs).toBeDefined();
      expect(arcs.lines.isLineSegments).toBe(true);
      expect(arcs.lines.parent).toBe(mesh.hullRollGroup);
      expect(arcs.geo.attributes.position.count).toBe(48);
      expect(arcs.geo.drawRange.count).toBe(48);
      expect(arcs.lines.visible).toBe(true);

      // Minimal tier disables arcs
      r.applyQualitySettings({ tier: 'minimal', fxScale: 0.25 });
      r.updateSubsystemArcs3D(mesh, ship, 0.1);
      expect(arcs.lines.visible).toBe(false);
      expect(arcs.geo.drawRange.count).toBe(0);

      // Healthy ship disables arcs
      r.applyQualitySettings({ tier: 'high', fxScale: 1.0 });
      r.updateSubsystemArcs3D(mesh, { ...ship, sensorsOnline: true, thermal: {} }, 0.1);
      expect(arcs.lines.visible).toBe(false);
    });

    it('clearEffects3D(), ship destruction, and dispose() reset scars, shield impacts (w = -1), and electrical arcs', () => {
      const r = createHeadlessRenderer();
      const damagedShip = {
        id: 'alpha',
        team: 'alpha',
        hullClass: 'frigate',
        pos: { x: 0, y: 0, z: 0 },
        angle: 0,
        pitch: 0,
        rollAngle: 0,
        thermal: { mainDrive: { failed: true } },
      };
      r.syncShips3D({ alpha: damagedShip }, {}, 0.1);
      r.animTime = 5.0;
      r.triggerShieldRipple3D('alpha', { x: 20, y: 0, z: 0 });
      r.spawnHullScar3D('alpha', { x: 20, y: 0, z: 0 }, 'torpedo_hit');

      const mesh = r.shipMeshes.get('alpha');
      expect(mesh.userData.hullScars.mesh.count).toBe(1);
      expect(mesh.userData.shieldImpacts[0].w).toBe(5.0);
      expect(mesh.userData.subsystemArcs.lines.visible).toBe(true);

      // clearEffects3D resets everything
      r.clearEffects3D();
      expect(mesh.userData.hullScars.mesh.count).toBe(0);
      expect(mesh.userData.shieldImpacts.every((imp) => imp.w === -1)).toBe(true);
      expect(mesh.userData.subsystemArcs.lines.visible).toBe(false);
      expect(r.velocityMotes3d.visible).toBe(false);

      // Re-populate and test ship destruction
      r.syncShips3D({ alpha: damagedShip }, {}, 0.1);
      r.triggerShieldRipple3D('alpha', { x: 20, y: 0, z: 0 });
      r.spawnHullScar3D('alpha', { x: 20, y: 0, z: 0 }, 'railgun_hit');
      r.syncShips3D({ alpha: { ...damagedShip, destroyed: true } }, {}, 0.016);
      expect(mesh.userData.hullScars.mesh.count).toBe(0);
      expect(mesh.userData.shieldImpacts.every((imp) => imp.w === -1)).toBe(true);
      expect(mesh.userData.subsystemArcs.lines.visible).toBe(false);

      // Re-populate and test dispose()
      r.syncShips3D({ alpha: { ...damagedShip, destroyed: false } }, {}, 0.1);
      r.triggerShieldRipple3D('alpha', { x: 20, y: 0, z: 0 });
      r.spawnHullScar3D('alpha', { x: 20, y: 0, z: 0 }, 'laser_hit');
      r.dispose();
      expect(mesh.userData.hullScars.mesh.count).toBe(0);
      expect(mesh.userData.shieldImpacts.every((imp) => imp.w === -1)).toBe(true);
      expect(mesh.userData.subsystemArcs.lines.visible).toBe(false);
      expect(r.velocityMotes3d).toBeNull();
    });
  });
});
