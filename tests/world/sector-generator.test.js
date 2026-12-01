import { describe, it, expect, beforeEach } from 'vitest';
import {
  generateSector,
  createSeededRng,
  updateIonNebulae,
  updateMunitionsDerelict,
  createAsteroidDebrisChunks,
  SHIP_SPAWN_POINTS,
  SHIP_SPAWN_ANGLES,
  SPAWN_SAFE_RADIUS,
  rollIonSurgeInterval,
  ION_SURGE_INTERVAL_MIN_SEC,
  ION_SURGE_INTERVAL_MAX_SEC,
  ASTEROID_WELL_SPAWN_MARGIN,
  updateAsteroidBodies,
  createAsteroidFragments,
} from '../../src/world/sector-generator.js';
import { ARENA_RADIUS, SECTOR_Z_HALF_EXTENT, DEFAULT_SPAWN_OFFSET_X, MAX_SPIN_RATE } from '../../src/physics/constants.js';
import { WeaponSystem } from '../../src/combat/weapons.js';
import { ShieldSystem } from '../../src/combat/shields.js';
import { ConduitGrid10x10 } from '../../src/systems/grid-10x10.js';

describe('Procedural Sector Generator & Hazards', () => {
  describe('Deterministic Sector Generation', () => {
    it('produces identical sector layout when given identical seed', () => {
      const sectorA = generateSector(4242);
      const sectorB = generateSector(4242);

      expect(sectorA.asteroids.length).toBe(sectorB.asteroids.length);
      expect(sectorA.asteroids[0].pos.x).toBe(sectorB.asteroids[0].pos.x);
      expect(sectorA.asteroids[0].pos.y).toBe(sectorB.asteroids[0].pos.y);
      expect(sectorA.debrisFields.length).toBe(sectorB.debrisFields.length);
      expect(sectorA.munitionsDerelict.pos.x).toBe(sectorB.munitionsDerelict.pos.x);
    });

    it('produces different layouts for different seeds', () => {
      const sectorA = generateSector(1111);
      const sectorB = generateSector(9999);

      expect(sectorA.asteroids[0].pos.x).not.toBe(sectorB.asteroids[0].pos.x);
    });

    it('generates 14 to 18 craggy asteroids with ore veins', () => {
      const sector = generateSector(12345);
      expect(sector.asteroids.length).toBeGreaterThanOrEqual(14);
      expect(sector.asteroids.length).toBeLessThanOrEqual(18);

      for (const ast of sector.asteroids) {
        expect(ast.radius).toBeGreaterThanOrEqual(140);
        expect(ast.radius).toBeLessThanOrEqual(360);
        expect(ast.vertices.length).toBeGreaterThanOrEqual(8);
        expect(ast.oreVeins.length).toBeGreaterThanOrEqual(1);
      }
    });

    it('Phase 12: verifies expanded arena radius (7875m), Z half-extent (2250m), spawn points (±3300m), and safe radius (1125m)', () => {
      expect(ARENA_RADIUS).toBe(7875);
      expect(SECTOR_Z_HALF_EXTENT).toBe(2250);
      expect(DEFAULT_SPAWN_OFFSET_X).toBe(3300);
      expect(SPAWN_SAFE_RADIUS).toBe(1125);
      expect(SHIP_SPAWN_POINTS).toEqual([
        { x: -3300, y: 0, z: 0 },
        { x: 3300, y: 0, z: 0 },
      ]);
      const sector = generateSector(42);
      expect(sector.arenaRadius).toBe(7875);
    });

    it('enforces SPAWN_SAFE_RADIUS (750m) exclusion zone for all celestial bodies across 50+ seeds', () => {
      const seedsToTest = [];
      for (let s = 1; s <= 50; s++) seedsToTest.push(s);
      seedsToTest.push(12345);
      seedsToTest.push(1731427200000); // large timestamp seed
      seedsToTest.push(987654321);

      for (const seed of seedsToTest) {
        const sector = generateSector(seed);

        // Check asteroids: edge-to-spawn clearance >= SPAWN_SAFE_RADIUS (600m) in 3D
        for (const ast of sector.asteroids) {
          for (const sp of SHIP_SPAWN_POINTS) {
            const dist = Math.hypot(ast.pos.x - sp.x, ast.pos.y - sp.y, (ast.pos.z ?? 0) - (sp.z ?? 0));
            expect(dist - ast.radius).toBeGreaterThanOrEqual(SPAWN_SAFE_RADIUS - 1e-4);
          }
        }

        // Check debris chunks: edge-to-spawn clearance >= SPAWN_SAFE_RADIUS (600m) in 3D
        for (const field of sector.debrisFields) {
          for (const chunk of field.debrisChunks) {
            for (const sp of SHIP_SPAWN_POINTS) {
              const dist = Math.hypot(chunk.pos.x - sp.x, chunk.pos.y - sp.y, (chunk.pos.z ?? 0) - (sp.z ?? 0));
              expect(dist - chunk.radius).toBeGreaterThanOrEqual(SPAWN_SAFE_RADIUS - 1e-4);
            }
          }
        }

        // Check gravity wells center: center distance >= 950m in 3D
        for (const well of sector.gravityWells) {
          for (const sp of SHIP_SPAWN_POINTS) {
            const dist = Math.hypot(well.pos.x - sp.x, well.pos.y - sp.y, (well.pos.z ?? 0) - (sp.z ?? 0));
            expect(dist).toBeGreaterThanOrEqual(950 - 1e-4);
          }
        }

        // Check ion nebulae: edge-to-spawn clearance >= SPAWN_SAFE_RADIUS (600m) in 3D
        for (const neb of sector.ionNebulae) {
          for (const sp of SHIP_SPAWN_POINTS) {
            const dist = Math.hypot(neb.pos.x - sp.x, neb.pos.y - sp.y, (neb.pos.z ?? 0) - (sp.z ?? 0));
            expect(dist - neb.radius).toBeGreaterThanOrEqual(SPAWN_SAFE_RADIUS - 1e-4);
          }
        }

        // Check munitions derelict: edge-to-spawn clearance >= SPAWN_SAFE_RADIUS (600m) in 3D
        if (sector.munitionsDerelict) {
          const derelict = sector.munitionsDerelict;
          for (const sp of SHIP_SPAWN_POINTS) {
            const dist = Math.hypot(derelict.pos.x - sp.x, derelict.pos.y - sp.y, (derelict.pos.z ?? 0) - (sp.z ?? 0));
            expect(dist - derelict.radius).toBeGreaterThanOrEqual(SPAWN_SAFE_RADIUS - 1e-4);
          }
        }
      }
    });

    it('generates toned-down environmental hazard parameters', () => {
      const sector = generateSector(12345);

      // Gravity wells
      expect(sector.gravityWells.length).toBeGreaterThanOrEqual(1);
      for (const well of sector.gravityWells) {
        expect(well.mass).toBeGreaterThanOrEqual(875);
        expect(well.mass).toBeLessThanOrEqual(1500);
        expect(well.pullRadius).toBe(1500);
        expect(well.eventHorizonRadius).toBe(87.5);
        expect(well.epsilon).toBe(62.5);
      }

      // Debris chunks
      expect(sector.debrisFields.length).toBeGreaterThanOrEqual(1);
      for (const field of sector.debrisFields) {
        for (const chunk of field.debrisChunks) {
          expect(chunk.mass).toBeGreaterThanOrEqual(80);
          expect(chunk.mass).toBeLessThanOrEqual(240);
        }
      }

      // Ion Nebulae
      expect(sector.ionNebulae.length).toBeGreaterThanOrEqual(1);
      for (const neb of sector.ionNebulae) {
        expect(neb.surgeInterval).toBe(rollIonSurgeInterval(sector.seed, neb.id, 0));
      }
    });

    it('spawns debris fields with >=80% probability across 100 seeds, and default seed 12345 has 2 fields', () => {
      const defaultSector = generateSector(12345);
      expect(defaultSector.debrisFields.length).toBe(2);

      let sectorsWithDebris = 0;
      for (let s = 1; s <= 100; s++) {
        const sec = generateSector(s * 7919);
        if (sec.debrisFields.length >= 1) {
          sectorsWithDebris++;
        }
      }

      // Must be >= 80%
      expect(sectorsWithDebris).toBeGreaterThanOrEqual(80);
    });

    it('does not generate solarFlare on sector object', () => {
      const sector = generateSector(12345);
      expect(sector.solarFlare).toBeUndefined();
    });
  });

  describe('Ion Storm Nebulae', () => {
    it('marks ships inside nebula and triggers periodic tile rotations on 10x10 grid', () => {
      const nebula = {
        id: 'nebula_1',
        pos: { x: 0, y: 0 },
        radius: 500,
        surgeInterval: 2.0,
        surgeTimer: 1.95,
      };

      const grid = new ConduitGrid10x10('frigate');
      const ship = {
        id: 'ship_in_nebula',
        pos: { x: 100, y: 100 }, // Inside 500m radius
        inNebula: false,
        grid,
      };

      // Step by 0.1s: crosses surgeInterval (1.95 + 0.1 = 2.05 >= 2.0)
      updateIonNebulae([nebula], [ship], 0.1);

      expect(ship.inNebula).toBe(true);
      expect(nebula.surgeTimer).toBe(0); // Reset after surge
    });

    function makeNebula(overrides = {}) {
      return {
        id: 'nebula_t',
        pos: { x: 0, y: 0, z: 0 },
        radius: 500,
        surgeInterval: 12.0,
        surgeTimer: 0,
        surgeCount: 0,
        ...overrides,
      };
    }

    function makeShields(hp) {
      const sh = new ShieldSystem('frigate'); // maxHp 200 per quadrant
      sh.hp = { ...hp };
      return sh;
    }

    it('advances the surge timer with no ships inside and returns no surges', () => {
      const neb = makeNebula({ surgeTimer: 1.0 });
      const surges = updateIonNebulae([neb], [], 0.5);
      expect(neb.surgeTimer).toBeCloseTo(1.5, 10);
      expect(surges).toEqual([]);
    });

    it('advances the surge timer exactly once per call when two ships are inside (regression)', () => {
      const neb = makeNebula({ surgeTimer: 0 });
      const a = { id: 'alpha', pos: { x: 10, y: 0, z: 0 } };
      const b = { id: 'omega', pos: { x: -10, y: 0, z: 0 } };
      updateIonNebulae([neb], [a, b], 0.5);
      expect(neb.surgeTimer).toBeCloseTo(0.5, 10);
      expect(a.inNebula).toBe(true);
      expect(b.inNebula).toBe(true);
    });

    it('drains 50% of every shield quadrant for ships inside, leaves outside ships untouched, and returns surge records', () => {
      const neb = makeNebula({ surgeTimer: 11.95 });
      const insideShields = makeShields({ fore: 100, aft: 30, port: 0, starboard: 200 });
      const outsideShields = makeShields({ fore: 100, aft: 30, port: 0, starboard: 200 });
      const tiles = [{ row: 1, col: 2 }];
      const grid = { calls: 0, applyIonStormSurge() { this.calls += 1; return tiles; } };
      const inside = { id: 'alpha', pos: { x: 100, y: 0, z: 0 }, shields: insideShields, grid };
      const outsideGrid = { calls: 0, applyIonStormSurge() { this.calls += 1; return []; } };
      const outside = { id: 'omega', pos: { x: 4000, y: 0, z: 0 }, shields: outsideShields, grid: outsideGrid };

      const surges = updateIonNebulae([neb], [inside, outside], 0.1);

      expect(inside.inNebula).toBe(true);
      expect(inside.currentNebulaId).toBe('nebula_t');
      expect(outside.inNebula).toBe(false);
      expect(insideShields.hp).toEqual({ fore: 50, aft: 15, port: 0, starboard: 100 });
      expect(outsideShields.hp).toEqual({ fore: 100, aft: 30, port: 0, starboard: 200 });
      expect(grid.calls).toBe(1);
      expect(outsideGrid.calls).toBe(0);
      expect(neb.surgeTimer).toBe(0);
      expect(neb.surgeCount).toBe(1);

      expect(surges).toHaveLength(1);
      expect(surges[0].nebula).toBe(neb);
      expect(surges[0].ships).toHaveLength(1);
      expect(surges[0].ships[0].ship).toBe(inside);
      expect(surges[0].ships[0].drained).toEqual({ fore: 50, aft: 15, port: 0, starboard: 100 });
      expect(surges[0].ships[0].tiles).toEqual(tiles);
    });

    it('increments surgeCount on each surge and reports an empty-ship surge record when nobody is inside', () => {
      const neb = makeNebula({ surgeTimer: 0 });
      const surges1 = updateIonNebulae([neb], [], 12.0);
      expect(neb.surgeCount).toBe(1);
      expect(surges1).toHaveLength(1);
      expect(surges1[0].ships).toEqual([]);

      const surges2 = updateIonNebulae([neb], [], neb.surgeInterval); // interval was re-rolled after surge 1
      expect(neb.surgeCount).toBe(2);
      expect(surges2).toHaveLength(1);
    });

    it('guards partial ship objects (no grid, no shields) during a surge', () => {
      const neb = makeNebula({ surgeTimer: 11.99 });
      const bare = { id: 'bare', pos: { x: 0, y: 0, z: 0 } };
      const surges = updateIonNebulae([neb], [bare], 0.1);
      expect(surges[0].ships[0].drained).toBeNull();
      expect(surges[0].ships[0].tiles).toEqual([]);
    });
  });

  describe('Ion nebula sector generation', () => {
    it('generates nebula radii in [665, 980] with clearance from both spawns over 100 seeds', () => {
      let count = 0;
      for (let s = 1; s <= 100; s++) {
        const sector = generateSector(s * 131);
        for (const neb of sector.ionNebulae) {
          count++;
          expect(neb.radius).toBeGreaterThanOrEqual(665);
          expect(neb.radius).toBeLessThanOrEqual(980);
          expect(neb.surgeInterval).toBeGreaterThanOrEqual(ION_SURGE_INTERVAL_MIN_SEC);
          expect(neb.surgeInterval).toBeLessThanOrEqual(ION_SURGE_INTERVAL_MAX_SEC);
          expect(neb.surgeInterval).toBe(rollIonSurgeInterval(sector.seed, neb.id, 0));
          expect(neb.surgeTimer).toBe(0);
          expect(neb.seed).toBe(sector.seed);
          expect(neb.surgeWarningSec).toBe(3.5);
          expect(neb.surgeCount).toBe(0);
          for (const sp of SHIP_SPAWN_POINTS) {
            const dist = Math.hypot(neb.pos.x - sp.x, neb.pos.y - sp.y, (neb.pos.z ?? 0) - (sp.z ?? 0));
            expect(dist - neb.radius).toBeGreaterThanOrEqual(SPAWN_SAFE_RADIUS - 1e-4);
          }
          expect(Math.hypot(neb.pos.x, neb.pos.y, neb.pos.z ?? 0) + neb.radius).toBeLessThan(sector.arenaRadius);
        }
      }
      expect(count).toBeGreaterThan(100);
    });

    it('starts every nebula at surgeTimer 0 with a random interval, so consecutive nebulae de-synchronise', () => {
      let checked = 0;
      const intervals = new Set();
      for (let s = 1; s <= 200 && checked < 5; s++) {
        const sector = generateSector(s);
        if (sector.ionNebulae.length < 2) continue;
        checked++;
        sector.ionNebulae.forEach((neb) => {
          expect(neb.surgeTimer).toBe(0);
          intervals.add(neb.surgeInterval);
        });
      }
      expect(checked).toBeGreaterThan(0);
      expect(intervals.size).toBeGreaterThan(1);
    });
  });

  describe('Random ion surge interval (12-48 s per cycle)', () => {
    it('keeps every interval within [12, 48] over 200 (seed, nebula, surgeCount) combos', () => {
      let sum = 0;
      let count = 0;
      for (let seed = 1; seed <= 25; seed++) {
        for (const id of ['nebula_0', 'nebula_1']) {
          for (let surgeCount = 0; surgeCount < 4; surgeCount++) {
            const interval = rollIonSurgeInterval(seed, id, surgeCount);
            expect(interval).toBeGreaterThanOrEqual(12);
            expect(interval).toBeLessThanOrEqual(48);
            sum += interval;
            count++;
          }
        }
      }
      expect(count).toBe(200);
      expect(ION_SURGE_INTERVAL_MIN_SEC).toBe(12);
      expect(ION_SURGE_INTERVAL_MAX_SEC).toBe(48);
      const mean = sum / count;
      expect(mean).toBeGreaterThan(27);
      expect(mean).toBeLessThan(33);
    });

    it('is deterministic for the same inputs and varies with each input', () => {
      expect(rollIonSurgeInterval(4242, 'nebula_0', 3)).toBe(rollIonSurgeInterval(4242, 'nebula_0', 3));
      const a = rollIonSurgeInterval(4242, 'nebula_0', 0);
      const b = rollIonSurgeInterval(4242, 'nebula_0', 1);
      const c = rollIonSurgeInterval(4242, 'nebula_1', 0);
      const d = rollIonSurgeInterval(4243, 'nebula_0', 0);
      expect(new Set([a, b, c, d]).size).toBe(4);
    });

    it('re-rolls the interval after a surge from the new surgeCount', () => {
      const neb = { id: 'nebula_t', seed: 777, pos: { x: 0, y: 0, z: 0 }, radius: 500, surgeInterval: 12.0, surgeWarningSec: 3.5, surgeTimer: 11.99, surgeCount: 0 };
      updateIonNebulae([neb], [], 0.1);
      expect(neb.surgeCount).toBe(1);
      expect(neb.surgeTimer).toBe(0);
      expect(neb.surgeInterval).toBe(rollIonSurgeInterval(777, 'nebula_t', 1));
      expect(neb.surgeInterval).toBeGreaterThanOrEqual(12);
      expect(neb.surgeInterval).toBeLessThanOrEqual(48);
    });

    it('falls back to the 12 s minimum when surgeInterval is missing', () => {
      const neb = { id: 'nebula_t', pos: { x: 0, y: 0, z: 0 }, radius: 500, surgeTimer: 11.99 };
      updateIonNebulae([neb], [], 0.1);
      expect(neb.surgeCount).toBe(1);
      expect(neb.surgeInterval).toBe(rollIonSurgeInterval(0, 'nebula_t', 1));
    });
  });

  describe('ShieldSystem ion surge drain', () => {
    it('drains a fraction of every quadrant, including unpowered quadrants', () => {
      const sh = new ShieldSystem('frigate');
      sh.hp = { fore: 100, aft: 100, port: 100, starboard: 100 };
      sh.updatePower({ shields_fore: 1, shields_aft: 1, shields_port: 0, shields_starboard: 1 });
      expect(sh.isQuadrantPowered('port')).toBe(false);

      const drained = sh.applyIonSurgeDrain(0.5);
      expect(sh.hp).toEqual({ fore: 50, aft: 50, port: 50, starboard: 50 });
      expect(drained).toEqual({ fore: 50, aft: 50, port: 50, starboard: 50 });
    });
  });

  describe('Orbital Munitions Derelict (Automatic Resupply)', () => {
    let derelict;
    let ship;

    beforeEach(() => {
      derelict = {
        id: 'derelict_alpha',
        pos: { x: 500, y: 500 },
        vel: { x: 0, y: 0 },
        resupplyRange: 150,
        resupplyInterval: 1.0,
        progressByShip: {},
      };

      const weapons = new WeaponSystem('frigate');
      weapons.magazine = 2; // Low ammo

      ship = {
        id: 'ship_tractor',
        pos: { x: 500, y: 540 }, // 40m centre distance (0m surface gap, within 100m)
        vel: { x: 5, y: 0 },
        powerMap: { reactorOnline: true },
        weapons,
      };
    });

    it('automatically resupplies +1 torpedo per second without cargo_tractor power', () => {
      expect(ship.weapons.magazine).toBe(2);

      // Advance by 0.9 seconds: not yet complete
      for (let i = 0; i < 9; i++) {
        updateMunitionsDerelict(derelict, [ship], 0.1);
      }
      expect(ship.weapons.magazine).toBe(2);
      expect(derelict.progressByShip[ship.id]).toBeCloseTo(0.9, 2);

      // Next 0.2s completes the 1.0s interval and preserves 0.1s remainder
      const events = updateMunitionsDerelict(derelict, [ship], 0.2);
      expect(events.length).toBe(1);
      expect(events[0].type).toBe('resupply_complete');
      expect(events[0].amount).toBe(1);
      expect(ship.weapons.magazine).toBe(3);
      expect(derelict.progressByShip[ship.id]).toBeCloseTo(0.1, 2);
    });

    it('continues resupplying during high-speed flyby while in range', () => {
      ship.vel.x = 60;
      const events = updateMunitionsDerelict(derelict, [ship], 1.0);
      expect(events).toHaveLength(1);
      expect(ship.weapons.magazine).toBe(3);
      expect(ship.resupplyStatus.state).toBe('docking');
    });

    it('stops and resets progress immediately when moving out of range', () => {
      for (let i = 0; i < 6; i++) {
        updateMunitionsDerelict(derelict, [ship], 0.1);
      }
      expect(derelict.progressByShip[ship.id]).toBeCloseTo(0.6, 2);

      ship.pos.y = 800; // 300m centre dist -> 175m surface gap (> 150m range)
      updateMunitionsDerelict(derelict, [ship], 0.1);
      expect(derelict.progressByShip[ship.id]).toBe(0);
      expect(ship.resupplyStatus).toBeNull();
    });

    it('resets progress if reactor goes offline', () => {
      for (let i = 0; i < 6; i++) {
        updateMunitionsDerelict(derelict, [ship], 0.1);
      }
      expect(derelict.progressByShip[ship.id]).toBeCloseTo(0.6, 2);

      ship.powerMap.reactorOnline = false;
      updateMunitionsDerelict(derelict, [ship], 0.1);
      expect(derelict.progressByShip[ship.id]).toBe(0);
      expect(ship.resupplyStatus.state).toBe('unpowered');
    });
  });

  describe('Destructible Asteroids & Dynamic Debris Chunks', () => {
    it('initializes maxHp, hp, and destroyed: false on every generated asteroid', () => {
      const sector = generateSector(12345);
      expect(sector.asteroids.length).toBeGreaterThan(0);

      for (const ast of sector.asteroids) {
        expect(ast.maxHp).toBe(Math.round(ast.radius * 2.5));
        expect(ast.hp).toBe(Math.round(ast.radius * 2.5));
        expect(ast.destroyed).toBe(false);
      }
    });

    it('createAsteroidDebrisChunks spawns dynamic cover chunks with radius in 20..44, mass in 200..450, and radial ejection at 35..120 m/s', () => {
      const asteroid = {
        id: 'ast_test_99',
        pos: { x: 500, y: -300 },
        radius: 120,
      };
      const impactPos = { x: 620, y: -300 };

      // Chip damage chunks (count = 2)
      const chipChunks = createAsteroidDebrisChunks(asteroid, impactPos, 2);
      expect(chipChunks.length).toBe(2);

      for (const chunk of chipChunks) {
        expect(chunk.id).toContain('ast_test_99');
        expect(chunk.radius).toBeGreaterThanOrEqual(20);
        expect(chunk.radius).toBeLessThanOrEqual(44);
        expect(chunk.mass).toBeGreaterThanOrEqual(200);
        expect(chunk.mass).toBeLessThanOrEqual(450);

        const speed = Math.hypot(chunk.vel.x, chunk.vel.y);
        expect(speed).toBeGreaterThanOrEqual(35);
        expect(speed).toBeLessThanOrEqual(120);

        // Positioned outside asteroid radius
        const distFromCenter = Math.hypot(chunk.pos.x - asteroid.pos.x, chunk.pos.y - asteroid.pos.y);
        expect(distFromCenter).toBeGreaterThanOrEqual(asteroid.radius);

        expect(chunk.vertices.length).toBe(4);
        expect(chunk.angle).toBeDefined();
        expect(chunk.omega).toBeDefined();
      }

      // Shatter chunks (count = 6)
      const shatterChunks = createAsteroidDebrisChunks(asteroid, null, 6);
      expect(shatterChunks.length).toBe(6);
      for (const chunk of shatterChunks) {
        expect(chunk.radius).toBeGreaterThanOrEqual(20);
        expect(chunk.radius).toBeLessThanOrEqual(44);
        expect(chunk.mass).toBeGreaterThanOrEqual(200);
        expect(chunk.mass).toBeLessThanOrEqual(450);
        const speed = Math.hypot(chunk.vel.x, chunk.vel.y);
        expect(speed).toBeGreaterThanOrEqual(35);
        expect(speed).toBeLessThanOrEqual(120);
      }
    });
  });

  describe('3D Sector Coordinates & Vertical Distribution', () => {
    it('generates asteroids with an explicit mix above z > 150 and below z < -150', () => {
      const sector = generateSector(12345);

      const aboveAsteroids = sector.asteroids.filter(a => a.pos.z > 150);
      const belowAsteroids = sector.asteroids.filter(a => a.pos.z < -150);

      expect(aboveAsteroids.length).toBeGreaterThanOrEqual(4);
      expect(belowAsteroids.length).toBeGreaterThanOrEqual(4);

      // Verify all asteroids have valid numeric z coordinates and vertices match pos.z
      for (const ast of sector.asteroids) {
        expect(typeof ast.pos.z).toBe('number');
        expect(Number.isFinite(ast.pos.z)).toBe(true);
        for (const v of ast.vertices) {
          expect(v.z).toBe(ast.pos.z);
        }
      }
    });

    it('distributes celestial bodies, debris, nebulae, and derelict across 3D space with z != 0', () => {
      const sector = generateSector(12345);

      // Gravity wells have z != 0
      expect(sector.gravityWells.length).toBeGreaterThan(0);
      for (const well of sector.gravityWells) {
        expect(typeof well.pos.z).toBe('number');
        expect(well.pos.z).not.toBe(0);
      }

      // Ion Nebulae have z != 0
      expect(sector.ionNebulae.length).toBeGreaterThan(0);
      for (const neb of sector.ionNebulae) {
        expect(typeof neb.pos.z).toBe('number');
        expect(neb.pos.z).not.toBe(0);
      }

      // Munitions derelict has 3D position and subtle 3D velocity drift
      expect(typeof sector.munitionsDerelict.pos.z).toBe('number');
      expect(sector.munitionsDerelict.pos.z).toBe(0); // Orbital plane anchor for baseline resupply compatibility
      expect(typeof sector.munitionsDerelict.vel.z).toBe('number');
      expect(sector.munitionsDerelict.vel.z).not.toBe(0);

      // Debris chunks have 3D pos and vel
      for (const field of sector.debrisFields) {
        for (const chunk of field.debrisChunks) {
          expect(typeof chunk.pos.z).toBe('number');
          expect(typeof chunk.vel.z).toBe('number');
        }
      }
    });

    it('createAsteroidDebrisChunks assigns 3D z position matching asteroid.pos.z and 3D velocity spread', () => {
      const asteroid = {
        id: 'ast_3d_test',
        pos: { x: 300, y: -200, z: 250 },
        radius: 90,
      };

      const chunks = createAsteroidDebrisChunks(asteroid, null, 4);
      expect(chunks.length).toBe(4);
      for (const chunk of chunks) {
        expect(chunk.pos.z).toBeCloseTo(250, 0);
        expect(typeof chunk.vel.z).toBe('number');
      }
    });

    it('SHIP_SPAWN_ANGLES orient ships counter-clockwise (Alpha facing South +PI/2, Omega facing North -PI/2)', () => {
      expect(SHIP_SPAWN_ANGLES[0]).toBeCloseTo(Math.PI / 2, 5);
      expect(SHIP_SPAWN_ANGLES[1]).toBeCloseTo(-Math.PI / 2, 5);

      // In Three.js / Spectator screen coordinates (X = x, Y_screen = -y), verify CCW orbital cross product: r_screen x f_screen > 0
      const alphaCross = SHIP_SPAWN_POINTS[0].x * (-Math.sin(SHIP_SPAWN_ANGLES[0])) - (-SHIP_SPAWN_POINTS[0].y) * Math.cos(SHIP_SPAWN_ANGLES[0]);
      const omegaCross = SHIP_SPAWN_POINTS[1].x * (-Math.sin(SHIP_SPAWN_ANGLES[1])) - (-SHIP_SPAWN_POINTS[1].y) * Math.cos(SHIP_SPAWN_ANGLES[1]);
      expect(alphaCross).toBeGreaterThan(0);
      expect(omegaCross).toBeGreaterThan(0);
    });
  });
});

