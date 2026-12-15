// Canonical .nodal v2 project codec (with seamless legacy v1 migration).
//
// Format v2 stores nodes and directed edge rows as compact columnar tables with
// stable string node IDs, trailing-null trimming, omitted default view flags,
// multi-label tags, lossless custom attribute columns, and one-line-per-row JSON.

import { APP_CONFIG } from './config.js';
import { GRAPH_FILTERS, defaultFilterState } from './visuals.js';
import { computeGraphMetrics, defaultViewState } from './graph.js';
import { cleanEdgeLabel, resolvePairScore } from './document.js';

const RESERVED_NODE_COLS = new Set(['id', 'label', 'x', 'y', 'pin', 'color', 'set', 'tags']);
const RESERVED_EDGE_COLS = new Set(['from', 'to', 'w', 'dir', 'label', 'tags']);

const VIEW_OVERRIDE_KEYS = [
  'showNodes',
  'showEdges',
  'showLabels',
  'showEdgeLabels',
  'showDirection',
  'showColors',
  'uniformSize',
  'twilight',
  'minNodeSize',
  'maxNodeSize',
];

function cleanTags(raw) {
  if (!Array.isArray(raw)) return null;
  const out = [];
  const seen = new Set();
  for (let i = 0; i < raw.length; i++) {
    const s = String(raw[i] ?? '').replace(/\s+/g, ' ').trim();
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out.length > 0 ? out : null;
}

function cleanAttrs(raw, reserved) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  let count = 0;
  for (const key of Object.keys(raw)) {
    if (reserved.has(key)) continue;
    const val = raw[key];
    if (val === undefined || val === null || val === '') continue;
    out[key] = val;
    count++;
  }
  return count > 0 ? out : null;
}

function trimTrailingNulls(row) {
  let end = row.length;
  while (end > 0 && (row[end - 1] === null || row[end - 1] === undefined)) {
    end--;
  }
  if (end < row.length) row.length = end;
  return row;
}

function hasObjectKeys(obj) {
  return Boolean(obj && typeof obj === 'object' && Object.keys(obj).length > 0);
}

function roundCoord(val) {
  return Number.isFinite(val) ? Math.round(val * 100) / 100 : 0;
}

function buildDirectedEdgeRecords(doc) {
  const nodes = doc.nodes;
  const records = [];

  for (let k = 0; k < doc.edges.length; k++) {
    const e = doc.edges[k];
    const ab = Number.isFinite(e.ab) ? e.ab : (Number.isFinite(e.score) ? e.score : 0);
    const ba = Number.isFinite(e.ba) ? e.ba : (Number.isFinite(e.score) ? e.score : 0);
    const label = typeof e.label === 'string' ? e.label : '';
    const tags = cleanTags(e.tags);
    const attrs = cleanAttrs(e.attrs, RESERVED_EDGE_COLS);
    const dirMeta = e.dirMeta && typeof e.dirMeta === 'object' ? e.dirMeta : null;
    const hasDirMeta = Boolean(
      dirMeta && (
        dirMeta.ab?.label || dirMeta.ab?.tags?.length || hasObjectKeys(dirMeta.ab?.attrs) ||
        dirMeta.ba?.label || dirMeta.ba?.tags?.length || hasObjectKeys(dirMeta.ba?.attrs)
      )
    );

    const hasAnyPayload = Boolean(label || tags || attrs || hasDirMeta);
    if (ab <= 0 && ba <= 0 && !hasAnyPayload) continue;

    const idA = nodes[e.i]?.id || `n${e.i}`;
    const idB = nodes[e.j]?.id || `n${e.j}`;

    // 1. Inactive pair carrying label/tags/attrs
    if (ab <= 0 && ba <= 0) {
      records.push({ from: idA, to: idB, w: 0, dir: 0, label, tags, attrs });
      continue;
    }

    // 2. Symmetric pair (single undirected row unless distinct per-direction metadata exists)
    if (Math.abs(ab - ba) <= 1e-4 && !hasDirMeta) {
      records.push({ from: idA, to: idB, w: ab, dir: 0, label, tags, attrs });
      continue;
    }

    // 3. One-way directed pair (single directed row in the active direction)
    if (ab > 0 && ba <= 0 && !hasDirMeta) {
      records.push({ from: idA, to: idB, w: ab, dir: 1, label, tags, attrs });
      continue;
    }
    if (ba > 0 && ab <= 0 && !hasDirMeta) {
      records.push({ from: idB, to: idA, w: ba, dir: 1, label, tags, attrs });
      continue;
    }

    // 4. Two-way asymmetric pair (or symmetric pair carrying distinct per-direction metadata)
    if (hasDirMeta) {
      const fwd = dirMeta.ab || {};
      const rev = dirMeta.ba || {};
      if (ab > 0 || fwd.label || fwd.tags?.length || hasObjectKeys(fwd.attrs)) {
        records.push({
          from: idA,
          to: idB,
          w: ab,
          dir: 1,
          label: typeof fwd.label === 'string' ? fwd.label : '',
          tags: cleanTags(fwd.tags),
          attrs: cleanAttrs(fwd.attrs, RESERVED_EDGE_COLS),
        });
      }
      if (ba > 0 || rev.label || rev.tags?.length || hasObjectKeys(rev.attrs)) {
        records.push({
          from: idB,
          to: idA,
          w: ba,
          dir: 1,
          label: typeof rev.label === 'string' ? rev.label : '',
          tags: cleanTags(rev.tags),
          attrs: cleanAttrs(rev.attrs, RESERVED_EDGE_COLS),
        });
      }
    } else if (ab >= ba) {
      records.push({ from: idA, to: idB, w: ab, dir: 1, label, tags, attrs });
      records.push({ from: idB, to: idA, w: ba, dir: 1, label: '', tags: null, attrs: null });
    } else {
      records.push({ from: idA, to: idB, w: ab, dir: 1, label: '', tags: null, attrs: null });
      records.push({ from: idB, to: idA, w: ba, dir: 1, label, tags, attrs });
    }
  }

  return records;
}

