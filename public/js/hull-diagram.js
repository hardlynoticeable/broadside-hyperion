/**
 * BROADSIDE HYPERION — Top-Down Hull Diagram & 3D-Projected RCS Layout Specs
 *
 * Pure ES module (zero Three.js).
 * Provides hull-accurate SVG outline paths, internal detail lines, 10 RCS jet
 * positions (nozzle stubs and labels), weapon light positions, and stern main
 * drive bar coordinates for both Helm (#rcs-ship-diagram) and Gunnery
 * (#enemy-ship-diagram) inside the shared 240x290 viewBox.
 */

import { resolveHullKey } from '../../shared/hulls/hull-registry.js';

function deepFreeze(obj) {
  if (obj === null || typeof obj !== 'object') return obj;
  Object.freeze(obj);
  for (const key of Object.keys(obj)) {
    deepFreeze(obj[key]);
  }
  return obj;
}

const TO_KEBAB_RE = /([A-Z])/g;
function toKebabCase(key) {
  return key.replace(TO_KEBAB_RE, '-$1').toLowerCase();
}

function getByIdWithFallback(doc, primaryId, fallbackId) {
  if (!doc || typeof doc.getElementById !== 'function') return null;
  const el = doc.getElementById(primaryId);
  if (el || !fallbackId || fallbackId === primaryId) return el;
  return doc.getElementById(fallbackId);
}

function setAttr(el, name, value) {
  if (el && typeof el.setAttribute === 'function') {
    el.setAttribute(name, String(value));
  }
}

