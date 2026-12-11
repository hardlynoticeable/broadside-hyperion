// Pure rock-vs-rock contact physics (intact asteroids, medium fragments, rock bits).
// Physics frame (x, y, z), +z dorsal. No imports; safe for server and tests.

export const ROCK_RESTITUTION = 0.3;
export const ROCK_FRICTION = 0.4;
export const ROCK_COLLISION_MIN_SPEED = 4;
export const ROCK_COLLISION_DAMAGE_K = 0.04;
export const ROCK_COLLISION_GRACE_SEC = 0.75;
// Sibling fragments of one break start overlapping and ease apart slowly (FRAGMENT_BURST_SPEED 6-12 m/s),
// so fragments with the same parentId ignore each other until both are this old.
export const FRAGMENT_SIBLING_GRACE_SEC = 4.0;
export const ASTEROID_MAX_SPIN = 1.5;
export const TORPEDO_ASTEROID_MASS = 1600;
export const ASTEROID_DENSITY = 2.0;
export const SPATIAL_HASH_CELL_SIZE = 500;

const CELL_MIN = -512;
const CELL_MAX = 511;
const CELL_OFFSET = 512;

function clampCellIndex(idx) {
  if (idx < CELL_MIN) return CELL_MIN;
  if (idx > CELL_MAX) return CELL_MAX;
  return idx;
}

/**
 * 3D uniform spatial hash grid for broadphase rock-vs-rock collision detection.
 * Uses 30-bit signed-offset integer cell keys (10 bits per axis, clamped to [-512, 511])
 * and a monotonic pairStamp array to deduplicate multi-cell candidates without string allocations.
 */
export class SpatialHash3D {
  constructor(cellSize = SPATIAL_HASH_CELL_SIZE) {
    this.cellSize = cellSize > 0 ? cellSize : SPATIAL_HASH_CELL_SIZE;
    this.invCellSize = 1 / this.cellSize;
    this.cells = new Map();
    this._itemBuckets = [];
    this.pairStamp = new Int32Array(64);
    this.stamp = 0;
  }

  clear() {
    this.cells.clear();
    this._itemBuckets.length = 0;
  }

  _cellKey(ix, iy, iz) {
    const bx = clampCellIndex(ix) + CELL_OFFSET;
    const by = clampCellIndex(iy) + CELL_OFFSET;
    const bz = clampCellIndex(iz) + CELL_OFFSET;
    return (bx << 20) | (by << 10) | bz;
  }

  insert(idx, pos, radius = 0) {
    if (!pos) return;
    const px = Number.isFinite(pos.x) ? pos.x : 0;
    const py = Number.isFinite(pos.y) ? pos.y : 0;
    const pz = Number.isFinite(pos.z) ? pos.z : 0;
    const r = Number.isFinite(radius) && radius > 0 ? radius : 0;
    const inv = this.invCellSize;

    const minX = clampCellIndex(Math.floor((px - r) * inv));
    const maxX = clampCellIndex(Math.floor((px + r) * inv));
    const minY = clampCellIndex(Math.floor((py - r) * inv));
    const maxY = clampCellIndex(Math.floor((py + r) * inv));
    const minZ = clampCellIndex(Math.floor((pz - r) * inv));
    const maxZ = clampCellIndex(Math.floor((pz + r) * inv));

    let list = this._itemBuckets[idx];
    if (!list) {
      list = [];
      this._itemBuckets[idx] = list;
    }

    for (let ix = minX; ix <= maxX; ix++) {
      for (let iy = minY; iy <= maxY; iy++) {
        for (let iz = minZ; iz <= maxZ; iz++) {
          const key = this._cellKey(ix, iy, iz);
          let bucket = this.cells.get(key);
          if (!bucket) {
            bucket = [];
            this.cells.set(key, bucket);
          }
          bucket.push(idx);
          list.push(bucket);
        }
      }
    }
  }

