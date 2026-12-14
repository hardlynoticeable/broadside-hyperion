# PLAN.md — Multi-Ship Hardening, Three Teams, Mission Select & Kobayashi Maru

Status: IN PROGRESS (2026-12-11). User confirmed 2026-12-11 evening: start Batch 2 with the recommended defaults (incl. D21-D23). Recommended defaults (R) accepted by the orchestrator to proceed; user may override. Owner: orchestrator. Read this file first. Every agent prompt names one work item (WI-xx).

## Session handoff (2026-12-11)
- Batch 1 was launched in the previous session. WI-01, WI-02, WI-03, WI-04 and WI-10 (all on Haiku 5.5) were stopped by the API safety filter on their first request (error `[general_harms]`) before changing any file. They are still `todo`; the user chose to continue in a new session.
- WI-05, WI-06, WI-09 and WI-11 (Sonnet) are done and verified (WI-09: 3v3 avg 13,730 B per audience delta; its 2v2v2 bench is an `it.skip` TODO until WI-12 adds the mode). Note WI-09 holds volatile fields of other ships (turret poses, plume throttle) to ~10 Hz via `SLIM_VOLATILE_HOLD = 3`.
- Nothing is committed. The working tree also has the user's own unrelated deletions (two .zip files and matrix.frigate.*); leave them alone.
- Session 2 (2026-12-11 evening): Batch 1 finished on Sonnet (Haiku runs had been stopped by the content filter; one Sonnet round hit the usage limit and was resumed). All Batch 1 items done and verified; full suite green (see Test results).
- Next: Batches 2-5 in the order in "Batch order and hot-file serialization".

## 1. Goal & acceptance criteria

**Goal.** Make 2-6 ship play correct and efficient. Add a third alliance (`sigma`, a teal-green faction). Replace the footer MODE dropdown with an in-fiction LCARS MISSION SELECT flow. Add the no-win co-op scenario KOBAYASHI MARU. Keep 1v1 behaviour and the wire format backward compatible.

**Acceptance criteria**
- AC-A: The 3 failing torpedo-tube tests pass. Non-NX-01 hulls launch from the tube they report.
- AC-B: Bugs B1-B10 (section 3) are fixed. Every alliance, hostile, livery and display-name decision goes through one helper: `public/js/alliances.js` over `shared/alliances/alliance-registry.js`.
- AC-C: Combos C1-C3 work:
  - the coolant_decoy helm half arms from strafe or heave
  - combos are hidden or disabled on hulls that cannot use them
  - Gunnery has a SENSOR SWEEP control and Helm has a combo cue
- AC-D: Ships other than your own are sent as slim views. In 3v3 and 2v2v2 the average steady-state delta per audience is <= 15,000 B. `room.getSnapshot()` stays full, and the 1v1 consumers still see every field they read.
- AC-E: Wave Raid works:
  - raiders split between the outpost and the heroes
  - destroyed raiders are pruned 8 s after death
  - non-boss raider kills cause no slow-mo
  - Wave Raid stays a winnable mission
- AC-F: Drydock multi-ship redesign (F1-F10) is done:
  - real module ids
  - joining goes through `requestStation`
  - nothing overflows at 1280x720 or 1024x768
  - headless-safe
- AC-T (three teams):
  - modes `1v1v1` and `2v2v2`, plus custom uneven fleets of up to 6 ships and 3 per alliance
  - three-sided spawn formation
  - last alliance standing wins
  - third livery on every hull
  - minimap and edge colours per alliance
  - 3-column Drydock
  - victor banners for sigma
  - FF and audience scoping work per alliance
- AC-M (mission select):
  - The Drydock opens on MISSION SELECT, then goes to FLEET & CREW, then LAUNCH (briefing plus a 5 s countdown).
  - A header mission pill has CHANGE MISSION.
  - The server owns `matchMode`. Every client hears a chirp and sees `MISSION CHANGED BY <name>`.
  - `/spectate` shows the briefing and the fleet roster in lobby.
  - `#match-mode-select` stays as a hidden native select.
- AC-K (Kobayashi Maru):
  - 1-3 hero ships, a crippled civilian transport, transfer by holding station, endless escalating waves from several bearings
  - withdrawal by hyperspace (or by the arena edge for hulls without FTL) banks the score
  - a scored debrief instead of Victorious/Destroyed
  - pure module `src/systems/kobayashi-maru.js` with tests
  - a client HUD banner and a spectator scoreboard
- AC-G: AGENTS.md has Gotchas #94+ and updated architecture/table lines.
- AC-Q (global):
  - the full suite is green with `npx vitest run --maxWorkers=3`
  - no test was weakened or deleted; tests that pin changed text are updated deliberately, with the reason in the commit
  - zero emojis in UI and tests
  - `tests/world/sector-determinism.test.js` is unchanged
  - the ship key list in `tests/server/dreadnought-integration.test.js:11` is unchanged for 1v1

## 2. Decisions

U = answered by the user on 2026-12-11 (final). R = recommended default; the orchestrator confirms with the user before the dependent item is coded. Decisions D1-D12 come from the first plan; some are revised for three teams.

