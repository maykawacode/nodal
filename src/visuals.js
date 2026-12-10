// Shared visual encoding helpers used identically by Canvas2D, SVG export, and sidebar.
// Keeps colors, RGB caches, node sizing, edge weights, and Light/Twilight tokens in one place.

import { PALETTE, PHYSICS_DEFAULTS } from './config.js';

/**
 * Parse a #RGB or #RRGGBB hex string into { r, g, b }.
 */
export function hexToRgb(hex) {
  const clean = (hex || '#999999').replace('#', '');
  const full = clean.length === 3
    ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]
    : clean;
  const n = parseInt(full, 16);
  if (!Number.isFinite(n)) return { r: 153, g: 153, b: 153 };
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/**
 * Convert { r, g, b } channels (0..255) to a #RRGGBB hex string.
 */
function rgbToHex(r, g, b) {
  const ch = v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${ch(r)}${ch(g)}${ch(b)}`;
}

/**
 * Linearly blend two #RRGGBB hex colors, returning #RRGGBB.
 */
export function lerpHex(hexA, hexB, t = 0.5) {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  return rgbToHex(
    a.r + (b.r - a.r) * t,
    a.g + (b.g - a.g) * t,
    a.b + (b.b - a.b) * t
  );
}

/**
 * Sample a multi-stop [[stop, '#RRGGBB'], ...] color ramp at t in [0, 1].
 */
export function sampleColorRamp(ramp, t) {
  const u = Math.max(0, Math.min(1, Number(t) || 0));
  if (!Array.isArray(ramp) || ramp.length === 0) return '#4E93B8';
  if (u <= ramp[0][0]) return ramp[0][1];
  const last = ramp[ramp.length - 1];
  if (u >= last[0]) return last[1];

  for (let k = 0; k < ramp.length - 1; k++) {
    const [s0, hex0] = ramp[k];
    const [s1, hex1] = ramp[k + 1];
    if (u <= s1) {
      const f = s1 > s0 ? (u - s0) / (s1 - s0) : 0;
      return lerpHex(hex0, hex1, f);
    }
  }
  return last[1];
}

const NEUTRAL_NODE_RGB = hexToRgb(PALETTE.neutralNode);

/**
 * Resolve a node's display hex color honoring view.showColors and customColor.
 */
export function getNodeHex(node, view) {
  if (view && view.showColors === false) return PALETTE.neutralNode;
  return node.customColor || node.autoColor || PALETTE.neutralNode;
}

/**
 * Resolve a node's cached { r, g, b } color without per-frame hex parsing.
 */
export function getNodeRgb(node, view) {
  if (view && view.showColors === false) return NEUTRAL_NODE_RGB;
  if (node.customColor) {
    return node.customRgb || hexToRgb(node.customColor);
  }
  return node.autoRgb || hexToRgb(node.autoColor || PALETTE.neutralNode);
}

/**
 * Resolve a node's world-space diameter honoring view.minNodeSize and uniform-size zoom floor.
 */
export function getNodeDiameter(node, view) {
  const minSize = Number.isFinite(view?.minNodeSize)
    ? Math.max(6, Math.min(48, view.minNodeSize))
    : PHYSICS_DEFAULTS.minNodeSize;
  if (view && view.uniformSize) {
    const z = view.zoom || 1;
    return z < 0.55 ? minSize / z : minSize;
  }
  const maxSize = Number.isFinite(view?.maxNodeSize)
    ? Math.max(minSize, Math.min(240, view.maxNodeSize))
    : Math.max(minSize, PHYSICS_DEFAULTS.maxNodeSize);
  if (Number.isFinite(node.importanceNorm)) {
    return minSize + node.importanceNorm * (maxSize - minSize);
  }
  return Math.max(minSize, node.autoDiameter || minSize);
}

/**
 * Map a normalized relationship score in [0, 1] to stroke width.
 */
export function scoreToEdgeWeight(score) {
  const { minEdgeWeight, maxEdgeWeight } = PHYSICS_DEFAULTS;
  return minEdgeWeight + score * (maxEdgeWeight - minEdgeWeight);
}

export const NODE_LABEL_FONT_FAMILY =
  '"SF Mono", ui-monospace, "JetBrains Mono", "IBM Plex Mono", "Cascadia Mono", Menlo, Monaco, Consolas, monospace';

const LIGHT_THEME_VISUALS = {
  // Edges
  neutralEdgeHex: '#A8A59E',
  neutralEdgeRgb: '168,165,158',
  neutralEdgeAlpha: 0.28,
  hoverEdgeAlpha: 0.48,
  highlightEdgeAlpha: 0.80,

  // Nodes (3 explicit fill alphas: focused / base / muted during focus)
  nodeFocusAlpha: 0.90,
  nodeBaseAlpha: 0.90,
  nodeMutedAlpha: 0.40,

  // Node borders
  defaultBorderWidth: 1.5,
  defaultBorderHex: '#FFFFFF',
  defaultBorderRgb: '255,255,255',
  defaultBorderAlpha: 0.80,
  mutedBorderAlpha: 0.80,
  selectedBorderWidth: 1.5,
  selectedBorderHex: '#000000',
  selectedBorderRgb: '0,0,0',
  selectedBorderAlpha: 1.00,

  // Labels
  labelFill: '#141414',
  mutedLabelAlpha: 1.00,
};

const TWILIGHT_THEME_VISUALS = {
  // Edges
  neutralEdgeHex: '#96928A',
  neutralEdgeRgb: '150,146,138',
  neutralEdgeAlpha: 0.24,
  hoverEdgeAlpha: 0.44,
  highlightEdgeAlpha: 0.78,

  // Nodes (3 explicit fill alphas: focused / base / muted during focus)
  nodeFocusAlpha: 0.95,
  nodeBaseAlpha: 0.95,
  nodeMutedAlpha: 0.50,

  // Node borders
  defaultBorderWidth: 1.5,
  defaultBorderHex: '#C0C0C0',
  defaultBorderRgb: '192,192,192',
  defaultBorderAlpha: 0.65,
  mutedBorderAlpha: 0.65,
  selectedBorderWidth: 1.5,
  selectedBorderHex: '#FEFFFF',
  selectedBorderRgb: '254,255,255',
  selectedBorderAlpha: 1.00,

  // Labels
  labelFill: '#F4F1EA',
  mutedLabelAlpha: 1.00,
};

export function getThemeVisuals(isTwilight) {
  return isTwilight ? TWILIGHT_THEME_VISUALS : LIGHT_THEME_VISUALS;
}

/**
 * Return true when at least one currently visible node is pinned.
 */
export function hasVisiblePinnedNode(doc, visibleMask = null) {
  if (!doc) return false;
  for (let i = 0; i < doc.nodes.length; i++) {
    if (doc.nodes[i].locked && (!visibleMask || visibleMask[i])) return true;
  }
  return false;
}

/**
 * Populate a Uint8Array keep-mask marking each focus node and its in-range connected
 * neighbors as foreground (1). Reuses outMask when supplied to avoid per-frame GC.
 */
export function fillFocusKeepMask(doc, focusIndices, outMask = null) {
  const n = doc ? doc.nodes.length : 0;
  const mask = outMask && outMask.length >= n ? outMask : new Uint8Array(n);
  mask.fill(0, 0, n);
  if (!doc || n === 0) return mask;

  const { edgeLower, edgeUpper } = doc.view;
  for (let k = 0; k < focusIndices.length; k++) {
    const idx = focusIndices[k];
    if (idx < 0 || idx >= n) continue;
    mask[idx] = 1;
    const links = doc.nodes[idx].links || [];
    for (let i = 0; i < links.length; i++) {
      const l = links[i];
      if (l.score > 0 && l.score >= edgeLower && l.score <= edgeUpper) {
        mask[l.target] = 1;
      }
    }
  }
  return mask;
}
