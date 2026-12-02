// Inspector sidebar controller for Nodal.
// Thin DOM projection over buildInspectorModel() with DocumentFragment batching.

import { buildInspectorModel } from './document.js';

export class InspectorPanel {
  constructor(callbacks) {
    this.cb = callbacks;
    this.openState = false;
    this.query = '';
    this.visibleMask = null;
    this.canToggleCommon = false;

    this.els = {
      panel: document.getElementById('inspector'),
      toggleBtn: document.getElementById('btn-inspector'),
      search: document.getElementById('inspector-search'),
      unlockAllBtn: document.getElementById('btn-unlock-all'),
      lockedList: document.getElementById('locked-list'),
      linkedSection: document.getElementById('linked-section'),
      linkedHeading: document.getElementById('linked-heading'),
      linkedList: document.getElementById('linked-list'),
      allItemsList: document.getElementById('all-items-list'),
    };

    this._bindEvents();
  }

  isOpen() {
    return this.openState;
  }

  toggle() {
    this.openState = !this.openState;
    this.els.panel.classList.toggle('open', this.openState);
    this.els.toggleBtn.classList.toggle('active', this.openState);
  }

  setBottomBarHidden(hidden) {
    this.els.panel.classList.toggle('bar-hidden', hidden);
  }

  hasActiveFilter() {
    return this.query.trim().length > 0;
  }

  clearFilter() {
    if (!this.query && !this.els.search.value) return;
    this.query = '';
    this.els.search.value = '';
    this.render();
  }

  _bindEvents() {
    const e = this.els;

    e.search.addEventListener('input', () => {
      this.query = e.search.value;
      this.render();
    });

    e.search.addEventListener('keydown', ev => {
      if (ev.key === 'Escape' && e.search.value) {
        ev.preventDefault();
        ev.stopPropagation();
        this.clearFilter();
      }
    });

    e.linkedHeading.addEventListener('click', () => {
      if (!this.canToggleCommon) return;
      this.cb.onToggleCommonOnly?.();
    });

    e.unlockAllBtn.addEventListener('click', () => {
      this.cb.onUnlockAll?.();
    });
  }

  render() {
    const doc = this.cb.getDoc();
    if (!doc) return;

    const model = buildInspectorModel(doc, this.query);
    this.visibleMask = model.visibleMask;
    this.canToggleCommon = model.canToggleCommon;
    this.cb.onMaskChange?.(model.visibleMask, model.query);

    // 1. Pinned Items
    this.els.unlockAllBtn.classList.toggle('hidden', !model.showUnpinAll);
    this._renderList(this.els.lockedList, doc, model.pinned, true, '<none>');

    // 2. Linked to Any Pinned / Shared by All Pinned
    this.els.linkedSection.classList.toggle('hidden', !model.showLinked);
    this.els.linkedHeading.textContent = model.linkedHeading;
    this.els.linkedHeading.classList.toggle('clickable', model.canToggleCommon);
    this.els.linkedHeading.title = model.canToggleCommon
      ? 'Click to switch between items linked to any pinned item vs. shared by all pinned items'
      : 'Pin 2 or more items to switch between Any Pinned and Shared by All';

    if (model.showLinked) {
      const emptyLinked = model.query
        ? 'No matching linked items'
        : 'No linked items in this strength range';
      this._renderList(this.els.linkedList, doc, model.linked, false, emptyLinked);
    } else {
      this.els.linkedList.textContent = '';
    }

    // 3. Other unpinned items (cleanly disjoint from pinned and linked)
    const emptyOthers = model.query ? 'No matching items' : '<none>';
    this._renderList(this.els.allItemsList, doc, model.others, false, emptyOthers);
  }

  _renderList(listEl, doc, indices, isPinned, emptyText) {
    listEl.textContent = '';
    if (indices.length === 0) {
      const li = document.createElement('li');
      li.className = 'inspector-empty';
      li.textContent = emptyText;
      listEl.appendChild(li);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const idx of indices) {
      frag.appendChild(this._makeRow(doc, idx, isPinned));
    }
    listEl.appendChild(frag);
  }

  _makeRow(doc, idx, isPinned) {
    const node = doc.nodes[idx];
    const li = document.createElement('li');
    li.className = 'inspector-item';
    li.title = isPinned
      ? `${node.label} — click to unpin · right-click to rename or recolor`
      : `${node.label} — click to pin · right-click to rename or recolor`;

    const left = document.createElement('span');
    left.className = 'inspector-item-left';

    const dot = document.createElement('span');
    dot.className = 'swatch-dot';
    dot.style.background = node.customColor || node.autoColor;

    const lbl = document.createElement('span');
    lbl.className = 'inspector-label';
    lbl.textContent = node.label;

    left.appendChild(dot);
    left.appendChild(lbl);
    li.appendChild(left);

    li.addEventListener('click', () => this.cb.onTogglePin?.(idx, !isPinned));

    li.addEventListener('contextmenu', e => {
      e.preventDefault();
      e.stopPropagation();
      this.cb.onEditItem?.(idx, e.clientX, e.clientY);
    });

    li.addEventListener('mouseenter', () => this.cb.onHoverItem?.(idx));
    li.addEventListener('mouseleave', () => this.cb.onLeaveItem?.(idx));

    return li;
  }
}
