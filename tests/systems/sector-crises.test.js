import { describe, it, expect } from 'vitest';
import {
  CRISIS_INTERVAL_SEC,
  createCrisisManager,
  stepCrisisManager,
  triggerNextCrisis,
} from '../../src/systems/sector-crises.js';

describe('Slice 10 — Dynamic Mid-Match Sector Crises', () => {
  it('triggers rotating crises every 90 seconds', () => {
    const mgr = createCrisisManager(42);
    expect(mgr.nextCrisisIn).toBe(CRISIS_INTERVAL_SEC);

    const r1 = stepCrisisManager(mgr, [], { arenaRadius: 7875 }, 90.1, () => 0.5);
    expect(r1.events[0].type).toBe('crisis_started');
    expect(r1.events[0].crisisType).toBe('subspace_array');
    expect(mgr.active.revealAllNebula).toBe(true);

    // Expire subspace_array after 25s
    const r2 = stepCrisisManager(mgr, [], { arenaRadius: 7875 }, 25.1, () => 0.5);
    expect(r2.events[0].type).toBe('crisis_expired');
    expect(mgr.active).toBeNull();

    // Next crisis is antimatter_salvage
    const next = triggerNextCrisis(mgr, { arenaRadius: 7875 }, () => 0.5);
    expect(next.type).toBe('antimatter_salvage');
  });

  it('awards +25% hull repair and drone rebuild on antimatter_salvage hold with cooled reactor', () => {
    const mgr = createCrisisManager(77);
    mgr.rotationIndex = 1; // antimatter_salvage
    const active = triggerNextCrisis(mgr, { arenaRadius: 7875 }, () => 0.25);

    const ship = {
      id: 'alpha',
      alliance: 'alpha',
      destroyed: false,
      hullHp: 500,
      maxHullHp: 1000,
      body: { pos: { ...active.pos }, hullHp: 500 },
      powerMap: { reactorCooled: true },
      drones: { drones: [{ hp: 0, maxHp: 100, destroyed: true, state: 'destroyed' }] },
    };

    const res = stepCrisisManager(mgr, [ship], { arenaRadius: 7875 }, 4.1, () => 0.25);
    expect(res.events.some((e) => e.type === 'crisis_completed')).toBe(true);
    expect(ship.hullHp).toBe(750);
    expect(ship.drones.drones[0].destroyed).toBe(false);
    expect(ship.drones.drones[0].hp).toBe(100);
  });

  it('grants +25% reactor surge bonus when uncontested in anomaly_koth', () => {
    const mgr = createCrisisManager(99);
    mgr.rotationIndex = 2; // anomaly_koth
    const active = triggerNextCrisis(mgr, { arenaRadius: 7875 }, () => 0.3);

    const alpha = {
      id: 'alpha',
      alliance: 'alpha',
      destroyed: false,
      hullHp: 1000,
      body: { pos: { ...active.pos } },
    };
    const res = stepCrisisManager(mgr, [alpha], { arenaRadius: 7875 }, 0.1, () => 0.3);
    expect(res.reactorBonuses.alpha).toBe(0.25);
    expect(active.holderId).toBe('alpha');
  });
});
