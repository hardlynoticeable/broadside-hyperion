/**
 * GameRoom per-match random Engineering matrices (randomizeGrid / gridSeed).
 */
import { describe, it, expect } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import { AIEngineer } from '../../src/server/ai-crew.js';
import { createMatchGridLayout } from '../../src/systems/grid-generator.js';
import { DEFAULT_GRID_LAYOUT, parseLayoutCell } from '../../src/systems/conduit-grid.js';

function tileSig(grid) {
  return grid.tiles.map(row => row.map(t => `${t.type}${t.orientation}`).join(',')).join('|');
}

function layoutSig(layout) {
  return layout.map(row => row.map(code => { const p = parseLayoutCell(code); return `${p.type}${p.orientation}`; }).join(',')).join('|');
}

describe('GameRoom random grids', () => {
  it('keeps the hand-drawn layout by default', () => {
    const room = new GameRoom({ id: 'g0', seed: 5 });
    expect(room.randomizeGrid).toBe(false);
    expect(room.ships.alpha.grid.defaultLayout).toBe(DEFAULT_GRID_LAYOUT);
    expect(room.ships.omega.grid.defaultLayout).toBe(DEFAULT_GRID_LAYOUT);
  });

  it('gives each team its own deterministic layout from gridSeed', () => {
    const room = new GameRoom({ id: 'g1', seed: 5, randomizeGrid: true, gridSeed: 99 });
    const a = room.ships.alpha.grid;
    const o = room.ships.omega.grid;
    expect(room.ships.alpha.hullClass).toBe(room.ships.omega.hullClass);
    expect(a.defaultLayout).toEqual(createMatchGridLayout('nebulon_b', '99:alpha:frigate'));
    expect(o.defaultLayout).toEqual(createMatchGridLayout('nebulon_b', '99:omega:frigate'));
    expect(layoutSig(a.defaultLayout)).not.toBe(layoutSig(o.defaultLayout));
    expect(tileSig(a)).not.toBe(tileSig(o));
    const again = new GameRoom({ id: 'g1b', seed: 5, randomizeGrid: true, gridSeed: 99 });
    expect(tileSig(again.ships.alpha.grid)).toBe(tileSig(a));
  });

  it('drydock rebuild keeps the seed; lobby start keeps the grid; restart changes it', () => {
    const room = new GameRoom({ id: 'g2', seed: 5, randomizeGrid: true, gridSeed: 7, aiEnabled: false });
    const before = tileSig(room.ships.alpha.grid);
    room.configureDrydock('alpha', { hullClass: 'nebulon_b', modules: { engineer: 'turbo_drones' } });
    expect(tileSig(room.ships.alpha.grid)).toBe(before);
    expect(room.gridSeed).toBe(7);

    room.startMatch(1234);
    expect(room.gridSeed).toBe(7);
    expect(tileSig(room.ships.alpha.grid)).toBe(before);

    room.restartMatch(5678);
    expect(room.gridSeed).not.toBe(7);
    expect(tileSig(room.ships.alpha.grid)).not.toBe(before);
    expect(room.ships.alpha.grid.defaultLayout).toEqual(
      createMatchGridLayout('nebulon_b', `${room.gridSeed}:alpha:frigate`)
    );
  });

  it('AI engineer leaves a fresh undamaged random grid alone', () => {
    for (const gridSeed of [3, 4, 5]) {
      const room = new GameRoom({ id: `g3_${gridSeed}`, seed: 9, randomizeGrid: true, gridSeed, aiEnabled: false });
      room.startMatch(9);
      const ship = room.ships.alpha;
      const enemy = room.ships.omega;
      const before = tileSig(ship.grid);
      for (let i = 0; i < 60 * 5; i++) AIEngineer.update(ship, enemy, room, 1 / 60);
      expect(tileSig(ship.grid)).toBe(before);
    }
  });
});
