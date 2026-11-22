# PLAN — Photon-torpedo style torpedoes

Status: complete (2026-11-21; final review skipped, medium task). Previous plan archived to `plans/2026-11-21-pov-eyes-railgun-discharge.md`.

## Goal & acceptance criteria
User request: "make the torpedoes look like the photon torpedoes from Star Trek". The look: no physical missile body; a small white-hot glowing energy ball with a coloured halo, a bright twinkling starburst of thin spiky rays (lens-flare look), and a short glowing trail.

- A1. `syncProjectiles3D` (`public/js/renderer.js`) builds torpedoes (`proj.type === 'torpedo'`) as an energy ball instead of the grey missile: no cylinder body, no cone nose, no box fins, no `getTorpedoSkinBitmaps` use for the projectile.
- A2. Group contents (all additive, `depthWrite: false`, except the core):
  - `core`: small `SphereGeometry` (radius 2.2), `MeshBasicMaterial` near-white (0xfff4e8).
  - `halo`: `SphereGeometry` radius 5.5, additive, tint colour, opacity ~0.55.
  - `flare`: camera-facing `PlaneGeometry(1,1)` with a `ShaderMaterial` starburst (see A4), scaled to `PHOTON_FLARE_SIZE` (~46 m; heavy 1.35x), `renderOrder` 997, `frustumCulled = false`.
  - `trail`: tapered additive cone behind the ball along -X (tip at ~-28 m, base at the ball), tint colour, opacity ~0.3, open-ended, `DoubleSide`.
  - The group keeps `userData.torpedoType` and also sets `userData.photonTorpedo = true` and `userData.flare` (the flare mesh).
- A3. Colours by `torpedoType`: standard / missing / unknown -> red-orange `0xff4d1a`; `heavy_torpedoes` -> deep crimson `0xff1f3d` with 1.35x size; `emp_torpedoes` -> electric blue `0x4da6ff`; `swarm_missiles` -> amber `0xffb020` with 0.75x size.
- A4. Starburst shader (GLSL ES 1.00 only: no `tanh`, `round`, `in`/`out`; every float literal has a decimal point; all `pow()` bases strictly positive). Uniforms `uTime`, `uTint` (vec3), `uSeed`. Contents: white-hot core `exp(-r*18.)`, tinted glow `exp(-r*5.)`, 10–12 thin rays with per-ray hashed lengths whose lengths flicker over time (twinkle, ~6–10 Hz), rays slowly rotating, plus a faint horizontal streak. Colour: tint at the edges, mixing to white in the centre. Alpha fades to exactly 0 before the quad edge (`1 - smoothstep(0.8, 1.0, r)`), so no box edges show.
- A5. Shared assets: geometries and per-type materials are created once and cached on the renderer (`this._photonTorpedoAssets`, lazily created, keyed by type), NOT per torpedo, so many torpedoes do not leak or recompile. One `uTime` per material advances once per `syncProjectiles3D` call by `dt`. Per-torpedo variety comes from rotating the flare about its view axis by a per-id angle (hash of `id`), plus a small per-id pulse phase on the group scale (pulse amplitude <= 12%, ~5 Hz).
- A6. Billboarding: every frame, after the group's position/rotation are set, the flare faces the camera even though the group is rotated along the velocity: `flare.quaternion = inverse(group.quaternion) * camera3d.quaternion * rotZ(perIdAngle)`. Skip when `this.camera3d` is missing. Use preallocated scratch quaternions (no per-frame allocation).
- A7. The 2D fallback `drawProjectile` torpedo branch draws a glowing ball with a radial gradient (white centre -> tint -> transparent, radius ~9), 8 thin spikes and a short fading tail opposite the velocity. No `ctx.ellipse`.
- A8. All existing behaviour kept: id keying, type-change re-creation, `torpedoType` change re-creation, removal of stale meshes, position/rotation mapping.
- A9. Full `npx vitest run` green. One test pins the old missile look and is updated to the new spec (a design change, not a weakened test): `tests/client/renderer-spectator.test.js` "7. Homing Torpedo projectile" (expects a textured CylinderGeometry body and a BoxGeometry fin). `getTorpedoSkinBitmaps` stays in `textures.js` (its own texture test is unchanged).

## Decisions
- Orchestrator: keep per-module colour coding (EMP blue, swarm amber, heavy crimson) so crews can still read the torpedo type; standard torpedoes get the classic red-orange.
- Orchestrator: launch and impact FX are out of scope (only the in-flight look changes).
- Orchestrator: original shader, no copied assets; "photon torpedo" is the visual reference only.

## Work items
- W1. `public/js/renderer.js` 3D torpedo + shader + shared assets + billboard + 2D fallback. Status: done
- W2. Tests: update the pinned test (A9), add `tests/client/photon-torpedo.test.js`. AGENTS.md: add a status-table row and Gotcha #64. Status: done

## Test plan
- T1 updated "7. Homing Torpedo projectile": group has `userData.photonTorpedo === true`; no CylinderGeometry / BoxGeometry children; `userData.flare` has a `ShaderMaterial` with `AdditiveBlending` and `depthWrite === false`.
- T2 colours: standard, heavy, emp, swarm, and missing `torpedoType` each give the A3 tint in the flare `uTint` and halo colour; heavy flare scale > standard > swarm.
- T3 shared assets: two torpedoes of the same type share the flare material and geometry; different types have different materials.
- T4 time: `uTime` increases by `dt` per `syncProjectiles3D` call.
- T5 billboard: with `renderer.camera3d` rotated arbitrarily and a torpedo moving along (1,1,1), the flare's world quaternion equals camera quaternion * rotZ(perIdAngle) within 1e-6 (compare via `getWorldQuaternion` after `updateMatrixWorld`). The flare world normal (+Z of the plane) is parallel to the camera's view axis.
- T6 lifecycle: removal and `torpedoType` change still work (existing tests "Phase 11 Slice 2A" still pass).
- T7 shader source: contains no `tanh(` / `round(` and every integer-looking literal used in float math has a decimal point (regex check like the cosmic-backdrop test).
- T8 2D fallback: `drawProjectile` with a torpedo on a mock ctx calls `createRadialGradient` and does not call `ellipse`.

## Test results
W1/W2: `npx vitest run tests/client/photon-torpedo.test.js tests/client/renderer-spectator.test.js`: 91 passed, 1 failed (pre-existing, unrelated: renderer-spectator 'generates and caches deterministic RGBA DataTextures' line 3366 `getHullPanelDataTexture()` vs `getShipHullSkinBitmaps().bumpMap`; fails identically with HEAD renderer.js). Full `npx vitest run`: 77 files passed, 1 failed; 1528 tests passed, 1 failed (same test).

Orchestrator re-check (2026-11-21): the line-3366 failure did not reproduce. renderer-spectator + photon-torpedo: 92/92 passed. Two full runs by tester: run 1 1529/1529 passed; run 2 1528/1529 (timeout in `tests/server/game-room-ion-reboot.test.js:195`, unrelated; passes in isolation 15/15). Both runs exited 1 because of an unhandled vitest worker RPC timeout ("Timeout calling onTaskUpdate") under load. No assertion failures.

## Review notes
Orchestrator diff review: 3D branch, shared assets, billboard formula, trail orientation (base at ball, tip at -28 m), shader GLSL ES 1.00 rules, 2D fallback all match A1–A8. Only the torpedo step of the old Phase 20 test changed.
