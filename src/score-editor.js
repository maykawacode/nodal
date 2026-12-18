import { getDirectedEdgeLabel, getDirectedEdgeScore, getEdgeScore } from './document.js';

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

export function formatMatrixScore(score) {
  if (!score || score <= 0) return '';
  if (score >= 1) return '1';
  return Number(score.toFixed(3)).toString();
}

export function cellScore(doc, r, c) {
  return doc.view.showDirection === false ? getEdgeScore(doc, r, c) : getDirectedEdgeScore(doc, r, c);
}

export class ScoreEditor {
  constructor(store, els, cells, onWhisper = () => {}, onSelectionChange = () => {}) {
    this.store = store;
    this.els = els;
    this._cellRefs = cells;
    this.onWhisper = onWhisper;
    this.onSelectionChange = onSelectionChange;
    this.selected = null;
    const wrap = els.tableWrap;

    wrap.addEventListener('focusin', ev => {
      const inp = ev.target.closest('.matrix-input');
      if (!inp) return;
      inp.select();
      this._selectCell(Number(inp.dataset.r), Number(inp.dataset.c));
    });

    wrap.addEventListener('focusout', ev => {
      const inp = ev.target.closest('.matrix-input');
      if (!inp) return;
      const doc = this.store.displayDoc;
      if (!doc) return;
      const r = Number(inp.dataset.r);
      const c = Number(inp.dataset.c);
      inp.value = formatMatrixScore(cellScore(doc, r, c));
      if (this.selected) return;
      const inFormula = Boolean(this.els.formulaBar && this.els.formulaBar.contains(ev.relatedTarget));
      if (!wrap.contains(ev.relatedTarget) && !inFormula) {
        this.store.setRuntime({ editorFocusIndex: -1, editorPairIndex: -1 });
      }
    });

    wrap.addEventListener('keydown', ev => {
      const inp = ev.target.closest('.matrix-input');
      if (!inp) return;
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;

      const doc = this.store.displayDoc;
      if (!doc) return;
      const r = Number(inp.dataset.r);
      const c = Number(inp.dataset.c);
      const n = doc.nodes.length;
      const rowPos = this.store.model.rows.indexOf(r);

      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this.clearSelection();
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
        for (let p = rowPos + 1; p < this.store.model.rows.length; p++) {
          const nextR = this.store.model.rows[p];
          if (nextR !== c) {
            this._focusScoreCell(nextR, c);
            return;
          }
        }
        this.els.tableWrap.querySelector('.sidebar-add-input')?.focus();
        return;
      }
      if (ev.key === 'ArrowUp' || (ev.key === 'Enter' && ev.shiftKey)) {
        ev.preventDefault();
        for (let p = rowPos - 1; p >= 0; p--) {
          const prevR = this.store.model.rows[p];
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
      const doc = this.store.displayDoc;
      if (!doc) return;
      const r = Number(inp.dataset.r);
      const c = Number(inp.dataset.c);

      this._inputScore(inp, r, c);
    });

    this._bindFormulaBarEvents();
  }

  _bindFormulaBarEvents() {
    const e = this.els;
    if (!e.formulaBar) return;

    e.formulaBar.addEventListener('focusin', () => {
      if (this.selected) {
        this.store.setRuntime({
          editorFocusIndex: this.selected.r,
          editorPairIndex: this.selected.c,
        });
      }
    });

    e.formulaBar.addEventListener('focusout', ev => {
      if (this.selected) return;
      if (
        !e.formulaBar.contains(ev.relatedTarget) &&
        !e.tableWrap.contains(ev.relatedTarget)
      ) {
        this.store.setRuntime({ editorFocusIndex: -1, editorPairIndex: -1 });
      }
    });

    e.formulaLabel?.addEventListener('input', () => {
      const doc = this.store.displayDoc;
      if (!doc || !this.selected) return;
      const { r, c } = this.selected;
      this.store.setRelationshipLabel(r, c, e.formulaLabel.value);
    });

    e.formulaLabel?.addEventListener('keydown', ev => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        if (this.selected) {
          this._focusScoreCell(this.selected.r, this.selected.c);
        } else {
          e.formulaLabel.blur();
        }
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this.clearSelection();
      }
    });

    e.formulaSwap?.addEventListener('click', () => {
      const doc = this.store.displayDoc;
      if (!doc || !this.selected) return;
      const nextR = this.selected.c;
      const nextC = this.selected.r;
      const cell = this._cellRefs.get(`${nextR}:${nextC}`);
      if (!cell) return;
      this._selectCell(nextR, nextC);
      this._focusScoreCell(nextR, nextC, { center: true });
    });

