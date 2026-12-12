import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

import * as hullIndex from '../../shared/hulls/index.js';
import {
  CANONICAL_HULL_IDS,
  WIRE_HULL_ALIASES,
  HULL_ID_TO_WIRE,
  HULL_REGISTRY,
  resolveHullKey,
  toWireHullKey,
  getHullDescriptor,
  hullHasShields,
  hullHasRailgun,
  hullHasLasers,
  hullHasFlak,
  hullHasDualFlak,
  hullHasHyperspace,
  getHullGridTopology,
  getHullFtlLabel,
} from '../../shared/hulls/hull-registry.js';
import { HULL_CLASSES } from '../../src/physics/constants.js';
import { ShieldSystem } from '../../src/combat/shields.js';
import { getGridConfigForHull } from '../../src/systems/grid-10x10.js';
import { createAppServer } from '../../src/server/app.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../..');

function fetchGet(port, reqPath) {
  return new Promise((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port, path: reqPath }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}

describe('Slice 3a: /shared/hulls Single Source of Truth', () => {
  it('re-exports the full hull-registry API from shared/hulls/index.js with zero Three/DOM/src/public imports', () => {
    expect(hullIndex.CANONICAL_HULL_IDS).toBe(CANONICAL_HULL_IDS);
    expect(hullIndex.WIRE_HULL_ALIASES).toBe(WIRE_HULL_ALIASES);
    expect(hullIndex.HULL_ID_TO_WIRE).toBe(HULL_ID_TO_WIRE);
    expect(hullIndex.HULL_REGISTRY).toBe(HULL_REGISTRY);
    expect(hullIndex.resolveHullKey).toBe(resolveHullKey);
    expect(hullIndex.toWireHullKey).toBe(toWireHullKey);
    expect(hullIndex.getHullDescriptor).toBe(getHullDescriptor);

    const regSource = fs.readFileSync(path.join(rootDir, 'shared/hulls/hull-registry.js'), 'utf8');
    expect(regSource).not.toMatch(/from\s+['"][^'"]*(three|src\/|public\/)/i);
    expect(regSource).not.toMatch(/\b(document|window)\b/);
  });

  it('resolves all 5 canonical hull IDs and wire aliases bidirectionally and defaults unknowns to nebulon_b', () => {
    expect(CANONICAL_HULL_IDS).toEqual(['rocinante', 'nebulon_b', 'yamato', 'galactica', 'nx01']);
    expect(WIRE_HULL_ALIASES).toEqual({
      corvette: 'rocinante',
      frigate: 'nebulon_b',
      dreadnought: 'yamato',
      battlestar: 'galactica',
      nx01: 'nx01',
    });
    expect(HULL_ID_TO_WIRE).toEqual({
      rocinante: 'corvette',
      nebulon_b: 'frigate',
      yamato: 'dreadnought',
      galactica: 'battlestar',
      nx01: 'nx01',
    });

    for (const [wire, canonical] of Object.entries(WIRE_HULL_ALIASES)) {
      expect(resolveHullKey(wire)).toBe(canonical);
      expect(resolveHullKey(canonical)).toBe(canonical);
      expect(toWireHullKey(canonical)).toBe(wire);
      expect(toWireHullKey(wire)).toBe(wire);
      expect(getHullDescriptor(wire)).toBe(getHullDescriptor(canonical));
      expect(getHullDescriptor(wire).id).toBe(canonical);
      expect(getHullDescriptor(wire).wireKey).toBe(wire);
    }

    for (const unknown of ['', null, undefined, 'unknown_ship', 42]) {
      expect(resolveHullKey(unknown)).toBe('nebulon_b');
      expect(toWireHullKey(unknown)).toBe('frigate');
      expect(getHullDescriptor(unknown).id).toBe('nebulon_b');
    }
  });

  it('provides accurate capability descriptors and helper functions for every hull', () => {
    expect(hullHasShields('corvette')).toBe(false);
    expect(hullHasShields('frigate')).toBe(true);
    expect(hullHasShields('dreadnought')).toBe(true);
    expect(hullHasShields('battlestar')).toBe(false);
    expect(hullHasShields('nx01')).toBe(false);

    expect(hullHasLasers('rocinante')).toBe(false);
    expect(hullHasLasers('nebulon_b')).toBe(true);
    expect(hullHasLasers('yamato')).toBe(true);
    expect(hullHasLasers('galactica')).toBe(true);
    expect(hullHasLasers('nx01')).toBe(true);

    expect(hullHasRailgun('corvette')).toBe(true);
    expect(hullHasRailgun('frigate')).toBe(true);
    expect(hullHasRailgun('dreadnought')).toBe(true);
    expect(hullHasRailgun('battlestar')).toBe(false);
    expect(hullHasRailgun('nx01')).toBe(false);

    expect(hullHasFlak('corvette')).toBe(true);
    expect(hullHasFlak('frigate')).toBe(true);
    expect(hullHasFlak('dreadnought')).toBe(true);
    expect(hullHasFlak('battlestar')).toBe(true);
    expect(hullHasFlak('nx01')).toBe(false);

    expect(hullHasDualFlak('corvette')).toBe(false);
    expect(hullHasDualFlak('frigate')).toBe(false);
    expect(hullHasDualFlak('dreadnought')).toBe(true);
    expect(hullHasDualFlak('battlestar')).toBe(true);
    expect(hullHasDualFlak('nx01')).toBe(false);

    expect(hullHasHyperspace('corvette')).toBe(false);
    expect(hullHasHyperspace('frigate')).toBe(true);
    expect(hullHasHyperspace('dreadnought')).toBe(true);
    expect(hullHasHyperspace('battlestar')).toBe(true);
    expect(hullHasHyperspace('nx01')).toBe(true);

    expect(getHullGridTopology('corvette')).toBe('single_14x10');
    expect(getHullGridTopology('frigate')).toBe('single_14x10');
    expect(getHullGridTopology('dreadnought')).toBe('dual_21x11');
    expect(getHullGridTopology('battlestar')).toBe('dual_21x11');
    expect(getHullGridTopology('nx01')).toBe('single_14x10');

    expect(getHullFtlLabel('corvette')).toBe('HYPERSPACE');
    expect(getHullFtlLabel('frigate')).toBe('HYPERSPACE');
    expect(getHullFtlLabel('dreadnought')).toBe('HYPERSPACE');
    expect(getHullFtlLabel('battlestar')).toBe('HYPERSPACE');
    expect(getHullFtlLabel('nx01')).toBe('GO TO WARP');
  });

  it('maintains 100% parity with HULL_CLASSES, getGridConfigForHull, and ShieldSystem', () => {
    for (const canonicalId of CANONICAL_HULL_IDS) {
      const desc = getHullDescriptor(canonicalId);
      const wireKey = desc.wireKey;
      const hull = HULL_CLASSES[wireKey];
      expect(hull, `Missing HULL_CLASSES.${wireKey}`).toBeDefined();

      expect(desc.grid.poolCap).toBe(hull.maxReactorPower);
      expect(desc.weapons.torpedoMax).toBe(hull.maxTorpedoes);
      expect(desc.weapons.torpedoCooldownSec).toBe(hull.torpedoCooldownSec ?? (wireKey === 'corvette' ? 0 : wireKey === 'frigate' ? 2.0 : 3.0));
      expect(desc.weapons.torpedoDamageMult).toBe(hull.torpedoDamageMultiplier ?? 1.0);
      expect(desc.weapons.torpedoSpeedMult).toBe(hull.torpedoSpeedMultiplier ?? 1.0);
      expect(desc.weapons.hasRailgun).toBe(hull.hasRailgun !== false);
      expect(desc.weapons.hasLasers).toBe(hull.hasLasers !== false && wireKey !== 'corvette');
      expect(desc.weapons.hasFlak).toBe(hull.hasFlak !== false);
      expect(desc.weapons.dualFlak).toBe(Boolean(hull.dualFlak));
      const isHullWaveMotion = Boolean(
        hull.mainGun &&
        (hull.mainGun.isWaveMotionGun === true ||
          hull.mainGun.waveMotion === true ||
          (hull.mainGun.isWaveMotionGun !== false && wireKey === 'dreadnought'))
      );
      expect(desc.weapons.isWaveMotionGun).toBe(isHullWaveMotion);
      expect(desc.ftl.enabled).toBe(hull.hasHyperspace !== false);
      expect(desc.ftl.rebootScale).toBe(hull.hyperspaceRebootScale ?? 1.0);
      expect(desc.shields.enabled).toBe(hull.hasShields !== false);

      const gridCfg = getGridConfigForHull(wireKey);
      expect(desc.grid.isDualGrid).toBe(gridCfg.isDualGrid);
      expect(desc.grid.rows).toBe(gridCfg.rows);
      expect(desc.grid.cols).toBe(gridCfg.cols);
      expect(desc.grid.poolCap).toBe(gridCfg.baseResourcePool);

      const shieldsFromWire = new ShieldSystem(wireKey);
      const shieldsFromCanonical = new ShieldSystem(canonicalId);
      expect(shieldsFromWire.hasShields).toBe(desc.shields.enabled);
      expect(shieldsFromWire.maxHp).toEqual(desc.shields.maxHpByQuad);
      expect(shieldsFromCanonical.hasShields).toBe(desc.shields.enabled);
      expect(shieldsFromCanonical.maxHp).toEqual(desc.shields.maxHpByQuad);
    }
  });

  it('precaches /shared/hulls/index.js and /shared/hulls/hull-registry.js in public/sw.js without bumping CACHE_VERSION', () => {
    const sw = fs.readFileSync(path.join(rootDir, 'public/sw.js'), 'utf8');
    expect(sw).toContain("const CACHE_VERSION = 'broadside-hyperion-v1';");
    expect(sw).toContain("'/shared/hulls/index.js'");
    expect(sw).toContain("'/shared/hulls/hull-registry.js'");
  });

  describe('Express static /shared mount', () => {
    let appServer = null;
    let port = 0;

    beforeAll(async () => {
      appServer = createAppServer({ port: 0, listen: true, autoStartLoop: false });
      await new Promise((resolve) => {
        if (appServer.server.listening) {
          port = appServer.server.address().port;
          resolve();
        } else {
          appServer.server.on('listening', () => {
            port = appServer.server.address().port;
            resolve();
          });
        }
      });
    });

    afterAll(async () => {
      if (appServer?.close) await appServer.close();
    });

    it('serves /shared/hulls/hull-registry.js and /shared/hulls/index.js with HTTP 200', async () => {
      const regRes = await fetchGet(port, '/shared/hulls/hull-registry.js');
      expect(regRes.statusCode).toBe(200);
      expect(regRes.body).toContain('HULL_REGISTRY');

      const idxRes = await fetchGet(port, '/shared/hulls/index.js');
      expect(idxRes.statusCode).toBe(200);
      expect(idxRes.body).toContain("export * from './hull-registry.js'");
    });
  });
});
