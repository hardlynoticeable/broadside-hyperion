/**
 * BROADSIDE HYPERION — Panel-less Gunnery Fire Control HUD, Prominent Railgun Status,
 * and Helm-Style Enemy Ship Diagram (with Enemy Weapon Lights) tests.
 *
 * Sample data is synthetic and headless.
 */

import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import {
  WeaponsController,
  ENEMY_SYSTEM_HEALTHY_THRESHOLD,
  ENEMY_RCS_NOZZLE_KEYS,
  ENEMY_WEAPON_KEYS,
  getEnemyShieldLineColor,
  getEnemyRcsJetStatus,
  getEnemyWeaponStatus,
  isEnemyWeaponActive,
  getEnemyMainDriveStatus,
  getEnemySignalLabel,
} from '../../public/js/controls-weapons.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, '../../public');
const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(publicDir, 'css/style.css'), 'utf8');
const weaponsJs = fs.readFileSync(path.join(publicDir, 'js/controls-weapons.js'), 'utf8');

const EMOJI_PATTERN = /\p{Extended_Pictographic}/u;

const ENEMY_RCS_LIGHT_IDS = {
  bowPort: 'enemy-rcs-bowPort',
  bowStarboard: 'enemy-rcs-bowStarboard',
  sternPort: 'enemy-rcs-sternPort',
  sternStarboard: 'enemy-rcs-sternStarboard',
  dorsalRoll: 'enemy-rcs-dorsalRoll',
  ventralRoll: 'enemy-rcs-ventralRoll',
  bowDorsal: 'enemy-rcs-bow-dorsal',
  bowVentral: 'enemy-rcs-bow-ventral',
  sternDorsal: 'enemy-rcs-stern-dorsal',
  sternVentral: 'enemy-rcs-stern-ventral',
};

function makeClassList() {
  const set = new Set();
  return {
    _c: set,
    add(...cs) { cs.forEach((c) => set.add(c)); },
    remove(...cs) { cs.forEach((c) => set.delete(c)); },
    contains(c) { return set.has(c); },
  };
}

function makeEl(id) {
  const attrs = {};
  const children = [];
  let _innerHTML = '';
  return {
    id,
    textContent: '',
    className: '',
    disabled: false,
    dataset: {},
    style: {},
    children,
    get childElementCount() { return children.length; },
    get innerHTML() { return _innerHTML; },
    set innerHTML(val) {
      _innerHTML = String(val);
      if (val === '') children.length = 0;
    },
    classList: makeClassList(),
    appendChild(child) {
      children.push(child);
      return child;
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return attrs[k]; },
    querySelector: () => null,
  };
}

function createDom(extraIds = []) {
  const elements = new Map();
  const ids = [
    'laser-heat-bar', 'laser-heat-fill', 'laser-heat-text', 'weapon-row-laser',
    'railgun-charge-bar', 'railgun-charge-fill', 'weapon-row-railgun',
    'railgun-row-name', 'railgun-row-status', 'railgun-slew-status', 'railgun-charge-text',
    'railgun-barrel-reticle', 'railgun-reticle-status',
    'stabilizer-status', 'weapons-look-panel',
    'weapon-row-torpedo', 'torpedo-count', 'torpedo-count-text', 'torpedo-rack-display',
    'weapon-row-flak', 'flak-cooldown',
    'weapons-turret-pips', 'turret-bearing-count', 'btn-request-bow-align',
    'enemy-ship-diagram', 'enemy-diagram-signal-msg', 'enemy-hull-pct', 'enemy-hull-outline',
    'enemy-main-drive', 'enemy-wpn-railgun-label',
    'enemy-shield-fore', 'enemy-shield-starboard', 'enemy-shield-aft', 'enemy-shield-port',
    ...Object.values(ENEMY_RCS_LIGHT_IDS),
    ...ENEMY_WEAPON_KEYS.map((k) => `enemy-wpn-${k}`),
    ...extraIds,
  ];
  ids.forEach((id) => elements.set(id, makeEl(id)));
  const doc = {
    getElementById: (id) => elements.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => makeEl(tag),
  };
  return { elements, doc };
}

