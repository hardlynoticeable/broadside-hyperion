# PLAN — Station Takeover Consent (no two players at one station)

Status: **COMPLETE** (2026-11-16). W1-W4 done; takeover tests 25/25; full suite 798/810 with only the 12 pre-existing `tests/server/game-room.test.js` failures. Manual LAN playtest left to the user.

(The previous PLAN.md, Helm panel-less HUDs + tap-to-enlarge PiPs, was archived to `plans/2026-11-16-helm-panelless-huds-pip.md`.)

## Goal & acceptance criteria
User request: "It appears as if the game allows two people to take over the same station at the same time. Could you check this? If a player attempts to take over a station which another player is already using, the player currently at that station should get a prompt asking them to accept. If the player attempting to switch is at another station, then they will switch. If the player attempting to take over isn't at another station (i.e. they are in the drydock/lobby), then when they take the station, the other player will appear in the drydock."

### Root cause (verified by orchestrator)
- Server `GameRoom.joinStation()` (`src/server/game-room.js` ~L415) silently sets the previous occupant's `station = null`. Nothing tells that player's client, so their console stays visible and live-looking (the server rejects their inputs). Both players look seated.
- Client `BroadsideClient` (`public/js/main.js` ~L1513) starts with `this.station = 'helm'` locally while the server has `station: null`, and never reconciles its seat with `snapshot.players`. "GO TO STATION" puts a fresh client into a Helm console it does not hold.

### Acceptance criteria
1. A client request for a **free** station (no non-spectator human on that team+station) seats the requester at once, as today.
2. A client request for a station **held by another human** does NOT seat the requester. The occupant gets a prompt naming the requester and station, with ACCEPT / DECLINE and a countdown. The requester sees "Waiting for NAME to accept..." with a CANCEL button.
3. On ACCEPT:
   - requester **seated** (server `station` non-null) at accept time -> **swap**: the occupant moves to the requester's current team+station, the requester takes the target.
   - requester **unseated** (server `station === null`, i.e. drydock) -> occupant becomes unseated (`station = null`) and their client opens the drydock overlay; requester takes the target.
   - Both clients show a short notice of what happened.
4. On DECLINE, expiry (15 s, no answer), or cancel, nobody moves and the requester is told why.
5. A client's displayed/active console always matches its server seat: if the server says it is unseated, its station controllers are inactive and the drydock overlay is shown; if the server moves it, its console switches.
6. Existing tests keep passing (no test weakened). `joinStation()` stays as the forced-assignment primitive (test `handles bridge station assignment and instant hot-swapping` expects it to displace silently).
7. No emojis (project rule). Headless Vitest still works.

## Decisions (orchestrator defaults; user can override)
- Prompt timeout: **15 s**, then treated as declined ("NAME did not respond").
- "At another station" means the server seat, not whether the drydock overlay is open. A seated player who has merely opened the drydock overlay counts as seated, so accepting causes a swap.
- Cross-team swaps are literal: if Omega Weapons requests Alpha Helm and Alpha's pilot accepts, the pilot moves to Omega Weapons.
- One pending request per target seat; a second requester for the same seat is told "another request is pending". One outgoing request per requester; a new request cancels their old one.
- If the occupant leaves the seat on their own, or either party disconnects / becomes a spectator, the pending request is cancelled and both sides are told.
- Requests are allowed in every match state (lobby, playing, gameover), the same as station switching today.
- Client station changes driven by UI (slot buttons, header station tabs, GO TO STATION) become **server-confirmed** (no optimistic switch) once the client has a `playerId`. Without a `playerId` (headless tests, not yet connected) the old local behaviour is kept.
- An unseated client (confirmed by a snapshot that lists it with `station: null`) keeps the drydock open: `closeLobby()` is a no-op for it, except when forced by the replay start (`updateReplayBanner`). "GO TO STATION" while unseated requests the client's current local `team`/`station`.
- The prompt and request banner are non-modal DOM elements above the lobby overlay (z-index above 250), never take keyboard focus, and blur their buttons after click so flight keys keep working.

