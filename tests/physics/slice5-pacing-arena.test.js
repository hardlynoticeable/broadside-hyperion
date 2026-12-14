import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ARENA_PRESETS,
  DEFAULT_ARENA_PRESET,
  resolveArenaPreset,
  CRUISE_GOVERNOR_COEFF,
  HULL_CLASSES,
} from '../../src/physics/constants.js';
import { RigidBody } from '../../src/physics/rigid-body.js';
import {
  generateSector,
  isClearOfSpawns,
  SPAWN_SAFE_RADIUS,
} from '../../src/world/sector-generator.js';
import { GameRoom } from '../../src/server/game-room.js';
import { BroadsideClient } from '../../public/js/main.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, '../../public');

describe('Arena Presets & Hull Cruise Speeds (Slice 5A)', () => {
  it('defines duel and fleet presets and resolves unknown keys to fleet', () => {
    expect(DEFAULT_ARENA_PRESET).toBe('fleet');
    expect(ARENA_PRESETS.duel).toEqual({
      key: 'duel',
      label: 'DUEL (5.6 KM)',
      arenaRadius: 5600,
      spawnOffsetX: 2000,
    });
    expect(ARENA_PRESETS.fleet).toEqual({
      key: 'fleet',
      label: 'FLEET (7.9 KM)',
      arenaRadius: 7875,
      spawnOffsetX: 3300,
    });
    expect(resolveArenaPreset('duel')).toBe(ARENA_PRESETS.duel);
    expect(resolveArenaPreset('fleet')).toBe(ARENA_PRESETS.fleet);
    expect(resolveArenaPreset('invalid')).toBe(ARENA_PRESETS.fleet);
    expect(resolveArenaPreset(undefined)).toBe(ARENA_PRESETS.fleet);
    expect(resolveArenaPreset('toString')).toBe(ARENA_PRESETS.fleet);
  });

  it('exports CRUISE_GOVERNOR_COEFF and per-hull cruiseSpeed values', () => {
    expect(CRUISE_GOVERNOR_COEFF).toBe(0.004);
    expect(HULL_CLASSES.rocinante.cruiseSpeed).toBe(520);
    expect(HULL_CLASSES.nebulon_b.cruiseSpeed).toBe(420);
    expect(HULL_CLASSES.nx01.cruiseSpeed).toBe(400);
    expect(HULL_CLASSES.yamato.cruiseSpeed).toBe(360);
    expect(HULL_CLASSES.galactica.cruiseSpeed).toBe(350);
  });
});

describe('RigidBody Cruise Governor (Slice 5A)', () => {
  it('initializes cruiseSpeed from hull spec and respects explicit overrides', () => {
    expect(new RigidBody('rocinante').cruiseSpeed).toBe(520);
    expect(new RigidBody('nebulon_b').cruiseSpeed).toBe(420);
    expect(new RigidBody('nx01').cruiseSpeed).toBe(400);
    expect(new RigidBody('yamato').cruiseSpeed).toBe(360);
    expect(new RigidBody('galactica').cruiseSpeed).toBe(350);
    expect(new RigidBody('nebulon_b', { cruiseSpeed: 600 }).cruiseSpeed).toBe(600);
    expect(new RigidBody('nebulon_b', { cruiseSpeed: 0 }).cruiseSpeed).toBe(0);
  });

  it('applies zero drag at or below cruiseSpeed', () => {
    const body = new RigidBody('nebulon_b', { vx: 300, vy: 200, vz: 100, sasActive: false });
    const speed0 = Math.hypot(body.vel.x, body.vel.y, body.vel.z);
    expect(speed0).toBeLessThan(body.cruiseSpeed);

    for (let i = 0; i < 60; i++) {
      body.update(1 / 60);
    }

    expect(body.vel.x).toBe(300);
    expect(body.vel.y).toBe(200);
    expect(body.vel.z).toBe(100);
  });

  it('decelerates smoothly above cruiseSpeed using quadratic excess formula and preserves direction', () => {
    const body = new RigidBody('nebulon_b', { vx: 600, vy: 300, vz: 300, sasActive: false });
    const speed0 = Math.hypot(600, 300, 300);
    const excess = speed0 - 420;
    const dt = 1 / 60;
    const expectedDecel = Math.min(excess, CRUISE_GOVERNOR_COEFF * excess * excess * dt);
    const expectedScale = (speed0 - expectedDecel) / speed0;

    body.update(dt);

    expect(body.vel.x).toBeCloseTo(600 * expectedScale, 6);
    expect(body.vel.y).toBeCloseTo(300 * expectedScale, 6);
    expect(body.vel.z).toBeCloseTo(300 * expectedScale, 6);
    expect(Math.hypot(body.vel.x, body.vel.y, body.vel.z)).toBeCloseTo(speed0 - expectedDecel, 6);
  });

  it('clamps deceleration so a large timestep never drops speed below cruiseSpeed', () => {
    const body = new RigidBody('rocinante', { vx: 1500, vy: 0, vz: 0, sasActive: false });
    body.update(10); // huge dt so quadratic decel exceeds excess
    expect(Math.hypot(body.vel.x, body.vel.y, body.vel.z)).toBeCloseTo(520, 6);
  });
});

