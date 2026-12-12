/**
 * Spectator Engagement Tracker (pure ES module, no Three.js or DOM dependencies).
 *
 * Identifies active combat pairs and connected battle clusters from server snapshots
 * so the spectator camera can frame active engagements and avoid tracking idle or
 * asteroid-only gunfire.
 */

export const ENGAGEMENT_HOLD_SEC = 3.5;
export const ENGAGEMENT_MUTUAL_RANGE = 3500;
export const ENGAGEMENT_PROJ_RANGE = 2400;

const DEFAULT_HIT_PROJ_RANGE = 350;

const FIRE_EVENT_TYPES = new Set([
  'laser_fired',
  'railgun_fired',
  'torpedo_launched',
  'flak_burst',
]);

const HIT_EVENT_TYPES = new Set([
  'laser_hit',
  'railgun_hit',
  'torpedo_hit',
]);

function cmpStr(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function dist3Sq(a, b) {
  const dx = (a.x ?? 0) - (b.x ?? 0);
  const dy = (a.y ?? 0) - (b.y ?? 0);
  const dz = (a.z ?? 0) - (b.z ?? 0);
  return dx * dx + dy * dy + dz * dz;
}

function resolveAlliance(ship, id) {
  return ship.alliance ?? ship.team ?? id;
}

function isLivingShip(ship) {
  return Boolean(ship && !ship.destroyed && (ship.hullHp ?? 1) > 0 && ship.pos);
}

function isHostile(a, b) {
  return a.id !== b.id && a.alliance !== b.alliance;
}

export class SpectatorEngagementTracker {
  /**
   * @param {{ holdSec?: number, mutualRange?: number, projRange?: number, hitProjRange?: number }} [options]
   */
  constructor(options = {}) {
    this.holdSec = options.holdSec ?? ENGAGEMENT_HOLD_SEC;
    this.mutualRange = options.mutualRange ?? ENGAGEMENT_MUTUAL_RANGE;
    this.projRange = options.projRange ?? ENGAGEMENT_PROJ_RANGE;
    this.hitProjRange = options.hitProjRange ?? DEFAULT_HIT_PROJ_RANGE;

    /** @type {Map<string, { a: string, b: string, lastSeenAt: number }>} */
    this._edges = new Map();
    /** @type {Map<string, number>} */
    this._lastFireAt = new Map();
    /** @type {Map<string, number>} */
    this._lastHitAt = new Map();
  }

  /**
   * Clears all tracked engagement edges and ship fire/hit timestamps.
   */
  reset() {
    this._edges.clear();
    this._lastFireAt.clear();
    this._lastHitAt.clear();
  }

  _addOrRefreshEdge(idA, idB, nowSec) {
    const a = idA < idB ? idA : idB;
    const b = idA < idB ? idB : idA;
    const key = `${a}\0${b}`;
    const existing = this._edges.get(key);
    if (existing) {
      if (nowSec > existing.lastSeenAt) existing.lastSeenAt = nowSec;
    } else {
      this._edges.set(key, { a, b, lastSeenAt: nowSec });
    }
  }

  _hasRecentFire(shipId, nowSec) {
    const last = this._lastFireAt.get(shipId);
    return last !== undefined && (nowSec - last <= this.holdSec);
  }

  _extractLivingShips(ships) {
    /** @type {Map<string, { id: string, alliance: string, pos: { x: number, y: number, z?: number } }>} */
    const livingById = new Map();
    if (!ships) return livingById;

    const entries = Array.isArray(ships)
      ? ships.map((s) => [s?.id, s])
      : Object.entries(ships);

    for (const [key, s] of entries) {
      if (!isLivingShip(s)) continue;
      const id = s.id ?? key;
      if (id == null || id === '') continue;
      const idStr = String(id);
      livingById.set(idStr, {
        id: idStr,
        alliance: resolveAlliance(s, idStr),
        pos: s.pos,
      });
    }
    return livingById;
  }

  _pruneExpired(livingById, nowSec) {
    for (const [key, edge] of this._edges) {
      if (
        !livingById.has(edge.a) ||
        !livingById.has(edge.b) ||
        (nowSec - edge.lastSeenAt > this.holdSec)
      ) {
        this._edges.delete(key);
      }
    }
    for (const [shipId, ts] of this._lastFireAt) {
      if (!livingById.has(shipId) || (nowSec - ts > this.holdSec)) {
        this._lastFireAt.delete(shipId);
      }
    }
    for (const [shipId, ts] of this._lastHitAt) {
      if (!livingById.has(shipId) || (nowSec - ts > this.holdSec)) {
        this._lastHitAt.delete(shipId);
      }
    }
  }

  _processEvents(events, projectiles, livingById, nowSec) {
    if (!Array.isArray(events) || events.length === 0) return;

    // Pass 1: fire events so same-tick fire+hit events see up-to-date lastFireAt.
    for (const ev of events) {
      if (!ev || !FIRE_EVENT_TYPES.has(ev.type)) continue;
      const shooterId = ev.shipId != null ? String(ev.shipId) : null;
      const shooter = shooterId ? livingById.get(shooterId) : null;
      if (!shooter) continue;

      this._lastFireAt.set(shooter.id, nowSec);

      if (ev.targetId != null) {
        const target = livingById.get(String(ev.targetId));
        if (target && isHostile(shooter, target)) {
          this._addOrRefreshEdge(shooter.id, target.id, nowSec);
        }
      }
    }

    const hitProjRangeSq = this.hitProjRange * this.hitProjRange;

    // Pass 2: hit events.
    for (const ev of events) {
      if (!ev || !HIT_EVENT_TYPES.has(ev.type)) continue;
      const targetId = ev.targetId != null ? String(ev.targetId) : null;
      const target = targetId ? livingById.get(targetId) : null;
      if (!target) continue;

      this._lastHitAt.set(target.id, nowSec);

      const explicitRaw = ev.attackerId ?? ev.shipId;
      if (explicitRaw != null) {
        const attacker = livingById.get(String(explicitRaw));
        if (attacker && isHostile(attacker, target)) {
          this._addOrRefreshEdge(attacker.id, target.id, nowSec);
        }
        continue;
      }

      for (const candidate of livingById.values()) {
        if (!isHostile(candidate, target)) continue;
        let linked = this._hasRecentFire(candidate.id, nowSec);
        if (!linked && ev.pos && Array.isArray(projectiles)) {
          for (const p of projectiles) {
            if (!p || !p.pos || p.shooterId == null) continue;
            if (String(p.shooterId) !== candidate.id) continue;
            if (dist3Sq(p.pos, ev.pos) <= hitProjRangeSq) {
              linked = true;
              break;
            }
          }
        }
        if (linked) {
          this._addOrRefreshEdge(candidate.id, target.id, nowSec);
        }
      }
    }
  }

  _processProjectiles(projectiles, livingById, nowSec) {
    if (!Array.isArray(projectiles) || projectiles.length === 0) return;

    const projRangeSq = this.projRange * this.projRange;
    for (const p of projectiles) {
      if (!p || !p.pos || !p.vel || p.shooterId == null) continue;
      const shooter = livingById.get(String(p.shooterId));
      if (!shooter) continue;

      const vx = p.vel.x ?? 0;
      const vy = p.vel.y ?? 0;
      const vz = p.vel.z ?? 0;
      const speed = Math.hypot(vx, vy, vz);
      if (speed <= 1e-6) continue;

      for (const target of livingById.values()) {
        if (!isHostile(shooter, target)) continue;
        const dx = (target.pos.x ?? 0) - (p.pos.x ?? 0);
        const dy = (target.pos.y ?? 0) - (p.pos.y ?? 0);
        const dz = (target.pos.z ?? 0) - (p.pos.z ?? 0);
        const distSq = dx * dx + dy * dy + dz * dz;
        if (distSq > projRangeSq) continue;

        const dist = Math.sqrt(distSq);
        if (dist <= 1e-6) {
          this._addOrRefreshEdge(shooter.id, target.id, nowSec);
          continue;
        }
        const dot = vx * dx + vy * dy + vz * dz;
        if (dot > 0.4 * speed * dist) {
          this._addOrRefreshEdge(shooter.id, target.id, nowSec);
        }
      }
    }
  }

  _processMutualFire(livingById, nowSec) {
    const living = Array.from(livingById.values());
    const mutualRangeSq = this.mutualRange * this.mutualRange;

    for (let i = 0; i < living.length; i++) {
      const a = living[i];
      if (!this._hasRecentFire(a.id, nowSec)) continue;
      for (let j = i + 1; j < living.length; j++) {
        const b = living[j];
        if (!isHostile(a, b)) continue;
        if (!this._hasRecentFire(b.id, nowSec)) continue;
        if (dist3Sq(a.pos, b.pos) <= mutualRangeSq) {
          this._addOrRefreshEdge(a.id, b.id, nowSec);
        }
      }
    }
  }

  _buildResult() {
    /** @type {Array<[string, string]>} */
    const pairs = [];
    /** @type {Map<string, Set<string>>} */
    const adj = new Map();

    for (const edge of this._edges.values()) {
      pairs.push([edge.a, edge.b]);
      if (!adj.has(edge.a)) adj.set(edge.a, new Set());
      if (!adj.has(edge.b)) adj.set(edge.b, new Set());
      adj.get(edge.a).add(edge.b);
      adj.get(edge.b).add(edge.a);
    }

    pairs.sort((p1, p2) => cmpStr(p1[0], p2[0]) || cmpStr(p1[1], p2[1]));

    const sortedNodes = Array.from(adj.keys()).sort(cmpStr);
    /** @type {Set<string>} */
    const activeShipIds = new Set(sortedNodes);
    const visited = new Set();
    /** @type {Array<Array<string>>} */
    const clusters = [];

    for (const start of sortedNodes) {
      if (visited.has(start)) continue;
      const component = [];
      const queue = [start];
      visited.add(start);
      while (queue.length > 0) {
        const cur = queue.shift();
        component.push(cur);
        const neighbors = Array.from(adj.get(cur) || []).sort(cmpStr);
        for (const nxt of neighbors) {
          if (!visited.has(nxt)) {
            visited.add(nxt);
            queue.push(nxt);
          }
        }
      }
      component.sort(cmpStr);
      clusters.push(component);
    }

    clusters.sort((c1, c2) => cmpStr(c1[0], c2[0]));

    return {
      activeShipIds,
      pairs,
      clusters,
      hasEngagements: activeShipIds.size > 0,
    };
  }

  /**
   * Advances engagement state for the provided snapshot at timestamp `nowSec`.
   *
   * @param {object | null | undefined} snapshot
   * @param {number} nowSec
   * @returns {{ activeShipIds: Set<string>, pairs: Array<[string, string]>, clusters: Array<Array<string>>, hasEngagements: boolean }}
   */
  update(snapshot, nowSec) {
    const t = typeof nowSec === 'number' && Number.isFinite(nowSec) ? nowSec : 0;
    const livingById = this._extractLivingShips(snapshot?.ships);

    this._pruneExpired(livingById, t);
    this._processEvents(snapshot?.events, snapshot?.projectiles, livingById, t);
    this._processProjectiles(snapshot?.projectiles, livingById, t);
    this._processMutualFire(livingById, t);

    return this._buildResult();
  }
}
