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
  persistTabFileLink,
  readPersistedTabFileLink,
  clearPersistedTabFileLink,
} from './file-io.js';
import { parseXlsxWorkbook, selectMatrixSheet, findCompanionSheets } from './xlsx.js';
import {
  SAMPLE_DATASET_NAME,
  SAMPLE_DATASET_CSV,
  KITCHEN_DIRECTED_NAME,
  KITCHEN_DIRECTED_CSV,
} from './sample-data.js';

const COMPATIBLE_FORMATS_GUIDE = [
  'Compatible formats:',
  '• Nodal project (.nodal)',
  '• Excel workbook (.xlsx)',
  '• CSV or TSV table (.csv, .tsv, .txt) — a square grid of 0–1 scores, or a link list (From, To, Weight)',
].join('\n');

function formatRawNumber(v) {
  if (!Number.isFinite(v)) return '0';
  return Number(v.toFixed(3)).toString();
}

export class SessionController {
  constructor(store, dialogs, { fitForWarmStart, onWhisper, onAfterNew, onHandleChange } = {}) {
    this.store = store;
    this.dialogs = dialogs;
    this.fitForWarmStart = fitForWarmStart || (() => null);
    this.onWhisper = onWhisper || (() => {});
    this.onAfterNew = onAfterNew || (() => {});
    this.onHandleChange = onHandleChange || (() => {});
    this._saveInFlight = null;
    this._fileLink = null;
    store.subscribe(ev => {
      if (ev.type === 'load') {
        this._setFileLink(null, { persist: !ev.detail?.restoring });
      }
    });
  }

  hasLinkedFile() {
    return Boolean(this._fileLink?.handle);
  }

  _setFileLink(link, { persist = true } = {}) {
    const next = link?.handle
      ? {
          handle: link.handle,
          lastModified: Number.isFinite(link.lastModified) ? link.lastModified : null,
          size: Number.isFinite(link.size) ? link.size : null,
        }
      : null;
    const linkedChanged = Boolean(this._fileLink?.handle) !== Boolean(next?.handle);
    this._fileLink = next;
    if (persist && detectInPlaceSaving()) {
      if (next) persistTabFileLink(next);
      else clearPersistedTabFileLink();
    }
    if (linkedChanged) {
      this.onHandleChange(Boolean(next));
    }
  }

