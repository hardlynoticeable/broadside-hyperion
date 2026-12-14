/**
 * BROADSIDE HYPERION — Cinematic Spectator Screen Controller
 *
 * Implements:
 * - Smart Broadcast Camera with dynamic auto-framing bounding box and smooth lerp zoom
 * - Killing blow slow-motion 5x zoom and broadcast replay banner
 * - Screen-dominant Victor announcement overlay on battle conclusion
 * - LAN Host Quick Action: Instant Demo / AI Match launch trigger
 */

import { SpaceRenderer } from './renderer.js';
import { initPwa } from './pwa.js';
import { applyReplayFrameToSector, applyAsteroidMotion } from './replay-sector.js';
import { SnapshotDeltaDecoder } from './snapshot-delta.js';
import { SnapshotInterpolator } from './snapshot-interpolator.js';
import {
  QualityController, detectTabletDevice, loadQualityPrefs, saveQualityPrefs, parseQualityUrlOverride,
  getDefaultQualityStorage, frameCapMinIntervalMs, SPECTATE_QUALITY_PREFS_KEY, FrameCapGate,
} from './quality-manager.js';
import { SpectatorEngagementTracker } from './spectator-engagement.js';
import { SpectatorCameraDirector } from './spectator-camera.js';
import { SpectatorEngagementBoxes } from './spectator-boxes.js';
import { getVictorLabels } from './alliances.js';

// Fallback playlist (alphabetical, matching GET /api/music). The live list comes from /api/music,
// which reads public/music/ at request time, so new files are picked up without editing this.
export const SPECTATOR_MUSIC_TRACKS = [
  '/music/Ceremonial%20March%201.mp3',
  '/music/Ceremonial%20March%202.mp3',
  '/music/Deep%20Space%20Fanfare%202.mp3',
  '/music/Deep%20Space%20Fanfare.mp3',
  '/music/Deep%20Space%20Ostinato.mp3',
  '/music/Deep%20Space%20Pulse.mp3',
];
export const DEFAULT_MUSIC_VOLUME = 0.5;
export const MUSIC_VOLUME_STEP = 0.05;

const ALLIANCE_VICTOR_NAMES = {
  alpha: 'UNS HYPERION',
  omega: 'KRS VANGUARD',
};

function resolveWinnerDisplay(snapshot) {
  const rawWinner = snapshot?.winner;
  if (!rawWinner || String(rawWinner).toLowerCase() === 'tie') {
    return {
      isTie: true,
      winnerKey: 'tie',
      winnerName: 'TIE',
      subtitle: 'MUTUAL DESTRUCTION — NO SURVIVORS',
    };
  }

  const key = String(rawWinner).toLowerCase();
  if (snapshot?.matchMode === 'ffa' || ALLIANCE_VICTOR_NAMES[key] || key === 'sigma') {
    const labels = getVictorLabels(snapshot);
    if (labels.kind === 'win') {
      return {
        isTie: false,
        winnerKey: labels.alliance || key,
        winnerName: labels.title.replace(/^VICTOR: /, ''),
        subtitle: labels.subtitle,
        banner: labels.banner,
      };
    }
  }

  const shipsObj = snapshot?.ships;
  const shipList = Array.isArray(shipsObj)
    ? shipsObj.filter(Boolean)
    : (shipsObj && typeof shipsObj === 'object'
      ? Object.entries(shipsObj).map(([k, s]) => (s ? { id: k, ...s } : null)).filter(Boolean)
      : []);

  const matching = shipList.filter((s) => {
    const a = String(s.alliance || s.team || s.id || '').toLowerCase();
    const id = String(s.id || s.team || '').toLowerCase();
    return a === key || id === key;
  });

  const surviving = matching.filter((s) => !s.destroyed && (s.hullHp === undefined || s.hullHp > 0));
  const representative = surviving.length === 1
    ? surviving[0]
    : (matching.length === 1 ? matching[0] : null);

  const winnerName = representative?.name
    ? String(representative.name).toUpperCase()
    : key.toUpperCase();

  const subtitle = representative && matching.length === 1 && !representative.alliance && !representative.team
    ? `${winnerName} VICTORY`
    : `TEAM ${key.toUpperCase()} VICTORY`;

  return {
    isTie: false,
    winnerKey: key,
    winnerName,
    subtitle,
    banner: `victor-${key}`,
  };
}

function formatReplayBannerLabel(snapshot) {
  const replayPass = Math.round(Number(snapshot?.replayPass) || 0);
  const totalPasses = Math.round(Number(snapshot?.replayTotalPasses) || 0);
  if (snapshot?.replayActive && replayPass >= 1 && totalPasses > 1) {
    return `INSTANT REPLAY — CAMERA ${replayPass}/${totalPasses}`;
  }
  return 'INSTANT REPLAY — FINAL IMPACT';
}

/**
 * How many of the most recently played tracks are excluded from the next random pick:
 * half the playlist (6 tracks -> the last 3 are blocked), never the whole list.
 */
export function getMusicRepeatWindow(trackCount) {
  const n = Math.max(0, Math.floor(Number(trackCount) || 0));
  if (n <= 1) return 0;
  return Math.min(n - 1, Math.floor(n / 2));
}

/**
 * Picks the next track at random, skipping any track among the last
 * getMusicRepeatWindow(tracks.length) entries of `recent` (oldest first).
 */
export function pickNextMusicTrack(tracks, recent = [], random = Math.random) {
  if (!Array.isArray(tracks) || tracks.length === 0) return null;
  const window = getMusicRepeatWindow(tracks.length);
  const blocked = new Set(window > 0 && Array.isArray(recent) ? recent.slice(-window) : []);
  let candidates = tracks.filter((t) => !blocked.has(t));
  if (candidates.length === 0) candidates = tracks;
  const r = Number(random());
  const idx = Math.min(candidates.length - 1, Math.max(0, Math.floor((Number.isFinite(r) ? r : 0) * candidates.length)));
  return candidates[idx];
}

class SpectatorApp {
  static _activeMusicOwner = null;

