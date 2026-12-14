import { describe, it, expect, beforeEach } from 'vitest';
import {
  GameRoom,
  sanitizeVesselName,
  VESSEL_NAME_MAX_LENGTH,
} from '../../src/server/game-room.js';

function makeRoom(opts = {}) {
  return new GameRoom({ aiEnabled: false, drydockStage: 'fleet_staging', ...opts });
}

describe('Vessel Naming — Sanitization & Uniqueness', () => {
  it('sanitizeVesselName handles non-strings, control chars, whitespace collapsing, trimming, and 24-char cap', () => {
    expect(VESSEL_NAME_MAX_LENGTH).toBe(24);
    expect(sanitizeVesselName(null)).toBe('');
    expect(sanitizeVesselName(undefined)).toBe('');
    expect(sanitizeVesselName(12345)).toBe('');
    expect(sanitizeVesselName('   \t\n  ')).toBe('');
    expect(sanitizeVesselName('  USS   Defiant  ')).toBe('USS Defiant');
    expect(sanitizeVesselName('USS\x00\x07\x1FEnterprise\x7F')).toBe('USSEnterprise');
    expect(sanitizeVesselName('  USS\n  Enterprise   NCC-1701-A  ')).toBe('USS Enterprise NCC-1701-');
    expect(sanitizeVesselName('123456789012345678901234567890')).toBe('123456789012345678901234');
    // Trailing space at boundary index 24 is trimmed cleanly
    expect(sanitizeVesselName('12345678901234567890123 extra')).toBe('12345678901234567890123');
  });

  it('isVesselNameTaken compares case-insensitively across shipOrder and blocks Outpost Hyperion in wave_raid', () => {
    const room = makeRoom();
    expect(room.isVesselNameTaken('uns hyperion')).toBe(true);
    expect(room.isVesselNameTaken('  uns hyperion  ', 'alpha')).toBe(false);
    expect(room.isVesselNameTaken('krs vanguard', 'alpha')).toBe(true);
    expect(room.isVesselNameTaken('')).toBe(false);

    const raidRoom = makeRoom({ matchMode: 'wave_raid' });
    expect(raidRoom.isVesselNameTaken('Outpost Hyperion', 'alpha_1')).toBe(true);
    expect(raidRoom.isVesselNameTaken('OUTPOST HYPERION', 'alpha_1')).toBe(true);
    expect(raidRoom.isVesselNameTaken('Outpost Hyperion', 'outpost_hyperion')).toBe(false);
  });
});

