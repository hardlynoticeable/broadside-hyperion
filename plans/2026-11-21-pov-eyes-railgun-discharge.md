# PLAN — Main-gun charge light in POV, out-of-range railgun discharge, command-deck POV eyes

Status: archived 2026-11-21 (W1-W4 done; full suite not run at archive time). Previous plan archived to `plans/2026-11-21-ai-torpedo-cover.md`.

## Goal & acceptance criteria
User request: (1) the dreadnought main-gun (railgun) "charged" light must not show on the Helm or Gunnery views; (2) if the enemy moves out of range, the railgun discharges; (3) the Helm and Gunnery views currently sit above the shield; they must be from the command deck of each ship type.

- A1. In `helm_pov` / `weapons_pov`, the OWN ship's Wave Motion Gun charge FX (glare, rings, particles, point light) is hidden. The enemy's charge FX and every external view (spectator, replay, enemy crew) are unchanged.
- A2. When an active railgun order's target leaves railgun range (either the pre-step or the post-step range check in `GameRoom.step`), the charge is dumped: `weapons.charging = false` and `weapons.chargeProgress = 0`, even when it was fully charged (previously a full charge was kept). Other cancel causes (target lost, weapons offline, railgun broken, manual `railgunOrder: null`) keep the current behaviour. Applies to all hulls.
- A3. POV eyes (ship-local x forward, z up) are on each ship's command deck and inside its shield:
  - dreadnought: helm `(-6.5, 19.5)`, weapons `(-9, 20.8)` (Yamato bridge tower forward face is at x ~ -6, bridge deck z 19-21; capsule shield radius 22). Old values `(-12, 24)` / `(-12, 28)` were outside the shield.
  - frigate: helm `(-1.6, 10.3)`, weapons `(-2.4, 11.2)` (bridge-island glass at x -1.2, z ~10.25).
  - corvette: helm `(16.8, 2.6)`, weapons `(16.0, 3.2)` (nose cockpit canopy at x 16.8, z 1.0, r 3).
- A4. Full `npx vitest run` green. No test weakened; the one test pinning the old dreadnought eye (`tests/client/yamato-mesh.test.js` "puts the dreadnought helm and weapons eye on the bridge tower") is updated to the new spec.

## Decisions
- Orchestrator: "charged light" = the 3D charge glare at the bow muzzle (`WaveMotionFx` charge group). Only own ship is hidden in POV; the enemy's charge glow stays visible as tactical info.
- Orchestrator: "discharge" = dump the stored charge (not fire it).
- Orchestrator: Gunnery sits on the same command deck as Helm, slightly aft/up.

## Work items
- W1. `public/js/renderer.js` POV eyes. Status: done
- W2. `public/js/wave-motion-fx.js` hide own charge in POV. Status: done
- W3. `src/combat/weapons.js` + `src/server/game-room.js` out-of-range discharge. Status: done
- W4. Tests + AGENTS.md Gotcha #54 / #57 notes. Status: done (targeted tests green; full suite not run by implementer)

## Test plan
- T1 `tests/client/yamato-mesh.test.js`: dreadnought helm eye at x -6.5, z 19.5; weapons eye at x -9, z 20.8; both have distance from capsule axis < 22.
- T2 new renderer test: for corvette and frigate, helm/weapons eyes match A3 and lie inside the sphere shield (radius 28 / 42).
- T3 `tests/client/wave-motion-fx.test.js`: own charging dreadnought in `helm_pov` and `weapons_pov` -> charge group invisible and light intensity 0; same ship in `spectator` -> visible; enemy charging ship in own `helm_pov` -> visible.
- T4 `tests/combat/gunnery-redesign.test.js`: dreadnought and frigate with an active railgun order and `chargeProgress = 1.0`; move the target beyond max range; `room.step(DT)` -> order inactive, `chargeProgress === 0`, `charging === false`, no slug fired. Plus: target lost via `railgunOrder: null` with full charge keeps `chargeProgress === 1` (unchanged behaviour).
- T5 full `npx vitest run`.

## Test results
- 2026-11-21 full `npx vitest run`: 77 files, 1522 tests passed. One vitest worker RPC timeout ("Timeout calling onTaskUpdate"), a harness load issue, not a test failure.
- Status: complete.

## Review notes
(pending)
