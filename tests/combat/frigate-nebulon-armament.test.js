import { describe, it, expect } from 'vitest';
import {
  DEG,
  NEBULON_DIMS,
  NEBULON_TURRETS,
  NEBULON_FIXED_RAILGUN,
  NEBULON_TORPEDO_TUBES,
  NEBULON_LASER_MAX_RANGE,
  NEBULON_TURRET_LASER_DAMAGE,
  NEBULON_TURRET_LASER_COOLDOWN,
  NEBULON_TURRET_LASER_OVERHEAT_COOLDOWN,
  NEBULON_TURRET_LASER_LIFETIME,
  NEBULON_TURRET_TRUNNION,
  NEBULON_TURRET_BARRELS,
  getTorpedoConeAlignment,
} from '../../public/js/nebulon-spec.js';
import { turretDesired, clampToArc, turretBodyDir, getMountFrame, bodyToWorld, angleBetween } from '../../public/js/turret-math.js';
import { RigidBody } from '../../src/physics/rigid-body.js';
import { WeaponSystem, LASER_MUZZLE_SPEED } from '../../src/combat/weapons.js';
import { GameRoom } from '../../src/server/game-room.js';
import { AIWeapons } from '../../src/server/ai-crew.js';

const DT = 1 / 60;
const FULL_NEBULON_POWER = {
  weapons_laser: 1.0,
  weapons_railgun: 1.0,
  weapons_torpedo: 1.0,
  weapons_flak: 1.0,
  coolantMap: {
    weapons_laser: 1.0,
    weapons_railgun: 1.0,
    weapons_torpedo: 1.0,
    weapons_flak: 1.0,
  },
};

function getMount(id) {
  return NEBULON_TURRETS.find((m) => m.id === id);
}

function makeRoom(seed = 313) {
  const room = new GameRoom({ id: 'frigate_nebulon_test', seed, aiEnabled: false });
  room.configureDrydock('alpha', { hullClass: 'nebulon_b' });
  room.configureDrydock('omega', { hullClass: 'nebulon_b' });
  room.startMatch(seed);
  room.sector.gravityWells = [];
  room.sector.asteroids = [];
  room.sector.ionNebulae = [];
  room.addPlayer('w', 'Gunner', { team: 'alpha', station: 'weapons' });
  return room;
}

