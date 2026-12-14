/**
 * BROADSIDE HYPERION - WI-15: renderer liveries and multi-ship tests (headless).
 */
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { SpaceRenderer, buildShipMesh3D, isThreeAllianceView } from '../../public/js/renderer.js';

function headlessCanvas() {
  return {
    width: 1280,
    height: 720,
    clientWidth: 1280,
    clientHeight: 720,
    getContext: () => null,
    getBoundingClientRect: () => ({ width: 1280, height: 720, left: 0, top: 0 }),
  };
}

function ship(id, x, extra = {}) {
  return {
    id, hullClass: 'rocinante', pos: { x, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 },
    angle: 0, pitch: 0, rollAngle: 0, hullHp: 600, maxHullHp: 600, ...extra,
  };
}

function recordingCtx() {
  const fills = [];
  const strokes = [];
  const target = {};
  const ctx = new Proxy(target, {
    get(t, prop) {
      if (prop in t) return t[prop];
      if (prop === 'createRadialGradient' || prop === 'createLinearGradient') return undefined;
      return () => {};
    },
    set(t, prop, value) {
      if (prop === 'fillStyle') fills.push(value);
      if (prop === 'strokeStyle') strokes.push(value);
      t[prop] = value;
      return true;
    },
  });
  return { ctx, fills, strokes };
}

describe('WI-15 livery keys', () => {
  it('buildShipMesh3D reads colours from the registry for all three alliances (unknown -> alpha)', () => {
    expect(buildShipMesh3D('rocinante', 'alpha').engineLight.color.getHex()).toBe(0x38bdf8);
    expect(buildShipMesh3D('rocinante', 'omega').engineLight.color.getHex()).toBe(0xf43f5e);
    expect(buildShipMesh3D('rocinante', 'sigma').engineLight.color.getHex()).toBe(0x14b8a6);
    expect(buildShipMesh3D('rocinante', 'bogus').engineLight.color.getHex()).toBe(0x38bdf8);
  });

  it('alpha_2 gets the alpha livery and omega_2 the omega livery', () => {
    const r = new SpaceRenderer(headlessCanvas());
    r.syncShips3D({
      alpha_1: ship('alpha_1', -100), alpha_2: ship('alpha_2', -50),
      omega_1: ship('omega_1', 100), omega_2: ship('omega_2', 50),
    }, {}, 0.016);
    expect(r.shipMeshes.get('alpha_2').userData.liveryTeam).toBe('alpha');
    expect(r.shipMeshes.get('alpha_2').engineLight.color.getHex()).toBe(0x38bdf8);
    expect(r.shipMeshes.get('omega_2').userData.liveryTeam).toBe('omega');
    expect(r.shipMeshes.get('omega_2').engineLight.color.getHex()).toBe(0xf43f5e);
  });

  it('a sigma ship mesh uses the sigma colour', () => {
    const r = new SpaceRenderer(headlessCanvas());
    r.syncShips3D({ sigma_1: ship('sigma_1', 0) }, {}, 0.016);
    expect(r.shipMeshes.get('sigma_1').userData.liveryTeam).toBe('sigma');
    expect(r.shipMeshes.get('sigma_1').engineLight.color.getHex()).toBe(0x14b8a6);
  });

  it('ffa cycles alpha/omega/sigma by ship order index', () => {
    const r = new SpaceRenderer(headlessCanvas());
    r.syncShips3D(
      { ship_1: ship('ship_1', 0), ship_2: ship('ship_2', 10), ship_3: ship('ship_3', 20), ship_4: ship('ship_4', 30) },
      { matchMode: 'ffa', shipOrder: ['ship_1', 'ship_2', 'ship_3', 'ship_4'] },
      0.016,
    );
    expect(['ship_1', 'ship_2', 'ship_3', 'ship_4'].map((k) => r.shipMeshes.get(k).userData.liveryTeam))
      .toEqual(['alpha', 'omega', 'sigma', 'alpha']);
  });

  it('1v1 alpha/omega keyed ships (no id field) keep the legacy liveries', () => {
    const r = new SpaceRenderer(headlessCanvas());
    const a = ship('x', 0); delete a.id;
    const o = ship('y', 10); delete o.id;
    r.syncShips3D({ alpha: a, omega: o }, {}, 0.016);
    expect(r.shipMeshes.get('alpha').engineLight.color.getHex()).toBe(0x38bdf8);
    expect(r.shipMeshes.get('omega').engineLight.color.getHex()).toBe(0xf43f5e);
  });
});

