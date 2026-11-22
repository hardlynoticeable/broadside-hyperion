# PLAN — Impressive Ship Explosions (Visual + Audio)

Status: **COMPLETE** (2026-11-16) — client work done and verified; server-side failures belong to the archived grid-tile task.

(The previous PLAN.md, grid tile (9,3) upside-down T, was archived unfinished to `plans/2026-11-16-grid-tile-9-3-upside-down-t.md`.)

## Goal & acceptance criteria
User request: "Make the explosions look and sound much more impressive. With deep bass rumbling, and a crescendo of crashing noise."

Scope: **ship destruction explosions** (the `killing_blow` event, which also covers reactor meltdown). Weapon-hit effects are out of scope.

Shared timeline (real seconds, both audio and visual use this clock so they line up):
| t (s) | Beat |
|---|---|
| 0.00 | **Initial blast**: white flash, fireball, deep boom |
| 0.10–1.60 | **Crescendo**: chain of secondary detonations, coming faster and bigger; crashing noise builds; sub-bass rumble swells |
| 1.60 | **Climax**: biggest blast, second flash, big shockwaves, huge boom + crack |
| 1.60–7.00 | **Tail**: rumble decays, debris rattles, embers drift, smoke cloud fades |

Acceptance:
1. `SoundSynth.playShipExplosion()` exists in `public/js/main.js`, follows the timeline above, returns `true` on success / `false` when no ctx or muted, and never throws.
2. `BroadsideClient.playWeaponEventSound` maps `killing_blow` to `playShipExplosion` (full volume for every crew, live and in Instant Replay).
3. `SpaceRenderer.triggerShipExplosion3D` in `public/js/renderer.js` follows the timeline, is still idempotent per ship, and keeps the existing entry fields (`id`, `group`, `core`, `fireball`, `light` (PointLight), `rings` (>= 2), `fragments` (>= 20, with BoxGeometry plates whose material `map` is the debris DataTexture), `life`, `maxLife`, `scale`).
4. Explosions add a camera shake to live views (helm/weapons POV, spectator) that falls off with distance and does not drift the camera.
5. No emojis (project rule). Headless Vitest tests still work (no DOM/Canvas calls).
6. `npx vitest run` passes except the known pre-existing Phase 19 edge-dampening failure.

## Decisions
- The explosion timeline runs on **real `dt`** (not the 0.55x slow-mo `effDt`) so sight and sound stay in sync during the kill-cam.
- The audio plays on bridge-station clients only (`main.js`). `/spectate` has no SFX system today; adding it is offered to the user as a follow-up, not done here.
- The existing quiet kill-cam drone (`playKillCamSlowMo`) stays.

## Work items

### W1 — Audio: `playShipExplosion()` (`public/js/main.js`, tests in `tests/client/wormhole-hud.test.js` or `tests/client/frontend-assets.test.js`) — status: done
Add the method to `SoundSynth` following the existing style (`const ctx = this.initContext(); if (!ctx || this.muted) return false; try { ... return true; } catch (e) { return false; }`). All nodes route into an output chain that ends at `this.dest(ctx)` (so `playAtVolume` still works).

Output chain: `master` GainNode (0.9) -> `DynamicsCompressorNode` (threshold -12 dB, knee 6, ratio 8, attack 0.003, release 0.25) -> `this.dest(ctx)`. If `ctx.createDynamicsCompressor` is not a function (test mocks), connect `master` straight to `this.dest(ctx)`.

Noise: add `getNoiseBuffer(kind)` that caches one 2 s buffer per kind on `this._noiseCache` (`'white'` = uniform -1..1; `'brown'` = leaky integrated white noise `last = (last + 0.02 * white) / 1.02; out = last * 3.5`). Use looping `BufferSource`s, not new long buffers per call.

Layers (`now = ctx.currentTime`; `C = now + 1.6` is the climax):
1. **Initial boom (t=0)**: sine osc 140 -> 30 Hz exponential over 1.0 s, gain 0.9 -> 0.001 over 1.4 s. White-noise burst through lowpass 2400 -> 160 Hz over 0.9 s, gain 0.7 -> 0.001 over 1.0 s.
2. **Deep sub rumble (0–7 s)**: looping brown noise -> lowpass 110 Hz (Q 0.7) -> gain; plus two sines at 31 Hz and 34.5 Hz (beating) -> gain 0.35 each into the same rumble gain. Rumble gain: 0.0001 at now, exponential to 0.55 at `C`, hold to `C + 0.6` (setValueAtTime), exponential to 0.001 at `now + 7.0`. An LFO (sine 5.5 Hz, depth gain 0.12) modulates the rumble gain for a shuddering wobble. Stop everything at `now + 7.1`.
3. **Crashing crescendo (0.1–1.6 s)**:
   - Bed: looping white noise -> bandpass (Q 0.8) whose frequency ramps exponentially 300 -> 4200 Hz from `now + 0.1` to `C` -> gain exponential 0.02 -> 0.5 over the same span, then drops to 0.001 by `C + 0.25`.
   - Crashes: 14 short bursts at accelerating times `t_i = 0.1 + 1.5 * (1 - (1 - i/14)^1.8)` (i = 0..13; the gaps shrink toward the climax). Each burst is a looping white-noise source with a random start offset, a highpass at `600 + rand*1800` Hz, then a gain envelope (attack 5 ms to peak `0.12 + 0.45 * (i/13)`, exponential decay to 0.001 over `0.12 + rand*0.1` s). Stop each source after its envelope.
