import { describe, it, expect, beforeEach } from 'vitest';
import {
  HULL_CLASSES,
  SHIP_EXPLOSION_SPECS,
  BATTLESTAR_ARMAMENT,
} from '../../src/physics/constants.js';
import { RigidBody } from '../../src/physics/rigid-body.js';
import {
  isCapsuleHull,
  getShipAxisSegment,
  shipPointHit,
  shipHitNormal,
  shipContactWith,
  shipShipContact,
} from '../../src/physics/hull-shape.js';
import { ShieldSystem, BATTLESTAR_QUADRANT_SUBSYSTEMS } from '../../src/combat/shields.js';
import {
  ConduitGrid10x10,
  BASE_RESOURCE_POOL,
  BATTLESTAR_EXTERNAL_SYSTEMS,
  BATTLESTAR_SUBSYSTEM_NODES,
} from '../../src/systems/grid-10x10.js';
import { evaluateGridRouting, findBestRerouteMove } from '../../src/systems/grid-routing.js';
import { DroneManager } from '../../src/systems/drones.js';
import {
  WeaponSystem,
  applyRailgunImpact,
  applyTorpedoImpact,
} from '../../src/combat/weapons.js';
import {
  BATTLESTAR_LASER_SYSTEM_KEYS,
  BATTLESTAR_FLAK_SYSTEM_KEYS,
} from '../../public/js/galactica-spec.js';
import { GameRoom } from '../../src/server/game-room.js';

const DT = 1 / 60;
const DEG = Math.PI / 180;

