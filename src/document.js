// Document creation and edits. Each pair owns both directional scores.
import { APP_CONFIG } from './config.js';
import { buildMatrixFromGrid, parseMatrixText, resolveSymmetricEdges } from './csv.js';
import { hexToRgb } from './visuals.js';
import { computeGraphMetrics, defaultViewState } from './graph.js';

export function resolvePairScore(ab, ba, symmetryMode = 'average') {
  if (symmetryMode === 'upper') return ab;
  if (symmetryMode === 'max') return Math.max(ab, ba);
  return (ab + ba) * 0.5;
}

export function cleanEdgeLabel(raw) {
  return String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 96);
}

function clampEdgeScore(raw) {
  const num = Number(raw);
  return Number.isFinite(num)
    ? Math.max(0, Math.min(1, Math.round(num * 1000) / 1000))
    : 0;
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

export function createDocumentFromParsedMatrix(parsed, sourceFileName, symmetryMode = 'average') {
  const n = parsed.labels.length;
  const edges = resolveSymmetricEdges(n, parsed.rawMatrix, symmetryMode, parsed.rawLabels || null);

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
    mode: '1-mode',
    symmetryMode,
    isAsymmetric: parsed.isAsymmetric,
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
 * Re-apply a different symmetryMode ('average' | 'max' | 'upper') for pair physics/effective scores.
 */
export function applySymmetryMode(doc, symmetryMode) {
  doc.symmetryMode = symmetryMode;
  for (const edge of doc.edges) {
    edge.score = resolvePairScore(edge.ab, edge.ba, symmetryMode);
  }
  return computeGraphMetrics(doc);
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
      edges.push({ i, j, score: 0, ab: 0, ba: 0, label: '' });
    }
  }

  const doc = {
    schemaVersion: APP_CONFIG.schemaVersion,
    title: String(title || '').trim(),
    sourceFileName: 'Untitled',
    mode: '1-mode',
    symmetryMode: 'average',
    isAsymmetric: false,
    nodes,
    edges,
    view: defaultViewState(),
  };

  return computeGraphMetrics(doc);
}

/**
 * Look up the canonical pair record for nodes i and j (null if invalid or same).
 */
export function getEdgePair(doc, i, j) {
  if (!doc) return null;
  const idx = upperTriangleIndex(doc.nodes.length, i, j);
  if (idx === -1) return null;
  const a = i < j ? i : j;
  const b = i < j ? j : i;
  const candidate = doc.edges[idx];
  if (candidate && candidate.i === a && candidate.j === b) return candidate;
  return doc.edges.find(e => e.i === a && e.j === b) || null;
}

/**
 * Look up the symmetric / averaged pair score between node indices i and j (0 if invalid or same).
 */
export function getEdgeScore(doc, i, j) {
  const edge = getEdgePair(doc, i, j);
  return edge ? edge.score : 0;
}

/**
 * Look up the directed score from -> to (0 if invalid or same).
 */
export function getDirectedEdgeScore(doc, from, to) {
  const edge = getEdgePair(doc, from, to);
  if (!edge) return 0;
  return from < to ? (Number.isFinite(edge.ab) ? edge.ab : edge.score) : (Number.isFinite(edge.ba) ? edge.ba : edge.score);
}

/**
 * Look up the singular free-text relationship label for pair (from, to) ('' if unset).
 */
export function getDirectedEdgeLabel(doc, from, to) {
  const edge = getEdgePair(doc, from, to);
  return edge ? (edge.label || '') : '';
}

/**
 * Set the symmetric relationship score (clamped to [0, 1]) between nodes i and j,
 * updating both directions equally and recomputing graph metrics.
 */
export function setEdgeScore(doc, i, j, score) {
  return updateEdgePair(doc, i, j, { ab: score, ba: score })?.score ?? 0;
}

/**
 * Update a directed score (from -> to) and/or the edge's singular relationship label,
 * preserving the reverse score unless mirror === true. Typing a non-empty label on an
 * empty (0) direction auto-seeds score to defaultScoreForLabel (0.5).
 */
export function setDirectedEdge(
  doc,
  from,
  to,
  { score, label, mirror = false, defaultScoreForLabel = 0.5 } = {}
) {
  const edge = getEdgePair(doc, from, to);
  if (!edge) return null;

  const empty = edge.ab === 0 && edge.ba === 0;
  if (score === undefined && empty && cleanEdgeLabel(label) && !edge.label) {
    score = defaultScoreForLabel;
  }
  return updateEdgePair(doc, from, to, { ab: score, ba: mirror ? score : undefined, label });
}

