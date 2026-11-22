# PLAN — Asteroid Chunks Pass Through Wormholes

Status: **COMPLETE** (2026-11-17; see Test results and Review notes).
(Previous PLAN.md, Network Lag Fixes, archived to `plans/2026-11-17-network-lag-fixes.md`.)

## Goal & acceptance criteria
User request: "asteroid chunks that get sucked into the black holes should also pass through the wormhole; like the ships do. Please try to do this in a way that is economical, in terms of rendering."

"Asteroid chunks" = medium asteroid fragments (`sector.asteroidFragments`) and dynamic debris (`sector.dynamicDebrisChunks`, mostly `kind: 'rock'` rock bits). Debris-FIELD chunks (`sector.debrisFields[].debrisChunks`) are out of scope.

Acceptance criteria:
- C1. A live chunk whose path this tick crosses the photon ring (`well.wormholeRadius ?? WORMHOLE_RING_RADIUS`, 40 m) of a well that has a paired well enters transit. The check is swept (segment `pos -> pos + vel*dt`), so fast chunks cannot tunnel past. Only during `state === 'playing'`. A chunk with an active re-entry cooldown (5.0 s, `WORMHOLE_REENTRY_COOLDOWN_SEC`) does not enter.
- C2. While in transit (`WORMHOLE_TRANSIT_SEC` = 4.5 s, same as ships) the chunk is NOT in `sector.asteroidFragments` / `sector.dynamicDebrisChunks`, so it is not serialized, rendered, collided, targeted, or counted for LOS/hyperspace clearance. It is held in a server-only list on the room (`this.debrisWormholeTransits`), never in `this.sector` (the sector is serialized and delta-tracked).
- C3. On completion the chunk is re-inserted into its original list at `exitWellPos + exitDir * WORMHOLE_EXIT_DISTANCE` (150 m) with velocity `exitDir * calculateEscapeVelocity(exitPos, allWells) * WORMHOLE_ESCAPE_MARGIN` (1.15). `exitDir` = entry velocity direction (fallback +X), with the same anti-ping-pong rule as ships (shared helper, so ship behaviour is byte-for-byte unchanged).
- C4. Ejected medium fragments are flagged `wormholeEjected = true` and `updateAsteroidFragments` skips its drift drag for them (otherwise drag would slow them below escape velocity and they would fall back in and ping-pong forever). Gravity still applies. They leave the arena and are removed by the existing out-of-arena rule.
- C5. Events: `debris_wormhole_enter { transitId, debrisId, debrisKind, pos, radius, wellId, exitWellId, wellPos }` and `debris_wormhole_exit { transitId, debrisId, debrisKind, pos, radius, wellId, exitDir, speed }`, where `debrisKind` is `'fragment'` or `'debris'` and `transitId` is a room-unique increasing integer. Both are in `REPLAY_EVENT_TYPES`.
- C6. Hold list capped at `DEBRIS_WORMHOLE_MAX_TRANSITS = 64`; when full, a chunk that crosses the ring is simply swallowed (removed, enter event emitted, no exit). Hold list resets with the sector (constructor and match start/restart).
- C7. Rendering is economical: no per-chunk meshes, vortexes, lights or allocations during transit. Client FX = a fixed pool of `DEBRIS_WORMHOLE_FLASH_POOL = 8` additive glare sprites created lazily once and reused (round-robin, oldest stolen). Entry flash (cool tint `0xbfd8ff`) at the event `wellPos`, exit flash (warm tint `0xffe2b0`) at the exit `pos`. Pool sprites are hidden, never disposed, by `clearEffects3D()`. Events dedupe by `${type}:${transitId}`.
- C8. No test weakened. Full suite: no new failures beyond baseline. `node --check` on changed files. No emojis.

## Decisions
- Orchestrator: reuse the ship transit time (4.5 s), exit distance, escape margin, cooldown and anti-ping-pong rules ("like the ships do").
- Orchestrator: held chunks leave the live lists entirely (rather than staying with a hidden flag), so every existing consumer (collisions, projectiles, AI LOS, hyperspace clearance, derelict blast, serialization, replay capture, renderer) handles them correctly with no changes.
- Orchestrator: cooldowns are kept in a `WeakMap` keyed by the chunk object (not a property), so non-rock dynamic chunks, which are serialized as raw records, do not gain a churning field.
- Orchestrator: no client audio for chunk transits (not requested; keeps it cheap). No 2D-fallback/minimap changes (the chunk simply disappears and reappears).

