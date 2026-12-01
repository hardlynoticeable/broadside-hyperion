/**
 * BROADSIDE HYPERION — Dreadnought Weapons console, enemy diagram and Helm main-gun cue tests
 * (Yamato PLAN WI-8 / WI-9, A10).
 *
 * Covers the turret pip states and count, the MAIN GUN / FIXED / ALIGN BOW / ON BORESIGHT readout,
 * the REQUEST BOW ALIGN button, the dreadnought enemy diagram labels and silhouette, and the Helm
 * alignment banner. Frigate UI must stay unchanged. All sample data is made up and headless.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import {
  WeaponsController,
  buildEnemyDamageReport,
  drawEnemyDiagram,
  formatMainGunError,
  getTurretPipState,
} from '../../public/js/controls-weapons.js';
import { HelmController } from '../../public/js/controls-helm.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, '../../public');
const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');

const EMOJI_PATTERN = /\p{Extended_Pictographic}/u;
const PIP_IDS = ['laser_f1', 'laser_f2', 'laser_f3', 'laser_a1', 'laser_a2'];
const PIP_STATES = ['on-target', 'slewing', 'below-deck', 'out-of-arc'];

function makeClassList() {
  const set = new Set();
  return {
    _c: set,
    add(...cs) { cs.forEach((c) => set.add(c)); },
    remove(...cs) { cs.forEach((c) => set.delete(c)); },
    contains(c) { return set.has(c); },
  };
}

function makeEl(id = '') {
  const attrs = {};
  return {
    id,
    textContent: '',
    className: '',
    disabled: false,
    dataset: {},
    style: {},
    classList: makeClassList(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    blur: vi.fn(),
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return attrs[k]; },
    querySelector: () => null,
  };
}

/**
 * Builds a headless document with the weapons and helm ids used by the HUD code.
 * Pips are only returned for the turret-strip selector.
 */
function makeDom(extraIds = []) {
  const elements = new Map();
  const ids = [
    'laser-heat-bar', 'laser-heat-fill', 'laser-heat-text', 'btn-select-laser', 'weapon-row-laser',
    'railgun-charge-bar', 'railgun-charge-fill', 'btn-select-railgun', 'weapon-row-railgun',
    'railgun-row-name', 'railgun-row-status', 'btn-railgun-charge',
    'railgun-slew-status', 'railgun-barrel-reticle', 'railgun-reticle-status',
    'weapons-turret-pips', 'turret-bearing-count', 'btn-request-bow-align', 'btn-fire-laser',
    'main-gun-align-banner', 'main-gun-align-text',
    'helm-speed', 'helm-heading', 'helm-omega', 'helm-roll-telemetry', 'helm-pitch', 'helm-alt',
    'helm-throttle', 'helm-throttle-value', 'helm-throttle-slider', 'helm-throttle-panel',
    ...extraIds,
  ];
  ids.forEach((id) => elements.set(id, makeEl(id)));
  const pips = PIP_IDS.map((id) => {
    const el = makeEl(`pip-${id}`);
    el.dataset.turretId = id;
    return el;
  });
  const doc = {
    getElementById: (id) => elements.get(id) || null,
    querySelector: () => null,
    querySelectorAll: (sel) => (sel === '#weapons-turret-pips .turret-pip' ? pips : []),
  };
  return { elements, pips, doc };
}

function turret(id, overrides = {}) {
  return { id, yaw: 0, elev: 0.5, inArc: false, onTarget: false, firing: false, ...overrides };
}

function dreadTurrets() {
  return [
    turret('laser_f1', { inArc: true, onTarget: true }),
    turret('laser_f2', { inArc: true, firing: true }),
    turret('laser_f3', { inArc: false, elev: 0 }),
    turret('laser_a1', { inArc: false, elev: 0.01 }),
    turret('laser_a2', { inArc: false, elev: 0.5 }),
  ];
}

