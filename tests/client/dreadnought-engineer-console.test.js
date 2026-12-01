import { describe, it, expect, afterEach } from 'vitest';
import * as THREE from 'three';
import { ConduitGrid10x10 } from '../../src/systems/grid-10x10.js';
import {
  EngineerController,
  DREADNOUGHT_CANVAS_WIDTH,
  DREADNOUGHT_CANVAS_HEIGHT,
  DREADNOUGHT_GRID_ROWS,
  DREADNOUGHT_GRID_COLS,
  DREADNOUGHT_TILE_SIZE,
  DREADNOUGHT_NS_BOX_W,
  DREADNOUGHT_NS_BOX_H,
  DREADNOUGHT_WE_BOX_W,
  DREADNOUGHT_WE_BOX_H,
  DREADNOUGHT_BOX_GAP,
  DREADNOUGHT_DRONE_BOX_W,
  DREADNOUGHT_EXTERNAL_SYSTEMS,
  CANVAS_WIDTH,
  CANVAS_HEIGHT,
  getPerimeterBoxRect,
  getCornerDroneBoxRect,
  getComponentHealth,
} from '../../public/js/controls-engineer.js';
import {
  WeaponsController,
  getEnemyWeaponStatus,
  buildEnemyDamageReport,
} from '../../public/js/controls-weapons.js';
import { SpaceRenderer } from '../../public/js/renderer.js';
import { GameRoom } from '../../src/server/game-room.js';

function makeMockClassList() {
  const set = new Set();
  return {
    add: (...cls) => cls.forEach(c => set.add(c)),
    remove: (...cls) => cls.forEach(c => set.delete(c)),
    toggle: (c, force) => {
      if (force === undefined) {
        if (set.has(c)) { set.delete(c); return false; }
        set.add(c); return true;
      }
      if (force) set.add(c); else set.delete(c);
      return Boolean(force);
    },
    contains: (c) => set.has(c),
  };
}

function makeMockElement(extra = {}) {
  return {
    textContent: '',
    className: '',
    title: '',
    disabled: false,
    dataset: {},
    style: {},
    children: [],
    classList: makeMockClassList(),
    attributes: {},
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return this.attributes[k] ?? null; },
    appendChild(child) { this.children.push(child); return child; },
    remove() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    ...extra,
  };
}

function setupMockDocument() {
  const prevDoc = globalThis.document;
  const noop = () => {};
  const ctx = {
    fillStyle: '', strokeStyle: '', lineWidth: 1, font: '',
    textAlign: 'left', textBaseline: 'alphabetic', shadowColor: '', shadowBlur: 0, globalAlpha: 1,
    save: noop, restore: noop, clearRect: noop, fillRect: noop, strokeRect: noop,
    beginPath: noop, moveTo: noop, lineTo: noop, quadraticCurveTo: noop, arc: noop,
    fill: noop, stroke: noop, fillText: noop, strokeText: noop,
    translate: noop, rotate: noop, setLineDash: noop, createRadialGradient: () => ({ addColorStop: noop }),
  };

  const canvas = makeMockElement({
    width: CANVAS_WIDTH,
    height: CANVAS_HEIGHT,
    getContext: () => ctx,
  });
  const titleEl = makeMockElement({ textContent: '14x10 POWER CONDUIT MATRIX' });
  const boostList = makeMockElement();
  const ids = {
    'engineer-grid-canvas': canvas,
    'eng-drone-bay-status': makeMockElement(),
    'eng-reactor-cooling': makeMockElement(),
    'eng-reactor-output': makeMockElement(),
    'eng-system-boost-list': boostList,
  };

  const pips = ['laser_f1', 'laser_f2', 'laser_f3', 'laser_a1', 'laser_a2'].map(id =>
    makeMockElement({ dataset: { turretId: id } })
  );
  const stripEl = makeMockElement();
  const bowBtn = makeMockElement();
  ids['weapons-turret-pips'] = stripEl;
  ids['turret-bearing-count'] = makeMockElement();
  ids['btn-request-bow-align'] = bowBtn;
  ids['railgun-row-name'] = makeMockElement();
  ids['railgun-row-status'] = makeMockElement();
  ids['btn-railgun-charge'] = makeMockElement();
  ids['btn-select-flak'] = makeMockElement();
  ids['weapon-row-flak'] = makeMockElement();
  ids['flak-status-text'] = makeMockElement();
  ids['btn-fire-flak'] = makeMockElement();
  ids['flak-cooldown'] = makeMockElement();

  globalThis.document = {
    getElementById: (id) => ids[id] ?? null,
    querySelector: (sel) => (sel === '#console-engineer .panel-title' ? titleEl : null),
    querySelectorAll: (sel) => (sel === '#weapons-turret-pips .turret-pip' ? pips : []),
    createElement: (tag) => makeMockElement({ tagName: tag.toUpperCase() }),
  };

  return {
    canvas,
    titleEl,
    pips,
    ids,
    restore() { globalThis.document = prevDoc; },
  };
}

