import { describe, it, expect } from 'vitest';
import {
  createThermalState,
  stepThermalSafety,
  getSafeControlFraction,
} from '../../public/js/thermal-safety.js';
import { RigidBody } from '../../src/physics/rigid-body.js';

function simulateExcess(excess, durationSec = 20, dt = 0.1) {
  const state = createThermalState();
  const steps = Math.round(durationSec / dt);
  let survivalProb = 1.0;
  let lastHazardRate = 0;

  for (let i = 0; i < steps; i++) {
    const res = stepThermalSafety(state, {
      dt,
      active: true,
      effectivePower: 1.0 + excess,
      coolant: 1.0,
      enableThermalFailure: false,
    });
    lastHazardRate = res.hazardRate;
    if (res.hazardRate > 0) {
      survivalProb *= Math.exp(-res.hazardRate * dt);
    }
  }

  return {
    state,
    lastHazardRate,
    cumulativeFailureProb: 1 - survivalProb,
  };
}

describe('Thermal Safety Hazard Scaling', () => {
  it('keeps hazardRate and 20s cumulative failure low for slight overdrive (0.02, 0.05) and escalates steeply at 0.20 and 0.40', () => {
    const r02 = simulateExcess(0.02, 20);
    const r05 = simulateExcess(0.05, 20);
    const r20 = simulateExcess(0.20, 20);
    const r40 = simulateExcess(0.40, 20);

    expect(r02.lastHazardRate).toBeGreaterThan(0);
    expect(r02.lastHazardRate).toBeLessThan(0.002);
    expect(r02.cumulativeFailureProb).toBeLessThan(0.02);

    expect(r05.lastHazardRate).toBeGreaterThan(r02.lastHazardRate);
    expect(r05.cumulativeFailureProb).toBeLessThan(0.05);

    expect(r20.lastHazardRate).toBeGreaterThan(r05.lastHazardRate);
    expect(r20.cumulativeFailureProb).toBeGreaterThan(0.35);

    expect(r40.lastHazardRate).toBeGreaterThan(r20.lastHazardRate);
    expect(r40.cumulativeFailureProb).toBeGreaterThan(0.90);
  });

  it('does not inflate slight excess (0.02) at high heat (>= 85) via an artificial floor', () => {
    const slightState = createThermalState();
    slightState.heat = 95;
    slightState.unsafeTime = 3.0;

    const heavyState = createThermalState();
    heavyState.heat = 95;
    heavyState.unsafeTime = 3.0;

    const slightRes = stepThermalSafety(slightState, {
      dt: 0,
      active: true,
      effectivePower: 1.02,
      coolant: 1.0,
      enableThermalFailure: false,
    });
    const heavyRes = stepThermalSafety(heavyState, {
      dt: 0,
      active: true,
      effectivePower: 1.20,
      coolant: 1.0,
      enableThermalFailure: false,
    });

    expect(slightRes.hazardRate).toBeGreaterThan(0);
    expect(heavyRes.hazardRate / slightRes.hazardRate).toBeGreaterThan(50);
  });

  it('integrates with RigidBody("nebulon_b") main_drive at 1.2 power / 1.0 coolant across safe (0.80), slight (0.85), and full (1.0) throttle', () => {
    const { safeFraction } = getSafeControlFraction(1.2, 1.0);
    expect(0.80).toBeLessThanOrEqual(safeFraction);

    function runNebulonMainDrive(throttle, durationSec = 20, dt = 1 / 60) {
      const ship = new RigidBody('nebulon_b', { sasActive: false });
      ship.setMainDriveThrottle(throttle);
      const steps = Math.round(durationSec / dt);
      let survivalProb = 1.0;

      for (let i = 0; i < steps; i++) {
        ship.update(dt, 1.0, 1.2, 1.0, {
          coolantMap: { main_drive: 1.0 },
          enableThermalFailure: false,
        });
        if (ship.mainDrive.failureChance > 0) {
          survivalProb *= Math.exp(-ship.mainDrive.failureChance * dt);
        }
      }

      return {
        failureChance: ship.mainDrive.failureChance,
        heat: ship.mainDrive.heat,
        cumulativeFailureProb: 1 - survivalProb,
      };
    }

    const safeRun = runNebulonMainDrive(0.80);
    const slightRun = runNebulonMainDrive(0.85);
    const fullRun = runNebulonMainDrive(1.0);

    expect(safeRun.failureChance).toBe(0);
    expect(safeRun.cumulativeFailureProb).toBe(0);

    expect(slightRun.failureChance).toBeGreaterThan(0);
    expect(slightRun.cumulativeFailureProb).toBeLessThan(0.02);

    expect(fullRun.failureChance).toBeGreaterThan(slightRun.failureChance * 25);
    expect(fullRun.cumulativeFailureProb).toBeGreaterThan(0.35);
  });
});