  queryPairs(items, onCandidate) {
    if (!Array.isArray(items) || typeof onCandidate !== 'function') return;
    const n = items.length;
    if (n < 2) return;
    if (this.pairStamp.length < n) {
      this.pairStamp = new Int32Array(n);
      this.stamp = 0;
    }

    for (let i = 0; i < n; i++) {
      const buckets = this._itemBuckets[i];
      if (!buckets || buckets.length === 0) continue;
      if (this.stamp >= 0x7fffffff) {
        this.pairStamp.fill(0);
        this.stamp = 0;
      }
      const s = ++this.stamp;

      for (let b = 0; b < buckets.length; b++) {
        const bucket = buckets[b];
        for (let k = 0; k < bucket.length; k++) {
          const j = bucket[k];
          if (j <= i || j >= n) continue;
          if (this.pairStamp[j] === s) continue;
          this.pairStamp[j] = s;
          onCandidate(items[i], items[j], i, j);
        }
      }
    }
  }
}

const FRAGMENT_DENSITY = 2.0;
const DEBRIS_DEFAULT_MASS = 300;

function hasInertia(b) {
  return typeof b.inertia === 'number' && b.inertia > 0 && b.angVel != null;
}

function invMassOf(b) {
  const m = b.mass;
  return Number.isFinite(m) && m > 0 ? 1 / m : 0;
}

export function ensureAsteroidBody(ast) {
  const r = ast.radius || 0;
  if (ast.mass == null) ast.mass = ASTEROID_DENSITY * r * r * r;
  if (ast.inertia == null) ast.inertia = 0.4 * ast.mass * r * r;
  if (!ast.vel) ast.vel = { x: 0, y: 0, z: 0 };
  if (ast.vel.z == null) ast.vel.z = 0;
  if (!ast.angVel) ast.angVel = { x: 0, y: 0, z: 0 };
  return ast;
}

export function applyImpulseToAsteroid(ast, J, point) {
  ensureAsteroidBody(ast);
  const jx = J.x || 0, jy = J.y || 0, jz = J.z || 0;
  const invM = 1 / ast.mass;
  ast.vel.x += jx * invM;
  ast.vel.y += jy * invM;
  ast.vel.z += jz * invM;
  if (point) {
    const rx = point.x - ast.pos.x;
    const ry = point.y - ast.pos.y;
    const rz = (point.z || 0) - (ast.pos.z || 0);
    const invI = 1 / ast.inertia;
    ast.angVel.x += (ry * jz - rz * jy) * invI;
    ast.angVel.y += (rz * jx - rx * jz) * invI;
    ast.angVel.z += (rx * jy - ry * jx) * invI;
    const w = Math.hypot(ast.angVel.x, ast.angVel.y, ast.angVel.z);
    if (w > ASTEROID_MAX_SPIN) {
      const s = ASTEROID_MAX_SPIN / w;
      ast.angVel.x *= s; ast.angVel.y *= s; ast.angVel.z *= s;
    }
  }
  if (Math.hypot(jx, jy, jz) > 1e-9) ast.awake = true;
  return ast;
}

export function rockCollisionDamage(vClose, mA, mB) {
  if (!(vClose > ROCK_COLLISION_MIN_SPEED)) return 0;
  const fa = Number.isFinite(mA) && mA > 0;
  const fb = Number.isFinite(mB) && mB > 0;
  let mu;
  if (fa && fb) mu = (mA * mB) / (mA + mB);
  else if (fa) mu = mA;
  else if (fb) mu = mB;
  else return 0;
  return ROCK_COLLISION_DAMAGE_K * (vClose - ROCK_COLLISION_MIN_SPEED) * Math.cbrt(mu);
}

// Velocity of the body at offset r from its centre (linear + angVel x r).
function contactVel(b, rx, ry, rz) {
  let x = b.vel.x, y = b.vel.y, z = b.vel.z || 0;
  if (hasInertia(b)) {
    const w = b.angVel;
    x += w.y * rz - w.z * ry;
    y += w.z * rx - w.x * rz;
    z += w.x * ry - w.y * rx;
  }
  return [x, y, z];
}

function crossSq(rx, ry, rz, dx, dy, dz) {
  const cx = ry * dz - rz * dy;
  const cy = rz * dx - rx * dz;
  const cz = rx * dy - ry * dx;
  return cx * cx + cy * cy + cz * cz;
}

