// Zero-dependency CSV / TSV matrix parser & serializer.
// Handles CRLF, LF, and legacy Mac CR-only line endings, RFC-4180 quotes,
// Excel clipboard TSV paste, diagonal cleanup, and asymmetric matrices.

/**
 * Detect whether delimited text is tab-, semicolon-, or comma-separated
 * (handles Excel clipboard TSV, European semicolon CSV, and standard CSV).
 */
function detectDelimiter(text) {
  const firstLineEnd = text.search(/\r\n|\r|\n/);
  const firstLine = firstLineEnd === -1 ? text : text.slice(0, firstLineEnd);
  let tabs = 0;
  let commas = 0;
  let semis = 0;
  let inQuotes = false;
  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes) {
      if (ch === '\t') tabs++;
      else if (ch === ',') commas++;
      else if (ch === ';') semis++;
    }
  }
  if (tabs > commas && tabs >= semis) return '\t';
  if (semis > commas && semis > 0) return ';';
  return ',';
}

/**
 * Parse RFC-4180 CSV or TSV text into a 2D array of strings.
 */
export function parseDelimited(rawText, delimiter = null) {
  const text = rawText.replace(/^\uFEFF/, ''); // strip UTF-8 BOM
  const sep = delimiter || detectDelimiter(text);
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === sep) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field.trim());
      field = '';
      if (row.some(cell => cell.length > 0)) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some(cell => cell.length > 0)) rows.push(row);
  }
  return rows;
}

/**
 * Parse a cell as a raw finite number (or null if blank/non-numeric).
 */
function parseRawNumber(cell) {
  if (cell === undefined || cell === null) return null;
  const s = String(cell).trim();
  if (s === '') return null;
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
}

/**
 * Normalize or clamp a raw numeric score into [0, 1].
 */
function resolveCellScore(raw, scaleFactor = 1) {
  if (raw === null || !Number.isFinite(raw)) return 0;
  const scaled = scaleFactor > 1 ? raw / scaleFactor : raw;
  return Math.max(0, Math.min(1, scaled));
}

const SUMMARY_ROW_LABEL_RE = /^(total|totals|sum|sums|average|avg|mean|median|count|notes?|source|summary)$/i;
const PAIR_FROM_HDR_RE = /^(source|from|item\s*a|item\s*1|node\s*a|node\s*1|a)$/i;
const PAIR_TO_HDR_RE = /^(target|to|item\s*b|item\s*2|node\s*b|node\s*2|b)$/i;
const WEIGHT_HDR_RE = /^(weight|score|strength|value|w)$/i;
const DIR_HDR_RE = /^(directed|dir|is\s*directed)$/i;
const LABEL_HDR_RE = /^(label|relationship|relation|description|rel)$/i;
const TAGS_HDR_RE = /^(tags|labels|categories)$/i;

export const RESERVED_NODE_COLS = new Set(['id', 'label', 'x', 'y', 'pin', 'color', 'set', 'tags']);
export const RESERVED_EDGE_COLS = new Set(['from', 'to', 'w', 'dir', 'label', 'tags']);