describe('Vessel Naming — set_ship_name & set_preferred_ship_name', () => {
  let room;

  beforeEach(() => {
    room = makeRoom();
    room.addPlayer('p1', 'Alice');
    room.addPlayer('p2', 'Bob');
    room.addPlayer('spec', 'Spec', { isSpectator: true });
  });

  it('addPlayer initializes preferredShipName to null and customNamedShips as an empty Set', () => {
    expect(room.customNamedShips).toBeInstanceOf(Set);
    expect(room.customNamedShips.size).toBe(0);
    expect(room.players.get('p1').preferredShipName).toBeNull();
  });

  it('set_preferred_ship_name updates player.preferredShipName and ignores spectators', () => {
    expect(room.handleClientMessage('p1', { type: 'set_preferred_ship_name', name: '  USS   Rocinante  ' })).toBe(true);
    expect(room.players.get('p1').preferredShipName).toBe('USS Rocinante');

    expect(room.handleClientMessage('p1', { type: 'set_preferred_ship_name', name: '   ' })).toBe(true);
    expect(room.players.get('p1').preferredShipName).toBeNull();

    expect(room.handleClientMessage('spec', { type: 'set_preferred_ship_name', name: 'Spec Ship' })).toBe(false);
    expect(room.players.get('spec').preferredShipName).toBeNull();
  });

  it('set_ship_name updates shipNames, drydock[shipId].name, ships[shipId].name, customNamedShips, and preferredShipName', () => {
    room.deployPlayerToShip('p1', 'alpha');
    expect(room.handleClientMessage('p1', { type: 'set_ship_name', name: '  USS   Excalibur  ' })).toBe(true);

    expect(room.shipNames.alpha).toBe('USS Excalibur');
    expect(room.drydock.alpha.name).toBe('USS Excalibur');
    expect(room.ships.alpha.name).toBe('USS Excalibur');
    expect(room.getSnapshot().ships.alpha.name).toBe('USS Excalibur');
    expect(room.customNamedShips.has('alpha')).toBe(true);
    expect(room.players.get('p1').preferredShipName).toBe('USS Excalibur');
  });

  it('set_ship_name rejects duplicate names (case-insensitive) via playerOutbox and leaves names unchanged', () => {
    room.handleClientMessage('p1', { type: 'set_preferred_ship_name', name: 'USS Original' });
    room.deployPlayerToShip('p1', 'alpha');
    expect(room.shipNames.alpha).toBe('USS Original');

    // Attempt to rename alpha to omega's name (case-insensitive)
    expect(room.handleClientMessage('p1', { type: 'set_ship_name', shipId: 'alpha', name: 'krs vanguard' })).toBe(false);

    expect(room.shipNames.alpha).toBe('USS Original');
    expect(room.drydock.alpha.name).toBe('USS Original');
    expect(room.ships.alpha.name).toBe('USS Original');
    expect(room.players.get('p1').preferredShipName).toBe('USS Original');

    const msgs = room.drainPlayerMessages();
    expect(msgs).toEqual([
      {
        playerId: 'p1',
        msg: {
          type: 'ship_name_rejected',
          reason: 'Name already in use by another vessel',
          shipId: 'alpha',
        },
      },
    ]);
  });

  it('set_ship_name with empty string reverts to stock default and clears preferredShipName', () => {
    room.deployPlayerToShip('p1', 'alpha');
    expect(room.handleClientMessage('p1', { type: 'set_ship_name', shipId: 'alpha', name: 'USS Temp' })).toBe(true);
    expect(room.customNamedShips.has('alpha')).toBe(true);

    expect(room.handleClientMessage('p1', { type: 'set_ship_name', shipId: 'alpha', name: '   ' })).toBe(true);
    expect(room.shipNames.alpha).toBe('UNS HYPERION');
    expect(room.drydock.alpha.name).toBe('UNS HYPERION');
    expect(room.ships.alpha.name).toBe('UNS HYPERION');
    expect(room.customNamedShips.has('alpha')).toBe(false);
    expect(room.players.get('p1').preferredShipName).toBeNull();
  });

  it('set_ship_name is ignored when state !== lobby or by spectators or unknown ships', () => {
    expect(room.handleClientMessage('spec', { type: 'set_ship_name', shipId: 'alpha', name: 'Bad' })).toBe(false);
    expect(room.handleClientMessage('p1', { type: 'set_ship_name', shipId: 'nonexistent', name: 'Bad' })).toBe(false);
    expect(room.shipNames.alpha).toBe('UNS HYPERION');

    room.startMatch(123);
    expect(room.handleClientMessage('p1', { type: 'set_ship_name', shipId: 'alpha', name: 'MidMatch' })).toBe(false);
    expect(room.shipNames.alpha).toBe('UNS HYPERION');
  });
});

