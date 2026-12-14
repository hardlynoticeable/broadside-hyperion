import { describe, it, expect } from 'vitest';
import {
  DEG,
  ROCINANTE_DIMS,
  ROCINANTE_HAS_LASERS,
  ROCINANTE_TORPEDO_COOLDOWN_SEC,
  ROCINANTE_TORPEDO_TUBES,
  ROCINANTE_FIXED_RAILGUN,
  ROCINANTE_PDC_MOUNTS,
  computePdcMountAim,
} from '../../public/js/rocinante-spec.js';
import {
  HULL_CLASSES,
  ROCINANTE_ARMAMENT,
  getHullArmament,
} from '../../src/physics/constants.js';
import { RigidBody } from '../../src/physics/rigid-body.js';
import { ShieldSystem } from '../../src/combat/shields.js';
import { WeaponSystem, applyRailgunImpact } from '../../src/combat/weapons.js';
import { ConduitGrid, cleanFloat } from '../../src/systems/conduit-grid.js';
import { createMatchGridLayout } from '../../src/systems/grid-generator.js';
import { evaluateGridRouting, findBestRerouteMove } from '../../src/systems/grid-routing.js';
import { DroneManager } from '../../src/systems/drones.js';
import { GameRoom } from '../../src/server/game-room.js';
import { bodyToWorld, angleBetween } from '../../public/js/turret-math.js';

const DT = 1 / 60;

