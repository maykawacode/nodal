import { EdgePainter } from './edge-painter.js';
import { MIN_ZOOM, PHYSICS_DEFAULTS, FIT_VIEW_DEFAULTS } from './config.js';
import {
  EDGE_VISUAL_CONFIG,
  NODE_LABEL_FONT_FAMILY,
  computeLabelFontPx,
  computeRimSegment,
  visibleEdgeScore,
  getNodeDiameter,
  getNodeRgb,
  getThemeVisuals,
  hasCommittedFocus,
  fillFocusKeepMask,
  resolveEdgeDisplayLabel,
  scoreToEdgeWeight,
  truncateLabel,
  getEdgeDisplayScore,
  LABEL_CHAR_WIDTH_EM,
  LABEL_HALO_WIDTH_PX,
} from './visuals.js';
import { LabelBoxes, layoutNodeLabels, linkLabelSpanChars, placeCenteredLabel } from './label-layout.js';

// Link-label rotation step (2 degrees): invisible offset, but lets the glyph cache hit while nodes move.
const LABEL_ANGLE_STEP = Math.PI / 90;

// Link-label text opacity at rest and when hovered/selected (high enough to read over gray link lines).
export const LINK_LABEL_ALPHA_REST = 0.9;
const LINK_LABEL_ALPHA_FOCUS = 1.0;
/**
 * Halo stroke style for a label drawn at `textStrength` (1 = full strength, lower while faded):
 * the theme's halo color at `fullAlpha`, faded in step with the text. '' when the theme turns the halo off.
 */
function labelHaloStyle(rgb, fullAlpha, textStrength) {
  const alpha = fullAlpha * Math.min(1, textStrength);
  return alpha > 0 ? `rgba(${rgb},${alpha.toFixed(3)})` : '';
}

