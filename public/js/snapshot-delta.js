/**
 * Snapshot delta decoder (client side, pure, no DOM, headless-safe).
 *
 * Reconstructs full snapshots from the server's full/delta `snapshot` messages
 * and hydrates wire-compacted fields (sector geometry, deterministic debris
 * drift, packed turret/projectile tuples) from the per-match `manifest`.
 * Values copied from the previous base are shared by reference; callers must
 * treat snapshots as read-only.
 */

import { isHull } from '../../shared/hulls/hull-registry.js';

function inferTurretSystemKey(id, hullClass) {
  if (typeof id === 'string') {
    if (id.startsWith('laser_fore_')) return 'weapons_laser_fore';
    if (id.startsWith('laser_pf_')) return 'weapons_laser_port_fwd';
    if (id.startsWith('laser_pa_')) return 'weapons_laser_port_aft';
    if (id.startsWith('laser_sf_')) return 'weapons_laser_stbd_fwd';
    if (id.startsWith('laser_sa_')) return 'weapons_laser_stbd_aft';
    if (id.startsWith('laser_fwd_') || id.startsWith('laser_broadside_') || id.startsWith('phase_')) {
      return 'weapons_laser';
    }
  }
  if (isHull(hullClass, 'nebulon_b') || isHull(hullClass, 'nx01')) return 'weapons_laser'; // ship-specific: Nebulon/NX-01 shared laser system key
  return 'weapons_' + id;
}

export function unpackTurretTuple(row, hullClass) {
  if (!Array.isArray(row)) return row;
  const id = row[0];
  const flags = row[3] | 0;
  return {
    id,
    systemKey: inferTurretSystemKey(id, hullClass),
    yaw: row[1] / 2000,
    elev: row[2] / 2000,
    inArc: Boolean(flags & 1),
    onTarget: Boolean(flags & 2),
    firing: Boolean(flags & 4),
    disabled: Boolean(flags & 8),
    powered: Boolean(flags & 16),
    health: row.length > 4 ? row[4] : 100,
    heat: row.length > 5 ? row[5] / 100 : 0,
    overheated: Boolean(flags & 32),
    failed: Boolean(flags & 64),
    cooldown: row.length > 6 ? row[6] / 1000 : 0,
  };
}

export function unpackProjectileTuple(row) {
  if (!Array.isArray(row)) return row;
  const out = {
    id: row[0],
    type: row[1],
    shooterId: row[2],
    pos: { x: row[3] / 10, y: row[4] / 10, z: row[5] / 10 },
    vel: { x: row[6] / 10, y: row[7] / 10, z: row[8] / 10 },
    aimAngle: row[9] != null ? row[9] / 2000 : undefined,
    aimPitch: row[10] != null ? row[10] / 2000 : 0,
    radius: row[11],
    lifetime: row[12] != null ? row[12] / 100 : undefined,
    torpedoType: row.length > 14 && row[14] != null ? row[14] : undefined,
  };
  if (row.length > 13 && row[13]) out.mainGun = true;
  if (row.length > 15 && row[15] != null) out.turretId = row[15];
  return out;
}

/**
 * Computes deterministic debris-field chunk positions & angles at `sectorTime`
 * for all chunks whose ID is not in `perturbedIds`.
 */
