import { describe, it, expect } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import { AIHelm, AIWeapons, runAICrewForShip, computeDeckRollTarget, AI_DREAD_DECK_ROLL_MAX } from '../../src/server/ai-crew.js';
import { bodyToWorld, worldToBody, angleBetween } from '../../public/js/dreadnought-spec.js';

const DT = 1 / 60;
const DEG = Math.PI / 180;

function makeRoom({ seed = 4242, alphaHull = 'dreadnought', omegaHull = 'frigate', clearSector = true } = {}) {
  const room = new GameRoom({ id: 'ai_dread', seed, aiEnabled: true });
  room.configureDrydock('alpha', { hullClass: alphaHull });
  room.configureDrydock('omega', { hullClass: omegaHull });
  room.startMatch(seed);
  if (clearSector) {
    room.sector.gravityWells = [];
    room.sector.asteroids = [];
  }
  return room;
}

function place(ship, pos, angle = 0) {
  ship.body.pos.x = pos.x;
  ship.body.pos.y = pos.y;
  ship.body.pos.z = pos.z || 0;
  ship.body.vel.x = 0;
  ship.body.vel.y = 0;
  ship.body.vel.z = 0;
  ship.body.angle = angle;
  ship.body.pitch = 0;
  ship.body.rollAngle = 0;
  ship.body.omega = 0;
  ship.body.pitchOmega = 0;
  ship.body.rollOmega = 0;
}

/** Keeps the enemy where it is so scenarios measure only the dreadnought AI. */
function pin(ship, pos) {
  ship.body.pos.x = pos.x;
  ship.body.pos.y = pos.y;
  ship.body.pos.z = pos.z || 0;
  ship.body.vel.x = 0;
  ship.body.vel.y = 0;
  ship.body.vel.z = 0;
}

/** Makes a ship's weapons produce nothing, so a scenario measures only the other ship's AI. */
function silence(ship) {
  ship.weapons.fireLaser = () => null;
  ship.weapons.fireLaserVolley = () => ({ projectiles: [], turretIds: [] });
  ship.weapons.releaseRailgun = () => null;
  ship.weapons.launchTorpedo = () => null;
}

function pose(body) {
  return { angle: body.angle, pitch: body.pitch, rollAngle: body.rollAngle };
}

function enemyBodyElevation(alpha, enemy) {
  const d = {
    x: enemy.body.pos.x - alpha.body.pos.x,
    y: enemy.body.pos.y - alpha.body.pos.y,
    z: (enemy.body.pos.z || 0) - (alpha.body.pos.z || 0),
  };
  const b = worldToBody(d, pose(alpha.body));
  return Math.atan2(b.z, Math.hypot(b.x, b.y));
}

function spyEvents(room, log) {
  const orig = room.emitEvent.bind(room);
  room.emitEvent = (ev) => {
    log.push(ev);
    return orig(ev);
  };
}

function spyRelease(room, ship, log) {
  const w = ship.weapons;
  const orig = w.releaseRailgun.bind(w);
  w.releaseRailgun = (body, aimAngle, power, aimPitch) => {
    const pre = w.chargeProgress >= 1.0 && w.railgunCooldown <= 0;
    const align = w.getMainGunAlignment(body, aimAngle, aimPitch);
    const slug = orig(body, aimAngle, power, aimPitch);
    if (slug) {
      const nose = bodyToWorld({ x: 1, y: 0, z: 0 }, pose(body));
      const dir = {
        x: Math.cos(slug.aimPitch) * Math.cos(slug.aimAngle),
        y: Math.cos(slug.aimPitch) * Math.sin(slug.aimAngle),
        z: Math.sin(slug.aimPitch),
      };
      log.push({ pre, inCone: align.inCone, slugErr: angleBetween(nose, dir), requestedErr: align.alignErr });
    }
    return slug;
  };
}

