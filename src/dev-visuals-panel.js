// TEMPORARY isolated developer helper for live-tweaking Light & Twilight node
// fill, border, and muted-label attributes in real time.
// Removal footprint: delete this file, remove its entry in build.py, and remove
// the 2-line import/call in main.js.

import { getThemeVisuals, hexToRgb } from './visuals.js';

export function mountDevVisualsPanel(store, canvasCtrl) {
  if (typeof document === 'undefined') return null;

  const light = getThemeVisuals(false);
  const twilight = getThemeVisuals(true);
  const defaults = {
    light: { ...light },
    twilight: { ...twilight },
  };

  let activeMode = 'light'; // 'light' | 'twilight'
  let isOpen = false;
  let dragState = null;
  let copyTimer = null;

  // --- Scoped self-contained styles ---
  const styleEl = document.createElement('style');
  styleEl.textContent = `
    .dev-vis-trigger {
      position: fixed;
      right: 12px;
      bottom: 48px;
      z-index: 50;
      padding: 3px 8px;
      font-size: 10px;
      font-weight: 600;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      background: var(--bg-surface);
      color: var(--fg);
      border: 1px solid var(--border-strong);
      border-radius: 4px;
      box-shadow: var(--shadow-float);
      cursor: pointer;
      opacity: 0.85;
      transition: bottom 0.18s ease, opacity 0.12s ease;
    }
    .dev-vis-trigger:hover, .dev-vis-trigger.active { opacity: 1; }
    .dev-vis-trigger.active {
      background: var(--active-bg);
      color: var(--active-fg);
      border-color: var(--active-bg);
    }
    .dev-vis-trigger.bar-hidden { bottom: 12px; }

    .dev-vis-panel {
      position: fixed;
      top: 48px;
      right: 12px;
      width: 276px;
      max-height: calc(100vh - 96px);
      display: flex;
      flex-direction: column;
      z-index: 58;
      overflow: hidden;
    }
    .dev-vis-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 10px;
      border-bottom: 1px solid var(--border);
      cursor: grab;
    }
    .dev-vis-head:active { cursor: grabbing; }
    .dev-vis-title {
      font-size: 10.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }
    .dev-vis-close {
      background: none;
      border: none;
      color: var(--fg-muted);
      font-size: 15px;
      line-height: 1;
      cursor: pointer;
      padding: 0 3px;
    }
    .dev-vis-close:hover { color: var(--fg); }

    .dev-vis-tabs {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 4px;
      padding: 8px 10px 4px;
    }
    .dev-vis-body {
      padding: 6px 10px 8px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .dev-vis-group {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .dev-vis-group-title {
      font-size: 9.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--fg-muted);
      padding-bottom: 2px;
      border-bottom: 1px solid var(--border);
    }
    .dev-vis-row {
      display: grid;
      grid-template-columns: 78px 1fr 44px;
      align-items: center;
      gap: 6px;
      font-size: 10.5px;
    }
    .dev-vis-row label {
      color: var(--fg);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .dev-vis-row input[type="range"] {
      width: 100%;
      margin: 0;
      accent-color: var(--active-bg);
      cursor: pointer;
    }
    .dev-vis-row input[type="color"] {
      width: 100%;
      height: 20px;
      padding: 1px;
      border: 1px solid var(--border-strong);
      border-radius: 3px;
      background: var(--bg-input);
      cursor: pointer;
    }
    .dev-vis-val {
      text-align: right;
      font-size: 10px;
      color: var(--fg-muted);
      font-variant-numeric: tabular-nums;
    }
    .dev-vis-code {
      width: 100%;
      height: 110px;
      resize: vertical;
      font-family: var(--font-mono);
      font-size: 9.5px;
      line-height: 1.35;
      padding: 6px;
      border: 1px solid var(--border-strong);
      border-radius: 4px;
      background: var(--bg-input);
      color: var(--fg);
      user-select: text;
    }
    .dev-vis-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 8px 10px;
      border-top: 1px solid var(--border);
    }
    .dev-vis-foot-right {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    @media print {
      .dev-vis-trigger, .dev-vis-panel { display: none !important; }
    }
  `;
  document.head.appendChild(styleEl);

  // --- Floating trigger pill ---
  const triggerBtn = document.createElement('button');
  triggerBtn.type = 'button';
  triggerBtn.className = 'dev-vis-trigger';
  triggerBtn.textContent = 'Dev Visuals';
  triggerBtn.title = 'Toggle Node Visuals Tweaker (`)';
  document.body.appendChild(triggerBtn);

  // --- Popover DOM ---
  const panel = document.createElement('aside');
  panel.className = 'surface-card dev-vis-panel hidden';
  panel.setAttribute('aria-label', 'Developer Node Visuals Tweaker');

  const head = document.createElement('div');
  head.className = 'dev-vis-head';
  const titleEl = document.createElement('span');
  titleEl.className = 'dev-vis-title';
  titleEl.textContent = 'Dev · Node Visuals';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'dev-vis-close';
  closeBtn.textContent = '×';
  closeBtn.setAttribute('aria-label', 'Close developer visuals popover');
  head.append(titleEl, closeBtn);

  const tabs = document.createElement('div');
  tabs.className = 'dev-vis-tabs';
  const tabLight = document.createElement('button');
  tabLight.type = 'button';
  tabLight.className = 'btn btn-sm active';
  tabLight.textContent = 'Light';
  const tabTwilight = document.createElement('button');
  tabTwilight.type = 'button';
  tabTwilight.className = 'btn btn-sm';
  tabTwilight.textContent = 'Twilight';
  tabs.append(tabLight, tabTwilight);

  const body = document.createElement('div');
  body.className = 'dev-vis-body';

  const GROUPS = [
    {
      title: 'Node Fill Alpha',
      fields: [
        { key: 'nodeFocusAlpha', label: 'Focus', type: 'range', min: 0, max: 1, step: 0.01, fmt: v => v.toFixed(2) },
        { key: 'nodeBaseAlpha', label: 'Base', type: 'range', min: 0, max: 1, step: 0.01, fmt: v => v.toFixed(2) },
        { key: 'nodeMutedAlpha', label: 'Muted', type: 'range', min: 0, max: 1, step: 0.01, fmt: v => v.toFixed(2) },
      ],
    },
    {
      title: 'Default Border',
      fields: [
        { key: 'defaultBorderWidth', label: 'Width', type: 'range', min: 0, max: 4, step: 0.1, fmt: v => `${v.toFixed(1)}px` },
        { key: 'defaultBorderHex', rgbKey: 'defaultBorderRgb', label: 'Color', type: 'color' },
        { key: 'defaultBorderAlpha', label: 'Base Alpha', type: 'range', min: 0, max: 1, step: 0.01, fmt: v => v.toFixed(2) },
        { key: 'mutedBorderAlpha', label: 'Muted Alpha', type: 'range', min: 0, max: 1, step: 0.01, fmt: v => v.toFixed(2) },
      ],
    },
    {
      title: 'Pinned / Selected Border',
      fields: [
        { key: 'selectedBorderWidth', label: 'Width', type: 'range', min: 0, max: 5, step: 0.1, fmt: v => `${v.toFixed(1)}px` },
        { key: 'selectedBorderHex', rgbKey: 'selectedBorderRgb', label: 'Color', type: 'color' },
        { key: 'selectedBorderAlpha', label: 'Alpha', type: 'range', min: 0, max: 1, step: 0.01, fmt: v => v.toFixed(2) },
      ],
    },
    {
      title: 'Labels',
      fields: [
        { key: 'mutedLabelAlpha', label: 'Muted Alpha', type: 'range', min: 0, max: 1, step: 0.01, fmt: v => v.toFixed(2) },
      ],
    },
  ];

  const controlMap = new Map();

  function getActiveTheme() {
    return activeMode === 'twilight' ? twilight : light;
  }

  function applyField(field, rawValue) {
    const theme = getActiveTheme();
    if (field.type === 'color') {
      const hex = String(rawValue || '#FFFFFF').toUpperCase();
      theme[field.key] = hex;
      if (field.rgbKey) {
        const { r, g, b } = hexToRgb(hex);
        theme[field.rgbKey] = `${r},${g},${b}`;
      }
      const ctrl = controlMap.get(field.key);
      if (ctrl) ctrl.valEl.textContent = hex;
    } else {
      const num = Number(rawValue);
      if (!Number.isFinite(num)) return;
      theme[field.key] = num;
      const ctrl = controlMap.get(field.key);
      if (ctrl) ctrl.valEl.textContent = field.fmt(num);
    }
    canvasCtrl.requestRender();
    if (!codeBox.classList.contains('hidden')) {
      codeBox.value = formatVisualsSnippet();
    }
  }

  for (const group of GROUPS) {
    const grpEl = document.createElement('div');
    grpEl.className = 'dev-vis-group';
    const grpTitle = document.createElement('div');
    grpTitle.className = 'dev-vis-group-title';
    grpTitle.textContent = group.title;
    grpEl.appendChild(grpTitle);

    for (const field of group.fields) {
      const row = document.createElement('div');
      row.className = 'dev-vis-row';
      const id = `dev-vis-${field.key}`;

      const lbl = document.createElement('label');
      lbl.htmlFor = id;
      lbl.textContent = field.label;

      const inp = document.createElement('input');
      inp.id = id;
      inp.type = field.type;
      if (field.type === 'range') {
        inp.min = String(field.min);
        inp.max = String(field.max);
        inp.step = String(field.step);
      }

      const valEl = document.createElement('span');
      valEl.className = 'dev-vis-val';

      inp.addEventListener('input', () => applyField(field, inp.value));

      row.append(lbl, inp, valEl);
      grpEl.appendChild(row);
      controlMap.set(field.key, { field, inp, valEl });
    }
    body.appendChild(grpEl);
  }

  const codeBox = document.createElement('textarea');
  codeBox.className = 'dev-vis-code hidden';
  codeBox.readOnly = true;
  codeBox.setAttribute('aria-label', 'Generated visuals.js theme constants');
  body.appendChild(codeBox);

  const foot = document.createElement('div');
  foot.className = 'dev-vis-foot';
  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'btn-link';
  resetBtn.textContent = 'Reset';

  const footRight = document.createElement('div');
  footRight.className = 'dev-vis-foot-right';
  const previewCodeBtn = document.createElement('button');
  previewCodeBtn.type = 'button';
  previewCodeBtn.className = 'btn btn-sm';
  previewCodeBtn.textContent = 'Code';
  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'btn btn-sm btn-primary';
  copyBtn.textContent = 'Copy Defaults';

  footRight.append(previewCodeBtn, copyBtn);
  foot.append(resetBtn, footRight);

  panel.append(head, tabs, body, foot);
  document.body.appendChild(panel);

  // --- Formatting helper for updating visuals.js defaults ---
  function formatThemeBlock(constName, theme) {
    const f2 = v => Number(theme[v]).toFixed(2);
    const f1 = v => Number(theme[v]).toFixed(1);
    return [
      `const ${constName} = {`,
      `  // Edges`,
      `  neutralEdgeHex: '${theme.neutralEdgeHex}',`,
      `  neutralEdgeRgb: '${theme.neutralEdgeRgb}',`,
      `  neutralEdgeAlpha: ${f2('neutralEdgeAlpha')},`,
      `  hoverEdgeAlpha: ${f2('hoverEdgeAlpha')},`,
      `  highlightEdgeAlpha: ${f2('highlightEdgeAlpha')},`,
      ``,
      `  // Nodes (3 explicit fill alphas: focused / base / muted during focus)`,
      `  nodeFocusAlpha: ${f2('nodeFocusAlpha')},`,
      `  nodeBaseAlpha: ${f2('nodeBaseAlpha')},`,
      `  nodeMutedAlpha: ${f2('nodeMutedAlpha')},`,
      ``,
      `  // Node borders`,
      `  defaultBorderWidth: ${f1('defaultBorderWidth')},`,
      `  defaultBorderHex: '${theme.defaultBorderHex}',`,
      `  defaultBorderRgb: '${theme.defaultBorderRgb}',`,
      `  defaultBorderAlpha: ${f2('defaultBorderAlpha')},`,
      `  mutedBorderAlpha: ${f2('mutedBorderAlpha')},`,
      `  selectedBorderWidth: ${f1('selectedBorderWidth')},`,
      `  selectedBorderHex: '${theme.selectedBorderHex}',`,
      `  selectedBorderRgb: '${theme.selectedBorderRgb}',`,
      `  selectedBorderAlpha: ${f2('selectedBorderAlpha')},`,
      ``,
      `  // Labels`,
      `  labelFill: '${theme.labelFill}',`,
      `  mutedLabelAlpha: ${f2('mutedLabelAlpha')},`,
      `};`,
    ].join('\n');
  }

  function formatVisualsSnippet() {
    return `${formatThemeBlock('LIGHT_THEME_VISUALS', light)}\n\n${formatThemeBlock('TWILIGHT_THEME_VISUALS', twilight)}`;
  }

  function syncControls() {
    const theme = getActiveTheme();
    tabLight.classList.toggle('active', activeMode === 'light');
    tabTwilight.classList.toggle('active', activeMode === 'twilight');
    for (const { field, inp, valEl } of controlMap.values()) {
      const val = theme[field.key];
      if (field.type === 'color') {
        inp.value = String(val || '#FFFFFF');
        valEl.textContent = String(val || '#FFFFFF').toUpperCase();
      } else {
        inp.value = String(val);
        valEl.textContent = field.fmt(Number(val));
      }
    }
    if (!codeBox.classList.contains('hidden')) {
      codeBox.value = formatVisualsSnippet();
    }
  }

  function setMode(mode, { syncView = true } = {}) {
    activeMode = mode === 'twilight' ? 'twilight' : 'light';
    if (syncView) {
      const wantTwilight = activeMode === 'twilight';
      if (store.doc) {
        store.setView({ twilight: wantTwilight }, { markDirty: false });
      } else {
        document.body.classList.toggle('twilight', wantTwilight);
      }
    }
    syncControls();
  }

  function setOpen(next) {
    isOpen = Boolean(next);
    panel.classList.toggle('hidden', !isOpen);
    triggerBtn.classList.toggle('active', isOpen);
    if (isOpen) {
      const liveTwilight = store.doc ? Boolean(store.doc.view.twilight) : document.body.classList.contains('twilight');
      setMode(liveTwilight ? 'twilight' : 'light', { syncView: false });
    }
  }

  // --- Events ---
  triggerBtn.addEventListener('click', () => setOpen(!isOpen));
  closeBtn.addEventListener('click', () => setOpen(false));
  tabLight.addEventListener('click', () => setMode('light'));
  tabTwilight.addEventListener('click', () => setMode('twilight'));

  resetBtn.addEventListener('click', () => {
    const target = getActiveTheme();
    const src = defaults[activeMode];
    Object.assign(target, src);
    syncControls();
    canvasCtrl.requestRender();
  });

  previewCodeBtn.addEventListener('click', () => {
    const willShow = codeBox.classList.contains('hidden');
    codeBox.classList.toggle('hidden', !willShow);
    previewCodeBtn.classList.toggle('active', willShow);
    if (willShow) {
      codeBox.value = formatVisualsSnippet();
      codeBox.focus();
      codeBox.select();
    }
  });

  copyBtn.addEventListener('click', async () => {
    const snippet = formatVisualsSnippet();
    let copied = false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(snippet);
        copied = true;
      } catch {
        copied = false;
      }
    }
    if (!copied) {
      codeBox.classList.remove('hidden');
      previewCodeBtn.classList.add('active');
      codeBox.value = snippet;
      codeBox.focus();
      codeBox.select();
      try {
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      }
    }
    clearTimeout(copyTimer);
    copyBtn.textContent = copied ? 'Copied!' : 'Select & Copy';
    copyTimer = setTimeout(() => {
      copyBtn.textContent = 'Copy Defaults';
    }, 1800);
  });

  // Draggable header
  head.addEventListener('pointerdown', ev => {
    if (ev.target.closest('button')) return;
    const rect = panel.getBoundingClientRect();
    panel.style.left = `${rect.left}px`;
    panel.style.top = `${rect.top}px`;
    panel.style.right = 'auto';
    dragState = {
      pointerId: ev.pointerId,
      offsetX: ev.clientX - rect.left,
      offsetY: ev.clientY - rect.top,
      width: rect.width,
      height: rect.height,
    };
    head.setPointerCapture?.(ev.pointerId);
  });

  head.addEventListener('pointermove', ev => {
    if (!dragState || ev.pointerId !== dragState.pointerId) return;
    const maxL = Math.max(8, window.innerWidth - dragState.width - 8);
    const maxT = Math.max(40, window.innerHeight - dragState.height - 8);
    const nextL = Math.max(8, Math.min(maxL, ev.clientX - dragState.offsetX));
    const nextT = Math.max(40, Math.min(maxT, ev.clientY - dragState.offsetY));
    panel.style.left = `${nextL}px`;
    panel.style.top = `${nextT}px`;
  });

  const endDrag = ev => {
    if (dragState && ev.pointerId === dragState.pointerId) {
      dragState = null;
    }
  };
  head.addEventListener('pointerup', endDrag);
  head.addEventListener('pointercancel', endDrag);

  // Backtick (`) toggle (non-colliding with chrome.js)
  window.addEventListener('keydown', ev => {
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    const el = document.activeElement;
    const inText =
      el &&
      (el.isContentEditable ||
        el.tagName === 'TEXTAREA' ||
        el.tagName === 'SELECT' ||
        (el.tagName === 'INPUT' && !['range', 'color', 'checkbox', 'button'].includes((el.type || '').toLowerCase())));
    if (inText) return;
    if (ev.key === '`') {
      ev.preventDefault();
      setOpen(!isOpen);
    } else if (ev.key === 'Escape' && isOpen && panel.contains(document.activeElement)) {
      ev.preventDefault();
      ev.stopPropagation();
      setOpen(false);
    }
  });

  // Sync theme tab and trigger bar clearance with store
  store.subscribe(ev => {
    if (ev.type === 'ui') {
      triggerBtn.classList.toggle('bar-hidden', !store.ui.controlsVisible);
    }
    if ((ev.type === 'view' || ev.type === 'load') && store.doc) {
      const nextMode = store.doc.view.twilight ? 'twilight' : 'light';
      if (nextMode !== activeMode) {
        setMode(nextMode, { syncView: false });
      }
    }
  });

  triggerBtn.classList.toggle('bar-hidden', !store.ui.controlsVisible);
  syncControls();
}
