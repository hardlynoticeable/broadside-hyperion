/**
 * BROADSIDE HYPERION — Star Trek TNG (Enterprise-D / LCARS) MSD Ship Info Controller
 *
 * Manages the Drydock Starship Technical Database (MSD-47) view, interactive
 * 360-degree 3D ShipViewer3D preview, Okuda performance bars, and technical dossier.
 *
 * Pure ES module, headless-safe (no-ops cleanly without DOM/createElement),
 * builds all dynamic DOM via createElement/textContent only,
 * and strictly emoji-free.
 */

import { SHIP_SPECS, getShipSpec } from './ship-specs.js';
import { ShipViewer3D } from './ship-viewer-3d.js';
import { ALLIANCE_IDS } from '../../shared/alliances/alliance-registry.js';
import { isHull, CANONICAL_HULL_IDS, canonicalHullKey } from '../../shared/hulls/hull-registry.js';

const VALID_HULLS = new Set(CANONICAL_HULL_IDS);
// Any ship id whose prefix is a real alliance ('alpha', 'alpha_2', 'sigma_3', ...) or FFA ('ship_1', ...)
const VALID_TEAMS = {
  has(id) {
    if (typeof id !== 'string') return false;
    if (/^ship_(\d+)$/.test(id)) return true;
    const m = /^([a-z]+)(?:_(\d+))?$/.exec(id);
    return Boolean(m) && ALLIANCE_IDS.includes(m[1]);
  },
};
const VALID_CATEGORIES = new Set(['all', 'hull', 'propulsion', 'armament', 'engineering']);

const BASELINE_MODULES = Object.freeze({
  helm: 'overdrive_rcs',
  weapons: 'heavy_torpedoes',
  engineer: 'standard_drones',
});

const STAT_BAR_DEFS = Object.freeze([
  { key: 'speed', label: 'MAIN DRIVE', tone: 'sky' },
  { key: 'agility', label: 'RCS AGILITY', tone: 'mint' },
  { key: 'hullArmor', label: 'HULL ARMOR', tone: 'amber' },
  { key: 'shields', label: 'SHIELD GRID', tone: 'periwinkle' },
  { key: 'firepower', label: 'FIREPOWER', tone: 'coral' },
  { key: 'engineering', label: 'POWER MATRIX', tone: 'lilac' },
]);

function formatInt(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';
  return Math.round(num).toLocaleString('en-US');
}

function formatNum(value, decimals = 1) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';
  const rounded = Math.round(num * Math.pow(10, decimals)) / Math.pow(10, decimals);
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(decimals);
}

function toDeg(rad) {
  const num = Number(rad);
  if (!Number.isFinite(num)) return '0';
  return String(Math.round((num * 180) / Math.PI));
}

function formatSignedRange(minVal, maxVal) {
  const lo = Number(minVal);
  const hi = Number(maxVal);
  const loStr = lo >= 0 ? `+${lo}` : String(lo);
  const hiStr = hi >= 0 ? `+${hi}` : String(hi);
  return `${loStr} to ${hiStr} deg`;
}

/**
 * Controller for the LCARS Starship Technical Database & 3D Model Inspector.
 */
export class DrydockShipInfoController {
  /**
   * @param {object} [options]
   * @param {Element|null} [options.root=null]
   * @param {((kind: 'open'|'close'|'select') => void)|null} [options.onSound=null]
   * @param {((isOpen: boolean) => void)|null} [options.onOpenChange=null]
   * @param {((team: 'alpha'|'omega') => { hullClass?: string, modules?: object }|null)|null} [options.getTeamLoadout=null]
   * @param {((opts: { canvas: HTMLCanvasElement|null, onStateChange: Function }) => object)|null} [options.viewerFactory=null]
   */
  constructor({
    root = null,
    onSound = null,
    onOpenChange = null,
    getTeamLoadout = null,
    viewerFactory = null,
  } = {}) {
    this.root = root || null;
    this.onSound = typeof onSound === 'function' ? onSound : null;
    this.onOpenChange = typeof onOpenChange === 'function' ? onOpenChange : null;
    this.getTeamLoadout = typeof getTeamLoadout === 'function' ? getTeamLoadout : null;
    this.viewerFactory = typeof viewerFactory === 'function' ? viewerFactory : null;

    this._open = false;
    this.hullClass = 'nebulon_b';
    this.team = 'alpha';
    this.sourceTeam = null;
    this.category = 'all';
    this.activeView = 'iso';
    this.autoRotate = true;
    this.showShields = false;
    this.showDrives = false;
    this.modules = { ...BASELINE_MODULES };

    this.viewer = null;
    this._initialized = false;
    this._syncingViewerDefaults = false;
    this._listeners = [];

    this._panel = null;
    this._lcarsWindow = null;
    this._panelTag = null;
    this._btnShipInfo = null;
    this._btnCloseShipInfo = null;
    this._contextBadge = null;
    this._canvas = null;
    this._viewportClassTag = null;
    this._viewportFallback = null;
    this._statBarsEl = null;
    this._dossierEl = null;
    this._hullPills = [];
    this._teamPills = [];
    this._viewPills = [];
    this._catPills = [];
    this._btnAutoRotate = null;
    this._btnShields = null;
    this._btnDrives = null;
  }

