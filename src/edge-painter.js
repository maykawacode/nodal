import {
  EDGE_VISUAL_CONFIG, computeRimSegment, getEdgeDisplayScore, getNodeRgb,
  hexToRgb, isDirectionalEdge, scoreToEdgeWeight, edgeWeightZoomBoost,
} from './visuals.js';

export class EdgePainter {
  constructor() {
    this._rimScratch = {};
    this._rgbScratch = {};
  }

  draw(ctx, doc, physics, view, {
    width, height, cull, nodeRadii, bgEdges, hoverEdges, hiEdges, bgEdgeDimScale,
    isPairEdge, isCommittedLinks, effHoverMix, effHoverIdx, stable,
  }) {
    const { showEdges, twilight: isTwilight } = view;
    // Links that only show while hovered fade in from nothing when they are hidden at rest:
    // links turned off, or Pinned only (which shows only links touching a pinned item)
    const hoverFromZero = !showEdges || Boolean(view.filters?.pinnedNodes);
    const showDirection = view.showDirection !== false;
    const pad = 24 + EDGE_VISUAL_CONFIG.maxEdgeWeight * view.zoom;
    const left = (-width / 2 - view.xpan - pad) / view.zoom;
    const right = (width / 2 - view.xpan + pad) / view.zoom;
    const top = (-height / 2 - view.ypan - pad) / view.zoom;
    const bottom = (height / 2 - view.ypan + pad) / view.zoom;
    // Scores rebuild activeEdges. Color stops can survive motion, gradients cannot.
    const key = JSON.stringify([isTwilight, showDirection, bgEdgeDimScale, EDGE_VISUAL_CONFIG]);
    if (stable && (this._key !== key || this._edges !== doc.activeEdges)) {
      this._resting = new WeakMap();
      this._key = key;
      this._edges = doc.activeEdges;
    }

    const edgeCfg = EDGE_VISUAL_CONFIG;
    const rim = this._rimScratch;
    const rgbScratch = this._rgbScratch;
    const defaultAlpha = isTwilight ? edgeCfg.defaultAlphaTwilight : edgeCfg.defaultAlphaLight;
    const baseLinkRgb = hexToRgb(isTwilight ? edgeCfg.linkColorTwilight : edgeCfg.linkColorLight);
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

    const style = (e, background) => {
      if (background && stable) {
        const cached = this._resting.get(e);
        if (cached) return cached;
      }
      const pairHit = !background && isPairEdge(e.i, e.j);
      const wA = (isCommittedLinks(e.i) || pairHit)
        ? 1
        : (effHoverMix > 0.005 && e.i === effHoverIdx ? effHoverMix : 0);
      const wB = (isCommittedLinks(e.j) || pairHit)
        ? 1
        : (effHoverMix > 0.005 && e.j === effHoverIdx ? effHoverMix : 0);
      const focusMix = wA > wB ? wA : wB;
      const isHoverOnly = focusMix > 0 && wA < 1 && wB < 1;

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

      // Blend resting link color smoothly toward weighted endpoint focus color
      let rgb = baseLinkRgb;
      const wSum = wA + wB;
      if (focusMix > 0.005 && wSum > 0) {
        let fRgb = baseLinkRgb;
        if (edgeCfg.focusColorMode !== 'link') {
          const cA = getNodeRgb(doc.nodes[e.i], view);
          const cB = getNodeRgb(doc.nodes[e.j], view);
          rgbScratch.r = (cA.r * wA + cB.r * wB) / wSum;
          rgbScratch.g = (cA.g * wA + cB.g * wB) / wSum;
          rgbScratch.b = (cA.b * wA + cB.b * wB) / wSum;
          fRgb = rgbScratch;
        }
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
      const restingStrongAlpha = isHoverOnly && hoverFromZero
        ? 0
        : defaultAlpha * scoreAlphaScale * bgEdgeDimScale;
      const restingWeakAlpha = isHoverOnly && hoverFromZero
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
      const stopB = isDir ? formatStopColor(rgb, satB, alphaB, boostB) : stopA;
      const result = { isDir, weakIsB, stopA, stopB, edgeWeight: scoreToEdgeWeight(dispScore) };
      if (background && stable) this._resting.set(e, result);
      return result;
    };

    const arrowWidth = (Number(edgeCfg.chevronWidth) || 1.4) / zScale;
    // Cached styles hold zoom-independent widths; the zoomed-out floor is added per draw.
    const widthBoost = edgeWeightZoomBoost(view.zoom);
    // At overview scale thousands of background arrows share the same stroke.
    const batch = cull && showDirection && bgEdges.length > 1000 && !edgeCfg.edgeScoreAlpha &&
      arrowWidth >= (edgeCfg.maxEdgeWeight + widthBoost) * 0.22 && typeof Path2D !== 'undefined';
    const arrows = batch ? new Path2D() : null;
    let arrowColor;

    const stroke = (e, background) => {
      const xA = physics.x[e.i];
      const yA = physics.y[e.i];
      const xB = physics.x[e.j];
      const yB = physics.y[e.j];
      // Keep crossing lines even if both endpoints are outside the viewport.
      if (cull && ((xA < left && xB < left) || (xA > right && xB > right) ||
          (yA < top && yB < top) || (yA > bottom && yB > bottom))) return;

      const styled = style(e, background);
      const { isDir, weakIsB, stopA, stopB } = styled;
      const edgeWeight = styled.edgeWeight + widthBoost;

      const rA = nodeRadii[e.i];
      const rB = nodeRadii[e.j];
      if (isDir) {
        computeRimSegment(xA, yA, rA, xB, yB, rB, rim);
      }

      ctx.lineWidth = edgeWeight;
      const strongStop = weakIsB ? stopA : stopB;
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

      const widthScale = Number(edgeCfg.chevronWidthScale) || 0;
      if (isDir && widthScale > 0 && rim.span > 1 && rim.dist > 1e-4) {
        const halfSpan = Math.max(
          edgeWeight * 0.5 * widthScale,
          ((Number(edgeCfg.chevronMinSpan) || 0) * 0.5) / zScale
        );
        const backLen = halfSpan / chevTan;
        const gap = (Number(edgeCfg.chevronGap) || 0) / zScale;
        if (rim.span > backLen * 1.2 + gap) {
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

          if (background && arrows) {
            arrows.moveTo(w1x, w1y);
            arrows.lineTo(tipX, tipY);
            arrows.lineTo(w2x, w2y);
            arrowColor = strongStop;
            return;
          }
          ctx.strokeStyle = strongStop;
          ctx.lineWidth = Math.max(arrowWidth, edgeWeight * 0.22);
          ctx.beginPath();
          ctx.moveTo(w1x, w1y);
          ctx.lineTo(tipX, tipY);
          ctx.lineTo(w2x, w2y);
          ctx.stroke();
        }
      }
    };

    for (const e of bgEdges) stroke(e, true);
    if (arrows && arrowColor) {
      ctx.strokeStyle = arrowColor;
      ctx.lineWidth = arrowWidth;
      ctx.stroke(arrows);
    }
    for (const e of hoverEdges) stroke(e, false);
    for (const e of hiEdges) stroke(e, false);
  }
}
