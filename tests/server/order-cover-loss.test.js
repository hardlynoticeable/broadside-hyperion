import { describe, it, expect } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import { TARGET_OCCLUSION_LOSS_SEC } from '../../public/js/gunnery-targeting.js';

// Server-side cancellation of laser / railgun fire orders whose target has been behind
// cover (asteroid, medium fragment, derelict) for more than TARGET_OCCLUSION_LOSS_SEC.
// Made-up layout: alpha at (-600, 0), omega at (600, 0), cover rock at (0, 0) r 60.

const DT = 1 / 60;
const COVER_POS = { x: 0, y: 0, z: 0 };
const CLEAR_POS = { x: 0, y: 900, z: 0 };

function makeRoom(hull = 'nebulon_b') {
  const room = new GameRoom({ id: 'order_cover_test', seed: 101, aiEnabled: false });
  room.configureDrydock('alpha', { hullClass: hull });
  room.configureDrydock('omega', { hullClass: 'nebulon_b' });
  room.startMatch(101);
  room.sector.gravityWells = [];
  room.sector.ionNebulae = [];
  room.sector.asteroidFragments = [];
  if (room.sector.munitionsDerelict) room.sector.munitionsDerelict.pos = { x: 0, y: 3000, z: 0 };
  room.sector.asteroids = [
    {
      id: 'cover_rock',
      pos: { ...COVER_POS },
      vel: { x: 0, y: 0, z: 0 },
      radius: 60,
      hp: 1e9,
      maxHp: 1e9,
      destroyed: false,
    },
  ];
  room.addPlayer('gunner_a', 'GunnerA', { team: 'alpha', station: 'weapons' });
  const alpha = room.ships.alpha;
  const omega = room.ships.omega;
  alpha.body.pos = { x: -600, y: 0, z: 0 };
  omega.body.pos = { x: 600, y: 0, z: 0 };
  alpha.body.vel = { x: 0, y: 0, z: 0 };
  omega.body.vel = { x: 0, y: 0, z: 0 };
  return { room, alpha, omega, rock: room.sector.asteroids[0] };
}

function stepFor(room, seconds) {
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) room.step(DT);
}

function orderLaser(room) {
  room.handleClientMessage('gunner_a', {
    action: 'weapons_input',
    laserOrder: { targetType: 'enemy', targetId: 'omega' },
  });
}

function orderRailgun(room) {
  room.handleClientMessage('gunner_a', {
    action: 'weapons_input',
    railgunOrder: { targetType: 'enemy', targetId: 'omega' },
  });
}

describe('server cancels fire orders on targets behind cover for more than 2 s', () => {
  it('uses the same 2 s threshold as the gunnery console', () => {
    expect(TARGET_OCCLUSION_LOSS_SEC).toBe(2.0);
  });

  it('S1: a laser order survives 1.9 s behind cover and is cancelled after 2 s', () => {
    const { room, alpha } = makeRoom();
    orderLaser(room);
    expect(alpha.weaponsInput.laserTarget).toMatchObject({ type: 'enemy' });

    stepFor(room, 1.9);
    expect(alpha.weaponsInput.laserTarget).not.toBeNull();
    expect(alpha.weaponsInput.firingLaser).toBe(true);

    stepFor(room, 0.2);
    expect(alpha.weaponsInput.laserTarget).toBeNull();
    expect(alpha.weaponsInput.firingLaser).toBe(false);
  });

  it('S2: a laser order with a clear line stays active well past 2 s', () => {
    const { room, alpha, rock } = makeRoom();
    rock.pos = { ...CLEAR_POS };
    orderLaser(room);
    stepFor(room, 3.0);
    expect(alpha.weaponsInput.laserTarget).not.toBeNull();
    expect(alpha.weaponsInput.firingLaser).toBe(true);
  });

  it('S3: brief occlusions reset the timer', () => {
    const { room, alpha, rock } = makeRoom();
    orderLaser(room);
    stepFor(room, 1.5);
    rock.pos = { ...CLEAR_POS };
    stepFor(room, 0.1);
    rock.pos = { ...COVER_POS };
    stepFor(room, 1.5);
    expect(alpha.weaponsInput.laserTarget).not.toBeNull();
    stepFor(room, 0.7);
    expect(alpha.weaponsInput.laserTarget).toBeNull();
  });

  it('S4: re-issuing the order restarts the cover timer', () => {
    const { room, alpha } = makeRoom();
    orderLaser(room);
    stepFor(room, 1.5);
    orderLaser(room);
    stepFor(room, 1.5);
    expect(alpha.weaponsInput.laserTarget).not.toBeNull();
  });

  it('S5: a railgun order is cancelled after 2 s behind cover, keeps a full charge and fires nothing', () => {
    const { room, alpha } = makeRoom();
    orderRailgun(room);
    expect(alpha.weaponsInput.railgunOrderActive).toBe(true);
    alpha.weapons.chargeProgress = 1.0;
    alpha.weapons.railgunCooldown = 100; // hold fire so only cover can end the order

    stepFor(room, 1.9);
    expect(alpha.weaponsInput.railgunOrderActive).toBe(true);

    stepFor(room, 0.2);
    expect(alpha.weaponsInput.railgunOrderActive).toBe(false);
    expect(alpha.weaponsInput.railgunTarget).toBeNull();
    expect(alpha.weapons.chargeProgress).toBe(1);
    expect(room.projectiles.some((p) => p.type === 'railgun' && p.shooterId === 'alpha')).toBe(false);
  });

  it('S6: an order on the cover rock itself is not cancelled by that rock', () => {
    const { room, alpha } = makeRoom();
    room.handleClientMessage('gunner_a', {
      action: 'weapons_input',
      laserOrder: { targetType: 'asteroid', targetId: 'cover_rock' },
    });
    expect(alpha.weaponsInput.laserTarget).toMatchObject({ type: 'asteroid', id: 'cover_rock' });
    stepFor(room, 3.0);
    expect(alpha.weaponsInput.laserTarget).toMatchObject({ type: 'asteroid', id: 'cover_rock' });
  });

  it('S7: a medium fragment counts as cover too', () => {
    const { room, alpha, rock } = makeRoom();
    rock.pos = { ...CLEAR_POS };
    room.sector.asteroidFragments = [
      { id: 'frag_cover', pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, radius: 40, hp: 1e9, maxHp: 1e9, age: 10 },
    ];
    orderLaser(room);
    stepFor(room, 2.2);
    expect(alpha.weaponsInput.laserTarget).toBeNull();
  });
});
