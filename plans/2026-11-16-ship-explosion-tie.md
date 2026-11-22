# PLAN — Ship Explosion Damage, Tie Outcome & Delayed-Fire Resolution

Status: **COMPLETE** (2026-11-16). W1–W3 done; orchestrator reviewed server diff; full suite 700/701 (only the pre-existing Phase 19 dampening failure remains, unrelated).

## Goal & acceptance criteria
User request: "A ship exploding should cause damage to the other ship if it is close, or other things like asteroids as well. If an exploding ship causes the other ship to explode, or if the other ship explodes as well as the first ship through delayed fire, it should be considered a Tie."

1. Ship explosion blast damages the nearby enemy ship, asteroids, mines, debris, and the derelict. **Already implemented** (`applyShipExplosionBlast` in `src/combat/weapons.js`, `GameRoom.destroyShip` / `applyShipExplosionBlast` in `src/server/game-room.js`) and covered by the existing "Ship Explosion Blast & Mutual Destruction (Tie) Simulation" tests 1–5.
2. A chain explosion or same-tick double kill sets `winner = 'tie'`. **Already implemented and tested.**
3. **NEW:** Delayed fire must actually be able to land. After the 3s slow-mo kill-cam (only 0.6s of game time), if the destroyed ship still has live projectiles in flight, the match keeps simulating at **normal speed** until every one of them has hit or expired, capped at `DELAYED_FIRE_MAX_SEC = 6.0` game seconds. If the survivor dies during this window, the result is `winner = 'tie'`.
4. **NEW:** The replay keeps the first kill. The replay ring buffer grows after a kill so the first killing blow plus at least ~3s of pre-kill context survives a long resolution.
5. **NEW (client):** A tie shows a **"Tie"** outcome to both crews, not "Destroyed" or "Victorious", and the spectator view shows a tie. No text anywhere claims a victor on a tie.

