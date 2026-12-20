// Centralized branding, format constants, visual palette, and physics defaults.

export const APP_CONFIG = {
  name: 'Nodal',
  version: '0.4.0',
  // Public site (landing page), linked from the Welcome card
  siteUrl: 'https://maykawacode.github.io/nodal/',
  // The Getting started guide (site/how-to.html); opened in a new tab so the open network stays put
  guideUrl: 'https://maykawacode.github.io/nodal/how-to.html',
  // Single-segment extension (UTF-8 JSON inside, matching Chora's .chora pattern)
  // so showSaveFilePicker natively enforces .nodal when users type a new filename.
  // Open still accepts legacy .nodal.json and .json files seamlessly.
  fileExtension: '.nodal',
  fileDescription: 'Nodal Project',
  schemaVersion: 2,
  storageKeyPrefix: 'nodal',
  maxInlineEditorItems: 30,
};

export const MIN_ZOOM = 0.001;
export const MAX_ZOOM = 6;

// Fit-to-view framing defaults (computeFitView in renderer.js)
export const FIT_VIEW_DEFAULTS = {
  fillRatio: 0.90,      // graph fills up to 90% of the usable area
  minMarginPx: 22,      // minimum clear margin around the framed graph
  maxZoom: 2.2,         // fit never zooms in past this, even for tight clusters
  singleItemZoom: 1.25, // zoom used when exactly one item is displayed
};

// Fallback chrome sizes used before the DOM can be measured.
// Must match styles.css (.top-bar height, .bottom-bar height, .inspector width); a test enforces this.
export const CHROME_SIZE_PX = { topBar: 36, bottomBar: 38, inspector: 236 };

export function clampZoom(zoom) {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
}

// Canvas & export background/neutral colors (UI chrome colors live in styles.css)
export const PALETTE = {
  lightBg: '#FFFFFF',
  twilightStops: [
    [0.0, '#161A24'],  // calm deep twilight sky
    [0.58, '#1E2330'], // quiet dusk slate
    [0.82, '#312D38'], // soft horizon mauve-slate
    [1.0, '#463735'],  // mellow warm horizon glow
  ],
  // Dot color with colors off. Twilight's is darker, at the colored dots' brightness, so a pinned dot's
  // white ring stands out; light's black ring already does.
  neutralNode: '#DCDCDC',
  neutralNodeTwilight: '#AAAAAA',
};

// Multi-stop node importance color ramp (peripheral -> strongest hub):
// Luminous Cerulean -> Periwinkle Indigo -> Orchid Plum -> Warm Tangerine
// Tuned for >= 8.0:1 (WCAG AAA) black-text contrast even on pinned nodes (0.92 alpha), no green skew.
export const NODE_COLOR_RAMP = [
  [0.0, '#76B8DC'],  // sky cerulean
  [0.36, '#8DA2EA'], // periwinkle indigo
  [0.70, '#D48EC0'], // orchid plum
  [1.0, '#F49D62'],  // warm tangerine
];

// Custom color swatches for manual node tagging (all >= 7.4:1 contrast with black labels)
export const NODE_COLOR_SWATCHES = [
  '#F29C5E', // warm amber
  '#F08484', // coral red
  '#DFBC5A', // ochre gold
  '#88C77E', // leaf green
  '#66C2B2', // teal
  '#79B1E4', // sky cobalt
  '#A890E4', // lavender violet
  '#DF8EC0', // orchid magenta
  '#ABA69E', // warm stone
];

// Physics & visual encoding constants (tuned for spacious directional & labeled maps)
export const PHYSICS_DEFAULTS = {
  drag: 0.5,
  alphaDecay: 0.982,
  alphaMin: 0.01,
  minLen: 40,
  baseMaxLen: 240,
  lenPerNode: 14,
  springStretch: 2.5,
  activeStiffness: 0.03,
  zeroStiffness: 0.0046,
  zeroLenMultiplier: 1.5,
  minNodeSize: 12,
  maxNodeSize: 120,
  minEdgeWeight: 1,
  maxEdgeWeight: 14,
};
