import { clampZoom } from './config.js';
import { ShakeDetector } from './physics.js';
import { hasCommittedFocus } from './visuals.js';

const FIXED_PHYSICS_STEP_MS = 1000 / 60;
const MAX_SUBSTEPS_PER_FRAME = 2;
const SPOTLIGHT_STEP_MS = 275;
const FIT_TWEEN_MS = 180;
const HOVER_INTENT_MS = 20;
const HOVER_FADE_IN_MS = 80;
const HOVER_FADE_OUT_MS = 100;
const FOCUS_DIM_EASE_MS = 110;
const PRESS_VISUAL_DELAY_MS = 150;
const DRAG_AUTO_PIN_MS = 1000;
const RESET_COLLAPSE_MS = 260;
const BLOOM_DURATION_MS = 860;
const BLOOM_STAGGER_MS = 95;
const BLOOM_SPRING_DECAY = 5.4;
const BLOOM_SPRING_OMEGA = 9.0;

/**
 * Advance one ping-pong step along a largest-to-smallest visible node order
 * (largest -> ... -> smallest -> ... -> largest without double-playing endpoints).
 */
export function nextSpotlightTourStep(order, curIdx, dir = 1) {
  const len = order.length;
  if (len === 0) return { index: -1, dir: 1 };
  if (len === 1) return { index: order[0], dir: 1 };

  const pos = order.indexOf(curIdx);
  if (pos === -1) return { index: order[0], dir: 1 };

  let nextDir = dir >= 0 ? 1 : -1;
  let nextPos = pos + nextDir;
  if (nextPos >= len) {
    nextDir = -1;
    nextPos = len - 2;
  } else if (nextPos < 0) {
    nextDir = 1;
    nextPos = 1;
  }
  return { index: order[nextPos], dir: nextDir };
}

function prefersReducedMotion() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * Return true when pointer coordinates have exited the browser window bounds.
 */
export function isPointerOutsideWindow(clientX, clientY, viewportWidth, viewportHeight) {
  return (
    !Number.isFinite(clientX) ||
    !Number.isFinite(clientY) ||
    clientX <= 0 ||
    clientY <= 0 ||
    clientX >= viewportWidth ||
    clientY >= viewportHeight
  );
}

/**
 * Return true when pointer coordinates fall inside the unobstructed canvas viewport
 * (not behind top/bottom chrome bars, open sidebar, or help drawer).
 */
export function isPointerInOpenCanvas(clientX, clientY, viewportWidth, viewportHeight, insets = null) {
  if (isPointerOutsideWindow(clientX, clientY, viewportWidth, viewportHeight)) return false;
  const left = Math.max(0, insets?.left || 0);
  const right = Math.max(0, insets?.right || 0);
  const top = Math.max(0, insets?.top || 0);
  const bottom = Math.max(0, insets?.bottom || 0);
  return (
    clientX >= left &&
    clientX <= viewportWidth - right &&
    clientY >= top &&
    clientY <= viewportHeight - bottom
  );
}

/**
 * Pure wheel-event classifier (zero DOM, unit-testable) matching Figma/Maps ergonomics:
 * - Pinch gesture (ctrlKey) -> smooth cursor-centered zoom
 * - Discrete mouse wheel (line/page deltaMode, or vertical wheel ticks) -> zoom
 * - Mac/laptop trackpad 2-finger scroll -> smooth 2D canvas pan
 */
export function classifyWheelEvent(e) {
  const deltaMode = e.deltaMode || 0;
  const lineScale = deltaMode === 1 ? 16 : deltaMode === 2 ? 400 : 1;
  const dx = (Number(e.deltaX) || 0) * lineScale;
  const dy = (Number(e.deltaY) || 0) * lineScale;

  if (e.ctrlKey) {
    // Trackpad pinch-to-zoom (or Ctrl+Wheel) sends smaller continuous deltas
    const clamped = Math.max(-60, Math.min(60, dy));
    return { mode: 'zoom', factor: Math.exp(-clamped * 0.01) };
  }

  if (deltaMode !== 0) {
    return { mode: 'zoom', factor: Math.exp(-dy * 0.0018) };
  }

  const hasHoriz = Math.abs(dx) > 0;
  const absY = Math.abs(dy);
  const wheelDeltaY = typeof e.wheelDeltaY === 'number' ? e.wheelDeltaY : null;
  const discreteWheelDelta = wheelDeltaY !== null && wheelDeltaY !== 0 && wheelDeltaY % 120 === 0;
  const discretePixelTick = absY >= 50 && (absY % 40 === 0 || absY % 50 === 0 || absY % 100 === 0);

  if (!hasHoriz && (discreteWheelDelta || discretePixelTick)) {
    return { mode: 'zoom', factor: Math.exp(-dy * 0.0018) };
  }

  return { mode: 'pan', dx: -dx, dy: -dy };
}

