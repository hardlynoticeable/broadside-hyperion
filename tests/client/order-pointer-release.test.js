import { describe, it, expect, afterEach } from 'vitest';
import { WeaponsController } from '../../public/js/controls-weapons.js';

// Regression: clicking a target box's TORPEDO button with the mouse ended the laser order.
// The window mouseup listener called handlePointerFireEnd(), which treated the order's
// isFiringLaser flag as a held trigger and sent { fireLaser: false }; the server then
// cleared laserTarget. Tracked orders must only end through CEASE FIRE / the box button.

const hadWindow = 'window' in globalThis;
const hadDocument = 'document' in globalThis;
const prevWindow = globalThis.window;
const prevDocument = globalThis.document;

afterEach(() => {
  if (hadWindow) globalThis.window = prevWindow;
  else delete globalThis.window;
  if (hadDocument) globalThis.document = prevDocument;
  else delete globalThis.document;
});

function makeShip() {
  return {
    team: 'alpha',
    pos: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    angle: 0,
    pitch: 0,
    hullHp: 1000,
    weaponsOnline: true,
    powerMap: { weapons_laser: 1, weapons_railgun: 1, weapons_torpedo: 1, weapons_flak: 1 },
    weapons: { chargeProgress: 0, magazine: 8, torpedoCooldown: 0, cooldown: 0, railgunCooldown: 0 },
  };
}

function makeController() {
  const sent = [];
  const wc = new WeaponsController({ send: (m) => sent.push(m) });
  wc.isActive = true;
  wc.myTeam = 'alpha';
  wc.latestSnapshot = { state: 'playing', replayActive: false };
  wc._lastShip = makeShip();
  const target = {
    key: 'enemy:omega',
    type: 'enemy',
    id: 'omega',
    acquired: true,
    pos: { x: 900, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    distance: 900,
  };
  return { wc, sent, target };
}

const cancelsLaser = (m) => m.fireLaser === false || m.laserOrder === null;

describe('tracked fire orders survive pointer releases', () => {
  it('P1: laser order, then torpedo, then a page mouseup keeps the laser order', () => {
    const { wc, sent, target } = makeController();
    expect(wc.orderWeaponOnTarget(target, 'laser')).toBe(true);
    expect(wc.orderWeaponOnTarget(target, 'torpedo')).toBe(true);
    const before = sent.length;
    wc.handlePointerFireEnd();
    expect(sent.slice(before).some(cancelsLaser)).toBe(false);
    expect(wc.isFiringLaser).toBe(true);
  });

  it('P2: the real window mouseup listener (click on a box button) keeps the laser order', () => {
    const winListeners = {};
    const canvas = { id: 'space-canvas', addEventListener() {}, removeEventListener() {} };
    globalThis.window = {
      addEventListener: (ev, fn) => { (winListeners[ev] ||= []).push(fn); },
      removeEventListener() {},
      devicePixelRatio: 1,
    };
    globalThis.document = {
      getElementById: (id) => (id === 'space-canvas' ? canvas : null),
      querySelectorAll: () => [],
      querySelector: () => null,
      addEventListener() {},
      removeEventListener() {},
    };
    const { wc, sent, target } = makeController();
    wc.bind();
    wc.orderWeaponOnTarget(target, 'laser');
    const before = sent.length;
    // mousedown happened on the box button (not the canvas), so there is no pointer state.
    for (const fn of winListeners.mouseup || []) fn({ button: 0, clientX: 100, clientY: 100 });
    expect(winListeners.mouseup?.length).toBeGreaterThan(0);
    expect(sent.slice(before).some(cancelsLaser)).toBe(false);
    wc.destroy();
  });

  it('P3: a page mouseup does not release a railgun that is charging for an order', () => {
    const { wc, sent, target } = makeController();
    expect(wc.orderWeaponOnTarget(target, 'railgun')).toBe(true);
    wc._lastShip.weapons.chargeProgress = 1.0;
    const before = sent.length;
    wc.handlePointerFireEnd();
    expect(sent.slice(before).some((m) => m.releaseRailgun || m.railgunOrder === null)).toBe(false);
    expect(wc.isChargingRailgun).toBe(true);
  });

  it('P4: a two-finger pinch (cancel without firing) keeps the laser order', () => {
    const { wc, sent, target } = makeController();
    wc.orderWeaponOnTarget(target, 'laser');
    const before = sent.length;
    wc._cancelPointerFireWithoutFiring();
    expect(sent.slice(before).some(cancelsLaser)).toBe(false);
  });

  it('P5: a held pointer laser (no order) still stops on release', () => {
    const { wc, sent } = makeController();
    wc.isPointerFiring = true;
    wc.isFiringLaser = true;
    wc.handlePointerFireEnd();
    expect(sent.some((m) => m.fireLaser === false)).toBe(true);
    expect(wc.isFiringLaser).toBe(false);
  });

  it('P6: CEASE FIRE and toggling the laser button still cancel the order', () => {
    const { wc, sent, target } = makeController();
    wc.orderWeaponOnTarget(target, 'laser');
    wc.orderWeaponOnTarget(target, 'laser'); // toggle off
    expect(sent.at(-1)).toMatchObject({ laserOrder: null, fireLaser: false });
    wc.orderWeaponOnTarget(target, 'laser');
    wc.cancelAllOrders();
    expect(sent.at(-1)).toMatchObject({ laserOrder: null, fireLaser: false });
  });
});
