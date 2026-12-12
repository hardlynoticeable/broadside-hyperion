# BROADSIDE HYPERION — Complete Infrastructure, Performance & Gameplay Audit

**Date:** December 2026  
**Scope:** End-to-end architectural, networking, 3D rendering, physics/world scaling, visual FX, and LAN-party ("Nerd Club") gameplay audit across `src/` (18 modules) and `public/` (36 client modules).

---

## Executive Summary & Live Empirical Telemetry

**BROADSIDE HYPERION** has an unusually strong foundation: zero-build ES modules, deterministic 60 Hz Newtonian rigid-body physics, an inventive dual-resource conduit matrix with a `WeakMap` topology cache, custom 3D starship meshes across five beloved sci-fi hulls (*Rocinante*, *Nebulon-B*, *Yamato*, *Galactica*, *Enterprise NX-01*), and an adaptive quality manager for tablets.

However, rapid feature evolution over 26+ phases has left behind **structural taxonomy drift**, **over-broad WebSocket snapshots**, **uninstanced 3D scene graphs**, and a **hardcoded 2-ship (`alpha` vs `omega`) 1v1 deathmatch ceiling** that limits both technical scalability and room-scale social energy at a school/club LAN party.

> [!IMPORTANT]
> **Live Node.js 60 Hz Simulation & 30 Hz Wire Profiler Results (`battlestar` vs `dreadnought` active brawl w/ capacitors):**
> - **Steady-State Physics Step (`room.step`):** `1.68 ms` mean (only **10%** of the `16.67 ms` 60 Hz tick budget) — proving massive headroom for 6–8 capital ships and 10x asteroid counts.
> - **Worst-Case Tick Spike (`room.step` max):** **`125.59 ms`** (**7.5x over the 60 Hz budget**, stalling 7 ticks at once), traced directly to `AIEngineer` synchronous 2-tile pair reroute searches on `21x11` random grids after a single conduit tile breaks.
> - **Snapshot Build + Delta Encode (`getSnapshot` + `encode`):** `1.44 ms` per 30 Hz broadcast (`2.36 ms` when a socket needs full JSON) — nearly matching the entire physics simulation cost due to double `JSON.stringify` passes.
> - **Wire Payload Size:** **`168.9 KB`** full snapshot; **`37.5 KB`** mean 30 Hz delta during close combat (**`1,100 KB/s` / `8.8 Mbps` per client**, or **`7.52 MB/s` / `~60 Mbps` across 7 LAN clients**, bursting to **`167.1 KB`** when capacitor charge invalidates the 231-tile grid cache).

---

## 1. Internal Structures, Naming Conventions & Classifications

The codebase originally modeled three generic naval weight classes (`corvette`, `frigate`, `dreadnought`) with procedural superellipse hulls and a `10x10` engineering grid. Now that the roster consists of **five bespoke hero starships** with unique component topologies, many internal classifications and module boundaries actively mislead readers and cause feature-drift bugs.

### 1.1 Mixed Hull Identifier Ontology (Three Incompatible Axes)
Playable ships are keyed under `hullClass` using three different naming schemes simultaneously:

| Current `hullClass` Key | Ontology Axis Used | Canonical Vessel | Drydock `<select>` Label (`index.html`) | `ship-specs.js` Classification |
|---|---|---|---|---|
| `'corvette'` | Generic naval class | MCRN *Rocinante* | `ROCINANTE (CORVETTE / 600 HP)` | `Heavy Frigate / Corvette` |
| `'frigate'` | Generic naval class | EF76 *Nebulon-B* | `NEBULON-B (FRIGATE / 1200 HP)` | `Escort Frigate` |
| `'dreadnought'` | Generic naval class | *Yamato* (2199) | `YAMATO (DREADNOUGHT / 2400 HP)` | `Super Dreadnought` |
| `'battlestar'` | Franchise ship type | BSG-75 *Galactica* | `GALACTICA (BATTLESTAR / 4200 HP)` | `Colonial Battlestar` |
| `'nx01'` | Specific hull registry | *Enterprise* NX-01 | `ENTERPRISE NX-01 (FRIGATE / 1800 HP)` | `NX-Class Warp Cruiser` |

