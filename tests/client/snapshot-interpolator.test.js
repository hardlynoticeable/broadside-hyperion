import { describe, it, expect } from 'vitest';
import { SnapshotInterpolator, lerpAngle, TICK_MS } from '../../public/js/snapshot-interpolator.js';

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}

function ship(x, over = {}) {
  return {
    id: 'alpha',
    team: 'alpha',
    pos: { x, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    angle: 0,
    pitch: 0,
    rollAngle: 0,
    omega: 0,
    pitchOmega: 0,
    rollOmega: 0,
    hyperspace: { state: 'ready' },
    wormhole: { state: 'idle', transitCount: 0 },
    destroyed: false,
    ...over,
  };
}

function snap(tick, shipOver = {}, extra = {}) {
  return deepFreeze({
    tick,
    state: 'playing',
    events: [{ type: 'x' }],
    players: [{ id: 'p1' }],
    ships: { alpha: ship(tick, shipOver), omega: ship(500, { id: 'omega', team: 'omega' }) },
    projectiles: [],
    sector: { asteroids: [{ id: 'a1' }], asteroidFragments: [], dynamicDebrisChunks: [], debrisChunks: [] },
    ...extra,
  });
}

// Arrival exactly on the server timeline, so baseOffset = 0 and delay = 40 ms on first apply.
const at = (tick) => tick * TICK_MS;
const renderAt = (tick, delay = 40) => at(tick) + delay;

function make(ticks, fn = snap, opts) {
  const ip = new SnapshotInterpolator(opts);
  for (const t of ticks) ip.push(fn(t), t, at(t));
  return ip;
}

describe('lerpAngle', () => {
  it('takes the shortest arc', () => {
    const v = lerpAngle(3.1, -3.1, 0.5);
    expect(Math.abs(Math.cos(v) + 1)).toBeLessThan(1e-3);
    expect(lerpAngle(0, 1, 0.25)).toBeCloseTo(0.25, 10);
  });
});

describe('SnapshotInterpolator', () => {
  it('1. interpolates halfway between bracketing samples', () => {
    const ip = make([10, 12], (t) => snap(t, { angle: t === 10 ? 0 : 1, pitch: t === 10 ? 0 : 0.2 }));
    const out = ip.apply(undefined, renderAt(11));
    expect(out.ships.alpha.pos.x).toBeCloseTo(11, 6);
    expect(out.ships.alpha.angle).toBeCloseTo(0.5, 6);
    expect(out.ships.alpha.pitch).toBeCloseTo(0.1, 6);
  });

  it('2. uses shortest arc for angle, rollAngle and turret yaw', () => {
    const mk = (t) => snap(t, {
      angle: t === 10 ? 3.1 : -3.1,
      rollAngle: t === 10 ? -3.0 : 3.0,
      weapons: { turrets: [{ id: 'laser_f1', yaw: t === 10 ? 3.1 : -3.1, elev: t === 10 ? 0 : 0.4 }] },
    });
    const ip = make([10, 12], mk);
    const s = ip.apply(undefined, renderAt(11)).ships.alpha;
    expect(Math.abs(Math.cos(s.angle) + 1)).toBeLessThan(1e-3);
    expect(Math.abs(Math.cos(s.rollAngle) + 1)).toBeLessThan(1e-3);
    expect(Math.abs(Math.cos(s.weapons.turrets[0].yaw) + 1)).toBeLessThan(1e-3);
    expect(s.weapons.turrets[0].elev).toBeCloseTo(0.2, 6);
  });

  it('3. smooths jittered arrivals at constant velocity', () => {
    const ip = new SnapshotInterpolator();
    const jit = [0, 17, 0, 13, 3];
    const pushes = [];
    for (let k = 0; k < 120; k++) {
      const tick = k * 2;
      pushes.push({ tick, arrival: tick * TICK_MS + jit[k % 5] });
    }
    pushes.sort((a, b) => a.arrival - b.arrival);
    const mk = (tick) => snap(tick, { pos: { x: 120 * tick * TICK_MS / 1000, y: 0, z: 0 }, vel: { x: 120, y: 0, z: 0 } });
    let pi = 0;
    const xs = [];
    for (let i = 0; i < 200; i++) {
      const now = 100 + i * (1000 / 60);
      while (pi < pushes.length && pushes[pi].arrival + 100 <= now) {
        ip.push(mk(pushes[pi].tick), pushes[pi].tick, pushes[pi].arrival + 100);
        pi++;
      }
      const out = ip.apply(undefined, now);
      if (i >= 60) xs.push(out.ships.alpha.pos.x);
    }
    const steps = [];
    for (let i = 1; i < xs.length; i++) steps.push(xs[i] - xs[i - 1]);
    const mean = steps.reduce((a, b) => a + b, 0) / steps.length;
    for (const s of steps) {
      expect(s).toBeGreaterThan(0);
      expect(Math.abs(s - mean)).toBeLessThan(mean * 0.35);
    }
  });

  it('4. extrapolates up to the cap, then holds; not when not playing', () => {
    const mk = (t) => snap(t, {
      pos: { x: t, y: 0, z: 0 }, vel: { x: 60, y: 0, z: 0 }, angle: 0, omega: 1,
    });
    const ip = make([10, 12], mk);
    const base = ip.apply(undefined, renderAt(12));
    expect(base.ships.alpha.pos.x).toBeCloseTo(12, 6);
    const e50 = ip.apply(undefined, renderAt(12) + 50).ships.alpha;
    expect(e50.pos.x).toBeCloseTo(12 + 60 * 0.05, 6);
    expect(e50.angle).toBeCloseTo(0.05, 6);
    const e100 = ip.apply(undefined, renderAt(12) + 100).ships.alpha;
    const e300 = ip.apply(undefined, renderAt(12) + 300).ships.alpha;
    expect(e100.pos.x).toBeCloseTo(12 + 6, 6);
    expect(e300.pos.x).toBeCloseTo(12 + 6, 6);

    const ip2 = make([10, 12], (t) => snap(t, { vel: { x: 60, y: 0, z: 0 } }, { state: 'gameover' }), { requirePlaying: false });
    const held = ip2.apply(undefined, renderAt(12) + 80);
    expect(held.ships.alpha.pos.x).toBeCloseTo(12, 6);
  });

  it('4b. clamps extrapolated pitch to 80 degrees', () => {
    const mk = (t) => snap(t, { pitch: 1.39, pitchOmega: 3 });
    const ip = make([10, 12], mk);
    const s = ip.apply(undefined, renderAt(12) + 100).ships.alpha;
    expect(s.pitch).toBeCloseTo((80 * Math.PI) / 180, 6);
  });

  it('5. snaps on teleports and state changes', () => {
    const jump = make([10, 12], (t) => snap(t, { pos: { x: t === 10 ? 0 : 3000, y: 0, z: 0 }, vel: { x: 100, y: 0, z: 0 } }));
    expect(jump.apply(undefined, renderAt(11)).ships.alpha.pos.x).toBe(3000);

    const hyper = make([10, 12], (t) => snap(t, {
      pos: { x: t === 10 ? 0 : 10, y: 0, z: 0 },
      hyperspace: { state: t === 10 ? 'ready' : 'jumping' },
    }));
    expect(hyper.apply(undefined, renderAt(11)).ships.alpha.pos.x).toBe(10);

    const worm = make([10, 12], (t) => snap(t, {
      pos: { x: t === 10 ? 0 : 10, y: 0, z: 0 },
      wormhole: { state: 'idle', transitCount: t === 10 ? 0 : 1 },
    }));
    expect(worm.apply(undefined, renderAt(11)).ships.alpha.pos.x).toBe(10);

    const dead = make([10, 12], (t) => snap(t, { pos: { x: t === 10 ? 0 : 10, y: 0, z: 0 }, destroyed: t === 12 }));
    expect(dead.apply(undefined, renderAt(11)).ships.alpha.pos.x).toBe(10);
  });

  it('6. resets on tick going backwards; lobby passes through the base', () => {
    const ip = make([100, 102]);
    ip.push(snap(0), 0, at(102) + 5);
    const out = ip.apply(undefined, at(102) + 5 + 100);
    expect(out.ships.alpha.pos.x).toBe(0);
    expect(ip.samples.length).toBe(1);

    const lobbySnap = snap(5, {}, { state: 'lobby' });
    const lob = new SnapshotInterpolator();
    lob.push(lobbySnap, 5, at(5));
    expect(lob.apply(lobbySnap, at(5) + 50)).toBe(lobbySnap);
    ip.reset();
    expect(ip.samples.length).toBe(0);
    expect(ip.apply(lobbySnap, 0)).toBe(lobbySnap);
  });

  it('7. handles new/gone projectiles and lerps fragments, rock bits and debris by id', () => {
    const mk = (t) => {
      const late = t === 12;
      return snap(t, {}, {
        projectiles: [
          { id: 'p-both', pos: { x: late ? 20 : 0, y: 0, z: 0 }, vel: { x: 600, y: 0, z: 0 } },
          ...(late ? [{ id: 'p-new', pos: { x: 500, y: 0, z: 0 }, vel: { x: 600, y: 0, z: 0 } }] : [{ id: 'p-gone', pos: { x: 9, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 } }]),
        ],
        sector: {
          asteroids: [{ id: 'a1' }],
          asteroidFragments: [{ id: 'f1', pos: { x: late ? 20 : 0, y: 0, z: 0 } }],
          dynamicDebrisChunks: [{ id: 'r1', kind: 'rock', pos: { x: late ? 10 : 0, y: 0, z: 0 }, angle: late ? -3.1 : 3.1 }],
          debrisChunks: [{ id: 'd1', pos: { x: late ? 8 : 0, y: 4, z: 0 } }],
        },
      });
    };
    const ip = make([10, 12], mk);
    const out = ip.apply(undefined, renderAt(11));
    const byId = Object.fromEntries(out.projectiles.map((p) => [p.id, p]));
    expect(byId['p-both'].pos.x).toBeCloseTo(10, 6);
    expect(byId['p-gone']).toBeUndefined();
    // back-extrapolated by 1 tick = 16.67 ms at 600 m/s = 10 m
    expect(byId['p-new'].pos.x).toBeCloseTo(500 - 600 * (TICK_MS / 1000), 6);
    expect(out.sector.asteroidFragments[0].pos.x).toBeCloseTo(10, 6);
    expect(out.sector.dynamicDebrisChunks[0].pos.x).toBeCloseTo(5, 6);
    expect(Math.abs(Math.cos(out.sector.dynamicDebrisChunks[0].angle) + 1)).toBeLessThan(1e-3);
    expect(out.sector.debrisChunks[0].pos.x).toBeCloseTo(4, 6);
    expect(out.sector.debrisChunks[0].pos.y).toBeCloseTo(4, 6);
  });

  it('8. passes non-kinematic data through by reference and never mutates inputs', () => {
    const s10 = snap(10);
    const s12 = snap(12);
    const ip = new SnapshotInterpolator();
    ip.push(s10, 10, at(10));
    ip.push(s12, 12, at(12));
    const out = ip.apply(s12, renderAt(11));
    expect(out).not.toBe(s12);
    expect(out.events).toBe(s12.events);
    expect(out.players).toBe(s12.players);
    expect(out.state).toBe('playing');
    expect(out.sector).not.toBe(s12.sector);
    expect(out.sector.asteroids).toBe(s12.sector.asteroids);
    expect(out.ships.omega.pos.x).toBe(500);
    expect(s12.ships.alpha.pos.x).toBe(12);
    expect(Object.isFrozen(s12.ships.alpha.pos)).toBe(true);
  });

  it('9. adapts the render delay with a rate limit', () => {
    const ip = new SnapshotInterpolator();
    let now = 0;
    let tick = 0;
    let arrivalNext = 0;
    let prevDelay = null;
    let prevNow = null;
    let maxJump = 0;
    const step = () => {
      now += 1000 / 60;
      while (arrivalNext <= now) {
        ip.push(snap(tick), tick, arrivalNext);
        tick += 2;
        arrivalNext = tick * TICK_MS + (tick === 100 ? 120 : 0);
      }
      ip.apply(undefined, now);
      if (prevDelay !== null) {
        maxJump = Math.max(maxJump, (ip.delay - prevDelay) / (now - prevNow));
      }
      prevDelay = ip.delay;
      prevNow = now;
    };
    for (let i = 0; i < 90; i++) step();
    expect(ip.delay).toBeGreaterThanOrEqual(40);
    expect(ip.delay).toBeLessThan(45);
    const before = ip.delay;
    for (let i = 0; i < 120; i++) step();
    expect(ip.delay).toBeGreaterThan(before + 10);
    expect(ip.delay).toBeLessThanOrEqual(150);
    expect(Math.abs(maxJump)).toBeLessThanOrEqual(0.05 + 1e-9);
  });

  describe('clock rebase after server stall', () => {
    const mkMoving = (tick) => snap(tick, { pos: { x: 120 * tick * TICK_MS / 1000, y: 0, z: 0 }, vel: { x: 120, y: 0, z: 0 } });

    it('a. recovers from a 300 ms stall within about a second', () => {
      const ip = new SnapshotInterpolator();
      const jit = [0, 10, 0, 6, 3];
      const pushes = [];
      for (let k = 0; k < 150; k++) {
        const tick = k * 2;
        // after k = 30 the server stalled 300 ms: tick time falls behind wall clock permanently
        const stall = k >= 30 ? 300 : 0;
        pushes.push({ tick, arrival: tick * TICK_MS + jit[k % 5] + stall });
      }
      let pi = 0;
      const rows = [];
      for (let i = 0; i < 280; i++) {
        const now = i * (1000 / 60);
        while (pi < pushes.length && pushes[pi].arrival <= now) {
          ip.push(mkMoving(pushes[pi].tick), pushes[pi].tick, pushes[pi].arrival);
          pi++;
        }
        const out = ip.apply(undefined, now);
        rows.push({ now, x: out.ships.alpha.pos.x, newest: ip.samples.length ? ip.samples[ip.samples.length - 1] : null });
      }
      expect(ip.rebaseCount).toBeGreaterThanOrEqual(1);
      // stall resumes at ~ (60 ticks * TICK_MS + 300) ms; look at frames 1.2 s after that
      const resume = 60 * TICK_MS + 300;
      const late = rows.filter((r) => r.now >= resume + 1200 && r.now < resume + 2400);
      expect(late.length).toBeGreaterThan(30);
      for (let i = 1; i < late.length; i++) {
        expect(late[i].x - late[i - 1].x).toBeGreaterThan(0.5);
      }
      for (const r of late) {
        expect(r.x).toBeLessThanOrEqual(r.newest.snap.ships.alpha.pos.x + 1e-6);
      }
      // render time stays inside the buffer
      const last = late[late.length - 1];
      const renderT = last.now - ip.baseOffset - ip.delay;
      expect(renderT).toBeLessThanOrEqual(ip.samples[ip.samples.length - 1].time);
      expect(renderT).toBeGreaterThanOrEqual(ip.samples[0].time);
    });

    it('b. ordinary jitter never triggers a rebase', () => {
      const ip = new SnapshotInterpolator();
      const gaps = [16, 50, 33, 20, 47];
      let arrival = 0;
      let tick = 0;
      for (let k = 0; k < 330; k++) {
        ip.push(mkMoving(tick), tick, arrival);
        tick += 2;
        // keep long-run average equal to 2 ticks so offset only jitters
        arrival += gaps[k % 5] * (2 * TICK_MS * 5) / 166;
      }
      expect(ip.rebaseCount).toBe(0);
    });
  });

  it('9. interpolates ship.weapons.pdcs yaw (shortest arc) and elev linearly by id', () => {
    const mk = (t) => snap(t, {
      weapons: {
        pdcs: [
          { id: 'pdc_dorsal_aft', yaw: t === 10 ? 3.1 : -3.1, elev: t === 10 ? 0.1 : 0.5, inArc: true },
          { id: 'pdc_port_mid', yaw: t === 10 ? 0 : 1.0, elev: t === 10 ? 0.2 : 0.8, inArc: t === 12 },
        ],
      },
    });
    const ip = make([10, 12], mk);
    const out = ip.apply(undefined, renderAt(11));
    const pdcs = out.ships.alpha.weapons.pdcs;
    expect(pdcs).toHaveLength(2);
    expect(Math.abs(Math.cos(pdcs[0].yaw) + 1)).toBeLessThan(1e-3);
    expect(pdcs[0].elev).toBeCloseTo(0.3, 6);
    expect(pdcs[1].yaw).toBeCloseTo(0.5, 6);
    expect(pdcs[1].elev).toBeCloseTo(0.5, 6);
    expect(pdcs[1].inArc).toBe(true);
  });
});
