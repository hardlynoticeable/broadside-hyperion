import { describe, it, expect } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import {
  createBridgeComboState,
  armComboStep,
  stepBridgeCombos,
  COMBO_COOLDOWN_SEC,
  isComboAvailableForHull,
  canArmSpinalWeapons,
  serializeBridgeCombos,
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

describe('WI-10 combo availability, ordering and helm auto-arm', () => {
  it.each(['strafe', 'heave'])('auto-arms coolant_decoy helm half from %s and triggers', (axis) => {
    const state = createBridgeComboState();
    armComboStep(state, 'coolant_decoy', 'engineer');
    const res = stepBridgeCombos(state, { helmInput: { [axis]: 0.5 } }, 1 / 60);
    expect(res).toMatchObject({ armed: true, triggered: true, comboId: 'coolant_decoy' });
    expect(state.combos.coolant_decoy.activeTimer).toBeGreaterThan(0);
  });

  it('does not arm below threshold and accepts a null ship', () => {
    const state = createBridgeComboState();
    armComboStep(state, 'coolant_decoy', 'engineer');
    expect(stepBridgeCombos(state, { helmInput: { strafe: 0.1 } }, 0.1)).toBeNull();
    expect(stepBridgeCombos(state, null, 2.6)).toBeNull();
  });

  it('spinal availability depends on railgun', () => {
    for (const h of ['corvette', 'frigate', 'dreadnought']) {
      expect(isComboAvailableForHull('spinal_overcharge', h)).toBe(true);
    }
    for (const h of ['battlestar', 'nx01']) {
      expect(isComboAvailableForHull('spinal_overcharge', h)).toBe(false);
      expect(isComboAvailableForHull('coolant_decoy', h)).toBe(true);
      expect(isComboAvailableForHull('sensor_ping', h)).toBe(true);
    }
  });

  it('D3: weapons release is last step of spinal_overcharge', () => {
    const state = createBridgeComboState();
    expect(canArmSpinalWeapons(state)).toBe(false);
    armComboStep(state, 'spinal_overcharge', 'engineer');
    expect(canArmSpinalWeapons(state)).toBe(false);
    armComboStep(state, 'spinal_overcharge', 'helm');
    expect(canArmSpinalWeapons(state)).toBe(true);
    stepBridgeCombos(state, null, 2.6);
    expect(canArmSpinalWeapons(state)).toBe(false);
  });

  it('serializes available flags', () => {
    const state = createBridgeComboState();
    expect(serializeBridgeCombos(state).available).toEqual({
      spinal_overcharge: true, coolant_decoy: true, sensor_ping: true,
    });
    expect(serializeBridgeCombos(state, 'battlestar').available.spinal_overcharge).toBe(false);
  });
});