export function cleanTagList(raw) {
  const items = Array.isArray(raw)
    ? raw
    : (typeof raw === 'string' && raw.trim() ? raw.split(/[;|]/) : null);
  if (!items) return null;
  const out = [];
  const seen = new Set();
  for (let i = 0; i < items.length; i++) {
    const s = String(items[i] ?? '').replace(/\s+/g, ' ').trim();
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out.length > 0 ? out : null;
}

export function cleanAttrMap(raw, reserved = RESERVED_EDGE_COLS) {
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

export function extractRowAttrs(row, extraCols, { coerceNumbers = false } = {}) {
  if (!extraCols || extraCols.length === 0) return null;
  let attrs = null;
  for (let c = 0; c < extraCols.length; c++) {
    const col = extraCols[c];
    const raw = row[col.idx];
    if (raw === undefined || raw === null) continue;
    if (coerceNumbers) {
      const str = String(raw).trim();
      if (!str) continue;
      const num = parseRawNumber(str);
      if (!attrs) attrs = {};
      attrs[col.name] = num !== null && String(num) === str ? num : str;
    } else if (raw !== '') {
      if (!attrs) attrs = {};
      attrs[col.name] = raw;
    }
  }
  return attrs;
}

function dirEntryEqual(a, b) {
  if ((a?.label || '') !== (b?.label || '')) return false;
  const tA = a?.tags || null;
  const tB = b?.tags || null;
  if (Boolean(tA) !== Boolean(tB) || (tA && (tA.length !== tB.length || tA.some((v, i) => v !== tB[i])))) return false;
  const aA = a?.attrs || null;
  const aB = b?.attrs || null;
  if (Boolean(aA) !== Boolean(aB)) return false;
  if (!aA) return true;
  const keys = Object.keys(aA);
  if (keys.length !== Object.keys(aB).length) return false;
  return keys.every(k => JSON.stringify(aA[k]) === JSON.stringify(aB[k]));
}

/**
 * Merge symmetric and/or per-direction metadata entries for a canonical pair (ab, ba)
 * into { label, tags, attrs, dirMeta }. Shared by CSV edge lists and .nodal v2.
 */
export function mergeDirectedPairMeta(ab, ba, sym, fwd, rev) {
  if (fwd && rev) {
    const primary = ab >= ba ? fwd : rev;
    const secondary = ab >= ba ? rev : fwd;
    const tags = primary.tags && secondary.tags
      ? cleanTagList([...primary.tags, ...secondary.tags])
      : (primary.tags || secondary.tags)?.slice() || null;
    const attrs = primary.attrs || secondary.attrs
      ? { ...(secondary.attrs || {}), ...(primary.attrs || {}) }
      : null;
    return {
      label: primary.label || secondary.label || '',
      tags,
      attrs,
      dirMeta: dirEntryEqual(fwd, rev) ? null : { ab: fwd, ba: rev },
    };
  }
  const single = fwd || rev || sym;
  if (!single) return null;
  return {
    label: single.label || '',
    tags: single.tags || null,
    attrs: single.attrs || null,
    dirMeta: null,
  };
}

function hasAnyKey(obj) {
  return Boolean(obj && typeof obj === 'object' && Object.keys(obj).length > 0);
}

/**
 * Convert Nodal's canonical upper-triangle pair records into directed/undirected edge rows
 * shared identically by .nodal v2, CSV Links export, and Excel Links sheet export.
 */
export function extractDirectedEdgeRecords(doc, { useLabels = false } = {}) {
  const nodes = doc?.nodes || [];
  const edges = doc?.edges || [];
  const records = [];

  for (let k = 0; k < edges.length; k++) {
    const e = edges[k];
    const ab = Number.isFinite(e.ab) ? e.ab : (Number.isFinite(e.score) ? e.score : 0);
    const ba = Number.isFinite(e.ba) ? e.ba : (Number.isFinite(e.score) ? e.score : 0);
    const label = typeof e.label === 'string' ? e.label : '';
    const tags = cleanTagList(e.tags);
    const attrs = cleanAttrMap(e.attrs, RESERVED_EDGE_COLS);
    const dirMeta = e.dirMeta && typeof e.dirMeta === 'object' ? e.dirMeta : null;
    const hasDirMeta = Boolean(
      dirMeta && (
        dirMeta.ab?.label || dirMeta.ab?.tags?.length || hasAnyKey(dirMeta.ab?.attrs) ||
        dirMeta.ba?.label || dirMeta.ba?.tags?.length || hasAnyKey(dirMeta.ba?.attrs)
      )
    );

    const hasAnyPayload = Boolean(label || tags || attrs || hasDirMeta);
    if (ab <= 0 && ba <= 0 && !hasAnyPayload) continue;

    const refA = useLabels ? (nodes[e.i]?.label || `Item ${e.i + 1}`) : (nodes[e.i]?.id || `n${e.i}`);
    const refB = useLabels ? (nodes[e.j]?.label || `Item ${e.j + 1}`) : (nodes[e.j]?.id || `n${e.j}`);

    // 1. Inactive pair carrying label/tags/attrs
    if (ab <= 0 && ba <= 0) {
      records.push({ from: refA, to: refB, w: 0, dir: 0, label, tags, attrs });
      continue;
    }

    // 2. Symmetric pair (single undirected row unless distinct per-direction metadata exists)
    if (Math.abs(ab - ba) <= 1e-4 && !hasDirMeta) {
      records.push({ from: refA, to: refB, w: ab, dir: 0, label, tags, attrs });
      continue;
    }

    // 3. One-way directed pair (single directed row in the active direction)
    if (ab > 0 && ba <= 0 && !hasDirMeta) {
      records.push({ from: refA, to: refB, w: ab, dir: 1, label, tags, attrs });
      continue;
    }
    if (ba > 0 && ab <= 0 && !hasDirMeta) {
      records.push({ from: refB, to: refA, w: ba, dir: 1, label, tags, attrs });
      continue;
    }

    // 4. Two-way asymmetric pair (or symmetric pair carrying distinct per-direction metadata)
    if (hasDirMeta) {
      const fwd = dirMeta.ab || {};
      const rev = dirMeta.ba || {};
      if (ab > 0 || fwd.label || fwd.tags?.length || hasAnyKey(fwd.attrs)) {
        records.push({
          from: refA,
          to: refB,
          w: ab,
          dir: 1,
          label: typeof fwd.label === 'string' ? fwd.label : '',
          tags: cleanTagList(fwd.tags),
          attrs: cleanAttrMap(fwd.attrs, RESERVED_EDGE_COLS),
        });
      }
      if (ba > 0 || rev.label || rev.tags?.length || hasAnyKey(rev.attrs)) {
        records.push({
          from: refB,
          to: refA,
          w: ba,
          dir: 1,
          label: typeof rev.label === 'string' ? rev.label : '',
          tags: cleanTagList(rev.tags),
          attrs: cleanAttrMap(rev.attrs, RESERVED_EDGE_COLS),
        });
      }
    } else if (ab >= ba) {
      records.push({ from: refA, to: refB, w: ab, dir: 1, label, tags, attrs });
      records.push({ from: refB, to: refA, w: ba, dir: 1, label: '', tags: null, attrs: null });
    } else {
      records.push({ from: refA, to: refB, w: ab, dir: 1, label: '', tags: null, attrs: null });
      records.push({ from: refB, to: refA, w: ba, dir: 1, label, tags, attrs });
    }
  }

  return records;
}

/**
 * Extract directed edge records and summarize active optional columns in one pass.
 * Shared by .nodal v2, CSV Links export, and Excel Links sheet export.
 */
export function summarizeDirectedEdges(doc, { useLabels = false } = {}) {
  const records = extractDirectedEdgeRecords(doc, { useLabels });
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

  return {
    records,
    hasDir,
    hasLabel,
    hasTags,
    extraKeys: Array.from(extraKeySet).sort(),
  };
}

function parseDirectedCell(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return null;
  if (s === 'yes' || s === 'true' || s === '1' || s === 'y' || s === 'directed') return true;
  if (s === 'no' || s === 'false' || s === '0' || s === 'n' || s === 'undirected' || s === 'symmetric') return false;
  return null;
}

function hasExplicitPairHeader(row0) {
  if (!Array.isArray(row0) || row0.length < 2) return false;
  return (
    PAIR_FROM_HDR_RE.test(String(row0[0] ?? '').trim()) &&
    PAIR_TO_HDR_RE.test(String(row0[1] ?? '').trim())
  );
}

/**
 * Detect whether a 2D grid represents a 2+, 3-, 4-, or multi-column edge list
 * (e.g., [From, To], [From, To, Weight], [From, To, Weight, Label],
 * or [From, To, Weight, Directed, Label, Tags, ...extra]) rather than a square matrix.
 */
export function isEdgeListGrid(rows) {
  if (!Array.isArray(rows) || rows.length < 2) return false;

  // Trim trailing empty cells per row to inspect actual column count
  const widths = rows.map(r => {
    let w = Array.isArray(r) ? r.length : 0;
    while (w > 0 && String(r[w - 1] ?? '').trim() === '') w--;
    return w;
  });
  const maxWidth = Math.max(...widths);
  if (maxWidth < 2) return false;

  const explicitHeader = hasExplicitPairHeader(rows[0]);
  if (maxWidth > 4) {
    // Wide edge lists (5+ cols: e.g. From, To, Weight, Directed, Label, Tags, ...) require explicit pair headers
    if (!explicitHeader) return false;
    for (let i = 1; i < rows.length; i++) {
      const a = String(rows[i]?.[0] ?? '').trim();
      const b = String(rows[i]?.[1] ?? '').trim();
      if (a && b) return true;
    }
    return false;
  }

  if (maxWidth === 3 && rows.length >= 3 &&
      rows.slice(1).every(row => parseRawNumber(row[1]) !== null) &&
      parseRawNumber(rows[0][1]) === null && !PAIR_TO_HDR_RE.test(String(rows[0][1] ?? '').trim())) {
    return false;
  }

  // Guard 2x2 (3 cols x >=3 rows) and 3x3 (4 cols x >=4 rows) square matrices (including trailing summary rows)
  if ((maxWidth === 3 && rows.length >= 3) || (maxWidth === 4 && rows.length >= 4)) {
    const dim = maxWidth - 1;
    let headersMatch = true;
    for (let k = 1; k <= dim; k++) {
      const h = String(rows[0]?.[k] ?? '').trim().toLowerCase();
      const r = String(rows[k]?.[0] ?? '').trim().toLowerCase();
      if (!h || h !== r) {
        headersMatch = false;
        break;
      }
    }
    if (headersMatch) {
      let hasNumericBody = false;
      for (let r = 1; r <= dim && !hasNumericBody; r++) {
        for (let c = 1; c <= dim; c++) {
          if (parseRawNumber(rows[r]?.[c]) !== null) {
            hasNumericBody = true;
            break;
          }
        }
      }
      if (hasNumericBody) return false;
    }
  }

  // For 4-column grids, require either an edge-list header or non-numeric labels in col 3 on data rows
  // (and reject numeric-matrix bodies where col 1 is all numbers).
  if (maxWidth === 4) {
    let nonNumericCol3 = 0;
    let numericCol1 = 0;
    let dataCount = 0;
    for (let i = 1; i < rows.length; i++) {
      const target = String(rows[i]?.[1] ?? '').trim();
      const lbl = String(rows[i]?.[3] ?? '').trim();
      if (target) {
        dataCount++;
        if (parseRawNumber(target) !== null) numericCol1++;
      }
      if (lbl && parseRawNumber(lbl) === null) nonNumericCol3++;
    }
    if (!explicitHeader && (nonNumericCol3 === 0 || (dataCount > 0 && numericCol1 === dataCount))) {
      return false;
    }
  }

  // Must have at least one valid pair row (non-empty col 0 and col 1, optional numeric col 2)
  const startRow = explicitHeader ? 1 : 0;
  let validPairs = 0;
  for (let i = startRow; i < rows.length; i++) {
    const a = String(rows[i]?.[0] ?? '').trim();
    const b = String(rows[i]?.[1] ?? '').trim();
    if (!a || !b) continue;
    if (maxWidth === 2 || explicitHeader) {
      validPairs++;
    } else {
      const num = parseRawNumber(rows[i]?.[2]);
      const hasLabel = maxWidth === 4 && String(rows[i]?.[3] ?? '').trim().length > 0;
      if (num !== null || hasLabel) validPairs++;
    }
  }
  return validPairs >= 1;
}

/**
 * Build a square relationship matrix (plus optional directed edge labels, tags,
 * custom attributes, and per-direction metadata) from a 2+ column edge list grid.
 * Supports classic headerless 2/3/4-col lists AND rich named headers:
 *   From, To, Weight, Directed, Label, Tags, ...custom columns
 */
function buildMatrixFromEdgeList(rows, { normalize = false } = {}) {
  let startIdx = 0;
  let title = '';
  const first = rows[0] || [];
  const firstHas3 = String(first[2] ?? '').trim() !== '';
  const firstHas4 = String(first[3] ?? '').trim() !== '';
  const firstThirdNum = parseRawNumber(first[2]);
  const explicitHeader = hasExplicitPairHeader(first);

  let weightCol = 2;
  let dirCol = -1;
  let labelCol = -1;
  let tagsCol = -1;
  const extraCols = [];
  let hasNamedSchema = false;

  if ((firstHas3 && firstThirdNum === null) || explicitHeader) {
    startIdx = 1;
    if (explicitHeader) {
      hasNamedSchema = true;
      weightCol = -1;
      for (let c = 2; c < first.length; c++) {
        const rawH = String(first[c] ?? '').trim();
        if (!rawH) continue;
        if (weightCol < 0 && WEIGHT_HDR_RE.test(rawH)) weightCol = c;
        else if (dirCol < 0 && DIR_HDR_RE.test(rawH)) dirCol = c;
        else if (labelCol < 0 && LABEL_HDR_RE.test(rawH)) labelCol = c;
        else if (tagsCol < 0 && TAGS_HDR_RE.test(rawH)) tagsCol = c;
        else extraCols.push({ name: rawH, idx: c });
      }
      // Classic 3-col or 4-col header with custom weight header (e.g. Source, Target, Co-occurrence, Note)
      if (weightCol < 0 && first.length >= 3 && dirCol !== 2 && labelCol !== 2 && tagsCol !== 2) {
        weightCol = 2;
        const pos = extraCols.findIndex(col => col.idx === 2);
        if (pos !== -1) {
          title = extraCols[pos].name;
          extraCols.splice(pos, 1);
        }
      }
      if (labelCol < 0 && dirCol < 0 && tagsCol < 0 && first.length === 4 && extraCols.length === 1 && extraCols[0].idx === 3) {
        labelCol = 3;
        extraCols.length = 0;
      }
      if (!firstHas4 && weightCol === 2 && dirCol < 0 && labelCol < 0 && tagsCol < 0 && extraCols.length === 0) {
        title = String(first[2] ?? '').trim();
      }
    } else {
      title = String(first[2] ?? '').trim();
      if (firstHas4 && WEIGHT_HDR_RE.test(title)) {
        title = '';
      }
    }
  }

  let hasFourCols = !hasNamedSchema && firstHas4;
  if (!hasNamedSchema && !hasFourCols) {
    for (let r = startIdx; r < rows.length; r++) {
      if (String(rows[r]?.[3] ?? '').trim() !== '') {
        hasFourCols = true;
        break;
      }
    }
  }
  if (!hasNamedSchema && hasFourCols) {
    labelCol = 3;
  }

  const labelToIdx = new Map();
  const labels = [];
  const ensureNode = rawLabel => {
    const clean = String(rawLabel ?? '').trim();
    if (!clean) return -1;
    let idx = labelToIdx.get(clean);
    if (idx === undefined) {
      idx = labels.length;
      labelToIdx.set(clean, idx);
      labels.push(clean);
    }
    return idx;
  };

  const pairs = [];
  let minRaw = Infinity;
  let maxRaw = -Infinity;
  let outOfRangeCount = 0;
  let negativeCount = 0;

  for (let r = startIdx; r < rows.length; r++) {
    const row = rows[r] || [];
    const a = ensureNode(row[0]);
    const b = ensureNode(row[1]);
    if (a < 0 || b < 0 || a === b) continue;

    const rawWeightCell = weightCol >= 0 ? row[weightCol] : undefined;
    const hasWeight = rawWeightCell !== undefined && String(rawWeightCell).trim() !== '';
    const dirFlag = dirCol >= 0 ? parseDirectedCell(row[dirCol]) : null;
    const edgeLabel = labelCol >= 0 ? String(row[labelCol] ?? '').replace(/\s+/g, ' ').trim().slice(0, 96) : '';
    const tags = tagsCol >= 0 ? cleanTagList(row[tagsCol]) : null;
    const attrs = extractRowAttrs(row, extraCols, { coerceNumbers: true });

    const hasPayload = Boolean(edgeLabel || tags || attrs);
    const rawNum = hasWeight ? parseRawNumber(rawWeightCell) : (hasPayload ? 0.5 : 1);
    if (rawNum === null) continue;

    if (rawNum < minRaw) minRaw = rawNum;
    if (rawNum > maxRaw) maxRaw = rawNum;
    if (rawNum < 0) negativeCount++;
    if (rawNum > 1 || rawNum < 0) outOfRangeCount++;
    pairs.push({ a, b, raw: rawNum, dirFlag, label: edgeLabel, tags, attrs });
  }

  const n = labels.length;
  if (n < 2) {
    throw new Error('Edge list needs at least 2 distinct items.');
  }

  const shouldNormalize = Boolean(normalize && maxRaw > 1);
  const scaleFactor = shouldNormalize ? maxRaw : 1;
  const rawMatrix = new Float64Array(n * n);
  const directedSeen = new Uint8Array(n * n);
  const fwdMetaMap = new Map();
  const revMetaMap = new Map();
  const symMetaMap = new Map();
  const hasExplicitDirection = dirCol >= 0;
  const preserveDirected = hasExplicitDirection || hasFourCols || labelCol >= 0 || tagsCol >= 0 || extraCols.length > 0;

  for (const p of pairs) {
    const score = resolveCellScore(p.raw, scaleFactor);
    const lo = p.a < p.b ? p.a : p.b;
    const hi = p.a < p.b ? p.b : p.a;
    const slot = lo * n + hi;
    const entryMeta = (p.label || p.tags || p.attrs)
      ? { label: p.label, tags: p.tags, attrs: p.attrs }
      : null;

    if (p.dirFlag === false) {
      rawMatrix[p.a * n + p.b] = score;
      rawMatrix[p.b * n + p.a] = score;
      directedSeen[p.a * n + p.b] = 1;
      directedSeen[p.b * n + p.a] = 1;
      if (entryMeta) symMetaMap.set(slot, entryMeta);
    } else {
      rawMatrix[p.a * n + p.b] = score;
      directedSeen[p.a * n + p.b] = 1;
      if (entryMeta) {
        if (p.a < p.b) fwdMetaMap.set(slot, entryMeta);
        else revMetaMap.set(slot, entryMeta);
      }
    }
  }

  // Mirror undirected entries for classic 2/3-column edge lists without explicit direction/labels.
  if (!preserveDirected) {
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const hasAB = directedSeen[i * n + j];
        const hasBA = directedSeen[j * n + i];
        if (hasAB && !hasBA) rawMatrix[j * n + i] = rawMatrix[i * n + j];
        else if (!hasAB && hasBA) rawMatrix[i * n + j] = rawMatrix[j * n + i];
      }
    }
  }

  const edgeMetaMap = new Map();
  let maxAsymmetry = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const ab = rawMatrix[i * n + j];
      const ba = rawMatrix[j * n + i];
      const diff = Math.abs(ab - ba);
      if (diff > maxAsymmetry) maxAsymmetry = diff;
      const slot = i * n + j;
      const merged = mergeDirectedPairMeta(ab, ba, symMetaMap.get(slot), fwdMetaMap.get(slot), revMetaMap.get(slot));
      if (merged) edgeMetaMap.set(slot, merged);
    }
  }

  return {
    title,
    labels,
    rawMatrix,
    rawLabels: null,
    edgeMetaMap: edgeMetaMap.size > 0 ? edgeMetaMap : null,
    isAsymmetric: maxAsymmetry > 1e-4,
    maxAsymmetry,
    format: 'edge-list',
    trimmedRows: 0,
    scale: {
      minRaw: Number.isFinite(minRaw) ? minRaw : 0,
      maxRaw: Number.isFinite(maxRaw) ? maxRaw : 1,
      outOfRangeCount,
      negativeCount,
      normalized: shouldNormalize,
    },
  };
}

