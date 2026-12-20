// Landing-page demo: a slice of Kitchen Staples drawn by the app's own renderer and physics.
// Built into site/demo.js by build.py (not part of the app). Owns only #demo and #demo-caption.
import { computeGraphMetrics } from './graph.js';
import { createBlankDocument, updateEdgePair } from './document.js';
import { VerletEngine } from './physics.js';
import { CanvasRenderer } from './renderer.js';
import { LABEL_ZOOM_CONFIG, hasCommittedFocus } from './visuals.js';

const ITEMS = ['Espresso', 'Milk', 'Oats', 'Yogurt', 'Berries', 'Honey', 'Butter', 'Lemon', 'Sourdough',
  'Olive Oil', 'Garlic', 'Tomatoes', 'Basil', 'Salt', 'Cinnamon', 'Vanilla', 'Rosemary'];

// From,To,Score[,Label]: the Kitchen Staples rows between these items, with only a few labels kept
const ROWS = `Milk,Espresso,.9,softens dark roast|Espresso,Milk,.35|Cinnamon,Espresso,.4|Vanilla,Espresso,.45
Honey,Espresso,.3|Oats,Espresso,.2|Espresso,Oats,.2|Milk,Oats,.85|Oats,Milk,.45|Honey,Oats,.85|Oats,Honey,.2
Yogurt,Oats,.8|Oats,Yogurt,.8|Berries,Oats,.85|Oats,Berries,.85|Cinnamon,Oats,.75|Butter,Oats,.4|Oats,Butter,.4
Honey,Yogurt,.9,balances tangy base|Yogurt,Honey,.3|Berries,Yogurt,.92|Yogurt,Berries,.92|Milk,Yogurt,.65
Yogurt,Milk,.2|Vanilla,Yogurt,.5|Lemon,Yogurt,.4|Honey,Berries,.7|Berries,Honey,.3|Lemon,Berries,.6
Vanilla,Berries,.5|Milk,Honey,.5|Honey,Milk,.5|Cinnamon,Honey,.6|Honey,Cinnamon,.6|Butter,Milk,.7|Milk,Butter,.7
Cinnamon,Butter,.55|Vanilla,Butter,.65|Butter,Sourdough,.9,melts into warm crust|Salt,Butter,.75|Butter,Salt,.75
Garlic,Butter,.7|Butter,Garlic,.35|Rosemary,Butter,.5|Lemon,Butter,.55|Butter,Lemon,.55|Honey,Butter,.45
Butter,Honey,.45|Cinnamon,Vanilla,.8|Vanilla,Cinnamon,.8|Milk,Vanilla,.55|Vanilla,Milk,.55
Olive Oil,Garlic,.95,classic aromatic base|Garlic,Olive Oil,.95|Olive Oil,Tomatoes,.88|Tomatoes,Olive Oil,.88
Olive Oil,Basil,.82|Basil,Olive Oil,.45|Olive Oil,Sourdough,.75|Sourdough,Olive Oil,.2|Olive Oil,Salt,.82
Salt,Olive Oil,.82|Olive Oil,Rosemary,.85|Rosemary,Olive Oil,.85|Lemon,Olive Oil,.82|Olive Oil,Lemon,.82
Garlic,Tomatoes,.88|Tomatoes,Garlic,.88|Garlic,Basil,.72|Basil,Garlic,.72|Garlic,Sourdough,.65|Salt,Garlic,.72
Garlic,Salt,.72|Garlic,Rosemary,.78|Rosemary,Garlic,.78|Lemon,Garlic,.6|Garlic,Lemon,.6
Basil,Tomatoes,.95,lifts sweet acidity|Tomatoes,Basil,.4|Tomatoes,Sourdough,.55|Sourdough,Tomatoes,.55
Salt,Tomatoes,.75|Lemon,Basil,.4|Honey,Sourdough,.45|Salt,Sourdough,.65|Rosemary,Sourdough,.62|Salt,Rosemary,.65
Lemon,Rosemary,.5|Rosemary,Lemon,.5|Salt,Lemon,.6|Lemon,Salt,.6`;

// The tour, in seconds of a 17 s loop. Stops for good once the visitor touches the demo.
const LOOP_S = 17;
const CAPTIONS = [
  [1.2, 'Link strength: slide it up and the weaker links drop away.'],
  [7.6, 'Pin items to isolate their links.'],
  [10.2, 'Drag a pinned item and the network stretches with it.'],
  [15.4, null], // back to the default hint
];

export function buildDemoDocument() {
  const doc = createBlankDocument('', ITEMS);
  for (const row of ROWS.split(/[|\n]/)) {
    const [from, to, score, label] = row.split(',');
    updateEdgePair(doc, ITEMS.indexOf(from), ITEMS.indexOf(to), { ab: Number(score), label });
  }
  return computeGraphMetrics(doc);
}

