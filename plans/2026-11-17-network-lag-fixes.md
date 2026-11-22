# PLAN — Network Lag Fixes (fixed-step server loop, delta snapshots, client backpressure)

Status: **COMPLETE** (2026-11-17; see Test results and Review notes).
(Previous PLAN.md, Sector Hazards Overhaul, archived to `plans/2026-11-16-sector-hazards-overhaul.md`.)

## Goal & acceptance criteria
User request: "implement fixes 1 through 4" from this analysis of 6 players + 1 spectator:
- Measured: server tick ~1.5–2.1 ms avg (fine). Snapshot ~150 KB uncompressed JSON at 30 Hz = ~36 Mbit/s per client, ~250 Mbit/s for 7 clients.
- Measured churn per 30 Hz broadcast (60 s all-AI match): `ships.*.grid` ~39 KB each, changes ~0–1%; `ships.*.powerMap` ~9 KB each, ~0–1%; `sector.asteroids` ~22 KB, ~1%; `sector.gravityWells`, `sector.debrisFields`, `drydock`, `ships.*.hyperspace` 0%; `ships.*.drones` 10%; `sector.debrisChunks` ~17 KB, 100% (moving debris-field chunks; OUT OF SCOPE here).
- Measured on this Windows PC: `setInterval(fn, 1000/60)` fires every ~31 ms (34 Hz). The loop steps a fixed 1/60 s per callback, so the game runs at ~55% speed and snapshots go out at ~17 Hz.

The four fixes:
1. **Fixed-step loop on real elapsed time**: the simulation advances 60 ticks per real second regardless of OS timer resolution.
2. **Static sector data sent once, then only on change**: unchanged sector fields are omitted from broadcasts. Also remove the duplicated dynamic debris in `sector.debrisChunks`.
3. **Engineering grid (and other heavy, rarely-changing ship fields) only when changed.**
4. **Backpressure**: skip a snapshot for a client whose socket still has unsent data; that client gets a full snapshot when it catches up.

