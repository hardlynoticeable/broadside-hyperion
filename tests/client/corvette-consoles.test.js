/**
 * BROADSIDE HYPERION — Rocinante Corvette Console & HUD Tests (Phase 2 Slice 3)
 *
 * Covers Corvette weapon exclusions, fixed-bow railgun UI & SFX gating,
 * Helm bow-align banner, Engineer disabled `weapons_laser` conduit box,
 * Enemy diagram N/A / unequipped laser state, and threat-warning fixed-bow evaluation.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import {
  getAllowedWeaponsForTarget,
  isWeaponAllowedForTarget,
  getWeaponMaxRange,
} from '../../public/js/gunnery-targeting.js';
import {
  WeaponsController,
  buildEnemyDamageReport,
  getEnemyWeaponStatus,
} from '../../public/js/controls-weapons.js';
import { HelmController } from '../../public/js/controls-helm.js';
import {
  EngineerController,
  EXTERNAL_SYSTEMS,
  getPerimeterBoxRect,
} from '../../public/js/controls-engineer.js';
import { evaluateRailgunThreat } from '../../public/js/threat-warning.js';
import { BroadsideClient } from '../../public/js/main.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');
const styleCss = fs.readFileSync(path.join(rootDir, 'public/css/style.css'), 'utf8');
const EMOJI_PATTERN = /\p{Extended_Pictographic}/u;

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    _c: set,
    add(...cs) { cs.forEach((c) => set.add(c)); },
    remove(...cs) { cs.forEach((c) => set.delete(c)); },
    toggle(c, force) {
      if (force === undefined) {
        if (set.has(c)) set.delete(c);
        else set.add(c);
        return set.has(c);
      }
      if (force) set.add(c);
      else set.delete(c);
      return force;
    },
    contains(c) { return set.has(c); },
  };
}

function makeEl(id = '', tag = 'div') {
  const attrs = {};
  const listeners = new Map();
  const children = [];
  let html = '';
  const el = {
    id,
    tagName: tag.toUpperCase(),
    textContent: '',
    className: '',
    disabled: false,
    dataset: {},
    style: { setProperty: vi.fn() },
    classList: makeClassList(),
    children,
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    removeEventListener(ev, fn) {
      const arr = listeners.get(ev);
      if (arr) {
        const i = arr.indexOf(fn);
        if (i >= 0) arr.splice(i, 1);
      }
    },
    click() {
      for (const fn of listeners.get('click') || []) {
        fn({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
      }
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return attrs[k]; },
    removeAttribute(k) { delete attrs[k]; },
    appendChild(child) { children.push(child); return child; },
    querySelector: () => null,
    blur: vi.fn(),
  };
  Object.defineProperty(el, 'innerHTML', {
    get() { return html; },
    set(v) { html = String(v); if (v === '') children.length = 0; },
  });
  return el;
}

function makeMockDocument(extraIds = []) {
  const elements = new Map();
  const ids = [
    'laser-heat-bar', 'laser-heat-fill', 'laser-heat-text', 'btn-select-laser', 'weapon-row-laser',
    'railgun-charge-bar', 'railgun-charge-fill', 'railgun-charge-text', 'btn-select-railgun', 'weapon-row-railgun',
    'railgun-row-name', 'railgun-row-status', 'btn-railgun-charge',
    'railgun-slew-status', 'railgun-barrel-reticle', 'railgun-reticle-status',
    'weapons-turret-pips', 'turret-bearing-count', 'btn-request-bow-align', 'btn-fire-laser',
    'main-gun-align-banner', 'main-gun-align-text',
    'helm-speed', 'helm-heading', 'helm-omega', 'helm-roll-telemetry', 'helm-pitch', 'helm-alt',
    'helm-throttle', 'helm-throttle-value', 'helm-throttle-slider', 'helm-throttle-panel',
    'btn-hyperspace',
    'enemy-ship-diagram', 'enemy-diagram-signal-msg', 'enemy-hull-pct', 'enemy-hull-outline',
    'enemy-main-drive', 'enemy-wpn-railgun', 'enemy-wpn-railgun-label',
    'enemy-wpn-laser', 'enemy-wpn-laser-label', 'enemy-wpn-torpedo', 'enemy-wpn-flak',
    ...extraIds,
  ];
  ids.forEach((id) => elements.set(id, makeEl(id)));
  const pips = ['laser_f1', 'laser_f2', 'laser_f3', 'laser_a1', 'laser_a2'].map((id) => {
    const el = makeEl(`pip-${id}`);
    el.dataset.turretId = id;
    return el;
  });

  const doc = {
    getElementById: (id) => elements.get(id) || null,
    createElement: (tag) => makeEl('', tag),
    querySelector: () => null,
    querySelectorAll: (sel) => (sel === '#weapons-turret-pips .turret-pip' ? pips : []),
  };
  return { elements, pips, doc };
}

function makeCorvette(overrides = {}) {
  const { weapons: wOver, grid: gOver, powerMap: pmOver, ...rest } = overrides;
  return {
    hullClass: 'corvette',
    hasHyperspace: false,
    team: 'alpha',
    hullHp: 600,
    maxHullHp: 600,
    angle: 0,
    pitch: 0,
    pos: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    shields: {
      hp: { fore: 100, aft: 100, port: 100, starboard: 100 },
      maxHp: { fore: 100, aft: 100, port: 100, starboard: 100 },
    },
    weaponsOnline: true,
    sensorsOnline: true,
    targetAvailable: true,
    powerMap: {
      weapons_laser: 0,
      weapons_railgun: 1,
      weapons_torpedo: 1,
      weapons_flak: 1,
      hyperspace: 0,
      ...(pmOver || {}),
    },
    grid: {
      rows: 10,
      cols: 14,
      hullClass: 'corvette',
      disabledSystems: ['weapons_laser', 'hyperspace'],
      tiles: [],
      ...(gOver || {}),
    },
    weapons: {
      hasLasers: false,
      chargeProgress: 0,
      railgunHealth: 100,
      railgunJammed: false,
      railgunMaxRange: 4500,
      torpedoHealth: 100,
      magazine: 8,
      maxMagazine: 8,
      flakHealth: 100,
      flakOnline: true,
      mainGun: {
        fixed: true,
        coneRad: 0.0349,
        alignErr: 0.0558,
        inCone: false,
        waveMotion: false,
      },
      ...(wOver || {}),
    },
    ...rest,
  };
}

function makeFrigate(overrides = {}) {
  const { weapons: wOver, ...rest } = overrides;
  return {
    hullClass: 'frigate',
    team: 'alpha',
    hullHp: 1200,
    maxHullHp: 1200,
    angle: 0,
    pitch: 0,
    pos: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    weaponsOnline: true,
    sensorsOnline: true,
    targetAvailable: true,
    powerMap: { weapons_laser: 1, weapons_railgun: 1, weapons_torpedo: 1, weapons_flak: 1 },
    weapons: {
      hasLasers: true,
      chargeProgress: 0,
      railgunHealth: 100,
      railgunJammed: false,
      railgunAngle: 0,
      laserHealth: 100,
      heat: 0,
      maxHeat: 100,
      torpedoHealth: 100,
      magazine: 8,
      maxMagazine: 8,
      torpedoConeHalfAngle: Math.PI / 4,
      turrets: [
        { id: 'laser_fwd_dorsal', yaw: 0, elev: 0.2, inArc: true, onTarget: true, firing: false },
        { id: 'laser_fwd_ventral', yaw: 0, elev: 0.2, inArc: true, onTarget: false, firing: false },
        { id: 'laser_broadside_port', yaw: 0, elev: 0.5, inArc: false, onTarget: false, firing: false },
        { id: 'laser_broadside_stbd', yaw: 0, elev: 0.5, inArc: false, onTarget: false, firing: false },
      ],
      mainGun: {
        fixed: true,
        coneRad: (9 * Math.PI) / 180,
        alignErr: 0.01,
        inCone: true,
        waveMotion: false,
      },
      ...(wOver || {}),
    },
    ...rest,
  };
}

function makeDreadnought(overrides = {}) {
  const { weapons: wOver, ...rest } = overrides;
  return {
    hullClass: 'dreadnought',
    team: 'alpha',
    hullHp: 2400,
    maxHullHp: 2400,
    angle: 0,
    pitch: 0,
    pos: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    weaponsOnline: true,
    sensorsOnline: true,
    targetAvailable: true,
    powerMap: { weapons_laser: 1, weapons_railgun: 1, weapons_torpedo: 1, weapons_flak: 1 },
    weapons: {
      hasLasers: true,
      chargeProgress: 0,
      railgunHealth: 100,
      railgunJammed: false,
      laserHealth: 100,
      turrets: [],
      mainGun: { fixed: true, coneRad: 0.0349, alignErr: 0.0558, inCone: false, waveMotion: true },
      ...(wOver || {}),
    },
    ...rest,
  };
}

describe('Phase 2 Slice 3: Corvette Consoles, HUD & Threat Warning', () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;

  afterEach(() => {
    globalThis.document = origDoc;
    globalThis.window = origWin;
  });

  describe('1. gunnery-targeting.js Corvette filtering & range rules', () => {
    it('omits laser from getAllowedWeaponsForTarget and rejects laser in isWeaponAllowedForTarget for Corvette', () => {
      const corvette = makeCorvette();
      expect(getAllowedWeaponsForTarget('enemy', corvette)).toEqual(['railgun', 'torpedo']);
      expect(getAllowedWeaponsForTarget('asteroid', corvette)).toEqual(['railgun', 'torpedo']);
      expect(getAllowedWeaponsForTarget('fragment', corvette)).toEqual(['railgun', 'torpedo']);
      expect(getAllowedWeaponsForTarget('derelict', corvette)).toEqual(['railgun', 'torpedo', 'flak']);
      expect(getAllowedWeaponsForTarget('torpedo', corvette)).toEqual(['flak']);

      expect(isWeaponAllowedForTarget('laser', 'enemy', corvette)).toBe(false);
      expect(isWeaponAllowedForTarget('railgun', 'enemy', corvette)).toBe(true);

      // Also works purely from weapons.hasLasers === false
      const noLaserShip = { weapons: { hasLasers: false } };
      expect(getAllowedWeaponsForTarget('enemy', noLaserShip)).toEqual(['railgun', 'torpedo']);
      expect(isWeaponAllowedForTarget('laser', 'asteroid', noLaserShip)).toBe(false);

      // Frigate & Dreadnought keep laser
      expect(getAllowedWeaponsForTarget('enemy', makeFrigate())).toEqual(['laser', 'railgun', 'torpedo']);
      expect(isWeaponAllowedForTarget('laser', 'enemy', makeDreadnought())).toBe(true);
    });

    it('returns 0 max range for laser and 4500m for railgun on Corvette', () => {
      const corvette = makeCorvette();
      expect(getWeaponMaxRange('laser', corvette)).toBe(0);
      expect(getWeaponMaxRange('railgun', corvette)).toBe(4500);

      // Even without explicit railgunMaxRange, fixed-bow Corvette stays at 4500m (not Dreadnought 6750m)
      const bareCorvette = {
        hullClass: 'corvette',
        weapons: { hasLasers: false, mainGun: { fixed: true, waveMotion: false } },
      };
      expect(getWeaponMaxRange('laser', bareCorvette)).toBe(0);
      expect(getWeaponMaxRange('railgun', bareCorvette)).toBe(4500);
      expect(getWeaponMaxRange('railgun', makeDreadnought())).toBe(6750);
    });
  });

  describe('2. controls-weapons.js Corvette HUD, bow align, orders, SFX & enemy diagram', () => {
    it('disables laser firing and permits bow align on Corvette', () => {
      const weapons = new WeaponsController({ send: vi.fn(), myTeam: 'alpha' });
      weapons.latestSnapshot = { state: 'playing' };
      const corvette = makeCorvette();
      weapons._lastShip = corvette;

      expect(weapons.canFireLaser(corvette)).toBe(false);
      expect(weapons.canRequestBowAlign(corvette)).toBe(true);

      weapons.requestBowAlign();
      expect(weapons.send).toHaveBeenCalledWith(expect.objectContaining({
        type: 'weapons_input',
        requestBowAlign: true,
      }));
    });

    it('hides #weapon-row-laser, keeps #weapons-turret-pips hidden, shows #btn-request-bow-align, and updates railgun labels for Corvette then switches to Nebulon-B Frigate', () => {
      const { doc, elements, pips } = makeMockDocument();
      globalThis.document = doc;
      const weapons = new WeaponsController({ myTeam: 'alpha' });
      weapons.latestSnapshot = { state: 'playing' };

      const corvette = makeCorvette();
      weapons.updateHUD(corvette);

      expect(elements.get('weapon-row-laser').classList.contains('hidden')).toBe(true);
      expect(elements.get('weapons-turret-pips').classList.contains('hidden')).toBe(true);
      expect(elements.get('btn-request-bow-align').classList.contains('hidden')).toBe(false);
      expect(elements.get('btn-request-bow-align').disabled).toBe(false);

      expect(elements.get('railgun-row-name').textContent).toBe('FIXED BOW RAILGUN');
      expect(elements.get('railgun-row-status').textContent).toBe('900 m/s · +25% DMG & ROF · FIXED BOW');
      expect(elements.get('btn-railgun-charge').textContent).toBe('CHARGE & FIRE RAILGUN');
      expect(elements.get('railgun-slew-status').textContent).toBe('FIXED');
      expect(elements.get('railgun-reticle-status').textContent).toBe('3.2°');

      // In cone -> 0.6°
      weapons.updateHUD(makeCorvette({
        weapons: {
          mainGun: { fixed: true, coneRad: 0.0349, alignErr: 0.01, inCone: true, waveMotion: false },
        },
      }));
      expect(elements.get('railgun-reticle-status').textContent).toBe('0.6°');
      expect(elements.get('railgun-reticle-status').className).toContain('nominal');

      // Switch to Nebulon-B Frigate -> restores laser row, shows 4 turret pips, keeps fixed chin bow-align
      weapons.updateHUD(makeFrigate());
      expect(elements.get('weapon-row-laser').classList.contains('hidden')).toBe(false);
      expect(elements.get('weapons-turret-pips').classList.contains('hidden')).toBe(false);
      expect(elements.get('turret-bearing-count').textContent).toBe('TURRETS 1/4');
      expect(pips.slice(0, 4).map((p) => p.textContent)).toEqual(['FD', 'FV', 'LP', 'RS']);
      expect(pips[4].classList.contains('hidden')).toBe(true);
      expect(elements.get('btn-request-bow-align').classList.contains('hidden')).toBe(false);
      expect(elements.get('railgun-row-name').textContent).toBe('SPINAL CHIN RAILGUN');
      expect(elements.get('railgun-row-status').textContent).toBe('900 m/s · FIXED BOW ±9° · 360 DMG');
      expect(elements.get('btn-railgun-charge').textContent).toBe('CHARGE & FIRE RAILGUN');
      expect(elements.get('railgun-slew-status').textContent).toBe('FIXED');
      expect(elements.get('railgun-reticle-status').textContent).toBe('0.6°');
    });

    it('updates railgun row labels via row.querySelector when ID elements are absent', () => {
      const elements = new Map();
      const qName = makeEl('', 'span');
      const qSub = makeEl('', 'span');
      const qBtn = makeEl('', 'button');
      const row = makeEl('weapon-row-railgun');
      row.querySelector = (sel) => {
        if (sel.includes('railgun-name')) return qName;
        if (sel.includes('railgun-sub')) return qSub;
        if (sel.includes('railgun-btn')) return qBtn;
        return null;
      };
      elements.set('weapon-row-railgun', row);
      elements.set('btn-request-bow-align', makeEl('btn-request-bow-align'));

      globalThis.document = {
        getElementById: (id) => elements.get(id) || null,
        querySelector: () => null,
        querySelectorAll: () => [],
      };
      const weapons = new WeaponsController({ myTeam: 'alpha' });
      weapons.updateDreadnoughtPanel(makeCorvette(), makeCorvette().weapons);
      expect(qName.textContent).toBe('FIXED BOW RAILGUN');
      expect(qSub.textContent).toBe('900 m/s · +25% DMG & ROF · FIXED BOW');
      expect(qBtn.textContent).toBe('CHARGE & FIRE RAILGUN');
    });

    it('uses standard playRailgunCharge for Corvette railgun orders and rejects laser orders', () => {
      const send = vi.fn();
      const sound = {
        playRailgunCharge: vi.fn(),
        startMainGunCharge: vi.fn(),
      };
      const weapons = new WeaponsController({ send, sound, myTeam: 'alpha' });
      weapons.latestSnapshot = { state: 'playing' };
      const corvette = makeCorvette();
      weapons._lastShip = corvette;

      const enemyTarget = {
        key: 'enemy:omega',
        type: 'enemy',
        id: 'omega',
        acquired: true,
        distance: 2000,
        pos: { x: 2000, y: 0, z: 0 },
        vel: { x: 0, y: 0, z: 0 },
      };

      expect(weapons.orderWeaponOnTarget(enemyTarget, 'laser')).toBe(false);
      expect(send).not.toHaveBeenCalled();

      expect(weapons.orderWeaponOnTarget(enemyTarget, 'railgun')).toBe(true);
      expect(sound.playRailgunCharge).toHaveBeenCalledTimes(1);
      expect(sound.startMainGunCharge).not.toHaveBeenCalled();
    });

    it('rebuilds pinned target box buttons without laser when switching from Frigate to Corvette and gates Frigate torpedoes outside ±45°', () => {
      const { doc } = makeMockDocument();
      globalThis.document = doc;
      const weapons = new WeaponsController({ myTeam: 'alpha' });

      const view = {
        el: makeEl('box'),
        typeEl: makeEl('t'),
        nameEl: makeEl('n'),
        distEl: makeEl('d'),
        hpWrap: makeEl('hw'),
        hpBar: makeEl('hb'),
        hpText: makeEl('ht'),
        acqEl: makeEl('aq'),
        acqText: makeEl('at'),
        acqBar: makeEl('ab'),
        actionsEl: makeEl('acts'),
        buttons: new Map(),
        renderedSig: null,
      };
      const targetAhead = {
        key: 'enemy:omega',
        type: 'enemy',
        id: 'omega',
        label: 'ENEMY',
        distance: 1200,
        pos: { x: 1200, y: 0, z: 0 },
        hp: 500,
        maxHp: 1200,
        acquired: true,
      };
      const targetBroadside = {
        ...targetAhead,
        pos: { x: 0, y: 1200, z: 0 },
      };

      const frigate = makeFrigate();
      weapons._syncBoxView(view, targetAhead, frigate);
      expect(view.buttons.has('laser')).toBe(true);
      expect(view.buttons.has('__bow_align')).toBe(true);
      expect(view.buttons.get('__bow_align').nameSpan.textContent).toBe('REQUEST BOW ALIGN');
      expect(view.buttons.get('__bow_align').badgeSpan.textContent).toBe('ALIGNED');
      expect(view.buttons.get('__bow_align').subSpan.textContent).toBe('');
      expect(view.buttons.get('torpedo').btn.classList.contains('is-out-of-arc')).toBe(false);
      expect(view.buttons.get('torpedo').btn.disabled).toBe(false);

      weapons._syncBoxView(view, targetBroadside, frigate);
      expect(view.buttons.get('torpedo').btn.classList.contains('is-out-of-arc')).toBe(true);
      expect(view.buttons.get('torpedo').badgeSpan.textContent).toBe('OUT OF ARC');
      expect(view.buttons.get('torpedo').btn.disabled).toBe(true);

      weapons._syncBoxView(view, targetAhead, makeCorvette({
        weapons: {
          mainGun: { fixed: true, coneRad: (10 * Math.PI) / 180, alignErr: (8 * Math.PI) / 180, inCone: true, waveMotion: false },
        },
      }));
      expect(view.buttons.has('laser')).toBe(false);
      expect(view.buttons.has('railgun')).toBe(true);
      expect(view.buttons.has('torpedo')).toBe(true);
      expect(view.buttons.has('__bow_align')).toBe(true);
      expect(view.buttons.get('__bow_align').nameSpan.textContent).toBe('REQUEST BOW ALIGN');
      expect(view.buttons.get('__bow_align').badgeSpan.textContent).toBe('ALIGNED');
      expect(view.buttons.get('__bow_align').subSpan.textContent).toBe('');

      weapons._syncBoxView(view, targetAhead, makeCorvette({
        weapons: {
          mainGun: { fixed: true, coneRad: (10 * Math.PI) / 180, alignErr: 0.0558, inCone: false, waveMotion: false },
        },
      }));
      expect(view.buttons.get('__bow_align').nameSpan.textContent).toBe('REQUEST BOW ALIGN');
      expect(view.buttons.get('__bow_align').badgeSpan.textContent).toBe('3.2°');
      expect(view.buttons.get('__bow_align').subSpan.textContent).toBe('');
    });

    it('marks enemy Corvette #enemy-wpn-laser as N/A / .unequipped and omits PULSE LASERS from buildEnemyDamageReport', () => {
      const { doc, elements } = makeMockDocument();
      globalThis.document = doc;
      const weapons = new WeaponsController({ myTeam: 'alpha' });

      const enemyCorvette = makeCorvette({
        team: 'omega',
        weapons: { hasLasers: false, laserHealth: 0 },
        powerMap: { weapons_laser: 0, weapons_railgun: 1, weapons_torpedo: 1, weapons_flak: 1 },
      });

      expect(getEnemyWeaponStatus('laser', enemyCorvette)).toBe('unequipped');

      const report = buildEnemyDamageReport(enemyCorvette, { targetAvailable: true });
      const labels = report.systems.map((s) => s.label);
      expect(labels).not.toContain('PULSE LASERS');
      expect(labels).toContain('ALL SYSTEMS');

      weapons.updateEnemyDiagram(enemyCorvette, makeFrigate());
      const laserEl = elements.get('enemy-wpn-laser');
      const laserLabelEl = elements.get('enemy-wpn-laser-label');
      expect(laserEl.classList.contains('unequipped')).toBe(true);
      expect(laserEl.getAttribute('data-status')).toBe('unequipped');
      expect(laserLabelEl.textContent).toBe('N/A');
      expect(laserLabelEl.classList.contains('unequipped')).toBe(true);

      // Switching back to Frigate clears .unequipped and restores LAS
      weapons.updateEnemyDiagram(makeFrigate({ team: 'omega' }), makeFrigate());
      expect(laserEl.classList.contains('unequipped')).toBe(false);
      expect(laserEl.classList.contains('nominal')).toBe(true);
      expect(laserLabelEl.textContent).toBe('LAS');
    });
  });

  describe('3. controls-helm.js bow-align banner for Corvette vs Dreadnought', () => {
    it('displays RAILGUN ON BORESIGHT and GUNNERY: ALIGN BOW FOR RAILGUN for Corvette while keeping MAIN GUN for Dreadnought', () => {
      const { doc, elements } = makeMockDocument();
      globalThis.document = doc;
      const helm = new HelmController({ send: () => {} });
      helm.latestSnapshot = { state: 'playing' };

      const banner = elements.get('main-gun-align-banner');
      const text = elements.get('main-gun-align-text');

      helm.updateMainGunAlignBanner(makeCorvette({ mainGunAlignRequest: 5.0 }));
      expect(banner.classList.contains('hidden')).toBe(false);
      expect(text.textContent).toBe('GUNNERY: ALIGN BOW FOR RAILGUN — ERR 3.2°');

      helm.updateMainGunAlignBanner(makeCorvette({
        mainGunAlignRequest: 2.5,
        weapons: { mainGun: { fixed: true, coneRad: 0.0349, alignErr: 0.01, inCone: true, waveMotion: false } },
      }));
      expect(banner.classList.contains('hidden')).toBe(false);
      expect(banner.classList.contains('on-boresight')).toBe(true);
      expect(text.textContent).toBe('RAILGUN ON BORESIGHT');

      // Dreadnought still displays MAIN GUN
      helm.updateMainGunAlignBanner(makeDreadnought({ mainGunAlignRequest: 5.0 }));
      expect(text.textContent).toBe('GUNNERY: ALIGN BOW FOR MAIN GUN — ERR 3.2°');

      helm.updateMainGunAlignBanner(makeDreadnought({
        mainGunAlignRequest: 2.5,
        weapons: { mainGun: { fixed: true, coneRad: 0.0349, alignErr: 0.01, inCone: true, waveMotion: true } },
      }));
      expect(text.textContent).toBe('MAIN GUN ON BORESIGHT');
    });

    it('hides #btn-hyperspace on Corvette and shows it on Frigate and Battlestar, and blocks triggerHyperspace / [H] hotkey on Corvette', () => {
      const { doc, elements } = makeMockDocument();
      globalThis.document = doc;
      const send = vi.fn();
      const helm = new HelmController({ send, isActive: true });
      helm.latestSnapshot = { state: 'playing' };

      const btnHyperspace = elements.get('btn-hyperspace');

      // Corvette hides #btn-hyperspace and disables it
      const corvette = makeCorvette();
      helm.updateHUD(corvette);
      expect(btnHyperspace.classList.contains('hidden')).toBe(true);
      expect(btnHyperspace.disabled).toBe(true);

      // Direct triggerHyperspace() and [H] hotkey are blocked on Corvette
      helm.triggerHyperspace();
      helm.handleKeyDown({
        code: 'KeyH',
        repeat: false,
        preventDefault: vi.fn(),
      });
      expect(send).not.toHaveBeenCalled();

      // Frigate restores #btn-hyperspace visibility
      helm.updateHUD(makeFrigate({
        hyperspace: { state: 'ready', charge: 0, health: 100 },
        powerMap: { hyperspace: 1, main_drive: 1, rcs_thrusters: 1 },
      }));
      expect(btnHyperspace.classList.contains('hidden')).toBe(false);
      expect(btnHyperspace.disabled).toBe(false);

      // Battlestar shows #btn-hyperspace visibility as well
      helm.updateHUD({
        hullClass: 'battlestar',
        hasShields: false,
        hasHyperspace: true,
        pos: { x: 0, y: 0, z: 0 },
        vel: { x: 0, y: 0, z: 0 },
        angle: 0,
        pitch: 0,
        hyperspace: { state: 'ready', charge: 0, health: 100 },
        powerMap: { hyperspace: 1, main_drive: 1, rcs_thrusters: 1 },
      });
      expect(btnHyperspace.classList.contains('hidden')).toBe(false);
      expect(btnHyperspace.disabled).toBe(false);

      // Verify Frigate/Battlestar triggerHyperspace sends toggleHyperspace
      helm.triggerHyperspace();
      expect(send).toHaveBeenCalledWith({ type: 'helm_input', toggleHyperspace: true });
    });
  });

  describe('4. controls-engineer.js disabled weapons_laser & hyperspace on Corvette', () => {
    it('detects weapons_laser and hyperspace as disabled and rejects boost, drone assignment, hover & drop', () => {
      const send = vi.fn();
      const eng = new EngineerController({ send });
      eng.latestSnapshot = { state: 'playing' };
      eng.setActive(true);
      eng.updateHUD(makeCorvette());

      expect(eng.isSystemDisabled('weapons_laser')).toBe(true);
      expect(eng.isSystemDisabled('hyperspace')).toBe(true);
      expect(eng.isSystemDisabled('weapons_railgun')).toBe(false);

      // Direct boost & drone calls rejected
      expect(eng.toggleSystemBoost('weapons_laser')).toBe(false);
      expect(eng.assignDroneToSubsystem(1, 'weapons_laser')).toBe(false);
      expect(send).not.toHaveBeenCalled();

      // Canvas click on weapons_laser box rejected
      const laserSys = EXTERNAL_SYSTEMS.find((s) => s.key === 'weapons_laser');
      const box = getPerimeterBoxRect(
        laserSys,
        eng.gridOffsetX,
        eng.gridOffsetY,
        eng.tileSize,
        eng.protrusion,
        eng._getBoxDims(),
      );
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;

      expect(eng.handleGridPointAction(cx, cy)).toBe(false);
      expect(send).not.toHaveBeenCalled();

      // Drone hover & drop over weapons_laser box ignored
      eng.draggedDrone = { droneId: 1, droneIndex: 0, startX: 10, startY: 10, currentX: 10, currentY: 10, isDragging: true };
      eng.handlePointerMove(cx, cy);
      expect(eng.hoveredSubsystemKey).toBe(null);

      eng.handlePointerUp(cx, cy);
      expect(send).not.toHaveBeenCalled();
    });

    it('draws nothing for disabled weapons_laser / hyperspace (no box, header, UNEQUIPPED or N/A) while enabled systems still draw, and updates static layer key', () => {
      const eng = new EngineerController({ send: vi.fn() });
      eng.updateHUD(makeFrigate());
      const frigateKey = eng._computeStaticLayerKey(1280, 820);

      eng.updateHUD(makeCorvette({
        powerMap: { weapons_laser: 0, weapons_railgun: 1, poolLimited: true, powerSides: {} },
      }));
      const corvetteKey = eng._computeStaticLayerKey(1280, 820);
      expect(corvetteKey).not.toBe(frigateKey);

      const texts = [];
      const ctx = {
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        stroke: vi.fn(),
        fill: vi.fn(),
        arc: vi.fn(),
        fillRect: vi.fn(),
        strokeRect: vi.fn(),
        fillText: vi.fn((txt) => texts.push(String(txt))),
      };

      const origExternal = eng.externalSystems;
      eng.externalSystems = [EXTERNAL_SYSTEMS.find((s) => s.key === 'weapons_laser'), EXTERNAL_SYSTEMS.find((s) => s.key === 'hyperspace')];
      eng.drawPerimeterSystems(ctx);
      expect(texts).toEqual([]);
      expect(ctx.fillRect).not.toHaveBeenCalled();
      expect(ctx.strokeRect).not.toHaveBeenCalled();
      expect(ctx.stroke).not.toHaveBeenCalled();

      eng.externalSystems = [EXTERNAL_SYSTEMS.find((s) => s.key === 'weapons_railgun')];
      eng.drawPerimeterSystems(ctx);
      eng.externalSystems = origExternal;
      expect(texts.length).toBeGreaterThan(0);

      expect(texts).not.toContain('LASER');
      expect(texts).not.toContain('HYPER');
      expect(texts).not.toContain('UNEQUIPPED');
      expect(texts).not.toContain('N/A');
      expect(texts).not.toContain('POOL STARVED');
      expect(texts).not.toContain('OFFLINE');
    });
  });

  describe('5. threat-warning.js Corvette fixed-bow railgun evaluation', () => {
    it('evaluates enemy Corvette fixed railgun along enemy heading (angle, pitch) at 4500m range', () => {
      const snap = { state: 'playing', replayActive: false };
      const myShip = makeFrigate({ pos: { x: 4000, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 } });

      // Enemy Corvette pointing directly at myShip (angle = 0), even if turret fields point away
      const enemyCorvetteOnBow = makeCorvette({
        team: 'omega',
        pos: { x: 0, y: 0, z: 0 },
        angle: 0,
        pitch: 0,
        weapons: {
          charging: true,
          chargeProgress: 0.65,
          railgunHealth: 100,
          railgunAngle: Math.PI, // ignored for fixed-bow corvette
          railgunPitch: 0,
          mainGun: { fixed: true, waveMotion: false },
        },
      });

      const threat = evaluateRailgunThreat(myShip, enemyCorvetteOnBow, snap);
      expect(threat.active).toBe(true);
      expect(threat.isDreadnought).toBe(false);
      expect(threat.maxRange).toBe(4500);
      expect(threat.inSights).toBe(true);
      expect(threat.sightErrDeg).toBeCloseTo(0, 1);

      // Enemy Corvette rotated 60 deg off-bow is NOT in sights even if railgunAngle = 0
      const enemyCorvetteOffBow = makeCorvette({
        team: 'omega',
        pos: { x: 0, y: 0, z: 0 },
        angle: Math.PI / 3,
        pitch: 0,
        weapons: {
          charging: true,
          chargeProgress: 0.65,
          railgunHealth: 100,
          railgunAngle: 0,
          mainGun: { fixed: true, waveMotion: false },
        },
      });
      const offThreat = evaluateRailgunThreat(myShip, enemyCorvetteOffBow, snap);
      expect(offThreat.active).toBe(true);
      expect(offThreat.inSights).toBe(false);
      expect(offThreat.sightErrDeg).toBeCloseTo(60, 0);

      // Beyond 4500m -> inactive (unlike Dreadnought 6750m)
      const farTarget = makeFrigate({ pos: { x: 5000, y: 0, z: 0 } });
      expect(evaluateRailgunThreat(farTarget, enemyCorvetteOnBow, snap).active).toBe(false);
    });
  });

  describe('6. main.js audio gating & style.css rules', () => {
    it('suppresses Dreadnought Wave Motion Gun audio for Corvette and uses standard railgun charge SFX', () => {
      const client = new BroadsideClient();
      client.team = 'alpha';
      client.sound = {
        mainGunShip: false,
        mainGunCharge: null,
        startMainGunCharge: vi.fn(),
        updateMainGunCharge: vi.fn(),
        stopMainGunCharge: vi.fn(),
        stopRailgunCharge: vi.fn(),
        updateWarpChargeSound: vi.fn(),
        startWarpTravelSound: vi.fn(),
        stopWarpTravelSound: vi.fn(),
      };
      client.renderer = null;
      client.updateEngineSound = vi.fn();

      // Minimal snapshot through audio block (lines ~5050-5093)
      const corvette = makeCorvette({
        weapons: {
          charging: true,
          chargeProgress: 0.5,
          railgunHealth: 100,
          mainGun: { fixed: true, waveMotion: false },
        },
      });
      client.handleSnapshot({ state: 'playing', replayActive: false, ships: { alpha: corvette } });
      expect(client.sound.mainGunShip).toBe(false);
      expect(client.sound.startMainGunCharge).not.toHaveBeenCalled();

      // Dreadnought triggers Wave Motion Gun charge whine
      const dread = makeDreadnought({
        weapons: {
          charging: true,
          chargeProgress: 0.5,
          railgunHealth: 100,
          mainGun: { fixed: true, waveMotion: true },
        },
      });
      client.handleSnapshot({ state: 'playing', replayActive: false, ships: { alpha: dread } });
      expect(client.sound.mainGunShip).toBe(true);
      expect(client.sound.startMainGunCharge).toHaveBeenCalledTimes(1);
    });

    it('contains CSS rules for .weapon-row.hidden and #enemy-ship-diagram .enemy-wpn-light.unequipped without emojis', () => {
      expect(styleCss).toContain('.weapon-row.hidden');
      expect(styleCss).toContain('#enemy-ship-diagram .enemy-wpn-light.unequipped');
      const testSrc = fs.readFileSync(path.join(__dirname, 'corvette-consoles.test.js'), 'utf8');
      expect(EMOJI_PATTERN.test(testSrc)).toBe(false);
    });
  });
});
