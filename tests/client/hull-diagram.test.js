/**
 * BROADSIDE HYPERION — Hull Diagram Specs & SVG Layout Application Tests
 *
 * Verifies hull-accurate top-down SVG outlines, 3D-projected RCS jet coordinates,
 * weapon/drive indicator placement, DOM memoization, null-safety, and PWA precache.
 */

import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import {
  HULL_DIAGRAM_SPECS,
  getHullDiagramSpec,
  applyHullDiagramLayout,
} from '../../public/js/hull-diagram.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, '../../public');

const CANONICAL_HULLS = ['rocinante', 'nebulon_b', 'yamato', 'galactica', 'nx01'];
const WIRE_ALIAS_MAP = {
  corvette: 'rocinante',
  frigate: 'nebulon_b',
  dreadnought: 'yamato',
  battlestar: 'galactica',
  nx01: 'nx01',
};
const RCS_KEYS = [
  'bowPort', 'bowStarboard', 'sternPort', 'sternStarboard',
  'dorsalRoll', 'ventralRoll',
  'bowDorsal', 'bowVentral', 'sternDorsal', 'sternVentral',
];

function isInsideShieldEllipse(localX, localY) {
  // Hull <g> has transform="translate(10,14)"; shield ellipse center (120,145), rx=108, ry=134.
  const gx = localX + 10;
  const gy = localY + 14;
  const norm = ((gx - 120) / 108) ** 2 + ((gy - 145) / 134) ** 2;
  return norm <= 1.0;
}

function makeMockSvgDoc({ kebabCircles = true } = {}) {
  const elements = new Map();
  const makeEl = (id) => {
    const attrs = {};
    const setAttribute = vi.fn((k, v) => {
      attrs[k] = String(v);
    });
    const el = {
      id,
      attrs,
      setAttribute,
      getAttribute: (k) => attrs[k] ?? null,
    };
    elements.set(id, el);
    return el;
  };

  makeEl('rcs-ship-diagram');
  makeEl('helm-hull-outline');
  makeEl('helm-hull-detail');
  makeEl('enemy-ship-diagram');
  makeEl('enemy-hull-outline');
  makeEl('enemy-hull-detail');
  makeEl('enemy-main-drive');

  for (const w of ['railgun', 'laser', 'torpedo', 'flak']) {
    makeEl(`enemy-wpn-${w}`);
    makeEl(`enemy-wpn-${w}-label`);
  }

  const toKebab = (k) => k.replace(/([A-Z])/g, '-$1').toLowerCase();
  for (const key of RCS_KEYS) {
    const isPitch = key.endsWith('Dorsal') || key.endsWith('Ventral');
    const circleSuffix = kebabCircles && isPitch ? toKebab(key) : key;
    makeEl(`rcs-${circleSuffix}`);
    makeEl(`enemy-rcs-${circleSuffix}`);
    if (key.endsWith('Port') || key.endsWith('Starboard')) {
      makeEl(`rcs-nozzle-${key}`);
      makeEl(`enemy-rcs-nozzle-${key}`);
    } else {
      makeEl(`rcs-label-${key}`);
      makeEl(`enemy-rcs-label-${key}`);
    }
  }

  const doc = {
    getElementById: (id) => elements.get(id) || null,
  };
  return { elements, doc };
}

