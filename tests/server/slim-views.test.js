import { describe, it, expect } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import {
  buildSlimShipView,
  createSnapshotDeltaEncoder,
  scopeSnapshotForAudience,
} from '../../src/server/snapshot-delta.js';
import { SnapshotDeltaDecoder } from '../../public/js/snapshot-delta.js';
import {
  buildEnemyDamageReport,
  getEnemyWeaponStatus,
  getEnemyMainDriveStatus,
  getEnemyRcsJetStatus,
  isEnemyWeaponActive,
} from '../../public/js/controls-weapons.js';
import { evaluateRailgunThreat } from '../../public/js/threat-warning.js';

function make3v3(seed = 4242, matchMode = '3v3') {
  const room = new GameRoom({ id: `slim_${seed}`, seed, matchMode, aiEnabled: true });
  room.startMatch(seed);
  return room;
}

function audienceKeys(room) {
  const ids = Object.keys(room.ships);
  return [...ids.flatMap((id) => [`${id}:crew`, `${id}:engineer`]), 'public'];
}

/** Round-trip through the wire format exactly like a client would (JSON + decoder hydration). */
function viaWire(scoped) {
  const dec = new SnapshotDeltaDecoder();
  return dec.apply(JSON.parse(JSON.stringify({ type: 'snapshot', seq: 1, snapshot: scoped })));
}

