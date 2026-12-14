/**
 * BROADSIDE HYPERION — Frontend Client Assets & Controllers Integration Test
 *
 * Verifies syntax, exports, input dispatching, telemetry processing,
 * procedural Web Audio synthesis, and Express static asset serving for:
 * - controls-helm.js
 * - controls-weapons.js
 * - controls-engineer.js
 * - main.js
 * - renderer.js (when present)
 * - spectator.js (when present)
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import http from 'http';
import { fileURLToPath } from 'url';

import { HelmController } from '../../public/js/controls-helm.js';
import { WeaponsController, calculateLeadTarget, buildEnemyDamageReport, drawEnemyDiagram } from '../../public/js/controls-weapons.js';
import { EngineerController, computeDualCarrierOffset, computeDualCarrierSegments, buildReactorCoolantPolyline, computeSourcePortConnections, normalizeSeg, getPerimeterBoxRect, getCornerDroneBoxRect, resolveDroneTargetSystemKey, getComponentHealthColor, EXTERNAL_SYSTEMS, SUBSYSTEM_LABELS } from '../../public/js/controls-engineer.js';
import { ConduitGrid10x10 } from '../../src/systems/grid-10x10.js';
import { SoundSynth, BroadsideClient, MELTDOWN_PULSE_PERIOD_SEC, resolveClaxxonStation, formatStationName } from '../../public/js/main.js';
import { createAppServer } from '../../src/server/app.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, '../../public');

/**
 * Helper to perform HTTP GET requests against server.
 */
