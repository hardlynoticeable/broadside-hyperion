// Adaptive render quality: pure decision logic (no DOM or three access at import time).
// Shared by the bridge client (main.js) and the spectator (spectator.js).
//
// Ambiguity decisions (chosen to avoid tier flip-flopping):
// - A fresh controller has no dwell/up-attempt history (lastChangeAt = lastUpAttemptAt = -Infinity), so the
//   first step down needs only 2 slow windows, not an extra 6 s of dwell.
// - A window classified as a display cap (stable ~33 ms, little JS work, uncapped tier) is neither slow nor
//   headroom: it resets the slow streak and the headroom accumulator.
// - A slow streak that reaches 2 while the dwell time has not passed is kept, and the step happens on the
//   next slow window once the dwell has passed (a good window still resets the streak).
// - displayCap30 is only cleared by an uncapped window with mean < displayCapClearMs; it is left alone on
//   capped tiers (their intervals say nothing about the display).
// - A manual URL override is session-only and sticky until the user changes the graphics preference.
// - resolveQualitySettings accepts displayCap30 for callers but does not alter frameCap with it (rendering
//   at 30 on a 30 Hz display saves nothing).

export const QUALITY_TIER_ORDER = ['minimal', 'low', 'medium', 'high'];

export const QUALITY_TIERS = {
  high: { pixelRatio: 1.5, frameCap: 0, fxScale: 1.0, pips: true, backdrop: true },
  medium: { pixelRatio: 1.0, frameCap: 0, fxScale: 0.75, pips: true, backdrop: true },
  low: { pixelRatio: 0.75, frameCap: 30, fxScale: 0.5, pips: false, backdrop: true },
  minimal: { pixelRatio: 0.6, frameCap: 30, fxScale: 0.25, pips: false, backdrop: false },
};

export const QUALITY_CONFIG = {
  windowMs: 2000, minWindowFrames: 20, minIntervalMs: 2, maxIntervalMs: 100,
  settleMs: 1000, dwellMs: 6000, slowWindowsToStepDown: 2,
  slowUncappedMs: 22, slowCappedMs: 40,
  displayCapMeanMin: 30, displayCapMeanMax: 36.5, displayCapStdMax: 3, displayCapWorkMax: 10, displayCapClearMs: 25,
  upHeadroomMs: 20000, upUncappedIntervalMs: 18, upUncappedWorkMs: 5, upCappedIntervalMs: 35, upCappedWorkMs: 7,
  upAttemptSpacingMs: 60000, probationMs: 15000,
  desktopStartTier: 'high', desktopCeiling: 'high', tabletStartTier: 'medium', tabletCeiling: 'medium',
};

export const FRAME_CAP_TOLERANCE_MS = 4;
export const QUALITY_PREFS_KEY = 'broadside_quality_v1';
export const SPECTATE_QUALITY_PREFS_KEY = 'broadside_quality_spectate_v1';
export const DEFAULT_QUALITY_PREFS = { graphics: 'auto', frameRate: 'auto', pips: 'auto' };

const GRAPHICS_VALUES = ['auto', 'high', 'medium', 'low', 'minimal'];
const FRAME_RATE_VALUES = ['auto', 'unlimited', '30'];
const PIPS_VALUES = ['auto', 'on', 'off'];

export function detectTabletDevice({ nav = globalThis.navigator, matchMedia = globalThis.window?.matchMedia } = {}) {
  try {
    if (!nav) return false;
    const hasTouch = Number(nav.maxTouchPoints) > 1;
    if (!hasTouch) return false;
    const mm = (q) => {
      try {
        if (typeof matchMedia !== 'function') return false;
        const res = matchMedia.call(globalThis.window, q);
        return Boolean(res && res.matches);
      } catch {
        return false;
      }
    };
    const ua = String(nav.userAgent || '');
    const coarseOnly = mm('(pointer: coarse)') && !mm('(any-pointer: fine)');
    const iPadOS = /iPad/.test(ua) || (/Macintosh/.test(ua) && hasTouch);
    const androidTablet = /Android/.test(ua) && !/Mobile/.test(ua);
    return Boolean(hasTouch && (coarseOnly || iPadOS || androidTablet));
  } catch {
    return false;
  }
}