## Decisions
- Delayed-fire window (user answer, 2026-11-16): **"Until shots resolve"**. After slow-mo, keep simulating at 1x until the dead ship's in-flight shots resolve, capped at 6s of game time, and grow the replay buffer so the first kill stays in the replay.
- UI label: use the word **"Tie"** (the user's term) in place of the current "Draw" / "COMBAT DRAW" wording.
- During the resolution window the survivor stays fully controllable (`state === 'playing'`). Hazard or meltdown deaths during the window also count as a Tie, consistent with existing test 5.

## Work items

### W1 — Server: delayed-fire resolution window (`src/server/game-room.js`) — status: done
- Export `DELAYED_FIRE_MAX_SEC = 6.0` next to `REPLAY_MAX_FRAMES`.
- Add `this.delayedFireActive = false` and `this.delayedFireElapsed = 0` to the constructor and to every match reset (the reset block in `startMatch()` that sets `slowMoTimer = 0.0`).
- Add `hasPendingDelayedFire()`. It returns true only when exactly one ship is destroyed, `this.winner !== 'tie'`, and `this.projectiles` contains at least one `p` with `!p.destroyed && (p.lifetime ?? 1) > 0 && p.shooterId === <destroyedShip>.id` and `p.type` in `laser | railgun | torpedo`.
- In `step()`, in the slow-mo branch where `slowMoTimer` reaches 0: if `hasPendingDelayedFire()`, set `delayedFireActive = true`, `delayedFireElapsed = 0`, `slowMoActive = false`, and do **not** switch to `'gameover'`. Otherwise keep the existing behaviour.
- In `step()`, when `slowMoTimer <= 0 && delayedFireActive`: `simDt = dt` and `delayedFireElapsed += simDt`.
- At the end of `step()`, after the final killing-blow sweep and **before** the `if (wasPlaying)` replay record/startReplay block, add this check: `if (this.delayedFireActive && this.slowMoTimer <= 0 && (!this.hasPendingDelayedFire() || this.delayedFireElapsed >= DELAYED_FIRE_MAX_SEC))`. When it passes, set `state = 'gameover'` and `delayedFireActive = false`, then clear both ships' active inputs. The existing block then records the frame and calls `startReplay()` on the same tick.
- If the survivor dies during the window, `destroyShip` already sets `slowMoTimer = 3.0` and `winner = 'tie'`. Make sure the slow-mo branch takes priority, set `delayedFireActive = false` inside `destroyShip`, and confirm that the second slow-mo expiry then goes to `'gameover'` (a tie has no pending delayed fire).
- Expose `delayedFireActive: Boolean(this.delayedFireActive)` in `getSnapshot()` next to `slowMoActive`.

### W2 — Server: replay buffer keeps the first kill (`src/server/game-room.js`) — status: done
- Export `REPLAY_DELAYED_FIRE_EXTRA_FRAMES = Math.ceil(DELAYED_FIRE_MAX_SEC * REPLAY_FPS) + 90` (resolution window plus a second 3s slow-mo).
- In `recordReplayFrame`, the cap is `REPLAY_MAX_FRAMES` normally. Once either ship is destroyed during the match, the cap becomes `REPLAY_MAX_FRAMES + REPLAY_DELAYED_FIRE_EXTRA_FRAMES`, which leaves at least ~90 frames of pre-kill context in the worst case.

### W3 — Client tie display (`public/js/main.js`, `public/js/spectator.js`) — status: done
- `main.js` `updateBattleOutcomeOverlay`: when `snapshot.winner === 'tie'` **or** `!snapshot.winner`, use the existing `outcome-draw` branch with title `'Tie'` and subtitle `'MUTUAL DESTRUCTION — NO COMBAT SURVIVORS'`. Only `'alpha'` and `'omega'` take the victorious/destroyed branch.
- `main.js` pre-game/post-game banner (`MATCH COMPLETE — ${winnerName} VICTORY`): on a tie, show `MATCH COMPLETE — TIE`.
- `spectator.js` status label: on a tie, `'MATCH CONCLUDED — TIE'`. Victor overlay: title `'TIE'` (not `'VICTOR: COMBAT DRAW'`), subtitle `'MUTUAL DESTRUCTION — NO SURVIVORS'`, and neither the `victor-alpha` nor the `victor-omega` class.
- No emojis anywhere (project rule).

## Test plan
Add tests to `tests/server/game-room.test.js` inside the existing "Ship Explosion Blast & Mutual Destruction (Tie) Simulation" describe block, using made-up positions:
- T1. **Delayed torpedo lands after slow-mo → Tie.** Alpha and omega are 1200m apart, so the blast misses. An alpha torpedo is in flight about 400m from omega, heading at it at 150 m/s, with omega at 10 HP and no shields. After `destroyShip(alpha)`, step until slow-mo ends. Expect `state === 'playing'` and `delayedFireActive === true`. Keep stepping: omega is destroyed, `winner === 'tie'`, and the match reaches `'gameover'`.
- T2. **Delayed shot misses or expires → winner stands.** An alpha projectile flies away from omega. After slow-mo plus resolution, `state === 'gameover'` and `winner === 'omega'`. Resolution ends as soon as the projectile expires, before 6s.
- T3. **No pending fire → unchanged behaviour.** With no alpha projectiles, the match goes to `'gameover'` on the same tick slow-mo expires, and `delayedFireActive` is never true.
- T4. **Cap.** An alpha projectile with a very long lifetime that never hits ends resolution at `DELAYED_FIRE_MAX_SEC` (±1 tick) with `winner === 'omega'`.
- T5. **Survivor's own projectiles don't extend.** Only omega projectiles are in flight after alpha dies, so there is no resolution window.
- T6. **Replay keeps first kill.** After a T1-style match, `replayFrames` includes the frame with alpha's `killing_blow` event and omega's `killing_blow` event.
- T7. **Reset.** `restartMatch()` clears `delayedFireActive` and `delayedFireElapsed`.
- Client tests in `tests/client/frontend-assets.test.js` (follow the existing headless/DOM-mock patterns there): `updateBattleOutcomeOverlay` with `winner: 'tie'` shows "Tie" and `outcome-draw` for both `team: 'alpha'` and `team: 'omega'`; spectator victor overlay and status label show a tie and no victor class.
- Full suite: `npm test`. Known pre-existing failure, not part of this task: "Phase 19 edge dampening field" (`tests/server/game-room.test.js`, vel.y 90.54 vs 90 ± 0.5), likely caused by the uncommitted `gravity.js` change.

## Test results
Run 2026-11-16 with `npx vitest run`: 18 files, 700 passed, 1 failed (701 tests).
- Delayed-Fire Resolution Window & Replay Retention (T1–T7): all 7 PASS.
- Ship Explosion Blast & Mutual Destruction (Tie) Simulation (tests 1–5): all 5 PASS.
- tests/client/frontend-assets.test.js: all 100 PASS, including the tie checks (`winner: 'tie'` shows "Tie"/"MATCH COMPLETE — TIE"/"MATCH CONCLUDED — TIE", no victor class).
- Phase 20 texture-cache identity check (tests/client/renderer-spectator.test.js): PASS (77/77 in file).
- FAIL (pre-existing, unrelated to delayed-fire/tie/explosion/outcome): tests/server/game-room.test.js > "Phase 19: Edge Dampening Field ... applies edge dampening field ..." — `AssertionError: expected 90.53721278099691 to be close to 90, received difference is 0.53721278099691, but expected 0.5` (game-room.test.js:2910). Re-run of that file alone: same failure (deterministic, 120 passed / 1 failed).

## Review notes
_(pending)_