function dreadShip(overrides = {}) {
  const { weapons: weaponOverrides, ...rest } = overrides;
  return {
    hullClass: 'dreadnought',
    team: 'alpha',
    hullHp: 2400,
    angle: 0,
    pos: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    powerMap: { weapons_railgun: 1, weapons_laser: 1 },
    weapons: {
      chargeProgress: 0,
      railgunHealth: 100,
      railgunJammed: false,
      laserHealth: 100,
      heat: 0,
      maxHeat: 100,
      turrets: dreadTurrets(),
      mainGun: { fixed: true, coneRad: 0.0349, alignErr: 0.0558, inCone: false },
      ...(weaponOverrides || {}),
    },
    ...rest,
  };
}

function frigateTurrets() {
  return [
    turret('laser_fwd_dorsal', { inArc: true, onTarget: true }),
    turret('laser_fwd_ventral', { inArc: true, firing: true }),
    turret('laser_broadside_port', { inArc: false, elev: 0.5 }),
    turret('laser_broadside_stbd', { inArc: false, elev: 0.01 }),
  ];
}

function frigateShip(overrides = {}) {
  const { weapons: wOver, ...rest } = overrides;
  return {
    hullClass: 'frigate',
    team: 'alpha',
    hullHp: 1200,
    maxHullHp: 1200,
    angle: 0,
    pos: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    powerMap: { weapons_railgun: 1, weapons_laser: 1 },
    weapons: {
      chargeProgress: 0,
      railgunHealth: 100,
      railgunJammed: false,
      laserHealth: 100,
      heat: 0,
      maxHeat: 100,
      railgunAngle: 0,
      torpedoConeHalfAngle: Math.PI / 4,
      turrets: frigateTurrets(),
      mainGun: { fixed: true, coneRad: (9 * Math.PI) / 180, alignErr: 0.0558, inCone: false, waveMotion: false },
      ...(wOver || {}),
    },
    ...rest,
  };
}

function genericShip(overrides = {}) {
  return {
    hullClass: 'custom',
    team: 'alpha',
    hullHp: 1000,
    angle: 0,
    pos: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    powerMap: { weapons_railgun: 1, weapons_laser: 1 },
    weapons: { chargeProgress: 0, railgunHealth: 100, railgunJammed: false, laserHealth: 100, heat: 0, maxHeat: 100, railgunAngle: 0 },
    ...overrides,
  };
}

describe('getTurretPipState', () => {
  it('returns exactly one state per turret', () => {
    expect(getTurretPipState({ onTarget: true, inArc: true, elev: 0.5 })).toBe('on-target');
    expect(getTurretPipState({ onTarget: false, inArc: true, elev: 0.5 })).toBe('slewing');
    expect(getTurretPipState({ onTarget: false, inArc: false, elev: 0 })).toBe('below-deck');
    expect(getTurretPipState({ onTarget: false, inArc: false, elev: 0.02 })).toBe('below-deck');
    expect(getTurretPipState({ onTarget: false, inArc: false, elev: 0.5 })).toBe('out-of-arc');
    expect(getTurretPipState(undefined)).toBe('out-of-arc');
  });

  it('formats the bore error in degrees with one decimal and the degree sign', () => {
    expect(formatMainGunError(0.0558)).toBe('ERR 3.2°');
    expect(formatMainGunError(0)).toBe('ERR 0.0°');
    expect(formatMainGunError(undefined)).toBe('ERR --.-°');
  });
});