describe('Nebulon-B Frigate 4-Turret Laser Battery', () => {
  it('verifies all 4 turret mounts with generalized turretDesired, clampToArc, and turretBodyDir', () => {
    expect(NEBULON_DIMS).toEqual({ L: 300, W: 80, H: 120 });
    expect(NEBULON_TURRETS.map((m) => m.id)).toEqual([
      'laser_fwd_dorsal',
      'laser_fwd_ventral',
      'laser_broadside_port',
      'laser_broadside_stbd',
    ]);

    const fwdDorsal = getMount('laser_fwd_dorsal');
    const fwdVentral = getMount('laser_fwd_ventral');
    const portBroad = getMount('laser_broadside_port');
    const stbdBroad = getMount('laser_broadside_stbd');

    // 1. Forward dorsal covers 180 deg forward hemisphere (+X, dorsal +Z), rejects aft (-X) & deep ventral (-Z)
    const fdAheadUp = turretDesired(fwdDorsal, { x: 1, y: 0, z: 0.4 });
    expect(clampToArc(fwdDorsal, fdAheadUp.yaw, fdAheadUp.elev).inArc).toBe(true);
    const fdBeam = turretDesired(fwdDorsal, { x: 0.1, y: 1, z: 0.2 });
    expect(clampToArc(fwdDorsal, fdBeam.yaw, fdBeam.elev).inArc).toBe(true);
    const fdAft = turretDesired(fwdDorsal, { x: -1, y: 0, z: 0.4 });
    expect(clampToArc(fwdDorsal, fdAft.yaw, fdAft.elev).inArc).toBe(false);
    const fdVentral = turretDesired(fwdDorsal, { x: 1, y: 0, z: -0.5 });
    expect(clampToArc(fwdDorsal, fdVentral.yaw, fdVentral.elev).inArc).toBe(false);

    // 2. Forward ventral covers 180 deg forward hemisphere (+X, ventral -Z), rejects aft (-X) & dorsal (+Z)
    const fvAheadDown = turretDesired(fwdVentral, { x: 1, y: 0, z: -0.4 });
    expect(clampToArc(fwdVentral, fvAheadDown.yaw, fvAheadDown.elev).inArc).toBe(true);
    const fvAft = turretDesired(fwdVentral, { x: -1, y: 0, z: -0.4 });
    expect(clampToArc(fwdVentral, fvAft.yaw, fvAft.elev).inArc).toBe(false);
    const fvDorsal = turretDesired(fwdVentral, { x: 1, y: 0, z: 0.5 });
    expect(clampToArc(fwdVentral, fvDorsal.yaw, fvDorsal.elev).inArc).toBe(false);

    // 3. Broadside port (-Y) & starboard (+Y): ~156 deg lateral arc (aimConeHalfAngle = 78 deg),
    // slight forward overlap (+X), deliberate rear blind spot (-X), and elevMin >= 2 deg hull clearance
    for (const [mount, sideSign] of [[portBroad, -1], [stbdBroad, 1]]) {
      expect(mount.aimConeHalfAngle).toBeCloseTo(78 * DEG, 12);
      expect(mount.elevMin).toBeGreaterThanOrEqual(2 * DEG - 1e-12);

      // Inside lateral arc & elevation bounds -> inArc and exact direction round-trip
      const aimDir = { x: 0.258819, y: sideSign * 0.965926, z: 0.2 };
      const lateral = turretDesired(mount, aimDir);
      const latClamp = clampToArc(mount, lateral.yaw, lateral.elev);
      expect(latClamp.inArc).toBe(true);
      const aimLen = Math.hypot(aimDir.x, aimDir.y, aimDir.z);
      const unitAim = { x: aimDir.x / aimLen, y: aimDir.y / aimLen, z: aimDir.z / aimLen };
      expect(angleBetween(turretBodyDir(latClamp.yaw, latClamp.elev, mount), unitAim)).toBeLessThan(1e-4);

      // Pure broadside normal clamps elevation to elevMax (88 deg)
      const normalAim = turretDesired(mount, { x: 0, y: sideSign, z: 0 });
      const normalClamp = clampToArc(mount, normalAim.yaw, normalAim.elev);
      expect(normalClamp.inArc).toBe(true);
      expect(normalClamp.elev).toBeCloseTo(88 * DEG, 6);

      // Slight forward overlap (50 deg off bow on matching side) -> inArc
      const fwdOverlap = turretDesired(mount, { x: Math.cos(50 * DEG), y: sideSign * Math.sin(50 * DEG), z: 0 });
      expect(clampToArc(mount, fwdOverlap.yaw, fwdOverlap.elev).inArc).toBe(true);

      // Opposite side -> out of arc and clamped elevation >= elevMin (2 deg)
      const opposite = turretDesired(mount, { x: 0.5, y: -sideSign, z: 0 });
      const oppClamp = clampToArc(mount, opposite.yaw, opposite.elev);
      expect(oppClamp.inArc).toBe(false);
      expect(oppClamp.elev).toBeGreaterThanOrEqual(2 * DEG - 1e-9);

      // Rear blind spot (-X) -> inArc === false
      const rearQuarter = turretDesired(mount, { x: -0.9, y: sideSign * 0.35, z: 0 });
      expect(clampToArc(mount, rearQuarter.yaw, rearQuarter.elev).inArc).toBe(false);
    }

    // Verify tangent basis right-handedness and body direction consistency
    const { u, v, n } = getMountFrame(portBroad);
    expect(Math.hypot(u.x, u.y, u.z)).toBeCloseTo(1, 9);
    expect(Math.hypot(v.x, v.y, v.z)).toBeCloseTo(1, 9);
    expect(Math.hypot(n.x, n.y, n.z)).toBeCloseTo(1, 9);
    expect(n.y).toBeCloseTo(-1, 9);
  });

  it('fires 4-turret volleys with 14 dmg/bolt, 0.35s cooldown, 1600m max range, and center-barrel muzzle origins', () => {
    const body = new RigidBody('nebulon_b', { x: 20, y: -10, z: 5, angle: 0.3, pitch: 0.1 });
    body.rollAngle = 0.2;
    body.id = 'alpha';
    const w = new WeaponSystem('nebulon_b');
    expect(w.turrets).toHaveLength(4);
    expect(w.laserMaxRange).toBe(NEBULON_LASER_MAX_RANGE);
    expect(NEBULON_LASER_MAX_RANGE).toBe(1600);
    expect(NEBULON_TURRET_LASER_DAMAGE).toBe(14);
    expect(NEBULON_TURRET_LASER_COOLDOWN).toBe(0.35);
    expect(LASER_MUZZLE_SPEED * NEBULON_TURRET_LASER_LIFETIME).toBeCloseTo(1600, 6);

    const pose = { angle: body.angle, pitch: body.pitch, rollAngle: body.rollAngle };

    // Target slightly below bow waterline (z = -0.04 in body frame at 1500 m, z_target = -60 m) so both
    // fwd dorsal (z = +41.1 m, elevMin -5 deg) and fwd ventral (z = -51.43 m, elevMin 0 deg) bear cleanly
    const aheadDir = bodyToWorld({ x: 1, y: 0, z: -0.04 }, pose);
    const aheadYaw = Math.atan2(aheadDir.y, aheadDir.x);
    const aheadPitch = Math.atan2(aheadDir.z, Math.hypot(aheadDir.x, aheadDir.y));
    for (let i = 0; i < 120; i++) {
      w.update(DT, FULL_NEBULON_POWER);
      w.updateTurrets(DT, body, aheadYaw, aheadPitch, 1500, FULL_NEBULON_POWER);
    }
    const aheadVolley = w.fireLaserVolley(body, aheadYaw, FULL_NEBULON_POWER, aheadPitch);
    expect(aheadVolley.turretIds.sort()).toEqual(['laser_fwd_dorsal', 'laser_fwd_ventral']);
    expect(aheadVolley.projectiles).toHaveLength(2);
    for (const p of aheadVolley.projectiles) {
      expect(p.damage).toBe(14);
      expect(p.speed * p.lifetime).toBeCloseTo(1600, 6);
      const t = w.turrets.find((tr) => tr.id === p.turretId);
      const m = t.mount;
      const tr = NEBULON_TURRET_TRUNNION[m.kind];
      const len = NEBULON_TURRET_BARRELS[m.kind].length;
      const { u, v, n } = getMountFrame(m);
      const bdir = turretBodyDir(t.yaw, t.elev, m);
      const cy = Math.cos(t.yaw), sy = Math.sin(t.yaw);
      const muzzle = bodyToWorld({
        x: m.x + tr[0] * (cy * u.x + sy * v.x) + tr[2] * n.x + bdir.x * len,
        y: m.y + tr[0] * (cy * u.y + sy * v.y) + tr[2] * n.y + bdir.y * len,
        z: m.z + tr[0] * (cy * u.z + sy * v.z) + tr[2] * n.z + bdir.z * len,
      }, pose);
      expect(p.pos.x).toBeCloseTo(body.pos.x + muzzle.x, 6);
      expect(p.pos.y).toBeCloseTo(body.pos.y + muzzle.y, 6);
      expect(p.pos.z).toBeCloseTo(body.pos.z + muzzle.z, 6);
    }
    expect(w.cooldown).toBeCloseTo(0.35, 6);

    // Wait cooldown, then aim starboard-forward (+45 deg, slightly ventral at 1500 m): fwd dorsal, fwd ventral, and broadside_stbd bear
    for (let i = 0; i < 30; i++) w.update(DT, FULL_NEBULON_POWER);
    const stbdDir = bodyToWorld({ x: Math.cos(45 * DEG), y: Math.sin(45 * DEG), z: -0.04 }, pose);
    const stbdYaw = Math.atan2(stbdDir.y, stbdDir.x);
    const stbdPitch = Math.atan2(stbdDir.z, Math.hypot(stbdDir.x, stbdDir.y));
    for (let i = 0; i < 180; i++) {
      w.update(DT, FULL_NEBULON_POWER);
      w.updateTurrets(DT, body, stbdYaw, stbdPitch, 1500, FULL_NEBULON_POWER);
    }
    const stbdVolley = w.fireLaserVolley(body, stbdYaw, FULL_NEBULON_POWER, stbdPitch);
    expect(stbdVolley.turretIds.sort()).toEqual([
      'laser_broadside_stbd',
      'laser_fwd_dorsal',
      'laser_fwd_ventral',
    ]);

    // Overheated volley deals 0.5x damage (7) with 0.9s cooldown
    w.cooldown = 0;
    for (const tr of w.turrets) {
      tr.cooldown = 0;
      tr.overheated = true;
      tr.heat = 95;
    }
    const ohVolley = w.fireLaserVolley(body, stbdYaw, FULL_NEBULON_POWER, stbdPitch);
    expect(ohVolley.projectiles[0].damage).toBeCloseTo(7, 6);
    expect(w.cooldown).toBeCloseTo(NEBULON_TURRET_LASER_OVERHEAT_COOLDOWN, 6);
  });

  it('shares weapons_laser 14x10 power, coolant, hardware health, and drone repair across all 4 turrets', () => {
    const room = makeRoom(314);
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    alpha.body.pos = { x: 0, y: 0, z: 0 };
    alpha.body.angle = 0;
    omega.body.pos = { x: 800, y: 0, z: 0 };

    // All 4 turrets share systemKey 'weapons_laser'
    expect(alpha.weapons.turrets.every((t) => t.systemKey === 'weapons_laser')).toBe(true);

    // 1. Cut power to weapons_laser -> all 4 turrets unpowered & hold fire
    const noLaserPwr = { ...alpha.powerMap, weapons_laser: 0 };
    alpha.weapons.updateTurrets(DT, alpha.body, 0, 0, 800, noLaserPwr);
    expect(alpha.weapons.turrets.every((t) => t.powered === false && t.onTarget === false)).toBe(true);
    expect(alpha.weapons.hasReadyLaserTurret(noLaserPwr)).toBe(false);
    expect(alpha.weapons.fireLaserVolley(alpha.body, 0, noLaserPwr, 0).projectiles).toHaveLength(0);

    // 2. Shared laserHardware health: damaging laserHardware drops all 4 turrets' health & disables at 0 HP
    alpha.weapons.laserHardware.health = 0;
    alpha.weapons.updateTurrets(DT, alpha.body, 0, 0, 800, alpha.powerMap);
    expect(alpha.weapons.turrets.every((t) => t.disabled === true && t.hardware.health === 0)).toBe(true);
    expect(alpha.weapons.fireLaserVolley(alpha.body, 0, alpha.powerMap, 0).projectiles).toHaveLength(0);

    // 3. Drone repair of weapons_laser on 14x10 grid restores all 4 turrets through live 60Hz room.step()
    alpha.weapons.laserHardware.health = 90;
    expect(alpha.drones.assignToSubsystem(1, 'weapons_laser', alpha.grid)).toBe(true);
    expect(alpha.drones.findDrone(1).targetPos).toEqual({ row: 7.5, col: 0, x: 7.5, y: 0 });
    for (let i = 0; i < 1800; i++) {
      room.step(DT);
      if (alpha.weapons.laserHardware.health >= 100) break;
    }
    expect(alpha.weapons.laserHardware.health).toBe(100);
    expect(alpha.weapons.turrets.every((t) => t.disabled === false && t.hardware.health === 100)).toBe(true);
  }, 30000);
});

