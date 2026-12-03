// HiDPI HTML5 2D Canvas renderer for Nodal.
// Renders O(E) flat edges, translucent nodes with glowing locked halos,
// zoom-compensated labels, Light & Twilight modes, and exact radius hit-testing.

import { PALETTE, PHYSICS_DEFAULTS } from './config.js';
import { hexToRgb } from './document.js';

/**
 * Compute a comfortable camera { zoom, xpan, ypan } that fits ONLY the currently
 * displayed items (honoring visibleMask, node radii, and screen-space labels)
 * inside the unobstructed viewport area left by open bars/drawers.
 * Returns null if no items are visible.
 */
export function computeFitView(doc, physics, viewport, options = {}) {
  if (!doc || !physics || physics.n === 0) return null;
  const n = Math.min(doc.nodes.length, physics.n);
  const visibleMask = options.visibleMask || null;

  const visible = [];
  for (let i = 0; i < n; i++) {
    if (!visibleMask || visibleMask[i]) visible.push(i);
  }
  if (visible.length === 0) return null;

  const vw = Math.max(1, viewport?.width || 800);
  const vh = Math.max(1, viewport?.height || 600);
  const insets = viewport?.insets || {};
  const insetLeft = Math.max(0, insets.left || 0);
  const insetRight = Math.max(0, insets.right || 0);
  const insetTop = Math.max(0, insets.top || 0);
  const insetBottom = Math.max(0, insets.bottom || 0);

  const usableW = Math.max(60, vw - insetLeft - insetRight);
  const usableH = Math.max(60, vh - insetTop - insetBottom);
  const usableCenterX = insetLeft + usableW * 0.5;
  const usableCenterY = insetTop + usableH * 0.5;

  const fillRatio = options.fillRatio ?? 0.80;
  const minMarginPx = options.minMarginPx ?? 32;
  const minZoom = options.minZoom ?? 0.12;
  const maxZoom = options.maxZoom ?? 1.8;
  const singleItemZoom = options.singleItemZoom ?? 1.25;
  const measureLabel = options.measureLabel || null;

  // Comfortable inner target box so displayed items have breathing room on every edge
  const targetW = Math.max(36, Math.min(usableW * fillRatio, usableW - minMarginPx * 2));
  const targetH = Math.max(36, Math.min(usableH * fillRatio, usableH - minMarginPx * 2));

  const view = doc.view || {};
  const showNodes = view.showNodes !== false;
  const showLabels = view.showLabels !== false;
  const uniformSize = Boolean(view.uniformSize);
  const minR = PHYSICS_DEFAULTS.minNodeSize * 0.5;
  const labelHalfH = showLabels ? 8 : 0;

  const items = visible.map(idx => {
    const node = doc.nodes[idx];
    const baseR = showNodes
      ? (uniformSize ? minR : (node.autoDiameter || PHYSICS_DEFAULTS.minNodeSize) * 0.5)
      : 0;
    const labelW = showLabels
      ? (measureLabel ? measureLabel(node.label) : String(node.label || '').length * 6.5)
      : 0;
    return {
      x: physics.x[idx],
      y: physics.y[idx],
      baseR,
      labelW,
    };
  });

  function measureVisualBounds(z) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const labelScale = z < 0.25 ? z / 0.25 : 1;
    const lh = labelHalfH * labelScale;
    for (let k = 0; k < items.length; k++) {
      const it = items[k];
      const sx = it.x * z;
      const sy = it.y * z;
      const sr = showNodes ? (uniformSize && z < 0.55 ? minR : it.baseR * z) : 0;
      const lw = it.labelW * labelScale;
      const left = sx - sr;
      const right = sx + Math.max(sr, lw);
      const top = sy - Math.max(sr, lh);
      const bottom = sy + Math.max(sr, lh);
      if (left < minX) minX = left;
      if (right > maxX) maxX = right;
      if (top < minY) minY = top;
      if (bottom > maxY) maxY = bottom;
    }
    return {
      minX,
      maxX,
      minY,
      maxY,
      width: maxX - minX,
      height: maxY - minY,
    };
  }

  const zoomCeiling = items.length === 1 ? Math.min(maxZoom, singleItemZoom) : maxZoom;
  let zoom = zoomCeiling;
  const atCeiling = measureVisualBounds(zoomCeiling);
  if (atCeiling.width > targetW || atCeiling.height > targetH) {
    const atFloor = measureVisualBounds(minZoom);
    if (atFloor.width >= targetW || atFloor.height >= targetH) {
      zoom = minZoom;
    } else {
      let lo = minZoom;
      let hi = zoomCeiling;
      for (let iter = 0; iter < 24; iter++) {
        const mid = (lo + hi) * 0.5;
        const b = measureVisualBounds(mid);
        if (b.width <= targetW && b.height <= targetH) lo = mid;
        else hi = mid;
      }
      zoom = lo;
    }
  }

  const finalBounds = measureVisualBounds(zoom);
  const visCenterX = (finalBounds.minX + finalBounds.maxX) * 0.5;
  const visCenterY = (finalBounds.minY + finalBounds.maxY) * 0.5;
  return {
    zoom,
    xpan: usableCenterX - vw * 0.5 - visCenterX,
    ypan: usableCenterY - vh * 0.5 - visCenterY,
  };
}

