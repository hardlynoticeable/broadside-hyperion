import { describe, it, expect } from 'vitest';
import {
  SpectatorCameraDirector,
  BASE_ORBIT_SPEED,
  SLOWMO_ORBIT_SPEED,
  CAMERA_TAN_HALF_FOV,
  SHIP_PAD,
  SAFE_NDC,
} from '../../public/js/spectator-camera.js';

const VIEWPORT_16_9 = { width: 1280, height: 720 };

function makeShip(id, x, y, z = 0, extra = {}) {
  return {
    id,
    team: id,
    pos: { x, y, z },
    hullHp: 1000,
    destroyed: false,
    ...extra,
  };
}

/**
 * Projects a world point (x, y, z) through SpaceRenderer.updateCamera3D's exact
 * Three.js camera transform to verify it sits within NDC bounds.
 */
function projectPointToNdc(pt, cameraPos, zoom, cameraAngles, viewport = VIEWPORT_16_9) {
  const aspect = viewport.width / viewport.height;
  const effectiveHeight = aspect < 1 ? (viewport.height / Math.max(0.55, aspect)) : viewport.height;
  const distance = (effectiveHeight / zoom) / (2 * CAMERA_TAN_HALF_FOV);

  const { azimuth, pitch } = cameraAngles;
  const sinAz = Math.sin(azimuth);
  const cosAz = Math.cos(azimuth);
  const sinP = Math.sin(pitch);
  const cosP = Math.cos(pitch);

  // World (x, y, z) -> Three.js (x, -y, z)
  const dx3 = pt.x - cameraPos.x;
  const dy3 = -(pt.y - cameraPos.y);
  const dz3 = (pt.z || 0) - cameraPos.z;

  const xCam = dx3 * cosAz + dy3 * sinAz;
  const yCam = -dx3 * sinAz * cosP + dy3 * cosAz * cosP + dz3 * sinP;
  const zFwd = -dx3 * sinAz * sinP + dy3 * cosAz * sinP - dz3 * cosP;

  const depth = distance + zFwd;
  const ndcX = xCam / (depth * CAMERA_TAN_HALF_FOV * aspect);
  const ndcY = yCam / (depth * CAMERA_TAN_HALF_FOV);
  return { ndcX, ndcY, depth };
}

