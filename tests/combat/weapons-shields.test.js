import { describe, it, expect, beforeEach } from 'vitest';
import {
  WeaponSystem,
  calculateLeadTarget,
  applyRailgunImpact,
  applyTorpedoImpact,
  damageAsteroid,
  applyShipExplosionBlast,
  dist3D,
  RAILGUN_MAX_SLEW_RATE,
  RAILGUN_JAM_THRESHOLD,
  TORPEDO_MUZZLE_SPEED,
  RAILGUN_COOLDOWN_SEC,
  TORPEDO_COOLDOWN_SEC,
  TORPEDO_LIFETIME_SEC,
} from '../../src/combat/weapons.js';
import {
  ShieldSystem,
  MIN_SHIELD_POWER,
  MIN_SHIELD_COOLANT,
  SHIELD_RECHARGE_PERCENT_PER_SEC,
  SHIELD_DISCHARGE_PERCENT_PER_SEC,
  SHIELD_BOOST_REGEN_MULT,
  DEFAULT_QUADRANT_SUBSYSTEMS,
} from '../../src/combat/shields.js';
import { ConduitGrid } from '../../src/systems/conduit-grid.js';
import { ARENA_RADIUS, SHIP_PACING_SCALE, SHIP_EXPLOSION_SPECS, HULL_CLASSES } from '../../src/physics/constants.js';
import { NEBULON_TORPEDO_COOLDOWN_SEC } from '../../public/js/nebulon-spec.js';
import { YAMATO_TORPEDO_COOLDOWN_SEC } from '../../public/js/yamato-spec.js';

const GENERIC_HULL = { mass: 1800, length: 60, width: 28, height: 18, armor: 75, maxHullHp: 1000, maxTorpedoes: 8 };