describe('HULL_DIAGRAM_SPECS & getHullDiagramSpec', () => {
  it('defines frozen specs for all 5 canonical hulls with all 10 RCS jets', () => {
    expect(Object.isFrozen(HULL_DIAGRAM_SPECS)).toBe(true);
    expect(Object.keys(HULL_DIAGRAM_SPECS).sort()).toEqual([...CANONICAL_HULLS].sort());

    for (const hullId of CANONICAL_HULLS) {
      const spec = HULL_DIAGRAM_SPECS[hullId];
      expect(spec.id).toBe(hullId);
      expect(typeof spec.outlinePath).toBe('string');
      expect(spec.outlinePath.startsWith('M ')).toBe(true);
      expect(spec.outlinePath.endsWith('Z')).toBe(true);
      expect(typeof spec.detailPath).toBe('string');
      expect(spec.detailPath.length).toBeGreaterThan(5);

      expect(Object.keys(spec.rcs).sort()).toEqual([...RCS_KEYS].sort());
      for (const wKey of ['railgun', 'laser', 'torpedo', 'flak']) {
        expect(spec.weapons[wKey]).toEqual(expect.objectContaining({
          x: expect.any(Number),
          y: expect.any(Number),
          tx: expect.any(Number),
          ty: expect.any(Number),
        }));
      }
      expect(spec.mainDrive).toEqual(expect.objectContaining({
        x: expect.any(Number),
        y: expect.any(Number),
        width: expect.any(Number),
        height: expect.any(Number),
      }));
    }
  });

  it('resolves all canonical IDs, wire aliases, mixed case, and defaults unknown to nebulon_b', () => {
    for (const hullId of CANONICAL_HULLS) {
      expect(getHullDiagramSpec(hullId).id).toBe(hullId);
      expect(getHullDiagramSpec(hullId.toUpperCase()).id).toBe(hullId);
    }
    for (const [alias, canonical] of Object.entries(WIRE_ALIAS_MAP)) {
      expect(getHullDiagramSpec(alias).id).toBe(canonical);
      expect(getHullDiagramSpec(` ${alias.toUpperCase()} `).id).toBe(canonical);
    }
    expect(getHullDiagramSpec(null).id).toBe('nebulon_b');
    expect(getHullDiagramSpec(undefined).id).toBe('nebulon_b');
    expect(getHullDiagramSpec('unknown_hull').id).toBe('nebulon_b');
  });

  it('keeps all RCS jets, nozzle tips, weapon markers, and main drive inside the 240x290 shield ellipse', () => {
    for (const hullId of CANONICAL_HULLS) {
      const spec = HULL_DIAGRAM_SPECS[hullId];
      for (const [key, jet] of Object.entries(spec.rcs)) {
        expect(isInsideShieldEllipse(jet.x, jet.y), `${hullId}.rcs.${key}`).toBe(true);
        if (jet.nozzle) {
          expect(isInsideShieldEllipse(jet.nozzle.x1, jet.nozzle.y1), `${hullId}.nozzle1.${key}`).toBe(true);
          expect(isInsideShieldEllipse(jet.nozzle.x2, jet.nozzle.y2), `${hullId}.nozzle2.${key}`).toBe(true);
        }
        if (jet.label) {
          expect(isInsideShieldEllipse(jet.label.x, jet.label.y), `${hullId}.label.${key}`).toBe(true);
        }
      }
      for (const [wKey, w] of Object.entries(spec.weapons)) {
        expect(isInsideShieldEllipse(w.x, w.y), `${hullId}.wpn.${wKey}`).toBe(true);
        expect(isInsideShieldEllipse(w.tx, w.ty), `${hullId}.wpnLabel.${wKey}`).toBe(true);
      }
      expect(isInsideShieldEllipse(spec.mainDrive.x, spec.mainDrive.y), `${hullId}.driveTL`).toBe(true);
      expect(
        isInsideShieldEllipse(spec.mainDrive.x + spec.mainDrive.width, spec.mainDrive.y + spec.mainDrive.height),
        `${hullId}.driveBR`
      ).toBe(true);
    }
  });

  it('enforces 3D-projected RCS placement invariants for Nebulon-B, NX-01, and Galactica', () => {
    const neb = HULL_DIAGRAM_SPECS.nebulon_b;
    expect(neb.rcs.dorsalRoll.y).toBeLessThan(70);
    expect(neb.rcs.ventralRoll.y).toBeLessThan(70);

    const nx = HULL_DIAGRAM_SPECS.nx01;
    expect(Math.abs(nx.rcs.sternPort.x - 110)).toBeGreaterThan(55);
    expect(Math.abs(nx.rcs.sternStarboard.x - 110)).toBeGreaterThan(55);
    expect(nx.rcs.sternDorsal.y).toBeGreaterThan(145);
    expect(nx.rcs.sternVentral.y).toBeGreaterThan(145);

    const gal = HULL_DIAGRAM_SPECS.galactica;
    expect(Math.abs(gal.rcs.ventralRoll.x - 110)).toBeGreaterThan(Math.abs(gal.rcs.dorsalRoll.x - 110));
  });
});

