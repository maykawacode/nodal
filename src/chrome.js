// Top/bottom chrome, File & Export menus, dual-handle Link Strength scrubber with
// live score histogram, inline node popover, whisper line, drag-and-drop/paste,
// and keyboard shortcuts. Modal dialogs and async file/import orchestration live
// in dialogs.js and session.js.

import { APP_CONFIG, NODE_COLOR_SWATCHES, PHYSICS_DEFAULTS } from './config.js';
import { computeEdgeHistogram } from './document.js';
import {
  supportsInPlaceSaving,
  sanitizeProjectFilename,
  displayFileStem,
} from './file-io.js';
import {
  exportSvg,
  exportPng,
  exportCsv,
  exportXlsx,
  exportBlankTemplateCsv,
} from './exporter.js';

const SCRUBBER_HIST_BINS = 16;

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

function isApplePlatform() {
  if (typeof navigator === 'undefined') return false;
  const plat = navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || '';
  return /Mac|iPhone|iPad|iOS/i.test(plat);
}

function dataTransferHasFiles(dt) {
  if (!dt) return false;
  const types = dt.types;
  if (!types) return false;
  if (typeof types.includes === 'function') return types.includes('Files');
  return Array.from(types).includes('Files');
}

export class ChromeController {
  constructor(store, renderer, canvasCtrl, inspector, dialogs, session, spotlightBell) {
    this.store = store;
    this.renderer = renderer;
    this.canvasCtrl = canvasCtrl;
    this.inspector = inspector;
    this.dialogs = dialogs;
    this.session = session;
    this.spotlightBell = spotlightBell;

    this._whisperTimer = null;
    this._whisperKey = null;
    this._editingTopName = false;
    this._popoverPrevFocus = null;
    this._popoverOriginalLabel = '';
    this._popoverCommitted = false;
    this._scrub = null;
    this._dragDepth = 0;
    this._histBars = [];

    this.els = {
      topBar: document.querySelector('.top-bar'),
      inspectorEl: document.getElementById('inspector'),
      infoFilename: document.getElementById('info-filename'),
      infoText: document.getElementById('info-text'),
      dirtyDot: document.getElementById('dirty-dot'),
      symmetrySelect: document.getElementById('symmetry-select'),
      btnFile: document.getElementById('btn-file'),
      fileMenu: document.getElementById('file-menu'),
      fileNew: document.getElementById('file-new'),
      fileOpen: document.getElementById('file-open'),
      fileSave: document.getElementById('file-save'),
      fileSaveLabel: document.getElementById('file-save-label'),
      fileSaveAs: document.getElementById('file-save-as'),
      fileRename: document.getElementById('file-rename'),
      fileDownloadCopy: document.getElementById('file-download-copy'),
      btnSave: document.getElementById('btn-save'),
      btnExport: document.getElementById('btn-export'),
      exportMenu: document.getElementById('export-menu'),
      expXlsx: document.getElementById('exp-xlsx'),
      expCsv: document.getElementById('exp-csv'),
      expSvg: document.getElementById('exp-svg'),
      expPng: document.getElementById('exp-png'),
      expPdf: document.getElementById('exp-pdf'),
      expTemplate: document.getElementById('exp-template'),
      btnInspector: document.getElementById('btn-inspector'),
      btnTable: document.getElementById('btn-table'),
      btnControls: document.getElementById('btn-controls'),
      btnHelp: document.getElementById('btn-help'),
      helpOverlay: document.getElementById('help-overlay'),
      settingMinNodeSize: document.getElementById('setting-min-node-size'),
      settingMinNodeVal: document.getElementById('setting-min-node-val'),
      settingMinNodeReset: document.getElementById('setting-min-node-reset'),
      bottomBar: document.getElementById('bottom-bar'),
      chkNodes: document.getElementById('chk-nodes'),
      chkEdges: document.getElementById('chk-edges'),
      chkLabels: document.getElementById('chk-labels'),
      chkPinnedOnly: document.getElementById('chk-pinned-only'),
      lblPinnedOnly: document.getElementById('lbl-pinned-only'),
      scrubberLowVal: document.getElementById('scrubber-low-val'),
      scrubberHighVal: document.getElementById('scrubber-high-val'),
      scrubberTrack: document.getElementById('scrubber-track'),
      scrubberHist: document.getElementById('scrubber-hist'),
      scrubberBand: document.getElementById('scrubber-band'),
      scrubberLowHandle: document.getElementById('scrubber-low-handle'),
      scrubberHighHandle: document.getElementById('scrubber-high-handle'),
      btnFit: document.getElementById('btn-fit'),
      btnMute: document.getElementById('btn-mute'),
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
      dropOverlay: document.getElementById('drop-overlay'),
    };

    this.els.welcomeTitle.textContent = APP_CONFIG.name;
    this.els.popoverName.maxLength = 64;
    this._syncPlatformLabels();
    this._initScrubberHistogram();
    this._initPopoverSwatches();

    this._bindToolbar();
    this._bindInlineTopRename();
    this._bindScrubber();
    this._bindPopover();
    this._bindFileDropAndPaste();
    this._bindKeyboard();

    this._unsubscribe = this.store.subscribe(ev => this._onStoreEvent(ev));
    this._syncUIChrome();
    this._syncSettingsUI();
  }

