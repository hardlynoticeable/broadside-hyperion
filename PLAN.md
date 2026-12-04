# PLAN - Power-grid flow solver: memoize path tracing

Status: COMPLETE (2026-12-03). W1 + W2 done; orchestrator reviewed the diff. The 3 stale corvette tests (no hyperspace since the last commit) were updated at the user's request: hull-classes hasHyperspace, ship-specs unequipped hyperspace block, corvette-armament disabledSystems and 9-system pool share (8.8 / 9). Full suite green: 129 files, 2172 tests.

## Goal & acceptance criteria
User request: "Could you please optimize the power-grid?"

Measured (orchestrator, all-AI matches, seed 4242, 3600 ticks, CPU profile): server `step` averages 3.3-3.8 ms/tick. `ConduitGrid10x10.solvePowerFlow` is 56% of all server CPU, and almost all of that is `traceResourcePaths` (power BFS + coolant BFS, string-keyed Sets/Maps) plus `traceCoolantToReactor`. `GameRoom.step()` calls `solvePowerFlow(..., simDt)` for every ship on every tick (`src/server/game-room.js` ~2810), but the grid topology almost never changes between ticks, so the traces recompute the same answer.

Acceptance:
- A1. `solvePowerFlow` returns results IDENTICAL (deep-equal on every key, including non-enumerable `paths` / `reactorStatus` on the single-grid `traceCoolantToReactor` result, and the same tile side effects: `empTimer`, capacitor `charge` / `discharging` / `dischargeTimer`, `powerFlow`, `coolantFlow`, `allocatedPower`, `lastPowerMap`) to the current implementation for every grid state, on 14x10 (corvette, frigate, battlestar) and 21x11 dual (dreadnought) grids.
- A2. The topology-dependent work (the two `traceResourcePaths` calls and `traceCoolantToReactor`) is cached per grid instance and reused while a topology key is unchanged. The key is computed from LIVE state on every call (tests mutate tiles directly; never use a version counter), and must cover everything those traces read: rows/cols, isDualGrid, every tile's `type`, `orientation`, `status`, `empTimer > 0` (evaluated AFTER step 1 decrements timers), reactor tiles' `coolantPort`, the online reactor/coolant sets (follows from tile status/emp), reactor/coolant positions, `disabledSystems` contents, and `externalSystems` (identity plus keys/sides/cells, or identity if it is never mutated in place; check). Boosts, capacitor charge/discharging and the pool are NOT topology and stay computed live every call.
- A3. Mock safety: the cache is used only when `this.traceResourcePaths === ConduitGrid10x10.prototype.traceResourcePaths` and `this.traceCoolantToReactor === ConduitGrid10x10.prototype.traceCoolantToReactor`. Tests that override these on an instance (tests/server/game-room.test.js ~4205, ~4256; tests/systems/grid-10x10.test.js ~1062, ~1104) must keep passing unchanged.
- A4. Cached trace result objects are shared by reference across successive powerMaps (`powerSides`, `coolantSides`, `powerSideReached`, `coolantSideReached`, `powerPaths`, `coolantPaths`, `reactorCoolantPath(s)`, `reactorCoolingStatus`). They must be treated as read-only; nothing in src/ or public/ mutates them today (orchestrator grep). Add a short comment at the cache saying so.
- A5. Step 6 (tile flow flags) and the capacitor loop should not rebuild `"${r},${c}"` strings per tile per call when the cache hits: precompute per-tile booleans (e.g. Uint8Array indexed `r * cols + c`) for power/coolant reachability inside the cache entry. Output identical.
- A6. A way to bypass the cache for tests (e.g. instance flag `grid.flowCacheEnabled = false`, default true). No change to `grid.serialize()` output (do not add the cache to serialized state; store it in a non-enumerable property or a module-level WeakMap keyed by grid).
- A7. Performance: re-running the orchestrator benchmark, `solvePowerFlow` drops from ~56% of server CPU to under 10%, and average `step` time drops noticeably (target: under 2.5 ms on the frigate-vs-frigate match).
- A8. Full suite green (`npx vitest run --maxWorkers=3` on Windows). No existing test weakened, skipped or deleted.

## Decisions
- Medium task: orchestrator plan, single coder work item (Sonnet: cache invalidation is data-integrity sensitive), tester, orchestrator diff review.
- Memoize rather than rewrite the BFS: cache hits are the common case (topology changes only on tile rotation, damage, EMP start/expiry, ion surge scramble). Making cache misses faster is out of scope.

## Research findings
- Profile (orchestrator, `node --cpu-prof`): self time `traceResourcePaths` 36.1%, `solvePowerFlow` 7.8%, anon closure in grid-10x10.js:1037 6.1% (the `sys.cells.some` border check), `traceCoolantToReactor` 3.0%; inclusive `solvePowerFlow` 56.3%. Next: snapshot `encode` 10%, AI crew 8%.
- Callers: `src/server/game-room.js` (createShip, startMatch, engineer actions, per-tick step with simDt), `src/server/ai-crew.js:3169` (dt 0). Client does not call it.
- Benchmark script: `C:\Users\steph\AppData\Local\Temp\claude\01757e00f3218a26\a69ee61e-3706-4b0b-b6e7-34e853637a65\scratchpad\bench.mjs` (`node bench.mjs <repo root>`); prints step / getSnapshot / encode timings for 3 hull matchups. Profile summarizer: `sum.mjs` in the same folder (`node --cpu-prof --cpu-prof-dir=<dir> bench.mjs <root>` then `node sum.mjs <dir>`).

