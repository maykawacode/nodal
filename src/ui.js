// Main UI & interaction controller for Nodal.
// Keeps Canvas2D/Verlet running at 60fps with minimal DOM updates.

import { APP_CONFIG, NODE_COLOR_SWATCHES } from './config.js';
import { VerletEngine, ShakeDetector } from './physics.js';
import {
  createDocumentFromMatrixText,
  createBlankDocument,
  applySymmetryMode,
  serializeDocument,
  deserializeDocument,
  queryInspectorNeighbors,
} from './document.js';
import { HistoryStack } from './history.js';
import {
  supportsInPlaceSaving,
  openLocalFile,
  saveProjectFile,
  clearActiveHandle,
  writeRecoverySnapshot,
  readRecoverySnapshot,
  downloadBlob,
  suggestProjectFilename,
} from './file-io.js';
import { CanvasRenderer } from './renderer.js';
import { SpotlightBell } from './sound.js';
import { exportSvg, exportPng, exportCsv, exportBlankTemplateCsv } from './exporter.js';
import {
  STARTER_DATASET_NAME,
  STARTER_DATASET_CSV,
  SAMPLE_DATASET_NAME,
  SAMPLE_DATASET_CSV,
} from './sample-data.js';
import { ScoreEditor } from './editor.js';

