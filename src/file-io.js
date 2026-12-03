// Chora-inspired honest local-file I/O + 12-hour sessionStorage reload recovery.
// Feature-detects File System Access API (only enabled in top-level secure contexts);
// automatically falls back to Download a Copy on file://, Safari, and Firefox.

import { APP_CONFIG } from './config.js';

const RECOVERY_KEY = `${APP_CONFIG.storageKeyPrefix}:recovery:v1`;
const RECOVERY_TTL_MS = 12 * 60 * 60 * 1000;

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

export function clearActiveHandle() {
  activeSaveHandle = null;
}

export function hasActiveHandle() {
  return activeSaveHandle !== null;
}

export function getActiveHandleName() {
  return activeSaveHandle ? activeSaveHandle.name : null;
}

function isAbortError(err) {
  return err instanceof DOMException && err.name === 'AbortError';
}

/**
 * Open either a project JSON file or a CSV/TSV matrix file.
 * Keeps a writable file handle when opened as a project JSON in a secure context.
 */
export async function openLocalFile() {
  if (supportsInPlaceSaving) {
    try {
      const [handle] = await window.showOpenFilePicker({
        multiple: false,
        types: [
          {
            description: `${APP_CONFIG.fileDescription} or CSV/TSV Matrix`,
            accept: {
              'application/json': ['.json'],
              'text/csv': ['.csv'],
              'text/tab-separated-values': ['.tsv', '.txt'],
            },
          },
        ],
      });
      const file = await handle.getFile();
      const text = await file.text();
      const isProject = file.name.toLowerCase().endsWith('.json');
      activeSaveHandle = isProject ? handle : null;
      return { name: file.name, text, isProject };
    } catch (err) {
      if (isAbortError(err)) return null;
      // Fall through to standard <input type="file"> if picker blocked
    }
  }

  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,.csv,.tsv,.txt';
    input.addEventListener('cancel', () => resolve(null));
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      if (!file) { resolve(null); return; }
      try {
        const text = await file.text();
        activeSaveHandle = null;
        resolve({
          name: file.name,
          text,
          isProject: file.name.toLowerCase().endsWith('.json'),
        });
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
 * Compute a clean default project filename from the current dataset/source name.
 */
export function suggestProjectFilename(baseName) {
  const stem = (baseName || 'network')
    .replace(/\.(nodal|netexp)\.json$/i, '')
    .replace(/\.(json|csv|tsv|xlsx|txt)$/i, '')
    .trim() || 'network';
  return `${stem}${APP_CONFIG.fileExtension}`;
}

/**
 * Save project JSON in-place (when supported) or as a downloaded copy.
 * Returns { mode: 'saved' | 'downloaded' | 'cancelled', fileName }.
 */
export async function saveProjectFile(jsonText, suggestedName, { forceSaveAs = false } = {}) {
  const targetName = suggestProjectFilename(suggestedName);

  if (supportsInPlaceSaving) {
    let handle = forceSaveAs ? null : activeSaveHandle;
    if (!handle) {
      try {
        handle = await window.showSaveFilePicker({
          suggestedName: targetName,
          types: [
            {
              description: APP_CONFIG.fileDescription,
              accept: { 'application/json': ['.json'] },
            },
          ],
        });
      } catch (err) {
        if (isAbortError(err)) return { mode: 'cancelled', fileName: targetName };
        // Fallback to download if picker fails
        downloadBlob(targetName, jsonText, 'application/json;charset=utf-8');
        return { mode: 'downloaded', fileName: targetName };
      }
    }

    try {
      if (handle.queryPermission && (await handle.queryPermission({ mode: 'readwrite' })) !== 'granted') {
        if ((await handle.requestPermission?.({ mode: 'readwrite' })) !== 'granted') {
          throw new DOMException('Permission denied', 'NotAllowedError');
        }
      }
      const writable = await handle.createWritable();
      await writable.write(jsonText);
      await writable.close();
      activeSaveHandle = handle;
      return { mode: 'saved', fileName: handle.name };
    } catch (err) {
      if (isAbortError(err)) return { mode: 'cancelled', fileName: targetName };
      downloadBlob(targetName, jsonText, 'application/json;charset=utf-8');
      return { mode: 'downloaded', fileName: targetName, fallbackReason: err.message };
    }
  }

  downloadBlob(targetName, jsonText, 'application/json;charset=utf-8');
  return { mode: 'downloaded', fileName: targetName };
}

/**
 * Save temporary reload-recovery snapshot to sessionStorage (best effort).
 */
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
