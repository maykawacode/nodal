// Pure-JS 1:1 vector SVG exporter, PNG capture, CSV export, and Print-to-PDF.

import { PALETTE, PHYSICS_DEFAULTS } from './config.js';
import { lerpHex } from './document.js';
import { serializeMatrixToCsv } from './csv.js';
import { BLANK_TEMPLATE_CSV } from './sample-data.js';
import { downloadBlob } from './file-io.js';

function xmlEscape(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getNodeColor(node, doc) {
  if (!doc.view.showColors) return PALETTE.neutralNode;
  return node.customColor || node.autoColor;
}

function getNodeDiameter(node, doc) {
  if (doc.view.uniformSize) return PHYSICS_DEFAULTS.minNodeSize;
  return node.autoDiameter;
}

function scoreToWeight(score) {
  const { minEdgeWeight, maxEdgeWeight } = PHYSICS_DEFAULTS;
  return minEdgeWeight + score * (maxEdgeWeight - minEdgeWeight);
}

/**
 * Generate a standalone vector SVG matching the current canvas state and viewport.
 */
export function buildSvgString(doc, physics, width, height, visibleMask = null) {
  const view = doc.view;
  const labelFill = view.twilight ? '#F4F1EA' : '#1E1D1B';
  const neutralEdge = view.twilight ? '#8B877E' : '#B5B1A8';

  const cx = width * 0.5 + view.xpan;
  const cy = height * 0.5 + view.ypan;
  const z = view.zoom;

  const lines = [];
  lines.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  lines.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`);
  lines.push(`  <defs>`);
  if (view.twilight) {
    lines.push(`    <linearGradient id="twilight-bg" x1="0" y1="0" x2="0" y2="1">`);
    for (const [stop, color] of PALETTE.twilightStops) {
      lines.push(`      <stop offset="${Math.round(stop * 100)}%" stop-color="${color}"/>`);
    }
    lines.push(`    </linearGradient>`);
  }
  lines.push(`    <filter id="node-glow" x="-60%" y="-60%" width="220%" height="220%">`);
  lines.push(`      <feGaussianBlur stdDeviation="8" result="blur"/>`);
  lines.push(`      <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>`);
  lines.push(`    </filter>`);
  lines.push(`  </defs>`);
  lines.push(`  <rect width="100%" height="100%" fill="${view.twilight ? 'url(#twilight-bg)' : PALETTE.lightBg}"/>`);
  lines.push(`  <g transform="translate(${cx.toFixed(2)},${cy.toFixed(2)}) scale(${z.toFixed(4)})">`);

  // Edges
  const { edgeLower, edgeUpper, showEdges } = view;
  for (const e of doc.edges) {
    if (e.score <= 0 || e.score < edgeLower || e.score > edgeUpper) continue;
    if (visibleMask && (!visibleMask[e.i] || !visibleMask[e.j])) continue;
    const na = doc.nodes[e.i];
    const nb = doc.nodes[e.j];
    const active = na.locked || nb.locked;
    if (!showEdges && !active) continue;

    let stroke = neutralEdge;
    let opacity = view.twilight ? 0.32 : 0.35;
    if (na.locked && nb.locked) {
      stroke = lerpHex(getNodeColor(na, doc), getNodeColor(nb, doc), 0.5);
      opacity = 0.72;
    } else if (na.locked) {
      stroke = getNodeColor(na, doc);
      opacity = 0.65;
    } else if (nb.locked) {
      stroke = getNodeColor(nb, doc);
      opacity = 0.65;
    }

    const w = scoreToWeight(e.score);
    lines.push(
      `    <line x1="${physics.x[e.i].toFixed(2)}" y1="${physics.y[e.i].toFixed(2)}" ` +
      `x2="${physics.x[e.j].toFixed(2)}" y2="${physics.y[e.j].toFixed(2)}" ` +
      `stroke="${stroke}" stroke-opacity="${opacity}" stroke-width="${w.toFixed(2)}" stroke-linecap="round"/>`
    );
  }

  // Nodes
  if (view.showNodes) {
    const strokeCol = '#FFFFFF';
    const strokeW = 0.9 / Math.max(z, 0.35);
    for (const idx of doc.drawOrder) {
      if (visibleMask && !visibleMask[idx]) continue;
      const node = doc.nodes[idx];
      const r = getNodeDiameter(node, doc) * 0.5;
      const fill = getNodeColor(node, doc);
      const fillOp = node.locked ? 0.94 : 0.74;
      const filterAttr = node.locked ? ' filter="url(#node-glow)"' : '';
      lines.push(
        `    <circle cx="${physics.x[idx].toFixed(2)}" cy="${physics.y[idx].toFixed(2)}" r="${r.toFixed(2)}" ` +
        `fill="${fill}" fill-opacity="${fillOp}" stroke="${strokeCol}" stroke-width="${strokeW.toFixed(2)}"${filterAttr}/>`
      );
    }
  }

  // Labels (zoom-compensated)
  if (view.showLabels) {
    const fontSize = (11.5 / Math.max(z, 0.25)).toFixed(2);
    for (const idx of doc.drawOrder) {
      if (visibleMask && !visibleMask[idx]) continue;
      const node = doc.nodes[idx];
      lines.push(
        `    <text x="${physics.x[idx].toFixed(2)}" y="${(physics.y[idx] + Number(fontSize) * 0.35).toFixed(2)}" ` +
        `font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif" ` +
        `font-size="${fontSize}" fill="${labelFill}">${xmlEscape(node.label)}</text>`
      );
    }
  }

  lines.push(`  </g>`);
  lines.push(`</svg>`);
  return lines.join('\n');
}

export function exportSvg(doc, physics, width, height, baseName, visibleMask = null) {
  const stem = (baseName || 'network').replace(/\.(nodal\.json|netexp\.json|json|csv|tsv)$/i, '');
  const svg = buildSvgString(doc, physics, width, height, visibleMask);
  downloadBlob(`${stem}.svg`, svg, 'image/svg+xml;charset=utf-8');
}

export function exportPng(canvas, baseName, isTwilight = false) {
  const stem = (baseName || 'network').replace(/\.(nodal\.json|netexp\.json|json|csv|tsv)$/i, '');
  const out = document.createElement('canvas');
  out.width = canvas.width;
  out.height = canvas.height;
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
  ctx.drawImage(canvas, 0, 0);
  out.toBlob(blob => {
    if (blob) downloadBlob(`${stem}.png`, blob, 'image/png');
  }, 'image/png');
}

export function exportCsv(doc, baseName) {
  const stem = (baseName || 'network').replace(/\.(nodal\.json|netexp\.json|json|csv|tsv)$/i, '');
  const labels = doc.nodes.map(n => n.label);
  const csv = serializeMatrixToCsv(doc.title, labels, doc.edges);
  downloadBlob(`${stem}.csv`, csv, 'text/csv;charset=utf-8');
}

export function exportBlankTemplateCsv() {
  downloadBlob('nodal-template.csv', BLANK_TEMPLATE_CSV, 'text/csv;charset=utf-8');
}
