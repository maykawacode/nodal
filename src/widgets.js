// Self-contained studio UI widgets for Nodal:
// - LinkScrubber: dual-handle Link Strength slider + 16-bin score histogram + keyboard a11y.
// - NodePopover: inline item rename (live preview + Escape revert), custom color swatches, and pin toggle.

import { NODE_COLOR_SWATCHES } from './config.js';
import { computeEdgeHistogram } from './document.js';

const SCRUBBER_HIST_BINS = 16;

export class LinkScrubber {
  constructor(store) {
    this.store = store;
    this._scrub = null;
    this._histBars = [];

    this.els = {
      lowVal: document.getElementById('scrubber-low-val'),
      highVal: document.getElementById('scrubber-high-val'),
      track: document.getElementById('scrubber-track'),
      hist: document.getElementById('scrubber-hist'),
      band: document.getElementById('scrubber-band'),
      lowHandle: document.getElementById('scrubber-low-handle'),
      highHandle: document.getElementById('scrubber-high-handle'),
    };

    this._initHistogram();
    this._bind();
  }

  _initHistogram() {
    const host = this.els.hist;
    if (!host) return;
    host.textContent = '';
    this._histBars = [];
    for (let i = 0; i < SCRUBBER_HIST_BINS; i++) {
      const bar = document.createElement('span');
      bar.className = 'scrubber-hist-bar';
      bar.style.height = '0%';
      host.appendChild(bar);
      this._histBars.push(bar);
    }
  }

  syncHistogram() {
    const doc = this.store.doc;
    if (!doc || this._histBars.length === 0) return;
    const { counts, maxCount } = computeEdgeHistogram(doc, SCRUBBER_HIST_BINS, this.store.runtime.visibleMask);
    for (let i = 0; i < this._histBars.length; i++) {
      const pct = maxCount > 0 && counts[i] > 0
        ? Math.max(12, Math.round((counts[i] / maxCount) * 100))
        : 0;
      this._histBars[i].style.height = `${pct}%`;
    }
  }

  sync() {
    const doc = this.store.doc;
    if (!doc) return;
    const e = this.els;
    const lo = doc.view.edgeLower;
    const hi = doc.view.edgeUpper;
    e.lowVal.textContent = lo.toFixed(2);
    e.highVal.textContent = hi.toFixed(2);
    e.lowHandle.style.left = `${lo * 100}%`;
    e.highHandle.style.left = `${hi * 100}%`;
    e.lowHandle.setAttribute('aria-valuenow', lo.toFixed(2));
    e.highHandle.setAttribute('aria-valuenow', hi.toFixed(2));
    e.band.style.left = `${lo * 100}%`;
    e.band.style.width = `${Math.max(0, (hi - lo) * 100)}%`;
  }