export function bootApp() {
  document.title = APP_CONFIG.name;

  const canvas = document.getElementById('graph-canvas');
  const renderer = new CanvasRenderer(canvas);
  const physics = new VerletEngine();
  const shakeDetector = new ShakeDetector();
  const history = new HistoryStack(40);
  const spotlightBell = new SpotlightBell();

  // DOM references
  const els = {
    dirtyDot: document.getElementById('dirty-dot'),
    infoText: document.getElementById('info-text'),
    symmetrySelect: document.getElementById('symmetry-select'),
    btnNew: document.getElementById('btn-new'),
    btnOpen: document.getElementById('btn-open'),
    btnEdit: document.getElementById('btn-edit'),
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
    inspector: document.getElementById('inspector'),
    inspectorSearch: document.getElementById('inspector-search'),
    btnUnlockAll: document.getElementById('btn-unlock-all'),
    lockedList: document.getElementById('locked-list'),
    linkedSection: document.getElementById('linked-section'),
    linkedHeading: document.getElementById('linked-heading'),
    linkedList: document.getElementById('linked-list'),
    allItemsList: document.getElementById('all-items-list'),
    helpOverlay: document.getElementById('help-overlay'),
    bottomBar: document.getElementById('bottom-bar'),
    chkNodes: document.getElementById('chk-nodes'),
    chkEdges: document.getElementById('chk-edges'),
    chkLabels: document.getElementById('chk-labels'),
    scrubberLowVal: document.getElementById('scrubber-low-val'),
    scrubberHighVal: document.getElementById('scrubber-high-val'),
    scrubberTrack: document.getElementById('scrubber-track'),
    scrubberBand: document.getElementById('scrubber-band'),
    scrubberLowHandle: document.getElementById('scrubber-low-handle'),
    scrubberHighHandle: document.getElementById('scrubber-high-handle'),
    btnLockAll: document.getElementById('btn-lock-all'),
    btnFit: document.getElementById('btn-fit'),
    btnTwilight: document.getElementById('btn-twilight'),
    btnAnimate: document.getElementById('btn-animate'),
    onboardingStrip: document.getElementById('onboarding-strip'),
    onboardingEdit: document.getElementById('onboarding-edit'),
    onboardingDismiss: document.getElementById('onboarding-dismiss'),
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
    toast: document.getElementById('toast'),
  };

  els.welcomeTitle.textContent = APP_CONFIG.name;
  els.btnSave.textContent = supportsInPlaceSaving ? 'Save' : 'Save Copy';

  // Application state
  let doc = null;
  let displayFileName = '';
  let dirty = false;
  let showInspector = false;
  let showControls = true;
  let showHelp = false;
  let recoveryTimer = null;
  let toastTimer = null;

  const runtime = {
    draggingIndex: -1,
    dragMoved: false,
    dragStartX: 0,
    dragStartY: 0,
    dragWasLocked: false,
    hoveredIndex: -1,
    inspectorHoverIndex: -1,
    panning: false,
    shookDuringPan: false,
    panStartX: 0,
    panStartY: 0,
    panOriginX: 0,
    panOriginY: 0,
    spaceDown: false,
    animating: false,
    animateIndex: -1,
    animateTick: 0,
    popoverNodeIndex: -1,
    editorFocusIndex: -1,
    editorPairIndex: -1,
    movedWhilePinned: new Set(),
  };

  // --- Studio Confirm Dialog ---
  let pendingConfirmAction = null;

  function openConfirmDialog({ title, message, okLabel = 'Continue', onConfirm }) {
    els.confirmTitle.textContent = title;
    els.confirmMessage.textContent = message;
    els.confirmOk.textContent = okLabel;
    pendingConfirmAction = onConfirm;
    els.confirmOverlay.classList.remove('hidden');
    els.confirmOk.focus();
  }

  function closeConfirmDialog() {
    pendingConfirmAction = null;
    els.confirmOverlay.classList.add('hidden');
  }

  els.confirmCancel.addEventListener('click', closeConfirmDialog);
  els.confirmOverlay.addEventListener('click', e => {
    if (e.target === els.confirmOverlay) closeConfirmDialog();
  });
  els.confirmOk.addEventListener('click', () => {
    const action = pendingConfirmAction;
    closeConfirmDialog();
    action?.();
  });

  // --- In-App Score Editor (<=20 items, live-linked to Verlet physics) ---
  const scoreEditor = new ScoreEditor({
    getDoc: () => doc,
    getSpawnPosition: nextIndex => {
      const b = physics.getBounds();
      const angle = nextIndex * 2.399963229728653;
      const dist = Math.max(90, Math.min(200, b.diameter * 0.45 + 60));
      return {
        x: b.cx + Math.cos(angle) * dist,
        y: b.cy + Math.sin(angle) * dist,
      };
    },
    onBeforeMutateStructure: () => {
      if (!doc) return;
      physics.syncToNodes(doc.nodes);
    },
    onMutateStructure: () => {
      if (!doc) return;
      runtime.draggingIndex = -1;
      runtime.hoveredIndex = -1;
      runtime.inspectorHoverIndex = -1;
      if (runtime.animateIndex >= doc.nodes.length) runtime.animateIndex = -1;
      closePopover();
      physics.load(doc.nodes, doc.edges);
      syncPhysicsLocks();
      recordHistory();
      syncChromeFromDoc();
      renderInspector();
      markDirty();
    },
    onMutateScore: (i, j, score) => {
      if (!doc) return;
      physics.updateEdgeScore(i, j, score);
      const pairKey = `score:${Math.min(i, j)}:${Math.max(i, j)}`;
      recordHistory(pairKey);
      syncChromeFromDoc();
      renderInspector();
      markDirty();
    },
    onMutateMeta: coalesceKey => {
      if (!doc) return;
      recordHistory(coalesceKey || null);
      syncChromeFromDoc();
      renderInspector();
      markDirty();
    },
    onFocusChange: (focusIdx, pairIdx) => {
      runtime.editorFocusIndex = focusIdx;
      runtime.editorPairIndex = pairIdx;
    },
    onOpenChange: isOpen => {
      els.btnEdit.classList.toggle('active', isOpen);
      scoreEditor.setUndoEnabled(history.canUndo());
    },
    canUndo: () => history.canUndo(),
    onUndo: () => handleUndo(),
    onFit: () => fitToWindow(),
    onExportCsv: () => {
      if (!doc) return;
      exportCsv(doc, displayFileName);
      showToast('Exported CSV table');
    },
    onDownloadTemplate: () => {
      exportBlankTemplateCsv();
      showToast('Downloaded blank CSV template (nodal-template.csv)');
    },
    onNewNetwork: () => requestNewNetwork(),
    onToast: msg => showToast(msg),
  });

  // --- History (Undo / Redo) helpers ---
  function recordHistory(coalesceKey = null) {
    if (!doc) return;
    physics.syncToNodes(doc.nodes);
    history.push(serializeDocument(doc), { coalesceKey });
    scoreEditor.setUndoEnabled(history.canUndo());
  }

  function applyHistorySnapshot(snapshot, label) {
    if (!snapshot || !doc) return;
    const prevCam = { zoom: doc.view.zoom, xpan: doc.view.xpan, ypan: doc.view.ypan };
    const restored = deserializeDocument(snapshot, displayFileName);
    restored.view.zoom = prevCam.zoom;
    restored.view.xpan = prevCam.xpan;
    restored.view.ypan = prevCam.ypan;
    doc = restored;
    runtime.draggingIndex = -1;
    runtime.hoveredIndex = -1;
    runtime.inspectorHoverIndex = -1;
    runtime.movedWhilePinned.clear();
    if (runtime.animateIndex >= doc.nodes.length) runtime.animateIndex = -1;
    closePopover();
    physics.load(doc.nodes, doc.edges);
    syncPhysicsLocks();
    syncChromeFromDoc();
    renderInspector();
    scoreEditor.refresh();
    scoreEditor.setUndoEnabled(history.canUndo());
    markDirty();
    showToast(label, 1600);
  }

  function handleUndo() {
    const snap = history.undo();
    if (snap) applyHistorySnapshot(snap, 'Undid last change');
  }

  function handleRedo() {
    const snap = history.redo();
    if (snap) applyHistorySnapshot(snap, 'Redid change');
  }

  // --- Toast helper ---
  function showToast(msg, ms = 2600) {
    els.toast.textContent = msg;
    els.toast.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('visible'), ms);
  }

  // --- Dirty / Recovery helpers ---
  function markDirty() {
    if (!doc) return;
    dirty = true;
    els.dirtyDot.classList.remove('hidden');
    scheduleRecoverySave();
  }

  function clearDirty() {
    dirty = false;
    els.dirtyDot.classList.add('hidden');
    scheduleRecoverySave();
  }

  function scheduleRecoverySave() {
    clearTimeout(recoveryTimer);
    if (!doc) return;
    recoveryTimer = setTimeout(() => {
      if (!doc) return;
      physics.syncToNodes(doc.nodes);
      writeRecoverySnapshot(serializeDocument(doc), displayFileName, dirty);
    }, 600);
  }

  window.addEventListener('pagehide', () => {
    if (!doc) return;
    physics.syncToNodes(doc.nodes);
    writeRecoverySnapshot(serializeDocument(doc), displayFileName, dirty);
  });

  window.addEventListener('beforeunload', e => {
    if (dirty && doc) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  // --- Sync physics locks from doc ---
  function syncPhysicsLocks() {
    if (!doc) return;
    const freezeAll = doc.view.lockAll;
    for (let i = 0; i < doc.nodes.length; i++) {
      const shouldLock = freezeAll || doc.nodes[i].locked || i === runtime.draggingIndex;
      physics.setNodeLock(i, shouldLock);
    }
  }

  // --- Load a document into the live workspace ---
  function loadDocument(nextDoc, fileName, { warmStart = true, isDirty = false } = {}) {
    doc = nextDoc;
    displayFileName = fileName || nextDoc.sourceFileName || 'Untitled';
    runtime.draggingIndex = -1;
    runtime.hoveredIndex = -1;
    runtime.inspectorHoverIndex = -1;
    runtime.animating = false;
    runtime.animateIndex = -1;
    runtime.movedWhilePinned.clear();
    closePopover();

    const hadPositions = doc.nodes.every(n => Number.isFinite(n.x) && Number.isFinite(n.y));
    physics.load(doc.nodes, doc.edges);
    syncPhysicsLocks();

    // Pre-settle freshly imported CSV graphs so the user immediately sees clusters forming
    if (!hadPositions && warmStart) {
      const steps = doc.nodes.length <= 60 ? 55 : 25;
      for (let s = 0; s < steps; s++) physics.step({ cool: false });
      physics.recenter();
      doc.view.zoom = renderer.computeFitZoom(physics, 150);
      doc.view.xpan = 0;
      doc.view.ypan = 0;
    }

    dirty = isDirty;
    els.welcomeOverlay.classList.add('hidden');
    hideOnboardingStrip();
    els.btnEdit.disabled = false;
    els.btnSave.disabled = false;
    els.btnExport.disabled = false;

    syncChromeFromDoc();
    renderInspector();
    physics.syncToNodes(doc.nodes);
    history.reset(serializeDocument(doc));
    scoreEditor.refresh();
    scoreEditor.setUndoEnabled(false);
    scheduleRecoverySave();
  }

  function updateTopInfoText() {
    if (!doc) return;
    const hoverIdx = runtime.hoveredIndex;
    if (hoverIdx >= 0 && hoverIdx < doc.nodes.length) {
      const node = doc.nodes[hoverIdx];
      const links = node.degree || 0;
      const pinVerb = node.locked ? 'unpin' : 'pin';
      els.infoText.textContent =
        `${node.label}  —  ${links} ${links === 1 ? 'link' : 'links'}  ·  Double-click to ${pinVerb}  ·  Right-click to style`;
      return;
    }
    const titlePart = doc.title ? `  —  ${doc.title}` : '';
    els.infoText.textContent = `${displayFileName}  —  ${doc.nodes.length} items${titlePart}`;
  }

  function syncChromeFromDoc() {
    if (!doc) return;
    const v = doc.view;

    els.dirtyDot.classList.toggle('hidden', !dirty);
    updateTopInfoText();

    // Show symmetry selector only when an asymmetric CSV with rawMatrix is active
    const canSwitchSym = Boolean(doc.isAsymmetric && doc.rawMatrix);
    els.symmetrySelect.classList.toggle('hidden', !canSwitchSym);
    if (canSwitchSym) els.symmetrySelect.value = doc.symmetryMode || 'average';

    els.chkNodes.checked = v.showNodes;
    els.chkEdges.checked = v.showEdges;
    els.chkLabels.checked = v.showLabels;

    els.btnLockAll.classList.toggle('active', v.lockAll);
    els.btnTwilight.classList.toggle('active', v.twilight);
    els.btnAnimate.classList.toggle('active', runtime.animating);
    document.body.classList.toggle('twilight', v.twilight);

    updateScrubberUI();
  }

  function updateScrubberUI() {
    if (!doc) return;
    const lo = doc.view.edgeLower;
    const hi = doc.view.edgeUpper;
    els.scrubberLowVal.textContent = lo.toFixed(2);
    els.scrubberHighVal.textContent = hi.toFixed(2);
    els.scrubberLowHandle.style.left = `${lo * 100}%`;
    els.scrubberHighHandle.style.left = `${hi * 100}%`;
    els.scrubberBand.style.left = `${lo * 100}%`;
    els.scrubberBand.style.width = `${Math.max(0, (hi - lo) * 100)}%`;
  }

  // --- Inspector Drawer ---
  function renderInspector() {
    if (!doc) return;
    const query = els.inspectorSearch.value.trim().toLowerCase();
    const lockedIndices = [];
    for (let i = 0; i < doc.nodes.length; i++) {
      if (doc.nodes[i].locked) lockedIndices.push(i);
    }

    // 1. Pinned items
    els.btnUnlockAll.classList.toggle('hidden', lockedIndices.length === 0);
    els.lockedList.innerHTML = '';
    if (lockedIndices.length === 0) {
      els.lockedList.innerHTML = '<li class="inspector-empty">Double-click an item on the map to pin it and see its connections</li>';
    } else {
      for (const idx of lockedIndices) {
        els.lockedList.appendChild(makeInspectorRow(idx, null, true));
      }
    }

    // 2. Linked neighbors of pinned items (Linked to Any vs Shared by All)
    if (lockedIndices.length > 0) {
      els.linkedSection.classList.remove('hidden');
      els.linkedHeading.textContent = doc.view.commonOnly
        ? 'Shared by All Pinned'
        : 'Linked to Any Pinned';
      const neighbors = queryInspectorNeighbors(doc, lockedIndices)
        .filter(item => !query || doc.nodes[item.index].label.toLowerCase().includes(query));

      els.linkedList.innerHTML = '';
      if (neighbors.length === 0) {
        els.linkedList.innerHTML = '<li class="inspector-empty">No linked items in this strength range</li>';
      } else {
        for (const item of neighbors) {
          els.linkedList.appendChild(makeInspectorRow(item.index, item.score, false));
        }
      }
    } else {
      els.linkedSection.classList.add('hidden');
    }

    // 3. Find other items (alphabetical)
    const lockedSet = new Set(lockedIndices);
    const others = doc.nodes
      .map((n, idx) => ({ idx, label: n.label }))
      .filter(o => !lockedSet.has(o.idx) && (!query || o.label.toLowerCase().includes(query)))
      .sort((a, b) => a.label.localeCompare(b.label));

    els.allItemsList.innerHTML = '';
    if (others.length === 0) {
      els.allItemsList.innerHTML = '<li class="inspector-empty">No matching items</li>';
    } else {
      for (const o of others) {
        els.allItemsList.appendChild(makeInspectorRow(o.idx, null, false));
      }
    }
  }

  function makeInspectorRow(idx, score, isLocked) {
    const node = doc.nodes[idx];
    const li = document.createElement('li');
    li.className = 'inspector-item';

    const left = document.createElement('span');
    left.className = 'inspector-item-left';

    const dot = document.createElement('span');
    dot.className = 'swatch-dot';
    dot.style.background = node.customColor || node.autoColor;

    const lbl = document.createElement('span');
    lbl.className = 'inspector-label';
    lbl.textContent = node.label;
    lbl.title = node.label;

    left.appendChild(dot);
    left.appendChild(lbl);
    li.appendChild(left);

    if (score !== null) {
      const sc = document.createElement('span');
      sc.className = 'inspector-score';
      sc.textContent = score.toFixed(2);
      li.appendChild(sc);
    }

    const editBtn = document.createElement('button');
    editBtn.className = 'inspector-edit-btn';
    editBtn.textContent = '✎';
    editBtn.title = 'Rename or recolor';
    editBtn.addEventListener('click', e => {
      e.stopPropagation();
      const pos = renderer.worldToScreen(physics.x[idx], physics.y[idx], doc.view);
      openPopover(idx, Math.max(250, pos.x), Math.max(50, pos.y));
    });
    li.appendChild(editBtn);

    li.addEventListener('mouseenter', () => { runtime.inspectorHoverIndex = idx; });
    li.addEventListener('mouseleave', () => {
      if (runtime.inspectorHoverIndex === idx) runtime.inspectorHoverIndex = -1;
    });
    li.addEventListener('click', () => {
      toggleSingleNodeLock(idx, !isLocked);
    });

    return li;
  }

  function toggleSingleNodeLock(idx, forceState = null) {
    if (!doc) return;
    const node = doc.nodes[idx];
    const nextLocked = forceState !== null ? forceState : !node.locked;
    node.locked = nextLocked;
    syncPhysicsLocks();
    if (!nextLocked && runtime.movedWhilePinned.delete(idx)) {
      physics.wake(1.0);
    }
    recordHistory();
    markDirty();
    renderInspector();
    scoreEditor.refresh();
    updateTopInfoText();
  }

  // --- Inline Node Popover (Rename + Custom Color) ---
  function openPopover(idx, sx, sy) {
    if (!doc || idx < 0) return;
    runtime.popoverNodeIndex = idx;
    const node = doc.nodes[idx];
    els.popoverName.value = node.label;
    els.popoverLock.textContent = node.locked ? 'Unpin Item' : 'Pin Item';

    els.popoverSwatches.innerHTML = '';
    for (const color of NODE_COLOR_SWATCHES) {
      const b = document.createElement('button');
      b.className = 'swatch-btn' + (node.customColor === color ? ' selected' : '');
      b.style.background = color;
      b.title = color;
      b.addEventListener('click', () => {
        node.customColor = color;
        recordHistory();
        markDirty();
        renderInspector();
        scoreEditor.refresh();
        openPopover(idx, sx, sy);
      });
      els.popoverSwatches.appendChild(b);
    }

    const autoBtn = document.createElement('button');
    autoBtn.className = 'swatch-auto';
    autoBtn.textContent = 'Auto';
    autoBtn.title = 'Reset to automatic importance color';
    autoBtn.addEventListener('click', () => {
      node.customColor = null;
      recordHistory();
      markDirty();
      renderInspector();
      scoreEditor.refresh();
      openPopover(idx, sx, sy);
    });
    els.popoverSwatches.appendChild(autoBtn);

    els.nodePopover.classList.remove('hidden');
    const popW = 224;
    const popH = 165;
    const left = Math.max(10, Math.min(window.innerWidth - popW - 10, sx + 14));
    const top = Math.max(44, Math.min(window.innerHeight - popH - 48, sy - 20));
    els.nodePopover.style.left = `${left}px`;
    els.nodePopover.style.top = `${top}px`;
    els.popoverName.focus();
    els.popoverName.select();
  }

  function closePopover() {
    runtime.popoverNodeIndex = -1;
    els.nodePopover.classList.add('hidden');
  }

  els.popoverName.addEventListener('input', () => {
    if (!doc || runtime.popoverNodeIndex < 0) return;
    const val = els.popoverName.value.trim();
    if (val) {
      doc.nodes[runtime.popoverNodeIndex].label = val;
      recordHistory(`popname:${runtime.popoverNodeIndex}`);
      markDirty();
      renderInspector();
      scoreEditor.refresh();
      updateTopInfoText();
    }
  });

  els.popoverName.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === 'Escape') closePopover();
  });

  els.popoverLock.addEventListener('click', () => {
    if (!doc || runtime.popoverNodeIndex < 0) return;
    toggleSingleNodeLock(runtime.popoverNodeIndex);
    els.popoverLock.textContent = doc.nodes[runtime.popoverNodeIndex].locked
      ? 'Unpin Item'
      : 'Pin Item';
  });

  els.popoverClose.addEventListener('click', closePopover);

  // --- File Opening, Saving & Importing ---
  async function handleOpenFile() {
    const picked = await openLocalFile();
    if (!picked) return;
    try {
      if (picked.isProject) {
        const loaded = deserializeDocument(picked.text, picked.name);
        loadDocument(loaded, picked.name, { warmStart: false, isDirty: false });
        showToast(`Opened ${picked.name}`);
      } else {
        clearActiveHandle();
        const loaded = createDocumentFromMatrixText(picked.text, picked.name, 'average');
        loadDocument(loaded, picked.name, { warmStart: true, isDirty: true });
        showToast(
          loaded.isAsymmetric
            ? `Opened ${picked.name} (${loaded.nodes.length} items, paired scores averaged)`
            : `Opened ${picked.name} (${loaded.nodes.length} items)`
        );
      }
    } catch (err) {
      showToast(`Could not open file: ${err.message}`, 4200);
    }
  }

  async function handleSave({ forceSaveAs = false } = {}) {
    if (!doc) return;
    physics.syncToNodes(doc.nodes);
    const json = serializeDocument(doc);
    const res = await saveProjectFile(json, displayFileName, { forceSaveAs });
    if (res.mode === 'saved') {
      displayFileName = res.fileName;
      clearDirty();
      syncChromeFromDoc();
      showToast(`Saved ${res.fileName}`);
    } else if (res.mode === 'downloaded') {
      // Honest browser download semantics (never mark in-place saved)
      showToast(`Download started — ${res.fileName}`);
    }
  }

  function showOnboardingStrip(canEditMatrix) {
    els.onboardingEdit.classList.toggle('hidden', !canEditMatrix);
    els.onboardingStrip.classList.remove('hidden');
  }

  function hideOnboardingStrip() {
    els.onboardingStrip.classList.add('hidden');
  }

  function handleLoadStarter() {
    clearActiveHandle();
    const starterDoc = createDocumentFromMatrixText(STARTER_DATASET_CSV, STARTER_DATASET_NAME, 'average');
    loadDocument(starterDoc, STARTER_DATASET_NAME, { warmStart: true, isDirty: false });
    showOnboardingStrip(true);
    showToast('Loaded Kitchen Staples (8 items) — click Edit to tweak any score');
  }

  function handleLoadSample() {
    clearActiveHandle();
    const sampleDoc = createDocumentFromMatrixText(SAMPLE_DATASET_CSV, SAMPLE_DATASET_NAME, 'average');
    loadDocument(sampleDoc, SAMPLE_DATASET_NAME, { warmStart: true, isDirty: false });
    showOnboardingStrip(false);
    showToast(`Loaded example: ${SAMPLE_DATASET_NAME} (32 activities)`);
  }

  function startNewNetwork() {
    clearActiveHandle();
    hideOnboardingStrip();
    const blank = createBlankDocument('');
    loadDocument(blank, 'Untitled', { warmStart: true, isDirty: false });
    scoreEditor.open();
    scoreEditor.focusFirstItem();
    showToast('Started blank matrix — type item names and scores (0 to 1)');
  }

  function requestNewNetwork() {
    if (doc && dirty) {
      openConfirmDialog({
        title: 'Start a new network?',
        message: `Unsaved changes to "${displayFileName}" will be replaced with a blank editable network.`,
        okLabel: 'Start New',
        onConfirm: startNewNetwork,
      });
    } else {
      startNewNetwork();
    }
  }

  // --- Viewport Controls ---
  function fitToWindow() {
    if (!doc) return;
    physics.recenter();
    doc.view.zoom = renderer.computeFitZoom(physics, 150);
    doc.view.xpan = 0;
    doc.view.ypan = 0;
    markDirty();
  }

  function zoomAroundScreenPoint(factor, sx, sy) {
    if (!doc) return;
    const before = renderer.screenToWorld(sx, sy, doc.view);
    const nextZoom = Math.max(0.12, Math.min(6.0, doc.view.zoom * factor));
    doc.view.zoom = nextZoom;
    doc.view.xpan = sx - renderer.width * 0.5 - before.x * nextZoom;
    doc.view.ypan = sy - renderer.height * 0.5 - before.y * nextZoom;
  }

  function toggleLockAll() {
    if (!doc) return;
    doc.view.lockAll = !doc.view.lockAll;
    syncPhysicsLocks();
    if (!doc.view.lockAll && runtime.movedWhilePinned.size > 0) {
      runtime.movedWhilePinned.clear();
      physics.wake(1.0);
    }
    syncChromeFromDoc();
    markDirty();
  }

  function toggleAnimate() {
    if (!doc) return;
    runtime.animating = !runtime.animating;
    runtime.animateIndex = runtime.animating ? 0 : -1;
    runtime.animateTick = 0;
    if (runtime.animating && doc.nodes.length > 0) {
      spotlightBell.unlock();
      spotlightBell.ring(doc.nodes[0], doc);
    }
    syncChromeFromDoc();
  }

  function toggleInspectorPanel() {
    showInspector = !showInspector;
    els.inspector.classList.toggle('open', showInspector);
    els.btnInspector.classList.toggle('active', showInspector);
  }

  function toggleControlsBar() {
    showControls = !showControls;
    els.bottomBar.classList.toggle('collapsed', !showControls);
    els.inspector.classList.toggle('bar-hidden', !showControls);
    els.helpOverlay.classList.toggle('bar-hidden', !showControls);
    els.btnControls.classList.toggle('active', showControls);
  }

  function toggleHelpOverlay() {
    showHelp = !showHelp;
    els.helpOverlay.classList.toggle('hidden', !showHelp);
    els.btnHelp.classList.toggle('active', showHelp);
  }

  // --- Dual-Handle Strength Scrubber ---
  let scrubMode = null; // 'low' | 'high' | 'band'
  let scrubStartVal = 0;
  let scrubStartLo = 0;
  let scrubStartHi = 1;

  function clientXToUnit(clientX) {
    const rect = els.scrubberTrack.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
  }

  els.scrubberLowHandle.addEventListener('pointerdown', e => {
    if (!doc) return;
    e.stopPropagation();
    scrubMode = 'low';
    els.scrubberLowHandle.classList.add('dragging');
    els.scrubberTrack.setPointerCapture(e.pointerId);
  });

  els.scrubberHighHandle.addEventListener('pointerdown', e => {
    if (!doc) return;
    e.stopPropagation();
    scrubMode = 'high';
    els.scrubberHighHandle.classList.add('dragging');
    els.scrubberTrack.setPointerCapture(e.pointerId);
  });

  els.scrubberBand.addEventListener('pointerdown', e => {
    if (!doc) return;
    e.stopPropagation();
    scrubMode = 'band';
    scrubStartVal = clientXToUnit(e.clientX);
    scrubStartLo = doc.view.edgeLower;
    scrubStartHi = doc.view.edgeUpper;
    els.scrubberTrack.setPointerCapture(e.pointerId);
  });

  els.scrubberTrack.addEventListener('pointerdown', e => {
    if (!doc || scrubMode) return;
    const u = clientXToUnit(e.clientX);
    const dLo = Math.abs(u - doc.view.edgeLower);
    const dHi = Math.abs(u - doc.view.edgeUpper);
    scrubMode = dLo <= dHi ? 'low' : 'high';
    if (scrubMode === 'low') doc.view.edgeLower = Math.min(u, doc.view.edgeUpper - 0.02);
    else doc.view.edgeUpper = Math.max(u, doc.view.edgeLower + 0.02);
    updateScrubberUI();
    renderInspector();
    els.scrubberTrack.setPointerCapture(e.pointerId);
  });

  els.scrubberTrack.addEventListener('pointermove', e => {
    if (!doc || !scrubMode) return;
    const u = clientXToUnit(e.clientX);
    if (scrubMode === 'low') {
      doc.view.edgeLower = Math.max(0, Math.min(u, doc.view.edgeUpper - 0.02));
    } else if (scrubMode === 'high') {
      doc.view.edgeUpper = Math.min(1, Math.max(u, doc.view.edgeLower + 0.02));
    } else if (scrubMode === 'band') {
      const span = scrubStartHi - scrubStartLo;
      const delta = u - scrubStartVal;
      const nextLo = Math.max(0, Math.min(1 - span, scrubStartLo + delta));
      doc.view.edgeLower = nextLo;
      doc.view.edgeUpper = nextLo + span;
    }
    updateScrubberUI();
  });

  els.scrubberTrack.addEventListener('pointerup', () => {
    if (!scrubMode) return;
    scrubMode = null;
    els.scrubberLowHandle.classList.remove('dragging');
    els.scrubberHighHandle.classList.remove('dragging');
    renderInspector();
    markDirty();
  });

  // --- Canvas Pointer & Wheel Events ---
  canvas.addEventListener('pointerdown', e => {
    if (!doc) return;
    closePopover();
    els.exportMenu.classList.add('hidden');
    if (e.button === 2) return; // handled by contextmenu

    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    if (runtime.spaceDown || e.button === 1) {
      runtime.panning = true;
      runtime.shookDuringPan = false;
      runtime.panStartX = e.clientX;
      runtime.panStartY = e.clientY;
      runtime.panOriginX = doc.view.xpan;
      runtime.panOriginY = doc.view.ypan;
      shakeDetector.reset(e.clientX, e.clientY, performance.now());
      canvas.classList.add('cursor-grabbing');
      canvas.setPointerCapture(e.pointerId);
      return;
    }

    const hit = renderer.hitTest(sx, sy, doc, physics);
    if (hit !== -1) {
      runtime.draggingIndex = hit;
      runtime.dragMoved = false;
      runtime.dragStartX = e.clientX;
      runtime.dragStartY = e.clientY;
      runtime.dragWasLocked = doc.nodes[hit].locked;
      physics.setNodeLock(hit, true);
      canvas.classList.add('cursor-grabbing');
      canvas.setPointerCapture(e.pointerId);
    } else {
      // Dragging empty background pans smoothly (quick shake re-settles the graph)
      runtime.panning = true;
      runtime.shookDuringPan = false;
      runtime.panStartX = e.clientX;
      runtime.panStartY = e.clientY;
      runtime.panOriginX = doc.view.xpan;
      runtime.panOriginY = doc.view.ypan;
      shakeDetector.reset(e.clientX, e.clientY, performance.now());
      canvas.classList.add('cursor-grabbing');
      canvas.setPointerCapture(e.pointerId);
    }
  });

  canvas.addEventListener('pointermove', e => {
    if (!doc) return;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    if (runtime.panning) {
      doc.view.xpan = runtime.panOriginX + (e.clientX - runtime.panStartX);
      doc.view.ypan = runtime.panOriginY + (e.clientY - runtime.panStartY);
      if (shakeDetector.update(e.clientX, e.clientY, performance.now())) {
        const jostled = physics.shake();
        if (jostled > 0) {
          if (!runtime.shookDuringPan) {
            runtime.shookDuringPan = true;
            showToast('Shook graph — re-settling…', 1800);
          }
          markDirty();
        }
      }
      return;
    }

    if (runtime.draggingIndex !== -1) {
      if (!runtime.dragMoved && Math.hypot(e.clientX - runtime.dragStartX, e.clientY - runtime.dragStartY) > 3) {
        runtime.dragMoved = true;
      }
      if (runtime.dragMoved) {
        const w = renderer.screenToWorld(sx, sy, doc.view);
        physics.setNodePosition(runtime.draggingIndex, w.x, w.y);
        if (doc.view.lockAll || doc.nodes[runtime.draggingIndex].locked) {
          runtime.movedWhilePinned.add(runtime.draggingIndex);
        }
        if (!doc.view.lockAll) {
          physics.wake(1.0);
        }
      }
      return;
    }

    const hit = renderer.hitTest(sx, sy, doc, physics);
    if (hit !== runtime.hoveredIndex) {
      runtime.hoveredIndex = hit;
      updateTopInfoText();
    }
    canvas.classList.toggle('cursor-pointer', hit !== -1 && !runtime.spaceDown);
    canvas.classList.toggle('cursor-grab', runtime.spaceDown);
  });

  canvas.addEventListener('pointerleave', () => {
    if (runtime.hoveredIndex !== -1) {
      runtime.hoveredIndex = -1;
      updateTopInfoText();
    }
  });

  canvas.addEventListener('pointerup', e => {
    if (!doc) return;
    canvas.classList.remove('cursor-grabbing');

    if (runtime.panning) {
      runtime.panning = false;
      runtime.shookDuringPan = false;
      return;
    }

    if (runtime.draggingIndex !== -1) {
      const idx = runtime.draggingIndex;
      runtime.draggingIndex = -1;

      if (e.shiftKey) {
        // Shift+click or Shift+drag pins/toggles the item
        const nextLocked = runtime.dragMoved ? true : !runtime.dragWasLocked;
        doc.nodes[idx].locked = nextLocked;
        if (nextLocked && runtime.dragMoved) {
          runtime.movedWhilePinned.add(idx);
        } else if (!nextLocked && runtime.movedWhilePinned.delete(idx)) {
          physics.wake(1.0);
        }
        recordHistory();
        markDirty();
        renderInspector();
        scoreEditor.refresh();
        updateTopInfoText();
      } else if (runtime.dragMoved) {
        markDirty();
      }
      syncPhysicsLocks();
    }
  });

  // Double-click a node to toggle lock (discoverable complement to Shift+Click)
  canvas.addEventListener('dblclick', e => {
    if (!doc) return;
    const rect = canvas.getBoundingClientRect();
    const hit = renderer.hitTest(e.clientX - rect.left, e.clientY - rect.top, doc, physics);
    if (hit !== -1) {
      toggleSingleNodeLock(hit);
    }
  });

  // Right-click a node to rename or recolor
  canvas.addEventListener('contextmenu', e => {
    if (!doc) return;
    const rect = canvas.getBoundingClientRect();
    const hit = renderer.hitTest(e.clientX - rect.left, e.clientY - rect.top, doc, physics);
    if (hit !== -1) {
      e.preventDefault();
      openPopover(hit, e.clientX, e.clientY);
    }
  });

  // Wheel / trackpad pinch zoom-to-cursor
  canvas.addEventListener('wheel', e => {
    if (!doc) return;
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const factor = Math.exp(-e.deltaY * 0.0018);
    zoomAroundScreenPoint(factor, sx, sy);
  }, { passive: false });

  // --- Wire Toolbar & Inspector Controls ---
  els.btnNew.addEventListener('click', requestNewNetwork);
  els.btnWelcomeNew.addEventListener('click', startNewNetwork);
  els.btnLoadStarter.addEventListener('click', handleLoadStarter);
  els.btnEdit.addEventListener('click', () => {
    hideOnboardingStrip();
    scoreEditor.toggle();
  });
  els.onboardingEdit.addEventListener('click', () => {
    hideOnboardingStrip();
    scoreEditor.open();
  });
  els.onboardingDismiss.addEventListener('click', hideOnboardingStrip);
  els.btnOpen.addEventListener('click', handleOpenFile);
  els.btnWelcomeOpen.addEventListener('click', handleOpenFile);
  els.btnWelcomeTemplate.addEventListener('click', () => {
    exportBlankTemplateCsv();
    showToast('Downloaded blank CSV template (nodal-template.csv)');
  });
  els.btnLoadSample.addEventListener('click', handleLoadSample);
  els.btnSave.addEventListener('click', () => handleSave());
  els.btnInspector.addEventListener('click', toggleInspectorPanel);
  els.btnControls.addEventListener('click', toggleControlsBar);
  els.btnHelp.addEventListener('click', toggleHelpOverlay);

  els.btnExport.addEventListener('click', e => {
    e.stopPropagation();
    els.exportMenu.classList.toggle('hidden');
  });
  document.addEventListener('click', () => els.exportMenu.classList.add('hidden'));

  els.expSvg.addEventListener('click', () => {
    if (!doc) return;
    exportSvg(doc, physics, renderer.width, renderer.height, displayFileName);
    showToast('Exported vector SVG');
  });
  els.expPng.addEventListener('click', () => {
    if (!doc) return;
    exportPng(canvas, displayFileName);
    showToast('Exported PNG image');
  });
  els.expPdf.addEventListener('click', () => {
    if (!doc) return;
    window.print();
  });
  els.expCsv.addEventListener('click', () => {
    if (!doc) return;
    exportCsv(doc, displayFileName);
    showToast('Exported CSV table');
  });
  els.expTemplate.addEventListener('click', () => {
    exportBlankTemplateCsv();
    showToast('Downloaded blank CSV template (nodal-template.csv)');
  });
  els.expSaveCopy.addEventListener('click', () => {
    if (!doc) return;
    physics.syncToNodes(doc.nodes);
    const name = suggestProjectFilename(displayFileName);
    downloadBlob(name, serializeDocument(doc), 'application/json;charset=utf-8');
    showToast(`Download started — ${name}`);
  });

  els.symmetrySelect.addEventListener('change', () => {
    if (!doc) return;
    physics.syncToNodes(doc.nodes);
    applySymmetryMode(doc, els.symmetrySelect.value);
    physics.load(doc.nodes, doc.edges);
    syncPhysicsLocks();
    markDirty();
    renderInspector();
    scoreEditor.refresh();
    showToast(`Paired scores: ${els.symmetrySelect.options[els.symmetrySelect.selectedIndex].text.replace('Paired scores: ', '')}`);
  });

  els.chkNodes.addEventListener('change', () => {
    if (!doc) return;
    doc.view.showNodes = els.chkNodes.checked;
    markDirty();
  });
  els.chkEdges.addEventListener('change', () => {
    if (!doc) return;
    doc.view.showEdges = els.chkEdges.checked;
    markDirty();
  });
  els.chkLabels.addEventListener('change', () => {
    if (!doc) return;
    doc.view.showLabels = els.chkLabels.checked;
    markDirty();
  });

  els.btnLockAll.addEventListener('click', toggleLockAll);
  els.btnFit.addEventListener('click', fitToWindow);
  els.btnTwilight.addEventListener('click', () => {
    if (!doc) return;
    doc.view.twilight = !doc.view.twilight;
    syncChromeFromDoc();
    scoreEditor.refresh();
    markDirty();
  });
  els.btnAnimate.addEventListener('click', toggleAnimate);

  els.inspectorSearch.addEventListener('input', renderInspector);
  els.linkedHeading.addEventListener('click', () => {
    if (!doc) return;
    doc.view.commonOnly = !doc.view.commonOnly;
    renderInspector();
    markDirty();
  });
  els.btnUnlockAll.addEventListener('click', () => {
    if (!doc) return;
    for (const n of doc.nodes) n.locked = false;
    syncPhysicsLocks();
    if (runtime.movedWhilePinned.size > 0) {
      runtime.movedWhilePinned.clear();
      physics.wake(1.0);
    }
    recordHistory();
    markDirty();
    renderInspector();
    scoreEditor.refresh();
    updateTopInfoText();
  });

  // --- Drag & Drop files onto window ---
  let dragDepth = 0;
  window.addEventListener('dragenter', e => {
    e.preventDefault();
    dragDepth++;
    els.dropOverlay.classList.remove('hidden');
  });
  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) els.dropOverlay.classList.add('hidden');
  });
  window.addEventListener('drop', async e => {
    e.preventDefault();
    dragDepth = 0;
    els.dropOverlay.classList.add('hidden');
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    const text = await file.text();
    try {
      clearActiveHandle();
      if (file.name.toLowerCase().endsWith('.json')) {
        loadDocument(deserializeDocument(text, file.name), file.name, { warmStart: false, isDirty: false });
        showToast(`Opened ${file.name}`);
      } else {
        const imported = createDocumentFromMatrixText(text, file.name, 'average');
        loadDocument(imported, file.name, { warmStart: true, isDirty: true });
        showToast(`Opened ${file.name} (${imported.nodes.length} items)`);
      }
    } catch (err) {
      showToast(`Import failed: ${err.message}`, 4200);
    }
  });

  // --- Clipboard Paste from Excel / Sheets (Cmd/Ctrl+V) ---
  window.addEventListener('paste', e => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    const text = e.clipboardData?.getData('text/plain');
    if (!text || text.trim().length < 5) return;
    try {
      clearActiveHandle();
      const pasted = createDocumentFromMatrixText(text, 'Pasted Matrix.csv', 'average');
      loadDocument(pasted, 'Pasted Matrix.csv', { warmStart: true, isDirty: true });
      showToast(`Pasted ${pasted.nodes.length} items from clipboard`);
    } catch {
      // Ignore non-matrix clipboard text
    }
  });

  // --- Keyboard Shortcuts (Preserving Classic Network Explorer Keys) ---
  window.addEventListener('keydown', e => {
    const tag = document.activeElement?.tagName;
    const inTextField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      handleSave({ forceSaveAs: e.shiftKey });
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'o') {
      e.preventDefault();
      handleOpenFile();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !inTextField) {
      e.preventDefault();
      if (e.shiftKey) handleRedo();
      else handleUndo();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y' && !inTextField) {
      e.preventDefault();
      handleRedo();
      return;
    }

    if (e.key === 'Escape') {
      if (!els.confirmOverlay.classList.contains('hidden')) { closeConfirmDialog(); return; }
      if (runtime.popoverNodeIndex !== -1) { closePopover(); return; }
      if (!els.exportMenu.classList.contains('hidden')) { els.exportMenu.classList.add('hidden'); return; }
      if (scoreEditor.isOpen()) { scoreEditor.close(); return; }
      if (showHelp) { toggleHelpOverlay(); return; }
      return;
    }

    if (inTextField) return;

    if (e.code === 'Space') {
      e.preventDefault();
      runtime.spaceDown = true;
      canvas.classList.add('cursor-grab');
      return;
    }

    const k = e.key.toLowerCase();
    if (k === 'f') { handleOpenFile(); return; }
    if (k === 'h' || e.key === '?') { toggleHelpOverlay(); return; }
    if (!doc) return;

    switch (k) {
      case 'd':
        scoreEditor.toggle();
        break;
      case 'n':
        doc.view.showNodes = !doc.view.showNodes;
        syncChromeFromDoc();
        markDirty();
        break;
      case 'e':
        doc.view.showEdges = !doc.view.showEdges;
        syncChromeFromDoc();
        markDirty();
        break;
      case 't':
        doc.view.showLabels = !doc.view.showLabels;
        syncChromeFromDoc();
        markDirty();
        break;
      case 'c':
        doc.view.showColors = !doc.view.showColors;
        markDirty();
        break;
      case 'm':
        doc.view.uniformSize = !doc.view.uniformSize;
        markDirty();
        break;
      case 'v':
        doc.view.twilight = !doc.view.twilight;
        syncChromeFromDoc();
        scoreEditor.refresh();
        markDirty();
        break;
      case 'l':
        toggleLockAll();
        break;
      case 'i':
        toggleInspectorPanel();
        break;
      case 'b':
        toggleControlsBar();
        break;
      case 'a':
        toggleAnimate();
        break;
      case '=':
      case '+':
        fitToWindow();
        break;
      case 'p':
        window.print();
        break;
      case 'arrowup':
        e.preventDefault();
        zoomAroundScreenPoint(1.12, renderer.width * 0.5, renderer.height * 0.5);
        break;
      case 'arrowdown':
        e.preventDefault();
        zoomAroundScreenPoint(1 / 1.12, renderer.width * 0.5, renderer.height * 0.5);
        break;
    }
  });

  window.addEventListener('keyup', e => {
    if (e.code === 'Space') {
      runtime.spaceDown = false;
      canvas.classList.remove('cursor-grab');
    }
  });

  // --- Resize & 60fps Animation Loop ---
  function onResize() {
    renderer.resize();
  }
  window.addEventListener('resize', onResize);
  onResize();

  // Restore temporary sessionStorage snapshot on accidental reload if available
  const recovered = readRecoverySnapshot();
  if (recovered) {
    try {
      const restored = deserializeDocument(recovered.data, recovered.displayName);
      loadDocument(restored, recovered.displayName, { warmStart: false, isDirty: recovered.dirty });
      showToast(`Restored session: ${recovered.displayName}`);
    } catch {
      // Fall back to Welcome screen
    }
  }

  function frame() {
    if (doc) {
      if (!doc.view.lockAll) {
        const holdEnergy = runtime.draggingIndex !== -1 || (runtime.panning && runtime.shookDuringPan);
        physics.step({ cool: !holdEnergy });
      }

      if (runtime.animating && doc.nodes.length > 0) {
        runtime.animateTick++;
        if (runtime.animateTick >= 22) {
          runtime.animateTick = 0;
          runtime.animateIndex = (runtime.animateIndex + 1) % doc.nodes.length;
          spotlightBell.ring(doc.nodes[runtime.animateIndex], doc);
        }
      }

      renderer.draw(doc, physics, runtime);
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

bootApp();