  static resetMusicOwnerLock() {
    if (SpectatorApp._activeMusicOwner?.audio?.pause) {
      try {
        SpectatorApp._activeMusicOwner.audio.pause();
      } catch (e) {}
    }
    SpectatorApp._activeMusicOwner = null;
  }

  constructor(options = {}) {
    this.options = options;
    this.pwa = null;
    this.canvas = typeof document !== 'undefined' ? document.getElementById('space-canvas') : null;
    this.renderer = options.renderer || (this.canvas ? new SpaceRenderer(this.canvas) : null);

    // Camera Framing State
    this.cameraPos = { x: 0, y: 0, z: 0 };
    this.targetCameraPos = { x: 0, y: 0, z: 0 };
    this.zoom = 0.22;
    this.targetZoom = 0.22;
    this.cameraAngles = null;
    this._cameraInitialized = false;
    this._lastEngagementState = null;

    // Snapshot Store & Player Identity
    this.playerId = null;
    this.lastSnapshot = null;
    // Server-tick timeline interpolation (live play) and a second instance for 30Hz replay frames
    this._lastReplayInterpFrame = undefined;
    this.ws = null;
    this.reconnectTimer = null;

    // Replay Tracking State
    this._wasReplayActive = false;
    this._lastReplayPass = 0;
    this._lastReplayFrameIndex = -1;
    this._lastRenderReplayFrameIndex = -1;
    this._lastFrameTime = 0;

    // Adaptive quality: 30 FPS cap (0 = uncapped), carried render events, replay warm-up clock
    this._frameMinIntervalMs = 0;
    this._lastRenderedSnapshot = null;
    this._carryRenderEvents = [];
    this._qualityReplayStartAt = -Infinity;

    // Music System Initialization
    this.initMusic(options);

    // Bind UI & Network
    this.initElements();
    this.bindQualityControls();
    this.bindEvents();
    if (options.connectWebSocket !== false && typeof window !== 'undefined' && window.location) {
      this.connectWebSocket();
    }

    // Start 60FPS RAF Render Loop
    if (this.renderer?.resize) {
      this.renderer.resize();
    }
    this.applyQuality(this.quality.getSettings());
    if (typeof requestAnimationFrame === 'function') {
      this._rafId = requestAnimationFrame(this.renderLoop.bind(this));
    }
  }

  createAudioElement() {
    if (typeof Audio !== 'undefined') {
      try {
        return new Audio();
      } catch (e) {
        // Fall back to headless mock
      }
    }
    const self = this;
    const mockAudio = {
      src: '',
      volume: typeof self.musicVolume === 'number' ? self.musicVolume : DEFAULT_MUSIC_VOLUME,
      loop: false,
      preload: 'auto',
      paused: true,
      currentTime: 0,
      _listeners: {},
      addEventListener(type, fn) {
        if (!this._listeners[type]) this._listeners[type] = [];
        this._listeners[type].push(fn);
      },
      removeEventListener(type, fn) {
        if (!this._listeners[type]) return;
        this._listeners[type] = this._listeners[type].filter(f => f !== fn);
      },
      dispatchEvent(evt) {
        const type = typeof evt === 'string' ? evt : evt?.type;
        const list = this._listeners[type] || [];
        for (const fn of list) {
          try {
            fn.call(this, typeof evt === 'string' ? { type: evt, target: this } : evt);
          } catch (e) {}
        }
      },
      play() {
        this.paused = false;
        return Promise.resolve();
      },
      pause() {
        this.paused = true;
      },
    };
    return mockAudio;
  }

  initMusic(options = {}) {
    this.musicTracks = Array.isArray(options.musicTracks) && options.musicTracks.length > 0
      ? [...options.musicTracks]
      : [...SPECTATOR_MUSIC_TRACKS];
    this._musicRandom = typeof options.random === 'function' ? options.random : Math.random;
    this._recentTracks = [];
    this.currentTrackUrl = pickNextMusicTrack(this.musicTracks, this._recentTracks, this._musicRandom);
    this.currentTrackIndex = Math.max(0, this.musicTracks.indexOf(this.currentTrackUrl));
    if (this.currentTrackUrl) this._recentTracks.push(this.currentTrackUrl);
    this.musicVolume = typeof options.volume === 'number'
      ? Math.max(0, Math.min(1, Math.round(options.volume * 100) / 100))
      : DEFAULT_MUSIC_VOLUME;
    this.isMusicOwner = false;
    this._musicAutoplayBlocked = false;
    this._trackErrorCount = 0;

    this.audio = options.audio || this.createAudioElement();
    if (this.audio) {
      this.audio.preload = 'auto';
      this.audio.loop = false;
      this.audio.volume = this.musicVolume;
      if (this.currentTrackUrl) {
        this.audio.src = this.currentTrackUrl;
      }

      this._onAudioEnded = () => {
        this._trackErrorCount = 0;
        this.nextTrack();
      };
      this._onAudioError = () => {
        this._trackErrorCount++;
        if (this._trackErrorCount <= this.musicTracks.length) {
          this.nextTrack();
        }
      };

      if (typeof this.audio.addEventListener === 'function') {
        this.audio.addEventListener('ended', this._onAudioEnded);
        this.audio.addEventListener('error', this._onAudioError);
      }
    }

    // Dynamic fetch of playlist from /api/music when running in browser and options.musicTracks was not explicitly provided
    if (
      !options.musicTracks &&
      typeof fetch === 'function' &&
      typeof window !== 'undefined' &&
      window.location &&
      /^https?:/i.test(window.location.protocol)
    ) {
      fetch('/api/music')
        .then((res) => res.json())
        .then((data) => {
          if (data && Array.isArray(data.tracks) && data.tracks.length > 0) {
            this.musicTracks = [...data.tracks];
            // Keep the song that is already playing; later picks draw from the full server list.
            const idx = this.musicTracks.indexOf(this.currentTrackUrl);
            this.currentTrackIndex = idx >= 0 ? idx : 0;
            if (this.audio && !this.audio.src && this.musicTracks.length > 0) {
              this.nextTrack();
            }
          }
        })
        .catch(() => {
          // Keep existing synchronous defaults
        });
    }

    if (!SpectatorApp._activeMusicOwner || SpectatorApp._activeMusicOwner === this) {
      this.setMusicOwnership(true);
    } else {
      this.setMusicOwnership(false);
    }
  }