/**
 * Build a square relationship matrix from a pre-parsed 2D array of cell strings
 * (shared by CSV/TSV text parsing, clipboard paste, and Excel .xlsx import so
 * label fallback, diagonal cleanup, scale detection, edge-list support, and
 * asymmetry detection live in one place).
 *
 * Expected matrix shape:
 *   Row 0: [prompt/title, Label 1, Label 2, ..., Label N]
 *   Row i: [Label i, score(i,1), score(i,2), ..., score(i,N)]
 *
 * Also automatically detects 2- or 3-column edge lists:
 *   [Item A, Item B] or [Item A, Item B, Score]
 *
 * Returns:
 *   { title, labels, rawMatrix, isAsymmetric, maxAsymmetry, format, trimmedRows, scale }
 */
const GENERIC_CORNER_TITLE_RE = /^(item|items|name|names|from|node|nodes|id|label|labels|relationship|relationships|rel|score|scores|weight|weights|matrix|from\s*\/\s*to)$/i;

/**
 * Strip generic spreadsheet corner headers (e.g. "Items", "Name", "From", "Relationship")
 * so only meaningful descriptions become the graph subtitle.
 */
export function cleanMatrixTitle(raw) {
  const t = String(raw ?? '').trim();
  return !t || GENERIC_CORNER_TITLE_RE.test(t) ? '' : t;
}