## Research findings
- `src/systems/wormhole.js`: `findWormholeEntry(prevPos, pos, wells)` swept check; `beginWormholeTransit` computes `dir` from velocity (fallback nose heading) and applies anti-ping-pong (`WORMHOLE_ANTI_PINGPONG_DOT = 0.3`); `completeWormholeTransit` places at `exitPos` with escape velocity * 1.15.
- `src/server/game-room.js` step section "3c" (~line 2217): `updateAsteroidFragments(...)`, `ageDynamicDebris(...)`, `DYNAMIC_DEBRIS_MAX` trim. Rock bits are integrated later in the "Ship-vs-Debris & Debris Kinematics" loop (~line 2580). Sector is rebuilt at ~line 239 (constructor) and ~line 813 (match start/restart).
- `src/world/sector-generator.js` `updateAsteroidFragments` applies `FRAGMENT_DRIFT_DRAG` down to `FRAGMENT_RESIDUAL_SPEED` (4 m/s).
- `public/js/renderer.js`: `_makeWormholeGlare(tint)` returns a camera-facing additive plane (uniforms `uI`, `uTint`), oriented each frame with `glare.quaternion.copy(this.camera3d.quaternion)`. `syncParticles3D(events, dt, slowMo, sector)` is the event entry point; `clearEffects3D()` resets FX. Physics `(x, y, z)` -> three `(x, -y, z)`.

## Work items
- W1 (server) — **done** (coder: 10 + 4 new tests; wormhole/fragment suites 46/46; orchestrator reviewed diff) — `src/systems/wormhole.js`, `src/server/game-room.js`, `src/world/sector-generator.js`, new `tests/systems/debris-wormhole.test.js` (+ a room-level test in `tests/server/game-room-wormhole.test.js`).
- W2 (renderer) — **done** (coder: 8 new tests; renderer-wormhole + renderer-dust still green, 31/31; orchestrator reviewed diff) — `public/js/renderer.js`, new `tests/client/renderer-debris-wormhole.test.js`.
- W3 (docs) — **done** (AGENTS.md table row, Gotcha #42 scope note, new Gotcha #51) — orchestrator: AGENTS.md gotcha + component table row.

## Test plan
- T1 unit (wormhole.js): `computeWormholeExitDir` matches previous ship behaviour (velocity dir; fallback; anti-ping-pong pushes away from entry well). Existing `tests/systems/wormhole.test.js` and `tests/server/game-room-wormhole.test.js` still pass unchanged.
- T2 unit: `findDebrisWormholeEntry` hits when the segment crosses the ring, misses outside it, ignores unpaired wells, catches a fast chunk that would tunnel past in one tick.
- T3 unit: `beginDebrisWormholeTransit` / `completeDebrisWormholeTransit` place at `exitWellPos + dir*150` with speed `escape * 1.15`.
- T4 unit: `updateAsteroidFragments` skips drag for `wormholeEjected` fragments, still applies it to others.
- T5 room: a fragment and a rock bit aimed at a paired well's centre during `playing` vanish from the sector lists and the snapshot, emit `debris_wormhole_enter`, reappear after ~4.5 s near the paired well with speed >= escape velocity, emit `debris_wormhole_exit`, and are not re-captured within the cooldown. In `lobby` no transit happens. Cap at 64 swallows extras. Hold list is reset on match restart.
- T6 renderer: events create at most 8 glare sprites total (pool), repeated events reuse them, duplicate `transitId` does not spawn twice, flashes fade to hidden, `clearEffects3D()` hides them without disposing, no-scene renderer does not throw.
- T7 full suite x1 (+ rerun of any failing file alone); `node --check` on changed files.

## Test results
- Tester, 2026-11-17: `node --check` 4/4 OK. Targeted 7 files 77/77 pass (debris-wormhole 10, wormhole 16, game-room-wormhole 9, asteroid-fragments 11, renderer-debris-wormhole 8, renderer-wormhole 14, renderer-dust 9).
- Full suite: 48 files, 1093 tests, 1081 pass / 12 fail, all 12 the known baseline in `tests/server/game-room.test.js`. No new failures; known flakes did not occur this run.

## Review notes
- Orchestrator reviewed both diffs: hold list and cooldown WeakMap are room-level (not serialized); hot-path entry test allocates only on hit; backwards splice is safe; ship exit-direction logic moved verbatim into `computeWormholeExitDir`. Renderer pool: 8 sprites, no per-frame allocation, hidden not disposed in `clearEffects3D()`. final-reviewer skipped (medium task).