  _syncPlatformLabels() {
    const e = this.els;
    const apple = isApplePlatform();
    const mod = apple ? '⌘' : 'Ctrl+';
    const shift = apple ? '⇧' : 'Shift+';
    const kbdMod = apple ? 'Cmd+' : 'Ctrl+';
    const kbdShift = apple ? '⇧+' : 'Shift+';

    e.fileSaveLabel.textContent = supportsInPlaceSaving ? 'Save' : 'Save (Download)';
    e.btnSave.title = supportsInPlaceSaving
      ? `Save file in place (${mod}S)`
      : `Download saved copy (${mod}S)`;

    const menuHints = e.fileMenu.querySelectorAll?.('.menu-key[data-key]') || [];
    for (const el of menuHints) {
      const key = el.dataset.key;
      el.textContent = key === 'Shift+S' ? `${mod}${shift}S` : `${mod}${key}`;
    }

    const helpHints = e.helpOverlay.querySelectorAll?.('kbd[data-mod-key]') || [];
    for (const el of helpHints) {
      const key = el.dataset.modKey;
      el.textContent = key === 'Shift+S' ? `${kbdMod}${kbdShift}S` : `${kbdMod}${key}`;
    }
  }

  _initScrubberHistogram() {
    const host = this.els.scrubberHist;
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

  _syncScrubberHistogram() {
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

  fitForWarmStart(doc, physics) {
    return this.renderer.computeFitView(doc, physics, {
      insets: this.getViewportInsets(),
      visibleMask: null,
    });
  }

  _onStoreEvent(ev) {
    const { type } = ev;
    if (type === 'camera') return;

    if (type === 'scrubber') {
      // Fast-path during live scrubber drag: update only scrubber readout & handles
      this._syncScrubberUI();
      return;
    }

    if (type === 'runtime') {
      this._updateTopInfoText();
      this._syncSpotlightControls();
      if (this.store.runtime.popoverNodeIndex === -1 && !this.els.nodePopover.classList.contains('hidden')) {
        this.closePopover({ commit: false });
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
      this._setDocumentActionsEnabled(true);
      this.closePopover({ commit: false });
    }

    if (type === 'structure' && this.store.runtime.popoverNodeIndex === -1) {
      this.closePopover({ commit: false });
    }

    this._syncDocChrome();
    if (type === 'load' || type === 'structure' || type === 'scores' || type === 'filter') {
      this._syncScrubberHistogram();
    }
    this._syncPopoverState();
  }

  _setDocumentActionsEnabled(enabled) {
    const e = this.els;
    const off = !enabled;
    e.btnTable.disabled = off;
    e.btnSave.disabled = off;
    e.btnExport.disabled = off;
    e.fileSave.disabled = off;
    e.fileSaveAs.disabled = off;
    e.fileRename.disabled = off;
    e.fileDownloadCopy.disabled = off;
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

  _syncSpotlightControls() {
    const active = Boolean(this.store.runtime.animating);
    const btn = this.els.btnMute;
    if (!btn) return;
    btn.classList.toggle('hidden', !active);
    if (active) {
      const muted = Boolean(this.spotlightBell?.muted);
      btn.textContent = muted ? 'Bell: Off' : 'Bell: On';
      btn.classList.toggle('active', !muted);
    }
  }

  _formatTopLinksHint(doc, nodeIdx) {
    const node = doc.nodes[nodeIdx];
    const { edgeLower, edgeUpper } = doc.view;
    const mask = this.store.runtime.visibleMask;
    const top = [];
    for (const link of node.links) {
      if (link.score <= 0 || link.score < edgeLower || link.score > edgeUpper) continue;
      if (mask && !mask[link.target]) continue;
      top.push(`${doc.nodes[link.target].label} ${link.score.toFixed(2)}`);
      if (top.length >= 3) break;
    }
    return top.length > 0 ? `  ·  strongest: ${top.join(', ')}` : '';
  }

  _updateTopInfoText() {
    const doc = this.store.doc;
    const e = this.els;
    if (!doc) {
      e.infoFilename.classList.add('hidden');
      e.infoText.textContent = 'No study open — start a new map or open a file';
      document.title = APP_CONFIG.name;
      return;
    }

    const stem = displayFileStem(this.store.fileName);
    document.title = `${stem} — ${APP_CONFIG.name}`;

    const hoverIdx = this.store.runtime.hoveredIndex;
    if (!this._editingTopName && hoverIdx >= 0 && hoverIdx < doc.nodes.length) {
      const node = doc.nodes[hoverIdx];
      const links = node.degree || 0;
      const topPart = this._formatTopLinksHint(doc, hoverIdx);
      const pinVerb = node.locked ? 'unpin' : 'pin';
      e.infoFilename.classList.add('hidden');
      e.infoText.textContent =
        `${node.label}  —  ${links} ${links === 1 ? 'link' : 'links'}${topPart}  ·  Dbl-click to ${pinVerb}`;
      return;
    }

    if (!this._editingTopName && this.store.runtime.animateIndex >= 0) {
      const aNode = doc.nodes[this.store.runtime.animateIndex];
      if (aNode) {
        const links = aNode.degree || 0;
        const modeHint = this.store.runtime.animating ? 'A stop' : 'A auto-tour  ·  Esc clear';
        e.infoFilename.classList.add('hidden');
        e.infoText.textContent =
          `Spotlight: ${aNode.label}  —  ${links} ${links === 1 ? 'link' : 'links'}  ·  ←/→ step  ·  ${modeHint}`;
        return;
      }
    }

    if (!this._editingTopName) {
      e.infoFilename.textContent = stem;
      e.infoFilename.classList.remove('hidden');
    }
    const titlePart = doc.title ? `  —  ${doc.title}` : '';
    e.infoText.textContent = `—  ${doc.nodes.length} items${titlePart}`;
  }

  _syncDocChrome() {
    const doc = this.store.doc;
    if (!doc) return;
    const e = this.els;
    const v = doc.view;

    e.dirtyDot.classList.toggle('hidden', !this.store.dirty);
    this._updateTopInfoText();
    this._syncSpotlightControls();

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
    this._syncSettingsUI();
  }

  _syncSettingsUI() {
    const e = this.els;
    if (!e.settingMinNodeSize) return;
    const doc = this.store.doc;
    const val = doc ? (doc.view.minNodeSize ?? PHYSICS_DEFAULTS.minNodeSize) : PHYSICS_DEFAULTS.minNodeSize;
    e.settingMinNodeSize.disabled = !doc;
    e.settingMinNodeSize.value = String(val);
    if (e.settingMinNodeVal) e.settingMinNodeVal.textContent = `${val}px`;
    e.settingMinNodeReset?.classList.toggle('hidden', !doc || val === PHYSICS_DEFAULTS.minNodeSize);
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

  // --- Dropdown Menu Management ---
  _closeMenus() {
    this.els.fileMenu.classList.add('hidden');
    this.els.exportMenu.classList.add('hidden');
    this.els.btnFile.setAttribute('aria-expanded', 'false');
    this.els.btnExport.setAttribute('aria-expanded', 'false');
  }

  _toggleMenu(menuEl, btnEl) {
    const willOpen = menuEl.classList.contains('hidden');
    this._closeMenus();
    if (willOpen) {
      menuEl.classList.remove('hidden');
      btnEl.setAttribute('aria-expanded', 'true');
    }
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
    this.closePopover({ commit: true });
    this._closeMenus();
  }

  // --- Inline Top-Bar Filename Rename ---
  _bindInlineTopRename() {
    this.els.infoFilename.addEventListener('dblclick', () => {
      if (!this.store.doc || this._editingTopName) return;
      this._startInlineTopRename();
    });
  }

  _startInlineTopRename() {
    if (!this.store.doc || this._editingTopName) return;
    this._editingTopName = true;
    const stem = displayFileStem(this.store.fileName);

    const inp = document.createElement('input');
    inp.type = 'text';
    inp.maxLength = 120;
    inp.className = 'info-filename-input';
    inp.value = stem;
    inp.setAttribute('aria-label', 'File name');

    this.els.infoFilename.replaceWith(inp);
    inp.focus();
    inp.select();

    let done = false;
    const finish = (commit, fromGesture) => {
      if (done) return;
      done = true;
      this._editingTopName = false;
      const typed = inp.value;
      inp.replaceWith(this.els.infoFilename);
      this._updateTopInfoText();
      if (commit) {
        const clean = sanitizeProjectFilename(typed);
        if (clean) this.session.applyRename(clean, { fromGesture });
      }
    };

    inp.addEventListener('keydown', ev => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        finish(true, true);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        finish(false, false);
      }
    });
    // Blur is not a valid transient user activation for showSaveFilePicker in Chromium
    inp.addEventListener('blur', () => finish(true, false));
  }

  // --- Inline Node Popover (matches sidebar rename: live preview + clean Escape revert) ---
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

  _commitOrRevertPopoverName(commit) {
    const idx = this.store.runtime.popoverNodeIndex;
    const doc = this.store.doc;
    if (!doc || idx < 0 || idx >= doc.nodes.length || this._popoverCommitted) return;
    this._popoverCommitted = true;
    const candidate = this.els.popoverName.value.trim().slice(0, 64);
    if (commit && candidate && candidate !== this._popoverOriginalLabel) {
      // Restore original momentarily? No: renameItem(commit: true) records current label cleanly
      this.store.renameItem(idx, candidate, { commit: true });
    } else if (!commit && this._popoverOriginalLabel) {
      this.store.renameItem(idx, this._popoverOriginalLabel, { commit: false });
    }
  }

  openPopover(idx, sx, sy) {
    const doc = this.store.doc;
    if (!doc || idx < 0 || idx >= doc.nodes.length) return;
    if (this.store.runtime.popoverNodeIndex !== -1 && this.store.runtime.popoverNodeIndex !== idx) {
      this._commitOrRevertPopoverName(true);
    }
    if (this.store.runtime.popoverNodeIndex === -1) {
      this._popoverPrevFocus = document.activeElement;
    }
    this._popoverOriginalLabel = doc.nodes[idx].label;
    this._popoverCommitted = false;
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

  closePopover({ commit = true } = {}) {
    const wasOpen = !this.els.nodePopover.classList.contains('hidden');
    if (wasOpen && this.store.runtime.popoverNodeIndex !== -1) {
      this._commitOrRevertPopoverName(commit);
    }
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
        this._popoverCommitted = false;
        this.store.renameItem(idx, val, { commit: false });
      }
    });

    e.popoverName.addEventListener('keydown', ev => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        this.closePopover({ commit: true });
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this.closePopover({ commit: false });
      }
    });