export function buildMatrixFromGrid(rows, { normalize = false } = {}) {
  if (!Array.isArray(rows) || rows.length < 2) {
    throw new Error('Table needs a header row and at least 2 element rows (or an edge list).');
  }

  if (isEdgeListGrid(rows)) {
    return buildMatrixFromEdgeList(rows, { normalize });
  }

  if (rows.length < 3) {
    throw new Error('Matrix needs a header row and at least 2 element rows.');
  }

  const header = rows[0] || [];
  const title = cleanMatrixTitle(header[0]);

  // Count non-empty header columns to detect trailing summary/note rows safely
  let headerColCount = 0;
  for (let c = 1; c < header.length; c++) {
    if (String(header[c] ?? '').trim().length > 0) headerColCount = c;
  }

  let dataRows = rows.slice(1);
  let trimmedRows = 0;
  while (headerColCount >= 2 && dataRows.length > headerColCount) {
    const tail = dataRows[dataRows.length - 1] || [];
    const tailLabel = String(tail[0] ?? '').trim();
    const hasNumeric = tail.slice(1, headerColCount + 1).some(cell => parseRawNumber(cell) !== null);
    if (SUMMARY_ROW_LABEL_RE.test(tailLabel) || !hasNumeric) {
      dataRows.pop();
      trimmedRows++;
    } else {
      break;
    }
  }

  const n = dataRows.length;
  if (n < 2) {
    throw new Error('Matrix needs a header row and at least 2 element rows.');
  }

  const columns = Math.max(headerColCount, ...dataRows.map(row => {
    let end = row.length - 1;
    while (end > 0 && !String(row[end] ?? '').trim()) end--;
    return end;
  }));
  if (columns !== n) {
    throw new Error(`Expected a square matrix. Found ${n} rows and ${columns} score columns.`);
  }

  // Prefer column-0 row labels; fall back to header labels if a row label is blank.
  const labels = new Array(n);
  for (let i = 0; i < n; i++) {
    const rowLabel = String(dataRows[i]?.[0] ?? '').trim();
    const colLabel = String(header[i + 1] ?? '').trim();
    labels[i] = rowLabel || colLabel || `Item ${i + 1}`;
  }

  // First pass: inspect raw off-diagonal numeric range before clamping/normalizing
  let minRaw = Infinity;
  let maxRaw = -Infinity;
  let outOfRangeCount = 0;
  let negativeCount = 0;
  for (let i = 0; i < n; i++) {
    const r = dataRows[i] || [];
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const v = parseRawNumber(r[j + 1]);
      if (v === null) continue;
      if (v < minRaw) minRaw = v;
      if (v > maxRaw) maxRaw = v;
      if (v < 0) negativeCount++;
      if (v > 1 || v < 0) outOfRangeCount++;
    }
  }

  const shouldNormalize = Boolean(normalize && maxRaw > 1);
  const scaleFactor = shouldNormalize ? maxRaw : 1;

  // Read full n x n numeric matrix (ignoring self-diagonal)
  const rawMatrix = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    const r = dataRows[i] || [];
    for (let j = 0; j < n; j++) {
      rawMatrix[i * n + j] = i === j ? 0 : resolveCellScore(parseRawNumber(r[j + 1]), scaleFactor);
    }
  }

  // Detect asymmetry
  let maxAsymmetry = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const diff = Math.abs(rawMatrix[i * n + j] - rawMatrix[j * n + i]);
      if (diff > maxAsymmetry) maxAsymmetry = diff;
    }
  }

  return {
    title,
    labels,
    rawMatrix,
    rawLabels: null,
    isAsymmetric: maxAsymmetry > 1e-4,
    maxAsymmetry,
    format: 'matrix',
    trimmedRows,
    scale: {
      minRaw: Number.isFinite(minRaw) ? minRaw : 0,
      maxRaw: Number.isFinite(maxRaw) ? maxRaw : 1,
      outOfRangeCount,
      negativeCount,
      normalized: shouldNormalize,
    },
  };
}