describe('WI-15 stale ship pruning', () => {
  it('removes meshes and per-ship trackers for ships no longer in the snapshot', () => {
    const r = new SpaceRenderer(headlessCanvas());
    r.syncShips3D({ alpha_1: ship('alpha_1', 0), omega_1: ship('omega_1', 10), omega_2: ship('omega_2', 20) }, {}, 0.016);
    const gone = r.shipMeshes.get('omega_2');
    r.scene.add(gone);
    r._shipHyperspaceStates.set('omega_2', 'ready');
    r.explodedShips.add('omega_2');
    r._pruneStaleShips3D({ alpha_1: ship('alpha_1', 0), omega_1: ship('omega_1', 10) });
    expect([...r.shipMeshes.keys()].sort()).toEqual(['alpha_1', 'omega_1']);
    expect(gone.parent).toBeNull();
    expect(r._shipHyperspaceStates.has('omega_2')).toBe(false);
    expect(r.explodedShips.has('omega_2')).toBe(false);
  });

  it('rebuilds the mesh when the livery changes and keeps shared hull geometry alive', () => {
    const r = new SpaceRenderer(headlessCanvas());
    r.syncShips3D({ ship_1: ship('ship_1', 0) }, { matchMode: 'ffa', shipOrder: ['ship_1'] }, 0.016);
    const first = r.shipMeshes.get('ship_1');
    expect(first.userData.liveryTeam).toBe('alpha');
    r.syncShips3D({ ship_1: ship('ship_1', 0) }, { matchMode: 'ffa', shipOrder: ['ship_0', 'ship_1'] }, 0.016);
    const second = r.shipMeshes.get('ship_1');
    expect(second).not.toBe(first);
    expect(second.userData.liveryTeam).toBe('omega');
  });
});

describe('WI-15 hostile raycasts', () => {
  it('picks the nearest hostile ship among several and ignores allies', () => {
    const r = new SpaceRenderer(headlessCanvas());
    const snap = {
      ships: {
        alpha_1: ship('alpha_1', 0),
        alpha_2: ship('alpha_2', 600),
        omega_1: ship('omega_1', 2000),
        omega_2: ship('omega_2', 1000),
      },
    };
    const ray = new THREE.Ray(new THREE.Vector3(-500, 0, 0), new THREE.Vector3(1, 0, 0));
    expect(r._pickHostileShipOnRay(ray, snap, 'alpha_1')).toBe(snap.ships.omega_2);
    const ray2 = new THREE.Ray(new THREE.Vector3(-500, 0, 0), new THREE.Vector3(1, 0, 0));
    snap.ships.omega_2.destroyed = true;
    expect(r._pickHostileShipOnRay(ray2, snap, 'alpha_1')).toBe(snap.ships.omega_1);
  });
});

