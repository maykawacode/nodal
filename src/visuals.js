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
const NEUTRAL_NODE_RGB_TWILIGHT = hexToRgb(PALETTE.neutralNodeTwilight);

/**
 * Resolve a node's display hex color honoring view.showColors and customColor.
 */
export function getNodeHex(node, view) {
  if (view && view.showColors === false) return view.twilight ? PALETTE.neutralNodeTwilight : PALETTE.neutralNode;
  return node.customColor || node.autoColor || PALETTE.neutralNode;
}

/**
 * Resolve a node's cached { r, g, b } color without per-frame hex parsing.
 */
export function getNodeRgb(node, view) {
  if (view && view.showColors === false) return view.twilight ? NEUTRAL_NODE_RGB_TWILIGHT : NEUTRAL_NODE_RGB;
  if (node.customColor) {
    return node.customRgb || hexToRgb(node.customColor);
  }
  return node.autoRgb || hexToRgb(node.autoColor || PALETTE.neutralNode);
}

// Below this zoom the smallest node and thinnest link keep their minimum on-screen size,
// so large zoomed-out graphs never shrink to dots and hairlines.
const SIZE_ZOOM_FLOOR = 0.55;

/**
 * Resolve a node's world-space diameter honoring view.minNodeSize and the zoomed-out size floor.
 * Uniform size draws every node at the floor; otherwise importance adds size on top of it.
 */
export function getNodeDiameter(node, view) {
  const minSize = Number.isFinite(view?.minNodeSize)
    ? Math.max(6, Math.min(48, view.minNodeSize))
    : PHYSICS_DEFAULTS.minNodeSize;
  const z = view?.zoom || 1;
  const floor = z < SIZE_ZOOM_FLOOR ? minSize / z : minSize;
  if (view && view.uniformSize) return floor;
  const maxSize = Number.isFinite(view?.maxNodeSize)
    ? Math.max(minSize, Math.min(240, view.maxNodeSize))
    : Math.max(minSize, PHYSICS_DEFAULTS.maxNodeSize);
  if (Number.isFinite(node.importanceNorm)) {
    return floor + node.importanceNorm * (maxSize - minSize);
  }
  return floor + Math.max(0, (node.autoDiameter || minSize) - minSize);
}

function minEdgeWeight() {
  return Number.isFinite(EDGE_VISUAL_CONFIG.minEdgeWeight)
    ? EDGE_VISUAL_CONFIG.minEdgeWeight
    : PHYSICS_DEFAULTS.minEdgeWeight;
}

/**
 * Extra world-space width added to every link when zoomed out, so the thinnest link
 * stays minEdgeWeight px on screen (matches the node-size floor). 0 at normal zoom.
 */
export function edgeWeightZoomBoost(zoom) {
  const z = zoom || 1;
  const minW = minEdgeWeight();
  return z < SIZE_ZOOM_FLOOR ? minW / z - minW : 0;
}

/**
 * Map a normalized relationship score in [0, 1] to stroke width using
 * tunable min/max bounds and non-linear curve exponent (1.0 = linear, >1 = emphasizes strong links).
 * Pass zoom to include the zoomed-out floor (edgeWeightZoomBoost).
 */
export function scoreToEdgeWeight(score, zoom = 1) {
  const s = Math.max(0, Math.min(1, Number(score) || 0));
  const minW = minEdgeWeight();
  const maxW = Number.isFinite(EDGE_VISUAL_CONFIG.maxEdgeWeight)
    ? EDGE_VISUAL_CONFIG.maxEdgeWeight
    : PHYSICS_DEFAULTS.maxEdgeWeight;
  const gamma = Number.isFinite(EDGE_VISUAL_CONFIG.edgeWeightCurve)
    ? Math.max(0.25, EDGE_VISUAL_CONFIG.edgeWeightCurve)
    : 1.0;
  return minW + Math.pow(s, gamma) * (maxW - minW) + edgeWeightZoomBoost(zoom);
}

export const NODE_LABEL_FONT_FAMILY =
  '"SF Mono", ui-monospace, "JetBrains Mono", "IBM Plex Mono", "Cascadia Mono", Menlo, Monaco, Consolas, monospace';

// Continuous dampened zoom-curve sizing for node & link labels (tuned live via dev-visuals-panel.js):
// screenPx(z) = clamp(basePx * z^beta, minPx, maxPx), using zoomInCurve for z >= 1 and zoomOutCurve for z < 1.
export const LABEL_ZOOM_CONFIG = {
  nodeBasePx: 14,
  nodeMinPx: 9,
  nodeMaxPx: 28,
  linkBasePx: 12,
  linkMinPx: 9,
  linkMaxPx: 20,
  zoomInCurve: 0.45,
  zoomOutCurve: 0.18,
};

