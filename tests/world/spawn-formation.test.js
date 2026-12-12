import { describe, it, expect } from 'vitest';
import {
  computeSpawnFormation,
  generateSector,
  SPAWN_SAFE_RADIUS,
  KM_TRANSPORT_POS,
} from '../../src/world/sector-generator.js';

const R = 3300;
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

function layout(spec) {
  const out = [];
  for (const [alliance, n] of Object.entries(spec)) {
    for (let slot = 0; slot < n; slot++) out.push({ shipId: `${alliance}_${slot}`, alliance, slot });
  }
  return out;
}

function checkSpread(allianceLayout, pts) {
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) expect(dist(pts[i], pts[j])).toBeGreaterThanOrEqual(400);
  }
  const leaders = {};
  allianceLayout.forEach((e, i) => { if (e.slot === 0) leaders[e.alliance] = pts[i]; });
  allianceLayout.forEach((e, i) => expect(dist(pts[i], leaders[e.alliance])).toBeLessThanOrEqual(2000));
}

describe('computeSpawnFormation legacy output', () => {
  it('is unchanged without allianceLayout', () => {
    expect(computeSpawnFormation(2, '1v1').spawnPoints).toEqual([{ x: -R, y: 0, z: 0 }, { x: R, y: 0, z: 0 }]);
    expect(computeSpawnFormation(4, '2v2', undefined, R, {}).spawnPoints[0]).toEqual({ x: -R, y: -600, z: -120 });
    expect(computeSpawnFormation(2, '1v1').objectivePos).toBeUndefined();
    expect(generateSector(7, { matchMode: '3v3' }).objectivePos).toBeUndefined();
  });
});

describe('alliance-aware formation', () => {
  it('three-sided layout: bearings 180/300/60, leaders face the centre', () => {
    const l = layout({ alpha: 1, omega: 1, sigma: 1 });
    const f = computeSpawnFormation(3, '1v1v1', undefined, R, { allianceLayout: l });
    expect(f.spawnPoints[0]).toEqual({ x: -R, y: 0, z: 0 });
    expect(f.spawnPoints[1].x).toBeCloseTo(R * 0.5, 0);
    expect(f.spawnPoints[1].y).toBeCloseTo(-R * Math.sin(Math.PI / 3), 0);
    expect(f.spawnPoints[2].y).toBeGreaterThan(0);
    expect(f.spawnAngles[0]).toBeCloseTo(0, 6);
    f.spawnPoints.forEach((p, i) => {
      const toCentre = Math.atan2(-p.y, -p.x);
      expect(Math.cos(f.spawnAngles[i] - toCentre)).toBeCloseTo(1, 5);
    });
    checkSpread(l, f.spawnPoints);
  });

  it('assigns points per alliance even when interleaved and uneven', () => {
    const l = [
      { shipId: 'alpha', alliance: 'A', slot: 0 },
      { shipId: 'omega', alliance: 'B', slot: 0 },
      { shipId: 'sigma', alliance: 'C', slot: 0 },
      { shipId: 'alpha_2', alliance: 'A', slot: 1 },
      { shipId: 'omega_2', alliance: 'B', slot: 1 },
      { shipId: 'alpha_3', alliance: 'A', slot: 2 },
    ];
    const f = computeSpawnFormation(6, '2v2v2', undefined, R, { allianceLayout: l });
    expect(f.spawnPoints).toHaveLength(6);
    checkSpread(l, f.spawnPoints);
    // alliance A all on the -X side, alliance B all on the +x/-y side
    [0, 3, 5].forEach((i) => expect(f.spawnPoints[i].x).toBeLessThan(-R + 100));
    [1, 4].forEach((i) => expect(f.spawnPoints[i].y).toBeLessThan(0));
  });

  it('two alliances: first at -X, second at +X, up to 6 per side spread out', () => {
    const l = layout({ A: 6, B: 6 });
    const f = computeSpawnFormation(12, '3v3', undefined, R, { allianceLayout: l });
    checkSpread(l, f.spawnPoints);
    l.forEach((e, i) => {
      if (e.alliance === 'A') expect(f.spawnPoints[i].x).toBeLessThan(0);
      else expect(f.spawnPoints[i].x).toBeGreaterThan(0);
    });
  });

  it('kobayashi_maru returns objectivePos', () => {
    const l = layout({ heroes: 3 });
    const f = computeSpawnFormation(3, 'kobayashi_maru', undefined, R, { allianceLayout: l });
    expect(f.objectivePos).toEqual(KM_TRANSPORT_POS);
    expect(f.objectivePos).toEqual({ x: 900, y: 0, z: 0 });
    checkSpread(l, f.spawnPoints);
  });

  it('generateSector passes the layout through and keeps clearance around all points', () => {
    const l = layout({ heroes: 3 });
    const sector = generateSector(4242, { matchMode: 'kobayashi_maru', allianceLayout: l });
    expect(sector.spawnPoints).toHaveLength(3);
    expect(sector.objectivePos).toEqual({ x: 900, y: 0, z: 0 });
    const pts = [...sector.spawnPoints, sector.objectivePos];
    const ents = [
      ...sector.asteroids.map((a) => ({ pos: a.pos, r: a.radius * 1.2 })),
      ...sector.gravityWells.map((w) => ({ pos: w.pos, r: 0 })),
      { pos: sector.munitionsDerelict.pos, r: sector.munitionsDerelict.radius },
    ];
    for (const e of ents) {
      for (const p of pts) {
        expect(dist({ z: 0, ...e.pos }, p) - e.r).toBeGreaterThanOrEqual(SPAWN_SAFE_RADIUS - 1);
      }
    }
  });

  it('three-alliance sector keeps clearance around every formation point', () => {
    const l = layout({ a: 2, b: 2, c: 2 });
    const sector = generateSector(99, { matchMode: '2v2v2', allianceLayout: l });
    expect(sector.spawnPoints).toHaveLength(6);
    for (const a of sector.asteroids) {
      for (const p of sector.spawnPoints) {
        expect(dist({ z: 0, ...a.pos }, p) - a.radius * 1.2).toBeGreaterThanOrEqual(SPAWN_SAFE_RADIUS - 1);
      }
    }
  });
});