4. **Climax at `C`**: sine 95 -> 22 Hz exponential over 2.6 s, gain 1.0 -> 0.001 over 3.0 s. Square osc 55 -> 25 Hz through lowpass 180 Hz, gain 0.35 -> 0.001 over 1.8 s (grit). White-noise crack -> lowpass 7000 -> 90 Hz exponential over 2.8 s, gain 0.95 -> 0.001 over 3.0 s.
5. **Debris tail (`C + 0.2` .. `now + 5.5`)**: 10 short metallic ticks at random times in that window, sorted, with gain that decays over time (from 0.18 down to 0.03). Each one is white noise -> bandpass at `2500 + rand*3500` Hz, Q 6 -> gain envelope 3 ms attack, 60–120 ms decay.

Every oscillator and source must be `start()`ed and `stop()`ped. Total node count stays modest (< ~80).

Routing: in `BroadsideClient.playWeaponEventSound`, add `killing_blow: 'playShipExplosion'` to the `players` map. `killing_blow` events carry `victimId`, not `shipId`, so the existing `own` check gives full volume. Keep that behaviour.

Tests (new `it` blocks, reuse the mock AudioContext pattern from `tests/client/wormhole-hud.test.js`):
- `playShipExplosion()` returns `true` against the mock, and every created oscillator/buffer source has `start` and `stop` called. It also works when the mock lacks `createDynamicsCompressor`, and when it has one.
- It returns `false` when `muted` is true or there is no context.
- At least one oscillator ramps to a frequency <= 35 Hz (deep bass), and the crash bursts' peak gains increase over time (the crescendo). Check this via the mock params.
- `playWeaponEventSound({ type: 'killing_blow', victimId: 'omega' })` calls `playShipExplosion`.

