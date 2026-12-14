import { describe, it, expect } from 'vitest';
import { RigidBody } from '../../src/physics/rigid-body.js';
import { MAX_SPIN_RATE } from '../../src/physics/constants.js';
import {
  getBodyAngularVelocityWorld,
  apply3DRotationalImpulse,
  resolveImpulse,
} from '../../src/physics/collisions.js';

describe('3D Collision Angular Velocity & Torque', () => {
  it('getBodyAngularVelocityWorld maps yaw, pitch, and roll rates into world space', () => {
    const body = new RigidBody('nebulon_b', { angle: 0, pitch: 0, rollAngle: 0 });
    body.omega = 0.5;
    body.pitchOmega = 0.25;
    body.rollOmega = 0.4;

    const w = getBodyAngularVelocityWorld(body);
    // At zero pose: +omega => +Z, +pitchOmega => -Y, +rollOmega => -X
    expect(w.x).toBeCloseTo(-0.4, 6);
    expect(w.y).toBeCloseTo(-0.25, 6);
    expect(w.z).toBeCloseTo(0.5, 6);

    // Yawed 90 deg (+X -> +Y): roll axis points +Y, pitch axis points +X
    const yawed = new RigidBody('nebulon_b', { angle: Math.PI / 2, pitch: 0, rollAngle: 0 });
    yawed.rollOmega = 0.4;
    yawed.pitchOmega = 0.25;
    const wy = getBodyAngularVelocityWorld(yawed);
    expect(wy.x).toBeCloseTo(0.25, 6);
    expect(wy.y).toBeCloseTo(-0.4, 6);
    expect(wy.z).toBeCloseTo(0, 6);
  });

  it('apply3DRotationalImpulse induces pitchOmega on dorsal bow hits and rollOmega on dorsal wing hits', () => {
    // 1. Dorsal (+Z) impulse at bow (+X) pitches nose UP (+pitchOmega)
    const pitchShip = new RigidBody('nebulon_b', { x: 0, y: 0, z: 0, angle: 0 });
    apply3DRotationalImpulse(pitchShip, { x: 0, y: 0, z: 50000 }, { x: 100, y: 0, z: 0 });
    expect(pitchShip.pitchOmega).toBeGreaterThan(0);
    expect(pitchShip.omega).toBeCloseTo(0, 6);
    expect(pitchShip.rollOmega).toBeCloseTo(0, 6);

    // 2. Starboard (+Y) impulse at dorsal mast (+Z) rolls dorsal toward starboard (+rollOmega)
    const rollShip = new RigidBody('nebulon_b', { x: 0, y: 0, z: 0, angle: 0 });
    apply3DRotationalImpulse(rollShip, { x: 0, y: 50000, z: 0 }, { x: 0, y: 0, z: 50 });
    expect(rollShip.rollOmega).toBeGreaterThan(0);
    expect(rollShip.omega).toBeCloseTo(0, 6);
    expect(rollShip.pitchOmega).toBeCloseTo(0, 6);

    // 3. Pitched + rolled ship still responds accurately and clamps to MAX_SPIN_RATE
    const tilted = new RigidBody('rocinante', { angle: 0.7, pitch: 0.9, rollAngle: Math.PI / 2 });
    apply3DRotationalImpulse(tilted, { x: 0, y: 1e9, z: 1e9 }, { x: 20, y: 10, z: 15 });
    expect(Math.abs(tilted.omega)).toBeLessThanOrEqual(MAX_SPIN_RATE + 1e-6);
    expect(Math.abs(tilted.pitchOmega)).toBeLessThanOrEqual(MAX_SPIN_RATE + 1e-6);
    expect(Math.abs(tilted.rollOmega)).toBeLessThanOrEqual(MAX_SPIN_RATE + 1e-6);
  });
});

describe('resolveImpulse 3D torque & Coulomb scraping friction', () => {
  it('induces 3D pitch and roll torque on out-of-plane contact offsets', () => {
    const a = new RigidBody('nebulon_b', { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 80 });
    const b = new RigidBody('nebulon_b', { x: 0, y: 0, z: 60, vx: 0, vy: 0, vz: 0 });
    // Contact offset forward on A (+X) and port (-Y), pushed -Z -> pitches A nose down (-pitchOmega) and port side down (-rollOmega)
    const res = resolveImpulse(a, b, { x: 80, y: -20, z: 30 }, { x: 0, y: 0, z: 1 }, 0.6);

    expect(res.impulseScalar).toBeGreaterThan(0);
    expect(a.vel.z).toBeLessThan(80);
    expect(b.vel.z).toBeGreaterThan(0);
    expect(a.pitchOmega).toBeLessThan(0);
    expect(b.pitchOmega).toBeGreaterThan(0);
    expect(a.rollOmega).toBeLessThan(0);
    expect(b.rollOmega).toBeGreaterThan(0);
  });

  it('applies Coulomb scraping friction (mu = 0.25) and reports scrape telemetry for oblique contacts', () => {
    // Ship A moving fast +X while closing in +Y against stationary Ship B
    const a = new RigidBody('rocinante', { x: 0, y: 0, z: 0, vx: 120, vy: 40, vz: 0 });
    const b = new RigidBody('rocinante', { x: 0, y: 30, z: 0, vx: 0, vy: 0, vz: 0 });

    const res = resolveImpulse(a, b, { x: 0, y: 15, z: 0 }, { x: 0, y: 1, z: 0 }, 0.5);

    expect(res.impulseScalar).toBeGreaterThan(0);
    expect(res.tangentialSpeed).toBeCloseTo(120, 4);
    expect(res.isScrape).toBe(true);
    expect(res.tangentDir.x).toBeCloseTo(1, 5);
    expect(res.tangentDir.y).toBeCloseTo(0, 5);
    expect(res.tangentDir.z).toBeCloseTo(0, 5);

    // Scraping friction slows A in X and drags B in +X
    expect(a.vel.x).toBeLessThan(120);
    expect(b.vel.x).toBeGreaterThan(0);
    // Friction tangential force (-X at y=+15 on A) creates +omega on A and +omega on B (rB.y=-15, F=+X => tau_z=+15*Jt)
    expect(a.omega).toBeGreaterThan(0);
    expect(b.omega).toBeGreaterThan(0);
  });

  it('marks low-tangential head-on collisions as isScrape: false', () => {
    const a = new RigidBody('rocinante', { x: 0, y: 0, vx: 100 });
    const b = new RigidBody('rocinante', { x: 40, y: 0, vx: 0 });
    const res = resolveImpulse(a, b, { x: 20, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 0.5);

    expect(res.tangentialSpeed).toBeCloseTo(0, 6);
    expect(res.isScrape).toBe(false);
    expect(res.tangentDir).toEqual({ x: 0, y: 0, z: 0 });
  });
});
