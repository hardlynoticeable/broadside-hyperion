import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

import * as hullIndex from '../../shared/hulls/index.js';
import {
  CANONICAL_HULL_IDS,
  LEGACY_HULL_ALIASES,
  HULL_ID_TO_LEGACY,
  HULL_REGISTRY,
  resolveHullKey,
  canonicalHullKey,
  getHullClassTag,
  seedHullKey,
  toLegacyHullKey,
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
import { getGridConfigForHull } from '../../src/systems/conduit-grid.js';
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
    expect(hullIndex.LEGACY_HULL_ALIASES).toBe(LEGACY_HULL_ALIASES);
    expect(hullIndex.HULL_ID_TO_LEGACY).toBe(HULL_ID_TO_LEGACY);
    expect(Object.keys(hullIndex).filter((k) => /wire/i.test(k))).toEqual([]);
    expect(hullIndex.HULL_REGISTRY).toBe(HULL_REGISTRY);
    expect(hullIndex.resolveHullKey).toBe(resolveHullKey);
    expect(hullIndex.toLegacyHullKey).toBe(toLegacyHullKey);
    expect(hullIndex.canonicalHullKey).toBe(canonicalHullKey);
    expect(hullIndex.seedHullKey).toBe(seedHullKey);
    expect(hullIndex.getHullDescriptor).toBe(getHullDescriptor);

    const regSource = fs.readFileSync(path.join(rootDir, 'shared/hulls/hull-registry.js'), 'utf8');
    expect(regSource).not.toMatch(/from\s+['"][^'"]*(three|src\/|public\/)/i);
    expect(regSource).not.toMatch(/\b(document|window)\b/);
  });

  it('resolves all 5 canonical hull IDs and wire aliases bidirectionally and defaults unknowns to nebulon_b', () => {
    expect(CANONICAL_HULL_IDS).toEqual(['rocinante', 'nebulon_b', 'yamato', 'galactica', 'nx01']);
    expect(LEGACY_HULL_ALIASES).toEqual({
      corvette: 'rocinante',
      frigate: 'nebulon_b',
      dreadnought: 'yamato',
      battlestar: 'galactica',
      nx01: 'nx01',
    });
    expect(HULL_ID_TO_LEGACY).toEqual({
      rocinante: 'corvette',
      nebulon_b: 'frigate',
      yamato: 'dreadnought',
      galactica: 'battlestar',
      nx01: 'nx01',
    });

    for (const [legacy, canonical] of Object.entries(LEGACY_HULL_ALIASES)) {
      expect(resolveHullKey(legacy)).toBe(canonical);
      expect(canonicalHullKey(legacy)).toBe(canonical);
      expect(seedHullKey(canonical)).toBe(legacy);
      expect(seedHullKey(legacy)).toBe(legacy);
      expect(resolveHullKey(canonical)).toBe(canonical);
      expect(toLegacyHullKey(canonical)).toBe(legacy);
      expect(toLegacyHullKey(legacy)).toBe(legacy);
      expect(getHullDescriptor(legacy)).toBe(getHullDescriptor(canonical));
      expect(getHullDescriptor(legacy).id).toBe(canonical);
      expect(getHullDescriptor(legacy).legacyKey).toBe(legacy);
    }

    for (const unknown of ['', null, undefined, 'unknown_ship', 42]) {
      expect(resolveHullKey(unknown)).toBe('nebulon_b');
      expect(toLegacyHullKey(unknown)).toBe('frigate');
      expect(canonicalHullKey(unknown)).toBe(unknown);
      expect(seedHullKey(unknown)).toBe(unknown);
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
      const legacyKey = desc.legacyKey;
      const hull = HULL_CLASSES[canonicalId];
      expect(hull, `Missing HULL_CLASSES.${canonicalId}`).toBeDefined();

      expect(desc.grid.poolCap).toBe(hull.maxReactorPower);
      expect(desc.weapons.torpedoMax).toBe(hull.maxTorpedoes);
      expect(desc.weapons.torpedoCooldownSec).toBe(hull.torpedoCooldownSec ?? (legacyKey === 'corvette' ? 0 : legacyKey === 'frigate' ? 2.0 : 3.0));
      expect(desc.weapons.torpedoDamageMult).toBe(hull.torpedoDamageMultiplier ?? 1.0);
      expect(desc.weapons.torpedoSpeedMult).toBe(hull.torpedoSpeedMultiplier ?? 1.0);
      expect(desc.weapons.hasRailgun).toBe(hull.hasRailgun !== false);
      expect(desc.weapons.hasLasers).toBe(hull.hasLasers !== false && legacyKey !== 'corvette');
      expect(desc.weapons.hasFlak).toBe(hull.hasFlak !== false);
      expect(desc.weapons.dualFlak).toBe(Boolean(hull.dualFlak));
      const isHullWaveMotion = Boolean(
        hull.mainGun &&
        (hull.mainGun.isWaveMotionGun === true ||
          hull.mainGun.waveMotion === true ||
          (hull.mainGun.isWaveMotionGun !== false && legacyKey === 'dreadnought'))
      );
      expect(desc.weapons.isWaveMotionGun).toBe(isHullWaveMotion);
      expect(desc.ftl.enabled).toBe(hull.hasHyperspace !== false);
      expect(desc.ftl.rebootScale).toBe(hull.hyperspaceRebootScale ?? 1.0);
      expect(desc.shields.enabled).toBe(hull.hasShields !== false);

      const gridCfg = getGridConfigForHull(canonicalId);
      expect(desc.grid.isDualGrid).toBe(gridCfg.isDualGrid);
      expect(desc.grid.rows).toBe(gridCfg.rows);
      expect(desc.grid.cols).toBe(gridCfg.cols);
      expect(desc.grid.poolCap).toBe(gridCfg.baseResourcePool);

      const shieldsFromWire = new ShieldSystem(legacyKey);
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

import {
  isHull,
  hullCap,
} from '../../shared/hulls/hull-registry.js';

describe('W1.1: registry legacy aliases, isHull, hullCap and new descriptor flags', () => {
  const LEGACY = ['corvette', 'frigate', 'dreadnought', 'battlestar', 'nx01'];
  const CANON = ['rocinante', 'nebulon_b', 'yamato', 'galactica', 'nx01'];
  const INPUTS = [...LEGACY, ...CANON, undefined, null, 'bogus'];
  const EXPECTED = {
    rocinante: { hasTurrets: false, fixedBowRailgun: true, flakModel: 'single_pdc', staggeredVolleys: false, laserLabel: 'PULSE LASERS', mainGunLabel: 'RAILGUN', mainGunShort: 'RG', classTag: 'CORVETTE', targetRadius: 25, matrixTitle: '14x10 POWER CONDUIT MATRIX' },
    nebulon_b: { hasTurrets: true, fixedBowRailgun: true, flakModel: 'single_pdc', staggeredVolleys: false, laserLabel: 'PULSE LASERS', mainGunLabel: 'RAILGUN', mainGunShort: 'RG', classTag: 'FRIGATE', targetRadius: 162, matrixTitle: '14x10 POWER CONDUIT MATRIX' },
    yamato: { hasTurrets: true, fixedBowRailgun: true, flakModel: 'dual_casemate', staggeredVolleys: false, laserLabel: 'LASER TURRETS', mainGunLabel: 'MAIN GUN', mainGunShort: 'MG', classTag: 'DREADNOUGHT', targetRadius: 176, matrixTitle: 'DUAL 10x11 DREADNOUGHT CONDUIT MATRIX' },
    galactica: { hasTurrets: true, fixedBowRailgun: false, flakModel: 'dual_pdc', staggeredVolleys: true, laserLabel: 'LASER TURRETS', mainGunLabel: 'RAILGUN', mainGunShort: 'RG', classTag: 'BATTLESTAR', targetRadius: 195, matrixTitle: 'DUAL 10x11 BATTLESTAR CONDUIT MATRIX' },
    nx01: { hasTurrets: true, fixedBowRailgun: false, flakModel: 'none', staggeredVolleys: false, laserLabel: 'PHASE CANNONS', mainGunLabel: 'RAILGUN', mainGunShort: 'RG', classTag: 'NX01', targetRadius: 112, matrixTitle: '14x10 POWER CONDUIT MATRIX' },
  };

  it('legacy aliases map both ways, descriptors carry only legacyKey and the retired wire names are gone', () => {
    for (const id of CANON) {
      const d = getHullDescriptor(id);
      expect(d.legacyKey).toBe(HULL_ID_TO_LEGACY[id]);
      expect(Object.keys(d).filter((k) => /wire/i.test(k))).toEqual([]);
      expect(Object.keys(d.ui).sort()).toEqual(['classTag', 'pipScale', 'targetRadius']);
    }
    CANON.forEach((id, i) => {
      expect(toLegacyHullKey(id)).toBe(LEGACY[i]);
      expect(toLegacyHullKey(LEGACY[i])).toBe(LEGACY[i]);
    });
    expect(toLegacyHullKey('bogus')).toBe('frigate');
  });

  it('resolveHullKey honours an optional fallback', () => {
    expect(resolveHullKey('bogus')).toBe('nebulon_b');
    expect(resolveHullKey('bogus', 'yamato')).toBe('yamato');
    expect(resolveHullKey(null, null)).toBe(null);
    expect(resolveHullKey(' Battlestar ', 'yamato')).toBe('galactica');
  });

  it('isHull truth table over 13 inputs x 5 ids', () => {
    for (const input of INPUTS) {
      CANON.forEach((id, i) => {
        const known = typeof input === 'string' && (LEGACY.includes(input) || CANON.includes(input));
        const expected = known && resolveHullKey(input) === id;
        expect(isHull(input, id), `${input} vs ${id}`).toBe(expected);
        expect(isHull(input, LEGACY[i]), `${input} vs ${LEGACY[i]}`).toBe(expected);
      });
    }
    expect(isHull('CORVETTE ', 'rocinante')).toBe(true);
    expect(isHull('corvette', 'bogus')).toBe(false);
  });

  it('hullCap returns per-hull flags and the unknownValue for unknown hulls', () => {
    for (const input of INPUTS) {
      const known = typeof input === 'string' && (LEGACY.includes(input) || CANON.includes(input));
      for (const path of Object.keys(EXPECTED.rocinante)) {
        const fullPath = { classTag: 'ui.classTag', targetRadius: 'ui.targetRadius', matrixTitle: 'grid.matrixTitle' }[path] || `weapons.${path}`;
        const got = hullCap(input, fullPath, '__unknown__');
        if (known) expect(got, `${input} ${fullPath}`).toBe(EXPECTED[resolveHullKey(input)][path]);
        else expect(got).toBe('__unknown__');
      }
    }
    expect(hullCap('corvette', 'weapons.nope', 'x')).toBe('x');
    expect(hullCap('yamato', 'shields.maxHpByQuad.fore', 0)).toBe(260);
  });
});

describe('getHullClassTag', () => {
  it('returns the registry class tag for canonical and legacy ids', () => {
    for (const id of CANONICAL_HULL_IDS) {
      expect(getHullClassTag(id)).toBe(HULL_REGISTRY[id].ui.classTag);
    }
    expect(getHullClassTag('dreadnought')).toBe(HULL_REGISTRY.yamato.ui.classTag);
  });

  it('falls back to the raw uppercased key for unknown hulls and empty for non-strings', () => {
    expect(getHullClassTag('mystery')).toBe('MYSTERY');
    expect(getHullClassTag(null)).toBe('');
    expect(getHullClassTag(undefined)).toBe('');
  });
});
