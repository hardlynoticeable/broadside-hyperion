import { describe, it, expect } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import {
  createBridgeComboState,
  armComboStep,
  stepBridgeCombos,
  COMBO_COOLDOWN_SEC,
} from '../../src/systems/bridge-combos.js';

describe('Slice 10 — 3-Role Bridge Combos', () => {
  it('triggers spinal_overcharge within 2.5s window and enforces cooldown', () => {
    const state = createBridgeComboState();
    expect(armComboStep(state, 'spinal_overcharge', 'engineer').triggered).toBe(false);
    expect(armComboStep(state, 'spinal_overcharge', 'helm').triggered).toBe(false);
    const final = armComboStep(state, 'spinal_overcharge', 'weapons');
    expect(final.triggered).toBe(true);
    expect(state.spinalOverchargeReady).toBe(true);
    expect(state.combos.spinal_overcharge.cooldown).toBe(COMBO_COOLDOWN_SEC);

    // Blocked while on cooldown
    expect(armComboStep(state, 'spinal_overcharge', 'engineer').armed).toBe(false);
  });

  it('expires priming window after 2.5s if crew does not sync', () => {
    const state = createBridgeComboState();
    armComboStep(state, 'sensor_ping', 'engineer');
    stepBridgeCombos(state, null, 2.6);
    const late = armComboStep(state, 'sensor_ping', 'weapons');
    expect(late.triggered).toBe(false);
  });

  it('executes coolant_decoy torpedo lock break and sensor_ping nebula reveal inside GameRoom', () => {
    const room = new GameRoom({ id: 'combo-room', aiEnabled: false });
    room.startMatch(123);
    room.addPlayer('eng', 'Eng');
    room.addPlayer('helm', 'Helm');
    room.addPlayer('gun', 'Gun');
    room.handleClientMessage('eng', { type: 'join_station', team: 'alpha', station: 'engineer' });
    room.handleClientMessage('helm', { type: 'join_station', team: 'alpha', station: 'helm' });
    room.handleClientMessage('gun', { type: 'join_station', team: 'alpha', station: 'weapons' });

    // Incoming torpedo locked onto alpha
    room.projectiles.push({
      id: 't1',
      type: 'torpedo',
      shooterId: 'omega',
      targetId: 'alpha',
      pos: { x: -2000, y: 0, z: 0 },
      vel: { x: 100, y: 0, z: 0 },
      lifetime: 5,
    });

    room.handleClientMessage('eng', { type: 'trigger_bridge_combo', comboId: 'coolant_decoy' });
    room.handleClientMessage('helm', { type: 'trigger_bridge_combo', comboId: 'coolant_decoy' });
    expect(room.projectiles[0].targetId).toBeNull();

    // Sensor ping reveals omega in nebula
    room.ships.omega.inNebula = true;
    room.updateShipSensorFlags(room.ships.alpha);
    expect(room.ships.alpha.targetAvailable).toBe(false);

    room.handleClientMessage('eng', { type: 'trigger_bridge_combo', comboId: 'sensor_ping' });
    room.handleClientMessage('gun', { type: 'trigger_bridge_combo', comboId: 'sensor_ping' });
    room.updateShipSensorFlags(room.ships.alpha);
    expect(room.ships.alpha.targetAvailable).toBe(true);
  });
});
