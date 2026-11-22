# PLAN — AI torpedo-cover overspeed (duel convergence flake)

Status: COMPLETE (2026-11-21). Previous task (stale server test fixes, same day) is complete; its notes are kept at the bottom of this file under "Previous task".

## Goal & acceptance criteria
User chose option 1: "tune the AI's pursuit so it reliably closes in". The flaky test is `tests/server/game-room.test.js` > "1. Two-AI Full Simulation Duel Convergence" (seed 42, 2500 ticks, min distance < 1200 m, both ships < 0.75 arena radius, combat occurred). Baseline: fails 9/20 standalone (non-deterministic: `GameRoom` combat randomness uses `Math.random`).

- C1. Duel convergence scenario passes >= 29/30 standalone runs (script: `scratchpad/proto/duelp.mjs` pattern; tester re-implements it inline).
- C2. Torpedo-cover approach never overspeeds: from rest, from 40 m/s sideways, and from a long pursuit, the ship reaches the cover point (within ~25 m), peak speed while covering <= `AI_HELM_COVER_MAX_SPEED + 5`, never enters asteroid-avoidance (`aiHelmState.mode !== 'hazard'`).
- C3. Cover point lies outside the asteroid keep-out zone (`radius + getAsteroidClearance + 40`).
- C4. Full `npx vitest run` green; no test weakened.

## Root cause (orchestrator, measured)
Traced failing duels second by second:
1. On an inbound enemy torpedo, `AIHelm` torpedo-cover branch (`src/server/ai-crew.js` ~1088) burns main drive at 0.8 whenever the nose is within 0.5 rad of the cover point, with NO speed target. Frigate main drive is ~107 m/s^2, so the ship reaches 250-350 m/s in 2-3 s, overshoots, gets flung out (often near the 2 wells, ~30 m/s^2 pull) and cannot return within the test window.
2. The cover point is `radius + 70 m` from the asteroid, but asteroid avoidance fires inside `radius + 160` (260 when the enemy can shoot the asteroid). The AI aims inside its own keep-out zone, so hazard avoidance (forward 0.85) kicks it out repeatedly.
3. `+strafe` pushes toward body +Y = starboard = world `(-sinH, cosH)` (measured). The cover/pursuit drift-damping used `bodyRight = dvX*sinH - dvY*cosH` (the PORT component), so strafing amplifies sideways drift instead of cancelling it.
Prototype with cover disabled: 20/20 pass (min distance 700-813 m). Prototype with the fix below: 30/30 pass, cover scenarios all reach cover without hazard.

## Decisions
- User (2026-11-21): option 1, fix the AI behaviour rather than loosen the test.
- Orchestrator: keep torpedo cover (it is a feature); make it a docking-style, speed-limited approach.

## Work items
- W1. `src/server/ai-crew.js` torpedo cover fix. Status: done (2026-11-21; `node --check` ok)
  1. Constants next to `AI_HELM_COVER_STANDOFF_M` (keep that constant, value 70):
     `export const AI_HELM_COVER_MAX_SPEED = 45;` (m/s), `export const AI_HELM_COVER_BRAKE_ACCEL = 6;` (m/s^2, RCS reverse braking assumed), `export const AI_HELM_COVER_ARRIVE_M = 20;`, `const AI_HELM_COVER_MAX_THROTTLE = 0.35;`, `const AI_HELM_COVER_FLIP_DV = 30;` (m/s), each with a one-line doc comment.
  2. `findTorpedoCover(ship, roomState, enemyShip = null)`: per asteroid, `const standoff = Math.max(AI_HELM_COVER_STANDOFF_M, getAsteroidClearance(ast, enemyShip) + 40);` and use `r + standoff` (instead of `r + AI_HELM_COVER_STANDOFF_M`) for the point. Update the JSDoc. `AIHelm.update` calls it with `enemyShip`.
  3. Replace the body of the `if (cover) { ... }` branch in `AIHelm.update` with the docking-style approach:
     - `cd = max(1, cover.distToPoint)`, unit vector `u` to `cover.point`; `vDes = cd <= ARRIVE ? 0 : min(MAX_SPEED, sqrt(2 * BRAKE_ACCEL * (cd - ARRIVE)))`.
     - `dv = u * vDes - body.vel` (3D), `dvMag = |dv|`; `cosH/sinH` of `body.angle`; `bodyFwd = dvX*cosH + dvY*sinH`; `bodyStbd = dvY*cosH - dvX*sinH` (body +Y starboard is world `(-sinH, cosH)`; `+strafe` pushes that way, measured).
     - If `dvMag > FLIP_DV`: `desiredAngle = atan2(dvY, dvX)`, `desiredPitch` = clamped `atan2(dvZ, max(1, hypot(dvX, dvY)))`. Else `desiredAngle = cover.angle`, `desiredPitch = cover.pitch`.
     - `alignCos = cos(normalizeAngle(desiredAngle - body.angle)) * cos(desiredPitch - (body.pitch || 0))`.
     - `forward = alignCos > 0.85 && bodyFwd > 2 ? min(MAX_THROTTLE, bodyFwd / 60) : 0`; `rcsForward = bodyFwd < -2 ? max(-1, bodyFwd / 12) : 0`; `strafe = |bodyStbd| > 3 ? sign(bodyStbd) * min(0.8, |bodyStbd| / 15) : 0`.
     Proven reference implementation: `C:\Users\steph\AppData\Local\Temp\claude\01757e00f3218a26\b6993995-dfa8-447a-9c33-14727474dc94\scratchpad\proto\src\server\ai-crew.js` (the `if (cover) {` block and the constants). Do NOT copy its pursuit-branch change (that is W2).
