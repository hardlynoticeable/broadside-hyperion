# PLAN — Helm Panel-less HUDs (RCS + Shields, Tracking, Radar) & Tap-to-Enlarge PiPs

Status: **COMPLETE** (2026-11-16). W1-W3 done; orchestrator review done; `tests/client` 345/345 (twice); full suite 772/784 with only the 12 pre-existing server failures. Manual playtest (item 10) left to the user.

(The previous PLAN.md, Helm flight HUD + RCS lights, was archived to `plans/2026-11-16-helm-flight-hud-rcs-lights.md`.)

## Goal & acceptance criteria
User request: "Please make the RCS Thruster Status panel a HUD (keep the content, get rid of the panel). Also, add an outline of the shields, and have the colour of the lines represent the state of the shields (green to yellow to red). Make the tracking info a HUD display (no panel). And please make the Sector Radar a HUD, and make it larger. Make it so that the helm can tap on the dorsal, port and stern views to enlarge them (max one at a time)."

1. **RCS HUD**: the RCS Thruster Status content (top-down ship diagram, 10 jet lights, OK/DMG/OFF legend) stays, but the panel is gone: no `glass-card`, no card header (`SYS-02` / title), no background, border, blur or shadow. Same top-left position.
2. **Shield outline**: the ship diagram gets an outline of the 4 shield quadrants (fore = top, aft = bottom, port = left, starboard = right; nose-up, hull-relative, so no roll swap). Each quadrant's line colour shows its state, blending **green (full) -> yellow (half) -> red (empty)**. An unpowered quadrant (`shields.online[q] === false`) is drawn red and dashed.
3. **Tracking HUD**: `#helm-enemy-vector` (Helm only; the Weapons one is unchanged) loses its panel (no `glass-card`, background, border, blur, shadow, or `TAC-01` tag). The arrow, status, and both readout lines stay, with a text shadow for legibility over space.
4. **Radar HUD**: `#helm-minimap-card` loses its panel (no `glass-card`, no `RAD-01 SECTOR RADAR` header, no background) and the radar is larger: 240x240 (was 160x160). The radar's own background disc becomes translucent.
5. **Tap-to-enlarge PiPs**: tapping/clicking the Dorsal, Port or Stern inset enlarges it in place in the top-right strip (the others shift left). Only one at a time: tapping another switches, tapping the enlarged one shrinks it. The enlarged view is drawn above the tracking HUD and flight HUD with no HUD text bleeding through.
6. No emojis. Headless Vitest still works. No overlap between Helm HUD elements at 1280x720, 1024x768 and 1280x600 (`max-height: 650px`), except the enlarged PiP, which is allowed to cover the tracking HUD and the right side of the flight HUD (user's choice).
7. `npx vitest run`: all `tests/client` pass; no new failures beyond the 12–13 pre-existing `tests/server/game-room.test.js` failures (see Test results).

## Decisions
- **User**: enlarged PiP placement = "Grow in place" (inset grows where it sits; others shift left; covers tracking readout and the right side of the flight HUD while open).
- **Orchestrator**: the PiPs are scissor-rendered into the main WebGL canvas, which is BEHIND all DOM. So any DOM over an enlarged PiP would draw on top of the picture. Fix: the enlarged slot holds a `<canvas class="pip-mirror">`; right after the renderer draws that slot's viewport, it copies that region of the WebGL canvas into the mirror canvas (`drawImage` in the same frame works without `preserveDrawingBuffer`). The PiP panel gets a higher `z-index` while expanded so the mirror sits above the HUDs.
- Enlarged size about 2.9x: 408x262 (default), so the strip spans about x 548..1264, y 16..278 at 1280x720 and clears the radar (top about 284). Smaller under media queries (see W3).
- Shield colour: `hsl(120 * frac, 85%, 55%)`, where `frac = clamp(hp / maxHp, 0, 1)`. No shield data -> neutral grey `#64748b`.
- Medium task: one `coder` (Sonnet) does W1 -> W2 -> W3 in order (same files), then `tester`, then orchestrator review.

## Layout facts (current CSS, 1280x720)
- `.rcs-panel` top-left (`top: 16px; left: 16px; width: 240px`). `#helm-flight-hud` centred (`top: 118px`, 440x220, x 420..860). `.helm-pip-panel` top-right (`top: 16px; right: 16px`, 3 x 140x90, gap 8, z-index 100, `pointer-events: none`). `#helm-enemy-vector` `top: 114px; right: 16px; width: 240px` (z-index 100). `.helm-minimap-card` `bottom: 196px; right: 16px` (z-index 100). `.virtual-stick-zone` right stick `bottom: 28px`, 150 tall (top edge at bottom 178px). `#helm-throttle-panel` is now panel-less (no header), `bottom: 176px`, `scale(2)`.
- Media queries exist at `max-width: 1100px`, `max-height: 650px`, `max-width: 900px` — check each for `.rcs-panel`, `#helm-minimap-canvas`, `.helm-minimap-card`, `#helm-enemy-vector`, `.pip-slot` copies and update them consistently.
- AGENTS.md Gotcha #18 says `.pip-slot` must have `background: transparent !important` and `pointer-events: none`. Keep the base `.pip-slot` rule as-is (Weapons/other uses); override only `#helm-pip-panel .pip-slot { pointer-events: auto; cursor: pointer; }`.

## Work items

### W1 — RCS HUD + shield outline (`public/index.html`, `public/css/style.css`, `public/js/controls-helm.js`) — status: done
- HTML: remove `glass-card` and `telemetry-panel` classes and the `.card-header` from the RCS block; keep the class `rcs-panel` (tests and layout use it). Add `aria-label="RCS thruster and shield status"`.
- SVG: enlarge the viewBox so a shield outline fits around the hull with >= 6px margin (e.g. `viewBox="0 0 240 290"`, wrap the existing hull/nozzles/lights/labels in `<g transform="translate(10,14)">`; keep all light ids and coordinates inside the group). Move or drop the `FWD` label so it does not collide with the fore arc. Add 4 paths: `id="helm-shield-fore|aft|port|starboard"`, `class="helm-shield-arc"`, arcs of one ellipse around the hull (centre about the hull centre, rx about 104, ry about 132), each covering about 80 deg centred on up / down / left (port) / right (starboard), with small gaps between them. `fill: none; stroke-width: 3; stroke-linecap: round`.
- CSS: `.rcs-panel` panel-less (`background: none; border: none; box-shadow: none; backdrop-filter: none;`), keep position/width; hull drawn as a translucent outline; `.helm-shield-arc.offline { stroke-dasharray: 6 5; }`; light glow/text shadow so it stays readable over space. Same treatment in the media-query copies.
- JS exports in `controls-helm.js`:
  - `getShieldLineColor(hp, maxHp, online = true)` -> `'#64748b'` if `hp` or `maxHp` is not a finite number or `maxHp <= 0`; `'#ef4444'` if `online === false`; else `hsl(${Math.round(120 * frac)}, 85%, 55%)` with `frac = clamp(hp / maxHp, 0, 1)`.
  - In `updateHUD`, for each of `fore, aft, port, starboard`: find `#helm-shield-<q>`; set `el.style.stroke = getShieldLineColor(ship.shields?.hp?.[q], ship.shields?.maxHp?.[q], ship.shields?.online?.[q])`; toggle class `offline` when `online[q] === false`; set `data-pct` to the rounded percent. Guard missing elements/`style`.

### W2 — Tracking HUD + Radar HUD (`public/index.html`, `public/css/style.css`, `public/js/renderer.js`) — status: done
- Tracking: in `#helm-enemy-vector` remove the `glass-card` class and the `TAC-01` `panel-tag` span (keep `#helm-enemy-status`, `#helm-enemy-arrow`, `#helm-enemy-bearing`, `#helm-enemy-velocity`). CSS: `#helm-enemy-vector { background: none; border: none; box-shadow: none; backdrop-filter: none; -webkit-backdrop-filter: none; }` and a dark text shadow (`0 0 4px rgba(0,0,0,0.9)`), plus an `.obscured` variant that does not rely on a border. Do not change `.enemy-vector-card` base styles or `#weapons-enemy-vector`.
- Radar: in `#helm-minimap-card` remove `glass-card` and the `.card-header`; canvas `width="240" height="240"`; CSS `#helm-minimap-canvas { width: 240px; height: 240px; }`, `.helm-minimap-card { width: 240px; background: none; border: none; box-shadow: none; backdrop-filter: none; }` keeping `bottom: 196px; right: 16px`; `.minimap-body` padding 0. Media queries: `max-width: 1100px` -> canvas 180px; `max-height: 650px` -> canvas 160px and make sure the card's top edge stays below `#helm-enemy-vector` (about y 78..140 there) at 1280x600. Update the `.helm-minimap-card` width in those queries to match.
- `renderer.js` `SpaceRenderer.renderArenaMiniMap`: change the background disc fill from opaque `#070b14` to translucent `rgba(7, 11, 20, 0.35)`. Nothing else in the radar drawing changes. (Grep tests for `#070b14` expectations first and update only those describing the radar background.)

### W3 — Tap-to-enlarge PiPs (`public/index.html`, `public/css/style.css`, `public/js/controls-helm.js`, `public/js/renderer.js`) — status: done
- HTML: each `.pip-slot` in `#helm-pip-panel` gets `role="button" tabindex="0" aria-pressed="false"` and an `aria-label` (`Enlarge dorsal view` etc.), plus a child `<canvas class="pip-mirror" aria-hidden="true"></canvas>` (before the label span).
- CSS:
  - `#helm-pip-panel .pip-slot { pointer-events: auto; cursor: pointer; }`; `.pip-mirror { position: absolute; inset: 0; width: 100%; height: 100%; display: none; border-radius: inherit; }`; `.pip-slot.pip-expanded .pip-mirror { display: block; }`; `.pip-label` stays above the mirror (`position: relative; z-index: 1` or similar).
  - `#helm-pip-panel .pip-slot.pip-expanded { width: 408px; height: 262px; }`, `#helm-pip-panel.has-expanded { z-index: 160; }` (below modal overlays at 200 and the header at 250); `align-items: flex-start` on the strip so the small insets stay at the top.
  - Smooth `transition: width 0.15s, height 0.15s` is fine.
  - Media: `max-width: 1100px` -> expanded `340x218`; `max-height: 650px` -> expanded `300x192`. Check what `.pip-slot` sizes those queries already use and keep the expanded size about 2.5–3x.
- `controls-helm.js`:
  - Export `nextExpandedPip(current, tapped)` -> `null` if `tapped === current`, else `tapped` (valid keys `'dorsal' | 'side' | 'stern'`; anything else -> `current` unchanged).
  - `HelmController`: `this.expandedPip = null`; `setExpandedPip(key)` applies `pip-expanded` + `aria-pressed` to the matching `.pip-slot[data-pip=key]`, removes them from the others, toggles `has-expanded` on `#helm-pip-panel`; returns the new key. `togglePip(key)` = `setExpandedPip(nextExpandedPip(this.expandedPip, key))`, gated on `this.isActive` (viewing is allowed in lobby and after battle; do not use the full `canHandleInput()` battle-end gate). Play `playConduitClick` if available.
  - In `bind()`, attach `click` listeners on each `#helm-pip-panel .pip-slot` (and `keydown` Enter/Space) calling `togglePip(slot.dataset.pip)`; `stopPropagation()` so the tap does not reach the space canvas. Remove them in `destroy()`. Must not break headless tests (guard `document`, `querySelectorAll`).
- `renderer.js` `renderMultiAnglePips3D`: after `this.webglRenderer.render(this.scene, this.pipCamera)` for a slot, if the slot element has class `pip-expanded` and contains `canvas.pip-mirror`, size the mirror's backing store to `vw x vh` (only when changed) and copy: `mctx.drawImage(this.canvas, vx, canvasPxHeight - vy - vh, vw, vh, 0, 0, vw, vh)` where `canvasPxHeight = this.canvas.height` (WebGL viewport y is from the bottom; drawImage source y is from the top). Wrap in try/catch. In the blackout branch, fill an expanded slot's mirror with `#02040a` too (the existing `slot.el.getContext` fill can stay). Also keep the existing `savedVisibility` restore in `finally` intact.

## Test plan
New tests in `tests/client/helm-hud-panels-pip.test.js` unless noted.
1. `getShieldLineColor`: (100,100) -> `hsl(120, 85%, 55%)`; (50,100) -> `hsl(60, ...)`; (0,100) -> `hsl(0, ...)`; hp > max clamps to 120; negative hp clamps to 0; `online === false` -> `#ef4444`; missing hp/max or max 0 -> `#64748b`.
2. `updateHUD` with mocked DOM (pattern in `tests/client/helm-hud-rcs.test.js`): the 4 shield arcs get the right `style.stroke`, `offline` class only on the unpowered quadrant, `data-pct`; missing arc elements do not throw.
3. `nextExpandedPip`: null -> 'dorsal'; 'dorsal' + 'dorsal' -> null; 'dorsal' + 'stern' -> 'stern'; invalid key -> unchanged.
4. `setExpandedPip` / `togglePip` with mocked slots + panel: only one slot has `pip-expanded` at a time, `aria-pressed` matches, panel `has-expanded` toggles, toggling the same slot clears; inactive controller (`isActive = false`) ignores taps.
5. Renderer mirror: a fake `webglRenderer` + `this.canvas` (height 720) + a slot with class `pip-expanded`, a fake `getBoundingClientRect`, and a fake `canvas.pip-mirror` whose ctx records `drawImage` -> called once with source y = `720 - vy - vh` and size `vw x vh`; non-expanded slots are NOT mirrored; a throwing `drawImage` does not break the loop. (If the full `renderMultiAnglePips3D` is too heavy to drive headless, extract the copy into an exported/static helper, e.g. `SpaceRenderer.copyPipToMirror(sourceCanvas, slotEl, vx, vy, vw, vh)`, and test that directly.)
6. `renderArenaMiniMap` background disc uses `rgba(7, 11, 20, 0.35)` (recording ctx).
7. Static markup/CSS (update `tests/client/frontend-assets.test.js` or the new file): `.rcs-panel` element has no `glass-card` class and no `SYS-02`; `#helm-shield-fore|aft|port|starboard` exist; `#helm-enemy-vector` has no `glass-card` and no `TAC-01`; `#helm-minimap-card` has no `glass-card` and no `RAD-01`; `#helm-minimap-canvas` is 240x240 in HTML and CSS; each helm `.pip-slot` has `role="button"` and a `canvas.pip-mirror`; CSS has `#helm-pip-panel .pip-slot` with `pointer-events: auto` and `.pip-expanded` sizing; base `.pip-slot` still has `pointer-events: none` and `background: transparent !important`; no emojis. Existing assertions that describe the replaced panels (e.g. minimap `width: 176px`, `RAD-01`) are updated to the new layout, not deleted.
8. `npx vitest run` — full suite; no new failures vs baseline.
9. Orchestrator reviews the diff (z-order, mirror y-flip, overlap maths, listener cleanup).
10. Manual (user): open Helm, check readability of the panel-less HUDs over bright and dark backgrounds, take shield damage and watch the arcs shift green -> yellow -> red, tap each inset to enlarge/switch/shrink, confirm no HUD text shows over the enlarged picture.

## Test results
- Baseline (previous task, 2026-11-16): 12–13 failures, all in `tests/server/game-room.test.js` (reactor cooling/meltdown, Phase 13 boost, 80% pool, Phase 19 dampening, explosion Tie #5; one flaky). Out of scope.

- Tester run (2026-11-16, W1–W3 done, tester: Haiku):
  - `npx vitest run tests/client` run 1: 9 files, 345 passed, 0 failed. Run 2: 9 files, 345 passed, 0 failed.
  - `npx vitest run tests/client/renderer-spectator.test.js` alone: 81 passed, 0 failed. The "generates and caches deterministic RGBA DataTextures" test passed in all three runs, so no flake seen. `git diff --stat -- public/js/textures.js` is empty and textures.js is not in `git status`, so it was not touched.
  - `npx vitest run` (full): 784 tests, 772 passed, 12 failed. All 12 are in `tests/server/game-room.test.js` (Phase 13 boost x3, 80% pool x1, Phase 19 dampening x1, reactor cooling/meltdown x6, Tie #5 x1), all within the baseline set. NEW failures: none.
  - Test mapping in `tests/client/helm-hud-panels-pip.test.js` (19 tests, all pass): item 1 covered (lines 57-75), item 2 covered (107, 121), item 3 covered (134), item 4 covered (162, 181, 195), item 5 covered (244-302), item 6 covered (305), item 7 covered (328-380).
  - Partly covered, not blocking: item 7 asserts only `background: none` on `.rcs-panel` and `.helm-minimap-card` (not border, shadow or backdrop-filter); the tracking text-shadow is not asserted; the expanded PiP sizes for the media queries (340x218, 300x192) and minimap sizes (180px, 160px) under media queries are only partly asserted (the 180px and 160px canvas widths are asserted; the expanded PiP media sizes are not). Item 6 overlap at 1280x600 and 1024x768 has no automated test (manual check only).
  - Emoji scan (Node, Extended_Pictographic and Emoji_Presentation, plus ZWJ and VS16) of public/index.html, public/css/style.css, public/js/controls-helm.js, public/js/renderer.js, tests/client/helm-hud-panels-pip.test.js: 0 lines in all five files.
  - No product code or tests were changed.

## Review notes
- Orchestrator review (2026-11-16): checked `copyPipToMirror` (y-flip, expanded-only, try/catch, blackout fill), `setExpandedPip`/`togglePip` and listener cleanup in `destroy()`. Added a `blur()` after pointer taps on a PiP so no focus ring lingers (keyboard Enter/Space still works). Coder's one-off texture-cache test failure did not reproduce in 3 tester runs (textures.js untouched). AGENTS.md updated (Gotcha #18 PiP override, Gotcha #43 additions).
