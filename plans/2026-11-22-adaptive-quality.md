# PLAN - Adaptive quality for tablets and slower devices

Status: COMPLETE (2026-11-22). Final review APPROVED; WI-F review fixes applied; full suite green twice (95 files, 1751 tests) after giving the grid-wire-memo staleness test a 60 s timeout (it timed out under parallel load; assertions unchanged). Manual device checks pending (user). Previous plan (debris wormhole FX, another session, complete) archived to `plans/2026-11-21-debris-wormhole-fx.md`.

## Goal & acceptance criteria
User request: "Please proceed with adaptive quality for tablets/slower devices. Including lower render resolution and 30 FPS. Skip the helm picture-in-pictures for tablets also."

Context: the optimization audit (AGENTS.md Gotcha #67) already capped the render pixel ratio at 1.5 (`MAX_RENDER_PIXEL_RATIO` in public/js/renderer.js), fixed PiP viewports to CSS px, deduped sparks and shared FX assets; the sky dome is baked to a cube map (Gotcha #58). Turning the backdrop off saves little now, so it is only the last tier.

Acceptance (to be refined by the planner):
- A1. Quality tiers (one shared definition used by the bridge client `public/js/main.js` and the spectator `public/js/spectator.js`):
  - `high`: pixel ratio min(devicePixelRatio, 1.5); uncapped frame rate; full FX budgets; Helm PiPs on (desktop).
  - `medium`: pixel ratio min(devicePixelRatio, 1.0); uncapped; FX budgets ~0.75.
  - `low`: pixel ratio 0.75 (render buffer below CSS size, CSS stretches); 30 FPS cap; FX budgets ~0.5; Helm PiPs off.
  - `minimal`: pixel ratio 0.6; 30 FPS cap; FX budgets ~0.25; Helm PiPs off; cosmic backdrop hidden (the plain legacy starfield / black clear instead).
- A2. Auto mode (default): measure frame intervals over rolling windows (ignore hidden tab, the lobby/drydock overlay, replays' first second, and intervals > 100 ms). Step DOWN one tier when the average frame interval stays above ~22 ms (below ~45 FPS) for 2 consecutive ~2 s windows while uncapped, or the 30 FPS-capped tier cannot hold ~30 FPS. Step UP only after a long spell of headroom (e.g. 20 s average < 13 ms when uncapped); from a 30 FPS-capped tier, try one tier up at most once per 60 s, and if that tier then drops again, lock the lower tier for the rest of the session (no flip-flopping). Respect a minimum dwell time per tier (e.g. 6 s).
- A3. iPad Low Power Mode / displays capped at 30 Hz: when intervals are a stable ~33 ms (low variance) and per-frame JS work is small, that is a display cap, not slowness; do not step down further because of it.
- A4. Tablets: detect tablets (coarse primary pointer and no fine pointer, `navigator.maxTouchPoints > 1`, including iPadOS reporting as Mac). On tablets: Helm PiPs are never rendered (and their DOM slots hidden), and Auto starts at `medium` instead of `high`.
- A5. 30 FPS cap: implemented in the rAF loops by skipping frames (render only when >= ~33.3 ms minus a small tolerance has passed since the last rendered frame), keeping snapshot handling, input and audio unaffected (snapshot interpolation already renders on its own timeline, Gotcha #56). Use real dt across skipped frames.
- A6. Manual override in the drydock (lobby overlay) and on `/spectate` if cheap: Graphics `Auto / High / Medium / Low / Minimal`, Frame rate `Auto / Unlimited / 30 FPS`, Helm PiPs `Auto / On / Off`. Stored per device in localStorage (wrapped in try/catch; works without it). No emojis.
- A7. Tier changes apply live: renderer pixel ratio + setSize, FX budgets, PiP visibility, backdrop visibility (Gotcha #58: `clearEffects3D()` forces `cosmicBackdrop.setVisible(true)` on every lobby frame; the quality setting must win). Changing pixel ratio must keep PiP viewport math and `copyPipToMirror` correct (Gotcha #67).
- A8. No gameplay/server changes. Engineer station is already 2D at 30 FPS (Gotcha #62); leave it, except that the quality manager must not count engineer frames as 3D frames.
- A9. Pure, unit-tested decision logic (a headless module, e.g. `public/js/quality-manager.js`), registered in `public/sw.js` APP_SHELL_ASSETS. Full suite green. AGENTS.md gotcha + table row.

## Decisions (orchestrator defaults; user may tune)
- Tier values above; Auto default; tablets start at medium, PiPs never on tablets in Auto.
- 30 FPS cap engages automatically at low/minimal, or always when the user picks 30 FPS.
- A small, unobtrusive HUD indication is NOT required; log tier changes to console only (optional `?quality=` URL param for testing is fine).

## Planner findings (2026-11-22)
- three r187 `setPixelRatio` accepts < 1 (stores, calls setSize(w,h,false)); viewport/scissor multiply by ratio and round, so the Gotcha #67 PiP math works at any ratio. `#space-canvas` is CSS-stretched (style.css ~511). `renderMultiAnglePips3D` / `copyPipToMirror` follow `this.dpr`; keep `this.dpr` == applied ratio.
- `updateWarpStreaks3D` (renderer.js ~2575) calls `cosmicBackdrop.setVisible(true)` every non-jump frame and `clearEffects3D` (~929) every lobby frame, so the backdrop quality flag must be checked at RENDER time, not via setVisible.
- Existing loop tests use mock renderers without `webglRenderer` and rAF timestamps below `performance.now()` (negative intervals); Node 26 `navigator` has no `maxTouchPoints`; stubbed window has no localStorage. So: defaults must be desktop/high/uncapped, never sample without `renderer.webglRenderer`, never skip frames when cap is 0 or the delta is negative.

## Decisions (added 2026-11-22, orchestrator defaults)
- Tablet Auto ceiling = medium (manual High allowed). Thresholds as in QUALITY_CONFIG below. Fewer nebula crackles at low/minimal accepted. Drydock "ACTIVE: <TIER>" readout kept. /spectate gets dimmed Graphics + Frame-rate selects. Explosion PointLight hitch deferred.

## Spec

### S1. FX-budget hooks (renderer.js). `this.fxScale = 1`; `setFxScale(s)` clamps [0.1, 1]; `_fxCount(base, min = 1) = Math.max(min, Math.round(base * (this.fxScale ?? 1)))`. All at spawn time except H8 (live hide). At fxScale 1 every count is unchanged.
- H1 ~6776-6849 spark/chunk count per hit event (6-14): `count = this._fxCount(count, 2)` before the loop.
- H2 ~6897 `while (this.particles3D.length > 150)` -> `> this._fxCount(150, 30)`.
- H3 ~976 dust puffs per cloud (`DUST_STAGE_SPECS` ~580: stage1 24 incl. 6 core, stage2 6): `const n = this._fxCount(spec.count, Math.max(2, spec.core))`, loop `i < n`, `isCore = i < spec.core` unchanged (core first). Flash unchanged.
- H4 ~1039 `DUST_PUFF_CAP` (200): `> this._fxCount(DUST_PUFF_CAP, 50)`.
- H5 ~6326 explosion concurrency `>= 4` -> `>= this._fxCount(4, 1)`.
- H6 ~6366 fireball puffs `i < 10` -> `this._fxCount(10, 3)`.
- H7 ~6442 `FRAG_COUNT = 48` -> `2 * this._fxCount(24, 6)` (stays even; second wave `i >= FRAG_COUNT/2`, hull chunks `i < 12` intact).
- H8 ~5232 nebula puff update loop (25 puffs): `keep = this._fxCount(24, 6)`; puff at index j: `p.sprite.visible = p.isCore || j <= keep`; `continue` before opacity/colour math when hidden. `userData.puffs` keeps all 25.
- H9 ~5217 bolt accumulation: `* Math.max(0.35, this.fxScale ?? 1)`.
- H10 ~5173 post-surge burst `i < 20` -> `this._fxCount(20, 6)`.
- Skipped: muzzle/debris-wormhole flash pools, warp/wormhole FX, wave-motion FX, explosion secondaries (9, audio-synced, test-pinned)/smoke/rings, rock/asteroid/fragment mesh detail, starfields, antialias, explosion PointLight, instancing.

### S2. Pixel ratio (renderer.js). Computed at ~742 (ctor) and ~2730 (resize), applied ~817-818 and ~2738-2739, backdrop ~1133 and ~2751.
- `this.qualityPixelRatioCap = null` before ~742. `export const MIN_RENDER_PIXEL_RATIO = 0.5`. `_computeRenderPixelRatio()`: `r = min(MAX_RENDER_PIXEL_RATIO, window.devicePixelRatio || 1)`; if cap finite > 0, `r = min(r, cap)`; return `max(MIN_RENDER_PIXEL_RATIO, r)`. Use at ~742 and ~2730.
- 2D fallback (~2745-2747) keeps its old scale `min(MAX, devicePixelRatio)` (do not change behaviour).
- `setQualityPixelRatio(cap)`: store cap (null/invalid = none), compute; equal to `this.dpr` -> return false; else set `this.dpr`, if webglRenderer `setPixelRatio(dpr)` then `setSize(this.width, this.height, false)`, `cosmicBackdrop?.setPixelRatio(dpr)`, return true. `resize()` re-applies the cap.
- cosmic-backdrop.js ~558 and ~1966 (setPixelRatio clamp): lower clamp 1 -> 0.5.
- `applyQualitySettings({ pixelRatio, fxScale, backdropEnabled })` calls the three setters.

### S3. Backdrop off (renderer.js). `this.qualityBackdropEnabled = true`, `setBackdropEnabled(b)`. `renderSceneWithBackdrop3D` (~1145): add `|| this.qualityBackdropEnabled === false` to the single-pass condition (renders `this.scene` with legacy starfield3d). `render()` (~7074): skip `cosmicBackdrop.update(...)` while disabled (never reset time). Leave clearEffects3D / updateWarpStreaks3D unchanged.

### S4. quality-manager.js (pure, no DOM/three at import)
```js
export const QUALITY_TIER_ORDER = ['minimal', 'low', 'medium', 'high'];
export const QUALITY_TIERS = {
  high:    { pixelRatio: 1.5,  frameCap: 0,  fxScale: 1.0,  pips: true,  backdrop: true },
  medium:  { pixelRatio: 1.0,  frameCap: 0,  fxScale: 0.75, pips: true,  backdrop: true },
  low:     { pixelRatio: 0.75, frameCap: 30, fxScale: 0.5,  pips: false, backdrop: true },
  minimal: { pixelRatio: 0.6,  frameCap: 30, fxScale: 0.25, pips: false, backdrop: false },
};
export const QUALITY_CONFIG = {
  windowMs: 2000, minWindowFrames: 20, minIntervalMs: 2, maxIntervalMs: 100,
  settleMs: 1000, dwellMs: 6000, slowWindowsToStepDown: 2,
  slowUncappedMs: 22, slowCappedMs: 40,
  displayCapMeanMin: 30, displayCapMeanMax: 36.5, displayCapStdMax: 3, displayCapWorkMax: 10, displayCapClearMs: 25,
  upHeadroomMs: 20000, upUncappedIntervalMs: 18, upUncappedWorkMs: 5, upCappedIntervalMs: 35, upCappedWorkMs: 7,
  upAttemptSpacingMs: 60000, probationMs: 15000,
  desktopStartTier: 'high', desktopCeiling: 'high', tabletStartTier: 'medium', tabletCeiling: 'medium',
};
export const FRAME_CAP_TOLERANCE_MS = 4;
export const QUALITY_PREFS_KEY = 'broadside_quality_v1';
export const SPECTATE_QUALITY_PREFS_KEY = 'broadside_quality_spectate_v1';
export const DEFAULT_QUALITY_PREFS = { graphics: 'auto', frameRate: 'auto', pips: 'auto' };
```
- `detectTabletDevice({ nav = globalThis.navigator, matchMedia = globalThis.window?.matchMedia } = {})`: hasTouch = maxTouchPoints > 1; coarseOnly = mm('(pointer: coarse)') && !mm('(any-pointer: fine)') (safe wrapper); iPadOS = /iPad/ or (/Macintosh/ && hasTouch); androidTablet = /Android/ && !/Mobile/; return hasTouch && (coarseOnly || iPadOS || androidTablet). Never throws; false without navigator.
- `normalizeQualityPrefs(raw)`, `getDefaultQualityStorage()` (try window.localStorage), `loadQualityPrefs(storage, key)`, `saveQualityPrefs(storage, prefs, key) -> boolean` (JSON, try/catch), `parseQualityUrlOverride(search)` (`?quality=high|medium|low|minimal|auto`, else null; session only), `frameCapMinIntervalMs(fps)` = fps > 0 ? 1000/fps - FRAME_CAP_TOLERANCE_MS : 0, `shouldRenderFrame(nowMs, lastMs, minIntervalMs)` = true if minInt <= 0, last not finite, or now - last < 0, else now - last >= minInt.
- `resolveQualitySettings({ tier, prefs, isTablet, displayCap30 = false })` -> `{ tier, pixelRatio, frameCap, fxScale, pipsEnabled, backdropEnabled }`: frameCap tier value for 'auto', 0 for 'unlimited', 30 for '30'; pipsEnabled auto = tier.pips && !isTablet, 'on' true, 'off' false; backdrop from tier.
- `class QualityController({ isTablet = false, prefs, urlOverride = null, now = () => performance.now(), config, log })`: manual mode when urlOverride (not 'auto') or prefs.graphics !== 'auto' (url 'auto' forces auto). Start = manual tier or desktop/tablet start; ceiling = desktop/tablet ceiling; locked false.
  - `getSettings()` -> resolved settings + `mode`, `displayCap30`, `ceiling`, `locked`.
  - `setPrefs(partial) -> { changed, settings }`: normalize/store; manual graphics sets tier at once; back to auto restarts at start tier, clears lock, windows, displayCap30; always starts settle.
  - `pause()` resets window, slow streak, headroom; idempotent.
  - `sample(intervalMs, workMs) -> { changed, settings, reason }`: ignore non-finite, < 2 or > 100 ms, or now < settleUntil; non-finite work = 0. Window closes at sum >= 2000 ms and >= 20 frames -> mean, std, mean work. Manual: evaluate, never change tier. Display cap (only if current frameCap 0): mean in [30, 36.5], std <= 3, work <= 10 -> displayCap30 = true, window neither slow nor headroom; clear when mean < 25. Slow: capped = frameCap > 0 || displayCap30; slow if mean > (capped ? 40 : 22) -> slowStreak++, headroom reset; else slowStreak = 0. Step down when slowStreak >= 2, now - lastChangeAt >= 6000, tier > minimal; if within probation (now < probationUntil) set ceiling = new tier, locked = true. Headroom window: capped mean <= 35 && work < 7; uncapped mean < 18 && work < 5 -> headroomMs += window sum, else reset. Step up when headroomMs >= 20000, tier < ceiling, dwell passed, now - lastUpAttemptAt >= 60000 -> up one; lastUpAttemptAt = now; probationUntil = now + 15000. Any change: lastChangeAt = now, settleUntil = now + 1000, reset window/streak/headroom, `log?.(reason, settings)`, changed true.

### S5. Bridge loop (main.js `startLoop` ~4963). Rename local `lastFrameTime` -> `lastRenderTime`. At top after running check: `if (!shouldRenderFrame(now, lastRenderTime, this._frameMinIntervalMs || 0)) { this.updateReactorMeltdownPulse(now); requestAnimationFrame(loop); return; }` then `interval = now - lastRenderTime; dt = Math.min(0.1, interval/1000); lastRenderTime = now; workStart = performance.now()`. End of rendered frame (before updateReactorMeltdownPulse): sample only when `this.renderer?.webglRenderer` && `document.hidden !== true` && lobby not open && snapshot exists && not (engineer station and not replay) && `now - this._qualityReplayStartAt >= 1000` (set where `_interpReplayMode` flips true ~4979) && own ship `externalViewsOnline !== false`: `r = this.quality.sample(interval, performance.now() - workStart); if (r.changed) this.applyQuality(r.settings)`; else `this.quality.pause()`.
- Event carry-over, only while `_frameMinIntervalMs > 0`: in handleSnapshot just before `this.currentSnapshot = snapshot` (~4566), if the previous snapshot is not `this._lastRenderedSnapshot`, append its events (live `prev.events`; replay `prev.replayFrame.events` when its frameIndex != `this._lastReplayFrameIndex`) to `this._carryRenderEvents` (cap 256, drop oldest). In both render branches set `this._lastRenderedSnapshot = this.currentSnapshot`; if carry non-empty render `{ ...renderSnap, events: carry.concat(renderSnap.events || []) }` and clear it. Clear in the engineer no-render branch. (Renderer dedupes by event identity.)
- PiPs: build `pipSlots` (~5105) only when `this.station === 'helm' && this._qualitySettings?.pipsEnabled !== false`. `applyQuality` toggles `document.body.classList` `quality-pips-off` and calls `this.helm?.setExpandedPip?.(null)` when turning PiPs off. CSS: `body.quality-pips-off #helm-pip-panel { display: none !important; }`.

### S6. Settings UI. index.html: inside `.callsign-bar` (~594-597) a trailing group:
```html
<div id="graphics-settings" class="graphics-settings">
  <label for="quality-graphics-select" class="callsign-label">GRAPHICS:</label>
  <select id="quality-graphics-select" class="select-box"><option value="auto" selected>AUTO</option><option value="high">HIGH</option><option value="medium">MEDIUM</option><option value="low">LOW</option><option value="minimal">MINIMAL</option></select>
  <label for="quality-fps-select" class="callsign-label">FRAME RATE:</label>
  <select id="quality-fps-select" class="select-box"><option value="auto" selected>AUTO</option><option value="unlimited">UNLIMITED</option><option value="30">30 FPS</option></select>
  <label for="quality-pips-select" class="callsign-label">HELM PIPS:</label>
  <select id="quality-pips-select" class="select-box"><option value="auto" selected>AUTO</option><option value="on">ON</option><option value="off">OFF</option></select>
  <span id="quality-active-readout" class="graphics-active-readout">ACTIVE: HIGH</span>
</div>
```
CSS: `.callsign-bar` gets `flex-wrap: wrap`; `.graphics-settings { display:flex; align-items:center; gap:8px; margin-left:auto; flex-wrap:wrap; }`; `.graphics-active-readout` mono 10px dim. spectate.html: inside `#spectate-hud-corner` after `#btn-install-app`, `<div id="spectate-quality-controls" class="spectate-quality-controls">` with `#spectate-quality-graphics-select` and `#spectate-quality-fps-select` (same options), styled in the page's inline `<style>` (compact, opacity 0.55, 1 on :hover/:focus-within). Spectator `handleKeyDown` returns early when `event.target?.tagName === 'SELECT'`. Storage keys per page, all try/catch.

## Work items
Waves: WI-A + WI-B parallel; then WI-C + WI-D parallel; then WI-E. Files disjoint.
- WI-A (Sonnet) quality-manager: new `public/js/quality-manager.js` (S4 exactly); `public/sw.js` add `'/js/quality-manager.js'` to APP_SHELL_ASSETS after `'/js/snapshot-interpolator.js'` (no CACHE_VERSION bump); new `tests/client/quality-manager.test.js`. Status: done
- WI-B (Haiku, Sonnet on first failure) renderer hooks: `public/js/renderer.js`, `public/js/cosmic-backdrop.js`, new `tests/client/renderer-quality.test.js` (S1, S2, S3). Status: done (2026-11-22)
- WI-C (Sonnet) bridge wiring: `public/js/main.js`, `public/index.html`, `public/css/style.css`, new `tests/client/quality-wiring.test.js` (S5, S6; constructor `this._qualityStorage = options.qualityStorage ?? getDefaultQualityStorage()`, `this.quality = new QualityController({ isTablet: options.isTablet ?? detectTabletDevice(), prefs: loadQualityPrefs(...), urlOverride: parseQualityUrlOverride(globalThis.window?.location?.search), log })`, `applyQuality(settings)`, call it in init after the renderer is created/resized ~2948, `bindQualityControls()` in bindUI with typeof guards; readout `ACTIVE: MEDIUM` + ` (AUTO)` / ` (30 HZ DISPLAY)`). Status: done (2026-11-22)
- WI-D (Haiku) spectator wiring: `public/js/spectator.js`, `public/spectate.html`, new `tests/client/quality-wiring-spectator.test.js` (lazy `get quality()` getter like the interpolator getters, SPECTATE key, pips ignored; frame gate + sampling in `renderLoop` ~877 (existing dt line ~879 already uses last rendered frame); `_qualityReplayStartAt` at ~601; carry-over gated by cap keyed on `_lastRenderReplayFrameIndex`; selects bound after initElements; SELECT key guard). Status: done (2026-11-22)
- WI-E (Haiku) docs: AGENTS.md table row + Gotcha #68, update #67 deferred list, notes in #58 and #44. Status: done (2026-11-22)

## Test plan
- WI-A tests: tier table; detectTabletDevice (iPad UA true, iPadOS Macintosh + maxTouchPoints 5 true, Android tablet true, coarse-only true; Windows touch + fine pointer false, Node navigator false, undefined false, throwing matchMedia false); prefs with throwing storage, invalid JSON, missing storage, invalid values; URL override; shouldRenderFrame at 60 Hz 1 in 2, 120 Hz 1 in 4, 144 Hz 1 in 5, negative delta / cap 0 always; controller with fake clock: desktop/tablet start, 1 slow window no change / 2 step down, 6 s dwell, 1 s settle ignore, stable 33.3 +-0.4 ms with 3 ms work never steps down over 60 s, same with 25 ms work steps down, capped tier steps down when mean > 40, step-up from low needs 20 s headroom and max one attempt per 60 s, drop during probation locks ceiling, manual never changes tier, frameRate/pips overrides incl. PiPs forced on for a tablet, backdropEnabled false only at minimal, > 100 / <= 2 ms ignored, pause() resets window; sw.js contains the asset.
- WI-B tests: devicePixelRatio 2: cap 0.75 -> dpr 0.75, null -> 1.5, cap 3 -> 1.5; fake webglRenderer setPixelRatio(0.75) + setSize(w,h,false), cosmicBackdrop.setPixelRatio called; resize() keeps cap; renderMultiAnglePips3D.call(fake) at dpr 0.75: CSS-px viewport [100,610,140,90], mirror [75,458,105,68]; fxScale 0.5: stage-1 dust 12 puffs (first 6 core), stage-2 3, dust cap 100, repeated torpedo_hit sparks <= 75, explosion 24 fragments + concurrency 2; fxScale 0.25: nebula core + 6 visible (25 objects remain); setBackdropEnabled(false) then clearEffects3D -> single-pass render (one render, no clear/clearDepth) with starfield3d visible; re-enable -> two passes.
- WI-C tests: frame cap with 16.67 ms rAF steps renders every second frame and helm.step gets ~0.033 s; uncapped every frame; PiPs disabled -> pipSlots undefined + setExpandedPip(null); sampling skipped for engineer, lobby open, document.hidden, no webglRenderer, first second of replay, happens otherwise; carry-over: two snapshots before one capped render -> both events arrays rendered; select change saves + applies; throwing storage does not break construction.
- WI-D tests: capped renderLoop back-to-back renders once; Object.create instance renders every call; select change saves + applies; ArrowUp on SELECT does not change volume.
- Must stay green and unedited: renderer-dpr, renderer-dust, renderer-nebula, renderer-fx-sharing, renderer-spectator, cosmic-backdrop, cosmic-sky-bake, dreadnought-muzzle-fx, photon-torpedo, renderer-derelict, snapshot-interpolation-wiring, helm-minimap-throttle, frontend-assets, helm-hud-panels-pip, button-progress, engineer-render-perf, station-takeover-client, wormhole-hud, snapshot-delta-client, ion-surge-hud, pwa-sw, pwa-integration, renderer-debris-wormhole, target-box-pinning, gunnery-redesign. Full suite `npx vitest run`.
- Manual (user): DevTools CPU 6x in battle -> console high -> medium -> low within ~6-10 s, holds 30 FPS, no flip-flop over 2 min; remove throttle -> at most one step-up per 60 s, locks if it drops; `?quality=minimal` -> no black-hole backdrop even after lobby and hyperspace; iPad helm -> no PiPs, Auto starts medium; PiPs ON in drydock -> PiPs + tap-to-enlarge correct at 1.0; iPad Low Power Mode does not step down; rotation keeps cap; replay/kill-cam at low keeps explosions/sparks; engineer seat no tier changes; selects persist across reload; private mode works.

## Test results
Run 2026-11-22 by tester (automated parts only).
- `npx vitest run` run 1: 95 files passed, 1735 tests passed, exit 0.
- `npx vitest run` run 2: 95 files passed, 1735 tests passed, exit 0. No failures in either run, so no single-run rerun was needed.
- New files (`quality-manager`, `renderer-quality`, `quality-wiring`, `quality-wiring-spectator`): 4 files, 85 tests, all passed.
- `node --check` passed for public/js/main.js, spectator.js, renderer.js, quality-manager.js.
- Emoji scan (U+1F300-U+1FAFF, U+2600-U+27BF) over the four new test files, public/index.html, public/spectate.html and public/js/quality-manager.js: 0 hits.
- Manual checks in the test plan were not run (not automated).

## Test results (WI-F, 2026-11-22)
- Focused 7 files: 256 passed, 1 failed (renderer-spectator Phase 20 texture-cache identity test, unrelated: textures.js/renderer.js untouched by WI-F). quality-manager/quality-wiring/quality-wiring-spectator all green (new tests added).
- Full `npx vitest run`: 93 files passed, 2 failed; 1749 passed, 2 failed (renderer-spectator Phase 20 test; tests/server/game-room.test.js timeout under load, passes when rerun alone).

## Review notes
(pending)

## Review notes (final-reviewer, 2026-11-22)
Verdict: APPROVED with follow-ups. Fix in WI-F:
1. (medium) quality-manager.js frameCapMinIntervalMs / FRAME_CAP_TOLERANCE_MS = 4 with slowCappedMs 40 / upCappedIntervalMs 35: on 50 Hz and 75 Hz displays two vsyncs (40 ms / 26.7 ms) fall below the 29.33 ms minimum, so a 30 FPS cap renders every 40 ms; window means sit on the slow threshold, headroom is unreachable, the device sinks to minimal.
2. (low) pause() then resumed sampling has no settle, so match-start hitches (< 100 ms) count.
3. (low) spectator.js ~593-596 change handler sends both graphics and frameRate on every change, so an FPS-only change resets the Auto tier / lock / probation / ?quality= override.
4. (low) main.js ~5093 drydock readout only refreshes on tier change; displayCap30 changes inside sample() without changed: true.
5. (low, design) GPU-bound device steady at ~33 ms with little JS work looks like a 30 Hz display and is not stepped down (A3 trade-off): document in Gotcha #68.
6. (low, optional perf) controls-weapons.js ~3185 targeting overlay canvas uses min(2, devicePixelRatio) at every tier: deferred, list in Gotcha #68.

## WI-F (Sonnet) review fixes - status: done (2026-11-22)
Files: public/js/quality-manager.js, public/js/main.js, public/js/spectator.js, tests/client/quality-manager.test.js, tests/client/quality-wiring.test.js, tests/client/quality-wiring-spectator.test.js, AGENTS.md (#68 only).
- F1 vsync-aware frame cap. In quality-manager.js add `export class FrameCapGate` (pure): `noteFrame(nowMs)` records the delta between consecutive rAF callbacks (rendered or not; ignore <= 0 or > 100 ms) in a ring of the last 16; `get vsyncMs()` = median of the ring once it has >= 5 entries, else null; `shouldRender(nowMs, lastRenderMs, fps)`: true if fps <= 0, lastRenderMs not finite, or nowMs - lastRenderMs < 0; else tol = vsyncMs ? 0.5 * vsyncMs : FRAME_CAP_TOLERANCE_MS; return nowMs - lastRenderMs >= 1000 / fps - tol. Export `expectedCappedIntervalMs(fps, vsyncMs)`: without vsync 1000/fps; else the smallest k * vsync (k integer >= 1) that is >= 1000/fps - 0.5 * vsync (60 Hz -> 33.3, 50 Hz -> 40, 75 Hz -> 26.7, 120 Hz -> 33.3, 144 Hz -> 34.7). Keep `shouldRenderFrame` and `frameCapMinIntervalMs` exported and unchanged (existing tests). QualityController: `setVsyncMs(ms)` stores the estimate; for capped evaluation use expected = expectedCappedIntervalMs(frameCap or 30 when displayCap30, vsync); slow when mean > max(slowCappedMs, 1.2 * expected); capped headroom when mean <= expected + 2 and work < upCappedWorkMs. Uncapped rules unchanged. Wire: main.js startLoop and spectator.js renderLoop call `gate.noteFrame(now)` on EVERY rAF callback, use `gate.shouldRender(now, lastRenderTime, frameCap)` instead of shouldRenderFrame (same true-cases, so old-style negative-delta tests still render every frame), and pass `gate.vsyncMs` to `quality.setVsyncMs` before sampling. Keep `_frameMinIntervalMs` semantics for carry-over gating (> 0 while capped). Tests: 50 Hz and 75 Hz feeds at a 30 FPS cap render at 40 ms / 26.7 ms cadence and a steady capped feed at that cadence does NOT step down over 60 s and CAN accumulate headroom; 60/120/144 Hz cadences unchanged (~30 FPS); vsyncMs median ignores outliers.
- F2 In QualityController, after pause() the next accepted sample starts a settle period (`settleUntil = now + settleMs`) and is ignored; test it.
- F3 spectator change handlers send only the field that changed (`{ graphics }` or `{ frameRate }`); test that an FPS-only change keeps an Auto tier that had stepped down.
- F4 main.js: after sampling, if `r.settings.displayCap30 !== this._qualitySettings?.displayCap30` call applyQuality(r.settings) (or refresh the readout) even when changed is false; test it.
- F5/F6 AGENTS.md Gotcha #68: document the GPU-bound-at-33 ms trade-off and the 50/75 Hz vsync-aware cap; list the targeting overlay canvas dpr as deferred.

Orchestrator note (2026-11-22): intermittent server failures seen once each during full runs and not reproduced in 5 isolated runs of tests/server/game-room.test.js: 'Two-AI Full Simulation Duel Convergence' (distance 4719 vs < 3937.5) and 'delayed fire during 3.0s slow-mo window -> Tie'. Both are AI simulation tests outside this task's files (client-only changes); likely load/AI-pacing related, flagged to the user.
