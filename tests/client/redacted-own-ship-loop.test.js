/**
 * Regression: switching seats (e.g. to the other team) briefly leaves the client holding a
 * snapshot scoped to its OLD audience, where its new own ship is a redacted enemy with
 * `pos: null` (Gotcha #92). That used to throw in WeaponsController.updateEnemyVector inside
 * the bridge rAF loop, which killed the loop and left a permanent black screen.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { WeaponsController } from '../../public/js/controls-weapons.js';

function makeEl() {
  const classes = new Set();
  return {
    textContent: '',
    style: {},
    classList: {
      add: (c) => classes.add(c),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      contains: (c) => classes.has(c),
    },
  };
}

describe('redacted own ship (pos: null) does not crash the bridge', () => {
  it('updateEnemyVector treats a null own-ship pos as obscured instead of throwing', () => {
    const ids = ['weapons-enemy-vector', 'weapons-enemy-status', 'weapons-enemy-arrow', 'weapons-enemy-bearing', 'weapons-enemy-velocity'];
    const els = new Map(ids.map((id) => [id, makeEl()]));
    const origDoc = globalThis.document;
    globalThis.document = { getElementById: (id) => els.get(id) || null, querySelectorAll: () => [] };
    try {
      const weapons = new WeaponsController({ myTeam: 'omega' });
      const redactedOwn = { pos: null, vel: null, angle: 0, pitch: 0 };
      const enemy = { pos: { x: 500, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, destroyed: false };
      expect(() => weapons.updateEnemyVector(redactedOwn, enemy)).not.toThrow();
      expect(els.get('weapons-enemy-vector').classList.contains('obscured')).toBe(true);
      weapons.destroy();
    } finally {
      globalThis.document = origDoc;
    }
  });

  it('bridge and spectator rAF loops reschedule even when a frame throws', () => {
    const main = readFileSync(new URL('../../public/js/main.js', import.meta.url), 'utf8');
    expect(main).toMatch(/try \{\s*sampleOk = this\._renderFrame\(now, dt\);\s*\} catch/);
    const spec = readFileSync(new URL('../../public/js/spectator.js', import.meta.url), 'utf8');
    expect(spec).toMatch(/renderLoop\(\) \{\s*try \{\s*this\._renderLoopFrame\(\);/);
  });

  it('spectator renderLoop keeps scheduling frames after a frame error', async () => {
    const { SpectatorApp } = await import('../../public/js/spectator.js');
    const app = Object.create(SpectatorApp.prototype);
    app._renderLoopFrame = () => { throw new Error('boom'); };
    const raf = vi.fn();
    const origRaf = globalThis.requestAnimationFrame;
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    globalThis.requestAnimationFrame = raf;
    try {
      expect(() => app.renderLoop()).not.toThrow();
      expect(raf).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.requestAnimationFrame = origRaf;
      errSpy.mockRestore();
    }
  });
});