describe('Asteroid well relocation & rigid-body drift (WI-2)', () => {
  const mkAst = (over = {}) => ({
    id: 'a', shapeSeed: 7, pos: { x: 1000, y: 0, z: 0 }, radius: 100,
    vertices: [{ x: 1100, y: 0, z: 0 }, { x: 900, y: 0, z: 0 }], destroyed: false, ...over,
  });
  const well = { pos: { x: 0, y: 0, z: 0 }, mass: 500, epsilon: 25, pullRadius: 750 };

  it('keeps every asteroid clear of wells and of each other (seeds 1..50)', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const sec = generateSector(seed);
      for (const a of sec.asteroids) {
        expect(a.vel).toBeUndefined();
        expect(a.awake).toBeUndefined();
        expect(a.angVel).toBeUndefined();
        expect(a.spinQ).toBeUndefined();
        for (const w of sec.gravityWells) {
          const d = Math.hypot(a.pos.x - w.pos.x, a.pos.y - w.pos.y, a.pos.z - w.pos.z);
          expect(d).toBeGreaterThanOrEqual((w.pullRadius ?? 750) + a.radius + ASTEROID_WELL_SPAWN_MARGIN - 1e-6);
        }
      }
      for (let i = 0; i < sec.asteroids.length; i++) {
        for (let j = i + 1; j < sec.asteroids.length; j++) {
          const a = sec.asteroids[i], b = sec.asteroids[j];
          const d = Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y, a.pos.z - b.pos.z);
          expect(d).toBeGreaterThanOrEqual(a.radius + b.radius - 1e-6);
        }
      }
    }
  });

  it('is deterministic', () => {
    expect(generateSector(42).asteroids.map(a => a.pos)).toEqual(generateSector(42).asteroids.map(a => a.pos));
  });

  it('leaves a sleeping asteroid byte-identical', () => {
    const a = mkAst();
    const clone = JSON.parse(JSON.stringify(a));
    updateAsteroidBodies([a], 1 / 60, [well]);
    expect(a).toEqual(clone);
  });

  it('moves an awake asteroid and translates its vertices', () => {
    const a = mkAst({ pos: { x: 3000, y: 0, z: 0 }, vertices: [{ x: 3100, y: 0, z: 0 }], awake: true, vel: { x: 10, y: 0, z: 0 } });
    updateAsteroidBodies([a], 1, []);
    expect(a.pos.x).toBeCloseTo(3010, 6);
    expect(a.vertices[0].x).toBeCloseTo(3110, 6);
  });

  it('has no gravity outside the pull radius and gravity inside 0.7R', () => {
    const far = mkAst({ pos: { x: 2000, y: 0, z: 0 }, vertices: [], awake: true, vel: { x: 0, y: 0, z: 0 } });
    for (let i = 0; i < 600; i++) updateAsteroidBodies([far], 1 / 60, [well]);
    expect(far.vel).toEqual({ x: 0, y: 0, z: 0 });
    const near = mkAst({ pos: { x: 400, y: 0, z: 0 }, vertices: [], awake: true, vel: { x: 0, y: 0, z: 0 } });
    updateAsteroidBodies([near], 1 / 60, [well]);
    expect(near.vel.x).toBeLessThan(0);
  });

  it('vertices follow a manual position change', () => {
    const a = mkAst({ pos: { x: 3000, y: 0, z: 0 }, vertices: [{ x: 3100, y: 0, z: 0 }] });
    updateAsteroidBodies([a], 1 / 60, []);
    a.pos = { x: 3050, y: 20, z: 0 };
    updateAsteroidBodies([a], 1 / 60, []);
    expect(a.vertices[0].x).toBeCloseTo(3150, 6);
    expect(a.vertices[0].y).toBeCloseTo(20, 6);
  });

  it('integrates spinQ and keeps it unit length', () => {
    const a = mkAst({ pos: { x: 3000, y: 0, z: 0 }, vertices: [], awake: true, vel: { x: 0, y: 0, z: 0 }, angVel: { x: 0.3, y: 0.5, z: 0.7 } });
    for (let i = 0; i < 120; i++) updateAsteroidBodies([a], 1 / 60, []);
    const q = a.spinQ;
    expect(q).toBeDefined();
    expect(Math.hypot(q.x, q.y, q.z, q.w)).toBeCloseTo(1, 9);
    expect(q.w).toBeLessThan(1);
  });

  it('marks out-of-bounds asteroids destroyed', () => {
    const a = mkAst({ id: 'oob', pos: { x: ARENA_RADIUS - 1, y: 0, z: 0 }, vertices: [], awake: true, vel: { x: 100, y: 0, z: 0 } });
    const removed = updateAsteroidBodies([a], 1, []);
    expect(removed).toEqual(['oob']);
    expect(a.destroyed).toBe(true);
    expect(a.destroyCause).toBe('out_of_bounds');
  });

  it('createAsteroidFragments honours spinQ for pivots and sets parentSpinQ', () => {
    const base = mkAst({ pos: { x: 0, y: 0, z: 0 } });
    const plain = createAsteroidFragments(base, { breakTime: 3, rng: createSeededRng(1) });
    const ident = createAsteroidFragments({ ...base, spinQ: { x: 0, y: 0, z: 0, w: 1 } }, { breakTime: 3, rng: createSeededRng(1) });
    ident.forEach((f, i) => {
      expect(f.pos.x).toBeCloseTo(plain[i].pos.x, 9);
      expect(f.pos.y).toBeCloseTo(plain[i].pos.y, 9);
      expect(f.pos.z).toBeCloseTo(plain[i].pos.z, 9);
    });
    expect(plain[0].parentSpinQ).toBeUndefined();
    const s = Math.SQRT1_2;
    const spun = createAsteroidFragments({ ...base, spinQ: { x: s, y: 0, z: 0, w: s } }, { breakTime: 3, rng: createSeededRng(1) });
    expect(spun[0].parentSpinQ).toEqual({ x: s, y: 0, z: 0, w: s });
    const moved = spun.some((f, i) => Math.hypot(f.pos.x - plain[i].pos.x, f.pos.y - plain[i].pos.y, f.pos.z - plain[i].pos.z) > 1);
    expect(moved).toBe(true);
  });
});

describe('Asteroid minimal-move relocation (WI-8)', () => {
  it('moves relocated asteroids at most 2250 m unless the random fallback was used', () => {
    let fallbacks = 0;
    let moved = 0;
    for (let seed = 1; seed <= 50; seed++) {
      const stats = { fallbacks: 0 };
      const before = generateSector(seed, { skipWellRelocation: true });
      const after = generateSector(seed, { relocationStats: stats });
      fallbacks += stats.fallbacks;
      let big = 0;
      after.asteroids.forEach((a, i) => {
        const b = before.asteroids[i];
        const d = Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y, a.pos.z - b.pos.z);
        if (d > 0) moved++;
        if (d > 2250) big++;
      });
      expect(big).toBeLessThanOrEqual(stats.fallbacks);
    }
    expect(moved).toBeGreaterThan(0);
    console.log('relocation fallbacks (seeds 1..50):', fallbacks, 'moved:', moved);
  });
});
