import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HULL_OPTIONS,
  MODULE_OPTIONS,
  getHullOptionLabel,
  isValidHull,
  isValidModule,
} from '../../public/js/drydock-catalog.js';
import { DRYDOCK_MODULES } from '../../src/physics/constants.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const html = fs.readFileSync(path.join(here, '../../public/index.html'), 'utf8');

function parseOptions(selectId) {
  const m = html.match(new RegExp(`<select id="${selectId}"[^>]*>([\\s\\S]*?)</select>`));
  expect(m).not.toBeNull();
  return [...m[1].matchAll(/<option value="([^"]+)"[^>]*>([^<]*)<\/option>/g)].map((x) => ({
    value: x[1],
    label: x[2].trim(),
  }));
}

describe('drydock catalog', () => {
  it('hull options match index.html for both hull selects', () => {
    for (const id of ['alpha-hull-select', 'omega-hull-select']) {
      expect(parseOptions(id)).toEqual(HULL_OPTIONS.map((h) => ({ value: h.value, label: h.label })));
    }
  });

  it('module labels match index.html for every station', () => {
    for (const team of ['alpha', 'omega']) {
      for (const station of ['helm', 'weapons', 'engineer']) {
        expect(parseOptions(`${team}-mod-${station}`)).toEqual(
          MODULE_OPTIONS[station].map((m) => ({ value: m.id, label: m.label })),
        );
      }
    }
  });

  it('module ids exactly match DRYDOCK_MODULES', () => {
    expect(Object.keys(MODULE_OPTIONS).sort()).toEqual(Object.keys(DRYDOCK_MODULES).sort());
    for (const station of Object.keys(DRYDOCK_MODULES)) {
      expect(MODULE_OPTIONS[station].map((m) => m.id).sort()).toEqual(Object.keys(DRYDOCK_MODULES[station]).sort());
    }
  });

  it('entries are frozen', () => {
    expect(Object.isFrozen(HULL_OPTIONS)).toBe(true);
    expect(Object.isFrozen(HULL_OPTIONS[0])).toBe(true);
    expect(Object.isFrozen(MODULE_OPTIONS)).toBe(true);
    expect(Object.isFrozen(MODULE_OPTIONS.helm)).toBe(true);
    expect(Object.isFrozen(MODULE_OPTIONS.helm[0])).toBe(true);
  });

  it('getHullOptionLabel and isValidHull', () => {
    expect(getHullOptionLabel('rocinante')).toBe('ROCINANTE (CORVETTE / 600 HP)');
    expect(getHullOptionLabel('nx01')).toBe('ENTERPRISE NX-01 (NX-CLASS / 2340 HP)');
    expect(getHullOptionLabel('bogus')).toBeNull();
    for (const h of HULL_OPTIONS) expect(isValidHull(h.value)).toBe(true);
    expect(isValidHull('bogus')).toBe(false);
    expect(isValidHull(undefined)).toBe(false);
  });

  it('isValidModule accepts real and rejects fake ids', () => {
    for (const station of Object.keys(MODULE_OPTIONS)) {
      for (const m of MODULE_OPTIONS[station]) expect(isValidModule(station, m.id)).toBe(true);
    }
    for (const fake of ['armored_thrusters', 'rapid_flak', 'heavy_drone']) {
      for (const station of Object.keys(MODULE_OPTIONS)) expect(isValidModule(station, fake)).toBe(false);
    }
    expect(isValidModule('helm', 'heavy_torpedoes')).toBe(false);
    expect(isValidModule('nope', 'overdrive_rcs')).toBe(false);
    expect(isValidModule('toString', 'x')).toBe(false);
  });

  it('contains no emojis or non-ASCII characters', () => {
    const src = fs.readFileSync(path.join(here, '../../public/js/drydock-catalog.js'), 'utf8');
    expect(/[^\x00-\x7F]/.test(src)).toBe(false);
  });
});
