// Unified expandable Sidebar & Editable Score Table for Nodal.
// - Pure view/input adapter subscribing to WorkspaceStore (never mutates doc directly).
// - Preserves stable document row order (pinned & related items highlight in place).
// - Expanding Scores reveals score columns aligned 1:1 with the list (<=30 visible rows;
//   keeps all N columns on filtered slices so any item's links stay inspectable).
// - Coalesces in-place DOM patches via requestAnimationFrame and targets mirrored cell pairs
//   on single-score edits for snappy typing and smooth scrubber dragging.

import { APP_CONFIG } from './config.js';
import { getEdgePair, getEdgeScore, getDirectedEdgeScore, getDirectedEdgeLabel } from './document.js';
import { edgePassesFilters, getNodeHex } from './visuals.js';

/**
 * Constrain raw score input text to valid numeric input in [0, 1] (up to 3 decimals).
 * Returns { text, score, valid, clamped }.
 */
export function sanitizeMatrixScoreInput(raw) {
  const original = String(raw ?? '');
  let cleaned = '';
  let seenDot = false;
  let valid = true;

  for (let idx = 0; idx < original.length; idx++) {
    const ch = original[idx];
    if (ch >= '0' && ch <= '9') {
      cleaned += ch;
    } else if (ch === '.' && !seenDot) {
      seenDot = true;
      cleaned += '.';
    } else {
      valid = false;
    }
  }

  if (cleaned === '') {
    return { text: '', score: 0, valid, clamped: false };
  }

  if (cleaned.length > 1 && cleaned[0] === '0' && cleaned[1] !== '.') {
    cleaned = cleaned.replace(/^0+/, '') || '0';
  }

  if (cleaned === '.') {
    return { text: '.', score: null, valid, clamped: false };
  }

  const dotIdx = cleaned.indexOf('.');
  if (dotIdx !== -1 && cleaned.length - dotIdx - 1 > 3) {
    cleaned = cleaned.slice(0, dotIdx + 4);
    valid = false;
  }

  const num = Number(cleaned);
  if (!Number.isFinite(num)) {
    return { text: '', score: 0, valid: false, clamped: false };
  }

  if (num > 1) {
    return { text: '1', score: 1, valid: false, clamped: true };
  }

  return {
    text: cleaned,
    score: Math.max(0, Math.min(1, Math.round(num * 1000) / 1000)),
    valid,
    clamped: false,
  };
}

function formatMatrixScore(score) {
  if (!score || score <= 0) return '';
  if (score >= 1) return '1';
  return Number(score.toFixed(3)).toString();
}

function scoreTintBackground(score, isTwilight, inRange) {
  if (!score || score <= 0 || !inRange) return '';
  const alpha = isTwilight
    ? (0.14 + score * 0.42).toFixed(3)
    : (0.08 + score * 0.34).toFixed(3);
  return `rgba(232, 124, 62, ${alpha})`;
}

