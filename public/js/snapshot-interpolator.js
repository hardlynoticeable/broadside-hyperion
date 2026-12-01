/**
 * Client snapshot interpolator (pure, no three import, no DOM, headless-safe).
 *
 * The server broadcasts ~30 Hz snapshots with uneven spacing (16-50 ms). Rendering the newest
 * snapshot directly makes ships, projectiles and debris hold for 2-5 frames and then jump. This
 * module buffers recent snapshots on the server `tick` timeline (1 tick = 1000/60 ms), renders a
 * short adaptive delay in the past and interpolates between the two samples that bracket the
 * render time (extrapolating briefly when a packet is late).
 *
 * Snapshots are READ-ONLY (the delta decoder shares unchanged values by reference across
 * snapshots), so nothing here mutates an input; every changed entity is a fresh object.
 *
 * Interpolated: ship pos/vel/angle/pitch/rollAngle (+ dreadnought turret yaw/elev by id),
 * projectiles, sector.asteroidFragments, sector.dynamicDebrisChunks, sector.debrisChunks.
 * Everything else (events, players, sector.asteroids, ...) is passed through by reference.
 */

export const TICK_MS = 1000 / 60;
const TWO_PI = Math.PI * 2;
const MAX_PITCH_RAD = (80 * Math.PI) / 180;
const DEFAULT_INTERVAL_MS = TICK_MS * 2;

/** Linear interpolation. */
export function lerp(a, b, t) {
  return a + (b - a) * t;
}

/** Interpolates angles (radians) along the shortest arc. */
export function lerpAngle(a, b, t) {
  let d = b - a;
  d = ((((d + Math.PI) % TWO_PI) + TWO_PI) % TWO_PI) - Math.PI;
  return a + d * t;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function nowMs() {
  return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
}

function lerpVec(a, b, t) {
  const out = { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) };
  if (a.z !== undefined || b.z !== undefined) out.z = lerp(a.z || 0, b.z || 0, t);
  return out;
}