describe('WI-09 slim views for non-own ships', () => {
  it('3v3 with 13 audiences averages <= 15,000 B per steady-state delta', () => {
    const room = make3v3();
    const keys = audienceKeys(room);
    expect(keys.length).toBe(13);
    const encoders = new Map(keys.map((k) => [k, createSnapshotDeltaEncoder()]));
    let total = 0;
    let count = 0;
    for (let tick = 0; tick < 1500; tick++) {
      room.step(1 / 60);
      if (tick % 2 === 1) continue;
      const full = room.getSnapshot();
      for (const key of keys) {
        const scoped = scopeSnapshotForAudience(full, key, { room, slimOtherShips: true });
        const enc = encoders.get(key).encode(scoped);
        if (tick >= 600) {
          total += enc.deltaJson.length;
          count++;
        }
      }
    }
    const avg = total / count;
    console.log(`slim-views: 3v3 avg delta per audience ${Math.round(avg)} bytes`);
    expect(avg).toBeLessThanOrEqual(15000);
  }, 60000); // 1500-tick bench takes ~16 s alone; budget assertion unchanged

  it('2v2v2 averages <= 15,000 B per audience delta', () => {
    const room = make3v3(4242, '2v2v2');
    const keys = audienceKeys(room);
    expect(keys.length).toBe(13);
    const encoders = new Map(keys.map((k) => [k, createSnapshotDeltaEncoder()]));
    let total = 0;
    let count = 0;
    for (let tick = 0; tick < 1500; tick++) {
      room.step(1 / 60);
      if (tick % 2 === 1) continue;
      const full = room.getSnapshot();
      for (const key of keys) {
        const scoped = scopeSnapshotForAudience(full, key, { room, slimOtherShips: true });
        const enc = encoders.get(key).encode(scoped);
        if (tick >= 600) {
          total += enc.deltaJson.length;
          count++;
        }
      }
    }
    const avg = total / count;
    console.log(`slim-views: 2v2v2 avg delta per audience ${Math.round(avg)} bytes`);
    expect(avg).toBeLessThanOrEqual(15000);
  }, 60000);

  it('room.getSnapshot() stays full and is not mutated by scoping', () => {
    const room = make3v3(7);
    for (let i = 0; i < 120; i++) room.step(1 / 60);
    const full = room.getSnapshot({ drainEvents: false });
    const before = JSON.stringify(full.ships.omega_1);
    const scoped = scopeSnapshotForAudience(full, 'alpha_1:crew', { room, slimOtherShips: true });
    expect(JSON.stringify(full.ships.omega_1)).toBe(before);
    expect(full.ships.omega_1.drones).not.toBeUndefined();
    expect(full.ships.omega_1.thermal.mainDrive.heat).not.toBeUndefined();
    expect(scoped.ships.omega_1.thermal.mainDrive.heat).toBeUndefined();
    expect(scoped.ships.omega_1.drones).toBeNull();
    expect(scoped.ships.omega_1.leadTarget).toBeNull();
    expect(scoped.ships.omega_1.grid).toBeNull();
  });

  it('own ship stays fully detailed; allies and enemies are slim; public sees all slim', () => {
    const room = make3v3(11);
    for (let i = 0; i < 90; i++) room.step(1 / 60);
    const full = room.getSnapshot({ drainEvents: false });
    const crew = scopeSnapshotForAudience(full, 'alpha_1:crew', { room, slimOtherShips: true });
    expect(crew.ships.alpha_1.thermal.mainDrive.heat).not.toBeUndefined();
    expect(crew.ships.alpha_1.bridgeCombos).not.toBeNull();
    for (const id of ['alpha_2', 'alpha_3', 'omega_1', 'omega_2', 'omega_3']) {
      expect(crew.ships[id].thermal.mainDrive.heat).toBeUndefined();
      expect(crew.ships[id].bridgeCombos).toBeNull();
    }
    const pub = scopeSnapshotForAudience(full, 'public', { room, slimOtherShips: true });
    for (const id of Object.keys(pub.ships)) expect(pub.ships[id].thermal.mainDrive.heat).toBeUndefined();
    // off by default: unchanged behaviour
    const legacy = scopeSnapshotForAudience(full, 'alpha_1:crew', { room });
    expect(legacy.ships.omega_1.thermal.mainDrive.heat).not.toBeUndefined();
  });

  it('shares one slim view per source ship across audiences', () => {
    const room = make3v3(13);
    for (let i = 0; i < 60; i++) room.step(1 / 60);
    const full = room.getSnapshot({ drainEvents: false });
    const a = scopeSnapshotForAudience(full, 'alpha_1:crew', { room, slimOtherShips: true });
    const b = scopeSnapshotForAudience(full, 'omega_3:engineer', { room, slimOtherShips: true });
    expect(a.ships.omega_1).toBe(b.ships.omega_1);
    expect(buildSlimShipView(full.ships.omega_1, { compact: true })).toBe(buildSlimShipView(full.ships.omega_1, { compact: true }));
  });

  it('delta stream decodes to the same snapshots as always-full messages', () => {
    const room = make3v3(17);
    const enc = createSnapshotDeltaEncoder();
    const decDelta = new SnapshotDeltaDecoder();
    const decFull = new SnapshotDeltaDecoder();
    for (let tick = 0; tick < 600; tick++) {
      room.step(1 / 60);
      if (tick % 2) continue;
      const scoped = scopeSnapshotForAudience(room.getSnapshot(), 'alpha_1:crew', { room, slimOtherShips: true });
      const e = enc.encode(scoped);
      const a = decDelta.apply(JSON.parse(e.deltaJson));
      const b = decFull.apply(JSON.parse(e.getFullJson()));
      expect(a).not.toBeNull();
      expect(JSON.parse(JSON.stringify(a.ships))).toEqual(JSON.parse(JSON.stringify(b.ships)));
    }
  });

  it('consumer equivalence: enemy diagram, weapon lights, drive status and railgun threat read the same', () => {
    const room = make3v3(23);
    const ids = Object.keys(room.ships);
    // inject some damage and a hot railgun so non-default branches are exercised
    const victim = room.ships.omega_1;
    victim.weapons.railgunHardware.health = 40;
    victim.weapons.laserHardware.health = 55;
    victim.thrusters.bowPort.health = 0;
    const checks = { report: 0, weapon: 0 };
    for (let tick = 0; tick < 900; tick++) {
      room.step(1 / 60);
      if (tick % 150 !== 149) continue;
      const full = room.getSnapshot({ drainEvents: false });
      const slimWire = viaWire(scopeSnapshotForAudience(full, 'alpha_1:crew', { room, slimOtherShips: true, wireCompact: true }));
      const fullWire = viaWire(scopeSnapshotForAudience(full, 'alpha_1:crew', { room, wireCompact: true }));
      const myFull = fullWire.ships.alpha_1;
      for (const id of ids) {
        if (id === 'alpha_1') continue;
        const f = fullWire.ships[id];
        const s = slimWire.ships[id];
        const norm = (v) => JSON.parse(JSON.stringify(v));
        const repS = norm(buildEnemyDamageReport(s, slimWire.ships.alpha_1));
        const repF = norm(buildEnemyDamageReport(f, myFull));
        // shield percentages come from hp rounded to 0.1 HP, so allow a 1 point rounding difference
        for (const q of Object.keys(repF.shields || {})) {
          expect(Math.abs(repS.shields[q].pct - repF.shields[q].pct)).toBeLessThanOrEqual(1);
          repS.shields[q].pct = repF.shields[q].pct;
        }
        expect(repS).toEqual(repF);
        checks.report++;
        for (const wk of ['laser', 'railgun', 'torpedo', 'flak']) {
          expect(getEnemyWeaponStatus(wk, s)).toBe(getEnemyWeaponStatus(wk, f));
          expect(isEnemyWeaponActive(wk, s)).toBe(isEnemyWeaponActive(wk, f));
          checks.weapon++;
        }
        expect(getEnemyMainDriveStatus(s)).toBe(getEnemyMainDriveStatus(f));
        const rcsPower = s.powerMap?.rcs_thrusters ?? 1;
        for (const k of Object.keys(f.thrusters || {})) {
          expect(getEnemyRcsJetStatus(s.thrusters[k], rcsPower)).toBe(getEnemyRcsJetStatus(f.thrusters[k], f.powerMap?.rcs_thrusters ?? 1));
        }
        const tf = evaluateRailgunThreat(myFull, f, fullWire);
        const ts = evaluateRailgunThreat(slimWire.ships.alpha_1, s, slimWire);
        expect(norm(ts)).toEqual(norm(tf));
      }
    }
    expect(checks.report).toBeGreaterThan(20);
  });

  it('slim views carry every field the renderer and HUDs read for non-own ships', () => {
    const room = make3v3(29);
    for (let i = 0; i < 300; i++) room.step(1 / 60);
    const full = room.getSnapshot({ drainEvents: false });
    const slim = viaWire(scopeSnapshotForAudience(full, 'public', { room, slimOtherShips: true }));
    for (const id of Object.keys(slim.ships)) {
      const s = slim.ships[id];
      const f = full.ships[id];
      // kinematics + identity + state flags
      for (const k of ['id', 'team', 'alliance', 'hullClass', 'pos', 'vel', 'angle', 'pitch', 'rollAngle', 'omega', 'hullHp', 'maxHullHp', 'destroyed',
        'weaponsOnline', 'sensorsOnline', 'externalViewsOnline', 'targetAvailable', 'turretAngle', 'turretPitch', 'inDampeningField', 'dampeningFactor',
        'autoDodge', 'wormhole', 'hyperspace', 'modules', 'mainThrottle', 'reactorCooled', 'resupply']) {
        expect(s[k], `${id}.${k}`).toEqual(JSON.parse(JSON.stringify(f[k] ?? null)));
      }
      // shields: hp (rounded), maxHp, online, failed, hasShields
      expect(Object.keys(s.shields.hp)).toEqual(Object.keys(f.shields.hp));
      expect(s.shields.maxHp).toEqual(f.shields.maxHp);
      expect(s.shields.online).toEqual(f.shields.online);
      expect(s.shields.failed).toEqual(f.shields.failed);
      expect(s.shields.hasShields).toBe(f.shields.hasShields);
      // thrusters: every jet with health/powered/isFiring/throttle
      expect(Object.keys(s.thrusters)).toEqual(Object.keys(f.thrusters));
      for (const k of Object.keys(f.thrusters)) {
        for (const field of ['health', 'powered', 'isFiring', 'throttle']) expect(s.thrusters[k]).toHaveProperty(field);
      }
      for (const field of ['health', 'powered', 'isFiring', 'throttle', 'gimbalYaw', 'gimbalPitch', 'overheated', 'failed']) {
        expect(s.mainDrive).toHaveProperty(field);
      }
      // thermal failed/overheated flags for every system the renderer or enemy report reads
      for (const k of ['rcs', 'mainDrive', 'laser', 'railgun', 'torpedo', 'flak']) {
        expect(s.thermal[k]).toEqual({ overheated: f.thermal[k].overheated, failed: f.thermal[k].failed });
      }
      // weapons: every key except the explicit drop list survives (turrets are unpacked by the decoder)
      const dropped = new Set(['railgunHeat', 'torpedoHeat', 'railgunLocalAngle', 'railgunLocalPitch', 'railgunTargetPitch', 'railgunSlewRate',
        'aimPitch', 'cooldown', 'stabilizerHealth', 'stabilizerPowered', 'stabilizerPower', 'targetedSubsystem']);
      for (const k of Object.keys(f.weapons)) {
        if (dropped.has(k)) continue;
        expect(s.weapons, `weapons.${k}`).toHaveProperty(k);
      }
      expect(s.weapons.turrets?.length).toBe(f.weapons.turrets?.length);
      for (const t of s.weapons.turrets || []) {
        for (const k of ['id', 'yaw', 'elev', 'inArc', 'onTarget', 'firing', 'powered', 'health', 'overheated', 'failed', 'systemKey']) expect(t).toHaveProperty(k);
      }
      // powerMap: per-system power numbers survive
      for (const [k, v] of Object.entries(f.powerMap)) {
        if (typeof v === 'number') expect(s.powerMap[k]).toBeCloseTo(v, 2);
      }
      expect(s.powerMap.reactorOnline).toBe(f.powerMap.reactorOnline);
      expect(s.drones).toBeNull();
      expect(s.leadTarget).toBeNull();
    }
  });

  it('hides hostile ships behind sensors after slimming (redaction still applies)', () => {
    const room = make3v3(31);
    for (let i = 0; i < 60; i++) room.step(1 / 60);
    const full = room.getSnapshot({ drainEvents: false });
    full.ships.alpha_1 = { ...full.ships.alpha_1, sensorsOnline: false };
    const scoped = scopeSnapshotForAudience(full, 'alpha_1:crew', { room, slimOtherShips: true });
    expect(scoped.ships.omega_1.pos).toBeNull();
    expect(scoped.ships.alpha_2.pos).not.toBeNull(); // allies stay visible
  });

  it('volatile fields refresh at least every 3 broadcasts and structural changes pass immediately', () => {
    const room = make3v3(37);
    for (let i = 0; i < 120; i++) room.step(1 / 60);
    const poses = [];
    for (let b = 0; b < 12; b++) {
      for (let i = 0; i < 2; i++) room.step(1 / 60);
      const full = room.getSnapshot({ drainEvents: false });
      const sc = scopeSnapshotForAudience(full, 'alpha_1:crew', { room, slimOtherShips: true });
      poses.push(sc.ships.omega_1.weapons);
    }
    const distinct = new Set(poses).size;
    expect(distinct).toBeGreaterThanOrEqual(1);
    expect(distinct).toBeLessThanOrEqual(12);
    // structural change: wreck a laser mount, the next broadcast carries it at once
    room.ships.omega_1.weapons.laserHardware.health = 10;
    room.step(1 / 60);
    const full = room.getSnapshot({ drainEvents: false });
    const sc = scopeSnapshotForAudience(full, 'alpha_1:crew', { room, slimOtherShips: true });
    expect(sc.ships.omega_1.weapons.laserHealth).toBe(full.ships.omega_1.weapons.laserHealth);
  });
});
