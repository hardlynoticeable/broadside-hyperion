# PLAN — Side-anchored, pinned gunnery target boxes

Status: complete (2026-11-21). Previous plan archived to `plans/2026-11-21-photon-torpedoes.md`.

## Goal & acceptance criteria
User request: "In the gunnery, when one clicks on a target and the box appears, I'd like the box to get anchored to the left or right side of the view, depending on where there is the most space, and I'd like the box to stay there, until the target is destroyed, is hidden, or moves behind the ship (the rear 180 degrees). When boxes disappear, rearrange them only IF it means reducing the number of columns, and only if the mouse pointer isn't hovering over the box to be moved (for desktop/laptop)."

Today (`public/js/controls-weapons.js`): ONE static `#weapons-target-box` follows the tapped target (`_syncTargetBoxDOM` lerps `_boxPos` next to the pentagon), a new tap replaces it, an empty-space tap closes it, and it closes when the target has been off-screen for 0.25 s (`offscreenGrace`). Unused leftovers of an earlier attempt exist: `computeTargetBoxSlots` (export, no callers), `this.openTargetBoxes`, `this._boxOpenSeq`, `#weapons-target-boxes` container in `index.html`, and CSS `.is-selected-box`, `.target-box-flashing`, `.target-box-flash-destroyed`, `.target-box-flash-out-of-view`. `closeTargetBox` is CALLED (close-button handler) but NOT DEFINED.

- A1. **Multiple pinned boxes.** Each tapped target (any type except torpedo, which keeps tap-to-flak) gets its own box. Tapping a target that already has a box only selects that box. Boxes do NOT follow their target: once placed, a box keeps its position until it closes or a rearrangement (A6) moves it.
- A2. **Selected box.** `selectedTargetKey` = the most recently opened / tapped / clicked (pointerdown on the box) box. It gets `.is-selected-box`. Keyboard `[1]`-`[4]` act on it (unchanged logic, `_getSelectedTarget()`). `Escape` closes the selected box (manual close) and leaves `selectedTargetKey = null` (no auto-reselect). Each box's own `X` button closes that box.
- A3. **Empty-space tap no longer closes anything** and does not change selection. Drag-to-pan unchanged.
- A4. **A box closes only when:**
  - (a) **destroyed**: its key is no longer in `collectTargetCandidates(...)` AND the underlying entity is gone/destroyed (in practice: candidate disappeared while sensors are online and the ship/target is not nebula-masked. Simplest acceptable rule: candidate missing => if the entity exists in the snapshot with `destroyed`/`hp <= 0`, or is absent from the snapshot entirely, reason `'destroyed'`; otherwise reason `'hidden'`). Reason only changes the flash colour.
  - (b) **hidden**: target no longer detectable by sensors (candidate missing for any other reason, e.g. ion-nebula masking, `targetAvailable === false`). Being merely off-screen / outside the camera frustum does NOT close a box while the target is in the front hemisphere.
  - (c) **behind the ship**: the target crosses from the ship's front hemisphere into the rear 180 degrees. Front test: `dot(targetPos - shipPos, F) >= 0` with `F = (cos(angle)cos(pitch), sin(angle)cos(pitch), sin(pitch))` from the own ship snapshot (`angle`/`pitch` default 0), i.e. the SHIP's nose, not the gunner camera. Each box stores `wasInFront`; it closes when `wasInFront === true` and the target is now behind. A box opened on a target that is already behind (gunner looking backwards) stays open until it later comes to the front and then goes behind again (otherwise rear targets could never be engaged).
  - (d) manual: `X` button, `Escape` (selected box).
  - (e) whole overlay cleared (`clearTargetingOverlay`: lobby, replay, gameover, own ship destroyed, sensors offline, station inactive): all boxes removed immediately, no flash.