/**
 * Copy from -> to's score onto to -> from so the pair becomes non-directional.
 */
export function mirrorEdgePair(doc, from, to) {
  const edge = getEdgePair(doc, from, to);
  if (!edge) return null;
  const srcScore = getDirectedEdgeScore(doc, from, to);
  return setDirectedEdge(doc, from, to, { score: srcScore, mirror: true });
}

// Patch scores follow the caller’s order: ab is i → j, even when i > j.
export function updateEdgePair(doc, i, j, { ab, ba, label } = {}) {
  const edge = getEdgePair(doc, i, j);
  if (!edge) return null;

  const oldAB = edge.ab;
  const oldBA = edge.ba;
  if (ab !== undefined) edge[i < j ? 'ab' : 'ba'] = clampEdgeScore(ab);
  if (ba !== undefined) edge[i < j ? 'ba' : 'ab'] = clampEdgeScore(ba);
  if (label !== undefined) {
    edge.label = cleanEdgeLabel(label);
    if (edge.dirMeta) {
      const domKey = edge.ab >= edge.ba ? 'ab' : 'ba';
      if (edge.dirMeta[domKey]) {
        edge.dirMeta[domKey] = { ...edge.dirMeta[domKey], label: edge.label };
      }
    }
  }
  if (edge.ab === 0 && edge.ba === 0 && !edge.label && edge.dirMeta) {
    delete edge.dirMeta;
  }

  if (oldAB !== edge.ab || oldBA !== edge.ba) {
    edge.score = resolvePairScore(edge.ab, edge.ba, doc.symmetryMode);
    computeGraphMetrics(doc);
    doc.isAsymmetric = doc.hasDirectionalEdges;
  } else if (label !== undefined) {
    doc.hasEdgeLabels = Boolean(edge.label) || doc.edges.some(e => e.label);
  }
  return edge;
}

function cloneEdgeForPair(prev, i, j) {
  if (!prev) return { i, j, score: 0, ab: 0, ba: 0, label: '' };
  const next = {
    i,
    j,
    score: prev.score,
    ab: Number.isFinite(prev.ab) ? prev.ab : prev.score,
    ba: Number.isFinite(prev.ba) ? prev.ba : prev.score,
    label: prev.label || '',
  };
  if (Array.isArray(prev.tags) && prev.tags.length > 0) next.tags = prev.tags.slice();
  if (prev.attrs && typeof prev.attrs === 'object') next.attrs = { ...prev.attrs };
  if (prev.dirMeta && typeof prev.dirMeta === 'object') {
    next.dirMeta = {
      ...(prev.dirMeta.ab ? { ab: { ...prev.dirMeta.ab, ...(prev.dirMeta.ab.tags ? { tags: prev.dirMeta.ab.tags.slice() } : {}), ...(prev.dirMeta.ab.attrs ? { attrs: { ...prev.dirMeta.ab.attrs } } : {}) } } : {}),
      ...(prev.dirMeta.ba ? { ba: { ...prev.dirMeta.ba, ...(prev.dirMeta.ba.tags ? { tags: prev.dirMeta.ba.tags.slice() } : {}), ...(prev.dirMeta.ba.attrs ? { attrs: { ...prev.dirMeta.ba.attrs } } : {}) } } : {}),
    };
  }
  return next;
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
  const edgeMap = new Map();
  for (const e of doc.edges) {
    edgeMap.set(e.i * prevN + e.j, e);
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
      const prev = j < prevN ? edgeMap.get(i * prevN + j) : null;
      edges.push(cloneEdgeForPair(prev, i, j));
    }
  }

  doc.edges = edges;
  computeGraphMetrics(doc);
  doc.isAsymmetric = doc.hasDirectionalEdges;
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

  const edgeMap = new Map();
  for (const e of doc.edges) {
    edgeMap.set(e.i * prevN + e.j, e);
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
      const prev = edgeMap.get(oldI * prevN + oldJ);
      edges.push(cloneEdgeForPair(prev, i, j));
    }
  }

  doc.edges = edges;
  computeGraphMetrics(doc);
  doc.isAsymmetric = doc.hasDirectionalEdges;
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
