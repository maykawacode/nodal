// Canonical Nodal document model, invariants, metrics, active-edge index,
// sidebar model queries, live mutations, and JSON persistence.

import { APP_CONFIG, NODE_COLOR_RAMP, PHYSICS_DEFAULTS } from './config.js';
import { buildMatrixFromGrid, parseMatrixText, resolveSymmetricEdges } from './csv.js';
import { hexToRgb, sampleColorRamp } from './visuals.js';

function defaultViewState() {
  return {
    edgeLower: 0.0,
    edgeUpper: 1.0,
    showNodes: true,
    showEdges: true,
    showLabels: true,
    showColors: true,
    uniformSize: false,
    twilight: false,
    pinnedOnly: false,
    minNodeSize: PHYSICS_DEFAULTS.minNodeSize,
    maxNodeSize: PHYSICS_DEFAULTS.maxNodeSize,
    zoom: 1.0,
    xpan: 0.0,
    ypan: 0.0,
  };
}

/**
 * Enforce all view invariants in one place:
 * - edgeLower / edgeUpper clamped to [0, 1] with edgeLower <= edgeUpper
 * - zoom clamped to [0.12, 6.0] and pan finite
 * - pinnedOnly automatically disabled when zero items are pinned
 */
export function normalizeViewState(doc) {
  if (!doc) return;
  const defaults = defaultViewState();
  const src = doc.view || {};

  let edgeLower = Number.isFinite(src.edgeLower) ? Math.max(0, Math.min(1, src.edgeLower)) : defaults.edgeLower;
  let edgeUpper = Number.isFinite(src.edgeUpper) ? Math.max(0, Math.min(1, src.edgeUpper)) : defaults.edgeUpper;
  if (edgeLower > edgeUpper) {
    const mid = (edgeLower + edgeUpper) * 0.5;
    edgeLower = mid;
    edgeUpper = mid;
  }

  const hasPinned = Array.isArray(doc.nodes) && doc.nodes.some(node => node.locked);

  const minNodeSize = Number.isFinite(src.minNodeSize)
    ? Math.max(6, Math.min(48, Math.round(src.minNodeSize)))
    : defaults.minNodeSize;
  const maxNodeSize = Number.isFinite(src.maxNodeSize)
    ? Math.max(minNodeSize, Math.min(240, Math.round(src.maxNodeSize)))
    : Math.max(minNodeSize, defaults.maxNodeSize);

  doc.view = {
    edgeLower,
    edgeUpper,
    showNodes: src.showNodes !== undefined ? Boolean(src.showNodes) : defaults.showNodes,
    showEdges: src.showEdges !== undefined ? Boolean(src.showEdges) : defaults.showEdges,
    showLabels: src.showLabels !== undefined ? Boolean(src.showLabels) : defaults.showLabels,
    showColors: src.showColors !== undefined ? Boolean(src.showColors) : defaults.showColors,
    uniformSize: src.uniformSize !== undefined ? Boolean(src.uniformSize) : defaults.uniformSize,
    twilight: src.twilight !== undefined ? Boolean(src.twilight) : defaults.twilight,
    pinnedOnly: hasPinned ? Boolean(src.pinnedOnly) : false,
    minNodeSize,
    maxNodeSize,
    zoom: Number.isFinite(src.zoom) ? Math.max(0.12, Math.min(6.0, src.zoom)) : defaults.zoom,
    xpan: Number.isFinite(src.xpan) ? src.xpan : defaults.xpan,
    ypan: Number.isFinite(src.ypan) ? src.ypan : defaults.ypan,
  };
  return doc.view;
}

/**
 * Compute the canonical O(1) index of unordered pair (i, j) in an n-node
 * upper-triangle edge array. Returns -1 for invalid or diagonal indices.
 */
export function upperTriangleIndex(n, i, j) {
  if (i === j || i < 0 || j < 0 || i >= n || j >= n) return -1;
  const a = i < j ? i : j;
  const b = i < j ? j : i;
  return a * n - (a * (a + 1)) / 2 + (b - a - 1);
}

