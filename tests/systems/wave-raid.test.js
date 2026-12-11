import { describe, it, expect } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import {
  createOutpostHyperion,
  damageOutpost,
  stepOutpostDocking,
  WAVE_RAID_MAX_WAVES,
} from '../../src/systems/wave-raid.js';

describe('Slice 10 — Co-Op Wave Raid ("Defense of Outpost Hyperion")', () => {
  it('absorbs outpost damage into shields first, then hull, and flags destroyed at 0', () => {
    const outpost = createOutpostHyperion();
    const r1 = damageOutpost(outpost, 500);
    expect(r1.shieldAbsorbed).toBe(500);
    expect(r1.hullDamage).toBe(0);
    expect(outpost.destroyed).toBe(false);

    const r2 = damageOutpost(outpost, 4000);
    expect(r2.shieldAbsorbed).toBe(700);
    expect(r2.hullDamage).toBe(3000);
    expect(r2.destroyedNow).toBe(true);
    expect(outpost.destroyed).toBe(true);
  });

  it('heals docked alpha ships inside dockingRadius during intermission', () => {
    const outpost = createOutpostHyperion();
    const ship = {
      id: 'alpha_1',
      destroyed: false,
      hullHp: 500,
      maxHullHp: 1000,
      body: { pos: { x: 150, y: 0, z: 0 }, hullHp: 500 },
      shields: { hasShields: true, quadrants: { fore: { hp: 50, maxHp: 200 } } },
    };
    const healed = stepOutpostDocking(outpost, [ship], 1.0, true);
    expect(healed).toEqual(['alpha_1']);
    expect(ship.hullHp).toBeGreaterThan(500);
    expect(ship.shields.quadrants.fore.hp).toBeGreaterThan(50);
  });

  it('spawns Wave 1..5 in GameRoom, continues through waves, and ends in alpha victory after Wave 5', () => {
    const room = new GameRoom({ id: 'raid-room', matchMode: 'wave_raid', shipCount: 2, aiEnabled: false });
    room.startMatch(101);
    expect(room.waveRaid.active).toBe(true);
    expect(Object.keys(room.ships)).toEqual(['alpha_1', 'alpha_2']);

    // Advance past 3s intermission to spawn Wave 1
    for (let i = 0; i < 200; i++) room.step(1 / 60);
    expect(room.waveRaid.wave).toBe(1);
    expect(room.waveRaid.phase).toBe('combat');

    // Destroy Wave 1 raiders -> must NOT end match; transitions to intermission for Wave 2
    for (const s of Object.values(room.ships)) {
      if (s.alliance === 'omega') room.destroyShip(s, { cause: 'combat', killerId: 'alpha_1' });
    }
    room.step(1 / 60);
    expect(room.state).toBe('playing');
    expect(room.waveRaid.phase).toBe('intermission');

    // Fast-forward waves 2..5 (includes 3s 5x slow-mo on each wave clear)
    for (let w = 2; w <= WAVE_RAID_MAX_WAVES; w++) {
      for (let i = 0; i < 720; i++) {
        if (room.waveRaid.wave === w && room.waveRaid.phase === 'combat') break;
        room.step(1 / 60);
      }
      expect(room.waveRaid.wave).toBe(w);
      for (const s of Object.values(room.ships)) {
        if (s.alliance === 'omega' && !s.destroyed) {
          room.destroyShip(s, { cause: 'combat', killerId: 'alpha_1' });
        }
      }
      room.step(1 / 60);
    }

    expect(room.waveRaid.phase).toBe('victory');
    expect(room.winner).toBe('alpha');
    expect(room.state).toBe('gameover');
  });

  it('ends in omega victory if Outpost Hyperion is destroyed', () => {
    const room = new GameRoom({ id: 'raid-loss', matchMode: 'wave_raid', shipCount: 1, aiEnabled: false });
    room.startMatch(202);
    damageOutpost(room.waveRaid.outpost, 99999);
    room.step(1 / 60);
    expect(room.waveRaid.phase).toBe('defeat');
    expect(room.winner).toBe('omega');
    expect(room.state).toBe('gameover');
  });
});
