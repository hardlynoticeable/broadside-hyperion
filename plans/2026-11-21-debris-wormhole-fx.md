# PLAN - Debris wormhole transit FX (a smaller version of the ship effect)

Status: complete (2026-11-21). Previous plan archived to `plans/2026-11-21-sky-cube-bake.md`.

## Goal & acceptance criteria
User request: "When debris goes through the wormhole, there should be a similar effect as when a ship goes through, but with less of an effect (simpler and more economical on system resources, as well as less spectacular). But also obscuring the entering and exiting of the transit."

Today (Gotcha #51) a debris transit shows only a 0.55 s glare at the entry WELL centre and a 0.7 s glare at the exit point, with a 0.06 s attack. The chunk mesh pops out of existence at its crossing point (not at the well centre) and pops in at the exit point, and because live rendering is delayed 40-150 ms by snapshot interpolation (Gotcha #56) the flash fires and fades before the pop is drawn. So the pop is visible.

Acceptance:
- A1. Entry looks like a miniature ship entry: a bright glare AT THE CHUNK'S VANISH POINT (`ev.pos`) that is already at full brightness when the chunk disappears and holds there long enough to cover the interpolation delay, a small infalling particle swirl at the entry well, and a small expanding ring at the well.
- A2. Exit looks like a miniature ship exit: a bright glare at the exit point (`ev.pos`) that holds over the moment the chunk appears, a small expanding shock ring perpendicular to `exitDir`, and a few streak lines along `exitDir`.
- A3. During the 4.5 s hold, the entry and exit wells' existing vortex discs glow faintly (as for ships, but at roughly a third of the intensity), and the exit well gets a faint after-glow.
- A4. Economy: a fixed pool of `DEBRIS_WORMHOLE_FLASH_POOL = 8` slots, all objects created once lazily, nothing allocated per event or per frame, no point lights, no audio, no per-chunk meshes. Pool is hidden (never disposed) by `clearEffects3D()`. Dedupe by `${type}:${transitId}` stays.
- A5. Less spectacular than the ship: smaller sprites, fewer particles, shorter life, no lights, no camera shake.
- A6. Full suite green.

## Decisions (orchestrator)
- Glare covers the pop: envelope = attack 0.05 s, hold at peak until 0.25 s, then `(1 - u)^2` decay over the rest of the glare life. 0.25 s covers the worst-case 150 ms render delay plus one snapshot gap.
- Entry glare moves from `wellPos` to `ev.pos` (fallback `wellPos`): that is where the chunk is drawn when it vanishes. Swirl and ring stay at `wellPos`.
- Sizes scale with chunk radius so intact asteroids (which also transit, radius up to ~100+ m) are hidden too: glare size `clamp(radius * 8, 50, 600)`.
- Tints unchanged: entry `0xbfd8ff`, exit `0xffe2b0`.
- Real `dt` (not slow-mo), same as today.
- No 2D-fallback drawing, no audio (keeps it economical; audio can be added later if the user wants it).
- Existing tests in `tests/client/renderer-debris-wormhole.test.js` pin the old contract (`slot.mesh` a direct scene child, entry at `wellPos`, all hidden after 0.8 s). They are updated to the new contract, not weakened: same number of scene objects (8), same dedupe, same tints, same never-disposed rule.

## Work items
- W1 (`public/js/renderer.js`, `tests/client/renderer-debris-wormhole.test.js`, AGENTS.md Gotcha #51): done

## Test plan
In `tests/client/renderer-debris-wormhole.test.js` (headless `new SpaceRenderer(null)`):
- T1 pool size export still 8; 20 distinct events add exactly 8 objects to `scene.children` (one `group` per slot); every `slot.group` is in the scene; `slot.mesh` (glare) is a child of `slot.group`.
- T2 duplicate transitId spawns nothing (unchanged).
- T3 entry glare world position = `ev.pos` mapped (x, -y, z); entry swirl/ring at `wellPos` mapped; exit glare at `ev.pos`. Missing `ev.pos` on enter falls back to `wellPos`.
- T4 tints unchanged.
- T5 glare `uI` is at peak (> 1.0) at age 0.2 s for both entry and exit (covers the interpolation delay); lower at 0.5 s than at 0.2 s.
- T6 after advancing past the slot life (e.g. 2 x 0.7 s) every slot is inactive, its group hidden, `uI` 0.
- T7 entry slot shows the swirl and not the streaks; exit slot shows the streaks and ring and not the swirl.
- T8 no allocation per event: spawning 30 events and advancing does not change `scene.children.length` after the first spawn, and the geometry/material objects of each slot are the same instances before and after (identity).
- T9 vortex: after an enter event, `updateWormholeVortices3D({}, dt)` with fake well meshes for the entry and exit wells gives both wells `0 < vortexIntensity <= 0.4`; after the matching exit event the transit no longer counts and the exit well has an after-glow that fades to 0 within ~2.5 s. A ship transit still drives intensity near 1 (unchanged).
- T10 `clearEffects3D` hides every slot, disposes nothing, keeps scene children, clears dedupe keys and debris transit trackers; a later spawn reuses the same group/meshes.
- T11 no scene: nothing throws (unchanged).
- Plus: `tests/client/renderer-spectator.test.js` and any wormhole renderer tests; full suite `npx vitest run`.
- Manual (user): in a real browser, knock a rock into a black hole and watch from spectator; the chunk should not visibly pop in or out.

## Test results
- W1: targeted debris-wormhole + spectator tests 97 passed; full suite 91 files / 1650 tests passed, 0 failed.

## Review notes
- Orchestrator reviewed the diff against the design: envelope, offsets, pooling, vortex bumps and clearEffects3D match. final-reviewer not run (medium task). Manual browser check still to do by the user.
