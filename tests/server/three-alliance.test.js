import { describe, it, expect } from 'vitest';
import { GameRoom, MATCH_MODES, resolveMatchConfig } from '../../src/server/game-room.js';
import { MISSION_MODE_LABELS } from '../../public/js/missions.js';

function joinAll(room, ships) {
  ships.forEach((id, i) => {
    room.addPlayer(`p${i}`, `P${i}`);
    for (const station of ['helm', 'weapons', 'engineer']) {
      room.joinStation(`p${i}`, id, station);
    }
  });
}

describe('WI-12 three alliances: composition, caps, validation', () => {
  it('resolves 1v1v1 and 2v2v2 per D16 and keeps the two-alliance orders', () => {
    expect(resolveMatchConfig('1v1v1').shipOrder).toEqual(['alpha', 'omega', 'sigma']);
    const c = resolveMatchConfig('2v2v2');
    expect(c.shipOrder).toEqual(['alpha', 'omega', 'sigma', 'alpha_2', 'omega_2', 'sigma_2']);
    expect(c.alliances.sigma_2).toBe('sigma');
    expect(c.names.sigma).toBe('ACS MERIDIAN');
    expect(c.names.sigma_2).toBe('ACS SENTINEL');
    expect(resolveMatchConfig('2v2').shipOrder).toEqual(['alpha_1', 'alpha_2', 'omega_1', 'omega_2']);
    expect(resolveMatchConfig('1v1').names).toEqual({ alpha: 'UNS HYPERION', omega: 'KRS VANGUARD' });
  });

  it('exposes a composition string in alliance order', () => {
    const room = new GameRoom({ id: 'comp', matchMode: '1v1v1', aiEnabled: false });
    expect(room.getSnapshot().drydock.composition).toBe('1v1v1');
    expect(room.addShipToLobby({ alliance: 'alpha' })).toBe('alpha_2');
    expect(room.getSnapshot().drydock.composition).toBe('2v1v1');
    const duel = new GameRoom({ id: 'comp2', matchMode: '1v1', aiEnabled: false });
    expect(duel.getSnapshot().drydock.composition).toBe('1v1');
    duel.addShipToLobby({ alliance: 'alpha' });
    expect(duel.getSnapshot().drydock.composition).toBe('2v1');
    expect(new GameRoom({ id: 'c3', matchMode: '2v2v2', aiEnabled: false }).getSnapshot().drydock.composition).toBe('2v2v2');
  });

  it('enforces 3 per alliance, 6 total, and at least 1 per alliance', () => {
    const room = new GameRoom({ id: 'caps', matchMode: '1v1v1', aiEnabled: false });
    expect(room.addShipToLobby({ alliance: 'sigma' })).toBe('sigma_2');
    expect(room.addShipToLobby({ alliance: 'sigma' })).toBe('sigma_3');
    expect(room.addShipToLobby({ alliance: 'sigma' })).toBe(false); // 3 per alliance
    expect(room.addShipToLobby({ alliance: 'alpha' })).toBe('alpha_2');
    expect(room.shipOrder).toHaveLength(6);
    expect(room.addShipToLobby({ alliance: 'omega' })).toBe(false); // 6 total
    expect(room.getComposition()).toBe('2v1v3');
    // removing the last ship of an alliance is refused
    const small = new GameRoom({ id: 'min', matchMode: '1v1v1', aiEnabled: false });
    expect(small.removeShipFromLobby('sigma')).toBe(false);
    expect(small.removeShipFromLobby('alpha')).toBe(false);
    small.addShipToLobby({ alliance: 'sigma' });
    expect(small.removeShipFromLobby('sigma_2')).toBe(true);
    expect(small.shipOrder).toEqual(['alpha', 'omega', 'sigma']);
  });

  it('promotes teams mode to 3 alliances when adding sigma, refuses sigma in coop/km, and caps fleets at 3 per alliance', () => {
    const duel = new GameRoom({ id: 'duel', matchMode: '1v1', aiEnabled: false });
    expect(duel.addShipToLobby({ alliance: 'alpha' })).toBe('alpha_2');
    expect(duel.addShipToLobby({ alliance: 'alpha' })).toBe('alpha_3');
    expect(duel.addShipToLobby({ alliance: 'alpha' })).toBe(false);
    expect(duel.shipOrder).toEqual(['alpha', 'omega', 'alpha_2', 'alpha_3']);

    // Adding sigma in Teams ('1v1') promotes matchMode to '1v1v1' and adds sigma
    expect(duel.addShipToLobby({ alliance: 'sigma' })).toBe('sigma');
    expect(duel.matchMode).toBe('1v1v1');
    expect(duel.getSnapshot().drydock.composition).toBe('3v1v1');

    // Non-teams two-alliance / co-op modes still refuse sigma
    const km = new GameRoom({ id: 'km-no-sigma', matchMode: 'kobayashi_maru', aiEnabled: false });
    expect(km.addShipToLobby({ alliance: 'sigma' })).toBe(false);
    const coop = new GameRoom({ id: 'coop-no-sigma', matchMode: 'coop', aiEnabled: false });
    expect(coop.addShipToLobby({ alliance: 'sigma' })).toBe(false);
  });

  it('spawns every alliance on its own side (B9) and never overlaps ships', () => {
    const room = new GameRoom({ id: 'spawn', matchMode: '2v2v2', aiEnabled: false });
    const pts = room.shipOrder.map((id) => room.ships[id].body.pos);
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        expect(Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y)).toBeGreaterThan(500);
      }
    }
    const centroid = (ids) => ({
      x: ids.reduce((a, id) => a + room.ships[id].body.pos.x, 0) / ids.length,
      y: ids.reduce((a, id) => a + room.ships[id].body.pos.y, 0) / ids.length,
    });
    const a = centroid(['alpha', 'alpha_2']);
    const o = centroid(['omega', 'omega_2']);
    const s = centroid(['sigma', 'sigma_2']);
    for (const [p, q] of [[a, o], [a, s], [o, s]]) {
      expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeGreaterThan(3000);
    }
    // an uneven 1v1 fleet gets a proper formation too
    const duel = new GameRoom({ id: 'spawn2', matchMode: '1v1', aiEnabled: false });
    duel.addShipToLobby({ alliance: 'alpha' });
    const d = duel.shipOrder.map((id) => duel.ships[id].body.pos);
    for (let i = 0; i < d.length; i++) {
      for (let j = i + 1; j < d.length; j++) {
        expect(Math.hypot(d[i].x - d[j].x, d[i].y - d[j].y)).toBeGreaterThan(500);
      }
    }
  });

  it('validates drydock loadouts (D10): invalid ids, hulls and modules are ignored', () => {
    const room = new GameRoom({ id: 'val', matchMode: '1v1', aiEnabled: false });
    const before = JSON.stringify(room.drydock.alpha);
    expect(room.configureDrydock('nope', { hullClass: 'rocinante' })).toBe(false);
    expect(room.configureDrydock('__proto__', { hullClass: 'rocinante' })).toBe(false);
    expect(room.configureDrydock('alpha', { hullClass: 'death_star' })).toBe(false);
    expect(room.configureDrydock('alpha', { hullClass: 'rocinante', modules: { helm: 'bogus' } })).toBe(false);
    expect(room.configureDrydock('alpha', { modules: { weapons: 'overdrive_rcs' } })).toBe(false);
    expect(room.configureDrydock('alpha', { modules: 'x' })).toBe(false);
    expect(JSON.stringify(room.drydock.alpha)).toBe(before);
    expect(room.handleClientMessage('p', { type: 'drydock_loadout', shipId: 'ghost', hullClass: 'nx01' })).toBe(false);
    expect(room.configureDrydock('alpha', { hullClass: 'rocinante', modules: { helm: 'reaction_wheel' } })).toBe(true);
    expect(room.ships.alpha.hullClass).toBe('rocinante');
    expect(room.drydock.alpha.modules.helm).toBe('reaction_wheel');
  });

  it('keeps MATCH_MODES in step with the mission catalog labels', () => {
    expect([...MATCH_MODES].sort()).toEqual(Object.keys(MISSION_MODE_LABELS).sort());
    for (const m of MATCH_MODES) expect(resolveMatchConfig(m).matchMode).toBe(m);
  });

  it('accepts kobayashi_maru as a harmless placeholder', () => {
    const room = new GameRoom({ id: 'km', matchMode: 'kobayashi_maru', aiEnabled: true });
    expect(room.matchMode).toBe('kobayashi_maru');
    room.startMatch(5);
    expect(room.state).toBe('playing');
    for (let i = 0; i < 180; i++) room.step(1 / 60);
    expect(room.state).toBe('playing');
    expect(room.getSnapshot().drydock.composition).toBe('1vAI');
  });
});

