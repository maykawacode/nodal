// File, import, save, rename, paste, and unsaved-changes session orchestration for Nodal.
// Separates async I/O & data-trust guardrails (scale normalization, edge-list import,
// universal unsaved-changes prompts) from UI chrome widgets.

import { parseDelimited, buildMatrixFromGrid } from './csv.js';
import {
  createDocumentFromMatrixText,
  createDocumentFromMatrixGrid,
  createBlankDocument,
  deserializeDocument,
} from './document.js';
import {
  detectInPlaceSaving,
  openLocalFile,
  saveProjectInPlace,
  downloadProjectFile,
  suggestProjectFilename,
  displayFileStem,
  isUntitledFileName,
  classifyLocalFileKind,
} from './file-io.js';
import { parseXlsxWorkbook, selectMatrixSheet } from './xlsx.js';
import {
  STARTER_DATASET_NAME,
  STARTER_DATASET_CSV,
  SAMPLE_DATASET_NAME,
  SAMPLE_DATASET_CSV,
  KITCHEN_DIRECTED_NAME,
  KITCHEN_DIRECTED_CSV,
  DIRECTED_SAMPLE_NAME,
  DIRECTED_SAMPLE_CSV,
} from './sample-data.js';

function formatRawNumber(v) {
  if (!Number.isFinite(v)) return '0';
  return Number(v.toFixed(3)).toString();
}

export class SessionController {
  constructor(store, dialogs, { fitForWarmStart, onWhisper, onAfterNew } = {}) {
    this.store = store;
    this.dialogs = dialogs;
    this.fitForWarmStart = fitForWarmStart || (() => null);
    this.onWhisper = onWhisper || (() => {});
    this.onAfterNew = onAfterNew || (() => {});
    this._saveInFlight = null;
    this._handle = null;
    store.subscribe(ev => {
      if (ev.type === 'load') this._handle = null;
    });
  }

  /**
   * Guard destructive document replacement when unsaved changes exist.
   * Offers Save / Discard / Cancel so researchers never lose work accidentally.
   */
  async confirmUnsavedChanges(nextActionDesc = 'open another file') {
    if (!this.store.doc || !this.store.dirty) return true;
    const stem = displayFileStem(this.store.fileName);
    const choice = await this.dialogs.openConfirm({
      title: 'Unsaved changes',
      message: `"${stem}" has unsaved changes. Save before you ${nextActionDesc}?`,
      okLabel: 'Save',
      altLabel: 'Discard',
      cancelLabel: 'Cancel',
    });
    if (choice === 'cancel') return false;
    if (choice === 'ok') {
      const generation = this.store.docGeneration;
      const saved = await this.handleSave();
      return saved && generation === this.store.docGeneration && !this.store.dirty;
    }
    return true;
  }

  /**
   * Inspect a 2D table grid for scores outside [0, 1] (e.g. 1–5 Likert or 0–100%).
   * Never silently clamps >1 values without telling the researcher first.
   * Returns { cancelled, normalize } or throws on invalid table shape.
   */
  async _resolveScaleForGrid(grid, sourceName) {
    const probe = buildMatrixFromGrid(grid, { normalize: false });
    if (probe.scale.maxRaw > 1 && probe.scale.outOfRangeCount > 0) {
      const minStr = formatRawNumber(probe.scale.minRaw);
      const maxStr = formatRawNumber(probe.scale.maxRaw);
      const choice = await this.dialogs.openConfirm({
        title: 'Scores outside 0–1 detected',
        message: `"${sourceName}" contains scores from ${minStr} to ${maxStr}. Normalize proportionally into 0–1 (divide by ${maxStr})?`,
        okLabel: `Normalize (÷ ${maxStr})`,
        altLabel: 'Clamp >1 to 1',
        cancelLabel: 'Cancel',
      });
      if (choice === 'cancel') return { cancelled: true, normalize: false };
      return { cancelled: false, normalize: choice === 'ok' };
    }
    return { cancelled: false, normalize: false };
  }

