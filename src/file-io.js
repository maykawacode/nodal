// Chora-inspired honest local-file I/O, per-tab IndexedDB handle persistence
// across reloads, external-edit conflict checks, and 12-hour sessionStorage recovery.
//
// Architectural choices:
// - Feature-detect File System Access API (never sniff browser names) AND require
//   both window.isSecureContext and top-level browsing context (window.self === window.top).
// - Separate pure filename sanitization/detection from browser I/O so naming rules
//   are unit-testable headlessly in Node.
// - Never silently swallow picker or permission errors into a surprise download:
//   surface clear, actionable errors pointing to File > Save As… or Export.
// - Persist FileSystemFileHandles only in IndexedDB keyed by a per-tab sessionStorage ID
//   so reloads preserve in-place saving without cross-contaminating other open tabs.

import { APP_CONFIG } from './config.js';

const RECOVERY_KEY = `${APP_CONFIG.storageKeyPrefix}:recovery:v1`;
const TAB_ID_KEY = `${APP_CONFIG.storageKeyPrefix}:tabId:v1`;
const HANDLE_DB_NAME = `${APP_CONFIG.storageKeyPrefix}:handles:v1`;
const HANDLE_STORE = 'tabHandles';
const PROJECT_PICKER_ID = 'nodal-project';
const RECOVERY_TTL_MS = 12 * 60 * 60 * 1000;
const KNOWN_FILE_EXT_RE = /\.(nodal\.json|netexp\.json|nodal|json|csv|tsv|xlsx|xls|txt)$/i;
// Control characters and OS-reserved path characters are intentionally stripped.
// eslint-disable-next-line no-control-regex
const UNSAFE_FILENAME_RE = /[/\\:*?"<>|\u0000-\u001f]/g;
const MAX_FILENAME_STEM = 120;
const MAX_LOCAL_FILE_BYTES = 25 * 1024 * 1024;
const COPY_HINT = 'Try File › Save As… or Export to keep your work.';

// --- Pure Filename Helpers (Zero DOM, Unit-Testable) ---

function isProjectFilename(name) {
  return /\.(nodal|json)$/i.test(String(name || '').trim());
}

function isExcelFilename(name) {
  return /\.xlsx$/i.test(String(name || '').trim());
}

function isLegacyXlsFilename(name) {
  return /\.xls$/i.test(String(name || '').trim());
}

function isMatrixFilename(name) {
  return /\.(csv|tsv|txt)$/i.test(String(name || '').trim());
}

function isZipFilename(name) {
  return /\.zip$/i.test(String(name || '').trim());
}

export function classifyLocalFileKind(name) {
  if (isProjectFilename(name)) return 'project';
  if (isExcelFilename(name)) return 'xlsx';
  if (isLegacyXlsFilename(name)) return 'xls';
  if (isMatrixFilename(name)) return 'matrix';
  if (isZipFilename(name)) return 'zip';
  return 'unsupported';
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

export function detectInPlaceSaving() {
  return (
    typeof window !== 'undefined' &&
    typeof window.showOpenFilePicker === 'function' &&
    typeof window.showSaveFilePicker === 'function' &&
    window.isSecureContext === true &&
    window.self === window.top
  );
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

function extractFileMeta(file) {
  return {
    lastModified: Number.isFinite(file?.lastModified) ? file.lastModified : null,
    size: Number.isFinite(file?.size) ? file.size : null,
  };
}

export async function readPickedFilePayload(file) {
  const name = String(file?.name || '');
  const kind = classifyLocalFileKind(name);
  const meta = extractFileMeta(file);
  if (kind === 'unsupported' || kind === 'xls' || kind === 'zip') {
    return { name, kind, ...meta };
  }
  if (Number.isFinite(file?.size) && file.size > MAX_LOCAL_FILE_BYTES) {
    return { name, kind: 'too-large', ...meta };
  }
  if (kind === 'xlsx') {
    const buffer = await file.arrayBuffer();
    return { name, kind, buffer, ...meta };
  }
  const text = await file.text();
  return { name, kind, text, ...meta };
}

/**
 * Synchronously detect whether a drop event's first file item is a directory.
 * Must be called inside the drop event tick before any await.
 */
export function isDroppedDirectory(dataTransfer) {
  const items = dataTransfer?.items;
  if (!items?.length) return false;
  for (const item of items) {
    if (item.kind === 'file' && typeof item.webkitGetAsEntry === 'function') {
      try {
        return Boolean(item.webkitGetAsEntry()?.isDirectory);
      } catch {
        return false;
      }
    }
  }
  return false;
}

/**
 * Synchronously initiate handle extraction from a drop event's DataTransfer.
 * MUST be called in the same tick as the drop event before any await, because
 * browsers clear DataTransferItemList once the event handler yields.
 */
export function startDroppedFileHandleCapture(dataTransfer) {
  if (!detectInPlaceSaving() || !dataTransfer?.items?.length) return null;
  for (const item of dataTransfer.items) {
    if (item.kind === 'file' && typeof item.getAsFileSystemHandle === 'function') {
      try {
        return Promise.resolve(item.getAsFileSystemHandle())
          .then(handle => (handle && handle.kind === 'file' ? handle : null))
          .catch(() => null);
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * Open a Nodal project (.nodal / .nodal.json / .json), Excel workbook (.xlsx),
 * or CSV/TSV matrix file.
 * Keeps a writable handle when opening a project file in a secure context so
 * subsequent Save overwrites in place without changing the filename.
 */
export async function openLocalFile() {
  if (detectInPlaceSaving()) {
    let handle;
    try {
      [handle] = await window.showOpenFilePicker({
        id: PROJECT_PICKER_ID,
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
    return payload.kind === 'project' ? { ...payload, handle } : payload;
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
 * Remembers the user's project folder via `id` and, for Save As, opens in `startInHandle`'s
 * directory when available. Returns the chosen writable handle, or null if cancelled.
 */
async function chooseSaveTarget(suggestedName, startInHandle = null) {
  const baseOpts = {
    id: PROJECT_PICKER_ID,
    suggestedName,
    types: [
      {
        description: APP_CONFIG.fileDescription,
        accept: { 'application/json': [APP_CONFIG.fileExtension] },
      },
    ],
  };
  try {
    return await window.showSaveFilePicker(
      startInHandle ? { ...baseOpts, startIn: startInHandle } : baseOpts
    );
  } catch (err) {
    if (isAbortError(err)) return null;
    if (startInHandle) {
      // Stale/deleted startIn handles can fail in some Chromium versions; retry with folder ID only.
      try {
        return await window.showSaveFilePicker(baseOpts);
      } catch (retryErr) {
        if (isAbortError(retryErr)) return null;
        throw formatPickerError(retryErr, 'choose where to save');
      }
    }
    throw formatPickerError(err, 'choose where to save');
  }
}

async function ensureWritePermission(handle) {
  if (handle.queryPermission && (await handle.queryPermission({ mode: 'readwrite' })) !== 'granted') {
    if ((await handle.requestPermission?.({ mode: 'readwrite' })) !== 'granted') {
      throw new DOMException('Permission to save this file was not granted.', 'NotAllowedError');
    }
  }
}

function formatWriteError(err, handleName) {
  const denied = err instanceof DOMException && err.name === 'NotAllowedError';
  return new Error(
    denied
      ? `${APP_CONFIG.name} was not given permission to save ${handleName}. ${COPY_HINT}`
      : `${err instanceof Error ? err.message : String(err)} ${COPY_HINT}`
  );
}

/**
 * Inspect whether an existing linked file was moved/deleted or modified externally on disk
 * since Nodal last opened or saved it.
 */
async function inspectHandleConflict(handle, expectedMeta) {
  if (typeof handle?.getFile !== 'function') return { kind: 'ok' };
  let diskFile;
  try {
    diskFile = await handle.getFile();
  } catch (err) {
    if (err?.name === 'NotFoundError') return { kind: 'missing' };
    throw err;
  }
  if (!expectedMeta || (expectedMeta.lastModified === null && expectedMeta.size === null)) {
    return { kind: 'ok' };
  }
  const disk = extractFileMeta(diskFile);
  const modifiedTimeChanged =
    expectedMeta.lastModified !== null &&
    disk.lastModified !== null &&
    disk.lastModified !== expectedMeta.lastModified;
  const sizeChanged =
    expectedMeta.size !== null &&
    disk.size !== null &&
    disk.size !== expectedMeta.size;
  if (modifiedTimeChanged || sizeChanged) {
    return { kind: 'modified', diskLastModified: disk.lastModified };
  }
  return { kind: 'ok' };
}

async function readHandleMetaBestEffort(handle) {
  try {
    if (typeof handle?.getFile === 'function') {
      return extractFileMeta(await handle.getFile());
    }
  } catch {
    // Some minimal test stubs or restricted handles omit post-write getFile()
  }
  return { lastModified: null, size: null };
}

/**
 * Write UTF-8 text to a writable file handle and resolve ONLY after writable.close()
 * commits the data to disk. Any failure rejects so the caller never marks the doc saved.
 */
async function writeToHandle(handle, jsonText, { permissionChecked = false } = {}) {
  try {
    if (!permissionChecked) await ensureWritePermission(handle);
    const writable = await handle.createWritable();
    await writable.write(jsonText);
    await writable.close();
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw formatWriteError(err, handle.name);
  }
}

export async function saveProjectInPlace(
  getPayload,
  suggestedName,
  { handle = null, expectedMeta = null, startIn = null, onConflict = null } = {}
) {
  let permissionChecked = false;
  let pickerStartIn = startIn;

  if (handle) {
    try {
      await ensureWritePermission(handle);
      permissionChecked = true;
      if (typeof onConflict === 'function') {
        const conflict = await inspectHandleConflict(handle, expectedMeta);
        if (conflict.kind !== 'ok') {
          const choice = await onConflict(conflict, handle.name);
          if (choice === 'cancel') return { mode: 'cancelled' };
          if (choice === 'save-as') {
            pickerStartIn = conflict.kind === 'missing' ? null : handle;
            handle = null;
            permissionChecked = false;
          }
        }
      }
    } catch (err) {
      if (isAbortError(err)) return { mode: 'cancelled', fileName: handle.name, payload: null };
      throw formatWriteError(err, handle.name);
    }
  }

  if (!handle) {
    handle = await chooseSaveTarget(suggestProjectFilename(suggestedName), pickerStartIn);
    if (!handle) return { mode: 'cancelled' };
  }

  const payload = getPayload(handle.name);
  if (!payload || !payload.json) {
    return { mode: 'cancelled', fileName: handle.name, payload: null };
  }

  try {
    await writeToHandle(handle, payload.json, { permissionChecked });
  } catch (err) {
    if (isAbortError(err)) return { mode: 'cancelled', fileName: handle.name, payload: null };
    throw err;
  }

  const meta = await readHandleMetaBestEffort(handle);
  return { mode: 'saved', fileName: handle.name, payload, handle, meta };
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

// --- Per-Tab IndexedDB File Handle Persistence (Survives Reloads Safely) ---

function getTabId() {
  try {
    let id = window.sessionStorage.getItem(TAB_ID_KEY);
    if (!id) {
      id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      window.sessionStorage.setItem(TAB_ID_KEY, id);
    }
    return id;
  } catch {
    return null;
  }
}

function openHandleDb() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise(resolve => {
    try {
      const req = indexedDB.open(HANDLE_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(HANDLE_STORE)) {
          db.createObjectStore(HANDLE_STORE, { keyPath: 'tabId' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function runHandleStoreTx(mode, work) {
  return openHandleDb().then(db => {
    if (!db) return null;
    return new Promise(resolve => {
      let result = null;
      try {
        const tx = db.transaction(HANDLE_STORE, mode);
        const store = tx.objectStore(HANDLE_STORE);
        const req = work(store);
        if (req && typeof req === 'object' && 'onsuccess' in req) {
          req.onsuccess = () => { result = req.result ?? null; };
        }
        tx.oncomplete = () => { db.close(); resolve(result); };
        tx.onerror = () => { db.close(); resolve(null); };
        tx.onabort = () => { db.close(); resolve(null); };
      } catch {
        try { db.close(); } catch { /* ignore */ }
        resolve(null);
      }
    });
  });
}

function pruneExpiredHandles(store, now) {
  const cursorReq = store.openCursor();
  cursorReq.onsuccess = () => {
    const cursor = cursorReq.result;
    if (!cursor) return;
    const rec = cursor.value;
    if (!rec || !rec.ts || now - rec.ts > RECOVERY_TTL_MS) {
      cursor.delete();
    }
    cursor.continue();
  };
}

export async function persistTabFileLink(link) {
  if (!detectInPlaceSaving() || !link?.handle) return false;
  const tabId = getTabId();
  if (!tabId) return false;
  const now = Date.now();
  await runHandleStoreTx('readwrite', store => {
    store.put({
      tabId,
      handle: link.handle,
      name: link.handle.name,
      lastModified: link.lastModified ?? null,
      size: link.size ?? null,
      ts: now,
    });
    pruneExpiredHandles(store, now);
  });
  return true;
}

export async function readPersistedTabFileLink(expectedName = null) {
  if (!detectInPlaceSaving()) return null;
  const tabId = getTabId();
  if (!tabId) return null;
  const rec = await runHandleStoreTx('readonly', store => store.get(tabId));
  if (!rec || !rec.handle || !rec.ts || Date.now() - rec.ts > RECOVERY_TTL_MS) {
    if (rec) await clearPersistedTabFileLink();
    return null;
  }
  if (expectedName && rec.name !== expectedName) return null;
  return {
    handle: rec.handle,
    lastModified: rec.lastModified ?? null,
    size: rec.size ?? null,
  };
}

export async function clearPersistedTabFileLink() {
  const tabId = getTabId();
  if (!tabId) return;
  await runHandleStoreTx('readwrite', store => {
    store.delete(tabId);
  });
}
