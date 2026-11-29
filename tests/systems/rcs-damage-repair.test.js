import { describe, it, expect, beforeEach } from 'vitest';
import { RCS_THRUSTER_KEYS } from '../../src/physics/constants.js';
import { DEFAULT_QUADRANT_SUBSYSTEMS, ShieldSystem } from '../../src/combat/shields.js';
import {
  applyLocalRcsDamage,
  applyRailgunImpact,
  applyTorpedoImpact,
  applyBlastToShip,
} from '../../src/combat/weapons.js';
import { DroneManager } from '../../src/systems/drones.js';
import { ConduitGrid10x10 } from '../../src/systems/grid-10x10.js';
import { GameRoom, RCS_FACILITY_REPAIR_MULT } from '../../src/server/game-room.js';
import { AIEngineer } from '../../src/server/ai-crew.js';
import {
  getRcsThrusterDamageSummary,
  getComponentHealth,
  EXTERNAL_SYSTEMS,
} from '../../public/js/controls-engineer.js';

describe('Individual RCS Jet Damage & Power Conduit Matrix Facility Repair', () => {
  it('registers all 10 individual RCS jets in quadrant subsystem targeting tables', () => {
    const covered = new Set([
      ...DEFAULT_QUADRANT_SUBSYSTEMS.fore,
      ...DEFAULT_QUADRANT_SUBSYSTEMS.aft,
      ...DEFAULT_QUADRANT_SUBSYSTEMS.port,
      ...DEFAULT_QUADRANT_SUBSYSTEMS.starboard,
    ]);
    for (const key of RCS_THRUSTER_KEYS) {
      expect(covered.has(key)).toBe(true);
    }
  });

  it('damages individual directional RCS jets across railgun, torpedo, blast, and localized hits including dorsal/ventral jets', () => {
    const makeTarget = () => {
      const thrusters = {};
      for (const k of RCS_THRUSTER_KEYS) thrusters[k] = { health: 100 };
      return {
        id: 'alpha',
        pos: { x: 0, y: 0, z: 0 },
        angle: 0,
        pitch: 0,
        rollAngle: 0,
        hullHp: 1200,
        thrusters,
      };
    };

    // 1. Dorsal impact (-Z vs +Z): dorsal jets damaged, ventral/port/starboard mostly untouched
    const shipDorsal = makeTarget();
    const resDorsal = applyLocalRcsDamage(shipDorsal, { x: 10, y: 0, z: 40 }, 40, {
      rng: () => 0.1,
    });
    expect(resDorsal.damagedJets.length).toBeGreaterThanOrEqual(1);
    const dorsalSum =
      (100 - shipDorsal.thrusters.dorsalRoll.health) +
      (100 - shipDorsal.thrusters.bowDorsal.health) +
      (100 - shipDorsal.thrusters.sternDorsal.health);
    expect(dorsalSum).toBeGreaterThan(0);
    expect(shipDorsal.thrusters.ventralRoll.health).toBe(100);

    // 2. Railgun unshielded penetration targeting ventralPitch/bowVentral
    const shipRail = makeTarget();
    const shieldsDown = new ShieldSystem('frigate');
    shieldsDown.hp = { fore: 0, aft: 0, port: 0, starboard: 0 };
    const railRes = applyRailgunImpact(
      { damage: 250, pos: { x: 30, y: 0, z: -20 }, targetedSubsystem: 'bowVentral' },
      shipRail,
      shieldsDown,
      new ConduitGrid10x10('frigate'),
    );
    expect(railRes.penetrated).toBe(true);
    expect(shipRail.thrusters.bowVentral.health).toBeLessThan(100);

    // 3. Torpedo unshielded impact on port side damages port RCS jets when RNG hits
    const shipTorp = makeTarget();
    const torpRes = applyTorpedoImpact(
      { damage: 200, torpedoType: 'heavy_torpedoes', pos: { x: 0, y: -40, z: 0 } },
      shipTorp,
      shieldsDown,
      new ConduitGrid10x10('frigate'),
      () => 0.2,
    );
    expect(torpRes.overflow).toBe(200);
    expect(torpRes.damagedRcsJets.length).toBeGreaterThanOrEqual(1);
    expect(shipTorp.thrusters.bowPort.health < 100 || shipTorp.thrusters.sternPort.health < 100).toBe(true);

    // 4. Derelict/ship explosion blast breaks/damages facing RCS jets
    const shipBlast = makeTarget();
    const blastShip = {
      id: 'alpha',
      pos: { x: 0, y: 0, z: 0 },
      body: shipBlast,
      shields: shieldsDown,
      grid: new ConduitGrid10x10('frigate'),
      hullHp: 1200,
    };
    const blastRes = applyBlastToShip(
      blastShip,
      { x: 0, y: 60, z: 0 },
      { radius: 300, maxDamage: 250, impulse: 100 },
      () => 0.1,
    );
    expect(blastRes.hullDamage).toBeGreaterThanOrEqual(20);
    expect(shipBlast.thrusters.bowStarboard.health < 100 || shipBlast.thrusters.sternStarboard.health < 100).toBe(true);
  });

  it('repairs all damaged and broken RCS jets via lowest-first water-filling at 2.0x rate when repairing rcs_thrusters on the Power Conduit Matrix', () => {
    const room = new GameRoom({ id: 'rcs_repair_room', seed: 9, aiEnabled: false });
    room.configureDrydock('alpha', { hullClass: 'corvette' });
    room.startMatch(9);
    room.sector.asteroids = [];
    room.sector.asteroidFragments = [];
    room.sector.debrisFields = [];
    room.sector.gravityWells = [];
    room.sector.ionNebulae = [];
    const alpha = room.ships.alpha;
    const engId = 'eng_alpha';
    room.addPlayer(engId, 'EngineerAlpha', { team: 'alpha', station: 'engineer' });

    expect(RCS_FACILITY_REPAIR_MULT).toBe(2.0);
    expect(EXTERNAL_SYSTEMS.some((s) => s.key === 'rcs_thrusters')).toBe(true);

    // Break 2 thrusters (0%) and damage 1 thruster (60%); leave other 7 at 100%
    alpha.body.thrusters.bowPort.health = 0;
    alpha.body.thrusters.bowVentral.health = 0;
    alpha.body.thrusters.dorsalRoll.health = 60;

    // Damage summary reflects 2 broken, 1 damaged, 7 intact (10 total)
    const initialSnap = room.getSnapshot();
    const summaryBefore = getRcsThrusterDamageSummary(initialSnap.ships.alpha);
    expect(summaryBefore.broken).toBe(2);
    expect(summaryBefore.damaged).toBe(1);
    expect(summaryBefore.intact).toBe(7);
    expect(summaryBefore.total).toBe(10);
    expect(getComponentHealth(initialSnap.ships.alpha, 'rcs_thrusters')).toBe(0);

    // Assign Drone 1 to rcs_thrusters on the matrix
    const okAssign = room.handleClientMessage(engId, {
      action: 'assign_drone_subsystem',
      droneId: 1,
      subsystemKey: 'rcs_thrusters',
    });
    expect(okAssign).toBe(true);

    // Step at 30 Hz until drone arrives & starts repairing the two 0% jets equally
    let repairedSome = false;
    for (let i = 0; i < 25 * 30; i++) {
      room.step(1 / 30);
      if (alpha.body.thrusters.bowPort.health > 0 && alpha.body.thrusters.bowVentral.health > 0 && alpha.body.thrusters.bowPort.health < 50) {
        repairedSome = true;
        // Lowest-first keeps the two 0% jets equal as they catch up toward dorsalRoll (60%)
        expect(Math.abs(alpha.body.thrusters.bowPort.health - alpha.body.thrusters.bowVentral.health)).toBeLessThan(0.5);
        expect(alpha.body.thrusters.dorsalRoll.health).toBe(60);
        // Drone stays assigned while dorsalRoll < 100
        expect(alpha.drones.drones[0].state).toBe('repairing');
        break;
      }
    }
    expect(repairedSome).toBe(true);

    // Continue stepping until ALL 10 jets reach 100% (240% deficit at 3.0%/s = 80s + travel time)
    for (let i = 0; i < 95 * 30; i++) {
      room.step(1 / 30);
      if (RCS_THRUSTER_KEYS.every((k) => alpha.body.thrusters[k].health >= 100)) {
        break;
      }
    }
    for (const k of RCS_THRUSTER_KEYS) {
      expect(alpha.body.thrusters[k].health).toBe(100);
    }

    const finalSnap = room.getSnapshot();
    const summaryAfter = getRcsThrusterDamageSummary(finalSnap.ships.alpha);
    expect(summaryAfter.broken).toBe(0);
    expect(summaryAfter.damaged).toBe(0);
    expect(summaryAfter.intact).toBe(10);
    expect(getComponentHealth(finalSnap.ships.alpha, 'rcs_thrusters')).toBe(100);
  }, 30000);

  it('queues one consolidated rcs_thrusters drone assignment in AIEngineer when multiple jets are damaged', () => {
    const room = new GameRoom({ id: 'ai_rcs_repair', seed: 19, aiEnabled: false });
    room.configureDrydock('alpha', { hullClass: 'frigate' });
    room.startMatch(19);
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;

    alpha.body.thrusters.bowPort.health = 25;
    alpha.body.thrusters.sternDorsal.health = 0;
    alpha.body.thrusters.dorsalRoll.health = 50;

    AIEngineer.update(alpha, omega, room, 0.5);

    const assignedTargets = alpha.drones.drones
      .filter((d) => d.state !== 'idle' && d.targetType === 'subsystem')
      .map((d) => d.target);
    expect(assignedTargets).toEqual(['rcs_thrusters']);
  });
});
