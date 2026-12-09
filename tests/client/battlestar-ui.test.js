/**
 * BROADSIDE HYPERION — Slice 4 Battlestar Galactica UI, HUD, Drydock & PWA Tests
 *
 * Verifies:
 * 1. Drydock hull select options for Galactica in both Alpha and Omega cards (emoji-free)
 * 2. Service worker precache includes Galactica assets
 * 3. EngineerController._syncGridGeometry switching between 14x10 Frigate and dual 21x11 Battlestar
 *    plus multi-turret battery health & thermal aggregation
 * 4. Gunnery targeting ranges, compatibility, bounding radius, and isMainGunShip
 * 5. WeaponsController HUD, 5 laser battery pips + TURRETS n/36, railgun suppression,
 *    and enemy diagram / damage report with no shields & no railgun
 * 6. HelmController unshielded arc handling & evaluateRailgunThreat suppression
 * 7. GameClient.updateTopHUD unshielded armor display & restoration
 */

import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import {
  EngineerController,
  SUBSYSTEM_LABELS,
  SUBSYSTEM_SHORT_LABELS,
  BATTLESTAR_EXTERNAL_SYSTEMS,
  EXTERNAL_SYSTEMS,
  getComponentHealth,
} from '../../public/js/controls-engineer.js';
import {
  DEG,
  BATTLESTAR_LASER_MAX_RANGE,
  BATTLESTAR_LASER_SYSTEM_KEYS,
  BATTLESTAR_TURRETS,
} from '../../public/js/galactica-spec.js';
import {
  hasShipRailgun,
  isMainGunShip,
  getWeaponMaxRange,
  getShipTorpedoConeHalfAngle,
  isWeaponAllowedForTarget,
  getAllowedWeaponsForTarget,
  getTargetBoundingRadius,
  checkFlakBearing,
} from '../../public/js/gunnery-targeting.js';
import {
  WeaponsController,
  buildEnemyDamageReport,
  drawEnemyDiagram,
  getEnemyWeaponStatus,
  isEnemyWeaponActive,
} from '../../public/js/controls-weapons.js';
import { HelmController } from '../../public/js/controls-helm.js';
import { evaluateRailgunThreat } from '../../public/js/threat-warning.js';
import { BroadsideClient } from '../../public/js/main.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, '../../public');
const indexHtml = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
const swJs = fs.readFileSync(path.join(publicDir, 'sw.js'), 'utf8');
const cssText = fs.readFileSync(path.join(publicDir, 'css/style.css'), 'utf8');

const EMOJI_PATTERN = /\p{Extended_Pictographic}/u;

function makeClassList() {
  const set = new Set();
  return {
    _c: set,
    add(...cs) { cs.forEach((c) => set.add(c)); },
    remove(...cs) { cs.forEach((c) => set.delete(c)); },
    toggle(c, force) {
      if (force === undefined) {
        if (set.has(c)) { set.delete(c); return false; }
        set.add(c); return true;
      }
      if (force) set.add(c);
      else set.delete(c);
      return Boolean(force);
    },
    contains(c) { return set.has(c); },
  };
}

function makeEl(id, extra = {}) {
  const attrs = {};
  const children = [];
  const classList = makeClassList();
  return {
    id,
    textContent: '',
    title: '',
    className: '',
    disabled: false,
    dataset: {},
    style: {},
    children,
    classList,
    get childElementCount() { return children.length; },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return attrs[k] ?? null; },
    removeAttribute(k) { delete attrs[k]; },
    appendChild(c) { children.push(c); return c; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener() {},
    ...extra,
  };
}

const origDocument = globalThis.document;
const origWindow = globalThis.window;

afterEach(() => {
  globalThis.document = origDocument;
  globalThis.window = origWindow;
});

