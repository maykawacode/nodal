import { parseDelimited, buildMatrixFromGrid } from './csv.js';
import {
  createDocumentFromMatrixText,
  createDocumentFromParsedMatrix,
  createBlankDocument,
  applyWorkbookCompanions,
} from './document.js';
import { deserializeDocument } from './project-codec.js';
import {
  detectInPlaceSaving,
  openLocalFile,
  saveProjectInPlace,
  downloadProjectFile,
  suggestProjectFilename,
  displayFileStem,
  isUntitledFileName,
  readPickedFilePayload,
} from './file-io.js';
import { parseXlsxWorkbook, selectMatrixSheet, findCompanionSheets } from './xlsx.js';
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

  async _importGrid(grid, name, { sheet = '', pasted = false, version, companions = null } = {}) {
    const probe = buildMatrixFromGrid(grid);
    let parsed = probe;
    if (probe.scale.maxRaw > 1 && probe.scale.outOfRangeCount > 0) {
      const minStr = formatRawNumber(probe.scale.minRaw);
      const maxStr = formatRawNumber(probe.scale.maxRaw);
      const choice = await this.dialogs.openConfirm({
        title: 'Scores outside 0–1 detected',
        message: `"${name}" contains scores from ${minStr} to ${maxStr}. Normalize proportionally into 0–1 (divide by ${maxStr})?`,
        okLabel: `Normalize (÷ ${maxStr})`,
        altLabel: 'Clamp >1 to 1',
        cancelLabel: 'Cancel',
      });
      if (choice === 'cancel') return false;
      if (choice === 'ok') parsed = buildMatrixFromGrid(grid, { normalize: true });
    }

    if (version !== this.store.editVersion) {
      const action = pasted ? 'paste from clipboard' : `open "${name}"`;
      if (!await this.confirmUnsavedChanges(action)) return false;
    }
    const doc = createDocumentFromParsedMatrix(parsed, name);
    if (companions) {
      applyWorkbookCompanions(doc, companions);
    }
    this.store.loadDocument(doc, name, { isDirty: true, fitFn: this.fitForWarmStart });
    this.onWhisper(this._buildImportSummary(pasted ? 'Pasted from clipboard' : `Opened ${name}`, doc, sheet));
    return true;
  }

  _buildImportSummary(prefix, doc, extraLabel = '') {
    const parts = [`${doc.nodes.length} items`];
    const meta = doc.importMeta;
    if (meta?.format === 'edge-list') parts.push('from edge list');
    if (meta?.scale?.normalized) parts.push(`normalized ÷${formatRawNumber(meta.scale.maxRaw)}`);
    if (meta?.scale?.negativeCount > 0) {
      const nc = meta.scale.negativeCount;
      parts.push(`clamped ${nc} negative score${nc === 1 ? '' : 's'} to 0`);
    }
    if (meta?.trimmedRows > 0) parts.push(`skipped ${meta.trimmedRows} summary row${meta.trimmedRows === 1 ? '' : 's'}`);
    if (doc.isAsymmetric) parts.push('mixed directional links');
    const head = extraLabel ? `${extraLabel}: ` : '';
    return `${prefix} (${head}${parts.join(', ')})`;
  }

  async importFilePayload(payload, version = null) {
    if (!payload) return false;
    if (payload.kind === 'xls') {
      this.onWhisper(
        'Legacy .xls files are not supported directly — re-save as .xlsx or .csv in Excel.',
        { isError: true }
      );
      return false;
    }

    try {
      if (payload.kind === 'project') {
        const loaded = deserializeDocument(payload.text, payload.name);
        if (version !== this.store.editVersion && !await this.confirmUnsavedChanges(`open "${payload.name}"`)) return false;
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
        const { linksSheet, itemsSheet } = findCompanionSheets(workbook.sheets, sheetIdx);
        const companions = (linksSheet || itemsSheet)
          ? { linksRows: linksSheet?.rows || null, itemsRows: itemsSheet?.rows || null }
          : null;
        return await this._importGrid(sheet.rows, payload.name, { sheet: sheet.name, version, companions });
      }
      return await this._importGrid(parseDelimited(payload.text), payload.name, { version });
    } catch (err) {
      this.onWhisper(`Could not open ${payload.name}: ${err.message}`, { isError: true });
      return false;
    }
  }

  async handleOpenFile() {
    const ok = await this.confirmUnsavedChanges('open another file');
    if (!ok) return;
    const version = this.store.editVersion;
    let picked;
    try {
      picked = await openLocalFile();
    } catch (err) {
      this.onWhisper(`Could not open file: ${err.message}`, { isError: true });
      return;
    }
    await this.importFilePayload(picked, version);
  }

  async handleDroppedFile(file) {
    if (!file) return;
    try {
      await this.importFilePayload(await readPickedFilePayload(file));
    } catch (err) {
      this.onWhisper(`Import failed: ${err.message}`, { isError: true });
    }
  }

  async handlePastedText(text) {
    if (!text || text.trim().length < 5) return;
    const grid = parseDelimited(text);
    if (grid.length < 2 || grid[0].length < 2) return;
    try {
      await this._importGrid(grid, 'Pasted Matrix.csv', { pasted: true });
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

  async loadExample(name, text) {
    if (!await this.confirmUnsavedChanges(`load ${displayFileStem(name)}`)) return;
    const doc = createDocumentFromMatrixText(text, name);
    this.store.loadDocument(doc, name, { fitFn: this.fitForWarmStart });
    this.onWhisper(this._buildImportSummary(`Loaded ${displayFileStem(name)}`, doc));
  }

  handleLoadStarter() {
    return this.loadExample(STARTER_DATASET_NAME, STARTER_DATASET_CSV);
  }

  handleLoadKitchenDirected() {
    return this.loadExample(KITCHEN_DIRECTED_NAME, KITCHEN_DIRECTED_CSV);
  }

  handleLoadDirectedSample() {
    return this.loadExample(DIRECTED_SAMPLE_NAME, DIRECTED_SAMPLE_CSV);
  }

  handleLoadSample() {
    return this.loadExample(SAMPLE_DATASET_NAME, SAMPLE_DATASET_CSV);
  }

  startNewNetwork() {
    const blank = createBlankDocument('');
    this.store.loadDocument(blank, 'Untitled', {
      warmStart: true,
      isDirty: false,
      fitFn: this.fitForWarmStart,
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
