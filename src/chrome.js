// Top/bottom chrome, dual-handle Link Strength scrubber, inline node popover,
// confirm dialog, whisper line, file/export/drop/paste actions, and keyboard shortcuts.

import { APP_CONFIG, NODE_COLOR_SWATCHES } from './config.js';
import {
  createDocumentFromMatrixText,
  createBlankDocument,
  deserializeDocument,
} from './document.js';
import {
  supportsInPlaceSaving,
  openLocalFile,
  saveProjectFile,
  clearActiveHandle,
  downloadBlob,
  suggestProjectFilename,
} from './file-io.js';
import {
  exportSvg,
  exportPng,
  exportCsv,
  exportBlankTemplateCsv,
} from './exporter.js';
import {
  STARTER_DATASET_NAME,
  STARTER_DATASET_CSV,
  SAMPLE_DATASET_NAME,
  SAMPLE_DATASET_CSV,
} from './sample-data.js';

function isEditableElement(el) {
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (el.type || 'text').toLowerCase();
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color'].includes(type);
  }
  return false;
}

function isInteractiveControl(el) {
  if (!el || el === document.body) return false;
  const tag = el.tagName;
  if (tag === 'BUTTON' || tag === 'A' || tag === 'SELECT' || tag === 'INPUT') return true;
  const role = el.getAttribute?.('role');
  return role === 'button' || role === 'slider' || role === 'checkbox';
}

export class ChromeController {
  constructor(store, renderer, canvasCtrl, inspector) {
    this.store = store;
    this.renderer = renderer;
    this.canvasCtrl = canvasCtrl;
    this.inspector = inspector;

    this._whisperTimer = null;
    this._whisperKey = null;
    this._pendingConfirmAction = null;
    this._confirmPrevFocus = null;
    this._popoverPrevFocus = null;
    this._scrub = null; // null | { mode: 'low'|'high'|'band', startVal, startLo, startHi }
    this._dragDepth = 0;

    this.els = {
      topBar: document.querySelector('.top-bar'),
      inspectorEl: document.getElementById('inspector'),
      dirtyDot: document.getElementById('dirty-dot'),
      infoText: document.getElementById('info-text'),
      symmetrySelect: document.getElementById('symmetry-select'),
      btnNew: document.getElementById('btn-new'),
      btnOpen: document.getElementById('btn-open'),
      btnTable: document.getElementById('btn-table'),
      btnSave: document.getElementById('btn-save'),
      btnExport: document.getElementById('btn-export'),
      exportMenu: document.getElementById('export-menu'),
      expSvg: document.getElementById('exp-svg'),
      expPng: document.getElementById('exp-png'),
      expPdf: document.getElementById('exp-pdf'),
      expCsv: document.getElementById('exp-csv'),
      expTemplate: document.getElementById('exp-template'),
      expSaveCopy: document.getElementById('exp-save-copy'),
      btnInspector: document.getElementById('btn-inspector'),
      btnControls: document.getElementById('btn-controls'),
      btnHelp: document.getElementById('btn-help'),
      helpOverlay: document.getElementById('help-overlay'),
      bottomBar: document.getElementById('bottom-bar'),
      chkNodes: document.getElementById('chk-nodes'),
      chkEdges: document.getElementById('chk-edges'),
      chkLabels: document.getElementById('chk-labels'),
      chkPinnedOnly: document.getElementById('chk-pinned-only'),
      lblPinnedOnly: document.getElementById('lbl-pinned-only'),
      scrubberLowVal: document.getElementById('scrubber-low-val'),
      scrubberHighVal: document.getElementById('scrubber-high-val'),
      scrubberTrack: document.getElementById('scrubber-track'),
      scrubberBand: document.getElementById('scrubber-band'),
      scrubberLowHandle: document.getElementById('scrubber-low-handle'),
      scrubberHighHandle: document.getElementById('scrubber-high-handle'),
      btnFit: document.getElementById('btn-fit'),
      whisperLine: document.getElementById('whisper-line'),
      whisperText: document.getElementById('whisper-text'),
      whisperDismiss: document.getElementById('whisper-dismiss'),
      welcomeOverlay: document.getElementById('welcome-overlay'),
      welcomeTitle: document.getElementById('welcome-title'),
      btnLoadStarter: document.getElementById('btn-load-starter'),
      btnWelcomeNew: document.getElementById('btn-welcome-new'),
      btnLoadSample: document.getElementById('btn-load-sample'),
      btnWelcomeOpen: document.getElementById('btn-welcome-open'),
      btnWelcomeTemplate: document.getElementById('btn-welcome-template'),
      nodePopover: document.getElementById('node-popover'),
      popoverName: document.getElementById('popover-name'),
      popoverSwatches: document.getElementById('popover-swatches'),
      popoverLock: document.getElementById('popover-lock'),
      popoverClose: document.getElementById('popover-close'),
      confirmOverlay: document.getElementById('confirm-overlay'),
      confirmTitle: document.getElementById('confirm-title'),
      confirmMessage: document.getElementById('confirm-message'),
      confirmCancel: document.getElementById('confirm-cancel'),
      confirmOk: document.getElementById('confirm-ok'),
      dropOverlay: document.getElementById('drop-overlay'),
    };

    this.els.welcomeTitle.textContent = APP_CONFIG.name;
    this.els.btnSave.textContent = supportsInPlaceSaving ? 'Save' : 'Save Copy';
    this.els.popoverName.maxLength = 64;

    this._initPopoverSwatches();
    this._bindToolbar();
    this._bindScrubber();
    this._bindPopover();
    this._bindConfirmDialog();
    this._bindFileDropAndPaste();
    this._bindKeyboard();

    this._unsubscribe = this.store.subscribe(ev => this._onStoreEvent(ev));
    this._syncUIChrome();
  }