  tryPlayMusic() {
    if (!this.isMusicOwner || !this.audio || !this.musicTracks || this.musicTracks.length === 0) {
      return false;
    }
    try {
      this.audio.volume = this.musicVolume;
      if (!this.audio.src && (this.currentTrackUrl || this.musicTracks[this.currentTrackIndex])) {
        this.audio.src = this.currentTrackUrl || this.musicTracks[this.currentTrackIndex];
      }
      const res = this.audio.play();
      if (res && typeof res.then === 'function') {
        res.then(() => {
          this._musicAutoplayBlocked = false;
        }).catch(() => {
          this._musicAutoplayBlocked = true;
        });
      } else {
        this._musicAutoplayBlocked = false;
      }
      return true;
    } catch (e) {
      this._musicAutoplayBlocked = true;
      return false;
    }
  }

  stopMusic() {
    if (this.audio && typeof this.audio.pause === 'function') {
      try {
        this.audio.pause();
      } catch (e) {}
    }
  }

  nextTrack() {
    if (!this.musicTracks || this.musicTracks.length === 0) return;
    if (!Array.isArray(this._recentTracks)) this._recentTracks = [];
    const next = pickNextMusicTrack(this.musicTracks, this._recentTracks, this._musicRandom || Math.random);
    this.currentTrackUrl = next;
    this.currentTrackIndex = Math.max(0, this.musicTracks.indexOf(next));
    this._recentTracks.push(next);
    if (this._recentTracks.length > this.musicTracks.length) {
      this._recentTracks.splice(0, this._recentTracks.length - this.musicTracks.length);
    }
    if (this.audio) {
      this.audio.src = next;
    }
    if (this.isMusicOwner) {
      this.tryPlayMusic();
    }
  }

  setMusicOwnership(isOwner) {
    const nextOwner = Boolean(isOwner);
    if (nextOwner) {
      if (
        SpectatorApp._activeMusicOwner &&
        SpectatorApp._activeMusicOwner !== this &&
        SpectatorApp._activeMusicOwner.isMusicOwner &&
        !this.playerId
      ) {
        this.isMusicOwner = false;
        this.stopMusic();
        return false;
      }
      if (SpectatorApp._activeMusicOwner && SpectatorApp._activeMusicOwner !== this) {
        SpectatorApp._activeMusicOwner.isMusicOwner = false;
        SpectatorApp._activeMusicOwner.stopMusic();
      }
      SpectatorApp._activeMusicOwner = this;
      this.isMusicOwner = true;
      if (this.audio && this.audio.paused !== false) {
        this.tryPlayMusic();
      }
      return true;
    } else {
      this.isMusicOwner = false;
      if (SpectatorApp._activeMusicOwner === this) {
        SpectatorApp._activeMusicOwner = null;
      }
      this.stopMusic();
      return false;
    }
  }

  setMusicVolume(volume) {
    const val = Number.isFinite(Number(volume)) ? Number(volume) : DEFAULT_MUSIC_VOLUME;
    this.musicVolume = Math.max(0, Math.min(1, Math.round(val * 100) / 100));
    if (this.audio) {
      this.audio.volume = this.musicVolume;
    }
    return this.musicVolume;
  }

  adjustMusicVolume(delta) {
    return this.setMusicVolume((this.musicVolume ?? DEFAULT_MUSIC_VOLUME) + Number(delta || 0));
  }

  handleKeyDown(event) {
    if (!event) return;
    if (event.target?.tagName === 'SELECT') return;
    if (event.key === 'ArrowUp') {
      event.preventDefault?.();
      this.adjustMusicVolume(MUSIC_VOLUME_STEP);
      if (this.isMusicOwner && this.audio?.paused) {
        this.tryPlayMusic();
      }
    } else if (event.key === 'ArrowDown') {
      event.preventDefault?.();
      this.adjustMusicVolume(-MUSIC_VOLUME_STEP);
      if (this.isMusicOwner && this.audio?.paused) {
        this.tryPlayMusic();
      }
    } else if (this.isMusicOwner && (this._musicAutoplayBlocked || this.audio?.paused)) {
      this.tryPlayMusic();
    }
  }

  initElements() {
    this.elMatchStatus = typeof document !== 'undefined' ? document.getElementById('spectate-match-status') : null;
    this.btnStartDemo = typeof document !== 'undefined' ? document.getElementById('btn-spectate-start') : null;
    this.elKillCam = typeof document !== 'undefined' ? document.getElementById('spectate-kill-cam') : null;
    this.elReplayBanner = typeof document !== 'undefined' ? document.getElementById('spectate-replay-banner') : null;
    this.elKmBanner = typeof document !== 'undefined'
      ? (document.getElementById('km-hud-banner') || document.getElementById('spectate-km-banner'))
      : null;
    this.elKmWave = typeof document !== 'undefined' ? document.getElementById('km-hud-wave') : null;
    this.elKmTransport = typeof document !== 'undefined' ? document.getElementById('km-hud-transport') : null;
    this.elKmSurvivors = typeof document !== 'undefined' ? document.getElementById('km-hud-survivors') : null;
    this.elKmScore = typeof document !== 'undefined' ? document.getElementById('km-hud-score') : null;

    // Victor Overlay Elements
    this.elVictorOverlay = typeof document !== 'undefined' ? document.getElementById('spectate-victor-overlay') : null;
    this.elVictorBanner = typeof document !== 'undefined' ? document.getElementById('spectate-victor-banner') : null;
    this.elVictorTitle = typeof document !== 'undefined' ? document.getElementById('spectate-victor-title') : null;
    this.elVictorSubtitle = typeof document !== 'undefined' ? document.getElementById('spectate-victor-subtitle') : null;
  }

