// Unified expandable Sidebar & Editable Score Table for Nodal.
// - Pure view/input adapter subscribing to WorkspaceStore (never mutates doc directly).
// - Preserves stable document row order (pinned & related items highlight in place).
// - Expanding Scores reveals score columns aligned 1:1 with the list (<=30 visible rows;
//   keeps all N columns on filtered slices so any item's links stay inspectable).
// - Coalesces in-place DOM patches via requestAnimationFrame and targets mirrored cell pairs
//   on single-score edits for snappy typing and smooth scrubber dragging.

import { APP_CONFIG } from './config.js';
import { ScoreEditor, formatMatrixScore, cellScore } from './score-editor.js';
import { getEdgePair, getDirectedEdgeLabel } from './document.js';
import { edgePassesFilters, getNodeHex } from './visuals.js';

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
  constructor(store, { onEditItem, onEditEdge, onWhisper, onClearWhisper } = {}) {
    this.store = store;
    this.onEditItem = onEditItem || (() => {});
    this.onEditEdge = onEditEdge || (() => {});
    this.onWhisper = onWhisper || (() => {});
    this.onClearWhisper = onClearWhisper || (() => {});

    this._domStale = true;
    this._renderedRows = [];
    this._renderedNodeCount = 0;
    this._scoresRendered = false;
    this._lastPanelWidth = '';
    this._customScoresWidth = null;
    this._rowRefs = new Map();     // nodeIdx -> { tr, th, dot, labelEl }
    this._colHdrs = [];            // colIdx -> { th, inner }
    this._cellRefs = new Map();    // "r:c" -> { td, inp }
    this._addInputEl = null;
    this._countEl = null;
    this._unlockAllBtnEl = null;
    this._editingLabelIdx = -1;
    this._activeRowIdx = -1;
    this._selectedAxis = null;
    this._patchRafId = null;

    this.els = {
      panel: document.getElementById('inspector'),
      search: document.getElementById('inspector-search'),
      formulaBar: document.getElementById('formula-bar'),
      formulaPair: document.getElementById('formula-pair'),
      formulaModeBadge: document.getElementById('formula-mode-badge'),
      formulaLabel: document.getElementById('formula-label'),
      tableWrap: document.getElementById('sidebar-table-wrap'),
      resizeHandle: document.getElementById('inspector-resize-handle'),
    };

    this.editor = new ScoreEditor(
      store,
      this.els,
      this._cellRefs,
      sel => this._syncSelectedAxis(sel)
    );
    this._bindEvents();
    this.store.subscribe(ev => this._onStoreEvent(ev));
  }

  _onStoreEvent(ev) {
    const { type, detail } = ev;
    if (type === 'camera' || type === 'status' || type === 'scrubber') return;

    if (type === 'runtime') {
      if (!this.store.ui.sidebarOpen || this._domStale) return;
      const shouldScroll = Boolean(
        detail && ('animateIndex' in detail || detail.action === 'dragStart' || 'popoverNodeIndex' in detail)
      );
      this._syncLiveHighlight({ scrollIntoView: shouldScroll });
      return;
    }

    if (type === 'load') {
      this.editor.selected = null;
      this.els.search.value = this.store.query;
      this.render({ forceRebuild: true });
      return;
    }

    if (type === 'ui') {
      this._syncLayoutClasses();
      if (!this.store.ui.sidebarOpen) {
        this.onClearWhisper('score-cap');
        this.editor.syncFormulaBar();
        return;
      }
      this.render({ forceRebuild: this._domStale || ('scoresOpen' in (detail || {})) });
      return;
    }

    if (type === 'structure' || type === 'filter') {
      if (type === 'structure') this.editor.selected = null;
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
      this._patchScorePair(detail.i, detail.j, detail.labelOnly);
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

  clearSelection() {
    return this.editor.clearSelection();
  }

  focusSearch() {
    if (!this.store.doc) return;
    if (!this.store.ui.sidebarOpen) {
      this.store.setUI({ sidebarOpen: true });
    }
    this.els.search?.focus();
    this.els.search?.select();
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
  }

  _getScoresWidthBounds(doc) {
    // Smallest width fits the 208px item column + 5 score columns (5 * 52px) + chrome (~496px)
    // so the inline relationship bar stays usable; max stretches nearly across the window.
    const maxW = Math.max(340, window.innerWidth - 24);
    const minW = Math.min(496, maxW);
    const autoMaxW = Math.max(minW, Math.min(window.innerWidth - 260, 900));
    const n = doc ? doc.nodes.length : 5;
    const desired = 210 + n * 52 + 28;
    const autoW = Math.max(minW, Math.min(desired, autoMaxW));
    return { minW, maxW, autoW };
  }

  _syncPanelWidth(doc, showScores) {
    if (!this.store.ui.sidebarOpen) return;
    let nextWidth = '';
    if (showScores && doc) {
      const { minW, maxW, autoW } = this._getScoresWidthBounds(doc);
      const widthPx = this._customScoresWidth !== null
        ? Math.max(minW, Math.min(maxW, Math.round(this._customScoresWidth)))
        : autoW;
      nextWidth = `${widthPx}px`;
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
      if (ev.target.closest('.sidebar-unpin-btn')) {
        ev.stopPropagation();
        this.store.unpinAll();
        return;
      }

      const doc = this.store.displayDoc;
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

      // Shift+Click pins/unpins; double-click renames inline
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
        this._startInlineRename(idx);
      }
    });

    wrap.addEventListener('contextmenu', ev => {
      const cellTd = ev.target.closest('td[data-r][data-c]');
      if (cellTd) {
        ev.preventDefault();
        ev.stopPropagation();
        const r = Number(cellTd.dataset.r);
        const c = Number(cellTd.dataset.c);
        if (Number.isInteger(r) && Number.isInteger(c) && r !== c) {
          this.editor._selectCell(r, c);
          this.onEditEdge(r, c, ev.clientX, ev.clientY);
        }
        return;
      }
      const rowTh = ev.target.closest('th[data-row]');
      if (rowTh) {
        ev.preventDefault();
        ev.stopPropagation();
        const idx = Number(rowTh.dataset.row);
        if (Number.isInteger(idx)) {
          this.onEditItem(idx, ev.clientX, ev.clientY);
        }
        return;
      }
      const colTh = ev.target.closest('th[data-col]');
      if (colTh) {
        ev.preventDefault();
        ev.stopPropagation();
        const idx = Number(colTh.dataset.col);
        if (Number.isInteger(idx)) {
          this.onEditItem(idx, ev.clientX, ev.clientY);
        }
      }
    });

    wrap.addEventListener('mouseover', ev => {
      if (this.editor.selected) return;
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
      if (this.editor.selected) return;
      this.store.setRuntime({ editorFocusIndex: -1, editorPairIndex: -1 });
    });

    this._bindResizeHandle();
  }

  _bindResizeHandle() {
    const handle = this.els.resizeHandle;
    const panel = this.els.panel;
    if (!handle || !panel) return;

    let drag = null;

    const endDrag = ev => {
      if (!drag) return;
      if (ev && drag.pointerId !== undefined && handle.hasPointerCapture?.(drag.pointerId)) {
        handle.releasePointerCapture(drag.pointerId);
      }
      drag = null;
      panel.classList.remove('is-resizing');
      document.body.classList.remove('is-resizing-drawer');
    };

    handle.addEventListener('pointerdown', ev => {
      if (ev.button !== 0 || !this.store.ui.sidebarOpen || !this._scoresRendered) return;
      ev.preventDefault();
      ev.stopPropagation();
      const { minW, maxW } = this._getScoresWidthBounds(this.store.doc);
      drag = {
        pointerId: ev.pointerId,
        startX: ev.clientX,
        startW: panel.getBoundingClientRect().width,
        minW,
        maxW,
      };
      panel.classList.add('is-resizing');
      document.body.classList.add('is-resizing-drawer');
      handle.setPointerCapture?.(ev.pointerId);
    });

    handle.addEventListener('pointermove', ev => {
      if (!drag || ev.pointerId !== drag.pointerId) return;
      ev.preventDefault();
      const nextW = Math.max(drag.minW, Math.min(drag.maxW, Math.round(drag.startW + (ev.clientX - drag.startX))));
      this._customScoresWidth = nextW;
      const cssW = `${nextW}px`;
      if (cssW !== this._lastPanelWidth) {
        this._lastPanelWidth = cssW;
        panel.style.width = cssW;
      }
    });

    handle.addEventListener('pointerup', endDrag);
    handle.addEventListener('pointercancel', endDrag);
    handle.addEventListener('click', ev => {
      ev.preventDefault();
      ev.stopPropagation();
    });
    handle.addEventListener('dblclick', ev => {
      ev.preventDefault();
      ev.stopPropagation();
      if (!this.store.ui.sidebarOpen || !this._scoresRendered) return;
      this._customScoresWidth = null;
      this._syncPanelWidth(this.store.doc, true);
    });
  }

  _startInlineRename(idx) {
    const doc = this.store.displayDoc;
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
        this.store.cancelPreview();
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
    const doc = this.store.displayDoc;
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
    const dirOn = (doc.view.showDirection !== false);
    const pair = getEdgePair(doc, r, c);
    const score = cellScore(doc, r, c);
    const lbl = getDirectedEdgeLabel(doc, r, c);
    const passesFilter = pair ? edgePassesFilters(doc, pair) : true;
    const inRange = passesFilter && score > 0 && score >= edgeLower && score <= edgeUpper;
    const isLinkedToPinned = inRange && (model.pinnedSet.has(r) || model.pinnedSet.has(c));
    const isSelected = Boolean(this.editor.selected && this.editor.selected.r === r && this.editor.selected.c === c);

    entry.td.style.background = scoreTintBackground(score, isTwilight, inRange);
    entry.td.classList.toggle('matrix-lower', !dirOn && r > c);
    entry.td.classList.toggle('is-cell-related', isLinkedToPinned);
    entry.td.classList.toggle('is-cell-selected', isSelected);
    entry.td.classList.toggle('has-edge-label', Boolean(lbl));
    entry.td.classList.toggle('is-out-of-range', score > 0 && !inRange);
    const arrow = dirOn ? '→' : '—';
    entry.td.title = lbl
      ? `${doc.nodes[r].label} ${arrow} ${doc.nodes[c].label}: ${lbl} — right-click to edit`
      : `${doc.nodes[r].label} ${arrow} ${doc.nodes[c].label} — right-click to edit`;
    if (document.activeElement !== entry.inp) {
      entry.inp.value = formatMatrixScore(score);
    }
  }

  /**
   * Fast O(N) patch when a single pair score (r, c) changes: updates the pair cells,
   * row/column dots, pinned/related classes, and active formula bar.
   */
  _patchScorePair(r, c, labelOnly) {
    const doc = this.store.displayDoc;
    const model = this.store.model;
    if (labelOnly && !this._scoresRendered) return;
    if (!doc || !this._scoresRendered || this._domStale) {
      this._schedulePatch();
      return;
    }
    const isTwilight = Boolean(doc.view.twilight);
    if (!labelOnly) this._patchRowsAndHeaders(doc, model);
    this._patchCell(r, c, doc, model, isTwilight);
    this._patchCell(c, r, doc, model, isTwilight);
    this.editor.syncFormulaBar();
  }

  _getLiveHighlightIndex() {
    const rt = this.store.runtime;
    if (rt.animateIndex >= 0) return rt.animateIndex;
    if (rt.draggingIndex >= 0) return rt.draggingIndex;
    if (rt.popoverNodeIndex >= 0) return rt.popoverNodeIndex;
    if (rt.hoveredIndex >= 0) return rt.hoveredIndex;
    return -1;
  }

  _syncSelectedAxis(sel) {
    if (this._selectedAxis) {
      this._rowRefs.get(this._selectedAxis.r)?.tr.classList.remove('is-selected-axis');
      this._colHdrs[this._selectedAxis.c]?.th.classList.remove('is-selected-axis');
      this._selectedAxis = null;
    }
    if (sel && this._scoresRendered) {
      this._rowRefs.get(sel.r)?.tr.classList.add('is-selected-axis');
      this._colHdrs[sel.c]?.th.classList.add('is-selected-axis');
      this._selectedAxis = { r: sel.r, c: sel.c };
    }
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

  _syncItemCount(model) {
    if (!this._countEl || !model) return;
    const { visibleCount, totalCount } = model;
    if (totalCount <= 0) {
      this._countEl.textContent = 'Items';
      this._countEl.title = '0 items';
    } else if (visibleCount === totalCount) {
      this._countEl.textContent = `${totalCount} ${totalCount === 1 ? 'item' : 'items'}`;
      this._countEl.title = this._countEl.textContent;
    } else {
      this._countEl.textContent = `${visibleCount} of ${totalCount} items`;
      this._countEl.title = `Showing ${visibleCount} of ${totalCount} items`;
    }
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
      ref.th.title = `${node.label} — double-click to rename · Shift-click to ${isPinned ? 'unpin' : 'pin'} · right-click to edit`;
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
    this._selectedAxis = null;
    this._renderedRows = model.rows.slice();
    this._renderedNodeCount = doc.nodes.length;
    this._scoresRendered = showScores;
    this._rowRefs.clear();
    this._colHdrs = [];
    this._cellRefs.clear();
    this._addInputEl = null;
    this._countEl = null;
    this._unlockAllBtnEl = null;

    if (this.store.ui.scoresOpen && model.overScoreCap) {
      this.onWhisper(
        `Filter to ${APP_CONFIG.maxInlineEditorItems} or fewer items to show scores.`,
        { key: 'score-cap', isError: true, persist: true }
      );
    } else {
      this.onClearWhisper('score-cap');
    }

    this._syncPanelWidth(doc, showScores);
    wrap.textContent = '';

    const n = doc.nodes.length;
    const isTwilight = Boolean(doc.view.twilight);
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
    this._countEl = cornerLabel;
    this._syncItemCount(model);

    const cornerActions = document.createElement('span');
    cornerActions.className = 'matrix-corner-actions';

    const unpinBtn = document.createElement('button');
    unpinBtn.type = 'button';
    unpinBtn.className = 'btn-link sidebar-unpin-btn' + (model.showUnpinAll ? '' : ' hidden');
    unpinBtn.textContent = 'Unpin all';
    this._unlockAllBtnEl = unpinBtn;

    cornerActions.appendChild(unpinBtn);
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
        rowTh.title = `${node.label} — double-click to rename · Shift-click to ${isPinned ? 'unpin' : 'pin'} · right-click to edit`;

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
              td.className = 'matrix-cell';
              td.dataset.r = String(i);
              td.dataset.c = String(j);

              const inp = document.createElement('input');
              inp.className = 'matrix-input';
              inp.type = 'text';
              inp.inputMode = 'decimal';
              inp.placeholder = '·';
              inp.maxLength = 6;
              inp.dataset.r = String(i);
              inp.dataset.c = String(j);
              inp.setAttribute('aria-label', `${node.label} to ${doc.nodes[j].label}`);

              td.appendChild(inp);
              this._cellRefs.set(`${i}:${j}`, { td, inp, r: i, c: j });
              this._patchCell(i, j, doc, model, isTwilight);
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
    this.editor.syncFormulaBar();
    this._syncLiveHighlight({ scrollIntoView: false });
  }

  _patchDOM(doc, model, showScores) {
    this._syncPanelWidth(doc, showScores);
    this._patchRowsAndHeaders(doc, model);
    this.editor.syncFormulaBar();
    if (!showScores) return;

    const isTwilight = Boolean(doc.view.twilight);
    for (const { r, c } of this._cellRefs.values()) {
      this._patchCell(r, c, doc, model, isTwilight);
    }
  }
}