function applyImpulse(b, jx, jy, jz, point) {
  if (hasInertia(b)) {
    applyImpulseToAsteroid(b, { x: jx, y: jy, z: jz }, point);
  } else {
    const inv = invMassOf(b);
    b.vel.x += jx * inv;
    b.vel.y += jy * inv;
    b.vel.z = (b.vel.z || 0) + jz * inv;
  }
}

const NO_HIT = Object.freeze({ hit: false });

// Sphere-sphere contact between a and b. Contact point is a.pos + n * a.radius
// (n points from a to b). Applies normal + friction impulses and positional separation.
export function resolveRockContact(a, b) {
  if (a.pos.z == null) a.pos.z = 0;
  if (b.pos.z == null) b.pos.z = 0;
  if (a.vel.z == null) a.vel.z = 0;
  if (b.vel.z == null) b.vel.z = 0;
  const ra = a.radius, rb = b.radius;
  const dx = b.pos.x - a.pos.x, dy = b.pos.y - a.pos.y, dz = b.pos.z - a.pos.z;
  const d2 = dx * dx + dy * dy + dz * dz;
  const rs = ra + rb;
  if (d2 >= rs * rs) return NO_HIT;
  const dist = Math.sqrt(d2);
  let nx = 1, ny = 0, nz = 0;
  if (dist > 1e-9) { nx = dx / dist; ny = dy / dist; nz = dz / dist; }
  const point = { x: a.pos.x + nx * ra, y: a.pos.y + ny * ra, z: a.pos.z + nz * ra };

  const iA = invMassOf(a), iB = invMassOf(b);
  const iSum = iA + iB;
  const inA = hasInertia(a), inB = hasInertia(b);

  // r vectors from each centre to the contact point.
  const rax = point.x - a.pos.x, ray = point.y - a.pos.y, raz = point.z - a.pos.z;
  const rbx = point.x - b.pos.x, rby = point.y - b.pos.y, rbz = point.z - b.pos.z;

  const vA = contactVel(a, rax, ray, raz);
  const vB = contactVel(b, rbx, rby, rbz);
  const rvx = vA[0] - vB[0], rvy = vA[1] - vB[1], rvz = vA[2] - vB[2];
  const vn = rvx * nx + rvy * ny + rvz * nz;
  const vClose = vn > 0 ? vn : 0;
  let jn = 0;

  if (vn > 0 && iSum > 0) {
    let k = iSum;
    if (inA) k += crossSq(rax, ray, raz, nx, ny, nz) / a.inertia;
    if (inB) k += crossSq(rbx, rby, rbz, nx, ny, nz) / b.inertia;
    jn = ((1 + ROCK_RESTITUTION) * vn) / k;
    applyImpulse(a, -jn * nx, -jn * ny, -jn * nz, point);
    applyImpulse(b, jn * nx, jn * ny, jn * nz, point);

    // Friction using post-normal-impulse relative velocity.
    const vA2 = contactVel(a, rax, ray, raz);
    const vB2 = contactVel(b, rbx, rby, rbz);
    const wx = vA2[0] - vB2[0], wy = vA2[1] - vB2[1], wz = vA2[2] - vB2[2];
    const wn = wx * nx + wy * ny + wz * nz;
    const tx0 = wx - wn * nx, ty0 = wy - wn * ny, tz0 = wz - wn * nz;
    const vtMag = Math.hypot(tx0, ty0, tz0);
    if (vtMag > 1e-6) {
      const tx = tx0 / vtMag, ty = ty0 / vtMag, tz = tz0 / vtMag;
      let kt = iSum;
      if (inA) kt += crossSq(rax, ray, raz, tx, ty, tz) / a.inertia;
      if (inB) kt += crossSq(rbx, rby, rbz, tx, ty, tz) / b.inertia;
      const jt = Math.min(ROCK_FRICTION * jn, vtMag / kt);
      if (jt > 0) {
        applyImpulse(a, -jt * tx, -jt * ty, -jt * tz, point);
        applyImpulse(b, jt * tx, jt * ty, jt * tz, point);
      }
    }
  }

  // Positional separation, split by inverse mass.
  const depth = rs - dist;
  if (iSum > 0 && depth > 0) {
    const sa = (depth * iA) / iSum, sb = (depth * iB) / iSum;
    a.pos.x -= nx * sa; a.pos.y -= ny * sa; a.pos.z -= nz * sa;
    b.pos.x += nx * sb; b.pos.y += ny * sb; b.pos.z += nz * sb;
    if (inA && sa > 0) a.awake = true;
    if (inB && sb > 0) b.awake = true;
  }

  return {
    hit: true,
    vClose,
    normal: { x: nx, y: ny, z: nz },
    point,
    impulse: jn,
    damage: rockCollisionDamage(vClose, a.mass, b.mass),
  };
}

