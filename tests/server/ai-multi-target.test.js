import { describe, it, expect } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import { selectBestHostileTarget, isLineOfFireClearOfAllies, runAICrewForShip } from '../../src/server/ai-crew.js';

describe('Slice 9 — AI Multi-Target Selection & Friendly-Fire Avoidance', () => {
  it('selects best visible hostile target and assigns designatedTargetId', () => {
    const room = new GameRoom({ id: 'ai-multi', matchMode: '2v2', aiEnabled: true });
    room.startMatch(55);
    const a1 = room.ships.alpha_1;
    const o1 = room.ships.omega_1;
    const o2 = room.ships.omega_2;

    a1.body.pos = { x: 0, y: 0, z: 0 };
    o1.body.pos = { x: 4000, y: 0, z: 0 };
    o2.body.pos = { x: 900, y: 0, z: 0 };
    o2.hullHp = 200;

    const best = selectBestHostileTarget(a1, [o1, o2], room);
    expect(best.id).toBe('omega_2');

    runAICrewForShip(a1, [o1, o2], room, 0.016, { helm: true, weapons: true, engineer: true });
    expect(a1.designatedTargetId).toBe('omega_2');
  });

  it('blocks line of fire when an allied ship lies in the firing corridor', () => {
    const shooter = { id: 'alpha_1', body: { pos: { x: 0, y: 0, z: 0 }, length: 300 } };
    const ally = { id: 'alpha_2', destroyed: false, hullHp: 1000, body: { pos: { x: 500, y: 10, z: 0 }, length: 300 }, hull: { radius: 60 } };
    const clear = isLineOfFireClearOfAllies(shooter, shooter.body.pos, { x: 1, y: 0, z: 0 }, 1200, [ally]);
    expect(clear).toBe(false);

    const allyOffAxis = { id: 'alpha_2', destroyed: false, hullHp: 1000, body: { pos: { x: 500, y: 350, z: 0 }, length: 300 }, hull: { radius: 60 } };
    expect(isLineOfFireClearOfAllies(shooter, shooter.body.pos, { x: 1, y: 0, z: 0 }, 1200, [allyOffAxis])).toBe(true);
  });
});
