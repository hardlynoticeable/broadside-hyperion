# Spec: Enterprise NX-01 — 5th playable hull (`nx01`, frigate weight class)

Repo: /home/stephen/Projects/broadside-hyperion. Read AGENTS.md first (huge; Gotchas #54, #71, #74, #75, #76, #79, #82 are the relevant precedents —
the Battlestar Galactica addition (#82) is the closest template: grep `battlestar` across src/ public/js/ tests/ to find every place a hull class is wired).

IMPORTANT: the working tree has UNCOMMITTED user work (manual gunnery: public/js/manual-gunnery.js, edits in controls-weapons.js, main.js,
renderer.js, index.html, style.css, sw.js, game-room.js, AGENTS.md). Never revert, reformat or `git checkout`/`git stash` anything. Never commit.

## What the user asked for (verbatim intent)
"Add the Enterprise NX-01 as an additional frigate (the version with the phase cannons (use lasers) and photonic torpedoes (use torpedoes)).
Do not use flak cannons or shields. Give the ship maneuverability comparable to the Yamato, rename the Hyperspace control to 'Go to Warp'.
Give it 125 torpedoes, but make them half the damage of the Rocinante's torpedoes (with no cooldown)."

## Design decisions (settled — do not re-litigate)
- New hull class key `nx01`. Existing `frigate` (Nebulon-B) is untouched. Display name in drydock select: `ENTERPRISE NX-01 (FRIGATE / 1800 HP)`.
  Ship class label wherever hull names are shown: `NX-CLASS` / registry `NX-01`.
- Canonical size: length 225 m, width 135 m (saucer incl. nacelles), height 33 m. Hit shape `capsule`, radius 62, tipHalfLength 112
  (`NX01_HIT_CAPSULE`), used for projectile hits/contacts only (no shield).
- Survivability: `maxHullHp: 1800`, `armor: 90`, NO SHIELDS (`hasShields: false`, ShieldSystem behaves exactly like the battlestar's: maxHp 0,
  hp 0, systemOnline false, 100% leak to hull). No `conduitDamageThreshold`/`hardwareDamageScale` overrides (defaults).
- Maneuverability comparable to the Yamato: `mass: 5120`, `mainThrust: 288000`, `rcsThrust: 72000`, `maxManualYawRate/Pitch/Roll: 0.18/0.16/0.295`,
  `maxAutoOrientYawRate/Pitch: 0.18/0.16`, `stackGimbalTorque: true`. Inertias = Yamato's inertias scaled by `225/333`
  (Gotcha #76 physics-preservation rule: torques grow with L, so scale I by L ratio): i.e. momentOfInertia = (225/333) * DREADNOUGHT_SCALE * ((1/12)*5120*(140^2+20^2)),
  pitchInertia likewise with 22, rollMomentOfInertia = (225/333) * DREADNOUGHT_SCALE * 860000. Place RCS mount coordinates / main drive position
  proportionally to length so torques scale as in the Yamato. `maxReactorPower: 8.8`. `hasHyperspace: true` (default reboot timings, no scale).
- Weapons:
  - Phase cannons = LASER TURRETS (articulated, like the Nebulon-B's `FRIGATE_TURRETS` mechanism, Gotcha #75/#79), 4 mounts sharing the single
    `weapons_laser` grid system (`t.hardware === this.laserHardware` pattern):
    `phase_dorsal_fwd` (dorsal saucer, forward, restYaw 0, yawHalfArc 110°, elev 2°..85°),
    `phase_ventral_fwd` (ventral saucer, forward, normal -Z, same arcs),
    `phase_dorsal_aft` (dorsal saucer aft, restYaw π, yawHalfArc 100°),
    `phase_ventral_aft` (ventral secondary hull aft, restYaw π, normal -Z, yawHalfArc 100°).
    Use the frigate turret ballistics numbers (damage, cooldown, heat, lifetime, slew; ~1600 m max range). Mount positions must sit on the
    procedural hull surface (agent B builds the mesh and must keep mounts consistent; put the authoritative coordinates in the spec module).
  - Photonic torpedoes = TORPEDOES. `maxTorpedoes: 125` (initial magazine 125; resupply cap stays `maxMagazine + 6`). `torpedoDamageMultiplier: 0.5`
    (Rocinante uses 1.0, base 400 → 200; heavy/EMP/swarm modules also halve). `torpedoCooldownSec: 0` (reuse `CORVETTE_TORPEDO_COOLDOWN_SEC` semantics).
    Two bow tubes on the secondary hull/saucer front, ±45° forward launch cone (same as other hulls, Gotcha #79), `torpedoTubes` + `torpedoConeHalfAngle`.
    Check torpedo thermal/heat per shot does not make 0-cooldown launches pathological; if per-launch heat exists keep it as for the corvette.
  - NO railgun / main gun: `hasRailgun: false`, `mainGun: null` (battlestar pattern: railgun UI, threat warning, AI, bow-align all suppressed).
  - NO flak: `hasFlak: false`, no `pdcMounts`, no `dualFlak`. `getFlakStatus` reports offline/absent, `fireFlak` never fires, AI never flaks,
    Gunnery hides/disables flak (like corvette hides lasers via `hasLasers`). Serialize `hasFlak: false` only when false (like `hasShields`).
- Engineering grid: standard 14x10 `ConduitGrid10x10` (hand-drawn default layout / random per-match layout via grid-generator must both work).
  `disabledSystems` for nx01 = `weapons_flak`, `weapons_railgun`, `shields_fore`, `shields_aft`, `shields_port`, `shields_starboard`
  (corvette pattern `getDisabledSystemsForHull` in grid-10x10.js, so routing, boosts, drones, grid-generator, AI and the Engineer canvas `N/A / UNEQUIPPED` all follow).
  Active: weapons_laser, weapons_torpedo, hyperspace, rcs_thrusters, main_drive.
- Warp: the hyperspace system is unchanged mechanically, but for nx01 every player-facing "Hyperspace" control label reads `GO TO WARP`
  (Helm `#btn-hyperspace` idle text; charging/abort/rebooting states use warp wording, e.g. `WARP CHARGING X%`, `DROP OUT OF WARP`-style abort if an abort label exists,
  `WARP DRIVE REBOOT`), the Helm hyperspace status banner, the Engineering perimeter box label (`WARP` instead of `HYPER`), drydock ship database text.
  Other hulls keep "Hyperspace" exactly as now (tests pin strings). Internal keys (`hyperspace`, `toggleHyperspace`, events) stay unchanged.
- AI: `HULL_FLIGHT_DOCTRINES.nx01` — capital-ship calm steering like frigate/dreadnought (no tactical strafe), bow-facing torpedo priority (it has
  no railgun, so do not wait for railgun alignment), lasers via turrets, uses hyperspace like other hulls; `AIWeapons` fires torpedoes freely
  (0 cooldown — but still human-paced by the 0.6 s gunner decision interval, Gotcha #66; launch at most one torpedo per decision); never flak;
  `AIEngineer`/`selectStrategicEngineerBoosts` must skip disabled systems; `selectOptimalSubsystemTarget` against an nx01 must not pick flak/railgun/shields.
- Everything branches on capability flags (`hasShields`, `hasRailgun`, `hasFlak`, `hasLasers`, `hullClass === 'nx01'` only where unavoidable).
  Watch the trap from Gotcha #76/#82: `hitShape === 'capsule'` or `turrets` must NOT classify a hull as dreadnought.

## Split
### Agent A — gameplay / shared spec (server, physics, combat, grid, AI, specs, tests)
1. New pure shared module `public/js/nx01-spec.js` (no three, no DOM): `NX01_DIMS`, `NX01_SCALE` if useful, `NX01_HIT_CAPSULE`, `NX01_TURRETS`
   (with `normal`, `pivot`, `trunnion`, barrel length for muzzle, arcs, `systemKey: 'weapons_laser'`), turret ballistics constants,
   `NX01_TORPEDO_TUBES`, `NX01_TORPEDO_MAX = 125`, `NX01_TORPEDO_DAMAGE_MULT = 0.5`, `NX01_TORPEDO_COOLDOWN_SEC = 0`, `NX01_ARMAMENT`,
   `NX01_RCS_MOUNTS`/main-drive position if the hull class table needs them, `NX01_POV_EYES` (bridge dome top of saucer: helm ~ (x 62, z 16), weapons ~ (x 58, z 17)),
   `NX01_HAS_HYPERSPACE = true`, `NX01_WARP_LABEL = 'GO TO WARP'`.
   Hull layout in physics body frame (+X bow, +Y starboard, +Z dorsal), origin at CoM: saucer = elliptic disc centred x +40, radius-x 72, radius-y 67,
   thickness 14 at rim edge → 22 at centre, z from -8 to +14; bridge dome at (62, 0, 16); secondary/engineering hull = tapered body below and behind
   saucer from x -10 to x -112, z ~ -10 .. +2, width ~36; impulse engines at the saucer aft edge (-30, ±14, 4); two nacelles on pylons:
   nacelle axes at y ±52, z -12, from x -112 to x -20, radius 7; pylons from the engineering hull sides sloping down-out; red Bussard collectors at the nacelle fronts; deflector dish at front of
   the secondary hull under the saucer (~ (20, 0, -12)). Mounts: dorsal turrets on saucer top (z ≈ +13), ventral fwd under saucer (z ≈ -9), ventral aft under engineering hull (z ≈ -14).
   Torpedo tubes: (30, ±6, -10) on the leading edge of the secondary hull below the saucer, firing +X.
2. `src/physics/constants.js`: `HULL_CLASSES.nx01` per the decisions above (+ any `RCS_TRANSLATION_SCALE` entry: use 0.55 like the dreadnought,
   + `SHIP_EXPLOSION_SPECS.nx01` ≈ frigate's), `hasShields: false, hasRailgun: false, hasFlak: false, mainGun: null`.
3. `src/physics/hull-shape.js`, `src/physics/rigid-body.js`, `src/physics/auto-dodge.js` as needed (capsule, no special cases at call sites).
4. `src/combat/weapons.js` (turrets, no railgun, no flak, torpedo multiplier/cooldown/tubes/magazine), `src/combat/shields.js` (shieldless like battlestar).
5. `src/systems/grid-10x10.js` (disabled systems), `src/systems/grid-generator.js` (must skip disabled systems; verify `createMatchGridLayout('nx01', seed)` succeeds),
   `src/systems/grid-routing.js` (topology cache keys still distinct), `src/systems/drones.js`, `src/systems/hyperspace.js` if hull-gated.
6. `src/server/game-room.js`: accept `nx01` in drydock hull selection/validation, createShip, serializeShip (`hasShields:false`, `hasRailgun:false`, `hasFlak:false`),
   flak/railgun handlers reject cleanly, torpedo orders work with 125 magazine & 0 cooldown, replay serialization.
7. `src/server/ai-crew.js`: doctrine + gating as above.
8. `public/js/ship-specs.js`: `SHIP_SPECS.nx01` dossier (pinned against src by tests/client/ship-specs.test.js — extend that test), warp wording.
9. Any other `src/` or pure shared `public/js/*-spec.js`/`gunnery-targeting.js`/`threat-warning.js`/`manual-gunnery.js` place where hull lists or flags are enumerated
   (grep `battlestar` and `'frigate'`). `manual-gunnery.js` `getLaserBearing`: 4 nx01 turret units (labels e.g. `DF`, `VF`, `DA`, `VA`).
10. Tests: new `tests/combat/nx01.test.js` (hull numbers, rates equal Yamato's, inertia scaling, no shields leak to hull, no flak fires, no railgun,
    turrets fire within arcs from muzzles, 125 torpedoes, damage 200 for standard torp, consecutive launches with 0 cooldown, ±45° cone),
    `tests/systems/nx01-grid.test.js` (disabled systems, default + 30 random seeds pass verification, 5 active systems connected),
    `tests/server/ai-nx01.test.js` (AI duel nx01 vs frigate for a few thousand ticks: no exceptions, torpedoes launched, no flak/railgun events from nx01,
    nx01 ship never `NaN`), plus a GameRoom integration check that a player can select `nx01` in drydock and it serializes the flags.
Do NOT touch client rendering/UI files (renderer.js, *-mesh.js, controls-*.js, main.js, index.html, style.css, drydock-ship-info.js, ship-viewer-3d.js) — agent B does those.
Verification: `npx vitest run` full suite must pass (if the machine is slow, `--maxWorkers=3`). Report any pre-existing failures separately with evidence
(run them on the untouched code via the failing test's own assertions; do not stash).

### Agent B — client (mesh, renderer, consoles, drydock, sw, docs)
1. `public/js/nx01-mesh.js`: procedural low-poly NX-01 built in code from `nx01-spec.js` geometry (no external asset exists in the repo — build it
   like `rocinante-mesh.js`): elliptical saucer with the characteristic aft notch/cut-out and raised centre, bridge dome, impulse deck, engineering
   hull, deflector dish (glowing blue-white emissive), two warp nacelles on swept pylons with blue emissive grilles and red/orange Bussard caps,
   hull panel tint (Starfleet light grey-silver with darker panel lines via vertex colours or a small procedural shader; team livery accent stripe
   per team like other hulls), registry decals optional. Target ~2,000–5,000 triangles. Articulated phase cannon turrets (yawGroup/elevGroup/barrel tips)
   at `NX01_TURRETS` mounts, `buildNx01Turrets`, `applyTurretPoses`-compatible; torpedo tubes. `sampleNx01Surface` raycaster for flush RCS pods
   (Gotcha #60) and nav lights. Must be headless-safe for Vitest (pure three geometry, no DOM/canvas).
2. `public/js/renderer.js`: `buildShipMesh3D('nx01', team)`, BSG_HULL_RADII, POV eyes, explosion scales/lengths, turret pose sync from
   `ship.weapons.turrets`, muzzle flashes from `elevGroup.matrixWorld`, NO shield meshes for nx01 (battlestar pattern), no flak flashes,
   engine glow/plumes from impulse engines; warp nacelles may glow brighter while hyperspace charging (optional nicety). 2D fallback draw.
3. `public/js/controls-helm.js`: `#btn-hyperspace` text = `GO TO WARP` (and warp wording in each state) when own hull is `nx01`; status banner in
   `main.js` `updateHyperspaceUI` likewise. Other hulls unchanged.
4. `public/js/controls-weapons.js`: no railgun row/flak row for nx01 (reuse the battlestar/corvette suppression via flags: `hasRailgun === false`,
   `hasFlak === false`), turret pips if the turret pip display is generic, enemy diagram shows nx01 sensibly (no shields, `PHASE CANNONS`
   label for lasers, `PHOTONIC TORPEDOES` label optional), torpedo magazine shows 125.
5. `public/js/controls-engineer.js`: perimeter label `WARP` for hyperspace on nx01; disabled systems render N/A (should already work via disabledSystems).
6. `public/index.html` drydock `#alpha-hull-select` / `#omega-hull-select` option `<option value="nx01">ENTERPRISE NX-01 (FRIGATE / 1800 HP)</option>`;
   `drydock-ship-info.js` + `ship-viewer-3d.js` `VALID_HULLS` + dossier display (`GO TO WARP` / warp drive wording).
7. `public/sw.js`: add `/js/nx01-spec.js`, `/js/nx01-mesh.js` to APP_SHELL_ASSETS (do not bump CACHE_VERSION).
8. Client tests: `tests/client/nx01-mesh.test.js` (mesh builds headless, triangle budget, turrets present & mounts within 1.5 m of the hull surface,
   no shield group children, RCS pods flush), `tests/client/nx01-ui.test.js` (warp label for nx01, Hyperspace label unchanged for frigate,
   drydock option present, sw assets), extend existing hull-enumeration tests if they list all hulls.
9. AGENTS.md: add a row to the status table and a new Gotcha `### 90. Enterprise NX-01 ...` documenting the numbers, flags and files
   (keep the style of #82). Append only; do not edit the uncommitted manual-gunnery text.
Verification: full `npx vitest run` passes.
