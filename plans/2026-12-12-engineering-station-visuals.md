# PLAN — Engineering Station Visual Overhaul ("make it look way more awesome")

Status: COMPLETE (2026-12-12; WI-1 left blocked). Owner: orchestrator. Medium task. The root `PLAN.md` belongs to an unrelated multi-ship task: do NOT edit it.

## Goal & acceptance criteria
Make the Engineering console (`#console-engineer`, `#engineer-grid-canvas`) look like a living starship engineering bay: depth, glow, motion, sci-fi framing. Purely visual: no gameplay, protocol, hit-testing or layout geometry changes.

- AC-1: Every existing test passes (`npx vitest run --maxWorkers=3`). No test may be weakened, skipped or edited.
- AC-2: The live (main) canvas still has ZERO `shadowBlur` draws per frame (`tests/client/engineer-render-perf.test.js`). `shadowBlur` is allowed only while baking the offscreen static layer (`this._isBakingStatic === true`) or inside one-off sprite canvases.
- AC-3: `drawTile` call counts unchanged (138 baked + 2 source tiles per frame on a frigate grid). Do not add `drawTile` calls.
- AC-4: Every existing color assignment, text string and draw call order that tests read stays (add layers, don't replace). In particular an unpowered conduit tile must never set `#3b82f6` or `#38bdf8` as a stroke style; dot colors stay `#ef4444` (power) / `#22c55e` (coolant).
- AC-5: Headless/mock contexts keep working: every NEW canvas API call (`createLinearGradient`, `createRadialGradient`, `arc`, `fill`, `fillText`, `closePath`, `rotate`, `quadraticCurveTo`, `globalCompositeOperation`, `setLineDash`, `drawImage`) must be guarded by a `typeof ctx.X === 'function'` check (or the property simply set, for compositing). Some mocks only provide `beginPath/moveTo/lineTo/quadraticCurveTo/stroke/fillRect/strokeRect` for `drawTile`.
- AC-6: CSS rules pinned by tests stay: `.grid-canvas-container { ... background: transparent ... border: none }`, `.grid-header { ... background: transparent ... border: none }`, `#engineer-grid-canvas { ... border: none ... background: transparent }`. HTML ids/classes/text in `#console-engineer` unchanged (`PWR-01`, `14x10 POWER CONDUIT MATRIX`, `<div class="grid-header">`). Zero emojis.
- AC-7: 30 FPS engineering loop stays cheap: per frame only a handful of gradients (sources, drones, sweep), nothing per tile.

## Decisions
- D1: Orchestrator picked the art direction (user gave no specifics): "industrial reactor bay" — deep navy console, blueprint grid, glowing pipes, chamfered sci-fi panels, living reactor/coolant cores, scanner sweep.
- D2: Plan lives in this file, not root PLAN.md (unrelated task in progress there).

## Work items
### WI-1 — Console ambiance CSS (`public/css/style.css` only) — status: blocked (2026-12-12: Haiku coder stopped by the API safety filter, `[general_harms]`, request req_011ChxYbmjPmzN4vbe2GD8JF; awaiting user direction)
Add NEW rules (append in the ENGINEER STATION CONSOLE section, after `#engineer-grid-canvas.dreadnought-grid`); do not change the three pinned rules' `background`/`border` values.
- `#console-engineer`: layered background: radial navy-cyan glow behind the matrix, faint red glow lower-left and green glow lower-right (reactor/coolant tint), over `#070b14`; plus a faint blueprint grid (`repeating-linear-gradient` 40px lines at ~3% cyan) — keep `var(--bg-deep, #070b14)` as the base color.
- `#console-engineer::before`: full-size vignette (`radial-gradient` transparent centre -> rgba(0,0,0,0.55) edges), `pointer-events: none`, `position: absolute; inset: 0; z-index: 0`.
- `#console-engineer::after`: CRT scanlines (`repeating-linear-gradient` 1px every 3px at ~2.5% alpha) + slow vertical drift animation `engScanDrift` (8 s linear infinite), `pointer-events: none`, `z-index: 3`.
- `.engineer-hud { z-index: 1 }` so content sits above the vignette (it is already `position: absolute`).
- Header: `.grid-header .panel-tag` as glowing chip (cyan border, cyan text, subtle box-shadow, letter-spacing); `.grid-header .panel-title` letter-spacing 0.18em, cyan->white gradient text via `background-clip: text` (scoped: `#console-engineer .panel-title`); a decorative accent rail under the header via `#console-engineer .grid-header::after` is NOT allowed to add a border to `.grid-header` itself — use `box-shadow: inset 0 -1px 0 ...`? No: that may break nothing but keep it simple: use `.grid-header::after` absolutely positioned 1px gradient line (header needs `position: relative` via a separate `#console-engineer .grid-header { position: relative; }` rule).
- Status pills inside `#console-engineer`: add `box-shadow` glow matching state color, `letter-spacing: 0.06em`; `.status-pill.alert` pulses (`engPillAlert` 1.2 s ease-in-out infinite on box-shadow/opacity).
- Battle strip (`.eng-battle-strip`, `.eng-strip-pill`, `.eng-combo-btn`): only add glow/hover polish scoped under `#console-engineer`; do not change sizes that would shift the canvas height much.
- `@media (prefers-reduced-motion: reduce)`: disable both animations.

### WI-2 — Canvas static layer (`public/js/controls-engineer.js`) — status: done
Drawn once into the offscreen static canvas (shadowBlur allowed only when `this._isBakingStatic`).
- Tiles (`drawTile`): after the existing base fill + strokeRect, add a subtle top-to-bottom plate gradient (guarded), a 1px inner bevel highlight (top/left lighter, bottom/right darker) via moveTo/lineTo, and 4 tiny corner rivets (2x2 `fillRect`).
- Conduits (`drawStraightConduit` / `drawElbowConduit` / `drawTSplitConduit` / `drawCrossBridge`): keep the existing 8px `#1e293b` housing + 3px color core strokes; add (a) a wider soft outer housing edge, (b) a thin light highlight line on top of the core (rgba white ~0.35 when live, ~0.08 when dead), (c) when powered/coolant AND baking static: a glow pass (`shadowColor` = conduit color, `shadowBlur` 8) on the core, and (d) small flange collars (`fillRect`) where each open port meets the tile edge. Dead conduits use only greys/rgba (never `#3b82f6`/`#38bdf8`).
- Matrix frame (`_drawMatrixBorders`): keep existing strokes; add sci-fi corner brackets (L shapes, cyan `rgba(56,189,248,0.7)`, 3px, 22px long) just outside each sub-grid corner and small tick marks every tile along the outer edges.
- Perimeter boxes (`drawPerimeterSystems`): keep all existing text/bars/colors; add chamfered-corner panel outline (cut 8px corners) with vertical gradient fill under the existing content, a 3px state-colored accent strip along the box edge facing away from the grid, glow (static-only shadowBlur) on boosted boxes, and a sheen on the PWR/COL bar fills (top half lighter gradient overlay) plus segment ticks every 10%.
- Corner drone boxes (`drawCornerDroneBoxes`): same chamfered/gradient panel treatment and a small static drone emblem (hexagon outline) near the header.

### WI-3 — Canvas live layer (`public/js/controls-engineer.js`) — status: done
Main canvas, every frame, NO shadowBlur (use radial gradients + `globalCompositeOperation = 'lighter'` instead, saved/restored).
- Reactor tile (dynamic `drawTile` 'reactor' case): add behind/around the existing core: radial gradient halo (r ~0.9 tile), two counter-rotating segmented rings (dashed arcs driven by `_animTime`), and a hot white-yellow inner core gradient. Meltdown: halo turns harsh red and flickers faster. Keep all existing fills, strokes and text.
- Coolant tile: cyan-green halo, rotating 3-blade vortex arcs, frosty core gradient.
- Scanner sweep (`_drawDynamicOverlays`, end): a soft vertical cyan band (~70px wide, linear gradient, alpha ~0.06) sweeping left -> right across the grid bounds only (never a full 1280x820 fillRect) every ~7 s.
- Flow dot sprite (`_getDotSprite`): before the existing shadowed core fill, paint a soft radial-gradient halo with `shadowBlur = 0` (sprite must still record exactly ONE shadowed draw). Keep `DOT_SPRITE_SIZE`.
- Drones (`drawDrone`): after existing glyph, add a rotating rotor ring (2 arc segments) and an additive radial halo; selected = amber, stalled = red.
- Dragged drone glyph: leave its existing shadowBlur alone? NO — it is on the main canvas but only during drag; keep as is (pre-existing, not per-frame in tests).

### WI-4 — Perimeter components as machinery + larger text/indicators (`public/js/controls-engineer.js`) — status: done
User request (2026-12-12): "I like what you did with the matrix. Could you make the components look more interesting? If you can find ways to make the text and indicators larger, then please do. But maybe you could find ways to make them look like machinery?" Components = the 11 (or 16 on dual grids) perimeter system boxes; the corner drone boxes get a matching treatment.
- Box rects (`getPerimeterBoxRect`, NS 116x104 / WE 204x116, dreadnought 120x122 / 160x116) and every geometry constant stay unchanged (tests pin them).
- Pinned inside `drawPerimeterSystems` (tests/client/frontend-assets.test.js ~line 800-900): exactly ONE `arc` + ONE `fill` per enabled system (the HP lamp), radius 21 (W/E) / 17 (N/S), fully inside the box, lamp bottom `< box.y + 55` (W/E) / `< box.y + 49` (N/S), lamp fill color `getComponentHealthColor(hp)`, lamp `shadowBlur > 0` iff hp < 100. No `'HP '` text. Status strings + fill colors (BOOST #f59e0b, POOL LIMITED #fb923c, POOL STARVED #f87171, NEED 2 SIDES, REPAIRING, DRONE INBOUND, ...) and `'NNN%'` percent text stay. Disabled systems draw NOTHING (no fillRect/strokeRect/stroke/fillText) — tests/client/corvette-consoles.test.js ~660.
- Not pinned: font sizes, the `'PWR'` / `'COL'` text labels, bar geometry. So: enlarge fonts, replace the PWR/COL text labels with small drawn bolt / droplet glyphs (stroke-only inside drawPerimeterSystems, or drawn in the machinery pass), thicker "pressure tube" bars.
- All new filled/arc machinery art goes in NEW methods so the pinned call counts don't change: `drawPerimeterMachinery(ctx)` (static, called from the bake and the fallback path BEFORE `drawPerimeterSystems`, skips disabled systems) and `_drawPerimeterMachineryLive(ctx)` (called from `_drawDynamicOverlays`, no shadowBlur, no fillText, cheap: a few paths per box).
- Machinery look: riveted armored housing, heat-sink fins / vent grilles on the outer edge, a pipe coupling + valve wheel where each conduit stub enters the box, and a per-system mechanism drawn as a dim "machine bay" element that animates live with its power (drive turbine fan spinning at a rate ~ power, RCS nozzle cluster, shield emitter dish with pulsing rings, laser focusing lens, railgun coil rails charging, torpedo tube cylinders, flak rotary barrels, hyperspace warp coil rings). Overheated = red-hot glow on fins; boosted = hazard stripes; failed / 0 power = mechanism stops.

### WI-4b — Wider top/bottom components — status: done (folded into WI-4)
User request (2026-12-12): "the components along the top and bottom could be much larger, and they would not affect the functionality if their connections remain the same."
- Decision D3 (revised after user clarification "much larger = wider; there is often a lot of space between components"): height cannot grow (canvas 820, grid offsets, PROTRUSION pinned). N/S boxes FILL the free horizontal space: neighbours split the gap at the midpoint with `boxGap` between them; outer boxes extend to `boxGap` before the nearest corner drone box or the canvas edge. No max-width cap, not necessarily centred; each box still covers both of its cells (minimum 2 tiles). Same cells and stubs, so the connections are unchanged. W/E boxes unchanged.
- Decision D4: the one test that pins the old 116 px flush width (frontend-assets.test.js ~6530) is updated to the new geometry rule because the user explicitly changed the design. Only that geometry assertion changes; any other failure is reported, not edited.

### WI-4c — Full labels + taller side components — status: done (visual check OK on frigate 14x10 incl. vertical tube fix; full suite 189 files / 2709 tests green, run overlapped the tube-fix edit; dual grids not yet checked by eye)
User request (2026-12-12): "there is currently no need to use short forms for the system labels. ... the systems on the sides can usually expand top and bottom. Especially, when there are multiple systems on a side, the systems that are at the very top and bottom would take advantage of expanding away from the middle, leaving more space for one or more systems at the middle of the sides."
- Box headers render the full `sys.label` (wrapping to 2 lines / shrinking to a floor font before maxWidth compression). The `short` data and `SUBSYSTEM_SHORT_LABELS` stay (tests pin them); drone cards keep `TARGET: <short>` (pinned).
- Decision D5: W/E boxes grow vertically (x and width unchanged). Per side, the boxes share the vertical span between the corner drone boxes they overlap horizontally (or the canvas edges) with `boxGap` spacing; heights are balanced (maximize the minimum height), subject to each box covering both of its cells. So the top box extends upward, the bottom box downward, and middle boxes get a fair share of the remaining space instead of only half-gaps.
- Decision D6: the one assertion pinning the old W/E rect (frontend-assets.test.js ~4188, hyperspace `{x:1054,y:178,w:204,h:116}`) is updated to the new rule (x/width unchanged, covers rows 1-2, inside canvas, clear of drone boxes, gap to neighbours). No other test changes.

- Addition (user, 2026-12-12): "If the system label side systems were sideways, the system metres could be vertical instead of horizontal." Tall W/E boxes (height >= ~150) use a vertical layout: full label rotated 90 deg along the outer edge (W reads bottom-to-top, E top-to-bottom; horizontal fallback when the ctx lacks rotate/translate), PWR/COL as tall vertical tubes filling bottom-up with horizontal 70%/100% ticks, glyphs under the tubes, percent text by each tube, HP lamp unchanged (pinned), horizontal status line, mechanism in the remaining area. Short W/E boxes keep the compact horizontal layout.

### WI-6 — Drone repair prompt: flashing idle drones + soft tone — status: done (13 new tests; not checked by eye or ear, browser session dropped)
User request (2026-12-12): "when components are damaged, available drones begin to flash, with a notice on them saying 'drag to repair system'. With a soft tone for each flash."
- Trigger: at least one enabled perimeter system with health < 100 that no drone is already repairing or flying to, AND the drone is available (state 'idle', not stalled) AND the drone bay works (`powerMap.reactorOnline !== false`). Only while the match is live and the Engineering controller is active and not blocked (`_isBlockedByState()` false: not game over, replay, destroyed or unseated).
- Visual: idle drone cards show "DRAG TO REPAIR SYSTEM" (in the static layer; the key already has HP and drone state) instead of "DRAG TO SYSTEM", and pulse in the live pass (amber glow border, bright flash on each beat, no shadowBlur). Period ~1.2 s, all available cards flash in sync.
- Sound: new `SoundSynth.playDroneRepairPrompt()` in public/js/main.js: a soft, short sine "ping" (~0.04-0.06 gain, ~0.2 s envelope, gentle pitch like 740 Hz with a faint fifth), honouring mute and the existing battle-ended gating. EngineerController calls `this.sound?.playDroneRepairPrompt?.()` once per flash onset (driven from the render loop's `_animTime`, so it only plays at an active Engineering seat). No tone in headless/no-sound contexts.
- Tests: add a focused test file for the trigger rule, the text swap and the once-per-beat tone (with a mock sound); do not edit existing tests.

### WI-5 — Visual verification — status: done for frigate 14x10 (dual grids and drone prompt not checked by eye)
Orchestrator screenshots the Engineering console in the browser after WI-4 and the full suite.

## Test plan
1. `npx vitest run --maxWorkers=3` full suite green (record pass/fail counts and any failures verbatim).
2. Focused: `npx vitest run tests/client/engineer-render-perf.test.js tests/client/frontend-assets.test.js tests/client/dreadnought-engineer-console.test.js tests/client/corvette-consoles.test.js tests/client/ion-surge-hud.test.js tests/systems/component-gating.test.js tests/client/engineer-battle-strip.test.js`.
3. `node --check public/js/controls-engineer.js`.
4. Visual: orchestrator screenshots the Engineering station in the browser (14x10 and dual 21x11 grids).

## Test results
- 2026-12-12 coder (WI-2/WI-3): `node --check` clean; 9 focused files, 205/205 tests passed.
- 2026-12-12 tester (full suite): NOT RUN. The Haiku tester was stopped by the API safety filter (`[general_harms]`, request req_011ChxYpbV71TTCYejuRKG5i) before running anything.
- Visual check (WI-2/3): first done on 2026-12-12, together with WI-4.
- WI-4/WI-4b coder: 11 focused files, 219/219; tests/client 1403/1403. Only frontend-assets.test.js ~6530 geometry assertion changed (D4).
- Full suite (Sonnet tester, 2026-12-12): 189 files, 2709/2709 passed, 0 failed. NOTE: this run overlapped the final small WI-4 visual fix edits (mechanism slot, dot clip, wide-box fonts); the 11 focused files (219/219) were rerun after those edits.
- Visual check (orchestrator, Chrome 1568x778, frigate 14x10, lobby state): wide N/S boxes, machinery, larger text OK; found and fixed W/E mechanism overlapping text and flow dots spilling into boxes; re-checked after the fix: OK. Dual 21x11 grids (Yamato / Galactica) NOT checked visually.

## Review notes
- WI-2/WI-3 diff reviewed by orchestrator (controls-engineer.js, +485 / -49): shadowBlur is used only while baking the static layer or in the dot sprite; the sweep stays inside the grid bounds with non-negative alphas; the accent strip is on the outer edge; new canvas calls are guarded. Known limitation: chamfered panels are drawn as an overlay, so the square corners of the existing opaque box fill still show.

## Final test result (2026-12-12)
Full suite after WI-6: 190 files, 2722 tests, 0 failed; `node --check` clean on controls-engineer.js and sound-synth.js.