describe('WeaponsController dreadnought turret strip and main-gun readout', () => {
  const origDoc = globalThis.document;
  afterEach(() => { globalThis.document = origDoc; });

  it('sets one state class per pip, adds firing, and writes the on-target count', () => {
    const { pips, doc, elements } = makeDom();
    globalThis.document = doc;
    const weapons = new WeaponsController({ myTeam: 'alpha' });
    weapons.updateHUD(dreadShip());

    const byId = Object.fromEntries(pips.map((p) => [p.dataset.turretId, p]));
    expect(byId.laser_f1.classList.contains('on-target')).toBe(true);
    expect(byId.laser_f2.classList.contains('slewing')).toBe(true);
    expect(byId.laser_f2.classList.contains('firing')).toBe(true);
    expect(byId.laser_f3.classList.contains('below-deck')).toBe(true);
    expect(byId.laser_a1.classList.contains('below-deck')).toBe(true);
    expect(byId.laser_a2.classList.contains('out-of-arc')).toBe(true);
    expect(byId.laser_f1.classList.contains('firing')).toBe(false);
    for (const pip of pips) {
      const states = PIP_STATES.filter((s) => pip.classList.contains(s));
      expect(states.length).toBe(1);
    }

    expect(elements.get('turret-bearing-count').textContent).toBe('TURRETS 1/5');
    expect(elements.get('weapons-turret-pips').classList.contains('hidden')).toBe(false);
  });

  it('switches the railgun row to MAIN GUN / FIXED and shows the alignment hint with the error', () => {
    const { doc, elements } = makeDom();
    globalThis.document = doc;
    const weapons = new WeaponsController({ myTeam: 'alpha' });
    weapons.updateHUD(dreadShip());

    expect(elements.get('railgun-row-name').textContent).toBe('MAIN GUN');
    expect(elements.get('railgun-row-status').textContent).toBe('FIXED BOW MOUNT');
    expect(elements.get('railgun-slew-status').textContent).toBe('FIXED');
    expect(elements.get('railgun-reticle-status').textContent).toBe('ALIGN BOW | ERR 3.2°');
    expect(elements.get('btn-railgun-charge').textContent).toBe('CHARGE & FIRE MAIN GUN');

    weapons.updateHUD(dreadShip({ weapons: { mainGun: { fixed: true, coneRad: 0.0349, alignErr: 0.01, inCone: true } } }));
    expect(elements.get('railgun-reticle-status').textContent).toBe('ON BORESIGHT | ERR 0.6°');
    expect(elements.get('railgun-reticle-status').className).toContain('nominal');
  });

  it('shows the bow-align button for dreadnought and Nebulon-B frigate, and hides it for a non-fixed-bow hull', () => {
    const { doc, elements } = makeDom();
    globalThis.document = doc;
    const weapons = new WeaponsController({ myTeam: 'alpha' });
    weapons.updateHUD(dreadShip());
    const btn = elements.get('btn-request-bow-align');
    expect(btn.classList.contains('hidden')).toBe(false);
    expect(btn.disabled).toBe(false);

    weapons.updateHUD(frigateShip());
    expect(btn.classList.contains('hidden')).toBe(false);
    expect(btn.disabled).toBe(false);

    weapons.updateHUD(genericShip());
    expect(btn.classList.contains('hidden')).toBe(true);
  });

  it('switches to Nebulon-B frigate labels/4 pips cleanly and restores generic labels on a non-fixed-bow hull', () => {
    const { doc, elements, pips } = makeDom();
    globalThis.document = doc;
    const weapons = new WeaponsController({ myTeam: 'alpha' });
    weapons.updateHUD(dreadShip());
    expect(elements.get('railgun-row-name').textContent).toBe('MAIN GUN');

    weapons.updateHUD(frigateShip());
    expect(elements.get('railgun-row-name').textContent).toBe('SPINAL CHIN RAILGUN');
    expect(elements.get('railgun-row-status').textContent).toBe('900 m/s · FIXED BOW ±9° · 360 DMG');
    expect(elements.get('railgun-slew-status').textContent).toBe('FIXED');
    expect(elements.get('railgun-reticle-status').textContent).toBe('ALIGN BOW | ERR 3.2°');
    expect(elements.get('btn-railgun-charge').textContent).toBe('CHARGE & FIRE RAILGUN');
    expect(elements.get('weapons-turret-pips').classList.contains('hidden')).toBe(false);
    expect(elements.get('turret-bearing-count').textContent).toBe('TURRETS 1/4');
    expect(pips.slice(0, 4).map((p) => p.textContent)).toEqual(['FD', 'FV', 'LP', 'RS']);
    expect(pips[4].classList.contains('hidden')).toBe(true);
    expect(elements.get('btn-request-bow-align').classList.contains('hidden')).toBe(false);

    weapons.updateHUD(genericShip());
    expect(elements.get('railgun-row-name').textContent).toBe('HEAVY HYPERION RAILGUN');
    expect(elements.get('railgun-row-status').textContent).toBe('900 m/s ARMOR-PIERCING');
    expect(elements.get('railgun-slew-status').textContent).toBe('ALIGNED');
    expect(elements.get('railgun-reticle-status').textContent).toBe('READY');
    expect(elements.get('btn-railgun-charge').textContent).toBe('CHARGE & RELEASE RAILGUN');
    expect(elements.get('weapons-turret-pips').classList.contains('hidden')).toBe(true);
    expect(elements.get('btn-request-bow-align').classList.contains('hidden')).toBe(true);
    for (const pip of pips) {
      expect(PIP_STATES.some((s) => pip.classList.contains(s))).toBe(false);
    }
  });

  it('keeps Nebulon-B frigate on FIXED and a non-fixed-bow generic hull on SLEWING', () => {
    const { doc, elements } = makeDom();
    globalThis.document = doc;
    const weapons = new WeaponsController({ myTeam: 'alpha' });
    weapons.updateHUD(frigateShip({ weapons: { chargeProgress: 0, railgunHealth: 100, railgunJammed: false, railgunAngle: 1.0, turrets: frigateTurrets(), mainGun: { fixed: true, alignErr: 0.01, inCone: true } } }));
    expect(elements.get('railgun-slew-status').textContent).toBe('FIXED');
    expect(elements.get('railgun-row-name').textContent).toBe('SPINAL CHIN RAILGUN');

    weapons.updateHUD(genericShip({ weapons: { chargeProgress: 0, railgunHealth: 100, railgunJammed: false, railgunAngle: 1.0 } }));
    expect(elements.get('railgun-slew-status').textContent).toBe('SLEWING');
    expect(elements.get('railgun-row-name').textContent).toBe('HEAVY HYPERION RAILGUN');
  });
});

