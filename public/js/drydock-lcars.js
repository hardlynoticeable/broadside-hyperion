/**
 * BROADSIDE HYPERION — Star Trek LCARS Drydock Console Controller
 *
 * Progressively enhances the Drydock / Lobby native <select> controls into
 * solid-colored LCARS pill bars with sliding option drawers while keeping the
 * underlying DOM IDs, labels, <select> elements, and WebSocket protocol intact.
 *
 * Pure ES module, headless-safe (no-ops cleanly without DOM/createElement),
 * zero external dependencies, and strictly emoji-free.
 */

const FLASH_DURATION_MS = 280;

/**
 * Splits an option label such as "FRIGATE (BALANCED / 1000 HP)" into
 * `{ main: 'FRIGATE', meta: 'BALANCED / 1000 HP' }`.
 *
 * @param {string} rawText
 * @returns {{ main: string, meta: string }}
 */
export function parseOptionLabel(rawText) {
  const trimmed = String(rawText ?? '').trim();
  const match = trimmed.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
  if (match) {
    return {
      main: match[1].trim(),
      meta: match[2].trim(),
    };
  }
  return {
    main: trimmed,
    meta: '',
  };
}

/**
 * Trims a label string and removes a trailing colon if present.
 *
 * @param {string} rawLabel
 * @returns {string}
 */
export function stripLabelColon(rawLabel) {
  return String(rawLabel ?? '').trim().replace(/:\s*$/, '');
}

/**
 * Enhances Drydock outfitting and display settings controls into sliding LCARS
 * pill drawers and inline pill strips.
 */
