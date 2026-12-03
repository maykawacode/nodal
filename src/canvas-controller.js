// Canvas interaction state machine and demand-driven animation loop for Nodal.
// - Runs requestAnimationFrame ONLY while physics is awake, Spotlight is running,
//   a camera transition is active, or a render was requested (0% idle CPU/GPU).
// - Uses a 60Hz fixed-timestep accumulator so 120Hz/144Hz monitors match 60Hz feel.
// - Handles pointercancel, lostpointercapture, and window blur so gestures never stick.

import { ShakeDetector } from './physics.js';

const FIXED_PHYSICS_STEP_MS = 1000 / 60;
const MAX_SUBSTEPS_PER_FRAME = 2;
const SPOTLIGHT_STEP_MS = 230;
const FIT_TWEEN_MS = 180;

function prefersReducedMotion() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export class CanvasController {
  constructor(canvas, renderer, store, spotlightBell, { getInsets, onOpenPopover, onDismissPopups, onWhisper } = {}) {
    this.canvas = canvas;
    this.renderer = renderer;
    this.store = store;
    this.spotlightBell = spotlightBell;
    this.getInsets = getInsets || (() => ({ top: 0, right: 0, bottom: 0, left: 0 }));
    this.onOpenPopover = onOpenPopover || (() => {});
    this.onDismissPopups = onDismissPopups || (() => {});
    this.onWhisper = onWhisper || (() => {});

    this.shakeDetector = new ShakeDetector();
    this._gesture = null; // null | { mode: 'pan', ... } | { mode: 'drag', ... }
    this._spaceDown = false;
    this._rafId = null;
    this._lastFrameMs = null;
    this._physAccumMs = 0;
    this._animateLastMs = 0;
    this._camTween = null;

    this._unsubscribe = this.store.subscribe(ev => {
      if (ev.type === 'load' || ev.type === 'structure') {
        this._camTween = null;
        this._cancelGesture();
      }
      this.requestRender();
    });

    this._bindEvents();
    this.resize();
  }

  resize() {
    this.renderer.resize();
    this.requestRender();
  }

  requestRender() {
    if (this._rafId !== null) return;
    this._rafId = requestAnimationFrame(now => this._tick(now));
  }

  setSpacePan(down) {
    const next = Boolean(down);
    if (this._spaceDown === next) return;
    this._spaceDown = next;
    if (!this._gesture) {
      this.canvas.classList.toggle('cursor-grab', next);
      if (next) this.canvas.classList.remove('cursor-pointer');
    }
  }

  cancelCameraTween() {
    this._camTween = null;
  }

  /**
   * Fit displayed items inside unobstructed viewport insets.
   * Uses a short ease-out tween unless reduced motion is preferred or animate=false.
   */
  fitToWindow({ animate = true } = {}) {
    const doc = this.store.doc;
    if (!doc) return;
    const fitted = this.renderer.computeFitView(doc, this.store.physics, {
      insets: this.getInsets(),
      visibleMask: this.store.runtime.visibleMask,
    });
    if (!fitted) return;

    if (!animate || prefersReducedMotion()) {
      this._camTween = null;
      this.store.setCamera(fitted, { markDirty: true });
      return;
    }

    this._camTween = {
      startMs: performance.now(),
      durationMs: FIT_TWEEN_MS,
      from: { zoom: doc.view.zoom, xpan: doc.view.xpan, ypan: doc.view.ypan },
      to: fitted,
    };
    this.requestRender();
  }

  zoomAroundPoint(factor, sx = this.renderer.width * 0.5, sy = this.renderer.height * 0.5) {
    const doc = this.store.doc;
    if (!doc) return;
    this._camTween = null;
    const before = this.renderer.screenToWorld(sx, sy, doc.view);
    const nextZoom = Math.max(0.12, Math.min(6.0, doc.view.zoom * factor));
    const xpan = sx - this.renderer.width * 0.5 - before.x * nextZoom;
    const ypan = sy - this.renderer.height * 0.5 - before.y * nextZoom;
    this.store.setCamera({ zoom: nextZoom, xpan, ypan });
  }

  toggleSpotlight() {
    const doc = this.store.doc;
    if (!doc) return;
    const next = !this.store.runtime.animating;
    const nextIdx = next ? this.store.nextVisibleIndex(0) : -1;
    this._animateLastMs = performance.now();
    this.store.setRuntime({ animating: next, animateIndex: nextIdx });
    if (next && nextIdx >= 0) {
      this.spotlightBell.unlock();
      this.spotlightBell.ring(doc.nodes[nextIdx], doc);
    }
    this.requestRender();
  }

  _cancelGesture() {
    if (!this._gesture) return;
    const g = this._gesture;
    this._gesture = null;
    this.canvas.classList.remove('cursor-grabbing');
    if (g.mode === 'drag') {
      this.store.endNodeDrag(g.index, { moved: g.moved, shiftKey: false, wasLocked: g.wasLocked });
    }
  }

  _startPan(e) {
    const doc = this.store.doc;
    this._camTween = null;
    this._gesture = {
      mode: 'pan',
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: doc.view.xpan,
      originY: doc.view.ypan,
      shook: false,
    };
    this.shakeDetector.reset(e.clientX, e.clientY, performance.now());
    this.canvas.classList.add('cursor-grabbing');
    this.canvas.setPointerCapture?.(e.pointerId);
  }

  _bindEvents() {
    const canvas = this.canvas;

    canvas.addEventListener('pointerdown', e => {
      const doc = this.store.doc;
      if (!doc) return;
      if (document.activeElement && document.activeElement !== document.body) {
        document.activeElement.blur?.();
      }
      this.onDismissPopups();
      if (e.button === 2) return; // handled by contextmenu

      const { x: sx, y: sy } = this.renderer.clientToCanvas(e.clientX, e.clientY);

      if (this._spaceDown || e.button === 1) {
        this._startPan(e);
        return;
      }

      const hit = this.renderer.hitTest(sx, sy, doc, this.store.physics, this.store.runtime.visibleMask);
      if (hit !== -1) {
        this._camTween = null;
        this._gesture = {
          mode: 'drag',
          pointerId: e.pointerId,
          index: hit,
          moved: false,
          startX: e.clientX,
          startY: e.clientY,
          wasLocked: doc.nodes[hit].locked,
        };
        this.store.beginNodeDrag(hit);
        canvas.classList.add('cursor-grabbing');
        canvas.setPointerCapture?.(e.pointerId);
      } else {
        this._startPan(e);
      }
    });

    canvas.addEventListener('pointermove', e => {
      const doc = this.store.doc;
      if (!doc) return;
      const { x: sx, y: sy } = this.renderer.clientToCanvas(e.clientX, e.clientY);

      if (this._gesture?.mode === 'pan') {
        const g = this._gesture;
        this.store.setCamera({
          xpan: g.originX + (e.clientX - g.startX),
          ypan: g.originY + (e.clientY - g.startY),
        });
        if (this.shakeDetector.update(e.clientX, e.clientY, performance.now())) {
          const jostled = this.store.shakeGraph();
          if (jostled > 0 && !g.shook) {
            g.shook = true;
            this.onWhisper('Shook graph — re-settling…', { ms: 1800 });
          }
        }
        return;
      }

      if (this._gesture?.mode === 'drag') {
        const g = this._gesture;
        if (!g.moved && Math.hypot(e.clientX - g.startX, e.clientY - g.startY) > 3) {
          g.moved = true;
        }
        if (g.moved) {
          const w = this.renderer.screenToWorld(sx, sy, doc.view);
          this.store.moveDraggedNode(g.index, w.x, w.y);
        }
        return;
      }

      const hit = this.renderer.hitTest(sx, sy, doc, this.store.physics, this.store.runtime.visibleMask);
      if (hit !== this.store.runtime.hoveredIndex) {
        this.store.setRuntime({ hoveredIndex: hit });
      }
      canvas.classList.toggle('cursor-pointer', hit !== -1 && !this._spaceDown);
      canvas.classList.toggle('cursor-grab', this._spaceDown);
    });

    canvas.addEventListener('pointerleave', () => {
      if (this.store.runtime.hoveredIndex !== -1) {
        this.store.setRuntime({ hoveredIndex: -1 });
      }
    });

    canvas.addEventListener('pointerup', e => {
      if (!this.store.doc || !this._gesture) return;
      const g = this._gesture;
      this._gesture = null;
      canvas.classList.remove('cursor-grabbing');
      if (g.mode === 'drag') {
        this.store.endNodeDrag(g.index, {
          moved: g.moved,
          shiftKey: e.shiftKey,
          wasLocked: g.wasLocked,
        });
      }
    });

    canvas.addEventListener('pointercancel', () => this._cancelGesture());
    canvas.addEventListener('lostpointercapture', () => this._cancelGesture());

    canvas.addEventListener('dblclick', e => {
      const doc = this.store.doc;
      if (!doc) return;
      const { x: sx, y: sy } = this.renderer.clientToCanvas(e.clientX, e.clientY);
      const hit = this.renderer.hitTest(sx, sy, doc, this.store.physics, this.store.runtime.visibleMask);
      if (hit !== -1) {
        this.store.setItemPinned(hit);
      }
    });

    canvas.addEventListener('contextmenu', e => {
      const doc = this.store.doc;
      if (!doc) return;
      const { x: sx, y: sy } = this.renderer.clientToCanvas(e.clientX, e.clientY);
      const hit = this.renderer.hitTest(sx, sy, doc, this.store.physics, this.store.runtime.visibleMask);
      if (hit !== -1) {
        e.preventDefault();
        this.onOpenPopover(hit, e.clientX, e.clientY);
      }
    });

    canvas.addEventListener('wheel', e => {
      if (!this.store.doc) return;
      e.preventDefault();
      const { x: sx, y: sy } = this.renderer.clientToCanvas(e.clientX, e.clientY);
      const factor = Math.exp(-e.deltaY * 0.0018);
      this.zoomAroundPoint(factor, sx, sy);
    }, { passive: false });

    window.addEventListener('resize', () => this.resize());
    window.addEventListener('blur', () => {
      this.setSpacePan(false);
      this._cancelGesture();
    });
  }

  _tick(now) {
    this._rafId = null;
    const doc = this.store.doc;
    if (!doc) {
      this._lastFrameMs = null;
      this._physAccumMs = 0;
      return;
    }

    const tNow = Number.isFinite(now) ? now : performance.now();
    const dt = this._lastFrameMs === null ? FIXED_PHYSICS_STEP_MS : Math.max(0, Math.min(50, tNow - this._lastFrameMs));
    this._lastFrameMs = tNow;

    const physics = this.store.physics;
    const holdEnergy =
      this.store.runtime.draggingIndex !== -1 ||
      (this._gesture?.mode === 'pan' && this._gesture.shook);

    // 1. Fixed-timestep physics (consistent speed on 60Hz, 120Hz, 144Hz monitors)
    if (!physics.isSleeping()) {
      const wasAwake = true;
      this._physAccumMs += dt;
      let steps = 0;
      while (this._physAccumMs >= FIXED_PHYSICS_STEP_MS && steps < MAX_SUBSTEPS_PER_FRAME && !physics.isSleeping()) {
        physics.step({ cool: !holdEnergy });
        this._physAccumMs -= FIXED_PHYSICS_STEP_MS;
        steps++;
      }
      if (wasAwake && physics.isSleeping()) {
        this._physAccumMs = 0;
        this.store.onPhysicsSettled();
      }
    } else {
      this._physAccumMs = 0;
    }

    // 2. Smooth Fit camera transition
    if (this._camTween) {
      const tw = this._camTween;
      const u = Math.min(1, (tNow - tw.startMs) / tw.durationMs);
      const ease = 1 - Math.pow(1 - u, 3);
      doc.view.zoom = tw.from.zoom + (tw.to.zoom - tw.from.zoom) * ease;
      doc.view.xpan = tw.from.xpan + (tw.to.xpan - tw.from.xpan) * ease;
      doc.view.ypan = tw.from.ypan + (tw.to.ypan - tw.from.ypan) * ease;
      if (u >= 1) {
        this._camTween = null;
        this.store.setCamera(tw.to, { markDirty: true });
      }
    }

    // 3. Spotlight tour stepping (wall-clock 230ms cadence)
    if (this.store.runtime.animating && doc.nodes.length > 0) {
      if (tNow - this._animateLastMs >= SPOTLIGHT_STEP_MS) {
        this._animateLastMs = tNow;
        const nextIdx = this.store.nextVisibleIndex((this.store.runtime.animateIndex + 1) % doc.nodes.length);
        this.store.runtime.animateIndex = nextIdx;
        if (nextIdx >= 0) {
          this.spotlightBell.ring(doc.nodes[nextIdx], doc);
        }
      }
    }

    // 4. Render frame
    this.renderer.draw(doc, physics, this.store.runtime);

    // 5. Keep scheduling only while active work remains (0% idle CPU/GPU)
    const keepAnimating =
      !physics.isSleeping() ||
      this.store.runtime.animating ||
      this._camTween !== null;

    if (keepAnimating) {
      this.requestRender();
    } else {
      this._lastFrameMs = null;
    }
  }
}
