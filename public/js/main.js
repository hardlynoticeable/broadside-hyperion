/**
 * BROADSIDE HYPERION — Main Client Application & Station Router
 *
 * Coordinates WebSocket connection, 30Hz snapshot ingestion with 60FPS client-side
 * dead-reckoning interpolation, procedural Web Audio sound synthesis, diegetic station
 * consoles (Helm, Weapons, Engineer), and Lobby / Drydock fleet configuration.
 */

import { HelmController, usesWarpWording } from './controls-helm.js';
import { WeaponsController } from './controls-weapons.js';
import { EngineerController } from './controls-engineer.js';
import { SpaceRenderer } from './renderer.js';
import { initPwa } from './pwa.js';
import { DrydockLcarsController } from './drydock-lcars.js';
import { DrydockShipInfoController } from './drydock-ship-info.js';
import { applyReplayFrameToSector, applyAsteroidMotion } from './replay-sector.js';
import { SnapshotDeltaDecoder } from './snapshot-delta.js';
import { SnapshotInterpolator } from './snapshot-interpolator.js';
import { evaluateRailgunThreat } from './threat-warning.js';
import {
  QualityController, detectTabletDevice, getDefaultQualityStorage, loadQualityPrefs, saveQualityPrefs,
  parseQualityUrlOverride, frameCapMinIntervalMs, shouldRenderFrame, FrameCapGate,
} from './quality-manager.js';
import {
  getShipAlliance,
  getHostileShips,
  getShipDisplayName,
  isWinner,
  getVictorLabels,
} from './alliances.js';
import {
  getHullDescriptor,
  hullHasHyperspace,
  hullHasRailgun,
  hullHasShields,
  isHull,
  hullCap,
} from '../../shared/hulls/hull-registry.js';

/** Class tag badge text: registry `ui.classTag`; unknown hulls keep the raw uppercased string. */
function formatHullClassTag(hullClass) {
  const raw = typeof hullClass === 'string' ? hullClass.toUpperCase() : '';
  return hullCap(hullClass, 'ui.classTag', raw);
}
import { getHullOptionLabel } from './drydock-catalog.js';
import { getShipSpec } from './ship-specs.js';
import { createHullOutlineSvg, updateHullOutlineSvg } from './hull-diagram.js';

import {
  VOICE_ALERT_IDS,
  WMG_CHARGE_WATCHDOG_MS,
  mainGunChargeLevels,
  SoundSynth,
} from './sound-synth.js';
export {
  VOICE_ALERT_IDS,
  WMG_CHARGE_WATCHDOG_MS,
  mainGunChargeLevels,
  SoundSynth,
};

export const MELTDOWN_PULSE_PERIOD_SEC = 1.0;
export const PLAYER_NAME_STORAGE_KEY = 'hyperion_player_name';
export const CREW_NAME_HISTORY_STORAGE_KEY = 'hyperion_crew_names';
export const VESSEL_NAME_STORAGE_KEY = 'hyperion_vessel_name';
const MAX_CREW_NAME_HISTORY = 8;
const VESSEL_NAME_MAX_LENGTH = 24;

function sanitizeVesselName(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\x00-\x1F\x7F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, VESSEL_NAME_MAX_LENGTH)
    .trim();
}

/**
 * Resolves which 3-tier Drydock screen ('mode' | 'fleet' | 'ship') should be active.
 *
 * @param {object|null} snapshot
 * @param {object|null} [me=null]
 * @returns {'mode'|'fleet'|'ship'}
 */
export function resolveDrydockScreen(snapshot, me = null) {
  if (!snapshot) return 'mode';
  if (snapshot.state === 'lobby') {
    if (snapshot.drydockStage === 'mode_select') return 'mode';
    if (!me?.shipId) return 'fleet';
    return 'ship';
  }
  if (snapshot.state === 'playing') {
    if (!me?.shipId) return 'fleet';
    return 'ship';
  }
  if (snapshot.drydockStage === 'mode_select' || !me?.shipId) return 'mode';
  return 'ship';
}

/**
 * User-facing uppercase display names keyed by internal station ID.
 */
export const STATION_DISPLAY_NAMES = Object.freeze({
  helm: 'HELM',
  weapons: 'GUNNERY',
  engineer: 'ENGINEERING',
});

/**
 * Formats an internal station ID ('helm' | 'weapons' | 'engineer') into its display name.
 *
 * @param {string} station
 * @returns {string}
 */
export function formatStationName(station) {
  const key = String(station || '').toLowerCase();
  return STATION_DISPLAY_NAMES[key] || String(station || '').toUpperCase();
}

/**
 * Resolves which bridge station owns the reactor meltdown claxxon audio.
 * Precedence hierarchy: helm > weapons > engineer.
 *
 * @param {Array} players - Snapshot players list
 * @param {string} team - Team ID ('alpha' or 'omega')
 * @param {string|null} [fallbackStation=null] - Fallback station from ship.claxxonStation
 * @returns {string|null}
 */
export function resolveClaxxonStation(players, team, fallbackStation = null) {
  if (Array.isArray(players)) {
    const crew = players.filter(p => p && !p.isSpectator && p.team === team && p.station);
    if (crew.some(p => p.station === 'helm')) return 'helm';
    if (crew.some(p => p.station === 'weapons')) return 'weapons';
    if (crew.some(p => p.station === 'engineer')) return 'engineer';
  }
  return fallbackStation ?? null;
}

/**
 * Main Client Application Coordinator.
 */
