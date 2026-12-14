import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  SpectatorEngagementBoxes,
  computeSpectatorTeamRegions,
  getSpectatorTeamKey,
} from '../../public/js/spectator-boxes.js';

const W = 1280;
const H = 720;
const BOX_W = 228;

function el(tag = 'div') {
  const classes = new Set();
  const children = [];
  const e = {
    tagName: tag.toUpperCase(), textContent: '', dataset: {}, style: {}, children, parentNode: null,
    offsetWidth: BOX_W,
    classList: { add: (...c) => c.forEach((x) => classes.add(x)), remove: (...c) => c.forEach((x) => classes.delete(x)), contains: (c) => classes.has(c) },
    appendChild(c) { children.push(c); c.parentNode = e; return c; },
    removeChild(c) { const i = children.indexOf(c); if (i >= 0) children.splice(i, 1); c.parentNode = null; return c; },
    remove() { e.parentNode?.removeChild(e); },
    setAttribute: vi.fn(),
    querySelector: () => null,
  };
  return e;
}

const hadDocument = 'document' in globalThis;
const prevDocument = globalThis.document;
afterEach(() => {
  if (hadDocument) globalThis.document = prevDocument;
  else delete globalThis.document;
});

function harness() {
  const container = el();
  const doc = { createElement: (t) => el(t), getElementById: () => null, querySelector: () => null };
  globalThis.document = doc;
  const boxes = new SpectatorEngagementBoxes({
    doc, container, canvas: null, hudCornerEl: null,
    obstacles: [{ left: 12, top: 12, width: 440, height: 104 }],
  });
  return { boxes, container };
}

function ship(id, alliance, x) {
  return {
    id, team: id, alliance, hullClass: 'nebulon_b', hullHp: 900, maxHullHp: 1200, weaponsOnline: true, destroyed: false,
    pos: { x, y: 0, z: 0, tag: id },
    shields: { hasShields: true, hp: { fore: 1, aft: 1, port: 1, starboard: 1 }, maxHp: { fore: 1, aft: 1, port: 1, starboard: 1 }, online: {} },
  };
}

function run(ships, extra = {}) {
  const { boxes, container } = harness();
  const snapshot = { state: 'playing', ships: Object.fromEntries(ships.map((s) => [s.id, s])), ...extra };
  // Every ship projects to the screen position matching its world x, so "screen side" differs from team.
  const renderer = {
    width: W, height: H,
    projectWorldToScreen: (pos) => ({ visible: true, inFrustum: true, screenX: pos.x, screenY: 360, screenRadius: 20 }),
  };
  boxes.update(snapshot, { hasEngagements: true, activeShipIds: ships.map((s) => s.id) }, renderer, { width: W, height: H }, 0);
  const rects = {};
  for (const c of container.children) {
    const m = /translate3d\(([-\d.]+)px,\s*([-\d.]+)px/.exec(c.style.transform);
    rects[c.dataset.shipId] = { left: Number(m[1]), top: Number(m[2]) };
  }
  return { rects, boxes };
}

const isLeft = (r) => r.left + BOX_W / 2 < W / 2;
const isTop = (r) => r.top + 98 <= H / 2;
const isBottom = (r) => r.top >= H / 2;

describe('spectator engagement boxes grouped by team', () => {
  it('team keys come from the alliance or the id prefix', () => {
    expect(getSpectatorTeamKey({ id: 'omega_2' })).toBe('omega');
    expect(getSpectatorTeamKey({ id: 'x', alliance: 'Sigma' })).toBe('sigma');
  });

  it('does not group in ffa or with a single team', () => {
    expect(computeSpectatorTeamRegions({ matchMode: 'ffa', ships: { a: ship('alpha_1', 'alpha', 0), b: ship('omega_1', 'omega', 0) } })).toBeNull();
    expect(computeSpectatorTeamRegions({ ships: { a: ship('alpha_1', 'alpha', 0), b: ship('alpha_2', 'alpha', 0) } })).toBeNull();
  });

  it('two teams: alpha always on the left, omega always on the right, whatever the screen position', () => {
    const { rects } = run([
      ship('alpha_1', 'alpha', 1100), ship('alpha_2', 'alpha', 1000), ship('alpha_3', 'alpha', 900),
      ship('omega_1', 'omega', 100), ship('omega_2', 'omega', 200), ship('omega_3', 'omega', 300),
    ]);
    for (const id of ['alpha_1', 'alpha_2', 'alpha_3']) expect(isLeft(rects[id])).toBe(true);
    for (const id of ['omega_1', 'omega_2', 'omega_3']) expect(isLeft(rects[id])).toBe(false);
  });

  it('three teams: top-left, top-right and bottom-left', () => {
    const { rects } = run([
      ship('alpha_1', 'alpha', 1200), ship('alpha_2', 'alpha', 1100),
      ship('omega_1', 'omega', 100), ship('omega_2', 'omega', 150),
      ship('sigma_1', 'sigma', 1200), ship('sigma_2', 'sigma', 640),
    ]);
    for (const id of ['alpha_1', 'alpha_2']) { expect(isLeft(rects[id])).toBe(true); expect(isTop(rects[id])).toBe(true); }
    for (const id of ['omega_1', 'omega_2']) { expect(isLeft(rects[id])).toBe(false); expect(isTop(rects[id])).toBe(true); }
    for (const id of ['sigma_1', 'sigma_2']) { expect(isLeft(rects[id])).toBe(true); expect(isBottom(rects[id])).toBe(true); }
    const all = Object.values(rects);
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      const a = all[i]; const b = all[j];
      const ox = Math.min(a.left + BOX_W, b.left + BOX_W) - Math.max(a.left, b.left);
      const oy = Math.min(a.top + 104, b.top + 104) - Math.max(a.top, b.top);
      expect(ox <= 0 || oy <= 0).toBe(true);
    }
  });

  it('ffa keeps the ungrouped behaviour (side follows the ship on screen)', () => {
    const { rects } = run([ship('ship_1', 'alpha', 1100), ship('ship_2', 'omega', 100)], { matchMode: 'ffa' });
    expect(isLeft(rects.ship_1)).toBe(false);
    expect(isLeft(rects.ship_2)).toBe(true);
  });
});
