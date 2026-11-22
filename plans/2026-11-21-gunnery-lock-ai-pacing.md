# PLAN - Gunnery lock memory & human-paced AI crew

Status: IMPLEMENTED by a separate Claude session working in the same tree (code in src/server/ai-crew.js, public/js/controls-weapons.js, AGENTS.md Gotcha #66, tests ai-human-pacing.test.js and target-lock-memory.test.js). This archive is the plan text as it was before the optimization audit overwrote PLAN.md, so its work-item statuses are stale. Previous plan archived to `plans/2026-11-21-target-box-pinning.md`.

## Goal & acceptance criteria
User request: "In the gunnery a target, once acquired, would usually unacquire for seemingly no reason. There didn't seem to be anything in the way. I also find it's too difficult for a human to react nearly as quickly as the game AI. Please decrease the Actions Per Second for the AI."

### Part A - Gunnery lock memory (client, `public/js/controls-weapons.js`)
Root cause (verified): occlusion is NOT the cause (headless sim of 5 AI matches: the enemy was never occluded from alpha). In `updateTargetingOverlay` (~line 3149) every tracked target that is not in the camera frustum this frame (or a rock pushed out of the `MAX_VISIBLE_ASTEROIDS = 12` closest cap) is DELETED from `trackedTargets` after `offscreenGrace >= 0.25` s unless it has an open box. The ship turning, the gunner panning, or zooming (FOV down to 12 deg) moves the target out of frame for a moment, and when it comes back it starts acquiring from zero (spinning pentagon) = "unacquired for no reason".

- A1. An **acquired** target (`tracked.acquired === true`) that is not visible this frame is KEPT in `trackedTargets` while it is still a sensor candidate (`candidateByKey.has(key)`), exactly like the existing open-box branch: refresh `pos, vel, distance, hp, maxHp, label` from the candidate and set `offscreenGrace = max(0.001, offscreenGrace + dt)`. When it is visible again it is drawn already locked (no spin, `acquireProgress` 1).
- A2. Rocks (`asteroid`, `fragment`) only keep this memory while `cand.distance <= rockDetectRange` (or a box is open / it is in active orders). Beyond that range an acquired rock with no box/order is deleted as today.
- A3. Not-yet-acquired targets keep today's 0.25 s drop (partial progress is not remembered).
- A4. Unchanged: targets that stop being candidates (destroyed, nebula, wormhole, hyperspace, cover > 2 s via `_applyOcclusionLoss`) are deleted at once, so loss and reacquisition behaviour from Gotcha #65 still holds. Off-screen entries stay excluded from drawing and hit-testing (`offscreenGrace > 0`). The rock cap still limits how many rock pentagons are DRAWN (an acquired rock outside the 12-closest cap is kept hidden, not drawn).
- A5. `clearTargetingOverlay()` still wipes everything.

### Part B - Human-paced AI crew (server, `src/server/ai-crew.js`)
Today `AIWeapons.update` and `AIEngineer.update` re-decide every 60 Hz tick: flak fires the tick a torpedo is within ~190 m, torpedoes / railgun release / target switches (enemy, shatter asteroid, derelict, blocking asteroid) happen within one tick, the engineer replaces all 3 boosts in one tick whenever the stance flips, and assigns drones the tick damage appears.

New exported constants (one place to tune):
```
AI_GUNNER_DECISION_INTERVAL_SEC   = 0.6   // gunner decides at most ~1.7 times per second
AI_ENGINEER_ACTION_INTERVAL_SEC   = 1.0   // engineer performs at most 1 discrete action per second
AI_ENGINEER_ACTION_URGENT_SEC     = 0.5   // while the reactor is not cooled (meltdown risk)
```
`AI_ENGINEER_REROUTE_INTERVAL_SEC` / `AI_ENGINEER_REROUTE_URGENT_SEC` stay exported; set them to the new action values (1.0 / 0.5) so existing imports keep working.

- B1. **Gunner decision ticks.** State `ship.aiWeaponsState ??= { decisionTimer: 0, plan: null }`. Each update: `decisionTimer -= dt`. The early-exit blocks (offline / destroyed / no target / not playing) still run EVERY tick and also reset `plan = null` (so the AI stops firing at once when the target is lost; this is not an action). When `decisionTimer <= 0` the full existing decision logic runs (first update decides immediately), then `decisionTimer = AI_GUNNER_DECISION_INTERVAL_SEC`, and the result is stored as `plan = { special: bool, aimAngle, aimPitch, targetDist, allowLaserRailgun, laser: bool (laser branch condition met), derelictWeapon }` (whatever is needed for sustain ticks).
- B2. **Sustain ticks** (`decisionTimer > 0`, plan present): no new discrete actions. Allowed:
  - aim: if `plan.special` reuse `plan.aimAngle/aimPitch` (asteroids / derelict are near-static) and keep `ship._aimAge = 0` on turret ships; otherwise recompute the enemy lead (same laser/railgun lead choice as the decision) so the aim keeps tracking, like a human's auto-tracked fire order. Write the aim into `turretAngle/turretPitch`, `weaponsInput.aimAngle/aimPitch`, `weaponsState` as today. Keep `ship.leadTarget = lead` and `ship.aiMainGunReady` updated every tick.
  - lasers: continue firing (cooldown / heat / power / range checks as today, range against the current distance for the enemy) ONLY if `plan.laser` was true at the last decision. Continuous fire is not an action (a human laser order also auto-fires).
  - railgun: an already started charge keeps charging; stop it if power drops or the plan no longer allows it (existing stop branch). Starting a charge and releasing the slug (incl. dreadnought main gun) happen ONLY on decision ticks.
  - torpedo launch and flak: ONLY on decision ticks.
- B3. **Flak** is checked only on decision ticks (it still uses `flakTriggerDist`). This is the intended weakening: a torpedo can now slip through between looks, like with a human.
- B4. **Engineer action budget.** `ship.aiEngineerState` gains `actionCooldown` (keep `rerouteCooldown` name or migrate, but one shared budget). `actionCooldown -= dt` each update. When `actionCooldown <= 0` the engineer performs AT MOST ONE discrete action this tick, in priority order, and then sets `actionCooldown = reactorCooled ? AI_ENGINEER_ACTION_INTERVAL_SEC : AI_ENGINEER_ACTION_URGENT_SEC`:
  1. reroute move (when not reactorCooled - meltdown first),
  2. one drone assignment (first unassigned damaged subsystem in the existing priority order),
  3. one boost change toward the desired set: if there is a boosted system not in the desired set, un-boost it (`grid.setSystemBoost(key, false)`), else boost the first desired system that is not boosted; re-solve power flow + `shields.updatePower` as today,
  4. reroute move (normal case, existing gate and `settledSignature` cache),
  5. capacitor discharge (existing condition).
  If no action is needed, the cooldown is NOT consumed (the next tick may act). Fruitless reroute searches keep using the `settledSignature` cache.
- B5. The helm AI is NOT changed (it is continuous stick control, already slew-limited with 2-4 s stance/side holds; the duel-convergence tests are sensitive to it).
- B6. Docs: update AGENTS.md Gotcha #44 cadence text and add a short Gotcha #66 "Human-paced AI crew" describing B1-B4 and the constants. Add a line to the AGENTS.md table.

### Common
- C1. Full `npx vitest run` green except the known pre-existing failure (renderer-spectator "generates and caches deterministic RGBA DataTextures"). Tests that pinned the old instant behaviour are updated to step enough simulated time, never weakened in what they check. No emojis.

## Decisions
- Defaults chosen by the orchestrator (user can tune the three constants): gunner ~1.7 decisions/s, engineer 1 action/s (2/s during meltdown).
- Helm left alone (see B5); offered to the user as a follow-up.
- Laser sustained fire is not throttled (parity with the human's auto-firing laser order).

## Research findings
- Occlusion sim (scratch script, seeds 1, 7, 42, 101, 2024, 120 s AI matches): 0 occluded samples of the enemy. The frustum/0.25 s drop in `updateTargetingOverlay` is the cause.

## Work items
- W1 (Part A, `public/js/controls-weapons.js` + new test `tests/client/target-lock-memory.test.js`): done (2026-11-21)
- W2 (Part B gunner B1-B3, `src/server/ai-crew.js` AIWeapons + tests): done (2026-11-21)
- W3 (Part B engineer B4, `src/server/ai-crew.js` AIEngineer + tests): done (2026-11-21)
- W4 (docs B6): done (AGENTS.md Gotcha #44 updated, Gotcha #66 + table row added)

## Test plan
- T1 (W1): acquired enemy leaves the frustum for 1.0 s and returns -> still `acquired`, `acquireProgress === 1`, not drawn / not hit-testable while away. Not-acquired target off-screen 0.3 s -> deleted. Acquired asteroid beyond rockDetectRange off-screen -> deleted. Acquired target that stops being a candidate (enemy in nebula) -> deleted at once.
- T2 (W2): enemy torpedo inside flak range right after a decision tick -> no flak until the next decision tick (<= 0.6 s), then flak fires. Torpedo launch / railgun release counts over 10 s of AI updates are spaced >= 0.6 s apart. Lasers keep firing on sustain ticks at cooldown rate. Enemy destroyed / sensors lost mid-plan -> firing stops the same tick.
- T3 (W3): stance flip needing 3 boost changes takes >= 2 s (one change per second). Two damaged subsystems -> second drone assigned >= 1 s after the first. Reactor not cooled -> reroute moves 0.5 s apart.
- T4: full suite.

## Test results
- Targeted: target-lock-memory 4/4, target-loss 14/14, target-box-pinning 14/14, gunnery-redesign 21/21, ai-human-pacing 9/9; tests/server + combat + systems 618/618 twice.
- Full `npx vitest run`: 84 files, 1592 tests, all passed (the previously known renderer-spectator failure did not occur). Two-AI duel convergence and dreadnought 4000-tick duel passed.
- Existing tests changed (simulated time added, assertions kept): ai-engineer-reroute T6 and T7, game-room 'AIEngineer: prioritizes damaged subsystems'.

## Review notes
- Orchestrator reviewed both diffs against A1-A5 and B1-B4: no issues. Known trade-offs: a target reacquired between gunner decision ticks waits up to 0.6 s; flak can miss a fast torpedo between looks (intended).
