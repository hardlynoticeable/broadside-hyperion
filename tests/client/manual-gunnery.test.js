import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  applyStickResponse,
  aimToDir,
  dirToAim,
  stepCrosshairAim,
  getBowSternDirs,
  projectViewDirToScreen,
  clampMarkerToEdge,
  resolveMarkerOnScreen,
  getLaserBearing,
  getBearingLightState,
  isTargetingUnavailable,
  MANUAL_YAW_RATE,
  MANUAL_PITCH_RATE,
  MANUAL_MAX_PITCH_RAD,
  MANUAL_AIM_HEARTBEAT_SEC,
} from '../../public/js/manual-gunnery.js';
import { WeaponsController, computeGunneryMarkers, drawGunneryMarkers } from '../../public/js/controls-weapons.js';

const POSE0 = { angle: 0, pitch: 0, rollAngle: 0 };

describe('manual-gunnery pure helpers', () => {
  it('thumbstick: 0.12 deadzone, 1.5 power curve, direction preserved', () => {
    expect(applyStickResponse(0.1, 0)).toEqual({ x: 0, y: 0 });
    expect(applyStickResponse(0.12, 0)).toEqual({ x: 0, y: 0 });
    const full = applyStickResponse(1, 0);
    expect(full.x).toBeCloseTo(1, 9);
    const mid = applyStickResponse(0.56, 0);
    expect(mid.x).toBeCloseTo(Math.pow((0.56 - 0.12) / 0.88, 1.5), 9);
    const diag = applyStickResponse(0.5, 0.5);
    expect(Math.atan2(diag.y, diag.x)).toBeCloseTo(Math.PI / 4, 9);
    expect(applyStickResponse(3, 0).x).toBeCloseTo(1, 9);
  });

  it('aim <-> direction helpers round-trip', () => {
    for (const [yaw, pitch] of [[0, 0], [1.2, 0.5], [-2.5, -0.9], [3.0, 1.2]]) {
      const back = dirToAim(aimToDir(yaw, pitch));
      expect(back.yaw).toBeCloseTo(yaw, 9);
      expect(back.pitch).toBeCloseTo(pitch, 9);
    }
    expect(dirToAim({ x: 0, y: 0, z: 0 })).toEqual({ yaw: 0, pitch: 0 });
  });

  it('crosshair stepping: rates, zoom division, wrapping and the 80 degree pitch clamp', () => {
    const a = stepCrosshairAim({ yaw: 0, pitch: 0 }, { x: 1, y: 0 }, 1, 0.1);
    expect(a.yaw).toBeCloseTo(MANUAL_YAW_RATE * 0.1, 9);
    const z = stepCrosshairAim({ yaw: 0, pitch: 0 }, { x: 1, y: 0 }, 2, 0.1);
    expect(z.yaw).toBeCloseTo((MANUAL_YAW_RATE * 0.1) / 2, 9);
    const up = stepCrosshairAim({ yaw: 0, pitch: 0 }, { x: 0, y: -1 }, 1, 0.1);
    expect(up.pitch).toBeCloseTo(MANUAL_PITCH_RATE * 0.1, 9);
    let aim = { yaw: 0, pitch: 0 };
    for (let i = 0; i < 100; i++) aim = stepCrosshairAim(aim, { x: 0, y: -1 }, 1, 0.1);
    expect(aim.pitch).toBeCloseTo(MANUAL_MAX_PITCH_RAD, 9);
    const wrap = stepCrosshairAim({ yaw: 3.1, pitch: 0 }, { x: 1, y: 0 }, 1, 0.1);
    expect(wrap.yaw).toBeLessThan(0);
  });

  it('prow and stern directions follow the ship pose', () => {
    const d0 = getBowSternDirs(POSE0);
    expect(d0.prow).toEqual({ x: 1, y: 0, z: 0 });
    expect(d0.stern.x).toBeCloseTo(-1, 9);
    const north = getBowSternDirs({ angle: Math.PI / 2, pitch: 0, rollAngle: 0 });
    expect(north.prow.y).toBeCloseTo(1, 9);
    expect(north.stern.y).toBeCloseTo(-1, 9);
    const up = getBowSternDirs({ angle: 0, pitch: Math.PI / 4, rollAngle: 0.7 });
    expect(up.prow.z).toBeCloseTo(Math.SQRT1_2, 9);
  });

  it('view-space projection: centre, off-frustum and behind-camera edge clamping', () => {
    const c = projectViewDirToScreen({ x: 0, y: 0, z: -1 }, 60, 1280, 720);
    expect(c.screenX).toBeCloseTo(640, 6);
    expect(c.screenY).toBeCloseTo(360, 6);
    expect(c.inFrustum).toBe(true);
    const far = projectViewDirToScreen({ x: 3, y: 0, z: -1 }, 60, 1280, 720);
    expect(far.inFrustum).toBe(false);
    const behind = projectViewDirToScreen({ x: 0.4, y: 0, z: 1 }, 60, 1280, 720);
    expect(behind.behind).toBe(true);
    const m = resolveMarkerOnScreen({ x: 0.4, y: 0, z: 1 }, 60, 1280, 720);
    expect(m.onScreen).toBe(false);
    expect(m.clamped).toBe(true);
    expect(m.x).toBeGreaterThan(1200);
    expect(m.angle).toBeCloseTo(0, 6);
    // Dead astern points the arrow down.
    const astern = resolveMarkerOnScreen({ x: 0, y: 0, z: 1 }, 60, 1280, 720);
    expect(astern.y).toBeGreaterThan(680);
    expect(astern.angle).toBeCloseTo(Math.PI / 2, 6);
    const inside = clampMarkerToEdge(640, 360, 1280, 720);
    expect(inside.clamped).toBe(false);
  });

  it('frigate bearing: dorsal/ventral turrets forward, broadside turret to its own side only', () => {
    const ahead = getLaserBearing('frigate', POSE0, { x: 1, y: 0, z: 0 });
    expect(ahead.total).toBe(4);
    expect(ahead.units.filter((u) => u.inArc).map((u) => u.id).sort()).toEqual(['laser_fwd_dorsal', 'laser_fwd_ventral']);
    expect(getLaserBearing('frigate', POSE0, { x: -1, y: 0, z: 0 }).bearing).toBe(0);
    const port = getLaserBearing('frigate', POSE0, { x: 0, y: -1, z: 0 });
    expect(port.units.find((u) => u.id === 'laser_broadside_port').inArc).toBe(true);
    expect(port.units.find((u) => u.id === 'laser_broadside_stbd').inArc).toBe(false);
  });

  it('dreadnought bearing: dorsal turrets only, nothing below the keel or level', () => {
    const up = getLaserBearing('dreadnought', POSE0, { x: 0, y: 0, z: 1 });
    expect(up.total).toBe(5);
    expect(up.bearing).toBe(5);
    expect(getLaserBearing('dreadnought', POSE0, { x: 0, y: 0, z: -1 }).bearing).toBe(0);
    expect(getLaserBearing('dreadnought', POSE0, { x: 0.2, y: 0.1, z: -0.97 }).bearing).toBe(0);
    // A rolled-over ship (inverted) presents its dorsal deck to -Z: below the keel becomes overhead.
    const inverted = getLaserBearing('dreadnought', { angle: 0, pitch: 0, rollAngle: Math.PI }, { x: 0, y: 0, z: -1 });
    expect(inverted.bearing).toBe(5);
  });

  it('battlestar bearing: five battery groups, broadside vs straight ahead', () => {
    const ahead = getLaserBearing('battlestar', POSE0, { x: 1, y: 0, z: 0 });
    expect(ahead.total).toBe(5);
    expect(ahead.units.filter((u) => u.inArc).map((u) => u.id)).toEqual(['weapons_laser_fore']);
    const port = getLaserBearing('battlestar', POSE0, { x: 0, y: -1, z: 0 });
    expect(port.units.filter((u) => u.inArc).map((u) => u.id).sort())
      .toEqual(['weapons_laser_port_aft', 'weapons_laser_port_fwd']);
    const stbd = getLaserBearing('battlestar', POSE0, { x: 0, y: 1, z: 0 });
    expect(stbd.units.filter((u) => u.inArc).map((u) => u.id).sort())
      .toEqual(['weapons_laser_stbd_aft', 'weapons_laser_stbd_fwd']);
  });

  it('corvette has no laser units', () => {
    const b = getLaserBearing('corvette', POSE0, { x: 1, y: 0, z: 0 });
    expect(b).toMatchObject({ total: 0, bearing: 0, ready: 0, units: [] });
  });

  it('readiness merges live turret state: lit, dim (bears but not ready) and off', () => {
    const states = [
      { id: 'laser_f1', powered: false },
      { id: 'laser_f2', disabled: true },
      { id: 'laser_f3', failed: true },
      { id: 'laser_a1', health: 0 },
    ];
    const b = getLaserBearing('dreadnought', POSE0, { x: 0, y: 0, z: 1 }, states);
    expect(b.bearing).toBe(5);
    expect(b.ready).toBe(1); // only laser_a2 is untouched
    expect(getBearingLightState(b.units.find((u) => u.id === 'laser_a2'))).toBe('lit');
    expect(getBearingLightState(b.units.find((u) => u.id === 'laser_f1'))).toBe('dim');
    const none = getLaserBearing('dreadnought', POSE0, { x: 1, y: 0, z: 0 }, states);
    expect(getBearingLightState(none.units[0])).toBe('off');
  });

  it('a battery group stays ready while any bearing member is ready', () => {
    const states = [{ id: 'laser_pf_1', powered: false }];
    const b = getLaserBearing('battlestar', POSE0, { x: 0, y: -1, z: 0 }, states);
    expect(b.units.find((u) => u.id === 'weapons_laser_port_fwd').ready).toBe(true);
  });

  it('isTargetingUnavailable is true only for offline sensors (extension point)', () => {
    expect(isTargetingUnavailable(null)).toBe(false);
    expect(isTargetingUnavailable({ sensorsOnline: true })).toBe(false);
    expect(isTargetingUnavailable({})).toBe(false);
    expect(isTargetingUnavailable({ sensorsOnline: false })).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Controller harness
// ---------------------------------------------------------------------------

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

function mockEl(tag = 'div', id = '') {
  const classes = new Set();
  const attrs = {};
  const styleProps = new Map();
  const children = [];
  const el = {
    tagName: tag.toUpperCase(),
    id,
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
    setAttribute: (k, v) => { attrs[k] = String(v); },
    getAttribute: (k) => attrs[k],
    appendChild(c) { children.push(c); return c; },
    removeChild(c) { const i = children.indexOf(c); if (i >= 0) children.splice(i, 1); return c; },
    get firstChild() { return children[0] || null; },
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    blur: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
  };
  return el;
}

function makeShip(over = {}) {
  return {
    id: 'alpha',
    team: 'alpha',
    hullClass: 'frigate',
    angle: 0,
    pitch: 0,
    rollAngle: 0,
    pos: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    hullHp: 1000,
    sensorsOnline: true,
    targetAvailable: true,
    weaponsOnline: true,
    externalViewsOnline: true,
    powerMap: { weapons_laser: 1, weapons_railgun: 1, weapons_torpedo: 1, weapons_flak: 1 },
    weapons: {
      laserHardware: { health: 100 },
      railgunHardware: { health: 100 },
      torpedoHardware: { health: 100 },
      flakHardware: { health: 100 },
      magazine: 6,
      maxMagazine: 8,
      flakCooldown: 0,
      torpedoCooldown: 0,
      chargeProgress: 0,
      railgunCooldown: 0,
      turrets: [
        { id: 'laser_fwd_dorsal', systemKey: 'weapons_laser', powered: true, health: 100 },
        { id: 'laser_fwd_ventral', systemKey: 'weapons_laser', powered: true, health: 100 },
        { id: 'laser_broadside_port', systemKey: 'weapons_laser', powered: true, health: 100 },
        { id: 'laser_broadside_stbd', systemKey: 'weapons_laser', powered: true, health: 100 },
      ],
    },
    ...over,
  };
}

function makeSnap(shipOver = {}) {
  const enemy = makeShip({ id: 'omega', team: 'omega', hullClass: 'corvette', pos: { x: 900, y: 100, z: 0 }, weapons: {} });
  return { state: 'playing', replayActive: false, events: [], ships: { alpha: makeShip(shipOver), omega: enemy } };
}

function createHarness(shipOver = {}) {
  const ids = [
    'space-canvas', 'weapons-target-canvas', 'weapons-target-boxes', 'weapons-active-orders',
    'active-orders-list', 'console-weapons', 'weapons-manual-deck', 'btn-gunnery-manual',
    'railgun-barrel-reticle', 'railgun-reticle-status', 'weapons-manual-bearing',
    'weapons-manual-bearing-count', 'weapons-manual-laser-group', 'btn-manual-railgun',
    'btn-manual-torpedo', 'btn-manual-flak', 'btn-manual-fire-lasers',
  ];
  const map = new Map(ids.map((id) => [id, mockEl('div', id)]));
  map.get('console-weapons').classList.add('active');
  map.get('weapons-manual-deck').classList.add('hidden');
  const ctx = {
    clearRect: vi.fn(), setTransform: vi.fn(), save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(),
    closePath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), arc: vi.fn(), stroke: vi.fn(), fill: vi.fn(),
    fillRect: vi.fn(), strokeText: vi.fn(), fillText: vi.fn(), setLineDash: vi.fn(),
  };
  const canvas = map.get('weapons-target-canvas');
  canvas.width = 1280;
  canvas.height = 720;
  canvas.getContext = () => ctx;
  globalThis.document = {
    activeElement: null,
    hidden: false,
    getElementById: (id) => map.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => mockEl(tag),
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.window = { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };

  // Camera looks along world +X (three frame), vertical fov 60.
  const renderer = {
    width: 1280,
    height: 720,
    projectWorldToScreen: vi.fn((pos) => ({
      visible: true,
      inFrustum: true,
      screenX: 640 + (pos.y || 0) * 0.6,
      screenY: 360 + (pos.z || 0) * 0.6,
      screenRadius: 24,
      depth: Math.hypot(pos.x, pos.y, pos.z || 0),
    })),
    getCameraViewDirection: vi.fn((d) => ({ x: d.y, y: d.z, z: -d.x, fov: 60, aspect: 1280 / 720 })),
  };
  const sent = [];
  const wc = new WeaponsController({ send: (m) => sent.push(m), renderer, myTeam: 'alpha' });
  const snap = makeSnap(shipOver);
  wc.latestSnapshot = snap;
  wc.updateHUD(snap.ships.alpha, snap.ships.omega);
  return { wc, sent, ctx, map, snap, renderer };
}

const key = (code, extra = {}) => ({ code, preventDefault() {}, ...extra });

describe('Manual mode toggle', () => {
  it('entering cancels orders, clears targeting, shows the deck and starts on the look direction', () => {
    const { wc, sent, map, snap } = createHarness();
    wc.updateTargetingOverlay(0.5, snap);
    expect(wc.trackedTargets.size).toBeGreaterThan(0);
    wc.desiredLookOffset = 0.5;
    wc.updateGunnerView(0.016, snap.ships.alpha, snap.ships.omega);
    sent.length = 0;

    wc.toggleManualMode();
    expect(wc.manualMode).toBe(true);
    expect(wc.trackedTargets.size).toBe(0);
    expect(wc.openTargetBoxes.size).toBe(0);
    expect(sent.some((m) => m.laserOrder === null && m.fireLaser === false)).toBe(true);
    expect(map.get('console-weapons').classList.contains('manual-mode')).toBe(true);
    expect(map.get('weapons-manual-deck').classList.contains('hidden')).toBe(false);
    expect(map.get('btn-gunnery-manual').getAttribute('aria-pressed')).toBe('true');
    expect(wc.getManualAim().yaw).toBeCloseTo(wc.getGunnerWorldAngle(snap.ships.alpha), 6);

    // The targeting pass stays suppressed every frame while manual.
    wc.updateTargetingOverlay(0.5, snap);
    expect(wc.trackedTargets.size).toBe(0);
  });

  it('exiting stops the lasers, keeps a railgun charge and reacquires pentagons from scratch', () => {
    const { wc, sent, map, snap } = createHarness();
    wc.setManualMode(true);
    wc.isChargingRailgun = true;
    sent.length = 0;
    wc.setManualMode(false);
    expect(wc.manualMode).toBe(false);
    expect(sent.some((m) => m.fireLaser === false)).toBe(true);
    expect(sent.some((m) => m.stopRailgunCharge === true)).toBe(false);
    expect(wc.isChargingRailgun).toBe(true);
    expect(map.get('weapons-manual-deck').classList.contains('hidden')).toBe(true);
    expect(map.get('btn-gunnery-manual').getAttribute('aria-pressed')).toBe('false');
    wc.updateTargetingOverlay(0.05, snap);
    expect(wc.trackedTargets.size).toBeGreaterThan(0);
    const t = [...wc.trackedTargets.values()][0];
    expect(t.acquired).toBe(false);
  });

  it('canvas taps place the crosshair instead of hit-testing targets', () => {
    const { wc, sent, snap } = createHarness();
    wc.updateTargetingOverlay(1.0, snap);
    const tracked = [...wc.trackedTargets.values()][0];
    wc.setManualMode(true);
    sent.length = 0;
    const selectSpy = vi.spyOn(wc, 'selectTarget');
    wc.handleCanvasTap(tracked.screenX, tracked.screenY);
    expect(selectSpy).not.toHaveBeenCalled();
    expect(wc.openTargetBoxes.size).toBe(0);
    const aimMsg = sent.find((m) => m.aimAngle !== undefined);
    expect(aimMsg).toBeTruthy();
    expect(wc.getManualAim().yaw).toBeCloseTo(aimMsg.aimAngle, 9);
  });

  it('keeps manual mode across station deactivation but stops firing', () => {
    const { wc, sent } = createHarness();
    wc.setManualMode(true);
    wc.setLaserFiring(true);
    expect(wc.isFiringLaser).toBe(true);
    sent.length = 0;
    wc.setActive(false);
    expect(wc.manualMode).toBe(true);
    expect(wc.isFiringLaser).toBe(false);
    expect(sent.some((m) => m.fireLaser === false)).toBe(true);
  });

  it('MANUAL flashes while targeting is unavailable and never switches automatically', () => {
    const { wc, map, snap } = createHarness();
    const btn = map.get('btn-gunnery-manual');
    const ship = { ...snap.ships.alpha, sensorsOnline: false };
    wc.updateHUD(ship, snap.ships.omega);
    expect(btn.classList.contains('alert-flash-yellow')).toBe(true);
    expect(wc.manualMode).toBe(false);
    wc.updateHUD(snap.ships.alpha, snap.ships.omega);
    expect(btn.classList.contains('alert-flash-yellow')).toBe(false);
    wc.setManualMode(true);
    wc.updateHUD(ship, snap.ships.omega);
    expect(btn.classList.contains('alert-flash-yellow')).toBe(false);
    wc.setManualMode(false);
    wc.updateHUD(snap.ships.alpha, snap.ships.omega);
    expect(wc.manualMode).toBe(false);
  });
});

describe('Manual aim heartbeat and keyboard', () => {
  it('sends the aim at least every 0.25 s even when idle, so turrets keep holding the crosshair', () => {
    const { wc, sent } = createHarness();
    wc.setManualMode(true);
    sent.length = 0;
    wc.stepManual(0.016); // initial send
    expect(sent.filter((m) => m.aimAngle !== undefined)).toHaveLength(1);
    sent.length = 0;
    let t = 0;
    while (t < 1.0) { wc.stepManual(0.05); t += 0.05; }
    const n = sent.filter((m) => m.aimAngle !== undefined).length;
    expect(n).toBeGreaterThanOrEqual(3);
    expect(n).toBeLessThanOrEqual(5);
    expect(MANUAL_AIM_HEARTBEAT_SEC).toBe(0.25);
  });

  it('I/J/K/L move the crosshair and send changes promptly', () => {
    const { wc, sent } = createHarness();
    wc.setManualMode(true);
    wc.stepManual(0.016);
    const before = wc.getManualAim();
    sent.length = 0;
    wc.handleKeyDown(key('KeyL'));
    wc.handleKeyDown(key('KeyI'));
    for (let i = 0; i < 10; i++) wc.stepManual(0.05);
    wc.handleKeyUp(key('KeyL'));
    wc.handleKeyUp(key('KeyI'));
    const after = wc.getManualAim();
    expect(after.yaw).toBeGreaterThan(before.yaw);
    expect(after.pitch).toBeGreaterThan(before.pitch);
    expect(sent.filter((m) => m.aimAngle !== undefined).length).toBeGreaterThanOrEqual(10);
    const frozen = wc.getManualAim();
    wc.stepManual(0.05);
    expect(wc.getManualAim()).toEqual(frozen);
    wc.handleKeyDown(key('KeyJ'));
    wc.handleKeyDown(key('KeyK'));
    wc.stepManual(0.05);
    expect(wc.getManualAim().yaw).toBeLessThan(frozen.yaw);
    expect(wc.getManualAim().pitch).toBeLessThan(frozen.pitch);
  });

  it('M toggles both ways; Space holds the lasers on the crosshair', () => {
    const { wc, sent } = createHarness();
    wc.handleKeyDown(key('KeyM'));
    expect(wc.manualMode).toBe(true);
    sent.length = 0;
    wc.handleKeyDown(key('Space'));
    const fire = sent.find((m) => m.fireLaser === true);
    expect(fire).toBeTruthy();
    expect(fire.aimAngle).toBeCloseTo(wc.getManualAim().yaw, 9);
    wc.handleKeyUp(key('Space'));
    expect(sent.some((m) => m.fireLaser === false)).toBe(true);
    wc.handleKeyDown(key('KeyM'));
    expect(wc.manualMode).toBe(false);
  });

  it('stick input goes through the deadzone: a 10 percent deflection does not move the aim', () => {
    const { wc } = createHarness();
    wc.setManualMode(true);
    wc.stepManual(0.016);
    const m = wc._m();
    m.stickRaw = { x: 0.1, y: 0 };
    const before = wc.getManualAim();
    wc.stepManual(0.1);
    expect(wc.getManualAim()).toEqual(before);
    m.stickRaw = { x: 1, y: 0 };
    wc.stepManual(0.1);
    expect(wc.getManualAim().yaw).toBeGreaterThan(before.yaw);
  });
});

describe('Manual weapons', () => {
  it('railgun: first tap charges + requests bow align, taps while charging do nothing, tap when charged fires on boresight', () => {
    const { wc, sent, snap } = createHarness();
    wc.setManualMode(true);
    sent.length = 0;
    wc.handleKeyDown(key('KeyR'));
    wc.handleKeyUp(key('KeyR'));
    expect(sent.some((m) => m.startRailgunCharge === true)).toBe(true);
    expect(sent.some((m) => m.requestBowAlign === true)).toBe(true);

    // Charging, not full: tap does nothing.
    const charging = { ...snap.ships.alpha, weapons: { ...snap.ships.alpha.weapons, chargeProgress: 0.4, charging: true } };
    wc.updateHUD(charging, snap.ships.omega);
    sent.length = 0;
    wc.handleKeyDown(key('KeyR'));
    wc.handleKeyUp(key('KeyR'));
    expect(sent).toHaveLength(0);

    // Full: next tap releases along the bow.
    const full = { ...snap.ships.alpha, weapons: { ...snap.ships.alpha.weapons, chargeProgress: 1.0, charging: false } };
    wc.updateHUD(full, snap.ships.omega);
    wc.handleKeyDown(key('KeyR'));
    wc.handleKeyUp(key('KeyR'));
    const rel = sent.find((m) => m.releaseRailgun === true);
    expect(rel).toBeTruthy();
    expect(rel.boresight).toBe(true);
  });

  it('railgun: Shift maps to the same two-tap flow in manual', () => {
    const { wc, sent } = createHarness();
    wc.setManualMode(true);
    sent.length = 0;
    wc.handleKeyDown(key('ShiftLeft'));
    wc.handleKeyUp(key('ShiftLeft'));
    expect(sent.some((m) => m.startRailgunCharge === true)).toBe(true);
  });

  it('railgun: a long press cancels the charge and the release afterwards does nothing', () => {
    const { wc, sent, snap } = createHarness();
    wc.setManualMode(true);
    const charging = { ...snap.ships.alpha, weapons: { ...snap.ships.alpha.weapons, chargeProgress: 0.4, charging: true } };
    wc.updateHUD(charging, snap.ships.omega);
    sent.length = 0;
    wc.handleKeyDown(key('KeyR'));
    wc.stepManual(0.3);
    expect(sent.some((m) => m.stopRailgunCharge === true)).toBe(false);
    wc.stepManual(0.4);
    expect(sent.filter((m) => m.stopRailgunCharge === true)).toHaveLength(1);
    sent.length = 0;
    wc.handleKeyUp(key('KeyR'));
    expect(sent).toHaveLength(0);
    expect(wc.isChargingRailgun).toBe(false);
  });

  it('torpedo sends a dumbfire launch even when the aim is outside the tube cone', () => {
    const { wc, sent } = createHarness();
    wc.setManualMode(true);
    wc.aimAngle = 2.5; // far off the bow cone
    sent.length = 0;
    wc.handleKeyDown(key('KeyT'));
    const m = sent.find((x) => x.launchTorpedo === true);
    expect(m).toMatchObject({ type: 'weapons_input', launchTorpedo: true, dumbfire: true });
    expect(m.targetId).toBeUndefined();
    expect(m.targetType).toBeUndefined();
  });

  it('torpedo is blocked with an empty magazine or an active cooldown', () => {
    const { wc, sent, snap } = createHarness();
    wc.setManualMode(true);
    wc.updateHUD({ ...snap.ships.alpha, weapons: { ...snap.ships.alpha.weapons, magazine: 0 } }, snap.ships.omega);
    sent.length = 0;
    expect(wc.manualLaunchTorpedo()).toBe(false);
    wc.updateHUD({ ...snap.ships.alpha, weapons: { ...snap.ships.alpha.weapons, torpedoCooldown: 3 } }, snap.ships.omega);
    expect(wc.manualLaunchTorpedo()).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it('flak fires untargeted', () => {
    const { wc, sent } = createHarness();
    wc.setManualMode(true);
    sent.length = 0;
    wc.handleKeyDown(key('KeyX'));
    expect(sent).toContainEqual({ type: 'weapons_input', fireFlak: true });
  });

  it('in auto mode T and X keep their existing meaning (no dumbfire)', () => {
    const { wc, sent } = createHarness();
    wc.handleKeyDown(key('KeyT'));
    const m = sent.find((x) => x.launchTorpedo === true);
    expect(m).toBeTruthy();
    expect(m.dumbfire).toBeUndefined();
  });

  it('deck hides the laser group on the corvette and the railgun button on the battlestar', () => {
    const corv = createHarness({ hullClass: 'corvette', weapons: { ...makeShip().weapons, hasLasers: false, turrets: undefined } });
    corv.wc.setManualMode(true);
    corv.wc.updateHUD(corv.snap.ships.alpha, corv.snap.ships.omega);
    expect(corv.map.get('weapons-manual-laser-group').classList.contains('hidden')).toBe(true);

    const bsg = createHarness({ hullClass: 'battlestar', weapons: { ...makeShip().weapons, hasRailgun: false, turrets: [] } });
    bsg.wc.setManualMode(true);
    bsg.wc.updateHUD(bsg.snap.ships.alpha, bsg.snap.ships.omega);
    expect(bsg.map.get('btn-manual-railgun').classList.contains('hidden')).toBe(true);
  });

  it('updates manual torpedo cooldown (--btn-progress, is-reloading, countdown/READY), laser is-overheating, and railgun charging timer', () => {
    const { wc, map, snap } = createHarness();
    wc.setManualMode(true);

    const torpBtn = map.get('btn-manual-torpedo');
    const fireBtn = map.get('btn-manual-fire-lasers');
    const railBtn = map.get('btn-manual-railgun');

    // 1. Torpedo reloading vs ready
    wc.updateHUD({
      ...snap.ships.alpha,
      weapons: { ...snap.ships.alpha.weapons, torpedoCooldown: 1.5, torpedoMaxCooldown: 3.0 },
    }, snap.ships.omega);
    expect(torpBtn.classList.contains('is-reloading')).toBe(true);
    expect(torpBtn.style.getPropertyValue('--btn-progress')).toBe('0.5');
    expect(torpBtn.textContent).toBe('1.5s [T]');
    expect(torpBtn.disabled).toBe(true);

    wc.updateHUD({
      ...snap.ships.alpha,
      weapons: { ...snap.ships.alpha.weapons, torpedoCooldown: 0, torpedoMaxCooldown: 3.0 },
    }, snap.ships.omega);
    expect(torpBtn.classList.contains('is-reloading')).toBe(false);
    expect(torpBtn.style.getPropertyValue('--btn-progress')).toBe('1');
    expect(torpBtn.textContent).toBe('TORPEDO [T]');
    expect(torpBtn.disabled).toBe(false);

    // 2. Laser overheating (laserHeat >= 80 or overheated)
    wc.updateHUD({
      ...snap.ships.alpha,
      weapons: { ...snap.ships.alpha.weapons, laserHeat: 79, maxLaserHeat: 100, overheated: false },
    }, snap.ships.omega);
    expect(fireBtn.classList.contains('is-overheating')).toBe(false);

    wc.updateHUD({
      ...snap.ships.alpha,
      weapons: { ...snap.ships.alpha.weapons, laserHeat: 80, maxLaserHeat: 100, overheated: false },
    }, snap.ships.omega);
    expect(fireBtn.classList.contains('is-overheating')).toBe(true);

    wc.updateHUD({
      ...snap.ships.alpha,
      weapons: { ...snap.ships.alpha.weapons, laserHeat: 10, maxLaserHeat: 100, overheated: true },
    }, snap.ships.omega);
    expect(fireBtn.classList.contains('is-overheating')).toBe(true);

    // 3. Railgun charging timer (rem.toFixed(1)s + --btn-progress + is-charging)
    wc.updateHUD({
      ...snap.ships.alpha,
      weapons: { ...snap.ships.alpha.weapons, charging: true, chargeProgress: 0.4, railgunChargeTime: 2.5 },
    }, snap.ships.omega);
    expect(railBtn.classList.contains('is-charging')).toBe(true);
    expect(railBtn.style.getPropertyValue('--btn-progress')).toBe('0.4');
    expect(railBtn.textContent).toBe('1.5s [R]');

    wc.updateHUD({
      ...snap.ships.alpha,
      weapons: { ...snap.ships.alpha.weapons, charging: false, chargeProgress: 1.0, railgunChargeTime: 2.5 },
    }, snap.ships.omega);
    expect(railBtn.classList.contains('is-charging')).toBe(false);
    expect(railBtn.classList.contains('is-ready')).toBe(true);
    expect(railBtn.style.getPropertyValue('--btn-progress')).toBe('1');
    expect(railBtn.textContent).toBe('FIRE [R]');
  });
});

describe('PROW / STERN markers and laser crosshair', () => {
  const fakeRenderer = {
    getCameraViewDirection: (d) => ({ x: d.y, y: d.z, z: -d.x, fov: 60, aspect: 16 / 9 }),
  };

  it('prow is centred when the camera looks along the bow; stern is behind and edge-clamped', () => {
    const m = computeGunneryMarkers({ ship: makeShip(), renderer: fakeRenderer, width: 1280, height: 720 });
    expect(m.prow.onScreen).toBe(true);
    expect(m.prow.x).toBeCloseTo(640, 4);
    expect(m.prow.y).toBeCloseTo(360, 4);
    expect(m.stern.onScreen).toBe(false);
    expect(m.stern.clamped).toBe(true);
    expect(m.crosshair).toBeNull();
  });

  it('a ship turned north puts the prow on the right edge and the stern on the left edge', () => {
    const m = computeGunneryMarkers({ ship: makeShip({ angle: Math.PI / 2 }), renderer: fakeRenderer, width: 1280, height: 720 });
    expect(m.prow.clamped).toBe(true);
    expect(m.prow.x).toBeGreaterThan(1200);
    expect(m.stern.x).toBeLessThan(80);
  });

  it('returns null without a 3D camera (2D fallback)', () => {
    expect(computeGunneryMarkers({ ship: makeShip(), renderer: {}, width: 100, height: 100 })).toBeNull();
  });

  it('manual crosshair: green with bearing turrets, red with none, with the count', () => {
    const ahead = computeGunneryMarkers({
      ship: makeShip(), renderer: fakeRenderer, width: 1280, height: 720, manual: true, aim: { yaw: 0, pitch: 0 },
    });
    expect(ahead.crosshair.ready).toBe(2);
    expect(ahead.crosshair.total).toBe(4);
    const astern = computeGunneryMarkers({
      ship: makeShip(), renderer: fakeRenderer, width: 1280, height: 720, manual: true, aim: { yaw: Math.PI, pitch: 0 },
    });
    expect(astern.crosshair.ready).toBe(0);
    const ctx = { save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, arc() {}, stroke() {}, fill() {}, fillText: vi.fn() };
    drawGunneryMarkers(ctx, 1280, 720, ahead);
    expect(ctx.fillText.mock.calls.some((c) => c[0] === '2/4')).toBe(true);
    const colors = new Set();
    const ctx2 = { ...ctx, fillText() {}, set strokeStyle(v) { colors.add(v); }, set fillStyle(v) {} };
    drawGunneryMarkers(ctx2, 1280, 720, astern);
    expect(colors.has('#f87171')).toBe(true);
  });

  it('a corvette has no crosshair even in manual mode', () => {
    const m = computeGunneryMarkers({
      ship: makeShip({ hullClass: 'corvette', weapons: { hasLasers: false } }),
      renderer: fakeRenderer, width: 1280, height: 720, manual: true, aim: { yaw: 0, pitch: 0 },
    });
    expect(m.crosshair).toBeNull();
    expect(m.prow).toBeTruthy();
  });

  it('markers draw while the targeting overlay is cleared (manual) and the canvas is cleared each frame', () => {
    const { wc, ctx, snap } = createHarness();
    wc.setManualMode(true);
    ctx.clearRect.mockClear();
    ctx.fillText.mockClear();
    wc.renderGunneryOverlay(0.016, snap);
    const labels = ctx.fillText.mock.calls.map((c) => c[0]);
    expect(labels).toContain('PROW');
    expect(labels).toContain('STERN');
    expect(ctx.clearRect).toHaveBeenCalled();
    const clears = ctx.clearRect.mock.calls.length;
    wc.renderGunneryOverlay(0.016, snap);
    expect(ctx.clearRect.mock.calls.length).toBeGreaterThan(clears); // fresh clear every frame, no smear
  });

  it('markers also draw in auto mode on top of the pentagons, which keep working', () => {
    const { wc, ctx, snap } = createHarness();
    ctx.fillText.mockClear();
    wc.renderGunneryOverlay(0.5, snap);
    expect(wc.trackedTargets.size).toBeGreaterThan(0);
    expect(ctx.fillText.mock.calls.map((c) => c[0])).toContain('PROW');
  });

  it('markers draw even when sensors are offline (targeting overlay blocked)', () => {
    const { wc, ctx, snap } = createHarness();
    const blind = { ...snap, ships: { ...snap.ships, alpha: { ...snap.ships.alpha, sensorsOnline: false } } };
    ctx.fillText.mockClear();
    wc.renderGunneryOverlay(0.016, blind);
    expect(wc.trackedTargets.size).toBe(0);
    expect(ctx.fillText.mock.calls.map((c) => c[0])).toContain('PROW');
  });

  it('not drawn and fully cleared when the view is not live (replay, gameover, views offline)', () => {
    for (const mutate of [
      (s) => ({ ...s, replayActive: true }),
      (s) => ({ ...s, state: 'gameover' }),
      (s) => ({ ...s, ships: { ...s.ships, alpha: { ...s.ships.alpha, externalViewsOnline: false } } }),
    ]) {
      const { wc, ctx, snap } = createHarness();
      wc.renderGunneryOverlay(0.016, snap);
      expect(wc._markersDrawn).toBe(true);
      ctx.fillText.mockClear();
      ctx.clearRect.mockClear();
      wc.renderGunneryOverlay(0.016, mutate(snap));
      expect(ctx.fillText).not.toHaveBeenCalled();
      expect(ctx.clearRect).toHaveBeenCalled();
      expect(wc._markersDrawn).toBe(false);
    }
  });

  it('clearTargetingOverlay wipes markers once, then stays idempotent', () => {
    const { wc, ctx, snap } = createHarness();
    wc.renderGunneryOverlay(0.016, snap);
    ctx.clearRect.mockClear();
    wc.clearTargetingOverlay();
    expect(ctx.clearRect).toHaveBeenCalledTimes(1);
    wc.clearTargetingOverlay();
    expect(ctx.clearRect).toHaveBeenCalledTimes(1);
  });

  it('the railgun status tag sits under the prow marker, or falls back to a fixed tag', () => {
    const { wc, map, snap } = createHarness();
    wc.renderGunneryOverlay(0.016, snap);
    const tag = map.get('railgun-barrel-reticle');
    expect(tag.classList.contains('fixed-tag')).toBe(false);
    expect(tag.style.transform).toContain('translate3d(640px');
    const north = { ...snap, ships: { ...snap.ships, alpha: { ...snap.ships.alpha, angle: Math.PI / 2 } } };
    wc.renderGunneryOverlay(0.016, north);
    expect(tag.classList.contains('fixed-tag')).toBe(true);
    expect(tag.style.transform).toBe('');
    // The status element itself is untouched by marker placement.
    expect(map.get('railgun-reticle-status')).toBeTruthy();
  });

  it('bearing lights are built for the hull and update with the crosshair', () => {
    const { wc, map, snap } = createHarness();
    wc.setManualMode(true);
    wc.renderGunneryOverlay(0.016, snap);
    const row = map.get('weapons-manual-bearing');
    expect(row.children).toHaveLength(4);
    expect(row.children[0].className).toContain('is-lit');
    expect(map.get('weapons-manual-bearing-count').textContent).toBe('2/4');
  });
});

describe('lead reticle and wiring', () => {
  it('main.js hides the 3D lead reticle (including the server leadTarget fallback) in manual mode', async () => {
    const fs = await import('node:fs');
    const src = fs.readFileSync(new URL('../../public/js/main.js', import.meta.url), 'utf8');
    expect(src).toMatch(/manualGunnery\s*=\s*currentStation === 'weapons' && Boolean\(this\.weapons\?\.manualMode\)/);
    expect(src).toMatch(/showLeadReticle:\s*!manualGunnery &&/);
    expect(src).toContain('renderGunneryOverlay');
  });

  it('index.html: reticle crosshairs removed, status tag and manual controls present, sw precaches the module', async () => {
    const fs = await import('node:fs');
    const html = fs.readFileSync(new URL('../../public/index.html', import.meta.url), 'utf8');
    expect(html).not.toContain('gunner-aim-reticle');
    expect(html).not.toContain('barrel-cross');
    expect(html).toContain('id="railgun-reticle-status"');
    for (const id of ['btn-gunnery-manual', 'weapons-manual-deck', 'weapons-manual-stick-zone', 'btn-manual-fire-lasers',
      'btn-manual-railgun', 'btn-manual-torpedo', 'btn-manual-flak', 'weapons-manual-bearing']) {
      expect(html).toContain(`id="${id}"`);
    }
    const sw = fs.readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8');
    expect(sw).toContain("'/js/manual-gunnery.js'");
    const css = fs.readFileSync(new URL('../../public/css/style.css', import.meta.url), 'utf8');
    expect(css).not.toContain('gunner-aim-reticle');
    const manualCss = css.slice(css.indexOf('MANUAL GUNNERY (LCARS'));
    expect(manualCss).not.toMatch(/transition:\s*all/);
    // No emojis in the new UI sources.
    for (const text of [html, manualCss]) expect(text).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
  });
});


describe('manual review fixes', () => {
  function stickZone() {
    const listeners = {};
    const base = { offsetWidth: 200, getBoundingClientRect: vi.fn(() => ({ left: 100, top: 100, width: 200, height: 200 })) };
    const zone = {
      addEventListener: (t, f) => { listeners[t] = f; },
      removeEventListener() {},
      querySelector: (sel) => (sel === '.manual-stick-base' ? base : null),
      setPointerCapture: vi.fn(),
      releasePointerCapture: vi.fn(),
    };
    return { zone, listeners, base };
  }
  const ptr = (id, x, y) => ({ pointerId: id, clientX: x, clientY: y, preventDefault() {}, stopPropagation() {} });

  it('the stick measures .manual-stick-base (radius from its width, centre from its rect)', () => {
    const { wc } = createHarness();
    wc.setManualMode(true);
    const { zone, listeners, base } = stickZone();
    wc._bindManualStick(zone);
    listeners.pointerdown(ptr(1, 300, 200));
    expect(base.getBoundingClientRect).toHaveBeenCalled();
    expect(wc._m().stickRaw.x).toBeCloseTo(1, 6);
    expect(wc._m().stickRaw.y).toBeCloseTo(0, 6);
    listeners.pointermove(ptr(1, 200, 200));
    expect(wc._m().stickRaw.x).toBeCloseTo(0, 6);
  });

  it('lostpointercapture, deactivation resets, mode exit and blur free the stick pointer', () => {
    const { wc } = createHarness();
    wc.setManualMode(true);
    const { zone, listeners } = stickZone();
    wc._bindManualStick(zone);
    const grab = () => { listeners.pointerdown(ptr(7, 300, 200)); return wc._m().stick.pointerId; };

    expect(grab()).toBe(7);
    listeners.lostpointercapture({});
    expect(wc._m().stick.pointerId).toBeNull();
    expect(wc._m().stickRaw).toEqual({ x: 0, y: 0 });

    expect(grab()).toBe(7);
    wc._resetManualInputs();
    expect(wc._m().stick.pointerId).toBeNull();
    expect(zone.releasePointerCapture).toHaveBeenCalledWith(7);

    expect(grab()).toBe(7);
    wc._resetManualInputsAndStopFire();
    expect(wc._m().stick.pointerId).toBeNull();

    expect(grab()).toBe(7);
    wc.setManualMode(false);
    expect(wc._m().stick.pointerId).toBeNull();
    expect(wc._m().stickRaw).toEqual({ x: 0, y: 0 });
    wc.setManualMode(true);
    expect(grab()).toBe(7);
  });

  it('entering manual keeps an in-progress manual railgun charge', () => {
    const { wc, sent } = createHarness();
    wc.isChargingRailgun = true;
    sent.length = 0;
    wc.setManualMode(true);
    expect(sent.some((m) => m.stopRailgunCharge === true)).toBe(false);
    expect(sent.some((m) => 'railgunOrder' in m)).toBe(false);
    expect(wc.isChargingRailgun).toBe(true);
    expect(sent.some((m) => m.fireLaser === false && m.laserOrder === null)).toBe(true);
  });

  it('entering manual cancels a railgun ORDER and its charge', () => {
    const { wc, sent } = createHarness();
    wc._hasActiveOrder = (w) => w === 'railgun';
    wc.isChargingRailgun = true;
    sent.length = 0;
    wc.setManualMode(true);
    expect(sent.some((m) => m.railgunOrder === null && m.stopRailgunCharge === true)).toBe(true);
    expect(wc.isChargingRailgun).toBe(false);
  });

  it('entering manual stops a held laser (documented)', () => {
    const { wc, sent } = createHarness();
    wc.isFiringLaser = true;
    sent.length = 0;
    wc.setManualMode(true);
    expect(wc.isFiringLaser).toBe(false);
    expect(sent.some((m) => m.fireLaser === false)).toBe(true);
  });

  it('bearing ready requires weapons online and laser power', () => {
    const pose = { angle: 0, pitch: 0, rollAngle: 0 };
    const states = makeShip().weapons.turrets;
    const dir = { x: 1, y: 0, z: 0 };
    const base = getLaserBearing('frigate', pose, dir, states, {});
    expect(base.ready).toBeGreaterThan(0);
    expect(getLaserBearing('frigate', pose, dir, states, { weaponsOnline: false }).ready).toBe(0);
    expect(getLaserBearing('frigate', pose, dir, states, { powerMap: { weapons_laser: 0 } }).ready).toBe(0);
    expect(getLaserBearing('frigate', pose, dir, states, { powerMap: { weapons_laser: 0.7 } }).ready).toBe(base.ready);
    // Per-turret keys: only the powered group counts.
    const dstates = [{ id: 'laser_f1', systemKey: 'weapons_laser_f1', powered: true, health: 100 }];
    const pm = { weapons_laser_f1: 0, weapons_laser_f2: 1 };
    expect(getLaserBearing('dreadnought', pose, dir, dstates, { powerMap: pm }).ready).toBe(0);
  });

  it('the markers use the ship weaponsOnline / power for bearing', () => {
    const fakeRenderer = { getCameraViewDirection: (d) => ({ x: d.y, y: d.z, z: -d.x, fov: 60, aspect: 16 / 9 }) };
    const on = computeGunneryMarkers({ ship: makeShip(), renderer: fakeRenderer, width: 1280, height: 720, manual: true, aim: { yaw: 0, pitch: 0 } });
    const off = computeGunneryMarkers({ ship: makeShip({ weaponsOnline: false }), renderer: fakeRenderer, width: 1280, height: 720, manual: true, aim: { yaw: 0, pitch: 0 } });
    const dead = computeGunneryMarkers({ ship: makeShip({ powerMap: { weapons_laser: 0 } }), renderer: fakeRenderer, width: 1280, height: 720, manual: true, aim: { yaw: 0, pitch: 0 } });
    expect(on.bearing?.ready).toBeGreaterThan(0);
    expect(off.bearing?.ready ?? 0).toBe(0);
    expect(dead.bearing?.ready ?? 0).toBe(0);
  });

  it('Ctrl / Meta / Alt with M and the manual keys do nothing and are not prevented', () => {
    const { wc, sent } = createHarness();
    const pd = vi.fn();
    for (const mod of ['ctrlKey', 'metaKey', 'altKey']) {
      wc.handleKeyDown({ code: 'KeyM', [mod]: true, preventDefault: pd });
      expect(wc.manualMode).toBe(false);
    }
    wc.setManualMode(true);
    sent.length = 0;
    for (const code of ['KeyI', 'KeyJ', 'KeyK', 'KeyL', 'KeyR', 'KeyT', 'KeyX']) {
      expect(wc._handleManualKeyDown({ code, ctrlKey: true, preventDefault: pd })).toBe(true);
    }
    expect(pd).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
    expect(wc._m().keys?.KeyI).toBeFalsy();
  });

  it('markers draw in the lobby; replay and gameover stay cleared', () => {
    const { wc, ctx, snap } = createHarness();
    snap.state = 'lobby';
    wc.renderGunneryOverlay(0.016, snap);
    expect(ctx.fillText.mock.calls.length + ctx.stroke.mock.calls.length).toBeGreaterThan(0);
    expect(wc._isGunneryViewLive(snap, snap.ships.alpha)).toBe(true);
    snap.state = 'gameover';
    expect(wc._isGunneryViewLive(snap, snap.ships.alpha)).toBe(false);
  });

  it('toggles hidden on #btn-manual-fire-lasers and no-lasers on #weapons-manual-deck for laserless hulls', () => {
    const { wc, map, snap } = createHarness();
    wc.setManualMode(true);
    const deck = map.get('weapons-manual-deck');
    const fireBtn = map.get('btn-manual-fire-lasers');

    wc.updateHUD(snap.ships.alpha, snap.ships.omega);
    expect(deck.classList.contains('no-lasers')).toBe(false);
    expect(fireBtn.classList.contains('hidden')).toBe(false);

    const corvette = makeShip({
      hullClass: 'corvette',
      weapons: { ...snap.ships.alpha.weapons, hasLasers: false, turrets: undefined },
    });
    wc.updateHUD(corvette, snap.ships.omega);
    expect(deck.classList.contains('no-lasers')).toBe(true);
    expect(fireBtn.classList.contains('hidden')).toBe(true);
    expect(fireBtn.disabled).toBe(true);
  });
});