describe('REQUEST BOW ALIGN command', () => {
  const origDoc = globalThis.document;
  const origWindow = globalThis.window;
  afterEach(() => {
    globalThis.document = origDoc;
    globalThis.window = origWindow;
  });

  it('emits weapons_input requestBowAlign for a dreadnought in play', () => {
    const send = vi.fn();
    const weapons = new WeaponsController({ send, myTeam: 'alpha' });
    weapons._lastShip = dreadShip();
    weapons.latestSnapshot = { state: 'playing' };
    weapons.aimAngle = 0.3;
    weapons.aimPitch = 0.1;
    weapons.requestBowAlign();
    expect(send).toHaveBeenCalledWith({ type: 'weapons_input', requestBowAlign: true, aimAngle: 0.3, aimPitch: 0.1 });
  });

  it('emits weapons_input requestBowAlign for dreadnought and Nebulon-B frigate, but not for non-fixed hulls, destroyed ships, inactive controllers, or after battle end', () => {
    const send = vi.fn();
    const weapons = new WeaponsController({ send, myTeam: 'alpha' });
    weapons.latestSnapshot = { state: 'playing' };

    weapons._lastShip = frigateShip();
    weapons.requestBowAlign();
    expect(send).toHaveBeenCalledTimes(1);
    send.mockClear();

    weapons._lastShip = genericShip();
    weapons.requestBowAlign();
    weapons._lastShip = dreadShip({ destroyed: true });
    weapons.requestBowAlign();
    weapons._lastShip = dreadShip();
    weapons.latestSnapshot = { state: 'gameover' };
    weapons.requestBowAlign();
    weapons.latestSnapshot = { state: 'playing' };
    weapons.setActive(false);
    weapons.requestBowAlign();
    expect(send).not.toHaveBeenCalled();
  });

  it('the button click sends the request once and blurs the button', () => {
    const { doc, elements } = makeDom();
    globalThis.document = doc;
    globalThis.window = { addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const send = vi.fn();
    const weapons = new WeaponsController({ send, myTeam: 'alpha' });
    weapons._lastShip = dreadShip();
    weapons.latestSnapshot = { state: 'playing' };
    weapons.bind();

    const btn = elements.get('btn-request-bow-align');
    const clickHandler = btn.addEventListener.mock.calls.find(([ev]) => ev === 'click')?.[1];
    expect(typeof clickHandler).toBe('function');
    const event = { preventDefault: vi.fn() };
    clickHandler(event);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'weapons_input', requestBowAlign: true }));
    expect(btn.blur).toHaveBeenCalled();
    weapons.destroy();
  });

  it('the button is disabled while the ship is not a dreadnought in play', () => {
    const { doc, elements } = makeDom();
    globalThis.document = doc;
    const weapons = new WeaponsController({ myTeam: 'alpha' });
    weapons.updateHUD(dreadShip({ destroyed: true }));
    expect(elements.get('btn-request-bow-align').disabled).toBe(true);
  });
});

