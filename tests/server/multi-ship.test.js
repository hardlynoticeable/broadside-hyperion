import { describe, it, expect } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import { computeSpawnFormation, generateSector } from '../../src/world/sector-generator.js';
import { scopeSnapshotForAudience, resolveAudienceKey } from '../../src/server/snapshot-delta.js';

describe('Slice 9 — Multi-Ship Core (2-6 Ships) & Target Coupling', () => {
  it('computes non-overlapping spawn formations for 2v2, 3v3, ffa, and coop', () => {
    for (const [mode, count] of [['2v2', 4], ['3v3', 6], ['ffa', 5], ['coop', 4]]) {
      const { spawnPoints, spawnAngles } = computeSpawnFormation(count, mode, 7875, 3300);
      expect(spawnPoints).toHaveLength(count);
      expect(spawnAngles).toHaveLength(count);
      for (let i = 0; i < count; i++) {
        for (let j = i + 1; j < count; j++) {
          const d = Math.hypot(
            spawnPoints[i].x - spawnPoints[j].x,
            spawnPoints[i].y - spawnPoints[j].y,
            (spawnPoints[i].z || 0) - (spawnPoints[j].z || 0)
          );
          expect(d).toBeGreaterThan(500);
        }
      }
      const sector = generateSector(12345, { matchMode: mode, shipCount: count });
      expect(sector.spawnPoints).toHaveLength(count);
    }
  });

  it('supports 2v2, 3v3, ffa, and coop room modes and alliance victory rules', () => {
    const room = new GameRoom({ id: 'multi-room', matchMode: '2v2', aiEnabled: false });
    expect(Object.keys(room.ships)).toEqual(['alpha_1', 'alpha_2', 'omega_1', 'omega_2']);
    room.startMatch(42);
    expect(room.state).toBe('playing');

    // Destroying omega_1 leaves omega_2 alive -> match continues even after slowMoTimer expires
    room.destroyShip(room.ships.omega_1, { cause: 'combat', killerId: 'alpha_1' });
    expect(room.winner).toBeNull();
    expect(room.state).toBe('playing');
    for (let i = 0; i < 200; i++) room.step(1 / 60);
    expect(room.slowMoActive).toBe(false);
    expect(room.state).toBe('playing');

    // Destroying omega_2 leaves only alpha alliance -> winner = 'alpha'
    room.destroyShip(room.ships.omega_2, { cause: 'combat', killerId: 'alpha_2' });
    expect(room.winner).toBe('alpha');
  });

  it('switches matchMode in lobby via set_match_mode and unseats invalid players', () => {
    const room = new GameRoom({ id: 'mode-switch' });
    room.addPlayer('p1', 'Alice');
    room.handleClientMessage('p1', { type: 'join_station', team: 'alpha', station: 'helm' });
    expect(room.handleClientMessage('p1', { type: 'set_match_mode', mode: '3v3' })).toBe(true);
    expect(Object.keys(room.ships)).toHaveLength(6);
    expect(room.players.get('p1').station).toBeNull();
  });

  it('resolves designatedTargetId from Gunnery and falls back to closest hostile or NONE', () => {
    const room = new GameRoom({ id: 'target-coupling', matchMode: '2v2', aiEnabled: false });
    room.startMatch(99);
    const a1 = room.ships.alpha_1;
    const o1 = room.ships.omega_1;
    const o2 = room.ships.omega_2;

    a1.body.pos = { x: 0, y: 0, z: 0 };
    o1.body.pos = { x: 3000, y: 0, z: 0 };
    o2.body.pos = { x: 1200, y: 0, z: 0 };

    room.addPlayer('gunner', 'Gunner');
    room.handleClientMessage('gunner', { type: 'join_station', team: 'alpha_1', station: 'weapons' });
    room.handleClientMessage('gunner', { type: 'weapons_input', designatedTargetId: 'omega_1' });
    expect(a1.designatedTargetId).toBe('omega_1');

    room.updateShipSensorFlags(a1);
    expect(a1.resolvedHelmTargetId).toBe('omega_1');
    expect(a1.resolvedHelmTargetMode).toBe('LOCK');

    // Hide omega_1 in nebula -> falls back to closest visible hostile (omega_2)
    o1.inNebula = true;
    room.updateShipSensorFlags(a1);
    expect(a1.resolvedHelmTargetId).toBe('omega_2');
    expect(a1.resolvedHelmTargetMode).toBe('AUTO');

    // Hide omega_2 as well -> NONE
    o2.inNebula = true;
    room.updateShipSensorFlags(a1);
    expect(a1.resolvedHelmTargetId).toBeNull();
    expect(a1.resolvedHelmTargetMode).toBe('NONE');
  });

  it('scopes snapshots per shipId:role, keeping allies visible while masking nebula hostiles', () => {
    const room = new GameRoom({ id: 'scope-multi', matchMode: '2v2', aiEnabled: false });
    room.startMatch(77);
    room.ships.alpha_2.inNebula = true;
    room.ships.omega_1.inNebula = true;
    room.updateShipSensorFlags(room.ships.alpha_1);

    const key = resolveAudienceKey({ shipId: 'alpha_1', team: 'alpha_1', station: 'helm', isSpectator: false });
    expect(key).toBe('alpha_1:crew');

    const snap = room.getSnapshot({ drainEvents: false });
    const scoped = scopeSnapshotForAudience(snap, key, { room });

    // Ally alpha_2 stays visible even in nebula
    expect(scoped.ships.alpha_2.pos).not.toBeNull();
    // Hostile omega_1 in nebula is masked
    expect(scoped.ships.omega_1.pos).toBeNull();
    // Non-nebula hostile omega_2 stays visible
    expect(scoped.ships.omega_2.pos).not.toBeNull();
  });
});