function makeBattlestarSnapshot(overrides = {}) {
  const turrets = BATTLESTAR_TURRETS.map((t, idx) => ({
    id: t.id,
    systemKey: t.systemKey,
    yaw: 0,
    elev: 0.2,
    inArc: idx % 2 === 0,
    onTarget: idx < 6,
    firing: idx === 0,
    disabled: false,
    powered: true,
    health: 100,
    heat: 0,
    overheated: false,
    failed: false,
    cooldown: 0,
  }));
  return {
    id: 'alpha',
    name: 'UNS HYPERION',
    team: 'alpha',
    hullClass: 'battlestar',
    hasShields: false,
    hasRailgun: false,
    armor: 180,
    hullHp: 4200,
    maxHullHp: 4200,
    destroyed: false,
    sensorsOnline: true,
    weaponsOnline: true,
    targetAvailable: true,
    pos: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    angle: 0,
    pitch: 0,
    rollAngle: 0,
    mainDrive: { health: 100, throttle: 0.5, isFiring: true, powered: true },
    shields: {
      hasShields: false,
      hp: { fore: 0, aft: 0, port: 0, starboard: 0 },
      maxHp: { fore: 0, aft: 0, port: 0, starboard: 0 },
      online: { fore: false, aft: false, port: false, starboard: false },
    },
    weapons: {
      hasLasers: true,
      hasRailgun: false,
      heat: 10,
      maxHeat: 100,
      overheated: false,
      chargeProgress: 0,
      charging: false,
      magazine: 12,
      maxMagazine: 12,
      torpedoConeHalfAngle: 45 * DEG,
      laserMaxRange: BATTLESTAR_LASER_MAX_RANGE,
      turrets,
      flakSides: {
        port: { online: true, ready: true, health: 100, power: 1, coolant: 1, cooldown: 0, heat: 0, overheated: false, failed: false },
        starboard: { online: true, ready: true, health: 100, power: 1, coolant: 1, cooldown: 0, heat: 0, overheated: false, failed: false },
      },
    },
    powerMap: {
      reactorOnline: true,
      main_drive: 1,
      rcs_thrusters: 1,
      weapons_torpedo: 1,
      weapons_flak_port: 1,
      weapons_flak_starboard: 1,
      weapons_laser_fore: 1,
      weapons_laser_port_fwd: 1,
      weapons_laser_port_aft: 1,
      weapons_laser_stbd_fwd: 1,
      weapons_laser_stbd_aft: 1,
      hyperspace: 1,
    },
    grid: {
      rows: 11,
      cols: 21,
      isDualGrid: true,
      bridgeCol: 10,
      bridgeRows: [2, 5, 8],
      hullClass: 'battlestar',
      externalSystems: BATTLESTAR_EXTERNAL_SYSTEMS.map(({ key, label, side, cells, droneAnchor }) => ({
        key, label, side, cells, droneAnchor,
      })),
      tiles: [],
    },
    ...overrides,
  };
}