| # | Decision | Status |
|---|---|---|
| D1 | FFA livery cycles alpha, omega, sigma by ship index (`ship_1` alpha, `ship_2` omega, `ship_3` sigma, `ship_4` alpha...). Ship name labels tell same-colour ships apart. | R |
| D2 | `matchMode` is the mission/rule preset. Adding or removing ships inside a team mission never changes it. The server derives a display string `drydock.composition` such as `2v1` or `2v1v1` (alliance counts in alliance order). "Custom uneven fleet" means editing the fleet after picking a team mission. Limits: 6 ships total, 3 per alliance, at least 1 per alliance present in the mode. | R |
| D3 | spinal_overcharge: the gunner's railgun release must be the last step. | R |
| D4 | Gunnery `SENSOR SWEEP [V]` button arms sensor_ping. Spinal cue in the Gunnery deck. | R |
| D5 | Helm combo cue: a small LCARS chip above the deck that shows primed roles and the cooldown. | R |
| D6 | Wave Raid: even-index raiders assault the outpost and odd-index raiders engage heroes. If no hero is within 2500 m of the outpost, all raiders go for the outpost. | R |
| D7 | Destroyed raiders (Wave Raid) and hostiles (KM) are pruned from `ships`/`shipOrder` 8 s (480 ticks) after death. | R |
| D8 | No 3 s slow-mo for non-boss raider kills or for any KM hostile kill. | R |
| D9 | Allied non-own ships also get the slim view (the own ship gets the full view). | R |
| D10 | Invalid ship ids, hulls and modules in `drydock_loadout` / `configureDrydock` are ignored (no throw, no partial write). | R |
| D11 | Victor labels come from `getVictorLabels(snapshot)`. 1v1 strings are unchanged (`VICTOR: UNS HYPERION`, `TEAM ALPHA VICTORY`, `VICTOR: KRS VANGUARD`). Multi-ship uses `VICTOR: <FACTION NAME>`. Sigma uses `VICTOR: AURELIAN CONCORD` / `TEAM SIGMA VICTORY`. | R |
| D12 | A mission change resets the per-ship loadouts to the new composition defaults. Hulls and modules of ship ids that exist in both compositions are kept. | R (revised) |
| D13 | Third alliance: id `sigma`, display `TEAM SIGMA`, a green faction. | U |
| D14 | Sigma faction name and ships (in the style of UNS HYPERION / KRS VANGUARD): faction `AURELIAN CONCORD`, prefix `ACS`; `sigma` = `ACS MERIDIAN`, `sigma_2` = `ACS SENTINEL`, `sigma_3` = `ACS HALCYON`; extra lobby ships `ACS WARDEN-n`. | R (names only; faction colour family is U) |
| D15 | Sigma colour is teal-green `#14b8a6` (rgb 20,184,166, hue ~173). It is about 31 degrees from the HUD/coolant greens `#22c55e` / `#4ade80` (hue ~142) and about 25 degrees from alpha `#38bdf8` (hue ~198). Livery accent (Rocinante stripes) is silver `0xe2e8f0`; alpha keeps `0xf59e0b`, omega `0xea580c`. A unit test pins the hue distances (>= 25 from both greens, >= 24 from alpha). Note: the Helm LCARS mint `#55d6a6` (STBD wedge) is about 15 degrees away; it is a button colour, not a team marker, so this is accepted. | U (teal-green) / R (exact hex) |
| D16 | Ship ids and order for 3-alliance modes: `sigma`, `sigma_2`, `sigma_3`. `shipOrder` interleaves alpha, omega, sigma, alpha_2, omega_2, sigma_2... Two-alliance orders pinned by `tests/server/multi-ship.test.js:175/189` are unchanged. | R |
| D17 | Three-sided spawn: alliance leaders at radius `DEFAULT_SPAWN_OFFSET_X` (3300) on bearings 180, 300 and 60 degrees. Alpha keeps the -X side so 1v1-like framing is familiar. Leaders face the arena centre; wingmen are offset +/-600 m laterally, then 1200 m back. 1v1, 2v2, 3v3, ffa, coop and wave_raid formations stay byte-identical (determinism fixture). | R |
| D18 | Edge indicators and minimap: in 3-alliance modes hostiles are drawn in their alliance colour; 2-alliance modes are unchanged. | R |
| D19 | AI in a three-way war uses the existing alliance-based `selectBestHostileTarget` with no "gang up" bias. Friendly fire is unchanged: only same-alliance ships are allies. | R |
| D20 | Who can change the mission: any player in the Drydock. Every client plays a chirp and shows `MISSION CHANGED BY <name>` for 4 s. Implementation: the server accepts `set_match_mode` from any non-spectator player while `state === 'lobby'` (it cannot see whether the overlay is open, so "in the Drydock" is enforced by the client, which only sends it from the Drydock UI). `/spectate` cannot change it. At most 1 change per 1.5 s per room; excess requests are rejected silently. | U (policy) / R (enforcement detail) |
| D21 | Mission cards and their mode mapping:<br>- DUEL `1v1` (2-6 players)<br>- SQUADRON BATTLE `2v2`, with a 2v2/3v3 size pill (`3v3`) (4-18 players)<br>- THREE-WAY WAR `1v1v1`, with a 1v1v1/2v2v2 size pill (`2v2v2`) (3-18 players)<br>- FREE-FOR-ALL `ffa` (3-6 ships)<br>- OUTPOST DEFENSE `wave_raid` (1-9 players)<br>- KOBAYASHI MARU `kobayashi_maru` (1-9 players)<br>`coop` stays in `MATCH_MODES` and in the hidden select but gets no card. | R |
| D22 | Flow: MISSION SELECT, then FLEET & CREW, then LAUNCH. The step is client-local. A fresh page load in lobby opens MISSION SELECT; while a match is playing the Drydock opens on FLEET & CREW. The header pill shows the current mission title plus CHANGE MISSION. | R |
| D23 | Launch countdown is 5 s and server-side. `start_match { countdown: true }` (sent only by the new LAUNCH step) sets top-level `launchCountdown: { startTick, durationTicks: 300, byName }`. `cancel_launch` from any player aborts it; a mission change or add/remove ship also aborts it. Plain `start_match` without the flag still starts at once (spectator start button, existing tests). | R |
| D24 | `/spectate` lobby view: a briefing card (title, text, diagram) and a fleet roster grouped by alliance in alliance colours (ship name, hull, crew names or AI). It is hidden outside lobby. | R |
| D25 | Kobayashi Maru is a no-win rescue: endless escalating waves, survivors transferred by holding station at the crippled transport, scored debrief (survivors rescued, time survived, kills), crews jump out by hyperspace to bank their score. Wave Raid stays its own winnable mission. | U |
| D26 | KM roles: heroes are alliance `alpha` (`alpha`, `alpha_2`, `alpha_3`; 1-3 ships, human or AI crews). Hostiles are alliance `omega`, ids `omega_km<wave>_<slot>`, names `KRS RAIDER-<n>`. The transport is an objective entity `sector.kmTransport` (outpost/derelict pattern), not a ship. | R |
| D27 | KM transport `CIVILIAN TRANSPORT KOBAYASHI MARU`: radius 120 m, hull 2400, shield 800 (no regen), drifting at rest at (+900, 0, 0). Heroes spawn on the -X side as in 2v2/3v3, so the approach is about 4.2 km. If it is destroyed, survivors still aboard are lost and all hostiles switch to heroes. | R |
| D28 | KM transfer: a hero holds station while all of these are true:<br>- surface gap to the transport <= 500 m (via `hull-shape.js`)<br>- relative speed <= 20 m/s<br>- reactor online, not intangible, not destroyed<br>Transfer runs at 5 survivors/s per holding hero (fractional accumulation), limited by hull capacity (corvette 150, nx01 200, frigate 250, dreadnought 350, battlestar 500). Survivors total 600. Survivors aboard a hero that is destroyed are lost. | R |
| D29 | KM waves:<br>- First wave at T+30 s, then a new wave every 40 s whether or not the last is cleared.<br>- Wave n has `2 + floor((n-1)/2)` hostiles.<br>- At most 4 live hostiles at once (the total stays <= 7 ships). Queued hostiles spawn one per 3 s as slots free.<br>- Hulls by wave: 1-2 corvette; 3-4 corvette/frigate; 5-6 frigate/nx01; 7-8 add dreadnought; 9+ add battlestar.<br>- From wave 7, hull HP scale is `1 + 0.06*(n-6)`, capped at 1.6.<br>- Each wave picks 2 of 8 compass bearings around the transport (seeded, never both the same as the last wave), 2600-3200 m out, z +/-400, clamped to 0.8 x ARENA_RADIUS. Arrivals emit a warp-in event.<br>- Targeting reuses D6: even slots go for the transport, odd slots for heroes. | R |
| D30 | KM score: survivors rescued x10, plus whole seconds survived x2, plus kills (corvette 100, nx01 150, frigate 200, dreadnought 400, battlestar 500). Rescued means banked by withdrawn heroes plus aboard live heroes at the end. | R |
| D31 | KM end and withdrawal:<br>- A hero withdraws when its hyperspace jump completes. Instead of relocating it gets `withdrawn = true` and its survivors are banked.<br>- Hulls without FTL (corvette) withdraw by staying in the dampening band (>= ARENA_RADIUS - DAMPENING_FIELD_WIDTH) for 5 s.<br>- `isShipIntangible` also returns true for `withdrawn`.<br>- The mission ends when every hero is withdrawn or destroyed: outcome `withdrew` if any withdrew, else `lost`. A 30 min cap ends it with `simulation_ended`.<br>- No slow-mo and no replay in KM; the game goes straight to the debrief. `winner` stays `null`. | R |
| D32 | KM debrief `#km-debrief-overlay`, header `THE NO-WIN SCENARIO`. Rating by rescued fraction:<br>- 0: `NO SURVIVORS RECOVERED`<br>- under 25%: `TRAGIC LOSS`<br>- under 60%: `PARTIAL RESCUE`<br>- under 100%: `VALIANT EFFORT`<br>- 100%: `LEGENDARY RESCUE`<br>It shows the score breakdown and per-hero lines, with PLAY AGAIN and DRYDOCK buttons. | R |
| D34 | Team-match replays and slow-mo (user asked 'how do replays work with teams?', 2026-12-11): (a) the end-of-match replay camera frames the FINAL `killing_blow` killer and victim (from the last killing_blow event in the replay frames / `replayFocus { killerId, victimId }` serialized by the server at gameover), not the first two ship entries; it compares `winner` as an alliance via the alliances helper; other ships stay rendered. (b) In multi-ship modes the 3 s slow-mo runs ONLY for the match-deciding kill (the kill that sets `winner` / ends the match); earlier kills get the normal explosion + kill notice without dilation. 1v1 is unchanged. | R |
| D33 | KM optional escort-out of the transport is deferred (WI-31, stretch, not scheduled) unless the user asks for it. | R (open) |

## 3. Research findings

Sources are in-repo files, read 2026-12-10/11. Paths are relative to the project root `c:\Users\steph\OneDrive\Documents\broadside-hyperion`.

**A. Torpedo regression** (`src/combat/weapons.js` `launchTorpedo` ~1429-1454). In the non-per-tube branch `this._nextTorpTube++` runs before `getActiveTorpedoMuzzleWorld(ship, firedTubeIdx)` while `firedTubeIdx` is null, so the shot spawns from the next tube. Fix: compute
```js
const spawnTubeIdx = firedTubeIdx !== null ? firedTubeIdx : (this.torpedoTubes?.length ? this._nextTorpTube % this.torpedoTubes.length : null);
```
before the increment and pass it. GameRoom (~2541) and ai-crew (~2608) call `getActiveTorpedoMuzzleWorld` before launch for lead aiming; that must still match.

**B. Multi-ship client bugs**
- B1 (`public/js/main.js` ~1239 `updateBattleOutcomeOverlay`): `isWinner = this.team === snapshot.winner` compares a ship id with an alliance id, and the names are hardcoded.
- B2 (`public/js/spectator.js` ~816 `updateCamera`, ~757/783-795 victor overlay): uses only `ships.alpha` / `ships.omega`.
- B3 (`public/js/controls-weapons.js` ~727 `_resolveEnemyShipForView`, ~4845 `_classifyBoxLoss`, ~3203): assume a fixed enemy team, and the code at ~3203 is not keyed by ship id. The enemy diagram (~5508-6200) needs the resolved ship.
- B4 (`public/js/main.js` 1010, 1123, 2113, 2124, 2228, 2509, 2528, 2535, 2791 `getTeamLoadout` reads the 1v1 DOM, 2813, 3141): alpha/omega literals.
- B5 (`public/js/renderer.js` ~9505 explosion tint, ~11460/11571 `drawShip` team, ~12944/13060 single-enemy raycasts, ~13569 minimap `myColor`): two-team assumptions. Edge indicators (~13124) and minimap others (~13632) are already alliance-based.
- B6 (`public/js/main.js` `updateLobbyUI` ~1290-1531):
  - the roster uses `innerHTML`
  - it uses fake module ids (`armored_thrusters`, `rapid_flak`, `heavy_drone`) that are not in `DRYDOCK_MODULES` (`src/physics/constants.js` ~403)
  - it calls the non-existent `triggerStationJoin`
  - the badge handles alpha/omega only