- A5. **Disappear flash.** Auto-closes (a)/(b)/(c) add `.target-box-flashing` plus `.target-box-flash-destroyed` (destroyed) or `.target-box-flash-out-of-view` (hidden / behind) for `TARGET_BOX_CLOSE_FLASH_SEC = 0.36` s of overlay `dt`, then the element is removed. A closing box is no longer "open" (not selectable, not in `mustKeep`, no connector line, buttons inert via existing CSS `pointer-events: none`) but still occupies its slot until removed. Manual closes remove immediately.
- A6. **Placement and rearrangement** (pure module, see W1):
  - Boxes stack vertically in **columns** anchored to the left or right edge. Column 0 is at the edge; column k sits k * (boxWidth + gap) further toward the screen centre.
  - Left anchor x = `TARGET_BOX_MARGIN` (12). Right anchor = right edge of column 0 = `.weapons-deck` left - gap (fallback `width - 16 - 236 - gap`, or `width - 16 - 210 - gap` when width < 1100... simpler: measured deck rect if available, else `width - 16 - deckWidth - gap` with deckWidth 236 (210 when width <= 1100)).
  - Vertical free space per column = `[margin, height - margin]` minus every HUD obstacle rect (`#weapons-enemy-vector` TAC-01 top-left, `#weapons-look-panel` CAM-01 bottom-left, `.weapons-deck`) whose x-range overlaps the column (obstacle padded by `gap`). Headless fallbacks when rects are unavailable: TAC `{left:16, top:16, width:250, height:84}`, CAM `{left:16, top:height-16-230, width:176, height:230}`.
  - A column is **allowed** only while it stays clear of the centre: left column right edge <= `width/2 - TARGET_BOX_CENTER_CLEARANCE (40)`, right column left edge >= `width/2 + 40`.
  - **New box ("most space")**: for each side find the lowest allowed column with a free vertical gap that fits the box height (first fit, topmost gap). Pick the side whose candidate column index is lower; tie -> the side with more remaining free height in that candidate column; tie (within 1 px) -> the side the target is on (`screenX < width/2` -> left). If neither side has room: overflow onto the side with fewer boxes (tie -> target side), next column after its highest used column, ignoring the centre rule but staying on screen; if even that fails, column 0 top of the target side (overlap accepted).
  - **Rearrangement**: runs only after a box is removed (and while a deferred one is pending). Per side, `usedColumns = highestOccupiedColumn + 1`. Try to reduce it: (1) minimal move: place every box of the highest column into free gaps of lower columns (others fixed, first fit, in top order); if all fit, that is the plan; (2) else full repack of that side (boxes ordered by column then top, first fit from column 0); use it only if it yields fewer used columns. Repeat while it keeps reducing. Never move a box to the other side. If no plan reduces columns, nothing moves (gaps stay).
  - **Hover rule**: if any box that a plan would move is hovered by a mouse pointer (`pointerenter`/`pointerleave` with `pointerType === 'mouse'`; touch/pen never count), do not apply the plan; set `_boxRearrangePending = true` and re-check every overlay frame until it applies or no longer reduces columns.
  - **Resize**: if the viewport width or height changes by more than 1 px since the last layout, repack each side fully (side kept) — necessary exception.
  - Box footprint height = max(`el.offsetHeight` measured so far) (headless fallback `100 + buttons * 52`); box width = `el.offsetWidth` or 228 (212 when width <= 1100).
  - Box position is applied as `style.transform = translate3d(Xpx, Ypx, 0)` inside `#weapons-target-boxes` (same coordinate frame as before). CSS adds `transition: transform 0.22s ease` so rearrangements glide; a newly inserted box is placed at its slot on creation (no fly-in).