describe('Sector Generator Arena Presets (Slice 5B)', () => {
  it('defaults to fleet preset with 7875m radius and +-3300m spawns', () => {
    const sector = generateSector(12345);
    expect(sector.arenaPreset).toBe('fleet');
    expect(sector.arenaRadius).toBe(7875);
    expect(sector.spawnPoints).toEqual([
      { x: -3300, y: 0, z: 0 },
      { x: 3300, y: 0, z: 0 },
    ]);
  });

  it('generates duel preset sector with 5600m radius, +-2000m spawns, and spawn-clear hazards', () => {
    const sector = generateSector(777, { arenaPreset: 'duel' });
    expect(sector.arenaPreset).toBe('duel');
    expect(sector.arenaRadius).toBe(5600);
    expect(sector.spawnPoints).toEqual([
      { x: -2000, y: 0, z: 0 },
      { x: 2000, y: 0, z: 0 },
    ]);

    for (const ast of sector.asteroids) {
      expect(Math.hypot(ast.pos.x, ast.pos.y)).toBeLessThanOrEqual(5600);
      expect(isClearOfSpawns(ast.pos, ast.radius * 1.2, 0, sector.spawnPoints)).toBe(true);
    }
    for (const neb of sector.ionNebulae) {
      expect(isClearOfSpawns(neb.pos, neb.radius, 0, sector.spawnPoints)).toBe(true);
    }
    for (const well of sector.gravityWells) {
      for (const sp of sector.spawnPoints) {
        expect(Math.hypot(well.pos.x - sp.x, well.pos.y - sp.y, well.pos.z - sp.z)).toBeGreaterThanOrEqual(SPAWN_SAFE_RADIUS);
      }
    }
  });
});

describe('GameRoom Arena Preset Lifecycle (Slice 5B)', () => {
  it('initializes with options.arenaPreset, switches in lobby, locks during playing, and persists across start/restart', () => {
    const room = new GameRoom({ seed: 42, arenaPreset: 'duel', aiEnabled: false });
    room.addPlayer('p1', 'Commander', { team: 'alpha', station: 'helm' });

    expect(room.arenaPreset).toBe('duel');
    expect(room.sector.arenaRadius).toBe(5600);
    expect(room.ships.alpha.pos).toEqual({ x: -2000, y: 0, z: 0 });
    expect(room.ships.omega.pos).toEqual({ x: 2000, y: 0, z: 0 });
    expect(room.getSnapshot().arenaPreset).toBe('duel');

    // Switch back to fleet in lobby
    expect(room.handleClientMessage('p1', { type: 'set_arena_preset', preset: 'fleet' })).toBe(true);
    expect(room.arenaPreset).toBe('fleet');
    expect(room.sector.arenaRadius).toBe(7875);
    expect(room.ships.alpha.pos).toEqual({ x: -3300, y: 0, z: 0 });
    expect(room.ships.omega.pos).toEqual({ x: 3300, y: 0, z: 0 });

    // Switch to duel and launch match
    expect(room.handleClientMessage('p1', { type: 'set_arena_preset', preset: 'duel' })).toBe(true);
    room.startMatch(99);
    expect(room.state).toBe('playing');
    expect(room.arenaPreset).toBe('duel');
    expect(room.sector.arenaRadius).toBe(5600);
    expect(room.ships.alpha.pos).toEqual({ x: -2000, y: 0, z: 0 });
    expect(room.ships.omega.pos).toEqual({ x: 2000, y: 0, z: 0 });

    // Reject preset changes while match is playing
    expect(room.handleClientMessage('p1', { type: 'set_arena_preset', preset: 'fleet' })).toBe(false);
    expect(room.arenaPreset).toBe('duel');
    expect(room.sector.arenaRadius).toBe(5600);

    // Restart preserves preset
    room.restartMatch(100);
    expect(room.arenaPreset).toBe('duel');
    expect(room.sector.arenaRadius).toBe(5600);
    expect(room.ships.alpha.pos).toEqual({ x: -2000, y: 0, z: 0 });
  });
});

describe('Drydock Arena Preset UI Wiring (Slice 5B)', () => {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;

  afterEach(() => {
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
  });

  it('has #arena-preset-select in index.html without emojis and binds/syncs via BroadsideClient', () => {
    const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
    expect(html).toContain('id="arena-preset-select"');
    expect(html).toContain('<option value="duel">DUEL (5.6 KM)</option>');
    expect(html).toContain('<option value="fleet" selected>FLEET (7.9 KM)</option>');
    expect(/\p{Extended_Pictographic}/u.test(html)).toBe(false);

    const listeners = new Map();
    const arenaEl = {
      id: 'arena-preset-select',
      value: 'fleet',
      disabled: false,
      addEventListener: (type, fn) => {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatchEvent: (ev) => {
        for (const fn of listeners.get(ev.type) || []) fn(ev);
      },
    };
    const elements = new Map([['arena-preset-select', arenaEl]]);

    globalThis.document = {
      activeElement: null,
      body: { classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false } },
      getElementById: (id) => elements.get(id) || null,
      querySelectorAll: () => [],
      addEventListener: () => {},
    };
    globalThis.window = {
      matchMedia: () => ({ matches: false }),
      addEventListener: () => {},
      removeEventListener: () => {},
    };

    const client = new BroadsideClient({ autoConnect: false, bindDOM: false, autoStartLoop: false });
    const sent = [];
    client.send = (m) => sent.push(m);
    client.bindUI();

    arenaEl.value = 'duel';
    arenaEl.dispatchEvent({ type: 'change' });
    expect(sent).toContainEqual({ type: 'set_arena_preset', preset: 'duel' });

    client.updateLobbyUI({ state: 'playing', arenaPreset: 'duel', players: [] });
    expect(arenaEl.value).toBe('duel');
    expect(arenaEl.disabled).toBe(true);

    client.updateLobbyUI({ state: 'lobby', arenaPreset: 'fleet', players: [] });
    expect(arenaEl.value).toBe('fleet');
    expect(arenaEl.disabled).toBe(false);

    client.destroy();
  });
});