  _bind() {
    const e = this.els;
    const track = e.track;

    const clientXToUnit = clientX => {
      const rect = track.getBoundingClientRect();
      return Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    };

    const endScrub = commitDirty => {
      if (!this._scrub) return;
      this._scrub = null;
      e.lowHandle.classList.remove('dragging');
      e.highHandle.classList.remove('dragging');
      if (this.store.doc) {
        this.store.setEdgeRange(
          this.store.doc.view.edgeLower,
          this.store.doc.view.edgeUpper,
          { markDirty: commitDirty, live: false }
        );
      }
    };

    e.lowHandle.addEventListener('pointerdown', ev => {
      if (!this.store.doc) return;
      ev.stopPropagation();
      this._scrub = { mode: 'low', pointerId: ev.pointerId };
      e.lowHandle.classList.add('dragging');
      track.setPointerCapture?.(ev.pointerId);
    });

    e.highHandle.addEventListener('pointerdown', ev => {
      if (!this.store.doc) return;
      ev.stopPropagation();
      this._scrub = { mode: 'high', pointerId: ev.pointerId };
      e.highHandle.classList.add('dragging');
      track.setPointerCapture?.(ev.pointerId);
    });

    e.band.addEventListener('pointerdown', ev => {
      const doc = this.store.doc;
      if (!doc) return;
      ev.stopPropagation();
      this._scrub = {
        mode: 'band',
        pointerId: ev.pointerId,
        startVal: clientXToUnit(ev.clientX),
        startLo: doc.view.edgeLower,
        startHi: doc.view.edgeUpper,
      };
      track.setPointerCapture?.(ev.pointerId);
    });

    track.addEventListener('pointerdown', ev => {
      const doc = this.store.doc;
      if (!doc || this._scrub) return;
      const u = clientXToUnit(ev.clientX);
      const dLo = Math.abs(u - doc.view.edgeLower);
      const dHi = Math.abs(u - doc.view.edgeUpper);
      const mode = dLo <= dHi ? 'low' : 'high';
      this._scrub = { mode, pointerId: ev.pointerId };
      if (mode === 'low') {
        this.store.setEdgeRange(Math.min(u, doc.view.edgeUpper - 0.02), doc.view.edgeUpper, { live: true });
      } else {
        this.store.setEdgeRange(doc.view.edgeLower, Math.max(u, doc.view.edgeLower + 0.02), { live: true });
      }
      track.setPointerCapture?.(ev.pointerId);
    });

    track.addEventListener('pointermove', ev => {
      const doc = this.store.doc;
      if (!doc || !this._scrub || ev.pointerId !== this._scrub.pointerId) return;
      const u = clientXToUnit(ev.clientX);
      if (this._scrub.mode === 'low') {
        this.store.setEdgeRange(Math.max(0, Math.min(u, doc.view.edgeUpper - 0.02)), doc.view.edgeUpper, { live: true });
      } else if (this._scrub.mode === 'high') {
        this.store.setEdgeRange(doc.view.edgeLower, Math.min(1, Math.max(u, doc.view.edgeLower + 0.02)), { live: true });
      } else if (this._scrub.mode === 'band') {
        const span = this._scrub.startHi - this._scrub.startLo;
        const delta = u - this._scrub.startVal;
        const nextLo = Math.max(0, Math.min(1 - span, this._scrub.startLo + delta));
        this.store.setEdgeRange(nextLo, nextLo + span, { live: true });
      }
    });

    track.addEventListener('pointerup', ev => {
      if (this._scrub && ev.pointerId === this._scrub.pointerId) endScrub(true);
    });
    track.addEventListener('pointercancel', () => endScrub(false));
    track.addEventListener('lostpointercapture', () => endScrub(false));

    const bindHandleKeys = (handle, which) => {
      handle.tabIndex = 0;
      handle.setAttribute('aria-valuemin', '0');
      handle.setAttribute('aria-valuemax', '1');
      handle.addEventListener('keydown', ev => {
        const doc = this.store.doc;
        if (!doc) return;
        const step = ev.shiftKey ? 0.1 : 0.02;
        let delta = 0;
        if (ev.key === 'ArrowRight' || ev.key === 'ArrowUp') delta = step;
        else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowDown') delta = -step;
        else if (ev.key === 'Home') delta = -1;
        else if (ev.key === 'End') delta = 1;
        else return;

        ev.preventDefault();
        ev.stopPropagation();
        if (which === 'low') {
          const nextLo = Math.max(0, Math.min(doc.view.edgeLower + delta, doc.view.edgeUpper - 0.02));
          this.store.setEdgeRange(nextLo, doc.view.edgeUpper, { markDirty: true });
        } else {
          const nextHi = Math.min(1, Math.max(doc.view.edgeUpper + delta, doc.view.edgeLower + 0.02));
          this.store.setEdgeRange(doc.view.edgeLower, nextHi, { markDirty: true });
        }
      });
    };
    bindHandleKeys(e.lowHandle, 'low');
    bindHandleKeys(e.highHandle, 'high');
  }
}

export class NodePopover {
  constructor(store) {
    this.store = store;
    this._prevFocus = null;
    this._originalLabel = '';
    this._committed = false;

    this.els = {
      root: document.getElementById('node-popover'),
      name: document.getElementById('popover-name'),
      swatches: document.getElementById('popover-swatches'),
      lock: document.getElementById('popover-lock'),
      close: document.getElementById('popover-close'),
    };

    this.els.name.maxLength = 64;
    this._initSwatches();
    this._bind();
  }

  isOpen() {
    return !this.els.root.classList.contains('hidden');
  }

