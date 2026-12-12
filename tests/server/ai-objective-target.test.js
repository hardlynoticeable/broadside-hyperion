/**
 * WI-11: objective target proxy, raider target split (D6/D29) and 3-alliance hostile selection.
 */
import { describe, it, expect } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import { createOutpostHyperion, createObjectiveTargetProxy } from '../../src/systems/wave-raid.js';
import { runAICrewForShip, selectBestHostileTarget, selectRaiderTarget } from '../../src/server/ai-crew.js';

const DT = 1 / 60;

function fakeShip(id, alliance, x, extra = {}) {
  return {
    id, alliance, hullHp: 500, maxHullHp: 500, destroyed: false,
    body: { pos: { x, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 } },
    weapons: {}, ...extra,
  };
}

describe('createObjectiveTargetProxy', () => {
  it('provides the ship-shaped fields and mirrors the entity live', () => {
    const outpost = createOutpostHyperion({ x: 100, y: 0, z: 0 });
    const proxy = createObjectiveTargetProxy(outpost, { alliance: 'alpha', id: 'outpost_hyperion' });
    expect(proxy.id).toBe('outpost_hyperion');
    expect(proxy.alliance).toBe('alpha');
    expect(proxy.hullClass).toBe('objective');
    expect(proxy.isObjective).toBe(true);
    expect(proxy.body.pos).toBe(outpost.pos);
    expect(proxy.body.vel).toEqual({ x: 0, y: 0, z: 0 });
    expect(proxy.weapons.turrets).toEqual([]);
    expect(proxy.weapons.flakSides).toEqual([]);
    expect(proxy.hyperspace.state).toBe('ready');
    expect(proxy.inNebula).toBe(false);
    expect(proxy.destroyed).toBe(false);
    outpost.hullHp = 10;
    expect(proxy.hullHp).toBe(10);
    outpost.hullHp = 0;
    expect(proxy.destroyed).toBe(true);
  });
});

describe('selectRaiderTarget (D6/D29)', () => {
  const raider = fakeShip('omega_w1_0', 'omega', 3000);
  const outpost = createOutpostHyperion({ x: 0, y: 0, z: 0 });
  const obj = createObjectiveTargetProxy(outpost, { alliance: 'alpha' });

  it('even slots take the objective, odd slots a hero, when a hero is near', () => {
    const hero = fakeShip('alpha', 'alpha', 1000);
    expect(selectRaiderTarget(raider, 0, [hero], obj)).toBe(obj);
    expect(selectRaiderTarget(raider, 2, [hero], obj)).toBe(obj);
    expect(selectRaiderTarget(raider, 1, [hero], obj)).toBe(hero);
    expect(selectRaiderTarget(raider, 3, [hero], obj)).toBe(hero);
  });

  it('all go for the objective when no hero is within 2500 m of it', () => {
    const far = fakeShip('alpha', 'alpha', 2600);
    expect(selectRaiderTarget(raider, 1, [far], obj)).toBe(obj);
    expect(selectRaiderTarget(raider, 1, [], obj)).toBe(obj);
  });

  it('falls back to heroes when the objective is destroyed, null when none', () => {
    const hero = fakeShip('alpha', 'alpha', 1000);
    const dead = createObjectiveTargetProxy({ ...createOutpostHyperion(), destroyed: true, hullHp: 0 });
    expect(selectRaiderTarget(raider, 0, [hero], dead)).toBe(hero);
    expect(selectRaiderTarget(raider, 0, [], dead)).toBe(null);
    expect(selectRaiderTarget(raider, 0, [hero], null)).toBe(hero);
  });
});

describe('selectBestHostileTarget with 3 alliances', () => {
  it('never picks an ally and tolerates a proxy with no ship fields', () => {
    const me = fakeShip('alpha', 'alpha', 0);
    const ally = fakeShip('alpha_2', 'alpha', 100);
    const omega = fakeShip('omega', 'omega', 2000);
    const sigma = fakeShip('sigma', 'sigma', 1500);
    for (let i = 0; i < 3; i++) {
      const picked = selectBestHostileTarget(me, [ally, omega, sigma], null);
      expect(picked).not.toBe(ally);
      expect(['omega', 'sigma']).toContain(picked.id);
    }
    const proxy = createObjectiveTargetProxy(createOutpostHyperion({ x: 500, y: 0, z: 0 }), { alliance: 'sigma' });
    const picked = selectBestHostileTarget(me, [ally, proxy], null);
    expect(picked).toBe(proxy);
    expect(selectBestHostileTarget(me, [ally], null)).toBe(ally); // legacy single-candidate passthrough
  });
});

describe('runAICrewForShip forcedTarget', () => {
  it('a raider forced to the proxy attacks it for 600 ticks without throwing', () => {
    const room = new GameRoom({ id: 'wi11', seed: 7, aiEnabled: false });
    room.startMatch(7);
    room.sector.asteroids = [];
    room.sector.asteroidFragments = [];
    room.sector.munitionsDerelict = null;
    const raider = room.ships.omega;
    const outpost = createOutpostHyperion({ x: 0, y: 0, z: 0 });
    const proxy = createObjectiveTargetProxy(outpost, { alliance: 'alpha' });
    raider.body.pos = { x: 900, y: 0, z: 0 };
    raider.body.vel = { x: 0, y: 0, z: 0 };
    room.ships.alpha.body.pos = { x: -3000, y: 3000, z: 0 };
    const startDist = 900;
    let fired = 0;
    for (let i = 0; i < 600; i++) {
      runAICrewForShip(raider, [room.ships.alpha], room, DT, { helm: true, weapons: true, engineer: true }, { forcedTarget: proxy });
      expect(raider.designatedTargetId).toBe('outpost_hyperion');
      room.step(DT);
      fired += room.projectiles.filter((p) => p.shooterId === raider.id).length;
    }
    const d = Math.hypot(raider.body.pos.x, raider.body.pos.y, raider.body.pos.z);
    expect(Math.abs(d - startDist)).toBeGreaterThan(5);
    expect(fired).toBeGreaterThan(0);
  }, 30000);

  it('a destroyed forcedTarget is ignored and normal hostile selection runs', () => {
    const room = new GameRoom({ id: 'wi11b', seed: 8, aiEnabled: false });
    room.startMatch(8);
    const raider = room.ships.omega;
    const proxy = createObjectiveTargetProxy({ ...createOutpostHyperion(), destroyed: true, hullHp: 0 });
    runAICrewForShip(raider, room.getHostileShips(raider), room, DT, { helm: true, weapons: true, engineer: true }, { forcedTarget: proxy });
    expect(raider.designatedTargetId).toBe('alpha');
  });
});
