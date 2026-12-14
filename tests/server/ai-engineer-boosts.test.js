import { describe, it, expect } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import {
  AIHelm,
  AIEngineer,
  selectStrategicEngineerBoosts,
} from '../../src/server/ai-crew.js';

const DT = 1 / 60;
const DEG = Math.PI / 180;

function makeCleanRoom(seed = 500, alphaHull = 'nebulon_b', omegaHull = 'nebulon_b') {
  const room = new GameRoom({ id: `eng_boost_${seed}`, seed, aiEnabled: false });
  room.configureDrydock('alpha', { hullClass: alphaHull });
  room.configureDrydock('omega', { hullClass: omegaHull });
  room.startMatch(seed);
  room.sector.asteroids = [];
  room.sector.asteroidFragments = [];
  room.sector.gravityWells = [];
  room.sector.ionNebulae = [];
  room.sector.munitionsDerelict = null;
  room.projectiles = [];
  return room;
}

function placePair(alpha, omega, dist = 1000, alphaAngle = 0) {
  alpha.body.pos = { x: 0, y: 0, z: 0 };
  alpha.body.vel = { x: 0, y: 0, z: 0 };
  alpha.body.angle = alphaAngle;
  alpha.body.pitch = 0;
  alpha.body.rollAngle = 0;
  alpha.body.rollState = 0;
  omega.body.pos = { x: dist, y: 0, z: 0 };
  omega.body.vel = { x: 0, y: 0, z: 0 };
  omega.body.angle = Math.PI;
  omega.body.pitch = 0;
  omega.body.rollAngle = 0;
  alpha.targetAvailable = true;
  alpha.sensorsOnline = true;
}

function solve(ship) {
  ship.powerMap = ship.grid.solvePowerFlow(ship.hull?.maxReactorPower || ship.grid.defaultReactorCap, 0);
  ship.shields?.updatePower?.(ship.powerMap);
}

