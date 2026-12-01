// In-app spreadsheet matrix editor (<=20 items), live-linked to Verlet physics.
// Warm Studio floating dialog with constrained [0, 1] score cells, editable item names,
// inline bottom-row item creation, and symmetric mirroring.

import { APP_CONFIG } from './config.js';
import {
  canUseInlineEditor,
  getEdgeScore,
  setEdgeScore,
  addNode,
  removeNode,
  renameNode,
} from './document.js';

/**
 * Constrain raw spreadsheet score text to valid numeric input in [0, 1] (up to 3 decimals).
 * Returns { text, score, valid, clamped } where:
 *   - text: cleaned string safe to place back into the <input>
 *   - score: numeric score in [0, 1] when commitable, or null for incomplete prefixes like "."
 *   - valid: false if disallowed characters were stripped
 *   - clamped: true if a numeric value > 1 was clamped down to 1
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

  // Collapse extra leading zeros before integer part ("00" -> "0", "05" -> "5")
  if (cleaned.length > 1 && cleaned[0] === '0' && cleaned[1] !== '.') {
    cleaned = cleaned.replace(/^0+/, '') || '0';
  }

  // Allow typing "." or "0." or "1." before the fractional digits arrive
  if (cleaned === '.') {
    return { text: '.', score: null, valid, clamped: false };
  }

  // Limit fractional precision to 3 decimal places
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

function scoreTintBackground(score, isTwilight) {
  if (!score || score <= 0) return '';
  const alpha = isTwilight
    ? (0.12 + score * 0.44).toFixed(3)
    : (0.08 + score * 0.36).toFixed(3);
  return `rgba(224, 122, 56, ${alpha})`;
}

export class ScoreEditor {
  constructor(callbacks) {
    this.cb = callbacks;
    this.openState = false;
    this.hasCustomPos = false;
    this._addInputEl = null;
    this._firstNameInputEl = null;

    this.els = {
      dialog: document.getElementById('editor-dialog'),
      header: document.getElementById('editor-header'),
      countBadge: document.getElementById('editor-count-badge'),
      closeBtn: document.getElementById('editor-close'),
      promptRow: document.getElementById('editor-prompt-row'),
      promptInput: document.getElementById('editor-prompt-input'),
      matrixBody: document.getElementById('editor-matrix-body'),
      matrixContainer: document.getElementById('editor-matrix-container'),
      overcapBody: document.getElementById('editor-overcap-body'),
      overcapText: document.getElementById('editor-overcap-text'),
      overcapExportBtn: document.getElementById('editor-overcap-export'),
      overcapTemplateBtn: document.getElementById('editor-overcap-template'),
      overcapNewBtn: document.getElementById('editor-overcap-new'),
      summary: document.getElementById('editor-summary'),
      undoBtn: document.getElementById('editor-undo'),
      fitBtn: document.getElementById('editor-fit'),
      doneBtn: document.getElementById('editor-done'),
    };

    this._bindEvents();
    this._bindDrag();
  }

  isOpen() {
    return this.openState;
  }

  open() {
    const doc = this.cb.getDoc();
    if (!doc) return;
    this.openState = true;
    this.els.dialog.classList.remove('hidden');
    this.render();
    this._clampToViewport();
    this.cb.onOpenChange?.(true);
  }

  close() {
    if (!this.openState) return;
    this.openState = false;
    this.els.dialog.classList.add('hidden');
    this.cb.onFocusChange?.(-1, -1);
    this.cb.onOpenChange?.(false);
  }

  toggle() {
    if (this.openState) this.close();
    else this.open();
  }

  focusFirstItem() {
    if (this.openState && this._firstNameInputEl) {
      this._firstNameInputEl.focus();
      this._firstNameInputEl.select();
    }
  }

  focusAddInput() {
    if (this.openState && this._addInputEl) {
      this._addInputEl.focus();
      this._addInputEl.scrollIntoView?.({ block: 'nearest' });
    }
  }

  refresh() {
    if (!this.openState) return;
    const doc = this.cb.getDoc();
    if (!doc) {
      this.close();
      return;
    }
    this.render();
  }

  _bindEvents() {
    const e = this.els;
    e.closeBtn.addEventListener('click', () => this.close());
    e.doneBtn.addEventListener('click', () => this.close());
    e.undoBtn.addEventListener('click', () => this.cb.onUndo?.());
    e.fitBtn.addEventListener('click', () => this.cb.onFit?.());
    e.overcapExportBtn.addEventListener('click', () => this.cb.onExportCsv?.());
    e.overcapTemplateBtn.addEventListener('click', () => this.cb.onDownloadTemplate?.());
    e.overcapNewBtn.addEventListener('click', () => this.cb.onNewNetwork?.());

    e.promptInput.addEventListener('input', () => {
      const doc = this.cb.getDoc();
      if (!doc) return;
      doc.title = e.promptInput.value.trim();
      this.cb.onMutateMeta?.('prompt');
    });

    window.addEventListener('resize', () => {
      if (this.openState) this._clampToViewport();
    });
  }

  _bindDrag() {
    const header = this.els.header;
    const dialog = this.els.dialog;
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    header.addEventListener('pointerdown', ev => {
      if (ev.target.closest('button')) return;
      dragging = true;
      const rect = dialog.getBoundingClientRect();
      startX = ev.clientX;
      startY = ev.clientY;
      origLeft = rect.left;
      origTop = rect.top;
      this.hasCustomPos = true;
      dialog.style.right = 'auto';
      dialog.style.left = `${origLeft}px`;
      dialog.style.top = `${origTop}px`;
      header.classList.add('dragging');
      header.setPointerCapture(ev.pointerId);
    });

    header.addEventListener('pointermove', ev => {
      if (!dragging) return;
      const nextLeft = origLeft + (ev.clientX - startX);
      const nextTop = origTop + (ev.clientY - startY);
      const rect = dialog.getBoundingClientRect();
      const clampedLeft = Math.max(8, Math.min(window.innerWidth - rect.width - 8, nextLeft));
      const clampedTop = Math.max(42, Math.min(window.innerHeight - rect.height - 44, nextTop));
      dialog.style.left = `${clampedLeft}px`;
      dialog.style.top = `${clampedTop}px`;
    });

    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      header.classList.remove('dragging');
    };
    header.addEventListener('pointerup', endDrag);
    header.addEventListener('pointercancel', endDrag);
  }

  _clampToViewport() {
    if (!this.hasCustomPos) return;
    const dialog = this.els.dialog;
    const rect = dialog.getBoundingClientRect();
    const clampedLeft = Math.max(8, Math.min(window.innerWidth - rect.width - 8, rect.left));
    const clampedTop = Math.max(42, Math.min(window.innerHeight - rect.height - 44, rect.top));
    dialog.style.left = `${clampedLeft}px`;
    dialog.style.top = `${clampedTop}px`;
  }

  render() {
    const doc = this.cb.getDoc();
    if (!doc) return;
    const e = this.els;
    const n = doc.nodes.length;
    const maxItems = APP_CONFIG.maxInlineEditorItems;
    const editable = canUseInlineEditor(doc);

    e.countBadge.textContent = `${n} / ${maxItems}`;
    e.countBadge.classList.toggle('over-cap', !editable);

    if (!editable) {
      e.promptRow.classList.add('hidden');
      e.matrixBody.classList.add('hidden');
      e.overcapBody.classList.remove('hidden');
      e.overcapText.textContent =
        `This network has ${n} items. The built-in matrix editor supports up to ${maxItems} items. ` +
        `Export as CSV to edit in a spreadsheet, or start a new small network right here.`;
      this._addInputEl = null;
      this._syncSummary();
      return;
    }

    e.overcapBody.classList.add('hidden');
    e.promptRow.classList.remove('hidden');
    e.matrixBody.classList.remove('hidden');

    if (document.activeElement !== e.promptInput) {
      e.promptInput.value = doc.title || '';
    }

    this._renderSpreadsheet();
    this._syncSummary();
  }

  setUndoEnabled(canUndo) {
    if (this.els.undoBtn) this.els.undoBtn.disabled = !canUndo;
  }

  _syncSummary() {
    const doc = this.cb.getDoc();
    if (!doc) return;
    let activeLinks = 0;
    for (const edge of doc.edges) {
      if (edge.score > 0) activeLinks++;
    }
    const n = doc.nodes.length;
    this.els.summary.textContent =
      `${n} ${n === 1 ? 'item' : 'items'} · ${activeLinks} ${activeLinks === 1 ? 'link' : 'links'}`;
    if (this.cb.canUndo) {
      this.setUndoEnabled(Boolean(this.cb.canUndo()));
    }
  }

  _renderSpreadsheet() {
    const doc = this.cb.getDoc();
    const container = this.els.matrixContainer;
    const n = doc.nodes.length;
    const maxItems = APP_CONFIG.maxInlineEditorItems;
    const canDelete = n > 2;
    const isTwilight = Boolean(doc.view.twilight);

    const prevScrollLeft = container.scrollLeft;
    const prevScrollTop = container.scrollTop;

    container.innerHTML = '';
    this._addInputEl = null;
    this._firstNameInputEl = null;

    const table = document.createElement('table');
    table.className = 'editor-matrix-table';

    // Header row (Column headers mirroring item names)
    const thead = document.createElement('thead');
    const htr = document.createElement('tr');
    const corner = document.createElement('th');
    corner.className = 'matrix-corner';
    corner.textContent = 'Item';
    htr.appendChild(corner);

    const colHeaderLabels = [];
    for (let j = 0; j < n; j++) {
      const th = document.createElement('th');
      th.className = 'matrix-col-hdr';
      th.title = doc.nodes[j].label;
      const inner = document.createElement('div');
      inner.className = 'matrix-col-label';
      inner.textContent = doc.nodes[j].label;
      th.appendChild(inner);
      htr.appendChild(th);
      colHeaderLabels.push({ th, inner });
    }
    thead.appendChild(htr);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    const nameInputs = [];
    const cellMap = new Map(); // "i:j" -> { inp, td }

    const focusCell = (r, c) => {
      if (c === -1) {
        if (r >= 0 && r < nameInputs.length) nameInputs[r].focus();
        else if (r === nameInputs.length && this._addInputEl) this._addInputEl.focus();
        return;
      }
      const entry = cellMap.get(`${r}:${c}`);
      if (entry) entry.inp.focus();
    };

    for (let i = 0; i < n; i++) {
      const node = doc.nodes[i];
      const tr = document.createElement('tr');

      // Column A: editable item name cell + color dot + hover delete button
      const rowTh = document.createElement('th');
      rowTh.className = 'matrix-row-hdr';

      const rowInner = document.createElement('div');
      rowInner.className = 'matrix-row-inner';

      const dot = document.createElement('span');
      dot.className = 'swatch-dot';
      dot.style.background = node.customColor || node.autoColor;
      dot.dataset.nodeDot = String(i);

      const nameInput = document.createElement('input');
      nameInput.className = 'matrix-name-input';
      nameInput.type = 'text';
      nameInput.maxLength = 64;
      nameInput.value = node.label;
      nameInput.setAttribute('aria-label', `Item ${i + 1} name`);
      nameInputs.push(nameInput);
      if (i === 0) this._firstNameInputEl = nameInput;

      nameInput.addEventListener('input', () => {
        if (renameNode(doc, i, nameInput.value)) {
          colHeaderLabels[i].inner.textContent = doc.nodes[i].label;
          colHeaderLabels[i].th.title = doc.nodes[i].label;
          this.cb.onMutateMeta?.(`rename:${i}`);
        }
      });

      nameInput.addEventListener('blur', () => {
        if (!nameInput.value.trim()) {
          nameInput.value = doc.nodes[i].label;
        }
      });

      nameInput.addEventListener('focus', () => {
        nameInput.select();
        this.cb.onFocusChange?.(i, -1);
      });

      nameInput.addEventListener('keydown', ev => {
        if (ev.key === 'Enter' || ev.key === 'ArrowDown') {
          ev.preventDefault();
          focusCell(i + 1, -1);
        } else if (ev.key === 'ArrowUp' && i > 0) {
          ev.preventDefault();
          focusCell(i - 1, -1);
        } else if (ev.key === 'ArrowRight' && nameInput.selectionStart === nameInput.value.length) {
          ev.preventDefault();
          const firstCol = i === 0 ? 1 : 0;
          focusCell(i, firstCol);
        }
      });

      rowInner.appendChild(dot);
      rowInner.appendChild(nameInput);

      if (canDelete) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'matrix-del-btn';
        delBtn.textContent = '×';
        delBtn.title = `Remove "${node.label}"`;
        delBtn.addEventListener('click', ev => {
          ev.stopPropagation();
          this.cb.onBeforeMutateStructure?.();
          removeNode(doc, i);
          this.cb.onMutateStructure?.();
          this.render();
          this.cb.onFocusChange?.(-1, -1);
        });
        rowInner.appendChild(delBtn);
      }

      rowTh.appendChild(rowInner);
      rowTh.addEventListener('mouseenter', () => this.cb.onFocusChange?.(i, -1));
      rowTh.addEventListener('mouseleave', () => this.cb.onFocusChange?.(-1, -1));
      tr.appendChild(rowTh);

      // Score cells (all off-diagonal cells editable, symmetrically mirrored live)
      for (let j = 0; j < n; j++) {
        const td = document.createElement('td');
        if (i === j) {
          td.className = 'matrix-cell matrix-diag';
          td.textContent = '—';
        } else {
          const score = getEdgeScore(doc, i, j);
          const isLower = i > j;
          td.className = 'matrix-cell' + (isLower ? ' matrix-lower' : '');
          td.style.background = scoreTintBackground(score, isTwilight);

          const inp = document.createElement('input');
          inp.className = 'matrix-input';
          inp.type = 'text';
          inp.inputMode = 'decimal';
          inp.placeholder = '·';
          inp.maxLength = 6;
          inp.value = formatMatrixScore(score);
          inp.setAttribute('aria-label', `${doc.nodes[i].label} to ${doc.nodes[j].label} score (0 to 1)`);
          cellMap.set(`${i}:${j}`, { inp, td });

          const flashInvalid = () => {
            inp.classList.add('invalid-flash');
            clearTimeout(inp._flashTimer);
            inp._flashTimer = setTimeout(() => inp.classList.remove('invalid-flash'), 260);
          };

          const applyScoreToPair = (nextScore, formatSelf) => {
            const clamped = setEdgeScore(doc, i, j, nextScore);
            this.cb.onMutateScore?.(i, j, clamped);
            const bg = scoreTintBackground(clamped, Boolean(doc.view.twilight));
            td.style.background = bg;
            if (formatSelf) inp.value = formatMatrixScore(clamped);

            const twin = cellMap.get(`${j}:${i}`);
            if (twin) {
              twin.td.style.background = bg;
              if (document.activeElement !== twin.inp) {
                twin.inp.value = formatMatrixScore(clamped);
              }
            }
            this._syncMatrixDots();
            this._syncSummary();
          };

          // Strictly constrain typed keys to digits, one decimal point, and navigation/editing keys
          inp.addEventListener('keydown', ev => {
            if (ev.metaKey || ev.ctrlKey || ev.altKey) return;

            // Spreadsheet arrow & Enter navigation
            if (ev.key === 'ArrowRight') {
              ev.preventDefault();
              let nextC = j + 1;
              if (nextC === i) nextC++;
              if (nextC < n) focusCell(i, nextC);
              return;
            }
            if (ev.key === 'ArrowLeft') {
              ev.preventDefault();
              let prevC = j - 1;
              if (prevC === i) prevC--;
              if (prevC >= 0) focusCell(i, prevC);
              else focusCell(i, -1);
              return;
            }
            if (ev.key === 'ArrowDown' || (ev.key === 'Enter' && !ev.shiftKey)) {
              ev.preventDefault();
              let nextR = i + 1;
              if (nextR === j) nextR++;
              if (nextR < n) focusCell(nextR, j);
              else if (this._addInputEl) this._addInputEl.focus();
              return;
            }
            if (ev.key === 'ArrowUp' || (ev.key === 'Enter' && ev.shiftKey)) {
              ev.preventDefault();
              let prevR = i - 1;
              if (prevR === j) prevR--;
              if (prevR >= 0) focusCell(prevR, j);
              return;
            }

            if (ev.key.length === 1) {
              const isDigit = ev.key >= '0' && ev.key <= '9';
              const isDot = ev.key === '.';
              if (!isDigit && !isDot) {
                ev.preventDefault();
                flashInvalid();
                return;
              }
              if (isDot && inp.value.includes('.') && inp.selectionStart === inp.selectionEnd) {
                ev.preventDefault();
                flashInvalid();
              }
            }
          });

          inp.addEventListener('input', () => {
            const res = sanitizeMatrixScoreInput(inp.value);
            if (inp.value !== res.text) {
              inp.value = res.text;
            }
            if (!res.valid || res.clamped) {
              flashInvalid();
            }
            if (res.score !== null) {
              applyScoreToPair(res.score, false);
            }
          });

          inp.addEventListener('blur', () => {
            const res = sanitizeMatrixScoreInput(inp.value);
            applyScoreToPair(res.score ?? 0, true);
          });

          inp.addEventListener('focus', () => {
            inp.select();
            this.cb.onFocusChange?.(i, j);
          });

          td.addEventListener('mouseenter', () => this.cb.onFocusChange?.(i, j));
          td.addEventListener('mouseleave', () => this.cb.onFocusChange?.(-1, -1));
          td.appendChild(inp);
        }
        tr.appendChild(td);
      }

      tbody.appendChild(tr);
    }

    // Bottom inline "+ Add item…" spreadsheet row (hidden once at 20 items)
    const addTr = document.createElement('tr');
    const addTh = document.createElement('th');
    addTh.className = 'matrix-add-hdr';

    if (n < maxItems) {
      const addWrap = document.createElement('div');
      addWrap.className = 'matrix-row-inner';

      const addInput = document.createElement('input');
      addInput.className = 'matrix-add-input';
      addInput.type = 'text';
      addInput.maxLength = 64;
      addInput.placeholder = '+ Add item…';
      addInput.setAttribute('aria-label', 'Add new item');
      this._addInputEl = addInput;

      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'pill-btn matrix-add-btn';
      addBtn.textContent = '+';
      addBtn.title = 'Add item';

      const commitAdd = () => {
        const label = addInput.value.trim();
        if (!label) return;
        if (doc.nodes.length >= maxItems) return;
        this.cb.onBeforeMutateStructure?.();
        const pos = this.cb.getSpawnPosition?.(doc.nodes.length) || null;
        addNode(doc, label, pos);
        this.cb.onMutateStructure?.();
        this.render();
        this.focusAddInput();
      };

      addBtn.addEventListener('click', commitAdd);
      addInput.addEventListener('keydown', ev => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          commitAdd();
        } else if (ev.key === 'ArrowUp' && nameInputs.length > 0) {
          ev.preventDefault();
          nameInputs[nameInputs.length - 1].focus();
        }
      });

      addWrap.appendChild(addInput);
      addWrap.appendChild(addBtn);
      addTh.appendChild(addWrap);

      const blankTd = document.createElement('td');
      blankTd.className = 'matrix-add-blank';
      blankTd.colSpan = n;
      blankTd.textContent = 'Type a name and press Enter to add a row & column';
      addTr.appendChild(addTh);
      addTr.appendChild(blankTd);
    } else {
      const capTd = document.createElement('td');
      capTd.className = 'matrix-add-blank';
      capTd.colSpan = n + 1;
      capTd.textContent = `Maximum of ${maxItems} items reached`;
      addTr.appendChild(capTd);
    }

    tbody.appendChild(addTr);
    table.appendChild(tbody);
    container.appendChild(table);

    container.scrollLeft = prevScrollLeft;
    container.scrollTop = prevScrollTop;
  }

  _syncMatrixDots() {
    const doc = this.cb.getDoc();
    if (!doc) return;
    const dots = this.els.matrixContainer.querySelectorAll('[data-node-dot]');
    for (const dot of dots) {
      const idx = Number(dot.dataset.nodeDot);
      const node = doc.nodes[idx];
      if (node) dot.style.background = node.customColor || node.autoColor;
    }
  }
}
