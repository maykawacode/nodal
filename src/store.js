// Centralized workspace state, invariants, semantic commands, and history policy.
// Zero DOM dependencies so all state transitions and edge cases are directly unit-testable.

import { clampZoom } from './config.js';
import { normalizeViewState, buildInspectorModel } from './graph.js';
import { serializeDocument, deserializeDocument } from './project-codec.js';
import { defaultFilterState } from './visuals.js';
import {
  upperTriangleIndex,
  applySymmetryMode,
  getEdgePair,
  setDirectedEdge,
  mirrorEdgePair,
  updateEdgePair,
  addNode,
  removeNode,
  renameNode,
  setNodeColor,
} from './document.js';
import { HistoryStack } from './history.js';

// Proven canvas-only view flags that never alter visibility masks, inspector rows/cells,
// or the edge-strength histogram. Any other key (including future keys) safely takes the full sync path.
const PURE_CANVAS_VIEW_KEYS = new Set([
  'showNodes',
  'showLabels',
  'showEdgeLabels',
  'showEdges',
  'uniformSize',
  'minNodeSize',
  'maxNodeSize',
]);

export class WorkspaceStore {
  constructor(physics, { maxHistory = 40 } = {}) {
    this.physics = physics;
    this.history = new HistoryStack(maxHistory);
    this.listeners = new Set();

    this.doc = null;
    this._preview = null;
    this.fileName = '';
    this.dirty = false;
    this._savedSnapshot = null;
    this.query = '';
    this.docGeneration = 0;
    this.editVersion = 0;
    this.model = buildInspectorModel(null, '');

    this.ui = {
      sidebarOpen: false,
      scoresOpen: false,
      controlsVisible: true,
      helpOpen: false,
    };

    this.runtime = {
      draggingIndex: -1,
      hoveredIndex: -1,
      animating: false,
      animateIndex: -1,
      editorFocusIndex: -1,
      editorPairIndex: -1,
      popoverNodeIndex: -1,
      popoverEdge: null,
      movedWhilePinned: new Set(),
      visibleMask: null,
      revealMask: null,
    };
  }

  get displayDoc() {
    return this._preview?.doc ?? this.doc;
  }

