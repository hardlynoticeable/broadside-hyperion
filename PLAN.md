# PLAN: Hull-id, constant, module and station-id naming refactor

**Status: hull/module/constant refactor COMPLETE (Stages 1-5, 7). Stage 6 station rename BLOCKED (W1.2 stopped by safeguards); awaiting user direction.**

Branch: `refactor/naming` (merge to `main` and push when done, per user).

## Goal & acceptance criteria
1. Canonical hull ids everywhere (code, wire, snapshots, replay, DOM option values, CSS, tests): `rocinante`, `nebulon_b`, `yamato`, `galactica`, `nx01`. Legacy `corvette`/`frigate`/`dreadnought`/`battlestar` are ACCEPTED on every input path via `resolveHullKey` but never emitted (exception: hash-seed input, D1).
2. `hullClass === 'X'` identity checks become registry capability lookups or per-hull table lookups; identity kept only where genuinely ship-specific (mesh builder dispatch, per-hull data tables, AI doctrine), annotated `// ship-specific:`.
3. Files / modules / constants renamed: `turret-math.js` + `yamato-spec.js` (from `dreadnought-spec.js`), `rocinante-spec.js`, `nebulon-spec.js`, `src/systems/conduit-grid.js` / `ConduitGrid`; prefixes `DUAL_GRID_*` (topology shared by Yamato+Galactica), `YAMATO_*`, `ROCINANTE_*`, `NEBULON_*`, `GALACTICA_*`; CSS `.dual-grid`.
4. Station ids `helm` / `gunnery` / `engineering` everywhere (wire, DOM, CSS, files, classes, camera modes); old station ids and message types accepted on input. Weapon-SYSTEM vocabulary untouched (rule below).
5. `npx vitest run --maxWorkers=3` green after every stage except the baseline failures (compare by test NAME).
6. User-visible text unchanged (option labels, `(FRIGATE)` badges, `DUAL 10x11 BATTLESTAR CONDUIT MATRIX`, etc.).

## Decisions (user)
- Full hull-id rename incl. wire + tests, legacy accepted on input: YES.
- Commit pending work first: DONE (`7e682f9`).
- Rename station ids `weapons`->`gunnery`, `engineer`->`engineering`: YES.
- Push all changes to `main` at the end: YES.
- `a.txt` / `b.txt`: leave untouched, never commit (deletion not permitted).

## Decisions (orchestrator, planner recommendations adopted)
- D1 Seeded outputs unchanged: hash `toLegacyHullKey(hull)` at `grid-generator.js` (`${seed}:grid:${hullClass}` x2), `game-room.js` (`${gridSeed}:${team}:${hullClass}`), `renderer.js` explosion PRNG (`${shipId}:${hullClass}:${team}`).
- D2 Keep `ship.weaponsInput`, `ship.weaponsState` (weapon command state).
- D3 `AIWeapons` -> `AIGunner`, `aiWeaponsState` -> `aiGunnerState`; keep `AIHelm`, `AIEngineer`, `aiEngineerState`.
- D4 Rename gunnery console DOM prefixes `weapons-*` -> `gunnery-*`, `engineer-grid-*` -> `engineering-grid-*`.
- D5 Do NOT merge `HULL_CLASSES` / `SHIP_SPECS` into the registry now; only re-key by canonical id (follow-up).
- D6 `git mv` class/station-named test files as the optional final item.
- D7 Registry renames: `WIRE_HULL_ALIASES`->`LEGACY_HULL_ALIASES`, `HULL_ID_TO_WIRE`->`HULL_ID_TO_LEGACY`, `wireKey`->`legacyKey`, `toWireHullKey`->`toLegacyHullKey` (only at D1 sites); `ui.bsgRadius`->`ui.targetRadius` (same values).
- D8 Normalize at constructors/table lookups too (`RigidBody`, `WeaponSystem`, `ShieldSystem`, `ConduitGrid`, `getGridConfigForHull`, `getDisabledSystemsForHull`, `getHullArmament`, `getRcsTranslationScale`, grid generator, `buildShipMesh3D`/`createShipMesh3D`, `getShipSpec`, `getShipLiverySkinBitmaps`), keeping each site's existing unknown-hull fallback (`corvette`-equivalent at `rigid-body.js:87`, `constants.js:478`; `frigate`-equivalent at `weapons.js:292`, game-room, textures).
- D9 Remove `ConduitGrid10x10` export entirely.
- D10 Badges from `hullClass.toUpperCase()` (`spectator-boxes.js:452/531`, `main.js:2213/3495/3502`) use new registry `ui.classTag` = `CORVETTE`/`FRIGATE`/`DREADNOUGHT`/`BATTLESTAR`/`NX01`.