  getViewportInsets() {
    const e = this.els;
    const top = e.topBar ? Math.ceil(e.topBar.getBoundingClientRect().height) : 36;
    let left = 0;
    if (this.store.ui.sidebarOpen && e.inspectorEl) {
      left = Math.ceil(e.inspectorEl.getBoundingClientRect().width) || 236;
    }
    let bottom = 0;
    if (this.store.ui.controlsVisible && e.bottomBar) {
      bottom += Math.ceil(e.bottomBar.getBoundingClientRect().height) || 38;
    }
    if (this.store.ui.helpOpen && e.helpOverlay && !e.helpOverlay.classList.contains('hidden')) {
      bottom += Math.ceil(e.helpOverlay.getBoundingClientRect().height);
    }
    return { top, right: 0, bottom, left };
  }

  _fitForWarmStart(doc, physics) {
    return this.renderer.computeFitView(doc, physics, {
      insets: this.getViewportInsets(),
      visibleMask: null,
    });
  }

  _onStoreEvent(ev) {
    const { type } = ev;
    if (type === 'camera') return;

    if (type === 'runtime') {
      this._updateTopInfoText();
      if (this.store.runtime.popoverNodeIndex === -1 && !this.els.nodePopover.classList.contains('hidden')) {
        this.closePopover();
      }
      return;
    }

    if (type === 'ui') {
      this._syncUIChrome();
      return;
    }

    if (type === 'load') {
      this.els.welcomeOverlay.classList.add('hidden');
      this.hideWhisper();
      this.els.btnTable.disabled = false;
      this.els.btnSave.disabled = false;
      this.els.btnExport.disabled = false;
      this.closePopover();
    }

    if (type === 'structure' && this.store.runtime.popoverNodeIndex === -1) {
      this.closePopover();
    }

    this._syncDocChrome();
    this._syncPopoverState();
  }

  _syncUIChrome() {
    const { sidebarOpen, scoresOpen, controlsVisible, helpOpen } = this.store.ui;
    const e = this.els;
    e.btnInspector.classList.toggle('active', sidebarOpen);
    e.btnTable.classList.toggle('active', sidebarOpen && scoresOpen);
    e.bottomBar.classList.toggle('collapsed', !controlsVisible);
    e.helpOverlay.classList.toggle('bar-hidden', !controlsVisible);
    e.btnControls.classList.toggle('active', controlsVisible);
    e.helpOverlay.classList.toggle('hidden', !helpOpen);
    e.btnHelp.classList.toggle('active', helpOpen);
  }