### W2 — Visuals: staged explosion + camera shake (`public/js/renderer.js`, tests in `tests/client/renderer-spectator.test.js`) — status: done
Rewrite `triggerShipExplosion3D` and the explosion branch of `syncParticles3D` ("2. Advance active 3D explosions"). Keep all existing entry fields (acceptance #3). `scale` stays per hull class (corvette 0.75, frigate 1.0, dreadnought 1.45), and team colour stays (`omega` 0xf43f5e, else 0x38bdf8).

- **Clock**: advance `exp.life` by real `dt`, not `effDt`. `maxLife = 7.0`.
- **Flash glare**: one camera-facing additive glare (reuse `_makeWormholeGlare(0xffe2b0)`; it is a plane, so copy `camera3d.quaternion` every frame as the wormhole code does). Intensity spikes to ~2.2 at t=0 and decays over ~0.35 s, spikes again to ~3.0 at the climax and decays over ~0.6 s. Scale ~`700*scale` (initial) and ~`1400*scale` (climax).
- **Point light** (`exp.light`): intensity ~`60*scale` at t=0, distance ~`3000*scale`, flickering (random 0.75–1.0 multiplier) through the crescendo, spike to ~`120*scale` at the climax, then decay to 0 by ~t=4 s. Colour shifts from white-yellow to deep orange as it cools.
- **Core + fireball**: as now but larger. Colour cools over life: white -> yellow (0xfde047) -> orange (0xf97316) -> deep red (0xb91c1c), using `material.color.lerpColors`.
- **Fireball puffs**: 10 additive spheres at random offsets within `30*scale` that expand and cool at slightly different rates, so the blast looks turbulent rather than one ball.
- **Secondary chain**: 9 mini-detonations at times `0.1 + 1.45 * (1 - (1 - i/9)^1.8)` (the same accelerating curve as the audio), at random offsets within `45*scale`. Each is an additive sphere that pops from 0 to `(8 + 14*i/8)*scale` radius over 0.18 s and fades over 0.5 s (white -> orange). Each one adds a short bump to the light intensity and to camera shake.
- **Climax at t=1.6**: a big white core sphere that blows out to ~`160*scale` radius and fades by t~2.6; a **spherical shockwave shell** (additive, low opacity ~0.35, slightly team-tinted) that expands to ~`700*scale` radius by t~3.2 and fades; and 2 extra torus rings (so `rings` has 4 total: the 2 existing ones start at t=0, the 2 new ones start at the climax, one wide flat equatorial ring in team colour and one tilted ring) that expand faster and further than the initial ones.
- **Fragments**: 48 total (keep the even = textured alloy BoxGeometry plate with `getDebrisSkinBitmaps().map`, odd = additive ember octahedron pattern). Include 6 large slow-tumbling hull chunks (bigger boxes, same textured material). Half the fragments launch at t=0 and the other half launch at the climax with higher speed (hold them invisible at the origin until then). Embers flicker.
- **Smoke / plasma cloud**: 6 normal-blended (not additive) transparent spheres, dark slate/purple (0x1e1b2e .. 0x3b2f4a), `depthWrite: false`, opacity up to ~0.35, that appear after the climax, expand slowly and fade out by `maxLife`.
- **Disposal**: when an explosion expires, and in `clearEffects3D()`, remove the group and dispose its geometries and materials. **Never** dispose the shared cached textures (debris skin maps). Dispose materials only, not their `.map`.
- **Camera shake**: add `this.explosionShake = 0` (constructor). Each live explosion contributes trauma (initial ~0.6, each secondary ~0.12, climax ~1.0) scaled by distance falloff `1 / (1 + (d / (1500*scale))^2)` from `camera3d.position`, clamped at 1.5. It decays as `exp(-2.5*dt)`. In `render()`, right before `this.webglRenderer.render(this.scene, this.camera3d)` (around line 5113), offset `camera3d.position` by a jitter `shake^2 * 14` units using sums of sines on `performance.now()`. Also add a small roll jitter via `camera3d.rotateZ`. Restore the exact position and rotation **immediately after** the render call so stateful cameras (spectator lerp, BSG replay) never drift. Skip the shake when `cameraMode === 'bsg_replay'` because that camera already has its own killing-blow trauma.
- **Caps**: keep at most 4 concurrent explosion entries (dispose the oldest).
- **2D fallback**: bump the burst to ~70 particles. Nothing else changes there.

Tests (update existing ones only where the spec changed; never weaken them):
- `Phase 11 Slice 2A` test: the lifecycle loop must advance past the new `maxLife` of 7.0 s (for example 80 frames x 0.1). `rings.length` becomes `toBeGreaterThanOrEqual(4)`. Keep everything else.
- New: the climax fires at t~1.6 s (for example, the shockwave shell is invisible or scale ~0 before t=1.5 and growing at t=1.8), and all 9 secondaries have fired by t=1.6.
- New: when an explosion expires, its geometries/materials have `dispose` called and the debris skin texture does not.
- New: `explosionShake > 0` after a nearby explosion triggers. After `render()` returns, `camera3d.position` equals its pre-shake value (no drift).
- New: the cap keeps at most 4 explosions.

## Test plan
1. `npx vitest run tests/client` — all new and updated tests pass.
2. `npx vitest run` — full suite; only the known pre-existing Phase 19 edge-dampening failure is allowed.
3. Orchestrator reviews the diff for timeline sync, disposal safety (no shared textures disposed), and camera-restore correctness.
4. Manual (user): start a match, kill a ship, and listen/watch for the boom, the swelling rumble, the crash crescendo, and the climax at ~1.6 s.

## Test results
- `npx vitest run tests/client`: 7 files, all pass (includes 9+1 new explosion audio tests and 4 new staged-explosion renderer tests).
- Full `npx vitest run` (2026-11-16): 707 passed / 13 failed, all in tests/server/game-room.test.js. None relate to this task (no server code changed): 10 are the archived, unfinished grid-tile (9,3) task (coolant 7/11 vs 11, 0.883 vs 1.0, 0.984 vs 1.344, meltdown tests that do not sever the new west cooling route); 1 is the known Phase 19 dampening failure; 2 are long drone-repair simulations near the 15 s timeout that alternated between runs.

## Review notes
- W2 orchestrator review: the visual timeline matches the audio (same accelerating secondary curve, climax at 1.6 s). Disposal never touches shared textures. Camera shake is restored in a finally block and skipped in bsg_replay. Approved.
- W1 orchestrator review (2026-11-16): **fixed** two defects in `playShipExplosion`. (1) `rumbleGain` was never connected to `master`, so the whole deep sub-rumble layer was silent. (2) The 5.5 Hz shudder LFO was added to `rumbleGain.gain` at a fixed 0.12 depth, so it kept pulsing after the rumble envelope decayed and then cut off abruptly. Now: `rumbleGain -> rumbleTremolo (0.8 +/- 0.2 LFO) -> master`. Added a graph-reachability regression test ("routes every oscillator and source ... to the destination") in `tests/client/wormhole-hud.test.js`. 19/19 pass.