  bindEvents() {
    this._onResize = () => {
      this.renderer?.resize?.();
    };
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', this._onResize);
    }

    if (typeof ResizeObserver !== 'undefined' && this.canvas) {
      const targetEl = this.canvas.parentElement || this.canvas;
      if (targetEl) {
        const ro = new ResizeObserver(() => {
          this.renderer?.resize?.();
        });
        ro.observe(targetEl);
      }
    }
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => this.renderer?.resize?.());
    }

    if (this.btnStartDemo) {
      this.btnStartDemo.addEventListener('click', () => {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
        const state = this.lastSnapshot?.state;
        if (state === 'playing' || state === 'gameover' || state === 'game_over') {
          this.ws.send(JSON.stringify({ type: 'restart_match' }));
        } else {
          this.ws.send(JSON.stringify({ type: 'start_match' }));
        }
      });
    }

    this._onKeyDown = (e) => this.handleKeyDown(e);
    this._onUserGesture = () => {
      if (this.isMusicOwner && (this._musicAutoplayBlocked || this.audio?.paused)) {
        this.tryPlayMusic();
      }
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('keydown', this._onKeyDown);
      window.addEventListener('pointerdown', this._onUserGesture);
      window.addEventListener('click', this._onUserGesture);
    }

    if (this.options?.initPwa !== false && !this.pwa) {
      this.pwa = initPwa();
    }
  }

  destroy() {
    this.setMusicOwnership(false);
    if (this._engagementBoxes) {
      this._engagementBoxes.clear();
    }
    if (this.pwa) {
      this.pwa.destroy();
      this.pwa = null;
    }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      if (this._onKeyDown) window.removeEventListener('keydown', this._onKeyDown);
      if (this._onUserGesture) {
        window.removeEventListener('pointerdown', this._onUserGesture);
        window.removeEventListener('click', this._onUserGesture);
      }
      if (this._onResize) window.removeEventListener('resize', this._onResize);
    }
    if (this.audio && typeof this.audio.removeEventListener === 'function') {
      if (this._onAudioEnded) this.audio.removeEventListener('ended', this._onAudioEnded);
      if (this._onAudioError) this.audio.removeEventListener('error', this._onAudioError);
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.onclose = null;
        this.ws.onerror = null;
        this.ws.close();
      } catch (e) {}
      this.ws = null;
    }
    if (this._rafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }

  getSnapshotDecoder() {
    if (!this.snapshotDecoder) this.snapshotDecoder = new SnapshotDeltaDecoder();
    return this.snapshotDecoder;
  }

  /** Ask the server for a full snapshot (rate-limited to once per 500 ms). */
  requestSnapshotResync() {
    const now = Date.now();
    if (now - (this._lastResyncAt || 0) < 500) return;
    this._lastResyncAt = now;
    try {
      if (this.ws && this.ws.readyState === 1) {
        this.ws.send(JSON.stringify({ type: 'snapshot_resync' }));
      }
    } catch (e) {}
  }

  connectWebSocket() {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/?role=spectator`;

    if (!this.snapshotDecoder) this.snapshotDecoder = new SnapshotDeltaDecoder();
    this.snapshotDecoder.reset();
    this.interpolator.reset();
    this.replayInterpolator.reset();
    this._lastReplayInterpFrame = undefined;
    this.ws = new WebSocket(wsUrl);

    this.ws.onopen = () => {
      if (this.elMatchStatus) {
        const label = this.elMatchStatus.querySelector('.status-label');
        if (label) label.textContent = 'STANDBY / CONNECTED';
      }
      try {
        this.ws.send(JSON.stringify({ type: 'register_spectator' }));
      } catch (e) {}
    };

    this.ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'welcome') {
          this.playerId = msg.playerId || null;
          if (msg.musicOwnerId !== undefined && this.playerId) {
            this.setMusicOwnership(msg.musicOwnerId === this.playerId);
          }
          if (msg.manifest && !msg.snapshot) {
            this.getSnapshotDecoder().acceptManifest(msg.manifest);
          }
          if (msg.snapshot) {
            this.getSnapshotDecoder().acceptWelcome(msg.snapshot, msg.manifest);
            this.handleSnapshot(msg.snapshot);
          }
        } else if (msg.type === 'match_init') {
          if (msg.manifest) {
            this.getSnapshotDecoder().acceptManifest(msg.manifest);
          }
        } else if (msg.type === 'music_status') {
          const isOwner = Boolean(msg.isMusicOwner ?? (this.playerId && msg.musicOwnerId === this.playerId));
          this.setMusicOwnership(isOwner);
        } else if (msg.type === 'snapshot') {
          const payload = msg.snapshot || msg.data;
          const full = this.getSnapshotDecoder().apply(msg.snapshot ? msg : { ...msg, snapshot: payload });
          if (full) {
            this.handleSnapshot(full);
          } else {
            this.requestSnapshotResync();
          }
        }
      } catch (err) {
        // Ignore unparseable socket messages
      }
    };

    this.ws.onclose = () => {
      if (this.elMatchStatus) {
        const label = this.elMatchStatus.querySelector('.status-label');
        if (label) label.textContent = 'DISCONNECTED (RETRYING)';
      }
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = setTimeout(() => this.connectWebSocket(), 2000);
    };

    this.ws.onerror = () => {
      this.ws?.close();
    };
  }

  /** Live-play interpolator (lazily created so prototype-only test instances work). */
  get interpolator() {
    if (!this._interpolator) this._interpolator = new SnapshotInterpolator();
    return this._interpolator;
  }

  /** Replay-frame interpolator (interpolates even though state is not 'playing'). */
  get replayInterpolator() {
    if (!this._replayInterpolator) this._replayInterpolator = new SnapshotInterpolator({ requirePlaying: false });
    return this._replayInterpolator;
  }

  /** Per-device storage for spectator quality prefs (null when unavailable). */
  get qualityStorage() {
    if (this._qualityStorage === undefined) this._qualityStorage = getDefaultQualityStorage();
    return this._qualityStorage;
  }

  /** Adaptive quality controller (lazily created so prototype-only test instances work). PiPs do not apply on /spectate. */
  get quality() {
    if (!this._quality) {
      const search = typeof window !== 'undefined' && window.location ? window.location.search : '';
      this._quality = new QualityController({
        isTablet: detectTabletDevice(),
        prefs: loadQualityPrefs(this.qualityStorage, SPECTATE_QUALITY_PREFS_KEY),
        urlOverride: parseQualityUrlOverride(search),
      });
    }
    return this._quality;
  }

  /** Lazy so prototype-only test instances work. */
  get frameCapGate() {
    if (!this._frameCapGate) this._frameCapGate = new FrameCapGate();
    return this._frameCapGate;
  }

  /** Lazy engagement tracker so prototype-only test instances work. */
  get engagementTracker() {
    if (!this._engagementTracker) this._engagementTracker = new SpectatorEngagementTracker();
    return this._engagementTracker;
  }

  /** Lazy camera director so prototype-only test instances work. */
  get cameraDirector() {
    if (!this._cameraDirector) this._cameraDirector = new SpectatorCameraDirector();
    return this._cameraDirector;
  }

  /** Lazy engagement boxes manager so prototype-only test instances work. */
  get engagementBoxes() {
    if (!this._engagementBoxes) this._engagementBoxes = new SpectatorEngagementBoxes();
    return this._engagementBoxes;
  }

  /** Push resolved tier settings into the renderer and the frame gate. */
  applyQuality(settings) {
    if (!settings) return;
    this._frameMinIntervalMs = frameCapMinIntervalMs(settings.frameCap);
    this._frameCapFps = settings.frameCap || 0;
    this.renderer?.applyQualitySettings?.({
      pixelRatio: settings.pixelRatio,
      fxScale: settings.fxScale,
      backdropEnabled: settings.backdropEnabled,
      tier: settings.tier,
    });
  }

  /** Graphics and frame-rate selects in #spectate-hud-corner (dimmed unless hovered or focused). */
  bindQualityControls() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const gfx = document.getElementById('spectate-quality-graphics-select');
    const fps = document.getElementById('spectate-quality-fps-select');
    const prefs = this.quality.prefs;
    if (gfx) gfx.value = prefs.graphics;
    if (fps) fps.value = prefs.frameRate;
    const makeChange = (key, el) => (e) => {
      const partial = { [key]: el.value };
      const res = this.quality.setPrefs(partial);
      saveQualityPrefs(this.qualityStorage, this.quality.prefs, SPECTATE_QUALITY_PREFS_KEY);
      this.applyQuality(res.settings);
      e?.target?.blur?.();
    };
    if (gfx) gfx.addEventListener?.('change', makeChange('graphics', gfx));
    if (fps) fps.addEventListener?.('change', makeChange('frameRate', fps));
  }

  /**
   * Retrieves active snapshot for rendering, non-destructively merging replayFrame
   * when an instant replay is active.
   *
   * @returns {object|null}
   */
  getActiveRenderSnapshot(nowMs) {
    if (!this.lastSnapshot) return null;
    const now = nowMs !== undefined
      ? nowMs
      : (typeof performance !== 'undefined' ? performance.now() : Date.now());
    if (!this.lastSnapshot.replayActive || !this.lastSnapshot.replayFrame) {
      return this.interpolator.apply(this.lastSnapshot, now);
    }

    const base = this.lastSnapshot;
    const rf = base.replayFrame;

    const sector = applyReplayFrameToSector(base.sector, rf, { stickyDestroyed: false });

    const merged = {
      ...base,
      ships: rf.ships !== undefined ? rf.ships : base.ships,
      projectiles: rf.projectiles !== undefined ? rf.projectiles : base.projectiles,
      tick: rf.tick !== undefined ? rf.tick : base.tick,
      slowMoActive: rf.slowMoActive !== undefined ? rf.slowMoActive : base.slowMoActive,
      events: rf.events !== undefined ? rf.events : (base.events || []),
      sector,
    };
    // Interpolate between 30Hz replay frames (timeline: 2 server ticks per frame); push once per frame.
    const replayPass = Math.max(1, Math.round(Number(base.replayPass) || 1));
    const frameKey = rf.frameIndex !== undefined ? rf.frameIndex : rf.tick;
    const passFrameKey = `${replayPass}:${frameKey}`;
    if (passFrameKey !== this._lastReplayInterpFrame) {
      this._lastReplayInterpFrame = passFrameKey;
      const replayTick = rf.frameIndex !== undefined ? rf.frameIndex * 2 : rf.tick;
      this.replayInterpolator.push(merged, replayTick, now);
    }
    return this.replayInterpolator.apply(merged, now);
  }

  /** Merge sector.asteroidMotion into a copy of the snapshot (snapshots are read-only); same object when none. */
  withLiveAsteroidMotion(snapshot) {
    if (!snapshot?.sector) return snapshot;
    // During replay the replay frame supplies asteroid motion; the live overlay would be wrong for past frames.
    if (snapshot.replayActive && snapshot.replayFrame) return snapshot;
    const sector = applyAsteroidMotion(snapshot.sector);
    return sector === snapshot.sector ? snapshot : { ...snapshot, sector };
  }

  handleSnapshot(snapshot) {
    if (!snapshot) return;
    snapshot = this.withLiveAsteroidMotion(snapshot);
    const prevSnapshot = this.lastSnapshot;
    if (this._frameMinIntervalMs > 0) this._collectCarryEvents(prevSnapshot);

    const isReplay = Boolean(snapshot.replayActive);
    const replayPass = isReplay ? Math.max(1, Math.round(Number(snapshot.replayPass) || 1)) : 0;
    const passChanged = isReplay && this._wasReplayActive && replayPass !== this._lastReplayPass;
    const enterOrSwitchReplay = (isReplay && !this._wasReplayActive) || passChanged;
    const exitReplay = !isReplay && this._wasReplayActive;

    const prevTick = prevSnapshot && !prevSnapshot.replayActive && Number.isFinite(prevSnapshot.tick)
      ? prevSnapshot.tick
      : null;
    const nextTick = !isReplay && Number.isFinite(snapshot.tick)
      ? snapshot.tick
      : null;
    const tickJumpedBack = prevTick !== null && nextTick !== null && nextTick < prevTick;
    const isLobbyReset = snapshot.state === 'lobby' && (!prevSnapshot || prevSnapshot.state !== 'lobby' || tickJumpedBack);
    const shouldResetSpectatorSystems = isLobbyReset || tickJumpedBack || enterOrSwitchReplay || exitReplay;

    if (
      !shouldResetSpectatorSystems &&
      !(this._frameMinIntervalMs > 0) &&
      !isReplay &&
      prevSnapshot &&
      !prevSnapshot.replayActive &&
      prevSnapshot !== this._lastRenderedSnapshot &&
      Array.isArray(prevSnapshot.events) &&
      prevSnapshot.events.length > 0
    ) {
      const prevNowSec = Number.isFinite(prevSnapshot.tick)
        ? prevSnapshot.tick / 60
        : ((typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000);
      this.engagementTracker.update(prevSnapshot, prevNowSec);
    }

    this.lastSnapshot = snapshot;
    this.interpolator.push(snapshot, undefined, typeof performance !== 'undefined' ? performance.now() : Date.now());

    if (snapshot.musicOwnerId !== undefined && this.playerId) {
      this.setMusicOwnership(snapshot.musicOwnerId === this.playerId);
    }

    if (shouldResetSpectatorSystems) {
      this.engagementTracker.reset();
      this.cameraDirector.reset();
      this.engagementBoxes.clear();
      this._lastEngagementState = null;
      this.cameraAngles = null;
      this._cameraInitialized = false;
    }

    if (enterOrSwitchReplay) {
      this._qualityReplayStartAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
      this.renderer?.clearEffects3D?.();
      if (passChanged) {
        this.renderer?.resetBsgReplayCamera?.();
      }
      this._lastReplayFrameIndex = -1;
      this._lastRenderReplayFrameIndex = -1;
      if (Array.isArray(this._carryRenderEvents)) {
        this._carryRenderEvents = [];
      }
      this.interpolator.reset();
      this.replayInterpolator.reset();
      this._lastReplayInterpFrame = undefined;
    } else if (exitReplay) {
      this.renderer?.resetBsgReplayCamera?.();
      this._lastReplayFrameIndex = -1;
      this._lastRenderReplayFrameIndex = -1;
      if (Array.isArray(this._carryRenderEvents)) {
        this._carryRenderEvents = [];
      }
      this.interpolator.reset();
      this.replayInterpolator.reset();
      this._lastReplayInterpFrame = undefined;
    }
    if (isReplay && snapshot.replayFrame && snapshot.replayFrame.frameIndex !== undefined) {
      this._lastReplayFrameIndex = snapshot.replayFrame.frameIndex;
    }
    this._wasReplayActive = isReplay;
    this._lastReplayPass = replayPass;

    // Update Top Match Status & Controls
    this.updateMatchStatus(snapshot);

    // Update Victor Overlay
    this.updateVictorOverlay(snapshot);

    // Update Kill-Cam Banner
    this.updateBanners(snapshot);
  }

  updateMatchStatus(snapshot) {
    if (!this.elMatchStatus) return;
    const label = this.elMatchStatus.querySelector('.status-label');

    if (snapshot.replayActive) {
      if (label) label.textContent = formatReplayBannerLabel(snapshot);
      if (this.btnStartDemo) {
        this.btnStartDemo.classList.add('hidden');
      }
      return;
    }

    if (snapshot.state === 'playing') {
      if (label) label.textContent = 'ENGAGED / COMBAT ACTIVE';
      if (this.btnStartDemo) {
        this.btnStartDemo.textContent = 'RESTART COMBAT MATCH';
        if (snapshot.winner) {
          this.btnStartDemo.classList.remove('hidden');
        } else {
          this.btnStartDemo.classList.add('hidden');
        }
      }
    } else if (snapshot.state === 'gameover' || snapshot.state === 'game_over') {
      if (snapshot.kobayashiMaru) {
        if (label) {
          label.textContent = `${snapshot.kobayashiMaru.rating || 'SIMULATION CONCLUDED'} — ${snapshot.kobayashiMaru.score?.total ?? 0} PTS`;
        }
      } else {
        const winnerInfo = resolveWinnerDisplay(snapshot);
        if (label) {
          label.textContent = winnerInfo.isTie ? 'MATCH CONCLUDED — TIE' : `VICTORY — ${winnerInfo.winnerName}`;
        }
      }
      if (this.btnStartDemo) {
        this.btnStartDemo.textContent = 'START NEW MATCH';
        this.btnStartDemo.classList.remove('hidden');
      }
    } else {
      if (label) label.textContent = 'LOBBY / DRY-DOCK OUTFITTING';
      if (this.btnStartDemo) {
        this.btnStartDemo.textContent = 'START / DEMO AI MATCH';
        this.btnStartDemo.classList.remove('hidden');
      }
    }
  }

  updateVictorOverlay(snapshot) {
    if (!this.elVictorOverlay) return;

    const hasWinner = Boolean(snapshot.winner) || Boolean(snapshot.kobayashiMaru);
    const isGameOver = snapshot.state === 'gameover' || snapshot.state === 'game_over';
    const showOverlay = !snapshot.replayActive && hasWinner && isGameOver;

    if (showOverlay) {
      this.elVictorOverlay.classList.remove('hidden');
      if (snapshot.kobayashiMaru) {
        const km = snapshot.kobayashiMaru;
        const tr = snapshot.sector?.kmTransport;
        const rescued = km.survivorsRescued ?? 0;
        const isVictorious = rescued > 0 && km.outcome === 'withdrew';
        if (this.elVictorTitle) {
          this.elVictorTitle.textContent = km.rating || 'SIMULATION CONCLUDED';
        }
        if (this.elVictorSubtitle) {
          this.elVictorSubtitle.textContent = `SCORE ${km.score?.total ?? 0} — RESCUED ${rescued}/${tr?.survivorsTotal ?? 600} (${km.score?.survivors ?? 0} PTS) · SURVIVAL ${km.score?.time ?? 0} · KILLS ${km.score?.kills ?? 0}`;
        }
        if (this.elVictorBanner) {
          this.elVictorBanner.classList.toggle('victor-alpha', isVictorious);
          this.elVictorBanner.classList.toggle('victor-omega', !isVictorious);
          if (this._lastCustomVictorClass) {
            this.elVictorBanner.classList.toggle(this._lastCustomVictorClass, false);
            this._lastCustomVictorClass = null;
          }
        }
        return;
      }

      const winnerInfo = resolveWinnerDisplay(snapshot);
      if (this.elVictorTitle) {
        this.elVictorTitle.textContent = winnerInfo.isTie ? 'TIE' : `VICTOR: ${winnerInfo.winnerName}`;
      }
      if (this.elVictorSubtitle) {
        this.elVictorSubtitle.textContent = winnerInfo.subtitle;
      }
      if (this.elVictorBanner) {
        const banner = winnerInfo.isTie ? '' : (winnerInfo.banner || '');
        this.elVictorBanner.classList.toggle('victor-alpha', banner === 'victor-alpha');
        this.elVictorBanner.classList.toggle('victor-omega', banner === 'victor-omega');
        if (this._lastCustomVictorClass && this._lastCustomVictorClass !== banner) {
          this.elVictorBanner.classList.toggle(this._lastCustomVictorClass, false);
          this._lastCustomVictorClass = null;
        }
        if (banner && banner !== 'victor-alpha' && banner !== 'victor-omega') {
          this.elVictorBanner.classList.toggle(banner, true);
          this._lastCustomVictorClass = banner;
        }
      }
    } else {
      this.elVictorOverlay.classList.add('hidden');
    }
  }

  updateBanners(snapshot) {
    if (this.elKillCam) {
      this.elKillCam.classList.toggle('hidden', !snapshot.slowMoActive);
    }
    if (this.elReplayBanner) {
      this.elReplayBanner.classList.toggle('hidden', !snapshot.replayActive);
      this.elReplayBanner.textContent = formatReplayBannerLabel(snapshot);
    }
    this.updateKobayashiBanner(snapshot);
  }

  updateKobayashiBanner(snapshot) {
    const doc = typeof document !== 'undefined' ? document : null;
    const banner = this.elKmBanner || doc?.getElementById?.('km-hud-banner') || doc?.getElementById?.('spectate-km-banner') || null;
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

    const waveEl = this.elKmWave || doc?.getElementById?.('km-hud-wave') || null;
    const transportEl = this.elKmTransport || doc?.getElementById?.('km-hud-transport') || null;
    const survivorsEl = this.elKmSurvivors || doc?.getElementById?.('km-hud-survivors') || null;
    const scoreEl = this.elKmScore || doc?.getElementById?.('km-hud-score') || null;

    const waveNum = Number(km.wave) || 0;
    const nextSec = Math.max(0, Math.ceil(Number(km.nextWaveInSec) || 0));
    const waveText = waveNum <= 0
      ? `NEXT WAVE ${nextSec}S`
      : ((km.hostilesAlive ?? 0) === 0 && nextSec > 0 ? `WAVE ${waveNum} · NEXT ${nextSec}S` : `WAVE ${waveNum}`);

    let transportText = 'LOST';
    if (tr && !tr.destroyed) {
      const hullPct = Math.round(((tr.hullHp ?? 0) / (tr.maxHullHp || 1)) * 100);
      const shdPct = Math.round(((tr.shieldHp ?? 0) / (tr.maxShieldHp || 1)) * 100);
      transportText = `HULL ${hullPct}% · SHD ${shdPct}%`;
    }

    const aboardOnTransport = tr?.survivorsAboard ?? 0;
    const aboardOnFleet = Array.isArray(km.heroes)
      ? km.heroes.reduce((sum, h) => sum + (h?.aboard || 0), 0)
      : 0;
    const rescued = km.survivorsRescued ?? 0;
    const survivorsText = `${aboardOnTransport} ABOARD / ${aboardOnFleet} ON SHIPS / ${rescued} RESCUED`;
    const scoreText = `${km.score?.total || 0} PTS`;

    if (waveEl) waveEl.textContent = waveText;
    if (transportEl) transportEl.textContent = transportText;
    if (survivorsEl) survivorsEl.textContent = survivorsText;
    if (scoreEl) scoreEl.textContent = scoreText;
    if (!waveEl && !transportEl && !survivorsEl && !scoreEl) {
      banner.textContent = `${waveText} · TRANSPORT ${transportText} · ${survivorsText} · ${scoreText}`;
    }
  }

  // ==========================================================================
  // SMART BROADCAST CAMERA (ENGAGEMENT FRAMING, ORBIT & KILL-CAM ZOOM)
  // ==========================================================================

  updateCamera(snapshot, dt = 0) {
    if (this.canvas && this.renderer && this.canvas.clientWidth > 0 && this.canvas.clientHeight > 0 &&
        (this.canvas.clientWidth !== this.renderer.width || this.canvas.clientHeight !== this.renderer.height)) {
      this.renderer.resize?.();
    }

    const snap = snapshot || this.getActiveRenderSnapshot();
    if (!snap || !snap.ships) return;

    const nowSec = Number.isFinite(snap.tick)
      ? snap.tick / 60
      : ((typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000);
    const engagementState = this.engagementTracker.update(snap, nowSec);
    this._lastEngagementState = engagementState;

    const width = this.canvas?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 0) || this.renderer?.width || 1280;
    const height = this.canvas?.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 0) || this.renderer?.height || 720;
    const viewport = { width, height };

    const safeDt = Number.isFinite(dt) ? dt : 0;
    const cam = this.cameraDirector.update(snap, engagementState, viewport, safeDt);

    this.cameraPos = cam.cameraPos;
    this.targetCameraPos = { ...cam.cameraPos };
    this.zoom = cam.zoom;
    this.targetZoom = cam.zoom;
    this.cameraAngles = cam.cameraAngles;
    this._cameraInitialized = true;
  }

  // ==========================================================================
  // 60FPS ANIMATION LOOP
  // ==========================================================================

  /** Keep events from snapshots that were replaced before any render (only while a frame cap is active). */
  _collectCarryEvents(prev) {
    if (!prev || prev === this._lastRenderedSnapshot) return;
    let events = null;
    if (prev.replayActive && prev.replayFrame) {
      const rf = prev.replayFrame;
      const fi = rf.frameIndex !== undefined ? rf.frameIndex : (rf.tick !== undefined ? rf.tick : 0);
      const passFi = `${prev.replayPass || 1}:${fi}`;
      if (passFi !== this._lastRenderReplayFrameIndex) events = rf.events;
    } else {
      events = prev.events;
    }
    if (!Array.isArray(events) || events.length === 0) return;
    const carry = this._carryRenderEvents || [];
    carry.push(...events);
    if (carry.length > 256) carry.splice(0, carry.length - 256);
    this._carryRenderEvents = carry;
  }

  /** Feeds rendered-frame timing to the quality controller; pauses it while the sample would be unreliable. */
  _sampleQuality(now, intervalMs, workMs, rendered) {
    if (!this.renderer?.webglRenderer) return;
    const hidden = typeof document !== 'undefined' && document.hidden === true;
    const inReplayWarmup = now - this._qualityReplayStartAt < 1000;
    if (!rendered || hidden || inReplayWarmup) {
      this.quality.pause();
      return;
    }
    this.quality.setVsyncMs(this.frameCapGate.vsyncMs);
    const result = this.quality.sample(intervalMs, workMs);
    if (result.changed || result.settings.displayCap30 !== this._lastDisplayCap30) {
      this._lastDisplayCap30 = result.settings.displayCap30;
      this.applyQuality(result.settings);
    }
  }

  renderLoop() {
    try {
      this._renderLoopFrame();
    } catch (err) {
      // A frame error must not kill the rAF loop (permanent black broadcast). The frame body
      // only schedules the next frame at its end, so reschedule here when it threw.
      const msg = String(err && err.stack || err);
      if (msg !== this._lastLoopError) {
        this._lastLoopError = msg;
        console.error('[spectator render loop] frame error (loop continues):', err);
      }
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(this.renderLoop.bind(this));
      }
    }
  }

  _renderLoopFrame() {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const gate = this.frameCapGate;
    gate.noteFrame(now);
    const capFps = (this._frameMinIntervalMs || 0) > 0 ? (this._frameCapFps || 30) : 0;
    if (capFps > 0 && this._lastFrameTime && !gate.shouldRender(now, this._lastFrameTime, capFps)) {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(this.renderLoop.bind(this));
      }
      return;
    }
    const prevFrameTime = this._lastFrameTime;
    const dt = this._lastFrameTime ? Math.max(0.001, Math.min(0.1, (now - this._lastFrameTime) / 1000)) : (1 / 60);
    const intervalMs = prevFrameTime ? now - prevFrameTime : 0;
    this._lastFrameTime = now;
    const workStart = typeof performance !== 'undefined' ? performance.now() : Date.now();

    const activeSnapshot = this.getActiveRenderSnapshot(now);

    // Render Main World Viewport via SpaceRenderer
    if (activeSnapshot) {
      let renderSnapshot = activeSnapshot;
      if (this.lastSnapshot?.replayActive && this.lastSnapshot?.replayFrame) {
        const rf = this.lastSnapshot.replayFrame;
        const frameIndex = rf.frameIndex !== undefined ? rf.frameIndex : (rf.tick !== undefined ? rf.tick : 0);
        const passFrameKey = `${this.lastSnapshot.replayPass || 1}:${frameIndex}`;
        if (passFrameKey === this._lastRenderReplayFrameIndex) {
          renderSnapshot = { ...activeSnapshot, events: [] };
        } else {
          this._lastRenderReplayFrameIndex = passFrameKey;
          renderSnapshot = { ...activeSnapshot, events: rf.events || [] };
        }
      }
      if (this._carryRenderEvents && this._carryRenderEvents.length > 0) {
        renderSnapshot = { ...renderSnapshot, events: this._carryRenderEvents.concat(renderSnapshot.events || []) };
        this._carryRenderEvents = [];
      }
      this._lastRenderedSnapshot = this.lastSnapshot;

      this.updateCamera(renderSnapshot, dt);

      const isReplay = Boolean(this.lastSnapshot?.replayActive);

      this.renderer.render(renderSnapshot, {
        cameraPos: this.cameraPos,
        zoom: this.zoom,
        cameraAngles: this.cameraAngles ?? null,
        cameraMode: isReplay ? 'bsg_replay' : 'spectator',
        dt,
        showLeadReticle: false,
      });

      const rect = this.canvas?.getBoundingClientRect?.();
      const vpW = (rect && rect.width > 0 ? rect.width : 0) || this.canvas?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 0) || this.renderer?.width || 1280;
      const vpH = (rect && rect.height > 0 ? rect.height : 0) || this.canvas?.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 0) || this.renderer?.height || 720;
      const viewportRect = {
        left: rect && Number.isFinite(rect.left) ? rect.left : 0,
        top: rect && Number.isFinite(rect.top) ? rect.top : 0,
        width: vpW,
        height: vpH,
      };
      this.engagementBoxes.update(renderSnapshot, this._lastEngagementState ?? null, this.renderer, viewportRect, now);
    } else {
      this.updateCamera(activeSnapshot, dt);
    }

    if (this.renderer?.webglRenderer) {
      const workMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - workStart;
      this._sampleQuality(now, intervalMs, workMs, Boolean(activeSnapshot));
    }

    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(this.renderLoop.bind(this));
    }
  }
}

export { SpectatorApp };

// Instantiate on Page Load
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const initSpectator = () => {
    if (!window.spectatorApp && document.getElementById('space-canvas')) {
      window.spectatorApp = new SpectatorApp();
    }
  };
  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', initSpectator);
  } else {
    initSpectator();
  }
}