describe('Battlestar Galactica Server Core (Slice 2)', () => {
  describe('1. Hull Constants & Capsule Hit Volume', () => {
    it('defines battlestar hull constants and explosion spec', () => {
      const bs = HULL_CLASSES.battlestar;
      expect(bs.mass).toBe(11000);
      expect(bs.mainThrust).toBe(330000);
      expect(bs.rcsThrust).toBe(56000);
      expect(bs.momentOfInertia).toBe(360000000);
      expect(bs.pitchInertia).toBe(340000000);
      expect(bs.rollMomentOfInertia).toBe(100000000);
      expect(bs.maxManualYawRate).toBe(0.075);
      expect(bs.maxManualPitchRate).toBe(0.065);
      expect(bs.maxManualRollRate).toBe(0.11);
      expect(bs.maxAutoOrientYawRate).toBe(0.075);
      expect(bs.maxAutoOrientPitchRate).toBe(0.065);
      expect(bs.stackGimbalTorque).toBe(false);
      expect(bs.maxGimbalRad).toBeCloseTo((10 * Math.PI) / 180, 9);
      expect(bs.maxHullHp).toBe(4200);
      expect(bs.armor).toBe(180);
      expect(bs.hasShields).toBe(false);
      expect(bs.hasRailgun).toBe(false);
      expect(bs.mainGun).toBeNull();
      expect(bs.hasLasers).toBe(true);
      expect(bs.dualFlak).toBe(true);
      expect(bs.conduitDamageThreshold).toBe(270);
      expect(bs.hardwareDamageScale).toBe(0.45);
      expect(bs.hitShape).toBe('capsule');
      expect(bs.shieldCapsule).toEqual({ radius: 112, tipHalfLength: 305 });
      expect(bs.maxReactorPower).toBeCloseTo(8.8, 6);
      expect(bs.maxTorpedoes).toBe(12);
      expect(bs.torpedoCooldownSec).toBe(30.0);
      expect(bs.torpedoDamageMultiplier).toBe(2.0);
      expect(bs.torpedoSpeedMultiplier).toBe(0.75);
      expect(SHIP_EXPLOSION_SPECS.battlestar).toEqual({
        radius: 1000,
        maxDamage: 1400,
        impulse: 420000,
      });
    });

    it('computes capsule hit queries cleanly for RigidBody("battlestar") with hasShields: false', () => {
      const body = new RigidBody('battlestar', { x: 0, y: 0, angle: 0 });
      expect(isCapsuleHull(body)).toBe(true);

      const seg = getShipAxisSegment(body);
      expect(seg.radius).toBe(112);
      expect(seg.a.x).toBeCloseTo(-193, 4); // -(305 - 112)
      expect(seg.b.x).toBeCloseTo(193, 4);

      // Hits inside bow tip & broadside pod; misses outside capsule
      expect(shipPointHit(body, { x: 300, y: 0, z: 0 }, 4)).toBe(true);
      expect(shipPointHit(body, { x: 0, y: 110, z: 0 }, 4)).toBe(true);
      expect(shipPointHit(body, { x: 0, y: 130, z: 0 }, 4)).toBe(false);
      expect(shipPointHit(body, { x: 325, y: 0, z: 0 }, 4)).toBe(false);

      const nBow = shipHitNormal(body, { x: 300, y: 0, z: 0 });
      expect(nBow.x).toBeCloseTo(40, 4);
      expect(nBow.y).toBeCloseTo(0, 4);

      const astCol = shipContactWith(body, { x: 0, y: 140, z: 0 }, 40);
      expect(astCol.hit).toBe(true);
      expect(shipContactWith(body, { x: 180, y: 140, z: 0 }, 40).hit).toBe(false);

      const other = new RigidBody('frigate', { x: 250, y: 130, angle: 0 });
      const shipCol = shipShipContact(body, other);
      expect(shipCol.hit).toBe(true);
    });
  });

  describe('2. ShieldSystem("battlestar") — No Shields', () => {
    it('initializes with 0 HP, systemOnline=false, no-op recharge, and 100% hull leak', () => {
      const shields = new ShieldSystem('battlestar');
      expect(shields.hasShields).toBe(false);
      expect(shields.systemOnline).toBe(false);
      expect(shields.maxHp).toEqual({ fore: 0, aft: 0, port: 0, starboard: 0 });
      expect(shields.hp).toEqual({ fore: 0, aft: 0, port: 0, starboard: 0 });
      expect(shields.emitterHealth).toEqual({ fore: 0, aft: 0, port: 0, starboard: 0 });

      shields.setSystemOnline(true);
      expect(shields.systemOnline).toBe(false);

      for (const q of ['fore', 'aft', 'port', 'starboard']) {
        expect(shields.isQuadrantOnline(q)).toBe(false);
        expect(shields.isQuadrantDischarging(q)).toBe(false);
        expect(shields.isQuadrantPowered(q)).toBe(false);
        expect(shields.isQuadrantCooled(q)).toBe(false);
        expect(shields.getEffectiveHp(q)).toBe(0);
        expect(shields.getQuadrantCapHp(q)).toBe(0);
        expect(shields.getQuadrantHardness(q)).toBe(1.0);
      }

      const snapAfterRecharge = shields.recharge(5.0, {
        shields_fore: 1.2,
        coolantMap: { shields_fore: 0 },
      }, { enableThermalFailure: true, rng: () => 0 });
      expect(shields._lastThermalFailures).toEqual([]);
      expect(snapAfterRecharge.hp).toEqual({ fore: 0, aft: 0, port: 0, starboard: 0 });
      expect(snapAfterRecharge.hasShields).toBe(false);
      expect(snapAfterRecharge.systemOnline).toBe(false);

      const hit = shields.absorbDamage(400, 0, 0, 0);
      expect(hit.absorbed).toBe(0);
      expect(hit.overflow).toBe(400);
      expect(hit.shieldDepleted).toBe(false);
      expect(hit.active).toBe(false);
      expect(hit.powered).toBe(false);

      shields.reset();
      expect(shields.systemOnline).toBe(false);
      expect(shields.hp).toEqual({ fore: 0, aft: 0, port: 0, starboard: 0 });
    });
  });

  describe('3. Hardened Conduit & 0.45x Hardware Penetration Scaling', () => {
    it('uses 270 HP/tile threshold and 0.45x hardware penetration on railgun hits', () => {
      const bodyLow = new RigidBody('battlestar');
      const shieldsLow = new ShieldSystem('battlestar');
      const gridLow = new ConduitGrid10x10('battlestar');
      const weaponsLow = new WeaponSystem('battlestar');

      const resLow = applyRailgunImpact(
        { damage: 260, pos: { x: 200, y: 0, z: 0 }, targetedSubsystem: 'bowPort' },
        bodyLow,
        shieldsLow,
        gridLow,
        () => 0.5,
        weaponsLow
      );
      expect(resLow.absorbed).toBe(0);
      expect(resLow.overflow).toBe(260);
      expect(resLow.brokenTiles.length).toBe(0);
      expect(bodyLow.hullHp).toBe(4200 - 260);
      // 60 * 0.45 = 27 damage -> 73 HP remaining
      expect(bodyLow.thrusters.bowPort.health).toBeCloseTo(73, 5);

      const bodyHigh = new RigidBody('battlestar');
      const shieldsHigh = new ShieldSystem('battlestar');
      const gridHigh = new ConduitGrid10x10('battlestar');
      const weaponsHigh = new WeaponSystem('battlestar');

      const resHigh = applyRailgunImpact(
        { damage: 540, pos: { x: 0, y: -112, z: 0 }, targetedSubsystem: 'weapons_laser_port_fwd' },
        bodyHigh,
        shieldsHigh,
        gridHigh,
        () => 0.5,
        weaponsHigh
      );
      expect(resHigh.brokenTiles.length).toBe(2); // floor(540 / 270) = 2
      const portFwdTurrets = weaponsHigh.turrets.filter(t => t.systemKey === 'weapons_laser_port_fwd');
      // 55 * 0.45 = 24.75 damage -> 75.25 HP on first turret in group
      expect(portFwdTurrets[0].hardware.health).toBeCloseTo(75.25, 5);
    });

    it('never picks shields_* or weapons_railgun as random impact subsystems on battlestar', () => {
      for (const quad of Object.keys(BATTLESTAR_QUADRANT_SUBSYSTEMS)) {
        for (const sub of BATTLESTAR_QUADRANT_SUBSYSTEMS[quad]) {
          expect(sub.startsWith('shields_')).toBe(false);
          expect(sub).not.toBe('weapons_railgun');
        }
      }

      const body = new RigidBody('battlestar');
      const shields = new ShieldSystem('battlestar');
      const grid = new ConduitGrid10x10('battlestar');
      const weapons = new WeaponSystem('battlestar');

      const res = applyRailgunImpact(
        { damage: 300, pos: { x: 200, y: 0, z: 0 }, targetedSubsystem: 'weapons_railgun' },
        body,
        shields,
        grid,
        () => 0,
        weapons
      );
      expect(res.damagedSubsystem).not.toBe('weapons_railgun');
      expect(res.damagedSubsystem?.startsWith('shields_')).toBe(false);
      expect(weapons.railgunHardware.health).toBe(0);
    });

    it('uses 270 HP/tile threshold and 0.45x RCS scaling on torpedo hits', () => {
      const body = new RigidBody('battlestar');
      const shields = new ShieldSystem('battlestar');
      const grid = new ConduitGrid10x10('battlestar');

      const res260 = applyTorpedoImpact(
        { damage: 260, torpedoType: 'heavy_torpedoes', pos: { x: 0, y: 110, z: 0 } },
        body,
        shields,
        grid,
        () => 0.2
      );
      expect(res260.brokenTiles.length).toBe(0);

      const res540 = applyTorpedoImpact(
        { damage: 540, torpedoType: 'heavy_torpedoes', pos: { x: 0, y: 110, z: 0 } },
        body,
        shields,
        grid,
        () => 0.2
      );
      expect(res540.brokenTiles.length).toBe(2);
      // Max torpedo RCS damage = 60 * 0.45 = 27
      expect(res540.damagedRcsJets[0].damage).toBeCloseTo(27, 5);
    });
  });

  describe('4. WeaponSystem("battlestar") — No Railgun, 36 Turrets, 2x Torpedoes, Dual Flak', () => {
    it('disables railgun cleanly across charge, traverse, and release', () => {
      const w = new WeaponSystem('battlestar');
      expect(w.hasRailgun).toBe(false);
      expect(w.mainGun).toBeNull();
      expect(w.railgunMaxRange).toBe(0);
      expect(w.getRailgunMaxRange()).toBe(0);
      expect(w.railgunHardware.health).toBe(0);

      w.startRailgunCharge();
      expect(w.charging).toBe(false);
      w.update(1.5, { weapons_railgun: 1.0 });
      expect(w.chargeProgress).toBe(0);

      const trav = w.updateRailgunTraverse(0.5, 0.25, 1.0, { weapons_railgun: 1.0 }, 0.1, 0.4);
      expect(trav.railgunLocalAngle).toBe(0);
      expect(trav.railgunSlewRate).toBe(0);
      expect(trav.railgunJammed).toBe(false);

      const slug = w.releaseRailgun({ id: 'a', pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 } }, 0);
      expect(slug).toBeNull();

      // Object-form construction with BATTLESTAR_ARMAMENT also resolves battlestar cleanly
      const wObj = new WeaponSystem(BATTLESTAR_ARMAMENT);
      expect(wObj.hullClass).toBe('battlestar');
      expect(wObj.hasRailgun).toBe(false);
      expect(wObj.turrets).toHaveLength(36);
      expect(wObj.torpedoCooldownSec).toBe(30.0);
      expect(wObj.torpedoSpeedMultiplier).toBe(0.75);
      expect(wObj.torpedoMuzzleSpeed).toBeCloseTo(112.5, 5);
    });

    it('fires 4 forward heavy cannons (21.6 dmg, 0.5s cd) ahead and blocks broadside batteries ahead/astern', () => {
      const w = new WeaponSystem('battlestar');
      expect(w.turrets).toHaveLength(36);
      expect(w.laserMaxRange).toBe(1800);

      const body = { id: 'alpha', pos: { x: 0, y: 0, z: 0 }, angle: 0, pitch: 0, rollAngle: 0 };
      const fullPower = Object.fromEntries(BATTLESTAR_LASER_SYSTEM_KEYS.map(k => [k, 1.0]));

      // Slew straight ahead (0 rad, pitch -0.05 so both dorsal and ventral fore cannons converge)
      const fwdPitch = -0.05;
      for (let i = 0; i < 60; i++) {
        w.updateTurrets(DT, body, 0, fwdPitch, 1200, fullPower);
      }
      const fwdInArc = w.turrets.filter(t => t.inArc);
      expect(fwdInArc).toHaveLength(4);
      expect(fwdInArc.every(t => t.systemKey === 'weapons_laser_fore')).toBe(true);

      const volley = w.fireLaserVolley(body, 0, fullPower, fwdPitch);
      expect(volley.projectiles).toHaveLength(4);
      for (const p of volley.projectiles) {
        expect(p.damage).toBeCloseTo(21.6, 4);
      }

      // 0.25s later forward cannons are still on 0.5s cooldown; at 0.51s they fire again
      w.update(0.25, fullPower);
      expect(w.fireLaserVolley(body, 0, fullPower, fwdPitch).projectiles).toHaveLength(0);
      w.update(0.26, fullPower);
      expect(w.fireLaserVolley(body, 0, fullPower, fwdPitch).projectiles).toHaveLength(4);

      // Slew straight astern (PI rad) — neither forward cannons nor broadsides bear astern
      for (let i = 0; i < 180; i++) {
        w.updateTurrets(DT, body, Math.PI, 0, 1200, fullPower);
      }
      expect(w.turrets.filter(t => t.inArc)).toHaveLength(0);
    });

    it('fires staggered 8-turret dorsal/ventral port/starboard broadside barrages (~240 DPS per hemisphere) and respects per-group power', () => {
      const body = { id: 'alpha', pos: { x: 0, y: 0, z: 0 }, angle: 0, pitch: 0, rollAngle: 0 };
      const fullPower = Object.fromEntries(BATTLESTAR_LASER_SYSTEM_KEYS.map(k => [k, 1.0]));
      const aimAngle = -Math.PI / 2;

      for (const [aimPitch, expectedNormalZ] of [[20 * DEG, 1], [-20 * DEG, -1]]) {
        const w = new WeaponSystem('battlestar');

        // Slew onto port broadside (-PI/2 in body frame, dorsal +20 deg or ventral -20 deg)
        for (let i = 0; i < 240; i++) {
          w.updateTurrets(DT, body, aimAngle, aimPitch, 1200, fullPower);
        }
        const portInArc = w.turrets.filter(t => t.inArc);
        expect(portInArc).toHaveLength(8);
        expect(portInArc.every(t => t.systemKey === 'weapons_laser_port_fwd' || t.systemKey === 'weapons_laser_port_aft')).toBe(true);
        expect(portInArc.every(t => t.mount.normal[2] === expectedNormalZ)).toBe(true);

        // Fire continuously over 1.0s at 60Hz -> staggered ripple of 2 bolts per wave, ~240 DPS
        let totalBolts = 0;
        let totalDmg = 0;
        let maxBoltsInOneTick = 0;
        for (let tick = 0; tick < 60; tick++) {
          w.update(DT, fullPower);
          w.updateTurrets(DT, body, aimAngle, aimPitch, 1200, fullPower);
          const res = w.fireLaserVolley(body, aimAngle, fullPower, aimPitch);
          totalBolts += res.projectiles.length;
          maxBoltsInOneTick = Math.max(maxBoltsInOneTick, res.projectiles.length);
          for (const p of res.projectiles) totalDmg += p.damage;
        }
        expect(maxBoltsInOneTick).toBe(2);
        expect(totalBolts).toBeGreaterThanOrEqual(38);
        expect(totalDmg).toBeGreaterThanOrEqual(200);
        expect(totalDmg).toBeLessThanOrEqual(260);

        // Cutting power to weapons_laser_port_fwd stops only the fwd turrets
        const aftOnlyPower = { ...fullPower, weapons_laser_port_fwd: 0 };
        w.update(1.0, aftOnlyPower);
        w.updateTurrets(DT, body, aimAngle, aimPitch, 1200, aftOnlyPower);
        const aftVolley = w.fireLaserVolley(body, aimAngle, aftOnlyPower, aimPitch);
        expect(aftVolley.turretIds.length).toBeGreaterThan(0);
        expect(aftVolley.turretIds.every(id => id.startsWith('laser_pa_'))).toBe(true);
      }
    });

    it('launches 2x damage torpedoes within +/-45 deg bow cone with 30.0s cooldown and 12 max mag (capped even when boosted)', () => {
      const ship = { id: 'alpha', pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, angle: 0, pitch: 0, rollAngle: 0 };

      const wHeavy = new WeaponSystem('battlestar', 'heavy_torpedoes');
      expect(wHeavy.maxMagazine).toBe(12);
      expect(wHeavy.torpedoCooldownSec).toBe(30.0);
      expect(wHeavy.torpedoConeHalfAngle).toBeCloseTo(45 * DEG, 5);

      // Rejects broadside/aft launch (> 45 deg)
      expect(wHeavy.launchTorpedo(ship, Math.PI / 2, 'omega', 1.0, 0)).toBeNull();
      expect(wHeavy.magazine).toBe(12);

      // Launches forward with 2x heavy damage and 0.75x torpedo speed
      const heavy = wHeavy.launchTorpedo(ship, 20 * DEG, 'omega', 1.4, 0);
      expect(heavy).not.toBeNull();
      expect(heavy.damage).toBeCloseTo(800 * 1.4, 5);
      expect(heavy.speed).toBeCloseTo(150 * 0.75 * (0.7 + 0.3 * 1.4), 5);
      expect(wHeavy.magazine).toBe(11);
      expect(wHeavy.torpedoCooldown).toBeCloseTo(30.0, 5);

      // Even at 1.4 power + 1.4 coolant, cooldown cannot finish before 30.0s
      const boostedPower = { weapons_torpedo: 1.4, coolantMap: { weapons_torpedo: 1.4 } };
      wHeavy.update(29.9, boostedPower);
      expect(wHeavy.torpedoCooldown).toBeCloseTo(0.1, 4);
      expect(wHeavy.launchTorpedo(ship, 0, 'omega', 1.4, 0)).toBeNull();

      wHeavy.update(0.11, boostedPower);
      expect(wHeavy.torpedoCooldown).toBe(0);
      const nomTorp = wHeavy.launchTorpedo(ship, 0, 'omega', 1.0, 0);
      expect(nomTorp).not.toBeNull();
      expect(nomTorp.speed).toBeCloseTo(112.5, 5);
      expect(Math.hypot(nomTorp.vel.x, nomTorp.vel.y, nomTorp.vel.z)).toBeCloseTo(112.5, 5);

      // Stepping projectile keeps 112.5 m/s flight speed
      wHeavy.updateProjectiles([nomTorp], 0.5, [{ id: 'omega', pos: { x: 1000, y: 0, z: 0 }, hullHp: 1000 }]);
      expect(Math.hypot(nomTorp.vel.x, nomTorp.vel.y, nomTorp.vel.z)).toBeCloseTo(112.5, 5);

      // EMP 2x = 300, Swarm 2x = 140 (mag 16), also at 112.5 m/s nominal
      const wEmp = new WeaponSystem('battlestar', 'emp_torpedoes');
      const empTorp = wEmp.launchTorpedo(ship, 0, 'omega', 1.0, 0);
      expect(empTorp.damage).toBeCloseTo(300, 5);
      expect(empTorp.speed).toBeCloseTo(112.5, 5);

      const wSwarm = new WeaponSystem('battlestar', 'swarm_missiles');
      expect(wSwarm.maxMagazine).toBe(16);
      const swarmTorp = wSwarm.launchTorpedo(ship, 0, 'omega', 1.0, 0);
      expect(swarmTorp.damage).toBeCloseTo(140, 5);
      expect(swarmTorp.speed).toBeCloseTo(112.5, 5);
    });

    it('gates dual flak sides independently and updates 4 PDC mounts per side', () => {
      const w = new WeaponSystem('battlestar');
      expect(w.dualFlak).toBe(true);
      expect(w.pdcs).toHaveLength(4);

      const body = { id: 'alpha', pos: { x: 0, y: 0, z: 0 }, angle: 0, pitch: 0, rollAngle: 0 };
      const portOnlyMap = {
        weapons_flak_port: 1.0,
        weapons_flak_starboard: 0,
        coolantMap: { weapons_flak_port: 1.0, weapons_flak_starboard: 0 },
      };

      const portTorp = { id: 't_p', shooterId: 'omega', type: 'torpedo', pos: { x: 0, y: -150, z: 60 }, destroyed: false };
      const stbdTorp = { id: 't_s', shooterId: 'omega', type: 'torpedo', pos: { x: 0, y: 150, z: 60 }, destroyed: false };

      const stbdAttempt = w.fireFlak(body, [stbdTorp], null, { powerMap: portOnlyMap, targetPos: stbdTorp.pos });
      expect(stbdAttempt.fired).toBe(false);
      expect(stbdAttempt.outOfArc).toBe(true);
      expect(stbdAttempt.pdcIds).toEqual([]);
      expect(stbdAttempt.pdcMuzzles).toEqual([]);

      const portAttempt = w.fireFlak(body, [portTorp, stbdTorp], null, { powerMap: portOnlyMap, rng: () => 0 });
      expect(portAttempt.fired).toBe(true);
      expect(portAttempt.sides).toEqual(['port']);
      expect(portAttempt.pdcIds).toEqual(['flak_port_dorsal']);
      expect(portAttempt.pdcMuzzles).toHaveLength(1);
      expect(portTorp.destroyed).toBe(true);
      expect(stbdTorp.destroyed).toBe(false);

      // updatePdcs slews port PDCs and leaves unpowered starboard PDCs not onTarget
      for (let i = 0; i < 60; i++) {
        w.updatePdcs(DT, body, { x: 100, y: -100, z: 200 }, portOnlyMap);
      }
      const stbdPdcs = w.pdcs.filter(p => p.mount.systemKey === 'weapons_flak_starboard');
      expect(stbdPdcs.every(p => p.onTarget === false)).toBe(true);
    });

    it('intercepts overhead (z=+150) and under-keel (z=-150) torpedoes via dorsal/ventral PDCs and returns pdcIds/pdcMuzzles', () => {
      const w = new WeaponSystem('battlestar');
      const body = { id: 'alpha', pos: { x: 0, y: 0, z: 0 }, angle: 0, pitch: 0, rollAngle: 0 };
      const fullFlakMap = {
        weapons_flak_port: 1.0,
        weapons_flak_starboard: 1.0,
        coolantMap: { weapons_flak_port: 1.0, weapons_flak_starboard: 1.0 },
      };

      const overheadTorp = { id: 't_over', shooterId: 'omega', type: 'torpedo', pos: { x: 0, y: 0, z: 150 }, destroyed: false };
      expect(w.isTargetInFlakSideArc(body, overheadTorp.pos, 'port')).toBe(true);
      expect(w.isTargetInFlakSideArc(body, overheadTorp.pos, 'starboard')).toBe(true);

      const overRes = w.fireFlak(body, [overheadTorp], null, {
        powerMap: fullFlakMap,
        targetPos: overheadTorp.pos,
        rng: () => 0,
      });
      expect(overRes.fired).toBe(true);
      expect(overheadTorp.destroyed).toBe(true);
      expect(overRes.pdcIds.length).toBeGreaterThan(0);
      expect(overRes.pdcIds.some(id => id.endsWith('_dorsal'))).toBe(true);
      expect(overRes.pdcMuzzles).toHaveLength(overRes.pdcIds.length);

      // Reset cooldowns and test under-keel torpedo intercept on the remaining side / both sides
      w.flakSides.port.cooldown = 0;
      w.flakSides.starboard.cooldown = 0;
      const underTorp = { id: 't_under', shooterId: 'omega', type: 'torpedo', pos: { x: 0, y: 0, z: -150 }, destroyed: false };
      const underRes = w.fireFlak(body, [underTorp], null, {
        powerMap: fullFlakMap,
        targetPos: underTorp.pos,
        rng: () => 0,
      });
      expect(underRes.fired).toBe(true);
      expect(underTorp.destroyed).toBe(true);
      expect(underRes.pdcIds.length).toBeGreaterThan(0);
      expect(underRes.pdcIds.some(id => id.endsWith('_ventral'))).toBe(true);
      expect(underRes.pdcMuzzles).toHaveLength(underRes.pdcIds.length);

      // Horizontal z = 0 beam targets on both sides are covered by pod-roof dorsal PDCs
      for (const beamPos of [
        { x: 0, y: -200, z: 0 },
        { x: 0, y: -400, z: 0 },
        { x: 0, y: 200, z: 0 },
        { x: 0, y: 400, z: 0 },
      ]) {
        w.flakSides.port.cooldown = 0;
        w.flakSides.starboard.cooldown = 0;
        const expectedSide = beamPos.y < 0 ? 'port' : 'starboard';
        expect(w.isTargetInFlakSideArc(body, beamPos, expectedSide)).toBe(true);
        const beamRes = w.fireFlak(body, [], null, {
          powerMap: fullFlakMap,
          targetPos: beamPos,
        });
        expect(beamRes.fired).toBe(true);
        expect(beamRes.outOfArc).toBeFalsy();
        expect(beamRes.pdcIds).toEqual([expectedSide === 'port' ? 'flak_port_dorsal' : 'flak_stbd_dorsal']);
      }

      // Opposite-side z = 0 target (blocked by central hull from port) & mid-pod dead-band are rejected as outOfArc
      w.flakSides.port.cooldown = 0;
      w.flakSides.starboard.cooldown = 0;
      const oppositeSideRes = w.fireFlak(body, [], null, {
        side: 'port',
        powerMap: fullFlakMap,
        targetPos: { x: 0, y: 200, z: 0 },
      });
      expect(oppositeSideRes.fired).toBe(false);
      expect(oppositeSideRes.outOfArc).toBe(true);
      expect(oppositeSideRes.pdcIds).toEqual([]);
      expect(oppositeSideRes.pdcMuzzles).toEqual([]);

      const deadBandRes = w.fireFlak(body, [], null, {
        powerMap: fullFlakMap,
        targetPos: { x: 0, y: 0, z: 0 },
      });
      expect(deadBandRes.fired).toBe(false);
      expect(deadBandRes.outOfArc).toBe(true);
      expect(deadBandRes.pdcIds).toEqual([]);
      expect(deadBandRes.pdcMuzzles).toEqual([]);
    });
  });

  describe('5. Dual 21x11 Galactica Conduit Grid, TOPOLOGY_CACHE Isolation & Drones', () => {
    it('initializes dual 21x11 grid with 11 Galactica systems, 8.8 pool, and full Turn 0 connectivity', () => {
      const grid = new ConduitGrid10x10('battlestar');
      expect(grid.rows).toBe(11);
      expect(grid.cols).toBe(21);
      expect(grid.isDualGrid).toBe(true);
      expect(grid.defaultReactorCap).toBeCloseTo(BASE_RESOURCE_POOL, 6);
      expect(grid.externalSystems).toEqual(BATTLESTAR_EXTERNAL_SYSTEMS);
      expect(grid.subsystemNodes).toEqual(BATTLESTAR_SUBSYSTEM_NODES);
      expect(grid.subsystemNodes).toHaveLength(11);
      expect(grid.subsystemNodes.some(k => k.startsWith('shields_'))).toBe(false);
      expect(grid.subsystemNodes).not.toContain('weapons_railgun');

      const pm = grid.solvePowerFlow(8.8, 0);
      expect(pm.reactorOnline).toBe(true);
      expect(pm.reactorCooled).toBe(true);
      expect(pm.powerConnectedCount).toBe(11);
      expect(pm.coolantConnectedCount).toBe(11);
      for (const sysKey of BATTLESTAR_SUBSYSTEM_NODES) {
        expect(pm[sysKey]).toBeGreaterThan(0);
        expect(pm.coolantMap[sysKey]).toBeGreaterThan(0);
      }

      const ser = grid.serialize();
      expect(ser.hullClass).toBe('battlestar');
      expect(ser.externalSystems).toEqual(BATTLESTAR_EXTERNAL_SYSTEMS);
    });

    it('isolates TOPOLOGY_CACHE between frigate (14x10) and battlestar (dual 21x11) grids', () => {
      const frigateGrid = new ConduitGrid10x10('frigate');
      const battlestarGrid = new ConduitGrid10x10('battlestar');

      const frEval = evaluateGridRouting(frigateGrid);
      const bsEval = evaluateGridRouting(battlestarGrid);

      expect(Object.keys(frEval.powerSides)).toContain('shields_fore');
      expect(Object.keys(frEval.powerSides)).toContain('weapons_railgun');
      expect(Object.keys(bsEval.powerSides)).toContain('weapons_laser_fore');
      expect(Object.keys(bsEval.powerSides)).toContain('weapons_flak_port');
      expect(Object.keys(bsEval.powerSides)).not.toContain('shields_fore');
      expect(Object.keys(bsEval.powerSides)).not.toContain('weapons_railgun');
      expect(bsEval.reactorCooled).toBe(true);

      // Scrambling a conduit allows findBestRerouteMove to find an improvement cleanly
      battlestarGrid.rotateTile(0, 6);
      const move = findBestRerouteMove(battlestarGrid);
      expect(move).not.toBeNull();
      expect(move.toScore).toBeGreaterThan(move.fromScore);
    });

    it('supports Galactica battery groups & dual flak in DroneManager and rejects shields/railgun', () => {
      const grid = new ConduitGrid10x10('battlestar');
      const dm = new DroneManager('standard_drones');

      expect(dm.assignToSubsystem(1, 'shields_fore', grid)).toBe(false);
      expect(dm.assignToSubsystem(1, 'weapons_railgun', grid)).toBe(false);
      expect(dm.assignToSubsystem(1, 'weapons_laser_port_fwd', grid)).toBe(true);
      expect(dm.assignToSubsystem(2, 'weapons_flak_starboard', grid)).toBe(true);
      expect(dm.drones[0].targetPos).toEqual({ row: 0, col: 1.5, x: 0, y: 1.5 });
      expect(dm.drones[1].targetPos).toEqual({ row: 2.5, col: 20, x: 2.5, y: 20 });

      // Direct array repair support for battery groups
      const group = [{ hardware: { health: 60 } }, { hardware: { health: 90 } }];
      dm.drones[0].state = 'repairing';
      dm.drones[0].currentPos = { ...dm.drones[0].targetPos };
      dm.update(2.0, true, grid, { weapons_laser_port_fwd: group });
      expect(group[0].hardware.health).toBeCloseTo(63.0, 4);
      expect(group[1].hardware.health).toBe(90);
    });
  });

  describe('6. GameRoom Integration', () => {
    let room;

    beforeEach(() => {
      room = new GameRoom({ id: 'bs_room', seed: 4242, aiEnabled: false });
      room.configureDrydock('alpha', { hullClass: 'battlestar' });
      room.configureDrydock('omega', { hullClass: 'frigate' });
      room.startMatch(4242);
      room.sector.gravityWells = [];
      room.sector.asteroids = [];
      room.addPlayer('w', 'Gunner', { team: 'alpha', station: 'weapons' });
      room.addPlayer('h', 'Pilot', { team: 'alpha', station: 'helm' });
      room.addPlayer('e', 'Eng', { team: 'alpha', station: 'engineer' });
      room.addPlayer('w2', 'OmegaGunner', { team: 'omega', station: 'weapons' });
    });

    it('serializes battlestar snapshot & replay with hasShields=false, hasRailgun=false, 36 turrets, and dual 21x11 Galactica grid', () => {
      room.step(DT);
      const snap = room.getSnapshot();
      const bs = snap.ships.alpha;
      expect(bs.hullClass).toBe('battlestar');
      expect(bs.hasShields).toBe(false);
      expect(bs.hasRailgun).toBe(false);
      expect(bs.shields.hasShields).toBe(false);
      expect(bs.shields.maxHp).toEqual({ fore: 0, aft: 0, port: 0, starboard: 0 });
      expect(bs.weapons.hasRailgun).toBe(false);
      expect(bs.weapons.hasLasers).toBe(true);
      expect(bs.weapons.railgunMaxRange).toBe(0);
      expect(bs.weapons.turrets).toHaveLength(36);
      expect(bs.weapons.flakSides.port).toBeDefined();
      expect(bs.weapons.flakSides.starboard).toBeDefined();
      expect(bs.grid.rows).toBe(11);
      expect(bs.grid.cols).toBe(21);
      expect(bs.grid.isDualGrid).toBe(true);
      expect(bs.grid.externalSystems.map(s => s.key)).toEqual(BATTLESTAR_SUBSYSTEM_NODES);

      const replay = room.serializeReplayShip(room.ships.alpha);
      expect(replay.hasShields).toBe(false);
      expect(replay.hasRailgun).toBe(false);
      expect(replay.weapons.turrets).toHaveLength(36);
    });

    it('absorbs 0 shield damage, breaks conduits at 270 HP threshold, and scales RCS laser chip damage by 0.45x', () => {
      const alpha = room.ships.alpha;
      const countBroken = () => alpha.grid.tiles.flat().filter(t => t.status === 'broken').length;

      expect(room.applyHullConduitDamage(alpha, 260)).toHaveLength(0);
      expect(countBroken()).toBe(0);

      // Adding 10 more crosses 270 threshold -> 1 tile broken
      expect(room.applyHullConduitDamage(alpha, 10)).toHaveLength(1);
      expect(countBroken()).toBe(1);

      // Adding 540 breaks 2 tiles
      expect(room.applyHullConduitDamage(alpha, 540)).toHaveLength(2);
      expect(countBroken()).toBe(3);

      // Direct laser hit leaks 100% to hull (0 shield absorption) and scales RCS chip damage by 0.45x
      alpha.body.pos = { x: 0, y: 0, z: 0 };
      alpha.body.angle = 0;
      const preHp = alpha.hullHp;
      room.rng = () => 0; // force RCS chip roll (< 0.40) and deterministic jet pick
      room.projectiles.push({
        id: 'test_laser',
        type: 'laser',
        shooterId: 'omega',
        pos: { x: 250, y: 0, z: 0 },
        vel: { x: -1200, y: 0, z: 0 },
        damage: 20,
        shieldMultiplier: 2.0,
        lifetime: 1.0,
        radius: 4,
      });
      room.step(DT);
      expect(alpha.hullHp).toBeCloseTo(preHp - 20, 4);
      // 20 * 1.1 = 22 -> * 0.45 = 9.9 damage to one forward jet (90.1 HP remaining)
      const damagedJets = Object.values(alpha.body.thrusters).filter(t => t.health < 100);
      expect(damagedJets).toHaveLength(1);
      expect(damagedJets[0].health).toBeCloseTo(100 - 22 * 0.45, 4);
    });

    it('gates railgun inputs and fires broadside lasers & 2x torpedoes in GameRoom', () => {
      const alpha = room.ships.alpha;
      const omega = room.ships.omega;
      alpha.body.pos = { x: 0, y: 0, z: 0 };
      alpha.body.angle = 0;
      alpha.body.pitch = 0;
      alpha.body.rollAngle = 0;

      // Ignores railgun commands cleanly
      room.handleClientMessage('w', {
        type: 'weapons_input',
        startRailgunCharge: true,
        requestBowAlign: true,
        railgunOrder: { targetType: 'enemy', targetId: 'omega' },
      });
      room.step(DT);
      expect(alpha.weapons.charging).toBe(false);
      expect(alpha.weaponsInput.railgunOrderActive).toBe(false);
      expect(alpha.mainGunAlignRequest || 0).toBe(0);

      // Place enemy abeam on starboard (+Y) within 1800m and fire broadside lasers
      omega.body.pos = { x: 0, y: 900, z: 0 };
      omega.body.vel = { x: 0, y: 0, z: 0 };
      room.handleClientMessage('w', {
        type: 'weapons_input',
        aimAngle: Math.PI / 2,
        aimPitch: 0.08,
        fireLaser: true,
      });
      const stbdFired = [];
      for (let i = 0; i < 180; i++) {
        room.step(DT);
        for (const ev of room.events) {
          if (ev.type === 'laser_fired' && ev.shipId === 'alpha' && ev.turrets?.some(t => t.id.startsWith('laser_s'))) {
            stbdFired.push(ev);
          }
        }
      }
      expect(stbdFired.length).toBeGreaterThan(0);

      // Place enemy ahead within +/-45 deg bow cone and launch heavy torpedo (2x = 800 dmg)
      room.handleClientMessage('w', { type: 'weapons_input', fireLaser: false });
      omega.body.pos = { x: 1200, y: 0, z: 0 };
      room.handleClientMessage('w', {
        type: 'weapons_input',
        aimAngle: 0,
        aimPitch: 0,
        launchTorpedo: true,
      });
      const launchedTorp = room.projectiles.find(p => p.type === 'torpedo' && p.shooterId === 'alpha');
      expect(launchedTorp).toBeDefined();
      expect(launchedTorp.damage).toBeCloseTo(800, 5);
    });

    it('repairs Galactica laser battery groups cleanly via Repair Drones in GameRoom.step()', () => {
      const alpha = room.ships.alpha;
      const portFwd = alpha.weapons.turrets.filter(t => t.systemKey === 'weapons_laser_port_fwd');
      portFwd[0].hardware.health = 50;
      portFwd[1].hardware.health = 80;

      room.handleClientMessage('e', {
        type: 'assign_drone_subsystem',
        droneId: 1,
        subsystemKey: 'weapons_laser_port_fwd',
      });
      const drone = alpha.drones.findDrone(1);
      drone.state = 'repairing';
      drone.currentPos = { ...drone.targetPos };

      for (let i = 0; i < 120; i++) room.step(DT); // 2.0s * 1.5 HP/s = +3.0 HP
      expect(portFwd[0].hardware.health).toBeCloseTo(53.0, 2);
      expect(portFwd[1].hardware.health).toBe(80);
    });

    it('completes Galactica hyperspace jump reboot at 2.0s Stage 1 / 3.5s full recovery while ion_surge keeps 4.0s / 7.0s', () => {
      const alpha = room.ships.alpha;
      const events = [];
      const origEmit = room.emitEvent.bind(room);
      room.emitEvent = (ev) => {
        events.push(ev);
        return origEmit(ev);
      };

      // Step once so powerMap resolves to nominal 0.70 per system on the Turn-0 dual 21x11 grid
      room.step(DT);
      alpha.body.pos = { x: 0, y: 0, z: 0 };

      // Trigger jump exit
      alpha.hyperspace.state = 'jumping';
      alpha.hyperspace.jumpTimer = 2.19;
      room.step(DT);
      expect(events.some(e => e.type === 'hyperspace_exit' && e.shipId === 'alpha')).toBe(true);
      expect(alpha.hyperspace.state).toBe('rebooting');
      expect(alpha.hyperspace.rebootCause).toBe('hyperspace');

      // Step 119 ticks (1.983s): Stage 0 offline
      for (let i = 0; i < 119; i++) room.step(DT);
      expect(room.getShipControlAvailability(alpha).r.enginesOnline).toBe(false);
      expect(room.getShipControlAvailability(alpha).r.externalViewsOnline).toBe(false);

      // 120th tick (2.0s): Stage 1 online
      room.step(DT);
      expect(events.some(e => e.type === 'hyperspace_reboot_stage1' && e.shipId === 'alpha')).toBe(true);
      expect(room.getShipControlAvailability(alpha).r.enginesOnline).toBe(true);
      expect(room.getShipControlAvailability(alpha).r.externalViewsOnline).toBe(true);
      expect(room.getShipControlAvailability(alpha).r.weaponsOnline).toBe(false);
      expect(room.getShipControlAvailability(alpha).r.sensorsOnline).toBe(false);

      // 89 more ticks (3.483s): still rebooting weapons/sensors
      for (let i = 0; i < 89; i++) room.step(DT);
      expect(room.getShipControlAvailability(alpha).r.weaponsOnline).toBe(false);

      // 210th tick (3.5s): full reboot complete
      room.step(DT);
      expect(events.some(e => e.type === 'hyperspace_reboot_complete' && e.shipId === 'alpha')).toBe(true);
      expect(alpha.hyperspace.state).toBe('ready');
      expect(room.getShipControlAvailability(alpha).r.weaponsOnline).toBe(true);
      expect(room.getShipControlAvailability(alpha).r.sensorsOnline).toBe(true);

      // Now trigger Ion Nebula surge on Galactica -> must keep full 4.0s / 7.0s reboot
      events.length = 0;
      alpha.body.pos = { x: 0, y: 0, z: 0 };
      room.ships.omega.body.pos = { x: 2500, y: 0, z: 0 };
      room.sector.ionNebulae = [{
        id: 'ion_bs_test',
        pos: { x: 0, y: 0, z: 0 },
        radius: 600,
        surgeTimer: 19.999,
        surgeInterval: 20,
        surgeWarningSec: 3,
        surgeCount: 0,
        seed: 7,
      }];

      room.step(DT);
      expect(events.some(e => e.type === 'ion_surge' && e.affectedShipIds?.includes('alpha'))).toBe(true);
      expect(alpha.hyperspace.state).toBe('rebooting');
      expect(alpha.hyperspace.rebootCause).toBe('ion_surge');

      // At 2.5s (150 ticks), still Stage 0 offline (NOT 2.0s)
      for (let i = 0; i < 150; i++) room.step(DT);
      expect(alpha.hyperspace.state).toBe('rebooting');
      expect(room.getShipControlAvailability(alpha).r.enginesOnline).toBe(false);
      expect(room.getShipControlAvailability(alpha).r.externalViewsOnline).toBe(false);

      // At 4.0s (90 more ticks = 240 total): Stage 1 online
      for (let i = 0; i < 90; i++) room.step(DT);
      expect(room.getShipControlAvailability(alpha).r.enginesOnline).toBe(true);
      expect(room.getShipControlAvailability(alpha).r.externalViewsOnline).toBe(true);
      expect(room.getShipControlAvailability(alpha).r.weaponsOnline).toBe(false);

      // At 7.0s (180 more ticks = 420 total): full ion_reboot_complete
      for (let i = 0; i < 180; i++) room.step(DT);
      expect(alpha.hyperspace.state).toBe('ready');
      expect(room.getShipControlAvailability(alpha).r.weaponsOnline).toBe(true);
      expect(events.some(e => e.type === 'ion_reboot_complete' && e.shipId === 'alpha')).toBe(true);
    });
  });
});