describe('Combat Systems: Weapons & Shields', () => {
  describe('calculateLeadTarget (Quadratic Intercept)', () => {
    it('calculates direct forward intercept when target is stationary', () => {
      const shooterPos = { x: 0, y: 0 };
      const shooterVel = { x: 0, y: 0 };
      const targetPos = { x: 600, y: 0 };
      const targetVel = { x: 0, y: 0 };
      const projSpeed = 600; // 600 m/s

      const res = calculateLeadTarget(shooterPos, shooterVel, targetPos, targetVel, projSpeed);
      expect(res.timeToIntercept).toBeCloseTo(1.0, 3);
      expect(res.x).toBeCloseTo(600, 2);
      expect(res.y).toBeCloseTo(0, 2);
      expect(res.aimAngle).toBeCloseTo(0, 3);
    });

    it('accounts for shooter velocity inheritance and target lateral velocity', () => {
      // Shooter moving East at 100 m/s
      const shooterPos = { x: 0, y: 0 };
      const shooterVel = { x: 100, y: 0 };
      // Target at (500, 0) moving North (+Y) at 200 m/s
      const targetPos = { x: 500, y: 0 };
      const targetVel = { x: 100, y: 200 };
      const projSpeed = 600;

      const res = calculateLeadTarget(shooterPos, shooterVel, targetPos, targetVel, projSpeed);
      expect(res.timeToIntercept).toBeGreaterThan(0);

      // Verify that at intercept time t, projectile pos matches target pos
      const t = res.timeToIntercept;
      const targetX = targetPos.x + targetVel.x * t;
      const targetY = targetPos.y + targetVel.y * t;

      expect(res.x).toBeCloseTo(targetX, 2);
      expect(res.y).toBeCloseTo(targetY, 2);

      // Projectile world vel = shooterVel + (cos(aimAngle), sin(aimAngle)) * projSpeed
      const projVelX = shooterVel.x + Math.cos(res.aimAngle) * projSpeed;
      const projVelY = shooterVel.y + Math.sin(res.aimAngle) * projSpeed;

      const projFinalX = shooterPos.x + projVelX * t;
      const projFinalY = shooterPos.y + projVelY * t;

      expect(projFinalX).toBeCloseTo(targetX, 2);
      expect(projFinalY).toBeCloseTo(targetY, 2);
    });
  });

  describe('Twin Pulse Lasers', () => {
    let weapons;
    const testShip = {
      id: 'ship_alpha',
      pos: { x: 100, y: 200, z: 15 },
      vel: { x: 50, y: -20, z: -10 },
    };

    beforeEach(() => {
      weapons = new WeaponSystem(GENERIC_HULL);
    });

    it('fires laser along 3D aim vector without velocity inheritance (v_proj = v_muzzle)', () => {
      const aimAngle = 0; // East
      const proj = weapons.fireLaser(testShip, aimAngle, 1.0);

      expect(proj).not.toBeNull();
      expect(proj.type).toBe('laser');
      // No velocity inheritance: muzzle speed (1200) along aim angle, independent of ship vel
      expect(proj.vel.x).toBeCloseTo(1200, 3);
      expect(proj.vel.y).toBeCloseTo(0, 3);
      expect(proj.vel.z).toBeCloseTo(0, 3);
      expect(proj.pos.x).toBe(100);
      expect(proj.pos.y).toBe(200);
      expect(proj.pos.z).toBe(15);
      expect(proj.shieldMultiplier).toBe(2.0);
    });

    it('accumulates heat and overheats after reaching 100 heat, continuing to fire at 0.5x damage and 0.65s fire rate', () => {
      // Fire 16 times: 16 * 6 = 96 heat
      for (let i = 0; i < 16; i++) {
        weapons.cooldown = 0; // Bypass rate limit
        weapons.fireLaser(testShip, 0, 1.0);
      }
      expect(weapons.heat).toBe(96);
      expect(weapons.overheated).toBe(false);

      // 17th shot pushes heat over 100
      weapons.cooldown = 0;
      weapons.fireLaser(testShip, 0, 1.0);
      expect(weapons.heat).toBe(100);
      expect(weapons.overheated).toBe(true);
      expect(weapons.overheatTimer).toBe(3.0);

      // Overheated laser continues firing at 0.5x damage and 0.65s reduced rate
      weapons.cooldown = 0;
      const overheatedShot = weapons.fireLaser(testShip, 0, 1.0);
      expect(overheatedShot).not.toBeNull();
      expect(overheatedShot.damage).toBe(weapons.laserBaseDamage * 1.0 * 0.5);
      expect(weapons.cooldown).toBe(0.65);

      // Cool down over 3.0 seconds
      weapons.update(3.1, {}, 1.0);
      expect(weapons.overheated).toBe(false);
      expect(weapons.heat).toBeLessThan(100);

      // Now can fire again at nominal rate and full damage
      weapons.cooldown = 0;
      const resumeShot = weapons.fireLaser(testShip, 0, 1.0);
      expect(resumeShot).not.toBeNull();
      expect(resumeShot.damage).toBe(weapons.laserBaseDamage * 1.0);
      expect(weapons.cooldown).toBe(0.25);
    });

    it('dissipates heat over time proportional to coolant flow', () => {
      weapons.heat = 60;
      // Normal coolant flow (1.0)
      weapons.update(1.0, {}, 1.0);
      expect(weapons.heat).toBe(60 - 12); // 12 heat/sec dissipated

      // Boosted coolant flow (2.0)
      weapons.update(1.0, {}, 2.0);
      expect(weapons.heat).toBe(48 - 24); // 24 heat/sec dissipated
    });
  });

  describe('Heavy Railgun', () => {
    let weapons;
    const testShip = {
      id: 'ship_alpha',
      pos: { x: 0, y: 0 },
      vel: { x: 0, y: 0 },
    };

    beforeEach(() => {
      weapons = new WeaponSystem(GENERIC_HULL);
    });

    it('requires 1.2s charge time before release', () => {
      weapons.startRailgunCharge();
      expect(weapons.charging).toBe(true);
      expect(weapons.chargeProgress).toBe(0);

      // Advance by 0.6s with railgun power (1.0x baseline)
      weapons.update(0.6, { weapons_railgun: 1.0 });
      expect(weapons.chargeProgress).toBeCloseTo(0.5, 2);

      // Attempt to release early fails
      const earlySlug = weapons.releaseRailgun(testShip, 0);
      expect(earlySlug).toBeNull();

      // Complete 1.2s charge
      weapons.update(0.65, { weapons_railgun: 1.0 });
      expect(weapons.chargeProgress).toBe(1.0);

      // Successfully releases 900 m/s slug
      const slug = weapons.releaseRailgun(testShip, Math.PI / 2);
      expect(slug).not.toBeNull();
      expect(slug.type).toBe('railgun');
      expect(slug.vel.x).toBeCloseTo(0, 2);
      expect(slug.vel.y).toBeCloseTo(900, 2);
      expect(weapons.chargeProgress).toBe(0);
    });

    it('breaks 1-3 tiles on target 10x10 grid on unshielded penetration', () => {
      const targetGrid = new ConduitGrid('nebulon_b');
      const targetShip = {
        id: 'target',
        pos: { x: 100, y: 0 },
        vel: { x: 0, y: 0 },
        hullHp: 1000,
        thrusters: { bowPort: { health: 100 } },
      };

      const slug = {
        damage: 250,
        pos: { x: 100, y: 0 },
        targetedSubsystem: 'bowPort',
      };

      // Target with depleted shield
      const targetShields = new ShieldSystem(100);
      targetShields.hp.fore = 0;
      targetShields.hp.port = 0;
      targetShields.hp.starboard = 0;
      targetShields.hp.aft = 0;

      const res = applyRailgunImpact(slug, targetShip, targetShields, targetGrid);
      expect(res.penetrated).toBe(true);
      expect(targetShip.hullHp).toBeLessThan(1000);
      expect(targetShip.thrusters.bowPort.health).toBeLessThan(100);
      expect(res.brokenTiles.length).toBeGreaterThanOrEqual(1);
      expect(res.brokenTiles.length).toBeLessThanOrEqual(3);

      // Verify that damaged tiles in grid have status === 'broken'
      for (const t of res.brokenTiles) {
        expect(targetGrid.getTile(t.row, t.col).status).toBe('broken');
      }
    });

    it('caps railgun slew rate at <= 20 deg/s (~0.349 rad/s) when fully healthy and powered', () => {
      const shipAngle = 0;
      const desiredAngle = Math.PI / 2; // 90 deg away

      // 1 second update with baseline 1.0x power
      const state = weapons.updateRailgunTraverse(1.0, shipAngle, desiredAngle, { weapons_railgun: 1.0 });

      expect(state.railgunSlewRate).toBeCloseTo(RAILGUN_MAX_SLEW_RATE, 4);
      expect(state.railgunLocalAngle).toBeCloseTo(RAILGUN_MAX_SLEW_RATE, 4);
      expect(state.railgunAngle).toBeCloseTo(RAILGUN_MAX_SLEW_RATE, 4);
      expect(state.railgunJammed).toBe(false);
    });

    it('slows railgun traverse when damaged and jams completely at health <= 15', () => {
      // 50% health reduces slew rate (healthSlewFactor = 0.4 + 0.6 * 0.5 = 0.7)
      weapons.railgunHardware.health = 50;
      weapons.updateRailgunTraverse(1.0, 0, Math.PI / 2, { weapons_railgun: 1.0 });
      expect(weapons.railgunSlewRate).toBeCloseTo(RAILGUN_MAX_SLEW_RATE * 0.7, 4);
      expect(weapons.railgunJammed).toBe(false);

      // Lock current local angle
      const lockedLocalAngle = weapons.railgunLocalAngle;

      // Damage below threshold <= 15
      weapons.railgunHardware.health = 10;
      const jammedState = weapons.updateRailgunTraverse(1.0, 0, Math.PI / 2, { weapons_railgun: 1.0 });

      expect(jammedState.railgunJammed).toBe(true);
      expect(jammedState.railgunSlewRate).toBe(0);
      expect(jammedState.railgunLocalAngle).toBeCloseTo(lockedLocalAngle, 4);

      // When jammed, firing releases along the stuck railgunAngle (centered rng removes barrel dispersion)
      weapons.chargeProgress = 1.0;
      weapons.railgunCooldown = 0;
      const slug = weapons.releaseRailgun(testShip, jammedState.railgunAngle, 1.0, 0, () => 0.5);
      expect(slug).not.toBeNull();
      const fireAngle = Math.atan2(slug.vel.y, slug.vel.x);
      expect(fireAngle).toBeCloseTo(jammedState.railgunAngle, 3);
    });

    it('damages railgunHardware, stabilizerHardware, and laserHardware when targeted in applyRailgunImpact', () => {
      const targetGrid = new ConduitGrid('nebulon_b');
      const targetShip = {
        id: 'target',
        pos: { x: 100, y: 0 },
        vel: { x: 0, y: 0 },
        hullHp: 1000,
        thrusters: {},
      };
      const targetShields = new ShieldSystem(100);
      targetShields.hp.fore = 0;
      targetShields.hp.port = 0;
      targetShields.hp.starboard = 0;
      targetShields.hp.aft = 0;

      const targetWeapons = new WeaponSystem('nebulon_b');
      expect(targetWeapons.railgunHardware.health).toBe(100);
      expect(targetWeapons.stabilizerHardware.health).toBe(100);
      expect(targetWeapons.laserHardware.health).toBe(100);
      expect(targetWeapons.flakHardware.health).toBe(100);

      // 1. Damage railgunHardware
      const slugRailgun = { damage: 250, pos: { x: 100, y: 0 }, targetedSubsystem: 'weapons_railgun' };
      applyRailgunImpact(slugRailgun, targetShip, targetShields, targetGrid, Math.random, targetWeapons);
      expect(targetWeapons.railgunHardware.health).toBe(45); // 100 - 55 = 45

      // 2. Damage flakHardware
      const slugFlak = { damage: 250, pos: { x: 100, y: 0 }, targetedSubsystem: 'weapons_flak' };
      applyRailgunImpact(slugFlak, targetShip, targetShields, targetGrid, Math.random, targetWeapons);
      expect(targetWeapons.flakHardware.health).toBe(45);

      // 3. Damage stabilizerHardware (legacy pinpoint key fallback)
      const slugSAS = { damage: 250, pos: { x: 100, y: 0 }, targetedSubsystem: 'sas_computer' };
      applyRailgunImpact(slugSAS, targetShip, targetShields, targetGrid, Math.random, targetWeapons);
      expect(targetWeapons.stabilizerHardware.health).toBe(45);

      // 4. Damage laserHardware
      const slugLaser = { damage: 250, pos: { x: 100, y: 0 }, targetedSubsystem: 'weapons_laser' };
      applyRailgunImpact(slugLaser, targetShip, targetShields, targetGrid, Math.random, targetWeapons);
      expect(targetWeapons.laserHardware.health).toBe(45);
    });

    it('damages hyperspace hardware (25..40 damage clamped to >= 0) when targeted in applyRailgunImpact', () => {
      const targetGrid = new ConduitGrid('nebulon_b');
      const targetShip = {
        id: 'target',
        pos: { x: 100, y: 0 },
        vel: { x: 0, y: 0 },
        hullHp: 1000,
        thrusters: {},
        hyperspace: { health: 100 },
      };
      const targetShields = new ShieldSystem(100);
      targetShields.hp.fore = 0;
      targetShields.hp.port = 0;
      targetShields.hp.starboard = 0;
      targetShields.hp.aft = 0;

      // Deterministic rng = 0.5 -> roll = 0.5 -> 25 + Math.floor(0.5 * 16) = 25 + 8 = 33
      const slug = { damage: 250, pos: { x: 100, y: 0 }, targetedSubsystem: 'hyperspace' };
      applyRailgunImpact(slug, targetShip, targetShields, targetGrid, () => 0.5, null);
      expect(targetShip.hyperspace.health).toBe(67); // 100 - 33 = 67

      // Clamped to 0
      targetShip.hyperspace.health = 10;
      applyRailgunImpact(slug, targetShip, targetShields, targetGrid, () => 1.0, null);
      expect(targetShip.hyperspace.health).toBe(0);
    });
  });

  describe('Destructible Asteroids & damageAsteroid', () => {
    it('applies non-fatal kinetic damage and chips off debris chunks', () => {
      const asteroid = {
        id: 'ast_combat_1',
        radius: 100,
        pos: { x: 0, y: 0 },
        maxHp: 250,
        hp: 250,
        destroyed: false,
      };

      const res = damageAsteroid(asteroid, 100, { x: 100, y: 0 }, { chipDebris: true });
      expect(res.hit).toBe(true);
      expect(res.hp).toBe(150);
      expect(res.destroyed).toBe(false);
      expect(res.spawnedChunks.length).toBeGreaterThanOrEqual(1);
      expect(res.spawnedChunks.length).toBeLessThanOrEqual(2);
    });

    it('destroys asteroid when hp drops to 0 and spawns 4 to 8 debris chunks', () => {
      const asteroid = {
        id: 'ast_combat_lethal',
        radius: 80,
        pos: { x: 200, y: 300 },
        maxHp: 200,
        hp: 150,
        destroyed: false,
      };

      const res = damageAsteroid(asteroid, 250, { x: 200, y: 380 });
      expect(res.hit).toBe(true);
      expect(res.hp).toBe(0);
      expect(res.destroyed).toBe(true);
      expect(asteroid.destroyed).toBe(true);
      expect(res.spawnedChunks.length).toBeGreaterThanOrEqual(4);
      expect(res.spawnedChunks.length).toBeLessThanOrEqual(8);

      // Subsequent hits on destroyed asteroid return hit: false
      const ghostHit = damageAsteroid(asteroid, 50, { x: 200, y: 380 });
      expect(ghostHit.hit).toBe(false);
      expect(ghostHit.spawnedChunks.length).toBe(0);
    });

    it('shatters full-HP large asteroid into 4-8 debris chunks in 1 hit when shatter option is true', () => {
      const asteroid = {
        id: 'ast_combat_large',
        radius: 180,
        pos: { x: 500, y: 500 },
        maxHp: 450,
        hp: 450,
        destroyed: false,
      };

      const res = damageAsteroid(asteroid, 600, { x: 500, y: 680 }, { shatter: true });
      expect(res.hit).toBe(true);
      expect(res.hp).toBe(0);
      expect(res.destroyed).toBe(true);
      expect(asteroid.destroyed).toBe(true);
      expect(res.spawnedChunks.length).toBeGreaterThanOrEqual(4);
      expect(res.spawnedChunks.length).toBeLessThanOrEqual(8);
    });
  });

  describe('Homing Torpedoes & Finite Magazine', () => {
    it('decrements magazine and refuses to fire when empty', () => {
      const weapons = new WeaponSystem('rocinante', 'heavy_torpedoes');
      expect(weapons.magazine).toBe(6);

      const ship = { id: 's1', pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 } };

      for (let i = 0; i < 6; i++) {
        weapons.torpedoCooldown = 0;
        const torp = weapons.launchTorpedo(ship, 0, 'target1');
        expect(torp).not.toBeNull();
      }

      expect(weapons.magazine).toBe(0);
      weapons.torpedoCooldown = 0;
      const failTorp = weapons.launchTorpedo(ship, 0, 'target1');
      expect(failTorp).toBeNull();

      // Resupply
      weapons.resupplyTorpedoes(3);
      expect(weapons.magazine).toBe(3);
    });

    it('scales magazine to 16 for swarm_missiles module', () => {
      const weapons = new WeaponSystem('nebulon_b', 'swarm_missiles');
      expect(weapons.magazine).toBe(16);
      expect(weapons.maxMagazine).toBe(16);
    });

    it('steers toward target, but breaks lock when entering Ion Nebula', () => {
      const weapons = new WeaponSystem('nebulon_b');
      const ship = { id: 'shooter', pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 } };
      const target = { id: 'target_omega', pos: { x: 500, y: 300 }, vel: { x: 0, y: 0 }, hullHp: 1000 };

      const torp = weapons.launchTorpedo(ship, 0, 'target_omega');
      expect(torp.lockBroken).toBe(false);

      // Step outside nebula: torpedo turns towards target (positive Y)
      weapons.updateProjectiles([torp], 0.1, [target], [], [], []);
      expect(torp.vel.y).toBeGreaterThan(0);

      // Place torpedo inside an Ion Nebula
      const nebulae = [{ id: 'neb1', pos: { x: torp.pos.x, y: torp.pos.y }, radius: 300 }];
      weapons.updateProjectiles([torp], 0.1, [target], [], nebulae, []);

      expect(torp.lockBroken).toBe(true);

      // A lost torpedo no longer homes. With a zero wander draw it flies straight.
      const vyBefore = torp.vel.y;
      weapons.updateProjectiles([torp], 0.1, [target], [], nebulae, [], () => 0.5);
      expect(torp.vel.y).toBeCloseTo(vyBefore, 3);
    });

    it('applies EMP blast to grid on EMP torpedo impact', () => {
      const grid = new ConduitGrid('nebulon_b');
      const target = { id: 't1', pos: { x: 0, y: 0 }, hullHp: 500 };
      const shields = new ShieldSystem(0);

      const empTorp = {
        damage: 150,
        torpedoType: 'emp_torpedoes',
        empDuration: 8.0,
        pos: { x: 0, y: 0 },
      };

      const res = applyTorpedoImpact(empTorp, target, shields, grid);
      expect(res.empApplied).toBe(true);
      expect(target.hullHp).toBe(350);

      // Tiles in 3x3 center around [4, 5] should have empTimer = 8.0
      expect(grid.getTile(4, 5).empTimer).toBe(8.0);
    });

    it('scales conduit damage on target grid with torpedo overflow (Math.floor(overflow / 90))', () => {
      const grid = new ConduitGrid('nebulon_b');
      const target = { id: 't1', pos: { x: 0, y: 0 }, hullHp: 1000 };
      const shields = new ShieldSystem(0);

      const heavyTorp = {
        damage: 400,
        torpedoType: 'heavy_torpedoes',
        pos: { x: 0, y: 0 },
      };

      const res = applyTorpedoImpact(heavyTorp, target, shields, grid);
      expect(res.overflow).toBe(400);
      // Math.min(3, Math.floor(400 / 90)) = 3 tiles broken
      expect(res.brokenTiles.length).toBe(3);
    });
  });

  describe('Point-Defense Flak Cannon', () => {
    it('destroys enemy torpedoes within 300m radius at 100% power/coolant/health', () => {
      const weapons = new WeaponSystem('nebulon_b');
      const ship = { id: 'my_ship', pos: { x: 0, y: 0 } };

      const projectiles = [
        // Friendly torpedo (should NOT be destroyed)
        { id: 'p1', shooterId: 'my_ship', type: 'torpedo', pos: { x: 0, y: 50 }, destroyed: false },
        // Enemy torpedo within 300m on starboard broadside (SHOULD be destroyed)
        { id: 'p2', shooterId: 'enemy', type: 'torpedo', pos: { x: 50, y: 120 }, destroyed: false },
        // Enemy torpedo beyond 375m collateral radius (should NOT be destroyed)
        { id: 'p3', shooterId: 'enemy', type: 'torpedo', pos: { x: 0, y: 400 }, destroyed: false },
      ];

      const res = weapons.fireFlak(ship, projectiles);

      expect(res.fired).toBe(true);
      expect(res.destroyedProjectiles.length).toBe(1);
      expect(res.destroyedProjectiles[0].id).toBe('p2');
      expect(projectiles[1].destroyed).toBe(true);
      expect(projectiles[0].destroyed).toBe(false);
      expect(projectiles[2].destroyed).toBe(false);
    });

    it('refuses to fire when without power, without coolant, or at 0% health', () => {
      const ship = { id: 'my_ship', pos: { x: 0, y: 0, z: 0 } };
      const derelict = { id: 'd1', pos: { x: 0, y: 50, z: 0 }, hp: 300, maxHp: 300, destroyed: false };

      // 1. Zero power
      const wNoPwr = new WeaponSystem('nebulon_b');
      const t1 = { id: 't1', shooterId: 'enemy', type: 'torpedo', pos: { x: 0, y: 50, z: 0 }, destroyed: false };
      const resNoPwr = wNoPwr.fireFlak(ship, [t1], derelict, { power: 0, coolant: 1 });
      expect(resNoPwr.fired).toBe(false);
      expect(wNoPwr.flakCooldown).toBe(0);
      expect(t1.destroyed).toBe(false);
      expect(derelict.hp).toBe(300);

      // 2. Zero coolant still fires, sets cooldown, and accumulates heat
      const wNoCol = new WeaponSystem('nebulon_b');
      const tNoCol = { id: 't_nocol', shooterId: 'enemy', type: 'torpedo', pos: { x: 0, y: 50, z: 0 }, destroyed: false };
      const dNoCol = { id: 'd_nocol', pos: { x: 0, y: 50, z: 0 }, hp: 300, maxHp: 300, destroyed: false };
      const resNoCol = wNoCol.fireFlak(ship, [tNoCol], dNoCol, { power: 1, coolant: 0 });
      expect(resNoCol.fired).toBe(true);
      expect(wNoCol.flakCooldown).toBeGreaterThan(0);
      expect(wNoCol.flakHeat).toBeGreaterThan(0);
      expect(tNoCol.destroyed).toBe(true);
      expect(dNoCol.hp).toBe(240);

      // 3. Zero health
      const wBroken = new WeaponSystem('nebulon_b');
      wBroken.flakHardware.health = 0;
      const resBroken = wBroken.fireFlak(ship, [t1], derelict, { power: 1, coolant: 1 });
      expect(resBroken.fired).toBe(false);
      expect(wBroken.flakCooldown).toBe(0);
      expect(t1.destroyed).toBe(false);
      expect(derelict.hp).toBe(300);
    });

    it('scales effective radius, torpedo intercept chance, and derelict damage by health% and power%', () => {
      const ship = { id: 'my_ship', pos: { x: 0, y: 0, z: 0 } };

      // 50% health, 100% power -> eff 0.5 -> radius 217.5m (collateral 271.875m), chance 0.675, derelict damage 30
      const wHalf = new WeaponSystem('nebulon_b');
      wHalf.flakHardware.health = 50;
      const farTorp = { id: 'far', shooterId: 'enemy', type: 'torpedo', pos: { x: 0, y: 280, z: 0 }, destroyed: false };
      const nearTorpMiss = { id: 'near_m', shooterId: 'enemy', type: 'torpedo', pos: { x: 0, y: 80, z: 0 }, destroyed: false };
      const derelict1 = { id: 'd1', pos: { x: 0, y: 120, z: 0 }, hp: 300, maxHp: 300, destroyed: false };
      const resMiss = wHalf.fireFlak(ship, [farTorp, nearTorpMiss], derelict1, {
        power: 1.0,
        coolant: 1.0,
        rng: () => 0.68, // >= 0.675 -> misses
      });
      expect(resMiss.fired).toBe(true);
      expect(resMiss.effectiveRadius).toBeCloseTo(217.5, 5);
      expect(resMiss.interceptChance).toBeCloseTo(0.675, 5);
      expect(farTorp.destroyed).toBe(false);
      expect(nearTorpMiss.destroyed).toBe(false);
      expect(derelict1.hp).toBe(270); // 120 <= 217.5 + 50, took 30 damage

      wHalf.flakCooldown = 0;
      const nearTorpHit = { id: 'near_h', shooterId: 'enemy', type: 'torpedo', pos: { x: 0, y: 80, z: 0 }, destroyed: false };
      const resHit = wHalf.fireFlak(ship, [nearTorpHit], null, {
        power: 1.0,
        coolant: 1.0,
        rng: () => 0.67, // < 0.675 -> destroys
      });
      expect(resHit.destroyedProjectiles).toHaveLength(1);
      expect(nearTorpHit.destroyed).toBe(true);

      // 70% power, 100% health -> eff 0.7 -> radius 250.5m, chance 0.805, derelict damage 42
      const wSingleSide = new WeaponSystem('nebulon_b');
      const d2 = { id: 'd2', pos: { x: 0, y: 100, z: 0 }, hp: 300, maxHp: 300, destroyed: false };
      const r70 = wSingleSide.fireFlak(ship, [], d2, { power: 0.7, coolant: 1.0 });
      expect(r70.effectiveRadius).toBeCloseTo(250.5, 5);
      expect(r70.interceptChance).toBeCloseTo(0.805, 5);
      expect(d2.hp).toBeCloseTo(258, 5);

      // 120% boost, 100% health -> eff 1.2 -> radius 333m, chance capped at 1.0, derelict damage 72
      const wBoost = new WeaponSystem('nebulon_b');
      const boostTorp = { id: 'boost_t', shooterId: 'enemy', type: 'torpedo', pos: { x: 0, y: 320, z: 0 }, destroyed: false };
      const d3 = { id: 'd3', pos: { x: 0, y: 200, z: 0 }, hp: 300, maxHp: 300, destroyed: false };
      const r120 = wBoost.fireFlak(ship, [boostTorp], d3, { power: 1.2, coolant: 1.0 });
      expect(r120.effectiveRadius).toBeCloseTo(333, 5);
      expect(r120.interceptChance).toBe(1.0);
      expect(boostTorp.destroyed).toBe(true);
      expect(d3.hp).toBeCloseTo(228, 5);

      // Combined: 50% health + 120% boost -> effectiveness 0.6 -> radius 234m, chance 0.74, derelict damage 36
      const wCombined = new WeaponSystem('nebulon_b');
      wCombined.flakHardware.health = 50;
      const d4 = { id: 'd4', pos: { x: 0, y: 100, z: 0 }, hp: 300, maxHp: 300, destroyed: false };
      const rCombo = wCombined.fireFlak(ship, [], d4, { power: 1.2, coolant: 1.0 });
      expect(rCombo.effectiveRadius).toBeCloseTo(234, 5);
      expect(rCombo.interceptChance).toBeCloseTo(0.74, 5);
      expect(d4.hp).toBeCloseTo(264, 5);
    });

    it('scales flakCooldown recovery with coolantMap.weapons_flak thermal efficiency', () => {
      const w = new WeaponSystem('nebulon_b');
      w.flakCooldown = 2.0;
      w.update(1.0, { coolantMap: { weapons_flak: 0 } }); // eff = 0.4
      expect(w.flakCooldown).toBeCloseTo(1.6, 5);

      w.flakCooldown = 2.0;
      w.update(1.0, { coolantMap: { weapons_flak: 1.2 } }); // coolant clamped to 1.0 -> eff = 1.0
      expect(w.flakCooldown).toBeCloseTo(1.0, 5);
    });
  });

  describe('ShieldSystem & 180° Roll Port/Starboard Inversion', () => {
    let shields;

    beforeEach(() => {
      shields = new ShieldSystem(100);
    });

    it('absorbs fore and aft hits correctly', () => {
      // Hit directly from front (angle 0)
      const foreRes = shields.absorbDamage(40, 0, 0, 0);
      expect(foreRes.quadrant).toBe('fore');
      expect(foreRes.absorbed).toBe(40);
      expect(foreRes.overflow).toBe(0);
      expect(shields.hp.fore).toBe(60);

      // Hit directly from rear (angle Math.PI)
      const aftRes = shields.absorbDamage(50, Math.PI, 0, 0);
      expect(aftRes.quadrant).toBe('aft');
      expect(aftRes.absorbed).toBe(50);
      expect(aftRes.overflow).toBe(0);
      expect(shields.hp.aft).toBe(50);
    });

    it('swaps Port and Starboard quadrants in world space when rollState === 1', () => {
      // Angle +PI/2 (+90 degrees): Right side of ship in world space
      // Normal roll (0): Right side is Starboard
      const normalRes = shields.absorbDamage(30, Math.PI / 2, 0, 0);
      expect(normalRes.quadrant).toBe('starboard');
      expect(shields.hp.starboard).toBe(70);

      // Inverted roll (1): 180° inverted vessel inverts its lateral sides in world space!
      // Hit coming from world +PI/2 now impacts Port side!
      const rolledRes = shields.absorbDamage(30, Math.PI / 2, 0, 1);
      expect(rolledRes.quadrant).toBe('port');
      expect(shields.hp.port).toBe(70);

      // Hit coming from world -PI/2 now impacts Starboard side!
      const rolledRes2 = shields.absorbDamage(20, -Math.PI / 2, 0, 1);
      expect(rolledRes2.quadrant).toBe('starboard');
      expect(shields.hp.starboard).toBe(50);
    });

    it('ShieldSystem setSystemOnline gates power, effective HP, recharge, and damage absorption', () => {
      const s = new ShieldSystem('nebulon_b');
      expect(s.systemOnline).toBe(true);
      expect(DEFAULT_QUADRANT_SUBSYSTEMS.starboard).toContain('hyperspace');

      s.setSystemOnline(false);
      expect(s.systemOnline).toBe(false);
      expect(s.isQuadrantPowered('fore')).toBe(false);
      expect(s.isQuadrantOnline('fore')).toBe(false);
      expect(s.isQuadrantDischarging('fore')).toBe(false);
      expect(s.getEffectiveHp('fore')).toBe(0);

      s.hp.fore = 50;
      const snap = s.recharge(1.0, { shields_fore: 2.0 });
      expect(snap.systemOnline).toBe(false);
      expect(s.hp.fore).toBe(50); // Unchanged because system is offline!

      // Also preserves HP without discharging at 0 power and 0 coolant when systemOnline === false
      s.recharge(1.0, { shields_fore: 0, coolantMap: { shields_fore: 0 } });
      expect(s.hp.fore).toBe(50);
      expect(s.isQuadrantOnline('fore')).toBe(false);

      // Absorb damage when offline deals 0 absorption and 100% overflow
      const res = s.absorbDamage(50, 0, 0, 0);
      expect(res.powered).toBe(false);
      expect(res.active).toBe(false);
      expect(res.absorbed).toBe(0);
      expect(res.overflow).toBe(50);

      // Re-enabling system restores powered state
      s.setSystemOnline(true);
      expect(s.isQuadrantPowered('fore')).toBe(true);
      expect(s.isQuadrantOnline('fore')).toBe(true);
      expect(s.getEffectiveHp('fore')).toBe(50);
    });

    it('recharges quadrants proportional to allocated power (2.5% per second base rate + boost mult)', () => {
      shields.hp.fore = 20;
      shields.hp.aft = 40;

      // Fore power: 2.0 (boostMult = 1.35), Aft power: 1.0 (boostMult = 1.0)
      shields.recharge(1.0, { shields_fore: 2.0, shields_aft: 1.0 });

      expect(shields.hp.fore).toBeCloseTo(20 + 100 * SHIELD_RECHARGE_PERCENT_PER_SEC * 2.0 * SHIELD_BOOST_REGEN_MULT, 5); // 26.75
      expect(shields.hp.aft).toBeCloseTo(40 + 100 * SHIELD_RECHARGE_PERCENT_PER_SEC * 1.0, 5);  // 42.5
    });

    it('scales shield recharge with thermal coolant efficiency when coolantMap is provided', () => {
      shields.hp.fore = 20;
      // Fore power: 2.0 (boostMult = 1.35), Fore coolant: 0.8 -> eff = 0.4 + 0.6 * 0.8 = 0.88
      shields.recharge(1.0, {
        shields_fore: 2.0,
        coolantMap: { shields_fore: 0.8 },
      });

      const expectedRecharge = 100 * SHIELD_RECHARGE_PERCENT_PER_SEC * 2.0 * SHIELD_BOOST_REGEN_MULT * (0.4 + 0.6 * 0.8); // 5.94
      expect(shields.hp.fore).toBeCloseTo(20 + expectedRecharge, 4);
    });

    it('safely handles NaN or non-finite values in coolantMap without corrupting shield HP', () => {
      shields.hp.fore = 20;
      shields.recharge(1.0, {
        shields_fore: 1.0,
        coolantMap: { shields_fore: NaN, shields_aft: undefined },
      });

      expect(Number.isFinite(shields.hp.fore)).toBe(true);
      // NaN coolant sanitizes to 0 (< MIN_SHIELD_COOLANT), discharging 5% maxHp/sec (20 - 5 = 15)
      expect(shields.coolant.fore).toBe(0);
      expect(shields.hp.fore).toBeCloseTo(20 - 100 * SHIELD_DISCHARGE_PERCENT_PER_SEC, 4);
    });

    it('WeaponSystem.update(dt, powerMap) uses powerMap.coolantMap instead of hardcoded 1.0 default', () => {
      const wLowCool = new WeaponSystem(GENERIC_HULL);
      const wHighCool = new WeaponSystem(GENERIC_HULL);
      wLowCool.heat = 50;
      wHighCool.heat = 50;

      wLowCool.update(1.0, { weapons_laser: 0.8, coolantMap: { weapons_laser: 0.25 } });
      wHighCool.update(1.0, { weapons_laser: 0.8, coolantMap: { weapons_laser: 1.0 } });

      // Low coolant (0.25 -> 3.0/s cooling -> 47) retains more heat than high coolant (1.0 -> 12.0/s -> 38)
      expect(wLowCool.heat).toBeCloseTo(47, 5);
      expect(wHighCool.heat).toBeCloseTo(38, 5);
    });

    it('ShieldSystem("nebulon_b") initializes { fore: 300, aft: 200, port: 200, starboard: 200 } and takes >= 5 laser hits to collapse', () => {
      const frigateShields = new ShieldSystem('nebulon_b');
      expect(frigateShields.maxHp).toEqual({ fore: 300, aft: 200, port: 200, starboard: 200 });
      expect(frigateShields.hp).toEqual({ fore: 300, aft: 200, port: 200, starboard: 200 });

      // Pulse Laser hit: 18 base * 0.8 power * 2.0 shield multiplier = 28.8 damage
      const laserDmg = 18 * 0.8 * 2.0;
      let hits = 0;
      while (frigateShields.hp.fore > 0) {
        hits++;
        frigateShields.absorbDamage(laserDmg, 0, 0, 0);
      }
      expect(hits).toBeGreaterThanOrEqual(5);
      expect(hits).toBe(11); // 300 / 28.8 = 10.42 -> 11 hits

      // Also check unpowered 36 dmg/shot takes >= 5 hits
      const frigateShieldsUnpowered = new ShieldSystem('nebulon_b');
      let hitsUnpowered = 0;
      while (frigateShieldsUnpowered.hp.fore > 0) {
        hitsUnpowered++;
        frigateShieldsUnpowered.absorbDamage(36, 0, 0, 0);
      }
      expect(hitsUnpowered).toBeGreaterThanOrEqual(5);
      expect(hitsUnpowered).toBe(9); // 300 / 36 = 8.33 -> 9 hits

      // Helper getQuadrantForAngle works cleanly
      expect(frigateShields.getQuadrantForAngle(0, 0, 0)).toBe('fore');
      expect(frigateShields.getQuadrantForAngle(Math.PI, 0, 0)).toBe('aft');
      expect(frigateShields.getQuadrantForAngle(Math.PI / 2, 0, 0)).toBe('starboard');
      expect(frigateShields.getQuadrantForAngle(Math.PI / 2, 0, 1)).toBe('port');
    });

    it('verifies Frigate +50% forward shield recharge, 1.2x boost cap (360), 50% ion surge drain, and forward absorption before hull bleed', () => {
      const frigateWeaponsFromObj = new WeaponSystem(HULL_CLASSES.nebulon_b);
      expect(frigateWeaponsFromObj.hullClass).toBe('nebulon_b');
      expect(frigateWeaponsFromObj.dualFlak).toBe(false);

      const s = new ShieldSystem('nebulon_b');
      expect(s.maxHp).toEqual({ fore: 300, aft: 200, port: 200, starboard: 200 });
      expect(s.hp).toEqual({ fore: 300, aft: 200, port: 200, starboard: 200 });

      // Proportional recharge: fore recharges 0.025 * 300 = 7.5 HP/s at 1.0 power & coolant
      s.hp.fore = 100;
      s.hp.aft = 100;
      s.recharge(1.0, {
        shields_fore: 1.0,
        shields_aft: 1.0,
        shields_port: 1.0,
        shields_starboard: 1.0,
        coolantMap: { shields_fore: 1.0, shields_aft: 1.0, shields_port: 1.0, shields_starboard: 1.0 },
      });
      expect(s.hp.fore).toBeCloseTo(100 + 0.025 * 300, 6); // 107.5
      expect(s.hp.aft).toBeCloseTo(100 + 0.025 * 200, 6);  // 105.0

      // 1.2x power boost lifts fore equilibrium cap to 360 (300 * 1.2) while aft is 240
      s.updatePower({ shields_fore: 1.2, shields_aft: 1.2 });
      expect(s.getQuadrantCapHp('fore')).toBeCloseTo(360, 6);
      expect(s.getQuadrantCapHp('aft')).toBeCloseTo(240, 6);

      // Ion surge drains 50% of each quadrant (fore: 300 -> 150, aft/port/starboard: 200 -> 100)
      s.hp = { ...s.maxHp };
      const drained = s.applyIonSurgeDrain(0.5);
      expect(drained).toEqual({ fore: 150, aft: 100, port: 100, starboard: 100 });
      expect(s.hp).toEqual({ fore: 150, aft: 100, port: 100, starboard: 100 });

      // Forward damage absorption before bleeding to hull (via absorbDamage and applyRailgunImpact)
      const sFresh = new ShieldSystem('nebulon_b');
      sFresh.updatePower({ shields_fore: 1.0 });
      const firstHit = sFresh.absorbDamage(250, 0, 0, 0);
      expect(firstHit.quadrant).toBe('fore');
      expect(firstHit.absorbed).toBe(250);
      expect(firstHit.overflow).toBe(0);
      expect(sFresh.hp.fore).toBe(50);

      const secondHit = sFresh.absorbDamage(120, 0, 0, 0);
      expect(secondHit.quadrant).toBe('fore');
      expect(secondHit.absorbed).toBe(50);
      expect(secondHit.overflow).toBe(70);
      expect(sFresh.hp.fore).toBe(0);

      // Railgun impact absorbs up to 300 HP fore shield before overflowing to hull
      const sRail = new ShieldSystem('nebulon_b');
      sRail.updatePower({ shields_fore: 1.0 });
      const target = { pos: { x: 0, y: 0 }, angle: 0, hullHp: 1200 };
      const railAbsorbed = applyRailgunImpact({ damage: 250, pos: { x: 100, y: 0 } }, target, sRail, null);
      expect(railAbsorbed.absorbed).toBe(250);
      expect(railAbsorbed.overflow).toBe(0);
      expect(sRail.hp.fore).toBe(0);
      expect(target.hullHp).toBe(1200);

      const sRail2 = new ShieldSystem('nebulon_b');
      sRail2.updatePower({ shields_fore: 1.0 });
      const railBleed = applyRailgunImpact({ damage: 360, pos: { x: 100, y: 0 } }, target, sRail2, null);
      expect(railBleed.absorbed).toBe(300);
      expect(railBleed.overflow).toBe(60);
      expect(sRail2.hp.fore).toBe(0);
      expect(target.hullHp).toBe(1140);
    });

    it('collapses struck quadrant shield to 0 on 1 Railgun hit and 1 Torpedo hit with accurate overflow', () => {
      // 1a. Generic Railgun (250 damage) vs Frigate aft (200 HP shield)
      const frigateShields = new ShieldSystem('nebulon_b');
      const targetNebulon = { pos: { x: 0, y: 0 }, angle: 0, hullHp: 1200 };
      const aftSlug = { damage: 250, pos: { x: -50, y: 0 } }; // hits aft
      const preAftHp = frigateShields.hp.aft; // 200

      const railRes = applyRailgunImpact(aftSlug, targetNebulon, frigateShields, null);
      expect(frigateShields.hp.aft).toBe(0);
      expect(railRes.overflow).toBe(Math.max(0, aftSlug.damage - preAftHp)); // 50
      expect(railRes.absorbed).toBe(200);
      expect(targetNebulon.hullHp).toBe(1150);

      // 1b. Frigate Chin Railgun (360 damage) vs Frigate fore (300 HP shield)
      const foreSlug = { damage: 360, pos: { x: 50, y: 0 } }; // hits fore
      const preForeHp = frigateShields.hp.fore; // 300
      const foreRes = applyRailgunImpact(foreSlug, targetNebulon, frigateShields, null);
      expect(frigateShields.hp.fore).toBe(0);
      expect(foreRes.overflow).toBe(Math.max(0, foreSlug.damage - preForeHp)); // 60
      expect(foreRes.absorbed).toBe(300);
      expect(targetNebulon.hullHp).toBe(1090);

      // 2. EMP Torpedo (150 damage) vs Dreadnought (260 HP shield)
      const dreadShields = new ShieldSystem('yamato');
      expect(dreadShields.maxHp.fore).toBe(260);
      expect(dreadShields.hp.fore).toBe(260);

      const targetDread = { pos: { x: 0, y: 0 }, angle: 0, hullHp: 2000 };
      const empTorp = { damage: 150, torpedoType: 'emp_torpedoes', pos: { x: 80, y: 0 } }; // hits fore
      const preDreadForeHp = dreadShields.hp.fore; // 260

      const torpRes = applyTorpedoImpact(empTorp, targetDread, dreadShields, null);
      // 1 hit collapses the struck shield quadrant to 0 HP
      expect(dreadShields.hp.fore).toBe(0);
      // While hull overflow is 0 (shield absorbed all weapon damage before collapsing)
      expect(torpRes.overflow).toBe(Math.max(0, empTorp.damage - preDreadForeHp)); // 0
      expect(torpRes.absorbed).toBe(150);
      expect(targetDread.hullHp).toBe(2000); // zero hull damage!

      // 3. Heavy Torpedo (400 damage) vs Corvette (shieldless -> 0 shield, full 400 hull bleed)
      const corvetteShields = new ShieldSystem('rocinante');
      expect(corvetteShields.hasShields).toBe(false);
      expect(corvetteShields.maxHp.aft).toBe(0);
      const targetRocinante = { pos: { x: 0, y: 0 }, angle: 0, hullHp: 600 };
      const heavyTorp = { damage: 400, torpedoType: 'heavy_torpedoes', pos: { x: -80, y: 0 } }; // hits aft

      const heavyRes = applyTorpedoImpact(heavyTorp, targetRocinante, corvetteShields, null);
      expect(corvetteShields.hp.aft).toBe(0);
      expect(heavyRes.overflow).toBe(400);
      expect(heavyRes.absorbed).toBe(0);
      expect(targetRocinante.hullHp).toBe(200); // 600 - 400
    });

    it('discharges at 5% per second when missing power or coolant while remaining active until depleted', () => {
      expect(MIN_SHIELD_POWER).toBe(0.1);
      expect(MIN_SHIELD_COOLANT).toBe(0.1);
      expect(SHIELD_DISCHARGE_PERCENT_PER_SEC).toBe(0.05);

      const s = new ShieldSystem(100);
      s.hp = { fore: 50, aft: 50, port: 50, starboard: 50 };

      // 1. Missing power only (< 0.10): discharges 5%/s (5 HP/s) while staying online & absorbing hits
      //    Missing coolant only (< 0.10): also discharges 5%/s
      //    Missing both: still discharges at 5%/s (not 10%/s)
      const snap1 = s.recharge(1.0, {
        shields_fore: 0.09,
        shields_aft: 1.0,
        shields_port: 0.0,
        shields_starboard: 1.0,
        coolantMap: {
          shields_fore: 1.0,
          shields_aft: 0.05,
          shields_port: 0.0,
          shields_starboard: 1.0,
        },
      });
      expect(s.hp.fore).toBeCloseTo(45, 5);
      expect(s.hp.aft).toBeCloseTo(45, 5);
      expect(s.hp.port).toBeCloseTo(45, 5);
      expect(s.hp.starboard).toBeCloseTo(52.5, 5); // Both supplied -> +2.5%/s regen

      expect(s.isQuadrantPowered('fore')).toBe(false);
      expect(s.isQuadrantCooled('aft')).toBe(false);
      expect(s.isQuadrantSupplied('fore')).toBe(false);
      expect(s.isQuadrantDischarging('fore')).toBe(true);
      expect(s.isQuadrantDischarging('aft')).toBe(true);
      expect(s.isQuadrantDischarging('port')).toBe(true);
      expect(s.isQuadrantDischarging('starboard')).toBe(false);
      expect(s.isQuadrantOnline('fore')).toBe(true);
      expect(s.isQuadrantOnline('aft')).toBe(true);
      expect(s.isQuadrantOnline('port')).toBe(true);
      expect(snap1.discharging.fore).toBe(true);
      expect(snap1.online.fore).toBe(true);
      expect(s.getEffectiveHp('fore')).toBeCloseTo(45, 5);

      // Discharging shield still absorbs incoming hits while hp > 0 (hardness = 0.545 at 0.09 power -> maxBlockable 24.525)
      const res = s.absorbDamage(20, 0, 0, 0);
      expect(res.active).toBe(true);
      expect(res.powered).toBe(false);
      expect(res.absorbed).toBe(20);
      expect(res.overflow).toBe(0);
      expect(res.shieldDepleted).toBe(false);
      expect(s.hp.fore).toBeCloseTo(45 - 20 / 0.545, 5);

      // Drain remaining HP past 0 -> clamps at 0 and flips online/discharging to false
      s.recharge(5.0, {
        shields_fore: 0.09,
        shields_aft: 1.0,
        shields_port: 0.0,
        shields_starboard: 1.0,
        coolantMap: {
          shields_fore: 1.0,
          shields_aft: 0.05,
          shields_port: 0.0,
          shields_starboard: 1.0,
        },
      });
      expect(s.hp.fore).toBe(0);
      expect(s.isQuadrantOnline('fore')).toBe(false);
      expect(s.isQuadrantDischarging('fore')).toBe(false);
      expect(s.getEffectiveHp('fore')).toBe(0);

      // Empty unpowered shield absorbs 0 and passes 100% overflow
      const emptyRes = s.absorbDamage(20, 0, 0, 0);
      expect(emptyRes.absorbed).toBe(0);
      expect(emptyRes.overflow).toBe(20);
      expect(emptyRes.shieldDepleted).toBe(true);

      // Restoring both power and coolant stops discharge and resumes regeneration
      s.recharge(1.0, {
        shields_fore: 0.8,
        coolantMap: { shields_fore: 1.0 },
      });
      expect(s.isQuadrantPowered('fore')).toBe(true);
      expect(s.isQuadrantCooled('fore')).toBe(true);
      expect(s.isQuadrantSupplied('fore')).toBe(true);
      expect(s.isQuadrantDischarging('fore')).toBe(false);
      expect(s.isQuadrantOnline('fore')).toBe(true);
      // emitterHealth.fore dropped from 100 to 97 during emptyRes (overflow 20 * 0.15 = 3)
      // -> emitterFactor = 0.35 + 0.65 * 0.97 = 0.9805 -> 100 * 0.025 * 0.8 * 0.9805 = 1.961
      expect(s.hp.fore).toBeCloseTo(1.961, 5);
    });

    it('absorbs Railgun and Torpedo impacts while discharging (> 0 HP), then bypasses once drained or system offline', () => {
      // 1. Railgun vs discharging Frigate fore shield with remaining HP -> hardness 0.525 at 5% power -> absorbs 157.5, overflows 92.5
      const frigateShields = new ShieldSystem('nebulon_b');
      frigateShields.updatePower({ shields_fore: 0.05 }); // 5% power < 10% cutoff, still holds 300 HP
      expect(frigateShields.isQuadrantPowered('fore')).toBe(false);
      expect(frigateShields.isQuadrantOnline('fore')).toBe(true);
      expect(frigateShields.hp.fore).toBe(300);

      const targetNebulon = { pos: { x: 0, y: 0 }, angle: 0, hullHp: 1200 };
      const slug = { damage: 250, pos: { x: 50, y: 0 } };

      const railRes = applyRailgunImpact(slug, targetNebulon, frigateShields, null);
      expect(railRes.powered).toBe(false);
      expect(railRes.absorbed).toBeCloseTo(157.5, 5);
      expect(railRes.overflow).toBeCloseTo(92.5, 5);
      expect(targetNebulon.hullHp).toBeCloseTo(1107.5, 5);
      expect(frigateShields.hp.fore).toBe(0);
      expect(frigateShields.isQuadrantOnline('fore')).toBe(false);

      // Second Railgun after shield drained to 0 -> 100% hull overflow
      const railResEmpty = applyRailgunImpact(slug, targetNebulon, frigateShields, null);
      expect(railResEmpty.absorbed).toBe(0);
      expect(railResEmpty.overflow).toBe(250);
      expect(targetNebulon.hullHp).toBeCloseTo(857.5, 5);

      // 2. Torpedo vs discharging Dreadnought shield with remaining HP (hardness 0.5 at 0% power -> absorbs 130, overflows 20), vs systemOnline === false
      const dreadShields = new ShieldSystem('yamato');
      dreadShields.updatePower({ shields_fore: 0.0 }); // 0% power, still holds 260 HP
      expect(dreadShields.isQuadrantPowered('fore')).toBe(false);
      expect(dreadShields.isQuadrantOnline('fore')).toBe(true);

      const targetDread = { pos: { x: 0, y: 0 }, angle: 0, hullHp: 2000 };
      const torp = { damage: 150, torpedoType: 'emp_torpedoes', pos: { x: 80, y: 0 } };

      const torpRes = applyTorpedoImpact(torp, targetDread, dreadShields, null);
      expect(torpRes.powered).toBe(false);
      expect(torpRes.absorbed).toBe(130);
      expect(torpRes.overflow).toBe(20);
      expect(targetDread.hullHp).toBe(1980);
      expect(dreadShields.hp.fore).toBe(0);

      // System offline (hyperspace/ion reboot) bypasses even with stored HP
      dreadShields.hp.aft = 260;
      dreadShields.setSystemOnline(false);
      expect(dreadShields.isQuadrantOnline('aft')).toBe(false);
      const aftTorp = { damage: 150, torpedoType: 'emp_torpedoes', pos: { x: -80, y: 0 } };
      const offlineRes = applyTorpedoImpact(aftTorp, targetDread, dreadShields, null);
      expect(offlineRes.absorbed).toBe(0);
      expect(offlineRes.overflow).toBe(150);
      expect(targetDread.hullHp).toBe(1830);
      expect(dreadShields.hp.aft).toBe(260);
    });

    it('treats shields at exactly 10% power (MIN_SHIELD_POWER = 0.1) as powered and active', () => {
      const s = new ShieldSystem(100);
      s.hp.fore = 5; // below capHp (100 * 0.1 = 10)
      s.updatePower({ shields_fore: 0.1 });

      expect(s.isQuadrantPowered('fore')).toBe(true);
      expect(s.getEffectiveHp('fore')).toBe(5);

      // Regenerates at 2.5% of maxHp scaled by 0.1 power: 5 + 100 * 0.025 * 0.1 = 5.25
      s.recharge(1.0, { shields_fore: 0.1 });
      expect(s.hp.fore).toBeCloseTo(5.25, 5);

      // Above capHp (50 > 10), decays gently at overcapDecayRate (2%/s -> 50 -> 48) and absorbs normally
      s.hp.fore = 50;
      s.recharge(1.0, { shields_fore: 0.1 });
      expect(s.hp.fore).toBeCloseTo(48, 5);

      const res = s.absorbDamage(20, 0, 0, 0);
      expect(res.powered).toBe(true);
      expect(res.absorbed).toBe(20);
      expect(res.overflow).toBe(0);
      // hardness at 0.1 power is 0.55 -> shieldDrain = 20 / 0.55
      expect(s.hp.fore).toBeCloseTo(48 - 20 / 0.55, 5);
    });
  });

  describe('Phase 10 Slice 2: 3D Combat Ballistics & Turret Articulation', () => {
    it('calculates 3D lead targeting intercept returning non-zero z, aimPitch, and t', () => {
      // Shooter at (0, 0, 0) moving with vz = 20 m/s
      const shooterPos = { x: 0, y: 0, z: 0 };
      const shooterVel = { x: 50, y: 0, z: 20 };
      // Target at (600, 0, 300) moving with vz = 50 m/s, vy = 100 m/s
      const targetPos = { x: 600, y: 0, z: 300 };
      const targetVel = { x: 50, y: 100, z: 50 };
      const projSpeed = 600;

      const res = calculateLeadTarget(shooterPos, shooterVel, targetPos, targetVel, projSpeed);
      expect(res.t).toBeGreaterThan(0);
      expect(res.timeToIntercept).toBe(res.t);
      expect(res.z).toBeGreaterThan(300);
      expect(res.aimPitch).toBeGreaterThan(0);

      const t = res.t;
      const expectedTargetX = targetPos.x + targetVel.x * t;
      const expectedTargetY = targetPos.y + targetVel.y * t;
      const expectedTargetZ = targetPos.z + targetVel.z * t;
      expect(res.x).toBeCloseTo(expectedTargetX, 2);
      expect(res.y).toBeCloseTo(expectedTargetY, 2);
      expect(res.z).toBeCloseTo(expectedTargetZ, 2);

      // Verify projectile hits target at time t in 3D
      const dirX = Math.cos(res.aimPitch) * Math.cos(res.aimAngle);
      const dirY = Math.cos(res.aimPitch) * Math.sin(res.aimAngle);
      const dirZ = Math.sin(res.aimPitch);

      const projVelX = shooterVel.x + dirX * projSpeed;
      const projVelY = shooterVel.y + dirY * projSpeed;
      const projVelZ = shooterVel.z + dirZ * projSpeed;

      expect(shooterPos.x + projVelX * t).toBeCloseTo(expectedTargetX, 2);
      expect(shooterPos.y + projVelY * t).toBeCloseTo(expectedTargetY, 2);
      expect(shooterPos.z + projVelZ * t).toBeCloseTo(expectedTargetZ, 2);
    });

    it('fires 3D laser and railgun projectiles climbing and diving along z', () => {
      const weapons = new WeaponSystem(GENERIC_HULL);
      const ship = {
        id: 'ship_3d',
        pos: { x: 0, y: 0, z: 100 },
        vel: { x: 0, y: 0, z: 10 },
      };

      // 1. Laser climbing along +z with aimPitch = 30 deg (~0.5236 rad)
      const pitchUp = (30 * Math.PI) / 180;
      const laserProj = weapons.fireLaser(ship, 0, 1.0, pitchUp);
      expect(laserProj).not.toBeNull();
      expect(laserProj.pos.z).toBe(100);
      expect(laserProj.aimPitch).toBeCloseTo(pitchUp, 4);
      expect(laserProj.vel.z).toBeCloseTo(Math.sin(pitchUp) * weapons.laserMuzzleSpeed, 2);
      expect(laserProj.vel.x).toBeCloseTo(Math.cos(pitchUp) * weapons.laserMuzzleSpeed, 2);

      // 2. Railgun diving along -z with aimPitch = -45 deg (~ -0.7854 rad)
      weapons.chargeProgress = 1.0;
      weapons.railgunCooldown = 0;
      const pitchDown = (-45 * Math.PI) / 180;
      const railSlug = weapons.releaseRailgun(ship, 0, 1.0, pitchDown);
      expect(railSlug).not.toBeNull();
      expect(railSlug.pos.z).toBe(100);
      expect(railSlug.aimPitch).toBeCloseTo(pitchDown, 4);
      expect(railSlug.vel.z).toBeCloseTo(10 + Math.sin(pitchDown) * weapons.railgunMuzzleSpeed, 2);
      expect(railSlug.vel.x).toBeCloseTo(Math.cos(pitchDown) * weapons.railgunMuzzleSpeed, 2);
    });

    it('articulates railgun pitch slew rate limited to <= 20 deg/s and jams when damaged', () => {
      const weapons = new WeaponSystem(GENERIC_HULL);
      const shipAngle = 0;
      const shipPitch = 0;
      const desiredAngle = 0;
      const desiredPitch = (60 * Math.PI) / 180; // 60 deg pitch up

      // Step 1.0s at baseline 1.0x power: pitch should increase by at most RAILGUN_MAX_SLEW_RATE (20 deg)
      const state1 = weapons.updateRailgunTraverse(1.0, shipAngle, desiredAngle, { weapons_railgun: 1.0 }, shipPitch, desiredPitch);
      expect(state1.railgunPitch).toBeCloseTo(RAILGUN_MAX_SLEW_RATE, 4);
      expect(state1.railgunLocalPitch).toBeCloseTo(RAILGUN_MAX_SLEW_RATE, 4);
      expect(state1.railgunJammed).toBe(false);

      // Step another 1.0s: pitch should reach 2 * RAILGUN_MAX_SLEW_RATE (40 deg)
      const state2 = weapons.updateRailgunTraverse(1.0, shipAngle, desiredAngle, { weapons_railgun: 1.0 }, shipPitch, desiredPitch);
      expect(state2.railgunPitch).toBeCloseTo(2 * RAILGUN_MAX_SLEW_RATE, 4);

      // Damage railgunHardware to <= 15 (jammed threshold)
      weapons.railgunHardware.health = 10;
      const jammedPitch = weapons.railgunPitch;
      const jammedState = weapons.updateRailgunTraverse(1.0, shipAngle, desiredAngle, { weapons_railgun: 1.0 }, shipPitch, desiredPitch);
      expect(jammedState.railgunJammed).toBe(true);
      expect(jammedState.railgunSlewRate).toBe(0);
      expect(jammedState.railgunPitch).toBeCloseTo(jammedPitch, 4);
    });

    it('steers 3D homing torpedoes converging toward elevated and depressed targets', () => {
      const weapons = new WeaponSystem('nebulon_b');
      const ship = { id: 'shooter', pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 } };

      // Target elevated at z = 400
      const targetElevated = { id: 'target_up', pos: { x: 600, y: 0, z: 400 }, vel: { x: 0, y: 0, z: 0 }, hullHp: 1000 };
      const torpUp = weapons.launchTorpedo(ship, 0, 'target_up', 1.0, 0);
      expect(torpUp.vel.z).toBeCloseTo(0, 3);

      // Step simulation: torpedo should pitch up toward target (positive vel.z)
      weapons.updateProjectiles([torpUp], 0.2, [targetElevated], [], [], []);
      expect(torpUp.vel.z).toBeGreaterThan(10);
      expect(torpUp.pos.z).toBeGreaterThan(0);

      // Target depressed at z = -400 (note Frigate bow tubes launch from z = +20 m)
      const targetDepressed = { id: 'target_down', pos: { x: 600, y: 0, z: -400 }, vel: { x: 0, y: 0, z: 0 }, hullHp: 1000 };
      weapons.torpedoCooldown = 0;
      const torpDown = weapons.launchTorpedo(ship, 0, 'target_down', 1.0, 0);
      const startZ = torpDown.pos.z;
      expect(torpDown.vel.z).toBeCloseTo(0, 3);

      // Step simulation: torpedo pitches down and drops below its launch tube Z, then below 0
      weapons.updateProjectiles([torpDown], 0.2, [targetDepressed], [], [], []);
      expect(torpDown.vel.z).toBeLessThan(-10);
      expect(torpDown.pos.z).toBeLessThan(startZ);
      weapons.updateProjectiles([torpDown], 0.4, [targetDepressed], [], [], []);
      expect(torpDown.pos.z).toBeLessThan(0);
    });

    it('deflects railgun slug kinetic trajectory in 3D (including vel.z and aimPitch) upon hitting debris', () => {
      const weapons = new WeaponSystem('nebulon_b');
      const slug = {
        id: 'slug_3d_deflect',
        type: 'railgun',
        pos: { x: 100, y: 0, z: 50 },
        vel: { x: 500, y: 0, z: 200 },
        radius: 6,
        lifetime: 5,
        damage: 300,
        destroyed: false,
      };

      // Debris chunk located ahead and higher in Z
      const debris = {
        pos: { x: 110, y: 0, z: 65 },
        radius: 15,
      };

      weapons.updateProjectiles([slug], 0.016, [], [], [], [debris]);

      expect(slug.deflected).toBe(true);
      // Slug hit debris with positive normal.z, so vel.z should be reflected downward
      expect(slug.vel.z).toBeLessThan(200);
      expect(typeof slug.aimPitch).toBe('number');
      expect(slug.aimPitch).toBeCloseTo(Math.atan2(slug.vel.z, Math.hypot(slug.vel.x, slug.vel.y)), 3);
    });
  });

  describe('Phase 11: Straight Non-Torpedo Ballistics & Monotonic Projectile IDs', () => {
    it('maintains straight ballistic flight for Pulse Lasers and Heavy Railguns near strong gravity wells', () => {
      const weapons = new WeaponSystem(GENERIC_HULL);
      const ship = { id: 'ship_shooter', pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 } };

      // Strong gravity well nearby, perpendicular to trajectory (at y: 500)
      const gravityWells = [{ x: 0, y: 500, z: 0, mass: 5000 }];

      // Fire Pulse Laser along +X axis (aimAngle = 0, aimPitch = 0)
      const laser = weapons.fireLaser(ship, 0, 1.0, 0);
      expect(laser).not.toBeNull();
      const initialLaserVel = { ...laser.vel };
      const initialLaserAngle = laser.aimAngle;
      const initialLaserPitch = laser.aimPitch;

      // Charge and release Heavy Railgun slug along +X axis
      weapons.charging = true;
      weapons.chargeProgress = 1.0;
      const slug = weapons.releaseRailgun(ship, 0, 1.0, 0);
      expect(slug).not.toBeNull();
      const initialSlugVel = { ...slug.vel };
      const initialSlugAngle = slug.aimAngle;
      const initialSlugPitch = slug.aimPitch;

      // Advance updateProjectiles for 1.0s (20 steps of dt = 0.05)
      for (let step = 0; step < 20; step++) {
        weapons.updateProjectiles([laser, slug], 0.05, [], gravityWells, [], []);
      }

      // Assert (vel.x, vel.y, vel.z) remains strictly unchanged for laser (zero lateral drift/curvature)
      expect(laser.vel.x).toBe(initialLaserVel.x);
      expect(laser.vel.y).toBe(initialLaserVel.y);
      expect(laser.vel.z).toBe(initialLaserVel.z);
      expect(laser.aimAngle).toBe(initialLaserAngle);
      expect(laser.aimPitch).toBe(initialLaserPitch);
      expect(laser.pos.y).toBe(0);
      expect(laser.pos.z).toBe(0);

      // Assert (vel.x, vel.y, vel.z) remains strictly unchanged for railgun slug (zero lateral drift/curvature)
      expect(slug.vel.x).toBe(initialSlugVel.x);
      expect(slug.vel.y).toBe(initialSlugVel.y);
      expect(slug.vel.z).toBe(initialSlugVel.z);
      expect(slug.aimAngle).toBe(initialSlugAngle);
      expect(slug.aimPitch).toBe(initialSlugPitch);
      expect(slug.pos.y).toBe(0);
      expect(slug.pos.z).toBe(0);
    });

    it('curves torpedoes via homing steering toward targets, and curves via gravity when lock is broken', () => {
      const weapons = new WeaponSystem('nebulon_b');
      const ship = { id: 'shooter', pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 } };
      const gravityWells = [{ x: 0, y: 500, z: 0, mass: 5000 }];

      // Part A: Homing torpedo continues steering toward target
      const target = { id: 'target_curving', pos: { x: 600, y: 400, z: 0 }, vel: { x: 0, y: 0, z: 0 }, hullHp: 1000 };
      const homingTorp = weapons.launchTorpedo(ship, 0, 'target_curving', 1.0, 0);
      expect(homingTorp).not.toBeNull();
      expect(homingTorp.lockBroken).toBe(false);

      // Advance simulation: torpedo should steer/curve toward target (positive Y velocity and positive aimAngle)
      weapons.updateProjectiles([homingTorp], 0.2, [target], [], [], []);
      expect(homingTorp.vel.y).toBeGreaterThan(0);
      expect(homingTorp.aimAngle).toBeGreaterThan(0);

      // Part B: Torpedo responds to gravity wells when lockBroken is true
      weapons.torpedoCooldown = 0;
      const unguidedTorp = weapons.launchTorpedo(ship, 0, 'target_curving', 1.0, 0);
      expect(unguidedTorp).not.toBeNull();
      unguidedTorp.lockBroken = true; // Lock broken (e.g. from ECM or nebula)
      const initialTorpVy = unguidedTorp.vel.y; // 0

      // Advance simulation near gravity well at y: 500
      weapons.updateProjectiles([unguidedTorp], 0.2, [target], gravityWells, [], []);
      // Gravity well at y: 500 should pull unguided torpedo toward +Y
      expect(unguidedTorp.vel.y).toBeGreaterThan(initialTorpVy);
      expect(unguidedTorp.pos.y).toBeGreaterThan(0);
    });

    it('generates unique sequential projectile IDs across rapid burst firing', () => {
      const weapons = new WeaponSystem('nebulon_b', 'swarm_missiles');
      const ship = { id: 'ship_burst', pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 } };

      const ids = [];

      // Burst fire lasers
      for (let i = 0; i < 20; i++) {
        weapons.cooldown = 0;
        weapons.heat = 0;
        const p = weapons.fireLaser(ship, 0, 1.0, 0);
        expect(p).not.toBeNull();
        expect(p.id).toMatch(/^laser_\d+_\d+_[a-z0-9]+$/);
        ids.push(p.id);
      }

      // Burst fire railgun slugs
      for (let i = 0; i < 20; i++) {
        weapons.charging = true;
        weapons.chargeProgress = 1.0;
        weapons.railgunCooldown = 0;
        const p = weapons.releaseRailgun(ship, 0, 1.0, 0);
        expect(p).not.toBeNull();
        expect(p.id).toMatch(/^railgun_\d+_\d+_[a-z0-9]+$/);
        ids.push(p.id);
      }

      // Burst fire torpedoes
      for (let i = 0; i < 20; i++) {
        weapons.magazine = 20;
        weapons.torpedoCooldown = 0;
        const p = weapons.launchTorpedo(ship, 0, null, 1.0, 0);
        expect(p).not.toBeNull();
        expect(p.id).toMatch(/^torpedo_\d+_\d+_[a-z0-9]+$/);
        ids.push(p.id);
      }

      expect(ids.length).toBe(60);
      const uniqueIds = new Set(ids);
      expect(uniqueIds.size).toBe(60);
    });
  });

  describe('Phase 12: Charged Railgun Bypass, Thermal Overheating & Projectile Range Culling', () => {
    const testShip = { id: 'ship_alpha', pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 } };

    it('prevents uncharged railgun from charging at 0 power, but allows pre-charged railgun to fire with 0 power', () => {
      const weapons = new WeaponSystem('nebulon_b');

      // 1. Uncharged railgun cannot build charge at 0 power
      weapons.startRailgunCharge();
      expect(weapons.charging).toBe(true);
      expect(weapons.chargeProgress).toBe(0);

      weapons.update(1.0, { weapons_railgun: 0 });
      expect(weapons.chargeProgress).toBe(0);

      // Attempt to release uncharged railgun returns null
      expect(weapons.releaseRailgun(testShip, 0, 0)).toBeNull();

      // 2. Charge to 100% with power
      weapons.update(2.0, { weapons_railgun: 1.0 });
      expect(weapons.chargeProgress).toBe(1.0);

      // 3. Cut grid power completely: weapons_railgun = 0
      // Pre-charged capacitors allow discharge even at 0 power!
      const slug = weapons.releaseRailgun(testShip, 0, 0);
      expect(slug).not.toBeNull();
      expect(slug.type).toBe('railgun');
      expect(slug.damage).toBe(weapons.railgunBaseDamage); // 250
      expect(weapons.chargeProgress).toBe(0);
      expect(weapons.railgunCooldown).toBe(RAILGUN_COOLDOWN_SEC);
    });

    it('overheats railgun, torpedoes, and shields when operated without coolant, operating at reduced effectiveness', () => {
      const weapons = new WeaponSystem('nebulon_b');
      const dt = 0.1;
      const zeroCoolantMap = {
        weapons_railgun: 1.0,
        weapons_torpedo: 1.0,
        coolantMap: {
          weapons_railgun: 0,
          weapons_torpedo: 0,
        },
      };

      // 1. Heavy Railgun overheat without coolant
      weapons.startRailgunCharge();
      for (let i = 0; i < 40; i++) {
        weapons.update(dt, zeroCoolantMap);
        if (weapons.chargeProgress >= 1.0) weapons.chargeProgress = 0.5; // keep actively charging
      }
      expect(weapons.railgunHeat).toBe(100);
      expect(weapons.railgunOverheated).toBe(true);

      // Overheated railgun charge rate builds at 0.30x speed
      weapons.chargeProgress = 0;
      weapons.update(0.2, zeroCoolantMap);
      const overheatedCharge = weapons.chargeProgress;
      expect(overheatedCharge).toBeGreaterThan(0);
      expect(overheatedCharge).toBeLessThan(0.2); // severely slowed compared to nominal 1.2s charge time

      // Cool railgun down below 75 heat with coolant
      weapons.stopRailgunCharge();
      const cooledMap = { weapons_railgun: 0, coolantMap: { weapons_railgun: 1.0 } };
      for (let i = 0; i < 30; i++) {
        weapons.update(dt, cooledMap);
      }
      expect(weapons.railgunHeat).toBeLessThanOrEqual(75);
      expect(weapons.railgunOverheated).toBe(false);

      // 2. Torpedo reload overheat without coolant
      weapons.torpedoCooldown = 1.0;
      for (let i = 0; i < 40; i++) {
        weapons.torpedoCooldown = 1.0; // keep tube active
        weapons.update(dt, zeroCoolantMap);
      }
      expect(weapons.torpedoHeat).toBe(100);
      expect(weapons.torpedoOverheated).toBe(true);

      // Overheated torpedo recovers cooldown at 0.30x rate
      weapons.torpedoCooldown = 1.0;
      weapons.update(0.5, zeroCoolantMap);
      expect(weapons.torpedoCooldown).toBeGreaterThan(0.7); // recovered much less than 0.5s

      // 3. Shield quadrant overheat with low coolant (0.2 >= MIN_SHIELD_COOLANT) and discharge at 0 coolant
      const shields = new ShieldSystem('nebulon_b');
      shields.hp.fore = 50; // Damaged, actively regenerating
      const shieldLowCoolant = {
        shields_fore: 1.0,
        coolantMap: { shields_fore: 0.2 },
      };

      for (let i = 0; i < 55; i++) {
        shields.hp.fore = 50; // keep actively regenerating
        shields.recharge(dt, shieldLowCoolant);
      }
      expect(shields.heat.fore).toBe(100);
      expect(shields.overheated.fore).toBe(true);

      // Overheated shield regenerates at 0.25x rate
      shields.hp.fore = 50;
      shields.recharge(1.0, shieldLowCoolant);
      const overheatedRegen = shields.hp.fore - 50;
      // Nominal regen at 100% power and full coolant: 300 * 0.025 * 1.0 = 7.5 HP/s
      // Overheated (0.25x) and coolantEff = 0.4 + 0.6 * 0.2 = 0.52 -> 300 * 0.025 * 0.52 * 0.25 = 0.975 HP/s
      expect(overheatedRegen).toBeCloseTo(0.975, 2);

      // Cool shield down below 75 heat
      const shieldFullCoolant = { shields_fore: 0, coolantMap: { shields_fore: 1.0 } };
      for (let i = 0; i < 30; i++) {
        shields.recharge(dt, shieldFullCoolant);
      }
      expect(shields.heat.fore).toBeLessThanOrEqual(75);
      expect(shields.overheated.fore).toBe(false);

      // At 0 coolant (< MIN_SHIELD_COOLANT), shield discharges at 5%/s (15 HP/s on Frigate fore) instead of regenerating
      shields.hp.fore = 50;
      shields.recharge(1.0, { shields_fore: 1.0, coolantMap: { shields_fore: 0 } });
      expect(shields.hp.fore).toBeCloseTo(35, 4);
    });

    it('keeps projectiles active at 4000m and culls them past the expanded ARENA_RADIUS (5250m)', () => {
      const weapons = new WeaponSystem('nebulon_b');

      const projInArena = {
        id: 'laser_test_in',
        type: 'laser',
        pos: { x: 4000, y: 0, z: 0 },
        vel: { x: 600, y: 0, z: 0 },
        lifetime: 5.0,
        destroyed: false,
      };

      const projPastArena = {
        id: 'laser_test_out',
        type: 'laser',
        pos: { x: ARENA_RADIUS + 50, y: 0, z: 0 },
        vel: { x: 600, y: 0, z: 0 },
        lifetime: 5.0,
        destroyed: false,
      };

      const surviving = weapons.updateProjectiles([projInArena, projPastArena], 0.016, [], [], [], []);

      expect(projInArena.destroyed).toBe(false);
      expect(projPastArena.destroyed).toBe(true);
      expect(surviving.some(p => p.id === 'laser_test_in')).toBe(true);
      expect(surviving.some(p => p.id === 'laser_test_out')).toBe(false);
    });
  });

  describe('Phase 13 Slice 2 — 120% Power & Coolant Boost for Weapons & Shields', () => {
    const testShip = { id: 'ship_boost', pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 } };

    it('boosts pulse laser damage (21.6) and heat dissipation (14.4 heat/s) with 1.2 power and 1.2 coolant', () => {
      const weapons = new WeaponSystem(GENERIC_HULL);

      // 1.2 power increases pulse laser damage: 18 * 1.2 = 21.6
      const laser1 = weapons.fireLaser(testShip, 0, 1.0);
      weapons.cooldown = 0;
      const laserBoosted = weapons.fireLaser(testShip, 0, 1.2);
      expect(laser1.damage).toBe(18);
      expect(laserBoosted.damage).toBeCloseTo(21.6, 2);

      // 1.2 coolant increases heat dissipation: 12.0 * 1.2 = 14.4/s
      weapons.heat = 60;
      weapons.update(1.0, { weapons_laser: 1.0, coolantMap: { weapons_laser: 1.2 } });
      expect(weapons.heat).toBeCloseTo(60 - 14.4, 4);
    });

    it('boosts railgun slew rate (1.16x), charge speed (1.10x) and slug damage (300) with 1.2 power', () => {
      const weapons = new WeaponSystem(GENERIC_HULL);

      // 1.2 power yields 1.16x slew rate (0.2 + 0.8 * 1.2)
      weapons.updateRailgunTraverse(1 / 60, 0, Math.PI / 2, {
        weapons_railgun: 1.2,
        coolantMap: { weapons_railgun: 1.0 },
      });
      expect(weapons.railgunSlewRate).toBeCloseTo(RAILGUN_MAX_SLEW_RATE * 1.16, 5);

      // 1.2 power yields 1.10x charge speed (0.5 + 0.5 * 1.2 -> 0.55 after 0.6s)
      weapons.startRailgunCharge();
      weapons.update(0.6, {
        weapons_railgun: 1.2,
        coolantMap: { weapons_railgun: 1.0 },
      });
      expect(weapons.chargeProgress).toBeCloseTo(0.55, 3);

      // 1.2 power yields 300 slug damage (250 * 1.2)
      weapons.chargeProgress = 1.0;
      const slug = weapons.releaseRailgun(testShip, 0, 1.2);
      expect(slug).not.toBeNull();
      expect(slug.damage).toBe(300);
    });

    it('boosts torpedo damage (480) and turn rate (1.8) with 1.2 power, clamps coolant cooldown recovery at 1.0, and scales <= 1.0 power', () => {
      const weapons = new WeaponSystem('nebulon_b');

      // 1.2 power scales damage to 480 (400 * 1.2) and turnRate to 1.8 (2.5 * SHIP_PACING_SCALE * 1.2)
      const boostedTorp = weapons.launchTorpedo(testShip, 0, 'enemy1', 1.2);
      expect(boostedTorp).not.toBeNull();
      expect(boostedTorp.damage).toBe(480);
      expect(boostedTorp.turnRate).toBeCloseTo(2.5 * SHIP_PACING_SCALE * 1.2, 4);

      // power 0.8 retains baseline damage (400) and scales turn rate via 0.5 + 0.5 * 0.8 = 0.9
      weapons.torpedoCooldown = 0;
      const baselineTorp = weapons.launchTorpedo(testShip, 0, 'enemy1', 0.8);
      expect(baselineTorp).not.toBeNull();
      expect(baselineTorp.damage).toBe(400);
      expect(baselineTorp.turnRate).toBeCloseTo(2.5 * SHIP_PACING_SCALE * 0.9, 4);

      // Coolant > 1.0 clamps torpThermalEff to 1.0 (recovers by 0.5 in 0.5s)
      weapons.torpedoCooldown = 1.0;
      weapons.update(0.5, { coolantMap: { weapons_torpedo: 1.2 } });
      expect(weapons.torpedoCooldown).toBeCloseTo(0.5, 4);
    });

    it('boosts shield recharge rate with 1.2 power (4.05 HP/s), cools at 1.0 power, and heats in overdrive', () => {
      const shields = new ShieldSystem(100);
      shields.hp.fore = 20;

      // 1.2 power & 1.2 coolant (clamped to 1.0): 100 * 0.025 * 1.2 * 1.35 * 1.0 = 4.05 HP/s
      shields.recharge(1.0, {
        shields_fore: 1.2,
        coolantMap: { shields_fore: 1.2 },
      });
      expect(shields.hp.fore).toBeCloseTo(20 + 100 * SHIELD_RECHARGE_PERCENT_PER_SEC * 1.2 * SHIELD_BOOST_REGEN_MULT, 4);

      // At 1.0 power and full HP (idle), cools at 14.0 heat/s (coolRateBase 12 * 1.0 + idleCoolBonus 2.0)
      shields.thermal.fore.heat = 50;
      shields.heat.fore = 50;
      shields.hp.fore = 100;
      shields.recharge(1.0, {
        shields_fore: 1.0,
        coolantMap: { shields_fore: 1.0 },
      });
      expect(shields.heat.fore).toBeCloseTo(50 - 14.0, 4);

      // In boosted overdrive (1.2 power > 1.0 safe limit), shield heats at 4.8 heat/s (24 * 0.2)
      shields.recharge(1.0, {
        shields_fore: 1.2,
        coolantMap: { shields_fore: 1.2 },
      });
      expect(shields.heat.fore).toBeCloseTo(36 + 4.8, 4);
    });
  });

  describe('Phase 19 Slice 1: Weapon Torpedo Speed & Railgun/Torpedo Cooldown Scaling', () => {
    it('scales torpedo muzzle speed (150 m/s), railgun cooldown (2.5s), torpedo cooldown (5/3s), and lifetime (25.0s) by SHIP_PACING_SCALE', () => {
      expect(TORPEDO_MUZZLE_SPEED).toBe(150);
      expect(RAILGUN_COOLDOWN_SEC).toBe(2.5);
      expect(TORPEDO_COOLDOWN_SEC).toBeCloseTo(5 / 3, 5);
      expect(TORPEDO_LIFETIME_SEC).toBeCloseTo(25.0, 5);

      const weapons = new WeaponSystem('nebulon_b');
      const ship = { id: 'ship1', pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 } };

      // Torpedo launch sets muzzle speed to 150, frigate cooldown to 2.0s, lifetime to 25.0
      const torp = weapons.launchTorpedo(ship, 0, 'target1');
      expect(torp.speed).toBe(150);
      expect(torp.lifetime).toBeCloseTo(25.0, 5);
      expect(weapons.torpedoCooldown).toBeCloseTo(NEBULON_TORPEDO_COOLDOWN_SEC, 5);
      expect(weapons.torpedoCooldown).toBe(2.0);

      // Railgun release sets cooldown to 2.5s
      weapons.chargeProgress = 1.0;
      weapons.railgunCooldown = 0;
      const slug = weapons.releaseRailgun(ship, 0, 1.0);
      expect(slug).not.toBeNull();
      expect(weapons.railgunCooldown).toBe(2.5);

      // Torpedo cooldown recovers at torpThermalEff * (overheated ? 0.30 : 1.0)
      const beforeCd = weapons.torpedoCooldown;
      weapons.update(0.5, { coolantMap: { weapons_torpedo: 1.0 } }); // torpThermalEff = 1.0
      expect(weapons.torpedoCooldown).toBeCloseTo(beforeCd - 0.5, 4);

      // Boosted torpedo at power 1.2 scales muzzle speed (150 * 1.06 = 159), damage (480), and turnRate (1.8)
      weapons.torpedoCooldown = 0;
      const boostedTorp = weapons.launchTorpedo(ship, 0, 'target2', 1.2);
      expect(boostedTorp.speed).toBeCloseTo(159, 4);
      expect(boostedTorp.damage).toBe(480);
      expect(boostedTorp.turnRate).toBeCloseTo(2.5 * SHIP_PACING_SCALE * 1.2, 4);
    });

    it('caps Nebulon-B frigate to max 1 torpedo per 2.0s and Yamato dreadnought to max 1 torpedo per 3.0s even when boosted', () => {
      expect(NEBULON_TORPEDO_COOLDOWN_SEC).toBe(2.0);
      expect(YAMATO_TORPEDO_COOLDOWN_SEC).toBe(3.0);

      const ship = { id: 'ship_rate', pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 } };
      const boostedPower = {
        weapons_torpedo: 1.4,
        coolantMap: { weapons_torpedo: 1.4 },
      };

      const frigateWeapons = new WeaponSystem('nebulon_b');
      expect(frigateWeapons.torpedoCooldownSec).toBe(2.0);
      expect(frigateWeapons.launchTorpedo(ship, 0, 'target1', 1.4)).not.toBeNull();
      expect(frigateWeapons.torpedoCooldown).toBe(2.0);
      frigateWeapons.update(1.5, boostedPower);
      expect(frigateWeapons.torpedoCooldown).toBe(0.5);
      expect(frigateWeapons.launchTorpedo(ship, 0, 'target1', 1.4)).toBeNull();
      frigateWeapons.update(0.45, boostedPower);
      expect(frigateWeapons.torpedoCooldown).toBeCloseTo(0.05, 5);
      expect(frigateWeapons.launchTorpedo(ship, 0, 'target1', 1.4)).toBeNull();
      frigateWeapons.update(0.06, boostedPower);
      expect(frigateWeapons.torpedoCooldown).toBe(0);
      expect(frigateWeapons.launchTorpedo(ship, 0, 'target1', 1.4)).not.toBeNull();

      const dreadWeapons = new WeaponSystem('yamato');
      expect(dreadWeapons.torpedoCooldownSec).toBe(3.0);
      expect(dreadWeapons.launchTorpedo(ship, 0, 'target1', 1.4)).not.toBeNull();
      expect(dreadWeapons.torpedoCooldown).toBe(3.0);
      dreadWeapons.update(2.5, boostedPower);
      expect(dreadWeapons.torpedoCooldown).toBe(0.5);
      expect(dreadWeapons.launchTorpedo(ship, 0, 'target1', 1.4)).toBeNull();
      dreadWeapons.update(0.45, boostedPower);
      expect(dreadWeapons.torpedoCooldown).toBeCloseTo(0.05, 5);
      expect(dreadWeapons.launchTorpedo(ship, 0, 'target1', 1.4)).toBeNull();
      dreadWeapons.update(0.06, boostedPower);
      expect(dreadWeapons.torpedoCooldown).toBe(0);
      expect(dreadWeapons.launchTorpedo(ship, 0, 'target1', 1.4)).not.toBeNull();
    });
  });

  describe('Phase 25 Slice 1: Ship Explosion Blast & Mutual Destruction', () => {
    it('defines SHIP_EXPLOSION_SPECS for corvette, frigate, and dreadnought hull classes', () => {
      expect(SHIP_EXPLOSION_SPECS).toBeDefined();
      expect(SHIP_EXPLOSION_SPECS.rocinante).toEqual({
        radius: 450,
        maxDamage: 450,
        impulse: 120000,
      });
      expect(SHIP_EXPLOSION_SPECS.nebulon_b).toEqual({
        radius: 600,
        maxDamage: 700,
        impulse: 200000,
      });
      expect(SHIP_EXPLOSION_SPECS.yamato).toEqual({
        radius: 800,
        maxDamage: 1100,
        impulse: 320000,
      });
    });

    it('returns empty results safely when exploding ship or blast position is missing', () => {
      const empty1 = applyShipExplosionBlast(null);
      expect(empty1).toEqual({
        damagedShip: null,
        damagedAsteroids: [],
        damagedFragments: [],
        pushedDebrisCount: 0,
        pushedDerelict: false,
        derelictDestroyed: false,
      });

      const empty2 = applyShipExplosionBlast({});
      expect(empty2.damagedShip).toBeNull();
      expect(empty2.damagedAsteroids).toEqual([]);
      expect(empty2.pushedDebrisCount).toBe(0);
      expect(empty2.pushedDerelict).toBe(false);
    });

    it('applies falloff-scaled shield-first damage + radial impulse to nearby opposing ship inside radius and zero outside radius', () => {
      const explodingShip = {
        id: 'alpha',
        hullClass: 'nebulon_b',
        body: { pos: { x: 0, y: 0, z: 0 } },
      };

      // Target ship is at (300, 0, 0), facing East (angle = 0, rollState = 0).
      // Blast comes from West -> hitVec is (-300, 0, 0) -> quadrant is 'aft'.
      const targetShields = new ShieldSystem('nebulon_b');
      targetShields.hp.aft = 150;

      const otherShipInside = {
        id: 'omega',
        hullClass: 'nebulon_b',
        hullHp: 1000,
        shields: targetShields,
        body: {
          pos: { x: 300, y: 0, z: 0 },
          vel: { x: 0, y: 0, z: 0 },
          angle: 0,
          rollState: 0,
          length: 60,
          mass: 1800,
          armor: 40,
          hullHp: 1000,
          omega: 0,
        },
      };

      // Frigate spec: radius = 600, maxDamage = 700, impulse = 200000
      // centerDist = 300, shipRadius = 60 * 0.4 = 24 -> effectiveDist = 276
      // falloff = 1 - 276 / 600 = 0.54
      // rawDamage = 700 * 0.54 = 378
      // aft shield absorbs 150 -> overflow = 228
      // hullDamage = Math.max(0, 228 - 40 * 0.25) = 228 - 10 = 218
      // dv = (200000 * 0.54) / 1800 = 60 m/s eastward (+X)
      const resInside = applyShipExplosionBlast(explodingShip, {
        otherShip: otherShipInside,
        rng: () => 0.5,
      });

      expect(resInside.damagedShip).not.toBeNull();
      expect(resInside.damagedShip.shipId).toBe('omega');
      expect(resInside.damagedShip.quadrant).toBe('aft');
      expect(resInside.damagedShip.rawDamage).toBeCloseTo(378, 2);
      expect(resInside.damagedShip.shieldAbsorbed).toBeCloseTo(150, 2);
      expect(resInside.damagedShip.hullDamage).toBeCloseTo(218, 2);
      expect(resInside.damagedShip.falloff).toBeCloseTo(0.54, 4);

      expect(otherShipInside.hullHp).toBeCloseTo(1000 - 218, 2);
      expect(otherShipInside.body.hullHp).toBeCloseTo(1000 - 218, 2);
      expect(targetShields.hp.aft).toBe(0);

      // Verify linear impulse pushed outward (+X)
      expect(otherShipInside.body.vel.x).toBeCloseTo(60, 2);
      expect(otherShipInside.body.vel.y).toBeCloseTo(0, 2);

      // Now verify opposing ship outside blast radius takes zero damage
      const otherShipOutside = {
        id: 'omega2',
        hullClass: 'nebulon_b',
        hullHp: 1000,
        shields: new ShieldSystem('nebulon_b'),
        body: {
          pos: { x: 700, y: 0, z: 0 },
          vel: { x: 0, y: 0, z: 0 },
          angle: 0,
          length: 60,
          mass: 1800,
          armor: 40,
          hullHp: 1000,
        },
      };

      const resOutside = applyShipExplosionBlast(explodingShip, {
        otherShip: otherShipOutside,
      });

      expect(resOutside.damagedShip).toBeNull();
      expect(otherShipOutside.hullHp).toBe(1000);
      expect(otherShipOutside.body.vel.x).toBe(0);
      expect(otherShipOutside.shields.hp.aft).toBe(200);
    });

    it('damages ship directly when shields are absent', () => {
      const explodingShip = {
        id: 'alpha',
        hullClass: 'rocinante', // radius = 450, maxDamage = 450, impulse = 120000
        pos: { x: 0, y: 0, z: 0 },
      };

      const otherShipNoShields = {
        id: 'omega',
        hullHp: 500,
        body: {
          pos: { x: 200, y: 0, z: 0 },
          vel: { x: 0, y: 0, z: 0 },
          length: 40, // shipRadius = 16
          mass: 1000,
          armor: 20,
          hullHp: 500,
        },
      };

      // effectiveDist = 200 - 16 = 184
      // falloff = 1 - 184 / 450 = 266 / 450 ~= 0.59111
      // rawDamage = 450 * (266 / 450) = 266
      // hullDamage = Math.max(0, 266 - 20 * 0.25) = 261
      const res = applyShipExplosionBlast(explodingShip, {
        otherShip: otherShipNoShields,
      });

      expect(res.damagedShip).not.toBeNull();
      expect(res.damagedShip.shieldAbsorbed).toBe(0);
      expect(res.damagedShip.rawDamage).toBeCloseTo(266, 2);
      expect(res.damagedShip.hullDamage).toBeCloseTo(261, 2);
      expect(otherShipNoShields.hullHp).toBeCloseTo(239, 2);
      expect(otherShipNoShields.body.hullHp).toBeCloseTo(239, 2);
    });

    it('skips same ship, dead ships, and hyperspace jumping ships', () => {
      const explodingShip = {
        id: 'alpha',
        hullClass: 'nebulon_b',
        body: { pos: { x: 0, y: 0, z: 0 } },
      };

      // Same ship
      const sameShip = {
        id: 'alpha',
        hullHp: 800,
        body: { pos: { x: 100, y: 0, z: 0 } },
      };
      expect(applyShipExplosionBlast(explodingShip, { otherShip: sameShip }).damagedShip).toBeNull();

      // Dead ship (destroyed = true)
      const destroyedShip = {
        id: 'omega_dead',
        destroyed: true,
        hullHp: 500,
        body: { pos: { x: 100, y: 0, z: 0 } },
      };
      expect(applyShipExplosionBlast(explodingShip, { otherShip: destroyedShip }).damagedShip).toBeNull();

      // Dead ship (hullHp <= 0)
      const zeroHpShip = {
        id: 'omega_zero',
        hullHp: 0,
        body: { pos: { x: 100, y: 0, z: 0 }, hullHp: 0 },
      };
      expect(applyShipExplosionBlast(explodingShip, { otherShip: zeroHpShip }).damagedShip).toBeNull();

      // Jumping ship
      const jumpingShip = {
        id: 'omega_jumping',
        hullHp: 800,
        hyperspace: { state: 'jumping' },
        body: { pos: { x: 100, y: 0, z: 0 } },
      };
      expect(applyShipExplosionBlast(explodingShip, { otherShip: jumpingShip }).damagedShip).toBeNull();
    });

    it('damages and shatters nearby asteroids, spawning dynamic debris chunks with outward velocity', () => {
      const explodingShip = {
        id: 'alpha',
        hullClass: 'yamato', // radius = 800, maxDamage = 1100, impulse = 320000
        pos: { x: 0, y: 0, z: 0 },
      };

      const closeAsteroid = {
        id: 'ast_close',
        pos: { x: 200, y: 0, z: 0 },
        radius: 60,
        hp: 150,
        maxHp: 200,
        destroyed: false,
      };

      const farAsteroid = {
        id: 'ast_far',
        pos: { x: 1200, y: 0, z: 0 },
        radius: 80,
        hp: 300,
        maxHp: 300,
        destroyed: false,
      };

      const dynamicDebrisChunks = [];
      const res = applyShipExplosionBlast(explodingShip, {
        asteroids: [closeAsteroid, farAsteroid],
        dynamicDebrisChunks,
        rng: () => 0.5,
        maxDynamicChunks: 10,
      });

      // Close asteroid: effectiveDist = 200 - 60 = 140 < 800
      // falloff = 1 - 140 / 800 = 0.825
      // damage = 1100 * 0.825 = 907.5 > 150 hp -> shattered
      expect(closeAsteroid.destroyed).toBe(true);
      expect(closeAsteroid.hp).toBe(0);
      expect(res.damagedAsteroids).toHaveLength(1);
      expect(res.damagedAsteroids[0].asteroidId).toBe('ast_close');
      expect(res.damagedAsteroids[0].destroyed).toBe(true);
      expect(res.damagedAsteroids[0].damage).toBeCloseTo(907.5, 1);

      // Far asteroid unaffected
      expect(farAsteroid.destroyed).toBe(false);
      expect(farAsteroid.hp).toBe(300);

      // Dynamic debris chunks were spawned and pushed outward (+X)
      expect(dynamicDebrisChunks.length).toBeGreaterThan(0);
      for (const chunk of dynamicDebrisChunks) {
        expect(chunk.vel.x).toBeGreaterThan(0);
      }
    });

    it('scatters debris chunks with radial impulse and pushes munitions derelict', () => {
      const explodingShip = {
        id: 'alpha',
        hullClass: 'nebulon_b', // radius = 600, impulse = 200000
        pos: { x: 0, y: 0, z: 0 },
      };

      const fieldChunk = {
        id: 'chunk_1',
        pos: { x: 200, y: 0, z: 0 },
        vel: { x: 0, y: 0, z: 0 },
        mass: 300,
        omega: 0,
      };

      const outsideChunk = {
        id: 'chunk_outside',
        pos: { x: 800, y: 0, z: 0 },
        vel: { x: 0, y: 0, z: 0 },
        mass: 300,
        omega: 0,
      };

      const derelict = {
        id: 'derelict_alpha',
        pos: { x: 300, y: 0, z: 0 },
        vel: { x: 0, y: 0, z: 0 },
        progressByShip: { alpha: 45, omega: 12 },
      };

      const res = applyShipExplosionBlast(explodingShip, {
        debrisFields: [{ debrisChunks: [fieldChunk, outsideChunk] }],
        munitionsDerelict: derelict,
        rng: () => 0.5,
      });

      // fieldChunk within radius gets pushed outward (+X)
      expect(res.pushedDebrisCount).toBe(1);
      expect(fieldChunk.vel.x).toBeGreaterThan(0);
      expect(outsideChunk.vel.x).toBe(0);

      // Munitions derelict pushed and progress reset
      expect(res.pushedDerelict).toBe(true);
      expect(derelict.vel.x).toBeGreaterThan(0);
      expect(derelict.progressByShip).toEqual({});
    });

    it('handles 3D Euclidean distances and vertical elevation offsets', () => {
      const p1 = { x: 100, y: 200, z: 300 };
      const p2 = { x: 100, y: 200, z: 600 };
      expect(dist3D(p1, p2)).toBeCloseTo(300, 4);

      const explodingShip = {
        id: 'alpha',
        hullClass: 'yamato', // radius = 800, maxDamage = 1100, impulse = 320000
        pos: { x: 0, y: 0, z: 0 },
      };

      // Target ship is purely above the explosion on Z axis at z = 400
      const targetShip = {
        id: 'omega',
        hullHp: 1000,
        shields: new ShieldSystem('nebulon_b'),
        body: {
          pos: { x: 0, y: 0, z: 400 },
          vel: { x: 0, y: 0, z: 0 },
          length: 60, // shipRadius = 24 -> effectiveDist = 376
          mass: 1800,
          armor: 40,
          hullHp: 1000,
        },
      };

      const res = applyShipExplosionBlast(explodingShip, {
        otherShip: targetShip,
      });

      expect(res.damagedShip).not.toBeNull();
      // Impulse should push along +Z
      expect(targetShip.body.vel.z).toBeGreaterThan(0);
      expect(targetShip.body.vel.x).toBe(0);
      expect(targetShip.body.vel.y).toBe(0);
    });
  });

  describe('Thermal Safety: Railgun Full-Charge Hold & Torpedo Reload', () => {
    it('does not accumulate railgunHeat or unsafeTime while holding a full charge (chargeProgress === 1.0) at 1.2 power / 1.0 coolant', () => {
      const weapons = new WeaponSystem('nebulon_b');
      weapons.startRailgunCharge();
      weapons.chargeProgress = 1.0;
      weapons.railgunCooldown = 0;

      for (let i = 0; i < 50; i++) {
        weapons.update(0.1, {
          weapons_railgun: 1.2,
          coolantMap: { weapons_railgun: 1.0 },
        });
      }

      expect(weapons.charging).toBe(true);
      expect(weapons.chargeProgress).toBe(1.0);
      expect(weapons.railgunHeat).toBe(0);
      expect(weapons.railgunThermal.heat).toBe(0);
      expect(weapons.railgunThermal.unsafeTime).toBe(0);
    });

    it('does not accumulate torpedoHeat or unsafeTime during torpedoCooldown reload at 1.2 power / 1.0 coolant, while low coolant (0.70) at 1.0 power still heats', () => {
      const boostedWeapons = new WeaponSystem('nebulon_b');
      boostedWeapons.torpedoCooldown = 5.0;

      for (let i = 0; i < 30; i++) {
        boostedWeapons.update(0.1, {
          weapons_torpedo: 1.2,
          coolantMap: { weapons_torpedo: 1.0 },
        });
      }

      expect(boostedWeapons.torpedoCooldown).toBeGreaterThan(0);
      expect(boostedWeapons.torpedoHeat).toBe(0);
      expect(boostedWeapons.torpedoThermal.heat).toBe(0);
      expect(boostedWeapons.torpedoThermal.unsafeTime).toBe(0);

      const lowCoolantWeapons = new WeaponSystem('nebulon_b');
      lowCoolantWeapons.torpedoCooldown = 5.0;

      for (let i = 0; i < 30; i++) {
        lowCoolantWeapons.update(0.1, {
          weapons_torpedo: 1.0,
          coolantMap: { weapons_torpedo: 0.70 },
        });
      }

      expect(lowCoolantWeapons.torpedoCooldown).toBeGreaterThan(0);
      expect(lowCoolantWeapons.torpedoHeat).toBeGreaterThan(0);
      expect(lowCoolantWeapons.torpedoThermal.heat).toBeGreaterThan(0);
      expect(lowCoolantWeapons.torpedoThermal.unsafeTime).toBeGreaterThan(0);
    });
  });
});
