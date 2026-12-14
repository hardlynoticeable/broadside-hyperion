/**
 * WI-1: compact wire records and float precision.
 * Covers debris chunk records, the shared projectile serializer (live and replay),
 * and the ship-level precision rules (weapons, thermal, mainDrive, thrusters, shields).
 */
import { describe, it, expect } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import { createSnapshotDeltaEncoder } from '../../src/server/snapshot-delta.js';

const DT = 1 / 60;

function makeRoom() {
  const room = new GameRoom({ id: 'wi1', seed: 4242, aiEnabled: false });
  room.startMatch(4242);
  room.step(DT);
  return room;
}

const isOneDecimal = (v) => Math.abs(v * 10 - Math.round(v * 10)) < 1e-6;

describe('compact debris chunk records', () => {
  it('debris-field chunks carry only id, pos, radius and angle (no kind unless set)', () => {
    const room = makeRoom();
    const snap = room.getSnapshot({ drainEvents: false });
    const fieldChunks = room.sector.debrisFields.flatMap((f) => f.debrisChunks);
    expect(fieldChunks.length).toBeGreaterThan(0);
    expect(snap.sector.debrisChunks.length).toBe(fieldChunks.length);

    for (const c of snap.sector.debrisChunks) {
      expect(Object.keys(c).sort()).toEqual(['angle', 'id', 'pos', 'radius']);
      expect(isOneDecimal(c.pos.x)).toBe(true);
      expect(isOneDecimal(c.pos.y)).toBe(true);
      expect(isOneDecimal(c.pos.z)).toBe(true);
    }
    const wireIds = snap.sector.debrisChunks.map((c) => c.id).sort();
    const liveIds = fieldChunks.map((c) => c.id).sort();
    expect(wireIds).toEqual(liveIds);
  });

  it('keeps kind on non-rock dynamic chunks and leaves rock bits unchanged', () => {
    const room = makeRoom();
    room.sector.dynamicDebrisChunks = [
      { id: 'dyn_frag', kind: 'fragment', pos: { x: 1.23, y: 4.56, z: 0 }, radius: 9.87, angle: 0.123456, omega: 0.5, vel: { x: 1, y: 0, z: 0 } },
      {
        id: 'rock_1', kind: 'rock', pos: { x: 10.04, y: -3.33, z: 1 }, radius: 6.66, angle: 1.23456, omega: 0.12345, ttl: 12.3456, maxTtl: 50.5,
        vel: { x: 2, y: 2, z: 0 }, mass: 3,
      },
    ];
    const snap = room.getSnapshot({ drainEvents: false });
    const dyn = snap.sector.dynamicDebrisChunks;
    const frag = dyn.find((c) => c.id === 'dyn_frag');
    expect(Object.keys(frag).sort()).toEqual(['angle', 'id', 'kind', 'pos', 'radius']);
    expect(frag.kind).toBe('fragment');
    expect(frag.angle).toBe(0.12);
    expect(frag.radius).toBe(9.9);

    const rock = dyn.find((c) => c.id === 'rock_1');
    expect(Object.keys(rock).sort()).toEqual(['angle', 'id', 'kind', 'maxTtl', 'omega', 'pos', 'radius', 'ttl']);
    expect(rock.angle).toBe(1.235);
    expect(rock.omega).toBe(0.123);
    expect(rock.ttl).toBe(12.35);
  });
});