export const HULL_DIAGRAM_SPECS = deepFreeze({
  rocinante: {
    id: 'rocinante',
    outlinePath: 'M 110 18 L 118 36 L 126 55 L 131 73 L 134 91 L 144 109 L 144 146 L 142 183 L 144 219 L 133 230 L 125 238 L 95 238 L 87 230 L 76 219 L 78 183 L 76 146 L 76 109 L 86 91 L 89 73 L 92 55 L 102 36 Z',
    detailPath: 'M 110 30 L 110 226 M 88 228 L 132 228',
    rcs: {
      bowPort: { x: 93.7, y: 47.6, r: 5.5, nozzle: { x1: 93.7, y1: 47.6, x2: 83.7, y2: 47.6 } },
      bowStarboard: { x: 126.3, y: 47.6, r: 5.5, nozzle: { x1: 126.3, y1: 47.6, x2: 136.3, y2: 47.6 } },
      sternPort: { x: 83.3, y: 216.5, r: 5.5, nozzle: { x1: 83.3, y1: 216.5, x2: 73.3, y2: 216.5 } },
      sternStarboard: { x: 136.7, y: 216.5, r: 5.5, nozzle: { x1: 136.7, y1: 216.5, x2: 146.7, y2: 216.5 } },
      dorsalRoll: { x: 82.8, y: 136.5, r: 5, label: { x: 82.8, y: 151.5 } },
      ventralRoll: { x: 137.2, y: 136.5, r: 5, label: { x: 137.2, y: 151.5 } },
      bowDorsal: { x: 101, y: 74.3, r: 4.5, label: { x: 101, y: 88.3 } },
      bowVentral: { x: 119, y: 53.6, r: 4.5, label: { x: 119, y: 67.6 } },
      sternDorsal: { x: 101, y: 216.5, r: 4.5, label: { x: 101, y: 230.5 } },
      sternVentral: { x: 119, y: 216.5, r: 4.5, label: { x: 119, y: 230.5 } },
    },
    weapons: {
      railgun: { x: 86.5, y: 92.5, tx: 92, ty: 98 },
      laser: { x: 122.5, y: 92.5, tx: 128, ty: 98 },
      torpedo: { x: 86.5, y: 126.5, tx: 92, ty: 132 },
      flak: { x: 122.5, y: 126.5, tx: 128, ty: 132 },
    },
    mainDrive: { x: 96, y: 235, width: 28, height: 6 },
  },
  nebulon_b: {
    id: 'nebulon_b',
    outlinePath: 'M 110 18 L 126 18 L 134 34 L 136 50 L 135 81 L 136 112 L 136 128 L 117 144 L 113 159 L 117 175 L 144 191 L 152 207 L 152 222 L 151 238 L 69 238 L 68 222 L 68 207 L 76 191 L 103 175 L 107 159 L 103 144 L 84 128 L 84 112 L 85 81 L 84 50 L 86 34 L 94 18 Z',
    detailPath: 'M 110 24 L 110 232 M 85 126 L 135 126',
    rcs: {
      bowPort: { x: 98.6, y: 49.2, r: 5.5, nozzle: { x1: 98.6, y1: 49.2, x2: 88.6, y2: 49.2 } },
      bowStarboard: { x: 121.4, y: 49.2, r: 5.5, nozzle: { x1: 121.4, y1: 49.2, x2: 131.4, y2: 49.2 } },
      sternPort: { x: 77.6, y: 217.8, r: 5.5, nozzle: { x1: 77.6, y1: 217.8, x2: 67.6, y2: 217.8 } },
      sternStarboard: { x: 142.4, y: 217.8, r: 5.5, nozzle: { x1: 142.4, y1: 217.8, x2: 152.4, y2: 217.8 } },
      dorsalRoll: { x: 84.0, y: 58.3, r: 5, label: { x: 84.0, y: 73.3 } },
      ventralRoll: { x: 136.0, y: 58.3, r: 5, label: { x: 136.0, y: 73.3 } },
      bowDorsal: { x: 101, y: 52.8, r: 4.5, label: { x: 101, y: 66.8 } },
      bowVentral: { x: 119, y: 52.8, r: 4.5, label: { x: 119, y: 66.8 } },
      sternDorsal: { x: 101, y: 217.8, r: 4.5, label: { x: 101, y: 231.8 } },
      sternVentral: { x: 119, y: 217.8, r: 4.5, label: { x: 119, y: 231.8 } },
    },
    weapons: {
      railgun: { x: 90.5, y: 80.5, tx: 96, ty: 86 },
      laser: { x: 118.5, y: 80.5, tx: 124, ty: 86 },
      torpedo: { x: 90.5, y: 106.5, tx: 96, ty: 112 },
      flak: { x: 118.5, y: 106.5, tx: 124, ty: 112 },
    },
    mainDrive: { x: 88, y: 235, width: 44, height: 6 },
  },
  yamato: {
    id: 'yamato',
    outlinePath: 'M 110 18 L 118 18 L 123 34 L 124 65 L 127 81 L 131 97 L 135 112 L 144 128 L 146 144 L 146 159 L 144 175 L 142 191 L 137 207 L 141 222 L 141 238 L 79 238 L 79 222 L 83 207 L 78 191 L 76 175 L 74 159 L 74 144 L 76 128 L 85 112 L 89 97 L 93 81 L 96 65 L 97 34 L 102 18 Z',
    detailPath: 'M 110 24 L 110 232 M 98 112 L 122 112 L 122 152 L 98 152 Z',
    rcs: {
      bowPort: { x: 100.5, y: 40.0, r: 5, nozzle: { x1: 100.5, y1: 40.0, x2: 90.5, y2: 40.0 } },
      bowStarboard: { x: 119.5, y: 40.0, r: 5, nozzle: { x1: 119.5, y1: 40.0, x2: 129.5, y2: 40.0 } },
      sternPort: { x: 89.5, y: 215.9, r: 5, nozzle: { x1: 89.5, y1: 215.9, x2: 79.5, y2: 215.9 } },
      sternStarboard: { x: 130.7, y: 215.9, r: 5, nozzle: { x1: 130.7, y1: 215.9, x2: 140.7, y2: 215.9 } },
      dorsalRoll: { x: 83.9, y: 128.0, r: 5, label: { x: 83.9, y: 143.0 } },
      ventralRoll: { x: 136.1, y: 128.0, r: 5, label: { x: 136.1, y: 143.0 } },
      bowDorsal: { x: 101, y: 51.0, r: 4.5, label: { x: 101, y: 65.0 } },
      bowVentral: { x: 119, y: 51.0, r: 4.5, label: { x: 119, y: 65.0 } },
      sternDorsal: { x: 101, y: 204.9, r: 4.5, label: { x: 101, y: 218.9 } },
      sternVentral: { x: 119, y: 204.9, r: 4.5, label: { x: 119, y: 218.9 } },
    },
    weapons: {
      railgun: { x: 90.5, y: 80.5, tx: 96, ty: 86 },
      laser: { x: 118.5, y: 80.5, tx: 124, ty: 86 },
      torpedo: { x: 90.5, y: 160.5, tx: 96, ty: 166 },
      flak: { x: 118.5, y: 160.5, tx: 124, ty: 166 },
    },
    mainDrive: { x: 96, y: 235, width: 28, height: 6 },
  },
  galactica: {
    id: 'galactica',
    outlinePath: 'M 97 18 L 123 18 L 129 25 L 135 40 L 140 58 L 142 78 L 133 82 L 133 94 L 136 106 L 136 168 L 142 182 L 145 198 L 144 214 L 139 238 L 123 238 L 123 221 L 97 221 L 97 238 L 81 238 L 76 214 L 75 198 L 78 182 L 84 168 L 84 106 L 87 94 L 87 82 L 78 78 L 80 58 L 85 40 L 91 25 Z M 143 74 L 154 74 L 159 96 L 162 128 L 159 160 L 154 182 L 143 182 L 140 160 L 139 128 L 140 96 Z M 66 74 L 77 74 L 80 96 L 81 128 L 80 160 L 77 182 L 66 182 L 61 160 L 58 128 L 61 96 Z',
    detailPath: 'M 110 22 L 110 218 M 110 72 A 7 7 0 1 0 110 86 A 7 7 0 1 0 110 72 M 88 32 L 132 32 M 81 114 L 84 114 M 81 122 L 84 122 M 81 144 L 84 144 M 81 152 L 84 152 M 136 114 L 139 114 M 136 122 L 139 122 M 136 144 L 139 144 M 136 152 L 139 152 M 69 80 L 69 176 M 151 80 L 151 176',
    rcs: {
      bowPort: { x: 84, y: 42, r: 5.5, nozzle: { x1: 84, y1: 42, x2: 74, y2: 42 } },
      bowStarboard: { x: 136, y: 42, r: 5.5, nozzle: { x1: 136, y1: 42, x2: 146, y2: 42 } },
      sternPort: { x: 78, y: 214, r: 5.5, nozzle: { x1: 78, y1: 214, x2: 68, y2: 214 } },
      sternStarboard: { x: 142, y: 214, r: 5.5, nozzle: { x1: 142, y1: 214, x2: 152, y2: 214 } },
      dorsalRoll: { x: 94, y: 128, r: 5, label: { x: 94, y: 143 } },
      ventralRoll: { x: 151, y: 128, r: 5, label: { x: 151, y: 143 } },
      bowDorsal: { x: 101, y: 44, r: 4.5, label: { x: 101, y: 58 } },
      bowVentral: { x: 119, y: 44, r: 4.5, label: { x: 119, y: 58 } },
      sternDorsal: { x: 101, y: 204, r: 4.5, label: { x: 101, y: 218 } },
      sternVentral: { x: 119, y: 204, r: 4.5, label: { x: 119, y: 218 } },
    },
    weapons: {
      railgun: { x: 90.5, y: 86.5, tx: 96, ty: 92 },
      laser: { x: 118.5, y: 86.5, tx: 124, ty: 92 },
      torpedo: { x: 90.5, y: 158.5, tx: 96, ty: 164 },
      flak: { x: 118.5, y: 158.5, tx: 124, ty: 164 },
    },
    mainDrive: { x: 84, y: 235, width: 52, height: 6 },
  },
  nx01: {
    id: 'nx01',
    outlinePath: 'M 110 29 A 65 65 0 0 1 168 122 L 170 156 L 170 238 L 154 238 L 154 172 L 134 162 L 122 162 L 122 174 L 98 174 L 98 162 L 86 162 L 66 172 L 66 238 L 50 238 L 50 156 L 52 122 A 65 65 0 0 1 110 29 Z',
    detailPath: 'M 110 66 A 28 28 0 1 0 110 122 A 28 28 0 1 0 110 66 M 58 148 L 58 232 M 162 148 L 162 232',
    rcs: {
      bowPort: { x: 46.2, y: 69.3, r: 5.5, nozzle: { x1: 46.2, y1: 69.3, x2: 36.2, y2: 69.3 } },
      bowStarboard: { x: 173.8, y: 69.3, r: 5.5, nozzle: { x1: 173.8, y1: 69.3, x2: 183.8, y2: 69.3 } },
      sternPort: { x: 50.2, y: 186.7, r: 5.5, nozzle: { x1: 50.2, y1: 186.7, x2: 40.2, y2: 186.7 } },
      sternStarboard: { x: 169.7, y: 186.7, r: 5.5, nozzle: { x1: 169.7, y1: 186.7, x2: 179.7, y2: 186.7 } },
      dorsalRoll: { x: 46.6, y: 88.9, r: 5, label: { x: 46.6, y: 103.9 } },
      ventralRoll: { x: 174.3, y: 88.9, r: 5, label: { x: 174.3, y: 103.9 } },
      bowDorsal: { x: 101, y: 54.7, r: 4.5, label: { x: 101, y: 68.7 } },
      bowVentral: { x: 119, y: 54.7, r: 4.5, label: { x: 119, y: 68.7 } },
      sternDorsal: { x: 82.6, y: 157.3, r: 4.5, label: { x: 82.6, y: 171.3 } },
      sternVentral: { x: 137.4, y: 157.3, r: 4.5, label: { x: 137.4, y: 171.3 } },
    },
    weapons: {
      railgun: { x: 86.5, y: 86.5, tx: 92, ty: 92 },
      laser: { x: 122.5, y: 86.5, tx: 128, ty: 92 },
      torpedo: { x: 86.5, y: 118.5, tx: 92, ty: 124 },
      flak: { x: 122.5, y: 118.5, tx: 128, ty: 124 },
    },
    mainDrive: { x: 96, y: 170, width: 28, height: 6 },
  },
});

