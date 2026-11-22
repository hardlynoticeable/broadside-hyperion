# PLAN - Optimization audit (server, network, per-station rendering)

Status: COMPLETE (2026-11-21). Final review APPROVED; low-severity follow-ups applied. Previous (unimplemented) plan archived to `plans/2026-11-21-gunnery-lock-ai-pacing.md`.

## Goal & acceptance criteria
User request: "Do an audit of the game, focusing on optimization. Both in terms of the server (and the overall data that is transmitted, looking for ways to avoid transmitting data that doesn't need to be transmitted, and offloading work done by the server to the client, where that makes sense). Also look at each of the stations, and look at the items that are taking the most time and resources to render, and look for ways to optimize rendering at that station. Implement any optimization that does not require a high amount of effort/changes, and which will return medium to high benefits."

## Baseline measurements (orchestrator, headless all-AI match, seed 4242, ticks 600-3600, 1077 broadcasts)
- Avg FULL snapshot 160,224 B; avg DELTA 32,819 B.
- Server CPU: room.step 1.83 ms/tick; getSnapshot 0.18 ms/broadcast; snapshot-delta encode 2.19 ms/broadcast (JSON.stringify of every tracked path each broadcast, incl. ~78 KB of grids).
- Delta composition (avg bytes): sector 17,070 (debrisChunks 16,557, munitionsDerelict 290, ionNebulae 168); ships 7,861 (weapons 2,046, thrusters 988, thermal 813, shields 763, grid 437, mainDrive 284, leadTarget 227, drones 170, reactorMeltdown 148, pos 139, vel 139); projectiles 3,658; replayFrame 3,337 (end-of-match only).
- Full composition: ships.grid 78,598 (both ships), ships.powerMap 18,067, sector 45,066.
- Debris-field chunk wire record example: {id, pos (full float), vel, angle, omega, radius, mass, vertices[4 x {x,y}] (a square derived from radius)}; 48 chunks.
- Weapons/thrusters/thermal records carry full-precision floats (e.g. railgunLocalAngle -3.0538410126002975) and constants (maxHeat, maxMagazine, railgunMaxRange).
- Client loop (public/js/main.js startLoop): engineer station already skips 3D rendering; helm renders the minimap canvas every RAF frame and 3 scissored PiP passes; WebGL pixel ratio = raw devicePixelRatio (uncapped).

## Planner audit results (2026-11-21)
Refined measurements: encoder 1.99 ms/broadcast, of which both ship grids 1.08 ms (0.54 ms each), debrisChunks 0.12, asteroids 0.11, powerMaps 0.19, delta stringify ~0.4. Grid wire 39.5 KB/ship: tiles 28.8 KB, `lastPowerMap` 9.3 KB (exact duplicate of `ship.powerMap`), externalSystems 1.25 KB constant. Debris-field chunk ~530 B x 48; client consumers (renderer.js:5062 3D, :7576 2D, :9223 minimap, snapshot-interpolator.js:383) read only id, kind, pos, radius, angle (2D), omega/ttl (rock bits only). 2D fallback draws rect(-r..r) when vertices missing (same square).

Bugs found: (1) `syncParticles3D` (renderer.js:6463) has no per-event dedupe, so live hit sparks spawn 2x at 60 Hz, 4-5x at 144 Hz (same events array rendered every RAF until the next snapshot). (2) Spark/laser/railgun meshes create new geometry+material each (renderer.js:6594-6605, 5819-5893) and prune only `scene.remove`s them: GPU leak. (3) `renderMultiAnglePips3D` (renderer.js:8525-8544, 8638-8657) passes dpr-multiplied values to three r187 `setViewport`/`setScissor`, which multiply by pixel ratio internally: PiPs and the next main frame are wrong at DPR != 1 (iPad).

## Decisions
- Orchestrator defaults (user may override): fix the DPR PiP viewport bug (WI-4); render pixel ratio cap 1.5; spark dedupe (hit sparks back to designed count); backdrop cube-map bake (D1) deferred as follow-up and offered to the user.

## Work items
Wave 1 (parallel, disjoint files): WI-1, WI-2, WI-4, WI-6, WI-7. Wave 2: WI-3 (after WI-1+WI-2, game-room.js), WI-5 (after WI-4, renderer.js).