    e.formulaMirror?.addEventListener('click', () => {
      const doc = this.store.displayDoc;
      if (!doc || !this.selected) return;
      const { r, c } = this.selected;
      this.store.mirrorEdge(r, c);
      this.onWhisper(`Mirrored ${doc.nodes[r].label} — ${doc.nodes[c].label} (non-directional)`, { ms: 2000 });
    });
  }

  _inputScore(input, r, c) {
    const { text, score, valid, clamped } = sanitizeMatrixScoreInput(input.value);
    if (input.value !== text) input.value = text;
    if (!valid || clamped) this._flashInvalid(input);
    if (score === null) return;
    if (this.store.doc.view.showDirection === false) this.store.setEdgeScore(r, c, score);
    else this.store.setDirectedEdge(r, c, { score });
  }

  clearSelection() {
    if (!this.selected) return false;
    this._selectCell(-1, -1);
    const active = document.activeElement;
    if (active && (this.els.tableWrap.contains(active) || this.els.formulaBar?.contains(active))) {
      active.blur?.();
    }
    return true;
  }

  _selectCell(r, c) {
    if (this.selected) {
      const prev = this._cellRefs.get(`${this.selected.r}:${this.selected.c}`);
      prev?.td.classList.remove('is-cell-selected');
    }
    if (Number.isInteger(r) && Number.isInteger(c) && r !== c) {
      this.selected = { r, c };
      const next = this._cellRefs.get(`${r}:${c}`);
      next?.td.classList.add('is-cell-selected');
      this.store.setRuntime({ editorFocusIndex: r, editorPairIndex: c });
    } else {
      this.selected = null;
      this.store.setRuntime({ editorFocusIndex: -1, editorPairIndex: -1 });
    }
    this.syncFormulaBar();
  }

  syncFormulaBar() {
    const e = this.els;
    if (!e.formulaBar) return;
    const doc = this.store.displayDoc;
    const visible = Boolean(doc && this.store.ui.sidebarOpen && this.store.ui.scoresOpen && this.store.model.canShowScores);
    e.formulaBar.classList.toggle('hidden', !visible);
    if (!visible) {
      if (this.selected) {
        this.selected = null;
        this.store.setRuntime({ editorFocusIndex: -1, editorPairIndex: -1 });
      }
      this.onSelectionChange(null);
      return;
    }

    const dirOn = (doc.view.showDirection !== false);
    e.formulaModeBadge?.classList.toggle('hidden', dirOn);

    const sel = this.selected;
    const mask = this.store.runtime.visibleMask;
    const valid = Boolean(
      sel &&
      sel.r >= 0 && sel.r < doc.nodes.length &&
      sel.c >= 0 && sel.c < doc.nodes.length &&
      sel.r !== sel.c &&
      (!mask || mask[sel.r])
    );

    if (!valid) {
      const hadSelected = Boolean(this.selected);
      this.selected = null;
      if (hadSelected) {
        this.store.setRuntime({ editorFocusIndex: -1, editorPairIndex: -1 });
      }
      e.formulaPair.textContent = 'Select a score cell';
      e.formulaPair.title = '';
      e.formulaPair.classList.add('is-empty');
      e.formulaLabel.disabled = true;
      e.formulaSwap.disabled = true;
      e.formulaMirror.disabled = true;
      e.formulaMirror.classList.remove('is-symmetric');
      if (document.activeElement !== e.formulaLabel) e.formulaLabel.value = '';
      this.onSelectionChange(null);
      return;
    }

    const { r, c } = sel;
    const fromLabel = doc.nodes[r].label;
    const toLabel = doc.nodes[c].label;
    const ab = getDirectedEdgeScore(doc, r, c);
    const ba = getDirectedEdgeScore(doc, c, r);
    const edgeLabel = getDirectedEdgeLabel(doc, r, c);
    const isSym = Math.abs(ab - ba) <= 1e-4;
    const isDirected = dirOn && !isSym;
    const arrow = isDirected ? '→' : '—';
    const hasReverseCell = this._cellRefs.has(`${c}:${r}`);

    this._renderPairReadout(e.formulaPair, fromLabel, toLabel, isDirected);
    e.formulaPair.title = `${fromLabel} ${arrow} ${toLabel}`;
    e.formulaPair.classList.remove('is-empty');

    e.formulaLabel.disabled = false;
    e.formulaSwap.disabled = !dirOn || !hasReverseCell;
    e.formulaSwap.title = hasReverseCell
      ? `Jump to reverse direction (${toLabel} → ${fromLabel})`
      : `Reverse row (${toLabel}) is hidden by active filter`;
    e.formulaMirror.disabled = !dirOn;
    e.formulaMirror.classList.toggle('is-symmetric', isSym);

    if (document.activeElement !== e.formulaLabel) {
      e.formulaLabel.value = edgeLabel;
    }
    this.onSelectionChange(this.selected);
  }

  _renderPairReadout(host, fromLabel, toLabel, isDirected) {
    const NS = 'http://www.w3.org/2000/svg';
    const fromEl = document.createElement('span');
    fromEl.className = 'formula-pair-node';
    fromEl.textContent = fromLabel;

    const conn = document.createElement('span');
    conn.className = 'formula-pair-conn';
    conn.setAttribute('aria-hidden', 'true');

    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('width', '20');
    svg.setAttribute('height', '10');
    svg.setAttribute('viewBox', '0 0 20 10');
    const line = document.createElementNS(NS, 'line');
    line.setAttribute('x1', '1');
    line.setAttribute('y1', '5');
    line.setAttribute('x2', isDirected ? '14.5' : '19');
    line.setAttribute('y2', '5');
    line.setAttribute('stroke', 'currentColor');
    line.setAttribute('stroke-width', '1.4');
    line.setAttribute('stroke-linecap', 'round');
    svg.append(line);
    if (isDirected) {
      const head = document.createElementNS(NS, 'polygon');
      head.setAttribute('points', '13.5,2.2 19.2,5 13.5,7.8');
      head.setAttribute('fill', 'currentColor');
      svg.append(head);
    }
    conn.appendChild(svg);

    const toEl = document.createElement('span');
    toEl.className = 'formula-pair-node';
    toEl.textContent = toLabel;

    host.replaceChildren(fromEl, conn, toEl);
  }

  _flashInvalid(inp) {
    inp.classList.add('invalid-flash');
    clearTimeout(inp._flashTimer);
    inp._flashTimer = setTimeout(() => inp.classList.remove('invalid-flash'), 260);
  }

  _scrollCellIntoView(td, { center = false } = {}) {
    const wrap = this.els.tableWrap;
    if (!wrap || !td) return;
    const corner = wrap.querySelector('.matrix-corner');
    const stickyLeft = corner ? corner.offsetWidth : 0;
    const stickyTop = corner ? corner.offsetHeight : 0;

    const wrapRect = wrap.getBoundingClientRect();
    const tdRect = td.getBoundingClientRect();
    const relLeft = tdRect.left - wrapRect.left;
    const relRight = tdRect.right - wrapRect.left;
    const relTop = tdRect.top - wrapRect.top;
    const relBottom = tdRect.bottom - wrapRect.top;

    const visW = Math.max(1, wrap.clientWidth - stickyLeft);
    const visH = Math.max(1, wrap.clientHeight - stickyTop);
    const padX = center ? Math.min(24, visW * 0.15) : 6;
    const padY = center ? Math.min(20, visH * 0.15) : 6;

    if (relLeft < stickyLeft + padX || relRight > wrap.clientWidth - padX) {
      if (center) {
        const targetCenter = stickyLeft + visW * 0.5;
        const cellCenter = (relLeft + relRight) * 0.5;
        wrap.scrollLeft = Math.max(0, wrap.scrollLeft + (cellCenter - targetCenter));
      } else if (relLeft < stickyLeft + padX) {
        wrap.scrollLeft = Math.max(0, wrap.scrollLeft - (stickyLeft + padX - relLeft));
      } else {
        wrap.scrollLeft += relRight - (wrap.clientWidth - padX);
      }
    }

    if (relTop < stickyTop + padY || relBottom > wrap.clientHeight - padY) {
      if (center) {
        const targetCenter = stickyTop + visH * 0.5;
        const cellCenter = (relTop + relBottom) * 0.5;
        wrap.scrollTop = Math.max(0, wrap.scrollTop + (cellCenter - targetCenter));
      } else if (relTop < stickyTop + padY) {
        wrap.scrollTop = Math.max(0, wrap.scrollTop - (stickyTop + padY - relTop));
      } else {
        wrap.scrollTop += relBottom - (wrap.clientHeight - padY);
      }
    }
  }

  _focusScoreCell(r, c, { center = false } = {}) {
    const entry = this._cellRefs.get(`${r}:${c}`);
    if (!entry) return;
    entry.inp.focus({ preventScroll: true });
    this._scrollCellIntoView(entry.td, { center });
  }
}