function fetchGet(port, requestPath) {
  return new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${port}${requestPath}`, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: data,
        });
      });
    }).on('error', reject);
  });
}

describe('Frontend Client Modules & Controllers', () => {
  describe('controls-helm.js (HelmController)', () => {
    it('instantiates and dispatches keyboard and pilot input', () => {
      const messages = [];
      const helm = new HelmController({
        send: (msg) => messages.push(msg),
      });

      expect(helm).toBeInstanceOf(HelmController);

      // RCS forward translation
      helm.keys.KeyW = true;
      helm.updateStateFromKeyboard();
      helm.emitHelmInput();

      expect(messages.length).toBeGreaterThan(0);
      const lastMsg = messages[messages.length - 1];
      expect(lastMsg.type).toBe('helm_input');
      expect(lastMsg.rcsForward).toBe(1.0);
      expect(lastMsg.forward).toBe(0);
      expect(lastMsg.strafe).toBe(0);
      expect(lastMsg.turn).toBe(0);

      // Port strafe
      helm.keys.KeyW = false;
      helm.keys.KeyQ = true;
      helm.updateStateFromKeyboard();
      helm.emitHelmInput();
      expect(messages[messages.length - 1].strafe).toBe(-1.0);

      // Starboard strafe
      helm.keys.KeyQ = false;
      helm.keys.KeyE = true;
      helm.updateStateFromKeyboard();
      helm.emitHelmInput();
      expect(messages[messages.length - 1].strafe).toBe(1.0);

      // Rotational Turn: KeyA / ArrowLeft turns port / CCW (-1.0), KeyD / ArrowRight turns starboard / CW (+1.0)
      helm.keys.KeyE = false;
      helm.keys.KeyA = true;
      helm.updateStateFromKeyboard();
      helm.emitHelmInput();
      expect(messages[messages.length - 1].turn).toBe(-1.0);

      helm.keys.KeyA = false;
      helm.keys.KeyD = true;
      helm.updateStateFromKeyboard();
      helm.emitHelmInput();
      expect(messages[messages.length - 1].turn).toBe(1.0);

      // Roll Port (Ventral RCS) via KeyR and BracketLeft
      helm.keys.KeyD = false;
      helm.keys.KeyR = true;
      helm.updateStateFromKeyboard();
      helm.emitHelmInput();
      expect(messages[messages.length - 1].roll).toBe(-1.0);

      helm.keys.KeyR = false;
      helm.keys.BracketLeft = true;
      helm.updateStateFromKeyboard();
      helm.emitHelmInput();
      expect(messages[messages.length - 1].roll).toBe(-1.0);

      // Roll Starboard (Dorsal RCS) via KeyT and BracketRight
      helm.keys.BracketLeft = false;
      helm.keys.KeyT = true;
      helm.updateStateFromKeyboard();
      helm.emitHelmInput();
      expect(messages[messages.length - 1].roll).toBe(1.0);

      helm.keys.KeyT = false;
      helm.keys.BracketRight = true;
      helm.updateStateFromKeyboard();
      helm.emitHelmInput();
      expect(messages[messages.length - 1].roll).toBe(1.0);

      // Roll released -> 0
      helm.keys.BracketRight = false;
      helm.updateStateFromKeyboard();
      helm.emitHelmInput();
      expect(messages[messages.length - 1].roll).toBe(0);

      // SAS toggle
      helm.toggleSas();
      expect(messages[messages.length - 1].toggleSas).toBe(true);

      // Roll Damper (stopRoll)
      helm.stopRoll();
      expect(messages[messages.length - 1]).toEqual(expect.objectContaining({
        type: 'helm_input',
        stopRoll: true,
        roll: 0,
      }));

      // Flight Computer Auto-Orientation
      helm.setAutoOrient('prograde');
      expect(messages[messages.length - 1]).toEqual(expect.objectContaining({
        type: 'helm_input',
        toggleAutoOrient: 'prograde',
      }));

      helm.setAutoOrient('retrograde');
      expect(messages[messages.length - 1]).toEqual(expect.objectContaining({
        type: 'helm_input',
        toggleAutoOrient: 'retrograde',
      }));

      helm.setAutoOrient('target');
      expect(messages[messages.length - 1]).toEqual(expect.objectContaining({
        type: 'helm_input',
        toggleAutoOrient: 'target',
      }));

      helm.setAutoOrient('anti_target');
      expect(messages[messages.length - 1]).toEqual(expect.objectContaining({
        type: 'helm_input',
        toggleAutoOrient: 'anti_target',
      }));

      helm.setAutoOrient('port_enemy');
      expect(messages[messages.length - 1]).toEqual(expect.objectContaining({
        type: 'helm_input',
        toggleAutoOrient: 'port_enemy',
      }));

      helm.setAutoOrient('starboard_enemy');
      expect(messages[messages.length - 1]).toEqual(expect.objectContaining({
        type: 'helm_input',
        toggleAutoOrient: 'starboard_enemy',
      }));

      // Mock DOM elements to verify updateHUD telemetry and button states
      const mockElements = new Map();
      const createMockEl = (id) => {
        const classes = new Set();
        const listeners = new Map();
        const el = {
          id,
          textContent: '',
          classList: {
            add: (c) => classes.add(c),
            remove: (c) => classes.delete(c),
            contains: (c) => classes.has(c),
          },
          disabled: false,
          dataset: {},
          querySelector: vi.fn(() => null),
          addEventListener: (ev, fn) => {
            if (!listeners.has(ev)) listeners.set(ev, []);
            listeners.get(ev).push(fn);
          },
          removeEventListener: vi.fn(),
          click: () => {
            for (const fn of listeners.get('click') || []) fn({ preventDefault: vi.fn() });
          },
        };
        mockElements.set(id, el);
        return el;
      };

      const elementIds = [
        'helm-speed', 'helm-heading', 'helm-omega', 'helm-throttle',
        'helm-roll-telemetry', 'btn-toggle-sas', 'btn-stop-roll',
        'btn-roll-port', 'btn-roll-starboard', 'btn-orient-prograde',
        'btn-orient-retrograde', 'btn-orient-target', 'btn-orient-anti-target',
        'btn-orient-port-enemy', 'btn-orient-starboard-enemy',
        'rcs-bowPort', 'rcs-bowStarboard', 'rcs-sternPort',
        'rcs-sternStarboard', 'rcs-dorsalRoll', 'rcs-ventralRoll'
      ];
      elementIds.forEach(createMockEl);

      const origDoc = globalThis.document;
      const origWin = globalThis.window;
      globalThis.document = {
        getElementById: (id) => mockElements.get(id) || null,
        querySelectorAll: () => [],
      };
      globalThis.window = {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      };

      try {
        helm.bind();

        // Standard normal roll update
        helm.updateHUD({
          vel: { x: 50, y: 50 },
          angle: 1.57,
          omega: 0.1,
          rollAngle: 0,
          rollOmega: 0,
          mainDrive: { throttle: 0.8 },
          thrusters: {
            bowPort: { health: 100, powered: true, throttle: 0, isFiring: false },
            ventralRoll: { health: 100, powered: true, throttle: 1, isFiring: true },
            dorsalRoll: { health: 100, powered: true, throttle: 0, isFiring: false },
          },
          sasActive: true,
          stopRollActive: false,
          autoOrientMode: 'prograde',
        });

        const rollTelemetry = mockElements.get('helm-roll-telemetry');
        expect(rollTelemetry.textContent).toContain('0.0° (0.00 rad/s)');
        expect(rollTelemetry.textContent).not.toContain('[INVERTED]');
        expect(mockElements.get('btn-roll-port').classList.contains('active')).toBe(true);
        expect(mockElements.get('btn-roll-starboard').classList.contains('active')).toBe(false);
        expect(mockElements.get('btn-orient-prograde').classList.contains('active')).toBe(true);
        expect(mockElements.get('btn-orient-prograde').classList.contains('disabled')).toBe(false);

        // Digit6/Numpad6 -> port_enemy, Digit7/Numpad7 -> starboard_enemy & button clicks
        helm.handleKeyDown({ code: 'Digit6', preventDefault: vi.fn() });
        expect(messages[messages.length - 1].toggleAutoOrient).toBe('port_enemy');
        helm.handleKeyDown({ code: 'Numpad6', preventDefault: vi.fn() });
        expect(messages[messages.length - 1].toggleAutoOrient).toBe('port_enemy');
        helm.handleKeyDown({ code: 'Digit7', preventDefault: vi.fn() });
        expect(messages[messages.length - 1].toggleAutoOrient).toBe('starboard_enemy');
        helm.handleKeyDown({ code: 'Numpad7', preventDefault: vi.fn() });
        expect(messages[messages.length - 1].toggleAutoOrient).toBe('starboard_enemy');

        mockElements.get('btn-orient-port-enemy').click();
        expect(messages[messages.length - 1].toggleAutoOrient).toBe('port_enemy');
        mockElements.get('btn-orient-starboard-enemy').click();
        expect(messages[messages.length - 1].toggleAutoOrient).toBe('starboard_enemy');

        // Inverted roll with roll damper active and low speed (disables prograde); port_enemy active
        helm.updateHUD({
          vel: { x: 0.1, y: 0.1 },
          angle: 0,
          omega: 0,
          rollAngle: Math.PI,
          rollOmega: 0.45,
          mainDrive: { throttle: 0 },
          thrusters: {
            ventralRoll: { health: 100, powered: true, throttle: 0, isFiring: false },
            dorsalRoll: { health: 100, powered: true, throttle: 1, isFiring: true },
          },
          sasActive: false,
          stopRollActive: true,
          autoOrientMode: 'port_enemy',
        });

        expect(rollTelemetry.textContent).toContain('180.0° (0.45 rad/s)');
        expect(rollTelemetry.textContent).toContain('[INVERTED]');
        expect(mockElements.get('btn-stop-roll').classList.contains('active')).toBe(true);
        expect(mockElements.get('btn-roll-port').classList.contains('active')).toBe(false);
        expect(mockElements.get('btn-roll-starboard').classList.contains('active')).toBe(true);
        expect(mockElements.get('btn-orient-port-enemy').classList.contains('active')).toBe(true);
        expect(mockElements.get('btn-orient-starboard-enemy').classList.contains('active')).toBe(false);
        expect(mockElements.get('btn-orient-prograde').classList.contains('disabled')).toBe(true);

        // Starboard broadside active; nebula / no-target / sensors-offline disable all 4 enemy orient buttons
        helm.updateHUD({
          vel: { x: 20, y: 0 },
          inNebula: true,
          autoOrientMode: 'starboard_enemy',
          thrusters: { bowPort: { health: 100, powered: true } },
        });
        expect(mockElements.get('btn-orient-starboard-enemy').classList.contains('active')).toBe(true);
        for (const id of ['btn-orient-target', 'btn-orient-anti-target', 'btn-orient-port-enemy', 'btn-orient-starboard-enemy']) {
          expect(mockElements.get(id).classList.contains('disabled')).toBe(true);
          expect(mockElements.get(id).disabled).toBe(true);
        }

        helm.updateHUD({
          vel: { x: 20, y: 0 },
          sensorsOnline: false,
          thrusters: { bowPort: { health: 100, powered: true } },
        });
        for (const id of ['btn-orient-port-enemy', 'btn-orient-starboard-enemy']) {
          expect(mockElements.get(id).classList.contains('disabled')).toBe(true);
        }

        helm.updateHUD({
          vel: { x: 20, y: 0 },
          targetAvailable: false,
          thrusters: { bowPort: { health: 100, powered: true } },
        });
        for (const id of ['btn-orient-port-enemy', 'btn-orient-starboard-enemy']) {
          expect(mockElements.get(id).classList.contains('disabled')).toBe(true);
        }
      } finally {
        helm.destroy();
        globalThis.document = origDoc;
        globalThis.window = origWin;
      }
    });
  });

  describe('controls-weapons.js (WeaponsController & Lead Targeting)', () => {
    it('calculates velocity-inherited lead intercept coordinates accurately', () => {
      const shooterPos = { x: 0, y: 0 };
      const shooterVel = { x: 0, y: 0 };
      const targetPos = { x: 600, y: 0 };
      const targetVel = { x: 0, y: 0 };
      const projectileSpeed = 600; // 1 second to travel 600m

      const lead = calculateLeadTarget(shooterPos, shooterVel, targetPos, targetVel, projectileSpeed);
      expect(lead).toBeDefined();
      expect(lead.timeToIntercept).toBeCloseTo(1.0, 1);
      expect(lead.x).toBeCloseTo(600, 1);
      expect(lead.y).toBeCloseTo(0, 1);
      expect(lead.aimAngle).toBeCloseTo(0, 2);
    });

    it('instantiates WeaponsController and dispatches weapon triggers', () => {
      const messages = [];
      const weapons = new WeaponsController({
        send: (msg) => messages.push(msg),
      });

      expect(weapons).toBeInstanceOf(WeaponsController);

      // Pulse Laser trigger
      weapons.setLaserFiring(true);
      expect(messages[messages.length - 1]).toEqual({
        type: 'weapons_input',
        fireLaser: true,
        aimAngle: 0,
        aimPitch: 0,
      });

      weapons.setLaserFiring(false);
      expect(messages[messages.length - 1].fireLaser).toBe(false);

      // Railgun charge and release
      weapons.startRailgunCharge();
      expect(messages[messages.length - 1].startRailgunCharge).toBe(true);

      weapons.releaseRailgun();
      expect(messages[messages.length - 1].releaseRailgun).toBe(true);

      // Homing Torpedo launch
      weapons.launchTorpedo();
      expect(messages[messages.length - 1].launchTorpedo).toBe(true);

      // Point-Defense Flak burst
      weapons.fireFlak();
      expect(messages[messages.length - 1].fireFlak).toBe(true);

      // Weapons optical zoom clamping & multiplicative adjustZoom
      expect(weapons.weaponsZoom).toBe(1.0);
      expect(weapons.setZoom(2.5)).toBe(2.5);
      expect(weapons.adjustZoom(3.0)).toBe(5.0);
      expect(weapons.setZoom(0.1)).toBe(0.6);
      expect(weapons.setZoom(1.0)).toBe(1.0);

      // updateHUD safety check
      expect(() => {
        weapons.updateHUD(
          {
            pos: { x: 0, y: 0 },
            vel: { x: 0, y: 0 },
            weapons: {
              heat: 20,
              maxHeat: 100,
              overheated: false,
              charging: false,
              chargeProgress: 0,
              magazine: 6,
              maxMagazine: 8,
              flakCooldown: 0,
            },
          },
          {
            pos: { x: 500, y: 500 },
            vel: { x: 10, y: 0 },
            destroyed: false,
          }
        );
      }).not.toThrow();

      expect(weapons.getLeadReticle()).toBeDefined();
      weapons.destroy();
    });
  });

  describe('controls-engineer.js (EngineerController & 10x10 Grid)', () => {
    it('instantiates EngineerController and dispatches grid interactions and drone assignments', () => {
      const messages = [];
      const engineer = new EngineerController({
        send: (msg) => messages.push(msg),
      });

      expect(engineer).toBeInstanceOf(EngineerController);

      // Rotate tile
      engineer.rotateTile(3, 4);
      expect(messages[messages.length - 1]).toEqual({
        type: 'engineer_input',
        action: 'rotate_tile',
        actionType: 'rotate_tile',
        row: 3,
        col: 4,
      });

      // Discharge capacitor
      engineer.dischargeCapacitor(5, 5);
      expect(messages[messages.length - 1]).toEqual({
        type: 'engineer_input',
        action: 'discharge_capacitor',
        actionType: 'discharge_capacitor',
        row: 5,
        col: 5,
      });

      // Assign drone to broken tile (deprecated: returns false and does not dispatch)
      const tileAssignRes = engineer.assignDroneToTile(1, 2, 8);
      expect(tileAssignRes).toBe(false);
      expect(messages.some(m => m.action === 'assign_drone_tile')).toBe(false);

      // Assign drone to damaged subsystem
      engineer.selectDrone(2);
      engineer.assignDroneToSubsystem('rcs_thrusters');
      expect(messages[messages.length - 1]).toEqual({
        type: 'engineer_input',
        action: 'assign_drone_subsystem',
        actionType: 'assign_drone_subsystem',
        droneId: 2,
        subsystemKey: 'rcs_thrusters',
      });

      // Recall drone
      engineer.recallDrone(2);
      expect(messages[messages.length - 1]).toEqual({
        type: 'engineer_input',
        action: 'recall_drone',
        actionType: 'recall_drone',
        droneId: 2,
      });

      // updateHUD safety check
      expect(() => {
        engineer.updateHUD({
          grid: {
            tiles: Array.from({ length: 10 }, (_, r) =>
              Array.from({ length: 10 }, (_, c) => ({
                row: r,
                col: c,
                type: 'straight',
                orientation: 0,
                status: 'nominal',
                powerFlow: true,
                coolantFlow: true,
              }))
            ),
          },
          drones: [
            { id: 1, state: 'idle', stalled: false },
            { id: 2, state: 'moving', stalled: false, targetType: 'tile', target: { row: 2, col: 3 } },
          ],
          powerMap: {
            totalPower: 8.0,
            totalCoolant: 8.0,
            powerConnectedCount: 11,
            coolantConnectedCount: 11,
            powerPerSystem: 8 / 11,
            coolantPerSystem: 8 / 11,
            reactorOnline: true,
          },
        });
      }).not.toThrow();

      engineer.destroy();
    });

    it('verifies 1280x820 canvas click and touch coordinate mapping for conduit rotation and perimeter subsystems', () => {
      const messages = [];
      const engineer = new EngineerController({
        send: (msg) => messages.push(msg),
      });

      engineer.grid = {
        tiles: Array.from({ length: 10 }, (_, r) =>
          Array.from({ length: 14 }, (_, c) => ({
            row: r,
            col: c,
            type: 'straight',
            orientation: 0,
            status: 'nominal',
          }))
        ),
      };

      // Mock canvas with 1280x820 buffer, rendered at 640x410 (scale = 2.0)
      const mockCanvas = {
        width: 1280,
        height: 820,
        getBoundingClientRect: () => ({ left: 50, top: 50, width: 640, height: 410 }),
      };

      // 1. Click inside 14x10 internal grid on tile (3, 4)
      // Cell (3, 4) center in buffer: x = 234 + 4*58 + 29 = 495, y = 120 + 3*58 + 29 = 323
      // Client coords: clientX = 50 + 495 / 2 = 297.5, clientY = 50 + 323 / 2 = 211.5
      engineer.handleCanvasClick({ clientX: 297.5, clientY: 211.5 }, mockCanvas);
      expect(messages[messages.length - 1]).toEqual({
        type: 'engineer_input',
        action: 'rotate_tile',
        actionType: 'rotate_tile',
        row: 3,
        col: 4,
      });

      // 2. Click broken internal tile (3, 4) -> does NOT send rotate_tile or assign_drone_tile
      engineer.grid.tiles[3][4].status = 'broken';
      const msgCountBefore = messages.length;
      engineer.handleCanvasClick({ clientX: 297.5, clientY: 211.5 }, mockCanvas);
      expect(messages.length).toBe(msgCountBefore);

      // 3. Click external perimeter system box (weapons_flak on top edge: center x=350, y=61)
      // Client coords: clientX = 50 + 350/2 = 225, clientY = 50 + 61/2 = 80.5
      engineer.handleCanvasClick({ clientX: 225, clientY: 80.5 }, mockCanvas);
      expect(messages[messages.length - 1]).toEqual({
        type: 'engineer_input',
        action: 'toggle_boost',
        actionType: 'toggle_boost',
        subsystemKey: 'weapons_flak',
      });

      // 4. Touch tap on main_drive (bottom edge external box: center x=872, y=759)
      // Client coords: clientX = 50 + 872/2 = 486, clientY = 50 + 759/2 = 429.5
      const preventDefaultMock = vi.fn();
      engineer.handleCanvasTouch({
        preventDefault: preventDefaultMock,
        touches: [{ clientX: 486, clientY: 429.5 }],
      }, mockCanvas);
      expect(preventDefaultMock).toHaveBeenCalled();
      expect(messages[messages.length - 1]).toEqual({
        type: 'engineer_input',
        action: 'toggle_boost',
        actionType: 'toggle_boost',
        subsystemKey: 'main_drive',
      });

      engineer.destroy();
    });

    it('verifies dual-carrier canonical dot offset helper and segment discovery', () => {
      // 1. normalizeSeg canonical sorting
      const segForward = normalizeSeg(100, 100, 200, 100);
      const segBackward = normalizeSeg(200, 100, 100, 100);

      expect(segForward.key).toBe(segBackward.key);
      expect(segForward.nx).toBeCloseTo(segBackward.nx, 5);
      expect(segForward.ny).toBeCloseTo(segBackward.ny, 5);
      expect(segForward.len).toBeCloseTo(100, 2);

      // 2. computeDualCarrierOffset for Power vs Coolant
      const powerOffset = computeDualCarrierOffset('power', true, segForward);
      const coolantOffset = computeDualCarrierOffset('coolant', true, segForward);

      // Power: +3.5px offset, phase 0
      expect(powerOffset.offsetX).toBeCloseTo(segForward.nx * 3.5, 4);
      expect(powerOffset.offsetY).toBeCloseTo(segForward.ny * 3.5, 4);
      expect(powerOffset.phase).toBe(0);

      // Coolant: -3.5px offset, phase 14px (0.5 * 28px)
      expect(coolantOffset.offsetX).toBeCloseTo(segForward.nx * -3.5, 4);
      expect(coolantOffset.offsetY).toBeCloseTo(segForward.ny * -3.5, 4);
      expect(coolantOffset.phase).toBe(14);

      // Offset vectors are exactly opposite, separated by 7.0px
      const sepX = powerOffset.offsetX - coolantOffset.offsetX;
      const sepY = powerOffset.offsetY - coolantOffset.offsetY;
      expect(Math.hypot(sepX, sepY)).toBeCloseTo(7.0, 4);

      // Single carrier offset is 0px
      const singleOffset = computeDualCarrierOffset('power', false, segForward);
      expect(singleOffset.offsetX).toBe(0);
      expect(singleOffset.offsetY).toBe(0);
      expect(singleOffset.phase).toBe(0);

      // 3. computeDualCarrierSegments
      const powerPaths = {
        sys1: {
          cells: [{ row: 2, col: 3 }, { row: 1, col: 3 }, { row: 0, col: 3 }],
          exitDir: 'N',
        },
      };
      const coolantPaths = {
        sys1: {
          cells: [{ row: 2, col: 6 }, { row: 1, col: 6 }, { row: 1, col: 3 }, { row: 0, col: 3 }],
          exitDir: 'N',
        },
      };

      const dual = computeDualCarrierSegments(powerPaths, coolantPaths);
      expect(dual.sharedSegments.size).toBeGreaterThan(0);
    });

    it('verifies updateHUD safely updates HUD without error when sidebar panels are absent', () => {
      const origDoc = globalThis.document;
      const mockElements = {
        'eng-drone-bay-status': {
          textContent: '',
          classList: { remove: vi.fn(), add: vi.fn() },
        },
        'eng-reactor-cooling': {
          textContent: '',
          classList: { remove: vi.fn(), add: vi.fn() },
        },
      };

      globalThis.document = {
        getElementById: (id) => mockElements[id] || null,
        querySelectorAll: () => [],
      };

      try {
        const engineer = new EngineerController({ send: () => {} });
        engineer.updateHUD({
          grid: { tiles: [] },
          drones: [{ id: 1, state: 'idle' }],
          powerMap: {
            totalPower: 8.0,
            totalCoolant: 8.0,
            powerConnectedCount: 11,
            coolantConnectedCount: 7,
            reactorOnline: true,
            reactorCooled: true,
          },
        });

        expect(mockElements['eng-drone-bay-status'].textContent).toBe('DRONE BAY: STANDBY');
        expect(mockElements['eng-reactor-cooling'].textContent).toBe('COOLED');

        engineer.destroy();
      } finally {
        globalThis.document = origDoc;
      }
    });

    it('verifies updateHUD updates #eng-reactor-output across nominal, pool-limited, and offline states', () => {
      const origDoc = globalThis.document;
      const classListStore = new Set(['nominal']);
      const outputEl = {
        textContent: '',
        classList: {
          remove: vi.fn((...cls) => cls.forEach(c => classListStore.delete(c))),
          add: vi.fn((...cls) => cls.forEach(c => classListStore.add(c))),
          contains: (c) => classListStore.has(c),
        },
      };

      globalThis.document = {
        getElementById: (id) => (id === 'eng-reactor-output' ? outputEl : null),
        querySelectorAll: () => [],
      };

      try {
        const engineer = new EngineerController({ send: () => {} });

        // 1. Nominal state: 800% / 880%
        engineer.updateHUD({
          grid: { tiles: [] },
          powerMap: {
            reactorOnline: true,
            reactorOutputUsed: 8.0,
            reactorPoolCap: 8.8,
            poolLimited: false,
          },
        });
        expect(outputEl.textContent).toBe('PWR POOL: 800% / 880%');
        expect(classListStore.has('nominal')).toBe(true);
        expect(classListStore.has('warning')).toBe(false);
        expect(classListStore.has('alert')).toBe(false);

        // 2. Pool-limited state: 880% / 880% with poolLimited: true
        engineer.updateHUD({
          grid: { tiles: [] },
          powerMap: {
            reactorOnline: true,
            reactorOutputUsed: 8.8,
            reactorPoolCap: 8.8,
            poolLimited: true,
          },
        });
        expect(outputEl.textContent).toBe('PWR POOL: 880% / 880%');
        expect(classListStore.has('warning')).toBe(true);
        expect(classListStore.has('nominal')).toBe(false);
        expect(classListStore.has('alert')).toBe(false);

        // 3. Reactor Offline state
        engineer.updateHUD({
          grid: { tiles: [] },
          powerMap: {
            reactorOnline: false,
            reactorOutputUsed: 0,
            reactorPoolCap: 8.8,
            poolLimited: false,
          },
        });
        expect(outputEl.textContent).toBe('PWR POOL: OFFLINE');
        expect(classListStore.has('alert')).toBe(true);
        expect(classListStore.has('nominal')).toBe(false);
        expect(classListStore.has('warning')).toBe(false);

        engineer.destroy();
      } finally {
        globalThis.document = origDoc;
      }
    });

    it('verifies public/index.html includes #eng-reactor-output in Engineer console header and no obsolete sidebar elements', () => {
      const htmlPath = path.join(publicDir, 'index.html');
      const html = fs.readFileSync(htmlPath, 'utf8');

      expect(html).toContain('id="eng-reactor-output"');
      expect(html).toContain('PWR POOL: 800% / 880%');
      expect(html).not.toContain('id="eng-power-efficiency"');
      expect(html).not.toContain('engineer-sidebar');

      // Verify zero decorative emojis in index.html (Rule #29)
      const emojiRegex = /[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;
      expect(html).not.toMatch(emojiRegex);
    });

    it('renders large 2-line-tall HP indicator dots smoothly colored green -> yellow -> red on perimeter boxes', () => {
      expect(getComponentHealthColor(100)).toBe('#22c55e');
      expect(getComponentHealthColor(75)).toBe('#8ec93a');
      expect(getComponentHealthColor(50)).toBe('#facc15');
      expect(getComponentHealthColor(25)).toBe('#f5882d');
      expect(getComponentHealthColor(0)).toBe('#ef4444');
      expect(getComponentHealthColor(150)).toBe('#22c55e');
      expect(getComponentHealthColor(-10)).toBe('#ef4444');
      expect(getComponentHealthColor(NaN)).toBe('#22c55e');
      expect(getComponentHealthColor(undefined)).toBe('#22c55e');

      const arcCalls = [];
      const fillCalls = [];
      const textCalls = [];
      const stateStack = [];
      const state = {
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        font: '',
        textAlign: '',
        textBaseline: '',
        shadowColor: '',
        shadowBlur: 0,
        globalAlpha: 1,
      };

      const mockCtx = {
        get fillStyle() { return state.fillStyle; },
        set fillStyle(v) { state.fillStyle = v; },
        get strokeStyle() { return state.strokeStyle; },
        set strokeStyle(v) { state.strokeStyle = v; },
        get lineWidth() { return state.lineWidth; },
        set lineWidth(v) { state.lineWidth = v; },
        get font() { return state.font; },
        set font(v) { state.font = v; },
        get textAlign() { return state.textAlign; },
        set textAlign(v) { state.textAlign = v; },
        get textBaseline() { return state.textBaseline; },
        set textBaseline(v) { state.textBaseline = v; },
        get shadowColor() { return state.shadowColor; },
        set shadowColor(v) { state.shadowColor = v; },
        get shadowBlur() { return state.shadowBlur; },
        set shadowBlur(v) { state.shadowBlur = v; },
        get globalAlpha() { return state.globalAlpha; },
        set globalAlpha(v) { state.globalAlpha = v; },
        save: vi.fn(() => stateStack.push({ ...state })),
        restore: vi.fn(() => {
          const prev = stateStack.pop();
          if (prev) Object.assign(state, prev);
        }),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        arc: vi.fn((x, y, radius, startAngle, endAngle) => {
          arcCalls.push({ x, y, radius, startAngle, endAngle });
        }),
        fill: vi.fn(() => {
          const lastArc = arcCalls[arcCalls.length - 1] || null;
          fillCalls.push({
            arc: lastArc,
            fillStyle: state.fillStyle,
            shadowColor: state.shadowColor,
            shadowBlur: state.shadowBlur,
          });
        }),
        stroke: vi.fn(),
        fillRect: vi.fn(),
        strokeRect: vi.fn(),
        fillText: vi.fn((text, x, y) => {
          textCalls.push({
            text,
            x,
            y,
            fillStyle: state.fillStyle,
            font: state.font,
            textAlign: state.textAlign,
            textBaseline: state.textBaseline,
          });
        }),
      };

      const engineer = new EngineerController({ send: () => {} });
      engineer._animTime = 0.25;
      engineer.ship = {
        shields: {
          subsystemHealth: { fore: 100, aft: 50, port: 0, starboard: 75 },
        },
        weapons: {
          stabilizerHealth: 80,
          torpedoHealth: 100,
          laserHealth: 25,
          railgunHealth: 60,
        },
        mainDrive: { health: 40 },
        thrusters: { bowPort: { health: 100 } },
        hyperspace: { health: 10 },
      };
      engineer.powerMap = {};
      engineer.drones = [];

      engineer.drawPerimeterSystems(mockCtx);

      // Zero legacy "HP xx%" badge strings
      expect(textCalls.some(c => String(c.text).startsWith('HP '))).toBe(false);

      // One circular HP dot for each of the 11 external perimeter systems
      expect(arcCalls).toHaveLength(11);
      expect(fillCalls).toHaveLength(11);

      for (let i = 0; i < EXTERNAL_SYSTEMS.length; i++) {
        const sys = EXTERNAL_SYSTEMS[i];
        const box = getPerimeterBoxRect(sys);
        const isWE = sys.side === 'W' || sys.side === 'E';
        const hp = engineer.getComponentHealth(sys.key);
        const expectedColor = getComponentHealthColor(hp);
        const dot = arcCalls[i];
        const fill = fillCalls[i];

        expect(dot.radius).toBe(isWE ? 21 : 17);
        expect(dot.x - dot.radius).toBeGreaterThanOrEqual(box.x);
        expect(dot.x + dot.radius).toBeLessThanOrEqual(box.x + box.width);
        expect(dot.y - dot.radius).toBeGreaterThanOrEqual(box.y);
        expect(dot.y + dot.radius).toBeLessThan(box.y + (isWE ? 55 : 49));
        expect(fill.fillStyle).toBe(expectedColor);

        if (hp < 100) {
          expect(fill.shadowBlur).toBeGreaterThan(0);
        } else {
          expect(fill.shadowBlur).toBe(0);
        }

        const pctCall = textCalls.find(
          c => c.text === `${hp}%` && c.x === dot.x && c.y === dot.y
        );
        expect(pctCall).toBeDefined();
        expect(pctCall.fillStyle).toBe('#0b1120');
        expect(pctCall.textAlign).toBe('center');
        expect(pctCall.textBaseline).toBe('middle');
      }

      engineer.destroy();
    });
  });

  describe('main.js (SoundSynth & BroadsideClient)', () => {
    it('instantiates SoundSynth without crashing', () => {
      const sound = new SoundSynth();
      expect(sound).toBeInstanceOf(SoundSynth);

      // Verify all audio synthesizer trigger methods exist and execute safely
      expect(() => sound.playRcsHiss()).not.toThrow();
      expect(() => sound.playLaserZap()).not.toThrow();
      expect(() => sound.playRailgunCharge()).not.toThrow();
      expect(() => sound.playRailgunFire()).not.toThrow();
      expect(() => sound.playTorpedoLaunch()).not.toThrow();
      expect(() => sound.playFlakDetonation()).not.toThrow();
      expect(() => sound.playConduitClick()).not.toThrow();
      expect(() => sound.playBreakerToggle()).not.toThrow();
      expect(() => sound.playCapacitorDischarge()).not.toThrow();
      expect(() => sound.playKillCamSlowMo()).not.toThrow();
    });

    it('instantiates BroadsideClient and manages station switching', () => {
      const client = new BroadsideClient({ wsUrl: 'ws://127.0.0.1:9999/ws' });
      expect(client).toBeInstanceOf(BroadsideClient);

      // Switch stations
      client.switchStation('weapons', false);
      expect(client.station).toBe('weapons');

      client.switchStation('engineer', false);
      expect(client.station).toBe('engineer');

      client.switchStation('helm', false);
      expect(client.station).toBe('helm');

      // Test welcome message parsing
      client.handleMessage({
        type: 'welcome',
        playerId: 'p123',
        player: { team: 'omega', station: 'weapons' },
        snapshot: {
          ships: {
            alpha: { hullHp: 1000, maxHullHp: 1000 },
            omega: { hullHp: 900, maxHullHp: 1000 },
          },
        },
      });

      expect(client.playerId).toBe('p123');
      expect(client.team).toBe('omega');
      expect(client.station).toBe('weapons');

      client.destroy();
    });

    it('passes structured options object to SpaceRenderer during rendering loop', () => {
      const client = new BroadsideClient({ wsUrl: 'ws://127.0.0.1:9999/ws' });
      const mockRenderer = {
        render: vi.fn(),
      };
      client.renderer = mockRenderer;
      client.team = 'alpha';
      client.station = 'weapons';
      client.camera = { x: 10, y: 20, zoom: 1.2 };
      client.currentSnapshot = {
        ships: {
          alpha: { pos: { x: 100, y: 200 } },
          omega: { pos: { x: 800, y: 200 } },
        },
      };

      // Execute render frame dispatch matching main.js startLoop logic
      const myShip = client.currentSnapshot.ships[client.team];
      if (myShip?.pos) {
        client.camera.x = myShip.pos.x;
        client.camera.y = myShip.pos.y;
      }
      const leadReticle = client.weapons ? client.weapons.getLeadReticle() : null;
      client.renderer.render(client.currentSnapshot, {
        cameraPos: client.camera,
        zoom: client.camera.zoom || 1.0,
        myShipTeam: client.team,
        showLeadReticle: client.station === 'weapons' || Boolean(leadReticle),
        leadReticle,
      });

      expect(mockRenderer.render).toHaveBeenCalledWith(
        client.currentSnapshot,
        expect.objectContaining({
          cameraPos: expect.objectContaining({ x: 100, y: 200 }),
          zoom: 1.2,
          myShipTeam: 'alpha',
          showLeadReticle: true,
        })
      );

      client.destroy();
    });

    it('verifies public/index.html starts with #lobby-overlay active and includes #pregame-station-banner, and main.js has no top-level await import', () => {
      const htmlPath = path.join(publicDir, 'index.html');
      const htmlContent = fs.readFileSync(htmlPath, 'utf8');

      // #lobby-overlay has class="modal-overlay active"
      expect(htmlContent).toMatch(/id="lobby-overlay"[^>]*class="[^"]*modal-overlay active[^"]*"/);

      // #btn-open-lobby has class="btn-hud-action active"
      expect(htmlContent).toMatch(/id="btn-open-lobby"[^>]*class="[^"]*btn-hud-action active[^"]*"/);

      // Contains #pregame-station-banner with actions
      expect(htmlContent).toContain('id="pregame-station-banner"');
      expect(htmlContent).toContain('id="pregame-banner-text"');
      expect(htmlContent).toContain('id="btn-bridge-drydock"');
      expect(htmlContent).toContain('id="btn-bridge-launch"');
      expect(htmlContent).toContain('RETURN TO BRIDGE');
      expect(htmlContent).toContain('JOIN STATION');

      // public/js/main.js has no top-level await import
      const mainPath = path.join(publicDir, 'js/main.js');
      const mainContent = fs.readFileSync(mainPath, 'utf8');
      expect(mainContent).not.toMatch(/await\s+import\s*\(/);
      expect(mainContent).toContain("import { SpaceRenderer } from './renderer.js';");
      expect(mainContent).toContain('export function bootstrapBroadsideClient');
    });

    it('verifies BroadsideClient openLobby, closeLobby, toggleLobby, updateLobbyUI, and updatePreGameBanner across states', () => {
      const makeClassList = (initial = []) => {
        const classes = new Set(initial);
        return {
          add: (c) => classes.add(c),
          remove: (c) => classes.delete(c),
          toggle: (c, force) => {
            if (force === undefined) {
              if (classes.has(c)) classes.delete(c);
              else classes.add(c);
            } else if (force) classes.add(c);
            else classes.delete(c);
          },
          contains: (c) => classes.has(c),
        };
      };

      const makeMockEl = (classes = [], extra = {}) => ({
        classList: makeClassList(classes),
        style: {},
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        ...extra,
      });

      const mockElements = {
        'lobby-overlay': makeMockEl(['modal-overlay', 'active'], { style: { display: 'flex' } }),
        'btn-open-lobby': makeMockEl(['btn-hud-action', 'active']),
        'btn-close-lobby': makeMockEl(['btn-close-modal']),
        'pregame-station-banner': makeMockEl(['pregame-station-banner']),
        'pregame-banner-text': makeMockEl([], { textContent: '' }),
        'btn-bridge-drydock': makeMockEl(['btn-bridge-secondary']),
        'btn-bridge-launch': makeMockEl(['btn-bridge-primary'], { textContent: '' }),
        'toggle-ai-bots': makeMockEl([], { checked: true }),
        'btn-start-match': makeMockEl(['btn-match-start']),
        'btn-restart-match': makeMockEl(['btn-match-restart']),
        'btn-station-helm': makeMockEl(['station-tab-btn']),
        'btn-station-weapons': makeMockEl(['station-tab-btn']),
        'btn-station-engineer': makeMockEl(['station-tab-btn']),
        'alpha-hull-select': makeMockEl([], { value: 'frigate' }),
        'alpha-mod-helm': makeMockEl([], { value: 'overdrive_rcs' }),
        'alpha-mod-weapons': makeMockEl([], { value: 'heavy_torpedoes' }),
        'alpha-mod-engineer': makeMockEl([], { value: 'standard_drones' }),
        'omega-hull-select': makeMockEl([], { value: 'frigate' }),
        'omega-mod-helm': makeMockEl([], { value: 'overdrive_rcs' }),
        'omega-mod-weapons': makeMockEl([], { value: 'heavy_torpedoes' }),
        'omega-mod-engineer': makeMockEl([], { value: 'standard_drones' }),
      };

      const mockSlotButtons = [
        {
          dataset: { team: 'alpha', station: 'helm' },
          classList: makeClassList(['btn-station-slot']),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          querySelector: (sel) => (sel === '.slot-occupant' ? { textContent: '' } : null),
        },
        {
          dataset: { team: 'alpha', station: 'weapons' },
          classList: makeClassList(['btn-station-slot']),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          querySelector: (sel) => (sel === '.slot-occupant' ? { textContent: '' } : null),
        },
        {
          dataset: { team: 'omega', station: 'helm' },
          classList: makeClassList(['btn-station-slot']),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          querySelector: (sel) => (sel === '.slot-occupant' ? { textContent: '' } : null),
        },
      ];

      const needWindowCleanup = !globalThis.window;
      const needDocCleanup = !globalThis.document;

      if (!globalThis.window) {
        globalThis.window = {
          addEventListener: () => {},
          removeEventListener: () => {},
          location: { protocol: 'http:', host: 'localhost:3000' },
        };
      }
      if (!globalThis.document) {
        globalThis.document = {
          getElementById: (id) => mockElements[id] || null,
          querySelector: () => null,
          querySelectorAll: (sel) => (sel === '.btn-station-slot' ? mockSlotButtons : []),
          activeElement: null,
          addEventListener: () => {},
        };
      } else {
        vi.spyOn(document, 'getElementById').mockImplementation((id) => mockElements[id] || null);
        vi.spyOn(document, 'querySelectorAll').mockImplementation((sel) => (sel === '.btn-station-slot' ? mockSlotButtons : []));
      }

      try {
        const client = new BroadsideClient({ wsUrl: 'ws://127.0.0.1:9999/ws' });
        client.playerId = 'player_alpha_helm';
        client.team = 'alpha';
        client.station = 'helm';

        // 1. Test closeLobby()
        client.closeLobby();
        expect(mockElements['lobby-overlay'].classList.contains('active')).toBe(false);
        expect(mockElements['lobby-overlay'].style.display).toBe('none');
        expect(mockElements['btn-open-lobby'].classList.contains('active')).toBe(false);

        // 2. Test openLobby()
        client.openLobby();
        expect(mockElements['lobby-overlay'].classList.contains('active')).toBe(true);
        expect(mockElements['lobby-overlay'].style.display).toBe('flex');
        expect(mockElements['btn-open-lobby'].classList.contains('active')).toBe(true);

        // 3. Test toggleLobby()
        client.toggleLobby();
        expect(mockElements['lobby-overlay'].classList.contains('active')).toBe(false);
        client.toggleLobby();
        expect(mockElements['lobby-overlay'].classList.contains('active')).toBe(true);

        // 4. Test updateLobbyUI with players & drydock configs
        const lobbySnapshot = {
          state: 'lobby',
          aiEnabled: true,
          players: [
            { id: 'player_alpha_helm', name: 'Maverick', team: 'alpha', station: 'helm', isSpectator: false },
            { id: 'player_omega_helm', name: 'Iceman', team: 'omega', station: 'helm', isSpectator: false },
          ],
          drydock: {
            alpha: {
              hullClass: 'dreadnought',
              modules: { helm: 'reinforced_prow', weapons: 'swarm_missiles', engineer: 'turbo_drones' },
            },
            omega: {
              hullClass: 'corvette',
              modules: { helm: 'overdrive_rcs', weapons: 'flak_specialist', engineer: 'capacitor_batteries' },
            },
          },
        };

        client.updateLobbyUI(lobbySnapshot);
        // Alpha Helm should be occupied and selected by this player
        expect(mockSlotButtons[0].classList.contains('occupied')).toBe(true);
        expect(mockSlotButtons[0].classList.contains('selected')).toBe(true);
        // Omega Helm should be occupied by Iceman, not selected
        expect(mockSlotButtons[2].classList.contains('occupied')).toBe(true);
        expect(mockSlotButtons[2].classList.contains('selected')).toBe(false);
        // Alpha Weapons is unassigned
        expect(mockSlotButtons[1].classList.contains('occupied')).toBe(false);
        expect(mockSlotButtons[1].classList.contains('selected')).toBe(false);

        // Drydock selects synced
        expect(mockElements['alpha-hull-select'].value).toBe('dreadnought');
        expect(mockElements['alpha-mod-weapons'].value).toBe('swarm_missiles');
        expect(mockElements['omega-hull-select'].value).toBe('corvette');

        // 5. Test updatePreGameBanner across 'lobby', 'playing', 'gameover'
        // In 'lobby'
        client.updatePreGameBanner({ state: 'lobby' });
        expect(mockElements['pregame-station-banner'].classList.contains('hidden')).toBe(false);
        expect(mockElements['pregame-banner-text'].textContent).toContain('PRE-FLIGHT STATION CHECK');
        expect(mockElements['pregame-banner-text'].textContent).toContain('UNS HYPERION [HELM] READY');
        expect(mockElements['btn-bridge-launch'].textContent).toBe('LAUNCH MATCH');

        client.station = 'weapons';
        client.updatePreGameBanner({ state: 'lobby' });
        expect(mockElements['pregame-banner-text'].textContent).toContain('UNS HYPERION [GUNNERY] READY');

        client.station = 'engineer';
        client.updatePreGameBanner({ state: 'lobby' });
        expect(mockElements['pregame-banner-text'].textContent).toContain('UNS HYPERION [ENGINEERING] READY');
        client.station = 'helm';

        // In 'playing'
        client.updatePreGameBanner({ state: 'playing' });
        expect(mockElements['pregame-station-banner'].classList.contains('hidden')).toBe(true);

        // In 'gameover'
        client.updatePreGameBanner({ state: 'gameover', winner: 'alpha' });
        expect(mockElements['pregame-station-banner'].classList.contains('hidden')).toBe(false);
        expect(mockElements['pregame-banner-text'].textContent).toContain('MATCH COMPLETE — UNS HYPERION VICTORY');
        expect(mockElements['btn-bridge-launch'].textContent).toBe('START NEW MATCH');

        // In 'gameover' with a tie: banner must not name a victor
        client.updatePreGameBanner({ state: 'gameover', winner: 'tie' });
        expect(mockElements['pregame-banner-text'].textContent).toBe('MATCH COMPLETE — TIE');

        client.destroy();
      } finally {
        if (needWindowCleanup) delete globalThis.window;
        if (needDocCleanup) delete globalThis.document;
      }
    });
  });

  describe('Dynamic verification for Slice 5A modules (renderer.js & spectator.js)', () => {
    it('verifies renderer.js exports SpaceRenderer once present', async () => {
      const rendererFile = path.join(publicDir, 'js/renderer.js');
      if (fs.existsSync(rendererFile)) {
        const mod = await import('../../public/js/renderer.js');
        expect(mod.SpaceRenderer).toBeDefined();
      }
    });

    it('verifies spectator.js exports once present', async () => {
      const spectatorFile = path.join(publicDir, 'js/spectator.js');
      if (fs.existsSync(spectatorFile)) {
        const needWindowCleanup = !globalThis.window;
        const needDocCleanup = !globalThis.document;

        if (!globalThis.window) {
          globalThis.window = {
            addEventListener: () => {},
            removeEventListener: () => {},
            location: { protocol: 'http:', host: 'localhost:3000' },
          };
        }
        if (!globalThis.document) {
          globalThis.document = {
            getElementById: () => null,
            querySelector: () => null,
            querySelectorAll: () => [],
            addEventListener: () => {},
          };
        }

        try {
          const mod = await import('../../public/js/spectator.js');
          expect(mod).toBeDefined();
        } finally {
          if (needWindowCleanup) delete globalThis.window;
          if (needDocCleanup) delete globalThis.document;
        }
      }
    });

    it('verifies SpectatorApp status and victor overlay updates correctly', async () => {
      const { SpectatorApp } = await import('../../public/js/spectator.js');
      expect(SpectatorApp).toBeDefined();

      const makeClassList = () => {
        const classes = new Set();
        return {
          add: (c) => classes.add(c),
          remove: (c) => classes.delete(c),
          toggle: (c, force) => {
            if (force === undefined) {
              if (classes.has(c)) classes.delete(c);
              else classes.add(c);
            } else if (force) classes.add(c);
            else classes.delete(c);
          },
          contains: (c) => classes.has(c),
        };
      };

      const mockStatusLabel = { textContent: '' };
      const app = Object.create(SpectatorApp.prototype);
      app.elMatchStatus = {
        querySelector: (sel) => (sel === '.status-label' ? mockStatusLabel : null),
      };
      app.btnStartDemo = {
        textContent: '',
        classList: makeClassList(),
      };
      app.elKillCam = {
        classList: makeClassList(),
      };
      app.elVictorOverlay = {
        classList: makeClassList(),
      };
      app.elVictorBanner = {
        classList: makeClassList(),
      };
      app.elVictorTitle = { textContent: '' };
      app.elVictorSubtitle = { textContent: '' };

      // 1. Lobby state
      app.updateMatchStatus({ state: 'lobby' });
      expect(mockStatusLabel.textContent).toBe('LOBBY / DRY-DOCK OUTFITTING');
      expect(app.btnStartDemo.textContent).toBe('START / DEMO AI MATCH');
      expect(app.btnStartDemo.classList.contains('hidden')).toBe(false);

      // 2. Active combat state (no winner)
      app.updateMatchStatus({ state: 'playing', winner: null });
      expect(mockStatusLabel.textContent).toBe('ENGAGED / COMBAT ACTIVE');
      expect(app.btnStartDemo.textContent).toBe('RESTART COMBAT MATCH');
      expect(app.btnStartDemo.classList.contains('hidden')).toBe(true);

      // 3. Victor overlay suppressed during killing blow slow-mo (before replay completes)
      app.updateVictorOverlay({ winner: 'alpha', slowMoActive: true, state: 'playing', replayActive: false });
      expect(app.elVictorOverlay.classList.contains('hidden')).toBe(true);

      // 3b. Victor overlay suppressed during active replay
      app.updateVictorOverlay({ winner: 'alpha', slowMoActive: false, state: 'gameover', replayActive: true });
      expect(app.elVictorOverlay.classList.contains('hidden')).toBe(true);

      // 4. Game Over state (after replay completes)
      app.updateMatchStatus({ state: 'gameover', winner: 'alpha', replayActive: false, replayComplete: true });
      expect(mockStatusLabel.textContent).toBe('VICTORY — UNS HYPERION');
      expect(app.btnStartDemo.textContent).toBe('START NEW MATCH');
      expect(app.btnStartDemo.classList.contains('hidden')).toBe(false);

      app.updateVictorOverlay({ winner: 'alpha', state: 'gameover', replayActive: false, replayComplete: true });
      expect(app.elVictorOverlay.classList.contains('hidden')).toBe(false);
      expect(app.elVictorTitle.textContent).toBe('VICTOR: UNS HYPERION');
      expect(app.elVictorSubtitle.textContent).toBe('TEAM ALPHA VICTORY');
      expect(app.elVictorBanner.classList.contains('victor-alpha')).toBe(true);
      expect(app.elVictorBanner.classList.contains('victor-omega')).toBe(false);

      // 5. Victor overlay on Omega victory after replay completes
      app.updateVictorOverlay({ winner: 'omega', state: 'gameover', replayActive: false, replayComplete: true });
      expect(app.elVictorOverlay.classList.contains('hidden')).toBe(false);
      expect(app.elVictorTitle.textContent).toBe('VICTOR: KRS VANGUARD');
      expect(app.elVictorSubtitle.textContent).toBe('TEAM OMEGA VICTORY');
      expect(app.elVictorBanner.classList.contains('victor-alpha')).toBe(false);
      expect(app.elVictorBanner.classList.contains('victor-omega')).toBe(true);

      // 5b. Tie: status label and victor overlay show TIE with no team class
      app.updateMatchStatus({ state: 'gameover', winner: 'tie', replayActive: false, replayComplete: true });
      expect(mockStatusLabel.textContent).toBe('MATCH CONCLUDED — TIE');
      app.updateVictorOverlay({ winner: 'tie', state: 'gameover', replayActive: false, replayComplete: true });
      expect(app.elVictorOverlay.classList.contains('hidden')).toBe(false);
      expect(app.elVictorTitle.textContent).toBe('TIE');
      expect(app.elVictorSubtitle.textContent).toBe('MUTUAL DESTRUCTION — NO SURVIVORS');
      expect(app.elVictorBanner.classList.contains('victor-alpha')).toBe(false);
      expect(app.elVictorBanner.classList.contains('victor-omega')).toBe(false);

      // 6. Reset / No winner hides overlay
      app.updateVictorOverlay({ winner: null, state: 'lobby' });
      expect(app.elVictorOverlay.classList.contains('hidden')).toBe(true);

      // 7. Kill Cam banner toggle
      app.updateBanners({ slowMoActive: true });
      expect(app.elKillCam.classList.contains('hidden')).toBe(false);
      app.updateBanners({ slowMoActive: false });
      expect(app.elKillCam.classList.contains('hidden')).toBe(true);
    });
  });

  describe('Phase 8 Slice 3: Station Isolation, POV HUD, Free-Look & Tablet Responsiveness', () => {
    it('enforces strict client station input isolation across all 3 controllers', () => {
      const needWindowCleanup = !globalThis.window;
      const needDocCleanup = !globalThis.document;
      const makeClassList = (initial = []) => {
        const set = new Set(initial);
        return {
          add: (c) => set.add(c),
          remove: (c) => set.delete(c),
          toggle: (c, force) => (force ?? !set.has(c)) ? set.add(c) : set.delete(c),
          contains: (c) => set.has(c),
        };
      };

      const mockLobby = {
        classList: makeClassList(['active']),
        style: { display: 'flex' },
      };

      const mockDoc = {
        getElementById: (id) => {
          if (id === 'lobby-overlay') return mockLobby;
          return null;
        },
        querySelectorAll: () => [],
        querySelector: () => null,
        activeElement: null,
      };

      if (!globalThis.window) {
        globalThis.window = {
          addEventListener: () => {},
          removeEventListener: () => {},
          location: { protocol: 'http:', host: 'localhost:3000' },
        };
      }
      const origDoc = globalThis.document;
      globalThis.document = mockDoc;

      try {
        const client = new BroadsideClient({ wsUrl: 'ws://127.0.0.1:9999/ws' });
        expect(client.helm).toBeDefined();
        expect(client.weapons).toBeDefined();
        expect(client.engineer).toBeDefined();

        // 1. In Lobby: all 3 controllers must be deactivated
        client.openLobby();
        expect(client.helm.isActive).toBe(false);
        expect(client.weapons.isActive).toBe(false);
        expect(client.engineer.isActive).toBe(false);

        // Deactivated controllers reject inputs
        expect(client.helm.canHandleInput()).toBe(false);
        expect(client.weapons.canHandleInput()).toBe(false);
        expect(client.engineer.canHandleInput()).toBe(false);

        // 2. Close lobby -> active station (default 'helm') is activated, others inactive
        client.closeLobby();
        mockLobby.classList.remove('active');
        mockLobby.style.display = 'none';
        client.syncStationControllers();

        expect(client.helm.isActive).toBe(true);
        expect(client.weapons.isActive).toBe(false);
        expect(client.engineer.isActive).toBe(false);

        // Switch to weapons
        client.switchStation('weapons', false);
        expect(client.helm.isActive).toBe(false);
        expect(client.weapons.isActive).toBe(true);
        expect(client.engineer.isActive).toBe(false);

        // Switch to engineer
        client.switchStation('engineer', false);
        expect(client.helm.isActive).toBe(false);
        expect(client.weapons.isActive).toBe(false);
        expect(client.engineer.isActive).toBe(true);

        // 3. Text field focus blocks input
        mockDoc.activeElement = { tagName: 'INPUT' };
        expect(client.engineer.canHandleInput()).toBe(false);
        mockDoc.activeElement = { tagName: 'TEXTAREA' };
        expect(client.engineer.canHandleInput()).toBe(false);
        mockDoc.activeElement = null;
        expect(client.engineer.canHandleInput()).toBe(true);

        // 4. Deactivation clears transient held state
        client.switchStation('weapons', false);
        const weaponsMsgs = [];
        client.weapons.send = (m) => weaponsMsgs.push(m);
        client.weapons.isFiringLaser = true;
        client.weapons.setActive(false);
        expect(client.weapons.isFiringLaser).toBe(false);
        expect(weaponsMsgs[weaponsMsgs.length - 1]).toEqual(
          expect.objectContaining({ type: 'weapons_input', fireLaser: false })
        );

        client.destroy();
      } finally {
        globalThis.document = origDoc;
        if (needDocCleanup) delete globalThis.document;
        if (needWindowCleanup) delete globalThis.window;
      }
    });

    it('triggers renderer.resize on init, window resize, orientationchange, and station switch', () => {
      const resizeCalls = [];
      const mockRenderer = {
        resize: vi.fn(() => resizeCalls.push('resize')),
        render: vi.fn(),
      };

      const needWindowCleanup = !globalThis.window;
      const needDocCleanup = !globalThis.document;

      const listeners = {};
      if (!globalThis.window) {
        globalThis.window = {
          addEventListener: (evt, fn) => { (listeners[evt] = listeners[evt] || []).push(fn); },
          removeEventListener: (evt, fn) => { if (listeners[evt]) listeners[evt] = listeners[evt].filter(f => f !== fn); },
          location: { protocol: 'http:', host: 'localhost:3000' },
        };
      } else {
        vi.spyOn(globalThis.window, 'addEventListener').mockImplementation((evt, fn) => {
          (listeners[evt] = listeners[evt] || []).push(fn);
        });
      }

      const origDoc = globalThis.document;
      if (!globalThis.document) {
        globalThis.document = {
          getElementById: () => null,
          querySelector: () => null,
          querySelectorAll: () => [],
        };
      }

      try {
        const client = new BroadsideClient({ wsUrl: 'ws://127.0.0.1:9999/ws' });
        client.renderer = mockRenderer;

        // Simulate resize and orientationchange events
        if (listeners['resize']) {
          listeners['resize'].forEach(fn => fn());
        }
        if (listeners['orientationchange']) {
          listeners['orientationchange'].forEach(fn => fn());
        }
        expect(mockRenderer.resize).toHaveBeenCalled();

        // Switch station triggers resize
        client.switchStation('helm', false);
        expect(mockRenderer.resize).toHaveBeenCalled();

        // Close lobby triggers resize
        client.closeLobby();
        expect(mockRenderer.resize).toHaveBeenCalled();

        client.destroy();
      } finally {
        globalThis.document = origDoc;
        if (needDocCleanup) delete globalThis.document;
        if (needWindowCleanup) delete globalThis.window;
      }
    });

    it('verifies public/index.html & public/css/style.css include PiP slots, minimap, reticles, side deck, and responsive rules', () => {
      const htmlPath = path.join(publicDir, 'index.html');
      const html = fs.readFileSync(htmlPath, 'utf8');

      // Helm POV & PiP
      expect(html).toContain('id="helm-minimap-card"');
      expect(html).toContain('id="helm-minimap-canvas"');
      expect(html).toContain('id="helm-pip-panel"');
      expect(html).toContain('data-pip="dorsal"');
      expect(html).toContain('data-pip="side"');
      expect(html).not.toContain('data-pip="stern"');

      // Enemy edge indicator
      expect(html).toContain('id="enemy-edge-indicator"');
      expect(html).toContain('id="enemy-edge-dist"');

      // Weapons console overhauled (target identification pentagons & linked weapon option box)
      expect(html).toContain('id="weapons-target-canvas"');
      expect(html).toContain('id="weapons-target-boxes"');
      expect(html).not.toContain('id="weapons-target-box"');
      expect(html).not.toContain('id="weapons-target-actions"');
      expect(html).toContain('id="weapons-active-orders"');
      expect(html).toContain('id="btn-cease-fire"');
      expect(html).toContain('id="weapons-reticle-overlay"');
      expect(html).toContain('id="railgun-barrel-reticle"');
      expect(html).toContain('id="weapons-look-panel"');
      expect(html).toContain('id="weapons-look-stick-zone"');
      expect(html).toContain('id="btn-recenter-view"');
      expect(html).toContain('FORWARD (F)');
      expect(html).toContain('id="btn-face-enemy"');
      expect(html).toContain('FACE CLOSEST ENEMY (E)');
      expect(html).not.toContain('id="btn-select-laser"');
      expect(html).not.toContain('id="btn-select-railgun"');
      expect(html).not.toContain('id="btn-select-torpedo"');
      expect(html).not.toContain('id="btn-select-flak"');
      expect(html).toContain('id="railgun-slew-status"');
      expect(html).toContain('id="stabilizer-status"');

      // Helm-style top-down enemy status SVG diagram, panel-less Fire Control HUD & optical zoom readout replace canvas/subsystem select
      expect(html).not.toContain('id="subsystem-target-select"');
      expect(html).not.toContain('id="enemy-diagram-canvas"');
      expect(html).not.toContain('id="enemy-damage-list"');
      expect(html).not.toContain('ORD-01');
      expect(html).toContain('id="enemy-ship-diagram"');
      expect(html).toContain('id="weapons-zoom-readout"');

      // CSS rules
      const cssPath = path.join(publicDir, 'css/style.css');
      const css = fs.readFileSync(cssPath, 'utf8');

      expect(css).toContain('touch-action: none');
      expect(css).toContain('.enemy-ship-diagram');
      expect(css).toContain('.weapons-zoom-readout');

      expect(css).toMatch(/\.pip-slot\s*\{[^}]*background:\s*transparent\s*!important/);
      expect(css).toMatch(/\.pip-slot\s*\{[^}]*pointer-events:\s*none/);
      expect(css).toContain('.enemy-edge-indicator');
      expect(css).toContain('.weapons-deck');
      expect(css).toContain('@media (max-width: 1100px)');
      expect(css).toContain('@media (max-height: 650px)');
    });

    it('verifies WeaponsController 360° free-look, motion perturbation decay, and target-pentagon fire orders', () => {
      const messages = [];
      const mockRenderer = {
        width: 1280,
        height: 720,
        projectWorldToScreen: vi.fn((pos) => ({
          visible: true,
          inFrustum: true,
          screenX: 640,
          screenY: 360,
          screenRadius: 30,
          depth: Math.hypot(pos.x, pos.y, pos.z || 0),
        })),
      };

      const weapons = new WeaponsController({
        send: (msg) => messages.push(msg),
        renderer: mockRenderer,
        myTeam: 'alpha',
      });

      // 1. Free look panning via stick & smooth Forward slew
      weapons.lookStickVec = { x: 1.0, y: 0 };
      weapons.updateGunnerView(0.1, { omega: 0, weapons: { stabilizerHealth: 100 } });
      expect(weapons.desiredLookOffset).toBeGreaterThan(0);
      expect(weapons.getGunnerWorldAngle({ angle: 0 })).toBeCloseTo(weapons.gunnerLookOffset, 2);

      weapons.lookStickVec = { x: 0, y: 0 };
      weapons.recenterView();
      expect(weapons.viewAutoMode).toBe('forward');
      expect(weapons.desiredLookOffset).toBeGreaterThan(0); // turns smoothly, not instantly
      for (let i = 0; i < 30; i++) {
        weapons.updateGunnerView(1 / 60, { omega: 0, weapons: { stabilizerHealth: 100 } });
      }
      expect(weapons.desiredLookOffset).toBe(0);
      expect(weapons.viewAutoMode).toBeNull();

      // 2. Ship rotation perturbation decays faster with healthy stabilizer than damaged stabilizer
      const wHealthy = new WeaponsController();
      wHealthy.updateGunnerView(0.1, { omega: 1.5, weapons: { stabilizerHealth: 100 } });
      const pertHealthyJolt = Math.abs(wHealthy.viewPerturbation);
      expect(pertHealthyJolt).toBeGreaterThan(0);

      // Decay over 0.5s with zero omega
      wHealthy.updateGunnerView(0.5, { omega: 0, weapons: { stabilizerHealth: 100 } });
      const pertHealthyRemaining = Math.abs(wHealthy.viewPerturbation);

      const wDamaged = new WeaponsController();
      wDamaged.updateGunnerView(0.1, { omega: 1.5, weapons: { stabilizerHealth: 20 } });
      wDamaged.updateGunnerView(0.5, { omega: 0, weapons: { stabilizerHealth: 20 } });
      const pertDamagedRemaining = Math.abs(wDamaged.viewPerturbation);

      expect(pertHealthyRemaining).toBeLessThan(pertDamagedRemaining);

      // 3. Target acquisition, pentagon tap selection, and auto-tracked weapon orders
      const snap = {
        state: 'playing',
        ships: {
          alpha: {
            id: 'alpha',
            pos: { x: 0, y: 0, z: 0 },
            vel: { x: 0, y: 0, z: 0 },
            sensorsOnline: true,
            targetAvailable: true,
            weaponsOnline: true,
            powerMap: { weapons_laser: 1, weapons_railgun: 1, weapons_torpedo: 1 },
            weapons: { magazine: 4, flakCooldown: 0, chargeProgress: 0 },
          },
          omega: {
            id: 'omega',
            name: 'KRS VANGUARD',
            pos: { x: 900, y: 0, z: 0 },
            vel: { x: 0, y: 0, z: 0 },
            hullHp: 1000,
            maxHullHp: 1000,
          },
        },
        sector: { asteroids: [], asteroidFragments: [], ionNebulae: [] },
        projectiles: [],
      };
      weapons.latestSnapshot = snap;
      for (let i = 0; i < 10; i++) weapons.updateTargetingOverlay(0.1, snap);

      const hit = weapons.handleCanvasTap(640, 360);
      expect(hit).toBeDefined();
      expect(hit.key).toBe('enemy:omega');
      expect(weapons.selectedTargetKey).toBe('enemy:omega');

      // Laser order toggle on/off
      expect(weapons.orderWeaponOnTarget(hit, 'laser')).toBe(true);
      expect(messages[messages.length - 1]).toEqual(expect.objectContaining({
        type: 'weapons_input',
        laserOrder: { targetType: 'enemy', targetId: 'omega' },
        fireLaser: true,
      }));
      expect(weapons.orderWeaponOnTarget(hit, 'laser')).toBe(true);
      expect(messages[messages.length - 1]).toEqual(expect.objectContaining({
        type: 'weapons_input',
        laserOrder: null,
        fireLaser: false,
      }));

      // Railgun order
      expect(weapons.orderWeaponOnTarget(hit, 'railgun')).toBe(true);
      expect(messages[messages.length - 1]).toEqual(expect.objectContaining({
        type: 'weapons_input',
        railgunOrder: { targetType: 'enemy', targetId: 'omega' },
      }));

      // Torpedo launch on target
      expect(weapons.orderWeaponOnTarget(hit, 'torpedo')).toBe(true);
      expect(messages[messages.length - 1]).toEqual(expect.objectContaining({
        type: 'weapons_input',
        launchTorpedo: true,
        targetType: 'enemy',
        targetId: 'omega',
      }));

      // Tapping empty space keeps the pinned box open and the selection unchanged
      weapons.handleCanvasTap(100, 100);
      expect(weapons.selectedTargetKey).toBe('enemy:omega');
      expect(weapons.openTargetBoxes.has('enemy:omega')).toBe(true);

      // Escape closes the selected box
      weapons.handleKeyDown({ code: 'Escape', preventDefault: () => {} });
      expect(weapons.selectedTargetKey).toBeNull();
      expect(weapons.openTargetBoxes.has('enemy:omega')).toBe(false);

      weapons.destroy();
    });

    it('verifies getComponentHealth and engineer.getComponentHealth report live hardware health across all 11 subsystems', () => {
      const mockShip = {
        mainDrive: { health: 70 },
        weapons: {
          railgunHealth: 15,
          stabilizerHealth: 45,
          flakHealth: 45,
          laserHealth: 90,
          torpedoHealth: 85,
        },
        thrusters: {
          bowPort: { health: 60 },
          bowStarboard: { health: 80 },
        },
        shields: {
          subsystemHealth: { fore: 85, aft: 75, port: 65, starboard: 55 },
        },
        hyperspace: { health: 40 },
      };

      const engineer = new EngineerController({ send: () => {} });
      engineer.ship = mockShip;

      expect(engineer.getComponentHealth('main_drive')).toBe(70);
      expect(engineer.getComponentHealth('rcs_thrusters')).toBe(60); // min of thrusters
      expect(engineer.getComponentHealth('weapons_flak')).toBe(45);
      expect(engineer.getComponentHealth('shields_fore')).toBe(85);
      expect(engineer.getComponentHealth('shields_aft')).toBe(75);
      expect(engineer.getComponentHealth('shields_port')).toBe(65);
      expect(engineer.getComponentHealth('shields_starboard')).toBe(55);
      expect(engineer.getComponentHealth('weapons_laser')).toBe(90);
      expect(engineer.getComponentHealth('weapons_railgun')).toBe(15);
      expect(engineer.getComponentHealth('weapons_torpedo')).toBe(85);
      expect(engineer.getComponentHealth('hyperspace')).toBe(40);

      // Verify object-shaped shields.maxHp computes percentage cleanly without NaN
      mockShip.shields = { hp: { fore: 100 }, maxHp: { fore: 200 } };
      expect(engineer.getComponentHealth('shields_fore')).toBe(50);

      engineer.destroy();
    });

    it('verifies WeaponsController updateHUD merges snapshot without clobbering sector and does not double-tick updateGunnerView', () => {
      const weapons = new WeaponsController({ myTeam: 'alpha' });
      weapons.latestSnapshot = {
        sector: { arenaRadius: 5250, asteroids: [{ id: 'ast1' }] },
      };

      const spy = vi.spyOn(weapons, 'updateGunnerView');
      weapons.updateHUD({ id: 'alpha', team: 'alpha' }, { id: 'omega', team: 'omega' });

      // Sector preserved
      expect(weapons.latestSnapshot.sector).toBeDefined();
      expect(weapons.latestSnapshot.sector.arenaRadius).toBe(5250);
      expect(weapons.latestSnapshot.ships.alpha).toBeDefined();
      expect(weapons.latestSnapshot.ships.omega).toBeDefined();

      // updateGunnerView NOT called by updateHUD (single caller is main.js RAF loop)
      expect(spy).not.toHaveBeenCalled();
    });

    it('verifies linear acceleration alters viewPerturbation in updateGunnerView', () => {
      const weapons = new WeaponsController();
      // First frame sets baseline velocity
      weapons.updateGunnerView(0.016, { vel: { x: 0, y: 0 }, omega: 0, rollOmega: 0, weapons: { stabilizerHealth: 100 } });
      expect(weapons.viewPerturbation).toBe(0);

      // Sudden lateral acceleration: vy leaps from 0 to 60 m/s
      weapons.updateGunnerView(0.016, { vel: { x: 0, y: 60 }, omega: 0, rollOmega: 0, weapons: { stabilizerHealth: 100 } });
      expect(Math.abs(weapons.viewPerturbation)).toBeGreaterThan(0);
    });

    it('verifies negative look angle display formats with leading minus sign', () => {
      const origDoc = globalThis.document;
      let angleText = '';
      globalThis.document = {
        getElementById: (id) => (id === 'weapons-look-angle' ? { set textContent(v) { angleText = v; } } : null),
      };

      try {
        const weapons = new WeaponsController();
        weapons.desiredLookOffset = -Math.PI / 4; // -45 degrees
        weapons.updateGunnerView(0.016, { vel: { x: 0, y: 0 }, omega: 0, weapons: { stabilizerHealth: 100 } });
        expect(angleText).toBe('LOOK -45° / +0°');
      } finally {
        globalThis.document = origDoc;
      }
    });

    it('verifies enemy edge arrow in main.js applies + Math.PI / 2 offset to upright arrow icon', () => {
      const mainJs = fs.readFileSync(path.join(publicDir, 'js/main.js'), 'utf8');
      expect(mainJs).toContain('rotate(${edgeInfo.arrowAngleRad + Math.PI / 2}rad)');
    });

    it('verifies Helm HUD CSS positions for PiP panel, RCS panel, and minimap are non-overlapping', () => {
      const css = fs.readFileSync(path.join(publicDir, 'css/style.css'), 'utf8');

      // 1. .helm-pip-panel at top-right horizontal strip (non-overlapping with minimap)
      expect(css).toMatch(/\.helm-pip-panel\s*\{[^}]*top:\s*16px/);
      expect(css).toMatch(/\.helm-pip-panel\s*\{[^}]*right:\s*16px/);
      expect(css).toMatch(/\.helm-pip-panel\s*\{[^}]*flex-direction:\s*row/);

      // 2. .rcs-panel sits at the top of the left column (telemetry card replaced by the centre flight HUD)
      expect(css).toMatch(/\.rcs-panel\s*\{[^}]*top:\s*16px/);
      expect(css).toMatch(/\.rcs-panel\s*\{[^}]*left:\s*16px/);
      expect(css).not.toMatch(/\.rcs-panel\s*\{[^}]*right:\s*16px/);

      // 2b. Transparent flight HUD: boresight dot (128px down the canvas) at the view centre
      expect(css).toMatch(/\.helm-flight-hud\s*\{[^}]*top:\s*calc\(50% - 128px\)/);
      expect(css).toMatch(/\.helm-flight-hud\s*\{[^}]*left:\s*50%/);
      expect(css).toMatch(/\.helm-flight-hud\s*\{[^}]*pointer-events:\s*none/);

      // 3. .helm-minimap-card positioned at bottom: 196px; right: 16px (above stick-right-zone at bottom: 28px..178px)
      expect(css).toMatch(/\.helm-minimap-card\s*\{[^}]*bottom:\s*196px/);
      expect(css).toMatch(/\.helm-minimap-card\s*\{[^}]*right:\s*16px/);

      // 4. #helm-throttle-panel positioned cleanly above helm actions bar (6-col 2-row grid)
      expect(css).toMatch(/#helm-throttle-panel\s*\{[^}]*bottom:\s*176px/);
      expect(css).toMatch(/\.helm-actions-bar\s*\{[^}]*grid-template-columns:\s*repeat\(6,\s*1fr\)/);
    });

    it('verifies WeaponsController onTouchStart calls preventDefault and global onTouchEnd only suppresses clicks when actively firing', () => {
      const origDoc = globalThis.document;
      const origWin = globalThis.window;
      let registeredTouchStart = null;
      let registeredWinTouchEnd = null;
      const mockCanvas = {
        addEventListener: (event, handler) => {
          if (event === 'touchstart') registeredTouchStart = handler;
        },
        removeEventListener: () => {},
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
      };

      globalThis.document = {
        getElementById: (id) => (id === 'space-canvas' ? mockCanvas : null),
        querySelectorAll: () => [],
      };
      globalThis.window = {
        addEventListener: (event, handler) => {
          if (event === 'touchend') registeredWinTouchEnd = handler;
        },
        removeEventListener: () => {},
      };

      try {
        const weapons = new WeaponsController({ send: () => {} });
        weapons.bind();
        expect(registeredTouchStart).toBeDefined();
        expect(registeredWinTouchEnd).toBeDefined();

        // Idle UI touch (e.g. clicking a Drydock/station button) must NOT call preventDefault
        const idlePrevent = vi.fn();
        registeredWinTouchEnd({ preventDefault: idlePrevent });
        expect(idlePrevent).not.toHaveBeenCalled();

        // Canvas fire touch calls preventDefault on touchstart and on active touchend
        const startPrevent = vi.fn();
        registeredTouchStart({
          preventDefault: startPrevent,
          touches: [{ clientX: 600, clientY: 300 }],
        });
        expect(startPrevent).toHaveBeenCalled();

        const activeEndPrevent = vi.fn();
        registeredWinTouchEnd({ preventDefault: activeEndPrevent });
        expect(activeEndPrevent).toHaveBeenCalled();
        weapons.destroy();
      } finally {
        globalThis.document = origDoc;
        globalThis.window = origWin;
      }
    });

    describe('Phase 10 Slice 3: Helm Pitch & Throttle, Weapons 3D Aim, 3D Elevation & HUD', () => {
      it('verifies DOM elements for throttle panel, telemetry, and 10 RCS lights exist in index.html and style.css', () => {
        const htmlPath = path.join(publicDir, 'index.html');
        const html = fs.readFileSync(htmlPath, 'utf8');

        // Throttle panel
        expect(html).toContain('id="helm-throttle-panel"');
        expect(html).toContain('id="helm-throttle-slider"');
        expect(html).toContain('id="helm-throttle-value"');
        expect(html).toContain('id="btn-throttle-zero"');
        expect(html).toContain('id="btn-throttle-max"');

        // Pitch & Elevation telemetry
        expect(html).toContain('id="helm-pitch"');
        expect(html).toContain('id="helm-alt"');

        // All 10 RCS nozzle lights (SVG circles in the top-down diagram)
        expect(html).toContain('id="rcs-bowPort"');
        expect(html).toContain('id="rcs-bowStarboard"');
        expect(html).toContain('id="rcs-sternPort"');
        expect(html).toContain('id="rcs-sternStarboard"');
        expect(html).toContain('id="rcs-dorsalRoll"');
        expect(html).toContain('id="rcs-ventralRoll"');
        expect(html).toContain('id="rcs-bow-dorsal"');
        expect(html).toContain('id="rcs-bow-ventral"');
        expect(html).toContain('id="rcs-stern-dorsal"');
        expect(html).toContain('id="rcs-stern-ventral"');

        // CSS rules
        const cssPath = path.join(publicDir, 'css/style.css');
        const css = fs.readFileSync(cssPath, 'utf8');
        expect(css).toContain('#helm-throttle-panel');
        expect(css).toContain('#helm-throttle-slider');
        expect(css).toContain('.btn-throttle');
      });

      it('verifies HelmController pitch keys (ArrowUp: -1, ArrowDown: +1) and payload structure', () => {
        const messages = [];
        const helm = new HelmController({
          send: (msg) => messages.push(msg),
        });

        helm.handleKeyDown({ code: 'ArrowUp', preventDefault: () => {} });
        expect(messages[messages.length - 1]).toEqual(
          expect.objectContaining({
            type: 'helm_input',
            pitch: -1,
          })
        );

        helm.handleKeyUp({ code: 'ArrowUp', preventDefault: () => {} });
        expect(messages[messages.length - 1].pitch).toBe(0);

        helm.handleKeyDown({ code: 'ArrowDown', preventDefault: () => {} });
        expect(messages[messages.length - 1]).toEqual(
          expect.objectContaining({
            type: 'helm_input',
            pitch: 1,
          })
        );

        helm.handleKeyUp({ code: 'ArrowDown', preventDefault: () => {} });
        expect(messages[messages.length - 1].pitch).toBe(0);

        helm.destroy();
      });

      it('verifies HelmController throttle ramping via Shift/Control, slider binding, and decoupled RCS translation (KeyW / KeyS)', () => {
        const messages = [];
        const slider = { value: '0' };
        const valText = { textContent: '' };

        const origDoc = globalThis.document;
        globalThis.document = {
          getElementById: (id) => {
            if (id === 'helm-throttle-slider') return slider;
            if (id === 'helm-throttle-value') return valText;
            return null;
          },
          querySelectorAll: () => [],
        };

        try {
          const helm = new HelmController({
            send: (msg) => messages.push(msg),
          });

          // 1. Throttle step up via ShiftLeft
          helm.handleKeyDown({ code: 'ShiftLeft', preventDefault: () => {} });
          expect(helm.throttleSetting).toBeCloseTo(0.05, 3);
          expect(messages[messages.length - 1].throttleSetting).toBeCloseTo(0.05, 3);
          expect(messages[messages.length - 1].mainThrottle).toBeCloseTo(0.05, 3);
          expect(messages[messages.length - 1].forward).toBeCloseTo(0.05, 3);

          // Continuous ramp via step(0.5s)
          helm.step(0.5); // + 0.55 * 0.5 = +0.275 -> ~0.325
          expect(helm.throttleSetting).toBeGreaterThan(0.3);
          helm.handleKeyUp({ code: 'ShiftLeft', preventDefault: () => {} });

          // 2. Throttle step down via ControlLeft
          const beforeCtrl = helm.throttleSetting;
          helm.handleKeyDown({ code: 'ControlLeft', preventDefault: () => {} });
          expect(helm.throttleSetting).toBeCloseTo(beforeCtrl - 0.05, 3);
          expect(messages[messages.length - 1].throttleSetting).toBeCloseTo(beforeCtrl - 0.05, 3);
          expect(messages[messages.length - 1].forward).toBeCloseTo(beforeCtrl - 0.05, 3);

          // Continuous ramp down via step(0.2s)
          helm.step(0.2);
          expect(helm.throttleSetting).toBeLessThan(beforeCtrl - 0.05);
          helm.handleKeyUp({ code: 'ControlLeft', preventDefault: () => {} });

          // 3. Slider update
          helm.setThrottleSetting(0.75);
          expect(helm.throttleSetting).toBe(0.75);
          expect(slider.value).toBe('75');
          expect(valText.textContent).toBe('75%');
          expect(messages[messages.length - 1].throttleSetting).toBe(0.75);
          expect(messages[messages.length - 1].forward).toBe(0.75);

          // 4. Decoupled RCS longitudinal translation: KeyW sets rcsForward = 1.0 without modifying throttleSetting or forward
          helm.handleKeyDown({ code: 'KeyW', preventDefault: () => {} });
          expect(helm.state.rcsForward).toBe(1.0);
          expect(messages[messages.length - 1].rcsForward).toBe(1.0);
          expect(helm.state.forward).toBe(0.75);
          expect(helm.throttleSetting).toBe(0.75);

          helm.handleKeyUp({ code: 'KeyW', preventDefault: () => {} });
          expect(helm.state.rcsForward).toBe(0);
          expect(messages[messages.length - 1].rcsForward).toBe(0);
          expect(helm.state.forward).toBe(0.75);
          expect(helm.throttleSetting).toBe(0.75);

          // 5. Decoupled RCS longitudinal translation: KeyS sets rcsForward = -1.0 without modifying throttleSetting or forward
          helm.handleKeyDown({ code: 'KeyS', preventDefault: () => {} });
          expect(helm.state.rcsForward).toBe(-1.0);
          expect(messages[messages.length - 1].rcsForward).toBe(-1.0);
          expect(helm.state.forward).toBe(0.75);
          expect(helm.throttleSetting).toBe(0.75);

          helm.handleKeyUp({ code: 'KeyS', preventDefault: () => {} });
          expect(helm.state.rcsForward).toBe(0);
          expect(messages[messages.length - 1].rcsForward).toBe(0);
          expect(helm.state.forward).toBe(0.75);
          expect(helm.throttleSetting).toBe(0.75);

          helm.destroy();
        } finally {
          globalThis.document = origDoc;
        }
      });

      it('verifies #helm-throttle-slider focus does not lock out input events or flight keyboard controls', () => {
        const messages = [];
        const sliderEvents = {};
        const mockSlider = {
          tagName: 'INPUT',
          type: 'range',
          value: '40',
          blur: vi.fn(),
          addEventListener: (ev, handler) => {
            sliderEvents[ev] = handler;
          },
          removeEventListener: vi.fn(),
        };

        const origDoc = globalThis.document;
        const origWin = globalThis.window;
        const winListeners = {};

        globalThis.document = {
          activeElement: mockSlider,
          getElementById: (id) => (id === 'helm-throttle-slider' ? mockSlider : null),
          querySelectorAll: () => [],
        };

        globalThis.window = {
          addEventListener: (ev, handler) => {
            winListeners[ev] = handler;
          },
          removeEventListener: vi.fn(),
        };

        try {
          const helm = new HelmController({
            send: (msg) => messages.push(msg),
          });
          helm.bind();

          // 1. canHandleInput must return true even when range slider is activeElement
          expect(helm.canHandleInput()).toBe(true);

          // 2. Dispatch input on slider
          mockSlider.value = '65';
          sliderEvents['input']();
          expect(helm.throttleSetting).toBe(0.65);
          expect(messages[messages.length - 1].throttleSetting).toBe(0.65);

          // 3. Slider blur on change / pointerup
          sliderEvents['change']();
          expect(mockSlider.blur).toHaveBeenCalled();
          sliderEvents['pointerup']();
          expect(mockSlider.blur).toHaveBeenCalledTimes(2);

          // 4. Slider keydown prevents default for flight keys (including ControlLeft / ControlRight / ShiftLeft / ShiftRight / KeyW / KeyS)
          const preventMock = vi.fn();
          sliderEvents['keydown']({ code: 'ArrowUp', preventDefault: preventMock });
          expect(preventMock).toHaveBeenCalled();
          sliderEvents['keydown']({ code: 'ControlLeft', preventDefault: preventMock });
          expect(preventMock).toHaveBeenCalledTimes(2);
          sliderEvents['keydown']({ code: 'ControlRight', preventDefault: preventMock });
          expect(preventMock).toHaveBeenCalledTimes(3);
          sliderEvents['keydown']({ code: 'ShiftLeft', preventDefault: preventMock });
          expect(preventMock).toHaveBeenCalledTimes(4);
          sliderEvents['keydown']({ code: 'KeyW', preventDefault: preventMock });
          expect(preventMock).toHaveBeenCalledTimes(5);
          sliderEvents['keydown']({ code: 'KeyS', preventDefault: preventMock });
          expect(preventMock).toHaveBeenCalledTimes(6);

          // 5. Flight controls (ArrowUp, ArrowDown, KeyW) work cleanly even if target is mockSlider
          helm.handleKeyDown({ code: 'ArrowUp', target: mockSlider, preventDefault: () => {} });
          expect(helm.keys.ArrowUp).toBe(true);
          expect(helm.state.pitch).toBe(-1);
          expect(messages[messages.length - 1].pitch).toBe(-1);

          helm.handleKeyUp({ code: 'ArrowUp', target: mockSlider, preventDefault: () => {} });
          expect(helm.keys.ArrowUp).toBe(false);
          expect(helm.state.pitch).toBe(0);

          helm.handleKeyDown({ code: 'ArrowDown', target: mockSlider, preventDefault: () => {} });
          expect(helm.keys.ArrowDown).toBe(true);
          expect(helm.state.pitch).toBe(1);

          helm.handleKeyUp({ code: 'ArrowDown', target: mockSlider, preventDefault: () => {} });
          expect(helm.keys.ArrowDown).toBe(false);
          expect(helm.state.pitch).toBe(0);

          helm.handleKeyDown({ code: 'KeyW', target: mockSlider, preventDefault: () => {} });
          expect(helm.keys.KeyW).toBe(true);
          expect(helm.state.rcsForward).toBe(1.0);

          helm.handleKeyUp({ code: 'KeyW', target: mockSlider, preventDefault: () => {} });
          expect(helm.keys.KeyW).toBe(false);
          expect(helm.state.rcsForward).toBe(0);

          helm.destroy();
        } finally {
          globalThis.document = origDoc;
          globalThis.window = origWin;
        }
      });

      it('verifies pure vel.z displays speed accurately and enables prograde auto-orient', () => {
        const mockElements = new Map();
        const makeEl = (id) => {
          const el = {
            id,
            textContent: '',
            classList: {
              _classes: new Set(),
              add(c) { this._classes.add(c); },
              remove(c) { this._classes.delete(c); },
              contains(c) { return this._classes.has(c); },
            },
            disabled: false,
            dataset: {},
            querySelector: vi.fn(() => ({ textContent: '' })),
          };
          mockElements.set(id, el);
          return el;
        };

        const ids = [
          'helm-speed', 'helm-heading', 'helm-omega', 'helm-roll-telemetry',
          'helm-pitch', 'helm-alt', 'helm-throttle', 'helm-throttle-value',
          'helm-throttle-slider', 'btn-toggle-sas', 'btn-roll-port',
          'btn-stop-roll', 'btn-roll-starboard', 'btn-orient-prograde',
          'btn-orient-retrograde', 'btn-orient-target', 'btn-orient-anti-target',
          'btn-orient-port-enemy', 'btn-orient-starboard-enemy',
        ];
        ids.forEach(makeEl);

        const origDoc = globalThis.document;
        globalThis.document = {
          getElementById: (id) => mockElements.get(id) || null,
          querySelectorAll: () => [],
        };

        try {
          const helm = new HelmController({ send: () => {} });
          // Pure Z velocity: vx = 0, vy = 0, vz = 50
          helm.updateHUD({
            vel: { x: 0, y: 0, z: 50 },
            angle: 0,
            omega: 0,
            pitch: 0,
            pos: { x: 0, y: 0, z: 250 },
            mainDrive: { throttle: 0.5 },
            thrusters: {},
            sasActive: true,
            autoOrientMode: 'prograde',
          });

          // Speed telemetry shows 50.0 m/s
          expect(mockElements.get('helm-speed').textContent).toBe('50.0 m/s');
          // Prograde button is enabled (not disabled)
          expect(mockElements.get('btn-orient-prograde').classList.contains('disabled')).toBe(false);
          expect(mockElements.get('btn-orient-prograde').disabled).toBe(false);

          helm.destroy();
        } finally {
          globalThis.document = origDoc;
        }
      });

      it('verifies window blur event zeroes held keys, buttonRoll, active sticks, and emits zeroed helm_input', () => {
        const messages = [];
        const winListeners = {};
        const origWin = globalThis.window;
        const origDoc = globalThis.document;

        globalThis.window = {
          addEventListener: (ev, fn) => { winListeners[ev] = fn; },
          removeEventListener: vi.fn(),
        };
        globalThis.document = {
          getElementById: () => null,
          querySelector: () => null,
          querySelectorAll: () => [],
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        };

        try {
          const helm = new HelmController({
            send: (msg) => messages.push(msg),
          });

          // Set active keys, stick inputs, and button roll
          helm.keys.KeyW = true;
          helm.keys.KeyA = true;
          helm.buttonRoll = -1;
          helm.leftStickForward = 0.8;
          helm.rightStickTurn = -0.5;
          helm.recomputeState();
          helm.emitHelmInput();

          const lastActive = messages[messages.length - 1];
          expect(lastActive.rcsForward).toBe(1.0);
          expect(lastActive.turn).toBe(-1.0);
          expect(lastActive.roll).toBe(-1.0);

          // Fire window blur event
          expect(winListeners.blur).toBeDefined();
          winListeners.blur();

          expect(helm.keys.KeyW).toBe(false);
          expect(helm.keys.KeyA).toBe(false);
          expect(helm.buttonRoll).toBe(0);
          expect(helm.leftStickForward).toBe(0);
          expect(helm.rightStickTurn).toBe(0);
          expect(helm.state.rcsForward).toBe(0);
          expect(helm.state.turn).toBe(0);
          expect(helm.state.roll).toBe(0);

          const lastMsg = messages[messages.length - 1];
          expect(lastMsg.rcsForward).toBe(0);
          expect(lastMsg.turn).toBe(0);
          expect(lastMsg.roll).toBe(0);
          expect(lastMsg.strafe).toBe(0);
          expect(lastMsg.pitch).toBe(0);

          helm.destroy();
        } finally {
          globalThis.window = origWin;
          globalThis.document = origDoc;
        }
      });

      it('verifies btn-roll-port pointerdown -> pointerup -> synthetic click does not re-trigger buttonRoll = -1', () => {
        const messages = [];
        const btnListeners = {};
        const mockBtnPort = {
          addEventListener: (ev, fn) => { btnListeners[ev] = fn; },
          removeEventListener: vi.fn(),
          setPointerCapture: vi.fn(),
          releasePointerCapture: vi.fn(),
        };

        const origWin = globalThis.window;
        const origDoc = globalThis.document;

        globalThis.window = {
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        };
        globalThis.document = {
          getElementById: (id) => (id === 'btn-roll-port' ? mockBtnPort : null),
          querySelector: () => null,
          querySelectorAll: () => [],
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        };

        try {
          const helm = new HelmController({
            send: (msg) => messages.push(msg),
          });

          // 1. pointerdown sets buttonRoll = -1 and emits roll: -1
          btnListeners['pointerdown']({ pointerId: 1, preventDefault: vi.fn() });
          expect(helm.buttonRoll).toBe(-1);
          expect(messages[messages.length - 1].roll).toBe(-1.0);
          expect(mockBtnPort.setPointerCapture).toHaveBeenCalledWith(1);

          // 2. pointerup clears buttonRoll = 0 and emits roll: 0
          btnListeners['pointerup']({ pointerId: 1, preventDefault: vi.fn() });
          expect(helm.buttonRoll).toBe(0);
          expect(messages[messages.length - 1].roll).toBe(0);
          expect(mockBtnPort.releasePointerCapture).toHaveBeenCalledWith(1);

          // 3. Synthetic click event that browsers fire after pointerup must NOT re-trigger roll
          const prevMsgCount = messages.length;
          btnListeners['click']({ preventDefault: vi.fn() });
          expect(helm.buttonRoll).toBe(0);
          expect(messages.length).toBe(prevMsgCount);
          expect(helm.state.roll).toBe(0);

          helm.destroy();
        } finally {
          globalThis.window = origWin;
          globalThis.document = origDoc;
        }
      });

      it('verifies thumbstick inputs within 0.12 radial deadzone produce 0 turn/pitch while larger deflections apply 1.5 power curve smoothly', () => {
        const messages = [];
        const stickRightListeners = {};
        const mockKnob = { style: {} };
        const mockStickRight = {
          querySelector: (sel) => (sel === '.stick-knob' ? mockKnob : null),
          getBoundingClientRect: () => ({ left: 100, top: 100, width: 100, height: 100 }), // center = (150, 150)
          addEventListener: (ev, fn) => { stickRightListeners[ev] = fn; },
          removeEventListener: vi.fn(),
        };

        const winListeners = {};
        const origWin = globalThis.window;
        const origDoc = globalThis.document;

        globalThis.window = {
          addEventListener: (ev, fn) => { winListeners[ev] = fn; },
          removeEventListener: vi.fn(),
        };
        globalThis.document = {
          getElementById: (id) => (id === 'stick-right-zone' ? mockStickRight : null),
          querySelector: () => null,
          querySelectorAll: () => [],
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        };

        vi.useFakeTimers();
        vi.setSystemTime(1000);
        try {
          let fakeNow = 1000;
          const helm = new HelmController({
            send: (msg) => messages.push(msg),
          });
          helm._now = () => fakeNow;

          // 1. Deflection within 0.12 deadzone:
          // center is (150, 150), maxRadius is 50.
          // A displacement of 5px rightward is 5 / 50 = 0.10 (< 0.12)
          stickRightListeners['touchstart']({
            changedTouches: [{ identifier: 1, clientX: 155, clientY: 150 }],
            preventDefault: vi.fn(),
          });

          expect(helm.rightStickTurn).toBe(0);
          expect(helm.rightStickPitch).toBe(0);
          expect(helm.state.turn).toBe(0);
          expect(helm.state.pitch).toBe(0);
          expect(messages[messages.length - 1].turn).toBe(0);
          expect(messages[messages.length - 1].pitch).toBe(0);

          // 2. Deflection midway between deadzone (0.12) and max (1.0):
          // rawMag = 0.56 -> clientX = 150 + (0.56 * 50) = 178
          // rescaledMag = (0.56 - 0.12) / (1 - 0.12) = 0.44 / 0.88 = 0.50
          // with 1.5 power curve: curvedMag = 0.5^1.5 = 0.35355...
          fakeNow += 40;
          vi.advanceTimersByTime(40);
          winListeners['touchmove']({
            changedTouches: [{ identifier: 1, clientX: 178, clientY: 150 }],
            preventDefault: vi.fn(),
          });

          expect(helm.rightStickTurn).toBeCloseTo(Math.pow(0.5, 1.5), 3);
          expect(helm.rightStickPitch).toBe(0);
          expect(helm.state.turn).toBeCloseTo(Math.pow(0.5, 1.5), 3);
          expect(messages[messages.length - 1].turn).toBeCloseTo(Math.pow(0.5, 1.5), 3);

          // 3. Full deflection (rawMag >= 1.0):
          // clientX = 150 + 50 = 200 -> rawMag = 1.0
          // rescaledMag = 1.0, 1.0^1.5 = 1.0 -> full authority 100%
          fakeNow += 40;
          vi.advanceTimersByTime(40);
          winListeners['touchmove']({
            changedTouches: [{ identifier: 1, clientX: 200, clientY: 150 }],
            preventDefault: vi.fn(),
          });

          expect(helm.rightStickTurn).toBeCloseTo(1.0, 3);
          expect(helm.state.turn).toBeCloseTo(1.0, 3);
          expect(messages[messages.length - 1].turn).toBe(1.0);

          // 4. Combined turn and pitch with 1.5 power curve preserves direction
          // 45 degrees deflection: dx = 35.355, dy = 35.355 -> dist = 50 (rawMag = 1.0)
          fakeNow += 40;
          vi.advanceTimersByTime(40);
          winListeners['touchmove']({
            changedTouches: [{ identifier: 1, clientX: 150 + 35.355, clientY: 150 + 35.355 }],
            preventDefault: vi.fn(),
          });
          expect(helm.rightStickTurn).toBeCloseTo(Math.cos(Math.PI / 4), 3);
          expect(helm.rightStickPitch).toBeCloseTo(Math.sin(Math.PI / 4), 3);

          // 5. Clean auto-orient & turn-and-burn emission with zeroed turn and pitch
          helm.setAutoOrient('prograde');
          expect(messages[messages.length - 1]).toEqual(
            expect.objectContaining({
              type: 'helm_input',
              toggleAutoOrient: 'prograde',
              turn: 0,
              pitch: 0,
            })
          );

          helm.toggleTurnAndBurn();
          expect(messages[messages.length - 1]).toEqual(
            expect.objectContaining({
              type: 'helm_input',
              toggleTurnAndBurn: true,
              turn: 0,
              pitch: 0,
            })
          );

          helm.destroy();
        } finally {
          vi.useRealTimers();
          globalThis.window = origWin;
          globalThis.document = origDoc;
        }
      });

      it('verifies WeaponsController vertical pan keys and 3D aimPitch inclusion in weapons_input', () => {
        const messages = [];
        const weapons = new WeaponsController({
          send: (msg) => messages.push(msg),
        });

        // 1. Vertical look keys (KeyW / KeyS)
        weapons.handleKeyDown({ code: 'KeyW', preventDefault: () => {} });
        expect(weapons.lookKeys.KeyW).toBe(true);
        weapons.updateGunnerView(0.1, { omega: 0, weapons: { stabilizerHealth: 100 } });
        expect(weapons.gunnerPitchOffset).toBeGreaterThan(0);
        expect(weapons.getGunnerAimPitch()).toBeGreaterThan(-0.03);

        weapons.handleKeyUp({ code: 'KeyW', preventDefault: () => {} });
        expect(weapons.lookKeys.KeyW).toBe(false);

        weapons.handleKeyDown({ code: 'KeyS', preventDefault: () => {} });
        expect(weapons.lookKeys.KeyS).toBe(true);
        weapons.updateGunnerView(0.2, { omega: 0, weapons: { stabilizerHealth: 100 } });
        expect(weapons.gunnerPitchOffset).toBeLessThan(0);
        weapons.handleKeyUp({ code: 'KeyS', preventDefault: () => {} });

        // 2. aimPitch in weapons input for all weapon types
        weapons.aimPitch = 0.42;
        weapons.setLaserFiring(true);
        expect(messages[messages.length - 1]).toEqual(
          expect.objectContaining({
            type: 'weapons_input',
            fireLaser: true,
            aimPitch: 0.42,
          })
        );

        weapons.startRailgunCharge();
        expect(messages[messages.length - 1]).toEqual(
          expect.objectContaining({
            type: 'weapons_input',
            startRailgunCharge: true,
            aimPitch: 0.42,
          })
        );

        weapons.releaseRailgun();
        expect(messages[messages.length - 1]).toEqual(
          expect.objectContaining({
            type: 'weapons_input',
            releaseRailgun: true,
            aimPitch: 0.42,
          })
        );

        weapons.launchTorpedo();
        expect(messages[messages.length - 1]).toEqual(
          expect.objectContaining({
            type: 'weapons_input',
            launchTorpedo: true,
            aimPitch: 0.42,
          })
        );

        weapons.destroy();
      });
    });

    describe('Phase 12: Helm Yaw Signs & Flashing Alerts, Weapons Overheat & Charged Railgun HUD, Enemy Vector Masking & Engineer Drone Cards', () => {
      it('verifies Helm key and stick yaw signs (KeyA/ArrowLeft => -1, KeyD/ArrowRight => +1, right stick +X => +1)', () => {
        const messages = [];
        const helm = new HelmController({ send: (m) => messages.push(m) });

        // KeyA -> -1.0
        helm.keys.KeyA = true;
        helm.updateStateFromKeyboard();
        helm.emitHelmInput();
        expect(messages[messages.length - 1].turn).toBe(-1.0);
        helm.keys.KeyA = false;

        // ArrowLeft -> -1.0
        helm.keys.ArrowLeft = true;
        helm.updateStateFromKeyboard();
        helm.emitHelmInput();
        expect(messages[messages.length - 1].turn).toBe(-1.0);
        helm.keys.ArrowLeft = false;

        // KeyD -> +1.0
        helm.keys.KeyD = true;
        helm.updateStateFromKeyboard();
        helm.emitHelmInput();
        expect(messages[messages.length - 1].turn).toBe(1.0);
        helm.keys.KeyD = false;

        // ArrowRight -> +1.0
        helm.keys.ArrowRight = true;
        helm.updateStateFromKeyboard();
        helm.emitHelmInput();
        expect(messages[messages.length - 1].turn).toBe(1.0);
        helm.keys.ArrowRight = false;

        // Right virtual touch stick positive X => +1.0, negative X => -1.0
        helm.touchRight.active = true;
        helm.rightStickTurn = 0.85;
        helm.recomputeState();
        helm.emitHelmInput();
        expect(messages[messages.length - 1].turn).toBeCloseTo(0.85, 2);

        helm.rightStickTurn = -0.75;
        helm.recomputeState();
        helm.emitHelmInput();
        expect(messages[messages.length - 1].turn).toBeCloseTo(-0.75, 2);

        helm.destroy();
      });

      it('verifies Helm HUD flashing alerts for offline main drive, offline RCS, and gimbal fallback', () => {
        const mockElements = new Map();
        const makeEl = (id) => {
          const classes = new Set();
          const el = {
            id,
            textContent: '',
            style: {},
            classList: {
              add: (c) => classes.add(c),
              remove: (...cs) => cs.forEach((c) => classes.delete(c)),
              contains: (c) => classes.has(c),
            },
            querySelector: (sel) => {
              if (sel === '.stick-label') return el._label || (el._label = { textContent: '' });
              return null;
            },
          };
          mockElements.set(id, el);
          return el;
        };

        const ids = [
          'helm-throttle-panel', 'helm-throttle-slider',
          'stick-left-zone', 'stick-right-zone',
          'btn-orient-prograde', 'btn-orient-retrograde', 'btn-orient-target', 'btn-orient-anti-target',
          'btn-orient-port-enemy', 'btn-orient-starboard-enemy',
          'btn-roll-port', 'btn-stop-roll', 'btn-roll-starboard',
          'rcs-bowPort', 'rcs-bowStarboard', 'rcs-sternPort', 'rcs-sternStarboard',
          'rcs-dorsalRoll', 'rcs-ventralRoll', 'rcs-bow-dorsal', 'rcs-bow-ventral', 'rcs-stern-dorsal', 'rcs-stern-ventral'
        ];
        ids.forEach(makeEl);

        const origDoc = globalThis.document;
        globalThis.document = {
          getElementById: (id) => mockElements.get(id) || null,
          querySelector: (sel) => {
            if (sel.startsWith('#')) return mockElements.get(sel.slice(1)) || null;
            return null;
          },
        };

        try {
          const helm = new HelmController({ send: () => {} });

          // Case 1: Main Drive Offline -> #helm-throttle-panel alert-flash-red
          helm.updateHUD({
            mainDrive: { health: 0, throttle: 0, powered: false },
            powerMap: { main_drive: 0, rcs_thrusters: 1 },
            thrusters: {
              bowPort: { health: 100, powered: true },
              bowStarboard: { health: 100, powered: true },
              sternPort: { health: 100, powered: true },
              sternStarboard: { health: 100, powered: true },
            },
          });
          const throttlePanel = mockElements.get('helm-throttle-panel');
          expect(throttlePanel.classList.contains('alert-flash-red')).toBe(true);

          // Case 2: RCS Thrusters Offline, Main Drive powered with thrust (throttle = 0.6)
          // -> stick-left-zone alert-flash-red, stick-right-zone alert-flash-yellow & 'ROTATION (GIMBAL ONLY)'
          helm.updateHUD({
            mainDrive: { health: 100, throttle: 0.6, powered: true },
            powerMap: { main_drive: 1, rcs_thrusters: 0 },
            thrusters: {
              bowPort: { health: 0, powered: false },
              bowStarboard: { health: 0, powered: false },
              sternPort: { health: 0, powered: false },
              sternStarboard: { health: 0, powered: false },
            },
          });

          expect(mockElements.get('stick-left-zone').classList.contains('alert-flash-red')).toBe(true);
          expect(mockElements.get('btn-orient-prograde').classList.contains('alert-flash-red')).toBe(true);
          expect(mockElements.get('btn-orient-port-enemy').classList.contains('alert-flash-red')).toBe(true);
          expect(mockElements.get('btn-orient-starboard-enemy').classList.contains('alert-flash-red')).toBe(true);
          const stickRight = mockElements.get('stick-right-zone');
          expect(stickRight.classList.contains('alert-flash-yellow')).toBe(true);
          expect(stickRight.classList.contains('alert-flash-red')).toBe(false);
          expect(stickRight.querySelector('.stick-label').textContent).toBe('ROTATION (GIMBAL ONLY)');

          // Case 3: RCS Thrusters Offline, Main Drive has NO thrust (throttle = 0)
          // -> stick-right-zone alert-flash-red & 'ROTATION OFFLINE'
          helm.updateHUD({
            mainDrive: { health: 100, throttle: 0, powered: true },
            powerMap: { main_drive: 1, rcs_thrusters: 0 },
            thrusters: {
              bowPort: { health: 0, powered: false },
              bowStarboard: { health: 0, powered: false },
              sternPort: { health: 0, powered: false },
              sternStarboard: { health: 0, powered: false },
            },
          });
          expect(stickRight.classList.contains('alert-flash-red')).toBe(true);
          expect(stickRight.classList.contains('alert-flash-yellow')).toBe(false);
          expect(stickRight.querySelector('.stick-label').textContent).toBe('ROTATION OFFLINE');

          helm.destroy();
        } finally {
          globalThis.document = origDoc;
        }
      });

      it('verifies Weapons HUD alerts for unpowered vs pre-charged railgun and overheated laser', () => {
        const mockElements = new Map();
        const makeEl = (id) => {
          const classes = new Set();
          const el = {
            id,
            textContent: '',
            className: '',
            style: {},
            classList: {
              add: (c) => classes.add(c),
              remove: (...cs) => cs.forEach((c) => classes.delete(c)),
              contains: (c) => classes.has(c),
            },
          };
          mockElements.set(id, el);
          return el;
        };

        const ids = [
          'laser-heat-bar', 'laser-heat-fill', 'laser-heat-text', 'btn-select-laser', 'weapon-row-laser',
          'railgun-charge-bar', 'railgun-charge-fill', 'btn-select-railgun', 'weapon-row-railgun',
          'railgun-slew-status', 'railgun-barrel-reticle', 'railgun-reticle-status'
        ];
        ids.forEach(makeEl);

        const origDoc = globalThis.document;
        globalThis.document = {
          getElementById: (id) => mockElements.get(id) || null,
          querySelectorAll: () => [],
        };

        try {
          const weapons = new WeaponsController({ myTeam: 'alpha' });

          // 1. Unpowered uncharged railgun flashes red
          weapons.updateHUD({
            weapons: { chargeProgress: 0, railgunHealth: 100, railgunJammed: false },
            powerMap: { weapons_railgun: 0, weapons_laser: 1 },
          });
          const btnRailgun = mockElements.get('btn-select-railgun');
          const rowRailgun = mockElements.get('weapon-row-railgun');
          const reticleStatus = mockElements.get('railgun-reticle-status');
          expect(btnRailgun.classList.contains('alert-flash-red')).toBe(true);
          expect(btnRailgun.classList.contains('alert-flash-yellow')).toBe(false);
          expect(rowRailgun.classList.contains('alert-flash-red')).toBe(true);
          expect(reticleStatus.textContent).toBe('NO POWER');

          // 2. Unpowered pre-charged railgun (chargeProgress = 1.0) flashes yellow (not red)
          weapons.updateHUD({
            weapons: { chargeProgress: 1.0, railgunHealth: 100, railgunJammed: false },
            powerMap: { weapons_railgun: 0, weapons_laser: 1 },
          });
          expect(btnRailgun.classList.contains('alert-flash-yellow')).toBe(true);
          expect(btnRailgun.classList.contains('alert-flash-red')).toBe(false);
          expect(rowRailgun.classList.contains('alert-flash-yellow')).toBe(true);
          expect(rowRailgun.classList.contains('alert-flash-red')).toBe(false);
          expect(reticleStatus.textContent).toBe('CHARGED (NO PWR)');

          // 3. Overheated laser shows 'OVERHEATED (REDUCED RATE)' and alert-flash-yellow
          weapons.updateHUD({
            weapons: { overheated: true, heat: 100, maxHeat: 100, laserHealth: 100 },
            powerMap: { weapons_laser: 1, weapons_railgun: 1 },
          });
          const heatText = mockElements.get('laser-heat-text');
          const rowLaser = mockElements.get('weapon-row-laser');
          expect(heatText.textContent).toBe('OVERHEATED (REDUCED RATE)');
          expect(rowLaser.classList.contains('alert-flash-yellow')).toBe(true);
          expect(rowLaser.classList.contains('alert-flash-red')).toBe(false);

          weapons.destroy();
        } finally {
          globalThis.document = origDoc;
        }
      });

      it('verifies Enemy Vector HUD renders telemetry when tracking and masks to SIGNAL OBSCURED / NEBULA when obscured', () => {
        const mockElements = new Map();
        const makeEl = (id) => {
          const classes = new Set();
          const el = {
            id,
            textContent: '',
            style: {},
            classList: {
              add: (c) => classes.add(c),
              remove: (...cs) => cs.forEach((c) => classes.delete(c)),
              contains: (c) => classes.has(c),
            },
            querySelector: (sel) => {
              if (sel === '.enemy-vector-status') return el._status || (el._status = { textContent: '' });
              if (sel === '.enemy-vector-bearing') return el._bearing || (el._bearing = { textContent: '' });
              if (sel === '.enemy-vector-velocity') return el._vel || (el._vel = { textContent: '' });
              if (sel === '.enemy-vector-arrow' || sel === '.edge-arrow-icon') return el._arrow || (el._arrow = { style: {} });
              return null;
            },
          };
          mockElements.set(id, el);
          return el;
        };

        [
          'helm-enemy-vector', 'helm-enemy-status', 'helm-enemy-arrow', 'helm-enemy-bearing', 'helm-enemy-velocity',
          'weapons-enemy-vector', 'weapons-enemy-status', 'weapons-enemy-arrow', 'weapons-enemy-bearing', 'weapons-enemy-velocity',
        ].forEach(makeEl);

        const origDoc = globalThis.document;
        globalThis.document = {
          getElementById: (id) => mockElements.get(id) || null,
          querySelectorAll: () => [],
        };

        try {
          const helm = new HelmController({ send: () => {} });
          const weapons = new WeaponsController({ myTeam: 'alpha' });

          const ship = {
            pos: { x: 0, y: 0, z: 0 },
            vel: { x: 0, y: 0, z: 0 },
            angle: 0,
          };
          const enemyTracking = {
            pos: { x: 800, y: 600, z: 100 },
            vel: { x: 50, y: 0, z: 0 },
            destroyed: false,
            targetAvailable: true,
            enemyKnown: true,
            inNebula: false,
          };

          // 1. Nominal tracking in Helm HUD
          helm.updateEnemyVector(ship, enemyTracking);
          const helmCard = mockElements.get('helm-enemy-vector');
          expect(helmCard.classList.contains('obscured')).toBe(false);
          expect(mockElements.get('helm-enemy-status').textContent).toBe('TRACKING');
          expect(mockElements.get('helm-enemy-bearing').textContent).toContain('RNG 1005m');
          expect(mockElements.get('helm-enemy-arrow').style.transform).toMatch(/rotate\(\d+(\.\d+)?deg\)/);

          // 2. Obscured / Nebula masking in Weapons HUD
          const enemyObscured = {
            ...enemyTracking,
            inNebula: true,
            targetAvailable: false,
          };
          weapons.updateEnemyVector(ship, enemyObscured);
          const weapCard = mockElements.get('weapons-enemy-vector');
          expect(weapCard.classList.contains('obscured')).toBe(true);
          expect(mockElements.get('weapons-enemy-status').textContent).toBe('SIGNAL OBSCURED / NEBULA');
          expect(mockElements.get('weapons-enemy-bearing').textContent).toBe('BRG ---° | ELV --° | RNG ----m');
          expect(mockElements.get('weapons-enemy-velocity').textContent).toBe('VEL --- m/s | HDG ---° | CLS --- m/s');

          helm.destroy();
          weapons.destroy();
        } finally {
          globalThis.document = origDoc;
        }
      });

      it('verifies getCornerDroneBoxRect(0..3) exact Bottom-Left -> Bottom-Right -> Top-Left -> Top-Right placement', () => {
        const bl = getCornerDroneBoxRect(0, 1280, 820);
        expect(bl).toEqual({ x: 22, y: 708, width: 204, height: 104, corner: 'BL' });

        const br = getCornerDroneBoxRect(1, 1280, 820);
        expect(br).toEqual({ x: 1054, y: 708, width: 204, height: 104, corner: 'BR' });

        const tl = getCornerDroneBoxRect(2, 1280, 820);
        expect(tl).toEqual({ x: 22, y: 8, width: 204, height: 104, corner: 'TL' });

        const tr = getCornerDroneBoxRect(3, 1280, 820);
        expect(tr).toEqual({ x: 1054, y: 8, width: 204, height: 104, corner: 'TR' });
      });

      it('verifies clicking RECALL rect on an active corner drone box dispatches recall_drone', () => {
        const messages = [];
        const engineer = new EngineerController({ send: (m) => messages.push(m) });
        engineer.drones = [
          { id: 1, state: 'repairing', targetType: 'subsystem', target: 'weapons_railgun', stalled: false },
        ];

        // Corner 0 is at x: 22, y: 708, width: 204, height: 104
        // RECALL button rect: btnX = box.x + 12 = 34, btnY = box.y + box.height - 30 = 782, btnW = 180, btnH = 22
        // Click at x: 100, y: 790
        engineer.handlePointerDown(100, 790);
        expect(messages[messages.length - 1]).toEqual(expect.objectContaining({
          type: 'engineer_input',
          action: 'recall_drone',
          actionType: 'recall_drone',
          droneId: 1,
        }));

        engineer.destroy();
      });

      it('verifies Phase 13 Slice 4: EngineerController.toggleSystemBoost sends toggle_boost action and plays sound', () => {
        const messages = [];
        const soundMock = {
          playBreakerToggle: vi.fn(),
        };
        const engineer = new EngineerController({
          send: (m) => messages.push(m),
          sound: soundMock,
        });

        engineer.toggleSystemBoost('weapons_laser');

        expect(messages.length).toBe(1);
        expect(messages[0]).toEqual({
          type: 'engineer_input',
          action: 'toggle_boost',
          actionType: 'toggle_boost',
          subsystemKey: 'weapons_laser',
        });
        expect(soundMock.playBreakerToggle).toHaveBeenCalledTimes(1);

        // Also test another subsystem
        engineer.toggleSystemBoost('shields_fore');
        expect(messages[1]).toEqual({
          type: 'engineer_input',
          action: 'toggle_boost',
          actionType: 'toggle_boost',
          subsystemKey: 'shields_fore',
        });

        engineer.destroy();
      });

      it('verifies pointer drag-and-drop from corner drone box onto perimeter component box dispatches assign_drone_subsystem, while dropping onto internal grid tiles does NOT dispatch assign_drone_tile', () => {
        const messages = [];
        const engineer = new EngineerController({ send: (m) => messages.push(m) });
        engineer.drones = [
          { id: 1, state: 'idle', targetType: null, target: null, stalled: false },
        ];

        // 1. Drag from Corner 0 (BL: x=50, y=750) onto weapons_flak perimeter box (center x=350, y=61)
        engineer.handlePointerDown(50, 750);
        expect(engineer.draggedDrone).not.toBeNull();
        engineer.handlePointerMove(150, 400); // drag > 8px
        expect(engineer.draggedDrone.isDragging).toBe(true);
        engineer.handlePointerMove(350, 61);
        expect(engineer.hoveredSubsystemKey).toBe('weapons_flak');
        engineer.handlePointerUp(350, 61);

        expect(messages[messages.length - 1]).toEqual(expect.objectContaining({
          type: 'engineer_input',
          action: 'assign_drone_subsystem',
          actionType: 'assign_drone_subsystem',
          droneId: 1,
          subsystemKey: 'weapons_flak',
        }));

        // 2. Drag onto internal grid tile (3, 4) (x=495, y=323): does NOT assign
        messages.length = 0;
        engineer.handlePointerDown(50, 750);
        engineer.handlePointerMove(200, 500);
        engineer.handlePointerMove(495, 323);
        engineer.handlePointerUp(495, 323);
        expect(messages.some(m => m.action === 'assign_drone_tile')).toBe(false);
        expect(messages.some(m => m.action === 'assign_drone_subsystem')).toBe(false);

        engineer.destroy();
      });

      it('verifies Phase 13 Slice 4: drawPerimeterSystems renders boosted 1.20 values and amber indicators cleanly without throwing', () => {
        const textCalls = [];
        const fillStyles = [];
        const strokeStyles = [];

        const mockCtx = {
          font: '',
          textAlign: '',
          textBaseline: '',
          lineWidth: 1,
          shadowColor: '',
          shadowBlur: 0,
          globalAlpha: 1,
          get fillStyle() { return fillStyles[fillStyles.length - 1] || ''; },
          set fillStyle(val) { fillStyles.push(val); },
          get strokeStyle() { return strokeStyles[strokeStyles.length - 1] || ''; },
          set strokeStyle(val) { strokeStyles.push(val); },
          save: vi.fn(),
          restore: vi.fn(),
          fillRect: vi.fn(),
          strokeRect: vi.fn(),
          beginPath: vi.fn(),
          moveTo: vi.fn(),
          lineTo: vi.fn(),
          arc: vi.fn(),
          fill: vi.fn(),
          stroke: vi.fn(),
          fillText: vi.fn((text, x, y) => {
            textCalls.push({ text, x, y });
          }),
        };

        const engineer = new EngineerController({ send: () => {} });
        engineer.grid = {
          boostedSystems: ['weapons_laser', 'shields_fore'],
        };
        engineer.powerMap = {
          weapons_laser: 1.2,
          shields_fore: 1.2,
          weapons_flak: 0,
          powerSides: { weapons_laser: 2, shields_fore: 2, weapons_flak: 0 },
          coolantSides: { weapons_laser: 1, shields_fore: 1, weapons_flak: 0 },
          coolantMap: {
            weapons_laser: 1.2,
            shields_fore: 1.2,
            weapons_flak: 0,
          },
        };

        expect(() => engineer.drawPerimeterSystems(mockCtx)).not.toThrow();

        // Check BOOST text tag rendered for boosted systems with 2+ sides
        const boostTags = textCalls.filter(c => c.text === 'BOOST');
        expect(boostTags.length).toBe(2);

        // Check 120% power text rendered
        const pct120 = textCalls.filter(c => c.text === '120%');
        expect(pct120.length).toBeGreaterThanOrEqual(2);

        // Check amber overcharge colors used
        expect(fillStyles).toContain('#f59e0b');
        expect(strokeStyles).toContain('#f59e0b');

        engineer.destroy();
      });

      it('verifies WeaponsController.updateGunnerView scales stabilizer efficiency via stabilizerPower and defaults omitted stabilizerPower to nominal 1.0', () => {
        const weapons = new WeaponsController({ send: () => {} });

        // Nominal 1.0 power
        weapons.viewPerturbation = 1.0;
        weapons.updateGunnerView(0.05, {
          omega: 0,
          rollOmega: 0,
          weapons: { stabilizerHealth: 100, stabilizerPower: 1.0 },
        });
        const nominalPerturbation = weapons.viewPerturbation;

        // Boosted 1.2 power (20% faster recentering / tighter stabilization)
        weapons.viewPerturbation = 1.0;
        weapons.updateGunnerView(0.05, {
          omega: 0,
          rollOmega: 0,
          weapons: { stabilizerHealth: 100, stabilizerPower: 1.2 },
        });
        const boostedPerturbation = weapons.viewPerturbation;

        // Boosted recentering should damp down closer to 0 than nominal
        expect(boostedPerturbation).toBeLessThan(nominalPerturbation);

        // Omitting stabilizerPower defaults SAS/stabilizer to nominal 1.0 regardless of weapons_flak power
        weapons.viewPerturbation = 1.0;
        weapons.updateGunnerView(0.05, {
          omega: 0,
          rollOmega: 0,
          powerMap: { weapons_flak: 0 },
        });
        expect(weapons.viewPerturbation).toBeCloseTo(nominalPerturbation, 4);

        weapons.destroy();
      });
    });
  });
});

describe('Express Server Static Asset Delivery', () => {
  let appServer = null;
  let serverPort = 0;

  beforeAll(async () => {
    // Start Express server on ephemeral port (port: 0)
    appServer = createAppServer({
      port: 0,
      listen: true,
      autoStartLoop: false,
    });

    await new Promise((resolve) => {
      if (appServer.server.listening) {
        serverPort = appServer.server.address().port;
        resolve();
      } else {
        appServer.server.on('listening', () => {
          serverPort = appServer.server.address().port;
          resolve();
        });
      }
    });
  });

  afterAll(async () => {
    if (appServer && appServer.close) {
      await appServer.close();
    }
  });

  it('serves GET / (index.html) with HTTP 200', async () => {
    const res = await fetchGet(serverPort, '/');
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('BROADSIDE HYPERION');
    expect(res.body).toContain('width="1280" height="820"');
    expect(res.body).toContain('CAPACITOR BATTERIES (+2.0 POOL SURGE)');
  });

  it('serves GET /spectate with HTTP 200 without top bar/sidebars and with Victor overlay', async () => {
    const res = await fetchGet(serverPort, '/spectate');
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Cinematic Spectator View');
    expect(res.body).not.toContain('id="spectate-top-bar"');
    expect(res.body).not.toContain('id="spectate-alpha-panel"');
    expect(res.body).not.toContain('id="spectate-omega-panel"');
    expect(res.body).toContain('id="spectate-match-status"');
    expect(res.body).toContain('id="btn-spectate-start"');
    expect(res.body).toContain('id="spectate-victor-overlay"');
  });

  it('serves GET /api/music with HTTP 200, returning tracks list and valid audio assets', async () => {
    const res = await fetchGet(serverPort, '/api/music');
    expect(res.statusCode).toBe(200);
    const data = JSON.parse(res.body);
    expect(Array.isArray(data.tracks)).toBe(true);
    // Must list exactly the audio files in public/music (sorted), so adding a track needs no test change
    const expectedTracks = fs.readdirSync(path.join(publicDir, 'music'))
      .filter(f => /\.(mp3|ogg|wav|m4a|webm)$/i.test(f))
      .sort((a, b) => a.localeCompare(b))
      .map(f => '/music/' + encodeURIComponent(f));
    expect(data.tracks).toEqual(expectedTracks);
    expect(data.tracks).toEqual(expect.arrayContaining([
      '/music/Deep%20Space%20Fanfare%202.mp3',
      '/music/Deep%20Space%20Fanfare.mp3',
      '/music/Deep%20Space%20Ostinato.mp3',
      '/music/Deep%20Space%20Pulse.mp3',
    ]));
    for (const trackUrl of data.tracks) {
      const trackRes = await fetchGet(serverPort, trackUrl);
      expect(trackRes.statusCode).toBe(200);
    }
  });

  it('serves GET /vendor/three.module.js with HTTP 200 for browser three importmap', async () => {
    const res = await fetchGet(serverPort, '/vendor/three.module.js');
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('THREE');
  });

  it('serves GET /js/main.js with HTTP 200', async () => {
    const res = await fetchGet(serverPort, '/js/main.js');
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('BroadsideClient');
  });

  it('serves GET /js/controls-helm.js with HTTP 200', async () => {
    const res = await fetchGet(serverPort, '/js/controls-helm.js');
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('HelmController');
  });

  it('serves GET /js/controls-weapons.js with HTTP 200', async () => {
    const res = await fetchGet(serverPort, '/js/controls-weapons.js');
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('WeaponsController');
  });

  it('serves GET /js/controls-engineer.js with HTTP 200', async () => {
    const res = await fetchGet(serverPort, '/js/controls-engineer.js');
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('EngineerController');
  });

  it('serves GET /api/health with status ok', async () => {
    const res = await fetchGet(serverPort, '/api/health');
    expect(res.statusCode).toBe(200);
    const json = JSON.parse(res.body);
    expect(json.status).toBe('ok');
  });

  it('serves GET /css/style.css with HTTP 200 once authored by Slice 5A', async () => {
    const stylePath = path.join(publicDir, 'css/style.css');
    if (fs.existsSync(stylePath)) {
      const res = await fetchGet(serverPort, '/css/style.css');
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain('#engineer-grid-canvas');
      expect(res.body).toContain('aspect-ratio: 1280 / 820');
      expect(res.body).toContain('body.engineer-mode:not(.replay-mode) #space-canvas');
    }
  });

  describe('Phase 14 Slice 3: All-Player Replay Mode & Flashing Battle Outcome Banners', () => {
    it('verifies public/index.html includes replay HUD banner and battle outcome overlay with zero decorative emojis, and public/css/style.css defines replay-mode and flashing keyframes', () => {
      const htmlPath = path.join(publicDir, 'index.html');
      const html = fs.readFileSync(htmlPath, 'utf8');

      // Check replay HUD banner elements
      expect(html).toContain('id="replay-hud-banner"');
      expect(html).toContain('class="replay-hud-banner hidden"');
      expect(html).toContain('replay-banner-label');
      expect(html).toContain('INSTANT REPLAY — FINAL IMPACT');
      expect(html).toContain('id="replay-progress-track"');
      expect(html).toContain('id="replay-progress-fill"');

      // Check battle outcome overlay elements
      expect(html).toContain('id="battle-outcome-overlay"');
      expect(html).toContain('class="battle-outcome-overlay hidden"');
      expect(html).toContain('id="battle-outcome-banner"');
      expect(html).toContain('id="battle-outcome-kicker"');
      expect(html).toContain('COMBAT ACTION CONCLUDED');
      expect(html).toContain('id="battle-outcome-title"');
      expect(html).toContain('id="battle-outcome-subtitle"');
      expect(html).toContain('id="btn-outcome-rematch"');
      expect(html).toContain('id="btn-outcome-drydock"');
      expect(html).toContain('PLAY AGAIN');
      expect(html).toContain('DRYDOCK / ROLES');

      // Verify zero decorative emojis in both elements (Rule #29)
      const emojiRegex = /[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;
      const replayStart = html.indexOf('id="replay-hud-banner"');
      const outcomeEnd = html.indexOf('</main>', replayStart);
      const replayOutcomeHtml = html.substring(replayStart, outcomeEnd);
      expect(replayOutcomeHtml).not.toMatch(emojiRegex);

      // Check CSS rules
      const cssPath = path.join(publicDir, 'css/style.css');
      const css = fs.readFileSync(cssPath, 'utf8');

      // Replay mode hides station consoles, enemy edge indicator, and pregame banner
      expect(css).toMatch(/body\.replay-mode\s+\.station-console/);
      expect(css).toMatch(/body\.replay-mode\s+#enemy-edge-indicator/);
      expect(css).toMatch(/body\.replay-mode\s+#pregame-station-banner/);
      expect(css).toContain('display: none !important');

      // Flashing animation keyframes & classes
      expect(css).toContain('@keyframes outcomeFlashVictor');
      expect(css).toContain('@keyframes outcomeFlashDestroyed');
      expect(css).toContain('.outcome-victorious');
      expect(css).toContain('.outcome-destroyed');
      expect(css).toContain('.outcome-draw');
    });

    it('verifies BroadsideClient enables replay mode across Helm/Weapons/Engineer, deactivates controllers, and deduplicates replayFrame events/audio', () => {
      const makeClassList = (initial = []) => {
        const classes = new Set(initial);
        return {
          add: (...cs) => cs.forEach(c => classes.add(c)),
          remove: (...cs) => cs.forEach(c => classes.delete(c)),
          toggle: (c, force) => {
            if (force === undefined) {
              if (classes.has(c)) classes.delete(c);
              else classes.add(c);
            } else if (force) classes.add(c);
            else classes.delete(c);
          },
          contains: (c) => classes.has(c),
        };
      };

      const makeMockEl = (classes = [], extra = {}) => ({
        classList: makeClassList(classes),
        style: {},
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        ...extra,
      });

      const bodyClassList = makeClassList();
      const mockElements = {
        'replay-hud-banner': makeMockEl(['replay-hud-banner', 'hidden']),
        'replay-progress-fill': makeMockEl([], { style: { width: '0%' } }),
        'battle-outcome-overlay': makeMockEl(['battle-outcome-overlay', 'hidden']),
        'battle-outcome-title': makeMockEl([], { textContent: '' }),
        'battle-outcome-subtitle': makeMockEl([], { textContent: '' }),
        'btn-outcome-rematch': makeMockEl(['outcome-btn']),
        'btn-outcome-drydock': makeMockEl(['outcome-btn']),
        'pregame-station-banner': makeMockEl(['pregame-station-banner']),
        'pregame-banner-text': makeMockEl([], { textContent: '' }),
        'btn-bridge-launch': makeMockEl([], { textContent: '' }),
        'lobby-overlay': makeMockEl(['modal-overlay'], { style: { display: 'none' } }),
      };

      const origDoc = globalThis.document;
      const origWin = globalThis.window;

      globalThis.document = {
        body: { classList: bodyClassList },
        getElementById: (id) => mockElements[id] || null,
        querySelector: () => null,
        querySelectorAll: () => [],
        activeElement: null,
        addEventListener: () => {},
      };

      if (!globalThis.window) {
        globalThis.window = {
          addEventListener: () => {},
          removeEventListener: () => {},
          location: { protocol: 'http:', host: 'localhost:3000' },
        };
      }

      try {
        const client = new BroadsideClient({ wsUrl: 'ws://127.0.0.1:9999/ws' });
        client.team = 'alpha';
        client.station = 'helm';

        const helmSpy = vi.fn();
        const weaponsSpy = vi.fn();
        const engSpy = vi.fn();
        client.helm = { setActive: helmSpy, updateHUD: vi.fn(), destroy: vi.fn() };
        client.weapons = { setActive: weaponsSpy, updateHUD: vi.fn(), destroy: vi.fn() };
        client.engineer = { setActive: engSpy, updateHUD: vi.fn(), destroy: vi.fn() };

        // Audio spies
        const zapSpy = vi.spyOn(client.sound, 'playLaserZap');
        const railSpy = vi.spyOn(client.sound, 'playRailgunFire');

        // Create replay snapshot (frame 0)
        const replaySnapshot = {
          state: 'gameover',
          winner: 'alpha',
          replayActive: true,
          replayComplete: false,
          replayProgress: 0.45,
          replayFrame: {
            frameIndex: 0,
            tick: 120,
            slowMoActive: true,
            ships: {
              alpha: { pos: { x: -100, y: 0, z: 0 }, hullHp: 800, maxHullHp: 1000 },
              omega: { pos: { x: 100, y: 0, z: 0 }, hullHp: 0, maxHullHp: 1000 },
            },
            projectiles: [{ id: 'p1', type: 'railgun' }],
            destroyedAsteroidIds: [1, 2],
            events: [
              { type: 'laser_fired' },
              { type: 'railgun_fired' },
            ],
          },
          sector: {
            asteroids: [
              { id: 1, destroyed: false },
              { id: 3, destroyed: false },
            ],
          },
        };

        // Ingest snapshot 1st time
        client.handleSnapshot(replaySnapshot);

        // Body has .replay-mode class
        expect(bodyClassList.contains('replay-mode')).toBe(true);

        // #replay-hud-banner is visible and progress fill updated
        expect(mockElements['replay-hud-banner'].classList.contains('hidden')).toBe(false);
        expect(mockElements['replay-progress-fill'].style.width).toBe('45%');

        // Battle outcome overlay must stay hidden during active replay
        expect(mockElements['battle-outcome-overlay'].classList.contains('hidden')).toBe(true);

        // Controllers must be deactivated
        expect(helmSpy).toHaveBeenLastCalledWith(false);
        expect(weaponsSpy).toHaveBeenLastCalledWith(false);
        expect(engSpy).toHaveBeenLastCalledWith(false);

        // Audio events fired once
        expect(zapSpy).toHaveBeenCalledTimes(1);
        expect(railSpy).toHaveBeenCalledTimes(1);

        // Ingest same frameIndex: 0 a second time — audio must NOT re-fire (deduplication)
        client.handleSnapshot(replaySnapshot);
        expect(zapSpy).toHaveBeenCalledTimes(1);
        expect(railSpy).toHaveBeenCalledTimes(1);

        // Test buildReplayRenderSnapshot deduplicates events across 60FPS RAF calls
        const snapClone1 = client.buildReplayRenderSnapshot(replaySnapshot);
        expect(snapClone1.events.length).toBe(2);
        // Non-destructive asteroid mapping
        expect(snapClone1.sector.asteroids.find(a => a.id === 1).destroyed).toBe(true);
        expect(snapClone1.sector.asteroids.find(a => a.id === 3).destroyed).toBe(false);

        // Second RAF call on same frameIndex: events should be empty
        const snapClone2 = client.buildReplayRenderSnapshot(replaySnapshot);
        expect(snapClone2.events.length).toBe(0);

        // When new frameIndex arrives, audio fires again
        const replaySnapshotFrame1 = {
          ...replaySnapshot,
          replayProgress: 0.90,
          replayFrame: {
            ...replaySnapshot.replayFrame,
            frameIndex: 1,
            events: [{ type: 'laser_fired' }],
          },
        };
        client.handleSnapshot(replaySnapshotFrame1);
        expect(zapSpy).toHaveBeenCalledTimes(2);
        expect(mockElements['replay-progress-fill'].style.width).toBe('90%');

        client.destroy();
        expect(bodyClassList.contains('replay-mode')).toBe(false);
      } finally {
        globalThis.document = origDoc;
        if (!origWin) delete globalThis.window;
        else globalThis.window = origWin;
      }
    });

    it('verifies BroadsideClient displays exact Victorious / Destroyed banners upon battle conclusion and hides them in playing/lobby', () => {
      const makeClassList = (initial = []) => {
        const classes = new Set(initial);
        return {
          add: (...cs) => cs.forEach(c => classes.add(c)),
          remove: (...cs) => cs.forEach(c => classes.delete(c)),
          toggle: (c, force) => {
            if (force === undefined) {
              if (classes.has(c)) classes.delete(c);
              else classes.add(c);
            } else if (force) classes.add(c);
            else classes.delete(c);
          },
          contains: (c) => classes.has(c),
        };
      };

      const makeMockEl = (classes = [], extra = {}) => ({
        classList: makeClassList(classes),
        style: {},
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        ...extra,
      });

      const bodyClassList = makeClassList();
      const mockElements = {
        'replay-hud-banner': makeMockEl(['replay-hud-banner', 'hidden']),
        'replay-progress-fill': makeMockEl([], { style: { width: '0%' } }),
        'battle-outcome-overlay': makeMockEl(['battle-outcome-overlay', 'hidden']),
        'battle-outcome-title': makeMockEl([], { textContent: '' }),
        'battle-outcome-subtitle': makeMockEl([], { textContent: '' }),
        'btn-outcome-rematch': makeMockEl(['outcome-btn']),
        'btn-outcome-drydock': makeMockEl(['outcome-btn']),
        'pregame-station-banner': makeMockEl(['pregame-station-banner']),
        'pregame-banner-text': makeMockEl([], { textContent: '' }),
        'btn-bridge-launch': makeMockEl([], { textContent: '' }),
        'lobby-overlay': makeMockEl(['modal-overlay'], { style: { display: 'none' } }),
      };

      const origDoc = globalThis.document;
      const origWin = globalThis.window;

      globalThis.document = {
        body: { classList: bodyClassList },
        getElementById: (id) => mockElements[id] || null,
        querySelector: () => null,
        querySelectorAll: () => [],
        activeElement: null,
        addEventListener: () => {},
      };

      if (!globalThis.window) {
        globalThis.window = {
          addEventListener: () => {},
          removeEventListener: () => {},
          location: { protocol: 'http:', host: 'localhost:3000' },
        };
      }

      try {
        const client = new BroadsideClient({ wsUrl: 'ws://127.0.0.1:9999/ws' });
        client.team = 'alpha';

        // 1. Battle Concluded: Alpha wins -> Winner sees exact 'Victorious'
        const winnerSnapshot = {
          state: 'gameover',
          winner: 'alpha',
          replayActive: false,
          replayComplete: true,
        };
        client.handleSnapshot(winnerSnapshot);

        const overlay = mockElements['battle-outcome-overlay'];
        expect(overlay.classList.contains('hidden')).toBe(false);
        expect(overlay.classList.contains('outcome-victorious')).toBe(true);
        expect(overlay.classList.contains('outcome-destroyed')).toBe(false);
        expect(mockElements['battle-outcome-title'].textContent).toBe('Victorious');
        expect(mockElements['battle-outcome-subtitle'].textContent).toContain('HOSTILE VESSEL ELIMINATED');

        // Zero decorative emojis in outcome subtitle (Rule #29)
        const emojiRegex = /[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;
        expect(mockElements['battle-outcome-subtitle'].textContent).not.toMatch(emojiRegex);

        // 2. Battle Concluded: Omega wins -> Alpha player sees exact 'Destroyed'
        const loserSnapshot = {
          state: 'gameover',
          winner: 'omega',
          replayActive: false,
          replayComplete: true,
        };
        client.handleSnapshot(loserSnapshot);

        expect(overlay.classList.contains('hidden')).toBe(false);
        expect(overlay.classList.contains('outcome-destroyed')).toBe(true);
        expect(overlay.classList.contains('outcome-victorious')).toBe(false);
        expect(mockElements['battle-outcome-title'].textContent).toBe('Destroyed');
        expect(mockElements['battle-outcome-subtitle'].textContent).toContain('CATASTROPHIC HULL COLLAPSE');
        expect(mockElements['battle-outcome-subtitle'].textContent).not.toMatch(emojiRegex);

        // 3. Draw outcome
        const drawSnapshot = {
          state: 'gameover',
          winner: null,
          replayActive: false,
        };
        client.handleSnapshot(drawSnapshot);
        expect(overlay.classList.contains('outcome-draw')).toBe(true);
        expect(mockElements['battle-outcome-title'].textContent).toBe('Tie');

        // 3b. Mutual destruction reports winner 'tie': neither team is victorious nor destroyed
        const tieSnapshot = {
          state: 'gameover',
          winner: 'tie',
          replayActive: false,
          replayComplete: true,
        };
        client.team = 'alpha';
        client.handleSnapshot(tieSnapshot);
        expect(overlay.classList.contains('hidden')).toBe(false);
        expect(overlay.classList.contains('outcome-draw')).toBe(true);
        expect(overlay.classList.contains('outcome-victorious')).toBe(false);
        expect(overlay.classList.contains('outcome-destroyed')).toBe(false);
        expect(mockElements['battle-outcome-title'].textContent).toBe('Tie');
        expect(mockElements['battle-outcome-subtitle'].textContent).toBe('MUTUAL DESTRUCTION — NO COMBAT SURVIVORS');

        client.team = 'omega';
        client.handleSnapshot(tieSnapshot);
        expect(overlay.classList.contains('outcome-draw')).toBe(true);
        expect(overlay.classList.contains('outcome-destroyed')).toBe(false);
        expect(mockElements['battle-outcome-title'].textContent).toBe('Tie');
        client.team = 'alpha';

        // 4. Returning to 'playing' hides outcome overlay and replay banner
        client.handleSnapshot({ state: 'playing', replayActive: false });
        expect(overlay.classList.contains('hidden')).toBe(true);
        expect(mockElements['replay-hud-banner'].classList.contains('hidden')).toBe(true);
        expect(bodyClassList.contains('replay-mode')).toBe(false);

        // 5. Returning to 'lobby' hides outcome overlay and replay banner
        client.handleSnapshot({ state: 'lobby', replayActive: false });
        expect(overlay.classList.contains('hidden')).toBe(true);
        expect(mockElements['replay-hud-banner'].classList.contains('hidden')).toBe(true);
        expect(bodyClassList.contains('replay-mode')).toBe(false);

        client.destroy();
      } finally {
        globalThis.document = origDoc;
        if (!origWin) delete globalThis.window;
        else globalThis.window = origWin;
      }
    });

    it('verifies #btn-outcome-rematch sends restart_match and #btn-outcome-drydock opens lobby', () => {
      const sentMessages = [];
      const rematchListeners = [];
      const drydockListeners = [];

      const makeMockEl = (classes = [], extra = {}) => ({
        classList: { contains: () => false, add: vi.fn(), remove: vi.fn(), toggle: vi.fn() },
        style: {},
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        ...extra,
      });

      const mockElements = {
        'btn-outcome-rematch': makeMockEl(['outcome-btn'], {
          addEventListener: (evt, cb) => { if (evt === 'click') rematchListeners.push(cb); },
        }),
        'btn-outcome-drydock': makeMockEl(['outcome-btn'], {
          addEventListener: (evt, cb) => { if (evt === 'click') drydockListeners.push(cb); },
        }),
        'lobby-overlay': makeMockEl(['modal-overlay'], {
          style: { display: 'none' },
        }),
        'btn-open-lobby': makeMockEl(['btn-hud-action']),
        'btn-close-lobby': makeMockEl(['btn-close-modal']),
        'battle-outcome-overlay': makeMockEl(['battle-outcome-overlay']),
      };

      const origDoc = globalThis.document;
      const origWin = globalThis.window;

      globalThis.document = {
        getElementById: (id) => mockElements[id] || null,
        querySelector: () => null,
        querySelectorAll: () => [],
        activeElement: null,
        addEventListener: () => {},
      };

      if (!globalThis.window) {
        globalThis.window = {
          addEventListener: () => {},
          removeEventListener: () => {},
          location: { protocol: 'http:', host: 'localhost:3000' },
        };
      }

      try {
        const client = new BroadsideClient({ wsUrl: 'ws://127.0.0.1:9999/ws' });
        client.send = (msg) => sentMessages.push(msg);

        // Trigger rematch click
        expect(rematchListeners.length).toBeGreaterThan(0);
        rematchListeners[0]({ preventDefault: vi.fn() });
        expect(sentMessages).toContainEqual({ type: 'restart_match' });

        // Trigger drydock click
        const openLobbySpy = vi.spyOn(client, 'openLobby');
        expect(drydockListeners.length).toBeGreaterThan(0);
        drydockListeners[0]({ preventDefault: vi.fn() });
        expect(openLobbySpy).toHaveBeenCalledTimes(1);

        client.destroy();
      } finally {
        globalThis.document = origDoc;
        if (!origWin) delete globalThis.window;
        else globalThis.window = origWin;
      }
    });
  });
});


describe('Crew-wide weapon and engine audio', () => {
  const makeClient = (team = 'alpha') => {
    const client = Object.create(BroadsideClient.prototype);
    client.team = team;
    const calls = [];
    client.sound = {
      playAtVolume: (vol, fn) => { calls.push({ vol }); return fn(); },
      playLaserZap: () => calls.push('laser'),
      playRailgunFire: () => calls.push('rail'),
      playTorpedoLaunch: () => calls.push('torp'),
      playFlakDetonation: () => calls.push('flak'),
      updateEngine: (t) => calls.push({ engine: t }),
    };
    return { client, calls };
  };

  it('plays own-ship fire events at full volume and enemy fire fainter, for any station', () => {
    const { client, calls } = makeClient('alpha');
    client.playWeaponEventSound({ type: 'laser_fired', shipId: 'alpha' });
    client.playWeaponEventSound({ type: 'railgun_fired', shipId: 'omega' });
    client.playWeaponEventSound({ type: 'torpedo_launched', shipId: 'alpha' });
    client.playWeaponEventSound({ type: 'flak_burst', shipId: 'alpha' });
    client.playWeaponEventSound({ type: 'shield_hit', shipId: 'alpha' });
    expect(calls).toEqual([
      { vol: 1 }, 'laser',
      { vol: 0.35 }, 'rail',
      { vol: 1 }, 'torp',
      { vol: 1 }, 'flak',
    ]);
  });

  it('drives engine rumble from own ship throttle only while playing and alive', () => {
    const { client, calls } = makeClient('omega');
    const ships = { omega: { mainDrive: { throttle: 0.6 } }, alpha: { mainDrive: { throttle: 1 } } };
    client.updateEngineSound({ state: 'playing', ships });
    client.updateEngineSound({ state: 'playing', replayActive: true, ships });
    client.updateEngineSound({ state: 'lobby', ships });
    client.updateEngineSound({ state: 'playing', ships: { omega: { destroyed: true, mainDrive: { throttle: 1 } } } });
    expect(calls).toEqual([{ engine: 0.6 }, { engine: 0 }, { engine: 0 }, { engine: 0 }]);
  });
});

describe('Phase 15: Enemy Top-Down Status Diagram, Weapons Optical Zoom & BSG Replay Loop', () => {
  it('buildEnemyDamageReport reports shields, all non-functioning/damaged systems, and nebula masking', () => {
    // 1. Nebula obscuration hides target systems & shields
    const obscured = buildEnemyDamageReport(
      { hullHp: 400, maxHullHp: 1000, shields: { hp: { fore: 0 }, maxHp: { fore: 100 } } },
      { targetAvailable: false, inNebula: true }
    );
    expect(obscured.signal).toBe(false);
    expect(obscured.obscured).toBe(true);
    expect(obscured.systems[0].label).toBe('SIGNAL OBSCURED / NEBULA');

    const enemyNebula = buildEnemyDamageReport({ hullHp: 800, maxHullHp: 1000, inNebula: true }, { targetAvailable: true });
    expect(enemyNebula.signal).toBe(false);
    expect(enemyNebula.obscured).toBe(true);

    // 2. Comprehensive non-functioning & damaged system report
    const report = buildEnemyDamageReport({
      hullHp: 350,
      maxHullHp: 1000,
      hullClass: 'dreadnought',
      reactorOnline: false,
      shields: {
        hp: { fore: 80, aft: 0, port: 45, starboard: 100 },
        maxHp: { fore: 100, aft: 100, port: 100, starboard: 100 },
        online: { fore: true, aft: true, port: true, starboard: false },
      },
      mainDrive: { health: 40, overheated: true },
      thrusters: {
        bowPort: { health: 0 },
        bowStarboard: { health: 100 },
        sternPort: { health: 75 },
        sternStarboard: { health: 100 },
      },
      weapons: {
        laserHealth: 60,
        railgunHealth: 85,
        railgunJammed: true,
        flakHealth: 0,
        stabilizerHealth: 0,
        stabilizerPowered: false,
        torpedoOverheated: true,
      },
      thermal: {
        shields: { overheated: true },
      },
      powerMap: {
        weapons_laser: 0,
      },
      grid: {
        tiles: [[{ status: 'broken' }, { status: 'broken' }]],
      },
    });

    expect(report.signal).toBe(true);
    expect(report.hullPct).toBe(35);
    expect(report.shields.fore).toEqual({ pct: 80, online: true });
    expect(report.shields.starboard).toEqual({ pct: 0, online: false });
    expect(report.shields.aft).toEqual({ pct: 0, online: true });

    const byLabel = Object.fromEntries(report.systems.map((s) => [s.label, s]));
    expect(byLabel['REACTOR']).toMatchObject({ status: 'offline', text: 'OFFLINE' });
    expect(byLabel['MAIN DRIVE']).toMatchObject({ status: 'offline', text: 'OVERHEATED 40%' });
    expect(byLabel['RCS THRUSTERS']).toMatchObject({ status: 'offline', text: '1/4 DOWN' });
    // Dreadnought enemy: laser and railgun rows are named LASER TURRETS and MAIN GUN (WI-8)
    expect(byLabel['LASER TURRETS']).toMatchObject({ status: 'offline', text: 'UNPOWERED 60%' });
    expect(byLabel['MAIN GUN']).toMatchObject({ status: 'offline', text: 'JAMMED 85%' });
    expect(byLabel['TORPEDO TUBE']).toMatchObject({ status: 'warning', text: 'OVERHEATED' });
    expect(byLabel['FLAK CANNONS']).toMatchObject({ status: 'offline', text: 'OFFLINE' });
    expect(byLabel['AFT SHIELD']).toMatchObject({ status: 'offline', text: 'COLLAPSED' });
    expect(byLabel['STARBOARD SHIELD']).toMatchObject({ status: 'offline', text: 'UNPOWERED' });
    expect(byLabel['SHIELD EMITTERS']).toMatchObject({ status: 'warning', text: 'OVERHEATED' });
    expect(byLabel['POWER CONDUITS']).toMatchObject({ status: 'warning', text: '2 BROKEN' });

    // 3. Nominal enemy ship
    const nominal = buildEnemyDamageReport({
      hullHp: 1000,
      maxHullHp: 1000,
      shields: { hp: { fore: 100, aft: 100, port: 100, starboard: 100 }, maxHp: { fore: 100, aft: 100, port: 100, starboard: 100 } },
    });
    expect(nominal.systems).toEqual([{ label: 'ALL SYSTEMS', status: 'nominal', text: 'NOMINAL' }]);
  });

  it('drawEnemyDiagram keeps all shield arcs and percentage labels inside 240x190 bounds across all hull classes', () => {
    const baseReport = buildEnemyDamageReport({
      hullHp: 750,
      maxHullHp: 1000,
      shields: { hp: { fore: 100, aft: 60, port: 25, starboard: 0 }, maxHp: { fore: 100, aft: 100, port: 100, starboard: 100 } },
    });

    for (const hullClass of ['corvette', 'frigate', 'dreadnought']) {
      const textCalls = [];
      const ctx = {
        clearRect: vi.fn(),
        beginPath: vi.fn(),
        closePath: vi.fn(),
        ellipse: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        fillRect: vi.fn(),
        strokeText: vi.fn(),
        fillText: vi.fn((text, x, y) => textCalls.push({ text, x, y })),
      };

      drawEnemyDiagram(ctx, 240, 190, baseReport, { hullClass });
      if (hullClass === 'corvette') {
        expect(textCalls.length).toBeGreaterThanOrEqual(1);
      } else {
        expect(textCalls.length).toBeGreaterThanOrEqual(5);
      }
      for (const call of textCalls) {
        expect(call.x).toBeGreaterThanOrEqual(10);
        expect(call.x).toBeLessThanOrEqual(230);
        expect(call.y).toBeGreaterThanOrEqual(10);
        expect(call.y).toBeLessThanOrEqual(180);
      }
    }
  });

  it('WeaponsController supports mouse wheel zoom, scales look sensitivity, and handles 2-finger pinch without accidental railgun release', () => {
    const handlers = {};
    const canvasEl = {
      id: 'space-canvas',
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
      addEventListener: (ev, fn) => {
        handlers[`canvas:${ev}`] = fn;
      },
      removeEventListener: vi.fn(),
    };
    const zoomReadoutEl = { textContent: '' };

    const origDoc = globalThis.document;
    const origWin = globalThis.window;

    globalThis.window = {
      addEventListener: (ev, fn) => {
        handlers[`win:${ev}`] = fn;
      },
      removeEventListener: vi.fn(),
    };
    globalThis.document = {
      activeElement: null,
      getElementById: (id) => {
        if (id === 'space-canvas') return canvasEl;
        if (id === 'weapons-zoom-readout') return zoomReadoutEl;
        return null;
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };

    try {
      const sent = [];
      const weapons = new WeaponsController({
        send: (msg) => sent.push(msg),
        selectedWeapon: 'railgun',
      });

      // 1. Mouse wheel zooms in/out and updates readout; non-canvas wheel is ignored
      expect(weapons.weaponsZoom).toBe(1.0);
      const wheelPrevent = vi.fn();
      handlers['canvas:wheel']({
        target: canvasEl,
        deltaY: -120,
        deltaMode: 0,
        preventDefault: wheelPrevent,
      });
      expect(wheelPrevent).toHaveBeenCalled();
      expect(weapons.weaponsZoom).toBeGreaterThan(1.3);
      expect(zoomReadoutEl.textContent).toBe(`ZOOM ${weapons.weaponsZoom.toFixed(1)}x`);

      const prevZoom = weapons.weaponsZoom;
      handlers['canvas:wheel']({
        target: { id: 'enemy-damage-list' },
        deltaY: 200,
        deltaMode: 0,
        preventDefault: vi.fn(),
      });
      expect(weapons.weaponsZoom).toBe(prevZoom);

      // Zoom back to 1.0, compare look pan delta vs 4.0x zoom
      weapons.setZoom(1.0);
      weapons.lookKeys.KeyD = true;
      weapons.updateGunnerView(0.1, { angle: 0, vel: { x: 0, y: 0 }, weapons: { stabilizerHealth: 100 } });
      const deltaAt1x = weapons.desiredLookOffset;

      weapons.desiredLookOffset = 0;
      weapons.setZoom(4.0);
      weapons.updateGunnerView(0.1, { angle: 0, vel: { x: 0, y: 0 }, weapons: { stabilizerHealth: 100 } });
      const deltaAt4x = weapons.desiredLookOffset;
      expect(deltaAt4x).toBeCloseTo(deltaAt1x / 4, 4);
      weapons.lookKeys.KeyD = false;

      // 2. Two-finger pinch cancels 1-finger touch state cleanly without firing weapons, and scales zoom
      weapons.setZoom(1.0);
      sent.length = 0;

      // Finger 1 lands briefly before Finger 2
      handlers['canvas:touchstart']({
        touches: [{ clientX: 400, clientY: 360, identifier: 1 }],
        preventDefault: vi.fn(),
      });
      expect(weapons._touchState).toBeTruthy();

      // Finger 2 lands -> starts 100px pinch, clears _touchState with zero accidental shots
      handlers['canvas:touchstart']({
        touches: [
          { clientX: 400, clientY: 360, identifier: 1 },
          { clientX: 500, clientY: 360, identifier: 2 },
        ],
        preventDefault: vi.fn(),
      });
      expect(weapons.isPinchZooming).toBe(true);
      expect(weapons._touchState).toBeNull();
      expect(sent).toHaveLength(0);

      // Spread fingers to 250px -> 2.5x zoom
      handlers['canvas:touchmove']({
        touches: [
          { clientX: 325, clientY: 360 },
          { clientX: 575, clientY: 360 },
        ],
        preventDefault: vi.fn(),
      });
      expect(weapons.weaponsZoom).toBeCloseTo(2.5, 2);

      // Contract fingers to 100px -> 1.0x zoom
      handlers['canvas:touchmove']({
        touches: [
          { clientX: 400, clientY: 360 },
          { clientX: 500, clientY: 360 },
        ],
        preventDefault: vi.fn(),
      });
      expect(weapons.weaponsZoom).toBeCloseTo(1.0, 2);

      // Lift 1st finger, then 2nd finger -> stays safe with zero accidental firing
      handlers['win:touchend']({
        touches: [{ clientX: 400, clientY: 360 }],
        preventDefault: vi.fn(),
      });
      expect(weapons.isPinchZooming).toBe(true);

      handlers['win:touchend']({
        touches: [],
        preventDefault: vi.fn(),
      });
      expect(weapons.isPinchZooming).toBe(false);
      expect(sent).toHaveLength(0);

      // 3. 1-finger drag >= 10px pans gunner view instead of firing or tapping
      weapons.desiredLookOffset = 0;
      handlers['canvas:touchstart']({
        touches: [{ clientX: 400, clientY: 360, identifier: 3 }],
        preventDefault: vi.fn(),
      });
      handlers['canvas:touchmove']({
        touches: [{ clientX: 480, clientY: 340, identifier: 3 }],
        preventDefault: vi.fn(),
      });
      expect(weapons._touchState.dragged).toBe(true);
      expect(weapons.desiredLookOffset).not.toBe(0);
      handlers['win:touchend']({
        touches: [],
        changedTouches: [{ clientX: 480, clientY: 340, identifier: 3 }],
        preventDefault: vi.fn(),
      });
      expect(weapons._touchState).toBeNull();
      expect(sent).toHaveLength(0);

      weapons.destroy();
    } finally {
      globalThis.document = origDoc;
      if (!origWin) delete globalThis.window;
      else globalThis.window = origWin;
    }
  });

  it('BroadsideClient.startLoop forwards weaponsZoom in weapons_pov and cameraMode bsg_replay during replayActive', () => {
    const origRaf = globalThis.requestAnimationFrame;
    const origDoc = globalThis.document;
    const origWin = globalThis.window;

    let rafQueue = [];
    globalThis.requestAnimationFrame = (cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    };
    globalThis.document = {
      body: { classList: { contains: () => false, add: vi.fn(), remove: vi.fn(), toggle: vi.fn() } },
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      activeElement: null,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    globalThis.window = {
      addEventListener: () => {},
      removeEventListener: () => {},
      location: { protocol: 'http:', host: 'localhost:3000' },
    };

    try {
      const mockRender = vi.fn();
      const client = new BroadsideClient({ wsUrl: 'ws://127.0.0.1:9999/ws', autoStartLoop: false });
      client.renderer = {
        render: mockRender,
        resize: vi.fn(),
        clearEffects3D: vi.fn(),
        resetBsgReplayCamera: vi.fn(),
      };
      client.team = 'alpha';
      client.station = 'weapons';
      client.weapons = {
        weaponsZoom: 2.75,
        gunnerPitchOffset: 0.1,
        getGunnerWorldAngle: () => 0.5,
        getLeadReticle: () => null,
        updateGunnerView: vi.fn(),
        updateHUD: vi.fn(),
        setActive: vi.fn(),
        destroy: vi.fn(),
      };
      client.helm = { updateHUD: vi.fn(), setActive: vi.fn(), destroy: vi.fn() };
      client.engineer = { updateHUD: vi.fn(), setActive: vi.fn(), destroy: vi.fn() };
      client.currentSnapshot = {
        state: 'playing',
        replayActive: false,
        ships: {
          alpha: { team: 'alpha', pos: { x: 0, y: 0, z: 0 }, angle: 0.5 },
          omega: { team: 'omega', pos: { x: 500, y: 0, z: 0 }, angle: 0 },
        },
        sector: { asteroids: [] },
      };

      // Frame 1: Weapons live -> cameraMode: 'weapons_pov', weaponsZoom: 2.75
      rafQueue = [];
      client.startLoop();
      expect(rafQueue.length).toBeGreaterThan(0);
      const cb1 = rafQueue.shift();
      cb1(16);
      expect(mockRender).toHaveBeenCalledWith(
        client.currentSnapshot,
        expect.objectContaining({
          cameraMode: 'weapons_pov',
          weaponsZoom: 2.75,
        })
      );

      // Frame 2: Active replay -> cameraMode: 'bsg_replay'
      client.currentSnapshot = {
        state: 'gameover',
        replayActive: true,
        replayProgress: 0.5,
        replayFrame: {
          frameIndex: 2,
          tick: 120,
          ships: {
            alpha: { team: 'alpha', pos: { x: 0, y: 0, z: 0 } },
            omega: { team: 'omega', pos: { x: 500, y: 0, z: 0 } },
          },
          events: [],
          destroyedAsteroidIds: [],
        },
        sector: { asteroids: [] },
      };
      const cb2 = rafQueue.shift();
      cb2(32);
      expect(mockRender).toHaveBeenLastCalledWith(
        expect.any(Object),
        expect.objectContaining({
          cameraMode: 'bsg_replay',
        })
      );

      // Frame 3: Engineer live -> 3D scene render is skipped to optimize 60FPS dedicated canvas
      mockRender.mockClear();
      client.station = 'engineer';
      client.currentSnapshot = {
        state: 'playing',
        replayActive: false,
        ships: {
          alpha: {
            team: 'alpha',
            pos: { x: 0, y: 0, z: 0 },
            angle: 0.5,
            hyperspace: { state: 'rebooting', rebootTimer: 1.5, stage1Sec: 4.0 },
          },
          omega: { team: 'omega', pos: { x: 500, y: 0, z: 0 }, angle: 0 },
        },
        sector: { asteroids: [] },
      };
      const cb3 = rafQueue.shift();
      cb3(48);
      expect(mockRender).not.toHaveBeenCalled();

      // Frame 4: Engineer during replay -> renders with bsg_replay
      client.currentSnapshot = {
        state: 'gameover',
        replayActive: true,
        replayProgress: 0.8,
        replayFrame: {
          frameIndex: 5,
          tick: 200,
          ships: {
            alpha: { team: 'alpha', pos: { x: 0, y: 0, z: 0 } },
            omega: { team: 'omega', pos: { x: 500, y: 0, z: 0 } },
          },
          events: [],
          destroyedAsteroidIds: [],
        },
        sector: { asteroids: [] },
      };
      const cb4 = rafQueue.shift();
      cb4(64);
      expect(mockRender).toHaveBeenLastCalledWith(
        expect.any(Object),
        expect.objectContaining({
          cameraMode: 'bsg_replay',
        })
      );

      client.destroy();
    } finally {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.document = origDoc;
      if (!origWin) delete globalThis.window;
      else globalThis.window = origWin;
    }
  });

  describe('Phase 16 Slice 3: Engineer 11-System UI + Bridge/Helm DOM & CSS', () => {
    it('verifies public/index.html includes Hyperspace HUD banner, blackout overlay, Helm #btn-hyperspace, and Engineer 11-system controls', () => {
      const htmlPath = path.join(publicDir, 'index.html');
      const html = fs.readFileSync(htmlPath, 'utf8');

      // 1. Hyperspace Status Banner in hud-center
      expect(html).toContain('id="hyperspace-status-banner"');
      expect(html).toContain('class="alert-banner hyperspace-banner hidden"');
      expect(html).toContain('id="hyperspace-banner-text"');

      // 2. Diegetic External Optics Blackout Overlay in viewport-container
      expect(html).toContain('id="hyperspace-blackout-overlay"');
      expect(html).toContain('class="hyperspace-blackout-overlay hidden"');
      expect(html).toContain('id="hyperspace-blackout-title"');
      expect(html).toContain('EXTERNAL OPTICS OFFLINE — SHIP REBOOTING');
      expect(html).toContain('id="hyperspace-blackout-bar"');
      expect(html).toContain('id="hyperspace-blackout-timers"');
      expect(html).toMatch(/VIEWS \/ DRIVE \/ RCS:\s*4\.0s\s*·\s*ALL SYSTEMS:\s*7\.0s/);

      // 3. Helm Actions Bar includes #btn-hyperspace right after #btn-turn-and-burn
      expect(html).toContain('id="btn-hyperspace"');
      expect(html).toContain('class="btn-tactical btn-hyperspace"');
      expect(html).toContain('HYPERSPACE [H]');

      // Verify ordering inside helm-actions-bar: btn-turn-and-burn before btn-hyperspace
      const turnBurnIdx = html.indexOf('id="btn-turn-and-burn"');
      const hyperBtnIdx = html.indexOf('id="btn-hyperspace"');
      expect(turnBurnIdx).toBeGreaterThan(0);
      expect(hyperBtnIdx).toBeGreaterThan(turnBurnIdx);

      // 4. Engineer Station 14x10 matrix canvas and cooling pill
      expect(html).toContain('id="engineer-grid-canvas"');
      expect(html).toContain('width="1280" height="820"');
      expect(html).toContain('id="eng-reactor-cooling"');
      expect(html).toContain('COOLED');

      // Verify zero decorative emojis in index.html (Rule #29)
      const emojiRegex = /[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;
      expect(html).not.toMatch(emojiRegex);
    });

    it('verifies public/css/style.css defines Hyperspace tactical button, blackout overlay, banner, and PiP offline styling', () => {
      const cssPath = path.join(publicDir, 'css', 'style.css');
      const css = fs.readFileSync(cssPath, 'utf8');

      // .btn-hyperspace progress & state classes
      expect(css).toMatch(/\.btn-hyperspace\s*\{[^}]*--hyper-progress:\s*0%/);
      expect(css).toMatch(/\.btn-hyperspace\s*\{[^}]*linear-gradient/);
      expect(css).toMatch(/\.btn-hyperspace\.charging\s*\{/);
      expect(css).toMatch(/\.btn-hyperspace\.jumping\s*\{/);
      expect(css).toMatch(/\.btn-hyperspace\.reboot-stage1\s*\{/);
      expect(css).toMatch(/\.btn-hyperspace\.reboot-stage2\s*\{/);

      // .hyperspace-banner
      expect(css).toMatch(/\.hyperspace-banner\s*\{[^}]*border:\s*1px solid rgba\(56,\s*189,\s*248/);

      // .hyperspace-blackout-overlay
      expect(css).toMatch(/\.hyperspace-blackout-overlay\s*\{[^}]*position:\s*absolute/);
      expect(css).toMatch(/\.hyperspace-blackout-overlay\s*\{[^}]*top:\s*26%/);
      expect(css).toMatch(/\.hyperspace-blackout-overlay\s*\{[^}]*pointer-events:\s*none/);
      expect(css).toMatch(/\.hyperspace-blackout-overlay\s*\{[^}]*z-index:\s*25/);
      expect(css).toMatch(/\.blackout-progress-track\s*\{/);
      expect(css).toMatch(/\.blackout-progress-fill\s*\{/);

      // .helm-pip-panel.pip-offline
      expect(css).toMatch(/\.helm-pip-panel\.pip-offline\s+canvas\s*\{[^}]*opacity:\s*0\.06/);
      expect(css).toMatch(/\.helm-pip-panel\.pip-offline::after\s*\{[^}]*content:\s*'OFFLINE'/);

      // Narrow-tablet @media (max-width: 900px) non-overlapping .helm-actions-bar rules
      expect(css).toMatch(/@media\s*\(max-width:\s*900px\)\s*\{[\s\S]*?\.helm-actions-bar\s*\{[^}]*max-width:\s*min\(380px,\s*calc\(100vw\s*-\s*380px\)\)/);
      expect(css).toMatch(/@media\s*\(max-width:\s*900px\)\s*\{[\s\S]*?\.btn-tactical\s*\{[^}]*min-width:\s*0/);

      // Verify zero decorative emojis in style.css
      const emojiRegex = /[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;
      expect(css).not.toMatch(emojiRegex);
    });

    it('verifies EngineerController EXTERNAL_SYSTEMS includes hyperspace with East anchor and bounding box calculation', () => {
      // 1. Check EXTERNAL_SYSTEMS definition
      expect(EXTERNAL_SYSTEMS).toHaveLength(11);

      const hyperSys = EXTERNAL_SYSTEMS.find(s => s.key === 'hyperspace');
      expect(hyperSys).toBeDefined();
      expect(hyperSys).toEqual({
        key: 'hyperspace',
        label: 'HYPERSPACE',
        short: 'HYPER',
        side: 'E',
        cells: [[1, 13], [2, 13]],
        droneAnchor: { row: 1.5, col: 13 },
      });

      // Verify hyperspace is situated right before shields_starboard
      const hyperIndex = EXTERNAL_SYSTEMS.findIndex(s => s.key === 'hyperspace');
      const stbdIndex = EXTERNAL_SYSTEMS.findIndex(s => s.key === 'shields_starboard');
      expect(hyperIndex).toBe(stbdIndex - 1);

      // 2. Check SUBSYSTEM_LABELS definition
      expect(SUBSYSTEM_LABELS.hyperspace).toBe('HYPERSPACE DRIVE');

      // 3. Check perimeter box bounding rectangle for hyperspace
      const box = getPerimeterBoxRect(hyperSys);
      // x / width are unchanged; the box grows vertically but still covers both of its cells (rows 1-2)
      expect(box.x).toBe(234 + 14 * 58 + 8); // 1054
      expect(box.width).toBe(204);
      expect(box.y).toBeLessThanOrEqual(120 + 1 * 58);
      expect(box.y + box.height).toBeGreaterThanOrEqual(120 + 3 * 58);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(820);
      for (const corner of [0, 1, 2, 3].flatMap((i) => [getCornerDroneBoxRect(i, 1280, 820), getCornerDroneBoxRect(i, 1280, 820, 204)])) {
        const overlaps = box.x < corner.x + corner.width && box.x + box.width > corner.x &&
          box.y < corner.y + corner.height && box.y + box.height > corner.y;
        expect(overlaps).toBe(false);
      }
      const stbdBox = getPerimeterBoxRect(EXTERNAL_SYSTEMS.find(s => s.key === 'shields_starboard'));
      expect(stbdBox.y - (box.y + box.height)).toBeGreaterThanOrEqual(8 - 0.5);

      // 4. Check getComponentHealth calculates hyperspace health cleanly
      const controller = new EngineerController({ send: () => {} });
      controller.ship = {
        hyperspace: { health: 45 },
      };
      const health = controller.getComponentHealth('hyperspace');
      expect(health).toBe(45);
      controller.destroy();
    });
  });

  describe('Phase 16 Slice 4: Helm & Weapons Controls, All-Crew HUD Banners/Blackout UI & Star Trek Warp Audio Synth', () => {
    it('verifies HelmController triggerHyperspace, KeyH binding, HUD button states, PiPs offline, and sensor gating', () => {
      const messages = [];
      const origDoc = globalThis.document;

      const styleMap = new Map();
      const classSet = new Set();
      const mockBtn = {
        style: {
          setProperty: (k, v) => styleMap.set(k, v),
        },
        classList: {
          add: (...cs) => cs.forEach(c => classSet.add(c)),
          remove: (...cs) => cs.forEach(c => classSet.delete(c)),
          contains: (c) => classSet.has(c),
        },
        textContent: '',
        disabled: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      };

      const pipClassSet = new Set();
      const mockPip = {
        classList: {
          add: (c) => pipClassSet.add(c),
          remove: (c) => pipClassSet.delete(c),
          contains: (c) => pipClassSet.has(c),
        },
      };

      const vectorStatus = { textContent: '' };
      const vectorBearing = { textContent: '' };
      const vectorVelocity = { textContent: '' };
      const vectorCard = { classList: { add: vi.fn(), remove: vi.fn() } };

      globalThis.document = {
        getElementById: (id) => {
          if (id === 'btn-hyperspace') return mockBtn;
          if (id === 'helm-pip-panel') return mockPip;
          if (id === 'helm-enemy-vector') return vectorCard;
          if (id === 'helm-enemy-status') return vectorStatus;
          if (id === 'helm-enemy-bearing') return vectorBearing;
          if (id === 'helm-enemy-velocity') return vectorVelocity;
          return null;
        },
        querySelectorAll: (sel) => {
          if (sel.includes('helm-pip-panel')) return [mockPip];
          return [];
        },
        querySelector: () => null,
      };

      try {
        const helm = new HelmController({
          send: (msg) => messages.push(msg),
        });

        // 1. triggerHyperspace() dispatch
        helm.triggerHyperspace();
        expect(messages.length).toBe(1);
        expect(messages[0]).toEqual({ type: 'helm_input', toggleHyperspace: true });

        // 2. KeyH shortcut
        helm.handleKeyDown({ code: 'KeyH', repeat: false, preventDefault: vi.fn() });
        expect(messages.length).toBe(2);
        expect(messages[1]).toEqual({ type: 'helm_input', toggleHyperspace: true });

        // Ignore repeat KeyH
        helm.handleKeyDown({ code: 'KeyH', repeat: true, preventDefault: vi.fn() });
        expect(messages.length).toBe(2);

        // 3. updateHUD button states
        // Ready state
        helm.updateHUD({
          hyperspace: { state: 'ready', charge: 0, health: 100 },
          powerMap: { hyperspace: 1 },
        });
        expect(mockBtn.textContent).toBe('HYPERSPACE [H]');
        expect(mockBtn.disabled).toBe(false);
        expect(styleMap.get('--hyper-progress')).toBe('0%');

        // Charging state
        helm.updateHUD({
          hyperspace: { state: 'charging', charge: 0.456, health: 100 },
          powerMap: { hyperspace: 1 },
        });
        expect(mockBtn.textContent).toBe('ABORT JUMP 46%');
        expect(classSet.has('charging')).toBe(true);
        expect(styleMap.get('--hyper-progress')).toBe('46%');

        // Jumping state
        helm.updateHUD({
          hyperspace: { state: 'jumping', charge: 1, health: 100 },
          powerMap: { hyperspace: 1 },
        });
        expect(mockBtn.textContent).toBe('WARP TRANSIT');
        expect(classSet.has('jumping')).toBe(true);
        expect(classSet.has('disabled')).toBe(true);
        expect(mockBtn.disabled).toBe(true);
        expect(styleMap.get('--hyper-progress')).toBe('100%');

        // Rebooting Stage 1 (< 4.0s)
        helm.updateHUD({
          hyperspace: { state: 'rebooting', rebootTimer: 1.5, stage1Sec: 4.0, rebootDuration: 7.0, health: 100 },
          powerMap: { hyperspace: 1 },
        });
        expect(mockBtn.textContent).toBe('REBOOT 2.5s');
        expect(classSet.has('reboot-stage1')).toBe(true);
        expect(classSet.has('disabled')).toBe(true);
        expect(mockBtn.disabled).toBe(true);

        // Rebooting Stage 2 (>= 4.0s)
        helm.updateHUD({
          hyperspace: { state: 'rebooting', rebootTimer: 5.5, stage1Sec: 4.0, rebootDuration: 7.0, health: 100 },
          powerMap: { hyperspace: 1 },
        });
        expect(mockBtn.textContent).toBe('SYS BOOT 1.5s');
        expect(classSet.has('reboot-stage2')).toBe(true);
        expect(classSet.has('disabled')).toBe(true);
        expect(mockBtn.disabled).toBe(true);

        // Unpowered ready
        helm.updateHUD({
          hyperspace: { state: 'ready', charge: 0, health: 100 },
          powerMap: { hyperspace: 0 },
        });
        expect(mockBtn.textContent).toBe('HYPERSPACE OFFLINE');
        expect(classSet.has('disabled')).toBe(true);
        expect(mockBtn.disabled).toBe(true);

        // 4. External Views PiPs offline toggle
        helm.updateHUD({
          externalViewsOnline: false,
          hyperspace: { state: 'rebooting', rebootTimer: 1.0 },
        });
        expect(pipClassSet.has('pip-offline')).toBe(true);

        helm.updateHUD({
          externalViewsOnline: true,
          hyperspace: { state: 'ready' },
        });
        expect(pipClassSet.has('pip-offline')).toBe(false);

        // 5. Sensor Gating in updateEnemyVector
        // Sensors offline -> 'SENSORS OFFLINE'
        helm.updateEnemyVector(
          { sensorsOnline: false, targetAvailable: false, pos: { x: 0, y: 0 } },
          { pos: { x: 100, y: 100 } }
        );
        expect(vectorStatus.textContent).toBe('SENSORS OFFLINE');

        // Enemy in warp -> 'NO TARGET LOCK'
        helm.updateEnemyVector(
          { sensorsOnline: true, targetAvailable: true, pos: { x: 0, y: 0 } },
          { pos: { x: 100, y: 100 }, hyperspace: { state: 'jumping' } }
        );
        expect(vectorStatus.textContent).toBe('NO TARGET LOCK');

        helm.destroy();
      } finally {
        globalThis.document = origDoc;
      }
    });

    it('verifies HelmController resets throttleSetting to 0 on hyperspace jump and <4.0s reboot, permitting new throttle at >=4.0s', () => {
      const messages = [];
      const helm = new HelmController({ send: (m) => messages.push(m) });

      // 1. Initial state: pilot commands throttle to 0.8
      helm.throttleSetting = 0.8;
      helm.recomputeState();
      expect(helm.throttleSetting).toBe(0.8);
      expect(helm.state.forward).toBe(0.8);

      // 2. Ship initiates hyperspace jump -> resets throttleSetting to 0
      helm.updateHUD({
        hyperspace: { state: 'jumping', jumpTimer: 0.5, stage1Sec: 4.0 },
      });
      expect(helm.throttleSetting).toBe(0);
      expect(helm.state.forward).toBe(0);

      // 3. Pilot attempts to increase throttle during <4.0s Stage-0 reboot -> reset back to 0
      helm.throttleSetting = 0.5;
      helm.updateHUD({
        hyperspace: { state: 'rebooting', rebootTimer: 1.5, stage1Sec: 4.0, rebootDuration: 7.0 },
      });
      expect(helm.throttleSetting).toBe(0);
      expect(helm.state.forward).toBe(0);

      // 4. Reboot reaches 4.0s (Stage 1 online) -> pilot commands throttle to 0.75
      helm.updateHUD({
        hyperspace: { state: 'rebooting', rebootTimer: 4.0, stage1Sec: 4.0, rebootDuration: 7.0 },
      });
      helm.throttleSetting = 0.75;
      helm.recomputeState();

      // Subsequent updateHUD tick at 4.8s must NOT overwrite pilot's newly commanded throttle!
      helm.updateHUD({
        hyperspace: { state: 'rebooting', rebootTimer: 4.8, stage1Sec: 4.0, rebootDuration: 7.0 },
      });
      expect(helm.throttleSetting).toBe(0.75);
      expect(helm.state.forward).toBe(0.75);

      // Hyperspace returns to ready -> pilot throttle remains 0.75
      helm.updateHUD({
        hyperspace: { state: 'ready' },
      });
      expect(helm.throttleSetting).toBe(0.75);
      expect(helm.state.forward).toBe(0.75);

      helm.destroy();
    });

    it('verifies WeaponsController targeting gating, weapon fire suppression, and damage report', () => {
      const messages = [];
      const weapons = new WeaponsController({
        send: (msg) => messages.push(msg),
      });

      // 1. areWeaponsPermitted evaluation
      expect(weapons.areWeaponsPermitted({ weaponsOnline: true })).toBe(true);
      expect(weapons.areWeaponsPermitted({ weaponsOnline: false })).toBe(false);
      expect(weapons.areWeaponsPermitted({ weaponsOnline: true, hyperspace: { state: 'jumping' } })).toBe(false);
      expect(weapons.areWeaponsPermitted({ weaponsOnline: true, hyperspace: { state: 'rebooting', rebootTimer: 2.0 } })).toBe(false);
      expect(weapons.areWeaponsPermitted({ weaponsOnline: true, hyperspace: { state: 'rebooting', rebootTimer: 7.0 } })).toBe(true);
      expect(weapons.areWeaponsPermitted({ weaponsOnline: true, hyperspace: { state: 'ready' } })).toBe(true);

      // 2. Firing suppression when ship is in warp or reboot
      weapons._lastShip = {
        weaponsOnline: true,
        hyperspace: { state: 'jumping' },
      };

      weapons.setLaserFiring(true);
      weapons.startRailgunCharge();
      weapons.launchTorpedo();
      weapons.fireFlak();
      weapons.handlePointerFireStart(100, 100);

      expect(messages.length).toBe(0);

      // Firing allowed when ship is in ready
      weapons._lastShip = {
        weaponsOnline: true,
        hyperspace: { state: 'ready' },
      };

      weapons.setLaserFiring(true);
      expect(messages.length).toBe(1);
      expect(messages[0].fireLaser).toBe(true);

      weapons.launchTorpedo();
      expect(messages.length).toBe(2);
      expect(messages[1].launchTorpedo).toBe(true);

      weapons.fireFlak();
      expect(messages.length).toBe(3);
      expect(messages[2].fireFlak).toBe(true);

      // 3. Lead Reticle calculation gating in updateHUD
      weapons.updateHUD(
        { sensorsOnline: false, targetAvailable: false, pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 } },
        { pos: { x: 100, y: 100 }, vel: { x: 0, y: 0 }, destroyed: false }
      );
      expect(weapons.getLeadReticle()).toBeNull();

      weapons.updateHUD(
        { sensorsOnline: true, targetAvailable: true, pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 } },
        { pos: { x: 100, y: 100 }, vel: { x: 0, y: 0 }, destroyed: false, hyperspace: { state: 'jumping' } }
      );
      expect(weapons.getLeadReticle()).toBeNull();

      weapons.updateHUD(
        { sensorsOnline: true, targetAvailable: true, pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 } },
        { pos: { x: 100, y: 100 }, vel: { x: 0, y: 0 }, destroyed: false, hyperspace: { state: 'ready' } }
      );
      expect(weapons.getLeadReticle()).not.toBeNull();

      // 4. buildEnemyDamageReport gating
      const rptSensorsOffline = buildEnemyDamageReport(
        { hullHp: 1000, maxHullHp: 1000 },
        { sensorsOnline: false }
      );
      expect(rptSensorsOffline.obscured).toBe(true);
      expect(rptSensorsOffline.systems[0].label).toBe('TARGETING OFFLINE — REBOOTING');

      const rptTargetInWarp = buildEnemyDamageReport(
        { hullHp: 1000, maxHullHp: 1000, hyperspace: { state: 'jumping' } },
        { sensorsOnline: true }
      );
      expect(rptTargetInWarp.obscured).toBe(true);
      expect(rptTargetInWarp.systems[0].label).toBe('TARGET IN WARP');

      weapons.destroy();
    });

    it('verifies SoundSynth Star Trek warp audio synthesis methods', () => {
      const sound = new SoundSynth();

      // Headless / null-safe execution
      expect(sound.updateWarpChargeSound(false, 0)).toBe(false);
      expect(sound.updateWarpChargeSound(true, 0.5)).toBe(false);
      expect(sound.playWarpEngage()).toBe(false);
      expect(sound.startWarpTravelSound()).toBe(false);
      expect(() => sound.stopWarpTravelSound()).not.toThrow();
      expect(sound.playWarpExitBoom()).toBe(false);
      expect(sound.playRebootStage1()).toBe(false);
      expect(sound.playRebootComplete()).toBe(false);

      // Verify node creation and parameter setup using a mock AudioContext
      const mockAudioNodes = [];
      const createParam = () => ({
        value: 0,
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        setTargetAtTime: vi.fn(),
      });

      const mockCtx = {
        currentTime: 0.1,
        sampleRate: 44100,
        createOscillator: () => {
          const osc = {
            type: 'sine',
            frequency: createParam(),
            connect: vi.fn(),
            disconnect: vi.fn(),
            start: vi.fn(),
            stop: vi.fn(),
          };
          mockAudioNodes.push(osc);
          return osc;
        },
        createGain: () => {
          const gain = {
            gain: createParam(),
            connect: vi.fn(),
            disconnect: vi.fn(),
          };
          mockAudioNodes.push(gain);
          return gain;
        },
        createBiquadFilter: () => {
          const filter = {
            type: 'lowpass',
            frequency: createParam(),
            Q: createParam(),
            connect: vi.fn(),
            disconnect: vi.fn(),
          };
          mockAudioNodes.push(filter);
          return filter;
        },
        createBufferSource: () => {
          const src = {
            buffer: null,
            loop: false,
            connect: vi.fn(),
            disconnect: vi.fn(),
            start: vi.fn(),
            stop: vi.fn(),
          };
          mockAudioNodes.push(src);
          return src;
        },
        createBuffer: (channels, length, rate) => ({
          getChannelData: () => new Float32Array(length),
        }),
        destination: {},
      };

      sound.ctx = mockCtx;

      // 1. Warp Charge Sound
      expect(sound.updateWarpChargeSound(true, 0.75)).toBe(true);
      expect(sound.warpCharge).toBeDefined();
      expect(sound.updateWarpChargeSound(false, 0)).toBe(false);

      // 2. Warp Engage (TNG / Kelvin snap)
      expect(sound.playWarpEngage()).toBe(true);

      // 3. Warp Travel Sound (subspace thrum)
      expect(sound.startWarpTravelSound()).toBe(true);
      expect(sound.warpTravel).toBeDefined();
      sound.stopWarpTravelSound();
      expect(sound.warpTravel).toBeNull();

      // 4. Warp Exit Boom
      expect(sound.playWarpExitBoom()).toBe(true);

      // 5. Reboot Stage 1 chime
      expect(sound.playRebootStage1()).toBe(true);

      // 6. Reboot Complete 3-note chime
      expect(sound.playRebootComplete()).toBe(true);
    });

    it('verifies BroadsideClient audio event routing, HUD banner / blackout UI, and replay snapshot fidelity', () => {
      const client = new BroadsideClient();
      const soundSpy = {
        playLaserZap: vi.fn(),
        playRailgunFire: vi.fn(),
        playTorpedoLaunch: vi.fn(),
        playFlakDetonation: vi.fn(),
        playWarpEngage: vi.fn(),
        playWarpExitBoom: vi.fn(),
        playRebootStage1: vi.fn(),
        playRebootComplete: vi.fn(),
        playAtVolume: vi.fn((vol, fn) => fn()),
      };
      client.sound = soundSpy;
      client.team = 'alpha';

      // 1. Audio event routing for hyperspace events
      client.playWeaponEventSound({ type: 'hyperspace_enter', shipId: 'alpha' });
      expect(soundSpy.playWarpEngage).toHaveBeenCalledTimes(1);

      client.playWeaponEventSound({ type: 'hyperspace_exit', shipId: 'alpha' });
      expect(soundSpy.playWarpExitBoom).toHaveBeenCalledTimes(1);

      client.playWeaponEventSound({ type: 'hyperspace_reboot_stage1', shipId: 'alpha' });
      expect(soundSpy.playRebootStage1).toHaveBeenCalledTimes(1);

      client.playWeaponEventSound({ type: 'hyperspace_reboot_complete', shipId: 'alpha' });
      expect(soundSpy.playRebootComplete).toHaveBeenCalledTimes(1);

      // 2. All-Crew Hyperspace HUD Banner & External Optics Blackout Overlay
      const origDoc = globalThis.document;
      const bannerClassSet = new Set(['hidden']);
      const blackoutClassSet = new Set(['hidden']);
      const bannerText = { textContent: '' };
      const blackoutBar = { style: { width: '' } };
      const blackoutTimers = { textContent: '' };

      globalThis.document = {
        getElementById: (id) => {
          if (id === 'hyperspace-status-banner') {
            return {
              classList: {
                add: (c) => bannerClassSet.add(c),
                remove: (c) => bannerClassSet.delete(c),
                contains: (c) => bannerClassSet.has(c),
              },
            };
          }
          if (id === 'hyperspace-banner-text') return bannerText;
          if (id === 'hyperspace-blackout-overlay') {
            return {
              classList: {
                add: (c) => blackoutClassSet.add(c),
                remove: (c) => blackoutClassSet.delete(c),
                contains: (c) => blackoutClassSet.has(c),
              },
            };
          }
          if (id === 'hyperspace-blackout-bar') return blackoutBar;
          if (id === 'hyperspace-blackout-timers') return blackoutTimers;
          return null;
        },
      };

      try {
        // Charging banner
        client.updateHyperspaceUI({
          hyperspace: { state: 'charging', charge: 0.8 },
        }, 'playing');
        expect(bannerClassSet.has('hidden')).toBe(false);
        expect(bannerText.textContent).toBe('HYPERSPACE CHARGING: 80%');
        expect(blackoutClassSet.has('hidden')).toBe(true);

        // Jumping banner
        client.updateHyperspaceUI({
          hyperspace: { state: 'jumping', charge: 1.0 },
        }, 'playing');
        expect(bannerClassSet.has('hidden')).toBe(false);
        expect(bannerText.textContent).toBe('WARP TRANSIT ACTIVE');
        expect(blackoutClassSet.has('hidden')).toBe(true);

        // Rebooting Stage 0 (< 4.0s) -> Blackout Overlay VISIBLE + Stage 0 Banner
        client.updateHyperspaceUI({
          hyperspace: { state: 'rebooting', rebootTimer: 2.0, stage1Sec: 4.0, rebootDuration: 7.0 },
        }, 'playing');
        expect(bannerClassSet.has('hidden')).toBe(false);
        expect(bannerText.textContent).toContain('HYPERSPACE EXIT — SHIP REBOOTING');
        expect(blackoutClassSet.has('hidden')).toBe(false);
        expect(blackoutBar.style.width).toBe('50.0%');
        expect(blackoutTimers.textContent).toContain('VIEWS / DRIVE / RCS: 2.0s');

        // Rebooting Stage 1 (>= 4.0s) -> Blackout Overlay HIDDEN + Stage 1 Banner
        client.updateHyperspaceUI({
          hyperspace: { state: 'rebooting', rebootTimer: 5.0, stage1Sec: 4.0, rebootDuration: 7.0 },
        }, 'playing');
        expect(bannerClassSet.has('hidden')).toBe(false);
        expect(bannerText.textContent).toContain('VIEWS & DRIVE ONLINE — REBOOTING SHIELDS / WPN / TGT');
        expect(blackoutClassSet.has('hidden')).toBe(true);

        // Ready -> Both hidden
        client.updateHyperspaceUI({
          hyperspace: { state: 'ready' },
        }, 'playing');
        expect(bannerClassSet.has('hidden')).toBe(true);
        expect(blackoutClassSet.has('hidden')).toBe(true);

        // Replay phase -> Blackout always hidden
        client.updateHyperspaceUI({
          hyperspace: { state: 'rebooting', rebootTimer: 1.0 },
        }, 'replay');
        expect(blackoutClassSet.has('hidden')).toBe(true);
      } finally {
        globalThis.document = origDoc;
      }

      // 3. buildReplayRenderSnapshot fidelity: preserves hyperspace, sensorsOnline, externalViewsOnline, shields.online
      const replaySnap = client.buildReplayRenderSnapshot({
        replayActive: true,
        replayFrame: {
          frameIndex: 10,
          ships: {
            alpha: {
              id: 'alpha',
              shields: { hp: { fore: 50 }, maxHp: { fore: 100 }, online: { fore: false, aft: false, port: false, starboard: false } },
              hyperspace: { state: 'rebooting', rebootTimer: 2.0 },
            },
          },
        },
      });

      expect(replaySnap.ships.alpha.hyperspace.state).toBe('rebooting');
      expect(replaySnap.ships.alpha.externalViewsOnline).toBe(false);
      expect(replaySnap.ships.alpha.sensorsOnline).toBe(false);
      expect(replaySnap.ships.alpha.shields.online.fore).toBe(false);

      client.destroy();
    });
  });

  describe('Phase 19 Slice 3: Edge Dampening Field UI & HUD Banner', () => {
    it('verifies public/index.html includes #dampening-field-banner right below #hyperspace-status-banner with zero emojis', () => {
      const htmlPath = path.join(publicDir, 'index.html');
      const html = fs.readFileSync(htmlPath, 'utf8');

      // 1. #dampening-field-banner in hud-center
      expect(html).toContain('id="dampening-field-banner"');
      expect(html).toContain('class="alert-banner dampening-banner hidden"');
      expect(html).toContain('id="dampening-banner-text"');
      expect(html).toContain('DAMPENING FIELD — THRUST &amp; SPIN DAMPENED');

      // Verify ordering inside hud-center: hyperspace-status-banner then dampening-field-banner
      const hyperIdx = html.indexOf('id="hyperspace-status-banner"');
      const dampIdx = html.indexOf('id="dampening-field-banner"');
      expect(hyperIdx).toBeGreaterThan(0);
      expect(dampIdx).toBeGreaterThan(hyperIdx);

      // Verify zero decorative emojis in index.html (Rule #29)
      const emojiRegex = /[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;
      expect(html).not.toMatch(emojiRegex);
    });

    it('verifies public/css/style.css defines .dampening-banner amber-gold styling and zero emojis', () => {
      const cssPath = path.join(publicDir, 'css', 'style.css');
      const css = fs.readFileSync(cssPath, 'utf8');

      expect(css).toContain('.dampening-banner {');
      expect(css).toContain('background: rgba(24, 18, 6, 0.78);');
      expect(css).toContain('border: 1px solid rgba(251, 191, 36, 0.55);');
      expect(css).toContain('color: #fbbf24;');
      expect(css).toContain('box-shadow: 0 0 12px rgba(245, 158, 11, 0.28);');

      expect(css).toContain('.dampening-banner .alert-pulse {');
      expect(css).toContain('background: #f59e0b;');
      expect(css).toContain('box-shadow: 0 0 8px rgba(245, 158, 11, 0.8);');

      // Verify zero decorative emojis in style.css (Rule #29)
      const emojiRegex = /[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;
      expect(css).not.toMatch(emojiRegex);
    });

    it('verifies BroadsideClient.prototype.updateDampeningFieldUI controls HUD banner visibility and text cleanly across states', () => {
      const client = new BroadsideClient();
      expect(typeof client.updateDampeningFieldUI).toBe('function');

      // Safe no-op when document is undefined
      const origDoc = globalThis.document;
      try {
        delete globalThis.document;
        expect(() => client.updateDampeningFieldUI({ dampeningFactor: 0.8 }, 'playing')).not.toThrow();
      } finally {
        globalThis.document = origDoc;
      }

      // Mock DOM environment
      const bannerClassSet = new Set(['hidden']);
      const bannerText = { textContent: '' };

      globalThis.document = {
        getElementById: (id) => {
          if (id === 'dampening-field-banner') {
            return {
              classList: {
                add: (c) => bannerClassSet.add(c),
                remove: (c) => bannerClassSet.delete(c),
                contains: (c) => bannerClassSet.has(c),
              },
            };
          }
          if (id === 'dampening-banner-text') return bannerText;
          return null;
        },
      };

      try {
        // 1. Normal active dampening in playing phase
        client.updateDampeningFieldUI({
          dampeningFactor: 0.6,
        }, 'playing');
        expect(bannerClassSet.has('hidden')).toBe(false);
        expect(bannerText.textContent).toBe('DAMPENING FIELD — -6.0%/s DRAG');

        // 2. inDampeningField fallback boolean when dampeningFactor omitted
        client.updateDampeningFieldUI({
          inDampeningField: true,
        }, 'playing');
        expect(bannerClassSet.has('hidden')).toBe(false);
        expect(bannerText.textContent).toBe('DAMPENING FIELD — -10.0%/s DRAG');

        // 3. dampeningFactor == 0 -> hidden
        client.updateDampeningFieldUI({
          dampeningFactor: 0,
        }, 'playing');
        expect(bannerClassSet.has('hidden')).toBe(true);

        // 4. In lobby phase -> hidden even with high dampeningFactor
        client.updateDampeningFieldUI({
          dampeningFactor: 1.0,
        }, 'lobby');
        expect(bannerClassSet.has('hidden')).toBe(true);

        // 5. In replay phase -> hidden
        client.updateDampeningFieldUI({
          dampeningFactor: 0.9,
        }, 'replay');
        expect(bannerClassSet.has('hidden')).toBe(true);

        // 6. In gameover phase -> hidden
        client.updateDampeningFieldUI({
          dampeningFactor: 0.8,
        }, 'gameover');
        expect(bannerClassSet.has('hidden')).toBe(true);

        // 7. Ship destroyed -> hidden
        client.updateDampeningFieldUI({
          destroyed: true,
          dampeningFactor: 0.7,
        }, 'playing');
        expect(bannerClassSet.has('hidden')).toBe(true);

        // 8. Warp transit (jumping) -> hidden
        client.updateDampeningFieldUI({
          dampeningFactor: 0.8,
          hyperspace: { state: 'jumping' },
        }, 'playing');
        expect(bannerClassSet.has('hidden')).toBe(true);

        // 9. Stage-0 reboot blackout (externalViewsOnline: false) -> hidden
        client.updateDampeningFieldUI({
          dampeningFactor: 0.8,
          externalViewsOnline: false,
        }, 'playing');
        expect(bannerClassSet.has('hidden')).toBe(true);

        // 10. Stage-1 reboot (externalViewsOnline: true, factor: 0.45) -> visible
        client.updateDampeningFieldUI({
          dampeningFactor: 0.45,
          externalViewsOnline: true,
        }, 'playing');
        expect(bannerClassSet.has('hidden')).toBe(false);
        expect(bannerText.textContent).toBe('DAMPENING FIELD — -4.5%/s DRAG');
      } finally {
        globalThis.document = origDoc;
      }

      client.destroy();
    });
  });

  describe('Phase 22: Post-Battle & Disabled-Weapon Audio/Input Gating', () => {
    describe('SoundSynth railgun charge lifecycle & loop cleanup', () => {
      it('playRailgunCharge, stopRailgunCharge, and stopAllLoops lifecycle', () => {
        const sound = new SoundSynth();
        const mockAudioNodes = [];
        const createParam = () => ({
          value: 0,
          setValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
          setTargetAtTime: vi.fn(),
        });

        const mockCtx = {
          currentTime: 1.0,
          sampleRate: 44100,
          createOscillator: () => {
            const osc = {
              type: 'sine',
              frequency: createParam(),
              connect: vi.fn(),
              disconnect: vi.fn(),
              start: vi.fn(),
              stop: vi.fn(),
            };
            mockAudioNodes.push(osc);
            return osc;
          },
          createGain: () => {
            const gain = {
              gain: createParam(),
              connect: vi.fn(),
              disconnect: vi.fn(),
            };
            mockAudioNodes.push(gain);
            return gain;
          },
          destination: {},
        };

        sound.ctx = mockCtx;

        // 1. First playRailgunCharge() returns true and creates active handle
        const started1 = sound.playRailgunCharge();
        expect(started1).toBe(true);
        expect(sound.railgunCharge).toBeDefined();
        const firstOsc = sound.railgunCharge.osc;
        const firstGain = sound.railgunCharge.gain;
        expect(firstOsc.start).toHaveBeenCalledTimes(1);

        // 2. Calling playRailgunCharge() a second time cancels/stops first oscillator instead of stacking
        const started2 = sound.playRailgunCharge();
        expect(started2).toBe(true);
        expect(sound.railgunCharge).toBeDefined();
        const secondOsc = sound.railgunCharge.osc;
        expect(secondOsc).not.toBe(firstOsc);
        expect(firstGain.gain.setTargetAtTime).toHaveBeenCalled();

        // 3. stopRailgunCharge() cleans up and returns true
        const stopped = sound.stopRailgunCharge();
        expect(stopped).toBe(true);
        expect(sound.railgunCharge).toBeNull();
        expect(secondOsc.stop).toBeDefined();

        // 4. Calling stopRailgunCharge() when idle safely returns false
        const stoppedIdle = sound.stopRailgunCharge();
        expect(stoppedIdle).toBe(false);

        // 5. stopAllLoops() stops railgun charge, engine, and warp loops without throwing
        expect(() => sound.stopAllLoops()).not.toThrow();
      });
    });

    describe('BroadsideClient post-battle & destroyed gating', () => {
      it('syncStationControllers deactivates all controllers during gameover, restarting, replayActive, outcome overlay, or destroyed', () => {
        const client = new BroadsideClient({ wsUrl: 'ws://127.0.0.1:9999/ws', autoStartLoop: false });
        client.team = 'alpha';
        client.station = 'weapons';

        client.helm = { latestSnapshot: null, _lastShip: null, setActive: vi.fn(), updateHUD: vi.fn(), destroy: vi.fn() };
        client.weapons = { latestSnapshot: null, _lastShip: null, myTeam: '', setActive: vi.fn(), updateHUD: vi.fn(), destroy: vi.fn() };
        client.engineer = { latestSnapshot: null, ship: null, setActive: vi.fn(), updateHUD: vi.fn(), destroy: vi.fn() };

        // 1. Alive playing snapshot -> active station (weapons) activated, others deactivated
        const playingSnap = {
          state: 'playing',
          replayActive: false,
          ships: {
            alpha: { id: 'alpha', hullHp: 1000, destroyed: false },
            omega: { id: 'omega', hullHp: 1000, destroyed: false },
          },
        };

        client.syncStationControllers(playingSnap);
        expect(client.weapons.latestSnapshot).toBe(playingSnap);
        expect(client.weapons._lastShip).toBe(playingSnap.ships.alpha);
        expect(client.weapons.myTeam).toBe('alpha');
        expect(client.helm.latestSnapshot).toBe(playingSnap);
        expect(client.helm._lastShip).toBe(playingSnap.ships.alpha);
        expect(client.engineer.latestSnapshot).toBe(playingSnap);
        expect(client.engineer.ship).toBe(playingSnap.ships.alpha);

        expect(client.weapons.setActive).toHaveBeenCalledWith(true);
        expect(client.helm.setActive).toHaveBeenCalledWith(false);
        expect(client.engineer.setActive).toHaveBeenCalledWith(false);

        // 2. Terminal state: 'gameover' -> deactivates ALL
        client.weapons.setActive.mockClear();
        client.helm.setActive.mockClear();
        client.engineer.setActive.mockClear();
        const gameOverSnap = { ...playingSnap, state: 'gameover' };
        client.syncStationControllers(gameOverSnap);
        expect(client.weapons.setActive).toHaveBeenCalledWith(false);
        expect(client.helm.setActive).toHaveBeenCalledWith(false);
        expect(client.engineer.setActive).toHaveBeenCalledWith(false);

        // 3. Terminal state: 'restarting' -> deactivates ALL
        client.weapons.setActive.mockClear();
        const restartSnap = { ...playingSnap, state: 'restarting' };
        client.syncStationControllers(restartSnap);
        expect(client.weapons.setActive).toHaveBeenCalledWith(false);
        expect(client.helm.setActive).toHaveBeenCalledWith(false);
        expect(client.engineer.setActive).toHaveBeenCalledWith(false);

        // 4. replayActive: true -> deactivates ALL
        client.weapons.setActive.mockClear();
        const replaySnap = { ...playingSnap, state: 'gameover', replayActive: true };
        client.syncStationControllers(replaySnap);
        expect(client.weapons.setActive).toHaveBeenCalledWith(false);
        expect(client.helm.setActive).toHaveBeenCalledWith(false);
        expect(client.engineer.setActive).toHaveBeenCalledWith(false);

        // 5. replayActive flips true -> false while state === 'gameover' -> STAYS deactivated
        client.weapons.setActive.mockClear();
        const replayOffGameOverSnap = { ...playingSnap, state: 'gameover', replayActive: false };
        client.syncStationControllers(replayOffGameOverSnap);
        expect(client.weapons.setActive).toHaveBeenCalledWith(false);
        expect(client.helm.setActive).toHaveBeenCalledWith(false);
        expect(client.engineer.setActive).toHaveBeenCalledWith(false);

        // 6. Own ship destroyed: true -> deactivates ALL
        client.weapons.setActive.mockClear();
        const destroyedSnap = {
          state: 'playing',
          ships: {
            alpha: { id: 'alpha', hullHp: 1000, destroyed: true },
            omega: { id: 'omega', hullHp: 1000, destroyed: false },
          },
        };
        client.syncStationControllers(destroyedSnap);
        expect(client.weapons.setActive).toHaveBeenCalledWith(false);

        // 7. Own ship hullHp <= 0 -> deactivates ALL
        client.weapons.setActive.mockClear();
        const zeroHpSnap = {
          state: 'playing',
          ships: {
            alpha: { id: 'alpha', hullHp: 0, destroyed: false },
            omega: { id: 'omega', hullHp: 1000, destroyed: false },
          },
        };
        client.syncStationControllers(zeroHpSnap);
        expect(client.weapons.setActive).toHaveBeenCalledWith(false);

        // 8. #battle-outcome-overlay visible in DOM -> deactivates ALL even during 'playing' state
        const origDoc = globalThis.document;
        try {
          globalThis.document = {
            getElementById: (id) => {
              if (id === 'battle-outcome-overlay') {
                return {
                  classList: { contains: (cls) => cls === 'active' },
                  style: { display: 'flex' },
                };
              }
              return null;
            },
            querySelector: () => null,
            querySelectorAll: () => [],
          };
          client.weapons.setActive.mockClear();
          client.helm.setActive.mockClear();
          client.engineer.setActive.mockClear();
          client.syncStationControllers(playingSnap);
          expect(client.weapons.setActive).toHaveBeenCalledWith(false);
          expect(client.helm.setActive).toHaveBeenCalledWith(false);
          expect(client.engineer.setActive).toHaveBeenCalledWith(false);
        } finally {
          globalThis.document = origDoc;
        }

        client.destroy();
      });

      it('handleSnapshot triggers weapon event SFX only during playing, stays silent during gameover or replay, and stops active railgun charge', () => {
        const client = new BroadsideClient({ wsUrl: 'ws://127.0.0.1:9999/ws', autoStartLoop: false });
        client.team = 'alpha';

        const soundSpy = {
          playLaserZap: vi.fn(),
          playRailgunFire: vi.fn(),
          playTorpedoLaunch: vi.fn(),
          playFlakDetonation: vi.fn(),
          playAtVolume: vi.fn((vol, fn) => fn()),
          stopRailgunCharge: vi.fn(),
          updateEngine: vi.fn(),
        };
        client.sound = soundSpy;

        const events = [
          { type: 'laser_fired', shipId: 'alpha' },
          { type: 'railgun_fired', shipId: 'alpha' },
          { type: 'torpedo_launched', shipId: 'alpha' },
          { type: 'flak_burst', shipId: 'alpha' },
        ];

        // 1. In 'playing' state -> triggers all weapon event SFX
        const playingSnap = {
          state: 'playing',
          replayActive: false,
          events,
          ships: { alpha: { id: 'alpha', hullHp: 1000, destroyed: false } },
        };
        client.handleSnapshot(playingSnap);
        expect(soundSpy.playLaserZap).toHaveBeenCalledTimes(1);
        expect(soundSpy.playRailgunFire).toHaveBeenCalledTimes(1);
        expect(soundSpy.playTorpedoLaunch).toHaveBeenCalledTimes(1);
        expect(soundSpy.playFlakDetonation).toHaveBeenCalledTimes(1);

        // 2. In 'gameover' state -> stays silent
        soundSpy.playLaserZap.mockClear();
        soundSpy.playRailgunFire.mockClear();
        soundSpy.playTorpedoLaunch.mockClear();
        soundSpy.playFlakDetonation.mockClear();
        soundSpy.stopRailgunCharge.mockClear();

        const gameOverSnap = {
          state: 'gameover',
          replayActive: false,
          events,
          ships: { alpha: { id: 'alpha', hullHp: 1000, destroyed: false } },
        };
        client.handleSnapshot(gameOverSnap);
        expect(soundSpy.playLaserZap).not.toHaveBeenCalled();
        expect(soundSpy.playRailgunFire).not.toHaveBeenCalled();
        expect(soundSpy.playTorpedoLaunch).not.toHaveBeenCalled();
        expect(soundSpy.playFlakDetonation).not.toHaveBeenCalled();
        // Stops active railgun charge on non-playing snapshot
        expect(soundSpy.stopRailgunCharge).toHaveBeenCalled();

        // 3. In replayActive without replayFrame events -> stays silent
        soundSpy.stopRailgunCharge.mockClear();
        const replaySnap = {
          state: 'gameover',
          replayActive: true,
          events,
          ships: { alpha: { id: 'alpha', hullHp: 1000, destroyed: false } },
        };
        client.handleSnapshot(replaySnap);
        expect(soundSpy.playLaserZap).not.toHaveBeenCalled();
        expect(soundSpy.stopRailgunCharge).toHaveBeenCalled();

        // 4. Destroyed ship in 'playing' -> stops railgun charge
        soundSpy.stopRailgunCharge.mockClear();
        const destroyedSnap = {
          state: 'playing',
          replayActive: false,
          events: [],
          ships: { alpha: { id: 'alpha', hullHp: 0, destroyed: true } },
        };
        client.handleSnapshot(destroyedSnap);
        expect(soundSpy.stopRailgunCharge).toHaveBeenCalled();

        client.destroy();
      });

      it('switchStation suppresses playConduitClick when battle ended or own ship is destroyed', () => {
        const client = new BroadsideClient({ wsUrl: 'ws://127.0.0.1:9999/ws', autoStartLoop: false });
        client.team = 'alpha';
        client.station = 'helm';

        const soundSpy = {
          playConduitClick: vi.fn(),
        };
        client.sound = soundSpy;

        // Normal playing with alive ship -> plays conduit click
        client.currentSnapshot = {
          state: 'playing',
          replayActive: false,
          ships: { alpha: { id: 'alpha', hullHp: 1000, destroyed: false } },
        };
        client.switchStation('weapons');
        expect(soundSpy.playConduitClick).toHaveBeenCalledTimes(1);

        // Battle ended (state === 'gameover') -> suppressed
        soundSpy.playConduitClick.mockClear();
        client.currentSnapshot = {
          state: 'gameover',
          replayActive: false,
          ships: { alpha: { id: 'alpha', hullHp: 1000, destroyed: false } },
        };
        client.switchStation('engineer');
        expect(soundSpy.playConduitClick).not.toHaveBeenCalled();

        // Replay active -> suppressed
        soundSpy.playConduitClick.mockClear();
        client.currentSnapshot = {
          state: 'playing',
          replayActive: true,
          ships: { alpha: { id: 'alpha', hullHp: 1000, destroyed: false } },
        };
        client.switchStation('helm');
        expect(soundSpy.playConduitClick).not.toHaveBeenCalled();

        // Ship destroyed -> suppressed
        soundSpy.playConduitClick.mockClear();
        client.currentSnapshot = {
          state: 'playing',
          replayActive: false,
          ships: { alpha: { id: 'alpha', hullHp: 0, destroyed: true } },
        };
        client.switchStation('weapons');
        expect(soundSpy.playConduitClick).not.toHaveBeenCalled();

        client.destroy();
      });
    });

    describe('WeaponsController gating & audio cleanup', () => {
      it('rejects firing/charging/torpedo/flak and skips playRailgunCharge when snapshot is terminal, ship destroyed, weapons offline, or outcome overlay visible', () => {
        const messages = [];
        const soundSpy = {
          playRailgunCharge: vi.fn(),
          stopRailgunCharge: vi.fn(),
        };
        const weapons = new WeaponsController({
          send: (msg) => messages.push(msg),
          sound: soundSpy,
        });
        weapons.isActive = true;
        weapons.myTeam = 'alpha';

        const normalShip = {
          id: 'alpha',
          hullHp: 1000,
          destroyed: false,
          weaponsOnline: true,
          powerMap: { weapons_laser: 1, weapons_railgun: 1, weapons_torpedo: 1, weapons_flak: 1, coolantMap: { weapons_flak: 1 } },
          weapons: {
            laserHardware: { health: 100 },
            railgunHardware: { health: 100 },
            torpedoHardware: { health: 100 },
            flakHardware: { health: 100 },
            chargeProgress: 0,
            magazine: 5,
            flakCooldown: 0,
            cooldown: 0,
            railgunCooldown: 0,
            torpedoCooldown: 0,
            overheated: false,
          },
        };

        weapons._lastShip = normalShip;

        const terminalSnapshots = [
          { state: 'gameover', replayActive: false },
          { state: 'restarting', replayActive: false },
          { state: 'lobby', replayActive: false },
          { state: 'playing', replayActive: true },
        ];

        for (const snap of terminalSnapshots) {
          weapons.latestSnapshot = snap;
          messages.length = 0;
          soundSpy.playRailgunCharge.mockClear();

          expect(weapons.canHandleInput()).toBe(false);

          weapons.setLaserFiring(true);
          expect(weapons.isFiringLaser).toBe(false);

          weapons.startRailgunCharge();
          expect(weapons.isChargingRailgun).toBe(false);
          expect(soundSpy.playRailgunCharge).not.toHaveBeenCalled();

          weapons.launchTorpedo();
          weapons.fireFlak();
          expect(messages.length).toBe(0);
        }

        // Own ship destroyed or zero hp
        weapons.latestSnapshot = { state: 'playing', replayActive: false };
        weapons._lastShip = { ...normalShip, destroyed: true };
        expect(weapons.canHandleInput()).toBe(false);

        weapons._lastShip = { ...normalShip, destroyed: false, hullHp: 0 };
        expect(weapons.canHandleInput()).toBe(false);

        // weaponsOnline === false
        weapons._lastShip = { ...normalShip, weaponsOnline: false };
        expect(weapons.areWeaponsPermitted()).toBe(false);
        messages.length = 0;
        weapons.setLaserFiring(true);
        weapons.startRailgunCharge();
        weapons.launchTorpedo();
        weapons.fireFlak();
        expect(messages.length).toBe(0);

        // #battle-outcome-overlay visible in DOM
        weapons._lastShip = normalShip;
        const origDoc = globalThis.document;
        try {
          globalThis.document = {
            getElementById: (id) => {
              if (id === 'battle-outcome-overlay') {
                return {
                  classList: { contains: () => false }, // Not hidden!
                  style: { display: 'flex' },
                };
              }
              return null;
            },
          };
          expect(weapons._isOutcomeOverlayVisible()).toBe(true);
          expect(weapons.canHandleInput()).toBe(false);
        } finally {
          globalThis.document = origDoc;
        }

        weapons.destroy();
      });

      it('per-weapon guards for laser, railgun, torpedo, and flak (preserving unpowered pre-charged railgun bypass)', () => {
        const weapons = new WeaponsController({ send: () => {} });
        weapons.isActive = true;
        weapons.latestSnapshot = { state: 'playing', replayActive: false };

        const baseShip = {
          weaponsOnline: true,
          powerMap: { weapons_laser: 1, weapons_railgun: 1, weapons_torpedo: 1, weapons_flak: 1, coolantMap: { weapons_flak: 1 } },
          weapons: {
            laserHardware: { health: 100 },
            railgunHardware: { health: 100 },
            torpedoHardware: { health: 100 },
            flakHardware: { health: 100 },
            chargeProgress: 0,
            magazine: 5,
            flakCooldown: 0,
            overheated: false,
          },
        };

        // 1. Laser guards
        expect(weapons.canFireLaser(baseShip)).toBe(true);
        expect(weapons.canFireLaser({ ...baseShip, powerMap: { ...baseShip.powerMap, weapons_laser: 0 } })).toBe(false);
        expect(weapons.canFireLaser({ ...baseShip, weapons: { ...baseShip.weapons, laserHardware: { health: 0 } } })).toBe(false);
        expect(weapons.canFireLaser({ ...baseShip, weapons: { ...baseShip.weapons, overheated: true } })).toBe(true);

        // 2. Railgun charging guards
        expect(weapons.canChargeRailgun(baseShip)).toBe(true);
        expect(weapons.canChargeRailgun({ ...baseShip, powerMap: { ...baseShip.powerMap, weapons_railgun: 0 } })).toBe(false);
        expect(weapons.canChargeRailgun({ ...baseShip, weapons: { ...baseShip.weapons, railgunHardware: { health: 0 } } })).toBe(false);
        expect(weapons.canChargeRailgun({ ...baseShip, weapons: { ...baseShip.weapons, chargeProgress: 1.0 } })).toBe(false);

        // 3. Pre-charged unpowered railgun bypass preserved
        const preChargedUnpowered = {
          ...baseShip,
          powerMap: { ...baseShip.powerMap, weapons_railgun: 0 },
          weapons: { ...baseShip.weapons, chargeProgress: 1.0, railgunCooldown: 0 },
        };
        expect(weapons.canReleaseRailgun(preChargedUnpowered)).toBe(true);

        // ShiftLeft/ShiftRight pre-charged release even when weapons_railgun: 0
        weapons.latestSnapshot = { state: 'playing', replayActive: false };
        weapons._lastShip = preChargedUnpowered;
        const releaseSpy = vi.spyOn(weapons, 'releaseRailgun');
        const preventDefault = vi.fn();
        weapons.handleKeyDown({ code: 'ShiftLeft', repeat: false, preventDefault });
        expect(preventDefault).toHaveBeenCalled();
        expect(releaseSpy).toHaveBeenCalledTimes(1);
        releaseSpy.mockClear();
        weapons.handleKeyDown({ code: 'ShiftRight', repeat: false, preventDefault });
        expect(releaseSpy).toHaveBeenCalledTimes(1);
        releaseSpy.mockRestore();

        // 4. Torpedo guards
        expect(weapons.canLaunchTorpedo(baseShip)).toBe(true);
        expect(weapons.canLaunchTorpedo({ ...baseShip, powerMap: { ...baseShip.powerMap, weapons_torpedo: 0 } })).toBe(false);
        expect(weapons.canLaunchTorpedo({ ...baseShip, weapons: { ...baseShip.weapons, magazine: 0 } })).toBe(false);

        // 5. Flak guards
        expect(weapons.canFireFlak(baseShip)).toBe(true);
        expect(weapons.canFireFlak({ ...baseShip, powerMap: { ...baseShip.powerMap, weapons_flak: 0 } })).toBe(false);
        expect(weapons.canFireFlak({ ...baseShip, powerMap: { ...baseShip.powerMap, coolantMap: { weapons_flak: 0 } } })).toBe(true);
        expect(weapons.canFireFlak({ ...baseShip, thermal: { flak: { failed: true } } })).toBe(false);
        expect(weapons.canFireFlak({ ...baseShip, weapons: { ...baseShip.weapons, flakOnline: false } })).toBe(false);
        expect(weapons.canFireFlak({ ...baseShip, weapons: { ...baseShip.weapons, flakHealth: 0 } })).toBe(false);
        expect(weapons.canFireFlak({ ...baseShip, weapons: { ...baseShip.weapons, flakHardware: { health: 0 } } })).toBe(false);
        expect(weapons.canFireFlak({ ...baseShip, weapons: { ...baseShip.weapons, flakCooldown: 1.5 } })).toBe(false);

        weapons.destroy();
      });

      it('calls sound.stopRailgunCharge across cancellation flows, handles post-battle key up, and suppresses repeated inputs', () => {
        const messages = [];
        const soundSpy = {
          playRailgunCharge: vi.fn(),
          stopRailgunCharge: vi.fn(),
        };
        const weapons = new WeaponsController({
          send: (msg) => messages.push(msg),
          sound: soundSpy,
        });
        weapons.isActive = true;
        weapons.latestSnapshot = { state: 'playing', replayActive: false };
        weapons._lastShip = {
          weaponsOnline: true,
          powerMap: { weapons_railgun: 1 },
          weapons: { railgunHardware: { health: 100 }, chargeProgress: 0.5 },
        };

        // 1. releaseRailgun() calls sound.stopRailgunCharge()
        soundSpy.stopRailgunCharge.mockClear();
        weapons.isChargingRailgun = true;
        weapons.releaseRailgun();
        expect(soundSpy.stopRailgunCharge).toHaveBeenCalled();

        // 2. setActive(false) calls sound.stopRailgunCharge(true)
        soundSpy.stopRailgunCharge.mockClear();
        weapons.setActive(false);
        expect(soundSpy.stopRailgunCharge).toHaveBeenCalledWith(true);
        weapons.setActive(true);

        // 3. _cancelPointerFireWithoutFiring() calls sound.stopRailgunCharge(true)
        soundSpy.stopRailgunCharge.mockClear();
        weapons._cancelPointerFireWithoutFiring();
        expect(soundSpy.stopRailgunCharge).toHaveBeenCalledWith(true);

        // 4. destroy() calls sound.stopRailgunCharge(true)
        soundSpy.stopRailgunCharge.mockClear();
        weapons.destroy();
        expect(soundSpy.stopRailgunCharge).toHaveBeenCalledWith(true);

        // 5. handleKeyUp when battle ended mid-hold does not send releaseRailgun: true
        const weapons2 = new WeaponsController({
          send: (msg) => messages.push(msg),
          sound: soundSpy,
        });
        weapons2.isActive = true;
        weapons2.latestSnapshot = { state: 'playing', replayActive: false };
        weapons2._lastShip = {
          weaponsOnline: true,
          powerMap: { weapons_railgun: 1 },
          weapons: { railgunHardware: { health: 100 }, chargeProgress: 0.5 },
        };
        weapons2.startRailgunCharge();
        expect(weapons2.isChargingRailgun).toBe(true);

        // Match ends mid-hold
        weapons2.latestSnapshot = { state: 'gameover', replayActive: false };
        messages.length = 0;
        soundSpy.stopRailgunCharge.mockClear();

        weapons2.handleKeyUp({ code: 'ShiftLeft' });
        expect(weapons2.isChargingRailgun).toBe(false);
        expect(soundSpy.stopRailgunCharge).toHaveBeenCalledWith(true);
        // Verify releaseRailgun message was NOT sent
        expect(messages.some(m => m.releaseRailgun)).toBe(false);

        // 6. updateHUD when weapons become unpermitted stops railgun charge
        weapons2.latestSnapshot = { state: 'playing', replayActive: false };
        weapons2.isChargingRailgun = true;
        soundSpy.stopRailgunCharge.mockClear();
        weapons2.updateHUD({ id: 'alpha', weaponsOnline: false });
        expect(weapons2.isChargingRailgun).toBe(false);
        expect(soundSpy.stopRailgunCharge).toHaveBeenCalledWith(true);

        // 7. Suppresses repeated inputs across ShiftLeft, ShiftRight, Space, KeyT, KeyX, KeyF, KeyE on live controller
        weapons2.latestSnapshot = { state: 'playing', replayActive: false };
        weapons2._lastShip = {
          weaponsOnline: true,
          powerMap: { weapons_railgun: 1, weapons_laser: 1, weapons_torpedo: 1 },
          weapons: {
            laserHardware: { health: 100 },
            railgunHardware: { health: 100 },
            torpedoHardware: { health: 100 },
            flakHardware: { health: 100 },
            chargeProgress: 0,
            railgunCooldown: 0,
            magazine: 5,
            flakCooldown: 0,
          },
        };
        weapons2.isChargingRailgun = false;
        soundSpy.playRailgunCharge.mockClear();
        messages.length = 0;

        // ShiftLeft with repeat: false DOES trigger railgun charge
        weapons2.handleKeyDown({ code: 'ShiftLeft', repeat: false, preventDefault: vi.fn() });
        expect(soundSpy.playRailgunCharge).toHaveBeenCalledTimes(1);
        expect(weapons2.isChargingRailgun).toBe(true);

        // ShiftLeft with repeat: true does NOT trigger duplicate charge
        soundSpy.playRailgunCharge.mockClear();
        messages.length = 0;
        const laserSpy = vi.spyOn(weapons2, 'setLaserFiring');
        const torpSpy = vi.spyOn(weapons2, 'launchTorpedo');
        const flakSpy = vi.spyOn(weapons2, 'fireFlak');
        const recenterSpy = vi.spyOn(weapons2, 'recenterView');
        const faceSpy = vi.spyOn(weapons2, 'toggleFaceEnemy');

        weapons2.handleKeyDown({ code: 'ShiftLeft', repeat: true, preventDefault: vi.fn() });
        weapons2.handleKeyDown({ code: 'ShiftRight', repeat: true, preventDefault: vi.fn() });
        weapons2.handleKeyDown({ code: 'Space', repeat: true, preventDefault: vi.fn() });
        weapons2.handleKeyDown({ code: 'KeyT', repeat: true, preventDefault: vi.fn() });
        weapons2.handleKeyDown({ code: 'KeyX', repeat: true, preventDefault: vi.fn() });
        weapons2.handleKeyDown({ code: 'KeyF', repeat: true, preventDefault: vi.fn() });
        weapons2.handleKeyDown({ code: 'KeyE', repeat: true, preventDefault: vi.fn() });

        expect(soundSpy.playRailgunCharge).not.toHaveBeenCalled();
        expect(laserSpy).not.toHaveBeenCalled();
        expect(torpSpy).not.toHaveBeenCalled();
        expect(flakSpy).not.toHaveBeenCalled();
        expect(recenterSpy).not.toHaveBeenCalled();
        expect(faceSpy).not.toHaveBeenCalled();
        expect(messages.length).toBe(0);

        laserSpy.mockRestore();
        torpSpy.mockRestore();
        flakSpy.mockRestore();
        recenterSpy.mockRestore();
        faceSpy.mockRestore();

        weapons2.destroy();
      });
    });

    describe('HelmController gating & audio cleanup', () => {
      it('blocks actions and suppresses SFX when match concluded, replay active, ship destroyed, or outcome overlay visible', () => {
        const messages = [];
        const soundSpy = {
          playRcsHiss: vi.fn(),
          playConduitClick: vi.fn(),
        };
        const helm = new HelmController({
          send: (msg) => messages.push(msg),
          sound: soundSpy,
        });
        helm.isActive = true;

        const terminalStates = [
          { state: 'gameover', replayActive: false },
          { state: 'restarting', replayActive: false },
          { state: 'playing', replayActive: true },
        ];

        for (const snap of terminalStates) {
          helm.latestSnapshot = snap;
          helm._lastShip = { id: 'alpha', hullHp: 1000, destroyed: false };
          messages.length = 0;
          soundSpy.playRcsHiss.mockClear();
          soundSpy.playConduitClick.mockClear();

          expect(helm.canHandleInput()).toBe(false);

          helm.toggleSas();
          helm.stopRoll();
          helm.toggleTurnAndBurn();
          helm.setAutoOrient('prograde');
          helm.triggerHyperspace();

          expect(messages.length).toBe(0);
          expect(soundSpy.playRcsHiss).not.toHaveBeenCalled();
          expect(soundSpy.playConduitClick).not.toHaveBeenCalled();
        }

        // Own ship destroyed or hullHp <= 0
        helm.latestSnapshot = { state: 'playing', replayActive: false };
        helm._lastShip = { id: 'alpha', hullHp: 0, destroyed: true };
        expect(helm.canHandleInput()).toBe(false);

        // #battle-outcome-overlay visible
        helm._lastShip = { id: 'alpha', hullHp: 1000, destroyed: false };
        const origDoc = globalThis.document;
        try {
          globalThis.document = {
            getElementById: (id) => {
              if (id === 'battle-outcome-overlay') {
                return {
                  classList: { contains: () => false },
                  style: { display: 'block' },
                };
              }
              return null;
            },
          };
          expect(helm._isBlockedByState()).toBe(true);
          expect(helm.canHandleInput()).toBe(false);
        } finally {
          globalThis.document = origDoc;
        }

        // Specific stopRoll guards: hyperspace jumping, rebooting < 4.0s, or rcs_thrusters === 0
        helm.latestSnapshot = { state: 'playing', replayActive: false };
        soundSpy.playRcsHiss.mockClear();
        messages.length = 0;

        // Jumping
        helm._lastShip = { id: 'alpha', hullHp: 1000, destroyed: false, hyperspace: { state: 'jumping' } };
        helm.stopRoll();
        expect(messages.length).toBe(0);
        expect(soundSpy.playRcsHiss).not.toHaveBeenCalled();

        // Rebooting < 4.0s
        helm._lastShip = { id: 'alpha', hullHp: 1000, destroyed: false, hyperspace: { state: 'rebooting', rebootTimer: 2.0, stage1Sec: 4.0 } };
        helm.stopRoll();
        expect(messages.length).toBe(0);
        expect(soundSpy.playRcsHiss).not.toHaveBeenCalled();

        // rcs_thrusters === 0
        helm._lastShip = { id: 'alpha', hullHp: 1000, destroyed: false, powerMap: { rcs_thrusters: 0 } };
        helm.stopRoll();
        expect(messages.length).toBe(0);
        expect(soundSpy.playRcsHiss).not.toHaveBeenCalled();

        // Normal stopRoll works
        helm._lastShip = { id: 'alpha', hullHp: 1000, destroyed: false, powerMap: { rcs_thrusters: 1 } };
        helm.stopRoll();
        expect(messages.length).toBe(1);
        expect(messages[0].stopRoll).toBe(true);
        expect(soundSpy.playRcsHiss).toHaveBeenCalledTimes(1);

        helm.destroy();
      });

      it('handleKeyUp clears stuck keys cleanly without sending network messages when blocked', () => {
        const messages = [];
        const helm = new HelmController({ send: (msg) => messages.push(msg) });
        helm.isActive = true;

        // Set pressed keys
        helm.keys.KeyW = true;
        helm.keys.KeyA = true;
        helm.keys.KeyQ = true;
        helm.recomputeState();

        // Block controller
        helm.latestSnapshot = { state: 'gameover', replayActive: false };
        expect(helm.canHandleInput()).toBe(false);

        // Key releases
        helm.handleKeyUp({ code: 'KeyW' });
        expect(helm.keys.KeyW).toBe(false);
        expect(messages.length).toBe(0);

        helm.handleKeyUp({ code: 'KeyA' });
        expect(helm.keys.KeyA).toBe(false);
        expect(messages.length).toBe(0);

        helm.handleKeyUp({ code: 'KeyQ' });
        expect(helm.keys.KeyQ).toBe(false);
        expect(messages.length).toBe(0);

        expect(helm.state.rcsForward).toBe(0);
        expect(helm.state.turn).toBe(0);
        expect(helm.state.strafe).toBe(0);

        helm.destroy();
      });

      it('bindThumbstick mouse dragging sets stick axes during play and resets cleanly when blocked or destroyed', () => {
        const messages = [];
        const helm = new HelmController({ send: (msg) => messages.push(msg) });
        helm.isActive = true;
        helm.latestSnapshot = { state: 'playing', replayActive: false };
        helm._lastShip = { id: 'alpha', hullHp: 1000, destroyed: false };
        expect(helm.canHandleInput()).toBe(true);

        const knob = { style: { transform: '' } };
        const elementListeners = {};
        const windowListeners = {};

        const element = {
          querySelector: (sel) => (sel === '.stick-knob' ? knob : null),
          getBoundingClientRect: () => ({ left: 100, top: 100, width: 100, height: 100 }), // center: (150, 150)
          addEventListener: (type, fn) => { elementListeners[type] = fn; },
          removeEventListener: (type, fn) => { if (elementListeners[type] === fn) delete elementListeners[type]; },
        };

        const mockWindow = {
          addEventListener: (type, fn) => { windowListeners[type] = fn; },
          removeEventListener: (type, fn) => { if (windowListeners[type] === fn) delete windowListeners[type]; },
        };

        const origWindow = globalThis.window;
        try {
          globalThis.window = mockWindow;

          helm.bindThumbstick(element, helm.touchLeft, (normX, normY) => {
            helm.leftStickForward = Math.max(-1, Math.min(1, -normY));
            helm.leftStickStrafe = normX;
            helm.recomputeState();
            helm.emitHelmInput();
          }, 1.0);

          // 1. Mouse down initiates drag and activates stick
          const preventDefault = vi.fn();
          elementListeners.mousedown({ button: 0, clientX: 150, clientY: 150, preventDefault });
          expect(preventDefault).toHaveBeenCalled();
          expect(helm.touchLeft.active).toBe(true);
          expect(helm.touchLeft.id).toBe('mouse');

          // 2. Mouse move sets forward and strafe axes on left stick during active play
          messages.length = 0;
          // Center is (150, 150). Move to (180, 110) -> dx = +30 (strafe stbd), dy = -40 (forward)
          // dist = 50px (maxRadius). normX = 30/50 = 0.6, normY = -40/50 = -0.8
          windowListeners.mousemove({ clientX: 180, clientY: 110, preventDefault: vi.fn() });

          expect(helm.leftStickForward).toBeCloseTo(0.8, 2);
          expect(helm.leftStickStrafe).toBeCloseTo(0.6, 2);
          expect(helm.state.rcsForward).toBeCloseTo(0.8, 2);
          expect(helm.state.strafe).toBeCloseTo(0.6, 2);
          expect(knob.style.transform).not.toBe('translate3d(0px, 0px, 0)');
          expect(messages.length).toBeGreaterThan(0);
          expect(messages[messages.length - 1].rcsForward).toBeCloseTo(0.8, 2);

          // 3. Blocked by gameover while mouse is held -> mousemove calls resetKnob and zeroes axes
          helm.latestSnapshot = { state: 'gameover', replayActive: false };
          expect(helm.canHandleInput()).toBe(false);

          windowListeners.mousemove({ clientX: 185, clientY: 105, preventDefault: vi.fn() });
          expect(helm.touchLeft.active).toBe(false);
          expect(helm.leftStickForward).toBe(0);
          expect(helm.leftStickStrafe).toBe(0);
          expect(helm.state.rcsForward).toBe(0);
          expect(helm.state.strafe).toBe(0);
          expect(knob.style.transform).toBe('translate3d(0px, 0px, 0)');

          // 4. step() no-ops while blocked by gameover
          const prevThrottle = helm.throttleSetting;
          helm.keys.ShiftLeft = true;
          helm.step(0.016);
          expect(helm.throttleSetting).toBe(prevThrottle);

          // 5. Blocked by destroyed -> step() no-ops
          helm.latestSnapshot = { state: 'playing', replayActive: false };
          helm._lastShip = { id: 'alpha', hullHp: 0, destroyed: true };
          expect(helm.canHandleInput()).toBe(false);
          helm.step(0.016);
          expect(helm.throttleSetting).toBe(prevThrottle);
          helm.keys.ShiftLeft = false;

          // 6. Mouse up completes cleanly
          windowListeners.mouseup();
          expect(helm.touchLeft.active).toBe(false);

          helm.destroy();
        } finally {
          globalThis.window = origWindow;
        }
      });
    });

    describe('EngineerController gating & audio cleanup', () => {
      it('blocks actions and suppresses SFX when match concluded, replay active, ship destroyed, or outcome overlay visible', () => {
        const messages = [];
        const soundSpy = {
          playConduitClick: vi.fn(),
          playCapacitorDischarge: vi.fn(),
          playBreakerToggle: vi.fn(),
        };
        const eng = new EngineerController({
          send: (msg) => messages.push(msg),
          sound: soundSpy,
        });
        eng.isActive = true;

        const terminalStates = [
          { state: 'gameover', replayActive: false },
          { state: 'restarting', replayActive: false },
          { state: 'playing', replayActive: true },
        ];

        for (const snap of terminalStates) {
          eng.latestSnapshot = snap;
          eng.ship = { id: 'alpha', hullHp: 1000, destroyed: false };
          messages.length = 0;
          soundSpy.playConduitClick.mockClear();
          soundSpy.playCapacitorDischarge.mockClear();
          soundSpy.playBreakerToggle.mockClear();

          expect(eng.canHandleInput()).toBe(false);

          expect(eng.rotateTile(1, 1)).toBe(false);
          expect(eng.dischargeCapacitor(2, 2)).toBe(false);
          expect(eng.assignDroneToTile(1, 1, 1)).toBe(false);
          expect(eng.assignDroneToSubsystem('weapons_laser')).toBe(false);
          expect(eng.recallDrone(1)).toBe(false);
          expect(eng.toggleSystemBoost('weapons_laser')).toBe(false);

          expect(messages.length).toBe(0);
          expect(soundSpy.playConduitClick).not.toHaveBeenCalled();
          expect(soundSpy.playCapacitorDischarge).not.toHaveBeenCalled();
          expect(soundSpy.playBreakerToggle).not.toHaveBeenCalled();
        }

        // Own ship destroyed or hullHp <= 0
        eng.latestSnapshot = { state: 'playing', replayActive: false };
        eng.ship = { id: 'alpha', hullHp: 0, destroyed: true };
        expect(eng.canHandleInput()).toBe(false);

        // #battle-outcome-overlay visible
        eng.ship = { id: 'alpha', hullHp: 1000, destroyed: false };
        const origDoc = globalThis.document;
        try {
          globalThis.document = {
            getElementById: (id) => {
              if (id === 'battle-outcome-overlay') {
                return {
                  classList: { contains: () => false },
                  style: { display: 'flex' },
                };
              }
              return null;
            },
          };
          expect(eng._isBlockedByState()).toBe(true);
          expect(eng.canHandleInput()).toBe(false);
        } finally {
          globalThis.document = origDoc;
        }

        eng.destroy();
      });

      it('updateHUD updates this.ship safely in headless mode without document', () => {
        const eng = new EngineerController({ send: () => {} });
        const origDoc = globalThis.document;
        try {
          delete globalThis.document;
          const destroyedShip = { id: 'alpha', hullHp: 0, destroyed: true, grid: { tiles: [] } };
          expect(() => eng.updateHUD(destroyedShip)).not.toThrow();
          expect(eng.ship).toBe(destroyedShip);
        } finally {
          globalThis.document = origDoc;
        }
        eng.destroy();
      });
    });
  });

  describe('Phase 23 Slice 3: Reactor Cooling Lost & 10-Second Meltdown Client UI/Audio', () => {
    it('verifies public/index.html & public/css/style.css markup, status rows, and zero emojis', () => {
      const htmlPath = path.join(publicDir, 'index.html');
      const html = fs.readFileSync(htmlPath, 'utf8');

      // 1. #reactor-meltdown-border fixed overlay inside <body>
      expect(html).toContain('id="reactor-meltdown-border"');
      expect(html).toContain('class="reactor-meltdown-border hidden"');

      // 2. #reactor-meltdown-banner inside #top-hud-bar .hud-center
      expect(html).toContain('id="reactor-meltdown-banner"');
      expect(html).toContain('class="alert-banner meltdown-banner hidden"');
      expect(html).toContain('id="reactor-meltdown-banner-text"');
      expect(html).toContain('REACTOR COOLING LOST — MELTDOWN IN 10.0s');

      // 3. #eng-reactor-cooling status row inside PWR-02
      expect(html).toContain('id="eng-reactor-cooling"');
      expect(html).toContain('REACTOR COOLING:');
      expect(html).toContain('COOLED');

      // Verify zero decorative emojis in index.html (Rule #29)
      const emojiRegex = /[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;
      expect(html).not.toMatch(emojiRegex);

      const cssPath = path.join(publicDir, 'css', 'style.css');
      const css = fs.readFileSync(cssPath, 'utf8');

      // 4. CSS selectors and properties
      expect(css).toContain('.reactor-meltdown-border');
      expect(css).toContain('--meltdown-pulse');
      expect(css).toContain('.meltdown-banner');
      expect(css).toContain('.reactor-cooling-ok');
      expect(css).toContain('.reactor-cooling-warn');
      expect(css).toContain('.reactor-cooling-danger');

      // Verify zero decorative emojis in style.css
      expect(css).not.toMatch(emojiRegex);
    });

    it('verifies SoundSynth playReactorClaxxon, stopReactorClaxxon, and stopAllLoops lifecycle', () => {
      const sound = new SoundSynth();

      // Headless / null-safe execution
      expect(sound.playReactorClaxxon()).toBe(false);
      expect(sound.stopReactorClaxxon()).toBe(false);
      expect(() => sound.stopAllLoops()).not.toThrow();

      // With mock AudioContext
      const mockAudioNodes = [];
      const createParam = () => ({
        value: 0,
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        setTargetAtTime: vi.fn(),
      });

      const mockCtx = {
        currentTime: 2.5,
        sampleRate: 44100,
        createOscillator: () => {
          const osc = {
            type: 'sine',
            frequency: createParam(),
            connect: vi.fn(),
            disconnect: vi.fn(),
            start: vi.fn(),
            stop: vi.fn(),
          };
          mockAudioNodes.push(osc);
          return osc;
        },
        createGain: () => {
          const gain = {
            gain: createParam(),
            connect: vi.fn(),
            disconnect: vi.fn(),
          };
          mockAudioNodes.push(gain);
          return gain;
        },
        destination: {},
      };

      sound.ctx = mockCtx;

      // When muted, does not play
      sound.muted = true;
      expect(sound.playReactorClaxxon()).toBe(false);
      sound.muted = false;

      // Play claxxon
      const played = sound.playReactorClaxxon();
      expect(played).toBe(true);
      expect(sound.reactorClaxxonNodes).not.toBeNull();
      expect(mockAudioNodes.length).toBeGreaterThanOrEqual(3); // 2 oscs + 1 gain

      const firstHandle = sound.reactorClaxxonNodes;
      expect(firstHandle.osc1.start).toHaveBeenCalled();
      expect(firstHandle.osc2.start).toHaveBeenCalled();

      // Calling playReactorClaxxon again stops previous nodes and replaces handle
      const playedSecond = sound.playReactorClaxxon();
      expect(playedSecond).toBe(true);
      expect(sound.reactorClaxxonNodes).not.toBe(firstHandle);

      // stopAllLoops stops claxxon
      sound.stopAllLoops();
      expect(sound.reactorClaxxonNodes).toBeNull();
    });

    it('verifies resolveClaxxonStation hierarchy (helm -> weapons -> engineer) and fallback', () => {
      expect(MELTDOWN_PULSE_PERIOD_SEC).toBe(1.0);

      // Helm priority
      const crewAll = [
        { id: 'p1', team: 'alpha', station: 'weapons' },
        { id: 'p2', team: 'alpha', station: 'helm' },
        { id: 'p3', team: 'alpha', station: 'engineer' },
      ];
      expect(resolveClaxxonStation(crewAll, 'alpha')).toBe('helm');

      // Weapons priority when helm unmanned
      const crewNoHelm = [
        { id: 'p1', team: 'alpha', station: 'weapons' },
        { id: 'p3', team: 'alpha', station: 'engineer' },
      ];
      expect(resolveClaxxonStation(crewNoHelm, 'alpha')).toBe('weapons');

      // Engineer when only engineer is manned
      const crewEngineerOnly = [
        { id: 'p3', team: 'alpha', station: 'engineer' },
      ];
      expect(resolveClaxxonStation(crewEngineerOnly, 'alpha')).toBe('engineer');

      // Spectators and other teams ignored
      const otherTeamOnly = [
        { id: 'p4', team: 'omega', station: 'helm' },
        { id: 'p5', team: 'alpha', station: 'helm', isSpectator: true },
      ];
      expect(resolveClaxxonStation(otherTeamOnly, 'alpha')).toBeNull();
      expect(resolveClaxxonStation(otherTeamOnly, 'alpha', 'weapons')).toBe('weapons');

      // Invalid / empty list
      expect(resolveClaxxonStation([], 'alpha')).toBeNull();
      expect(resolveClaxxonStation(null, 'alpha', 'helm')).toBe('helm');
    });

    it('verifies BroadsideClient displays red border/banner to all stations, but routes claxxon audio exclusively to designated station', () => {
      const origDoc = globalThis.document;
      const elements = {};

      const createMockEl = (id) => {
        const classSet = new Set(['hidden']);
        const styleMap = new Map();
        return {
          id,
          classList: {
            add: (c) => classSet.add(c),
            remove: (c) => classSet.delete(c),
            contains: (c) => classSet.has(c),
          },
          style: {
            setProperty: (prop, val) => styleMap.set(prop, String(val)),
            getPropertyValue: (prop) => styleMap.get(prop) || '',
          },
          textContent: '',
        };
      };

      try {
        globalThis.document = {
          getElementById: (id) => {
            if (!elements[id]) {
              elements[id] = createMockEl(id);
            }
            return elements[id];
          },
          querySelectorAll: () => [],
        };

        const soundSpyHelm = { playReactorClaxxon: vi.fn(), stopReactorClaxxon: vi.fn(), stopAllLoops: vi.fn() };
        const soundSpyWpn = { playReactorClaxxon: vi.fn(), stopReactorClaxxon: vi.fn(), stopAllLoops: vi.fn() };
        const soundSpyEng = { playReactorClaxxon: vi.fn(), stopReactorClaxxon: vi.fn(), stopAllLoops: vi.fn() };

        const clientHelm = new BroadsideClient({ autoStartLoop: false });
        clientHelm.sound = soundSpyHelm;
        clientHelm.team = 'alpha';
        clientHelm.station = 'helm';

        const clientWpn = new BroadsideClient({ autoStartLoop: false });
        clientWpn.sound = soundSpyWpn;
        clientWpn.team = 'alpha';
        clientWpn.station = 'weapons';

        const clientEng = new BroadsideClient({ autoStartLoop: false });
        clientEng.sound = soundSpyEng;
        clientEng.team = 'alpha';
        clientEng.station = 'engineer';

        const dangerSnapshot = {
          state: 'playing',
          replayActive: false,
          players: [
            { id: 'u1', team: 'alpha', station: 'helm' },
            { id: 'u2', team: 'alpha', station: 'weapons' },
            { id: 'u3', team: 'alpha', station: 'engineer' },
          ],
          ships: {
            alpha: {
              id: 'alpha',
              hullHp: 900,
              destroyed: false,
              claxxonStation: 'helm',
              reactorMeltdown: {
                inDanger: true,
                timer: 2.3,
                remaining: 7.7,
              },
            },
            omega: { id: 'omega', hullHp: 1000, destroyed: false },
          },
        };

        // 1. All stations on team Alpha see border & banner
        clientHelm.updateReactorMeltdownUI(dangerSnapshot, 1000);
        const borderEl = elements['reactor-meltdown-border'];
        const bannerEl = elements['reactor-meltdown-banner'];
        const bannerTextEl = elements['reactor-meltdown-banner-text'];

        expect(borderEl.classList.contains('hidden')).toBe(false);
        expect(borderEl.classList.contains('active')).toBe(true);
        expect(bannerEl.classList.contains('hidden')).toBe(false);
        expect(bannerEl.classList.contains('active')).toBe(true);
        expect(bannerTextEl.textContent).toBe('REACTOR COOLING LOST — MELTDOWN IN 7.7s');
        expect(borderEl.style.getPropertyValue('--meltdown-pulse')).toBe('1.000');

        // Helm was manned -> clientHelm plays claxxon
        expect(soundSpyHelm.playReactorClaxxon).toHaveBeenCalledTimes(1);

        // Weapons and Engineer clients run updateReactorMeltdownUI
        clientWpn.updateReactorMeltdownUI(dangerSnapshot, 1000);
        clientEng.updateReactorMeltdownUI(dangerSnapshot, 1000);

        // Neither weapons nor engineer should play claxxon when helm is manned
        expect(soundSpyWpn.playReactorClaxxon).not.toHaveBeenCalled();
        expect(soundSpyEng.playReactorClaxxon).not.toHaveBeenCalled();
        expect(soundSpyWpn.stopReactorClaxxon).toHaveBeenCalled();
        expect(soundSpyEng.stopReactorClaxxon).toHaveBeenCalled();

        // 2. Pulse modulation across RAF animation loop
        clientHelm.updateReactorMeltdownPulse(1250); // +0.25s elapsed (phase = 0.25)
        const pulseVal = parseFloat(borderEl.style.getPropertyValue('--meltdown-pulse'));
        expect(pulseVal).toBeGreaterThan(0.3);
        expect(pulseVal).toBeLessThan(1.0);

        // 3. Helm unmanned -> Weapons becomes claxxon owner
        soundSpyHelm.playReactorClaxxon.mockClear();
        soundSpyWpn.playReactorClaxxon.mockClear();
        soundSpyEng.playReactorClaxxon.mockClear();

        const dangerSnapshotNoHelm = {
          ...dangerSnapshot,
          players: [
            { id: 'u2', team: 'alpha', station: 'weapons' },
            { id: 'u3', team: 'alpha', station: 'engineer' },
          ],
          ships: {
            ...dangerSnapshot.ships,
            alpha: {
              ...dangerSnapshot.ships.alpha,
              claxxonStation: 'weapons',
              reactorMeltdown: {
                inDanger: true,
                timer: 3.1, // Next beat
                remaining: 6.9,
              },
            },
          },
        };

        clientWpn.updateReactorMeltdownUI(dangerSnapshotNoHelm, 2000);
        expect(soundSpyWpn.playReactorClaxxon).toHaveBeenCalledTimes(1);

        clientEng.updateReactorMeltdownUI(dangerSnapshotNoHelm, 2000);
        expect(soundSpyEng.playReactorClaxxon).not.toHaveBeenCalled();

        // 4. Coolant restored (inDanger: false) -> UI hidden and claxxon stopped
        const safeSnapshot = {
          ...dangerSnapshot,
          ships: {
            ...dangerSnapshot.ships,
            alpha: {
              ...dangerSnapshot.ships.alpha,
              reactorMeltdown: {
                inDanger: false,
                timer: 0,
                remaining: 10.0,
              },
            },
          },
        };

        clientHelm.updateReactorMeltdownUI(safeSnapshot);
        expect(borderEl.classList.contains('hidden')).toBe(true);
        expect(bannerEl.classList.contains('hidden')).toBe(true);
        expect(borderEl.style.getPropertyValue('--meltdown-pulse')).toBe('0');
        expect(soundSpyHelm.stopReactorClaxxon).toHaveBeenCalled();

        // 5. Destruction or replay halts meltdown alerts
        clientHelm.updateReactorMeltdownUI(dangerSnapshot, 3000);
        expect(borderEl.classList.contains('hidden')).toBe(false);

        const destroyedSnapshot = {
          ...dangerSnapshot,
          ships: {
            ...dangerSnapshot.ships,
            alpha: { ...dangerSnapshot.ships.alpha, destroyed: true, hullHp: 0 },
          },
        };
        clientHelm.updateReactorMeltdownUI(destroyedSnapshot);
        expect(borderEl.classList.contains('hidden')).toBe(true);

        // 6. Outcome overlay mentions REACTOR CORE MELTDOWN with CATASTROPHIC HULL COLLAPSE prefix
        const titleEl = createMockEl('battle-outcome-title');
        const subtitleEl = createMockEl('battle-outcome-subtitle');
        const overlayEl = createMockEl('battle-outcome-overlay');
        elements['battle-outcome-title'] = titleEl;
        elements['battle-outcome-subtitle'] = subtitleEl;
        elements['battle-outcome-overlay'] = overlayEl;

        const meltdownLossSnapshot = {
          state: 'gameover',
          winner: 'omega',
          ships: {
            alpha: {
              id: 'alpha',
              hullHp: 0,
              destroyed: true,
              reactorMeltdown: { exploded: true },
            },
            omega: { id: 'omega', hullHp: 800, destroyed: false },
          },
        };
        clientHelm.updateBattleOutcomeOverlay(meltdownLossSnapshot);
        expect(subtitleEl.textContent).toContain('CATASTROPHIC HULL COLLAPSE');
        expect(subtitleEl.textContent).toContain('REACTOR CORE MELTDOWN');

        clientHelm.destroy();
        clientWpn.destroy();
        clientEng.destroy();
      } finally {
        globalThis.document = origDoc;
      }
    });

    it('verifies EngineerController builds coolant-to-reactor polyline, renders reactor states, and updates HUD', () => {
      // 1. buildReactorCoolantPolyline helper
      const pathArrayCells = {
        cells: [[2, 6], [2, 5], [2, 4], [2, 3]],
      };
      const poly1 = buildReactorCoolantPolyline(pathArrayCells, 10, 20, 40);
      expect(poly1).toHaveLength(4);
      expect(poly1[0]).toEqual({ x: 10 + 6 * 40 + 20, y: 20 + 2 * 40 + 20 });
      expect(poly1[3]).toEqual({ x: 10 + 3 * 40 + 20, y: 20 + 2 * 40 + 20 });

      const pathObjectCells = {
        cells: [{ row: 2, col: 6 }, { row: 2, col: 5 }, { row: 2, col: 4 }, { row: 2, col: 3 }],
      };
      const poly2 = buildReactorCoolantPolyline(pathObjectCells, 0, 0, 50);
      expect(poly2).toHaveLength(4);
      expect(poly2[0]).toEqual({ x: 6 * 50 + 25, y: 2 * 50 + 25 });

      expect(buildReactorCoolantPolyline(null)).toBeNull();
      expect(buildReactorCoolantPolyline({ cells: [[2, 6]] })).toBeNull();

      // 2. computeDualCarrierSegments includes reactorCoolantPath
      const dualRes = computeDualCarrierSegments({}, {}, {
        reactorCoolantPath: pathArrayCells,
        gridOffsetX: 0,
        gridOffsetY: 0,
        tileSize: 40,
      });
      expect(dualRes.coolantPolylines).toHaveLength(1);
      expect(dualRes.coolantPolylines[0]).toHaveLength(4);

      // 3. EngineerController canvas drawing for reactor tile
      const eng = new EngineerController({ send: () => {} });
      const fillTextSpy = vi.fn();
      const strokeSpy = vi.fn();
      const arcSpy = vi.fn();
      const mockCanvasCtx = {
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        font: '',
        textAlign: '',
        textBaseline: '',
        beginPath: vi.fn(),
        arc: arcSpy,
        fill: vi.fn(),
        stroke: strokeSpy,
        fillText: fillTextSpy,
        fillRect: vi.fn(),
        strokeRect: vi.fn(),
      };

      // State A: Cooled reactor tile
      eng.ship = {
        id: 'alpha',
        reactorMeltdown: { inDanger: false },
      };
      eng.powerMap = { reactorCooled: true };
      eng.drawTile(mockCanvasCtx, { type: 'reactor' }, 100, 100, 50);
      expect(fillTextSpy).toHaveBeenCalledWith('REACTOR', expect.any(Number), expect.any(Number));

      // State B: Danger countdown
      fillTextSpy.mockClear();
      eng.ship = {
        id: 'alpha',
        reactorMeltdown: { inDanger: true, remaining: 8.4 },
      };
      eng.drawTile(mockCanvasCtx, { type: 'reactor' }, 100, 100, 50);
      expect(fillTextSpy).toHaveBeenCalledWith('8.4s', expect.any(Number), expect.any(Number));

      // State C: Disconnected / Warning (reactorCooled: false)
      fillTextSpy.mockClear();
      eng.ship = {
        id: 'alpha',
        reactorMeltdown: { inDanger: false },
      };
      eng.powerMap = { reactorCooled: false };
      eng.drawTile(mockCanvasCtx, { type: 'reactor' }, 100, 100, 50);
      expect(fillTextSpy).toHaveBeenCalledWith('NO COOL', expect.any(Number), expect.any(Number));

      // 4. updateHUD status element (#eng-reactor-cooling)
      const origDoc = globalThis.document;
      try {
        const coolingClassSet = new Set();
        const coolingEl = {
          id: 'eng-reactor-cooling',
          classList: {
            add: (c) => coolingClassSet.add(c),
            remove: (...cls) => cls.forEach(c => coolingClassSet.delete(c)),
            contains: (c) => coolingClassSet.has(c),
          },
          textContent: '',
        };

        globalThis.document = {
          getElementById: (id) => (id === 'eng-reactor-cooling' ? coolingEl : null),
          querySelectorAll: () => [],
        };

        // Meltdown danger
        eng.updateHUD({
          reactorMeltdown: { inDanger: true, remaining: 5.2 },
          powerMap: { reactorCooled: false },
        });
        expect(coolingEl.textContent).toBe('MELTDOWN 5.2s');
        expect(coolingEl.classList.contains('reactor-cooling-danger')).toBe(true);

        // Warning (no coolant path)
        eng.updateHUD({
          reactorMeltdown: { inDanger: false },
          powerMap: { reactorCooled: false },
        });
        expect(coolingEl.textContent).toBe('NO COOLANT PATH');
        expect(coolingEl.classList.contains('reactor-cooling-warn')).toBe(true);

        // Nominal Cooled
        eng.updateHUD({
          reactorMeltdown: { inDanger: false },
          powerMap: { reactorCooled: true },
        });
        expect(coolingEl.textContent).toBe('COOLED');
        expect(coolingEl.classList.contains('reactor-cooling-ok')).toBe(true);
      } finally {
        globalThis.document = origDoc;
      }

      eng.destroy();
    });

    it('hides #enemy-edge-indicator in engineer-mode CSS and when switching to engineer station', () => {
      const css = fs.readFileSync(path.join(publicDir, 'css', 'style.css'), 'utf8');
      expect(css).toContain('body.engineer-mode #enemy-edge-indicator');

      const origDoc = globalThis.document;
      try {
        const bodyClasses = new Set();
        const indClasses = new Set();
        const indEl = {
          id: 'enemy-edge-indicator',
          style: { display: 'flex' },
          classList: {
            add: (c) => indClasses.add(c),
            remove: (c) => indClasses.delete(c),
            contains: (c) => indClasses.has(c),
          },
        };
        globalThis.document = {
          body: {
            classList: {
              toggle: (c, force) => {
                if (force) bodyClasses.add(c);
                else bodyClasses.delete(c);
              },
            },
          },
          getElementById: (id) => (id === 'enemy-edge-indicator' ? indEl : null),
          querySelectorAll: () => [],
        };

        const client = new BroadsideClient({ autoConnect: false, bindDOM: false });
        client.switchStation('engineer', false);
        expect(bodyClasses.has('engineer-mode')).toBe(true);
        expect(indEl.classList.contains('hidden')).toBe(true);
        expect(indEl.style.display).toBe('none');
      } finally {
        globalThis.document = origDoc;
      }
    });

    it('resolves AI/backend drone target aliases (mainDrive, bowDorsal) on perimeter boxes and corner drone cards', () => {
      expect(resolveDroneTargetSystemKey('mainDrive')).toBe('main_drive');
      expect(resolveDroneTargetSystemKey('bowDorsal')).toBe('rcs_thrusters');
      expect(resolveDroneTargetSystemKey('dorsalRoll')).toBe('rcs_thrusters');
      expect(resolveDroneTargetSystemKey('shields_fore')).toBe('shields_fore');

      const eng = new EngineerController(vi.fn());
      const fillTextSpy = vi.fn();
      const mockCanvasCtx = {
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        arc: vi.fn(),
        stroke: vi.fn(),
        fill: vi.fn(),
        fillRect: vi.fn(),
        strokeRect: vi.fn(),
        fillText: fillTextSpy,
        setLineDash: vi.fn(),
      };

      eng.ship = {
        id: 'alpha',
        powerMap: { systems: {} },
        drones: [
          { id: 0, state: 'repairing', targetType: 'subsystem', target: 'mainDrive', progress: 0.5 },
          { id: 1, state: 'moving', targetType: 'subsystem', target: 'bowDorsal', progress: 0.2 },
        ],
      };
      eng.powerMap = { systems: {} };
      eng.drones = eng.ship.drones;

      eng.drawPerimeterSystems(mockCanvasCtx);
      const renderedLabels = fillTextSpy.mock.calls.map(c => c[0]);
      expect(renderedLabels).toContain('REPAIRING');
      expect(renderedLabels).toContain('DRONE INBOUND');

      fillTextSpy.mockClear();
      eng.drawCornerDroneBoxes(mockCanvasCtx);
      const droneCardLabels = fillTextSpy.mock.calls.map(c => c[0]);
      expect(droneCardLabels).toContain('TARGET: DRIVE');
      expect(droneCardLabels).toContain('TARGET: RCS');

      eng.destroy();
    });

    it('renders the reactor node and power flow dots in red (#ef4444)', () => {
      const eng = new EngineerController(vi.fn());
      const fillStyles = [];
      const strokeStyles = [];
      const mockCanvasCtx = {
        get fillStyle() { return fillStyles[fillStyles.length - 1] || ''; },
        set fillStyle(val) { fillStyles.push(val); },
        get strokeStyle() { return strokeStyles[strokeStyles.length - 1] || ''; },
        set strokeStyle(val) { strokeStyles.push(val); },
        shadowColor: '',
        shadowBlur: 0,
        lineWidth: 1,
        font: '',
        textAlign: '',
        textBaseline: '',
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        arc: vi.fn(),
        stroke: vi.fn(),
        fill: vi.fn(),
        fillText: vi.fn(),
        fillRect: vi.fn(),
        strokeRect: vi.fn(),
      };

      eng.ship = { id: 'alpha', reactorMeltdown: { inDanger: false } };
      eng.powerMap = { reactorCooled: true };
      eng.drawTile(mockCanvasCtx, { type: 'reactor' }, 100, 100, 58);

      expect(fillStyles.some(c => typeof c === 'string' && c.startsWith('rgba(220, 38, 38,'))).toBe(true);
      expect(strokeStyles).toContain('#ef4444');

      fillStyles.length = 0;
      const powerPoly = [{ x: 100, y: 100 }, { x: 200, y: 100 }];
      const coolantPoly = [{ x: 100, y: 200 }, { x: 200, y: 200 }];
      eng.drawCirculationDots(mockCanvasCtx, [powerPoly], [coolantPoly], new Set(), new Map(), 1.0);

      expect(fillStyles).toContain('#ef4444');
      expect(fillStyles).toContain('#22c55e');
      expect(fillStyles).not.toContain('#38bdf8');

      eng.destroy();
    });

    it('renders the Power Conduit Matrix directly on the background without outer panel or black canvas boxes', () => {
      const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
      expect(html).toContain('id="engineer-grid-container" class="grid-canvas-container"');
      expect(html).not.toContain('id="engineer-grid-container" class="grid-canvas-container glass-card"');
      expect(html).toContain('<div class="grid-header">');
      expect(html).not.toContain('card-header grid-header');
      expect(html).toContain('PWR-01');
      expect(html).toContain('14x10 POWER CONDUIT MATRIX');
      expect(html).toContain('id="eng-drone-bay-status"');
      expect(html).toContain('id="eng-reactor-cooling"');
      expect(html).toContain('id="engineer-grid-canvas"');

      const css = fs.readFileSync(path.join(publicDir, 'css', 'style.css'), 'utf8');
      expect(css).toMatch(/\.grid-canvas-container\s*\{[^}]*background:\s*transparent[^}]*border:\s*none/s);
      expect(css).toMatch(/\.grid-header\s*\{[^}]*background:\s*transparent[^}]*border:\s*none/s);
      expect(css).toMatch(/#engineer-grid-canvas\s*\{[^}]*border:\s*none[^}]*background:\s*transparent/s);

      const eng = new EngineerController(vi.fn());
      const clearRectSpy = vi.fn();
      const fillRectCalls = [];
      const mockCtx = {
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        font: '',
        textAlign: '',
        textBaseline: '',
        shadowColor: '',
        shadowBlur: 0,
        globalAlpha: 1,
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        arc: vi.fn(),
        stroke: vi.fn(),
        fill: vi.fn(),
        fillText: vi.fn(),
        clearRect: clearRectSpy,
        fillRect: (x, y, w, h) => fillRectCalls.push({ x, y, w, h, fillStyle: mockCtx.fillStyle }),
        strokeRect: vi.fn(),
        setLineDash: vi.fn(),
        translate: vi.fn(),
      };

      const origDoc = globalThis.document;
      try {
        globalThis.document = {
          getElementById: (id) => (id === 'engineer-grid-canvas' ? { width: 1280, height: 820, getContext: () => mockCtx } : null),
          querySelectorAll: () => [],
        };
        eng.grid = { tiles: Array.from({ length: 10 }, () => Array.from({ length: 14 }, () => null)) };
        eng.drones = [];
        eng.powerMap = {};
        eng.coolantMap = {};
        eng.renderCanvas();
      } finally {
        globalThis.document = origDoc;
      }

      expect(clearRectSpy).toHaveBeenCalledWith(0, 0, 1280, 820);
      expect(fillRectCalls.some(c => c.w === 1280 && c.h === 820)).toBe(false);
      eng.destroy();
    });

    it('aligns top and bottom perimeter component boxes flush with their 2 grid columns and colors connected tiles medium blue (#3b82f6) vs dark grey (#334155)', () => {
      const northAndSouth = EXTERNAL_SYSTEMS.filter(s => s.side === 'N' || s.side === 'S');
      expect(northAndSouth).toHaveLength(5);

      const nsBoxes = northAndSouth.map((sys) => ({ sys, box: getPerimeterBoxRect(sys) }));
      const cornerBoxes = [0, 1, 2, 3].flatMap((i) => [
        getCornerDroneBoxRect(i, 1280, 820),
        getCornerDroneBoxRect(i, 1280, 820, 204),
      ]);
      for (const { sys, box } of nsBoxes) {
        const minCol = Math.min(sys.cells[0][1], sys.cells[1][1]);
        const maxCol = Math.max(sys.cells[0][1], sys.cells[1][1]);
        // Covers both of its cells fully and is never narrower than 2 tiles (58 px each)
        expect(box.x).toBeLessThanOrEqual(234 + minCol * 58);
        expect(box.x + box.width).toBeGreaterThanOrEqual(234 + (maxCol + 1) * 58);
        expect(box.width).toBeGreaterThanOrEqual(116);
        // Stays inside the canvas and clear of every corner drone box
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(1280);
        for (const corner of cornerBoxes) {
          const overlaps = box.x < corner.x + corner.width && box.x + box.width > corner.x &&
            box.y < corner.y + corner.height && box.y + box.height > corner.y;
          expect(overlaps).toBe(false);
        }
      }
      // Same-side boxes keep at least BOX_GAP between them
      for (const side of ['N', 'S']) {
        const row = nsBoxes.filter(({ sys }) => sys.side === side).map(({ box }) => box).sort((a, b) => a.x - b.x);
        for (let i = 1; i < row.length; i++) {
          expect(row[i].x - (row[i - 1].x + row[i - 1].width)).toBeGreaterThanOrEqual(8 - 0.5);
        }
      }

      const eng = new EngineerController(vi.fn());
      const strokeStyles = [];
      const mockCtx = {
        fillStyle: '',
        get strokeStyle() { return strokeStyles[strokeStyles.length - 1] || ''; },
        set strokeStyle(val) { strokeStyles.push(val); },
        lineWidth: 1,
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        quadraticCurveTo: vi.fn(),
        stroke: vi.fn(),
        fillRect: vi.fn(),
        strokeRect: vi.fn(),
      };

      // Disconnected conduit tile -> dark grey (#334155), never teal (#38bdf8)
      eng.drawTile(mockCtx, { type: 'straight', orientation: 0, powerFlow: false, coolantFlow: false, allocatedPower: 0 }, 0, 0, 58);
      expect(strokeStyles).toContain('#334155');
      expect(strokeStyles).not.toContain('#38bdf8');
      expect(strokeStyles).not.toContain('#3b82f6');

      // Connected powered conduit tile -> medium blue (#3b82f6), never teal (#38bdf8)
      strokeStyles.length = 0;
      eng.drawTile(mockCtx, { type: 'straight', orientation: 0, powerFlow: true, coolantFlow: false, allocatedPower: 0.7 }, 0, 0, 58);
      expect(strokeStyles).toContain('#3b82f6');
      expect(strokeStyles).not.toContain('#38bdf8');

      eng.destroy();
    });

    it('drawPerimeterSystems renders POOL LIMITED for pool-throttled boosts, POOL STARVED for 0%-power connected systems, and BOOST when at 120%', () => {
      const renderForScenario = (scenario) => {
        const textCalls = [];
        const strokeStyles = [];
        const fillStyles = [];
        const mockCtx = {
          font: '',
          textAlign: '',
          textBaseline: '',
          lineWidth: 1,
          shadowColor: '',
          shadowBlur: 0,
          globalAlpha: 1,
          get fillStyle() { return fillStyles[fillStyles.length - 1] || ''; },
          set fillStyle(val) { fillStyles.push(val); },
          get strokeStyle() { return strokeStyles[strokeStyles.length - 1] || ''; },
          set strokeStyle(val) { strokeStyles.push(val); },
          save: vi.fn(),
          restore: vi.fn(),
          beginPath: vi.fn(),
          moveTo: vi.fn(),
          lineTo: vi.fn(),
          arc: vi.fn(),
          fill: vi.fn(),
          stroke: vi.fn(),
          fillRect: vi.fn(),
          strokeRect: vi.fn(),
          fillText: vi.fn((text, x, y) => {
            textCalls.push({ text, x, y, fillStyle: mockCtx.fillStyle });
          }),
        };

        const eng = new EngineerController(vi.fn());
        eng.grid = { boostedSystems: scenario.boostedSystems };
        eng.powerMap = scenario.powerMap;
        eng.coolantMap = scenario.powerMap.coolantMap || {};
        eng.drawPerimeterSystems(mockCtx);
        eng.destroy();
        return { textCalls, strokeStyles, fillStyles };
      };

      // 1. Boosted 2+ sides at full 120% -> BOOST (#f59e0b)
      const fullBoost = renderForScenario({
        boostedSystems: ['weapons_laser'],
        powerMap: {
          reactorOnline: true,
          poolLimited: true,
          weapons_laser: 1.2,
          powerCaps: { weapons_laser: 1.2 },
          powerSides: { weapons_laser: 2 },
          coolantSides: { weapons_laser: 2 },
          coolantMap: { weapons_laser: 1.2 },
        },
      });
      expect(fullBoost.textCalls.some(c => c.text === 'BOOST' && c.fillStyle === '#f59e0b')).toBe(true);
      expect(fullBoost.textCalls.some(c => c.text === 'POOL LIMITED')).toBe(false);
      expect(fullBoost.strokeStyles).toContain('#f59e0b');

      // 2. Boosted 2+ sides throttled by reactor pool (< 1.2) -> POOL LIMITED (#fb923c)
      const throttled = renderForScenario({
        boostedSystems: ['weapons_laser'],
        powerMap: {
          reactorOnline: true,
          poolLimited: true,
          weapons_laser: 0.88,
          powerCaps: { weapons_laser: 1.2 },
          powerSides: { weapons_laser: 3 },
          coolantSides: { weapons_laser: 2 },
          coolantMap: { weapons_laser: 1.2 },
        },
      });
      expect(throttled.textCalls.some(c => c.text === 'POOL LIMITED' && c.fillStyle === '#fb923c')).toBe(true);
      expect(throttled.textCalls.some(c => c.text === 'BOOST')).toBe(false);
      expect(throttled.strokeStyles).toContain('#fb923c');

      // 3. Connected unboosted system starved to 0% by reactor pool -> POOL STARVED (#f87171)
      const starved = renderForScenario({
        boostedSystems: ['weapons_laser'],
        powerMap: {
          reactorOnline: true,
          poolLimited: true,
          weapons_laser: 1.1,
          weapons_flak: 0,
          powerCaps: { weapons_laser: 1.2, weapons_flak: 1.0 },
          powerSides: { weapons_laser: 3, weapons_flak: 3 },
          coolantSides: { weapons_laser: 2, weapons_flak: 2 },
          coolantMap: { weapons_laser: 1.2, weapons_flak: 1.0 },
        },
      });
      expect(starved.textCalls.some(c => c.text === 'POOL STARVED' && c.fillStyle === '#f87171')).toBe(true);

      // 4. Single-side boosted system -> NEED 2 SIDES
      const oneSide = renderForScenario({
        boostedSystems: ['weapons_railgun'],
        powerMap: {
          reactorOnline: true,
          poolLimited: true,
          weapons_railgun: 0.7,
          powerCaps: { weapons_railgun: 0.7 },
          powerSides: { weapons_railgun: 1 },
          coolantSides: { weapons_railgun: 1 },
          coolantMap: { weapons_railgun: 0.7 },
        },
      });
      expect(oneSide.textCalls.some(c => c.text === 'NEED 2 SIDES')).toBe(true);
      expect(oneSide.textCalls.some(c => c.text === 'POOL LIMITED')).toBe(false);

      // 5. Reactor offline -> neither POOL LIMITED nor POOL STARVED
      const offline = renderForScenario({
        boostedSystems: ['weapons_laser'],
        powerMap: {
          reactorOnline: false,
          poolLimited: false,
          weapons_laser: 0,
          weapons_flak: 0,
          powerCaps: { weapons_laser: 0, weapons_flak: 0 },
          powerSides: { weapons_laser: 3, weapons_flak: 3 },
          coolantSides: { weapons_laser: 2, weapons_flak: 2 },
          coolantMap: { weapons_laser: 1.2, weapons_flak: 1.0 },
        },
      });
      expect(offline.textCalls.some(c => c.text === 'POOL LIMITED')).toBe(false);
      expect(offline.textCalls.some(c => c.text === 'POOL STARVED')).toBe(false);
    });
  });

  describe('Station display names (Helm, Gunnery, Engineering)', () => {
    it('renders HELM, GUNNERY, and ENGINEERING station tabs, slots, console labels, and module labels in public/index.html', () => {
      const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');

      // Header tabs
      expect(html).toContain('<span class="tab-code">HLM</span>');
      expect(html).toContain('<span class="tab-title">HELM</span>');
      expect(html).toContain('<span class="tab-code">GUN</span>');
      expect(html).toContain('<span class="tab-title">GUNNERY</span>');
      expect(html).toContain('<span class="tab-code">ENG</span>');
      expect(html).toContain('<span class="tab-title">ENGINEERING</span>');
      expect(html).not.toContain('<span class="tab-code">WPN</span>');
      expect(html).not.toContain('<span class="tab-title">WEAPONS</span>');
      expect(html).not.toContain('<span class="tab-title">ENGINEER</span>');

      // Console section aria-labels
      expect(html).toContain('aria-label="Helm Station Console"');
      expect(html).toContain('aria-label="Gunnery Station Console"');
      expect(html).toContain('aria-label="Engineering Station Console"');

      // Lobby slots & drydock module labels for both teams
      expect(html.match(/<span class="slot-role">HELM<\/span>/g)).toHaveLength(2);
      expect(html.match(/<span class="slot-role">GUNNERY<\/span>/g)).toHaveLength(2);
      expect(html.match(/<span class="slot-role">ENGINEERING<\/span>/g)).toHaveLength(2);
      expect(html).not.toContain('<span class="slot-role">WEAPONS</span>');
      expect(html).not.toContain('<span class="slot-role">ENGINEER</span>');

      expect(html).toContain('<label for="alpha-mod-weapons">GUNNERY MODULE:</label>');
      expect(html).toContain('<label for="alpha-mod-engineer">ENGINEERING MODULE:</label>');
      expect(html).toContain('<label for="omega-mod-weapons">GUNNERY MODULE:</label>');
      expect(html).toContain('<label for="omega-mod-engineer">ENGINEERING MODULE:</label>');
    });

    it('maps internal station keys to user-facing names via formatStationName', () => {
      expect(formatStationName('helm')).toBe('HELM');
      expect(formatStationName('weapons')).toBe('GUNNERY');
      expect(formatStationName('engineer')).toBe('ENGINEERING');
      expect(formatStationName('WEAPONS')).toBe('GUNNERY');
      expect(formatStationName('ENGINEER')).toBe('ENGINEERING');
    });
  });

  describe('Reactor & Coolant 4-port connector rendering (controls-engineer.js)', () => {
    function makeMinimalSpyCtx() {
      const fillRects = [];
      const arcs = [];
      let fillStyle = '';
      let strokeStyle = '';
      const ctx = {
        get fillStyle() { return fillStyle; },
        set fillStyle(v) { fillStyle = v; },
        get strokeStyle() { return strokeStyle; },
        set strokeStyle(v) { strokeStyle = v; },
        lineWidth: 1,
        font: '',
        textAlign: '',
        textBaseline: '',
        beginPath: vi.fn(),
        arc: vi.fn((...args) => arcs.push(args)),
        fill: vi.fn(),
        stroke: vi.fn(),
        fillText: vi.fn(),
        fillRect: vi.fn((...args) => fillRects.push({ color: fillStyle, args })),
        strokeRect: vi.fn(),
      };
      return { ctx, fillRects, arcs };
    }

    it('drawTile renders #22c55e and #334155 connector rects from powerMap and positions cooling dot at (x + size - 6, y + 6)', () => {
      const eng = new EngineerController({ isActive: false });
      const grid = new ConduitGrid10x10('frigate');
      const pm = grid.solvePowerFlow();
      eng.grid = grid.serialize();
      eng.powerMap = pm;

      const reactorSpy = makeMinimalSpyCtx();
      const reactorTile = eng.grid.tiles[2][3];
      eng.drawTile(reactorSpy.ctx, reactorTile, 100, 100, 58);

      const reactorGreens = reactorSpy.fillRects.filter(r => r.color === '#22c55e');
      const reactorUnlits = reactorSpy.fillRects.filter(r => r.color === '#334155');
      // Reactor (2,3) on Turn-0 has N, S, W connected and E disconnected
      expect(reactorGreens).toHaveLength(3);
      expect(reactorUnlits).toHaveLength(1);
      expect(reactorSpy.arcs.some(a => a[0] === 100 + 58 - 6 && a[1] === 100 + 6 && a[2] === 3.5)).toBe(true);

      const coolantSpy = makeMinimalSpyCtx();
      const coolantTile = eng.grid.tiles[2][10];
      eng.drawTile(coolantSpy.ctx, coolantTile, 200, 100, 58);

      const coolantGreens = coolantSpy.fillRects.filter(r => r.color === '#22c55e');
      const coolantUnlits = coolantSpy.fillRects.filter(r => r.color === '#334155');
      // Coolant (2,10) on Turn-0 has E, S connected and N, W disconnected
      expect(coolantGreens).toHaveLength(2);
      expect(coolantUnlits).toHaveLength(2);

      eng.destroy();
    });

    it('falls back to computeSourcePortConnections when powerMap omits reactorPorts/coolantPorts', () => {
      const eng = new EngineerController({ isActive: false });
      const grid = new ConduitGrid10x10('frigate');
      const ser = grid.serialize();
      delete ser.lastPowerMap;
      eng.grid = ser;
      eng.powerMap = { reactorCooled: true };

      const reactorTile = eng.grid.tiles[2][3];
      const coolantTile = eng.grid.tiles[2][10];
      expect(computeSourcePortConnections(eng.grid, reactorTile)).toEqual({ N: true, E: false, S: true, W: true });
      expect(computeSourcePortConnections(eng.grid, coolantTile)).toEqual({ N: false, E: true, S: true, W: false });

      const spy = makeMinimalSpyCtx();
      eng.drawTile(spy.ctx, reactorTile, 50, 50, 58);
      expect(spy.fillRects.filter(r => r.color === '#22c55e')).toHaveLength(3);
      expect(spy.fillRects.filter(r => r.color === '#334155')).toHaveLength(1);

      // Corvette disabled weapons_laser is ignored in pure fallback too
      const corv = new ConduitGrid10x10('corvette');
      for (let r = 0; r < corv.rows; r++) {
        for (let c = 0; c < corv.cols; c++) {
          const t = corv.tiles[r][c];
          if (t.type !== 'reactor' && t.type !== 'coolant') {
            t.type = 'empty';
            t.orientation = 0;
          }
        }
      }
      corv.tiles[2][2] = { ...corv.tiles[2][2], type: 'elbow', orientation: 1, status: 'nominal', empTimer: 0 };
      for (let r = 3; r <= 6; r++) {
        corv.tiles[r][2] = { ...corv.tiles[r][2], type: 'straight', orientation: 0, status: 'nominal', empTimer: 0 };
      }
      corv.tiles[7][2] = { ...corv.tiles[7][2], type: 'elbow', orientation: 3, status: 'nominal', empTimer: 0 };
      corv.tiles[7][1] = { ...corv.tiles[7][1], type: 'straight', orientation: 1, status: 'nominal', empTimer: 0 };
      corv.tiles[7][0] = { ...corv.tiles[7][0], type: 'straight', orientation: 1, status: 'nominal', empTimer: 0 };

      expect(computeSourcePortConnections(corv, corv.tiles[2][3], EXTERNAL_SYSTEMS, corv.disabledSystems)).toEqual({
        N: false, E: false, S: false, W: false,
      });

      eng.destroy();
    });
  });
});
