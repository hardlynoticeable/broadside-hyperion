import { describe, it, expect } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import { createSnapshotDeltaEncoder } from '../../src/server/snapshot-delta.js';

const DT = 1 / 60;

// Captured from the frigate serializeShip output before the dreadnought integration (WI-6).
// `activeOrders`, `flakBurstRadius`, `railgunMaxRange`, and `autoDodge` were added later for every hull
// by separate gunnery / RCS evasion work (not by the dreadnought feature), so they are part of the frigate's baseline key set.
const FRIGATE_SHIP_KEYS = {
  top: ["alliance","angle","armor","autoDodge","autoOrientMode","bridgeCombos","claxxonStation","dampeningFactor","designatedTargetId","destroyed","drones","externalViewsOnline","grid","hullClass","hullHp","hyperspace","id","inDampeningField","inNebula","ionScrambleAlert","ionSurgeWarning","leadTarget","mainDrive","mainGunAlignRequest","mainThrottle","maxHullHp","modules","name","omega","pitch","pitchOmega","pos","powerMap","reactorCooled","reactorMeltdown","resolvedHelmTargetId","resolvedHelmTargetMode","resupply","rollAngle","rollOmega","rollState","sasActive","sensorsOnline","shields","stopRollActive","targetAvailable","team","thermal","thrusters","turnAndBurn","turretAngle","turretPitch","vel","visibleHostileIds","weapons","weaponsOnline","wormhole"],
  weapons: ["activeOrders","aimPitch","chargeProgress","charging","cooldown","flakBurstRadius","flakCooldown","flakEffectiveness","flakHealth","flakOnline","hasLasers","heat","laserHealth","laserMaxRange","magazine","mainGun","maxHeat","maxMagazine","overheated","pdcs","railgunAngle","railgunCooldown","railgunHealth","railgunHeat","railgunJammed","railgunLocalAngle","railgunLocalPitch","railgunMaxRange","railgunOverheated","railgunPitch","railgunSlewRate","railgunTargetAngle","railgunTargetPitch","stabilizerHealth","stabilizerPower","stabilizerPowered","targetedSubsystem","torpedoConeHalfAngle","torpedoCooldown","torpedoHealth","torpedoHeat","torpedoOverheated","torpedoType","turretPitch","turrets"],
};

function makeRoom({ alphaHull = 'dreadnought', omegaHull = 'frigate', seed = 4242 } = {}) {
  const room = new GameRoom({ id: 'dn_room', seed, aiEnabled: false });
  room.configureDrydock('alpha', { hullClass: alphaHull });
  room.configureDrydock('omega', { hullClass: omegaHull });
  room.startMatch(seed);
  room.sector.gravityWells = [];
  room.sector.asteroids = [];
  room.addPlayer('w', 'Gunner', { team: 'alpha', station: 'weapons' });
  room.addPlayer('h', 'Pilot', { team: 'alpha', station: 'helm' });
  room.addPlayer('e', 'Eng', { team: 'alpha', station: 'engineer' });
  room.addPlayer('s', 'Spec');
  return room;
}

function place(room, alphaPos, enemyPos) {
  const a = room.ships.alpha;
  a.body.pos.x = alphaPos.x; a.body.pos.y = alphaPos.y; a.body.pos.z = alphaPos.z;
  a.body.angle = 0; a.body.pitch = 0; a.body.rollAngle = 0;
  a.body.vel.x = 0; a.body.vel.y = 0; a.body.vel.z = 0;
  const o = room.ships.omega;
  o.body.pos.x = enemyPos.x; o.body.pos.y = enemyPos.y; o.body.pos.z = enemyPos.z;
  o.body.vel.x = 0; o.body.vel.y = 0; o.body.vel.z = 0;
}

function aimAt(room, from, to) {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
  return { aimAngle: Math.atan2(dy, dx), aimPitch: Math.atan2(dz, Math.hypot(dx, dy)) };
}

function run(room, seconds, collect) {
  const ticks = Math.round(seconds / DT);
  for (let i = 0; i < ticks; i++) {
    room.step(DT);
    const snap = room.getSnapshot();
    if (collect) collect(snap);
  }
}