  async restorePersistedHandle(expectedFileName) {
    const gen = this.store.docGeneration;
    const link = await readPersistedTabFileLink(expectedFileName);
    if (!link || !this.store.doc || this.store.docGeneration !== gen || this._fileLink) {
      return false;
    }
    this._setFileLink(link, { persist: false });
    return true;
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

  async _reportIncompatibleFile(title, reason) {
    const message = `${reason}\n\n${COMPATIBLE_FORMATS_GUIDE}`;
    if (typeof this.dialogs?.openNotice === 'function') {
      await this.dialogs.openNotice({ title, message, okLabel: 'OK' });
    } else {
      this.onWhisper(`${title}: ${reason}`, { isError: true });
    }
  }

  async reportDroppedDirectory() {
    await this._reportIncompatibleFile(
      'Can’t open folder',
      'Nodal opens individual files, not folders.'
    );
  }

  async importFilePayload(payload, version = null) {
    if (!payload) return false;
    const name = payload.name || 'this file';
    const failTitle = `Can’t open “${name}”`;

    if (payload.kind === 'unsupported') {
      await this._reportIncompatibleFile(failTitle, `“${name}” isn’t a file format Nodal can read.`);
      return false;
    }
    if (payload.kind === 'zip') {
      await this._reportIncompatibleFile(
        failTitle,
        `Unzip “${name}” first, then drop the matrix or links .csv file.`
      );
      return false;
    }
    if (payload.kind === 'xls') {
      await this._reportIncompatibleFile(
        failTitle,
        'Legacy .xls files aren’t supported directly — re-save as .xlsx or .csv in Excel.'
      );
      return false;
    }
    if (payload.kind === 'too-large') {
      await this._reportIncompatibleFile(
        failTitle,
        `“${name}” is too large to open in Nodal (25 MB max).`
      );
      return false;
    }

    try {
      if (payload.kind === 'project') {
        if (!payload.text || !payload.text.trim()) {
          throw new Error('This file is empty.');
        }
        const loaded = deserializeDocument(payload.text, name);
        if (version !== this.store.editVersion && !await this.confirmUnsavedChanges(`open "${name}"`)) return false;
        this.store.loadDocument(loaded, name, { warmStart: false, isDirty: false });
        if (payload.handle) {
          this._setFileLink({
            handle: payload.handle,
            lastModified: payload.lastModified ?? null,
            size: payload.size ?? null,
          });
        }
        this.onWhisper(`Opened ${name}`);
        return true;
      }

      if (payload.kind === 'xlsx') {
        const workbook = await parseXlsxWorkbook(payload.buffer);
        const sel = selectMatrixSheet(workbook.sheets);
        let sheetIdx = sel.autoIndex;
        if (sel.needsPicker) {
          sheetIdx = await this.dialogs.openSheetPicker(name, workbook.sheets);
          if (sheetIdx < 0) return false;
        }
        const sheet = workbook.sheets[sheetIdx];
        const { linksSheet, itemsSheet } = findCompanionSheets(workbook.sheets, sheetIdx);
        const companions = (linksSheet || itemsSheet)
          ? { linksRows: linksSheet?.rows || null, itemsRows: itemsSheet?.rows || null }
          : null;
        return await this._importGrid(sheet.rows, name, { sheet: sheet.name, version, companions });
      }

      if (!payload.text || !payload.text.trim()) {
        throw new Error('This file is empty.');
      }
      if (payload.text.includes('\u0000')) {
        throw new Error('This file appears to contain binary data rather than a plain-text table.');
      }
      return await this._importGrid(parseDelimited(payload.text), name, { version });
    } catch (err) {
      await this._reportIncompatibleFile(failTitle, err.message);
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

  async handleDroppedFile(file, handle = null) {
    if (!file && !handle) return;
    if (handle?.kind === 'directory') {
      await this.reportDroppedDirectory();
      return;
    }
    try {
      const targetFile = file || await handle.getFile();
      const payload = await readPickedFilePayload(targetFile);
      if (payload.kind === 'project' && handle && handle.kind !== 'directory') {
        payload.handle = handle;
      }
      await this.importFilePayload(payload);
    } catch (err) {
      const name = file?.name || handle?.name || 'this file';
      await this._reportIncompatibleFile(`Can’t open “${name}”`, err.message);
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

  async _resolveSaveConflict(conflict, fileName) {
    if (conflict.kind === 'missing') {
      const choice = await this.dialogs.openConfirm({
        title: 'File moved or deleted',
        message: `"${fileName}" is no longer at its original location. Save a new copy?`,
        okLabel: 'Save As…',
        cancelLabel: 'Cancel',
      });
      return choice === 'ok' ? 'save-as' : 'cancel';
    }
    const choice = await this.dialogs.openConfirm({
      title: 'File changed on disk',
      message: `"${fileName}" was modified outside Nodal since you last opened or saved it. Save a separate copy or overwrite it?`,
      okLabel: 'Save As…',
      altLabel: 'Overwrite',
      cancelLabel: 'Cancel',
    });
    if (choice === 'ok') return 'save-as';
    if (choice === 'alt') return 'overwrite';
    return 'cancel';
  }

  async _runSave(forceSaveAs, suggestedName) {
    const startingGen = this.store.docGeneration;

    if (detectInPlaceSaving()) {
      const activeLink = this._fileLink;
      try {
        const res = await saveProjectInPlace(
          chosenFileName => {
            if (this.store.docGeneration !== startingGen) return null;
            return this.store.captureSaveSnapshot(chosenFileName);
          },
          suggestedName,
          {
            handle: forceSaveAs ? null : (activeLink?.handle ?? null),
            expectedMeta: forceSaveAs ? null : activeLink,
            startIn: forceSaveAs ? (activeLink?.handle ?? null) : null,
            onConflict: (conflict, name) => this._resolveSaveConflict(conflict, name),
          }
        );
        if (res.mode !== 'saved' || !res.payload) return false;

        const commit = this.store.markSaved(res.fileName, {
          expectedGeneration: res.payload.generation,
          expectedVersion: res.payload.editVersion,
          savedCanonicalJson: res.payload.canonicalJson,
        });
        if (!commit.applied) {
          this.onWhisper('Document changed before save completed — please save again.', { isError: true });
          return false;
        }
        this._setFileLink({
          handle: res.handle,
          lastModified: res.meta?.lastModified ?? null,
          size: res.meta?.size ?? null,
        });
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
      savedCanonicalJson: snap.canonicalJson,
    });
    this.onWhisper(`Download started — ${targetName}`);
    return true;
  }

  async loadExample(name, text) {
    if (!await this.confirmUnsavedChanges(`load ${displayFileStem(name)}`)) return;
    const doc = createDocumentFromMatrixText(text, name);
    this.store.loadDocument(doc, name, { fitFn: this.fitForWarmStart });
    this.onWhisper(this._buildImportSummary(`Loaded ${displayFileStem(name)}`, doc));
  }

  handleLoadKitchenDirected() {
    return this.loadExample(KITCHEN_DIRECTED_NAME, KITCHEN_DIRECTED_CSV);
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