/**
 * Compute node degree, weighted strength, importance (degree * strength),
 * auto diameter, auto color (cerulean -> indigo -> plum -> tangerine),
 * cached RGB channels, compact activeEdges (score > 0), and sorted adjacency lists.
 */
function computeGraphMetrics(doc) {
  const n = doc.nodes.length;
  const adj = Array.from({ length: n }, () => []);
  const degree = new Int32Array(n);
  const strength = new Float32Array(n).fill(1.0);
  const activeEdges = [];

  for (let k = 0; k < doc.edges.length; k++) {
    const e = doc.edges[k];
    adj[e.i].push({ target: e.j, score: e.score });
    adj[e.j].push({ target: e.i, score: e.score });
    if (e.score > 0) {
      activeEdges.push(e);
      degree[e.i]++;
      degree[e.j]++;
      strength[e.i] += e.score;
      strength[e.j] += e.score;
    }
  }

  let minMetric = Infinity;
  let maxMetric = -Infinity;
  const metric = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const m = degree[i] * strength[i];
    metric[i] = m;
    if (m < minMetric) minMetric = m;
    if (m > maxMetric) maxMetric = m;
    adj[i].sort((a, b) => b.score - a.score);
  }
  if (!Number.isFinite(minMetric)) {
    minMetric = 0;
    maxMetric = 1;
  }

  const span = Math.max(maxMetric - minMetric, 1e-6);
  const { minNodeSize, maxNodeSize } = PHYSICS_DEFAULTS;

  for (let i = 0; i < n; i++) {
    const t = (metric[i] - minMetric) / span; // 0 = peripheral, 1 = strongest hub
    const node = doc.nodes[i];
    node.degree = degree[i];
    node.strength = strength[i];
    node.importance = metric[i];
    node.importanceNorm = t;
    node.autoDiameter = minNodeSize + t * (maxNodeSize - minNodeSize);
    // Mild easing spreads right-skewed importance across the full cool-to-warm ramp
    node.autoColor = sampleColorRamp(NODE_COLOR_RAMP, Math.pow(t, 0.7));
    node.autoRgb = hexToRgb(node.autoColor);
    node.customRgb = node.customColor ? hexToRgb(node.customColor) : null;
    node.links = adj[i];
  }

  // Draw order: larger hubs first so smaller nodes stay clickable on top
  doc.drawOrder = doc.nodes
    .map((_, idx) => idx)
    .sort((a, b) => doc.nodes[b].importance - doc.nodes[a].importance);

  doc.activeEdges = activeEdges;
  doc.minMetric = minMetric;
  doc.maxMetric = maxMetric;
  normalizeViewState(doc);
  return doc;
}

function createDocumentFromParsedMatrix(parsed, sourceFileName, symmetryMode) {
  const n = parsed.labels.length;
  const edges = resolveSymmetricEdges(n, parsed.rawMatrix, symmetryMode);

  const nodes = parsed.labels.map((label, idx) => ({
    id: `n${idx}`,
    label,
    x: NaN,
    y: NaN,
    locked: false,
    customColor: null,
  }));

  const doc = {
    schemaVersion: APP_CONFIG.schemaVersion,
    title: parsed.title,
    sourceFileName,
    symmetryMode,
    isAsymmetric: parsed.isAsymmetric,
    rawMatrix: Array.from(parsed.rawMatrix),
    importMeta: {
      format: parsed.format || 'matrix',
      trimmedRows: parsed.trimmedRows || 0,
      scale: parsed.scale || { minRaw: 0, maxRaw: 1, outOfRangeCount: 0, normalized: false },
    },
    nodes,
    edges,
    view: defaultViewState(),
  };

  return computeGraphMetrics(doc);
}

/**
 * Build a fresh document from CSV / TSV text (square matrix or 2/3-column edge list).
 */