  _buildImportSummary(prefix, doc, extraLabel = '') {
    const parts = [`${doc.nodes.length} items`];
    const meta = doc.importMeta;
    if (meta?.format === 'edge-list') parts.push('from edge list');
    if (meta?.scale?.normalized) parts.push(`normalized ÷${formatRawNumber(meta.scale.maxRaw)}`);
    if (meta?.trimmedRows > 0) parts.push(`skipped ${meta.trimmedRows} summary row${meta.trimmedRows === 1 ? '' : 's'}`);
    if (doc.isAsymmetric) parts.push('mixed directional links');
    const head = extraLabel ? `${extraLabel}: ` : '';
    return `${prefix} (${head}${parts.join(', ')})`;
  }

  async importFilePayload(payload, { skipDirtyCheck = false } = {}) {
    if (!payload) return false;
    if (payload.kind === 'xls') {
      this.onWhisper(
        'Legacy .xls files are not supported directly — re-save as .xlsx or .csv in Excel.',
        { isError: true }
      );
      return false;
    }

    if (!skipDirtyCheck) {
      const ok = await this.confirmUnsavedChanges(`open "${payload.name}"`);
      if (!ok) return false;
    }

    try {
      if (payload.kind === 'project') {
        const loaded = deserializeDocument(payload.text, payload.name);
        this.store.loadDocument(loaded, payload.name, { warmStart: false, isDirty: false });
        this._handle = payload.handle ?? null;
        this.onWhisper(`Opened ${payload.name}`);
        return true;
      }

      if (payload.kind === 'xlsx') {
        const workbook = await parseXlsxWorkbook(payload.buffer);
        const sel = selectMatrixSheet(workbook.sheets);
        let sheetIdx = sel.autoIndex;
        if (sel.needsPicker) {
          sheetIdx = await this.dialogs.openSheetPicker(payload.name, workbook.sheets);
          if (sheetIdx < 0) return false;
        }
        const sheet = workbook.sheets[sheetIdx];
        const scaleChoice = await this._resolveScaleForGrid(sheet.rows, payload.name);
        if (scaleChoice.cancelled) return false;

        const loaded = createDocumentFromMatrixGrid(sheet.rows, payload.name, 'average', {
          normalize: scaleChoice.normalize,
        });
        this.store.loadDocument(loaded, payload.name, {
          warmStart: true,
          isDirty: true,
          fitFn: (d, p) => this.fitForWarmStart(d, p),
        });
        this.onWhisper(this._buildImportSummary(`Opened ${payload.name}`, loaded, sheet.name));
        return true;
      }

      // CSV / TSV text matrix or edge list
      const grid = parseDelimited(payload.text);
      const scaleChoice = await this._resolveScaleForGrid(grid, payload.name);
      if (scaleChoice.cancelled) return false;

      const loaded = createDocumentFromMatrixGrid(grid, payload.name, 'average', {
        normalize: scaleChoice.normalize,
      });
      this.store.loadDocument(loaded, payload.name, {
        warmStart: true,
        isDirty: true,
        fitFn: (d, p) => this.fitForWarmStart(d, p),
      });
      this.onWhisper(this._buildImportSummary(`Opened ${payload.name}`, loaded));
      return true;
    } catch (err) {
      this.onWhisper(`Could not open ${payload.name}: ${err.message}`, { isError: true });
      return false;
    }
  }

  async handleOpenFile() {
    const ok = await this.confirmUnsavedChanges('open another file');
    if (!ok) return;
    let picked;
    try {
      picked = await openLocalFile();
    } catch (err) {
      this.onWhisper(`Could not open file: ${err.message}`, { isError: true });
      return;
    }
    await this.importFilePayload(picked, { skipDirtyCheck: true });
  }

  async handleDroppedFile(file) {
    if (!file) return;
    try {
      const kind = classifyLocalFileKind(file.name);
      if (kind === 'xlsx') {
        await this.importFilePayload({ name: file.name, kind, buffer: await file.arrayBuffer() });
      } else if (kind === 'xls') {
        await this.importFilePayload({ name: file.name, kind });
      } else {
        await this.importFilePayload({ name: file.name, kind, text: await file.text() });
      }
    } catch (err) {
      this.onWhisper(`Import failed: ${err.message}`, { isError: true });
    }
  }

