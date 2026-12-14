import { describe, it, expect } from 'vitest';
import { WeaponSystem } from '../../src/combat/weapons.js';
import { RigidBody } from '../../src/physics/rigid-body.js';
import {
  CORVETTE_ARMAMENT,
  FRIGATE_ARMAMENT,
  DREADNOUGHT_ARMAMENT,
} from '../../src/physics/constants.js';
import {
  CORVETTE_FIXED_RAILGUN,
  CORVETTE_TORPEDO_TUBES,
  CORVETTE_PDC_MOUNTS,
} from '../../public/js/rocinante-spec.js';
import {
  FRIGATE_FIXED_RAILGUN,
  FRIGATE_TORPEDO_TUBES,
  FRIGATE_PDC_MOUNTS,
} from '../../public/js/nebulon-spec.js';
import { DEG, FLAK_CENTERLINE_OVERLAP_M, bodyToWorld, turretBodyDir, angleBetween } from '../../public/js/turret-math.js';
import { DREADNOUGHT_TORPEDO_TUBES } from '../../public/js/yamato-spec.js';
import { GameRoom } from '../../src/server/game-room.js';
import { AIWeapons } from '../../src/server/ai-crew.js';

const DT = 1 / 60;

describe('Slice 3 — Authoritative Muzzle Spawns, Torpedo Cones, PDC Tracking & Serialization', () => {
  it('spawns Corvette and Frigate railgun slugs at muzzleX/Y/Z and returns muzzlePos', () => {
    // Corvette
    const corvBody = new RigidBody('corvette', { x: 100, y: -50, z: 25, angle: 0.45, pitch: 0.12 });
    corvBody.rollAngle = 0.25;
    corvBody.id = 'alpha';
    const corvW = new WeaponSystem('corvette');
    corvW.chargeProgress = 1.0;

    const corvSlug = corvW.releaseRailgun(corvBody, corvBody.angle, 1.0, corvBody.pitch);
    expect(corvSlug).not.toBeNull();
    const corvExpectedOffset = bodyToWorld({
      x: CORVETTE_FIXED_RAILGUN.muzzleX,
      y: CORVETTE_FIXED_RAILGUN.muzzleY,
      z: CORVETTE_FIXED_RAILGUN.muzzleZ,
    }, corvBody);
    const corvExpected = {
      x: 100 + corvExpectedOffset.x,
      y: -50 + corvExpectedOffset.y,
      z: 25 + corvExpectedOffset.z,
    };
    expect(corvSlug.muzzlePos).toEqual(expect.objectContaining({
      x: expect.closeTo(corvExpected.x, 6),
      y: expect.closeTo(corvExpected.y, 6),
      z: expect.closeTo(corvExpected.z, 6),
    }));
    expect(corvSlug.pos.x).toBeCloseTo(corvExpected.x, 6);
    expect(corvSlug.pos.y).toBeCloseTo(corvExpected.y, 6);
    expect(corvSlug.pos.z).toBeCloseTo(corvExpected.z, 6);
    // Must not spawn at the interior anchor
    const corvAnchor = bodyToWorld({ x: CORVETTE_FIXED_RAILGUN.x, y: CORVETTE_FIXED_RAILGUN.y, z: CORVETTE_FIXED_RAILGUN.z }, corvBody);
    expect(Math.hypot(corvSlug.pos.x - (100 + corvAnchor.x), corvSlug.pos.y - (-50 + corvAnchor.y), corvSlug.pos.z - (25 + corvAnchor.z))).toBeGreaterThan(2);

    // Frigate
    const frigBody = new RigidBody('frigate', { x: -40, y: 80, z: -10, angle: -0.6, pitch: -0.08 });
    frigBody.rollAngle = -0.35;
    frigBody.id = 'omega';
    const frigW = new WeaponSystem('frigate');
    frigW.chargeProgress = 1.0;

    const frigSlug = frigW.releaseRailgun(frigBody, frigBody.angle, 1.0, frigBody.pitch);
    expect(frigSlug).not.toBeNull();
    const frigExpectedOffset = bodyToWorld({
      x: FRIGATE_FIXED_RAILGUN.muzzleX,
      y: FRIGATE_FIXED_RAILGUN.muzzleY,
      z: FRIGATE_FIXED_RAILGUN.muzzleZ,
    }, frigBody);
    const frigExpected = {
      x: -40 + frigExpectedOffset.x,
      y: 80 + frigExpectedOffset.y,
      z: -10 + frigExpectedOffset.z,
    };
    expect(frigSlug.muzzlePos.x).toBeCloseTo(frigExpected.x, 6);
    expect(frigSlug.muzzlePos.y).toBeCloseTo(frigExpected.y, 6);
    expect(frigSlug.muzzlePos.z).toBeCloseTo(frigExpected.z, 6);
    expect(frigSlug.pos.x).toBeCloseTo(frigExpected.x, 6);
    expect(frigSlug.pos.y).toBeCloseTo(frigExpected.y, 6);
    expect(frigSlug.pos.z).toBeCloseTo(frigExpected.z, 6);
    const frigAnchor = bodyToWorld({ x: FRIGATE_FIXED_RAILGUN.x, y: FRIGATE_FIXED_RAILGUN.y, z: FRIGATE_FIXED_RAILGUN.z }, frigBody);
    expect(Math.hypot(frigSlug.pos.x - (-40 + frigAnchor.x), frigSlug.pos.y - (80 + frigAnchor.y), frigSlug.pos.z - (-10 + frigAnchor.z))).toBeGreaterThan(10);
  });

  it('wires torpedoTubes and +/-45 deg bow cone on Corvette, Frigate, and Dreadnought with getActiveTorpedoMuzzleWorld and tubePos', () => {
    for (const [hullArg, expectedTubes] of [
      ['corvette', CORVETTE_TORPEDO_TUBES.tubes],
      [CORVETTE_ARMAMENT, CORVETTE_TORPEDO_TUBES.tubes],
      ['frigate', FRIGATE_TORPEDO_TUBES.tubes],
      [FRIGATE_ARMAMENT, FRIGATE_TORPEDO_TUBES.tubes],
      ['dreadnought', DREADNOUGHT_TORPEDO_TUBES.tubes],
      [DREADNOUGHT_ARMAMENT, DREADNOUGHT_TORPEDO_TUBES.tubes],
    ]) {
      const w = new WeaponSystem(hullArg);
      expect(w.torpedoConeHalfAngle).toBeCloseTo(45 * DEG, 9);
      expect(w.torpedoTubes).toHaveLength(expectedTubes.length);

      const body = new RigidBody(typeof hullArg === 'string' ? hullArg : 'frigate', {
        x: 20, y: -15, z: 5, angle: 0.3, pitch: 0.05,
      });
      body.rollAngle = 0.2;
      body.id = 'alpha';

      // Out-of-cone rejected without consuming mag/cooldown
      expect(w.launchTorpedo(body, body.angle + 50 * DEG, 'omega', 1.0, body.pitch)).toBeNull();
      expect(w.launchTorpedo(body, body.angle + Math.PI, 'omega', 1.0, body.pitch)).toBeNull();
      expect(w.magazine).toBe(w.maxMagazine);
      expect(w.torpedoCooldown).toBe(0);

      // Alternating tubes & tubePos
      const expectedMuzzle0 = w.getActiveTorpedoMuzzleWorld(body);
      const t0Off = bodyToWorld(expectedTubes[0], body);
      expect(expectedMuzzle0.x).toBeCloseTo(20 + t0Off.x, 6);
      expect(expectedMuzzle0.y).toBeCloseTo(-15 + t0Off.y, 6);
      expect(expectedMuzzle0.z).toBeCloseTo(5 + t0Off.z, 6);

      const t0 = w.launchTorpedo(body, body.angle + 20 * DEG, 'omega', 1.0, body.pitch);
      expect(t0).not.toBeNull();
      expect(t0.tubePos).toEqual(expect.objectContaining({
        x: expect.closeTo(expectedMuzzle0.x, 6),
        y: expect.closeTo(expectedMuzzle0.y, 6),
        z: expect.closeTo(expectedMuzzle0.z, 6),
      }));
      expect(t0.pos.x).toBeCloseTo(expectedMuzzle0.x, 6);

      w.torpedoCooldown = 0;
      const expectedMuzzle1 = w.getActiveTorpedoMuzzleWorld(body);
      const t1Off = bodyToWorld(expectedTubes[1], body);
      expect(expectedMuzzle1.x).toBeCloseTo(20 + t1Off.x, 6);
      expect(expectedMuzzle1.y).toBeCloseTo(-15 + t1Off.y, 6);
      expect(expectedMuzzle1.z).toBeCloseTo(5 + t1Off.z, 6);
      const t1 = w.launchTorpedo(body, body.angle - 20 * DEG, 'omega', 1.0, body.pitch);
      expect(t1).not.toBeNull();
      expect(t1.tubePos.x).toBeCloseTo(expectedMuzzle1.x, 6);
    }

    // Fallback when torpedoTubes is null
    const genericW = new WeaponSystem({ mass: 1800, length: 60, width: 28, height: 18, armor: 75, maxHullHp: 1000, maxTorpedoes: 8 });
    expect(genericW.torpedoTubes).toBeNull();
    expect(genericW.getActiveTorpedoMuzzleWorld({ pos: { x: 11, y: 22, z: 33 } })).toEqual({ x: 11, y: 22, z: 33 });
  });

  it('slews Corvette and Frigate PDCs, rejects occluded fireFlak without consuming cooldown, and emits pdcIds/pdcMuzzles', () => {
    const corvW = new WeaponSystem('corvette');
    const frigW = new WeaponSystem('frigate');
    const dreadW = new WeaponSystem('dreadnought');
    expect(corvW.pdcs).toHaveLength(CORVETTE_PDC_MOUNTS.length);
    expect(frigW.pdcs).toHaveLength(FRIGATE_PDC_MOUNTS.length);
    expect(dreadW.pdcs).toBeNull();

    const body = new RigidBody('corvette', { x: 0, y: 0, z: 0, angle: 0, pitch: 0 });
    body.id = 'alpha';

    // Target strictly on starboard (+Y) -> starboard & dorsal/ventral mounts bear, port mounts do not
    const stbdTarget = { x: 0, y: 150, z: 0 };
    const bearingStbd = corvW.getPdcBearingMounts(body, stbdTarget);
    const bearingIds = bearingStbd.map(b => b.id);
    expect(bearingIds).toContain('pdc_stbd_mid');
    expect(bearingIds).toContain('pdc_stbd_fwd');
    expect(bearingIds).not.toContain('pdc_port_mid');
    expect(bearingIds).not.toContain('pdc_port_fwd');
    for (const b of bearingStbd) {
      const mountWorld = bodyToWorld(b.mount, body);
      const barrelLen = b.mount.barrelLen ?? 1.5;
      expect(Math.hypot(b.muzzlePos.x - mountWorld.x, b.muzzlePos.y - mountWorld.y, b.muzzlePos.z - mountWorld.z))
        .toBeCloseTo(barrelLen, 5);
    }

    // updatePdcs slews smoothly toward stbdTarget and wraps across +/-PI cleanly
    const pm = { weapons_flak: 1.0, coolantMap: { weapons_flak: 1.0 } };
    for (let i = 0; i < 90; i++) {
      corvW.updatePdcs(DT, body, stbdTarget, pm);
    }
    const stbdPdc = corvW.pdcs.find(p => p.id === 'pdc_stbd_mid');
    const portPdc = corvW.pdcs.find(p => p.id === 'pdc_port_mid');
    expect(stbdPdc.inArc).toBe(true);
    expect(stbdPdc.onTarget).toBe(true);
    expect(portPdc.inArc).toBe(false);

    // Return to rest when targetPos is null
    for (let i = 0; i < 120; i++) {
      corvW.updatePdcs(DT, body, null, pm);
    }
    expect(stbdPdc.yaw).toBeCloseTo(stbdPdc.mount.restYaw ?? 0, 2);
    expect(stbdPdc.elev).toBeCloseTo(stbdPdc.mount.restElev ?? (20 * DEG), 2);
    expect(stbdPdc.onTarget).toBe(false);

    // Frigate dead-ahead centerline (x=60, y=0, z=0) is occluded by the forward neck across all 4 PDCs
    const frigBody = new RigidBody('frigate', { x: 0, y: 0, z: 0, angle: 0, pitch: 0 });
    frigBody.id = 'alpha';
    const occludedTarget = { x: 60, y: 0, z: 0 };
    expect(frigW.getPdcBearingMounts(frigBody, occludedTarget)).toHaveLength(0);
    const occludedTorp = { id: 't_occ', shooterId: 'omega', type: 'torpedo', pos: { ...occludedTarget }, destroyed: false };
    const occRes = frigW.fireFlak(frigBody, [occludedTorp], null, { targetPos: occludedTarget, powerMap: pm, rng: () => 0 });
    expect(occRes.fired).toBe(false);
    expect(occRes.outOfArc).toBe(true);
    expect(frigW.flakCooldown).toBe(0);
    expect(occludedTorp.destroyed).toBe(false);

    // Broadside torpedo on Frigate fires, snaps bearing PDCs, intercepts, and emits pdcIds & pdcMuzzles
    const broadsidePos = { x: 0, y: 120, z: 0 };
    const broadsideTorp = { id: 't_stbd', shooterId: 'omega', type: 'torpedo', pos: { ...broadsidePos }, destroyed: false };
    const okRes = frigW.fireFlak(frigBody, [broadsideTorp, occludedTorp], null, { targetPos: broadsidePos, powerMap: pm, rng: () => 0 });
    expect(okRes.fired).toBe(true);
    expect(broadsideTorp.destroyed).toBe(true);
    expect(occludedTorp.destroyed).toBe(false);
    expect(okRes.pdcIds).toContain('flak_stbd');
    expect(okRes.pdcIds).not.toContain('flak_port');
    expect(okRes.pdcMuzzles).toHaveLength(okRes.pdcIds.length);

    const snappedFlakStbd = frigW.pdcs.find(p => p.id === 'flak_stbd');
    const aimDir = turretBodyDir(snappedFlakStbd.yaw, snappedFlakStbd.elev, snappedFlakStbd.mount);
    const toTarget = {
      x: broadsidePos.x - snappedFlakStbd.mount.x,
      y: broadsidePos.y - snappedFlakStbd.mount.y,
      z: broadsidePos.z - snappedFlakStbd.mount.z,
    };
    expect(angleBetween(aimDir, toTarget)).toBeLessThan(0.01);
  });

  it('enforces Dreadnought flak vertical hull clearance above superstructure and below keel while preserving broadsides', () => {
    const dnW = new WeaponSystem('dreadnought');
    const dnBody = new RigidBody('dreadnought', { x: 0, y: 0, z: 0, angle: 0, pitch: 0 });
    dnBody.rollAngle = 0;

    // Directly above superstructure & directly below keel centerline -> blocked on both sides
    expect(dnW.isTargetInFlakSideArc(dnBody, { x: 0, y: 0, z: 200 }, 'port')).toBe(false);
    expect(dnW.isTargetInFlakSideArc(dnBody, { x: 0, y: 0, z: 200 }, 'starboard')).toBe(false);
    expect(dnW.isTargetInFlakSideArc(dnBody, { x: 0, y: 0, z: -200 }, 'port')).toBe(false);
    expect(dnW.isTargetInFlakSideArc(dnBody, { x: 0, y: 0, z: -200 }, 'starboard')).toBe(false);

    // Broadside targets (including elevated broadsides and +/-15m overlap at z=0) remain valid
    expect(dnW.isTargetInFlakSideArc(dnBody, { x: 0, y: 120, z: 0 }, 'starboard')).toBe(true);
    expect(dnW.isTargetInFlakSideArc(dnBody, { x: 0, y: 120, z: 200 }, 'starboard')).toBe(true);
    expect(dnW.isTargetInFlakSideArc(dnBody, { x: 0, y: -120, z: -200 }, 'port')).toBe(true);
    expect(dnW.isTargetInFlakSideArc(dnBody, { x: 200, y: FLAK_CENTERLINE_OVERLAP_M, z: 0 }, 'port')).toBe(true);
    expect(dnW.isTargetInFlakSideArc(dnBody, { x: 200, y: -FLAK_CENTERLINE_OVERLAP_M, z: 0 }, 'starboard')).toBe(true);
  });

  it('wires GameRoom muzzlePos/tubePos/pdcIds/pdcMuzzles events and snapshot/replay weapons.pdcs', () => {
    const room = new GameRoom({ id: 'slice3_room', seed: 91, aiEnabled: false });
    room.configureDrydock('alpha', { hullClass: 'corvette' });
    room.configureDrydock('omega', { hullClass: 'frigate' });
    room.startMatch(91);
    room.sector.gravityWells = [];
    room.sector.asteroids = [];
    room.rng = () => 0;
    room.addPlayer('w', 'Gunner', { team: 'alpha', station: 'weapons' });
    room.addPlayer('w2', 'GunnerO', { team: 'omega', station: 'weapons' });

    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    alpha.body.pos = { x: 0, y: 0, z: 0 };
    alpha.body.angle = 0;
    alpha.body.pitch = 0;
    omega.body.pos = { x: 1000, y: 0, z: 0 };
    omega.body.angle = Math.PI;
    omega.body.pitch = 0;

    // 1. Railgun event includes muzzlePos, aimAngle, aimPitch
    alpha.weapons.chargeProgress = 1.0;
    room.handleClientMessage('w', { type: 'weapons_input', aimAngle: 0, aimPitch: 0, releaseRailgun: true });
    const rgEv = room.events.find(e => e.type === 'railgun_fired' && e.shipId === 'alpha');
    expect(rgEv).toBeDefined();
    expect(rgEv.muzzlePos).toBeDefined();
    expect(rgEv.aimAngle).toBeCloseTo(0, 6);
    expect(rgEv.aimPitch).toBeCloseTo(0, 6);
    const corvMuzzle = bodyToWorld({
      x: CORVETTE_FIXED_RAILGUN.muzzleX,
      y: CORVETTE_FIXED_RAILGUN.muzzleY,
      z: CORVETTE_FIXED_RAILGUN.muzzleZ,
    }, alpha.body);
    expect(rgEv.muzzlePos.x).toBeCloseTo(corvMuzzle.x, 6);

    // 2. Torpedo event includes tubePos
    room.handleClientMessage('w', { type: 'weapons_input', launchTorpedo: true, targetType: 'enemy', targetId: 'omega' });
    const torpEv = room.events.find(e => e.type === 'torpedo_launched' && e.shipId === 'alpha');
    expect(torpEv).toBeDefined();
    expect(torpEv.tubePos).toBeDefined();
    const corvTube0 = bodyToWorld(CORVETTE_TORPEDO_TUBES.tubes[0], alpha.body);
    expect(torpEv.tubePos.x).toBeCloseTo(corvTube0.x, 5);
    expect(torpEv.tubePos.y).toBeCloseTo(corvTube0.y, 5);

    // 3. Occluded Frigate flak rejected without firing; broadside flak fires with pdcIds, pdcMuzzles, targetPos
    const occTorp = {
      id: 'occ_t',
      type: 'torpedo',
      shooterId: 'alpha',
      pos: { x: 940, y: 0, z: 0 }, // 60m dead ahead of omega (facing -X) -> occluded
      vel: { x: 0, y: 0, z: 0 },
      radius: 8,
      lifetime: 10,
      destroyed: false,
    };
    const stbdTorp = {
      id: 'stbd_t',
      type: 'torpedo',
      shooterId: 'alpha',
      pos: { x: 1000, y: -120, z: 0 }, // starboard broadside of omega (facing -X)
      vel: { x: 0, y: 0, z: 0 },
      radius: 8,
      lifetime: 10,
      destroyed: false,
    };
    room.projectiles.push(occTorp, stbdTorp);
    omega.powerMap.weapons_flak = 1.0;

    room.handleClientMessage('w2', { type: 'weapons_input', fireFlak: true, targetType: 'torpedo', targetId: 'occ_t' });
    expect(omega.weapons.flakCooldown).toBe(0);
    expect(occTorp.destroyed).toBe(false);
    expect(room.events.filter(e => e.type === 'flak_burst' && e.shipId === 'omega')).toHaveLength(0);

    room.handleClientMessage('w2', { type: 'weapons_input', fireFlak: true, targetType: 'torpedo', targetId: 'stbd_t' });
    const fbEv = room.events.find(e => e.type === 'flak_burst' && e.shipId === 'omega');
    expect(fbEv).toBeDefined();
    expect(fbEv.pdcIds).toContain('flak_stbd');
    expect(fbEv.pdcMuzzles).toHaveLength(fbEv.pdcIds.length);
    expect(fbEv.targetPos).toEqual({ x: 1000, y: -120, z: 0 });
    expect(stbdTorp.destroyed).toBe(true);

    // 4. Snapshot and replay serialization include weapons.pdcs
    room.step(DT);
    const snap = room.getSnapshot();
    expect(snap.ships.alpha.weapons.pdcs).toHaveLength(6);
    expect(snap.ships.omega.weapons.pdcs).toHaveLength(4);
    expect(snap.ships.alpha.weapons.pdcs[0]).toEqual(expect.objectContaining({
      id: expect.any(String),
      yaw: expect.any(Number),
      elev: expect.any(Number),
      inArc: expect.any(Boolean),
    }));

    const replayShip = room.serializeReplayShip(alpha);
    expect(replayShip.weapons.pdcs).toHaveLength(6);
  });

  it('AIWeapons uses tube muzzle lead, enforces +/-45 deg torpedo cone on Corvette/Dreadnought, and skips occluded flak threats', () => {
    // Dreadnought AI torpedo cone gating
    const dnBody = new RigidBody('dreadnought', { x: 0, y: 0, z: 0, angle: 0, pitch: 0 });
    dnBody.id = 'alpha';
    const dnShip = {
      id: 'alpha',
      hullClass: 'dreadnought',
      body: dnBody,
      weapons: new WeaponSystem('dreadnought', 'heavy_torpedoes'),
      powerMap: {
        weapons_laser_f1: 1, weapons_laser_f2: 1, weapons_laser_f3: 1,
        weapons_laser_a1: 1, weapons_laser_a2: 1,
        weapons_railgun: 1, weapons_torpedo: 1, weapons_flak_port: 1, weapons_flak_starboard: 1,
      },
      weaponsInput: { aimAngle: 0, aimPitch: 0, firingLaser: false, chargingRailgun: false },
      weaponsOnline: true,
      sensorsOnline: true,
    };
    const enemyBehind = {
      id: 'omega',
      body: new RigidBody('frigate', { x: -800, y: 0, z: 0 }),
      hullHp: 1200,
    };
    const roomState = { state: 'playing', projectiles: [], events: [], sector: { asteroids: [] } };
    AIWeapons.update(dnShip, enemyBehind, roomState, DT);
    expect(roomState.projectiles.filter(p => p.type === 'torpedo')).toHaveLength(0);

    // Enemy ahead within +/-45 deg launches from Dreadnought bow tube & emits tubePos
    const enemyAhead = {
      id: 'omega',
      body: new RigidBody('frigate', { x: 800, y: 100, z: 0 }),
      hullHp: 1200,
    };
    dnShip.aiWeaponsState.decisionTimer = 0;
    AIWeapons.update(dnShip, enemyAhead, roomState, DT);
    const dnTorps = roomState.projectiles.filter(p => p.type === 'torpedo');
    expect(dnTorps).toHaveLength(1);
    expect(dnTorps[0].tubePos).toBeDefined();
    const torpEv = roomState.events.find(e => e.type === 'torpedo_launched');
    expect(torpEv?.tubePos).toEqual(dnTorps[0].tubePos);

    // AIWeapons flak skips occluded torpedo on Frigate
    const frigBody = new RigidBody('frigate', { x: 0, y: 0, z: 0, angle: 0, pitch: 0 });
    frigBody.id = 'alpha';
    const frigShip = {
      id: 'alpha',
      hullClass: 'frigate',
      body: frigBody,
      weapons: new WeaponSystem('frigate', 'heavy_torpedoes'),
      powerMap: { weapons_laser: 1, weapons_railgun: 1, weapons_torpedo: 1, weapons_flak: 1 },
      weaponsInput: { aimAngle: 0, aimPitch: 0, firingLaser: false, chargingRailgun: false },
      weaponsOnline: true,
      sensorsOnline: true,
    };
    const occTorp = { id: 'occ', shooterId: 'omega', type: 'torpedo', pos: { x: 60, y: 0, z: 0 }, destroyed: false };
    const rsOcc = { state: 'playing', projectiles: [occTorp], events: [], sector: { asteroids: [] }, rng: () => 0 };
    AIWeapons.update(frigShip, enemyAhead, rsOcc, DT);
    expect(frigShip.weapons.flakCooldown).toBe(0);
    expect(occTorp.destroyed).toBe(false);
    expect(rsOcc.events.filter(e => e.type === 'flak_burst')).toHaveLength(0);
  });
});
