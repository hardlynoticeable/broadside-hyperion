import { describe, it, expect } from 'vitest';
import {
  SpectatorEngagementTracker,
  ENGAGEMENT_HOLD_SEC,
  ENGAGEMENT_MUTUAL_RANGE,
  ENGAGEMENT_PROJ_RANGE,
} from '../../public/js/spectator-engagement.js';

function makeShip(id, alliance, x = 0, y = 0, z = 0, over = {}) {
  return {
    id,
    alliance,
    team: alliance,
    hullHp: 1000,
    destroyed: false,
    pos: { x, y, z },
    vel: { x: 0, y: 0, z: 0 },
    ...over,
  };
}

function makeSnapshot(shipsList, extra = {}) {
  const ships = {};
  for (const s of shipsList) {
    ships[s.id] = s;
  }
  return {
    tick: 1,
    ships,
    projectiles: [],
    events: [],
    ...extra,
  };
}

describe('SpectatorEngagementTracker', () => {
  it('exports expected default constants', () => {
    expect(ENGAGEMENT_HOLD_SEC).toBe(3.5);
    expect(ENGAGEMENT_MUTUAL_RANGE).toBe(3500);
    expect(ENGAGEMENT_PROJ_RANGE).toBe(2400);
  });

  it('returns empty engagement state for null, idle, or asteroid-only fire snapshots', () => {
    const tracker = new SpectatorEngagementTracker();

    const emptyRes = tracker.update(null, 0);
    expect(emptyRes.hasEngagements).toBe(false);
    expect(emptyRes.activeShipIds.size).toBe(0);
    expect(emptyRes.pairs).toEqual([]);
    expect(emptyRes.clusters).toEqual([]);

    const a1 = makeShip('alpha_1', 'alpha', 0, 0, 0);
    const b1 = makeShip('omega_1', 'omega', 5000, 0, 0);

    // Alpha fires at an asteroid to the south (-Y), away from omega_1 (+X), and dumbfires a torpedo
    const res = tracker.update(
      makeSnapshot([a1, b1], {
        events: [
          { type: 'laser_fired', shipId: 'alpha_1', pos: { x: 0, y: 0, z: 0 } },
          { type: 'railgun_fired', shipId: 'alpha_1', pos: { x: 0, y: 0, z: 0 } },
          { type: 'torpedo_launched', shipId: 'alpha_1', targetId: 'ast_42', pos: { x: 0, y: 0, z: 0 } },
          { type: 'flak_burst', shipId: 'alpha_1', pos: { x: 0, y: 0, z: 0 } },
        ],
        projectiles: [
          {
            id: 'proj_1',
            type: 'laser',
            shooterId: 'alpha_1',
            pos: { x: 0, y: -200, z: 0 },
            vel: { x: 0, y: -2200, z: 0 },
          },
          {
            id: 'proj_2',
            type: 'torpedo',
            shooterId: 'alpha_1',
            pos: { x: 0, y: -50, z: 0 },
            vel: { x: -400, y: -400, z: 0 },
          },
        ],
      }),
      10
    );

    expect(res.hasEngagements).toBe(false);
    expect(res.activeShipIds.size).toBe(0);
    expect(res.pairs).toEqual([]);
    expect(res.clusters).toEqual([]);
  });

  it('activates only participating ships for direct targetId fire events', () => {
    const tracker = new SpectatorEngagementTracker();
    const a1 = makeShip('alpha_1', 'alpha', 0, 0, 0);
    const a2 = makeShip('alpha_2', 'alpha', -2000, 1000, 0);
    const b1 = makeShip('omega_1', 'omega', 4000, 0, 0);
    const b2 = makeShip('omega_2', 'omega', 4000, 3000, 0);

    const res = tracker.update(
      makeSnapshot([a1, a2, b1, b2], {
        events: [
          { type: 'torpedo_launched', shipId: 'alpha_1', targetId: 'omega_1', pos: { x: 0, y: 0, z: 0 } },
        ],
      }),
      1.0
    );

    expect(res.hasEngagements).toBe(true);
    expect(Array.from(res.activeShipIds)).toEqual(['alpha_1', 'omega_1']);
    expect(res.pairs).toEqual([['alpha_1', 'omega_1']]);
    expect(res.clusters).toEqual([['alpha_1', 'omega_1']]);
    expect(res.activeShipIds.has('alpha_2')).toBe(false);
    expect(res.activeShipIds.has('omega_2')).toBe(false);
  });

  it('ignores friendly fire targetId on fire events', () => {
    const tracker = new SpectatorEngagementTracker();
    const a1 = makeShip('alpha_1', 'alpha', 0, 0, 0);
    const a2 = makeShip('alpha_2', 'alpha', 500, 0, 0);

    const res = tracker.update(
      makeSnapshot([a1, a2], {
        events: [
          { type: 'laser_fired', shipId: 'alpha_1', targetId: 'alpha_2', pos: { x: 0, y: 0, z: 0 } },
        ],
      }),
      1.0
    );

    expect(res.hasEngagements).toBe(false);
    expect(res.activeShipIds.size).toBe(0);
  });

  it('links hit events via explicit attackerId/shipId, recent fire, or nearby projectile', () => {
    // Case A: explicit attackerId / shipId
    const tA = new SpectatorEngagementTracker();
    const a1 = makeShip('alpha_1', 'alpha', 0, 0, 0);
    const b1 = makeShip('omega_1', 'omega', 5000, 0, 0);
    const b2 = makeShip('omega_2', 'omega', 5000, 2000, 0);
    const resA = tA.update(
      makeSnapshot([a1, b1, b2], {
        events: [{ type: 'railgun_hit', targetId: 'omega_1', attackerId: 'alpha_1', pos: { x: 5000, y: 0, z: 0 } }],
      }),
      2.0
    );
    expect(resA.pairs).toEqual([['alpha_1', 'omega_1']]);

    // Case B: server hit event without attackerId, linked via recent fire
    const tB = new SpectatorEngagementTracker();
    tB.update(
      makeSnapshot([a1, b1, b2], {
        events: [{ type: 'laser_fired', shipId: 'alpha_1', pos: { x: 0, y: 0, z: 0 } }],
      }),
      2.0
    );
    const resB = tB.update(
      makeSnapshot([a1, b1, b2], {
        events: [{ type: 'laser_hit', targetId: 'omega_1', pos: { x: 5000, y: 0, z: 0 } }],
      }),
      2.4
    );
    expect(resB.pairs).toEqual([['alpha_1', 'omega_1']]);
    expect(resB.activeShipIds.has('omega_2')).toBe(false);

    // Case C: torpedo launched long ago (> holdSec), hit linked via nearby projectile
    const tC = new SpectatorEngagementTracker();
    const resC = tC.update(
      makeSnapshot([a1, b1, b2], {
        events: [{ type: 'torpedo_hit', targetId: 'omega_1', pos: { x: 5000, y: 0, z: 0 } }],
        projectiles: [
          {
            id: 'torp_1',
            type: 'torpedo',
            shooterId: 'alpha_1',
            pos: { x: 4920, y: 10, z: 0 },
            vel: { x: 500, y: 0, z: 0 },
          },
        ],
      }),
      10.0
    );
    expect(resC.pairs).toEqual([['alpha_1', 'omega_1']]);
  });

  it('detects closing projectiles within ENGAGEMENT_PROJ_RANGE and ignores non-closing or out-of-range ones', () => {
    const tracker = new SpectatorEngagementTracker();
    const a1 = makeShip('alpha_1', 'alpha', 0, 0, 0);
    const b1 = makeShip('omega_1', 'omega', 2000, 0, 0);
    const b2 = makeShip('omega_2', 'omega', 3000, 0, 0);

    // Projectile closing toward omega_1 within 2400m (dist = 1800m, dot = 1.0 * speed * dist)
    // but omega_2 is at 2800m from projectile (> 2400m)
    const res1 = tracker.update(
      makeSnapshot([a1, b1, b2], {
        projectiles: [
          {
            id: 'slug_1',
            type: 'railgun',
            shooterId: 'alpha_1',
            pos: { x: 200, y: 0, z: 0 },
            vel: { x: 4500, y: 0, z: 0 },
          },
        ],
      }),
      1.0
    );
    expect(res1.pairs).toEqual([['alpha_1', 'omega_1']]);
    expect(res1.activeShipIds.has('omega_2')).toBe(false);

    // New tracker: projectile within 2400m of omega_1, but heading nearly perpendicular (cos < 0.4)
    const tracker2 = new SpectatorEngagementTracker();
    const res2 = tracker2.update(
      makeSnapshot([a1, b1], {
        projectiles: [
          {
            id: 'laser_1',
            type: 'laser',
            shooterId: 'alpha_1',
            pos: { x: 1000, y: 0, z: 0 },
            vel: { x: 200, y: 2000, z: 0 }, // dot/(|v|*dist) ~= 0.0995 <= 0.4
          },
        ],
      }),
      1.0
    );
    expect(res2.hasEngagements).toBe(false);
  });

  it('creates an engagement on mutual fire within ENGAGEMENT_MUTUAL_RANGE and ignores beyond range', () => {
    const tracker = new SpectatorEngagementTracker();
    const a1 = makeShip('alpha_1', 'alpha', 0, 0, 0);
    const b1 = makeShip('omega_1', 'omega', 3400, 0, 0);
    const b2 = makeShip('omega_2', 'omega', 4200, 0, 0);

    const res = tracker.update(
      makeSnapshot([a1, b1, b2], {
        events: [
          { type: 'laser_fired', shipId: 'alpha_1', pos: a1.pos },
          { type: 'laser_fired', shipId: 'omega_1', pos: b1.pos },
          { type: 'laser_fired', shipId: 'omega_2', pos: b2.pos },
        ],
      }),
      5.0
    );

    expect(res.pairs).toEqual([['alpha_1', 'omega_1']]);
    expect(res.activeShipIds.has('omega_2')).toBe(false);
  });

  it('maintains engagement across the 3.5s hold window without flickering and expires after 3.5s', () => {
    const tracker = new SpectatorEngagementTracker();
    const a1 = makeShip('alpha_1', 'alpha', 0, 0, 0);
    const b1 = makeShip('omega_1', 'omega', 5000, 0, 0);

    // Engage at t = 10.0
    const r0 = tracker.update(
      makeSnapshot([a1, b1], {
        events: [{ type: 'torpedo_launched', shipId: 'alpha_1', targetId: 'omega_1', pos: a1.pos }],
      }),
      10.0
    );
    expect(r0.hasEngagements).toBe(true);

    // Idle at t = 12.0 (+2.0s)
    const r1 = tracker.update(makeSnapshot([a1, b1]), 12.0);
    expect(r1.hasEngagements).toBe(true);
    expect(r1.pairs).toEqual([['alpha_1', 'omega_1']]);

    // Idle right at boundary t = 13.5 (+3.5s) -> still active
    const r2 = tracker.update(makeSnapshot([a1, b1]), 13.5);
    expect(r2.hasEngagements).toBe(true);

    // Idle past boundary t = 13.51 (+3.51s) -> expired
    const r3 = tracker.update(makeSnapshot([a1, b1]), 13.51);
    expect(r3.hasEngagements).toBe(false);
    expect(r3.activeShipIds.size).toBe(0);
    expect(r3.pairs).toEqual([]);
    expect(r3.clusters).toEqual([]);
  });

  it('supports custom holdSec, mutualRange, and projRange options', () => {
    const tracker = new SpectatorEngagementTracker({
      holdSec: 1.0,
      mutualRange: 1000,
      projRange: 500,
    });
    const a1 = makeShip('alpha_1', 'alpha', 0, 0, 0);
    const b1 = makeShip('omega_1', 'omega', 1200, 0, 0);

    // Mutual fire at 1200m > custom mutualRange 1000m -> no edge
    const r0 = tracker.update(
      makeSnapshot([a1, b1], {
        events: [
          { type: 'laser_fired', shipId: 'alpha_1', pos: a1.pos },
          { type: 'laser_fired', shipId: 'omega_1', pos: b1.pos },
        ],
      }),
      1.0
    );
    expect(r0.hasEngagements).toBe(false);

    // Direct hit activates, then expires after custom 1.0s holdSec
    tracker.update(
      makeSnapshot([a1, b1], {
        events: [{ type: 'laser_hit', targetId: 'omega_1', attackerId: 'alpha_1', pos: b1.pos }],
      }),
      2.0
    );
    expect(tracker.update(makeSnapshot([a1, b1]), 2.8).hasEngagements).toBe(true);
    expect(tracker.update(makeSnapshot([a1, b1]), 3.05).hasEngagements).toBe(false);
  });

  it('produces distinct sorted clusters for split 2v2 duels and merges when linked', () => {
    const tracker = new SpectatorEngagementTracker();
    const a1 = makeShip('alpha_1', 'alpha', -2000, 0, 0);
    const b1 = makeShip('omega_1', 'omega', -1000, 0, 0);
    const a2 = makeShip('alpha_2', 'alpha', 4000, 3000, 0);
    const b2 = makeShip('omega_2', 'omega', 5000, 3000, 0);

    const res = tracker.update(
      makeSnapshot([a1, b1, a2, b2], {
        events: [
          { type: 'torpedo_launched', shipId: 'alpha_2', targetId: 'omega_2', pos: a2.pos },
          { type: 'torpedo_launched', shipId: 'omega_1', targetId: 'alpha_1', pos: b1.pos },
        ],
      }),
      5.0
    );

    expect(res.hasEngagements).toBe(true);
    expect(Array.from(res.activeShipIds).sort()).toEqual(['alpha_1', 'alpha_2', 'omega_1', 'omega_2']);
    expect(res.pairs).toEqual([
      ['alpha_1', 'omega_1'],
      ['alpha_2', 'omega_2'],
    ]);
    expect(res.clusters).toEqual([
      ['alpha_1', 'omega_1'],
      ['alpha_2', 'omega_2'],
    ]);

    // Now omega_1 shoots alpha_2 -> merges into one 4-ship connected component
    const merged = tracker.update(
      makeSnapshot([a1, b1, a2, b2], {
        events: [{ type: 'railgun_hit', targetId: 'alpha_2', attackerId: 'omega_1', pos: a2.pos }],
      }),
      6.0
    );
    expect(merged.clusters).toEqual([['alpha_1', 'alpha_2', 'omega_1', 'omega_2']]);
  });

  it('prunes destroyed ships immediately even inside the hold window', () => {
    const tracker = new SpectatorEngagementTracker();
    const a1 = makeShip('alpha_1', 'alpha', 0, 0, 0);
    const b1 = makeShip('omega_1', 'omega', 1000, 0, 0);
    const b2 = makeShip('omega_2', 'omega', 1500, 0, 0);

    tracker.update(
      makeSnapshot([a1, b1, b2], {
        events: [
          { type: 'torpedo_launched', shipId: 'alpha_1', targetId: 'omega_1', pos: a1.pos },
          { type: 'torpedo_launched', shipId: 'alpha_1', targetId: 'omega_2', pos: a1.pos },
        ],
      }),
      1.0
    );

    // omega_1 is destroyed (destroyed: true), omega_2 has hullHp: 0
    const afterKill1 = tracker.update(
      makeSnapshot([
        a1,
        makeShip('omega_1', 'omega', 1000, 0, 0, { destroyed: true }),
        b2,
      ]),
      1.5
    );
    expect(afterKill1.pairs).toEqual([['alpha_1', 'omega_2']]);
    expect(afterKill1.activeShipIds.has('omega_1')).toBe(false);

    const afterKill2 = tracker.update(
      makeSnapshot([
        a1,
        makeShip('omega_1', 'omega', 1000, 0, 0, { destroyed: true }),
        makeShip('omega_2', 'omega', 1500, 0, 0, { hullHp: 0 }),
      ]),
      2.0
    );
    expect(afterKill2.hasEngagements).toBe(false);
    expect(afterKill2.pairs).toEqual([]);
    expect(afterKill2.clusters).toEqual([]);
  });

  it('reset() clears all engagement edges and recent fire timestamps', () => {
    const tracker = new SpectatorEngagementTracker();
    const a1 = makeShip('alpha_1', 'alpha', 0, 0, 0);
    const b1 = makeShip('omega_1', 'omega', 1000, 0, 0);

    // Fire & engage at t = 10
    const r0 = tracker.update(
      makeSnapshot([a1, b1], {
        events: [
          { type: 'laser_fired', shipId: 'alpha_1', targetId: 'omega_1', pos: a1.pos },
        ],
      }),
      10.0
    );
    expect(r0.hasEngagements).toBe(true);

    tracker.reset();

    // Subsequent idle update at t = 10.5 has no edges
    const r1 = tracker.update(makeSnapshot([a1, b1]), 10.5);
    expect(r1.hasEngagements).toBe(false);
    expect(r1.activeShipIds.size).toBe(0);

    // Also verify _lastFireAt was cleared: omega_1 firing alone within mutualRange does not trigger mutual fire
    const r2 = tracker.update(
      makeSnapshot([a1, b1], {
        events: [{ type: 'laser_fired', shipId: 'omega_1', pos: b1.pos }],
      }),
      10.6
    );
    expect(r2.hasEngagements).toBe(false);
  });
});