function healthyThrusters(overrides = {}) {
  const t = {};
  for (const k of ENEMY_RCS_NOZZLE_KEYS) {
    t[k] = { health: 100, powered: true, throttle: 0, isFiring: false };
  }
  return { ...t, ...overrides };
}

function makeHealthyEnemy(overrides = {}) {
  return {
    id: 'omega',
    team: 'omega',
    hullClass: 'frigate',
    hullHp: 900,
    maxHullHp: 1000,
    destroyed: false,
    weaponsOnline: true,
    reactorOnline: true,
    mainDrive: { health: 100, powered: true, throttle: 0, isFiring: false, overheated: false },
    thrusters: healthyThrusters(),
    shields: {
      hp: { fore: 100, aft: 100, port: 100, starboard: 100 },
      maxHp: { fore: 100, aft: 100, port: 100, starboard: 100 },
      online: { fore: true, aft: true, port: true, starboard: true },
    },
    weapons: {
      laserHealth: 100,
      railgunHealth: 100,
      torpedoHealth: 100,
      flakHealth: 100,
      railgunJammed: false,
      overheated: false,
      railgunOverheated: false,
      torpedoOverheated: false,
      chargeProgress: 0,
      charging: false,
      cooldown: 0,
      magazine: 8,
    },
    powerMap: {
      reactorOnline: true,
      main_drive: 1,
      rcs_thrusters: 1,
      weapons_laser: 1,
      weapons_railgun: 1,
      weapons_torpedo: 1,
      weapons_flak: 1,
      coolantMap: { weapons_flak: 1 },
    },
    ...overrides,
  };
}