function buildNodesTable(doc) {
  const nodes = doc.nodes || [];
  let hasPin = false;
  let hasColor = false;
  let hasSet = false;
  let hasTags = false;
  const extraKeySet = new Set();

  const prepared = nodes.map((nd, idx) => {
    const id = String(nd.id || `n${idx}`);
    const label = String(nd.label || `Item ${idx + 1}`);
    const pin = nd.locked ? 1 : null;
    const color = typeof nd.customColor === 'string' && nd.customColor ? nd.customColor : null;
    const set = typeof nd.set === 'string' && nd.set ? nd.set : null;
    const tags = cleanTags(nd.tags);
    const attrs = cleanAttrs(nd.attrs, RESERVED_NODE_COLS);
    if (pin) hasPin = true;
    if (color) hasColor = true;
    if (set) hasSet = true;
    if (tags) hasTags = true;
    if (attrs) {
      for (const k of Object.keys(attrs)) extraKeySet.add(k);
    }
    return { id, label, x: roundCoord(nd.x), y: roundCoord(nd.y), pin, color, set, tags, attrs };
  });

  const extraKeys = Array.from(extraKeySet).sort();
  const cols = ['id', 'label', 'x', 'y'];
  if (hasPin) cols.push('pin');
  if (hasColor) cols.push('color');
  if (hasSet) cols.push('set');
  if (hasTags) cols.push('tags');
  for (const k of extraKeys) cols.push(k);

  const rows = prepared.map(p => {
    const row = [p.id, p.label, p.x, p.y];
    if (hasPin) row.push(p.pin);
    if (hasColor) row.push(p.color);
    if (hasSet) row.push(p.set);
    if (hasTags) row.push(p.tags);
    for (const k of extraKeys) row.push(p.attrs?.[k] ?? null);
    return trimTrailingNulls(row);
  });

  return { cols, rows };
}

function buildEdgesTable(doc) {
  const records = buildDirectedEdgeRecords(doc);
  let hasDir = false;
  let hasLabel = false;
  let hasTags = false;
  const extraKeySet = new Set();

  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    if (r.dir === 1) hasDir = true;
    if (r.label) hasLabel = true;
    if (r.tags) hasTags = true;
    if (r.attrs) {
      for (const k of Object.keys(r.attrs)) extraKeySet.add(k);
    }
  }

  const extraKeys = Array.from(extraKeySet).sort();
  const cols = ['from', 'to', 'w'];
  if (hasDir) cols.push('dir');
  if (hasLabel) cols.push('label');
  if (hasTags) cols.push('tags');
  for (const k of extraKeys) cols.push(k);

  const rows = records.map(r => {
    const row = [r.from, r.to, r.w];
    if (hasDir) row.push(r.dir);
    if (hasLabel) row.push(r.label || null);
    if (hasTags) row.push(r.tags);
    for (const k of extraKeys) row.push(r.attrs?.[k] ?? null);
    return trimTrailingNulls(row);
  });

  return { cols, rows };
}

