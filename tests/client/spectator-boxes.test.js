import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  ALLIANCE_COLORS,
  buildSpectatorShipCardData,
  drawSpectatorEngagementOverlay,
  SpectatorEngagementBoxes,
} from '../../public/js/spectator-boxes.js';
import { SpaceRenderer } from '../../public/js/renderer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, '../../public');

const hadDocument = 'document' in globalThis;
const hadWindow = 'window' in globalThis;
const prevDocument = globalThis.document;
const prevWindow = globalThis.window;

afterEach(() => {
  if (hadDocument) globalThis.document = prevDocument;
  else delete globalThis.document;
  if (hadWindow) globalThis.window = prevWindow;
  else delete globalThis.window;
});

function createMockElement(tag = 'div', id = '') {
  const classes = new Set();
  const children = [];
  const el = {
    tagName: tag.toUpperCase(),
    id,
    textContent: '',
    dataset: {},
    style: {},
    offsetWidth: 228,
    offsetHeight: 104,
    clientWidth: 1280,
    clientHeight: 720,
    width: 1280,
    height: 720,
    parentNode: null,
    children,
    classList: {
      add: (...cs) => cs.forEach((c) => classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      contains: (c) => classes.has(c),
    },
    appendChild(child) {
      children.push(child);
      child.parentNode = el;
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    remove() {
      el.parentNode?.removeChild(el);
    },
    getBoundingClientRect() {
      if (id === 'spectate-hud-corner' || classes.has('spectate-corner-stack')) {
        return { left: 18, top: 18, width: 420, height: 90 };
      }
      return { left: 0, top: 0, width: 228, height: 104 };
    },
    querySelector: () => null,
    setAttribute: vi.fn(),
  };
  return el;
}

function createMockCanvasCtx() {
  return {
    clearRect: vi.fn(),
    setTransform: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arc: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    setLineDash: vi.fn(),
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
  };
}

function createDomHarness() {
  const container = createMockElement('div', 'spectate-engagement-boxes');
  const canvas = createMockElement('canvas', 'spectate-engagement-canvas');
  const hudCorner = createMockElement('div', 'spectate-hud-corner');
  const ctx = createMockCanvasCtx();
  canvas.getContext = vi.fn(() => ctx);

  const byId = new Map([
    ['spectate-engagement-boxes', container],
    ['spectate-engagement-canvas', canvas],
    ['spectate-hud-corner', hudCorner],
  ]);

  const doc = {
    createElement: (tag) => createMockElement(tag),
    getElementById: (id) => byId.get(id) ?? null,
    querySelector: (sel) => (sel === '.spectate-corner-stack' ? hudCorner : null),
  };

  globalThis.document = doc;
  globalThis.window = { devicePixelRatio: 1 };

  return { container, canvas, hudCorner, ctx, doc };
}

function makeShip(id, overrides = {}) {
  return {
    id,
    name: `UNS ${id.toUpperCase()}`,
    team: id,
    alliance: overrides.alliance ?? id,
    hullClass: 'nebulon_b',
    hullHp: 900,
    maxHullHp: 1200,
    armor: 50,
    weaponsOnline: true,
    destroyed: false,
    pos: { x: 0, y: 0, z: 0 },
    shields: {
      hasShields: true,
      hp: { fore: 240, aft: 150, port: 150, starboard: 150 },
      maxHp: { fore: 300, aft: 200, port: 200, starboard: 200 },
      online: { fore: true, aft: true, port: true, starboard: true },
    },
    ...overrides,
  };
}

function parseTranslate3d(transformStr) {
  const match = /translate3d\(([-\d.]+)px,\s*([-\d.]+)px,\s*0\)/.exec(String(transformStr || ''));
  if (!match) return null;
  return { left: Number(match[1]), top: Number(match[2]) };
}

describe('buildSpectatorShipCardData', () => {
  it('extracts hull, shield, alliance, and ENGAGED status for serialized shielded hulls', () => {
    const ship = makeShip('alpha_1', {
      alliance: 'alpha',
      hullClass: 'nebulon_b',
      hullHp: 900,
      maxHullHp: 1200,
      shields: {
        hasShields: true,
        hp: { fore: 300, aft: 150, port: 150, starboard: 150 },
        maxHp: { fore: 300, aft: 200, port: 200, starboard: 200 },
        online: { fore: true, aft: true, port: true, starboard: true },
      },
    });

    const card = buildSpectatorShipCardData(ship);
    expect(card).toEqual({
      id: 'alpha_1',
      name: 'UNS ALPHA_1',
      alliance: 'alpha',
      hullClass: 'nebulon_b',
      hullPct: 75,
      hullHp: 900,
      maxHullHp: 1200,
      hasShields: true,
      shieldPct: 83, // (300+150+150+150) / 900 = 750/900 = 83%
      shieldsOnline: true,
      armor: 50,
      weaponsOnline: true,
      overheated: false,
      statusTag: 'ENGAGED',
    });
  });

  it('supports shieldless hulls (battlestar / nx01) with hasShields=false', () => {
    const galactica = makeShip('gamma_1', {
      alliance: 'gamma',
      hullClass: 'galactica',
      hasShields: false,
      hullHp: 3500,
      maxHullHp: 4200,
      armor: 180,
      shields: {
        hasShields: false,
        hp: { fore: 0, aft: 0, port: 0, starboard: 0 },
        maxHp: { fore: 0, aft: 0, port: 0, starboard: 0 },
        online: { fore: false, aft: false, port: false, starboard: false },
      },
    });

    const card = buildSpectatorShipCardData(galactica);
    expect(card.hasShields).toBe(false);
    expect(card.shieldPct).toBe(0);
    expect(card.shieldsOnline).toBe(false);
    expect(card.armor).toBe(180);
    expect(card.statusTag).toBe('ENGAGED');
  });

  it('reports CRITICAL, WEAPONS DOWN, SHIELDS DOWN, and OVERHEAT status tags', () => {
    expect(buildSpectatorShipCardData(makeShip('a', { hullHp: 200, maxHullHp: 1000 })).statusTag).toBe('CRITICAL');
    expect(buildSpectatorShipCardData(makeShip('b', { weaponsOnline: false })).statusTag).toBe('WEAPONS DOWN');
    expect(buildSpectatorShipCardData(makeShip('c', {
      shields: {
        hasShields: true,
        hp: { fore: 0, aft: 0, port: 0, starboard: 0 },
        maxHp: { fore: 200, aft: 200, port: 200, starboard: 200 },
        online: { fore: false, aft: false, port: false, starboard: false },
      },
    })).statusTag).toBe('SHIELDS DOWN');
    expect(buildSpectatorShipCardData(makeShip('d', {
      thermal: { laser: { overheated: true } },
    })).statusTag).toBe('OVERHEAT');
  });
});

describe('drawSpectatorEngagementOverlay', () => {
  it('clears canvas, draws reticle brackets and 2-segment elbowed leader lines colored by alliance', () => {
    const ctx = createMockCanvasCtx();
    const links = [
      {
        key: 'alpha',
        alliance: 'alpha',
        color: ALLIANCE_COLORS.alpha,
        shipScreenX: 420,
        shipScreenY: 280,
        screenRadius: 24,
        side: 'left',
        boxRect: { left: 12, top: 130, width: 228, height: 104 },
      },
      {
        key: 'omega',
        alliance: 'omega',
        color: ALLIANCE_COLORS.omega,
        shipScreenX: 840,
        shipScreenY: 360,
        screenRadius: 28,
        side: 'right',
        boxRect: { left: 1040, top: 20, width: 228, height: 104 },
      },
    ];

    drawSpectatorEngagementOverlay(ctx, 1280, 720, links);

    expect(ctx.clearRect).toHaveBeenCalledWith(0, 0, 1280, 720);
    // Reticle + leader line = 2 strokes per link (4 total)
    expect(ctx.stroke).toHaveBeenCalledTimes(4);
    // 2 terminal dots per link (4 total)
    expect(ctx.arc).toHaveBeenCalledTimes(4);
    expect(ctx.fill).toHaveBeenCalledTimes(4);

    // First elbowed line goes start -> (midX, startY) -> end
    expect(ctx.lineTo).toHaveBeenCalledWith(240, 226);
    expect(ctx.fillStyle).toBe(ALLIANCE_COLORS.omega);
  });
});

describe('SpectatorEngagementBoxes', () => {
  it('renders cards only for alive, visible, engaging ships and avoids HUD obstacle without overlap', () => {
    const { container, ctx, doc } = createDomHarness();
    const boxes = new SpectatorEngagementBoxes({ doc, container, canvas: doc.getElementById('spectate-engagement-canvas') });

    const projections = {
      alpha_1: { visible: true, inFrustum: true, screenX: 300, screenY: 260, screenRadius: 24, depth: 500 },
      omega_1: { visible: true, inFrustum: true, screenX: 920, screenY: 340, screenRadius: 24, depth: 520 },
      alpha_2: { visible: true, inFrustum: true, screenX: 350, screenY: 500, screenRadius: 24, depth: 600 },
      gamma_1: { visible: false, inFrustum: false, screenX: -9999, screenY: -9999, screenRadius: 0, depth: -50 },
      delta_1: { visible: true, inFrustum: true, screenX: 800, screenY: 400, screenRadius: 24, depth: 600 },
      epsilon_1: { visible: true, inFrustum: true, screenX: 980, screenY: 480, screenRadius: 24, depth: 650 },
    };

    const renderer = {
      width: 1280,
      height: 720,
      projectWorldToScreen: vi.fn((pos) => projections[pos.tag]),
    };

    const snapshot = {
      state: 'playing',
      replayActive: false,
      ships: {
        alpha_1: makeShip('alpha_1', { alliance: 'alpha', pos: { tag: 'alpha_1', x: -300, y: 0, z: 0 } }),
        omega_1: makeShip('omega_1', { alliance: 'omega', pos: { tag: 'omega_1', x: 300, y: 0, z: 0 } }),
        alpha_2: makeShip('alpha_2', { alliance: 'alpha', pos: { tag: 'alpha_2', x: -250, y: 300, z: 0 } }), // not engaging
        gamma_1: makeShip('gamma_1', { alliance: 'gamma', pos: { tag: 'gamma_1', x: 0, y: -900, z: 0 } }), // behind camera
        delta_1: makeShip('delta_1', { alliance: 'delta', destroyed: true, hullHp: 0, pos: { tag: 'delta_1', x: 200, y: 200, z: 0 } }), // dead
        epsilon_1: makeShip('epsilon_1', { alliance: 'epsilon', pos: { tag: 'epsilon_1', x: 400, y: 200, z: 0 } }),
      },
    };

    const engagementState = {
      hasEngagements: true,
      activeShipIds: new Set(['alpha_1', 'omega_1', 'gamma_1', 'delta_1', 'epsilon_1']),
    };

    const links = boxes.update(snapshot, engagementState, renderer, { width: 1280, height: 720 }, 100);

    // Only alpha_1, omega_1, epsilon_1 are alive, engaging, and visible in front of camera
    expect(container.children.map((el) => el.dataset.shipId).sort()).toEqual(['alpha_1', 'epsilon_1', 'omega_1']);
    expect(links).toHaveLength(3);
    expect(ctx.clearRect).toHaveBeenCalled();

    // Check alliance classes & non-overlapping geometry & HUD corner avoidance
    const rects = container.children.map((el) => {
      const pos = parseTranslate3d(el.style.transform);
      return {
        id: el.dataset.shipId,
        left: pos.left,
        top: pos.top,
        width: 228,
        height: 104,
      };
    });

    const alphaEl = container.children.find((el) => el.dataset.shipId === 'alpha_1');
    expect(alphaEl.classList.contains('alliance-alpha')).toBe(true);

    const hudObstacle = { left: 18, top: 18, width: 420, height: 90 };
    for (const r of rects) {
      const overlapsHudX = r.left < hudObstacle.left + hudObstacle.width + 8 && r.left + r.width + 8 > hudObstacle.left;
      const overlapsHudY = r.top < hudObstacle.top + hudObstacle.height + 8 && r.top + r.height + 8 > hudObstacle.top;
      expect(overlapsHudX && overlapsHudY).toBe(false);
    }

    // No pair of boxes may overlap each other
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i];
        const b = rects[j];
        const overlapX = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
        const overlapY = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
        expect(overlapX <= 0 || overlapY <= 0).toBe(true);
      }
    }

    // Also verify left-column placement specifically avoids the top-left HUD obstacle
    // by adding enough ships to occupy both edges
    const manyShips = {};
    const manyIds = [];
    for (let i = 1; i <= 8; i++) {
      const sid = `ship_${i}`;
      manyIds.push(sid);
      manyShips[sid] = makeShip(sid, { alliance: 'alpha', pos: { tag: sid, x: i * 100, y: 0, z: 0 } });
    }
    const manyRenderer = {
      width: 1280,
      height: 720,
      projectWorldToScreen: () => ({ visible: true, inFrustum: true, screenX: 250, screenY: 300, screenRadius: 24, depth: 500 }),
    };
    boxes.clear();
    boxes.update(
      { state: 'playing', replayActive: false, ships: manyShips },
      { hasEngagements: true, activeShipIds: manyIds },
      manyRenderer,
      { width: 1280, height: 720 },
      200
    );
    const leftBoxes = container.children
      .map((el) => ({ id: el.dataset.shipId, ...parseTranslate3d(el.style.transform), width: 228, height: 104 }))
      .filter((r) => r.left < 640);
    expect(leftBoxes.length).toBeGreaterThan(0);
    for (const r of leftBoxes) {
      expect(r.top).toBeGreaterThanOrEqual(116);
    }
  });

  it('hides and clears DOM cards and canvas during replayActive, gameover, or no engagements', () => {
    const { container, ctx, doc } = createDomHarness();
    const boxes = new SpectatorEngagementBoxes({ doc, container, canvas: doc.getElementById('spectate-engagement-canvas') });

    const renderer = {
      width: 1280,
      height: 720,
      projectWorldToScreen: () => ({ visible: true, inFrustum: true, screenX: 600, screenY: 360, screenRadius: 24, depth: 500 }),
    };

    const baseSnapshot = {
      state: 'playing',
      replayActive: false,
      ships: {
        alpha: makeShip('alpha'),
        omega: makeShip('omega'),
      },
    };
    const eng = { hasEngagements: true, activeShipIds: ['alpha', 'omega'] };

    boxes.update(baseSnapshot, eng, renderer, { width: 1280, height: 720 }, 100);
    expect(container.children).toHaveLength(2);

    // replayActive clears
    ctx.clearRect.mockClear();
    boxes.update({ ...baseSnapshot, replayActive: true }, eng, renderer, { width: 1280, height: 720 }, 200);
    expect(container.children).toHaveLength(0);
    expect(ctx.clearRect).toHaveBeenCalled();

    // Repopulate then gameover clears
    boxes.update(baseSnapshot, eng, renderer, { width: 1280, height: 720 }, 300);
    expect(container.children).toHaveLength(2);
    ctx.clearRect.mockClear();
    boxes.update({ ...baseSnapshot, state: 'gameover' }, eng, renderer, { width: 1280, height: 720 }, 400);
    expect(container.children).toHaveLength(0);
    expect(ctx.clearRect).toHaveBeenCalled();

    // Repopulate then hasEngagements=false clears
    boxes.update(baseSnapshot, eng, renderer, { width: 1280, height: 720 }, 500);
    expect(container.children).toHaveLength(2);
    boxes.update(baseSnapshot, { hasEngagements: false, activeShipIds: [] }, renderer, { width: 1280, height: 720 }, 600);
    expect(container.children).toHaveLength(0);
  });
});