describe('dreadnought integration (WI-6)', () => {
  it('dreadnought exposes 5 turrets and WMG; frigate exposes 4 turrets, +/-9 deg fixed railgun (waveMotion: false), 1600m lasers, and 45 deg torpedo cone', () => {
    const room = makeRoom();
    const dn = room.getSnapshot().ships.alpha;
    expect(dn.weapons.turrets).toHaveLength(5);
    expect(dn.weapons.laserMaxRange).toBe(1800);
    expect(dn.weapons.mainGun.fixed).toBe(true);
    expect(dn.weapons.mainGun.waveMotion).toBe(true);
    expect(dn.weapons.mainGun.coneRad).toBeGreaterThan(0);
    expect(typeof dn.weapons.mainGun.alignErr).toBe('number');
    expect(dn.mainGunAlignRequest).toBe(0);

    const fr = room.getSnapshot().ships.omega;
    expect(fr.weapons.turrets).toHaveLength(4);
    expect(fr.weapons.laserMaxRange).toBe(1600);
    expect(fr.weapons.torpedoConeHalfAngle).toBeCloseTo((45 * Math.PI) / 180, 3);
    expect(fr.weapons.mainGun).toEqual(expect.objectContaining({
      fixed: true,
      waveMotion: false,
    }));
    expect(fr.weapons.mainGun.coneRad).toBeCloseTo((9 * Math.PI) / 180, 3);
    expect(fr.mainGunAlignRequest).toBe(0);
    expect(Object.keys(fr).sort()).toEqual(FRIGATE_SHIP_KEYS.top);
    expect(Object.keys(fr.weapons).sort()).toEqual(FRIGATE_SHIP_KEYS.weapons);
  });

  it('abeam enemy above the deck: multi-bolt volleys with one laser_fired each', () => {
    const room = makeRoom();
    const from = { x: 0, y: 0, z: 0 };
    const to = { x: 0, y: 500, z: 400 };
    place(room, from, to);
    const aim = aimAt(room, from, to);
    room.handleClientMessage('w', { type: 'weapons_input', ...aim, fireLaser: true });
    const fired = [];
    let boltsSeen = 0;
    run(room, 3, (snap) => {
      for (const ev of snap.events) if (ev.type === 'laser_fired' && ev.shipId === 'alpha') fired.push(ev);
    });
    expect(fired.length).toBeGreaterThan(0);
    const multi = fired.filter((ev) => ev.turrets && ev.turrets.length >= 2);
    expect(multi.length).toBeGreaterThan(0);
    for (const ev of fired) {
      expect(Array.isArray(ev.turrets)).toBe(true);
      expect(ev.turrets[0]).toEqual(expect.objectContaining({ id: expect.any(String), pos: expect.any(Object) }));
      boltsSeen += ev.turrets.length;
    }
    expect(boltsSeen).toBeGreaterThan(fired.length);
  });

  it('enemy below the deck plane: no bolts and no laser_fired', () => {
    const room = makeRoom();
    const from = { x: 0, y: 0, z: 0 };
    const to = { x: 0, y: 500, z: -400 };
    place(room, from, to);
    const aim = aimAt(room, from, to);
    room.handleClientMessage('w', { type: 'weapons_input', ...aim, fireLaser: true });
    let fired = 0;
    run(room, 3, (snap) => {
      for (const ev of snap.events) if (ev.type === 'laser_fired' && ev.shipId === 'alpha') fired++;
    });
    expect(fired).toBe(0);
    expect(room.projectiles.filter((p) => p.type === 'laser' && p.shooterId === 'alpha')).toHaveLength(0);
  });

  it('human main-gun charge and release carries mainGun on slug and event', () => {
    const room = makeRoom();
    place(room, { x: 0, y: 0, z: 0 }, { x: 4000, y: 4000, z: 0 });
    room.handleClientMessage('w', { type: 'weapons_input', aimAngle: 0, aimPitch: 0, startRailgunCharge: true });
    run(room, 6);
    const snapCharged = room.getSnapshot().ships.alpha;
    expect(snapCharged.weapons.chargeProgress).toBeGreaterThanOrEqual(1.0);
    const power = room.ships.alpha.powerMap.weapons_railgun;
    room.handleClientMessage('w', { type: 'weapons_input', releaseRailgun: true });
    const slug = room.projectiles.find((p) => p.type === 'railgun' && p.mainGun);
    expect(slug).toBeTruthy();
    expect(slug.damage).toBeCloseTo(1750 * power, 3);
    const ev = room.getSnapshot().events.find((e) => e.type === 'railgun_fired');
    expect(ev.mainGun).toBe(true);
    const wire = room.getSnapshot().projectiles.find((p) => p.id === slug.id);
    expect(wire.mainGun).toBe(true);
  });

  function slugOffNose(room, offDeg, hull = 'dreadnought') {
    place(room, { x: 0, y: 0, z: 0 }, { x: 4000, y: 4000, z: 0 });
    const aim = (offDeg * Math.PI) / 180;
    room.handleClientMessage('w', { type: 'weapons_input', aimAngle: aim, aimPitch: 0, startRailgunCharge: true });
    run(room, 6);
    room.handleClientMessage('w', { type: 'weapons_input', aimAngle: aim, aimPitch: 0, releaseRailgun: true });
    const slug = room.projectiles.find((p) => p.type === 'railgun' && p.shooterId === 'alpha');
    const ev = room.getSnapshot().events.find((e) => e.type === 'railgun_fired');
    return { slug, ev };
  }

  it('human main gun honours the gunner aim inside the cone and clamps to 2 deg outside it', () => {
    const DEG = Math.PI / 180;
    const near = slugOffNose(makeRoom(), 1.5);
    expect(near.slug.aimAngle / DEG).toBeCloseTo(1.5, 2);
    expect(near.ev.railgunAngle / DEG).toBeCloseTo(1.5, 2);

    const far = slugOffNose(makeRoom(), 10);
    expect(far.slug.aimAngle / DEG).toBeCloseTo(2.0, 2);
    expect(far.ev.railgunAngle / DEG).toBeCloseTo(2.0, 2);
  });

  it('frigate railgun release clamps to +/-9 deg cone without mainGun flag', () => {
    const DEG = Math.PI / 180;
    const room = makeRoom({ alphaHull: 'frigate' });
    const { slug, ev } = slugOffNose(room, 15);
    expect(slug).toBeTruthy();
    expect(slug.mainGun).toBeUndefined();
    expect(ev.mainGun).toBeUndefined();
    expect(slug.aimAngle / DEG).toBeCloseTo(9.0, 2);
    expect(ev.railgunAngle / DEG).toBeCloseTo(9.0, 2);
  });

  it('requestBowAlign carries the aim and refreshes it; stale aim is measured against the lead target', () => {
    const room = makeRoom();
    place(room, { x: 0, y: 0, z: 0 }, { x: 4000, y: 0, z: 0 });
    room.handleClientMessage('w', { type: 'weapons_input', requestBowAlign: true, aimAngle: 0.4, aimPitch: 0.1 });
    const ship = room.ships.alpha;
    expect(ship.weaponsInput.aimAngle).toBeCloseTo(0.4, 9);
    expect(ship._aimAge).toBe(0);
    // Fresh aim 0.4 rad off the nose
    expect(room.getSnapshot().ships.alpha.weapons.mainGun.alignErr).toBeGreaterThan(0.3);
    // One tick so the server computes ship.leadTarget (the stale-aim fallback uses it)
    room.step(DT);
    expect(ship.leadTarget).toBeTruthy();
    // Stale aim: alignErr is against the lead on a stationary enemy dead ahead, so about 0
    ship._aimAge = 5;
    expect(room.getSnapshot().ships.alpha.weapons.mainGun.alignErr).toBeLessThan(0.01);
  });

  it('stale-aim alignErr never locates an enemy that cannot be targeted (jumping)', () => {
    const room = makeRoom();
    place(room, { x: 0, y: 0, z: 0 }, { x: 4000, y: 0, z: 0 });
    room.handleClientMessage('w', { type: 'weapons_input', requestBowAlign: true, aimAngle: 0.4, aimPitch: 0 });
    const ship = room.ships.alpha;
    // Enemy dead ahead of the bow but intangible (hyperspace jump): no lead target exists.
    room.ships.omega.hyperspace.state = 'jumping';
    room.step(DT);
    expect(ship.leadTarget).toBeNull();
    ship._aimAge = 5;
    const mg = room.getSnapshot().ships.alpha.weapons.mainGun;
    // Measured against the stale 0.4 rad aim, not against the hidden enemy (which would read ~0)
    expect(mg.alignErr).toBeGreaterThan(0.3);
    expect(mg.inCone).toBe(false);
  });

  it('railgun_hit carries mainGun for main-gun slugs', () => {
    const room = makeRoom();
    place(room, { x: -2000, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    room.projectiles.push({
      id: 'mg_test', type: 'railgun', mainGun: true, shooterId: 'alpha',
      pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, damage: 1750, radius: 9, lifetime: 5,
    });
    let hit = null;
    run(room, 0.2, (snap) => {
      const h = snap.events.find((e) => e.type === 'railgun_hit');
      if (h) hit = h;
    });
    expect(hit).toBeTruthy();
    expect(hit.mainGun).toBe(true);
  });

  it('requestBowAlign: weapons only, counts down for dreadnought and frigate, absent for non-mainGun hull', () => {
    const room = makeRoom();
    expect(room.handleClientMessage('h', { type: 'weapons_input', requestBowAlign: true })).toBe(false);
    expect(room.handleClientMessage('e', { type: 'weapons_input', requestBowAlign: true })).toBe(false);
    expect(room.handleClientMessage('s', { type: 'weapons_input', requestBowAlign: true })).toBe(false);
    expect(room.getSnapshot().ships.alpha.mainGunAlignRequest).toBe(0);

    room.handleClientMessage('w', { type: 'weapons_input', requestBowAlign: true });
    expect(room.getSnapshot().ships.alpha.mainGunAlignRequest).toBe(5);
    run(room, 2);
    const mid = room.getSnapshot().ships.alpha.mainGunAlignRequest;
    expect(mid).toBeGreaterThan(2.5);
    expect(mid).toBeLessThan(3.5);
    run(room, 4);
    expect(room.getSnapshot().ships.alpha.mainGunAlignRequest).toBe(0);

    const fr = makeRoom({ alphaHull: 'frigate' });
    fr.handleClientMessage('w', { type: 'weapons_input', requestBowAlign: true });
    expect(fr.getSnapshot().ships.alpha.mainGunAlignRequest).toBe(5);
    run(fr, 2);
    expect(fr.getSnapshot().ships.alpha.mainGunAlignRequest).toBeGreaterThan(2.5);
    expect(fr.getSnapshot().ships.alpha.mainGunAlignRequest).toBeLessThan(3.5);

    const genericHull = { mass: 1800, length: 60, width: 28, height: 18, armor: 75, maxHullHp: 1000, maxTorpedoes: 8 };
    const genRoom = makeRoom({ alphaHull: genericHull });
    genRoom.handleClientMessage('w', { type: 'weapons_input', requestBowAlign: true });
    run(genRoom, 0.1);
    expect('mainGunAlignRequest' in genRoom.getSnapshot().ships.alpha).toBe(false);
  });

  it('replay frames carry turret yaw/elev for dreadnought (5) and frigate (4), absent for corvette', () => {
    const room = makeRoom({ alphaHull: 'dreadnought', omegaHull: 'frigate' });
    run(room, 0.2);
    const frame = room.captureReplayFrame();
    expect(frame.ships.alpha.weapons.turrets).toHaveLength(5);
    expect(Object.keys(frame.ships.alpha.weapons.turrets[0]).sort()).toEqual(['elev', 'id', 'yaw']);
    expect(frame.ships.omega.weapons.turrets).toHaveLength(4);
    expect(Object.keys(frame.ships.omega.weapons.turrets[0]).sort()).toEqual(['elev', 'id', 'yaw']);

    const corvRoom = makeRoom({ alphaHull: 'corvette', omegaHull: 'frigate' });
    run(corvRoom, 0.2);
    expect(corvRoom.captureReplayFrame().ships.alpha.weapons.turrets).toBeUndefined();
  });

  it('auto-tracks the enemy with no aim input', () => {
    const room = makeRoom();
    place(room, { x: 0, y: 0, z: 0 }, { x: 0, y: 500, z: 400 });
    const before = room.getSnapshot().ships.alpha.weapons.turrets.map((t) => ({ ...t }));
    run(room, 4);
    const after = room.getSnapshot().ships.alpha.weapons.turrets;
    const f1b = before.find((t) => t.id === 'laser_f1');
    const f1a = after.find((t) => t.id === 'laser_f1');
    expect(Math.abs(f1a.elev - f1b.elev)).toBeGreaterThan(0.2);
    expect(f1a.yaw).toBeGreaterThan(0.5);
    expect(after.some((t) => t.onTarget)).toBe(true);
  });

  it('reports delta size with alpha as dreadnought (informational)', () => {
    const room = new GameRoom({ id: 'dn_delta', seed: 4242 });
    room.configureDrydock('alpha', { hullClass: 'dreadnought' });
    room.startMatch(4242);
    const encoder = createSnapshotDeltaEncoder();
    let bytes = 0;
    let count = 0;
    let fullBytes = 0;
    for (let t = 1; t <= 1000; t++) {
      room.step(DT);
      if (t % 2 !== 0) continue;
      const enc = encoder.encode(room.getSnapshot());
      if (enc.baseSeq !== null && t > 400) {
        bytes += enc.deltaJson.length;
        fullBytes += enc.getFullJson().length;
        count++;
      }
    }
    console.log(`dreadnought-delta: avg delta ${Math.round(bytes / count)} bytes, avg full ${Math.round(fullBytes / count)} bytes (${count} samples)`);
    expect(count).toBeGreaterThan(100);
  }, 60000);
});
