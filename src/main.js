// Thin composition root for Nodal.
// Wires WorkspaceStore, VerletEngine, CanvasRenderer, CanvasController,
// InspectorPanel, StudioDialogs, SessionController, ChromeController,
// and sessionStorage reload recovery.

import { APP_CONFIG, CHROME_SIZE_PX } from './config.js';
import { VerletEngine } from './physics.js';
import { deserializeDocument } from './project-codec.js';
import { WorkspaceStore } from './store.js';
import { writeRecoverySnapshot, readRecoverySnapshot } from './file-io.js';
import { CanvasRenderer } from './renderer.js';
import { SpotlightBell } from './sound.js';
import { CanvasController } from './canvas-controller.js';
import { InspectorPanel } from './inspector.js';
import { StudioDialogs } from './dialogs.js';
import { SessionController } from './session.js';
import { ChromeController } from './chrome.js';
import { mountDevVisualsPanel } from './dev-visuals-panel.js';
import { mountDevEdgePanel } from './dev-edge-panel.js';

function bootApp() {
  document.title = APP_CONFIG.name;

  const canvas = document.getElementById('graph-canvas');
  const renderer = new CanvasRenderer(canvas);
  const physics = new VerletEngine();
  const store = new WorkspaceStore(physics, { maxHistory: 40 });
  const spotlightBell = new SpotlightBell();
  const dialogs = new StudioDialogs();

  let chrome = null;

  const inspector = new InspectorPanel(store, {
    onEditItem: (idx, clientX, clientY) => {
      if (!store.doc || !chrome) return;
      chrome.openPopover(idx, Math.max(242, clientX), clientY);
    },
    onEditEdge: (r, c, clientX, clientY) => {
      if (!store.doc || !chrome) return;
      chrome.openEdgePopover(r, c, clientX, clientY);
    },
    onWhisper: (msg, opts) => chrome?.showWhisper(msg, opts),
    onClearWhisper: key => chrome?.hideWhisper(key),
  });

  const canvasCtrl = new CanvasController(canvas, renderer, store, spotlightBell, {
    getInsets: () => chrome ? chrome.getViewportInsets() : { top: CHROME_SIZE_PX.topBar, right: 0, bottom: CHROME_SIZE_PX.bottomBar, left: 0 },
    onOpenPopover: (idx, x, y) => chrome?.openPopover(idx, x, y),
    onOpenEdgePopover: (i, j, x, y) => chrome?.openEdgePopover(i, j, x, y),
    onDismissPopups: () => chrome?.dismissPopups(),
  });

  const session = new SessionController(store, dialogs, {
    fitForWarmStart: (d, p) => chrome ? chrome.fitForWarmStart(d, p) : null,
    onWhisper: (msg, opts) => chrome?.showWhisper(msg, opts),
    onAfterNew: () => inspector.focusFirstItem(),
    onHandleChange: () => chrome?.syncSaveActionLabel(),
  });

  chrome = new ChromeController(store, renderer, canvasCtrl, dialogs, session, {
    onClearTableSelection: () => inspector.clearSelection(),
    onFocusSearch: () => inspector.focusSearch(),
  });
  if (typeof mountDevVisualsPanel === 'function') mountDevVisualsPanel(store, canvasCtrl);
  if (typeof mountDevEdgePanel === 'function') mountDevEdgePanel(store, canvasCtrl);

  // Debounced sessionStorage reload-recovery persistence
  let recoveryTimer = null;
  function scheduleRecoverySave() {
    clearTimeout(recoveryTimer);
    if (!store.doc) return;
    recoveryTimer = setTimeout(() => {
      const json = store.serializeCurrent({ pretty: false });
      if (json) writeRecoverySnapshot(json, store.fileName, store.dirty);
    }, 600);
  }

  store.subscribe(ev => {
    if (ev.detail?.commit === false) return;
    const isLayoutRuntime = ev.type === 'runtime' && (ev.detail?.moved || ev.detail?.action === 'shake');
    if (
      ev.type === 'load' ||
      ev.type === 'structure' ||
      ev.type === 'scores' ||
      ev.type === 'meta' ||
      ev.type === 'view' ||
      ev.type === 'status' ||
      isLayoutRuntime
    ) {
      scheduleRecoverySave();
    }
  });

  window.addEventListener('pagehide', () => {
    const json = store.serializeCurrent({ pretty: false });
    if (json) writeRecoverySnapshot(json, store.fileName, store.dirty);
  });

  window.addEventListener('beforeunload', ev => {
    if (store.dirty && store.doc) {
      ev.preventDefault();
      ev.returnValue = '';
    }
  });

  // Restore temporary sessionStorage snapshot on accidental reload if available
  const recovered = readRecoverySnapshot();
  if (recovered) {
    try {
      const restored = deserializeDocument(recovered.data, recovered.displayName);
      store.loadDocument(restored, recovered.displayName, {
        warmStart: false,
        isDirty: recovered.dirty,
        restoring: true,
      });
      chrome.showWhisper(`Restored session: ${recovered.displayName}`);
      session.restorePersistedHandle(recovered.displayName);
    } catch {
      // Fall back to Welcome screen
    }
  }
  if (!store.doc) chrome.focusWelcome();
}

bootApp();
