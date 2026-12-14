// Self-contained studio UI widgets for Nodal:
// - LinkScrubber: dual-handle Link Strength slider + 16-bin score histogram + keyboard a11y.
// - NodePopover: inline item rename (live preview + Escape revert), custom color swatches, and pin toggle.
// - EdgePopover: inline link label, visual directionality (→ / — / ←), and directional strength editor.

import { NODE_COLOR_SWATCHES } from './config.js';
import { computeEdgeHistogram, getDirectedEdgeScore, getDirectedEdgeLabel, getEdgePair } from './document.js';
import { GRAPH_FILTERS, getEdgeDisplayScore } from './visuals.js';

const SCRUBBER_HIST_BINS = 16;

function quantizeScrubber(u) {
  return Math.round(Math.max(0, Math.min(1, Number(u) || 0)) * 100) / 100;
}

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
      const u = quantizeScrubber(clientXToUnit(ev.clientX));
      const dLo = Math.abs(u - doc.view.edgeLower);
      const dHi = Math.abs(u - doc.view.edgeUpper);
      const mode = dLo <= dHi ? 'low' : 'high';
      this._scrub = { mode, pointerId: ev.pointerId };
      if (mode === 'low') {
        this.store.setEdgeRange(quantizeScrubber(Math.min(u, doc.view.edgeUpper - 0.02)), doc.view.edgeUpper, { live: true });
      } else {
        this.store.setEdgeRange(doc.view.edgeLower, quantizeScrubber(Math.max(u, doc.view.edgeLower + 0.02)), { live: true });
      }
      track.setPointerCapture?.(ev.pointerId);
    });

    track.addEventListener('pointermove', ev => {
      const doc = this.store.doc;
      if (!doc || !this._scrub || ev.pointerId !== this._scrub.pointerId) return;
      const u = quantizeScrubber(clientXToUnit(ev.clientX));
      if (this._scrub.mode === 'low') {
        this.store.setEdgeRange(quantizeScrubber(Math.min(u, doc.view.edgeUpper - 0.02)), doc.view.edgeUpper, { live: true });
      } else if (this._scrub.mode === 'high') {
        this.store.setEdgeRange(doc.view.edgeLower, quantizeScrubber(Math.max(u, doc.view.edgeLower + 0.02)), { live: true });
      } else if (this._scrub.mode === 'band') {
        const span = this._scrub.startHi - this._scrub.startLo;
        const delta = u - this._scrub.startVal;
        const nextLo = quantizeScrubber(Math.max(0, Math.min(1 - span, this._scrub.startLo + delta)));
        const nextHi = quantizeScrubber(Math.min(1, nextLo + span));
        this.store.setEdgeRange(nextLo, nextHi, { live: true });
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
    autoBtn.className = 'btn btn-sm';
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

function formatEdgePopoverScore(score) {
  const n = Number(score) || 0;
  if (n <= 0) return '0';
  if (n >= 1) return '1';
  return Number(n.toFixed(3)).toString();
}

function parseEdgePopoverScore(raw) {
  const cleaned = String(raw ?? '').trim();
  if (cleaned === '') return 0;
  const num = Number(cleaned);
  if (!Number.isFinite(num)) return null;
  return Math.max(0, Math.min(1, Math.round(num * 1000) / 1000));
}

export class EdgePopover {
  constructor(store) {
    this.store = store;
    this._prevFocus = null;
    this._leftIdx = -1;
    this._rightIdx = -1;
    this._original = null;
    this._committed = false;

    this.els = {
      root: document.getElementById('edge-popover'),
      label: document.getElementById('edge-popover-label'),
      leftName: document.getElementById('edge-popover-left'),
      rightName: document.getElementById('edge-popover-right'),
      dirFwd: document.getElementById('edge-dir-fwd'),
      dirBoth: document.getElementById('edge-dir-both'),
      dirRev: document.getElementById('edge-dir-rev'),
      abInput: document.getElementById('edge-popover-ab'),
      baInput: document.getElementById('edge-popover-ba'),
      notice: document.getElementById('edge-popover-notice'),
      noticeText: document.getElementById('edge-popover-notice-text'),
      noticeBtn: document.getElementById('edge-popover-notice-btn'),
      remove: document.getElementById('edge-popover-remove'),
      close: document.getElementById('edge-popover-close'),
    };

    if (this.els.root) this._bind();
  }

  isOpen() {
    return Boolean(this.els.root && !this.els.root.classList.contains('hidden'));
  }

  _hasChanged(ab, ba, label) {
    if (!this._original) return false;
    return (
      Math.abs(ab - this._original.ab) > 1e-4 ||
      Math.abs(ba - this._original.ba) > 1e-4 ||
      label !== this._original.label
    );
  }

  _readCurrentState() {
    const doc = this.store.doc;
    if (!doc || this._leftIdx < 0 || this._rightIdx < 0) return null;
    return {
      ab: getDirectedEdgeScore(doc, this._leftIdx, this._rightIdx),
      ba: getDirectedEdgeScore(doc, this._rightIdx, this._leftIdx),
      label: getDirectedEdgeLabel(doc, this._leftIdx, this._rightIdx),
    };
  }

  sync() {
    if (!this.els.root) return;
    const doc = this.store.doc;
    const pe = this.store.runtime.popoverEdge;
    if (!doc || !pe || this._leftIdx < 0 || this._rightIdx < 0) return;
    if (this._leftIdx >= doc.nodes.length || this._rightIdx >= doc.nodes.length) return;

    const e = this.els;
    const leftNode = doc.nodes[this._leftIdx];
    const rightNode = doc.nodes[this._rightIdx];
    e.leftName.textContent = leftNode.label;
    e.leftName.title = leftNode.label;
    e.rightName.textContent = rightNode.label;
    e.rightName.title = rightNode.label;

    const ab = getDirectedEdgeScore(doc, this._leftIdx, this._rightIdx);
    const ba = getDirectedEdgeScore(doc, this._rightIdx, this._leftIdx);
    const lbl = getDirectedEdgeLabel(doc, this._leftIdx, this._rightIdx);

    if (document.activeElement !== e.label) {
      e.label.value = lbl;
    }
    if (document.activeElement !== e.abInput) {
      e.abInput.value = formatEdgePopoverScore(ab);
    }
    if (document.activeElement !== e.baInput) {
      e.baInput.value = formatEdgePopoverScore(ba);
    }

    const isSym = Math.abs(ab - ba) <= 1e-4;
    const isFwd = !isSym && ab > ba;
    const isRev = !isSym && ba > ab;
    e.dirFwd.classList.toggle('active', isFwd);
    e.dirBoth.classList.toggle('active', isSym && (ab > 0 || ba > 0));
    e.dirRev.classList.toggle('active', isRev);
    e.dirFwd.title = `${leftNode.label} → ${rightNode.label}`;
    e.dirBoth.title = `${leftNode.label} — ${rightNode.label} (non-directional)`;
    e.dirRev.title = `${rightNode.label} → ${leftNode.label}`;

    // Surface an explicit inline notice if an active filter or strength range hides this link
    if (e.notice && e.noticeText && e.noticeBtn) {
      const pair = getEdgePair(doc, this._leftIdx, this._rightIdx);
      const showDir = doc.view.showDirection !== false;
      const dispScore = pair ? getEdgeDisplayScore(pair, showDir) : 0;
      const { edgeLower, edgeUpper } = doc.view;
      const blockingFilter = pair && dispScore > 0
        ? GRAPH_FILTERS.find(f => f.scope === 'edge' && doc.view?.filters?.[f.id] && f.matchEdge && !f.matchEdge(pair, doc))
        : null;
      if (blockingFilter) {
        e.noticeText.textContent = `Hidden by "${blockingFilter.label}"`;
        e.noticeBtn.textContent = 'Turn off';
        e.noticeBtn.dataset.action = 'clear-edge-filter';
        e.noticeBtn.dataset.filterId = blockingFilter.id;
        e.notice.classList.remove('hidden');
      } else if (pair && dispScore > 0 && (dispScore < edgeLower || dispScore > edgeUpper)) {
        e.noticeText.textContent = `Outside Link strength (${edgeLower.toFixed(2)}–${edgeUpper.toFixed(2)})`;
        e.noticeBtn.textContent = 'Show all';
        e.noticeBtn.dataset.action = 'reset-range';
        e.notice.classList.remove('hidden');
      } else {
        e.notice.classList.add('hidden');
      }
    }
  }

  _commitOrRevert(commit) {
    const doc = this.store.doc;
    if (!doc || this._leftIdx < 0 || this._rightIdx < 0 || this._committed || !this._original) return;
    this._committed = true;

    if (!commit) {
      this.store.setEdgePair(
        this._leftIdx,
        this._rightIdx,
        { ab: this._original.ab, ba: this._original.ba, label: this._original.label },
        { commit: false }
      );
      return;
    }

    const cur = this._readCurrentState();
    const labelText = this.els.label.value.replace(/\s+/g, ' ').trim().slice(0, 96);
    const parsedAb = parseEdgePopoverScore(this.els.abInput.value);
    const parsedBa = parseEdgePopoverScore(this.els.baInput.value);
    const nextAb = parsedAb !== null ? parsedAb : (cur ? cur.ab : this._original.ab);
    const nextBa = parsedBa !== null ? parsedBa : (cur ? cur.ba : this._original.ba);

    if (this._hasChanged(nextAb, nextBa, labelText)) {
      this.store.setEdgePair(
        this._leftIdx,
        this._rightIdx,
        { ab: nextAb, ba: nextBa, label: labelText },
        { commit: true }
      );
    }
  }

  open(i, j, sx, sy) {
    const doc = this.store.doc;
    if (!this.els.root || !doc || i === j || i < 0 || j < 0 || i >= doc.nodes.length || j >= doc.nodes.length) return;

    const pe = this.store.runtime.popoverEdge;
    const sameEdge = pe && ((pe.i === i && pe.j === j) || (pe.i === j && pe.j === i));
    if (this.isOpen() && !sameEdge) {
      this._commitOrRevert(true);
    }
    if (!this.isOpen()) {
      this._prevFocus = document.activeElement;
    }

    // Orient leftIdx / rightIdx to match visual left-to-right order on the canvas
    // so the → and ← buttons always point in the exact direction seen on screen.
    const physics = this.store.physics;
    const xi = physics && i < physics.n ? physics.x[i] : 0;
    const xj = physics && j < physics.n ? physics.x[j] : 0;
    const yi = physics && i < physics.n ? physics.y[i] : 0;
    const yj = physics && j < physics.n ? physics.y[j] : 0;
    const swapVisual = Math.abs(xi - xj) > 1e-3 ? xi > xj : yi > yj;
    this._leftIdx = swapVisual ? j : i;
    this._rightIdx = swapVisual ? i : j;

    this._original = {
      ab: getDirectedEdgeScore(doc, this._leftIdx, this._rightIdx),
      ba: getDirectedEdgeScore(doc, this._rightIdx, this._leftIdx),
      label: getDirectedEdgeLabel(doc, this._leftIdx, this._rightIdx),
    };
    this._committed = false;

    const a = Math.min(i, j);
    const b = Math.max(i, j);
    this.store.setRuntime({ popoverEdge: { i: a, j: b } });
    this.sync();

    const pop = this.els.root;
    pop.classList.remove('hidden');
    const popW = 272;
    const popH = 210;
    const left = Math.max(10, Math.min(window.innerWidth - popW - 10, sx + 14));
    const top = Math.max(44, Math.min(window.innerHeight - popH - 48, sy - 24));
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    this.els.label.focus();
    this.els.label.select();
  }

  close({ commit = true } = {}) {
    const wasOpen = this.isOpen();
    if (wasOpen && this.store.runtime.popoverEdge) {
      this._commitOrRevert(commit);
    }
    if (this.store.runtime.popoverEdge !== null) {
      this.store.setRuntime({ popoverEdge: null });
    }
    this._leftIdx = -1;
    this._rightIdx = -1;
    this._original = null;
    this.els.root?.classList.add('hidden');
    if (wasOpen && this._prevFocus && typeof this._prevFocus.focus === 'function') {
      this._prevFocus.focus();
    }
    this._prevFocus = null;
  }

  _applyDirection(mode) {
    const cur = this._readCurrentState();
    if (!cur) return;
    let nextAb = cur.ab;
    let nextBa = cur.ba;
    const peak = Math.max(cur.ab, cur.ba) || 0.5;
    const isSym = Math.abs(cur.ab - cur.ba) <= 1e-4;

    if (mode === 'both') {
      nextAb = peak;
      nextBa = peak;
    } else if (mode === 'fwd') {
      if (!isSym && cur.ba > cur.ab) {
        nextAb = cur.ba;
        nextBa = cur.ab;
      } else if (isSym) {
        nextAb = peak;
        nextBa = 0;
      }
    } else if (mode === 'rev') {
      if (!isSym && cur.ab > cur.ba) {
        nextAb = cur.ba;
        nextBa = cur.ab;
      } else if (isSym) {
        nextAb = 0;
        nextBa = peak;
      }
    }

    this._committed = false;
    this.store.setEdgePair(this._leftIdx, this._rightIdx, { ab: nextAb, ba: nextBa }, { commit: false });
    this.els.abInput.value = formatEdgePopoverScore(nextAb);
    this.els.baInput.value = formatEdgePopoverScore(nextBa);
    this.sync();
  }

  _bind() {
    const e = this.els;

    e.label.addEventListener('input', () => {
      if (this._leftIdx < 0 || this._rightIdx < 0) return;
      this._committed = false;
      this.store.setEdgePair(this._leftIdx, this._rightIdx, { label: e.label.value }, { commit: false });
    });

    const onScoreInput = (which, inp) => {
      if (this._leftIdx < 0 || this._rightIdx < 0) return;
      const val = parseEdgePopoverScore(inp.value);
      if (val === null) return;
      this._committed = false;
      this.store.setEdgePair(
        this._leftIdx,
        this._rightIdx,
        which === 'ab' ? { ab: val } : { ba: val },
        { commit: false }
      );
      this.sync();
    };
    e.abInput.addEventListener('input', () => onScoreInput('ab', e.abInput));
    e.baInput.addEventListener('input', () => onScoreInput('ba', e.baInput));

    e.dirFwd.addEventListener('click', () => this._applyDirection('fwd'));
    e.dirBoth.addEventListener('click', () => this._applyDirection('both'));
    e.dirRev.addEventListener('click', () => this._applyDirection('rev'));

    const onFieldKey = ev => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        this.close({ commit: true });
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this.close({ commit: false });
      }
    };
    e.label.addEventListener('keydown', onFieldKey);
    e.abInput.addEventListener('keydown', onFieldKey);
    e.baInput.addEventListener('keydown', onFieldKey);

    e.noticeBtn?.addEventListener('click', () => {
      const act = e.noticeBtn.dataset.action;
      if (act === 'clear-edge-filter' && e.noticeBtn.dataset.filterId) {
        this.store.setFilter(e.noticeBtn.dataset.filterId, false);
      } else if (act === 'reset-range') {
        this.store.setEdgeRange(0, 1, { markDirty: true });
      }
      this.sync();
    });

    e.remove.addEventListener('click', () => {
      if (this._leftIdx < 0 || this._rightIdx < 0) return;
      this._committed = true;
      this.store.setEdgePair(this._leftIdx, this._rightIdx, { ab: 0, ba: 0, label: '' }, { commit: true });
      this.close({ commit: false });
    });

    e.close.addEventListener('click', () => this.close({ commit: true }));
  }
}
