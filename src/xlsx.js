// Zero-dependency pure-JS Excel (.xlsx / OOXML) reader and writer for Nodal.
//
// Architectural choices:
// - Uses browser/Node-native CompressionStream('deflate-raw') / DecompressionStream('deflate-raw')
//   plus a minimal PKWARE ZIP codec and pure-JS OOXML parser so .xlsx import/export works
//   identically in offline browsers AND Node 24 unit tests with zero external packages.
// - Exports THREE sheets:
//     1) "Matrix": directional relationship score grid (with frozen header row/column and real
//        numeric cells) designed to round-trip cleanly back into Nodal on re-import.
//     2) "Links": directed edge list (From, To, Weight, Directed, Label, Tags, custom attrs)
//        matching .nodal v2 and CSV Links for lossless direction & label round-trips.
//     3) "Items": per-item network metrics + metadata (Pinned, Custom Color, Set, Tags, custom attrs).
// - Import feeds parsed 2D grids into csv.js's shared buildMatrixFromGrid() so CSV, TSV,
//   clipboard paste, and Excel share one validation, clamping, and asymmetry pipeline.

import { extractDirectedEdgeRecords, cleanTagList, cleanAttrMap } from './csv.js';

const XLSX_ENCODER = new TextEncoder();
const XLSX_DECODER = new TextDecoder('utf-8');

// --- CRC-32 (IEEE 802.3) for ZIP headers ---

const XLSX_CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function zipCrc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = XLSX_CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// --- Native Deflate-Raw Compression / Decompression ---

async function runByteStream(bytes, stream) {
  const writer = stream.writable.getWriter();
  const writeDone = writer.write(bytes).then(() => writer.close());
  const reader = stream.readable.getReader();
  const chunks = [];
  let totalLen = 0;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(value);
    totalLen += value.byteLength;
  }
  await writeDone;

  const out = new Uint8Array(totalLen);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function zipDeflateRaw(bytes) {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    return await runByteStream(bytes, new CompressionStream('deflate-raw'));
  } catch {
    return null;
  }
}

async function zipInflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser does not support DecompressionStream required to read compressed .xlsx files.');
  }
  return runByteStream(bytes, new DecompressionStream('deflate-raw'));
}

// --- Minimal ZIP Reader & Writer ---

/**
 * Extract all files from a ZIP archive (handling Central Directory sizes for
 * data-descriptor ZIPs written by Microsoft Excel, Apple Numbers, and Google Sheets).
 */
async function readZipEntries(arrayBuffer) {
  const bytes = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
  if (
    bytes.length >= 8 &&
    bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0
  ) {
    throw new Error('Password-protected or legacy binary Excel files cannot be opened directly — remove encryption or export as CSV.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate End of Central Directory (signature 0x06054b50) scanning backwards
  const minEocdPos = Math.max(0, bytes.length - 65557);
  let eocdPos = -1;
  for (let pos = bytes.length - 22; pos >= minEocdPos; pos--) {
    if (view.getUint32(pos, true) === 0x06054b50) {
      eocdPos = pos;
      break;
    }
  }
  if (eocdPos === -1) {
    throw new Error('File is not a valid .xlsx archive.');
  }

  const entryCount = view.getUint16(eocdPos + 10, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);
  if (entryCount === 0xffff || cdOffset === 0xffffffff) {
    throw new Error('ZIP64-encoded .xlsx archives are not supported — re-save as standard .xlsx or .csv.');
  }
  const files = new Map();

  let ptr = cdOffset;
  for (let idx = 0; idx < entryCount; idx++) {
    if (ptr + 46 > bytes.length || view.getUint32(ptr, true) !== 0x02014b50) {
      throw new Error('Corrupt ZIP central directory in .xlsx file.');
    }
    const method = view.getUint16(ptr + 10, true);
    const compSize = view.getUint32(ptr + 20, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localOffset = view.getUint32(ptr + 42, true);

    const rawName = XLSX_DECODER.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    const name = rawName.replace(/\\/g, '/').replace(/^\/+/, '');
    ptr += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) continue;
    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error(`Invalid ZIP entry header for ${name}.`);
    }
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > bytes.length) {
      throw new Error(`Truncated ZIP entry data for ${name}.`);
    }
    const rawSlice = bytes.subarray(dataStart, dataStart + compSize);

    let decoded;
    if (method === 0) {
      decoded = rawSlice;
    } else if (method === 8) {
      decoded = await zipInflateRaw(rawSlice);
    } else {
      throw new Error(`Unsupported ZIP compression method (${method}) in .xlsx file.`);
    }
    files.set(name, decoded);
    files.set(name.toLowerCase(), decoded);
  }

  return files;
}