## Research findings
- No localStorage key or URL param stores a hull or station; legacy input = wire messages only: `drydock_loadout.hullClass`, `add_ship.hullClass`, `drydock_loadout.modules.{weapons,engineer}`, `join_station`/`switch_station .station`, message types `weapons_input`/`engineer_input`.
- `resolveHullKey` falls back to `'nebulon_b'`; other sites fall back differently (see D8).
- Already canonical: `shared/hulls/hit-volumes.js`, `public/js/hull-diagram.js` (`data-hull`), `SHIELDLESS_HULLS` in `hull-shape.js`.
- `/shared` is served statically (`app.js:86`), so `shared/stations.js` needs no server change.
- 43 test files regex-match source text; codemods must run over tests in the same stage. `manual-gunnery.test.js:784` pins `currentStation === 'weapons' && Boolean\(this\.weapons\?\.manualMode\)`.
- Mixed canonical/legacy tests (hand-edit only): `tests/shared/hull-registry.test.js`, `tests/physics/compound-hull.test.js`, `tests/client/hull-diagram.test.js`, `tests/client/drydock-flow-client.test.js`.
- Never edit generated `public/js/*-model-data.js`; exclude `public/vendor/**`, `plans/**`, `docs/infrastructure-audit.md`.

## Rule: station id vs weapon-system vocabulary (Stage 6)
RENAME: `'weapons'`/`'engineer'` as a value of `station`, `p.station`, `this.station`, `newStation`, `currentStation`, `activeStation`, `st`, `role`, `voiceStation`, `claxxonStation`, `primedRoles`, combo `roles`, `requestStation()`/`joinStation()` args, `getClaxxonStation()` returns; keys of station-keyed objects (objects also carrying `helm`/`engineer` keys or whose values are module ids `heavy_torpedoes|emp_torpedoes|swarm_missiles|standard_drones|turbo_drones|capacitor_batteries`); `.weapons`/`.engineer` reads on receivers `modules`, `cfg.modules`, `deployedModules`, `equippedModules`, `drydockModules`, `MODULE_OPTIONS`, `DRYDOCK_MODULE_SPECS`, `DRYDOCK_MODULES`, `unmanned`, `unmannedStations`, `primed`, `m`, `NX01_POV_EYES`, `getPovEyeOffsets()` results; message types, camera modes `weapons_pov`/`engineer_pov`, audience key `:engineer`; DOM/CSS tokens (`btn-station-*`, `console-*`, `*-mod-*`, `body.engineer-mode`, gunnery console `weapons-*` ids/classes, `stick-weapons-look`, `weapons-hud`, `engineer-grid-canvas`, `engineer-grid-container`, `engineer-hud`, `engineer-sidebar`, `data-station="..."`); identifiers `WeaponsController`, `EngineerController`, `weaponsController`, `engineerController`, `this.weapons`/`this.engineer` in `BroadsideClient` (main.js), `consoleWeapons`, `weaponsZoom`, `updateWeaponsCamera3D`, `hasWeaponsPlayer`, `hasWeapons`, `hasEngineer`, `isEngineer`, `modWeapons`, `weaponsMod`, `weaponsKey`, `nextWeapons`, `shipModWeaponsEl`, `modEngineer`, `engineerMod`, `engineerKey`, `AIWeapons`, `aiWeaponsState`, files `controls-weapons.js`, `controls-engineer.js`.
KEEP: `ship.weapons`/`snap.ships.*.weapons`/`enemy.weapons`/registry `desc.weapons`; server `snapshot-delta.js` `'weapons'` in `SHIP_TRACKED_KEYS` (L15), `'weapons' in shipSnap`, `holdVolatile(..., 'weapons', ...)` (L390); `WeaponSystem`, `src/combat/weapons.js`; grid keys `weapons_laser*`, `weapons_flak*`, `weapons_railgun`, `weapons_torpedo`; `weaponsOnline`, `areWeaponsPermitted`, `weaponsSystemOffline`, `effectiveWeaponsPowerMap`, `targetWeapons`, `slimWeapons`, `serializeHeavyWeapons`, `canArmSpinalWeapons`, `weaponsOverride`, `weaponsStructure`, `weaponsRef`, `weaponsInput`, `weaponsState`; `#weapon-row-*` (singular); display text `WPN`; `AIEngineer`, `aiEngineerState`, `engineerAction` (accepted alias field), `drawEngineerGrid`; existing `'engineering'` literal (ship-specs rating key, `data-msd-cat`).