function sameIntArray(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export class InspectorPanel {
  constructor(store, { onEditItem, onWhisper, onClearWhisper } = {}) {
    this.store = store;
    this.onEditItem = onEditItem || (() => {});
    this.onWhisper = onWhisper || (() => {});
    this.onClearWhisper = onClearWhisper || (() => {});

    this._domStale = true;
    this._renderedRows = [];
    this._renderedNodeCount = 0;
    this._scoresRendered = false;
    this._lastPanelWidth = '';
    this._rowRefs = new Map();     // nodeIdx -> { tr, th, dot, labelEl }
    this._colHdrs = [];            // colIdx -> { th, inner }
    this._cellRefs = new Map();    // "r:c" -> { td, inp }
    this._addInputEl = null;
    this._scoresBtnEl = null;
    this._unlockAllBtnEl = null;
    this._editingLabelIdx = -1;
    this._activeRowIdx = -1;
    this._selectedCell = null;     // { r, c } | null
    this._cornerLabelEl = null;
    this._patchRafId = null;

    this.els = {
      panel: document.getElementById('inspector'),
      search: document.getElementById('inspector-search'),
      count: document.getElementById('inspector-count'),
      formulaBar: document.getElementById('formula-bar'),
      formulaPair: document.getElementById('formula-pair'),
      formulaModeBadge: document.getElementById('formula-mode-badge'),
      formulaScore: document.getElementById('formula-score'),
      formulaLabel: document.getElementById('formula-label'),
      formulaSwap: document.getElementById('formula-swap'),
      formulaMirror: document.getElementById('formula-mirror'),
      tableWrap: document.getElementById('sidebar-table-wrap'),
    };

    this._bindEvents();
    this.store.subscribe(ev => this._onStoreEvent(ev));
  }

  _onStoreEvent(ev) {
    const { type, detail } = ev;
    if (type === 'camera' || type === 'status' || type === 'scrubber' || type === 'view-live') return;

    if (type === 'runtime') {
      if (!this.store.ui.sidebarOpen || this._domStale) return;
      const shouldScroll = Boolean(
        detail && ('animateIndex' in detail || detail.action === 'dragStart' || 'popoverNodeIndex' in detail)
      );
      this._syncLiveHighlight({ scrollIntoView: shouldScroll });
      return;
    }

    if (type === 'load') {
      this._selectedCell = null;
      this.els.search.value = this.store.query;
      this.render({ forceRebuild: true });
      return;
    }

    if (type === 'ui') {
      this._syncLayoutClasses();
      if (!this.store.ui.sidebarOpen) {
        this.onClearWhisper('score-cap');
        this._syncFormulaBar();
        return;
      }
      this.render({ forceRebuild: this._domStale || ('scoresOpen' in (detail || {})) });
      return;
    }

    if (type === 'structure' || type === 'filter') {
      if (type === 'structure') this._selectedCell = null;
      if (this.els.search.value !== this.store.query) {
        this.els.search.value = this.store.query;
      }
      this.render({ forceRebuild: true });
      return;
    }

    if (type === 'scores' && detail) {
      if (!this.store.ui.sidebarOpen) {
        this._domStale = true;
        return;
      }
      // Fast O(N) targeted patch for the edited pair + node colors/highlights
      this._patchScorePair(detail.i, detail.j);
      return;
    }

    if (type === 'meta' || type === 'view') {
      if (type === 'view' && detail?.pureCanvas) return;
      if (!this.store.ui.sidebarOpen) {
        this._domStale = true;
        return;
      }
      this._schedulePatch();
    }
  }

  focusFirstItem() {
    if (!this.store.ui.sidebarOpen) return;
    if (this._renderedRows.length > 0) {
      this._startInlineRename(this._renderedRows[0]);
    } else if (this._addInputEl) {
      this._addInputEl.focus();
    }
  }

  focusAddInput() {
    if (this.store.ui.sidebarOpen && this._addInputEl) {
      this._addInputEl.focus();
      this._addInputEl.scrollIntoView?.({ block: 'nearest' });
    }
  }

  _syncLayoutClasses() {
    const { sidebarOpen, scoresOpen, controlsVisible } = this.store.ui;
    this.els.panel.classList.toggle('open', sidebarOpen);
    this.els.panel.classList.toggle('scores-open', sidebarOpen && scoresOpen);
    this.els.panel.classList.toggle('bar-hidden', !controlsVisible);
    if (this._scoresBtnEl) {
      this._scoresBtnEl.textContent = scoresOpen ? '◂ Scores' : 'Scores ▸';
      this._scoresBtnEl.classList.toggle('active', scoresOpen);
    }
  }

  _syncPanelWidth(doc, showScores) {
    if (!this.store.ui.sidebarOpen) return;
    let nextWidth = '';
    if (showScores && doc) {
      const n = doc.nodes.length;
      const desired = 210 + n * 52 + 28;
      const maxW = Math.max(340, Math.min(window.innerWidth - 260, 900));
      nextWidth = `${Math.max(290, Math.min(desired, maxW))}px`;
    }
    if (nextWidth !== this._lastPanelWidth) {
      this._lastPanelWidth = nextWidth;
      this.els.panel.style.width = nextWidth;
    }
  }

  _schedulePatch() {
    if (this._patchRafId !== null) return;
    this._patchRafId = requestAnimationFrame(() => {
      this._patchRafId = null;
      this.render({ forceRebuild: false });
    });
  }

  _bindEvents() {
    const e = this.els;

    e.search.addEventListener('input', () => {
      this.store.setQuery(e.search.value);
    });

    e.search.addEventListener('keydown', ev => {
      if (ev.key === 'Escape' && e.search.value) {
        ev.preventDefault();
        ev.stopPropagation();
        this.store.setQuery('');
      }
    });

    window.addEventListener('resize', () => {
      if (this.store.ui.sidebarOpen && this._scoresRendered) {
        this._syncPanelWidth(this.store.doc, true);
      }
    });

    const wrap = e.tableWrap;

    wrap.addEventListener('click', ev => {
      if (ev.target.closest('.sidebar-scores-btn')) {
        ev.stopPropagation();
        this.store.setUI({ scoresOpen: !this.store.ui.scoresOpen });
        return;
      }
      if (ev.target.closest('.sidebar-unpin-btn')) {
        ev.stopPropagation();
        this.store.unpinAll();
        return;
      }

      const doc = this.store.doc;
      if (!doc) return;

      const delBtn = ev.target.closest('.sidebar-del-btn');
      if (delBtn) {
        ev.stopPropagation();
        const idx = Number(delBtn.dataset.delRow);
        if (!Number.isInteger(idx) || doc.nodes.length <= 2) return;
        try {
          this.store.removeItem(idx);
        } catch (err) {
          this.onWhisper(err.message, { isError: true });
        }
        return;
      }

      if (ev.target.closest('.sidebar-rename-input, .sidebar-add-input, .sidebar-add-btn, .matrix-input')) {
        return;
      }

      // Match map behavior: Shift+Click pins/unpins; double-click pins/unpins
      if (ev.shiftKey) {
        const rowTh = ev.target.closest('th[data-row]');
        if (!rowTh) return;
        const idx = Number(rowTh.dataset.row);
        if (Number.isInteger(idx) && idx >= 0 && idx < doc.nodes.length && idx !== this._editingLabelIdx) {
          this.store.setItemPinned(idx);
        }
      }
    });

    wrap.addEventListener('dblclick', ev => {
      const rowTh = ev.target.closest('th[data-row]');
      if (!rowTh) return;
      if (ev.target.closest('.sidebar-del-btn, .sidebar-rename-input')) return;
      const idx = Number(rowTh.dataset.row);
      if (Number.isInteger(idx) && idx !== this._editingLabelIdx) {
        this.store.setItemPinned(idx);
      }
    });

    wrap.addEventListener('contextmenu', ev => {
      const rowTh = ev.target.closest('th[data-row]');
      if (!rowTh) return;
      ev.preventDefault();
      ev.stopPropagation();
      const idx = Number(rowTh.dataset.row);
      if (Number.isInteger(idx)) {
        this.onEditItem(idx, ev.clientX, ev.clientY);
      }
    });

    wrap.addEventListener('mouseover', ev => {
      const cellTd = ev.target.closest('td[data-r][data-c]');
      if (cellTd) {
        this.store.setRuntime({
          editorFocusIndex: Number(cellTd.dataset.r),
          editorPairIndex: Number(cellTd.dataset.c),
        });
        return;
      }
      const rowTh = ev.target.closest('th[data-row]');
      if (rowTh) {
        this.store.setRuntime({ editorFocusIndex: Number(rowTh.dataset.row), editorPairIndex: -1 });
        return;
      }
      const colTh = ev.target.closest('th[data-col]');
      if (colTh) {
        this.store.setRuntime({ editorFocusIndex: Number(colTh.dataset.col), editorPairIndex: -1 });
        return;
      }
      this.store.setRuntime({ editorFocusIndex: -1, editorPairIndex: -1 });
    });

    wrap.addEventListener('mouseleave', () => {
      if (this._selectedCell && this.els.formulaBar?.contains(document.activeElement)) return;
      this.store.setRuntime({ editorFocusIndex: -1, editorPairIndex: -1 });
    });

    wrap.addEventListener('focusin', ev => {
      const inp = ev.target.closest('.matrix-input');
      if (!inp) return;
      inp.select();
      this._selectCell(Number(inp.dataset.r), Number(inp.dataset.c));
    });

    wrap.addEventListener('focusout', ev => {
      const inp = ev.target.closest('.matrix-input');
      if (!inp) return;
      const doc = this.store.doc;
      if (!doc) return;
      const r = Number(inp.dataset.r);
      const c = Number(inp.dataset.c);
      const res = sanitizeMatrixScoreInput(inp.value);
      const score = res.score ?? 0;
      const dirOn = this._isDirectionalView(doc);
      const prev = dirOn ? getDirectedEdgeScore(doc, r, c) : getEdgeScore(doc, r, c);
      if (Math.abs(score - prev) > 1e-6) {
        if (dirOn) this.store.setDirectedEdge(r, c, { score });
        else this.store.setEdgeScore(r, c, score);
      }
      inp.value = formatMatrixScore(this._getCellDisplayScore(doc, r, c));
      const inFormula = Boolean(this.els.formulaBar && this.els.formulaBar.contains(ev.relatedTarget));
      if (!wrap.contains(ev.relatedTarget) && !inFormula) {
        this.store.setRuntime({ editorFocusIndex: -1, editorPairIndex: -1 });
      }
    });

    wrap.addEventListener('keydown', ev => {
      const inp = ev.target.closest('.matrix-input');
      if (!inp) return;
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;

      const doc = this.store.doc;
      if (!doc) return;
      const r = Number(inp.dataset.r);
      const c = Number(inp.dataset.c);
      const n = doc.nodes.length;
      const rowPos = this._renderedRows.indexOf(r);

      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        inp.blur();
        return;
      }

      if (ev.key === 'ArrowRight') {
        ev.preventDefault();
        let nextC = c + 1;
        if (nextC === r) nextC++;
        if (nextC < n) this._focusScoreCell(r, nextC);
        return;
      }
      if (ev.key === 'ArrowLeft') {
        ev.preventDefault();
        let prevC = c - 1;
        if (prevC === r) prevC--;
        if (prevC >= 0) this._focusScoreCell(r, prevC);
        return;
      }
      if (ev.key === 'ArrowDown' || (ev.key === 'Enter' && !ev.shiftKey)) {
        ev.preventDefault();
        for (let p = rowPos + 1; p < this._renderedRows.length; p++) {
          const nextR = this._renderedRows[p];
          if (nextR !== c) {
            this._focusScoreCell(nextR, c);
            return;
          }
        }
        if (this._addInputEl) this._addInputEl.focus();
        return;
      }
      if (ev.key === 'ArrowUp' || (ev.key === 'Enter' && ev.shiftKey)) {
        ev.preventDefault();
        for (let p = rowPos - 1; p >= 0; p--) {
          const prevR = this._renderedRows[p];
          if (prevR !== c) {
            this._focusScoreCell(prevR, c);
            return;
          }
        }
        return;
      }

      if (ev.key.length === 1) {
        const isDigit = ev.key >= '0' && ev.key <= '9';
        const isDot = ev.key === '.';
        if (!isDigit && !isDot) {
          ev.preventDefault();
          this._flashInvalid(inp);
          return;
        }
        if (isDot && inp.value.includes('.') && inp.selectionStart === inp.selectionEnd) {
          ev.preventDefault();
          this._flashInvalid(inp);
        }
      }
    });

    wrap.addEventListener('input', ev => {
      const inp = ev.target.closest('.matrix-input');
      if (!inp) return;
      const doc = this.store.doc;
      if (!doc) return;
      const r = Number(inp.dataset.r);
      const c = Number(inp.dataset.c);

      const res = sanitizeMatrixScoreInput(inp.value);
      if (inp.value !== res.text) {
        inp.value = res.text;
      }
      if (!res.valid || res.clamped) {
        this._flashInvalid(inp);
      }
      if (res.score !== null) {
        if (this._isDirectionalView(doc)) {
          this.store.setDirectedEdge(r, c, { score: res.score });
        } else {
          this.store.setEdgeScore(r, c, res.score);
        }
      }
    });

    this._bindFormulaBarEvents();
  }

  _bindFormulaBarEvents() {
    const e = this.els;
    if (!e.formulaBar) return;

    e.formulaBar.addEventListener('focusin', () => {
      if (this._selectedCell) {
        this.store.setRuntime({
          editorFocusIndex: this._selectedCell.r,
          editorPairIndex: this._selectedCell.c,
        });
      }
    });

    e.formulaBar.addEventListener('focusout', ev => {
      if (
        !e.formulaBar.contains(ev.relatedTarget) &&
        !e.tableWrap.contains(ev.relatedTarget)
      ) {
        this.store.setRuntime({ editorFocusIndex: -1, editorPairIndex: -1 });
      }
    });

    e.formulaScore?.addEventListener('input', () => {
      const doc = this.store.doc;
      if (!doc || !this._selectedCell) return;
      const { r, c } = this._selectedCell;
      const res = sanitizeMatrixScoreInput(e.formulaScore.value);
      if (e.formulaScore.value !== res.text) e.formulaScore.value = res.text;
      if (!res.valid || res.clamped) this._flashInvalid(e.formulaScore);
      if (res.score !== null) {
        if (this._isDirectionalView(doc)) {
          this.store.setDirectedEdge(r, c, { score: res.score });
        } else {
          this.store.setEdgeScore(r, c, res.score);
        }
      }
    });

    e.formulaScore?.addEventListener('blur', () => {
      const doc = this.store.doc;
      if (!doc || !this._selectedCell) return;
      const { r, c } = this._selectedCell;
      e.formulaScore.value = formatMatrixScore(this._getCellDisplayScore(doc, r, c));
    });

    e.formulaScore?.addEventListener('keydown', ev => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        e.formulaLabel?.focus();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        e.formulaScore.blur();
      }
    });

    e.formulaLabel?.addEventListener('input', () => {
      const doc = this.store.doc;
      if (!doc || !this._selectedCell) return;
      const { r, c } = this._selectedCell;
      const dirOn = this._isDirectionalView(doc);
      this.store.setDirectedEdge(r, c, {
        label: e.formulaLabel.value,
        mirror: !dirOn,
        defaultScoreForLabel: 0.5,
      });
    });

    e.formulaLabel?.addEventListener('keydown', ev => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        if (this._selectedCell) {
          this._focusScoreCell(this._selectedCell.r, this._selectedCell.c);
        } else {
          e.formulaLabel.blur();
        }
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        e.formulaLabel.blur();
      }
    });

    e.formulaSwap?.addEventListener('click', () => {
      const doc = this.store.doc;
      if (!doc || !this._selectedCell) return;
      const nextR = this._selectedCell.c;
      const nextC = this._selectedCell.r;
      this._selectCell(nextR, nextC);
      const cell = this._cellRefs.get(`${nextR}:${nextC}`);
      if (cell) cell.inp.focus();
    });

    e.formulaMirror?.addEventListener('click', () => {
      const doc = this.store.doc;
      if (!doc || !this._selectedCell) return;
      const { r, c } = this._selectedCell;
      this.store.mirrorEdge(r, c);
      this.onWhisper(`Mirrored ${doc.nodes[r].label} — ${doc.nodes[c].label} (non-directional)`, { ms: 2000 });
    });
  }

  _isDirectionalView(doc) {
    return Boolean(doc && doc.view?.showDirection !== false);
  }

  _getCellDisplayScore(doc, r, c) {
    return this._isDirectionalView(doc) ? getDirectedEdgeScore(doc, r, c) : getEdgeScore(doc, r, c);
  }

  _selectCell(r, c) {
    if (this._selectedCell) {
      const prev = this._cellRefs.get(`${this._selectedCell.r}:${this._selectedCell.c}`);
      prev?.td.classList.remove('is-cell-selected');
    }
    if (Number.isInteger(r) && Number.isInteger(c) && r !== c) {
      this._selectedCell = { r, c };
      const next = this._cellRefs.get(`${r}:${c}`);
      next?.td.classList.add('is-cell-selected');
      this.store.setRuntime({ editorFocusIndex: r, editorPairIndex: c });
    } else {
      this._selectedCell = null;
    }
    this._syncFormulaBar();
  }

  _syncFormulaBar() {
    const e = this.els;
    if (!e.formulaBar) return;
    const doc = this.store.doc;
    const visible = Boolean(doc && this.store.ui.sidebarOpen && this._scoresRendered);
    e.formulaBar.classList.toggle('hidden', !visible);
    if (!visible) return;

    const dirOn = this._isDirectionalView(doc);
    e.formulaModeBadge?.classList.toggle('hidden', dirOn);

    const sel = this._selectedCell;
    const mask = this.store.runtime.visibleMask;
    const valid = Boolean(
      sel &&
      sel.r >= 0 && sel.r < doc.nodes.length &&
      sel.c >= 0 && sel.c < doc.nodes.length &&
      sel.r !== sel.c &&
      (!mask || mask[sel.r])
    );

    if (!valid) {
      this._selectedCell = null;
      e.formulaPair.textContent = 'Select a score cell to edit direction & label';
      e.formulaPair.classList.add('is-empty');
      e.formulaScore.disabled = true;
      e.formulaLabel.disabled = true;
      e.formulaSwap.disabled = true;
      e.formulaMirror.disabled = true;
      e.formulaMirror.classList.remove('is-symmetric');
      if (document.activeElement !== e.formulaScore) e.formulaScore.value = '';
      if (document.activeElement !== e.formulaLabel) e.formulaLabel.value = '';
      return;
    }

    const { r, c } = sel;
    const fromLabel = doc.nodes[r].label;
    const toLabel = doc.nodes[c].label;
    const ab = getDirectedEdgeScore(doc, r, c);
    const ba = getDirectedEdgeScore(doc, c, r);
    const edgeLabel = getDirectedEdgeLabel(doc, r, c);
    const isSym = Math.abs(ab - ba) <= 1e-4;
    const arrow = (!dirOn || isSym) ? '—' : '→';

    e.formulaPair.textContent = `${fromLabel} ${arrow} ${toLabel}`;
    e.formulaPair.title = `${fromLabel} ${arrow} ${toLabel}`;
    e.formulaPair.classList.remove('is-empty');

    e.formulaScore.disabled = false;
    e.formulaLabel.disabled = false;
    e.formulaSwap.disabled = !dirOn;
    e.formulaMirror.disabled = !dirOn;
    e.formulaMirror.classList.toggle('is-symmetric', isSym);

    const shownScore = dirOn ? ab : getEdgeScore(doc, r, c);
    if (document.activeElement !== e.formulaScore) {
      e.formulaScore.value = formatMatrixScore(shownScore);
    }
    if (document.activeElement !== e.formulaLabel) {
      e.formulaLabel.value = edgeLabel;
    }
  }

  _flashInvalid(inp) {
    inp.classList.add('invalid-flash');
    clearTimeout(inp._flashTimer);
    inp._flashTimer = setTimeout(() => inp.classList.remove('invalid-flash'), 260);
  }

  _focusScoreCell(r, c) {
    const entry = this._cellRefs.get(`${r}:${c}`);
    if (entry) entry.inp.focus();
  }

  _startInlineRename(idx) {
    const doc = this.store.doc;
    if (!doc || idx < 0 || idx >= doc.nodes.length) return;
    const ref = this._rowRefs.get(idx);
    if (!ref || this._editingLabelIdx === idx) return;

    this._editingLabelIdx = idx;
    const original = doc.nodes[idx].label;
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.maxLength = 64;
    inp.className = 'field sidebar-rename-input';
    inp.value = original;
    inp.setAttribute('aria-label', `Rename ${original}`);

    ref.labelEl.replaceWith(inp);
    inp.focus();
    inp.select();

    let finished = false;
    const finish = commit => {
      if (finished) return;
      finished = true;
      this._editingLabelIdx = -1;
      const candidate = inp.value.trim().slice(0, 64);
      if (commit && candidate && candidate !== original) {
        this.store.renameItem(idx, candidate, { commit: true });
      } else {
        // Restore cleanly without marking dirty or polluting history
        this.store.renameItem(idx, original, { commit: false });
      }
      const liveLabel = this.store.doc?.nodes[idx]?.label || original;
      ref.labelEl.textContent = liveLabel;
      if (this._colHdrs[idx]) {
        this._colHdrs[idx].inner.textContent = liveLabel;
        this._colHdrs[idx].th.title = liveLabel;
      }
      inp.replaceWith(ref.labelEl);
    };

    inp.addEventListener('input', () => {
      const preview = inp.value.trim().slice(0, 64);
      if (preview) {
        this.store.renameItem(idx, preview, { commit: false });
        if (this._colHdrs[idx]) {
          this._colHdrs[idx].inner.textContent = preview;
          this._colHdrs[idx].th.title = preview;
        }
      }
    });

    inp.addEventListener('keydown', ev => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        finish(true);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        finish(false);
      }
    });

    inp.addEventListener('blur', () => finish(true));
  }

  render({ forceRebuild = false } = {}) {
    const doc = this.store.doc;
    if (!doc) return;

    this._syncLayoutClasses();
    if (!this.store.ui.sidebarOpen) {
      this._domStale = true;
      return;
    }

    const model = this.store.model;
    const showScores = this.store.ui.scoresOpen && !model.overScoreCap;
    const needsRebuild =
      forceRebuild ||
      this._domStale ||
      doc.nodes.length !== this._renderedNodeCount ||
      showScores !== this._scoresRendered ||
      !sameIntArray(model.rows, this._renderedRows);

    if (needsRebuild) {
      this._rebuildDOM(doc, model, showScores);
    } else {
      this._patchDOM(doc, model, showScores);
    }
  }

  _patchCell(r, c, doc, model, isTwilight) {
    const entry = this._cellRefs.get(`${r}:${c}`);
    if (!entry) return;
    const { edgeLower, edgeUpper } = doc.view;
    const dirOn = this._isDirectionalView(doc);
    const pair = getEdgePair(doc, r, c);
    const score = this._getCellDisplayScore(doc, r, c);
    const lbl = getDirectedEdgeLabel(doc, r, c);
    const passesFilter = pair ? edgePassesFilters(doc, pair) : true;
    const inRange = passesFilter && score > 0 && score >= edgeLower && score <= edgeUpper;
    const isLinkedToPinned = inRange && (model.pinnedSet.has(r) || model.pinnedSet.has(c));
    const isSelected = Boolean(this._selectedCell && this._selectedCell.r === r && this._selectedCell.c === c);

    entry.td.style.background = scoreTintBackground(score, isTwilight, inRange);
    entry.td.classList.toggle('matrix-lower', !dirOn && r > c);
    entry.td.classList.toggle('is-cell-related', isLinkedToPinned);
    entry.td.classList.toggle('is-cell-selected', isSelected);
    entry.td.classList.toggle('has-edge-label', Boolean(lbl));
    entry.td.classList.toggle('is-out-of-range', score > 0 && !inRange);
    const arrow = dirOn ? '→' : '—';
    entry.td.title = lbl
      ? `${doc.nodes[r].label} ${arrow} ${doc.nodes[c].label}: ${lbl}`
      : `${doc.nodes[r].label} ${arrow} ${doc.nodes[c].label}`;
    if (document.activeElement !== entry.inp) {
      entry.inp.value = formatMatrixScore(score);
    }
  }

  /**
   * Fast O(N) patch when a single pair score (r, c) changes: updates the pair cells,
   * row/column dots, pinned/related classes, and active formula bar.
   */
  _patchScorePair(r, c) {
    const doc = this.store.doc;
    const model = this.store.model;
    if (!doc || !this._scoresRendered || this._domStale) {
      this._schedulePatch();
      return;
    }
    const isTwilight = Boolean(doc.view.twilight);
    this._patchRowsAndHeaders(doc, model);
    this._patchCell(r, c, doc, model, isTwilight);
    this._patchCell(c, r, doc, model, isTwilight);
    this._syncFormulaBar();
  }

  _getLiveHighlightIndex() {
    const rt = this.store.runtime;
    if (rt.animateIndex >= 0) return rt.animateIndex;
    if (rt.draggingIndex >= 0) return rt.draggingIndex;
    if (rt.popoverNodeIndex >= 0) return rt.popoverNodeIndex;
    if (rt.hoveredIndex >= 0) return rt.hoveredIndex;
    return -1;
  }

  _syncLiveHighlight({ scrollIntoView = false } = {}) {
    const next = this._getLiveHighlightIndex();
    const prev = this._activeRowIdx;
    if (next === prev) return;

    if (prev >= 0) {
      this._rowRefs.get(prev)?.tr.classList.remove('is-active-node');
      this._colHdrs[prev]?.th.classList.remove('is-active-node');
    }
    this._activeRowIdx = next;
    if (next >= 0) {
      const rowRef = this._rowRefs.get(next);
      rowRef?.tr.classList.add('is-active-node');
      this._colHdrs[next]?.th.classList.add('is-active-node');
      if (scrollIntoView && rowRef) {
        rowRef.tr.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      }
    }
  }

  _syncItemCount(model, showScores = this._scoresRendered) {
    if (!this.els.count || !model) return;
    this.els.count.classList.toggle('hidden', !showScores);
    if (!showScores) return;
    const { visibleCount, totalCount } = model;
    this.els.count.textContent = visibleCount === totalCount
      ? `${totalCount} ${totalCount === 1 ? 'item' : 'items'}`
      : `${visibleCount} of ${totalCount} items`;
  }

  _patchRowsAndHeaders(doc, model) {
    this._syncItemCount(model);
    this._syncLiveHighlight({ scrollIntoView: false });
    this._unlockAllBtnEl?.classList.toggle('hidden', !model.showUnpinAll);

    for (const [i, ref] of this._rowRefs.entries()) {
      const node = doc.nodes[i];
      if (!node) continue;
      const isPinned = model.pinnedSet.has(i);
      const isRelated = !isPinned && model.relatedSet.has(i);

      ref.tr.classList.toggle('is-pinned', isPinned);
      ref.tr.classList.toggle('is-related', isRelated);
      ref.dot.style.background = getNodeHex(node, doc.view);
      ref.th.title = `${node.label} — double-click to ${isPinned ? 'unpin' : 'pin'} · right-click to edit`;
      if (this._editingLabelIdx !== i) {
        ref.labelEl.textContent = node.label;
      }
    }

    for (let j = 0; j < this._colHdrs.length; j++) {
      const col = this._colHdrs[j];
      const node = doc.nodes[j];
      if (!node) continue;
      const isPinned = model.pinnedSet.has(j);
      const isRelated = model.relatedSet.has(j);
      col.th.classList.toggle('is-pinned', isPinned);
      col.th.classList.toggle('is-related', !isPinned && isRelated);
      col.th.title = node.label;
      col.inner.textContent = node.label;
    }
  }

  _rebuildDOM(doc, model, showScores) {
    const wrap = this.els.tableWrap;
    const prevScrollLeft = wrap.scrollLeft;
    const prevScrollTop = wrap.scrollTop;

    this._domStale = false;
    this._editingLabelIdx = -1;
    this._activeRowIdx = -1;
    this._renderedRows = model.rows.slice();
    this._renderedNodeCount = doc.nodes.length;
    this._scoresRendered = showScores;
    this._rowRefs.clear();
    this._colHdrs = [];
    this._cellRefs.clear();
    this._addInputEl = null;
    this._scoresBtnEl = null;
    this._unlockAllBtnEl = null;
    this._cornerLabelEl = null;

    if (this.store.ui.scoresOpen && model.overScoreCap) {
      this.onWhisper(
        `Filter to ${APP_CONFIG.maxInlineEditorItems} or fewer items to show scores.`,
        { key: 'score-cap', isError: true, persist: true }
      );
    } else {
      this.onClearWhisper('score-cap');
    }

    this._syncItemCount(model, showScores);
    this._syncPanelWidth(doc, showScores);
    this._syncFormulaBar();
    wrap.textContent = '';

    const n = doc.nodes.length;
    const isTwilight = Boolean(doc.view.twilight);
    const dirOn = this._isDirectionalView(doc);
    const { edgeLower, edgeUpper } = doc.view;
    const canDelete = n > 2 && (showScores || n <= APP_CONFIG.maxInlineEditorItems);
    const canAdd = n < APP_CONFIG.maxInlineEditorItems && !model.query;

    const table = document.createElement('table');
    table.className = 'sidebar-table' + (showScores ? ' with-scores' : '');

    const thead = document.createElement('thead');
    const htr = document.createElement('tr');

    const corner = document.createElement('th');
    corner.className = 'matrix-corner';

    const cornerInner = document.createElement('div');
    cornerInner.className = 'matrix-corner-inner';

    const cornerLabel = document.createElement('span');
    cornerLabel.className = 'matrix-corner-label';
    cornerLabel.textContent = showScores && dirOn ? 'From ↓ · To →' : 'Item';
    this._cornerLabelEl = cornerLabel;

    const cornerActions = document.createElement('span');
    cornerActions.className = 'matrix-corner-actions';

    const unpinBtn = document.createElement('button');
    unpinBtn.type = 'button';
    unpinBtn.className = 'btn-link sidebar-unpin-btn' + (model.showUnpinAll ? '' : ' hidden');
    unpinBtn.textContent = 'Unpin all';
    this._unlockAllBtnEl = unpinBtn;

    const scoresBtn = document.createElement('button');
    scoresBtn.type = 'button';
    scoresBtn.className = 'btn btn-sm sidebar-scores-btn' + (this.store.ui.scoresOpen ? ' active' : '');
    scoresBtn.textContent = this.store.ui.scoresOpen ? '◂ Scores' : 'Scores ▸';
    scoresBtn.title = 'Show or hide score columns (T)';
    this._scoresBtnEl = scoresBtn;

    cornerActions.appendChild(unpinBtn);
    cornerActions.appendChild(scoresBtn);
    cornerInner.appendChild(cornerLabel);
    cornerInner.appendChild(cornerActions);
    corner.appendChild(cornerInner);
    htr.appendChild(corner);

    if (showScores) {
      for (let j = 0; j < n; j++) {
        const th = document.createElement('th');
        th.className = 'matrix-col-hdr';
        th.dataset.col = String(j);
        th.title = doc.nodes[j].label;
        if (model.pinnedSet.has(j)) th.classList.add('is-pinned');
        else if (model.relatedSet.has(j)) th.classList.add('is-related');

        const inner = document.createElement('div');
        inner.className = 'matrix-col-label';
        inner.textContent = doc.nodes[j].label;
        th.appendChild(inner);
        htr.appendChild(th);
        this._colHdrs.push({ th, inner });
      }
    }
    thead.appendChild(htr);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');

    if (model.rows.length === 0) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.className = 'inspector-empty';
      td.colSpan = showScores ? n + 1 : 1;
      td.textContent = model.query ? 'No matching items' : 'No items';
      tr.appendChild(td);
      tbody.appendChild(tr);
    } else {
      const frag = document.createDocumentFragment();
      for (const i of model.rows) {
        const node = doc.nodes[i];
        const isPinned = model.pinnedSet.has(i);
        const isRelated = !isPinned && model.relatedSet.has(i);

        const tr = document.createElement('tr');
        tr.className = 'sidebar-row';
        if (isPinned) tr.classList.add('is-pinned');
        else if (isRelated) tr.classList.add('is-related');

        const rowTh = document.createElement('th');
        rowTh.className = 'sidebar-row-hdr';
        rowTh.dataset.row = String(i);
        rowTh.title = `${node.label} — double-click to ${isPinned ? 'unpin' : 'pin'} · right-click to edit`;

        const inner = document.createElement('div');
        inner.className = 'sidebar-row-inner';

        const dot = document.createElement('span');
        dot.className = 'swatch-dot';
        dot.style.background = getNodeHex(node, doc.view);

        const labelEl = document.createElement('span');
        labelEl.className = 'sidebar-label';
        labelEl.textContent = node.label;

        inner.appendChild(dot);
        inner.appendChild(labelEl);

        if (canDelete) {
          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'sidebar-del-btn';
          delBtn.dataset.delRow = String(i);
          delBtn.textContent = '×';
          delBtn.title = `Remove "${node.label}"`;
          delBtn.setAttribute('aria-label', `Remove ${node.label}`);
          inner.appendChild(delBtn);
        }

        rowTh.appendChild(inner);
        tr.appendChild(rowTh);
        this._rowRefs.set(i, { tr, th: rowTh, dot, labelEl });

        if (showScores) {
          for (let j = 0; j < n; j++) {
            const td = document.createElement('td');
            if (i === j) {
              td.className = 'matrix-cell matrix-diag';
              td.textContent = '—';
            } else {
              const pair = getEdgePair(doc, i, j);
              const score = this._getCellDisplayScore(doc, i, j);
              const lbl = getDirectedEdgeLabel(doc, i, j);
              const passesFilter = pair ? edgePassesFilters(doc, pair) : true;
              const inRange = passesFilter && score > 0 && score >= edgeLower && score <= edgeUpper;
              const isLinkedToPinned = inRange && (isPinned || model.pinnedSet.has(j));
              const isLower = !dirOn && i > j;
              const isSelected = Boolean(this._selectedCell && this._selectedCell.r === i && this._selectedCell.c === j);

              td.className = 'matrix-cell'
                + (isLower ? ' matrix-lower' : '')
                + (isLinkedToPinned ? ' is-cell-related' : '')
                + (isSelected ? ' is-cell-selected' : '')
                + (lbl ? ' has-edge-label' : '')
                + (score > 0 && !inRange ? ' is-out-of-range' : '');
              td.dataset.r = String(i);
              td.dataset.c = String(j);
              const arrow = dirOn ? '→' : '—';
              td.title = lbl
                ? `${node.label} ${arrow} ${doc.nodes[j].label}: ${lbl}`
                : `${node.label} ${arrow} ${doc.nodes[j].label}`;
              td.style.background = scoreTintBackground(score, isTwilight, inRange);

              const inp = document.createElement('input');
              inp.className = 'matrix-input';
              inp.type = 'text';
              inp.inputMode = 'decimal';
              inp.placeholder = '·';
              inp.maxLength = 6;
              inp.value = formatMatrixScore(score);
              inp.dataset.r = String(i);
              inp.dataset.c = String(j);
              inp.setAttribute('aria-label', `${node.label} to ${doc.nodes[j].label}`);

              td.appendChild(inp);
              this._cellRefs.set(`${i}:${j}`, { td, inp });
            }
            tr.appendChild(td);
          }
        }

        frag.appendChild(tr);
      }
      tbody.appendChild(frag);
    }

    if (canAdd) {
      const addTr = document.createElement('tr');
      const addTh = document.createElement('th');
      addTh.className = 'matrix-add-hdr';

      const addWrap = document.createElement('div');
      addWrap.className = 'sidebar-row-inner';

      const addInput = document.createElement('input');
      addInput.className = 'sidebar-add-input';
      addInput.type = 'text';
      addInput.maxLength = 64;
      addInput.placeholder = '+ Add item…';
      addInput.setAttribute('aria-label', 'Add new item');
      this._addInputEl = addInput;

      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'btn sidebar-add-btn';
      addBtn.textContent = '+';
      addBtn.title = 'Add item';

      const commitAdd = () => {
        const label = addInput.value.trim();
        if (!label || doc.nodes.length >= APP_CONFIG.maxInlineEditorItems) return;
        try {
          this.store.addItem(label);
          this.focusAddInput();
        } catch (err) {
          this.onWhisper(err.message, { isError: true });
        }
      };

      addBtn.addEventListener('click', commitAdd);
      addInput.addEventListener('keydown', ev => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          commitAdd();
        }
      });

      addWrap.appendChild(addInput);
      addWrap.appendChild(addBtn);
      addTh.appendChild(addWrap);
      addTr.appendChild(addTh);

      if (showScores) {
        const blankTd = document.createElement('td');
        blankTd.className = 'matrix-add-blank';
        blankTd.colSpan = n;
        addTr.appendChild(blankTd);
      }
      tbody.appendChild(addTr);
    }

    table.appendChild(tbody);
    wrap.appendChild(table);

    wrap.scrollLeft = prevScrollLeft;
    wrap.scrollTop = prevScrollTop;
    this._syncLiveHighlight({ scrollIntoView: false });
  }

  _patchDOM(doc, model, showScores) {
    this._syncPanelWidth(doc, showScores);
    this._patchRowsAndHeaders(doc, model);
    if (this._cornerLabelEl) {
      this._cornerLabelEl.textContent = showScores && this._isDirectionalView(doc) ? 'From ↓ · To →' : 'Item';
    }
    this._syncFormulaBar();
    if (!showScores) return;

    const isTwilight = Boolean(doc.view.twilight);
    for (const key of this._cellRefs.keys()) {
      const sep = key.indexOf(':');
      this._patchCell(Number(key.slice(0, sep)), Number(key.slice(sep + 1)), doc, model, isTwilight);
    }
  }
}
