// Derived graph state, view constraints and read-only queries.
import { APP_CONFIG, NODE_COLOR_RAMP, PHYSICS_DEFAULTS, clampZoom } from './config.js';
import {
  GRAPH_FILTERS, defaultFilterState, visibleEdgeScore, hasActiveNodeFilter,
  hexToRgb, nodePassesFilters, sampleColorRamp,
} from './visuals.js';

export function defaultViewState() {
  return {
    edgeLower: 0.0,
    edgeUpper: 1.0,
    showNodes: true,
    showEdges: true,
    showLabels: true,
    showEdgeLabels: true,
    showDirection: true,
    showColors: true,
    uniformSize: false,
    twilight: false,
    pinnedOnly: false,
    filters: defaultFilterState(),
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
 * - zoom clamped and pan finite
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

  const srcFilters = src.filters && typeof src.filters === 'object' ? src.filters : {};
  const filters = defaultFilterState();
  for (let i = 0; i < GRAPH_FILTERS.length; i++) {
    const f = GRAPH_FILTERS[i];
    let rawVal = Boolean(srcFilters[f.id]);
    // Preserve backward compatibility with legacy view.pinnedOnly field
    if (f.id === 'pinnedNodes' && srcFilters.pinnedNodes === undefined && src.pinnedOnly !== undefined) {
      rawVal = Boolean(src.pinnedOnly);
    }
    filters[f.id] = f.isAvailable(doc) ? rawVal : false;
  }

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
    showEdgeLabels: src.showEdgeLabels !== undefined ? Boolean(src.showEdgeLabels) : defaults.showEdgeLabels,
    showDirection: src.showDirection !== undefined ? Boolean(src.showDirection) : defaults.showDirection,
    showColors: src.showColors !== undefined ? Boolean(src.showColors) : defaults.showColors,
    uniformSize: src.uniformSize !== undefined ? Boolean(src.uniformSize) : defaults.uniformSize,
    twilight: src.twilight !== undefined ? Boolean(src.twilight) : defaults.twilight,
    pinnedOnly: filters.pinnedNodes,
    filters,
    minNodeSize,
    maxNodeSize,
    zoom: Number.isFinite(src.zoom) ? clampZoom(src.zoom) : defaults.zoom,
    xpan: Number.isFinite(src.xpan) ? src.xpan : defaults.xpan,
    ypan: Number.isFinite(src.ypan) ? src.ypan : defaults.ypan,
  };
  return doc.view;
}

/**
 * Compute node degree, weighted strength, importance (degree * strength),
 * auto diameter, auto color (cerulean -> indigo -> plum -> tangerine),
 * cached RGB channels, compact activeEdges (score > 0), and sorted adjacency lists.
 */