function buildCompactView(doc) {
  const defaults = defaultViewState();
  const src = doc.view || {};
  const out = {};

  const zoom = Number.isFinite(src.zoom) ? src.zoom : defaults.zoom;
  const xpan = Number.isFinite(src.xpan) ? src.xpan : defaults.xpan;
  const ypan = Number.isFinite(src.ypan) ? src.ypan : defaults.ypan;
  if (zoom !== defaults.zoom || xpan !== defaults.xpan || ypan !== defaults.ypan) {
    out.camera = { zoom, x: xpan, y: ypan };
  }

  const lo = Number.isFinite(src.edgeLower) ? src.edgeLower : defaults.edgeLower;
  const hi = Number.isFinite(src.edgeUpper) ? src.edgeUpper : defaults.edgeUpper;
  if (lo !== defaults.edgeLower || hi !== defaults.edgeUpper) {
    out.range = [lo, hi];
  }

  const mergedFilters = { ...defaultFilterState(), ...(src.filters || {}) };
  if (src.pinnedOnly && !mergedFilters.pinnedNodes) {
    mergedFilters.pinnedNodes = true;
  }
  const activeFilters = [];
  for (let i = 0; i < GRAPH_FILTERS.length; i++) {
    const id = GRAPH_FILTERS[i].id;
    if (mergedFilters[id]) activeFilters.push(id);
  }
  if (activeFilters.length > 0) {
    out.filters = activeFilters;
  }

  const overrides = {};
  let hasOverride = false;
  for (let i = 0; i < VIEW_OVERRIDE_KEYS.length; i++) {
    const key = VIEW_OVERRIDE_KEYS[i];
    if (src[key] !== undefined && src[key] !== defaults[key]) {
      overrides[key] = src[key];
      hasOverride = true;
    }
  }
  if (hasOverride) {
    out.overrides = overrides;
  }

  return hasObjectKeys(out) ? out : null;
}

/**
 * Format a v2 payload as compact human-readable RFC-8259 JSON:
 * top-level sections use 2-space indentation while each node/edge table row
 * sits cleanly on a single line (3-4x smaller than naive pretty JSON).
 */
function formatV2Json(payload) {
  const formatTable = tbl => {
    const colsLine = `    "cols": ${JSON.stringify(tbl.cols)},`;
    if (tbl.rows.length === 0) {
      return `{\n${colsLine}\n    "rows": []\n  }`;
    }
    const rowLines = tbl.rows.map(r => `      ${JSON.stringify(r)}`).join(',\n');
    return `{\n${colsLine}\n    "rows": [\n${rowLines}\n    ]\n  }`;
  };

  const parts = [];
  for (const [key, val] of Object.entries(payload)) {
    if (val === undefined) continue;
    if (key === 'nodes' || key === 'edges') {
      parts.push(`  ${JSON.stringify(key)}: ${formatTable(val)}`);
    } else if (val !== null && typeof val === 'object') {
      const indented = JSON.stringify(val, null, 2).replace(/\n/g, '\n  ');
      parts.push(`  ${JSON.stringify(key)}: ${indented}`);
    } else {
      parts.push(`  ${JSON.stringify(key)}: ${JSON.stringify(val)}`);
    }
  }
  return `{\n${parts.join(',\n')}\n}`;
}

/**
 * Serialize a document into canonical .nodal v2 JSON.
 * Pass { pretty: false, includeTimestamp: false } for deterministic, compact undo history entries.
 */