/**
 * Parse a square relationship matrix (or edge list) from CSV/TSV text.
 */
export function parseMatrixText(rawText, options = {}) {
  return buildMatrixFromGrid(parseDelimited(rawText), options);
}

/**
 * Collapse an n x n rawMatrix into canonical upper-triangle pair records while
 * preserving directional scores (ab = i->j, ba = j->i) and a singular pair label.
 * Effective pair `score` follows symmetryMode:
 *   - 'average': (ab + ba) / 2
 *   - 'max':     Math.max(ab, ba)
 *   - 'upper':   ab (matches legacy Network_Explorer_1_0.java)
 */
export function resolveSymmetricEdges(n, rawMatrix, symmetryMode = 'average', rawLabels = null, edgeMetaMap = null) {
  const edges = [];
  for (let i = 0; i < n - 1; i++) {
    for (let j = i + 1; j < n; j++) {
      const ab = rawMatrix[i * n + j];
      const ba = rawMatrix[j * n + i];
      let score;
      if (symmetryMode === 'upper') score = ab;
      else if (symmetryMode === 'max') score = Math.max(ab, ba);
      else score = (ab + ba) * 0.5;
      const meta = edgeMetaMap ? edgeMetaMap.get(i * n + j) : null;
      let label = '';
      if (meta) {
        label = meta.label || '';
      } else if (rawLabels) {
        const lblA = rawLabels[i * n + j] || '';
        const lblB = rawLabels[j * n + i] || '';
        label = (lblA && lblB) ? (ab >= ba ? lblA : lblB) : (lblA || lblB);
      }
      const edge = { i, j, score, ab, ba, label };
      if (meta?.tags) edge.tags = meta.tags;
      if (meta?.attrs) edge.attrs = meta.attrs;
      if (meta?.dirMeta) edge.dirMeta = meta.dirMeta;
      edges.push(edge);
    }
  }
  return edges;
}

