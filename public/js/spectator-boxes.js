/**
 * BROADSIDE HYPERION — Spectator Engagement Telemetry Boxes & Overlay
 *
 * Renders pinned side-anchored telemetry cards for currently engaging ships
 * along with gunnery-style reticle brackets and 2-segment elbowed leader lines.
 */

import {
  buildTargetBoxLayoutConfig,
  placeTargetBox,
  repackTargetBoxSide,
  planTargetBoxRearrangement,
  placeTargetBoxOnSide,
} from './target-box-layout.js';
import { hullCap } from '../../shared/hulls/hull-registry.js';

/** Class tag badge text: registry `ui.classTag`; unknown hulls keep the raw uppercased string. */
function formatHullClassTag(hullClass) {
  const raw = typeof hullClass === 'string' ? hullClass.toUpperCase() : '';
  return hullCap(hullClass, 'ui.classTag', raw);
}

export const ALLIANCE_COLORS = {
  alpha: '#38bdf8',
  omega: '#f87171',
  gamma: '#34d399',
  delta: '#fbbf24',
  epsilon: '#c084fc',
  zeta: '#fb923c',
};

const QUADRANT_KEYS = ['fore', 'aft', 'port', 'starboard'];
const DEFAULT_BOX_HEIGHT_SHIELDED = 104;
const DEFAULT_BOX_HEIGHT_SHIELDLESS = 98;
const DEFAULT_HUD_OBSTACLE = { left: 12, top: 12, width: 440, height: 104 };

function isShipOverheated(ship) {
  if (!ship) return false;
  if (ship.overheated) return true;
  const t = ship.thermal;
  if (t && (
    t.mainDrive?.overheated ||
    t.laser?.overheated ||
    t.railgun?.overheated ||
    t.torpedo?.overheated ||
    t.flak?.overheated ||
    t.shields?.overheated
  )) {
    return true;
  }
  const w = ship.weapons;
  if (w && (w.overheated || w.railgunOverheated || w.torpedoOverheated || w.flakOverheated)) {
    return true;
  }
  return false;
}

/**
 * Extracts normalized telemetry card data for a ship snapshot.
 *
 * @param {object} ship
 * @returns {{
 *   id: string,
 *   name: string,
 *   alliance: string,
 *   hullClass: string,
 *   hullPct: number,
 *   hullHp: number,
 *   maxHullHp: number,
 *   hasShields: boolean,
 *   shieldPct: number,
 *   shieldsOnline: boolean,
 *   armor: number,
 *   weaponsOnline: boolean,
 *   overheated: boolean,
 *   statusTag: string
 * }}
 */
