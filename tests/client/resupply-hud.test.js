/**
 * BROADSIDE HYPERION - Weapons depot resupply HUD (W2): #resupply-banner markup, the
 * updateResupplyUI state texts and hidden cases, the 0.5 s restocked notice (own team only),
 * the playResupplyComplete chirp, and the 2D fallback resupply ring radius.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { SoundSynth, BroadsideClient } from '../../public/js/main.js';
import { SpaceRenderer } from '../../public/js/renderer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, '../../public');
const EMOJI_PATTERN = /\p{Extended_Pictographic}/u;

/** Minimal DOM stub: one banner (class set + text) and its text node. */
function createResupplyDom() {
  const classes = new Set(['hidden']);
  const banner = {
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
    },
  };
  const text = { textContent: '' };
  const elements = { 'resupply-banner': banner, 'resupply-banner-text': text };
  return { classes, text, doc: { getElementById: (id) => elements[id] ?? null } };
}

function newClient(team = 'alpha') {
  const client = new BroadsideClient({ wsUrl: 'ws://127.0.0.1:9999/ws', autoStartLoop: false });
  client.team = team;
  return client;
}

function liveShip(resupply, overrides = {}) {
  return { destroyed: false, hullHp: 1000, resupply, ...overrides };
}

function resupplyState(state, extra = {}) {
  return { state, progress: 0.4, timeRemaining: 0.6, relSpeed: 23.4, gap: 60, ...extra };
}

