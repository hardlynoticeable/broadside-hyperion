import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import * as THREE from 'three';

import {
  TARGET_ACQUIRE_TIME,
  FLAK_BURST_RADIUS,
  WEAPON_MAX_RANGES,
  DREADNOUGHT_RAILGUN_MAX_RANGE,
  makeTargetKey,
  getAllowedWeaponsForTarget,
  isWeaponAllowedForTarget,
  getWeaponMaxRange,
  getWeaponRangeState,
  getFlakRangeState,
  collectTargetCandidates,
  TARGET_OCCLUSION_LOSS_SEC,
  computeTargetLeadAim,
} from '../../public/js/gunnery-targeting.js';
import { DREADNOUGHT_MAIN_GUN } from '../../public/js/dreadnought-spec.js';
import { WMG_BEAM_MAX_LENGTH } from '../../public/js/wave-motion-fx.js';
import { WeaponSystem } from '../../src/combat/weapons.js';
import { RigidBody } from '../../src/physics/rigid-body.js';
import { GameRoom } from '../../src/server/game-room.js';
import { SpaceRenderer } from '../../public/js/renderer.js';
import {
  WeaponsController,
  drawTargetingOverlay,
  getPentagonVertices,
  getTriangleVertices,
  getTargetMarkerSides,
  getTargetMarkerVertices,
} from '../../public/js/controls-weapons.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');
const publicDir = path.join(rootDir, 'public');

const DT = 1 / 60;
const EMOJI_PATTERN = /\p{Extended_Pictographic}/u;

function createMockElement(tag = 'div', id = '') {
  const classes = new Set();
  const listeners = new Map();
  const styleProps = new Map();
  const children = [];
  let _innerHTML = '';
  const el = {
    tagName: tag.toUpperCase(),
    id,
    type: 'button',
    textContent: '',
    disabled: false,
    dataset: {},
    style: {
      setProperty(k, v) { styleProps.set(k, String(v)); },
      getPropertyValue(k) { return styleProps.get(k) || ''; },
    },
    offsetWidth: 236,
    offsetHeight: 220,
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
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    removeEventListener(ev, fn) {
      const arr = listeners.get(ev);
      if (arr) {
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      }
    },
    dispatch(ev, eventObj = {}) {
      const arr = listeners.get(ev) || [];
      const payload = { preventDefault: vi.fn(), stopPropagation: vi.fn(), ...eventObj };
      for (const fn of arr) fn(payload);
      return payload;
    },
    querySelector: () => null,
    blur: vi.fn(),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    get innerHTML() { return _innerHTML; },
    set innerHTML(val) {
      _innerHTML = String(val);
      if (val === '') children.length = 0;
    },
  };
  return el;
}

function createTargetBoxDomHarness() {
  const map = new Map();
  const ids = [
    'space-canvas', 'weapons-target-canvas', 'weapons-target-boxes',
    'weapons-active-orders', 'active-orders-list', 'btn-cease-fire',
    'laser-heat-bar', 'laser-heat-fill', 'laser-heat-text', 'weapon-row-laser',
    'railgun-charge-bar', 'railgun-charge-fill', 'weapon-row-railgun',
    'railgun-row-name', 'railgun-row-status', 'railgun-slew-status',
    'railgun-barrel-reticle', 'railgun-reticle-status', 'stabilizer-status',
    'weapons-turret-pips', 'turret-bearing-count', 'btn-request-bow-align',
    'weapon-row-torpedo', 'torpedo-count', 'torpedo-count-text', 'torpedo-rack-display',
    'weapon-row-flak', 'flak-cooldown', 'weapons-look-panel',
    'weapons-look-angle', 'btn-recenter-view', 'btn-face-enemy',
  ];
  for (const id of ids) map.set(id, createMockElement('div', id));

  const targetCanvasCtx = {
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
    fillRect: vi.fn(),
    strokeText: vi.fn(),
    fillText: vi.fn(),
    setLineDash: vi.fn(),
  };
  const targetCanvas = map.get('weapons-target-canvas');
  targetCanvas.width = 1280;
  targetCanvas.height = 720;
  targetCanvas.getContext = () => targetCanvasCtx;

  const doc = {
    activeElement: null,
    getElementById: (id) => map.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => createMockElement(tag),
  };
  return { map, doc, targetCanvasCtx };
}

function makeRoom(hullAlpha = 'frigate', hullOmega = 'frigate') {
  const room = new GameRoom({ id: 'gunnery_test', seed: 101, aiEnabled: false });
  room.configureDrydock('alpha', { hullClass: hullAlpha });
  room.configureDrydock('omega', { hullClass: hullOmega });
  room.startMatch(101);
  room.sector.gravityWells = [];
  room.sector.ionNebulae = [];
  room.addPlayer('gunner_a', 'GunnerA', { team: 'alpha', station: 'weapons' });
  room.addPlayer('gunner_o', 'GunnerO', { team: 'omega', station: 'weapons' });
  return room;
}