describe('SpaceRenderer cameraAngles & Spectator DOM assets', () => {
  it('supports explicit cameraAngles in updateCamera3D with world Z-up and forwards them from render()', () => {
    const canvas = createMockElement('canvas', 'space-canvas');
    const renderer = new SpaceRenderer(canvas);

    // Default backward-compatible call keeps Y-up
    renderer.updateCamera3D({ x: 0, y: 0, z: 0 }, 0.5, false);
    expect(renderer.camera3d.up.x).toBe(0);
    expect(renderer.camera3d.up.y).toBe(1);
    expect(renderer.camera3d.up.z).toBe(0);

    // Explicit cameraAngles switches to Z-up so 360-deg sweeps never flip horizon
    renderer.updateCamera3D({ x: 100, y: 200, z: 50 }, 0.5, false, { pitch: 0.6, azimuth: Math.PI });
    expect(renderer.camera3d.up.x).toBe(0);
    expect(renderer.camera3d.up.y).toBe(0);
    expect(renderer.camera3d.up.z).toBe(1);

    // render() forwards options.cameraAngles
    const spy = vi.spyOn(renderer, 'updateCamera3D');
    const angles = { pitch: 0.72, azimuth: 1.25 };
    renderer.render({ tick: 1, state: 'playing', ships: {}, sector: {}, slowMoActive: false }, {
      dt: 0.016,
      cameraPos: { x: 0, y: 0, z: 0 },
      zoom: 0.4,
      cameraAngles: angles,
    });
    expect(spy).toHaveBeenCalledWith({ x: 0, y: 0, z: 0 }, 0.4, false, angles);
  });

  it('includes spectator engagement canvas, box container, and alliance CSS styles', () => {
    const html = fs.readFileSync(path.join(publicDir, 'spectate.html'), 'utf8');
    const css = fs.readFileSync(path.join(publicDir, 'css/style.css'), 'utf8');

    expect(html).toContain('id="spectate-engagement-canvas"');
    expect(html).toContain('id="spectate-engagement-boxes"');
    expect(css).toContain('.spectate-engagement-canvas');
    expect(css).toContain('.spectate-engagement-boxes');
    expect(css).toContain('.spectate-ship-box');
    for (const alliance of ['alpha', 'omega', 'gamma', 'delta', 'epsilon', 'zeta']) {
      expect(css).toContain(`.alliance-${alliance}`);
    }
  });
});