describe('Enemy diagram for a dreadnought enemy', () => {
  it('labels the laser and railgun rows LASER TURRETS and MAIN GUN', () => {
    const enemy = {
      hullClass: 'dreadnought',
      hullHp: 2000,
      maxHullHp: 2400,
      weapons: { laserHealth: 0, railgunHealth: 100, railgunJammed: true },
      powerMap: { weapons_laser: 1, weapons_railgun: 1 },
    };
    const report = buildEnemyDamageReport(enemy, { targetAvailable: true });
    const byLabel = Object.fromEntries(report.systems.map((s) => [s.label, s]));
    expect(byLabel['LASER TURRETS']).toMatchObject({ status: 'offline', text: 'OFFLINE' });
    expect(byLabel['MAIN GUN']).toMatchObject({ status: 'offline', text: 'JAMMED' });
    expect(byLabel['PULSE LASERS']).toBeUndefined();
    expect(byLabel['RAILGUN']).toBeUndefined();
  });

  it('keeps PULSE LASERS and RAILGUN for a frigate enemy', () => {
    const enemy = { hullClass: 'frigate', hullHp: 500, maxHullHp: 1000, weapons: { laserHealth: 0 } };
    const report = buildEnemyDamageReport(enemy, { targetAvailable: true });
    const labels = report.systems.map((s) => s.label);
    expect(labels).toContain('PULSE LASERS');
    expect(labels).not.toContain('LASER TURRETS');
    expect(labels).not.toContain('MAIN GUN');
  });

  it('draws a long, narrow hull for a dreadnought (about 140 x 20 at scale 1) and a Nebulon-B hammerhead silhouette for a frigate', () => {
    const report = buildEnemyDamageReport({ hullHp: 1200, maxHullHp: 1200, hullClass: 'dreadnought' }, { targetAvailable: true });
    const extents = (hullClass) => {
      const pts = [];
      const ctx = {
        clearRect: vi.fn(), beginPath: vi.fn(), closePath: vi.fn(), ellipse: vi.fn(), fill: vi.fn(),
        stroke: vi.fn(), fillRect: vi.fn(), strokeText: vi.fn(), fillText: vi.fn(),
        moveTo: vi.fn((x, y) => pts.push([x, y])),
        lineTo: vi.fn((x, y) => pts.push([x, y])),
      };
      drawEnemyDiagram(ctx, 240, 190, report, { hullClass, hullHp: 1200, maxHullHp: 1200 });
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    };
    const dread = extents('dreadnought');
    expect(dread.h).toBeCloseTo(140, 0);
    expect(dread.w).toBeCloseTo(20, 0);
    const frig = extents('frigate');
    expect(frig.h).toBeLessThan(100);
    expect(frig.h).toBeGreaterThan(70);
    expect(frig.w).toBeGreaterThan(20);
    expect(frig.w).toBeLessThan(30);
  });
});

