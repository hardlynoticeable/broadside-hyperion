import { describe, it, expect, vi } from 'vitest';
import { EngineerController } from '../../public/js/controls-engineer.js';

function makeCtx() {
  const texts = [];
  const ctx = {
    shadowBlur: 0,
    save: vi.fn(), restore: vi.fn(), fillRect: vi.fn(), beginPath: vi.fn(), arc: vi.fn(), stroke: vi.fn(),
    fillText: vi.fn(function (t) { texts.push({ t, fill: this.fillStyle, blur: this.shadowBlur }); }),
  };
  return { ctx, texts };
}

function makeController(ship) {
  const c = Object.create(EngineerController.prototype);
  c.gridOffsetX = 234;
  c.gridOffsetY = 120;
  c.tileSize = 58;
  c.protrusion = 50;
  c.grid = null;
  c.gridRows = 10;
  c.gridCols = 14;
  c._animTime = 1.0;
  c.ship = ship;
  c.externalSystems = [{ key: 'hyperspace', side: 'E', cells: [[1, 13], [2, 13]], label: 'HYPER' }];
  c._getBoxDims = () => null;
  c.isSystemDisabled = () => false;
  c.getComponentHealth = () => 100;
  return c;
}

describe('Engineer HELM REQ: BOOST label', () => {
  it('draws a flashing amber label on the hyperspace box without shadowBlur when requested', () => {
    const { ctx, texts } = makeCtx();
    makeController({ hyperspaceBoostRequest: true })._drawDynamicOverlays(ctx);
    const label = texts.find((x) => x.t === 'HELM REQ: BOOST');
    expect(label).toBeTruthy();
    expect(label.fill).toBe('#fbbf24');
    expect(label.blur).toBe(0);
  });

  it('draws nothing when there is no request', () => {
    const { ctx, texts } = makeCtx();
    makeController({}) ._drawDynamicOverlays(ctx);
    expect(texts.length).toBe(0);
  });
});
