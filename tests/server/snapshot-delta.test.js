import { describe, it, expect } from 'vitest';
import { GameRoom } from '../../src/server/game-room.js';
import { createSnapshotDeltaEncoder, DEFAULT_TRACKED_PATHS, markWireImmutable } from '../../src/server/snapshot-delta.js';
import { SnapshotDeltaDecoder } from '../../public/js/snapshot-delta.js';

const DT = 1 / 60;

function makeRoom(seed = 4242) {
  const room = new GameRoom({ id: 'delta_room', seed });
  room.startMatch(seed);
  return room;
}

function railgunAt(room, pos) {
  room.projectiles.push({
    id: `p_${room.projectiles.length}_${Math.random()}`,
    type: 'railgun',
    shooterId: 'alpha',
    pos: { x: pos.x, y: pos.y, z: pos.z || 0 },
    vel: { x: 0, y: 0, z: 0 },
    damage: 250,
    radius: 6,
    lifetime: 5,
  });
}

const clone = (o) => JSON.parse(JSON.stringify(o));

describe('snapshot delta encoder/decoder', () => {
  it('(a) round trips a long AI match with injected changes and a restart; (f) measures size', () => {
    const room = makeRoom();
    room.addPlayer('eng', 'Eng', { team: 'alpha', station: 'engineer' });
    const encoder = createSnapshotDeltaEncoder();
    const decoder = new SnapshotDeltaDecoder();
    let broadcasts = 0;
    let nulls = 0;
    let deltaBytes = 0;
    let deltaCount = 0;
    let fullBytes = 0;
    let rotated = false;
    let boosted = false;
    let shattered = false;
    let restarted = false;

    const total = 1600;
    for (let t = 1; t <= total; t++) {
      if (t === 300) {
        rotated = room.handleClientMessage('eng', { action: 'rotate_tile', row: 4, col: 2 }) !== false;
      }
      if (t === 450) {
        boosted = room.handleClientMessage('eng', { action: 'toggle_boost', subsystemKey: 'main_drive' }) !== false;
      }
      if (t === 600) {
        railgunAt(room, room.sector.asteroids[0].pos);
        shattered = true;
      }
      if (t === 1200) {
        room.restartMatch(777);
        if (room.state !== 'playing') room.startMatch(777);
        restarted = true;
      }
      room.step(DT);
      if (t % 2 !== 0) continue;

      const snap = room.getSnapshot();
      // Deep-compare around every injected change and on every 10th broadcast (the decoder
      // is a stateful chain, so any divergence persists and is caught by a later compare).
      const nearInjection = [300, 450, 600, 1200].some((x) => t >= x && t < x + 40);
      const compare = nearInjection || (t / 2) % 10 === 0;
      const original = compare ? clone(snap) : null;
      const enc = encoder.encode(snap);
      const msg = JSON.parse(enc.deltaJson);
      const decoded = decoder.apply(msg);
      broadcasts++;
      if (decoded === null) {
        nulls++;
        continue;
      }
      if (compare) expect(decoded).toEqual(original);
      if (enc.baseSeq !== null && t > 700 && t < 1150) {
        deltaBytes += enc.deltaJson.length;
        deltaCount++;
        fullBytes += enc.getFullJson().length;
      }
    }
    expect(nulls).toBe(0);
    expect(broadcasts).toBeGreaterThan(750);
    expect(rotated && boosted).toBe(true);
    expect(shattered && restarted).toBe(true);
    const avgDelta = deltaBytes / deltaCount;
    console.log(`snapshot-delta: avg delta ${Math.round(avgDelta)} bytes, avg full ${Math.round(fullBytes / deltaCount)} bytes (${deltaCount} samples)`);
    expect(avgDelta).toBeLessThanOrEqual(45000);
  }, 60000);

  it('(b) first encode and post-reset encode are full', () => {
    const room = makeRoom();
    const encoder = createSnapshotDeltaEncoder();
    const a = encoder.encode(room.getSnapshot());
    expect(a.seq).toBe(1);
    expect(a.baseSeq).toBeNull();
    const aMsg = JSON.parse(a.deltaJson);
    expect(aMsg.unchanged).toBeUndefined();
    expect(aMsg.baseSeq).toBeUndefined();
    expect(a.deltaJson).toBe(a.getFullJson());
    const b = encoder.encode(room.getSnapshot());
    expect(b.seq).toBe(2);
    expect(b.baseSeq).toBe(1);
    expect(JSON.parse(b.deltaJson).unchanged.length).toBeGreaterThan(0);
    encoder.reset();
    const c = encoder.encode(room.getSnapshot());
    expect(c.seq).toBe(1);
    expect(c.baseSeq).toBeNull();
    expect(JSON.parse(c.deltaJson).unchanged).toBeUndefined();
  });

  it('(c) unchanged paths are omitted and listed', () => {
    const room = new GameRoom({ id: 'delta_c', seed: 4242, aiEnabled: false });
    room.startMatch(4242);
    const encoder = createSnapshotDeltaEncoder();
    encoder.encode(room.getSnapshot());
    room.step(DT);
    const d = JSON.parse(encoder.encode(room.getSnapshot()).deltaJson);
    expect(d.unchanged).toContain('ships.alpha.grid');
    expect(d.unchanged).toContain('sector.gravityWells');
    expect(d.unchanged).toContain('drydock');
    expect(d.snapshot.ships.alpha.grid).toBeUndefined();
    expect(d.snapshot.sector.gravityWells).toBeUndefined();
    expect(d.snapshot.ships.alpha.hullHp).toBeDefined();
    expect(d.snapshot.tick).toBeDefined();
    expect(DEFAULT_TRACKED_PATHS).toContain('sector.*');
  });

  it('(d) decoder returns null on baseSeq mismatch and after acceptWelcome, then recovers on a full', () => {
    const room = makeRoom();
    const encoder = createSnapshotDeltaEncoder();
    const decoder = new SnapshotDeltaDecoder();
    const m1 = JSON.parse(encoder.encode(room.getSnapshot()).deltaJson);
    const m2 = JSON.parse(encoder.encode(room.getSnapshot()).deltaJson);
    const e3 = encoder.encode(room.getSnapshot());
    const m3 = JSON.parse(e3.deltaJson);

    expect(decoder.apply(m2)).toBeNull(); // no base yet
    expect(decoder.apply(m1)).not.toBeNull();
    expect(decoder.apply(m3)).toBeNull(); // skipped m2: baseSeq mismatch
    expect(decoder.lastSeq).toBe(1); // state unchanged
    expect(decoder.apply(m2)).not.toBeNull();
    expect(decoder.apply(m3)).not.toBeNull();

    decoder.acceptWelcome(room.getSnapshot({ drainEvents: false }));
    const e4 = encoder.encode(room.getSnapshot());
    expect(decoder.apply(JSON.parse(e4.deltaJson))).toBeNull();
    const full = JSON.parse(e4.getFullJson());
    const out = decoder.apply(full);
    expect(out).toEqual(clone(full.snapshot));
    const e5 = encoder.encode(room.getSnapshot());
    expect(decoder.apply(JSON.parse(e5.deltaJson))).not.toBeNull();
  });

  it('(e) encode does not mutate the input snapshot', () => {
    const room = makeRoom();
    const encoder = createSnapshotDeltaEncoder();
    encoder.encode(room.getSnapshot());
    const snap = room.getSnapshot();
    const before = JSON.stringify(snap);
    const keysBefore = Object.keys(snap.ships.alpha);
    const enc = encoder.encode(snap);
    enc.getFullJson();
    expect(JSON.stringify(snap)).toBe(before);
    expect(Object.keys(snap.ships.alpha)).toEqual(keysBefore);
    expect(snap.ships.alpha.grid).toBeDefined();
  });

  it('paths with a missing parent or undefined value are never listed as unchanged', () => {
    const encoder = createSnapshotDeltaEncoder({ trackedPaths: ['a.b', 'x', 'sector.*'] });
    encoder.encode({ a: { b: 1 }, x: 1, sector: { s: 1 } });
    const e = encoder.encode({ a: null, x: undefined, sector: {} });
    expect(JSON.parse(e.deltaJson).unchanged).toEqual([]);
    // stored strings were cleared, so a reappearing value counts as changed
    const f = encoder.encode({ a: { b: 1 }, x: 1, sector: { s: 1 } });
    expect(JSON.parse(f.deltaJson).unchanged).toEqual([]);
  });

  it('(g) getSnapshot({ drainEvents: false }) leaves events for the next default call', () => {
    const room = makeRoom();
    room.recentEventsBuffer = [{ type: 'test_event', n: 1 }];
    const peek = room.getSnapshot({ drainEvents: false });
    expect(peek.events).toEqual([{ type: 'test_event', n: 1 }]);
    expect(room.recentEventsBuffer.length).toBe(1);
    const drained = room.getSnapshot();
    expect(drained.events).toEqual([{ type: 'test_event', n: 1 }]);
    expect(room.recentEventsBuffer.length).toBe(0);
  });

  it('(h) sector.debrisChunks has no ids that are in dynamicDebrisChunks', () => {
    const room = makeRoom();
    railgunAt(room, room.sector.asteroids[0].pos);
    room.step(DT);
    room.step(DT);
    const snap = room.getSnapshot();
    expect(snap.sector.dynamicDebrisChunks.length).toBeGreaterThan(0);
    const dyn = new Set(snap.sector.dynamicDebrisChunks.map((c) => c.id));
    expect(snap.sector.debrisChunks.length).toBeGreaterThan(0);
    for (const c of snap.sector.debrisChunks) expect(dyn.has(c.id)).toBe(false);
  });
});