## Codemod engine
`scripts/codemods/rename-tokens.mjs` (Node ESM, zero deps): `--map <json> [--apply] [--report <path>] [--docs]`. Files: `git ls-files` filtered to `src/**/*.js`, `shared/**/*.js`, `public/js/**/*.js`, `public/*.html`, `public/css/*.css`, `public/sw.js`, `tests/**/*.js`, `scripts/**/*.mjs` (+ `AGENTS.md`, `docs/voice-alerts.md` with `--docs`). Always excluded: `public/vendor/**`, `public/js/*-model-data.js`, `plans/**`, `docs/infrastructure-audit.md`, `node_modules`, `scripts/codemods/**`.
Map entry modes: `ident` `(?<![A-Za-z0-9_$])X(?![A-Za-z0-9_$])`; `dash` (also forbids `-` on both sides); `quoted` `(['"\`])X\1`; `key` `(^|[{,])\s*X(?=\s*:(?!:))`; `prop` `\.X\b` with optional receiver allowlist regex; `attr` `(value|data-[a-z-]+)="X"`; `guardedKey` (key mode only when the line also has `helm`/`engineer`/`gunnery` key or a module-id value). Longest-first; deny-list `{ file, lineIncludes }`; case-sensitive; report counts per file/token; non-zero exit if a non-optional entry matched 0; idempotent.
Companion `scripts/codemods/split-imports.mjs`: rewrites imports of `<rel>/dreadnought-spec.js` (incl. multi-line) into `turret-math.js` + `yamato-spec.js` imports by export membership.

## Work items
### Stage 0 - Baseline
- W0.1 Baseline recorded (done, see Test results). Status: done
- W0.2 `tests/systems/legacy-seed-golden.test.js`: golden FNV hashes of `JSON.stringify(createMatchGridLayout(h, \`S:alpha:${h}\`))` for 5 hulls x seeds 1,2,3 (legacy ids now), plus a `new GameRoom({ randomizeGrid: true, gridSeed: 777 })` lobby grid for alpha/omega. After Stage 5 the test calls with canonical ids and expects the same hashes. Status: blocked (agent stopped by safeguards; not retried; reported to user)