  _updateTopInfoText() {
    const doc = this.store.doc;
    if (!doc) return;
    const hoverIdx = this.store.runtime.hoveredIndex;
    if (hoverIdx >= 0 && hoverIdx < doc.nodes.length) {
      const node = doc.nodes[hoverIdx];
      const links = node.degree || 0;
      const pinVerb = node.locked ? 'unpin' : 'pin';
      this.els.infoText.textContent =
        `${node.label}  —  ${links} ${links === 1 ? 'link' : 'links'}  ·  Double-click to ${pinVerb}  ·  Right-click to style`;
      return;
    }
    const titlePart = doc.title ? `  —  ${doc.title}` : '';
    this.els.infoText.textContent = `${this.store.fileName}  —  ${doc.nodes.length} items${titlePart}`;
  }

  _syncDocChrome() {
    const doc = this.store.doc;
    if (!doc) return;
    const e = this.els;
    const v = doc.view;

    e.dirtyDot.classList.toggle('hidden', !this.store.dirty);
    this._updateTopInfoText();

    const canSwitchSym = Boolean(doc.isAsymmetric && doc.rawMatrix);
    e.symmetrySelect.classList.toggle('hidden', !canSwitchSym);
    if (canSwitchSym) e.symmetrySelect.value = doc.symmetryMode || 'average';

    e.chkNodes.checked = v.showNodes;
    e.chkEdges.checked = v.showEdges;
    e.chkLabels.checked = v.showLabels;

    const hasPinned = this.store.model.pinned.length > 0;
    e.chkPinnedOnly.disabled = !hasPinned;
    e.chkPinnedOnly.checked = Boolean(v.pinnedOnly);
    e.lblPinnedOnly.classList.toggle('disabled', !hasPinned);
    e.lblPinnedOnly.title = hasPinned
      ? 'Hide unpinned items on the map (I)'
      : 'Pin at least one item to show pinned only (I)';

    document.body.classList.toggle('twilight', v.twilight);
    this._syncScrubberUI();
  }

  _syncScrubberUI() {
    const doc = this.store.doc;
    if (!doc) return;
    const e = this.els;
    const lo = doc.view.edgeLower;
    const hi = doc.view.edgeUpper;
    e.scrubberLowVal.textContent = lo.toFixed(2);
    e.scrubberHighVal.textContent = hi.toFixed(2);
    e.scrubberLowHandle.style.left = `${lo * 100}%`;
    e.scrubberHighHandle.style.left = `${hi * 100}%`;
    e.scrubberLowHandle.setAttribute('aria-valuenow', lo.toFixed(2));
    e.scrubberHighHandle.setAttribute('aria-valuenow', hi.toFixed(2));
    e.scrubberBand.style.left = `${lo * 100}%`;
    e.scrubberBand.style.width = `${Math.max(0, (hi - lo) * 100)}%`;
  }

  // --- Whisper Line ---
  showWhisper(msg, { isError = false, key = null, persist = false, ms = null } = {}) {
    this._whisperKey = key;
    this.els.whisperText.textContent = msg;
    this.els.whisperLine.classList.toggle('is-error', Boolean(isError));
    this.els.whisperLine.classList.remove('hidden');
    clearTimeout(this._whisperTimer);
    if (!persist) {
      const duration = ms ?? (isError ? 5200 : 2800);
      this._whisperTimer = setTimeout(() => this.hideWhisper(), duration);
    }
  }

  hideWhisper(onlyKey = null) {
    if (onlyKey && this._whisperKey !== onlyKey) return;
    clearTimeout(this._whisperTimer);
    this._whisperKey = null;
    this.els.whisperLine.classList.add('hidden');
  }

  dismissPopups() {
    this.closePopover();
    this.els.exportMenu.classList.add('hidden');
  }

  // --- Confirm Dialog (focus-managed) ---
  openConfirmDialog({ title, message, okLabel = 'Continue', onConfirm }) {
    this._confirmPrevFocus = document.activeElement;
    this.els.confirmTitle.textContent = title;
    this.els.confirmMessage.textContent = message;
    this.els.confirmOk.textContent = okLabel;
    this._pendingConfirmAction = onConfirm;
    this.els.confirmOverlay.classList.remove('hidden');
    this.els.confirmOk.focus();
  }

