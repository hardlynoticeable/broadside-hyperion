/**
 * Snapshot delta decoder (client side, pure, no DOM, headless-safe).
 *
 * Reconstructs full snapshots from the server's full/delta `snapshot` messages
 * (see PLAN.md "Protocol spec"). Values copied from the previous base are shared
 * by reference; callers must treat snapshots as read-only.
 */
export class SnapshotDeltaDecoder {
  constructor() {
    this.reset();
  }

  /** Forget all state (call on every (re)connect). */
  reset() {
    /** @type {object|null} */
    this.base = null;
    /** @type {number|null} */
    this.lastSeq = null;
  }

  /**
   * Store a welcome snapshot as base. It has no seq, so any delta that arrives
   * before the first full broadcast is rejected (apply returns null).
   * @param {object} snapshot
   */
  acceptWelcome(snapshot) {
    this.base = snapshot || null;
    this.lastSeq = null;
  }

  /**
   * Apply a `snapshot` message.
   * @param {{ seq?: number, baseSeq?: number, unchanged?: string[], snapshot: object }} msg
   * @returns {object|null} the full snapshot, or null when a resync is required
   *   (the caller should send `{ type: 'snapshot_resync' }`); decoder state is unchanged then.
   */
  apply(msg) {
    if (!msg || !msg.snapshot) return null;
    if (!Array.isArray(msg.unchanged)) {
      this.base = msg.snapshot;
      this.lastSeq = msg.seq ?? null;
      return msg.snapshot;
    }
    if (this.base === null || this.lastSeq === null || msg.baseSeq !== this.lastSeq) return null;

    const snap = msg.snapshot;
    for (const path of msg.unchanged) {
      const parts = path.split('.');
      const leaf = parts[parts.length - 1];
      let from = this.base;
      let to = snap;
      for (let i = 0; i < parts.length - 1; i++) {
        from = from && typeof from === 'object' ? from[parts[i]] : undefined;
        to = to && typeof to === 'object' ? to[parts[i]] : undefined;
      }
      if (!to || typeof to !== 'object') continue; // never create parents
      if (!from || typeof from !== 'object') continue;
      if (from[leaf] !== undefined) to[leaf] = from[leaf];
    }
    this.base = snap;
    this.lastSeq = msg.seq;
    return snap;
  }
}