/**
 * Compute on-screen CSS pixel font size for node or link labels at a given zoom level.
 * Shared across Canvas2D labels, label decollision boxes, computeFitView, and vector SVG export.
 */
export function computeLabelFontPx(zoom, kind = 'node', cfg = LABEL_ZOOM_CONFIG) {
  const z = Math.max(0.05, Number(zoom) || 1);
  const isLink = kind === 'link';
  const base = isLink ? (Number(cfg.linkBasePx) || 12) : (Number(cfg.nodeBasePx) || 14);
  const lo = isLink ? (Number(cfg.linkMinPx) || 9) : (Number(cfg.nodeMinPx) || 9);
  const hi = Math.max(lo, isLink ? (Number(cfg.linkMaxPx) || 20) : (Number(cfg.nodeMaxPx) || 28));
  const beta = Math.max(0, Math.min(1, Number(z >= 1 ? cfg.zoomInCurve : cfg.zoomOutCurve) || 0));
  const raw = base * Math.pow(z, beta);
  return Math.max(lo, Math.min(hi, raw));
}

// Runtime-tunable edge directionality & label visual config (tweaked live via dev-edge-panel.js)
// Separate link color scheme (default neutral gray):
// - Non-directional edges & the strong (emitter) side of directional edges share default sat/alpha
// - The weaker side of directional edges drops saturation and alpha proportionally
// - A very small chevron sits at the weak side pointing toward the weaker node
// - Hover / focus maximizes saturation and contrast for all edges of the focused node
export const EDGE_VISUAL_CONFIG = {
  gradientPolarity: 'source',      // 'source' (strong = emitter A for A->B) | 'target' (strong = B)
  directionalWidthMode: 'average', // 'average' | 'max'

  // Relative edge weight scaling (score -> stroke width & optional score-based alpha)
  minEdgeWeight: PHYSICS_DEFAULTS.minEdgeWeight,
  maxEdgeWeight: PHYSICS_DEFAULTS.maxEdgeWeight,
  edgeWeightCurve: 1.1,            // 1.0 = linear; >1 separates weak vs strong links
  edgeScoreAlpha: 0,               // 0 = uniform resting alpha; >0 fades weaker-value links softly

  // Separate link color scheme (resting links)
  linkColorLight: '#7D7A74',
  linkColorTwilight: '#A6A29A',
  focusColorMode: 'node',          // 'node' (focused node color) | 'link' (same link color scheme)

  // Default (non-directional & stronger/emitter side of directional edges)
  defaultSat: 0.88,
  defaultAlphaLight: 0.42,
  defaultAlphaTwilight: 0.4,

  // Weaker side of directional edges (lower saturation & alpha)
  weakSat: 0.08,
  weakAlpha: 0.08,

  // Focused / hovered node edges (maximized saturation & alpha)
  focusSat: 1,
  focusAlpha: 0.9,
  focusContrastBoost: 0.14,

  // Very small open chevron at the weak side pointing toward the weaker node
  // Width always bridges the edge's link weight (with a tiny floor for hairline links)
  chevronWidthScale: 1,            // multiplier on link weight (1.0 = exact link width)
  chevronMinSpan: 6,               // minimum total width in screen px for hairline links
  chevronAngleDeg: 38,             // half-angle of open chevron
  chevronGap: 5,                   // clearance from target node rim (screen px)
  chevronWidth: 1.4,               // chevron stroke width in screen px

  // Physics coupling (default 'average' = pure zero-jolt with Simple View)
  physicsCoupling: 'average',      // 'average' | 'max'

  // Edge labels (singular per pair, rotated along edge)
  edgeLabelVisibility: 'all',      // 'auto' | 'focus' | 'all' | 'off'
  edgeLabelAutoMax: 28,
  edgeLabelMaxChars: 20,
  edgeLabelTruncate: 'end',        // 'end' ("supplies raw…") | 'middle' ("supplies r…al to")
  edgeLabelAlign: 'edge',          // 'edge' (rotated along link, upright) | 'horizontal'
  edgeLabelOffset: 0,              // perpendicular screen px offset above edge (0 = centered on link)
  edgeLabelBackdrop: 'halo',       // 'halo' | 'pill' | 'none'
  edgeLabelMinSpanPx: 42,
  edgeLabelMinKeep: 0.75,          // a blocked link label may shrink to keep at least this share of its text, else it hides
};

