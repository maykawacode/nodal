import { PALETTE } from './config.js';
import { serializeMatrixToCsv, serializeEdgeListToCsv, serializeItemsToCsv } from './csv.js';
import { buildXlsxWorkbookBytes, writeZipEntries } from './xlsx.js';
import { downloadBlob, displayFileStem } from './file-io.js';
import { CanvasRenderer, computeFitView } from './renderer.js';

function xmlEscape(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function svgColor(name, value) {
  const match = /^rgba\((\d+),(\d+),(\d+),([\d.]+)\)$/.exec(value);
  if (!match) return `${name}="${xmlEscape(value)}"`;
  const hex = match.slice(1, 4).map(c => Number(c).toString(16).padStart(2, '0')).join('').toUpperCase();
  const opacity = name === 'stop-color' ? 'stop-opacity' : name + '-opacity';
  return `${name}="#${hex}" ${opacity}="${match[4]}"`;
}

// The drawing operations used by CanvasRenderer, in SVG world coordinates.
class SvgContext {
  constructor(lines) {
    this.lines = lines;
    this.gradientId = 0;
    this.transforms = [];
  }

  save() { this.transforms.push(0); }
  restore() { this.lines.push('</g>'.repeat(this.transforms.pop())); }
  transform(value) {
    this.lines.push(`<g transform="${value}" stroke-linecap="round" stroke-linejoin="round">`);
    this.transforms[this.transforms.length - 1]++;
  }
  setTransform() {}
  translate(x, y) { this.transform(`translate(${x} ${y})`); }
  scale(z) { this.transform(`scale(${z})`); }
  rotate(angle) { this.transform(`rotate(${angle * 180 / Math.PI})`); }

  createLinearGradient(x1, y1, x2, y2) {
    const id = `link-${++this.gradientId}`;
    const lines = this.lines;
    lines.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}">`);
    return {
      addColorStop(offset, color) {
        lines.push(`<stop offset="${offset}" ${svgColor('stop-color', color)}/>`);
        if (offset === 1) lines.push('</linearGradient>');
      },
      toString: () => `url(#${id})`,
    };
  }

  beginPath() {
    this.path = [];
    this.circle = null;
    this.fillColor = 'none';
  }
  moveTo(x, y) { this.path.push(['M', x, y]); }
  lineTo(x, y) { this.path.push(['L', x, y]); }
  quadraticCurveTo(cx, cy, x, y) { this.path.push(['Q', cx, cy, x, y]); }
  closePath() { this.path.push(['Z']); }
  arc(x, y, r) { this.circle = `circle cx="${x}" cy="${y}" r="${r}"`; }
  fill() { this.fillColor = this.fillStyle; }
  stroke() {
    let shape = this.circle;
    if (this.path.length === 2) {
      const [[, x1, y1], [, x2, y2]] = this.path;
      shape = `line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"`;
    } else if (!shape) {
      shape = `path d="${this.path.map(cmd => cmd.join(' ')).join(' ')}"`;
    }
    this.lines.push(`<${shape} ${svgColor('fill', this.fillColor)} ${svgColor('stroke', this.strokeStyle)} stroke-width="${this.lineWidth}"/>`);
  }

  strokeText() {
    this.halo = `paint-order="stroke" ${svgColor('stroke', this.strokeStyle)} stroke-width="${this.lineWidth}"`;
  }
  fillText(text, x, y) {
    const [, weight, size, family] = /^(\d+) ([\d.]+)px (.+)$/.exec(this.font);
    const anchor = this.textAlign === 'center' ? 'middle' : 'start';
    this.lines.push(`<text x="${x}" y="${y}" text-anchor="${anchor}" dominant-baseline="central" font-family="${xmlEscape(family)}" font-size="${size}" font-weight="${weight}" ${svgColor('fill', this.fillStyle)} ${this.halo || ''}>${xmlEscape(text)}</text>`);
    this.halo = '';
  }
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
export function buildSvgString(
  doc,
  physics,
  width,
  height,
  visibleMask = null,
  { frameTight = false, measureLabel = null } = {}
) {
  const view = frameTight
    ? computeFigureFrame(doc, physics, width, height, visibleMask, measureLabel)
    : doc.view;
  const lines = [];
  lines.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  lines.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="xMidYMid meet">`);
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
  const targetCtx = new SvgContext(lines);
  new CanvasRenderer(null).draw(doc, physics, { visibleMask }, {
    targetCtx, targetView: view, targetWidth: width, targetHeight: height, targetDpr: 1,
  });
  lines.push(`</svg>`);
  return lines.join('\n');
}

/**
 * Generate a crisp vector SVG sized to the visible graph's natural aspect ratio
 * for aspect-preserving Print / Save-as-PDF output across Portrait and Landscape pages.
 */
export function buildPrintSvgString(doc, physics, visibleMask = null, { measureLabel = null } = {}) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const n = doc && physics ? Math.min(doc.nodes.length, physics.n) : 0;
  for (let i = 0; i < n; i++) {
    if (visibleMask && !visibleMask[i]) continue;
    const x = physics.x[i];
    const y = physics.y[i];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  let width = 1000;
  let height = 760;
  if (Number.isFinite(minX) && Number.isFinite(minY)) {
    const spanX = Math.max(120, (maxX - minX) + 140);
    const spanY = Math.max(120, (maxY - minY) + 100);
    const aspect = Math.max(0.65, Math.min(1.65, spanX / spanY));
    if (aspect >= 1) {
      width = 1050;
      height = Math.round(width / aspect);
    } else {
      height = 1050;
      width = Math.round(height * aspect);
    }
  }
  return buildSvgString(doc, physics, width, height, visibleMask, { frameTight: true, measureLabel });
}

export function exportSvg(doc, physics, width, height, baseName, visibleMask = null, options = {}) {
  const svg = buildSvgString(doc, physics, width, height, visibleMask, options);
  downloadBlob(`${stripExportStem(baseName)}.svg`, svg, 'image/svg+xml;charset=utf-8');
}

export function exportPng(canvas, baseName, isTwilight = false, { doc = null, physics = null, renderer = null, visibleMask = null } = {}) {
  const out = document.createElement('canvas');
  const dpr = renderer ? renderer.dpr : Math.min((typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1, 2.5);
  const cssW = renderer ? renderer.width : Math.max(1, Math.round(canvas.width / dpr));
  const cssH = renderer ? renderer.height : Math.max(1, Math.round(canvas.height / dpr));
  out.width = Math.max(1, Math.floor(cssW * dpr));
  out.height = Math.max(1, Math.floor(cssH * dpr));

  const ctx = out.getContext('2d');
  if (!ctx) {
    return Promise.reject(new Error('Could not create 2D canvas context for PNG export.'));
  }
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

  return new Promise((resolve, reject) => {
    out.toBlob(blob => {
      if (!blob) {
        reject(new Error('Browser could not encode PNG image.'));
        return;
      }
      downloadBlob(`${stripExportStem(baseName)}.png`, blob, 'image/png');
      resolve(true);
    }, 'image/png');
  });
}

export async function buildCsvBundleBytes(doc, baseName) {
  if (!doc || !Array.isArray(doc.nodes)) {
    throw new Error('No document available to export.');
  }
  const stem = stripExportStem(baseName);
  const labels = doc.nodes.map(n => n.label);
  return writeZipEntries([
    { name: `${stem}-matrix.csv`, text: serializeMatrixToCsv(doc.title, labels, doc.edges) },
    { name: `${stem}-links.csv`, text: serializeEdgeListToCsv(doc) },
    { name: `${stem}-items.csv`, text: serializeItemsToCsv(doc) },
  ]);
}

export async function exportCsvBundle(doc, baseName) {
  const bytes = await buildCsvBundleBytes(doc, baseName);
  downloadBlob(`${stripExportStem(baseName)}-csv.zip`, bytes, 'application/zip');
}

export async function exportXlsx(doc, baseName) {
  const bytes = await buildXlsxWorkbookBytes(doc);
  downloadBlob(
    `${stripExportStem(baseName)}.xlsx`,
    bytes,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
}
