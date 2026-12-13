// HiDPI HTML5 2D Canvas renderer for Nodal.
// Renders compact activeEdges with neutral resting links, emitter-strong directional gradients,
// weak-side chevrons, rotated edge labels, translucent nodes, zoom-compensated labels, and exact hit-testing.

import { PHYSICS_DEFAULTS } from './config.js';
import {
  EDGE_VISUAL_CONFIG,
  NODE_LABEL_FONT_FAMILY,
  computeRimSegment,
  edgePassesFilters,
  getEdgeDisplayScore,
  getNodeDiameter,
  getNodeRgb,
  getThemeVisuals,
  hasVisiblePinnedNode,
  hexToRgb,
  fillFocusKeepMask,
  isDirectionalEdge,
  resolveEdgeDisplayLabel,
  scoreToEdgeWeight,
  truncateEdgeLabel,
} from './visuals.js';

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
    this.ctx = canvas.getContext('2d');
    this.width = 800;
    this.height = 600;
    this.left = 0;
    this.top = 0;
    this.dpr = 1;

    // Reusable per-frame scratch buffers (zero GC allocations during draw)
    this._bgEdges = [];
    this._hiEdges = [];
    this._hoverEdges = [];
    this._labeledEdges = [];
    this._focusIndices = [];
    this._focusKeep = new Uint8Array(0);
    this._hoverKeep = new Uint8Array(0);
    this._hoverFocusArr = [0];
    this._nodeRadii = new Float32Array(0);
    this._placedBoxes = new Float32Array(256); // flat 4-stride [x0, y0, x1, y1, ...]
    this._placedCount = 0;
    this._labelWidthCache = new Map();
    this._rimScratch = { rimAx: 0, rimAy: 0, rimBx: 0, rimBy: 0, midX: 0, midY: 0, span: 0, dist: 0 };
    this._rgbScratch = { r: 0, g: 0, b: 0 };
    this._cachedLinkLightHex = '';
    this._cachedLinkLightRgb = null;
    this._cachedLinkTwilightHex = '';
    this._cachedLinkTwilightRgb = null;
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

  /**
   * Screen-space edge hit-testing along visible rim-to-rim segments.
   * Respects edge filters, strength range, visibleMask, and showEdges visibility,
   * preferring focused/highlighted links over background links.
   */
  hitTestEdge(sx, sy, doc, physics, runtime = {}) {
    if (!doc || !physics) return null;
    const view = doc.view;
    const { edgeLower, edgeUpper, showEdges } = view;
    const showDirection = view.showDirection !== false;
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
      if (!edgePassesFilters(doc, e)) continue;
      const dispScore = getEdgeDisplayScore(e, showDirection);
      if (dispScore <= 0 || dispScore < edgeLower || dispScore > edgeUpper) continue;
      if (visibleMask && (!visibleMask[e.i] || !visibleMask[e.j])) continue;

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

      const hitTol = Math.max(9, scoreToEdgeWeight(dispScore) * zoom * 0.5 + 5);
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

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Clear to transparent so body's GPU-composited Light/Twilight background shows through
    if (!targetCtx) {
      ctx.clearRect(0, 0, width, height);
    }

    ctx.translate(width * 0.5 + view.xpan, height * 0.5 + view.ypan);
    ctx.scale(view.zoom, view.zoom);

    const { edgeLower, edgeUpper, showEdges } = view;
    const showDirection = view.showDirection !== false;
    const isTwilight = Boolean(view.twilight);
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

    // Committed focus (Spotlight tour/walk, pinned items, or active hold/drag) mutes unrelated nodes
    // while leaving neutral gray links untouched. During Spotlight, the spotlight beam takes exclusive stage
    // so cycling through pinned nodes visibly highlights them just like every other node.
    const isActiveDrag = dragVisualActive && draggingIdx >= 0 && draggingIdx < n;
    const hasCommittedFocus =
      isSpotlightActive ||
      isActiveDrag ||
      hasVisiblePinnedNode(doc, visibleMask);
    const effDimMix = focusDimMix !== null
      ? Math.max(0, Math.min(1, focusDimMix))
      : (hasCommittedFocus ? 1 : 0);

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

    // Selection border: Spotlight focus, pinned, active hold/drag, edge popover, or drawer/table selection
    const hasSelectedBorder = idx =>
      isSpotlightActive
        ? (idx === animateIdx || idx === editorFocusIdx || idx === editorPairIdx || (hasPopoverEdge && (idx === popEdge.i || idx === popEdge.j)))
        : (
          doc.nodes[idx].locked ||
          (isActiveDrag && idx === draggingIdx) ||
          idx === editorFocusIdx ||
          idx === editorPairIdx ||
          (hasPopoverEdge && (idx === popEdge.i || idx === popEdge.j))
        );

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
    const labeledEdges = this._labeledEdges;
    bgEdges.length = 0;
    hiEdges.length = 0;
    hoverEdges.length = 0;
    labeledEdges.length = 0;

    for (let k = 0; k < edges.length; k++) {
      const e = edges[k];
      if (!edgePassesFilters(doc, e)) continue;
      const dispScore = getEdgeDisplayScore(e, showDirection);
      if (dispScore <= 0 || dispScore < edgeLower || dispScore > edgeUpper) continue;
      if (visibleMask && (!visibleMask[e.i] || !visibleMask[e.j])) continue;

      const hiA = isCommittedLinks(e.i);
      const hiB = isCommittedLinks(e.j);
      const pairHit = isPairEdge(e.i, e.j);
      const isHoverHit = effHoverMix > 0.005 && (e.i === effHoverIdx || e.j === effHoverIdx);
      const hasAnyLabel = Boolean(e.label);

      if (hiA || hiB || pairHit) {
        hiEdges.push(e);
        if (hasAnyLabel) labeledEdges.push({ edge: e, tier: 2 });
      } else if (isHoverHit) {
        hoverEdges.push(e);
        if (hasAnyLabel) labeledEdges.push({ edge: e, tier: 1 });
      } else if (showEdges) {
        bgEdges.push(e);
        if (hasAnyLabel) labeledEdges.push({ edge: e, tier: 0 });
      }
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

    const edgeCfg = EDGE_VISUAL_CONFIG;
    const rim = this._rimScratch;
    const rgbScratch = this._rgbScratch;
    const defaultAlpha = isTwilight ? edgeCfg.defaultAlphaTwilight : edgeCfg.defaultAlphaLight;
    let baseLinkRgb;
    if (isTwilight) {
      if (this._cachedLinkTwilightHex !== edgeCfg.linkColorTwilight || !this._cachedLinkTwilightRgb) {
        this._cachedLinkTwilightHex = edgeCfg.linkColorTwilight;
        this._cachedLinkTwilightRgb = hexToRgb(edgeCfg.linkColorTwilight);
      }
      baseLinkRgb = this._cachedLinkTwilightRgb;
    } else {
      if (this._cachedLinkLightHex !== edgeCfg.linkColorLight || !this._cachedLinkLightRgb) {
        this._cachedLinkLightHex = edgeCfg.linkColorLight;
        this._cachedLinkLightRgb = hexToRgb(edgeCfg.linkColorLight);
      }
      baseLinkRgb = this._cachedLinkLightRgb;
    }
    const neutralGray = isTwilight ? 128 : 184;
    const zScale = Math.max(view.zoom, 0.35);
    const chevHalfRad = ((Number(edgeCfg.chevronAngleDeg) || 38) * Math.PI) / 180;
    const chevTan = Math.max(0.25, Math.tan(chevHalfRad));

    const formatStopColor = (rgb, sat, alpha, contrastBoost) => {
      let r = neutralGray + (rgb.r - neutralGray) * sat;
      let g = neutralGray + (rgb.g - neutralGray) * sat;
      let b = neutralGray + (rgb.b - neutralGray) * sat;
      if (contrastBoost > 0) {
        if (isTwilight) {
          r += (255 - r) * contrastBoost;
          g += (255 - g) * contrastBoost;
          b += (255 - b) * contrastBoost;
        } else {
          const keep = 1 - contrastBoost;
          r *= keep;
          g *= keep;
          b *= keep;
        }
      }
      return `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${alpha.toFixed(3)})`;
    };

    const resolveFocusRgb = (e, focusMode) => {
      if (edgeCfg.focusColorMode === 'link') return baseLinkRgb;
      const hiA = isCommittedLinks(e.i);
      const hiB = isCommittedLinks(e.j);
      const hovA = effHoverMix > 0.005 && e.i === effHoverIdx;
      const hovB = effHoverMix > 0.005 && e.j === effHoverIdx;
      const pairHit = isPairEdge(e.i, e.j);

      if (focusMode === 'hover') {
        return getNodeRgb(doc.nodes[hovA ? e.i : e.j], view);
      }
      if (pairHit || (hiA && hiB)) {
        const cA = getNodeRgb(doc.nodes[e.i], view);
        const cB = getNodeRgb(doc.nodes[e.j], view);
        rgbScratch.r = (cA.r + cB.r) * 0.5;
        rgbScratch.g = (cA.g + cB.g) * 0.5;
        rgbScratch.b = (cA.b + cB.b) * 0.5;
        return rgbScratch;
      }
      // Single committed endpoint (pinned/dragged) + other endpoint hovered:
      // smoothly blend toward the exact 50/50 pair color as if the hovered node were pinned.
      if (hiA && hovB) {
        const cA = getNodeRgb(doc.nodes[e.i], view);
        const cB = getNodeRgb(doc.nodes[e.j], view);
        const mix = 0.5 * effHoverMix;
        rgbScratch.r = cA.r + (cB.r - cA.r) * mix;
        rgbScratch.g = cA.g + (cB.g - cA.g) * mix;
        rgbScratch.b = cA.b + (cB.b - cA.b) * mix;
        return rgbScratch;
      }
      if (hiB && hovA) {
        const cA = getNodeRgb(doc.nodes[e.i], view);
        const cB = getNodeRgb(doc.nodes[e.j], view);
        const mix = 0.5 * effHoverMix;
        rgbScratch.r = cB.r + (cA.r - cB.r) * mix;
        rgbScratch.g = cB.g + (cA.g - cB.g) * mix;
        rgbScratch.b = cB.b + (cA.b - cB.b) * mix;
        return rgbScratch;
      }
      return getNodeRgb(doc.nodes[hiA ? e.i : e.j], view);
    };

    // Separate link color scheme (starts neutral gray):
    // - Non-directional edges & the strong (emitter) side share default saturation & alpha
    // - The weaker side of directional edges drops saturation & alpha proportionally
    // - A very small open chevron sits at the weak side pointing toward the weaker node
    // - Focus / hover maximizes saturation & contrast on all edges of the focused node
    const strokeUnifiedEdge = (e, focusMix, focusMode = 'none') => {
      const xA = physics.x[e.i];
      const yA = physics.y[e.i];
      const xB = physics.x[e.j];
      const yB = physics.y[e.j];

      const isDir = showDirection && isDirectionalEdge(e);
      let tA = 1;
      let tB = 1;
      let weakIsB = true;
      if (isDir) {
        const ab = Number.isFinite(e.ab) ? e.ab : e.score;
        const ba = Number.isFinite(e.ba) ? e.ba : e.score;
        // 'source' (default): emitter/strong side gets high sat & alpha; weak side gets low + chevron
        const vA = edgeCfg.gradientPolarity === 'target' ? ba : ab;
        const vB = edgeCfg.gradientPolarity === 'target' ? ab : ba;
        const hi = Math.max(vA, vB, 1e-6);
        tA = vA / hi;
        tB = vB / hi;
        weakIsB = vA >= vB;
      }

      // Blend resting link color smoothly toward focus color (node color or link color)
      let rgb = baseLinkRgb;
      if (focusMix > 0.005) {
        const fRgb = resolveFocusRgb(e, focusMode);
        if (focusMix >= 0.995) {
          rgb = fRgb;
        } else {
          rgbScratch.r = baseLinkRgb.r + (fRgb.r - baseLinkRgb.r) * focusMix;
          rgbScratch.g = baseLinkRgb.g + (fRgb.g - baseLinkRgb.g) * focusMix;
          rgbScratch.b = baseLinkRgb.b + (fRgb.b - baseLinkRgb.b) * focusMix;
          rgb = rgbScratch;
        }
      }

      const dispScore = getEdgeDisplayScore(e, showDirection);
      const scoreAlphaAmt = Math.max(0, Math.min(1, Number(edgeCfg.edgeScoreAlpha) || 0));
      const scoreAlphaScale = scoreAlphaAmt > 0
        ? (1 - scoreAlphaAmt) + scoreAlphaAmt * dispScore
        : 1;
      const restingStrongAlpha = focusMode === 'hover' && !showEdges
        ? 0
        : defaultAlpha * scoreAlphaScale * bgEdgeDimScale;
      const restingWeakAlpha = focusMode === 'hover' && !showEdges
        ? 0
        : edgeCfg.weakAlpha * bgEdgeDimScale;

      const strongSat = edgeCfg.defaultSat + (edgeCfg.focusSat - edgeCfg.defaultSat) * focusMix;
      const strongAlpha = restingStrongAlpha + (edgeCfg.focusAlpha - restingStrongAlpha) * focusMix;
      const strongBoost = edgeCfg.focusContrastBoost * focusMix;

      const weakSat = edgeCfg.weakSat + (Math.min(0.30, edgeCfg.weakSat + 0.10) - edgeCfg.weakSat) * focusMix;
      const weakAlpha = restingWeakAlpha + (Math.min(0.28, edgeCfg.weakAlpha * 2.2 + 0.06) - restingWeakAlpha) * focusMix;

      const satA = weakSat + (strongSat - weakSat) * tA;
      const satB = weakSat + (strongSat - weakSat) * tB;
      const alphaA = weakAlpha + (strongAlpha - weakAlpha) * tA;
      const alphaB = weakAlpha + (strongAlpha - weakAlpha) * tB;
      const boostA = strongBoost * tA;
      const boostB = strongBoost * tB;

      const stopA = formatStopColor(rgb, satA, alphaA, boostA);
      const stopB = formatStopColor(rgb, satB, alphaB, boostB);

      const rA = nodeRadii[e.i];
      const rB = nodeRadii[e.j];
      if (isDir) {
        computeRimSegment(xA, yA, rA, xB, yB, rB, rim);
      }

      const edgeWeight = scoreToEdgeWeight(dispScore);
      ctx.lineWidth = edgeWeight;
      const strongStop = tA >= tB ? stopA : stopB;
      if (!isDir || rim.span <= 1) {
        ctx.strokeStyle = strongStop;
      } else {
        const grad = ctx.createLinearGradient(rim.rimAx, rim.rimAy, rim.rimBx, rim.rimBy);
        grad.addColorStop(0, stopA);
        grad.addColorStop(1, stopB);
        ctx.strokeStyle = grad;
      }

      ctx.beginPath();
      ctx.moveTo(xA, yA);
      ctx.lineTo(xB, yB);
      ctx.stroke();

      // Open chevron at the weak side pointing toward the weaker node:
      // bridges the full width of the edge and matches the strong side's exact color & alpha
      const widthScale = Number(edgeCfg.chevronWidthScale) || 0;
      if (isDir && widthScale > 0 && rim.span > 1 && rim.dist > 1e-4) {
        const halfSpan = Math.max(
          edgeWeight * 0.5 * widthScale,
          ((Number(edgeCfg.chevronMinSpan) || 0) * 0.5) / zScale
        );
        const backLen = halfSpan / chevTan;
        const gap = (Number(edgeCfg.chevronGap) || 0) / zScale;
        if (rim.span > backLen * 1.2 + gap) {
          // Unit vector pointing FROM strong node TOWARD weak node
          const ux = (weakIsB ? (xB - xA) : (xA - xB)) / rim.dist;
          const uy = (weakIsB ? (yB - yA) : (yA - yB)) / rim.dist;
          const px = -uy;
          const py = ux;
          const rimX = weakIsB ? rim.rimBx : rim.rimAx;
          const rimY = weakIsB ? rim.rimBy : rim.rimAy;
          const tipX = rimX - ux * gap;
          const tipY = rimY - uy * gap;
          const baseX = tipX - ux * backLen;
          const baseY = tipY - uy * backLen;

          const w1x = baseX + px * halfSpan;
          const w1y = baseY + py * halfSpan;
          const w2x = baseX - px * halfSpan;
          const w2y = baseY - py * halfSpan;

          ctx.strokeStyle = strongStop;
          ctx.lineWidth = Math.max((Number(edgeCfg.chevronWidth) || 1.4) / zScale, edgeWeight * 0.22);
          ctx.beginPath();
          ctx.moveTo(w1x, w1y);
          ctx.lineTo(tipX, tipY);
          ctx.lineTo(w2x, w2y);
          ctx.stroke();
        }
      }
    };

    // 1a. Background edges in separate neutral-gray link scheme
    if (showEdges && bgEdges.length > 0) {
      for (let m = 0; m < bgEdges.length; m++) {
        strokeUnifiedEdge(bgEdges[m], 0, 'none');
      }
    }

    // 1b. Hover edges smoothly eased toward maximum saturation & contrast (single pass, no double-draw)
    if (hoverEdges.length > 0 && effHoverMix > 0.005) {
      for (let m = 0; m < hoverEdges.length; m++) {
        strokeUnifiedEdge(hoverEdges[m], effHoverMix, 'hover');
      }
    }

    // 1c. Committed focus edges (pinned / dragged / Spotlight / table pair) at maximum saturation & contrast
    if (hiEdges.length > 0) {
      for (let m = 0; m < hiEdges.length; m++) {
        strokeUnifiedEdge(hiEdges[m], 1, 'focus');
      }
    }

    // 2. Draw Nodes
    let visibleCount = 0;
    if (view.showNodes) {
      const borderWidth = theme.borderWidth / Math.max(view.zoom, 0.35);
      const defaultStroke = `rgba(${theme.defaultBorderRgb},${theme.defaultBorderAlpha})`;
      const selectedStroke = `rgba(${theme.selectedBorderRgb},${theme.selectedBorderAlpha})`;
      ctx.lineWidth = borderWidth;

      for (let k = 0; k < doc.drawOrder.length; k++) {
        const idx = doc.drawOrder[k];
        if (visibleMask && !visibleMask[idx]) continue;
        visibleCount++;
        const node = doc.nodes[idx];
        const nx = physics.x[idx];
        const ny = physics.y[idx];
        const radius = nodeRadii[idx];
        const selected = hasSelectedBorder(idx);
        const muted = !selected && isMutedNode(idx);
        const rgb = getNodeRgb(node, view);
        let fillAlpha = theme.nodeAlpha;
        if (muted) {
          fillAlpha = hasHoverKeep && this._hoverKeep[idx] === 1
            ? mutedNodeFillAlpha + (theme.nodeAlpha - mutedNodeFillAlpha) * effHoverMix
            : mutedNodeFillAlpha;
        }

        ctx.fillStyle = `rgba(${rgb.r},${rgb.g},${rgb.b},${fillAlpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(nx, ny, radius, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = selected ? selectedStroke : defaultStroke;
        ctx.stroke();
      }
    } else {
      for (let k = 0; k < doc.drawOrder.length; k++) {
        if (!visibleMask || visibleMask[doc.drawOrder[k]]) visibleCount++;
      }
    }

    // Flat zero-GC label box registry (4-stride Float32Array: [x0, y0, x1, y1, ...])
    this._placedCount = 0;
    const isBoxBlocked = (x0, y0, x1, y1) => {
      const boxes = this._placedBoxes;
      const end = this._placedCount * 4;
      for (let p = 0; p < end; p += 4) {
        if (x0 < boxes[p + 2] && x1 > boxes[p] && y0 < boxes[p + 3] && y1 > boxes[p + 1]) {
          return true;
        }
      }
      return false;
    };
    const pushBox = (x0, y0, x1, y1) => {
      const off = this._placedCount * 4;
      if (off + 4 > this._placedBoxes.length) {
        const grown = new Float32Array(this._placedBoxes.length * 2);
        grown.set(this._placedBoxes);
        this._placedBoxes = grown;
      }
      const boxes = this._placedBoxes;
      boxes[off] = x0;
      boxes[off + 1] = y0;
      boxes[off + 2] = x1;
      boxes[off + 3] = y1;
      this._placedCount++;
    };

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

      const drawOneLabel = (idx, priority) => {
        const node = doc.nodes[idx];
        const nx = physics.x[idx];
        const ny = physics.y[idx];
        const sx = nx * view.zoom + width * 0.5 + view.xpan;
        const sy = ny * view.zoom + height * 0.5 + view.ypan;
        const estW = Math.max(24, node.label.length * 6.8);
        const x0 = sx - 2;
        const x1 = sx + estW + 4;
        const y0 = sy - 6.5;
        const y1 = sy + 6.5;

        if (useDecollision && !priority && isBoxBlocked(x0, y0, x1, y1)) {
          return;
        }
        // Always record node label boxes so edge labels never paint over item names
        pushBox(x0, y0, x1, y1);

        const nextFont = node.locked ? pinnedFont : normalFont;
        if (nextFont !== activeFont) {
          ctx.font = nextFont;
          activeFont = nextFont;
        }
        ctx.fillText(node.label, nx, ny);
      };

      // Priority pass: pinned, dragged, hovered, drawer-focused, and connected focus/hover neighbors render first
      if (useDecollision) {
        const isPriorityLabel = idx =>
          hasSelectedBorder(idx) ||
          idx === rawHoveredIdx ||
          (effDimMix > 0.005 && this._focusKeep[idx] === 1) ||
          (hasHoverKeep && this._hoverKeep[idx] === 1);
        for (let k = 0; k < doc.drawOrder.length; k++) {
          const idx = doc.drawOrder[k];
          if (visibleMask && !visibleMask[idx]) continue;
          if (isPriorityLabel(idx)) drawOneLabel(idx, true);
        }
        for (let k = 0; k < doc.drawOrder.length; k++) {
          const idx = doc.drawOrder[k];
          if (visibleMask && !visibleMask[idx]) continue;
          if (!isPriorityLabel(idx)) drawOneLabel(idx, false);
        }
      } else {
        for (let k = 0; k < doc.drawOrder.length; k++) {
          const idx = doc.drawOrder[k];
          if (visibleMask && !visibleMask[idx]) continue;
          drawOneLabel(idx, true);
        }
      }
    }

    // 4. Draw singular Edge Labels aligned along each edge at its rim-to-rim midpoint
    const lblVis = edgeCfg.edgeLabelVisibility;
    if (view.showEdgeLabels !== false && labeledEdges.length > 0 && lblVis !== 'off') {
      const showNeutralLabels =
        lblVis === 'all' || (lblVis === 'auto' && labeledEdges.length <= edgeCfg.edgeLabelAutoMax);
      const zClamped = Math.max(view.zoom, 0.25);
      const edgeFontPx = Math.max(8, Math.min(14, Number(edgeCfg.edgeLabelFontSize) || 10));
      const worldFontSize = edgeFontPx / zClamped;
      const edgeFont = `400 ${worldFontSize.toFixed(2)}px ${NODE_LABEL_FONT_FAMILY}`;
      const rotateAlongEdge = edgeCfg.edgeLabelAlign !== 'horizontal';
      const offsetPx = Number(edgeCfg.edgeLabelOffset) || 0;

      // Sort priority tiers descending: committed/pair (2) -> hover (1) -> neutral (0)
      labeledEdges.sort((a, b) => b.tier - a.tier);

      ctx.font = edgeFont;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const haloStroke = isTwilight ? 'rgba(26,30,42,0.88)' : 'rgba(255,255,255,0.92)';
      const pillFill = isTwilight ? 'rgba(24,28,39,0.86)' : 'rgba(255,255,255,0.88)';
      const pillStroke = isTwilight ? 'rgba(255,255,255,0.16)' : 'rgba(20,20,20,0.12)';

      for (let m = 0; m < labeledEdges.length; m++) {
        const entry = labeledEdges[m];
        if (entry.tier === 0 && !showNeutralLabels) continue;
        const e = entry.edge;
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
          const fitChars = Math.floor((rimSpanPx - 10) / (edgeFontPx * 0.62));
          if (fitChars < 5) continue;
          charBudget = Math.min(charBudget, fitChars);
        }
        const text = truncateEdgeLabel(rawText, charBudget, edgeCfg.edgeLabelTruncate);
        if (!text) continue;

        // Edge angle clamped to [-PI/2, +PI/2] so rotated text always reads upright left-to-right
        let angle = 0;
        if (rotateAlongEdge && rim.dist > 1e-4) {
          angle = Math.atan2(physics.y[e.j] - physics.y[e.i], physics.x[e.j] - physics.x[e.i]);
          if (angle > Math.PI * 0.5) angle -= Math.PI;
          else if (angle < -Math.PI * 0.5) angle += Math.PI;
        }

        const cosA = Math.cos(angle);
        const sinA = Math.sin(angle);
        const worldOffY = -offsetPx / zClamped;
        const anchorX = rim.midX - sinA * worldOffY;
        const anchorY = rim.midY + cosA * worldOffY;

        const sx = anchorX * view.zoom + width * 0.5 + view.xpan;
        const sy = anchorY * view.zoom + height * 0.5 + view.ypan;
        const halfW = (text.length * (edgeFontPx * 0.62) + 8) * 0.5;
        const halfH = edgeFontPx * 0.65 + 2;
        const effHalfW = rotateAlongEdge ? (Math.abs(cosA) * halfW + Math.abs(sinA) * halfH) * 0.85 : halfW;
        const effHalfH = rotateAlongEdge ? (Math.abs(sinA) * halfW + Math.abs(cosA) * halfH) * 0.85 : halfH;
        const x0 = sx - effHalfW;
        const x1 = sx + effHalfW;
        const y0 = sy - effHalfH;
        const y1 = sy + effHalfH;

        if (!isPairHit && isBoxBlocked(x0, y0, x1, y1)) {
          continue;
        }
        pushBox(x0, y0, x1, y1);

        ctx.save();
        ctx.translate(anchorX, anchorY);
        if (angle !== 0) ctx.rotate(angle);

        const backdrop = edgeCfg.edgeLabelBackdrop;
        if (backdrop === 'pill') {
          const padX = 5 / zClamped;
          const padY = 2.5 / zClamped;
          const bw = (text.length * edgeFontPx * 0.61) / zClamped + padX * 2;
          const bh = worldFontSize + padY * 2;
          const rx = -bw * 0.5;
          const ry = -bh * 0.5;
          const rad = Math.min(3 / zClamped, bh * 0.5);
          ctx.fillStyle = pillFill;
          ctx.strokeStyle = pillStroke;
          ctx.lineWidth = 1 / zClamped;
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
          ctx.strokeStyle = haloStroke;
          ctx.lineWidth = 3.5 / zClamped;
          ctx.lineJoin = 'round';
          ctx.strokeText(text, 0, 0);
        }

        const textAlpha = entry.tier === 2
          ? 0.92
          : (entry.tier === 1 ? 0.5 + 0.42 * effHoverMix : 0.68 * bgEdgeDimScale);
        ctx.fillStyle = isTwilight
          ? `rgba(244,241,234,${textAlpha.toFixed(3)})`
          : `rgba(28,28,28,${textAlpha.toFixed(3)})`;
        ctx.fillText(text, 0, 0);
        ctx.restore();
      }
    }

    ctx.restore();
  }
}
