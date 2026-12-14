import { APP_CONFIG } from './config.js';
import { defaultFilterState } from './visuals.js';
import { computeGraphMetrics, defaultViewState } from './graph.js';
import { cleanEdgeLabel, resolvePairScore } from './document.js';

/**
 * Serialize a document into canonical JSON.
 * Pass { pretty: false, includeTimestamp: false } for deterministic, compact undo history entries.
 */
export function serializeDocument(doc, { pretty = true, includeTimestamp = true } = {}) {
  const active = doc.hasEdgeLabels || !doc.activeEdges
    ? doc.edges.filter(e => e.score > 0 || e.ab > 0 || e.ba > 0 || e.label)
    : doc.activeEdges;
  const serializedEdges = active.map(e => {
    const ab = Number.isFinite(e.ab) ? e.ab : e.score;
    const ba = Number.isFinite(e.ba) ? e.ba : e.score;
    const label = typeof e.label === 'string' ? e.label : '';
    const isExtended = ab !== ba || Boolean(label);
    if (!isExtended) {
      return [e.i, e.j, Number(e.score.toFixed(6))];
    }
    const meta = {
      ab: Number(ab.toFixed(6)),
      ba: Number(ba.toFixed(6)),
      ...(label ? { label } : {}),
    };
    return [e.i, e.j, Number(e.score.toFixed(6)), meta];
  });

  const baseView = { ...defaultViewState(), ...doc.view };
  const mergedFilters = { ...defaultFilterState(), ...(doc.view?.filters || {}) };
  if (baseView.pinnedOnly && !mergedFilters.pinnedNodes) {
    mergedFilters.pinnedNodes = true;
  }
  baseView.pinnedOnly = Boolean(mergedFilters.pinnedNodes);
  baseView.filters = mergedFilters;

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
    edges: serializedEdges,
    view: baseView,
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
    schemaVersion: parsed.schemaVersion || APP_CONFIG.schemaVersion,
    title: String(parsed.title || ''),
    sourceFileName: String(parsed.sourceFileName || fallbackFileName),
    symmetryMode: symMode,
    isAsymmetric: Boolean(parsed.isAsymmetric || detectedAsym),
    nodes,
    edges,
    view: parsed.view || {},
  };

  return computeGraphMetrics(doc);
}