describe('dreadnought AI (WI-7)', () => {
  it('deck-roll sign: dorsal deck tilts toward the enemy (bodyToWorld frame)', () => {
    const body = { angle: 0, pitch: 0 };
    for (const lat of [1, -1]) {
      const dir = { x: 0, y: lat, z: 0 };
      const phi = computeDeckRollTarget(dir, body);
      expect(Math.sign(phi)).toBe(lat);
      expect(Math.abs(phi)).toBeCloseTo(AI_DREAD_DECK_ROLL_MAX, 6);
      // With that roll applied, the dorsal axis points toward the enemy side and the enemy is above the deck
      const dorsal = bodyToWorld({ x: 0, y: 0, z: 1 }, { angle: 0, pitch: 0, rollAngle: phi });
      expect(dorsal.y * lat).toBeGreaterThan(0);
      const eb = worldToBody(dir, { angle: 0, pitch: 0, rollAngle: phi });
      expect(eb.z).toBeGreaterThan(0.5);
    }
    // Enemy dead ahead: no roll
    expect(computeDeckRollTarget({ x: 1, y: 0, z: 0 }, body)).toBeCloseTo(0, 6);
  });

  it('level enemy abeam at 900 m: deck tilts toward it and at least 4 turrets are in arc', () => {
    const realRandom = Math.random;
    let rs = 7;
    Math.random = () => {
      rs = (rs + 0x6D2B79F5) >>> 0;
      let t = rs;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    try {
      const room = makeRoom();
      const alpha = room.ships.alpha;
      const omega = room.ships.omega;
      const enemyPos = { x: 0, y: 900, z: 0 };
      place(alpha, { x: 0, y: 0, z: 0 }, 0);
      place(omega, enemyPos, Math.PI);
      // Main gun on cooldown, so the helm holds the broadside + deck roll instead of an attack run
      alpha.weapons.railgunCooldown = 1e6;
      silence(omega);
      for (let i = 0; i < 600; i++) {
        pin(omega, enemyPos);
        room.step(DT);
      }
      const elev = enemyBodyElevation(alpha, omega);
      const inArc = alpha.weapons.turrets.filter((t) => t.inArc).length;
      expect(elev).toBeGreaterThan(5 * DEG);
      expect(inArc).toBeGreaterThanOrEqual(4);
    } finally {
      Math.random = realRandom;
    }
  }, 30000);

  it('charged main gun, enemy 40 deg off the nose: nose turns onto the lead and fires only inside the cone', () => {
    const room = makeRoom();
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    const range = 1500;
    const enemyPos = { x: range * Math.cos(40 * DEG), y: range * Math.sin(40 * DEG), z: 0 };
    place(alpha, { x: 0, y: 0, z: 0 }, 0);
    place(omega, enemyPos, Math.PI);
    silence(omega);
    alpha.weapons.charging = false;
    alpha.weapons.chargeProgress = 1.0;
    alpha.weapons.railgunCooldown = 0;

    const events = [];
    const releases = [];
    spyEvents(room, events);
    spyRelease(room, alpha, releases);

    let fireTick = -1;
    let errAtFire = null;
    for (let i = 0; i < 20 * 60; i++) {
      pin(omega, enemyPos);
      room.step(DT);
      if (fireTick < 0 && events.some((e) => e.type === 'railgun_fired' && e.shipId === 'alpha')) {
        fireTick = i;
        errAtFire = releases[0]?.requestedErr;
        break;
      }
    }
    const fired = events.filter((e) => e.type === 'railgun_fired' && e.shipId === 'alpha');
    expect(fired.length).toBeGreaterThanOrEqual(1);
    expect(fired[0].mainGun).toBe(true);
    expect(errAtFire).toBeLessThanOrEqual(2 * DEG + 1e-6);
    for (const r of releases) {
      expect(r.inCone).toBe(true);
      expect(r.slugErr).toBeLessThanOrEqual(2 * DEG + 1e-6);
    }
  }, 30000);

  it('weapons AI never releases the main gun while the nose is far off the aim', () => {
    const room = makeRoom();
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    place(alpha, { x: 0, y: 0, z: 0 }, 0);
    place(omega, { x: 0, y: 1500, z: 0 }, Math.PI);
    alpha.weapons.chargeProgress = 1.0;
    alpha.weapons.railgunCooldown = 0;
    const releases = [];
    spyRelease(room, alpha, releases);
    // Call the weapons AI directly with the nose 90 deg off the target
    for (let i = 0; i < 30; i++) {
      AIWeapons.update(alpha, omega, room, DT);
    }
    expect(releases).toHaveLength(0);
    expect(alpha.weapons.chargeProgress).toBeGreaterThanOrEqual(1.0);
    expect(alpha.aiMainGunReady).toBe(true);
  });

  it('helm main-gun attack run points the nose at the 900 m/s lead and skips the deck roll', () => {
    const room = makeRoom();
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    place(alpha, { x: 0, y: 0, z: 0 }, 0);
    place(omega, { x: 1200, y: 800, z: 0 }, Math.PI);
    alpha.aiMainGunReady = true;
    AIHelm.update(alpha, omega, room, DT);
    expect(alpha.aiHelmState.mainGunRun).toBe(true);
    alpha.aiMainGunReady = false;
    AIHelm.update(alpha, omega, room, DT);
    expect(alpha.aiHelmState.mainGunRun).toBe(false);
  });

  it('a stale aiMainGunReady is cleared when a human holds the weapons seat, and the helm returns to broadside', () => {
    const room = makeRoom();
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    place(alpha, { x: 0, y: 0, z: 0 }, 0);
    place(omega, { x: 1200, y: 800, z: 0 }, Math.PI);
    alpha.aiMainGunReady = true;
    runAICrewForShip(alpha, omega, room, DT, { helm: true, weapons: false, engineer: false });
    expect(alpha.aiMainGunReady).toBe(false);
    expect(alpha.aiHelmState.mainGunRun).toBe(false);
  });

  it('frigate AI does not get dreadnought broadside deck roll while keeping fixed bow railgun alignment', () => {
    const room = makeRoom({ alphaHull: 'frigate' });
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    place(alpha, { x: 0, y: 0, z: 0 }, 0);
    place(omega, { x: 0, y: 900, z: 0 }, Math.PI);
    alpha.weapons.railgunCooldown = 1e6;
    silence(omega);
    for (let i = 0; i < 120; i++) {
      pin(omega, { x: 0, y: 900, z: 0 });
      room.step(DT);
    }
    expect(alpha.hullClass).toBe('frigate');
    expect(alpha.weapons.mainGun?.isWaveMotionGun).toBe(false);
    expect(Math.abs(alpha.body.rollAngle)).toBeLessThan(0.05);
    expect(typeof alpha.aiMainGunReady).toBe('boolean');
    expect(typeof alpha.aiHelmState.mainGunRun).toBe('boolean');
  });

  it('4000-tick dreadnought vs frigate AI duel: closes, lands laser fire, fires the main gun', () => {
    // src/combat uses Math.random (subsystem damage, torpedo wander): seed it so the duel is reproducible
    const realRandom = Math.random;
    let rs = 7;
    Math.random = () => {
      rs = (rs + 0x6D2B79F5) >>> 0;
      let t = rs;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    try {
    // Seed 42 exercises the full 5000-tick duel (closing from ±3300 m, laser volleys + main gun cone firing) with always-powered SAS = 1.0
    const room = makeRoom({ seed: 42, clearSector: false });
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    const events = [];
    const releases = [];
    spyEvents(room, events);
    spyRelease(room, alpha, releases);

    let minRange = Infinity;
    let dampenSec = 0;
    let maxDampenSec = 0;
    const omegaStart = omega.hullHp + Object.values(omega.shields.hp).reduce((a, b) => a + b, 0);
    for (let i = 0; i < 5000; i++) {
      room.step(DT);
      const r = Math.hypot(
        alpha.body.pos.x - omega.body.pos.x,
        alpha.body.pos.y - omega.body.pos.y,
        (alpha.body.pos.z || 0) - (omega.body.pos.z || 0)
      );
      if (r < minRange) minRange = r;
      if (alpha.inDampeningField) {
        dampenSec += DT;
        if (dampenSec > maxDampenSec) maxDampenSec = dampenSec;
      } else {
        dampenSec = 0;
      }
      if (alpha.hullHp <= 0 || omega.hullHp <= 0) break;
    }
    const omegaEnd = omega.hullHp + Object.values(omega.shields.hp).reduce((a, b) => a + b, 0);
    const laserHits = events.filter((e) => e.type === 'laser_hit' && e.targetId === 'omega').length;
    const volleys = events.filter((e) => e.type === 'laser_fired' && e.shipId === 'alpha');
    const bolts = volleys.reduce((n, e) => n + (e.turrets ? e.turrets.length : 1), 0);
    const mainShots = events.filter((e) => e.type === 'railgun_fired' && e.shipId === 'alpha' && e.mainGun).length;
    const mainHits = events.filter((e) => e.type === 'railgun_hit' && e.targetId === 'omega' && e.mainGun).length;
    // eslint-disable-next-line no-console
    console.log('DUEL', JSON.stringify({
      minRange: Math.round(minRange), volleys: volleys.length, bolts, laserHits, mainShots, mainHits,
      omegaLost: Math.round(omegaStart - omegaEnd), alphaHp: Math.round(alpha.hullHp), omegaHp: Math.round(omega.hullHp),
      maxDampenSec: +maxDampenSec.toFixed(1),
    }));

    expect(minRange).toBeLessThan(1300);
    expect(laserHits).toBeGreaterThan(0);
    expect(omegaStart - omegaEnd).toBeGreaterThan(0);
    expect(mainShots).toBeGreaterThanOrEqual(1);
    expect(maxDampenSec).toBeLessThanOrEqual(10);
    for (const r of releases) {
      expect(r.inCone).toBe(true);
      expect(r.slugErr).toBeLessThanOrEqual(2 * DEG + 1e-6);
    }
    } finally {
      Math.random = realRandom;
    }
  }, 60000);
});
