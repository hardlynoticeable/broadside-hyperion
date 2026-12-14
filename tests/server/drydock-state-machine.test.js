import { describe, it, expect, beforeEach } from 'vitest';
import { GameRoom, MATCH_MODES } from '../../src/server/game-room.js';

function makeRoom(opts = {}) {
  const clock = { t: 1000 };
  const room = new GameRoom({ aiEnabled: false, now: () => clock.t, ...opts });
  return { room, clock };
}

describe('GameRoom — 3-Tier Drydock State Machine & Protocol (Slice 1)', () => {
  let room;
  beforeEach(() => {
    ({ room } = makeRoom());
  });

  it('initializes drydockStage to mode_select (or options.drydockStage) and exposes it in getSnapshot()', () => {
    expect(room.drydockStage).toBe('mode_select');
    expect(room.getSnapshot().drydockStage).toBe('mode_select');

    const stagingRoom = new GameRoom({ aiEnabled: false, drydockStage: 'fleet_staging' });
    expect(stagingRoom.drydockStage).toBe('fleet_staging');
    expect(stagingRoom.getSnapshot().drydockStage).toBe('fleet_staging');
  });

  it('addPlayer defaults team, shipId, and station to null while preserving explicit options, and serializes full player shape', () => {
    const p1 = room.addPlayer('p1', 'Alice');
    expect(p1).toEqual({
      id: 'p1',
      name: 'Alice',
      team: null,
      shipId: null,
      station: null,
      isSpectator: false,
      preferredShipName: null,
    });

    const p2 = room.addPlayer('p2', 'Bob', { team: 'omega', shipId: 'omega', station: 'helm' });
    expect(p2).toEqual({
      id: 'p2',
      name: 'Bob',
      team: 'omega',
      shipId: 'omega',
      station: 'helm',
      isSpectator: false,
      preferredShipName: null,
    });

    const snap = room.getSnapshot();
    expect(snap.players).toEqual([
      { id: 'p1', name: 'Alice', team: null, shipId: null, station: null, isSpectator: false },
      { id: 'p2', name: 'Bob', team: 'omega', shipId: 'omega', station: 'helm', isSpectator: false },
    ]);
  });

  it('selectDrydockMode maps category aliases and MATCH_MODES keys to fleet_staging, and rejects invalid/playing calls', () => {
    expect(room.selectDrydockMode('bogus')).toBe(false);
    expect(room.drydockStage).toBe('mode_select');

    expect(room.handleClientMessage('any', { type: 'select_mode', mode: 'teams' })).toBe(true);
    expect(room.matchMode).toBe('1v1');
    expect(room.drydockStage).toBe('fleet_staging');
    expect(Object.keys(room.ships)).toEqual(['alpha', 'omega']);

    expect(room.selectDrydockMode('ffa')).toBe(true);
    expect(room.matchMode).toBe('ffa');
    expect(room.drydockStage).toBe('fleet_staging');

    expect(room.selectDrydockMode('kobayashi_maru')).toBe(true);
    expect(room.matchMode).toBe('kobayashi_maru');
    expect(room.drydockStage).toBe('fleet_staging');

    for (const mode of MATCH_MODES) {
      expect(room.selectDrydockMode(mode)).toBe(true);
      expect(room.matchMode).toBe(mode);
      expect(room.drydockStage).toBe('fleet_staging');
    }

    room.startMatch(123);
    expect(room.state).toBe('playing');
    expect(room.selectDrydockMode('teams')).toBe(false);
  });

  it('selectDrydockMode resets gameover room to lobby first and moves to fleet_staging', () => {
    room.selectDrydockMode('teams');
    room.addPlayer('p1', 'Alice');
    room.joinStation('p1', 'alpha', 'helm');
    room.startMatch(42);
    room.state = 'gameover';
    room.replayActive = true;
    room.replayComplete = false;

    expect(room.selectDrydockMode('ffa')).toBe(true);
    expect(room.state).toBe('lobby');
    expect(room.replayActive).toBe(false);
    expect(room.matchMode).toBe('ffa');
    expect(room.drydockStage).toBe('fleet_staging');
    expect(room.players.get('p1').shipId).toBeNull();
    expect(room.players.get('p1').team).toBeNull();
    expect(room.players.get('p1').station).toBeNull();
  });

  it('returnToModeSelect and back_to_mode_select require confirmation & lobby, undeploy non-spectators, and cancel requests', () => {
    room.selectDrydockMode('teams');
    room.addPlayer('p1', 'Alice');
    room.addPlayer('p2', 'Bob');
    room.addPlayer('spec', 'Spec', { isSpectator: true });
    room.joinStation('p1', 'alpha', 'helm');
    room.requestStation('p2', 'alpha', 'helm');
    expect(room.stationRequests.size).toBe(1);
    room.drainPlayerMessages();

    // Missing confirmed === true rejects
    expect(room.handleClientMessage('p1', { type: 'back_to_mode_select' })).toBe(false);
    expect(room.handleClientMessage('p1', { type: 'back_to_mode_select', confirmed: false })).toBe(false);
    expect(room.drydockStage).toBe('fleet_staging');

    // Confirmed succeeds in lobby
    expect(room.handleClientMessage('p1', { type: 'back_to_mode_select', confirmed: true })).toBe(true);
    expect(room.drydockStage).toBe('mode_select');
    expect(room.stationRequests.size).toBe(0);
    expect(room.players.get('p1')).toMatchObject({ shipId: null, team: null, station: null, isSpectator: false });
    expect(room.players.get('p2')).toMatchObject({ shipId: null, team: null, station: null, isSpectator: false });
    expect(room.players.get('spec').isSpectator).toBe(true);

    const msgs = room.drainPlayerMessages();
    expect(msgs.some((m) => m.msg.type === 'takeover_result' && m.msg.result === 'cancelled')).toBe(true);

    // Rejected when playing
    room.startMatch(99);
    expect(room.returnToModeSelect()).toBe(false);
  });

  it('deployPlayerToShip validates stage/state/ship/health, updates name, unseats, cancels requests, and cleans up vacated stations', () => {
    room.addPlayer('p1', 'Alice');
    room.addPlayer('p2', 'Bob');
    room.addPlayer('spec', 'Spec', { isSpectator: true });

    // Rejected in mode_select
    expect(room.deployPlayerToShip('p1', 'alpha')).toBe(false);
    expect(room.handleClientMessage('p1', { type: 'deploy_to_ship', shipId: 'alpha' })).toBe(false);

    room.selectDrydockMode('teams');
    expect(room.deployPlayerToShip('spec', 'alpha')).toBe(false);
    expect(room.deployPlayerToShip('missing', 'alpha')).toBe(false);
    expect(room.deployPlayerToShip('p1', 'nonexistent')).toBe(false);

    expect(room.handleClientMessage('p1', { type: 'deploy_to_ship', shipId: 'alpha', name: 'Capt. Alice' })).toBe(true);
    expect(room.players.get('p1')).toMatchObject({
      name: 'Capt. Alice',
      shipId: 'alpha',
      team: 'alpha',
      station: null,
      isSpectator: false,
    });

    // Seat p1 at alpha weapons, start firing laser, and have p2 request takeover
    room.joinStation('p1', 'alpha', 'weapons');
    room.ships.alpha.weaponsInput.firingLaser = true;
    room.requestStation('p2', 'alpha', 'weapons');
    expect(room.stationRequests.size).toBe(1);

    // Deploying p1 to omega unseats alpha weapons, clears firingLaser, and cancels takeover request
    expect(room.deployPlayerToShip('p1', 'omega')).toBe(true);
    expect(room.players.get('p1')).toMatchObject({ shipId: 'omega', team: 'omega', station: null });
    expect(room.ships.alpha.weaponsInput.firingLaser).toBe(false);
    expect(room.stationRequests.size).toBe(0);

    // Mid-match deploy works for live ships and rejects destroyed ships
    room.startMatch(77);
    expect(room.deployPlayerToShip('p2', 'alpha')).toBe(true);
    expect(room.players.get('p2')).toMatchObject({ shipId: 'alpha', team: 'alpha', station: null });

    room.ships.omega.destroyed = true;
    room.ships.omega.hullHp = 0;
    expect(room.deployPlayerToShip('p2', 'omega')).toBe(false);
  });

  it('returnPlayerToDrydock, leave_ship, and return_to_drydock unseat cleanly and optionally clear shipId/team', () => {
    room.selectDrydockMode('teams');
    room.addPlayer('p1', 'Alice');
    room.addPlayer('p2', 'Bob');
    room.joinStation('p1', 'alpha', 'weapons');
    room.ships.alpha.weaponsInput.firingLaser = true;
    room.requestStation('p2', 'alpha', 'weapons');

    // return_to_drydock without leaveShip keeps shipId/team, clears station, cancels requests
    expect(room.handleClientMessage('p1', { type: 'return_to_drydock' })).toBe(true);
    expect(room.players.get('p1')).toMatchObject({ shipId: 'alpha', team: 'alpha', station: null });
    expect(room.ships.alpha.weaponsInput.firingLaser).toBe(false);
    expect(room.stationRequests.size).toBe(0);

    // leave_ship clears shipId and team too
    room.joinStation('p1', 'alpha', 'helm');
    expect(room.handleClientMessage('p1', { type: 'leave_ship' })).toBe(true);
    expect(room.players.get('p1')).toMatchObject({ shipId: null, team: null, station: null });

    // return_to_drydock with leaveShip: true clears shipId and team
    room.joinStation('p2', 'omega', 'helm');
    expect(room.handleClientMessage('p2', { type: 'return_to_drydock', leaveShip: true })).toBe(true);
    expect(room.players.get('p2')).toMatchObject({ shipId: null, team: null, station: null });
  });

  it('start_match requires a deployed non-spectator player, while startMatch() leaves undeployed players in drydock', () => {
    room.selectDrydockMode('teams');
    room.addPlayer('undeployed', 'Undeployed');
    room.addPlayer('spec', 'Spec', { isSpectator: true });
    room.addPlayer('deployed', 'Deployed');

    // Spectator & undeployed player cannot start_match
    expect(room.handleClientMessage('undeployed', { type: 'start_match' })).toBe(false);
    expect(room.handleClientMessage('spec', { type: 'start_match' })).toBe(false);
    expect(room.state).toBe('lobby');

    // Deployed player (even without a station) can start_match
    room.deployPlayerToShip('deployed', 'alpha');
    expect(room.handleClientMessage('deployed', { type: 'start_match', seed: 4242 })).toBe(true);
    expect(room.state).toBe('playing');

    // Undeployed player remains in drydock and can deploy + join mid-match
    expect(room.players.get('undeployed')).toMatchObject({ shipId: null, team: null, station: null });
    expect(room.handleClientMessage('undeployed', { type: 'deploy_to_ship', shipId: 'omega' })).toBe(true);
    expect(room.handleClientMessage('undeployed', { type: 'join_station', shipId: 'omega', station: 'helm' })).toBe(true);
    expect(room.players.get('undeployed')).toMatchObject({ shipId: 'omega', team: 'omega', station: 'helm' });
  });

  it('transitions to gameover set drydockStage = mode_select, and resetRoomToModeSelect resets room to lobby mode_select', () => {
    room.selectDrydockMode('2v2');
    room.addPlayer('p1', 'Alice');
    room.joinStation('p1', 'alpha_1', 'helm');

    // Cannot resetRoomToModeSelect before gameover
    expect(room.resetRoomToModeSelect()).toBe(false);
    expect(room.handleClientMessage('p1', { type: 'return_to_mode_select' })).toBe(false);

    room.startMatch(100);
    expect(room.drydockStage).toBe('fleet_staging');

    // Simulate match victory via slowMo expiry
    room.destroyShip(room.ships.omega_1, { cause: 'combat', killerId: 'alpha_1' });
    room.destroyShip(room.ships.omega_2, { cause: 'combat', killerId: 'alpha_2' });
    for (let i = 0; i < 200 && room.state !== 'gameover'; i++) {
      room.step(1 / 60);
    }
    expect(room.state).toBe('gameover');
    expect(room.drydockStage).toBe('mode_select');
    expect(room.replayActive).toBe(true);

    // Return to mode select via client message
    expect(room.handleClientMessage('p1', { type: 'return_to_mode_select' })).toBe(true);
    expect(room.state).toBe('lobby');
    expect(room.drydockStage).toBe('mode_select');
    expect(room.replayActive).toBe(false);
    expect(room.replayComplete).toBe(false);
    expect(room.winner).toBeNull();
    expect(room.players.get('p1')).toMatchObject({ shipId: null, team: null, station: null });
    expect(Object.keys(room.ships)).toEqual(['alpha_1', 'alpha_2', 'omega_1', 'omega_2']);
  });

  it('spectator restart_match from gameover repeats the last match with the same mode and fleet', () => {
    room.selectDrydockMode('2v2');
    room.addPlayer('spec', 'Spec', { isSpectator: true });
    room.addPlayer('p1', 'Alice');
    room.joinStation('p1', 'alpha_1', 'helm');
    room.handleClientMessage('p1', { type: 'drydock_loadout', shipId: 'alpha_1', hullClass: 'dreadnought' });

    room.startMatch(100);
    const prevMatchId = room.matchId;

    // Simulate match victory via slowMo expiry
    room.destroyShip(room.ships.omega_1, { cause: 'combat', killerId: 'alpha_1' });
    room.destroyShip(room.ships.omega_2, { cause: 'combat', killerId: 'alpha_2' });
    for (let i = 0; i < 200 && room.state !== 'gameover'; i++) {
      room.step(1 / 60);
    }
    expect(room.state).toBe('gameover');

    // Spectator clicking "START NEW MATCH" sends restart_match, repeating the last match
    expect(room.handleClientMessage('spec', { type: 'restart_match', seed: 555 })).toBe(true);
    expect(room.state).toBe('playing');
    expect(room.matchId).toBe(prevMatchId + 1);
    expect(room.matchMode).toBe('2v2');
    expect(room.shipOrder).toEqual(['alpha_1', 'alpha_2', 'omega_1', 'omega_2']);
    expect(room.ships.alpha_1.hullClass).toBe('dreadnought');
    expect(room.winner).toBeNull();
    expect(room.replayActive).toBe(false);
  });
});
