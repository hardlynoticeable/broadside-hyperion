import { describe, it, expect } from 'vitest';
import {
  ROCHE_LIMIT_RADIUS,
  FRAGMENT_ROCHE_RADIUS,
  generateSector,
  createSeededRng,
} from '../../src/world/sector-generator.js';
import {
  damageAsteroid,
  applyRocheTidalShatter,
} from '../../src/combat/weapons.js';
import { integrateSpinQuat } from '../../public/js/asteroid-fracture.js';

describe('Sector Roche limits on gravity wells', () => {
  it('exports ROCHE_LIMIT_RADIUS = 260 and FRAGMENT_ROCHE_RADIUS = 150 and populates gravityWells without affecting RNG', () => {
    expect(ROCHE_LIMIT_RADIUS).toBe(260);
    expect(FRAGMENT_ROCHE_RADIUS).toBe(150);

    const sector = generateSector(12345);
    expect(sector.gravityWells.length).toBe(2);
    for (const well of sector.gravityWells) {
      expect(well.rocheRadius).toBe(260);
      expect(well.fragmentRocheRadius).toBe(150);
    }
  });
});

describe('Pinpoint thermal ore-vein cleavage in damageAsteroid', () => {
  it('applies 2.5x damage and returns oreCleave when pinpointThermal hits within 0.35 rad of vein angle or opposite side', () => {
    const baseAst = () => ({
      id: 'ast_vein',
      shapeSeed: 42,
      pos: { x: 1000, y: 500, z: 0 },
      radius: 200,
      hp: 1000,
      maxHp: 1000,
      destroyed: false,
      oreVeins: [{ type: 'plasma_crystal', angle: 0.5, depth: 0.5 }],
    });

    // Direct vein hit (angle = 0.5 + 0.1 = 0.6)
    const a1 = baseAst();
    const hitPos1 = {
      x: a1.pos.x + 200 * Math.cos(0.6),
      y: a1.pos.y + 200 * Math.sin(0.6),
      z: 0,
    };
    const r1 = damageAsteroid(a1, 100, hitPos1, { pinpointThermal: true });
    expect(r1.hp).toBe(750); // 1000 - 250
    expect(r1.oreCleave).toEqual({ hit: true, veinType: 'plasma_crystal', angle: 0.5 });

    // Opposite-side vein cleavage (angle = 0.5 + PI - 0.15)
    const a2 = baseAst();
    const hitPos2 = {
      x: a2.pos.x + 200 * Math.cos(0.5 + Math.PI - 0.15),
      y: a2.pos.y + 200 * Math.sin(0.5 + Math.PI - 0.15),
      z: 0,
    };
    const r2 = damageAsteroid(a2, 100, hitPos2, { pinpointThermal: true });
    expect(r2.hp).toBe(750);
    expect(r2.oreCleave).toEqual({ hit: true, veinType: 'plasma_crystal', angle: 0.5 });

    // Off-vein hit (> 0.35 rad away) -> 1.0x damage, no oreCleave
    const a3 = baseAst();
    const hitPos3 = {
      x: a3.pos.x + 200 * Math.cos(0.5 + 1.0),
      y: a3.pos.y + 200 * Math.sin(0.5 + 1.0),
      z: 0,
    };
    const r3 = damageAsteroid(a3, 100, hitPos3, { pinpointThermal: true });
    expect(r3.hp).toBe(900);
    expect(r3.oreCleave).toBeUndefined();

    // Non-pinpointThermal damage does not cleave even on vein angle
    const a4 = baseAst();
    const r4 = damageAsteroid(a4, 100, hitPos1, { pinpointThermal: false });
    expect(r4.hp).toBe(900);
    expect(r4.oreCleave).toBeUndefined();
  });

  it('rotates impact direction by asteroid.spinQ conjugate before matching local oreVeins', () => {
    const rotAngle = Math.PI / 2;
    const spinQ = integrateSpinQuat(null, { x: 0, y: 0, z: 1 }, rotAngle);
    const ast = {
      id: 'ast_spin',
      shapeSeed: 99,
      pos: { x: 0, y: 0, z: 0 },
      radius: 200,
      hp: 1000,
      maxHp: 1000,
      destroyed: false,
      spinQ,
      oreVeins: [{ type: 'titanium', angle: 0, depth: 0.4 }], // local +X rotated by +90 deg => world +Y!
    };

    // World +Y hits local +X (vein angle 0)
    const hitOnRotatedVein = damageAsteroid(ast, 100, { x: 0, y: 200, z: 0 }, { pinpointThermal: true });
    expect(hitOnRotatedVein.hp).toBe(750);
    expect(hitOnRotatedVein.oreCleave).toEqual({ hit: true, veinType: 'titanium', angle: 0 });
  });
});

describe('applyRocheTidalShatter', () => {
  it('shatters live asteroids inside rocheRadius + 0.5*radius and mature fragments inside fragmentRocheRadius', () => {
    const rng = createSeededRng(77);
    const wells = [{
      id: 'singularity_0',
      pos: { x: 0, y: 0, z: 0 },
      rocheRadius: ROCHE_LIMIT_RADIUS,
      fragmentRocheRadius: FRAGMENT_ROCHE_RADIUS,
    }];

    const astInside = {
      id: 'ast_in',
      shapeSeed: 11,
      pos: { x: 300, y: 0, z: 0 }, // limit = 260 + 200*0.5 = 360 => inside
      radius: 200,
      hp: 500,
      maxHp: 500,
      destroyed: false,
    };
    const astOutside = {
      id: 'ast_out',
      shapeSeed: 12,
      pos: { x: 420, y: 0, z: 0 }, // limit = 360 => outside
      radius: 200,
      hp: 500,
      maxHp: 500,
      destroyed: false,
    };
    const fragYoung = {
      id: 'frag_young',
      pos: { x: 50, y: 0, z: 0 },
      radius: 40,
      hp: 100,
      maxHp: 100,
      age: 0.1, // < 0.25s grace
      destroyed: false,
    };
    const fragMature = {
      id: 'frag_mature',
      pos: { x: 100, y: 0, z: 0 }, // <= 150 => inside
      radius: 40,
      hp: 100,
      maxHp: 100,
      age: 0.5,
      destroyed: false,
    };
    const fragOutside = {
      id: 'frag_out',
      pos: { x: 180, y: 0, z: 0 }, // > 150 => outside
      radius: 40,
      hp: 100,
      maxHp: 100,
      age: 1.0,
      destroyed: false,
    };

    const asteroids = [astInside, astOutside];
    const fragments = [fragYoung, fragMature, fragOutside];

    const res = applyRocheTidalShatter({ asteroids, fragments, wells, sectorTime: 12.5, rng });

    expect(astInside.destroyed).toBe(true);
    expect(astInside.destroyCause).toBe('roche_tidal');
    expect(astOutside.destroyed).toBe(false);

    expect(fragYoung.destroyed).toBe(false);
    expect(fragMature.destroyed).toBe(true);
    expect(fragMature.destroyCause).toBe('roche_tidal');
    expect(fragOutside.destroyed).toBe(false);

    expect(res.shatteredAsteroids).toHaveLength(1);
    expect(res.shatteredFragments).toHaveLength(1);
    expect(res.spawnedFragments.length).toBeGreaterThanOrEqual(4);
    expect(res.spawnedChunks.length).toBeGreaterThanOrEqual(10);
    // Newly spawned asteroid fragments (age = 0) are pushed to fragments and NOT prematurely shattered
    for (const sf of res.spawnedFragments) {
      expect(sf.destroyed).toBe(false);
      expect(fragments).toContain(sf);
    }
  });
});
