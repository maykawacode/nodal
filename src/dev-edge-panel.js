// TEMPORARY isolated developer helper for live-tweaking single-line directional
// gradients, contrast/saturation curves, and compressed edge label visuals.
// Removal footprint: delete this file, remove its entry in build.py, and remove
// the 2-line import/call in main.js.

import { PHYSICS_DEFAULTS } from './config.js';
import { EDGE_VISUAL_CONFIG } from './visuals.js';

export function mountDevEdgePanel(store, canvasCtrl) {
  if (typeof document === 'undefined') return null;

  const defaults = { ...EDGE_VISUAL_CONFIG };
  const physDefaults = {
    springStretch: PHYSICS_DEFAULTS.springStretch,
    minLen: PHYSICS_DEFAULTS.minLen,
    activeStiffness: PHYSICS_DEFAULTS.activeStiffness,
    zeroStiffness: PHYSICS_DEFAULTS.zeroStiffness,
    zeroLenMultiplier: PHYSICS_DEFAULTS.zeroLenMultiplier,
  };
  let isOpen = false;
  let dragState = null;
  let copyTimer = null;

  const applyPhysicsParam = (key, val) => {
    const p = store.physics;
    if (!p) return;
    p[key] = val;
    if (store.doc) {
      p.refreshSprings(store.doc.edges, { wakeAlpha: 0.9 });
    }
    canvasCtrl.requestRender();
  };

  const styleEl = document.createElement('style');
  styleEl.textContent = `
    .dev-edge-trigger {
      position: fixed;
      right: 108px;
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
    .dev-edge-trigger:hover, .dev-edge-trigger.active { opacity: 1; }
    .dev-edge-trigger.active {
      background: var(--active-bg);
      color: var(--active-fg);
      border-color: var(--active-bg);
    }
    .dev-edge-trigger.bar-hidden { bottom: 12px; }

    .dev-edge-panel {
      position: fixed;
      top: 48px;
      right: 300px;
      width: 288px;
      max-height: calc(100vh - 96px);
      display: flex;
      flex-direction: column;
      z-index: 58;
      overflow: hidden;
    }
    .dev-edge-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 10px;
      border-bottom: 1px solid var(--border);
      cursor: grab;
    }
    .dev-edge-head:active { cursor: grabbing; }
    .dev-edge-title {
      font-size: 10.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }
    .dev-edge-close {
      background: none;
      border: none;
      color: var(--fg-muted);
      font-size: 15px;
      line-height: 1;
      cursor: pointer;
      padding: 0 3px;
    }
    .dev-edge-close:hover { color: var(--fg); }
    .dev-edge-body {
      padding: 8px 10px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .dev-edge-group {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .dev-edge-group-title {
      font-size: 9.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--fg-muted);
      padding-bottom: 2px;
      border-bottom: 1px solid var(--border);
    }
    .dev-edge-row {
      display: grid;
      grid-template-columns: 86px 1fr 42px;
      align-items: center;
      gap: 6px;
      font-size: 10.5px;
    }
    .dev-edge-row.is-select {
      grid-template-columns: 86px 1fr;
    }
    .dev-edge-row label {
      color: var(--fg);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .dev-edge-row input[type="range"] {
      width: 100%;
      margin: 0;
      accent-color: var(--active-bg);
      cursor: pointer;
    }
    .dev-edge-row input[type="color"] {
      width: 100%;
      height: 20px;
      padding: 1px;
      border: 1px solid var(--border-strong);
      border-radius: 3px;
      background: var(--bg-input);
      cursor: pointer;
    }
    .dev-edge-row select {
      width: 100%;
      height: 22px;
      padding: 0 5px;
      font-size: 10.5px;
      font-family: var(--font-mono);
      background: var(--bg-input);
      color: var(--fg);
      border: 1px solid var(--border-strong);
      border-radius: 3px;
      cursor: pointer;
    }
    .dev-edge-val {
      text-align: right;
      font-size: 10px;
      color: var(--fg-muted);
      font-variant-numeric: tabular-nums;
    }
    .dev-edge-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 8px 10px;
      border-top: 1px solid var(--border);
    }
    @media print {
      .dev-edge-trigger, .dev-edge-panel { display: none !important; }
    }
  `;
  document.head.appendChild(styleEl);

  const triggerBtn = document.createElement('button');
  triggerBtn.type = 'button';
  triggerBtn.className = 'dev-edge-trigger';
  triggerBtn.textContent = 'Dev Edges';
  triggerBtn.title = 'Toggle Edge Direction & Label Tweaker';
  document.body.appendChild(triggerBtn);

  const panel = document.createElement('aside');
  panel.className = 'surface-card dev-edge-panel hidden';
  panel.setAttribute('aria-label', 'Developer Edge Visuals Tweaker');

  const head = document.createElement('div');
  head.className = 'dev-edge-head';
  const titleEl = document.createElement('span');
  titleEl.className = 'dev-edge-title';
  titleEl.textContent = 'Dev · Edge Direction & Labels';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'dev-edge-close';
  closeBtn.textContent = '×';
  closeBtn.setAttribute('aria-label', 'Close edge visuals popover');
  head.append(titleEl, closeBtn);

  const body = document.createElement('div');
  body.className = 'dev-edge-body';

  const isTwilight = () => Boolean(store.doc?.view?.twilight);

  const GROUPS = [
    {
      title: 'Link Color & Direction',
      fields: [
        {
          key: 'linkColor',
          label: 'Link color',
          type: 'color',
          get: () => (isTwilight() ? EDGE_VISUAL_CONFIG.linkColorTwilight : EDGE_VISUAL_CONFIG.linkColorLight),
          set: v => {
            if (isTwilight()) EDGE_VISUAL_CONFIG.linkColorTwilight = v;
            else EDGE_VISUAL_CONFIG.linkColorLight = v;
          },
          fmt: v => String(v).toUpperCase(),
        },
        {
          key: 'focusColorMode',
          label: 'Focus color',
          type: 'select',
          options: [
            ['node', 'Focused node'],
            ['link', 'Link color'],
          ],
        },
        {
          key: 'gradientPolarity',
          label: 'Strong end',
          type: 'select',
          options: [
            ['source', 'Emitter (A)'],
            ['target', 'Target (B)'],
          ],
        },
        {
          key: 'directionalWidthMode',
          label: 'Line width',
          type: 'select',
          options: [
            ['max', 'Max(ab, ba)'],
            ['average', 'Average'],
          ],
        },
        {
          key: 'defaultSat',
          label: 'Default Sat',
          type: 'range',
          min: 0.0,
          max: 1.0,
          step: 0.02,
          fmt: v => v.toFixed(2),
        },
        {
          key: 'defaultAlpha',
          label: 'Default α',
          type: 'range',
          min: 0.1,
          max: 0.9,
          step: 0.02,
          get: () => (isTwilight() ? EDGE_VISUAL_CONFIG.defaultAlphaTwilight : EDGE_VISUAL_CONFIG.defaultAlphaLight),
          set: v => {
            if (isTwilight()) EDGE_VISUAL_CONFIG.defaultAlphaTwilight = v;
            else EDGE_VISUAL_CONFIG.defaultAlphaLight = v;
          },
          fmt: v => v.toFixed(2),
        },
        {
          key: 'weakSat',
          label: 'Weak Sat',
          type: 'range',
          min: 0.0,
          max: 0.8,
          step: 0.02,
          fmt: v => v.toFixed(2),
        },
        {
          key: 'weakAlpha',
          label: 'Weak α',
          type: 'range',
          min: 0.0,
          max: 0.4,
          step: 0.01,
          fmt: v => v.toFixed(2),
        },
        {
          key: 'focusSat',
          label: 'Focus Sat',
          type: 'range',
          min: 0.5,
          max: 1.0,
          step: 0.02,
          fmt: v => v.toFixed(2),
        },
        {
          key: 'focusAlpha',
          label: 'Focus α',
          type: 'range',
          min: 0.4,
          max: 1.0,
          step: 0.02,
          fmt: v => v.toFixed(2),
        },
        {
          key: 'focusContrastBoost',
          label: 'Focus Depth',
          type: 'range',
          min: 0.0,
          max: 0.35,
          step: 0.02,
          fmt: v => v.toFixed(2),
        },
      ],
    },
    {
      title: 'Edge Weight Scaling',
      fields: [
        {
          key: 'edgeWeightCurve',
          label: 'Curve (γ)',
          type: 'range',
          min: 0.5,
          max: 4.0,
          step: 0.1,
          fmt: v => v.toFixed(1),
        },
        {
          key: 'minEdgeWeight',
          label: 'Min weight',
          type: 'range',
          min: 0.2,
          max: 4.0,
          step: 0.1,
          fmt: v => `${v.toFixed(1)}px`,
        },
        {
          key: 'maxEdgeWeight',
          label: 'Max weight',
          type: 'range',
          min: 4.0,
          max: 24.0,
          step: 0.5,
          fmt: v => `${v.toFixed(1)}px`,
        },
        {
          key: 'edgeScoreAlpha',
          label: 'Score → α',
          type: 'range',
          min: 0.0,
          max: 1.0,
          step: 0.05,
          fmt: v => v.toFixed(2),
        },
      ],
    },
    {
      title: 'Weak-Side Chevron',
      fields: [
        {
          key: 'chevronWidthScale',
          label: 'Edge width ×',
          type: 'range',
          min: 0,
          max: 2.0,
          step: 0.1,
          fmt: v => `${v.toFixed(1)}×`,
        },
        {
          key: 'chevronMinSpan',
          label: 'Min width',
          type: 'range',
          min: 0,
          max: 10,
          step: 0.5,
          fmt: v => `${v.toFixed(1)}px`,
        },
        {
          key: 'chevronWidth',
          label: 'Stroke',
          type: 'range',
          min: 0.6,
          max: 3.0,
          step: 0.1,
          fmt: v => `${v.toFixed(1)}px`,
        },
        {
          key: 'chevronGap',
          label: 'Rim gap',
          type: 'range',
          min: 0,
          max: 12,
          step: 0.5,
          fmt: v => `${v.toFixed(1)}px`,
        },
      ],
    },
    {
      title: 'Edge Labels',
      fields: [
        {
          key: 'edgeLabelVisibility',
          label: 'Visibility',
          type: 'select',
          options: [
            ['auto', 'Auto (≤28)'],
            ['focus', 'Focus only'],
            ['all', 'Always'],
            ['off', 'Off'],
          ],
        },
        {
          key: 'edgeLabelAlign',
          label: 'Alignment',
          type: 'select',
          options: [
            ['edge', 'Along edge'],
            ['horizontal', 'Horizontal'],
          ],
        },
        {
          key: 'edgeLabelOffset',
          label: 'Line offset',
          type: 'range',
          min: 0,
          max: 14,
          step: 1,
          fmt: v => `${Math.round(v)}px`,
        },
        {
          key: 'edgeLabelTruncate',
          label: 'Ellipsis',
          type: 'select',
          options: [
            ['end', 'End (abc…)'],
            ['middle', 'Middle (a…z)'],
          ],
        },
        {
          key: 'edgeLabelMaxChars',
          label: 'Max chars',
          type: 'range',
          min: 8,
          max: 40,
          step: 1,
          fmt: v => `${Math.round(v)}`,
        },
        {
          key: 'edgeLabelBackdrop',
          label: 'Backdrop',
          type: 'select',
          options: [
            ['halo', 'Halo'],
            ['pill', 'Pill'],
            ['none', 'None'],
          ],
        },
        {
          key: 'edgeLabelFontSize',
          label: 'Font size',
          type: 'range',
          min: 8,
          max: 14,
          step: 0.5,
          fmt: v => `${v.toFixed(1)}px`,
        },
        {
          key: 'edgeLabelMinSpanPx',
          label: 'Min span',
          type: 'range',
          min: 0,
          max: 120,
          step: 4,
          fmt: v => `${Math.round(v)}px`,
        },
      ],
    },
    {
      title: 'Spring Physics',
      fields: [
        {
          key: 'springStretch',
          label: 'Stretch',
          type: 'range',
          min: 0.5,
          max: 3.5,
          step: 0.05,
          get: () => store.physics?.springStretch ?? PHYSICS_DEFAULTS.springStretch,
          set: v => applyPhysicsParam('springStretch', v),
          fmt: v => `${v.toFixed(2)}×`,
        },
        {
          key: 'minLen',
          label: 'Min length',
          type: 'range',
          min: 20,
          max: 260,
          step: 5,
          get: () => store.physics?.minLen ?? PHYSICS_DEFAULTS.minLen,
          set: v => applyPhysicsParam('minLen', v),
          fmt: v => `${Math.round(v)}px`,
        },
        {
          key: 'activeStiffness',
          label: 'Link pull',
          type: 'range',
          min: 0.002,
          max: 0.05,
          step: 0.001,
          get: () => store.physics?.activeStiffness ?? PHYSICS_DEFAULTS.activeStiffness,
          set: v => applyPhysicsParam('activeStiffness', v),
          fmt: v => v.toFixed(3),
        },
        {
          key: 'zeroStiffness',
          label: 'Zero push',
          type: 'range',
          min: 0.0002,
          max: 0.008,
          step: 0.0002,
          get: () => store.physics?.zeroStiffness ?? PHYSICS_DEFAULTS.zeroStiffness,
          set: v => applyPhysicsParam('zeroStiffness', v),
          fmt: v => v.toFixed(4),
        },
        {
          key: 'zeroLenMultiplier',
          label: 'Zero reach',
          type: 'range',
          min: 1.0,
          max: 3.0,
          step: 0.1,
          get: () => store.physics?.zeroLenMultiplier ?? PHYSICS_DEFAULTS.zeroLenMultiplier,
          set: v => applyPhysicsParam('zeroLenMultiplier', v),
          fmt: v => `${v.toFixed(1)}×`,
        },
        {
          key: 'physicsCoupling',
          label: 'Spring rule',
          type: 'select',
          options: [
            ['average', 'Average (zero-jolt)'],
            ['max', 'Max(ab, ba)'],
          ],
          onChange: v => {
            if (store.doc) store.setSymmetryMode(v);
          },
        },
      ],
    },
  ];

  const controls = [];

  for (const group of GROUPS) {
    const gEl = document.createElement('div');
    gEl.className = 'dev-edge-group';
    const gTitle = document.createElement('div');
    gTitle.className = 'dev-edge-group-title';
    gTitle.textContent = group.title;
    gEl.appendChild(gTitle);

    for (const f of group.fields) {
      const row = document.createElement('div');
      row.className = 'dev-edge-row' + (f.type === 'select' ? ' is-select' : '');
      const lbl = document.createElement('label');
      lbl.textContent = f.label;
      row.appendChild(lbl);

      if (f.type === 'select') {
        const sel = document.createElement('select');
        for (const [val, text] of f.options) {
          const opt = document.createElement('option');
          opt.value = val;
          opt.textContent = text;
          sel.appendChild(opt);
        }
        sel.addEventListener('change', () => {
          EDGE_VISUAL_CONFIG[f.key] = sel.value;
          if (f.onChange) f.onChange(sel.value);
          canvasCtrl.requestRender();
        });
        row.appendChild(sel);
        controls.push({ field: f, input: sel, valEl: null });
      } else if (f.type === 'color') {
        const inp = document.createElement('input');
        inp.type = 'color';
        const valEl = document.createElement('span');
        valEl.className = 'dev-edge-val';
        inp.addEventListener('input', () => {
          if (f.set) f.set(inp.value);
          else EDGE_VISUAL_CONFIG[f.key] = inp.value;
          valEl.textContent = f.fmt(inp.value);
          canvasCtrl.requestRender();
        });
        row.append(inp, valEl);
        controls.push({ field: f, input: inp, valEl });
      } else {
        const inp = document.createElement('input');
        inp.type = 'range';
        inp.min = String(f.min);
        inp.max = String(f.max);
        inp.step = String(f.step);
        const valEl = document.createElement('span');
        valEl.className = 'dev-edge-val';
        inp.addEventListener('input', () => {
          const v = Number(inp.value);
          if (f.set) f.set(v);
          else EDGE_VISUAL_CONFIG[f.key] = v;
          valEl.textContent = f.fmt(v);
          canvasCtrl.requestRender();
        });
        row.append(inp, valEl);
        controls.push({ field: f, input: inp, valEl });
      }
      gEl.appendChild(row);
    }
    body.appendChild(gEl);
  }

  const foot = document.createElement('div');
  foot.className = 'dev-edge-foot';
  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'btn btn-sm';
  resetBtn.textContent = 'Reset';
  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'btn btn-sm btn-primary';
  copyBtn.textContent = 'Copy Config';
  foot.append(resetBtn, copyBtn);

  panel.append(head, body, foot);
  document.body.appendChild(panel);

  function syncControls() {
    for (const c of controls) {
      const val = c.field.get ? c.field.get() : EDGE_VISUAL_CONFIG[c.field.key];
      c.input.value = String(val);
      if (c.valEl) {
        c.valEl.textContent = c.field.type === 'color' ? c.field.fmt(val) : c.field.fmt(Number(val));
      }
    }
  }

  function setOpen(next) {
    isOpen = Boolean(next);
    panel.classList.toggle('hidden', !isOpen);
    triggerBtn.classList.toggle('active', isOpen);
    if (isOpen) syncControls();
  }

  triggerBtn.addEventListener('click', () => setOpen(!isOpen));
  closeBtn.addEventListener('click', () => setOpen(false));

  resetBtn.addEventListener('click', () => {
    Object.assign(EDGE_VISUAL_CONFIG, defaults);
    if (store.physics) {
      Object.assign(store.physics, physDefaults);
      if (store.doc) store.physics.refreshSprings(store.doc.edges, { wakeAlpha: 0.9 });
    }
    if (store.doc && store.doc.symmetryMode !== defaults.physicsCoupling) {
      store.setSymmetryMode(defaults.physicsCoupling);
    }
    syncControls();
    canvasCtrl.requestRender();
  });

  copyBtn.addEventListener('click', async () => {
    const p = store.physics;
    const physSnap = p
      ? {
          springStretch: p.springStretch,
          minLen: p.minLen,
          activeStiffness: p.activeStiffness,
          zeroStiffness: p.zeroStiffness,
          zeroLenMultiplier: p.zeroLenMultiplier,
        }
      : physDefaults;
    const snippet =
      `export const EDGE_VISUAL_CONFIG = ${JSON.stringify(EDGE_VISUAL_CONFIG, null, 2)};\n\n` +
      `// Tuned physics:\nconst PHYSICS_TUNING = ${JSON.stringify(physSnap, null, 2)};`;
    try {
      await navigator.clipboard?.writeText(snippet);
      copyBtn.textContent = 'Copied!';
    } catch {
      copyBtn.textContent = 'See Console';
      console.log(snippet);
    }
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => { copyBtn.textContent = 'Copy Config'; }, 1400);
  });

  // Draggable header
  head.addEventListener('pointerdown', ev => {
    if (ev.target.closest('button')) return;
    const rect = panel.getBoundingClientRect();
    dragState = { dx: ev.clientX - rect.left, dy: ev.clientY - rect.top };
    panel.style.right = 'auto';
    panel.style.left = `${rect.left}px`;
    panel.style.top = `${rect.top}px`;
    head.setPointerCapture?.(ev.pointerId);
  });
  head.addEventListener('pointermove', ev => {
    if (!dragState) return;
    const maxL = Math.max(8, window.innerWidth - panel.offsetWidth - 8);
    const maxT = Math.max(40, window.innerHeight - panel.offsetHeight - 8);
    panel.style.left = `${Math.max(8, Math.min(maxL, ev.clientX - dragState.dx))}px`;
    panel.style.top = `${Math.max(40, Math.min(maxT, ev.clientY - dragState.dy))}px`;
  });
  head.addEventListener('pointerup', () => { dragState = null; });

  store.subscribe(ev => {
    if (ev.type === 'ui') {
      triggerBtn.classList.toggle('bar-hidden', !store.ui.controlsVisible);
    } else if (ev.type === 'view' || ev.type === 'load') {
      if (isOpen) syncControls();
    }
  });

  syncControls();
  return { setOpen };
}