## Protocol
Client -> server:
- `join_station { team, station, name? }` and `switch_station { team?, station, name? }`: now both go through `requestStation()`.
- `station_takeover_response { requestId, accept: boolean }` (occupant only).
- `station_takeover_cancel { requestId? }` (requester only; without id cancels the requester's pending request).

Server -> one client (queued per player, see W1):
- `station_assigned { team, station }`: requester was seated (free seat, or after accept). Sent also to a swapped/unseated occupant with `station` = new value (or `null`) plus `byName` and `reason: 'swapped' | 'displaced'`.
- `takeover_request { requestId, requesterName, team, station, ifAccepted: { team, station } | null, expiresInMs }` to the occupant. `ifAccepted: null` means "you go to the drydock".
- `takeover_pending { requestId, occupantName, team, station, expiresInMs }` to the requester.
- `takeover_result { requestId, result: 'accepted' | 'declined' | 'expired' | 'cancelled' | 'busy', reason?, team, station }` to the requester, and also to the occupant (so it dismisses its prompt) for every result except `busy`.

## Work items

### W1 — Server: takeover requests (`src/server/game-room.js`, `src/server/app.js`) — status: done
- Keep `joinStation(playerId, team, station)` unchanged in behaviour (forced seat, displaces silently). At its end, cancel any pending requests that are no longer valid (see below).
- Add `this.stationRequests = new Map()` (requestId -> `{ id, requesterId, occupantId, team, station, expiresAt }`), `this.playerOutbox = []` (`{ playerId, msg }`), `this.now = options.now || (() => Date.now())`, `this.STATION_REQUEST_TIMEOUT_MS = 15000` (export a const `STATION_REQUEST_TIMEOUT_MS = 15000`).
- `queuePlayerMessage(playerId, msg)` pushes to the outbox; `drainPlayerMessages()` returns and clears it.
- `findStationOccupant(team, station, exceptId)` -> the non-spectator human on that seat or null.
- `requestStation(playerId, team, station, name?)` -> status string `'seated' | 'noop' | 'pending' | 'busy' | 'rejected'`:
  - invalid player / station not in `helm|weapons|engineer` / team not `alpha|omega` -> `'rejected'`.
  - Cancel the requester's own existing outgoing request first (notify occupant with `takeover_result cancelled`).
  - Already at that team+station -> `'noop'`.
  - Free seat -> `joinStation(...)`, queue `station_assigned` to requester -> `'seated'`.
  - Occupied, and a pending request already targets that seat -> queue `takeover_result busy` to requester -> `'busy'`.
  - Occupied -> create request, queue `takeover_request` (with `ifAccepted` = requester's current seat or null) to occupant and `takeover_pending` to requester -> `'pending'`.
- `respondToStationRequest(playerId, requestId, accept)`: only the request's occupant may answer; re-validate (occupant still on that seat, requester still in `this.players` and not a spectator) else cancel. On accept: read requester's CURRENT seat; set occupant to that seat (swap) or `null` (drydock); set requester to the target; `isSpectator = false` for both as appropriate; `cleanUpVacatedStations()`; queue `station_assigned` to both (occupant with `byName`, `reason`), and `takeover_result accepted` to both. On decline: `takeover_result declined` to both. Returns boolean.
- `cancelStationRequest(playerId, requestId?)`: requester cancels; notify both.
- `expireStationRequests(now = this.now())`: expire past `expiresAt` -> `takeover_result expired` to both. Call it at the very TOP of `step()` (before the lobby early return, since `step()` returns early outside playing/gameover).
- `pruneStationRequests()`: cancel requests whose requester or occupant has left `this.players`, become spectator, or whose occupant no longer holds the seat (notify the remaining party/parties with `takeover_result cancelled` + reason). Call it from `removePlayer`, `registerSpectator`, and the end of `joinStation`.
- `handleClientMessage`: `join_station` and `switch_station` call `requestStation` (keep `name` update and the `msg.team || player.team || 'alpha'` default for `switch_station`); return `true` for `seated|noop|pending`, else `false`. Add cases `station_takeover_response` and `station_takeover_cancel`.
- `src/server/app.js`: after every `room.handleClientMessage(...)` and after every `room.step(...)` in the loop, flush `room.drainPlayerMessages()` to the matching `ws` (map `playerId -> ws`, maintained on connect/close). Flushing after step must happen BEFORE the snapshot broadcast in that tick so order is consistent.

### W2 — Client: seat reconciliation + prompt UI (`public/js/main.js`, `public/index.html`, `public/css/style.css`) — status: done
- DOM (`index.html`, outside `#lobby-overlay`, so visible in every mode):
  - `#takeover-prompt` (hidden by default; `role="alertdialog"`, `aria-live="assertive"`): `#takeover-prompt-text`, `#takeover-prompt-countdown`, buttons `#btn-takeover-accept` (ACCEPT) and `#btn-takeover-decline` (DECLINE).
  - `#station-request-banner` (hidden by default; `aria-live="polite"`): `#station-request-text` and `#btn-station-request-cancel` (CANCEL, only shown while a request is pending).
- CSS: both top-centre fixed, below the header bar, z-index 270 (prompt) / 265 (banner), dark alloy styling matching the console theme, readable on 1024x768 and 1280x600; must not cover the Helm flight HUD centre for long (prompt is short-lived). Use existing palette.
- `BroadsideClient`:
  - `this.pendingTakeover = null` (outgoing), `this.incomingTakeover = null`, `this._noticeTimer`.
  - `getMyServerPlayer(snapshot)` -> entry in `snapshot.players` with `id === this.playerId`, else null.
  - `isConfirmedUnseated(snapshot = this.currentSnapshot)` -> `Boolean(this.playerId && me && !me.isSpectator && !me.station)`.
  - `requestStation(team, station)`: if `!this.playerId` -> old behaviour (`this.team = team; this.switchStation(station, false); send join_station`; `closeLobby()`). Otherwise send `{ type: 'join_station', team, station, name }` (name from `#player-name-input` if non-empty) and do NOT switch locally.
  - Slot buttons, header station tabs (`btn-station-*`, team = `this.team`), and `#btn-close-lobby` while `isConfirmedUnseated()` all go through `requestStation`. `#btn-close-lobby` while seated keeps plain `closeLobby()`.
  - `handleMessage` cases: `station_assigned` (if `station` -> `this.team = team; switchStation(station, false); closeLobby()`; if `null` -> `openLobby()`; show notice when `byName` present: "NAME took TEAM STATION. You are now at TEAM STATION." / "NAME took TEAM STATION. You have been returned to the drydock."), `takeover_request` (show prompt + countdown), `takeover_pending` (banner "Waiting for NAME to accept TEAM STATION..." + CANCEL), `takeover_result` (hide prompt if it matches `incomingTakeover`; clear `pendingTakeover`; show a notice for declined / expired / cancelled / busy to the requester).
  - Accept/Decline buttons send `station_takeover_response`, hide prompt, `blur()` the button. Cancel sends `station_takeover_cancel`.
  - Seat reconciliation in `handleSnapshot` (before `syncStationControllers`): `me = getMyServerPlayer(snapshot)`; if `me && !me.isSpectator`: if `me.station` valid and (`me.station !== this.station || me.team !== this.team`) -> `this.team = me.team; switchStation(me.station, false)`; if `!me.station` and lobby not open and not replay -> `openLobby()` (only on the transition seated -> unseated; track `this._wasSeated`).
  - `syncStationControllers`: also deactivate all controllers when `isConfirmedUnseated(snapshot)`.
  - `closeLobby(options = {})`: if `isConfirmedUnseated()` and `!options.force` -> return without closing. `updateReplayBanner` calls `closeLobby({ force: true })`.
  - Countdown: update text from `expiresInMs` using a timer or the RAF loop; clean all timers in `destroy()`.
  - Headless-safe: every DOM access guarded (`typeof document`, null elements), no emojis.

### W3 — Tests — status: done
New file `tests/server/station-takeover.test.js` and new file `tests/client/station-takeover-client.test.js` (see Test plan). Do not modify existing tests.

### W4 — Docs — status: done
Add AGENTS.md Gotcha `### 45. Station Takeover Consent` summarising protocol + decisions, and a row in the status table.

## Test plan
Server (`tests/server/station-takeover.test.js`, GameRoom only, inject `now` for time):
- S1 free seat: unseated A requests alpha helm -> seated; outbox has `station_assigned` for A.
- S2 occupied, requester unseated: B at alpha helm; A (unseated) requests alpha helm -> status `pending`; A still null, B still helm; outbox has `takeover_request` to B with `ifAccepted: null` and `takeover_pending` to A.
- S3 accept from drydock: after S2, B accepts -> A helm, B `station === null`; `station_assigned` to both (B's with `station: null`, `reason: 'displaced'`); `takeover_result accepted` to both.
- S4 accept swap: A at alpha weapons, B at alpha helm; A requests helm; B accepts -> A helm, B weapons.
- S5 swap uses requester's seat at accept time: A at weapons requests helm (pending), then A moves to engineer (free) -> request is cancelled because A issued a new request? (A's switch to engineer is itself a request, which cancels the old one.) Verify old request cancelled and B not moved.
- S6 decline: nobody moves; `takeover_result declined` to A and B.
- S7 expiry: advance `now` 15001 ms, call `step()` while in `lobby` -> `takeover_result expired`; nobody moves.
- S8 busy: C requests the same seat while A's request is pending -> `busy` to C, A's request unaffected.
- S9 non-occupant cannot answer: C sends `station_takeover_response` for A's request -> false, nothing changes.
- S10 disconnect: B removed while pending -> A gets `cancelled`; A requester removed -> B gets `cancelled`.
- S11 occupant leaves voluntarily (B switches to engineer) -> request cancelled, A told.
- S12 cancel by requester -> B gets `cancelled`.
- S13 `handleClientMessage` `switch_station` to occupied seat returns true and does not seat; to free seat seats (existing behaviour).
- S14 Never two humans on one seat: run a scripted random sequence (seeded) of requests/accepts/declines/switches among 4 players and assert after each op that no team+station has more than one non-spectator human.
- S15 app.js flush: with `createAppServer({ listen: true/port 0 })` style used by existing WS tests, two ws clients: A joins helm; B joins helm -> A receives `takeover_request`; A accepts -> B receives `station_assigned` helm and A receives `station_assigned` null. (Follow the pattern of the existing WS test in `tests/server/game-room.test.js` ~L2100.)

Client (`tests/client/station-takeover-client.test.js`, mock DOM like `frontend-assets.test.js`):
- C1 `requestStation` with `playerId` set sends `join_station` and does not change `client.station`.
- C2 `requestStation` without `playerId` keeps the old local switch.
- C3 `takeover_request` shows `#takeover-prompt` with requester name; ACCEPT sends `station_takeover_response accept: true` and hides it.
- C4 `station_assigned { station: null, byName }` opens the lobby and shows the notice.
- C5 `station_assigned { team, station }` switches station and closes lobby.
- C6 snapshot reconciliation: snapshot lists me with `station: null` after being seated -> controllers inactive, lobby open; `closeLobby()` keeps it open; `closeLobby({ force: true })` closes it.
- C7 snapshot listing me at `weapons` while local is `helm` -> local switches to weapons.
- C8 `takeover_result declined` clears pending banner and shows declined notice.

Full suite: `npx vitest run`. Baseline has 12 pre-existing failures in `tests/server/game-room.test.js` (see archived plan); no new failures allowed.

## Test results
Server (W1 + S1-S15): baseline 13 failed / 140 passed (153); after 12 failed / 156 passed (168); all 15 new tests pass; no new failures (the railgun-slew timeout test passed this run).

### W3 test run (2026-11-16, tester)
- Takeover tests: `npx vitest run tests/server/station-takeover.test.js tests/client/station-takeover-client.test.js` -> 25 passed / 0 failed (15 server S1-S15, 10 client C1-C8 incl. sub-cases).
- Full suite: `npx vitest run` -> 12 failed / 798 passed (810 total), 1 of 24 files failed.
- All 12 failures are the known baseline in `tests/server/game-room.test.js` (Phase 13 boost x3, 80% pool x1, Phase 19 dampening x1, Reactor Cooling/Meltdown x6, Tie "5. delayed reactor meltdown" x1). No new failures; no isolation re-runs needed. The renderer-spectator timing tests passed.

## Review notes
Orchestrator review: server logic OK (swap reads requester seat at accept time; expiry runs before lobby early return; outbox flushed before snapshot broadcast). Client: fixed 2 bugs found in review — `station_assigned` now calls `closeLobby({ force: true })` (stale unseated snapshot made it a no-op, so drydock requesters stayed in the drydock), and the swap notice now reads "NAME took your station. You are now at X." (it named the new seat twice). Suppressed the "replaced" cancel notice. Added tests C5b and C5c. Verified the client coder's brief git stash/pop lost nothing.