function fragMass(f) {
  if (f.mass == null) f.mass = FRAGMENT_DENSITY * f.radius * f.radius * f.radius;
  return f.mass;
}

function debrisIsYoung(c) {
  if (typeof c.maxTtl === 'number' && typeof c.ttl === 'number') {
    return c.maxTtl - c.ttl < ROCK_COLLISION_GRACE_SEC;
  }
  return false;
}

// Fragments in the live list lack a vel on the wire form only; the server records have vel.
function usable(b) {
  return b && b.pos && b.vel && !b.destroyed;
}

function pair(a, aKind, b, bKind, out) {
  const r = resolveRockContact(a, b);
  if (r.hit && r.damage > 0) {
    out.push({ a, aKind, b, bKind, point: r.point, speed: r.vClose, damage: r.damage });
  }
}

const _rockBroadphaseHash = new SpatialHash3D(SPATIAL_HASH_CELL_SIZE);

export function collideRocks({ asteroids = [], fragments = [], debris = [] } = {}) {
  const out = [];
  const ast = [];
  for (const a of asteroids) {
    if (!a || !a.pos || a.destroyed) continue;
    ensureAsteroidBody(a);
    if (a.pos.z == null) a.pos.z = 0;
    ast.push(a);
  }
  const frs = [];
  for (const f of fragments) {
    if (!usable(f)) continue;
    if (typeof f.age === 'number' && f.age < ROCK_COLLISION_GRACE_SEC) continue;
    fragMass(f);
    frs.push(f);
  }
  const dbs = [];
  for (const c of debris) {
    if (!usable(c) || debrisIsYoung(c)) continue;
    if (c.mass == null) c.mass = DEBRIS_DEFAULT_MASS;
    dbs.push(c);
  }

  const near = (p, q, r1, r2) => {
    const dx = p.x - q.x, dy = p.y - q.y, dz = (p.z || 0) - (q.z || 0);
    const rs = r1 + r2;
    return dx * dx + dy * dy + dz * dz < rs * rs;
  };

  // Order debris -> fragment -> asteroid so i < j preserves legacy (aKind, bKind) ordering.
  const nDbs = dbs.length;
  const nDbsFrs = nDbs + frs.length;
  const items = [...dbs, ...frs, ...ast];
  if (items.length < 2) return out;

  _rockBroadphaseHash.clear();
  for (let i = 0; i < items.length; i++) {
    _rockBroadphaseHash.insert(i, items[i].pos, items[i].radius);
  }

  _rockBroadphaseHash.queryPairs(items, (a, b, i, j) => {
    const aKind = i < nDbs ? 'debris' : (i < nDbsFrs ? 'fragment' : 'asteroid');
    const bKind = j < nDbs ? 'debris' : (j < nDbsFrs ? 'fragment' : 'asteroid');
    if (aKind === 'debris' && bKind === 'debris') return;
    if (aKind === 'asteroid' && bKind === 'asteroid' && !a.awake && !b.awake) return;
    if (
      aKind === 'fragment' &&
      bKind === 'fragment' &&
      a.parentId != null &&
      a.parentId === b.parentId &&
      ((a.age ?? Infinity) < FRAGMENT_SIBLING_GRACE_SEC || (b.age ?? Infinity) < FRAGMENT_SIBLING_GRACE_SEC)
    ) {
      return;
    }
    if (!near(a.pos, b.pos, a.radius, b.radius)) return;
    pair(a, aKind, b, bKind, out);
  });

  return out;
}