export function computeGraphMetrics(doc) {
  const n = doc.nodes.length;
  const adj = Array.from({ length: n }, () => []);
  const degree = new Int32Array(n);
  const inDegree = new Int32Array(n);
  const outDegree = new Int32Array(n);
  const strength = new Float32Array(n).fill(1.0);
  const activeEdges = [];
  let hasDirectionalEdges = false;
  let hasEdgeLabels = false;

  for (let k = 0; k < doc.edges.length; k++) {
    const e = doc.edges[k];
    if (!Number.isFinite(e.ab)) e.ab = e.score;
    if (!Number.isFinite(e.ba)) e.ba = e.score;
    if (typeof e.label !== 'string') {
      e.label = (typeof e.labelAB === 'string' && e.labelAB)
        ? e.labelAB
        : (typeof e.labelBA === 'string' ? e.labelBA : '');
    }

    if (Math.abs(e.ab - e.ba) > 1e-4) hasDirectionalEdges = true;
    if (e.label) hasEdgeLabels = true;

    if (e.score > 0 || e.ab > 0 || e.ba > 0) {
      adj[e.i].push({ target: e.j, edge: e });
      adj[e.j].push({ target: e.i, edge: e });
      activeEdges.push(e);
      degree[e.i]++;
      degree[e.j]++;
      if (e.ab > 0) {
        outDegree[e.i]++;
        inDegree[e.j]++;
      }
      if (e.ba > 0) {
        outDegree[e.j]++;
        inDegree[e.i]++;
      }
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
    adj[i].sort((a, b) => Math.max(b.edge.ab, b.edge.ba) - Math.max(a.edge.ab, a.edge.ba));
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
    node.inDegree = inDegree[i];
    node.outDegree = outDegree[i];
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
  doc.hasDirectionalEdges = hasDirectionalEdges;
  doc.hasEdgeLabels = hasEdgeLabels;
  doc.minMetric = minMetric;
  doc.maxMetric = maxMetric;
  normalizeViewState(doc);
  return doc;
}

// Match a lowercase query against every label slot a link can carry (shared, per-direction, dirMeta).
function edgeMatchesQuery(edge, q) {
  if (!edge || !q) return false;
  const hit = text => typeof text === 'string' && text.toLowerCase().includes(q);
  return hit(edge.label) || hit(edge.labelAB) || hit(edge.labelBA)
    || hit(edge.dirMeta?.ab?.label) || hit(edge.dirMeta?.ba?.label);
}

/**
 * Compute a fast Uint8Array visibility mask for the map (canvas, hit-test, Spotlight, SVG)
 * that matches the sidebar list identically:
 * - When doc.view.pinnedOnly is enabled (and >=1 item is pinned), restricts to pinned items.
 * - When rawQuery is non-empty, restricts to items whose names match OR endpoints of active
 *   links whose relationship labels match the query.
 * - Returns null when neither filter is active (all items visible — zero-cost fast path).
 */
export function computeVisibleMask(doc, rawQuery = '', skipFilterId = null) {
  if (!doc) return null;
  const n = doc.nodes.length;
  const anyNodeFilter = hasActiveNodeFilter(doc, skipFilterId);
  const q = String(rawQuery || '').trim().toLowerCase();
  if (!anyNodeFilter && !q) return null;

  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const node = doc.nodes[i];
    if (anyNodeFilter && !nodePassesFilters(doc, node, i, skipFilterId)) continue;
    if (!q || node.label.toLowerCase().includes(q)) {
      mask[i] = 1;
    }
  }

  if (q) {
    const edges = doc.activeEdges || doc.edges || [];
    for (let k = 0; k < edges.length; k++) {
      const e = edges[k];
      if (!edgeMatchesQuery(e, q)) continue;
      if (visibleEdgeScore(doc, e, null, false) <= 0) continue;
      if (!anyNodeFilter || nodePassesFilters(doc, doc.nodes[e.i], e.i, skipFilterId)) mask[e.i] = 1;
      if (!anyNodeFilter || nodePassesFilters(doc, doc.nodes[e.j], e.j, skipFilterId)) mask[e.j] = 1;
    }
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
      revealMask: null,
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
  // Items Pinned only hides that pointing at an item may bring back: visible without that one rule
  // (search and other filters still apply). Null when Pinned only is off.
  let revealMask = null;
  if (doc.view?.filters?.pinnedNodes && visibleMask) {
    revealMask = computeVisibleMask(doc, query, 'pinnedNodes') || new Uint8Array(n).fill(1);
  }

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
    for (const pIdx of pinned) {
      for (const link of doc.nodes[pIdx].links) {
        if (pinnedSet.has(link.target)) continue;
        if (visibleEdgeScore(doc, link.edge) > 0) relatedSet.add(link.target);
      }
    }
  }

  const maxRows = APP_CONFIG.maxInlineEditorItems;
  const overScoreCap = rows.length > maxRows;

  return {
    query,
    visibleMask,
    revealMask,
    visibleCount: rows.length,
    totalCount: n,
    rows,
    pinned,
    pinnedSet,
    relatedSet,
    showUnpinAll: pinned.length > 0,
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
    const s = visibleEdgeScore(doc, e, visibleMask, false);
    if (s <= 0) continue;
    const b = Math.min(bins - 1, Math.max(0, Math.floor(s * bins)));
    counts[b]++;
    totalActive++;
    if (counts[b] > maxCount) maxCount = counts[b];
  }
  return { counts, maxCount, totalActive };
}
