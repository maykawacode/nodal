// Centralized branding, format constants, visual palette, and physics defaults.

export const APP_CONFIG = {
  name: 'Nodal',
  version: '0.2.0',
  // Single-segment extension (UTF-8 JSON inside, matching Chora's .chora pattern)
  // so showSaveFilePicker natively enforces .nodal when users type a new filename.
  // Open still accepts legacy .nodal.json and .json files seamlessly.
  fileExtension: '.nodal',
  fileDescription: 'Nodal Project',
  schemaVersion: 1,
  storageKeyPrefix: 'nodal',
  maxInlineEditorItems: 30,
};

// Warm studio UI palette carried forward from Network_Explorer_1_0.java
export const PALETTE = {
  satinLinen: '#E8E3D8',
  westar: '#D4CFC5',
  grayNickel: '#BCB8AF',
  darkGray: '#565655',
  bokraaGray: '#292726',
  tiara: '#BAC1BE',
  lightBg: '#FFFFFF',
  twilightStops: [
    [0.0, '#161A24'],  // calm deep twilight sky
    [0.58, '#1E2330'], // quiet dusk slate
    [0.82, '#312D38'], // soft horizon mauve-slate
    [1.0, '#463735'],  // mellow warm horizon glow
  ],
  neutralNode: '#DCDCDC',
};

// Multi-stop node importance color ramp (peripheral -> strongest hub):
// Cerulean -> Cobalt Indigo -> Plum -> Tangerine (crisp cool-to-warm, no green skew)
export const NODE_COLOR_RAMP = [
  [0.0, '#4E93B8'],  // cerulean blue
  [0.36, '#5E72C4'], // cobalt indigo
  [0.70, '#B05D96'], // plum
  [1.0, '#E87C3E'],  // warm tangerine
];

// Custom color swatches for manual node tagging (2016 next-iteration wishlist)
export const NODE_COLOR_SWATCHES = [
  '#E07A38', // warm amber
  '#D94F4F', // coral red
  '#C49A2B', // ochre gold
  '#5BA352', // leaf green
  '#2E9E8B', // teal
  '#3B82C4', // cobalt blue
  '#7D5EC6', // violet
  '#C45C9B', // magenta
  '#6E6A63', // warm slate
];

// Physics & visual encoding constants matching Toxiclibs Verlet defaults
export const PHYSICS_DEFAULTS = {
  drag: 0.5,
  alphaDecay: 0.982,
  alphaMin: 0.01,
  minLen: 65,
  baseMaxLen: 240,
  lenPerNode: 14,
  activeStiffness: 0.01,
  zeroStiffness: 0.001,
  zeroLenMultiplier: 1.5,
  minNodeSize: 12,
  maxNodeSize: 120,
  minEdgeWeight: 0.8,
  maxEdgeWeight: 10,
};