function vecDist(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = (b.z || 0) - (a.z || 0);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function vecSpeed(v) {
  if (!v) return 0;
  return Math.sqrt((v.x || 0) ** 2 + (v.y || 0) ** 2 + ((v.z || 0) ** 2));
}

function advanceVec(p, v, sec) {
  const out = { x: p.x + (v.x || 0) * sec, y: p.y + (v.y || 0) * sec };
  if (p.z !== undefined || v.z !== undefined) out.z = (p.z || 0) + (v.z || 0) * sec;
  return out;
}

function lerpTurretList(listA, listB, t) {
  const byId = new Map();
  for (const x of listA) if (x && x.id !== undefined) byId.set(x.id, x);
  return listB.map((tu) => {
    const pa = tu ? byId.get(tu.id) : null;
    if (!pa || !isNum(pa.yaw) || !isNum(tu.yaw)) return tu;
    const nt = { ...tu, yaw: lerpAngle(pa.yaw, tu.yaw, t) };
    if (isNum(pa.elev) && isNum(tu.elev)) nt.elev = lerp(pa.elev, tu.elev, t);
    return nt;
  });
}

function validVec(v) {
  return Boolean(v) && isNum(v.x) && isNum(v.y);
}

function indexById(list) {
  const map = new Map();
  if (Array.isArray(list)) {
    for (const e of list) {
      if (e && e.id !== undefined && e.id !== null) map.set(e.id, e);
    }
  }
  return map;
}

function isIntangible(ship) {
  return ship?.hyperspace?.state === 'jumping' || ship?.wormhole?.state === 'transit';
}

function shipDiscontinuity(a, b, gapSec) {
  if (a.destroyed !== b.destroyed) return true;
  if ((a.hyperspace?.state) !== (b.hyperspace?.state)) return true;
  if ((a.wormhole?.state) !== (b.wormhole?.state)) return true;
  if ((a.wormhole?.transitCount) !== (b.wormhole?.transitCount)) return true;
  if (!validVec(a.pos) || !validVec(b.pos)) return true;
  const limit = Math.max(vecSpeed(a.vel), vecSpeed(b.vel)) * gapSec * 2 + 50;
  return vecDist(a.pos, b.pos) > limit;
}

function entityJump(pa, pb, va, vb, gapSec) {
  const limit = Math.max(vecSpeed(va), vecSpeed(vb)) * gapSec * 2 + 50;
  return vecDist(pa, pb) > limit;
}

export class SnapshotInterpolator {
  /**
   * @param {object} [options]
   * @param {number} [options.minDelayMs=40]
   * @param {number} [options.maxDelayMs=150]
   * @param {number} [options.maxExtrapolationMs=100]
   * @param {number} [options.maxSamples=32]
   * @param {boolean} [options.requirePlaying=true] pass through unless the newest snapshot state is 'playing'
   *   (the replay instance sets this to false)
   */
  constructor(options = {}) {
    this.minDelayMs = options.minDelayMs ?? 40;
    this.maxDelayMs = options.maxDelayMs ?? 150;
    this.maxExtrapolationMs = options.maxExtrapolationMs ?? 100;
    this.maxSamples = options.maxSamples ?? 32;
    this.requirePlaying = options.requirePlaying !== false;
    this.rebaseThresholdMs = options.rebaseThresholdMs ?? 25;
    this.rebaseWindow = options.rebaseWindow ?? 15;
    this.reset();
  }

  /** Forget all samples and clock estimates. */
  reset() {
    this.samples = [];
    this.baseOffset = null;
    this.lateMax = 0;
    this.avgIntervalMs = DEFAULT_INTERVAL_MS;
    this.delayMs = null;
    this._lastApplyMs = null;
    this._sinceRebase = 0;
    /** Number of clock-baseline rebases (server stall recovery). */
    this.rebaseCount = 0;
  }

  /** Current (rate limited) render delay in ms, or null before the first apply. */
  get delay() {
    return this.delayMs;
  }

  /** Delay the adaptive estimator would like to reach. */
  getTargetDelay() {
    return clamp(this.avgIntervalMs + this.lateMax + 5, this.minDelayMs, this.maxDelayMs);
  }

  /**
   * Adds a snapshot. Same tick as the newest replaces it; a lower tick resets the buffer first.
   * @param {object} snapshot
   * @param {number} [timelineTick] defaults to snapshot.tick
   * @param {number} [arrivalMs] defaults to performance.now()
   */
  push(snapshot, timelineTick, arrivalMs) {
    if (!snapshot) return;
    const tick = timelineTick !== undefined ? timelineTick : snapshot.tick;
    if (!isNum(tick)) return;
    const arrival = isNum(arrivalMs) ? arrivalMs : nowMs();
    const last = this.samples[this.samples.length - 1];
    if (last && tick < last.tick) this.reset();

    const sample = {
      tick,
      time: tick * TICK_MS,
      snap: snapshot,
      shipsById: snapshot.ships || {},
      projById: indexById(snapshot.projectiles),
      fragById: indexById(snapshot.sector?.asteroidFragments),
      dynById: indexById(snapshot.sector?.dynamicDebrisChunks),
      debrisById: indexById(snapshot.sector?.debrisChunks),
    };

    const prev = this.samples[this.samples.length - 1];
    if (prev && prev.tick === tick) {
      this.samples[this.samples.length - 1] = sample;
      return;
    }

    // Clock offset estimate: running minimum of (arrival - serverTime) with a slow upward creep.
    const offset = arrival - sample.time;
    if (this.baseOffset === null || offset < this.baseOffset) {
      this.baseOffset = offset;
    } else {
      this.baseOffset += Math.min(offset - this.baseOffset, 0.02);
    }
    const lateness = Math.max(0, offset - this.baseOffset);
    this.lateMax = Math.max(lateness, this.lateMax * 0.98);
    if (prev) {
      const gap = (tick - prev.tick) * TICK_MS;
      this.avgIntervalMs += (gap - this.avgIntervalMs) * 0.1;
    }

    sample.late = lateness;
    this.samples.push(sample);
    if (this.samples.length > this.maxSamples) this.samples.shift();

    // Server stall recovery: after a stall the server's tick clock stays permanently behind wall
    // clock, so every packet is "late" by the stall length. Pure jitter cannot keep all of the last
    // K packets late, so a large minimum lateness means the baseline moved: rebase onto it.
    this._sinceRebase++;
    const k = this.rebaseWindow;
    if (this._sinceRebase >= k && this.samples.length >= k) {
      let minLate = Infinity;
      for (let i = this.samples.length - k; i < this.samples.length; i++) {
        if (this.samples[i].late < minLate) minLate = this.samples[i].late;
      }
      if (minLate > this.rebaseThresholdMs) {
        this.baseOffset += minLate;
        for (const smp of this.samples) smp.late = Math.max(0, smp.late - minLate);
        this.lateMax = Math.max(0, this.lateMax - minLate);
        this._sinceRebase = 0;
        this.rebaseCount++;
      }
    }
  }

  /**
   * Returns `base` (default: newest pushed snapshot) with kinematic data interpolated to `nowMs`.
   * Returns `base` itself when there is nothing to interpolate or the pass-through rule applies.
   * @param {object} [base]
   * @param {number} [now]
   */
  apply(base, now) {
    const n = this.samples.length;
    if (n === 0) return base;
    const newest = this.samples[n - 1];
    if (!base) base = newest.snap;
    if (this.requirePlaying && newest.snap.state !== 'playing') return base;

    const nowT = isNum(now) ? now : nowMs();

    // Adaptive delay with a 5%-of-elapsed rate limit
    const target = this.getTargetDelay();
    if (this.delayMs === null || this._lastApplyMs === null) {
      this.delayMs = target;
    } else {
      const elapsed = Math.max(0, nowT - this._lastApplyMs);
      const maxStep = elapsed * 0.05;
      this.delayMs += clamp(target - this.delayMs, -maxStep, maxStep);
    }
    this._lastApplyMs = nowT;

    const renderT = nowT - this.baseOffset - this.delayMs;
    const first = this.samples[0];

    let a = null;
    let b;
    let t = 1;
    let extraSec = 0;
    if (renderT >= newest.time) {
      b = newest;
      if (newest.snap.state === 'playing') {
        extraSec = Math.min(renderT - newest.time, this.maxExtrapolationMs) / 1000;
      }
    } else if (renderT <= first.time) {
      b = first;
    } else {
      let i = n - 2;
      while (i > 0 && this.samples[i].time > renderT) i--;
      a = this.samples[i];
      b = this.samples[i + 1];
      t = clamp((renderT - a.time) / (b.time - a.time), 0, 1);
    }

    const lerpA = (a && renderT > first.time && renderT < newest.time) ? a : null;
    const gapSec = lerpA ? (b.time - a.time) / 1000 : 0;
    const backSec = Math.max(0, (b.time - renderT) / 1000);

    const out = { ...base };
    out.ships = this._ships(b, lerpA, t, gapSec, extraSec, base.ships);
    out.projectiles = this._projectiles(b, lerpA, t, gapSec, extraSec, backSec, base.projectiles);
    if (base.sector) {
      const sector = { ...base.sector };
      const bs = b.snap.sector;
      if (bs) {
        if (bs.asteroidFragments) {
          sector.asteroidFragments = this._debris(bs.asteroidFragments, lerpA && lerpA.fragById, t, gapSec, false);
        }
        if (bs.dynamicDebrisChunks) {
          sector.dynamicDebrisChunks = this._debris(bs.dynamicDebrisChunks, lerpA && lerpA.dynById, t, gapSec, true);
        }
        if (bs.debrisChunks) {
          sector.debrisChunks = this._debris(bs.debrisChunks, lerpA && lerpA.debrisById, t, gapSec, false);
        }
      }
      out.sector = sector;
    }
    return out;
  }

  _ships(b, a, t, gapSec, extraSec, fallback) {
    const bShips = b.snap.ships;
    if (!bShips) return fallback;
    const out = {};
    for (const id of Object.keys(bShips)) {
      const sb = bShips[id];
      const sa = a ? a.shipsById[id] : null;
      if (!sb || !validVec(sb.pos)) {
        out[id] = sb;
        continue;
      }
      if (a) {
        if (!sa || shipDiscontinuity(sa, sb, gapSec)) {
          out[id] = sb;
        } else {
          out[id] = this._lerpShip(sa, sb, t);
        }
      } else if (extraSec > 0 && !sb.destroyed && !isIntangible(sb)) {
        out[id] = this._extrapolateShip(sb, extraSec);
      } else {
        out[id] = sb;
      }
    }
    return out;
  }

  _lerpShip(sa, sb, t) {
    const s = { ...sb, pos: lerpVec(sa.pos, sb.pos, t) };
    if (validVec(sa.vel) && validVec(sb.vel)) s.vel = lerpVec(sa.vel, sb.vel, t);
    if (isNum(sa.angle) && isNum(sb.angle)) s.angle = lerpAngle(sa.angle, sb.angle, t);
    if (isNum(sa.pitch) && isNum(sb.pitch)) s.pitch = lerp(sa.pitch, sb.pitch, t);
    if (isNum(sa.rollAngle) && isNum(sb.rollAngle)) s.rollAngle = lerpAngle(sa.rollAngle, sb.rollAngle, t);
    const ta = sa.weapons?.turrets;
    const tb = sb.weapons?.turrets;
    const pa = sa.weapons?.pdcs;
    const pb = sb.weapons?.pdcs;
    const hasTurrets = Array.isArray(ta) && Array.isArray(tb) && tb.length > 0;
    const hasPdcs = Array.isArray(pa) && Array.isArray(pb) && pb.length > 0;
    if (hasTurrets || hasPdcs) {
      const nextWeapons = { ...sb.weapons };
      if (hasTurrets) {
        nextWeapons.turrets = lerpTurretList(ta, tb, t);
      }
      if (hasPdcs) {
        nextWeapons.pdcs = lerpTurretList(pa, pb, t);
      }
      s.weapons = nextWeapons;
    }
    return s;
  }

  _extrapolateShip(sb, sec) {
    const s = { ...sb };
    if (validVec(sb.vel)) s.pos = advanceVec(sb.pos, sb.vel, sec);
    if (isNum(sb.angle) && isNum(sb.omega)) s.angle = sb.angle + sb.omega * sec;
    if (isNum(sb.pitch) && isNum(sb.pitchOmega)) {
      s.pitch = clamp(sb.pitch + sb.pitchOmega * sec, -MAX_PITCH_RAD, MAX_PITCH_RAD);
    }
    if (isNum(sb.rollAngle) && isNum(sb.rollOmega)) s.rollAngle = sb.rollAngle + sb.rollOmega * sec;
    return s;
  }

  _projectiles(b, a, t, gapSec, extraSec, backSec, fallback) {
    const list = b.snap.projectiles;
    if (!Array.isArray(list)) return fallback;
    const out = new Array(list.length);
    for (let i = 0; i < list.length; i++) {
      const pb = list[i];
      if (!pb || !validVec(pb.pos)) {
        out[i] = pb;
        continue;
      }
      if (a) {
        const pa = pb.id !== undefined ? a.projById.get(pb.id) : null;
        if (pa && validVec(pa.pos)) {
          out[i] = entityJump(pa.pos, pb.pos, pa.vel, pb.vel, gapSec)
            ? pb
            : { ...pb, pos: lerpVec(pa.pos, pb.pos, t) };
        } else if (validVec(pb.vel) && backSec > 0) {
          out[i] = { ...pb, pos: advanceVec(pb.pos, pb.vel, -backSec) };
        } else {
          out[i] = pb;
        }
      } else if (extraSec > 0 && validVec(pb.vel)) {
        out[i] = { ...pb, pos: advanceVec(pb.pos, pb.vel, extraSec) };
      } else {
        out[i] = pb;
      }
    }
    return out;
  }

  _debris(list, aMap, t, gapSec, withAngle) {
    if (!aMap) return list;
    const out = new Array(list.length);
    for (let i = 0; i < list.length; i++) {
      const eb = list[i];
      const ea = eb && eb.id !== undefined ? aMap.get(eb.id) : null;
      if (!ea || !validVec(ea.pos) || !validVec(eb.pos) || entityJump(ea.pos, eb.pos, ea.vel, eb.vel, gapSec)) {
        out[i] = eb;
        continue;
      }
      const posSame = ea.pos.x === eb.pos.x && ea.pos.y === eb.pos.y && (ea.pos.z || 0) === (eb.pos.z || 0);
      const angled = withAngle && isNum(ea.angle) && isNum(eb.angle) && ea.angle !== eb.angle;
      if (posSame && !angled) {
        out[i] = eb;
        continue;
      }
      const e = posSame ? { ...eb } : { ...eb, pos: lerpVec(ea.pos, eb.pos, t) };
      if (angled) e.angle = lerpAngle(ea.angle, eb.angle, t);
      out[i] = e;
    }
    return out;
  }
}