export class CanvasRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.width = 800;
    this.height = 600;
    this.dpr = 1;
    this._twilightGrad = null;
    this._twilightGradH = 0;
  }

  _getTwilightFill(height) {
    if (!this._twilightGrad || this._twilightGradH !== height) {
      const grad = this.ctx.createLinearGradient(0, 0, 0, height);
      for (const [stop, color] of PALETTE.twilightStops) {
        grad.addColorStop(stop, color);
      }
      this._twilightGrad = grad;
      this._twilightGradH = height;
    }
    return this._twilightGrad;
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.width = Math.max(1, Math.floor(rect.width));
    this.height = Math.max(1, Math.floor(rect.height));
    this.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
  }

  screenToWorld(sx, sy, view) {
    return {
      x: (sx - this.width * 0.5 - view.xpan) / view.zoom,
      y: (sy - this.height * 0.5 - view.ypan) / view.zoom,
    };
  }

  worldToScreen(wx, wy, view) {
    return {
      x: wx * view.zoom + this.width * 0.5 + view.xpan,
      y: wy * view.zoom + this.height * 0.5 + view.ypan,
    };
  }

  getNodeDiameter(node, view) {
    if (view.uniformSize) {
      const base = PHYSICS_DEFAULTS.minNodeSize;
      return view.zoom < 0.55 ? base / view.zoom : base;
    }
    return node.autoDiameter;
  }

  getNodeHex(node, view) {
    if (!view.showColors) return PALETTE.neutralNode;
    return node.customColor || node.autoColor;
  }

  /**
   * Exact radius hit-testing in reverse drawOrder (smaller front nodes win over large hubs).
   * Skips nodes currently hidden by the Inspector filter mask.
   */
  hitTest(sx, sy, doc, physics, visibleMask = null) {
    if (!doc) return -1;
    const { x: wx, y: wy } = this.screenToWorld(sx, sy, doc.view);
    const minTapWorld = 10 / Math.max(doc.view.zoom, 0.25);

    for (let k = doc.drawOrder.length - 1; k >= 0; k--) {
      const idx = doc.drawOrder[k];
      if (visibleMask && !visibleMask[idx]) continue;
      const node = doc.nodes[idx];
      const radius = Math.max(this.getNodeDiameter(node, doc.view) * 0.5, minTapWorld);
      const dx = wx - physics.x[idx];
      const dy = wy - physics.y[idx];
      if (dx * dx + dy * dy <= radius * radius) {
        return idx;
      }
    }
    return -1;
  }

  measureLabelWidth(text) {
    if (!text) return 0;
    const ctx = this.ctx;
    ctx.save();
    ctx.font = '400 11.5px -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif';
    const w = ctx.measureText(String(text)).width;
    ctx.restore();
    return w;
  }

  /**
   * Fit the currently displayed items comfortably into the unobstructed viewport.
   */
  computeFitView(doc, physics, { insets = null, visibleMask = null } = {}) {
    return computeFitView(
      doc,
      physics,
      { width: this.width, height: this.height, insets },
      {
        visibleMask,
        measureLabel: text => this.measureLabelWidth(text),
      }
    );
  }

  draw(doc, physics, runtime) {
    const ctx = this.ctx;
    const { width, height, dpr } = this;
    const view = doc.view;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Background (crisp white in Light mode, mellow horizon gradient in Twilight)
    ctx.fillStyle = view.twilight ? this._getTwilightFill(height) : PALETTE.lightBg;
    ctx.fillRect(0, 0, width, height);

    // World transform
    ctx.translate(width * 0.5 + view.xpan, height * 0.5 + view.ypan);
    ctx.scale(view.zoom, view.zoom);

    const { edgeLower, edgeUpper, showEdges } = view;
    const { minEdgeWeight, maxEdgeWeight } = PHYSICS_DEFAULTS;
    const draggingIdx = runtime.draggingIndex;
    const hoveredIdx = runtime.hoveredIndex;
    const inspectorHoverIdx = runtime.inspectorHoverIndex;
    const animateIdx = runtime.animateIndex;
    const editorFocusIdx = runtime.editorFocusIndex ?? -1;
    const editorPairIdx = runtime.editorPairIndex ?? -1;
    const visibleMask = runtime.visibleMask || null;

    const hasPairFocus = editorFocusIdx >= 0 && editorPairIdx >= 0 && editorFocusIdx !== editorPairIdx;
    const isSingleEditorFocus = editorFocusIdx >= 0 && !hasPairFocus;

    // Nodes whose full incident link star should highlight
    const isNodeLinksHighlighted = idx =>
      doc.nodes[idx].locked ||
      idx === draggingIdx ||
      idx === inspectorHoverIdx ||
      idx === animateIdx ||
      (isSingleEditorFocus && idx === editorFocusIdx);

    // Pair-only cell focus highlights strictly the single link between those two items
    const isPairEdge = (a, b) =>
      hasPairFocus && (
        (a === editorFocusIdx && b === editorPairIdx) ||
        (a === editorPairIdx && b === editorFocusIdx)
      );

    const isNodeActive = idx =>
      isNodeLinksHighlighted(idx) ||
      (hasPairFocus && (idx === editorFocusIdx || idx === editorPairIdx));

    // 1. Draw Edges (O(E) single pass over flat edges array)
    const neutralRgb = view.twilight ? '150,146,138' : '168,165,158';
    ctx.lineCap = 'round';

    // First pass: background (unhighlighted) edges
    if (showEdges) {
      const baseAlpha = view.twilight ? 0.24 : 0.28;
      ctx.strokeStyle = `rgba(${neutralRgb},${baseAlpha})`;
      for (let k = 0; k < doc.edges.length; k++) {
        const e = doc.edges[k];
        if (e.score <= 0 || e.score < edgeLower || e.score > edgeUpper) continue;
        if (visibleMask && (!visibleMask[e.i] || !visibleMask[e.j])) continue;
        if (isNodeLinksHighlighted(e.i) || isNodeLinksHighlighted(e.j) || isPairEdge(e.i, e.j)) continue;
        ctx.lineWidth = minEdgeWeight + e.score * (maxEdgeWeight - minEdgeWeight);
        ctx.beginPath();
        ctx.moveTo(physics.x[e.i], physics.y[e.i]);
        ctx.lineTo(physics.x[e.j], physics.y[e.j]);
        ctx.stroke();
      }
    }

    // Second pass: edges connected to locked/active/highlighted nodes (drawn even if showEdges === false!)
    for (let k = 0; k < doc.edges.length; k++) {
      const e = doc.edges[k];
      if (e.score <= 0 || e.score < edgeLower || e.score > edgeUpper) continue;
      if (visibleMask && (!visibleMask[e.i] || !visibleMask[e.j])) continue;
      const hiA = isNodeLinksHighlighted(e.i);
      const hiB = isNodeLinksHighlighted(e.j);
      const pairHit = isPairEdge(e.i, e.j);
      if (!hiA && !hiB && !pairHit) continue;

      let rgb;
      if (pairHit || (hiA && hiB)) {
        const cA = hexToRgb(this.getNodeHex(doc.nodes[e.i], view, true));
        const cB = hexToRgb(this.getNodeHex(doc.nodes[e.j], view, true));
        rgb = `${(cA.r + cB.r) >> 1},${(cA.g + cB.g) >> 1},${(cA.b + cB.b) >> 1}`;
      } else {
        const srcIdx = hiA ? e.i : e.j;
        const c = hexToRgb(this.getNodeHex(doc.nodes[srcIdx], view, true));
        rgb = `${c.r},${c.g},${c.b}`;
      }

      ctx.strokeStyle = `rgba(${rgb},${view.twilight ? 0.78 : 0.68})`;
      ctx.lineWidth = minEdgeWeight + e.score * (maxEdgeWeight - minEdgeWeight);
      ctx.beginPath();
      ctx.moveTo(physics.x[e.i], physics.y[e.i]);
      ctx.lineTo(physics.x[e.j], physics.y[e.j]);
      ctx.stroke();
    }

    // 2. Draw Nodes
    if (view.showNodes) {
      const borderWidth = (view.lockAll ? 0.6 : 0.9) / Math.max(view.zoom, 0.35);
      for (let k = 0; k < doc.drawOrder.length; k++) {
        const idx = doc.drawOrder[k];
        if (visibleMask && !visibleMask[idx]) continue;
        const node = doc.nodes[idx];
        const nx = physics.x[idx];
        const ny = physics.y[idx];
        const radius = this.getNodeDiameter(node, view) * 0.5;
        const active = isNodeActive(idx);
        const hex = this.getNodeHex(node, view, active);
        const rgb = hexToRgb(hex);

        // Glowing halo for locked / active nodes (smooth radial gradient instead of 30 concentric circles!)
        if (active) {
          const haloOuter = radius + 22 / Math.max(view.zoom, 0.4);
          const grad = ctx.createRadialGradient(nx, ny, radius * 0.65, nx, ny, haloOuter);
          grad.addColorStop(0, `rgba(${rgb.r},${rgb.g},${rgb.b},${view.twilight ? 0.65 : 0.55})`);
          grad.addColorStop(1, `rgba(${rgb.r},${rgb.g},${rgb.b},0)`);
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(nx, ny, haloOuter, 0, Math.PI * 2);
          ctx.fill();
        }

        // Inspector / editor focus emphasis ring
        if (
          idx === inspectorHoverIdx ||
          idx === hoveredIdx ||
          idx === editorFocusIdx ||
          idx === editorPairIdx
        ) {
          ctx.strokeStyle = view.twilight ? 'rgba(255,255,255,0.75)' : 'rgba(41,39,38,0.6)';
          ctx.lineWidth = 2.5 / Math.max(view.zoom, 0.35);
          ctx.beginPath();
          ctx.arc(nx, ny, radius + 4 / Math.max(view.zoom, 0.4), 0, Math.PI * 2);
          ctx.stroke();
        }

        // Main circle
        const fillAlpha = active ? 0.92 : (view.twilight ? 0.78 : 0.72);
        ctx.fillStyle = `rgba(${rgb.r},${rgb.g},${rgb.b},${fillAlpha})`;
        ctx.beginPath();
        ctx.arc(nx, ny, radius, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = view.lockAll ? 'rgba(215,215,215,0.85)' : 'rgba(255,255,255,0.92)';
        ctx.lineWidth = borderWidth;
        ctx.stroke();
      }
    }

    // 3. Draw Labels on top (zoom-compensated so text stays crisp at all zoom levels)
    if (view.showLabels) {
      const fontSize = 11.5 / Math.max(view.zoom, 0.25);
      ctx.font = `400 ${fontSize.toFixed(2)}px -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif`;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillStyle = view.twilight ? '#F2EFE8' : '#1E1D1B';

      for (let k = 0; k < doc.drawOrder.length; k++) {
        const idx = doc.drawOrder[k];
        if (visibleMask && !visibleMask[idx]) continue;
        const node = doc.nodes[idx];
        ctx.fillText(node.label, physics.x[idx], physics.y[idx]);
      }
    }

    ctx.restore();
  }
}