export function createDocumentFromMatrixText(
  rawText,
  sourceFileName = 'Imported.csv',
  symmetryMode = 'average',
  parseOptions = {}
) {
  return createDocumentFromParsedMatrix(parseMatrixText(rawText, parseOptions), sourceFileName, symmetryMode);
}

/**
 * Build a fresh document from a pre-parsed 2D cell grid (e.g., Excel .xlsx worksheet).
 */
export function createDocumentFromMatrixGrid(
  rows,
  sourceFileName = 'Imported.xlsx',
  symmetryMode = 'average',
  parseOptions = {}
) {
  return createDocumentFromParsedMatrix(buildMatrixFromGrid(rows, parseOptions), sourceFileName, symmetryMode);
}

/**
 * Re-apply a different symmetryMode ('average' | 'max' | 'upper') when rawMatrix is available.
 */
export function applySymmetryMode(doc, symmetryMode) {
  if (!doc.rawMatrix || doc.rawMatrix.length !== doc.nodes.length * doc.nodes.length) return doc;
  doc.symmetryMode = symmetryMode;
  doc.edges = resolveSymmetricEdges(doc.nodes.length, doc.rawMatrix, symmetryMode);
  return computeGraphMetrics(doc);
}

/**
 * Serialize a document into canonical JSON.
 * Pass { pretty: false, includeTimestamp: false } for deterministic, compact undo history entries.
 */
export function serializeDocument(doc, { pretty = true, includeTimestamp = true } = {}) {
  const payload = {
    schemaVersion: APP_CONFIG.schemaVersion,
    app: APP_CONFIG.name,
    ...(includeTimestamp ? { savedAt: new Date().toISOString() } : {}),
    title: doc.title || '',
    sourceFileName: doc.sourceFileName || '',
    symmetryMode: doc.symmetryMode || 'average',
    isAsymmetric: Boolean(doc.isAsymmetric),
    nodes: doc.nodes.map(n => ({
      id: n.id,
      label: n.label,
      x: Number.isFinite(n.x) ? Math.round(n.x * 100) / 100 : 0,
      y: Number.isFinite(n.y) ? Math.round(n.y * 100) / 100 : 0,
      locked: Boolean(n.locked),
      ...(n.customColor ? { customColor: n.customColor } : {}),
    })),
    edges: (doc.activeEdges || doc.edges.filter(e => e.score > 0))
      .map(e => [e.i, e.j, Number(e.score.toFixed(6))]),
    view: { ...defaultViewState(), ...doc.view },
  };
  return pretty ? JSON.stringify(payload, null, 2) : JSON.stringify(payload);
}

/**
 * Deserialize a saved .nodal (or legacy .nodal.json / .json) file back into a live
 * document (rebuilding 0-score all-pairs edges so physics behaves identically after reload).
 */
export function deserializeDocument(jsonText, fallbackFileName = 'Project.nodal') {
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    throw new Error(`Invalid project JSON: ${err.message}`);
  }
  if (!parsed || !Array.isArray(parsed.nodes) || parsed.nodes.length < 2) {
    throw new Error('Project file must contain at least 2 nodes.');
  }

  const n = parsed.nodes.length;
  const scoreMap = new Float64Array(n * n);
  if (Array.isArray(parsed.edges)) {
    for (const entry of parsed.edges) {
      const i = Array.isArray(entry) ? entry[0] : entry.i;
      const j = Array.isArray(entry) ? entry[1] : entry.j;
      const s = Array.isArray(entry) ? entry[2] : entry.score;
      if (Number.isInteger(i) && Number.isInteger(j) && i >= 0 && j >= 0 && i < n && j < n && i !== j) {
        const a = Math.min(i, j);
        const b = Math.max(i, j);
        scoreMap[a * n + b] = Math.max(0, Math.min(1, Number(s) || 0));
      }
    }
  }

  const edges = [];
  for (let i = 0; i < n - 1; i++) {
    for (let j = i + 1; j < n; j++) {
      edges.push({ i, j, score: scoreMap[i * n + j] });
    }
  }

  const nodes = parsed.nodes.map((nd, idx) => ({
    id: String(nd.id || `n${idx}`),
    label: String(nd.label || `Item ${idx + 1}`),
    x: Number.isFinite(nd.x) ? nd.x : NaN,
    y: Number.isFinite(nd.y) ? nd.y : NaN,
    locked: Boolean(nd.locked),
    customColor: typeof nd.customColor === 'string' && nd.customColor ? nd.customColor : null,
  }));

  const doc = {
    schemaVersion: parsed.schemaVersion || APP_CONFIG.schemaVersion,
    title: String(parsed.title || ''),
    sourceFileName: String(parsed.sourceFileName || fallbackFileName),
    symmetryMode: parsed.symmetryMode || 'average',
    isAsymmetric: Boolean(parsed.isAsymmetric),
    rawMatrix: null,
    nodes,
    edges,
    view: parsed.view || {},
  };

  return computeGraphMetrics(doc);
}

