import { describe, it, expect } from 'vitest';
import { generateSector, pickBackdropVariant, BACKDROP_VARIANTS } from '../../src/world/sector-generator.js';
import { GameRoom } from '../../src/server/game-room.js';

describe('Sector backdrop variant', () => {
  it('pickBackdropVariant is deterministic and returns a known variant', () => {
    for (let s = 1; s <= 50; s++) {
      const v = pickBackdropVariant(s);
      expect(BACKDROP_VARIANTS).toContain(v);
      expect(pickBackdropVariant(s)).toBe(v);
    }
    expect(BACKDROP_VARIANTS).toEqual(['black_hole', 'megastructure']);
  });

  it('both variants occur roughly evenly over seeds 1..200', () => {
    const counts = { black_hole: 0, megastructure: 0 };
    for (let s = 1; s <= 200; s++) counts[pickBackdropVariant(s)]++;
    for (const k of BACKDROP_VARIANTS) {
      expect(counts[k] / 200).toBeGreaterThanOrEqual(0.35);
      expect(counts[k] / 200).toBeLessThanOrEqual(0.65);
    }
  });

  it('generateSector carries the variant without consuming the sector rng', () => {
    const a = generateSector(4242);
    expect(a.backdrop).toBe(pickBackdropVariant(4242));
    const { backdrop, ...rest } = a;
    const { backdrop: _b, ...rest2 } = generateSector(4242);
    expect(rest).toEqual(rest2);
    expect(backdrop).toBe(_b);
  });

  it('getSnapshot().sector.backdrop mirrors the room sector and follows startMatch seeds', () => {
    const room = new GameRoom({ id: 'backdrop_variant', seed: 42, aiEnabled: false });
    expect(room.getSnapshot().sector.backdrop).toBe(room.sector.backdrop);
    expect(room.sector.backdrop).toBe(pickBackdropVariant(42));
    for (const seed of [7, 8, 9, 10]) {
      room.startMatch(seed);
      const snap = room.getSnapshot();
      expect(snap.sector.backdrop).toBe(pickBackdropVariant(seed));
    }
    room.sector.backdrop = undefined;
    expect(room.getSnapshot().sector.backdrop).toBe('black_hole');
  });
});