function makeShipFromGrid(hullClass) {
  const grid = new ConduitGrid10x10(hullClass);
  const pm = grid.solvePowerFlow();
  const ser = grid.serialize();
  return {
    hullClass,
    grid: ser,
    powerMap: pm,
    drones: [
      { id: 1, state: 'idle' },
      { id: 2, state: 'idle' },
      { id: 3, state: 'idle' },
      { id: 4, state: 'idle' },
    ],
  };
}

function rectsOverlap(a, b) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

describe('Dreadnought Engineer & Gunnery Console UI', () => {
  let cleanup = null;

  afterEach(() => {
    if (cleanup) {
      cleanup();
      cleanup = null;
    }
  });

  it('EngineerController dynamically switches canvas geometry, CSS class, and title between Frigate (14x10) and Dreadnought (21x11)', () => {
    const dom = setupMockDocument();
    cleanup = () => dom.restore();

    const eng = new EngineerController({ isActive: false });
    const frig = makeShipFromGrid('frigate');
    eng.updateHUD(frig);
    expect(eng.isDualGrid).toBe(false);
    expect(eng.canvasWidth).toBe(CANVAS_WIDTH);
    expect(eng.gridRows).toBe(10);
    expect(eng.gridCols).toBe(14);
    expect(dom.canvas.width).toBe(1280);
    expect(dom.canvas.classList.contains('dreadnought-grid')).toBe(false);
    expect(dom.titleEl.textContent).toBe('14x10 POWER CONDUIT MATRIX');

    const dn = makeShipFromGrid('dreadnought');
    eng.updateHUD(dn);
    expect(eng.isDualGrid).toBe(true);
    expect(eng.canvasWidth).toBe(DREADNOUGHT_CANVAS_WIDTH);
    expect(eng.canvasHeight).toBe(DREADNOUGHT_CANVAS_HEIGHT);
    expect(eng.gridRows).toBe(DREADNOUGHT_GRID_ROWS);
    expect(eng.gridCols).toBe(DREADNOUGHT_GRID_COLS);
    expect(eng.tileSize).toBe(DREADNOUGHT_TILE_SIZE);
    expect(eng.externalSystems).toHaveLength(16);
    expect(dom.canvas.width).toBe(1480);
    expect(dom.canvas.height).toBe(820);
    expect(dom.canvas.classList.contains('dreadnought-grid')).toBe(true);
    expect(dom.titleEl.textContent).toBe('DUAL 10x11 DREADNOUGHT CONDUIT MATRIX');

    // Switching back restores 1280x820 standard matrix
    eng.updateHUD(frig);
    expect(eng.isDualGrid).toBe(false);
    expect(dom.canvas.width).toBe(1280);
    expect(dom.canvas.classList.contains('dreadnought-grid')).toBe(false);
    expect(dom.titleEl.textContent).toBe('14x10 POWER CONDUIT MATRIX');
  });

  it('all 16 Dreadnought perimeter boxes and 4 corner drone boxes fit inside 1480x820 with zero overlap', () => {
    const offX = (DREADNOUGHT_CANVAS_WIDTH - DREADNOUGHT_GRID_COLS * DREADNOUGHT_TILE_SIZE) / 2;
    const offY = (DREADNOUGHT_CANVAS_HEIGHT - DREADNOUGHT_GRID_ROWS * DREADNOUGHT_TILE_SIZE) / 2;
    const dims = {
      gridRows: DREADNOUGHT_GRID_ROWS,
      gridCols: DREADNOUGHT_GRID_COLS,
      nsBoxW: DREADNOUGHT_NS_BOX_W,
      nsBoxH: DREADNOUGHT_NS_BOX_H,
      weBoxW: DREADNOUGHT_WE_BOX_W,
      weBoxH: DREADNOUGHT_WE_BOX_H,
      boxGap: DREADNOUGHT_BOX_GAP,
    };

    const rects = DREADNOUGHT_EXTERNAL_SYSTEMS.map(sys => ({
      name: sys.key,
      ...getPerimeterBoxRect(sys, offX, offY, DREADNOUGHT_TILE_SIZE, 112, dims),
    }));
    for (let i = 0; i < 4; i++) {
      rects.push({
        name: `drone_${i}`,
        ...getCornerDroneBoxRect(i, DREADNOUGHT_CANVAS_WIDTH, DREADNOUGHT_CANVAS_HEIGHT, DREADNOUGHT_DRONE_BOX_W),
      });
    }

    expect(rects).toHaveLength(20);
    for (const r of rects) {
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.x + r.width).toBeLessThanOrEqual(DREADNOUGHT_CANVAS_WIDTH);
      expect(r.y + r.height).toBeLessThanOrEqual(DREADNOUGHT_CANVAS_HEIGHT);
    }
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        expect(rectsOverlap(rects[i], rects[j])).toBe(false);
      }
    }
  });

  it('void seam cells ignore pointer clicks while bridge and sub-grid conduits rotate', () => {
    const dom = setupMockDocument();
    cleanup = () => dom.restore();

    const sent = [];
    const eng = new EngineerController({ isActive: false, send: (m) => sent.push(m) });
    eng.isActive = true;
    eng.updateHUD(makeShipFromGrid('dreadnought'));

    // Click void cell (row=0, col=10) -> ignored
    const voidX = eng.gridOffsetX + 10 * eng.tileSize + eng.tileSize / 2;
    const voidY = eng.gridOffsetY + 0 * eng.tileSize + eng.tileSize / 2;
    expect(eng.handleGridPointAction(voidX, voidY, dom.canvas)).toBe(false);
    expect(sent).toHaveLength(0);

    // Click bridge cell (row=2, col=10) -> rotates
    const bridgeY = eng.gridOffsetY + 2 * eng.tileSize + eng.tileSize / 2;
    expect(eng.handleGridPointAction(voidX, bridgeY, dom.canvas)).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({
      type: 'engineer_input',
      action: 'rotate_tile',
      actionType: 'rotate_tile',
      row: 2,
      col: 10,
    });
  });

  it('getComponentHealth resolves individual laser turret and dual flak health', () => {
    const ship = {
      weapons: {
        laserHealth: 90,
        flakHealth: 75,
        turrets: [
          { id: 'laser_f1', systemKey: 'weapons_laser_f1', health: 42 },
          { id: 'laser_a2', systemKey: 'weapons_laser_a2', health: 100 },
        ],
        flakSides: {
          port: { health: 33 },
          starboard: { health: 88 },
        },
      },
    };
    expect(getComponentHealth(ship, 'weapons_laser_f1')).toBe(42);
    expect(getComponentHealth(ship, 'weapons_laser_a2')).toBe(100);
    expect(getComponentHealth(ship, 'weapons_flak_port')).toBe(33);
    expect(getComponentHealth(ship, 'weapons_flak_starboard')).toBe(88);
  });

  it('WeaponsController gates & enemy telemetry handle per-turret lasers and dual port/starboard flak', () => {
    const dom = setupMockDocument();
    cleanup = () => dom.restore();

    const wc = new WeaponsController({ isActive: false });
    const baseDn = {
      hullClass: 'dreadnought',
      hullHp: 2400,
      maxHullHp: 2400,
      targetAvailable: true,
      weaponsOnline: true,
      powerMap: {
        weapons_laser_f1: 0,
        weapons_laser_f2: 0.7,
        weapons_laser_f3: 0.7,
        weapons_laser_a1: 0.7,
        weapons_laser_a2: 0.7,
        weapons_flak_port: 0,
        weapons_flak_starboard: 0.7,
        weapons_railgun: 0.7,
        weapons_torpedo: 0.7,
      },
      weapons: {
        turrets: [
          { id: 'laser_f1', systemKey: 'weapons_laser_f1', inArc: true, onTarget: true, powered: false, disabled: false, health: 100, overheated: false, failed: false },
          { id: 'laser_f2', systemKey: 'weapons_laser_f2', inArc: true, onTarget: true, powered: true, disabled: false, health: 100, overheated: true, failed: false },
          { id: 'laser_f3', systemKey: 'weapons_laser_f3', inArc: false, onTarget: false, powered: true, disabled: false, health: 80, overheated: false, failed: false },
          { id: 'laser_a1', systemKey: 'weapons_laser_a1', inArc: false, onTarget: false, powered: true, disabled: false, health: 100, overheated: false, failed: false },
          { id: 'laser_a2', systemKey: 'weapons_laser_a2', inArc: false, onTarget: false, powered: true, disabled: false, health: 100, overheated: false, failed: false },
        ],
        flakSides: {
          port: { online: false, ready: false, power: 0, coolant: 0.7, health: 100, cooldown: 0, overheated: false, failed: false },
          starboard: { online: true, ready: true, power: 0.7, coolant: 0.7, health: 100, cooldown: 0, overheated: false, failed: false },
        },
        mainGun: { fixed: true, coneRad: 0.035, alignErr: 0, inCone: true },
        railgunHealth: 100,
        torpedoHealth: 100,
      },
    };

    // Partial turrets & partial flak still permit firing
    expect(wc.canFireLaser(baseDn)).toBe(true);
    expect(wc.canFireFlak(baseDn)).toBe(true);
    expect(getEnemyWeaponStatus('laser', baseDn)).toBe('damaged');
    expect(getEnemyWeaponStatus('flak', baseDn)).toBe('damaged');

    const report = buildEnemyDamageReport(baseDn, { targetAvailable: true });
    const byLabel = Object.fromEntries(report.systems.map(s => [s.label, s]));
    expect(byLabel['LASER TURRETS']).toEqual({ label: 'LASER TURRETS', status: 'warning', text: '4/5 ACTIVE' });
    expect(byLabel['FLAK CANNONS']).toEqual({ label: 'FLAK CANNONS', status: 'warning', text: 'PORT OFFLINE' });

    // Pips keep single status state plus turret-disabled / turret-overheated modifiers
    wc.updateDreadnoughtPanel(baseDn, baseDn.weapons);
    expect(dom.pips[0].classList.contains('turret-disabled')).toBe(true);
    expect(dom.pips[1].classList.contains('turret-overheated')).toBe(true);

    // Cut remaining starboard flak -> flak blocked & offline
    const noFlak = {
      ...baseDn,
      powerMap: { ...baseDn.powerMap, weapons_flak_starboard: 0 },
      weapons: {
        ...baseDn.weapons,
        flakSides: {
          ...baseDn.weapons.flakSides,
          starboard: { ...baseDn.weapons.flakSides.starboard, online: false, ready: false, power: 0 },
        },
      },
    };
    expect(wc.canFireFlak(noFlak)).toBe(false);
    expect(getEnemyWeaponStatus('flak', noFlak)).toBe('offline');
  });

  it('SpaceRenderer.spawnFlakMountMuzzleFlashes fires only requested side when ev.sides is set', () => {
    const renderer = new SpaceRenderer({
      width: 1280,
      height: 720,
      clientWidth: 1280,
      clientHeight: 720,
      getContext: () => null,
      getBoundingClientRect: () => ({ width: 1280, height: 720, left: 0, top: 0 }),
    });
    const mesh = renderer.createShipMesh3D('dreadnought', 'alpha');
    mesh.position.set(0, 0, 0);
    mesh.updateMatrixWorld(true);
    renderer.shipMeshes.set('alpha', mesh);

    // Collect world Y of port mounts in three-frame (hull -Y maps to +threeY)
    const active = () => (renderer.muzzleFlashes || []).filter(s => s.active);

    renderer.spawnFlakMountMuzzleFlashes({ type: 'flak_burst', shipId: 'alpha', sides: ['port'] });
    expect(active()).toHaveLength(4);
    for (const s of active()) {
      expect(s.mesh.position.y).toBeGreaterThan(0);
    }

    renderer.clearEffects3D();
    renderer.spawnFlakMountMuzzleFlashes({ type: 'flak_burst', shipId: 'alpha', sides: ['starboard'] });
    expect(active()).toHaveLength(4);
    for (const s of active()) {
      expect(s.mesh.position.y).toBeLessThan(0);
    }

    renderer.clearEffects3D();
    renderer.spawnFlakMountMuzzleFlashes({ type: 'flak_burst', shipId: 'alpha' });
    expect(active()).toHaveLength(8);
  });

  it('live Turn-0 Dreadnought GameRoom snapshot renders P:RDY S:RDY dual flak in WeaponsController.updateHUD', () => {
    const dom = setupMockDocument();
    cleanup = () => dom.restore();

    const room = new GameRoom({ id: 'dn_flak_hud', seed: 4242, aiEnabled: false });
    room.configureDrydock('alpha', { hullClass: 'dreadnought' });
    room.configureDrydock('omega', { hullClass: 'frigate' });
    room.startMatch(4242);
    room.step(1 / 60);

    const snap = room.getSnapshot();
    const alpha = snap.ships.alpha;
    expect(alpha.weapons.flakSides.port.power).toBeGreaterThan(0);
    expect(alpha.weapons.flakSides.port.coolant).toBeGreaterThan(0);
    expect(alpha.weapons.flakSides.starboard.power).toBeGreaterThan(0);
    expect(alpha.weapons.flakSides.starboard.coolant).toBeGreaterThan(0);

    const wc = new WeaponsController({ isActive: false });
    wc.updateHUD(alpha);

    expect(dom.ids['flak-cooldown'].textContent).toBe('P:RDY S:RDY');
    expect(dom.ids['flak-status-text'].textContent).not.toBe('NO POWER');
    expect(dom.ids['flak-status-text'].textContent).toContain('EFF');
    expect(dom.ids['btn-fire-flak'].textContent).toBe('DETONATE FLAK BURST');
    expect(dom.ids['weapon-row-flak'].classList.contains('alert-flash-red')).toBe(false);
  });

  it('drawTile renders 44px Dreadnought reactor & coolant 4-port connectors without throwing', () => {
    const dom = setupMockDocument();
    cleanup = () => dom.restore();

    const eng = new EngineerController({ isActive: false });
    const dn = makeShipFromGrid('dreadnought');
    eng.updateHUD(dn);

    const fillRectCalls = [];
    const arcCalls = [];
    let currentFill = '';
    const noop = () => {};
    const ctx = {
      get fillStyle() { return currentFill; },
      set fillStyle(v) { currentFill = v; },
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      beginPath: noop,
      arc: (...args) => arcCalls.push(args),
      fill: noop,
      stroke: noop,
      fillText: noop,
      fillRect: (...args) => fillRectCalls.push({ color: currentFill, args }),
      strokeRect: noop,
    };

    const leftReactor = dn.grid.tiles[3][4];
    const rightCoolant = dn.grid.tiles[7][16];

    expect(() => {
      eng.drawTile(ctx, leftReactor, 100, 100, DREADNOUGHT_TILE_SIZE);
      eng.drawTile(ctx, rightCoolant, 200, 200, DREADNOUGHT_TILE_SIZE);
    }).not.toThrow();

    expect(fillRectCalls.some(c => c.color === '#22c55e')).toBe(true);
    expect(fillRectCalls.some(c => c.color === '#334155')).toBe(true);
    // Reactor cooling dot positioned in top-right corner (x + size - 6, y + 6)
    expect(arcCalls.some(a => a[0] === 100 + DREADNOUGHT_TILE_SIZE - 6 && a[1] === 100 + 6 && a[2] === 3.5)).toBe(true);

    eng.destroy();
  });
});