export class CanvasController {
  constructor(canvas, renderer, store, spotlightBell, { getInsets, onOpenPopover, onOpenEdgePopover, onDismissPopups } = {}) {
    this.canvas = canvas;
    this.renderer = renderer;
    this.store = store;
    this.spotlightBell = spotlightBell;
    this.getInsets = getInsets || (() => ({ top: 0, right: 0, bottom: 0, left: 0 }));
    this.onOpenPopover = onOpenPopover || (() => {});
    this.onOpenEdgePopover = onOpenEdgePopover || (() => {});
    this.onDismissPopups = onDismissPopups || (() => {});

    this.shakeDetector = new ShakeDetector();
    this._gesture = null; // null | { mode: 'pan'|'drag'|'pinch', ... }
    this._activePointers = new Map(); // pointerId -> { x, y }
    this._spaceDown = false;
    this._rafId = null;
    this._needsDraw = false;
    this._lastFrameMs = null;
    this._physAccumMs = 0;
    this._spotlightTimer = null;
    this._resetRequest = 0;
    this._animateDir = 1;
    this._camTween = null;
    this._collapse = null;
    this._autoFit = null;
    this._bloom = null;
    this._bloomX = new Float64Array(0);
    this._bloomY = new Float64Array(0);

    // Smooth visual easing state (hover soft-link fade + committed ~30% node focus dim)
    this._hoverIntentTimer = null;
    this._hoverTargetIdx = -1;
    this._hoverVisualIdx = -1;
    this._hoverMix = 0;
    this._focusDimMix = 0;
    this._pressVisualTimer = null;
    this._dragVisualActive = false;

    this.store.subscribe(ev => {
      if (ev.type === 'status') return;
      if (!this.store.runtime.animating && this._spotlightTimer !== null) {
        clearTimeout(this._spotlightTimer);
        this._spotlightTimer = null;
      }
      if (ev.type === 'camera') this._resetRequest++;
      if (ev.type === 'load' || ev.type === 'structure') {
        this._camTween = null;
        this._collapse = null;
        this._autoFit = ev.detail?.autoFit ? {} : null;
        this._clearHoverIntent();
        this._hoverTargetIdx = -1;
        this._hoverVisualIdx = -1;
        this._hoverMix = 0;
        this._focusDimMix = 0;
        this._cancelGesture();
        if (ev.type === 'load') {
          this.replayBloom();
        } else {
          this._bloom = null;
        }
      } else if (ev.type === 'runtime' && ('editorFocusIndex' in (ev.detail || {}) || 'editorPairIndex' in (ev.detail || {}))) {
        this._syncHoverSource();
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

  replayBloom() {
    const doc = this.store.doc;
    if (!doc || doc.nodes.length === 0 || prefersReducedMotion()) {
      this._bloom = null;
      return;
    }
    this._bloom = { startMs: performance.now() };
    this.requestRender();
  }

  requestRender() {
    this._needsDraw = true;
    this._queueFrame();
  }

  _queueFrame() {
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

  fitToWindow({ animate = true, markDirty = true } = {}) {
    this._resetRequest++;
    const doc = this.store.doc;
    if (!doc) return;
    this._autoFit = null;
    const fitted = this.renderer.computeFitView(doc, this.store.physics, {
      insets: this.getInsets(),
      visibleMask: this.store.runtime.visibleMask,
    });
    if (!fitted) return;

    if (!animate || prefersReducedMotion()) {
      this._camTween = null;
      this.store.setCamera(fitted, { markDirty });
      return;
    }

    this._camTween = {
      startMs: performance.now(),
      durationMs: FIT_TWEEN_MS,
      markDirty,
      from: { zoom: doc.view.zoom, xpan: doc.view.xpan, ypan: doc.view.ypan },
      to: fitted,
    };
    this.requestRender();
  }

  /**
   * Unpin all nodes, solve the lowest-stress balanced equilibrium, collapse current
   * positions smoothly into a compact core, and let live Verlet springs naturally
   * expand and settle into the balanced layout.
   */
  async resetLayout() {
    const doc = this.store.doc;
    if (!doc || doc.nodes.length === 0) return false;
    this._camTween = null;
    this._autoFit = null;
    this._cancelGesture();
    this._bloom = null;
    const reduced = prefersReducedMotion();
    const physics = this.store.physics;
    const n = physics.n;

    let fromX = null;
    let fromY = null;
    if (!reduced && n > 0) {
      fromX = new Float64Array(n);
      fromY = new Float64Array(n);
      if (this._collapse && this._bloomX.length >= n) {
        fromX.set(this._bloomX.subarray(0, n));
        fromY.set(this._bloomY.subarray(0, n));
      } else {
        fromX.set(physics.x.subarray(0, n));
        fromY.set(physics.y.subarray(0, n));
      }
    }

    const request = ++this._resetRequest;
    const solved = await this.store.resetLayout({
      instant: reduced,
      cancelled: () => request !== this._resetRequest,
    });
    if (!solved) return false;

    const fitted = this.renderer.computeFitView(doc, { n, x: solved.x, y: solved.y }, {
      insets: this.getInsets(),
      visibleMask: this.store.runtime.visibleMask,
    });

    if (reduced) {
      this._collapse = null;
      this._autoFit = null;
      this._camTween = null;
      if (fitted) this.store.setCamera(fitted, { markDirty: false });
      this.requestRender();
      return true;
    }

    const now = performance.now();
    this._collapse = {
      startMs: now,
      durationMs: RESET_COLLAPSE_MS,
      fromX,
      fromY,
    };
    this._autoFit = {
      maxZoom: fitted ? fitted.zoom : doc.view.zoom,
    };
    if (fitted) {
      this._camTween = {
        startMs: now,
        durationMs: RESET_COLLAPSE_MS + 180,
        markDirty: false,
        from: { zoom: doc.view.zoom, xpan: doc.view.xpan, ypan: doc.view.ypan },
        to: fitted,
      };
    }
    this.requestRender();
    return true;
  }

  zoomAroundPoint(factor, sx = this.renderer.width * 0.5, sy = this.renderer.height * 0.5) {
    const doc = this.store.doc;
    if (!doc) return;
    this._camTween = null;
    this._autoFit = null;
    const before = this.renderer.screenToWorld(sx, sy, doc.view);
    const nextZoom = clampZoom(doc.view.zoom * factor);
    const xpan = sx - this.renderer.width * 0.5 - before.x * nextZoom;
    const ypan = sy - this.renderer.height * 0.5 - before.y * nextZoom;
    this.store.setCamera({ zoom: nextZoom, xpan, ypan });
  }

  _getVisibleDrawOrder(doc) {
    const mask = this.store.runtime.visibleMask;
    const order = [];
    for (let k = 0; k < doc.drawOrder.length; k++) {
      const idx = doc.drawOrder[k];
      if (!mask || mask[idx]) order.push(idx);
    }
    return order;
  }

  _scheduleSpotlight() {
    this._spotlightTimer = setTimeout(() => {
      this._spotlightTimer = null;
      const { doc, runtime } = this.store;
      if (!doc || !runtime.animating) return;
      const order = this._getVisibleDrawOrder(doc);
      const step = nextSpotlightTourStep(order, runtime.animateIndex, this._animateDir);
      this._animateDir = step.dir;
      if (step.index >= 0 && step.index !== runtime.animateIndex) {
        this.store.setRuntime({ animateIndex: step.index });
        this.spotlightBell.ring(doc.nodes[step.index], doc);
      }
      this._scheduleSpotlight();
    }, SPOTLIGHT_STEP_MS);
  }

  toggleSpotlight() {
    const doc = this.store.doc;
    if (!doc) return;
    const rt = this.store.runtime;
    if (rt.animating) {
      // Stop auto-tour and clear spotlight highlight
      this.store.setRuntime({ animating: false, animateIndex: -1 });
      this.requestRender();
      return;
    }
    // Start auto-tour from current manual spotlight position or largest visible hub
    const order = this._getVisibleDrawOrder(doc);
    const startIdx = rt.animateIndex >= 0 ? rt.animateIndex : (order[0] ?? -1);
    if (startIdx < 0) return;
    this._animateDir = 1;
    this.store.setRuntime({ animating: true, animateIndex: startIdx });
    this._scheduleSpotlight();
    this.spotlightBell.unlock();
    this.spotlightBell.ring(doc.nodes[startIdx], doc);
    this.requestRender();
  }

  /**
   * Manually walk through all visible items (including pinned items) with ← / →.
   * Works anytime a document is open; pauses auto-tour if currently running.
   */
  stepSpotlight(dir = 1) {
    const doc = this.store.doc;
    if (!doc || doc.nodes.length === 0) return;
    const n = doc.nodes.length;
    const cur = this.store.runtime.animateIndex;
    const mask = this.store.runtime.visibleMask;

    let nextIdx = -1;
    if (cur < 0) {
      // Starting fresh manual walk: Right -> first visible item, Left -> last visible item
      if (dir >= 0) {
        nextIdx = this.store.nextVisibleIndex(0);
      } else {
        for (let idx = n - 1; idx >= 0; idx--) {
          if (!mask || mask[idx]) { nextIdx = idx; break; }
        }
      }
    } else {
      for (let step = 1; step <= n; step++) {
        const candidate = ((cur + dir * step) % n + n) % n;
        if (!mask || mask[candidate]) {
          nextIdx = candidate;
          break;
        }
      }
    }

    if (nextIdx >= 0) {
      this.store.setRuntime({ animating: false, animateIndex: nextIdx });
      this.requestRender();
    }
  }

  clearSpotlight() {
    if (this.store.runtime.animating || this.store.runtime.animateIndex !== -1) {
      this.store.setRuntime({ animating: false, animateIndex: -1 });
      this.requestRender();
      return true;
    }
    return false;
  }

  _clearHoverIntent() {
    if (this._hoverIntentTimer !== null) {
      clearTimeout(this._hoverIntentTimer);
      this._hoverIntentTimer = null;
    }
  }

  _getDesiredHoverSource() {
    const rt = this.store.runtime;
    if (rt.hoveredIndex >= 0) return rt.hoveredIndex;
    if (rt.editorFocusIndex >= 0 && rt.editorPairIndex < 0) return rt.editorFocusIndex;
    return -1;
  }

  _syncHoverSource() {
    const hit = this._getDesiredHoverSource();
    this._clearHoverIntent();

    if (hit === -1) {
      this._hoverTargetIdx = -1;
      this.requestRender();
      return;
    }

    // Brief hover-intent grace prevents flashing links when sweeping rapidly across nodes or drawer rows
    if (prefersReducedMotion()) {
      this._hoverTargetIdx = hit;
      this._hoverVisualIdx = hit;
      this._hoverMix = 1;
      this.requestRender();
      return;
    }

    this._hoverIntentTimer = setTimeout(() => {
      this._hoverIntentTimer = null;
      if (this._getDesiredHoverSource() === hit) {
        if (this._hoverVisualIdx !== hit) {
          this._hoverVisualIdx = hit;
          this._hoverMix = 0;
        }
        this._hoverTargetIdx = hit;
        this.requestRender();
      }
    }, HOVER_INTENT_MS);
  }

  _setRawHovered(hit) {
    if (hit === this.store.runtime.hoveredIndex) return;
    this.store.setRuntime({ hoveredIndex: hit });
    this._syncHoverSource();
  }

  _clearPressVisualTimer() {
    if (this._pressVisualTimer !== null) {
      clearTimeout(this._pressVisualTimer);
      this._pressVisualTimer = null;
    }
  }

  cancelActiveDrag() {
    if (this._gesture?.mode !== 'drag') return false;
    this._cancelGesture();
    return true;
  }

  _cancelGesture() {
    this._clearPressVisualTimer();
    this._dragVisualActive = false;
    this._activePointers.clear();
    if (!this._gesture) return;
    const g = this._gesture;
    this._gesture = null;
    if (g.pointerId !== undefined) {
      try {
        this.canvas.releasePointerCapture?.(g.pointerId);
      } catch {
        // Ignore if capture was already released
      }
    }
    this.canvas.classList.remove('cursor-grabbing');
    if (g.mode === 'drag' && this.store.runtime.draggingIndex === g.index) {
      this.store.endNodeDrag(g.index, { moved: g.moved, shiftKey: false, wasLocked: g.wasLocked, autoPin: false });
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

  _startPinch() {
    const doc = this.store.doc;
    if (!doc || this._activePointers.size < 2) return;
    if (this._gesture?.mode === 'drag') {
      this.store.endNodeDrag(this._gesture.index, {
        moved: this._gesture.moved,
        shiftKey: false,
        wasLocked: this._gesture.wasLocked,
      });
    }
    this._camTween = null;
    const pts = Array.from(this._activePointers.values());
    const p0 = pts[0];
    const p1 = pts[1];
    const midX = (p0.x + p1.x) * 0.5;
    const midY = (p0.y + p1.y) * 0.5;
    const midCanvas = this.renderer.clientToCanvas(midX, midY);
    this._gesture = {
      mode: 'pinch',
      startDist: Math.max(10, Math.hypot(p1.x - p0.x, p1.y - p0.y)),
      startWorld: this.renderer.screenToWorld(midCanvas.x, midCanvas.y, doc.view),
      startZoom: doc.view.zoom,
    };
    this.canvas.classList.remove('cursor-grabbing');
  }

  _bindEvents() {
    const canvas = this.canvas;

    canvas.addEventListener('pointerdown', e => {
      const doc = this.store.doc;
      if (!doc) return;
      this._resetRequest++;
      this._bloom = null;
      this._collapse = null;
      this._autoFit = null;
      if (document.activeElement && document.activeElement !== document.body) {
        document.activeElement.blur?.();
      }
      this.onDismissPopups();
      if (e.button === 2) return;

      this._activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      // Two active touch pointers switch seamlessly into pinch-zoom + pan
      if (this._activePointers.size === 2) {
        this._startPinch();
        return;
      }
      if (this._activePointers.size > 2) return;

      const { x: sx, y: sy } = this.renderer.clientToCanvas(e.clientX, e.clientY);

      if (this._spaceDown || e.button === 1) {
        this._startPan(e);
        return;
      }

      const hit = this.renderer.hitTest(sx, sy, doc, this.store.physics, this.store.runtime.visibleMask);
      if (hit !== -1) {
        if (!this.store.runtime.animating && this.store.runtime.animateIndex !== -1) {
          this.store.setRuntime({ animateIndex: -1 });
        }
        this._camTween = null;
        this._gesture = {
          mode: 'drag',
          pointerId: e.pointerId,
          index: hit,
          moved: false,
          startX: e.clientX,
          startY: e.clientY,
          dragStartMs: 0,
          wasLocked: doc.nodes[hit].locked,
        };
        this._dragVisualActive = false;
        this._clearPressVisualTimer();
        this._pressVisualTimer = setTimeout(() => {
          this._pressVisualTimer = null;
          if (this._gesture?.mode === 'drag' && this._gesture.index === hit) {
            this._dragVisualActive = true;
            this.requestRender();
          }
        }, PRESS_VISUAL_DELAY_MS);
        this.store.beginNodeDrag(hit);
        canvas.classList.add('cursor-grabbing');
        canvas.setPointerCapture?.(e.pointerId);
      } else {
        if (!this.store.runtime.animating && this.store.runtime.animateIndex !== -1) {
          this.store.setRuntime({ animateIndex: -1 });
        }
        this._startPan(e);
      }
    });

    canvas.addEventListener('pointermove', e => {
      const doc = this.store.doc;
      if (!doc) return;

      if (this._activePointers.has(e.pointerId)) {
        this._activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }

      if (this._gesture?.mode === 'pinch' && this._activePointers.size >= 2) {
        const g = this._gesture;
        const pts = Array.from(this._activePointers.values());
        const dist = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
        const mid = this.renderer.clientToCanvas((pts[0].x + pts[1].x) * 0.5, (pts[0].y + pts[1].y) * 0.5);
        const nextZoom = clampZoom(g.startZoom * (dist / g.startDist));
        const xpan = mid.x - this.renderer.width * 0.5 - g.startWorld.x * nextZoom;
        const ypan = mid.y - this.renderer.height * 0.5 - g.startWorld.y * nextZoom;
        this.store.setCamera({ zoom: nextZoom, xpan, ypan });
        return;
      }

      const { x: sx, y: sy } = this.renderer.clientToCanvas(e.clientX, e.clientY);

      if (this._gesture?.mode === 'pan') {
        if (e.pointerId !== this._gesture.pointerId) return;
        if (e.pointerType === 'mouse' && (e.buttons & 5) === 0) {
          this._cancelGesture();
          return;
        }
        const g = this._gesture;
        this.store.setCamera({
          xpan: g.originX + (e.clientX - g.startX),
          ypan: g.originY + (e.clientY - g.startY),
        });
        if (this.shakeDetector.update(e.clientX, e.clientY, performance.now())) {
          const jostled = this.store.shakeGraph();
          if (jostled > 0) g.shook = true;
        }
        return;
      }

      if (this._gesture?.mode === 'drag') {
        if (e.pointerId !== this._gesture.pointerId) return;
        // Guardrail: release automatically (without pinning) if mouse button was released off-screen
        // or the pointer exits the browser window while dragging.
        if (
          (e.pointerType === 'mouse' && (e.buttons & 1) === 0) ||
          isPointerOutsideWindow(e.clientX, e.clientY, window.innerWidth, window.innerHeight)
        ) {
          this._cancelGesture();
          return;
        }
        const g = this._gesture;
        if (!g.moved && Math.hypot(e.clientX - g.startX, e.clientY - g.startY) > 3) {
          g.moved = true;
          g.dragStartMs = performance.now();
          this._clearPressVisualTimer();
          this._dragVisualActive = true;
        }
        if (g.moved) {
          const w = this.renderer.screenToWorld(sx, sy, doc.view);
          this.store.moveDraggedNode(g.index, w.x, w.y);
        }
        return;
      }

      const hit = this.renderer.hitTest(sx, sy, doc, this.store.physics, this.store.runtime.visibleMask);
      this._setRawHovered(hit);
      canvas.classList.toggle('cursor-pointer', hit !== -1 && !this._spaceDown);
      canvas.classList.toggle('cursor-grab', this._spaceDown);
    });

    canvas.addEventListener('pointerleave', () => {
      this._setRawHovered(-1);
    });

    canvas.addEventListener('pointerup', e => {
      this._activePointers.delete(e.pointerId);
      if (!this.store.doc || !this._gesture) return;

      if (this._gesture.mode === 'pinch') {
        if (this._activePointers.size < 2) {
          this._gesture = null;
        }
        return;
      }

      if (e.pointerId !== this._gesture.pointerId) return;
      const g = this._gesture;
      this._gesture = null;
      this._clearPressVisualTimer();
      this._dragVisualActive = false;
      canvas.classList.remove('cursor-grabbing');
      if (g.mode === 'drag') {
        const insideOpenCanvas = isPointerInOpenCanvas(
          e.clientX,
          e.clientY,
          window.innerWidth,
          window.innerHeight,
          this.getInsets()
        );
        const autoPin =
          g.moved &&
          g.dragStartMs > 0 &&
          insideOpenCanvas &&
          (performance.now() - g.dragStartMs) >= DRAG_AUTO_PIN_MS;
        this.store.endNodeDrag(g.index, {
          moved: g.moved,
          shiftKey: e.shiftKey && insideOpenCanvas,
          wasLocked: g.wasLocked,
          autoPin,
        });
      }
    });

    canvas.addEventListener('pointercancel', e => {
      this._activePointers.delete(e.pointerId);
      this._cancelGesture();
    });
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
      if (this._gesture?.mode === 'drag') {
        e.preventDefault();
        return;
      }
      const { x: sx, y: sy } = this.renderer.clientToCanvas(e.clientX, e.clientY);
      const hit = this.renderer.hitTest(sx, sy, doc, this.store.physics, this.store.runtime.visibleMask);
      if (hit !== -1) {
        e.preventDefault();
        this.onOpenPopover(hit, e.clientX, e.clientY);
        return;
      }
      const hitEdge = this.renderer.hitTestEdge(sx, sy, doc, this.store.physics, this.store.runtime);
      if (hitEdge) {
        e.preventDefault();
        this.onOpenEdgePopover(hitEdge.i, hitEdge.j, e.clientX, e.clientY);
      }
    });

    canvas.addEventListener('wheel', e => {
      const doc = this.store.doc;
      if (!doc) return;
      e.preventDefault();
      const action = classifyWheelEvent(e);
      if (action.mode === 'zoom') {
        const { x: sx, y: sy } = this.renderer.clientToCanvas(e.clientX, e.clientY);
        this.zoomAroundPoint(action.factor, sx, sy);
      } else {
        this._camTween = null;
        this._autoFit = null;
        this.store.setCamera({
          xpan: doc.view.xpan + action.dx,
          ypan: doc.view.ypan + action.dy,
        });
      }
    }, { passive: false });

    window.addEventListener('resize', () => this.resize());
    window.addEventListener('blur', () => {
      this.setSpacePan(false);
      this._cancelGesture();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.setSpacePan(false);
        this._cancelGesture();
      }
    });
    document.documentElement?.addEventListener('pointerleave', () => {
      if (this._gesture?.mode === 'drag') {
        this._cancelGesture();
      }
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

    // Pause physics during the collapse.
    let steppedPhysics = false;
    if (!this._collapse && !physics.isSleeping()) {
      this._physAccumMs = Math.min(this._physAccumMs + dt, FIXED_PHYSICS_STEP_MS * (MAX_SUBSTEPS_PER_FRAME + 1));
      let steps = 0;
      while (this._physAccumMs >= FIXED_PHYSICS_STEP_MS && steps < MAX_SUBSTEPS_PER_FRAME && !physics.isSleeping()) {
        physics.step({ cool: !holdEnergy });
        this._physAccumMs -= FIXED_PHYSICS_STEP_MS;
        steps++;
        steppedPhysics = true;
      }
      if (physics.isSleeping()) {
        this._physAccumMs = 0;
        this.store.onPhysicsSettled();
      }
    } else {
      this._physAccumMs = 0;
    }

    // A fast display can tick twice between physics steps.
    const autoFitActive = Boolean(this._autoFit && !this._collapse && !this._camTween);
    if (!steppedPhysics && !this._needsDraw && !autoFitActive) {
      if (!physics.isSleeping()) this._queueFrame();
      else this._lastFrameMs = null;
      return;
    }
    this._needsDraw = false;
    this._advanceCamera(doc, physics, tNow, dt);
    const easing = this._advanceFocus(doc, dt);
    const positions = this._animatedPositions(doc, physics, tNow);
    this.renderer.draw(this.store.displayDoc, positions, this.store.runtime, {
      hoverNodeIdx: this._hoverVisualIdx,
      hoverMix: this._hoverMix,
      focusDimMix: this._focusDimMix,
      dragVisualActive: this._dragVisualActive,
    });

    if (this._camTween || this._collapse || this._bloom || this._autoFit || easing) {
      this.requestRender();
    } else if (!physics.isSleeping()) {
      this._queueFrame();
    } else {
      this._lastFrameMs = null;
    }
  }

  _advanceCamera(doc, physics, tNow, dt) {
    if (this._camTween) {
      const tw = this._camTween;
      const u = Math.min(1, Math.max(0, (tNow - tw.startMs) / tw.durationMs));
      const ease = 1 - Math.pow(1 - u, 3);
      doc.view.zoom = tw.from.zoom + (tw.to.zoom - tw.from.zoom) * ease;
      doc.view.xpan = tw.from.xpan + (tw.to.xpan - tw.from.xpan) * ease;
      doc.view.ypan = tw.from.ypan + (tw.to.ypan - tw.from.ypan) * ease;
      if (u >= 1) {
        this._camTween = null;
        this.store.setCamera(tw.to, { markDirty: tw.markDirty });
      }
    } else if (this._autoFit && !this._collapse) {
      const liveFit = this.renderer.computeFitView(doc, physics, {
        insets: this.getInsets(),
        visibleMask: this.store.runtime.visibleMask,
        maxZoom: this._autoFit.maxZoom,
      });
      if (!liveFit) {
        if (physics.isSleeping()) this._autoFit = null;
        return;
      }
      const dz = Math.abs(liveFit.zoom - doc.view.zoom);
      const dx = Math.abs(liveFit.xpan - doc.view.xpan);
      const dy = Math.abs(liveFit.ypan - doc.view.ypan);
      if (physics.isSleeping() && dz < 0.002 && dx < 0.5 && dy < 0.5) {
        this._autoFit = null;
        this.store.setCamera(liveFit, { markDirty: false });
      } else {
        const k = 1 - Math.exp(-dt / 140);
        doc.view.zoom += (liveFit.zoom - doc.view.zoom) * k;
        doc.view.xpan += (liveFit.xpan - doc.view.xpan) * k;
        doc.view.ypan += (liveFit.ypan - doc.view.ypan) * k;
      }
    }
  }

  _advanceFocus(doc, dt) {
    const reducedMotion = prefersReducedMotion();
    const hoverTarget =
      this._hoverTargetIdx >= 0 &&
      this._hoverTargetIdx < doc.nodes.length &&
      !this._dragVisualActive &&
      this.store.runtime.animateIndex === -1
        ? 1
        : 0;

    if (reducedMotion) {
      this._hoverMix = hoverTarget;
    } else if (this._hoverMix < hoverTarget) {
      this._hoverMix = Math.min(hoverTarget, this._hoverMix + dt / HOVER_FADE_IN_MS);
    } else if (this._hoverMix > hoverTarget) {
      this._hoverMix = Math.max(hoverTarget, this._hoverMix - dt / HOVER_FADE_OUT_MS);
    }
    if (this._hoverMix <= 0.001 && hoverTarget === 0) {
      this._hoverMix = 0;
      this._hoverVisualIdx = -1;
    }

    const dimTarget = hasCommittedFocus(doc, this.store.runtime, this._dragVisualActive) ? 1 : 0;
    if (reducedMotion) {
      this._focusDimMix = dimTarget;
    } else if (this._focusDimMix < dimTarget) {
      this._focusDimMix = Math.min(dimTarget, this._focusDimMix + dt / FOCUS_DIM_EASE_MS);
    } else if (this._focusDimMix > dimTarget) {
      this._focusDimMix = Math.max(dimTarget, this._focusDimMix - dt / FOCUS_DIM_EASE_MS);
    }

    return Math.abs(this._hoverMix - hoverTarget) > 0.002 ||
      Math.abs(this._focusDimMix - dimTarget) > 0.002;
  }

  _animatedPositions(doc, physics, tNow) {
    let renderPhysics = physics;
    if (this._collapse && physics.n > 0) {
      const col = this._collapse;
      const u = Math.min(1, Math.max(0, (tNow - col.startMs) / col.durationMs));
      if (u >= 1) {
        this._collapse = null;
      } else {
        const ease = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) * 0.5;
        const n = physics.n;
        if (this._bloomX.length < n) {
          this._bloomX = new Float64Array(n);
          this._bloomY = new Float64Array(n);
        }
        for (let i = 0; i < n; i++) {
          this._bloomX[i] = col.fromX[i] + (physics.x[i] - col.fromX[i]) * ease;
          this._bloomY[i] = col.fromY[i] + (physics.y[i] - col.fromY[i]) * ease;
        }
        renderPhysics = { n, x: this._bloomX, y: this._bloomY };
      }
    } else if (this._bloom && physics.n > 0) {
      const elapsed = tNow - this._bloom.startMs;
      if (elapsed >= BLOOM_DURATION_MS) {
        this._bloom = null;
      } else {
        const n = physics.n;
        if (this._bloomX.length < n) {
          this._bloomX = new Float64Array(n);
          this._bloomY = new Float64Array(n);
        }
        const { cx, cy } = physics.getBounds();
        const span = Math.max(1, BLOOM_DURATION_MS - BLOOM_STAGGER_MS);
        const order = doc.drawOrder;
        const denom = Math.max(1, order.length - 1);
        for (let k = 0; k < order.length; k++) {
          const idx = order[k];
          if (idx >= n) continue;
          const delay = (k / denom) * BLOOM_STAGGER_MS;
          const u = Math.max(0, Math.min(1, (elapsed - delay) / span));
          // Slight deterministic per-node spring frequency variation so nodes burst & settle organically
          const freqScale = 1 + (((idx * 7) % 11) - 5) * 0.025;
          const decay = Math.exp(-BLOOM_SPRING_DECAY * u);
          const ang = BLOOM_SPRING_OMEGA * freqScale * u;
          const wave = Math.cos(ang) + 0.42 * Math.sin(ang);
          const tail = 1 - u * u * u;
          const scaleR = 1 - decay * wave * tail;
          this._bloomX[idx] = cx + (physics.x[idx] - cx) * scaleR;
          this._bloomY[idx] = cy + (physics.y[idx] - cy) * scaleR;
        }
        renderPhysics = { n, x: this._bloomX, y: this._bloomY };
      }
    }

    return renderPhysics;
  }
}