### WI-1 Compact wire records + float precision (`src/server/game-room.js` only) - status: done (2026-11-21; shields.hp rounding kept, no existing test broke; results in Test results)
1. `serializeDebrisChunk(c)` (~line 170) non-rock branch returns `{ id, pos: roundPos(c.pos, 1), radius: roundN(c.radius, 1), angle: roundN(c.angle, 2) }` plus `kind` only if `c.kind` is set. Rock branch unchanged.
2. Projectiles in `getSnapshot` (~4336) and `captureReplayFrame` (~4215): one module-level `serializeProjectile(p)` used by both. Keep all keys: `pos: roundPos(p.pos,1)`, `vel: roundPos(p.vel,1)`, `aimAngle: roundN(p.aimAngle,4)`, `aimPitch: roundN(p.aimPitch||0,4)`, `lifetime: roundN(p.lifetime,2)`; `radius`, `id`, `type`, `torpedoType`, `shooterId`, `mainGun`/`turretId` conditionals unchanged. Check `roundN` behaviour with undefined (~line 139); undefined stays undefined.
3. `serializeShip().weapons` (~3913-3959): exact same key set. 4 dp: railgunAngle, railgunLocalAngle, railgunTargetAngle, railgunPitch, railgunLocalPitch, railgunTargetPitch, railgunSlewRate, turretPitch, aimPitch. 3 dp: heat, railgunHeat, torpedoHeat, cooldown, railgunCooldown, torpedoCooldown, flakCooldown. `chargeProgress`: `Math.floor(x*1000)/1000` (a value < 1 never becomes 1; exactly 1 stays 1).
4. `thermal` (~3863): every `heat` to 2 dp; `rcs`/`sas` objects copied with heat rounded, other keys kept.
5. `mainDrive` (~3832): after the spread round throttle, gimbalYaw, gimbalPitch to 4 dp and heat to 2 dp; `mainThrottle` (~3839) to 4 dp.
6. `thrusters` (~3831): fresh object per key `{ ...t, throttle: roundN(t.throttle ?? 0, 3) }` instead of the live reference.
7. `shields.hp` (~3888): each quadrant to 2 dp. If an existing test fails on exact equality, revert this field only and record it here. Never edit the test.
8. Do NOT touch leadTarget, ship pos/vel/angle/pitch/roll, serializeReplayShip kinematics, grid, powerMap, drones.
Test: new `tests/server/snapshot-wire-compact.test.js` (room `startMatch(4242)`, 120 ticks): debris chunk keys subset of {id,kind,pos,radius,angle}; `pos.x*10` integer; ids match `room.sector` debris-field chunk ids; pushed projectile pos rounded to 1 dp, keys unchanged, replay-frame projectile equals live wire form; `chargeProgress` 0.9999 serializes < 1; weapons key set equals the list in `tests/server/dreadnought-integration.test.js`.
Acceptance: full suite green (except known failure); snapshot-delta.test.js average delta log <= 20 KB (assertion unchanged).

### WI-2 Encoder identity short-circuit (`src/server/snapshot-delta.js` + test) - status: done
1. Module level: `const IMMUTABLE = new WeakSet(); export function markWireImmutable(obj) { if (obj && typeof obj === 'object') IMMUTABLE.add(obj); return obj; }`
2. In `createSnapshotDeltaEncoder` keep `storedRef` (Map path -> value object) alongside `stored`. In the path loop: if `IMMUTABLE.has(value) && storedRef.get(path) === value && stored.has(path)` then `str = stored.get(path)` (no stringify), else `JSON.stringify(value)`. Fill `nextStoredRef` like `nextStored`. `reset()` clears both. Unmarked values behave exactly as today.
3. JSDoc contract: a marked object must never be mutated after marking.
Tests (add to tests/server/snapshot-delta.test.js, do not edit existing cases): marked object with a `toJSON` call counter encoded twice with the same reference -> counter 1 after two encodes (well: stringified once in total by the tracked-path loop; note the delta JSON omits unchanged paths so it is not re-stringified there either) and path in `unchanged`; unmarked object mutated in place -> not in `unchanged`; after `reset()` the first encode is full.
Acceptance: existing (a)-(h) still pass.

### WI-3 Grid wire memo (`src/server/game-room.js`, after WI-1 and WI-2) - status: done (2026-11-21)
1. Import `markWireImmutable` from `./snapshot-delta.js`.
2. Constructor: `this._gridWireCache = new WeakMap()` keyed by grid object.
3. Module-level `gridWireKey(grid)`: string from `grid.hullClass`, `Array.from(grid.boostedSystems).join(',')`, and per tile `type|orientation|status|r1(empTimer)|allocatedPower|powerFlow?1:0|coolantFlow?1:0|r1(charge)|maxCharge|discharging?1:0|r1(dischargeTimer)` (r1 = round 1 dp). Always derived from live tile state (tests mutate `grid.tiles[r][c].status` directly, e.g. game-room.test.js:197). Verify against `grid.serialize()` that EVERY field it emits per tile and at grid level is either in the key or constant; add any missing variable field to the key.
4. `GameRoom.prototype.serializeGridWire(grid)`: key match -> cached object; else `const g = grid.serialize(); delete g.lastPowerMap;` round empTimer/charge/dischargeTimer to 1 dp and allocatedPower to 3 dp on the copies, cache, `markWireImmutable`, return. `grid.serialize()` unchanged (grid-10x10.test.js:458).
5. `serializeShip` (~3962): `grid: this.serializeGridWire(ship.grid)`.
6. Do NOT memo powerMap or drones.
Tests (new `tests/server/grid-wire-memo.test.js`): two `getSnapshot()` with no grid change -> identical grid object; after engineer `rotate_tile` or direct `tiles[r][c].status = 'broken'` -> new object with the change; no `lastPowerMap` on the wire grid; delta round-trip test still deep-equals.
Acceptance: encoder avg <= 1.0 ms/broadcast; full snapshot <= 125 KB; engineer client reads `ship.powerMap` (controls-engineer.js:1257 fallback) so unaffected.