/** Stroke a label's halo; the caller fills the text over it afterwards. Shared by node and link labels. */
function strokeLabelHalo(ctx, style, text, x, y) {
  if (!style) return;
  ctx.strokeStyle = style;
  ctx.lineWidth = LABEL_HALO_WIDTH_PX;
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  ctx.strokeText(text, x, y);
}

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

  const fillRatio = options.fillRatio ?? FIT_VIEW_DEFAULTS.fillRatio;
  const minMarginPx = options.minMarginPx ?? FIT_VIEW_DEFAULTS.minMarginPx;
  const minZoom = options.minZoom ?? MIN_ZOOM;
  const maxZoom = options.maxZoom ?? FIT_VIEW_DEFAULTS.maxZoom;
  const singleItemZoom = options.singleItemZoom ?? FIT_VIEW_DEFAULTS.singleItemZoom;
  const measureLabel = options.measureLabel || null;

  const targetW = Math.max(36, Math.min(usableW * fillRatio, usableW - minMarginPx * 2));
  const targetH = Math.max(36, Math.min(usableH * fillRatio, usableH - minMarginPx * 2));

  const view = doc.view || {};
  const showNodes = view.showNodes !== false;
  const showLabels = view.showLabels !== false;
  const uniformSize = Boolean(view.uniformSize);
  const minSize = Number.isFinite(view.minNodeSize) ? view.minNodeSize : PHYSICS_DEFAULTS.minNodeSize;
  const minR = minSize * 0.5;

  const items = visible.map(idx => {
    const node = doc.nodes[idx];
    const baseR = showNodes
      ? (uniformSize ? minR : getNodeDiameter(node, view) * 0.5)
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
    const nodeScreenPx = showLabels ? computeLabelFontPx(z, 'node') : 0;
    const labelScale = nodeScreenPx / 11;
    const lh = showLabels ? nodeScreenPx * 0.65 : 0;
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

function pointToSegmentDistSq(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-6) {
    const ex = px - ax;
    const ey = py - ay;
    return ex * ex + ey * ey;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  const ex = px - cx;
  const ey = py - cy;
  return ex * ex + ey * ey;
}

export class CanvasRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas?.getContext('2d');
    this.width = 800;
    this.height = 600;
    this.left = 0;
    this.top = 0;
    this.dpr = 1;

    // Reusable per-frame scratch buffers (zero GC allocations during draw)
    this._bgEdges = [];
    this._hiEdges = [];
    this._hoverEdges = [];
    this._labelLayers = [[], [], []];
    this._focusIndices = [];
    this._focusKeep = new Uint8Array(0);
    this._hoverKeep = new Uint8Array(0);
    this._hoverFocusArr = [0];
    this._drawMask = new Uint8Array(0);
    this._nodeRadii = new Float32Array(0);
    this._labelBoxes = new LabelBoxes(); // node + link label boxes placed this frame
    this._labelSlots = { count: 0, left: new Float32Array(0), cy: new Float32Array(0), fullChars: new Int32Array(0), priority: new Uint8Array(0) };
    this._labelOrder = new Int32Array(0); // node index per label slot
    this._labelChars = new Int32Array(0); // characters shown per label slot (0 = hidden)
    this._labelTextCache = []; // per node: { label, chars, text } so truncated strings are reused across frames
    this._labelWidthCache = new Map();
    this._rimScratch = { rimAx: 0, rimAy: 0, rimBx: 0, rimBy: 0, midX: 0, midY: 0, span: 0, dist: 0 };
    this._edgePainter = new EdgePainter();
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

  /**
   * Screen-space edge hit-testing along visible rim-to-rim segments.
   * Respects edge filters, strength range, visibleMask, and showEdges visibility,
   * preferring focused/highlighted links over background links.
   */
  hitTestEdge(sx, sy, doc, physics, runtime = {}) {
    if (!doc || !physics) return null;
    const view = doc.view;
    const { showEdges } = view;
    const visibleMask = runtime.visibleMask || null;
    const animateIdx = runtime.animateIndex ?? -1;
    const editorFocusIdx = runtime.editorFocusIndex ?? -1;
    const editorPairIdx = runtime.editorPairIndex ?? -1;
    const popEdge = runtime.popoverEdge || null;
    const isSpotlight = animateIdx >= 0 && animateIdx < doc.nodes.length;
    const zoom = view.zoom;
    const offX = this.width * 0.5 + view.xpan;
    const offY = this.height * 0.5 + view.ypan;
    const rim = this._rimScratch;
    const edges = doc.activeEdges || doc.edges;

    let bestEdge = null;
    let bestFocused = false;
    let bestDistSq = Infinity;

    for (let k = 0; k < edges.length; k++) {
      const e = edges[k];
      const dispScore = visibleEdgeScore(doc, e, visibleMask);
      if (!dispScore) continue;

      const isPair =
        (editorFocusIdx >= 0 && editorPairIdx >= 0 && (
          (e.i === editorFocusIdx && e.j === editorPairIdx) ||
          (e.i === editorPairIdx && e.j === editorFocusIdx)
        )) ||
        Boolean(popEdge && (
          (e.i === popEdge.i && e.j === popEdge.j) ||
          (e.i === popEdge.j && e.j === popEdge.i)
        ));
      const isFocused = isPair || (isSpotlight
        ? (e.i === animateIdx || e.j === animateIdx)
        : (doc.nodes[e.i].locked || doc.nodes[e.j].locked));

      if (!showEdges && !isFocused) continue;

      const rA = view.showNodes ? getNodeDiameter(doc.nodes[e.i], view) * 0.5 : 0;
      const rB = view.showNodes ? getNodeDiameter(doc.nodes[e.j], view) * 0.5 : 0;
      computeRimSegment(physics.x[e.i], physics.y[e.i], rA, physics.x[e.j], physics.y[e.j], rB, rim);
      if (rim.span <= 1) continue;

      const sAx = rim.rimAx * zoom + offX;
      const sAy = rim.rimAy * zoom + offY;
      const sBx = rim.rimBx * zoom + offX;
      const sBy = rim.rimBy * zoom + offY;

      const hitTol = Math.max(9, scoreToEdgeWeight(dispScore, zoom) * zoom * 0.5 + 5);
      const dSq = pointToSegmentDistSq(sx, sy, sAx, sAy, sBx, sBy);
      if (dSq > hitTol * hitTol) continue;

      if (
        !bestEdge ||
        (isFocused && !bestFocused) ||
        (isFocused === bestFocused && dSq < bestDistSq)
      ) {
        bestEdge = e;
        bestFocused = isFocused;
        bestDistSq = dSq;
      }
    }

    return bestEdge;
  }

  measureLabelWidth(text) {
    if (!text) return 0;
    const key = String(text);
    const cached = this._labelWidthCache.get(key);
    if (cached !== undefined) return cached;
    const ctx = this.ctx;
    ctx.save();
    ctx.font = `400 11px ${NODE_LABEL_FONT_FAMILY}`;
    const w = ctx.measureText(key).width;
    ctx.restore();
    if (this._labelWidthCache.size > 2000) this._labelWidthCache.clear();
    this._labelWidthCache.set(key, w);
    return w;
  }

  computeFitView(doc, physics, { insets = null, visibleMask = null, maxZoom } = {}) {
    return computeFitView(
      doc,
      physics,
      { width: this.width, height: this.height, insets },
      {
        visibleMask,
        ...(maxZoom !== undefined ? { maxZoom } : {}),
        measureLabel: text => this.measureLabelWidth(text),
      }
    );
  }

  draw(
    doc,
    physics,
    runtime,
    {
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
    const cull = !targetCtx;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Clear to transparent so body's GPU-composited Light/Twilight background shows through
    if (!targetCtx) {
      ctx.clearRect(0, 0, width, height);
    }

    ctx.translate(width * 0.5 + view.xpan, height * 0.5 + view.ypan);
    ctx.scale(view.zoom, view.zoom);

    const { showEdges } = view;
    const n = doc.nodes.length;
    const draggingIdx = runtime.draggingIndex ?? -1;
    const rawHoveredIdx = runtime.hoveredIndex ?? -1;
    const animateIdx = runtime.animateIndex ?? -1;
    const editorFocusIdx = runtime.editorFocusIndex ?? -1;
    const editorPairIdx = runtime.editorPairIndex ?? -1;
    const popEdge = runtime.popoverEdge || null;
    const hasPopoverEdge = Boolean(
      popEdge &&
      popEdge.i >= 0 && popEdge.i < n &&
      popEdge.j >= 0 && popEdge.j < n &&
      popEdge.i !== popEdge.j
    );
    const visibleMask = runtime.visibleMask || null;

    const effHoverIdx = hoverNodeIdx !== null ? hoverNodeIdx : rawHoveredIdx;
    const effHoverMix = effHoverIdx >= 0 && effHoverIdx < n && animateIdx === -1
      ? Math.max(0, Math.min(1, hoverMix))
      : 0;

    const hasPairFocus = editorFocusIdx >= 0 && editorPairIdx >= 0 && editorFocusIdx !== editorPairIdx;
    const isSpotlightActive = animateIdx >= 0 && animateIdx < n;

    // Committed focus (Spotlight, pinned items, active drag, Score Table cell pair, or EdgePopover)
    // smoothly dims unrelated nodes and background links in lockstep. During Spotlight, the beam takes
    // exclusive stage so cycling through pinned nodes visibly highlights them just like every other node.
    const isActiveDrag = dragVisualActive && draggingIdx >= 0 && draggingIdx < n;
    const committedFocus = hasCommittedFocus(doc, runtime, isActiveDrag);
    const effDimMix = focusDimMix !== null
      ? Math.max(0, Math.min(1, focusDimMix))
      : (committedFocus ? 1 : 0);

    // The Spotlight item, or the item being dragged or pointed at, acts as pinned while held. Under Pinned
    // only that shows its links (visibleEdgeScore) and brings back the hidden items they reach (drawMask);
    // on hover they fade in the way hovering brightens dimmed items. Link strength and the other filters still apply.
    const activeIdx = isSpotlightActive ? animateIdx
      : isActiveDrag ? draggingIdx
      : (effHoverMix > 0.005 ? effHoverIdx : -1);
    const revealMask = runtime.revealMask || null;
    let drawMask = visibleMask;
    if (revealMask && visibleMask && activeIdx >= 0 && visibleMask[activeIdx]) {
      if (this._drawMask.length < n) this._drawMask = new Uint8Array(n);
      drawMask = this._drawMask;
      drawMask.set(visibleMask.subarray(0, n));
      for (const l of doc.nodes[activeIdx].links) {
        if (revealMask[l.target] && visibleEdgeScore(doc, l.edge, null, true, activeIdx) > 0) drawMask[l.target] = 1;
      }
    }
    const revealMix = isSpotlightActive || isActiveDrag ? 1 : effHoverMix;
    const isRevealed = idx => drawMask !== visibleMask && drawMask[idx] === 1 && !visibleMask[idx];

    // Build O(degree) keep mask for nodes that stay at full clarity
    if (effDimMix > 0.005) {
      const focusList = this._focusIndices;
      focusList.length = 0;
      if (isSpotlightActive) {
        focusList.push(animateIdx);
      } else {
        for (let i = 0; i < n; i++) {
          if (doc.nodes[i].locked && (!visibleMask || visibleMask[i])) focusList.push(i);
        }
        if (isActiveDrag) focusList.push(draggingIdx);
      }
      this._focusKeep = fillFocusKeepMask(doc, focusList, this._focusKeep);
      if (editorFocusIdx >= 0 && editorFocusIdx < n) this._focusKeep[editorFocusIdx] = 1;
      if (editorPairIdx >= 0 && editorPairIdx < n) this._focusKeep[editorPairIdx] = 1;
      if (hasPopoverEdge) {
        this._focusKeep[popEdge.i] = 1;
        this._focusKeep[popEdge.j] = 1;
      }
    }

    // Build O(degree) hover keep mask so hovering a node smoothly illuminates both its links and linked neighbor nodes
    const hasHoverKeep = effDimMix > 0.005 && effHoverMix > 0.005 && effHoverIdx >= 0 && effHoverIdx < n;
    if (hasHoverKeep) {
      this._hoverFocusArr[0] = effHoverIdx;
      this._hoverKeep = fillFocusKeepMask(doc, this._hoverFocusArr, this._hoverKeep);
    }

    // Committed full-strength link highlights.
    // During Spotlight, only animateIdx radiates spotlight links so pinned nodes visibly cycle too.
    const isCommittedLinks = idx =>
      isSpotlightActive
        ? idx === animateIdx
        : (doc.nodes[idx].locked || (isActiveDrag && idx === draggingIdx));

    const isPairEdge = (a, b) =>
      (hasPairFocus && (
        (a === editorFocusIdx && b === editorPairIdx) ||
        (a === editorPairIdx && b === editorFocusIdx)
      )) ||
      (hasPopoverEdge && (
        (a === popEdge.i && b === popEdge.j) ||
        (a === popEdge.j && b === popEdge.i)
      ));

    const isPairEndpoint = idx =>
      (hasPairFocus && (idx === editorFocusIdx || idx === editorPairIdx)) ||
      (hasPopoverEdge && (idx === popEdge.i || idx === popEdge.j));

    // Selection border: Spotlight focus, pinned, active hold/drag, edge popover, or drawer/table selection
    const hasSelectedBorder = idx =>
      isCommittedLinks(idx) || idx === editorFocusIdx || isPairEndpoint(idx);

    const isMutedNode = idx => effDimMix > 0.005 && !this._focusKeep[idx];
    const mutedNodeFillAlpha = theme.nodeAlpha + (theme.nodeMutedAlpha - theme.nodeAlpha) * effDimMix;
    const nodeDimRatio = theme.nodeAlpha > 0 ? (theme.nodeMutedAlpha / theme.nodeAlpha) : 0.45;
    const bgEdgeDimScale = 1 + (nodeDimRatio - 1) * effDimMix;

    // 1. Classify visible active edges into 3 non-overlapping z-layers:
    //    background (default), hover-eased (maximizes sat/contrast on hover), committed focus (max sat/contrast).
    const edges = doc.activeEdges || doc.edges;
    const bgEdges = this._bgEdges;
    const hiEdges = this._hiEdges;
    const hoverEdges = this._hoverEdges;
    const labelLayers = this._labelLayers;
    const showLabel = view.showEdgeLabels !== false && EDGE_VISUAL_CONFIG.edgeLabelVisibility !== 'off';
    bgEdges.length = 0;
    hiEdges.length = 0;
    hoverEdges.length = 0;
    for (const layer of labelLayers) layer.length = 0;

    for (let k = 0; k < edges.length; k++) {
      const e = edges[k];
      const dispScore = visibleEdgeScore(doc, e, drawMask, true, activeIdx);
      if (!dispScore) continue;

      const hiA = isCommittedLinks(e.i);
      const hiB = isCommittedLinks(e.j);
      const pairHit = isPairEdge(e.i, e.j);
      const isHoverHit = effHoverMix > 0.005 && (e.i === effHoverIdx || e.j === effHoverIdx);
      const hasAnyLabel = showLabel && e.label;

      if (hiA || hiB || pairHit) {
        hiEdges.push(e);
        if (hasAnyLabel) labelLayers[2].push(e);
      } else if (isHoverHit) {
        hoverEdges.push(e);
        if (hasAnyLabel) labelLayers[1].push(e);
      } else if (showEdges) {
        bgEdges.push(e);
        if (hasAnyLabel) labelLayers[0].push(e);
      }
    }
    // Within each label tier, stronger links claim label space first (stable sort keeps document order on ties)
    const showDir = view.showDirection !== false;
    for (const layer of labelLayers) {
      if (layer.length > 1) layer.sort((a, b) => getEdgeDisplayScore(b, showDir) - getEdgeDisplayScore(a, showDir));
    }

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Precompute node radii once per frame into reusable Float32Array (avoids redundant getNodeDiameter calls)
    if (this._nodeRadii.length < n) {
      this._nodeRadii = new Float32Array(n);
    }
    const nodeRadii = this._nodeRadii;
    if (view.showNodes) {
      for (let i = 0; i < n; i++) {
        nodeRadii[i] = getNodeDiameter(doc.nodes[i], view) * 0.5;
      }
    } else {
      nodeRadii.fill(0, 0, n);
    }

    this._edgePainter.draw(ctx, doc, physics, view, {
      width, height, cull, nodeRadii, bgEdges, hoverEdges, hiEdges, bgEdgeDimScale,
      isPairEdge, isCommittedLinks, effHoverMix, effHoverIdx,
      stable: effDimMix === 0 || effDimMix === 1,
    });

    // 2. Draw Nodes
    let visibleCount = 0;
    if (view.showNodes) {
      const borderWidth = theme.borderWidth / Math.max(view.zoom, 0.35);
      const defaultStroke = `rgba(${theme.defaultBorderRgb},${theme.defaultBorderAlpha})`;
      const selectedStroke = `rgba(${theme.selectedBorderRgb},${theme.selectedBorderAlpha})`;
      ctx.lineWidth = borderWidth;

      for (let k = 0; k < doc.drawOrder.length; k++) {
        const idx = doc.drawOrder[k];
        if (drawMask && !drawMask[idx]) continue;
        visibleCount++;
        const node = doc.nodes[idx];
        const nx = physics.x[idx];
        const ny = physics.y[idx];
        const radius = nodeRadii[idx];
        const extent = radius * view.zoom + 2;
        if (cull && (Math.abs(nx * view.zoom + view.xpan) > width / 2 + extent ||
            Math.abs(ny * view.zoom + view.ypan) > height / 2 + extent)) continue;
        const selected = hasSelectedBorder(idx);
        const muted = !selected && isMutedNode(idx);
        const rgb = getNodeRgb(node, view);
        let fillAlpha = theme.nodeAlpha;
        if (muted) {
          fillAlpha = hasHoverKeep && this._hoverKeep[idx] === 1
            ? mutedNodeFillAlpha + (theme.nodeAlpha - mutedNodeFillAlpha) * effHoverMix
            : mutedNodeFillAlpha;
        }

        const revealed = isRevealed(idx);
        if (revealed) ctx.globalAlpha = revealMix;
        ctx.fillStyle = `rgba(${rgb.r},${rgb.g},${rgb.b},${fillAlpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(nx, ny, radius, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = selected ? selectedStroke : defaultStroke;
        ctx.stroke();
        if (revealed) ctx.globalAlpha = 1;
      }
    } else {
      for (let k = 0; k < doc.drawOrder.length; k++) {
        if (!drawMask || drawMask[doc.drawOrder[k]]) visibleCount++;
      }
    }

    this._drawLabels(ctx, doc, physics, view, {
      width, height, cull, theme, nodeRadii, visibleCount, drawMask, hasSelectedBorder,
      effDimMix, hasHoverKeep, isPairEdge, bgEdgeDimScale, effHoverMix, isRevealed, revealMix,
    });
    ctx.restore();
  }

  /** Grow per-frame label scratch arrays to hold n labels (no allocation once large enough). */
  _ensureLabelSlots(n) {
    const slots = this._labelSlots;
    if (slots.left.length < n) {
      const cap = Math.max(n, slots.left.length * 2, 64);
      slots.left = new Float32Array(cap);
      slots.cy = new Float32Array(cap);
      slots.fullChars = new Int32Array(cap);
      slots.priority = new Uint8Array(cap);
      this._labelOrder = new Int32Array(cap);
      this._labelChars = new Int32Array(cap);
    }
    return slots;
  }

  /** Node label truncated to `chars` (ellipsis included), cached per node until label or length changes. */
  _truncatedLabel(idx, label, chars) {
    let entry = this._labelTextCache[idx];
    if (!entry) {
      entry = { label: '', chars: -1, text: '' };
      this._labelTextCache[idx] = entry;
    }
    if (entry.label !== label || entry.chars !== chars) {
      entry.label = label;
      entry.chars = chars;
      entry.text = truncateLabel(label, chars, 'end');
    }
    return entry.text;
  }

  _drawLabels(ctx, doc, physics, view, {
    width, height, cull, theme, nodeRadii, visibleCount, drawMask, hasSelectedBorder,
    effDimMix, hasHoverKeep, isPairEdge, bgEdgeDimScale, effHoverMix, isRevealed, revealMix,
  }) {
    const edgeCfg = EDGE_VISUAL_CONFIG;
    const rim = this._rimScratch;
    const layers = this._labelLayers;
    const labelCount = layers[0].length + layers[1].length + layers[2].length;

    // Label boxes placed this frame: node labels first, then link labels avoid them
    const labelBoxes = this._labelBoxes;
    labelBoxes.reset();

    // Labels draw in screen pixels (scale(1/zoom) around the pan origin) with fonts snapped to
    // half-pixel steps, so zoom animations reuse the browser's glyph cache instead of
    // re-rasterizing every label at a new world-space font size each frame.
    const labelZoom = view.zoom;
    const snapFontPx = px => Math.round(px * 2) / 2;

    // 3. Draw Labels on top (drawer monospace stack, 400 normal / 600 bold when pinned, dampened zoom curve)
    if (view.showLabels) {
      const nodeScreenPx = snapFontPx(computeLabelFontPx(labelZoom, 'node'));
      const normalFont = `400 ${nodeScreenPx}px ${NODE_LABEL_FONT_FAMILY}`;
      const pinnedFont = `600 ${nodeScreenPx}px ${NODE_LABEL_FONT_FAMILY}`;
      let activeFont = '';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';

      // Large graphs hide labels whose stub cannot fit; small graphs never hide a label
      const allowHide = visibleCount > 40;
      const charW = nodeScreenPx * LABEL_CHAR_WIDTH_EM;
      const halfH = nodeScreenPx * 0.6;
      const isPriorityLabel = idx =>
        hasSelectedBorder(idx) ||
        (effDimMix > 0.005 && this._focusKeep[idx] === 1) ||
        (hasHoverKeep && this._hoverKeep[idx] === 1);

      // Collect on-screen labels in placement order: priority (pinned, focused, hovered) first, then by importance
      const slots = this._ensureLabelSlots(doc.nodes.length);
      const order = this._labelOrder;
      let count = 0;
      for (let pass = 0; pass < 2; pass++) {
        for (let k = 0; k < doc.drawOrder.length; k++) {
          const idx = doc.drawOrder[k];
          if (drawMask && !drawMask[idx]) continue;
          const isPriority = isPriorityLabel(idx);
          if (isPriority !== (pass === 0)) continue;
          const sx = physics.x[idx] * view.zoom + width * 0.5 + view.xpan;
          const sy = physics.y[idx] * view.zoom + height * 0.5 + view.ypan;
          const fullChars = doc.nodes[idx].label.length;
          if (cull && (sx > width + 2 || sx + Math.max(24, fullChars * charW) < -2 || sy + halfH < 0 || sy - halfH > height)) continue;
          order[count] = idx;
          slots.left[count] = sx;
          slots.cy[count] = sy;
          slots.fullChars[count] = fullChars;
          slots.priority[count] = isPriority ? 1 : 0;
          count++;
        }
      }
      slots.count = count;
      layoutNodeLabels(labelBoxes, slots, this._labelChars, { charW, halfH, allowHide });

      // Unconnected labels fade by the same ratio as their dots and links while something is focused;
      // hovering a neighbor brightens its label along with its dot.
      const labelAlpha = idx => {
        let alpha = 1;
        if (effDimMix > 0.005 && !this._focusKeep[idx] && !hasSelectedBorder(idx)) {
          alpha = hasHoverKeep && this._hoverKeep[idx] === 1
            ? bgEdgeDimScale + (1 - bgEdgeDimScale) * effHoverMix
            : bgEdgeDimScale;
        }
        if (isRevealed(idx)) alpha *= revealMix;
        return Math.round(alpha * 1000) / 1000;
      };

      // Pass 0 strokes every halo, pass 1 fills every label, so no halo ever covers a neighbor's text.
      ctx.save();
      ctx.scale(1 / labelZoom, 1 / labelZoom);
      for (let pass = 0; pass < 2; pass++) {
        let activeAlpha = -1;
        let haloStyle = '';
        for (let k = 0; k < count; k++) {
          const chars = this._labelChars[k];
          if (chars === 0) continue;
          const idx = order[k];
          const node = doc.nodes[idx];
          const nextFont = node.locked ? pinnedFont : normalFont;
          if (nextFont !== activeFont) {
            ctx.font = nextFont;
            activeFont = nextFont;
          }
          const alpha = labelAlpha(idx);
          const text = chars >= node.label.length ? node.label : this._truncatedLabel(idx, node.label, chars);
          const x = physics.x[idx] * labelZoom;
          const y = physics.y[idx] * labelZoom;
          if (pass === 0) {
            if (alpha !== activeAlpha) {
              haloStyle = labelHaloStyle(theme.labelHaloRgb, theme.nodeLabelHaloAlpha, alpha);
              activeAlpha = alpha;
            }
            strokeLabelHalo(ctx, haloStyle, text, x, y);
          } else {
            if (alpha !== activeAlpha) {
              ctx.fillStyle = alpha === 1 ? theme.labelFill : `rgba(${theme.labelRgb},${alpha})`;
              activeAlpha = alpha;
            }
            ctx.fillText(text, x, y);
          }
        }
      }
      ctx.restore();
    }

    // 4. Draw singular Edge Labels aligned along each edge at its rim-to-rim midpoint
    const lblVis = edgeCfg.edgeLabelVisibility;
    if (view.showEdgeLabels !== false && labelCount > 0 && lblVis !== 'off') {
      const showNeutralLabels =
        lblVis === 'all' || (lblVis === 'auto' && labelCount <= edgeCfg.edgeLabelAutoMax);
      const zClamped = labelZoom;
      const edgeFontPx = snapFontPx(computeLabelFontPx(zClamped, 'link'));
      const edgeFont = `400 ${edgeFontPx}px ${NODE_LABEL_FONT_FAMILY}`;
      const rotateAlongEdge = edgeCfg.edgeLabelAlign !== 'horizontal';
      const offsetPx = Number(edgeCfg.edgeLabelOffset) || 0;
      const edgeCharW = edgeFontPx * LABEL_CHAR_WIDTH_EM;
      const isPill = edgeCfg.edgeLabelBackdrop === 'pill';
      const boxPadX = isPill ? 5 : 2;
      const boxHalfH = edgeFontPx * 0.5 + (isPill ? 2.5 : 1.5);

      ctx.font = edgeFont;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      ctx.save();
      ctx.scale(1 / zClamped, 1 / zClamped);

      for (let tier = 2; tier >= (showNeutralLabels ? 0 : 1); tier--) {
        for (const e of layers[tier]) {
          const isPairHit = isPairEdge(e.i, e.j);

          const rawText = resolveEdgeDisplayLabel(e);
          if (!rawText) continue;

          const rA = nodeRadii[e.i];
          const rB = nodeRadii[e.j];
          computeRimSegment(physics.x[e.i], physics.y[e.i], rA, physics.x[e.j], physics.y[e.j], rB, rim);
          const rimSpanPx = rim.span * view.zoom;
          if (!isPairHit && rimSpanPx < edgeCfg.edgeLabelMinSpanPx) continue;

          // When aligned along the edge, also cap characters to the visible rim-to-rim span so text stays between circles
          let charBudget = edgeCfg.edgeLabelMaxChars;
          if (rotateAlongEdge && !isPairHit && rimSpanPx > 0) {
            charBudget = linkLabelSpanChars(rimSpanPx, edgeCharW, charBudget);
            if (charBudget === 0) continue;
          }
          let text = truncateLabel(rawText, charBudget, edgeCfg.edgeLabelTruncate);
          if (!text) continue;

          // Edge angle clamped to [-PI/2, +PI/2] so rotated text always reads upright left-to-right,
          // then snapped to LABEL_ANGLE_STEP so moving graphs reuse cached rotated glyphs
          // instead of re-rasterizing every label at a new angle each frame.
          let angle = 0;
          if (rotateAlongEdge && rim.dist > 1e-4) {
            angle = Math.atan2(physics.y[e.j] - physics.y[e.i], physics.x[e.j] - physics.x[e.i]);
            if (angle > Math.PI * 0.5) angle -= Math.PI;
            else if (angle < -Math.PI * 0.5) angle += Math.PI;
            angle = Math.round(angle / LABEL_ANGLE_STEP) * LABEL_ANGLE_STEP;
          }

          const cosA = Math.cos(angle);
          const sinA = Math.sin(angle);
          const worldOffY = -offsetPx / zClamped;
          const anchorX = rim.midX - sinA * worldOffY;
          const anchorY = rim.midY + cosA * worldOffY;

          const sx = anchorX * view.zoom + width * 0.5 + view.xpan;
          const sy = anchorY * view.zoom + height * 0.5 + view.ypan;

          // The selected pair always shows its label; others shrink (centered) to clear placed labels, or hide
          if (isPairHit) {
            labelBoxes.push(sx, sy, cosA, sinA, text.length * edgeCharW * 0.5 + boxPadX, boxHalfH);
          } else {
            const minChars = Math.ceil(text.length * edgeCfg.edgeLabelMinKeep);
            const fitChars = placeCenteredLabel(labelBoxes, sx, sy, cosA, sinA, boxHalfH, edgeCharW, boxPadX, text.length, minChars);
            if (fitChars === 0) continue;
            if (fitChars < text.length) text = truncateLabel(rawText, fitChars, edgeCfg.edgeLabelTruncate);
          }

          ctx.save();
          ctx.translate(anchorX * zClamped, anchorY * zClamped);
          if (angle !== 0) ctx.rotate(angle);

          const restingLabelAlpha = LINK_LABEL_ALPHA_REST * bgEdgeDimScale;
          const labelFocus = tier === 2 ? 1 : (tier === 1 ? effHoverMix : 0);
          const textAlpha = restingLabelAlpha + (LINK_LABEL_ALPHA_FOCUS - restingLabelAlpha) * labelFocus;

          const backdrop = edgeCfg.edgeLabelBackdrop;
          if (backdrop === 'pill') {
            const padX = 5;
            const padY = 2.5;
            const bw = text.length * edgeCharW + padX * 2;
            const bh = edgeFontPx + padY * 2;
            const rx = -bw * 0.5;
            const ry = -bh * 0.5;
            const rad = Math.min(3, bh * 0.5);
            ctx.fillStyle = theme.labelPillFill;
            ctx.strokeStyle = theme.labelPillStroke;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(rx + rad, ry);
            ctx.lineTo(rx + bw - rad, ry);
            ctx.quadraticCurveTo(rx + bw, ry, rx + bw, ry + rad);
            ctx.lineTo(rx + bw, ry + bh - rad);
            ctx.quadraticCurveTo(rx + bw, ry + bh, rx + bw - rad, ry + bh);
            ctx.lineTo(rx + rad, ry + bh);
            ctx.quadraticCurveTo(rx, ry + bh, rx, ry + bh - rad);
            ctx.lineTo(rx, ry + rad);
            ctx.quadraticCurveTo(rx, ry, rx + rad, ry);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
          } else if (backdrop === 'halo') {
            // Full-strength halo at the resting text alpha, fading with the text below it
            const haloStyle = labelHaloStyle(theme.labelHaloRgb, theme.linkLabelHaloAlpha, textAlpha / LINK_LABEL_ALPHA_REST);
            strokeLabelHalo(ctx, haloStyle, text, 0, 0);
          }

          ctx.fillStyle = `rgba(${theme.labelRgb},${textAlpha.toFixed(3)})`;
          ctx.fillText(text, 0, 0);
          ctx.restore();
        }
      }
      ctx.restore();
    }
  }
}