/**
 * Compute a fast Uint8Array visibility mask for the map (canvas, hit-test, Spotlight, SVG)
 * that matches the sidebar list identically:
 * - When doc.view.pinnedOnly is enabled (and >=1 item is pinned), restricts to pinned items.
 * - When rawQuery is non-empty, restricts to items whose labels match the query.
 * - Returns null when neither filter is active (all items visible — zero-cost fast path).
 */
export function computeVisibleMask(doc, rawQuery = '') {
  if (!doc) return null;
  const n = doc.nodes.length;
  const pinnedOnly = Boolean(doc.view?.pinnedOnly && doc.nodes.some(node => node.locked));
  const q = String(rawQuery || '').trim().toLowerCase();
  if (!pinnedOnly && !q) return null;

  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const node = doc.nodes[i];
    if (pinnedOnly && !node.locked) continue;
    if (q && !node.label.toLowerCase().includes(q)) continue;
    mask[i] = 1;
  }
  return mask;
}

/**
 * Single source of truth for the unified Sidebar & Score Table and map filter state.
 * Preserves stable document row order (never moving pinned items), matches visibleMask
 * identically, and computes pinned/related highlight sets plus the <=30 score-table cap.
 */
export function buildInspectorModel(doc, rawQuery = '') {
  if (!doc) {
    return {
      query: '',
      visibleMask: null,
      visibleCount: 0,
      totalCount: 0,
      rows: [],
      pinned: [],
      pinnedSet: new Set(),
      relatedSet: new Set(),
      showUnpinAll: false,
      overScoreCap: false,
      canShowScores: false,
    };
  }

  const query = String(rawQuery || '').trim().toLowerCase();
  const visibleMask = computeVisibleMask(doc, query);
  const n = doc.nodes.length;

  const rows = [];
  const pinned = [];
  const pinnedSet = new Set();

  for (let i = 0; i < n; i++) {
    if (doc.nodes[i].locked) {
      pinned.push(i);
      pinnedSet.add(i);
    }
    if (!visibleMask || visibleMask[i]) {
      rows.push(i);
    }
  }

  const relatedSet = new Set();
  if (pinned.length > 0) {
    const { edgeLower, edgeUpper } = doc.view;
    for (const pIdx of pinned) {
      for (const link of doc.nodes[pIdx].links) {
        if (pinnedSet.has(link.target)) continue;
        if (link.score > 0 && link.score >= edgeLower && link.score <= edgeUpper) {
          relatedSet.add(link.target);
        }
      }
    }
  }

  const maxRows = APP_CONFIG.maxInlineEditorItems;
  const overScoreCap = rows.length > maxRows;

  return {
    query,
    visibleMask,
    visibleCount: rows.length,
    totalCount: n,
    rows,
    pinned,
    pinnedSet,
    relatedSet,
    showUnpinAll: pinned.length > 1,
    overScoreCap,
    canShowScores: !overScoreCap,
  };
}

/**
 * Compute normalized edge-score distribution histogram (bins in [0, 1]) for the scrubber track.
 * Returns { counts: Uint32Array, maxCount: number, totalActive: number }.
 */
