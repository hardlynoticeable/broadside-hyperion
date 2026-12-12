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
  toWireHullKey,
} from '../../shared/hulls/hull-registry.js';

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
        if (msg.player?.team) this.team = msg.player.team;
        if (msg.player?.station) this.switchStation(msg.player.station, false);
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
   * Requests a station. Server-confirmed once a playerId exists; local optimistic switch otherwise.
   */
  requestStation(team, station, options = {}) {
    if (!['helm', 'weapons', 'engineer'].includes(station)) return;
    let name;
    if (typeof document !== 'undefined') {
      const v = document.getElementById('player-name-input')?.value;
      if (typeof v === 'string' && v.trim()) name = v.trim();
    }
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
        this.player.station = msg.station;
      }
      const me = this.getMyServerPlayer(this.currentSnapshot);
      if (me) {
        me.team = this.team;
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
      }
      const me = this.getMyServerPlayer(this.currentSnapshot);
      if (me) {
        me.station = null;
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
    if (me.station) {
      if (['helm', 'weapons', 'engineer'].includes(me.station) && (me.station !== this.station || (me.team && me.team !== this.team))) {
        if (me.team) this.team = me.team;
        this.switchStation(me.station, false);
      }
      if (
        this.pendingStationRequest &&
        !this.pendingTakeover &&
        me.station === this.pendingStationRequest.station &&
        (!me.team || me.team === this.pendingStationRequest.team)
      ) {
        this.clearStationButtonPending();
        this.closeLobby({ force: true });
      }
      this._wasSeated = true;
    } else {
      if (this._wasSeated && !snapshot?.replayActive) this.openLobby();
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
   * Updates lobby station slot buttons, AI toggle, and drydock selects from snapshot.
   */
  updateLobbyUI(snapshot) {
    if (!snapshot || typeof document === 'undefined') return;

    // 1. Update station slots
    const slotButtons = document.querySelectorAll('.btn-station-slot');
    const players = Array.isArray(snapshot.players) ? snapshot.players : [];

    slotButtons.forEach((btn) => {
      const team = btn.dataset.team;
      const station = btn.dataset.station;
      const occupant = players.find(
        (p) => p.team === team && p.station === station && !p.isSpectator
      );
      const occupantSpan = btn.querySelector('.slot-occupant');

      if (occupant) {
        btn.classList.add('occupied');
        if (occupant.id === this.playerId) {
          btn.classList.add('selected');
          if (occupantSpan) occupantSpan.textContent = `${occupant.name} (YOU)`;
        } else {
          btn.classList.remove('selected');
          if (occupantSpan) occupantSpan.textContent = occupant.name;
        }
      } else {
        btn.classList.remove('occupied');
        btn.classList.remove('selected');
        if (occupantSpan) {
          occupantSpan.textContent =
            snapshot.aiEnabled !== false ? 'UNASSIGNED (AI)' : 'UNASSIGNED';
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

    // 2c. Multi-ship dynamic roster (2v2 / 3v3 / FFA / Co-Op / Wave Raid / Custom Fleet)
    const shipOrder = Array.isArray(snapshot.shipOrder) ? snapshot.shipOrder : Object.keys(snapshot.ships || {});
    const isWaveRaid = snapshot.matchMode === 'wave_raid';
    const maxShips = isWaveRaid ? 3 : 6;
    const isLobby = snapshot.state === 'lobby';

    const countEl = document.getElementById('drydock-ship-count');
    if (countEl) {
      countEl.textContent = `${shipOrder.length} / ${maxShips} SHIPS`;
    }
    const btnAddAlpha = document.getElementById('btn-add-ship-alpha');
    if (btnAddAlpha) {
      btnAddAlpha.disabled = !isLobby || shipOrder.length >= maxShips;
      btnAddAlpha.textContent = snapshot.matchMode === 'ffa' ? '+ ADD SHIP' : '+ ADD ALPHA SHIP';
    }
    const btnAddOmega = document.getElementById('btn-add-ship-omega');
    if (btnAddOmega) {
      btnAddOmega.classList?.toggle('hidden', isWaveRaid || snapshot.matchMode === 'ffa');
      btnAddOmega.disabled = !isLobby || shipOrder.length >= maxShips || isWaveRaid || snapshot.matchMode === 'ffa';
    }

    const multiRoster = document.getElementById('multi-ship-roster');
    const dualContainer = typeof document.querySelector === 'function' ? document.querySelector('.teams-container') : null;
    if (multiRoster && dualContainer) {
      const isMulti = shipOrder.length > 2 || (snapshot.matchMode && snapshot.matchMode !== '1v1');
      multiRoster.classList.toggle('hidden', !isMulti);
      dualContainer.classList.toggle('hidden', isMulti);
      if (isMulti) {
        const key = `${snapshot.matchMode}:${shipOrder.join(',')}`;
        if (this._multiRosterKey !== key) {
          this._multiRosterKey = key;
          multiRoster.innerHTML = shipOrder.map((shipId) => {
            const cfg = snapshot.drydock?.[shipId] || {};
            const isOmega = (cfg.alliance || shipId).startsWith('omega');
            const title = cfg.name || shipId.toUpperCase();
            return `
              <div class="multi-ship-card ${isOmega ? 'is-omega' : ''}" data-ship-id="${shipId}">
                <div class="multi-ship-card-head">
                  <span>${title}</span>
                  <div class="multi-ship-head-actions">
                    <select class="select-box multi-hull-select" data-ship-id="${shipId}">
                      <option value="corvette">CORVETTE</option>
                      <option value="frigate">FRIGATE</option>
                      <option value="dreadnought">DREADNOUGHT</option>
                      <option value="battlestar">BATTLESTAR</option>
                      <option value="nx01">NX-01</option>
                    </select>
                    <button class="multi-ship-remove-btn" data-remove-ship="${shipId}" type="button">REMOVE</button>
                  </div>
                </div>
                <div class="multi-ship-modules">
                  <select class="select-box multi-mod-select" data-ship-id="${shipId}" data-mod-role="helm">
                    <option value="overdrive_rcs">OVERDRIVE RCS</option>
                    <option value="armored_thrusters">ARMORED RCS</option>
                  </select>
                  <select class="select-box multi-mod-select" data-ship-id="${shipId}" data-mod-role="weapons">
                    <option value="heavy_torpedoes">HEAVY TORPS</option>
                    <option value="rapid_flak">RAPID FLAK</option>
                  </select>
                  <select class="select-box multi-mod-select" data-ship-id="${shipId}" data-mod-role="engineer">
                    <option value="standard_drones">STD DRONES</option>
                    <option value="heavy_drone">HEAVY DRONE</option>
                  </select>
                </div>
                <div class="multi-ship-stations">
                  <button class="btn-station-slot multi-slot-btn" data-team="${shipId}" data-station="helm" type="button">HELM <span class="slot-occupant">AI</span></button>
                  <button class="btn-station-slot multi-slot-btn" data-team="${shipId}" data-station="weapons" type="button">GUNS <span class="slot-occupant">AI</span></button>
                  <button class="btn-station-slot multi-slot-btn" data-team="${shipId}" data-station="engineer" type="button">ENG <span class="slot-occupant">AI</span></button>
                </div>
              </div>
            `;
          }).join('');
          multiRoster.querySelectorAll('.multi-hull-select').forEach((sel) => {
            sel.addEventListener('change', () => {
              this.send({ type: 'drydock_loadout', team: sel.dataset.shipId, shipId: sel.dataset.shipId, hullClass: sel.value });
            });
          });
          multiRoster.querySelectorAll('.multi-mod-select').forEach((sel) => {
            sel.addEventListener('change', () => {
              this.send({
                type: 'drydock_loadout',
                team: sel.dataset.shipId,
                shipId: sel.dataset.shipId,
                modules: { [sel.dataset.modRole]: sel.value },
              });
            });
          });
          multiRoster.querySelectorAll('.multi-ship-remove-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
              this.sound?.playLcarsChirp?.('select');
              this.send({ type: 'remove_ship', shipId: btn.dataset.removeShip });
            });
          });
          multiRoster.querySelectorAll('.multi-slot-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
              if (typeof this.triggerStationJoin === 'function') {
                this.triggerStationJoin(btn, btn.dataset.team, btn.dataset.station);
              } else {
                const nameInput = document.getElementById('player-name-input');
                const name = nameInput?.value?.trim() || undefined;
                this.send({ type: 'join_station', team: btn.dataset.team, shipId: btn.dataset.team, station: btn.dataset.station, name });
              }
            });
          });
        }
        multiRoster.querySelectorAll('.multi-hull-select').forEach((sel) => {
          const cfg = snapshot.drydock?.[sel.dataset.shipId];
          if (cfg?.hullClass && document.activeElement !== sel) sel.value = cfg.hullClass;
          sel.disabled = !isLobby;
        });
        multiRoster.querySelectorAll('.multi-mod-select').forEach((sel) => {
          const cfg = snapshot.drydock?.[sel.dataset.shipId];
          const val = cfg?.modules?.[sel.dataset.modRole];
          if (val && document.activeElement !== sel) sel.value = val;
          sel.disabled = !isLobby;
        });
        multiRoster.querySelectorAll('.multi-ship-remove-btn').forEach((btn) => {
          const sid = btn.dataset.removeShip;
          const minShips = isWaveRaid ? 1 : 2;
          const alliance = snapshot.drydock?.[sid]?.alliance || sid;
          const sameAlliance = shipOrder.filter((id) => (snapshot.drydock?.[id]?.alliance || id) === alliance).length;
          const blocked = !isLobby || shipOrder.length <= minShips || (snapshot.matchMode !== 'ffa' && !isWaveRaid && sameAlliance <= 1);
          btn.disabled = blocked;
        });
        multiRoster.querySelectorAll('.multi-slot-btn').forEach((btn) => {
          const occ = players.find((p) => (p.shipId || p.team) === btn.dataset.team && p.station === btn.dataset.station && !p.isSpectator);
          const span = btn.querySelector('.slot-occupant');
          btn.classList.toggle('occupied', Boolean(occ));
          btn.classList.toggle('selected', Boolean(occ && occ.id === this.playerId));
          if (span) span.textContent = occ ? (occ.id === this.playerId ? `${occ.name} (YOU)` : occ.name) : (snapshot.aiEnabled !== false ? 'AI' : 'OPEN');
        });
      }
    }

    // 3. Sync Drydock dropdowns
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
    }

    // 4. Sync integrated LCARS top-bar ship badge
    const lcarsShipBadge = document.getElementById('lcars-ship-badge');
    if (lcarsShipBadge) {
      const teamKey = this.team === 'omega' ? 'omega' : 'alpha';
      const teamLabel = teamKey === 'alpha' ? 'UNS HYPERION' : 'KRS VANGUARD';
      const hullName = (
        snapshot.drydock?.[teamKey]?.hullClass ||
        snapshot.ships?.[teamKey]?.hullClass ||
        'frigate'
      ).toUpperCase();
      lcarsShipBadge.textContent = `${teamLabel} (${hullName})`;
      lcarsShipBadge.className = `lcars-ship-badge lcars-ship-${teamKey}`;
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
        const bannerVictor = getVictorLabels(snapshot);
        if (bannerVictor.kind === 'win') {
          const winnerName = bannerVictor.title.replace(/^VICTOR: /, '');
          textEl.textContent = `MATCH COMPLETE — ${winnerName} VICTORY`;
        } else {
          textEl.textContent = 'MATCH COMPLETE — TIE';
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
      if (shooter && this._getShipHullClass(shooter) === 'nx01' && typeof this.sound.playNx01PhotonicTorpedoImpact === 'function') {
        const own = !ev.targetId || ev.targetId === this.team || shooter === this.team;
        const v = own ? 1.0 : 0.35;
        if (typeof this.sound.playAtVolume === 'function') this.sound.playAtVolume(v, () => this.sound.playNx01PhotonicTorpedoImpact());
        else this.sound.playNx01PhotonicTorpedoImpact();
      }
      return;
    }
    if (nx01Methods[ev.type] && ev.shipId && this._getShipHullClass(ev.shipId) === 'nx01' && typeof this.sound[nx01Methods[ev.type]] === 'function') {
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
    if (ship?.hullClass === 'nx01') {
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
      const nx01Warp = myShip?.hullClass ? toWireHullKey(myShip.hullClass) === 'nx01' : false;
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
      nameEl.textContent = `${teamLabel} (${ship.hullClass?.toUpperCase() || 'FRIGATE'})`;
      nameEl.className = `badge-value text-team-${getShipAlliance({ ...ship, id: ship.id ?? this.team })}`;
    }

    const lcarsShipBadge = document.getElementById('lcars-ship-badge');
    if (lcarsShipBadge) {
      const teamLabel = getShipDisplayName({ ...ship, id: ship.id ?? this.team });
      lcarsShipBadge.textContent = `${teamLabel} (${ship.hullClass?.toUpperCase() || 'FRIGATE'})`;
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
        this.toggleLobby();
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

    // 3. Station Slot Joining Buttons
    const slotButtons = document.querySelectorAll('.btn-station-slot');
    slotButtons.forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        const team = btn.dataset.team;
        const station = btn.dataset.station;
        this.requestStation(team, station, { sourceBtn: btn });
        btn.blur?.();
      });
    });

    // 4. Drydock loadout dropdowns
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
              hullClass: fromSnap.hullClass || 'frigate',
              modules: {
                helm: fromSnap.modules?.helm || 'overdrive_rcs',
                weapons: fromSnap.modules?.weapons || 'heavy_torpedoes',
                engineer: fromSnap.modules?.engineer || 'standard_drones',
              },
            };
          }
          const t = getShipAlliance({ id: team }) === 'omega' ? 'omega' : 'alpha';
          return {
            hullClass: document.getElementById(`${t}-hull-select`)?.value || 'frigate',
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
          const activeTeam = this.currentSnapshot?.drydock?.[this.team] ? this.team : (getShipAlliance({ id: this.team }) === 'omega' ? 'omega' : 'alpha');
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
        this.sound?.playLcarsChirp?.('select');
        this.send({ type: 'add_ship', alliance: 'alpha' });
      });
    }
    const btnAddOmega = document.getElementById('btn-add-ship-omega');
    if (btnAddOmega) {
      btnAddOmega.addEventListener('click', () => {
        this.sound?.playLcarsChirp?.('select');
        this.send({ type: 'add_ship', alliance: 'omega' });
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
        this.openLobby();
      });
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
        hullClass: hullSelect?.value || 'frigate',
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