describe('WI-12 three-way victory, slow-mo and replayFocus', () => {
  it('last live alliance wins; only the deciding kill slows time', () => {
    const room = new GameRoom({ id: 'tri', matchMode: '1v1v1', aiEnabled: false });
    room.startMatch(77);
    room.destroyShip(room.ships.omega, { cause: 'combat', killerId: 'alpha' });
    expect(room.winner).toBeNull();
    expect(room.slowMoTimer).toBe(0);
    expect(room.slowMoActive).toBe(false);
    expect(room.getSnapshot().replayFocus).toBeNull();
    for (let i = 0; i < 120; i++) room.step(1 / 60);
    expect(room.state).toBe('playing');

    room.destroyShip(room.ships.sigma, { cause: 'combat', killerId: 'alpha' });
    expect(room.winner).toBe('alpha');
    expect(room.slowMoTimer).toBe(3.0);
    expect(room.getSnapshot().replayFocus).toEqual({ killerId: 'alpha', victimId: 'sigma' });
    for (let i = 0; i < 2000 && room.state === 'playing'; i++) room.step(1 / 60);
    expect(room.state).toBe('gameover');
    expect(room.winner).toBe('alpha');
    const frames = room.replayFrames;
    expect(frames.length).toBeGreaterThan(0);
    expect(frames[frames.length - 1].replayFocus).toEqual({ killerId: 'alpha', victimId: 'sigma' });
  });

  it('a sigma ship can win and a double kill is a tie', () => {
    const room = new GameRoom({ id: 'tri2', matchMode: '1v1v1', aiEnabled: false });
    room.startMatch(78);
    room.destroyShip(room.ships.alpha, { cause: 'combat', killerId: 'sigma' });
    room.destroyShip(room.ships.omega, { cause: 'combat', killerId: 'sigma' });
    expect(room.winner).toBe('sigma');
    const tie = new GameRoom({ id: 'tri3', matchMode: '1v1', aiEnabled: false });
    tie.startMatch(79);
    tie.destroyShip(tie.ships.alpha, { cause: 'combat', killerId: 'omega' });
    expect(tie.slowMoTimer).toBe(3.0);
    expect(tie.getSnapshot().replayFocus).toEqual({ killerId: 'omega', victimId: 'alpha' });
    const ffa = new GameRoom({ id: 'ffa', matchMode: 'ffa', aiEnabled: false });
    ffa.startMatch(80);
    ffa.destroyShip(ffa.ships.ship_1, { cause: 'combat', killerId: 'ship_2' });
    expect(ffa.slowMoTimer).toBe(0);
  });

  it('2v2v2 keeps the match going until one alliance is left', () => {
    const room = new GameRoom({ id: 'tri4', matchMode: '2v2v2', aiEnabled: false });
    room.startMatch(81);
    for (const id of ['omega', 'omega_2', 'sigma']) {
      room.destroyShip(room.ships[id], { cause: 'combat', killerId: 'alpha' });
      expect(room.winner).toBeNull();
    }
    room.destroyShip(room.ships.sigma_2, { cause: 'combat', killerId: 'alpha_2' });
    expect(room.winner).toBe('alpha');
    expect(room.replayFocus ?? room._replayFocus).toEqual({ killerId: 'alpha_2', victimId: 'sigma_2' });
  });

  it('torpedo_hit carries the shooter id', () => {
    const room = new GameRoom({ id: 'torp', matchMode: '1v1v1', aiEnabled: false });
    room.startMatch(82);
    const target = room.ships.omega;
    room.projectiles.push({
      id: 'tp1',
      type: 'torpedo',
      shooterId: 'sigma',
      targetId: 'omega',
      pos: { ...target.body.pos },
      vel: { x: 0, y: 0, z: 0 },
      damage: 50,
      radius: 5,
      lifetime: 5,
    });
    room.step(1 / 60);
    const hit = room.getSnapshot().events.find((e) => e.type === 'torpedo_hit');
    expect(hit).toBeTruthy();
    expect(hit.shooterId).toBe('sigma');
  });

  it('2v2v2 all-AI sim ends with a winner or a tie, or stays a coherent live fight', () => {
    // Six AI ships often need > 4000 ticks (66 s) and sometimes stalemate for minutes, so this runs
    // up to 20,000 ticks and checks that `winner`/`state` always agree with the live alliances.
    const room = new GameRoom({ id: 'sim', matchMode: '2v2v2', aiEnabled: true });
    room.startMatch(4242);
    for (let ticks = 0; ticks < 20000 && room.state === 'playing'; ticks++) room.step(1 / 60);
    const live = [...new Set(Object.values(room.ships).filter((s) => !s.destroyed).map((s) => s.alliance))];
    if (room.state === 'gameover') {
      expect(room.winner).not.toBeNull();
      if (room.winner === 'tie') expect(live).toHaveLength(0);
      else expect(live).toEqual([room.winner]);
    } else {
      expect(room.state).toBe('playing');
      expect(room.winner).toBeNull();
      expect(live.length).toBeGreaterThan(1);
    }
    expect(Object.keys(room.ships)).toHaveLength(6);
  }, 120000);
});