export function computeEdgeHistogram(doc, bins = 16, visibleMask = null) {
  const counts = new Uint32Array(bins);
  if (!doc) return { counts, maxCount: 0, totalActive: 0 };
  const edges = doc.activeEdges || doc.edges;
  let maxCount = 0;
  let totalActive = 0;
  for (let k = 0; k < edges.length; k++) {
    const e = edges[k];
    if (e.score <= 0) continue;
    if (visibleMask && (!visibleMask[e.i] || !visibleMask[e.j])) continue;
    const b = Math.min(bins - 1, Math.max(0, Math.floor(e.score * bins)));
    counts[b]++;
    totalActive++;
    if (counts[b] > maxCount) maxCount = counts[b];
  }
  return { counts, maxCount, totalActive };
}

/**
 * Create a brand-new blank editable document (<= maxInlineEditorItems) ready for live authoring.
 */
export function createBlankDocument(title = '', initialLabels = ['Item 1', 'Item 2', 'Item 3']) {
  const labels = Array.isArray(initialLabels) && initialLabels.length >= 2
    ? initialLabels
      .slice(0, APP_CONFIG.maxInlineEditorItems)
      .map((l, idx) => String(l || `Item ${idx + 1}`).trim() || `Item ${idx + 1}`)
    : ['Item 1', 'Item 2', 'Item 3'];

  const n = labels.length;
  const nodes = labels.map((label, idx) => ({
    id: `n${idx}`,
    label,
    x: NaN,
    y: NaN,
    locked: false,
    customColor: null,
  }));

  const edges = [];
  for (let i = 0; i < n - 1; i++) {
    for (let j = i + 1; j < n; j++) {
      edges.push({ i, j, score: 0 });
    }
  }

  const doc = {
    schemaVersion: APP_CONFIG.schemaVersion,
    title: String(title || '').trim(),
    sourceFileName: 'Untitled',
    symmetryMode: 'average',
    isAsymmetric: false,
    rawMatrix: null,
    nodes,
    edges,
    view: defaultViewState(),
  };

  return computeGraphMetrics(doc);
}

/**
 * Look up the relationship score between node indices i and j (0 if invalid or same).
 */
export function getEdgeScore(doc, i, j) {
  if (!doc) return 0;
  const idx = upperTriangleIndex(doc.nodes.length, i, j);
  if (idx === -1) return 0;
  const candidate = doc.edges[idx];
  const a = i < j ? i : j;
  const b = i < j ? j : i;
  if (candidate && candidate.i === a && candidate.j === b) {
    return candidate.score;
  }
  const found = doc.edges.find(e => e.i === a && e.j === b);
  return found ? found.score : 0;
}

/**
 * Set the symmetric relationship score (clamped to [0, 1]) between nodes i and j,
 * then recompute graph metrics (node sizes, colors, activeEdges, adjacency lists, draw order).
 */
export function setEdgeScore(doc, i, j, score) {
  if (!doc) return 0;
  const idx = upperTriangleIndex(doc.nodes.length, i, j);
  if (idx === -1) return 0;

  const a = i < j ? i : j;
  const b = i < j ? j : i;
  const clamped = Number.isFinite(Number(score))
    ? Math.max(0, Math.min(1, Math.round(Number(score) * 1000) / 1000))
    : 0;

  let edge = doc.edges[idx];
  if (!edge || edge.i !== a || edge.j !== b) {
    edge = doc.edges.find(e => e.i === a && e.j === b);
  }
  if (!edge) return 0;

  edge.score = clamped;
  doc.rawMatrix = null;
  doc.isAsymmetric = false;
  computeGraphMetrics(doc);
  return clamped;
}

/**
 * Generate the next unused node id (n0, n1, ...) so deletions never cause id collisions.
 */
function nextNodeId(nodes) {
  let maxNum = -1;
  for (const node of nodes) {
    const m = /^n(\d+)$/.exec(node.id || '');
    if (m) maxNum = Math.max(maxNum, Number(m[1]));
  }
  return `n${Math.max(maxNum + 1, nodes.length)}`;
}

