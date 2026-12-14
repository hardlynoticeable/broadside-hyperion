// Pure Drydock catalog: hull and module options (no DOM, no three, no src/ imports).
// Labels mirror the <option> text in public/index.html; ids mirror DRYDOCK_MODULES
// in src/physics/constants.js (cross-checked by tests/client/drydock-catalog.test.js).

import { LEGACY_HULL_ALIASES } from '../../shared/hulls/hull-registry.js';

const entry = (value, label) => Object.freeze({ value, label });
const modEntry = (id, label) => Object.freeze({ id, label });

export const HULL_OPTIONS = Object.freeze([
  entry('rocinante', 'ROCINANTE (CORVETTE / 600 HP)'),
  entry('nebulon_b', 'NEBULON-B (FRIGATE / 1200 HP)'),
  entry('yamato', 'YAMATO (DREADNOUGHT / 2400 HP)'),
  entry('galactica', 'GALACTICA (BATTLESTAR / 4200 HP)'),
  entry('nx01', 'ENTERPRISE NX-01 (NX-CLASS / 2340 HP)'),
]);

export const MODULE_OPTIONS = Object.freeze({
  helm: Object.freeze([
    modEntry('overdrive_rcs', 'OVERDRIVE RCS (+35% THRUST)'),
    modEntry('reinforced_prow', 'REINFORCED PROW (+150% RAM DAMAGE)'),
    modEntry('reaction_wheel', 'REACTION WHEEL (INTERNAL TORQUE)'),
  ]),
  weapons: Object.freeze([
    modEntry('heavy_torpedoes', 'HEAVY TORPEDOES (400 DMG)'),
    modEntry('emp_torpedoes', 'EMP TORPEDOES (GRID BLACKOUT)'),
    modEntry('swarm_missiles', 'SWARM MISSILES (16 MISSILES)'),
  ]),
  engineer: Object.freeze([
    modEntry('standard_drones', 'STANDARD DRONES (3 DRONES)'),
    modEntry('turbo_drones', 'TURBO DRONES (2 HIGH-SPEED)'),
    modEntry('capacitor_batteries', 'CAPACITOR BATTERIES (+2.0 POOL SURGE)'),
  ]),
});

export function getHullOptionLabel(hullClass) {
  const found = HULL_OPTIONS.find((h) => h.value === hullClass);
  return found ? found.label : null;
}

export function isValidHull(hullClass) {
  if (typeof hullClass === 'string' && Object.hasOwn(LEGACY_HULL_ALIASES, hullClass)) return true; // legacy ids are accepted on input
  return HULL_OPTIONS.some((h) => h.value === hullClass);
}

export function isValidModule(station, id) {
  if (typeof station !== 'string' || !Object.prototype.hasOwnProperty.call(MODULE_OPTIONS, station)) return false;
  return MODULE_OPTIONS[station].some((m) => m.id === id);
}
