import { describe, it, expect, vi } from 'vitest';
import { SpectatorApp } from '../../public/js/spectator.js';
import { SpectatorCameraDirector } from '../../public/js/spectator-camera.js';

const VIEWPORT = { width: 1280, height: 720 };
const ship = (id, x, y, extra = {}) => ({ id, pos: { x, y, z: 0 }, hullHp: 500, destroyed: false, ...extra });

function makeOverlayApp() {
  const label = { textContent: '' };
  const classes = new Set();
  const app = Object.create(SpectatorApp.prototype);
  app.elMatchStatus = { querySelector: vi.fn(() => label) };
  app.elVictorOverlay = { classList: { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() } };
  app.elVictorTitle = { textContent: '' };
  app.elVictorSubtitle = { textContent: '' };
  app.elVictorBanner = {
    classList: { toggle: (c, f) => (f ? classes.add(c) : classes.delete(c)), has: (c) => classes.has(c) },
  };
  return { app, label, classes };
}

describe('WI-14 spectator multi-ship', () => {
  it('frames all six live ships with arbitrary ids and excludes destroyed ones', () => {
    const ships = {
      alpha: ship('alpha', -2400, 0),
      alpha_2: ship('alpha_2', -2000, 900),
      omega: ship('omega', 2600, -1800),
      omega_2: ship('omega_2', 2100, 700),
      sigma: ship('sigma', 0, 2100),
      sigma_2: ship('sigma_2', 300, -1500),
      wreck: ship('wreck', 9000, 9000, { destroyed: true, hullHp: 0 }),
    };
    const out = new SpectatorCameraDirector().update({ ships }, { hasEngagements: false, activeShipIds: [] }, VIEWPORT, 1 / 60);
    expect(out.cameraPos.x).toBeCloseTo(100, 5);
    expect(out.cameraPos.y).toBeCloseTo(150, 5);
  });

  it('is safe with one ship and with zero ships', () => {
    const d1 = new SpectatorCameraDirector();
    expect(() => d1.update({ ships: { solo: ship('solo', 10, 20) } }, { hasEngagements: false }, VIEWPORT, 1 / 60)).not.toThrow();
    const d0 = new SpectatorCameraDirector();
    expect(() => d0.update({ ships: {} }, { hasEngagements: false }, VIEWPORT, 1 / 60)).not.toThrow();
  });

  it('shows the sigma victor in a multi-ship mode with the victor-sigma banner', () => {
    const { app, label, classes } = makeOverlayApp();
    const snap = { state: 'gameover', winner: 'sigma', matchMode: '3v3', ships: { sigma: ship('sigma', 0, 0), sigma_2: ship('sigma_2', 5, 5) } };
    app.updateMatchStatus(snap);
    app.updateVictorOverlay(snap);
    expect(app.elVictorTitle.textContent).toBe('VICTOR: AURELIAN CONCORD');
    expect(app.elVictorSubtitle.textContent).toBe('TEAM SIGMA VICTORY');
    expect(label.textContent).toBe('VICTORY — AURELIAN CONCORD');
    expect(classes.has('victor-sigma')).toBe(true);
  });

  it('keeps 1v1 strings and clears the sigma class afterwards', () => {
    const { app, classes } = makeOverlayApp();
    app.updateVictorOverlay({ state: 'gameover', winner: 'sigma', matchMode: '2v2' });
    app.updateVictorOverlay({ state: 'gameover', winner: 'alpha' });
    expect(app.elVictorTitle.textContent).toBe('VICTOR: UNS HYPERION');
    expect(app.elVictorSubtitle.textContent).toBe('TEAM ALPHA VICTORY');
    expect(classes.has('victor-sigma')).toBe(false);
    expect(classes.has('victor-alpha')).toBe(true);
  });
});