/**
 * Build a valid ZIP archive Uint8Array from [{ name, text }].
 */
async function writeZipEntries(entries) {
  const prepared = [];
  let localTotal = 0;
  let cdTotal = 0;

  for (const entry of entries) {
    const nameBytes = XLSX_ENCODER.encode(entry.name);
    const rawBytes = XLSX_ENCODER.encode(entry.text);
    const crc = zipCrc32(rawBytes);

    let method = 0;
    let payload = rawBytes;
    const deflated = await zipDeflateRaw(rawBytes);
    if (deflated && deflated.length < rawBytes.length) {
      method = 8;
      payload = deflated;
    }

    const offset = localTotal;
    localTotal += 30 + nameBytes.length + payload.length;
    cdTotal += 46 + nameBytes.length;

    prepared.push({ nameBytes, rawBytes, payload, crc, method, offset });
  }

  const out = new Uint8Array(localTotal + cdTotal + 22);
  const view = new DataView(out.buffer);
  let ptr = 0;

  // 1. Local file headers + payloads
  for (const item of prepared) {
    view.setUint32(ptr, 0x04034b50, true);
    view.setUint16(ptr + 4, 20, true);          // version needed (2.0)
    view.setUint16(ptr + 6, 0x0800, true);      // UTF-8 filename flag
    view.setUint16(ptr + 8, item.method, true);
    view.setUint16(ptr + 10, 0, true);          // mod time
    view.setUint16(ptr + 12, 0x5421, true);     // fixed DOS date (deterministic output)
    view.setUint32(ptr + 14, item.crc, true);
    view.setUint32(ptr + 18, item.payload.length, true);
    view.setUint32(ptr + 22, item.rawBytes.length, true);
    view.setUint16(ptr + 26, item.nameBytes.length, true);
    view.setUint16(ptr + 28, 0, true);          // extra len
    out.set(item.nameBytes, ptr + 30);
    ptr += 30 + item.nameBytes.length;
    out.set(item.payload, ptr);
    ptr += item.payload.length;
  }

  // 2. Central directory
  const cdOffset = ptr;
  for (const item of prepared) {
    view.setUint32(ptr, 0x02014b50, true);
    view.setUint16(ptr + 4, 20, true);          // version made by
    view.setUint16(ptr + 6, 20, true);          // version needed
    view.setUint16(ptr + 8, 0x0800, true);      // UTF-8 flag
    view.setUint16(ptr + 10, item.method, true);
    view.setUint16(ptr + 12, 0, true);
    view.setUint16(ptr + 14, 0x5421, true);
    view.setUint32(ptr + 16, item.crc, true);
    view.setUint32(ptr + 20, item.payload.length, true);
    view.setUint32(ptr + 24, item.rawBytes.length, true);
    view.setUint16(ptr + 28, item.nameBytes.length, true);
    view.setUint16(ptr + 30, 0, true);
    view.setUint16(ptr + 32, 0, true);
    view.setUint16(ptr + 34, 0, true);
    view.setUint16(ptr + 36, 0, true);
    view.setUint32(ptr + 38, 0, true);
    view.setUint32(ptr + 42, item.offset, true);
    out.set(item.nameBytes, ptr + 46);
    ptr += 46 + item.nameBytes.length;
  }

  // 3. End of Central Directory
  view.setUint32(ptr, 0x06054b50, true);
  view.setUint16(ptr + 4, 0, true);
  view.setUint16(ptr + 6, 0, true);
  view.setUint16(ptr + 8, prepared.length, true);
  view.setUint16(ptr + 10, prepared.length, true);
  view.setUint32(ptr + 12, cdTotal, true);
  view.setUint32(ptr + 16, cdOffset, true);
  view.setUint16(ptr + 20, 0, true);

  return out;
}

