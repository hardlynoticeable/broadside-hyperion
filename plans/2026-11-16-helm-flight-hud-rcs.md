# PLAN — Helm Flight HUD, RCS Top-Down Status Diagram & RCS Fault Alert

Status: **COMPLETE** (2026-11-16). W1, W2 done; orchestrator review done (bank pointer sign fixed); `tests/client` 326/326; full suite has no new failures (12 pre-existing server failures remain). Manual playtest (item 11) left to the user.

(The previous PLAN.md, ship explosion FX, was archived to `plans/2026-11-16-ship-explosion-fx.md`.)

## Goal & acceptance criteria
User request: "Make the Kinematic Telemetry panel a HUD display instead. Replace the RCS Thruster Nozzles panel with a top-down diagram of the ship, and instead of showing a percentage of damage, show a green light where the thruster is, that turns to yellow and then red when it isn't working. And make a slight alert sound when the helm uses a manoeuvre that uses a damaged RCS jet."

1. The `SYS-01 KINEMATIC TELEMETRY` glass card is gone from the Helm console. In its place is a transparent fighter-style flight HUD (`#helm-flight-hud`) over the centre of the Helm POV view: no card background or border, glowing phosphor-green text and lines, `pointer-events: none`.
2. The HUD shows all the old readouts with the SAME element ids and SAME text formats (existing tests depend on them): `#helm-speed` (`50.0 m/s`), `#helm-heading` (`045.0°`), `#helm-omega` (`0.000 rad/s`), `#helm-roll-telemetry` (`12.0° (0.10 rad/s)` + ` [INVERTED]`), `#helm-pitch` (`+5.0°`), `#helm-alt` (`+120m`), `#helm-throttle` (`40%`).
3. The HUD also draws, on `#helm-hud-canvas`: a scrolling heading tape, a fixed boresight/waterline symbol, a pitch ladder that moves with pitch and rotates with roll, and a roll (bank) scale with a pointer.
4. The `SYS-02 RCS THRUSTER NOZZLES` pill grid is replaced by a top-down (nose-up) ship diagram with one light per RCS jet at the jet's physical position. No percentages anywhere.
5. Light colours: **green** = working, **yellow** = damaged (health below 75%, reduced thrust), **red** = not working (health 0, jet unpowered, or the `rcs_thrusters` system has 0 power). A jet that is firing gets a brighter glow on top of its colour.
6. When the helm commands a manoeuvre that uses a yellow or red jet, a slight, short alert sound plays once (not repeatedly while the input is held; at most once per 1.2 s).
7. No emojis (project rule). Headless Vitest tests keep working (no hard DOM/Canvas dependency). Layout does not overlap other Helm HUD elements at 1280x720, 1024x768, and `max-height: 650px`.
8. `npx vitest run` passes except the known pre-existing Phase 19 edge-dampening failure (baseline recorded under Test results).