  cancelPreview() {
    const preview = this._preview;
    if (!preview) return;
    this._preview = null;
    this._emit(preview.type, { ...preview.detail, commit: false });
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  _emit(type, detail = null) {
    const event = { type, detail };
    for (const fn of this.listeners) {
      fn(event, this);
    }
  }

  _resetTransientRuntime({ keepSpotlight = false, keepEditor = false, keepMoved = false } = {}) {
    this._preview = null;
    this.runtime.draggingIndex = -1;
    this.runtime.hoveredIndex = -1;
    this.runtime.popoverNodeIndex = -1;
    this.runtime.popoverEdge = null;
    if (!keepSpotlight) {
      this.runtime.animating = false;
      this.runtime.animateIndex = -1;
    }
    if (!keepEditor) {
      this.runtime.editorFocusIndex = -1;
      this.runtime.editorPairIndex = -1;
    }
    if (!keepMoved) {
      this.runtime.movedWhilePinned.clear();
    }
  }

  _syncPhysicsLocks() {
    if (!this.doc) return;
    for (let i = 0; i < this.doc.nodes.length; i++) {
      const shouldLock = Boolean(this.doc.nodes[i].locked || i === this.runtime.draggingIndex);
      this.physics.setNodeLock(i, shouldLock);
    }
  }

  _recomputeDerived({ pruneRuntime = true } = {}) {
    if (this.doc) {
      normalizeViewState(this.doc);
    }
    if (this._preview) this._preview.doc.view = this.doc.view;
    this.model = buildInspectorModel(this.doc, this.query);
    this.runtime.visibleMask = this.model.visibleMask;
    this.runtime.revealMask = this.model.revealMask;

    if (!pruneRuntime) return;
    const n = this.doc ? this.doc.nodes.length : 0;
    const mask = this.runtime.visibleMask;
    const isHidden = idx => idx < 0 || idx >= n || (mask !== null && !mask[idx]);

    if (this.runtime.hoveredIndex >= 0 && isHidden(this.runtime.hoveredIndex)) {
      this.runtime.hoveredIndex = -1;
    }
    if (this.runtime.editorFocusIndex >= 0 && isHidden(this.runtime.editorFocusIndex)) {
      this.runtime.editorFocusIndex = -1;
      this.runtime.editorPairIndex = -1;
    }
    if (this.runtime.editorPairIndex >= 0 && isHidden(this.runtime.editorPairIndex)) {
      this.runtime.editorPairIndex = -1;
    }
    if (this.runtime.popoverNodeIndex >= 0 && isHidden(this.runtime.popoverNodeIndex)) {
      this.runtime.popoverNodeIndex = -1;
    }
    if (this.runtime.popoverEdge) {
      const pe = this.runtime.popoverEdge;
      if (isHidden(pe.i) || isHidden(pe.j)) {
        this.runtime.popoverEdge = null;
      }
    }
    if (this.runtime.animateIndex >= 0 && isHidden(this.runtime.animateIndex)) {
      if (this.runtime.animating) {
        const nextIdx = this.nextVisibleIndex(0);
        this.runtime.animateIndex = nextIdx;
        if (nextIdx < 0) this.runtime.animating = false;
      } else {
        this.runtime.animateIndex = -1;
      }
    }
  }

  _canonicalSnapshot() {
    if (!this.doc) return null;
    this.physics.syncToNodes(this.doc.nodes);
    return serializeDocument(this.doc, { pretty: false, includeTimestamp: false });
  }

  _recordHistory(coalesceKey = null) {
    if (!this.doc) return;
    const entry = {
      json: this._canonicalSnapshot(),
      settled: this.physics.isSleeping(),
    };
    this.history.push(entry, { coalesceKey });
  }

  _markDirty() {
    if (!this.doc) return;
    const wasDirty = this.dirty;
    this.dirty = true;
    this.editVersion++;
    if (!wasDirty) {
      this._emit('status');
    }
  }

  /**
   * Reconcile dirty state against the last clean/saved snapshot.
   * Allows Undo/Redo or reversed view toggles to clear `unsaved` when returning
   * to the exact saved state, while staying dirty for unsaved imports or unlinked renames.
   */
  _syncDirtyAgainstSaved() {
    if (!this.doc) return;
    if (this._savedSnapshot === null) {
      this._markDirty();
      return;
    }
    const nextDirty = this._canonicalSnapshot() !== this._savedSnapshot;
    const changed = this.dirty !== nextDirty;
    this.dirty = nextDirty;
    this.editVersion++;
    if (changed) {
      this._emit('status');
    }
  }

  /**
   * Called when physics transitions from awake -> sleeping so the tip history entry
   * captures the final settled coordinates without creating a new undo step.
   */
  onPhysicsSettled() {
    if (!this.doc || !this.physics.isSleeping()) return;
    const cur = this.history.current();
    const atTip = this.history.cursor === this.history.entries.length - 1;
    if (cur && atTip && !cur.settled) {
      const json = this._canonicalSnapshot();
      this.history.updateCurrent({ json, settled: true });
      if (!this.dirty && this._savedSnapshot !== null) {
        this._savedSnapshot = json;
      }
    }
  }

  serializeCurrent(options) {
    if (!this.doc) return null;
    this.physics.syncToNodes(this.doc.nodes);
    return serializeDocument(this.doc, options);
  }

  nextVisibleIndex(startIdx = 0) {
    if (!this.doc || this.doc.nodes.length === 0) return -1;
    const n = this.doc.nodes.length;
    const mask = this.runtime.visibleMask;
    const base = ((startIdx % n) + n) % n;
    for (let step = 0; step < n; step++) {
      const idx = (base + step) % n;
      if (!mask || mask[idx]) return idx;
    }
    return -1;
  }

  getSpawnPosition() {
    const nextIndex = this.doc ? this.doc.nodes.length : 0;
    const b = this.physics.getBounds();
    const angle = nextIndex * 2.399963229728653;
    const dist = Math.max(90, Math.min(200, b.diameter * 0.45 + 60));
    return {
      x: b.cx + Math.cos(angle) * dist,
      y: b.cy + Math.sin(angle) * dist,
    };
  }

  /**
   * Load a document into the workspace.
   * - Saved layouts (hadPositions && !warmStart) load with initialAlpha = 0 so they never drift.
   * - Fresh imports (!hadPositions && warmStart) pre-settle, recenter, and call fitFn.
   */
  loadDocument(nextDoc, fileName, { warmStart = true, isDirty = false, fitFn = null, restoring = false } = {}) {
    this.docGeneration++;
    this.editVersion++;
    this.doc = nextDoc;
    this.fileName = fileName || nextDoc.sourceFileName || 'Untitled';
    this.doc.sourceFileName = this.fileName;
    this.query = '';
    this._resetTransientRuntime();

    const hadPositions = nextDoc.nodes.every(n => Number.isFinite(n.x) && Number.isFinite(n.y));
    const initialAlpha = hadPositions && !warmStart ? 0 : 1.0;
    this.physics.load(nextDoc.nodes, nextDoc.edges, { initialAlpha });
    this._syncPhysicsLocks();

    if (!hadPositions && warmStart) {
      const steps = nextDoc.nodes.length <= 60 ? 55 : 25;
      for (let s = 0; s < steps; s++) this.physics.step({ cool: false });
      this.physics.recenter();
      const fitted = fitFn ? fitFn(nextDoc, this.physics) : null;
      if (fitted) {
        nextDoc.view.zoom = fitted.zoom;
        nextDoc.view.xpan = fitted.xpan;
        nextDoc.view.ypan = fitted.ypan;
      }
    }

    this.dirty = Boolean(isDirty);
    this._recomputeDerived({ pruneRuntime: false });
    const initialJson = this._canonicalSnapshot();
    this._savedSnapshot = this.dirty ? null : initialJson;
    this.history.reset({
      json: initialJson,
      settled: this.physics.isSleeping(),
    });
    this._emit('load', { autoFit: !hadPositions && warmStart, restoring: Boolean(restoring) });
  }

  /**
   * Capture a consistent snapshot + version tokens before an async save begins.
   * Ensures mid-save edits or document switches cannot falsely mark newer state clean.
   */
  captureSaveSnapshot(overrideFileName = null) {
    if (!this.doc) return null;
    const json = this.serializeCurrent();
    const canonicalJson = serializeDocument(this.doc, { pretty: false, includeTimestamp: false });
    return {
      json,
      canonicalJson,
      generation: this.docGeneration,
      editVersion: this.editVersion,
      fileName: overrideFileName || this.fileName,
    };
  }

  /**
   * Commit a completed save. Guards against document replacement (generation mismatch)
   * and mid-save edits (editVersion mismatch, keeping dirty=true honestly).
   */
  markSaved(newFileName = null, { expectedGeneration = null, expectedVersion = null, savedCanonicalJson = null } = {}) {
    if (!this.doc) return { applied: false, stillDirty: false };
    if (expectedGeneration !== null && expectedGeneration !== this.docGeneration) {
      return { applied: false, stillDirty: this.dirty };
    }
    if (newFileName) {
      this.fileName = newFileName;
      this.doc.sourceFileName = newFileName;
    }
    const editedMidSave = expectedVersion !== null && expectedVersion !== this.editVersion;
    this._savedSnapshot = savedCanonicalJson ?? (editedMidSave ? null : this._canonicalSnapshot());
    this.dirty = editedMidSave;
    this._emit('status');
    return { applied: true, stillDirty: editedMidSave };
  }

  setDocumentTitle(nextTitle) {
    if (!this.doc) return false;
    const cleaned = String(nextTitle ?? '').replace(/\s+/g, ' ').trim().slice(0, 140);
    if (cleaned === (this.doc.title || '')) return false;
    this.doc.title = cleaned;
    this._recordHistory();
    this._syncDirtyAgainstSaved();
    this._emit('status', { action: 'title' });
    return true;
  }

  _editEdge(i, j, apply, key = null) {
    const edge = this.doc && getEdgePair(this.doc, i, j);
    if (!edge) return null;
    const { ab, ba, score, label } = edge;
    const hadPreview = this._preview !== null;
    this._preview = null;
    apply(this.doc);
    const labelOnly = ab === edge.ab && ba === edge.ba;
    if (labelOnly && label === edge.label) {
      if (hadPreview) this._emit('scores', { i, j, commit: false });
      return edge;
    }
    if (score !== edge.score) this.physics.updateEdgeScore(i, j, edge.score);
    if (!labelOnly) this._recomputeDerived({ pruneRuntime: false });
    this._markDirty();
    this._recordHistory(key);
    this._emit('scores', { i, j, score: edge.score, labelOnly });
    return edge;
  }

  setEdgeScore(i, j, score) {
    const key = `score:${Math.min(i, j)}:${Math.max(i, j)}`;
    return this._editEdge(i, j, doc => updateEdgePair(doc, i, j, { ab: score, ba: score }), key)?.score ?? 0;
  }

  setDirectedEdge(from, to, opts = {}) {
    const kind = opts.label !== undefined && opts.score === undefined ? 'label' : 'score';
    return this._editEdge(from, to, doc => setDirectedEdge(doc, from, to, opts), `${kind}:${from}>${to}`);
  }

  setRelationshipLabel(from, to, label) {
    if (!this.doc) return;
    return this.setDirectedEdge(from, to, { label, mirror: this.doc.view.showDirection === false });
  }

  mirrorEdge(from, to) {
    return this._editEdge(from, to, doc => mirrorEdgePair(doc, from, to));
  }

  setEdgePair(i, j, patch = {}, { commit = true } = {}) {
    if (commit) return this._editEdge(i, j, doc => updateEdgePair(doc, i, j, patch));
    const prev = this.doc && getEdgePair(this.doc, i, j);
    if (!prev) return null;
    const slot = upperTriangleIndex(this.doc.nodes.length, i, j);
    if (this._preview?.slot !== slot) {
      const doc = { ...this.doc, nodes: this.doc.nodes.map(n => ({ ...n })), edges: this.doc.edges.slice() };
      doc.edges[slot] = { ...prev };
      doc.activeEdges = doc.activeEdges.map(e => e === prev ? doc.edges[slot] : e);
      this._preview = { type: 'scores', detail: { i, j }, doc, slot };
    }
    const updated = updateEdgePair(this.displayDoc, i, j, patch);
    this._emit('scores', { i, j, commit: false, labelOnly: patch.ab === undefined && patch.ba === undefined });
    return updated;
  }

  addItem(label, position = null) {
    if (!this.doc) throw new Error('No document loaded.');
    this.physics.syncToNodes(this.doc.nodes);
    const pos = position || this.getSpawnPosition();
    const newIdx = addNode(this.doc, label, pos);
    this._resetTransientRuntime({ keepSpotlight: true, keepEditor: true, keepMoved: true });
    this.physics.load(this.doc.nodes, this.doc.edges, { initialAlpha: 1.0 });
    this._syncPhysicsLocks();
    this._recomputeDerived();
    this._markDirty();
    this._recordHistory();
    this._emit('structure', { action: 'add', index: newIdx });
    return newIdx;
  }

  removeItem(index) {
    if (!this.doc) throw new Error('No document loaded.');
    this.physics.syncToNodes(this.doc.nodes);
    removeNode(this.doc, index);
    this._resetTransientRuntime();
    this.physics.load(this.doc.nodes, this.doc.edges, { initialAlpha: 1.0 });
    this._syncPhysicsLocks();
    this._recomputeDerived();
    this._markDirty();
    this._recordHistory();
    this._emit('structure', { action: 'remove', index });
  }

  /**
   * Rename an item. Pass { commit: false } for live preview while typing (no history/dirty
   * pollution if the user presses Escape), then call with { commit: true } on confirm.
   */
  renameItem(index, label, { commit = true, coalesceKey = null } = {}) {
    if (!this.doc?.nodes[index]) return false;
    if (!commit) {
      const nodes = this.doc.nodes.slice();
      nodes[index] = { ...nodes[index] };
      if (!renameNode({ nodes }, index, label)) {
        this.cancelPreview();
        return false;
      }
      const detail = { action: 'rename', index, commit: false };
      this._preview = { type: 'meta', detail, doc: { ...this.doc, nodes } };
      this._emit('meta', detail);
      return true;
    }
    if (!renameNode(this.doc, index, label)) {
      this.cancelPreview();
      return false;
    }
    this._preview = null;
    this._recomputeDerived();
    this._markDirty();
    this._recordHistory(coalesceKey);
    this._emit('meta', { action: 'rename', index, commit });
    return true;
  }

  setItemColor(index, color) {
    if (!this.doc) return false;
    const changed = setNodeColor(this.doc, index, color);
    if (!changed) return false;
    this._markDirty();
    this._recordHistory();
    this._emit('meta', { action: 'color', index });
    return true;
  }

  setItemPinned(index, forceState = null) {
    if (!this.doc || index < 0 || index >= this.doc.nodes.length) return false;
    const node = this.doc.nodes[index];
    const nextLocked = forceState !== null ? Boolean(forceState) : !node.locked;
    if (node.locked === nextLocked) return false;

    node.locked = nextLocked;
    this._syncPhysicsLocks();
    if (!nextLocked && this.runtime.movedWhilePinned.delete(index)) {
      this.physics.wake(1.0);
    }
    this._recomputeDerived();
    this._markDirty();
    this._recordHistory();
    this._emit('meta', { action: 'pin', index, locked: nextLocked });
    return true;
  }

  pinAll() {
    if (!this.doc || this.doc.nodes.length === 0 || this.doc.nodes.every(n => n.locked)) return false;
    for (const n of this.doc.nodes) n.locked = true;
    this._syncPhysicsLocks();
    this._recomputeDerived();
    this._markDirty();
    this._recordHistory();
    this._emit('meta', { action: 'pinAll' });
    return true;
  }

  unpinAll() {
    if (!this.doc || !this.doc.nodes.some(n => n.locked)) return false;
    for (const n of this.doc.nodes) n.locked = false;
    this._syncPhysicsLocks();
    if (this.runtime.movedWhilePinned.size > 0) {
      this.runtime.movedWhilePinned.clear();
      this.physics.wake(1.0);
    }
    this._recomputeDerived();
    this._markDirty();
    this._recordHistory();
    this._emit('meta', { action: 'unpinAll' });
    return true;
  }

  // Apply the solution only if the workspace is still current.
  async resetLayout({ seedScale = 0.14, instant = false, cancelled = () => false } = {}) {
    if (!this.doc || this.doc.nodes.length === 0) return null;

    const version = this.editVersion;
    const stale = () => version !== this.editVersion || cancelled();
    const solved = await this.physics.solveBalancedLayout(this.doc.drawOrder, stale);
    if (!solved || stale()) return null;

    for (const n of this.doc.nodes) n.locked = false;
    this._resetTransientRuntime();

    const n = this.physics.n;
    const scale = instant ? 1 : Math.max(0.05, Math.min(1, Number(seedScale) || 0.14));

    for (let i = 0; i < n; i++) {
      const nx = solved.x[i] * scale;
      const ny = solved.y[i] * scale;
      this.physics.x[i] = nx;
      this.physics.y[i] = ny;
      this.physics.px[i] = nx;
      this.physics.py[i] = ny;
      this.physics.locked[i] = 0;
    }

    this.physics.alpha = instant ? 0 : 1;

    this._recomputeDerived();
    this._markDirty();
    this._recordHistory();
    this._emit('meta', { action: 'resetLayout' });
    return solved;
  }

  beginNodeDrag(index) {
    if (!this.doc || index < 0 || index >= this.doc.nodes.length) return;
    this.runtime.draggingIndex = index;
    this._syncPhysicsLocks();
    this._emit('runtime', { action: 'dragStart', index });
  }

  moveDraggedNode(index, wx, wy) {
    if (!this.doc || index < 0 || index >= this.doc.nodes.length) return;
    this.physics.setNodePosition(index, wx, wy);
    if (this.doc.nodes[index].locked) {
      this.runtime.movedWhilePinned.add(index);
    }
    this.physics.wake(1.0);
    this._emit('runtime', { action: 'dragMove', index });
  }

  endNodeDrag(index, { moved = false, shiftKey = false, wasLocked = false, autoPin = false } = {}) {
    if (!this.doc) return;
    this.runtime.draggingIndex = -1;

    if (index >= 0 && index < this.doc.nodes.length && (shiftKey || (autoPin && moved))) {
      const nextLocked = moved ? true : !wasLocked;
      if (nextLocked && moved) {
        this.runtime.movedWhilePinned.add(index);
      }
      this.doc.nodes[index].locked = nextLocked;
      this._syncPhysicsLocks();
      if (!nextLocked && this.runtime.movedWhilePinned.delete(index)) {
        this.physics.wake(1.0);
      }
      this._recomputeDerived();
      this._markDirty();
      this._recordHistory();
      this._emit('meta', { action: 'pin', index, locked: nextLocked });
      return;
    }

    this._syncPhysicsLocks();
    if (moved) {
      this._markDirty();
      this._recordHistory();
      this._emit('runtime', { action: 'dragEnd', index, moved: true });
    } else {
      this._emit('runtime', { action: 'dragEnd', index, moved: false });
    }
  }

  shakeGraph() {
    if (!this.doc) return 0;
    const jostled = this.physics.shake();
    if (jostled > 0) {
      this._markDirty();
      this._recordHistory('shake');
      this._emit('runtime', { action: 'shake', jostled });
    }
    return jostled;
  }

  setSymmetryMode(mode) {
    if (!this.doc) return false;
    this.physics.syncToNodes(this.doc.nodes);
    applySymmetryMode(this.doc, mode);
    this.physics.load(this.doc.nodes, this.doc.edges, { initialAlpha: 1.0 });
    this._syncPhysicsLocks();
    this._recomputeDerived();
    this._markDirty();
    this._recordHistory();
    this._emit('structure', { action: 'symmetry', mode });
    return true;
  }

  setView(patch, { markDirty = true } = {}) {
    if (!this.doc || !patch) return;
    const prev = { ...this.doc.view, filters: { ...(this.doc.view.filters || defaultFilterState()) } };
    const nextFilters = { ...prev.filters, ...(patch.filters || {}) };
    if ('pinnedOnly' in patch && !(patch.filters && 'pinnedNodes' in patch.filters)) {
      nextFilters.pinnedNodes = Boolean(patch.pinnedOnly);
    }
    Object.assign(this.doc.view, patch, { filters: nextFilters });
    const patchKeys = Object.keys(patch);
    const pureCanvas = patchKeys.length > 0 && patchKeys.every(k => PURE_CANVAS_VIEW_KEYS.has(k));
    if (pureCanvas) {
      normalizeViewState(this.doc);
      if (this._preview) this._preview.doc.view = this.doc.view;
    } else {
      this._recomputeDerived();
    }
    const filterChanged = !pureCanvas && Object.keys(this.doc.view.filters).some(k => this.doc.view.filters[k] !== prev.filters[k]);
    const changed = filterChanged || Object.keys(this.doc.view).some(k => k !== 'filters' && this.doc.view[k] !== prev[k]);
    if (!changed) return;
    if (markDirty) this._syncDirtyAgainstSaved();
    this._emit('view', { ...patch, pureCanvas });
  }

  /**
   * Enable, disable, or toggle an individual filter by registry ID (e.g. 'pinnedNodes', 'directedLinks').
   */
  setFilter(filterId, forceValue = null, { markDirty = true } = {}) {
    if (!this.doc || !filterId) return false;
    const cur = Boolean(this.doc.view.filters?.[filterId]);
    const next = forceValue !== null ? Boolean(forceValue) : !cur;
    const prev = cur;
    const patch = { filters: { [filterId]: next } };
    if (filterId === 'pinnedNodes') patch.pinnedOnly = next;
    this.setView(patch, { markDirty });
    return Boolean(this.doc.view.filters?.[filterId]) !== prev;
  }

  /**
   * Clear all active node and edge filters cleanly in one step.
   */
  clearFilters({ markDirty = true } = {}) {
    if (!this.doc) return false;
    const fresh = defaultFilterState();
    this.setView({ pinnedOnly: false, filters: fresh }, { markDirty });
    return true;
  }

  setEdgeRange(edgeLower, edgeUpper, { markDirty = false, live = false } = {}) {
    if (!this.doc) return;
    let lo = Number.isFinite(edgeLower) ? Math.max(0, Math.min(1, edgeLower)) : 0;
    let hi = Number.isFinite(edgeUpper) ? Math.max(lo, Math.min(1, edgeUpper)) : 1;
    // Snap near-boundary floats to exact 0 / 1 so a UI readout of "0.00" or "1.00" never drops boundary links
    if (lo < 0.005) lo = 0;
    if (hi > 0.995) hi = 1;
    this.doc.view.edgeLower = lo;
    this.doc.view.edgeUpper = hi;
    if (live) {
      // Fast-path during active scrubber drag: skip full inspector model rebuild & DOM chrome churn
      this._emit('scrubber', { edgeLower: lo, edgeUpper: hi });
      return;
    }
    this._recomputeDerived({ pruneRuntime: false });
    if (markDirty) this._syncDirtyAgainstSaved();
    this._emit('view', { edgeLower: this.doc.view.edgeLower, edgeUpper: this.doc.view.edgeUpper });
  }

  setCamera({ zoom, xpan, ypan }, { markDirty = false } = {}) {
    if (!this.doc) return;
    if (Number.isFinite(zoom)) this.doc.view.zoom = clampZoom(zoom);
    if (Number.isFinite(xpan)) this.doc.view.xpan = xpan;
    if (Number.isFinite(ypan)) this.doc.view.ypan = ypan;
    if (markDirty) this._markDirty();
    this._emit('camera');
  }

  setQuery(nextQuery) {
    const normalized = String(nextQuery ?? '');
    if (normalized === this.query) return;
    this.query = normalized;
    this._recomputeDerived();
    this._emit('filter');
  }

  setUI(patch) {
    if (!patch) return;
    let changed = false;
    for (const key of Object.keys(patch)) {
      if (key in this.ui && this.ui[key] !== patch[key]) {
        this.ui[key] = Boolean(patch[key]);
        changed = true;
      }
    }
    if (!changed) return;
    if (!this.ui.sidebarOpen) {
      this.runtime.editorFocusIndex = -1;
      this.runtime.editorPairIndex = -1;
    }
    this._emit('ui', patch);
  }

  setRuntime(patch) {
    if (!patch) return;
    let changed = false;
    for (const key of Object.keys(patch)) {
      if (key in this.runtime && this.runtime[key] !== patch[key]) {
        this.runtime[key] = patch[key];
        changed = true;
      }
    }
    if (changed) {
      this._emit('runtime', patch);
    }
  }

  /**
   * Restore a history entry (document content & layout) while preserving
   * the user's current view settings and camera.
   */
  _applyHistoryEntry(entry, direction) {
    if (!entry || !this.doc) return false;
    const preservedView = {
      ...this.doc.view,
      filters: { ...(this.doc.view.filters || defaultFilterState()) },
    };
    const restored = deserializeDocument(entry.json, this.fileName);
    restored.view = preservedView;
    this.doc = restored;
    this._resetTransientRuntime();

    const initialAlpha = entry.settled ? 0 : 1.0;
    this.physics.load(this.doc.nodes, this.doc.edges, { initialAlpha });
    this._syncPhysicsLocks();
    this._recomputeDerived();
    this._syncDirtyAgainstSaved();
    this._emit('structure', { action: direction });
    return true;
  }

  undo() {
    const entry = this.history.undo();
    return entry ? this._applyHistoryEntry(entry, 'undo') : false;
  }

  redo() {
    const entry = this.history.redo();
    return entry ? this._applyHistoryEntry(entry, 'redo') : false;
  }
}