  async handlePastedText(text) {
    if (!text || text.trim().length < 5) return;
    let grid;
    try {
      grid = parseDelimited(text);
      // Verify text actually parses as a matrix or edge list before prompting
      buildMatrixFromGrid(grid, { normalize: false });
    } catch {
      if (grid?.length >= 3 && grid[0].length >= 3) {
        this.onWhisper('Could not paste table. Check that the matrix is square.', { isError: true });
      }
      return;
    }

    const ok = await this.confirmUnsavedChanges('paste from clipboard');
    if (!ok) return;

    try {
      const scaleChoice = await this._resolveScaleForGrid(grid, 'Pasted Table');
      if (scaleChoice.cancelled) return;
      const pasted = createDocumentFromMatrixGrid(grid, 'Pasted Matrix.csv', 'average', {
        normalize: scaleChoice.normalize,
      });
      this.store.loadDocument(pasted, 'Pasted Matrix.csv', {
        warmStart: true,
        isDirty: true,
        fitFn: (d, p) => this.fitForWarmStart(d, p),
      });
      this.onWhisper(this._buildImportSummary('Pasted from clipboard', pasted));
    } catch (err) {
      this.onWhisper(`Could not paste table: ${err.message}`, { isError: true });
    }
  }

  /**
   * Serialized Save / Save As handler (in-flight lock + version guard).
   */
  async handleSave({ forceSaveAs = false, suggestedName = this.store.fileName } = {}) {
    if (!this.store.doc) return false;
    if (this._saveInFlight) return this._saveInFlight;

    const op = this._runSave(forceSaveAs, suggestedName);
    this._saveInFlight = op;
    try {
      return await op;
    } finally {
      if (this._saveInFlight === op) this._saveInFlight = null;
    }
  }

  async _runSave(forceSaveAs, suggestedName) {
    const startingGen = this.store.docGeneration;

    if (detectInPlaceSaving()) {
      try {
        const res = await saveProjectInPlace(
          chosenFileName => {
            if (this.store.docGeneration !== startingGen) return null;
            return this.store.captureSaveSnapshot(chosenFileName);
          },
          suggestedName,
          forceSaveAs ? null : this._handle
        );
        if (res.mode !== 'saved' || !res.payload) return false;

        const commit = this.store.markSaved(res.fileName, {
          expectedGeneration: res.payload.generation,
          expectedVersion: res.payload.editVersion,
        });
        if (!commit.applied) {
          this.onWhisper('Document changed before save completed — please save again.', { isError: true });
          return false;
        }
        this._handle = res.handle;
        if (commit.stillDirty) {
          this.onWhisper(`Saved ${res.fileName} — newer edits are still unsaved`);
          return false;
        }
        this.onWhisper(`Saved ${res.fileName}`);
        return true;
      } catch (err) {
        this.onWhisper(`Could not save file: ${err.message}`, { isError: true });
        return false;
      }
    }

    let targetName;
    if (forceSaveAs) {
      const initialStem = isUntitledFileName(this.store.fileName) ? '' : displayFileStem(this.store.fileName);
      targetName = await this.dialogs.openName({ purpose: 'save-as', initialValue: initialStem });
      if (!targetName || this.store.docGeneration !== startingGen) return false;
    } else if (isUntitledFileName(this.store.fileName)) {
      targetName = await this.dialogs.openName({ purpose: 'first-save', initialValue: '' });
      if (!targetName || this.store.docGeneration !== startingGen) return false;
    } else {
      targetName = suggestProjectFilename(this.store.fileName);
    }

    const snap = this.store.captureSaveSnapshot(targetName);
    if (!snap) return false;
    downloadProjectFile(snap.json, targetName);
    this.store.markSaved(targetName, {
      expectedGeneration: snap.generation,
      expectedVersion: snap.editVersion,
    });
    this.onWhisper(`Download started — ${targetName}`);
    return true;
  }

  handleDownloadCopy() {
    if (!this.store.doc) return;
    const name = suggestProjectFilename(this.store.fileName);
    downloadProjectFile(this.store.serializeCurrent(), name);
    this.onWhisper(`Download started — ${name}`);
  }