describe('Corvette Spec & Armament', () => {
  it('defines pure corvette spec, PDC mounts, and getHullArmament without mutating HULL_CLASSES.rocinante', () => {
    expect(ROCINANTE_DIMS).toEqual({ L: 46, W: 23, H: 13.8 });
    expect(ROCINANTE_HAS_LASERS).toBe(false);
    expect(ROCINANTE_PDC_MOUNTS).toHaveLength(6);
    expect(HULL_CLASSES.rocinante.mainGun).toBeUndefined();
    expect(ROCINANTE_ARMAMENT.hasLasers).toBe(false);
    expect(ROCINANTE_ARMAMENT.mainGun).toBe(ROCINANTE_FIXED_RAILGUN);
    expect(ROCINANTE_ARMAMENT.torpedoTubes).toBe(ROCINANTE_TORPEDO_TUBES.tubes);
    expect(ROCINANTE_ARMAMENT.torpedoConeHalfAngle).toBeCloseTo(45 * DEG, 12);
    expect(getHullArmament('rocinante')).toBe(ROCINANTE_ARMAMENT);
    expect(getHullArmament('nebulon_b').hasLasers).toBe(true);
    expect(getHullArmament('nebulon_b').turrets).toHaveLength(4);
    expect(getHullArmament('nebulon_b').mainGun?.id).toBe('nebulon_railgun');
    expect(getHullArmament('nebulon_b').mainGun?.isWaveMotionGun).toBe(false);
    expect(getHullArmament('yamato').mainGun?.id).toBe('main_gun');
    expect(getHullArmament('yamato').torpedoTubes).toHaveLength(2);
    expect(getHullArmament('yamato').torpedoConeHalfAngle).toBeCloseTo(45 * DEG, 12);

    // PDC hemisphere clamp keeps normal · dir >= 0 (elevMin = 2 deg) and obeys directional elevZones
    const dorsal = ROCINANTE_PDC_MOUNTS.find(m => m.id === 'pdc_dorsal_aft');
    const above = computePdcMountAim(dorsal, { x: 1, y: 0, z: 1 });
    expect(above.inArc).toBe(true);
    expect(above.inHemisphere).toBe(true);
    expect(above.elev).toBeCloseTo(45 * DEG, 6);

    const throughHull = computePdcMountAim(dorsal, { x: 0, y: 0, z: -1 });
    expect(throughHull.inArc).toBe(false);
    expect(throughHull.inHemisphere).toBe(false);
    expect(throughHull.elev).toBeCloseTo(2 * DEG, 6);
    expect(throughHull.clampedDir.z).toBeCloseTo(Math.sin(2 * DEG), 6);

    const ventral = ROCINANTE_PDC_MOUNTS.find(m => m.id === 'pdc_ventral_aft');
    const ventralFwdLow = computePdcMountAim(ventral, { x: 1, y: 0, z: -0.1 });
    expect(ventralFwdLow.inArc).toBe(false);
    expect(ventralFwdLow.elev).toBeCloseTo(57 * DEG, 6);
  });

  it('disables lasers completely on Corvette WeaponSystem', () => {
    const w = new WeaponSystem('rocinante');
    const wFromObj = new WeaponSystem(HULL_CLASSES.rocinante);
    const body = new RigidBody('rocinante', {});
    body.id = 'alpha';

    expect(w.hasLasers).toBe(false);
    expect(wFromObj.hasLasers).toBe(false);
    expect(w.laserMaxRange).toBe(0);
    expect(w.hasReadyLaserTurret({ weapons_laser: 1 })).toBe(false);
    expect(w.fireLaser(body, 0, 1.0, 0)).toBeNull();
    expect(w.fireLaserVolley(body, 0, 1.0, 0)).toEqual({ projectiles: [], turretIds: [] });

    w.heat = 50;
    w.overheated = true;
    w.update(DT, { weapons_laser: 1, weapons_railgun: 1 });
    expect(w.heat).toBe(0);
    expect(w.overheated).toBe(false);
  });

  it('configures Corvette fixed forward railgun stats without Wave Motion Gun flag', () => {
    const w = new WeaponSystem('rocinante');
    const body = new RigidBody('rocinante', { x: 10, y: 20, z: -5, angle: 0.4, pitch: 0.1 });
    body.id = 'alpha';

    expect(w.chargeTime).toBe(0.90);
    expect(w.railgunCooldownSec).toBe(1.875);
    expect(w.railgunBaseDamage).toBe(312.5);
    expect(w.railgunMaxRange).toBe(4500);
    expect(w.mainGun).toBe(ROCINANTE_FIXED_RAILGUN);

    // Fixed mount snaps to hull pose with 0 slew rate
    const trav = w.updateRailgunTraverse(DT, body.angle, body.angle + 1.0, { weapons_railgun: 1 }, body.pitch, 0.5);
    expect(trav.railgunSlewRate).toBe(0);
    expect(trav.railgunAngle).toBeCloseTo(body.angle, 9);
    expect(trav.railgunPitch).toBeCloseTo(body.pitch, 9);

    // Charges in 0.90s at nominal power/coolant
    w.startRailgunCharge();
    for (let i = 0; i < 53; i++) {
      w.update(DT, { weapons_railgun: 1, coolantMap: { weapons_railgun: 1 } });
    }
    expect(w.chargeProgress).toBeLessThan(1);
    for (let i = 0; i < 2; i++) {
      w.update(DT, { weapons_railgun: 1, coolantMap: { weapons_railgun: 1 } });
    }
    expect(w.chargeProgress).toBe(1);

    // Fixed forward cone (10 deg) clamp, standard radius 6, shotHeat 14, NO slug.mainGun
    expect(ROCINANTE_FIXED_RAILGUN.coneHalfAngle).toBeCloseTo(10 * DEG, 12);
    const withinCone = w.getMainGunAlignment(body, body.angle + 9 * DEG, body.pitch);
    expect(withinCone.coneRad).toBeCloseTo(10 * DEG, 12);
    expect(withinCone.inCone).toBe(true);
    const outsideCone = w.getMainGunAlignment(body, body.angle + 11 * DEG, body.pitch);
    expect(outsideCone.inCone).toBe(false);

    // Firing 9 deg yaw off dead ahead (with pitch 0.1 rad) stays unclamped along the requested aim vector
    const inConeYaw = body.angle + 9 * DEG;
    const inConeSlug = w.releaseRailgun(body, inConeYaw, 1.0, body.pitch);
    expect(inConeSlug).not.toBeNull();
    const expectedAimDir = {
      x: Math.cos(body.pitch) * Math.cos(inConeYaw),
      y: Math.cos(body.pitch) * Math.sin(inConeYaw),
      z: Math.sin(body.pitch),
    };
    const nose = bodyToWorld({ x: 1, y: 0, z: 0 }, body);
    expect(angleBetween(inConeSlug.vel, expectedAimDir)).toBeCloseTo(0, 6);
    expect(angleBetween(inConeSlug.vel, nose)).toBeLessThan(10 * DEG);

    // Reset charge and cooldown for off-cone clamp check
    w.chargeProgress = 1;
    w.railgunCooldown = 0;

    const offNoseAngle = body.angle + 15 * DEG;
    const slug = w.releaseRailgun(body, offNoseAngle, 1.0, body.pitch);
    expect(slug).not.toBeNull();
    expect(slug.mainGun).toBeUndefined();
    expect(slug.radius).toBe(6);
    expect(slug.damage).toBe(312.5);
    expect(w.railgunHeat).toBeCloseTo(28, 6);
    expect(w.railgunCooldown).toBe(1.875);

    expect(angleBetween(slug.vel, nose)).toBeCloseTo(10 * DEG, 5);
    const muzzle = bodyToWorld({
      x: ROCINANTE_FIXED_RAILGUN.muzzleX,
      y: ROCINANTE_FIXED_RAILGUN.muzzleY,
      z: ROCINANTE_FIXED_RAILGUN.muzzleZ,
    }, body);
    expect(slug.pos.x).toBeCloseTo(10 + muzzle.x, 8);
    expect(slug.pos.y).toBeCloseTo(20 + muzzle.y, 8);
    expect(slug.pos.z).toBeCloseTo(-5 + muzzle.z, 8);
  });

  it('disables weapons_laser on Corvette ConduitGrid, grid-routing, and DroneManager', () => {
    const grid = new ConduitGrid('rocinante');
    expect(grid.disabledSystems.has('weapons_laser')).toBe(true);
    expect(grid.setSystemBoost('weapons_laser', true)).toBe(false);
    expect(grid.toggleSystemBoost('weapons_laser')).toBe(false);
    expect(grid.disabledSystems.has('hyperspace')).toBe(true);
    expect(grid.serialize().disabledSystems).toEqual([
      'weapons_laser',
      'hyperspace',
      'shields_fore',
      'shields_aft',
      'shields_port',
      'shields_starboard',
    ]);

    const pmDefault = grid.solvePowerFlow();
    expect(pmDefault.weapons_laser).toBe(0);
    expect(pmDefault.coolantMap.weapons_laser).toBe(0);
    expect(pmDefault.hyperspace).toBe(0);
    expect(pmDefault.shields_fore).toBe(0);
    expect(pmDefault.shields_aft).toBe(0);
    expect(pmDefault.shields_port).toBe(0);
    expect(pmDefault.shields_starboard).toBe(0);
    expect(pmDefault.powerConnectedCount).toBe(5);

    // Connect all systems on 2+ sides (turning every rotatable tile into a cross_bridge for this layout check)
    for (let r = 0; r < grid.rows; r++) {
      for (let c = 0; c < grid.cols; c++) {
        const t = grid.getTile(r, c);
        if (['straight', 'elbow', 't_split'].includes(t.type)) {
          grid.setTile(r, c, { type: 'cross_bridge', orientation: 0 });
        }
      }
    }
    const pmAll2Plus = grid.solvePowerFlow();
    expect(pmAll2Plus.weapons_laser).toBe(0);
    expect(pmAll2Plus.coolantMap.weapons_laser).toBe(0);
    expect(pmAll2Plus.hyperspace).toBe(0);
    expect(pmAll2Plus.coolantMap.hyperspace).toBe(0);
    expect(pmAll2Plus.shields_fore).toBe(0);
    expect(pmAll2Plus.shields_aft).toBe(0);
    expect(pmAll2Plus.shields_port).toBe(0);
    expect(pmAll2Plus.shields_starboard).toBe(0);
    expect(pmAll2Plus.powerConnectedCount).toBe(5);
    expect(pmAll2Plus.coolantConnectedCount).toBe(5);
    // 5 active systems share the 8.8 pool and cap at 1.0 nominal when unboosted
    for (const key of grid.subsystemNodes) {
      if (grid.disabledSystems.has(key)) continue;
      expect(pmAll2Plus[key]).toBe(1.0);
    }

    // Routing evaluator skips weapons_laser
    const routing = evaluateGridRouting(grid);
    expect(routing.powerSides.weapons_laser).toBe(0);
    expect(routing.coolantSides.weapons_laser).toBe(0);

    // Rotating a tile adjacent to weapons_laser only does not trigger a reroute for weapons_laser
    const freshGrid = new ConduitGrid('rocinante');
    const settledMove = findBestRerouteMove(freshGrid);
    if (settledMove) {
      for (const m of settledMove.moves) {
        freshGrid.tiles[m.row][m.col].orientation = m.orientation;
      }
    }
    const rEval = evaluateGridRouting(freshGrid);
    expect(rEval.powerSides.weapons_laser).toBe(0);
    expect(rEval.coolantSides.weapons_laser).toBe(0);

    // DroneManager rejects weapons_laser on Corvette grid
    const drones = new DroneManager('standard_drones');
    expect(drones.assignToSubsystem(1, 'weapons_laser', freshGrid)).toBe(false);
    expect(drones.findDrone(1).state).toBe('idle');
  });

  it('GameRoom rejects laserOrder/fireLaser on Corvette, allows requestBowAlign, and never tags corvette railgun as WMG', () => {
    const room = new GameRoom({ id: 'corv_test', seed: 77, aiEnabled: false });
    room.configureDrydock('alpha', { hullClass: 'rocinante' });
    room.configureDrydock('omega', { hullClass: 'nebulon_b' });
    room.startMatch(77);
    room.sector.gravityWells = [];
    room.sector.asteroids = [];
    room.addPlayer('w', 'Gunner', { team: 'alpha', station: 'weapons' });

    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    alpha.body.pos = { x: 0, y: 0, z: 0 };
    alpha.body.angle = 0;
    alpha.body.pitch = 0;
    omega.body.pos = { x: 800, y: 0, z: 0 };

    // Rejects fireLaser and laserOrder
    room.handleClientMessage('w', { type: 'weapons_input', aimAngle: 0, aimPitch: 0, fireLaser: true });
    expect(alpha.weaponsInput.firingLaser).toBe(false);
    expect(room.projectiles.filter(p => p.type === 'laser')).toHaveLength(0);

    room.handleClientMessage('w', {
      type: 'weapons_input',
      laserOrder: { targetType: 'enemy', targetId: 'omega' },
    });
    expect(alpha.weaponsInput.laserTarget).toBeNull();
    expect(alpha.weaponsInput.firingLaser).toBe(false);

    // Allows requestBowAlign
    room.handleClientMessage('w', { type: 'weapons_input', requestBowAlign: true });
    expect(alpha.mainGunAlignRequest).toBe(5.0);

    // Serializes hasLasers: false and mainGun.waveMotion: false
    const snapShip = room.serializeShip(alpha);
    expect(snapShip.weapons.hasLasers).toBe(false);
    expect(snapShip.weapons.mainGun).toEqual(expect.objectContaining({
      fixed: true,
      waveMotion: false,
    }));
    expect(snapShip.mainGunAlignRequest).toBe(5.0);

    // Release railgun emits railgun_fired WITHOUT mainGun: true
    alpha.weapons.chargeProgress = 1.0;
    const events = [];
    const origEmit = room.emitEvent.bind(room);
    room.emitEvent = (ev) => {
      events.push(ev);
      return origEmit(ev);
    };
    room.handleClientMessage('w', { type: 'weapons_input', aimAngle: 0, aimPitch: 0, releaseRailgun: true });
    const rgEv = events.find(e => e.type === 'railgun_fired' && e.shipId === 'alpha');
    expect(rgEv).toBeDefined();
    expect(rgEv.mainGun).toBeUndefined();

    // Order-triggered auto-fire also omits mainGun: true
    alpha.weapons.railgunCooldown = 0;
    alpha.weapons.chargeProgress = 1.0;
    room.handleClientMessage('w', {
      type: 'weapons_input',
      railgunOrder: { targetType: 'enemy', targetId: 'omega' },
    });
    for (let i = 0; i < 10; i++) room.step(DT);
    const rgEvents = events.filter(e => e.type === 'railgun_fired' && e.shipId === 'alpha');
    expect(rgEvents.length).toBeGreaterThanOrEqual(2);
    for (const ev of rgEvents) {
      expect(ev.mainGun).toBeUndefined();
    }
  });

  it('has zero cooldown between torpedo launches on Corvette while preserving Frigate/Dreadnought cooldowns', () => {
    expect(ROCINANTE_TORPEDO_COOLDOWN_SEC).toBe(0);
    const corvW = new WeaponSystem('rocinante', 'heavy_torpedoes');
    const frigW = new WeaponSystem('nebulon_b', 'heavy_torpedoes');
    const dreadW = new WeaponSystem('yamato', 'heavy_torpedoes');
    expect(corvW.torpedoCooldownSec).toBe(0);
    expect(frigW.torpedoCooldownSec).toBeGreaterThan(0);
    expect(dreadW.torpedoCooldownSec).toBeGreaterThan(0);

    const corvBody = new RigidBody('rocinante', { x: 0, y: 0, z: 0 });
    corvBody.id = 'alpha';
    for (let i = 0; i < 6; i++) {
      const torp = corvW.launchTorpedo(corvBody, 0, 'omega', 1.0, 0);
      expect(torp).not.toBeNull();
      expect(corvW.torpedoCooldown).toBe(0);
    }
    expect(corvW.magazine).toBe(0);

    // GameRoom back-to-back torpedo launches in the same tick succeed for Corvette
    const room = new GameRoom({ id: 'corv_torp_test', seed: 88, aiEnabled: false });
    room.configureDrydock('alpha', { hullClass: 'rocinante' });
    room.configureDrydock('omega', { hullClass: 'nebulon_b' });
    room.startMatch(88);
    room.sector.gravityWells = [];
    room.sector.asteroids = [];
    room.addPlayer('w', 'Gunner', { team: 'alpha', station: 'weapons' });
    room.ships.alpha.body.pos = { x: 0, y: 0, z: 0 };
    room.ships.alpha.body.angle = 0;
    room.ships.omega.body.pos = { x: 1000, y: 0, z: 0 };

    room.handleClientMessage('w', { type: 'weapons_input', launchTorpedo: true, targetType: 'enemy', targetId: 'omega' });
    room.handleClientMessage('w', { type: 'weapons_input', launchTorpedo: true, targetType: 'enemy', targetId: 'omega' });
    room.handleClientMessage('w', { type: 'weapons_input', launchTorpedo: true, targetType: 'enemy', targetId: 'omega' });
    expect(room.projectiles.filter(p => p.type === 'torpedo' && p.shooterId === 'alpha')).toHaveLength(3);
    expect(room.ships.alpha.weapons.torpedoCooldown).toBe(0);
    expect(room.ships.alpha.weapons.magazine).toBe(3);
  });

  it('rejects toggle_hyperspace on Corvette and never damages/selects hyperspace in ShieldSystem or applyRailgunImpact', () => {
    const room = new GameRoom({ id: 'corv_no_hs', seed: 123, aiEnabled: false });
    room.configureDrydock('alpha', { hullClass: 'rocinante' });
    room.configureDrydock('omega', { hullClass: 'nebulon_b' });
    room.startMatch(123);
    room.sector.gravityWells = [];
    room.sector.asteroids = [];
    room.addPlayer('h', 'Pilot', { team: 'alpha', station: 'helm' });

    const alpha = room.ships.alpha;
    expect(alpha.hyperspace.hasHyperspace).toBe(false);
    expect(alpha.hyperspace.health).toBe(0);
    expect(alpha.hyperspace.state).toBe('ready');

    room.handleClientMessage('h', { type: 'helm_input', toggleHyperspace: true });
    room.step(DT);
    expect(alpha.hyperspace.state).toBe('ready');
    expect(alpha.hyperspace.charge).toBe(0);

    // ShieldSystem('rocinante').absorbDamage never picks 'hyperspace' even on starboard overflow
    const shields = new ShieldSystem('rocinante');
    shields.hp.starboard = 0;
    const origRandom = Math.random;
    Math.random = () => 0.9999;
    try {
      for (let i = 0; i < 10; i++) {
        const res = shields.absorbDamage(120, 0, 100, 0);
        expect(res.damagedSubsystem).not.toBe('hyperspace');
      }
    } finally {
      Math.random = origRandom;
    }

    // applyRailgunImpact never damages or selects 'hyperspace' on Corvette
    const body = new RigidBody('rocinante', { x: 0, y: 0, z: 0 });
    const grid = new ConduitGrid('rocinante');
    const weapons = new WeaponSystem('rocinante');
    const hsState = alpha.hyperspace;
    const impact = applyRailgunImpact(
      { damage: 300, pos: { x: 0, y: 20, z: 0 }, targetedSubsystem: 'hyperspace' },
      body,
      shields,
      grid,
      () => 0.9999,
      weapons,
      hsState
    );
    expect(impact.damagedSubsystem).not.toBe('hyperspace');
    expect(hsState.health).toBe(0);
  });

  it('Corvette in GameRoom undergoes full 4.0s / 7.0s ion_surge reboot when struck by Ion Nebula and emits ion_reboot_complete', () => {
    const room = new GameRoom({ id: 'corv_ion_test', seed: 55, aiEnabled: false });
    room.configureDrydock('alpha', { hullClass: 'rocinante' });
    room.configureDrydock('omega', { hullClass: 'nebulon_b' });
    room.startMatch(55);
    room.sector.gravityWells = [];
    room.sector.asteroids = [];
    room.sector.ionNebulae = [{
      id: 'ion_test',
      pos: { x: 0, y: 0, z: 0 },
      radius: 500,
      surgeTimer: 19.999,
      surgeInterval: 20,
      surgeWarningSec: 3,
      surgeCount: 0,
      seed: 1,
    }];

    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    alpha.body.pos = { x: 0, y: 0, z: 0 };
    omega.body.pos = { x: 2500, y: 0, z: 0 };

    const events = [];
    const origEmit = room.emitEvent.bind(room);
    room.emitEvent = (ev) => {
      events.push(ev);
      return origEmit(ev);
    };

    room.step(DT);
    expect(events.some(e => e.type === 'ion_surge' && e.affectedShipIds?.includes('alpha'))).toBe(true);
    expect(alpha.hyperspace.state).toBe('rebooting');
    expect(alpha.hyperspace.rebootCause).toBe('ion_surge');

    // Step 239 ticks (3.983s): Stage 0 blackout/lockout
    for (let i = 0; i < 239; i++) room.step(DT);
    expect(alpha.hyperspace.state).toBe('rebooting');
    expect(room.getShipControlAvailability(alpha).r.enginesOnline).toBe(false);
    expect(room.getShipControlAvailability(alpha).r.externalViewsOnline).toBe(false);

    // 240th tick (4.0s): Stage 1 online
    room.step(DT);
    expect(events.some(e => e.type === 'hyperspace_reboot_stage1' && e.shipId === 'alpha')).toBe(true);
    expect(room.getShipControlAvailability(alpha).r.enginesOnline).toBe(true);
    expect(room.getShipControlAvailability(alpha).r.externalViewsOnline).toBe(true);
    expect(room.getShipControlAvailability(alpha).r.weaponsOnline).toBe(false);

    // 179 more ticks (6.983s): still rebooting weapons
    for (let i = 0; i < 179; i++) room.step(DT);
    expect(alpha.hyperspace.state).toBe('rebooting');
    expect(room.getShipControlAvailability(alpha).r.weaponsOnline).toBe(false);

    // 420th tick (7.0s): full recovery + ion_reboot_complete
    room.step(DT);
    expect(alpha.hyperspace.state).toBe('ready');
    expect(room.getShipControlAvailability(alpha).r.weaponsOnline).toBe(true);
    expect(events.some(e => e.type === 'ion_reboot_complete' && e.shipId === 'alpha')).toBe(true);
    expect(events.some(e => e.type === 'hyperspace_reboot_complete' && e.shipId === 'alpha')).toBe(true);
  });

  it('has shieldless ShieldSystem, 5 active grid systems, and full 5-system match layout connectivity on Corvette', () => {
    const shields = new ShieldSystem('rocinante');
    expect(shields.hasShields).toBe(false);
    expect(shields.maxHp).toEqual({ fore: 0, aft: 0, port: 0, starboard: 0 });
    expect(shields.hp).toEqual({ fore: 0, aft: 0, port: 0, starboard: 0 });

    const grid = new ConduitGrid('rocinante');
    const shieldKeys = ['shields_fore', 'shields_aft', 'shields_port', 'shields_starboard'];
    for (const key of shieldKeys) {
      expect(grid.disabledSystems.has(key)).toBe(true);
      expect(grid.setSystemBoost(key, true)).toBe(false);
    }
    expect(grid.disabledSystems.has('weapons_laser')).toBe(true);
    expect(grid.disabledSystems.has('hyperspace')).toBe(true);
    const activeSystems = grid.subsystemNodes.filter(k => !grid.disabledSystems.has(k));
    expect(activeSystems).toHaveLength(5);

    const matchLayout = createMatchGridLayout('rocinante', 4242);
    const matchGrid = new ConduitGrid('rocinante', {}, { layout: matchLayout });
    const pm = matchGrid.solvePowerFlow();
    expect(pm.powerConnectedCount).toBe(5);
    expect(pm.coolantConnectedCount).toBe(5);
    for (const key of activeSystems) {
      expect(pm[key]).toBeGreaterThan(0);
      expect(pm.coolantMap[key]).toBeGreaterThan(0);
    }
  });
});