  closeConfirmDialog() {
    this._pendingConfirmAction = null;
    this.els.confirmOverlay.classList.add('hidden');
    if (this._confirmPrevFocus && typeof this._confirmPrevFocus.focus === 'function') {
      this._confirmPrevFocus.focus();
    }
    this._confirmPrevFocus = null;
  }

  _bindConfirmDialog() {
    const e = this.els;
    e.confirmCancel.addEventListener('click', () => this.closeConfirmDialog());
    e.confirmOverlay.addEventListener('click', ev => {
      if (ev.target === e.confirmOverlay) this.closeConfirmDialog();
    });
    e.confirmOk.addEventListener('click', () => {
      const action = this._pendingConfirmAction;
      this.closeConfirmDialog();
      action?.();
    });
    e.confirmOverlay.addEventListener('keydown', ev => {
      if (ev.key === 'Tab') {
        ev.preventDefault();
        if (document.activeElement === e.confirmOk) e.confirmCancel.focus();
        else e.confirmOk.focus();
      }
    });
  }

  // --- Inline Node Popover (built once, updated in place) ---
  _initPopoverSwatches() {
    const container = this.els.popoverSwatches;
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

  _syncPopoverState() {
    const idx = this.store.runtime.popoverNodeIndex;
    const doc = this.store.doc;
    if (!doc || idx < 0 || idx >= doc.nodes.length) return;
    const node = doc.nodes[idx];
    if (document.activeElement !== this.els.popoverName) {
      this.els.popoverName.value = node.label;
    }
    this.els.popoverLock.textContent = node.locked ? 'Unpin Item' : 'Pin Item';
    for (const btn of this.els.popoverSwatches.children) {
      if (btn.classList.contains('swatch-btn')) {
        btn.classList.toggle('selected', node.customColor === btn.dataset.color);
      }
    }
  }

  openPopover(idx, sx, sy) {
    const doc = this.store.doc;
    if (!doc || idx < 0 || idx >= doc.nodes.length) return;
    if (this.store.runtime.popoverNodeIndex === -1) {
      this._popoverPrevFocus = document.activeElement;
    }
    this.store.setRuntime({ popoverNodeIndex: idx });
    this._syncPopoverState();

    const pop = this.els.nodePopover;
    pop.classList.remove('hidden');
    const popW = 224;
    const popH = 165;
    const left = Math.max(10, Math.min(window.innerWidth - popW - 10, sx + 14));
    const top = Math.max(44, Math.min(window.innerHeight - popH - 48, sy - 20));
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    this.els.popoverName.focus();
    this.els.popoverName.select();
  }

  closePopover() {
    const wasOpen = !this.els.nodePopover.classList.contains('hidden');
    if (this.store.runtime.popoverNodeIndex !== -1) {
      this.store.setRuntime({ popoverNodeIndex: -1 });
    }
    this.els.nodePopover.classList.add('hidden');
    if (wasOpen && this._popoverPrevFocus && typeof this._popoverPrevFocus.focus === 'function') {
      this._popoverPrevFocus.focus();
    }
    this._popoverPrevFocus = null;
  }

  _bindPopover() {
    const e = this.els;
    e.popoverSwatches.addEventListener('click', ev => {
      const btn = ev.target.closest('button[data-color]');
      const idx = this.store.runtime.popoverNodeIndex;
      if (!btn || idx < 0) return;
      this.store.setItemColor(idx, btn.dataset.color || null);
      this._syncPopoverState();
    });

    e.popoverName.addEventListener('input', () => {
      const idx = this.store.runtime.popoverNodeIndex;
      if (idx < 0) return;
      const val = e.popoverName.value.trim();
      if (val) {
        this.store.renameItem(idx, val, { commit: true, coalesceKey: `popname:${idx}` });
      }
    });

    e.popoverName.addEventListener('keydown', ev => {
      if (ev.key === 'Enter' || ev.key === 'Escape') {
        ev.preventDefault();
        this.closePopover();
      }
    });

    e.popoverLock.addEventListener('click', () => {
      const idx = this.store.runtime.popoverNodeIndex;
      if (idx < 0) return;
      this.store.setItemPinned(idx);
      this._syncPopoverState();
    });

    e.popoverClose.addEventListener('click', () => this.closePopover());
  }

  // --- Dual-Handle Link Strength Scrubber (pointer + keyboard accessible) ---
  _bindScrubber() {
    const e = this.els;
    const track = e.scrubberTrack;

    const clientXToUnit = clientX => {
      const rect = track.getBoundingClientRect();
      return Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    };

    const endScrub = commitDirty => {
      if (!this._scrub) return;
      this._scrub = null;
      e.scrubberLowHandle.classList.remove('dragging');
      e.scrubberHighHandle.classList.remove('dragging');
      if (commitDirty && this.store.doc) {
        this.store.setEdgeRange(
          this.store.doc.view.edgeLower,
          this.store.doc.view.edgeUpper,
          { markDirty: true }
        );
      }
    };

    e.scrubberLowHandle.addEventListener('pointerdown', ev => {
      if (!this.store.doc) return;
      ev.stopPropagation();
      this._scrub = { mode: 'low' };
      e.scrubberLowHandle.classList.add('dragging');
      track.setPointerCapture?.(ev.pointerId);
    });

    e.scrubberHighHandle.addEventListener('pointerdown', ev => {
      if (!this.store.doc) return;
      ev.stopPropagation();
      this._scrub = { mode: 'high' };
      e.scrubberHighHandle.classList.add('dragging');
      track.setPointerCapture?.(ev.pointerId);
    });

    e.scrubberBand.addEventListener('pointerdown', ev => {
      const doc = this.store.doc;
      if (!doc) return;
      ev.stopPropagation();
      this._scrub = {
        mode: 'band',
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
      this._scrub = { mode };
      if (mode === 'low') {
        this.store.setEdgeRange(Math.min(u, doc.view.edgeUpper - 0.02), doc.view.edgeUpper);
      } else {
        this.store.setEdgeRange(doc.view.edgeLower, Math.max(u, doc.view.edgeLower + 0.02));
      }
      track.setPointerCapture?.(ev.pointerId);
    });

    track.addEventListener('pointermove', ev => {
      const doc = this.store.doc;
      if (!doc || !this._scrub) return;
      const u = clientXToUnit(ev.clientX);
      if (this._scrub.mode === 'low') {
        this.store.setEdgeRange(Math.max(0, Math.min(u, doc.view.edgeUpper - 0.02)), doc.view.edgeUpper);
      } else if (this._scrub.mode === 'high') {
        this.store.setEdgeRange(doc.view.edgeLower, Math.min(1, Math.max(u, doc.view.edgeLower + 0.02)));
      } else if (this._scrub.mode === 'band') {
        const span = this._scrub.startHi - this._scrub.startLo;
        const delta = u - this._scrub.startVal;
        const nextLo = Math.max(0, Math.min(1 - span, this._scrub.startLo + delta));
        this.store.setEdgeRange(nextLo, nextLo + span);
      }
    });

    track.addEventListener('pointerup', () => endScrub(true));
    track.addEventListener('pointercancel', () => endScrub(false));
    track.addEventListener('lostpointercapture', () => endScrub(false));

    // Accessible keyboard nudging for both slider handles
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
    bindHandleKeys(e.scrubberLowHandle, 'low');
    bindHandleKeys(e.scrubberHighHandle, 'high');
  }

  // --- File, Sample & Export Actions ---
  async handleOpenFile() {
    let picked;
    try {
      picked = await openLocalFile();
    } catch (err) {
      this.showWhisper(`Could not read file: ${err.message}`, { isError: true });
      return;
    }
    if (!picked) return;
    try {
      if (picked.isProject) {
        const loaded = deserializeDocument(picked.text, picked.name);
        this.store.loadDocument(loaded, picked.name, { warmStart: false, isDirty: false });
        this.showWhisper(`Opened ${picked.name}`);
      } else {
        clearActiveHandle();
        const loaded = createDocumentFromMatrixText(picked.text, picked.name, 'average');
        this.store.loadDocument(loaded, picked.name, {
          warmStart: true,
          isDirty: true,
          fitFn: (d, p) => this._fitForWarmStart(d, p),
        });
        this.showWhisper(
          loaded.isAsymmetric
            ? `Opened ${picked.name} (${loaded.nodes.length} items, paired scores averaged)`
            : `Opened ${picked.name} (${loaded.nodes.length} items)`
        );
      }
    } catch (err) {
      this.showWhisper(`Could not open file: ${err.message}`, { isError: true });
    }
  }

  async handleSave({ forceSaveAs = false } = {}) {
    if (!this.store.doc) return;
    try {
      const json = this.store.serializeCurrent();
      const res = await saveProjectFile(json, this.store.fileName, { forceSaveAs });
      if (res.mode === 'saved') {
        this.store.markSaved(res.fileName);
        this.showWhisper(`Saved ${res.fileName}`);
      } else if (res.mode === 'downloaded') {
        this.showWhisper(`Download started — ${res.fileName}`);
      }
    } catch (err) {
      this.showWhisper(`Could not save file: ${err.message}`, { isError: true });
    }
  }

  handleLoadStarter() {
    clearActiveHandle();
    const starterDoc = createDocumentFromMatrixText(STARTER_DATASET_CSV, STARTER_DATASET_NAME, 'average');
    this.store.loadDocument(starterDoc, STARTER_DATASET_NAME, {
      warmStart: true,
      isDirty: false,
      fitFn: (d, p) => this._fitForWarmStart(d, p),
    });
    this.showWhisper('Loaded Kitchen Staples (30 items) — click Table to edit scores');
  }

  handleLoadSample() {
    clearActiveHandle();
    const sampleDoc = createDocumentFromMatrixText(SAMPLE_DATASET_CSV, SAMPLE_DATASET_NAME, 'average');
    this.store.loadDocument(sampleDoc, SAMPLE_DATASET_NAME, {
      warmStart: true,
      isDirty: false,
      fitFn: (d, p) => this._fitForWarmStart(d, p),
    });
    this.showWhisper(`Loaded example: ${SAMPLE_DATASET_NAME} (32 activities)`);
  }

  startNewNetwork() {
    clearActiveHandle();
    const blank = createBlankDocument('');
    this.store.loadDocument(blank, 'Untitled', {
      warmStart: true,
      isDirty: false,
      fitFn: (d, p) => this._fitForWarmStart(d, p),
    });
    this.store.setUI({ sidebarOpen: true, scoresOpen: true });
    this.inspector.focusFirstItem();
    this.showWhisper('Started blank table — type item names and scores (0 to 1)');
  }

  requestNewNetwork() {
    if (this.store.doc && this.store.dirty) {
      this.openConfirmDialog({
        title: 'Start a new network?',
        message: `Unsaved changes to "${this.store.fileName}" will be replaced with a blank editable network.`,
        okLabel: 'Start New',
        onConfirm: () => this.startNewNetwork(),
      });
    } else {
      this.startNewNetwork();
    }
  }

  toggleScores() {
    if (!this.store.ui.sidebarOpen) {
      this.store.setUI({ sidebarOpen: true, scoresOpen: true });
    } else {
      this.store.setUI({ scoresOpen: !this.store.ui.scoresOpen });
    }
  }

  _bindToolbar() {
    const e = this.els;

    e.btnNew.addEventListener('click', () => this.requestNewNetwork());
    e.btnWelcomeNew.addEventListener('click', () => this.startNewNetwork());
    e.btnLoadStarter.addEventListener('click', () => this.handleLoadStarter());
    e.btnLoadSample.addEventListener('click', () => this.handleLoadSample());
    e.btnOpen.addEventListener('click', () => this.handleOpenFile());
    e.btnWelcomeOpen.addEventListener('click', () => this.handleOpenFile());
    e.btnWelcomeTemplate.addEventListener('click', () => {
      exportBlankTemplateCsv();
      this.showWhisper('Downloaded blank CSV template (nodal-template.csv)');
    });
    e.btnSave.addEventListener('click', () => this.handleSave());
    e.btnTable.addEventListener('click', () => this.toggleScores());
    e.btnInspector.addEventListener('click', () => {
      this.store.setUI({ sidebarOpen: !this.store.ui.sidebarOpen });
    });
    e.btnControls.addEventListener('click', () => {
      this.store.setUI({ controlsVisible: !this.store.ui.controlsVisible });
    });
    e.btnHelp.addEventListener('click', () => {
      this.store.setUI({ helpOpen: !this.store.ui.helpOpen });
    });
    e.whisperDismiss.addEventListener('click', () => this.hideWhisper());

    e.btnExport.addEventListener('click', ev => {
      ev.stopPropagation();
      e.exportMenu.classList.toggle('hidden');
    });
    document.addEventListener('click', () => e.exportMenu.classList.add('hidden'));

    e.expSvg.addEventListener('click', () => {
      const doc = this.store.doc;
      if (!doc) return;
      exportSvg(doc, this.store.physics, this.renderer.width, this.renderer.height, this.store.fileName, this.store.runtime.visibleMask);
      this.showWhisper('Exported vector SVG');
    });
    e.expPng.addEventListener('click', () => {
      const doc = this.store.doc;
      if (!doc) return;
      exportPng(this.renderer.canvas, this.store.fileName, Boolean(doc.view.twilight));
      this.showWhisper('Exported PNG image');
    });
    e.expPdf.addEventListener('click', () => {
      if (!this.store.doc) return;
      window.print();
    });
    e.expCsv.addEventListener('click', () => {
      const doc = this.store.doc;
      if (!doc) return;
      exportCsv(doc, this.store.fileName);
      this.showWhisper('Exported CSV table');
    });
    e.expTemplate.addEventListener('click', () => {
      exportBlankTemplateCsv();
      this.showWhisper('Downloaded blank CSV template (nodal-template.csv)');
    });
    e.expSaveCopy.addEventListener('click', () => {
      if (!this.store.doc) return;
      const name = suggestProjectFilename(this.store.fileName);
      downloadBlob(name, this.store.serializeCurrent(), 'application/json;charset=utf-8');
      this.showWhisper(`Download started — ${name}`);
    });

    e.symmetrySelect.addEventListener('change', () => {
      if (!this.store.doc) return;
      this.store.setSymmetryMode(e.symmetrySelect.value);
      const label = e.symmetrySelect.options[e.symmetrySelect.selectedIndex].text.replace('Paired scores: ', '');
      this.showWhisper(`Paired scores: ${label}`);
    });

    e.chkNodes.addEventListener('change', () => this.store.setView({ showNodes: e.chkNodes.checked }));
    e.chkEdges.addEventListener('change', () => this.store.setView({ showEdges: e.chkEdges.checked }));
    e.chkLabels.addEventListener('change', () => this.store.setView({ showLabels: e.chkLabels.checked }));
    e.chkPinnedOnly.addEventListener('change', () => {
      this.store.setView({ pinnedOnly: e.chkPinnedOnly.checked });
    });

    e.btnFit.addEventListener('click', () => this.canvasCtrl.fitToWindow());
  }

  _bindFileDropAndPaste() {
    const e = this.els;

    window.addEventListener('dragenter', ev => {
      ev.preventDefault();
      this._dragDepth++;
      e.dropOverlay.classList.remove('hidden');
    });
    window.addEventListener('dragover', ev => ev.preventDefault());
    window.addEventListener('dragleave', () => {
      this._dragDepth = Math.max(0, this._dragDepth - 1);
      if (this._dragDepth === 0) e.dropOverlay.classList.add('hidden');
    });
    window.addEventListener('drop', async ev => {
      ev.preventDefault();
      this._dragDepth = 0;
      e.dropOverlay.classList.add('hidden');
      const file = ev.dataTransfer?.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        clearActiveHandle();
        if (file.name.toLowerCase().endsWith('.json')) {
          this.store.loadDocument(deserializeDocument(text, file.name), file.name, { warmStart: false, isDirty: false });
          this.showWhisper(`Opened ${file.name}`);
        } else {
          const imported = createDocumentFromMatrixText(text, file.name, 'average');
          this.store.loadDocument(imported, file.name, {
            warmStart: true,
            isDirty: true,
            fitFn: (d, p) => this._fitForWarmStart(d, p),
          });
          this.showWhisper(`Opened ${file.name} (${imported.nodes.length} items)`);
        }
      } catch (err) {
        this.showWhisper(`Import failed: ${err.message}`, { isError: true });
      }
    });

    window.addEventListener('paste', ev => {
      if (isEditableElement(document.activeElement)) return;
      const text = ev.clipboardData?.getData('text/plain');
      if (!text || text.trim().length < 5) return;
      try {
        clearActiveHandle();
        const pasted = createDocumentFromMatrixText(text, 'Pasted Matrix.csv', 'average');
        this.store.loadDocument(pasted, 'Pasted Matrix.csv', {
          warmStart: true,
          isDirty: true,
          fitFn: (d, p) => this._fitForWarmStart(d, p),
        });
        this.showWhisper(`Pasted ${pasted.nodes.length} items from clipboard`);
      } catch {
        // Ignore non-matrix clipboard text
      }
    });
  }

  _bindKeyboard() {
    const e = this.els;

    window.addEventListener('keydown', ev => {
      const inTextField = isEditableElement(document.activeElement);

      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 's') {
        ev.preventDefault();
        this.handleSave({ forceSaveAs: ev.shiftKey });
        return;
      }
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'o') {
        ev.preventDefault();
        this.handleOpenFile();
        return;
      }
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'z' && !inTextField) {
        ev.preventDefault();
        if (ev.shiftKey) {
          if (this.store.redo()) this.showWhisper('Redid change', { ms: 1600 });
        } else if (this.store.undo()) {
          this.showWhisper('Undid last change', { ms: 1600 });
        }
        return;
      }
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'y' && !inTextField) {
        ev.preventDefault();
        if (this.store.redo()) this.showWhisper('Redid change', { ms: 1600 });
        return;
      }

