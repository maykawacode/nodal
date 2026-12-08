// Zero-dependency CSV / TSV matrix parser & serializer.
// Handles CRLF, LF, and legacy Mac CR-only line endings, RFC-4180 quotes,
// Excel clipboard TSV paste, diagonal cleanup, and asymmetric matrices.

/**
 * Detect whether delimited text is tab-separated (e.g., pasted from Excel) or comma-separated.
 */
export function detectDelimiter(text) {
  const firstLineEnd = text.search(/\r\n|\r|\n/);
  const firstLine = firstLineEnd === -1 ? text : text.slice(0, firstLineEnd);
  let tabs = 0;
  let commas = 0;
  let inQuotes = false;
  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes) {
      if (ch === '\t') tabs++;
      else if (ch === ',') commas++;
    }
  }
  return tabs > commas ? '\t' : ',';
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

/**
 * Detect whether a 2D grid represents a 2- or 3-column edge list
 * (e.g., [Source, Target] or [Source, Target, Score]) rather than a square matrix.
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
  if (maxWidth < 2 || maxWidth > 3) return false;

  // If 3 columns and >= 3 rows, make sure it isn't a valid 2x2 square matrix:
  // a 2x2 square matrix has 3 rows where header[1..2] match row[1..2][0] and data cells are numeric.
  if (maxWidth === 3 && rows.length === 3) {
    const h1 = String(rows[0]?.[1] ?? '').trim().toLowerCase();
    const h2 = String(rows[0]?.[2] ?? '').trim().toLowerCase();
    const r1 = String(rows[1]?.[0] ?? '').trim().toLowerCase();
    const r2 = String(rows[2]?.[0] ?? '').trim().toLowerCase();
    const looksLike2x2Headers = Boolean(h1 && h2 && h1 === r1 && h2 === r2);
    const hasNumericMatrixBody =
      parseRawNumber(rows[1]?.[1]) !== null ||
      parseRawNumber(rows[1]?.[2]) !== null ||
      parseRawNumber(rows[2]?.[1]) !== null ||
      parseRawNumber(rows[2]?.[2]) !== null;
    if (looksLike2x2Headers && hasNumericMatrixBody) return false;
  }

  // Must have at least one valid pair row (non-empty col 0 and col 1, optional numeric col 2)
  let validPairs = 0;
  for (let i = 0; i < rows.length; i++) {
    const a = String(rows[i]?.[0] ?? '').trim();
    const b = String(rows[i]?.[1] ?? '').trim();
    if (!a || !b) continue;
    if (maxWidth === 2) {
      validPairs++;
    } else {
      const num = parseRawNumber(rows[i]?.[2]);
      if (num !== null) validPairs++;
    }
  }
  return validPairs >= 1;
}

/**
 * Build a square relationship matrix from a 2- or 3-column edge list grid.
 * Supports optional header row (e.g., Source, Target, Weight) and unweighted 2-col lists.
 */
function buildMatrixFromEdgeList(rows, { normalize = false } = {}) {
  let startIdx = 0;
  let title = '';
  const first = rows[0] || [];
  const firstHas3 = String(first[2] ?? '').trim() !== '';
  const firstThirdNum = parseRawNumber(first[2]);
  const firstPairHeaderLike =
    /^(source|from|item\s*a|item\s*1|node\s*a|node\s*1|a)$/i.test(String(first[0] ?? '').trim()) &&
    /^(target|to|item\s*b|item\s*2|node\s*b|node\s*2|b)$/i.test(String(first[1] ?? '').trim());

  if ((firstHas3 && firstThirdNum === null) || firstPairHeaderLike) {
    startIdx = 1;
    title = String(first[2] ?? '').trim();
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

  for (let r = startIdx; r < rows.length; r++) {
    const row = rows[r] || [];
    const a = ensureNode(row[0]);
    const b = ensureNode(row[1]);
    if (a < 0 || b < 0 || a === b) continue;
    const rawCell = row[2];
    const hasWeight = rawCell !== undefined && String(rawCell).trim() !== '';
    const rawNum = hasWeight ? parseRawNumber(rawCell) : 1;
    if (rawNum === null) continue;

    if (rawNum < minRaw) minRaw = rawNum;
    if (rawNum > maxRaw) maxRaw = rawNum;
    if (rawNum > 1 || rawNum < 0) outOfRangeCount++;
    pairs.push({ a, b, raw: rawNum });
  }

  const n = labels.length;
  if (n < 2) {
    throw new Error('Edge list needs at least 2 distinct items.');
  }

  const shouldNormalize = Boolean(normalize && maxRaw > 1);
  const scaleFactor = shouldNormalize ? maxRaw : 1;
  const rawMatrix = new Float64Array(n * n);
  const directedSeen = new Uint8Array(n * n);

  for (const p of pairs) {
    const score = resolveCellScore(p.raw, scaleFactor);
    rawMatrix[p.a * n + p.b] = score;
    directedSeen[p.a * n + p.b] = 1;
  }

  // Mirror undirected entries where only one direction (a -> b) was provided
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const hasAB = directedSeen[i * n + j];
      const hasBA = directedSeen[j * n + i];
      if (hasAB && !hasBA) rawMatrix[j * n + i] = rawMatrix[i * n + j];
      else if (!hasAB && hasBA) rawMatrix[i * n + j] = rawMatrix[j * n + i];
    }
  }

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
    isAsymmetric: maxAsymmetry > 1e-4,
    maxAsymmetry,
    format: 'edge-list',
    trimmedRows: 0,
    scale: {
      minRaw: Number.isFinite(minRaw) ? minRaw : 0,
      maxRaw: Number.isFinite(maxRaw) ? maxRaw : 1,
      outOfRangeCount,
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
  const title = String(header[0] ?? '').trim();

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
  for (let i = 0; i < n; i++) {
    const r = dataRows[i] || [];
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const v = parseRawNumber(r[j + 1]);
      if (v === null) continue;
      if (v < minRaw) minRaw = v;
      if (v > maxRaw) maxRaw = v;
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
    isAsymmetric: maxAsymmetry > 1e-4,
    maxAsymmetry,
    format: 'matrix',
    trimmedRows,
    scale: {
      minRaw: Number.isFinite(minRaw) ? minRaw : 0,
      maxRaw: Number.isFinite(maxRaw) ? maxRaw : 1,
      outOfRangeCount,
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
 * Collapse an n x n rawMatrix into canonical upper-triangle edges according to symmetryMode:
 *   - 'average': (a + b) / 2
 *   - 'max':     Math.max(a, b)
 *   - 'upper':   rawMatrix[i, j] (matches legacy Network_Explorer_1_0.java)
 */
export function resolveSymmetricEdges(n, rawMatrix, symmetryMode = 'average') {
  const edges = [];
  for (let i = 0; i < n - 1; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = rawMatrix[i * n + j];
      const b = rawMatrix[j * n + i];
      let score;
      if (symmetryMode === 'upper') score = a;
      else if (symmetryMode === 'max') score = Math.max(a, b);
      else score = (a + b) * 0.5;
      edges.push({ i, j, score });
    }
  }
  return edges;
}

/**
 * Serialize labels + edges back to a clean symmetric CSV string.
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
    mat[e.i * n + e.j] = e.score;
    mat[e.j * n + e.i] = e.score;
  }

  const lines = [];
  lines.push([csvEscape(title || 'relationship'), ...labels.map(csvEscape)].join(','));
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