describe('Vessel Naming — Auto-Apply on Deploy, Add Ship & Lifecycle Preservation', () => {
  it('deploy_to_ship auto-applies preferredShipName to an uncustomized, uncrewed ship unless taken', () => {
    const room = makeRoom();
    room.addPlayer('p1', 'Alice');
    room.addPlayer('p2', 'Bob');

    // p1 sets preferred name and deploys to alpha
    expect(room.handleClientMessage('p1', {
      type: 'deploy_to_ship',
      shipId: 'alpha',
      preferredShipName: 'USS Discovery',
    })).toBe(true);

    expect(room.shipNames.alpha).toBe('USS Discovery');
    expect(room.drydock.alpha.name).toBe('USS Discovery');
    expect(room.ships.alpha.name).toBe('USS Discovery');
    expect(room.customNamedShips.has('alpha')).toBe(true);

    // p2 tries to deploy to omega with the same preferred name (case-insensitive) -> blocked, keeps stock name
    expect(room.handleClientMessage('p2', {
      type: 'deploy_to_ship',
      shipId: 'omega',
      preferredShipName: 'uss discovery',
    })).toBe(true);
    expect(room.shipNames.omega).toBe('KRS VANGUARD');
    expect(room.customNamedShips.has('omega')).toBe(false);

    // p3 deploying to alpha (already crewed & custom-named) does not overwrite alpha's name
    room.addPlayer('p3', 'Carol');
    expect(room.handleClientMessage('p3', {
      type: 'deploy_to_ship',
      shipId: 'alpha',
      preferredShipName: 'USS Override',
    })).toBe(true);
    expect(room.shipNames.alpha).toBe('USS Discovery');

    // Even if alpha wasn't in customNamedShips, deploying when another human is already aboard does not rename
    room.customNamedShips.delete('alpha');
    room.addPlayer('p4', 'Dave');
    expect(room.handleClientMessage('p4', {
      type: 'deploy_to_ship',
      shipId: 'alpha',
      preferredShipName: 'USS Intruder',
    })).toBe(true);
    expect(room.shipNames.alpha).toBe('USS Discovery');
  });

  it('add_ship and addShipToLobby auto-apply preferredShipName unless already taken', () => {
    const room = makeRoom();
    room.addPlayer('p1', 'Alice');

    expect(room.handleClientMessage('p1', {
      type: 'add_ship',
      alliance: 'alpha',
      hullClass: 'corvette',
      preferredShipName: 'USS Defiant',
    })).toBe(true);

    expect(room.shipNames.alpha_2).toBe('USS Defiant');
    expect(room.drydock.alpha_2.name).toBe('USS Defiant');
    expect(room.ships.alpha_2.name).toBe('USS Defiant');
    expect(room.customNamedShips.has('alpha_2')).toBe(true);

    // Adding another ship with the same preferred name falls back to stock default
    expect(room.handleClientMessage('p1', {
      type: 'add_ship',
      alliance: 'alpha',
      hullClass: 'frigate',
      preferredShipName: 'uss defiant',
    })).toBe(true);
    expect(room.shipNames.alpha_3).toBe('UNS RESOLUTE');
    expect(room.customNamedShips.has('alpha_3')).toBe(false);

    // Positional backward-compatible signature addShipToLobby(allianceId, preferredShipName)
    const omega2 = room.addShipToLobby('omega', 'IKS NeghVar');
    expect(omega2).toBe('omega_2');
    expect(room.shipNames.omega_2).toBe('IKS NeghVar');
    expect(room.drydock.omega_2.name).toBe('IKS NeghVar');
    expect(room.ships.omega_2.name).toBe('IKS NeghVar');
  });

  it('configureDrydock and restartMatch preserve custom vessel names', () => {
    const room = makeRoom();
    room.addPlayer('p1', 'Alice');
    room.handleClientMessage('p1', {
      type: 'deploy_to_ship',
      shipId: 'alpha',
      preferredShipName: 'USS Enterprise',
    });

    expect(room.configureDrydock('alpha', {
      hullClass: 'dreadnought',
      modules: { helm: 'reinforced_prow', weapons: 'heavy_torpedoes', engineer: 'turbo_drones' },
    })).toBe(true);

    expect(room.shipNames.alpha).toBe('USS Enterprise');
    expect(room.drydock.alpha.name).toBe('USS Enterprise');
    expect(room.ships.alpha.name).toBe('USS Enterprise');
    expect(room.ships.alpha.hullClass).toBe('dreadnought');

    room.startMatch(100);
    expect(room.ships.alpha.name).toBe('USS Enterprise');

    room.restartMatch(200);
    expect(room.shipNames.alpha).toBe('USS Enterprise');
    expect(room.drydock.alpha.name).toBe('USS Enterprise');
    expect(room.ships.alpha.name).toBe('USS Enterprise');
  });

  it('resetRoomToModeSelect and setMatchMode clear customNamedShips and re-deploying re-applies preferredShipName unless taken', () => {
    const room = makeRoom();
    room.addPlayer('p1', 'Alice');
    room.addPlayer('p2', 'Bob');

    room.handleClientMessage('p1', {
      type: 'deploy_to_ship',
      shipId: 'alpha',
      preferredShipName: 'USS Voyager',
    });
    expect(room.shipNames.alpha).toBe('USS Voyager');

    // setMatchMode clears customNamedShips and restores stock names
    expect(room.setMatchMode('2v2')).toBe(true);
    expect(room.customNamedShips.size).toBe(0);
    expect(room.shipNames.alpha_1).toBe('UNS HYPERION');

    // Start match and finish it so resetRoomToModeSelect() can run
    room.deployPlayerToShip('p1', 'alpha_1');
    expect(room.shipNames.alpha_1).toBe('USS Voyager');
    expect(room.customNamedShips.has('alpha_1')).toBe(true);

    room.startMatch(300);
    room.state = 'gameover';
    expect(room.resetRoomToModeSelect()).toBe(true);

    expect(room.customNamedShips.size).toBe(0);
    expect(room.shipNames.alpha_1).toBe('UNS HYPERION');
    expect(room.players.get('p1').preferredShipName).toBe('USS Voyager');

    // Re-entering fleet_staging and deploying re-applies p1's preferredShipName
    expect(room.selectDrydockMode('2v2')).toBe(true);
    expect(room.handleClientMessage('p1', { type: 'deploy_to_ship', shipId: 'alpha_1' })).toBe(true);
    expect(room.shipNames.alpha_1).toBe('USS Voyager');
    expect(room.customNamedShips.has('alpha_1')).toBe(true);

    // If another player has the same preferredShipName, deploying to a second ship does not duplicate it
    room.handleClientMessage('p2', { type: 'set_preferred_ship_name', name: 'USS Voyager' });
    expect(room.handleClientMessage('p2', { type: 'deploy_to_ship', shipId: 'omega_1' })).toBe(true);
    expect(room.shipNames.omega_1).toBe('KRS VANGUARD');
  });
});