export function buildSpectatorShipCardData(ship) {
  const s = ship || {};
  const id = String(s.id ?? s.team ?? 'unknown');
  const alliance = String(s.alliance || s.team || s.id || 'alpha').toLowerCase();
  const hullClass = String(s.hullClass || 'nebulon_b').toLowerCase();
  const name = String(s.name || id.toUpperCase());

  const maxHullHp = Math.max(1, Math.round(Number(s.maxHullHp) || 1000));
  const rawHullHp = s.hullHp !== undefined && s.hullHp !== null ? Number(s.hullHp) : maxHullHp;
  const hullHp = Math.max(0, Math.round(Number.isFinite(rawHullHp) ? rawHullHp : 0));
  const hullPct = Math.max(0, Math.min(100, Math.round((hullHp / maxHullHp) * 100)));
  const armor = Math.max(0, Math.round(Number(s.armor) || 0));

  const shieldsObj = s.shields;
  const explicitNoShields = s.hasShields === false || shieldsObj?.hasShields === false;
  const hpSource = shieldsObj?.hp && typeof shieldsObj.hp === 'object' ? shieldsObj.hp : shieldsObj;
  const maxHpSource = shieldsObj?.maxHp && typeof shieldsObj.maxHp === 'object' ? shieldsObj.maxHp : null;

  const totalShieldMaxFromQuads = maxHpSource
    ? Object.values(maxHpSource).reduce((sum, v) => sum + (Number.isFinite(v) && v > 0 ? v : 0), 0)
    : 0;
  const totalShieldMax = totalShieldMaxFromQuads > 0
    ? totalShieldMaxFromQuads
    : (Number.isFinite(s.maxShieldHp) && s.maxShieldHp > 0 ? s.maxShieldHp : 0);

  const anyPositiveShieldVal = hpSource && typeof hpSource === 'object'
    ? Object.values(hpSource).some((v) => typeof v === 'number' && v > 0)
    : false;

  const hasShields = !explicitNoShields && (
    shieldsObj?.hasShields === true ||
    totalShieldMax > 0 ||
    anyPositiveShieldVal
  );

  let shieldPct = 0;
  if (hasShields) {
    const hasQuads = hpSource && typeof hpSource === 'object' && QUADRANT_KEYS.some((q) => typeof hpSource[q] === 'number');
    const totalHp = hasQuads
      ? QUADRANT_KEYS.reduce((sum, q) => sum + Math.max(0, Number(hpSource[q]) || 0), 0)
      : (hpSource && typeof hpSource === 'object'
        ? Object.values(hpSource).reduce((sum, v) => sum + (typeof v === 'number' && v > 0 ? v : 0), 0)
        : 0);
    const denom = totalShieldMax > 0
      ? totalShieldMax
      : (hasQuads ? QUADRANT_KEYS.length * 100 : Math.max(100, totalHp));
    shieldPct = denom > 0 ? Math.max(0, Math.min(100, Math.round((totalHp / denom) * 100))) : 0;
  }

  let shieldsOnline = false;
  if (hasShields) {
    if (typeof s.shieldsOnline === 'boolean') {
      shieldsOnline = s.shieldsOnline;
    } else if (typeof shieldsObj?.online === 'boolean') {
      shieldsOnline = shieldsObj.online;
    } else if (shieldsObj?.online && typeof shieldsObj.online === 'object') {
      shieldsOnline = Object.values(shieldsObj.online).some(Boolean);
    } else {
      shieldsOnline = shieldPct > 0;
    }
  }

  const weaponsOnline = s.weaponsOnline !== false;
  const overheated = isShipOverheated(s);

  let statusTag = 'ENGAGED';
  if (hullPct < 30 || s.destroyed || hullHp <= 0) {
    statusTag = 'CRITICAL';
  } else if (!weaponsOnline) {
    statusTag = 'WEAPONS DOWN';
  } else if (hasShields && (!shieldsOnline || shieldPct <= 0)) {
    statusTag = 'SHIELDS DOWN';
  } else if (overheated) {
    statusTag = 'OVERHEAT';
  }

  return {
    id,
    name,
    alliance,
    hullClass,
    hullPct,
    hullHp,
    maxHullHp,
    hasShields,
    shieldPct,
    shieldsOnline,
    armor,
    weaponsOnline,
    overheated,
    statusTag,
  };
}

/**
 * Draws gunnery-style reticle brackets and 2-segment elbowed leader lines
 * connecting each engaging ship on screen to its edge telemetry card.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} width
 * @param {number} height
 * @param {Array<{ shipScreenX: number, shipScreenY: number, boxRect: { left: number, top: number, width: number, height: number }, color?: string, alliance?: string, side?: string, screenRadius?: number }>} links
 */