describe('SpectatorCameraDirector', () => {
  it('frames all 2-6 living ships in wide overview when there are no active engagements', () => {
    const director = new SpectatorCameraDirector();
    const ships = {
      alpha: makeShip('alpha', -2400, -1200, 100),
      beta: makeShip('beta', 2600, 1400, -200),
      gamma: makeShip('gamma', -800, 2100, 300),
      delta: makeShip('delta', 1900, -1800, 0),
      epsilon: makeShip('epsilon', 0, 400, 150),
      zeta: makeShip('zeta', -1500, 600, -100),
      wreck: makeShip('wreck', 9000, 9000, 0, { hullHp: 0, destroyed: true }),
    };

    const out = director.update({ ships }, { hasEngagements: false, activeShipIds: [] }, VIEWPORT_16_9, 1 / 60);

    expect(director.initialized).toBe(true);
    // Bounding center of the 6 living ships: x in [-2400, 2600] -> 100, y in [-1800, 2100] -> 150, z in [-200, 300] -> 50
    expect(out.cameraPos.x).toBeCloseTo(100, 5);
    expect(out.cameraPos.y).toBeCloseTo(150, 5);
    expect(out.cameraPos.z).toBeCloseTo(50, 5);
    expect(out.zoom).toBeLessThanOrEqual(0.55);
    expect(out.zoom).toBeGreaterThanOrEqual(0.04);

    // Every living ship (and its SHIP_PAD sphere) fits inside SAFE_NDC
    for (const key of ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta']) {
      const { ndcX, ndcY, depth } = projectPointToNdc(
        ships[key].pos,
        out.cameraPos,
        out.zoom,
        out.cameraAngles,
        VIEWPORT_16_9,
      );
      expect(depth).toBeGreaterThan(SHIP_PAD);
      expect(Math.abs(ndcX)).toBeLessThanOrEqual(SAFE_NDC + 1e-6);
      expect(Math.abs(ndcY)).toBeLessThanOrEqual(SAFE_NDC + 1e-6);
    }

    // Two close ships should cap overview zoom at 0.55
    const closeDirector = new SpectatorCameraDirector();
    const closeOut = closeDirector.update(
      { ships: { alpha: makeShip('alpha', -100, 0), omega: makeShip('omega', 100, 0) } },
      { hasEngagements: false },
      VIEWPORT_16_9,
      1 / 60,
    );
    expect(closeOut.zoom).toBeCloseTo(0.55, 6);

    // Widely spread ships across the arena clamp cleanly at minZoom = 0.04
    const wideDirector = new SpectatorCameraDirector();
    const wideOut = wideDirector.update(
      { ships: { alpha: makeShip('alpha', -15000, -10000), omega: makeShip('omega', 15000, 10000) } },
      { hasEngagements: false },
      VIEWPORT_16_9,
      1 / 60,
    );
    expect(wideOut.zoom).toBeCloseTo(0.04, 6);
  });

  it('falls back to all ships if none are alive, and includes nearby torpedoes within 1600 m only', () => {
    const director = new SpectatorCameraDirector();
    const out = director.update(
      {
        ships: {
          alpha: makeShip('alpha', -400, 0, 0, { hullHp: 0 }),
          omega: makeShip('omega', 400, 0, 0, { destroyed: true }),
        },
        projectiles: [
          { type: 'torpedo', pos: { x: 1800, y: 0, z: 0 } }, // 1400 m from omega (included)
          { type: 'torpedo', pos: { x: 5000, y: 0, z: 0 } }, // 4600 m away (excluded)
          { type: 'laser', pos: { x: 1000, y: 0, z: 0 } }, // non-torpedo (excluded)
        ],
      },
      { hasEngagements: false },
      VIEWPORT_16_9,
      1 / 60,
    );

    // Bounding center spans x from -400 (alpha) to +1800 (nearby torpedo) -> 700
    expect(out.cameraPos.x).toBeCloseTo(700, 5);
    expect(out.cameraPos.y).toBeCloseTo(0, 5);
  });

  it('slowly zooms in on active engagements and expands smoothly back to wide overview when they end', () => {
    const director = new SpectatorCameraDirector();
    const ships = {
      alpha: makeShip('alpha', -3000, 0),
      beta: makeShip('beta', -2700, 200),
      gamma: makeShip('gamma', 3200, -1000),
    };

    // Frame 1: wide overview (no engagements)
    const overviewStart = director.update({ ships }, { hasEngagements: false }, VIEWPORT_16_9, 1 / 60);
    const wideZoom = overviewStart.zoom;
    expect(wideZoom).toBeLessThan(0.25);

    // Engagement becomes active between alpha and beta (close together)
    const closeShips = {
      alpha: makeShip('alpha', -2900, 0),
      beta: makeShip('beta', -2800, 50),
      gamma: makeShip('gamma', 3200, -1000),
    };
    const engState = { hasEngagements: true, activeShipIds: ['alpha', 'beta'] };
    const step1 = director.update({ ships: closeShips }, engState, VIEWPORT_16_9, 0.05);
    // Zoom should increase gradually (not snap instantly)
    expect(step1.zoom).toBeGreaterThan(wideZoom);
    expect(step1.zoom).toBeLessThan(0.25);

    let prevZoom = step1.zoom;
    for (let i = 0; i < 60; i++) {
      const next = director.update({ ships: closeShips }, engState, VIEWPORT_16_9, 0.05);
      expect(next.zoom).toBeGreaterThanOrEqual(prevZoom);
      prevZoom = next.zoom;
    }
    // After ~3s, should have zoomed substantially toward engagement framing (> 0.45)
    expect(prevZoom).toBeGreaterThan(0.45);
    expect(prevZoom).toBeLessThanOrEqual(0.65);

    // Engagement ends -> expands smoothly back toward wide overview zoom
    const expand1 = director.update({ ships: closeShips }, { hasEngagements: false }, VIEWPORT_16_9, 0.05);
    expect(expand1.zoom).toBeLessThan(prevZoom);
    expect(expand1.zoom).toBeGreaterThan(wideZoom + 0.05);

    let expandedZoom = expand1.zoom;
    for (let i = 0; i < 60; i++) {
      expandedZoom = director.update({ ships: closeShips }, { hasEngagements: false }, VIEWPORT_16_9, 0.05).zoom;
    }
    expect(expandedZoom).toBeCloseTo(wideZoom, 1);

    // Verify engagementMaxZoom = 0.65 cap when closely spaced at 1080p
    const closeEngDir = new SpectatorCameraDirector();
    const closeEngOut = closeEngDir.update(
      { ships: { alpha: makeShip('alpha', -50, 0), beta: makeShip('beta', 50, 0) } },
      engState,
      { width: 1920, height: 1080 },
      1 / 60,
    );
    expect(closeEngOut.zoom).toBeCloseTo(0.65, 6);
  });

  it('smooths position and zoom frame-rate independently across different dt step sizes', () => {
    const shipsWide = { alpha: makeShip('alpha', -2500, 0), omega: makeShip('omega', 2500, 0) };
    const shipsTight = { alpha: makeShip('alpha', 900, 400), omega: makeShip('omega', 1100, 400) };

    const dirFine = new SpectatorCameraDirector();
    const dirCoarse = new SpectatorCameraDirector();
    dirFine.update({ ships: shipsWide }, { hasEngagements: false }, VIEWPORT_16_9, 1 / 60);
    dirCoarse.update({ ships: shipsWide }, { hasEngagements: false }, VIEWPORT_16_9, 1 / 60);

    const eng = { hasEngagements: true, activeShipIds: ['alpha', 'omega'] };
    let resFine;
    for (let i = 0; i < 20; i++) {
      resFine = dirFine.update({ ships: shipsTight }, eng, VIEWPORT_16_9, 0.025);
    }
    let resCoarse;
    for (let i = 0; i < 5; i++) {
      resCoarse = dirCoarse.update({ ships: shipsTight }, eng, VIEWPORT_16_9, 0.1);
    }

    expect(resFine.cameraPos.x).toBeCloseTo(resCoarse.cameraPos.x, 3);
    expect(resFine.cameraPos.y).toBeCloseTo(resCoarse.cameraPos.y, 3);
    expect(resFine.zoom).toBeCloseTo(resCoarse.zoom, 3);
    expect(resFine.cameraAngles.azimuth).toBeCloseTo(resCoarse.cameraAngles.azimuth, 5);
  });

  it('frames multiple simultaneous far-apart engagements at once', () => {
    const director = new SpectatorCameraDirector();
    const ships = {
      a1: makeShip('a1', -2600, -1400),
      a2: makeShip('a2', -2400, -1200),
      b1: makeShip('b1', 2400, 1200),
      b2: makeShip('b2', 2600, 1400),
      bg: makeShip('bg', 0, -5000),
    };

    const out = director.update(
      { ships },
      { hasEngagements: true, activeShipIds: new Set(['a1', 'a2', 'b1', 'b2']) },
      VIEWPORT_16_9,
      1 / 60,
    );

    // Center spans both clusters: (-2600..2600, -1400..1400) -> (0, 0)
    expect(out.cameraPos.x).toBeCloseTo(0, 5);
    expect(out.cameraPos.y).toBeCloseTo(0, 5);

    // All 4 ships in both simultaneous engagements fit inside SAFE_NDC
    for (const id of ['a1', 'a2', 'b1', 'b2']) {
      const { ndcX, ndcY } = projectPointToNdc(
        ships[id].pos,
        out.cameraPos,
        out.zoom,
        out.cameraAngles,
        VIEWPORT_16_9,
      );
      expect(Math.abs(ndcX)).toBeLessThanOrEqual(SAFE_NDC + 1e-6);
      expect(Math.abs(ndcY)).toBeLessThanOrEqual(SAFE_NDC + 1e-6);
    }
  });

  it('orbits continuously without stalling and slows near preferredAz so background ships sit behind the engagement', () => {
    // Engagement at origin, background ship at (0, -3000) in snapshot coords -> Three.js (0, +3000).
    // At azimuth = 0, camera offset is (0, -d*sinP) in Three.js, looking toward +Y_3d = -y_snap.
    // So preferredAz = 0 places the background ship at (0, -3000) directly behind the engagement.
    const ships = {
      a1: makeShip('a1', -150, 0),
      a2: makeShip('a2', 150, 0),
      bg: makeShip('bg', 0, -3000),
    };
    const engState = { hasEngagements: true, activeShipIds: ['a1', 'a2'] };

    const dirAtPreferred = new SpectatorCameraDirector({ initialAzimuth: 0 });
    const dirOpposite = new SpectatorCameraDirector({ initialAzimuth: Math.PI });

    const dt = 0.05;
    const outPreferred = dirAtPreferred.update({ ships }, engState, VIEWPORT_16_9, dt);
    const outOpposite = dirOpposite.update({ ships }, engState, VIEWPORT_16_9, dt);

    const deltaPreferred = outPreferred.cameraAngles.azimuth - 0;
    const deltaOpposite = outOpposite.cameraAngles.azimuth - Math.PI;

    // Minimum angular speed at preferredAz is (1 - 0.55) * BASE_ORBIT_SPEED = 0.45 * BASE_ORBIT_SPEED > 0
    expect(deltaPreferred / dt).toBeCloseTo(BASE_ORBIT_SPEED * 0.45, 5);
    expect(deltaOpposite / dt).toBeCloseTo(BASE_ORBIT_SPEED * 1.55, 5);
    expect(deltaPreferred).toBeGreaterThan(0);
    expect(deltaPreferred).toBeLessThan(deltaOpposite);

    const dirEastBg = new SpectatorCameraDirector({ initialAzimuth: -Math.PI / 2 });
    const eastShips = {
      a1: makeShip('a1', -100, 0),
      a2: makeShip('a2', 100, 0),
      bg: makeShip('bg', 3000, 0), // +X in world -> Three.js (+3000, 0); camera at (-d*sinP, 0) looks +X => az = -PI/2
    };
    const eastOut = dirEastBg.update({ ships: eastShips }, engState, VIEWPORT_16_9, dt);
    expect((eastOut.cameraAngles.azimuth - (-Math.PI / 2)) / dt).toBeCloseTo(BASE_ORBIT_SPEED * 0.45, 5);

    // Verify azimuth keeps monotonically advancing over a long run and never stalls
    const dirOrbit = new SpectatorCameraDirector();
    let prevAz = dirOrbit.azimuth;
    for (let i = 0; i < 600; i++) {
      const res = dirOrbit.update({ ships }, engState, VIEWPORT_16_9, 0.1);
      expect(res.cameraAngles.azimuth).toBeGreaterThan(prevAz);
      expect((res.cameraAngles.azimuth - prevAz) / 0.1).toBeGreaterThanOrEqual(
        BASE_ORBIT_SPEED * 0.45 - 1e-9,
      );
      prevAz = res.cameraAngles.azimuth;
    }

    // Verify pitch breathes gently around 32° outside slow-mo
    const dirPitch = new SpectatorCameraDirector();
    const p1 = dirPitch.update({ ships }, { hasEngagements: false }, VIEWPORT_16_9, 0).cameraAngles.pitch;
    expect(p1).toBeCloseTo((32 * Math.PI) / 180, 5);
    let p2 = p1;
    for (let i = 0; i < 50; i++) {
      p2 = dirPitch.update({ ships }, { hasEngagements: false }, VIEWPORT_16_9, 0.1).cameraAngles.pitch;
    }
    const expectedBreath = ((32 + 5 * Math.sin(5.0 * 0.17)) * Math.PI) / 180;
    expect(p2).toBeCloseTo(expectedBreath, 5);
  });

  it('focuses on destroyed ship(s) during slowMoActive with 38° pitch, faster orbit, and 1.2 maxZoom', () => {
    const director = new SpectatorCameraDirector();
    const ships = {
      victor: makeShip('victor', -2000, -1500, 0, { hullHp: 450, destroyed: false }),
      victim: makeShip('victim', 1200, 800, -50, { hullHp: 0, destroyed: true }),
    };

    const dt = 0.1;
    const out = director.update({ ships, slowMoActive: true }, { hasEngagements: false }, VIEWPORT_16_9, dt);

    expect(out.cameraPos.x).toBeCloseTo(1200, 5);
    expect(out.cameraPos.y).toBeCloseTo(800, 5);
    expect(out.cameraPos.z).toBeCloseTo(-50, 5);
    expect(out.cameraAngles.pitch).toBeCloseTo((38 * Math.PI) / 180, 6);
    expect(out.cameraAngles.azimuth).toBeCloseTo(SLOWMO_ORBIT_SPEED * dt, 6);
    // Single-ship framing zoom * 1.8 (~0.998 at 720p, well above overview/engagement caps)
    expect(out.zoom).toBeGreaterThan(0.65);
    expect(out.zoom).toBeLessThanOrEqual(1.2);

    // At 1080p, single-ship zoom * 1.8 exceeds 1.2 and clamps cleanly at slowMoMaxZoom = 1.2
    const hdDirector = new SpectatorCameraDirector();
    const hdOut = hdDirector.update(
      { ships, slowMoActive: true },
      { hasEngagements: false },
      { width: 1920, height: 1080 },
      dt,
    );
    expect(hdOut.zoom).toBeCloseTo(1.2, 6);
  });

  it('resets state cleanly via reset() and handles empty snapshots safely', () => {
    const director = new SpectatorCameraDirector();

    // Empty snapshot before ships exist should keep initialized = false
    const emptyOut = director.update(null, null, VIEWPORT_16_9, 0.05);
    expect(director.initialized).toBe(false);
    expect(emptyOut.cameraPos).toEqual({ x: 0, y: 0, z: 0 });

    const ships = {
      alpha: makeShip('alpha', 500, -300, 40),
      omega: makeShip('omega', 700, -100, 60),
    };
    director.update({ ships }, { hasEngagements: true, activeShipIds: ['alpha', 'omega'] }, VIEWPORT_16_9, 0.1);
    expect(director.initialized).toBe(true);
    expect(director.elapsed).toBeGreaterThan(0);
    expect(director.azimuth).toBeGreaterThan(0);

    director.reset();

    expect(director.initialized).toBe(false);
    expect(director.azimuth).toBe(0);
    expect(director.pitch).toBeCloseTo((32 * Math.PI) / 180, 6);
    expect(director.pos).toEqual({ x: 0, y: 0, z: 0 });
    expect(director.zoom).toBeCloseTo(0.22, 6);
    expect(director.elapsed).toBe(0);
  });
});