/**
 * Serialize labels + edges back to a clean CSV matrix string
 * (preserving directional ab / ba scores when present).
 */
function csvEscape(str) {
  const s = String(str ?? '');
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function serializeMatrixToCsv(title, labels, edges) {
  const n = labels.length;
  const mat = new Float64Array(n * n);
  for (let i = 0; i < n; i++) mat[i * n + i] = 1;
  for (const e of edges) {
    mat[e.i * n + e.j] = Number.isFinite(e.ab) ? e.ab : e.score;
    mat[e.j * n + e.i] = Number.isFinite(e.ba) ? e.ba : e.score;
  }

  const lines = [];
  lines.push([csvEscape(title || ''), ...labels.map(csvEscape)].join(','));
  for (let i = 0; i < n; i++) {
    const row = [csvEscape(labels[i])];
    for (let j = 0; j < n; j++) {
      const v = mat[i * n + j];
      row.push(v === 0 ? '0' : v === 1 ? '1' : Number(v.toFixed(4)).toString());
    }
    lines.push(row.join(','));
  }
  return lines.join('\n') + '\n';
}

/**
 * Serialize a document's active/labeled/attributed links to a lossless directed CSV edge list:
 *   From, To, Weight, Directed [, Label] [, Tags] [, ...custom edge columns]
 * Uses the exact same directed-row rules as .nodal v2 and Excel's Links sheet.
 */
export function serializeEdgeListToCsv(doc) {
  const { records, hasLabel, hasTags, extraKeys } = summarizeDirectedEdges(doc, { useLabels: true });

  const headers = ['From', 'To', 'Weight', 'Directed'];
  if (hasLabel) headers.push('Label');
  if (hasTags) headers.push('Tags');
  for (const k of extraKeys) headers.push(k);

  const lines = [headers.map(csvEscape).join(',')];
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const wStr = r.w === 0 ? '0' : r.w === 1 ? '1' : Number(r.w.toFixed(4)).toString();
    const row = [csvEscape(r.from), csvEscape(r.to), wStr, r.dir ? 'Yes' : 'No'];
    if (hasLabel) row.push(csvEscape(r.label || ''));
    if (hasTags) row.push(csvEscape(r.tags ? r.tags.join('; ') : ''));
    for (const k of extraKeys) {
      const val = r.attrs?.[k];
      row.push(csvEscape(val === undefined || val === null ? '' : String(val)));
    }
    lines.push(row.join(','));
  }
  return lines.join('\n') + '\n';
}