describe('Slice 4: Battlestar Galactica UI, Drydock & PWA Integration', () => {
  it('adds GALACTICA (BATTLESTAR / 4200 HP) to both Alpha and Omega hull selects with zero emojis', () => {
    const alphaBlock = indexHtml.match(/<select id="alpha-hull-select"[\s\S]*?<\/select>/)?.[0] || '';
    const omegaBlock = indexHtml.match(/<select id="omega-hull-select"[\s\S]*?<\/select>/)?.[0] || '';
    expect(alphaBlock).toContain('<option value="battlestar">GALACTICA (BATTLESTAR / 4200 HP)</option>');
    expect(omegaBlock).toContain('<option value="battlestar">GALACTICA (BATTLESTAR / 4200 HP)</option>');
    expect(EMOJI_PATTERN.test(indexHtml)).toBe(false);
    expect(EMOJI_PATTERN.test(cssText)).toBe(false);
  });

  it('registers Galactica modules in public/sw.js APP_SHELL_ASSETS without changing CACHE_VERSION', () => {
    expect(swJs).toContain("const CACHE_VERSION = 'broadside-hyperion-v1';");
    expect(swJs).toContain("'/js/galactica-model-data.js'");
    expect(swJs).toContain("'/js/galactica-spec.js'");
    expect(swJs).toContain("'/js/galactica-mesh.js'");
  });

  it('EngineerController switches cleanly between 14x10 frigate and dual 21x11 battlestar grids and aggregates battery health', () => {
    expect(SUBSYSTEM_LABELS.weapons_laser_fore).toBe('FORE HVY LAS');
    expect(SUBSYSTEM_LABELS.weapons_laser_port_fwd).toBe('PORT FWD LAS');
    expect(SUBSYSTEM_LABELS.weapons_laser_port_aft).toBe('PORT AFT LAS');
    expect(SUBSYSTEM_LABELS.weapons_laser_stbd_fwd).toBe('STBD FWD LAS');
    expect(SUBSYSTEM_LABELS.weapons_laser_stbd_aft).toBe('STBD AFT LAS');
    expect(SUBSYSTEM_LABELS.weapons_flak_port).toBe('PORT FLAK');
    expect(SUBSYSTEM_LABELS.weapons_flak_starboard).toBe('STBD FLAK');
    expect(SUBSYSTEM_SHORT_LABELS.weapons_laser_fore).toBe('LSR FORE');
    expect(SUBSYSTEM_SHORT_LABELS.weapons_laser_port_fwd).toBe('LSR PF');
    expect(SUBSYSTEM_SHORT_LABELS.weapons_laser_port_aft).toBe('LSR PA');
    expect(SUBSYSTEM_SHORT_LABELS.weapons_laser_stbd_fwd).toBe('LSR SF');
    expect(SUBSYSTEM_SHORT_LABELS.weapons_laser_stbd_aft).toBe('LSR SA');
    expect(SUBSYSTEM_SHORT_LABELS.weapons_flak_port).toBe('FLAK PRT');
    expect(SUBSYSTEM_SHORT_LABELS.weapons_flak_starboard).toBe('FLAK STB');

    const eng = new EngineerController({ sendFn: () => {}, isActive: false });
    const frigateGrid = {
      rows: 10,
      cols: 14,
      isDualGrid: false,
      hullClass: 'frigate',
      externalSystems: EXTERNAL_SYSTEMS.map(({ key, label, side, cells, droneAnchor }) => ({
        key, label, side, cells, droneAnchor,
      })),
    };
    const bsShip = makeBattlestarSnapshot();

    expect(eng._syncGridGeometry(frigateGrid)).toBe(true);
    expect(eng.externalSystems.map((s) => s.key)).toContain('weapons_railgun');
    eng._staticLayerKey = 'cached-frigate';
    eng._flowCache = { sig: 'cached' };

    // Different dimensions (dual 21x11), hullClass & externalSystems -> must rebuild & invalidate caches
    expect(eng._syncGridGeometry(bsShip.grid)).toBe(true);
    expect(eng._staticLayerKey).toBeNull();
    expect(eng._flowCache).toBeNull();
    expect(eng.isDualGrid).toBe(true);
    expect(eng.canvasWidth).toBe(1480);
    expect(eng.canvasHeight).toBe(820);
    expect(eng.gridRows).toBe(11);
    expect(eng.gridCols).toBe(21);
    expect(eng.externalSystems.map((s) => s.key)).toEqual(BATTLESTAR_EXTERNAL_SYSTEMS.map((s) => s.key));
    expect(eng.externalSystems.find((s) => s.key === 'weapons_laser_port_fwd').short).toBe('LSR PF');

    // Calling again with identical battlestar grid is a clean no-op
    expect(eng._syncGridGeometry(bsShip.grid)).toBe(false);

    // Multi-turret battery health uses Math.min across matching turrets
    bsShip.weapons.turrets.find((t) => t.id === 'laser_pf_4').health = 42;
    expect(getComponentHealth(bsShip, 'weapons_laser_port_fwd')).toBe(42);

    // Flak side health
    bsShip.weapons.flakSides.port.health = 63;
    expect(getComponentHealth(bsShip, 'weapons_flak_port')).toBe(63);
  });

  it('gunnery-targeting enforces battlestar ranges, no railgun compatibility, 45° torpedo cone, and isMainGunShip', () => {
    const bs = makeBattlestarSnapshot();
    const dread = { hullClass: 'dreadnought', weapons: { mainGun: { fixed: true } } };

    expect(hasShipRailgun(bs)).toBe(false);
    expect(hasShipRailgun(dread)).toBe(true);
    expect(isMainGunShip(dread)).toBe(true);
    expect(isMainGunShip(bs)).toBe(false);
    expect(isMainGunShip({ hullClass: 'corvette' })).toBe(false);

    expect(getWeaponMaxRange('laser', bs)).toBe(1800);
    expect(getWeaponMaxRange('railgun', bs)).toBe(0);
    expect(getWeaponMaxRange('torpedo', bs)).toBe(2500);
    expect(getShipTorpedoConeHalfAngle(bs)).toBeCloseTo(45 * DEG, 6);

    expect(isWeaponAllowedForTarget('railgun', 'enemy', bs)).toBe(false);
    expect(isWeaponAllowedForTarget('laser', 'enemy', bs)).toBe(true);
    expect(isWeaponAllowedForTarget('torpedo', 'enemy', bs)).toBe(true);
    expect(getAllowedWeaponsForTarget('enemy', bs)).toEqual(['laser', 'torpedo']);
    expect(getTargetBoundingRadius({ hullClass: 'battlestar' })).toBe(195);
  });

  it('WeaponsController suppresses railgun, renders 5 battery pips + TURRETS n/36, and omits shields/railgun on enemy battlestar', () => {
    const elements = new Map();
    const outcomeEl = makeEl('battle-outcome-overlay');
    outcomeEl.classList.add('hidden');
    elements.set('battle-outcome-overlay', outcomeEl);
    const getOrMake = (id) => {
      if (!elements.has(id)) elements.set(id, makeEl(id));
      return elements.get(id);
    };
    const pipNodes = [0, 1, 2, 3, 4].map((i) => makeEl(`pip-${i}`));
    globalThis.document = {
      getElementById: (id) => getOrMake(id),
      querySelector: () => null,
      querySelectorAll: (sel) => (sel === '#weapons-turret-pips .turret-pip' ? pipNodes : []),
      createElement: (tag) => makeEl(tag),
    };

    const ctrl = new WeaponsController({ sendFn: () => {}, isActive: true });
    const bs = makeBattlestarSnapshot();
    const enemyBs = makeBattlestarSnapshot({ id: 'omega', team: 'omega', name: 'KRS VANGUARD' });

    expect(ctrl.canChargeRailgun(bs)).toBe(false);
    expect(ctrl.canReleaseRailgun(bs)).toBe(false);
    expect(ctrl.canRequestBowAlign(bs)).toBe(false);
    expect(ctrl.canFireLaser(bs)).toBe(true);

    ctrl.selectedWeapon = 'railgun';
    ctrl.updateHUD(bs, enemyBs);

    // Selected weapon falls back off railgun
    expect(ctrl.selectedWeapon).toBe('laser');

    // Railgun row & reticle status hidden without red alarm
    const rowRailgun = elements.get('weapon-row-railgun');
    expect(rowRailgun.classList.contains('railgun-unequipped')).toBe(true);
    expect(rowRailgun.classList.contains('alert-flash-red')).toBe(false);
    expect(elements.get('railgun-charge-text').textContent).toBe('RAILGUN: UNEQUIPPED');
    expect(elements.get('btn-request-bow-align').classList.contains('hidden')).toBe(true);
    expect(elements.get('railgun-reticle-status').classList.contains('hidden')).toBe(true);
    expect(elements.get('railgun-reticle-status').textContent).toBe('');

    // 5 summary battery pips + TURRETS 6/36
    expect(pipNodes.map((p) => p.textContent)).toEqual(['FORE', 'PF', 'PA', 'SF', 'SA']);
    expect(elements.get('turret-bearing-count').textContent).toBe('TURRETS 6/36');
    expect(elements.get('weapons-turret-pips').classList.contains('hidden')).toBe(false);

    // Enemy damage report omits shield & railgun alerts
    const report = buildEnemyDamageReport(enemyBs, bs);
    expect(report.hasShields).toBe(false);
    expect(report.hasRailgun).toBe(false);
    expect(report.systems.some((s) => s.label.includes('SHIELD'))).toBe(false);
    expect(report.systems.some((s) => s.label.includes('RAILGUN') || s.label.includes('MAIN GUN'))).toBe(false);

    // Enemy weapon status marks railgun unequipped
    expect(getEnemyWeaponStatus('railgun', enemyBs)).toBe('unequipped');
    expect(isEnemyWeaponActive('railgun', enemyBs)).toBe(false);
    expect(elements.get('enemy-wpn-railgun').getAttribute('data-label')).toBe('N/A');
    expect(elements.get('enemy-wpn-railgun-label').textContent).toBe('N/A');
    expect(elements.get('enemy-shield-fore').classList.contains('unshielded')).toBe(true);
    expect(elements.get('enemy-shield-fore').classList.contains('offline')).toBe(false);
    expect(elements.get('enemy-shield-status').classList.contains('hidden')).toBe(false);

    // Pinned target option box omits railgun button cleanly when !hasRailgun
    const pinnedBox = makeEl('pinned-box');
    const actionsEl = makeEl('pinned-actions');
    const view = {
      el: pinnedBox,
      actionsEl,
      hpWrap: null,
      acqEl: null,
      buttons: new Map(),
      renderedSig: null,
    };
    const fakeTarget = {
      key: 'enemy:omega',
      type: 'enemy',
      id: 'omega',
      label: 'KRS VANGUARD',
      pos: { x: 1000, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      distance: 1000,
      acquired: true,
      acquireProgress: 1,
    };
    ctrl._syncBoxView(view, fakeTarget, bs);
    expect(view.buttons.has('railgun')).toBe(false);
    expect(view.buttons.has('__bow_align')).toBe(false);
    expect(view.buttons.has('laser')).toBe(true);
    expect(view.buttons.has('torpedo')).toBe(true);

    // drawEnemyDiagram skips drawing shield arcs for unshielded battlestar
    const ops = [];
    const mockCtx = {
      clearRect() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      fill() {},
      stroke() {},
      fillRect() {},
      strokeText() {},
      fillText(txt) { ops.push(['fillText', txt]); },
      ellipse() { ops.push(['ellipse']); },
      set fillStyle(_) {},
      set strokeStyle(_) {},
      set lineWidth(_) {},
      set lineCap(_) {},
      set font(_) {},
      set textAlign(_) {},
      set textBaseline(_) {},
      set globalAlpha(_) {},
    };
    drawEnemyDiagram(mockCtx, 240, 190, report, enemyBs);
    expect(ops.some(([op]) => op === 'ellipse')).toBe(false);
  });

  it('HelmController hides shield arcs cleanly on battlestar and evaluateRailgunThreat returns inactive', () => {
    const elements = new Map();
    const outcomeEl = makeEl('battle-outcome-overlay');
    outcomeEl.classList.add('hidden');
    elements.set('battle-outcome-overlay', outcomeEl);
    const getOrMake = (id) => {
      if (!elements.has(id)) elements.set(id, makeEl(id));
      return elements.get(id);
    };
    const rcsPanel = makeEl('rcs-panel');
    globalThis.document = {
      getElementById: (id) => getOrMake(id),
      querySelector: (sel) => (sel === '.rcs-panel' ? rcsPanel : null),
      querySelectorAll: () => [],
    };

    const helm = new HelmController({ sendFn: () => {}, isActive: true });
    const bs = makeBattlestarSnapshot();
    const frigateEnemy = {
      id: 'omega',
      hullClass: 'frigate',
      pos: { x: 1000, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      angle: Math.PI,
      pitch: 0,
      weaponsOnline: true,
      weapons: { charging: true, chargeProgress: 0.6 },
    };

    helm.updateHUD(bs, frigateEnemy);
    for (const q of ['fore', 'aft', 'port', 'starboard']) {
      const arc = elements.get(`helm-shield-${q}`);
      expect(arc.classList.contains('unshielded')).toBe(true);
      expect(arc.classList.contains('offline')).toBe(false);
      expect(arc.style.display).toBe('none');
    }
    expect(elements.get('helm-shield-status').textContent).toContain('ARMOR 180');
    expect(elements.get('helm-shield-status').classList.contains('hidden')).toBe(false);
    expect(elements.get('main-gun-align-banner').classList.contains('hidden')).toBe(true);

    // Threat warning returns inactive when enemy is battlestar (no railgun)
    const bsEnemy = makeBattlestarSnapshot({
      id: 'omega',
      team: 'omega',
      pos: { x: 1000, y: 0, z: 0 },
      weapons: { ...makeBattlestarSnapshot().weapons, charging: true, chargeProgress: 0.9 },
    });
    const threat = evaluateRailgunThreat(bs, bsEnemy, { state: 'playing', replayActive: false });
    expect(threat.active).toBe(false);
  });

  it('BroadsideClient.updateTopHUD hides shield quads without red offline alerts on battlestar and restores on frigate', () => {
    const elements = new Map();
    const outcomeEl = makeEl('battle-outcome-overlay');
    outcomeEl.classList.add('hidden');
    elements.set('battle-outcome-overlay', outcomeEl);
    const getOrMake = (id) => {
      if (!elements.has(id)) elements.set(id, makeEl(id));
      return elements.get(id);
    };
    const quadContainers = {};
    const quadVals = {};
    for (const q of ['fore', 'port', 'starboard', 'aft']) {
      quadContainers[q] = makeEl(`quad-${q}`);
      quadVals[q] = makeEl(`qval-${q}`);
    }
    globalThis.document = {
      getElementById: (id) => getOrMake(id),
      querySelector: (sel) => {
        const mVal = sel.match(/^\.shield-quad\[data-quad="(\w+)"\] \.q-val$/);
        if (mVal) return quadVals[mVal[1]] || null;
        const mBox = sel.match(/^\.shield-quad\[data-quad="(\w+)"\]$/);
        if (mBox) return quadContainers[mBox[1]] || null;
        return null;
      },
      querySelectorAll: () => [],
    };

    const fakeClient = { team: 'alpha' };
    const bs = makeBattlestarSnapshot();
    BroadsideClient.prototype.updateTopHUD.call(fakeClient, bs);

    expect(elements.get('hud-shields-summary').classList.contains('no-shields')).toBe(true);
    expect(elements.get('hud-armor-badge').classList.contains('hidden')).toBe(false);
    expect(elements.get('hud-armor-badge').textContent).toBe('ARMOR 180');
    for (const q of ['fore', 'port', 'starboard', 'aft']) {
      expect(quadContainers[q].classList.contains('hidden')).toBe(true);
      expect(quadVals[q].classList.contains('offline')).toBe(false);
    }

    // Restoring to a shielded frigate clears .no-shields and restores shield quadrant readouts
    BroadsideClient.prototype.updateTopHUD.call(fakeClient, {
      hullClass: 'frigate',
      hullHp: 1200,
      maxHullHp: 1200,
      shields: {
        hasShields: true,
        hp: { fore: 300, port: 200, starboard: 200, aft: 0 },
        online: { fore: true, port: true, starboard: true, aft: false },
      },
    });
    expect(elements.get('hud-shields-summary').classList.contains('no-shields')).toBe(false);
    expect(elements.get('hud-armor-badge').classList.contains('hidden')).toBe(true);
    expect(quadContainers.fore.classList.contains('hidden')).toBe(false);
    expect(quadVals.fore.textContent).toBe(300);
    expect(quadVals.aft.textContent).toBe('OFF');
    expect(quadVals.aft.classList.contains('offline')).toBe(true);
  });

  it('syncs pinned target boxes cleanly for battlestar LASER TURRETS, dual FLAK coolant/power, checkFlakBearing, and shieldless banners', () => {
    const elements = new Map();
    const getOrMake = (id) => {
      if (!elements.has(id)) elements.set(id, makeEl(id));
      return elements.get(id);
    };
    const makeDomNode = (tag) => {
      const node = makeEl(tag);
      Object.defineProperty(node, 'innerHTML', {
        get() { return ''; },
        set(val) { if (val === '') node.children.length = 0; },
      });
      return node;
    };
    globalThis.document = {
      getElementById: (id) => getOrMake(id),
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (tag) => makeDomNode(tag),
    };

    const ctrl = new WeaponsController({ sendFn: () => {}, isActive: true });
    const baseBs = makeBattlestarSnapshot();
    const cooledPowerMap = {
      ...baseBs.powerMap,
      coolantMap: {
        weapons_flak_port: 1,
        weapons_flak_starboard: 1,
        weapons_laser_fore: 1,
        weapons_laser_port_fwd: 1,
        weapons_laser_port_aft: 1,
        weapons_laser_stbd_fwd: 1,
        weapons_laser_stbd_aft: 1,
        weapons_torpedo: 1,
      },
    };
    const bs = makeBattlestarSnapshot({ powerMap: cooledPowerMap });

    const mkView = (id) => ({
      el: makeEl(id),
      actionsEl: makeDomNode('div'),
      hpWrap: null,
      acqEl: null,
      buttons: new Map(),
      renderedSig: null,
    });

    // 1) Enemy target: verifies LASER TURRETS title and no false UNSAFE with full coolant
    const enemyTarget = {
      key: 'enemy:omega',
      type: 'enemy',
      id: 'omega',
      label: 'KRS VANGUARD',
      pos: { x: 1000, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      distance: 1000,
      acquired: true,
      acquireProgress: 1,
    };
    const enemyView = mkView('box-enemy');
    ctrl._syncBoxView(enemyView, enemyTarget, bs);
    const laserBtn = enemyView.buttons.get('laser');
    expect(laserBtn.nameSpan.textContent).toBe('[1] LASER TURRETS');
    expect(laserBtn.btn.classList.contains('is-offline')).toBe(false);
    expect(laserBtn.btn.classList.contains('thermal-unsafe')).toBe(false);

    // 2) Cut all 5 laser battery keys -> NO POWER + .is-offline
    const noLaserBs = makeBattlestarSnapshot({
      powerMap: {
        ...cooledPowerMap,
        weapons_laser_fore: 0,
        weapons_laser_port_fwd: 0,
        weapons_laser_port_aft: 0,
        weapons_laser_stbd_fwd: 0,
        weapons_laser_stbd_aft: 0,
      },
    });
    ctrl._syncBoxView(enemyView, enemyTarget, noLaserBs);
    expect(laserBtn.btn.classList.contains('is-offline')).toBe(true);
    expect(laserBtn.subSpan.textContent).toBe('NO POWER');

    // 3) Torpedo target: full coolant on weapons_flak_port/starboard -> NO false UNSAFE
    const torpTarget = {
      key: 'torpedo:t1',
      type: 'torpedo',
      id: 't1',
      label: 'HEAVY TORPEDO',
      pos: { x: 0, y: 0, z: 150 },
      vel: { x: 0, y: 0, z: 0 },
      distance: 150,
      acquired: true,
      acquireProgress: 1,
    };
    const torpView = mkView('box-torp');
    ctrl._syncBoxView(torpView, torpTarget, bs);
    const flakBtn = torpView.buttons.get('flak');
    expect(flakBtn.btn.classList.contains('thermal-unsafe')).toBe(false);
    expect(flakBtn.btn.classList.contains('is-offline')).toBe(false);
    expect(flakBtn.subSpan.textContent).not.toContain('UNSAFE');

    // 4) Unpowered both flak sides -> NO POWER + .is-offline (not false OUT OF FLAK ARC)
    const noFlakBs = makeBattlestarSnapshot({
      powerMap: {
        ...cooledPowerMap,
        weapons_flak_port: 0,
        weapons_flak_starboard: 0,
      },
    });
    ctrl._syncBoxView(torpView, torpTarget, noFlakBs);
    expect(flakBtn.btn.classList.contains('is-offline')).toBe(true);
    expect(flakBtn.subSpan.textContent).toBe('NO POWER');

    // 5) checkFlakBearing gates per-side power when one side is unpowered
    const portOnlyBs = makeBattlestarSnapshot({
      powerMap: { ...cooledPowerMap, weapons_flak_starboard: 0 },
    });
    expect(checkFlakBearing(portOnlyBs, { x: 0, y: 150, z: 60 })).toEqual({
      hasArc: true,
      inArc: false,
      bearingIds: [],
    });
    expect(checkFlakBearing(portOnlyBs, { x: 0, y: -150, z: 60 })).toEqual({
      hasArc: true,
      inArc: true,
      bearingIds: ['flak_port_dorsal'],
    });
    expect(checkFlakBearing(portOnlyBs, { x: 0, y: 0, z: 150 })).toEqual({
      hasArc: true,
      inArc: true,
      bearingIds: ['flak_port_dorsal'],
    });

    // 6) Shieldless hyperspace stage-2 & ion surge post-hit banners in main.js
    const fakeClient = { _ionSurgeHitUntil: 10_000 };
    BroadsideClient.prototype.updateHyperspaceUI.call(
      fakeClient,
      { ...bs, hyperspace: { state: 'rebooting', rebootTimer: 5.0, stage1Sec: 4.0, rebootDuration: 7.0 } },
      'playing'
    );
    expect(elements.get('hyperspace-banner-text').textContent).toBe('VIEWS & DRIVE ONLINE — REBOOTING WPN / TGT (2.0s)');

    BroadsideClient.prototype.updateHyperspaceUI.call(
      fakeClient,
      { hullClass: 'frigate', hasShields: true, shields: { hasShields: true }, hyperspace: { state: 'rebooting', rebootTimer: 5.0, stage1Sec: 4.0, rebootDuration: 7.0 } },
      'playing'
    );
    expect(elements.get('hyperspace-banner-text').textContent).toBe('VIEWS & DRIVE ONLINE — REBOOTING SHIELDS / WPN / TGT (2.0s)');

    BroadsideClient.prototype.updateIonSurgeUI.call(fakeClient, bs, 'playing', 5_000);
    expect(elements.get('ion-surge-banner-text').textContent).toBe('ION SURGE — SYSTEMS REBOOTING');

    fakeClient._ionSurgeHitUntil = 10_000;
    BroadsideClient.prototype.updateIonSurgeUI.call(
      fakeClient,
      { hullClass: 'frigate', hasShields: true, shields: { hasShields: true } },
      'playing',
      5_000
    );
    expect(elements.get('ion-surge-banner-text').textContent).toBe('ION SURGE — SHIELDS -50% / SYSTEMS REBOOTING');
  });

  it('updateHyperspaceUI and WeaponsController.areWeaponsPermitted use 2.0s / 3.5s for Galactica jump reboot vs 4.0s / 7.0s for ion_surge', () => {
    const elements = new Map();
    const outcomeEl = makeEl('battle-outcome-overlay');
    outcomeEl.classList.add('hidden');
    elements.set('battle-outcome-overlay', outcomeEl);
    const getOrMake = (id) => {
      if (!elements.has(id)) elements.set(id, makeEl(id));
      return elements.get(id);
    };
    globalThis.document = {
      getElementById: (id) => getOrMake(id),
      querySelector: () => null,
      querySelectorAll: () => [],
    };

    const fakeClient = {};
    const bsBase = makeBattlestarSnapshot();

    // Jump reboot at t = 1.0s (< 2.0s Stage 1): blackout active, 2.0s / 3.5s timers
    BroadsideClient.prototype.updateHyperspaceUI.call(
      fakeClient,
      { ...bsBase, hyperspace: { state: 'rebooting', rebootTimer: 1.0, rebootCause: 'hyperspace' } },
      'playing'
    );
    expect(elements.get('hyperspace-blackout-overlay').classList.contains('hidden')).toBe(false);
    expect(elements.get('hyperspace-blackout-bar').style.width).toBe('50.0%');
    expect(elements.get('hyperspace-blackout-timers').textContent).toBe('VIEWS / DRIVE / RCS: 1.0s · ALL SYSTEMS: 2.5s');
    expect(elements.get('hyperspace-banner-text').textContent).toBe('HYPERSPACE EXIT — SHIP REBOOTING (VIEWS/ENGINES 1.0s · ALL 2.5s)');

    // Jump reboot at t = 2.5s (>= 2.0s Stage 1, < 3.5s total): blackout clears, 1.0s remaining
    BroadsideClient.prototype.updateHyperspaceUI.call(
      fakeClient,
      { ...bsBase, hyperspace: { state: 'rebooting', rebootTimer: 2.5, rebootCause: 'hyperspace' } },
      'playing'
    );
    expect(elements.get('hyperspace-blackout-overlay').classList.contains('hidden')).toBe(true);
    expect(elements.get('hyperspace-banner-text').textContent).toBe('VIEWS & DRIVE ONLINE — REBOOTING WPN / TGT (1.0s)');

    // Ion surge reboot at t = 1.0s and t = 2.5s keeps full 4.0s / 7.0s timers & blackout
    BroadsideClient.prototype.updateHyperspaceUI.call(
      fakeClient,
      { ...bsBase, hyperspace: { state: 'rebooting', rebootTimer: 1.0, rebootCause: 'ion_surge' } },
      'playing'
    );
    expect(elements.get('hyperspace-blackout-overlay').classList.contains('hidden')).toBe(false);
    expect(elements.get('hyperspace-blackout-bar').style.width).toBe('25.0%');
    expect(elements.get('hyperspace-blackout-timers').textContent).toBe('VIEWS / DRIVE / RCS: 3.0s · ALL SYSTEMS: 6.0s');
    expect(elements.get('hyperspace-banner-text').textContent).toBe('ION SURGE REBOOT — ENGINES ONLINE IN 3.0s');

    BroadsideClient.prototype.updateHyperspaceUI.call(
      fakeClient,
      { ...bsBase, hyperspace: { state: 'rebooting', rebootTimer: 2.5, rebootCause: 'ion_surge' } },
      'playing'
    );
    expect(elements.get('hyperspace-blackout-overlay').classList.contains('hidden')).toBe(false);
    expect(elements.get('hyperspace-blackout-bar').style.width).toBe('62.5%');
    expect(elements.get('hyperspace-blackout-timers').textContent).toBe('VIEWS / DRIVE / RCS: 1.5s · ALL SYSTEMS: 4.5s');
    expect(elements.get('hyperspace-banner-text').textContent).toBe('ION SURGE REBOOT — ENGINES ONLINE IN 1.5s');

    // WeaponsController.areWeaponsPermitted permits Galactica weapons once rebootTimer >= 3.5s on jump reboot,
    // while keeping them blocked until 7.0s on ion_surge
    const ctrl = new WeaponsController({ sendFn: () => {}, isActive: true });
    expect(ctrl.areWeaponsPermitted({
      ...bsBase,
      hyperspace: { state: 'rebooting', rebootTimer: 2.5, rebootCause: 'hyperspace' },
    })).toBe(false);
    expect(ctrl.areWeaponsPermitted({
      ...bsBase,
      hyperspace: { state: 'rebooting', rebootTimer: 3.5, rebootCause: 'hyperspace' },
    })).toBe(true);
    expect(ctrl.areWeaponsPermitted({
      ...bsBase,
      hyperspace: { state: 'rebooting', rebootTimer: 3.5, rebootCause: 'ion_surge' },
    })).toBe(false);
    expect(ctrl.areWeaponsPermitted({
      ...bsBase,
      hyperspace: { state: 'rebooting', rebootTimer: 7.0, rebootCause: 'ion_surge' },
    })).toBe(true);
  });
});
