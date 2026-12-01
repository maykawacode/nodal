// Canonical Network Explorer document model, metrics, HSB color/size mapping,
// Inspector neighbor queries (ALL LINKED vs ONLY IN COMMON), and JSON I/O.

import { APP_CONFIG, PHYSICS_DEFAULTS } from './config.js';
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
 * Compute node degree, weighted strength, importance (degree * strength),
 * auto diameter, auto HSB color (cool teal-green -> lime -> warm amber-orange
 * matching NetworkDemo.mp4), and per-node sorted adjacency lists.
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
    // Cool emerald/teal (156 deg) -> lime (92 deg) -> warm amber-orange (30 deg)
    const hue = 156 - t * 126;
    node.autoColor = hsbToHex(hue, 0.78, 0.88);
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
 * Deserialize a saved .netexp.json file back into a live document (rebuilding 0-score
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
