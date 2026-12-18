// Top/bottom chrome, File & Export menus, Help & Settings strip, whisper line,
// inline filename rename, drag-and-drop/paste, and OS-aware keyboard shortcuts.
// Self-contained widgets, modals, and async file orchestration live in widgets.js,
// dialogs.js, and session.js.

import { APP_CONFIG } from './config.js';
import { getDirectedEdgeScore, getDirectedEdgeLabel, getEdgeScore } from './document.js';
import {
  GRAPH_FILTERS,
  visibleEdgeScore,
} from './visuals.js';
import {
  detectInPlaceSaving,
  sanitizeProjectFilename,
  displayFileStem,
} from './file-io.js';
import {
  exportSvg,
  exportPng,
  exportCsv,
  exportCsvLinks,
  exportXlsx,
  exportBlankTemplateCsv,
} from './exporter.js';
import { LinkScrubber, NodePopover, EdgePopover } from './widgets.js';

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
  constructor(store, renderer, canvasCtrl, dialogs, session) {
    this.store = store;
    this.renderer = renderer;
    this.canvasCtrl = canvasCtrl;
    this.dialogs = dialogs;
    this.session = session;

    this.scrubber = new LinkScrubber(store);
    this.popover = new NodePopover(store);
    this.edgePopover = new EdgePopover(store);

    this._whisperTimer = null;
    this._whisperKey = null;
    this._editingTopName = false;
    this._dragDepth = 0;

    this.els = {
      topBar: document.querySelector('.top-bar'),
      inspectorEl: document.getElementById('inspector'),
      infoFilename: document.getElementById('info-filename'),
      infoText: document.getElementById('info-text'),
      dirtyDot: document.getElementById('dirty-dot'),
      btnFile: document.getElementById('btn-file'),
      fileMenu: document.getElementById('file-menu'),
      fileNew: document.getElementById('file-new'),
      fileOpen: document.getElementById('file-open'),
      fileSave: document.getElementById('file-save'),
      fileSaveLabel: document.getElementById('file-save-label'),
      fileSaveAs: document.getElementById('file-save-as'),
      fileRename: document.getElementById('file-rename'),
      fileDownloadCopy: document.getElementById('file-download-copy'),
      fileExamplesSub: document.getElementById('file-examples-sub'),
      fileExamples: document.getElementById('file-examples'),
      fileExamplesMenu: document.getElementById('file-examples-menu'),
      fileExKitchenDir: document.getElementById('file-ex-kitchen-dir'),
      fileExDirected: document.getElementById('file-ex-directed'),
      fileExStarter: document.getElementById('file-ex-starter'),
      fileExSample: document.getElementById('file-ex-sample'),
      btnExport: document.getElementById('btn-export'),
      exportMenu: document.getElementById('export-menu'),
      expXlsx: document.getElementById('exp-xlsx'),
      expCsv: document.getElementById('exp-csv'),
      expCsvLinks: document.getElementById('exp-csv-links'),
      expSvg: document.getElementById('exp-svg'),
      expPng: document.getElementById('exp-png'),
      expPdf: document.getElementById('exp-pdf'),
      expTemplate: document.getElementById('exp-template'),
      btnInspector: document.getElementById('btn-inspector'),
      btnTable: document.getElementById('btn-table'),
      btnControls: document.getElementById('btn-controls'),
      btnHelp: document.getElementById('btn-help'),
      helpOverlay: document.getElementById('help-overlay'),
      bottomBar: document.getElementById('bottom-bar'),
      btnBarResetLayout: document.getElementById('btn-bar-reset-layout'),
      btnBarFit: document.getElementById('btn-bar-fit'),
      btnBarUnpinAll: document.getElementById('btn-bar-unpin-all'),
      scrubberGroup: document.getElementById('scrubber-group'),
      chkNodes: document.getElementById('chk-nodes'),
      chkEdges: document.getElementById('chk-edges'),
      chkNodesHelp: document.getElementById('chk-nodes-help'),
      chkEdgesHelp: document.getElementById('chk-edges-help'),
      chkLabelsHelp: document.getElementById('chk-labels-help'),
      chkEdgeLabels: document.getElementById('chk-edge-labels'),
      chkDirection: document.getElementById('chk-direction'),
      chkColors: document.getElementById('chk-colors'),
      chkUniformSize: document.getElementById('chk-uniform-size'),
      chkTwilight: document.getElementById('chk-twilight'),
      scOpen: document.getElementById('sc-open'),
      scSave: document.getElementById('sc-save'),
      scSaveAs: document.getElementById('sc-save-as'),
      scPrint: document.getElementById('sc-print'),
      scUndo: document.getElementById('sc-undo'),
      chkSidebar: document.getElementById('chk-sidebar'),
      chkTable: document.getElementById('chk-table'),
      chkControls: document.getElementById('chk-controls'),
      nodeFiltersList: document.getElementById('node-filters-list'),
      edgeFiltersList: document.getElementById('edge-filters-list'),
      btnUnpinAll: document.getElementById('btn-unpin-all'),
      btnResetLayout: document.getElementById('btn-reset-layout'),
      btnFit: document.getElementById('btn-fit'),
      btnSpotlight: document.getElementById('btn-spotlight'),
      btnSpotPrev: document.getElementById('btn-spot-prev'),
      btnSpotNext: document.getElementById('btn-spot-next'),
      whisperLine: document.getElementById('whisper-line'),
      whisperText: document.getElementById('whisper-text'),
      whisperDismiss: document.getElementById('whisper-dismiss'),
      welcomeOverlay: document.getElementById('welcome-overlay'),
      welcomeTitle: document.getElementById('welcome-title'),
      btnLoadStarter: document.getElementById('btn-load-starter'),
      btnWelcomeNew: document.getElementById('btn-welcome-new'),
      btnWelcomeOpen: document.getElementById('btn-welcome-open'),
      btnWelcomeTemplate: document.getElementById('btn-welcome-template'),
      dropOverlay: document.getElementById('drop-overlay'),
    };

    this.els.welcomeTitle.textContent = APP_CONFIG.name;
    this._filterRows = new Map();
    this._filterByShortcut = new Map();
    this._viewToggles = [
      { key: 'showNodes', els: [this.els.chkNodes, this.els.chkNodesHelp] },
      { key: 'showEdges', els: [this.els.chkEdges, this.els.chkEdgesHelp] },
      { key: 'showLabels', els: [this.els.chkLabelsHelp] },
      { key: 'showEdgeLabels', els: [this.els.chkEdgeLabels], defaultTrue: true },
      { key: 'showDirection', els: [this.els.chkDirection], invert: true, defaultTrue: true },
      { key: 'showColors', els: [this.els.chkColors], defaultTrue: true },
      { key: 'uniformSize', els: [this.els.chkUniformSize] },
      { key: 'twilight', els: [this.els.chkTwilight] },
    ];
    this._buildFiltersMenu();
    this._syncPlatformLabels();
    document.addEventListener('pointerdown', ev => {
      if (ev.target.closest('.node-popover, .edge-popover')) return;
      if (this.popover.isOpen()) this.popover.close();
      if (this.edgePopover.isOpen()) this.edgePopover.close();
    }, true);
    this._bindToolbar();
    this._bindInlineTopRename();
    this._bindFileDropAndPaste();
    this._bindKeyboard();

    this.store.subscribe(ev => this._onStoreEvent(ev));
    this._setDocumentActionsEnabled(false);
    this._syncUIChrome();
    this._syncSpotlightControls();
    this._syncFiltersUI();
  }

  _syncPlatformLabels() {
    const e = this.els;
    const apple = isApplePlatform();
    const mod = apple ? '⌘' : 'Ctrl+';
    const shift = apple ? '⇧' : 'Shift+';
    const kbdMod = apple ? 'Cmd+' : 'Ctrl+';
    const kbdShift = apple ? '⇧+' : 'Shift+';

    const saveText = detectInPlaceSaving() ? 'Save' : 'Save (Download)';
    e.fileSaveLabel.textContent = saveText;
    const scSaveSpan = e.scSave?.querySelector?.('span');
    if (scSaveSpan) scSaveSpan.textContent = saveText;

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
      this.scrubber.sync();
      return;
    }

    if (type === 'runtime') {
      if (ev.detail?.action === 'dragMove') return;
      this._updateTopInfoText();
      this._syncSpotlightControls();
      if (this.store.runtime.popoverNodeIndex === -1 && this.popover.isOpen()) {
        this.popover.close({ commit: false });
      }
      if (!this.store.runtime.popoverEdge && this.edgePopover.isOpen()) {
        this.edgePopover.close({ commit: false });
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
      this.popover.close({ commit: false });
      this.edgePopover.close({ commit: false });
    }

    if (type === 'structure' && this.store.runtime.popoverNodeIndex === -1) {
      this.popover.close({ commit: false });
    }
    if (type === 'structure' && !this.store.runtime.popoverEdge) {
      this.edgePopover.close({ commit: false });
    }

    this._syncDocChrome();
    const needsHistogram =
      type === 'load' ||
      type === 'structure' ||
      (type === 'scores' && !ev.detail?.labelOnly && ev.detail?.commit !== false) ||
      (type === 'meta' && ev.detail?.commit !== false &&
        (this.store.runtime.visibleMask || this._histogramFiltered)) ||
      type === 'filter' ||
      (type === 'view' && !ev.detail?.pureCanvas);
    if (needsHistogram) {
      this._histogramFiltered = Boolean(this.store.runtime.visibleMask);
      this.scrubber.syncHistogram();
    }
    this.popover.sync();
    this.edgePopover.sync();
  }

  _setDocumentActionsEnabled(enabled) {
    const e = this.els;
    const off = !enabled;
    e.btnTable.disabled = off;
    e.btnExport.disabled = off;
    e.fileSave.disabled = off;
    e.fileSaveAs.disabled = off;
    e.fileRename.disabled = off;
    e.fileDownloadCopy.disabled = off;
    if (e.scSave) e.scSave.disabled = off;
    if (e.scSaveAs) e.scSaveAs.disabled = off;
    if (e.scPrint) e.scPrint.disabled = off;
    if (e.chkTable) e.chkTable.disabled = off;
    for (const binding of this._viewToggles) {
      for (const el of binding.els) {
        if (el) el.disabled = off;
      }
    }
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
    if (e.chkSidebar) e.chkSidebar.checked = sidebarOpen;
    if (e.chkTable) e.chkTable.checked = sidebarOpen && scoresOpen;
    if (e.chkControls) e.chkControls.checked = controlsVisible;
  }

  _syncSpotlightControls() {
    const active = Boolean(this.store.runtime.animating);
    const hasDoc = Boolean(this.store.doc);
    const e = this.els;
    if (e.btnSpotlight) {
      e.btnSpotlight.disabled = !hasDoc;
      e.btnSpotlight.classList.toggle('active', active);
    }
    if (e.btnSpotPrev) e.btnSpotPrev.disabled = !hasDoc;
    if (e.btnSpotNext) e.btnSpotNext.disabled = !hasDoc;
    if (e.btnFit) e.btnFit.disabled = !hasDoc;
    if (e.btnBarFit) e.btnBarFit.disabled = !hasDoc;
    if (e.btnResetLayout) e.btnResetLayout.disabled = !hasDoc;
    if (e.btnBarResetLayout) e.btnBarResetLayout.disabled = !hasDoc;
  }

  _formatTopLinksHint(doc, nodeIdx) {
    const node = doc.nodes[nodeIdx];
    const dirOn = doc.view.showDirection !== false;
    const mask = this.store.runtime.visibleMask;
    const top = [];
    for (const link of node.links) {
      const edge = link.edge;
      const eff = visibleEdgeScore(doc, edge, mask);
      if (!eff) continue;
      const targetName = doc.nodes[link.target].label;
      if (dirOn && doc.hasDirectionalEdges) {
        const outS = nodeIdx === edge.i ? edge.ab : edge.ba;
        const inS = nodeIdx === edge.i ? edge.ba : edge.ab;
        const arrow = Math.abs(outS - inS) <= 1e-4 ? '—' : (outS > inS ? '→' : '←');
        const lbl = edge.label;
        top.push(lbl ? `${arrow} ${targetName} (${lbl})` : `${arrow} ${targetName} ${eff.toFixed(2)}`);
      } else {
        top.push(`${targetName} ${eff.toFixed(2)}`);
      }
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

    // Show full untruncated pair relationship in top bar when hovering/editing a matrix cell
    const ef = this.store.runtime.editorFocusIndex;
    const ep = this.store.runtime.editorPairIndex;
    if (!this._editingTopName && ef >= 0 && ep >= 0 && ef !== ep && ef < doc.nodes.length && ep < doc.nodes.length) {
      const dirOn = doc.view.showDirection !== false;
      const sc = dirOn ? getDirectedEdgeScore(doc, ef, ep) : getEdgeScore(doc, ef, ep);
      const rev = getDirectedEdgeScore(doc, ep, ef);
      const lbl = getDirectedEdgeLabel(doc, ef, ep);
      const arrow = (!dirOn || Math.abs(sc - rev) <= 1e-4) ? '—' : '→';
      const scorePart = sc > 0 ? ` (${Number(sc.toFixed(3))})` : ' (none)';
      const lblPart = lbl ? `  ·  "${lbl}"` : '';
      e.infoFilename.classList.add('hidden');
      e.infoText.textContent = `${doc.nodes[ef].label} ${arrow} ${doc.nodes[ep].label}${scorePart}${lblPart}`;
      return;
    }

    const hoverIdx = this.store.runtime.hoveredIndex;
    if (!this._editingTopName && hoverIdx >= 0 && hoverIdx < doc.nodes.length) {
      const node = doc.nodes[hoverIdx];
      const links = node.degree || 0;
      const dirOn = doc.view.showDirection !== false;
      const countText = dirOn && doc.hasDirectionalEdges
        ? `${node.outDegree || 0} out · ${node.inDegree || 0} in`
        : `${links} ${links === 1 ? 'link' : 'links'}`;
      const topPart = this._formatTopLinksHint(doc, hoverIdx);
      const pinVerb = node.locked ? 'unpin' : 'pin';
      e.infoFilename.classList.add('hidden');
      e.infoText.textContent =
        `${node.label}  —  ${countText}${topPart}  ·  Dbl-click to ${pinVerb}`;
      return;
    }

    if (!this._editingTopName && this.store.runtime.animateIndex >= 0) {
      const aNode = doc.nodes[this.store.runtime.animateIndex];
      if (aNode) {
        const links = aNode.degree || 0;
        e.infoFilename.classList.add('hidden');
        e.infoText.textContent =
          `Spotlight: ${aNode.label}  —  ${links} ${links === 1 ? 'link' : 'links'}`;
        return;
      }
    }

    if (!this._editingTopName) {
      e.infoFilename.textContent = stem;
      e.infoFilename.classList.remove('hidden');
    }
    e.infoText.textContent = doc.title ? `—  ${doc.title}` : '';
  }

  _syncDocChrome() {
    const doc = this.store.doc;
    if (!doc) return;
    const e = this.els;
    const v = doc.view;

    e.dirtyDot.classList.toggle('hidden', !this.store.dirty);
    this._updateTopInfoText();
    this._syncSpotlightControls();

    for (const binding of this._viewToggles) {
      const raw = binding.defaultTrue ? v[binding.key] !== false : Boolean(v[binding.key]);
      const checked = binding.invert ? !raw : raw;
      for (const el of binding.els) {
        if (el) el.checked = checked;
      }
    }

    // Hide Link strength scrubber whenever Links are hidden, preserving its
    // layout width so the rest of the bottom bar stays stationary.
    if (e.scrubberGroup) {
      const hideScrubber = !v.showEdges;
      e.scrubberGroup.classList.toggle('is-hidden', hideScrubber);
      e.scrubberGroup.setAttribute('aria-hidden', hideScrubber ? 'true' : 'false');
      e.scrubberGroup.inert = hideScrubber;
    }

    if (e.scUndo) e.scUndo.disabled = !this.store.history.canUndo();

    const hasPinned = this.store.model.pinned.length > 0;
    e.btnUnpinAll.disabled = !hasPinned;
    if (e.btnBarUnpinAll) e.btnBarUnpinAll.disabled = !hasPinned;
    this._syncFiltersUI();

    document.body.classList.toggle('twilight', v.twilight);
    this.scrubber.sync();
  }

  _setShowDirection(nextShow) {
    this.store.setView({ showDirection: nextShow });
    this.showWhisper(
      nextShow ? 'Showing edge directionality' : 'Directionality hidden — showing Simple averaged view',
      { ms: 2200 }
    );
  }

  _unpinAll() {
    if (this.store.unpinAll()) {
      this.showWhisper('Unpinned all items', { ms: 1600 });
    }
  }

  async _resetLayout() {
    if (await this.canvasCtrl.resetLayout()) {
      this.showWhisper('Reset to balanced layout', { ms: 1800 });
    }
  }

  _buildFiltersMenu() {
    const nodeList = this.els.nodeFiltersList;
    const edgeList = this.els.edgeFiltersList;
    if (!nodeList && !edgeList) return;
    if (nodeList) nodeList.textContent = '';
    if (edgeList) edgeList.textContent = '';
    this._filterRows.clear();
    this._filterByShortcut.clear();

    for (const f of GRAPH_FILTERS) {
      if (f.shortcut) {
        this._filterByShortcut.set(f.shortcut.toLowerCase(), f.id);
      }
      const target = f.scope === 'node' ? nodeList : edgeList;
      if (!target) continue;

      const lbl = document.createElement('label');
      lbl.className = 'help-toggle';

      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.dataset.filterId = f.id;
      lbl.appendChild(chk);

      if (f.shortcut) {
        const kbd = document.createElement('kbd');
        kbd.textContent = f.shortcut;
        lbl.appendChild(kbd);
      }

      const txt = document.createElement('span');
      txt.textContent = f.label;
      lbl.appendChild(txt);

      chk.addEventListener('change', () => {
        this.store.setFilter(f.id, chk.checked);
      });
      target.appendChild(lbl);
      this._filterRows.set(f.id, { filter: f, labelEl: lbl, inputEl: chk });
    }
  }

  _syncFiltersUI() {
    const doc = this.store.doc;
    for (const [id, row] of this._filterRows.entries()) {
      const avail = Boolean(doc && row.filter.isAvailable(doc));
      const checked = Boolean(doc && doc.view?.filters?.[id]);
      row.inputEl.disabled = !avail;
      row.inputEl.checked = checked;
      row.labelEl.classList.toggle('disabled', !avail);
      row.labelEl.title = avail
        ? `${row.filter.label}${row.filter.shortcut ? ` (${row.filter.shortcut})` : ''}`
        : row.filter.disabledHint;
    }
  }

  // --- Dropdown Menus & Popups ---
  _closeMenus() {
    this.els.fileMenu.classList.add('hidden');
    this.els.fileExamplesMenu.classList.add('hidden');
    this.els.exportMenu.classList.add('hidden');
    this.els.btnFile.setAttribute('aria-expanded', 'false');
    this.els.fileExamples.setAttribute('aria-expanded', 'false');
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

  openPopover(idx, sx, sy) {
    this.edgePopover.close({ commit: true });
    this.popover.open(idx, sx, sy);
  }

  openEdgePopover(i, j, sx, sy) {
    this.popover.close({ commit: true });
    this.edgePopover.open(i, j, sx, sy);
  }

  dismissPopups() {
    this.popover.close({ commit: true });
    this.edgePopover.close({ commit: true });
    this._closeMenus();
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

    const setExamplesOpen = open => {
      e.fileExamplesMenu.classList.toggle('hidden', !open);
      e.fileExamples.setAttribute('aria-expanded', open ? 'true' : 'false');
    };
    e.fileExamplesSub.addEventListener('mouseenter', () => setExamplesOpen(true));
    e.fileExamplesSub.addEventListener('mouseleave', () => setExamplesOpen(false));
    e.fileExamples.addEventListener('click', ev => {
      ev.stopPropagation();
      setExamplesOpen(e.fileExamplesMenu.classList.contains('hidden'));
    });
    e.fileExKitchenDir?.addEventListener('click', () => { this._closeMenus(); this.session.handleLoadKitchenDirected(); });
    e.fileExDirected?.addEventListener('click', () => { this._closeMenus(); this.session.handleLoadDirectedSample(); });
    e.fileExStarter.addEventListener('click', () => { this._closeMenus(); this.session.handleLoadStarter(); });
    e.fileExSample.addEventListener('click', () => { this._closeMenus(); this.session.handleLoadSample(); });

    e.btnWelcomeNew.addEventListener('click', () => this.session.startNewNetwork());
    e.btnLoadStarter.addEventListener('click', () => this.session.handleLoadKitchenDirected());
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
        this.showWhisper('Exported Excel workbook (.xlsx — Matrix, Links & Items)');
      } catch (err) {
        this.showWhisper(`Could not export Excel file: ${err.message}`, { isError: true });
      }
    });
    e.expCsv.addEventListener('click', () => {
      const doc = this.store.doc;
      if (!doc) return;
      exportCsv(doc, this.store.fileName);
      this.showWhisper('Exported CSV matrix');
    });
    e.expCsvLinks?.addEventListener('click', () => {
      const doc = this.store.doc;
      if (!doc) return;
      exportCsvLinks(doc, this.store.fileName);
      this.showWhisper('Exported CSV edge list (with direction & labels)');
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
    e.expPng.addEventListener('click', async () => {
      const doc = this.store.doc;
      if (!doc) return;
      try {
        await exportPng(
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
      } catch (err) {
        this.showWhisper(`Could not export PNG image: ${err.message}`, { isError: true });
      }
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

    // Bottom bar & Shortcuts File/Workspace controls
    e.scOpen?.addEventListener('click', () => this.session.handleOpenFile());
    e.scSave?.addEventListener('click', () => this.session.handleSave({ forceSaveAs: false }));
    e.scSaveAs?.addEventListener('click', () => this.session.handleSave({ forceSaveAs: true }));
    e.scPrint?.addEventListener('click', () => { if (this.store.doc) window.print(); });
    e.scUndo?.addEventListener('click', () => {
      if (this.store.undo()) this.showWhisper('Undid last change', { ms: 1600 });
    });
    e.chkSidebar?.addEventListener('change', () => {
      this.store.setUI({ sidebarOpen: e.chkSidebar.checked });
    });
    e.chkTable?.addEventListener('change', () => {
      if (e.chkTable.checked) this.store.setUI({ sidebarOpen: true, scoresOpen: true });
      else this.store.setUI({ scoresOpen: false });
    });
    e.chkControls?.addEventListener('change', () => {
      this.store.setUI({ controlsVisible: e.chkControls.checked });
    });

    // Display toggles (bottom bar + Help Nodes/Links/Explore columns)
    for (const binding of this._viewToggles) {
      for (const el of binding.els) {
        if (!el) continue;
        el.addEventListener('change', () => {
          const val = binding.invert ? !el.checked : el.checked;
          if (binding.key === 'showDirection') {
            this._setShowDirection(val);
          } else {
            this.store.setView({ [binding.key]: val });
          }
        });
      }
    }

    // Explore & Canvas actions
    e.btnResetLayout?.addEventListener('click', () => this._resetLayout());
    e.btnBarResetLayout?.addEventListener('click', () => this._resetLayout());
    e.btnUnpinAll.addEventListener('click', () => this._unpinAll());
    e.btnBarUnpinAll?.addEventListener('click', () => this._unpinAll());
    e.btnFit.addEventListener('click', () => this.canvasCtrl.fitToWindow());
    e.btnBarFit?.addEventListener('click', () => this.canvasCtrl.fitToWindow());
    e.btnSpotlight?.addEventListener('click', () => this.canvasCtrl.toggleSpotlight());
    e.btnSpotPrev?.addEventListener('click', () => this.canvasCtrl.stepSpotlight(-1));
    e.btnSpotNext?.addEventListener('click', () => this.canvasCtrl.stepSpotlight(1));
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
        const consume = () => { ev.preventDefault(); ev.stopPropagation(); };
        if (this.canvasCtrl.cancelActiveDrag()) { consume(); return; }
        if (this.dialogs.handleEscape()) { consume(); return; }
        if (this.store.runtime.popoverNodeIndex !== -1) { consume(); this.popover.close({ commit: false }); return; }
        if (this.store.runtime.popoverEdge) { consume(); this.edgePopover.close({ commit: false }); return; }
        if (
          !e.fileMenu.classList.contains('hidden') ||
          !e.exportMenu.classList.contains('hidden')
        ) {
          consume();
          this._closeMenus();
          return;
        }
        if (document.activeElement?.id === 'inspector-search' && this.store.query.length > 0) {
          consume();
          this.store.setQuery('');
          return;
        }
        if (!e.whisperLine.classList.contains('hidden')) { consume(); this.hideWhisper(); return; }
        if (this.canvasCtrl.clearSpotlight()) { consume(); return; }
        if (this.store.ui.helpOpen) { consume(); this.store.setUI({ helpOpen: false }); return; }
        if (this.store.query.trim().length > 0) { consume(); this.store.setQuery(''); return; }
        return;
      }

      if (this.dialogs.hasOpenModal()) return;

      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 's') {
        ev.preventDefault();
        this.dismissPopups();
        document.activeElement?.blur?.();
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

      // Silent manual Spotlight walk with Left/Right arrows (works anytime a study is open)
      if (k === 'arrowright' || k === 'arrowleft') {
        ev.preventDefault();
        this.canvasCtrl.stepSpotlight(k === 'arrowright' ? 1 : -1);
        return;
      }

      // Registry-driven filter shortcuts (e.g. I = Pinned only, F = Show Directed only)
      const filterId = this._filterByShortcut.get(k);
      if (filterId) {
        ev.preventDefault();
        this.store.setFilter(filterId);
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
        case 'k':
          ev.preventDefault();
          this.store.setView({ showEdgeLabels: doc.view.showEdgeLabels === false });
          break;
        case 'r':
          ev.preventDefault();
          this._setShowDirection(doc.view.showDirection === false);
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
        case 'u':
          ev.preventDefault();
          this._unpinAll();
          break;
        case 'a':
          ev.preventDefault();
          this.canvasCtrl.toggleSpotlight();
          break;
        case '0':
          ev.preventDefault();
          this._resetLayout();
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
