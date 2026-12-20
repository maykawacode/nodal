// Landing-page demo: a slice of Kitchen Staples drawn by the app's own renderer and physics.
// Built into site/demo.js by build.py (not part of the app). Owns only the elements inside the demo figure.
import { computeGraphMetrics } from './graph.js';
import { createBlankDocument, updateEdgePair } from './document.js';
import { VerletEngine } from './physics.js';
import { CanvasRenderer } from './renderer.js';
import { LABEL_ZOOM_CONFIG, getNodeDiameter, hasCommittedFocus } from './visuals.js';

const ITEMS = ['Milk', 'Oats', 'Yogurt', 'Berries', 'Honey', 'Butter', 'Lemon', 'Sourdough',
  'Olive Oil', 'Garlic', 'Tomatoes', 'Basil'];

// From,To,Score[,Label]: the Kitchen Staples rows between these items, with only a few labels kept
const ROWS = `Milk,Oats,.85|Oats,Milk,.45|Honey,Oats,.85|Oats,Honey,.2|Yogurt,Oats,.8|Oats,Yogurt,.8|Berries,Oats,.85
Oats,Berries,.85|Butter,Oats,.4|Oats,Butter,.4|Honey,Yogurt,.9,balances tangy base|Yogurt,Honey,.3
Berries,Yogurt,.92|Yogurt,Berries,.92|Milk,Yogurt,.65|Yogurt,Milk,.2|Lemon,Yogurt,.4|Honey,Berries,.7
Berries,Honey,.3|Lemon,Berries,.6|Milk,Honey,.5|Honey,Milk,.5|Butter,Milk,.7|Milk,Butter,.7
Butter,Sourdough,.9,melts into warm crust|Garlic,Butter,.7|Butter,Garlic,.35|Lemon,Butter,.55|Butter,Lemon,.55
Honey,Butter,.45|Butter,Honey,.45|Olive Oil,Garlic,.95,classic aromatic base|Garlic,Olive Oil,.95
Olive Oil,Tomatoes,.88|Tomatoes,Olive Oil,.88|Olive Oil,Basil,.82|Basil,Olive Oil,.45|Olive Oil,Sourdough,.75
Sourdough,Olive Oil,.2|Lemon,Olive Oil,.82|Olive Oil,Lemon,.82|Garlic,Tomatoes,.88|Tomatoes,Garlic,.88
Garlic,Basil,.72|Basil,Garlic,.72|Garlic,Sourdough,.65|Lemon,Garlic,.6|Garlic,Lemon,.6
Basil,Tomatoes,.95,lifts sweet acidity|Tomatoes,Basil,.4|Tomatoes,Sourdough,.55|Sourdough,Tomatoes,.55
Lemon,Basil,.4|Honey,Sourdough,.45`;

// The tour, in seconds of a 19 s loop. It stops for good once the visitor touches the demo.
const LOOP_S = 19;
const STRENGTH_TOUR = 0.72; // how far the tour slides Link strength
const CAPTIONS = [
  [2.2, 'Link strength: slide it up and the weaker links drop away.'],
  [7.4, 'Double-click items to pin them and isolate their links.'],
  [11.6, 'Drag a pinned item and the network stretches with it.'],
  [16.6, null], // back to the default hint
];
// Where the pointer is at each moment ('a' and 'b' are the two items it pins); it glides between stops
const CURSOR_PATH = [[0, 'rest'], [1, 'rest'], [2.2, 'handle'], [6.6, 'handle'], [8, 'a'], [8.6, 'a'],
  [9.8, 'b'], [10.4, 'b'], [11.6, 'a'], [16, 'a'], [17.4, 'rest']];
// Button held down: the scrubber drag, two double-clicks, the stretch
const PRESSES = [[2.2, 6.6], [8.1, 8.2], [8.3, 8.4], [9.9, 10], [10.1, 10.2], [11.6, 16]];
const SCRUBBER_SPACE_PX = 34; // kept clear of the network at the bottom of the card

export function buildDemoDocument() {
  const doc = createBlankDocument('', ITEMS);
  for (const row of ROWS.split(/[|\n]/)) {
    const [from, to, score, label] = row.split(',');
    updateEdgePair(doc, ITEMS.indexOf(from), ITEMS.indexOf(to), { ab: Number(score), label });
  }
  return computeGraphMetrics(doc);
}