describe('1. Panel-less Gunnery Fire Control HUD Markup & CSS', () => {
  const block = (startMarker, endMarker) => {
    const a = html.indexOf(startMarker);
    expect(a).toBeGreaterThan(-1);
    const b = html.indexOf(endMarker, a);
    expect(b).toBeGreaterThan(a);
    return html.slice(a, b);
  };

  it('removes panel chrome from .weapons-deck while keeping #weapons-enemy-vector as a glass-card', () => {
    const deck = block('<div class="weapons-deck"', '<!-- 3. ENGINEERING CONSOLE -->');
    expect(html).not.toContain('ORD-01');
    expect(html).not.toContain('FIRE CONTROL STATUS');
    expect(html).not.toMatch(/class="[^"]*weapons-deck[^"]*glass-card/);
    expect(html).not.toMatch(/class="[^"]*glass-card[^"]*weapons-deck/);
    expect(deck).not.toContain('card-header');
    expect(deck).not.toContain('enemy-diagram-canvas');
    expect(deck).not.toContain('enemy-damage-list');
    expect(html).toMatch(/id="weapons-enemy-vector" class="[^"]*glass-card/);

    expect(css).toMatch(/\.weapons-deck\s*\{[^}]*background:\s*none/);
    expect(css).toMatch(/\.weapons-deck\s*\{[^}]*border:\s*none/);
    expect(css).toMatch(/\.weapons-deck\s*\{[^}]*backdrop-filter:\s*none/);
    expect(css).toMatch(/\.weapons-deck\s*\{[^}]*pointer-events:\s*none/);
    expect(css).toMatch(/\.weapons-deck \.weapons-active-orders,\s*\.weapons-deck button\s*\{[^}]*pointer-events:\s*auto/);
  });

  it('promotes #railgun-slew-status inside #weapon-row-railgun.railgun-status-hud', () => {
    const rgRow = block('<div id="weapon-row-railgun"', '<!-- Stabilizer Status Badge -->');
    expect(rgRow).toContain('class="weapon-row railgun-status-hud"');
    expect(rgRow).toContain('id="railgun-slew-status"');
    expect(rgRow).toContain('id="railgun-charge-text"');
    expect(rgRow).toContain('id="railgun-charge-bar"');
    expect(rgRow).toContain('id="btn-request-bow-align"');

    // Only one occurrence of railgun-slew-status (no duplicate in hardware-status-row)
    expect(html.match(/id="railgun-slew-status"/g)).toHaveLength(1);
    expect(css).toContain('.railgun-status-hud');
    expect(css).toContain('@keyframes railgunOfflineFlash');
    expect(css).toContain('.railgun-status-pill.alert-flash-red');
  });

  it('includes the Helm-style Enemy Ship SVG diagram with 4 shields, 10 RCS jets, 4 weapon lights, main drive & legend', () => {
    const enemyBlock = block('<div class="enemy-diagram-block"', '<!-- 3. ENGINEERING CONSOLE -->');
    expect(enemyBlock).toContain('id="enemy-ship-diagram"');
    expect(enemyBlock).toContain('id="enemy-hull-pct"');
    expect(enemyBlock).toContain('id="enemy-diagram-signal-msg"');
    expect(enemyBlock).toContain('id="enemy-main-drive"');
    expect(enemyBlock).toContain('class="rcs-legend"');
    for (const q of ['fore', 'starboard', 'aft', 'port']) {
      expect(enemyBlock).toMatch(new RegExp(`id="enemy-shield-${q}"[^>]*class="helm-shield-arc enemy-shield-arc"`));
    }
    for (const id of Object.values(ENEMY_RCS_LIGHT_IDS)) {
      expect(enemyBlock).toMatch(new RegExp(`<circle id="${id}" class="rcs-light nominal"`));
    }
    for (const w of ENEMY_WEAPON_KEYS) {
      expect(enemyBlock).toMatch(new RegExp(`<rect id="enemy-wpn-${w}" class="rcs-light enemy-weapon-light nominal"`));
    }
  });

  it('contains zero emojis in public/index.html, public/css/style.css, public/js/controls-weapons.js, and this test', () => {
    const thisTest = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
    expect(EMOJI_PATTERN.test(html)).toBe(false);
    expect(EMOJI_PATTERN.test(css)).toBe(false);
    expect(EMOJI_PATTERN.test(weaponsJs)).toBe(false);
    expect(EMOJI_PATTERN.test(thisTest)).toBe(false);
  });
});

describe('2. Prominent Railgun Status & Red-Flashing Offline Alerts', () => {
  const origDoc = globalThis.document;
  afterEach(() => { globalThis.document = origDoc; });

  function frigateBase(overrides = {}) {
    const { weapons: wOver, powerMap: pOver, ...rest } = overrides;
    return {
      hullClass: 'frigate',
      team: 'alpha',
      hullHp: 1000,
      angle: 0,
      pos: { x: 0, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      weaponsOnline: true,
      powerMap: { weapons_railgun: 1, weapons_laser: 1, weapons_torpedo: 1, ...(pOver || {}) },
      weapons: {
        chargeProgress: 0,
        charging: false,
        railgunCooldown: 0,
        railgunHealth: 100,
        railgunHardware: { health: 100 },
        railgunJammed: false,
        railgunAngle: 0,
        laserHealth: 100,
        heat: 0,
        maxHeat: 100,
        ...(wOver || {}),
      },
      ...rest,
    };
  }

  function expectRedFlashing(elements, expectedBadge, expectedReticle, expectedCharge) {
    const row = elements.get('weapon-row-railgun');
    const pill = elements.get('railgun-slew-status');
    const reticle = elements.get('railgun-reticle-status');
    const bar = elements.get('railgun-charge-bar');
    const chargeText = elements.get('railgun-charge-text');

    expect(row.classList.contains('alert-flash-red')).toBe(true);
    expect(row.classList.contains('railgun-offline')).toBe(true);
    expect(row.classList.contains('alert-flash-yellow')).toBe(false);
    expect(pill.classList.contains('alert-flash-red')).toBe(true);
    expect(pill.classList.contains('alert')).toBe(true);
    expect(pill.textContent).toBe(expectedBadge);
    expect(reticle.classList.contains('alert-flash-red')).toBe(true);
    expect(reticle.textContent).toBe(expectedReticle);
    expect(bar.classList.contains('offline')).toBe(true);
    expect(chargeText.textContent).toBe(expectedCharge);
  }

  it('flashes red across railgun HUD row, status pill, charge bar, and reticle for all offline reasons', () => {
    const { elements, doc } = createDom();
    globalThis.document = doc;
    const wc = new WeaponsController({ myTeam: 'alpha' });

    // 1. Unpowered & uncharged
    wc.updateHUD(frigateBase({ powerMap: { weapons_railgun: 0 }, weapons: { chargeProgress: 0 } }));
    expectRedFlashing(elements, 'NO POWER', 'NO POWER', 'NO POWER');

    // 2. Railgun health 0
    wc.updateHUD(frigateBase({ weapons: { railgunHealth: 0, railgunHardware: { health: 0 } } }));
    expectRedFlashing(elements, 'OFFLINE', 'DAMAGED', 'OFFLINE');

    // 3. Hardware health 0 alone
    wc.updateHUD(frigateBase({ weapons: { railgunHealth: 100, railgunHardware: { health: 0 } } }));
    expectRedFlashing(elements, 'OFFLINE', 'DAMAGED', 'OFFLINE');

    // 4. Mechanical jam
    wc.updateHUD(frigateBase({ weapons: { railgunJammed: true } }));
    expectRedFlashing(elements, 'JAMMED', 'JAMMED', 'JAMMED');

    // 5. Ship weaponsOnline === false (even if powered/intact)
    wc.updateHUD(frigateBase({ weaponsOnline: false }));
    expectRedFlashing(elements, 'OFFLINE', 'OFFLINE', 'OFFLINE');

    wc.destroy();
  });

  it('preserves yellow Capacitor Charged Bypass when unpowered at 100% charge', () => {
    const { elements, doc } = createDom();
    globalThis.document = doc;
    const wc = new WeaponsController({ myTeam: 'alpha' });

    wc.updateHUD(frigateBase({
      powerMap: { weapons_railgun: 0 },
      weapons: { chargeProgress: 1.0, railgunHealth: 100, railgunJammed: false },
    }));

    expect(elements.get('weapon-row-railgun').classList.contains('alert-flash-yellow')).toBe(true);
    expect(elements.get('weapon-row-railgun').classList.contains('alert-flash-red')).toBe(false);
    expect(elements.get('weapon-row-railgun').classList.contains('railgun-charged')).toBe(true);
    expect(elements.get('railgun-slew-status').classList.contains('alert-flash-yellow')).toBe(true);
    expect(elements.get('railgun-slew-status').classList.contains('alert-flash-red')).toBe(false);
    expect(elements.get('railgun-slew-status').textContent).toBe('CHARGED (NO PWR)');
    expect(elements.get('railgun-charge-text').textContent).toBe('100% CHARGED');
    expect(elements.get('railgun-reticle-status').textContent).toBe('CHARGED (NO PWR)');
    expect(elements.get('railgun-charge-bar').classList.contains('offline')).toBe(false);

    wc.destroy();
  });

  it('displays crisp online charging, ready, cooldown, slewing (generic hull), Nebulon-B FIXED chin railgun, and Dreadnought MAIN GUN states without red flash', () => {
    const { elements, doc } = createDom();
    globalThis.document = doc;
    const wc = new WeaponsController({ myTeam: 'alpha' });

    // Non-fixed-bow generic hull: Charging
    wc.updateHUD(frigateBase({ hullClass: 'custom', weapons: { charging: true, chargeProgress: 0.6 } }));
    expect(elements.get('weapon-row-railgun').classList.contains('alert-flash-red')).toBe(false);
    expect(elements.get('railgun-slew-status').textContent).toBe('ALIGNED');
    expect(elements.get('railgun-slew-status').classList.contains('nominal')).toBe(true);
    expect(elements.get('railgun-charge-text').textContent).toBe('CHARGING 60%');

    // Fully charged & ready
    wc.updateHUD(frigateBase({ hullClass: 'custom', weapons: { chargeProgress: 1.0 } }));
    expect(elements.get('weapon-row-railgun').classList.contains('railgun-charged')).toBe(true);
    expect(elements.get('railgun-charge-text').textContent).toBe('100% READY');

    // Cooldown
    wc.updateHUD(frigateBase({ hullClass: 'custom', weapons: { chargeProgress: 0, railgunCooldown: 2.5 } }));
    expect(elements.get('railgun-charge-text').textContent).toBe('COOL 2.5s');

    // Slewing
    wc.updateHUD(frigateBase({ hullClass: 'custom', weapons: { railgunAngle: 1.0 } }));
    expect(elements.get('railgun-slew-status').textContent).toBe('SLEWING');
    expect(elements.get('railgun-slew-status').classList.contains('warning')).toBe(true);

    // Nebulon-B Frigate SPINAL CHIN RAILGUN
    wc.updateHUD(frigateBase({
      hullClass: 'frigate',
      hullHp: 1200,
      weapons: {
        mainGun: { fixed: true, coneRad: (9 * Math.PI) / 180, alignErr: 0.01, inCone: true, waveMotion: false },
        chargeProgress: 0.5,
        charging: true,
      },
    }));
    expect(elements.get('railgun-row-name').textContent).toBe('SPINAL CHIN RAILGUN');
    expect(elements.get('railgun-row-status').textContent).toBe('900 m/s · FIXED BOW ±9° · 360 DMG');
    expect(elements.get('railgun-slew-status').textContent).toBe('FIXED');
    expect(elements.get('railgun-reticle-status').textContent).toBe('ON BORESIGHT | ERR 0.6°');
    expect(elements.get('weapon-row-railgun').classList.contains('alert-flash-red')).toBe(false);

    // Dreadnought MAIN GUN
    wc.updateHUD(frigateBase({
      hullClass: 'dreadnought',
      weapons: {
        mainGun: { fixed: true, coneRad: 0.0349, alignErr: 0.01, inCone: true },
        chargeProgress: 0.5,
        charging: true,
      },
    }));
    expect(elements.get('railgun-row-name').textContent).toBe('MAIN GUN');
    expect(elements.get('railgun-row-status').textContent).toBe('FIXED BOW MOUNT');
    expect(elements.get('railgun-slew-status').textContent).toBe('FIXED');
    expect(elements.get('railgun-reticle-status').textContent).toBe('ON BORESIGHT | ERR 0.6°');
    expect(elements.get('weapon-row-railgun').classList.contains('alert-flash-red')).toBe(false);

    wc.destroy();
  });
});

describe('3. Pure Enemy Ship Diagram Helpers', () => {
  it('getEnemyShieldLineColor matches Helm green -> yellow -> red -> unpowered -> unknown rules', () => {
    expect(getEnemyShieldLineColor(100, 100)).toBe('hsl(120, 85%, 55%)');
    expect(getEnemyShieldLineColor(50, 100)).toBe('hsl(60, 85%, 55%)');
    expect(getEnemyShieldLineColor(0, 100)).toBe('hsl(0, 85%, 55%)');
    expect(getEnemyShieldLineColor(80, 100, false)).toBe('#ef4444');
    expect(getEnemyShieldLineColor(undefined, 100)).toBe('#64748b');
    expect(getEnemyShieldLineColor(50, 0)).toBe('#64748b');
  });

  it('getEnemyRcsJetStatus classifies health, thruster power, and RCS system power', () => {
    expect(ENEMY_SYSTEM_HEALTHY_THRESHOLD).toBe(75);
    expect(getEnemyRcsJetStatus({ health: 100, powered: true }, 1)).toBe('nominal');
    expect(getEnemyRcsJetStatus({ health: 74, powered: true }, 1)).toBe('damaged');
    expect(getEnemyRcsJetStatus({ health: 0, powered: true }, 1)).toBe('offline');
    expect(getEnemyRcsJetStatus({ health: 100, powered: false }, 1)).toBe('offline');
    expect(getEnemyRcsJetStatus({ health: 100, powered: true }, 0)).toBe('offline');
    expect(getEnemyRcsJetStatus(undefined, 1)).toBe('offline');
  });

  it('getEnemyWeaponStatus classifies laser, railgun, torpedo, and flak accurately across fault conditions', () => {
    const ok = makeHealthyEnemy();
    for (const w of ENEMY_WEAPON_KEYS) {
      expect(getEnemyWeaponStatus(w, ok)).toBe('nominal');
    }

    // Damaged (< 75) & overheated
    expect(getEnemyWeaponStatus('laser', makeHealthyEnemy({ weapons: { laserHealth: 60 } }))).toBe('damaged');
    expect(getEnemyWeaponStatus('laser', makeHealthyEnemy({ weapons: { overheated: true } }))).toBe('damaged');
    expect(getEnemyWeaponStatus('railgun', makeHealthyEnemy({ weapons: { railgunOverheated: true } }))).toBe('damaged');
    expect(getEnemyWeaponStatus('torpedo', makeHealthyEnemy({ thermal: { torpedo: { overheated: true } } }))).toBe('damaged');
    expect(getEnemyWeaponStatus('flak', makeHealthyEnemy({ weapons: { flakHealth: 50 } }))).toBe('damaged');

    // Offline conditions
    expect(getEnemyWeaponStatus('laser', makeHealthyEnemy({ powerMap: { weapons_laser: 0 } }))).toBe('offline');
    expect(getEnemyWeaponStatus('railgun', makeHealthyEnemy({ weapons: { railgunJammed: true } }))).toBe('offline');
    expect(getEnemyWeaponStatus('railgun', makeHealthyEnemy({ powerMap: { weapons_railgun: 0 }, weapons: { chargeProgress: 0.4 } }))).toBe('offline');
    // Unpowered pre-charged railgun bypass -> damaged (amber warning), not offline
    expect(getEnemyWeaponStatus('railgun', makeHealthyEnemy({ powerMap: { weapons_railgun: 0 }, weapons: { chargeProgress: 1.0 } }))).toBe('damaged');
    // Empty torpedo magazine -> offline
    expect(getEnemyWeaponStatus('torpedo', makeHealthyEnemy({ weapons: { magazine: 0 } }))).toBe('offline');
    expect(getEnemyWeaponStatus('flak', makeHealthyEnemy({ weapons: { flakHealth: 0 } }))).toBe('offline');
    expect(getEnemyWeaponStatus('flak', makeHealthyEnemy({ powerMap: { weapons_flak: 0, coolantMap: { weapons_flak: 1 } } }))).toBe('offline');
    expect(getEnemyWeaponStatus('flak', makeHealthyEnemy({ powerMap: { weapons_flak: 1, coolantMap: { weapons_flak: 0 } } }))).toBe('offline');
    expect(getEnemyWeaponStatus('flak', makeHealthyEnemy({ weapons: { flakOnline: false } }))).toBe('offline');

    // Ship-wide weaponsOnline false or reactor offline
    expect(getEnemyWeaponStatus('flak', makeHealthyEnemy({ weaponsOnline: false }))).toBe('offline');
    expect(getEnemyWeaponStatus('flak', makeHealthyEnemy({ reactorOnline: false }))).toBe('offline');
    expect(getEnemyWeaponStatus('laser', makeHealthyEnemy({ reactorOnline: false }))).toBe('offline');
    expect(getEnemyWeaponStatus('railgun', makeHealthyEnemy({ powerMap: { reactorOnline: false } }))).toBe('offline');
  });

  it('isEnemyWeaponActive, getEnemyMainDriveStatus, and getEnemySignalLabel handle active, drive, and lost signals', () => {
    expect(isEnemyWeaponActive('laser', makeHealthyEnemy({ weapons: { cooldown: 0.15 } }))).toBe(true);
    expect(isEnemyWeaponActive('laser', makeHealthyEnemy({ weapons: { turrets: [{ id: 'laser_f1', firing: true }] } }))).toBe(true);
    expect(isEnemyWeaponActive('railgun', makeHealthyEnemy({ weapons: { charging: true, chargeProgress: 0.25 } }))).toBe(true);
    expect(isEnemyWeaponActive('torpedo', makeHealthyEnemy())).toBe(false);
    expect(isEnemyWeaponActive('flak', makeHealthyEnemy())).toBe(false);

    expect(getEnemyMainDriveStatus(makeHealthyEnemy())).toBe('nominal');
    expect(getEnemyMainDriveStatus(makeHealthyEnemy({ mainDrive: { health: 40, powered: true } }))).toBe('damaged');
    expect(getEnemyMainDriveStatus(makeHealthyEnemy({ powerMap: { main_drive: 0 } }))).toBe('offline');
    expect(getEnemyMainDriveStatus(makeHealthyEnemy({ hyperspace: { state: 'jumping' } }))).toBe('offline');

    expect(getEnemySignalLabel({ obscured: true }, makeHealthyEnemy(), { sensorsOnline: false })).toBe('SENSORS OFFLINE');
    expect(getEnemySignalLabel({ obscured: true }, makeHealthyEnemy({ hyperspace: { state: 'jumping' } }), {})).toBe('TARGET IN WARP');
    expect(getEnemySignalLabel({}, makeHealthyEnemy({ destroyed: true }), {})).toBe('TARGET DESTROYED');
    expect(getEnemySignalLabel({ obscured: true }, makeHealthyEnemy(), {})).toBe('SIGNAL OBSCURED');
    expect(getEnemySignalLabel({ obscured: false }, null, {})).toBe('NO SIGNAL');
  });
});

describe('4. Helm-Style Enemy Ship Diagram DOM Wiring', () => {
  const origDoc = globalThis.document;
  afterEach(() => { globalThis.document = origDoc; });

  it('updates shields, all 10 RCS jets, all 4 weapons (+ firing), main drive, hull %, and MG label', () => {
    const { elements, doc } = createDom();
    globalThis.document = doc;
    const wc = new WeaponsController({ myTeam: 'alpha' });

    const enemy = makeHealthyEnemy({
      hullClass: 'dreadnought',
      hullHp: 1200,
      maxHullHp: 2400,
      shields: {
        hp: { fore: 260, aft: 130, port: 0, starboard: 195 },
        maxHp: { fore: 260, aft: 260, port: 260, starboard: 260 },
        online: { fore: true, aft: true, port: false, starboard: true },
      },
      mainDrive: { health: 60, powered: true, isFiring: true, throttle: 0.8 },
      thrusters: healthyThrusters({
        bowPort: { health: 40, powered: true, isFiring: true },
        sternPort: { health: 0, powered: true },
        dorsalRoll: { health: 100, powered: true, isFiring: true },
      }),
      weapons: {
        laserHealth: 100,
        railgunHealth: 100,
        torpedoHealth: 50,
        flakHealth: 0,
        cooldown: 0.2,
        charging: true,
        chargeProgress: 0.5,
        magazine: 8,
      },
    });

    wc.updateEnemyDiagram(enemy, { sensorsOnline: true, targetAvailable: true });

    expect(elements.get('enemy-ship-diagram').classList.contains('signal-lost')).toBe(false);
    expect(elements.get('enemy-diagram-signal-msg').classList.contains('hidden')).toBe(true);
    expect(elements.get('enemy-hull-pct').textContent).toBe('HULL 50%');
    expect(elements.get('enemy-hull-pct').classList.contains('damaged')).toBe(true);

    // Shields
    expect(elements.get('enemy-shield-fore').style.stroke).toBe('hsl(120, 85%, 55%)');
    expect(elements.get('enemy-shield-aft').style.stroke).toBe('hsl(60, 85%, 55%)');
    expect(elements.get('enemy-shield-port').style.stroke).toBe('#ef4444');
    expect(elements.get('enemy-shield-port').classList.contains('offline')).toBe(true);
    expect(elements.get('enemy-shield-starboard').getAttribute('data-pct')).toBe('75');

    // RCS lights
    expect(elements.get('enemy-rcs-bowPort').classList.contains('damaged')).toBe(true);
    expect(elements.get('enemy-rcs-bowPort').classList.contains('firing')).toBe(true);
    expect(elements.get('enemy-rcs-sternPort').classList.contains('offline')).toBe(true);
    expect(elements.get('enemy-rcs-sternPort').classList.contains('firing')).toBe(false);
    expect(elements.get('enemy-rcs-dorsalRoll').classList.contains('nominal')).toBe(true);
    expect(elements.get('enemy-rcs-dorsalRoll').classList.contains('firing')).toBe(true);
    expect(elements.get('enemy-rcs-stern-ventral').classList.contains('nominal')).toBe(true);

    // Weapons
    expect(elements.get('enemy-wpn-laser').classList.contains('nominal')).toBe(true);
    expect(elements.get('enemy-wpn-laser').classList.contains('firing')).toBe(true);
    expect(elements.get('enemy-wpn-railgun').classList.contains('nominal')).toBe(true);
    expect(elements.get('enemy-wpn-railgun').classList.contains('firing')).toBe(true);
    expect(elements.get('enemy-wpn-torpedo').classList.contains('damaged')).toBe(true);
    expect(elements.get('enemy-wpn-flak').classList.contains('offline')).toBe(true);
    expect(elements.get('enemy-wpn-railgun-label').textContent).toBe('MG');

    // Stern main drive
    expect(elements.get('enemy-main-drive').classList.contains('damaged')).toBe(true);
    expect(elements.get('enemy-main-drive').classList.contains('firing')).toBe(true);

    // Switch back to frigate -> RG label restored
    wc.updateEnemyDiagram(makeHealthyEnemy({ hullClass: 'frigate' }), { sensorsOnline: true, targetAvailable: true });
    expect(elements.get('enemy-wpn-railgun-label').textContent).toBe('RG');

    wc.destroy();
  });

  it('dims SVG and sets unknown grey lights/arcs when obscured, in warp, destroyed, or missing', () => {
    const { elements, doc } = createDom();
    globalThis.document = doc;
    const wc = new WeaponsController({ myTeam: 'alpha' });

    // Nebula obscuration
    wc.updateEnemyDiagram(makeHealthyEnemy({ inNebula: true }), { sensorsOnline: true, targetAvailable: true });
    expect(elements.get('enemy-ship-diagram').classList.contains('signal-lost')).toBe(true);
    expect(elements.get('enemy-diagram-signal-msg').classList.contains('hidden')).toBe(false);
    expect(elements.get('enemy-diagram-signal-msg').textContent).toBe('SIGNAL OBSCURED');
    expect(elements.get('enemy-hull-pct').textContent).toBe('HULL --%');
    expect(elements.get('enemy-shield-fore').style.stroke).toBe('#64748b');
    expect(elements.get('enemy-rcs-bowPort').classList.contains('unknown')).toBe(true);
    expect(elements.get('enemy-wpn-railgun').classList.contains('unknown')).toBe(true);
    expect(elements.get('enemy-main-drive').classList.contains('unknown')).toBe(true);

    // Warp
    wc.updateEnemyDiagram(makeHealthyEnemy({ hyperspace: { state: 'jumping' } }), { sensorsOnline: true });
    expect(elements.get('enemy-diagram-signal-msg').textContent).toBe('TARGET IN WARP');

    // Destroyed
    wc.updateEnemyDiagram(makeHealthyEnemy({ destroyed: true }), { sensorsOnline: true });
    expect(elements.get('enemy-diagram-signal-msg').textContent).toBe('TARGET DESTROYED');
    expect(elements.get('enemy-diagram-signal-msg').classList.contains('destroyed')).toBe(true);

    // Missing enemy
    wc.updateEnemyDiagram(null, { sensorsOnline: true });
    expect(elements.get('enemy-diagram-signal-msg').textContent).toBe('NO SIGNAL');
    expect(elements.get('enemy-diagram-signal-msg').classList.contains('nosignal')).toBe(true);

    wc.destroy();
  });

  it('does not throw when SVG elements are missing in minimal headless mocks', () => {
    globalThis.document = {
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    const wc = new WeaponsController({ myTeam: 'alpha' });
    expect(() => wc.updateEnemyDiagram(makeHealthyEnemy(), { sensorsOnline: true })).not.toThrow();
    expect(() => wc.updateEnemyDiagram(null, null)).not.toThrow();
    wc.destroy();
  });
});