export class BroadsideClient {
  constructor(options = {}) {
    this.wsUrl = options.wsUrl || this.resolveWebSocketUrl();
    this.ws = null;
    this.connected = false;
    this.snapshotDecoder = new SnapshotDeltaDecoder();
    this._lastResyncAt = 0;

    this.playerId = null;
    this.player = null;
    this.team = 'alpha';
    this.station = 'helm';

    // Station takeover consent state
    this.pendingTakeover = null;
    this.incomingTakeover = null;
    this.pendingStationRequest = null;
    this.pendingMatchAction = null;
    this._outboundQueue = [];
    this._noticeTimer = null;
    this._countdownTimer = null;
    this._nameDebounceTimer = null;
    this._lastSentPlayerName = null;
    this._pendingInitialNameSync = null;
    this._pendingVesselName = null;
    this._lastServerVesselName = null;
    this._lastShipNameShipId = null;
    this._lastClearedVesselShipId = null;
    this._wasSeated = false;

    this.sound = new SoundSynth();
    this.sound.battleEndedFn = () => this._isBattleEndedOrReplay() || this._isOwnShipDestroyed();
    this._ionSurgeHitUntil = 0;
    this._ionBuzzOn = false;
    this._ionKlaxonBeatAt = -Infinity;
    this._lastNebulaStrikeCount = undefined;

    // Snapshot interpolation state
    this.lastSnapshot = null;
    this.currentSnapshot = null;
    this.lastSnapshotTime = 0;
    // Server-tick timeline interpolation (live play) and a second instance for the 30Hz replay frames
    this.interpolator = new SnapshotInterpolator();
    this.replayInterpolator = new SnapshotInterpolator({ requirePlaying: false });
    this._interpReplayMode = false;
    this._lastReplayInterpFrame = undefined;

    // Adaptive render quality (never allowed to break construction)
    this._qualitySettings = null;
    this._frameMinIntervalMs = 0;
    this._qualityReplayStartAt = -Infinity;
    this._carryRenderEvents = [];
    this._lastRenderedSnapshot = null;
    this._qualityStorage = null;
    this.quality = null;
    try {
      this._qualityStorage = options.qualityStorage ?? getDefaultQualityStorage();
      this.quality = new QualityController({
        isTablet: options.isTablet ?? detectTabletDevice(),
        prefs: loadQualityPrefs(this._qualityStorage),
        urlOverride: parseQualityUrlOverride(globalThis.window?.location?.search),
        log: (reason, settings) => {
          try { console.info(`[quality] ${reason}`, settings); } catch (e) { /* ignore */ }
        },
      });
      this._qualitySettings = this.quality.getSettings();
      this._frameMinIntervalMs = frameCapMinIntervalMs(this._qualitySettings.frameCap);
      try { console.info('[quality] start', this._qualitySettings); } catch (e) { /* ignore */ }
    } catch (e) {
      this.quality = null;
    }

    // Controllers
    this.helm = null;
    this.weapons = null;
    this.engineer = null;
    this.renderer = null;

    this.camera = { x: 0, y: 0, z: 0, zoom: 1 };
    this.running = false;
    this._listeners = [];
    this.pwa = null;
    this.drydockLcars = null;
    this.shipInfo = null;

    // Replay tracking & camera state
    this._wasReplayActive = false;
    this._lastReplayPass = 0;
    this._lastLoopReplayPass = 0;
    this._lastReplayFrameIndex = -1;
    this._lastReplayFrameKey = null;
    this._lastReplayAudioFrameIndex = -1;
    this._lastReplayAudioKey = null;
    this.replayCamera = { x: 0, y: 0, z: 0, zoom: 0.25 };
    this._replayCamInitialized = false;

    // Reactor meltdown alert & claxxon beat state
    this._lastMeltdownBeat = -1;
    this._meltdownBeatTimeMs = null;
    this._meltdownActive = false;

    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      this.init();
    }
  }

  get myStation() {
    return this.station;
  }

  set myStation(val) {
    this.station = val;
  }

  get myTeam() {
    return this.team;
  }

  set myTeam(val) {
    this.team = val;
  }

  /**
   * Resolves WebSocket URL based on window location.
   */
  resolveWebSocketUrl() {
    if (typeof window === 'undefined' || !window.location) {
      return 'ws://localhost:3000/ws';
    }
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${window.location.host}/ws`;
  }

  /**
   * Handles window resize / orientationchange for main SpaceRenderer and active 3D Ship Inspector.
   */
  handleResize() {
    this.renderer?.resize();
    if (this.shipInfo?.isOpen?.()) this.shipInfo.viewer?.resize?.();
    this._minimapDirty = true;
    setTimeout(() => {
      this.renderer?.resize();
      if (this.shipInfo?.isOpen?.()) this.shipInfo.viewer?.resize?.();
    }, 100);
  }

  /**
   * Initializes application, controllers, audio unlock, and connects WebSocket.
   */
  init() {
    if (!this.pwa) {
      this.pwa = initPwa();
    }

    // Unlock Web Audio on first user interaction
    const unlockAudio = () => {
      this.sound.unlock();
      window.removeEventListener('pointerdown', unlockAudio);
      window.removeEventListener('keydown', unlockAudio);
      window.removeEventListener('touchstart', unlockAudio);
    };
    window.addEventListener('pointerdown', unlockAudio);
    window.addEventListener('keydown', unlockAudio);
    window.addEventListener('touchstart', unlockAudio);

    // Initialize Station Controllers
    const sendFn = (msg) => this.send(msg);

    this.helm = new HelmController({ send: sendFn, sound: this.sound, isActive: this.station === 'helm' });
    this.helmController = this.helm;
    this.weapons = new WeaponsController({
      send: sendFn,
      sound: this.sound,
      getCamera: () => this.camera,
      renderer: this.renderer,
      myTeam: this.team,
      isActive: this.station === 'weapons',
    });
    this.weaponsController = this.weapons;
    this.engineer = new EngineerController({ send: sendFn, sound: this.sound, isActive: this.station === 'engineer' });
    this.engineerController = this.engineer;

    // Initialize Viewport Canvas Renderer if available
    const canvas = document.getElementById('space-canvas');
    if (canvas && SpaceRenderer) {
      try {
        this.renderer = new SpaceRenderer(canvas);
        if (this.weapons) this.weapons.renderer = this.renderer;
      } catch (e) {
        // SpaceRenderer initialization fallback
      }
    }

    // Initial resize and deferred layout stabilization
    this.renderer?.resize();
    if (this._qualitySettings) this.applyQuality(this._qualitySettings);
    if (typeof requestAnimationFrame !== 'undefined') {
      requestAnimationFrame(() => this.renderer?.resize());
    }

    // Window resize & orientationchange listeners with 100ms deferred re-measure for tablets
    const handleResize = () => this.handleResize();
    window.addEventListener('resize', handleResize);
    window.addEventListener('orientationchange', handleResize);
    this._listeners.push(() => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('orientationchange', handleResize);
    });

    // ResizeObserver on #viewport-container for aspect ratio tracking
    const viewportEl = document.getElementById('viewport-container');
    if (typeof ResizeObserver !== 'undefined' && viewportEl) {
      this.resizeObserver = new ResizeObserver(() => {
        this.renderer?.resize();
        this._minimapDirty = true;
      });
      this.resizeObserver.observe(viewportEl);
    }

    // Bind UI controls
    this.bindUI();

    // Initial station controller synchronization
    this.syncStationControllers();
    if (typeof document !== 'undefined') {
      document.body?.classList?.toggle('engineer-mode', this.station === 'engineer');
    }

    // Connect WebSocket
    this.connect();

    // Start 60 FPS Render / Interpolation Loop
    this.running = true;
    this.startLoop();
  }

  /**
   * Connects to authoritative server WebSocket.
   */
  connect() {
    if (typeof WebSocket === 'undefined') return;

    this.snapshotDecoder.reset();
    this.interpolator?.reset();
    this.replayInterpolator?.reset();
    this._lastReplayInterpFrame = undefined;
    try {
      this.ws = new WebSocket(this.wsUrl);
    } catch (e) {
      return;
    }

    this.ws.onopen = () => {
      this.connected = true;
      const openState = typeof WebSocket !== 'undefined' ? WebSocket.OPEN : 1;
      while (this._outboundQueue.length > 0 && this.ws && this.ws.readyState === openState) {
        this.ws.send(this._outboundQueue.shift());
      }
    };

    this.ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        this.handleMessage(msg);
      } catch (err) {
        // Ignore unparseable frames
      }
    };

    this.ws.onclose = () => {
      this.connected = false;
      this._outboundQueue = [];
      this.clearStationButtonPending();
      this.clearMatchActionPending();
      // Reconnect after 1.5 seconds
      setTimeout(() => {
        if (this.running) this.connect();
      }, 1500);
    };
  }

  /**
   * Sends JSON message payload over WebSocket, queuing messages sent while CONNECTING.
   */
  send(msg) {
    if (!this.ws) return;
    const openState = typeof WebSocket !== 'undefined' ? WebSocket.OPEN : 1;
    const connectingState = typeof WebSocket !== 'undefined' ? WebSocket.CONNECTING : 0;
    if (this.ws.readyState === openState) {
      this.ws.send(JSON.stringify(msg));
    } else if (this.ws.readyState === connectingState) {
      if (this._outboundQueue.length < 16) {
        this._outboundQueue.push(JSON.stringify(msg));
      }
    }
  }

  /**
   * Handles incoming network messages from server.
   */
  handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case 'welcome': {
        this.playerId = msg.playerId;
        this.player = msg.player;
        if (msg.player?.shipId || msg.player?.team) {
          this.team = msg.player.shipId || msg.player.team;
        }
        if (msg.player?.station) this.switchStation(msg.player.station, false);
        const preferredName = this._pendingInitialNameSync || this._lastSentPlayerName || this._loadStoredPlayerName();
        if (preferredName && msg.player?.name !== preferredName) {
          this._pendingInitialNameSync = preferredName;
          this._lastSentPlayerName = preferredName;
          this.send({ type: 'update_name', name: preferredName });
        }
        const preferredShipName = this._loadStoredVesselName();
        if (preferredShipName) {
          this.send({ type: 'set_preferred_ship_name', name: preferredShipName });
        }
        if (msg.manifest && !msg.snapshot) {
          this.snapshotDecoder.acceptManifest(msg.manifest);
        }
        if (msg.snapshot) {
          this.snapshotDecoder.acceptWelcome(msg.snapshot, msg.manifest);
          this.handleSnapshot(msg.snapshot);
        }
        break;
      }

      case 'match_init': {
        if (msg.manifest) {
          this.snapshotDecoder.acceptManifest(msg.manifest);
        }
        break;
      }

      case 'snapshot': {
        if (!msg.snapshot) break;
        const full = this.snapshotDecoder.apply(msg);
        if (full) {
          this.handleSnapshot(full);
        } else {
          const now = Date.now();
          if (now - this._lastResyncAt >= 500) {
            this._lastResyncAt = now;
            this.send({ type: 'snapshot_resync' });
          }
        }
        break;
      }

      case 'station_assigned': {
        this.handleStationAssigned(msg);
        break;
      }

      case 'takeover_request': {
        this.showTakeoverPrompt(msg);
        break;
      }

      case 'takeover_pending': {
        this.showStationRequestPending(msg);
        break;
      }

      case 'takeover_result': {
        this.handleTakeoverResult(msg);
        break;
      }

      case 'ship_name_rejected': {
        this._pendingVesselName = null;
        this.showNotice(msg.reason || 'Vessel name already in use');
        if (typeof document !== 'undefined') {
          const shipNameInput = document.getElementById('ship-name-input');
          if (shipNameInput) {
            const snap = this.lastSnapshot || this._lastLobbySnapshot || this.currentSnapshot;
            const targetId = msg.shipId
              || this.getMyServerPlayer(snap)?.shipId
              || this._deployedShipId
              || this.team
              || 'alpha';
            const cfg = snap?.drydock?.[targetId];
            const shipObj = snap?.ships?.[targetId];
            const restored = cfg?.name || shipObj?.name || getShipDisplayName({ id: targetId, ...shipObj });
            this._lastServerVesselName = restored;
            shipNameInput.value = restored;
          }
        }
        break;
      }

      default:
        break;
    }
  }

  /**
   * Returns this client's entry in the authoritative snapshot player list, or null.
   */
  getMyServerPlayer(snapshot = this.currentSnapshot) {
    if (!this.playerId || !Array.isArray(snapshot?.players)) return null;
    return snapshot.players.find((p) => p && p.id === this.playerId) || null;
  }

  /**
   * True when the server confirms this client is connected, not a spectator, and holds no station.
   */
  isConfirmedUnseated(snapshot = this.currentSnapshot) {
    const me = this.getMyServerPlayer(snapshot);
    return Boolean(this.playerId && me && !me.isSpectator && !me.station);
  }

  /**
   * Applies the diegetic sci-fi progress indicator (.btn-pending) to a button element
   * without mutating textContent or removing child nodes.
   */
  setButtonPending(btn, label = 'WORKING...', options = {}) {
    if (!btn) return false;
    btn.classList?.add?.('btn-pending', 'is-pending');
    if (options.waiting) {
      btn.classList?.add?.('btn-pending-waiting');
    } else {
      btn.classList?.remove?.('btn-pending-waiting');
    }
    if (btn.dataset && typeof btn.dataset === 'object') {
      btn.dataset.pendingLabel = label;
    }
    btn.setAttribute?.('data-pending-label', label);
    btn.setAttribute?.('aria-busy', 'true');
    btn.ariaBusy = 'true';
    return true;
  }

  /**
   * Clears the diegetic sci-fi progress indicator (.btn-pending) from a button element.
   */
  clearButtonPending(btn) {
    if (!btn) return false;
    btn.classList?.remove?.('btn-pending', 'is-pending', 'btn-pending-waiting');
    if (btn.dataset && typeof btn.dataset === 'object' && 'pendingLabel' in btn.dataset) {
      delete btn.dataset.pendingLabel;
    }
    btn.removeAttribute?.('data-pending-label');
    btn.removeAttribute?.('aria-busy');
    btn.ariaBusy = null;
    return true;
  }

  /**
   * Marks the station slot button (and optional top-bar tab / trigger button) as pending
   * while awaiting server station assignment or crew takeover consent.
   */
  setStationButtonPending(team, station, label = 'ASSIGNING...', options = {}) {
    this.clearStationButtonPending();
    const buttons = [];
    if (typeof document !== 'undefined') {
      const slotBtns = document.querySelectorAll?.('.btn-station-slot') || [];
      for (const btn of slotBtns) {
        if (btn && btn.dataset?.team === team && btn.dataset?.station === station && !buttons.includes(btn)) {
          buttons.push(btn);
        }
      }
      if (options.includeTab || team === this.team) {
        const tabBtn = document.getElementById?.(`btn-station-${station}`);
        if (tabBtn && !buttons.includes(tabBtn)) {
          buttons.push(tabBtn);
        }
      }
    }
    if (options.sourceBtn && !buttons.includes(options.sourceBtn)) {
      buttons.push(options.sourceBtn);
    }
    for (const btn of buttons) {
      this.setButtonPending(btn, label, options);
    }
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 5000;
    const timerId = setTimeout(() => {
      this.clearStationButtonPending();
    }, timeoutMs);
    if (typeof timerId?.unref === 'function') timerId.unref();
    this.pendingStationRequest = {
      team,
      station,
      label,
      waiting: Boolean(options.waiting),
      buttons,
      timerId,
    };
  }

  /**
   * Clears any active station button pending indicator and cancels its safety timeout.
   */
  clearStationButtonPending() {
    if (this.pendingStationRequest) {
      if (this.pendingStationRequest.timerId) {
        clearTimeout(this.pendingStationRequest.timerId);
      }
      for (const btn of this.pendingStationRequest.buttons || []) {
        this.clearButtonPending(btn);
      }
      this.pendingStationRequest = null;
    }
    if (typeof document !== 'undefined') {
      const slotOrTabs = document.querySelectorAll?.('.btn-station-slot, .station-tab-btn') || [];
      for (const btn of slotOrTabs) {
        if (btn?.classList?.contains?.('btn-pending') || btn?.classList?.contains?.('is-pending')) {
          this.clearButtonPending(btn);
        }
      }
      const closeBtn = document.getElementById?.('btn-close-lobby');
      if (closeBtn?.classList?.contains?.('btn-pending') || closeBtn?.classList?.contains?.('is-pending')) {
        this.clearButtonPending(closeBtn);
      }
    }
  }

  /**
   * Sends a match launch or restart command and activates the diegetic button progress indicator
   * until the authoritative snapshot confirms the match is live.
   */
  triggerMatchAction(actionType, sourceBtn = null) {
    this.sound?.playLcarsChirp?.(actionType === 'start_match' ? 'launch' : 'select');
    const label = actionType === 'restart_match' ? 'RESTARTING...' : 'LAUNCHING...';
    this.clearMatchActionPending();
    const buttons = [];
    if (sourceBtn) {
      buttons.push(sourceBtn);
    }
    if (typeof document !== 'undefined') {
      const bridgeLaunchBtn = document.getElementById?.('btn-bridge-launch');
      if (bridgeLaunchBtn && !buttons.includes(bridgeLaunchBtn)) {
        buttons.push(bridgeLaunchBtn);
      }
      if (actionType === 'restart_match') {
        const rematchBtn = document.getElementById?.('btn-outcome-rematch');
        if (rematchBtn && !buttons.includes(rematchBtn)) {
          buttons.push(rematchBtn);
        }
        const restartBtn = document.getElementById?.('btn-restart-match');
        if (restartBtn && !buttons.includes(restartBtn)) {
          buttons.push(restartBtn);
        }
      } else {
        const startBtn = document.getElementById?.('btn-start-match');
        if (startBtn && !buttons.includes(startBtn)) {
          buttons.push(startBtn);
        }
      }
    }
    for (const btn of buttons) {
      this.setButtonPending(btn, label);
    }
    const timerId = setTimeout(() => {
      this.clearMatchActionPending();
    }, 5000);
    if (typeof timerId?.unref === 'function') timerId.unref();
    this.pendingMatchAction = {
      type: actionType,
      label,
      prevState: this.currentSnapshot?.state ?? null,
      prevTick: this.currentSnapshot?.tick ?? null,
      prevSeed: this.currentSnapshot?.sector?.seed ?? null,
      startedAt: Date.now(),
      buttons,
      timerId,
    };
    this.send({ type: actionType });
    this.closeLobby();
  }

  /**
   * Clears any active match launch/restart button pending indicator.
   */
  clearMatchActionPending() {
    if (!this.pendingMatchAction) return;
    if (this.pendingMatchAction.timerId) {
      clearTimeout(this.pendingMatchAction.timerId);
    }
    for (const btn of this.pendingMatchAction.buttons || []) {
      this.clearButtonPending(btn);
    }
    this.pendingMatchAction = null;
  }

  /**
   * Resolves which 3-tier Drydock screen ('mode' | 'fleet' | 'ship') applies for this client.
   */
  _resolveDrydockScreen(snapshot = this.currentSnapshot) {
    return resolveDrydockScreen(snapshot, this.getMyServerPlayer(snapshot));
  }

  _getNameStorage() {
    try {
      return globalThis.window?.localStorage ?? null;
    } catch {
      return null;
    }
  }

  _loadStoredPlayerName() {
    try {
      const raw = this._getNameStorage()?.getItem?.(PLAYER_NAME_STORAGE_KEY);
      const trimmed = typeof raw === 'string' ? raw.trim().slice(0, 16) : '';
      return trimmed || null;
    } catch {
      return null;
    }
  }

  _loadStoredVesselName() {
    try {
      const raw = this._getNameStorage()?.getItem?.(VESSEL_NAME_STORAGE_KEY);
      const trimmed = sanitizeVesselName(raw);
      return trimmed || null;
    } catch {
      return null;
    }
  }

  _persistVesselName(name) {
    const trimmed = sanitizeVesselName(name);
    try {
      const storage = this._getNameStorage();
      if (!trimmed) {
        storage?.removeItem?.(VESSEL_NAME_STORAGE_KEY);
      } else {
        storage?.setItem?.(VESSEL_NAME_STORAGE_KEY, trimmed);
      }
    } catch {
      // Ignore restricted storage
    }
  }

  _loadCrewNameHistory() {
    try {
      const raw = this._getNameStorage()?.getItem?.(CREW_NAME_HISTORY_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const seen = new Set();
      const out = [];
      for (const entry of parsed) {
        const trimmed = typeof entry === 'string' ? entry.trim().slice(0, 16) : '';
        if (trimmed && !seen.has(trimmed)) {
          seen.add(trimmed);
          out.push(trimmed);
          if (out.length >= MAX_CREW_NAME_HISTORY) break;
        }
      }
      return out;
    } catch {
      return [];
    }
  }

  _renderCrewNameHistory(history = this._loadCrewNameHistory()) {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return;
    const listEl = document.getElementById('crew-name-history');
    if (!listEl) return;
    listEl.textContent = '';
    for (const entry of history) {
      const opt = document.createElement('option');
      opt.value = entry;
      opt.setAttribute?.('value', entry);
      listEl.appendChild(opt);
    }
  }

  _persistPlayerName(name) {
    const trimmed = typeof name === 'string' ? name.trim().slice(0, 16) : '';
    if (!trimmed) return;
    try {
      const storage = this._getNameStorage();
      storage?.setItem?.(PLAYER_NAME_STORAGE_KEY, trimmed);
      const next = [trimmed, ...this._loadCrewNameHistory().filter((n) => n !== trimmed)].slice(0, MAX_CREW_NAME_HISTORY);
      storage?.setItem?.(CREW_NAME_HISTORY_STORAGE_KEY, JSON.stringify(next));
      this._renderCrewNameHistory(next);
    } catch {
      // Ignore restricted storage
    }
  }

  _syncPlayerName({ sendIfConnected = true, forceSend = false } = {}) {
    if (this._nameDebounceTimer) {
      clearTimeout(this._nameDebounceTimer);
      this._nameDebounceTimer = null;
    }
    if (typeof document === 'undefined') return undefined;
    const input = document.getElementById('player-name-input');
    if (!input || typeof input.value !== 'string') return undefined;
    const trimmed = input.value.trim().slice(0, 16);
    if (!trimmed) return undefined;
    this._persistPlayerName(trimmed);
    if (sendIfConnected && (forceSend || trimmed !== this._lastSentPlayerName)) {
      this._lastSentPlayerName = trimmed;
      this._pendingInitialNameSync = null;
      this.send({ type: 'update_name', name: trimmed });
    }
    return trimmed;
  }

  /**
   * Requests a station. Server-confirmed once a playerId exists; local optimistic switch otherwise.
   */
  requestStation(team, station, options = {}) {
    if (!['helm', 'weapons', 'engineer'].includes(station)) return;
    this.sound?.playLcarsChirp?.('deploy');
    const name = this._syncPlayerName({ sendIfConnected: Boolean(this.playerId) });
    if (!this.playerId) {
      this.team = team;
      this.switchStation(station, false);
      this.send({ type: 'join_station', team, station, name: name || 'Commander' });
      this.closeLobby();
      return;
    }
    this.setStationButtonPending(team, station, 'ASSIGNING...', options);
    const msg = { type: 'join_station', team, station };
    if (name) msg.name = name;
    this.send(msg);
  }

  _setHidden(id, hidden) {
    if (typeof document === 'undefined') return null;
    const el = document.getElementById(id);
    if (el?.classList) {
      if (hidden) el.classList.add('hidden');
      else el.classList.remove('hidden');
    }
    return el || null;
  }

  _setText(id, text) {
    if (typeof document === 'undefined') return;
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  }

  _stationLabel(team, station) {
    return `${String(team || '').toUpperCase()} ${formatStationName(station)}`.trim();
  }

  _stopCountdown() {
    if (this._countdownTimer) {
      clearInterval(this._countdownTimer);
      this._countdownTimer = null;
    }
  }

  _startCountdown() {
    this._stopCountdown();
    this.updateTakeoverCountdown();
    if (typeof setInterval === 'function') {
      this._countdownTimer = setInterval(() => this.updateTakeoverCountdown(), 250);
      if (typeof this._countdownTimer?.unref === 'function') this._countdownTimer.unref();
    }
  }

  updateTakeoverCountdown() {
    const nowMs = Date.now();
    if (this.incomingTakeover) {
      const secs = Math.max(0, Math.ceil((this.incomingTakeover.expiresAt - nowMs) / 1000));
      this._setText('takeover-prompt-countdown', `Auto-decline in ${secs}s`);
    }
    if (this.pendingTakeover) {
      const secs = Math.max(0, Math.ceil((this.pendingTakeover.expiresAt - nowMs) / 1000));
      const p = this.pendingTakeover;
      this._setText(
        'station-request-text',
        `Waiting for ${p.occupantName || 'player'} to accept ${this._stationLabel(p.team, p.station)}... (${secs}s)`
      );
    }
    if (!this.incomingTakeover && !this.pendingTakeover) this._stopCountdown();
  }

  /**
   * Shows a short-lived informational notice in the request banner.
   */
  showNotice(text) {
    if (typeof document === 'undefined') return;
    this._setText('station-request-text', text);
    this._setHidden('btn-station-request-cancel', true);
    this._setHidden('station-request-banner', false);
    if (this._noticeTimer) clearTimeout(this._noticeTimer);
    this._noticeTimer = setTimeout(() => {
      this._noticeTimer = null;
      if (!this.pendingTakeover) this._setHidden('station-request-banner', true);
    }, 5000);
    if (typeof this._noticeTimer?.unref === 'function') this._noticeTimer.unref();
  }

  showTakeoverPrompt(msg) {
    this.incomingTakeover = {
      requestId: msg.requestId,
      expiresAt: Date.now() + (Number(msg.expiresInMs) || 15000),
    };
    const target = this._stationLabel(msg.team, msg.station);
    let text = `${msg.requesterName || 'A player'} wants your station (${target}). `;
    if (msg.ifAccepted) {
      text += `Accepting moves you to ${this._stationLabel(msg.ifAccepted.team, msg.ifAccepted.station)}.`;
    } else {
      text += 'Accepting returns you to the drydock.';
    }
    this._setText('takeover-prompt-text', text);
    this._setHidden('takeover-prompt', false);
    this._startCountdown();
  }

  hideTakeoverPrompt() {
    this.incomingTakeover = null;
    this._setHidden('takeover-prompt', true);
    if (!this.pendingTakeover) this._stopCountdown();
  }

  respondToTakeover(accept) {
    const inc = this.incomingTakeover;
    if (inc) this.send({ type: 'station_takeover_response', requestId: inc.requestId, accept: Boolean(accept) });
    this.hideTakeoverPrompt();
  }

  showStationRequestPending(msg) {
    const expiresInMs = Number(msg.expiresInMs) || 15000;
    this.pendingTakeover = {
      requestId: msg.requestId,
      occupantName: msg.occupantName,
      team: msg.team,
      station: msg.station,
      expiresAt: Date.now() + expiresInMs,
    };
    const prevCloseBtn = this.pendingStationRequest?.buttons?.find((b) => b?.id === 'btn-close-lobby') || null;
    this.setStationButtonPending(msg.team, msg.station, 'AWAITING CREW...', {
      waiting: true,
      includeTab: msg.team === this.team,
      sourceBtn: prevCloseBtn,
      timeoutMs: expiresInMs + 1000,
    });
    this._setHidden('btn-station-request-cancel', false);
    this._setHidden('station-request-banner', false);
    this._startCountdown();
  }

  cancelStationRequest() {
    this.clearStationButtonPending();
    if (!this.pendingTakeover) return;
    this.send({ type: 'station_takeover_cancel', requestId: this.pendingTakeover.requestId });
  }

  handleStationAssigned(msg) {
    this.clearStationButtonPending();
    if (msg.station) {
      this.team = msg.team || this.team;
      if (this.player) {
        this.player.team = this.team;
        this.player.shipId = this.team;
        this.player.station = msg.station;
      }
      const me = this.getMyServerPlayer(this.currentSnapshot);
      if (me) {
        me.team = this.team;
        me.shipId = this.team;
        me.station = msg.station;
      }
      this._wasSeated = true;
      this.switchStation(msg.station, false);
      // Force: the latest snapshot predates this assignment and still lists us as unseated.
      this.closeLobby({ force: true });
      if (msg.byName) {
        this.showNotice(
          `${msg.byName} took your station. You are now at ${this._stationLabel(msg.team, msg.station)}.`
        );
      }
    } else {
      if (this.player) {
        this.player.station = null;
        if ('shipId' in msg) this.player.shipId = msg.shipId;
      }
      const me = this.getMyServerPlayer(this.currentSnapshot);
      if (me) {
        me.station = null;
        if ('shipId' in msg) {
          me.shipId = msg.shipId;
          me.team = msg.shipId;
        }
      }
      this._wasSeated = false;
      this.openLobby();
      if (msg.byName) {
        this.showNotice(`${msg.byName} took your station. You have been returned to the drydock.`);
      }
    }
  }

  handleTakeoverResult(msg) {
    if (this.incomingTakeover && (!msg.requestId || this.incomingTakeover.requestId === msg.requestId)) {
      this.hideTakeoverPrompt();
    }
    const wasMine = this.pendingTakeover && (!msg.requestId || this.pendingTakeover.requestId === msg.requestId);
    const matchesPendingBtn =
      this.pendingStationRequest &&
      (!msg.team || this.pendingStationRequest.team === msg.team) &&
      (!msg.station || this.pendingStationRequest.station === msg.station);
    if (wasMine) {
      const occ = this.pendingTakeover.occupantName || 'The player';
      this.pendingTakeover = null;
      this.clearStationButtonPending();
      if (!this.incomingTakeover) this._stopCountdown();
      const target = this._stationLabel(msg.team, msg.station);
      let text = null;
      switch (msg.result) {
        case 'declined': text = `${occ} declined your request for ${target}.`; break;
        case 'expired': text = `${occ} did not respond. Request for ${target} expired.`; break;
        case 'cancelled':
          // 'replaced' means this client just asked for a different station; no notice needed.
          if (msg.reason !== 'replaced') {
            text = msg.reason ? `Request cancelled: ${msg.reason}` : `Request for ${target} cancelled.`;
          }
          break;
        case 'busy': text = `${target} has another request pending.`; break;
        default: break;
      }
      if (text) this.showNotice(text);
      else this._setHidden('station-request-banner', true);
    } else if (msg.result === 'busy') {
      this.clearStationButtonPending();
      this.showNotice(`${this._stationLabel(msg.team, msg.station)} has another request pending.`);
    } else if (matchesPendingBtn && msg.reason !== 'replaced') {
      this.clearStationButtonPending();
    }
  }

  /**
   * Adopts the server-authoritative seat for this client.
   */
  reconcileServerSeat(snapshot) {
    const me = this.getMyServerPlayer(snapshot);
    if (!me || me.isSpectator) return;
    const shipKey = me.shipId || me.team || null;
    if (me.station) {
      if (['helm', 'weapons', 'engineer'].includes(me.station) && (me.station !== this.station || (shipKey && shipKey !== this.team))) {
        if (shipKey) this.team = shipKey;
        this.switchStation(me.station, false);
      }
      if (
        this.pendingStationRequest &&
        !this.pendingTakeover &&
        me.station === this.pendingStationRequest.station &&
        (!shipKey || shipKey === this.pendingStationRequest.team)
      ) {
        this.clearStationButtonPending();
        this.closeLobby({ force: true });
      }
      this._wasSeated = true;
    } else {
      if (shipKey && this.team !== shipKey) {
        this.team = shipKey;
      }
      const inPlayOrLobby = !snapshot?.state || snapshot.state === 'lobby' || snapshot.state === 'playing';
      const shouldKeepOpen =
        inPlayOrLobby &&
        !snapshot?.replayActive &&
        (this._wasSeated || (snapshot?.state === 'playing' && !this._isLobbyOpen()));
      if (shouldKeepOpen) {
        if (!this._isLobbyOpen()) {
          this.openLobby();
        } else {
          this.updateLobbyUI(snapshot);
        }
      }
      this._wasSeated = false;
    }
  }

  /**
   * Returns true while the Drydock / Lobby modal overlay is open.
   */
  _isLobbyOpen() {
    if (typeof document === 'undefined') return false;
    const lobbyEl = document.getElementById('lobby-overlay');
    return Boolean(
      lobbyEl &&
      ((typeof lobbyEl.classList?.contains === 'function' && lobbyEl.classList.contains('active')) ||
        lobbyEl.style?.display === 'flex')
    );
  }

  /**
   * Opens the Drydock / Lobby modal overlay.
   */
  openLobby() {
    if (typeof document === 'undefined') return;
    const lobbyOverlay = document.getElementById('lobby-overlay');
    const btnOpenLobby = document.getElementById('btn-open-lobby');
    if (lobbyOverlay) {
      lobbyOverlay.classList.add('active');
      lobbyOverlay.style.display = 'flex';
    }
    document.body?.classList?.add?.('drydock-open');
    if (btnOpenLobby) {
      btnOpenLobby.classList.add('active');
    }
    if (this.currentSnapshot) {
      this.updateLobbyUI(this.currentSnapshot);
    }
    this.drydockLcars?.syncAll?.();
    this.shipInfo?.syncFromDrydock?.();
    this.syncStationControllers();
  }

  /**
   * Closes the Drydock / Lobby modal overlay.
   */
  closeLobby(options = {}) {
    if (typeof document === 'undefined') return;
    if (!options?.force && this.isConfirmedUnseated()) return;
    this.drydockLcars?.closeAll?.({ silent: true });
    this.shipInfo?.close?.({ silent: true });
    const lobbyOverlay = document.getElementById('lobby-overlay');
    const btnOpenLobby = document.getElementById('btn-open-lobby');
    if (lobbyOverlay) {
      lobbyOverlay.classList.remove('active');
      lobbyOverlay.style.display = 'none';
    }
    document.body?.classList?.remove?.('drydock-open');
    if (btnOpenLobby) {
      btnOpenLobby.classList.remove('active');
    }
    this.syncStationControllers();
    this.renderer?.resize();
  }

  /**
   * Toggles the Drydock / Lobby modal overlay.
   */
  toggleLobby() {
    if (typeof document === 'undefined') return;
    const lobbyOverlay = document.getElementById('lobby-overlay');
    if (lobbyOverlay && (lobbyOverlay.classList.contains('active') || lobbyOverlay.style.display === 'flex')) {
      this.closeLobby();
    } else {
      this.openLobby();
    }
  }

  /**
   * Safely checks whether the battle outcome overlay is currently visible in the DOM.
   *
   * @returns {boolean}
   */
  _isOutcomeOverlayVisible() {
    if (typeof document === 'undefined') return false;
    const el = document.getElementById('battle-outcome-overlay');
    if (!el) return false;
    const isHidden = typeof el.classList?.contains === 'function' ? el.classList.contains('hidden') : false;
    const isDisplayNone = el.style && el.style.display === 'none';
    return !isHidden && !isDisplayNone;
  }

  /**
   * Helper returning whether the current match has ended or replay is active.
   * Returns false when snapshot is null or match state is 'lobby'.
   */
  _isBattleEndedOrReplay(snapshot = this.currentSnapshot) {
    if (this._isOutcomeOverlayVisible()) {
      if (this._meltdownActive) this.updateReactorMeltdownUI(null);
      return true;
    }
    const isEnded = Boolean(snapshot?.replayActive || snapshot?.state === 'gameover' || snapshot?.state === 'game_over' || snapshot?.state === 'restarting');
    if (isEnded && this._meltdownActive) {
      this.updateReactorMeltdownUI(snapshot);
    }
    return isEnded;
  }

  /**
   * Helper returning whether own ship is destroyed or reduced to 0 hull integrity.
   */
  _isOwnShipDestroyed(snapshot = this.currentSnapshot) {
    const shipsSource = (snapshot?.replayActive && snapshot?.replayFrame?.ships) ? snapshot.replayFrame.ships : snapshot?.ships;
    const myShip = shipsSource?.[this.team];
    return Boolean(myShip && (myShip.destroyed === true || (myShip.hullHp !== undefined && myShip.hullHp <= 0)));
  }

  /**
   * Synchronizes station controller activation and top HUD / station telemetry.
   */
  /**
   * Picks the primary hostile ship for the own ship (alliance based, so alpha_2,
   * omega_3 and sigma seats work). Prefers a living hostile, else the first.
   */
  _getEnemyShip(snapshot, shipsSource = snapshot?.ships) {
    const me = shipsSource?.[this.team];
    if (!shipsSource) return undefined;
    const meWithId = me ? { ...me, id: me.id ?? this.team } : { id: this.team };
    const hostiles = getHostileShips({ ships: shipsSource }, meWithId);
    return hostiles.find((s) => !s.destroyed && !(s.hullHp <= 0)) || hostiles[0];
  }

  /** Display name for a ship id from the snapshot (alliance registry names). */
  _inferTorpedoShooter(targetId) {
    const ships = this.currentSnapshot?.ships;
    if (!targetId) return null;
    const target = ships?.[targetId] || { id: targetId };
    const hostiles = ships ? getHostileShips({ ships }, { ...target, id: target.id ?? targetId }) : [];
    if (hostiles.length) return hostiles[0].id ?? null;
    return targetId === 'alpha' ? 'omega' : targetId === 'omega' ? 'alpha' : null;
  }

  _getShipLabel(snapshot, shipId = this.team) {
    const ship = snapshot?.ships?.[shipId] || this.currentSnapshot?.ships?.[shipId];
    return getShipDisplayName(ship || { id: shipId });
  }

  syncStationControllers(snapshot = this.currentSnapshot) {
    const lobbyEl = typeof document !== 'undefined' ? document.getElementById('lobby-overlay') : null;
    const lobbyOpen = Boolean(lobbyEl && (lobbyEl.classList.contains('active') || lobbyEl.style.display === 'flex'));
    const isReplay = Boolean(snapshot?.replayActive);
    const battleEnded = this._isBattleEndedOrReplay(snapshot);
    const shipsSource = (isReplay && snapshot?.replayFrame?.ships) ? snapshot.replayFrame.ships : snapshot?.ships;
    const myShip = shipsSource?.[this.team];
    const resolvedEnemy = (!isReplay && this.helm?.resolveHelmEnemy)
      ? this.helm.resolveHelmEnemy(myShip, snapshot)
      : null;
    const enemyShip = resolvedEnemy?.ship || this._getEnemyShip(snapshot, shipsSource);
    const shipDestroyed = this._isOwnShipDestroyed(snapshot);

    if (snapshot) {
      if (this.helm) {
        this.helm.latestSnapshot = snapshot;
        if (myShip) this.helm._lastShip = myShip;
      }
      if (this.weapons) {
        this.weapons.latestSnapshot = snapshot;
        this.weapons.myTeam = this.team;
        if (myShip) this.weapons._lastShip = myShip;
      }
      if (this.engineer) {
        this.engineer.latestSnapshot = snapshot;
        if (myShip) {
          this.engineer.ship = myShip;
          this.engineer.capacitorStates = Array.isArray(myShip.capacitorStates) ? myShip.capacitorStates : null;
        }
      }
    }

    if (lobbyOpen || !this.station || battleEnded || shipDestroyed || this.isConfirmedUnseated(snapshot)) {
      this.helm?.setActive(false);
      this.weapons?.setActive(false);
      this.engineer?.setActive(false);
    } else {
      this.helm?.setActive(this.station === 'helm');
      this.weapons?.setActive(this.station === 'weapons');
      this.engineer?.setActive(this.station === 'engineer');
    }

    if (!snapshot) return;

    this.updateTopHUD(myShip);

    const helmCtrl = this.helmController || this.helm;
    if (helmCtrl && this.station === 'helm') {
      helmCtrl.updateHUD(myShip, enemyShip);
    }
    if (this.weapons && this.station === 'weapons') {
      this.weapons.updateHUD(myShip, enemyShip);
    }
    if (this.engineer && this.station === 'engineer') {
      this.engineer.updateHUD(myShip, snapshot, enemyShip);
    }
  }

  /**
   * Constructs shallow-cloned render snapshot for instant replay playback.
   * Feeds replayFrame ships, projectiles, tick, and non-destructively maps destroyed asteroids.
   * Deduplicates replay frame events to fire particle bursts exactly once per unique frameIndex.
   */
  buildReplayRenderSnapshot(snapshot) {
    if (!snapshot?.replayActive || !snapshot?.replayFrame) {
      return snapshot;
    }
    const rf = snapshot.replayFrame;
    const replayPass = Math.max(1, Math.round(Number(snapshot.replayPass) || 1));
    const frameIdx = rf.frameIndex !== undefined ? rf.frameIndex : rf.tick;
    const frameKey = `${replayPass}:${frameIdx}`;
    const isNewFrame = frameIdx !== this._lastReplayFrameIndex || frameKey !== this._lastReplayFrameKey;
    if (isNewFrame) {
      this._lastReplayFrameIndex = frameIdx;
      this._lastReplayFrameKey = frameKey;
    }

    const sector = applyReplayFrameToSector(snapshot.sector, rf, { stickyDestroyed: false });

    const replayShips = {};
    if (rf.ships) {
      for (const [id, s] of Object.entries(rf.ships)) {
        if (!s) continue;
        const rebootScale = (s.hullClass && s.hyperspace?.rebootCause !== 'ion_surge')
          ? getHullDescriptor(s.hullClass).ftl.rebootScale
          : 1.0;
        const rebootDuration = s.hyperspace?.rebootDuration ?? (7.0 * rebootScale);
        const stage1Sec = s.hyperspace?.stage1Sec ?? (4.0 * rebootScale);
        replayShips[id] = {
          ...s,
          hyperspace: {
            ...(s.hyperspace || { state: 'ready', charge: 0 }),
            rebootDuration,
            stage1Sec,
          },
          sensorsOnline: s.sensorsOnline ?? (s.hyperspace?.state !== 'jumping' && (s.hyperspace?.state !== 'rebooting' || (s.hyperspace?.rebootTimer ?? 0) >= rebootDuration)),
          externalViewsOnline: s.externalViewsOnline ?? (s.hyperspace?.state !== 'jumping' && (s.hyperspace?.state !== 'rebooting' || (s.hyperspace?.rebootTimer ?? 0) >= stage1Sec)),
          shields: {
            ...(s.shields || {}),
            online: s.shields?.online || { fore: true, aft: true, port: true, starboard: true },
          },
        };
      }
    }

    return {
      ...snapshot,
      tick: rf.tick ?? snapshot.tick,
      slowMoActive: rf.slowMoActive ?? snapshot.slowMoActive,
      ships: rf.ships ? replayShips : snapshot.ships,
      projectiles: rf.projectiles || [],
      events: isNewFrame ? (rf.events || []) : [],
      sector,
    };
  }

  /**
   * Updates replay broadcast camera: frames both ships cleanly at start,
   * then smoothly zooms (<= 1.15) onto the doomed/destroyed victim ship.
   */
  updateReplayCamera(replaySnapshot, dt) {
    if (!replaySnapshot?.ships) return;
    const shipList = Object.keys(replaySnapshot.ships).map((k) => ({ id: k, ...replaySnapshot.ships[k] })).filter(Boolean);
    const winner = replaySnapshot.winner;
    const isWinning = (sh) => (replaySnapshot.matchMode === 'ffa'
      ? sh.id === winner
      : getShipAlliance(sh) === winner);
    const losers = shipList.filter((sh) => !isWinning(sh));

    // Determine doomed/destroyed victim ship: first destroyed, else weakest loser
    let victim = shipList.find((sh) => sh.hullHp <= 0) || null;
    if (!victim && winner && winner !== 'tie' && losers.length) {
      victim = losers.reduce((a, b) => ((b.hullHp ?? 1e9) < (a.hullHp ?? 1e9) ? b : a));
    }

    const posShips = shipList.filter((sh) => sh.pos);
    const hasBoth = posShips.length >= 2;
    const mean = (k) => (posShips.length ? posShips.reduce((a, sh) => a + (sh.pos[k] || 0), 0) / posShips.length : 0);
    const midX = mean('x');
    const midY = mean('y');
    const midZ = mean('z');

    let dist = 1000;
    if (hasBoth) {
      dist = 0;
      for (const sh of posShips) {
        dist = Math.max(dist, 2 * Math.hypot(sh.pos.x - midX, sh.pos.y - midY, (sh.pos.z || 0) - midZ));
      }
    }
    const fitZoom = Math.max(0.15, Math.min(0.55, 1200 / (dist + 600)));

    if (!this._replayCamInitialized) {
      this.replayCamera.x = midX;
      this.replayCamera.y = midY;
      this.replayCamera.z = midZ;
      this.replayCamera.zoom = fitZoom;
      this._replayCamInitialized = true;
      return;
    }

    let targetX = midX;
    let targetY = midY;
    let targetZ = midZ;
    let targetZoom = fitZoom;

    if (victim?.pos && (victim.hullHp <= 0 || replaySnapshot.slowMoActive)) {
      targetX = victim.pos.x;
      targetY = victim.pos.y;
      targetZ = victim.pos.z || 0;
      targetZoom = Math.min(1.15, 0.95);
    }

    const lerpRate = Math.min(1.0, (dt || 0.016) * 2.5);
    this.replayCamera.x += (targetX - this.replayCamera.x) * lerpRate;
    this.replayCamera.y += (targetY - this.replayCamera.y) * lerpRate;
    this.replayCamera.z += (targetZ - this.replayCamera.z) * lerpRate;
    this.replayCamera.zoom += (targetZoom - this.replayCamera.zoom) * lerpRate;
    this.replayCamera.zoom = Math.min(1.15, Math.max(0.15, this.replayCamera.zoom));
  }

  /**
   * Updates replay mode class on body, toggles #replay-hud-banner, and updates progress fill.
   */
  updateReplayBanner(snapshot) {
    const isReplay = Boolean(snapshot?.replayActive);
    const replayPass = isReplay ? Math.max(1, Math.round(Number(snapshot?.replayPass) || 1)) : 0;
    const passChanged = isReplay && this._wasReplayActive && replayPass !== this._lastReplayPass;

    if ((isReplay && !this._wasReplayActive) || passChanged) {
      if (isReplay && !this._wasReplayActive && typeof this.closeLobby === 'function') {
        this.closeLobby({ force: true });
      }
      this._lastReplayFrameIndex = -1;
      this._lastReplayFrameKey = null;
      this._lastReplayAudioFrameIndex = -1;
      this._lastReplayAudioKey = null;
      this._replayCamInitialized = false;
      if (Array.isArray(this._carryRenderEvents)) {
        this._carryRenderEvents = [];
      }
      this.replayInterpolator?.reset?.();
      this._lastReplayInterpFrame = undefined;
    } else if (!isReplay && this._wasReplayActive) {
      this._lastReplayFrameIndex = -1;
      this._lastReplayFrameKey = null;
      this._lastReplayAudioFrameIndex = -1;
      this._lastReplayAudioKey = null;
      this._replayCamInitialized = false;
    }
    this._wasReplayActive = isReplay;
    this._lastReplayPass = replayPass;

    if (typeof document !== 'undefined') {
      document.body?.classList?.toggle('replay-mode', isReplay);

      const banner = document.getElementById('replay-hud-banner');
      if (banner) {
        if (isReplay) {
          banner.classList.remove('hidden');
        } else {
          banner.classList.add('hidden');
        }
      }

      const label = banner?.querySelector?.('.replay-banner-label') || document.querySelector?.('.replay-banner-label');
      if (label) {
        const totalPasses = Math.round(Number(snapshot?.replayTotalPasses) || 0);
        label.textContent = (isReplay && replayPass >= 1 && totalPasses > 1)
          ? `INSTANT REPLAY — CAMERA ${replayPass}/${totalPasses}`
          : 'INSTANT REPLAY — FINAL IMPACT';
      }

      const fill = document.getElementById('replay-progress-fill');
      if (fill) {
        const pct = Math.max(0, Math.min(100, Math.round((snapshot?.replayProgress || 0) * 100)));
        fill.style.width = `${pct}%`;
      }
    }
  }

  /**
   * Updates Kobayashi Maru simulation HUD banner (wave, transport status, survivors, score).
   */
  updateKobayashiHud(snapshot) {
    if (typeof document === 'undefined') return;
    const banner = document.getElementById('km-hud-banner');
    if (!banner) return;

    const show = Boolean(
      snapshot?.matchMode === 'kobayashi_maru' &&
      snapshot?.kobayashiMaru &&
      snapshot?.state === 'playing' &&
      !snapshot?.replayActive
    );
    if (!show) {
      banner.classList.add('hidden');
      banner.classList.remove('km-transport-lost');
      return;
    }

    const km = snapshot.kobayashiMaru;
    const tr = snapshot.sector?.kmTransport;
    banner.classList.remove('hidden');
    banner.classList.toggle('km-transport-lost', Boolean(tr?.destroyed));

    const waveEl = document.getElementById('km-hud-wave');
    if (waveEl) {
      const waveNum = Number(km.wave) || 0;
      const nextSec = Math.max(0, Math.ceil(Number(km.nextWaveInSec) || 0));
      if (waveNum <= 0) {
        waveEl.textContent = `NEXT WAVE ${nextSec}S`;
      } else if ((km.hostilesAlive ?? 0) === 0 && nextSec > 0) {
        waveEl.textContent = `WAVE ${waveNum} · NEXT ${nextSec}S`;
      } else {
        waveEl.textContent = `WAVE ${waveNum}`;
      }
    }

    const transportEl = document.getElementById('km-hud-transport');
    if (transportEl) {
      if (!tr || tr.destroyed) {
        transportEl.textContent = 'LOST';
      } else {
        const hullPct = Math.round(((tr.hullHp ?? 0) / (tr.maxHullHp || 1)) * 100);
        const shdPct = Math.round(((tr.shieldHp ?? 0) / (tr.maxShieldHp || 1)) * 100);
        transportEl.textContent = `HULL ${hullPct}% · SHD ${shdPct}%`;
      }
    }

    const survivorsEl = document.getElementById('km-hud-survivors');
    if (survivorsEl) {
      const myHero = Array.isArray(km.heroes) ? km.heroes.find((h) => h && h.shipId === this.team) : null;
      const aboardOnMe = myHero?.aboard ?? 0;
      const aboardOnTransport = tr?.survivorsAboard ?? 0;
      const rescued = km.survivorsRescued ?? 0;
      survivorsEl.textContent = `${aboardOnTransport} ABOARD / ${aboardOnMe} ON SHIP / ${rescued} RESCUED`;
    }

    const scoreEl = document.getElementById('km-hud-score');
    if (scoreEl) {
      scoreEl.textContent = `${km.score?.total || 0} PTS`;
    }
  }

  /**
   * Updates battle conclusion overlay: displays Victorious or Destroyed banner
   * when battle concludes, keeping exact casing with zero decorative emojis.
   */
  updateBattleOutcomeOverlay(snapshot) {
    if (typeof document === 'undefined') return;

    const overlay = document.getElementById('battle-outcome-overlay');
    if (!overlay) return;

    const isGameOver = snapshot?.state === 'gameover' || snapshot?.state === 'game_over';
    if (!isGameOver || snapshot?.replayActive) {
      overlay.classList.add('hidden');
      overlay.classList.remove('outcome-victorious', 'outcome-destroyed', 'outcome-draw');
      return;
    }

    overlay.classList.remove('hidden', 'outcome-victorious', 'outcome-destroyed', 'outcome-draw');

    const titleEl = document.getElementById('battle-outcome-title');
    const subtitleEl = document.getElementById('battle-outcome-subtitle');

    if (snapshot?.kobayashiMaru) {
      const km = snapshot.kobayashiMaru;
      const tr = snapshot.sector?.kmTransport;
      const rescued = km.survivorsRescued ?? 0;
      const isVictorious = rescued > 0 && km.outcome === 'withdrew';
      overlay.classList.add(isVictorious ? 'outcome-victorious' : 'outcome-destroyed');
      if (titleEl) {
        titleEl.textContent = km.rating || 'SIMULATION CONCLUDED';
      }
      if (subtitleEl) {
        subtitleEl.textContent = `SCORE ${km.score?.total ?? 0} — RESCUED ${rescued}/${tr?.survivorsTotal ?? 600} (${km.score?.survivors ?? 0} PTS) · SURVIVAL ${km.score?.time ?? 0} · KILLS ${km.score?.kills ?? 0}`;
      }
      return;
    }

    const victor = getVictorLabels(snapshot);
    if (victor.kind === 'win') {
      const won = isWinner(snapshot, this.team);
      overlay.classList.add(won ? 'outcome-victorious' : 'outcome-destroyed');
      if (titleEl) {
        titleEl.textContent = won ? 'Victorious' : 'Destroyed';
      }
      if (subtitleEl) {
        if (won) {
          subtitleEl.textContent = 'HOSTILE VESSEL ELIMINATED — SECTOR CONTROL SECURED';
        } else {
          const enemyShipName = snapshot.matchMode === 'ffa'
            ? getShipDisplayName(snapshot?.ships?.[victor.winner] || { id: victor.winner })
            : victor.title.replace(/^VICTOR: /, '');
          const myShip = snapshot?.ships?.[this.team];
          if (myShip?.reactorMeltdown?.exploded) {
            subtitleEl.textContent = 'CATASTROPHIC HULL COLLAPSE — REACTOR CORE MELTDOWN';
          } else {
            subtitleEl.textContent = `CATASTROPHIC HULL COLLAPSE — DESTROYED BY ${enemyShipName}`;
          }
        }
      }
    } else {
      overlay.classList.add('outcome-draw');
      if (titleEl) {
        titleEl.textContent = 'Tie';
      }
      if (subtitleEl) {
        subtitleEl.textContent = 'MUTUAL DESTRUCTION — NO COMBAT SURVIVORS';
      }
    }
  }

  /**
   * Applies the resolved drydock screen ('mode' | 'fleet' | 'ship') to the LCARS window & stage nav.
   * @private
   */
  _applyDrydockScreen(screen, snapshot) {
    if (typeof document === 'undefined') return;
    const lobbyEl = document.getElementById('lobby-overlay');
    const lcarsWindow = lobbyEl?.querySelector?.('.lcars-window') || document.querySelector?.('.lcars-window');
    if (lcarsWindow?.dataset) {
      lcarsWindow.dataset.drydockScreen = screen;
    }

    const me = this.getMyServerPlayer(snapshot);
    const isLobbyState = !snapshot || snapshot.state === 'lobby';
    const hasDeployedShip = Boolean(me?.shipId);

    const stageNav = document.getElementById('drydock-stage-nav');
    const stageSteps = stageNav?.querySelectorAll?.('.drydock-stage-step')
      || document.querySelectorAll?.('.drydock-stage-step')
      || [];
    for (const step of stageSteps) {
      const stepStage = step.dataset?.stage;
      const active = stepStage === screen;
      step.classList?.toggle?.('active', active);
      if (active) step.setAttribute?.('aria-current', 'step');
      else step.removeAttribute?.('aria-current');
      if (stepStage === 'mode') {
        step.disabled = !isLobbyState || screen === 'mode';
      } else if (stepStage === 'fleet') {
        step.disabled = screen === 'mode' || screen === 'fleet';
      } else if (stepStage === 'ship') {
        step.disabled = !hasDeployedShip || screen === 'ship';
      }
    }

    const btnBackToModes = document.getElementById('btn-back-to-modes');
    if (btnBackToModes) {
      btnBackToModes.disabled = !isLobbyState;
      btnBackToModes.classList?.toggle?.('hidden', !isLobbyState);
    }
    if (screen !== 'fleet' || !isLobbyState) {
      this._setHidden('drydock-back-confirm', true);
    }

    const opsTelemetry = document.getElementById('lcars-ops-telemetry');
    if (opsTelemetry) {
      const state = snapshot?.state || 'lobby';
      if (state === 'playing') {
        opsTelemetry.textContent = 'LIVE OPS // IN COMBAT';
      } else if (state === 'gameover' || state === 'game_over') {
        if (screen === 'ship') opsTelemetry.textContent = 'POST-ACTION // SHIP OUTFITTING';
        else if (screen === 'fleet') opsTelemetry.textContent = 'POST-ACTION // FLEET STAGING';
        else opsTelemetry.textContent = 'POST-ACTION // MODE SELECT';
      } else {
        if (screen === 'fleet') opsTelemetry.textContent = 'LOBBY // FLEET STAGING';
        else if (screen === 'ship') opsTelemetry.textContent = 'LOBBY // SHIP OUTFITTING';
        else opsTelemetry.textContent = 'LOBBY // MODE SELECT';
      }
    }

    const footerStatus = document.getElementById('drydock-footer-status');
    if (footerStatus) {
      const me = this.getMyServerPlayer(snapshot);
      if (screen === 'mode') {
        footerStatus.textContent = 'SELECT MISSION PROFILE TO STAGE FLEET';
      } else if (screen === 'fleet') {
        footerStatus.textContent = snapshot?.state === 'playing'
          ? 'SELECT A LIVE VESSEL TO DEPLOY MID-MATCH'
          : 'ADD VESSELS OR DEPLOY TO A SHIP';
      } else if (me?.station) {
        footerStatus.textContent = `STATION CLAIMED: ${formatStationName(me.station)}`;
      } else {
        footerStatus.textContent = 'CLAIM A CREW STATION OR LAUNCH';
      }
    }
  }

  /**
   * Renders a 3-pip bridge crew readiness strip into `container`.
   * @private
   */
  _renderCrewReadinessPips(container, shipCrew, aiEnabled, { pipClass = 'fleet-crew-pip', compact = false } = {}) {
    if (!container || typeof document === 'undefined' || typeof document.createElement !== 'function') return;
    const stationShort = { helm: 'HELM', weapons: 'GUN', engineer: 'ENG' };
    container.textContent = '';
    for (const st of ['helm', 'weapons', 'engineer']) {
      const occ = shipCrew.find((p) => p.station === st) || null;
      const pip = document.createElement('span');
      pip.className = pipClass;
      pip.dataset.station = st;
      let statusText;
      if (occ) {
        if (occ.id === this.playerId) {
          pip.classList.add('is-you');
          statusText = compact ? 'YOU' : `${occ.name || 'Commander'} (YOU)`;
        } else {
          pip.classList.add('is-human', 'is-occupied');
          statusText = occ.name || (compact ? 'CREW' : 'Commander');
        }
      } else if (aiEnabled) {
        pip.classList.add('is-ai');
        statusText = 'AI';
      } else {
        pip.classList.add('is-open');
        statusText = 'OPEN';
      }
      if (compact) {
        pip.textContent = `${stationShort[st]}: ${statusText}`;
      } else {
        const roleSpan = document.createElement('span');
        roleSpan.className = 'fleet-crew-pip-role';
        roleSpan.textContent = `${stationShort[st]}: `;
        const occSpan = document.createElement('span');
        occSpan.className = 'fleet-crew-pip-occupant';
        occSpan.textContent = statusText;
        pip.appendChild(roleSpan);
        pip.appendChild(occSpan);
      }
      container.appendChild(pip);
    }
  }

  /**
   * Resolves normalized drydock card metadata for a ship in the fleet roster/manifest.
   * @private
   */
  _resolveDrydockShipMeta(snapshot, shipId, { isFfa = false, players = [] } = {}) {
    const cfg = snapshot.drydock?.[shipId] || {};
    const ship = snapshot.ships?.[shipId] || {};
    const hullClass = cfg.hullClass || ship.hullClass || 'nebulon_b';
    const hullOption = getHullOptionLabel(hullClass) || hullClass.toUpperCase();
    const shipName = cfg.name || ship.name || getShipDisplayName({ id: shipId, ...ship });
    const alliance = cfg.alliance || (shipId.startsWith('ship_') ? 'ffa' : getShipAlliance({ id: shipId, ...ship }));
    const spec = getShipSpec(hullClass, cfg.modules, alliance);
    const isFfaShip = isFfa || alliance === 'ffa' || shipId.startsWith('ship_');
    const dead = Boolean(ship.destroyed || (ship.hullHp !== undefined && ship.hullHp <= 0));
    const isDestroyedInPlay = snapshot.state === 'playing' && dead;
    const crew = players.filter((p) => p && !p.isSpectator && (p.shipId || p.team) === shipId);
    const modsKey = cfg.modules
      ? `${cfg.modules.helm || ''},${cfg.modules.weapons || ''},${cfg.modules.engineer || ''}`
      : '';
    const crewKey = crew
      .map((p) => `${p.id}:${p.name}:${p.station || ''}`)
      .join(',');
    return {
      cfg,
      ship,
      hullClass,
      hullOption,
      shipName,
      alliance,
      spec,
      isFfaShip,
      dead,
      isDestroyedInPlay,
      crew,
      modsKey,
      crewKey,
    };
  }

  /**
   * Dispatches a `deploy_to_ship` command with synced player callsign and LCARS chirp.
   * @private
   */
  _requestDeployToShip(shipId, btnEl) {
    const name = this._syncPlayerName({ sendIfConnected: Boolean(this.playerId) });
    this.sound?.playLcarsChirp?.('deploy');
    const payload = { type: 'deploy_to_ship', shipId };
    if (name) payload.name = name;
    const preferredShipName = this._loadStoredVesselName();
    if (preferredShipName) payload.preferredShipName = preferredShipName;
    this.send(payload);
    btnEl?.blur?.();
  }

  /**
   * Dispatches an `add_ship` command with optional stored preferred vessel name.
   * @private
   */
  _requestAddShip(alliance) {
    this.sound?.playLcarsChirp?.('select');
    const payload = { type: 'add_ship', alliance };
    const preferredShipName = this._loadStoredVesselName();
    if (preferredShipName) payload.preferredShipName = preferredShipName;
    this.send(payload);
  }

  /**
   * Updates the Screen 3 deployed ship header hull outline SVG and alliance accent.
   * @private
   */
  _updateDeployedHullSvg(hullClass, alliance) {
    if (typeof document === 'undefined') return;
    const svgEl = document.getElementById('deployed-ship-hull-svg');
    if (!svgEl) return;
    const nextAlliance = alliance || 'alpha';
    if (svgEl.dataset) {
      svgEl.dataset.alliance = nextAlliance;
    } else {
      svgEl.setAttribute?.('data-alliance', nextAlliance);
    }
    updateHullOutlineSvg(svgEl, hullClass);
  }

  /**
   * Renders the Screen 3 Fleet Manifest & Crew Deployment overview (#ship-fleet-overview).
   * @private
   */
  _renderShipFleetOverview(snapshot, { shipOrder = [], players = [], effectiveShipId = null, isFfa = false, aiEnabled = true } = {}) {
    if (!snapshot || typeof document === 'undefined' || typeof document.createElement !== 'function') return;
    const container = document.getElementById('ship-fleet-overview');
    if (!container) return;

    const mode = snapshot.matchMode || '1v1';
    const order = Array.isArray(shipOrder) ? shipOrder : [];
    const playerList = Array.isArray(players) ? players : [];
    const metas = order.map((sid) => ({
      sid,
      ...this._resolveDrydockShipMeta(snapshot, sid, { isFfa, players: playerList }),
    }));

    const overviewKey = [
      snapshot.state,
      mode,
      aiEnabled ? '1' : '0',
      effectiveShipId || '',
      this.playerId || '',
      ...metas.map((m) => `${m.sid}:${m.shipName}:${m.alliance}:${m.hullClass}:${m.dead}:${m.crewKey}`),
    ].join('|');

    if (this._shipFleetOverviewKey === overviewKey) return;
    this._shipFleetOverviewKey = overviewKey;
    container.textContent = '';

    const stationLabels = { helm: 'HELM', weapons: 'GUN', engineer: 'ENG' };

    for (const meta of metas) {
      const {
        sid: shipId,
        hullClass,
        hullOption,
        shipName,
        alliance,
        spec,
        isFfaShip,
        isDestroyedInPlay,
        crew,
      } = meta;
      const isDeployed = shipId === effectiveShipId;

      const card = document.createElement('div');
      card.className = 'ship-overview-card';
      if (isFfaShip) card.classList.add('is-ffa');
      else if (alliance === 'omega') card.classList.add('is-omega');
      else if (alliance === 'sigma') card.classList.add('is-sigma');
      if (isDeployed) card.classList.add('is-deployed');
      if (isDestroyedInPlay) card.classList.add('is-destroyed');
      card.dataset.shipId = shipId;

      const visualRow = document.createElement('div');
      visualRow.className = 'ship-overview-visual-row';
      const hullSvg = createHullOutlineSvg(hullClass, { className: 'drydock-hull-svg ship-overview-svg' });
      if (hullSvg) visualRow.appendChild(hullSvg);

      const metaCol = document.createElement('div');
      metaCol.className = 'ship-overview-meta';

      const head = document.createElement('div');
      head.className = 'ship-overview-head';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'ship-overview-name';
      nameSpan.textContent = shipName;
      head.appendChild(nameSpan);

      if (isDeployed) {
        const youBadge = document.createElement('span');
        youBadge.className = 'fleet-you-badge';
        youBadge.textContent = 'YOU ARE HERE';
        head.appendChild(youBadge);
      }

      const allianceSpan = document.createElement('span');
      allianceSpan.className = 'ship-overview-alliance';
      allianceSpan.textContent = isFfaShip ? 'INDEPENDENT' : `${alliance.toUpperCase()} ALLIANCE`;
      head.appendChild(allianceSpan);

      metaCol.appendChild(head);

      const hullEl = document.createElement('div');
      hullEl.className = 'ship-overview-hull';
      hullEl.textContent = `${hullOption} // ${spec.maxHullHp} HP`;
      metaCol.appendChild(hullEl);

      visualRow.appendChild(metaCol);
      card.appendChild(visualRow);

      const crewEl = document.createElement('div');
      crewEl.className = 'ship-overview-crew';
      if (crew.length === 0) {
        const emptyEl = document.createElement('span');
        emptyEl.className = 'ship-overview-crew-empty';
        emptyEl.textContent = aiEnabled ? 'AI CREW ONLY' : 'NO CREW';
        crewEl.appendChild(emptyEl);
      } else {
        for (const p of crew) {
          const pill = document.createElement('span');
          pill.className = 'ship-overview-crew-pill';
          pill.dataset.station = p.station || 'unseated';
          if (p.id === this.playerId) pill.classList.add('is-you');
          const roleLabel = p.station ? (stationLabels[p.station] || 'UNSEATED') : 'UNSEATED';
          pill.textContent = `${p.name || 'Commander'} (${roleLabel})`;
          crewEl.appendChild(pill);
        }
      }
      card.appendChild(crewEl);

      if (shipId !== effectiveShipId) {
        const actions = document.createElement('div');
        actions.className = 'ship-overview-actions';
        const switchBtn = document.createElement('button');
        switchBtn.type = 'button';
        switchBtn.className = 'btn-switch-ship';
        switchBtn.dataset.shipId = shipId;
        switchBtn.disabled = isDestroyedInPlay;
        switchBtn.textContent = isDestroyedInPlay ? 'DESTROYED' : 'SWITCH TO VESSEL';
        switchBtn.addEventListener('click', (e) => {
          e?.preventDefault?.();
          this._requestDeployToShip(shipId, switchBtn);
        });
        actions.appendChild(switchBtn);
        card.appendChild(actions);
      }

      container.appendChild(card);
    }
  }

  /**
   * Updates lobby station slot buttons, 3-tier drydock screens, AI/FF toggles, and drydock selects from snapshot.
   */
  updateLobbyUI(snapshot) {
    if (!snapshot || typeof document === 'undefined') return;
    this._lastLobbySnapshot = snapshot;

    const players = Array.isArray(snapshot.players) ? snapshot.players : [];
    const me = this.getMyServerPlayer(snapshot);
    const deployedShipId = me?.shipId || null;
    this._deployedShipId = deployedShipId;
    if (deployedShipId) this.team = deployedShipId;

    // 0. Persistent player callsign sync (never overwrite while user is focused on input)
    const nameInput = document.getElementById('player-name-input');
    if (nameInput && me?.name && document.activeElement !== nameInput && !this._nameDebounceTimer) {
      if (this._pendingInitialNameSync && me.name !== this._pendingInitialNameSync) {
        // Keep stored localStorage name until server acknowledges update_name
      } else {
        if (this._pendingInitialNameSync && me.name === this._pendingInitialNameSync) {
          this._pendingInitialNameSync = null;
        }
        if (!this._lastSentPlayerName || me.name === this._lastSentPlayerName) {
          nameInput.value = me.name;
        }
      }
    }

    // 0b. Resolve and apply 3-tier Drydock screen (mode -> fleet -> ship)
    const screen = this._resolveDrydockScreen(snapshot);
    this._applyDrydockScreen(screen, snapshot);

    // 0c. Screen 1 mode card highlight
    const mode = snapshot.matchMode || '1v1';
    const activeCategory = mode === 'ffa'
      ? 'ffa'
      : (mode === 'kobayashi_maru' || mode === 'wave_raid' ? 'kobayashi_maru' : 'teams');
    const modeScreen = document.getElementById('drydock-screen-mode');
    const modeCards = modeScreen?.querySelectorAll?.('.drydock-mode-card')
      || document.querySelectorAll?.('[data-mode-choice]')
      || [];
    for (const card of modeCards) {
      const choice = card.dataset?.modeChoice;
      card.classList?.toggle?.('is-active', choice === activeCategory);
      card.disabled = snapshot.state === 'playing';
    }

    // 1. Update station slots (legacy compat cards + Screen 3 #ship-station-slots)
    const slotButtons = document.querySelectorAll('.btn-station-slot');
    const deployedShip = deployedShipId ? snapshot.ships?.[deployedShipId] : null;
    const deployedShipDead = Boolean(
      snapshot.state === 'playing' &&
      deployedShip &&
      (deployedShip.destroyed || (deployedShip.hullHp !== undefined && deployedShip.hullHp <= 0))
    );

    slotButtons.forEach((btn) => {
      const isScreen3Slot = Boolean(btn.classList?.contains?.('btn-ship-station-slot'));
      if (isScreen3Slot && btn.dataset) {
        btn.dataset.team = deployedShipId || '';
      }
      const team = isScreen3Slot ? deployedShipId : btn.dataset.team;
      const station = btn.dataset.station;
      const occupant = team
        ? players.find((p) => (p.shipId || p.team) === team && p.station === station && !p.isSpectator)
        : null;
      const occupantSpan = btn.querySelector('.slot-occupant');
      const actionTagSpan = btn.querySelector?.('.slot-action-tag');

      if (isScreen3Slot) {
        btn.disabled = !deployedShipId || deployedShipDead;
      }

      if (occupant) {
        btn.classList.add('occupied');
        if (occupant.id === this.playerId) {
          btn.classList.add('selected');
          if (occupantSpan) occupantSpan.textContent = `${occupant.name} (YOU)`;
          if (actionTagSpan) actionTagSpan.textContent = 'ACTIVE';
        } else {
          btn.classList.remove('selected');
          if (occupantSpan) occupantSpan.textContent = occupant.name;
          if (actionTagSpan) actionTagSpan.textContent = 'SWAP';
        }
      } else {
        btn.classList.remove('occupied');
        btn.classList.remove('selected');
        if (occupantSpan) {
          occupantSpan.textContent =
            snapshot.aiEnabled !== false ? 'UNASSIGNED (AI)' : 'UNASSIGNED';
        }
        if (actionTagSpan) {
          actionTagSpan.textContent =
            snapshot.aiEnabled !== false ? 'AI AUTO-CREW' : 'CLAIM';
        }
      }
    });

    // 2. Sync AI Bots & Friendly Fire toggles
    const toggleBots = document.getElementById('toggle-ai-bots');
    if (toggleBots && document.activeElement !== toggleBots) {
      toggleBots.checked = snapshot.aiEnabled !== false;
    }
    const toggleFf = document.getElementById('toggle-friendly-fire');
    if (toggleFf) {
      if (document.activeElement !== toggleFf) {
        toggleFf.checked = snapshot.friendlyFire !== false;
      }
      toggleFf.disabled = snapshot.state !== 'lobby';
    }

    // 2b. Sync Arena Preset & Match Mode selectors
    const matchModeSelect = document.getElementById('match-mode-select');
    if (matchModeSelect) {
      if (snapshot.matchMode && document.activeElement !== matchModeSelect) {
        matchModeSelect.value = snapshot.matchMode;
      }
      matchModeSelect.disabled = snapshot.state !== 'lobby';
    }

    const arenaPresetSelect = document.getElementById('arena-preset-select');
    if (arenaPresetSelect) {
      if (snapshot.arenaPreset && document.activeElement !== arenaPresetSelect) {
        arenaPresetSelect.value = snapshot.arenaPreset;
      }
      arenaPresetSelect.disabled = snapshot.state !== 'lobby';
    }

    // 2c. Screen 2 Fleet Staging controls & roster
    const shipOrder = Array.isArray(snapshot.shipOrder) ? snapshot.shipOrder : Object.keys(snapshot.ships || {});
    const isWaveRaid = mode === 'wave_raid';
    const isKobayashi = mode === 'kobayashi_maru' || isWaveRaid;
    const isFfa = mode === 'ffa';
    const isTeams = !isFfa && !isKobayashi;
    const maxShips = isKobayashi ? 3 : 6;
    const isLobby = snapshot.state === 'lobby';

    const allianceOf = (id) => snapshot.drydock?.[id]?.alliance || getShipAlliance({ id });
    const alphaCount = shipOrder.filter((id) => allianceOf(id) === 'alpha').length;
    const omegaCount = shipOrder.filter((id) => allianceOf(id) === 'omega').length;
    const sigmaCount = shipOrder.filter((id) => allianceOf(id) === 'sigma').length;

    const fleetCountEl = document.getElementById('fleet-ship-count');
    if (fleetCountEl) {
      fleetCountEl.textContent = `${shipOrder.length} / ${maxShips} SHIPS`;
    }
    const countEl = document.getElementById('drydock-ship-count');
    if (countEl) {
      countEl.textContent = `${shipOrder.length} / ${maxShips} SHIPS`;
    }

    const btnAddAlpha = document.getElementById('btn-add-ship-alpha');
    if (btnAddAlpha) {
      btnAddAlpha.classList?.toggle('hidden', !isLobby || isFfa);
      btnAddAlpha.disabled = !isLobby || shipOrder.length >= maxShips || alphaCount >= 3;
      btnAddAlpha.textContent = '+ ADD ALPHA SHIP';
    }
    const btnAddOmega = document.getElementById('btn-add-ship-omega');
    if (btnAddOmega) {
      btnAddOmega.classList?.toggle('hidden', !isLobby || !isTeams);
      btnAddOmega.disabled = !isLobby || shipOrder.length >= maxShips || !isTeams || omegaCount >= 3;
    }
    const btnAddSigma = document.getElementById('btn-add-ship-sigma');
    if (btnAddSigma) {
      btnAddSigma.classList?.toggle('hidden', !isLobby || !isTeams);
      btnAddSigma.disabled = !isLobby || shipOrder.length >= maxShips || !isTeams || sigmaCount >= 3;
    }
    const btnAddFfa = document.getElementById('btn-add-ship-ffa');
    if (btnAddFfa) {
      btnAddFfa.classList?.toggle('hidden', !isLobby || !isFfa);
      btnAddFfa.disabled = !isLobby || shipOrder.length >= maxShips || !isFfa;
    }

    const fleetRoster = document.getElementById('fleet-staging-roster');
    if (fleetRoster && typeof document.createElement === 'function') {
      const minShips = isKobayashi ? 1 : 2;
      const fleetMetas = shipOrder.map((sid) => ({
        sid,
        ...this._resolveDrydockShipMeta(snapshot, sid, { isFfa, players }),
      }));
      const fleetKey = [
        snapshot.state,
        mode,
        snapshot.aiEnabled !== false ? '1' : '0',
        deployedShipId || '',
        this.playerId || '',
        ...fleetMetas.map((m) => `${m.sid}:${m.shipName}:${m.alliance}:${m.hullClass}:${m.modsKey}:${m.dead}:${m.crewKey}`),
      ].join('|');

      if (this._fleetRosterKey !== fleetKey) {
        this._fleetRosterKey = fleetKey;
        fleetRoster.textContent = '';
        const aiEnabled = snapshot.aiEnabled !== false;
        for (const meta of fleetMetas) {
          const {
            sid: shipId,
            hullClass,
            hullOption,
            shipName,
            alliance,
            spec,
            isFfaShip,
            isDestroyedInPlay,
            crew,
          } = meta;
          const isDeployed = deployedShipId === shipId;

          const card = document.createElement('div');
          card.className = 'fleet-ship-card';
          if (isFfaShip) card.classList.add('is-ffa');
          else if (alliance === 'omega') card.classList.add('is-omega');
          else if (alliance === 'sigma') card.classList.add('is-sigma');
          if (isDeployed) card.classList.add('is-deployed');
          card.dataset.shipId = shipId;

          const head = document.createElement('div');
          head.className = 'fleet-ship-head';
          const nameSpan = document.createElement('span');
          nameSpan.className = 'fleet-ship-name';
          nameSpan.textContent = shipName;
          head.appendChild(nameSpan);
          if (isDeployed) {
            const youBadge = document.createElement('span');
            youBadge.className = 'fleet-you-badge';
            youBadge.textContent = 'YOU ARE HERE';
            head.appendChild(youBadge);
          }
          const badgeSpan = document.createElement('span');
          badgeSpan.className = 'fleet-ship-alliance';
          badgeSpan.textContent = isFfaShip ? 'INDEPENDENT' : `${alliance.toUpperCase()} ALLIANCE`;
          head.appendChild(badgeSpan);
          card.appendChild(head);

          const visualRow = document.createElement('div');
          visualRow.className = 'fleet-ship-visual-row';
          const hullSvg = createHullOutlineSvg(hullClass, { className: 'drydock-hull-svg fleet-ship-svg' });
          if (hullSvg) visualRow.appendChild(hullSvg);

          const metaCol = document.createElement('div');
          metaCol.className = 'fleet-ship-meta';

          const hullEl = document.createElement('div');
          hullEl.className = 'fleet-ship-hull';
          hullEl.textContent = `CLASS: ${hullOption}`;
          metaCol.appendChild(hullEl);

          const specsBadge = document.createElement('div');
          specsBadge.className = 'fleet-ship-specs-badge';
          specsBadge.textContent = `${formatHullClassTag(hullClass)} // ${spec.maxHullHp} HP`;
          metaCol.appendChild(specsBadge);

          visualRow.appendChild(metaCol);
          card.appendChild(visualRow);

          const readiness = document.createElement('div');
          readiness.className = 'fleet-crew-readiness';
          this._renderCrewReadinessPips(readiness, crew, aiEnabled, { pipClass: 'fleet-crew-pip', compact: false });
          card.appendChild(readiness);

          const actions = document.createElement('div');
          actions.className = 'fleet-ship-actions';

          const deployBtn = document.createElement('button');
          deployBtn.type = 'button';
          deployBtn.className = 'btn-deploy-ship';
          deployBtn.dataset.shipId = shipId;
          deployBtn.disabled = isDestroyedInPlay;
          deployBtn.textContent = isDestroyedInPlay
            ? 'DESTROYED'
            : (isDeployed ? 'DEPLOYED' : 'DEPLOY TO VESSEL');
          deployBtn.addEventListener('click', (e) => {
            e?.preventDefault?.();
            this._requestDeployToShip(shipId, deployBtn);
          });

          const sameAllianceCount = shipOrder.filter((id) => allianceOf(id) === alliance).length;
          const removeBlocked = !isLobby || shipOrder.length <= minShips || (!isFfa && !isKobayashi && sameAllianceCount <= 1);
          const removeBtn = document.createElement('button');
          removeBtn.type = 'button';
          removeBtn.className = 'btn-remove-ship';
          removeBtn.dataset.removeShip = shipId;
          removeBtn.disabled = removeBlocked;
          removeBtn.textContent = 'DECOMMISSION';
          removeBtn.addEventListener('click', (e) => {
            e?.preventDefault?.();
            this.sound?.playLcarsChirp?.('select');
            this.send({ type: 'remove_ship', shipId });
            removeBtn.blur?.();
          });

          actions.appendChild(deployBtn);
          actions.appendChild(removeBtn);
          card.appendChild(actions);

          fleetRoster.appendChild(card);
        }
      }
    }

    const unassignedContainer = document.getElementById('drydock-unassigned-list')
      || document.getElementById('drydock-unassigned-players');
    if (unassignedContainer && typeof document.createElement === 'function') {
      const unassigned = players.filter((p) => p && !p.isSpectator && !p.shipId);
      const unassignedKey = unassigned
        .map((p) => `${p.id}:${p.name}:${p.id === this.playerId ? '1' : '0'}`)
        .join('|');
      if (this._unassignedRenderKey !== unassignedKey) {
        this._unassignedRenderKey = unassignedKey;
        unassignedContainer.textContent = '';
        if (unassigned.length === 0) {
          const emptyEl = document.createElement('span');
          emptyEl.className = 'unassigned-empty';
          emptyEl.textContent = 'NO UNDEPLOYED PLAYERS';
          unassignedContainer.appendChild(emptyEl);
        } else {
          for (const p of unassigned) {
            const pill = document.createElement('span');
            pill.className = 'unassigned-player-pill';
            pill.textContent = p.id === this.playerId
              ? `${p.name || 'Commander'} (YOU)`
              : (p.name || 'Commander');
            unassignedContainer.appendChild(pill);
          }
        }
      }
    }

    // 3. Sync Screen 3 Ship Outfitting & Legacy Compat Drydock dropdowns
    const effectiveShipId = deployedShipId || this.team || 'alpha';
    const deployedCfg = snapshot.drydock?.[effectiveShipId];
    const deployedShipObj = snapshot.ships?.[effectiveShipId];
    const deployedHullClass = deployedCfg?.hullClass || deployedShipObj?.hullClass || 'nebulon_b';
    const deployedModules = deployedCfg?.modules || {};
    const deployedAlliance = deployedCfg?.alliance
      || (effectiveShipId.startsWith('ship_') ? 'ffa' : getShipAlliance({ id: effectiveShipId, ...deployedShipObj }));
    const isFfaShip = isFfa || deployedAlliance === 'ffa' || effectiveShipId.startsWith('ship_');
    const deployedSpec = getShipSpec(deployedHullClass, deployedModules, deployedAlliance);

    const serverShipName = deployedCfg?.name
      || deployedShipObj?.name
      || getShipDisplayName({ id: effectiveShipId, ...deployedShipObj });

    if (effectiveShipId !== this._lastShipNameShipId) {
      this._lastShipNameShipId = effectiveShipId;
      this._pendingVesselName = null;
      this._lastServerVesselName = null;
      this._lastClearedVesselShipId = null;
    }
    this._lastServerVesselName = serverShipName;
    if (
      this._pendingVesselName &&
      (deployedCfg?.name === this._pendingVesselName || deployedShipObj?.name === this._pendingVesselName)
    ) {
      this._persistVesselName(this._pendingVesselName);
      this._pendingVesselName = null;
    }

    const deployedTitleEl = document.getElementById('deployed-ship-title');
    if (deployedTitleEl) {
      deployedTitleEl.textContent = serverShipName;
    }
    const deployedRegistryEl = document.getElementById('deployed-ship-registry');
    if (deployedRegistryEl) {
      const prefix = deployedSpec.registry?.prefix || deployedSpec.registryPrefix || 'NCC';
      const numMatch = String(effectiveShipId).match(/_(\d+)$/);
      const orderIdx = shipOrder.indexOf(effectiveShipId);
      const shipCode = numMatch
        ? numMatch[1].padStart(2, '0')
        : String(orderIdx >= 0 ? orderIdx + 1 : 1).padStart(2, '0');
      deployedRegistryEl.textContent = `${prefix}-${shipCode}`;
    }
    const deployedAllianceEl = document.getElementById('deployed-ship-alliance');
    if (deployedAllianceEl) {
      deployedAllianceEl.textContent = isFfaShip ? 'INDEPENDENT VESSEL' : `${deployedAlliance.toUpperCase()} ALLIANCE`;
      deployedAllianceEl.className = `lcars-ship-badge lcars-ship-${isFfaShip ? 'ffa' : deployedAlliance}`;
    }

    const headerCrewPips = document.getElementById('ship-header-crew-pips');
    if (headerCrewPips && typeof document.createElement === 'function') {
      const aiEnabled = snapshot.aiEnabled !== false;
      const shipCrew = players.filter((p) => p && !p.isSpectator && (p.shipId || p.team) === effectiveShipId);
      this._renderCrewReadinessPips(headerCrewPips, shipCrew, aiEnabled, { pipClass: 'ship-header-pip', compact: true });
    }

    const shipNameInput = document.getElementById('ship-name-input');
    if (shipNameInput) {
      if (!isLobby) {
        this._pendingVesselName = null;
      }
      if (document.activeElement !== shipNameInput && !this._pendingVesselName) {
        shipNameInput.value = serverShipName;
        this._lastClearedVesselShipId = null;
      }
      shipNameInput.disabled = !isLobby;
    }

    const shipHullEl = document.getElementById('ship-hull-select');
    const shipModHelmEl = document.getElementById('ship-mod-helm');
    const shipModWeaponsEl = document.getElementById('ship-mod-weapons');
    const shipModEngEl = document.getElementById('ship-mod-engineer');
    if (shipHullEl) {
      if (deployedCfg?.hullClass && document.activeElement !== shipHullEl) {
        shipHullEl.value = deployedCfg.hullClass;
      }
      shipHullEl.disabled = !isLobby;
    }
    if (shipModHelmEl) {
      if (deployedCfg?.modules?.helm && document.activeElement !== shipModHelmEl) {
        shipModHelmEl.value = deployedCfg.modules.helm;
      }
      shipModHelmEl.disabled = !isLobby;
    }
    if (shipModWeaponsEl) {
      if (deployedCfg?.modules?.weapons && document.activeElement !== shipModWeaponsEl) {
        shipModWeaponsEl.value = deployedCfg.modules.weapons;
      }
      shipModWeaponsEl.disabled = !isLobby;
    }
    if (shipModEngEl) {
      if (deployedCfg?.modules?.engineer && document.activeElement !== shipModEngEl) {
        shipModEngEl.value = deployedCfg.modules.engineer;
      }
      shipModEngEl.disabled = !isLobby;
    }

    const activeHullClass = (shipHullEl && document.activeElement === shipHullEl)
      ? shipHullEl.value
      : deployedHullClass;
    this._updateDeployedHullSvg(activeHullClass, isFfaShip ? 'ffa' : deployedAlliance);

    this._updateShipLiveTelemetry(
      activeHullClass,
      {
        helm: (shipModHelmEl && document.activeElement === shipModHelmEl ? shipModHelmEl.value : deployedModules.helm),
        weapons: (shipModWeaponsEl && document.activeElement === shipModWeaponsEl ? shipModWeaponsEl.value : deployedModules.weapons),
        engineer: (shipModEngEl && document.activeElement === shipModEngEl ? shipModEngEl.value : deployedModules.engineer),
      },
      deployedAlliance,
    );

    this._renderShipFleetOverview(snapshot, {
      shipOrder,
      players,
      effectiveShipId,
      isFfa,
      aiEnabled: snapshot.aiEnabled !== false,
    });

    if (snapshot.drydock) {
      for (const team of ['alpha', 'omega']) {
        const teamConfig = snapshot.drydock[team];
        if (!teamConfig) continue;

        const hullSelect = document.getElementById(`${team}-hull-select`);
        if (hullSelect && document.activeElement !== hullSelect && teamConfig.hullClass) {
          hullSelect.value = teamConfig.hullClass;
        }

        const modHelm = document.getElementById(`${team}-mod-helm`);
        if (modHelm && document.activeElement !== modHelm && teamConfig.modules?.helm) {
          modHelm.value = teamConfig.modules.helm;
        }

        const modWeapons = document.getElementById(`${team}-mod-weapons`);
        if (modWeapons && document.activeElement !== modWeapons && teamConfig.modules?.weapons) {
          modWeapons.value = teamConfig.modules.weapons;
        }

        const modEngineer = document.getElementById(`${team}-mod-engineer`);
        if (modEngineer && document.activeElement !== modEngineer && teamConfig.modules?.engineer) {
          modEngineer.value = teamConfig.modules.engineer;
        }
      }
      this.drydockLcars?.syncAll?.();
      this.shipInfo?.syncFromDrydock?.();
    } else {
      this.drydockLcars?.syncAll?.();
    }

    // 4. Footer Launch / Enter Battle / Restart controls (context-aware per screen & match state)
    const hasMatchContext = snapshot.state === 'playing' || snapshot.state === 'gameover' || snapshot.state === 'game_over';
    const btnStartMatch = document.getElementById('btn-start-match');
    if (btnStartMatch) {
      const showStart = isLobby && screen === 'ship' && Boolean(me?.shipId);
      btnStartMatch.classList?.toggle?.('hidden', !showStart);
      btnStartMatch.disabled = !showStart;
    }
    const btnRestartMatch = document.getElementById('btn-restart-match');
    if (btnRestartMatch) {
      btnRestartMatch.classList?.toggle?.('hidden', !hasMatchContext);
      btnRestartMatch.disabled = !hasMatchContext;
    }
    const btnEnterBattle = document.getElementById('btn-enter-battle');
    if (btnEnterBattle) {
      const canEnter = snapshot.state === 'playing' && screen === 'ship' && Boolean(me?.shipId && me?.station);
      btnEnterBattle.classList?.toggle?.('hidden', !canEnter);
      btnEnterBattle.disabled = !canEnter;
    }
    const btnCloseLobby = document.getElementById('btn-close-lobby');
    if (btnCloseLobby) {
      // #btn-enter-battle is the single active bridge-entry button during playing; keep #btn-close-lobby hidden to avoid duplicate/out-of-context actions
      btnCloseLobby.classList?.toggle?.('hidden', true);
    }

    // 5. Sync integrated LCARS top-bar ship badge
    const lcarsShipBadge = document.getElementById('lcars-ship-badge');
    if (lcarsShipBadge) {
      const teamKey = deployedShipId || (this.team === 'omega' ? 'omega' : (this.team || 'alpha'));
      const cfg = snapshot.drydock?.[teamKey];
      const shipObj = snapshot.ships?.[teamKey];
      const teamLabel = cfg?.name || shipObj?.name || getShipDisplayName({ id: teamKey, ...shipObj });
      const alliance = cfg?.alliance || (teamKey.startsWith('ship_') ? 'ffa' : getShipAlliance({ id: teamKey, ...shipObj }));
      const hullName = formatHullClassTag(
        cfg?.hullClass ||
        shipObj?.hullClass ||
        'nebulon_b'
      );
      lcarsShipBadge.textContent = `${teamLabel} (${hullName})`;
      lcarsShipBadge.className = `lcars-ship-badge lcars-ship-${alliance}`;
    }
  }

  /**
   * Updates the all-crew black hole wormhole transit banner. Shows the remaining transit time while
   * the own ship is in wormhole transit, then flashes an ejection readout for 2.5s after exit.
   * Ejection is detected from `wormhole.transitCount` increasing between snapshots.
   *
   * @param {object} [myShip] - Own ship snapshot
   * @param {string} [gamePhase='playing'] - Current game phase ('playing'|'lobby'|'gameover'|'replay')
   * @param {number} [now=Date.now()] - Current time in ms (injectable for tests)
   */
  updateWormholeUI(myShip, gamePhase = 'playing', now = Date.now()) {
    if (typeof document === 'undefined') return;

    const bannerEl = document.getElementById('wormhole-transit-banner');
    const bannerTextEl = document.getElementById('wormhole-banner-text');

    const wh = myShip?.wormhole;
    const isPlaying = gamePhase === 'playing' && !myShip?.destroyed;

    const count = Number(wh?.transitCount ?? 0);
    if (this._wormholeCount !== undefined && count > this._wormholeCount && isPlaying) {
      const vel = myShip?.vel || {};
      const fallbackSpeed = Math.hypot(vel.x || 0, vel.y || 0, vel.z || 0);
      this._wormholeEjectUntil = now + 2500;
      this._wormholeEjectSpeed = Number(wh?.exitSpeed) > 0 ? Number(wh.exitSpeed) : fallbackSpeed;
    }
    this._wormholeCount = count;

    if (!bannerEl) return;

    if (!isPlaying) {
      this._wormholeEjectUntil = 0;
      bannerEl.classList.add('hidden');
      return;
    }

    if (wh?.state === 'transit') {
      const duration = Number(wh.duration) || 2.4;
      const remaining = Math.max(0, duration - (Number(wh.timer) || 0));
      this._wormholeEjectUntil = 0;
      bannerEl.classList.remove('hidden');
      bannerEl.classList.remove('wormhole-banner-ejected');
      if (bannerTextEl) {
        bannerTextEl.textContent = `WORMHOLE TRANSIT — EXIT IN ${remaining.toFixed(1)}s`;
      }
    } else if (this._wormholeEjectUntil && now < this._wormholeEjectUntil) {
      bannerEl.classList.remove('hidden');
      bannerEl.classList.add('wormhole-banner-ejected');
      if (bannerTextEl) {
        bannerTextEl.textContent = `EJECTED — ${Math.round(this._wormholeEjectSpeed || 0)} M/S`;
      }
    } else {
      this._wormholeEjectUntil = 0;
      bannerEl.classList.add('hidden');
    }
  }

  /**
   * Updates all-crew Hyperspace HUD status banner and external optics blackout overlay.
   *
   * @param {object} [myShip] - Own ship snapshot
   * @param {string} [gamePhase='playing'] - Current game phase ('playing'|'lobby'|'gameover'|'replay')
   */
  updateHyperspaceUI(myShip, gamePhase = 'playing') {
    if (typeof document === 'undefined') return;

    const bannerEl = document.getElementById('hyperspace-status-banner');
    const bannerTextEl = document.getElementById('hyperspace-banner-text');
    const blackoutEl = document.getElementById('hyperspace-blackout-overlay');
    const blackoutBar = document.getElementById('hyperspace-blackout-bar');
    const blackoutTimers = document.getElementById('hyperspace-blackout-timers');
    const blackoutTitle = document.getElementById('hyperspace-blackout-title');

    const hs = myShip?.hyperspace;
    const isPlaying = gamePhase === 'playing';
    const hasHyperspace = !(myShip?.hasHyperspace === false || hs?.hasHyperspace === false || (myShip?.hullClass && !hullHasHyperspace(myShip.hullClass)));
    const rebootScale = (myShip?.hullClass && hs?.rebootCause !== 'ion_surge')
      ? getHullDescriptor(myShip.hullClass).ftl.rebootScale
      : 1.0;
    const stage1 = hs?.stage1Sec || (4.0 * rebootScale);
    const total = hs?.rebootDuration || (7.0 * rebootScale);

    if (bannerEl) {
      if (!isPlaying || !hs || hs.state === 'ready' || myShip?.destroyed || (!hasHyperspace && (hs.state === 'charging' || hs.state === 'jumping'))) {
        bannerEl.classList.add('hidden');
      } else if (hs.state === 'charging') {
        bannerEl.classList.remove('hidden');
        if (bannerTextEl) {
          bannerTextEl.textContent = usesWarpWording(myShip)
            ? `WARP DRIVE CHARGING: ${Math.round((hs.charge || 0) * 100)}%`
            : `HYPERSPACE CHARGING: ${Math.round((hs.charge || 0) * 100)}%`;
        }
      } else if (hs.state === 'jumping') {
        bannerEl.classList.remove('hidden');
        if (bannerTextEl) {
          bannerTextEl.textContent = 'WARP TRANSIT ACTIVE';
        }
      } else if (hs.state === 'rebooting') {
        bannerEl.classList.remove('hidden');
        const t = hs.rebootTimer ?? 0;
        if (bannerTextEl) {
          if (hs.rebootCause === 'ion_surge') {
            if (t < stage1) {
              bannerTextEl.textContent = `ION SURGE REBOOT — ENGINES ONLINE IN ${(stage1 - t).toFixed(1)}s`;
            } else {
              bannerTextEl.textContent = `ION SURGE REBOOT — FULL SYSTEMS IN ${(total - t).toFixed(1)}s`;
            }
          } else if (t < stage1) {
            bannerTextEl.textContent = `${usesWarpWording(myShip) ? 'WARP EXIT' : 'HYPERSPACE EXIT'} — SHIP REBOOTING (VIEWS/ENGINES ${(stage1 - t).toFixed(1)}s · ALL ${(total - t).toFixed(1)}s)`;
          } else {
            const hasShields = myShip?.hasShields !== false && myShip?.shields?.hasShields !== false && (!myShip?.hullClass || hullHasShields(myShip.hullClass));
            bannerTextEl.textContent = hasShields
              ? `VIEWS & DRIVE ONLINE — REBOOTING SHIELDS / WPN / TGT (${(total - t).toFixed(1)}s)`
              : `VIEWS & DRIVE ONLINE — REBOOTING WPN / TGT (${(total - t).toFixed(1)}s)`;
          }
        }
      } else {
        bannerEl.classList.add('hidden');
      }
    }

    if (blackoutEl) {
      const showBlackout = isPlaying && !myShip?.destroyed && hs?.state === 'rebooting' && (hs.rebootTimer ?? 0) < stage1;
      if (showBlackout) {
        blackoutEl.classList.remove('hidden');
        const t = hs.rebootTimer ?? 0;
        const isIon = hs.rebootCause === 'ion_surge';
        if (blackoutTitle) {
          blackoutTitle.textContent = isIon
            ? 'ION SURGE — EXTERNAL OPTICS OFFLINE — SHIP REBOOTING'
            : 'EXTERNAL OPTICS OFFLINE — SHIP REBOOTING';
        }
        const pct = Math.max(0, Math.min(100, (t / stage1) * 100));
        if (blackoutBar) {
          blackoutBar.style.width = `${pct.toFixed(1)}%`;
        }
        if (blackoutTimers) {
          blackoutTimers.textContent = `VIEWS / DRIVE / RCS: ${(stage1 - t).toFixed(1)}s · ALL SYSTEMS: ${(total - t).toFixed(1)}s`;
        }
      } else {
        blackoutEl.classList.add('hidden');
      }
    }
  }

  /**
   * Updates the ion surge banner: countdown while this ship is inside a charging nebula, then a
   * 2.5 s post-hit notice after an ion_surge that affected this ship.
   *
   * @param {object} [myShip] - Own ship snapshot
   * @param {string} [gamePhase='playing']
   * @param {number} [now=Date.now()] - Current time in ms (injectable for tests)
   */
  updateIonSurgeUI(myShip, gamePhase = 'playing', now = Date.now()) {
    if (typeof document === 'undefined') return;
    const bannerEl = document.getElementById('ion-surge-banner');
    const textEl = document.getElementById('ion-surge-banner-text');
    const isPlaying = gamePhase === 'playing' && Boolean(myShip) && !myShip.destroyed;
    if (!isPlaying) this._ionSurgeHitUntil = 0;
    if (!bannerEl) return;

    const warning = isPlaying ? myShip.ionSurgeWarning : null;
    if (isPlaying && this._ionSurgeHitUntil && now < this._ionSurgeHitUntil) {
      bannerEl.classList.remove('hidden');
      bannerEl.classList.add('ion-surge-banner-hit');
      const hasShields = myShip?.hasShields !== false && myShip?.shields?.hasShields !== false && (!myShip?.hullClass || hullHasShields(myShip.hullClass));
      if (textEl) {
        textEl.textContent = hasShields
          ? 'ION SURGE — SHIELDS -50% / SYSTEMS REBOOTING'
          : 'ION SURGE — SYSTEMS REBOOTING';
      }
    } else if (warning) {
      this._ionSurgeHitUntil = 0;
      bannerEl.classList.remove('hidden');
      bannerEl.classList.remove('ion-surge-banner-hit');
      const t = Math.max(0, Number(warning.timeToSurge) || 0);
      if (textEl) textEl.textContent = `ION SURGE IMMINENT — ${t.toFixed(1)}s`;
    } else {
      this._ionSurgeHitUntil = 0;
      bannerEl.classList.add('hidden');
      bannerEl.classList.remove('ion-surge-banner-hit');
    }
  }

  /**
   * Handles live (non-replay) ion events that drive HUD and voice state.
   * `ion_surge` starts the post-hit banner for affected ships; `ion_surge_warning` plays the spoken
   * alert only at the station the server picked (`voiceStation`) for this client's own ship.
   */
  handleIonLiveEvent(ev, now = Date.now()) {
    if (!ev) return;
    if (ev.type === 'ion_surge') {
      if (Array.isArray(ev.affectedShipIds) && ev.affectedShipIds.includes(this.team)) {
        this._ionSurgeHitUntil = now + 2500;
      }
    } else if (ev.type === 'ion_surge_warning') {
      if (ev.shipId !== this.team) return;
      if (!this.station || ev.voiceStation !== this.station) return;
      if (this.isConfirmedUnseated?.()) return;
      this.sound?.playVoiceAlert?.('ion-surge-imminent');
    }
  }

  /**
   * Starts/stops the ion warning buzz and the engineer scramble klaxon from own-ship state.
   * Both are silent outside live play, after destruction, and during battle end / replay.
   */
  updateIonAudio(myShip, snapshot, nowMs = (typeof performance !== 'undefined' ? performance.now() : Date.now())) {
    if (!this.sound) return;
    const live = Boolean(
      snapshot?.state === 'playing' && !snapshot?.replayActive && myShip && !myShip.destroyed &&
      !(myShip.hullHp !== undefined && myShip.hullHp <= 0) && !this._isBattleEndedOrReplay(snapshot)
    );

    const warning = live ? myShip.ionSurgeWarning : null;
    if (warning) {
      if (!this._ionBuzzOn) {
        this._ionBuzzOn = Boolean(this.sound.startIonSurgeBuzz?.(warning.timeToSurge));
      }
    } else if (this._ionBuzzOn) {
      this._ionBuzzOn = false;
      this.sound.stopIonSurgeBuzz?.();
    }

    const alert = myShip?.ionScrambleAlert;
    const alertOn = live && this.station === 'engineer' && !this.isConfirmedUnseated?.(snapshot) &&
      Boolean(alert) && Number(alert.remaining) > 0;
    if (alertOn) {
      const last = this._ionKlaxonBeatAt ?? -Infinity;
      if (nowMs - last >= 1000) {
        this._ionKlaxonBeatAt = nowMs;
        this.sound.playIonScrambleKlaxon?.();
      }
    } else {
      this._ionKlaxonBeatAt = -Infinity;
      this.sound.stopIonScrambleKlaxon?.(true);
    }
  }

  /**
   * Evaluates enemy railgun / Wave Motion Gun charge & aim threat for the Helm
   * station and triggers an immediate warning beep when active.
   */
  updateHelmThreatWarning(myShip, enemyShip, snapshot, nowMs) {
    const activeSeat = this.station === 'helm' &&
      !this.isConfirmedUnseated?.(snapshot) &&
      !this._isLobbyOpen?.() &&
      !this._isBattleEndedOrReplay?.(snapshot);
    if (!activeSeat) {
      this._activeRailgunThreat = null;
      this._lastThreatBeepAt = -Infinity;
      return;
    }

    const threat = evaluateRailgunThreat(myShip, enemyShip, snapshot);
    if (!threat?.active) {
      this._activeRailgunThreat = null;
      this._lastThreatBeepAt = -Infinity;
      return;
    }

    this._activeRailgunThreat = threat;
    this.driveHelmThreatBeep(nowMs);
  }

  /**
   * Fires the periodic Helm enemy-railgun warning tone according to the current
   * threat repetition interval.
   */
  driveHelmThreatBeep(nowMs) {
    const threat = this._activeRailgunThreat;
    if (!threat?.active || this.station !== 'helm') return false;
    const now = Number.isFinite(nowMs)
      ? nowMs
      : ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now());
    const last = this._lastThreatBeepAt ?? -Infinity;
    const intervalMs = Math.max(50, Number(threat.beepIntervalMs) || 500);
    if (now - last < intervalMs) return false;

    this._lastThreatBeepAt = now;
    return Boolean(this.sound?.playEnemyRailgunWarningBeep?.(threat));
  }

  /**
   * Plays one crackle per new renderer lightning strike in a nebula this ship is inside, or within
   * 1.5 radii of (full volume inside, fading to silence at 1.5 r). Reads the renderer's
   * `recentNebulaStrikes` ring buffer using the monotonic `nebulaBoltStrikes` counter, so buffer
   * wrap-around never replays old strikes. Live play only.
   */
  driveIonCrackles(snapshot = this.currentSnapshot) {
    const r = this.renderer;
    if (!r || !this.sound) return 0;
    const count = Number(r.nebulaBoltStrikes) || 0;
    const last = this._lastNebulaStrikeCount;
    this._lastNebulaStrikeCount = count;
    if (last === undefined || last === null) return 0;
    const fresh = count - last;
    if (fresh <= 0) return 0;

    const ship = snapshot?.ships?.[this.team];
    const live = Boolean(
      snapshot?.state === 'playing' && !snapshot?.replayActive && ship && !ship.destroyed &&
      !(ship.hullHp !== undefined && ship.hullHp <= 0) && !this._isBattleEndedOrReplay(snapshot)
    );
    const ring = Array.isArray(r.recentNebulaStrikes) ? r.recentNebulaStrikes : [];
    if (!live || !ship?.pos || ring.length === 0) return 0;
    const nebulae = snapshot?.sector?.ionNebulae || [];

    let played = 0;
    const strikes = ring.slice(-Math.min(fresh, ring.length));
    for (const strike of strikes) {
      const neb = nebulae.find((n) => n.id === strike.nebulaId);
      if (!neb?.pos || !(neb.radius > 0)) continue;
      const dx = neb.pos.x - ship.pos.x;
      const dy = neb.pos.y - ship.pos.y;
      const dz = (neb.pos.z || 0) - (ship.pos.z || 0);
      const d = Math.hypot(dx, dy, dz);
      let factor = 1;
      if (d > neb.radius) factor = 1 - (d - neb.radius) / (0.5 * neb.radius);
      if (factor <= 0) continue;
      let pan = (Math.random() * 2 - 1) * 0.8;
      if (d > 0.2 * neb.radius) {
        const a = ship.angle || 0;
        pan = Math.max(-0.8, Math.min(0.8, ((dx * Math.sin(a) - dy * Math.cos(a)) / Math.hypot(dx, dy)) * 0.8));
        if (!Number.isFinite(pan)) pan = 0;
      }
      const intensity = Math.max(0.05, Math.min(1, Number(strike.intensity) || 0.5)) * factor;
      if (this.sound.playIonCrackle?.(intensity, pan)) played++;
    }
    return played;
  }

  /**
   * Position of this client's ship in a snapshot (live or replay frame), or null.
   */
  _getMyShipPos(snapshot = this.currentSnapshot) {
    const ships = (snapshot?.replayActive && snapshot?.replayFrame?.ships) ? snapshot.replayFrame.ships : snapshot?.ships;
    return ships?.[this.team]?.pos || null;
  }

  /**
   * Updates all-crew Edge Dampening Field HUD status banner.
   *
   * @param {object} [myShip] - Own ship snapshot
   * @param {string} [gamePhase='playing'] - Current game phase ('playing'|'lobby'|'gameover'|'replay')
   */
  updateDampeningFieldUI(myShip, gamePhase = 'playing') {
    if (typeof document === 'undefined') return;

    const bannerEl = document.getElementById('dampening-field-banner');
    const bannerTextEl = document.getElementById('dampening-banner-text');

    const factor = Math.max(0, Math.min(1, Number(myShip?.dampeningFactor ?? (myShip?.inDampeningField ? 1 : 0)) || 0));
    const isVisible = gamePhase === 'playing' && !myShip?.destroyed && myShip?.hyperspace?.state !== 'jumping' && myShip?.externalViewsOnline !== false && factor > 0;

    if (bannerEl) {
      if (isVisible) {
        bannerEl.classList.remove('hidden');
        if (bannerTextEl) {
          bannerTextEl.textContent = `DAMPENING FIELD — -${(factor * 10).toFixed(1)}%/s DRAG`;
        }
      } else {
        bannerEl.classList.add('hidden');
      }
    }
  }

  /**
   * Handles a live resupply_complete event. Only this team's own restock raises
   * the notice and chirp; other ships' restocks are silent for this client.
   *
   * @param {object} ev - Event from the authoritative snapshot
   * @param {number} [now] - Clock in ms
   */
  handleResupplyLiveEvent(ev, now = Date.now()) {
    if (ev?.type !== 'resupply_complete' || ev.shipId !== this.team) return;
    const RESUPPLY_RESTOCK_NOTICE_MS = 500;
    const amount = Number(ev.amount);
    this._resupplyRestockedUntil = now + RESUPPLY_RESTOCK_NOTICE_MS;
    this._resupplyRestockedAmount = Number.isFinite(amount) && amount > 0 ? amount : 1;
    this._resupplyRestockedMagazine = Number.isFinite(Number(ev.magazine)) ? Number(ev.magazine) : null;
    this.sound?.playResupplyComplete?.();
  }

  /**
   * Updates the weapons depot resupply banner (#resupply-banner).
   * Shows the depot docking status while the own ship is in range, a 0.5 s
   * restocked notice after a live resupply_complete, and is hidden otherwise.
   * DOM writes are skipped when the rendered state is unchanged.
   *
   * @param {object} [myShip] - Own ship snapshot
   * @param {string} [gamePhase='playing'] - Current game phase ('playing'|'lobby'|'gameover'|'replay')
   * @param {number} [now] - Clock in ms
   */
  updateResupplyUI(myShip, gamePhase = 'playing', now = Date.now()) {
    if (typeof document === 'undefined') return;

    const bannerEl = document.getElementById('resupply-banner');
    const bannerTextEl = document.getElementById('resupply-banner-text');
    if (!bannerEl) return;

    const alive = Boolean(myShip) && !myShip.destroyed && !(myShip.hullHp !== undefined && myShip.hullHp <= 0);
    const live = gamePhase === 'playing' && alive;
    if (!live) {
      this._resupplyRestockedUntil = 0;
    }

    let visible = false;
    let text = '';
    let restocked = false;
    const rs = live ? myShip.resupply : null;

    if (live && this._resupplyRestockedUntil && now < this._resupplyRestockedUntil) {
      visible = true;
      restocked = true;
      const magazine = this._resupplyRestockedMagazine;
      text = `TORPEDOES RESTOCKED +${this._resupplyRestockedAmount || 1}`
        + (magazine !== null && magazine !== undefined ? ` (MAGAZINE ${magazine})` : '');
    } else if (rs && typeof rs === 'object') {
      visible = true;
      if (rs.state === 'docking') {
        text = `WEAPONS DEPOT — LOADING TORPEDOES ${Math.max(0, Number(rs.timeRemaining) || 0).toFixed(1)}s`;
      } else if (rs.state === 'unpowered') {
        text = 'WEAPONS DEPOT IN RANGE — REACTOR OFFLINE';
      } else if (rs.state === 'full') {
        text = 'WEAPONS DEPOT — MAGAZINE FULL';
      } else {
        visible = false;
      }
    }

    const key = `${visible}|${restocked}|${text}`;
    if (key === this._resupplyRenderKey) return;
    this._resupplyRenderKey = key;

    if (!visible) {
      bannerEl.classList.add('hidden');
      bannerEl.classList.remove('resupply-banner-restocked');
      return;
    }
    bannerEl.classList.remove('hidden');
    if (restocked) {
      bannerEl.classList.add('resupply-banner-restocked');
    } else {
      bannerEl.classList.remove('resupply-banner-restocked');
    }
    if (bannerTextEl) {
      bannerTextEl.textContent = text;
    }
  }

  /**
   * Determines whether this client instance is the designated crew member
   * to play the reactor meltdown claxxon horn audio.
   * Priority: helm > weapons > engineer.
   *
   * @param {object} snapshot
   * @returns {boolean}
   */
  shouldPlayReactorClaxxon(snapshot) {
    if (!snapshot || snapshot.state !== 'playing' || snapshot.replayActive || !this.myStation || !this.myTeam) {
      return false;
    }
    const myShip = snapshot.ships?.[this.myTeam];
    if (!myShip || myShip.destroyed || (myShip.hullHp !== undefined && myShip.hullHp <= 0) || !myShip.reactorMeltdown?.inDanger) {
      return false;
    }
    const owner = resolveClaxxonStation(snapshot.players, this.myTeam, myShip.claxxonStation);
    return owner === this.myStation;
  }

  /**
   * Updates reactor meltdown alert banner, full-screen red pulsing border,
   * and triggers the station-routed claxxon audio on beat boundaries.
   *
   * @param {object} snapshot
   * @param {number} [nowMs]
   */
  updateReactorMeltdownUI(snapshot, nowMs = (typeof performance !== 'undefined' ? performance.now() : Date.now())) {
    const myShip = snapshot?.ships?.[this.myTeam];
    const inDanger = Boolean(
      snapshot?.state === 'playing' &&
      !snapshot?.replayActive &&
      myShip &&
      !myShip.destroyed &&
      (myShip.hullHp === undefined || myShip.hullHp > 0) &&
      myShip.reactorMeltdown?.inDanger === true
    );

    const borderEl = typeof document !== 'undefined' ? document.getElementById('reactor-meltdown-border') : null;
    const bannerEl = typeof document !== 'undefined' ? document.getElementById('reactor-meltdown-banner') : null;
    const bannerTextEl = typeof document !== 'undefined' ? document.getElementById('reactor-meltdown-banner-text') : null;

    if (!inDanger) {
      if (borderEl) {
        borderEl.classList.add('hidden');
        borderEl.classList.remove('active');
        borderEl.style.setProperty('--meltdown-pulse', '0');
      }
      if (bannerEl) {
        bannerEl.classList.add('hidden');
        bannerEl.classList.remove('active');
      }
      this._lastMeltdownBeat = -1;
      this._meltdownBeatTimeMs = null;
      this._meltdownActive = false;
      this.sound?.stopReactorClaxxon?.();
      return;
    }

    if (borderEl) {
      borderEl.classList.remove('hidden');
      borderEl.classList.add('active');
    }
    if (bannerEl) {
      bannerEl.classList.remove('hidden');
      bannerEl.classList.add('active');
    }

    const meltdown = myShip.reactorMeltdown;
    const remStr = Math.max(0, meltdown.remaining ?? 10).toFixed(1);
    if (bannerTextEl) {
      bannerTextEl.textContent = `REACTOR COOLING LOST — MELTDOWN IN ${remStr}s`;
    }

    const timerVal = Math.max(0, meltdown.timer || 0);
    const beatIdx = Math.floor(timerVal / MELTDOWN_PULSE_PERIOD_SEC);

    if (beatIdx !== this._lastMeltdownBeat) {
      this._lastMeltdownBeat = beatIdx;
      this._meltdownBeatTimeMs = nowMs;
      this._meltdownActive = true;
      if (borderEl) {
        borderEl.style.setProperty('--meltdown-pulse', '1.000');
      }
      if (this.shouldPlayReactorClaxxon(snapshot)) {
        this.sound?.playReactorClaxxon?.();
      } else {
        this.sound?.stopReactorClaxxon?.();
      }
    } else if (!this.shouldPlayReactorClaxxon(snapshot)) {
      this.sound?.stopReactorClaxxon?.();
    }
  }

  /**
   * Modulates the --meltdown-pulse CSS property on #reactor-meltdown-border
   * smoothly across the 1.0-second beat cycle in the 60FPS animation loop.
   *
   * @param {number} [nowMs]
   */
  updateReactorMeltdownPulse(nowMs = (typeof performance !== 'undefined' ? performance.now() : Date.now())) {
    if (!this._meltdownActive) return;
    const elapsedSec = Math.max(0, (nowMs - (this._meltdownBeatTimeMs ?? nowMs)) / 1000);
    const phase = (elapsedSec % MELTDOWN_PULSE_PERIOD_SEC) / MELTDOWN_PULSE_PERIOD_SEC;
    const pulse = Math.exp(-phase * 4.0);
    const borderEl = typeof document !== 'undefined' ? document.getElementById('reactor-meltdown-border') : null;
    if (borderEl) {
      borderEl.style.setProperty('--meltdown-pulse', pulse.toFixed(3));
    }
  }

  /**
   * Updates pre-game bridge standby banner text and actions.
   */
  updatePreGameBanner(snapshot) {
    if (!snapshot || typeof document === 'undefined') return;

    const banner = document.getElementById('pregame-station-banner');
    const textEl = document.getElementById('pregame-banner-text');
    const launchBtn = document.getElementById('btn-bridge-launch');
    if (!banner) return;

    if (snapshot.replayActive) {
      banner.classList.add('hidden');
      return;
    }

    if (snapshot.state === 'lobby') {
      banner.classList.remove('hidden');
      if (textEl) {
        const shipName = this._getShipLabel(snapshot);
        textEl.textContent = `PRE-FLIGHT STATION CHECK — ${shipName} [${formatStationName(this.station)}] READY`;
      }
      if (launchBtn) {
        launchBtn.textContent = 'LAUNCH MATCH';
      }
    } else if (snapshot.state === 'playing') {
      banner.classList.add('hidden');
    } else if (snapshot.state === 'gameover' || snapshot.state === 'game_over') {
      banner.classList.remove('hidden');
      if (textEl) {
        if (snapshot.kobayashiMaru) {
          const km = snapshot.kobayashiMaru;
          textEl.textContent = `SIMULATION CONCLUDED — ${km.rating || 'KOBAYASHI MARU'} (${km.score?.total ?? 0} PTS)`;
        } else {
          const bannerVictor = getVictorLabels(snapshot);
          if (bannerVictor.kind === 'win') {
            const winnerName = bannerVictor.title.replace(/^VICTOR: /, '');
            textEl.textContent = `MATCH COMPLETE — ${winnerName} VICTORY`;
          } else {
            textEl.textContent = 'MATCH COMPLETE — TIE';
          }
        }
      }
      if (launchBtn) {
        launchBtn.textContent = 'START NEW MATCH';
      }
    }
  }

  /** Hull class of a ship id from the live snapshot (falls back to the replay frame). */
  _getShipHullClass(shipId) {
    const snap = this.currentSnapshot;
    return snap?.ships?.[shipId]?.hullClass || snap?.replayFrame?.ships?.[shipId]?.hullClass || null;
  }

  /**
   * Plays the sound for a weapon-fire event. Every crew station hears it: the player's own
   * ship at full volume, the enemy ship at reduced volume.
   */
  playWeaponEventSound(ev) {
    if (!ev || !this.sound) return;
    const players = {
      laser_fired: 'playLaserZap',
      railgun_fired: 'playRailgunFire',
      torpedo_launched: 'playTorpedoLaunch',
      flak_burst: 'playFlakDetonation',
      hyperspace_enter: 'playWarpEngage',
      hyperspace_exit: 'playWarpExitBoom',
      hyperspace_reboot_stage1: 'playRebootStage1',
      hyperspace_reboot_complete: 'playRebootComplete',
      wormhole_enter: 'playWormholeEnter',
      wormhole_exit: 'playWormholeExit',
      killing_blow: 'playShipExplosion',
    };
    if (this.playIonOrDerelictEventSound(ev)) return;

    if (ev.type === 'bridge_combo_triggered') {
      if (!ev.shipId || ev.shipId === this.team) {
        this.sound?.playBridgeCombo?.(ev.comboId);
      }
      return;
    }

    if (ev.type === 'hull_scrape') {
      if (!ev.playGroan) return;
      let vol = 0;
      if (Array.isArray(ev.shipIds) && ev.shipIds.includes(this.team)) {
        vol = 1.0;
      } else {
        const myPos = this._getMyShipPos();
        if (myPos && ev.pos) {
          const d = Math.hypot(
            (ev.pos.x || 0) - myPos.x,
            (ev.pos.y || 0) - myPos.y,
            (ev.pos.z || 0) - (myPos.z || 0)
          );
          if (d <= 1500) vol = 0.35;
        }
      }
      if (vol <= 0) return;
      const intensity = Math.min(1, (ev.speed || 40) / 160);
      if (typeof this.sound.playAtVolume === 'function') {
        this.sound.playAtVolume(vol, () => this.sound.playHullScrape?.(intensity));
      } else {
        this.sound.playHullScrape?.(intensity);
      }
      return;
    }

    if (ev.type === 'system_failed') {
      if (ev.shipId === this.team) {
        if (typeof this.sound.playSystemFailedAlert === 'function') {
          this.sound.playSystemFailedAlert();
        } else {
          this.sound.playRcsFaultAlert?.();
        }
      }
      return;
    }

    // Wave Motion Gun: full volume for every crew of both ships, live and in replay.
    if (ev.mainGun === true && (ev.type === 'railgun_fired' || ev.type === 'railgun_hit')) {
      if (ev.type === 'railgun_fired') {
        if (ev.shipId === this.team) this.sound.stopMainGunCharge?.(true);
        this.sound.playMainGunFire?.();
      } else {
        this.sound.playMainGunImpact?.();
      }
      return;
    }
    let method = players[ev.type];
    // NX-01 (Enterprise) variants: chosen by the hull class of the ship that caused the event.
    const nx01Methods = {
      laser_fired: 'playNx01PhaseCannon',
      torpedo_launched: 'playNx01PhotonicTorpedoLaunch',
      hyperspace_enter: 'playNx01WarpEngage',
      hyperspace_exit: 'playNx01WarpExit',
    };
    if (ev.type === 'torpedo_hit') {
      // torpedo_hit carries only the target; the shooter is the other team.
      const shooter = ev.shooterId || this._inferTorpedoShooter(ev.targetId);
      if (shooter && isHull(this._getShipHullClass(shooter), 'nx01') && typeof this.sound.playNx01PhotonicTorpedoImpact === 'function') {
        const own = !ev.targetId || ev.targetId === this.team || shooter === this.team;
        const v = own ? 1.0 : 0.35;
        if (typeof this.sound.playAtVolume === 'function') this.sound.playAtVolume(v, () => this.sound.playNx01PhotonicTorpedoImpact());
        else this.sound.playNx01PhotonicTorpedoImpact();
      }
      return;
    }
    if (nx01Methods[ev.type] && ev.shipId && isHull(this._getShipHullClass(ev.shipId), 'nx01') && typeof this.sound[nx01Methods[ev.type]] === 'function') {
      method = nx01Methods[ev.type];
    }
    if (!method || typeof this.sound[method] !== 'function') return;

    const own = !ev.shipId || ev.shipId === this.team;
    const volume = own ? 1.0 : 0.35;
    if (typeof this.sound.playAtVolume === 'function') {
      this.sound.playAtVolume(volume, () => this.sound[method]());
    } else {
      this.sound[method]();
    }
  }

  /**
   * Sounds for ion surge thunder and derelict events. Returns true when the event type was handled
   * (even if silenced by distance).
   *
   * - ion_surge: thunder at gain 1.0 when this ship was hit, 0.35 within 3 radii of the nebula, else silent.
   * - derelict_destroyed: explosion, full within 600 m fading to 0.3 at 2500 m.
   * - derelict_hit: reduced-gain impact; derelict_explosion_hit: impact when it hit this ship.
   */
  playIonOrDerelictEventSound(ev) {
    const sound = this.sound;
    if (!ev || !sound) return false;
    const pos = this._getMyShipPos();
    const dist = (p) => (pos && p ? Math.hypot((p.x || 0) - pos.x, (p.y || 0) - pos.y, (p.z || 0) - (pos.z || 0)) : null);

    if (ev.type === 'ion_surge') {
      let gain = 0;
      if (Array.isArray(ev.affectedShipIds) && ev.affectedShipIds.includes(this.team)) {
        gain = 1.0;
      } else {
        const d = dist(ev.pos);
        if (d !== null && ev.radius > 0 && d <= 3 * ev.radius) gain = 0.35;
      }
      if (gain > 0) sound.playIonSurgeThunder?.(gain);
      return true;
    }
    if (ev.type === 'derelict_destroyed') {
      const d = dist(ev.pos);
      let vol = 1.0;
      if (d !== null && d > 600) vol = Math.max(0.3, 1 - 0.7 * Math.min(1, (d - 600) / 1900));
      if (typeof sound.playAtVolume === 'function') {
        sound.playAtVolume(vol, () => sound.playDerelictExplosion?.());
      } else {
        sound.playDerelictExplosion?.();
      }
      return true;
    }
    if (ev.type === 'derelict_hit' || ev.type === 'derelict_explosion_hit') {
      if (ev.type === 'derelict_explosion_hit' && ev.targetId !== this.team) return true;
      const vol = ev.type === 'derelict_hit' ? 0.4 : 1.0;
      if (typeof sound.playAtVolume === 'function') {
        sound.playAtVolume(vol, () => sound.playFlakDetonation?.());
      } else {
        sound.playFlakDetonation?.();
      }
      return true;
    }
    return false;
  }

  /**
   * Drives the continuous main-engine rumble from the player's own ship throttle.
   * Silent during replay, lobby, game over, or when the ship is destroyed.
   */
  updateEngineSound(snapshot) {
    if (!this.sound || typeof this.sound.updateEngine !== 'function') return;
    const ship = snapshot?.ships?.[this.team];
    const live = snapshot?.state === 'playing' && !snapshot?.replayActive && ship && !ship.destroyed;
    const md = ship?.mainDrive;
    const mdActive = Boolean(
      live &&
      md &&
      md.isFiring !== false &&
      md.powered !== false &&
      (md.health === undefined || md.health > 0) &&
      (ship.powerMap?.main_drive === undefined || ship.powerMap.main_drive > 0) &&
      ship.wormhole?.state !== 'transit'
    );
    const throttle = mdActive ? (md.throttle || 0) : 0;
    if (isHull(ship?.hullClass, 'nx01')) { // ship-specific: NX-01 impulse hum
      // NX-01: smooth impulse hum instead of the default rocket roar.
      this.sound.updateEngine(0);
      this.sound.updateNx01Impulse?.(throttle);
      return;
    }
    this.sound.updateNx01Impulse?.(0);
    this.sound.updateEngine(throttle);
  }

  /**
   * Ingests 30Hz snapshot and dispatches telemetry to HUD and station consoles.
   */
  /** Merge sector.asteroidMotion into a copy of the snapshot (snapshots are read-only); same object when none. */
  withLiveAsteroidMotion(snapshot) {
    if (!snapshot?.sector) return snapshot;
    // During replay the replay frame supplies asteroid motion; the live overlay would be wrong for past frames.
    if (snapshot.replayActive && snapshot.replayFrame) return snapshot;
    const sector = applyAsteroidMotion(snapshot.sector);
    return sector === snapshot.sector ? snapshot : { ...snapshot, sector };
  }

  /** While frame-capped, keep one-shot events of snapshots that were never rendered (renderer dedupes by identity). */
  _carryUnrenderedEvents(prev) {
    if (!prev || prev === this._lastRenderedSnapshot) return;
    let evs = null;
    if (prev.replayActive && prev.replayFrame) {
      if (prev.replayFrame.frameIndex !== this._lastReplayFrameIndex) evs = prev.replayFrame.events;
    } else {
      evs = prev.events;
    }
    if (!Array.isArray(evs) || evs.length === 0) return;
    const carry = this._carryRenderEvents || (this._carryRenderEvents = []);
    for (const ev of evs) {
      if (!carry.includes(ev)) carry.push(ev);
    }
    if (carry.length > 256) carry.splice(0, carry.length - 256);
  }

  _withCarriedEvents(renderSnap) {
    this._lastRenderedSnapshot = this.currentSnapshot;
    const carry = this._carryRenderEvents;
    if (!carry || carry.length === 0) return renderSnap;
    const merged = { ...renderSnap, events: carry.concat(renderSnap.events || []) };
    this._carryRenderEvents = [];
    return merged;
  }

  handleSnapshot(snapshot) {
    snapshot = this.withLiveAsteroidMotion(snapshot);
    if (this._frameMinIntervalMs > 0) this._carryUnrenderedEvents(this.currentSnapshot);
    this.lastSnapshot = this.currentSnapshot;
    this.currentSnapshot = snapshot;
    this.lastSnapshotTime = performance.now();
    this.interpolator.push(snapshot, undefined, this.lastSnapshotTime);

    // 1. Update Replay mode transition & banner
    this.updateReplayBanner(snapshot);

    // 2. Process one-shot audio events (own ship at full volume, enemy ship fainter)
    if (snapshot.replayActive && snapshot.replayFrame) {
      const rf = snapshot.replayFrame;
      const replayPass = Math.max(1, Math.round(Number(snapshot.replayPass) || 1));
      const frameIdx = rf.frameIndex !== undefined ? rf.frameIndex : rf.tick;
      if (typeof rf?.frameIndex === 'number' && typeof this._lastReplayAudioFrameIndex === 'number' && rf.frameIndex < this._lastReplayAudioFrameIndex) {
        this._lastReplayAudioFrameIndex = -1;
        this._lastReplayAudioKey = null;
      }
      const audioKey = `${replayPass}:${frameIdx}`;
      if (frameIdx !== this._lastReplayAudioFrameIndex && audioKey !== this._lastReplayAudioKey) {
        this._lastReplayAudioFrameIndex = frameIdx;
        this._lastReplayAudioKey = audioKey;
        if (Array.isArray(rf.events)) {
          for (const ev of rf.events) this.playWeaponEventSound(ev);
        }
      }
    } else if (snapshot.state === 'playing' && snapshot.events && snapshot.events.length > 0) {
      for (const ev of snapshot.events) {
        this.playWeaponEventSound(ev);
        this.handleIonLiveEvent(ev);
        this.handleResupplyLiveEvent(ev);
      }
    }

    // 2b. Engine rumble for own ship, audible to every crew station
    this.updateEngineSound(snapshot);

    const myServerPlayer = this.getMyServerPlayer(snapshot);
    if (myServerPlayer && !myServerPlayer.isSpectator && (myServerPlayer.shipId || myServerPlayer.team)) {
      this.team = myServerPlayer.shipId || myServerPlayer.team;
    }

    // 2c. Continuous warp sounds for own ship (charge hum & travel thrum)
    const myShip = snapshot?.ships?.[this.team];
    if (this.sound) {
      const isDestroyed = !myShip || myShip.destroyed || (myShip.hullHp !== undefined && myShip.hullHp <= 0);
      const live = Boolean(snapshot?.state === 'playing' && !snapshot?.replayActive && !isDestroyed);
      if (!live) {
        this.sound.stopRailgunCharge?.();
      }
      // Dreadnought: the Wave Motion Gun charge has its own whine; suppress the generic railgun charge hum.
      // Corvette fixed bow railgun uses the standard railgun charge hum (waveMotion is false).
      // Battlestar carries no railgun at all: suppress both railgun and main-gun charge audio.
      const hasRailgun = Boolean(
        myShip &&
        myShip.hasRailgun !== false &&
        myShip.weapons?.hasRailgun !== false &&
        (!myShip.hullClass || hullHasRailgun(myShip.hullClass))
      );
      this.sound.railgunDisabled = Boolean(myShip && !hasRailgun);
      if (!hasRailgun) {
        this.sound.stopRailgunCharge?.(true);
      }
      const isMainGunShip = Boolean(myShip && hasRailgun && getHullDescriptor(myShip.hullClass).weapons.isWaveMotionGun);
      this.sound.mainGunShip = isMainGunShip;
      // Stays on through full charge (the ready tone) until the gun fires or charging is cancelled.
      const mainGunCharged = (myShip?.weapons?.chargeProgress ?? 0) >= 1.0;
      const mainGunPowered = (myShip?.powerMap?.weapons_railgun ?? 1) > 0 || mainGunCharged;
      const mainGunCharging = Boolean(
        live &&
        isMainGunShip &&
        myShip.weaponsOnline !== false &&
        myShip.weapons?.charging &&
        (myShip.weapons?.railgunHealth ?? 100) > 0 &&
        mainGunPowered
      );
      if (mainGunCharging) {
        if (!this._wasMainGunCharging && !this.sound.mainGunCharge) this.sound.startMainGunCharge?.();
        this.sound.updateMainGunCharge?.(myShip.weapons?.chargeProgress ?? 0);
      } else if (this.sound.mainGunCharge) {
        this.sound.stopMainGunCharge?.();
      }
      this._wasMainGunCharging = mainGunCharging;
      const hs = myShip?.hyperspace;
      const hasHyperspace = !(myShip?.hasHyperspace === false || hs?.hasHyperspace === false || (myShip?.hullClass && !hullHasHyperspace(myShip.hullClass)));
      const isCharging = Boolean(live && hasHyperspace && hs?.state === 'charging');
      const nx01Warp = isHull(myShip?.hullClass, 'nx01') // ship-specific: NX-01 warp audio
      ;
      if (nx01Warp && typeof this.sound.updateNx01WarpCharge === 'function') {
        this.sound.updateWarpChargeSound?.(false, 0);
        this.sound.updateNx01WarpCharge(isCharging, isCharging ? (hs?.charge || 0) : 0);
      } else {
        this.sound.updateNx01WarpCharge?.(false, 0);
        if (typeof this.sound.updateWarpChargeSound === 'function') {
          this.sound.updateWarpChargeSound(isCharging, isCharging ? (hs?.charge || 0) : 0);
        }
      }
      if (typeof this.sound.startWarpTravelSound === 'function' && typeof this.sound.stopWarpTravelSound === 'function') {
        if (live && hasHyperspace && hs?.state === 'jumping') {
          this.sound.startWarpTravelSound();
        } else {
          this.sound.stopWarpTravelSound();
        }
      }
    }

    // 3. DOM Alerts (if in browser)
    if (typeof document !== 'undefined') {
      const killCamBanner = document.getElementById('kill-cam-banner');
      if (killCamBanner) {
        if (snapshot.slowMoActive && !snapshot.replayActive) {
          if (killCamBanner.classList.contains('hidden')) {
            killCamBanner.classList.remove('hidden');
            this.sound.playKillCamSlowMo();
          }
        } else {
          killCamBanner.classList.add('hidden');
        }
      }
    }

    // 4. Update UI and controllers
    if (this.pendingMatchAction && snapshot?.state === 'playing' && !snapshot?.replayActive) {
      const p = this.pendingMatchAction;
      const transitionedToPlaying = p.prevState !== 'playing';
      const restartedWhilePlaying =
        p.prevState === 'playing' &&
        (p.prevTick === null ||
          (typeof snapshot.tick === 'number' && (snapshot.tick <= p.prevTick || snapshot.tick <= 20)) ||
          (snapshot.sector?.seed !== undefined && snapshot.sector?.seed !== p.prevSeed));
      if (transitionedToPlaying || restartedWhilePlaying) {
        this.clearMatchActionPending();
      }
    }
    if (this._isLobbyOpen()) {
      this.updateLobbyUI(snapshot);
    }
    this.updatePreGameBanner(snapshot);
    this.updateKobayashiHud(snapshot);
    this.updateHyperspaceUI(myShip, snapshot?.replayActive ? 'replay' : snapshot?.state);
    this.updateWormholeUI(myShip, snapshot?.replayActive ? 'replay' : snapshot?.state);
    this.updateDampeningFieldUI(myShip, snapshot?.replayActive ? 'replay' : snapshot?.state);
    this.updateResupplyUI(myShip, snapshot?.replayActive ? 'replay' : snapshot?.state);
    this.updateIonSurgeUI(myShip, snapshot?.replayActive ? 'replay' : snapshot?.state);
    this.updateIonAudio(myShip, snapshot);
    this.updateHelmThreatWarning(
      myShip,
      this._getEnemyShip(snapshot),
      snapshot,
      this.lastSnapshotTime,
    );
    this.updateBattleOutcomeOverlay(snapshot);
    this.updateReactorMeltdownUI(snapshot);
    this.reconcileServerSeat(snapshot);
    this.syncStationControllers(snapshot);
  }

  /**
   * Updates ship callsign, hull integrity bar, and 4-quadrant shield summary.
   */
  updateTopHUD(ship) {
    if (!ship || typeof document === 'undefined') return;

    // Callsign badge
    const nameEl = document.getElementById('hud-ship-name');
    if (nameEl) {
      const teamLabel = getShipDisplayName({ ...ship, id: ship.id ?? this.team });
      nameEl.textContent = `${teamLabel} (${formatHullClassTag(ship.hullClass) || 'FRIGATE'})`;
      nameEl.className = `badge-value text-team-${getShipAlliance({ ...ship, id: ship.id ?? this.team })}`;
    }

    const lcarsShipBadge = document.getElementById('lcars-ship-badge');
    if (lcarsShipBadge) {
      const teamLabel = getShipDisplayName({ ...ship, id: ship.id ?? this.team });
      lcarsShipBadge.textContent = `${teamLabel} (${formatHullClassTag(ship.hullClass) || 'FRIGATE'})`;
      lcarsShipBadge.className = `lcars-ship-badge lcars-ship-${getShipAlliance({ ...ship, id: ship.id ?? this.team })}`;
    }

    // Hull integrity bar
    const hullHp = ship.hullHp ?? 1000;
    const maxHullHp = ship.maxHullHp ?? 1000;
    const hullBar = document.getElementById('hud-hull-bar');
    if (hullBar) {
      const pct = Math.min(100, Math.max(0, (hullHp / maxHullHp) * 100));
      hullBar.style.width = `${pct}%`;
    }

    const hullText = document.getElementById('hud-hull-text');
    if (hullText) {
      hullText.textContent = `${Math.round(hullHp)} / ${maxHullHp}`;
    }

    // 4-quadrant shields summary mini grid (or heavy armor readout for unshielded hulls)
    const hasShields = ship.hasShields !== false &&
      ship.shields?.hasShields !== false &&
      (!ship.hullClass || hullHasShields(ship.hullClass));
    const shieldsSummary = document.getElementById('hud-shields-summary');
    const armorBadge = document.getElementById('hud-armor-badge');
    if (shieldsSummary) {
      shieldsSummary.classList?.toggle?.('no-shields', !hasShields);
    }
    if (armorBadge) {
      if (!hasShields) {
        armorBadge.classList?.remove?.('hidden');
        armorBadge.textContent = `ARMOR ${Math.round(ship.armor ?? 180)}`;
      } else {
        armorBadge.classList?.add?.('hidden');
      }
    }
    const shields = ship.shields?.hp || {};
    const quads = ['fore', 'port', 'starboard', 'aft'];
    for (const quad of quads) {
      const quadEl = document.querySelector(`.shield-quad[data-quad="${quad}"]`);
      const el = document.querySelector(`.shield-quad[data-quad="${quad}"] .q-val`);
      if (!hasShields) {
        if (quadEl) {
          quadEl.classList?.add?.('hidden');
          if (quadEl.style) quadEl.style.display = 'none';
        }
        if (el) {
          el.textContent = 'N/A';
          el.classList?.remove?.('offline');
        }
        continue;
      }
      if (quadEl) {
        quadEl.classList?.remove?.('hidden');
        if (quadEl.style) quadEl.style.display = '';
      }
      if (el) {
        const isOnline = ship.shields?.online ? ship.shields.online[quad] !== false : true;
        if (!isOnline) {
          el.textContent = 'OFF';
          el.classList.add('offline');
        } else {
          el.textContent = Math.round(shields[quad] ?? 0);
          el.classList.remove('offline');
        }
      }
    }
  }

  /**
   * Binds station tabs, lobby overlay, drydock selects, and match buttons.
   */
  /**
   * Applies resolved quality settings to the renderer, PiP visibility and the drydock readout.
   */
  applyQuality(settings) {
    if (!settings) return;
    const prevPips = this._qualitySettings?.pipsEnabled;
    this._qualitySettings = settings;
    this._frameMinIntervalMs = frameCapMinIntervalMs(settings.frameCap);
    try {
      this.renderer?.applyQualitySettings?.({
        pixelRatio: settings.pixelRatio,
        fxScale: settings.fxScale,
        backdropEnabled: settings.backdropEnabled,
        tier: settings.tier,
      });
    } catch (e) { /* renderer hooks must never break the client */ }
    if (typeof document === 'undefined') return;
    const pipsOff = settings.pipsEnabled === false;
    try {
      document.body?.classList?.toggle?.('quality-pips-off', pipsOff);
    } catch (e) { /* ignore */ }
    if (pipsOff && prevPips !== false) {
      try { this.helm?.setExpandedPip?.(null); } catch (e) { /* ignore */ }
    }
    const readout = document.getElementById?.('quality-active-readout');
    if (readout) {
      let text = `ACTIVE: ${String(settings.tier || '').toUpperCase()}`;
      if (settings.mode === 'auto') text += ' (AUTO)';
      if (settings.displayCap30) text += ' (30 HZ DISPLAY)';
      readout.textContent = text;
    }
  }

  bindQualityControls() {
    if (typeof document === 'undefined' || !this.quality) return;
    const fields = [
      ['quality-graphics-select', 'graphics'],
      ['quality-fps-select', 'frameRate'],
      ['quality-pips-select', 'pips'],
    ];
    for (const [id, key] of fields) {
      const el = document.getElementById?.(id);
      if (!el) continue;
      if (this.quality.prefs && this.quality.prefs[key] !== undefined) el.value = this.quality.prefs[key];
      if (typeof el.addEventListener !== 'function') continue;
      el.addEventListener('change', () => {
        const res = this.quality.setPrefs({ [key]: el.value });
        saveQualityPrefs(this._qualityStorage, this.quality.prefs);
        this.applyQuality(res?.settings || this.quality.getSettings());
        if (typeof el.blur === 'function') el.blur();
      });
    }
    this.applyQuality(this.quality.getSettings());
  }

  bindUI() {
    this.bindQualityControls();
    if (typeof document !== 'undefined') {
      document.body?.classList?.toggle?.('drydock-open', this._isLobbyOpen());
    }
    // 1. Station switching buttons
    const stations = ['helm', 'weapons', 'engineer'];
    for (const st of stations) {
      const btn = document.getElementById(`btn-station-${st}`);
      if (btn) {
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          if (this.playerId) {
            this.requestStation(this.team, st, { sourceBtn: btn, includeTab: true });
            btn.blur?.();
          } else {
            this.switchStation(st, true);
            this.closeLobby();
          }
        });
      }
    }

    // 2. Lobby modal overlay toggle
    const btnOpenLobby = document.getElementById('btn-open-lobby');
    const btnCloseLobby = document.getElementById('btn-close-lobby');

    if (btnOpenLobby) {
      btnOpenLobby.addEventListener('click', (e) => {
        e.preventDefault();
        if (!this._isLobbyOpen()) {
          if (this.playerId) {
            this.send({ type: 'return_to_drydock', leaveShip: false });
          }
          this.openLobby();
        } else {
          this.closeLobby();
        }
      });
    }

    if (btnCloseLobby) {
      btnCloseLobby.addEventListener('click', (e) => {
        e.preventDefault();
        if (this.isConfirmedUnseated()) {
          this.requestStation(this.team, this.station, { sourceBtn: btnCloseLobby, includeTab: true });
        } else {
          this.closeLobby();
        }
      });
    }

    const btnTakeoverAccept = document.getElementById('btn-takeover-accept');
    if (btnTakeoverAccept) {
      btnTakeoverAccept.addEventListener('click', (e) => {
        e.preventDefault?.();
        this.respondToTakeover(true);
        btnTakeoverAccept.blur?.();
      });
    }
    const btnTakeoverDecline = document.getElementById('btn-takeover-decline');
    if (btnTakeoverDecline) {
      btnTakeoverDecline.addEventListener('click', (e) => {
        e.preventDefault?.();
        this.respondToTakeover(false);
        btnTakeoverDecline.blur?.();
      });
    }
    const btnRequestCancel = document.getElementById('btn-station-request-cancel');
    if (btnRequestCancel) {
      btnRequestCancel.addEventListener('click', (e) => {
        e.preventDefault?.();
        this.cancelStationRequest();
        btnRequestCancel.blur?.();
      });
    }

    // Pre-game Bridge banner buttons
    const btnBridgeDrydock = document.getElementById('btn-bridge-drydock');
    if (btnBridgeDrydock) {
      btnBridgeDrydock.addEventListener('click', (e) => {
        e.preventDefault();
        if (this.playerId) {
          this.send({ type: 'return_to_drydock', leaveShip: false });
        }
        this.openLobby();
      });
    }

    const btnBridgeLaunch = document.getElementById('btn-bridge-launch');
    if (btnBridgeLaunch) {
      btnBridgeLaunch.addEventListener('click', (e) => {
        e.preventDefault();
        const actionType =
          this.currentSnapshot?.state === 'gameover' || this.currentSnapshot?.state === 'game_over'
            ? 'restart_match'
            : 'start_match';
        this.triggerMatchAction(actionType, btnBridgeLaunch);
      });
    }

    // Persistent Callsign Input Sync (active across all 3 drydock screens)
    const nameInput = document.getElementById('player-name-input');
    if (nameInput) {
      const storedName = this._loadStoredPlayerName();
      if (storedName) {
        nameInput.value = storedName;
        this._pendingInitialNameSync = storedName;
      }
      this._renderCrewNameHistory();
      nameInput.addEventListener('input', () => {
        const trimmed = typeof nameInput.value === 'string' ? nameInput.value.trim().slice(0, 16) : '';
        if (trimmed) this._persistPlayerName(trimmed);
        if (this._nameDebounceTimer) clearTimeout(this._nameDebounceTimer);
        this._nameDebounceTimer = setTimeout(() => {
          this._nameDebounceTimer = null;
          this._syncPlayerName({ sendIfConnected: Boolean(this.playerId) });
        }, 250);
        if (typeof this._nameDebounceTimer?.unref === 'function') this._nameDebounceTimer.unref();
      });
      const syncImmediate = () => {
        this._syncPlayerName({ sendIfConnected: Boolean(this.playerId) });
      };
      nameInput.addEventListener('change', syncImmediate);
      nameInput.addEventListener('blur', syncImmediate);
    }

    // Screen 1: Mode Selection buttons
    const modeScreen = document.getElementById('drydock-screen-mode');
    const modeButtons = modeScreen?.querySelectorAll?.('.drydock-mode-card')
      || document.querySelectorAll?.('[data-mode-choice]')
      || [];
    for (const btn of modeButtons) {
      btn.addEventListener('click', (e) => {
        e?.preventDefault?.();
        const mode = btn.dataset?.modeChoice;
        if (!mode) return;
        this.sound?.playLcarsChirp?.('select');
        this.send({ type: 'select_mode', mode });
        btn.blur?.();
      });
    }

    // Screen 2: Back to Modes confirmation flow
    const btnBackToModes = document.getElementById('btn-back-to-modes');
    if (btnBackToModes) {
      btnBackToModes.addEventListener('click', (e) => {
        e?.preventDefault?.();
        this.sound?.playLcarsChirp?.('alert');
        this._setHidden('drydock-back-confirm', false);
        btnBackToModes.blur?.();
      });
    }

    // Clickable Drydock Stage Breadcrumbs (01 MODE / 02 FLEET / 03 SHIP OUTFIT)
    const stageNav = document.getElementById('drydock-stage-nav');
    const stageSteps = stageNav?.querySelectorAll?.('.drydock-stage-step')
      || document.querySelectorAll?.('.drydock-stage-step')
      || [];
    for (const step of stageSteps) {
      step.addEventListener('click', (e) => {
        e?.preventDefault?.();
        const targetStage = step.dataset?.stage;
        const snap = this.currentSnapshot || this._lastLobbySnapshot || null;
        const screen = this._resolveDrydockScreen(snap);
        const isLobby = !snap || snap.state === 'lobby';
        if (targetStage === 'mode') {
          if (!isLobby) return;
          if (screen === 'fleet') {
            this.sound?.playLcarsChirp?.('alert');
            this._setHidden('drydock-back-confirm', false);
          } else if (screen === 'ship') {
            this.sound?.playLcarsChirp?.('alert');
            this.clearStationButtonPending();
            this.send({ type: 'leave_ship' });
          }
        } else if (targetStage === 'fleet') {
          if (screen === 'ship') {
            this.sound?.playLcarsChirp?.('select');
            this.clearStationButtonPending();
            this.send({ type: 'leave_ship' });
          }
        }
        step.blur?.();
      });
    }
    const btnCancelBackModes = document.getElementById('btn-cancel-back-modes');
    if (btnCancelBackModes) {
      btnCancelBackModes.addEventListener('click', (e) => {
        e?.preventDefault?.();
        this.sound?.playLcarsChirp?.('close');
        this._setHidden('drydock-back-confirm', true);
        btnCancelBackModes.blur?.();
      });
    }
    const btnConfirmBackModes = document.getElementById('btn-confirm-back-modes');
    if (btnConfirmBackModes) {
      btnConfirmBackModes.addEventListener('click', (e) => {
        e?.preventDefault?.();
        this.sound?.playLcarsChirp?.('select');
        this._setHidden('drydock-back-confirm', true);
        this.send({ type: 'back_to_mode_select', confirmed: true });
        btnConfirmBackModes.blur?.();
      });
    }

    // Screen 3: Leave ship / Change ship navigation
    for (const backBtnId of ['btn-change-ship', 'btn-back-to-fleet']) {
      const backBtn = document.getElementById(backBtnId);
      if (backBtn) {
        backBtn.addEventListener('click', (e) => {
          e?.preventDefault?.();
          this.sound?.playLcarsChirp?.('select');
          this.clearStationButtonPending();
          this.send({ type: 'leave_ship' });
          backBtn.blur?.();
        });
      }
    }

    // 3. Station Slot Joining Buttons (Legacy Compat + Screen 3 #ship-station-slots)
    const slotButtons = document.querySelectorAll('.btn-station-slot');
    slotButtons.forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        const isScreen3Slot = Boolean(btn.classList?.contains?.('btn-ship-station-slot'));
        const team = isScreen3Slot
          ? (this.getMyServerPlayer(this.currentSnapshot)?.shipId || this._deployedShipId || btn.dataset.team || this.team)
          : btn.dataset.team;
        const station = btn.dataset.station;
        if (team) {
          this.requestStation(team, station, { sourceBtn: btn });
        }
        btn.blur?.();
      });
    });

    // 4. Drydock loadout dropdowns (Screen 3 deployed ship + legacy compat)
    this.bindShipDrydockSelects();
    this.bindDrydockSelects('alpha');
    this.bindDrydockSelects('omega');

    // Enhance Drydock controls into Star Trek LCARS pill drawers (headless-safe)
    if (!this.drydockLcars || !this.drydockLcars._initialized) {
      this.drydockLcars?.destroy?.();
      this.drydockLcars = new DrydockLcarsController({
        onSound: (kind) => this.sound?.playLcarsChirp?.(kind),
      });
      this.drydockLcars.init();
    } else {
      this.drydockLcars.syncAll();
    }

    // Starship Technical Database / MSD Ship Info inspector (headless-safe)
    if (!this.shipInfo || !this.shipInfo._initialized) {
      this.shipInfo?.destroy?.();
      this.shipInfo = new DrydockShipInfoController({
        onSound: (kind) => this.sound?.playLcarsChirp?.(kind),
        onOpenChange: (isOpen) => {
          if (isOpen) {
            this.drydockLcars?.closeAll?.({ silent: true });
          }
        },
        getTeamLoadout: (team) => {
          const fromSnap = this.currentSnapshot?.drydock?.[team];
          if (fromSnap && (fromSnap.hullClass || fromSnap.modules)) {
            return {
              hullClass: fromSnap.hullClass || 'nebulon_b',
              modules: {
                helm: fromSnap.modules?.helm || 'overdrive_rcs',
                weapons: fromSnap.modules?.weapons || 'heavy_torpedoes',
                engineer: fromSnap.modules?.engineer || 'standard_drones',
              },
            };
          }
          const myShipId = this.getMyServerPlayer(this.currentSnapshot)?.shipId || this._deployedShipId;
          if (myShipId && team === myShipId && document.getElementById('ship-hull-select')) {
            return {
              hullClass: document.getElementById('ship-hull-select')?.value || 'nebulon_b',
              modules: {
                helm: document.getElementById('ship-mod-helm')?.value || 'overdrive_rcs',
                weapons: document.getElementById('ship-mod-weapons')?.value || 'heavy_torpedoes',
                engineer: document.getElementById('ship-mod-engineer')?.value || 'standard_drones',
              },
            };
          }
          const t = getShipAlliance({ id: team }) === 'omega' ? 'omega' : 'alpha';
          return {
            hullClass: document.getElementById(`${t}-hull-select`)?.value || 'nebulon_b',
            modules: {
              helm: document.getElementById(`${t}-mod-helm`)?.value || 'overdrive_rcs',
              weapons: document.getElementById(`${t}-mod-weapons`)?.value || 'heavy_torpedoes',
              engineer: document.getElementById(`${t}-mod-engineer`)?.value || 'standard_drones',
            },
          };
        },
      });
      this.shipInfo.init();
    }

    const btnShipInfo = document.getElementById('btn-ship-info');
    if (btnShipInfo && !btnShipInfo.dataset?.msdBound) {
      if (btnShipInfo.dataset) btnShipInfo.dataset.msdBound = '1';
      btnShipInfo.addEventListener('click', (e) => {
        e.preventDefault();
        if (this.shipInfo?.isOpen()) {
          this.shipInfo.close();
        } else {
          const me = this.getMyServerPlayer(this.currentSnapshot);
          const candidate = me?.shipId || this._deployedShipId || this.team || 'alpha';
          const activeTeam = this.currentSnapshot?.drydock?.[candidate]
            ? candidate
            : (this.currentSnapshot?.drydock?.[this.team]
              ? this.team
              : (getShipAlliance({ id: candidate }) === 'omega' ? 'omega' : 'alpha'));
          this.shipInfo?.open({ team: activeTeam, sourceTeam: activeTeam });
        }
        btnShipInfo.blur?.();
      });
    }

    for (const inspectTeam of ['alpha', 'omega']) {
      const inspectBtn = document.getElementById(`btn-inspect-${inspectTeam}`);
      if (inspectBtn && !inspectBtn.dataset?.msdBound) {
        if (inspectBtn.dataset) inspectBtn.dataset.msdBound = '1';
        inspectBtn.addEventListener('click', (e) => {
          e.preventDefault();
          this.shipInfo?.open({ team: inspectTeam, sourceTeam: inspectTeam });
          inspectBtn.blur?.();
        });
      }
    }

    // 5. Match Launch / Restart / AI Bot controls
    const toggleBots = document.getElementById('toggle-ai-bots');
    if (toggleBots) {
      toggleBots.addEventListener('change', () => {
        this.sound?.playLcarsChirp?.('select');
        this.send({
          type: 'toggle_bots',
          enabled: toggleBots.checked,
        });
      });
    }

    const toggleFf = document.getElementById('toggle-friendly-fire');
    if (toggleFf) {
      toggleFf.addEventListener('change', () => {
        this.sound?.playLcarsChirp?.('select');
        this.send({
          type: 'set_friendly_fire',
          enabled: toggleFf.checked,
        });
      });
    }

    const btnAddAlpha = document.getElementById('btn-add-ship-alpha');
    if (btnAddAlpha) {
      btnAddAlpha.addEventListener('click', () => {
        this._requestAddShip('alpha');
      });
    }
    const btnAddOmega = document.getElementById('btn-add-ship-omega');
    if (btnAddOmega) {
      btnAddOmega.addEventListener('click', () => {
        this._requestAddShip('omega');
      });
    }
    const btnAddSigma = document.getElementById('btn-add-ship-sigma');
    if (btnAddSigma) {
      btnAddSigma.addEventListener('click', () => {
        this._requestAddShip('sigma');
      });
    }
    const btnAddFfa = document.getElementById('btn-add-ship-ffa');
    if (btnAddFfa) {
      btnAddFfa.addEventListener('click', () => {
        this._requestAddShip('ffa');
      });
    }

    const btnEnterBattle = document.getElementById('btn-enter-battle');
    if (btnEnterBattle) {
      btnEnterBattle.addEventListener('click', (e) => {
        e?.preventDefault?.();
        this.sound?.playLcarsChirp?.('select');
        this.closeLobby();
      });
    }

    const matchModeSelect = document.getElementById('match-mode-select');
    if (matchModeSelect) {
      matchModeSelect.addEventListener('change', () => {
        this.sound?.playLcarsChirp?.('select');
        this.send({
          type: 'set_match_mode',
          mode: matchModeSelect.value,
        });
      });
    }

    const arenaPresetSelect = document.getElementById('arena-preset-select');
    if (arenaPresetSelect) {
      arenaPresetSelect.addEventListener('change', () => {
        this.sound?.playLcarsChirp?.('select');
        this.send({
          type: 'set_arena_preset',
          preset: arenaPresetSelect.value,
        });
      });
    }

    const btnStartMatch = document.getElementById('btn-start-match');
    if (btnStartMatch) {
      btnStartMatch.addEventListener('click', () => {
        this.triggerMatchAction('start_match', btnStartMatch);
      });
    }

    const btnRestartMatch = document.getElementById('btn-restart-match');
    if (btnRestartMatch) {
      btnRestartMatch.addEventListener('click', () => {
        this.triggerMatchAction('restart_match', btnRestartMatch);
      });
    }

    // Battle Outcome Overlay actions
    const btnOutcomeRematch = document.getElementById('btn-outcome-rematch');
    if (btnOutcomeRematch) {
      btnOutcomeRematch.addEventListener('click', (e) => {
        e.preventDefault();
        this.triggerMatchAction('restart_match', btnOutcomeRematch);
      });
    }

    const btnOutcomeDrydock = document.getElementById('btn-outcome-drydock');
    if (btnOutcomeDrydock) {
      btnOutcomeDrydock.addEventListener('click', (e) => {
        e.preventDefault();
        this.send({ type: 'return_to_mode_select' });
        this.openLobby();
      });
    }
  }

  /**
   * Populates Screen 3 live vessel telemetry cells (#telemetry-hull-val, #telemetry-shields-val,
   * #telemetry-propulsion-val, #telemetry-armament-val) from authoritative getShipSpec data.
   * @private
   */
  _updateShipLiveTelemetry(hullClass = 'nebulon_b', modules = {}, alliance = 'alpha') {
    if (typeof document === 'undefined') return;
    const spec = getShipSpec(hullClass, modules, alliance);

    const hullEl = document.getElementById('telemetry-hull-val');
    if (hullEl) {
      hullEl.textContent = `${spec.maxHullHp} HP // ${spec.armor} ARMOR`;
    }

    const shieldsEl = document.getElementById('telemetry-shields-val');
    if (shieldsEl) {
      if (spec.hasShields && spec.shields?.enabled !== false && spec.shields?.totalHp > 0) {
        shieldsEl.textContent = `4-ARC (${spec.shields.totalHp} HP)`;
      } else {
        shieldsEl.textContent = 'SHIELDLESS (ARMOR HULL)';
      }
    }

    const propEl = document.getElementById('telemetry-propulsion-val');
    if (propEl) {
      const mainKn = Math.round((spec.propulsion?.mainThrust || 0) / 1000);
      const helmTag = spec.equippedModules?.helm?.shortTag || spec.equippedModules?.helm?.name || 'STD RCS';
      propEl.textContent = `${mainKn} KN // ${helmTag.toUpperCase()}`;
    }

    const armEl = document.getElementById('telemetry-armament-val');
    if (armEl) {
      const parts = [];
      if (spec.armament?.lasers?.equipped) {
        parts.push(`${spec.armament.lasers.count}x ${spec.armament.lasers.name || 'LASERS'}`);
      }
      if (spec.hasRailgun && spec.armament?.railgun) {
        parts.push(spec.armament.railgun.name || 'RAILGUN');
      }
      if (spec.hasFlak && spec.armament?.flak && spec.armament.flak.equipped !== false) {
        parts.push(`${spec.armament.flak.mountCount || 2}x FLAK`);
      }
      const wModTag = spec.equippedModules?.weapons?.shortTag || spec.equippedModules?.weapons?.name || '';
      if (wModTag) parts.push(wModTag.toUpperCase());
      armEl.textContent = parts.join(' // ') || 'TORPEDO ARMED';
    }
  }

  /**
   * Binds Screen 3 drydock configuration selects (#ship-hull-select, #ship-mod-*) for the deployed ship.
   */
  bindShipDrydockSelects() {
    const hullSelect = document.getElementById('ship-hull-select');
    const modHelm = document.getElementById('ship-mod-helm');
    const modWeapons = document.getElementById('ship-mod-weapons');
    const modEngineer = document.getElementById('ship-mod-engineer');

    const onShipDrydockChange = () => {
      const snap = this.currentSnapshot || this._lastLobbySnapshot;
      const me = this.getMyServerPlayer(snap);
      const targetShipId = me?.shipId || this._deployedShipId || this.team || 'alpha';
      const hullClass = hullSelect?.value || 'nebulon_b';
      const modules = {
        helm: modHelm?.value || 'overdrive_rcs',
        weapons: modWeapons?.value || 'heavy_torpedoes',
        engineer: modEngineer?.value || 'standard_drones',
      };
      const rawAlliance = snap?.drydock?.[targetShipId]?.alliance
        || (targetShipId.startsWith('ship_') ? 'ffa' : getShipAlliance({ id: targetShipId }));
      const cfgAlliance = (snap?.matchMode === 'ffa' || rawAlliance === 'ffa') ? 'ffa' : rawAlliance;
      this._updateShipLiveTelemetry(hullClass, modules, cfgAlliance);
      this._updateDeployedHullSvg(hullClass, cfgAlliance);
      this.send({
        type: 'drydock_loadout',
        team: targetShipId,
        shipId: targetShipId,
        hullClass,
        modules,
      });
      this.shipInfo?.syncFromDrydock?.();
    };

    [hullSelect, modHelm, modWeapons, modEngineer].forEach((el) => {
      if (el) el.addEventListener('change', onShipDrydockChange);
    });

    const shipNameInput = document.getElementById('ship-name-input');
    if (shipNameInput) {
      const submitVesselName = () => {
        const snap = this.currentSnapshot || this._lastLobbySnapshot || this.lastSnapshot;
        if (snap && snap.state !== 'lobby') return;
        const me = this.getMyServerPlayer(snap);
        const targetShipId = me?.shipId || this._deployedShipId || this.team || 'alpha';
        const trimmed = sanitizeVesselName(shipNameInput.value);
        if (trimmed === '') {
          this._persistVesselName('');
          this._pendingVesselName = null;
          if (this._lastServerVesselName !== '' && this._lastClearedVesselShipId !== targetShipId) {
            this._lastClearedVesselShipId = targetShipId;
            this.send({ type: 'set_ship_name', shipId: targetShipId, name: '' });
          }
          return;
        }
        this._lastClearedVesselShipId = null;
        if (this._pendingVesselName === trimmed) return;
        if (this._pendingVesselName === null && trimmed === this._lastServerVesselName) return;
        this._pendingVesselName = trimmed;
        this.send({ type: 'set_ship_name', shipId: targetShipId, name: trimmed });
      };

      shipNameInput.addEventListener('input', () => {
        this._lastClearedVesselShipId = null;
      });
      shipNameInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault?.();
          if (typeof shipNameInput.blur === 'function') {
            shipNameInput.blur();
          }
          submitVesselName();
        }
      });
      shipNameInput.addEventListener('change', () => {
        this._lastClearedVesselShipId = null;
        submitVesselName();
      });
      shipNameInput.addEventListener('blur', submitVesselName);
    }
  }

  /**
   * Binds drydock configuration selects for a team.
   */
  bindDrydockSelects(team) {
    const hullSelect = document.getElementById(`${team}-hull-select`);
    const modHelm = document.getElementById(`${team}-mod-helm`);
    const modWeapons = document.getElementById(`${team}-mod-weapons`);
    const modEngineer = document.getElementById(`${team}-mod-engineer`);

    const onDrydockChange = () => {
      this.send({
        type: 'drydock_loadout',
        team,
        hullClass: hullSelect?.value || 'nebulon_b',
        modules: {
          helm: modHelm?.value || 'overdrive_rcs',
          weapons: modWeapons?.value || 'heavy_torpedoes',
          engineer: modEngineer?.value || 'standard_drones',
        },
      });
      this.shipInfo?.syncFromDrydock?.();
    };

    [hullSelect, modHelm, modWeapons, modEngineer].forEach((el) => {
      if (el) el.addEventListener('change', onDrydockChange);
    });
  }

  /**
   * Switches active station console (Helm, Weapons, Engineer).
   */
  switchStation(newStation, notifyServer = true) {
    if (!['helm', 'weapons', 'engineer'].includes(newStation)) return;
    this.station = newStation;
    if (newStation !== 'engineer') this.sound?.stopIonScrambleKlaxon?.(true);
    if (newStation !== 'helm') {
      this._activeRailgunThreat = null;
      this._lastThreatBeepAt = -Infinity;
    }

    // Update switcher tabs and console visibility if DOM is present
    if (typeof document !== 'undefined') {
      document.body?.classList?.toggle('engineer-mode', newStation === 'engineer');
      if (newStation === 'engineer') {
        const indEl = document.getElementById('enemy-edge-indicator');
        if (indEl) {
          indEl.classList.add('hidden');
          indEl.style.display = 'none';
        }
        this._enemyEdgeHidden = true;
      }
      ['helm', 'weapons', 'engineer'].forEach((st) => {
        const tab = document.getElementById(`btn-station-${st}`);
        if (tab) {
          if (st === newStation) tab.classList.add('active');
          else tab.classList.remove('active');
        }

        const consoleEl = document.getElementById(`console-${st}`);
        if (consoleEl) {
          if (st === newStation) consoleEl.classList.add('active');
          else consoleEl.classList.remove('active');
        }
      });
    }

    if (newStation !== 'weapons') {
      this.weapons?.clearTargetingOverlay?.();
    }

    if (notifyServer) {
      this.send({
        type: 'switch_station',
        team: this.team,
        station: newStation,
      });
    }

    this.syncStationControllers(this.currentSnapshot);
    if (this.currentSnapshot) {
      this.updatePreGameBanner(this.currentSnapshot);
      this.updateReplayBanner(this.currentSnapshot);
      this.updateKobayashiHud(this.currentSnapshot);
      this.updateBattleOutcomeOverlay(this.currentSnapshot);
    }

    this.renderer?.resize();
    this._minimapDirty = true;
    if (!this._isBattleEndedOrReplay(this.currentSnapshot) && !this._isOwnShipDestroyed(this.currentSnapshot)) {
      this.sound?.playConduitClick?.();
    }
  }

  /** Feeds the adaptive quality controller from a rendered frame, or pauses it when the sample would be unrepresentative. */
  sampleQuality(now, interval, workStart, rendered) {
    const q = this.quality;
    if (!q) return;
    try {
      const snap = this.currentSnapshot;
      const replay = Boolean(snap?.replayActive && snap?.replayFrame);
      const station = this.activeStation || this.station;
      const ok = rendered
        && Boolean(this.renderer?.webglRenderer)
        && !(typeof document !== 'undefined' && document.hidden === true)
        && !this._isLobbyOpen()
        && Boolean(snap)
        && !(station === 'engineer' && !replay)
        && !(replay && now - this._qualityReplayStartAt < 1000)
        && snap.ships?.[this.team]?.externalViewsOnline !== false;
      if (!ok) {
        q.pause();
        return;
      }
      q.setVsyncMs?.(this._frameCapGate?.vsyncMs ?? null);
      const r = q.sample(interval, performance.now() - workStart);
      if (r?.changed || (r?.settings && r.settings.displayCap30 !== this._qualitySettings?.displayCap30)) {
        this.applyQuality(r.settings);
      }
    } catch (e) { /* quality sampling must never break rendering */ }
  }

  /**
   * Starts client-side 60 FPS dead-reckoning and rendering loop.
   */
  startLoop() {
    let lastRenderTime = performance.now();
    const gate = new FrameCapGate();
    this._frameCapGate = gate;

    const loop = (now) => {
      if (!this.running) return;

      gate.noteFrame(now);
      const capFps = this._qualitySettings?.frameCap || 0;
      const capActive = (this._frameMinIntervalMs || 0) > 0 && capFps > 0;
      if (capActive ? !gate.shouldRender(now, lastRenderTime, capFps) : !shouldRenderFrame(now, lastRenderTime, this._frameMinIntervalMs || 0)) {
        this.updateReactorMeltdownPulse(now);
        this.driveHelmThreatBeep(now);
        requestAnimationFrame(loop);
        return;
      }
      const interval = now - lastRenderTime;
      const dt = Math.min(0.1, interval / 1000);
      lastRenderTime = now;
      const workStart = performance.now();
      let sampleOk = false;
      try {
        sampleOk = this._renderFrame(now, dt);
      } catch (err) {
        // Never let one bad frame kill the rAF loop (that leaves a permanent black screen).
        const msg = String(err && err.stack || err);
        if (msg !== this._lastLoopError) {
          this._lastLoopError = msg;
          console.error('[render loop] frame error (loop continues):', err);
        }
      }
      try {
        this.sampleQuality(now, interval, workStart, sampleOk);
        this.updateReactorMeltdownPulse(now);
      } catch (err) {
        console.error('[render loop] post-frame error:', err);
      }
      requestAnimationFrame(loop);
    };

    if (typeof requestAnimationFrame !== 'undefined') {
      requestAnimationFrame(loop);
    }
  }

  /** One rendered frame of the bridge loop. Returns whether the frame is a valid quality sample. */
  _renderFrame(now, dt) {
    let sampleOk = false;

      // Render interpolated space canvas
      if (this.renderer && this.currentSnapshot) {
        if (this.currentSnapshot.replayActive && this.currentSnapshot.replayFrame) {
          if (!this._wasReplayActive && (this.activeStation || this.station) === 'engineer') {
            this.renderer?.resize();
          }
          this._wasReplayActive = true;
          const replayPass = Math.max(1, Math.round(Number(this.currentSnapshot.replayPass) || 1));
          if (!this._interpReplayMode) {
            this._interpReplayMode = true;
            this._qualityReplayStartAt = now;
            this._lastLoopReplayPass = replayPass;
            this.interpolator.reset();
            this.replayInterpolator.reset();
            this._lastReplayInterpFrame = undefined;
          } else if (replayPass !== this._lastLoopReplayPass) {
            this._lastLoopReplayPass = replayPass;
            this._qualityReplayStartAt = now;
            this.replayInterpolator?.reset?.();
            this._lastReplayInterpFrame = undefined;
            this._replayCamInitialized = false;
            this._lastReplayFrameIndex = -1;
            this._lastReplayFrameKey = null;
          }
          const builtSnap = this.buildReplayRenderSnapshot(this.currentSnapshot);
          const rfNow = this.currentSnapshot.replayFrame;
          const frameKey = rfNow.frameIndex !== undefined ? rfNow.frameIndex : rfNow.tick;
          const passFrameKey = `${replayPass}:${frameKey}`;
          if (passFrameKey !== this._lastReplayInterpFrame) {
            this._lastReplayInterpFrame = passFrameKey;
            const replayTick = rfNow.frameIndex !== undefined ? rfNow.frameIndex * 2 : rfNow.tick;
            this.replayInterpolator.push(builtSnap, replayTick, now);
          }
          const renderSnap = this._withCarriedEvents(this.replayInterpolator.apply(builtSnap, now));
          this.updateReplayCamera(renderSnap, dt);
          sampleOk = true;

          if (typeof document !== 'undefined' && !this._enemyEdgeHidden) {
            const indEl = document.getElementById('enemy-edge-indicator');
            if (indEl) indEl.classList.add('hidden');
            this._enemyEdgeHidden = true;
          }

          this.renderer.render(renderSnap, {
            cameraPos: this.replayCamera,
            zoom: this.replayCamera.zoom || 0.25,
            myShipTeam: this.team,
            cameraMode: 'bsg_replay',
            dt,
            showLeadReticle: false,
            leadReticle: null,
            pipSlots: undefined,
          });
          this.weapons?.clearTargetingOverlay?.();
        } else {
          this._wasReplayActive = false;
          this._lastLoopReplayPass = 0;
          if (this._interpReplayMode) {
            this._interpReplayMode = false;
            this.interpolator.reset();
            this.replayInterpolator.reset();
            this._lastReplayInterpFrame = undefined;
          }
          const currentStation = this.activeStation || this.station;
          if (currentStation !== 'engineer') {
            const renderSnap = this._withCarriedEvents(this.interpolator.apply(this.currentSnapshot, now));
            sampleOk = true;
            const myShip = renderSnap.ships?.[this.team];
            const resolvedHelm = this.helm?.resolveHelmEnemy
              ? this.helm.resolveHelmEnemy(myShip, renderSnap)
              : null;
            const enemyShip = resolvedHelm?.ship || this._getEnemyShip(renderSnap);

            if (myShip?.pos) {
              this.camera.x = myShip.pos.x;
              this.camera.y = myShip.pos.y;
              this.camera.z = myShip.pos.z || 0;
            }

            // Advance helm throttle ramping & controls step
            if (this.station === 'helm' && this.helm) {
              this.helm.step(dt);
              this.driveHelmThreatBeep(now);
            }

            // Sync weapons context and update free-look orientation
            if (this.weapons) {
              this.weapons.renderer = this.renderer;
              this.weapons.latestSnapshot = this.currentSnapshot;
              this.weapons.myTeam = this.team;
              if (this.station === 'weapons') {
                this.weapons.updateGunnerView(dt, myShip, enemyShip);
              }
            }

            // Render Helm Sector Radar mini-map
            if (this.station === 'helm' && typeof document !== 'undefined') {
              const miniCanvas = document.getElementById('helm-minimap-canvas');
              // Only redraw when the input changed: a new raw snapshot, or a forced redraw (station switch / resize).
              if (miniCanvas && (this.currentSnapshot !== this._lastMinimapSnapshot || this._minimapDirty)) {
                SpaceRenderer.renderArenaMiniMap(miniCanvas, this.currentSnapshot, this.team);
                this._lastMinimapSnapshot = this.currentSnapshot;
                this._minimapDirty = false;
              }
            }

            // Render Enemy Edge Indicators (multi-ship proximity-scaled + legacy single fallback)
            const sensorsOffline = myShip?.sensorsOnline === false || !myShip?.targetAvailable || enemyShip?.hyperspace?.state === 'jumping' || myShip?.hyperspace?.state === 'jumping';
            if (this.station === 'helm' && typeof document !== 'undefined') {
              const lobbyEl = document.getElementById('lobby-overlay');
              const lobbyOpen = Boolean(lobbyEl && (lobbyEl.classList.contains('active') || lobbyEl.style.display === 'flex'));
              const multiContainer = document.getElementById('enemy-edge-indicators');
              if (multiContainer && typeof this.helm?.updateEdgeIndicators === 'function' && typeof this.renderer.projectShipsToViewportEdges === 'function') {
                this.helm.updateEdgeIndicators(myShip, renderSnap, this.renderer, lobbyOpen);
                const indEl = document.getElementById('enemy-edge-indicator');
                if (indEl && !this._enemyEdgeHidden) {
                  indEl.classList.add('hidden');
                  indEl.style.display = 'none';
                  this._enemyEdgeHidden = true;
                }
              } else if (typeof this.renderer.projectEnemyToViewportEdge === 'function') {
                const viewportRect = this.renderer.canvas?.getBoundingClientRect
                  ? this.renderer.canvas.getBoundingClientRect()
                  : { width: this.renderer.width, height: this.renderer.height };
                const edgeInfo = !sensorsOffline ? this.renderer.projectEnemyToViewportEdge(myShip, enemyShip, viewportRect) : null;
                const indEl = document.getElementById('enemy-edge-indicator');
                if (indEl) {
                  if (!lobbyOpen && !sensorsOffline && edgeInfo?.visible && !edgeInfo.inFrustum) {
                    indEl.classList.remove('hidden');
                    indEl.style.display = '';
                    indEl.style.left = `${edgeInfo.screenX}px`;
                    indEl.style.top = `${edgeInfo.screenY}px`;
                    const arrowEl = indEl.querySelector('.edge-arrow-icon') || indEl;
                    arrowEl.style.transform = `rotate(${edgeInfo.arrowAngleRad + Math.PI / 2}rad)`;
                    const distEl = document.getElementById('enemy-edge-dist');
                    if (distEl) {
                      distEl.textContent = `${Math.round(edgeInfo.distanceMeters || 0)}m`;
                    }
                    this._enemyEdgeHidden = false;
                  } else if (!this._enemyEdgeHidden) {
                    indEl.classList.add('hidden');
                    indEl.style.display = 'none';
                    this._enemyEdgeHidden = true;
                  }
                }
              }
            } else if (typeof document !== 'undefined') {
              const multiContainer = document.getElementById('enemy-edge-indicators');
              if (multiContainer && multiContainer.childElementCount > 0) multiContainer.innerHTML = '';
              if (!this._enemyEdgeHidden) {
                const indEl = document.getElementById('enemy-edge-indicator');
                if (indEl) {
                  indEl.classList.add('hidden');
                  indEl.style.display = 'none';
                }
                this._enemyEdgeHidden = true;
              }
            }

            const cameraMode = currentStation === 'helm'
              ? 'helm_pov'
              : (currentStation === 'weapons'
                  ? 'weapons_pov'
                  : 'spectator');
            let pipSlots = undefined;
            if (this.station === 'helm' && this._qualitySettings?.pipsEnabled !== false && typeof document !== 'undefined') {
              pipSlots = [
                { el: document.querySelector('.pip-slot[data-pip="dorsal"]'), view: 'dorsal' },
                { el: document.querySelector('.pip-slot[data-pip="side"]'), view: 'side' },
              ].filter((s) => s.el);
            }
            const gunnerWorldAngle = this.weapons ? this.weapons.getGunnerWorldAngle(myShip) : (myShip?.angle || 0);
            const pitchOffset = this.weapons?.gunnerPitchOffset || 0;
            const weaponsZoom = this.weapons?.weaponsZoom ?? 1.0;
            // Manual gunnery hides the 3D lead reticle (the server's ship.leadTarget fallback too).
            const manualGunnery = currentStation === 'weapons' && Boolean(this.weapons?.manualMode);
            const leadReticle = (this.weapons && !manualGunnery) ? this.weapons.getLeadReticle() : null;

            this.renderer.render(renderSnap, {
              cameraPos: this.camera,
              zoom: this.camera.zoom || 1.0,
              myShipTeam: this.team,
              cameraMode,
              pipSlots,
              gunnerWorldAngle,
              pitchOffset,
              weaponsZoom,
              showLeadReticle: !manualGunnery && (this.station === 'weapons' || Boolean(leadReticle)),
              leadReticle,
            });
            const battleEnded = this._isBattleEndedOrReplay(this.currentSnapshot);
            if (currentStation === 'weapons' && this.weapons && !battleEnded) {
              // Single owner of the gunnery overlay canvas: pentagons (auto), PROW / STERN markers, manual crosshair.
              if (typeof this.weapons.renderGunneryOverlay === 'function') {
                this.weapons.renderGunneryOverlay(dt, renderSnap);
              } else {
                this.weapons.updateTargetingOverlay?.(dt, renderSnap);
              }
            } else {
              this.weapons?.clearTargetingOverlay?.();
            }
            this.driveIonCrackles(this.currentSnapshot);
          } else if (typeof document !== 'undefined') {
            this._carryRenderEvents = [];
            this._lastRenderedSnapshot = this.currentSnapshot;
            this.weapons?.clearTargetingOverlay?.();
            if (!this._enemyEdgeHidden) {
              const indEl = document.getElementById('enemy-edge-indicator');
              if (indEl) {
                indEl.classList.add('hidden');
                indEl.style.display = 'none';
              }
              this._enemyEdgeHidden = true;
            }
          }
        }
      }

    return sampleOk;
  }

  /**
   * Cleanly shuts down client, sockets, and controllers.
   */
  destroy() {
    this.running = false;
    this._stopCountdown();
    this.clearStationButtonPending();
    this.clearMatchActionPending();
    this._outboundQueue = [];
    if (this._noticeTimer) {
      clearTimeout(this._noticeTimer);
      this._noticeTimer = null;
    }
    if (this._nameDebounceTimer) {
      clearTimeout(this._nameDebounceTimer);
      this._nameDebounceTimer = null;
    }
    this.updateReactorMeltdownUI(null);
    if (typeof document !== 'undefined') {
      document.body?.classList?.remove('replay-mode');
      document.body?.classList?.remove('engineer-mode');
      document.body?.classList?.remove('drydock-open');
    }
    if (this.ws) {
      try { this.ws.close(); } catch (e) {}
    }
    if (this.resizeObserver) {
      try { this.resizeObserver.disconnect(); } catch (e) {}
      this.resizeObserver = null;
    }
    for (const unbind of this._listeners) {
      unbind();
    }
    this._listeners = [];

    if (this.helm) {
      this.helm.setActive(false);
      this.helm.destroy();
    }
    if (this.weapons) {
      this.weapons.setActive(false);
      this.weapons.destroy();
    }
    if (this.engineer) {
      this.engineer.setActive(false);
      this.engineer.destroy();
    }
    this._activeRailgunThreat = null;
    this._lastThreatBeepAt = -Infinity;
    if (this.sound) {
      this.sound.stopAllLoops?.();
      if (typeof this.sound.updateWarpChargeSound === 'function') {
        this.sound.updateWarpChargeSound(false, 0);
      }
      if (typeof this.sound.stopWarpTravelSound === 'function') {
        this.sound.stopWarpTravelSound();
      }
    }
    if (this.pwa) {
      this.pwa.destroy();
      this.pwa = null;
    }
    if (this.drydockLcars) {
      this.drydockLcars.destroy();
      this.drydockLcars = null;
    }
    if (this.shipInfo) {
      this.shipInfo.destroy();
      this.shipInfo = null;
    }
  }
}

export function bootstrapBroadsideClient() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  if (!window.broadsideApp && document.getElementById('space-canvas')) {
    window.broadsideApp = new BroadsideClient();
  }
  return window.broadsideApp || null;
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', () => bootstrapBroadsideClient());
  } else {
    bootstrapBroadsideClient();
  }
}
