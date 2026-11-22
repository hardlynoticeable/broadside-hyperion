# PLAN — AI Engineer: Improve-Only Grid Rerouting (stop reverting player reroutes)

Status: **COMPLETE** (2026-11-16). Full suite: 753 passed / 12 failed (exactly the baseline 12). Manual playtest left to the user.

(The previous PLAN.md, Helm Flight HUD / RCS diagram, was archived to `plans/2026-11-16-helm-flight-hud-rcs.md`.)

## Goal & acceptance criteria
User report: "I redirected power and coolant around damaged tiles, and the moment I switched to helm, [the AI engineer] undid several of the changes and caused 5 ship systems to stop working. It seems to be trying to change the grid back to how it was originally."

### Root cause (confirmed by orchestrator)
`AIEngineer.update()` step 5 (`src/server/ai-crew.js` ~L1233-1275) calls `grid.repairOneMisalignedTile()` **every 60 Hz tick** whenever fewer than 11 systems are connected (always true once tiles are broken), or when no subsystem needs repair. That snaps the first tile whose orientation differs from `DEFAULT_GRID_LAYOUT` back to default, without checking whether it helps. Player reroutes are exactly such "misaligned" tiles, so they are reverted one per tick (all within a fraction of a second), pushing flow back into broken tiles. The `!reactorCooled` corridor branch does the same thing for row 2.

### Acceptance criteria
1. The AI engineer **never makes a grid change that lowers the routing score** (defined below). It never reverts a tile just because it differs from `DEFAULT_GRID_LAYOUT`.
2. A player layout that is already a local optimum (no single or adjacent-pair rotation improves the score) is left **completely untouched** by the AI, indefinitely.
3. The AI still repairs routing when it can: after an Ion Storm surge, after the reactor loses cooling due to a rotated tile, or after damage where one rotation (or one adjacent pair of rotations) restores connectivity.
4. The AI acts at a human-like pace: at most one move (one tile, or one adjacent pair) every `AI_ENGINEER_REROUTE_INTERVAL_SEC = 0.5` s, or every `AI_ENGINEER_REROUTE_URGENT_SEC = 0.2` s while `reactorCooled === false`. The first move may happen on the first update.
5. Performance: when the grid has not changed since the last fruitless search, the AI does no search (signature cache). A full search (singles + adjacent pairs) on a 14x10 grid takes well under 10 ms (target < 5 ms) on the dev machine.
6. Broken tiles, empty tiles, reactor, coolant, capacitors, and cross_bridges are never rotated.
7. Drone tasking, boost coordination, and capacitor discharge behaviour are unchanged.
8. `npx vitest run` shows no new failures versus the baseline recorded under Test results.

## Decisions
- Medium task: orchestrator plan, one `coder` on **Sonnet** (the fast evaluator must match the BFS semantics exactly), then `tester`, then orchestrator diff review.
- **Routing score** (integer, higher is better):
  - `reactorCooled ? 100000 : 0`
  - plus, for each of the 11 systems and for each resource (power, coolant), a tier by reaching side count: `0 sides -> 0`, `1 side -> 700`, `2+ sides -> 1000` (mirrors the 0% / 70% / 100% per-side supply rule).
  - Max = 100000 + 22000.