describe('selectStrategicEngineerBoosts & AIHelm boosted drive', () => {
  it('keeps 0 boosts while idle/cruising with no tactical triggers on Corvette, Frigate, and Dreadnought', () => {
    for (const hull of ['rocinante', 'nebulon_b', 'yamato']) {
      const room = makeCleanRoom(501, hull, 'nebulon_b');
      const alpha = room.ships.alpha;
      const omega = room.ships.omega;
      // Distant enemy (> 2400m) and no active triggers
      placePair(alpha, omega, 4000, 0);
      expect(selectStrategicEngineerBoosts(alpha, omega, room)).toEqual([]);
      // Also with no enemy
      expect(selectStrategicEngineerBoosts(alpha, null, room)).toEqual([]);
    }
  });

  it('Rule 1: boosts hyperspace during charging and rebooting (urgent 3-boost cap & 0.50 coolant threshold)', () => {
    const room = makeCleanRoom(502, 'nebulon_b', 'nebulon_b');
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    placePair(alpha, omega, 1500, 0);
    alpha.shields.hp.fore = 30;
    alpha.weapons.charging = true;
    alpha.weapons.chargeProgress = 0.2;

    alpha.hyperspace.state = 'charging';
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).toEqual([
      'hyperspace',
      'shields_fore',
      'weapons_railgun',
    ]);

    alpha.hyperspace.state = 'rebooting';
    // Even with reduced urgent coolant >= 0.50, hyperspace still qualifies
    alpha.powerMap.coolantMap.hyperspace = 0.55;
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).toContain('hyperspace');

    // Drops below 0.50 coolant -> excluded
    alpha.powerMap.coolantMap.hyperspace = 0.45;
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).not.toContain('hyperspace');
  });

  it('Rule 2: boosts weapons_flak against inbound torpedoes with 750m/950m hysteresis and port/starboard arc matching on Dreadnought', () => {
    const room = makeCleanRoom(503, 'nebulon_b', 'nebulon_b');
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    placePair(alpha, omega, 4000, 0);

    // Closing torpedo at 700m -> triggers flak boost
    room.projectiles = [{
      id: 't1', type: 'torpedo', shooterId: 'omega',
      pos: { x: 700, y: 0, z: 0 }, vel: { x: -200, y: 0, z: 0 },
    }];
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).toContain('weapons_flak');

    // Receding torpedo at 650m (> 500m) -> does NOT trigger
    room.projectiles = [{
      id: 't2', type: 'torpedo', shooterId: 'omega',
      pos: { x: 650, y: 0, z: 0 }, vel: { x: 200, y: 0, z: 0 },
    }];
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).not.toContain('weapons_flak');

    // Torpedo < 500m even if not closing -> triggers
    room.projectiles = [{
      id: 't3', type: 'torpedo', shooterId: 'omega',
      pos: { x: 450, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 },
    }];
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).toContain('weapons_flak');

    // Hysteresis: at 850m closing, off when unboosted, kept when already boosted
    room.projectiles = [{
      id: 't4', type: 'torpedo', shooterId: 'omega',
      pos: { x: 850, y: 0, z: 0 }, vel: { x: -200, y: 0, z: 0 },
    }];
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).not.toContain('weapons_flak');
    alpha.grid.setSystemBoost('weapons_flak', true);
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).toContain('weapons_flak');

    // Dreadnought dual flak: torpedo on port side (+Y in world when angle=0? Check body frame!)
    const dRoom = makeCleanRoom(504, 'yamato', 'nebulon_b');
    const dread = dRoom.ships.alpha;
    const enemy = dRoom.ships.omega;
    placePair(dread, enemy, 4000, 0);
    // In ship frame at angle=0, +Y is port (or starboard): test which side isTargetInFlakSideArc returns
    const testPos = { x: 0, y: 400, z: 0 };
    const expectPort = dread.weapons.isTargetInFlakSideArc(dread.body, testPos, 'port');
    const expectStbd = dread.weapons.isTargetInFlakSideArc(dread.body, testPos, 'starboard');
    dRoom.projectiles = [{
      id: 'td1', type: 'torpedo', shooterId: 'omega',
      pos: testPos, vel: { x: 0, y: -200, z: 0 },
    }];
    const dreadBoosts = selectStrategicEngineerBoosts(dread, enemy, dRoom);
    expect(dreadBoosts.includes('weapons_flak_port')).toBe(expectPort);
    expect(dreadBoosts.includes('weapons_flak_starboard')).toBe(expectStbd);
  });

  it('Rule 3 & AIHelm overdrive: boosts main_drive (+ rcs_thrusters on sharp turn) during hazard/dampening escape and delivers >1.0 thrust on Turn 0', () => {
    const room = makeCleanRoom(505, 'nebulon_b', 'nebulon_b');
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    placePair(alpha, omega, 4000, 0);

    alpha.aiHelmState = { t: 1, urgentUntil: -Infinity, mode: 'hazard', angleDiff: 0.8, blastRetreat: false };
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).toEqual(['main_drive', 'rcs_thrusters']);

    // Dampening field without large angleDiff -> main_drive only
    alpha.aiHelmState = { t: 1, urgentUntil: -Infinity, mode: 'none', angleDiff: 0.1, blastRetreat: false };
    alpha.inDampeningField = true;
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).toEqual(['main_drive']);

    // AIHelm.update with boosted main_drive on Turn-0 0.70 coolant gives >0.70 effective thrust (up to 0.90)
    // Use dampening field escape (emergencyNav -> forward = 1.0) so we hit the exact throttle cap directly
    alpha.inDampeningField = true;
    alpha.body.pos = { x: 0, y: 0, z: 0 };
    alpha.body.vel = { x: 0, y: 0, z: 0 };
    alpha.body.angle = Math.PI; // pointing inward toward (0,0,0) or from (-500,0,0) toward center
    alpha.body.pos = { x: -500, y: 0, z: 0 };
    alpha.body.angle = 0;
    omega.body.pos = { x: 3500, y: 0, z: 0 };
    alpha.grid.setSystemBoost('main_drive', true);
    solve(alpha);
    expect(alpha.powerMap.main_drive).toBeCloseTo(1.2, 2);
    expect(alpha.powerMap.coolantMap.main_drive).toBeCloseTo(0.70, 2);

    AIHelm.update(alpha, omega, room, DT);
    const turn0Effective = alpha.helmInput.forward * alpha.powerMap.main_drive;
    expect(turn0Effective).toBeGreaterThan(0.75);
    expect(turn0Effective).toBeCloseTo(0.90, 2);

    // Full 1.00 coolant allows full 1.20 effective thrust (forward = 1.0)
    alpha.powerMap.coolantMap.main_drive = 1.0;
    AIHelm.update(alpha, omega, room, DT);
    expect(alpha.helmInput.forward).toBeCloseTo(1.0, 2);
    expect(alpha.helmInput.forward * alpha.powerMap.main_drive).toBeCloseTo(1.20, 2);

    // Once heat >= 75, AIHelm drops back to safeFraction (0.70 / 1.20)
    alpha.body.mainDrive.heat = 76;
    alpha.powerMap.coolantMap.main_drive = 0.70;
    AIHelm.update(alpha, omega, room, DT);
    expect(alpha.helmInput.forward * alpha.powerMap.main_drive).toBeLessThanOrEqual(0.70 + 1e-4);
  });

  it('Rule 4: boosts threatened facing shield (fore or broadside) and lowest online quadrant in evasive_regen', () => {
    const room = makeCleanRoom(506, 'nebulon_b', 'nebulon_b');
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    placePair(alpha, omega, 1800, 0);
    // Keep railgun on cooldown so it doesn't crowd out tests of shields
    alpha.weapons.railgunCooldown = 5.0;
    alpha.weapons.torpedoCooldown = 5.0;
    alpha.weapons.overheated = true;

    const foreMax = alpha.shields.maxHp.fore;
    // Fore shield damaged below 0.80 -> shields_fore
    alpha.shields.hp.fore = foreMax * 0.75;
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).toEqual(['shields_fore']);

    // Hysteresis: at 0.88 ratio, unboosted -> false, boosted -> true (< 0.95)
    alpha.shields.hp.fore = foreMax * 0.88;
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).not.toContain('shields_fore');
    alpha.grid.setSystemBoost('shields_fore', true);
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).toContain('shields_fore');

    // Enemy charging railgun -> boosts facing shield even at 90%
    alpha.grid.clearBoosts();
    alpha.shields.hp.fore = foreMax * 0.90;
    omega.weapons.charging = true;
    omega.weapons.chargeProgress = 0.5;
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).toContain('shields_fore');

    // Broadsiding (enemy abeam at +Y) -> port or starboard shield quadrant
    omega.weapons.charging = false;
    omega.body.pos = { x: 0, y: 1200, z: 0 };
    alpha.shields.hp.port = alpha.shields.maxHp.port * 0.50;
    alpha.shields.hp.starboard = alpha.shields.maxHp.starboard * 0.50;
    const broadsideBoosts = selectStrategicEngineerBoosts(alpha, omega, room);
    expect(broadsideBoosts.some(k => k === 'shields_port' || k === 'shields_starboard')).toBe(true);

    // evasive_regen with full facing shield boosts lowest online shield < 0.55
    placePair(alpha, omega, 3000, 0);
    alpha.shields.hp.fore = foreMax;
    alpha.shields.hp.port = alpha.shields.maxHp.port * 0.40;
    alpha.aiTactical = { stance: 'evasive_regen', facingShieldSystemKey: 'shields_fore' };
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).toEqual(['shields_port']);
  });

  it('Rule 5: boosts weapons_railgun during charge/ready window and drops at charge >= 1.0, cooldown > 0.6, or lost LOS', () => {
    const room = makeCleanRoom(507, 'nebulon_b', 'nebulon_b');
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    placePair(alpha, omega, 1800, 0);
    alpha.weapons.torpedoCooldown = 5.0;
    alpha.weapons.overheated = true;

    // Ready to charge within 2200m with LOS
    alpha.weapons.railgunCooldown = 0;
    alpha.weapons.chargeProgress = 0;
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).toContain('weapons_railgun');

    // Active charging
    alpha.weapons.charging = true;
    alpha.weapons.chargeProgress = 0.5;
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).toContain('weapons_railgun');

    // Drops at chargeProgress >= 1.0
    alpha.weapons.chargeProgress = 1.0;
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).not.toContain('weapons_railgun');

    // Drops during post-shot cooldown > 0.6
    alpha.weapons.charging = false;
    alpha.weapons.chargeProgress = 0;
    alpha.weapons.railgunCooldown = 2.0;
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).not.toContain('weapons_railgun');

    // Drops when asteroid blocks LOS
    alpha.weapons.railgunCooldown = 0;
    room.sector.asteroids = [{ id: 'ast1', pos: { x: 900, y: 0, z: 0 }, radius: 150, destroyed: false }];
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).not.toContain('weapons_railgun');
  });

  it('Rule 6: boosts weapons_torpedo in bow cone salvo window and unboosts during cooldown or outside cone', () => {
    const room = makeCleanRoom(508, 'nebulon_b', 'nebulon_b');
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    placePair(alpha, omega, 1200, 0);
    alpha.weapons.railgunCooldown = 5.0;
    alpha.weapons.overheated = true;

    // Facing enemy inside bow cone, magazine > 0, cooldown <= 0.6
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).toContain('weapons_torpedo');

    // Off-axis 75 deg -> outside 55 deg bow cone
    alpha.body.angle = 75 * DEG;
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).not.toContain('weapons_torpedo');

    // Hysteresis: 60 deg is outside 55 deg when unboosted, inside 65 deg when boosted
    alpha.body.angle = 60 * DEG;
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).not.toContain('weapons_torpedo');
    alpha.grid.setSystemBoost('weapons_torpedo', true);
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).toContain('weapons_torpedo');

    // Unboosts during reload cooldown > 0.6 or inside nebula
    alpha.body.angle = 0;
    alpha.weapons.torpedoCooldown = 3.0;
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).not.toContain('weapons_torpedo');

    alpha.weapons.torpedoCooldown = 0;
    alpha.inNebula = true;
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).not.toContain('weapons_torpedo');
  });

  it('Rule 7: boosts weapons_laser on Frigate, up to 2 bearing turrets (powerSides>=2 & main first) on Dreadnought, never on Corvette', () => {
    // Corvette: never lasers
    const cRoom = makeCleanRoom(509, 'rocinante', 'nebulon_b');
    placePair(cRoom.ships.alpha, cRoom.ships.omega, 800, 0);
    expect(selectStrategicEngineerBoosts(cRoom.ships.alpha, cRoom.ships.omega, cRoom)).not.toContain('weapons_laser');

    // Frigate: boosts weapons_laser within engage range
    const fRoom = makeCleanRoom(510, 'nebulon_b', 'nebulon_b');
    const frig = fRoom.ships.alpha;
    placePair(frig, fRoom.ships.omega, 900, 0);
    frig.weapons.railgunCooldown = 5.0;
    frig.weapons.torpedoCooldown = 5.0;
    expect(selectStrategicEngineerBoosts(frig, fRoom.ships.omega, fRoom)).toEqual(['weapons_laser']);

    // Dreadnought: up to 2 bearing turrets, preferring powerSides >= 2 then main (f1, f2, a2) over f3/a1
    const dRoom = makeCleanRoom(511, 'yamato', 'nebulon_b');
    const dread = dRoom.ships.alpha;
    const enemy = dRoom.ships.omega;
    placePair(dread, enemy, 900, Math.PI / 2); // enemy abeam so fore/aft turrets can bear
    dread.weapons.railgunCooldown = 5.0;
    dread.weapons.torpedoCooldown = 5.0;
    dread.weapons.updateTurrets(DT, dread.body, 0, 0, 900, dread.powerMap);
    for (const t of dread.weapons.turrets) {
      t.inArc = ['weapons_laser_f3', 'weapons_laser_f2', 'weapons_laser_f1'].includes(t.systemKey);
    }
    // Give f3 two powerSides while f1/f2 have 1 -> f3 wins first, then main f1
    dread.powerMap.powerSides = {
      ...dread.powerMap.powerSides,
      weapons_laser_f1: 1,
      weapons_laser_f2: 1,
      weapons_laser_f3: 2,
    };
    const dreadLaserBoosts = selectStrategicEngineerBoosts(dread, enemy, dRoom);
    expect(dreadLaserBoosts).toEqual(['weapons_laser_f3', 'weapons_laser_f1']);
  });

  it('Rule 8: boosts rcs_thrusters on enemy railgun charge dodge or large turn, and main_drive on pursuit', () => {
    const room = makeCleanRoom(512, 'nebulon_b', 'nebulon_b');
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    placePair(alpha, omega, 1800, 0);
    alpha.weapons.railgunCooldown = 5.0;
    alpha.weapons.torpedoCooldown = 5.0;
    alpha.weapons.overheated = true;

    // Large turn demand -> rcs_thrusters
    alpha.aiHelmState = { t: 1, urgentUntil: -Infinity, angleDiff: 0.9, rangeMode: 'hold', mainGunRun: false };
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).toContain('rcs_thrusters');

    // Non-dreadnought dodging enemy railgun charge
    alpha.aiHelmState.angleDiff = 0;
    omega.weapons.charging = true;
    omega.weapons.chargeProgress = 0.5;
    alpha.shields.hp.fore = alpha.shields.maxHp.fore; // keep shields above 95% so Rule 4 doesn't claim slot
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).toContain('rcs_thrusters');

    // Pursuit with high forward throttle
    omega.weapons.charging = false;
    alpha.aiTactical = { stance: 'brawler', maxRange: 900, minRange: 500, facingShieldSystemKey: 'shields_fore' };
    alpha.aiHelmState.rangeMode = 'pursue';
    alpha.helmInput = { forward: 0.85 };
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).toEqual(['main_drive']);
  });

  it('enforces 55/75 thermal hysteresis, 0 coolant exclusion, and 0 powerSides exclusion', () => {
    const room = makeCleanRoom(513, 'nebulon_b', 'nebulon_b');
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    placePair(alpha, omega, 1800, 0);
    alpha.weapons.torpedoCooldown = 5.0;
    alpha.weapons.overheated = true;

    // At heat = 65 when NOT boosted -> rejected (>= 55)
    alpha.weapons.railgunThermal.heat = 65;
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).not.toContain('weapons_railgun');

    // At heat = 54 when NOT boosted -> allowed
    alpha.weapons.railgunThermal.heat = 54;
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).toContain('weapons_railgun');

    // Already boosted at heat = 65 -> kept (< 75)
    alpha.grid.setSystemBoost('weapons_railgun', true);
    alpha.weapons.railgunThermal.heat = 65;
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).toContain('weapons_railgun');

    // Already boosted at heat = 75 -> dropped (>= 75)
    alpha.weapons.railgunThermal.heat = 75;
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).not.toContain('weapons_railgun');

    // Coolant = 0 -> excluded
    alpha.grid.clearBoosts();
    alpha.weapons.railgunThermal.heat = 0;
    alpha.powerMap.coolantMap.weapons_railgun = 0;
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).not.toContain('weapons_railgun');

    // Severed powerSides = 0 -> excluded
    alpha.powerMap.coolantMap.weapons_railgun = 1.0;
    alpha.powerMap.powerSides.weapons_railgun = 0;
    expect(selectStrategicEngineerBoosts(alpha, omega, room)).not.toContain('weapons_railgun');
  });

  it('enforces max 2 boosts in non-urgent combat and AIEngineer unboosts unwanted systems before adding', () => {
    const room = makeCleanRoom(514, 'nebulon_b', 'nebulon_b');
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    placePair(alpha, omega, 900, 0);
    // Qualifies for shields_fore (Rule 4), weapons_railgun (Rule 5), weapons_torpedo (Rule 6), weapons_laser (Rule 7)
    alpha.shields.hp.fore = 50;
    alpha.weapons.charging = true;
    alpha.weapons.chargeProgress = 0.2;

    const picked = selectStrategicEngineerBoosts(alpha, omega, room);
    expect(picked).toEqual(['shields_fore', 'weapons_railgun']);
    expect(picked.length).toBe(2);

    // Seed an unwanted boost ('hyperspace') and step AIEngineer once -> unboosts first
    alpha.grid.setSystemBoost('hyperspace', true);
    AIEngineer.update(alpha, omega, room, DT);
    expect(alpha.grid.isSystemBoosted('hyperspace')).toBe(false);
    expect(alpha.grid.isSystemBoosted('shields_fore')).toBe(false);
  });
});