- A7. **Off-screen persistence**: targets with an open box stay in `trackedTargets` while they remain candidates (update pos/vel/distance/hp from the candidate each frame, keep `acquired`, set `offscreenGrace > 0` so hit-testing and pentagon drawing skip them), instead of being dropped after 0.25 s. The rock cap / detect range `mustKeep` includes every open box key (today only `selectedTargetKey`).
- A8. **Connector lines**: `drawTargetingOverlay` draws one elbow connector per open (non-closing) box whose target is on screen (`offscreenGrace === 0`), from the marker to the box's facing edge (left-side box -> its right edge, right-side box -> its left edge, y clamped inside the box). Selected box line: current style (alpha 0.9, width 2); others alpha 0.45, width 1.4. The selected-halo is drawn for every target with an open box. New option `boxLinks: [{ key, rect: {left,top,width,height}, side, selected }]`; the old `selectedKey` + `boxRect` pair still works when `boxLinks` is absent (existing test at gunnery-redesign.test.js ~554).
- A9. **DOM**: remove the static `#weapons-target-box` markup from `public/index.html` (keep `#weapons-target-boxes`). Each box is created with `document.createElement` (guard: no `createElement` -> state only, no DOM) and appended to `#weapons-target-boxes` when present. Structure and classes exactly as the old static box (so CSS applies), ids replaced by classes, `data-target-key` on the root:
  `div.weapons-target-box.glass-card[role=dialog]` > `div.target-box-header` (`span.target-box-type`, `span.target-box-name`, `span.target-box-dist`, `button.btn-close-target-box` "X") ; `div.target-box-hp-wrap.hidden` (`div.meter-track.target-box-meter` > `div.meter-fill.fill-hull` ; `span.target-box-hp-text`) ; `div.target-box-acq.hidden` (`span.target-box-acq-text` ; `div.meter-track.target-box-meter` > `div.meter-fill.fill-charge`) ; `div.target-box-actions`.
  Each view object in `this.openTargetBoxes` (Map key -> view) exposes `{ key, el, typeEl, nameEl, distEl, hpWrap, hpBar, hpText, acqEl, acqText, acqBar, actionsEl, closeBtn, buttons: Map, renderedSig, side, column, top, width, height, hovered, wasInFront, closing: null | { reason, t } }`. Removal uses `el.remove?.()` or `el.parentNode?.removeChild?.(el)` (mocks may lack both). Stop `mousedown`/`touchstart`/`pointerdown` propagation on each box (as the static box did) and select the box on pointerdown.
- A10. Button building/updating logic of `_syncTargetBoxDOM` is kept (same labels, range classes, disabled rules, DOM identity preserved across ticks via the per-view `renderedSig`), just per view. `_refreshOpenTargetBoxInPlace` refreshes all open boxes.
- A11. Remove dead code: `computeTargetBoxSlots`, `_boxPos`, `_lastBoxRect`, `_renderedBoxKey`, `_boxButtons`, the static `btn-close-target-box` / `weapons-target-box` listeners. Nothing else imports them (verified by grep).
- A12. Full `npx vitest run` green except the known pre-existing failure (renderer-spectator "generates and caches deterministic RGBA DataTextures", `getHullPanelDataTexture` vs `getShipHullSkinBitmaps().bumpMap`). No emojis in any touched file.

## Decisions
- Orchestrator: "boxes" / "columns" in the request imply several boxes open at once, so a tap on another target opens an additional box instead of replacing the current one.
- Orchestrator: "stay there until destroyed / hidden / behind" => an empty-space tap no longer closes boxes. The X button and Escape remain as manual closes.
- Orchestrator: "hidden" = no longer detected by sensors (nebula masking, target unavailable), NOT merely off-screen. Off-screen front-hemisphere targets keep their box (no connector line while off-screen).
- Orchestrator: "behind the ship" uses the ship's nose (angle + pitch), not the gunner's free-look camera, and triggers on crossing front -> rear, so boxes opened on rear targets still work.
- Orchestrator: rearrangement stays on the same side (anchoring is per side); minimal movement first.
- Orchestrator: closing a box never cancels active fire orders (unchanged semantics).

## Work items
- W1. New pure module `public/js/target-box-layout.js` (no DOM, no three import) + `tests/client/target-box-layout.test.js`. Status: done
  Exports: `TARGET_BOX_GAP = 8`, `TARGET_BOX_MARGIN = 12`, `TARGET_BOX_CENTER_CLEARANCE = 40`,
  `buildTargetBoxLayoutConfig({ width, height, boxWidth, obstacles = [], rightAnchorX })` -> cfg,
  `getTargetBoxColumnX(side, column, cfg)` -> left px,
  `isTargetBoxColumnAllowed(side, column, cfg)`,
  `getTargetBoxColumnFreeIntervals(side, column, cfg)` -> `[[top, bottom], ...]`,
  `findTargetBoxSlot(side, column, height, boxes, cfg, ignoreKey?)` -> top | null,
  `placeTargetBox(boxes, height, cfg, preferredSide)` -> `{ side, column, top, left }`,
  `planTargetBoxRearrangement(boxes, cfg)` -> `[{ key, side, column, top, left }]` (only boxes whose position changes; empty when nothing reduces columns),
  `repackTargetBoxSide(boxes, side, cfg)` -> same move list (for resize).
  `boxes` are plain `{ key, side, column, top, height }` records.
