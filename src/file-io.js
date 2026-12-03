// Chora-inspired honest local-file I/O + 12-hour sessionStorage reload recovery.
//
// Architectural choices:
// - Feature-detect File System Access API (never sniff browser names) AND require
//   both window.isSecureContext and top-level browsing context (window.self === window.top).
// - Separate pure filename sanitization/detection from browser I/O so naming rules
//   are unit-testable headlessly in Node.
// - Never silently swallow picker or permission errors into a surprise download:
//   surface clear, actionable errors pointing to File > Download a Copy.
// - Keep file handles memory-only; never serialize handles to storage.

import { APP_CONFIG } from './config.js';

const RECOVERY_KEY = `${APP_CONFIG.storageKeyPrefix}:recovery:v1`;
const RECOVERY_TTL_MS = 12 * 60 * 60 * 1000;
const KNOWN_FILE_EXT_RE = /\.(nodal\.json|netexp\.json|nodal|json|csv|tsv|xlsx|xls|txt)$/i;
// Control characters and OS-reserved path characters are intentionally stripped.
// eslint-disable-next-line no-control-regex
const UNSAFE_FILENAME_RE = /[/\\:*?"<>|\u0000-\u001f]/g;
const MAX_FILENAME_STEM = 120;
const COPY_HINT = 'Use File › Download a Copy to keep your work.';

// --- Pure Filename Helpers (Zero DOM, Unit-Testable) ---

export function isProjectFilename(name) {
  return /\.(nodal|json)$/i.test(String(name || '').trim());
}

export function isExcelFilename(name) {
  return /\.xlsx$/i.test(String(name || '').trim());
}

export function isLegacyXlsFilename(name) {
  return /\.xls$/i.test(String(name || '').trim());
}

export function classifyLocalFileKind(name) {
  if (isProjectFilename(name)) return 'project';
  if (isExcelFilename(name)) return 'xlsx';
  if (isLegacyXlsFilename(name)) return 'xls';
  return 'matrix';
}

/**
 * Strip known project/matrix extensions for display and editing in the top bar or Name dialog.
 */
export function displayFileStem(fileName) {
  const cleaned = String(fileName || '').trim().replace(KNOWN_FILE_EXT_RE, '').trim();
  return cleaned || 'Untitled';
}

/**
 * Return true when a document has not yet been given a user-chosen filename.
 */
export function isUntitledFileName(fileName) {
  const stem = displayFileStem(fileName);
  return !stem || /^untitled$/i.test(stem);
}

/**
 * Sanitize user-typed text into a safe project filename with the canonical extension (.nodal).
 * Returns null when nothing usable remains after stripping unsafe characters.
 */
export function sanitizeProjectFilename(typed, ext = APP_CONFIG.fileExtension) {
  const stem = String(typed ?? '')
    .trim()
    .replace(KNOWN_FILE_EXT_RE, '')
    .replace(UNSAFE_FILENAME_RE, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_FILENAME_STEM)
    .trim();
  return stem ? `${stem}${ext}` : null;
}

/**
 * Compute a clean default project filename from the current dataset/source name.
 */
export function suggestProjectFilename(baseName) {
  return sanitizeProjectFilename(baseName, APP_CONFIG.fileExtension) || `network${APP_CONFIG.fileExtension}`;
}

// --- Capability Detection & Memory-Only Handle State ---

export function detectInPlaceSaving() {
  return (
    typeof window !== 'undefined' &&
    typeof window.showOpenFilePicker === 'function' &&
    typeof window.showSaveFilePicker === 'function' &&
    window.isSecureContext === true &&
    window.self === window.top
  );
}

export const supportsInPlaceSaving = detectInPlaceSaving();

let activeSaveHandle = null;
// One-shot suggested name handed off when Rename opens the OS Save As picker.
let pendingSuggestedSaveName = null;

export function clearActiveHandle() {
  activeSaveHandle = null;
}

export function hasActiveHandle() {
  return activeSaveHandle !== null;
}

export function getActiveHandleName() {
  return activeSaveHandle ? activeSaveHandle.name : null;
}

export function suggestSaveName(name) {
  pendingSuggestedSaveName = name || null;
}

export function takeSuggestedSaveName(fallback) {
  const chosen = pendingSuggestedSaveName || fallback;
  pendingSuggestedSaveName = null;
  return chosen;
}

function isAbortError(err) {
  return err instanceof DOMException && err.name === 'AbortError';
}

function formatPickerError(err, action) {
  const blocked = err instanceof DOMException && (err.name === 'SecurityError' || err.name === 'NotAllowedError');
  if (blocked) {
    return new Error(`The browser blocked the dialog to ${action}. Try again from the File menu. ${COPY_HINT}`);
  }
  return new Error(`${err instanceof Error ? err.message : String(err)} ${COPY_HINT}`);
}

async function readPickedFilePayload(file) {
  const kind = classifyLocalFileKind(file.name);
  if (kind === 'xlsx') {
    const buffer = await file.arrayBuffer();
    return { name: file.name, kind, buffer };
  }
  if (kind === 'xls') {
    return { name: file.name, kind };
  }
  const text = await file.text();
  return { name: file.name, kind, text };
}

/**
 * Open a Nodal project (.nodal / .nodal.json / .json), Excel workbook (.xlsx),
 * or CSV/TSV matrix file.
 * Keeps a writable handle when opening a project file in a secure context so
 * subsequent Save overwrites in place without changing the filename.
 */
export async function openLocalFile() {
  if (supportsInPlaceSaving) {
    let handle;
    try {
      [handle] = await window.showOpenFilePicker({
        multiple: false,
        types: [
          {
            description: `${APP_CONFIG.fileDescription}, Excel, or CSV/TSV Matrix`,
            accept: {
              'application/json': ['.nodal', '.json'],
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
              'text/csv': ['.csv'],
              'text/tab-separated-values': ['.tsv', '.txt'],
            },
          },
        ],
      });
    } catch (err) {
      if (isAbortError(err)) return null;
      throw formatPickerError(err, 'open a file');
    }

    const file = await handle.getFile();
    const payload = await readPickedFilePayload(file);
    activeSaveHandle = payload.kind === 'project' ? handle : null;
    return payload;
  }

  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.nodal,.json,.xlsx,.xls,.csv,.tsv,.txt';
    input.addEventListener('cancel', () => resolve(null));
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      if (!file) { resolve(null); return; }
      try {
        activeSaveHandle = null;
        resolve(await readPickedFilePayload(file));
      } catch (err) {
        reject(err);
      }
    });
    input.click();
  });
}