const WEAPON_KEYS = ['railgun', 'laser', 'torpedo', 'flak'];
const SVG_NS = 'http://www.w3.org/2000/svg';

/** Tight viewBox framing all 5 canonical hull outlines for drydock cards/buttons. */
export const HULL_OUTLINE_VIEWBOX = '40 10 140 236';

function createSvgNode(doc, tag) {
  if (!doc) return null;
  if (typeof doc.createElementNS === 'function') {
    return doc.createElementNS(SVG_NS, tag);
  }
  if (typeof doc.createElement === 'function') {
    return doc.createElement(tag);
  }
  return null;
}

function setClass(el, className) {
  if (!el || !className) return;
  const cls = String(className);
  if (typeof el.setAttribute === 'function') {
    el.setAttribute('class', cls);
  } else {
    el.className = cls;
  }
}

function hasClass(el, className) {
  if (!el) return false;
  if (el.classList && typeof el.classList.contains === 'function') {
    return el.classList.contains(className);
  }
  const cls = typeof el.className === 'string'
    ? el.className
    : (typeof el.getAttribute === 'function' ? el.getAttribute('class') : '');
  if (!cls) return false;
  return cls.split(/\s+/).includes(className);
}

function findByClass(root, className) {
  if (!root) return null;
  if (typeof root.querySelector === 'function') {
    const found = root.querySelector(`.${className}`);
    if (found) return found;
  }
  const children = root.children;
  if (!children || typeof children.length !== 'number') return null;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (hasClass(child, className)) return child;
    const nested = findByClass(child, className);
    if (nested) return nested;
  }
  return null;
}