- W2. Controller, DOM, CSS, overlay, sw.js, existing-test updates, docs. Status: done
  Files: `public/js/controls-weapons.js`, `public/index.html`, `public/css/style.css` (`.weapons-target-box` transition on transform), `public/sw.js` (add `/js/target-box-layout.js` to `APP_SHELL_ASSETS`, do not bump `CACHE_VERSION`), tests that pin the single static box: `tests/combat/gunnery-redesign.test.js` (harness ids; ~613 test uses `map.get('weapons-target-actions')` and `boxEl` -> use `wc.openTargetBoxes.get(key).actionsEl` / `.el`; ~823 Escape test: selected box closes and is removed; ~1204 markup test), `tests/client/frontend-assets.test.js` (~1480 markup -> `weapons-target-boxes`; ~1642 "Tapping empty space dismisses target box" becomes "tapping empty space keeps the pinned box open": `selectedTargetKey` stays `'enemy:omega'` and the box stays in `openTargetBoxes`), `tests/client/engineer-render-perf.test.js` test 7 (must still pass; its document mock has no `createElement`). These are design updates, not weakened assertions: keep every range/colour/disabled/DOM-identity assertion.
  New tests `tests/client/target-box-pinning.test.js` (see test plan).
  Docs: AGENTS.md status-table row and Gotcha #65; update the Gotcha #57 sentence about the option box (tap empty space dismisses -> no longer; multiple pinned side boxes, see #65).

## Test plan
Layout module (W1):
- L1 Two boxes on an empty 1280x720 layout: first goes to the side with more free height in column 0 (right, since the left band is cut by TAC-01 and CAM-01), positions are inside the viewport, do not overlap each other or any obstacle, and stay out of the centre clearance.
- L2 Side tie -> preferredSide wins.
- L3 A side whose column 0 is full puts the next box on the other side's column 0 before opening column 1 anywhere.
- L4 Gap fill: remove a middle box; a new box of equal or smaller height takes the gap (same column, same top).
- L5 Rearrangement reduces columns: left col 0 = [A], col 1 = [B]; remove A -> plan moves B to column 0; nothing else moves.
- L6 No reduction -> empty plan: right col 0 = [A, B], remove A -> plan is empty (B keeps its top, gap stays).
- L7 Minimal move vs repack: case where only a full repack frees the highest column -> plan applies it; case where neither reduces -> empty.
- L8 Never cross sides; overflow when both sides are full places a box on screen.
Controller (W2), mock DOM like `createTargetBoxDomHarness` plus a `weapons-target-boxes` container that records appended children:
- C1 Tapping enemy then derelict opens two boxes (two elements appended), second is selected (`.is-selected-box`), first keeps its exact transform when the second opens; re-tapping the enemy selects it without moving anything.
- C2 Boxes do not follow targets: move the target on screen over several frames -> transform string unchanged.
- C3 Empty-space tap keeps both boxes and the selection.
- C4 Off-screen (projectWorldToScreen returns `visible:false`) for 2 s with the target in front -> box stays open, no connector line for it (canvas `lineTo` calls drop), target still in `trackedTargets` with updated `distance`.
- C5 Target removed from snapshot (enemy `destroyed: true` / derelict `destroyed: true`) -> `.target-box-flashing` + `.target-box-flash-destroyed`, element removed after 0.36 s of dt, key gone from `openTargetBoxes`.
- C6 Hidden: enemy goes into an ion nebula (or `targetAvailable: false`) -> flash-out-of-view then removed.
- C7 Behind: own ship angle rotated so the target is at 120 degrees off the nose -> box closes (out-of-view flash). Box opened on a target already behind does not close until it has been in front.
- C8 Rearrangement + hover: arrange so that removing a box would let another move to a lower column; with that box hovered (`pointerenter` `{pointerType:'mouse'}`) nothing moves and the pending flag is set; after `pointerleave` the next frame applies the move. A `pointerenter` with `pointerType:'touch'` does not block.
- C9 No rearrangement when it would not reduce columns (transform of the remaining box unchanged).
- C10 Escape closes only the selected box; `X` on the other box closes it; `[1]` acts on the selected box's target (laser order to that target id).
- C11 `clearTargetingOverlay()` removes all boxes immediately; `engineer-render-perf` test 7 still passes.
- C12 `drawTargetingOverlay` with `boxLinks` of two boxes draws two connectors; the legacy `boxRect` path still draws one.
- Full `npx vitest run`.