/**
 * Append a new item to a document (enforcing maxInlineEditorItems cap),
 * rebuild canonical upper-triangle edges preserving all existing scores,
 * and recompute metrics. Returns the new node index.
 */
export function addNode(doc, label, position = null) {
  if (!doc) throw new Error('No document loaded.');
  const maxItems = APP_CONFIG.maxInlineEditorItems;
  if (doc.nodes.length >= maxItems) {
    throw new Error(`Built-in editor is capped at ${maxItems} items.`);
  }
  const cleanLabel = String(label || '').trim().slice(0, 64);
  if (!cleanLabel) {
    throw new Error('Item label cannot be empty.');
  }

  const prevN = doc.nodes.length;
  const scoreMap = new Float64Array(prevN * prevN);
  for (const e of doc.edges) {
    scoreMap[e.i * prevN + e.j] = e.score;
  }

  const newIdx = prevN;
  const x = position && Number.isFinite(position.x) ? position.x : NaN;
  const y = position && Number.isFinite(position.y) ? position.y : NaN;

  doc.nodes.push({
    id: nextNodeId(doc.nodes),
    label: cleanLabel,
    x,
    y,
    locked: false,
    customColor: null,
  });

  const nextN = doc.nodes.length;
  const edges = [];
  for (let i = 0; i < nextN - 1; i++) {
    for (let j = i + 1; j < nextN; j++) {
      const s = j < prevN ? scoreMap[i * prevN + j] : 0;
      edges.push({ i, j, score: s });
    }
  }

  doc.edges = edges;
  doc.rawMatrix = null;
  doc.isAsymmetric = false;
  computeGraphMetrics(doc);
  return newIdx;
}

/**
 * Remove an item by index (keeping at least 2 items), re-index all remaining
 * edges cleanly in canonical upper-triangle order, and recompute metrics.
 */
export function removeNode(doc, index) {
  if (!doc) throw new Error('No document loaded.');
  const prevN = doc.nodes.length;
  if (prevN <= 2) {
    throw new Error('A network must keep at least 2 items.');
  }
  if (!Number.isInteger(index) || index < 0 || index >= prevN) {
    throw new Error('Invalid item index.');
  }

  const scoreMap = new Float64Array(prevN * prevN);
  for (const e of doc.edges) {
    scoreMap[e.i * prevN + e.j] = e.score;
  }

  const keptOldIndices = [];
  for (let i = 0; i < prevN; i++) {
    if (i !== index) keptOldIndices.push(i);
  }

  doc.nodes.splice(index, 1);

  const nextN = doc.nodes.length;
  const edges = [];
  for (let i = 0; i < nextN - 1; i++) {
    const oldI = keptOldIndices[i];
    for (let j = i + 1; j < nextN; j++) {
      const oldJ = keptOldIndices[j];
      edges.push({ i, j, score: scoreMap[oldI * prevN + oldJ] });
    }
  }

  doc.edges = edges;
  doc.rawMatrix = null;
  doc.isAsymmetric = false;
  computeGraphMetrics(doc);
  return doc;
}

/**
 * Rename a node in place (trimmed, max 64 chars). Returns true if updated.
 */
export function renameNode(doc, index, label) {
  if (!doc || index < 0 || index >= doc.nodes.length) return false;
  const clean = String(label || '').trim().slice(0, 64);
  if (!clean) return false;
  if (doc.nodes[index].label === clean) return false;
  doc.nodes[index].label = clean;
  return true;
}

/**
 * Set or clear a node's manual custom color and update its cached RGB.
 * Returns true if the color changed.
 */
export function setNodeColor(doc, index, color) {
  if (!doc || index < 0 || index >= doc.nodes.length) return false;
  const next = typeof color === 'string' && color ? color : null;
  const node = doc.nodes[index];
  if (node.customColor === next) return false;
  node.customColor = next;
  node.customRgb = next ? hexToRgb(next) : null;
  return true;
}