/**
 * Declarative registry of composable map filters.
 * Adding a new filter later only requires registering an entry here — the Filter UI,
 * active-count badge, auto-clearing invariants, Canvas, Histogram, Sidebar, and SVG
 * all pick it up automatically.
 * A filter hides items with `matchNode`, links with `matchEdge`, or both; `scope` only picks
 * the help-bar list its toggle appears in. `matchEdge(edge, doc, activeIdx)` also receives the item
 * being pointed at or dragged on the graph (-1 elsewhere).
 */
export const GRAPH_FILTERS = [
  {
    id: 'pinnedNodes',
    scope: 'node',
    label: 'Pinned only',
    shortcut: 'I',
    isAvailable: doc => Boolean(doc && doc.nodes.some(node => node.locked)),
    disabledHint: 'Pin at least one item first',
    // Hides what pinning would dim: shows what pinning keeps bright (fillFocusKeepMask), pinned items
    // plus items they link to within Link strength and the other filters, and only links touching a
    // pinned item. The item pointed at or dragged on the graph acts as pinned while it is held: its
    // links show and the renderer brings back the items they reach (see revealMask in graph.js).
    matchNode: (node, idx, doc) =>
      Boolean(node.locked) || node.links.some(l => doc.nodes[l.target].locked && visibleEdgeScore(doc, l.edge) > 0),
    matchEdge: (edge, doc, activeIdx = -1) =>
      Boolean(doc.nodes[edge.i].locked || doc.nodes[edge.j].locked) || edge.i === activeIdx || edge.j === activeIdx,
  },
  {
    id: 'directedLinks',
    scope: 'edge',
    label: 'Show Directed only',
    shortcut: 'F',
    isAvailable: doc => Boolean(doc && doc.hasDirectionalEdges),
    disabledHint: 'No directional links in this map',
    matchEdge: edge => isDirectionalEdge(edge),
  },
];

/**
 * Return a fresh default filter-state map ({ [filterId]: false }).
 */
export function defaultFilterState() {
  const out = {};
  for (let i = 0; i < GRAPH_FILTERS.length; i++) {
    out[GRAPH_FILTERS[i].id] = false;
  }
  return out;
}

/**
 * Return array of currently active filter IDs for doc.
 */
export function getActiveFilterIds(doc) {
  const filters = doc?.view?.filters;
  if (!filters) return [];
  const active = [];
  for (let i = 0; i < GRAPH_FILTERS.length; i++) {
    const id = GRAPH_FILTERS[i].id;
    if (filters[id]) active.push(id);
  }
  return active;
}

/**
 * Return true when at least one active filter hides items (has `matchNode`), ignoring `skipId`.
 */
export function hasActiveNodeFilter(doc, skipId = null) {
  const filters = doc?.view?.filters;
  if (!filters) return false;
  for (let i = 0; i < GRAPH_FILTERS.length; i++) {
    const f = GRAPH_FILTERS[i];
    if (f.id !== skipId && filters[f.id] && f.matchNode) return true;
  }
  return false;
}

/**
 * Evaluate every active filter's item rule for a single node, ignoring `skipId`.
 */
export function nodePassesFilters(doc, node, idx = -1, skipId = null) {
  const filters = doc?.view?.filters;
  if (!filters) return true;
  for (let i = 0; i < GRAPH_FILTERS.length; i++) {
    const f = GRAPH_FILTERS[i];
    if (f.id !== skipId && filters[f.id] && f.matchNode && !f.matchNode(node, idx, doc)) {
      return false;
    }
  }
  return true;
}

/**
 * Evaluate every active filter's link rule for a single edge (independent of strength range).
 */
export function edgePassesFilters(doc, edge, activeIdx = -1) {
  return !blockingEdgeFilter(doc, edge, activeIdx);
}

/**
 * The first active filter whose link rule hides this edge, or null.
 */
export function blockingEdgeFilter(doc, edge, activeIdx = -1) {
  const filters = doc?.view?.filters;
  if (!filters) return null;
  for (let i = 0; i < GRAPH_FILTERS.length; i++) {
    const f = GRAPH_FILTERS[i];
    if (filters[f.id] && f.matchEdge && !f.matchEdge(edge, doc, activeIdx)) return f;
  }
  return null;
}

/**
 * Return true when an edge has genuinely asymmetric directional scores (ab != ba).
 */
export function isDirectionalEdge(edge) {
  if (!edge) return false;
  const ab = Number.isFinite(edge.ab) ? edge.ab : edge.score;
  const ba = Number.isFinite(edge.ba) ? edge.ba : edge.score;
  return Math.abs(ab - ba) > 1e-4;
}

/**
 * Effective edge score for filtering & width:
 * - Simple View (showDirection === false): averaged pair score
 * - Directional View (showDirection === true): max(ab, ba) (or average if configured)
 */