/**
 * Trigger a browser file download (never claims to have overwritten a file on disk).
 */
export function downloadBlob(filename, content, mimeType = 'application/octet-stream') {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/**
 * Open the native OS Save File dialog (secure contexts with File System Access API).
 * Returns the chosen writable handle, or null if the user cancelled.
 */
export async function chooseSaveTarget(suggestedName) {
  try {
    return await window.showSaveFilePicker({
      suggestedName,
      types: [
        {
          description: APP_CONFIG.fileDescription,
          accept: { 'application/json': [APP_CONFIG.fileExtension] },
        },
      ],
    });
  } catch (err) {
    if (isAbortError(err)) return null;
    throw formatPickerError(err, 'choose where to save');
  }
}

/**
 * Write UTF-8 text to a writable file handle and resolve ONLY after writable.close()
 * commits the data to disk. Any failure rejects so the caller never marks the doc saved.
 */
export async function writeToHandle(handle, jsonText) {
  try {
    if (handle.queryPermission && (await handle.queryPermission({ mode: 'readwrite' })) !== 'granted') {
      if ((await handle.requestPermission?.({ mode: 'readwrite' })) !== 'granted') {
        throw new DOMException('Permission to save this file was not granted.', 'NotAllowedError');
      }
    }
    const writable = await handle.createWritable();
    await writable.write(jsonText);
    await writable.close();
  } catch (err) {
    if (isAbortError(err)) throw err;
    const denied = err instanceof DOMException && err.name === 'NotAllowedError';
    throw new Error(
      denied
        ? `${APP_CONFIG.name} was not given permission to save ${handle.name}. ${COPY_HINT}`
        : `${err instanceof Error ? err.message : String(err)} ${COPY_HINT}`
    );
  }
}

/**
 * Save project JSON via the File System Access API:
 * - Save (forceSaveAs=false) with an active handle writes in place without changing filename.
 * - Save with no handle, or Save As (forceSaveAs=true), opens the native OS Save dialog,
 *   calls getPayload(chosenFileName) AFTER the user picks a target so the serialized JSON
 *   carries the exact chosen filename, writes to disk, and binds activeSaveHandle.
 * Returns { mode: 'saved' | 'cancelled', fileName, payload }.
 */
export async function saveProjectInPlace(getPayload, suggestedName, { forceSaveAs = false } = {}) {
  const defaultName = suggestProjectFilename(suggestedName);
  const needsPicker = forceSaveAs || !activeSaveHandle;
  let handle = activeSaveHandle;

  if (needsPicker) {
    const pickerName = takeSuggestedSaveName(defaultName);
    handle = await chooseSaveTarget(pickerName);
    if (!handle) return { mode: 'cancelled', fileName: pickerName, payload: null };
  }

  const payload = getPayload(handle.name);
  if (!payload || !payload.json) {
    return { mode: 'cancelled', fileName: handle.name, payload: null };
  }

  try {
    await writeToHandle(handle, payload.json);
  } catch (err) {
    if (isAbortError(err)) return { mode: 'cancelled', fileName: handle.name, payload: null };
    throw err;
  }

  activeSaveHandle = handle;
  return { mode: 'saved', fileName: handle.name, payload };
}

/**
 * Download a project JSON file using the provided filename.
 */
export function downloadProjectFile(jsonText, fileName) {
  const cleanName = suggestProjectFilename(fileName);
  downloadBlob(cleanName, jsonText, 'application/json;charset=utf-8');
  return { mode: 'downloaded', fileName: cleanName };
}

// --- 12-Hour SessionStorage Reload Recovery ---

export function writeRecoverySnapshot(jsonText, displayName, dirty) {
  try {
    const envelope = {
      v: 1,
      ts: Date.now(),
      displayName,
      dirty: Boolean(dirty),
      data: jsonText,
    };
    window.sessionStorage.setItem(RECOVERY_KEY, JSON.stringify(envelope));
  } catch {
    // Ignore quota or file:// storage errors cleanly
  }
}

export function readRecoverySnapshot() {
  try {
    const raw = window.sessionStorage.getItem(RECOVERY_KEY);
    if (!raw) return null;
    const env = JSON.parse(raw);
    if (!env || env.v !== 1 || !env.data || Date.now() - env.ts > RECOVERY_TTL_MS) {
      window.sessionStorage.removeItem(RECOVERY_KEY);
      return null;
    }
    return env;
  } catch {
    return null;
  }
}

export function clearRecoverySnapshot() {
  try {
    window.sessionStorage.removeItem(RECOVERY_KEY);
  } catch {
    // Ignore storage errors
  }
}