    e.popoverLock.addEventListener('click', () => {
      const idx = this.store.runtime.popoverNodeIndex;
      if (idx < 0) return;
      this.store.setItemPinned(idx);
      this._syncPopoverState();
    });

    e.popoverClose.addEventListener('click', () => this.closePopover({ commit: true }));
  }

  // --- Dual-Handle Link Strength Scrubber (fast-path live drag + keyboard accessible) ---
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
      if (this.store.doc) {
        this.store.setEdgeRange(
          this.store.doc.view.edgeLower,
          this.store.doc.view.edgeUpper,
          { markDirty: commitDirty, live: false }
        );
      }
    };

    e.scrubberLowHandle.addEventListener('pointerdown', ev => {
      if (!this.store.doc) return;
      ev.stopPropagation();
      this._scrub = { mode: 'low', pointerId: ev.pointerId };
      e.scrubberLowHandle.classList.add('dragging');
      track.setPointerCapture?.(ev.pointerId);
    });

    e.scrubberHighHandle.addEventListener('pointerdown', ev => {
      if (!this.store.doc) return;
      ev.stopPropagation();
      this._scrub = { mode: 'high', pointerId: ev.pointerId };
      e.scrubberHighHandle.classList.add('dragging');
      track.setPointerCapture?.(ev.pointerId);
    });

    e.scrubberBand.addEventListener('pointerdown', ev => {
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
    bindHandleKeys(e.scrubberLowHandle, 'low');
    bindHandleKeys(e.scrubberHighHandle, 'high');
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

    e.btnFile.addEventListener('click', ev => {
      ev.stopPropagation();
      this._toggleMenu(e.fileMenu, e.btnFile);
    });
    e.fileNew.addEventListener('click', () => { this._closeMenus(); this.session.requestNewNetwork(); });
    e.fileOpen.addEventListener('click', () => { this._closeMenus(); this.session.handleOpenFile(); });
    e.fileSave.addEventListener('click', () => { this._closeMenus(); this.session.handleSave({ forceSaveAs: false }); });
    e.fileSaveAs.addEventListener('click', () => { this._closeMenus(); this.session.handleSave({ forceSaveAs: true }); });
    e.fileRename.addEventListener('click', () => { this._closeMenus(); this.session.handleRenameCommand(); });
    e.fileDownloadCopy.addEventListener('click', () => { this._closeMenus(); this.session.handleDownloadCopy(); });

    e.btnSave.addEventListener('click', () => this.session.handleSave({ forceSaveAs: false }));
    e.btnWelcomeNew.addEventListener('click', () => this.session.startNewNetwork());
    e.btnLoadStarter.addEventListener('click', () => this.session.handleLoadStarter());
    e.btnLoadSample.addEventListener('click', () => this.session.handleLoadSample());
    e.btnWelcomeOpen.addEventListener('click', () => this.session.handleOpenFile());
    e.btnWelcomeTemplate.addEventListener('click', () => {
      exportBlankTemplateCsv();
      this.showWhisper('Downloaded blank CSV template (nodal-template.csv)');
    });

    e.btnExport.addEventListener('click', ev => {
      ev.stopPropagation();
      this._toggleMenu(e.exportMenu, e.btnExport);
    });
    document.addEventListener('click', () => this._closeMenus());

    e.expXlsx.addEventListener('click', async () => {
      const doc = this.store.doc;
      if (!doc) return;
      try {
        await exportXlsx(doc, this.store.fileName);
        this.showWhisper('Exported Excel workbook (.xlsx — Matrix + Items)');
      } catch (err) {
        this.showWhisper(`Could not export Excel file: ${err.message}`, { isError: true });
      }
    });
    e.expCsv.addEventListener('click', () => {
      const doc = this.store.doc;
      if (!doc) return;
      exportCsv(doc, this.store.fileName);
      this.showWhisper('Exported CSV table');
    });
    e.expSvg.addEventListener('click', () => {
      const doc = this.store.doc;
      if (!doc) return;
      exportSvg(
        doc,
        this.store.physics,
        this.renderer.width,
        this.renderer.height,
        this.store.fileName,
        this.store.runtime.visibleMask,
        { frameTight: true }
      );
      this.showWhisper('Exported figure-framed vector SVG');
    });
    e.expPng.addEventListener('click', () => {
      const doc = this.store.doc;
      if (!doc) return;
      exportPng(
        this.renderer.canvas,
        this.store.fileName,
        Boolean(doc.view.twilight),
        {
          doc,
          physics: this.store.physics,
          renderer: this.renderer,
          visibleMask: this.store.runtime.visibleMask,
        }
      );
      this.showWhisper('Exported figure-framed PNG image');
    });
    e.expPdf.addEventListener('click', () => {
      if (!this.store.doc) return;
      window.print();
    });
    e.expTemplate.addEventListener('click', () => {
      exportBlankTemplateCsv();
      this.showWhisper('Downloaded blank CSV template (nodal-template.csv)');
    });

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
    e.btnMute?.addEventListener('click', () => {
      this.spotlightBell?.toggleMuted();
      this._syncSpotlightControls();
    });

    e.settingMinNodeSize?.addEventListener('input', () => {
      if (!this.store.doc) return;
      const val = Number(e.settingMinNodeSize.value);
      this.store.setView({ minNodeSize: val }, { markDirty: false });
    });
    e.settingMinNodeSize?.addEventListener('change', () => {
      if (!this.store.doc) return;
      const val = Number(e.settingMinNodeSize.value);
      this.store.setView({ minNodeSize: val }, { markDirty: true });
    });
    e.settingMinNodeReset?.addEventListener('click', () => {
      if (!this.store.doc) return;
      this.store.setView({ minNodeSize: PHYSICS_DEFAULTS.minNodeSize }, { markDirty: true });
    });
  }

  _bindFileDropAndPaste() {
    const e = this.els;

    window.addEventListener('dragenter', ev => {
      if (!dataTransferHasFiles(ev.dataTransfer)) return;
      ev.preventDefault();
      this._dragDepth++;
      e.dropOverlay.classList.remove('hidden');
    });
    window.addEventListener('dragover', ev => {
      if (!dataTransferHasFiles(ev.dataTransfer)) return;
      ev.preventDefault();
    });
    window.addEventListener('dragleave', () => {
      if (this._dragDepth === 0) return;
      this._dragDepth = Math.max(0, this._dragDepth - 1);
      if (this._dragDepth === 0) e.dropOverlay.classList.add('hidden');
    });
    window.addEventListener('drop', async ev => {
      if (!dataTransferHasFiles(ev.dataTransfer)) return;
      ev.preventDefault();
      this._dragDepth = 0;
      e.dropOverlay.classList.add('hidden');
      const file = ev.dataTransfer?.files?.[0];
      if (file) await this.session.handleDroppedFile(file);
    });

    window.addEventListener('paste', ev => {
      if (isEditableElement(document.activeElement)) return;
      const text = ev.clipboardData?.getData('text/plain');
      if (text) this.session.handlePastedText(text);
    });
  }

  _bindKeyboard() {
    const e = this.els;

    window.addEventListener('keydown', ev => {
      const inTextField = isEditableElement(document.activeElement);

      if (ev.key === 'Escape') {
        if (this.dialogs.handleEscape()) return;
        if (this.store.runtime.popoverNodeIndex !== -1) { this.closePopover({ commit: false }); return; }
        if (!e.fileMenu.classList.contains('hidden') || !e.exportMenu.classList.contains('hidden')) {
          this._closeMenus();
          return;
        }
        if (!e.whisperLine.classList.contains('hidden')) { this.hideWhisper(); return; }
        if (this.canvasCtrl.clearSpotlight()) return;
        if (this.store.ui.helpOpen) { this.store.setUI({ helpOpen: false }); return; }
        if (this.store.query.trim().length > 0) { this.store.setQuery(''); return; }
        return;
      }

      if (this.dialogs.hasOpenModal()) return;

      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 's') {
        ev.preventDefault();
        this.session.handleSave({ forceSaveAs: ev.shiftKey });
        return;
      }
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'o') {
        ev.preventDefault();
        this.session.handleOpenFile();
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

      if (inTextField) return;
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;

      if (ev.code === 'Space') {
        if (isInteractiveControl(document.activeElement)) return;
        ev.preventDefault();
        this.canvasCtrl.setSpacePan(true);
        return;
      }

      // Never intercept bare keys while a <select>, range input, or ARIA slider handle has focus
      if (
        document.activeElement?.tagName === 'SELECT' ||
        document.activeElement?.type === 'range' ||
        document.activeElement?.getAttribute?.('role') === 'slider'
      ) return;

      const k = ev.key.toLowerCase();
      if (k === 'h' || ev.key === '?') {
        ev.preventDefault();
        this.store.setUI({ helpOpen: !this.store.ui.helpOpen });
        return;
      }

      const doc = this.store.doc;
      if (!doc) return;

      // Manual Spotlight walk with Left/Right arrows (works anytime a study is open)
      if (k === 'arrowright' || k === 'arrowleft') {
        ev.preventDefault();
        this.canvasCtrl.stepSpotlight(k === 'arrowright' ? 1 : -1);
        return;
      }

      switch (k) {
        case 't':
          ev.preventDefault();
          this.toggleScores();
          break;
        case 'd':
          ev.preventDefault();
          this.store.setUI({ sidebarOpen: !this.store.ui.sidebarOpen });
          break;
        case 'n':
          ev.preventDefault();
          this.store.setView({ showNodes: !doc.view.showNodes });
          break;
        case 'e':
          ev.preventDefault();
          this.store.setView({ showEdges: !doc.view.showEdges });
          break;
        case 'l':
          ev.preventDefault();
          this.store.setView({ showLabels: !doc.view.showLabels });
          break;
        case 'i':
          ev.preventDefault();
          this.store.setView({ pinnedOnly: !doc.view.pinnedOnly });
          break;
        case 'c':
          ev.preventDefault();
          this.store.setView({ showColors: !doc.view.showColors });
          break;
        case 'm':
          ev.preventDefault();
          this.store.setView({ uniformSize: !doc.view.uniformSize });
          break;
        case 'v':
          ev.preventDefault();
          this.store.setView({ twilight: !doc.view.twilight });
          break;
        case 'b':
          ev.preventDefault();
          this.store.setUI({ controlsVisible: !this.store.ui.controlsVisible });
          break;
        case 'a':
          ev.preventDefault();
          this.canvasCtrl.toggleSpotlight();
          break;
        case '=':
        case '+':
          ev.preventDefault();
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
