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
 * Clamp a numeric cell score to [0, 1]; non-numeric or blank cells become 0.
 */
function parseScore(cell) {
  if (cell === undefined || cell === null || cell === '') return 0;
  const v = Number(cell);
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

/**
 * Build a square relationship matrix from a pre-parsed 2D array of cell strings
 * (shared by CSV/TSV text parsing, clipboard paste, and Excel .xlsx import so
 * label fallback, diagonal cleanup, score clamping, and asymmetry detection live in one place).
 *
 * Expected shape:
 *   Row 0: [prompt/title, Label 1, Label 2, ..., Label N]
 *   Row i: [Label i, score(i,1), score(i,2), ..., score(i,N)]
 *
 * Returns:
 *   { title, labels, rawMatrix, isAsymmetric, maxAsymmetry }
 */
export function buildMatrixFromGrid(rows) {
  if (!Array.isArray(rows) || rows.length < 3) {
    throw new Error('Matrix needs a header row and at least 2 element rows.');
  }

  const header = rows[0] || [];
  const title = String(header[0] ?? '').trim();
  const dataRows = rows.slice(1);
  const n = dataRows.length;

  // Prefer column-0 row labels; fall back to header labels if a row label is blank.
  const labels = new Array(n);
  for (let i = 0; i < n; i++) {
    const rowLabel = String(dataRows[i]?.[0] ?? '').trim();
    const colLabel = String(header[i + 1] ?? '').trim();
    labels[i] = rowLabel || colLabel || `Item ${i + 1}`;
  }

  // Read full n x n numeric matrix (ignoring self-diagonal)
  const rawMatrix = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    const r = dataRows[i] || [];
    for (let j = 0; j < n; j++) {
      rawMatrix[i * n + j] = i === j ? 0 : parseScore(r[j + 1]);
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
  };
}

/**
 * Parse a square relationship matrix from CSV/TSV text.
 */
export function parseMatrixText(rawText) {
  return buildMatrixFromGrid(parseDelimited(rawText));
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