- B7 (verified): `syncShips3D` (~8631) passes the ship id as `team` to `buildShipMesh3D(hullClass, team)` (~1400, `isAlpha = team === 'alpha'`). So `alpha_2`, `omega_2` and `ship_n` all get the omega livery.
- B8 (verified): `syncShips3D` never prunes `shipMeshes` for ships that left the snapshot (removed lobby ships, pruned raiders).
- B9 (verified): spawn uses `spawnPoints[idx % len]` from `computeSpawnFormation` (`src/world/sector-generator.js` ~46-140). With interleaved or uneven fleets, ships overlap or land on the wrong side.
- B10 (verified): roster station join bypasses `BroadsideClient.requestStation` (~639), which breaks takeover consent (Gotcha #45) and the pending indicator `setStationButtonPending` (~504).

**C. Bridge combos** (`src/systems/bridge-combos.js`)
- C1: `stepBridgeCombos` auto-arms the coolant_decoy helm half on strafe/heave > 0.2, but discards the result.
- C2: there is no hull availability gate. spinal_overcharge is offered on hulls without a railgun (battlestar, nx01; use `hullHasRailgun` in `shared/hulls/hull-registry.js`).
- C3: Gunnery has no control for sensor_ping and Helm has no cue. Engineer buttons are at `public/index.html` 681-683; sync is in `public/js/controls-engineer.js` ~1956/2025.
- Constants: `COMBO_WINDOW_SEC 2.5`, `COMBO_COOLDOWN_SEC 18`, `SENSOR_PING_REVEAL_SEC 8`.
- `tests/systems/bridge-combos.test.js` calls `stepBridgeCombos(state, null, 2.6)`, so the step must accept a null ship.

**D. Bandwidth**
- Encoding is per audience (`scopeSnapshotForAudience` + `createSnapshotDeltaEncoder` in `src/server/snapshot-delta.js`; `src/server/app.js` `broadcastSnapshot` ~258-318). Audiences: `public`, `<shipId>:crew`, `<shipId>:engineer`.
- Non-own ships are currently sent in full. Redaction of hidden hostiles is alliance-based and writes explicit nulls; `tests/server/slice2-wire-efficiency.test.js:171-181` pins those nulls.
- `tests/server/snapshot-broadcast.test.js:194-225` pins the non-engineer `grid`/`capacitorStates` null and no `powerPaths`.

**E. Wave Raid** (`src/systems/wave-raid.js`, `src/server/game-room.js` `_stepWaveRaid` ~6176)
- Raiders `omega_w<wave>_<i>` are spawned and never pruned.
- `state = 'gameover'` is set directly.
- AI ignores the outpost; stray hits on the outpost are at ~4520.
- `runAICrewForShip(ship, hostiles, roomState, dt, unmanned)` (`src/server/ai-crew.js` ~3520) dereferences many enemy fields with no guard: `body.pos`, `body.vel`, `weapons`, `weapons.turrets`, `weapons.flakSides`, `hullHp`, `destroyed`, `inNebula`, `id`, `hyperspace`, `hullClass`, `weaponsOnline`. So an objective proxy must provide all of them.

**T. Two-alliance assumptions**
- `resolveMatchConfig` ~143-231 and `addShipToLobby` ~1345 (alpha/omega/ffa prefixes only).
- `DEFAULT_SHIP_NAMES`; `TEAM_REGISTRIES` (`public/js/ship-specs.js` 131, and `resolvedTeam` at 959).
- Livery keys: `public/js/textures.js` 879 (`getTeamLiverySkinBitmaps`), 1028 (`getCanopyGlassSkinBitmaps`), 2286 (`getShipLiverySkinBitmaps`); `public/js/rocinante-shader.js` 166-168; `public/js/nx01-skin.js` 514/535/599; `public/js/renderer.js` 1401-1402, 9505, 11571.
- `drydock-ship-info.js` `VALID_TEAMS`.
- Victory in `destroyShip` (~2808/2850) is already "last live alliance"; it needs a 3-alliance test.
- The ship explosion blast already loops over all ships (~2913).

**M. Mode wiring**
- `MATCH_MODES` is at `src/server/game-room.js:131`; no test pins the array.
- `#match-mode-select` is read in `public/js/main.js` 1338 and 2870; no test pins its labels or footer location.
- `tests/client/drydock-lcars.test.js` parses the real `index.html` and expects 8 `.drydock-row` elements and 5 hull options.
- `tests/physics/slice5-pacing-arena.test.js` needs `id="arena-preset-select"`.
- `start_match` (`game-room.js:2029`) is not sent by any test that then expects instant play, but `frontend-assets.test.js:3537-3591` pins `restart_match` from `#btn-outcome-rematch`.

**K. KM hooks**
- `isShipIntangible` (`src/systems/wormhole.js:55`) is the single intangibility helper (Gotcha #42).
- `hasHyperspace` is false for the corvette (`constants.js:182`).
- The renderer explodes ships through `syncShips3D` at ~8656 and `killing_blow` at ~10061. A withdrawn ship must never set `destroyed` (RQ2).

**Research questions (answer before the dependent WI)**
- RQ1 (WI-06): Which server tests read spawn positions for multi-ship modes, and does `generateSector` keep `SPAWN_SAFE_RADIUS` clearance around every formation point (including the KM transport)?
- RQ2 (WI-15/24): Does `syncShips3D` ~8656 explode on the `destroyed` flag alone? Confirm that `withdrawn` plus intangible hides without an explosion.
- RQ3 (WI-12): Exact snapshot location of `matchMode`, the drydock loadouts and FF (top level vs `drydock`), so the composition and mission fields follow the same pattern.
- RQ4 (WI-11): `selectBestHostileTarget` and `isHostileVisibleTo` with 3 alliances and a proxy target with no `body.id`.
- RQ5 (WI-20): Where hyperspace jump completion (relocation to `destinationPos`) happens, so withdrawal can replace it for KM heroes only.
- RQ6 (WI-16): Do `queuePlayerMessage` recipients include `/spectate` sockets?
- RQ7 (WI-21/23): Does `DrydockLcarsController.syncAll()` enhance selects created after init?
- RQ8 (WI-12): Grep every literal `winner === 'alpha'|'omega'` and `team === 'omega'` in `src/` and `public/js/` not listed above.
- RQ9 (WI-20): Measure server step ms with 7 AI ships (3 heroes, 4 hostiles) and the transport; the budget is < 8 ms average.

## 4. Work items

Model: haiku = small and fully specified; sonnet = cross-cutting, subtle or hot-file. Size: S < 100 lines, M 100-400, L > 400. All status `todo`.

Wire contracts that the parallel items rely on (do not change without updating this plan):
- **Alliance registry** (`shared/alliances/alliance-registry.js`, deep-frozen):
```js
ALLIANCES = {
  alpha: { id:'alpha', display:'TEAM ALPHA', faction:'TERRAN SECTOR COMMAND', prefix:'UNS', color:'#38bdf8', colorHex:0x38bdf8, rgb:[56,189,248], accentHex:0xf59e0b, names:['UNS HYPERION','UNS VALKYRIE','UNS RESOLUTE'], extraName:'UNS WING' },
  omega: { ...'TEAM OMEGA','KORATH COMBAT FLOTILLA','KRS','#f43f5e',0xf43f5e,[244,63,94],0xea580c,['KRS VANGUARD','KRS NEMESIS','KRS TYRANT'],'KRS RAIDER' },
  sigma: { ...'TEAM SIGMA','AURELIAN CONCORD','ACS','#14b8a6',0x14b8a6,[20,184,166],0xe2e8f0,['ACS MERIDIAN','ACS SENTINEL','ACS HALCYON'],'ACS WARDEN' }
}
ALLIANCE_IDS = ['alpha','omega','sigma']
```
  Plus `getAlliance(id)` (unknown id gives alpha), `getModeAlliances(matchMode)`, `MAX_SHIPS_TOTAL = 6`, `MAX_SHIPS_PER_ALLIANCE = 3`.
- **Mission change:** `set_match_mode { matchMode }` gets a per-player reply `mission_changed { matchMode, byName, byPlayerId }` queued to every connected player. Snapshot `drydock.composition` (string) and `drydock.missionChangedBy` (string or null). Top-level `launchCountdown: null | { startTick, durationTicks, byName }`. Client to server: `start_match { countdown: true }` and `cancel_launch`.
- **KM wire:**
  - `sector.kmTransport: null | { id:'km_transport', name, pos(0.1m), radius, hullHp, maxHullHp, shieldHp, maxShieldHp, survivorsAboard, survivorsTotal, destroyed, holdingShipIds:[] }`
  - Top-level `kobayashiMaru: null | { elapsedSec(1dp), wave, nextWaveInSec(1dp), hostilesAlive, hostilesDestroyed, survivorsRescued, survivorsLost, score:{ survivors, time, kills, total }, heroes:[{ shipId, aboard, capacity, banked, state:'active'|'withdrawn'|'destroyed', holding }], ended, outcome:null|'withdrew'|'lost'|'simulation_ended', rating }`
  - Per ship `withdrawn: true` (only when set)
  - Events: `km_wave_incoming { wave, count, bearings }`, `km_hostile_warp_in { shipId, pos }`, `km_transfer { shipId, holding }` (on change), `km_survivors_lost { count, cause }`, `km_hero_withdrawn { shipId, banked }`, `km_transport_destroyed { pos }`, `km_mission_end { outcome, score }`. Add the KM events to `REPLAY_EVENT_TYPES`: no.
- **Drydock DOM contract** (owned by WI-19, consumed by WI-21/23):
  - `#drydock-step-mission`, `#drydock-step-fleet`, `#drydock-step-launch` (sections; `.active` shows one)
  - `#mission-card-list` (container filled by JS)
  - `#lcars-mission-pill` with `#lcars-mission-title` and `#btn-change-mission`
  - `#fleet-columns` (`data-columns="2|3"`, filled with `.alliance-column[data-alliance]`, each with `.fleet-ship-card[data-ship-id]`)
  - `#btn-to-launch`, `#launch-briefing`, `#launch-countdown`, `#btn-launch-confirm`, `#btn-cancel-launch`, `#mission-changed-notice`
  - hidden native `#match-mode-select` (all 9 modes)
  - `#km-hud-banner`, `#km-debrief-overlay` (`#km-debrief-rating`, `#km-debrief-score`, `#km-debrief-heroes`, `#btn-km-rematch`, `#btn-km-drydock`)
  - The existing 8 `.drydock-row` elements, `#arena-preset-select`, and the 5 hull options stay.

### Batch 1 (parallel; disjoint files)

**WI-01 Torpedo tube fix** (sonnet, S, status DONE 2026-12-11; verified by orchestrator: tests/combat + nx01-ui + gun-renderer-sync 218/218 green; the 3 previously failing tests were 2 in gun-sync-and-muzzle and 1 in frigate-nebulon-armament)
- Files: `src/combat/weapons.js`
- Function: `launchTorpedo`
- Do: apply the `spawnTubeIdx` fix from Findings A.
- AC: the 3 failing tests pass; NX-01 per-tube tests are unchanged; `tests/combat/gun-sync-and-muzzle.test.js` is green.
- Deps: none.

**WI-02 Alliance registry and client helper** (sonnet, M, status DONE 2026-12-11; verified by orchestrator: tests/shared + tests/client/alliances.test.js 19/19 green. API: getVictorLabels returns { kind none|win|tie, winner, alliance, title, subtitle, banner victor-alpha|omega|sigma }; 1v1 sigma title `VICTOR: ACS MERIDIAN`; ffa subtitle `FREE-FOR-ALL VICTORY` (coder choice); ffa unnamed ship_N -> `VANGUARD-N` matching game-room.js:228; getShipAlliance falls back ship.alliance -> id/team prefix -> alpha)
- Files: new `shared/alliances/alliance-registry.js`, `shared/alliances/index.js`, `public/js/alliances.js`; new tests `tests/shared/alliance-registry.test.js`, `tests/client/alliances.test.js`.
- API in `public/js/alliances.js`:
  - `getShipAlliance(ship)`: `ship.alliance`, else the id prefix, else alpha
  - `isAllied(a, b)`, `getHostileShips(snapshot, me)`, `getAllianceShips(snapshot, alliance)`
  - `getLiveryTeam(ship, index, matchMode)`: alliance; in FFA it cycles by D1
  - `getAllianceColor(alliance)`, `getAllianceDisplayName`, `getAllianceFaction`
  - `getShipDisplayName(ship)`
  - `isWinner(snapshot, myShipId)`: compares the alliance (FFA: the ship id)
  - `getVictorLabels(snapshot)`: D11
- AC: pure (no DOM, no three); deep-frozen; the hue-distance test from D15; the 1v1 victor labels give the exact pinned strings.
- Deps: none.

**WI-03 Drydock catalog** (sonnet, S, status DONE 2026-12-11; verified by orchestrator: tests/client/drydock-catalog.test.js 7/7 green; getHullOptionLabel returns null for unknown hulls)
- Files: new `public/js/drydock-catalog.js`; test `tests/client/drydock-catalog.test.js`.
- API: `HULL_OPTIONS` (5 hulls with the exact existing labels from `index.html`, e.g. `ROCINANTE (CORVETTE / 600 HP)`, `ENTERPRISE NX-01 (NX-CLASS / 1800 HP)`), `MODULE_OPTIONS` (helm/weapons/engineer ids from `DRYDOCK_MODULES`), `getHullOptionLabel`, `isValidHull`, `isValidModule(station, id)`.
- AC: labels equal the `index.html` option text; the module ids match `src/physics/constants.js` (a test imports both).
- Deps: none.

**WI-04 Mission catalog** (sonnet, S, status DONE 2026-12-11; verified by orchestrator: tests/client/missions.test.js 8/8 green. Orchestrator fix: diagrams used invalid alliance ids gamma/delta, replaced by sigma, plus a test pinning diagram ids to ALLIANCE_IDS. Card ids duel, squadron, three_way, ffa, outpost_defense, kobayashi_maru; arrow endpoint is an alliance id or the literal `objective`; getMissionTitle(unknown) returns empty string)
- Files: new `public/js/missions.js`; test `tests/client/missions.test.js`.
- API:
  - `MISSIONS` (6 cards per D21: `id`, `title`, `modes` [primary first], `sizeOptions`, `briefing` (2-3 sentences), `recommendedPlayers`, `diagram`)
  - `diagram` is data such as `{ alliances:[...], objective:'transport'|'outpost'|null, arrows:[...] }`, rendered to SVG by WI-21
  - `getMissionForMode(matchMode)` (coop gives null), `getMissionTitle(matchMode)` (coop gives `CO-OP SKIRMISH`), `MISSION_MODE_LABELS` (all 9 modes, used for the hidden select)
- AC: pure; zero emojis (a test scans all strings); every mode in `MATCH_MODES` has a label.
- Deps: none (hardcode the list; WI-12 adds the same ids server-side, and a cross-check test in WI-12 imports both).

**WI-05 Kobayashi Maru pure module** (sonnet, L, status done)
- Files: new `src/systems/kobayashi-maru.js`; test `tests/systems/kobayashi-maru.test.js`.
- API:
  - `KM_CONFIG` (all D27-D32 numbers)
  - `createKmState({ seed, heroIds })`, `createCivilianTransport(pos)`
  - `isHoldingStation(hero, transport)` (via `shipContactWith` / surface gap from `src/physics/hull-shape.js`)
  - `stepKmTransfers(state, transport, heroes, dt)` returns events
  - `stepKmWaves(state, dt, liveHostileCount)` returns `{ spawns:[{ wave, slot, hullClass, bearingRad, distance, z, hpScale }], events }` (seeded with `createPrng(hashStr(seed+':km'))`; never the sector rng)
  - `planWave(n, prng)`, `damageTransport(transport, amount)`, `recordHostileDestroyed(state, hullClass)`, `markHeroDestroyed`, `withdrawHero`, `stepCorvetteWithdrawal(state, hero, dt, arenaRadius)`
  - `computeKmScore(state)`, `getKmRating(fraction)`, `evaluateKmEnd(state, elapsedCapSec)`, `serializeKm(state, transport)`, `serializeTransport(transport)`
- AC:
  - deterministic for a given seed
  - wave sizes and hulls follow the table; the concurrent cap holds
  - transfer stops beyond 500 m or at 20 m/s or more, and stops at capacity
  - destroyed heroes lose their survivors; withdrawal banks them
  - score math and rating thresholds are exact
  - the end outcomes are exact
- Deps: none.

- WI-05 hand-off notes for WI-20 (from the WI-05 coder; full signatures are in the header comment of `src/systems/kobayashi-maru.js`):
  1. `serializeKm(state)` takes only `state` (not `(state, transport)`); use `serializeTransport(transport)` for `sector.kmTransport`.
  2. `stepKmWaves` returns spawn records only; WI-20 creates the ship and emits `km_hostile_warp_in { shipId, pos }` itself.
  3. Call `stepKmWaves(state, dt, liveHostileCount)` once per sim tick (it advances `elapsedSec`), and `evaluateKmEnd` after the other KM steps each tick.
  4. `hostilesAlive` comes from the `liveHostileCount` argument; `recordHostileDestroyed` decrements it.
  5. Heroes need `id`, `pos`, `vel`, `hullClass`; `isHoldingStation` reads `reactorOnline` (absent = true) and `withdrawn`. Make `isShipIntangible` true for `withdrawn` (D31).
  6. Spec conflict resolved: holding requires relative speed STRICTLY under 20 m/s (WI-05 AC) rather than D28's `<= 20`; one-character change in `isHoldingStation` if the user prefers `<=`.
  7. `planWave(n, prng, lastBearings)` has an added 3rd argument so a wave never repeats the previous bearing pair.

**WI-06 Alliance-aware spawn formation** (sonnet, M, status done)
- Files: `src/world/sector-generator.js` (`computeSpawnFormation`, `generateSector` option passthrough); tests `tests/world/spawn-formation.test.js` (new).
- Do:
  - option `allianceLayout: [{ shipId, alliance, slot }]`; points are assigned per alliance (fixes B9)
  - three-sided layout per D17 for `1v1v1` / `2v2v2` / any 3-alliance composition
  - KM layout: heroes like the alpha side of 3v3, and the transport point (+900, 0, 0) is returned as `objectivePos` and included in spawn clearance
- AC:
  - without `allianceLayout` the output is byte-identical for every existing mode (`sector-determinism.test.js` unchanged)
  - with the option, no two ships within 400 m; each alliance's ships within 2000 m of its leader
  - clearance kept around all points (RQ1)
- Deps: none.

**WI-07 Ship info any ship id and sigma registry** (sonnet, S, status DONE 2026-12-11; verified by orchestrator: drydock-ship-info + ship-specs + ship-viewer-3d + alliances 45/45 green. VALID_TEAMS is now an object with .has(id) accepting `<alliance>` or `<alliance>_<n>`; this.team keeps the given id; resolvedTeam = getShipAlliance({ id: team }). Built on top of the unrelated uncommitted ship-specs.js edits)
- Files: `public/js/drydock-ship-info.js`, `public/js/ship-specs.js`
- Do: `VALID_TEAMS` becomes any id whose alliance resolves (import `public/js/alliances.js`); `TEAM_REGISTRIES` gains sigma (`ACS MERIDIAN`, `AURELIAN CONCORD`, `#14b8a6`); `resolvedTeam` resolves through the alliance.
- AC: `tests/client/drydock-ship-info.test.js` and `tests/client/ship-specs.test.js` are green, plus new cases for `alpha_2` and `sigma`.
- Deps: WI-02. Run late in Batch 1, or first in Batch 2; it touches no hot file.

**WI-09 Slim views for non-own ships** (sonnet, L, status done; FIX CYCLE 1 DONE 2026-12-12: 2v2v2 bench was 16,151 B. Root cause: denser 3-way combat changes other ships' volatile fields (turret/railgun/PDC poses, thrusters) on nearly every refresh, and each refresh resends the whole ~1.1 KB ships.<id>.weapons object. Fix in snapshot-delta.js only: SLIM_VOLATILE_HOLD 3 -> 5 (other ships' poses refresh at 6 Hz instead of 10 Hz; interpolator bridges), turret inArc/onTarget/firing, mainGun.inCone and PDC inArc no longer count as structural, other ships' mainDrive held like thrusters (gimbal quantized 0.2), other ships' shield HP 0 dp, PDC yaw/elev 2 dp. Verified by orchestrator: 2v2v2 14,827/14,834/14,841 B over 3 runs (margin ~1%), 3v3 12,919 B, the 5 wire test files 48/48. Note: the test named 'volatile fields refresh at least every 3 broadcasts' never enforced a cadence (accepts 1-12 distinct poses); name is now stale; 2026-12-11 session 2: the 3v3 bench took ~16 s and exceeded the 15 s default timeout, so it got an explicit 60 s timeout like other long sims; budget assertion unchanged, still 13,730 B)
- Files: `src/server/snapshot-delta.js`, `src/server/app.js` (pass the option); tests `tests/server/slim-views.test.js` (new).
- Do:
  - `buildSlimShipView` (WeakMap-memoized per source ship object)
  - top-level drop blacklist; `grid` / `capacitorStates` / `drones` / `leadTarget` set to null
  - whitelisted coarse `thrusters`, `mainDrive`, `thermal`, `shields`, `powerMap` (per-system power only), `hyperspace`, `weapons` (fields the enemy diagram, renderer and threat warning read)
  - option `slimOtherShips` (default on in `app.js`); hidden-hostile redaction runs after slimming
  - add `shields` / `thermal` / `mainDrive` to `SHIP_TRACKED_KEYS`; module-level JSON cache for wire-immutable values
  - works for any alliance count
- AC:
  - consumer-equivalence test: every field read by `controls-weapons` enemy diagram, `renderer.syncShips3D`, `threat-warning`, `controls-helm` enemy pod and spectator is present in the slim view
  - slice2 and snapshot-broadcast tests unchanged
  - bench: 3v3 and 2v2v2, 13 audiences, average steady-state delta <= 15,000 B each
- Deps: none.

**WI-10 Bridge combos (pure)** (sonnet, S, status DONE 2026-12-11; verified by orchestrator: bridge-combos + engineer-battle-strip 11/11 green. Notes for WI-12: call canArmSpinalWeapons(state) before armComboStep(state, `spinal_overcharge`, `weapons`) on a railgun release; stepBridgeCombos returns the coolant_decoy armComboStep result (read .triggered) and stores state.lastHelmArm; pass ship.hullClass as 2nd arg to serializeBridgeCombos at game-room.js ~5332; unknown hull counts as available)
- Files: `src/systems/bridge-combos.js`; `tests/systems/bridge-combos.test.js` (extend only).
- Do:
  - `isComboAvailableForHull(comboId, hullClass)` (spinal needs `hullHasRailgun`)
  - `canArmSpinalWeapons(state)` (D3: gunner release last)
  - `stepBridgeCombos` returns and stores the auto-armed coolant_decoy helm half (C1) and accepts a null ship
  - `serializeBridgeCombos` adds `available: { spinal_overcharge, coolant_decoy, sensor_ping }`
- AC: existing tests are green; new cases for C1, C2 and D3.
- Deps: none.

**WI-11 Objective proxy and raider targeting** (sonnet, M, status DONE 2026-12-11)
- Files: `src/systems/wave-raid.js`, `src/server/ai-crew.js`; tests `tests/server/ai-objective-target.test.js` (new).
- Do:
  - `createObjectiveTargetProxy(entity, { alliance, id })` provides every field in Findings E (static zero vel, `weapons` stub with empty `turrets`/`flakSides`, `hullHp` mirrored, `hyperspace: { state:'ready' }`, `hullClass: 'objective'`); used for both the outpost and the KM transport
  - `selectRaiderTarget(raider, slot, heroes, objective, opts)` (D6/D29)
  - `runAICrewForShip(..., { forcedTarget })`
  - 3-alliance test for `selectBestHostileTarget` (RQ4)
- AC:
  - an AI raider forced to the proxy fires at it for 600 ticks without throwing
  - targeting split per D6
  - 3-alliance selection never picks an ally
- Deps: none.
- DONE notes (API for WI-12/16/20):
  - `createObjectiveTargetProxy(entity, { alliance, id })` (`wave-raid.js`): live read-through view (`hullHp`, `maxHullHp`, `destroyed`, `body.pos`, `pos`); create once, keep. Fields: `id`, `alliance`/`team`, `hullClass:'objective'`, `isObjective:true`, `radius`, `body{pos,vel 0,angle,pitch,...,id}`, `weapons{turrets:[],flakSides:[],hasRailgun:false}`, `hyperspace{state:'ready'}`, `inNebula:false`, `weaponsOnline:false`, `wormhole{state:'idle'}`. Entity needs `pos`, `radius`, `hullHp`, `maxHullHp`, `destroyed` (outpost already fits; KM transport must too). Damage is applied by GameRoom to the entity, not the proxy.
  - `selectRaiderTarget(raider, slot, heroes, objective, { heroRange = 2500, roomState })` (`ai-crew.js`, also `RAIDER_HERO_ENGAGE_RANGE_M`): even slot -> objective, odd slot -> best hero (via `selectBestHostileTarget`) among heroes within heroRange of the objective; no hero in range or no heroes -> objective; objective destroyed/null -> best hero or null. `slot` = raider spawn index in its wave.
  - `runAICrewForShip(ship, hostiles, room, dt, unmanned, { forcedTarget })` (new 6th arg): a live `forcedTarget` becomes the target for helm/weapons/engineer and sets `ship.designatedTargetId = forcedTarget.id` (a non-ship id; GameRoom code resolving `designatedTargetId` against `ships` must tolerate that, e.g. serialization / `resolveHelmTargetShip` only matter for human-seated ships). Destroyed forcedTarget is ignored (normal selection). WI-12 should call `selectRaiderTarget` per raider each tick and pass the result as `forcedTarget`; do not push the proxy into `room.ships` or `getHostileShips`.
  - Verified: forced raider vs proxy for 600 ticks fires and manoeuvres without throwing; 3-alliance `selectBestHostileTarget` never picks an ally (RQ4: proxies work in `selectBestHostileTarget`; `isHostileVisibleTo` is only called when passed a roomState and handles a proxy since it has `inNebula`/`hullHp`/`destroyed`). `npx vitest run tests/server --maxWorkers=3`: 39 files, 513 tests green.

### Batch 2 (after Batch 1)

**WI-12 GameRoom part 1: composition, three alliances, combos** (also D34b: slow-mo only on the match-deciding kill in multi-ship modes; serialize top-level `replayFocus { killerId, victimId }` from the final killing_blow into the snapshot and replay frames; test both) (sonnet, L, status DONE with open items 2026-12-11; verified: three-alliance 16 + multi-ship + dreadnought-integration green, sector-determinism unchanged. Wire: drydock.composition ('2v1', '2v1v1', ffa '1v1v1v1', wave_raid/KM '<heroes>vAI'; clients iterating drydock keys must skip 'composition'); top-level replayFocus { killerId, victimId } set on the deciding kill (also in replay frames); torpedo_hit.shooterId; bridgeCombos.available per hull. kobayashi_maru is a placeholder (1-3 alpha heroes + 1 omega AI). configureDrydock passes non-string hull spec objects (dreadnought-integration uses one). Leftover two-team literals are all Wave Raid code for WI-16. OPEN: (1) 2v2v2 bench 16,151 B > 15,000 B -> WI-09 fix cycle 1; (2) RESOLVED by user 2026-12-11: 2v2v2 AI sims never ended within 4000 ticks (3 seeds; AI uses Math.random); the user chose to keep the coder's test as a smoke test (up to 20,000 ticks, never throws, state/winner/live-alliance consistent); 'last alliance standing wins' stays pinned by the scripted 1v1v1 kill-sequence tests; HOT `game-room.js`)
- Files: `src/server/game-room.js`; tests extend `tests/server/multi-ship.test.js` and add `tests/server/three-alliance.test.js`.
- Do:
  - `MATCH_MODES` adds `1v1v1`, `2v2v2`, `kobayashi_maru`
  - `resolveMatchConfig` for 3 alliances (D16), using `shared/alliances`
  - `addShipToLobby` / `removeShipFromLobby` with the sigma prefix and caps (D2)
  - `drydock.composition`
  - `configureDrydock` / `drydock_loadout` validation (D10)
  - `_respawnLobbyShips` with `allianceLayout` (WI-06)
  - `DEFAULT_SHIP_NAMES` from the registry
  - `torpedo_hit` gains `shooterId`
  - combos: a single `_onBridgeComboTriggered`, availability gating, D3 ordering (from WI-10)
  - mode cross-check test against `public/js/missions.js`
  - kobayashi_maru is accepted but launches as a placeholder that throws nothing; real wiring is WI-20
- AC:
  - 1v1/2v2 orders pinned at multi-ship.test.js:175/189 unchanged
  - a 1v1v1 kill sequence leaves the last alliance as `winner`
  - a 2v2v2 all-AI sim (up to 20,000 ticks) never throws and keeps state/winner/live alliances consistent (AC revised by the user 2026-12-11; the sims do not reliably end in 4000 ticks)
  - the dreadnought-integration key list unchanged
- Deps: WI-02, 06, 10.

**WI-13 main.js part 1: multi-ship gameplay** (sonnet, M, status DONE 2026-12-11; verified: main-multiship 6/6 + frontend-assets green. New helpers _getEnemyShip, _getShipLabel, _inferTorpedoShooter; getTeamLoadout reads snapshot.drydock[shipId]; updateReplayCamera frames all ships; drydock inspect/add-ship alpha/omega loops left for WI-23; HOT `main.js`)
- Files: `public/js/main.js`
- Do: B1 (`isWinner` and labels from alliances.js) and the B4 alpha/omega sites (except `updateLobbyUI`, which WI-23 rebuilds); `getTeamLoadout` reads the loadout by ship id from the snapshot.
- AC: `frontend-assets.test.js` is green; new tests for an alpha_2 winner, a sigma winner and an FFA winner.
- Deps: WI-02.

**WI-14 Spectator part 1** (sonnet, S, status DONE 2026-12-11; verified: spectator-multiship 4/4 + pinned victor strings green. B2 needed no change (spectator-camera.js from the other work already frames all live ships); victor overlay via getVictorLabels for alpha/omega/sigma/ffa, legacy path kept for gamma/delta keys pinned by spectator-integration.test.js)
- Files: `public/js/spectator.js`
- Do: `updateCamera` frames all live ships (B2); the victor overlay uses `getVictorLabels`.
- AC: pinned strings at `frontend-assets.test.js:1339/1347` and `renderer-spectator.test.js:891/897/1051` unchanged; new 6-ship and sigma cases.
- Deps: WI-02.

**WI-15 Renderer part 1: liveries and multi-ship** (also D34a: `updateBsgReplayCamera3D` picks attacker/victim from `snapshot.replayFocus` (fallback: last killing_blow in replay events, then the old s1/s2 logic) and compares winner via alliances helper; test with a 2v2 replay snapshot where alpha_1 killed omega_2) (sonnet, M, status DONE 2026-12-11; verified: renderer-spectator + renderer-multiship (16 new) + livery-sigma 119/119 green. buildShipMesh3D(hullClass, liveryKey); syncShips3D passes getLiveryTeam(ship, shipOrder index, matchMode); stale-ship prune runs in render() only when snapshot.ships exists (pruning inside syncShips3D broke the barrel-roll test, fixed); exports isThreeAllianceView(matchMode, ships); projectShipsToViewportEdges optional 5th arg matchMode; _resolveReplayFocus: replayFocus -> last killing_blow -> old logic; meshes rebuild when a ship's livery key changes; HOT `renderer.js`)
- Files: `public/js/renderer.js`
- Do:
  - B7: `getLiveryTeam`, so `buildShipMesh3D` takes the livery key and colours come from the registry
  - B8: prune `shipMeshes` (dispose own materials only)
  - B5: raycasts over all hostiles, `drawShip` team, explosion tint, minimap `myColor`, D18 alliance colours in 3-alliance modes
- AC: `renderer-spectator.test.js` green; new tests for the alpha_2 livery, a sigma mesh colour, pruning and the 3-alliance minimap colours.
- Deps: WI-02.

**WI-08 Third livery palette** (sonnet, S, status DONE 2026-12-11; verified: livery-sigma 6/6 (SHA-256 pins of alpha/omega bitmaps taken from the original code) + mesh tests green. textures.js exports resolveLiveryKey(team) and getLiveryRgb(team); livery functions accept alpha|omega|sigma, unknown -> alpha. textures.js now imports /shared/alliances/alliance-registry.js: served by the existing /shared mount (app.js:86); precache is WI-27)
- Files: `public/js/textures.js` (879, 1028, 2286), `public/js/rocinante-shader.js` (166-168), `public/js/nx01-skin.js` (514, 535, 599)
- Do: replace the two-way `team === 'omega'` choices with registry lookups (`alpha` / `omega` / `sigma`; unknown gives alpha); cache keys include sigma.
- AC: alpha and omega bitmaps are identical to before (a hash test); sigma produces a distinct cached bundle; headless.
- Deps: WI-02.

**WI-17 Gunnery multi-ship and combo controls** (sonnet, M, status DONE 2026-12-11; verified: gunnery-multiship 10/10 + target-box/gunnery/manual/drydock-lcars/helm-lcars 119/119 green. Arm message `{ type: 'trigger_bridge_combo', comboId: 'sensor_ping' }` (server takes role from player.station); ids #weapons-combo-strip, #btn-sensor-sweep, #weapons-spinal-cue; Helm chip #helm-combo-cue (+ -label, -detail) before .helm-actions-bar at bottom 150px / left calc(50% + 190px), position to confirm in browser; HOT `index.html` / `style.css` slot 1)
- Files: `public/js/controls-weapons.js`, `public/index.html` (Gunnery deck ~502, Helm cue chip), `public/css/style.css`
- Do:
  - B3: resolve the enemy by designated id / alliance; `_classifyBoxLoss` keyed by ship id
  - `SENSOR SWEEP [V]` button and spinal cue (D4)
  - Helm cue markup `#helm-combo-cue` (D5; behaviour in WI-18)
- AC: target-box and gunnery tests green; new tests for an alpha_2 enemy view and the V key arming sensor_ping.
- Deps: WI-10.

**WI-18 Engineer and Helm combo gating** (sonnet, S, status DONE 2026-12-11; verified: helm-combo-cue 9/9 + engineer-battle-strip (3 new) + helm HUD tests 57/57 green. Engineer buttons disabled with .combo-unavailable when available[id] === false; controls-helm.js exports computeComboCue(ship) -> { label, detail } | null; gating relies only on the server `available` map)
- Files: `public/js/controls-engineer.js`, `public/js/controls-helm.js`
- Do: disable unavailable combo buttons using `available`; drive `#helm-combo-cue` (primed roles, cooldown).
- AC: `engineer-battle-strip.test.js` green, plus new gating cases.
- Deps: WI-10, WI-17 (markup).

### Batch 3

**WI-16 GameRoom part 2: Wave Raid, mission change, countdown** (sonnet, M, status todo; HOT `game-room.js`, after WI-12)
- Files: `src/server/game-room.js`; tests `tests/server/wave-raid-ai.test.js`, `tests/server/mission-change.test.js` (new).
- Do:
  - Wave Raid: `forcedTarget` per D6, prune (D7), no slow-mo (D8)
  - `set_match_mode` policy, rate limit and per-player `mission_changed` (D20; RQ6)
  - D12 loadout carry-over
  - launch countdown (D23) with `cancel_launch` and auto-abort
- AC:
  - raiders damage the outpost
  - the ship count returns to the hero count 8 s after a wave is cleared
  - a spectator `set_match_mode` is rejected
  - a second change inside 1.5 s is rejected
  - the countdown starts the match at tick +300
  - plain `start_match` starts at once
- Deps: WI-11, WI-12.

**WI-19 Drydock layout: Mission Select, Fleet & Crew, Launch, KM markup** (sonnet, L, status todo; HOT `index.html` / `style.css` slot 2, after WI-17)
- Files: `public/index.html`, `public/css/style.css`
- Do:
  - implement the DOM contract
  - 2/3-column `#fleet-columns` that fits 1280x720 and 1024x768 with no page scroll (columns scroll internally)
  - mission cards with an SVG diagram area
  - header pill
  - footer keeps the AI/FF toggles and `#arena-preset-select`; the visible MODE dropdown is removed and `#match-mode-select` becomes hidden native
  - `#km-hud-banner` and `#km-debrief-overlay`, styled LCARS like the outcome modal
  - ship-info hide rule (~5951) also hides the step sections
- AC:
  - `drydock-lcars.test.js` (8 rows, 5 hull options) and `slice5-pacing-arena` green
  - zero emojis
  - the `.btn-pending` exclusions kept
- Deps: WI-17.

**WI-21 Mission select controller** (sonnet, M, status todo)
- Files: new `public/js/mission-select.js`; test `tests/client/mission-select.test.js`.
- API:
  - `MissionSelectController({ send, sound, getSnapshot })`
  - `init()` (headless-safe; false without `document.createElement`)
  - `renderCards()` (`createElement` / `textContent` only; SVG diagram from `MISSIONS.diagram`; never innerHTML)
  - `selectMission(id, size)` sends `set_match_mode` and syncs the hidden select with a bubbling `change`
  - `setStep('mission'|'fleet'|'launch')`, `syncFromSnapshot(snap)` (pill title, active card), `showMissionChanged(byName)`
- AC: headless and mock-DOM tests for card render, select sync, steps, notice text `MISSION CHANGED BY <name>`, no emojis.
- Deps: WI-04; DOM contract only (runs in parallel with WI-19).

**WI-22 Spectator part 2: lobby briefing and roster** (sonnet, M, status todo)
- Files: `public/spectate.html`, `public/js/spectator.js`
- Do: `#spectate-lobby-briefing` and `#spectate-fleet-roster` (D24) from `missions.js` and `alliances.js`; hidden outside lobby.
- AC: new tests for the lobby render with 3 alliances; existing spectator tests green.
- Deps: WI-04, WI-14.

**WI-25 KM HUD and debrief controller** (haiku, M, status todo)
- Files: new `public/js/km-hud.js`; test `tests/client/km-hud.test.js`.
- API:
  - `formatKmBanner(km, myShipId)` returns text such as `RESCUE — SURVIVORS ABOARD 120/250 · TRANSPORT 64% · WAVE 3 IN 12.4s` / `HOLDING STATION — TRANSFERRING` / `WITHDRAWN — AWAITING DEBRIEF`
  - `KmHudController.update(snapshot, myShipId)` (banner)
  - `KmDebriefController.update(snapshot)` (D32)
  - `renderKmScoreboard(container, km)` (shared with the spectator)
- AC: headless-safe; exact strings tested; no emojis.
- Deps: KM wire contract only.

### Batch 4

**WI-20 GameRoom part 3: Kobayashi Maru wiring** (sonnet, L, status todo; HOT `game-room.js`, after WI-16)
- Files: `src/server/game-room.js`, `src/systems/wormhole.js` (`isShipIntangible` adds `|| ship?.withdrawn === true`); test `tests/server/kobayashi-maru-room.test.js` (new).
- Do:
  - `kobayashi_maru` start: heroes (1-3) and transport at `objectivePos`
  - `_stepKobayashiMaru`: waves, warp-in hostiles via `createShip`, transfers, `forcedTarget` proxies, transport damage from projectiles and blasts (outpost hit pattern ~4520), kill scoring, prune (D7), no slow-mo or replay (D8/D31)
  - withdrawal replaces relocation at hyperspace jump completion (RQ5) and the corvette edge rule
  - end goes to `gameover` with `kobayashiMaru.outcome`; `winner = null`
  - serialize the KM wire contract
  - `restartMatch` resets
- AC:
  - a 1-hero all-AI sim runs to `lost` or `withdrew` with no throw
  - a 3-hero sim with forced withdrawal banks survivors
  - the transport destroyed event drops aboard survivors
  - withdrawn ships are skipped by targeting, collisions and hazards
  - 7-ship step average < 8 ms (RQ9)
  - all other mode tests green
- Deps: WI-05, WI-06, WI-11, WI-16.

**WI-23 main.js part 2: Drydock roster rebuild and mission flow** (sonnet, L, status todo; HOT `main.js`, after WI-13)
- Files: `public/js/main.js`
- Do:
  - rebuild `updateLobbyUI` for `#fleet-columns` (F1-F10, B6): `createElement` only, real modules from `drydock-catalog.js`, station joins through `requestStation` (B10), add/remove per alliance, ship info per ship id
  - wire `MissionSelectController`
  - `mission_changed` handling: `playLcarsChirp` and the notice
  - countdown display, `cancel_launch`, abort notice
  - LCARS `syncAll` after rebuild (RQ7)
- AC:
  - `frontend-assets`, `drydock-lcars`, `button-progress` green
  - new tests: 3-column roster for 1v1v1, the roster join sends `join_station` via `requestStation`, the mission change notice
- Deps: WI-03, WI-13, WI-16, WI-19, WI-21.

**WI-24 Renderer part 2: KM visuals** (sonnet, M, status todo; HOT `renderer.js`, after WI-15)
- Files: `public/js/renderer.js`
- Do:
  - transport mesh: reuse the derelict/outpost builder pattern with a civilian palette, hull flicker under 50%, and the transport's own disposal rules
  - transfer beam (one pooled line per holding hero)
  - hostile warp-in flash (reuse the hyperspace exit FX)
  - withdrawn ships hidden without an explosion (RQ2)
  - minimap and 2D fallback draw the transport
- AC: new tests for the transport mesh present/hidden on destroyed, beam pooling, no explosion on withdrawn.
- Deps: WI-15, WI-20 wire contract.

### Batch 5

**WI-26 main.js part 3: KM client wiring** (sonnet, M, status todo; HOT `main.js`, after WI-23)
- Files: `public/js/main.js`
- Do: KM banner and debrief via `km-hud.js`; suppress `#battle-outcome-overlay` in KM; `#btn-km-rematch` sends `restart_match` and `#btn-km-drydock` opens the lobby; withdrawn ship deactivates the station controllers; KM event sounds (reuse existing synth voices).
- AC: new tests for debrief instead of outcome, rematch/drydock buttons, controllers locked on withdrawn.
- Deps: WI-20, WI-25.

**WI-28 Spectator part 3: KM scoreboard** (haiku, S, status todo)
- Files: `public/js/spectator.js`, `public/spectate.html`
- Do: `#spectate-km-scoreboard` via `renderKmScoreboard`; KM debrief replaces the victor overlay.
- AC: new tests.
- Deps: WI-22, WI-25.

**WI-27 Service worker precache** (haiku, S, status todo)
- Files: `public/sw.js`
- Do: add `/shared/alliances/alliance-registry.js`, `/shared/alliances/index.js`, `/js/alliances.js`, `/js/drydock-catalog.js`, `/js/missions.js`, `/js/mission-select.js`, `/js/km-hud.js` to `APP_SHELL_ASSETS`; do not bump `CACHE_VERSION`.
- AC: a test asserts each listed file exists on disk (a missing file would fail SW install).
- Deps: WI-02, 03, 04, 21, 25.

**WI-29 AGENTS.md** (sonnet, M, status todo)
- Files: `AGENTS.md`
- Do: status table rows; architecture lines (`shared/alliances/`, new modules, the stale `ship-hull.js` line); Gotchas:
  - #94: alliance registry and livery keys
  - #95: slim views
  - #96: three-sided formation and `allianceLayout`
  - #97: mission select, the server mode policy and countdown
  - #98: Kobayashi Maru (withdrawn via `isShipIntangible`, no replay)
  - #99: objective proxy and raider pruning
  - #100: bridge combo availability
- AC: accurate against the merged code; no emojis.
- Deps: all code items.

**WI-30 Test run and browser verification** (tester haiku + orchestrator, status todo)
- Run the full suite; then the browser checklist in section 5.
- Deps: all.

**WI-31 (stretch, unscheduled) KM escort-out** (D33). Do it only on user request.

### Batch order and hot-file serialization

| Batch | Items | Notes |
|---|---|---|
| B1 | WI-01, 02, 03, 04, 05, 06, 09, 10, 11 (parallel); then WI-07 | all disjoint files |
| B2 | WI-12, 13, 14, 15, 08, 17 (parallel); then WI-18 after WI-17 | |
| B3 | WI-16, 19, 21, 22, 25 (parallel) | |
| B4 | WI-20, 23, 24 (parallel) | |
| B5 | WI-26, 28, 27 (parallel); then WI-29; then WI-30 | |

Serialized chains:
- `game-room.js`: WI-12, then WI-16, then WI-20
- `main.js`: WI-13, then WI-23, then WI-26
- `index.html` / `style.css`: WI-17, then WI-19
- `renderer.js`: WI-15, then WI-24
- `spectator.js`: WI-14, then WI-22, then WI-28
- `sw.js`: WI-27 only
- `ai-crew.js`: WI-11 only
- `wormhole.js`: WI-20 only

Size total: about 5 L, 13 M, 10 S.

## 5. Test plan

**Unit (pure)**
- WI-02: registry, hue distances, victor labels.
- WI-03: catalog against the constants.
- WI-04: missions.
- WI-05: KM transfer, waves, score, end and determinism.
- WI-06: formation (byte-identical legacy plus new layouts).
- WI-10: combos.
- WI-25: KM strings.

**Server integration**
- WI-09: slim-view equivalence and the 15 KB bench for 3v3 and 2v2v2.
- WI-11: proxy AI 600 ticks.
- WI-12: 3-alliance victory, 2v2v2 4000-tick AI sim, composition caps, validation.
- WI-16: Wave Raid prune, mission change policy, countdown.
- WI-20: KM 1-hero and 3-hero sims, withdrawal, transport loss, 7-ship timing.

**Client (headless / mock DOM)**
- WI-13/23/26: outcome, roster, mission flow, debrief.
- WI-14/22/28: spectator camera, victor, lobby briefing, scoreboard.
- WI-15/24: livery, prune, colours, transport, beams.
- WI-17/18: gunnery enemy resolution, V key, cue.
- WI-21: mission select.
- WI-08: livery hashes.
- WI-27: SW asset existence.

**Regression guards**
- `tests/world/sector-determinism.test.js`, `tests/server/dreadnought-integration.test.js:11`, `tests/server/slice2-wire-efficiency.test.js`, `tests/server/snapshot-broadcast.test.js`, `tests/client/drydock-lcars.test.js`, `tests/physics/slice5-pacing-arena.test.js`, the pinned victor strings, `tests/server/multi-ship.test.js:175/189`.
- Full suite: `npx vitest run --maxWorkers=3`.

**Browser checklist (WI-30)**
- Viewports: 1920x1080 desktop, 1280x720, 1024x768 iPad landscape, 1366x1024 iPad Pro.
- Ship counts 2, 3, 4 and 6 in: 1v1, 2v2, 3v3, 1v1v1, 2v2v2, custom 2v1 and 2v1v1, FFA 3 and 6, coop, Wave Raid (1-3 heroes), Kobayashi Maru (1, 2 and 3 heroes).
- For each, check:
  - Mission Select cards fit and show diagrams; the header pill and CHANGE MISSION work
  - a mission change from a second client plays the chirp and shows the notice on both
  - Fleet & Crew uses 2 or 3 columns with no overflow; join, takeover consent and pending indicator work; add/remove ships; ship info per ship
  - the launch countdown runs and can be cancelled
  - liveries are correct per alliance (sigma teal-green on all 5 hulls); minimap and edge colours
  - Gunnery enemy diagram, SENSOR SWEEP, Helm cue, Engineer combo gating
  - victor banners on clients and `/spectate`
  - `/spectate` lobby briefing and roster
  - KM: transfer beam, banner, waves arriving from several bearings, hyperspace withdrawal banner, corvette edge withdrawal, debrief and spectator scoreboard
  - Wave Raid: raiders hit the outpost and pruned ships disappear
  - frame rate on the iPad tier with 7 ships

## 6. Risks

- `game-room.js` (6256 lines) and `main.js` (3382 lines) are hot. The three-step chains keep each diff reviewable; WI-12 and WI-20 are the largest.
- Determinism: any change to legacy spawn output breaks the golden fixture. WI-06 must be opt-in through `allianceLayout`.
- `withdrawn` through `isShipIntangible` also exempts ships from nebula surges and hazards (intended), but every consumer must also skip withdrawn ships as targets. Test it.
- Performance: KM and Wave Raid can reach 7 ships. Hostiles are capped at 4 and RQ9 is measured before tuning.
- Slim views: a missing field breaks the enemy diagram or the threat warning silently. The consumer-equivalence test is mandatory.
- SW install fails if any precached file is missing. WI-27 runs last and has the existence test.
- Teal sigma vs the mint Helm wedge (about 15 degrees apart) is accepted (D15). Confirm in the browser.
- Mission change by anyone (D20) can be griefed on a LAN. The 1.5 s rate limit and the name in the notice limit this.

## 7. Open decisions for the user (to confirm before the dependent WI)

- Sigma ship names and the exact hex (D14/D15): before WI-02.
- Mission card list, sizes and coop with no card (D21), plus flow and countdown (D22/D23): before WI-04 and WI-12.
- All KM numbers (D26-D32) and escort-out deferral (D33): before WI-05.
- D1-D12 carry over from the first plan and still need confirmation if not already given.

## Test results
- 2026-12-11 22:02, Batch 1 complete (WI-01..07, 09, 10, 11): `npx vitest run --maxWorkers=3` -> 179/179 files, 2621 passed, 1 skipped (the WI-09 2v2v2 bench `it.skip`, waiting on WI-12), 0 failed, 146 s. `sector-determinism.test.js` and `dreadnought-integration.test.js` untouched. The run includes the unrelated uncommitted work in the tree (spectator-*.js, hull-shape, hull-registry, ship-specs and their tests).

- 2026-12-11 ~23:00, after Batch 2: full suite 184/187 files, 2696/2699 passed, 3 failed: (a) slice2 null-pos guard, caused by WI-15's livery-rebuild rule replacing a pre-seeded mesh with no liveryTeam; orchestrator fixed renderer.js (adopt meshes with no recorded livery key), re-run green; (b) slice1-audit-fixes wall-clock `< 5 ms` reroute test, flaky (failed 2/3 then passed 4/4 alone, code under test unchanged); (c) slim-views 2v2v2 bench over budget (WI-09 cycle 1).
- 2026-12-12 ~07:50, Batch 2 complete (incl. WI-09 fix cycle 1): full suite 187/188 files, 2705/2706 passed, 1 failed: slice1-audit-fixes wall-clock `< 5 ms` reroute test (tests/client/slice1-audit-fixes.test.js). It has failed in all 3 full-suite runs since Batch 2 and in 2 of 7 standalone runs, while passing in the Batch 1 full run; the code it times (grid-routing.js) is unchanged. Treated as load-sensitive; awaiting user decision.

## Review notes
(empty)

---

Key files for the orchestrator (absolute):
- c:\Users\steph\OneDrive\Documents\broadside-hyperion\src\server\game-room.js
- c:\Users\steph\OneDrive\Documents\broadside-hyperion\src\server\snapshot-delta.js
- c:\Users\steph\OneDrive\Documents\broadside-hyperion\src\server\app.js
- c:\Users\steph\OneDrive\Documents\broadside-hyperion\src\server\ai-crew.js
- c:\Users\steph\OneDrive\Documents\broadside-hyperion\src\systems\bridge-combos.js
- c:\Users\steph\OneDrive\Documents\broadside-hyperion\src\systems\wave-raid.js
- c:\Users\steph\OneDrive\Documents\broadside-hyperion\src\systems\wormhole.js
- c:\Users\steph\OneDrive\Documents\broadside-hyperion\src\world\sector-generator.js
- c:\Users\steph\OneDrive\Documents\broadside-hyperion\src\combat\weapons.js
- c:\Users\steph\OneDrive\Documents\broadside-hyperion\public\js\main.js
- c:\Users\steph\OneDrive\Documents\broadside-hyperion\public\js\spectator.js
- c:\Users\steph\OneDrive\Documents\broadside-hyperion\public\js\renderer.js
- c:\Users\steph\OneDrive\Documents\broadside-hyperion\public\js\controls-weapons.js
- c:\Users\steph\OneDrive\Documents\broadside-hyperion\public\js\controls-engineer.js
- c:\Users\steph\OneDrive\Documents\broadside-hyperion\public\js\controls-helm.js
- c:\Users\steph\OneDrive\Documents\broadside-hyperion\public\js\textures.js
- c:\Users\steph\OneDrive\Documents\broadside-hyperion\public\js\rocinante-shader.js
- c:\Users\steph\OneDrive\Documents\broadside-hyperion\public\js\nx01-skin.js
- c:\Users\steph\OneDrive\Documents\broadside-hyperion\public\js\ship-specs.js
- c:\Users\steph\OneDrive\Documents\broadside-hyperion\public\js\drydock-ship-info.js
- c:\Users\steph\OneDrive\Documents\broadside-hyperion\public\index.html
- c:\Users\steph\OneDrive\Documents\broadside-hyperion\public\spectate.html
- c:\Users\steph\OneDrive\Documents\broadside-hyperion\public\css\style.css
- c:\Users\steph\OneDrive\Documents\broadside-hyperion\public\sw.js
- c:\Users\steph\OneDrive\Documents\broadside-hyperion\AGENTS.md