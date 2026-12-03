// Canonical Nodal document model, metrics, node color/size mapping,
// Inspector neighbor queries (ALL LINKED vs ONLY IN COMMON), and JSON I/O.

import { APP_CONFIG, NODE_COLOR_RAMP, PHYSICS_DEFAULTS } from './config.js';
import { parseMatrixText, resolveSymmetricEdges } from './csv.js';

export function defaultViewState() {
  return {
    edgeLower: 0.0,
    edgeUpper: 1.0,
    showNodes: true,
    showEdges: true,
    showLabels: true,
    showColors: true,
    uniformSize: false,
    twilight: false,
    lockAll: false,
    pinnedOnly: false,
    commonOnly: false,
    zoom: 1.0,
    xpan: 0.0,
    ypan: 0.0,
  };
}

/**
 * Convert HSB (h in [0, 360], s in [0, 1], b in [0, 1]) to #RRGGBB hex.
 */
export function hsbToHex(h, s, b) {
  const c = b * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = b - c;
  let r = 0, g = 0, bl = 0;
  if (h < 60) { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; bl = x; }
  else if (h < 240) { g = x; bl = c; }
  else if (h < 300) { r = x; bl = c; }
  else { r = c; bl = x; }
  const toHex = v => Math.round((v + m) * 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(bl)}`;
}

/**
 * Parse a #RRGGBB hex string into { r, g, b }.
 */
export function hexToRgb(hex) {
  const clean = (hex || '#999999').replace('#', '');
  const n = parseInt(clean.length === 3
    ? clean.split('').map(c => c + c).join('')
    : clean, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/**
 * Linearly blend two #RRGGBB hex colors.
 */
export function lerpHex(hexA, hexB, t = 0.5) {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  const r = Math.round(a.r + (b.r - a.r) * t);
  const g = Math.round(a.g + (b.g - a.g) * t);
  const bl = Math.round(a.b + (b.b - a.b) * t);
  return `rgb(${r},${g},${bl})`;
}

/**
 * Sample a multi-stop [[stop, '#RRGGBB'], ...] color ramp at t in [0, 1],
 * returning a #RRGGBB hex string.
 */
export function sampleColorRamp(ramp, t) {
  const u = Math.max(0, Math.min(1, Number(t) || 0));
  if (!Array.isArray(ramp) || ramp.length === 0) return '#4E93B8';
  if (u <= ramp[0][0]) return ramp[0][1];
  const last = ramp[ramp.length - 1];
  if (u >= last[0]) return last[1];

  for (let k = 0; k < ramp.length - 1; k++) {
    const [s0, hex0] = ramp[k];
    const [s1, hex1] = ramp[k + 1];
    if (u <= s1) {
      const f = s1 > s0 ? (u - s0) / (s1 - s0) : 0;
      const a = hexToRgb(hex0);
      const b = hexToRgb(hex1);
      const toHex = v => Math.round(v).toString(16).padStart(2, '0');
      const r = a.r + (b.r - a.r) * f;
      const g = a.g + (b.g - a.g) * f;
      const bl = a.b + (b.b - a.b) * f;
      return `#${toHex(r)}${toHex(g)}${toHex(bl)}`;
    }
  }
  return last[1];
}

/**
 * Compute node degree, weighted strength, importance (degree * strength),
 * auto diameter, auto color (multi-stop cerulean -> cobalt -> plum -> tangerine),
 * and per-node sorted adjacency lists.
 */
