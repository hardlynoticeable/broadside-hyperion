/**
 * BROADSIDE HYPERION — Exhaustive Component Power, Health & State Gating Tests
 *
 * Verifies every bridge component (Main Drive, RCS Thrusters, SAS / View Stabilizer,
 * Pulse Lasers, Heavy Railgun / Wave Motion Gun, Torpedoes, Shields, Hyperspace,
 * Reactor, Coolant, Capacitors, Repair Drones, Wormhole Transit) across server,
 * physics, client controllers, audio, and 3D/2D renderers.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { RigidBody } from '../../src/physics/rigid-body.js';
import { ConduitGrid, EXTERNAL_SYSTEMS } from '../../src/systems/conduit-grid.js';
import { DroneManager } from '../../src/systems/drones.js';
import { WeaponSystem } from '../../src/combat/weapons.js';
import { GameRoom } from '../../src/server/game-room.js';
import { HelmController } from '../../public/js/controls-helm.js';
import { WeaponsController, buildEnemyDamageReport, drawEnemyDiagram } from '../../public/js/controls-weapons.js';
import { EngineerController } from '../../public/js/controls-engineer.js';
import { BroadsideClient } from '../../public/js/main.js';
import { SpaceRenderer } from '../../public/js/renderer.js';

function createDomHarness(ids = []) {
  const elements = new Map();
  const makeEl = (id) => {
    const classes = new Set();
    const listeners = {};
    const el = {
      id,
      value: '0',
      textContent: '',
      disabled: false,
      style: { setProperty: vi.fn() },
      dataset: {},
      listeners,
      classList: {
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        contains: (c) => classes.has(c),
      },
      addEventListener: (ev, fn) => { listeners[ev] = fn; },
      removeEventListener: vi.fn(),
      blur: vi.fn(),
      setAttribute: vi.fn(),
      querySelector: () => ({ textContent: '' }),
    };
    elements.set(id, el);
    return el;
  };
  ids.forEach(makeEl);
  return {
    elements,
    document: {
      activeElement: null,
      getElementById: (id) => elements.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
    },
  };
}

function createCanvasMock() {
  return {
    width: 1280,
    height: 720,
    clientWidth: 1280,
    clientHeight: 720,
    getContext: () => null,
    getBoundingClientRect: () => ({ width: 1280, height: 720, left: 0, top: 0 }),
  };
}

function make2dSpyCtx() {
  const calls = [];
  const fillRects = [];
  const target = { fillStyle: '#000000' };
  const ctx = new Proxy(target, {
    get: (t, prop) => {
      if (prop in t) return t[prop];
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
        return () => ({ addColorStop() {} });
      }
      return (...args) => {
        calls.push([prop, ...args]);
        if (prop === 'fillRect') {
          fillRects.push({ args, fillStyle: t.fillStyle });
        }
      };
    },
    set: (t, prop, value) => {
      t[prop] = value;
      return true;
    },
  });
  return { ctx, calls, fillRects };
}

function severSubsystemOnGrid(_grid, sysKey) {
  const sys = EXTERNAL_SYSTEMS.find((s) => s.key === sysKey);
  if (!sys) throw new Error(`Unknown system key: ${sysKey}`);
  for (const [r, c] of sys.cells) {
    _grid.damageTile(r, c);
  }
}

describe('Component Power, Health & State Gating Audit', () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;

  afterEach(() => {
    globalThis.document = origDoc;
    globalThis.window = origWin;
    vi.restoreAllMocks();
  });

  describe('1. Main Drive (main_drive)', () => {
    it('RigidBody.update zeroes mainDrive.throttle/gimbal/isFiring, stops thrust, and cancels turnAndBurn when unpowered or 0 health', () => {
      const ship = new RigidBody('nebulon_b', { vx: 50, angle: 0 });
      ship.commandPilot({ forward: 0.9, turn: 1.0 });
      ship.update(1 / 60, 1, 0, 1);

      expect(ship.mainDrive.isFiring).toBe(false);
      expect(ship.mainDrive.throttle).toBe(0);
      expect(ship.mainDrive.gimbalYaw).toBe(0);
      expect(ship.mainDrive.gimbalPitch).toBe(0);
      expect(ship.vel.x).toBe(50);

      // Same when health === 0 even if power === 1
      ship.commandPilot({ forward: 1.0 });
      ship.mainDrive.health = 0;
      ship.update(1 / 60, 1, 1, 1);
      expect(ship.mainDrive.isFiring).toBe(false);
      expect(ship.mainDrive.throttle).toBe(0);
      expect(ship.vel.x).toBe(50);

      // Active turnAndBurn cancels cleanly if main drive loses power
      const tbShip = new RigidBody('nebulon_b', { vx: 60, angle: Math.PI });
      expect(tbShip.startTurnAndBurn()).toBe(true);
      tbShip.update(1 / 60, 1, 0, 1);
      expect(tbShip.turnAndBurn).toBe(false);
      expect(tbShip.autoOrientMode).toBeNull();
      expect(tbShip.mainDrive.throttle).toBe(0);
    });

    it('GameRoom rejects helm forward throttle, cancels turnAndBurn, and serializes non-firing replay drive when main_drive has 0 power or 0 health', () => {
      const room = new GameRoom({ id: 'gate_main', seed: 42, aiEnabled: false });
      room.startMatch(42);
      room.addPlayer('pilot', 'Pilot', { team: 'alpha', station: 'helm' });

      const alpha = room.ships.alpha;
      severSubsystemOnGrid(alpha.grid, 'main_drive');
      alpha.powerMap = alpha.grid.solvePowerFlow();
      expect(alpha.powerMap.main_drive).toBe(0);

      // Pilot attempts to command forward throttle while unpowered
      room.handleClientMessage('pilot', { action: 'helm_input', forward: 0.85, mainThrottle: 0.85 });
      expect(alpha.helmInput.forward).toBe(0);
      expect(alpha.helmInput.mainThrottle).toBe(0);

      room.step(1 / 60);
      expect(alpha.body.mainDrive.isFiring).toBe(false);
      expect(alpha.body.mainDrive.throttle).toBe(0);

      const replaySnap = room.serializeReplayShip(alpha);
      expect(replaySnap.mainDrive.isFiring).toBe(false);
      expect(replaySnap.mainDrive.throttle).toBe(0);
      expect(replaySnap.mainThrottle).toBe(0);

      // Cannot start turnAndBurn when main_drive is offline
      alpha.body.vel.x = 50;
      room.handleClientMessage('pilot', { action: 'helm_input', toggleTurnAndBurn: true });
      expect(alpha.body.turnAndBurn).toBe(false);

      // Restore power, start turnAndBurn, then destroy mainDrive health -> cancels automatically
      alpha.grid.repairTile(9, 10);
      alpha.grid.repairTile(9, 11);
      alpha.powerMap = alpha.grid.solvePowerFlow();
      room.handleClientMessage('pilot', { action: 'helm_input', toggleTurnAndBurn: true });
      expect(alpha.body.turnAndBurn).toBe(true);

      alpha.body.mainDrive.health = 0;
      room.step(1 / 60);
      expect(alpha.body.turnAndBurn).toBe(false);
      expect(alpha.helmInput.forward).toBe(0);
      expect(alpha.body.mainDrive.throttle).toBe(0);
    });

    it('HelmController blocks slider, MAX, Shift/Equal, and setThrottleSetting when main_drive is unpowered/destroyed and re-enables on restoration', () => {
      const ids = [
        'helm-throttle-panel', 'helm-throttle-slider', 'helm-throttle-value', 'helm-throttle',
        'btn-throttle-zero', 'btn-throttle-max', 'btn-toggle-sas', 'btn-turn-and-burn',
        'btn-orient-prograde', 'btn-orient-retrograde', 'btn-orient-target', 'btn-orient-anti-target',
        'btn-orient-port-enemy', 'btn-orient-starboard-enemy',
        'btn-roll-port', 'btn-stop-roll', 'btn-roll-starboard', 'btn-hyperspace',
      ];
      const { elements, document } = createDomHarness(ids);
      globalThis.document = document;
      globalThis.window = { addEventListener: vi.fn(), removeEventListener: vi.fn() };

      const sent = [];
      const helm = new HelmController({ send: (m) => sent.push(m) });
      helm.bind();

      // Active throttle first
      helm.setThrottleSetting(0.75);
      expect(helm.throttleSetting).toBe(0.75);

      // Main drive loses grid power -> HUD resets throttleSetting to 0 & disables controls
      helm.updateHUD({
        vel: { x: 40, y: 0, z: 0 },
        mainDrive: { health: 100, powered: false, throttle: 0.75, isFiring: false },
        powerMap: { main_drive: 0, rcs_thrusters: 1, weapons_flak: 1, hyperspace: 1 },
        thrusters: { bowPort: { health: 100, powered: true } },
      });

      expect(helm.throttleSetting).toBe(0);
      expect(elements.get('helm-throttle').textContent).toBe('0%');
      expect(elements.get('helm-throttle-value').textContent).toBe('0%');
      expect(elements.get('helm-throttle-slider').disabled).toBe(true);
      expect(elements.get('helm-throttle-slider').value).toBe('0');
      expect(elements.get('btn-throttle-max').disabled).toBe(true);
      expect(elements.get('btn-throttle-max').classList.contains('disabled')).toBe(true);
      expect(elements.get('helm-throttle-panel').classList.contains('alert-flash-red')).toBe(true);

      sent.length = 0;
      helm.handleKeyDown({ code: 'ShiftLeft', preventDefault: vi.fn() });
      helm.step(0.5);
      helm.setThrottleSetting(1.0);
      elements.get('helm-throttle-slider').value = '90';
      elements.get('helm-throttle-slider').listeners.input();
      elements.get('btn-throttle-max').listeners.click({ preventDefault: vi.fn() });

      expect(helm.throttleSetting).toBe(0);
      expect(helm.state.forward).toBe(0);
      expect(sent.length).toBe(0);

      // Restore power -> slider/MAX re-enabled and Shift/MAX work again
      helm.updateHUD({
        vel: { x: 40, y: 0, z: 0 },
        mainDrive: { health: 100, powered: true, throttle: 0, isFiring: false },
        powerMap: { main_drive: 0.8, rcs_thrusters: 1, weapons_flak: 1, hyperspace: 1 },
        thrusters: { bowPort: { health: 100, powered: true } },
      });
      expect(elements.get('helm-throttle-slider').disabled).toBe(false);
      expect(elements.get('btn-throttle-max').disabled).toBe(false);
      helm.setThrottleSetting(0.5);
      expect(helm.throttleSetting).toBe(0.5);
      expect(sent[sent.length - 1].forward).toBe(0.5);

      helm.destroy();
    });

    it('BridgeClient.updateEngineSound and SpaceRenderer 3D/2D suppress engine roar and plumes when unpowered, 0 HP, or isFiring=false', () => {
      const soundCalls = [];
      const client = new BroadsideClient();
      client.team = 'alpha';
      client.sound = { updateEngine: (v) => soundCalls.push(v) };

      client.updateEngineSound({ state: 'playing', ships: { alpha: { mainDrive: { throttle: 0.9, isFiring: false }, powerMap: { main_drive: 0.8 } } } });
      client.updateEngineSound({ state: 'playing', ships: { alpha: { mainDrive: { throttle: 0.9, isFiring: true, health: 0 }, powerMap: { main_drive: 0.8 } } } });
      client.updateEngineSound({ state: 'playing', ships: { alpha: { mainDrive: { throttle: 0.9, isFiring: true, health: 100 }, powerMap: { main_drive: 0 } } } });
      client.updateEngineSound({ state: 'playing', ships: { alpha: { mainDrive: { throttle: 0.9, isFiring: true, health: 100 }, wormhole: { state: 'transit' } } } });
      client.updateEngineSound({ state: 'playing', ships: { alpha: { mainDrive: { throttle: 0.65, isFiring: true, health: 100 }, powerMap: { main_drive: 0.8 } } } });

      expect(soundCalls).toEqual([0, 0, 0, 0, 0.65]);

      const renderer = new SpaceRenderer(createCanvasMock());
      renderer.syncShips3D({
        alpha: {
          team: 'alpha',
          hullClass: 'nebulon_b',
          pos: { x: 0, y: 0, z: 0 },
          angle: 0,
          mainDrive: { throttle: 1.0, isFiring: false, powered: false, health: 100 },
          powerMap: { main_drive: 0, rcs_thrusters: 0 },
          thrusters: { bowPort: { isFiring: true, throttle: 1, health: 100 } },
        },
      });
      const mesh = renderer.shipMeshes.get('alpha');
      expect(mesh.drivePlumeGroup.visible).toBe(false);
      expect(mesh.engineLight.intensity).toBe(0);
      expect(mesh.rcsPods.get('bowPort').plume.visible).toBe(false);

      const { ctx, calls } = make2dSpyCtx();
      renderer.drawMainDrivePlume(ctx, { mainDrive: { throttle: 1, isFiring: false }, powerMap: { main_drive: 0 } }, 'nebulon_b');
      expect(calls.length).toBe(0);
    });
  });

  describe('2. RCS Thrusters, Roll & Repair Drones (rcs_thrusters)', () => {
    it('clears bank.isFiring when RCS power/health drops mid-hold while preserving reaction_wheel torque', () => {
      const ship = new RigidBody('rocinante', { modules: { helm: 'reaction_wheel' }, sasActive: false });
      ship.commandPilot({ turn: 1.0, pitch: 1.0 });

      ship.update(1 / 60, 1, 1, 1);
      expect(ship.thrusters.bowPort.isFiring).toBe(true);
      expect(ship.thrusters.bowVentral.isFiring).toBe(true);

      // Cut RCS power while keys stay held: plumes must extinguish cleanly, reaction wheel provides yaw torque
      const omegaBefore = ship.omega;
      ship.update(1 / 60, 0, 0, 0);
      expect(ship.thrusters.bowPort.isFiring).toBe(false);
      expect(ship.thrusters.sternStarboard.isFiring).toBe(false);
      expect(ship.thrusters.bowVentral.isFiring).toBe(false);
      expect(ship.thrusters.sternDorsal.isFiring).toBe(false);
      expect(ship.omega).toBeGreaterThan(omegaBefore);
    });

    it('GameRoom processes stopRoll during Stage-1 hyperspace reboot (rcsOnline=true, sasOnline=false) and rejects when rcs_thrusters is unpowered', () => {
      const room = new GameRoom({ id: 'stop_roll_room', seed: 11, aiEnabled: false });
      room.startMatch(11);
      room.addPlayer('pilot', 'Pilot', { team: 'alpha', station: 'helm' });

      const alpha = room.ships.alpha;
      alpha.body.rollOmega = 1.5;
      alpha.hyperspace.state = 'rebooting';
      alpha.hyperspace.rebootTimer = 5.0; // Stage 1: rcsOnline === true, sasOnline === false

      room.handleClientMessage('pilot', { action: 'helm_input', stopRoll: true, roll: 0 });
      expect(alpha.body.stopRollActive).toBe(true);

      // Clear and unpower RCS -> stopRoll is rejected
      alpha.body.stopRollActive = false;
      severSubsystemOnGrid(alpha.grid, 'rcs_thrusters');
      alpha.powerMap = alpha.grid.solvePowerFlow();
      expect(alpha.powerMap.rcs_thrusters).toBe(0);

      room.handleClientMessage('pilot', { action: 'helm_input', stopRoll: true, roll: 0 });
      expect(alpha.body.stopRollActive).toBe(false);
    });

    it('DroneManager routes pitch thrusters (bowDorsal/bowVentral/sternDorsal/sternVentral) to rcs_thrusters anchor', () => {
      const grid = new ConduitGrid('nebulon_b');
      const drones = new DroneManager('standard_drones');
      for (const pitchKey of ['bowDorsal', 'bowVentral', 'sternDorsal', 'sternVentral']) {
        const d = new DroneManager('standard_drones');
        expect(d.assignToSubsystem(1, pitchKey, grid)).toBe(true);
        expect(d.drones[0].targetPos).toEqual({ row: 0, col: 11.5, x: 0, y: 11.5 });
      }
      expect(drones.drones[0].state).toBe('idle');
    });
  });

  describe('3. SAS Computer (Always Powered), View Stabilizer & Flak Cannons (weapons_flak)', () => {
    it('GameRoom keeps SAS/AutoOrient/TurnAndBurn operational when weapons_flak or Reactor is severed, and disables them during Stage-1 hyperspace reboot', () => {
      const room = new GameRoom({ id: 'sas_gate', seed: 22, aiEnabled: false });
      room.startMatch(22);
      room.addPlayer('pilot', 'Pilot', { team: 'alpha', station: 'helm' });

      const alpha = room.ships.alpha;
      alpha.body.vel.x = 60;
      expect(alpha.body.startTurnAndBurn()).toBe(true);

      // Sever weapons_flak on grid: SAS stays operational!
      severSubsystemOnGrid(alpha.grid, 'weapons_flak');
      alpha.powerMap = alpha.grid.solvePowerFlow();
      expect(alpha.powerMap.weapons_flak).toBe(0);

      room.step(1 / 60);
      expect(alpha.body.turnAndBurn).toBe(true);
      expect(alpha.body.autoOrientMode).toBe('retrograde');
      expect(room.serializeShip(alpha).weapons.stabilizerPowered).toBe(true);
      expect(room.serializeShip(alpha).weapons.stabilizerPower).toBe(1.0);

      // Sever Reactor (2,3): SAS still stays operational outside hyperspace/wormhole blackout!
      alpha.body.cancelTurnAndBurn();
      alpha.grid.damageTile(2, 3);
      alpha.powerMap = alpha.grid.solvePowerFlow();
      expect(alpha.powerMap.reactorOnline).toBe(false);

      room.handleClientMessage('pilot', { type: 'helm_input', toggleSas: true });
      expect(alpha.body.sasActive).toBe(false);
      room.handleClientMessage('pilot', { type: 'helm_input', toggleSas: true });
      expect(alpha.body.sasActive).toBe(true);
      room.handleClientMessage('pilot', { type: 'helm_input', toggleAutoOrient: 'target' });
      expect(alpha.body.autoOrientMode).toBe('target');
      expect(room.serializeShip(alpha).weapons.stabilizerPowered).toBe(true);
      expect(room.serializeShip(alpha).weapons.stabilizerPower).toBe(1.0);

      // Repair tiles, re-engage Turn-and-Burn, then enter Stage-1 hyperspace reboot -> SAS & Turn-and-Burn go offline
      alpha.grid.repairTile(2, 3);
      alpha.grid.repairTile(0, 1);
      alpha.grid.repairTile(0, 2);
      alpha.powerMap = alpha.grid.solvePowerFlow();
      alpha.body.vel.x = 60;
      expect(alpha.body.startTurnAndBurn()).toBe(true);
      alpha.hyperspace.state = 'rebooting';
      alpha.hyperspace.rebootTimer = 5.0;

      room.handleClientMessage('pilot', { type: 'helm_input', toggleSas: true });
      expect(alpha.body.sasActive).toBe(true); // ignored during reboot
      room.step(1 / 60);
      expect(alpha.body.turnAndBurn).toBe(false);
      expect(alpha.body.autoOrientMode).toBeNull();
      room.handleClientMessage('pilot', { type: 'helm_input', toggleAutoOrient: 'target' });
      expect(alpha.body.autoOrientMode).toBeNull();

      const snap = room.serializeShip(alpha);
      expect(snap.weapons.stabilizerPowered).toBe(false);
      expect(snap.weapons.stabilizerPower).toBe(0);
    });

    it('HelmController keeps SAS enabled without powerMap.sas_computer, disables only when restricted; WeaponsController shows STABILIZER OFFLINE when health is 0', () => {
      const ids = [
        'btn-toggle-sas', 'btn-turn-and-burn',
        'btn-orient-prograde', 'btn-orient-retrograde', 'btn-orient-target', 'btn-orient-anti-target',
        'btn-orient-port-enemy', 'btn-orient-starboard-enemy',
        'btn-roll-port', 'btn-stop-roll', 'btn-roll-starboard',
        'stabilizer-status', 'weapons-look-panel',
      ];
      const { elements, document } = createDomHarness(ids);
      const sasMain = { textContent: '' };
      const tbMain = { textContent: '' };
      elements.get('btn-toggle-sas').querySelector = () => sasMain;
      elements.get('btn-turn-and-burn').querySelector = () => tbMain;
      globalThis.document = document;

      const sent = [];
      const sound = { playConduitClick: vi.fn() };
      const helm = new HelmController({ send: (m) => sent.push(m), sound });

      // Outside hyperspace/wormhole blackout, SAS stays online even with rcs_thrusters: 0 and no sas_computer
      const normalShip = {
        vel: { x: 80, y: 0, z: 0 },
        mainDrive: { health: 100, powered: true, throttle: 0 },
        powerMap: { main_drive: 1, rcs_thrusters: 0 },
        stopRollActive: true,
        thrusters: {
          bowPort: { health: 100, powered: true },
          ventralRoll: { health: 100, powered: true, throttle: 1, isFiring: false },
          dorsalRoll: { health: 0, powered: true, throttle: 1, isFiring: true },
        },
        weapons: { stabilizerHealth: 100, stabilizerPowered: true },
      };
      helm.updateHUD(normalShip);
      expect(helm.isSasOffline(normalShip)).toBe(false);
      expect(elements.get('btn-toggle-sas').disabled).toBe(false);
      expect(elements.get('btn-roll-port').classList.contains('active')).toBe(false);
      expect(elements.get('btn-roll-starboard').classList.contains('active')).toBe(false);
      expect(elements.get('btn-stop-roll').classList.contains('active')).toBe(false);

      // During hyperspace Stage-1 reboot, SAS/Auto-Orient/Turn-and-Burn disable and block commands
      helm.updateHUD({
        ...normalShip,
        hyperspace: { state: 'rebooting', rebootTimer: 5.0 },
        weapons: { stabilizerHealth: 100, stabilizerPowered: false },
      });

      expect(elements.get('btn-toggle-sas').disabled).toBe(true);
      expect(elements.get('btn-toggle-sas').classList.contains('alert-flash-red')).toBe(true);
      expect(sasMain.textContent).toBe('SAS OFFLINE');
      expect(elements.get('btn-turn-and-burn').disabled).toBe(true);
      expect(elements.get('btn-orient-prograde').disabled).toBe(true);
      expect(elements.get('btn-orient-prograde').classList.contains('alert-flash-red')).toBe(true);
      expect(elements.get('btn-orient-port-enemy').disabled).toBe(true);
      expect(elements.get('btn-orient-port-enemy').classList.contains('alert-flash-red')).toBe(true);
      expect(elements.get('btn-orient-starboard-enemy').disabled).toBe(true);
      expect(elements.get('btn-orient-starboard-enemy').classList.contains('alert-flash-red')).toBe(true);

      helm.toggleSas();
      helm.setAutoOrient('prograde');
      helm.toggleTurnAndBurn();
      expect(sent.length).toBe(0);
      expect(sound.playConduitClick).not.toHaveBeenCalled();

      const wc = new WeaponsController({ send: vi.fn() });
      wc.updateHUD({
        pos: { x: 0, y: 0, z: 0 },
        vel: { x: 0, y: 0, z: 0 },
        weapons: { stabilizerHealth: 0, stabilizerPowered: true, torpedoHealth: 0 },
        powerMap: { weapons_torpedo: 1 },
      });
      expect(elements.get('stabilizer-status').textContent).toBe('STABILIZER OFFLINE');
      expect(elements.get('stabilizer-status').className).toBe('status-badge alert');

      helm.destroy();
      wc.destroy();
    });

    it('Flak Cannons (weapons_flak) require power, coolant, and health to fire, scale effectiveness with health * power, and update WeaponsController HUD', () => {
      const room = new GameRoom({ id: 'flak_gate', seed: 44, aiEnabled: false });
      room.startMatch(44);
      room.rng = () => 0.1;
      room.addPlayer('gunner', 'Gunner', { team: 'alpha', station: 'weapons' });
      room.addPlayer('eng', 'Engineer', { team: 'alpha', station: 'engineer' });

      const alpha = room.ships.alpha;
      const spawnEnemyTorp = (id, distX) => {
        const torp = {
          id,
          shooterId: 'omega',
          type: 'torpedo',
          torpedoType: 'standard_torpedoes',
          pos: { x: alpha.body.pos.x + distX, y: alpha.body.pos.y, z: alpha.body.pos.z || 0 },
          vel: { x: 0, y: 0, z: 0 },
          radius: 10,
          destroyed: false,
          lifetime: 10,
        };
        room.projectiles.push(torp);
        return torp;
      };

      // 1. 0 power -> offline, rejected, no cooldown, torpedo survives
      alpha.powerMap = { ...alpha.powerMap, weapons_flak: 0, coolantMap: { ...(alpha.powerMap.coolantMap || {}), weapons_flak: 1.0 } };
      let snap = room.serializeShip(alpha);
      expect(snap.weapons.flakOnline).toBe(false);
      expect(snap.weapons.flakEffectiveness).toBe(0);
      expect(snap.weapons.flakBurstRadius).toBe(0);

      const torp0 = spawnEnemyTorp('t_nopwr', 80);
      let beforeFlakEvents = room.events.filter((e) => e.type === 'flak_burst').length;
      room.handleClientMessage('gunner', { type: 'weapons_input', fireFlak: true });
      expect(alpha.weapons.flakCooldown).toBe(0);
      expect(torp0.destroyed).toBe(false);
      expect(room.events.filter((e) => e.type === 'flak_burst').length).toBe(beforeFlakEvents);

      // 2. 0 coolant -> still online (fires and accumulates thermal heat instead of locking out)
      alpha.powerMap = { ...alpha.powerMap, weapons_flak: 1.0, coolantMap: { ...(alpha.powerMap.coolantMap || {}), weapons_flak: 0 } };
      expect(room.serializeShip(alpha).weapons.flakOnline).toBe(true);
      expect(room.handleClientMessage('gunner', { type: 'weapons_input', fireFlak: true })).toBe(true);
      expect(alpha.weapons.flakCooldown).toBeGreaterThan(0);
      expect(alpha.weapons.flakHeat).toBeGreaterThan(0);
      expect(room.events.filter((e) => e.type === 'flak_burst').length).toBe(beforeFlakEvents + 1);
      beforeFlakEvents = room.events.filter((e) => e.type === 'flak_burst').length;

      // 3. 0 health -> offline, rejected, no cooldown
      alpha.weapons.flakCooldown = 0;
      alpha.weapons.flakHeat = 0;
      if (alpha.weapons.flakThermal) {
        alpha.weapons.flakThermal.heat = 0;
        alpha.weapons.flakThermal.overheated = false;
      }
      const torpZeroHp = spawnEnemyTorp('t_zero_hp', 80);
      alpha.powerMap = { ...alpha.powerMap, weapons_flak: 1.0, coolantMap: { ...(alpha.powerMap.coolantMap || {}), weapons_flak: 1.0 } };
      alpha.weapons.flakHardware.health = 0;
      expect(room.serializeShip(alpha).weapons.flakOnline).toBe(false);
      room.handleClientMessage('gunner', { type: 'weapons_input', fireFlak: true });
      expect(alpha.weapons.flakCooldown).toBe(0);
      expect(torpZeroHp.destroyed).toBe(false);
      expect(room.events.filter((e) => e.type === 'flak_burst').length).toBe(beforeFlakEvents);

      // 4. 50% health & 1.0 power -> 217.5m burst radius (300 * (0.45 + 0.55 * 0.5)) & 0.5 effectiveness
      alpha.weapons.flakHardware.health = 50;
      snap = room.serializeShip(alpha);
      expect(snap.weapons.flakOnline).toBe(true);
      expect(snap.weapons.flakHealth).toBe(50);
      expect(snap.weapons.flakEffectiveness).toBeCloseTo(0.5, 4);
      expect(snap.weapons.flakBurstRadius).toBeCloseTo(217.5, 1);

      const torpFar = spawnEnemyTorp('t_280m', 280);
      expect(room.handleClientMessage('gunner', { type: 'weapons_input', fireFlak: true })).toBe(true);
      expect(torpFar.destroyed).toBe(false); // 280m outside 217.5 * 1.25 = 271.875m collateral radius
      expect(torpZeroHp.destroyed).toBe(true); // 80m inside 217.5m effective radius and rng 0.1 < 0.5
      const burstEv = room.events.filter((e) => e.type === 'flak_burst').pop();
      expect(burstEv.radius).toBeCloseTo(217.5, 1);
      expect(burstEv.effectiveness).toBeCloseTo(0.5, 4);

      // 5. 100% health + boosted weapons_flak (1.20) -> 333m radius (300 * (0.45 + 0.55 * 1.2)) & 1.20 effectiveness
      alpha.weapons.flakHardware.health = 100;
      alpha.weapons.flakCooldown = 0;
      expect(room.handleClientMessage('eng', { type: 'engineer_input', action: 'toggle_boost', subsystemKey: 'weapons_flak' })).toBe(true);
      const boostedSnap = room.serializeShip(alpha);
      expect(boostedSnap.weapons.flakEffectiveness).toBeCloseTo(1.2, 4);
      expect(boostedSnap.weapons.flakBurstRadius).toBeCloseTo(333, 1);

      // 6. WeaponsController HUD gating & alert text
      const { elements, document } = createDomHarness([
        'weapon-row-flak', 'flak-status-text', 'flak-cooldown',
      ]);
      globalThis.document = document;
      const wc = new WeaponsController({ send: vi.fn() });

      const baseUiShip = {
        pos: { x: 0, y: 0, z: 0 },
        vel: { x: 0, y: 0, z: 0 },
        weaponsOnline: true,
        powerMap: { weapons_flak: 1, coolantMap: { weapons_flak: 1 } },
        weapons: { flakHardware: { health: 100 }, flakHealth: 100, flakOnline: true, flakEffectiveness: 1, flakBurstRadius: 300, flakCooldown: 0 },
      };

      wc.updateHUD({ ...baseUiShip, powerMap: { weapons_flak: 0, coolantMap: { weapons_flak: 1 } } });
      expect(wc.canFireFlak(wc._lastShip)).toBe(false);
      expect(elements.get('weapon-row-flak').classList.contains('alert-flash-red')).toBe(true);
      expect(elements.get('flak-status-text').textContent).toContain('NO POWER');

      wc.updateHUD({ ...baseUiShip, powerMap: { weapons_flak: 1, coolantMap: { weapons_flak: 0 } } });
      expect(wc.canFireFlak(wc._lastShip)).toBe(true);
      expect(elements.get('weapon-row-flak').classList.contains('alert-flash-red')).toBe(false);
      expect(elements.get('weapon-row-flak').classList.contains('thermal-unsafe')).toBe(true);
      expect(elements.get('flak-status-text').textContent).toContain('UNSAFE');

      wc.updateHUD({ ...baseUiShip, weapons: { ...baseUiShip.weapons, flakHardware: { health: 0 }, flakHealth: 0 } });
      expect(wc.canFireFlak(wc._lastShip)).toBe(false);
      expect(elements.get('weapon-row-flak').classList.contains('alert-flash-red')).toBe(true);
      expect(elements.get('flak-status-text').textContent).toContain('DESTROYED');

      wc.updateHUD({
        ...baseUiShip,
        weapons: { flakHardware: { health: 50 }, flakHealth: 50, flakOnline: true, flakEffectiveness: 0.5, flakBurstRadius: 217.5, flakCooldown: 0 },
      });
      expect(wc.canFireFlak(wc._lastShip)).toBe(true);
      expect(elements.get('weapon-row-flak').classList.contains('alert-flash-red')).toBe(false);
      expect(elements.get('flak-status-text').textContent).toContain('218m');
      expect(elements.get('flak-status-text').textContent).toContain('50% EFF');

      wc.destroy();
    });
  });

  describe('4. Railgun, Wave Motion Gun, Torpedoes & Enemy Damage Report', () => {
    it('stops railgun charging & heat accumulation when destroyed, clears incomplete charge when unpowered in GameRoom, and preserves pre-charged bypass', () => {
      const weapons = new WeaponSystem('nebulon_b');
      weapons.startRailgunCharge();
      weapons.railgunHardware.health = 0;
      weapons.update(1.0, { weapons_railgun: 1.0, coolantMap: { weapons_railgun: 0 } });
      expect(weapons.charging).toBe(false);
      expect(weapons.chargeProgress).toBe(0);
      expect(weapons.railgunHeat).toBe(0);

      // GameRoom mid-charge power cut stops incomplete charge (<1.0), preserves complete (>=1.0)
      const room = new GameRoom({ id: 'rg_gate', seed: 33, aiEnabled: false });
      room.startMatch(33);
      room.addPlayer('gunner', 'Gunner', { team: 'alpha', station: 'weapons' });
      const alpha = room.ships.alpha;

      room.handleClientMessage('gunner', { action: 'weapons_input', startRailgunCharge: true });
      expect(alpha.weapons.charging).toBe(true);
      room.step(0.1);
      expect(alpha.weapons.chargeProgress).toBeLessThan(1.0);

      severSubsystemOnGrid(alpha.grid, 'weapons_railgun');
      alpha.powerMap = alpha.grid.solvePowerFlow();
      room.step(1 / 60);
      expect(alpha.weapons.charging).toBe(false);
      expect(alpha.weapons.chargeProgress).toBe(0);

      // Pre-charged bypass still fires at 0 power
      alpha.weapons.chargeProgress = 1.0;
      alpha.weapons.railgunCooldown = 0;
      room.step(1 / 60);
      expect(alpha.weapons.chargeProgress).toBe(1.0);
      room.handleClientMessage('gunner', { action: 'weapons_input', releaseRailgun: true });
      expect(alpha.weapons.chargeProgress).toBe(0);
    });

    it('WeaponsController fixes torpOffline health check, SHIELD EMITTERS false-overheat bug, reactorOnline powerMap check, and enemy engine glow', () => {
      const { elements, document } = createDomHarness([
        'btn-select-torpedo', 'weapon-row-torpedo', 'btn-launch-torp', 'stabilizer-status',
      ]);
      globalThis.document = document;

      const wc = new WeaponsController({ send: vi.fn() });
      wc.updateHUD({
        pos: { x: 0, y: 0, z: 0 },
        vel: { x: 0, y: 0, z: 0 },
        powerMap: { weapons_torpedo: 1 },
        weapons: { torpedoHealth: 0, stabilizerHealth: 100, stabilizerPowered: true },
      });
      expect(elements.get('weapon-row-torpedo').classList.contains('alert-flash-red')).toBe(true);
      expect(elements.get('btn-launch-torp').disabled).toBe(true);

      // Live snapshot shape: thermal.shields.overheated is an object of booleans!
      const healthyReport = buildEnemyDamageReport({
        hullHp: 1000,
        maxHullHp: 1000,
        shields: { hp: { fore: 100, aft: 100, port: 100, starboard: 100 }, maxHp: { fore: 100, aft: 100, port: 100, starboard: 100 } },
        thermal: { shields: { overheated: { fore: false, aft: false, port: false, starboard: false } } },
        powerMap: { reactorOnline: true },
      });
      expect(healthyReport.systems.some((s) => s.label === 'SHIELD EMITTERS')).toBe(false);
      expect(healthyReport.systems[0].text).toBe('NOMINAL');

      // When one quadrant overheats + torpedoHealth drops + powerMap.reactorOnline === false -> all reported accurately
      const faultReport = buildEnemyDamageReport({
        hullHp: 800,
        maxHullHp: 1000,
        shields: { hp: { fore: 100, aft: 100, port: 100, starboard: 100 }, maxHp: { fore: 100, aft: 100, port: 100, starboard: 100 } },
        weapons: { torpedoHealth: 40 },
        thermal: { shields: { overheated: { fore: true, aft: false, port: false, starboard: false } } },
        powerMap: { reactorOnline: false },
      });
      const byLabel = Object.fromEntries(faultReport.systems.map((s) => [s.label, s]));
      expect(byLabel['REACTOR']).toMatchObject({ status: 'offline', text: 'OFFLINE' });
      expect(byLabel['TORPEDO TUBE']).toMatchObject({ status: 'offline', text: 'CRITICAL 40%' });
      expect(byLabel['SHIELD EMITTERS']).toMatchObject({ status: 'warning', text: 'OVERHEATED' });

      // Enemy diagram engine glow turns red (#ef4444) when main_drive has 0 power vs blue (#38bdf8) when powered
      const spyUnpowered = make2dSpyCtx();
      drawEnemyDiagram(spyUnpowered.ctx, 200, 180, healthyReport, {
        hullClass: 'nebulon_b',
        mainDrive: { health: 100, powered: false },
        powerMap: { main_drive: 0 },
      });
      expect(spyUnpowered.fillRects.some((r) => r.fillStyle === '#ef4444')).toBe(true);

      const spyNominal = make2dSpyCtx();
      drawEnemyDiagram(spyNominal.ctx, 200, 180, healthyReport, {
        hullClass: 'nebulon_b',
        mainDrive: { health: 100, powered: true },
        powerMap: { main_drive: 1 },
      });
      expect(spyNominal.fillRects.some((r) => r.fillStyle === '#38bdf8')).toBe(true);

      wc.destroy();
    });

    it('WaveMotionFx suppresses dreadnought charge FX when unpowered (<1.0) or 0 health, while allowing 100% pre-charged bypass', () => {
      const renderer = new SpaceRenderer(null);
      const makeSnap = (weaponsOverride, powerMapOverride = { weapons_railgun: 1 }, weaponsOnline = true) => ({
        state: 'playing',
        tick: 1,
        events: [],
        projectiles: [],
        sector: { asteroids: [], asteroidFragments: [] },
        ships: {
          alpha: {
            id: 'alpha',
            team: 'alpha',
            hullClass: 'yamato',
            destroyed: false,
            hullHp: 2400,
            pos: { x: 0, y: 0, z: 0 },
            vel: { x: 0, y: 0, z: 0 },
            angle: 0,
            pitch: 0,
            rollAngle: 0,
            weaponsOnline,
            powerMap: powerMapOverride,
            weapons: { chargeProgress: 0.5, charging: true, railgunHealth: 100, ...weaponsOverride },
          },
        },
      });

      // Unpowered at 50% charge -> must NOT create WaveMotionFx charge
      for (let i = 0; i < 10; i++) {
        renderer.render(makeSnap({ chargeProgress: 0.5, charging: true }, { weapons_railgun: 0 }), { cameraMode: 'spectator', myShipTeam: 'alpha', dt: 0.016 });
      }
      expect(renderer.waveMotionFx.getStats().charges).toBe(0);

      // Pre-charged (1.0) at 0 power -> DOES display WaveMotionFx charge (capacitor bypass)
      for (let i = 0; i < 10; i++) {
        renderer.render(makeSnap({ chargeProgress: 1.0, charging: false }, { weapons_railgun: 0 }), { cameraMode: 'spectator', myShipTeam: 'alpha', dt: 0.016 });
      }
      expect(renderer.waveMotionFx.getStats().charges).toBe(1);

      // Destroyed railgun (railgunHealth: 0) even at 1.0 charge -> clears WaveMotionFx charge
      for (let i = 0; i < 60; i++) {
        renderer.render(makeSnap({ chargeProgress: 1.0, charging: false, railgunHealth: 0 }, { weapons_railgun: 1 }), { cameraMode: 'spectator', myShipTeam: 'alpha', dt: 0.05 });
      }
      expect(renderer.waveMotionFx.getStats().charges).toBe(0);
    });
  });

  describe('5. Hyperspace & Wormhole Restrictions', () => {
    it('GameRoom prevents starting hyperspace charge during wormhole transit, and HelmController shows WORMHOLE TRANSIT', () => {
      const room = new GameRoom({ id: 'wh_hs', seed: 55, aiEnabled: false });
      room.startMatch(55);
      room.addPlayer('pilot', 'Pilot', { team: 'alpha', station: 'helm' });

      const alpha = room.ships.alpha;
      alpha.wormhole.state = 'transit';
      room.handleClientMessage('pilot', { action: 'helm_input', toggleHyperspace: true });
      expect(alpha.hyperspace.state).toBe('ready');

      const { elements, document } = createDomHarness(['btn-hyperspace', 'helm-throttle-slider']);
      globalThis.document = document;
      const sent = [];
      const helm = new HelmController({ send: (m) => sent.push(m) });
      helm.throttleSetting = 0.6;
      helm.updateHUD({
        vel: { x: 0, y: 0, z: 0 },
        mainDrive: { health: 100, powered: true, throttle: 0 },
        powerMap: { main_drive: 1, hyperspace: 1, weapons_flak: 1, rcs_thrusters: 1 },
        wormhole: { state: 'transit', timer: 1.0, duration: 4.5 },
        hyperspace: { state: 'ready', health: 100 },
      });
      expect(helm.throttleSetting).toBe(0);
      expect(elements.get('btn-hyperspace').disabled).toBe(true);
      expect(elements.get('btn-hyperspace').textContent).toBe('WORMHOLE TRANSIT');
      helm.triggerHyperspace();
      expect(sent.length).toBe(0);
      helm.destroy();
    });
  });

  describe('6. Capacitors & Engineer UI Overlays', () => {
    it('Capacitors drain charge proportionally over 12s, reject duplicate discharge, and recharge once expired', () => {
      const grid = new ConduitGrid('nebulon_b', { engineer: 'capacitor_batteries' });
      const cap = grid.getTile(3, 4);
      expect(cap.charge).toBe(20);

      expect(grid.dischargeCapacitor(3, 4)).toBe(true);
      // Duplicate discharge while already discharging rejected
      expect(grid.dischargeCapacitor(3, 4)).toBe(false);

      // Halfway through 12s discharge -> charge is 10
      grid.solvePowerFlow(undefined, 6.0);
      expect(cap.discharging).toBe(true);
      expect(cap.charge).toBeCloseTo(10, 4);

      // Finish 12s -> discharging stops, starts recharging
      grid.solvePowerFlow(undefined, 6.0);
      expect(cap.discharging).toBe(false);
      // Immediately re-ticking 2s recharges at 5/s -> charge = 10
      grid.solvePowerFlow(undefined, 2.0);
      expect(cap.charge).toBeCloseTo(10, 4);
    });

    it('EngineerController rejects tapping discharging/empty/EMPd capacitor and renders BROKEN/EMP overlay on Reactor and Coolant tiles', () => {
      const sent = [];
      const sound = { playCapacitorDischarge: vi.fn() };
      const eng = new EngineerController({ send: (m) => sent.push(m), sound });
      eng.gridOffsetX = 0;
      eng.gridOffsetY = 0;
      eng.tileSize = 40;
      eng.gridRows = 10;
      eng.gridCols = 14;
      eng.grid = {
        tiles: Array.from({ length: 10 }, (_, r) =>
          Array.from({ length: 14 }, (_, c) => ({ row: r, col: c, type: 'empty', status: 'nominal', empTimer: 0 }))
        ),
      };

      eng.grid.tiles[3][4] = { row: 3, col: 4, type: 'capacitor', status: 'nominal', empTimer: 0, charge: 0, discharging: false };
      expect(eng.handleGridPointAction(4 * 40 + 20, 3 * 40 + 20)).toBe(false);

      eng.grid.tiles[3][4] = { row: 3, col: 4, type: 'capacitor', status: 'nominal', empTimer: 0, charge: 15, discharging: true };
      expect(eng.handleGridPointAction(4 * 40 + 20, 3 * 40 + 20)).toBe(false);
      expect(sound.playCapacitorDischarge).not.toHaveBeenCalled();

      eng.grid.tiles[3][4] = { row: 3, col: 4, type: 'capacitor', status: 'nominal', empTimer: 0, charge: 20, discharging: false };
      expect(eng.handleGridPointAction(4 * 40 + 20, 3 * 40 + 20)).toBe(true);
      expect(sound.playCapacitorDischarge).toHaveBeenCalledTimes(1);

      // Reactor & Coolant drawTile renders BROKEN / EMP overlay (no early return skipping overlays)
      const { ctx, calls } = make2dSpyCtx();
      eng.drawTile(ctx, { type: 'reactor', status: 'broken', empTimer: 0 }, 0, 0, 40);
      expect(calls.some((c) => c[0] === 'fillText' && c[1] === 'BROKEN')).toBe(true);

      calls.length = 0;
      eng.drawTile(ctx, { type: 'coolant', status: 'nominal', empTimer: 4.2 }, 0, 0, 40);
      expect(calls.some((c) => c[0] === 'fillText' && String(c[1]).startsWith('EMP '))).toBe(true);

      eng.destroy();
    });
  });
});
