/**
 * 3-Role Verbal "Bridge Combos" state machine.
 *  1. spinal_overcharge: Engineer (capacitor surge) + Helm (bow align <= 3 deg) + Gunner (railgun fire within 2.5s) -> 1.5x speed & dmg
 *  2. coolant_decoy: Engineer (coolant vent) + Helm (RCS strafe/heave) -> thermal decoy cloud breaking incoming torpedo locks
 *  3. sensor_ping: Engineer (sensor pulse) + Gunner (nebula sweep) -> 8s room-wide nebula silhouette reveal
 */

import { hullHasRailgun } from '../../shared/hulls/hull-registry.js';

export const COMBO_WINDOW_SEC = 2.5;
export const COMBO_COOLDOWN_SEC = 18;
export const SENSOR_PING_REVEAL_SEC = 8;

export const BRIDGE_COMBO_IDS = Object.freeze([
  'spinal_overcharge',
  'coolant_decoy',
  'sensor_ping',
]);

const COMBO_REQUIREMENTS = Object.freeze({
  spinal_overcharge: Object.freeze(['engineer', 'helm', 'weapons']),
  coolant_decoy: Object.freeze(['engineer', 'helm']),
  sensor_ping: Object.freeze(['engineer', 'weapons']),
});

function makeComboSlot() {
  return {
    primed: { engineer: 0, helm: 0, weapons: 0 },
    cooldown: 0,
    activeTimer: 0,
  };
}

export function createBridgeComboState() {
  return {
    combos: {
      spinal_overcharge: makeComboSlot(),
      coolant_decoy: makeComboSlot(),
      sensor_ping: makeComboSlot(),
    },
    sensorRevealTimer: 0,
    spinalOverchargeReady: false,
  };
}

/** Whether a combo can be used on a hull. Unknown/missing hull = available. */
export function isComboAvailableForHull(comboId, hullClass) {
  if (!BRIDGE_COMBO_IDS.includes(comboId)) return false;
  if (comboId !== 'spinal_overcharge' || !hullClass) return true;
  try {
    return Boolean(hullHasRailgun(hullClass));
  } catch {
    return true;
  }
}

/**
 * D3: the gunner's railgun release is the LAST step of spinal_overcharge.
 * True only once engineer and helm halves are primed inside the window.
 */
export function canArmSpinalWeapons(state) {
  const slot = state?.combos?.spinal_overcharge;
  if (!slot || slot.cooldown > 0) return false;
  return (slot.primed.engineer || 0) > 0 && (slot.primed.helm || 0) > 0;
}

export function armComboStep(state, comboId, role) {
  if (!state || !BRIDGE_COMBO_IDS.includes(comboId)) {
    return { armed: false, triggered: false, comboId };
  }
  const slot = state.combos[comboId];
  if (!slot || slot.cooldown > 0) {
    return { armed: false, triggered: false, comboId };
  }
  if (!COMBO_REQUIREMENTS[comboId].includes(role)) {
    return { armed: false, triggered: false, comboId };
  }
  slot.primed[role] = COMBO_WINDOW_SEC;

  const allReady = COMBO_REQUIREMENTS[comboId].every((r) => (slot.primed[r] || 0) > 0);
  if (!allReady) {
    return { armed: true, triggered: false, comboId };
  }

  // Trigger combo!
  for (const r of COMBO_REQUIREMENTS[comboId]) {
    slot.primed[r] = 0;
  }
  slot.cooldown = COMBO_COOLDOWN_SEC;

  if (comboId === 'spinal_overcharge') {
    slot.activeTimer = COMBO_WINDOW_SEC;
    state.spinalOverchargeReady = true;
  } else if (comboId === 'sensor_ping') {
    slot.activeTimer = SENSOR_PING_REVEAL_SEC;
    state.sensorRevealTimer = SENSOR_PING_REVEAL_SEC;
  } else if (comboId === 'coolant_decoy') {
    slot.activeTimer = 2.0;
  }

  return { armed: true, triggered: true, comboId };
}

export function stepBridgeCombos(state, ship, dt = 1 / 60) {
  if (!state) return null;
  if (state.sensorRevealTimer > 0) {
    state.sensorRevealTimer = Math.max(0, state.sensorRevealTimer - dt);
  }
  for (const comboId of BRIDGE_COMBO_IDS) {
    const slot = state.combos[comboId];
    if (!slot) continue;
    if (slot.cooldown > 0) slot.cooldown = Math.max(0, slot.cooldown - dt);
    if (slot.activeTimer > 0) slot.activeTimer = Math.max(0, slot.activeTimer - dt);
    for (const r of ['engineer', 'helm', 'weapons']) {
      if (slot.primed[r] > 0) {
        slot.primed[r] = Math.max(0, slot.primed[r] - dt);
      }
    }
  }
  if ((state.combos.spinal_overcharge?.activeTimer || 0) <= 0) {
    state.spinalOverchargeReady = false;
  }

  // Continuous Helm physical assistance when Engineer has primed a combo
  let armResult = null;
  if (ship?.helmInput) {
    const strafeMag = Math.max(Math.abs(ship.helmInput.strafe || 0), Math.abs(ship.helmInput.heave || 0));
    if (strafeMag > 0.2 && (state.combos.coolant_decoy?.primed?.engineer || 0) > 0) {
      armResult = armComboStep(state, 'coolant_decoy', 'helm');
      state.lastHelmArm = armResult;
    }
  }
  return armResult;
}

export function serializeBridgeCombos(state, hullClass = state?.hullClass) {
  if (!state) return null;
  const out = {
    sensorRevealTimer: Math.round((state.sensorRevealTimer || 0) * 10) / 10,
    spinalOverchargeReady: Boolean(state.spinalOverchargeReady),
    available: {},
    combos: {},
  };
  for (const id of BRIDGE_COMBO_IDS) {
    out.available[id] = isComboAvailableForHull(id, hullClass);
    const s = state.combos[id];
    out.combos[id] = {
      cooldown: Math.round((s?.cooldown || 0) * 10) / 10,
      activeTimer: Math.round((s?.activeTimer || 0) * 10) / 10,
      primedRoles: COMBO_REQUIREMENTS[id].filter((r) => (s?.primed?.[r] || 0) > 0),
    };
  }
  return out;
}