      if (ev.key === 'Escape') {
        if (!e.confirmOverlay.classList.contains('hidden')) { this.closeConfirmDialog(); return; }
        if (this.store.runtime.popoverNodeIndex !== -1) { this.closePopover(); return; }
        if (!e.exportMenu.classList.contains('hidden')) { e.exportMenu.classList.add('hidden'); return; }
        if (!e.whisperLine.classList.contains('hidden')) { this.hideWhisper(); return; }
        if (this.store.ui.helpOpen) { this.store.setUI({ helpOpen: false }); return; }
        if (this.store.query.trim().length > 0) { this.store.setQuery(''); return; }
        return;
      }

      if (inTextField) return;
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;

      // Never hijack Space when a button, checkbox, slider, or select has focus
      if (ev.code === 'Space') {
        if (isInteractiveControl(document.activeElement)) return;
        ev.preventDefault();
        this.canvasCtrl.setSpacePan(true);
        return;
      }

      // Suppress browser find-as-you-type for bare single-character keys (including '/' and "'")
      if (ev.key.length === 1) {
        ev.preventDefault();
      }

      const k = ev.key.toLowerCase();
      if (k === 'h' || ev.key === '?') {
        this.store.setUI({ helpOpen: !this.store.ui.helpOpen });
        return;
      }