describe('WI-15 three-alliance colours', () => {
  const snap3 = () => ({
    matchMode: '1v1v1',
    sector: { arenaRadius: 7875 },
    ships: {
      alpha: ship('alpha', 0, { alliance: 'alpha' }),
      omega: ship('omega', 500, { alliance: 'omega' }),
      sigma: ship('sigma', -500, { alliance: 'sigma' }),
    },
  });

  it('detects 3-alliance views by mode or by alliances present', () => {
    expect(isThreeAllianceView('1v1v1', [])).toBe(true);
    expect(isThreeAllianceView('2v2', [ship('alpha_1', 0), ship('omega_1', 0)])).toBe(false);
    expect(isThreeAllianceView(undefined, [ship('alpha_1', 0), ship('omega_1', 0), ship('sigma_1', 0)])).toBe(true);
  });

  it('minimap draws hostiles in their alliance colour (sigma teal, omega rose)', () => {
    const { ctx, fills } = recordingCtx();
    const canvas = { width: 200, height: 200, getContext: () => ctx };
    SpaceRenderer.renderArenaMiniMap(canvas, snap3(), 'alpha');
    expect(fills).toContain('#14b8a6');
    expect(fills).toContain('#f43f5e');
  });

  it('minimap own colour comes from the own alliance (sigma own ship is teal)', () => {
    const { ctx, fills, strokes } = recordingCtx();
    const canvas = { width: 200, height: 200, getContext: () => ctx };
    const s = snap3();
    s.matchMode = '1v1';
    s.ships = { sigma_1: ship('sigma_1', 0, { alliance: 'sigma' }) };
    SpaceRenderer.renderArenaMiniMap(canvas, s, 'sigma_1');
    expect([...fills, ...strokes]).toContain('#14b8a6');
  });

  it('2-alliance minimap is unchanged: ally blue, hostile rose', () => {
    const { ctx, fills } = recordingCtx();
    const canvas = { width: 200, height: 200, getContext: () => ctx };
    const s = {
      matchMode: '2v2',
      sector: { arenaRadius: 7875 },
      ships: {
        alpha_1: ship('alpha_1', 0), alpha_2: ship('alpha_2', 200),
        omega_1: ship('omega_1', 800),
      },
    };
    SpaceRenderer.renderArenaMiniMap(canvas, s, 'alpha_1');
    expect(fills).toContain('#38bdf8');
    expect(fills).toContain('#f43f5e');
    expect(fills).not.toContain('#14b8a6');
  });

  it('edge indicators use alliance colours only in 3-alliance views', () => {
    const r = new SpaceRenderer(headlessCanvas());
    r.camera3d = null;
    const me = ship('alpha_1', 0, { alliance: 'alpha' });
    const sig = ship('sigma_1', 4000, { alliance: 'sigma' });
    const om = ship('omega_1', -4000, { alliance: 'omega' });
    const out = r.projectShipsToViewportEdges(me, [sig, om], null, { width: 1280, height: 720 }, '1v1v1');
    expect(out.length).toBeGreaterThan(0);
    for (const e of out) {
      expect(e.color).toBe(e.shipId === 'sigma_1' ? '#14b8a6' : '#f43f5e');
    }
    const two = r.projectShipsToViewportEdges(me, [om], null, { width: 1280, height: 720 }, '1v1');
    expect(two.length).toBeGreaterThan(0);
    for (const e of two) expect(e.color).toBe('#f43f5e');
  });
});

describe('WI-15 replay focus (D34a)', () => {
  function twoVsTwo(extra = {}) {
    return {
      state: 'gameover', replayActive: true, replayPass: 1, replayProgress: 0.1, tick: 10,
      matchMode: '2v2', winner: 'alpha',
      ships: {
        alpha_1: ship('alpha_1', -6000),
        omega_1: ship('omega_1', 6000, { destroyed: true, hullHp: 0 }),
        alpha_2: ship('alpha_2', 100),
        omega_2: ship('omega_2', 400, { destroyed: true, hullHp: 0 }),
      },
      events: [],
      ...extra,
    };
  }

  it('resolves killer/victim from replayFocus', () => {
    const r = new SpaceRenderer(headlessCanvas());
    const snap = twoVsTwo({ replayFocus: { killerId: 'alpha_2', victimId: 'omega_2' } });
    const f = r._resolveReplayFocus(snap, snap.ships);
    expect(f.killerId).toBe('alpha_2');
    expect(f.victim).toBe(snap.ships.omega_2);
  });

  it('falls back to the last killing_blow event, then to null', () => {
    const r = new SpaceRenderer(headlessCanvas());
    const snap = twoVsTwo({
      events: [
        { type: 'killing_blow', killerId: 'alpha_1', victimId: 'omega_1' },
        { type: 'killing_blow', killerId: 'alpha_2', victimId: 'omega_2' },
      ],
    });
    expect(r._resolveReplayFocus(snap, snap.ships).victimId).toBe('omega_2');
    expect(r._resolveReplayFocus(twoVsTwo(), twoVsTwo().ships)).toBeNull();
    const bad = twoVsTwo({ replayFocus: { killerId: 'ghost', victimId: 'omega_2' } });
    expect(r._resolveReplayFocus(bad, bad.ships)).toBeNull();
  });

  it('frames the focused pair (alpha_2 killed omega_2), not the distant first two ships', () => {
    const framed = (extra) => {
      const r = new SpaceRenderer(headlessCanvas());
      r.updateBsgReplayCamera3D(twoVsTwo(extra), 1 / 60);
      return r.camera3d.position.clone();
    };
    const focused = framed({ replayFocus: { killerId: 'alpha_2', victimId: 'omega_2' } });
    const legacy = framed({});
    const pairCenter = new THREE.Vector3(250, 0, 0);
    expect(focused.distanceTo(pairCenter)).toBeLessThan(legacy.distanceTo(pairCenter));
    expect(focused.distanceTo(pairCenter)).toBeLessThan(3000);
  });
});