// --- Pure-JS OOXML Escaping, Parsing & Coordinate Helpers ---

// Strip XML 1.0 illegal control characters so user labels never produce invalid XML.
// eslint-disable-next-line no-control-regex
const XML_ILLEGAL_CTRL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;

function escapeOoxml(str) {
  return String(str ?? '')
    .replace(XML_ILLEGAL_CTRL_RE, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescapeOoxml(str) {
  if (!str || !str.includes('&')) return str || '';
  return str
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function parseXmlAttributes(attrText) {
  const attrs = {};
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrText)) !== null) {
    attrs[m[1]] = unescapeOoxml(m[2] !== undefined ? m[2] : m[3]);
  }
  return attrs;
}

function extractTextRuns(xmlFragment) {
  // Strip CJK phonetic runs (<rPh>...</rPh>) so pronunciation hints never leak into cell labels
  const cleaned = String(xmlFragment || '').replace(/<(?:[A-Za-z0-9_]+:)?rPh\b[\s\S]*?<\/(?:[A-Za-z0-9_]+:)?rPh>/g, '');
  let out = '';
  const re = /<(?:[A-Za-z0-9_]+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?t>/g;
  let m;
  while ((m = re.exec(cleaned)) !== null) {
    out += unescapeOoxml(m[1]);
  }
  return out;
}

function colRefToIndex(ref) {
  const m = /^([A-Za-z]+)\d+$/.exec(ref || '');
  if (!m) return null;
  const letters = m[1].toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return col - 1;
}

function colIndexToLetters(colIndex) {
  let n = colIndex + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function normalizeZipTargetPath(target, baseDir = 'xl') {
  const clean = String(target || '').replace(/\\/g, '/');
  if (clean.startsWith('/')) return clean.slice(1);
  if (baseDir && clean.startsWith(`${baseDir}/`)) return clean;
  const prefix = baseDir ? `${baseDir}/` : '';
  const parts = (prefix + clean).split('/');
  const resolved = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') resolved.pop();
    else resolved.push(part);
  }
  return resolved.join('/');
}

function parseSharedStringsXml(xml) {
  const strings = [];
  const siRe = /<(?:[A-Za-z0-9_]+:)?si(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?si>/g;
  let m;
  while ((m = siRe.exec(xml)) !== null) {
    strings.push(extractTextRuns(m[1]));
  }
  return strings;
}

function parseWorksheetXml(xml, sharedStrings) {
  const rowMap = new Map();
  let maxRow = -1;
  let maxCol = -1;
  let nextRowIdx = 0;

  const rowRe = /<(?:[A-Za-z0-9_]+:)?row\b([^>]*)(?:\/>|>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?row>)/g;
  const cellRe = /<(?:[A-Za-z0-9_]+:)?c\b([^>]*)(?:\/>|>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?c>)/g;
  const valRe = /<(?:[A-Za-z0-9_]+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?v>/;

  let rm;
  while ((rm = rowRe.exec(xml)) !== null) {
    const rowAttrs = parseXmlAttributes(rm[1] || '');
    const rowIdx = rowAttrs.r ? Number(rowAttrs.r) - 1 : nextRowIdx;
    nextRowIdx = rowIdx + 1;
    const rowBody = rm[2];
    if (!rowBody) continue;

    let cells = rowMap.get(rowIdx);
    let nextColIdx = 0;
    cellRe.lastIndex = 0;
    let cm;
    while ((cm = cellRe.exec(rowBody)) !== null) {
      const attrs = parseXmlAttributes(cm[1] || '');
      const parsedCol = attrs.r ? colRefToIndex(attrs.r) : null;
      const colIdx = parsedCol !== null ? parsedCol : nextColIdx;
      nextColIdx = colIdx + 1;
      const cellBody = cm[2] || '';
      const cellType = attrs.t || '';

      let value = '';
      if (cellType === 'inlineStr') {
        value = extractTextRuns(cellBody);
      } else {
        const vm = valRe.exec(cellBody);
        const rawVal = vm ? unescapeOoxml(vm[1]) : '';
        if (cellType === 's') {
          const sIdx = Number(rawVal);
          value = Number.isInteger(sIdx) && sIdx >= 0 && sIdx < sharedStrings.length
            ? sharedStrings[sIdx]
            : '';
        } else if (cellType === 'b') {
          value = rawVal === '1' ? '1' : '0';
        } else {
          value = rawVal;
        }
      }

      const trimmed = String(value ?? '').trim();
      if (trimmed.length > 0) {
        if (!cells) {
          cells = new Map();
          rowMap.set(rowIdx, cells);
        }
        cells.set(colIdx, trimmed);
        if (rowIdx > maxRow) maxRow = rowIdx;
        if (colIdx > maxCol) maxCol = colIdx;
      }
    }
  }

  if (maxRow < 0 || maxCol < 0) return [];

  const grid = [];
  for (let r = 0; r <= maxRow; r++) {
    const cells = rowMap.get(r);
    if (!cells || cells.size === 0) continue;
    const rowArr = new Array(maxCol + 1).fill('');
    for (const [c, val] of cells.entries()) {
      rowArr[c] = val;
    }
    grid.push(rowArr);
  }
  return grid;
}

/**
 * Parse an .xlsx ArrayBuffer/Uint8Array into ordered worksheets:
 *   { sheets: [{ name: string, rows: string[][] }] }
 */
function getZipEntry(files, pathStr) {
  const clean = String(pathStr || '').replace(/\\/g, '/').replace(/^\/+/, '');
  return files.get(clean) || files.get(clean.toLowerCase()) || null;
}

function resolveWorkbookPaths(files) {
  let wbPath = 'xl/workbook.xml';
  const rootRels = getZipEntry(files, '_rels/.rels');
  if (rootRels) {
    const rootXml = XLSX_DECODER.decode(rootRels);
    const relRe = /<Relationship\b([^>]*?)\/?>/g;
    let rm;
    while ((rm = relRe.exec(rootXml)) !== null) {
      const attrs = parseXmlAttributes(rm[1]);
      if (attrs.Target && /\/officeDocument$/i.test(attrs.Type || '')) {
        wbPath = String(attrs.Target).replace(/\\/g, '/').replace(/^\/+/, '');
        break;
      }
    }
  }
  const slashIdx = wbPath.lastIndexOf('/');
  const wbDir = slashIdx >= 0 ? wbPath.slice(0, slashIdx) : '';
  const wbFile = slashIdx >= 0 ? wbPath.slice(slashIdx + 1) : wbPath;
  const relsPath = wbDir ? `${wbDir}/_rels/${wbFile}.rels` : `_rels/${wbFile}.rels`;
  const ssPath = wbDir ? `${wbDir}/sharedStrings.xml` : 'sharedStrings.xml';
  return { wbPath, relsPath, ssPath, wbDir };
}

export async function parseXlsxWorkbook(arrayBuffer) {
  const files = await readZipEntries(arrayBuffer);
  const { wbPath, relsPath, ssPath, wbDir } = resolveWorkbookPaths(files);
  const wbBytes = getZipEntry(files, wbPath) || getZipEntry(files, 'xl/workbook.xml');
  if (!wbBytes) {
    throw new Error('Missing xl/workbook.xml inside .xlsx archive.');
  }

  const wbXml = XLSX_DECODER.decode(wbBytes);
  const relsBytes = getZipEntry(files, relsPath) || getZipEntry(files, 'xl/_rels/workbook.xml.rels');
  const relsXml = relsBytes ? XLSX_DECODER.decode(relsBytes) : '';

  const relMap = new Map();
  const relRe = /<Relationship\b([^>]*?)\/?>/g;
  let rm;
  while ((rm = relRe.exec(relsXml)) !== null) {
    const attrs = parseXmlAttributes(rm[1]);
    if (attrs.Id && attrs.Target) {
      relMap.set(attrs.Id, normalizeZipTargetPath(attrs.Target, wbDir));
    }
  }

  const ssBytes = getZipEntry(files, ssPath) || getZipEntry(files, 'xl/sharedStrings.xml');
  const sharedStrings = ssBytes ? parseSharedStringsXml(XLSX_DECODER.decode(ssBytes)) : [];

  const sheets = [];
  const sheetRe = /<(?:[A-Za-z0-9_]+:)?sheet\b([^>]*?)\/?>/g;
  let sm;
  while ((sm = sheetRe.exec(wbXml)) !== null) {
    const attrs = parseXmlAttributes(sm[1]);
    const rId = attrs['r:id'] || attrs.id;
    const target = relMap.get(rId);
    const sheetBytes = target ? getZipEntry(files, target) : null;
    if (!sheetBytes) continue;
    const rows = parseWorksheetXml(XLSX_DECODER.decode(sheetBytes), sharedStrings);
    sheets.push({
      name: attrs.name || `Sheet ${sheets.length + 1}`,
      rows,
    });
  }

  if (sheets.length === 0) {
    throw new Error('No worksheets found inside .xlsx file.');
  }

  return { sheets };
}

/**
 * Decide which sheet to import from a parsed workbook:
 * - Single-sheet workbooks auto-select sheet 0.
 * - Workbooks with a sheet named "Matrix" (including Nodal's 3-sheet exports
 *   with Matrix + Links + Items) auto-select Matrix for seamless one-click round-trips.
 * - Workbooks with a sheet named "Links" or "Edges" (and no Matrix) auto-select it.
 * - Other multi-sheet workbooks ask the user to choose a sheet.
 */
export function selectMatrixSheet(sheets) {
  if (!Array.isArray(sheets) || sheets.length === 0) {
    return { autoIndex: -1, needsPicker: false };
  }
  if (sheets.length === 1) {
    return { autoIndex: 0, needsPicker: false };
  }
  const matrixIdx = sheets.findIndex(s => String(s.name || '').trim().toLowerCase() === 'matrix');
  if (matrixIdx !== -1) {
    return { autoIndex: matrixIdx, needsPicker: false };
  }
  const linksIdx = sheets.findIndex(s => /^(links|edges)$/i.test(String(s.name || '').trim()));
  if (linksIdx !== -1) {
    return { autoIndex: linksIdx, needsPicker: false };
  }
  return { autoIndex: 0, needsPicker: true };
}

/**
 * Locate optional companion "Links" and "Items" sheets alongside a selected primary sheet
 * so Nodal Excel exports round-trip edge labels, tags, custom columns, pins, and colors losslessly.
 */
export function findCompanionSheets(sheets, primaryIndex) {
  if (!Array.isArray(sheets) || sheets.length < 2) {
    return { linksSheet: null, itemsSheet: null };
  }
  let linksSheet = null;
  let itemsSheet = null;
  for (let i = 0; i < sheets.length; i++) {
    if (i === primaryIndex) continue;
    const name = String(sheets[i]?.name || '').trim();
    if (!linksSheet && /^(links|edges)$/i.test(name)) linksSheet = sheets[i];
    else if (!itemsSheet && /^(items|nodes)$/i.test(name)) itemsSheet = sheets[i];
  }
  return { linksSheet, itemsSheet };
}

// --- OOXML Workbook Writer (Matrix + Items Sheets) ---

function makeInlineStringCell(ref, text, styleIdx = 0) {
  const sAttr = styleIdx > 0 ? ` s="${styleIdx}"` : '';
  return `<c r="${ref}"${sAttr} t="inlineStr"><is><t xml:space="preserve">${escapeOoxml(text)}</t></is></c>`;
}

function makeNumericCell(ref, num, styleIdx = 0) {
  const sAttr = styleIdx > 0 ? ` s="${styleIdx}"` : '';
  const clean = Number.isFinite(num) ? num : 0;
  return `<c r="${ref}"${sAttr}><v>${clean}</v></c>`;
}

function buildMatrixSheetXml(doc) {
  const n = doc.nodes.length;
  const mat = new Float64Array(n * n);
  for (let i = 0; i < n; i++) mat[i * n + i] = 1;
  for (const e of doc.edges) {
    mat[e.i * n + e.j] = e.ab ?? e.score;
    mat[e.j * n + e.i] = e.ba ?? e.score;
  }

  let maxLabelLen = 14;
  for (const node of doc.nodes) {
    maxLabelLen = Math.max(maxLabelLen, String(node.label || '').length);
  }
  const labelColWidth = Math.min(36, Math.max(16, maxLabelLen + 3));

  const lastCol = colIndexToLetters(n);
  const lines = [];
  lines.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>');
  lines.push('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">');
  lines.push(`  <dimension ref="A1:${lastCol}${n + 1}"/>`);
  lines.push('  <sheetViews><sheetView tabSelected="1" workbookViewId="0">');
  lines.push('    <pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/>');
  lines.push('  </sheetView></sheetViews>');
  lines.push('  <cols>');
  lines.push(`    <col min="1" max="1" width="${labelColWidth}" customWidth="1"/>`);
  if (n > 0) {
    lines.push(`    <col min="2" max="${n + 1}" width="11" customWidth="1"/>`);
  }
  lines.push('  </cols>');
  lines.push('  <sheetData>');

  // Row 1: Title + Column Item Labels
  const headerCells = [makeInlineStringCell('A1', doc.title || 'relationship', 1)];
  for (let j = 0; j < n; j++) {
    headerCells.push(makeInlineStringCell(`${colIndexToLetters(j + 1)}1`, doc.nodes[j].label, 1));
  }
  lines.push(`    <row r="1">${headerCells.join('')}</row>`);

  // Rows 2..N+1: Row Item Label + Numeric Scores
  for (let i = 0; i < n; i++) {
    const rNum = i + 2;
    const rowCells = [makeInlineStringCell(`A${rNum}`, doc.nodes[i].label, 1)];
    for (let j = 0; j < n; j++) {
      const ref = `${colIndexToLetters(j + 1)}${rNum}`;
      const val = i === j ? 1 : Number(mat[i * n + j].toFixed(4));
      rowCells.push(makeNumericCell(ref, val, i === j ? 3 : 2));
    }
    lines.push(`    <row r="${rNum}">${rowCells.join('')}</row>`);
  }

  lines.push('  </sheetData>');
  lines.push('</worksheet>');
  return lines.join('\n');
}

const XLSX_RESERVED_NODE_COLS = new Set(['id', 'label', 'x', 'y', 'pin', 'color', 'set', 'tags']);

function buildLinksSheetXml(doc) {
  const records = extractDirectedEdgeRecords(doc, { useLabels: true });
  let hasLabel = false;
  let hasTags = false;
  const extraKeySet = new Set();

  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    if (r.label) hasLabel = true;
    if (r.tags) hasTags = true;
    if (r.attrs) {
      for (const k of Object.keys(r.attrs)) extraKeySet.add(k);
    }
  }
  const extraKeys = Array.from(extraKeySet).sort();

  const headers = ['From', 'To', 'Weight', 'Directed'];
  if (hasLabel) headers.push('Label');
  if (hasTags) headers.push('Tags');
  for (const k of extraKeys) headers.push(k);

  const lastCol = colIndexToLetters(headers.length - 1);
  const lines = [];
  lines.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>');
  lines.push('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">');
  lines.push(`  <dimension ref="A1:${lastCol}${records.length + 1}"/>`);
  lines.push('  <sheetViews><sheetView workbookViewId="0">');
  lines.push('    <pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>');
  lines.push('  </sheetView></sheetViews>');
  lines.push('  <cols>');
  lines.push('    <col min="1" max="2" width="22" customWidth="1"/>');
  lines.push('    <col min="3" max="4" width="11" customWidth="1"/>');
  if (headers.length > 4) {
    lines.push(`    <col min="5" max="${headers.length}" width="24" customWidth="1"/>`);
  }
  lines.push('  </cols>');
  lines.push('  <sheetData>');

  const headerCells = headers.map((h, idx) => makeInlineStringCell(`${colIndexToLetters(idx)}1`, h, 1));
  lines.push(`    <row r="1">${headerCells.join('')}</row>`);

  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const rNum = i + 2;
    const cells = [
      makeInlineStringCell(`A${rNum}`, r.from, 0),
      makeInlineStringCell(`B${rNum}`, r.to, 0),
      makeNumericCell(`C${rNum}`, Number((r.w || 0).toFixed(4)), 2),
      makeInlineStringCell(`D${rNum}`, r.dir ? 'Yes' : 'No', 0),
    ];
    let col = 4;
    if (hasLabel) {
      cells.push(makeInlineStringCell(`${colIndexToLetters(col++)}${rNum}`, r.label || '', 0));
    }
    if (hasTags) {
      cells.push(makeInlineStringCell(`${colIndexToLetters(col++)}${rNum}`, r.tags ? r.tags.join('; ') : '', 0));
    }
    for (const k of extraKeys) {
      const val = r.attrs?.[k];
      const ref = `${colIndexToLetters(col++)}${rNum}`;
      if (typeof val === 'number' && Number.isFinite(val)) {
        cells.push(makeNumericCell(ref, val, 2));
      } else {
        cells.push(makeInlineStringCell(ref, val === undefined || val === null ? '' : String(val), 0));
      }
    }
    lines.push(`    <row r="${rNum}">${cells.join('')}</row>`);
  }

  lines.push('  </sheetData>');
  lines.push('</worksheet>');
  return lines.join('\n');
}

function buildItemsSheetXml(doc) {
  let maxLabelLen = 14;
  let hasSet = false;
  let hasTags = false;
  const extraKeySet = new Set();

  for (const node of doc.nodes) {
    maxLabelLen = Math.max(maxLabelLen, String(node.label || '').length);
    if (typeof node.set === 'string' && node.set) hasSet = true;
    if (cleanTagList(node.tags)) hasTags = true;
    const attrs = cleanAttrMap(node.attrs, XLSX_RESERVED_NODE_COLS);
    if (attrs) {
      for (const k of Object.keys(attrs)) extraKeySet.add(k);
    }
  }
  const extraKeys = Array.from(extraKeySet).sort();
  const labelColWidth = Math.min(40, Math.max(18, maxLabelLen + 3));

  const headers = ['Item', 'Links (Degree)', 'Total Strength', 'Importance', 'Pinned', 'Custom Color'];
  if (hasSet) headers.push('Set');
  if (hasTags) headers.push('Tags');
  for (const k of extraKeys) headers.push(k);

  const lastCol = colIndexToLetters(headers.length - 1);
  const lines = [];
  lines.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>');
  lines.push('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">');
  lines.push(`  <dimension ref="A1:${lastCol}${doc.nodes.length + 1}"/>`);
  lines.push('  <sheetViews><sheetView workbookViewId="0">');
  lines.push('    <pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>');
  lines.push('  </sheetView></sheetViews>');
  lines.push('  <cols>');
  lines.push(`    <col min="1" max="1" width="${labelColWidth}" customWidth="1"/>`);
  lines.push('    <col min="2" max="2" width="15" customWidth="1"/>');
  lines.push('    <col min="3" max="3" width="16" customWidth="1"/>');
  lines.push('    <col min="4" max="4" width="14" customWidth="1"/>');
  lines.push('    <col min="5" max="5" width="10" customWidth="1"/>');
  lines.push('    <col min="6" max="6" width="14" customWidth="1"/>');
  if (headers.length > 6) {
    lines.push(`    <col min="7" max="${headers.length}" width="18" customWidth="1"/>`);
  }
  lines.push('  </cols>');
  lines.push('  <sheetData>');

  const headerCells = headers.map((h, idx) => makeInlineStringCell(`${colIndexToLetters(idx)}1`, h, 1));
  lines.push(`    <row r="1">${headerCells.join('')}</row>`);

  for (let i = 0; i < doc.nodes.length; i++) {
    const node = doc.nodes[i];
    const rNum = i + 2;
    const cells = [
      makeInlineStringCell(`A${rNum}`, node.label, 0),
      makeNumericCell(`B${rNum}`, node.degree || 0, 0),
      makeNumericCell(`C${rNum}`, Number((node.strength || 0).toFixed(3)), 2),
      makeNumericCell(`D${rNum}`, Number((node.importance || 0).toFixed(3)), 2),
      makeInlineStringCell(`E${rNum}`, node.locked ? 'Yes' : 'No', 0),
      makeInlineStringCell(`F${rNum}`, node.customColor || 'Auto', 0),
    ];
    let col = 6;
    if (hasSet) {
      cells.push(makeInlineStringCell(`${colIndexToLetters(col++)}${rNum}`, node.set || '', 0));
    }
    if (hasTags) {
      const tags = cleanTagList(node.tags);
      cells.push(makeInlineStringCell(`${colIndexToLetters(col++)}${rNum}`, tags ? tags.join('; ') : '', 0));
    }
    for (const k of extraKeys) {
      const val = node.attrs?.[k];
      const ref = `${colIndexToLetters(col++)}${rNum}`;
      if (typeof val === 'number' && Number.isFinite(val)) {
        cells.push(makeNumericCell(ref, val, 2));
      } else {
        cells.push(makeInlineStringCell(ref, val === undefined || val === null ? '' : String(val), 0));
      }
    }
    lines.push(`    <row r="${rNum}">${cells.join('')}</row>`);
  }

  lines.push('  </sheetData>');
  lines.push('</worksheet>');
  return lines.join('\n');
}

const XLSX_STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="3">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/></font>
    <font><sz val="11"/><color rgb="FF999999"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF2F1EE"/></patternFill></fill>
  </fills>
  <borders count="1">
    <border><left/><right/><top/><bottom/><diagonal/></border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="4">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
  </cellXfs>
</styleSheet>`;

const XLSX_CONTENT_TYPES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

const XLSX_ROOT_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

const XLSX_WORKBOOK_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Matrix" sheetId="1" r:id="rId1"/>
    <sheet name="Links" sheetId="2" r:id="rId2"/>
    <sheet name="Items" sheetId="3" r:id="rId3"/>
  </sheets>
</workbook>`;

const XLSX_WORKBOOK_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

/**
 * Serialize a Nodal document into a standalone 3-sheet Excel (.xlsx) workbook
 * ("Matrix" + "Links" + "Items") as a Uint8Array ready for download or testing.
 */
export async function buildXlsxWorkbookBytes(doc) {
  if (!doc || !Array.isArray(doc.nodes)) {
    throw new Error('No document available to export.');
  }
  return writeZipEntries([
    { name: '[Content_Types].xml', text: XLSX_CONTENT_TYPES_XML },
    { name: '_rels/.rels', text: XLSX_ROOT_RELS_XML },
    { name: 'xl/workbook.xml', text: XLSX_WORKBOOK_XML },
    { name: 'xl/_rels/workbook.xml.rels', text: XLSX_WORKBOOK_RELS_XML },
    { name: 'xl/styles.xml', text: XLSX_STYLES_XML },
    { name: 'xl/worksheets/sheet1.xml', text: buildMatrixSheetXml(doc) },
    { name: 'xl/worksheets/sheet2.xml', text: buildLinksSheetXml(doc) },
    { name: 'xl/worksheets/sheet3.xml', text: buildItemsSheetXml(doc) },
  ]);
}