describe('applyHullDiagramLayout', () => {
  it('updates Helm SVG outline, detail, and all 10 RCS jets (including kebab-case pitch IDs)', () => {
    const { elements, doc } = makeMockSvgDoc({ kebabCircles: true });
    const svg = elements.get('rcs-ship-diagram');

    const applied = applyHullDiagramLayout(svg, 'corvette', { prefix: 'helm', doc });
    expect(applied.id).toBe('rocinante');
    expect(svg.getAttribute('data-hull')).toBe('rocinante');
    expect(elements.get('helm-hull-outline').getAttribute('d')).toBe(HULL_DIAGRAM_SPECS.rocinante.outlinePath);
    expect(elements.get('helm-hull-detail').getAttribute('d')).toBe(HULL_DIAGRAM_SPECS.rocinante.detailPath);
    expect(elements.get('rcs-bowPort').getAttribute('cx')).toBe('93.7');
    expect(elements.get('rcs-bowPort').getAttribute('cy')).toBe('47.6');
    expect(elements.get('rcs-nozzle-bowPort').getAttribute('x2')).toBe('83.7');
    expect(elements.get('rcs-bow-dorsal').getAttribute('cy')).toBe('74.3');
    expect(elements.get('rcs-label-bowDorsal').getAttribute('y')).toBe('88.3');
    expect(elements.get('rcs-dorsalRoll').getAttribute('cx')).toBe('82.8');

    // Should not touch enemy elements when prefix is 'helm'
    expect(elements.get('enemy-hull-outline').setAttribute).not.toHaveBeenCalled();
    expect(elements.get('enemy-main-drive').setAttribute).not.toHaveBeenCalled();
  });

  it('updates Enemy SVG outline, RCS jets, 4 weapon lights + labels, and main drive', () => {
    const { elements, doc } = makeMockSvgDoc({ kebabCircles: true });
    const svg = elements.get('enemy-ship-diagram');

    const applied = applyHullDiagramLayout(svg, 'nx01', { prefix: 'enemy', doc });
    expect(applied.id).toBe('nx01');
    expect(svg.getAttribute('data-hull')).toBe('nx01');
    expect(elements.get('enemy-hull-outline').getAttribute('d')).toBe(HULL_DIAGRAM_SPECS.nx01.outlinePath);
    expect(elements.get('enemy-hull-detail').getAttribute('d')).toBe(HULL_DIAGRAM_SPECS.nx01.detailPath);
    expect(elements.get('enemy-rcs-sternPort').getAttribute('cx')).toBe('50.2');
    expect(elements.get('enemy-rcs-stern-dorsal').getAttribute('cy')).toBe('157.3');
    expect(elements.get('enemy-wpn-railgun').getAttribute('x')).toBe('86.5');
    expect(elements.get('enemy-wpn-railgun-label').getAttribute('x')).toBe('92');
    expect(elements.get('enemy-wpn-flak-label').getAttribute('y')).toBe('124');
    expect(elements.get('enemy-main-drive').getAttribute('y')).toBe('170');
    expect(elements.get('enemy-main-drive').getAttribute('width')).toBe('28');
  });

  it('memoizes by (hullId, prefix) and re-applies only when hull or prefix changes', () => {
    const { elements, doc } = makeMockSvgDoc();
    const svg = elements.get('rcs-ship-diagram');
    const outline = elements.get('helm-hull-outline');

    applyHullDiagramLayout(svg, 'frigate', { prefix: 'helm', doc });
    expect(outline.setAttribute).toHaveBeenCalledTimes(1);

    // Canonical alias resolves to same hull -> memoized no-op
    applyHullDiagramLayout(svg, 'nebulon_b', { prefix: 'helm', doc });
    expect(outline.setAttribute).toHaveBeenCalledTimes(1);

    // Different hull -> re-applies
    applyHullDiagramLayout(svg, 'dreadnought', { prefix: 'helm', doc });
    expect(outline.setAttribute).toHaveBeenCalledTimes(2);
    expect(svg.getAttribute('data-hull')).toBe('yamato');

    // Different prefix -> re-applies
    applyHullDiagramLayout(svg, 'yamato', { prefix: 'enemy', doc });
    expect(elements.get('enemy-hull-outline').setAttribute).toHaveBeenCalledTimes(1);
  });

  it('is null-safe when svgEl, doc, or child SVG nodes are missing', () => {
    expect(applyHullDiagramLayout(null, 'yamato')).toBeNull();
    const sparseSvg = { setAttribute: vi.fn() };
    const sparseDoc = { getElementById: () => null };
    expect(() => applyHullDiagramLayout(sparseSvg, 'galactica', { prefix: 'enemy', doc: sparseDoc })).not.toThrow();
    expect(sparseSvg.setAttribute).toHaveBeenCalledWith('data-hull', 'galactica');
  });
});

describe('HTML, CSS, and Service Worker wiring', () => {
  it('registers /js/hull-diagram.js in public/sw.js APP_SHELL_ASSETS', () => {
    const sw = fs.readFileSync(path.join(publicDir, 'sw.js'), 'utf8');
    expect(sw).toContain("'/js/hull-diagram.js'");
  });

  it('uses <path> outlines with default nebulon_b geometry and all required IDs in public/index.html', () => {
    const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(publicDir, 'css/style.css'), 'utf8');

    expect(html).toContain('id="helm-hull-outline"');
    expect(html).toContain('id="helm-hull-detail"');
    expect(html).toContain('id="enemy-hull-outline"');
    expect(html).toContain('id="enemy-hull-detail"');
    expect(html).toContain(HULL_DIAGRAM_SPECS.nebulon_b.outlinePath);
    expect(html).toContain(HULL_DIAGRAM_SPECS.nebulon_b.detailPath);

    for (const id of [
      'rcs-nozzle-bowPort', 'rcs-nozzle-bowStarboard', 'rcs-nozzle-sternPort', 'rcs-nozzle-sternStarboard',
      'rcs-label-bowDorsal', 'rcs-label-bowVentral', 'rcs-label-sternDorsal', 'rcs-label-sternVentral',
      'rcs-label-dorsalRoll', 'rcs-label-ventralRoll',
      'enemy-rcs-nozzle-bowPort', 'enemy-rcs-nozzle-bowStarboard', 'enemy-rcs-nozzle-sternPort', 'enemy-rcs-nozzle-sternStarboard',
      'enemy-rcs-label-bowDorsal', 'enemy-rcs-label-bowVentral', 'enemy-rcs-label-sternDorsal', 'enemy-rcs-label-sternVentral',
      'enemy-rcs-label-dorsalRoll', 'enemy-rcs-label-ventralRoll',
      'enemy-wpn-railgun-label', 'enemy-wpn-laser-label', 'enemy-wpn-torpedo-label', 'enemy-wpn-flak-label',
    ]) {
      expect(html).toContain(`id="${id}"`);
    }

    expect(css).toMatch(/\.rcs-hull-line\s*\{[^}]*fill:\s*none/);
  });
});
