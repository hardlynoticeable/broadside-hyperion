> ARCHIVED 2026-11-16 while still in progress (W1 todo) to start the unrelated explosion-overhaul task. Resume from here.

# PLAN — Grid tile (9,3) upside-down T to match engineering-mockup.png

Status: in progress (2026-11-16)

## Goal & acceptance criteria
User request: the tile above Shield Aft (row 9, col 3) must be an upside-down T as drawn in `engineering-mockup.png`.

1. `DEFAULT_GRID_LAYOUT[9][3]` in `src/systems/grid-10x10.js` is `'T3'` (ports W, N, E). **Already done by orchestrator.**
2. All tests that encoded the old turn-0 layout (Coolant 7/11, single-route reactor cooling) are updated to the new, correct behaviour. The tests must keep checking the same mechanics (per-side caps, boost caps, meltdown on loss of cooling, AI corridor repair, etc.). Do not delete or weaken a test; rewrite its setup or expected numbers.
3. AGENTS.md and code comments that say "Coolant reaches 7/11" are updated.
4. `npx vitest run` passes except the pre-existing, unrelated Phase 19 edge-dampening test (`applies edge dampening field ...`), which already failed before this change.

## Decisions
- User answer (2026-11-16): **"Match diagram, update tests"**. Accept the new gameplay balance (coolant reaches all 11 systems at turn 0; reactor gets an extra cooling route).

## Facts (measured by orchestrator with the new layout, turn 0, frigate, no modules)
- `powerConnectedCount = 11`, `coolantConnectedCount = 11` (was 7), `reactorCooled = true`, `poolLimited = true`, `totalPower ≈ 8.8`.
- Power side counts: `sas_computer 3`; `shields_aft, main_drive, weapons_torpedo, shields_port, weapons_laser` = 2; `shields_fore, rcs_thrusters, hyperspace, shields_starboard, weapons_railgun` = 1.
- Power values (water-filled 8.8 pool): the six 2+-side systems = `0.883333333`; the five 1-side systems = `0.7`.
- Coolant values: `sas_computer 1.0`, all other 10 = `0.7`. `totalCoolant = 8`.
- Default reactor cooling path is still the direct row-2 bridge `[2,10]..[2,3]`.
- **New west cooling route** into reactor W port: `... [9,5],[9,4],[9,3],[9,2],[9,1],[8,1]..[3,1],[3,2],[2,2],[2,3]`.
  - With `(2,4)`, `(1,3)`, `(3,3)` all damaged, cooling is still connected via this route. Additionally damaging `(2,2)` or `(9,3)` disconnects it.
  - With rotations `(2,4)`, `(1,4)`, `(3,3)`, cooling still connects via this route. Additionally rotating `(3,2)` or `(9,3)` once disconnects it (rotating `(2,2)` or `(2,1)` does NOT).
- Damaging `(9,3)` alone restores coolant to 7/11 (useful if a test specifically needs the old 7/11 1-side coolant situation).

## Work items
### W1 — Update tests (`tests/systems/grid-10x10.test.js`, `tests/server/game-room.test.js`) — status: done (2026-11-21, remaining game-room meltdown tests finished; see plans/2026-11-21 notes in PLAN.md)
29 tests fail. Categories:
- Hard-coded `coolantConnectedCount` 7 / `reached.size` 7 → 11 (and update test names/comments).
- Power expectations of `1.0` for systems that now get `0.883333333` because the pool is shared among more 2-side systems; side-count expectations (e.g. sas_computer 2 → 3).
- Boost tests expecting a 1-side system capped at 0.70 that now has 2 sides (pick a system that is still 1-side, e.g. `shields_fore`, `rcs_thrusters`, `hyperspace`, `shields_starboard`, `weapons_railgun`, or damage `(9,3)` in that test's setup).
- Meltdown / reactorCooled=false tests (grid and game-room, including AIEngineer corridor tests and "delayed reactor meltdown during slow-mo -> Tie"): also sever the new west route (e.g. damage `(2,2)` or `(9,3)`, or rotate `(3,2)`/`(9,3)`). The AIEngineer corridor tests should still verify the AI rotates corridor tiles back; choose a west cut the AI won't undo in a way that defeats the test, and read `AIEngineer` in `src/server/ai-crew.js` to confirm.
- Coolant-scaling numbers (e.g. expected `0.984` now `1.344`): recompute from the new coolant values rather than copying actual output blindly; make sure the new number is explained by the facts above.

### W2 — Docs (`AGENTS.md`, comment at `src/systems/grid-10x10.js` above `DEFAULT_GRID_LAYOUT`) — status: done (orchestrator)
Replace "Coolant ... reaches 7/11" wording with 11/11 and mention the west cooling route.

## Test plan
- `npx vitest run tests/systems tests/server` → all pass except the pre-existing dampening test.
- Full `npx vitest run` → same.

## Test results
(pending)

## Review notes
(pending)