- **Search** = greedy hill climbing on that score:
  1. Single moves: every rotatable candidate tile (`straight`, `elbow`, `t_split`, status `'nominal'`, not EMP'd) at every orientation other than its current one (straight 2 orientations, others 4). Pick the highest score **strictly greater** than the current score. Tie-break: prefer the move whose new orientation equals the `DEFAULT_GRID_LAYOUT` orientation for that cell, then lowest row, then lowest col, then lowest orientation (deterministic).
  2. If no single move improves: adjacent-pair moves: every unordered pair of 4-adjacent candidate tiles, every combination where **both** tiles change orientation. Pick the best strictly-improving pair (same tie-break idea; deterministic order). The two rotations are applied together as one move.
  3. Otherwise return `null`.
- The AI sets `tile.orientation` directly to the chosen orientation (it already wrote orientation directly before), then re-solves power flow with `solvePowerFlow(ship.hull?.maxReactorPower || grid.defaultReactorCap, 0)` and calls `ship.shields?.updatePower?.(ship.powerMap)`.
- The existing `ConduitGrid10x10.repairOneMisalignedTile()` method stays (it has its own grid unit test) but the AI no longer calls it. `COOLANT_REACTOR_CORRIDOR` stays exported (a test imports it) but is no longer used for blind reverts.
- AI boost overriding (AI replaces the player's boosts with its own tactical boosts) is out of scope; the user did not report it. Mention it in the final report.
- Existing test `tests/server/game-room.test.js` "AIEngineer periodically repairs misaligned tiles via grid.repairOneMisalignedTile()" (~L1121) asserts the exact buggy behaviour the user asked to remove (it reverts a harmless rotation of tile (0,0)). Rewrite it to the new requirement (AI leaves a harmless player rotation alone). This is a requirement change, not test weakening. The test at ~L3801 ("rotates misaligned corridor tile back ... when all 11 external systems are connected") must keep passing unchanged: one rotation of (2,4) restores cooling, so the improve-only search finds it.

## Research findings
- Measured cost of scoring a layout with the existing `traceResourcePaths` x2 + `traceCoolantToReactor`: **~0.78 ms per evaluation** (heavy allocation: Sets, string keys, per-cell loop over EXTERNAL_SYSTEMS, path reconstruction). A single-move search is ~400 evaluations (~310 ms), so the search needs its own **allocation-light evaluator** (typed arrays, precomputed port bitmasks, precomputed perimeter exits). Target ~5-20 microseconds per evaluation.
- Semantics the fast evaluator MUST match exactly (`src/systems/grid-10x10.js`):
  - `getTilePorts`: empty -> none; broken or `empTimer > 0` -> none; straight: `orientation % 2 === 0` -> N,S else E,W; elbow ori 0..3 -> NE, ES, SW, WN; t_split ori 0..3 -> NES, ESW, SWN, WNE; cross_bridge/reactor/coolant/capacitor -> NESW.
  - `traceResourcePaths(source, forbidden)`: if the source tile is not nominal or is EMP'd, nothing is reached. For each source port dir: the first neighbour must be in bounds, not `forbidden`, nominal, not EMP'd, and have the opposite port; a separate BFS per source side starts there with `visited` pre-seeded with the source and the first neighbour; expansion requires in bounds, not forbidden, not visited, nominal, not EMP'd, and neighbour has the opposite port. At every visited cell, for every system in `EXTERNAL_SYSTEMS` whose `side` is in the cell's ports and whose `cells` contain the cell, mark that system reached from this source side. `sideCounts[sys]` = number of source sides that reached it.
  - Power = `traceResourcePaths(reactorPos, coolantPos)` only when the reactor tile is nominal and not EMP'd; coolant = `traceResourcePaths(coolantPos, reactorPos)` only when the coolant tile is nominal and not EMP'd.
  - `traceCoolantToReactor()`: false if either source tile is not nominal or is EMP'd. BFS from the coolant tile through its ports; on stepping into the reactor cell, connected iff the reactor has the entry port (`OPPOSITE_DIR[dir]`) and (`!reactorTile.coolantPort || entryPort === reactorTile.coolantPort`); the BFS never continues through the reactor; other neighbours need nominal, not EMP'd, opposite port, not visited.
- Only the AI engineer modifies the grid on its own (`runAICrewForShip` is called from `GameRoom.step()` ~L1280 with `getUnmannedStations`); nothing resets the grid on station switch.

## Work items

### W1 — Fast routing evaluator + reroute search (new file `src/systems/grid-routing.js`) — status: done
Exports (pure, no mutation of the grid passed in):
- `ROUTING_SCORE_COOLED = 100000`, `ROUTING_TIER_ONE_SIDE = 700`, `ROUTING_TIER_TWO_PLUS = 1000`.
- `buildRoutingModel(grid)` -> compact model from `grid.tiles`, `grid.reactorPos`, `grid.coolantPos`: per-cell port bitmask (already 0 for broken/EMP/empty), per-cell type code, rotatable/candidate flag, current orientation, plus `reactorTile.coolantPort` handling and precomputed perimeter exits per cell (`[{ dirBit, systemIndex }]`, from `EXTERNAL_SYSTEMS`). Use typed arrays.
- `scoreRoutingModel(model)` -> `{ score, reactorCooled, powerSides: Int8Array(11), coolantSides: Int8Array(11) }` with the exact semantics above. Reuse scratch buffers (no per-eval Sets/strings).
- `evaluateGridRouting(grid)` -> convenience `{ score, reactorCooled, powerSides, coolantSides }` (sides as plain objects keyed by `SUBSYSTEM_NODES` are fine here).
- `findBestRerouteMove(grid, { allowPairs = true } = {})` -> `null` or `{ moves: [{ row, col, orientation }], fromScore, toScore }` per the search rules in Decisions.
- `computeGridSignature(grid)` -> cheap string of per-tile `type`, `orientation`, `status`, `empTimer > 0` (used by the AI cache).
Acceptance: parity with `solvePowerFlow` (see test plan T1), timing (T6).

### W2 — AIEngineer uses improve-only rerouting (`src/server/ai-crew.js`) — status: done
- Export `AI_ENGINEER_REROUTE_INTERVAL_SEC = 0.5` and `AI_ENGINEER_REROUTE_URGENT_SEC = 0.2`.
- Replace step 5 entirely (both the `!reactorCooled` corridor branch and the `repairOneMisalignedTile` branch) with:
  - Per-ship state `ship.aiEngineerState ??= { rerouteCooldown: 0, settledSignature: null }`; `rerouteCooldown = Math.max(0, rerouteCooldown - dt)`; if `> 0`, skip.
  - `sig = computeGridSignature(grid)`; if `sig === settledSignature`, skip.
  - `move = findBestRerouteMove(grid)`. If found: set each tile's orientation, re-solve power flow + shields update, set cooldown (urgent value if the reactor was not cooled before the move, else normal), clear `settledSignature`. If not found: `settledSignature = sig`.
- Remove now-unused imports. Leave steps 1-4 and 6 unchanged. Update the class doc comment.
- Reset `ship.aiEngineerState` is not required on match restart (fresh ships), but must not crash if absent.

### W3 — Tests — status: done
See Test plan. New file `tests/systems/grid-routing.test.js`; edits in `tests/server/game-room.test.js`.

### W4 — AGENTS.md — status: done
Add Gotcha #44 "AI Engineer Improve-Only Rerouting" (score definition, search, cadence, signature cache, never reverts to default). Fix Gotcha #40's last sentence ("`AIEngineer` prioritizes misaligned tiles along `COOLANT_REACTOR_CORRIDOR`...") and Gotcha #6 "Tactical Dynamic Engineering Boost" if it mentions restoring tiles, so they describe the new behaviour. Add a row to the status table.

## Test plan
Use made-up/deterministic data only (seeded `GameRoom`s, fixed broken-tile sets, seeded RNG such as a small mulberry32).

- **T1 Parity** (`tests/systems/grid-routing.test.js`): for 300 seeded random grids (start from a fresh `ConduitGrid10x10`, randomise every rotatable tile's orientation, break ~0-15 random tiles, EMP ~0-6 random tiles, sometimes break/EMP the reactor or coolant tile), `evaluateGridRouting(grid)` matches `grid.solvePowerFlow()` exactly for `reactorCooled`, every `powerSides[key]`, every `coolantSides[key]`. Call `evaluateGridRouting` BEFORE `solvePowerFlow` (solvePowerFlow with dt=0 doesn't tick timers, but keep the order safe).
- **T2 Purity**: `evaluateGridRouting` and `findBestRerouteMove` do not change any tile field (deep-compare `grid.tiles` before/after).
- **T3 Search correctness**: default grid -> `findBestRerouteMove` returns `null` OR an improving move (assert `toScore > fromScore` and applying the moves gives `toScore` via `evaluateGridRouting`). Rotate (2,4) + break (1,3), (3,3), (2,2) -> returns a move restoring `reactorCooled`. Candidate filter: never returns a broken, EMP'd, empty, reactor, coolant, capacitor, or cross_bridge tile. A pair-only scenario: construct (or find with a seeded search over random layouts) a grid where no single move improves but an adjacent pair does, and assert a 2-move result that strictly improves; if a hand-built one is impractical, assert on a seeded search that when `allowPairs:false` returns null and `allowPairs:true` returns a move, the pair is adjacent and improves.
- **T4 Player reroute preserved (the user's bug)** (`tests/server/game-room.test.js`, seeded `GameRoom`, `aiEnabled: false`, `startMatch`): break a fixed set of 2-3 tiles that lie on default flow paths; simulate a player reroute by repeatedly applying `findBestRerouteMove` until it returns null; precondition: at least one tile orientation differs from `DEFAULT_GRID_LAYOUT` and the score is higher than before the reroute. Record orientations. Then run `AIEngineer.update(ship, enemy, room, 1/60)` for 600 ticks (10 s). Assert every tile orientation is unchanged and `powerConnectedCount` / `coolantConnectedCount` are unchanged. (This test must FAIL against the old code; the coder should confirm by reasoning, or by temporarily running it against the old step 5.)
- **T5 Never worse**: seeded room, break some tiles, randomise orientations of ~10 tiles; for 600 ticks, before/after each `AIEngineer.update`, `evaluateGridRouting(grid).score` after >= before. Broken tiles' orientations never change.
- **T6 Performance**: on a heavily damaged random grid where no move improves (worst case, pairs searched), `findBestRerouteMove` completes in < 50 ms (generous CI bound; log the actual time). Also: after a fruitless search, 60 further `AIEngineer.update` calls with an unchanged grid do not call the search (spy on the module export via a `vi.spyOn` alternative, or assert `ship.aiEngineerState.settledSignature` is set and stays set; choose whatever is reliable with ESM).
- **T7 Cadence**: Ion-storm-style scenario with several harmful rotations: after the first move, no second move happens until 0.5 s of `dt` has accumulated (0.2 s if the reactor is not cooled). Eventually (within ~10 s) the score returns to >= the default layout's score.
- **T8 Existing tests**: rewrite ~L1121 to "AIEngineer leaves a harmless player rotation alone": rotate (0,0) (precondition: score unchanged by that rotation, check via `evaluateGridRouting`), run 120 updates, assert orientation stays 0. ~L3801 and ~L3773 already fail at baseline (see Test results) and are out of scope: leave them as they are. Add one new server-level test instead: seeded room, rotate (2,4) and break (1,3), (3,3), (2,2) so `reactorCooled === false`; one `AIEngineer.update` restores `reactorCooled === true`. `tests/systems/grid-10x10.test.js` `repairOneMisalignedTile` test unchanged.
- **T9 Full suite**: `npx vitest run` — no new failures vs baseline.

## Test results
### Baseline (before any change, 2026-11-16): 735 passed / 12 failed (747), all failures in `tests/server/game-room.test.js`:
1. AI Auto-Crew > enforces 80% baseline power/coolant pool (0.8) after tick 1 ...
2-4. AI Auto-Crew > Phase 13 > toggle_boost and set_boost ...; serializeShip exposes weapons.stabilizerPower ...; boosted main_drive, rcs_thrusters, and sas_computer coolant scales in step()
5. Phase 19 > applies edge dampening field ...
6-11. Reactor Cooling & 10-Second Meltdown (Phase 23 Slice 2) > lobby: disconnecting coolant ...; playing: disconnecting coolant sets inDanger ...; playing: leaving coolant disconnected >= 10.0s ...; playing: when reactor is offline/EMP ...; **AIEngineer: prioritizes damaged subsystems ... (~L3773)**; **AIEngineer: rotates misaligned corridor tile back ... (~L3801)**
12. Ship Explosion ... > 5. delayed reactor meltdown during slow-mo -> Tie
Cause of 6-12 (orchestrator's reading): the `severAllReactorCoolant` helper (~L3524) only severs 3 of the 4 reactor cooling routes; the west route via (9,3) was added later, so `reactorCooled` stays true and the precondition fails. These are pre-existing and OUT OF SCOPE: do not edit them. W3 must not rely on them; T3 covers cooling restore at unit level.

## Review notes
- Orchestrator review: the coder's gate (`score < defaultLayoutScore`) meant a damaged grid still in the default layout was never rerouted (score equals the default score), so the AI could not route around battle damage on its own. Fixed: the gate is now `gridDamaged (any broken or EMP'd tile) || score < defaultLayoutScore`. Added test "routes around battle damage on an untouched default layout" in `tests/server/ai-engineer-reroute.test.js` (fails under the coder's gate). AGENTS.md Gotcha #44 updated.
- Final runs: `ai-engineer-reroute` 8/8 and `grid-routing` 10/10 pass; full suite 753 passed / 12 failed, exactly the baseline set. The flaky renderer texture test passed in this run.

### Coder notes (W1-W4)
- Deviation: the default layout is NOT a local optimum (score 117500; a rotation of (1,2) gives 122000), so pure improve-only made the AI rewire a healthy grid and broke the existing test "3. Railgun Sniper ... boosts railgun" (expects single-side 0.70). Added `computeDefaultLayoutScore(grid)` and a gate in AIEngineer step 5: search only while `score < defaultLayoutScore` (same broken/EMP state). Healthy default and player reroutes at or above default are untouched. Result cache `settledSignature` also set when the gate declines.
- Timings: ~15 us per evaluation; full singles+pairs search 4.4 ms on the default grid (worst measured fruitless), <6 ms worst over 300 random grids.
- Full suite after changes: exactly the 12 baseline failures plus one flaky pre-existing test (tests/client/renderer-spectator.test.js Phase 20 DataTextures; fails intermittently, passes alone 1 run in 3, unrelated).
