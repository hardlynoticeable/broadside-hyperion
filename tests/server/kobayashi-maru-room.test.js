import { describe, it, expect } from 'vitest';
import { GameRoom, resolveMatchConfig } from '../../src/server/game-room.js';
import { AIHelm } from '../../src/server/ai-crew.js';
import { KM_CONFIG } from '../../src/systems/kobayashi-maru.js';

function makeKmRoom(opts = {}) {
  return new GameRoom({
    id: 'km-room-test',
    matchMode: 'kobayashi_maru',
    aiEnabled: false,
    seed: 4242,
    ...opts,
  });
}

describe('WI-20 Kobayashi Maru — Server Room & AI Wiring', () => {
  it('resolveMatchConfig returns 1-3 alpha heroes only with no placeholder omega', () => {
    expect(resolveMatchConfig('kobayashi_maru', 1)).toEqual({
      matchMode: 'kobayashi_maru',
      shipOrder: ['alpha'],
      alliances: { alpha: 'alpha' },
      names: { alpha: 'UNS HYPERION' },
    });
    expect(resolveMatchConfig('kobayashi_maru', 2).shipOrder).toEqual(['alpha', 'alpha_2']);
    expect(resolveMatchConfig('kobayashi_maru', 3).shipOrder).toEqual(['alpha', 'alpha_2', 'alpha_3']);
    expect(resolveMatchConfig('kobayashi_maru', 5).shipOrder).toEqual(['alpha', 'alpha_2', 'alpha_3']);
  });

  it('lobby supports 1-3 alpha ships, rejects sigma/omega/4th ship, and removes down to 1', () => {
    const room = makeKmRoom();
    expect(room.shipOrder).toEqual(['alpha']);
    expect(room.getComposition()).toBe('1vAI');
    expect(room.removeShipFromLobby('alpha')).toBe(false); // minShips = 1

    expect(room.addShipToLobby({ alliance: 'sigma' })).toBe(false);
    expect(room.addShipToLobby({ alliance: 'omega' })).toBe(false);

    expect(room.addShipToLobby({ hullClass: 'rocinante' })).toBe('alpha_2');
    expect(room.getComposition()).toBe('2vAI');
    expect(room.addShipToLobby({ alliance: 'alpha', hullClass: 'yamato' })).toBe('alpha_3');
    expect(room.getComposition()).toBe('3vAI');
    expect(room.addShipToLobby({ alliance: 'alpha' })).toBe(false); // maxShips = 3

    expect(room.removeShipFromLobby('alpha_2')).toBe(true);
    expect(room.shipOrder).toEqual(['alpha', 'alpha_3']);
    expect(room.removeShipFromLobby('alpha_3')).toBe(true);
    expect(room.shipOrder).toEqual(['alpha']);
    expect(room.removeShipFromLobby('alpha')).toBe(false);
  });

  it('startMatch initializes kmState, kmTransport, and snapshot serialization', () => {
    const room = makeKmRoom({ shipCount: 2 });
    room.configureDrydock('alpha', { hullClass: 'nebulon_b' });
    room.configureDrydock('alpha_2', { hullClass: 'rocinante' });
    room.startMatch(777);

    expect(room.kmState).toBeTruthy();
    expect(room.kmTransport).toBeTruthy();
    expect(room._kmObjectiveProxy).toBeTruthy();
    expect(room.kmState.heroes.alpha.capacity).toBe(KM_CONFIG.capacity.nebulon_b);
    expect(room.kmState.heroes.alpha_2.capacity).toBe(KM_CONFIG.capacity.rocinante);

    const snap = room.getSnapshot();
    expect(snap.sector.kmTransport).toMatchObject({
      id: KM_CONFIG.transport.id,
      hullHp: KM_CONFIG.transport.hullHp,
      shieldHp: KM_CONFIG.transport.shieldHp,
      survivorsAboard: KM_CONFIG.transport.survivorsTotal,
      destroyed: false,
      holdingShipIds: [],
    });
    expect(snap.kobayashiMaru).toMatchObject({
      wave: 0,
      hostilesAlive: 0,
      hostilesDestroyed: 0,
      survivorsRescued: 0,
      ended: false,
      outcome: null,
    });
    expect(snap.kobayashiMaru.heroes).toHaveLength(2);
  });

  it('transfers survivors when an alpha hero holds station near kmTransport', () => {
    const room = makeKmRoom();
    room.configureDrydock('alpha', { hullClass: 'nebulon_b' });
    room.startMatch(101);

    const hero = room.ships.alpha;
    const tp = room.kmTransport.pos;
    hero.body.pos = { x: tp.x - 300, y: tp.y, z: tp.z };
    hero.body.vel = { x: 0, y: 0, z: 0 };

    // Step 2 seconds (120 ticks): 5 survivors/s -> 10 survivors aboard
    for (let i = 0; i < 120; i++) room.step(1 / 60);

    const snap = room.getSnapshot();
    expect(snap.kobayashiMaru.heroes[0].holding).toBe(true);
    expect(snap.kobayashiMaru.heroes[0].aboard).toBe(10);
    expect(snap.sector.kmTransport.survivorsAboard).toBe(KM_CONFIG.transport.survivorsTotal - 10);
    expect(snap.sector.kmTransport.holdingShipIds).toEqual(['alpha']);
    expect(snap.events.some((e) => e.type === 'km_transfer' && e.shipId === 'alpha' && e.holding === true)).toBe(true);
  });

  it('AIHelm steers an alpha hero to hold ~350 m from kmTransport when no hostile is < 1200 m', () => {
    const room = makeKmRoom({ aiEnabled: false });
    room.configureDrydock('alpha', { hullClass: 'nebulon_b' });
    room.startMatch(303);

    const hero = room.ships.alpha;
    const tp = room.kmTransport.pos;
    hero.body.pos = { x: tp.x - 1600, y: tp.y, z: 0 };
    hero.body.vel = { x: 0, y: 0, z: 0 };
    hero.body.angle = 0;

    const cmdFar = AIHelm.update(hero, null, room, 1 / 60);
    expect(hero.aiHelmState.mode).toBe('rescue');
    expect(cmdFar.forward).toBeGreaterThan(0);

    // When a hostile comes within 1200 m, AIHelm switches back to tactical combat mode
    const closeEnemy = room.createShip('omega_test', { hullClass: 'rocinante', alliance: 'omega' }, { x: tp.x - 800, y: tp.y, z: 0 }, 0);
    room.ships.omega_test = closeEnemy;
    AIHelm.update(hero, closeEnemy, room, 1 / 60);
    expect(hero.aiHelmState.mode).toBe('tactical');
  });

  it('does not end prematurely with 0 hostiles and spawns KM waves on schedule', () => {
    const room = makeKmRoom({ aiEnabled: true });
    room.startMatch(55);

    // Advance 25 s: still 0 hostiles, game stays playing
    for (let i = 0; i < 25 * 60; i++) room.step(1 / 60);
    expect(room.state).toBe('playing');
    expect(room.winner).toBeNull();
    expect(room.kmState.wave).toBe(0);

    // Advance another 10 s (total 35 s): wave 1 arrives (2 raiders, 3 s apart)
    const allEvents = [];
    for (let i = 0; i < 10 * 60; i++) {
      room.step(1 / 60);
      allEvents.push(...room.events);
    }
    expect(room.state).toBe('playing');
    expect(room.kmState.wave).toBe(1);
    expect(allEvents.some((e) => e.type === 'km_wave_incoming' && e.wave === 1)).toBe(true);
    const warpIns = allEvents.filter((e) => e.type === 'km_hostile_warp_in');
    expect(warpIns.length).toBe(2);
    expect(room.ships.omega_km1_0).toBeTruthy();
    expect(room.ships.omega_km1_1).toBeTruthy();
    expect(room.ships.omega_km1_0._kmSlot).toBe(0);
    expect(room.ships.omega_km1_0._kmTargetPref).toBe('transport');
    expect(room.ships.omega_km1_1._kmSlot).toBe(1);
    expect(room.ships.omega_km1_1._kmTargetPref).toBe('hero');
    expect(room.shipAlliances.omega_km1_0).toBe('omega');
    expect(room.shipOrder).toContain('omega_km1_0');
  });

  it('applies enemy projectile damage and ship explosion blast to kmTransport', () => {
    const room = makeKmRoom({ friendlyFire: false });
    room.startMatch(88);
    const tp = room.kmTransport.pos;

    // Friendly fire off: alpha projectile ignores transport
    room.projectiles.push({
      id: 'alpha-shot',
      type: 'laser',
      shooterId: 'alpha',
      pos: { x: tp.x, y: tp.y, z: tp.z },
      vel: { x: 0, y: 0, z: 0 },
      damage: 100,
      radius: 5,
      lifetime: 2,
    });
    room.step(1 / 60);
    expect(room.kmTransport.shieldHp).toBe(KM_CONFIG.transport.shieldHp);

    // Spawn an omega raider and fire enemy railgun at transport
    room.kmState.nextWaveSec = 0.01;
    for (let i = 0; i < 10; i++) room.step(1 / 60);
    const raiderId = Object.keys(room.ships).find((id) => id.startsWith('omega_km'));
    expect(raiderId).toBeTruthy();

    room.projectiles.push({
      id: 'omega-slug',
      type: 'railgun',
      shooterId: raiderId,
      pos: { x: tp.x + 10, y: tp.y, z: tp.z },
      vel: { x: 0, y: 0, z: 0 },
      damage: 250,
      radius: 6,
      lifetime: 2,
    });
    room.step(1 / 60);
    const hitEv = room.events.find((e) => e.type === 'km_transport_hit');
    expect(hitEv).toBeTruthy();
    expect(hitEv.shieldAbsorbed).toBe(250);
    expect(room.kmTransport.shieldHp).toBe(KM_CONFIG.transport.shieldHp - 250);

    // Ship explosion near transport applies falloff damage
    const raider = room.ships[raiderId];
    raider.body.pos = { x: tp.x + 150, y: tp.y, z: tp.z };
    const shieldBeforeBlast = room.kmTransport.shieldHp;
    room.destroyShip(raider, { cause: 'combat', killerId: 'alpha' });
    expect(room.kmTransport.shieldHp).toBeLessThan(shieldBeforeBlast);
  });

  it('records hostile kills without ending the match or triggering slow-mo gameover', () => {
    const room = makeKmRoom();
    room.startMatch(99);
    room.kmState.nextWaveSec = 0.01;
    for (let i = 0; i < 5; i++) room.step(1 / 60);

    const raider = room.ships.omega_km1_0;
    expect(raider).toBeTruthy();
    room.destroyShip(raider, { cause: 'combat', killerId: 'alpha' });
    expect(room.kmState.hostilesDestroyed).toBe(1);
    expect(room.kmState.killScore).toBe(KM_CONFIG.killPoints[raider.hullClass]);
    expect(room.winner).toBeNull();

    // Even if slowMo ran and expired, KM continues playing
    for (let i = 0; i < 240; i++) room.step(1 / 60);
    expect(room.state).toBe('playing');
    expect(room.winner).toBeNull();
  });

  it('handles hyperspace and corvette withdrawal, mission end outcomes, and rematch cleanup', () => {
    const room = makeKmRoom({ shipCount: 2 });
    room.configureDrydock('alpha', { hullClass: 'nebulon_b' });
    room.configureDrydock('alpha_2', { hullClass: 'rocinante' });
    room.startMatch(123);

    // Spawn wave 1 so omega_km1_* exist in shipOrder
    room.kmState.nextWaveSec = 0.01;
    for (let i = 0; i < 5; i++) room.step(1 / 60);
    expect(room.shipOrder.some((id) => id.startsWith('omega_km'))).toBe(true);

    // Load 20 survivors onto each hero
    room.kmState.heroes.alpha.aboard = 20;
    room.kmState.heroes.alpha_2.aboard = 15;

    // Frigate withdraws via hyperspace jump
    room.ships.alpha.hyperspace.state = 'charging';
    room.ships.alpha.hyperspace.charge = 0.999;
    room.step(0.1);
    expect(room.ships.alpha.withdrawn).toBe(true);
    expect(room.ships.alpha.destroyed).toBe(false);
    expect(room.kmState.heroes.alpha.state).toBe('withdrawn');
    expect(room.kmState.heroes.alpha.banked).toBe(20);
    expect(room.state).toBe('playing'); // alpha_2 still active

    // Corvette withdraws via 5 s dwell in dampening band
    const arenaR = room.sector.arenaRadius;
    room.ships.alpha_2.body.pos = { x: arenaR - 100, y: 0, z: 0 };
    for (let i = 0; i < 310 && room.state === 'playing'; i++) room.step(1 / 60);

    expect(room.ships.alpha_2.withdrawn).toBe(true);
    expect(room.kmState.ended).toBe(true);
    expect(room.kmState.outcome).toBe('withdrew');
    expect(room.winner).toBe('alpha');
    expect(room.state).toBe('gameover');
    expect(room.kmState.heroes.alpha_2.banked).toBe(15);

    // Rematch strips omega_km* ships cleanly
    room.restartMatch(456);
    expect(room.state).toBe('playing');
    expect(room.shipOrder).toEqual(['alpha', 'alpha_2']);
    expect(Object.keys(room.ships)).toEqual(['alpha', 'alpha_2']);
    expect(room.kmState.wave).toBe(0);
    expect(room.kmState.ended).toBe(false);

    // All heroes destroyed -> outcome 'lost', winner 'omega'
    room.destroyShip(room.ships.alpha, { cause: 'combat' });
    expect(room.state).toBe('playing');
    room.destroyShip(room.ships.alpha_2, { cause: 'combat' });
    room.step(1 / 60);
    expect(room.kmState.ended).toBe(true);
    expect(room.kmState.outcome).toBe('lost');
    expect(room.winner).toBe('omega');
    expect(room.state).toBe('gameover');

    // Reset room to mode select also strips raiders and clears kmState/kmTransport
    room.resetRoomToModeSelect();
    expect(room.state).toBe('lobby');
    expect(room.kmState).toBeNull();
    expect(room.shipOrder).toEqual(['alpha', 'alpha_2']);
  });
});
