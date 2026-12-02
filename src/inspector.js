// Inspector sidebar controller for Nodal.
// Batches DOM updates with DocumentFragment for responsive filtering on 200+ items
// and keeps the canvas visibility mask synchronized with the sidebar filter.

import { queryInspectorNeighbors, computeVisibleMask } from './document.js';

export class InspectorPanel {
  constructor(callbacks) {
    this.cb = callbacks;
    this.openState = false;
    this.query = '';
    this.visibleMask = null;

    this.els = {
      panel: document.getElementById('inspector'),
      toggleBtn: document.getElementById('btn-inspector'),
      search: document.getElementById('inspector-search'),
      filterStatus: document.getElementById('inspector-filter-status'),
      filterCount: document.getElementById('inspector-filter-count'),
      filterClear: document.getElementById('inspector-filter-clear'),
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

  getVisibleMask() {
    return this.visibleMask;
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

    e.filterClear.addEventListener('click', () => {
      this.clearFilter();
      e.search.focus();
    });

    e.linkedHeading.addEventListener('click', () => {
      this.cb.onToggleCommonOnly?.();
    });

    e.unlockAllBtn.addEventListener('click', () => {
      this.cb.onUnlockAll?.();
    });
  }

  render() {
    const doc = this.cb.getDoc();
    if (!doc) return;

    const q = this.query.trim().toLowerCase();
    const mask = computeVisibleMask(doc, q);
    this.visibleMask = mask;
    this.cb.onMaskChange?.(mask, q);

    // Update compact filter status bar
    if (mask) {
      let shown = 0;
      for (let i = 0; i < mask.length; i++) if (mask[i]) shown++;
      this.els.filterCount.textContent = `Showing ${shown} of ${doc.nodes.length}`;
      this.els.filterStatus.classList.remove('hidden');
    } else {
      this.els.filterStatus.classList.add('hidden');
    }

    const lockedIndices = [];
    for (let i = 0; i < doc.nodes.length; i++) {
      if (doc.nodes[i].locked) lockedIndices.push(i);
    }

    // 1. Pinned items
    this.els.unlockAllBtn.classList.toggle('hidden', lockedIndices.length === 0);
    this.els.lockedList.textContent = '';
    if (lockedIndices.length === 0) {
      this.els.lockedList.appendChild(
        this._makeEmptyRow('Double-click an item on the map to pin it and see its connections')
      );
    } else {
      const frag = document.createDocumentFragment();
      for (const idx of lockedIndices) {
        frag.appendChild(this._makeRow(doc, idx, null, true));
      }
      this.els.lockedList.appendChild(frag);
    }

    // 2. Linked neighbors of pinned items (Linked to Any vs Shared by All)
    if (lockedIndices.length > 0) {
      this.els.linkedSection.classList.remove('hidden');
      this.els.linkedHeading.textContent = doc.view.commonOnly
        ? 'Shared by All Pinned'
        : 'Linked to Any Pinned';

      const neighbors = queryInspectorNeighbors(doc, lockedIndices)
        .filter(item => !mask || mask[item.index] === 1);

      this.els.linkedList.textContent = '';
      if (neighbors.length === 0) {
        this.els.linkedList.appendChild(
          this._makeEmptyRow(q ? 'No matching linked items' : 'No linked items in this strength range')
        );
      } else {
        const frag = document.createDocumentFragment();
        for (const item of neighbors) {
          frag.appendChild(this._makeRow(doc, item.index, item.score, false));
        }
        this.els.linkedList.appendChild(frag);
      }
    } else {
      this.els.linkedSection.classList.add('hidden');
    }

    // 3. Other unpinned items (alphabetical)
    const lockedSet = new Set(lockedIndices);
    const others = [];
    for (let idx = 0; idx < doc.nodes.length; idx++) {
      if (lockedSet.has(idx)) continue;
      if (mask && mask[idx] === 0) continue;
      others.push({ idx, label: doc.nodes[idx].label });
    }
    others.sort((a, b) => a.label.localeCompare(b.label));

    this.els.allItemsList.textContent = '';
    if (others.length === 0) {
      this.els.allItemsList.appendChild(this._makeEmptyRow('No matching items'));
    } else {
      const frag = document.createDocumentFragment();
      for (const o of others) {
        frag.appendChild(this._makeRow(doc, o.idx, null, false));
      }
      this.els.allItemsList.appendChild(frag);
    }
  }

  _makeEmptyRow(text) {
    const li = document.createElement('li');
    li.className = 'inspector-empty';
    li.textContent = text;
    return li;
  }

  _makeRow(doc, idx, score, isLocked) {
    const node = doc.nodes[idx];
    const li = document.createElement('li');
    li.className = 'inspector-item';

    const left = document.createElement('span');
    left.className = 'inspector-item-left';

    const dot = document.createElement('span');
    dot.className = 'swatch-dot';
    dot.style.background = node.customColor || node.autoColor;

    const lbl = document.createElement('span');
    lbl.className = 'inspector-label';
    lbl.textContent = node.label;
    lbl.title = node.label;

    left.appendChild(dot);
    left.appendChild(lbl);
    li.appendChild(left);

    if (score !== null) {
      const sc = document.createElement('span');
      sc.className = 'inspector-score';
      sc.textContent = score.toFixed(2);
      li.appendChild(sc);
    }

    const editBtn = document.createElement('button');
    editBtn.className = 'inspector-edit-btn';
    editBtn.textContent = '✎';
    editBtn.title = 'Rename or recolor';
    editBtn.addEventListener('click', e => {
      e.stopPropagation();
      this.cb.onEditItem?.(idx);
    });
    li.appendChild(editBtn);

    li.addEventListener('mouseenter', () => this.cb.onHoverItem?.(idx));
    li.addEventListener('mouseleave', () => this.cb.onLeaveItem?.(idx));
    li.addEventListener('click', () => this.cb.onTogglePin?.(idx, !isLocked));

    return li;
  }
}