function startDemo(canvas, caption, track, cursor) {
  // Exaggerated for the small card: labels never shrink below 12 px
  LABEL_ZOOM_CONFIG.nodeMinPx = 12;
  LABEL_ZOOM_CONFIG.linkMinPx = 11;

  const doc = buildDemoDocument();
  const view = doc.view;
  const physics = new VerletEngine();
  const renderer = new CanvasRenderer(canvas);
  const runtime = { draggingIndex: -1, hoveredIndex: -1, animateIndex: -1, editorFocusIndex: -1, editorPairIndex: -1 };
  const handle = track.querySelector('.demo-handle');
  const valueText = track.parentElement.querySelector('.demo-value');
  const defaultCaption = caption.textContent;
  const pinA = ITEMS.indexOf('Olive Oil');
  const pinB = ITEMS.indexOf('Honey');

  physics.load(doc.nodes, doc.edges);
  for (let s = 0; s < 400 && !physics.isSleeping(); s++) physics.step();
  physics.recenter();

  let touring = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  let visible = true;
  let hoverMix = 0;
  let dimMix = 0;
  let pullFrom = null;
  let last = 0;
  let trackBox = { x: 0, y: 0, w: 1, h: 1 };
  const t0 = performance.now();

  const setPin = (i, on) => {
    doc.nodes[i].locked = on;
    physics.setNodeLock(i, on);
    if (!on) physics.wake();
  };
  const setStrength = v => {
    view.edgeLower = Math.round(Math.max(0, Math.min(1, v)) * 100) / 100;
    handle.style.left = `${view.edgeLower * 100}%`;
    valueText.textContent = view.edgeLower.toFixed(2);
    track.setAttribute('aria-valuenow', view.edgeLower.toFixed(2));
  };
  const toScreen = i => ({
    x: physics.x[i] * view.zoom + renderer.width / 2 + view.xpan,
    y: physics.y[i] * view.zoom + renderer.height / 2 + view.ypan,
  });

  // Camera target: the whole network, with room for labels and the scrubber
  const fit = () => {
    const b = physics.getBounds();
    const zoom = Math.min((renderer.width - 120) / (b.width + 60),
      (renderer.height - 70 - SCRUBBER_SPACE_PX) / (b.height + 60), 1.4);
    return { zoom, xpan: -b.cx * zoom, ypan: -b.cy * zoom - SCRUBBER_SPACE_PX / 2 };
  };
  const resize = () => {
    renderer.resize();
    const frame = canvas.getBoundingClientRect();
    const r = track.getBoundingClientRect();
    trackBox = { x: r.left - frame.left, y: r.top - frame.top, w: r.width, h: r.height };
    Object.assign(view, fit());
  };

  // The visitor's first touch ends the tour: pointer hidden, pins cleared, Link strength back to 0
  const takeOver = () => {
    if (!touring) return;
    touring = false;
    cursor.toggleAttribute('hidden', true); // SVG has no .hidden property
    setPin(pinA, false);
    setPin(pinB, false);
    pullFrom = null;
    setStrength(0);
    caption.textContent = defaultCaption;
  };

  function tour(t) {
    const s = ((t - t0) / 1000) % LOOP_S;
    const ease = (a, b) => { const k = Math.max(0, Math.min(1, (s - a) / (b - a))); return k * k * (3 - 2 * k); };
    setStrength(STRENGTH_TOUR * (ease(2.4, 3.8) - ease(5.2, 6.6)));
    if ((s >= 8.4 && s < 16.6) !== doc.nodes[pinA].locked) setPin(pinA, !doc.nodes[pinA].locked);
    if ((s >= 10.2 && s < 16.6) !== doc.nodes[pinB].locked) setPin(pinB, !doc.nodes[pinB].locked);

    // The stretch: pull Olive Oil straight out from the center, then set it back where it was pinned
    const pull = ease(11.8, 13.2) - ease(14.4, 16);
    if (pull > 0) {
      pullFrom ??= { x: physics.x[pinA], y: physics.y[pinA] };
      const len = Math.hypot(pullFrom.x, pullFrom.y) || 1;
      const reach = 0.22 * Math.min(renderer.width, renderer.height) / view.zoom;
      physics.setNodePosition(pinA, pullFrom.x * (1 + reach * pull / len), pullFrom.y * (1 + reach * pull / len));
      physics.wake();
    } else if (pullFrom) {
      physics.setNodePosition(pinA, pullFrom.x, pullFrom.y);
      pullFrom = null;
    }

    let text = defaultCaption;
    for (const [at, line] of CAPTIONS) if (s >= at) text = line || defaultCaption;
    if (caption.textContent !== text) caption.textContent = text;

    // The pointer glides between stops and follows whatever it is holding
    const stop = name => name === 'handle'
      ? { x: trackBox.x + view.edgeLower * trackBox.w, y: trackBox.y + trackBox.h / 2 }
      : name === 'rest' ? { x: renderer.width * 0.55, y: renderer.height * 0.72 }
        : toScreen(name === 'a' ? pinA : pinB);
    let k = CURSOR_PATH.length - 1;
    while (k > 0 && CURSOR_PATH[k][0] > s) k--;
    const [ta, from] = CURSOR_PATH[k];
    const [tb, to] = CURSOR_PATH[k + 1] || CURSOR_PATH[k];
    const p = stop(from);
    const q = stop(to);
    const m = tb > ta ? ease(ta, tb) : 0;
    cursor.style.transform = `translate(${p.x + (q.x - p.x) * m}px, ${p.y + (q.y - p.y) * m}px)`;
    cursor.style.opacity = String(ease(0, 0.6) - ease(17.4, 18.4));
    cursor.classList.toggle('is-pressed', PRESSES.some(([a, b]) => s >= a && s < b));
  }

  function frame(t) {
    requestAnimationFrame(frame);
    if (!visible) { last = 0; return; }
    const dt = last ? Math.min(50, t - last) : 16;
    last = t;
    if (touring) tour(t);
    const steps = Math.max(1, Math.round(dt / 16.7));
    for (let s = 0; s < steps && !physics.isSleeping(); s++) physics.step();

    // Same eases as the app: hover lights a neighborhood, pins and drags dim the rest
    const k = Math.min(1, dt / 110);
    hoverMix += ((runtime.hoveredIndex >= 0 ? 1 : 0) - hoverMix) * k;
    dimMix += ((hasCommittedFocus(doc, runtime, true) ? 1 : 0) - dimMix) * k;
    if (runtime.draggingIndex < 0 && !doc.nodes.some(n => n.locked)) {
      const f = fit();
      const c = 1 - Math.exp(-dt / 400);
      view.zoom += (f.zoom - view.zoom) * c;
      view.xpan += (f.xpan - view.xpan) * c;
      view.ypan += (f.ypan - view.ypan) * c;
    }
    renderer.draw(doc, physics, runtime, { hoverMix, focusDimMix: dimMix });
  }

  // Items: drag to move, double-click to pin or unpin (as in the app)
  const pointAt = e => {
    const r = canvas.getBoundingClientRect();
    return { sx: e.clientX - r.left, sy: e.clientY - r.top };
  };
  const hit = e => { const { sx, sy } = pointAt(e); return renderer.hitTest(sx, sy, doc, physics); };
  canvas.addEventListener('pointerdown', e => {
    takeOver();
    const i = hit(e);
    if (i < 0) return;
    runtime.draggingIndex = i;
    physics.setNodeLock(i, true);
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add('is-dragging');
  });
  canvas.addEventListener('pointermove', e => {
    const i = runtime.draggingIndex;
    if (i < 0) {
      runtime.hoveredIndex = hit(e);
      canvas.classList.toggle('is-over', runtime.hoveredIndex >= 0);
      return;
    }
    // Keep the dragged item wholly inside the card
    const { sx, sy } = pointAt(e);
    const r = getNodeDiameter(doc.nodes[i], view) * 0.5 * view.zoom + 4;
    const w = renderer.screenToWorld(
      Math.max(r, Math.min(renderer.width - r, sx)), Math.max(r, Math.min(renderer.height - r, sy)), view);
    physics.setNodePosition(i, w.x, w.y);
    physics.wake();
  });
  const release = () => {
    const i = runtime.draggingIndex;
    if (i < 0) return;
    runtime.draggingIndex = -1;
    physics.setNodeLock(i, doc.nodes[i].locked);
    physics.wake();
    canvas.classList.remove('is-dragging');
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('lostpointercapture', release);
  canvas.addEventListener('pointerleave', () => { runtime.hoveredIndex = -1; });
  canvas.addEventListener('dblclick', e => {
    const i = hit(e);
    if (i >= 0) setPin(i, !doc.nodes[i].locked);
  });

  // Link strength scrubber: drag, click, or arrow keys
  const scrubTo = e => setStrength((e.clientX - track.getBoundingClientRect().left) / trackBox.w);
  track.addEventListener('pointerdown', e => {
    takeOver();
    track.setPointerCapture(e.pointerId);
    scrubTo(e);
  });
  track.addEventListener('pointermove', e => { if (track.hasPointerCapture(e.pointerId)) scrubTo(e); });
  track.addEventListener('keydown', e => {
    const step = { ArrowLeft: -0.05, ArrowDown: -0.05, ArrowRight: 0.05, ArrowUp: 0.05, Home: -1, End: 1 }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    takeOver();
    setStrength(view.edgeLower + step);
  });

  addEventListener('resize', resize);
  new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; }).observe(canvas);
  track.parentElement.hidden = false;
  cursor.toggleAttribute('hidden', !touring);
  resize();
  setStrength(0);
  requestAnimationFrame(frame);
}

if (typeof document !== 'undefined') {
  const els = [document.getElementById('demo'), document.getElementById('demo-caption'),
    document.getElementById('demo-strength'), document.getElementById('demo-cursor')];
  if (els.every(Boolean)) startDemo(...els);
}
