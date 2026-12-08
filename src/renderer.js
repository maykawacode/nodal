// HiDPI HTML5 2D Canvas renderer for Nodal.
// Renders compact activeEdges with bucketed neutral-edge batching, cached RGB colors,
// translucent nodes with glowing locked halos, zoom-compensated labels, and exact hit-testing.

import { PHYSICS_DEFAULTS } from './config.js';
import {
  NODE_LABEL_FONT_FAMILY,
  getNodeDiameter,
  getNodeRgb,
  getThemeVisuals,
  scoreToEdgeWeight,
} from './visuals.js';

const EDGE_WIDTH_BUCKETS = 16;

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

  const fillRatio = options.fillRatio ?? 0.90;
  const minMarginPx = options.minMarginPx ?? 22;
  const minZoom = options.minZoom ?? 0.12;
  const maxZoom = options.maxZoom ?? 2.2;
  const singleItemZoom = options.singleItemZoom ?? 1.25;
  const measureLabel = options.measureLabel || null;

  const targetW = Math.max(36, Math.min(usableW * fillRatio, usableW - minMarginPx * 2));
  const targetH = Math.max(36, Math.min(usableH * fillRatio, usableH - minMarginPx * 2));

  const view = doc.view || {};
  const showNodes = view.showNodes !== false;
  const showLabels = view.showLabels !== false;
  const uniformSize = Boolean(view.uniformSize);
  const minSize = Number.isFinite(view.minNodeSize) ? view.minNodeSize : PHYSICS_DEFAULTS.minNodeSize;
  const minR = minSize * 0.5;
  const labelHalfH = showLabels ? 8 : 0;

  const items = visible.map(idx => {
    const node = doc.nodes[idx];
    const baseR = showNodes
      ? (uniformSize ? minR : getNodeDiameter(node, { ...view, uniformSize: false }) * 0.5)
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
    this.left = 0;
    this.top = 0;
    this.dpr = 1;

    // Reusable per-frame scratch buffers (zero GC allocations during draw)
    this._neutralBuckets = Array.from({ length: EDGE_WIDTH_BUCKETS }, () => []);
    this._hiEdges = [];
    this._hoverEdges = [];
    this._focusKeep = new Uint8Array(0);
    this._placedLabels = [];
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.left = rect.left;
    this.top = rect.top;
    this.width = Math.max(1, Math.floor(rect.width));
    this.height = Math.max(1, Math.floor(rect.height));
    this.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
  }

  clientToCanvas(clientX, clientY) {
    return {
      x: clientX - this.left,
      y: clientY - this.top,
    };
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

  /**
   * Exact radius hit-testing in reverse drawOrder (smaller front nodes win over large hubs).
   * Skips nodes currently hidden by the visibility filter mask.
   */
  hitTest(sx, sy, doc, physics, visibleMask = null) {
    if (!doc) return -1;
    const { x: wx, y: wy } = this.screenToWorld(sx, sy, doc.view);
    const minTapWorld = 10 / Math.max(doc.view.zoom, 0.25);

    for (let k = doc.drawOrder.length - 1; k >= 0; k--) {
      const idx = doc.drawOrder[k];
      if (visibleMask && !visibleMask[idx]) continue;
      const node = doc.nodes[idx];
      const radius = Math.max(getNodeDiameter(node, doc.view) * 0.5, minTapWorld);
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
    ctx.font = `400 11px ${NODE_LABEL_FONT_FAMILY}`;
    const w = ctx.measureText(String(text)).width;
    ctx.restore();
    return w;
  }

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

  draw(
    doc,
    physics,
    runtime,
    {
      isInteracting = false,
      hoverNodeIdx = null,
      hoverMix = 1,
      focusDimMix = null,
      dragVisualActive = true,
      targetCtx = null,
      targetView = null,
      targetWidth = null,
      targetHeight = null,
      targetDpr = null,
    } = {}
  ) {
    const ctx = targetCtx || this.ctx;
    const width = targetWidth ?? this.width;
    const height = targetHeight ?? this.height;
    const dpr = targetDpr ?? this.dpr;
    const view = targetView || doc.view;
    const theme = getThemeVisuals(view.twilight);

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Clear to transparent so body's GPU-composited Light/Twilight background shows through
    if (!targetCtx) {
      ctx.clearRect(0, 0, width, height);
    }

    ctx.translate(width * 0.5 + view.xpan, height * 0.5 + view.ypan);
    ctx.scale(view.zoom, view.zoom);

    const { edgeLower, edgeUpper, showEdges } = view;
    const n = doc.nodes.length;
    const draggingIdx = runtime.draggingIndex ?? -1;
    const rawHoveredIdx = runtime.hoveredIndex ?? -1;
    const animateIdx = runtime.animateIndex ?? -1;
    const editorFocusIdx = runtime.editorFocusIndex ?? -1;
    const editorPairIdx = runtime.editorPairIndex ?? -1;
    const visibleMask = runtime.visibleMask || null;

    const effHoverIdx = hoverNodeIdx !== null ? hoverNodeIdx : rawHoveredIdx;
    const effHoverMix = effHoverIdx >= 0 && effHoverIdx < n && animateIdx === -1
      ? Math.max(0, Math.min(1, hoverMix))
      : 0;

    const hasPairFocus = editorFocusIdx >= 0 && editorPairIdx >= 0 && editorFocusIdx !== editorPairIdx;
    const isSpotlightActive = animateIdx >= 0 && animateIdx < n;

    // Committed focus (Spotlight tour/walk, pinned items, or active mousedown/drag) dims unrelated nodes ~30%
    // while leaving neutral gray links untouched. During Spotlight, the spotlight beam takes exclusive stage
    // so cycling through pinned nodes visibly highlights them just like every other node.
    let hasCommittedFocus = isSpotlightActive || (draggingIdx >= 0 && draggingIdx < n);
    if (!hasCommittedFocus) {
      for (let i = 0; i < n; i++) {
        if (doc.nodes[i].locked && (!visibleMask || visibleMask[i])) {
          hasCommittedFocus = true;
          break;
        }
      }
    }
    const effDimMix = focusDimMix !== null
      ? Math.max(0, Math.min(1, focusDimMix))
      : (hasCommittedFocus ? 1 : 0);

    // Build O(degree) keep mask for nodes that stay at 100% clarity
    if (effDimMix > 0.005) {
      if (this._focusKeep.length < n) this._focusKeep = new Uint8Array(n);
      this._focusKeep.fill(0, 0, n);
      const markNeighborhood = idx => {
        if (idx < 0 || idx >= n) return;
        this._focusKeep[idx] = 1;
        const links = doc.nodes[idx].links || [];
        for (let i = 0; i < links.length; i++) {
          const l = links[i];
          if (l.score > 0 && l.score >= edgeLower && l.score <= edgeUpper) {
            this._focusKeep[l.target] = 1;
          }
        }
      };
      if (isSpotlightActive) {
        markNeighborhood(animateIdx);
      } else {
        for (let i = 0; i < n; i++) {
          if (doc.nodes[i].locked) markNeighborhood(i);
        }
        if (draggingIdx >= 0 && draggingIdx < n) markNeighborhood(draggingIdx);
      }
      if (rawHoveredIdx >= 0 && rawHoveredIdx < n) this._focusKeep[rawHoveredIdx] = 1;
      if (editorFocusIdx >= 0 && editorFocusIdx < n) this._focusKeep[editorFocusIdx] = 1;
      if (editorPairIdx >= 0 && editorPairIdx < n) this._focusKeep[editorPairIdx] = 1;
    }

    // Committed full-strength link highlights.
    // During Spotlight, only animateIdx radiates spotlight links so pinned nodes visibly cycle too.
    const isCommittedLinks = idx =>
      isSpotlightActive
        ? idx === animateIdx
        : (doc.nodes[idx].locked || (dragVisualActive && idx === draggingIdx));

    const isPairEdge = (a, b) =>
      hasPairFocus && (
        (a === editorFocusIdx && b === editorPairIdx) ||
        (a === editorPairIdx && b === editorFocusIdx)
      );

    // 1x black border selection ring: Spotlight focus, pinned, active hold/drag, or drawer/table selection
    const hasSelectedBorder = idx =>
      isSpotlightActive
        ? (idx === animateIdx || idx === editorFocusIdx || idx === editorPairIdx)
        : (
          doc.nodes[idx].locked ||
          (dragVisualActive && idx === draggingIdx) ||
          idx === editorFocusIdx ||
          idx === editorPairIdx
        );

    const nodeDimScale = idx =>
      effDimMix > 0.005 && !this._focusKeep[idx] ? 1 - 0.30 * effDimMix : 1;

    // 1. Classify visible active edges in a single O(E_active) pass
    const edges = doc.activeEdges || doc.edges;
    const buckets = this._neutralBuckets;
    const hiEdges = this._hiEdges;
    const hoverEdges = this._hoverEdges;
    for (let b = 0; b < EDGE_WIDTH_BUCKETS; b++) buckets[b].length = 0;
    hiEdges.length = 0;
    hoverEdges.length = 0;

    for (let k = 0; k < edges.length; k++) {
      const e = edges[k];
      if (e.score <= 0 || e.score < edgeLower || e.score > edgeUpper) continue;
      if (visibleMask && (!visibleMask[e.i] || !visibleMask[e.j])) continue;

      const hiA = isCommittedLinks(e.i);
      const hiB = isCommittedLinks(e.j);
      const pairHit = isPairEdge(e.i, e.j);
      if (hiA || hiB || pairHit) {
        hiEdges.push(e);
      } else {
        if (showEdges) {
          const bIdx = Math.min(EDGE_WIDTH_BUCKETS - 1, (e.score * EDGE_WIDTH_BUCKETS) | 0);
          buckets[bIdx].push(e);
        }
        if (effHoverMix > 0.005 && (e.i === effHoverIdx || e.j === effHoverIdx)) {
          hoverEdges.push(e);
        }
      }
    }

    ctx.lineCap = 'round';

    // 1a. Draw neutral gray background edges at steady opacity (never dimmed)
    if (showEdges) {
      ctx.strokeStyle = `rgba(${theme.neutralEdgeRgb},${theme.neutralEdgeAlpha})`;
      for (let b = 0; b < EDGE_WIDTH_BUCKETS; b++) {
        const list = buckets[b];
        if (list.length === 0) continue;
        ctx.lineWidth = scoreToEdgeWeight((b + 0.5) / EDGE_WIDTH_BUCKETS);
        ctx.beginPath();
        for (let m = 0; m < list.length; m++) {
          const e = list[m];
          ctx.moveTo(physics.x[e.i], physics.y[e.i]);
          ctx.lineTo(physics.x[e.j], physics.y[e.j]);
        }
        ctx.stroke();
      }
    }

    // 1b. Draw soft-tinted hover preview links smoothly eased by hoverMix
    if (hoverEdges.length > 0 && effHoverMix > 0.005) {
      const hc = getNodeRgb(doc.nodes[effHoverIdx], view);
      const hoverAlpha = theme.hoverEdgeAlpha * effHoverMix;
      ctx.strokeStyle = `rgba(${hc.r},${hc.g},${hc.b},${hoverAlpha.toFixed(3)})`;
      for (let m = 0; m < hoverEdges.length; m++) {
        const e = hoverEdges[m];
        ctx.lineWidth = scoreToEdgeWeight(e.score);
        ctx.beginPath();
        ctx.moveTo(physics.x[e.i], physics.y[e.i]);
        ctx.lineTo(physics.x[e.j], physics.y[e.j]);
        ctx.stroke();
      }
    }

    // 1c. Draw committed highlighted edges on top (drawn even when showEdges === false)
    for (let m = 0; m < hiEdges.length; m++) {
      const e = hiEdges[m];
      const hiA = isCommittedLinks(e.i);
      const hiB = isCommittedLinks(e.j);
      const pairHit = isPairEdge(e.i, e.j);

      let rgbStr;
      if (pairHit || (hiA && hiB)) {
        const cA = getNodeRgb(doc.nodes[e.i], view);
        const cB = getNodeRgb(doc.nodes[e.j], view);
        rgbStr = `${(cA.r + cB.r) >> 1},${(cA.g + cB.g) >> 1},${(cA.b + cB.b) >> 1}`;
      } else {
        const c = getNodeRgb(doc.nodes[hiA ? e.i : e.j], view);
        rgbStr = `${c.r},${c.g},${c.b}`;
      }

      ctx.strokeStyle = `rgba(${rgbStr},${theme.highlightEdgeAlpha})`;
      ctx.lineWidth = scoreToEdgeWeight(e.score);
      ctx.beginPath();
      ctx.moveTo(physics.x[e.i], physics.y[e.i]);
      ctx.lineTo(physics.x[e.j], physics.y[e.j]);
      ctx.stroke();
    }

    // 2. Draw Nodes (clean circles: 1x white border normally, 1x black border when selected/pinned/drawer-focused)
    let visibleCount = 0;
    if (view.showNodes) {
      const zoomClamped35 = Math.max(view.zoom, 0.35);
      const borderWidth = 0.9 / zoomClamped35;

      for (let k = 0; k < doc.drawOrder.length; k++) {
        const idx = doc.drawOrder[k];
        if (visibleMask && !visibleMask[idx]) continue;
        visibleCount++;
        const node = doc.nodes[idx];
        const nx = physics.x[idx];
        const ny = physics.y[idx];
        const radius = getNodeDiameter(node, view) * 0.5;
        const selected = hasSelectedBorder(idx);
        const isHovered = idx === rawHoveredIdx;
        const dim = nodeDimScale(idx);
        const rgb = getNodeRgb(node, view);

        const baseAlpha = selected
          ? theme.nodeActiveAlpha
          : (isHovered ? theme.nodeHoverAlpha : theme.nodeBaseAlpha);
        const fillAlpha = baseAlpha * dim;

        ctx.fillStyle = `rgba(${rgb.r},${rgb.g},${rgb.b},${fillAlpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(nx, ny, radius, 0, Math.PI * 2);
        ctx.fill();

        if (selected) {
          ctx.strokeStyle = theme.selectedBorderStroke;
        } else {
          ctx.strokeStyle = dim < 0.99 ? `rgba(255,255,255,${(0.92 * dim).toFixed(3)})` : theme.defaultBorderStroke;
        }
        ctx.lineWidth = borderWidth;
        ctx.stroke();
      }
    } else {
      for (let k = 0; k < doc.drawOrder.length; k++) {
        if (!visibleMask || visibleMask[doc.drawOrder[k]]) visibleCount++;
      }
    }

    // 3. Draw Labels on top (drawer monospace stack, 400 normal / 600 bold when pinned, zoom-compensated)
    if (view.showLabels) {
      const zClamped = Math.max(view.zoom, 0.25);
      const fontSize = (11 / zClamped).toFixed(2);
      const normalFont = `400 ${fontSize}px ${NODE_LABEL_FONT_FAMILY}`;
      const pinnedFont = `600 ${fontSize}px ${NODE_LABEL_FONT_FAMILY}`;
      let activeFont = '';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillStyle = theme.labelFill;

      const useDecollision = visibleCount > 40;
      const placed = this._placedLabels;
      placed.length = 0;

      const drawOneLabel = (idx, priority) => {
        const node = doc.nodes[idx];
        const nx = physics.x[idx];
        const ny = physics.y[idx];
        const dim = nodeDimScale(idx);

        if (useDecollision && !priority) {
          const sx = nx * view.zoom + width * 0.5 + view.xpan;
          const sy = ny * view.zoom + height * 0.5 + view.ypan;
          const estW = Math.max(24, node.label.length * 6.8);
          const halfH = 6.5;
          const x0 = sx - 2;
          const x1 = sx + estW + 4;
          const y0 = sy - halfH;
          const y1 = sy + halfH;
          for (let p = 0; p < placed.length; p++) {
            const box = placed[p];
            if (x0 < box[2] && x1 > box[0] && y0 < box[3] && y1 > box[1]) {
              return;
            }
          }
          placed.push([x0, y0, x1, y1]);
        } else if (useDecollision && priority) {
          const sx = nx * view.zoom + width * 0.5 + view.xpan;
          const sy = ny * view.zoom + height * 0.5 + view.ypan;
          const estW = Math.max(24, node.label.length * 6.8);
          placed.push([sx - 2, sy - 6.5, sx + estW + 4, sy + 6.5]);
        }

        const nextFont = node.locked ? pinnedFont : normalFont;
        if (nextFont !== activeFont) {
          ctx.font = nextFont;
          activeFont = nextFont;
        }
        if (dim < 0.99) ctx.globalAlpha = dim;
        ctx.fillText(node.label, nx, ny);
        if (dim < 0.99) ctx.globalAlpha = 1;
      };

      // Priority pass: pinned, dragged, hovered, drawer-focused, and connected focus neighbors render first
      if (useDecollision) {
        for (let k = 0; k < doc.drawOrder.length; k++) {
          const idx = doc.drawOrder[k];
          if (visibleMask && !visibleMask[idx]) continue;
          const priority = hasSelectedBorder(idx) || idx === rawHoveredIdx || (effDimMix > 0.005 && this._focusKeep[idx] === 1);
          if (priority) drawOneLabel(idx, true);
        }
        for (let k = 0; k < doc.drawOrder.length; k++) {
          const idx = doc.drawOrder[k];
          if (visibleMask && !visibleMask[idx]) continue;
          const priority = hasSelectedBorder(idx) || idx === rawHoveredIdx || (effDimMix > 0.005 && this._focusKeep[idx] === 1);
          if (!priority) drawOneLabel(idx, false);
        }
      } else {
        for (let k = 0; k < doc.drawOrder.length; k++) {
          const idx = doc.drawOrder[k];
          if (visibleMask && !visibleMask[idx]) continue;
          drawOneLabel(idx, true);
        }
      }
    }

    ctx.restore();
  }
}
