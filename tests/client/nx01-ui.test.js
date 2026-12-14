import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { HelmController, usesWarpWording } from '../../public/js/controls-helm.js';
import { hasShipFlak, getAllowedWeaponsForTarget } from '../../public/js/gunnery-targeting.js';
import { NX01_EXTERNAL_SYSTEMS } from '../../public/js/controls-engineer.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

function runHelm(ship) {
  const classSet = new Set();
  const btn = {
    style: { setProperty: vi.fn() },
    classList: {
      add: (...c) => c.forEach((x) => classSet.add(x)),
      remove: (...c) => c.forEach((x) => classSet.delete(x)),
      contains: (c) => classSet.has(c),
    },
    textContent: '',
    title: '',
    disabled: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  const orig = globalThis.document;
  globalThis.document = {
    getElementById: (id) => (id === 'btn-hyperspace' ? btn : null),
    querySelectorAll: () => [],
    querySelector: () => null,
  };
  try {
    const helm = new HelmController({ send: () => {} });
    helm.updateHUD(ship);
  } finally {
    globalThis.document = orig;
  }
  return btn;
}

describe('NX-01 client UI', () => {
  it('uses warp wording only for the NX-01', () => {
    expect(usesWarpWording({ hullClass: 'nx01' })).toBe(true);
    expect(usesWarpWording({ hyperspace: { label: 'GO TO WARP' } })).toBe(true);
    expect(usesWarpWording({ hullClass: 'nebulon_b' })).toBe(false);
    expect(usesWarpWording(null)).toBe(false);
  });

  it('Helm button reads GO TO WARP for nx01 and HYPERSPACE for frigate', () => {
    const base = { hyperspace: { state: 'ready', charge: 0, health: 100 }, powerMap: { hyperspace: 1 } };
    expect(runHelm({ ...base, hullClass: 'nx01' }).textContent).toBe('GO TO WARP [H]');
    expect(runHelm({ ...base, hullClass: 'nebulon_b' }).textContent).toBe('HYPERSPACE [H]');
  });

  it('flak is suppressed for the NX-01 only', () => {
    expect(hasShipFlak({ hullClass: 'nx01' })).toBe(false);
    expect(hasShipFlak({ hasFlak: false })).toBe(false);
    expect(hasShipFlak({ hullClass: 'nebulon_b' })).toBe(true);
    expect(hasShipFlak(null)).toBe(true);
    const nx = { hullClass: 'nx01', hasFlak: false };
    const withFlak = getAllowedWeaponsForTarget('derelict', { hullClass: 'nebulon_b' });
    const noFlak = getAllowedWeaponsForTarget('derelict', nx);
    expect(withFlak).toContain('flak');
    expect(noFlak).not.toContain('flak');
  });

  it('Engineer perimeter relabels hyperspace to WARP', () => {
    const hs = NX01_EXTERNAL_SYSTEMS.find((s) => s.key === 'hyperspace');
    expect(hs).toBeTruthy();
    expect(JSON.stringify(hs)).toContain('WARP');
  });

  it('drydock offers the NX-01 in both hull selects and sw.js precaches it', () => {
    const html = read('public/index.html');
    expect((html.match(/<option value="nx01">ENTERPRISE NX-01/g) || []).length).toBe(2);
    const sw = read('public/sw.js');
    expect(sw).toContain('/js/nx01-spec.js');
    expect(sw).toContain('/js/nx01-mesh.js');
    expect(read('public/js/ship-viewer-3d.js')).toContain('nx01');
    expect(read('public/js/drydock-ship-info.js')).toContain('nx01');
  });
});
