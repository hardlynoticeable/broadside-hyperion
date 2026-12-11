import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SpaceRenderer } from '../../public/js/renderer.js';
import { HelmController } from '../../public/js/controls-helm.js';
import { WeaponsController } from '../../public/js/controls-weapons.js';
import { collectTargetCandidates } from '../../public/js/gunnery-targeting.js';

describe('Slice 9 — Multi-Ship HUD, Edge Indicators & Minimap TGT', () => {
  let origDoc;

  beforeEach(() => {
    origDoc = globalThis.document;
  });

  afterEach(() => {
    globalThis.document = origDoc;
  });

  it('projects multiple ships with proximity scaling and TGT amber highlight', () => {
    const renderer = new SpaceRenderer(null);
    const myShip = { id: 'alpha_1', team: 'alpha_1', alliance: 'alpha', pos: { x: 0, y: 0, z: 0 }, angle: 0 };
    const ally = { id: 'alpha_2', team: 'alpha_2', alliance: 'alpha', pos: { x: 0, y: 1000, z: 0 } };
    const closeHostile = { id: 'omega_1', team: 'omega_1', alliance: 'omega', pos: { x: 1000, y: 0, z: 0 } };
    const farDesignated = { id: 'omega_2', team: 'omega_2', alliance: 'omega', pos: { x: 7000, y: 0, z: 0 } };

    const edges = renderer.projectShipsToViewportEdges(
      myShip,
      [myShip, ally, closeHostile, farDesignated],
      'omega_2',
      { width: 1280, height: 720 }
    );

    expect(edges).toHaveLength(3);
    const allyEdge = edges.find((e) => e.shipId === 'alpha_2');
    const closeEdge = edges.find((e) => e.shipId === 'omega_1');
    const tgtEdge = edges.find((e) => e.shipId === 'omega_2');

    expect(allyEdge.color).toBe('#38bdf8');
    expect(closeEdge.color).toBe('#f43f5e');
    expect(closeEdge.scale).toBeCloseTo(1.35, 2);
    expect(closeEdge.opacity).toBeCloseTo(0.95, 2);

    expect(tgtEdge.color).toBe('#fbbf24');
    expect(tgtEdge.isDesignated).toBe(true);
    expect(tgtEdge.tag).toBe('TGT');
    expect(tgtEdge.scale).toBeCloseTo(0.65, 2);
    expect(tgtEdge.opacity).toBeGreaterThanOrEqual(0.75);
  });

  it('updates #helm-enemy-status with LOCK:, AUTO: CLOSEST, and NO SIGNAL + disables ENEMY orient buttons', () => {
    const statusEl = { textContent: '' };
    const card = { classList: { add() {}, remove() {} } };
    const btnTarget = { disabled: false, classList: { toggle() {} } };

    globalThis.document = {
      getElementById: (id) => (id === 'helm-enemy-vector' ? card : id === 'helm-enemy-status' ? statusEl : null),
      querySelectorAll: () => [btnTarget],
      addEventListener: () => {},
    };

    const helm = new HelmController(() => {});
    const ship = { id: 'alpha_1', alliance: 'alpha', pos: { x: 0, y: 0, z: 0 }, angle: 0, vel: { x: 0, y: 0, z: 0 } };
    const enemy = { id: 'omega_1', name: 'KRS VANGUARD', alliance: 'omega', pos: { x: 1500, y: 0, z: 0 }, angle: 0, vel: { x: 0, y: 0, z: 0 } };

    helm.updateEnemyVector(ship, enemy, 'LOCK');
    expect(statusEl.textContent).toBe('LOCK: KRS VANGUARD');
    expect(btnTarget.disabled).toBe(false);

    helm.updateEnemyVector(ship, enemy, 'AUTO');
    expect(statusEl.textContent).toBe('AUTO: CLOSEST');
    expect(btnTarget.disabled).toBe(false);

    helm.updateEnemyVector({ ...ship, targetAvailable: false }, null, 'NONE');
    expect(statusEl.textContent).toBe('NO SIGNAL');
    expect(btnTarget.disabled).toBe(true);
  });

  it('draws TGT diamond on renderArenaMiniMap and collects all hostile ships in collectTargetCandidates', () => {
    const calls = [];
    const ctx = {
      save() {}, restore() {}, clearRect() {}, beginPath() {}, closePath() {},
      moveTo() {}, lineTo() {}, arc() {}, fill() {}, stroke() {}, fillRect() {},
      translate() {}, rotate() {}, setLineDash() {},
      strokeRect(...args) { calls.push(['strokeRect', ...args]); },
      fillText(...args) { calls.push(['fillText', ...args]); },
      fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: '', textBaseline: '',
    };
    const canvas = { width: 160, height: 160, getContext: () => ctx };
    const snapshot = {
      sector: { arenaRadius: 7875 },
      ships: {
        alpha_1: { id: 'alpha_1', alliance: 'alpha', pos: { x: -1000, y: 0, z: 0 }, angle: 0, designatedTargetId: 'omega_2', visibleHostileIds: ['omega_1', 'omega_2'] },
        alpha_2: { id: 'alpha_2', alliance: 'alpha', pos: { x: -1000, y: 500, z: 0 }, angle: 0 },
        omega_1: { id: 'omega_1', alliance: 'omega', pos: { x: 1000, y: 0, z: 0 }, angle: 0, hullHp: 1000, maxHullHp: 1000 },
        omega_2: { id: 'omega_2', alliance: 'omega', pos: { x: 1000, y: 500, z: 0 }, angle: 0, hullHp: 1000, maxHullHp: 1000 },
      },
    };

    SpaceRenderer.renderArenaMiniMap(canvas, snapshot, 'alpha_1');
    expect(calls.some((c) => c[0] === 'strokeRect')).toBe(true);
    expect(calls.some((c) => c[0] === 'fillText' && c[1] === 'TGT')).toBe(true);

    const cands = collectTargetCandidates(snapshot, 'alpha_1').filter((c) => c.type === 'enemy');
    expect(cands.map((c) => c.id).sort()).toEqual(['omega_1', 'omega_2']);
  });

  it('flashes #weapons-lock-lost-notice in red with no background and hides after 1 second', () => {
    vi.useFakeTimers();
    try {
      const classes = new Set(['weapons-lock-lost-notice', 'hidden']);
      const noticeEl = {
        textContent: '',
        style: {},
        offsetWidth: 0,
        classList: {
          add(c) { classes.add(c); },
          remove(c) { classes.delete(c); },
          contains(c) { return classes.has(c); },
        },
      };
      globalThis.document = {
        getElementById: (id) => (id === 'weapons-lock-lost-notice' ? noticeEl : null),
        addEventListener: () => {},
      };

      const weapons = new WeaponsController(() => {});
      weapons.triggerLockLostNotice();
      expect(noticeEl.classList.contains('hidden')).toBe(false);
      expect(noticeEl.textContent).toBe('TARGET LOCK LOST');

      vi.advanceTimersByTime(999);
      expect(noticeEl.classList.contains('hidden')).toBe(false);

      vi.advanceTimersByTime(1);
      expect(noticeEl.classList.contains('hidden')).toBe(true);

      const css = readFileSync(join(process.cwd(), 'public/css/style.css'), 'utf8');
      expect(css).toContain('.weapons-lock-lost-notice');
      expect(css).toContain('background: transparent;');
      expect(css).toContain('color: #ef4444;');
    } finally {
      vi.useRealTimers();
    }
  });
});