export function normalizeQualityPrefs(raw) {
  const out = { ...DEFAULT_QUALITY_PREFS };
  if (!raw || typeof raw !== 'object') return out;
  if (GRAPHICS_VALUES.includes(raw.graphics)) out.graphics = raw.graphics;
  const fr = raw.frameRate === 30 ? '30' : raw.frameRate;
  if (FRAME_RATE_VALUES.includes(fr)) out.frameRate = fr;
  if (PIPS_VALUES.includes(raw.pips)) out.pips = raw.pips;
  return out;
}

export function getDefaultQualityStorage() {
  try {
    return globalThis.window?.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadQualityPrefs(storage, key = QUALITY_PREFS_KEY) {
  try {
    if (!storage || typeof storage.getItem !== 'function') return { ...DEFAULT_QUALITY_PREFS };
    const text = storage.getItem(key);
    if (!text) return { ...DEFAULT_QUALITY_PREFS };
    return normalizeQualityPrefs(JSON.parse(text));
  } catch {
    return { ...DEFAULT_QUALITY_PREFS };
  }
}

export function saveQualityPrefs(storage, prefs, key = QUALITY_PREFS_KEY) {
  try {
    if (!storage || typeof storage.setItem !== 'function') return false;
    storage.setItem(key, JSON.stringify(normalizeQualityPrefs(prefs)));
    return true;
  } catch {
    return false;
  }
}

export function parseQualityUrlOverride(search) {
  try {
    const m = /[?&]quality=([^&#]*)/.exec(String(search || ''));
    if (!m) return null;
    const v = decodeURIComponent(m[1]).toLowerCase();
    return GRAPHICS_VALUES.includes(v) ? v : null;
  } catch {
    return null;
  }
}

export function frameCapMinIntervalMs(fps) {
  return fps > 0 ? 1000 / fps - FRAME_CAP_TOLERANCE_MS : 0;
}

export function shouldRenderFrame(nowMs, lastMs, minIntervalMs) {
  if (!(minIntervalMs > 0)) return true;
  if (!Number.isFinite(lastMs) || !Number.isFinite(nowMs)) return true;
  const delta = nowMs - lastMs;
  if (delta < 0) return true;
  return delta >= minIntervalMs;
}

const VSYNC_RING_SIZE = 16;
const VSYNC_MIN_SAMPLES = 5;
const VSYNC_MAX_DELTA_MS = 100;
const CAP_EPS = 1e-6;

// Interval a capped loop settles on: the smallest whole number of vsyncs that is not clearly below 1000 / fps.
export function expectedCappedIntervalMs(fps, vsyncMs) {
  if (!(fps > 0)) return 0;
  const target = 1000 / fps;
  if (!(vsyncMs > 0)) return target;
  const k = Math.max(1, Math.ceil((target - 0.5 * vsyncMs) / vsyncMs - CAP_EPS));
  return k * vsyncMs;
}

// Pure frame-cap gate. noteFrame() sees every rAF callback (rendered or skipped) so it can estimate the display's
// vsync interval; shouldRender() then rounds the cap to whole vsyncs (tolerance half a vsync, else 4 ms fallback).
export class FrameCapGate {
  constructor() {
    this._deltas = [];
    this._last = null;
  }

  noteFrame(nowMs) {
    if (!Number.isFinite(nowMs)) return;
    if (this._last !== null) {
      const d = nowMs - this._last;
      if (d > 0 && d <= VSYNC_MAX_DELTA_MS) {
        this._deltas.push(d);
        if (this._deltas.length > VSYNC_RING_SIZE) this._deltas.shift();
      }
    }
    this._last = nowMs;
  }

  get vsyncMs() {
    const n = this._deltas.length;
    if (n < VSYNC_MIN_SAMPLES) return null;
    const sorted = this._deltas.slice().sort((a, b) => a - b);
    return n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  }

  shouldRender(nowMs, lastRenderMs, fps) {
    if (!(fps > 0)) return true;
    if (!Number.isFinite(lastRenderMs) || !Number.isFinite(nowMs)) return true;
    const delta = nowMs - lastRenderMs;
    if (delta < 0) return true;
    const v = this.vsyncMs;
    const tol = v ? 0.5 * v : FRAME_CAP_TOLERANCE_MS;
    return delta >= 1000 / fps - tol - CAP_EPS;
  }
}

export function resolveQualitySettings({ tier, prefs, isTablet = false, displayCap30 = false } = {}) { // eslint-disable-line no-unused-vars
  const t = QUALITY_TIERS[tier] ? tier : 'high';
  const def = QUALITY_TIERS[t];
  const p = normalizeQualityPrefs(prefs);
  let frameCap = def.frameCap;
  if (p.frameRate === 'unlimited') frameCap = 0;
  else if (p.frameRate === '30') frameCap = 30;
  let pipsEnabled;
  if (p.pips === 'on') pipsEnabled = true;
  else if (p.pips === 'off') pipsEnabled = false;
  else pipsEnabled = Boolean(def.pips && !isTablet);
  return {
    tier: t,
    pixelRatio: def.pixelRatio,
    frameCap,
    fxScale: def.fxScale,
    pipsEnabled,
    backdropEnabled: def.backdrop,
  };
}

function tierIndex(tier) {
  return QUALITY_TIER_ORDER.indexOf(tier);
}

export class QualityController {
  constructor({ isTablet = false, prefs, urlOverride = null, now = () => performance.now(), config, log } = {}) {
    this.isTablet = Boolean(isTablet);
    this.prefs = normalizeQualityPrefs(prefs);
    this.urlOverride = urlOverride || null;
    this.now = now;
    this.config = { ...QUALITY_CONFIG, ...(config || {}) };
    this.log = log;
    this.manual = this._computeManual();
    this.tier = this._startTier();
    this.ceiling = this._defaultCeiling();
    this.locked = false;
    this.displayCap30 = false;
    this.lastChangeAt = -Infinity;
    this.lastUpAttemptAt = -Infinity;
    this.probationUntil = 0;
    this.settleUntil = 0;
    this._resetWindow();
    this.slowStreak = 0;
    this.headroomMs = 0;
    this.vsyncMs = null;
    this._paused = false;
  }

  setVsyncMs(ms) {
    this.vsyncMs = Number.isFinite(ms) && ms > 0 ? ms : null;
  }

  _computeManual() {
    if (this.urlOverride) return this.urlOverride !== 'auto';
    return this.prefs.graphics !== 'auto';
  }

  _manualTier() {
    const v = this.urlOverride && this.urlOverride !== 'auto' ? this.urlOverride : this.prefs.graphics;
    return QUALITY_TIERS[v] ? v : null;
  }

  _startTier() {
    if (this.manual) {
      const m = this._manualTier();
      if (m) return m;
    }
    const c = this.config;
    return this.isTablet ? c.tabletStartTier : c.desktopStartTier;
  }

  _defaultCeiling() {
    const c = this.config;
    return this.isTablet ? c.tabletCeiling : c.desktopCeiling;
  }

  _resetWindow() {
    this._wSum = 0;
    this._wSumSq = 0;
    this._wWork = 0;
    this._wCount = 0;
  }

  _resetAll() {
    this._resetWindow();
    this.slowStreak = 0;
    this.headroomMs = 0;
  }

  _resolve() {
    return resolveQualitySettings({
      tier: this.tier, prefs: this.prefs, isTablet: this.isTablet, displayCap30: this.displayCap30,
    });
  }

  getSettings() {
    return {
      ...this._resolve(),
      mode: this.manual ? 'manual' : 'auto',
      displayCap30: this.displayCap30,
      ceiling: this.ceiling,
      locked: this.locked,
    };
  }

  setPrefs(partial) {
    const before = JSON.stringify(this._resolve());
    this.prefs = normalizeQualityPrefs({ ...this.prefs, ...(partial || {}) });
    // A deliberate graphics choice supersedes the session URL override.
    if (partial && partial.graphics !== undefined) this.urlOverride = null;
    const wasManual = this.manual;
    this.manual = this._computeManual();
    if (this.manual) {
      const m = this._manualTier();
      if (m) this.tier = m;
    } else if (wasManual || (partial && partial.graphics !== undefined)) {
      this.tier = this._startTier();
      this.ceiling = this._defaultCeiling();
      this.locked = false;
      this.displayCap30 = false;
      this.lastChangeAt = -Infinity;
      this.lastUpAttemptAt = -Infinity;
      this.probationUntil = 0;
    }
    this._resetAll();
    this.settleUntil = this.now() + this.config.settleMs;
    const settings = this.getSettings();
    return { changed: JSON.stringify(this._resolve()) !== before, settings };
  }

  pause() {
    this._resetAll();
    this._paused = true;
  }

  _change(now, reason) {
    this.lastChangeAt = now;
    this.settleUntil = now + this.config.settleMs;
    this._resetAll();
    const settings = this.getSettings();
    if (typeof this.log === 'function') {
      try { this.log(reason, settings); } catch { /* logging must never break rendering */ }
    }
    return { changed: true, settings, reason };
  }

  sample(intervalMs, workMs) {
    const c = this.config;
    const none = (reason) => ({ changed: false, settings: this.getSettings(), reason });
    if (!Number.isFinite(intervalMs) || intervalMs <= c.minIntervalMs || intervalMs > c.maxIntervalMs) return none('ignored');
    const now = this.now();
    if (this._paused) {
      // First accepted sample after a pause: the frames around the resume are unrepresentative, so settle.
      this._paused = false;
      this.settleUntil = now + c.settleMs;
      return none('settling');
    }
    if (now < this.settleUntil) return none('settling');
    const work = Number.isFinite(workMs) ? workMs : 0;
    this._wSum += intervalMs;
    this._wSumSq += intervalMs * intervalMs;
    this._wWork += work;
    this._wCount += 1;
    if (this._wSum < c.windowMs || this._wCount < c.minWindowFrames) return none('collecting');

    const n = this._wCount;
    const sum = this._wSum;
    const mean = sum / n;
    const std = Math.sqrt(Math.max(0, this._wSumSq / n - mean * mean));
    const meanWork = this._wWork / n;
    this._resetWindow();

    const frameCap = this._resolve().frameCap;
    let displayWindow = false;
    if (frameCap === 0) {
      if (mean >= c.displayCapMeanMin && mean <= c.displayCapMeanMax && std <= c.displayCapStdMax && meanWork <= c.displayCapWorkMax) {
        this.displayCap30 = true;
        displayWindow = true;
      } else if (mean < c.displayCapClearMs) {
        this.displayCap30 = false;
      }
    }
    if (this.manual) return none('manual');

    const capped = frameCap > 0 || this.displayCap30;
    let slow = false;
    const capFps = frameCap > 0 ? frameCap : 30;
    const expected = expectedCappedIntervalMs(capFps, this.vsyncMs);
    if (displayWindow) {
      this.slowStreak = 0;
      this.headroomMs = 0;
    } else {
      slow = mean > (capped ? Math.max(c.slowCappedMs, 1.2 * expected) : c.slowUncappedMs);
      if (slow) {
        this.slowStreak += 1;
        this.headroomMs = 0;
      } else {
        this.slowStreak = 0;
        const headroom = capped
          ? (mean <= (this.vsyncMs ? expected + 2 : c.upCappedIntervalMs) && meanWork < c.upCappedWorkMs)
          : (mean < c.upUncappedIntervalMs && meanWork < c.upUncappedWorkMs);
        this.headroomMs = headroom ? this.headroomMs + sum : 0;
      }
    }

    const idx = tierIndex(this.tier);
    if (this.slowStreak >= c.slowWindowsToStepDown && now - this.lastChangeAt >= c.dwellMs && idx > 0) {
      const from = this.tier;
      this.tier = QUALITY_TIER_ORDER[idx - 1];
      if (now < this.probationUntil) {
        this.ceiling = this.tier;
        this.locked = true;
      }
      return this._change(now, `step down ${from} -> ${this.tier} (mean ${mean.toFixed(1)} ms)`);
    }
    if (
      this.headroomMs >= c.upHeadroomMs && idx < tierIndex(this.ceiling)
      && now - this.lastChangeAt >= c.dwellMs && now - this.lastUpAttemptAt >= c.upAttemptSpacingMs
    ) {
      const from = this.tier;
      this.tier = QUALITY_TIER_ORDER[idx + 1];
      this.lastUpAttemptAt = now;
      this.probationUntil = now + c.probationMs;
      return this._change(now, `step up ${from} -> ${this.tier} (mean ${mean.toFixed(1)} ms)`);
    }
    return none('window');
  }
}
