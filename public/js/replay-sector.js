/**
 * Pure helper that overlays a replay frame's sector-level state (destroyed asteroids,
 * breakup fragments, debris, derelict, nebula timers, sector clock) onto the live sector.
 * Shared by the bridge client (main.js) and the spectator (spectator.js).
 * Never mutates its inputs; fields missing from older frames keep the live sector's values.
 */

/**
 * Overlay woken-asteroid motion ([{ id, pos, spinQ }]) onto an asteroid array. Copies modified
 * asteroids (vertices translated by the pos delta); never mutates inputs.
 */
function overlayAsteroidMotion(asteroids, motion) {
  const motionById = new Map(motion.filter((m) => m && m.id !== undefined).map((m) => [m.id, m]));
  return asteroids.map((ast) => {
    const m = motionById.get(ast.id);
    if (!m || !m.pos) return ast;
    const from = ast.pos || { x: 0, y: 0, z: 0 };
    const dx = m.pos.x - from.x;
    const dy = m.pos.y - from.y;
    const dz = m.pos.z - from.z;
    const next = { ...ast, pos: { x: m.pos.x, y: m.pos.y, z: m.pos.z } };
    if (m.spinQ) next.spinQ = { x: m.spinQ.x, y: m.spinQ.y, z: m.spinQ.z, w: m.spinQ.w };
    if (Array.isArray(ast.vertices)) {
      next.vertices = ast.vertices.map((v) => ({ ...v, x: v.x + dx, y: v.y + dy, z: v.z + dz }));
    }
    return next;
  });
}

/**
 * Apply live `sector.asteroidMotion` to a sector. Returns the input untouched (same identity)
 * when there is no motion to apply.
 * @param {object|null|undefined} sector
 * @param {Array|undefined} [motion] defaults to sector.asteroidMotion
 */
export function applyAsteroidMotion(sector, motion = sector && sector.asteroidMotion) {
  if (!sector || !Array.isArray(motion) || motion.length === 0 || !Array.isArray(sector.asteroids)) return sector;
  return { ...sector, asteroids: overlayAsteroidMotion(sector.asteroids, motion) };
}

/**
 * @param {object|null|undefined} sector live snapshot.sector
 * @param {object|null|undefined} rf snapshot.replayFrame
 * @param {{ stickyDestroyed?: boolean }} [options] stickyDestroyed: once destroyed, an asteroid stays destroyed (spectator)
 * @returns {object|null|undefined} a new sector object (or the input when there is nothing to apply)
 */
export function applyReplayFrameToSector(sector, rf, { stickyDestroyed = false } = {}) {
  if (!sector || !rf) return sector;
  const out = { ...sector };

  if (Array.isArray(sector.asteroids) && Array.isArray(rf.destroyedAsteroidIds)) {
    const destroyedSet = new Set(rf.destroyedAsteroidIds);
    out.asteroids = sector.asteroids.map((ast) => {
      const isDestroyed = stickyDestroyed
        ? Boolean(ast.destroyed || destroyedSet.has(ast.id))
        : destroyedSet.has(ast.id);
      if (Boolean(ast.destroyed) === isDestroyed) return ast;
      return { ...ast, destroyed: isDestroyed };
    });
  }

  if (Array.isArray(rf.asteroidMotion) && Array.isArray(out.asteroids)) {
    out.asteroids = overlayAsteroidMotion(out.asteroids, rf.asteroidMotion);
  }

  if (Array.isArray(rf.asteroidFragments)) {
    out.asteroidFragments = rf.asteroidFragments;
  }

  if (Array.isArray(rf.debris)) {
    // sector.debrisChunks holds only debris-field chunks; dynamic chunks live in dynamicDebrisChunks.
    out.dynamicDebrisChunks = rf.debris;
  }

  if (rf.derelict && sector.munitionsDerelict) {
    out.munitionsDerelict = { ...sector.munitionsDerelict, ...rf.derelict };
  }

  if (Array.isArray(rf.nebulae) && Array.isArray(sector.ionNebulae)) {
    const byId = new Map(rf.nebulae.map((n) => [n.id, n]));
    out.ionNebulae = sector.ionNebulae.map((neb) => {
      const f = byId.get(neb.id);
      return f ? { ...neb, ...f } : neb;
    });
  }

  if (Number.isFinite(rf.sectorTime)) {
    out.time = rf.sectorTime;
  }

  return out;
}
