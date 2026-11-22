# PLAN - Weapons depot torpedo resupply within 100 m (hull to hull) + resupply feedback

Status: COMPLETE (2026-11-22). W1+W2 done, W3 docs (AGENTS.md #48) by orchestrator; orchestrator reviewed the server diff; full suite green twice (1782 tests). Previous plan archived to `plans/2026-11-22-adaptive-quality.md`.

## Goal & acceptance criteria
User request: "I tried a test where I attempted to restock my torpedoes by getting close to the weapons depot. It did not seem to work (I got very close). Could you make it so one can restock munitions at 100m or less?"

Root cause (orchestrator, verified with a scratch sim, seed 4242): `updateMunitionsDerelict` (`src/world/sector-generator.js` ~616) measures ship CENTRE to depot CENTRE and requires <= `resupplyRange` 80 m (set at ~433), relative speed < 15 m/s, held 5.0 s. Centre 70 m resupplies, centre 90 m never does. With the depot's 50 m hit radius (`DERELICT_HIT_RADIUS`) and a frigate hull, 80 m centre-to-centre is about 5 m of hull gap, i.e. practically touching. There is NO client feedback at all (no banner, no sound for `resupply_complete`), so a player cannot tell why it fails. Torpedoes are the only finite munition (railgun, lasers, flak have no ammo).

Acceptance:
- A1. Resupply range is measured as the SURFACE GAP between the ship hull and the depot: `gap = max(0, distance from depot centre to the ship's hull axis (hull-shape.js: closest point on the capsule axis for the dreadnought, ship centre for sphere hulls) - shipHullRadius - DERELICT_HIT_RADIUS (50))`, where shipHullRadius is the dreadnought capsule radius (22) or the sphere contact radius (`length * CONTACT_SPHERE_FACTOR`, same as `shipContactWith`) and 0 when the ship has no hull info (plain test objects). Resupply when `gap <= DERELICT_RESUPPLY_RANGE_M = 100`. Export the constant from sector-generator.js; the generator sets `resupplyRange: DERELICT_RESUPPLY_RANGE_M` (field now means surface gap; fallback `?? DERELICT_RESUPPLY_RANGE_M`). Add a small exported pure helper (e.g. `derelictResupplyGap(ship, derelict)`) in sector-generator.js (import from ../physics/hull-shape.js) so server and tests share it.
- A2. Unchanged rules: relative speed < `maxRelativeSpeed` (15 m/s), powered (reactor online), held `requiredTractorTime` 5.0 s continuously, +3 torpedoes per cycle, depot not destroyed, intangible ships excluded (already via activeHazardShips).
- A3. New: when the magazine is already at the resupply cap (`weapons.maxMagazine + 6`, the cap used by `resupplyTorpedoes`), the timer does not run and the status is `full`.
- A4. Per-ship status: `updateMunitionsDerelict` sets `ship.resupplyStatus` each call: `null` when out of range / depot destroyed / no derelict; otherwise `{ state: 'docking' | 'too_fast' | 'unpowered' | 'full', progress (0..1), timeRemaining (s), relSpeed (m/s), maxRelSpeed, gap (m) }`. `serializeShip` emits `resupply` with numbers rounded (progress 2 dp, timeRemaining 1 dp, relSpeed 1 dp, gap 0 dp) or `null`. Reset to null on match start/restart (ships are recreated - verify). Not added to replay ships.
- A5. Client banner `#resupply-banner` (`.alert-banner` styling like `#dampening-field-banner`, cyan/teal tone, zero emojis) driven by `BroadsideClient.updateResupplyUI(myShip, gamePhase)` from handleSnapshot next to `updateDampeningFieldUI`, visible on every bridge station while playing and the own ship is alive:
  - docking: `WEAPONS DEPOT — LOADING TORPEDOES ${ (timeRemaining).toFixed(1) }s`
  - too_fast: `WEAPONS DEPOT IN RANGE — MATCH SPEED (${relSpeed} / ${maxRelSpeed} M/S)`
  - unpowered: `WEAPONS DEPOT IN RANGE — REACTOR OFFLINE`
  - full: `WEAPONS DEPOT — MAGAZINE FULL`
  - for 2.5 s after a live `resupply_complete` event with `shipId === this.team`: `TORPEDOES RESTOCKED +3 (MAGAZINE n)`; also play a short existing-style confirmation chirp if a suitable SoundSynth method exists (reuse e.g. conduit click / a new tiny `playResupplyComplete()` two-tone blip), respecting mute and battle-ended gating.
  - hidden otherwise, in lobby, replay, gameover, or when destroyed.
  Banner must not overlap the other banners (stack it like the dampening / wormhole banners do; check CSS).
- A6. 2D fallback ring in renderer.js (~7977, `resupplyRange` circle) draws at `DERELICT_HIT_RADIUS + resupplyRange` (approximate surface range). AI: grep ai-crew.js for derelict resupply logic using 80 m; if any, switch it to the shared helper.
- A7. Docs: AGENTS.md Gotcha #48 bullet "Resupply" with the new rule, status field and banner. No emojis.
- A8. Tests: existing tests that pin the old centre-distance 80 m rule may be updated ONLY where they encode the old range (that is the requested behaviour change); all other assertions stay. New tests: gap helper for sphere hull, dreadnought capsule (broadside vs bow), plain object; resupply at gap 95 m succeeds and at gap 105 m does not; full magazine -> state full, no timer; status states docking / too_fast / unpowered; serializeShip `resupply` rounding and null; client banner texts for each state and the 2.5 s restocked notice (headless DOM mock like other HUD tests, e.g. tests/client/wormhole-hud.test.js).

## Work items
- W1 server (`src/world/sector-generator.js`, `src/server/game-room.js`, `src/server/ai-crew.js` only if needed, tests under tests/world and tests/server): done (2026-11-22; see report: helper `derelictResupplyGap`, `resupply` wire field, 1 existing key-list edit in tests/server/dreadnought-integration.test.js)
- W2 client (`public/js/main.js`, `public/index.html`, `public/css/style.css`, `public/js/renderer.js` ring only, new tests/client/resupply-hud.test.js): done (2026-11-22; 16/16 in resupply-hud.test.js, 270/270 across the six listed suites)
- W3 docs AGENTS.md: done

## Test plan
- New/updated tests per A8; full suite `npx vitest run` (note: grid-wire-memo staleness test has a 60 s timeout; intermittent AI duel tests in tests/server/game-room.test.js are known flaky).
- Manual (user): fly to the depot, match its drift (< 15 m/s), hold within ~100 m of its hull: banner counts down 5 s, then "TORPEDOES RESTOCKED +3".

## Test results
(pending)