export function getEdgeDisplayScore(edge, showDirection = true) {
  if (!edge) return 0;
  if (!showDirection) return edge.score || 0;
  const ab = Number.isFinite(edge.ab) ? edge.ab : edge.score;
  const ba = Number.isFinite(edge.ba) ? edge.ba : edge.score;
  if (EDGE_VISUAL_CONFIG.directionalWidthMode === 'average') {
    return (ab + ba) * 0.5;
  }
  return Math.max(ab, ba);
}

// activeIdx: the item being pointed at or dragged on the graph (renderer only), passed to filter link rules
export function visibleEdgeScore(doc, edge, mask = null, useRange = true, activeIdx = -1) {
  if (mask && (!mask[edge.i] || !mask[edge.j])) return 0;
  if (!edgePassesFilters(doc, edge, activeIdx)) return 0;
  const { showDirection, edgeLower, edgeUpper } = doc.view;
  const score = getEdgeDisplayScore(edge, showDirection !== false);
  return useRange && (score < edgeLower || score > edgeUpper) ? 0 : score;
}

// Shortest truncated label, ellipsis included ("Blade…"). Below this a label is hidden instead.
export const LABEL_MIN_CHARS = 6;

// Average glyph advance of the monospace label font as a fraction of font size. One value sizes every
// label estimate (node and link fit, collision boxes, pill backdrops) so layout and drawing agree.
export const LABEL_CHAR_WIDTH_EM = 0.62;

// Label halo stroke width in screen px, both modes (centered on the glyph edge, so 1.8px shows outside each stroke).
export const LABEL_HALO_WIDTH_PX = 3.6;

/**
 * Compress a node or link label cleanly with either end ellipsis
 * ("supplies raw…") or macOS-style middle ellipsis ("supplies r…al to").
 * Never shortens below LABEL_MIN_CHARS.
 */
export function truncateLabel(
  text,
  maxChars = EDGE_VISUAL_CONFIG.edgeLabelMaxChars,
  mode = EDGE_VISUAL_CONFIG.edgeLabelTruncate
) {
  const clean = String(text ?? '').trim();
  if (!clean) return '';
  const limit = Math.max(LABEL_MIN_CHARS, Math.round(maxChars || 20));
  if (clean.length <= limit) return clean;
  if (mode === 'middle') {
    const budget = limit - 1;
    const head = Math.max(3, Math.ceil(budget * 0.58));
    const tail = Math.max(2, budget - head);
    return `${clean.slice(0, head).trimEnd()}…${clean.slice(clean.length - tail).trimStart()}`;
  }
  return `${clean.slice(0, limit - 1).trimEnd()}…`;
}

/**
 * Return the singular relationship label for pair (i, j) regardless of node inspection.
 */
export function resolveEdgeDisplayLabel(edge) {
  if (!edge) return '';
  return typeof edge.label === 'string' ? edge.label : '';
}

/**
 * Compute visible rim-to-rim segment between two node circles (zero GC when out is provided).
 */
export function computeRimSegment(xA, yA, rA, xB, yB, rB, out = {}) {
  const dx = xB - xA;
  const dy = yB - yA;
  const dist = Math.hypot(dx, dy);
  if (dist <= 1e-4) {
    out.rimAx = xA;
    out.rimAy = yA;
    out.rimBx = xB;
    out.rimBy = yB;
    out.midX = xA;
    out.midY = yA;
    out.span = 0;
    out.dist = 0;
    return out;
  }
  const ux = dx / dist;
  const uy = dy / dist;
  const span = dist - rA - rB;
  if (span <= 0) {
    out.rimAx = xA;
    out.rimAy = yA;
    out.rimBx = xB;
    out.rimBy = yB;
    out.midX = (xA + xB) * 0.5;
    out.midY = (yA + yB) * 0.5;
    out.span = 0;
    out.dist = dist;
    return out;
  }
  out.rimAx = xA + ux * rA;
  out.rimAy = yA + uy * rA;
  out.rimBx = xB - ux * rB;
  out.rimBy = yB - uy * rB;
  out.midX = (out.rimAx + out.rimBx) * 0.5;
  out.midY = (out.rimAy + out.rimBy) * 0.5;
  out.span = span;
  out.dist = dist;
  return out;
}