describe('Weapons depot resupply HUD', () => {
  const origDocument = globalThis.document;
  afterEach(() => {
    globalThis.document = origDocument;
    vi.useRealTimers();
  });

  describe('markup', () => {
    const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');

    it('declares #resupply-banner beside the dampening banner with an alert-banner class and no emojis', () => {
      const m = html.match(/<div id="resupply-banner"[^>]*>[\s\S]*?<\/div>/);
      expect(m).not.toBeNull();
      expect(m[0]).toContain('class="alert-banner resupply-banner hidden"');
      expect(m[0]).toContain('id="resupply-banner-text"');
      expect(EMOJI_PATTERN.test(m[0])).toBe(false);
      expect(html.indexOf('id="resupply-banner"')).toBeGreaterThan(html.indexOf('id="dampening-field-banner"'));
    });

    it('styles the banner in a cyan/teal tone', () => {
      const css = fs.readFileSync(path.join(publicDir, 'css/style.css'), 'utf8');
      expect(css).toMatch(/\.resupply-banner\s*\{[^}]*#5eead4/);
      expect(css).toMatch(/\.resupply-banner\.resupply-banner-restocked/);
    });
  });

  describe('updateResupplyUI state texts', () => {
    it('docking shows the loading countdown to one decimal', () => {
      const client = newClient();
      const dom = createResupplyDom();
      globalThis.document = dom.doc;
      client.updateResupplyUI(liveShip(resupplyState('docking', { timeRemaining: 0.65 })), 'playing', 1000);
      expect(dom.classes.has('hidden')).toBe(false);
      expect(dom.text.textContent).toBe('WEAPONS DEPOT — LOADING TORPEDOES 0.7s');
    });

    it('unpowered shows the reactor-offline text', () => {
      const client = newClient();
      const dom = createResupplyDom();
      globalThis.document = dom.doc;
      client.updateResupplyUI(liveShip(resupplyState('unpowered')), 'playing', 1000);
      expect(dom.classes.has('hidden')).toBe(false);
      expect(dom.text.textContent).toBe('WEAPONS DEPOT IN RANGE — REACTOR OFFLINE');
    });

    it('full shows the magazine-full text', () => {
      const client = newClient();
      const dom = createResupplyDom();
      globalThis.document = dom.doc;
      client.updateResupplyUI(liveShip(resupplyState('full')), 'playing', 1000);
      expect(dom.classes.has('hidden')).toBe(false);
      expect(dom.text.textContent).toBe('WEAPONS DEPOT — MAGAZINE FULL');
    });
  });

  describe('hidden cases', () => {
    it('is hidden when resupply is null, or outside playing, or when destroyed', () => {
      const client = newClient();
      const dom = createResupplyDom();
      globalThis.document = dom.doc;

      client.updateResupplyUI(liveShip(resupplyState('docking')), 'playing', 1000);
      expect(dom.classes.has('hidden')).toBe(false);

      client.updateResupplyUI(liveShip(null), 'playing', 1000);
      expect(dom.classes.has('hidden')).toBe(true);

      for (const phase of ['lobby', 'replay', 'gameover']) {
        client.updateResupplyUI(liveShip(resupplyState('docking')), phase, 1000);
        expect(dom.classes.has('hidden')).toBe(true);
      }

      client.updateResupplyUI(liveShip(resupplyState('docking'), { destroyed: true }), 'playing', 1000);
      expect(dom.classes.has('hidden')).toBe(true);

      client.updateResupplyUI(liveShip(resupplyState('docking'), { hullHp: 0 }), 'playing', 1000);
      expect(dom.classes.has('hidden')).toBe(true);

      client.updateResupplyUI(null, 'playing', 1000);
      expect(dom.classes.has('hidden')).toBe(true);
    });

    it('hides a restocked notice when the match leaves playing', () => {
      const client = newClient();
      const dom = createResupplyDom();
      globalThis.document = dom.doc;
      client.handleResupplyLiveEvent({ type: 'resupply_complete', shipId: 'alpha', amount: 3, magazine: 9 }, 1000);
      client.updateResupplyUI(liveShip(null), 'playing', 1100);
      expect(dom.classes.has('hidden')).toBe(false);
      client.updateResupplyUI(liveShip(null), 'gameover', 1200);
      expect(dom.classes.has('hidden')).toBe(true);
      // Returning to play does not resurrect the notice
      client.updateResupplyUI(liveShip(null), 'playing', 1300);
      expect(dom.classes.has('hidden')).toBe(true);
    });
  });

  describe('restocked notice', () => {
    it('shows TORPEDOES RESTOCKED +1 for own team and expires after 500 ms', () => {
      const client = newClient('alpha');
      const dom = createResupplyDom();
      globalThis.document = dom.doc;
      client.handleResupplyLiveEvent({ type: 'resupply_complete', shipId: 'alpha', amount: 1, magazine: 12 }, 1000);
      client.updateResupplyUI(liveShip(resupplyState('docking')), 'playing', 1200);
      expect(dom.text.textContent).toBe('TORPEDOES RESTOCKED +1 (MAGAZINE 12)');
      expect(dom.classes.has('resupply-banner-restocked')).toBe(true);

      // 500 ms later the status returns (docking here)
      client.updateResupplyUI(liveShip(resupplyState('docking')), 'playing', 1500);
      expect(dom.text.textContent).toBe('WEAPONS DEPOT — LOADING TORPEDOES 0.6s');
      expect(dom.classes.has('resupply-banner-restocked')).toBe(false);
    });

    it('defaults amount to +1 when omitted and hides after 500 ms when ship left range', () => {
      const client = newClient('alpha');
      const dom = createResupplyDom();
      globalThis.document = dom.doc;
      client.handleResupplyLiveEvent({ type: 'resupply_complete', shipId: 'alpha', magazine: 7 }, 1000);
      client.updateResupplyUI(liveShip(null), 'playing', 1200);
      expect(dom.classes.has('hidden')).toBe(false);
      expect(dom.text.textContent).toBe('TORPEDOES RESTOCKED +1 (MAGAZINE 7)');

      client.updateResupplyUI(liveShip(null), 'playing', 1500);
      expect(dom.classes.has('hidden')).toBe(true);
      expect(dom.classes.has('resupply-banner-restocked')).toBe(false);
    });

    it('ignores a restock of another team', () => {
      const client = newClient('alpha');
      const dom = createResupplyDom();
      globalThis.document = dom.doc;
      client.handleResupplyLiveEvent({ type: 'resupply_complete', shipId: 'omega', amount: 3, magazine: 12 }, 1000);
      client.updateResupplyUI(liveShip(null), 'playing', 1100);
      expect(dom.classes.has('hidden')).toBe(true);
    });

    it('plays the chirp exactly once per own-team event', () => {
      const client = newClient('alpha');
      client.sound = { playResupplyComplete: vi.fn(() => true) };
      client.handleResupplyLiveEvent({ type: 'resupply_complete', shipId: 'alpha', amount: 3, magazine: 6 }, 1000);
      expect(client.sound.playResupplyComplete).toHaveBeenCalledTimes(1);
      client.handleResupplyLiveEvent({ type: 'resupply_complete', shipId: 'omega', amount: 3, magazine: 6 }, 1000);
      client.handleResupplyLiveEvent({ type: 'torpedo_launched', shipId: 'alpha' }, 1000);
      expect(client.sound.playResupplyComplete).toHaveBeenCalledTimes(1);
    });

    it('is wired into handleSnapshot for live events and the banner update', () => {
      const src = fs.readFileSync(path.join(publicDir, 'js/main.js'), 'utf8');
      expect(src).toMatch(/this\.handleResupplyLiveEvent\(ev\);/);
      expect(src).toMatch(/this\.updateResupplyUI\(myShip, snapshot\?\.replayActive \? 'replay' : snapshot\?\.state\);/);
    });
  });

  describe('SoundSynth.playResupplyComplete', () => {
    it('is headless-safe', () => {
      const sound = new SoundSynth();
      expect(typeof sound.playResupplyComplete).toBe('function');
      expect(sound.playResupplyComplete()).toBe(false);
    });

    it('builds a two-tone blip against a mock AudioContext and respects mute', () => {
      const param = () => ({
        value: 0,
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      });
      const node = () => ({ type: '', frequency: param(), gain: param(), connect: vi.fn(), start: vi.fn(), stop: vi.fn() });
      const oscillators = [];
      const ctx = {
        currentTime: 0,
        destination: {},
        state: 'running',
        createOscillator: vi.fn(() => { const n = node(); oscillators.push(n); return n; }),
        createGain: vi.fn(() => node()),
      };
      const sound = new SoundSynth();
      sound.ctx = ctx;
      sound.unlocked = true;

      expect(sound.playResupplyComplete()).toBe(true);
      expect(oscillators.length).toBe(1);
      expect(oscillators[0].frequency.setValueAtTime).toHaveBeenCalledWith(660, 0);
      expect(oscillators[0].frequency.setValueAtTime).toHaveBeenCalledWith(990, expect.any(Number));
      expect(oscillators[0].start).toHaveBeenCalled();
      expect(oscillators[0].stop).toHaveBeenCalled();

      sound.muted = true;
      expect(sound.playResupplyComplete()).toBe(false);
    });
  });

  describe('2D fallback resupply ring', () => {
    function recordingCtx() {
      const arcs = [];
      const target = { fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1, font: '', textAlign: '' };
      const proxy = new Proxy(target, {
        get(t, p) {
          if (p in t) return t[p];
          if (p === 'arc') return (...args) => { arcs.push(args); return proxy; };
          return () => proxy;
        },
        set(t, p, v) { t[p] = v; return true; },
      });
      return { ctx: proxy, arcs };
    }

    it('draws the range ring at depot hit radius (125) plus resupplyRange', () => {
      const renderer = new SpaceRenderer(null);
      const { ctx, arcs } = recordingCtx();
      renderer.drawMunitionsDerelict(ctx, { pos: { x: 0, y: 0 }, resupplyRange: 100 }, []);
      expect(arcs.length).toBeGreaterThan(0);
      expect(arcs[0][2]).toBe(225);
    });

    it('defaults to a 150 m surface gap when resupplyRange is absent', () => {
      const renderer = new SpaceRenderer(null);
      const { ctx, arcs } = recordingCtx();
      renderer.drawMunitionsDerelict(ctx, { pos: { x: 0, y: 0 } }, []);
      expect(arcs[0][2]).toBe(275);
    });
  });
});