/**
 * Compute shared Items-table schema metadata (headers, optional columns, max label length)
 * used by both Excel's Items sheet and CSV Items export.
 */
export function summarizeItemsTable(doc) {
  let maxLabelLen = 14;
  let hasSet = false;
  let hasTags = false;
  const extraKeySet = new Set();

  for (const node of doc.nodes || []) {
    maxLabelLen = Math.max(maxLabelLen, String(node.label || '').length);
    if (typeof node.set === 'string' && node.set) hasSet = true;
    if (cleanTagList(node.tags)) hasTags = true;
    const attrs = cleanAttrMap(node.attrs, RESERVED_NODE_COLS);
    if (attrs) {
      for (const k of Object.keys(attrs)) extraKeySet.add(k);
    }
  }
  const extraKeys = Array.from(extraKeySet).sort();
  const headers = ['Item', 'Links (Degree)', 'Total Strength', 'Importance', 'Pinned', 'Custom Color'];
  if (hasSet) headers.push('Set');
  if (hasTags) headers.push('Tags');
  for (const k of extraKeys) headers.push(k);

  return { headers, hasSet, hasTags, extraKeys, maxLabelLen };
}

/**
 * Serialize per-item metrics and metadata to CSV, matching Excel's Items sheet columns.
 */
export function serializeItemsToCsv(doc) {
  const { headers, hasSet, hasTags, extraKeys } = summarizeItemsTable(doc);
  const lines = [headers.map(csvEscape).join(',')];

  for (const node of doc.nodes || []) {
    const row = [
      csvEscape(node.label || ''),
      String(node.degree || 0),
      String(Number((node.strength || 0).toFixed(3))),
      String(Number((node.importance || 0).toFixed(3))),
      node.locked ? 'Yes' : 'No',
      csvEscape(node.customColor || 'Auto'),
    ];
    if (hasSet) row.push(csvEscape(node.set || ''));
    if (hasTags) {
      const tags = cleanTagList(node.tags);
      row.push(csvEscape(tags ? tags.join('; ') : ''));
    }
    for (const k of extraKeys) {
      const val = node.attrs?.[k];
      row.push(csvEscape(val === undefined || val === null ? '' : String(val)));
    }
    lines.push(row.join(','));
  }
  return lines.join('\n') + '\n';
}