### Stage 1 - Registry & station foundation (no behaviour change)
- W1.1 Extend `shared/hulls/hull-registry.js`: add `LEGACY_HULL_ALIASES`, `HULL_ID_TO_LEGACY`, `legacyKey`, `toLegacyHullKey` (keep `WIRE_*`/`wireKey`/`toWireHullKey` as aliases until Stage 5); `resolveHullKey(key, fallback = 'nebulon_b')`; `isHull(key, id)` (false for unknown/empty); `hullCap(key, path, unknownValue)`. New flags (order rocinante, nebulon_b, yamato, galactica, nx01): `weapons.hasTurrets` F T T T T; `weapons.fixedBowRailgun` T T T F F; `weapons.flakModel` `single_pdc`,`single_pdc`,`dual_casemate`,`dual_pdc`,`none`; `weapons.staggeredVolleys` galactica only; `weapons.laserLabel` (`PULSE LASERS` rocinante/nebulon_b, `LASER TURRETS` yamato/galactica, `PHASE CANNONS` nx01; reproduce `controls-weapons.js:~5726`); `weapons.mainGunLabel`/`mainGunShort` (`MAIN GUN`/`MG` yamato, else `RAILGUN`/`RG`); `ui.classTag`; `ui.targetRadius` (= bsgRadius values); `grid.matrixTitle` (existing `controls-engineer.js:~1519` strings). Truth-table test in `tests/shared/hull-registry.test.js`: every flag x 13 inputs (5 legacy, 5 canonical, undefined, null, 'bogus') equals the old identity expression. Status: done. Note for W4.2: the per-target order button (`controls-weapons.js:~5748`) says `HEAVY RAILGUN` for non-Yamato hulls, not `mainGunLabel`; keep that exact text.
- W1.2 New `shared/stations.js`: `STATION_IDS`, `LEGACY_STATION_ALIASES = { weapons: 'gunnery', engineer: 'engineering' }`, `resolveStationId(x)` (null for unknown), `STATION_MESSAGE_ALIASES = { weapons_input: 'gunnery_input', engineer_input: 'engineering_input' }`, `normalizeStationKeyedObject(obj)`. Add `/shared/stations.js` to `public/sw.js` next to hull entries. Tests `tests/shared/stations.test.js`. Status: blocked (agent stopped by safeguards; not retried; reported to user). Stage 6 depends on it.

### Stage 2 - File/module renames (mechanical)
- W2.1 Write `rename-tokens.mjs` + `split-imports.mjs` with fixture self-tests. Status: done (0bd5ea9)
- W2.2 Split `dreadnought-spec.js`: `public/js/turret-math.js` gets `DEG`, `wrapAngle`, `bodyToWorld`, `worldToBody`, `getMountFrame`, `turretDesired`, `getEffectiveElevBounds`, `clampToArc`, `slewToward`, `turretBodyDir`, `angleBetween`, `clampDirToCone`, `TURRET_ON_TARGET_TOL`, `TURRET_ELEV_EPS`, `FLAK_CENTERLINE_OVERLAP_M`; `public/js/yamato-spec.js` gets the rest (imports math, no re-export). Run split-imports over all importers. Status: done
- W2.3 `git mv` `corvette-spec.js`->`rocinante-spec.js`, `frigate-spec.js`->`nebulon-spec.js`, `src/systems/grid-10x10.js`->`src/systems/conduit-grid.js`; path codemod; `ConduitGrid10x10`->`ConduitGrid` (delete alias line); `sw.js` entries (insert `turret-math.js` before `yamato-spec.js` at old position). Acceptance: `rg "dreadnought-spec|corvette-spec|frigate-spec|grid-10x10|ConduitGrid10x10" src public shared scripts tests` = 0. Status: done