## Test results
- `npx vitest run tests/client/target-box-layout.test.js tests/client/target-box-pinning.test.js tests/combat/gunnery-redesign.test.js tests/client/frontend-assets.test.js tests/client/engineer-render-perf.test.js`: all green (layout 14, pinning 14, gunnery-redesign 21, frontend-assets 104, engineer-render-perf 9).
- Full `npx vitest run`: 1556 passed, 1 failed (tests/server/game-room.test.js WebSocket "connects WebSocket client, assigns playerId..." timed out at 15 s under full-suite load; passes when re-run alone) plus a vitest-worker onTaskUpdate timeout. Re-run of game-room.test.js + renderer-spectator.test.js: 210 passed, 1 failed = the known pre-existing renderer-spectator "generates and caches deterministic RGBA DataTextures".

- Tester, 2 full runs (after review): each 1556 passed / 1 failed (1557), a different server timeout-under-load each time: run 1 `game-room-ion-reboot.test.js` "emits ion_surge_warning exactly once" (15 s timeout); run 2 `game-room.test.js` "Two-AI Full Simulation Duel Convergence" (18 s, 4399 < 3937.5). Both files pass alone (126/126, 15/15). The renderer-spectator DataTexture test passed in both runs. Targeted box files: 162/162.

## Review notes
- Orchestrator diff review: layout module and controller match A1-A11. Fixed one issue directly: `_runBoxRearrangement` could move a box that was still flashing (closing); it now waits while any box is closing (the removal re-triggers it).
- Not covered by automated tests: real-browser look (measured HUD rects, transform glide). Needs a manual check in the browser.

## Follow-up: target loss by cover, cloud and wormhole (2026-11-21, small task, done directly)
- Request: targets that go into clouds or through a wormhole are lost and reacquired when available again; targets behind something (e.g. an asteroid) for more than 2 s are lost too.
- Already true before this change: enemies in a cloud (`targetAvailable`), in wormhole transit or hyperspace, and rocks/torpedoes/derelict in a cloud the gunner is not in drop out of `collectTargetCandidates`; lost targets are deleted from `trackedTargets`, so they reacquire from zero. Server cancels fire orders for those (`resolveTargetRef`).
- Added: `collectTargetOccluders` / `findTargetOccluder` / `TARGET_OCCLUSION_LOSS_SEC = 2.0` (`gunnery-targeting.js`); `_applyOcclusionLoss` and `_noteWormholeDebrisEvents` (`controls-weapons.js`); wormhole-held chunks now close as 'hidden' instead of 'destroyed'.
- Tests: `tests/client/target-loss.test.js` (O1-O6, L1-L8). Targeted gunnery files 167/167. Full suite (tester): 81 files, 1571/1571 passed, no timeouts. Status: done.

### Follow-up 2: server cancels orders behind cover (user answer: yes, cancel after 2 s too)
- `GameRoom.isOrderTargetLostBehindCover(ship, slot, resolved, dt)` (`src/server/game-room.js`) uses the shared `findTargetOccluder` / `collectTargetOccluders` on the live sector. Timer per order in `ship._orderCover.{laser,railgun}`: grows while blocked, resets when the line clears, on a new order and in `clearShipWeaponsOrders`. Over 2.0 s the resolved target is treated as lost, so the existing cancel path runs (laser order cleared; railgun order cleared, full charge kept, partial charge stopped).
- Tests: `tests/server/order-cover-loss.test.js` (S1-S7), 8/8 passed. Full suite (tester): 82 files, 1578/1579; the one failure was the known intermittent Phase 20 texture-cache identity test in `renderer-spectator.test.js` (see plans/2026-11-18-yamato-dreadnought.md). It failed twice in the tester's runs. It then passed for the orchestrator 3/3 alone and 3/3 as the whole file. Unrelated to this change, not weakened, root cause not found. Status: done.
