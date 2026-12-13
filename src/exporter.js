// Pure-JS 1:1 vector SVG exporter, PNG capture, Excel (.xlsx), CSV, and blank template export.
// Shares visual encoding with CanvasRenderer via visuals.js so exports match the screen.

import { PALETTE } from './config.js';
import {
  EDGE_VISUAL_CONFIG,
  NODE_LABEL_FONT_FAMILY,
  computeLabelFontPx,
  edgePassesFilters,
  getEdgeDisplayScore,
  getNodeDiameter,
  getNodeHex,
  getThemeVisuals,
  hasVisiblePinnedNode,
  fillFocusKeepMask,
  lerpHex,
  scoreToEdgeWeight,
} from './visuals.js';
import { serializeMatrixToCsv } from './csv.js';
import { buildXlsxWorkbookBytes } from './xlsx.js';
import { BLANK_TEMPLATE_CSV } from './sample-data.js';
import { downloadBlob, displayFileStem } from './file-io.js';
import { computeFitView } from './renderer.js';

function xmlEscape(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function stripExportStem(baseName) {
  const stem = displayFileStem(baseName);
  return stem === 'Untitled' && !baseName ? 'network' : stem;
}

/**
 * Compute a clean figure-centered camera { zoom, xpan, ypan } ignoring open sidebars/toolbars
 * so exported SVGs and PNGs never inherit UI chrome gutters.
 */
export function computeFigureFrame(doc, physics, width, height, visibleMask = null, measureLabel = null) {
  const fitted = computeFitView(
    doc,
    physics,
    { width, height, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
    {
      visibleMask,
      fillRatio: 0.92,
      minMarginPx: 28,
      measureLabel,
    }
  );
  if (!fitted) return { ...doc.view };
  return { ...doc.view, zoom: fitted.zoom, xpan: fitted.xpan, ypan: fitted.ypan };
}

/**
 * Generate a standalone vector SVG matching the current canvas state.
 * Pass { frameTight: true } to center the visible graph cleanly without sidebar gutters.
 */
export function buildSvgString(doc, physics, width, height, visibleMask = null, { frameTight = false } = {}) {
  const view = frameTight
    ? computeFigureFrame(doc, physics, width, height, visibleMask)
    : doc.view;
  const theme = getThemeVisuals(view.twilight);

  const cx = width * 0.5 + view.xpan;
  const cy = height * 0.5 + view.ypan;
  const z = view.zoom;

  const lines = [];
  lines.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  lines.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`);
  if (view.twilight) {
    lines.push(`  <defs>`);
    lines.push(`    <linearGradient id="twilight-bg" x1="0" y1="0" x2="0" y2="1">`);
    for (const [stop, color] of PALETTE.twilightStops) {
      lines.push(`      <stop offset="${Math.round(stop * 100)}%" stop-color="${color}"/>`);
    }
    lines.push(`    </linearGradient>`);
    lines.push(`  </defs>`);
  }
  lines.push(`  <rect width="100%" height="100%" fill="${view.twilight ? 'url(#twilight-bg)' : PALETTE.lightBg}"/>`);
  lines.push(`  <g transform="translate(${cx.toFixed(2)},${cy.toFixed(2)}) scale(${z.toFixed(4)})">`);

  // Two-pass edges matching CanvasRenderer z-order: neutral background first, highlighted on top
  const { edgeLower, edgeUpper, showEdges } = view;
  const showDir = view.showDirection !== false;
  const hasPinned = hasVisiblePinnedNode(doc, visibleMask);
  const bgEdgeHex = view.twilight ? EDGE_VISUAL_CONFIG.linkColorTwilight : EDGE_VISUAL_CONFIG.linkColorLight;
  const restingEdgeAlpha = view.twilight ? EDGE_VISUAL_CONFIG.defaultAlphaTwilight : EDGE_VISUAL_CONFIG.defaultAlphaLight;
  const bgEdgeAlpha = hasPinned && theme.nodeAlpha > 0
    ? Number((restingEdgeAlpha * (theme.nodeMutedAlpha / theme.nodeAlpha)).toFixed(3))
    : restingEdgeAlpha;
  const edges = doc.activeEdges || doc.edges;
  const hiEdges = [];

  for (let k = 0; k < edges.length; k++) {
    const e = edges[k];
    if (!edgePassesFilters(doc, e)) continue;
    const dispScore = getEdgeDisplayScore(e, showDir);
    if (dispScore <= 0 || dispScore < edgeLower || dispScore > edgeUpper) continue;
    if (visibleMask && (!visibleMask[e.i] || !visibleMask[e.j])) continue;
    const na = doc.nodes[e.i];
    const nb = doc.nodes[e.j];
    if (na.locked || nb.locked) {
      hiEdges.push(e);
    } else if (showEdges) {
      const w = scoreToEdgeWeight(dispScore);
      lines.push(
        `    <line x1="${physics.x[e.i].toFixed(2)}" y1="${physics.y[e.i].toFixed(2)}" ` +
        `x2="${physics.x[e.j].toFixed(2)}" y2="${physics.y[e.j].toFixed(2)}" ` +
        `stroke="${bgEdgeHex}" stroke-opacity="${bgEdgeAlpha}" ` +
        `stroke-width="${w.toFixed(2)}" stroke-linecap="round"/>`
      );
    }
  }

  for (let k = 0; k < hiEdges.length; k++) {
    const e = hiEdges[k];
    const na = doc.nodes[e.i];
    const nb = doc.nodes[e.j];
    let stroke;
    if (na.locked && nb.locked) {
      stroke = lerpHex(getNodeHex(na, view), getNodeHex(nb, view), 0.5);
    } else {
      stroke = getNodeHex(na.locked ? na : nb, view);
    }
    const w = scoreToEdgeWeight(getEdgeDisplayScore(e, showDir));
    lines.push(
      `    <line x1="${physics.x[e.i].toFixed(2)}" y1="${physics.y[e.i].toFixed(2)}" ` +
      `x2="${physics.x[e.j].toFixed(2)}" y2="${physics.y[e.j].toFixed(2)}" ` +
      `stroke="${stroke}" stroke-opacity="${EDGE_VISUAL_CONFIG.focusAlpha}" ` +
      `stroke-width="${w.toFixed(2)}" stroke-linecap="round"/>`
    );
  }

  // Nodes (matches Canvas2D via shared visuals.js helpers)
  let focusKeep = null;
  if (hasPinned) {
    const pinnedIndices = [];
    for (let i = 0; i < doc.nodes.length; i++) {
      if (doc.nodes[i].locked && (!visibleMask || visibleMask[i])) pinnedIndices.push(i);
    }
    focusKeep = fillFocusKeepMask(doc, pinnedIndices);
  }

  if (view.showNodes) {
    const strokeW = (theme.borderWidth / Math.max(z, 0.35)).toFixed(2);
    for (const idx of doc.drawOrder) {
      if (visibleMask && !visibleMask[idx]) continue;
      const node = doc.nodes[idx];
      const r = getNodeDiameter(node, view) * 0.5;
      const fill = getNodeHex(node, view);
      const muted = hasPinned && !focusKeep[idx];
      const fillOp = (muted ? theme.nodeMutedAlpha : theme.nodeAlpha).toFixed(3);
      const strokeCol = node.locked ? theme.selectedBorderHex : theme.defaultBorderHex;
      const strokeOp = (node.locked ? theme.selectedBorderAlpha : theme.defaultBorderAlpha).toFixed(3);
      lines.push(
        `    <circle cx="${physics.x[idx].toFixed(2)}" cy="${physics.y[idx].toFixed(2)}" r="${r.toFixed(2)}" ` +
        `fill="${fill}" fill-opacity="${fillOp}" stroke="${strokeCol}" stroke-opacity="${strokeOp}" stroke-width="${strokeW}"/>`
      );
    }
  }

  // Labels (drawer monospace stack, 400 normal / 600 bold when pinned, matching CanvasRenderer)
  if (view.showLabels) {
    const zSafe = Math.max(z, 0.05);
    const fontSize = (computeLabelFontPx(zSafe, 'node') / zSafe).toFixed(2);
    const svgFontFamily = xmlEscape(NODE_LABEL_FONT_FAMILY);
    for (const idx of doc.drawOrder) {
      if (visibleMask && !visibleMask[idx]) continue;
      const node = doc.nodes[idx];
      const weight = node.locked ? 600 : 400;
      lines.push(
        `    <text x="${physics.x[idx].toFixed(2)}" y="${(physics.y[idx] + Number(fontSize) * 0.35).toFixed(2)}" ` +
        `font-family="${svgFontFamily}" ` +
        `font-size="${fontSize}" font-weight="${weight}" fill="${theme.labelFill}">${xmlEscape(node.label)}</text>`
      );
    }
  }

  lines.push(`  </g>`);
  lines.push(`</svg>`);
  return lines.join('\n');
}

export function exportSvg(doc, physics, width, height, baseName, visibleMask = null, options = {}) {
  const svg = buildSvgString(doc, physics, width, height, visibleMask, options);
  downloadBlob(`${stripExportStem(baseName)}.svg`, svg, 'image/svg+xml;charset=utf-8');
}

export function exportPng(canvas, baseName, isTwilight = false, { doc = null, physics = null, renderer = null, visibleMask = null } = {}) {
  const out = document.createElement('canvas');
  const dpr = renderer ? renderer.dpr : Math.min(window.devicePixelRatio || 1, 2.5);
  const cssW = renderer ? renderer.width : Math.max(1, Math.round(canvas.width / dpr));
  const cssH = renderer ? renderer.height : Math.max(1, Math.round(canvas.height / dpr));
  out.width = Math.max(1, Math.floor(cssW * dpr));
  out.height = Math.max(1, Math.floor(cssH * dpr));

  const ctx = out.getContext('2d');
  if (isTwilight) {
    const grad = ctx.createLinearGradient(0, 0, 0, out.height);
    for (const [stop, color] of PALETTE.twilightStops) {
      grad.addColorStop(stop, color);
    }
    ctx.fillStyle = grad;
  } else {
    ctx.fillStyle = PALETTE.lightBg;
  }
  ctx.fillRect(0, 0, out.width, out.height);

  if (doc && physics && renderer) {
    const framedView = computeFigureFrame(doc, physics, cssW, cssH, visibleMask, text => renderer.measureLabelWidth(text));
    renderer.draw(
      doc,
      physics,
      { draggingIndex: -1, hoveredIndex: -1, animateIndex: -1, editorFocusIndex: -1, editorPairIndex: -1, visibleMask },
      { targetCtx: ctx, targetView: framedView, targetWidth: cssW, targetHeight: cssH, targetDpr: dpr }
    );
  } else {
    ctx.drawImage(canvas, 0, 0);
  }

  out.toBlob(blob => {
    if (blob) downloadBlob(`${stripExportStem(baseName)}.png`, blob, 'image/png');
  }, 'image/png');
}

export function exportCsv(doc, baseName) {
  const labels = doc.nodes.map(n => n.label);
  const csv = serializeMatrixToCsv(doc.title, labels, doc.edges);
  downloadBlob(`${stripExportStem(baseName)}.csv`, csv, 'text/csv;charset=utf-8');
}

export async function exportXlsx(doc, baseName) {
  const bytes = await buildXlsxWorkbookBytes(doc);
  downloadBlob(
    `${stripExportStem(baseName)}.xlsx`,
    bytes,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
}

export function exportBlankTemplateCsv() {
  downloadBlob('nodal-template.csv', BLANK_TEMPLATE_CSV, 'text/csv;charset=utf-8');
}