### Stage 3 - Constant/identifier renames (mechanical)
- W3.1 `DREADNOUGHT_GRID_ROWS|GRID_COLS|BRIDGE_COL|BRIDGE_ROWS|REACTOR_POSITIONS|COOLANT_POSITIONS|CAPACITOR_POSITIONS|GRID_LAYOUT|LEFT_LAYOUT` -> `DUAL_GRID_*`; client `controls-engineer.js` `DREADNOUGHT_CANVAS_WIDTH|CANVAS_HEIGHT|TILE_SIZE|NS_BOX_W/H|WE_BOX_W/H|BOX_GAP|DRONE_BOX_W` -> `DUAL_GRID_*`; `mirrorDreadnoughtCell`->`mirrorDualGridCell`; `dreadnought-grid`->`dual-grid`. Other `DREADNOUGHT_*`->`YAMATO_*`, `CORVETTE_*`->`ROCINANTE_*`, `FRIGATE_*`->`NEBULON_*`, `BATTLESTAR_*`->`GALACTICA_*`; `TURRET_YAW_SLEW|TURRET_ELEV_SLEW|TURRET_LASER_DAMAGE|TURRET_LASER_HEAT|TURRET_LASER_COOLDOWN|TURRET_LASER_OVERHEAT_COOLDOWN|TURRET_LASER_LIFETIME` -> `YAMATO_TURRET_*`. Locals: `isDreadnought`->`isYamato`, `isCorvette`->`isRocinante`, `isFrigate`->`isNebulon`, `isBattlestar`->`isGalactica` (+ `*Enemy`, `*Hull`, `isBattlestarTurrets`), `getBattlestarBatteryScore`->`getGalacticaBatteryScore`, `updateDreadnoughtPanel`->`updateTurretPanel`, `stepCorvetteWithdrawal`->`stepRocinanteWithdrawal`, `corvetteDwellSec`->`rocinanteDwellSec`; quoted `corvette_railgun`->`rocinante_railgun`, `frigate_railgun`->`nebulon_railgun`. Check collisions first. Acceptance: `rg "\b(DREADNOUGHT|CORVETTE|FRIGATE|BATTLESTAR)_[A-Z]"` = 0; `rg "\b(isDreadnought|isCorvette|isFrigate|isBattlestar)\w*|mirrorDreadnought|dreadnought-grid"` = 0. Status: done (map: C:\Users\steph\AppData\Local\Temp\claude\s\676326947684\scratchpad\stage3.json; 141 entries, 59 files; full suite = 3 baseline failures only)

### Stage 4 - Identity checks -> capabilities (judgment; ids still legacy, helpers accept both)
- W4.0 New pure `public/js/hull-catalog.js`: `HULL_CATALOG[id]` `{ dims, shieldCapsule, torpedoTubes, pdcMounts, turrets, turretBarrels, laserSystemKeys, flakSystemKeys, fixedRailgun, mainGun, laserMaxRange, railgunMaxRange }` from the 5 spec modules; `getHullCatalogEntry(key)` (null unknown); add to `sw.js`; per-hull pin test. Status: skipped (deferred follow-up: per-hull data still lives in several tables, see Review notes N1)
- W4.1 `renderer.js` (~56 checks). Keep mesh-builder dispatch as `isHull(...)`. Status: done
- W4.2 `controls-weapons.js` (~30). Status: done (client part complete; src not in scope)
- W4.3 `src/combat/weapons.js` + `shields.js` (~25): `isYamatoHull` -> `flakModel === 'dual_casemate'`, `staggeredVolleys`, etc. Status: done (src part)
- W4.4 `gunnery-targeting.js`, `manual-gunnery.js`, `threat-warning.js`, `wave-motion-fx.js`, `public/js/snapshot-delta.js` (~26). Status: done (client part: gunnery-targeting, manual-gunnery, threat-warning, snapshot-delta; wave-motion-fx not mine)
- W4.5 `ai-crew.js`, `auto-dodge.js`, `hyperspace.js`, `kobayashi-maru.js`, `grid-routing.js`, `conduit-grid.js` (~23). Status: done (src part)
- W4.6 `main.js`, `controls-helm.js`, `controls-engineer.js`, `drydock-ship-info.js`, `spectator-boxes.js`, `textures.js`, `ship-viewer-3d.js`, `constants.js` (~25) + `toWireHullKey(...) === 'x'` sites -> `isHull`. Status: done (client part: main, controls-helm, controls-engineer, drydock-ship-info, spectator-boxes; textures, ship-viewer-3d, constants not mine)
Rule: each rewrite gives identical results on the 13-input truth table; if no flag fits keep `isHull(x,'id')` with `// ship-specific:`. Acceptance: identity-check count in src+public/js <= ~10 non-annotated... all remaining annotated.