export function drawSpectatorEngagementOverlay(ctx, width, height, links = []) {
  if (!ctx) return;
  ctx.clearRect(0, 0, width, height);
  if (!Array.isArray(links) || links.length === 0) return;

  for (const link of links) {
    if (!link) continue;
    const sx = link.shipScreenX;
    const sy = link.shipScreenY;
    const rect = link.boxRect;
    if (!Number.isFinite(sx) || !Number.isFinite(sy)) continue;
    if (!rect || !(rect.width > 0) || !(rect.height > 0)) continue;

    const color = link.color || ALLIANCE_COLORS[link.alliance] || '#38bdf8';
    const r = Math.max(18, Math.min(44, Number.isFinite(link.screenRadius) && link.screenRadius > 0 ? link.screenRadius : 24));
    const arm = Math.max(6, Math.round(r * 0.42));

    ctx.save?.();
    if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);

    // Corner reticle brackets around the projected ship position
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    // Top-left
    ctx.moveTo(sx - r, sy - r + arm);
    ctx.lineTo(sx - r, sy - r);
    ctx.lineTo(sx - r + arm, sy - r);
    // Top-right
    ctx.moveTo(sx + r - arm, sy - r);
    ctx.lineTo(sx + r, sy - r);
    ctx.lineTo(sx + r, sy - r + arm);
    // Bottom-right
    ctx.moveTo(sx + r, sy + r - arm);
    ctx.lineTo(sx + r, sy + r);
    ctx.lineTo(sx + r - arm, sy + r);
    // Bottom-left
    ctx.moveTo(sx - r + arm, sy + r);
    ctx.lineTo(sx - r, sy + r);
    ctx.lineTo(sx - r, sy + r - arm);
    ctx.stroke();

    // 2-segment elbowed leader line (start -> midX -> boxEdge)
    const isLeftBox = link.side === 'left' || (!link.side && rect.left + rect.width * 0.5 < sx);
    const endX = isLeftBox ? rect.left + rect.width : rect.left;
    const endY = Math.max(rect.top + 8, Math.min(rect.top + rect.height - 8, sy));

    const dx = endX - sx;
    const dy = endY - sy;
    const dist = Math.hypot(dx, dy);

    if (dist > 1) {
      const startRadius = Math.min(dist * 0.4, r + 6);
      const startX = sx + (dx / dist) * startRadius;
      const startY = sy + (dy / dist) * startRadius;
      const midX = (startX + endX) * 0.5;

      ctx.strokeStyle = color;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.lineTo(midX, startY);
      ctx.lineTo(endX, endY);
      ctx.stroke();

      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(startX, startY, 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(endX, endY, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore?.();
  }
}

function toIdSet(activeShipIds) {
  if (!activeShipIds) return new Set();
  if (activeShipIds instanceof Set) return activeShipIds;
  if (Array.isArray(activeShipIds)) return new Set(activeShipIds);
  return new Set();
}

function getShipList(shipsContainer) {
  if (!shipsContainer) return [];
  if (Array.isArray(shipsContainer)) {
    return shipsContainer.filter(Boolean);
  }
  return Object.entries(shipsContainer).map(([key, ship]) => {
    if (!ship) return null;
    return ship.id !== undefined ? ship : { ...ship, id: key };
  }).filter(Boolean);
}

const TEAM_ORDER = ['alpha', 'omega', 'sigma'];
const TEAM_REGION_GAP = 8;

/** Team (alliance) key of a ship: explicit alliance, else the id prefix (`omega_2` -> `omega`). */
export function getSpectatorTeamKey(ship) {
  if (!ship) return 'alpha';
  if (typeof ship.alliance === 'string' && ship.alliance) return ship.alliance.toLowerCase();
  const id = String(ship.id ?? ship.team ?? '');
  return (id.split('_')[0] || 'alpha').toLowerCase();
}

/**
 * Team grouping for the spectator cards, or null when the boxes should not be grouped
 * (free-for-all, a single team, or more teams than there are screen regions).
 * 2 teams: left side / right side. 3 teams: top-left / top-right / bottom-left.
 *
 * @returns {{ key: string, regionOf: Map<string, { id: string, side: 'left'|'right', half: 'full'|'top'|'bottom' }> }|null}
 */
export function computeSpectatorTeamRegions(snapshot) {
  if (!snapshot || snapshot.matchMode === 'ffa') return null;
  const teams = new Set();
  for (const ship of getShipList(snapshot.ships)) teams.add(getSpectatorTeamKey(ship));
  if (teams.size < 2 || teams.size > 3) return null;
  const ordered = [...teams].sort((a, b) => {
    const ia = TEAM_ORDER.indexOf(a);
    const ib = TEAM_ORDER.indexOf(b);
    if (ia !== ib) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    return a < b ? -1 : a > b ? 1 : 0;
  });
  const slots = ordered.length === 2
    ? [{ side: 'left', half: 'full' }, { side: 'right', half: 'full' }]
    : [{ side: 'left', half: 'top' }, { side: 'right', half: 'top' }, { side: 'left', half: 'bottom' }];
  const regionOf = new Map();
  ordered.forEach((team, i) => regionOf.set(team, { id: `${slots[i].side}-${slots[i].half}`, ...slots[i] }));
  return { key: ordered.join('|'), regionOf };
}

function statusClassForTag(statusTag) {
  if (statusTag === 'CRITICAL') return 'status-critical';
  if (statusTag === 'OVERHEAT') return 'status-overheat';
  if (statusTag === 'WEAPONS DOWN' || statusTag === 'SHIELDS DOWN') return 'status-down';
  return 'status-engaged';
}

/**
 * Manages pinned non-overlapping DOM telemetry cards and leader-line canvas overlay
 * for active spectator engagements.
 */
export class SpectatorEngagementBoxes {
  /**
   * @param {{ container?: HTMLElement|null, canvas?: HTMLCanvasElement|null, doc?: Document|null, hudCornerEl?: HTMLElement|null, obstacles?: Array<object>|null }} [opts]
   */
  constructor(opts = {}) {
    const doc = opts.doc ?? (typeof document !== 'undefined' ? document : null);
    this.doc = doc;
    this.container = opts.container !== undefined
      ? opts.container
      : (doc?.getElementById?.('spectate-engagement-boxes') ?? null);
    this.canvas = opts.canvas !== undefined
      ? opts.canvas
      : (doc?.getElementById?.('spectate-engagement-canvas') ?? null);
    this.hudCornerEl = opts.hudCornerEl !== undefined
      ? opts.hudCornerEl
      : (doc?.querySelector?.('.spectate-corner-stack') ?? doc?.getElementById?.('spectate-hud-corner') ?? null);
    this.customObstacles = Array.isArray(opts.obstacles) ? opts.obstacles : null;

    this.boxes = new Map();
    this._layoutSize = null;
    this._rearrangePending = false;
  }

  _getObstacles(viewportRect) {
    if (this.customObstacles) return this.customObstacles;
    const cornerRect = this.hudCornerEl?.getBoundingClientRect?.();
    if (cornerRect && cornerRect.width > 0 && cornerRect.height > 0) {
      const vpLeft = viewportRect?.left ?? 0;
      const vpTop = viewportRect?.top ?? 0;
      return [{
        left: Math.max(0, cornerRect.left - vpLeft),
        top: Math.max(0, cornerRect.top - vpTop),
        width: cornerRect.width,
        height: cornerRect.height,
      }];
    }
    return [DEFAULT_HUD_OBSTACLE];
  }

  _getLayoutConfig(width, height, viewportRect) {
    const boxWidth = width <= 1100 ? 212 : 228;
    return buildTargetBoxLayoutConfig({
      width,
      height,
      boxWidth,
      obstacles: this._getObstacles(viewportRect),
      rightAnchorX: width - 12,
    });
  }

  _getRegionLayoutConfig(region, width, height, viewportRect) {
    const base = this._getLayoutConfig(width, height, viewportRect);
    const half = width / 2;
    const midY = height / 2;
    const extra = [
      // Block the other side of the screen entirely.
      region.side === 'left'
        ? { left: half, top: 0, width: width - half, height }
        : { left: 0, top: 0, width: half, height },
    ];
    // Obstacles are padded by the layout gap, so these leave about 2 * gap between regions.
    if (region.half === 'top') {
      extra.push({ left: region.side === 'left' ? 0 : half, top: midY + TEAM_REGION_GAP / 2, width: half, height: height });
    } else if (region.half === 'bottom') {
      extra.push({ left: region.side === 'left' ? 0 : half, top: -height, width: half, height: height + midY - TEAM_REGION_GAP / 2 });
    }
    return buildTargetBoxLayoutConfig({
      width,
      height,
      boxWidth: base.boxWidth,
      obstacles: [...base.obstacles, ...extra],
      rightAnchorX: base.rightAnchorX,
    });
  }

  _boxRecords(regionId) {
    const out = [];
    for (const v of this.boxes.values()) {
      if (regionId !== undefined && v.regionId !== regionId) continue;
      out.push({
        key: v.key,
        side: v.side,
        column: v.column,
        top: v.top,
        left: v.left,
        height: v.height,
      });
    }
    return out;
  }

  _applyBoxPosition(view, side, column, top, left) {
    view.side = side;
    view.column = column;
    view.top = top;
    view.left = left;
    if (view.el?.style) {
      view.el.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
    }
  }

  _createBoxView(cardData) {
    const view = {
      key: cardData.id,
      side: 'right',
      column: 0,
      top: 12,
      left: 12,
      width: 228,
      height: cardData.hasShields ? DEFAULT_BOX_HEIGHT_SHIELDED : DEFAULT_BOX_HEIGHT_SHIELDLESS,
      allianceClass: null,
      team: null,
      regionId: null,
      statusClass: null,
      el: null,
      refs: {},
    };

    const doc = this.doc;
    if (!doc || typeof doc.createElement !== 'function') return view;

    const mk = (tag, classes, text) => {
      const node = doc.createElement(tag);
      for (const c of classes) node.classList?.add(c);
      if (text != null) node.textContent = text;
      return node;
    };

    const el = mk('div', ['spectate-ship-box', 'glass-card']);
    if (el.dataset) el.dataset.shipId = cardData.id;

    const header = mk('div', ['spectate-ship-box-header']);
    const nameEl = mk('span', ['spectate-ship-name'], cardData.name);
    const badgeEl = mk('span', ['spectate-ship-badge'], `${cardData.alliance.toUpperCase()} ${formatHullClassTag(cardData.hullClass)}`);
    header.appendChild(nameEl);
    header.appendChild(badgeEl);

    const body = mk('div', ['spectate-ship-body']);

    const hullRow = mk('div', ['spectate-ship-meter-row']);
    const hullLabel = mk('span', ['spectate-ship-meter-label'], 'HULL');
    const hullTrack = mk('div', ['meter-track', 'spectate-ship-meter-track']);
    const hullBar = mk('div', ['meter-fill', 'fill-hull']);
    hullTrack.appendChild(hullBar);
    const hullVal = mk('span', ['spectate-ship-meter-val'], `${cardData.hullPct}%`);
    hullRow.appendChild(hullLabel);
    hullRow.appendChild(hullTrack);
    hullRow.appendChild(hullVal);

    const shieldRow = mk('div', ['spectate-ship-meter-row']);
    const shieldLabel = mk('span', ['spectate-ship-meter-label'], 'SHLD');
    const shieldTrack = mk('div', ['meter-track', 'spectate-ship-meter-track']);
    const shieldBar = mk('div', ['meter-fill', 'fill-shield']);
    shieldTrack.appendChild(shieldBar);
    const shieldVal = mk('span', ['spectate-ship-meter-val'], `${cardData.shieldPct}%`);
    shieldRow.appendChild(shieldLabel);
    shieldRow.appendChild(shieldTrack);
    shieldRow.appendChild(shieldVal);

    const noShieldsEl = mk('div', ['spectate-ship-noshields', 'hidden'], `NO SHIELDS / ARMOR ${cardData.armor}`);

    const footer = mk('div', ['spectate-ship-footer']);
    const hpDetailEl = mk('span', ['spectate-ship-hp-detail'], `${cardData.hullHp}/${cardData.maxHullHp}`);
    const statusEl = mk('span', ['spectate-ship-status'], cardData.statusTag);
    footer.appendChild(hpDetailEl);
    footer.appendChild(statusEl);

    body.appendChild(hullRow);
    body.appendChild(shieldRow);
    body.appendChild(noShieldsEl);
    body.appendChild(footer);

    el.appendChild(header);
    el.appendChild(body);

    view.el = el;
    view.refs = {
      nameEl,
      badgeEl,
      hullBar,
      hullVal,
      shieldRow,
      shieldBar,
      shieldVal,
      noShieldsEl,
      hpDetailEl,
      statusEl,
    };
    return view;
  }

  _syncBoxView(view, cardData) {
    const measuredH = view.el?.getBoundingClientRect?.().height;
    if (measuredH > 0) {
      view.height = measuredH;
    } else {
      view.height = cardData.hasShields ? DEFAULT_BOX_HEIGHT_SHIELDED : DEFAULT_BOX_HEIGHT_SHIELDLESS;
    }

    const nextAllianceClass = `alliance-${cardData.alliance}`;
    if (view.el && view.allianceClass !== nextAllianceClass) {
      if (view.allianceClass) view.el.classList?.remove(view.allianceClass);
      view.el.classList?.add(nextAllianceClass);
      view.allianceClass = nextAllianceClass;
    }

    const r = view.refs;
    if (!r) return;

    if (r.nameEl && r.nameEl.textContent !== cardData.name) {
      r.nameEl.textContent = cardData.name;
    }
    const badgeText = `${cardData.alliance.toUpperCase()} ${formatHullClassTag(cardData.hullClass)}`;
    if (r.badgeEl && r.badgeEl.textContent !== badgeText) {
      r.badgeEl.textContent = badgeText;
    }

    if (r.hullBar?.style) {
      r.hullBar.style.width = `${cardData.hullPct}%`;
    }
    const hullText = `${cardData.hullPct}%`;
    if (r.hullVal && r.hullVal.textContent !== hullText) {
      r.hullVal.textContent = hullText;
    }

    if (cardData.hasShields) {
      r.shieldRow?.classList?.remove('hidden');
      r.noShieldsEl?.classList?.add('hidden');
      if (r.shieldBar?.style) {
        r.shieldBar.style.width = `${cardData.shieldPct}%`;
      }
      const shieldText = cardData.shieldsOnline ? `${cardData.shieldPct}%` : 'OFF';
      if (r.shieldVal && r.shieldVal.textContent !== shieldText) {
        r.shieldVal.textContent = shieldText;
      }
    } else {
      r.shieldRow?.classList?.add('hidden');
      r.noShieldsEl?.classList?.remove('hidden');
      const noShieldText = `NO SHIELDS / ARMOR ${cardData.armor}`;
      if (r.noShieldsEl && r.noShieldsEl.textContent !== noShieldText) {
        r.noShieldsEl.textContent = noShieldText;
      }
    }

    const detailText = `${cardData.hullHp}/${cardData.maxHullHp}`;
    if (r.hpDetailEl && r.hpDetailEl.textContent !== detailText) {
      r.hpDetailEl.textContent = detailText;
    }

    if (r.statusEl) {
      if (r.statusEl.textContent !== cardData.statusTag) {
        r.statusEl.textContent = cardData.statusTag;
      }
      const nextStatusClass = statusClassForTag(cardData.statusTag);
      if (view.statusClass !== nextStatusClass) {
        if (view.statusClass) r.statusEl.classList?.remove(view.statusClass);
        r.statusEl.classList?.add(nextStatusClass);
        view.statusClass = nextStatusClass;
      }
    }
  }

  _removeBoxView(view) {
    if (!view) return;
    if (view.el) {
      if (typeof view.el.remove === 'function') {
        view.el.remove();
      } else if (this.container && typeof this.container.removeChild === 'function') {
        this.container.removeChild(view.el);
      }
    }
    this.boxes.delete(view.key);
    this._rearrangePending = true;
  }

  _drawCanvas(width, height, links) {
    const canvas = this.canvas;
    if (!canvas || typeof canvas.getContext !== 'function') return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
      ? Math.max(1, Math.min(2, window.devicePixelRatio))
      : 1;
    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);
    if (canvas.width !== targetW) canvas.width = targetW;
    if (canvas.height !== targetH) canvas.height = targetH;

    if (typeof ctx.setTransform === 'function') {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    drawSpectatorEngagementOverlay(ctx, width, height, links);
  }

  /**
   * Clears all rendered telemetry boxes and leader-line canvas.
   */
  clear() {
    for (const view of Array.from(this.boxes.values())) {
      this._removeBoxView(view);
    }
    this.boxes.clear();
    this._rearrangePending = false;

    const canvas = this.canvas;
    if (canvas && typeof canvas.getContext === 'function') {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        if (typeof ctx.setTransform === 'function') ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width || 1280, canvas.height || 720);
      }
    }
  }

  /**
   * Updates telemetry cards and canvas leader lines for the current frame.
   *
   * @param {object|null} snapshot
   * @param {object|null} engagementState
   * @param {object|null} renderer
   * @param {{ width?: number, height?: number, left?: number, top?: number }|null} [viewportRect]
   * @param {number} [nowMs]
   * @returns {Array<object>} Rendered link descriptors
   */
  update(snapshot, engagementState, renderer, viewportRect = null, nowMs = 0) {
    void nowMs;
    const isReplay = Boolean(
      snapshot?.replayActive ||
      (snapshot?.replayFrame && snapshot.replayFrame.isReplay) ||
      snapshot?.isReplay
    );
    if (!snapshot || isReplay || snapshot.state === 'gameover' || !engagementState?.hasEngagements) {
      this.clear();
      return [];
    }

    const activeIds = toIdSet(engagementState.activeShipIds);
    if (activeIds.size === 0) {
      this.clear();
      return [];
    }

    const width = Math.max(1, Number(viewportRect?.width) || renderer?.width || this.canvas?.clientWidth || 1280);
    const height = Math.max(1, Number(viewportRect?.height) || renderer?.height || this.canvas?.clientHeight || 720);
    const vp = { width, height, left: viewportRect?.left ?? 0, top: viewportRect?.top ?? 0 };
    const cfg = this._getLayoutConfig(width, height, vp);

    const teams = computeSpectatorTeamRegions(snapshot);
    const teamKey = teams ? teams.key : 'none';
    const regionCfgs = new Map();
    const regionCfg = (region) => {
      let c = regionCfgs.get(region.id);
      if (!c) {
        c = this._getRegionLayoutConfig(region, width, height, vp);
        regionCfgs.set(region.id, c);
      }
      return c;
    };
    const sizeChanged = Boolean(this._layoutSize && (this._layoutSize.w !== width || this._layoutSize.h !== height));
    const teamsChanged = this._teamLayoutKey !== undefined && this._teamLayoutKey !== teamKey;
    this._teamLayoutKey = teamKey;

    if (teams && (sizeChanged || teamsChanged)) {
      // Re-place every box inside its team's region, keeping the current top-to-bottom order.
      const ordered = [...this.boxes.values()].sort((a, b) => a.top - b.top);
      const placedByRegion = new Map();
      for (const v of this.boxes.values()) v.regionId = null;
      for (const v of ordered) {
        const region = teams.regionOf.get(v.team) || teams.regionOf.values().next().value;
        const list = placedByRegion.get(region.id) || [];
        const c = regionCfg(region);
        v.width = c.boxWidth;
        const p = placeTargetBoxOnSide(list, v.height, c, region.side);
        this._applyBoxPosition(v, p.side, p.column, p.top, p.left);
        v.regionId = region.id;
        list.push({ key: v.key, side: p.side, column: p.column, top: p.top, left: p.left, height: v.height });
        placedByRegion.set(region.id, list);
      }
    } else if (!teams && teamsChanged) {
      for (const v of this.boxes.values()) v.regionId = null;
      for (const side of ['left', 'right']) {
        for (const m of repackTargetBoxSide(this._boxRecords(), side, cfg)) {
          const v = this.boxes.get(m.key);
          if (v) this._applyBoxPosition(v, m.side, m.column, m.top, m.left);
        }
      }
    } else if (!teams && sizeChanged) {
      for (const side of ['left', 'right']) {
        for (const m of repackTargetBoxSide(this._boxRecords(), side, cfg)) {
          const v = this.boxes.get(m.key);
          if (v) {
            v.width = cfg.boxWidth;
            this._applyBoxPosition(v, m.side, m.column, m.top, m.left);
          }
        }
      }
    }
    this._layoutSize = { w: width, h: height };

    const visibleEntries = [];
    for (const ship of getShipList(snapshot.ships)) {
      const id = String(ship.id ?? ship.team ?? '');
      if (!id || !activeIds.has(id)) continue;
      if (ship.destroyed || (typeof ship.hullHp === 'number' && ship.hullHp <= 0)) continue;
      if (!ship.pos || !renderer || typeof renderer.projectWorldToScreen !== 'function') continue;

      const proj = renderer.projectWorldToScreen(ship.pos, ship.radius || 90, vp);
      if (!proj || !proj.visible || !proj.inFrustum) continue;
      visibleEntries.push({ id, ship, proj });
    }

    const visibleIds = new Set(visibleEntries.map((e) => e.id));
    for (const [id, view] of Array.from(this.boxes.entries())) {
      if (!visibleIds.has(id)) {
        this._removeBoxView(view);
      }
    }

    for (const { id, ship, proj } of visibleEntries) {
      const cardData = buildSpectatorShipCardData(ship);
      let view = this.boxes.get(id);
      if (!view) {
        view = this._createBoxView(cardData);
        view.width = cfg.boxWidth;
        if (view.el && this.container && typeof this.container.appendChild === 'function') {
          if (view.el.style) view.el.style.transition = 'none';
          this.container.appendChild(view.el);
        }
        this._syncBoxView(view, cardData);
        view.team = getSpectatorTeamKey(ship);
        const region = teams ? teams.regionOf.get(view.team) : null;
        if (region) {
          const c = regionCfg(region);
          view.width = c.boxWidth;
          const placed = placeTargetBoxOnSide(this._boxRecords(region.id), view.height, c, region.side);
          view.regionId = region.id;
          this._applyBoxPosition(view, placed.side, placed.column, placed.top, placed.left);
        } else {
          view.regionId = null;
          const others = this._boxRecords().filter((r) => r.key !== id);
          const preferred = proj.screenX < cfg.width / 2 ? 'left' : 'right';
          const placed = placeTargetBox(others, view.height, cfg, preferred);
          this._applyBoxPosition(view, placed.side, placed.column, placed.top, placed.left);
        }
        if (view.el?.style) {
          void view.el.offsetWidth;
          view.el.style.transition = '';
        }
        this.boxes.set(id, view);
      } else {
        view.width = cfg.boxWidth;
        this._syncBoxView(view, cardData);
      }
    }

    if (this._rearrangePending && this.boxes.size > 0) {
      if (teams) {
        const seen = new Set();
        for (const region of teams.regionOf.values()) {
          if (seen.has(region.id)) continue;
          seen.add(region.id);
          for (const m of planTargetBoxRearrangement(this._boxRecords(region.id), regionCfg(region))) {
            const v = this.boxes.get(m.key);
            if (v) this._applyBoxPosition(v, m.side, m.column, m.top, m.left);
          }
        }
      } else {
        const plan = planTargetBoxRearrangement(this._boxRecords(), cfg);
        for (const m of plan) {
          const v = this.boxes.get(m.key);
          if (v) this._applyBoxPosition(v, m.side, m.column, m.top, m.left);
        }
      }
      this._rearrangePending = false;
    }

    const links = [];
    for (const { id, ship, proj } of visibleEntries) {
      const view = this.boxes.get(id);
      if (!view) continue;
      const alliance = String(ship.alliance || ship.team || ship.id || 'alpha').toLowerCase();
      links.push({
        key: id,
        alliance,
        color: ALLIANCE_COLORS[alliance] || '#38bdf8',
        shipScreenX: proj.screenX,
        shipScreenY: proj.screenY,
        screenRadius: proj.screenRadius,
        side: view.side,
        boxRect: {
          left: view.left,
          top: view.top,
          width: view.width || cfg.boxWidth,
          height: view.height,
        },
      });
    }

    this._drawCanvas(width, height, links);
    return links;
  }
}