  /**
   * Attaches a DOM event listener and records an unbind handle for destroy().
   * @private
   */
  _trackListener(target, type, handler, options) {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, handler, options);
    this._listeners.push(() => {
      target.removeEventListener?.(type, handler, options);
    });
  }

  /**
   * Resolves a DOM element by selector or ID from root first, then document.
   * @private
   */
  _findById(id) {
    if (this.root?.id === id) return this.root;
    return this.root?.querySelector?.(`#${id}`) || document.getElementById?.(id) || null;
  }

  /**
   * Initializes DOM bindings cleanly and idempotently. Headless-safe.
   *
   * @returns {boolean}
   */
  init() {
    if (this._initialized) return false;
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      return false;
    }

    const panel = this._findById('lcars-ship-info-panel');
    if (!panel) return false;

    this._panel = panel;
    this._lcarsWindow = this.root?.querySelector?.('.lcars-window') || document.querySelector?.('.lcars-window') || null;
    this._panelTag = this._findById('lcars-panel-tag');
    this._btnShipInfo = this._findById('btn-ship-info');
    this._btnCloseShipInfo = this._findById('btn-close-ship-info');
    this._contextBadge = this._findById('msd-loadout-context');
    this._canvas = this._findById('ship-info-canvas');
    this._viewportClassTag = this._findById('msd-viewport-class-tag');
    this._viewportFallback = this._findById('msd-viewport-fallback');
    this._statBarsEl = this._findById('msd-stat-bars');
    this._dossierEl = this._findById('msd-dossier-body');

    this._hullPills = Array.from(panel.querySelectorAll?.('.lcars-msd-hull-pill') || []);
    if (this._hullPills.length > 0 && !this._hullPills.some((p) => isHull(p.dataset?.msdHull, 'galactica'))) {
      const hullGroup = this._hullPills[0].parentNode;
      if (hullGroup && typeof hullGroup.appendChild === 'function') {
        const galPill = document.createElement('button');
        galPill.className = 'lcars-msd-pill lcars-msd-hull-pill';
        galPill.type = 'button';
        galPill.dataset.msdHull = 'galactica';
        galPill.textContent = 'GALACTICA (BATTLESTAR)';
        hullGroup.appendChild(galPill);
        this._hullPills.push(galPill);
      }
    }
    if (this._hullPills.length > 0 && !this._hullPills.some((p) => isHull(p.dataset?.msdHull, 'nx01'))) {
      const hullGroup = this._hullPills[0].parentNode;
      if (hullGroup && typeof hullGroup.appendChild === 'function') {
        const nxPill = document.createElement('button');
        nxPill.className = 'lcars-msd-pill lcars-msd-hull-pill';
        nxPill.type = 'button';
        nxPill.dataset.msdHull = 'nx01';
        nxPill.textContent = 'ENTERPRISE (NX-01)';
        hullGroup.appendChild(nxPill);
        this._hullPills.push(nxPill);
      }
    }
    this._teamPills = Array.from(panel.querySelectorAll?.('.lcars-msd-team-pill') || []);
    this._viewPills = Array.from(panel.querySelectorAll?.('.lcars-msd-view-pill') || []);
    this._catPills = Array.from(panel.querySelectorAll?.('.lcars-msd-cat-pill') || []);

    this._btnAutoRotate = this._findById('btn-msd-autorotate');
    this._btnShields = this._findById('btn-msd-shields');
    this._btnDrives = this._findById('btn-msd-drives');

    for (const pill of this._hullPills) {
      this._trackListener(pill, 'click', (e) => {
        e?.preventDefault?.();
        this.setHull(pill.dataset?.msdHull);
      });
    }

    for (const pill of this._teamPills) {
      this._trackListener(pill, 'click', (e) => {
        e?.preventDefault?.();
        this.setTeam(pill.dataset?.msdTeam);
      });
    }

    for (const pill of this._viewPills) {
      this._trackListener(pill, 'click', (e) => {
        e?.preventDefault?.();
        this.setViewPreset(pill.dataset?.msdView);
      });
    }

    for (const pill of this._catPills) {
      this._trackListener(pill, 'click', (e) => {
        e?.preventDefault?.();
        this.setCategory(pill.dataset?.msdCat);
      });
    }

    if (this._btnAutoRotate) {
      this._trackListener(this._btnAutoRotate, 'click', (e) => {
        e?.preventDefault?.();
        this.setAutoRotate(!this.autoRotate);
      });
    }

    if (this._btnShields) {
      this._trackListener(this._btnShields, 'click', (e) => {
        e?.preventDefault?.();
        this.setShowShields(!this.showShields);
      });
    }

    if (this._btnDrives) {
      this._trackListener(this._btnDrives, 'click', (e) => {
        e?.preventDefault?.();
        this.setShowDrives(!this.showDrives);
      });
    }

    if (this._btnCloseShipInfo) {
      this._trackListener(this._btnCloseShipInfo, 'click', (e) => {
        e?.preventDefault?.();
        this.close();
      });
    }

    const handleEscape = (e) => {
      if (!this._open || e?.key !== 'Escape') return;
      e.preventDefault?.();
      e.stopPropagation?.();
      e.stopImmediatePropagation?.();
      this.close();
    };

    this._trackListener(this._panel, 'keydown', handleEscape);
    this._trackListener(document, 'keydown', handleEscape);

    this._initialized = true;
    return true;
  }

  /**
   * Returns whether the MSD panel is currently open.
   *
   * @returns {boolean}
   */
  isOpen() {
    return this._open;
  }

  /**
   * Resolves module map from a Drydock team loadout or baseline defaults.
   * @private
   */
  _resolveModules(loadout) {
    const m = loadout?.modules && typeof loadout.modules === 'object' ? loadout.modules : {};
    return {
      helm: m.helm || BASELINE_MODULES.helm,
      weapons: m.weapons || BASELINE_MODULES.weapons,
      engineer: m.engineer || BASELINE_MODULES.engineer,
    };
  }

  /**
   * Ensures the 3D viewer instance exists.
   * @private
   */
  _ensureViewer() {
    if (this.viewer) return this.viewer;
    const opts = {
      canvas: this._canvas,
      onStateChange: (state) => this._syncViewerStateUi(state),
    };
    this.viewer = this.viewerFactory ? this.viewerFactory(opts) : new ShipViewer3D(opts);
    return this.viewer;
  }

  /**
   * Synchronizes WebGL fallback state, active preset pill, and toggle buttons
   * from ShipViewer3D state notifications.
   * @private
   */
  _syncViewerStateUi(state) {
    if (!state) return;
    if (this._viewportFallback) {
      const showFallback = state.contextLost || (state.webglAvailable === false && typeof WebGLRenderingContext !== 'undefined');
      this._viewportFallback.classList?.toggle?.('hidden', !showFallback);
    }
    if (this._syncingViewerDefaults) return;

    if ('autoRotate' in state) {
      this.autoRotate = Boolean(state.autoRotate);
    }
    if ('showShields' in state) {
      this.showShields = Boolean(state.showShields);
    }
    if ('showDrives' in state) {
      this.showDrives = Boolean(state.showDrives);
    }
    if ('presetKey' in state) {
      this.activeView = state.presetKey || null;
    }

    this._syncViewerControls();
  }

  /**
   * Opens the MSD Technical Database view.
   *
   * @param {object} [options]
   * @param {string} [options.hullClass]
   * @param {string} [options.team]
   * @param {string|null} [options.sourceTeam]
   * @returns {boolean}
   */
  open({ hullClass, team, sourceTeam } = {}) {
    if (!this._initialized && !this.init()) return false;

    const explicitSource = VALID_TEAMS.has(sourceTeam) ? sourceTeam : null;
    const paramTeam = VALID_TEAMS.has(team) ? team : null;
    const contextTeam = sourceTeam === null ? null : (explicitSource || paramTeam);

    this.sourceTeam = contextTeam;
    this.team = paramTeam || explicitSource || this.team || 'alpha';

    const loadout = contextTeam && this.getTeamLoadout ? this.getTeamLoadout(contextTeam) : null;

    const reqHull = canonicalHullKey(hullClass);
    const loadoutHull = canonicalHullKey(loadout?.hullClass);
    if (reqHull && VALID_HULLS.has(reqHull)) {
      this.hullClass = reqHull;
      if (this.sourceTeam && loadout?.hullClass && loadoutHull !== reqHull) {
        this.sourceTeam = null;
      }
    } else if (loadoutHull && VALID_HULLS.has(loadoutHull)) {
      this.hullClass = loadoutHull;
    } else if (!VALID_HULLS.has(this.hullClass)) {
      this.hullClass = 'nebulon_b';
    }

    this.modules = this.sourceTeam ? this._resolveModules(loadout) : { ...BASELINE_MODULES };

    this._open = true;

    if (this._lcarsWindow?.dataset) {
      this._lcarsWindow.dataset.lcarsView = 'ship-info';
    }
    this._panel?.classList?.remove?.('hidden');

    if (this._panelTag) {
      this._panelTag.textContent = 'STARSHIP TECHNICAL DATABASE // MSD-47';
    }
    if (this._btnShipInfo) {
      this._btnShipInfo.textContent = 'RETURN TO DRYDOCK';
      this._btnShipInfo.classList?.add?.('active');
      this._btnShipInfo.setAttribute?.('aria-pressed', 'true');
    }

    const viewer = this._ensureViewer();
    this._syncingViewerDefaults = true;
    try {
      viewer?.open?.(this.hullClass, this.team);
      viewer?.setAutoRotate?.(this.autoRotate);
      viewer?.setShowShields?.(this.showShields);
      viewer?.setShowDrives?.(this.showDrives);
    } finally {
      this._syncingViewerDefaults = false;
    }

    const viewerState = viewer?.getState?.();
    if (viewerState) {
      this._syncViewerStateUi(viewerState);
    }

    this._renderAll();
    this.onSound?.('open');
    this.onOpenChange?.(true);
    return true;
  }

  /**
   * Closes the MSD Technical Database view and returns to Drydock Outfitting.
   *
   * @param {object} [options]
   * @param {boolean} [options.silent=false]
   */
  close({ silent = false } = {}) {
    const wasOpen = this._open;
    this._open = false;

    if (this._lcarsWindow?.dataset) {
      this._lcarsWindow.dataset.lcarsView = 'outfitting';
    }
    this._panel?.classList?.add?.('hidden');

    if (this._panelTag) {
      this._panelTag.textContent = 'DRYDOCK COMMAND';
    }
    if (this._btnShipInfo) {
      this._btnShipInfo.textContent = 'SHIP SPECS';
      this._btnShipInfo.classList?.remove?.('active');
      this._btnShipInfo.setAttribute?.('aria-pressed', 'false');
    }

    this.viewer?.close?.();

    if (!silent && wasOpen) {
      this.onSound?.('close');
    }
    if (wasOpen) {
      this.onOpenChange?.(false);
    }
  }

  /**
   * Switches the inspected hull class.
   *
   * @param {string} hullClass
   * @returns {boolean}
   */
  setHull(hullClass) {
    const nextHull = canonicalHullKey(hullClass);
    if (!VALID_HULLS.has(nextHull)) return false;
    this.hullClass = nextHull;

    if (this.sourceTeam && this.getTeamLoadout) {
      const loadout = this.getTeamLoadout(this.sourceTeam);
      if (canonicalHullKey(loadout?.hullClass) === nextHull) {
        this.modules = this._resolveModules(loadout);
      } else {
        this.sourceTeam = null;
        this.modules = { ...BASELINE_MODULES };
      }
    } else {
      this.sourceTeam = null;
      this.modules = { ...BASELINE_MODULES };
    }

    this.viewer?.setModel?.(this.hullClass, this.team);
    this._renderAll();
    this.onSound?.('select');
    return true;
  }

  /**
   * Switches the inspected team livery ('alpha' | 'omega').
   *
   * @param {string} team
   * @returns {boolean}
   */
  setTeam(team) {
    if (!VALID_TEAMS.has(team)) return false;
    this.team = team;
    this.viewer?.setModel?.(this.hullClass, this.team);
    this._renderAll();
    this.onSound?.('select');
    return true;
  }

  /**
   * Filters visible MSD dossier blocks by category.
   *
   * @param {string} category
   * @returns {boolean}
   */
  setCategory(category) {
    if (!VALID_CATEGORIES.has(category)) return false;
    this.category = category;
    this._syncControlStates();
    this._applyCategoryFilter();
    this.onSound?.('select');
    return true;
  }

  /**
   * Selects one of the 7 3D camera presets on the inspector viewer.
   *
   * @param {string} presetKey
   * @returns {boolean}
   */
  setViewPreset(presetKey) {
    if (!presetKey) return false;
    const ok = this.viewer ? this.viewer.setPresetView?.(presetKey) !== false : true;
    if (!ok) return false;
    this.activeView = presetKey;
    this._syncControlStates();
    this.onSound?.('select');
    return true;
  }

  /**
   * Toggles turntable auto-rotation in the 3D viewer.
   *
   * @param {boolean} enabled
   */
  setAutoRotate(enabled) {
    this.autoRotate = Boolean(enabled);
    this.viewer?.setAutoRotate?.(this.autoRotate);
    this._syncControlStates();
    this.onSound?.('select');
  }

  /**
   * Toggles shield bubble visibility in the 3D viewer.
   *
   * @param {boolean} enabled
   */
  setShowShields(enabled) {
    this.showShields = Boolean(enabled);
    this.viewer?.setShowShields?.(this.showShields);
    this._syncControlStates();
    this.onSound?.('select');
  }

  /**
   * Toggles main drive plume visibility in the 3D viewer.
   *
   * @param {boolean} enabled
   */
  setShowDrives(enabled) {
    this.showDrives = Boolean(enabled);
    this.viewer?.setShowDrives?.(this.showDrives);
    this._syncControlStates();
    this.onSound?.('select');
  }

  /**
   * Refreshes equipped modules and loadout context from Drydock selects without
   * resetting the 3D camera orientation.
   *
   * @returns {boolean}
   */
  syncFromDrydock() {
    if (!this._open || !this.getTeamLoadout) return false;
    const ctxTeam = this.sourceTeam;
    if (!ctxTeam || !VALID_TEAMS.has(ctxTeam)) return false;
    const loadout = this.getTeamLoadout(ctxTeam);
    if (!loadout) return false;

    const loadoutHull = canonicalHullKey(loadout.hullClass);
    if (loadoutHull && VALID_HULLS.has(loadoutHull) && loadoutHull !== this.hullClass) {
      this.hullClass = loadoutHull;
      this.viewer?.setModel?.(this.hullClass, this.team);
    }
    this.modules = this._resolveModules(loadout);
    this._renderAll();
    return true;
  }

  /**
   * Updates camera view pills and viewer toggle buttons (`active` + `aria-pressed`).
   * @private
   */
  _syncViewerControls() {
    for (const pill of this._viewPills) {
      const match = Boolean(this.activeView) && pill.dataset?.msdView === this.activeView;
      pill.classList?.toggle?.('active', match);
      pill.setAttribute?.('aria-pressed', match ? 'true' : 'false');
    }

    if (this._btnAutoRotate) {
      this._btnAutoRotate.classList?.toggle?.('active', this.autoRotate);
      this._btnAutoRotate.setAttribute?.('aria-pressed', this.autoRotate ? 'true' : 'false');
    }

    if (this._btnShields) {
      this._btnShields.classList?.toggle?.('active', this.showShields);
      this._btnShields.setAttribute?.('aria-pressed', this.showShields ? 'true' : 'false');
    }

    if (this._btnDrives) {
      this._btnDrives.classList?.toggle?.('active', this.showDrives);
      this._btnDrives.setAttribute?.('aria-pressed', this.showDrives ? 'true' : 'false');
    }
  }

  /**
   * Updates toolbar pills, tags, and toggle states.
   * @private
   */
  _syncControlStates() {
    const spec = getShipSpec(this.hullClass, this.modules, this.team);

    for (const pill of this._hullPills) {
      const match = pill.dataset?.msdHull === this.hullClass;
      pill.classList?.toggle?.('active', match);
      pill.setAttribute?.('aria-pressed', match ? 'true' : 'false');
    }

    for (const pill of this._teamPills) {
      const match = pill.dataset?.msdTeam === this.team;
      pill.classList?.toggle?.('active', match);
      pill.setAttribute?.('aria-pressed', match ? 'true' : 'false');
    }

    this._syncViewerControls();

    for (const pill of this._catPills) {
      const match = pill.dataset?.msdCat === this.category;
      pill.classList?.toggle?.('active', match);
      pill.setAttribute?.('aria-selected', match ? 'true' : 'false');
    }

    if (this._viewportClassTag) {
      this._viewportClassTag.textContent = `${spec.registryPrefix} // ${spec.name} (${spec.hullClassName})`;
    }

    if (this._contextBadge) {
      if (this.sourceTeam && VALID_TEAMS.has(this.sourceTeam)) {
        const allianceKey = this.sourceTeam.startsWith('omega') ? 'omega'
          : (this.sourceTeam.startsWith('sigma') ? 'sigma'
            : (this.sourceTeam.startsWith('ship_') ? 'ffa' : 'alpha'));
        const label = this.sourceTeam === 'alpha'
          ? 'ALPHA OUTFIT'
          : (this.sourceTeam === 'omega'
            ? 'OMEGA OUTFIT'
            : `${this.sourceTeam.toUpperCase().replace(/_/g, '-')} OUTFIT`);
        this._contextBadge.textContent = label;
        this._contextBadge.dataset.context = allianceKey;
      } else {
        this._contextBadge.textContent = 'BASELINE HULL';
        this._contextBadge.dataset.context = 'baseline';
      }
    }
  }

  /**
   * Renders segmented Okuda tactical performance bars via createElement/textContent.
   * @private
   */
  _renderStatBars(spec) {
    if (!this._statBarsEl) return;
    this._statBarsEl.textContent = '';

    for (const def of STAT_BAR_DEFS) {
      const val = Math.max(0, Math.min(100, Number(spec.ratings?.[def.key] ?? 0)));

      const row = document.createElement('div');
      row.className = 'lcars-msd-bar-row';

      const label = document.createElement('span');
      label.className = 'lcars-msd-bar-label';
      label.textContent = def.label;

      const track = document.createElement('div');
      track.className = 'lcars-msd-bar-track';

      const fill = document.createElement('div');
      fill.className = `lcars-msd-bar-fill lcars-msd-tone-${def.tone}`;
      fill.style.width = `${val}%`;
      track.appendChild(fill);

      const num = document.createElement('span');
      num.className = 'lcars-msd-bar-val';
      num.textContent = String(val);

      row.appendChild(label);
      row.appendChild(track);
      row.appendChild(num);
      this._statBarsEl.appendChild(row);
    }
  }

  /**
   * Builds the 6 LCARS dossier block descriptors from a resolved ship spec.
   * @private
   */
  _buildDossierBlocks(spec) {
    const {
      dimensions,
      shields,
      propulsion,
      hyperspace,
      armament,
      engineering,
      equippedModules,
      effective,
    } = spec;

    const hasShields = spec.hasShields !== false && shields?.enabled !== false && (shields?.totalHp ?? 0) > 0;
    const shieldShapeText = hasShields
      ? (shields.shape === 'capsule'
        ? `CAPSULE (RADIUS ${formatNum(shields.radius)} m / HALF-LEN ${formatNum(shields.tipHalfLength)} m)`
        : `SPHERE (RADIUS ${formatNum(shields.radius)} m)`)
      : 'NONE';

    // Hulls with a custom FTL control label (NX-01: 'GO TO WARP') use warp-drive wording; others keep "Hyperspace".
    const isWarpLabel = typeof hyperspace?.label === 'string' && /warp/i.test(hyperspace.label);

    const rcsEffectiveText = effective.rcsTorqueMultiplier > 1
      ? `${formatInt(effective.rcsThrust)} N (${formatInt(propulsion.rcsThrust)} N BASE, +35% OVERDRIVE)`
      : (effective.emergencyTorqueFactor > 0
        ? `${formatInt(propulsion.rcsThrust)} N (25% INTERNAL GYRO BACKUP)`
        : `${formatInt(propulsion.rcsThrust)} N`);

    const laserYieldText = armament.lasers.broadsideDamagePerBolt !== undefined
      ? `${formatNum(armament.lasers.foreDamagePerBolt)} FORE / ${formatNum(armament.lasers.broadsideDamagePerBolt)} BROADSIDE DMG (${armament.lasers.broadsideDpsPerSide} DPS/SIDE, ${armament.lasers.shieldMultiplier.toFixed(1)}x SHIELD DMG)`
      : `${formatNum(armament.lasers.damagePerBolt)} DMG (${armament.lasers.shieldMultiplier.toFixed(1)}x SHIELD DMG)`;

    const laserRows = armament.lasers.equipped
      ? [
          {
            label: 'BATTERY LAYOUT',
            value: `${armament.lasers.count}x TURRETS (${armament.lasers.barrelsPerTurret} BARRELS EA) — ${armament.lasers.turretLayout}`,
          },
          {
            label: 'BOLT YIELD / SHIELD MULT',
            value: laserYieldText,
          },
          {
            label: 'THERMAL / COOLDOWN',
            value: `${armament.lasers.heatPerBolt} HEAT/BOLT | ${armament.lasers.cooldownSec.toFixed(2)}s CYCLE | ${armament.lasers.overheatCooldownSec.toFixed(1)}s OVERHEAT CD`,
          },
          {
            label: 'RANGE / ARC / SLEW',
            value: `${formatInt(armament.lasers.maxRange)} m | +- ${armament.lasers.yawHalfArcDeg} deg YAW, ${formatSignedRange(armament.lasers.elevMinDeg, armament.lasers.elevMaxDeg)} | ${armament.lasers.yawSlewDegPerSec}/${armament.lasers.elevSlewDegPerSec} deg/s`,
          },
        ]
      : [
          { label: 'PULSE LASERS', value: 'NONE — UNEQUIPPED (RAILGUN + PDC PLATFORM)' },
          { label: 'SYSTEM BAY', value: 'WEAPONS_LASER OFFLINE ON 14x10 CONDUIT MATRIX' },
        ];

    const railgunRows = (spec.hasRailgun !== false && armament.railgun)
      ? [
          {
            label: 'PRIMARY HEAVY GUN',
            value: `${armament.railgun.name} (${armament.railgun.mountType}) — ${armament.railgun.baseDamage} DMG | ${armament.railgun.chargeTimeSec.toFixed(2)}s CHARGE | ${armament.railgun.cooldownSec.toFixed(2)}s CD`,
          },
          {
            label: 'HEAVY GUN BALLISTICS',
            value: `+- ${armament.railgun.coneHalfDeg} deg CONE | ${armament.railgun.slugSpeed} m/s SLUG (R ${armament.railgun.slugRadius} m) | ${formatInt(armament.railgun.maxRange)} m RANGE`,
          },
        ]
      : [];

    const torpDamageNote = effective.torpedoEmpDurationSec > 0
      ? `${effective.torpedoDamage} DMG + ${effective.torpedoEmpDurationSec.toFixed(1)}s 3x3 GRID EMP`
      : `${effective.torpedoDamage} KINETIC DMG`;

    const topologyText = engineering.isDualGrid
      ? `Dual ${engineering.gridCols}x${engineering.gridRows} [${engineering.activeTiles} active tiles, ${engineering.bridgeCount} bridges]`
      : `${engineering.gridCols}x${engineering.gridRows} [${engineering.activeTiles} tiles]`;

    const capPoolText = effective.capacitorCount > 0
      ? `${engineering.basePowerPool.toFixed(1)} BASE (${effective.maxPowerPool.toFixed(1)} MAX W/ +${effective.capacitorSurgePerTile.toFixed(1)} x ${effective.capacitorCount} SURGE FOR ${effective.capacitorSurgeDurationSec}s)`
      : `${engineering.basePowerPool.toFixed(1)} BASE POOL (CAPACITOR SURGE +2.0/TILE IF EQUIPPED)`;

    const contextLabel = this.sourceTeam && VALID_TEAMS.has(this.sourceTeam)
      ? (this.sourceTeam === 'alpha'
        ? 'ALPHA OUTFIT'
        : (this.sourceTeam === 'omega'
          ? 'OMEGA OUTFIT'
          : `${this.sourceTeam.toUpperCase().replace(/_/g, '-')} OUTFIT`))
      : 'BASELINE HULL';

    return [
      {
        id: 'structural',
        cat: 'hull',
        code: 'MSD-01',
        tone: 'amber',
        title: 'CLASSIFICATION & STRUCTURAL',
        summary: spec.summary,
        rows: [
          { label: 'CLASSIFICATION', value: `${spec.name} (${spec.hullClassName}) — ${spec.classification}` },
          { label: 'REGISTRY / FACTION', value: `${spec.registryPrefix} // ${spec.registry.callsign} (${spec.registry.faction})` },
          { label: 'TACTICAL ROLE', value: spec.role },
          { label: 'DIMENSIONS (L x W x H)', value: `${formatNum(dimensions.length)} x ${formatNum(dimensions.width)} x ${formatNum(dimensions.height)} m` },
          { label: 'DISPLACEMENT MASS', value: `${formatInt(spec.mass)} t` },
          { label: 'ARMOR / HULL INTEGRITY', value: `ARMOR ${spec.armor} // ${formatInt(spec.maxHullHp)} HP` },
          {
            label: 'REACTOR BREACH YIELD',
            value: `${spec.explosion.radius} m BLAST | ${spec.explosion.maxDamage} MAX DMG | ${formatInt(spec.explosion.impulse)} N-s IMPULSE`,
          },
        ],
      },
      hasShields
        ? {
            id: 'shields',
            cat: 'hull',
            code: 'MSD-02',
            tone: 'sky',
            title: 'DEFLECTOR SHIELD MATRIX',
            rows: [
              { label: 'EMITTER GEOMETRY', value: shieldShapeText },
              {
                label: 'QUADRANT CAPACITIES',
                value: `FORE ${shields.quadrants.fore} / PORT ${shields.quadrants.port} / STBD ${shields.quadrants.starboard} / AFT ${shields.quadrants.aft} (TOTAL ${shields.totalHp} HP)`,
              },
              {
                label: 'REGENERATION RATE',
                value: `${(shields.regenPctPerSec * 100).toFixed(1)}%/s NOMINAL (+35% BOOSTED: ${(shields.regenPctPerSec * shields.boostRegenMult * 100).toFixed(2)}%/s)`,
              },
              {
                label: 'DISCHARGE / OVERCAP DECAY',
                value: `${(shields.dischargePctPerSec * 100).toFixed(1)}%/s UNPOWERED | ${(shields.overcapDecayPctPerSec * 100).toFixed(1)}%/s OVERCAP DECAY`,
              },
              { label: 'ROLL ORIENTATION', value: 'PORT / STARBOARD SHIELD EMITTERS SPATIALLY SWAP WITH SHIP ROLL' },
            ],
          }
        : {
            id: 'shields',
            cat: 'hull',
            code: 'MSD-02',
            tone: 'sky',
            title: 'SURVIVABILITY & ARMOR PROTECTION',
            rows: [
              {
                label: 'SHIELD MATRIX',
                value: `NO SHIELDS — HEAVY ARMOR (${spec.maxHullHp} HP / ${spec.armor} ARMOR)`,
              },
              {
                label: 'DAMAGE HARDENING',
                value: `CONDUIT THRESHOLD ${formatInt(spec.conduitDamageThreshold)} DMG | ${Math.round((spec.hardwareDamageScale ?? 1) * 100)}% HARDWARE WEAR`,
              },
            ],
          },
      {
        id: 'propulsion',
        cat: 'propulsion',
        code: 'MSD-03',
        tone: 'apricot',
        title: (spec.hasHyperspace !== false && hyperspace?.equipped !== false)
          ? (isWarpLabel ? 'PROPULSION, ATTITUDE & WARP DRIVE' : 'PROPULSION, ATTITUDE & HYPERSPACE')
          : 'PROPULSION & ATTITUDE',
        rows: [
          {
            label: 'MAIN DRIVE THRUST',
            value: `${formatInt(propulsion.mainThrust)} N (${propulsion.engineNozzleCount} NOZZLE${propulsion.engineNozzleCount === 1 ? '' : 'S'})`,
          },
          {
            label: 'ENGINE GIMBAL VECTOR',
            value: `${propulsion.maxGimbalDeg} deg MAX${propulsion.stackGimbalTorque ? ' (STACKED VECTOR TORQUE)' : ''}`,
          },
          { label: 'RCS THRUST', value: rcsEffectiveText },
          { label: 'TRANSLATION / 10-JET ARRAY', value: `${propulsion.rcsTranslationScale.toFixed(2)}x SCALE | ${propulsion.rcsJetCount} INDIVIDUAL RCS JETS` },
          {
            label: 'MANUAL TURN CAPS',
            value: `YAW ${propulsion.manualYawRate} rad/s (${toDeg(propulsion.manualYawRate)} deg/s) | PITCH ${propulsion.manualPitchRate} rad/s (${toDeg(propulsion.manualPitchRate)} deg/s) | ROLL ${propulsion.manualRollRate} rad/s (${toDeg(propulsion.manualRollRate)} deg/s)`,
          },
          ...((spec.hasHyperspace !== false && hyperspace?.equipped !== false)
            ? (() => {
                const fmtSec = (v) => {
                  const n = Number(v);
                  if (!Number.isFinite(n)) return '0.0';
                  return Math.abs(n * 10 - Math.round(n * 10)) < 1e-6 ? n.toFixed(1) : n.toFixed(2);
                };
                return [
                  {
                    label: isWarpLabel ? 'WARP CHARGE / WARP TRANSIT' : 'HYPERSPACE CHARGE / WARP',
                    value: `${fmtSec(hyperspace.chargeSec)}s CHARGE | ${fmtSec(hyperspace.warpSec)}s WARP TRANSIT`,
                  },
                  {
                    label: 'STAGED POST-JUMP REBOOT',
                    value: `${fmtSec(hyperspace.rebootStage1Sec)}s / ${fmtSec(hyperspace.rebootTotalSec)}s NOMINAL (${fmtSec(hyperspace.boostStage1Sec)}s / ${fmtSec(hyperspace.boostTotalSec)}s BOOSTED | ${fmtSec(hyperspace.damagedStage1Sec)}s / ${fmtSec(hyperspace.damagedTotalSec)}s DAMAGED)`,
                  },
                  {
                    label: isWarpLabel ? 'WARP RANGE' : 'JUMP RANGE',
                    value: `${formatInt(hyperspace.minJumpDist)} - ${formatInt(hyperspace.maxJumpDist)} m | SCALES WITH DRIVE POWER: ~${formatInt(hyperspace.jumpDistAt70)} m @ 70% | ~${formatInt(hyperspace.jumpDistAt100)} m @ 100% | ~${formatInt(hyperspace.jumpDistAt120)} m @ 120% BOOST (+- ${formatInt(Math.round(hyperspace.distSpreadFrac * (hyperspace.maxJumpDist - hyperspace.minJumpDist)))} m) (SET AT JUMP START)`,
                  },
                  {
                    label: isWarpLabel ? 'WARP ACCURACY' : 'JUMP ACCURACY',
                    value: `+- ${hyperspace.aimMinHalfDeg} deg OF HELM HEADING AT 100% DRIVE HEALTH, WIDENING TO +- ${hyperspace.coneHalfDeg} deg AT 0%`,
                  },
                ];
              })()
            : [
                {
                  label: 'HYPERSPACE DRIVE',
                  value: 'NONE — UNEQUIPPED (NO FTL JUMP CAPABILITY)',
                },
              ]),
        ],
      },
      {
        id: 'armament',
        cat: 'armament',
        code: 'MSD-04',
        tone: 'coral',
        title: 'TACTICAL ARMAMENT SYSTEMS',
        rows: [
          ...laserRows,
          ...railgunRows,
          ...(armament.flak.equipped === false || spec.hasFlak === false
            ? [{ label: 'POINT-DEFENSE FLAK', value: 'NONE \u2014 UNEQUIPPED' }]
            : [{
            label: 'POINT-DEFENSE FLAK',
            value: `${armament.flak.name} (${armament.flak.mountCount} MOUNTS) | ${armament.flak.burstRadius} m BURST | ${armament.flak.cooldownSec.toFixed(1)}s CD | ${armament.flak.derelictDamage} DERELICT DMG${armament.flak.dualBatteries ? ` | +- ${armament.flak.centerlineOverlapM} m OVERLAP` : ''}`,
          }]),
          {
            label: 'TORPEDO LAUNCHERS',
            value: `${armament.torpedoes.name} (${armament.torpedoes.tubeCount} TUBES, +- ${armament.torpedoes.coneHalfDeg} deg) | ${equippedModules.weapons.name.toUpperCase()} (${effective.torpedoMaxCapacity}x MAG, ${torpDamageNote}, ${armament.torpedoes.cooldownSec.toFixed(1)}s CD, ${armament.torpedoes.speed} m/s, ${armament.torpedoes.lifetimeSec.toFixed(0)}s)`,
          },
        ],
      },
      {
        id: 'engineering',
        cat: 'engineering',
        code: 'MSD-05',
        tone: 'lilac',
        title: 'ENGINEERING CONDUIT MATRIX',
        rows: [
          { label: 'MATRIX TOPOLOGY', value: topologyText },
          {
            label: 'CORE HARDWARE',
            value: `${engineering.reactors} REACTOR${engineering.reactors > 1 ? 'S' : ''} | ${engineering.coolants} COOLANT PLANT${engineering.coolants > 1 ? 'S' : ''} | ${engineering.capacitors} CAPACITOR SLOTS`,
          },
          { label: 'REACTOR POWER POOL', value: capPoolText },
          {
            label: 'PERIMETER SYSTEMS',
            value: `${engineering.activeSystems} / ${engineering.totalSystems} ACTIVE${engineering.disabledSystems.length ? ` (UNEQUIPPED: ${engineering.disabledSystems.join(', ').toUpperCase()})` : ' (FULL COMPLEMENT)'}`,
          },
          {
            label: 'SUPPLY & OVERDRIVE',
            value: `${Math.round(engineering.sideSupplyRatio * 100)}% PER-SIDE SUPPLY CAP | ${Math.round(engineering.boostTargetRatio * 100)}% OVERDRIVE BOOST TARGET`,
          },
        ],
      },
      {
        id: 'modules',
        cat: 'engineering',
        code: 'MSD-06',
        tone: 'periwinkle',
        title: `DRYDOCK OUTFITTING MODULES (${contextLabel})`,
        rows: [
          {
            label: 'HELM MODULE',
            value: `${equippedModules.helm.name.toUpperCase()} [${equippedModules.helm.shortTag}] — ${equippedModules.helm.description}`,
          },
          {
            label: 'GUNNERY MODULE',
            value: `${equippedModules.weapons.name.toUpperCase()} [${equippedModules.weapons.shortTag}] — ${equippedModules.weapons.description}`,
          },
          {
            label: 'ENGINEERING MODULE',
            value: `${equippedModules.engineer.name.toUpperCase()} [${equippedModules.engineer.shortTag}] — ${equippedModules.engineer.description}`,
          },
        ],
      },
    ];
  }

  /**
   * Renders the full LCARS dossier DOM via createElement + textContent.
   * @private
   */
  _renderDossier(spec) {
    if (!this._dossierEl) return;
    this._dossierEl.textContent = '';

    const blocks = this._buildDossierBlocks(spec);
    for (const block of blocks) {
      const section = document.createElement('article');
      section.className = `lcars-msd-block lcars-msd-block-${block.tone}`;
      section.dataset.msdBlockId = block.id;
      section.dataset.msdBlockCat = block.cat;

      const head = document.createElement('header');
      head.className = 'lcars-msd-block-head';

      const code = document.createElement('span');
      code.className = 'lcars-msd-block-code';
      code.textContent = block.code;

      const title = document.createElement('h4');
      title.className = 'lcars-msd-block-title';
      title.textContent = block.title;

      head.appendChild(code);
      head.appendChild(title);
      section.appendChild(head);

      if (block.summary) {
        const summary = document.createElement('p');
        summary.className = 'lcars-msd-block-summary';
        summary.textContent = block.summary;
        section.appendChild(summary);
      }

      const list = document.createElement('div');
      list.className = 'lcars-msd-kv-list';

      for (const row of block.rows) {
        const item = document.createElement('div');
        item.className = 'lcars-msd-kv-row';

        const keyEl = document.createElement('span');
        keyEl.className = 'lcars-msd-kv-key';
        keyEl.textContent = row.label;

        const valEl = document.createElement('span');
        valEl.className = 'lcars-msd-kv-val';
        valEl.textContent = row.value;

        item.appendChild(keyEl);
        item.appendChild(valEl);
        list.appendChild(item);
      }

      section.appendChild(list);
      this._dossierEl.appendChild(section);
    }

    this._applyCategoryFilter();
  }

  /**
   * Applies the active category filter to rendered dossier blocks.
   * @private
   */
  _applyCategoryFilter() {
    if (!this._dossierEl) return;
    const blocks = Array.from(this._dossierEl.querySelectorAll?.('.lcars-msd-block') || []);
    for (const block of blocks) {
      const cat = block.dataset?.msdBlockCat;
      const visible = this.category === 'all' || cat === this.category;
      block.classList?.toggle?.('hidden', !visible);
    }
  }

  /**
   * Re-renders toolbar state, stat bars, and technical dossier.
   * @private
   */
  _renderAll() {
    const spec = getShipSpec(this.hullClass, this.modules, this.team);
    this._syncControlStates();
    this._renderStatBars(spec);
    this._renderDossier(spec);
  }

  /**
   * Tears down the 3D viewer and removes all tracked DOM listeners.
   */
  destroy() {
    this.close({ silent: true });
    while (this._listeners.length > 0) {
      const unbind = this._listeners.pop();
      unbind();
    }
    if (this.viewer) {
      this.viewer.destroy?.();
      this.viewer = null;
    }
    this._initialized = false;
  }
}