export function computeGraphMetrics(doc) {
  const n = doc.nodes.length;
  const adj = Array.from({ length: n }, () => []);
  const degree = new Int32Array(n);
  const strength = new Float32Array(n).fill(1.0);

  for (const e of doc.edges) {
    adj[e.i].push({ target: e.j, score: e.score });
    adj[e.j].push({ target: e.i, score: e.score });
    if (e.score > 0) {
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
  if (!Number.isFinite(minMetric)) { minMetric = 0; maxMetric = 1; }

  const span = Math.max(maxMetric - minMetric, 1e-6);
  const { minNodeSize, maxNodeSize } = PHYSICS_DEFAULTS;

  for (let i = 0; i < n; i++) {
    const t = (metric[i] - minMetric) / span; // 0 = peripheral, 1 = strongest hub
    const node = doc.nodes[i];
    node.degree = degree[i];
    node.strength = strength[i];
    node.importance = metric[i];
    node.autoDiameter = minNodeSize + t * (maxNodeSize - minNodeSize);
    // Multi-stop cerulean -> cobalt -> plum -> tangerine ramp with mild easing
    // so right-skewed importance distributions spread across the full palette
    const colorT = Math.pow(t, 0.7);
    node.autoColor = sampleColorRamp(NODE_COLOR_RAMP, colorT);
    node.links = adj[i];
  }

  // Draw order: larger hubs drawn first so smaller nodes remain clickable on top
  doc.drawOrder = doc.nodes
    .map((_, idx) => idx)
    .sort((a, b) => doc.nodes[b].importance - doc.nodes[a].importance);

  doc.minMetric = minMetric;
  doc.maxMetric = maxMetric;
  return doc;
}

/**
 * Build a fresh document from CSV / TSV text.
 */
export function createDocumentFromMatrixText(rawText, sourceFileName = 'Imported.csv', symmetryMode = 'average') {
  const parsed = parseMatrixText(rawText);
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
    nodes,
    edges,
    view: defaultViewState(),
  };

  return computeGraphMetrics(doc);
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
 * Serialize a document into canonical human-readable JSON for local file persistence.
 */
export function serializeDocument(doc) {
  const payload = {
    schemaVersion: APP_CONFIG.schemaVersion,
    app: APP_CONFIG.name,
    savedAt: new Date().toISOString(),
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
    edges: doc.edges
      .filter(e => e.score > 0)
      .map(e => [e.i, e.j, Number(e.score.toFixed(6))]),
    view: { ...defaultViewState(), ...doc.view },
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * Deserialize a saved .nodal.json file back into a live document (rebuilding 0-score
 * all-pairs edges so physics behaves identically after reload).
 */
export function deserializeDocument(jsonText, fallbackFileName = 'Project.json') {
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
  const scoreMap = new Float32Array(n * n);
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
    customColor: typeof nd.customColor === 'string' ? nd.customColor : null,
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
    view: { ...defaultViewState(), ...(parsed.view || {}) },
  };

  return computeGraphMetrics(doc);
}

/**
 * Compute Inspector linked-neighbor list for a set of locked node indices,
 * honoring edgeLower/edgeUpper range and commonOnly (intersection vs union).
 * Returns [{ index, score }] sorted descending by score.
 */
export function queryInspectorNeighbors(doc, lockedIndices) {
  if (!doc || lockedIndices.length === 0) return [];
  const { edgeLower, edgeUpper, commonOnly } = doc.view;
  const lockedSet = new Set(lockedIndices);

  const neighborMaps = lockedIndices.map(idx => {
    const map = new Map();
    for (const link of doc.nodes[idx].links) {
      if (lockedSet.has(link.target)) continue;
      if (link.score >= edgeLower && link.score <= edgeUpper && link.score > 0) {
        map.set(link.target, link.score);
      }
    }
    return map;
  });

  const combined = new Map();
  if (commonOnly) {
    const first = neighborMaps[0];
    for (const [target, score] of first.entries()) {
      let minScore = score;
      let inAll = true;
      for (let m = 1; m < neighborMaps.length; m++) {
        if (!neighborMaps[m].has(target)) {
          inAll = false;
          break;
        }
        minScore = Math.min(minScore, neighborMaps[m].get(target));
      }
      if (inAll) combined.set(target, minScore);
    }
  } else {
    for (const map of neighborMaps) {
      for (const [target, score] of map.entries()) {
        const prev = combined.get(target);
        if (prev === undefined || score > prev) combined.set(target, score);
      }
    }
  }

  return Array.from(combined.entries())
    .map(([index, score]) => ({ index, score }))
    .sort((a, b) => b.score - a.score);
}

/**
 * Compute a fast Uint8Array visibility mask for the map (canvas, hit-test, Spotlight, SVG).
 * - When doc.view.pinnedOnly is enabled AND at least one item is pinned, hides every unpinned item.
 * - Otherwise returns null when the query is empty (all items visible — zero-cost fast path),
 *   or keeps pinned items visible alongside items matching the Inspector search query.
 */
export function computeVisibleMask(doc, rawQuery = '') {
  if (!doc) return null;
  const n = doc.nodes.length;
  if (doc.view?.pinnedOnly && doc.nodes.some(node => node.locked)) {
    const mask = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (doc.nodes[i].locked) mask[i] = 1;
    }
    return mask;
  }
  const q = String(rawQuery || '').trim().toLowerCase();
  if (!q) return null;
  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const node = doc.nodes[i];
    if (node.locked || node.label.toLowerCase().includes(q)) {
      mask[i] = 1;
    }
  }
  return mask;
}

/**
 * Single source of truth for the Inspector sidebar and map filter state.
 * Partitions visible items cleanly into pinned, linked (when >=1 pinned), and others
 * with zero duplicate items across sections and deterministic visibility flags.
 */
export function buildInspectorModel(doc, rawQuery = '') {
  if (!doc) {
    return {
      query: '',
      visibleMask: null,
      visibleCount: 0,
      totalCount: 0,
      pinned: [],
      showUnpinAll: false,
      linked: [],
      showLinked: false,
      canToggleCommon: false,
      linkedHeading: 'Linked to Any Pinned',
      others: [],
    };
  }

  const query = String(rawQuery || '').trim().toLowerCase();
  const visibleMask = computeVisibleMask(doc, query);
  const n = doc.nodes.length;

  let visibleCount = n;
  if (visibleMask) {
    visibleCount = 0;
    for (let i = 0; i < n; i++) if (visibleMask[i]) visibleCount++;
  }

  const pinned = [];
  const pinnedSet = new Set();
  for (let i = 0; i < n; i++) {
    if (doc.nodes[i].locked) {
      pinned.push(i);
      pinnedSet.add(i);
    }
  }

  const showLinked = pinned.length > 0;
  const canToggleCommon = pinned.length > 1;
  const effectiveCommonOnly = canToggleCommon && Boolean(doc.view.commonOnly);

  const matchesQuery = idx => !query || doc.nodes[idx].label.toLowerCase().includes(query);

  const linked = [];
  const linkedSet = new Set();
  if (showLinked) {
    // Query neighbors using effectiveCommonOnly (1 pinned item always uses union)
    const prevCommon = doc.view.commonOnly;
    doc.view.commonOnly = effectiveCommonOnly;
    const neighbors = queryInspectorNeighbors(doc, pinned);
    doc.view.commonOnly = prevCommon;

    for (const item of neighbors) {
      if (!matchesQuery(item.index)) continue;
      linked.push(item.index);
      linkedSet.add(item.index);
    }
  }

  const others = [];
  for (let i = 0; i < n; i++) {
    if (pinnedSet.has(i) || linkedSet.has(i)) continue;
    if (!matchesQuery(i)) continue;
    others.push(i);
  }
  others.sort((a, b) => doc.nodes[a].label.localeCompare(doc.nodes[b].label));

  return {
    query,
    visibleMask,
    visibleCount,
    totalCount: n,
    pinned,
    showUnpinAll: pinned.length > 1,
    linked,
    showLinked,
    canToggleCommon,
    linkedHeading: effectiveCommonOnly ? 'Shared by All Pinned' : 'Linked to Any Pinned',
    others,
  };
}

/**
 * Return true when a document is within the inline score editor's item cap (<=20).
 */
export function canUseInlineEditor(doc) {
  return Boolean(doc && doc.nodes.length <= APP_CONFIG.maxInlineEditorItems);
}

/**
 * Create a brand-new blank editable document (<=20 items) ready for live authoring.
 */
export function createBlankDocument(title = '', initialLabels = ['Item 1', 'Item 2', 'Item 3']) {
  const labels = Array.isArray(initialLabels) && initialLabels.length >= 2
    ? initialLabels.slice(0, APP_CONFIG.maxInlineEditorItems).map((l, idx) => String(l || `Item ${idx + 1}`).trim() || `Item ${idx + 1}`)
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
  if (!doc || i === j) return 0;
  const n = doc.nodes.length;
  if (i < 0 || j < 0 || i >= n || j >= n) return 0;
  const a = Math.min(i, j);
  const b = Math.max(i, j);
  const idx = a * n - (a * (a + 1)) / 2 + (b - a - 1);
  const candidate = doc.edges[idx];
  if (candidate && candidate.i === a && candidate.j === b) {
    return candidate.score;
  }
  const found = doc.edges.find(e => e.i === a && e.j === b);
  return found ? found.score : 0;
}

/**
 * Set the symmetric relationship score (clamped to [0, 1]) between nodes i and j,
 * then recompute graph metrics (node sizes, colors, adjacency lists, draw order).
 */
export function setEdgeScore(doc, i, j, score) {
  if (!doc || i === j) return 0;
  const n = doc.nodes.length;
  if (i < 0 || j < 0 || i >= n || j >= n) return 0;

  const a = Math.min(i, j);
  const b = Math.max(i, j);
  const clamped = Number.isFinite(Number(score))
    ? Math.max(0, Math.min(1, Math.round(Number(score) * 1000) / 1000))
    : 0;

  const idx = a * n - (a * (a + 1)) / 2 + (b - a - 1);
  let edge = doc.edges[idx];
  if (!edge || edge.i !== a || edge.j !== b) {
    edge = doc.edges.find(e => e.i === a && e.j === b);
  }
  if (edge) {
    edge.score = clamped;
  } else {
    doc.edges.push({ i: a, j: b, score: clamped });
  }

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
  const cleanLabel = String(label || '').trim();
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
 * Rename a node in place. Returns true if updated.
 */
export function renameNode(doc, index, label) {
  if (!doc || index < 0 || index >= doc.nodes.length) return false;
  const clean = String(label || '').trim();
  if (!clean) return false;
  doc.nodes[index].label = clean;
  return true;
}