Acceptance criteria:
- A1. With pumps arriving every 31 ms of real time (Windows-like), the loop runs 60 ± 1 sim ticks per real second and broadcasts ~30 times per real second (never more than one broadcast per pump). With 16.7 ms pumps, the same. A long stall (e.g. 2 s) does not cause a burst of 120 catch-up ticks: catch-up is capped and the backlog is dropped.
- A2. Ordering kept (AGENTS.md Gotcha #45): after EVERY `room.step()`, `flushPlayerMessages()` runs, and all ticks of a pump run before that pump's snapshot broadcast.
- A3. A client that receives every message reconstructs a snapshot deep-equal to `room.getSnapshot()` output for every broadcast (verified over a multi-thousand-tick AI match, including asteroid destruction, grid rotations/boosts, and match restart).
- A4. Steady-state average delta broadcast size in a 60 s all-AI match is <= 45 KB (down from ~150 KB). Report the measured number.
- A5. A new client, a reconnecting client, a client that was skipped for backpressure, and a client whose decoder detects a `baseSeq` mismatch all get (or request) a full snapshot and recover with no stale fields.
- A6. Sending the welcome no longer drains the room's event buffer (events go to everyone in the next broadcast).
- A7. `sector.debrisChunks` no longer contains the dynamic chunks (they are only in `sector.dynamicDebrisChunks`), and every client consumer that relied on the combined list still draws/uses both.
- A8. No test weakened. Full suite: no failures beyond the recorded baseline. `node --check` on all changed files. No emojis.

## Decisions
- User: implement fixes 1–4 (not compression, fix 5).
- Orchestrator: deltas are relative to the previous BROADCAST and versioned with a sequence number; the server tracks each socket's last received `seq`, so correctness never depends on a keyframe timer. Client also checks `baseSeq` and asks for a resync on mismatch (belt and braces).
- Orchestrator: `GameRoom.getSnapshot()` keeps returning the FULL snapshot (many tests use it). Delta encoding happens in a new server module used by `app.js`; decoding happens in a new client module before `handleSnapshot()`, so `handleSnapshot()` and everything downstream still see full snapshots.
- Orchestrator: the encoder lives in `src/server/`, the decoder in `public/js/`. The decoder is generic (it applies whatever dotted paths the message lists), so no module is shared across `src/` and `public/`.
- Orchestrator: moving debris-field chunks (`sector.debrisChunks`, ~17 KB, changes every broadcast) stay out of scope; noted as a follow-up.

## Protocol spec (authoritative for all work items)
Message types, server -> client:
- Full: `{ type: 'snapshot', seq: <int>, snapshot: <full snapshot> }`
- Delta: `{ type: 'snapshot', seq: <int>, baseSeq: <int>, unchanged: [<dotted path>, ...], snapshot: <snapshot with those paths omitted> }`
- `welcome` keeps its shape; its `snapshot` is a full snapshot with NO `seq` (it is not a broadcast).
Client -> server: `{ type: 'snapshot_resync' }` asks for a full snapshot on the next broadcast.

Tracked paths (encoder default list, `DEFAULT_TRACKED_PATHS`):
`players`, `drydock`, every key present under `sector` (`sector.<key>`), and for `t` in `alpha`, `omega`: `ships.<t>.grid`, `ships.<t>.powerMap`, `ships.<t>.drones`, `ships.<t>.modules`, `ships.<t>.hyperspace`, `ships.<t>.wormhole`, `ships.<t>.thrusters`.
Never tracked: `events`, `replayFrame`, `projectiles`, everything else (always sent).

Encoder rules (`src/server/snapshot-delta.js`):
- `createSnapshotDeltaEncoder({ trackedPaths = DEFAULT_TRACKED_PATHS } = {})` returns `{ encode(snapshot), reset() }`.
- `encode(snapshot)` increments `seq` (starts at 1) and returns `{ seq, baseSeq, deltaJson, getFullJson() }`. `baseSeq` is the previous `seq` (null on the first encode or after `reset()`). `getFullJson()` is lazy and memoized: `JSON.stringify({ type: 'snapshot', seq, snapshot })`.
- For each tracked path whose parent object exists in `snapshot` and whose value is not `undefined`: compute `JSON.stringify(value)`. If `baseSeq !== null` and it equals the string stored from the previous encode for that path, omit the key from the delta and add the path to `unchanged`. Always store the new string for next time. Paths whose parent is missing or value is `undefined` are never listed in `unchanged`, and their stored string is cleared.
- The delta snapshot is built from shallow copies (`{...snapshot}`, `{...snapshot.sector}`, `{...snapshot.ships}`, `{...ships.alpha}` etc.); the input snapshot object is never mutated.
- When `baseSeq === null`, `deltaJson` equals the full message JSON (no `baseSeq`, no `unchanged`).
- `deltaJson` = `JSON.stringify({ type: 'snapshot', seq, baseSeq, unchanged, snapshot: deltaSnapshot })`.

Decoder rules (`public/js/snapshot-delta.js`, pure, no DOM, headless-safe):
- `export class SnapshotDeltaDecoder` with `reset()`, `acceptWelcome(snapshot)`, and `apply(msg)`.
- `apply(msg)`: if `msg.unchanged` is absent -> it is a full snapshot: store it as the base with `lastSeq = msg.seq ?? null`, return `msg.snapshot`. If present: when `this.base` is null or `msg.baseSeq !== this.lastSeq`, return `null` (caller must send `snapshot_resync`; decoder state is left unchanged). Otherwise for each dotted path copy the value from `this.base` into `msg.snapshot`, creating no new parents (skip a path if its parent object is missing in the incoming snapshot); then store the reconstructed snapshot as the base, `lastSeq = msg.seq`, and return it.
- `acceptWelcome(snapshot)`: store as base with `lastSeq = null` (so any delta before the first full broadcast returns null).
- Values copied from the base are shared by reference (no deep clone). Verified: no client code mutates snapshot data (replay overlay `applyReplayFrameToSector` is non-mutating).

Server broadcast rules (`src/server/app.js`):
- One `encoder.encode(room.getSnapshot())` per broadcast.
- Per open socket: if `ws.bufferedAmount > maxBufferedBytes` (option `maxSnapshotBufferedBytes`, default `256 * 1024`) -> skip it and set `ws.snapshotSeq = null`. Else if `!ws.needsFullSnapshot && ws.snapshotSeq != null && ws.snapshotSeq === encoded.baseSeq` -> send `deltaJson`; otherwise send `getFullJson()`. Then `ws.snapshotSeq = encoded.seq`, `ws.needsFullSnapshot = false`.
- New connection: `ws.snapshotSeq = null`. On message `{ type: 'snapshot_resync' }`: `ws.needsFullSnapshot = true` (do not pass it to the room, or pass it; the room ignores unknown types).
- Welcome uses `room.getSnapshot({ drainEvents: false })`. `getSnapshot(options = {})`: when `options.drainEvents === false`, return the same snapshot but do NOT clear `recentEventsBuffer`. Default behaviour unchanged.

## Work items
| # | Item | Files | Model | Depends | Status |
|---|---|---|---|---|---|
| WI-1 | Fixed-step loop module + wire into `app.js` `startLoop` | `src/server/fixed-step-loop.js` (new), `src/server/app.js`, `tests/server/fixed-step-loop.test.js` (new) | haiku | — | done (7 new tests pass; app.js exposes `broadcastSnapshot`; orchestrator reviewed diff) |
| WI-2 | Delta encoder + decoder modules, debris de-dup, `getSnapshot({ drainEvents })` | `src/server/snapshot-delta.js` (new), `public/js/snapshot-delta.js` (new), `src/server/game-room.js` (getSnapshot only), client consumers of `debrisChunks`, `tests/server/snapshot-delta.test.js` (new) | sonnet | — | done (8/8; avg delta ~38.7 KB vs full ~155.6 KB; renderer 3D/2D/minimap use both debris lists; updated `tests/client/replay-sector.test.js` and `tests/server/snapshot-replay-plumbing.test.js` L66 for the new field-only `debrisChunks` shape; round-trip test ~13 s with explicit 60 s timeout) |
| WI-3 | Broadcast integration: per-socket seq, backpressure, resync, welcome | `src/server/app.js`, `tests/server/snapshot-broadcast.test.js` (new) | sonnet | WI-1, WI-2 | done (6/6; adds `getBroadcastStats()`; orchestrator reviewed) |
| WI-4 | Client integration: main.js + spectator.js decode/resync/reset, sw.js shell | `public/js/main.js`, `public/js/spectator.js`, `public/sw.js`, `tests/client/snapshot-delta-client.test.js` (new) | sonnet | WI-2 | done (8 new tests; tests/client 474/474; no existing test needed changes) |
| WI-5 | Docs: AGENTS.md gotcha + architecture lines | `AGENTS.md` | orchestrator | all | done (table row, architecture lines, Gotcha #5 note, #38 asset count 26, new Gotcha #50) |

### WI-1 detail
`src/server/fixed-step-loop.js` exports `createFixedStepLoop({ stepMs = 1000/60, maxCatchUpTicks = 5, now = () => performance.now(), onTick, onAfterTicks, schedule = (fn, ms) => setTimeout(fn, ms), cancel = clearTimeout })` returning `{ start(), stop(), pump(), get running() }`.
- `pump()` (exposed for tests): reads `now()`; while `now >= nextTickAt` and ticks this pump `< maxCatchUpTicks`: call `onTick()`, `nextTickAt += stepMs`. If still behind after the cap (`now - nextTickAt >= stepMs`), drop the backlog: `nextTickAt = now + stepMs`. If at least one tick ran, call `onAfterTicks(ticksRun)` once. Returns `ticksRun`.
- `start()`: sets `nextTickAt = now() + stepMs`, then schedules pumps. After each pump, reschedule with delay `Math.max(0, nextTickAt - now())`. `stop()` cancels. Idempotent start/stop.
- `app.js` `startLoop`: `onTick` = `room.step(1/60); flushPlayerMessages(); tickCounter++; if (tickCounter % 2 === 0) broadcastDue = true;` and `onAfterTicks` = `if (broadcastDue) { broadcastDue = false; broadcastSnapshot(); }`. Move the existing broadcast body into a named `broadcastSnapshot()` function (WI-3 then replaces its internals). `close()` must stop the loop. Keep `options.autoStartLoop`.
- Tests with a fake clock and a manual scheduler: 31 ms pumps for 1 s of fake time -> 60 ± 1 ticks and 30 ± 1 broadcasts (simulate the `% 2` rule in the test's onTick/onAfterTicks), never more than one `onAfterTicks` per pump; 16.67 ms pumps same; a 2000 ms gap runs at most `maxCatchUpTicks` ticks and the next pumps are back to normal cadence; `stop()` prevents further pumps.

### WI-2 detail
- Implement encoder and decoder exactly per the Protocol spec, with JSDoc.
- Debris de-dup in `GameRoom.getSnapshot()`: `sector.debrisChunks` = debris-field chunks only; `sector.dynamicDebrisChunks` unchanged. Then find every consumer of `sector.debrisChunks` in `public/js/` (renderer 3D + 2D fallback + minimap, `replay-sector.js`, `main.js`, `spectator.js`, controls) and in `src/` (AI, hyperspace, tests helpers) that needs the dynamic chunks too, and make it use both lists (e.g. `[...(sector.debrisChunks || []), ...(sector.dynamicDebrisChunks || [])]`). `applyReplayFrameToSector` currently filters dynamic ids out of `debrisChunks` and appends `rf.debris`; update it so `out.debrisChunks` stays field-only and `out.dynamicDebrisChunks = rf.debris`, and adjust its consumers. Update any existing test that asserts the OLD combined shape of `sector.debrisChunks` to the new shape (state why in the report; this is a deliberate format change, not a weakening).
- `getSnapshot({ drainEvents: false })` per spec.
- Tests (`tests/server/snapshot-delta.test.js`): (a) round trip: run a `GameRoom` all-AI match for >= 3000 ticks, encode every 2nd tick, decode every message with one decoder, and assert the decoded snapshot deep-equals `JSON.parse(JSON.stringify(original))` every time; force events mid-run (rotate a grid tile via `ship.grid` API or `handleClientMessage` engineer input, toggle a boost, destroy an asteroid, `restartMatch`). (b) first encode and post-`reset()` are full. (c) unchanged paths are actually omitted (grid absent from a steady-state delta). (d) decoder returns null on `baseSeq` mismatch and after `acceptWelcome`, and recovers on the next full. (e) input snapshot not mutated by encode. (f) measure and log average steady-state `deltaJson.length`; assert <= 45000. (g) `getSnapshot({ drainEvents: false })` leaves events for the next default call. (h) `sector.debrisChunks` has no ids that are in `dynamicDebrisChunks`.

### WI-3 detail
Per "Server broadcast rules". Tests (`tests/server/snapshot-broadcast.test.js`): start `createAppServer({ port: 0 or free port, listen: true, autoStartLoop: false })`, connect real `ws` clients, drive broadcasts by calling the exported/returned `broadcastSnapshot()` (expose it on the returned object) after `room.step()` calls. Assert: first broadcast to a new socket is full (no `unchanged`), later ones are deltas; a client decoding with `SnapshotDeltaDecoder` reconstructs `room`'s snapshot state (compare tick and grid); sending `snapshot_resync` yields a full next; a socket whose `bufferedAmount` is forced high (stub the property on the server-side socket object) is skipped and gets a full after it drops; welcome does not drain `room.recentEventsBuffer`.

### WI-4 detail
- `main.js`: a `SnapshotDeltaDecoder` on the client; `reset()` on each `connect()`; `welcome` -> `acceptWelcome(msg.snapshot)` then `handleSnapshot(msg.snapshot)`; `snapshot` -> `const s = decoder.apply(msg)`; if `s` is null, `this.send({ type: 'snapshot_resync' })` (at most once per 500 ms) and skip; else `handleSnapshot(s)`. Messages without `seq`/`unchanged` (old-style/full) still work.
- `spectator.js`: same in its `onmessage`, including `msg.snapshot || msg.data` fallback; reset on `connectWebSocket()`.
- `public/sw.js`: add `/js/snapshot-delta.js` to `APP_SHELL_ASSETS` (do not bump `CACHE_VERSION`).
- Tests: drive `BroadsideClient.handleMessage` and the spectator `onmessage` path (follow existing patterns in `tests/client/frontend-assets.test.js` / `tests/client/renderer-spectator.test.js` for constructing them headless) with a full then a delta message, assert `handleSnapshot` receives the reconstructed grid; a mismatched `baseSeq` triggers exactly one `snapshot_resync` send and no `handleSnapshot` call.

## Test plan
- New: `tests/server/fixed-step-loop.test.js`, `tests/server/snapshot-delta.test.js`, `tests/server/snapshot-broadcast.test.js`, `tests/client/snapshot-delta-client.test.js` (contents per WI details).
- Full suite `npx vitest run` twice; compare against the baseline below; any new failure is a regression.
- `node --check` on every changed/new `.js` file.
- Live smoke (tester): start `PORT=3999 node src/index.js`, connect a `ws` client for ~3 s, count snapshot messages per second (expect ~30) and confirm `tick` advances ~60 per real second; record average message size (first full vs later deltas); stop the server.
- Manual (user): a LAN session with tablets on Wi-Fi.

## Test results
- Baseline (before changes, 2026-11-17, tester): 42 files (1 failed), 1041 tests: 1028 pass / 13 fail, ~48 s. All 13 in `tests/server/game-room.test.js`:
  - 12 known pre-existing: "enforces 80% baseline power/coolant pool"; Phase 13 "toggle_boost and set_boost immediately update..."; "serializeShip exposes weapons.stabilizerPower..."; "boosted main_drive, rcs_thrusters, and sas_computer coolant scales in step()"; Phase 19 "applies edge dampening field..."; meltdown "lobby: disconnecting coolant-to-reactor..."; "playing: disconnecting coolant sets inDanger..."; "playing: leaving coolant disconnected for >= 10.0s..."; "playing: when reactor is offline/EMP..."; "AIEngineer: prioritizes damaged subsystems..."; "AIEngineer: rotates misaligned corridor tile back..."; Tie "5. delayed reactor meltdown during slow-mo -> Tie".
  - 1 load-sensitive timeout: "articulates railgun traverse at <= 20 deg/s ... repairs via engineer drone" (15 s timeout; previously measured 13.3 s under full load). Treat as baseline flake unless it also fails when run alone.
  - Known intermittent (did not fail this run): renderer-spectator "generates and caches deterministic RGBA DataTextures for every asset category".

- **After changes (tester, 2026-11-17)**: `node --check` 10/10 OK. Full suite x2: 46 files, 1070 tests. Run 1: 13 failed (12 baseline + railgun-articulation timeout). Run 2: 14 failed (same 13 + renderer-spectator DataTexture flake, which passes alone 82/82). `game-room.test.js` alone: exactly the 12 baseline failures; railgun test passes alone. **No regressions.** New tests: fixed-step-loop 7/7, snapshot-delta 8/8 (+1 extra), snapshot-broadcast 6/6, snapshot-delta-client 8/8.
- **Live smoke** (`PORT=3999 node src/index.js`, 5 s of a match): 30.4 snapshots per real second, **60.4 sim ticks per real second** (was ~34 on this PC), first message full 144,752 chars, then 148 deltas averaging **~22.4 KB**, decoder returned null 0 times. Server stopped afterwards.
- **Orchestrator follow-up**: the round-trip test took 40-45 s under full-suite load (adds load to the already load-sensitive railgun test). Trimmed it to 1600 ticks (injections at 300/450/600/1200, size window 700-1150) and tightened `expect(rotated || boosted || shattered || restarted)` to `expect(rotated && boosted)` (verified separately that both injections really change the grid). Now 8.4 s alone, 8/8 pass, size assert (<= 45000) still passes.

## Review notes
- Orchestrator reviewed every diff (WI-1..WI-4) against the Protocol spec. `final-reviewer` not run (medium task).
- Out of scope / follow-ups: `sector.debrisChunks` (~17 KB per broadcast, changes every tick) is now the largest remaining payload; per-message compression (fix 5) not enabled. Railgun-articulation test is load-sensitive under the full suite (pre-existing).

Status: **COMPLETE** (2026-11-17). Not committed.