describe('WI-12 bridge combos: hull gating and D3 ordering', () => {
  it('hides spinal_overcharge on railgun-less hulls and serializes availability', () => {
    const room = new GameRoom({ id: 'combo', matchMode: '1v1', aiEnabled: false });
    room.configureDrydock('alpha', { hullClass: 'galactica' });
    room.addPlayer('eng', 'E');
    room.addPlayer('gun', 'G');
    room.joinStation('eng', 'alpha', 'engineer');
    room.joinStation('gun', 'alpha', 'weapons');
    room.startMatch(9);
    const snap = room.getSnapshot();
    expect(snap.ships.alpha.bridgeCombos.available.spinal_overcharge).toBe(false);
    expect(snap.ships.omega.bridgeCombos.available.spinal_overcharge).toBe(true);
    expect(room.handleClientMessage('eng', { type: 'trigger_bridge_combo', comboId: 'spinal_overcharge' })).toBe(false);
    expect(room.handleClientMessage('eng', { type: 'trigger_bridge_combo', comboId: 'sensor_ping' })).toBe(true);
  });

  it('the gunner cannot arm spinal_overcharge before engineer and helm (D3)', () => {
    const room = new GameRoom({ id: 'combo2', matchMode: '1v1', aiEnabled: false });
    room.configureDrydock('alpha', { hullClass: 'nebulon_b' });
    room.addPlayer('gun', 'G');
    room.joinStation('gun', 'alpha', 'weapons');
    room.startMatch(10);
    expect(room.handleClientMessage('gun', { type: 'trigger_bridge_combo', comboId: 'spinal_overcharge' })).toBe(false);
    expect(room.ships.alpha.bridgeCombos.combos.spinal_overcharge.primed.weapons).toBe(0);
  });

  it('strafe input completes coolant_decoy through the single trigger path', () => {
    const room = new GameRoom({ id: 'combo3', matchMode: '1v1', aiEnabled: false });
    room.addPlayer('eng', 'E');
    room.joinStation('eng', 'alpha', 'engineer');
    room.startMatch(11);
    expect(room.handleClientMessage('eng', { type: 'trigger_bridge_combo', comboId: 'coolant_decoy' })).toBe(true);
    room.ships.alpha.helmInput.strafe = 0.8;
    room.step(1 / 60);
    const ev = room.getSnapshot().events.find((e) => e.type === 'bridge_combo_triggered');
    expect(ev?.comboId).toBe('coolant_decoy');
  });
});