describe('1. Pure Gunnery Targeting & All-Weapons Range Rules', () => {
  it('enforces weapon-to-target compatibility across all 5 target types (torpedo = flak only)', () => {
    expect(getAllowedWeaponsForTarget('enemy')).toEqual(['laser', 'railgun', 'torpedo']);
    expect(getAllowedWeaponsForTarget('asteroid')).toEqual(['laser', 'railgun', 'torpedo']);
    expect(getAllowedWeaponsForTarget('fragment')).toEqual(['laser', 'railgun', 'torpedo']);
    expect(getAllowedWeaponsForTarget('derelict')).toEqual(['laser', 'railgun', 'torpedo', 'flak']);
    expect(getAllowedWeaponsForTarget('torpedo')).toEqual(['flak']);

    expect(isWeaponAllowedForTarget('flak', 'torpedo')).toBe(true);
    expect(isWeaponAllowedForTarget('laser', 'torpedo')).toBe(false);
    expect(isWeaponAllowedForTarget('railgun', 'torpedo')).toBe(false);
    expect(isWeaponAllowedForTarget('torpedo', 'torpedo')).toBe(false);
    expect(isWeaponAllowedForTarget('flak', 'enemy')).toBe(false);
    expect(isWeaponAllowedForTarget('flak', 'asteroid')).toBe(false);
    expect(isWeaponAllowedForTarget('flak', 'derelict')).toBe(true);
  });

  it('computes Red / Yellow / Green range states for ALL 4 weapons including +50% Dreadnought Main Gun range', () => {
    // 1. Flak (300m max, 225m green; derelict uses surface dist max(0, d - 125))
    expect(getFlakRangeState(301, 'torpedo')).toMatchObject({ state: 'red', inRange: false, maxRange: 300 });
    expect(getFlakRangeState(260, 'torpedo')).toMatchObject({ state: 'yellow', inRange: true, maxRange: 300 });
    expect(getFlakRangeState(225, 'torpedo')).toMatchObject({ state: 'green', inRange: true, maxRange: 300 });

    expect(getFlakRangeState(435, 'derelict')).toMatchObject({ state: 'red', inRange: false, effectiveDist: 310 });
    expect(getFlakRangeState(395, 'derelict')).toMatchObject({ state: 'yellow', inRange: true, effectiveDist: 270 });
    expect(getFlakRangeState(350, 'derelict')).toMatchObject({ state: 'green', inRange: true, effectiveDist: 225 });

    // 2. Pulse Lasers (1500m max, 1125m green)
    expect(getWeaponRangeState('laser', 1501, 'enemy')).toMatchObject({ state: 'red', inRange: false, maxRange: 1500 });
    expect(getWeaponRangeState('laser', 1300, 'enemy')).toMatchObject({ state: 'yellow', inRange: true, maxRange: 1500 });
    expect(getWeaponRangeState('laser', 1125, 'enemy')).toMatchObject({ state: 'green', inRange: true, maxRange: 1500 });

    // 3. Homing Torpedoes (2500m max, 1875m green)
    expect(getWeaponRangeState('torpedo', 2501, 'enemy')).toMatchObject({ state: 'red', inRange: false, maxRange: 2500 });
    expect(getWeaponRangeState('torpedo', 2100, 'enemy')).toMatchObject({ state: 'yellow', inRange: true, maxRange: 2500 });
    expect(getWeaponRangeState('torpedo', 1875, 'enemy')).toMatchObject({ state: 'green', inRange: true, maxRange: 2500 });

    // 4. Heavy Railgun (Frigate/Corvette: 4500m max, 3375m green) vs Dreadnought Main Gun (+50% = 6750m max, 5062.5m green)
    const frigate = { hullClass: 'frigate', weapons: {} };
    const dreadnought = { hullClass: 'dreadnought', weapons: { mainGun: { fixed: true } } };

    expect(getWeaponMaxRange('railgun', frigate)).toBe(WEAPON_MAX_RANGES.railgun);
    expect(getWeaponMaxRange('railgun', dreadnought)).toBe(DREADNOUGHT_RAILGUN_MAX_RANGE);
    expect(DREADNOUGHT_RAILGUN_MAX_RANGE).toBe(6750);

    // At 5500m: Frigate is RED, Dreadnought is YELLOW
    expect(getWeaponRangeState('railgun', 5500, 'enemy', frigate)).toMatchObject({ state: 'red', inRange: false, maxRange: 4500 });
    expect(getWeaponRangeState('railgun', 5500, 'enemy', dreadnought)).toMatchObject({ state: 'yellow', inRange: true, maxRange: 6750 });

    // At 4800m: Frigate is RED, Dreadnought is GREEN
    expect(getWeaponRangeState('railgun', 4800, 'enemy', frigate)).toMatchObject({ state: 'red', inRange: false });
    expect(getWeaponRangeState('railgun', 4800, 'enemy', dreadnought)).toMatchObject({ state: 'green', inRange: true });

    // At 6800m: Dreadnought is RED
    expect(getWeaponRangeState('railgun', 6800, 'enemy', dreadnought)).toMatchObject({ state: 'red', inRange: false });
  });

  it('collects all 5 target types, enforces sensor/nebula gating, and handles laser vs ballistic lead math', () => {
    const snap = {
      ships: {
        alpha: { id: 'alpha', hullClass: 'frigate', pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, sensorsOnline: true, targetAvailable: true },
        omega: { id: 'omega', name: 'KRS VANGUARD', hullClass: 'frigate', pos: { x: 900, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, hullHp: 1000, maxHullHp: 1000 },
      },
      projectiles: [
        { id: 't_enemy', type: 'torpedo', shooterId: 'omega', pos: { x: 150, y: 0, z: 0 }, vel: { x: -150, y: 0, z: 0 } },
        { id: 't_mine', type: 'torpedo', shooterId: 'alpha', pos: { x: 100, y: 0, z: 0 }, vel: { x: 150, y: 0, z: 0 } },
      ],
      sector: {
        ionNebulae: [{ id: 'neb1', pos: { x: 2000, y: 2000, z: 0 }, radius: 300 }],
        munitionsDerelict: { id: 'derelict_1', pos: { x: 0, y: 300, z: 0 }, hp: 300, maxHp: 300, destroyed: false },
        asteroids: [
          { id: 'ast_vis', pos: { x: 500, y: 200, z: 0 }, radius: 90, hp: 200, maxHp: 225, destroyed: false },
          { id: 'ast_neb', pos: { x: 2050, y: 2000, z: 0 }, radius: 80, hp: 200, maxHp: 200, destroyed: false },
        ],
        asteroidFragments: [
          { id: 'frag_1', pos: { x: 400, y: -100, z: 0 }, radius: 25, hp: 50, maxHp: 60, destroyed: false },
        ],
      },
    };

    const cands = collectTargetCandidates(snap, 'alpha');
    const keys = cands.map((c) => c.key);
    expect(keys).toContain('enemy:omega');
    expect(keys).toContain('torpedo:t_enemy');
    expect(keys).not.toContain('torpedo:t_mine');
    expect(keys).toContain('derelict:derelict_1');
    expect(keys).toContain('asteroid:ast_vis');
    expect(keys).not.toContain('asteroid:ast_neb');
    expect(keys).toContain('fragment:frag_1');

    // Sensors offline returns zero candidates
    snap.ships.alpha.sensorsOnline = false;
    expect(collectTargetCandidates(snap, 'alpha')).toEqual([]);

    // Non-inherited laser lead ignores shooter velocity, inherited railgun compensates for it
    const laserLead = computeTargetLeadAim({ x: 0, y: 0, z: 0 }, { x: 0, y: 200, z: 0 }, { x: 600, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 600, false);
    expect(laserLead.aimAngle).toBeCloseTo(0, 6);

    const railLead = computeTargetLeadAim({ x: 0, y: 0, z: 0 }, { x: 0, y: 200, z: 0 }, { x: 900, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 900, true);
    expect(railLead.aimAngle).toBeLessThan(-0.15);
  });

  it('keeps gunnery files and index.html completely emoji-free', () => {
    const gt = fs.readFileSync(path.join(publicDir, 'js/gunnery-targeting.js'), 'utf8');
    const cw = fs.readFileSync(path.join(publicDir, 'js/controls-weapons.js'), 'utf8');
    const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
    expect(EMOJI_PATTERN.test(gt)).toBe(false);
    expect(EMOJI_PATTERN.test(cw)).toBe(false);
    expect(EMOJI_PATTERN.test(html)).toBe(false);
  });
});

describe('2. Dreadnought Main Gun +50% Range Physics & Visual Beam Span', () => {
  it('increases Dreadnought Main Gun range by 50% (7.5s lifetime = 6750m) without altering frigate 4500m range', () => {
    expect(DREADNOUGHT_MAIN_GUN.rangeMultiplier).toBe(1.5);
    expect(DREADNOUGHT_MAIN_GUN.lifetime).toBe(7.5);
    expect(DREADNOUGHT_MAIN_GUN.maxRange).toBe(6750);
    expect(WMG_BEAM_MAX_LENGTH).toBe(3300);

    const dread = new WeaponSystem('dreadnought');
    const frig = new WeaponSystem('frigate');
    expect(dread.railgunLifetime).toBe(7.5);
    expect(dread.railgunMaxRange).toBe(6750);
    expect(frig.railgunLifetime).toBe(5.0);
    expect(frig.railgunMaxRange).toBe(4500);

    const body = new RigidBody('dreadnought');
    body.id = 'alpha';
    dread.chargeProgress = 1.0;
    const slug = dread.releaseRailgun(body, 0, 1.0, 0);
    expect(slug.lifetime).toBe(7.5);
    expect(slug.speed).toBe(900);
  });
});

describe('3. Authoritative GameRoom Target Orders, Non-Ship Torpedo Homing & Range Gating', () => {
  it('auto-tracks continuous laser fire at a moving enemy and cancels if enemy exceeds 1600m frigate laser range', () => {
    const room = makeRoom('frigate', 'frigate');
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    alpha.body.pos = { x: 0, y: 0, z: 0 };
    alpha.body.angle = 0;
    omega.body.pos = { x: 900, y: 0, z: 0 };
    omega.body.vel = { x: 0, y: 80, z: 0 };

    // Laser order outside 1600m frigate turret range is rejected
    omega.body.pos = { x: 1650, y: 0, z: 0 };
    room.handleClientMessage('gunner_a', {
      action: 'weapons_input',
      laserOrder: { targetType: 'enemy', targetId: 'omega' },
    });
    expect(alpha.weaponsInput.laserTarget).toBeNull();

    // Move within 1600m -> accepted and fires leading +Y
    omega.body.pos = { x: 900, y: 0, z: 0 };
    room.handleClientMessage('gunner_a', {
      action: 'weapons_input',
      laserOrder: { targetType: 'enemy', targetId: 'omega' },
    });
    expect(alpha.weaponsInput.laserTarget).toEqual({ type: 'enemy', id: 'omega' });
    expect(alpha.weaponsInput.firingLaser).toBe(true);
    expect(alpha.weaponsInput.aimAngle).toBeGreaterThan(0.05);

    for (let i = 0; i < 30; i++) room.step(DT);
    expect(room.projectiles.some((p) => p.type === 'laser' && p.shooterId === 'alpha')).toBe(true);

    // Move enemy outside 1600m -> auto-cancels laser order
    omega.body.pos = { x: 1650, y: 0, z: 0 };
    room.step(DT);
    expect(alpha.weaponsInput.laserTarget).toBeNull();
    expect(alpha.weaponsInput.firingLaser).toBe(false);
  });

  it('enforces Frigate fixed chin railgun bow alignment (+/-9 deg) and +50% Dreadnought railgun range (5500m)', () => {
    // 1. Frigate vs Dreadnought range difference at 5500m
    const room = makeRoom('dreadnought', 'frigate');
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    alpha.body.pos = { x: -2750, y: 0, z: 0 };
    alpha.body.angle = 0;
    omega.body.pos = { x: 2750, y: 0, z: 0 }; // 5500m separation

    // Frigate (omega) railgun order at 5500m (> 4500m) is REJECTED
    room.handleClientMessage('gunner_o', {
      action: 'weapons_input',
      railgunOrder: { targetType: 'enemy', targetId: 'alpha' },
    });
    expect(omega.weaponsInput.railgunOrderActive).toBe(false);

    // Dreadnought (alpha) railgun order at 5500m (<= 6750m) is ACCEPTED & charges
    room.handleClientMessage('gunner_a', {
      action: 'weapons_input',
      railgunOrder: { targetType: 'enemy', targetId: 'omega' },
    });
    expect(alpha.weaponsInput.railgunOrderActive).toBe(true);
    expect(alpha.weapons.charging).toBe(true);

    // Pre-charge to 1.0 while bow is aligned -> auto-fires Main Gun slug on next step
    alpha.weapons.chargeProgress = 1.0;
    room.step(DT);
    const slug = room.projectiles.find((p) => p.type === 'railgun' && p.shooterId === 'alpha');
    expect(slug).toBeDefined();
    expect(slug.mainGun).toBe(true);
    expect(slug.lifetime).toBeCloseTo(7.5 - DT, 6);
    expect(alpha.weaponsInput.railgunOrderActive).toBe(false);

    // 2. Frigate fixed bow railgun order on an asteroid within 4500m: holds fire off-bow, fires when within +/-9 deg
    const room2 = makeRoom('frigate', 'frigate');
    const a2 = room2.ships.alpha;
    a2.body.pos = { x: 0, y: 0, z: 0 };
    a2.body.angle = 0;
    room2.sector.asteroids = [
      { id: 'ast_target', pos: { x: 0, y: 600, z: 0 }, vel: { x: 0, y: 0, z: 0 }, radius: 80, hp: 300, maxHp: 300, destroyed: false },
    ];
    room2.handleClientMessage('gunner_a', {
      action: 'weapons_input',
      railgunOrder: { targetType: 'asteroid', targetId: 'ast_target' },
    });
    expect(a2.weaponsInput.railgunOrderActive).toBe(true);
    // Charge completes without firing while 90 deg off-bow (triggers mainGunAlignRequest)
    for (let i = 0; i < 180; i++) room2.step(DT);
    expect(a2.weapons.chargeProgress).toBe(1.0);
    expect(a2.mainGunAlignRequest).toBeGreaterThan(0);
    expect(room2.projectiles.some((p) => p.type === 'railgun' && p.shooterId === 'alpha')).toBe(false);

    // Turn bow within +/-9 deg cone (facing +Y at ast_target) -> auto-fires immediately
    a2.body.angle = Math.PI / 2;
    room2.step(DT);
    const frigSlug = room2.projectiles.find((p) => p.type === 'railgun' && p.shooterId === 'alpha');
    expect(frigSlug).toBeDefined();
    expect(frigSlug.mainGun).toBeUndefined();
    expect(a2.weaponsInput.railgunOrderActive).toBe(false);
  });

  it('rejects disallowed weapon-target combinations and out-of-range targeted Flak/Torpedoes; supports homing torpedoes on asteroids & depot', () => {
    const room = makeRoom('frigate', 'frigate');
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    alpha.body.pos = { x: 0, y: 0, z: 0 };
    omega.body.pos = { x: 2600, y: 0, z: 0 }; // > 2500m torpedo range

    // Targeted torpedo at > 2500m is rejected
    room.handleClientMessage('gunner_a', {
      action: 'weapons_input',
      launchTorpedo: true,
      targetType: 'enemy',
      targetId: 'omega',
    });
    expect(room.projectiles.length).toBe(0);

    // Enemy torpedo projectile at 330m -> laser/railgun/torpedo disallowed, flak disallowed (>300m)
    const enemyTorp = {
      id: 'torp_in_1',
      type: 'torpedo',
      shooterId: 'omega',
      pos: { x: 330, y: 0, z: 0 },
      vel: { x: -150, y: 0, z: 0 },
      radius: 8,
      lifetime: 10,
    };
    room.projectiles.push(enemyTorp);

    room.handleClientMessage('gunner_a', { action: 'weapons_input', laserOrder: { targetType: 'torpedo', targetId: 'torp_in_1' } });
    expect(alpha.weaponsInput.laserTarget).toBeNull();
    room.handleClientMessage('gunner_a', { action: 'weapons_input', railgunOrder: { targetType: 'torpedo', targetId: 'torp_in_1' } });
    expect(alpha.weaponsInput.railgunOrderActive).toBe(false);
    room.handleClientMessage('gunner_a', { action: 'weapons_input', launchTorpedo: true, targetType: 'torpedo', targetId: 'torp_in_1' });
    expect(alpha.weapons.magazine).toBe(8);

    alpha.powerMap.weapons_flak = 1.0;
    if (alpha.powerMap.coolantMap) alpha.powerMap.coolantMap.weapons_flak = 1.0;

    // Out-of-range (330m > 300m) flak on torpedo rejected
    room.handleClientMessage('gunner_a', { action: 'weapons_input', fireFlak: true, targetType: 'torpedo', targetId: 'torp_in_1' });
    expect(alpha.weapons.flakCooldown).toBe(0);
    expect(enemyTorp.destroyed).toBeFalsy();

    // Move torpedo to 260m (Yellow 225..300m, in range at 100% flak power) -> flak fires and destroys it
    alpha.powerMap.weapons_flak = 1.0;
    enemyTorp.pos.x = 260;
    room.handleClientMessage('gunner_a', { action: 'weapons_input', fireFlak: true, targetType: 'torpedo', targetId: 'torp_in_1' });
    expect(alpha.weapons.flakCooldown).toBeGreaterThan(0);
    expect(enemyTorp.destroyed).toBe(true);

    // Targeted torpedo on asteroid & weapons depot homes in 3D during updateProjectiles
    room.sector.asteroids = [
      { id: 'ast_homing', pos: { x: 0, y: 700, z: 120 }, vel: { x: 0, y: 0, z: 0 }, radius: 80, hp: 300, maxHp: 300, destroyed: false },
    ];
    room.sector.munitionsDerelict = {
      id: 'depot_1',
      pos: { x: -800, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      hp: 300,
      maxHp: 300,
      destroyed: false,
      progressByShip: {},
    };

    room.handleClientMessage('gunner_a', {
      action: 'weapons_input',
      launchTorpedo: true,
      targetType: 'asteroid',
      targetId: 'ast_homing',
    });
    const astTorp = room.projectiles.find((p) => p.type === 'torpedo' && p.targetType === 'asteroid' && p.targetId === 'ast_homing');
    expect(astTorp).toBeDefined();

    // Even if initially knocked slightly off course, homing turns it toward ast_homing;
    // then clear torpedo cooldown to immediately verify 3D homing against the derelict
    astTorp.vel = { x: 150, y: 0, z: 0 };
    for (let i = 0; i < 60; i++) room.step(DT);
    expect(astTorp.vel.y).toBeGreaterThan(20);
    alpha.weapons.torpedoCooldown = 0;

    // Off-bow (-X while facing +Y, 90 deg > 45 deg cone) is rejected by Frigate forward torpedo arc
    room.handleClientMessage('gunner_a', {
      action: 'weapons_input',
      launchTorpedo: true,
      targetType: 'derelict',
      targetId: 'depot_1',
    });
    expect(room.projectiles.some((p) => p.type === 'torpedo' && p.targetType === 'derelict' && p.targetId === 'depot_1')).toBe(false);

    // Align bow within +/-45 deg of depot_1 (-X) -> launch succeeds and homes in 3D
    alpha.body.angle = Math.PI;
    room.handleClientMessage('gunner_a', {
      action: 'weapons_input',
      launchTorpedo: true,
      targetType: 'derelict',
      targetId: 'depot_1',
    });
    const depotTorp = room.projectiles.find((p) => p.type === 'torpedo' && p.targetType === 'derelict' && p.targetId === 'depot_1');
    expect(depotTorp).toBeDefined();

    // Knock depotTorp off course -> homes in 3D back toward depot_1 at (-800, 0, 0)
    depotTorp.vel = { x: 0, y: 150, z: 0 };
    for (let i = 0; i < 40; i++) room.step(DT);
    expect(depotTorp.vel.x).toBeLessThan(-20);

    // Vacating station clears active laser & railgun orders
    omega.body.pos = { x: 900, y: 0, z: 0 };
    room.handleClientMessage('gunner_a', { action: 'weapons_input', laserOrder: { targetType: 'enemy', targetId: 'omega' } });
    expect(alpha.weaponsInput.laserTarget).not.toBeNull();
    room.removePlayer('gunner_a');
    expect(alpha.weaponsInput.laserTarget).toBeNull();
    expect(alpha.weaponsInput.firingLaser).toBe(false);
  });
});

describe('4. Client Pentagon Overlay, Linked Target Box, Range Colors & Touch/Drag Controls', () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;

  afterEach(() => {
    globalThis.document = origDoc;
    if (origWin === undefined) delete globalThis.window;
    else globalThis.window = origWin;
  });

  it('projects world targets via SpaceRenderer.projectWorldToScreen and draws spinning pentagons + connector line', () => {
    const renderer = new SpaceRenderer(null);
    renderer.width = 1280;
    renderer.height = 720;
    renderer.camera3d = new THREE.PerspectiveCamera(62, 1280 / 720, 2, 12000);
    renderer.camera3d.position.set(0, 0, 20);
    renderer.camera3d.up.set(0, 0, 1);
    renderer.camera3d.lookAt(new THREE.Vector3(1000, 0, 20));
    renderer.camera3d.updateMatrixWorld();

    const ahead = renderer.projectWorldToScreen({ x: 800, y: 0, z: 20 }, 40);
    expect(ahead.visible).toBe(true);
    expect(ahead.inFrustum).toBe(true);
    expect(ahead.screenX).toBeCloseTo(640, 0);
    expect(ahead.screenY).toBeCloseTo(360, 0);
    expect(ahead.screenRadius).toBeGreaterThan(20);

    const behind = renderer.projectWorldToScreen({ x: -500, y: 0, z: 20 }, 40);
    expect(behind.visible).toBe(false);
    expect(behind.inFrustum).toBe(false);

    // Pentagon vertices + drawTargetingOverlay
    const verts = getPentagonVertices(300, 200, 30, 0);
    expect(verts).toHaveLength(5);

    const calls = { moveTo: 0, lineTo: 0, strokeText: [], fillText: [] };
    const ctx = {
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      moveTo: vi.fn(() => { calls.moveTo++; }),
      lineTo: vi.fn(() => { calls.lineTo++; }),
      arc: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
      fillRect: vi.fn(),
      strokeText: vi.fn((t) => calls.strokeText.push(t)),
      fillText: vi.fn((t) => calls.fillText.push(t)),
      setLineDash: vi.fn(),
    };

    drawTargetingOverlay(ctx, 1280, 720, {
      targets: [
        { key: 'enemy:omega', type: 'enemy', id: 'omega', label: 'KRS VANGUARD', distance: 900, screenX: 640, screenY: 360, pentagonRadius: 34, acquireProgress: 0.5, acquired: false, spinAngle: 1.2 },
        { key: 'torpedo:t1', type: 'torpedo', id: 't1', label: 'HEAVY TORPEDO', distance: 120, screenX: 400, screenY: 300, pentagonRadius: 20, acquireProgress: 1.0, acquired: true, spinAngle: 0 },
      ],
      selectedKey: 'torpedo:t1',
      boxRect: { left: 460, top: 240, width: 236, height: 140 },
    });

    // At least 1 moveTo + 4 lineTo for each pentagon + connector line
    expect(calls.moveTo).toBeGreaterThanOrEqual(3);
    expect(calls.lineTo).toBeGreaterThanOrEqual(10);
    expect(calls.fillText).toContain('ACQ 50%');
    expect(calls.fillText).toContain('HEAVY TORPEDO 120m');
  });

  it('draws enemy torpedoes as triangles coloured by flak range (red / yellow / green), other targets as pentagons', () => {
    expect(getTriangleVertices(300, 200, 30, 0)).toHaveLength(3);
    expect(getTriangleVertices(300, 200, 30, 0)[0]).toEqual({ x: 300, y: 170 });
    expect(getTargetMarkerSides('torpedo')).toBe(3);
    expect(getTargetMarkerVertices('torpedo', 0, 0, 10)).toHaveLength(3);
    for (const type of ['enemy', 'asteroid', 'fragment', 'derelict']) {
      expect(getTargetMarkerSides(type)).toBe(5);
      expect(getTargetMarkerVertices(type, 0, 0, 10)).toHaveLength(5);
    }

    const drawMarker = (target) => {
      const paths = [];
      let current = null;
      const ctx = {
        strokeStyle: null,
        clearRect: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(() => { current = { lines: 0 }; }),
        closePath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(() => { if (current) current.lines++; }),
        arc: vi.fn(),
        stroke: vi.fn(function stroke() { if (current) paths.push({ lines: current.lines, color: this.strokeStyle }); current = null; }),
        fill: vi.fn(),
        fillRect: vi.fn(),
        strokeText: vi.fn(),
        fillText: vi.fn(),
        setLineDash: vi.fn(),
      };
      drawTargetingOverlay(ctx, 1280, 720, {
        targets: [{ screenX: 400, screenY: 300, pentagonRadius: 20, acquireProgress: 1, acquired: true, spinAngle: 0, ...target }],
        ship: { weapons: { flakBurstRadius: 200 } },
      });
      // First stroked path is the primary marker outline
      return paths[0];
    };

    const torp = { key: 'torpedo:t', type: 'torpedo', id: 't', label: 'HEAVY TORPEDO' };
    const green = drawMarker({ ...torp, distance: 120 });
    expect(green.lines).toBe(2); // triangle: moveTo + 2 lineTo + closePath
    expect(green.color).toBe('#22c55e');
    expect(drawMarker({ ...torp, distance: 180 }).color).toBe('#eab308');
    expect(drawMarker({ ...torp, distance: 260 }).color).toBe('#ef4444');

    const enemy = drawMarker({ key: 'enemy:omega', type: 'enemy', id: 'omega', label: 'KRS', distance: 900 });
    expect(enemy.lines).toBe(4); // pentagon
  });

  it('dynamically switches Red/Yellow/Green weapon button colors, preserves button DOM identity across ticks, and enforces range clicks', () => {
    const { map, doc } = createTargetBoxDomHarness();
    globalThis.document = doc;
    globalThis.window = {
      devicePixelRatio: 1,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };

    const sent = [];
    const mockRenderer = {
      width: 1280,
      height: 720,
      projectWorldToScreen: vi.fn((pos) => ({
        visible: true,
        inFrustum: true,
        screenX: 500 + (pos.y || 0) * 0.1,
        screenY: 360,
        screenRadius: 24,
        depth: Math.hypot(pos.x, pos.y, pos.z || 0),
      })),
    };

    const wc = new WeaponsController({
      send: (m) => sent.push(m),
      renderer: mockRenderer,
      myTeam: 'alpha',
    });

    const makeSnap = (torpDist, enemyDist, hullClass = 'frigate') => ({
      state: 'playing',
      replayActive: false,
      ships: {
        alpha: {
          id: 'alpha',
          team: 'alpha',
          hullClass,
          pos: { x: 0, y: 0, z: 0 },
          vel: { x: 0, y: 0, z: 0 },
          hullHp: hullClass === 'dreadnought' ? 2400 : 1000,
          sensorsOnline: true,
          targetAvailable: true,
          weaponsOnline: true,
          powerMap: { weapons_laser: 1, weapons_railgun: 1, weapons_torpedo: 1, weapons_flak: 1, coolantMap: { weapons_flak: 1 } },
          weapons: {
            laserHardware: { health: 100 },
            railgunHardware: { health: 100 },
            torpedoHardware: { health: 100 },
            flakHardware: { health: 100 },
            railgunMaxRange: hullClass === 'dreadnought' ? 6750 : 4500,
            flakBurstRadius: 300,
            magazine: 6,
            maxMagazine: 8,
            flakCooldown: 0,
            chargeProgress: 0,
            ...(hullClass === 'dreadnought' ? { mainGun: { fixed: true, inCone: false, alignErr: 0.2 } } : {}),
          },
        },
        omega: {
          id: 'omega',
          name: 'KRS VANGUARD',
          team: 'omega',
          hullClass: 'frigate',
          pos: { x: enemyDist, y: 100, z: 0 },
          vel: { x: 0, y: 0, z: 0 },
          hullHp: 1000,
          maxHullHp: 1000,
        },
      },
      projectiles: [
        { id: 't_in', type: 'torpedo', shooterId: 'omega', pos: { x: torpDist, y: -100, z: 0 }, vel: { x: -150, y: 0, z: 0 } },
      ],
      sector: { asteroids: [], asteroidFragments: [], ionNebulae: [] },
    });

    // 1. Frame 1 -> torpedo triangle is acquiring (spinning)
    let snap = makeSnap(110, 1800, 'frigate');
    wc.updateTargetingOverlay(0.1, snap);
    const trackedTorp = wc.trackedTargets.get('torpedo:t_in');
    expect(trackedTorp).toBeDefined();
    expect(trackedTorp.acquired).toBe(false);
    const spin1 = trackedTorp.spinAngle;

    const boxesEl = map.get('weapons-target-boxes');

    // Tapping an in-range torpedo (hypot(110, -100) ~= 148.7m, GREEN) never opens the box:
    // it aims at the torpedo and fires flak immediately, even mid-acquisition.
    wc.handleCanvasTap(trackedTorp.screenX, trackedTorp.screenY);
    expect(boxesEl.children).toHaveLength(0);
    expect(wc.selectedTargetKey).toBeNull();
    const greenFlak = sent.find((m) => m.fireFlak === true);
    expect(greenFlak).toEqual(expect.objectContaining({
      type: 'weapons_input',
      fireFlak: true,
      targetType: 'torpedo',
      targetId: 't_in',
    }));
    expect(greenFlak.aimAngle).toBeCloseTo(Math.atan2(-100, 110), 4);
    expect(greenFlak.aimPitch).toBeCloseTo(0, 4);
    expect(wc.aimAngle).toBeCloseTo(Math.atan2(-100, 110), 4);
    sent.length = 0;

    // Advance partway -> spinAngle progresses
    wc.updateTargetingOverlay(0.1, snap);
    expect(wc.trackedTargets.get('torpedo:t_in').spinAngle).not.toBe(spin1);

    // Finish acquisition (0.5s total for torpedo, dt clamped to 0.1 per frame)
    for (let i = 0; i < 4; i++) wc.updateTargetingOverlay(0.1, snap);
    expect(wc.trackedTargets.get('torpedo:t_in').acquired).toBe(true);

    // Disarm the initial green flak order before testing out-of-range / yellow / cooldown taps
    wc.cancelWeaponOrder('flak', 't_in');
    sent.length = 0;

    // Torpedo at 330m (hypot(330, -100) ~= 344.8m > 300m) -> RED: tapping arms flakOrder without fireFlak; tapping again cancels it
    snap = makeSnap(330, 1800, 'frigate');
    wc.updateTargetingOverlay(0.1, snap);
    let torpNow = wc.trackedTargets.get('torpedo:t_in');
    wc.handleCanvasTap(torpNow.screenX, torpNow.screenY);
    expect(sent).toEqual([{ type: 'weapons_input', flakOrder: { targetId: 't_in' } }]);
    expect(boxesEl.children).toHaveLength(0);
    expect(wc.selectedTargetKey).toBeNull();
    sent.length = 0;

    wc.handleCanvasTap(torpNow.screenX, torpNow.screenY);
    expect(sent).toEqual([{ type: 'weapons_input', flakOrder: { targetId: 't_in', cancel: true } }]);
    sent.length = 0;

    // Approach to x=250 (hypot(250, -100) ~= 269.3m) -> YELLOW (225m..300m): tapping arms and fires flak
    snap = makeSnap(250, 1800, 'frigate');
    wc.updateTargetingOverlay(0.1, snap);
    torpNow = wc.trackedTargets.get('torpedo:t_in');
    wc.handleCanvasTap(torpNow.screenX, torpNow.screenY);
    expect(sent.some((m) => m.fireFlak === true && m.targetId === 't_in')).toBe(true);
    expect(boxesEl.children).toHaveLength(0);
    wc.cancelWeaponOrder('flak', 't_in');
    sent.length = 0;

    // Flak not ready (cooldown) -> tapping an in-range torpedo arms flakOrder without fireFlak; tapping again cancels it
    snap = makeSnap(100, 1800, 'frigate');
    snap.ships.alpha.weapons.flakCooldown = 0.8;
    wc.updateTargetingOverlay(0.1, snap);
    torpNow = wc.trackedTargets.get('torpedo:t_in');
    wc.handleCanvasTap(torpNow.screenX, torpNow.screenY);
    expect(sent).toEqual([{ type: 'weapons_input', flakOrder: { targetId: 't_in' } }]);
    sent.length = 0;
    wc.handleCanvasTap(torpNow.screenX, torpNow.screenY);
    expect(sent).toEqual([{ type: 'weapons_input', flakOrder: { targetId: 't_in', cancel: true } }]);
    sent.length = 0;

    snap = makeSnap(100, 1800, 'frigate');
    wc.updateTargetingOverlay(0.1, snap);

    // 2. Enemy target shows Laser (RED at 1800m -> YELLOW at 1300m -> GREEN at 900m), Railgun, Torpedo
    for (let i = 0; i < 8; i++) wc.updateTargetingOverlay(0.1, snap);
    const enemyTarget = wc.trackedTargets.get('enemy:omega');
    expect(enemyTarget.acquired).toBe(true);
    wc.selectTarget('enemy:omega');
    const actionsEl = wc.openTargetBoxes.get('enemy:omega').actionsEl;
    expect(boxesEl.children).toHaveLength(1);
    expect(actionsEl.children.map((b) => b.dataset.targetWeapon).filter(Boolean)).toEqual(['laser', 'railgun', 'torpedo']);
    expect(actionsEl.children[3].dataset.targetAction).toBe('bow_align');
    const [laserBtn, railBtn, torpBtn] = actionsEl.children;
    expect(laserBtn.classList.contains('range-red')).toBe(true);
    expect(laserBtn.disabled).toBe(true);
    expect(torpBtn.classList.contains('range-green')).toBe(true); // hypot(1800, 100) ~= 1803m <= 1875m
    expect(torpBtn.disabled).toBe(false);
    expect(railBtn.classList.contains('range-green')).toBe(true);

    // Enemy at 2100m -> Torpedo turns YELLOW & enabled
    snap = makeSnap(110, 2100, 'frigate');
    wc.updateTargetingOverlay(0.1, snap);
    expect(torpBtn.classList.contains('range-yellow')).toBe(true);
    expect(torpBtn.disabled).toBe(false);

    // Enemy at 2600m -> Torpedo turns RED & disabled
    snap = makeSnap(110, 2600, 'frigate');
    wc.updateTargetingOverlay(0.1, snap);
    expect(torpBtn.classList.contains('range-red')).toBe(true);
    expect(torpBtn.disabled).toBe(true);

    // Enemy closes to 1300m -> Laser turns YELLOW & enabled
    snap = makeSnap(110, 1300, 'frigate');
    wc.updateTargetingOverlay(0.1, snap);
    expect(laserBtn.classList.contains('range-yellow')).toBe(true);
    expect(laserBtn.disabled).toBe(false);

    // Enemy closes to 900m -> Laser turns GREEN
    snap = makeSnap(110, 900, 'frigate');
    wc.updateTargetingOverlay(0.1, snap);
    expect(laserBtn.classList.contains('range-green')).toBe(true);

    // 3. Dreadnought vs Frigate railgun range at 5500m
    snap = makeSnap(110, 5500, 'frigate');
    wc.updateTargetingOverlay(0.1, snap);
    expect(actionsEl.children[1].classList.contains('range-red')).toBe(true);
    expect(actionsEl.children[1].disabled).toBe(true);

    snap = makeSnap(110, 5500, 'dreadnought');
    wc.updateTargetingOverlay(0.1, snap);
    expect(actionsEl.children[1].classList.contains('range-yellow')).toBe(true);
    expect(actionsEl.children[1].disabled).toBe(false);

    // 4. Weapons Depot (derelict) displays all 4 weapons & surface-distance flak colors (435 red, 395 yellow, 350 green)
    const snapWithDepot = (depotDist) => {
      const s = makeSnap(110, 900, 'frigate');
      s.sector.munitionsDerelict = { id: 'depot_box', pos: { x: depotDist, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, hp: 450, maxHp: 450, destroyed: false };
      return s;
    };
    let dSnap = snapWithDepot(435);
    for (let i = 0; i < 9; i++) wc.updateTargetingOverlay(0.1, dSnap);
    wc.selectTarget('derelict:depot_box');
    // A second pinned box opens; the enemy box stays open
    expect(boxesEl.children).toHaveLength(2);
    expect(wc.openTargetBoxes.has('enemy:omega')).toBe(true);
    const depotActions = wc.openTargetBoxes.get('derelict:depot_box').actionsEl;
    expect(depotActions.children.map((b) => b.dataset.targetWeapon).filter(Boolean)).toEqual(['laser', 'railgun', 'torpedo', 'flak']);
    expect(depotActions.children[4].dataset.targetAction).toBe('bow_align');
    expect(depotActions.children[3].classList.contains('flak-range-red')).toBe(true);
    expect(depotActions.children[3].disabled).toBe(true);

    dSnap = snapWithDepot(395);
    wc.updateTargetingOverlay(0.1, dSnap);
    expect(depotActions.children[3].classList.contains('flak-range-yellow')).toBe(true);
    expect(depotActions.children[3].disabled).toBe(false);

    dSnap = snapWithDepot(350);
    wc.updateTargetingOverlay(0.1, dSnap);
    expect(depotActions.children[3].classList.contains('flak-range-green')).toBe(true);
    expect(depotActions.children[3].disabled).toBe(false);

    // Escape closes only the selected (derelict) box; the enemy box stays pinned
    const derelictEl = wc.openTargetBoxes.get('derelict:depot_box').el;
    wc.handleKeyDown({ code: 'Escape', preventDefault: vi.fn() });
    expect(wc.selectedTargetKey).toBeNull();
    expect(wc.openTargetBoxes.has('derelict:depot_box')).toBe(false);
    expect(boxesEl.children.includes(derelictEl)).toBe(false);
    expect(wc.openTargetBoxes.has('enemy:omega')).toBe(true);

    wc.destroy();
  });

  it('pans gunner free-look on left-drag >= 10px without selecting targets or firing', () => {
    const { map, doc } = createTargetBoxDomHarness();
    const winListeners = new Map();
    globalThis.document = doc;
    globalThis.window = {
      devicePixelRatio: 1,
      addEventListener: (ev, fn) => {
        if (!winListeners.has(ev)) winListeners.set(ev, []);
        winListeners.get(ev).push(fn);
      },
      removeEventListener: (ev, fn) => {
        const arr = winListeners.get(ev);
        if (arr) {
          const idx = arr.indexOf(fn);
          if (idx >= 0) arr.splice(idx, 1);
        }
      },
    };
    const dispatchWin = (ev, payload) => {
      for (const fn of (winListeners.get(ev) || [])) fn(payload);
    };

    const sent = [];
    const wc = new WeaponsController({
      send: (m) => sent.push(m),
      renderer: {
        width: 1280,
        height: 720,
        projectWorldToScreen: () => ({
          visible: true,
          inFrustum: true,
          screenX: 500,
          screenY: 360,
          screenRadius: 24,
          depth: 900,
        }),
      },
      myTeam: 'alpha',
    });

    const snap = {
      state: 'playing',
      replayActive: false,
      ships: {
        alpha: { id: 'alpha', team: 'alpha', hullClass: 'frigate', pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, hullHp: 1000, sensorsOnline: true },
        omega: { id: 'omega', name: 'KRS VANGUARD', team: 'omega', hullClass: 'frigate', pos: { x: 900, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, hullHp: 1000, maxHullHp: 1000 },
      },
      projectiles: [],
      sector: { asteroids: [], asteroidFragments: [], ionNebulae: [] },
    };
    wc.updateHUD(snap.ships.alpha, snap.ships.omega);
    wc.updateTargetingOverlay(0.1, snap);

    const spaceCanvas = map.get('space-canvas');
    const initialYaw = wc.desiredLookOffset;
    const initialPitch = wc.gunnerPitchOffset;

    spaceCanvas.dispatch('mousedown', { button: 0, clientX: 500, clientY: 360, target: spaceCanvas });
    dispatchWin('mousemove', { clientX: 580, clientY: 320 });
    dispatchWin('mouseup', { button: 0, clientX: 580, clientY: 320 });

    expect(wc.desiredLookOffset).not.toBe(initialYaw);
    expect(wc.gunnerPitchOffset).not.toBe(initialPitch);
    expect(wc.selectedTargetKey).toBeNull();
    expect(sent.filter((m) => m.fireLaser || m.laserOrder || m.railgunOrder || m.launchTorpedo || m.fireFlak)).toHaveLength(0);

    wc.destroy();
  });

  it('displays active orders HUD via updateHUD and cancels all orders via cancelAllOrders', () => {
    const { map, doc } = createTargetBoxDomHarness();
    globalThis.document = doc;
    globalThis.window = { devicePixelRatio: 1, addEventListener: vi.fn(), removeEventListener: vi.fn() };

    const sent = [];
    const wc = new WeaponsController({
      send: (m) => sent.push(m),
      renderer: {
        width: 1280,
        height: 720,
        projectWorldToScreen: () => ({ visible: true, inFrustum: true, screenX: 600, screenY: 360, screenRadius: 24, depth: 900 }),
      },
      myTeam: 'alpha',
    });

    const activeWrap = map.get('weapons-active-orders');
    const ordersList = map.get('active-orders-list');

    const myShip = {
      id: 'alpha',
      team: 'alpha',
      hullClass: 'frigate',
      pos: { x: 0, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      hullHp: 1000,
      sensorsOnline: true,
      weaponsOnline: true,
      powerMap: { weapons_laser: 1, weapons_railgun: 1, weapons_torpedo: 1 },
      weapons: {
        magazine: 6,
        maxMagazine: 8,
        activeOrders: {
          laserTarget: { type: 'enemy', id: 'omega' },
          railgunTarget: { type: 'asteroid', id: 'ast_1' },
        },
      },
    };

    wc.updateHUD(myShip, { id: 'omega', name: 'KRS VANGUARD', hullHp: 1000, maxHullHp: 1000 });
    expect(activeWrap.classList.contains('hidden')).toBe(false);
    expect(ordersList.children).toHaveLength(2);
    expect(ordersList.children[0].children[0].textContent).toContain('LASER:');
    expect(ordersList.children[1].children[0].textContent).toContain('RAILGUN:');

    wc.cancelAllOrders();
    const lastSent = sent[sent.length - 1];
    expect(lastSent).toEqual({
      type: 'weapons_input',
      laserOrder: null,
      fireLaser: false,
      railgunOrder: null,
      stopRailgunCharge: true,
      flakOrder: null,
    });
    expect(wc._activeOrdersCache).toEqual({ laserTarget: null, railgunTarget: null, flakTargets: [] });

    // Once server snapshot confirms cleared orders, HUD hides
    myShip.weapons.activeOrders = { laserTarget: null, railgunTarget: null };
    wc.updateHUD(myShip, { id: 'omega', name: 'KRS VANGUARD', hullHp: 1000, maxHullHp: 1000 });
    expect(activeWrap.classList.contains('hidden')).toBe(true);
    expect(ordersList.children).toHaveLength(0);

    wc.destroy();
  });

  it('detects asteroids out to ASTEROID_DETECT_RANGE (6750m) for both Frigate and Dreadnought while culling beyond 6750m', () => {
    const { doc } = createTargetBoxDomHarness();
    globalThis.document = doc;
    globalThis.window = { devicePixelRatio: 1, addEventListener: vi.fn(), removeEventListener: vi.fn() };

    const mockRenderer = {
      width: 1280,
      height: 720,
      projectWorldToScreen: () => ({ visible: true, inFrustum: true, screenX: 640, screenY: 360, screenRadius: 18, depth: 5500 }),
    };

    const makeRockSnap = (hullClass, rockDist = 5500) => ({
      state: 'playing',
      replayActive: false,
      ships: {
        alpha: {
          id: 'alpha',
          team: 'alpha',
          hullClass,
          pos: { x: 0, y: 0, z: 0 },
          vel: { x: 0, y: 0, z: 0 },
          hullHp: hullClass === 'dreadnought' ? 2400 : 1200,
          sensorsOnline: true,
          weapons: {
            railgunMaxRange: hullClass === 'dreadnought' ? 6750 : 4500,
            ...(hullClass === 'dreadnought' ? { mainGun: { fixed: true } } : {}),
          },
        },
        omega: { id: 'omega', team: 'omega', pos: { x: -9000, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, hullHp: 1000, maxHullHp: 1000 },
      },
      projectiles: [],
      sector: {
        asteroids: [{ id: 'ast_far', pos: { x: rockDist, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, radius: 60, hp: 200, maxHp: 200, destroyed: false }],
        asteroidFragments: [],
        ionNebulae: [],
      },
    });

    const wcFrig = new WeaponsController({ send: vi.fn(), renderer: mockRenderer, myTeam: 'alpha' });
    wcFrig.updateTargetingOverlay(0.1, makeRockSnap('frigate', 5500));
    expect(wcFrig.trackedTargets.has('asteroid:ast_far')).toBe(true);
    wcFrig.destroy();

    const wcFrigOut = new WeaponsController({ send: vi.fn(), renderer: mockRenderer, myTeam: 'alpha' });
    wcFrigOut.updateTargetingOverlay(0.1, makeRockSnap('frigate', 6800));
    expect(wcFrigOut.trackedTargets.has('asteroid:ast_far')).toBe(false);
    wcFrigOut.destroy();

    const wcDread = new WeaponsController({ send: vi.fn(), renderer: mockRenderer, myTeam: 'alpha' });
    wcDread.updateTargetingOverlay(0.1, makeRockSnap('dreadnought', 5500));
    expect(wcDread.trackedTargets.has('asteroid:ast_far')).toBe(true);
    wcDread.destroy();

    const wcDreadOut = new WeaponsController({ send: vi.fn(), renderer: mockRenderer, myTeam: 'alpha' });
    wcDreadOut.updateTargetingOverlay(0.1, makeRockSnap('dreadnought', 6800));
    expect(wcDreadOut.trackedTargets.has('asteroid:ast_far')).toBe(false);
    wcDreadOut.destroy();
  });

  it('FORWARD (F) turns quickly but not instantly across shortest arc and clears active state on arrival', () => {
    const { map, doc } = createTargetBoxDomHarness();
    globalThis.document = doc;
    globalThis.window = { devicePixelRatio: 1, addEventListener: vi.fn(), removeEventListener: vi.fn() };

    const wc = new WeaponsController({ send: vi.fn(), myTeam: 'alpha' });
    const btnForward = map.get('btn-recenter-view');
    const ship = { pos: { x: 0, y: 0, z: 0 }, angle: 0, omega: 0, weapons: { stabilizerHealth: 100 } };

    // Offset +2.8 rad (~160 deg -> shortest arc decreases cleanly toward 0)
    wc.desiredLookOffset = 2.8;
    wc.gunnerPitchOffset = 0.7;

    btnForward.dispatch('click');
    expect(wc.viewAutoMode).toBe('forward');
    expect(btnForward.classList.contains('active')).toBe(true);
    // Does not snap instantaneously
    expect(wc.desiredLookOffset).toBeCloseTo(2.8, 5);
    expect(wc.gunnerPitchOffset).toBeCloseTo(0.7, 5);

    // After 1 frame: partially turned, still slewing toward 0 (2.8 -> 2.675)
    wc.updateGunnerView(1 / 60, ship);
    expect(wc.desiredLookOffset).toBeLessThan(2.8);
    expect(wc.desiredLookOffset).toBeGreaterThan(2.5);
    expect(wc.gunnerPitchOffset).toBeLessThan(0.7);
    expect(wc.gunnerPitchOffset).toBeGreaterThan(0.5);
    expect(wc.viewAutoMode).toBe('forward');

    // Within ~0.75s (45 frames at 60Hz) from 160 deg away, settles completely to 0
    for (let i = 0; i < 45; i++) {
      wc.updateGunnerView(1 / 60, ship);
    }
    expect(wc.desiredLookOffset).toBe(0);
    expect(wc.gunnerPitchOffset).toBe(0);
    expect(wc.viewAutoMode).toBeNull();
    expect(btnForward.classList.contains('active')).toBe(false);

    // Shortest arc from -2.8 rad increases positively toward 0 (-2.8 -> -2.675)
    wc.desiredLookOffset = -2.8;
    wc.handleKeyDown({ code: 'KeyF', preventDefault: vi.fn() });
    expect(wc.viewAutoMode).toBe('forward');
    wc.updateGunnerView(1 / 60, ship);
    expect(wc.desiredLookOffset).toBeGreaterThan(-2.8);
    expect(wc.desiredLookOffset).toBeLessThan(-2.5);

    wc.destroy();
  });

  it('FACE ENEMY (E) fast-tracks visible enemy, handles visibility loss, and yields to manual look or Forward', () => {
    const { map, doc } = createTargetBoxDomHarness();
    globalThis.document = doc;
    globalThis.window = { devicePixelRatio: 1, addEventListener: vi.fn(), removeEventListener: vi.fn() };

    const wc = new WeaponsController({ send: vi.fn(), myTeam: 'alpha' });
    const btnFaceEnemy = map.get('btn-face-enemy');

    const myShip = {
      id: 'alpha',
      team: 'alpha',
      pos: { x: 0, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      angle: 0,
      omega: 0,
      hullHp: 1000,
      sensorsOnline: true,
      targetAvailable: true,
      weapons: { stabilizerHealth: 100 },
    };
    const enemy = {
      id: 'omega',
      team: 'omega',
      pos: { x: 0, y: 1000, z: 250 },
      vel: { x: 0, y: 0, z: 0 },
      hullHp: 1000,
      maxHullHp: 1000,
    };

    wc.updateHUD(myShip, enemy);
    expect(btnFaceEnemy.disabled).toBe(false);

    // Engage via button click -> fast tracks enemy yaw (+90° = PI/2) and pitch (atan2(250, 1000) + 0.03)
    btnFaceEnemy.dispatch('click');
    expect(wc.viewAutoMode).toBe('face_enemy');
    expect(btnFaceEnemy.classList.contains('active')).toBe(true);
    expect(wc.desiredLookOffset).toBe(0); // turns smoothly over frames, not instantaneous

    const expectedYaw1 = Math.PI / 2;
    const expectedPitch1 = Math.atan2(250, 1000) + 0.03;

    wc.updateGunnerView(1 / 60, myShip, enemy);
    expect(wc.desiredLookOffset).toBeGreaterThan(0.1);
    expect(wc.desiredLookOffset).toBeLessThan(expectedYaw1);

    for (let i = 0; i < 30; i++) {
      wc.updateGunnerView(1 / 60, myShip, enemy);
    }
    expect(wc.desiredLookOffset).toBeCloseTo(expectedYaw1, 2);
    expect(wc.gunnerPitchOffset).toBeCloseTo(expectedPitch1, 2);

    // Keeps tracking continuously as enemy moves and own ship rotates
    enemy.pos = { x: -1000, y: 0, z: 0 };
    myShip.angle = Math.PI / 4;
    for (let i = 0; i < 30; i++) {
      wc.updateGunnerView(1 / 60, myShip, enemy);
    }
    const expectedYaw2 = wc.normalizeAngle(Math.PI - myShip.angle);
    expect(wc.desiredLookOffset).toBeCloseTo(expectedYaw2, 2);
    expect(wc.gunnerPitchOffset).toBeCloseTo(0.03, 2);

    // Manual pan drag cancels Face Enemy
    wc._panLookByPixels(20, 0);
    expect(wc.viewAutoMode).toBeNull();
    expect(btnFaceEnemy.classList.contains('active')).toBe(false);

    // Re-engage via KeyE, then WASD cancels Face Enemy
    wc.handleKeyDown({ code: 'KeyE', preventDefault: vi.fn() });
    expect(wc.viewAutoMode).toBe('face_enemy');
    wc.lookKeys.KeyD = true;
    wc.updateGunnerView(1 / 60, myShip, enemy);
    wc.lookKeys.KeyD = false;
    expect(wc.viewAutoMode).toBeNull();

    // Re-engage via KeyE, then second KeyE with 1 visible enemy keeps face_enemy active and updates label
    wc.handleKeyDown({ code: 'KeyE', preventDefault: vi.fn() });
    expect(wc.viewAutoMode).toBe('face_enemy');
    expect(btnFaceEnemy.textContent).toBe('FACE NEXT ENEMY (E)');
    wc.handleKeyDown({ code: 'KeyE', preventDefault: vi.fn() });
    expect(wc.viewAutoMode).toBe('face_enemy');
    expect(btnFaceEnemy.textContent).toBe('FACE NEXT ENEMY (E)');

    // Forward (KeyF) overrides Face Enemy
    wc.handleKeyDown({ code: 'KeyE', preventDefault: vi.fn() });
    expect(wc.viewAutoMode).toBe('face_enemy');
    wc.handleKeyDown({ code: 'KeyF', preventDefault: vi.fn() });
    expect(wc.viewAutoMode).toBe('forward');

    // Disengages and refuses to engage when enemy is obscured / in nebula / jumping / sensors offline
    wc.handleKeyDown({ code: 'KeyE', preventDefault: vi.fn() });
    expect(wc.viewAutoMode).toBe('face_enemy');

    enemy.hyperspace = { state: 'jumping' };
    wc.updateGunnerView(1 / 60, myShip, enemy);
    expect(wc.viewAutoMode).toBeNull();
    expect(btnFaceEnemy.disabled).toBe(true);
    expect(wc.toggleFaceEnemy(myShip, enemy)).toBe(false);

    enemy.hyperspace = { state: 'ready' };
    myShip.targetAvailable = false;
    wc.updateHUD(myShip, enemy);
    expect(btnFaceEnemy.disabled).toBe(true);
    expect(wc.toggleFaceEnemy(myShip, enemy)).toBe(false);

    myShip.targetAvailable = true;
    myShip.inNebula = true;
    wc.updateHUD(myShip, enemy);
    // Own ship in nebula cannot track an enemy outside nebula even if targetAvailable === true
    expect(wc.isEnemyVisibleForTracking(myShip, enemy)).toBe(false);
    // Both inside same nebula allows tracking
    enemy.inNebula = true;
    expect(wc.isEnemyVisibleForTracking(myShip, enemy)).toBe(true);
    // Enemy inside nebula is hidden when own ship is outside, even if targetAvailable === true
    myShip.inNebula = false;
    expect(wc.isEnemyVisibleForTracking(myShip, enemy)).toBe(false);
    enemy.inNebula = false;
    myShip.targetAvailable = undefined;
    expect(wc.isEnemyVisibleForTracking(myShip, enemy)).toBe(true);
    myShip.inNebula = true;
    expect(wc.isEnemyVisibleForTracking(myShip, enemy)).toBe(false);

    myShip.inNebula = false;
    enemy.destroyed = true;
    expect(wc.isEnemyVisibleForTracking(myShip, enemy)).toBe(false);

    wc.destroy();
  });

  it('binds KeyF to Forward (not Flak) and KeyX to Flak', () => {
    const { doc } = createTargetBoxDomHarness();
    globalThis.document = doc;
    globalThis.window = { devicePixelRatio: 1, addEventListener: vi.fn(), removeEventListener: vi.fn() };

    const sent = [];
    const wc = new WeaponsController({ send: (m) => sent.push(m), myTeam: 'alpha' });
    wc.latestSnapshot = { state: 'playing', replayActive: false };
    wc._lastShip = {
      pos: { x: 0, y: 0, z: 0 },
      weaponsOnline: true,
      weapons: { flakHardware: { health: 100 }, flakCooldown: 0 },
    };
    wc.desiredLookOffset = 1.2;

    wc.handleKeyDown({ code: 'KeyF', preventDefault: vi.fn() });
    expect(wc.viewAutoMode).toBe('forward');
    expect(sent.filter((m) => m.fireFlak)).toHaveLength(0);

    wc.handleKeyDown({ code: 'KeyX', preventDefault: vi.fn() });
    expect(sent.some((m) => m.fireFlak === true)).toBe(true);

    wc.destroy();
  });

  it('verifies index.html markup and sw.js precache list for redesigned gunnery', () => {
    const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
    const sw = fs.readFileSync(path.join(publicDir, 'sw.js'), 'utf8');

    expect(html).toContain('id="weapons-target-canvas"');
    expect(html).toContain('id="weapons-target-boxes"');
    // Boxes are created dynamically per target; no static single box remains
    expect(html).not.toContain('id="weapons-target-box"');
    expect(html).not.toContain('id="weapons-target-actions"');
    expect(html).toContain('id="weapons-active-orders"');
    expect(html).toContain('id="btn-cease-fire"');
    expect(html).toContain('id="btn-recenter-view"');
    expect(html).toContain('FORWARD (F)');
    expect(html).toContain('id="btn-face-enemy"');
    expect(html).toContain('FACE CLOSEST ENEMY (E)');
    expect(EMOJI_PATTERN.test(html)).toBe(false);

    expect(html).not.toContain('id="btn-select-laser"');
    expect(html).not.toContain('id="btn-select-railgun"');
    expect(html).not.toContain('id="btn-select-torpedo"');
    expect(html).not.toContain('id="btn-select-flak"');
    expect(html).not.toContain('id="btn-fire-laser"');
    expect(html).not.toContain('id="btn-railgun-charge"');
    expect(html).not.toContain('id="btn-launch-torpedo"');
    expect(html).not.toContain('id="btn-fire-flak"');

    expect(sw).toContain("'/js/gunnery-targeting.js'");
  });

  it('cycles FACE CLOSEST / NEXT ENEMY across 3 visible hostiles from closest to farthest and wraps back to closest', () => {
    const { map, doc } = createTargetBoxDomHarness();
    globalThis.document = doc;
    globalThis.window = { devicePixelRatio: 1, addEventListener: vi.fn(), removeEventListener: vi.fn() };

    const wc = new WeaponsController({ send: vi.fn(), myTeam: 'alpha' });
    const btnFaceEnemy = map.get('btn-face-enemy');

    const myShip = {
      id: 'alpha',
      team: 'alpha',
      pos: { x: 0, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      angle: 0,
      omega: 0,
      hullHp: 1000,
      sensorsOnline: true,
      targetAvailable: true,
      weapons: { stabilizerHealth: 100 },
    };
    // Closest = +Y (PI/2), mid = +X (0), farthest = -Y (-PI/2)
    const enemyClosest = { id: 'omega_1', team: 'omega', alliance: 'omega', pos: { x: 0, y: 400, z: 0 }, vel: { x: 0, y: 0, z: 0 }, hullHp: 1000, maxHullHp: 1000 };
    const enemyMid = { id: 'omega_2', team: 'omega', alliance: 'omega', pos: { x: 900, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, hullHp: 1000, maxHullHp: 1000 };
    const enemyFar = { id: 'omega_3', team: 'omega', alliance: 'omega', pos: { x: 0, y: -1600, z: 0 }, vel: { x: 0, y: 0, z: 0 }, hullHp: 1000, maxHullHp: 1000 };

    wc.latestSnapshot = {
      state: 'playing',
      ships: { alpha: myShip, omega_3: enemyFar, omega_1: enemyClosest, omega_2: enemyMid },
    };
    wc.updateHUD(myShip, enemyClosest);
    expect(btnFaceEnemy.textContent).toBe('FACE CLOSEST ENEMY (E)');

    // 1st press -> focuses closest (+Y = +PI/2) and updates label to FACE NEXT ENEMY (E)
    wc.handleKeyDown({ code: 'KeyE', preventDefault: vi.fn() });
    expect(wc.viewAutoMode).toBe('face_enemy');
    expect(wc._focusedEnemyId).toBe('omega_1');
    expect(btnFaceEnemy.textContent).toBe('FACE NEXT ENEMY (E)');
    for (let i = 0; i < 40; i++) wc.updateGunnerView(1 / 60, myShip);
    expect(wc.desiredLookOffset).toBeCloseTo(Math.PI / 2, 2);

    // 2nd press -> cycles to 2nd closest (+X = 0)
    expect(wc.toggleFaceEnemy(myShip)).toBe(true);
    expect(wc._focusedEnemyId).toBe('omega_2');
    expect(btnFaceEnemy.textContent).toBe('FACE NEXT ENEMY (E)');
    for (let i = 0; i < 40; i++) wc.updateGunnerView(1 / 60, myShip);
    expect(wc.desiredLookOffset).toBeCloseTo(0, 2);

    // 3rd press -> cycles to 3rd closest (-Y = -PI/2)
    wc.handleKeyDown({ code: 'KeyE', preventDefault: vi.fn() });
    expect(wc._focusedEnemyId).toBe('omega_3');
    expect(btnFaceEnemy.textContent).toBe('FACE NEXT ENEMY (E)');
    for (let i = 0; i < 40; i++) wc.updateGunnerView(1 / 60, myShip);
    expect(wc.desiredLookOffset).toBeCloseTo(-Math.PI / 2, 2);

    // 4th press -> wraps back to closest
    wc.handleKeyDown({ code: 'KeyE', preventDefault: vi.fn() });
    expect(wc._focusedEnemyId).toBe('omega_1');
    expect(btnFaceEnemy.textContent).toBe('FACE NEXT ENEMY (E)');
    for (let i = 0; i < 40; i++) wc.updateGunnerView(1 / 60, myShip);
    expect(wc.desiredLookOffset).toBeCloseTo(Math.PI / 2, 2);

    wc.destroy();
  });

  it('resets Face-Enemy focus & cycle memory on manual look, recenterView, target loss, and setManualMode(true)', () => {
    const { map, doc } = createTargetBoxDomHarness();
    globalThis.document = doc;
    globalThis.window = { devicePixelRatio: 1, addEventListener: vi.fn(), removeEventListener: vi.fn() };

    const wc = new WeaponsController({ send: vi.fn(), myTeam: 'alpha' });
    const btnFaceEnemy = map.get('btn-face-enemy');

    const myShip = {
      id: 'alpha',
      team: 'alpha',
      pos: { x: 0, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      angle: 0,
      omega: 0,
      hullHp: 1000,
      sensorsOnline: true,
      targetAvailable: true,
      weapons: { stabilizerHealth: 100 },
    };
    const makeEnemies = () => ({
      omega_1: { id: 'omega_1', team: 'omega', alliance: 'omega', pos: { x: 400, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, hullHp: 1000, maxHullHp: 1000 },
      omega_2: { id: 'omega_2', team: 'omega', alliance: 'omega', pos: { x: 0, y: 1200, z: 0 }, vel: { x: 0, y: 0, z: 0 }, hullHp: 1000, maxHullHp: 1000 },
    });

    let enemies = makeEnemies();
    wc.latestSnapshot = { state: 'playing', ships: { alpha: myShip, ...enemies } };
    wc.updateHUD(myShip, enemies.omega_1);

    // 1. Manual look input (_panLookByPixels) clears _focusedEnemyId & _facedEnemyIds and restarts at closest
    wc.handleKeyDown({ code: 'KeyE', preventDefault: vi.fn() });
    expect(wc._focusedEnemyId).toBe('omega_1');
    expect(wc._facedEnemyIds.size).toBe(1);
    wc._panLookByPixels(15, 0);
    expect(wc.viewAutoMode).toBeNull();
    expect(wc._focusedEnemyId).toBeNull();
    expect(wc._facedEnemyIds.size).toBe(0);
    expect(btnFaceEnemy.textContent).toBe('FACE CLOSEST ENEMY (E)');
    wc.handleKeyDown({ code: 'KeyE', preventDefault: vi.fn() });
    expect(wc._focusedEnemyId).toBe('omega_1');

    // 2. Manual look key (lookKeys.KeyD) clears focus & cycle history and restarts at closest
    wc.lookKeys.KeyD = true;
    wc.updateGunnerView(1 / 60, myShip);
    wc.lookKeys.KeyD = false;
    wc.updateHUD(myShip, enemies.omega_1);
    expect(wc.viewAutoMode).toBeNull();
    expect(wc._focusedEnemyId).toBeNull();
    expect(wc._facedEnemyIds.size).toBe(0);
    expect(btnFaceEnemy.textContent).toBe('FACE CLOSEST ENEMY (E)');
    wc.handleKeyDown({ code: 'KeyE', preventDefault: vi.fn() });
    expect(wc._focusedEnemyId).toBe('omega_1');

    // 3. recenterView() / KeyF clears focus & cycle history and restarts at closest
    wc.handleKeyDown({ code: 'KeyE', preventDefault: vi.fn() });
    expect(wc._focusedEnemyId).toBe('omega_2');
    wc.desiredLookOffset = 1.0;
    wc.handleKeyDown({ code: 'KeyF', preventDefault: vi.fn() });
    expect(wc.viewAutoMode).toBe('forward');
    expect(wc._focusedEnemyId).toBeNull();
    expect(wc._facedEnemyIds.size).toBe(0);
    expect(btnFaceEnemy.textContent).toBe('FACE CLOSEST ENEMY (E)');
    wc.handleKeyDown({ code: 'KeyE', preventDefault: vi.fn() });
    expect(wc._focusedEnemyId).toBe('omega_1');

    // 4. Focused enemy nebula hide auto-advances to next unlocked enemy; clears only when none remain
    wc.handleKeyDown({ code: 'KeyE', preventDefault: vi.fn() });
    expect(wc._focusedEnemyId).toBe('omega_2');
    enemies.omega_2.enemyHiddenInNebula = true;
    wc.updateGunnerView(1 / 60, myShip);
    wc.updateHUD(myShip, enemies.omega_1);
    expect(wc.viewAutoMode).toBe('face_enemy');
    expect(wc._focusedEnemyId).toBe('omega_1');
    enemies.omega_1.enemyHiddenInNebula = true;
    wc.updateGunnerView(1 / 60, myShip);
    wc.updateHUD(myShip, enemies.omega_1);
    expect(wc.viewAutoMode).toBeNull();
    expect(wc._focusedEnemyId).toBeNull();
    expect(wc._facedEnemyIds.size).toBe(0);
    expect(btnFaceEnemy.textContent).toBe('FACE CLOSEST ENEMY (E)');

    // 5. Focused enemy destruction auto-advances to remaining visible enemy; clears when last enemy destroyed
    delete enemies.omega_1.enemyHiddenInNebula;
    delete enemies.omega_2.enemyHiddenInNebula;
    wc.handleKeyDown({ code: 'KeyE', preventDefault: vi.fn() });
    expect(wc._focusedEnemyId).toBe('omega_1');
    enemies.omega_1.destroyed = true;
    wc.updateHUD(myShip, enemies.omega_2);
    expect(wc.viewAutoMode).toBe('face_enemy');
    expect(wc._focusedEnemyId).toBe('omega_2');
    enemies.omega_2.destroyed = true;
    wc.updateHUD(myShip, enemies.omega_2);
    expect(wc.viewAutoMode).toBeNull();
    expect(wc._focusedEnemyId).toBeNull();
    expect(wc._facedEnemyIds.size).toBe(0);
    expect(btnFaceEnemy.textContent).toBe('FACE CLOSEST ENEMY (E)');

    // 6. setManualMode(true) clears focus & cycle history and restarts at closest when exited
    enemies = makeEnemies();
    wc.latestSnapshot = { state: 'playing', ships: { alpha: myShip, ...enemies } };
    wc.updateHUD(myShip, enemies.omega_1);
    wc.handleKeyDown({ code: 'KeyE', preventDefault: vi.fn() });
    wc.handleKeyDown({ code: 'KeyE', preventDefault: vi.fn() });
    expect(wc._focusedEnemyId).toBe('omega_2');
    wc.setManualMode(true);
    expect(wc.viewAutoMode).toBeNull();
    expect(wc._focusedEnemyId).toBeNull();
    expect(wc._facedEnemyIds.size).toBe(0);
    expect(btnFaceEnemy.textContent).toBe('FACE CLOSEST ENEMY (E)');
    wc.setManualMode(false);
    wc.handleKeyDown({ code: 'KeyE', preventDefault: vi.fn() });
    expect(wc._focusedEnemyId).toBe('omega_1');

    wc.destroy();
  });

  it('locks #btn-face-enemy during Manual Mode and restores it on exit when an enemy is visible', () => {
    const { map, doc } = createTargetBoxDomHarness();
    globalThis.document = doc;
    globalThis.window = { devicePixelRatio: 1, addEventListener: vi.fn(), removeEventListener: vi.fn() };

    const wc = new WeaponsController({ send: vi.fn(), myTeam: 'alpha' });
    const btnFaceEnemy = map.get('btn-face-enemy');

    const myShip = {
      id: 'alpha',
      team: 'alpha',
      pos: { x: 0, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      angle: 0,
      omega: 0,
      hullHp: 1000,
      sensorsOnline: true,
      targetAvailable: true,
      weapons: { stabilizerHealth: 100 },
    };
    const enemy = { id: 'omega', team: 'omega', pos: { x: 800, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, hullHp: 1000, maxHullHp: 1000 };
    wc.latestSnapshot = { state: 'playing', ships: { alpha: myShip, omega: enemy } };
    wc.updateHUD(myShip, enemy);
    expect(btnFaceEnemy.disabled).toBe(false);

    wc.setManualMode(true);
    expect(btnFaceEnemy.disabled).toBe(true);
    expect(wc.toggleFaceEnemy(myShip, enemy)).toBe(false);
    expect(wc.viewAutoMode).toBeNull();
    expect(btnFaceEnemy.disabled).toBe(true);

    wc.setManualMode(false);
    expect(btnFaceEnemy.disabled).toBe(false);
    expect(wc.toggleFaceEnemy(myShip, enemy)).toBe(true);
    expect(wc.viewAutoMode).toBe('face_enemy');

    wc.destroy();
  });

  it('verifies index.html hood/bottom-oval placement and style.css circular buttons + green manual active rule', () => {
    const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(publicDir, 'css/style.css'), 'utf8');

    const hoodStart = html.indexOf('class="look-stick-hood-wrap"');
    const hoodEnd = html.indexOf('class="look-actions"', hoodStart);
    expect(hoodStart).toBeGreaterThan(-1);
    expect(hoodEnd).toBeGreaterThan(hoodStart);
    const hoodSlice = html.slice(hoodStart, hoodEnd);
    const recenterIdx = hoodSlice.indexOf('id="btn-recenter-view"');
    const stickZoneIdx = hoodSlice.indexOf('id="weapons-look-stick-zone"');
    expect(recenterIdx).toBeGreaterThan(-1);
    expect(stickZoneIdx).toBeGreaterThan(recenterIdx);

    const ovalStart = html.indexOf('id="gunnery-bottom-center-oval"');
    const ovalEnd = html.indexOf('</div>', ovalStart);
    expect(ovalStart).toBeGreaterThan(-1);
    expect(ovalEnd).toBeGreaterThan(ovalStart);
    const ovalSlice = html.slice(ovalStart, ovalEnd);
    expect(ovalSlice).toContain('id="btn-face-enemy"');
    expect(ovalSlice).toContain('id="btn-gunnery-manual"');

    expect(css).toMatch(/\.lcars-manual-toggle\.active[^{]*\{[^}]*background:\s*#22c55e/);
    expect(css).toMatch(/#weapons-manual-deck\s+\.lcars-manual-btn\s*\{[^}]*border-radius:\s*50%/);
    expect(css).toMatch(/\.target-box-actions\s+\.target-weapon-btn:not\(\.target-bow-align-btn\)\s*\{[^}]*border-radius:\s*50%/);
    expect(css).toMatch(/\.weapons-target-box\s*\{[^}]*background:\s*rgba\(9,\s*14,\s*26,\s*0\.25\)/);
    expect(css).toMatch(/\.reticle-status-tag\s*\{[^}]*font-size:\s*24px/);
    expect(css).toMatch(/\.target-weapon-btn\.is-overheating[\s\S]*?animation:\s*laserOverheatFlash/);
    expect(css).toMatch(/\.target-weapon-btn\.is-reloading[\s\S]*?\.target-weapon-btn\.is-charging[\s\S]*?background-image:\s*conic-gradient\(/);
  });

  it('detects FFA hostiles (alliance ship_1/ship_2/ship_3 and visibleHostileIds) in _getVisibleEnemiesForView and toggleFaceEnemy', () => {
    const { map, doc } = createTargetBoxDomHarness();
    globalThis.document = doc;
    globalThis.window = { devicePixelRatio: 1, addEventListener: vi.fn(), removeEventListener: vi.fn() };

    const wc = new WeaponsController({ send: vi.fn(), myTeam: 'ship_1' });
    const btnFaceEnemy = map.get('btn-face-enemy');

    const ship1 = {
      id: 'ship_1',
      team: 'ship_1',
      alliance: 'ship_1',
      pos: { x: 0, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      angle: 0,
      omega: 0,
      hullHp: 1000,
      sensorsOnline: true,
      targetAvailable: true,
      weapons: { stabilizerHealth: 100 },
    };
    const ship2 = {
      id: 'ship_2',
      team: 'ship_2',
      alliance: 'ship_2',
      pos: { x: 0, y: 600, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      hullHp: 1000,
      maxHullHp: 1000,
    };
    const ship3 = {
      id: 'ship_3',
      team: 'ship_3',
      alliance: 'ship_3',
      pos: { x: 1100, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      hullHp: 1000,
      maxHullHp: 1000,
    };

    wc.latestSnapshot = { state: 'playing', ships: { ship_1: ship1, ship_2: ship2, ship_3: ship3 } };
    wc.updateHUD(ship1, ship2);

    const visible = wc._getVisibleEnemiesForView(ship1);
    expect(visible.map((s) => s.id)).toEqual(['ship_2', 'ship_3']);
    expect(btnFaceEnemy.disabled).toBe(false);

    expect(wc.toggleFaceEnemy(ship1)).toBe(true);
    expect(wc._focusedEnemyId).toBe('ship_2');
    expect(btnFaceEnemy.textContent).toBe('FACE NEXT ENEMY (E)');

    expect(wc.toggleFaceEnemy(ship1)).toBe(true);
    expect(wc._focusedEnemyId).toBe('ship_3');

    // Explicit visibleHostileIds marks hostiles even when alliance matches
    const sharedTeamShip1 = { ...ship1, alliance: 'ffa', visibleHostileIds: ['ship_2', 'ship_3'] };
    const sharedTeamShip2 = { ...ship2, alliance: 'ffa' };
    const sharedTeamShip3 = { ...ship3, alliance: 'ffa' };
    wc.latestSnapshot = {
      state: 'playing',
      ships: { ship_1: sharedTeamShip1, ship_2: sharedTeamShip2, ship_3: sharedTeamShip3 },
    };
    wc.viewAutoMode = null;
    wc._clearFaceEnemyFocus();
    expect(wc._getVisibleEnemiesForView(sharedTeamShip1).map((s) => s.id)).toEqual(['ship_2', 'ship_3']);
    expect(wc.toggleFaceEnemy(sharedTeamShip1)).toBe(true);
    expect(wc._focusedEnemyId).toBe('ship_2');

    wc.destroy();
  });

  it('renders torpedo cooldown (--btn-progress, is-reloading, countdown/READY), laser is-overheating, and railgun charging timer on target-box buttons', () => {
    const { doc } = createTargetBoxDomHarness();
    globalThis.document = doc;
    globalThis.window = { devicePixelRatio: 1, addEventListener: vi.fn(), removeEventListener: vi.fn() };

    const wc = new WeaponsController({ send: vi.fn(), myTeam: 'alpha' });
    const view = {
      el: createMockElement('div', 'box'),
      typeEl: createMockElement('span', 't'),
      nameEl: createMockElement('span', 'n'),
      distEl: createMockElement('span', 'd'),
      hpWrap: createMockElement('div', 'hw'),
      hpBar: createMockElement('div', 'hb'),
      hpText: createMockElement('span', 'ht'),
      acqEl: createMockElement('div', 'aq'),
      acqText: createMockElement('span', 'at'),
      acqBar: createMockElement('div', 'ab'),
      actionsEl: createMockElement('div', 'acts'),
      buttons: new Map(),
      renderedSig: null,
    };
    const target = {
      key: 'enemy:omega',
      type: 'enemy',
      id: 'omega',
      label: 'ENEMY',
      distance: 1000,
      pos: { x: 1000, y: 0, z: 0 },
      hp: 800,
      maxHp: 1200,
      acquired: true,
    };

    const makeFrigateShip = (weaponsOver = {}) => ({
      id: 'alpha',
      team: 'alpha',
      hullClass: 'frigate',
      angle: 0,
      pitch: 0,
      pos: { x: 0, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      hullHp: 1200,
      sensorsOnline: true,
      targetAvailable: true,
      weaponsOnline: true,
      powerMap: { weapons_laser: 1, weapons_railgun: 1, weapons_torpedo: 1, weapons_flak: 1 },
      weapons: {
        hasLasers: true,
        laserHealth: 100,
        laserHeat: 0,
        maxLaserHeat: 100,
        overheated: false,
        railgunHealth: 100,
        chargeProgress: 0,
        railgunChargeTime: 2.5,
        torpedoHealth: 100,
        magazine: 6,
        maxMagazine: 8,
        torpedoCooldown: 0,
        torpedoMaxCooldown: 3.0,
        torpedoConeHalfAngle: Math.PI / 4,
        ...weaponsOver,
      },
    });

    // 1. Torpedo reloading (1.5s / 3.0s) vs ready (0s)
    wc._syncBoxView(view, target, makeFrigateShip({ torpedoCooldown: 1.5, torpedoMaxCooldown: 3.0 }));
    const torpEntry = view.buttons.get('torpedo');
    expect(torpEntry.btn.classList.contains('is-reloading')).toBe(true);
    expect(torpEntry.btn.style.getPropertyValue('--btn-progress')).toBe('0.5');
    expect(torpEntry.subSpan.textContent).toBe('RELOAD 1.5s');

    wc._syncBoxView(view, target, makeFrigateShip({ torpedoCooldown: 0, torpedoMaxCooldown: 3.0 }));
    expect(torpEntry.btn.classList.contains('is-reloading')).toBe(false);
    expect(torpEntry.btn.style.getPropertyValue('--btn-progress')).toBe('1');
    expect(torpEntry.subSpan.textContent).toContain('READY');

    // 2. Laser is-overheating at laserHeat >= 80 or overheated
    wc._syncBoxView(view, target, makeFrigateShip({ laserHeat: 79, overheated: false }));
    const laserEntry = view.buttons.get('laser');
    expect(laserEntry.btn.classList.contains('is-overheating')).toBe(false);

    wc._syncBoxView(view, target, makeFrigateShip({ laserHeat: 80, overheated: false }));
    expect(laserEntry.btn.classList.contains('is-overheating')).toBe(true);

    wc._syncBoxView(view, target, makeFrigateShip({ laserHeat: 10, overheated: true }));
    expect(laserEntry.btn.classList.contains('is-overheating')).toBe(true);

    // 3. Railgun charging timer (rem.toFixed(1)s + --btn-progress + is-charging)
    const chargingShip = makeFrigateShip({
      chargeProgress: 0.4,
      charging: true,
      railgunChargeTime: 2.5,
      activeOrders: { laserTarget: null, railgunTarget: { type: 'enemy', id: 'omega' }, flakTargets: [] },
    });
    wc._syncBoxView(view, target, chargingShip);
    const railEntry = view.buttons.get('railgun');
    expect(railEntry.btn.classList.contains('is-charging')).toBe(true);
    expect(railEntry.btn.style.getPropertyValue('--btn-progress')).toBe('0.4');
    expect(railEntry.subSpan.textContent).toContain('1.5s');

    const chargedShip = makeFrigateShip({
      chargeProgress: 1.0,
      charging: false,
      railgunChargeTime: 2.5,
      activeOrders: { laserTarget: null, railgunTarget: { type: 'enemy', id: 'omega' }, flakTargets: [] },
    });
    wc._syncBoxView(view, target, chargedShip);
    expect(railEntry.btn.classList.contains('is-charging')).toBe(false);
    expect(railEntry.btn.style.getPropertyValue('--btn-progress')).toBe('1');

    wc.destroy();
  });

  it('auto-switches Face-Enemy on occlusion lock loss and keeps nebula-hidden enemies hidden when targetAvailable is true', () => {
    const { map, doc } = createTargetBoxDomHarness();
    globalThis.document = doc;
    globalThis.window = { devicePixelRatio: 1, addEventListener: vi.fn(), removeEventListener: vi.fn() };

    const wc = new WeaponsController({ send: vi.fn(), myTeam: 'alpha' });
    const btnFaceEnemy = map.get('btn-face-enemy');

    const myShip = {
      id: 'alpha',
      team: 'alpha',
      pos: { x: 0, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      angle: 0,
      omega: 0,
      hullHp: 1000,
      sensorsOnline: true,
      targetAvailable: true,
      inNebula: false,
      weapons: { stabilizerHealth: 100 },
    };
    const enemy1 = { id: 'omega_1', team: 'omega', alliance: 'omega', pos: { x: 400, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, hullHp: 1000, maxHullHp: 1000, inNebula: false };
    const enemy2 = { id: 'omega_2', team: 'omega', alliance: 'omega', pos: { x: 0, y: 900, z: 0 }, vel: { x: 0, y: 0, z: 0 }, hullHp: 1000, maxHullHp: 1000, inNebula: true };

    wc.latestSnapshot = { state: 'playing', ships: { alpha: myShip, omega_1: enemy1, omega_2: enemy2 } };
    // Enemy inside nebula stays hidden even when another enemy outside sets targetAvailable === true
    expect(wc.isEnemyVisibleForTracking(myShip, enemy1)).toBe(true);
    expect(wc.isEnemyVisibleForTracking(myShip, enemy2)).toBe(false);

    // Reveal enemy2 outside nebula, then occlude enemy1 past TARGET_OCCLUSION_LOSS_SEC
    enemy2.inNebula = false;
    wc.updateHUD(myShip, enemy1);
    expect(wc.toggleFaceEnemy(myShip, enemy1)).toBe(true);
    expect(wc._focusedEnemyId).toBe('omega_1');

    if (!wc._occlusionTimers) wc._occlusionTimers = new Map();
    wc._occlusionTimers.set('enemy:omega_1', TARGET_OCCLUSION_LOSS_SEC + 0.5);
    expect(wc._isEnemyLockLost(myShip, enemy1)).toBe(true);
    expect(wc._isEnemyLockLost(myShip, enemy2)).toBe(false);

    // updateGunnerView advances automatically to unlocked omega_2
    wc.updateGunnerView(1 / 60, myShip);
    expect(wc.viewAutoMode).toBe('face_enemy');
    expect(wc._focusedEnemyId).toBe('omega_2');
    expect(btnFaceEnemy.textContent).toBe('FACE NEXT ENEMY (E)');

    // Toggling Face Enemy prefers unlocked enemy2 when enemy1 is occluded
    wc.viewAutoMode = null;
    wc._clearFaceEnemyFocus();
    expect(wc.toggleFaceEnemy(myShip)).toBe(true);
    expect(wc._focusedEnemyId).toBe('omega_2');

    // Occluding omega_2 as well clears Face Enemy mode cleanly
    wc._occlusionTimers.set('enemy:omega_2', TARGET_OCCLUSION_LOSS_SEC + 0.5);
    wc.updateHUD(myShip, enemy2);
    expect(wc.viewAutoMode).toBeNull();
    expect(wc._focusedEnemyId).toBeNull();

    wc.destroy();
  });
});

describe('5. Railgun order discharges stored charge when the target leaves range', () => {
  it('frigate: a full charge is dumped when the target moves beyond 4500m (no slug fired)', () => {
    const room = makeRoom('frigate', 'frigate');
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    alpha.body.pos = { x: -1000, y: 0, z: 0 };
    omega.body.pos = { x: 1000, y: 0, z: 0 }; // 2000m, inside the 4500m railgun range

    room.handleClientMessage('gunner_a', {
      action: 'weapons_input',
      railgunOrder: { targetType: 'enemy', targetId: 'omega' },
    });
    expect(alpha.weaponsInput.railgunOrderActive).toBe(true);
    alpha.weapons.chargeProgress = 1.0;

    omega.body.pos = { x: 5000, y: 0, z: 0 }; // 6000m, beyond 4500m
    room.step(DT);

    expect(alpha.weaponsInput.railgunOrderActive).toBe(false);
    expect(alpha.weapons.chargeProgress).toBe(0);
    expect(alpha.weapons.charging).toBe(false);
    expect(room.projectiles.some((p) => p.type === 'railgun' && p.shooterId === 'alpha')).toBe(false);
  });

  it('dreadnought: a full main-gun charge is dumped when the target moves beyond 6750m (no slug fired)', () => {
    const room = makeRoom('dreadnought', 'frigate');
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    alpha.body.pos = { x: -1000, y: 0, z: 0 };
    omega.body.pos = { x: 1000, y: 0, z: 0 }; // 2000m, inside the 6750m main-gun range

    room.handleClientMessage('gunner_a', {
      action: 'weapons_input',
      railgunOrder: { targetType: 'enemy', targetId: 'omega' },
    });
    expect(alpha.weaponsInput.railgunOrderActive).toBe(true);
    alpha.weapons.chargeProgress = 1.0;

    omega.body.pos = { x: 7000, y: 0, z: 0 }; // 8000m, beyond 6750m
    room.step(DT);

    expect(alpha.weaponsInput.railgunOrderActive).toBe(false);
    expect(alpha.weapons.chargeProgress).toBe(0);
    expect(alpha.weapons.charging).toBe(false);
    expect(room.projectiles.some((p) => p.type === 'railgun' && p.shooterId === 'alpha')).toBe(false);
  });

  it('a manual cancel (railgunOrder: null) keeps a full charge', () => {
    const room = makeRoom('frigate', 'frigate');
    const alpha = room.ships.alpha;
    const omega = room.ships.omega;
    alpha.body.pos = { x: -1000, y: 0, z: 0 };
    omega.body.pos = { x: 1000, y: 0, z: 0 };

    room.handleClientMessage('gunner_a', {
      action: 'weapons_input',
      railgunOrder: { targetType: 'enemy', targetId: 'omega' },
    });
    alpha.weapons.chargeProgress = 1.0;

    room.handleClientMessage('gunner_a', { action: 'weapons_input', railgunOrder: null });
    expect(alpha.weaponsInput.railgunOrderActive).toBe(false);
    expect(alpha.weapons.chargeProgress).toBe(1);
  });
});