Notice how [index.html](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/index.html#L786-L792) classifies `nx01` as a `FRIGATE` in the dropdown while [ship-specs.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/ship-specs.js#L806-L809) and [nx01-spec.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/nx01-spec.js#L38-L39) classify it as `NX-CLASS WARP CRUISER`. Static HTML in [index.html](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/index.html#L895-L897) also still hardcodes only 3 pills (`corvette`, `frigate`, `dreadnought`), requiring [drydock-ship-info.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/drydock-ship-info.js#L170-L193) to dynamically inject `battlestar` and `nx01` at runtime.

### 1.2 Split Implicit Defaults (`'frigate'` in Gameplay/UI vs. `'corvette'` in Physics)
Because `'frigate'` used to be the middleweight "standard starship," 15+ subsystems silently fall back to `'frigate'` when a hull key is omitted, while core physics falls back to `'corvette'`:
- **Implicit `'frigate'` baseline:** [game-room.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/server/game-room.js#L377-L462) (`drydock`, `createShip`, `FRIGATE_SHIP_KEYS`), [weapons.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/combat/weapons.js#L281-L303) (`WeaponSystem`), [grid-10x10.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/systems/grid-10x10.js#L208) (`getGridConfigForHull`), [ai-crew.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/server/ai-crew.js#L238-L243) (`getHullFlightDoctrine`), [renderer.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/renderer.js#L1177) (`buildShipMesh3D`), [ship-specs.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/ship-specs.js#L956), and [main.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/main.js#L4763).
- **Implicit `'corvette'` baseline:** [rigid-body.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/physics/rigid-body.js#L82-L86) (`new RigidBody(hullClassKey = 'corvette')`) and [constants.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/physics/constants.js#L112) (`getRcsTranslationScale`, `getThrusterMounts`), whereas [hull-shape.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/physics/hull-shape.js#L17) hardcodes `DEFAULT_LENGTH = 300` (the Nebulon-B length).

### 1.3 Five-Way Semantic Overloading of `'dreadnought'`
Whenever a new mechanic debuted on the *Yamato* and later generalized to other ships, its `'dreadnought'` naming stayed behind:
1. **"Any ship with articulated turrets or spinal gun HUD":** `updateDreadnoughtPanel(ship, weapons)` in [controls-weapons.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/controls-weapons.js#L2970) actually updates `#weapons-turret-pips`, `#btn-request-bow-align`, and railgun status rows for **all 5 hulls**.
2. **"Any ship with a dual `21x11` conduit matrix":** `DREADNOUGHT_GRID_LAYOUT`, `DREADNOUGHT_REACTOR_POSITIONS`, and `.dreadnought-grid` across [grid-10x10.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/systems/grid-10x10.js#L80-L105), [controls-engineer.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/controls-engineer.js#L28-L40), and [style.css](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/css/style.css#L2545) are shared by `battlestar`. Line 1852 of [controls-engineer.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/controls-engineer.js#L1852) even computes pool cap via `(this.ship?.hullClass || 'dreadnought') !== 'battlestar' ? 12.8 : 8.8`.
3. **"Any ship with a capsule shield":** `getCapsuleShieldGeometries()` lives inside [yamato-mesh.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/yamato-mesh.js#L607) and is imported by [renderer.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/renderer.js#L144) to build *Nebulon-B* shields.
4. **"Any ship with heavy/articulated weapon wire state":** `serializeHeavyWeapons()` in [game-room.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/server/game-room.js#L4557) is documented as `"Dreadnought-only weapons fields"` while serializing turrets, PDCs, and fixed railguns across every hull.
5. **"Host of core 3D coordinate & turret math":** [dreadnought-spec.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/dreadnought-spec.js#L191-L497) houses engine-wide 3D frame transforms (`bodyToWorld`, `worldToBody`, `getMountFrame`, `turretDesired`, `clampToArc`, `slewToward`) imported by physics, AI, targeting, and other hull specs (and copy-pasted verbatim into [frigate-spec.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/frigate-spec.js#L233-L277)).

### 1.4 Concrete Bugs Caused by Hardcoded `hullClass === '...'` Ladders
Instead of querying a single hull capability descriptor, 20+ files branch on `hullClass === '...'`. When `'nx01'` (shieldless, railgunless, flakless) was added after `'battlestar'`, several `'battlestar'` exclusions were not updated:

> [!WARNING]
> **Active Classification Drift Defects Identified During Audit:**
> 1. **Missing NX-01 Enemy Silhouette ([controls-weapons.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/controls-weapons.js#L6159-L6272)):** `scaleByClass` omits `'nx01'` and `drawEnemyDiagram()` only branches on `isBattlestar`, `isDreadnought`, `isFrigate`, and `else` — causing *Enterprise NX-01* to render on the Gunner's tactical display as a generic *Rocinante* corvette triangle.
> 2. **AI Helper Guards Missing `'nx01'` ([ai-crew.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/server/ai-crew.js#L33-L39)):** `shipHasRailgun(ship)` and `shipHasShields(ship)` check `ship?.hullClass !== 'battlestar'` without excluding `'nx01'` (relying entirely on sub-objects having `hasRailgun: false` / `hasShields: false` populated). Similarly, `selectOptimalSubsystemTarget` ([ai-crew.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/server/ai-crew.js#L799)) can target `weapons_flak` on partial ship mocks if `weapons.hasFlak` is unset.
> 3. **HUD Shield Fallbacks Missing `'nx01'`:** [controls-weapons.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/controls-weapons.js#L5959) (`buildEnemyDamageReport`), [controls-helm.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/controls-helm.js#L2137), and [main.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/main.js#L4932) (`updateIonSurgeUI`, `updateTopHUD` at L5752) check `hullClass !== 'battlestar'` where [renderer.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/renderer.js#L7828) checks both `!== 'battlestar' && !== 'nx01'`.
> 4. **`ShieldSystem` Hardcoded Tables ([shields.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/combat/shields.js#L83-L88)):** `hullScale` omits `'nx01'`, and line 523 assigns `DEFAULT_QUADRANT_SUBSYSTEMS` (which includes `weapons_flak` in the fore quadrant) to hulls other than `'dreadnought'`, leaving `BATTLESTAR_QUADRANT_SUBSYSTEMS` (L34) unused in `applySubsystemHit`.

### 1.5 Outgrown File, Class & Domain Names

| Outgrown Name | Location | Actual Current Responsibility | Recommended Name |
|---|---|---|---|
| `grid-10x10.js` / `ConduitGrid10x10` / `renderMiniGrid10x10` | [grid-10x10.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/systems/grid-10x10.js#L695), [renderer.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/renderer.js#L10986) | Solves `14x10` (140-tile) and dual `21x11` (231-tile) matrices; header comment still claims `10x10 (100 tiles)` | `conduit-grid.js` / `ConduitGrid` / `renderMiniConduitGrid` |
| `ship-hull.js` | [ship-hull.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/ship-hull.js#L1-L21) | Legacy superellipse loft generator; all 5 playable ships now use dedicated mesh modules (`*-mesh.js`), leaving [renderer.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/renderer.js#L1595-L1658) loft code dead in live matches | Retire lofted fallback; move mount helpers to `ship-mesh-utils.js` |
| `shieldCapsule` (on `nx01` & `battlestar` hit lookups) | [constants.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/physics/constants.js#L278), [nx01-spec.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/nx01-spec.js#L31) | Stores physical hull collision capsule (`NX01_HIT_CAPSULE`) on an **unshielded** starship | `hitVolume` / `hitCapsules` (separate from `shieldVolume`) |
| `munitionsDerelict` / `DERELICT_*` | [sector-generator.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/world/sector-generator.js#L435), [game-room.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/server/game-room.js#L4687) | All player-facing HUDs and targeting call it `WEAPONS DEPOT` | `weaponsDepot` (or `munitionsDepot`) |
| `weapons_railgun` / `mainGun` / `isWaveMotionGun` | [weapons.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/combat/weapons.js#L1292), [dreadnought-spec.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/dreadnought-spec.js#L142) | Conflates mount type (fixed spinal vs turret), projectile physics (kinetic slug vs WMG beam), and power node key | `spinalWeapon` `{ kind: 'railgun' \| 'wave_motion', systemKey }` |
| `hyperspace` vs `GO TO WARP` | [hyperspace.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/systems/hyperspace.js), [controls-helm.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/controls-helm.js#L53) | Generic FTL jump state machine; mixes `"HYPERSPACE"` and `"WARP TRANSIT"` across hulls | `ftlDrive` `{ mode: 'jump' \| 'warp', terminology }` |
| `weapons_laser` / `laser_fired` | [weapons.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/combat/weapons.js), [ship-specs.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/ship-specs.js#L874) | Represents pulse lasers (*Nebulon-B*), shock cannons (*Yamato*), kinetic batteries (*Galactica*), and phase cannons (*NX-01*) | `primaryTurrets` / `batteryMounts` with per-hull `fxProfile` |

### 1.6 Inverted `src/` -> `public/js/` Boundary, Duplication & Monolithic Files
- **23 Inverted Server-to-Client Imports:** 10 authoritative server files in `src/` reach directly into `../../public/js/` (`*-spec.js`, `thermal-safety.js`, `asteroid-fracture.js`, `gunnery-targeting.js`).
- **4-Way Spec Duplication:** Ship stats are manually mirrored across `src/physics/constants.js`, `src/combat/weapons.js`, `public/js/ship-specs.js` (1,027 lines), and `public/js/controls-engineer.js` (perimeter system tables).
- **God-Files & Regex-Locked Tests:** [renderer.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/renderer.js) (**480 KB / 12,066 lines**), [controls-weapons.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/controls-weapons.js) (**262 KB / 6,226 lines**), [main.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/main.js) (**235 KB / 5,955 lines**, ~3,400 lines of which is `SoundSynth`), and [game-room.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/server/game-room.js) (**200 KB / 5,058 lines**). Additionally, **31 test files** use `fs.readFileSync` regex assertions against `style.css`, `index.html`, and JS source text (led by [frontend-assets.test.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/tests/client/frontend-assets.test.js)), making CSS/rename refactors brittle until migrated to behavioral assertions.

### 1.7 Recommended Target Taxonomy: Capability-Driven Hull Registry (`shared/hulls/`)
Separate **Hull ID** (`'rocinante'`, `'nebulon_b'`, `'yamato'`, `'galactica'`, `'nx01'`, keeping legacy aliases `'corvette'`/`'frigate'`/`'dreadnought'` at serialization boundaries) from **Role Tier** (`'gunship'`, `'escort'`, `'cruiser'`, `'battleship'`, `'battlestar'`) and compose every behavior from declarative traits:

```mermaid
flowchart LR
  subgraph Shared["shared/ (Served at /shared & Imported by src/)"]
    HR["hull-registry.js (Single Source of Truth)"]
    TK["turret-kinematics.js (3D Frames & Arcs)"]
    CG["conduit-grid.js (14x10 & Dual 21x11)"]
    GT["gunnery-targeting.js & thermal-safety.js"]
  end

  subgraph Traits["Declarative Capability Blocks on Each Hull"]
    T1["hitVolumes: Compound Capsules / OBBs"]
    T2["shields: { enabled, shape, quadrants }"]
    T3["weapons: { batteries, spinalGun, pdcs, tubes }"]
    T4["grid: { topology: 'single_14x10' | 'dual_21x11', poolCap, nodes }"]
    T5["ftl: { enabled, label, rebootScale, audioProfile }"]
    T6["ui: { diagramSvg, povEyes, bsgRadius }"]
  end

  HR --> Traits
  Shared --> Server["src/server + physics + combat"]
  Shared --> Client["public/js/ consoles + renderer + ship-specs"]
```

---

## 2. Network, Serialization & Communication Inefficiencies

### 2.1 Empirical Wire Breakdown (What Is Actually Sent at 30 Hz)
In [app.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/server/app.js#L236-L261), `broadcastSnapshot()` runs at **30 Hz** and sends the **exact same JSON string** to every connected WebSocket: Alpha Helm, Alpha Gunner, Alpha Engineer, Omega crew, uncommitted Drydock browsers, and `/spectate`.

Measured mid-match byte sizes (`battlestar` vs `dreadnought`, live profiler):

| Snapshot Path | Full Size (Bytes) | In `DEFAULT_TRACKED_PATHS`? | Unchanged Hit Rate (Active Combat) | Who Actually Needs It? |
|---|---:|---|---:|---|
| `ships.alpha.grid` + `ships.omega.grid` | **98,588 B** (`2 x 49.3 KB`) | Yes (`markWireImmutable`) | `93.9%–97.6%` (drops to **0%** while capacitors charge!) | **Own-team Engineer only** (0% needed by Helm, Gunner, Enemy, Spectator) |
| `ships.alpha.powerMap` + `ships.omega.powerMap` | **19,722 B** (`2 x 9.9 KB`) | Yes (unmarked -> **2x `JSON.stringify`**) | `96.4%–97.8%` | Full paths (`powerPaths`): **Own Engineer only**; scalar power levels: own crew |
| `ships.alpha.weapons` + `ships.omega.weapons` | **14,200–19,556 B** | **No (sent every tick!)** | **0% (always sent)** | Own Gunner needs cooldowns/orders; renderers only need `[yaw, elev]` angles |
| `sector.asteroids` | **17,172–18,896 B** | Yes (`sector.*`) | `99.9%` (bursts full 18 KB if 1 rock takes 1 dmg or moves >50 m) | Initial geometry (`vertices`, `oreVeins`) needed **once per match** |
| `sector.debrisChunks` | **1,746–3,553 B** | Yes (unmarked -> **2x `JSON.stringify`**) | **0% (drifts every tick)** | Client can integrate deterministic drift locally from `(seed, sector.time)`! |
| `ships.*.thermal` + `shields` + `thrusters` + `drones` | **~7,800 B** | Only `thrusters` & `drones` | `16%–90%` | `thermal` & `drones`: **Own crew only**; enemy only needs shield % & jet bitmask |
| `sector.ionNebulae` + `munitionsDerelict` + `time` | **1,139 B** | Yes (unmarked -> **2x `JSON.stringify`**) | **0% (unrounded timers/pos)** | Everyone, but static radii/positions never change |

### 2.2 Five Major Communication Inefficiencies
1. **Massive Role & Team Over-Transmission (Plus Fog-of-War Leak):**
   - Helm, Gunnery, Drydock browsers, and `/spectate` receive up to **118 KB** of raw Engineering tile objects and BFS path arrays on connect/resync and on every tile rotation, EMP hit, or capacitor tick.
   - **Sensor Blackout Leak ([game-room.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/server/game-room.js#L4245-L4263)):** When an enemy enters an Ion Nebula (`targetAvailable === false`), `updateShipSensorFlags` only flips boolean flags; the server still transmits the enemy's exact `pos`, `vel`, `angle`, `grid`, `drones`, `activeOrders`, and `hyperspace.destinationPos` over WebSockets.
   - During `lobby` and post-match `gameover` replay, live `ships` and `sector` continue serializing at 30 Hz alongside `drydock` / `replayFrame`.
2. **Double `JSON.stringify` Penalty on Guaranteed Cache-Miss Paths ([snapshot-delta.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/server/snapshot-delta.js#L130-L169)):**
   - For every tracked path not marked with `markWireImmutable`, `encode()` calls `JSON.stringify(value)` at line 130 to compare against `stored.get(path)`. Because `sector.time`, `sector.ionNebulae` (unrounded `surgeTimer`), `sector.munitionsDerelict` (unrounded drift `pos`), and `sector.debrisChunks` mutate every tick—and `solvePowerFlow()` allocates a fresh unmarked `powerMap` object every tick—they get stringified **once** to fail the string check, and stringified **a second time** inside `rootCopy` at line 169!
3. **Capacitor Recharge Invalidates All 231 Grid Tiles ([game-room.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/server/game-room.js#L119-L130)):**
   - `gridWireKey` includes `gridR1(t.charge)`. Because capacitors charge continuously at `+5/s`, `0.1`-rounded `charge` flips **up to 10–30 times per second**, invalidating `serializeGridWire` and re-broadcasting the entire **49.3 KB** 231-tile matrix to all 7 clients just to increment two numbers.
4. **Dead `Set` Objects, Duplicate Aliases & Verbose Key-Value Arrays:**
   - `powerMap.powerSideReached` and `coolantSideReached` ([grid-10x10.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/systems/grid-10x10.js#L1450)) contain JS `Set` instances, which `JSON.stringify` silently serializes as empty `{ "N": {}, "E": {}, "S": {}, "W": {} }` dead weight.
   - Duplicate properties abound: `coolant` vs `coolantMap`, `connectedCount` vs `powerConnectedCount`, `reactorCoolantPath` vs `reactorCoolantPaths`, `mainThrottle` vs `mainDrive.throttle`, `turretPitch` vs `weapons.turretPitch`, and Engineer inputs sending both `action` and `actionType`.
   - Ship `pos`, `vel`, `angle`, `omega`, `pitch`, and `rollAngle` ([game-room.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/server/game-room.js#L4350-L4379)) serialize as full 17-digit IEEE-754 floats, and *Galactica*'s 36 turrets repeat 14 JSON property names (`9,778 B`) every 33 ms.
5. **Unthrottled Client -> Server Input Floods:**
   - **Helm ([controls-helm.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/controls-helm.js#L800-L818)):** Thumbstick `touchmove`/`mousemove` and `step(dt)` keyboard throttle ramping (L1502–1532) call `emitHelmInput()` **unthrottled at 60–240 Hz**, sending all 9 axes every mouse/touch sample.
   - **Gunnery ([controls-weapons.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/controls-weapons.js#L1295-L1310)):** `handlePointerFireMove` emits `weapons_input` on every raw `mousemove` without the 30 Hz limiter used by `stepManual()`.
   - *(Note on Replay: `replayBuffer` in [game-room.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/server/game-room.js#L4910-L4998) is already well-designed—it caps at `180–450` stripped frames (`~1.5–3.6 MB` RAM) and streams 1 frame per 30 Hz tick rather than bursting at match end, though `replayBuffer.shift()` should become a ring index and live `ships`/`sector` should be omitted while `replayActive` is true.)*

### 2.3 Better Communication Architecture (`~88%` Bandwidth Reduction)
1. **Split Static Match Manifest from 30 Hz Tick Stream:** Send immutable sector geometry (`asteroids[].vertices`, `oreVeins`, `gravityWells`, `debrisFields`, deterministic `debrisChunks` orbit params, `grid.defaultLayout`) **once** in `match_init` / `welcome`. Clients advance deterministic debris-field drift locally from `sector.time`.
2. **Audience-Scoped Delta Channels:** Build a compact **Public World Frame** (ship poses, rounded `0.1 m` / `0.0005 rad`, turret angle packed arrays, 10-bit RCS firing bitmask, shield quadrant HP, projectiles, events — redacting enemy `pos`/`vel` when `!targetAvailable`), plus small **Team Alpha / Team Omega Crew Overlays** (cooldowns, active orders, thermal, drone states), and send **Tile Mutation Diffs** (`[[r, c, ori, status, emp], ...]`, `< 100 B`) to Engineers instead of `49.3 KB` grid dumps!
3. **Pack Hot Turret/Projectile Arrays as Flat Tuples (or Binary `ArrayBuffer`):** Encoding 36 turrets as quantized `Int16` `[yaw, elev]` pairs + status bitmasks shrinks `ships.alpha.weapons` from **`9,778 B` to `~320 B`** (**30x smaller**). Combined with 30 Hz input coalescing on Helm/Gunnery clients, total 7-client LAN bandwidth drops from **`7.52 MB/s` (`60 Mbps`) to `< 0.7 MB/s` (`< 6 Mbps`)**—rock-solid even on crowded school Wi-Fi.

---

## 3. Ways to Make 3D Rendering Easier, Simpler & Faster

### 3.1 Current Per-Frame Pass & Draw-Call Profile
On a desktop or tablet Helm console with PiPs and `PostFx` enabled ([renderer.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/renderer.js#L3069-L3131), [post-fx.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/post-fx.js#L290-L416)):
- **12 Main Viewport Passes:** `backdrop.scene` + `this.scene` into WebGL2 4x MSAA `HalfFloatType` `_hdrSceneRT` (2 passes) -> Karis bright-pass (1) -> 4 Dual-Kawase downsamples (4) -> 4 tent upsamples (4) -> ACESFilmic composite (1).
- **+4 Helm PiP Scene Passes ([renderer.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/renderer.js#L11268-L11406)):** `renderMultiAnglePips3D` queries `getBoundingClientRect()` mid-frame, flips `cosmicBackdrop` to `'horizon'`, and re-renders **both** `backdrop.scene` and `this.scene` twice more (`dorsal` + `side`) = **3 full scene + backdrop renders every frame**.
- **Synchronous GPU-to-2D Readback Stall ([renderer.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/renderer.js#L11255)):** Whenever a player taps to enlarge a PiP (`.pip-expanded`), `copyPipToMirror` runs `mctx.drawImage(this.canvas, ...)` from the live WebGL framebuffer into a 2D `<canvas>`, forcing synchronous GPU/compositor pipeline flushes every frame.

### 3.2 High-Leverage Rendering Simplifications

| Opportunity | Current Cost in `public/js/` | Simpler & Faster Design | Win |
|---|---|---|---|
| **1. Throttled RenderTarget PiPs (Kill `copyPipToMirror`)** | 3x world+backdrop renders/frame + `2D drawImage(webglCanvas)` stall + `getBoundingClientRect` layout thrash | Render active PiPs at **15–20 Hz** into a `256x192` `WebGLRenderTarget` using the already-baked `skyTarget` cubemap (skipping `backdrop.scene`), and composite onto screen (or expanded PiP rect) with a WebGL quad (`uv.x = 1.0 - uv.x` for mirror) | **-50% to -65% Helm draw calls**, zero 2D readback stalls |
| **2. `InstancedMesh` & Static Asteroid Geometry Merge** | Only **2** `InstancedMesh`es in entire app! 16 asteroids = `~250–350` draw calls (`12–22` child meshes & `6+` new `MeshStandardMaterial`s each, [renderer.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/renderer.js#L6180-L6297)); 50 debris chunks = `150` meshes; 120 rock bits = `120` unique materials; 275 puffs + 150 sparks = `425` individual materials; *Galactica* = `108` turret meshes + `~36` RCS meshes | Merge outcrops/ore/studs into **1 vertex-colored `BufferGeometry` per asteroid** (`16` draw calls instead of `300`); batch rock bits (`1`), debris girders/plates/struts (`3`), sparks (`1`), dust/nebula puffs (`2`), and *Galactica*'s 36 turrets (`3` `InstancedMesh`es: bases, houses, barrels) | Drops world draw calls from **~900+ down to < 60** |
| **3. Unify the 5 Ship Material & Mesh Pipelines** | 5 separate paradigms: *Rocinante* custom GLSL ES 1.00 Blinn-Phong ([rocinante-shader.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/rocinante-shader.js) — ignores PMREM IBL & `PointLight`s!), *NX-01* **16 MB CPU / 21.3 MB VRAM** `2048x1024` `Uint8Array` painter ([nx01-skin.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/nx01-skin.js)), *Yamato*/*Nebulon* `flatShading: true` base64 JS strings, *Galactica* crease-split `flatShading: false` base64 JS (`906 KB` total JS base64 across 4 ships) | Standardize all 5 ships on **`MeshStandardMaterial`** (using `onBeforeCompile` for *Rocinante* procedural trim so it gets PMREM reflections + dynamic lights), convert base64 JS model files to binary `.bin`/`.glb` buffers + pre-baked WebP/PNG atlas for *NX-01*, and extract duplicate decoders into `ship-mesh-utils.js` | Consistent PBR lighting across all hulls, **-20 MB RAM/VRAM**, **-200 ms** cold hitch, much simpler code |
| **4. Pool Scene `PointLight`s** | `triggerShipExplosion3D` ([renderer.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/renderer.js#L8382)) dynamically adds/removes a `THREE.PointLight`, mutating scene light count mid-combat and forcing Three.js to **recompile all `MeshStandardMaterial` shaders** right on the explosion frame | Pre-allocate a fixed pool of `4` permanent scene `PointLight`s initialized at `intensity = 0` (matching the pattern already proven in [wave-motion-fx.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/wave-motion-fx.js#L67-L69)) | **Eliminates explosion frame freeze** |
| **5. Offload Voronoi Fracture & Cap Gunnery Overlay DPR** | Mid-combat asteroid shatter runs `600 samples x 24 trials` + 4–6 mesh clip/weld passes synchronously on main thread ([asteroid-fracture.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/asteroid-fracture.js#L401)); `#weapons-target-canvas` renders full-screen 2D canvas at `min(2, dpr)` even on low quality tiers ([controls-weapons.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/controls-weapons.js#L2740)) | Pre-slice asteroid Voronoi cells lazily during Drydock/match load (or in a Web Worker) and scale `#weapons-target-canvas` with `qualityManager` DPR (`0.75–1.5`) while caching `getElementById` refs in `controls-helm.js` | Zero shatter hitches & faster tablet Gunnery/Helm |

---

## 4. Pushing Limits Further at Little Cost (Optimum Map Size & Scale)

### 4.1 What Is the Optimum Map Size?
Today, `ARENA_RADIUS = 7,875 m` (`15.75 km` diameter, `Z = ±2,250 m`) with ships spawning `6,600 m` apart ([constants.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/physics/constants.js#L78-L84)). Comparing weapon envelopes against Newtonian kinematics reveals an important pacing mismatch:
- **The `5.2%` Brawl-Envelope Paradox:** Primary turret combat (`1,500–1,800 m` range) covers only **5.2% of the arena disk area** ($\pi \cdot 1800^2 / \pi \cdot 7875^2$). Meanwhile, `mainThrust` is **not** scaled by `SHIP_PACING_SCALE = 0.60` and has **no linear velocity cap** (*Rocinante* accelerates at `150 m/s²`, *Nebulon-B* at `105 m/s²`, *Yamato*/*NX-01* at `56.25 m/s²`, *Galactica* at `30 m/s²`). Two ships burning toward each other easily hit `500–900 m/s` closing speed, zipping through the entire `1,800 m` laser window in **2–3.5 seconds** and spending the next 20+ seconds coasting through empty space trying to kill momentum.
- **Recommended Optimum Map Sizes:**
  1. **1v1 Duel Preset (`5,200 m – 6,000 m` radius, `3,800–4,200 m` spawn gap):** Cuts dead opening/turnaround transit time by ~40%, packs existing asteroids into rich tactical cover, and still preserves long sightlines for `4,500–6,750 m` spinal railgun/WMG snipers.
  2. **2v2 / 3v3 Multi-Ship Fleet Preset (`7,500 m – 9,500 m` radius):** The current `7,875 m` arena is actually **ideal for 4–6 ships** contesting 2–3 spread-out sector objectives.
  3. **Soft Inertial Cruise Governor (`350–500 m/s` hull-dependent soft drag knee):** Keep `0–350 m/s` pure frictionless Newtonian vacuum, and apply gentle quadratic thruster back-EMF / micro-dust drag only above each hull's tactical cruise speed (`~320 m/s` Battlestar up to `~520 m/s` Corvette) so high-energy dogfights stay inside weapon & terrain envelopes without losing Newtonian drift!
  4. **Depth-Buffer Fix for Large Arenas:** POV cameras currently use `near = 1–2 m`, `far = 60,000 m` (`30,000:1–40,000:1` ratio in [renderer.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/renderer.js#L5107)), consuming ~15 of 24 depth bits in the first `100 m`. Raising POV `near` to **`3.5–5.0 m`** (still safely inside every ship's shield/bow clearance) quadruples distant Z-buffer precision across `10–20 km` arenas for zero cost.

### 4.2 Limits That Can Scale `3x–10x` at Near-Zero Cost
With a **50-line 3D spatial hash grid (`500 m` cells)** on the server and **`InstancedMesh`** on the client, the following limits can be pushed dramatically on the exact same laptop/tablet hardware:

| Parameter | Current Limit | Low-Cost Target (`3x–10x`) | Why Cost Stays Near Zero |
|---|---:|---:|---|
| **Simultaneous Starships / Teams** | **2 ships** (`alpha`, `omega`) | **6–8 ships** (2v2, 3v3, or Co-Op vs 5 AI raiders) | Cached `solvePowerFlow` + rigid-body physics costs `~0.84 ms/ship`; 6 ships = `~5.0 ms` out of `16.67 ms` budget |
| **Intact Asteroids** | **14–18** | **120–250** (true dense asteroid belts / ring planes) | Spatial hash turns $O(N^2)$ rock checks in [rock-collisions.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/physics/rock-collisions.js#L240-L272) into $O(N)$ (`< 0.2 ms/tick`); merged+instanced rocks = `< 15` draw calls |
| **Dynamic Fracture Shards & Debris** | **120** rock bits + **50** girders | **600–1,000** persistent physical pieces | Single `InstancedMesh` + sleep threshold (`vel < 0.3 m/s` -> asleep) means sleeping debris costs **0 physics CPU** and **1 draw call** |
| **Active Projectiles & PDC Tracers** | **~20–50** | **400–600** (true BSG flak walls & missile swarms) | Packed `Float32`/`Int16` projectile array + 1 instanced tracer mesh + spatial-hashed broadphase |
| **Interactive Orbital Structures** | **1** Weapons Depot | **5–8** destructible stations, sensor relays & warp gates | Static/slow bodies in spatial hash cost microseconds per tick |
| **Spectator Match Replay** | **6–15 s** tail buffer (`180–450` frames) | **Full 10-minute match** scrubbable timeline on `/spectate` | Recording 5 Hz quantized keyframes + events takes only **`~4–6 MB` RAM** for an entire 10-minute battle |

---

## 5. Top 7 Infrastructure Bottlenecks (Ranked)

| Rank | Bottleneck | Measured / Verified Impact | Exact Source Location | Root Fix |
|---:|---|---|---|---|
| **1** | **`AIEngineer` Synchronous 2-Tile Pair Reroute Spikes on Random Dual Grids** | **`15 ms – 125.59 ms` single-tick stall** (up to **7.5x** over `16.67 ms` 60 Hz budget!) | [grid-routing.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/systems/grid-routing.js#L525-L565), [ai-crew.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/server/ai-crew.js#L3267-L3269) | Once *one* non-repairable tile breaks, `gridDamaged` stays `true` forever, making `AIEngineer` unlock every latent random-grid route and then run exhaustive $O(N)$ adjacent-pair searches (~60,000 BFS passes/tick on `21x11`). Restrict pair search to a 2-hop radius around broken/EMP'd tiles and cap evaluations per tick |
| **2** | **Monolithic 30 Hz Broadcast + Double `JSON.stringify` + Capacitor Grid Busts** | **`37.5 KB` avg / `167 KB` burst** (`7.52 MB/s` / `60 Mbps` for 7 LAN clients) + `1.44 ms` stringify CPU | [app.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/server/app.js#L236-L261), [snapshot-delta.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/server/snapshot-delta.js#L130-L169), [game-room.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/server/game-room.js#L119) | Audience-scoped snapshots (strip `grid`/`powerMap` from non-Engineers & enemies), move capacitor `charge` out of `gridWireKey`, pack `weapons.turrets`, memoize `powerMap` |
| **3** | **Helm Multi-Angle PiP Triple Render & `2D drawImage` Framebuffer Readback** | **3x scene+backdrop passes/frame** (16 total passes w/ PostFx) + GPU pipeline sync stall on expanded PiP | [renderer.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/renderer.js#L11239-L11406) | Render PiPs at 15–20 Hz to a low-res `WebGLRenderTarget` against `skyTarget` cubemap; mirror via GPU quad UV flip |
| **4** | **Uninstanced 3D World & Multi-Part Turrets (`~900+` Draw Calls)** | Hundreds of per-object draw calls & unshared `MeshStandardMaterial`s on tablets/integrated GPUs | [renderer.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/renderer.js#L6119-L7178), [galactica-mesh.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/galactica-mesh.js) | Merge static asteroid sub-parts; convert rock bits, debris chunks, puffs, sparks, and *Galactica*'s 36 turrets to `InstancedMesh` |
| **5** | **Mid-Combat Frame Hitch Triplet (Explosion `PointLight` + Voronoi Slicing + Input Floods)** | Global shader recompile on ship explosion; CPU mesh-clipping spike on rock break; `60–240 Hz` WS input spam | [renderer.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/renderer.js#L8382), [asteroid-fracture.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/asteroid-fracture.js#L401), [controls-helm.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/controls-helm.js#L800) | Pool permanent `PointLight`s; worker/pre-baked Voronoi fragments; 30 Hz client input coalescing |
| **6** | **Cold-Start Memory & Precache Weight (`nx01-skin.js` + Base64 Models + SW)** | **16 MB CPU + 21.3 MB VRAM** procedural *NX-01* atlas (~200 ms stall) + **6.8+ MB** synchronous SW install | [nx01-skin.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/nx01-skin.js), [sw.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/sw.js#L11-L82) | Pre-bake *NX-01* atlas texture offline; store model geometry as binary `.bin`/`.glb`; lazy-cache non-shell assets in `sw.js` |
| **7** | **God-Files & 31 Regex-Coupled Source-Text Tests** | Slows iteration and causes false test breakages on CSS/module cleanup | [renderer.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/renderer.js), [main.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/main.js), [frontend-assets.test.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/tests/client/frontend-assets.test.js) | Split audio synth, serializer, hull registry, and 2D fallback; migrate `readFileSync` CSS regex tests to DOM state assertions |

---

## 6. Suggestions for Better Visual Effects & Physics

### 6.1 Shadows That Actually Look Sharp in Deep Space (Without Tanking FPS)
Currently **zero shadow maps** are enabled anywhere in [renderer.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/public/js/renderer.js#L2747-L2761)—so *Galactica*'s flight pods, *NX-01*'s warp nacelles, and *Yamato*'s superstructure cast no self-shadows, and flying behind a 360 m asteroid leaves the ship brightly lit by the directional sun. A single world-wide `15 km` shadow map would look terrible (`~15 m` blurry texels), so use a **two-tier space shadow technique**:
1. **Tight Target-Locked Self-Shadow Map (`1024x1024` or `2048x2048` `PCFSoftShadowMap`):** Lock the key `DirectionalLight`'s orthographic shadow frustum (`±350 m`) onto the currently viewed starship (and update at 30 Hz, disabled on `low`/`minimal` quality tiers). That yields **`~0.3 m` razor-sharp self-shadows** across turrets, trenches, flight pods, and nearby docking/collision rocks for just 1 shadow pass of 1–3 meshes!
2. **Analytic Asteroid Eclipse Shadowing (Zero Extra Render Passes):** Pass the nearest 2–4 asteroid `(pos.xyz, radius)` spheres as a tiny uniform array (or compute per-ship key-light occlusion factor on CPU!) so flying into an asteroid's umbral cone smoothly dims directional sunlight to `0%`, making the ship's glowing windows, RCS cold-gas plumes, and navigation strobes pop dramatically in dark eclipse!

### 6.2 Better Asteroid & Collision Physics
1. **Compound Hull Hit Volumes (Fixing 2.5x–3.7x Capsule Misfits):**
   In [hull-shape.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/physics/hull-shape.js#L27-L44), 4 hulls use a single circular cylinder-capsule along X (`corvette` uses a `41.4 m` sphere that exaggerates its `13.8 m` height by **3.0x**; `nx01` uses a `124 m`-thick capsule that exaggerates its flat `33.2 m` saucer height by **3.73x** and fills empty air between the nacelles; `battlestar` exaggerates vertical thickness by **2.52x**; `frigate` fills the empty L-spar notch). Replace the single segment with **2–4 compound primitives per hull** (e.g., an oblate saucer disc + 2 nacelle capsules for *NX-01*; main fuselage + 2 flight-pod capsules for *Galactica*; dorsal hull + vertical fin capsule for *Nebulon-B*). Cost: `< 10 microseconds/tick`, and railgun shots can now genuinely thread under *Nebulon-B*'s neck or between *Enterprise*'s warp nacelles!
2. **Full 3D Rotational Collision Torque & Hull Scraping FX:**
   [collisions.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/physics/collisions.js#L102-L125) currently computes impulse torque strictly in 2D XY (`rAx * ny - rAy * nx`), imparting **zero `pitchOmega` or `rollOmega`** when a rock or ramming ship clips a dorsal bridge, ventral fin, or outboard wing pod! Upgrading to full 3D $\Delta \vec{\omega} = \mathbf{I}^{-1}(\vec{r} \times \vec{J})$ across yaw, pitch, and roll—paired with **continuous oblique scraping spark showers + metallic hull-groan audio synthesis** during sliding contacts—makes collisions visceral and physically authentic.
3. **Multi-Sphere / OBB Rock Contacts, Sleep Damping & "Kinetic Billiards":**
   - Give elongated Voronoi fragments a **2-sphere capsule or OBB proxy** + subtle angular/linear micro-damping with a **sleep threshold** (fixing the bug in [rock-collisions.js](file:///c:/Users/steph/OneDrive/Documents/broadside-hyperion/src/physics/rock-collisions.js#L243) where woken rocks stay permanently awake forever).
   - **Volatile Ore-Vein Cleaving & Black-Hole Tidal Shattering:** Asteroids already generate `oreVeins`! Let pinpoint railgun/laser hits on glowing ore fissures trigger an explosive thermal cleave that launches high-speed shrapnel cones, and let rocks dragged inside a black hole's inner Roche radius tidally fracture and slingshot out as deadly hyper-velocity meteor streams.

### 6.3 Localized Shield Ripples, Persistent Battle Scars & Speed Feel
- **Shader Shield Impact Ripples:** Replace whole-quadrant uniform opacity blinks with a 4-hit ring buffer uniform `uImpacts[4]` (`vec4(localHitDir, age)`) on the shield material so laser volleys splash expanding hexagonal energy ripples right at the 3D impact point and railgun penetrations punch a jagged flickering hole through the shield shell.
- **Persistent Glowing Hull Scars & Venting Subsystems:** Track the last 6–8 heavy hull impacts in ship-local coordinates to render glowing molten armor gouges, trailing atmosphere/plasma leaks, and localized electrical arcs over broken subsystems (`0 HP` turrets/jets).
- **3D Star-Dust Velocity & Drift Motes:** Render a small wrapping `200 m` camera-local `Points` box of subtle space-dust motes stretched by $-\vec{v}_{\text{ship}}$. Right now, in deep space, players struggle to feel whether they are drifting sideways at `30 m/s` or `450 m/s`—local star-dust streaks instantly make Newtonian drift intuitive to teenagers on their very first match!

---

## 7. Number-One Gameplay Suggestion for Nerd Club

> [!TIP]
> ### #1 Recommendation: Unlock **Multi-Ship Squadrons (`2–6 Ships`) + Dynamic "Sector Crisis" Co-Op & Objective Modes** (Paired with 3-Role Bridge Combos)

### Why This Changes Everything for Nerd Club
Picture a Friday afternoon at Nerd Club: **10 to 15 excited kids** walk in with laptops and tablets while `/spectate` glows on the classroom projector with the soundtrack booming.

Right now, `TEAMS = ['alpha', 'omega']` hardcodes the entire application to **at most 2 ships (6 players maximum)** in a **pure 1v1 Deathmatch** with no mid-match objectives:
1. **Half the club sits waiting on the sidelines** whenever 8, 10, or 14 kids show up—or if 3–4 friends want to play *together* on the same side, someone has to play alone against them or fight bots in a plain duel.
2. **Skill gaps end 1v1 matches too abruptly:** In pure 1v1 deathmatch, the club's veteran crew deletes a rookie crew in 60 seconds, whereas cooperative challenges or multi-ship chaotic brawls keep everyone laughing, cheering, and alive in the action.
3. **Our live profiler proved the server already has the CPU headroom:** At `1.68 ms/tick` for 2 ships, a single Node.js laptop can effortlessly run **6 to 8 capital ships at 60 Hz** (`~5 ms/tick`) once snapshots are team-scoped!

### How "Squadrons & Sector Crisis" Plays in the Room

```mermaid
flowchart TD
  Lobby["Nerd Club Drydock (3 to 18 Players Drop In)"]
  Lobby --> ModeA["Co-Op Bridge / Fleet Defense ('Kobayashi Maru')"]
  Lobby --> ModeB["2v2 / 3v3 Squadron Objective Brawl"]
  Lobby --> ModeC["3- or 4-Ship Chaos Free-For-All"]

  ModeA --> Obj1["1–3 Player Crew Ships Defend Crippled Science Station vs Escalating AI Raider & Boss Yamato Waves"]
  ModeB --> Obj2["Contest Active Sector Crises: Sensor Relay + Unstable Core Salvage + Convoy Escort"]
  ModeC --> Obj3["King-of-the-Anomaly shrinking arena on the Big Projector (/spectate)"]
```

1. **Flexible `1–6` Ship Seating (No Kid Left Out, 3 to 18 Players):**
   - **3–4 kids?** Crew one hero ship together (or two 2-player gunships with AI Auto-Crew filling the 3rd seat) in **Co-Op Wave / Boss Raid Mode** (*"Defend Outpost Hyperion against 5 escalating Cylon / Pirate waves culminating in a Boss Super-Dreadnought"*). Nothing gets a nerd club screaming louder than barely surviving Wave 5 at 4% hull with reactor meltdown ticking down on the big projector!
   - **9–18 kids?** Launch **2v2 or 3v3 Squadron Battles** (or a **4-Ship Free-For-All**)! Suddenly ship classes unlock true **fleet teamwork**: a nimble *Rocinante* darts into an Ion Nebula to spot targets and screen torpedoes with its 6 PDCs while calling out fire missions for an allied *Yamato* sniper or *Galactica* brawler!
2. **Dynamic Mid-Match "Sector Crises" (Breaking Empty-Space Jousts):**
   Every 90 seconds, spawn a high-stakes tactical objective broadcast on `/spectate` and all bridge consoles:
   - **Subspace Sensor Array:** Holding `< 400 m` station-keeping for 15 s reveals all enemies hiding inside Ion Nebulae and supercharges team torpedo locks.
   - **Unstable Antimatter Core / Crippled Escape Pod:** Helm must hold `< 150 m` relative velocity `< 15 m/s` while **Engineer** routes surplus coolant to stabilize the transfer and **Gunner** shoots down incoming torpedoes—rewarding an instant `+25%` hull repair, drone rebuild, or temporary **200% Overdrive Surge**.
3. **Force-Multiplier Inside Each Ship — Synchronized 3-Role "Bridge Combos" & Engineer Battle Strip:**
   Right now, Engineering is an opaque 2D puzzle screen completely cut off from the 3D battle, and Helm/Gunnery rarely *need* verbal countdowns. Add a narrow **live external hull-cam / incoming-threat strip** at the top of the Engineer matrix plus **three verbal 3-station "Bridge Combos"** that require two or three crewmates acting within a 3-second window:
   - **"OVERCHARGE SPINAL SHOT":** Engineer primes a Capacitor Surge -> Helm aligns bow within `±3°` -> Gunner releases within a 2.5 s sync window for a **1.5x shield-shattering hyper-velocity shot** (with massive dramatic audio & projector callout!).
   - **"EMERGENCY COOLANT VENT / FLARE":** When a homing torpedo swarm locks on, Engineer vents a heated coolant bank while Helm kicks hard evasive RCS strafe—blossoming a decoy thermal cloud in space that breaks torpedo locks!
   - **"ACTIVE SENSOR PING":** Engineer pulses reactor power to sensors while Gunner sweeps the nebula azimuth to momentarily silhouette a hidden ship with a submarine-style sonar *"PING!"* across every speaker in the room.

### Recommended Rollout Order
1. **Phase A — Clean Foundation & Smooth LAN Wi-Fi:** Audience-scoped snapshots + capacitor/turret wire packing (`-88%` bandwidth), `AIEngineer` local pair-search cap (eliminating the `125 ms` tick spike), and pooled explosion `PointLight`s.
2. **Phase B — Unified Hull Registry & `InstancedMesh` Pass:** Consolidate the 5 ships into `shared/hulls/` (fixing the *NX-01* bugs and compound hit volumes) and batch rocks/debris/turrets (`~900 -> <60` draw calls) + throttled `RenderTarget` PiPs.
3. **Phase C — Nerd Club Multiplier:** Replace hardcoded `['alpha', 'omega']` with dynamic `shipsById` (`2–6` ships, configurable team alliances), add **Co-Op Wave Raid + Sector Crisis Objectives**, and wire the **3-Role Bridge Combos** + full-match `/spectate` highlight timeline.