export function advanceDebrisFieldChunks(debrisFields, sectorTime = 0, perturbedIds = null) {
  if (!Array.isArray(debrisFields) || debrisFields.length === 0) return [];
  const perturbedSet = perturbedIds instanceof Set
    ? perturbedIds
    : (Array.isArray(perturbedIds) && perturbedIds.length > 0 ? new Set(perturbedIds) : null);
  const t = Number.isFinite(sectorTime) ? sectorTime : 0;
  const out = [];
  for (const field of debrisFields) {
    const chunks = field?.chunks || field?.debrisChunks;
    if (!Array.isArray(chunks)) continue;
    for (const c of chunks) {
      if (!c) continue;
      if (perturbedSet && perturbedSet.has(c.id)) continue;
      const p0 = c.pos0 || c.pos || { x: 0, y: 0, z: 0 };
      const v0 = c.vel0 || c.vel || { x: 0, y: 0, z: 0 };
      const a0 = c.angle0 ?? c.angle ?? 0;
      const w0 = c.omega0 ?? c.omega ?? 0;
      out.push({
        id: c.id,
        pos: {
          x: Math.round((p0.x + v0.x * t) * 10) / 10,
          y: Math.round((p0.y + v0.y * t) * 10) / 10,
          z: Math.round(((p0.z || 0) + (v0.z || 0) * t) * 10) / 10,
        },
        radius: c.radius,
        angle: Math.round((a0 + w0 * t) * 100) / 100,
      });
    }
  }
  return out;
}

export class SnapshotDeltaDecoder {
  constructor() {
    this.reset();
  }

  /** Forget all state (call on every (re)connect). */
  reset() {
    /** @type {object|null} */
    this.base = null;
    /** @type {number|null} */
    this.lastSeq = null;
    /** @type {object|null} */
    this.manifest = null;
    /** @type {Map<string, object>} */
    this.manifestAsteroidsById = new Map();
  }

  /**
   * Store the per-match static manifest and index its asteroids by id.
   * @param {object|null} manifest
   */
  acceptManifest(manifest) {
    this.manifest = manifest || null;
    this.manifestAsteroidsById = new Map();
    if (manifest && Array.isArray(manifest.asteroids)) {
      for (const ast of manifest.asteroids) {
        if (ast && ast.id !== undefined) {
          this.manifestAsteroidsById.set(ast.id, ast);
        }
      }
    }
  }

  /**
   * Store a welcome snapshot as base. It has no seq, so any delta that arrives
   * before the first full broadcast is rejected (apply returns null).
   * @param {object} snapshot
   * @param {object|null} [manifest]
   */
  acceptWelcome(snapshot, manifest = null) {
    if (manifest) this.acceptManifest(manifest);
    this.base = snapshot || null;
    this.lastSeq = null;
    if (this.base) this._hydrate(this.base);
  }

  /**
   * Convenience wrapper delegating to `advanceDebrisFieldChunks`.
   */
  advanceDebrisFieldChunks(debrisFields, sectorTime = 0, perturbedIds = null) {
    return advanceDebrisFieldChunks(debrisFields, sectorTime, perturbedIds);
  }

