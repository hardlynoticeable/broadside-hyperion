import { describe, it, expect } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import { RigidBody } from '../../src/physics/rigid-body.js';
import { WeaponSystem } from '../../src/combat/weapons.js';
import { ShieldSystem } from '../../src/combat/shields.js';
import { ConduitGrid } from '../../src/systems/conduit-grid.js';
import { isValidHull } from '../../public/js/drydock-catalog.js';
import { getShipSpec } from '../../public/js/ship-specs.js';

const LEGACY_QUOTED = /"(corvette|frigate|dreadnought|battlestar)"/;

describe('Legacy hull ids are accepted on input and never emitted', () => {
  it('drydock_loadout with a legacy hull id stores and emits the canonical id', () => {
    const room = new GameRoom({ id: 'ingress-loadout', aiEnabled: false });
    room.addPlayer('p1', 'Alice');
    room.handleClientMessage('p1', { type: 'join_station', team: 'alpha', station: 'helm' });
    expect(room.handleClientMessage('p1', { type: 'drydock_loadout', shipId: 'alpha', hullClass: 'dreadnought' })).toBe(true);
    expect(room.drydock.alpha.hullClass).toBe('yamato');
    expect(room.getSnapshot().ships.alpha.hullClass).toBe('yamato');
    expect(room.ships.alpha.hullClass).toBe('yamato');
  });

  it('unknown hull ids are still rejected on drydock_loadout', () => {
    const room = new GameRoom({ id: 'ingress-reject', aiEnabled: false });
    room.addPlayer('p1', 'Alice');
    room.handleClientMessage('p1', { type: 'join_station', team: 'alpha', station: 'helm' });
    expect(room.handleClientMessage('p1', { type: 'drydock_loadout', shipId: 'alpha', hullClass: 'bogus' })).toBe(false);
    expect(room.handleClientMessage('p1', { type: 'drydock_loadout', shipId: 'alpha', hullClass: 'FRIGATE' })).toBe(false);
  });

  it('add_ship with a legacy hull id creates a canonical ship', () => {
    const room = new GameRoom({ id: 'ingress-add', aiEnabled: false });
    room.addPlayer('p1', 'Alice');
    expect(room.handleClientMessage('p1', { type: 'add_ship', alliance: 'alpha', hullClass: 'battlestar' })).toBe(true);
    const id = room.shipOrder[room.shipOrder.length - 1];
    expect(room.drydock[id].hullClass).toBe('galactica');
    expect(room.ships[id].hullClass).toBe('galactica');
  });

  it('constructors and lookup helpers normalize legacy keys', () => {
    expect(new RigidBody('corvette').mass).toBe(new RigidBody('rocinante').mass);
    expect(new RigidBody('corvette').hullClassKey).toBe('rocinante');
    expect(new RigidBody('dreadnought').mass).toBe(new RigidBody('yamato').mass);
    expect(new WeaponSystem('battlestar').hasRailgun).toBe(new WeaponSystem('galactica').hasRailgun);
    expect(new ShieldSystem('frigate').hullClass).toBe('nebulon_b');
    expect(new ConduitGrid('dreadnought').hullClass).toBe('yamato');
    expect(getShipSpec('frigate').id).toBe(getShipSpec('nebulon_b').id);
    expect(getShipSpec('frigate').id).toBe('nebulon_b');
  });

  it('isValidHull accepts exact canonical and exact legacy ids only', () => {
    for (const id of ['rocinante', 'nebulon_b', 'yamato', 'galactica', 'nx01']) expect(isValidHull(id)).toBe(true);
    for (const id of ['corvette', 'frigate', 'dreadnought', 'battlestar']) expect(isValidHull(id)).toBe(true);
    expect(isValidHull('FRIGATE')).toBe(false);
    expect(isValidHull('bogus')).toBe(false);
    expect(isValidHull(undefined)).toBe(false);
  });

  it('a started match with mixed legacy loadouts serializes no legacy hull ids', () => {
    const room = new GameRoom({ id: 'ingress-match', aiEnabled: false, randomizeGrid: true, gridSeed: 5 });
    room.addPlayer('p1', 'Alice');
    room.handleClientMessage('p1', { type: 'join_station', team: 'alpha', station: 'helm' });
    room.handleClientMessage('p1', { type: 'drydock_loadout', shipId: 'alpha', hullClass: 'corvette' });
    room.handleClientMessage('p1', { type: 'drydock_loadout', shipId: 'omega', hullClass: 'battlestar' });
    room.startMatch(11);
    for (let i = 0; i < 5; i++) room.step(1 / 60);
    const snap = room.getSnapshot();
    expect(snap.ships.alpha.hullClass).toBe('rocinante');
    expect(snap.ships.omega.hullClass).toBe('galactica');
    expect(LEGACY_QUOTED.test(JSON.stringify(snap))).toBe(false);
  });
});