export function serializeDocument(doc, { pretty = true, includeTimestamp = true } = {}) {
  const payload = {
    format: 'nodal',
    v: APP_CONFIG.schemaVersion,
  };
  if (includeTimestamp) {
    payload.savedAt = new Date().toISOString();
  }

  const meta = {};
  if (doc.meta && typeof doc.meta === 'object') {
    for (const [k, v] of Object.entries(doc.meta)) {
      if (v !== undefined && v !== null) meta[k] = v;
    }
  }
  if (doc.title) meta.title = doc.title;
  if (doc.mode && doc.mode !== '1-mode') meta.mode = doc.mode;
  if (doc.symmetryMode && doc.symmetryMode !== 'average') meta.symmetry = doc.symmetryMode;
  if (hasObjectKeys(meta)) payload.meta = meta;

  if (hasObjectKeys(doc.sets)) payload.sets = doc.sets;
  if (Array.isArray(doc.collections) && doc.collections.length > 0) {
    payload.collections = doc.collections;
  }

  payload.nodes = buildNodesTable(doc);
  payload.edges = buildEdgesTable(doc);

  const view = buildCompactView(doc);
  if (view) payload.view = view;

  return pretty ? formatV2Json(payload) : JSON.stringify(payload);
}

function mergeTags(a, b) {
  if (!a && !b) return null;
  if (!a) return b.slice();
  if (!b) return a.slice();
  return cleanTags([...a, ...b]);
}

function mergeAttrs(primary, secondary) {
  if (!primary && !secondary) return null;
  return { ...(secondary || {}), ...(primary || {}) };
}

function dirEntryEqual(a, b) {
  const lblA = a?.label || '';
  const lblB = b?.label || '';
  if (lblA !== lblB) return false;
  const tagsA = a?.tags || null;
  const tagsB = b?.tags || null;
  if (Boolean(tagsA) !== Boolean(tagsB)) return false;
  if (tagsA && (tagsA.length !== tagsB.length || tagsA.some((t, idx) => t !== tagsB[idx]))) return false;
  const attrsA = a?.attrs || null;
  const attrsB = b?.attrs || null;
  if (Boolean(attrsA) !== Boolean(attrsB)) return false;
  if (attrsA) {
    const keysA = Object.keys(attrsA);
    const keysB = Object.keys(attrsB);
    if (keysA.length !== keysB.length) return false;
    for (const k of keysA) {
      if (JSON.stringify(attrsA[k]) !== JSON.stringify(attrsB[k])) return false;
    }
  }
  return true;
}

