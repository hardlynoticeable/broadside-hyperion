import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  QUALITY_TIER_ORDER, QUALITY_TIERS, QUALITY_CONFIG, FRAME_CAP_TOLERANCE_MS,
  QUALITY_PREFS_KEY, SPECTATE_QUALITY_PREFS_KEY, DEFAULT_QUALITY_PREFS,
  detectTabletDevice, normalizeQualityPrefs, getDefaultQualityStorage, loadQualityPrefs,
  saveQualityPrefs, parseQualityUrlOverride, frameCapMinIntervalMs, shouldRenderFrame,
  resolveQualitySettings, QualityController, FrameCapGate, expectedCappedIntervalMs,
} from '../../public/js/quality-manager.js';

function makeClock() {
  const c = { t: 1000, now: () => c.t };
  return c;
}

function make(opts = {}) {
  const clock = makeClock();
  const logs = [];
  const q = new QualityController({
    prefs: DEFAULT_QUALITY_PREFS, now: clock.now, log: (r, s) => logs.push([r, s.tier]), ...opts,
  });
  return { q, clock, logs };
}

// Feed frames for `seconds` of fake time; returns the list of change results.
function feed(h, intervalMs, workMs, seconds, jitter = 0) {
  const changes = [];
  const frames = Math.round((seconds * 1000) / intervalMs);
  for (let i = 0; i < frames; i++) {
    h.clock.t += intervalMs;
    const iv = intervalMs + (i % 2 ? jitter : -jitter);
    const r = h.q.sample(iv, workMs);
    if (r.changed) changes.push(r);
  }
  return changes;
}

describe('tier table', () => {
  it('has the four tiers in ascending order', () => {
    expect(QUALITY_TIER_ORDER).toEqual(['minimal', 'low', 'medium', 'high']);
    expect(QUALITY_TIERS.high).toEqual({ pixelRatio: 1.5, frameCap: 0, fxScale: 1.0, pips: true, backdrop: true });
    expect(QUALITY_TIERS.medium.pixelRatio).toBe(1.0);
    expect(QUALITY_TIERS.low).toMatchObject({ pixelRatio: 0.75, frameCap: 30, pips: false, backdrop: true });
    expect(QUALITY_TIERS.minimal).toMatchObject({ pixelRatio: 0.6, frameCap: 30, fxScale: 0.25, backdrop: false });
    expect(QUALITY_PREFS_KEY).toBe('broadside_quality_v1');
    expect(SPECTATE_QUALITY_PREFS_KEY).toBe('broadside_quality_spectate_v1');
    expect(QUALITY_CONFIG.dwellMs).toBe(6000);
  });
});

