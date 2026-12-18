// Focus-managed studio modal dialogs for Nodal (Confirm / 3-way choice,
// Save As / Rename input, and multi-sheet Excel worksheet picker).

import { APP_CONFIG } from './config.js';
import { sanitizeProjectFilename } from './file-io.js';

const NAME_DIALOG_COPY = {
  'first-save': {
    title: 'Name this network',
    message: 'Choose a file name before saving a copy to your Downloads folder.',
    okLabel: 'Save',
  },
  'save-as': {
    title: 'Save As',
    message: 'Enter a new file name. Your browser will save a copy to your Downloads folder.',
    okLabel: 'Save As',
  },
};

export class StudioDialogs {
  constructor() {
    this._confirmResolver = null;
    this._confirmPrevFocus = null;
    this._nameResolver = null;
    this._namePrevFocus = null;
    this._sheetResolver = null;
    this._sheetPrevFocus = null;

    this.els = {
      confirmOverlay: document.getElementById('confirm-overlay'),
      confirmTitle: document.getElementById('confirm-title'),
      confirmMessage: document.getElementById('confirm-message'),
      confirmCancel: document.getElementById('confirm-cancel'),
      confirmAlt: document.getElementById('confirm-alt'),
      confirmOk: document.getElementById('confirm-ok'),
      nameOverlay: document.getElementById('name-overlay'),
      nameTitle: document.getElementById('name-title'),
      nameMessage: document.getElementById('name-message'),
      nameInput: document.getElementById('name-input'),
      nameExt: document.getElementById('name-ext'),
      nameCancel: document.getElementById('name-cancel'),
      nameOk: document.getElementById('name-ok'),
      sheetOverlay: document.getElementById('sheet-overlay'),
      sheetTitle: document.getElementById('sheet-title'),
      sheetMessage: document.getElementById('sheet-message'),
      sheetList: document.getElementById('sheet-list'),
      sheetCancel: document.getElementById('sheet-cancel'),
    };

    this.els.nameExt.textContent = APP_CONFIG.fileExtension;
    this._bindConfirm();
    this._bindName();
    this._bindSheet();
  }

  hasOpenModal() {
    const e = this.els;
    return (
      !e.confirmOverlay.classList.contains('hidden') ||
      !e.nameOverlay.classList.contains('hidden') ||
      !e.sheetOverlay.classList.contains('hidden')
    );
  }

  handleEscape() {
    const e = this.els;
    if (!e.sheetOverlay.classList.contains('hidden')) {
      this._resolveSheet(-1);
      return true;
    }
    if (!e.nameOverlay.classList.contains('hidden')) {
      this._resolveName(null);
      return true;
    }
    if (!e.confirmOverlay.classList.contains('hidden')) {
      this._resolveConfirm('cancel');
      return true;
    }
    return false;
  }

  /**
   * Open a 1-, 2-, or 3-button studio dialog.
   * Pass cancelLabel: null for a single-button notice dialog.
   * Resolves to 'ok', 'alt', or 'cancel'.
   */
  openConfirm({ title, message, okLabel = 'Continue', altLabel = null, cancelLabel = 'Cancel' }) {
    this._resolveConfirm('cancel');
    const e = this.els;
    this._confirmPrevFocus = document.activeElement;
    e.confirmTitle.textContent = title;
    e.confirmMessage.textContent = message;
    if (cancelLabel) {
      e.confirmCancel.textContent = cancelLabel;
      e.confirmCancel.classList.remove('hidden');
    } else {
      e.confirmCancel.classList.add('hidden');
    }
    e.confirmOk.textContent = okLabel;
    if (altLabel) {
      e.confirmAlt.textContent = altLabel;
      e.confirmAlt.classList.remove('hidden');
    } else {
      e.confirmAlt.classList.add('hidden');
    }
    e.confirmOverlay.classList.remove('hidden');
    e.confirmOk.focus();

    return new Promise(resolve => {
      this._confirmResolver = resolve;
    });
  }

  /**
   * Open a simple 1-button informational notice modal.
   */
  openNotice({ title, message, okLabel = 'OK' }) {
    return this.openConfirm({ title, message, okLabel, altLabel: null, cancelLabel: null });
  }

  _resolveConfirm(choice) {
    const resolver = this._confirmResolver;
    this._confirmResolver = null;
    this.els.confirmOverlay.classList.add('hidden');
    if (resolver) {
      if (this._confirmPrevFocus && typeof this._confirmPrevFocus.focus === 'function') {
        this._confirmPrevFocus.focus();
      }
      this._confirmPrevFocus = null;
      resolver(choice);
    }
  }