/**
 * Returns the frozen diagram layout spec for any canonical hull ID or legacy alias.
 * Defaults to `nebulon_b` for unknown or missing hull keys.
 *
 * @param {string|null|undefined} hullKey
 * @returns {object}
 */
export function getHullDiagramSpec(hullKey) {
  const canonical = resolveHullKey(hullKey);
  return HULL_DIAGRAM_SPECS[canonical] || HULL_DIAGRAM_SPECS.nebulon_b;
}

/**
 * Applies hull-specific outline, detail line, 10 RCS jet positions, and (for
 * `prefix === 'enemy'`) weapon indicator & main drive bar positions to the SVG.
 * Memoizes on `(svgEl._appliedHullKey, svgEl._appliedPrefix)` so 30 Hz HUD loops
 * only touch the DOM when the hull actually changes.
 *
 * @param {Element|null} svgEl
 * @param {string|null|undefined} hullKey
 * @param {{ prefix?: 'helm'|'enemy', doc?: Document }} [options]
 * @returns {object|null}
 */
export function applyHullDiagramLayout(svgEl, hullKey, { prefix = 'helm', doc = globalThis.document } = {}) {
  if (!svgEl) return null;
  const spec = getHullDiagramSpec(hullKey);
  if (svgEl._appliedHullKey === spec.id && svgEl._appliedPrefix === prefix) {
    return spec;
  }

  svgEl._appliedHullKey = spec.id;
  svgEl._appliedPrefix = prefix;
  setAttr(svgEl, 'data-hull', spec.id);

  const isEnemy = prefix === 'enemy';
  const outlineEl = getByIdWithFallback(doc, isEnemy ? 'enemy-hull-outline' : 'helm-hull-outline');
  setAttr(outlineEl, 'd', spec.outlinePath);

  const detailEl = getByIdWithFallback(doc, isEnemy ? 'enemy-hull-detail' : 'helm-hull-detail');
  setAttr(detailEl, 'd', spec.detailPath);

  const rcsPrefix = isEnemy ? 'enemy-rcs-' : 'rcs-';
  const nozzlePrefix = isEnemy ? 'enemy-rcs-nozzle-' : 'rcs-nozzle-';
  const labelPrefix = isEnemy ? 'enemy-rcs-label-' : 'rcs-label-';

  for (const [key, entry] of Object.entries(spec.rcs)) {
    const kebab = toKebabCase(key);
    const circleEl = getByIdWithFallback(doc, `${rcsPrefix}${key}`, `${rcsPrefix}${kebab}`);
    if (circleEl) {
      setAttr(circleEl, 'cx', entry.x);
      setAttr(circleEl, 'cy', entry.y);
      setAttr(circleEl, 'r', entry.r);
    }

    if (entry.nozzle) {
      const nozzleEl = getByIdWithFallback(doc, `${nozzlePrefix}${key}`, `${nozzlePrefix}${kebab}`);
      if (nozzleEl) {
        setAttr(nozzleEl, 'x1', entry.nozzle.x1);
        setAttr(nozzleEl, 'y1', entry.nozzle.y1);
        setAttr(nozzleEl, 'x2', entry.nozzle.x2);
        setAttr(nozzleEl, 'y2', entry.nozzle.y2);
      }
    }

    if (entry.label) {
      const labelEl = getByIdWithFallback(doc, `${labelPrefix}${key}`, `${labelPrefix}${kebab}`);
      if (labelEl) {
        setAttr(labelEl, 'x', entry.label.x);
        setAttr(labelEl, 'y', entry.label.y);
      }
    }
  }

  if (isEnemy) {
    for (const wKey of WEAPON_KEYS) {
      const wPos = spec.weapons[wKey];
      if (!wPos) continue;
      const wRect = getByIdWithFallback(doc, `enemy-wpn-${wKey}`);
      if (wRect) {
        setAttr(wRect, 'x', wPos.x);
        setAttr(wRect, 'y', wPos.y);
      }
      const wLabel = getByIdWithFallback(doc, `enemy-wpn-${wKey}-label`);
      if (wLabel) {
        setAttr(wLabel, 'x', wPos.tx);
        setAttr(wLabel, 'y', wPos.ty);
      }
    }

    const driveEl = getByIdWithFallback(doc, 'enemy-main-drive');
    if (driveEl) {
      setAttr(driveEl, 'x', spec.mainDrive.x);
      setAttr(driveEl, 'y', spec.mainDrive.y);
      setAttr(driveEl, 'width', spec.mainDrive.width);
      setAttr(driveEl, 'height', spec.mainDrive.height);
    }
  }

  return spec;
}