      const doc = this.store.doc;
      if (!doc) return;

      switch (k) {
        case 't':
          this.toggleScores();
          break;
        case 'd':
          this.store.setUI({ sidebarOpen: !this.store.ui.sidebarOpen });
          break;
        case 'n':
          this.store.setView({ showNodes: !doc.view.showNodes });
          break;
        case 'e':
          this.store.setView({ showEdges: !doc.view.showEdges });
          break;
        case 'l':
          this.store.setView({ showLabels: !doc.view.showLabels });
          break;
        case 'i':
          this.store.setView({ pinnedOnly: !doc.view.pinnedOnly });
          break;
        case 'c':
          this.store.setView({ showColors: !doc.view.showColors });
          break;
        case 'm':
          this.store.setView({ uniformSize: !doc.view.uniformSize });
          break;
        case 'v':
          this.store.setView({ twilight: !doc.view.twilight });
          break;
        case 'b':
          this.store.setUI({ controlsVisible: !this.store.ui.controlsVisible });
          break;
        case 'a':
          this.canvasCtrl.toggleSpotlight();
          break;
        case '=':
        case '+':
          this.canvasCtrl.fitToWindow();
          break;
        case 'arrowup':
          ev.preventDefault();
          this.canvasCtrl.zoomAroundPoint(1.12);
          break;
        case 'arrowdown':
          ev.preventDefault();
          this.canvasCtrl.zoomAroundPoint(1 / 1.12);
          break;
      }
    }, { capture: true });

    window.addEventListener('keyup', ev => {
      if (ev.code === 'Space') {
        this.canvasCtrl.setSpacePan(false);
      }
    });
  }
}
