# PLAN — Smooth ship motion (client snapshot interpolation)

Status: **COMPLETE** (2026-11-18), pending an in-game feel check by the user. Previous PLAN.md (Yamato dreadnought) archived to `plans/2026-11-18-yamato-dreadnought.md`.

## Goal & acceptance criteria
User: "When looking at views of the ships, they seem to move in a very jittery fashion. Why is that?" -> "Yes; please [fix it]."

Diagnosis (orchestrator):
- `SpaceRenderer.syncShips3D` (`public/js/renderer.js` ~5146) snaps every mesh to the newest snapshot's `pos/angle/pitch`. Snapshots arrive at ~30 Hz; the browser renders at 60-144 Hz, so objects hold for 2-5 frames then jump. `main.js` keeps `lastSnapshot`/`lastSnapshotTime` but nothing uses them.
- Server broadcasts are unevenly spaced: `fixed-step-loop.js` runs on `setTimeout` (Windows: 15-31 ms resolution), runs 1-3 ticks per pump, and `app.js` sends at most one snapshot per pump, so gaps vary ~16-50 ms. Wi-Fi adds more.
- `main.js` startLoop copies the raw own-ship position into the camera, so POV/follow views shake as a whole.

Acceptance criteria:
- C1. New pure module `public/js/snapshot-interpolator.js` (no three import, no DOM, headless-safe) exporting `SnapshotInterpolator` (and small pure helpers: `lerpAngle`, etc.).
- C2. Timeline uses the server `tick` (1 tick = 1000/60 ms), NOT arrival time, so uneven arrival does not show. Render time = estimated server time minus an adaptive render delay.
- C3. Interpolated (between the two samples that bracket render time): every ship's `pos`, `vel`, `angle` (shortest arc), `pitch`, `rollAngle` (shortest arc), and dreadnought `weapons.turrets[].yaw/elev` by `id` (shortest arc); `projectiles` by `id`; `sector.asteroidFragments`, `sector.dynamicDebrisChunks` (rock bits: also `angle` shortest arc), and `sector.debrisChunks` `pos` by `id`. All other fields come from the newer sample (`b`) for ships/entities.
- C4. With a constant-velocity ship and jittered arrivals (gaps 16-50 ms, average 33 ms), sampling at 60 fps gives smooth motion: every per-frame step is within 35% of the mean step, no backwards steps.
- C5. When render time passes the newest sample (late packet): extrapolate ships and projectiles from the newest sample using `vel` and `omega`/`pitchOmega`/`rollOmega` (pitch clamped to +/-80 deg) for at most `maxExtrapolationMs` (default 100), then hold. Only while the newest snapshot's `state === 'playing'`.
- C6. Discontinuities snap, never smear: if a ship's move between `a` and `b` exceeds `max(|a.vel|, |b.vel|) * gapSec * 2 + 50` m, or `hyperspace.state` / `wormhole.state` / `wormhole.transitCount` / `destroyed` changes between `a` and `b`, use `b` unchanged for that ship. Same distance rule for projectiles and debris.
- C7. Entities only in `b` (new): projectiles with `vel` are placed at `b.pos - vel * (b.time - renderTime)`; others at `b.pos`. Entities only in `a` (gone) are not rendered.
- C8. Reset the buffer on: tick going backwards, reconnect, replay start/end. When the newest snapshot's `state !== 'playing'` (lobby, gameover before replay), `apply()` returns the base unchanged (pass-through).
- C9. Snapshots are READ-ONLY (Gotcha #50: unchanged values are shared by reference). Never mutate inputs; build copies. Tests deep-freeze inputs.
- C10. Non-kinematic data is unchanged: `apply(base, nowMs)` returns a shallow copy of `base` (default: newest pushed) with only `ships`, `projectiles` and the three `sector` lists replaced. `events`, `state`, `players`, `sector.asteroids` etc. stay the base's (same references), so event FX/dedupe behaviour is exactly as today.
- C11. Wiring, `public/js/main.js`: `handleSnapshot` pushes every live snapshot (after `withLiveAsteroidMotion`). In `startLoop`, the non-replay, non-engineer branch builds `renderSnap = this.interpolator.apply(this.currentSnapshot, now)` and uses it for `this.renderer.render(...)`, the follow camera (`this.camera.x/y/z`), `weapons.updateGunnerView(dt, myShip)`, and the enemy edge indicator. HUD/telemetry, minimap, controllers' `latestSnapshot`, sound and lead reticle keep using the raw `currentSnapshot`. Replay branch: a second interpolator instance fed with `buildReplayRenderSnapshot` output keyed on the replay frame (timeline `rf.frameIndex * 2` ticks when `frameIndex` is defined, else `rf.tick`), pushed only when the frame index changes; render `replayInterp.apply(renderSnap, now)` so per-frame event dedupe in `renderSnap.events` is preserved. Reset both on replay transitions and reconnect.
- C12. Wiring, `public/js/spectator.js`: same pattern. Live: push in the snapshot handler; `getActiveRenderSnapshot()` (non-replay) returns `interp.apply(this.lastSnapshot, now)` so `updateCamera` and render use it. Replay: second instance as in C11, applied before the `events` override in `renderLoop` (the override must still decide events).
- C13. Adaptive render delay: estimate the base clock offset as the running minimum of `arrivalMs - tick * TICK_MS` (allow slow upward drift ~1%/sample to follow clock drift). Lateness `L = offset_i - baseOffset`; `lateMax = max(L, lateMax * 0.98)`; target delay = clamp(`avgIntervalMs + lateMax + 5`, `minDelayMs` 40, `maxDelayMs` 150). Move the actual delay toward the target by at most 5% of elapsed real time per `apply` call (no visible time warps). Options overridable via constructor.
- C14. Add `/js/snapshot-interpolator.js` to `APP_SHELL_ASSETS` in `public/sw.js` (do NOT bump `CACHE_VERSION`); update any test that enumerates the asset list accordingly.
- C15. `npm test`: no new failures vs baseline; new tests `tests/client/snapshot-interpolator.test.js` pass; `node --check` on changed files. AGENTS.md: new table row + Gotcha #56; architecture tree entry.

## Decisions
- Orchestrator: interpolate everything (own ship included) on one timeline so relative positions stay consistent for gunnery. Cost: ~40-80 ms extra visual delay on LAN. Own-ship prediction rejected (inconsistent timelines, correction snaps).
- Orchestrator: lead reticle and aim stay on raw server data (the server fires in server time).
- Orchestrator: intact asteroids (`asteroidMotion`, < 1 m/s) are not interpolated.
- Orchestrator: no server change in this task. Steadier broadcast pacing is a possible follow-up.

## Research findings
- Ship wire fields (`serializeShip`, `src/server/game-room.js` ~3710): `id, team, pos, vel, angle, omega, pitch, pitchOmega, rollAngle, rollOmega, rollState`, `hyperspace`, `wormhole`, `destroyed`, `weapons.turrets[{id,yaw,elev,...}]` (dreadnought only).
- Projectiles (live ~4217, replay ~4096): `id, type, pos, vel, aimAngle, aimPitch, radius, lifetime, ...`.
- Fragments: `serializeAsteroidFragment` (~143) has `id, pos` (no vel). Rock bits `serializeDebrisChunk` (~165): `id, kind:'rock', pos, angle, omega`. Debris-field chunks are raw records.
- Snapshot `tick` (~4204) increments once per `step()` while playing/gameover; `startMatch`/`restartMatch` reset it to 0 (~948); lobby does not advance it.
- Replay frames carry `tick` and `frameIndex` (~4174); playback is one frame per 2 server ticks.
- Renderer processes `snapshot.events` every frame (`syncParticles3D`), so the base's `events` reference must be passed through unchanged.

## Work items
- W1. `public/js/snapshot-interpolator.js` + `tests/client/snapshot-interpolator.test.js` (C1-C10, C13). Status: done (incl. review fix R1)
- W2. Wire into `main.js`, `spectator.js`, `sw.js` (C11, C12, C14) + wiring tests (`tests/client/snapshot-interpolation-wiring.test.js`). Status: done
- W3. AGENTS.md updates (C15): table row, architecture entry, Gotcha #56. README has no relevant section. Status: done

## Test plan
Unit (`tests/client/snapshot-interpolator.test.js`), all inputs deep-frozen:
1. Halfway lerp: samples at tick 10 and 12, render time at tick 11 -> pos halfway, angle halfway.
2. Angle wrap: angle 3.1 -> -3.1 interpolates through pi, not through 0. Same for rollAngle and turret yaw.
3. Jitter smoothing (C4): ship at constant 120 m/s, snapshots every 2 ticks with arrival gaps cycling 16/50/33/20/47 ms; sample at 16.67 ms frames for 2 s after warm-up; every step within 35% of mean, none backwards.
4. Extrapolation (C5): stop pushing; pos keeps advancing with vel up to 100 ms, then holds. No extrapolation when `state !== 'playing'`.
5. Teleport (C6): pos jump of 3000 m in 2 ticks, or `hyperspace.state` change -> rendered pos equals `b`'s, never in between.
6. Reset (C8): tick decreasing clears the buffer (next apply = newest snapshot's values); `state: 'lobby'` -> `apply` returns the base object itself.
7. Entities (C7): projectile only in `b` back-extrapolated along vel; projectile only in `a` absent; fragments and rock bits lerped by id; debris chunk lerped by id.
8. Pass-through (C10): result `events`, `players`, `sector.asteroids` are the same references as the base's; inputs unmodified (frozen).
9. Adaptive delay (C13): with steady arrivals, delay settles near the 40 ms floor or interval-plus-margin; after a 120 ms-late packet it rises; it never jumps more than the 5% rate limit per call.
Wiring (existing client test patterns, headless):
10. `BroadsideClient.handleSnapshot` pushes into `this.interpolator`; the render path calls `renderer.render` with the interpolated snapshot (stub renderer, check ship pos is between two pushed snapshots).
11. `SpectatorApp.getActiveRenderSnapshot()` returns an interpolated snapshot in live play and the replay path still overrides events per frame index.
12. `public/sw.js` lists `/js/snapshot-interpolator.js`.
Full suite: `npm test` vs baseline; `node --check` on changed files.

## Test results
- Baseline (before any change, 2026-11-18): 69 files / 1409 tests; **15 failed, all in `tests/server/game-room.test.js`** (12 assertion failures in railgun jam/repair, AI drone repair, 0.8 pool, Phase 13 boost x3, duel convergence, dampening field, reactor meltdown x5 + AIEngineer x2, delayed-meltdown tie; 3 of the 15 were 15 s timeouts, possibly load from a concurrent run). Pre-existing; server code is out of scope.

## Review notes
- Coder deviations accepted: turret `elev` plain lerp (bounded 0..90 deg); clock creep fixed 0.02 ms/push; no extrapolation for destroyed / jumping / wormhole-transit ships; SpectatorApp interpolators are lazy getters (tests build it via `Object.create`).
- R1 (orchestrator review, fixed): baseline could not recover from a server stall (fixed-step loop drops backlog > ~83 ms, so tick time falls permanently behind wall clock; creep alone would take minutes and the view would freeze). Fix: per-sample lateness; if min lateness over the last 15 samples > 25 ms (`rebaseThresholdMs`, `rebaseWindow`), rebase `baseOffset` by it (`rebaseCount`). Tests: 300 ms stall recovers within ~1.2 s; ordinary jitter never rebases.
- Concurrent edits: during verification another editor was modifying `controls-weapons.js`, `main.js`, `index.html` (gunnery targeting; `clearTargetingOverlay` referenced but not yet defined), which breaks any test that constructs `BroadsideClient`. Not part of this task.
- After W1/W2 + R1: `node --check` clean on the 4 changed JS files. `snapshot-interpolator.test.js` 13/13. `snapshot-interpolation-wiring.test.js` 4/4, once the other editor defined `clearTargetingOverlay` (before that, the 2 BroadsideClient tests failed during construction, inside `controls-weapons.js`). Full suite during concurrent editing: 46 failed / 1426. These are the 15 baseline failures (unchanged), 29 traced to the in-progress gunnery work, plus 2 unclear but outside this task: a frontend-assets railgun pinch test in `controls-weapons.js`, and a `railgunMaxRange` key added to the server weapons serialization. 0 traced to the interpolator. A later `tests/client` re-run: 3 failed, all in frontend-assets (other editor's files); the set changes between runs while that work continues.
