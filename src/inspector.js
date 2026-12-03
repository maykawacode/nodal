// Unified expandable Sidebar & Editable Score Table for Nodal.
// - Single stable item list in document order (pinned & related items highlight in place).
// - Expanding Scores reveals score columns aligned 1:1 with the list (<=30 visible rows;
//   keeps all N columns on filtered slices so any item's links stay inspectable).
// - Separates structural rebuild() from zero-teardown in-place patch() so typing,
//   pinning, and scrubbing never steal focus or jump scroll.

import { APP_CONFIG } from './config.js';
import {
  buildInspectorModel,
  getEdgeScore,
  setEdgeScore,
  addNode,
  removeNode,
  renameNode,
} from './document.js';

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
  constructor(callbacks) {
    this.cb = callbacks;
    this.openState = false;
    this.scoresOpen = false;
    this.query = '';
    this.visibleMask = null;

    this._domStale = true;
    this._renderedRows = [];
    this._renderedNodeCount = 0;
    this._scoresRendered = false;
    this._rowRefs = new Map();     // nodeIdx -> { tr, th, dot, labelEl }
    this._colHdrs = [];            // colIdx -> { th, inner }
    this._cellRefs = new Map();    // "r:c" -> { td, inp }
    this._addInputEl = null;
    this._scoresBtnEl = null;
    this._unlockAllBtnEl = null;
    this._editingLabelIdx = -1;
    this._pinClickTimer = null;

    this.els = {
      panel: document.getElementById('inspector'),
      toggleBtn: document.getElementById('btn-inspector'),
      tableBtn: document.getElementById('btn-table'),
      search: document.getElementById('inspector-search'),
      tableWrap: document.getElementById('sidebar-table-wrap'),
    };

    this._bindEvents();
  }

  isOpen() {
    return this.openState;
  }

  isScoresOpen() {
    return this.openState && this.scoresOpen;
  }

  open({ scores = null } = {}) {
    this.openState = true;
    if (scores !== null) this.scoresOpen = Boolean(scores);
    this._syncOpenClasses();
    this.render({ forceRebuild: this._domStale });
  }

  close() {
    if (!this.openState) return;
    this._cancelPendingPin();
    this.openState = false;
    this._syncOpenClasses();
    this.cb.onClearWhisper?.('score-cap');
    this.cb.onFocusChange?.(-1, -1);
  }

  toggle() {
    if (this.openState) this.close();
    else this.open();
  }

  toggleScores() {
    if (!this.openState) {
      this.open({ scores: true });
      return;
    }
    this.scoresOpen = !this.scoresOpen;
    this._syncOpenClasses();
    this.render({ forceRebuild: true });
  }

  setBottomBarHidden(hidden) {
    this.els.panel.classList.toggle('bar-hidden', hidden);
  }

  hasActiveFilter() {
    return this.query.trim().length > 0;
  }

  clearFilter() {
    if (!this.query && !this.els.search.value) return;
    this.query = '';
    this.els.search.value = '';
    this.render({ forceRebuild: true });
  }

  focusFirstItem() {
    if (!this.openState) return;
    if (this._renderedRows.length > 0) {
      this._startInlineRename(this._renderedRows[0]);
    } else if (this._addInputEl) {
      this._addInputEl.focus();
    }
  }

  focusAddInput() {
    if (this.openState && this._addInputEl) {
      this._addInputEl.focus();
      this._addInputEl.scrollIntoView?.({ block: 'nearest' });
    }
  }

  _syncOpenClasses() {
    const e = this.els;
    e.panel.classList.toggle('open', this.openState);
    e.panel.classList.toggle('scores-open', this.openState && this.scoresOpen);
    e.toggleBtn?.classList.toggle('active', this.openState);
    e.tableBtn?.classList.toggle('active', this.openState && this.scoresOpen);
    if (this._scoresBtnEl) {
      this._scoresBtnEl.textContent = this.scoresOpen ? '◂ Scores' : 'Scores ▸';
      this._scoresBtnEl.classList.toggle('active', this.scoresOpen);
    }
  }

  _syncPanelWidth(doc, showScores) {
    if (!this.openState) return;
    if (!showScores || !doc) {
      this.els.panel.style.width = '';
      return;
    }
    const n = doc.nodes.length;
    const desired = 210 + n * 52 + 28;
    const maxW = Math.max(340, Math.min(window.innerWidth - 260, 900));
    const width = Math.max(290, Math.min(desired, maxW));
    this.els.panel.style.width = `${width}px`;
  }

  _cancelPendingPin() {
    if (this._pinClickTimer !== null) {
      clearTimeout(this._pinClickTimer);
      this._pinClickTimer = null;
    }
  }

  _bindEvents() {
    const e = this.els;

    e.search.addEventListener('input', () => {
      this.query = e.search.value;
      this.render({ forceRebuild: true });
    });

    e.search.addEventListener('keydown', ev => {
      if (ev.key === 'Escape' && e.search.value) {
        ev.preventDefault();
        ev.stopPropagation();
        this.clearFilter();
      }
    });

    window.addEventListener('resize', () => {
      if (this.openState && this._scoresRendered) {
        this._syncPanelWidth(this.cb.getDoc(), true);
      }
    });

    // --- Event delegation on tableWrap (zero per-cell listeners) ---
    const wrap = e.tableWrap;

    wrap.addEventListener('click', ev => {
      if (ev.target.closest('.sidebar-scores-btn')) {
        ev.stopPropagation();
        this.toggleScores();
        return;
      }
      if (ev.target.closest('.sidebar-unpin-btn')) {
        ev.stopPropagation();
        this.cb.onUnlockAll?.();
        return;
      }

      const doc = this.cb.getDoc();
      if (!doc) return;

      const delBtn = ev.target.closest('.sidebar-del-btn');
      if (delBtn) {
        ev.stopPropagation();
        const idx = Number(delBtn.dataset.delRow);
        if (!Number.isInteger(idx) || doc.nodes.length <= 2) return;
        this._cancelPendingPin();
        try {
          this.cb.onBeforeMutateStructure?.();
          removeNode(doc, idx);
          this.cb.onMutateStructure?.();
          this.render({ forceRebuild: true });
          this.cb.onFocusChange?.(-1, -1);
        } catch (err) {
          this.cb.onWhisper?.(err.message, { isError: true });
        }
        return;
      }

      if (ev.target.closest('.sidebar-rename-input, .sidebar-add-input, .sidebar-add-btn, .matrix-input')) {
        return;
      }

      const rowTh = ev.target.closest('th[data-row]');
      if (!rowTh) return;
      const idx = Number(rowTh.dataset.row);
      if (!Number.isInteger(idx) || idx === this._editingLabelIdx) return;

      const onLabel = Boolean(ev.target.closest('.sidebar-label'));
      if (onLabel) {
        // Brief delay on the label so double-click to rename never triggers a stray pin
        this._cancelPendingPin();
        this._pinClickTimer = setTimeout(() => {
          this._pinClickTimer = null;
          const liveDoc = this.cb.getDoc();
          if (liveDoc && idx < liveDoc.nodes.length) {
            this.cb.onTogglePin?.(idx, !liveDoc.nodes[idx].locked);
          }
        }, 165);
      } else {
        this._cancelPendingPin();
        this.cb.onTogglePin?.(idx, !doc.nodes[idx].locked);
      }
    });

    wrap.addEventListener('dblclick', ev => {
      const rowTh = ev.target.closest('th[data-row]');
      if (!rowTh) return;
      if (ev.target.closest('.sidebar-del-btn, .sidebar-rename-input')) return;
      this._cancelPendingPin();
      const idx = Number(rowTh.dataset.row);
      if (Number.isInteger(idx)) {
        this._startInlineRename(idx);
      }
    });

    wrap.addEventListener('contextmenu', ev => {
      const rowTh = ev.target.closest('th[data-row]');
      if (!rowTh) return;
      ev.preventDefault();
      ev.stopPropagation();
      this._cancelPendingPin();
      const idx = Number(rowTh.dataset.row);
      if (Number.isInteger(idx)) {
        this.cb.onEditItem?.(idx, ev.clientX, ev.clientY);
      }
    });

    wrap.addEventListener('mouseover', ev => {
      const cellTd = ev.target.closest('td[data-r][data-c]');
      if (cellTd) {
        this.cb.onFocusChange?.(Number(cellTd.dataset.r), Number(cellTd.dataset.c));
        return;
      }
      const rowTh = ev.target.closest('th[data-row]');
      if (rowTh) {
        this.cb.onFocusChange?.(Number(rowTh.dataset.row), -1);
        return;
      }
      const colTh = ev.target.closest('th[data-col]');
      if (colTh) {
        this.cb.onFocusChange?.(Number(colTh.dataset.col), -1);
        return;
      }
      this.cb.onFocusChange?.(-1, -1);
    });

    wrap.addEventListener('mouseleave', () => {
      this.cb.onFocusChange?.(-1, -1);
    });

    wrap.addEventListener('focusin', ev => {
      const inp = ev.target.closest('.matrix-input');
      if (!inp) return;
      inp.select();
      this.cb.onFocusChange?.(Number(inp.dataset.r), Number(inp.dataset.c));
    });

    wrap.addEventListener('focusout', ev => {
      const inp = ev.target.closest('.matrix-input');
      if (!inp) return;
      const doc = this.cb.getDoc();
      if (!doc) return;
      const r = Number(inp.dataset.r);
      const c = Number(inp.dataset.c);
      const res = sanitizeMatrixScoreInput(inp.value);
      const score = res.score ?? 0;
      const prev = getEdgeScore(doc, r, c);
      if (Math.abs(score - prev) > 1e-6) {
        const clamped = setEdgeScore(doc, r, c, score);
        this.cb.onMutateScore?.(r, c, clamped);
      }
      inp.value = formatMatrixScore(getEdgeScore(doc, r, c));
      this.patch();
      if (!wrap.contains(ev.relatedTarget)) {
        this.cb.onFocusChange?.(-1, -1);
      }
    });

    wrap.addEventListener('keydown', ev => {
      const inp = ev.target.closest('.matrix-input');
      if (!inp) return;
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;

      const doc = this.cb.getDoc();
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
      const doc = this.cb.getDoc();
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
        const clamped = setEdgeScore(doc, r, c, res.score);
        this.cb.onMutateScore?.(r, c, clamped);
        this.patch();
      }
    });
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
    const doc = this.cb.getDoc();
    if (!doc || idx < 0 || idx >= doc.nodes.length) return;
    const ref = this._rowRefs.get(idx);
    if (!ref || this._editingLabelIdx === idx) return;

    this._editingLabelIdx = idx;
    const original = doc.nodes[idx].label;
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.maxLength = 64;
    inp.className = 'sidebar-rename-input';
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
      if (!commit) {
        renameNode(doc, idx, original);
        if (this._colHdrs[idx]) {
          this._colHdrs[idx].inner.textContent = original;
          this._colHdrs[idx].th.title = original;
        }
        this.cb.onMutateMeta?.(`rename:${idx}`);
      }
      ref.labelEl.textContent = doc.nodes[idx]?.label || original;
      inp.replaceWith(ref.labelEl);
    };

    inp.addEventListener('input', () => {
      if (renameNode(doc, idx, inp.value)) {
        if (this._colHdrs[idx]) {
          this._colHdrs[idx].inner.textContent = doc.nodes[idx].label;
          this._colHdrs[idx].th.title = doc.nodes[idx].label;
        }
        this.cb.onMutateMeta?.(`rename:${idx}`);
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

  /**
   * Synchronize visibility mask and sidebar DOM.
   * When forceRebuild is false, patches in place whenever the visible row list
   * and scores-visibility state are unchanged (zero DOM teardown during editing).
   */
  render({ forceRebuild = false } = {}) {
    const doc = this.cb.getDoc();
    if (!doc) return;

    const model = buildInspectorModel(doc, this.query);
    this.visibleMask = model.visibleMask;
    this.cb.onMaskChange?.(model.visibleMask, model.query);
    this._syncOpenClasses();

    if (!this.openState) {
      this._domStale = true;
      return;
    }

    const showScores = this.scoresOpen && !model.overScoreCap;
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

  patch() {
    this.render({ forceRebuild: false });
  }

  _rebuildDOM(doc, model, showScores) {
    const wrap = this.els.tableWrap;
    const prevScrollLeft = wrap.scrollLeft;
    const prevScrollTop = wrap.scrollTop;

    this._domStale = false;
    this._editingLabelIdx = -1;
    this._renderedRows = model.rows.slice();
    this._renderedNodeCount = doc.nodes.length;
    this._scoresRendered = showScores;
    this._rowRefs.clear();
    this._colHdrs = [];
    this._cellRefs.clear();
    this._addInputEl = null;
    this._scoresBtnEl = null;
    this._unlockAllBtnEl = null;

    if (this.scoresOpen && model.overScoreCap) {
      this.cb.onWhisper?.(
        `Filter to ${APP_CONFIG.maxInlineEditorItems} or fewer items to show scores.`,
        { key: 'score-cap', isError: true, persist: true }
      );
    } else {
      this.cb.onClearWhisper?.('score-cap');
    }

    this._syncPanelWidth(doc, showScores);

    wrap.textContent = '';

    const n = doc.nodes.length;
    const isTwilight = Boolean(doc.view.twilight);
    const { edgeLower, edgeUpper } = doc.view;
    const canDelete = showScores && n > 2;
    const canAdd = showScores && n < APP_CONFIG.maxInlineEditorItems && !model.query;

    const table = document.createElement('table');
    table.className = 'sidebar-table' + (showScores ? ' with-scores' : '');

    // Always render sticky header row so row 0 starts at the exact same Y
    // in both collapsed list mode and expanded score-table mode
    const thead = document.createElement('thead');
    const htr = document.createElement('tr');

    const corner = document.createElement('th');
    corner.className = 'matrix-corner';

    const cornerInner = document.createElement('div');
    cornerInner.className = 'matrix-corner-inner';

    const cornerLabel = document.createElement('span');
    cornerLabel.className = 'matrix-corner-label';
    cornerLabel.textContent = 'Item';

    const cornerActions = document.createElement('span');
    cornerActions.className = 'matrix-corner-actions';

    const unpinBtn = document.createElement('button');
    unpinBtn.type = 'button';
    unpinBtn.className = 'inspector-mini-btn sidebar-unpin-btn' + (model.showUnpinAll ? '' : ' hidden');
    unpinBtn.textContent = 'Unpin all';
    this._unlockAllBtnEl = unpinBtn;

    const scoresBtn = document.createElement('button');
    scoresBtn.type = 'button';
    scoresBtn.className = 'sidebar-scores-btn' + (this.scoresOpen ? ' active' : '');
    scoresBtn.textContent = this.scoresOpen ? '◂ Scores' : 'Scores ▸';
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
        const isRelated = model.relatedSet.has(i);

        const tr = document.createElement('tr');
        tr.className = 'sidebar-row';
        if (isPinned) tr.classList.add('is-pinned');
        else if (isRelated) tr.classList.add('is-related');

        // Column 0: item label row header
        const rowTh = document.createElement('th');
        rowTh.className = 'sidebar-row-hdr';
        rowTh.dataset.row = String(i);
        rowTh.title = `${node.label} — click to ${isPinned ? 'unpin' : 'pin'} · double-click to rename · right-click to style`;

        const inner = document.createElement('div');
        inner.className = 'sidebar-row-inner';

        const dot = document.createElement('span');
        dot.className = 'swatch-dot';
        dot.style.background = node.customColor || node.autoColor;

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
          inner.appendChild(delBtn);
        }

        rowTh.appendChild(inner);
        tr.appendChild(rowTh);
        this._rowRefs.set(i, { tr, th: rowTh, dot, labelEl });

        // Score columns (all N columns kept even when rows are filtered)
        if (showScores) {
          for (let j = 0; j < n; j++) {
            const td = document.createElement('td');
            if (i === j) {
              td.className = 'matrix-cell matrix-diag';
              td.textContent = '—';
            } else {
              const score = getEdgeScore(doc, i, j);
              const inRange = score > 0 && score >= edgeLower && score <= edgeUpper;
              const isLinkedToPinned = inRange && (isPinned || model.pinnedSet.has(j));
              const isLower = i > j;

              td.className = 'matrix-cell'
                + (isLower ? ' matrix-lower' : '')
                + (isLinkedToPinned ? ' is-cell-related' : '')
                + (score > 0 && !inRange ? ' is-out-of-range' : '');
              td.dataset.r = String(i);
              td.dataset.c = String(j);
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

    // Inline "+ Add item…" row when editable & unfiltered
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
      addBtn.className = 'pill-btn sidebar-add-btn';
      addBtn.textContent = '+';
      addBtn.title = 'Add item';

      const commitAdd = () => {
        const label = addInput.value.trim();
        if (!label || doc.nodes.length >= APP_CONFIG.maxInlineEditorItems) return;
        try {
          this.cb.onBeforeMutateStructure?.();
          const pos = this.cb.getSpawnPosition?.(doc.nodes.length) || null;
          addNode(doc, label, pos);
          this.cb.onMutateStructure?.();
          this.render({ forceRebuild: true });
          this.focusAddInput();
        } catch (err) {
          this.cb.onWhisper?.(err.message, { isError: true });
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
  }

  _patchDOM(doc, model, showScores) {
    this._syncPanelWidth(doc, showScores);
    this._unlockAllBtnEl?.classList.toggle('hidden', !model.showUnpinAll);
    const isTwilight = Boolean(doc.view.twilight);
    const { edgeLower, edgeUpper } = doc.view;

    for (const [i, ref] of this._rowRefs.entries()) {
      const node = doc.nodes[i];
      if (!node) continue;
      const isPinned = model.pinnedSet.has(i);
      const isRelated = model.relatedSet.has(i);

      ref.tr.classList.toggle('is-pinned', isPinned);
      ref.tr.classList.toggle('is-related', !isPinned && isRelated);
      ref.dot.style.background = node.customColor || node.autoColor;
      ref.th.title = `${node.label} — click to ${isPinned ? 'unpin' : 'pin'} · double-click to rename · right-click to style`;
      if (this._editingLabelIdx !== i) {
        ref.labelEl.textContent = node.label;
      }
    }

    if (!showScores) return;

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

    for (const [key, entry] of this._cellRefs.entries()) {
      const sep = key.indexOf(':');
      const r = Number(key.slice(0, sep));
      const c = Number(key.slice(sep + 1));
      const score = getEdgeScore(doc, r, c);
      const inRange = score > 0 && score >= edgeLower && score <= edgeUpper;
      const isLinkedToPinned = inRange && (model.pinnedSet.has(r) || model.pinnedSet.has(c));

      entry.td.style.background = scoreTintBackground(score, isTwilight, inRange);
      entry.td.classList.toggle('is-cell-related', isLinkedToPinned);
      entry.td.classList.toggle('is-out-of-range', score > 0 && !inRange);
      if (document.activeElement !== entry.inp) {
        entry.inp.value = formatMatrixScore(score);
      }
    }
  }
}