function deserializeV2(parsed, fallbackFileName) {
  const version = Number(parsed.v);
  if (Number.isFinite(version) && version > APP_CONFIG.schemaVersion) {
    throw new Error(
      `This file uses Nodal format v${version}, which is newer than this version of Nodal (v${APP_CONFIG.schemaVersion}).`
    );
  }

  const nodesTbl = parsed.nodes;
  if (!nodesTbl || !Array.isArray(nodesTbl.cols) || !Array.isArray(nodesTbl.rows) || nodesTbl.rows.length < 2) {
    throw new Error('Project file must contain at least 2 nodes.');
  }

  const nodeCols = nodesTbl.cols;
  const nodeColIdx = new Map();
  nodeCols.forEach((name, idx) => nodeColIdx.set(String(name), idx));

  const idxId = nodeColIdx.get('id') ?? -1;
  const idxLabel = nodeColIdx.get('label') ?? -1;
  const idxX = nodeColIdx.get('x') ?? -1;
  const idxY = nodeColIdx.get('y') ?? -1;
  const idxPin = nodeColIdx.get('pin') ?? -1;
  const idxColor = nodeColIdx.get('color') ?? -1;
  const idxSet = nodeColIdx.get('set') ?? -1;
  const idxTags = nodeColIdx.get('tags') ?? -1;
  const extraNodeCols = [];
  for (let c = 0; c < nodeCols.length; c++) {
    const name = String(nodeCols[c]);
    if (!RESERVED_NODE_COLS.has(name)) extraNodeCols.push({ name, idx: c });
  }

  const usedIds = new Set();
  const idToIndex = new Map();
  const nodes = nodesTbl.rows.map((row, idx) => {
    const arr = Array.isArray(row) ? row : [];
    let id = idxId >= 0 && arr[idxId] !== undefined && arr[idxId] !== null && String(arr[idxId]).trim()
      ? String(arr[idxId]).trim()
      : `n${idx}`;
    if (usedIds.has(id)) {
      let suffix = 1;
      while (usedIds.has(`${id}_${suffix}`)) suffix++;
      id = `${id}_${suffix}`;
    }
    usedIds.add(id);
    idToIndex.set(id, idx);

    const rawLabel = idxLabel >= 0 ? arr[idxLabel] : '';
    const rawX = idxX >= 0 ? arr[idxX] : NaN;
    const rawY = idxY >= 0 ? arr[idxY] : NaN;
    const rawColor = idxColor >= 0 ? arr[idxColor] : null;
    const rawSet = idxSet >= 0 ? arr[idxSet] : null;
    const tags = idxTags >= 0 ? cleanTags(arr[idxTags]) : null;

    let attrs = null;
    if (extraNodeCols.length > 0) {
      for (let c = 0; c < extraNodeCols.length; c++) {
        const col = extraNodeCols[c];
        const val = arr[col.idx];
        if (val !== undefined && val !== null && val !== '') {
          if (!attrs) attrs = {};
          attrs[col.name] = val;
        }
      }
    }

    const node = {
      id,
      label: rawLabel !== undefined && rawLabel !== null && String(rawLabel) ? String(rawLabel) : `Item ${idx + 1}`,
      x: typeof rawX === 'number' && Number.isFinite(rawX) ? rawX : NaN,
      y: typeof rawY === 'number' && Number.isFinite(rawY) ? rawY : NaN,
      locked: idxPin >= 0 ? Boolean(arr[idxPin]) : false,
      customColor: typeof rawColor === 'string' && rawColor ? rawColor : null,
    };
    if (typeof rawSet === 'string' && rawSet) node.set = rawSet;
    if (tags) node.tags = tags;
    if (attrs) node.attrs = attrs;
    return node;
  });

  const n = nodes.length;
  const meta = parsed.meta && typeof parsed.meta === 'object' ? parsed.meta : {};
  const symMode = meta.symmetry === 'max' || meta.symmetry === 'upper' ? meta.symmetry : 'average';
  const mode = typeof meta.mode === 'string' && meta.mode ? meta.mode : '1-mode';

  const abMap = new Float64Array(n * n);
  const baMap = new Float64Array(n * n);
  const fwdMetaMap = new Map();
  const revMetaMap = new Map();
  const symMetaMap = new Map();

  const resolveEndpoint = ref => {
    if (typeof ref === 'string') {
      const hit = idToIndex.get(ref);
      return hit !== undefined ? hit : -1;
    }
    if (Number.isInteger(ref) && ref >= 0 && ref < n) return ref;
    return -1;
  };

  const edgesTbl = parsed.edges;
  if (edgesTbl && Array.isArray(edgesTbl.cols) && Array.isArray(edgesTbl.rows)) {
    const edgeCols = edgesTbl.cols;
    const edgeColIdx = new Map();
    edgeCols.forEach((name, idx) => edgeColIdx.set(String(name), idx));

    const eFrom = edgeColIdx.get('from') ?? -1;
    const eTo = edgeColIdx.get('to') ?? -1;
    const eW = edgeColIdx.get('w') ?? -1;
    const eDir = edgeColIdx.get('dir') ?? -1;
    const eLabel = edgeColIdx.get('label') ?? -1;
    const eTags = edgeColIdx.get('tags') ?? -1;
    const extraEdgeCols = [];
    for (let c = 0; c < edgeCols.length; c++) {
      const name = String(edgeCols[c]);
      if (!RESERVED_EDGE_COLS.has(name)) extraEdgeCols.push({ name, idx: c });
    }

    for (let r = 0; r < edgesTbl.rows.length; r++) {
      const arr = Array.isArray(edgesTbl.rows[r]) ? edgesTbl.rows[r] : [];
      const fromIdx = eFrom >= 0 ? resolveEndpoint(arr[eFrom]) : -1;
      const toIdx = eTo >= 0 ? resolveEndpoint(arr[eTo]) : -1;
      if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) continue;

      const rawW = eW >= 0 ? Number(arr[eW]) : 0;
      const w = Number.isFinite(rawW) ? Math.max(0, Math.min(1, rawW)) : 0;
      const isDir = eDir >= 0 ? Boolean(arr[eDir]) : false;
      const label = eLabel >= 0 ? cleanEdgeLabel(arr[eLabel] || '') : '';
      const tags = eTags >= 0 ? cleanTags(arr[eTags]) : null;
      let attrs = null;
      if (extraEdgeCols.length > 0) {
        for (let c = 0; c < extraEdgeCols.length; c++) {
          const col = extraEdgeCols[c];
          const val = arr[col.idx];
          if (val !== undefined && val !== null && val !== '') {
            if (!attrs) attrs = {};
            attrs[col.name] = val;
          }
        }
      }

      const a = fromIdx < toIdx ? fromIdx : toIdx;
      const b = fromIdx < toIdx ? toIdx : fromIdx;
      const slot = a * n + b;
      const entryMeta = (label || tags || attrs) ? { label, tags, attrs } : null;

      if (!isDir) {
        abMap[slot] = w;
        baMap[slot] = w;
        if (entryMeta) symMetaMap.set(slot, entryMeta);
      } else if (fromIdx < toIdx) {
        abMap[slot] = w;
        if (entryMeta) fwdMetaMap.set(slot, entryMeta);
      } else {
        baMap[slot] = w;
        if (entryMeta) revMetaMap.set(slot, entryMeta);
      }
    }
  }

  let detectedAsym = false;
  const edges = [];
  for (let i = 0; i < n - 1; i++) {
    for (let j = i + 1; j < n; j++) {
      const slot = i * n + j;
      const ab = abMap[slot];
      const ba = baMap[slot];
      if (Math.abs(ab - ba) > 1e-4) detectedAsym = true;

      const sym = symMetaMap.get(slot) || null;
      const fwd = fwdMetaMap.get(slot) || null;
      const rev = revMetaMap.get(slot) || null;

      let label = '';
      let tags = null;
      let attrs = null;
      let dirMeta = null;

      if (fwd && rev) {
        const fwdWins = ab >= ba;
        const primary = fwdWins ? fwd : rev;
        const secondary = fwdWins ? rev : fwd;
        label = primary.label || secondary.label || '';
        tags = mergeTags(primary.tags, secondary.tags);
        attrs = mergeAttrs(primary.attrs, secondary.attrs);
        if (!dirEntryEqual(fwd, rev)) {
          dirMeta = { ab: fwd, ba: rev };
        }
      } else {
        const single = fwd || rev || sym;
        if (single) {
          label = single.label || '';
          tags = single.tags || null;
          attrs = single.attrs || null;
        }
      }

      const edge = {
        i,
        j,
        score: resolvePairScore(ab, ba, symMode),
        ab,
        ba,
        label,
      };
      if (tags) edge.tags = tags;
      if (attrs) edge.attrs = attrs;
      if (dirMeta) edge.dirMeta = dirMeta;
      edges.push(edge);
    }
  }

  // Reconstruct full view state from compact v2 view block
  const rawView = parsed.view && typeof parsed.view === 'object' ? parsed.view : {};
  const view = {};
  if (rawView.overrides && typeof rawView.overrides === 'object') {
    Object.assign(view, rawView.overrides);
  }
  if (rawView.camera && typeof rawView.camera === 'object') {
    if (Number.isFinite(rawView.camera.zoom)) view.zoom = rawView.camera.zoom;
    if (Number.isFinite(rawView.camera.x)) view.xpan = rawView.camera.x;
    if (Number.isFinite(rawView.camera.y)) view.ypan = rawView.camera.y;
  }
  if (Array.isArray(rawView.range) && rawView.range.length >= 2) {
    view.edgeLower = rawView.range[0];
    view.edgeUpper = rawView.range[1];
  }
  if (Array.isArray(rawView.filters)) {
    const filterMap = defaultFilterState();
    for (const id of rawView.filters) {
      if (typeof id === 'string') filterMap[id] = true;
    }
    view.filters = filterMap;
    view.pinnedOnly = Boolean(filterMap.pinnedNodes);
  }

  // Preserve unknown custom document-level meta keys cleanly
  const extraDocMeta = {};
  for (const [k, v] of Object.entries(meta)) {
    if (k !== 'title' && k !== 'mode' && k !== 'symmetry' && v !== undefined && v !== null) {
      extraDocMeta[k] = v;
    }
  }

  const doc = {
    schemaVersion: APP_CONFIG.schemaVersion,
    title: typeof meta.title === 'string' ? meta.title : '',
    sourceFileName: String(fallbackFileName || 'Project.nodal'),
    mode,
    symmetryMode: symMode,
    isAsymmetric: detectedAsym,
    nodes,
    edges,
    view,
  };
  if (hasObjectKeys(extraDocMeta)) doc.meta = extraDocMeta;
  if (hasObjectKeys(parsed.sets)) doc.sets = parsed.sets;
  if (Array.isArray(parsed.collections) && parsed.collections.length > 0) {
    doc.collections = parsed.collections;
  }

  return computeGraphMetrics(doc);
}