function startDemo(canvas, caption) {
  // Exaggerated for the small card: labels never shrink below 12 px
  LABEL_ZOOM_CONFIG.nodeMinPx = 12;
  LABEL_ZOOM_CONFIG.linkMinPx = 11;

  const doc = buildDemoDocument();
  const view = doc.view;
  const physics = new VerletEngine();
  const renderer = new CanvasRenderer(canvas);
  const runtime = { draggingIndex: -1, hoveredIndex: -1, animateIndex: -1, editorFocusIndex: -1, editorPairIndex: -1 };
  const defaultCaption = caption.textContent;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const pinA = ITEMS.indexOf('Olive Oil');
  const pinB = ITEMS.indexOf('Honey');

  physics.load(doc.nodes, doc.edges);
  for (let s = 0; s < 400 && !physics.isSleeping(); s++) physics.step();
  physics.recenter();

  let touring = !reducedMotion;
  let visible = true;
  let hoverMix = 0;
  let dimMix = 0;
  let pullFrom = null;
  let last = 0;
  const t0 = performance.now();

  const setPinned = on => {
    for (const i of [pinA, pinB]) {
      doc.nodes[i].locked = on;
      physics.setNodeLock(i, on);
    }
    if (!on) physics.wake();
  };

  // Camera target: the whole network with room for labels
  const fit = () => {
    const b = physics.getBounds();
    const zoom = Math.min((renderer.width - 120) / (b.width + 60), (renderer.height - 70) / (b.height + 60), 1.4);
    return { zoom, xpan: -b.cx * zoom, ypan: -b.cy * zoom };
  };
  const resize = () => {
    renderer.resize();
    Object.assign(view, fit());
  };

  function tour(t) {
    const s = ((t - t0) / 1000) % LOOP_S;
    const ease = (a, b) => { const k = Math.max(0, Math.min(1, (s - a) / (b - a))); return k * k * (3 - 2 * k); };
    view.edgeLower = 0.72 * (ease(1.2, 2.8) - ease(5.4, 6.8));
    const pinned = s >= 7.6 && s < 15.4;
    if (pinned !== doc.nodes[pinA].locked) setPinned(pinned);
    const pull = ease(10.2, 11.8) - ease(13.2, 14.8);
    if (pinned) {
      // Pull Olive Oil straight out from the center, then set it back where it was pinned
      pullFrom ??= { x: physics.x[pinA], y: physics.y[pinA] };
      const len = Math.hypot(pullFrom.x, pullFrom.y) || 1;
      const reach = 0.22 * Math.min(renderer.width, renderer.height) / view.zoom;
      physics.setNodePosition(pinA, pullFrom.x + (pullFrom.x / len) * reach * pull, pullFrom.y + (pullFrom.y / len) * reach * pull);
      physics.wake();
    } else {
      pullFrom = null;
    }
    let text = defaultCaption;
    for (const [at, line] of CAPTIONS) if (s >= at) text = line || defaultCaption;
    if (caption.textContent !== text) caption.textContent = text;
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
    if (runtime.draggingIndex < 0 && !doc.nodes[pinA].locked) {
      const f = fit();
      const c = 1 - Math.exp(-dt / 400);
      view.zoom += (f.zoom - view.zoom) * c;
      view.xpan += (f.xpan - view.xpan) * c;
      view.ypan += (f.ypan - view.ypan) * c;
    }
    renderer.draw(doc, physics, runtime, { hoverMix, focusDimMix: dimMix });
  }

  // Visitors can drag any item; the first touch ends the tour and clears its pins
  const pointAt = e => {
    const r = canvas.getBoundingClientRect();
    return { sx: e.clientX - r.left, sy: e.clientY - r.top };
  };
  const hit = e => { const { sx, sy } = pointAt(e); return renderer.hitTest(sx, sy, doc, physics); };
  canvas.addEventListener('pointerdown', e => {
    const i = hit(e);
    if (i < 0) return;
    if (touring) {
      touring = false;
      view.edgeLower = 0;
      setPinned(false);
      caption.textContent = defaultCaption;
    }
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
    const { sx, sy } = pointAt(e);
    const w = renderer.screenToWorld(sx, sy, view);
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
  canvas.addEventListener('pointerleave', () => { runtime.hoveredIndex = -1; });

  addEventListener('resize', resize);
  new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; }).observe(canvas);
  resize();
  requestAnimationFrame(frame);
}

if (typeof document !== 'undefined') {
  const canvas = document.getElementById('demo');
  const caption = document.getElementById('demo-caption');
  if (canvas && caption) startDemo(canvas, caption);
}