  _bindConfirm() {
    const e = this.els;
    e.confirmCancel.addEventListener('click', () => this._resolveConfirm('cancel'));
    e.confirmAlt.addEventListener('click', () => this._resolveConfirm('alt'));
    e.confirmOk.addEventListener('click', () => this._resolveConfirm('ok'));
    e.confirmOverlay.addEventListener('click', ev => {
      if (ev.target === e.confirmOverlay) this._resolveConfirm('cancel');
    });
    e.confirmOverlay.addEventListener('keydown', ev => {
      if (ev.key === 'Tab') {
        const order = [e.confirmCancel, e.confirmAlt, e.confirmOk].filter(
          el => !el.classList.contains('hidden') && !el.disabled
        );
        const idx = order.indexOf(document.activeElement);
        ev.preventDefault();
        const next = order[(idx + (ev.shiftKey ? -1 : 1) + order.length) % order.length];
        next?.focus();
      }
    });
  }

  /**
   * Open the filename prompt dialog (Save As, First Save, or Rename).
   * Resolves to a sanitized filename with .nodal extension, or null if cancelled.
   */
  openName({ purpose, initialValue = '' }) {
    this._resolveName(null);
    const copy = NAME_DIALOG_COPY[purpose] || NAME_DIALOG_COPY['save-as'];
    const e = this.els;
    this._namePrevFocus = document.activeElement;
    e.nameTitle.textContent = copy.title;
    e.nameMessage.textContent = copy.message;
    e.nameOk.textContent = copy.okLabel;
    e.nameInput.value = initialValue;
    this._syncNameValid();
    e.nameOverlay.classList.remove('hidden');
    e.nameInput.focus();
    e.nameInput.select();

    return new Promise(resolve => {
      this._nameResolver = resolve;
    });
  }

  _syncNameValid() {
    this.els.nameOk.disabled = sanitizeProjectFilename(this.els.nameInput.value) === null;
  }

  _resolveName(value) {
    const resolver = this._nameResolver;
    this._nameResolver = null;
    this.els.nameOverlay.classList.add('hidden');
    if (resolver) {
      if (this._namePrevFocus && typeof this._namePrevFocus.focus === 'function') {
        this._namePrevFocus.focus();
      }
      this._namePrevFocus = null;
      resolver(value);
    }
  }

  _bindName() {
    const e = this.els;
    const confirm = () => {
      const clean = sanitizeProjectFilename(e.nameInput.value);
      if (!clean) return;
      this._resolveName(clean);
    };

    e.nameInput.addEventListener('input', () => this._syncNameValid());
    e.nameInput.addEventListener('keydown', ev => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        confirm();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this._resolveName(null);
      }
    });
    e.nameCancel.addEventListener('click', () => this._resolveName(null));
    e.nameOk.addEventListener('click', confirm);
    e.nameOverlay.addEventListener('click', ev => {
      if (ev.target === e.nameOverlay) this._resolveName(null);
    });
    e.nameOverlay.addEventListener('keydown', ev => {
      if (ev.key === 'Tab') {
        const order = [e.nameInput, e.nameCancel, e.nameOk].filter(el => !el.disabled);
        const idx = order.indexOf(document.activeElement);
        ev.preventDefault();
        const next = order[(idx + (ev.shiftKey ? -1 : 1) + order.length) % order.length];
        next?.focus();
      }
    });
  }

  /**
   * Open the multi-sheet Excel worksheet picker dialog.
   * Resolves to chosen sheet index, or -1 if cancelled.
   */
  openSheetPicker(fileName, sheets) {
    this._resolveSheet(-1);
    const e = this.els;
    this._sheetPrevFocus = document.activeElement;
    e.sheetTitle.textContent = 'Choose a worksheet';
    e.sheetMessage.textContent = `"${fileName}" contains ${sheets.length} sheets. Pick the relationship matrix sheet to open:`;
    e.sheetList.textContent = '';

    sheets.forEach((sheet, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn sheet-choice-btn';
      const nameSpan = document.createElement('span');
      nameSpan.textContent = sheet.name;
      const metaSpan = document.createElement('span');
      metaSpan.className = 'sheet-choice-meta';
      metaSpan.textContent = `${sheet.rows.length} rows`;
      btn.appendChild(nameSpan);
      btn.appendChild(metaSpan);
      btn.addEventListener('click', () => this._resolveSheet(idx));
      e.sheetList.appendChild(btn);
    });

    e.sheetOverlay.classList.remove('hidden');
    e.sheetList.firstChild?.focus?.();

    return new Promise(resolve => {
      this._sheetResolver = resolve;
    });
  }

  _resolveSheet(index) {
    const resolver = this._sheetResolver;
    this._sheetResolver = null;
    this.els.sheetOverlay.classList.add('hidden');
    if (resolver) {
      if (this._sheetPrevFocus && typeof this._sheetPrevFocus.focus === 'function') {
        this._sheetPrevFocus.focus();
      }
      this._sheetPrevFocus = null;
      resolver(index);
    }
  }

  _bindSheet() {
    const e = this.els;
    e.sheetCancel.addEventListener('click', () => this._resolveSheet(-1));
    e.sheetOverlay.addEventListener('click', ev => {
      if (ev.target === e.sheetOverlay) this._resolveSheet(-1);
    });
  }
}