/**
 * Creates a standalone top-down hull silhouette `<svg>` element using the tight
 * `HULL_OUTLINE_VIEWBOX` framing, suitable for drydock ship cards and buttons.
 *
 * @param {string|null|undefined} hullKey
 * @param {{ doc?: Document, className?: string, includeDetail?: boolean, ariaLabel?: string }} [options]
 * @returns {Element|null}
 */
export function createHullOutlineSvg(
  hullKey,
  { doc = globalThis.document, className = 'drydock-hull-svg', includeDetail = true, ariaLabel = '' } = {}
) {
  const svg = createSvgNode(doc, 'svg');
  if (!svg) return null;

  const spec = getHullDiagramSpec(hullKey);
  setClass(svg, className);
  setAttr(svg, 'viewBox', HULL_OUTLINE_VIEWBOX);
  setAttr(svg, 'data-hull', spec.id);
  svg._appliedHullKey = spec.id;

  if (ariaLabel) {
    setAttr(svg, 'role', 'img');
    setAttr(svg, 'aria-label', ariaLabel);
  } else {
    setAttr(svg, 'aria-hidden', 'true');
  }

  const outlinePathEl = createSvgNode(doc, 'path');
  if (outlinePathEl) {
    setClass(outlinePathEl, 'drydock-hull-outline');
    setAttr(outlinePathEl, 'd', spec.outlinePath);
    svg.appendChild?.(outlinePathEl);
  }

  if (includeDetail && spec.detailPath) {
    const detailPathEl = createSvgNode(doc, 'path');
    if (detailPathEl) {
      setClass(detailPathEl, 'drydock-hull-detail');
      setAttr(detailPathEl, 'd', spec.detailPath);
      svg.appendChild?.(detailPathEl);
    }
  }

  return svg;
}

/**
 * Updates an existing hull outline `<svg>` created by `createHullOutlineSvg`
 * to reflect a new hull key, memoizing on `svgEl._appliedHullKey`.
 *
 * @param {Element|null} svgEl
 * @param {string|null|undefined} hullKey
 * @param {{ includeDetail?: boolean }} [options]
 * @returns {object}
 */
export function updateHullOutlineSvg(svgEl, hullKey, { includeDetail = true } = {}) {
  const spec = getHullDiagramSpec(hullKey);
  if (!svgEl || svgEl._appliedHullKey === spec.id) {
    return spec;
  }

  svgEl._appliedHullKey = spec.id;
  setAttr(svgEl, 'data-hull', spec.id);

  const outlinePathEl = findByClass(svgEl, 'drydock-hull-outline');
  if (outlinePathEl) {
    setAttr(outlinePathEl, 'd', spec.outlinePath);
  }

  if (includeDetail && spec.detailPath) {
    const detailPathEl = findByClass(svgEl, 'drydock-hull-detail');
    if (detailPathEl) {
      setAttr(detailPathEl, 'd', spec.detailPath);
    }
  }

  return spec;
}
