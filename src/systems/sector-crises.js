/**
 * Dynamic Mid-Match "Sector Crises" (every 90s).
 * Rotates through:
 *  - subspace_array: reveals nebula-hidden ships for 25s
 *  - antimatter_salvage: station-keeping + cooled reactor for 4s grants +25% hull & drone rebuild
 *  - anomaly_koth: King-of-the-Anomaly zone grants +25% reactor output surge while holding
 */

export const CRISIS_INTERVAL_SEC = 90;
export const CRISIS_TYPES = Object.freeze([
  'subspace_array',
  'antimatter_salvage',
  'anomaly_koth',
]);

export function createCrisisManager(seed = 12345) {
  return {
    seed,
    nextCrisisIn: CRISIS_INTERVAL_SEC,
    rotationIndex: 0,
    active: null,
    history: [],
  };
}

function sampleCrisisPos(sector, rng = Math.random) {
  const arenaR = sector?.arenaRadius || 7875;
  const minR = 700;
  const maxR = Math.max(1400, arenaR * 0.55);
  const angle = rng() * Math.PI * 2;
  const dist = minR + rng() * (maxR - minR);
  return {
    x: Math.round(Math.cos(angle) * dist * 10) / 10,
    y: Math.round(Math.sin(angle) * dist * 10) / 10,
    z: Math.round((rng() * 2 - 1) * 180 * 10) / 10,
  };
}

export function triggerNextCrisis(mgr, sector, rng = Math.random) {
  if (!mgr) return null;
  const type = CRISIS_TYPES[mgr.rotationIndex % CRISIS_TYPES.length];
  mgr.rotationIndex += 1;

  if (type === 'subspace_array') {
    mgr.active = {
      type,
      label: 'SUBSPACE SENSOR ARRAY',
      detail: 'ALL NEBULA STEALTH DISRUPTED',
      remaining: 25,
      duration: 25,
      pos: null,
      radius: 0,
      revealAllNebula: true,
      holdTimers: {},
      holderId: null,
      holderAlliance: null,
    };
  } else if (type === 'antimatter_salvage') {
    mgr.active = {
      type,
      label: 'ANTIMATTER SALVAGE POD',
      detail: 'HOLD 4S WITH COOLED REACTOR FOR +25% HULL & DRONES',
      remaining: 30,
      duration: 30,
      pos: sampleCrisisPos(sector, rng),
      radius: 350,
      holdRequired: 4,
      holdTimers: {},
      revealAllNebula: false,
      holderId: null,
      holderAlliance: null,
    };
  } else {
    mgr.active = {
      type: 'anomaly_koth',
      label: 'ANOMALY KING OF THE HILL',
      detail: 'HOLD ZONE FOR +25% REACTOR SURGE',
      remaining: 30,
      duration: 30,
      pos: sampleCrisisPos(sector, rng),
      radius: 400,
      holdTimers: {},
      revealAllNebula: false,
      holderId: null,
      holderAlliance: null,
    };
  }

  mgr.history.push(type);
  return mgr.active;
}

export function stepCrisisManager(mgr, ships = [], sector = null, dt = 1 / 60, rng = Math.random) {
  const events = [];
  const reactorBonuses = {};
  if (!mgr) return { events, reactorBonuses };

  if (!mgr.active) {
    mgr.nextCrisisIn -= dt;
    if (mgr.nextCrisisIn <= 0) {
      const started = triggerNextCrisis(mgr, sector, rng);
      mgr.nextCrisisIn = CRISIS_INTERVAL_SEC;
      if (started) {
        events.push({
          type: 'crisis_started',
          crisisType: started.type,
          label: started.label,
          detail: started.detail,
          pos: started.pos ? { ...started.pos } : null,
          radius: started.radius || 0,
          duration: started.duration,
        });
      }
    }
    return { events, reactorBonuses };
  }

  const c = mgr.active;
  c.remaining = Math.max(0, c.remaining - dt);

  if (c.type === 'antimatter_salvage' && c.pos) {
    for (const ship of ships) {
      if (!ship || ship.destroyed || (ship.hullHp !== undefined && ship.hullHp <= 0) || !ship.body?.pos) continue;
      const d = Math.hypot(
        ship.body.pos.x - c.pos.x,
        ship.body.pos.y - c.pos.y,
        (ship.body.pos.z || 0) - (c.pos.z || 0)
      );
      const cooled = ship.powerMap?.reactorCooled !== false;
      if (d <= c.radius && cooled) {
        c.holdTimers[ship.id] = (c.holdTimers[ship.id] || 0) + dt;
        if (c.holdTimers[ship.id] >= (c.holdRequired || 4)) {
          // Award +25% hull repair and drone rebuild
          const healAmt = Math.round((ship.maxHullHp || 1000) * 0.25);
          ship.hullHp = Math.min(ship.maxHullHp || 1000, (ship.hullHp || 0) + healAmt);
          if (ship.body) ship.body.hullHp = ship.hullHp;
          if (ship.drones && Array.isArray(ship.drones.drones)) {
            for (const dr of ship.drones.drones) {
              if (dr) {
                dr.hp = dr.maxHp || 100;
                dr.destroyed = false;
                dr.state = dr.state === 'destroyed' ? 'idle' : dr.state;
              }
            }
          }
          events.push({
            type: 'crisis_completed',
            crisisType: c.type,
            winnerId: ship.id,
            alliance: ship.alliance || ship.team || ship.id,
            pos: { ...c.pos },
          });
          mgr.active = null;
          return { events, reactorBonuses };
        }
      } else {
        c.holdTimers[ship.id] = Math.max(0, (c.holdTimers[ship.id] || 0) - dt * 0.5);
      }
    }
  } else if (c.type === 'anomaly_koth' && c.pos) {
    const insideAlliances = new Set();
    const insideShips = [];
    for (const ship of ships) {
      if (!ship || ship.destroyed || (ship.hullHp !== undefined && ship.hullHp <= 0) || !ship.body?.pos) continue;
      const d = Math.hypot(
        ship.body.pos.x - c.pos.x,
        ship.body.pos.y - c.pos.y,
        (ship.body.pos.z || 0) - (c.pos.z || 0)
      );
      if (d <= c.radius) {
        insideAlliances.add(ship.alliance || ship.team || ship.id);
        insideShips.push(ship);
      }
    }
    if (insideAlliances.size === 1 && insideShips.length > 0) {
      c.holderId = insideShips[0].id;
      c.holderAlliance = [...insideAlliances][0];
      for (const s of insideShips) {
        reactorBonuses[s.id] = 0.25;
      }
    } else {
      c.holderId = null;
      c.holderAlliance = null;
    }
  }

  if (c.remaining <= 0) {
    events.push({
      type: 'crisis_expired',
      crisisType: c.type,
      pos: c.pos ? { ...c.pos } : null,
    });
    mgr.active = null;
  }

  return { events, reactorBonuses };
}

export function serializeCrisis(mgr) {
  if (!mgr) return null;
  const c = mgr.active;
  return {
    nextCrisisIn: Math.round((mgr.nextCrisisIn || 0) * 10) / 10,
    active: c
      ? {
          type: c.type,
          label: c.label,
          detail: c.detail,
          remaining: Math.round((c.remaining || 0) * 10) / 10,
          duration: c.duration,
          pos: c.pos ? { ...c.pos } : null,
          radius: c.radius || 0,
          revealAllNebula: Boolean(c.revealAllNebula),
          holderId: c.holderId || null,
          holderAlliance: c.holderAlliance || null,
          holdTimers: c.holdTimers || {},
        }
      : null,
  };
}