  /**
   * Apply a filename change.
   * When fromGesture === false (e.g. inline top-bar blur), never invoke showSaveFilePicker()
   * because Chromium rejects file pickers outside a transient user activation gesture.
   */
  async applyRename(nextFileName, { fromGesture = true } = {}) {
    if (!this.store.doc || !nextFileName) return;
    const currentCanonical = suggestProjectFilename(this.store.fileName);
    if (nextFileName === currentCanonical && !isUntitledFileName(this.store.fileName)) return;

    if (detectInPlaceSaving() && fromGesture) {
      await this.handleSave({ forceSaveAs: true, suggestedName: nextFileName });
      return;
    }

    if (detectInPlaceSaving()) {
      // Detach previous file handle so next Cmd+S writes under the newly typed name
      this._handle = null;
      this.store.retargetFileName(nextFileName);
      this.onWhisper(`Renamed to ${nextFileName} — press Save to write to disk`);
    } else {
      this.store.retargetFileName(nextFileName);
      this.onWhisper(`File name set to ${nextFileName}`);
    }
  }

  async handleRenameCommand() {
    if (!this.store.doc) return;
    const currentStem = isUntitledFileName(this.store.fileName) ? '' : displayFileStem(this.store.fileName);
    const chosen = await this.dialogs.openName({
      purpose: detectInPlaceSaving() ? 'rename-in-place' : 'rename-download',
      initialValue: currentStem,
    });
    if (chosen) {
      await this.applyRename(chosen, { fromGesture: true });
    }
  }

  async handleLoadStarter() {
    const ok = await this.confirmUnsavedChanges('load the starter example');
    if (!ok) return;
    const starterDoc = createDocumentFromMatrixText(STARTER_DATASET_CSV, STARTER_DATASET_NAME, 'average');
    this.store.loadDocument(starterDoc, STARTER_DATASET_NAME, {
      warmStart: true,
      isDirty: false,
      fitFn: (d, p) => this.fitForWarmStart(d, p),
    });
    this.onWhisper('Loaded Kitchen Staples (30 items) — click Table to edit scores');
  }

  async handleLoadKitchenDirected() {
    const ok = await this.confirmUnsavedChanges('load Kitchen Staples (Directed)');
    if (!ok) return;
    const kdDoc = createDocumentFromMatrixText(KITCHEN_DIRECTED_CSV, KITCHEN_DIRECTED_NAME, 'average');
    this.store.loadDocument(kdDoc, KITCHEN_DIRECTED_NAME, {
      warmStart: true,
      isDirty: false,
      fitFn: (d, p) => this.fitForWarmStart(d, p),
    });
    this.onWhisper('Loaded Kitchen Staples (Directed) — 30 items, mixed weights, directionality & labels');
  }

  async handleLoadDirectedSample() {
    const ok = await this.confirmUnsavedChanges('load the Product Studio example');
    if (!ok) return;
    const dirDoc = createDocumentFromMatrixText(DIRECTED_SAMPLE_CSV, DIRECTED_SAMPLE_NAME, 'average');
    this.store.loadDocument(dirDoc, DIRECTED_SAMPLE_NAME, {
      warmStart: true,
      isDirty: false,
      fitFn: (d, p) => this.fitForWarmStart(d, p),
    });
    this.onWhisper('Loaded Product Studio (12 items — mixed directional & labeled links)');
  }

  async handleLoadSample() {
    const ok = await this.confirmUnsavedChanges('load the Shop example');
    if (!ok) return;
    const sampleDoc = createDocumentFromMatrixText(SAMPLE_DATASET_CSV, SAMPLE_DATASET_NAME, 'average');
    this.store.loadDocument(sampleDoc, SAMPLE_DATASET_NAME, {
      warmStart: true,
      isDirty: false,
      fitFn: (d, p) => this.fitForWarmStart(d, p),
    });
    this.onWhisper(`Loaded example: ${SAMPLE_DATASET_NAME} (32 activities)`);
  }

  startNewNetwork() {
    const blank = createBlankDocument('');
    this.store.loadDocument(blank, 'Untitled', {
      warmStart: true,
      isDirty: false,
      fitFn: (d, p) => this.fitForWarmStart(d, p),
    });
    this.store.setUI({ sidebarOpen: true, scoresOpen: true });
    this.onAfterNew();
    this.onWhisper('Started blank table — type item names and scores (0 to 1)');
  }

  async requestNewNetwork() {
    const ok = await this.confirmUnsavedChanges('start a new network');
    if (!ok) return;
    this.startNewNetwork();
  }
}
