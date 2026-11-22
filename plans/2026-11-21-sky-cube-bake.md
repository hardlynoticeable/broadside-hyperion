# PLAN - Bake the cosmic sky dome into a cube map

Status: COMPLETE (2026-11-21). Orchestrator reviewed the diff (shader math identical to the procedural sky apart from the frozen uTime*0.002 drift and RGBA8 + dither) and re-ran the full suite (91 files passed). Manual visual check pending (user). Previous plan archived to `plans/2026-11-21-optimization-audit.md`.

## Goal & acceptance criteria
User request: "Please bake the animated sky into a cube map." (Deferred item D1 of the optimization audit: the sky dome fragment shader in `public/js/cosmic-backdrop.js` `_buildSkyDome` (~line 603) evaluates 3 x fbm3 (4 octaves of 3D value noise each = 12 noise evals, 8 hashes each) for EVERY screen pixel on EVERY backdrop pass: main view + each Helm PiP. It is the largest remaining per-pixel GPU cost, worst on iPads and the 4K spectator TV.)

Acceptance:
- A1. On the first real WebGL two-pass render, the procedural sky (everything except the black-hole warm glow) is rendered ONCE into a cube render target (`SKY_CUBE_FACE_SIZE = 512` per face, exported constant), and the sky dome switches to a cheap material that samples that cube. Per-pixel cost becomes one `textureCube` lookup plus the warm-glow term.
- A2. Visual result matches the old sky: same colours, band, nebula and dust lanes, same warm glow toward the black hole (still live: uses the per-frame `uBhDir` exactly as today), same `min(col, vec3(0.21))` clamp, same `uIntensity` multiply. Only difference allowed: the imperceptible `uTime * 0.002` drift of n1 is frozen at uTime = 0 (document this).
- A3. Headless / fake renderers (tests, `canTwoPass` false, no `WebGLCubeRenderTarget` support) keep the existing procedural material untouched, so all existing `tests/client/cosmic-backdrop.test.js` assertions still hold before baking.
- A4. No GLSL ES 1.00 rule violations (Gotcha #58: no `tanh`, `round`, `in`/`out`, undecimaled ints in float math; `pow` bases positive). Use `textureCube` (three maps it for WebGL2).
- A5. Full suite green.

## Design (decided by orchestrator)
- Split the sky into: `skyBase(dir)` = voidCol + bandIndigo + bandSapphire + nebulaRose + nebulaAmber (uTime fixed at 0), and live `warmGlow(dir, uBhDir)`.
- Clamp identity: old output `min(base + glow, 0.21)`. Baking `min(base, 0.21)` then `min(baked + glow, 0.21)` is mathematically identical (glow >= 0), so the bake stores `min(base, 0.21)`.
- Precision: RGBA8 (UnsignedByteType, universally renderable incl. iPad). Store `min(base,0.21) / 0.21` so the full 0..255 range is used; multiply back by 0.21 on read. Add a tiny ordered or hash dither (+-0.5/255 of the 0.21 range) in the read shader to hide banding in the dark void. Texture colorSpace stays NoColorSpace (raw values, ShaderMaterial does no colour conversion, matching today's raw gl_FragColor).
- Bake: private `THREE.Scene` with a BackSide sphere (same radius/segments as the dome or any radius) using a bake ShaderMaterial (vDir = normalize(position); outputs `vec4(min(skyBase(dir),0.21)/0.21, 1.0)`; no uIntensity, no glow), a `THREE.CubeCamera(near 1, far 3000, cubeRT)` at the origin, `cubeRT = new THREE.WebGLCubeRenderTarget(SKY_CUBE_FACE_SIZE, { type: UnsignedByteType, generateMipmaps: true, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter })`. `cubeCamera.update(renderer, bakeScene)` once. Restore the renderer's previous render target and autoClear state afterwards (CubeCamera.update restores the target itself; verify in public/vendor three). Dispose the bake scene's geometry and material after baking (keep the cube RT).
- Read material: ShaderMaterial (tracked with `_trackShader` so uIntensity / uPixelRatio updates keep reaching it) with uniforms `uSky` (cube texture), `uIntensity`, `uBhDir`, and keep `uTime` present (unused) for compatibility; same side / depthWrite / depthTest / transparent flags as the procedural one. Sampling direction = normalize(vDir) in the dome's object space, the same space the bake used (CubeCamera render-target textures need no X flip when sampled directly with textureCube; three uses flipEnvMap = 1 for render-target cubes). VERIFY the orientation empirically is not possible headless, so reason it through from three's CubeCamera face setup in public/vendor and state the conclusion in the report.
- API on CosmicBackdrop: `ensureSkyBaked(renderer)` (idempotent; returns true once baked; no-op and returns false if the renderer lacks what CubeCamera needs or THREE.WebGLCubeRenderTarget is missing; catches errors and keeps procedural), `invalidateSkyBake()` (swap back to the procedural material and dispose the cube RT so the next ensure re-bakes), `isSkyBaked` getter or field. On bake: copy current `uBhDir` and `uIntensity` values into the read material, then `this.skyDome.material = readMaterial`. `syncCamera` already writes `this.skyDome.material.uniforms.uBhDir`, so it follows the swap. `dispose()` disposes the cube RT and both materials.
- Renderer (`public/js/renderer.js` `renderSceneWithBackdrop3D`, ~line 1128): in the two-pass branch call `backdrop.ensureSkyBaked?.(r)` before `r.render(backdrop.scene, backdrop.camera)`. Context loss: where the WebGLRenderer is created (~line 805), add a `webglcontextrestored` listener on the canvas that calls `this.cosmicBackdrop?.invalidateSkyBake?.()` (guard for headless; remove it in the renderer's dispose/destroy if one exists).
- Docs: update AGENTS.md Gotcha #58 with one bullet describing the bake (constants, split, clamp identity, RGBA8 scale + dither, frozen drift, context restore). Update the Gotcha #67 "Deferred" line to drop the cube-map item. Add `/js/...` nothing (no new files served). No emojis.

## Work items
- W1 (`public/js/cosmic-backdrop.js`, `public/js/renderer.js`, AGENTS.md, new test `tests/client/cosmic-sky-bake.test.js`): done

## Test plan
- New `tests/client/cosmic-sky-bake.test.js`:
  - T1 before any bake the dome uses the procedural material (fragment shader contains `fbm3`), `isSkyBaked` false.
  - T2 `ensureSkyBaked(fakeRenderer)` with a fake renderer that records calls (implement the minimal surface CubeCamera.update uses: getRenderTarget, setRenderTarget, getActiveCubeFace, getActiveMipmapLevel, render, xr {enabled:false}, autoClear, etc. - read CubeCamera.update in public/vendor/three.core.js) bakes exactly once: `render` called 6 times (one per face) on the bake scene; a second ensure call does not render again; dome material fragment shader contains `samplerCube` and NOT `fbm3`; uniforms uSky (cube RT texture), uIntensity, uBhDir present; the bake material fragment shader contains `fbm3` and does not reference `uBhDir`.
  - T3 `syncCamera` after baking updates the read material's uBhDir (direction changes when the camera moves, as the existing test at cosmic-backdrop.test.js ~429 does).
  - T4 intensity update after bake reaches the read material uIntensity.
  - T5 `invalidateSkyBake()` restores the procedural material and disposes the cube RT (spy); next ensure re-bakes.
  - T6 ensure with a renderer missing required methods returns false and leaves the procedural material.
  - T7 GLSL literal checks on the new shaders: no `tanh(`, `round(`, ` in `/` out ` qualifiers; uses `textureCube`.
  - T8 `renderSceneWithBackdrop3D` calls `ensureSkyBaked` in the two-pass branch (fake r with clear/clearDepth) and not when canTwoPass is false.
- Existing: tests/client/cosmic-backdrop.test.js, renderer-spectator.test.js, helm-hud-panels-pip.test.js, renderer-dpr.test.js.
- Full suite `npx vitest run`.
- Manual (user): in a real browser the sky looks the same as before (compare a screenshot from before/after in spectator view and helm view), no seams at cube face edges, no visible banding.

## Test results
- W1: targeted 5 files 139 passed; full suite 91 files / 1646 tests passed (new `cosmic-sky-bake.test.js`: 10 tests).

## Review notes
(pending)