describe('shared projectile wire form', () => {
  function pushProjectile(room) {
    room.projectiles.push({
      id: 'wi1_proj',
      type: 'laser',
      shooterId: 'alpha',
      pos: { x: 1.234, y: -5.678, z: 0 },
      vel: { x: 600.06, y: 0.04, z: 0 },
      aimAngle: 0.123456789,
      aimPitch: -0.0246913578,
      radius: 14,
      lifetime: 1.23456,
    });
  }

  it('rounds pos/vel to 1 dp, aim to 4 dp and lifetime to 2 dp, keeping every key', () => {
    const room = makeRoom();
    pushProjectile(room);
    const live = room.getSnapshot({ drainEvents: false }).projectiles.find((p) => p.id === 'wi1_proj');
    expect(live.pos).toEqual({ x: 1.2, y: -5.7, z: 0 });
    expect(live.vel).toEqual({ x: 600.1, y: 0, z: 0 });
    expect(live.aimAngle).toBe(0.1235);
    expect(live.aimPitch).toBe(-0.0247);
    expect(live.lifetime).toBe(1.23);
    expect(live.radius).toBe(14);
    expect(Object.keys(live).sort()).toEqual(
      ['aimAngle', 'aimPitch', 'id', 'lifetime', 'pos', 'radius', 'shooterId', 'torpedoType', 'type', 'vel'].sort(),
    );
  });

  it('replay frame projectile equals the live wire form', () => {
    const room = makeRoom();
    pushProjectile(room);
    const live = room.getSnapshot({ drainEvents: false }).projectiles.find((p) => p.id === 'wi1_proj');
    const replay = room.captureReplayFrame([]).projectiles.find((p) => p.id === 'wi1_proj');
    expect(replay).toEqual(live);
  });

  it('keeps mainGun and turretId only when set, and leaves undefined aim fields undefined', () => {
    const room = makeRoom();
    room.projectiles.push({
      id: 'wi1_turret',
      type: 'laser',
      shooterId: 'alpha',
      pos: { x: 0, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      radius: 5,
      turretId: 'laser_f1',
      mainGun: true,
    });
    const wire = room.getSnapshot({ drainEvents: false }).projectiles.find((p) => p.id === 'wi1_turret');
    expect(wire.turretId).toBe('laser_f1');
    expect(wire.mainGun).toBe(true);
    expect(wire.aimAngle).toBeUndefined();
    expect(wire.lifetime).toBeUndefined();
  });
});

describe('ship-level precision', () => {
  it('weapons: angles 4 dp, heat and cooldowns 3 dp, chargeProgress floored', () => {
    const room = makeRoom();
    const ship = room.ships.alpha;
    ship.weapons.railgunAngle = 0.123456789;
    ship.weapons.railgunSlewRate = 0.00123456;
    ship.weapons.heat = 12.3456;
    ship.weapons.cooldown = 0.98765;
    ship.weapons.chargeProgress = 0.9999;
    const w = room.serializeShip(ship).weapons;
    expect(w.railgunAngle).toBe(0.1235);
    expect(w.railgunSlewRate).toBe(0.0012);
    expect(w.heat).toBe(12.346);
    expect(w.cooldown).toBe(0.988);
    expect(w.chargeProgress).toBeLessThan(1);
    expect(w.chargeProgress).toBeCloseTo(0.999, 9);
  });

  it('weapons key set matches Nebulon-B frigate wire fields and omits turrets/torpedoCone on generic turret-less hull', () => {
    const room = makeRoom();
    const keys = Object.keys(room.serializeShip(room.ships.alpha).weapons);
    const expected = [
      'activeOrders', 'aimPitch', 'chargeProgress', 'charging', 'cooldown', 'flakBurstRadius', 'flakCooldown',
      'flakEffectiveness', 'flakHealth', 'flakOnline', 'hasLasers', 'heat', 'laserHealth', 'laserMaxRange',
      'magazine', 'mainGun', 'maxHeat', 'maxMagazine',
      'overheated', 'pdcs', 'railgunAngle', 'railgunCooldown', 'railgunHealth', 'railgunHeat', 'railgunJammed',
      'railgunLocalAngle', 'railgunLocalPitch', 'railgunMaxRange', 'railgunOverheated', 'railgunPitch',
      'railgunSlewRate', 'railgunTargetAngle', 'railgunTargetPitch', 'stabilizerHealth', 'stabilizerPower',
      'stabilizerPowered', 'targetedSubsystem', 'torpedoConeHalfAngle', 'torpedoCooldown', 'torpedoHealth', 'torpedoHeat',
      'torpedoOverheated', 'torpedoType', 'turretPitch', 'turrets',
    ];
    expect([...keys].sort()).toEqual([...expected].sort());

    const corvRoom = new GameRoom({ id: 'wi1_corv', seed: 4242, aiEnabled: false });
    corvRoom.configureDrydock('alpha', { hullClass: 'rocinante' });
    corvRoom.startMatch(4242);
    corvRoom.step(DT);
    const corvWeapons = corvRoom.serializeShip(corvRoom.ships.alpha).weapons;
    expect(corvWeapons.turrets).toBeUndefined();
    expect(corvWeapons.torpedoConeHalfAngle).toBeCloseTo(Math.PI / 4, 3);
    expect(corvWeapons.pdcs).toHaveLength(6);
    expect(corvWeapons.mainGun).toEqual(expect.objectContaining({ fixed: true, waveMotion: false }));
  });

  it('thermal heat is 2 dp across every heat field', () => {
    const room = makeRoom();
    const ship = room.ships.alpha;
    ship.body.mainDrive.heat = 33.33333;
    ship.weapons.railgunHeat = 44.44444;
    ship.weapons.torpedoHeat = 55.55555;
    ship.shields.heat = 66.66666;
    const t = room.serializeShip(ship).thermal;
    expect(t.mainDrive.heat).toBe(33.33);
    expect(t.railgun.heat).toBe(44.44);
    expect(t.torpedo.heat).toBe(55.56);
    expect(t.shields.heat).toBe(66.67);
  });

  it('mainDrive throttle and gimbal at 4 dp, heat at 2 dp, mainThrottle at 4 dp', () => {
    const room = makeRoom();
    const ship = room.ships.alpha;
    ship.body.mainDrive.throttle = 0.123456;
    ship.body.mainDrive.gimbalYaw = 0.0123456;
    ship.body.mainDrive.gimbalPitch = -0.0123456;
    ship.body.mainDrive.heat = 7.77777;
    const s = room.serializeShip(ship);
    expect(s.mainDrive.throttle).toBe(0.1235);
    expect(s.mainDrive.gimbalYaw).toBe(0.0123);
    expect(s.mainDrive.gimbalPitch).toBe(-0.0123);
    expect(s.mainDrive.heat).toBe(7.78);
    expect(s.mainThrottle).toBe(0.1235);
  });

  it('thrusters are fresh copies with throttle at 3 dp (live object untouched)', () => {
    const room = makeRoom();
    const ship = room.ships.alpha;
    const key = Object.keys(ship.body.thrusters)[0];
    ship.body.thrusters[key].throttle = 0.123456;
    const wire = room.serializeShip(ship).thrusters;
    expect(wire).not.toBe(ship.body.thrusters);
    expect(wire[key]).not.toBe(ship.body.thrusters[key]);
    expect(wire[key].throttle).toBe(0.123);
    expect(ship.body.thrusters[key].throttle).toBe(0.123456);
  });

  it('shields.hp at 2 dp', () => {
    const room = makeRoom();
    const ship = room.ships.alpha;
    ship.shields.hp.fore = 123.4567;
    const hp = room.serializeShip(ship).shields.hp;
    expect(hp.fore).toBe(123.46);
  });

  it('powerMap.reactorPorts and coolantPorts survive JSON round-trip and delta updates on tile rotation', () => {
    const room = makeRoom();
    const ship = room.ships.alpha;
    const serialized = JSON.parse(JSON.stringify(room.serializeShip(ship)));

    expect(serialized.powerMap.reactorPorts['2,3']).toEqual({ N: true, E: false, S: true, W: true });
    expect(serialized.powerMap.coolantPorts['2,10']).toEqual({ N: false, E: true, S: true, W: false });

    const encoder = createSnapshotDeltaEncoder();
    const snap1 = room.getSnapshot({ drainEvents: false });
    const enc1 = encoder.encode(snap1);
    const msg1 = JSON.parse(enc1.getFullJson());
    expect(msg1.snapshot.ships.alpha.powerMap.reactorPorts['2,3']).toEqual({ N: true, E: false, S: true, W: true });

    // Unchanged tick omits ships.alpha.powerMap
    const snapSame = room.getSnapshot({ drainEvents: false });
    const msgSame = JSON.parse(encoder.encode(snapSame).deltaJson);
    expect(msgSame.unchanged).toContain('ships.alpha.powerMap');

    // Rotate tile (1, 3) (T1 -> T3, removing S port) directly North of reactor (2,3) -> reactorPorts['2,3'].N flips to false
    ship.grid.rotateTile(1, 3);
    ship.grid.rotateTile(1, 3);
    room.step(DT);
    const snap2 = room.getSnapshot({ drainEvents: false });
    const msg2 = JSON.parse(encoder.encode(snap2).deltaJson);
    expect(msg2.unchanged).not.toContain('ships.alpha.powerMap');
    expect(msg2.snapshot.ships.alpha.powerMap.reactorPorts['2,3']).toEqual({ N: false, E: false, S: true, W: true });
  });
});