  _initSwatches() {
    const container = this.els.swatches;
    container.textContent = '';
    for (const color of NODE_COLOR_SWATCHES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch-btn';
      b.dataset.color = color;
      b.style.background = color;
      b.title = color;
      b.setAttribute('aria-label', `Color ${color}`);
      container.appendChild(b);
    }
    const autoBtn = document.createElement('button');
    autoBtn.type = 'button';
    autoBtn.className = 'swatch-auto';
    autoBtn.dataset.color = '';
    autoBtn.textContent = 'Auto';
    autoBtn.title = 'Reset to automatic importance color';
    container.appendChild(autoBtn);
  }

  sync() {
    const idx = this.store.runtime.popoverNodeIndex;
    const doc = this.store.doc;
    if (!doc || idx < 0 || idx >= doc.nodes.length) return;
    const node = doc.nodes[idx];
    if (document.activeElement !== this.els.name) {
      this.els.name.value = node.label;
    }
    this.els.lock.textContent = node.locked ? 'Unpin Item' : 'Pin Item';
    for (const btn of this.els.swatches.children) {
      if (btn.classList.contains('swatch-btn')) {
        btn.classList.toggle('selected', node.customColor === btn.dataset.color);
      }
    }
  }

  _commitOrRevertName(commit) {
    const idx = this.store.runtime.popoverNodeIndex;
    const doc = this.store.doc;
    if (!doc || idx < 0 || idx >= doc.nodes.length || this._committed) return;
    this._committed = true;
    const candidate = this.els.name.value.trim().slice(0, 64);
    if (commit && candidate && candidate !== this._originalLabel) {
      this.store.renameItem(idx, candidate, { commit: true });
    } else if (!commit && this._originalLabel) {
      this.store.renameItem(idx, this._originalLabel, { commit: false });
    }
  }

  open(idx, sx, sy) {
    const doc = this.store.doc;
    if (!doc || idx < 0 || idx >= doc.nodes.length) return;
    if (this.store.runtime.popoverNodeIndex !== -1 && this.store.runtime.popoverNodeIndex !== idx) {
      this._commitOrRevertName(true);
    }
    if (this.store.runtime.popoverNodeIndex === -1) {
      this._prevFocus = document.activeElement;
    }
    this._originalLabel = doc.nodes[idx].label;
    this._committed = false;
    this.store.setRuntime({ popoverNodeIndex: idx });
    this.sync();

    const pop = this.els.root;
    pop.classList.remove('hidden');
    const popW = 224;
    const popH = 165;
    const left = Math.max(10, Math.min(window.innerWidth - popW - 10, sx + 14));
    const top = Math.max(44, Math.min(window.innerHeight - popH - 48, sy - 20));
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    this.els.name.focus();
    this.els.name.select();
  }

  close({ commit = true } = {}) {
    const wasOpen = this.isOpen();
    if (wasOpen && this.store.runtime.popoverNodeIndex !== -1) {
      this._commitOrRevertName(commit);
    }
    if (this.store.runtime.popoverNodeIndex !== -1) {
      this.store.setRuntime({ popoverNodeIndex: -1 });
    }
    this.els.root.classList.add('hidden');
    if (wasOpen && this._prevFocus && typeof this._prevFocus.focus === 'function') {
      this._prevFocus.focus();
    }
    this._prevFocus = null;
  }

  _bind() {
    const e = this.els;
    e.swatches.addEventListener('click', ev => {
      const btn = ev.target.closest('button[data-color]');
      const idx = this.store.runtime.popoverNodeIndex;
      if (!btn || idx < 0) return;
      this.store.setItemColor(idx, btn.dataset.color || null);
      this.sync();
    });

    e.name.addEventListener('input', () => {
      const idx = this.store.runtime.popoverNodeIndex;
      if (idx < 0) return;
      const val = e.name.value.trim();
      if (val) {
        this._committed = false;
        this.store.renameItem(idx, val, { commit: false });
      }
    });

    e.name.addEventListener('keydown', ev => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        this.close({ commit: true });
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this.close({ commit: false });
      }
    });

    e.lock.addEventListener('click', () => {
      const idx = this.store.runtime.popoverNodeIndex;
      if (idx < 0) return;
      this.store.setItemPinned(idx);
      this.sync();
    });

    e.close.addEventListener('click', () => this.close({ commit: true }));
  }
}