describe('Nebulon-B Frigate Fixed Chin Railgun', () => {
  it('uses +/-9 deg cone (18 deg total), 1.35s charge, 2.5s cooldown, 360 dmg, and isWaveMotionGun: false', () => {
    expect(NEBULON_FIXED_RAILGUN).toEqual(expect.objectContaining({
      id: 'nebulon_railgun',
      coneHalfAngle: 9 * DEG,
      chargeTime: 1.35,
      cooldown: 2.5,
      baseDamage: 360,
      maxRange: 4500,
      isWaveMotionGun: false,
    }));

    const body = new RigidBody('nebulon_b', { x: 10, y: 20, z: -5, angle: 0.4, pitch: 0.1 });
    body.rollAngle = 0.25;
    body.id = 'alpha';
    const w = new WeaponSystem('nebulon_b');

    // Charges in 1.35s at nominal power/coolant (not before 1.33s)
    w.startRailgunCharge();
    for (let i = 0; i < 80; i++) w.update(DT, FULL_NEBULON_POWER); // 1.333s
    expect(w.chargeProgress).toBeLessThan(1);
    for (let i = 0; i < 2; i++) w.update(DT, FULL_NEBULON_POWER); // 1.367s
    expect(w.chargeProgress).toBe(1);

    // Fixed traverse: 0 slew rate, tracks hull
    const trav = w.updateRailgunTraverse(DT, body.angle, body.angle + 1.0, FULL_NEBULON_POWER, body.pitch, 0.5);
    expect(trav.railgunSlewRate).toBe(0);
    expect(trav.railgunAngle).toBeCloseTo(body.angle, 9);
    expect(trav.railgunPitch).toBeCloseTo(body.pitch, 9);

    // Cone alignment: 8 deg inside, 10 deg outside
    expect(w.getMainGunAlignment(body, body.angle + 8 * DEG, body.pitch).inCone).toBe(true);
    expect(w.getMainGunAlignment(body, body.angle + 10 * DEG, body.pitch).inCone).toBe(false);

    // Clamps 20 deg off-bow to 9 deg cone, fires 360 dmg from chin muzzle, no slug.mainGun
    const slug = w.releaseRailgun(body, body.angle + 20 * DEG, 1.0, body.pitch);
    expect(slug).not.toBeNull();
    expect(slug.damage).toBe(360);
    expect(slug.radius).toBe(6);
    expect(slug.mainGun).toBeUndefined();
    expect(w.railgunCooldown).toBe(2.5);
    expect(w.railgunHeat).toBeCloseTo(14, 6);

    const nose = bodyToWorld({ x: 1, y: 0, z: 0 }, body);
    expect(angleBetween(slug.vel, nose)).toBeCloseTo(9 * DEG, 5);

    const chinMuzzle = bodyToWorld({
      x: NEBULON_FIXED_RAILGUN.muzzleX,
      y: NEBULON_FIXED_RAILGUN.muzzleY,
      z: NEBULON_FIXED_RAILGUN.muzzleZ,
    }, body);
    expect(slug.pos.x).toBeCloseTo(10 + chinMuzzle.x, 6);
    expect(slug.pos.y).toBeCloseTo(20 + chinMuzzle.y, 6);
    expect(slug.pos.z).toBeCloseTo(-5 + chinMuzzle.z, 6);

    // Jammed chin gun collapses cone to 0 and fires dead along nose
    w.railgunHardware.health = 10;
    w.railgunCooldown = 0;
    w.chargeProgress = 1.0;
    w.updateRailgunTraverse(DT, body.angle, body.angle + 1.0, FULL_NEBULON_POWER, body.pitch, 0.5);
    expect(w.railgunJammed).toBe(true);
    expect(w.getMainGunAlignment(body, body.angle + 5 * DEG, body.pitch).coneRad).toBe(0);
    const jammedSlug = w.releaseRailgun(body, body.angle + 20 * DEG, 1.0, body.pitch);
    expect(angleBetween(jammedSlug.vel, nose)).toBeLessThan(1e-5);
  });
});