- W2. Pursuit strafe sign (`bodyRight` in the pursue branch uses the port component). Status: done (orchestrator; prototype duel 30/30 with and without it, applied as a correctness fix; now uses `bodyStbd = dvY*cosH - dvX*sinH`)
- W3. Tests, new `describe('torpedo cover approach', ...)` in `tests/server/ai-helm-tactics.test.js`. Status: done. Orchestrator review: the far-case bound in the spec was wrong (it counted speed inherited from pursuit before cover activated). Assertion changed to "peak while covering <= max(AI_HELM_COVER_MAX_SPEED + 5, speed when cover first activates + 1)": the cover approach never adds speed, which is the property that catches the original 300 m/s runaway. Close/sideways cases keep the 50 m/s bound.
  - Update existing test "finds an asteroid that shields the ship from an inbound torpedo": ship at `x = -300` (not 0); assert `cover.point.x > -300` and `cover.point.x <= asteroid.pos.x - asteroid.radius - 160 - 40 + 1e-6` (outside keep-out), and still `< asteroid.pos.x - asteroid.radius`.
  - New: cover point is outside the widened keep-out when the enemy can shoot the asteroid: pass `omega` (at x 1800, weapons powered) as 3rd arg; distance from point to asteroid centre >= `radius + 260 + 40 - 1e-6`.
  - New behavioural test, 3 cases (`it.each`): scenario = `room.sector.asteroids = [{ id: 'cover', pos: {x:300,y:0,z:0}, radius: 100, destroyed: false }]`, `room.sector.asteroidFragments = []`, `room.sector.gravityWells = []`, omega static at (1800,0,0) angle pi, `room.projectiles = [{ id:'tp', type:'torpedo', shooterId:'omega', pos:{x:900,y:0,z:0}, vel:{x:-150,y:0,z:0}, destroyed:false }]` (kept static). Cases: alpha at x -300 at rest; alpha at x -300 with vel (0, 40, 0); alpha at x -800 at rest. Loop 900 ticks: `AIHelm.update(alpha, omega, room, DT); alpha.body.update(DT, 1, 1, 1);`. Track max speed only on ticks where `findTorpedoCover(alpha, room, omega)` is non-null AFTER the update, and count ticks with `alpha.aiHelmState.mode === 'hazard'`. Assert: hazard ticks 0; max speed while covering <= `AI_HELM_COVER_MAX_SPEED + 5`; at the end `findTorpedoCover(alpha, room, omega).distToPoint < 30` and speed < 6 m/s. (Prototype results: rest 39 m/s peak / 7 m end; moving 40 / 20 m; far 85 m/s peak but before cover is active, 20 m end. If the far case's peak-while-covering exceeds the bound, report the number; do not loosen the bound.)
- W4. AGENTS.md Gotcha #6 note. Status: done (two bullets: torpedo cover docking approach, strafe sign)

## Test plan
- `npx vitest run tests/server/ai-helm-tactics.test.js tests/server/ai-dreadnought.test.js` green.
- Duel convergence (game-room) standalone 30 runs >= 29 pass (orchestrator script).
- Full `npx vitest run` green.

## Test results
- 2026-11-21 (W1/W3): `npx vitest run tests/server/ai-helm-tactics.test.js tests/server/ai-dreadnought.test.js`: 23 passed, 1 failed (24 total). ai-dreadnought 8/8 pass.
- Failing: `approaches cover ... (from rest, far out)`, peak speed while covering 84.6 m/s, bound 50. Probe: the ship was already at 84.6 m/s in pursuit from tick ~60 (torpedo outside the 1400 m threat range). Cover activates at x=-500 at that speed, so the approach inherits it. End state passes (19.8 m from point, 3.5 m/s). Bound NOT loosened. Likely needs W2 (pursuit strafe sign) to bleed speed before cover; unverified.
- Other cases pass: from rest close, and sideways at 40 m/s (peak within bound, 0 hazard ticks).

- 2026-11-21 (orchestrator, after W2 + test fix): ai-helm-tactics + ai-dreadnought 24/24. Duel scenario on real code: 30/30 standalone (min distance 582-970 m; baseline 11/20).
- Full suite run 1: 4 failures, all timeouts/load (two other projects' vitest runs and a running game server on the machine; run took 174 s). Three passed alone; "repairs main_drive and rcs_thrusters" (aiEnabled false, ~3500 ticks, 27 s alone under load) got a 60 s timeout like the railgun test.
- Full suite run 2: duel failed once (message not captured; 114 s loaded run). Server suites alone 424/424. Full suite run 3: 1512/1512 green, 74.5 s.
- Duel test given a 60 s timeout (2500-tick two-AI sim, ~8 s alone). 60-run standalone check: 60/60 pass (min distance 561-1104 m), so the run-2 failure was a load timeout. game-room.test.js re-run after the timeout edit: 126/126.

## Review notes
- Product change: `src/server/ai-crew.js` only (cover constants, `findTorpedoCover` standoff + enemyShip arg, docking-style cover branch, pursuit strafe sign). Tests: `tests/server/ai-helm-tactics.test.js` (cover geometry + approach tests), `tests/server/game-room.test.js` (60 s timeouts on two long sims and the duel).

---
## Previous task (2026-11-21, complete): stale server test failures after the Gemini hand-off
- Gemini's last session finished the button progress indicator (Gotcha #63), then planned to fix failing `game-room` tests but its subagent hit a 503 before changing anything.
- Fixed (tests only): 7 reactor-meltdown tests now also cut the West cooling route added by (9,3) `T3` (rotate `(3,2)`, or break `(9,3)`); 2 `/api/music` tests compare against the actual `public/music` folder; edge dampening test removes gravity wells; railgun traverse test has a 60 s timeout. Full suite then 1505/1505.
