// Top/bottom chrome, File & Export menus, Help & Settings strip, whisper line,
// inline filename rename, drag-and-drop/paste, and OS-aware keyboard shortcuts.
// Self-contained widgets, modals, and async file orchestration live in widgets.js,
// dialogs.js, and session.js.

import { APP_CONFIG, PHYSICS_DEFAULTS } from './config.js';
import { getDirectedEdgeScore, getDirectedEdgeLabel, getEdgeScore } from './document.js';
import {
  GRAPH_FILTERS,
  edgePassesFilters,
  getActiveFilterIds,
  getEdgeDisplayScore,
} from './visuals.js';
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
import { LinkScrubber, NodePopover } from './widgets.js';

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
  constructor(store, renderer, canvasCtrl, dialogs, session, spotlightBell) {
    this.store = store;
    this.renderer = renderer;
    this.canvasCtrl = canvasCtrl;
    this.dialogs = dialogs;
    this.session = session;
    this.spotlightBell = spotlightBell;

    this.scrubber = new LinkScrubber(store);
    this.popover = new NodePopover(store);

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
      settingMaxNodeSize: document.getElementById('setting-max-node-size'),
      settingMaxNodeVal: document.getElementById('setting-max-node-val'),
      settingNodeSizeReset: document.getElementById('setting-node-size-reset'),
      bottomBar: document.getElementById('bottom-bar'),
      chkNodes: document.getElementById('chk-nodes'),
      chkEdges: document.getElementById('chk-edges'),
      chkLabels: document.getElementById('chk-labels'),
      chkDirection: document.getElementById('chk-direction'),
      btnFilters: document.getElementById('btn-filters'),
      filtersMenu: document.getElementById('filters-menu'),
      filtersList: document.getElementById('filters-list'),
      filtersFoot: document.getElementById('filters-foot'),
      filtersClear: document.getElementById('filters-clear'),
      btnUnpinAll: document.getElementById('btn-unpin-all'),
      btnFit: document.getElementById('btn-fit'),
      btnMute: document.getElementById('btn-mute'),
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
    this._buildFiltersMenu();
    this._syncPlatformLabels();
    this._bindToolbar();
    this._bindInlineTopRename();
    this._bindFileDropAndPaste();
    this._bindKeyboard();

    this.store.subscribe(ev => this._onStoreEvent(ev));
    this._syncUIChrome();
    this._syncFiltersUI();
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

    if (type === 'view-live') {
      this._syncSettingsUI();
      return;
    }

    if (type === 'runtime') {
      this._updateTopInfoText();
      this._syncSpotlightControls();
      if (this.store.runtime.popoverNodeIndex === -1 && this.popover.isOpen()) {
        this.popover.close({ commit: false });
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
    }

    if (type === 'structure' && this.store.runtime.popoverNodeIndex === -1) {
      this.popover.close({ commit: false });
    }

    this._syncDocChrome();
    if (type === 'load' || type === 'structure' || type === 'scores' || type === 'filter' || type === 'view') {
      this.scrubber.syncHistogram();
    }
    this.popover.sync();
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
    const { edgeLower, edgeUpper, showDirection } = doc.view;
    const dirOn = showDirection !== false;
    const mask = this.store.runtime.visibleMask;
    const top = [];
    for (const link of node.links) {
      const proxy = { score: link.score, ab: link.outScore, ba: link.inScore, label: link.label };
      if (!edgePassesFilters(doc, proxy)) continue;
      const eff = getEdgeDisplayScore(proxy, dirOn);
      if (eff <= 0 || eff < edgeLower || eff > edgeUpper) continue;
      if (mask && !mask[link.target]) continue;
      const targetName = doc.nodes[link.target].label;
      if (dirOn && doc.hasDirectionalEdges) {
        const outS = link.outScore ?? link.score;
        const inS = link.inScore ?? link.score;
        const arrow = Math.abs(outS - inS) <= 1e-4 ? '—' : (outS > inS ? '→' : '←');
        const lbl = link.label || '';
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

    const canSwitchSym = Boolean(doc.isAsymmetric && doc.rawMatrix);
    e.symmetrySelect.classList.toggle('hidden', !canSwitchSym);
    if (canSwitchSym) e.symmetrySelect.value = doc.symmetryMode || 'average';

    e.chkNodes.checked = v.showNodes;
    e.chkEdges.checked = v.showEdges;
    e.chkLabels.checked = v.showLabels;
    if (e.chkDirection) e.chkDirection.checked = v.showDirection !== false;

    const hasPinned = this.store.model.pinned.length > 0;
    e.btnUnpinAll.disabled = !hasPinned;
    this._syncFiltersUI();

    document.body.classList.toggle('twilight', v.twilight);
    this.scrubber.sync();
    this._syncSettingsUI();
  }

  _buildFiltersMenu() {
    const list = this.els.filtersList;
    if (!list) return;
    list.textContent = '';
    this._filterRows.clear();

    const groups = [
      { scope: 'node', title: 'Items' },
      { scope: 'edge', title: 'Links' },
    ];
    for (const group of groups) {
      const items = GRAPH_FILTERS.filter(f => f.scope === group.scope);
      if (items.length === 0) continue;
      const hdr = document.createElement('div');
      hdr.className = 'filters-section-label';
      hdr.textContent = group.title;
      list.appendChild(hdr);

      for (const f of items) {
        const lbl = document.createElement('label');
        lbl.className = 'filter-option';
        lbl.setAttribute('role', 'menuitemcheckbox');

        const main = document.createElement('span');
        main.className = 'filter-option-main';
        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.dataset.filterId = f.id;
        const txt = document.createElement('span');
        txt.textContent = f.label;
        main.append(chk, txt);
        lbl.appendChild(main);

        if (f.shortcut) {
          const key = document.createElement('span');
          key.className = 'menu-key';
          key.textContent = f.shortcut;
          lbl.appendChild(key);
        }

        chk.addEventListener('change', () => {
          this.store.setFilter(f.id, chk.checked);
        });
        list.appendChild(lbl);
        this._filterRows.set(f.id, { filter: f, labelEl: lbl, inputEl: chk });
      }
    }
  }

  _syncFiltersUI() {
    const doc = this.store.doc;
    const e = this.els;
    if (!e.btnFilters) return;
    const activeIds = doc ? getActiveFilterIds(doc) : [];
    const count = activeIds.length;

    e.btnFilters.disabled = !doc;
    e.btnFilters.classList.toggle('active', count > 0);
    e.btnFilters.textContent = count > 0 ? `Filters · ${count} ▾` : 'Filters ▾';
    e.filtersFoot?.classList.toggle('hidden', count === 0);

    for (const [id, row] of this._filterRows.entries()) {
      const avail = Boolean(doc && row.filter.isAvailable(doc));
      const checked = Boolean(doc && doc.view?.filters?.[id]);
      row.inputEl.disabled = !avail;
      row.inputEl.checked = checked;
      row.labelEl.classList.toggle('disabled', !avail);
      row.labelEl.setAttribute('aria-checked', checked ? 'true' : 'false');
      row.labelEl.title = avail
        ? `${row.filter.label}${row.filter.shortcut ? ` (${row.filter.shortcut})` : ''}`
        : row.filter.disabledHint;
    }
  }

  _syncSettingsUI() {
    const e = this.els;
    if (!e.settingMinNodeSize) return;
    const doc = this.store.doc;
    const minVal = doc ? (doc.view.minNodeSize ?? PHYSICS_DEFAULTS.minNodeSize) : PHYSICS_DEFAULTS.minNodeSize;
    const maxVal = doc ? (doc.view.maxNodeSize ?? PHYSICS_DEFAULTS.maxNodeSize) : PHYSICS_DEFAULTS.maxNodeSize;

    e.settingMinNodeSize.disabled = !doc;
    e.settingMinNodeSize.value = String(minVal);
    if (e.settingMinNodeVal) e.settingMinNodeVal.textContent = `${minVal}px`;

    if (e.settingMaxNodeSize) {
      e.settingMaxNodeSize.disabled = !doc;
      e.settingMaxNodeSize.value = String(maxVal);
    }
    if (e.settingMaxNodeVal) e.settingMaxNodeVal.textContent = `${maxVal}px`;

    const isDefault = minVal === PHYSICS_DEFAULTS.minNodeSize && maxVal === PHYSICS_DEFAULTS.maxNodeSize;
    e.settingNodeSizeReset?.classList.toggle('hidden', !doc || isDefault);
  }

  // --- Dropdown Menus & Popups ---
  _closeMenus() {
    this.els.fileMenu.classList.add('hidden');
    this.els.fileExamplesMenu.classList.add('hidden');
    this.els.exportMenu.classList.add('hidden');
    this.els.filtersMenu?.classList.add('hidden');
    this.els.btnFile.setAttribute('aria-expanded', 'false');
    this.els.fileExamples.setAttribute('aria-expanded', 'false');
    this.els.btnExport.setAttribute('aria-expanded', 'false');
    this.els.btnFilters?.setAttribute('aria-expanded', 'false');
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
    this.popover.open(idx, sx, sy);
  }

  dismissPopups() {
    this.popover.close({ commit: true });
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
    e.btnLoadStarter.addEventListener('click', () => this.session.handleLoadStarter());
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
    e.chkDirection?.addEventListener('change', () => {
      const next = e.chkDirection.checked;
      this.store.setView({ showDirection: next });
      this.showWhisper(
        next ? 'Showing edge directionality' : 'Directionality hidden — showing Simple averaged view',
        { ms: 2200 }
      );
    });
    e.btnFilters?.addEventListener('click', ev => {
      ev.stopPropagation();
      this._toggleMenu(e.filtersMenu, e.btnFilters);
    });
    e.filtersMenu?.addEventListener('click', ev => {
      ev.stopPropagation();
    });
    e.filtersClear?.addEventListener('click', () => {
      this.store.clearFilters();
      this.showWhisper('Cleared all filters', { ms: 1600 });
    });
    e.btnUnpinAll.addEventListener('click', () => this.store.unpinAll());
    e.btnFit.addEventListener('click', () => this.canvasCtrl.fitToWindow());
    e.btnMute?.addEventListener('click', () => {
      this.spotlightBell?.toggleMuted();
      this._syncSpotlightControls();
    });

    e.settingMinNodeSize?.addEventListener('input', () => {
      if (!this.store.doc) return;
      this.store.setView({ minNodeSize: Number(e.settingMinNodeSize.value) }, { markDirty: false, live: true });
    });
    e.settingMinNodeSize?.addEventListener('change', () => {
      if (!this.store.doc) return;
      this.store.setView({ minNodeSize: Number(e.settingMinNodeSize.value) }, { markDirty: true });
    });
    e.settingMaxNodeSize?.addEventListener('input', () => {
      if (!this.store.doc) return;
      this.store.setView({ maxNodeSize: Number(e.settingMaxNodeSize.value) }, { markDirty: false, live: true });
    });
    e.settingMaxNodeSize?.addEventListener('change', () => {
      if (!this.store.doc) return;
      this.store.setView({ maxNodeSize: Number(e.settingMaxNodeSize.value) }, { markDirty: true });
    });
    e.settingNodeSizeReset?.addEventListener('click', () => {
      if (!this.store.doc) return;
      this.store.setView(
        { minNodeSize: PHYSICS_DEFAULTS.minNodeSize, maxNodeSize: PHYSICS_DEFAULTS.maxNodeSize },
        { markDirty: true }
      );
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
        const consume = () => { ev.preventDefault(); ev.stopPropagation(); };
        if (this.dialogs.handleEscape()) { consume(); return; }
        if (this.store.runtime.popoverNodeIndex !== -1) { consume(); this.popover.close({ commit: false }); return; }
        if (
          !e.fileMenu.classList.contains('hidden') ||
          !e.exportMenu.classList.contains('hidden') ||
          (e.filtersMenu && !e.filtersMenu.classList.contains('hidden'))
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
        case 'r':
          ev.preventDefault();
          {
            const nextDir = doc.view.showDirection === false;
            this.store.setView({ showDirection: nextDir });
            this.showWhisper(
              nextDir ? 'Showing edge directionality' : 'Directionality hidden — showing Simple averaged view',
              { ms: 2200 }
            );
          }
          break;
        case 'i':
          ev.preventDefault();
          this.store.setFilter('pinnedNodes');
          break;
        case 'f':
          ev.preventDefault();
          this.store.setFilter('directedLinks');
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