const LIGHT_THEME_VISUALS = {
  // Nodes (2 explicit fill alphas: normal/focused vs. muted background during focus)
  nodeAlpha: 0.90,
  nodeMutedAlpha: 0.40,

  // Node borders
  borderWidth: 1.5,
  defaultBorderHex: '#FFFFFF',
  defaultBorderRgb: '255,255,255',
  defaultBorderAlpha: 0.80,
  selectedBorderHex: '#000000',
  selectedBorderRgb: '0,0,0',
  selectedBorderAlpha: 1.00,

  // Labels (labelRgb is labelFill as r,g,b for faded labels during focus); node and link text share it
  labelFill: '#141414',
  labelRgb: '20,20,20',

  // Label halo: a canvas-colored outline drawn behind label text so links and dots never run through it.
  // Alphas are at full text strength and fade with the text.
  labelHaloRgb: '255,255,255',
  nodeLabelHaloAlpha: 0.50,        // lighter than links: separates crossing lines without washing out the dot
  linkLabelHaloAlpha: 0.74,

  // Link-label pill backdrop (EDGE_VISUAL_CONFIG.edgeLabelBackdrop === 'pill')
  labelPillFill: 'rgba(255,255,255,0.88)',
  labelPillStroke: 'rgba(20,20,20,0.12)',
};

const TWILIGHT_THEME_VISUALS = {
  // Nodes (2 explicit fill alphas: normal/focused vs. muted background during focus)
  nodeAlpha: 0.90,
  nodeMutedAlpha: 0.40,

  // Node borders (default is canvas-colored like light's white, so it separates dots and vanishes on the canvas)
  borderWidth: 1.5,
  defaultBorderHex: '#1E2330',
  defaultBorderRgb: '30,35,48',
  defaultBorderAlpha: 0.80,
  selectedBorderHex: '#FFFFFF',
  selectedBorderRgb: '255,255,255',
  selectedBorderAlpha: 1.00,

  // Labels (labelRgb is labelFill as r,g,b for faded labels during focus); node and link text share it
  labelFill: '#F4F1EA',
  labelRgb: '244,241,234',

  // Label halo: a dark outline drawn behind label text so links and dots never run through it.
  // One fixed color (not the canvas gradient) keeps text readable over dots near the warm bottom.
  // Alphas are at full text strength and fade with the text.
  labelHaloRgb: '26,30,42',
  nodeLabelHaloAlpha: 0.55,        // above light's: the least that keeps cream text at 4.5:1 over every dot
  linkLabelHaloAlpha: 0.74,

  // Link-label pill backdrop (EDGE_VISUAL_CONFIG.edgeLabelBackdrop === 'pill')
  labelPillFill: 'rgba(24,28,39,0.86)',
  labelPillStroke: 'rgba(255,255,255,0.16)',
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
 * Single source of truth for whether the workspace has a committed focus selection
 * (from either the map or the table): Spotlight, active drag, pinned node, Score Table
 * cell pair, or inline EdgePopover. Drives uniform background dimming across CanvasController
 * and CanvasRenderer.
 */
export function hasCommittedFocus(doc, runtime, dragVisualActive = false) {
  if (!doc || !runtime) return false;
  const n = doc.nodes.length;
  const animateIdx = runtime.animateIndex ?? -1;
  if (animateIdx >= 0 && animateIdx < n) return true;
  const draggingIdx = runtime.draggingIndex ?? -1;
  if (dragVisualActive && draggingIdx >= 0 && draggingIdx < n) return true;
  const ef = runtime.editorFocusIndex ?? -1;
  const ep = runtime.editorPairIndex ?? -1;
  if (ef >= 0 && ep >= 0 && ef !== ep && ef < n && ep < n) return true;
  const pe = runtime.popoverEdge;
  if (pe && pe.i >= 0 && pe.j >= 0 && pe.i !== pe.j && pe.i < n && pe.j < n) return true;
  return hasVisiblePinnedNode(doc, runtime.visibleMask || null);
}

/**
 * Populate a Uint8Array keep-mask marking each focus node and its in-range connected
 * neighbors as foreground (1). Each focus node counts as the active item for its own links,
 * so Pinned only never hides them. Reuses outMask when supplied to avoid per-frame GC.
 */
export function fillFocusKeepMask(doc, focusIndices, outMask = null) {
  const n = doc ? doc.nodes.length : 0;
  const mask = outMask && outMask.length >= n ? outMask : new Uint8Array(n);
  mask.fill(0, 0, n);
  if (!doc || n === 0) return mask;

  for (let k = 0; k < focusIndices.length; k++) {
    const idx = focusIndices[k];
    if (idx < 0 || idx >= n) continue;
    mask[idx] = 1;
    const links = doc.nodes[idx].links || [];
    for (let i = 0; i < links.length; i++) {
      const l = links[i];
      if (visibleEdgeScore(doc, l.edge, null, true, idx) > 0) mask[l.target] = 1;
    }
  }
  return mask;
}
