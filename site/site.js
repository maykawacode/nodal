// Nodal landing-page live spring preview (zero dependencies, local-only).
// Renders a 17-node slice of the built-in Kitchen Staples (Directed) set
// using Nodal's cerulean -> indigo -> plum -> tangerine palette and live springs.

(function () {
  'use strict';

  const svg = document.getElementById('stage');
  if (!svg) return;

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const W = 760;
  const H = 500;
  const PAD = 32;

  const RAMP = [
    [0.0, [118, 184, 220]],  // #76B8DC sky cerulean
    [0.36, [141, 162, 234]], // #8DA2EA periwinkle indigo
    [0.70, [212, 142, 192]], // #D48EC0 orchid plum
    [1.0, [244, 157, 98]],   // #F49D62 warm tangerine
  ];

  function rampHex(t) {
    const c = Math.max(0, Math.min(1, t));
    for (let i = 0; i < RAMP.length - 1; i++) {
      const [t0, rgb0] = RAMP[i];
      const [t1, rgb1] = RAMP[i + 1];
      if (c <= t1) {
        const f = t1 > t0 ? (c - t0) / (t1 - t0) : 0;
        const r = Math.round(rgb0[0] + (rgb1[0] - rgb0[0]) * f);
        const g = Math.round(rgb0[1] + (rgb1[1] - rgb0[1]) * f);
        const b = Math.round(rgb0[2] + (rgb1[2] - rgb0[2]) * f);
        return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
      }
    }
    return '#F49D62';
  }

  // 17 nodes with strongly varied sizes (r = 10 to r = 46)
  const NODES = [
    { id: 'espresso',  label: 'Espresso',  x: 84,  y: 122, r: 10 },
    { id: 'cinnamon',  label: 'Cinnamon',  x: 152, y: 74,  r: 15 },
    { id: 'vanilla',   label: 'Vanilla',   x: 76,  y: 226, r: 12 },
    { id: 'milk',      label: 'Milk',      x: 180, y: 168, r: 26 },
    { id: 'oats',      label: 'Oats',      x: 146, y: 304, r: 21 },
    { id: 'yogurt',    label: 'Yogurt',    x: 244, y: 236, r: 25 },
    { id: 'berries',   label: 'Berries',   x: 216, y: 374, r: 17 },
    { id: 'honey',     label: 'Honey',     x: 264, y: 126, r: 30 },
    { id: 'butter',    label: 'Butter',    x: 372, y: 174, r: 40 },
    { id: 'lemon',     label: 'Lemon',     x: 368, y: 320, r: 27 },
    { id: 'sourdough', label: 'Sourdough', x: 444, y: 92,  r: 15 },
    { id: 'oliveoil',  label: 'Olive Oil', x: 522, y: 218, r: 46 },
    { id: 'garlic',    label: 'Garlic',    x: 534, y: 368, r: 36 },
    { id: 'tomatoes',  label: 'Tomatoes',  x: 654, y: 294, r: 31 },
    { id: 'basil',     label: 'Basil',     x: 644, y: 162, r: 20 },
    { id: 'rosemary',  label: 'Rosemary',  x: 686, y: 402, r: 11 },
    { id: 'salt',      label: 'Salt',      x: 472, y: 442, r: 14 },
  ];

  const byId = Object.fromEntries(NODES.map((n, i) => [n.id, i]));
  const minR = Math.min(...NODES.map(n => n.r));
  const maxR = Math.max(...NODES.map(n => n.r));
  NODES.forEach(n => {
    n.imp = (n.r - minR) / (maxR - minR);
    n.color = rampHex(n.imp);
    n.hx = n.x;
    n.hy = n.y;
    n.vx = 0;
    n.vy = 0;
  });

  // Mixed symmetric (dir: 0) and directed (dir: 1 means a -> b) links from Kitchen Staples (Directed)
  const EDGES = [
    // Morning cluster
    { a: 'milk',      b: 'espresso',  w: 0.90, dir: 0 },
    { a: 'cinnamon',  b: 'espresso',  w: 0.40, dir: 1 },
    { a: 'vanilla',   b: 'espresso',  w: 0.42, dir: 1 },
    { a: 'vanilla',   b: 'milk',      w: 0.55, dir: 0 },
    { a: 'milk',      b: 'oats',      w: 0.80, dir: 1 },
    { a: 'milk',      b: 'yogurt',    w: 0.62, dir: 1 },
    { a: 'milk',      b: 'honey',     w: 0.52, dir: 0 },
    { a: 'cinnamon',  b: 'honey',     w: 0.60, dir: 0 },
    { a: 'honey',     b: 'yogurt',    w: 0.88, dir: 1, label: 'balances tangy' },
    { a: 'honey',     b: 'oats',      w: 0.78, dir: 1 },
    { a: 'yogurt',    b: 'oats',      w: 0.80, dir: 0 },
    { a: 'berries',   b: 'oats',      w: 0.82, dir: 0 },
    { a: 'berries',   b: 'yogurt',    w: 0.92, dir: 0 },
    { a: 'vanilla',   b: 'berries',   w: 0.48, dir: 1 },

    // Bridges
    { a: 'honey',     b: 'butter',    w: 0.48, dir: 0 },
    { a: 'milk',      b: 'butter',    w: 0.68, dir: 0 },
    { a: 'butter',    b: 'sourdough', w: 0.88, dir: 1, label: 'melts into crust' },
    { a: 'oliveoil',  b: 'sourdough', w: 0.72, dir: 1 },
    { a: 'butter',    b: 'lemon',     w: 0.55, dir: 0 },
    { a: 'garlic',    b: 'butter',    w: 0.68, dir: 1 },
    { a: 'lemon',     b: 'yogurt',    w: 0.45, dir: 1, label: 'sharpens' },
    { a: 'lemon',     b: 'berries',   w: 0.60, dir: 1, label: 'lifts acidity' },
    { a: 'lemon',     b: 'oliveoil',  w: 0.82, dir: 0, label: 'emulsifies' },
    { a: 'lemon',     b: 'garlic',    w: 0.60, dir: 0 },

    // Savory cluster
    { a: 'oliveoil',  b: 'garlic',    w: 0.95, dir: 0, label: 'aromatic base' },
    { a: 'oliveoil',  b: 'tomatoes',  w: 0.88, dir: 0 },
    { a: 'oliveoil',  b: 'basil',     w: 0.80, dir: 1, label: 'pesto carrier' },
    { a: 'garlic',    b: 'tomatoes',  w: 0.88, dir: 0 },
    { a: 'garlic',    b: 'basil',     w: 0.68, dir: 0 },
    { a: 'basil',     b: 'tomatoes',  w: 0.92, dir: 1 },
    { a: 'rosemary',  b: 'garlic',    w: 0.74, dir: 0 },
    { a: 'rosemary',  b: 'tomatoes',  w: 0.42, dir: 1 },
    { a: 'salt',      b: 'garlic',    w: 0.72, dir: 0 },
    { a: 'salt',      b: 'tomatoes',  w: 0.75, dir: 1 },
    { a: 'salt',      b: 'lemon',     w: 0.55, dir: 0 },
  ].map(e => {
    const ai = byId[e.a];
    const bi = byId[e.b];
    const rest = Math.hypot(NODES[bi].hx - NODES[ai].hx, NODES[bi].hy - NODES[ai].hy);
    return { ai, bi, w: e.w, dir: e.dir, label: e.label || '', rest };
  });

  function el(tag, attrs) {
    const node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    }
    return node;
  }

  const defs = el('defs');
  const edgeLayer = el('g');
  const chevronLayer = el('g', {
    fill: 'none',
    stroke: '#FFFFFF',
    'stroke-width': '1.4',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  });
  const nodeLayer = el('g');
  const edgeLabelLayer = el('g', {
    'font-family': '-apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif',
    'font-size': '10.5',
    fill: '#141414',
    'text-anchor': 'middle',
    style: 'paint-order: stroke; stroke: rgba(255,255,255,0.82); stroke-width: 3.5px; stroke-linejoin: round; pointer-events: none;',
  });
  const nodeLabelLayer = el('g', {
    'font-family': '-apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif',
    fill: '#141414',
    'text-anchor': 'middle',
    style: 'paint-order: stroke; stroke: rgba(255,255,255,0.72); stroke-width: 2.5px; stroke-linejoin: round; pointer-events: none;',
  });

  svg.append(defs, edgeLayer, chevronLayer, nodeLayer, edgeLabelLayer, nodeLabelLayer);

  const edgeEls = EDGES.map((e, idx) => {
    const gid = `eg-${idx}`;
    const grad = el('linearGradient', { id: gid, gradientUnits: 'userSpaceOnUse' });
    grad.append(
      el('stop', { offset: '0%', 'stop-color': NODES[e.ai].color }),
      el('stop', { offset: '100%', 'stop-color': NODES[e.bi].color }),
    );
    defs.append(grad);

    const width = 1.6 + Math.pow(e.w, 1.1) * 9.5;
    const line = el('line', {
      'stroke-width': width.toFixed(2),
      'stroke-linecap': 'round',
      stroke: `url(#${gid})`,
    });
    edgeLayer.append(line);

    let chev = null;
    if (e.dir) {
      chev = el('g');
      chev.append(
        el('polyline', { points: '-3,-3.8 2,0 -3,3.8' }),
        el('polyline', { points: '2,-3.8 7,0 2,3.8' }),
      );
      chevronLayer.append(chev);
    }

    let lbl = null;
    if (e.label) {
      lbl = el('text');
      lbl.textContent = e.label;
      edgeLabelLayer.append(lbl);
    }
    return { grad, line, chev, lbl, gid };
  });

  const nodeEls = NODES.map((n, idx) => {
    const circle = el('circle', {
      r: n.r,
      fill: n.color,
      class: 'node-hit',
      'data-idx': idx,
    });
    nodeLayer.append(circle);

    const lbl = el('text', {
      'font-size': n.r >= 32 ? '13.5' : (n.r >= 20 ? '12.5' : '11'),
    });
    lbl.textContent = n.label;
    nodeLabelLayer.append(lbl);
    return { circle, lbl };
  });

  // Interaction & gentle auto-stretch state
  const LEMON_IDX = byId.lemon;
  const BUTTER_IDX = byId.butter;
  let dragIdx = -1;
  let hoverIdx = -1;
  let userInteracted = false;

  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const startTime = performance.now();

  function activeFocusIndex(now) {
    if (dragIdx >= 0) return dragIdx;
    if (hoverIdx >= 0) return hoverIdx;
    if (reducedMotion || userInteracted) return LEMON_IDX;
    const cycle = ((now - startTime) / 1000) % 14;
    if (cycle < 7) return LEMON_IDX;
    return BUTTER_IDX;
  }

  function smoothstep(a, b, x) {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  }

  function autoAnchor(now) {
    if (reducedMotion || userInteracted || dragIdx >= 0) return null;
    const t = ((now - startTime) / 1000) % 14;
    // First half: gently pull Lemon outward and let it ease back
    if (t < 7) {
      const k = smoothstep(0.9, 3.0, t) * (1 - smoothstep(4.3, 6.4, t));
      return { idx: LEMON_IDX, x: NODES[LEMON_IDX].hx - 48 * k, y: NODES[LEMON_IDX].hy + 44 * k, active: k > 0.02 };
    }
    // Second half: gently pull Butter upward-left and ease back
    const u = t - 7;
    const k = smoothstep(0.9, 3.0, u) * (1 - smoothstep(4.3, 6.4, u));
    return { idx: BUTTER_IDX, x: NODES[BUTTER_IDX].hx - 42 * k, y: NODES[BUTTER_IDX].hy - 34 * k, active: k > 0.02 };
  }

  function stepPhysics(anchor) {
    const nCount = NODES.length;
    const fx = new Float64Array(nCount);
    const fy = new Float64Array(nCount);

    // Soft home anchor keeps the overall composition balanced while springs stretch
    for (let i = 0; i < nCount; i++) {
      const n = NODES[i];
      fx[i] += (n.hx - n.x) * 0.022;
      fy[i] += (n.hy - n.y) * 0.022;
    }

    // Spring links transmit pull across connected neighborhoods
    for (let i = 0; i < EDGES.length; i++) {
      const e = EDGES[i];
      const a = NODES[e.ai];
      const b = NODES[e.bi];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.hypot(dx, dy) || 1;
      const diff = (d - e.rest) / d;
      const k = 0.045 * (0.4 + e.w * 0.9);
      fx[e.ai] += dx * diff * k;
      fy[e.ai] += dy * diff * k;
      fx[e.bi] -= dx * diff * k;
      fy[e.bi] -= dy * diff * k;
    }

    // Mild non-overlap repulsion
    for (let i = 0; i < nCount; i++) {
      for (let j = i + 1; j < nCount; j++) {
        const a = NODES[i];
        const b = NODES[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 1;
        const minD = a.r + b.r + 18;
        if (d < minD) {
          const push = ((minD - d) / d) * 0.14;
          fx[i] -= dx * push;
          fy[i] -= dy * push;
          fx[j] += dx * push;
          fy[j] += dy * push;
        }
      }
    }

    for (let i = 0; i < nCount; i++) {
      const n = NODES[i];
      if (i === dragIdx) {
        n.vx = 0;
        n.vy = 0;
        continue;
      }
      if (anchor && i === anchor.idx) {
        n.x += (anchor.x - n.x) * 0.22;
        n.y += (anchor.y - n.y) * 0.22;
        n.vx = 0;
        n.vy = 0;
        continue;
      }
      n.vx = (n.vx + fx[i]) * 0.78;
      n.vy = (n.vy + fy[i]) * 0.78;
      n.x = Math.max(PAD + n.r, Math.min(W - PAD - n.r, n.x + n.vx));
      n.y = Math.max(PAD + n.r, Math.min(H - PAD - n.r, n.y + n.vy));
    }
  }

  function render(now) {
    const focusIdx = activeFocusIndex(now);
    const connected = new Set([focusIdx]);
    for (let i = 0; i < EDGES.length; i++) {
      const e = EDGES[i];
      if (e.ai === focusIdx) connected.add(e.bi);
      else if (e.bi === focusIdx) connected.add(e.ai);
    }

    for (let i = 0; i < EDGES.length; i++) {
      const e = EDGES[i];
      const a = NODES[e.ai];
      const b = NODES[e.bi];
      const ui = edgeEls[i];
      const isFocus = e.ai === focusIdx || e.bi === focusIdx;

      ui.grad.setAttribute('x1', a.x.toFixed(1));
      ui.grad.setAttribute('y1', a.y.toFixed(1));
      ui.grad.setAttribute('x2', b.x.toFixed(1));
      ui.grad.setAttribute('y2', b.y.toFixed(1));

      ui.line.setAttribute('x1', a.x.toFixed(1));
      ui.line.setAttribute('y1', a.y.toFixed(1));
      ui.line.setAttribute('x2', b.x.toFixed(1));
      ui.line.setAttribute('y2', b.y.toFixed(1));
      ui.line.setAttribute('stroke', isFocus ? `url(#${ui.gid})` : '#7D7A74');
      ui.line.setAttribute('opacity', isFocus ? '0.86' : '0.26');

      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const angleDeg = Math.atan2(dy, dx) * (180 / Math.PI);

      if (ui.chev) {
        const span = Math.max(0, len - a.r - b.r);
        if (span > 24) {
          const dist = a.r + span * 0.72;
          const cx = a.x + (dx / len) * dist;
          const cy = a.y + (dy / len) * dist;
          ui.chev.setAttribute('transform', `translate(${cx.toFixed(1)}, ${cy.toFixed(1)}) rotate(${angleDeg.toFixed(1)})`);
          ui.chev.setAttribute('opacity', isFocus ? '0.94' : '0.52');
        } else {
          ui.chev.setAttribute('opacity', '0');
        }
      }

      if (ui.lbl) {
        const mx = (a.x + b.x) * 0.5;
        const my = (a.y + b.y) * 0.5;
        let textDeg = angleDeg;
        if (textDeg > 90) textDeg -= 180;
        if (textDeg < -90) textDeg += 180;
        ui.lbl.setAttribute('transform', `translate(${mx.toFixed(1)}, ${(my - 2).toFixed(1)}) rotate(${textDeg.toFixed(1)})`);
        ui.lbl.setAttribute('opacity', isFocus ? '0.95' : '0.45');
      }
    }

    for (let i = 0; i < NODES.length; i++) {
      const n = NODES[i];
      const ui = nodeEls[i];
      const isMain = i === focusIdx;
      const inNeighborhood = connected.has(i);

      ui.circle.setAttribute('cx', n.x.toFixed(1));
      ui.circle.setAttribute('cy', n.y.toFixed(1));
      ui.circle.setAttribute('fill-opacity', inNeighborhood ? '0.90' : '0.52');
      ui.circle.setAttribute('stroke', isMain ? '#141414' : '#FFFFFF');
      ui.circle.setAttribute('stroke-width', isMain ? '1.6' : '1.5');
      ui.circle.setAttribute('stroke-opacity', isMain ? '1' : '0.85');

      ui.lbl.setAttribute('x', n.x.toFixed(1));
      ui.lbl.setAttribute('y', (n.y + 4).toFixed(1));
      ui.lbl.setAttribute('font-weight', isMain ? '600' : '400');
      ui.lbl.setAttribute('opacity', inNeighborhood ? '0.96' : '0.68');
    }
  }

  // Pointer interaction so visitors can pull nodes on the springs directly
  function svgPoint(evt) {
    const rect = svg.getBoundingClientRect();
    return {
      x: ((evt.clientX - rect.left) / rect.width) * W,
      y: ((evt.clientY - rect.top) / rect.height) * H,
    };
  }

  svg.addEventListener('pointerdown', (evt) => {
    const idxAttr = evt.target && evt.target.getAttribute && evt.target.getAttribute('data-idx');
    if (idxAttr == null) return;
    dragIdx = Number(idxAttr);
    userInteracted = true;
    svg.classList.add('is-dragging');
    svg.setPointerCapture(evt.pointerId);
  });

  svg.addEventListener('pointermove', (evt) => {
    if (dragIdx >= 0) {
      const pt = svgPoint(evt);
      const n = NODES[dragIdx];
      n.x = Math.max(PAD + n.r, Math.min(W - PAD - n.r, pt.x));
      n.y = Math.max(PAD + n.r, Math.min(H - PAD - n.r, pt.y));
      return;
    }
    const idxAttr = evt.target && evt.target.getAttribute && evt.target.getAttribute('data-idx');
    hoverIdx = idxAttr != null ? Number(idxAttr) : -1;
  });

  function endDrag() {
    if (dragIdx < 0) return;
    dragIdx = -1;
    svg.classList.remove('is-dragging');
  }
  svg.addEventListener('pointerup', endDrag);
  svg.addEventListener('pointercancel', endDrag);
  svg.addEventListener('pointerleave', () => {
    hoverIdx = -1;
  });

  render(startTime);

  if (!reducedMotion) {
    function tick(now) {
      stepPhysics(autoAnchor(now));
      render(now);
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }
})();
