import { describe, it, expect, vi } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import {
  resolveAudienceKey,
  scopeSnapshotForAudience,
  createSnapshotDeltaEncoder,
} from '../../src/server/snapshot-delta.js';
import { EngineerController } from '../../public/js/controls-engineer.js';
import { SpaceRenderer } from '../../public/js/renderer.js';

function makeRoom(seed = 1234, extra = {}) {
  const room = new GameRoom({ id: `slice2_${seed}`, seed, aiEnabled: false, ...extra });
  room.startMatch(seed);
  return room;
}

describe('Slice 2 — powerMap memoization & dead Set stripping', () => {
  it('strips powerSideReached and coolantSideReached from wire powerMap while solvePowerFlow keeps them', () => {
    const room = makeRoom(101);
    const alpha = room.ships.alpha;

    const liveMap = alpha.grid.solvePowerFlow(alpha.hull?.maxReactorPower || alpha.grid.defaultReactorCap, 0);
    expect(liveMap.powerSideReached).toBeDefined();
    expect(liveMap.powerSideReached.N).toBeInstanceOf(Set);
    expect(liveMap.coolantSideReached).toBeDefined();
    expect(liveMap.coolantSideReached.N).toBeInstanceOf(Set);

    const snap = room.getSnapshot({ drainEvents: false });
    expect('powerSideReached' in snap.ships.alpha.powerMap).toBe(false);
    expect('coolantSideReached' in snap.ships.alpha.powerMap).toBe(false);
    expect(snap.ships.alpha.powerMap.powerPaths).toBeDefined();
    expect(snap.ships.alpha.powerMap.coolantPaths).toBeDefined();
  });

  it('memoizes serializePowerMapWire across steady ticks and invalidates when powerMap changes', () => {
    const room = makeRoom(202);
    room.addPlayer('eng', 'Eng', { team: 'alpha', station: 'engineer' });
    const alpha = room.ships.alpha;

    room.step(1 / 60);
    const full1 = room.serializePowerMapWire(alpha, { includePaths: true });
    const noPaths1 = room.serializePowerMapWire(alpha, { includePaths: false });
    expect(noPaths1).not.toBe(full1);
    expect(noPaths1.powerPaths).toBeUndefined();
    expect(noPaths1.coolantPaths).toBeUndefined();
    expect(noPaths1.reactorCoolantPath).toBeUndefined();
    expect(noPaths1.reactorCoolantPaths).toBeUndefined();
    expect(full1.powerPaths).toBeDefined();

    // Steady tick: solvePowerFlow allocates a new object, but serializePowerMapWire returns the same reference
    room.step(1 / 60);
    const full2 = room.serializePowerMapWire(alpha, { includePaths: true });
    const noPaths2 = room.serializePowerMapWire(alpha, { includePaths: false });
    expect(full2).toBe(full1);
    expect(noPaths2).toBe(noPaths1);

    // Mutate boost -> powerMap changes -> new wire references
    room.handleClientMessage('eng', {
      type: 'engineer_input',
      action: 'toggle_boost',
      subsystemKey: 'weapons_laser',
    });
    const full3 = room.serializePowerMapWire(alpha, { includePaths: true });
    const noPaths3 = room.serializePowerMapWire(alpha, { includePaths: false });
    expect(full3).not.toBe(full2);
    expect(noPaths3).not.toBe(noPaths2);
    expect(full3.boostedSystems).toContain('weapons_laser');
    expect(noPaths3.boostedSystems).toContain('weapons_laser');
  });

  it('allows delta encoder to skip JSON.stringify on repeated memoized powerMap', () => {
    const room = makeRoom(303);
    const enc = createSnapshotDeltaEncoder();
    const s1 = scopeSnapshotForAudience(room.getSnapshot(), 'alpha:crew', { room });
    const s2 = scopeSnapshotForAudience(room.getSnapshot(), 'alpha:crew', { room });
    expect(s1.ships.alpha.powerMap).toBe(s2.ships.alpha.powerMap);

    enc.encode(s1);
    const d2 = JSON.parse(enc.encode(s2).deltaJson);
    expect(d2.unchanged).toContain('ships.alpha.powerMap');
    expect(d2.snapshot.ships.alpha.powerMap).toBeUndefined();
  });
});