## Work items
- W1 (coder, sonnet) `src/systems/grid-10x10.js` + new `tests/systems/grid-flow-cache.test.js`: implement A2-A6; tests below. Status: done (tests/systems 176 pass, game-room 130 pass; bench step avg 1.03 / 0.88 / 0.85 ms)
- W2 (orchestrator) AGENTS.md: Gotcha #85 + status table row. Status: done

## Test plan
New `tests/systems/grid-flow-cache.test.js` (made-up data only):
- T1 Differential fuzz: for each hull (`corvette`, `frigate`, `battlestar`, `dreadnought`, plus one with `capacitor_batteries`), build two identical grids, A (cache on) and B (`flowCacheEnabled = false`). Seeded PRNG, 400+ steps; each step apply the SAME random mutation to both (rotate a rotatable tile; break a tile; set or clear `empTimer`; `applyIonStormSurge`-style scramble if available; toggle a boost; discharge a capacitor; set a reactor `coolantPort`; add/remove a `disabledSystems` entry; sometimes no mutation), then call `solvePowerFlow(pool, dt)` on both with the same random dt in {0, 1/60, 0.5, 3}. Assert `expect(a).toEqual(b)` for the powerMap AND compare non-enumerable `reactorCoolantPaths` / `reactorCoolingStatus`, and assert every tile's `powerFlow`, `coolantFlow`, `allocatedPower`, `empTimer`, `charge`, `discharging`, `dischargeTimer` match.
- T2 Cache actually hits: spy-count calls to the prototype `traceResourcePaths` via a counter (e.g. wrap through a test-only stat like `grid._flowCacheStats = { hits, misses }`, or `vi.spyOn(ConduitGrid10x10.prototype, 'traceResourcePaths')` installed BEFORE grid construction so the identity check still passes): 100 calls on an unchanged grid trace at most once; a tile rotation forces exactly one re-trace; an EMP expiring (timer crossing 0 via dt) forces a re-trace; boost toggles and capacitor discharge do NOT force a re-trace but still change the output correctly.
- T3 Mock safety: an instance override of `traceResourcePaths` is called on every solve (no caching).
- T4 Direct tile mutation without any API call (e.g. `grid.tiles[r][c].orientation = (o + 1) % 4`) invalidates.
- T5 `grid.serialize()` output keys unchanged and contains no cache data.
Then: full suite `npx vitest run --maxWorkers=3`; re-run the benchmark and the profile, report step/getSnapshot/encode numbers and the new top-10 profile entries.

## Test results
Run 2026-12-03 by tester (W1 verification).
- Full suite `npx vitest run --maxWorkers=3`: Test Files 3 failed | 126 passed (129); Tests 6 failed | 2166 passed (2172). Duration 85 s.
- Failing files, rerun alone: same 6 failures, deterministic (not flakes):
  - tests/combat/corvette-armament.test.js (4 failing tests): `toBe` identity on `corvette_railgun` object (deep-equal, identity check); `WeaponSystem` corvette `hasLasers` still true (expected false); `ConduitGrid10x10('corvette')` disabled systems `['weapons_laser','hyperspace']` (expected `['weapons_laser']`).
  - tests/client/ship-specs.test.js: corvette parity, `expected +0 to be 10`.
  - tests/physics/hull-classes.test.js: corvette entry has extra `hasHyperspace: false` key.
  - Relation to grid/power flow: the failures are in corvette spec, armament and hull data, plus the corvette disabled-system list. The flow-cache diff does not change disabled-system or hyperspace logic (diff only adds the cache, `holder.disabled` snapshot). The `hyperspace` system is already in HEAD's corvette layout. Not verified against HEAD (no stash, to keep the tree intact), so treat as likely pre-existing and unrelated to W1, but it needs its own check before merge.
- Benchmark (bench.mjs):
  - frigate vs frigate: ticks 3542 (gameover): step avg 0.97 p99 2.64 max 32.12 ms; getSnapshot avg 0.39; encode avg 0.66, avg delta 21.5 KB
  - corvette vs dreadnought: ticks 2565 (gameover): step avg 0.72 p99 1.64 max 23.19; getSnapshot avg 0.39; encode avg 0.62, delta 19.9 KB
  - battlestar vs dreadnought: ticks 3600 (playing): step avg 0.98 p99 2.51 max 19.09; getSnapshot avg 0.40; encode avg 0.66, delta 29.0 KB
- Profile (prof2, sum.mjs):
  - solvePowerFlow inclusive 7.6% (A7 target under 10% MET; previously 56.3%). `_lookupFlowCache` 1.9% inclusive. `allocatePowerPool` 2.2% inclusive, `solvePowerFlow` self 2.1%.
  - SELF top: encode snapshot-delta 20.1%, step 8.5%, serializeGridWire 4.1%, serializeShip 3.5%, bench anon 3.1%, runAICrewForShip 3.0%, traceSources (grid-routing) 2.6%, AI update 2.2%, solvePowerFlow 2.1%, GC 1.6%, AI update 1.4%, bodyToWorld 1.4%, rigid-body update 1.4%, stepThermalSafety 1.3%.
  - INCLUSIVE top: step 59.3%, runAICrewForShip 21.3%, encode 20.7%, getSnapshot 13.5%, serializeShip 11.4%, AI update 8.1%, solvePowerFlow 7.6%, AI update 6.8%, updateShipTurrets 5.5%, serializeGridWire 5.5%, updateTurrets 4.5%, tryReroute 4.2%, AI update 3.3%, findBestRerouteMove 3.0%, scoreFast 3.0%.
- Not run: W1 targeted tests (tests/systems/grid-flow-cache.test.js) passed within the full suite run; no separate run needed.

## Review notes
(pending)