export class DrydockLcarsController {
  /**
   * @param {object} [options]
   * @param {Element|null} [options.root=null] - Root container (defaults to #lobby-overlay)
   * @param {((kind: 'open'|'close'|'select') => void)|null} [options.onSound=null] - Optional chirp callback
   * @param {number} [options.autoCloseDelayMs=160] - Delay before closing an outfitting drawer after selection
   */
  constructor({ root = null, onSound = null, autoCloseDelayMs = 160 } = {}) {
    this.root = root;
    this.onSound = typeof onSound === 'function' ? onSound : null;
    this.autoCloseDelayMs = Number.isFinite(autoCloseDelayMs) ? autoCloseDelayMs : 160;

    this.drawers = new Map();
    this.graphicsStrips = new Map();
    this.graphicsDrawer = null;

    this._timers = new Set();
    this._listeners = [];
    this._initialized = false;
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
   * Schedules a tracked timer.
   * @private
   */
  _setTimeout(fn, delayMs) {
    const id = setTimeout(() => {
      this._timers.delete(id);
      fn();
    }, delayMs);
    if (typeof id?.unref === 'function') id.unref();
    this._timers.add(id);
    return id;
  }

  /**
   * Cancels a tracked timer.
   * @private
   */
  _clearTimeout(id) {
    if (id === null || id === undefined) return;
    clearTimeout(id);
    this._timers.delete(id);
  }

  /**
   * Reads option entries from a native <select>.
   * @private
   */
  _extractOptions(select) {
    const rawOptions = select.options && select.options.length > 0
      ? Array.from(select.options)
      : Array.from(select.querySelectorAll?.('option') || []);
    return rawOptions.map((opt) => {
      const value = String(opt.value ?? '');
      const rawText = String(opt.textContent ?? opt.text ?? '');
      const parsed = parseOptionLabel(rawText);
      return {
        value,
        rawText: rawText.trim(),
        main: parsed.main,
        meta: parsed.meta,
      };
    });
  }

  /**
   * Builds and wires the LCARS controls inside the Drydock root element.
   * Safe no-op in headless or minimal mock environments.
   *
   * @returns {boolean} True when enhanced, false otherwise
   */
  init() {
    if (this._initialized) return false;
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      return false;
    }

    const root = this.root || document.getElementById?.('lobby-overlay');
    if (!root || typeof root.querySelectorAll !== 'function') {
      return false;
    }

    // 1. Ship Outfitting Sliding Pill Drawers (.drydock-row and Screen 3 .ship-outfit-row)
    const drydockRows = Array.from(root.querySelectorAll('.drydock-row, .ship-outfit-row') || []);
    for (const row of drydockRows) {
      const select = row.querySelector?.('select');
      const label = row.querySelector?.('label');
      if (!select || !select.id || !label) continue;
      if (row.querySelector?.('.lcars-pill-drawer')) continue;

      const isShipRow = Boolean(row.classList?.contains?.('ship-outfit-row'));
      const group = String(row.dataset?.lcarsGroup || (isShipRow ? 'ship' : ''));
      const code = String(row.dataset?.lcarsCode || '');
      const tone = String(row.dataset?.lcarsTone || 'amber');
      const cleanLabel = stripLabelColon(label.textContent || '');
      const options = this._extractOptions(select);
      const prefix = group === 'alpha' ? 'A' : group === 'omega' ? 'O' : 'S';

      select.classList?.add('lcars-native-select');
      select.setAttribute?.('tabindex', '-1');
      select.setAttribute?.('aria-hidden', 'true');
      label.classList?.add('lcars-native-label');

      const drawerEl = document.createElement('div');
      drawerEl.className = 'lcars-pill-drawer';
      drawerEl.dataset.lcarsSelect = select.id;
      drawerEl.dataset.lcarsGroup = group;
      drawerEl.dataset.lcarsTone = tone;
      drawerEl.dataset.open = 'false';
      if (isShipRow) {
        row.style?.setProperty?.('position', 'relative');
        drawerEl.style?.setProperty?.('grid-column', '1 / -1');
      }

      const trayId = `lcars-tray-${select.id}`;

      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className = 'lcars-drawer-trigger';
      trigger.setAttribute('aria-expanded', 'false');
      trigger.setAttribute('aria-controls', trayId);

      const capSpan = document.createElement('span');
      capSpan.className = 'lcars-pill-cap';
      const codeSpan = document.createElement('span');
      codeSpan.className = 'lcars-pill-code';
      codeSpan.textContent = code;
      const labelSpan = document.createElement('span');
      labelSpan.className = 'lcars-pill-label';
      labelSpan.textContent = cleanLabel;
      capSpan.appendChild(codeSpan);
      capSpan.appendChild(labelSpan);

      const valSpan = document.createElement('span');
      valSpan.className = 'lcars-pill-value';
      const mainSpan = document.createElement('span');
      mainSpan.className = 'lcars-pill-main';
      const metaSpan = document.createElement('span');
      metaSpan.className = 'lcars-pill-meta';
      valSpan.appendChild(mainSpan);
      valSpan.appendChild(metaSpan);

      const endcapSpan = document.createElement('span');
      endcapSpan.className = 'lcars-pill-endcap';
      endcapSpan.setAttribute('aria-hidden', 'true');
      const chevronSpan = document.createElement('span');
      chevronSpan.className = 'lcars-chevron';
      endcapSpan.appendChild(chevronSpan);

      trigger.appendChild(capSpan);
      trigger.appendChild(valSpan);
      trigger.appendChild(endcapSpan);

      const tray = document.createElement('div');
      tray.id = trayId;
      tray.className = 'lcars-drawer-tray';
      tray.setAttribute('role', 'listbox');
      tray.setAttribute('aria-label', cleanLabel);
      tray.setAttribute('aria-hidden', 'true');

      const trayClip = document.createElement('div');
      trayClip.className = 'lcars-drawer-clip';
      const trayInner = document.createElement('div');
      trayInner.className = 'lcars-drawer-tray-inner';

      const optionButtons = [];
      options.forEach((opt, idx) => {
        const optBtn = document.createElement('button');
        optBtn.type = 'button';
        optBtn.className = 'lcars-option-pill';
        optBtn.setAttribute('role', 'option');
        optBtn.dataset.value = opt.value;
        optBtn.setAttribute('aria-selected', 'false');
        optBtn.style?.setProperty?.('--lcars-opt-idx', String(idx));

        const optCode = document.createElement('span');
        optCode.className = 'lcars-opt-code';
        optCode.textContent = `${prefix}${idx + 1}`;
        optBtn.appendChild(optCode);

        const optMain = document.createElement('span');
        optMain.className = 'lcars-opt-main';
        optMain.textContent = opt.main;
        optBtn.appendChild(optMain);

        if (opt.meta) {
          const optMeta = document.createElement('span');
          optMeta.className = 'lcars-opt-meta';
          optMeta.textContent = opt.meta;
          optBtn.appendChild(optMeta);
        }

        this._trackListener(optBtn, 'click', (e) => {
          e?.preventDefault?.();
          this.selectOption(select.id, opt.value);
        });

        trayInner.appendChild(optBtn);
        optionButtons.push(optBtn);
      });

      trayClip.appendChild(trayInner);
      tray.appendChild(trayClip);
      drawerEl.appendChild(trigger);
      drawerEl.appendChild(tray);
      row.appendChild(drawerEl);

      this._trackListener(trigger, 'click', (e) => {
        e?.preventDefault?.();
        this.toggleDrawer(select.id);
      });

      this._trackListener(select, 'change', () => {
        this.syncSelect(select.id);
      });

      this._trackListener(drawerEl, 'keydown', (e) => {
        const entry = this.drawers.get(select.id);
        if (!entry || !entry.open) return;

        if (e.key === 'Escape') {
          e.preventDefault?.();
          e.stopPropagation?.();
          this.closeDrawer(select.id);
          trigger.focus?.();
          return;
        }

        if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && optionButtons.length > 0) {
          e.preventDefault?.();
          const activeIdx = optionButtons.indexOf(document.activeElement);
          const step = e.key === 'ArrowDown' ? 1 : -1;
          const nextIdx = activeIdx === -1
            ? (e.key === 'ArrowDown' ? 0 : optionButtons.length - 1)
            : (activeIdx + step + optionButtons.length) % optionButtons.length;
          optionButtons[nextIdx]?.focus?.();
        }
      });

      this.drawers.set(select.id, {
        id: select.id,
        row,
        select,
        label,
        el: drawerEl,
        trigger,
        mainEl: mainSpan,
        metaEl: metaSpan,
        tray,
        options,
        optionButtons,
        group,
        code,
        tone,
        open: false,
        lastValue: null,
        closeTimer: null,
        flashTimer: null,
      });
    }