describe('Slice 2 — capacitor charge separation from grid wire', () => {
  it('returns [] from serializeCapacitorStates when no capacitor tiles exist', () => {
    const room = makeRoom(404);
    const grid = room.ships.alpha.grid;
    // Strip any random capacitor tiles for this check
    for (const row of grid.tiles) {
      for (const t of row) {
        if (t.type === 'capacitor') t.type = 'straight';
      }
    }
    expect(room.serializeCapacitorStates(grid)).toEqual([]);
  });

  it('keeps serializeGridWireNoCharge reference identical while capacitor charge increments across ticks', () => {
    const room = makeRoom(505, { drydockAlphaHull: 'dreadnought' });
    room.setDrydockHull?.('alpha', 'dreadnought');
    room.startMatch(505);
    const grid = room.ships.alpha.grid;

    // Ensure at least one capacitor tile is reachable and charging from 0
    let capTile = null;
    for (const row of grid.tiles) {
      for (const t of row) {
        if (t.type === 'capacitor') {
          capTile = t;
          break;
        }
      }
      if (capTile) break;
    }
    if (!capTile) {
      capTile = grid.tiles[2][2];
      capTile.type = 'capacitor';
      capTile.status = 'nominal';
    }
    capTile.charge = 0;
    capTile.maxCharge = 20;
    capTile.discharging = false;

    const fullBefore = room.serializeGridWire(grid);
    const noChargeBefore = room.serializeGridWireNoCharge(grid);
    const capsBefore = room.serializeCapacitorStates(grid);

    // Step simulation so capacitor charges (+5/s -> ~0.5 over 6 ticks)
    for (let i = 0; i < 6; i++) room.step(1 / 60);

    const fullAfter = room.serializeGridWire(grid);
    const noChargeAfter = room.serializeGridWireNoCharge(grid);
    const capsAfter = room.serializeCapacitorStates(grid);

    // Full grid wire (kept for backward-compatible room.getSnapshot()) changes on charge increase
    expect(fullAfter).not.toBe(fullBefore);
    // No-charge grid wire stays the exact same immutable reference!
    expect(noChargeAfter).toBe(noChargeBefore);
    // Capacitor tile inside noCharge has charge: 0 and dischargeTimer: 0
    const wireTile = noChargeAfter.tiles[capTile.row][capTile.col];
    expect(wireTile.charge).toBe(0);
    expect(wireTile.dischargeTimer).toBe(0);
    // Live capacitor charge is carried in capacitorStates
    const csAfter = capsAfter.find((c) => c.r === capTile.row && c.c === capTile.col);
    const csBefore = capsBefore.find((c) => c.r === capTile.row && c.c === capTile.col);
    expect(csAfter).toBeDefined();
    expect(csAfter.charge).toBeGreaterThan(csBefore.charge);
  });
});

describe('Slice 2 — resolveAudienceKey & scopeSnapshotForAudience', () => {
  it('resolves audience keys accurately', () => {
    expect(resolveAudienceKey(null)).toBe('public');
    expect(resolveAudienceKey({ isSpectator: true, team: 'alpha', station: 'engineer' })).toBe('public');
    expect(resolveAudienceKey({ isSpectator: false, team: null, station: 'engineer' })).toBe('public');
    expect(resolveAudienceKey({ isSpectator: false, team: 'alpha', station: null })).toBe('public');
    expect(resolveAudienceKey({ isSpectator: false, team: 'alpha', station: 'helm' })).toBe('alpha:crew');
    expect(resolveAudienceKey({ isSpectator: false, team: 'omega', station: 'weapons' })).toBe('omega:crew');
    expect(resolveAudienceKey({ isSpectator: false, team: 'alpha', station: 'engineer' })).toBe('alpha:engineer');
    expect(resolveAudienceKey({ isSpectator: false, team: 'omega', station: 'engineer' })).toBe('omega:engineer');
  });

  it('never mutates fullSnapshot and redacts enemy when targetAvailable === false or enemyHiddenInNebula === true', () => {
    const room = makeRoom(606);
    const snap = room.getSnapshot({ drainEvents: false });
    snap.ships.alpha.enemyHiddenInNebula = true;
    snap.ships.omega.hyperspace.originPos = { x: 11, y: 22, z: 33 };
    snap.ships.omega.hyperspace.destinationPos = { x: 44, y: 55, z: 66 };
    const snapBeforeJson = JSON.stringify(snap);

    const crewScoped = scopeSnapshotForAudience(snap, 'alpha:crew', { room });
    expect(crewScoped.ships.omega.pos).toBeNull();
    expect(crewScoped.ships.omega.vel).toBeNull();
    expect(crewScoped.ships.omega.drones).toBeNull();
    expect(crewScoped.ships.omega.activeOrders).toBeNull();
    expect(crewScoped.ships.omega.hyperspace.originPos).toBeNull();
    expect(crewScoped.ships.omega.hyperspace.destinationPos).toBeNull();

    // Public spectator is NOT redacted
    const pubScoped = scopeSnapshotForAudience(snap, 'public', { room });
    expect(pubScoped.ships.omega.pos).not.toBeNull();

    // fullSnapshot is completely unmutated
    expect(JSON.stringify(snap)).toBe(snapBeforeJson);
  });
});