function deserializeV1(parsed, fallbackFileName) {
  if (!Array.isArray(parsed.nodes) || parsed.nodes.length < 2) {
    throw new Error('Project file must contain at least 2 nodes.');
  }

  const n = parsed.nodes.length;
  const symMode = parsed.symmetryMode || 'average';
  const scoreMap = new Float64Array(n * n);
  const abMap = new Float64Array(n * n);
  const baMap = new Float64Array(n * n);
  const labelMap = new Array(n * n).fill('');
  let detectedAsym = false;

  if (Array.isArray(parsed.edges)) {
    for (const entry of parsed.edges) {
      const i = Array.isArray(entry) ? entry[0] : entry.i;
      const j = Array.isArray(entry) ? entry[1] : entry.j;
      const s = Array.isArray(entry) ? entry[2] : entry.score;
      const meta = Array.isArray(entry) ? entry[3] : entry;
      if (Number.isInteger(i) && Number.isInteger(j) && i >= 0 && j >= 0 && i < n && j < n && i !== j) {
        const a = Math.min(i, j);
        const b = Math.max(i, j);
        const flipped = i > j;
        const clamped = Math.max(0, Math.min(1, Number(s) || 0));
        let ab = clamped;
        let ba = clamped;
        let lbl = '';
        if (meta && typeof meta === 'object') {
          if (Number.isFinite(meta.ab) || Number.isFinite(meta.ba)) {
            const rawAB = Math.max(0, Math.min(1, Number(meta.ab) || 0));
            const rawBA = Math.max(0, Math.min(1, Number(meta.ba) || 0));
            ab = flipped ? rawBA : rawAB;
            ba = flipped ? rawAB : rawBA;
          }
          lbl = cleanEdgeLabel(meta.label || meta.labelAB || meta.labelBA || '');
        }
        const slot = a * n + b;
        abMap[slot] = ab;
        baMap[slot] = ba;
        scoreMap[slot] = (meta && typeof meta === 'object' && (Number.isFinite(meta.ab) || Number.isFinite(meta.ba)))
          ? resolvePairScore(ab, ba, symMode)
          : clamped;
        labelMap[slot] = lbl;
        if (Math.abs(ab - ba) > 1e-4) detectedAsym = true;
      }
    }
  }

  const edges = [];
  for (let i = 0; i < n - 1; i++) {
    for (let j = i + 1; j < n; j++) {
      const slot = i * n + j;
      edges.push({
        i,
        j,
        score: scoreMap[slot],
        ab: abMap[slot],
        ba: baMap[slot],
        label: labelMap[slot],
      });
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
    schemaVersion: APP_CONFIG.schemaVersion,
    title: String(parsed.title || ''),
    sourceFileName: String(parsed.sourceFileName || fallbackFileName),
    mode: '1-mode',
    symmetryMode: symMode,
    isAsymmetric: Boolean(parsed.isAsymmetric || detectedAsym),
    nodes,
    edges,
    view: parsed.view || {},
  };

  return computeGraphMetrics(doc);
}

/**
 * Deserialize a saved .nodal v2 (or legacy v1 .nodal / .nodal.json / .json) file
 * back into a live document (rebuilding 0-score all-pairs edges for Verlet physics).
 */
export function deserializeDocument(jsonText, fallbackFileName = 'Project.nodal') {
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    throw new Error(`Invalid project JSON: ${err.message}`);
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Project file must contain a JSON object.');
  }

  if (parsed.format === 'nodal' || parsed.v !== undefined || (parsed.nodes && !Array.isArray(parsed.nodes) && Array.isArray(parsed.nodes.rows))) {
    return deserializeV2(parsed, fallbackFileName);
  }

  if (Number.isFinite(Number(parsed.schemaVersion)) && Number(parsed.schemaVersion) > APP_CONFIG.schemaVersion) {
    throw new Error(
      `This file uses Nodal format v${parsed.schemaVersion}, which is newer than this version of Nodal (v${APP_CONFIG.schemaVersion}).`
    );
  }

  return deserializeV1(parsed, fallbackFileName);
}