    // 2. Display / Graphics Sliding Drawer & Inline Pill Strips
    const gfxContainer = root.querySelector?.('#graphics-settings') || document.getElementById?.('graphics-settings');
    const gfxTrigger = root.querySelector?.('#btn-toggle-graphics-drawer') || document.getElementById?.('btn-toggle-graphics-drawer');
    const gfxTray = root.querySelector?.('#lcars-graphics-tray') || document.getElementById?.('lcars-graphics-tray');

    if (gfxContainer && gfxTrigger && gfxTray) {
      const initialOpen = gfxContainer.dataset?.open === 'true';
      this.graphicsDrawer = {
        container: gfxContainer,
        trigger: gfxTrigger,
        tray: gfxTray,
        open: initialOpen,
      };
      this._trackListener(gfxTrigger, 'click', (e) => {
        e?.preventDefault?.();
        this.toggleGraphicsDrawer();
      });
    }

    const gfxRows = Array.from(root.querySelectorAll('.lcars-graphics-row') || []);
    gfxRows.forEach((row, rowIdx) => {
      const select = row.querySelector?.('select');
      const label = row.querySelector?.('label');
      if (!select || !select.id || !label) return;
      if (row.querySelector?.('.lcars-strip-row')) return;

      const tone = String(row.dataset?.lcarsTone || 'lilac');
      const cleanLabel = stripLabelColon(label.textContent || '');
      const options = this._extractOptions(select);

      select.classList?.add('lcars-native-select');
      select.setAttribute?.('tabindex', '-1');
      select.setAttribute?.('aria-hidden', 'true');
      label.classList?.add('lcars-native-label');

      const stripRow = document.createElement('div');
      stripRow.className = 'lcars-strip-row';
      stripRow.dataset.lcarsSelect = select.id;
      stripRow.dataset.lcarsTone = tone;
      stripRow.style?.setProperty?.('--lcars-row-idx', String(rowIdx));

      const cap = document.createElement('span');
      cap.className = 'lcars-strip-cap';
      cap.textContent = cleanLabel;

      const strip = document.createElement('div');
      strip.className = 'lcars-pill-strip';
      strip.setAttribute('role', 'radiogroup');
      strip.setAttribute('aria-label', cleanLabel);

      const optionButtons = [];
      options.forEach((opt, optIdx) => {
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'lcars-strip-pill';
        pill.setAttribute('role', 'radio');
        pill.dataset.value = opt.value;
        pill.setAttribute('aria-checked', 'false');
        pill.style?.setProperty?.('--lcars-opt-idx', String(optIdx));
        pill.textContent = opt.rawText;

        this._trackListener(pill, 'click', (e) => {
          e?.preventDefault?.();
          this.selectOption(select.id, opt.value);
        });

        strip.appendChild(pill);
        optionButtons.push(pill);
      });

      this._trackListener(strip, 'keydown', (e) => {
        if ((e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') || optionButtons.length === 0) return;
        e.preventDefault?.();
        const activeIdx = optionButtons.indexOf(document.activeElement);
        const step = e.key === 'ArrowRight' ? 1 : -1;
        const nextIdx = activeIdx === -1
          ? 0
          : (activeIdx + step + optionButtons.length) % optionButtons.length;
        optionButtons[nextIdx]?.focus?.();
      });

      this._trackListener(select, 'change', () => {
        this.syncSelect(select.id);
      });

      stripRow.appendChild(cap);
      stripRow.appendChild(strip);
      row.appendChild(stripRow);

      this.graphicsStrips.set(select.id, {
        id: select.id,
        row,
        select,
        label,
        el: stripRow,
        strip,
        options,
        optionButtons,
        tone,
        lastValue: null,
        flashTimer: null,
      });
    });

    // 3. Document-level Escape closes open LCARS drawers inside the Drydock console
    if (typeof document.addEventListener === 'function') {
      this._trackListener(document, 'keydown', (e) => {
        if (e.key !== 'Escape') return;
        const hasOpenOutfitting = Array.from(this.drawers.values()).some((d) => d.open);
        const hasOpenGraphics = Boolean(this.graphicsDrawer?.open);
        if (!hasOpenOutfitting && !hasOpenGraphics) return;
        e.stopPropagation?.();
        this.closeAll({ silent: false });
      });
    }

    this.syncAll();
    this._initialized = true;
    return true;
  }

  /**
   * Toggles an outfitting sliding drawer open/closed.
   *
   * @param {string} selectId
   * @returns {boolean}
   */
  toggleDrawer(selectId) {
    const drawer = this.drawers.get(selectId);
    if (!drawer) return false;
    return drawer.open ? this.closeDrawer(selectId) : this.openDrawer(selectId);
  }

  /**
   * Slides an outfitting drawer open, closing any sibling open drawer in the same group.
   *
   * @param {string} selectId
   * @returns {boolean}
   */
  openDrawer(selectId) {
    const drawer = this.drawers.get(selectId);
    if (!drawer || drawer.select?.disabled) return false;

    if (drawer.closeTimer) {
      this._clearTimeout(drawer.closeTimer);
      drawer.closeTimer = null;
    }

    if (drawer.group) {
      for (const other of this.drawers.values()) {
        if (other !== drawer && other.open && other.group === drawer.group) {
          this.closeDrawer(other.id, { silent: true });
        }
      }
    }

    const changed = !drawer.open;
    drawer.open = true;
    drawer.el.dataset.open = 'true';
    drawer.el.classList?.add('is-open');
    drawer.trigger.setAttribute?.('aria-expanded', 'true');
    drawer.tray.setAttribute?.('aria-hidden', 'false');

    if (changed) {
      this.onSound?.('open');
    }
    return true;
  }

  /**
   * Slides an outfitting drawer closed.
   *
   * @param {string} selectId
   * @param {object} [options]
   * @param {boolean} [options.silent=false]
   * @returns {boolean}
   */
  closeDrawer(selectId, { silent = false } = {}) {
    const drawer = this.drawers.get(selectId);
    if (!drawer) return false;

    if (drawer.closeTimer) {
      this._clearTimeout(drawer.closeTimer);
      drawer.closeTimer = null;
    }

    const wasOpen = drawer.open;
    drawer.open = false;
    drawer.el.dataset.open = 'false';
    drawer.el.classList?.remove('is-open');
    drawer.trigger.setAttribute?.('aria-expanded', 'false');
    drawer.tray.setAttribute?.('aria-hidden', 'true');

    if (wasOpen && !silent) {
      this.onSound?.('close');
    }
    return wasOpen;
  }

  /**
   * Toggles the Display / Graphics sliding drawer.
   *
   * @returns {boolean}
   */
  toggleGraphicsDrawer() {
    if (!this.graphicsDrawer) return false;
    return this.setGraphicsDrawerOpen(!this.graphicsDrawer.open);
  }

  /**
   * Sets the open state of the Display / Graphics sliding drawer.
   *
   * @param {boolean} open
   * @param {object} [options]
   * @param {boolean} [options.silent=false]
   * @returns {boolean}
   */
  setGraphicsDrawerOpen(open, { silent = false } = {}) {
    if (!this.graphicsDrawer) return false;
    const next = Boolean(open);
    const changed = this.graphicsDrawer.open !== next;
    this.graphicsDrawer.open = next;
    this.graphicsDrawer.container.dataset.open = next ? 'true' : 'false';
    this.graphicsDrawer.container.classList?.toggle('is-open', next);
    this.graphicsDrawer.trigger.setAttribute?.('aria-expanded', next ? 'true' : 'false');
    this.graphicsDrawer.tray.setAttribute?.('aria-hidden', next ? 'false' : 'true');

    if (changed && !silent) {
      this.onSound?.(next ? 'open' : 'close');
    }
    return changed;
  }

  /**
   * Triggers a brief `.lcars-flash` highlight on a pill element.
   * @private
   */
  _triggerFlash(entry, targetEl) {
    if (!targetEl) return;
    if (entry.flashTimer) {
      this._clearTimeout(entry.flashTimer);
      entry.flashTimer = null;
    }
    targetEl.classList?.remove('lcars-flash');
    targetEl.classList?.add('lcars-flash');
    entry.flashTimer = this._setTimeout(() => {
      entry.flashTimer = null;
      targetEl.classList?.remove('lcars-flash');
    }, FLASH_DURATION_MS);
  }

  /**
   * Selects an option for either an outfitting drawer or a graphics strip,
   * dispatching a native `change` event on the underlying `<select>`.
   *
   * @param {string} selectId
   * @param {string} value
   * @returns {boolean}
   */
  selectOption(selectId, value) {
    const drawer = this.drawers.get(selectId);
    const stripEntry = this.graphicsStrips.get(selectId);
    const entry = drawer || stripEntry;
    if (!entry) return false;
    if (drawer && drawer.select?.disabled) return false;

    const strVal = String(value);
    entry.select.value = strVal;
    this.syncSelect(selectId, { force: true });

    const ev = typeof Event === 'function'
      ? new Event('change', { bubbles: true })
      : { type: 'change' };
    entry.select.dispatchEvent?.(ev);

    this.onSound?.('select');

    if (drawer) {
      this._triggerFlash(drawer, drawer.trigger);

      const reducedMotion = Boolean(
        typeof window !== 'undefined' &&
        window?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
      );
      const delay = this.autoCloseDelayMs <= 0 || reducedMotion ? 0 : this.autoCloseDelayMs;

      if (drawer.closeTimer) {
        this._clearTimeout(drawer.closeTimer);
        drawer.closeTimer = null;
      }

      if (delay === 0) {
        this.closeDrawer(selectId, { silent: true });
      } else {
        drawer.closeTimer = this._setTimeout(() => {
          drawer.closeTimer = null;
          this.closeDrawer(selectId, { silent: true });
        }, delay);
      }
    } else if (stripEntry) {
      const clickedPill = stripEntry.optionButtons.find((btn) => btn.dataset?.value === strVal);
      this._triggerFlash(stripEntry, clickedPill);
    }

    return true;
  }

  /**
   * Synchronizes the LCARS readout and active pill state from the native `<select>`.
   * Never alters drawer open/closed state.
   *
   * @param {string} selectId
   * @param {object} [options]
   * @param {boolean} [options.force=false]
   * @returns {boolean}
   */
  syncSelect(selectId, { force = false } = {}) {
    const drawer = this.drawers.get(selectId);
    if (drawer) {
      const isDisabled = Boolean(drawer.select.disabled);
      if (drawer.trigger) drawer.trigger.disabled = isDisabled;
      drawer.el?.classList?.toggle?.('is-disabled', isDisabled);
      if (isDisabled && drawer.open) {
        this.closeDrawer(selectId, { silent: true });
      }

      const currentValue = String(drawer.select.value ?? '');
      if (!force && drawer.lastValue === currentValue) {
        return false;
      }
      drawer.lastValue = currentValue;

      const matched = drawer.options.find((opt) => opt.value === currentValue) || drawer.options[0] || null;
      if (drawer.mainEl) {
        drawer.mainEl.textContent = matched ? matched.main : currentValue;
      }
      if (drawer.metaEl) {
        drawer.metaEl.textContent = matched ? matched.meta : '';
        drawer.metaEl.classList?.toggle('hidden', !matched || !matched.meta);
      }

      const activeVal = matched ? matched.value : currentValue;
      for (const optBtn of drawer.optionButtons) {
        const isSelected = optBtn.dataset?.value === activeVal;
        optBtn.classList?.toggle('is-selected', isSelected);
        optBtn.setAttribute?.('aria-selected', isSelected ? 'true' : 'false');
      }
      return true;
    }

    const stripEntry = this.graphicsStrips.get(selectId);
    if (stripEntry) {
      const currentValue = String(stripEntry.select.value ?? '');
      if (!force && stripEntry.lastValue === currentValue) {
        return false;
      }
      stripEntry.lastValue = currentValue;

      const matched = stripEntry.options.find((opt) => opt.value === currentValue) || stripEntry.options[0] || null;
      const activeVal = matched ? matched.value : currentValue;
      for (const pill of stripEntry.optionButtons) {
        const isSelected = pill.dataset?.value === activeVal;
        pill.classList?.toggle('is-selected', isSelected);
        pill.setAttribute?.('aria-checked', isSelected ? 'true' : 'false');
      }
      return true;
    }

    return false;
  }

  /**
   * Synchronizes every outfitting drawer and graphics strip with its underlying `<select>`.
   */
  syncAll() {
    for (const id of this.drawers.keys()) {
      this.syncSelect(id);
    }
    for (const id of this.graphicsStrips.keys()) {
      this.syncSelect(id);
    }
  }

  /**
   * Retracts all open outfitting drawers and the display graphics drawer.
   *
   * @param {object} [options]
   * @param {boolean} [options.silent=true]
   */
  closeAll({ silent = true } = {}) {
    let anyClosed = false;
    for (const drawer of this.drawers.values()) {
      if (drawer.open) {
        this.closeDrawer(drawer.id, { silent: true });
        anyClosed = true;
      } else if (drawer.closeTimer) {
        this._clearTimeout(drawer.closeTimer);
        drawer.closeTimer = null;
      }
    }
    if (this.graphicsDrawer?.open) {
      this.setGraphicsDrawerOpen(false, { silent: true });
      anyClosed = true;
    }
    if (anyClosed && !silent) {
      this.onSound?.('close');
    }
  }

  /**
   * Releases timers, listeners, and internal DOM references.
   */
  destroy() {
    for (const id of this._timers) {
      clearTimeout(id);
    }
    this._timers.clear();

    for (const unbind of this._listeners) {
      try {
        unbind();
      } catch (e) {
        // Ignore teardown listener errors
      }
    }
    this._listeners = [];

    this.drawers.clear();
    this.graphicsStrips.clear();
    this.graphicsDrawer = null;
    this._initialized = false;
  }
}