### WI-4 DPR cap + PiP viewport fix (`public/js/renderer.js`) - status: done
1. `export const MAX_RENDER_PIXEL_RATIO = 1.5;` near the top. Constructor (~735) and `resize()` (~2531): `this.dpr = Math.min(MAX_RENDER_PIXEL_RATIO, (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1);`
2. `renderMultiAnglePips3D` (both blackout branch and main loop): `setViewport` / `setScissor` get CSS px `(x, y, rect.width, rect.height)` (three applies pixel ratio). Keep dpr-scaled floored vx/vy/vw/vh only for `copyPipToMirror` (reads backing pixels). Both `finally` blocks restore `setViewport(0, 0, this.width, this.height)` (CSS size). Verify `this.width/height` are CSS px.
Test: new `tests/client/renderer-dpr.test.js`: `window.devicePixelRatio = 3` -> headless SpaceRenderer `dpr` 1.5; with the fake webglRenderer/slot pattern from `tests/client/helm-hud-panels-pip.test.js` (~279) at dpr 2: setViewport gets CSS px, copyPipToMirror gets 2x px, final setViewport `(0,0,width,height)`.
Acceptance: existing PiP and backdrop tests pass.

### WI-5 Particle dedupe + shared FX assets (`public/js/renderer.js`, after WI-4) - status: done
1. `syncParticles3D`: lazy `this._sparkEventSeen = new WeakSet()`; before the `hitEventTypes` branch (after the other branches' own `continue`s), skip an event object already seen, else add. Only hit sparks affected.
2. Shared spark geometry: lazy `this._sparkGeoOcta = new THREE.OctahedronGeometry(1)`, `this._sparkGeoBox = new THREE.BoxGeometry(1,1,1)`, `pMesh.scale.setScalar(size)`; one material per particle (opacity fades); dispose it on expiry, the 150-cap shift, and in `clearEffects3D` (~861). Never dispose shared geometries.
3. `_getProjectileAssets()` cached on `this._projectileAssets`: turret streak core/glow geos+mats, generic laser core/glow, railgun core/halo per radius key, main-gun set cached by `${isMainGun}:${radius}`. Use in `syncProjectiles3D` (~5814-5895). Never dispose on prune or in clearEffects3D (Gotcha #64 rule). Keep exact dims/colours/opacities; grep first that projectile materials are not animated per mesh.
4. Debris field chunks (~5091-5140): lazily shared `this._debrisGirderMat`, `this._debrisArmorMat`; on prune of a non-rock group dispose its child geometries only.
Test: new `tests/client/renderer-fx-sharing.test.js`: same events array twice adds sparks once, new objects add again; two sparks share geometry; expired spark material `dispose` called; two lasers with different ids share geometry+material. Keep renderer-spectator.test.js (~2040), renderer-derelict.test.js (~167), dreadnought-muzzle-fx.test.js, photon-torpedo.test.js green.

### WI-6 Minimap redraw throttle (`public/js/main.js`) - status: done
`startLoop` (~5047-5052): call `renderArenaMiniMap` only when `this.currentSnapshot !== this._lastMinimapSnapshot || this._minimapDirty`; then store and clear. Set `_minimapDirty = true` in `switchStation` and on resize. Test: new `tests/client/helm-minimap-throttle.test.js` spying `SpaceRenderer.renderArenaMiniMap`: 3 loop frames, one snapshot -> 1 draw; new snapshot -> draws again.

### WI-7 Helm HUD dirty checks (`public/js/controls-helm.js`) - status: done
1. `_setText(el, text)` (write only if changed) for helm-speed, -heading, -omega, -roll-telemetry, -pitch, -alt, -throttle (~1732-1785) and stick labels (~1914, 1918, 1936).
2. RCS lights (~1831-1850): `this._rcsLightSig` Map element -> `status + (firing ? '|f' : '')`; skip classList/setAttribute writes when unchanged. Lazily init (tests may use Object.create).
3. Shield arcs (~1853-1870): same, signature `stroke|offline|pct`.
Test: new `tests/client/helm-hud-dirty.test.js`: updateHUD twice with identical ship -> no RCS light classList add/remove second time; changing one thruster health updates only that light; readouts still correct.

## Deferred (report to user)
D1 bake backdrop sky dome to a cube map (biggest remaining GPU win, medium effort); D2 PiP render targets at reduced rate/resolution; D3 instancing/merging debris, rock bits, asteroid child meshes, nebula puffs; D4 cache gunnery getBoundingClientRect (conflicts with resize tests); D5 gunnery updateHUD dirty checks (large, many pinned tests); D6 cache server solvePowerFlow by grid signature; D7 derive power/coolant paths on client; D8 short projectile ids; D9 ship kinematics/leadTarget precision; D10 scratch Vector3s; client-side debris drift sim; binary protocol; per-audience snapshots; encode in worker thread; adaptive quality.

## Test plan
- Each WI's new test (above). Existing coverage: tests/server/snapshot-delta.test.js, snapshot-replay-plumbing.test.js, game-room.test.js, dreadnought-integration.test.js, asteroid-collisions.test.js, tests/systems/grid-10x10.test.js, component-gating.test.js; tests/client/snapshot-interpolator.test.js, snapshot-interpolation-wiring.test.js, replay-sector.test.js, renderer-spectator.test.js, renderer-derelict.test.js, renderer-dust.test.js, dreadnought-muzzle-fx.test.js, photon-torpedo.test.js, helm-hud-panels-pip.test.js, cosmic-backdrop.test.js, engineer-render-perf.test.js, frontend-assets.test.js.
- Full suite `npx vitest run`; only the known renderer-spectator "generates and caches deterministic RGBA DataTextures" failure may remain.
- Re-measure (orchestrator scratch script, seed 4242, ticks 600-3600). Targets: avg delta <= 18 KB (32.8), debrisChunks <= 4 KB (16.5), ships <= 6 KB (7.9), projectiles <= 2.2 KB (3.7), full <= 125 KB (160), encode <= 1.0 ms (2.19), getSnapshot <= 0.25 ms (0.18), step unchanged (1.83).
- Manual (user): DPR-2 browser / iPad, Helm PiPs line up with slots, main view fills the screen, tap-to-enlarge mirrors correct.


## Test results (2026-11-21, test runner)
- Full suite `npx vitest run`, run 1: 90/90 files, 1636/1636 tests passed. Run 2: identical (90/90, 1636/1636). No flakes. The known renderer-spectator "generates and caches deterministic RGBA DataTextures" failure did NOT reproduce (passes in both runs and in an isolated rerun, 85/85).
- tests/server/game-room.test.js x5: 126/126 passed each run, including T2 "delayed shot that misses and expires" (no failures, so no state analysis needed).
- measure.mjs (seed not verified by runner): avg full 115866 B, avg delta 15438 B (target <= 18 KB met); step 1.268 ms/tick; getSnapshot 0.287 ms; encode 0.575 ms. Note: getSnapshot 0.287 ms exceeds the 0.25 ms target; step 1.27 ms is within the 1.83 ms baseline. Full run 2 values differed slightly (avg delta 15996, step 1.235) so these are run-to-run noise.
- DELTA sector keys: [ debrisChunks 2902, munitionsDerelict 283, ionNebulae 164, time 12 ] (debrisChunks <= 4 KB target met).

## Review notes (final-reviewer, 2026-11-21)
Verdict: APPROVED. Low-severity items, all applied by the orchestrator: (1) AGENTS.md #67 wrongly said flak mount muzzle flashes respawn per frame (they are deduped by `_muzzleEventSeen`) - corrected; (2) stranded `serializeWormhole` JSDoc moved back above it; (3) PiP mirror crop now `Math.round(x * dpr)` (matches three's rounding at dpr 1.5); (7) null thruster entries stay null in the wire copy. Accepted as is: (4) 1 dp empTimer/charge and 3 dp cooldown rounding can open client-side gates < 50 ms / < 0.5 ms early (server re-validates); `getSnapshot` 0.28 ms vs 0.25 ms target is an accepted trade-off (net encode+snapshot saving > 1 ms per broadcast). snapshot-delta.test.js delta log after WI-1: avg delta 15054 B, avg full 135921 B (before WI-3). Out of scope: `public/js/cosmic-backdrop.js` changes and the AI-pacing / gunnery-lock change set in the tree belong to other sessions; untracked `Asuka.jpg`, `yamato.jpg`, `cur40.txt`, `imm40.txt` predate this work and must not be committed.