describe('Nebulon-B Frigate +/-45 deg Forward Torpedo Arc & Bow Tubes', () => {
  it('enforces +/-45 deg bow cone, alternates port/stbd tube origins, and homes in 3D post-launch', () => {
    expect(NEBULON_TORPEDO_TUBES.coneHalfAngle).toBeCloseTo(45 * DEG, 12);
    expect(NEBULON_TORPEDO_TUBES.tubes).toHaveLength(2);

    const body = new RigidBody('nebulon_b', { x: 50, y: -30, z: 10, angle: 0.25, pitch: 0.08 });
    body.rollAngle = 0.3;
    body.id = 'alpha';
    const w = new WeaponSystem('nebulon_b');
    const pose = { angle: body.angle, pitch: body.pitch, rollAngle: body.rollAngle };

    // Pure alignment helper & WeaponSystem helper
    expect(getTorpedoConeAlignment(pose, body.angle + 44 * DEG, body.pitch).inCone).toBe(true);
    expect(getTorpedoConeAlignment(pose, body.angle + 46 * DEG, body.pitch).inCone).toBe(false);
    expect(w.getTorpedoAlignment(body, body.angle + 40 * DEG, body.pitch).inCone).toBe(true);
    expect(w.getTorpedoAlignment(body, body.angle + 50 * DEG, body.pitch).inCone).toBe(false);

    // Rejects > 45 deg off-bow without consuming magazine or cooldown
    expect(w.launchTorpedo(body, body.angle + 46 * DEG, 'omega', 1.0, body.pitch)).toBeNull();
    expect(w.launchTorpedo(body, body.angle - 90 * DEG, 'omega', 1.0, body.pitch)).toBeNull();
    expect(w.launchTorpedo(body, body.angle + Math.PI, 'omega', 1.0, body.pitch)).toBeNull();
    expect(w.magazine).toBe(8);
    expect(w.torpedoCooldown).toBe(0);

    // Accepts <= 45 deg and alternates port/stbd bow tube origins
    const t1 = w.launchTorpedo(body, body.angle + 30 * DEG, 'omega', 1.0, body.pitch);
    expect(t1).not.toBeNull();
    const portOrigin = bodyToWorld(NEBULON_TORPEDO_TUBES.tubes[0], pose);
    expect(t1.pos.x).toBeCloseTo(50 + portOrigin.x, 6);
    expect(t1.pos.y).toBeCloseTo(-30 + portOrigin.y, 6);
    expect(t1.pos.z).toBeCloseTo(10 + portOrigin.z, 6);

    w.torpedoCooldown = 0;
    const t2 = w.launchTorpedo(body, body.angle - 35 * DEG, 'omega', 1.0, body.pitch);
    expect(t2).not.toBeNull();
    const stbdOrigin = bodyToWorld(NEBULON_TORPEDO_TUBES.tubes[1], pose);
    expect(t2.pos.x).toBeCloseTo(50 + stbdOrigin.x, 6);
    expect(t2.pos.y).toBeCloseTo(-30 + stbdOrigin.y, 6);
    expect(t2.pos.z).toBeCloseTo(10 + stbdOrigin.z, 6);
    expect(w.magazine).toBe(6);

    // Full 3D homing post-launch even when target moves aft/elevated (> 45 deg off shooter bow)
    const targetAftUp = { id: 'omega', pos: { x: -400, y: 200, z: 300 }, vel: { x: 0, y: 0, z: 0 }, hullHp: 1000 };
    const flatBody = new RigidBody('nebulon_b', { x: 0, y: 0, z: 0, angle: 0 });
    flatBody.id = 'alpha';
    w.torpedoCooldown = 0;
    const t3 = w.launchTorpedo(flatBody, 0, 'omega', 1.0, 0);
    expect(t3).not.toBeNull();
    for (let i = 0; i < 60; i++) {
      w.updateProjectiles([t3], DT, [targetAftUp], [], [], []);
    }
    expect(t3.vel.x).toBeLessThan(150);
    expect(t3.vel.y).toBeGreaterThan(20);
    expect(t3.vel.z).toBeGreaterThan(20);
  });

  it('enforces +/-45 deg torpedo arc in GameRoom launchTorpedo validation and AIWeapons gating', () => {
    const room = makeRoom(315);
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    alpha.body.pos = { x: 0, y: 0, z: 0 };
    alpha.body.angle = 0;
    alpha.body.pitch = 0;
    alpha.body.rollAngle = 0;
    alpha.powerMap = { ...alpha.powerMap, weapons_torpedo: 1.0 };

    // 1. GameRoom server validation rejects enemy at 60 deg off-bow
    omega.body.pos = { x: 1000 * Math.cos(60 * DEG), y: 1000 * Math.sin(60 * DEG), z: 0 };
    room.handleClientMessage('w', {
      type: 'weapons_input',
      launchTorpedo: true,
      targetType: 'enemy',
      targetId: 'omega',
    });
    expect(room.projectiles.filter((p) => p.type === 'torpedo')).toHaveLength(0);
    expect(alpha.weapons.magazine).toBe(8);

    // Also rejects manual untargeted aim > 45 deg off-bow
    room.handleClientMessage('w', {
      type: 'weapons_input',
      launchTorpedo: true,
      aimAngle: -55 * DEG,
      aimPitch: 0,
    });
    expect(room.projectiles.filter((p) => p.type === 'torpedo')).toHaveLength(0);

    // Accepts enemy at 30 deg off-bow and emits torpedo_launched
    omega.body.pos = { x: 1000 * Math.cos(30 * DEG), y: 1000 * Math.sin(30 * DEG), z: 0 };
    room.events = [];
    room.handleClientMessage('w', {
      type: 'weapons_input',
      launchTorpedo: true,
      targetType: 'enemy',
      targetId: 'omega',
    });
    expect(room.projectiles.filter((p) => p.type === 'torpedo')).toHaveLength(1);
    expect(room.events.some((e) => e.type === 'torpedo_launched' && e.shipId === 'alpha')).toBe(true);
    expect(alpha.weapons.magazine).toBe(7);

    // 2. AIWeapons gating: holds torpedo when enemy is at 60 deg off-bow, fires when at 30 deg
    alpha.weapons.torpedoCooldown = 0;
    alpha.aiWeaponsState = null;
    room.projectiles = [];
    omega.body.pos = { x: 900 * Math.cos(60 * DEG), y: 900 * Math.sin(60 * DEG), z: 0 };
    AIWeapons.update(alpha, omega, room, DT);
    expect(room.projectiles.filter((p) => p.type === 'torpedo')).toHaveLength(0);

    alpha.weapons.torpedoCooldown = 0;
    alpha.aiWeaponsState = null;
    omega.body.pos = { x: 900 * Math.cos(30 * DEG), y: 900 * Math.sin(30 * DEG), z: 0 };
    AIWeapons.update(alpha, omega, room, DT);
    expect(room.projectiles.filter((p) => p.type === 'torpedo')).toHaveLength(1);
  });
});