describe('encoder identity short-circuit (markWireImmutable)', () => {
  const makeCounted = () => {
    const o = { calls: 0, data: { a: 1 } };
    Object.defineProperty(o, 'toJSON', {
      enumerable: false,
      value() {
        o.calls += 1;
        return { data: o.data };
      },
    });
    return o;
  };

  it('does not re-stringify a marked object seen by reference again, and reports it unchanged', () => {
    const enc = createSnapshotDeltaEncoder({ trackedPaths: ['obj'] });
    const marked = markWireImmutable(makeCounted());
    const first = enc.encode({ tick: 1, obj: marked });
    expect(first.baseSeq).toBeNull();
    const afterFirst = marked.calls; // loop stringify + full-message stringify
    expect(afterFirst).toBe(2);
    const second = enc.encode({ tick: 2, obj: marked });
    expect(marked.calls).toBe(afterFirst);
    const msg = JSON.parse(second.deltaJson);
    expect(msg.unchanged).toEqual(['obj']);
    expect(msg.snapshot.obj).toBeUndefined();
    expect(msg.snapshot.tick).toBe(2);
  });

  it('still detects a change when a new marked object replaces the old one', () => {
    const enc = createSnapshotDeltaEncoder({ trackedPaths: ['obj'] });
    enc.encode({ obj: markWireImmutable({ a: 1 }) });
    const msg = JSON.parse(enc.encode({ obj: markWireImmutable({ a: 2 }) }).deltaJson);
    expect(msg.unchanged).toEqual([]);
    expect(msg.snapshot.obj).toEqual({ a: 2 });
  });

  it('unmarked object mutated in place is not reported unchanged', () => {
    const enc = createSnapshotDeltaEncoder({ trackedPaths: ['obj'] });
    const obj = { a: 1 };
    enc.encode({ obj });
    obj.a = 2;
    const msg = JSON.parse(enc.encode({ obj }).deltaJson);
    expect(msg.unchanged).toEqual([]);
    expect(msg.snapshot.obj).toEqual({ a: 2 });
  });

  it('reset() clears identity state so the next encode is full', () => {
    const enc = createSnapshotDeltaEncoder({ trackedPaths: ['obj'] });
    const marked = markWireImmutable({ a: 1 });
    enc.encode({ obj: marked });
    expect(enc.encode({ obj: marked }).baseSeq).toBe(1);
    enc.reset();
    const after = enc.encode({ obj: marked });
    expect(after.baseSeq).toBeNull();
    expect(JSON.parse(after.deltaJson).snapshot.obj).toEqual({ a: 1 });
  });
});