  /**
   * Hydrates compacted fields (manifest geometry, deterministic debris drift,
   * packed turret/projectile tuples) onto `snap` in place.
   * @param {object} snap
   * @returns {object}
   */
  _hydrate(snap) {
    if (!snap || typeof snap !== 'object') return snap;

    const sector = snap.sector;
    if (sector && typeof sector === 'object') {
      if (this.manifest) {
        if (sector.gravityWells === undefined && this.manifest.gravityWells !== undefined) {
          sector.gravityWells = this.manifest.gravityWells;
        }
        if (sector.debrisFields === undefined && this.manifest.debrisFields !== undefined) {
          sector.debrisFields = this.manifest.debrisFields;
        }
      }
      if (sector.debrisChunks === undefined && (this.manifest?.debrisFields || sector.debrisFields)) {
        sector.debrisChunks = advanceDebrisFieldChunks(
          sector.debrisFields || this.manifest.debrisFields,
          sector.time || 0,
          sector.perturbedDebrisIds
        );
      }
      if (Array.isArray(sector.asteroids) && this.manifestAsteroidsById.size > 0) {
        for (let i = 0; i < sector.asteroids.length; i++) {
          const ast = sector.asteroids[i];
          if (!ast || ast.id === undefined) continue;
          const m = this.manifestAsteroidsById.get(ast.id);
          if (!m) continue;
          if (ast.shapeSeed === undefined && m.shapeSeed !== undefined) ast.shapeSeed = m.shapeSeed;
          if (ast.radius === undefined && m.radius !== undefined) ast.radius = m.radius;
          if (ast.maxHp === undefined && m.maxHp !== undefined) ast.maxHp = m.maxHp;
          if (ast.spinAxis === undefined && m.spinAxis !== undefined) ast.spinAxis = m.spinAxis;
          if (ast.spinRate === undefined && m.spinRate !== undefined) ast.spinRate = m.spinRate;
          if (ast.spinQ === undefined && m.initialSpinQ !== undefined) ast.spinQ = m.initialSpinQ;
          if (ast.oreVeins === undefined && m.oreVeins !== undefined) ast.oreVeins = m.oreVeins;
          if (ast.vertices === undefined && Array.isArray(m.vertices)) {
            const p0 = m.initialPos;
            const p = ast.pos;
            const dx = p && p0 ? (p.x || 0) - (p0.x || 0) : 0;
            const dy = p && p0 ? (p.y || 0) - (p0.y || 0) : 0;
            const dz = p && p0 ? (p.z || 0) - (p0.z || 0) : 0;
            if (dx !== 0 || dy !== 0 || dz !== 0) {
              ast.vertices = m.vertices.map((v) => ({
                x: v.x + dx,
                y: v.y + dy,
                z: (v.z || 0) + dz,
              }));
            } else {
              ast.vertices = m.vertices;
            }
          }
        }
      }
    }

    const unpackShipTurrets = (ships) => {
      if (!ships || typeof ships !== 'object') return;
      for (const team of Object.keys(ships)) {
        const ship = ships[team];
        const turrets = ship?.weapons?.turrets;
        if (Array.isArray(turrets) && turrets.length > 0 && Array.isArray(turrets[0])) {
          ship.weapons.turrets = turrets.map((row) => unpackTurretTuple(row, ship.hullClass));
        }
      }
    };

    unpackShipTurrets(snap.ships);
    if (Array.isArray(snap.projectiles) && snap.projectiles.length > 0 && Array.isArray(snap.projectiles[0])) {
      snap.projectiles = snap.projectiles.map(unpackProjectileTuple);
    }

    if (snap.replayFrame && typeof snap.replayFrame === 'object') {
      unpackShipTurrets(snap.replayFrame.ships);
      if (
        Array.isArray(snap.replayFrame.projectiles) &&
        snap.replayFrame.projectiles.length > 0 &&
        Array.isArray(snap.replayFrame.projectiles[0])
      ) {
        snap.replayFrame.projectiles = snap.replayFrame.projectiles.map(unpackProjectileTuple);
      }
    }

    return snap;
  }

  /**
   * Apply a `snapshot` message.
   * @param {{ seq?: number, baseSeq?: number, unchanged?: string[], snapshot: object }} msg
   * @returns {object|null} the full snapshot, or null when a resync is required
   *   (the caller should send `{ type: 'snapshot_resync' }`); decoder state is unchanged then.
   */
  apply(msg) {
    if (!msg || !msg.snapshot) return null;
    if (!Array.isArray(msg.unchanged)) {
      this.base = msg.snapshot;
      this.lastSeq = msg.seq ?? null;
      return this._hydrate(msg.snapshot);
    }
    if (this.base === null || this.lastSeq === null || msg.baseSeq !== this.lastSeq) return null;

    const snap = msg.snapshot;
    for (const path of msg.unchanged) {
      const parts = path.split('.');
      const leaf = parts[parts.length - 1];
      let from = this.base;
      let to = snap;
      for (let i = 0; i < parts.length - 1; i++) {
        from = from && typeof from === 'object' ? from[parts[i]] : undefined;
        to = to && typeof to === 'object' ? to[parts[i]] : undefined;
      }
      if (!to || typeof to !== 'object') continue; // never create parents
      if (!from || typeof from !== 'object') continue;
      if (from[leaf] !== undefined) to[leaf] = from[leaf];
    }
    this.base = snap;
    this.lastSeq = msg.seq;
    return this._hydrate(snap);
  }
}