describe('HelmController main-gun alignment banner', () => {
  const origDoc = globalThis.document;
  afterEach(() => { globalThis.document = origDoc; });

  function setupHelm() {
    const { doc, elements } = makeDom();
    globalThis.document = doc;
    const helm = new HelmController({ send: () => {} });
    helm.latestSnapshot = { state: 'playing' };
    const helmShip = (overrides = {}) => ({
      vel: { x: 0, y: 0, z: 0 }, pos: { x: 0, y: 0, z: 0 }, angle: 0, omega: 0, pitch: 0,
      rollAngle: 0, rollOmega: 0, mainDrive: { throttle: 0, health: 100, powered: true },
      ...dreadShip(overrides),
    });
    const banner = () => elements.get('main-gun-align-banner');
    const text = () => elements.get('main-gun-align-text').textContent;
    return { helm, helmShip, banner, text, elements };
  }

  it('shows the ERR readout while a bow-align request is active', () => {
    const { helm, helmShip, banner, text } = setupHelm();
    helm.updateHUD(helmShip({ mainGunAlignRequest: 5.0 }));
    expect(banner().classList.contains('hidden')).toBe(false);
    expect(text()).toBe('GUNNERY: ALIGN BOW FOR MAIN GUN — ERR 3.2°');
  });

  it('is hidden with no request and the main gun not charged', () => {
    const { helm, helmShip, banner } = setupHelm();
    helm.updateHUD(helmShip({ mainGunAlignRequest: 0 }));
    expect(banner().classList.contains('hidden')).toBe(true);
  });

  it('shows when the main gun is fully charged and off the bow cone', () => {
    const { helm, helmShip, banner, text } = setupHelm();
    helm.updateHUD(helmShip({ weapons: { chargeProgress: 1.0, mainGun: { fixed: true, coneRad: 0.0349, alignErr: 0.0558, inCone: false } } }));
    expect(banner().classList.contains('hidden')).toBe(false);
    expect(text()).toContain('ALIGN BOW FOR MAIN GUN');
  });

  it('shows MAIN GUN ON BORESIGHT during a request once aligned, and hides when no request is active', () => {
    const { helm, helmShip, banner, text } = setupHelm();
    const aligned = { fixed: true, coneRad: 0.0349, alignErr: 0.01, inCone: true };
    helm.updateHUD(helmShip({ mainGunAlignRequest: 3.0, weapons: { chargeProgress: 1.0, mainGun: aligned } }));
    expect(banner().classList.contains('hidden')).toBe(false);
    expect(banner().classList.contains('on-boresight')).toBe(true);
    expect(text()).toBe('MAIN GUN ON BORESIGHT');

    helm.updateHUD(helmShip({ mainGunAlignRequest: 0, weapons: { chargeProgress: 1.0, mainGun: aligned } }));
    expect(banner().classList.contains('hidden')).toBe(true);
  });

  it('shows ALIGN BOW FOR RAILGUN for Nebulon-B frigate, and never shows for a non-fixed-bow hull, destroyed ship, or after battle end', () => {
    const { helm, helmShip, banner, text } = setupHelm();
    helm.updateHUD({ ...helmShip({ mainGunAlignRequest: 5.0 }), hullClass: 'frigate' });
    expect(banner().classList.contains('hidden')).toBe(false);
    expect(text()).toBe('GUNNERY: ALIGN BOW FOR RAILGUN — ERR 3.2°');

    helm.updateHUD({ ...helmShip({ mainGunAlignRequest: 5.0, weapons: { chargeProgress: 0, mainGun: null } }), hullClass: 'custom' });
    expect(banner().classList.contains('hidden')).toBe(true);

    helm.updateHUD(helmShip({ mainGunAlignRequest: 5.0, destroyed: true }));
    expect(banner().classList.contains('hidden')).toBe(true);

    helm.latestSnapshot = { state: 'gameover' };
    helm.updateHUD(helmShip({ mainGunAlignRequest: 5.0 }));
    expect(banner().classList.contains('hidden')).toBe(true);
  });

  it('is allowed in the lobby for a dreadnought', () => {
    const { helm, helmShip, banner } = setupHelm();
    helm.latestSnapshot = { state: 'lobby' };
    helm.updateHUD(helmShip({ mainGunAlignRequest: 5.0 }));
    expect(banner().classList.contains('hidden')).toBe(false);
  });
});

describe('index.html markup for the dreadnought cues', () => {
  it('contains the turret strip, bow-align button and Helm banner with zero emojis', () => {
    expect(html).toContain('id="weapons-turret-pips"');
    expect(html).toContain('id="turret-bearing-count"');
    for (const id of PIP_IDS) expect(html).toContain(`data-turret-id="${id}"`);
    expect(html).toContain('id="btn-request-bow-align"');
    expect(html).toContain('REQUEST BOW ALIGN');
    expect(html).toContain('id="main-gun-align-banner"');
    expect(html).toContain('id="main-gun-align-text"');
    expect(EMOJI_PATTERN.test(html)).toBe(false);
  });
});
