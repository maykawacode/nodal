// Bounded snapshot undo/redo stack for Nodal (zero DOM dependencies).
// Stores canonical JSON snapshots so structural edits (add/remove/score/rename/color/pin)
// can be undone and redone reliably without complex per-action inverse commands.

export class HistoryStack {
  constructor(maxEntries = 40) {
    this.maxEntries = Math.max(2, maxEntries);
    this.entries = [];
    this.cursor = -1;
    this._lastCoalesceKey = null;
    this._lastCoalesceMs = 0;
  }

  reset(initialSnapshot) {
    this.entries = initialSnapshot ? [initialSnapshot] : [];
    this.cursor = this.entries.length - 1;
    this._lastCoalesceKey = null;
    this._lastCoalesceMs = 0;
  }

  current() {
    return this.cursor >= 0 ? this.entries[this.cursor] : null;
  }

  /**
   * Replace the current entry in place (e.g., recording settled coordinates
   * for the active tip state without creating a new undo step).
   */
  updateCurrent(snapshot) {
    if (this.cursor < 0 || !snapshot) return false;
    this.entries[this.cursor] = snapshot;
    return true;
  }

  canUndo() {
    return this.cursor > 0;
  }

  canRedo() {
    return this.cursor >= 0 && this.cursor < this.entries.length - 1;
  }

  /**
   * Push a new snapshot. Deduplicates identical consecutive snapshots (both primitive
   * strings and { json, ... } snapshot objects), and coalesces rapid edits sharing a key.
   */
  push(snapshot, { coalesceKey = null, coalesceMs = 700, now = Date.now() } = {}) {
    if (!snapshot) return false;
    const prev = this.cursor >= 0 ? this.entries[this.cursor] : null;
    if (prev === snapshot) return false;
    if (
      prev &&
      typeof prev === 'object' &&
      typeof snapshot === 'object' &&
      typeof prev.json === 'string' &&
      prev.json === snapshot.json
    ) {
      return false;
    }

    const atTip = this.cursor === this.entries.length - 1;
    if (
      coalesceKey &&
      atTip &&
      this.cursor > 0 &&
      coalesceKey === this._lastCoalesceKey &&
      now - this._lastCoalesceMs <= coalesceMs
    ) {
      this.entries[this.cursor] = snapshot;
      this._lastCoalesceMs = now;
      return true;
    }

    // Drop any redo branch ahead of the cursor
    if (this.cursor < this.entries.length - 1) {
      this.entries.length = this.cursor + 1;
    }

    this.entries.push(snapshot);
    if (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }
    this.cursor = this.entries.length - 1;
    this._lastCoalesceKey = coalesceKey;
    this._lastCoalesceMs = now;
    return true;
  }

  undo() {
    if (!this.canUndo()) return null;
    this.cursor--;
    this._lastCoalesceKey = null;
    return this.entries[this.cursor];
  }

  redo() {
    if (!this.canRedo()) return null;
    this.cursor++;
    this._lastCoalesceKey = null;
    return this.entries[this.cursor];
  }
}