describe('detectTabletDevice', () => {
  const noMm = () => ({ matches: false });
  it('detects iPad UA', () => {
    expect(detectTabletDevice({ nav: { userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0)', maxTouchPoints: 5 }, matchMedia: noMm })).toBe(true);
  });
  it('detects iPadOS reporting as Mac', () => {
    expect(detectTabletDevice({ nav: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)', maxTouchPoints: 5 }, matchMedia: noMm })).toBe(true);
  });
  it('detects an Android tablet but not an Android phone', () => {
    expect(detectTabletDevice({ nav: { userAgent: 'Mozilla/5.0 (Linux; Android 13; SM-X700)', maxTouchPoints: 5 }, matchMedia: noMm })).toBe(true);
    expect(detectTabletDevice({ nav: { userAgent: 'Mozilla/5.0 (Linux; Android 13; Pixel) Mobile', maxTouchPoints: 5 }, matchMedia: noMm })).toBe(false);
  });
  it('detects coarse-only pointer', () => {
    const mm = (q) => ({ matches: q === '(pointer: coarse)' });
    expect(detectTabletDevice({ nav: { userAgent: 'Mozilla/5.0 (X11; Linux)', maxTouchPoints: 3 }, matchMedia: mm })).toBe(true);
  });
  it('rejects Windows touch laptop with fine pointer', () => {
    const mm = () => ({ matches: true });
    expect(detectTabletDevice({ nav: { userAgent: 'Mozilla/5.0 (Windows NT 10.0)', maxTouchPoints: 10 }, matchMedia: mm })).toBe(false);
  });
  it('is false for Node navigator, undefined and throwing matchMedia', () => {
    expect(detectTabletDevice()).toBe(false);
    expect(detectTabletDevice({ nav: undefined, matchMedia: undefined })).toBe(false);
    expect(detectTabletDevice({ nav: { userAgent: 'Windows', maxTouchPoints: 5 }, matchMedia: () => { throw new Error('x'); } })).toBe(false);
    expect(detectTabletDevice({ nav: { get userAgent() { throw new Error('x'); }, maxTouchPoints: 5 } })).toBe(false);
  });
});

describe('prefs and storage', () => {
  it('normalizes invalid values to defaults', () => {
    expect(normalizeQualityPrefs(null)).toEqual(DEFAULT_QUALITY_PREFS);
    expect(normalizeQualityPrefs({ graphics: 'ultra', frameRate: '99', pips: 'maybe' })).toEqual(DEFAULT_QUALITY_PREFS);
    expect(normalizeQualityPrefs({ graphics: 'low', frameRate: 30, pips: 'off' })).toEqual({ graphics: 'low', frameRate: '30', pips: 'off' });
  });
  it('round-trips through storage', () => {
    const store = new Map();
    const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
    expect(saveQualityPrefs(storage, { graphics: 'medium', frameRate: 'unlimited', pips: 'on' })).toBe(true);
    expect(loadQualityPrefs(storage)).toEqual({ graphics: 'medium', frameRate: 'unlimited', pips: 'on' });
    expect(loadQualityPrefs(storage, SPECTATE_QUALITY_PREFS_KEY)).toEqual(DEFAULT_QUALITY_PREFS);
  });
  it('survives throwing, invalid and missing storage', () => {
    const bad = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); } };
    expect(loadQualityPrefs(bad)).toEqual(DEFAULT_QUALITY_PREFS);
    expect(saveQualityPrefs(bad, DEFAULT_QUALITY_PREFS)).toBe(false);
    expect(loadQualityPrefs({ getItem: () => '{not json' })).toEqual(DEFAULT_QUALITY_PREFS);
    expect(loadQualityPrefs(null)).toEqual(DEFAULT_QUALITY_PREFS);
    expect(saveQualityPrefs(undefined, DEFAULT_QUALITY_PREFS)).toBe(false);
    expect(() => getDefaultQualityStorage()).not.toThrow();
  });
  it('parses URL overrides', () => {
    expect(parseQualityUrlOverride('?quality=minimal')).toBe('minimal');
    expect(parseQualityUrlOverride('?a=1&quality=AUTO')).toBe('auto');
    expect(parseQualityUrlOverride('?quality=ultra')).toBeNull();
    expect(parseQualityUrlOverride('')).toBeNull();
    expect(parseQualityUrlOverride(undefined)).toBeNull();
  });
});

describe('frame cap gate', () => {
  function rendered(hz, capFps = 30) {
    const minI = frameCapMinIntervalMs(capFps);
    const step = 1000 / hz;
    let last = 0;
    let count = 0;
    const total = hz * 10;
    for (let i = 1; i <= total; i++) {
      const now = i * step;
      if (shouldRenderFrame(now, last, minI)) { last = now; count++; }
    }
    return count / total;
  }
  it('min interval', () => {
    expect(frameCapMinIntervalMs(30)).toBeCloseTo(1000 / 30 - FRAME_CAP_TOLERANCE_MS, 6);
    expect(frameCapMinIntervalMs(0)).toBe(0);
  });
  it('renders 1 in 2 at 60 Hz, 1 in 4 at 120 Hz, 1 in 5 at 144 Hz', () => {
    expect(rendered(60)).toBeCloseTo(1 / 2, 2);
    expect(rendered(120)).toBeCloseTo(1 / 4, 2);
    expect(rendered(144)).toBeCloseTo(1 / 5, 2);
  });
  it('always renders for cap 0, negative delta, or non-finite last', () => {
    expect(shouldRenderFrame(100, 99, 0)).toBe(true);
    expect(shouldRenderFrame(100, 200, 29)).toBe(true);
    expect(shouldRenderFrame(100, NaN, 29)).toBe(true);
    expect(shouldRenderFrame(100, undefined, 29)).toBe(true);
    expect(shouldRenderFrame(110, 100, 29)).toBe(false);
  });
});

describe('resolveQualitySettings', () => {
  it('applies frame rate and pips overrides', () => {
    const base = { tier: 'high', prefs: DEFAULT_QUALITY_PREFS };
    expect(resolveQualitySettings(base)).toEqual({ tier: 'high', pixelRatio: 1.5, frameCap: 0, fxScale: 1, pipsEnabled: true, backdropEnabled: true });
    expect(resolveQualitySettings({ ...base, prefs: { ...DEFAULT_QUALITY_PREFS, frameRate: '30' } }).frameCap).toBe(30);
    expect(resolveQualitySettings({ tier: 'low', prefs: { ...DEFAULT_QUALITY_PREFS, frameRate: 'unlimited' } }).frameCap).toBe(0);
    expect(resolveQualitySettings({ tier: 'low', prefs: DEFAULT_QUALITY_PREFS }).frameCap).toBe(30);
  });
  it('pips: auto off on tablets, forced on/off respected', () => {
    expect(resolveQualitySettings({ tier: 'high', prefs: DEFAULT_QUALITY_PREFS, isTablet: true }).pipsEnabled).toBe(false);
    expect(resolveQualitySettings({ tier: 'high', prefs: { ...DEFAULT_QUALITY_PREFS, pips: 'on' }, isTablet: true }).pipsEnabled).toBe(true);
    expect(resolveQualitySettings({ tier: 'high', prefs: { ...DEFAULT_QUALITY_PREFS, pips: 'off' } }).pipsEnabled).toBe(false);
    expect(resolveQualitySettings({ tier: 'low', prefs: DEFAULT_QUALITY_PREFS }).pipsEnabled).toBe(false);
  });
  it('backdrop disabled only at minimal', () => {
    for (const t of QUALITY_TIER_ORDER) {
      expect(resolveQualitySettings({ tier: t, prefs: DEFAULT_QUALITY_PREFS }).backdropEnabled).toBe(t !== 'minimal');
    }
  });
});

describe('QualityController', () => {
  it('starts high on desktop and medium on tablet', () => {
    expect(make().q.getSettings()).toMatchObject({ tier: 'high', mode: 'auto', ceiling: 'high', locked: false });
    const t = make({ isTablet: true }).q.getSettings();
    expect(t).toMatchObject({ tier: 'medium', ceiling: 'medium', pipsEnabled: false });
  });

  it('one slow window does not change, two do', () => {
    const h = make();
    expect(feed(h, 40, 10, 2.2)).toHaveLength(0);
    expect(h.q.getSettings().tier).toBe('high');
    const ch = feed(h, 40, 10, 2.2);
    expect(ch).toHaveLength(1);
    expect(h.q.getSettings().tier).toBe('medium');
    expect(h.logs.length).toBe(1);
  });

  it('a good window between slow windows resets the streak', () => {
    const h = make();
    feed(h, 40, 10, 2.1);
    feed(h, 12, 2, 2.1);
    expect(feed(h, 40, 10, 2.1)).toHaveLength(0);
    expect(h.q.getSettings().tier).toBe('high');
  });

  it('respects the 6 s dwell and the 1 s settle', () => {
    const h = make();
    let T = null;
    for (let i = 0; i < 1000 && T === null; i++) {
      h.clock.t += 40;
      if (h.q.sample(40, 10).changed) T = h.clock.t;
    }
    expect(T).not.toBeNull();
    expect(h.q.getSettings().tier).toBe('medium');
    // Inside the 1 s settle: ignored.
    h.clock.t = T + 500;
    expect(h.q.sample(40, 10).reason).toBe('settling');
    // Continuous slow windows: no change at all before T + 6000, then a step on the first closing window after.
    let changedAt = null;
    for (let i = 0; i < 1000 && changedAt === null; i++) {
      h.clock.t += 40;
      const r = h.q.sample(40, 10);
      if (r.changed) {
        changedAt = h.clock.t;
      } else {
        expect(r.settings.tier).toBe('medium');
      }
    }
    expect(changedAt).not.toBeNull();
    expect(changedAt).toBeGreaterThanOrEqual(T + 6000);
    expect(changedAt).toBeLessThanOrEqual(T + 6000 + 2000 + 40);
    expect(h.q.getSettings().tier).toBe('low');
  });

  it('ignores intervals above 100 ms and at or below 2 ms, and non-finite values', () => {
    const h = make();
    for (let i = 0; i < 200; i++) {
      h.clock.t += 150;
      expect(h.q.sample(150, 1).reason).toBe('ignored');
      expect(h.q.sample(2, 1).reason).toBe('ignored');
      expect(h.q.sample(NaN, 1).reason).toBe('ignored');
    }
    expect(h.q.getSettings().tier).toBe('high');
    expect(h.q._wCount).toBe(0);
  });

  it('stable 33.3 ms with low work (display cap) never steps down in 60 s', () => {
    const h = make();
    expect(feed(h, 33.3, 3, 60, 0.4)).toHaveLength(0);
    const s = h.q.getSettings();
    expect(s.tier).toBe('high');
    expect(s.displayCap30).toBe(true);
  });

  it('same 33.3 ms with 25 ms of work steps down', () => {
    const h = make();
    const ch = feed(h, 33.3, 25, 20, 0.4);
    expect(ch.length).toBeGreaterThan(0);
    expect(h.q.getSettings().tier).not.toBe('high');
  });

  it('capped tier steps down only when mean > 40 ms', () => {
    const h = make({ prefs: { ...DEFAULT_QUALITY_PREFS, frameRate: '30' } });
    expect(feed(h, 36, 10, 30)).toHaveLength(0);
    expect(h.q.getSettings().tier).toBe('high');
    const ch = feed(h, 45, 10, 5);
    expect(ch.length).toBeGreaterThan(0);
    expect(h.q.getSettings().tier).toBe('medium');
  });

  it('step up needs 20 s of headroom and at most one attempt per 60 s', () => {
    const h = make({ isTablet: false });
    // Drop to low.
    feed(h, 40, 10, 40);
    expect(h.q.getSettings().tier).toBe('low');
    const dropAt = h.clock.t;
    // Healthy capped headroom: 19 s is not enough.
    expect(feed(h, 33.3, 3, 19)).toHaveLength(0);
    expect(h.q.getSettings().tier).toBe('low');
    // Reaches 20 s of headroom: ceiling is high (no probation), so one step up to medium.
    const ch = feed(h, 33.3, 3, 4);
    expect(ch).toHaveLength(1);
    expect(h.q.getSettings().tier).toBe('medium');
    const upAt = h.clock.t;
    expect(upAt - dropAt).toBeGreaterThan(19000);
    // Medium is uncapped at 16.7 ms: headroom accumulates but spacing blocks until 60 s after the attempt.
    const early = feed(h, 16.7, 2, 40);
    expect(early).toHaveLength(0);
    expect(h.q.getSettings().tier).toBe('medium');
    const later = feed(h, 16.7, 2, 25);
    expect(later).toHaveLength(1);
    expect(h.q.getSettings().tier).toBe('high');
    expect(h.clock.t - upAt).toBeGreaterThanOrEqual(60000);
  });

  it('a drop during probation locks the ceiling at the lower tier', () => {
    const h = make();
    feed(h, 40, 10, 40);
    expect(h.q.getSettings().tier).toBe('low');
    feed(h, 33.3, 3, 24);
    expect(h.q.getSettings().tier).toBe('medium');
    // Now slow again within 15 s of the step up.
    feed(h, 45, 10, 10);
    const s = h.q.getSettings();
    expect(s.tier).toBe('low');
    expect(s.locked).toBe(true);
    expect(s.ceiling).toBe('low');
    // No further step up, however long the headroom.
    expect(feed(h, 33.3, 3, 200)).toHaveLength(0);
    expect(h.q.getSettings().tier).toBe('low');
  });

  it('tablet ceiling is medium in auto', () => {
    const h = make({ isTablet: true });
    expect(feed(h, 12, 2, 200)).toHaveLength(0);
    expect(h.q.getSettings().tier).toBe('medium');
  });

  it('manual mode never changes tier, via prefs or URL override', () => {
    const h = make({ prefs: { ...DEFAULT_QUALITY_PREFS, graphics: 'low' } });
    expect(h.q.getSettings()).toMatchObject({ tier: 'low', mode: 'manual' });
    expect(feed(h, 60, 30, 30)).toHaveLength(0);
    expect(feed(h, 8, 1, 60)).toHaveLength(0);
    expect(h.q.getSettings().tier).toBe('low');

    const u = make({ urlOverride: 'minimal' });
    expect(u.q.getSettings()).toMatchObject({ tier: 'minimal', mode: 'manual' });
    expect(feed(u, 8, 1, 60)).toHaveLength(0);

    const a = make({ prefs: { ...DEFAULT_QUALITY_PREFS, graphics: 'low' }, urlOverride: 'auto' });
    expect(a.q.getSettings()).toMatchObject({ tier: 'high', mode: 'auto' });
  });

  it('manual tier may be high on a tablet and setPrefs switches modes', () => {
    const h = make({ isTablet: true });
    const r = h.q.setPrefs({ graphics: 'high' });
    expect(r.changed).toBe(true);
    expect(r.settings).toMatchObject({ tier: 'high', mode: 'manual' });
    const back = h.q.setPrefs({ graphics: 'auto' });
    expect(back.settings).toMatchObject({ tier: 'medium', mode: 'auto', locked: false });
  });

  it('frame rate and pips overrides, including PiPs forced on for a tablet', () => {
    const h = make({ isTablet: true });
    expect(h.q.getSettings().pipsEnabled).toBe(false);
    const r = h.q.setPrefs({ pips: 'on', frameRate: '30' });
    expect(r.changed).toBe(true);
    expect(r.settings).toMatchObject({ pipsEnabled: true, frameCap: 30, tier: 'medium', mode: 'auto' });
    expect(h.q.setPrefs({ pips: 'on' }).changed).toBe(false);
  });

  it('setPrefs starts a settle period and clears the window', () => {
    const h = make();
    h.clock.t += 30; h.q.sample(30, 10);
    h.q.setPrefs({ frameRate: 'unlimited' });
    expect(h.q._wCount).toBe(0);
    expect(h.q.sample(30, 10).reason).toBe('settling');
  });

  it('backdropEnabled becomes false only at minimal', () => {
    const h = make();
    let guard = 0;
    while (h.q.getSettings().tier !== 'minimal' && guard++ < 20) feed(h, 60, 30, 8);
    expect(h.q.getSettings()).toMatchObject({ tier: 'minimal', backdropEnabled: false, frameCap: 30 });
    expect(feed(h, 60, 30, 30)).toHaveLength(0);
  });

  it('pause() resets the window, streak and headroom and is idempotent', () => {
    const h = make();
    feed(h, 40, 10, 1.5);
    expect(h.q._wCount).toBeGreaterThan(0);
    h.q.pause();
    h.q.pause();
    expect(h.q._wCount).toBe(0);
    expect(h.q.slowStreak).toBe(0);
    expect(h.q.headroomMs).toBe(0);
    // A slow window then a pause then another slow window is not a streak of two.
    feed(h, 40, 10, 2.1);
    h.q.pause();
    expect(feed(h, 40, 10, 2.1)).toHaveLength(0);
    expect(h.q.getSettings().tier).toBe('high');
  });
});

describe('service worker registration', () => {
  it('lists the quality manager in APP_SHELL_ASSETS after the interpolator', () => {
    const sw = fs.readFileSync(path.resolve(__dirname, '../../public/sw.js'), 'utf8');
    const a = sw.indexOf("'/js/snapshot-interpolator.js'");
    const b = sw.indexOf("'/js/quality-manager.js'");
    expect(a).toBeGreaterThan(-1);
    expect(b).toBeGreaterThan(a);
    expect(sw).toContain("'broadside-hyperion-v1'");
  });
});

describe('vsync-aware frame cap (FrameCapGate)', () => {
  // Drives a gate with rAF callbacks every vsync ms and returns the render times.
  function drive(vsync, fps, count = 600) {
    const gate = new FrameCapGate();
    const renders = [];
    let last = 1000;
    for (let i = 1; i <= count; i++) {
      const now = 1000 + i * vsync;
      gate.noteFrame(now);
      if (gate.shouldRender(now, last, fps)) { renders.push(now); last = now; }
    }
    return { gate, renders };
  }
  const cadence = (r) => (r[r.length - 1] - r[5]) / (r.length - 6);

  it('renders at 40 ms on 50 Hz and 26.7 ms on 75 Hz with a 30 FPS cap', () => {
    expect(cadence(drive(20, 30).renders)).toBeCloseTo(40, 1);
    expect(cadence(drive(1000 / 75, 30).renders)).toBeCloseTo(2000 / 75, 1);
  });

  it('keeps ~30 FPS on 60, 120 and 144 Hz', () => {
    expect(cadence(drive(1000 / 60, 30).renders)).toBeCloseTo(33.33, 1);
    expect(cadence(drive(1000 / 120, 30).renders)).toBeCloseTo(33.33, 1);
    expect(cadence(drive(1000 / 144, 30).renders)).toBeCloseTo(5000 / 144, 1);
  });

  it('keeps the old rules: cap 0, non-finite and negative deltas always render; 4 ms fallback without vsync', () => {
    const g = new FrameCapGate();
    expect(g.vsyncMs).toBeNull();
    expect(g.shouldRender(1000, 990, 0)).toBe(true);
    expect(g.shouldRender(1000, NaN, 30)).toBe(true);
    expect(g.shouldRender(1000, 2000, 30)).toBe(true);
    expect(g.shouldRender(1000 + 1000 / 30 - FRAME_CAP_TOLERANCE_MS + 0.1, 1000, 30)).toBe(true);
    expect(g.shouldRender(1000 + 1000 / 30 - FRAME_CAP_TOLERANCE_MS - 1, 1000, 30)).toBe(false);
  });

  it('vsyncMs is the median of the last 16 deltas and ignores outliers and bad deltas', () => {
    const g = new FrameCapGate();
    let t = 0; g.noteFrame(t);
    for (let i = 0; i < 4; i++) { t += 16.7; g.noteFrame(t); }
    expect(g.vsyncMs).toBeNull();
    t += 16.7; g.noteFrame(t);
    expect(g.vsyncMs).toBeCloseTo(16.7, 5);
    t += 90; g.noteFrame(t); // stall outlier
    t += 16.7; g.noteFrame(t);
    g.noteFrame(t); // zero delta ignored
    g.noteFrame(t + 500); // > 100 ms ignored
    expect(g.vsyncMs).toBeCloseTo(16.7, 5);
  });

  it('expectedCappedIntervalMs rounds the cap to whole vsyncs', () => {
    expect(expectedCappedIntervalMs(30, null)).toBeCloseTo(33.33, 2);
    expect(expectedCappedIntervalMs(30, 1000 / 60)).toBeCloseTo(33.33, 2);
    expect(expectedCappedIntervalMs(30, 20)).toBeCloseTo(40, 5);
    expect(expectedCappedIntervalMs(30, 1000 / 75)).toBeCloseTo(26.67, 2);
    expect(expectedCappedIntervalMs(30, 1000 / 120)).toBeCloseTo(33.33, 2);
    expect(expectedCappedIntervalMs(30, 1000 / 144)).toBeCloseTo(34.72, 2);
  });

  it('a steady capped 50 Hz feed (40 ms) does not step down over 60 s and accumulates headroom', () => {
    const h = make({ prefs: { graphics: 'auto', frameRate: '30', pips: 'auto' } });
    h.q.setVsyncMs(20);
    expect(feed(h, 40, 3, 60)).toHaveLength(0);
    expect(h.q.getSettings().tier).toBe('high');
    expect(h.q.headroomMs).toBeGreaterThanOrEqual(QUALITY_CONFIG.upHeadroomMs);
  });

  it('a steady capped 75 Hz feed (26.7 ms) does not step down and accumulates headroom', () => {
    const h = make({ prefs: { graphics: 'auto', frameRate: '30', pips: 'auto' } });
    h.q.setVsyncMs(1000 / 75);
    expect(feed(h, 2000 / 75, 3, 60)).toHaveLength(0);
    expect(h.q.headroomMs).toBeGreaterThanOrEqual(QUALITY_CONFIG.upHeadroomMs);
  });

  it('a 50 Hz device that really misses its cap (mean 60 ms) still steps down', () => {
    const h = make({ prefs: { graphics: 'auto', frameRate: '30', pips: 'auto' } });
    h.q.setVsyncMs(20);
    expect(feed(h, 60, 30, 10).length).toBeGreaterThan(0);
  });

  it('setVsyncMs ignores non-positive values', () => {
    const h = make();
    h.q.setVsyncMs(20);
    h.q.setVsyncMs(0);
    expect(h.q.vsyncMs).toBeNull();
  });
});

describe('settle after pause()', () => {
  it('ignores the first sample after pause() and starts a settle period', () => {
    const h = make();
    h.q.pause();
    expect(h.q.sample(16, 5).reason).toBe('settling');
    h.clock.t += 500;
    expect(h.q.sample(16, 5).reason).toBe('settling');
    h.clock.t += QUALITY_CONFIG.settleMs;
    expect(h.q.sample(16, 5).reason).toBe('collecting');
    expect(h.q._wCount).toBe(1);
  });

  it('out-of-range intervals do not consume the post-pause settle', () => {
    const h = make();
    h.q.pause();
    expect(h.q.sample(500, 5).reason).toBe('ignored');
    expect(h.q.sample(16, 5).reason).toBe('settling');
  });
});
