import { describe, it, expect } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';

const r1 = (v) => (typeof v === 'number' ? Math.round(v * 10) / 10 : v);
const r3 = (v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v);

function expectedWire(grid) {
  const g = grid.serialize();
  delete g.lastPowerMap;
  g.tiles = g.tiles.map(row => row.map(t => ({
    ...t,
    empTimer: r1(t.empTimer),
    charge: r1(t.charge),
    dischargeTimer: r1(t.dischargeTimer),
    allocatedPower: r3(t.allocatedPower),
  })));
  return JSON.parse(JSON.stringify(g));
}

function makeRoom(seed = 77, extra = {}) {
  const room = new GameRoom({ id: `grid_wire_${seed}`, seed, ...extra });
  room.addPlayer('eng', 'Engineer', { team: 'alpha', station: 'engineer' });
  return room;
}

describe('grid wire memo', () => {
  it('returns the identical grid object while the grid is unchanged', () => {
    const room = makeRoom();
    const a = room.getSnapshot().ships.alpha.grid;
    const b = room.getSnapshot().ships.alpha.grid;
    expect(a).toBe(b);
  });

  it('has no lastPowerMap on the wire grid, but the live grid keeps it', () => {
    const room = makeRoom();
    const g = room.getSnapshot().ships.alpha.grid;
    expect('lastPowerMap' in g).toBe(false);
    expect(room.ships.alpha.grid.lastPowerMap).toBeTruthy();
    expect(room.getSnapshot().ships.alpha.powerMap).toBeTruthy();
  });

  it('returns a new object after rotate_tile', () => {
    const room = makeRoom();
    const before = room.getSnapshot().ships.alpha.grid;
    const o = before.tiles[0][0].orientation;
    expect(room.handleClientMessage('eng', { type: 'rotate_tile', row: 0, col: 0 })).toBe(true);
    const after = room.getSnapshot().ships.alpha.grid;
    expect(after).not.toBe(before);
    expect(after.tiles[0][0].orientation).toBe((o + 1) % 4);
    expect(room.getSnapshot().ships.alpha.grid).toBe(after);
  });

  it('returns a new object after a direct tile status mutation', () => {
    const room = makeRoom();
    const before = room.getSnapshot().ships.alpha.grid;
    room.ships.alpha.grid.tiles[3][5].status = 'broken';
    const after = room.getSnapshot().ships.alpha.grid;
    expect(after).not.toBe(before);
    expect(after.tiles[3][5].status).toBe('broken');
  });

  it('returns a new object after toggle_boost', () => {
    const room = makeRoom();
    const before = room.getSnapshot().ships.alpha.grid;
    expect(room.handleClientMessage('eng', { type: 'engineer_input', action: 'toggle_boost', subsystemKey: 'weapons_laser' })).toBe(true);
    const after = room.getSnapshot().ships.alpha.grid;
    expect(after).not.toBe(before);
    expect(after.boostedSystems).toContain('weapons_laser');
  });

  it('never serves a stale grid across an AI match (strict staleness guard)', () => {
    const room = new GameRoom({ id: 'grid_wire_ai', seed: 4242, aiEnabled: true });
    room.startMatch(4242);
    let hits = 0;
    let prev = {};
    for (let tick = 1; tick <= 1200; tick++) {
      room.step(1 / 60);
      if (tick % 2) continue;
      const snap = room.getSnapshot();
      for (const team of ['alpha', 'omega']) {
        const wire = snap.ships[team].grid;
        expect(JSON.parse(JSON.stringify(wire))).toEqual(expectedWire(room.ships[team].grid));
        if (prev[team] === wire) hits++;
        prev[team] = wire;
      }
    }
    // The memo must actually be reused at least sometimes.
    expect(hits).toBeGreaterThan(0);
  }, 60000); // ~6.5 s alone; give headroom under full-suite parallel load
});