describe('Slice 2 — EngineerController capacitorStates integration', () => {
  it('reads capacitor charge/discharging from capacitorStates without mutating frozen grid tiles', () => {
    const sent = [];
    const eng = new EngineerController({ send: (m) => sent.push(m), isActive: true });

    const capTile = Object.freeze({
      row: 1,
      col: 2,
      type: 'capacitor',
      orientation: 0,
      status: 'nominal',
      empTimer: 0,
      allocatedPower: 1,
      powerFlow: true,
      coolantFlow: false,
      charge: 0,
      maxCharge: 20,
      discharging: false,
      dischargeTimer: 0,
    });
    const tiles = Array.from({ length: 10 }, (_, r) =>
      Array.from({ length: 14 }, (_, c) =>
        r === 1 && c === 2
          ? capTile
          : { row: r, col: c, type: 'straight', orientation: 0, status: 'nominal', empTimer: 0, powerFlow: false, coolantFlow: false }
      )
    );
    const frozenGrid = Object.freeze({
      rows: 10,
      cols: 14,
      hullClass: 'frigate',
      reactorPos: { row: 2, col: 3 },
      coolantPos: { row: 2, col: 10 },
      reactorPositions: [{ row: 2, col: 3 }],
      coolantPositions: [{ row: 2, col: 10 }],
      boostedSystems: [],
      disabledSystems: [],
      tiles: Object.freeze(tiles),
    });

    eng.updateHUD({
      hullClass: 'frigate',
      grid: frozenGrid,
      powerMap: { reactorOnline: true, coolantOnline: true, reactorCooled: true },
      drones: [],
      capacitorStates: [{ r: 1, c: 2, charge: 14.5, discharging: false, dischargeTimer: 0 }],
    });

    // Grid tile remains untouched at charge: 0
    expect(capTile.charge).toBe(0);
    expect(eng.getTileCapacitorState(capTile, 1, 2)).toEqual({
      charge: 14.5,
      discharging: false,
      dischargeTimer: 0,
    });

    // Clicking the capacitor uses capacitorStates (14.5 > 0) so discharge fires
    const clickX = eng.gridOffsetX + 2 * eng.tileSize + 10;
    const clickY = eng.gridOffsetY + 1 * eng.tileSize + 10;
    expect(eng.handleGridPointAction(clickX, clickY)).toBe(true);
    expect(sent.some((m) => m.action === 'discharge_capacitor' && m.row === 1 && m.col === 2)).toBe(true);

    // Draw capacitor renders live charge from capacitorStates without throwing
    const texts = [];
    const mockCtx = {
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: '',
      textBaseline: '',
      strokeRect: vi.fn(),
      fillRect: vi.fn(),
      fillText: (txt) => texts.push(txt),
    };
    eng.drawCapacitor(mockCtx, 100, 100, 40, capTile, '#3b82f6');
    expect(texts).toContain('15'); // Math.round(14.5)
    const staticKey1 = eng._computeStaticLayerKey(1280, 820);

    // When discharging in capacitorStates, renders SURGE, changes static layer key, and blocks second discharge click
    eng.update(frozenGrid, { reactorOnline: true }, [], null, [
      { r: 1, c: 2, charge: 14.5, discharging: true, dischargeTimer: 4.2 },
    ]);
    expect(eng._computeStaticLayerKey(1280, 820)).not.toBe(staticKey1);
    texts.length = 0;
    eng.drawCapacitor(mockCtx, 100, 100, 40, capTile, '#3b82f6');
    expect(texts).toContain('SURGE');
    expect(eng.handleGridPointAction(clickX, clickY)).toBe(false);

    // Legacy fallback: without capacitorStates, reads tile.charge directly
    const legacyTile = { ...capTile, charge: 9, discharging: false };
    eng.capacitorStates = null;
    texts.length = 0;
    eng.drawCapacitor(mockCtx, 100, 100, 40, legacyTile, '#3b82f6');
    expect(texts).toContain('9');
  });
});

describe('Slice 2 — SpaceRenderer null-pos guards', () => {
  it('hides non-destroyed ships with pos: null in syncShips3D and skips drawShip safely', () => {
    const renderer = new SpaceRenderer(null, { threeEnabled: false });
    const fakeMesh = {
      visible: true,
      position: { x: 100, y: 200, z: 0, set: vi.fn() },
      rotation: { order: 'ZYX', z: 0, y: 0 },
      scale: { set: vi.fn() },
      userData: { hullClass: 'frigate' },
    };
    renderer.shipMeshes.set('omega', fakeMesh);
    renderer.scene = { add: vi.fn(), remove: vi.fn() };

    renderer.syncShips3D({
      omega: {
        team: 'omega',
        hullClass: 'frigate',
        destroyed: false,
        pos: null,
        vel: null,
        hyperspace: { state: 'jumping' },
      },
    });
    expect(fakeMesh.visible).toBe(false);

    // 2D drawShip returns early without throwing when ship.pos is null
    const ctx = { save: vi.fn(), restore: vi.fn(), translate: vi.fn() };
    expect(() => renderer.drawShip(ctx, { team: 'omega', destroyed: false, pos: null }, '#f43f5e', false)).not.toThrow();
    expect(ctx.save).not.toHaveBeenCalled();
  });
});