## Decisions
- Medium task: orchestrator plan, one `coder` (Sonnet: UI layout + canvas maths are subtle) for both work items in order, then `tester`, then orchestrator diff review.
- Light thresholds (orchestrator's call, easy to change via one constant): green `health >= 75`, yellow `0 < health < 75`, red `health <= 0 || powered === false || powerMap.rcs_thrusters <= 0 || thruster missing`. Weapon hits remove 50–60 health per hit, so one hit = yellow, two = red; drones repair back up through yellow to green.
- Overheat does NOT change the light colour (lights show damage/power only, as asked).
- The alert fires for manual helm manoeuvres (yaw, pitch, strafe, RCS forward/back, roll) and Stop Roll. It does NOT fire for SAS / auto-orient / turn-and-burn (the computer picks jets automatically, so it would nag constantly).
- Keep the existing light element ids (`rcs-bowPort`, ..., `rcs-bow-dorsal`, `rcs-bow-ventral`, `rcs-stern-dorsal`, `rcs-stern-ventral`) so existing mocks and the id lookup in `updateHUD` keep working.
- The CSS layout test asserting `.rcs-panel { top: 216px }` describes the old layout the user asked to replace; update it to the new layout (this is a requirement change, not test weakening).

## Layout constraints (measured from current CSS, 1280x720)
- Left column: free once the telemetry card is removed. RCS diagram goes there: `.rcs-panel { top: 16px; left: 16px; width: 240px; }` (media queries: `max-width: 1100px` -> `top: 8px; left: 8px; width: 220px`; `max-height: 650px` -> `top: 8px; left: 8px; width: 210px`, and the SVG must shrink to fit above `#stick-left-zone` (bottom 28px, height 150px), e.g. SVG height ~ 180px).
- Top-right: `.helm-pip-panel` (3 x 140x90 PiPs, x ~828..1264, y 16..106); `#helm-enemy-vector` at `top: 114px; right: 16px; width: 240px` (x 1024..1264).
- Bottom centre: `#helm-throttle-panel` is `scale(2)` anchored `bottom: 176px`, so its top edge is near y ~350 at 720p. `.helm-actions-bar` at bottom 14px.
- Therefore the HUD box: `.helm-flight-hud { position: absolute; top: 118px; left: 50%; transform: translateX(-50%); width: 440px; height: 220px; pointer-events: none; z-index: 20; background: none; border: none; }` (needs a selector that beats `.console-hud > * { pointer-events: auto; }`, e.g. `.console-hud > .helm-flight-hud`). Media: `max-width: 1100px` -> `width: 400px; top: 112px`; `max-height: 650px` -> `top: 100px; transform: translateX(-50%) scale(0.62); transform-origin: top center`.

## Work items

### W1 — Flight HUD (`public/index.html`, `public/css/style.css`, `public/js/controls-helm.js`) — status: done
- Remove the `telemetry-panel telemetry-top-left` card and its CSS (`.telemetry-top-left` incl. media-query copies). Keep `.telemetry-row/.t-label/.t-val` only if still used elsewhere (grep first).
- Add `#helm-flight-hud` inside `#console-helm .console-hud` containing `<canvas id="helm-hud-canvas" width="440" height="220">` (CSS-sized to fill the box) plus absolutely positioned DOM readouts:
  - top centre: boxed heading `#helm-heading` (above the tape)
  - left column: `VEL` `#helm-speed` (boxed, largest), `THR` `#helm-throttle`, `ω` `#helm-omega`
  - right column: `ELEV` `#helm-alt` (boxed), `PITCH` `#helm-pitch`, `ROLL` `#helm-roll-telemetry`
  - HUD colour `#4ade80` with `text-shadow: 0 0 6px rgba(74, 222, 128, 0.7)`, `var(--font-mono)`, transparent background.
- In `controls-helm.js` add exported pure helpers (unit-testable):
  - `HUD_PX_PER_DEG = 4` (pitch ladder scale).
  - `computeHudLadderTransform(pitchRad, rollAngleRad)` -> `{ rotation: -rollAngleRad, offsetY: pitchDeg * HUD_PX_PER_DEG }` (canvas y points down; nose up (+pitch) moves the horizon DOWN, so `offsetY > 0` for `pitch > 0`; positive `rollAngle` = roll to starboard = clockwise as seen by the pilot, so the horizon turns counter-clockwise = `ctx.rotate(-rollAngle)`). Explain the sign in a comment referencing AGENTS.md Gotcha #19.
  - `drawFlightHud(ctx, width, height, ship)` that draws: heading tape (+/-40 deg visible, minor tick every 5 deg, major every 10, 3-digit labels every 30 deg, centre caret), roll scale arc (ticks at 0, +/-10, 20, 30, 45, 60, pointer at current bank, clamped visually), pitch ladder clipped to the centre region (lines every 10 deg from -80 to +80, solid above horizon, dashed below, numeric labels both ends, a longer horizon line at 0), fixed centre waterline "W" symbol. Must balance every `save()` with `restore()`. Use only basic 2D context calls (`save, restore, translate, rotate, beginPath, moveTo, lineTo, arc, stroke, fill, fillText, rect, clip, setLineDash, clearRect`), each guarded so a mock that lacks `setLineDash` does not throw.
- In `updateHUD`, keep the existing text updates (same ids, same formats) and then draw: get `#helm-hud-canvas`; if it exists and `getContext` is a function and returns a context, call `drawFlightHud`. Never throw if canvas or context is missing.

### W2 — RCS top-down diagram, lights & fault alert (`public/index.html`, `public/css/style.css`, `public/js/controls-helm.js`, `public/js/main.js`) — status: done
- Replace the `.rcs-grid` pills with an inline SVG (`<svg id="rcs-ship-diagram" viewBox="0 0 220 260" ...>`) inside the same `.rcs-panel glass-card`; header `SYS-02` / `RCS THRUSTER STATUS`. Draw a nose-up hull silhouette (nose at top, engine bell at bottom, simple polygon in the existing alloy/cyan line style) and one `<circle class="rcs-light nominal">` per jet, each with a `<title>`:
  - Physical layout from `getThrusterCoords` (`src/physics/constants.js`): lateral jets at `rx = +/-0.4 L`, `ry = -/+0.5 W` (port = left side of the nose-up diagram, starboard = right): `rcs-bowPort` bow-left edge, `rcs-bowStarboard` bow-right edge, `rcs-sternPort` stern-left edge, `rcs-sternStarboard` stern-right edge, each with a small nozzle mark pointing outward.
  - Pitch jets on the centreline at bow and stern (`rx = +/-0.4 L`): dorsal light (`rcs-bow-dorsal`, `rcs-stern-dorsal`) and ventral light (`rcs-bow-ventral`, `rcs-stern-ventral`) side by side or stacked, with tiny `D` / `V` labels.
  - Roll jets amidships (`rx = 0`): `rcs-dorsalRoll`, `rcs-ventralRoll`, tiny `R+` / `R-` (or `RD` / `RV`) labels.
  - A small legend under the diagram: green `OK`, yellow `DMG`, red `OFF` dots.
  - No percentages, no `.rcs-state` spans.
- CSS: `.rcs-light.nominal { fill: #22c55e }`, `.damaged { fill: #facc15 }`, `.offline { fill: #ef4444 }` with a slow red pulse, `.firing` adds a bright glow (`filter: drop-shadow(...)` / larger stroke). Remove the old `.rcs-grid` / `.rcs-pill` rules. Panel positions per Layout constraints above.
- `controls-helm.js` exported pure helpers:
  - `RCS_JET_HEALTHY_THRESHOLD = 75`.
  - `getRcsJetStatus(thruster, rcsSystemPower = 1)` -> `'offline'` if `!thruster || !(thruster.health > 0) || thruster.powered === false || rcsSystemPower <= 0`; `'damaged'` if `thruster.health < 75`; else `'nominal'`.
  - `getManeuverJets(input, ship)` -> array of unique nozzle keys used by `{ turn, strafe, pitch, roll, rcsForward, stopRoll }` (magnitude threshold `0.001`), matching `RigidBody.commandPilot`: `turn > 0` -> `bowPort, sternStarboard`; `turn < 0` -> `bowStarboard, sternPort`; `strafe > 0` -> `bowPort, sternPort`; `strafe < 0` -> `bowStarboard, sternStarboard`; `pitch > 0` -> `bowVentral, sternDorsal`; `pitch < 0` -> `bowDorsal, sternVentral`; `roll > 0` -> `dorsalRoll`; `roll < 0` -> `ventralRoll`; `rcsForward != 0` -> all four lateral jets; `stopRoll === true` -> `ventralRoll` if `ship.rollOmega > 0.001`, `dorsalRoll` if `< -0.001`, nothing otherwise.
- `updateHUD`: replace the pill loop. For each of the 10 nozzle keys find the element (camelCase id, then kebab id as today), remove `nominal/damaged/offline/firing/destroyed`, add `getRcsJetStatus(...)` result (using `ship.powerMap?.rcs_thrusters ?? 1`), add `firing` if not offline and (`isFiring` or `throttle > 0`), and set `data-status`. Do not write any text.
- Fault alert in `HelmController`:
  - `checkRcsFaultAlert(extra = {})`: if `!this._lastShip` or hyperspace Stage 0 (same test as `stopRoll`) -> reset `this._rcsFaultActive` to an empty Set and return false. Compute `jets = getManeuverJets({ ...this.state, stopRoll: extra.stopRoll === true }, this._lastShip)`, `faulty = jets.filter(k => getRcsJetStatus(ship.thrusters?.[k], rcsPower) !== 'nominal')`. `isNew = faulty.some(k => !this._rcsFaultActive.has(k))`. Set `this._rcsFaultActive = new Set(faulty)`. If `isNew` and `now - this._lastRcsFaultAlertAt >= 1200` ms, play `this.sound.playRcsFaultAlert()` (if it exists), set `_lastRcsFaultAlertAt = now`, return true. Otherwise return false. `now` from `this._now ? this._now() : (performance?.now?.() ?? Date.now())` so tests can inject time. Initialise `_lastRcsFaultAlertAt = -Infinity`.
  - Call it from `emitHelmInput(extra)` (after building the message) only when `this.canHandleInput()` is true; when inputs are reset/zeroed, `jets` is empty and the active set clears naturally.
- `public/js/main.js` `SoundSynth.playRcsFaultAlert()`: a slight two-tone warning chirp, e.g. triangle 880 Hz for 0.07 s then 660 Hz for 0.09 s, peak gain about 0.07 (quieter than `playRcsHiss` 0.18), total under 0.3 s, through `this.dest(ctx)`. Same contract as other SFX: returns `false` if no ctx or muted, `true` on success, never throws.

## Test plan
New tests go in `tests/client/helm-hud-rcs.test.js` (new file) unless noted.
1. `getRcsJetStatus`: health 100 -> nominal; 75 -> nominal; 74 -> damaged; 1 -> damaged; 0 -> offline; `powered: false` (health 100) -> offline; rcsSystemPower 0 -> offline; `undefined` thruster -> offline.
2. `getManeuverJets`: each axis/sign mapping above; combined turn+strafe deduplicates; `stopRoll` with `rollOmega` +0.5 / -0.5 / 0; all-zero input -> `[]`.
3. `computeHudLadderTransform`: pitch +10 deg -> offsetY +40; pitch -5 deg -> -20; rollAngle 0.3 -> rotation -0.3.
4. `drawFlightHud` with a recording mock ctx: does not throw, `save` count === `restore` count, calls `fillText` with a heading label; works when `setLineDash` is missing.
5. `updateHUD` with mocked DOM (pattern from `tests/client/frontend-assets.test.js` ~line 2270): lights get `nominal` / `damaged` / `offline` / `firing` classes correctly (incl. kebab ids and `rcs_thrusters` power 0 -> all offline), no element `textContent` is set to a `%` string by the RCS loop; telemetry ids still get the same text (`helm-speed` `50.0 m/s`); missing `#helm-hud-canvas` or a canvas without `getContext` does not throw; a canvas with a mock ctx gets drawn on.
6. Fault alert (mock `sound` with `playRcsFaultAlert` counter, injected `_now`, `_lastShip` with `bowPort.health = 40`): turn right -> plays once; emitting again while held -> no replay; release then press again within 1.2 s -> no play; after 1.2 s -> plays; turn left (healthy `bowStarboard` + `sternPort`) -> no play; a red (health 0) jet in use -> plays; `_lastShip = null` -> no play; Stage-0 hyperspace -> no play; `stopRoll()` with `rollOmega > 0` and damaged `ventralRoll` -> plays.
7. `SoundSynth.playRcsFaultAlert`: returns false when muted and when no AudioContext; returns true with a mock ctx; every source node reaches the destination (copy the graph-reachability approach used in `tests/client/wormhole-hud.test.js`).
8. Static asset checks (update `tests/client/frontend-assets.test.js`): html contains `id="helm-flight-hud"`, `id="helm-hud-canvas"`, all 7 telemetry ids, `id="rcs-ship-diagram"`, all 10 light ids with `rcs-light`; html no longer contains `KINEMATIC TELEMETRY` or `class="rcs-state"`; CSS layout test updated to `.rcs-panel { top: 16px; left: 16px }` and `.helm-flight-hud { top: 118px; left: 50% }`; no emojis in changed files.
9. `npx vitest run` — full suite; only the known baseline failure(s) allowed.
10. Orchestrator reviews the diff (sign conventions, overlap, no stray `%` text, alert gating).
11. Manual (user): open Helm, check HUD readability over space, take RCS damage, watch lights go yellow then red, press a manoeuvre that uses the damaged jet and hear the chirp.

## Test results
- Baseline before changes (2026-11-16, full suite): **13 failed / 707 passed (720)**, all in `tests/server/game-room.test.js` (a rerun of that file alone gave 12; one is flaky). Failing groups: Phase 19 edge dampening (known); Reactor Cooling & Meltdown (6 tests); Phase 13 boost protocol (3); 80% baseline pool (1); explosion Tie #5 (delayed reactor meltdown). These predate this task (they likely relate to the unfinished grid tile (9,3) plan archived in `plans/2026-11-16-grid-tile-9-3-upside-down-t.md`) and are out of scope. Acceptance for this task: no NEW failures; all `tests/client` pass.

- Tester run (2026-11-16, tester agent, test-plan items 1–9):
  - `npx vitest run tests/client`: **326 passed / 0 failed** (8 files; helm-hud-rcs.test.js 27/27).
  - `npx vitest run` (full): **12 failed / 735 passed (747)**. All 12 failures are in `tests/server/game-room.test.js` and fall inside the baseline groups: Phase 13 boost protocol (3), 80% baseline pool (1), Phase 19 edge dampening (1), Reactor Cooling & Meltdown (6), explosion Tie #5 (1). **No NEW failures.** The count moved from 13 to 12 (the flaky test passed this run). Total test count rose from 720 to 747 from the new test files.
  - Emoji scan (Unicode Extended_Pictographic, dingbats, ZWJ/VS16 and U+1F000–1FFFF) on `public/index.html`, `public/css/style.css`, `public/js/controls-helm.js`, `tests/client/helm-hud-rcs.test.js`: **none found**.
  - Item coverage in `tests/client/helm-hud-rcs.test.js`: 1 = `getRcsJetStatus` > "classifies health and power"; 2 = `getManeuverJets` > the four tests (mapping, dedupe, stopRoll, zero input); 3 = `computeHudLadderTransform` > "shifts the ladder down..."; 4 = `drawFlightHud` > "balanced save/restore..." and "tolerates a context without setLineDash..."; 5 = `HelmController.updateHUD flight HUD and RCS lights` (5 tests: light classes, power-0 offline, telemetry text, missing canvas, canvas drawn); 6 = `HelmController RCS fault alert` (7 tests incl. rising edge, 1200 ms cooldown, healthy-only silence, red jet, null ship/Stage-0, stopRoll, SAS silence); 7 = `SoundSynth.playRcsFaultAlert` (3 tests: muted/no ctx, reachability and short duration, throw safety); 8 = `Helm HUD and RCS diagram markup` (4 tests: ids, 10 lights and no `rcs-state`, CSS layout, no emojis).
  - Coverage gaps: (a) item 8 asked for the static checks to be added to `tests/client/frontend-assets.test.js`; they live in the new file instead, and the CSS layout check is only in the new file, so verify that `frontend-assets.test.js` has no stale `.rcs-panel { top: 216px }` assertion (it passed, so none appears to be left). (b) Item 5's "no `%` text" is covered only implicitly by the "never writes text" test, not by an explicit `%` assertion. (c) Item 6's "turn left plays nothing" is covered by the healthy-only test, not by a left-turn case against a damaged `bowPort`. (d) Item 10 (diff review) and item 11 (manual playtest) are not run here.

## Review notes
(pending)
- Orchestrator review (2026-11-16): logic matches the plan; pitch-ladder and ladder-roll signs checked against the physics/Three.js conventions (positive pitch = nose up, positive rollAngle = starboard roll). **Fixed** the bank-scale pointer, which moved with `+roll` (opposite to the horizon); it now uses `-roll` so it turns with the horizon like a sky pointer. Confirmed `HelmController` receives `sound: this.sound` in `main.js`. Known cosmetic: the ROLL readout wraps to 2 lines when `[INVERTED]` is shown. AGENTS.md updated (Phase 26 row, Gotcha #43, #19/#23 layout notes).