### Stage 5 - Hull id switch
- W5.1 Codemod quoted/key/prop/attr `corvette`->`rocinante`, `frigate`->`nebulon_b`, `dreadnought`->`yamato`, `battlestar`->`galactica` (deny registry alias tables, the 4 mixed tests, `ship-specs.js` prose); ingress normalization (`drydock-catalog` `isValidHull`, game-room `configureDrydock`/`addShipToLobby`/`add_ship`, constructors per D8); D1 seed sites use `toLegacyHullKey`; D10 badges use `ui.classTag`; remove `WIRE_*`/`wireKey`/`toWireHullKey`/`diagramKey` aliases; golden seed test unchanged. Status: done (codemod 1651 replacements in 135 files; `canonicalHullKey`/`seedHullKey` added to registry; WIRE_*/wireKey/toWireHullKey/diagramKey/bsgRadius removed; legacy seed hashes verified identical)
- W5.2 `tests/server/legacy-hull-ingress.test.js`. Status: done

### Stage 6 - Station id rename
- W6.1 Accept new + old names (message type aliases incl. `msg.action`, `resolveStationId` in join/switch/requestStation, module key normalization). Status: blocked (depends on W1.2, which safeguards stopped)
- W6.2+W6.3 Codemod flip + judgment fixes (main.js controller instances, tests `client.weapons`, POV eye keys, audience keys, `manual-gunnery.test.js:784`), `git mv` controls files. Status: blocked (W1.2)
- W6.4 `tests/server/legacy-station-ingress.test.js`. Status: blocked (W1.2)

### Stage 7 - Docs & cleanup
- W7.1 AGENTS.md + docs/voice-alerts.md updated (codemod `--docs` + hand rewrite of Gotchas #55, #71, #82, #93, architecture tree, component table). Status: done for Stages 1-5 (new Gotcha #95); station parts n/a
- W7.2 Keep `scripts/codemods/` documented or delete. Status: done (kept, README)
- W7.3 Optional test-file renames. Status: skipped
- W7.4 final-reviewer. Status: round 1 CHANGES REQUIRED -> fixed in 133afc2; round 2 APPROVED (2 nits fixed)

## Test plan
- After every stage: `npx vitest run --maxWorkers=3`; failing set must equal the baseline set by name.
- New unit tests: registry (resolve/fallback/legacy/isHull/hullCap/truth table), stations.js, hull-catalog pins, legacy seed golden.
- New integration: legacy-hull-ingress, legacy-station-ingress; existing pwa-integration (SW assets), slice2 audience tests.
- Static: every relative import resolves; `node -e "import('./src/server/app.js')"` loads; stage grep checks.
- Manual smoke after Stages 5/6: `npm start`, drydock pick each hull, launch, switch stations, dual grid, /spectate, replay.

## Test results
Baseline (commit 7e682f9): 2807 passed, 3 failed:
- tests/combat/nx01.test.js > NX-01 weapons > carries 125 torpedoes at half the Rocinante yield and launches back to back with no cooldown
- tests/combat/nx01.test.js > NX-01 GameRoom integration > accepts nx01 in drydock and serializes capability flags
- tests/client/frontend-assets.test.js > ... > verifies WeaponsController vertical pan keys and 3D aimPitch inclusion in weapons_input

## Review notes
Round 1 (final-reviewer): no behavioural regressions; D1 seeds verified byte-identical vs main. Must-fix: M1 leftover class-named identifiers (RAILGUN_ROW_CORVETTE, AI_DREAD_*, dread*/isEnemyDread/frigateDef, isRocinanteEnemy -> enemyLacksLasers); M2 codemod formatting artefacts; M3 stale comments; M4 generic DEFAULT_TURRET_* fallbacks instead of YAMATO_*; M5 PLAN.md accuracy (fixed). Nice-to-have done: N2 shared getHullClassTag / CANONICAL_HULL_IDS, N3 use laserLabel/matrixTitle, N4 canonicalize WeaponSystem + table lookups, N5 one stage-1 reboot rule, N8 annotations. Deferred: N1 consolidate per-hull tables (dims, radii, capsules, torpedo cooldown) into one catalog; N6 quadrant-subsystem map unification (behaviour change); N7 slim registry normalizer API.
