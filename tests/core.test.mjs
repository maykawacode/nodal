import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { APP_CONFIG, NODE_COLOR_RAMP, NODE_COLOR_SWATCHES, PALETTE, MAX_ZOOM, FIT_VIEW_DEFAULTS, CHROME_SIZE_PX } from '../src/config.js';
import {
  hexToRgb,
  sampleColorRamp,
  lerpHex,
  getNodeDiameter,
  scoreToEdgeWeight,
  edgeWeightZoomBoost,
  getNodeHex,
  getNodeRgb,
  truncateLabel,
  EDGE_VISUAL_CONFIG,
  getThemeVisuals,
  LABEL_MIN_CHARS,
  LABEL_HALO_WIDTH_PX,
  resolveEdgeDisplayLabel,
  isDirectionalEdge,
  computeRimSegment,
  GRAPH_FILTERS,
  edgePassesFilters,
  blockingEdgeFilter,
  fillFocusKeepMask,
  visibleEdgeScore,
  getActiveFilterIds,
  hasCommittedFocus,
  LABEL_ZOOM_CONFIG,
  computeLabelFontPx,
} from '../src/visuals.js';
import { parseMatrixText, cleanMatrixTitle, serializeMatrixToCsv, serializeEdgeListToCsv, serializeItemsToCsv, isEdgeListGrid } from '../src/csv.js';
import { normalizeViewState, computeVisibleMask, buildInspectorModel, computeEdgeHistogram } from '../src/graph.js';
import { serializeDocument, deserializeDocument } from '../src/project-codec.js';
import { VerletEngine, ShakeDetector } from '../src/physics.js';
import {
  createDocumentFromMatrixText,
  createDocumentFromMatrixGrid,
  createBlankDocument,
  upperTriangleIndex,
  getEdgePair,
  getEdgeScore,
  getDirectedEdgeScore,
  getDirectedEdgeLabel,
  setEdgeScore,
  setDirectedEdge,
  mirrorEdgePair,
  addNode,
  removeNode,
  renameNode,
  setNodeColor,
  applySymmetryMode,
  applyWorkbookCompanions,
} from '../src/document.js';
import {
  suggestProjectFilename,
  sanitizeProjectFilename,
  displayFileStem,
  isUntitledFileName,
  classifyLocalFileKind,
  startDroppedFileHandleCapture,
  isDroppedDirectory,
  MAX_LOCAL_FILE_MB,
} from '../src/file-io.js';
import {
  parseXlsxWorkbook,
  selectMatrixSheet,
  findCompanionSheets,
  buildXlsxWorkbookBytes,
  readZipEntries,
  writeZipEntries,
} from '../src/xlsx.js';
import { HistoryStack } from '../src/history.js';
import { SessionController } from '../src/session.js';
import { WorkspaceStore } from '../src/store.js';
import { BELL_PENTATONIC_HZ, importanceToBellFreq, SpotlightBell } from '../src/sound.js';
import { buildSvgString, buildPrintCanvas, computePrintFrameDimensions, PRINT_FALLBACK_LONG_EDGE_PX, computeFigureFrame, exportPng, buildCsvBundleBytes } from '../src/exporter.js';
import { computeFitView, CanvasRenderer, LINK_LABEL_ALPHA_REST } from '../src/renderer.js';
import { LabelBoxes, layoutNodeLabels, nodeLabelBoxWidth, obbIntersects, linkLabelSpanChars, placeCenteredLabel } from '../src/label-layout.js';
import {
  CanvasController,
  classifyWheelEvent,
  isPointerOutsideWindow,
  isPointerInOpenCanvas,
  nextSpotlightTourStep,
} from '../src/canvas-controller.js';
import { ScoreEditor, sanitizeMatrixScoreInput } from '../src/score-editor.js';
import { ChromeController } from '../src/chrome.js';
import { buildDemoDocument } from '../src/site-demo.js';
import {
  KITCHEN_DIRECTED_CSV,
  KITCHEN_DIRECTED_NAME,
  MOVIES_8090_CSV,
  MOVIES_8090_NAME,
} from '../src/sample-data.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');
const FIXTURES_DIR = path.join(__dirname, 'fixtures');

// Largest graph the tests exercise. This is a test size, not an app cap:
// files with more items still import (see the 205-item test).
const LARGE_GRAPH_ITEMS = 200;

// Item cap for the inline score table and built-in editor (APP_CONFIG.maxInlineEditorItems).
const SCORE_CAP = APP_CONFIG.maxInlineEditorItems;
const itemLabels = n => Array.from({ length: n }, (_, i) => `Item ${i + 1}`);

// Viewport insets for the app chrome, from the app's own sizes (kept equal to styles.css by a test)
const { topBar: TOP_BAR, bottomBar: BOTTOM_BAR, inspector: INSPECTOR } = CHROME_SIZE_PX;
const chromeInsets = ({ inspector = false, bottomBar = true } = {}) =>
  ({ top: TOP_BAR, right: 0, bottom: bottomBar ? BOTTOM_BAR : 0, left: inspector ? INSPECTOR : 0 });

/** Square score-matrix CSV. score(i, j) is the row i -> column j score; the diagonal is 1. */
function matrixCsv(labels, score, { title = 'How related?', eol = '\n' } = {}) {
  const rows = [[title, ...labels].join(',')];
  labels.forEach((label, i) => rows.push([label, ...labels.map((_, j) => (i === j ? 1 : score(i, j)))].join(',')));
  return rows.join(eol) + eol;
}

/** Seeded PRNG (mulberry32) so generated graphs are identical on every run. */
function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Realistic sparse graph: about half the pairs unlinked, mostly weak scores, about 30% of links one-way. */
function largeGraphCsv(n = LARGE_GRAPH_ITEMS, seed = 7) {
  const rand = seededRandom(seed);
  const m = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (rand() < 0.5) continue;
      const s = Number((0.05 + 0.9 * rand() ** 2).toFixed(2));
      const r = rand();
      if (r < 0.15) m[i][j] = s;
      else if (r < 0.3) m[j][i] = s;
      else { m[i][j] = s; m[j][i] = s; }
    }
  }
  return matrixCsv(Array.from({ length: n }, (_, i) => `Item ${i + 1}`), (i, j) => m[i][j]);
}

test('matrix CSV parses identically with LF, CRLF, and legacy CR-only line endings', () => {
  const labels = ['Alpha', 'Beta', 'Gamma'];
  const scores = [[1, 0.8, 0.1], [0.4, 1, 0], [0.1, 0, 1]]; // Alpha->Beta 0.8 vs Beta->Alpha 0.4: asymmetric
  const [lf, crlf, cr] = ['\n', '\r\n', '\r'].map(eol => parseMatrixText(matrixCsv(labels, (i, j) => scores[i][j], { eol })));
  assert.deepEqual(lf.labels, labels);
  assert.equal(lf.title, 'How related?');
  assert.equal(lf.isAsymmetric, true);
  assert.equal(lf.rawMatrix[1], 0.8);
  assert.equal(lf.rawMatrix[3], 0.4);
  for (const other of [crlf, cr]) {
    assert.deepEqual(other.labels, lf.labels);
    assert.equal(other.title, lf.title);
    assert.equal(other.isAsymmetric, true);
    assert.deepEqual(other.rawMatrix, lf.rawMatrix);
  }
});

test('import has no item cap: a file above the 200-item test size loads fully', () => {
  const doc = createDocumentFromMatrixText(largeGraphCsv(LARGE_GRAPH_ITEMS + 5), 'big.csv');
  assert.equal(doc.nodes.length, LARGE_GRAPH_ITEMS + 5);
});

test('parses a titled square matrix CSV and TSV clipboard paste from Excel', () => {
  const sym = [[1, 0.8, 0.2, 0], [0.8, 1, 0.5, 0.1], [0.2, 0.5, 1, 0.9], [0, 0.1, 0.9, 1]];
  const matrix = createDocumentFromMatrixText(
    matrixCsv(['plan', 'cut', 'sand', 'paint'], (i, j) => sym[i][j], { title: 'How similar are these steps?' }), 'steps.csv');
  assert.equal(matrix.nodes.length, 4);
  assert.equal(matrix.isAsymmetric, false);
  assert.equal(matrix.edges.length, (4 * 3) / 2);
  assert.equal(matrix.title, 'How similar are these steps?');
  assert.equal(getEdgeScore(matrix, 2, 3), 0.9);

  const tsv = 'How related?\tAlpha\tBeta\tGamma\nAlpha\t1\t0.9\t0.1\nBeta\t0.9\t1\t0.4\nGamma\t0.1\t0.4\t1\n';
  const doc = createDocumentFromMatrixText(tsv, 'Pasted.tsv');
  assert.equal(doc.nodes.length, 3);
  assert.equal(doc.edges[0].score, 0.9);
});

test('asymmetry modes (average, max, upper) resolve correctly', () => {
  const asymCsv = 'q,A,B\nA,1,0.8\nB,0.2,1\n';
  const doc = createDocumentFromMatrixText(asymCsv, 'asym.csv', 'average');
  assert.equal(doc.isAsymmetric, true);
  assert.ok(Math.abs(doc.edges[0].score - 0.5) < 1e-5);

  applySymmetryMode(doc, 'max');
  assert.ok(Math.abs(doc.edges[0].score - 0.8) < 1e-5);

  applySymmetryMode(doc, 'upper');
  assert.ok(Math.abs(doc.edges[0].score - 0.8) < 1e-5);
});

test('VerletEngine pulls strongly linked nodes closer and respects hard locks', () => {
  const csv = 'test,A,B,C\nA,1,0.95,0.0\nB,0.95,1,0.0\nC,0.0,0.0,1\n';
  const doc = createDocumentFromMatrixText(csv, 'tri.csv');
  const physics = new VerletEngine();
  physics.load(doc.nodes, doc.edges);

  // Pin node 0 at (-200, 0) and ensure it never moves
  physics.setNodePosition(0, -200, 0);
  physics.setNodeLock(0, true);

  for (let i = 0; i < 120; i++) physics.step();

  assert.equal(physics.x[0], -200);
  assert.equal(physics.y[0], 0);

  const distAB = Math.hypot(physics.x[1] - physics.x[0], physics.y[1] - physics.y[0]);
  const distAC = Math.hypot(physics.x[2] - physics.x[0], physics.y[2] - physics.y[0]);
  assert.ok(distAB < distAC, `Expected strong pair AB (${distAB.toFixed(1)}) closer than weak pair AC (${distAC.toFixed(1)})`);
});

test('JSON project round-trip preserves positions, locks, custom colors, labels, and view', () => {
  const doc = createDocumentFromMatrixText(matrixCsv(['plan', 'cut', 'sand', 'paint'], (i, j) => ((i + j) % 3) / 3), 'steps.csv');
  const physics = new VerletEngine();
  physics.load(doc.nodes, doc.edges);
  for (let i = 0; i < 10; i++) physics.step();
  physics.syncToNodes(doc.nodes);

  doc.nodes[0].label = 'Draft shop plans';
  doc.nodes[0].locked = true;
  setNodeColor(doc, 0, '#E07A38');
  doc.view.twilight = true;
  doc.view.edgeLower = 0.45;
  doc.view.pinnedOnly = true;

  const json = serializeDocument(doc);
  // Simulate a legacy file carrying the retired commonOnly key
  const withLegacyKey = JSON.parse(json);
  withLegacyKey.view.commonOnly = true;
  const restored = deserializeDocument(JSON.stringify(withLegacyKey), 'steps.nodal.json');

  assert.equal(restored.nodes.length, 4);
  assert.equal(restored.edges.length, (4 * 3) / 2);
  assert.equal(restored.nodes[0].label, 'Draft shop plans');
  assert.equal(restored.nodes[0].locked, true);
  assert.equal(restored.nodes[0].customColor, '#E07A38');
  assert.deepEqual(restored.nodes[0].customRgb, hexToRgb('#E07A38'));
  assert.equal(restored.nodes[0].x, doc.nodes[0].x);
  assert.equal(restored.view.twilight, true);
  assert.equal(restored.view.edgeLower, 0.45);
  assert.equal(restored.view.pinnedOnly, true);
  assert.equal('commonOnly' in restored.view, false);
});

test('normalizeViewState enforces invariants and visuals.js keeps Canvas and SVG consistent', () => {
  const doc = createBlankDocument('inv', ['A', 'B', 'C']);
  doc.view.pinnedOnly = true;
  doc.view.edgeLower = 0.8;
  doc.view.edgeUpper = 0.2;
  doc.view.zoom = 50;
  normalizeViewState(doc);

  assert.equal(doc.view.pinnedOnly, false, 'pinnedOnly clears when zero items are pinned');
  assert.ok(doc.view.edgeLower <= doc.view.edgeUpper, 'edgeLower never exceeds edgeUpper');
  assert.equal(doc.view.zoom, MAX_ZOOM, 'zoom clamped to upper bound');

  assert.equal(upperTriangleIndex(4, 0, 1), 0);
  assert.equal(upperTriangleIndex(4, 1, 0), 0);
  assert.equal(upperTriangleIndex(4, 2, 3), 5);
  assert.equal(upperTriangleIndex(4, 2, 2), -1);

  assert.equal(lerpHex('#000000', '#ffffff', 0.5), '#808080');
  doc.view.uniformSize = true;
  doc.view.zoom = 0.25;
  assert.equal(getNodeDiameter(doc.nodes[0], doc.view), 12 / 0.25);

  // Adjustable minNodeSize [6, 48] & maxNodeSize [minNodeSize, 240] scale normal & uniform diameters
  doc.view.minNodeSize = 24;
  doc.view.maxNodeSize = 180;
  normalizeViewState(doc);
  assert.equal(doc.view.minNodeSize, 24);
  assert.equal(doc.view.maxNodeSize, 180);
  assert.equal(getNodeDiameter(doc.nodes[0], doc.view), 24 / 0.25);
  doc.view.uniformSize = false;
  doc.view.zoom = 1.0;
  assert.equal(getNodeDiameter({ importanceNorm: 1 }, doc.view), 180);
  assert.equal(getNodeDiameter({ importanceNorm: 0 }, doc.view), 24);
  // Zoomed out, normal sizing keeps the uniform on-screen floor and adds importance on top
  doc.view.zoom = 0.25;
  assert.equal(getNodeDiameter({ importanceNorm: 0 }, doc.view), 24 / 0.25);
  assert.equal(getNodeDiameter({ importanceNorm: 1 }, doc.view), 24 / 0.25 + (180 - 24));
  doc.view.zoom = 1.0;
  // Link widths get the same zoomed-out floor: the thinnest link stays minEdgeWeight px on screen
  const thin = scoreToEdgeWeight(0);
  assert.equal(scoreToEdgeWeight(0, 1), thin);
  assert.equal(scoreToEdgeWeight(0, 0.25) * 0.25, thin);
  assert.equal(scoreToEdgeWeight(1, 0.25) - scoreToEdgeWeight(1), edgeWeightZoomBoost(0.25));
  doc.view.minNodeSize = 200;
  doc.view.maxNodeSize = 20;
  normalizeViewState(doc);
  assert.equal(doc.view.minNodeSize, 48);
  assert.equal(doc.view.maxNodeSize, 48);
  doc.view.maxNodeSize = 999;
  normalizeViewState(doc);
  assert.equal(doc.view.maxNodeSize, 240);

  doc.view.showColors = false;
  assert.equal(getNodeHex(doc.nodes[0], doc.view), PALETTE.neutralNode);
  doc.view.twilight = true;
  assert.equal(getNodeHex(doc.nodes[0], doc.view), PALETTE.neutralNodeTwilight, 'twilight uses its darker colors-off gray');
  assert.deepEqual(getNodeRgb(doc.nodes[0], doc.view), hexToRgb(PALETTE.neutralNodeTwilight));
});

test('CSV export and vector SVG export produce valid output', () => {
  const doc = createDocumentFromMatrixText(matrixCsv(['lay out plans', 'cut', 'sand', 'paint'], (i, j) => ((i + j) % 3) / 3), 'steps.csv');
  const physics = new VerletEngine();
  physics.load(doc.nodes, doc.edges);
  physics.step();

  const csvOut = serializeMatrixToCsv(doc.title, doc.nodes.map(n => n.label), doc.edges);
  const reparsed = parseMatrixText(csvOut);
  assert.deepEqual(reparsed.labels, doc.nodes.map(n => n.label));

  const svg = buildSvgString(doc, physics, 1000, 700);
  assert.ok(svg.startsWith('<?xml'));
  assert.ok(svg.includes('<svg '));
  assert.ok(svg.includes('preserveAspectRatio="xMidYMid meet"'));
  assert.ok(svg.includes('<circle '));
  assert.ok(svg.includes('<line '));
  assert.ok(svg.includes('lay out plans'));

  doc.view.twilight = true;
  const twilightSvg = buildSvgString(doc, physics, 1000, 700);
  assert.ok(twilightSvg.includes('<linearGradient id="twilight-bg"'));
  assert.ok(twilightSvg.includes('fill="url(#twilight-bg)"'));

  // Uniform size keeps colors visible; hiding colors strips both auto and custom colors
  doc.nodes[0].customColor = '#E07A38';
  doc.nodes[0].locked = true;
  doc.view.uniformSize = true;
  doc.view.showColors = true;
  const uniformColoredSvg = buildSvgString(doc, physics, 1000, 700);
  assert.ok(uniformColoredSvg.includes('fill="#E07A38"'), 'uniform size keeps custom color visible');

  doc.view.showColors = false;
  const noColorsSvg = buildSvgString(doc, physics, 1000, 700);
  assert.ok(!noColorsSvg.includes('fill="#E07A38"'), 'hiding colors hides manual custom colors too');
  assert.ok(noColorsSvg.includes(`fill="${PALETTE.neutralNodeTwilight}"`), 'hidden colors render the twilight neutral gray');
  doc.view.twilight = false;
  assert.ok(buildSvgString(doc, physics, 1000, 700).includes(`fill="${PALETTE.neutralNode}"`), 'and the light neutral gray in light mode');
});

test('inline editor document APIs enforce <=30 item cap, min 2 items, and re-index edges accurately', () => {
  const doc = createBlankDocument('How related?', ['Alpha', 'Beta', 'Gamma']);
  assert.equal(doc.nodes.length, 3);
  assert.equal(doc.edges.length, 3);
  assert.equal(doc.activeEdges.length, 0);
  assert.equal(buildInspectorModel(doc).canShowScores, true);

  // Set scores and verify symmetric lookup
  assert.equal(setEdgeScore(doc, 0, 2, 0.85), 0.85);
  assert.equal(getEdgeScore(doc, 2, 0), 0.85);
  assert.equal(setEdgeScore(doc, 1, 2, 1.4), 1); // clamped
  assert.equal(setEdgeScore(doc, 0, 1, -0.5), 0); // clamped

  // Add a 4th item and verify existing scores survive intact
  const idxDelta = addNode(doc, 'Delta', { x: 40, y: -25 });
  assert.equal(idxDelta, 3);
  assert.equal(doc.nodes.length, 4);
  assert.equal(doc.edges.length, 6);
  assert.equal(getEdgeScore(doc, 0, 2), 0.85);
  assert.equal(getEdgeScore(doc, 1, 2), 1);
  assert.equal(getEdgeScore(doc, 0, 3), 0);
  setEdgeScore(doc, 0, 3, 0.5);

  // Rename an item
  assert.equal(renameNode(doc, 1, 'Beta Renamed'), true);
  assert.equal(doc.nodes[1].label, 'Beta Renamed');

  // Remove middle item (index 1: Beta Renamed) -> remaining: [Alpha(0), Gamma(1), Delta(2)]
  removeNode(doc, 1);
  assert.equal(doc.nodes.length, 3);
  assert.deepEqual(doc.nodes.map(n => n.label), ['Alpha', 'Gamma', 'Delta']);
  assert.equal(doc.edges.length, 3);
  assert.equal(getEdgeScore(doc, 0, 1), 0.85); // Alpha - Gamma preserved
  assert.equal(getEdgeScore(doc, 0, 2), 0.5);  // Alpha - Delta preserved
  assert.equal(getEdgeScore(doc, 1, 2), 0);    // Gamma - Delta preserved

  // Fill up to the cap, verify one more throws
  while (doc.nodes.length < SCORE_CAP) {
    addNode(doc, `Extra ${doc.nodes.length + 1}`);
  }
  assert.equal(doc.nodes.length, SCORE_CAP);
  assert.equal(doc.edges.length, (SCORE_CAP * (SCORE_CAP - 1)) / 2);
  assert.throws(() => addNode(doc, 'Overflow'), new RegExp(`capped at ${SCORE_CAP}`));

  // Removing down to 2 items works; removing below 2 throws
  while (doc.nodes.length > 2) removeNode(doc, doc.nodes.length - 1);
  assert.throws(() => removeNode(doc, 0), /at least 2/);

  // Score table shows at exactly the cap and hides one over (imported files may exceed the editor cap)
  const atCap = createDocumentFromMatrixText(matrixCsv(itemLabels(SCORE_CAP), () => 0.5), 'at-cap.csv');
  const overCap = createDocumentFromMatrixText(matrixCsv(itemLabels(SCORE_CAP + 1), () => 0.5), 'over-cap.csv');
  assert.equal(atCap.nodes.length, SCORE_CAP);
  assert.equal(buildInspectorModel(atCap).canShowScores, true);
  assert.equal(overCap.nodes.length, SCORE_CAP + 1);
  assert.equal(buildInspectorModel(overCap).canShowScores, false);
});

test('VerletEngine.updateEdgeScore updates spring rest length live without resetting node positions', () => {
  const doc = createBlankDocument('live', ['A', 'B', 'C']);
  const physics = new VerletEngine();
  physics.load(doc.nodes, doc.edges);
  physics.setNodePosition(0, -150, 0);
  physics.setNodePosition(1, 150, 0);
  physics.setNodePosition(2, 0, 180);
  physics.setNodeLock(0, true);

  // Initially A-B has score 0 -> weakly repelled / long rest length
  for (let i = 0; i < 40; i++) physics.step();
  const distBefore = Math.hypot(physics.x[1] - physics.x[0], physics.y[1] - physics.y[0]);
  const posCX = physics.x[2];

  // Raise A-B score to 1.0 live in place
  setEdgeScore(doc, 0, 1, 1.0);
  assert.equal(physics.updateEdgeScore(0, 1, 1.0), true);
  // Node C position was not reset immediately
  assert.equal(physics.x[2], posCX);

  for (let i = 0; i < 120; i++) physics.step();
  const distAfter = Math.hypot(physics.x[1] - physics.x[0], physics.y[1] - physics.y[0]);
  assert.ok(distAfter < distBefore * 0.6, `Expected live score increase to pull B closer (${distAfter.toFixed(1)} vs ${distBefore.toFixed(1)})`);
});

test('VerletEngine alpha cooling settles large graphs to a stationary sleep and wakes on edit', () => {
  const doc = createDocumentFromMatrixText(largeGraphCsv(), 'large.csv');
  const physics = new VerletEngine();
  physics.load(doc.nodes, doc.edges);

  assert.equal(physics.isSleeping(), false);
  let settledStep = -1;
  for (let s = 1; s <= 400; s++) {
    physics.step();
    if (physics.isSleeping()) {
      settledStep = s;
      break;
    }
  }
  assert.ok(settledStep > 0 && settledStep <= 300, `Expected ${LARGE_GRAPH_ITEMS}-item graph to settle within 300 steps, got ${settledStep}`);

  // Once asleep, subsequent steps produce exact zero movement
  const snapX = physics.x[0];
  const snapY = physics.y[0];
  assert.equal(physics.step(), 0);
  assert.equal(physics.x[0], snapX);
  assert.equal(physics.y[0], snapY);

  // Editing an edge score wakes the simulation back up
  physics.updateEdgeScore(0, 1, 0.9);
  assert.equal(physics.isSleeping(), false);
  assert.ok(physics.step() > 0);
});

test('ShakeDetector triggers on quick left-right or up-down shakes and ignores smooth pans', () => {
  const det = new ShakeDetector();

  // Smooth pan with tiny jitter should never trigger
  det.reset(0, 0, 0);
  const smoothPath = [
    [30, 0, 40], [60, 2, 80], [56, 1, 100], [90, 3, 140], [130, 5, 180], [180, 4, 220],
  ];
  for (const [x, y, t] of smoothPath) {
    assert.equal(det.update(x, y, t), false, 'smooth pan should not trigger shake');
  }

  // Quick left-right-left shake should trigger
  det.reset(100, 100, 1000);
  assert.equal(det.update(140, 100, 1040), false); // swing right (+40)
  assert.equal(det.update(95, 100, 1090), false);  // reversal 1: swing left (-45)
  assert.equal(det.update(145, 100, 1140), true);  // reversal 2: swing right (+50) -> shake!

  // Quick up-down-up shake should trigger
  det.reset(100, 100, 2000);
  assert.equal(det.update(100, 60, 2040), false);  // swing up (-40)
  assert.equal(det.update(100, 110, 2090), false); // reversal 1: swing down (+50)
  assert.equal(det.update(100, 65, 2140), true);   // reversal 2: swing up (-45) -> shake!
});

test('VerletEngine.shake wakes sleeping graph, respects locked nodes, and jostles unlocked nodes', () => {
  const doc = createBlankDocument('globe', ['A', 'B', 'C', 'D']);
  setEdgeScore(doc, 0, 1, 0.8);
  setEdgeScore(doc, 2, 3, 0.8);
  const physics = new VerletEngine();
  physics.load(doc.nodes, doc.edges);
  physics.setNodeLock(0, true);
  const lockX = physics.x[0];
  const lockY = physics.y[0];

  // Cool down to full sleep
  for (let s = 0; s < 350; s++) physics.step();
  assert.equal(physics.isSleeping(), true);

  // Snow-globe shake resets alpha to 1.0 and jostles the 3 unlocked nodes
  const jostled = physics.shake(25);
  assert.equal(jostled, 3);
  assert.equal(physics.alpha, 1.0);
  assert.equal(physics.isSleeping(), false);

  const energy = physics.step();
  assert.ok(energy > 1, `Expected shake to impart movement, got energy=${energy}`);
  assert.equal(physics.x[0], lockX, 'locked node X must not move on shake');
  assert.equal(physics.y[0], lockY, 'locked node Y must not move on shake');
});

test('sanitizeMatrixScoreInput constrains spreadsheet cell values to [0, 1]', () => {
  assert.deepEqual(sanitizeMatrixScoreInput(''), { text: '', score: 0, valid: true, clamped: false });
  assert.deepEqual(sanitizeMatrixScoreInput('.'), { text: '.', score: null, valid: true, clamped: false });
  assert.deepEqual(sanitizeMatrixScoreInput('.5'), { text: '.5', score: 0.5, valid: true, clamped: false });
  assert.deepEqual(sanitizeMatrixScoreInput('0.75'), { text: '0.75', score: 0.75, valid: true, clamped: false });
  assert.deepEqual(sanitizeMatrixScoreInput('1'), { text: '1', score: 1, valid: true, clamped: false });
  assert.deepEqual(sanitizeMatrixScoreInput('1.5'), { text: '1', score: 1, valid: false, clamped: true });
  assert.deepEqual(sanitizeMatrixScoreInput('9'), { text: '1', score: 1, valid: false, clamped: true });
  assert.deepEqual(sanitizeMatrixScoreInput('-0.4'), { text: '0.4', score: 0.4, valid: false, clamped: false });
  assert.deepEqual(sanitizeMatrixScoreInput('0.12345'), { text: '0.123', score: 0.123, valid: false, clamped: false });
  assert.deepEqual(sanitizeMatrixScoreInput('abc'), { text: '', score: 0, valid: false, clamped: false });
});

test('HistoryStack supports bounded undo, redo, coalescing, and branch truncation', () => {
  const h = new HistoryStack(3);
  h.reset('s0');
  assert.equal(h.canUndo(), false);
  assert.equal(h.canRedo(), false);

  h.push('s1', { coalesceKey: 'edit', now: 1000 });
  // Coalesced rapid typing replaces top entry instead of adding a new step
  h.push('s1b', { coalesceKey: 'edit', now: 1200 });
  assert.equal(h.entries.length, 2);
  assert.equal(h.undo(), 's0');
  assert.equal(h.canUndo(), false);
  assert.equal(h.canRedo(), true);
  assert.equal(h.redo(), 's1b');

  // Pushing after undo truncates redo branch; cap enforces maxEntries = 3
  h.undo();
  h.push('s2', { now: 2000 });
  assert.equal(h.canRedo(), false);
  h.push('s3', { now: 3000 });
  h.push('s4', { now: 4000 });
  assert.equal(h.entries.length, 3);
  assert.deepEqual(h.entries, ['s2', 's3', 's4']);
});

test('SpotlightBell maps node importance onto a warm pentatonic scale and degrades safely headless', () => {
  // Largest hub -> lowest, warmest bell; smallest peripheral -> highest, lightest chime
  assert.equal(importanceToBellFreq(100, 0, 100), BELL_PENTATONIC_HZ[0]);
  assert.equal(importanceToBellFreq(0, 0, 100), BELL_PENTATONIC_HZ[BELL_PENTATONIC_HZ.length - 1]);
  assert.ok(BELL_PENTATONIC_HZ.includes(importanceToBellFreq(50, 0, 100)));

  // Ping-pong tour walks largest -> smallest -> largest without repeating endpoints
  const order = [4, 2, 0];
  let step = nextSpotlightTourStep(order, 4, 1);
  assert.deepEqual(step, { index: 2, dir: 1 });
  step = nextSpotlightTourStep(order, step.index, step.dir);
  assert.deepEqual(step, { index: 0, dir: 1 });
  step = nextSpotlightTourStep(order, step.index, step.dir);
  assert.deepEqual(step, { index: 2, dir: -1 });
  step = nextSpotlightTourStep(order, step.index, step.dir);
  assert.deepEqual(step, { index: 4, dir: -1 });
  step = nextSpotlightTourStep(order, step.index, step.dir);
  assert.deepEqual(step, { index: 2, dir: 1 });

  // Safe no-op in Node (no window.AudioContext)
  const bell = new SpotlightBell();
  assert.doesNotThrow(() => {
    bell.unlock();
    bell.ring({ importance: 10 }, { minMetric: 0, maxMetric: 20 });
  });
});

test('computeVisibleMask matches sidebar visibility strictly and SVG honors it', () => {
  const doc = createDocumentFromMatrixText(matrixCsv(['Espresso', 'Milk', 'Olive Oil', 'Garlic', 'Basil'], () => 0.5), 'kitchen.csv');
  // Empty query returns null fast-path (all visible)
  assert.equal(computeVisibleMask(doc, ''), null);
  assert.equal(computeVisibleMask(doc, '   '), null);

  // Pin Espresso (index 0), filter for "olive" (matches Olive Oil only)
  const oliveIdx = doc.nodes.findIndex(n => n.label === 'Olive Oil');
  assert.ok(oliveIdx > 0);
  doc.nodes[0].locked = true;
  const mask = computeVisibleMask(doc, 'OLIVE');
  assert.ok(mask instanceof Uint8Array);
  assert.equal(mask[0], 0, 'non-matching pinned item collapses out of map & sidebar when filtered');
  assert.equal(mask[oliveIdx], 1, 'matching item is visible');
  assert.equal(mask[1], 0, 'unpinned non-matching item is hidden');
  assert.equal(mask[4], 0, 'unpinned non-matching item is hidden');

  const physics = new VerletEngine();
  physics.load(doc.nodes, doc.edges);
  physics.step();
  const svg = buildSvgString(doc, physics, 800, 600, mask);
  assert.ok(svg.includes('Olive Oil'), 'matching node included in filtered SVG');
  assert.ok(!svg.includes('Espresso'), 'non-matching pinned node excluded from filtered SVG');
  assert.ok(!svg.includes('Basil'), 'hidden node excluded from filtered SVG');

  // Pinned only shows what pinning keeps bright: pinned Espresso plus the items it links to.
  // Olive Oil has no link to Espresso, so it hides.
  setEdgeScore(doc, 0, oliveIdx, 0);
  doc.view.filters.pinnedNodes = true;
  const pinnedOnlyAll = computeVisibleMask(doc, '');
  const shown = mask => doc.nodes.filter((_, i) => mask[i]).map(n => n.label);
  assert.deepEqual(shown(pinnedOnlyAll), ['Espresso', 'Milk', 'Garlic', 'Basil']);
  const keep = fillFocusKeepMask(doc, [0]);
  assert.deepEqual(shown(pinnedOnlyAll), shown(keep), 'Pinned only hides exactly what pinning fades');

  // Only links touching a pinned item show; a link between two linked items hides (and says why)
  const milk = doc.nodes.findIndex(n => n.label === 'Milk');
  const garlic = doc.nodes.findIndex(n => n.label === 'Garlic');
  assert.ok(visibleEdgeScore(doc, getEdgePair(doc, 0, milk), pinnedOnlyAll) > 0);
  assert.equal(visibleEdgeScore(doc, getEdgePair(doc, milk, garlic), pinnedOnlyAll), 0);
  assert.equal(blockingEdgeFilter(doc, getEdgePair(doc, milk, garlic))?.id, 'pinnedNodes');
  assert.equal(blockingEdgeFilter(doc, getEdgePair(doc, 0, milk)), null);

  // Link strength decides who counts as linked, as it does for the fading
  doc.view.edgeLower = 0.6;
  assert.deepEqual(shown(computeVisibleMask(doc, '')), ['Espresso']);
  doc.view.edgeLower = 0;

  const pinnedModel = buildInspectorModel(doc, '');
  assert.deepEqual(pinnedModel.rows, [0, milk, garlic, 4], 'sidebar rows match the Pinned only map exactly');

  const pinnedFiltered = buildInspectorModel(doc, 'OLIVE');
  assert.deepEqual(pinnedFiltered.rows, [], 'Pinned only + a query for a hidden item collapses both');

  const pinnedSvg = buildSvgString(doc, physics, 800, 600, pinnedOnlyAll);
  assert.ok(pinnedSvg.includes('Espresso') && pinnedSvg.includes('Milk'), 'pinned and linked items exported');
  assert.ok(!pinnedSvg.includes('Olive Oil'), 'unlinked item excluded from the Pinned only SVG');

  // With 0 pinned items, Pinned only is inactive and falls back to normal full-map visibility
  doc.nodes[0].locked = false;
  normalizeViewState(doc);
  assert.equal(computeVisibleMask(doc, ''), null);
});

test('Pinned only: the item pointed at, dragged or in the Spotlight shows all its links and the items they reach', () => {
  const doc = createBlankDocument('', ['Honey', 'Milk', 'Butter', 'Salt']);
  const link = (a, b, label, score = 0.8) => setDirectedEdge(doc, a, b, { score, label, mirror: true });
  link(0, 1, 'warm');
  link(0, 2, 'spread');
  link(1, 2, 'creamy'); // between two items linked to the pinned Honey
  link(2, 3, 'salted', 0.5); // Salt has no link to Honey, so Pinned only hides it
  setDirectedEdge(doc, 1, 0, { score: 0.3 }); // one one-way link, so Show Directed only can turn on
  const physics = new VerletEngine();
  const store = new WorkspaceStore(physics);
  store.loadDocument(doc, 'pins.nodal', { warmStart: false });
  [[0, 0], [-300, 200], [300, 200], [300, -250]].forEach(([x, y], i) => physics.setNodePosition(i, x, y));
  store.setItemPinned(0, true);
  store.setFilter('pinnedNodes', true);

  let texts = [];
  const ctx = {
    save() {}, restore() {}, setTransform() {}, clearRect() {}, translate() {}, scale() {}, rotate() {},
    beginPath() {}, moveTo() {}, lineTo() {}, arc() {}, fill() {}, stroke() {}, quadraticCurveTo() {}, closePath() {},
    strokeText() {}, fillText(text) { texts.push(text); },
    createLinearGradient() { return { addColorStop() {} }; },
    measureText(text) { return { width: text.length * 6 }; },
  };
  const renderer = new CanvasRenderer({ getContext: () => ctx });
  renderer.width = 800;
  renderer.height = 600;
  const draw = (opts = {}) => { texts = []; renderer.draw(store.doc, physics, store.runtime, opts); return texts; };
  const pointAtButter = () => draw({ hoverNodeIdx: 2, hoverMix: 1 });

  const atRest = draw();
  assert.deepEqual(['warm', 'spread', 'creamy'].filter(t => atRest.includes(t)), ['warm', 'spread'], 'at rest: only links touching the pin');
  assert.ok(!atRest.includes('Salt') && !atRest.includes('salted'), 'at rest: Salt is hidden');
  assert.ok(draw({ hoverNodeIdx: 1, hoverMix: 1 }).includes('creamy'), 'pointing at Milk shows its link to Butter');
  assert.equal(fillFocusKeepMask(store.doc, [1])[2], 1, 'pointing at Milk keeps Butter bright');

  // Pointing at Butter acts like pinning it for the moment: Salt and its link come back
  assert.ok(['creamy', 'salted', 'Salt'].every(t => pointAtButter().includes(t)), 'pointing at Butter shows all its links and Salt');
  store.runtime.draggingIndex = 2;
  assert.ok(['creamy', 'salted', 'Salt'].every(t => draw({ dragVisualActive: true }).includes(t)), 'dragging Butter does the same');
  store.runtime.draggingIndex = -1;
  assert.ok(!draw().includes('Salt'), 'Salt hides again once the pointer leaves');
  store.runtime.animateIndex = 2;
  assert.ok(['creamy', 'salted', 'Salt'].every(t => draw().includes(t)), 'the Spotlight tour landing on Butter does the same');
  store.runtime.animateIndex = 1;
  assert.ok(draw().includes('creamy') && !texts.includes('Salt'), 'moving on to Milk shows its links and hides Salt again');
  store.runtime.animateIndex = -1;

  // Link strength, search and Show Directed only still apply to what the pointer shows
  store.setEdgeRange(0.6, 1);
  assert.ok(!pointAtButter().includes('Salt') && pointAtButter().includes('creamy'), 'a link below Link strength brings nothing back');
  store.setEdgeRange(0, 1);
  store.setQuery('u'); // Butter only
  assert.ok(!pointAtButter().includes('Salt'), 'an item the search hides stays hidden');
  store.setQuery('');
  assert.ok(store.setFilter('directedLinks', true));
  assert.equal(visibleEdgeScore(store.doc, getEdgePair(store.doc, 1, 2), null, true, 1), 0);
  assert.ok(!pointAtButter().includes('Salt'), 'a symmetric link under Show Directed only brings nothing back');
});

test('search matches link relationship labels as well as node names while respecting active filters', () => {
  const csv = [
    'From,To,Score,Label',
    'Lemon,Olive Oil,0.8,emulsifies vinaigrette',
    'Olive Oil,Lemon,0.8,emulsifies vinaigrette',
    'Basil,Tomatoes,0.9,lifts sweet acidity',
    'Tomatoes,Basil,0.3,',
    'Garlic,Salt,0,ghost inactive note',
  ].join('\n');
  const doc = createDocumentFromMatrixText(csv, 'LinkSearch.csv');
  const idx = name => doc.nodes.findIndex(n => n.label === name);

  // Query matching only an edge label surfaces both endpoints of that active link
  const emuls = buildInspectorModel(doc, 'vinaigrette');
  assert.deepEqual(
    emuls.rows.map(i => doc.nodes[i].label).sort(),
    ['Lemon', 'Olive Oil']
  );

  // Inactive (0-score) links with leftover labels do not pull in phantom nodes
  const ghost = buildInspectorModel(doc, 'ghost');
  assert.deepEqual(ghost.rows, []);

  // Query matching both a node name and a link label returns their union
  const union = buildInspectorModel(doc, 'gar');
  assert.deepEqual(union.rows.map(i => doc.nodes[i].label), ['Garlic']);
  const acid = buildInspectorModel(doc, 'acidity');
  assert.deepEqual(acid.rows.map(i => doc.nodes[i].label).sort(), ['Basil', 'Tomatoes']);

  // Show Directed only excludes symmetric matching links while keeping directed matching links
  doc.view.filters.directedLinks = true;
  assert.deepEqual(buildInspectorModel(doc, 'vinaigrette').rows, []);
  assert.deepEqual(
    buildInspectorModel(doc, 'acidity').rows.map(i => doc.nodes[i].label).sort(),
    ['Basil', 'Tomatoes']
  );
  doc.view.filters.directedLinks = false;

  // Pinned only constrains link-label matches to pinned items and the items they link to
  doc.nodes[idx('Basil')].locked = true;
  doc.view.filters.pinnedNodes = true;
  assert.deepEqual(buildInspectorModel(doc, 'acidity').rows.map(i => doc.nodes[i].label), ['Basil', 'Tomatoes']);
  assert.deepEqual(buildInspectorModel(doc, 'vinaigrette').rows, [], 'links away from the pinned item stay hidden');
});

test('buildInspectorModel keeps stable row order, highlights pinned/related in place, and unlocks scores at <=30 filtered rows', () => {
  // A-C (0.8), A-D (0.6), B-C (0.7), B-E (0.9)
  const csv = [
    'q,A,B,C,D,E',
    'A,1,0,0.8,0.6,0',
    'B,0,1,0.7,0,0.9',
    'C,0.8,0.7,1,0,0',
    'D,0.6,0,0,1,0',
    'E,0,0.9,0,0,1',
  ].join('\n');
  const doc = createDocumentFromMatrixText(csv, 'inspector.csv');

  // 0 pinned: stable document order, no related highlights
  let m = buildInspectorModel(doc);
  assert.deepEqual(m.rows, [0, 1, 2, 3, 4]);
  assert.deepEqual(m.pinned, []);
  assert.equal(m.relatedSet.size, 0);
  assert.equal(m.showUnpinAll, false);
  assert.equal(m.canShowScores, true);

  // Pin A (0): row order DOES NOT CHANGE; C (2) and D (3) highlight as related; showUnpinAll true for >=1 pinned
  doc.nodes[0].locked = true;
  m = buildInspectorModel(doc);
  assert.deepEqual(m.rows, [0, 1, 2, 3, 4]);
  assert.equal(m.pinnedSet.has(0), true);
  assert.deepEqual([...m.relatedSet].sort(), [2, 3]);
  assert.equal(m.showUnpinAll, true);

  // Narrowing edgeLower to 0.75 drops D (0.6) from relatedSet while keeping C (0.8)
  doc.view.edgeLower = 0.75;
  m = buildInspectorModel(doc);
  assert.deepEqual([...m.relatedSet], [2]);
  doc.view.edgeLower = 0;

  // Pin B (1) too: row order still unchanged; showUnpinAll true; relatedSet = {C, D, E}
  doc.nodes[1].locked = true;
  m = buildInspectorModel(doc);
  assert.deepEqual(m.rows, [0, 1, 2, 3, 4]);
  assert.equal(m.showUnpinAll, true);
  assert.deepEqual([...m.relatedSet].sort(), [2, 3, 4]);

  // Over-cap dataset: unfiltered blocks scores; filtering to <= cap unlocks scores
  const big = createDocumentFromMatrixText(
    matrixCsv([...itemLabels(SCORE_CAP - 2), 'plan A', 'plan B', 'plan C'], () => 0.5), 'big.csv');
  const bigAll = buildInspectorModel(big, '');
  assert.equal(bigAll.rows.length, SCORE_CAP + 1);
  assert.equal(bigAll.overScoreCap, true);
  assert.equal(bigAll.canShowScores, false);

  const bigFiltered = buildInspectorModel(big, 'plan');
  assert.equal(bigFiltered.rows.length, 3);
  assert.equal(bigFiltered.overScoreCap, false);
  assert.equal(bigFiltered.canShowScores, true);
});

test('computeFitView fits only displayed items comfortably and respects open chrome insets', () => {
  // 4 nodes: A & B sit in a compact pair on the left, C & D sit far away on the right
  const doc = createBlankDocument('fit', ['Alpha', 'Beta', 'Gamma Far Away', 'Delta Long Rightmost Label']);
  const physics = new VerletEngine();
  physics.load(doc.nodes, doc.edges);
  physics.setNodePosition(0, -400, -100);
  physics.setNodePosition(1, -200, 100);
  physics.setNodePosition(2, 600, -300);
  physics.setNodePosition(3, 800, 300);

  const vw = 1200;
  const vh = 800;

  const margin = FIT_VIEW_DEFAULTS.minMarginPx;

  // 1. Full graph fit with Top Bar and Bottom Bar open, Inspector closed
  const fitAllClosed = computeFitView(doc, physics, { width: vw, height: vh, insets: chromeInsets() });
  assert.ok(fitAllClosed);

  // Verify every node circle and right-extending label fits inside usable area with comfortable margin
  for (let i = 0; i < doc.nodes.length; i++) {
    const sx = physics.x[i] * fitAllClosed.zoom + vw * 0.5 + fitAllClosed.xpan;
    const sy = physics.y[i] * fitAllClosed.zoom + vh * 0.5 + fitAllClosed.ypan;
    const r = (doc.nodes[i].autoDiameter * 0.5) * fitAllClosed.zoom;
    const lw = doc.nodes[i].label.length * 6.5;
    assert.ok(sx - r >= margin, `node ${i} left edge has clean margin (${sx - r})`);
    assert.ok(sx + Math.max(r, lw) <= vw - margin, `node ${i} right edge + label inside viewport`);
    assert.ok(sy - r >= TOP_BAR + margin, `node ${i} top edge below top bar`);
    assert.ok(sy + r <= vh - BOTTOM_BAR - margin, `node ${i} bottom edge above bottom bar`);
  }

  // 2. Open Inspector: zoom shrinks / pans right so nothing overlaps the sidebar
  const fitInspectorOpen = computeFitView(doc, physics, { width: vw, height: vh, insets: chromeInsets({ inspector: true }) });
  assert.ok(fitInspectorOpen.zoom < fitAllClosed.zoom, 'opening inspector reduces fit zoom on wide graph');
  assert.ok(fitInspectorOpen.xpan > fitAllClosed.xpan, 'opening inspector shifts graph right');
  const leftMostX = physics.x[0] * fitInspectorOpen.zoom + vw * 0.5 + fitInspectorOpen.xpan
    - (doc.nodes[0].autoDiameter * 0.5) * fitInspectorOpen.zoom;
  assert.ok(leftMostX >= INSPECTOR + margin, `leftmost node clears open inspector (${leftMostX.toFixed(1)})`);

  // 3. Closing bottom control bar frees vertical height for taller graphs
  const fitBarHidden = computeFitView(doc, physics, { width: vw, height: vh, insets: chromeInsets({ bottomBar: false }) });
  assert.ok(fitBarHidden.ypan > fitAllClosed.ypan, 'hiding bottom bar shifts vertical center downward');

  // 4. Pinned Only (only nodes 0 & 1 visible; no links): zooms in significantly on just A & B and centers them
  doc.nodes[0].locked = true;
  doc.nodes[1].locked = true;
  doc.view.filters.pinnedNodes = true;
  const pinnedMask = computeVisibleMask(doc, '');
  const fitPinned = computeFitView(
    doc,
    physics,
    { width: vw, height: vh, insets: chromeInsets({ inspector: true }) },
    { visibleMask: pinnedMask }
  );
  assert.ok(fitPinned.zoom > fitInspectorOpen.zoom * 1.5, 'fitting 2 pinned items zooms in substantially');
  assert.ok(fitPinned.zoom <= FIT_VIEW_DEFAULTS.maxZoom, 'multi-item fit respects maxZoom ceiling');
  // Center of A & B lands near the center of the open canvas (right of the inspector)
  const openCenterX = INSPECTOR + (vw - INSPECTOR) / 2;
  const midABx = ((physics.x[0] + physics.x[1]) * 0.5) * fitPinned.zoom + vw * 0.5 + fitPinned.xpan;
  assert.ok(Math.abs(midABx - openCenterX) < 40, `pinned pair centered in open canvas (got ${midABx.toFixed(1)}, center ${openCenterX})`);
  // World positions were NOT mutated
  assert.equal(physics.x[0], -400);

  // 5. Single displayed item caps zoom at comfortable single-item level
  const singleMask = new Uint8Array([1, 0, 0, 0]);
  const fitOne = computeFitView(
    doc,
    physics,
    { width: vw, height: vh, insets: chromeInsets() },
    { visibleMask: singleMask }
  );
  assert.equal(fitOne.zoom, FIT_VIEW_DEFAULTS.singleItemZoom);

  // 6. Zero visible items returns null safely
  const noneMask = new Uint8Array([0, 0, 0, 0]);
  assert.equal(computeFitView(doc, physics, { width: vw, height: vh }, { visibleMask: noneMask }), null);
});

test('sampleColorRamp and autoColor map importance across cerulean -> indigo -> plum -> tangerine without green skew', () => {
  assert.equal(sampleColorRamp(NODE_COLOR_RAMP, 0), NODE_COLOR_RAMP[0][1]);
  assert.equal(sampleColorRamp(NODE_COLOR_RAMP, 1), NODE_COLOR_RAMP[NODE_COLOR_RAMP.length - 1][1]);
  assert.equal(sampleColorRamp(NODE_COLOR_RAMP, -0.5), NODE_COLOR_RAMP[0][1]);
  assert.equal(sampleColorRamp(NODE_COLOR_RAMP, 1.5), NODE_COLOR_RAMP[NODE_COLOR_RAMP.length - 1][1]);

  // A varied graph spreads importance across the whole ramp
  const varied = createDocumentFromMatrixText(largeGraphCsv(40), 'varied.csv');
  for (const node of varied.nodes) {
    assert.match(node.autoColor, /^#[0-9a-f]{6}$/i);
    const { r, g, b } = hexToRgb(node.autoColor);
    assert.ok(g < Math.max(r, b), `expected non-green-dominant autoColor for ${node.label}, got ${node.autoColor}`);
  }
});

test('WorkspaceStore enforces saved-layout sleep, view-preserving undo/redo, drag/shake undo, and pinnedOnly invariant', () => {
  const physics = new VerletEngine();
  const store = new WorkspaceStore(physics);

  // 1. Loading a saved document with finite positions keeps physics asleep (alpha = 0)
  const raw = createBlankDocument('Saved', ['Alpha', 'Beta', 'Gamma']);
  raw.nodes[0].x = -100; raw.nodes[0].y = 10;
  raw.nodes[1].x = 100; raw.nodes[1].y = -10;
  raw.nodes[2].x = 0; raw.nodes[2].y = 120;
  const savedDoc = deserializeDocument(serializeDocument(raw), 'Saved.nodal.json');
  store.loadDocument(savedDoc, 'Saved.nodal.json', { warmStart: false, isDirty: false });

  assert.equal(physics.isSleeping(), true, 'saved project loads sleeping with zero drift');
  assert.equal(store.dirty, false);
  assert.equal(physics.x[0], -100);

  // 2. Rename preview + Escape cancel (commit: false) leaves dirty === false and no extra history
  store.renameItem(0, 'Alpha Draft', { commit: false });
  assert.equal(store.displayDoc.nodes[0].label, 'Alpha Draft');
  assert.equal(store.doc.nodes[0].label, 'Alpha');
  assert.equal(store.dirty, false);
  store.renameItem(0, 'Alpha', { commit: false });
  assert.equal(store.doc.nodes[0].label, 'Alpha');
  assert.equal(store.dirty, false);
  assert.equal(store.history.canUndo(), false);

  // 3. View settings survive undo/redo of document edits, and non-structural undo stays asleep
  store.setItemColor(0, '#E07A38');
  assert.equal(store.dirty, true);
  store.setView({ twilight: true, edgeLower: 0.35, showEdges: false }, { markDirty: false });
  store.setCamera({ zoom: 1.8, xpan: 42, ypan: -19 });

  assert.equal(store.undo(), true);
  assert.equal(store.doc.nodes[0].customColor, null, 'color edit undone');
  assert.equal(store.doc.view.twilight, true, 'twilight preserved across undo');
  assert.equal(store.doc.view.edgeLower, 0.35, 'scrubber range preserved across undo');
  assert.equal(store.doc.view.showEdges, false, 'edge toggle preserved across undo');
  assert.equal(store.doc.view.zoom, 1.8, 'camera preserved across undo');
  assert.equal(physics.isSleeping(), true, 'undo of color change keeps physics asleep');

  assert.equal(store.redo(), true);
  assert.equal(store.doc.nodes[0].customColor, '#E07A38');
  assert.equal(physics.isSleeping(), true);

  // 4. Node drag is undoable and restores exact pre-drag position
  store.beginNodeDrag(1);
  store.moveDraggedNode(1, 240, -85);
  store.endNodeDrag(1, { moved: true });
  assert.equal(physics.x[1], 240);
  assert.equal(store.undo(), true);
  assert.equal(physics.x[1], 100, 'undo restores pre-drag X');
  assert.equal(physics.y[1], -10, 'undo restores pre-drag Y');

  // 5. pinnedOnly invariant clears automatically when the last pinned item is unpinned
  store.setItemPinned(0, true);
  store.setView({ pinnedOnly: true });
  assert.equal(store.doc.view.pinnedOnly, true);
  assert.ok(store.runtime.visibleMask instanceof Uint8Array);
  store.setItemPinned(0, false);
  assert.equal(store.doc.view.pinnedOnly, false, 'pinnedOnly auto-clears when last pin is removed');
  assert.equal(store.runtime.visibleMask, null);

  // 6. Score edit settles and updates tip coordinates cleanly for undo/redo
  store.setEdgeScore(0, 1, 0.95);
  assert.equal(physics.isSleeping(), false);
  for (let s = 0; s < 350 && !physics.isSleeping(); s++) physics.step();
  assert.equal(physics.isSleeping(), true);
  store.onPhysicsSettled();
  const settledX1 = Math.round(physics.x[1] * 100) / 100;

  assert.equal(store.undo(), true);
  assert.equal(getEdgeScore(store.doc, 0, 1), 0);
  assert.equal(store.redo(), true);
  assert.equal(getEdgeScore(store.doc, 0, 1), 0.95);
  assert.equal(physics.isSleeping(), true, 'redo of settled score edit restores sleeping layout');
  assert.equal(Math.round(physics.x[1] * 100) / 100, settledX1);
});

test('file-io helpers sanitize filenames, classify formats, and enforce .nodal naming', () => {
  assert.equal(APP_CONFIG.fileExtension, '.nodal');
  assert.equal(sanitizeProjectFilename('My:Study/2026?'), 'My-Study-2026-.nodal');
  assert.equal(sanitizeProjectFilename('   '), null);
  assert.equal(sanitizeProjectFilename('Shop.nodal.json'), 'Shop.nodal');
  assert.equal(suggestProjectFilename('Shop.csv'), 'Shop.nodal');
  assert.equal(suggestProjectFilename('Shop.nodal.json'), 'Shop.nodal');
  assert.equal(suggestProjectFilename('Legacy.netexp.json'), 'Legacy.nodal');
  assert.equal(suggestProjectFilename('Shop.xlsx'), 'Shop.nodal');
  assert.equal(displayFileStem('Kitchen Staples.nodal'), 'Kitchen Staples');
  assert.equal(displayFileStem('Kitchen Staples.nodal.json'), 'Kitchen Staples');
  assert.equal(displayFileStem('Shop.xlsx'), 'Shop');
  assert.equal(isUntitledFileName('Untitled'), true);
  assert.equal(isUntitledFileName('Untitled.nodal'), true);
  assert.equal(isUntitledFileName('Shop.nodal'), false);
  assert.equal(classifyLocalFileKind('Map.nodal'), 'project');
  assert.equal(classifyLocalFileKind('Map.nodal.json'), 'project');
  assert.equal(classifyLocalFileKind('Shop.xlsx'), 'xlsx');
  assert.equal(classifyLocalFileKind('Legacy.xls'), 'xls');
  assert.equal(classifyLocalFileKind('Table.csv'), 'matrix');
});

test('WorkspaceStore guards mid-save edits and document replacement', () => {
  const physics = new VerletEngine();
  const store = new WorkspaceStore(physics);
  const blank = createBlankDocument('Test', ['A', 'B', 'C']);
  store.loadDocument(blank, 'Untitled', { warmStart: true, isDirty: true });

  // 1. captureSaveSnapshot returns chosen filename & valid v2 JSON without mutating live store until committed
  const snap = store.captureSaveSnapshot('Study One.nodal');
  assert.equal(snap.fileName, 'Study One.nodal');
  assert.equal(JSON.parse(snap.json).v, 2);
  assert.equal('sourceFileName' in JSON.parse(snap.json), false, 'v2 format leaves filename to OS instead of embedding stale names');
  assert.equal(store.fileName, 'Untitled');

  // 2. Normal Save As commit updates active filename, doc.sourceFileName, and clears dirty
  const ok = store.markSaved('Study One.nodal', {
    expectedGeneration: snap.generation,
    expectedVersion: snap.editVersion,
  });
  assert.deepEqual(ok, { applied: true, stillDirty: false });
  assert.equal(store.fileName, 'Study One.nodal');
  assert.equal(store.doc.sourceFileName, 'Study One.nodal');
  assert.equal(store.dirty, false);

  // 3. Edit made mid-save keeps dirty === true honestly
  store.setItemColor(0, '#E07A38');
  const snapMid = store.captureSaveSnapshot('Study Two.nodal');
  store.renameItem(0, 'Alpha', { commit: true }); // edit occurs while save is in flight
  const midRes = store.markSaved('Study Two.nodal', {
    expectedGeneration: snapMid.generation,
    expectedVersion: snapMid.editVersion,
  });
  assert.deepEqual(midRes, { applied: true, stillDirty: true });
  assert.equal(store.dirty, true);
  assert.equal(store.fileName, 'Study Two.nodal');

  // 4. Document switch mid-save prevents stale save commit from overwriting new doc
  const staleSnap = store.captureSaveSnapshot('Stale.nodal');
  store.loadDocument(createBlankDocument('Fresh', ['X', 'Y']), 'Fresh.nodal', { warmStart: true, isDirty: false });
  const staleRes = store.markSaved('Stale.nodal', {
    expectedGeneration: staleSnap.generation,
    expectedVersion: staleSnap.editVersion,
  });
  assert.equal(staleRes.applied, false);
  assert.equal(store.fileName, 'Fresh.nodal');
});

test('parses a real Excel-authored workbook (shared strings) into the expected 32-item matrix', async () => {
  // fixtures/shop.xlsx: Project Demo/Shop.xlsx as saved by Excel in 2016, with only its
  // docProps/thumbnail.jpeg entry removed (zip -d); every other entry is byte-identical.
  // It is the one test of Excel's sharedStrings layout, which Nodal's own exporter never writes.
  const buf = fs.readFileSync(path.join(FIXTURES_DIR, 'shop.xlsx'));
  const workbook = await parseXlsxWorkbook(buf);
  assert.equal(workbook.sheets.length, 1);

  const sel = selectMatrixSheet(workbook.sheets);
  assert.deepEqual(sel, { autoIndex: 0, needsPicker: false });

  const fromXlsx = createDocumentFromMatrixGrid(workbook.sheets[0].rows, 'Shop.xlsx', 'average');
  assert.equal(fromXlsx.nodes.length, 32);
  assert.equal(fromXlsx.isAsymmetric, false);
  assert.equal(fromXlsx.title, 'to what degree are these activities similar?');
  assert.deepEqual(fromXlsx.nodes.slice(0, 3).map(n => n.label), ['lay out plans', 'modify plans', 'confirm plans']);
  assert.equal(fromXlsx.nodes[31].label, 'test tools');
  assert.equal(getEdgeScore(fromXlsx, 0, 1), 0.76);
  assert.equal(getEdgeScore(fromXlsx, 5, 6), 0.26);
  // Whole-matrix checksum: every one of the 496 pairs is linked and the scores sum to 53.21
  let sum = 0;
  let linked = 0;
  for (let i = 0; i < 32; i++) {
    for (let j = i + 1; j < 32; j++) {
      const v = getEdgeScore(fromXlsx, i, j);
      sum += v;
      if (v > 0) linked++;
    }
  }
  assert.equal(linked, 496);
  assert.ok(Math.abs(sum - 53.21) < 1e-6, `score checksum ${sum}`);

  // Zip entries too small to compress are stored uncompressed (method 0) and must read back too
  const stored = await writeZipEntries([{ name: 'tiny.txt', text: 'x' }]);
  const storedEntries = await readZipEntries(stored.buffer.slice(stored.byteOffset, stored.byteOffset + stored.byteLength));
  assert.equal(new TextDecoder().decode(storedEntries.get('tiny.txt')), 'x');
});

test('Excel (.xlsx) export writes Matrix + Items sheets and round-trips back into Nodal identically', async () => {
  const sym = [[1, 0.9, 0.35, 0], [0.9, 1, 0.6, 0.15], [0.35, 0.6, 1, 0.75], [0, 0.15, 0.75, 1]];
  const doc = createDocumentFromMatrixText(matrixCsv(['Espresso', 'Milk', 'Oats', 'Honey'], (i, j) => sym[i][j]), 'kitchen.csv');
  // Include XML special characters in a label to verify escaping round-trip
  renameNode(doc, 0, 'Espresso & "Crema" <1>');
  doc.nodes[0].locked = true;
  setNodeColor(doc, 0, '#E07A38');

  const bytes = await buildXlsxWorkbookBytes(doc);
  assert.ok(bytes instanceof Uint8Array && bytes.length > 500);

  const wb = await parseXlsxWorkbook(bytes);
  assert.deepEqual(wb.sheets.map(s => s.name), ['Matrix', 'Links', 'Items']);

  // Nodal 3-sheet export auto-selects Matrix without prompting the user
  const sel = selectMatrixSheet(wb.sheets);
  assert.deepEqual(sel, { autoIndex: 0, needsPicker: false });

  // Generic multi-sheet workbook asks user to choose a sheet
  const genericSel = selectMatrixSheet([{ name: 'Summary', rows: [] }, { name: 'Raw Data', rows: [] }]);
  assert.deepEqual(genericSel, { autoIndex: 0, needsPicker: true });

  // Verify Items metrics sheet contents
  const itemsRows = wb.sheets[2].rows;
  assert.deepEqual(itemsRows[0], ['Item', 'Links (Degree)', 'Total Strength', 'Importance', 'Pinned', 'Custom Color']);
  assert.equal(itemsRows.length, doc.nodes.length + 1);
  assert.equal(itemsRows[1][0], 'Espresso & "Crema" <1>');
  assert.equal(Number(itemsRows[1][1]), doc.nodes[0].degree);
  assert.equal(itemsRows[1][4], 'Yes');
  assert.equal(itemsRows[1][5], '#E07A38');

  const roundTripped = createDocumentFromMatrixGrid(wb.sheets[sel.autoIndex].rows, 'kitchen.xlsx');
  assert.equal(roundTripped.title, doc.title);
  assert.equal(roundTripped.nodes.length, doc.nodes.length);
  for (let i = 0; i < doc.nodes.length; i++) {
    assert.equal(roundTripped.nodes[i].label, doc.nodes[i].label);
    for (let j = i + 1; j < doc.nodes.length; j++) {
      assert.ok(
        Math.abs(getEdgeScore(roundTripped, i, j) - getEdgeScore(doc, i, j)) < 1e-6,
        `Round-trip score mismatch at (${i},${j})`
      );
    }
  }
});

test('fallback chrome sizes in config.js match styles.css', () => {
  const css = fs.readFileSync(path.join(APP_ROOT, 'src', 'styles.css'), 'utf8');
  const cssPx = (selector, prop) => {
    const block = new RegExp(`^${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`, 'm').exec(css);
    assert.ok(block, `${selector} rule found in styles.css`);
    const m = new RegExp(`(?:^|;|\\s)${prop}:\\s*(\\d+)px`).exec(block[1]);
    assert.ok(m, `${selector} declares ${prop} in px`);
    return Number(m[1]);
  };
  assert.equal(cssPx('.top-bar', 'height'), CHROME_SIZE_PX.topBar);
  assert.equal(cssPx('.bottom-bar', 'height'), CHROME_SIZE_PX.bottomBar);
  assert.equal(cssPx('.inspector', 'width'), CHROME_SIZE_PX.inspector);
});

test('production HTML matches source, excludes tuning panels and contains valid inline JS', () => {
  assert.equal(APP_CONFIG.name, 'Nodal');
  assert.equal(APP_CONFIG.fileExtension, '.nodal');
  assert.equal(suggestProjectFilename('Shop.csv'), 'Shop.nodal');
  assert.equal(suggestProjectFilename('Shop.nodal'), 'Shop.nodal');
  assert.equal(suggestProjectFilename('Shop.nodal.json'), 'Shop.nodal');
  assert.equal(suggestProjectFilename('Legacy.netexp.json'), 'Legacy.nodal');

  execFileSync('python3', ['-B', 'build.py', '--check'], { cwd: APP_ROOT });
  const htmlPath = path.join(APP_ROOT, 'dist', 'nodal.html');
  assert.ok(fs.existsSync(htmlPath), 'dist/nodal.html should exist');
  const html = fs.readFileSync(htmlPath, 'utf8');
  assert.ok(html.includes('<title>Nodal</title>'));
  assert.doesNotMatch(html, /function mountDev|dev-vis-trigger|dev-edge-trigger/);
  assert.ok(!html.includes('<!-- INLINE_CSS -->'));
  assert.ok(!html.includes('<!-- INLINE_JS -->'));
  const m = html.match(/<script>([\s\S]*)<\/script>/);
  assert.ok(m, 'inline script block present');
  // Validate JS syntax cleanly using Function constructor
  assert.doesNotThrow(() => new Function(m[1]));
});

test('landing site pages enforce local CSP, relative asset links, and Pages version slot', () => {
  const siteDir = path.join(APP_ROOT, 'site');
  const indexHtml = fs.readFileSync(path.join(siteDir, 'index.html'), 'utf8');
  assert.ok(fs.existsSync(path.join(siteDir, 'site.css')), 'site/site.css should exist');
  // demo.js is generated from src/site-demo.js; build.py --check (production HTML test) keeps it current
  assert.doesNotThrow(() => new Function(fs.readFileSync(path.join(siteDir, 'demo.js'), 'utf8')));
  assert.match(indexHtml, /http-equiv="Content-Security-Policy"/);
  assert.match(indexHtml, /connect-src 'none'/);
  assert.match(indexHtml, /href="site\.css"/);
  assert.match(indexHtml, /src="demo\.js"/);
  assert.match(indexHtml, /href="app\/"/);
  assert.match(indexHtml, /<p class="version">[^<]+<\/p>/);
  assert.doesNotMatch(indexHtml, /<(?:script|link|img)[^>]+(?:src|href)="https?:\/\//i);
  // Same wording as the app: network / graph / items, never map, study or node (visible text and aria-labels)
  const visible = indexHtml.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|head)[\s\S]*?<\/\1>/g, '')
    .replace(/<[^>]*aria-label="([^"]*)"[^>]*>/g, ' $1 ').replace(/<[^>]+>/g, ' ');
  assert.doesNotMatch(visible, /\b(maps?|study|studies|nodes?)\b/i);
  // The examples the site names are the app's examples
  for (const file of [KITCHEN_DIRECTED_NAME, MOVIES_8090_NAME]) {
    const name = file.replace(/\.csv$/, '');
    assert.ok(indexHtml.includes(name), `site names "${name}"`);
  }
});

test('how-to site page keeps the local CSP, relative links and app wording', () => {
  const html = fs.readFileSync(path.join(APP_ROOT, 'site', 'how-to.html'), 'utf8');
  assert.match(html, /http-equiv="Content-Security-Policy"/);
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /href="site\.css"/);
  assert.match(html, /href="app\/"/);
  assert.match(html, /href="index\.html"/);
  assert.doesNotMatch(html, /<(?:script|link|img)[^>]+(?:src|href)="https?:\/\//i);
  const visible = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|head)[\s\S]*?<\/\1>/g, '')
    .replace(/<[^>]*aria-label="([^"]*)"[^>]*>/g, ' $1 ').replace(/<[^>]+>/g, ' ');
  assert.doesNotMatch(visible, /\b(maps?|study|studies|nodes?)\b/i);
  assert.ok(html.includes(KITCHEN_DIRECTED_NAME.replace(/\.csv$/, '')), 'guide names the Kitchen Staples example');
  // Every screenshot the guide shows is a local file with alt text
  const imgs = [...html.matchAll(/<img\b[^>]*>/g)].map(m => m[0]);
  assert.ok(imgs.length > 0, 'guide has screenshots');
  for (const tag of imgs) {
    const src = tag.match(/src="([^"]+)"/)?.[1];
    assert.ok(src && !/^https?:/i.test(src), `local image: ${src}`);
    assert.ok(fs.existsSync(path.join(APP_ROOT, 'site', src)), `image exists: ${src}`);
    assert.match(tag, /alt="[^"]+"/, `alt text: ${src}`);
  }
  // The guide opens in its own tab, so it can sit beside the app: every site link to it says so
  const siteDir = path.join(APP_ROOT, 'site');
  const guideLinks = fs.readdirSync(siteDir).filter(f => f.endsWith('.html'))
    .flatMap(f => [...fs.readFileSync(path.join(siteDir, f), 'utf8').matchAll(/<a\b[^>]*href="how-to\.html[^"]*"[^>]*>/g)].map(m => [f, m[0]]));
  assert.ok(guideLinks.length > 0, 'the landing page links to the guide');
  for (const [file, tag] of guideLinks) {
    assert.match(tag, /target="_blank"/, `${file}: guide link opens a new tab`);
    assert.match(tag, /rel="noopener"/, `${file}: guide link uses rel="noopener"`);
  }
});

test('landing demo builds its Kitchen Staples slice: every row names a real item', () => {
  const doc = buildDemoDocument();
  const rows = readSrc('site-demo.js').match(/const ROWS = `([^`]*)`/)[1].split(/[|\n]/);
  assert.equal(doc.nodes.length, 12);
  for (const row of rows) {
    const [from, to, score] = row.split(',');
    const i = doc.nodes.findIndex(n => n.label === from);
    const j = doc.nodes.findIndex(n => n.label === to);
    assert.ok(i >= 0 && j >= 0, `"${row}" names two demo items`);
    assert.equal(getDirectedEdgeScore(doc, i, j), Number(score));
  }
});

test('CSV parser auto-detects 2/3-column edge lists, detects >1 scales, normalizes cleanly, and trims summary rows', () => {
  // 1. Valid 2x2 square matrix is NOT misclassified as an edge list
  const sq2 = 'q,A,B\nA,1,0.7\nB,0.7,1\n';
  const parsedSq2 = parseMatrixText(sq2);
  assert.equal(parsedSq2.format, 'matrix');
  assert.deepEqual(parsedSq2.labels, ['A', 'B']);

  // 2. 3-column weighted edge list with header
  const edge3 = 'Source,Target,Strength\nAlpha,Beta,0.8\nBeta,Gamma,0.4\nAlpha,Gamma,0.2\n';
  const parsedEdge3 = parseMatrixText(edge3);
  assert.equal(parsedEdge3.format, 'edge-list');
  assert.deepEqual(parsedEdge3.labels, ['Alpha', 'Beta', 'Gamma']);
  assert.equal(parsedEdge3.title, 'Strength');
  const edgeDoc = createDocumentFromMatrixText(edge3, 'edges.csv');
  assert.equal(getEdgeScore(edgeDoc, 0, 1), 0.8);
  assert.equal(getEdgeScore(edgeDoc, 1, 2), 0.4);
  assert.equal(getEdgeScore(edgeDoc, 0, 2), 0.2);

  // 3. 2-column unweighted edge list (defaults score to 1)
  const edge2 = 'Alpha,Beta\nBeta,Gamma\n';
  const parsedEdge2 = parseMatrixText(edge2);
  assert.equal(parsedEdge2.format, 'edge-list');
  assert.equal(parsedEdge2.labels.length, 3);
  assert.equal(parsedEdge2.rawMatrix[0 * 3 + 1], 1);
  assert.equal(isEdgeListGrid([['A', 'B'], ['B', 'C']]), true);

  // 4. Out-of-range Likert 0-5 matrix reports scale and normalizes proportionally when requested
  const likert = 'Rating,A,B,C\nA,5,5,2.5\nB,5,5,0\nC,2.5,0,5\n';
  const probe = parseMatrixText(likert);
  assert.equal(probe.scale.maxRaw, 5);
  assert.equal(probe.scale.outOfRangeCount, 4);
  assert.equal(probe.scale.normalized, false);

  const normDoc = createDocumentFromMatrixText(likert, 'likert.csv', 'average', { normalize: true });
  assert.equal(normDoc.importMeta.scale.normalized, true);
  assert.equal(getEdgeScore(normDoc, 0, 1), 1);
  assert.equal(getEdgeScore(normDoc, 0, 2), 0.5);
  assert.equal(getEdgeScore(normDoc, 1, 2), 0);

  // 5. Trailing summary row ("Total") is trimmed instead of becoming a phantom node
  const withTotal = 'q,A,B,C\nA,1,0.5,0.2\nB,0.5,1,0.8\nC,0.2,0.8,1\nTotal,1.7,2.3,2.0\n';
  const trimmed = parseMatrixText(withTotal);
  assert.equal(trimmed.labels.length, 3);
  assert.equal(trimmed.trimmedRows, 1);
});

test('HistoryStack deduplicates identical snapshot objects and serializeDocument supports compact deterministic snapshots', () => {
  const doc = createBlankDocument('h', ['A', 'B', 'C']);
  const s1 = serializeDocument(doc, { pretty: false, includeTimestamp: false });
  const s2 = serializeDocument(doc, { pretty: false, includeTimestamp: false });
  assert.equal(s1, s2, 'deterministic compact JSON omits volatile savedAt timestamp');
  assert.equal(s1.includes('savedAt'), false);

  const h = new HistoryStack(10);
  h.reset({ json: s1, settled: true });
  assert.equal(h.push({ json: s2, settled: true }), false, 'identical JSON object snapshot is deduplicated');
  assert.equal(h.entries.length, 1);
});

test('Simultaneous Float64Array Verlet stays finite & stable on a dense 190-node clique and all-zero graph', () => {
  // Dense 190-node clique (all score = 1.0)
  const n = 190;
  const nodes = Array.from({ length: n }, (_, i) => ({ id: `n${i}`, label: `N${i}`, x: NaN, y: NaN, locked: false }));
  const denseEdges = [];
  const zeroEdges = [];
  for (let i = 0; i < n - 1; i++) {
    for (let j = i + 1; j < n; j++) {
      denseEdges.push({ i, j, score: 1.0 });
      zeroEdges.push({ i, j, score: 0.0 });
    }
  }

  const pDense = new VerletEngine();
  pDense.load(nodes, denseEdges);
  for (let s = 0; s < 320 && !pDense.isSleeping(); s++) pDense.step();
  assert.equal(pDense.isSleeping(), true, 'dense 190-node clique settles to sleep cleanly');
  for (let i = 0; i < n; i++) {
    assert.ok(Number.isFinite(pDense.x[i]) && Number.isFinite(pDense.y[i]), 'all dense clique positions stay finite');
    assert.ok(Math.abs(pDense.x[i]) < 5000 && Math.abs(pDense.y[i]) < 5000, 'dense clique stays bounded');
  }

  const pZero = new VerletEngine();
  pZero.load(nodes, zeroEdges);
  for (let s = 0; s < 320 && !pZero.isSleeping(); s++) pZero.step();
  assert.equal(pZero.isSleeping(), true, 'disconnected all-zero graph settles to sleep cleanly');
  for (let i = 0; i < n; i++) {
    assert.ok(Number.isFinite(pZero.x[i]) && Number.isFinite(pZero.y[i]), 'all disconnected positions stay finite');
  }
});

test('classifyWheelEvent distinguishes trackpad pinch, trackpad 2-finger pan, and mouse wheel zoom', () => {
  // Mac trackpad pinch (ctrlKey = true) -> zoom
  const pinch = classifyWheelEvent({ ctrlKey: true, deltaMode: 0, deltaX: 0, deltaY: -12 });
  assert.equal(pinch.mode, 'zoom');
  assert.ok(pinch.factor > 1);

  // Mac trackpad 2-finger pan (smooth pixel deltaX/deltaY) -> pan
  const pan = classifyWheelEvent({ ctrlKey: false, deltaMode: 0, deltaX: 8, deltaY: -14 });
  assert.deepEqual(pan, { mode: 'pan', dx: -8, dy: 14 });

  // Vertical trackpad scroll (small smooth pixel delta) -> pan
  const vPan = classifyWheelEvent({ ctrlKey: false, deltaMode: 0, deltaX: 0, deltaY: 12, wheelDeltaY: -36 });
  assert.deepEqual(vPan, { mode: 'pan', dx: -0, dy: -12 });

  // Discrete mouse wheel (line mode or wheelDeltaY multiple of 120) -> zoom
  const lineWheel = classifyWheelEvent({ ctrlKey: false, deltaMode: 1, deltaX: 0, deltaY: 3 });
  assert.equal(lineWheel.mode, 'zoom');
  assert.ok(lineWheel.factor < 1);

  const notchedWheel = classifyWheelEvent({ ctrlKey: false, deltaMode: 0, deltaX: 0, deltaY: -100, wheelDeltaY: 120 });
  assert.equal(notchedWheel.mode, 'zoom');
  assert.ok(notchedWheel.factor > 1);
});

test('computeEdgeHistogram, figure-framed SVG, live scrubber fast-path, and SpotlightBell mute work cleanly', async () => {
  // A-C (0.8), A-D (0.6), B-C (0.7), B-E (0.9)
  const csv = [
    'q,A,B,C,D,E',
    'A,1,0,0.8,0.6,0',
    'B,0,1,0.7,0,0.9',
    'C,0.8,0.7,1,0,0',
    'D,0.6,0,0,1,0',
    'E,0,0.9,0,0,1',
  ].join('\n');
  const doc = createDocumentFromMatrixText(csv, 'bridges.csv');
  doc.nodes[0].locked = true;
  doc.nodes[1].locked = true;

  const hist = computeEdgeHistogram(doc, 16);
  assert.equal(hist.totalActive, 4);
  assert.ok(hist.maxCount >= 1);

  // Live scrubber fast-path emits 'scrubber' without marking dirty; release emits 'view'
  const physics = new VerletEngine();
  const store = new WorkspaceStore(physics);
  store.loadDocument(doc, 'bridges.csv', { warmStart: true, isDirty: false });
  const seen = [];
  store.subscribe(ev => seen.push(ev.type));
  store.setEdgeRange(0.2, 0.9, { live: true });
  assert.deepEqual(seen, ['scrubber']);
  assert.equal(store.dirty, false);
  store.setEdgeRange(0.2, 0.9, { live: false, markDirty: true });
  assert.ok(seen.includes('view'));
  assert.equal(store.dirty, true);

  seen.length = 0;
  store.dirty = false;
  const model = store.model;
  store.setView({ minNodeSize: 20 });
  assert.deepEqual(seen, ['status', 'view']);
  assert.equal(store.dirty, true);
  assert.equal(store.model, model);
  store.setRuntime({ animating: true, animateIndex: 0 });
  store.setQuery('zzz-no-match');
  assert.equal(store.runtime.animating, false, 'Spotlight stops cleanly when filter hides all items');
  assert.equal(store.runtime.animateIndex, -1);
  store.setQuery('');

  // Figure-framed SVG ignores off-center viewport pan and matches drawer monospace font (400 normal / 600 pinned)
  doc.view.xpan = 9999;
  const framed = computeFigureFrame(doc, physics, 800, 600);
  assert.ok(Math.abs(framed.xpan) < 500, 'figure frame recenters ignoring stale viewport pan');
  const svg = buildSvgString(doc, physics, 800, 600, null, { frameTight: true });
  assert.ok(svg.includes('font-weight="600"'), 'pinned SVG labels render in bold 600 weight');
  assert.ok(svg.includes('font-weight="400"'), 'unpinned SVG labels render in 400 weight');
  assert.ok(svg.includes('SF Mono'), 'SVG labels match drawer monospace stack');
  assert.ok(!svg.includes('paint-order="stroke"'), 'SVG labels render cleanly without stroke halos');

  // SpotlightBell mute toggle
  const bell = new SpotlightBell();
  assert.equal(bell.muted, false);
  assert.equal(bell.toggleMuted(), true);
  assert.equal(bell.setMuted(false), false);

  // Encrypted / OLE2 Excel file produces clear user-facing error
  const fakeEncrypted = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  await assert.rejects(() => parseXlsxWorkbook(fakeEncrypted), /Password-protected/i);
});

test('mixed directional & non-directional edges, 4-col labeled edge lists, auto-0.5 label seeding, and zero-jolt Simple view', () => {
  // 1. A 4-col edge list parses one-way, asymmetric two-way (two labels -> one shared label), and symmetric pairs
  const doc = createDocumentFromMatrixText([
    'From,To,Score,Label',
    'Prototype,Usability Test,0.95,validates interaction flow',
    'Usability Test,Prototype,0.45,surfaces friction points',
    'Design System,Engineering,0.9,shared component spec',
    'Engineering,Design System,0.9,shared component spec',
    'Design System,Prototype,0.75,supplies UI tokens',
  ].join('\n'), 'studio.csv', 'average');
  assert.equal(doc.nodes.length, 4);
  assert.equal(doc.isAsymmetric, true);
  assert.equal(doc.hasDirectionalEdges, true);
  assert.equal(doc.hasEdgeLabels, true);

  const idxOf = name => doc.nodes.findIndex(n => n.label === name);
  const proto = idxOf('Prototype');
  const testIdx = idxOf('Usability Test');
  const ds = idxOf('Design System');
  const eng = idxOf('Engineering');

  // Asymmetric two-way with singular relationship label regardless of direction inspected
  assert.equal(getDirectedEdgeScore(doc, proto, testIdx), 0.95);
  assert.equal(getDirectedEdgeScore(doc, testIdx, proto), 0.45);
  assert.equal(getDirectedEdgeLabel(doc, proto, testIdx), 'validates interaction flow');
  assert.equal(getDirectedEdgeLabel(doc, testIdx, proto), 'validates interaction flow');
  assert.equal(resolveEdgeDisplayLabel(getEdgePair(doc, proto, testIdx)), 'validates interaction flow');
  assert.equal(isDirectionalEdge(getEdgePair(doc, proto, testIdx)), true);
  assert.equal(getDirectedEdgeScore(doc, ds, proto), 0.75);
  assert.equal(getDirectedEdgeScore(doc, proto, ds), 0, 'one-way link has no reverse score');

  // Symmetric (non-directional) pair inside the exact same document
  assert.equal(getDirectedEdgeScore(doc, ds, eng), 0.9);
  assert.equal(getDirectedEdgeScore(doc, eng, ds), 0.9);
  assert.equal(getDirectedEdgeLabel(doc, ds, eng), 'shared component spec');
  assert.equal(isDirectionalEdge(getEdgePair(doc, ds, eng)), false);

  // 2. Typing a label on an empty (0) direction auto-seeds 0.5 without altering reverse direction
  const blank = createBlankDocument('Mix', ['Alpha', 'Beta', 'Gamma']);
  setDirectedEdge(blank, 0, 1, { label: 'triggers downstream event' });
  assert.equal(getDirectedEdgeScore(blank, 0, 1), 0.5);
  assert.equal(getDirectedEdgeScore(blank, 1, 0), 0);
  assert.equal(getDirectedEdgeLabel(blank, 0, 1), 'triggers downstream event');
  assert.equal(getEdgeScore(blank, 0, 1), 0.25, 'averaged spring score stays consistent for zero-jolt Simple view');

  // Mirror makes it non-directional
  mirrorEdgePair(blank, 0, 1);
  assert.equal(getDirectedEdgeScore(blank, 1, 0), 0.5);
  assert.equal(getDirectedEdgeLabel(blank, 1, 0), 'triggers downstream event');
  assert.equal(isDirectionalEdge(getEdgePair(blank, 0, 1)), false);

  // 3. Serialization round-trip preserves directional scores & labels, and addNode/removeNode preserve them
  setDirectedEdge(blank, 1, 2, { score: 0.85, label: 'feeds into' });
  const added = addNode(blank, 'Delta');
  assert.equal(added, 3);
  assert.equal(getDirectedEdgeScore(blank, 1, 2), 0.85);
  assert.equal(getDirectedEdgeLabel(blank, 1, 2), 'feeds into');

  const roundTripped = deserializeDocument(serializeDocument(blank, { pretty: false }), 'mix.nodal');
  assert.equal(getDirectedEdgeScore(roundTripped, 1, 2), 0.85);
  assert.equal(getDirectedEdgeScore(roundTripped, 2, 1), 0);
  assert.equal(getDirectedEdgeLabel(roundTripped, 1, 2), 'feeds into');
  assert.equal(getDirectedEdgeLabel(roundTripped, 0, 1), 'triggers downstream event');

  // 4. Toggling showDirection (Simple View) is non-destructive and pure zero-jolt (keeps physics sleeping)
  const physics = new VerletEngine();
  const store = new WorkspaceStore(physics);
  store.loadDocument(roundTripped, 'mix.nodal', { warmStart: true, isDirty: false });
  while (!physics.isSleeping()) physics.step();
  const xBefore = Array.from(physics.x);
  const yBefore = Array.from(physics.y);

  const histDir = computeEdgeHistogram(store.doc, 16);
  store.setView({ showDirection: false });
  const histSimple = computeEdgeHistogram(store.doc, 16);
  assert.deepEqual(Array.from(histSimple.counts), Array.from(histDir.counts), 'histogram stays steady when toggling Direction under average width mode');
  assert.equal(physics.isSleeping(), true, 'toggling Simple View never wakes physics');
  assert.deepEqual(Array.from(physics.x), xBefore);
  assert.deepEqual(Array.from(physics.y), yBefore);
  assert.equal(getDirectedEdgeScore(store.doc, 1, 2), 0.85, 'underlying directed score preserved in Simple View');
  assert.equal(getDirectedEdgeScore(store.doc, 2, 1), 0);

  // 5. Truncation (end & middle) and rim-to-rim segment clipping
  assert.equal(truncateLabel('validates interaction flow', 16, 'end'), 'validates inter…');
  const midTrunc = truncateLabel('validates interaction flow', 16, 'middle');
  assert.ok(midTrunc.includes('…') && midTrunc.length <= 16 && midTrunc.endsWith('flow'));
  assert.equal(resolveEdgeDisplayLabel(getEdgePair(doc, proto, testIdx)), 'validates interaction flow');

  const seg = computeRimSegment(0, 0, 20, 100, 0, 30);
  assert.equal(seg.rimAx, 20);
  assert.equal(seg.rimBx, 70);
  assert.equal(seg.span, 50);
  assert.equal(seg.midX, 45);
  // Overlapping circles leave no visible span; the link collapses to the midpoint
  const overlap = computeRimSegment(0, 0, 20, 30, 0, 20);
  assert.equal(overlap.span, 0);
  assert.equal(overlap.midX, 15);
  assert.equal(computeRimSegment(5, 5, 10, 5, 5, 10).dist, 0, 'coincident centers');
});

test('composable filter registry filters pinned nodes and directed links across map, histogram, sidebar, and SVG', () => {
  assert.ok(GRAPH_FILTERS.some(f => f.id === 'pinnedNodes' && f.scope === 'node'));
  assert.ok(GRAPH_FILTERS.some(f => f.id === 'directedLinks' && f.scope === 'edge'));

  const doc = createBlankDocument('FilterTest', ['A', 'B', 'C']);
  // A-B is symmetric (non-directional), B->C is directional
  setEdgeScore(doc, 0, 1, 0.8);
  setDirectedEdge(doc, 1, 2, { score: 0.9, label: 'feeds' });

  const physics = new VerletEngine();
  const store = new WorkspaceStore(physics);
  store.loadDocument(doc, 'filters.nodal', { warmStart: true, isDirty: false });

  // Initially 2 active edges in histogram
  assert.equal(computeEdgeHistogram(store.doc, 16).totalActive, 2);
  assert.deepEqual(getActiveFilterIds(store.doc), []);

  // Enable Directed links filter: hides symmetric A-B, keeps directional B->C
  store.setFilter('directedLinks', true);
  assert.deepEqual(getActiveFilterIds(store.doc), ['directedLinks']);
  assert.equal(edgePassesFilters(store.doc, getEdgePair(store.doc, 0, 1)), false);
  assert.equal(edgePassesFilters(store.doc, getEdgePair(store.doc, 1, 2)), true);
  assert.equal(computeEdgeHistogram(store.doc, 16).totalActive, 1);

  const svgFiltered = buildSvgString(store.doc, physics, 600, 400, store.runtime.visibleMask);
  const svgLines = (svgFiltered.match(/<line /g) || []).length;
  assert.equal(svgLines, 1, 'SVG export honors directedLinks edge filter');

  // Pinned filter auto-stays false when 0 nodes are pinned
  store.setFilter('pinnedNodes', true);
  assert.equal(store.doc.view.filters.pinnedNodes, false);
  assert.equal(store.doc.view.pinnedOnly, false);

  // Pin B and C, then combine both filters simultaneously
  store.setItemPinned(1, true);
  store.setItemPinned(2, true);
  store.setFilter('pinnedNodes', true);
  assert.deepEqual(getActiveFilterIds(store.doc), ['pinnedNodes', 'directedLinks']);
  assert.equal(store.doc.view.pinnedOnly, true);
  assert.equal(store.model.visibleCount, 2);

  // Clear all filters restores full view cleanly
  store.clearFilters();
  assert.deepEqual(getActiveFilterIds(store.doc), []);
  assert.equal(store.doc.view.pinnedOnly, false);
  assert.equal(store.model.visibleCount, 3);
  assert.equal(computeEdgeHistogram(store.doc, 16).totalActive, 2);

  // Item labels and link labels toggle independently
  store.setView({ showLabels: false, showEdgeLabels: true });
  assert.equal(store.doc.view.showLabels, false);
  assert.equal(store.doc.view.showEdgeLabels, true);
  store.setView({ showLabels: true, showEdgeLabels: false });
  assert.equal(store.doc.view.showLabels, true);
  assert.equal(store.doc.view.showEdgeLabels, false);
});

test('selective pureCanvas view fast-path, direct link.edge pointers, deep-cloned undo filters, and visible-only pinned focus', () => {
  const doc = createBlankDocument('PerfTest', ['Alpha', 'Beta', 'Gamma', 'Delta']);
  setEdgeScore(doc, 0, 1, 0.8);
  setDirectedEdge(doc, 2, 3, { score: 0.9, label: 'drives' });

  // 1. node.links entries carry direct canonical edge references (zero proxy allocation)
  const alphaLink = doc.nodes[0].links.find(l => l.target === 1);
  assert.ok(alphaLink && alphaLink.edge === getEdgePair(doc, 0, 1));

  const physics = new VerletEngine();
  const store = new WorkspaceStore(physics);
  store.loadDocument(doc, 'perf.nodal', { warmStart: true, isDirty: false });

  // 2. Pure canvas toggles emit pureCanvas: true and keep store.model object identity intact
  const events = [];
  store.subscribe(ev => events.push(ev));
  const modelBefore = store.model;
  store.setView({ showNodes: false });
  assert.equal(store.model, modelBefore, 'pure canvas toggle skips buildInspectorModel rebuild');
  assert.equal(events.at(-1).type, 'view');
  assert.equal(events.at(-1).detail.pureCanvas, true);

  // Non-pure view toggle (showDirection / showColors / filters) takes full sync path (pureCanvas: false)
  store.setView({ showDirection: false });
  assert.notEqual(store.model, modelBefore, 'direction toggle recomputes derived inspector model');
  assert.equal(events.at(-1).detail.pureCanvas, false);

  // 3. Undo deep-clones doc.view.filters without sharing mutable object references
  store.setFilter('directedLinks', true);
  const filtersBeforeUndo = store.doc.view.filters;
  store.setEdgeScore(0, 2, 0.6);
  assert.equal(store.undo(), true);
  assert.notEqual(store.doc.view.filters, filtersBeforeUndo, 'undo clones filters object cleanly');
  assert.equal(store.doc.view.filters.directedLinks, true);

  // 4. Hidden pinned nodes do not keep unrelated neighbors unmuted in SVG focus mask
  store.setView({ showNodes: true });
  store.clearFilters();
  store.setItemPinned(0, true); // Alpha (linked to Beta)
  store.setItemPinned(2, true); // Gamma (linked to Delta)
  // Hide Alpha via mask (only Beta, Gamma, Delta visible); Beta should be muted (fill-opacity="0.400")
  const mask = new Uint8Array([0, 1, 1, 1]);
  const svg = buildSvgString(store.doc, physics, 600, 400, mask);
  const circles = svg.match(/<circle [^>]+>/g) || [];
  assert.equal(circles.length, 3);
  const mutedCircles = circles.filter(c => c.includes('fill-opacity="0.400"'));
  assert.equal(mutedCircles.length, 1, 'Beta is muted when its only pinned neighbor (Alpha) is hidden');

  // 5. Long drag (>1s) auto-pins node where released; stationary hold does not auto-pin
  store.unpinAll();
  assert.equal(store.model.showUnpinAll, false);
  assert.equal(store.pinAll(), true);
  assert.equal(store.model.pinned.length, store.doc.nodes.length);
  assert.equal(store.model.showUnpinAll, true);
  assert.equal(store.pinAll(), false, 'pinAll is a no-op when all items are already pinned');
  assert.equal(store.undo(), true);
  assert.equal(store.model.pinned.length, 0);
  store.beginNodeDrag(1);
  store.endNodeDrag(1, { moved: false, autoPin: true });
  assert.equal(store.doc.nodes[1].locked, false, 'stationary hold without drag does not auto-pin');

  store.beginNodeDrag(1);
  store.moveDraggedNode(1, 140, -60);
  store.endNodeDrag(1, { moved: true, autoPin: true });
  assert.equal(store.doc.nodes[1].locked, true, 'dragging >= 1s pins node on release');
  assert.equal(store.physics.x[1], 140);
  assert.equal(store.physics.y[1], -60);

  // 6. Drag off-window & UI-chrome boundary guardrails
  assert.equal(isPointerOutsideWindow(-5, 300, 1200, 800), true);
  assert.equal(isPointerOutsideWindow(0, 300, 1200, 800), true);
  assert.equal(isPointerOutsideWindow(1200, 300, 1200, 800), true);
  assert.equal(isPointerOutsideWindow(600, 805, 1200, 800), true);
  assert.equal(isPointerOutsideWindow(600, 400, 1200, 800), false);

  const insets = chromeInsets({ inspector: true });
  assert.equal(isPointerInOpenCanvas(500, 400, 1200, 800, insets), true);
  assert.equal(isPointerInOpenCanvas(100, 400, 1200, 800, insets), false, 'behind open sidebar');
  assert.equal(isPointerInOpenCanvas(500, 20, 1200, 800, insets), false, 'behind top bar');
  assert.equal(isPointerInOpenCanvas(500, 780, 1200, 800, insets), false, 'behind bottom bar');
});

test('VerletEngine.solveBalancedLayout and WorkspaceStore.resetLayout unpin, lower stress, expand live, and undo cleanly', async () => {
  // Eight items (above the 7-item threshold where reset tries extra candidate layouts) in a loop with cross links
  const doc = createDocumentFromMatrixText([
    'From,To,Score', 'A,B,0.9', 'B,C,0.8', 'C,D,0.7', 'D,E,0.9', 'E,F,0.6', 'F,G,0.8', 'G,H,0.7', 'H,A,0.8', 'A,E,0.5', 'C,G,0.4',
  ].join('\n'), 'loop.csv');
  const physics = new VerletEngine();
  const store = new WorkspaceStore(physics);
  store.loadDocument(doc, 'loop.csv', { warmStart: true, isDirty: false });
  while (!physics.isSleeping()) physics.step();

  // Scramble & pin multiple nodes far away from equilibrium
  store.setItemPinned(0, true);
  store.setItemPinned(3, true);
  store.beginNodeDrag(0);
  store.moveDraggedNode(0, 1400, -1100);
  store.endNodeDrag(0, { moved: true, autoPin: true });
  store.beginNodeDrag(3);
  store.moveDraggedNode(3, -1300, 950);
  store.endNodeDrag(3, { moved: true, autoPin: true });
  const scrambledStress = physics.computeStress();
  const pinnedXBefore = physics.x[0];
  assert.equal(store.doc.nodes[0].locked, true);
  assert.equal(store.doc.nodes[3].locked, true);

  // Reset layout: unpins all, solves lower-stress layout, seeds compact 14% core, wakes physics
  const solved = await store.resetLayout({ seedScale: 0.14, instant: false });
  assert.ok(solved && Number.isFinite(solved.stress));
  assert.ok(solved.stress < scrambledStress, 'solved layout has lower spring stress than scrambled layout');
  assert.equal(store.doc.nodes.some(n => n.locked), false, 'resetLayout unpins all nodes');
  assert.equal(physics.isSleeping(), false, 'live physics wakes to expand from collapsed core');

  // Compact seed matches solved layout angles at 14% scale
  assert.ok(Math.abs(physics.x[0] - solved.x[0] * 0.14) < 1e-6);
  assert.ok(Math.abs(physics.y[0] - solved.y[0] * 0.14) < 1e-6);

  // Settling live physics reaches balanced equilibrium cleanly
  let steps = 0;
  while (!physics.isSleeping() && steps < 600) {
    physics.step();
    steps++;
  }
  assert.equal(physics.isSleeping(), true);
  assert.ok(physics.computeStress() < scrambledStress);

  // Single Cmd+Z undo restores the pre-reset pinned layout identically
  assert.equal(store.undo(), true);
  assert.equal(store.doc.nodes[0].locked, true);
  assert.equal(store.doc.nodes[3].locked, true);
  assert.ok(Math.abs(physics.x[0] - pinnedXBefore) < 0.05);
});

test('inline EdgePopover backend: setEdgePair live preview/commit/orientation and CanvasRenderer.hitTestEdge', () => {
  const doc = createBlankDocument('EdgePop', ['Left', 'Right', 'Other']);
  setEdgeScore(doc, 0, 1, 0.8);
  setEdgeScore(doc, 1, 2, 0.4);

  const physics = new VerletEngine();
  const store = new WorkspaceStore(physics);
  store.loadDocument(doc, 'edgepop.nodal', { warmStart: false, isDirty: false });
  physics.setNodePosition(0, -120, 0);
  physics.setNodePosition(1, 120, 0);
  physics.setNodePosition(2, 120, 180);

  // 1. Live preview (commit: false) updates edge label & direction without marking dirty or polluting history
  assert.equal(store.dirty, false);
  assert.equal(store.history.canUndo(), false);
  store.setEdgePair(0, 1, { ab: 0.8, ba: 0, label: 'sends signal' }, { commit: false });
  assert.equal(store.dirty, false);
  assert.equal(store.history.canUndo(), false);
  assert.equal(getDirectedEdgeScore(store.displayDoc, 0, 1), 0.8);
  assert.equal(getDirectedEdgeScore(store.displayDoc, 1, 0), 0);
  assert.equal(getDirectedEdgeLabel(store.displayDoc, 0, 1), 'sends signal');

  // Reversed orientation (right -> left: i=1, j=0) maps ab to 1->0 and ba to 0->1 cleanly
  store.setEdgePair(1, 0, { ab: 0.75, ba: 0.15, label: 'flows back' }, { commit: true });
  assert.equal(store.dirty, true);
  assert.equal(store.history.canUndo(), true);
  assert.equal(getDirectedEdgeScore(store.doc, 1, 0), 0.75);
  assert.equal(getDirectedEdgeScore(store.doc, 0, 1), 0.15);
  assert.equal(getDirectedEdgeLabel(store.doc, 0, 1), 'flows back');

  // Single undo reverts cleanly back to initial symmetric 0.8
  assert.equal(store.undo(), true);
  assert.equal(getDirectedEdgeScore(store.doc, 0, 1), 0.8);
  assert.equal(getDirectedEdgeScore(store.doc, 1, 0), 0.8);
  assert.equal(getDirectedEdgeLabel(store.doc, 0, 1), '');

  // 2. hitTestEdge finds visible rim-to-rim edge in screen coordinates and respects showEdges & filters
  physics.setNodePosition(0, -120, 0);
  physics.setNodePosition(1, 120, 0);
  physics.setNodePosition(2, 120, 180);
  const mockCanvas = { getContext: () => ({}) };
  const renderer = new CanvasRenderer(mockCanvas);
  renderer.width = 800;
  renderer.height = 600;
  store.doc.view.zoom = 1;
  store.doc.view.xpan = 0;
  store.doc.view.ypan = 0;

  // Midpoint of Left (-120,0) -> Right (120,0) in screen coords is (400, 300)
  const hit = renderer.hitTestEdge(400, 303, store.doc, physics, store.runtime);
  assert.ok(hit && hit.i === 0 && hit.j === 1, 'hits visible edge near midpoint');
  assert.equal(renderer.hitTestEdge(400, 360, store.doc, physics, store.runtime), null, 'misses far from edge');

  // Hiding edges prevents hitting unfocused background edge, unless an endpoint is pinned
  store.setView({ showEdges: false });
  assert.equal(renderer.hitTestEdge(400, 300, store.doc, physics, store.runtime), null);
  store.setItemPinned(0, true);
  const hitPinned = renderer.hitTestEdge(400, 300, store.doc, physics, store.runtime);
  assert.ok(hitPinned && hitPinned.i === 0 && hitPinned.j === 1, 'still hits visible pinned edge when showEdges is off');

  // 3. Near-1.00 scrubber floats snap to exact 1.0 so 1.0/1.0 links never vanish when UI reads "1.00"
  store.setView({ showEdges: true });
  store.setEdgePair(0, 1, { ab: 1.0, ba: 1.0 }, { commit: true });
  store.setEdgeRange(0.002, 0.996, { live: false });
  assert.equal(store.doc.view.edgeLower, 0);
  assert.equal(store.doc.view.edgeUpper, 1);
  const hitMax = renderer.hitTestEdge(400, 300, store.doc, physics, store.runtime);
  assert.ok(hitMax && hitMax.i === 0 && hitMax.j === 1, '1.0/1.0 link remains visible & hittable at snapped 1.00 upper bound');

  // 4. Pinned node A + hovered node B blends the A-B link color identically to both nodes pinned
  store.unpinAll();
  store.setItemColor(0, '#F08484');
  store.setItemColor(1, '#79B1E4');
  store.setItemPinned(0, true);
  store.setItemPinned(1, false);
  const captureEdgeStroke = (rt, opts = {}) => {
    let captured = null;
    const ctx = {
      save() {}, restore() {}, setTransform() {}, clearRect() {}, translate() {}, scale() {},
      beginPath() {}, moveTo() {}, lineTo() {}, arc() {}, fill() {}, fillText() {}, strokeText() {}, rotate() {},
      createLinearGradient() { return { addColorStop() {} }; },
      stroke() { if (this.lineWidth > 10) captured = this.strokeStyle; },
      measureText(s) { return { width: s.length * 6 }; },
    };
    const r = new CanvasRenderer({ getContext: () => ctx });
    r.width = 800;
    r.height = 600;
    r.draw(store.doc, physics, rt, opts);
    return captured;
  };
  const pinnedOnlyColor = captureEdgeStroke({ ...store.runtime, hoveredIndex: -1 }, { hoverNodeIdx: -1, hoverMix: 0 });
  const pinnedPlusHoverColor = captureEdgeStroke({ ...store.runtime, hoveredIndex: 1 }, { hoverNodeIdx: 1, hoverMix: 1 });
  store.setItemPinned(1, true);
  const bothPinnedColor = captureEdgeStroke({ ...store.runtime, hoveredIndex: -1 }, { hoverNodeIdx: -1, hoverMix: 0 });
  assert.notEqual(pinnedOnlyColor, bothPinnedColor, 'two pinned nodes blend colors rather than showing one node color');
  assert.equal(pinnedPlusHoverColor, bothPinnedColor, 'hovering node B while node A is pinned matches both-pinned blended link color');

  // 5. Non-pinned background links reduce alpha proportionally (nodeMutedAlpha / nodeAlpha) when another node is pinned
  store.unpinAll();
  const captureBgLinkAlpha = () => {
    let alpha = null;
    const ctx = {
      save() {}, restore() {}, setTransform() {}, clearRect() {}, translate() {}, scale() {},
      beginPath() {}, moveTo() {}, lineTo() {}, arc() {}, fill() {}, fillText() {}, strokeText() {}, rotate() {},
      createLinearGradient() { return { addColorStop() {} }; },
      stroke() {
        // Edge 1-2 has score 0.4 -> lineWidth ~ 5.75
        if (this.lineWidth > 3 && this.lineWidth < 9 && typeof this.strokeStyle === 'string') {
          const m = /rgba\([^,]+,[^,]+,[^,]+,([0-9.]+)\)/.exec(this.strokeStyle);
          if (m) alpha = Number(m[1]);
        }
      },
      measureText(s) { return { width: s.length * 6 }; },
    };
    const r = new CanvasRenderer({ getContext: () => ctx });
    r.width = 800;
    r.height = 600;
    r.draw(store.doc, physics, store.runtime);
    return alpha;
  };
  const restingBgAlpha = captureBgLinkAlpha();
  store.setItemPinned(0, true); // Pin node 0; edge 1-2 is not linked to node 0
  const dimmedBgAlpha = captureBgLinkAlpha();
  assert.ok(restingBgAlpha > 0.35 && dimmedBgAlpha < restingBgAlpha * 0.5, 'unlinked background edges dim proportionally when another node is pinned');

  // 6. Hovering node 1 while node 0 is pinned illuminates node 2 (linked to node 1) alongside its link
  const captureNodeAlphas = (rt, opts = {}) => {
    const alphas = [];
    const ctx = {
      save() {}, restore() {}, setTransform() {}, clearRect() {}, translate() {}, scale() {},
      beginPath() {}, moveTo() {}, lineTo() {}, arc() {}, stroke() {}, fillText() {}, strokeText() {}, rotate() {},
      createLinearGradient() { return { addColorStop() {} }; },
      fill() {
        const m = /rgba\([^,]+,[^,]+,[^,]+,([0-9.]+)\)/.exec(this.fillStyle || '');
        if (m) alphas.push(Number(m[1]));
      },
      measureText(s) { return { width: s.length * 6 }; },
    };
    const r = new CanvasRenderer({ getContext: () => ctx });
    r.width = 800;
    r.height = 600;
    r.draw(store.doc, physics, rt, opts);
    return alphas;
  };
  const noHoverAlphas = captureNodeAlphas({ ...store.runtime, hoveredIndex: -1 }, { hoverNodeIdx: -1, hoverMix: 0 });
  assert.ok(noHoverAlphas.some(a => a < 0.5), 'node 2 is muted when only node 0 is pinned');
  const hoverNode1Alphas = captureNodeAlphas({ ...store.runtime, hoveredIndex: 1 }, { hoverNodeIdx: 1, hoverMix: 1 });
  assert.ok(hoverNode1Alphas.every(a => a >= 0.89), 'hovering node 1 illuminates its linked neighbor node 2 to full alpha');

  // 7. Unified hasCommittedFocus treats map EdgePopover & table cell-pair selection identically to pinning
  store.unpinAll();
  assert.equal(hasCommittedFocus(store.doc, store.runtime, false), false);
  assert.equal(hasCommittedFocus(store.doc, { ...store.runtime, editorFocusIndex: 0, editorPairIndex: 1 }, false), true, 'table pair focus commits dim');
  assert.equal(hasCommittedFocus(store.doc, { ...store.runtime, popoverEdge: { i: 0, j: 1 } }, false), true, 'map EdgePopover commits dim');
  const tablePairAlphas = captureNodeAlphas({ ...store.runtime, editorFocusIndex: 0, editorPairIndex: 1 }, { hoverNodeIdx: -1, hoverMix: 0 });
  const edgePopAlphas = captureNodeAlphas({ ...store.runtime, popoverEdge: { i: 0, j: 1 } }, { hoverNodeIdx: -1, hoverMix: 0 });
  assert.deepEqual(tablePairAlphas, edgePopAlphas, 'table pair selection and map EdgePopover produce identical dimming');
  assert.ok(tablePairAlphas.some(a => a < 0.5), 'unrelated node 2 dims uniformly on pair focus');

  // 8. Dampened label zoom curve grows smoothly on zoom-in, stays readable on zoom-out, and respects floor/ceiling
  const zOut = computeLabelFontPx(0.25, 'node');
  const zMid = computeLabelFontPx(1.0, 'node');
  const zIn = computeLabelFontPx(2.0, 'node');
  const zMax = computeLabelFontPx(MAX_ZOOM, 'node');
  assert.ok(zOut >= LABEL_ZOOM_CONFIG.nodeMinPx && zOut < zMid, 'zoom-out gently tapers while honoring minPx floor');
  assert.equal(zMid, LABEL_ZOOM_CONFIG.nodeBasePx, 'zoom=1.0 hits exact nodeBasePx');
  assert.ok(zIn > zMid && zIn < zMax, 'zoom-in grows label size smoothly');
  assert.equal(zMax, LABEL_ZOOM_CONFIG.nodeMaxPx, 'extreme zoom-in clamps cleanly to maxPx ceiling');
  assert.ok(computeLabelFontPx(2.0, 'link') > computeLabelFontPx(1.0, 'link'));

  // 9. Oriented bounding box (OBB) SAT collision avoids phantom AABB corner collisions on diagonal labels
  const d45 = Math.SQRT1_2;
  // Two parallel 45° labels (100px x 14px) separated perpendicularly by 24px:
  // their AABBs overlap heavily, but their actual rotated strips have 10px of clear whitespace
  assert.equal(
    obbIntersects(0, 0, d45, d45, 50, 7, -24 * d45, 24 * d45, d45, d45, 50, 7),
    false,
    'parallel diagonal labels with clear whitespace do not falsely collide'
  );
  // Same parallel 45° labels moved closer (10px perpendicular separation < 14px combined height) DO collide
  assert.equal(
    obbIntersects(0, 0, d45, d45, 50, 7, -10 * d45, 10 * d45, d45, d45, 50, 7),
    true,
    'overlapping parallel diagonal labels collide'
  );
  // Crossing +45° and -45° labels at the same center collide
  assert.equal(
    obbIntersects(0, 0, d45, d45, 50, 7, 0, 0, d45, -d45, 50, 7),
    true,
    'crossing diagonal labels at shared midpoint collide'
  );
  // Horizontal node label sitting cleanly inside the empty upper-left AABB corner of a 45° diagonal link label
  assert.equal(
    obbIntersects(0, 0, d45, d45, 50, 7, -25, 25, 1, 0, 15, 7),
    false,
    'horizontal node label in empty diagonal corner does not drop the link label'
  );
});

test('only a successful project open or save binds a writable file', async t => {
  const writes = [];
  const project = name => serializeDocument(createBlankDocument(name));
  const file = (name, content = project(name)) => ({ name, text: async () => content });
  const handle = f => ({
    name: f.name,
    getFile: async () => f,
    createWritable: async () => ({
      write: async json => writes.push([f.name, JSON.parse(json).meta?.title]),
      close: async () => {},
    }),
  });
  let picked = handle(file('A.nodal'));
  globalThis.window = {
    isSecureContext: true,
    showOpenFilePicker: async () => [picked],
    showSaveFilePicker: async () => handle(file('Save As.nodal')),
  };
  t.after(() => { delete globalThis.window; });
  const store = new WorkspaceStore(new VerletEngine());
  const session = new SessionController(store, { openConfirm: async () => 'ok' });
  await session.handleOpenFile();
  picked = handle(file('invalid.nodal', '{'));
  await session.handleOpenFile();
  await session.handleSave();
  await session.handleDroppedFile(file('B.nodal'));
  await session.handleSave();
  assert.deepEqual(writes, [['A.nodal', 'A.nodal'], ['Save As.nodal', 'B.nodal']]);

  const pending = Promise.withResolvers();
  const writing = Promise.withResolvers();
  picked = handle(file('C.nodal'));
  picked.createWritable = async () => ({ write: () => writing.resolve(), close: () => pending.promise });
  await session.handleOpenFile();
  store.renameItem(0, 'First edit');
  const replace = session.confirmUnsavedChanges();
  await writing.promise;
  store.renameItem(0, 'Later edit');
  pending.resolve();
  assert.equal(await replace, false);
  assert.equal(store.dirty, true);
});

test('preview is visible but excluded from snapshots, recovery and settled undo', () => {
  const store = new WorkspaceStore(new VerletEngine());
  store.loadDocument(createBlankDocument(), 'A.nodal');
  store.setEdgePair(0, 1, { ab: 0.8, label: 'draft' }, { commit: false });
  assert.equal(getDirectedEdgeLabel(store.displayDoc, 0, 1), 'draft');
  assert.deepEqual(JSON.parse(store.captureSaveSnapshot().json).edges.rows, []);
  while (!store.physics.isSleeping()) store.physics.step();
  store.onPhysicsSettled();
  store.cancelPreview();
  store.renameItem(0, 'draft', { commit: false });
  assert.equal(JSON.parse(store.serializeCurrent()).nodes.rows[0][1], 'Item 1');
  store.cancelPreview();
  store.setItemPinned(0, true);
  store.undo();
  assert.equal(getDirectedEdgeLabel(store.doc, 0, 1), '');
  assert.equal(store.doc.nodes[0].label, 'Item 1');
});

test('leaving a rounded cell or editing its label in Simple view preserves direction', t => {
  const events = () => ({ addEventListener(key, fn) { this[key] = fn; }, contains: () => false });
  globalThis.window = events();
  t.after(() => { delete globalThis.window; });
  const store = new WorkspaceStore(new VerletEngine());
  store.loadDocument(createBlankDocument(), 'test.nodal');
  store.setEdgePair(0, 1, { ab: 0.8, ba: 0.201 });
  store.setView({ showDirection: false });
  const els = { tableWrap: events(), search: events(), formulaBar: events(), formulaLabel: events() };
  const editor = new ScoreEditor(store, els, new Map());
  editor.selected = { r: 0, c: 1 };
  const input = { value: '0.501', dataset: { r: '0', c: '1' } };
  els.tableWrap.focusout({ target: { closest: () => input } });
  assert.equal(getDirectedEdgeScore(store.doc, 1, 0), 0.201);
  els.formulaLabel.value = 'receives';
  els.formulaLabel.input();
  assert.equal(getDirectedEdgeLabel(store.doc, 0, 1), 'receives');
  assert.equal(getDirectedEdgeScore(store.doc, 0, 1), 0.8);
  assert.equal(getDirectedEdgeScore(store.doc, 1, 0), 0.201);
});

test('Excel preserves both scores and project snapshots preserve labels on inactive links', async () => {
  const doc = createBlankDocument();
  setDirectedEdge(doc, 0, 1, { score: 0.8 });
  setDirectedEdge(doc, 1, 0, { score: 0.2 });
  const workbook = await parseXlsxWorkbook(await buildXlsxWorkbookBytes(doc));
  const imported = createDocumentFromMatrixGrid(workbook.sheets[0].rows);
  assert.equal(getDirectedEdgeScore(imported, 0, 1), 0.8);
  assert.equal(getDirectedEdgeScore(imported, 1, 0), 0.2);
  setDirectedEdge(doc, 0, 2, { score: 0, label: 'inactive' });
  const copy = deserializeDocument(serializeDocument(doc));
  assert.equal(getDirectedEdgeLabel(copy, 0, 2), 'inactive');
  assert.equal(copy.activeEdges.length, 1);
});

test('rectangular matrices do not silently lose rows or columns', () => {
  assert.throws(() => parseMatrixText('q,X,Y,Z,W\nA,0,1,1,0\nB,1,0,0,1'), /square/);
  assert.throws(() => parseMatrixText('q,X,Y\nA,0,1\nB,1,0\nC,0,1'), /square/);
});

test('label edits reuse metrics and leave springs and filters alone', () => {
  const store = new WorkspaceStore(new VerletEngine());
  const doc = createDocumentFromMatrixText(matrixCsv(['A', 'B', 'C'], (i, j) => (i + j === 1 ? 0.8 : 0.3)));
  store.loadDocument(deserializeDocument(serializeDocument(doc)), 'example.nodal', { warmStart: false });
  const edge = store.doc.activeEdges[0];
  const { i, j } = edge;
  const { activeEdges, drawOrder } = store.doc;
  const model = store.model;
  store.setEdgePair(i, j, { label: 'preview' }, { commit: false });
  assert.ok(store.displayDoc.activeEdges.some(e => e.label === 'preview'));
  store.cancelPreview();
  store.setRelationshipLabel(i, j, 'committed');
  assert.equal(edge.label, 'committed');
  assert.equal(store.doc.activeEdges, activeEdges);
  assert.equal(store.doc.drawOrder, drawOrder);
  assert.equal(store.model, model);
  assert.ok(store.physics.isSleeping());
  const version = store.editVersion;
  store.setRelationshipLabel(i, j, 'committed');
  assert.equal(store.editVersion, version);
});

test('Fit and figure exports frame every item of a settled large graph', () => {
  const doc = createDocumentFromMatrixText(largeGraphCsv(), 'large.csv');
  const physics = new VerletEngine();
  const store = new WorkspaceStore(physics);
  store.loadDocument(doc, 'large.csv');
  for (let s = 0; s < 2000 && !physics.isSleeping(); s++) physics.step();
  assert.equal(physics.isSleeping(), true, 'large graph settles before framing');
  const viewport = { width: 1440, height: 900, insets: chromeInsets({ inspector: true }) };
  const fitted = computeFitView(doc, physics, viewport);
  const figure = computeFigureFrame(doc, physics, 1440, 900);
  // Every item lands inside the usable area, and the view is not needlessly zoomed out:
  // the graph spans at least 75% of the usable width or height (whichever limits the fit).
  const usable = { left: INSPECTOR, top: TOP_BAR, right: 1440, bottom: 900 - BOTTOM_BAR };
  for (const [camera, area] of [[fitted, usable], [figure, { left: 0, top: 0, right: 1440, bottom: 900 }]]) {
    const xs = [], ys = [];
    for (let i = 0; i < physics.n; i++) {
      xs.push(720 + camera.xpan + physics.x[i] * camera.zoom);
      ys.push(450 + camera.ypan + physics.y[i] * camera.zoom);
    }
    assert.ok(Math.min(...xs) >= area.left && Math.max(...xs) <= area.right, 'every item inside the usable width');
    assert.ok(Math.min(...ys) >= area.top && Math.max(...ys) <= area.bottom, 'every item inside the usable height');
    const fill = Math.max((Math.max(...xs) - Math.min(...xs)) / (area.right - area.left), (Math.max(...ys) - Math.min(...ys)) / (area.bottom - area.top));
    assert.ok(fill >= 0.75, `graph fills ${(fill * 100).toFixed(0)}% of its limiting dimension`);
  }
  store.setCamera(fitted);
  const copy = deserializeDocument(store.serializeCurrent());
  assert.equal(copy.view.zoom, fitted.zoom);
  assert.equal(copy.activeEdges[0].ab, doc.activeEdges[0].ab);
});

test('a stale layout solve cannot clear pins or overwrite an edit', async () => {
  const store = new WorkspaceStore(new VerletEngine());
  store.loadDocument(createBlankDocument(), 'reset.nodal');
  store.setItemPinned(0, true);
  const reset = store.resetLayout();
  store.renameItem(0, 'changed');
  assert.equal(await reset, null);
  assert.equal(store.doc.nodes[0].locked, true);
  assert.equal(store.doc.nodes[0].label, 'changed');
  store.undo();
  assert.equal(store.doc.nodes[0].label, 'Item 1');
});

test('crossing link labels: the one that would overprint is skipped, and both show once apart', () => {
  const doc = createBlankDocument('', ['A', 'B', 'C', 'D']);
  for (const [a, b, label] of [[0, 1, 'crossing one'], [2, 3, 'crossing two']]) {
    setDirectedEdge(doc, a, b, { score: 0.8, label });
    setDirectedEdge(doc, b, a, { score: 0.8, label });
  }
  const crossed = buildSvgString(doc, { n: 4, x: [-150, 150, -150, 150], y: [-150, 150, 150, -150] }, 640, 480);
  assert.equal(['crossing one', 'crossing two'].filter(l => crossed.includes(l)).length, 1);
  const apart = buildSvgString(doc, { n: 4, x: [-150, 150, -150, 150], y: [-150, -150, 150, 150] }, 640, 480);
  assert.ok(apart.includes('crossing one') && apart.includes('crossing two'));
});

test('LabelBoxes.freeWidthRight measures room before the next label on the same row', () => {
  const boxes = new LabelBoxes(1); // capacity 1 also exercises growth
  boxes.push(130, 0, 1, 0, 20, 6, 7);   // spans x 110..150 on row 0, owned by label 7
  boxes.push(300, 40, 1, 0, 20, 6, 8);  // a different row
  assert.equal(boxes.count, 2);
  assert.equal(boxes.freeWidthRight(0, 0, 6), 110, 'room up to the next box on the row');
  assert.equal(boxes.freeWidthRight(120, 0, 6), 0, 'a box covering the start leaves no room');
  assert.equal(boxes.freeWidthRight(160, 0, 6), Infinity, 'boxes to the left do not block');
  assert.equal(boxes.freeWidthRight(0, 0, 6, 7), Infinity, "a label ignores its own boxes");
  assert.equal(boxes.freeWidthRight(0, 20, 6), Infinity, 'boxes on other rows do not block');
  boxes.reset();
  assert.equal(boxes.count, 0);
});

test('node label layout: labels yield to the next stub, stubs collide only in large graphs, priority stays full', () => {
  const charW = 6;
  const halfH = 6;
  const run = (items, allowHide) => {
    const n = items.length;
    const slots = {
      count: n,
      left: Float32Array.from(items.map(it => it.left)),
      cy: new Float32Array(n),
      fullChars: Int32Array.from(items.map(it => it.text.length)),
      priority: Uint8Array.from(items.map(it => (it.priority ? 1 : 0))),
    };
    const out = new Int32Array(n);
    layoutNodeLabels(new LabelBoxes(), slots, out, { charW, halfH, allowHide });
    return Array.from(out);
  };
  const hub = { left: 0, text: 'Raiders of the Lost Ark' }; // placed first (more important)
  const neighbor = { left: 60, text: 'Blade Runner' };

  // The hub stops before its neighbor's reserved stub instead of covering it: room 62px -> 9 chars
  const roomChars = Math.floor((neighbor.left - hub.left - 6) / charW);
  assert.deepEqual(run([hub, neighbor], true), [roomChars, neighbor.text.length]);
  assert.ok(roomChars >= LABEL_MIN_CHARS && roomChars < hub.text.length);

  // With nothing in the way, every label shows in full; short labels are never cut
  assert.deepEqual(run([hub, { left: 0, text: 'Oats' }].map((it, k) => ({ ...it, left: k * 400 })), true), [hub.text.length, 4]);

  // Two stubs that collide. Large graphs hide the later label, so the hub has room again and shows in full.
  // Small graphs never hide: with no room for even a stub, both draw in full (overlapping, as before).
  const crowded = { left: 10, text: 'Blade Runner' };
  assert.deepEqual(run([hub, crowded], true), [hub.text.length, 0]);
  assert.deepEqual(run([hub, crowded], false), [hub.text.length, crowded.text.length]);

  // A pinned/hovered/focused label keeps its full text and reserves all of it
  assert.deepEqual(run([{ ...hub, priority: true }, neighbor], true), [hub.text.length, 0]);
  assert.equal(nodeLabelBoxWidth(2, charW), 30, 'tiny labels keep a 24px minimum box plus padding');
});

test('pinning fades unconnected node labels and their halos by the same ratio as their dots, in both modes', () => {
  const doc = createBlankDocument('', ['Pinned', 'Linked', 'Elsewhere']);
  setEdgeScore(doc, 0, 1, 0.9); // Elsewhere has no link to Pinned
  const physics = new VerletEngine();
  const store = new WorkspaceStore(physics);
  store.loadDocument(doc, 'fade.nodal', { warmStart: false });
  [[-200, 0], [0, 0], [200, 150]].forEach(([x, y], i) => physics.setNodePosition(i, x, y));

  const NAMES = ['Pinned', 'Linked', 'Elsewhere'];
  let halos = {};
  let ops = [];
  const labelStyle = (runtime, opts) => {
    const styles = {};
    halos = {};
    ops = [];
    const ctx = {
      save() {}, restore() {}, setTransform() {}, clearRect() {}, translate() {}, scale() {}, rotate() {},
      beginPath() {}, moveTo() {}, lineTo() {}, arc() {}, fill() {}, stroke() {}, quadraticCurveTo() {}, closePath() {},
      strokeText(text) { if (NAMES.includes(text)) { halos[text] = this.strokeStyle; ops.push('halo'); } },
      fillText(text) { if (NAMES.includes(text)) { styles[text] = this.fillStyle; ops.push('text'); } },
      createLinearGradient() { return { addColorStop() {} }; },
      measureText(text) { return { width: text.length * 6 }; },
    };
    const renderer = new CanvasRenderer({ getContext: () => ctx });
    renderer.width = 800;
    renderer.height = 600;
    renderer.draw(store.doc, physics, runtime, opts);
    return styles;
  };

  for (const isTwilight of [false, true]) {
    const mode = isTwilight ? 'twilight' : 'light';
    const theme = getThemeVisuals(isTwilight);
    const haloAt = strength => `rgba(${theme.labelHaloRgb},${(theme.nodeLabelHaloAlpha * strength).toFixed(3)})`;
    store.doc.view.twilight = isTwilight;
    store.setItemPinned(0, false);

    // Nothing pinned: every label is the solid theme color over a full-strength halo
    let styles = labelStyle(store.runtime);
    assert.deepEqual([styles.Pinned, styles.Linked, styles.Elsewhere], [theme.labelFill, theme.labelFill, theme.labelFill], mode);
    assert.deepEqual([halos.Pinned, halos.Linked, halos.Elsewhere], [haloAt(1), haloAt(1), haloAt(1)], `${mode} halos`);

    // Pinned and its neighbor stay solid; the unconnected label and its halo fade to nodeMutedAlpha / nodeAlpha
    store.setItemPinned(0, true);
    styles = labelStyle({ ...store.runtime, hoveredIndex: -1 }, { hoverNodeIdx: -1, hoverMix: 0 });
    const ratio = Math.round((theme.nodeMutedAlpha / theme.nodeAlpha) * 1000) / 1000;
    assert.deepEqual([styles.Pinned, styles.Linked, styles.Elsewhere], [theme.labelFill, theme.labelFill, `rgba(${theme.labelRgb},${ratio})`], mode);
    assert.deepEqual([halos.Pinned, halos.Linked, halos.Elsewhere], [haloAt(1), haloAt(1), haloAt(ratio)], `${mode} halos fade with text`);
    assert.deepEqual(ops, ['halo', 'halo', 'halo', 'text', 'text', 'text'], `${mode}: no halo covers a neighboring label`);

    // Hovering the unconnected item brings its label and halo back to full strength
    styles = labelStyle({ ...store.runtime, hoveredIndex: 2 }, { hoverNodeIdx: 2, hoverMix: 1 });
    assert.equal(styles.Elsewhere, theme.labelFill, mode);
    assert.equal(halos.Elsewhere, haloAt(1), mode);
  }
  store.doc.view.twilight = false;
});

test('themes: light and twilight define the same settings, and every label clears a 4.5:1 contrast floor', () => {
  const light = getThemeVisuals(false);
  const twilight = getThemeVisuals(true);
  assert.deepEqual(Object.keys(twilight).sort(), Object.keys(light).sort(), 'neither mode is missing a setting');
  for (const theme of [light, twilight]) {
    assert.ok(theme.nodeLabelHaloAlpha > 0 && theme.nodeLabelHaloAlpha <= 1);
    assert.ok(theme.linkLabelHaloAlpha > 0 && theme.linkLabelHaloAlpha <= 1);
    assert.match(theme.labelHaloRgb, /^\d{1,3},\d{1,3},\d{1,3}$/);
    // Each color kept as both hex and r,g,b must name the same color
    for (const [hexKey, rgbKey] of [['labelFill', 'labelRgb'], ['defaultBorderHex', 'defaultBorderRgb'], ['selectedBorderHex', 'selectedBorderRgb']]) {
      const { r, g, b } = hexToRgb(theme[hexKey]);
      assert.equal(theme[rgbKey], `${r},${g},${b}`, `${rgbKey} matches ${hexKey}`);
    }
  }
  assert.ok(LABEL_HALO_WIDTH_PX > 0 && LABEL_HALO_WIDTH_PX <= 6, 'halo stays a thin outline');

  // WCAG contrast on composited colors, from the app's real palette and theme settings
  const rgb = v => (v.includes(',') ? v.split(',').map(Number) : Object.values(hexToRgb(v)));
  const over = (fg, alpha, bg) => fg.map((c, i) => c * alpha + bg[i] * (1 - alpha));
  const luminance = c => {
    const [r, g, b] = c.map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a, b) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const FLOOR = 4.5;
  // Every automatic color (the ramp sampled finely, not just its stops), every swatch, and the mode's colors-off gray
  const rampHexes = Array.from({ length: 41 }, (_, k) => sampleColorRamp(NODE_COLOR_RAMP, k / 40));
  const dotHexes = theme => [...rampHexes, ...NODE_COLOR_SWATCHES, theme === light ? PALETTE.neutralNode : PALETTE.neutralNodeTwilight];
  const canvases = theme => (theme === light ? [PALETTE.lightBg] : PALETTE.twilightStops.map(([, hex]) => hex)).map(rgb);
  // Worst contrast of label text over its halo, laid over each canvas color and (for node labels) each dot color
  const worst = (theme, textAlpha, haloAlpha, onDots) => {
    let min = Infinity;
    for (const canvas of canvases(theme)) {
      const grounds = [canvas, ...(onDots ? dotHexes(theme).map(hex => over(rgb(hex), theme.nodeAlpha, canvas)) : [])];
      for (const ground of grounds) {
        const under = over(rgb(theme.labelHaloRgb), haloAlpha, ground);
        min = Math.min(min, contrast(over(rgb(theme.labelRgb), textAlpha, under), under));
      }
    }
    return min;
  };
  for (const theme of [light, twilight]) {
    const mode = theme === light ? 'light' : 'twilight';
    const link = worst(theme, LINK_LABEL_ALPHA_REST, theme.linkLabelHaloAlpha, false);
    assert.ok(link >= FLOOR, `${mode} link labels ${link.toFixed(1)}:1`);
    const node = worst(theme, 1, theme.nodeLabelHaloAlpha, true);
    assert.ok(node >= FLOOR, `${mode} node labels over the canvas and their dots ${node.toFixed(1)}:1`);
  }
});

const readSrc = file => fs.readFileSync(path.join(APP_ROOT, 'src', file), 'utf8');

test('every element the app looks up by id exists in template.html', () => {
  const html = readSrc('template.html');
  const files = fs.readdirSync(path.join(APP_ROOT, 'src')).filter(f => f.endsWith('.js') && !f.startsWith('dev-'));
  let count = 0;
  const siteHtml = fs.readFileSync(path.join(APP_ROOT, 'site', 'index.html'), 'utf8');
  for (const file of files) {
    // The landing demo lives on the site page, not in the app
    const [page, pageName] = file === 'site-demo.js' ? [siteHtml, 'site/index.html'] : [html, 'template.html'];
    for (const [, id] of readSrc(file).matchAll(/getElementById\('([^']+)'\)/g)) {
      assert.ok(page.includes(`id="${id}"`), `${file} looks up #${id}, which ${pageName} lacks`);
      count++;
    }
  }
  assert.ok(count > 100, 'the scan found the app\'s lookups');
});

test('interface wording: network, graph, file and items (never map, study or node)', () => {
  const html = readSrc('template.html').replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|svg)[\s\S]*?<\/\1>/g, '');
  const visible = [
    ...[...html.matchAll(/>([^<>]+)</g)].map(m => m[1]),
    ...[...html.matchAll(/\s(?:title|aria-label|placeholder)="([^"]*)"/g)].map(m => m[1]),
  ].join('\n');
  for (const word of ['map', 'maps', 'study', 'studies', 'node', 'nodes']) {
    assert.doesNotMatch(visible, new RegExp(`\\b${word}\\b`, 'i'), `"${word}" appears in the interface`);
  }
  // The top bar's empty-state text is written in both template.html and chrome.js; they must agree
  const emptyState = /id="info-text"[^>]*>([^<]+)</.exec(html)[1];
  assert.ok(readSrc('chrome.js').includes(`'${emptyState}'`), 'chrome.js uses the same empty-state text');
});

test('Welcome card repeats the About sentences (all but "Start from scratch…"), shows the version, and links to the site', () => {
  const html = readSrc('template.html');
  const block = id => {
    const start = html.indexOf(`id="${id}"`);
    assert.ok(start > 0, `#${id} found`);
    return html.slice(start, html.indexOf('\n  </div>', start));
  };
  // Paragraph text with tags dropped, so a <br> line break doesn't change the sentence
  const texts = part => [...part.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)]
    .map(m => m[1].replace(/<br\s*\/?>/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());
  const aboutTexts = texts(block('about-overlay'));
  assert.ok(aboutTexts.length >= 4, 'About sentences found');
  const welcome = block('welcome-overlay');
  const aboutOnly = ['Start from scratch or drop in a spreadsheet of your own.'];
  assert.ok(aboutOnly.every(t => aboutTexts.includes(t)), 'the About-only sentence is still on About');
  for (const text of aboutTexts) {
    // Welcome may join About lines into one paragraph ("Runs locally… Files stay…" share a line)
    assert.equal(texts(welcome).some(p => p.includes(text)), !aboutOnly.includes(text), `Welcome ${aboutOnly.includes(text) ? 'leaves out' : 'repeats'} "${text}"`);
  }
  // Everything on the card but the title is 11px: one rule, no other sizes in the Welcome-only rules
  const css = readSrc('styles.css');
  assert.match(css, /\.welcome-overlay \.welcome-card :is\(p, span, \.btn, \.btn-link\) \{\s*font-size: 11px;/);
  for (const sel of ['.welcome-drop', '.welcome-links-label', '.welcome-site']) {
    const at = css.indexOf(`${sel} {`);
    assert.ok(at > 0, `${sel} rule found`);
    assert.doesNotMatch(css.slice(at, css.indexOf('}', at)), /font-size/, `${sel} takes the card's 11px`);
  }
  // Version and site address each come from APP_CONFIG, set once in chrome.js
  const chromeSrc = readSrc('chrome.js');
  assert.match(welcome, /id="welcome-version"/);
  assert.match(chromeSrc, /welcomeVersion\.textContent = versionText/);
  assert.match(chromeSrc, /welcomeSite\.href = APP_CONFIG\.siteUrl/);
  assert.match(APP_CONFIG.siteUrl, /^https:\/\/[^/]+\.github\.io\/nodal\/$/);
  assert.match(welcome, /id="welcome-site"[^>]*target="_blank"[^>]*rel="noopener"/);
});

test('Welcome screen: sidebar is inactive, bottom bar still toggles over the card; defaults are bar shown, sidebar hidden', () => {
  const store = new WorkspaceStore(new VerletEngine());
  assert.deepEqual([store.ui.sidebarOpen, store.ui.controlsVisible], [false, true], 'starts with the bottom bar shown, sidebar hidden');
  // Sidebar controls switch off with nothing open and back on once a network loads; bottom-bar controls never do
  const el = () => ({ disabled: false });
  const els = {
    btnInspector: el(), chkSidebar: el(), btnControls: el(), chkControls: el(), btnHelp: el(),
    btnTable: el(), btnExport: el(), fileSave: el(), fileSaveAs: el(),
  };
  const fakeChrome = { els, _viewToggles: [], _syncPinAllButtons() {} };
  ChromeController.prototype._setDocumentActionsEnabled.call(fakeChrome, false);
  assert.deepEqual([els.btnInspector.disabled, els.chkSidebar.disabled], [true, true], 'sidebar inactive on Welcome');
  assert.deepEqual([els.btnControls.disabled, els.chkControls.disabled, els.btnHelp.disabled], [false, false, false]);
  ChromeController.prototype._setDocumentActionsEnabled.call(fakeChrome, true);
  assert.deepEqual([els.btnInspector.disabled, els.chkSidebar.disabled], [false, false], 'sidebar active once a network is open');
  // The D shortcut is ignored with nothing open (all single-key shortcuts but H/? are)
  assert.match(readSrc('chrome.js'), /const doc = this\.store\.doc;\s*if \(!doc\) \{\s*if \(ev\.key\.length === 1\) ev\.preventDefault\(\);\s*return;/);
  store.setUI({ controlsVisible: false, helpOpen: true });
  assert.deepEqual([store.ui.controlsVisible, store.ui.helpOpen], [false, true]);
  // Nothing repositions the card: its overlay keeps the fixed inset from styles.css
  assert.doesNotMatch(readSrc('chrome.js'), /welcomeOverlay\.style/);
});

test('dropping a file on the Welcome screen opens it like any other drop (the load hides the card)', async t => {
  const handlers = {};
  globalThis.window = { addEventListener: (type, fn) => { handlers[type] = fn; } };
  t.after(() => { delete globalThis.window; });
  const store = new WorkspaceStore(new VerletEngine());
  const session = new SessionController(store, { openConfirm: async () => 'ok' });
  const events = [];
  store.subscribe(ev => events.push(ev.type));
  const overlayClasses = new Set(['hidden']);
  const classList = { add: c => overlayClasses.add(c), remove: c => overlayClasses.delete(c), contains: c => overlayClasses.has(c) };
  const chrome = { els: { dropOverlay: { classList } }, session, store, _dragDepth: 0, _isModalOpen: () => false };
  ChromeController.prototype._bindFileDropAndPaste.call(chrome);

  const csv = matrixCsv(['sift', 'whisk', 'fold'], () => 0.5);
  const dataTransfer = { types: ['Files'], files: [new File([csv], 'Dropped.csv')], items: [] };
  assert.equal(store.doc, null, 'Welcome screen: nothing open');
  handlers.dragenter({ dataTransfer, preventDefault() {} });
  assert.equal(overlayClasses.has('hidden'), false, 'drop target shows over the Welcome screen');
  await handlers.drop({ dataTransfer, preventDefault() {} });
  assert.equal(overlayClasses.has('hidden'), true);
  assert.deepEqual(store.doc.nodes.map(n => n.label), ['sift', 'whisk', 'fold']);
  assert.ok(events.includes('load'), 'the load event (which hides the Welcome card) fired');
  assert.match(readSrc('chrome.js'), /type === 'load'\) \{\s*this\.els\.welcomeOverlay\.classList\.add\('hidden'\)/);
});

test('Welcome screen and File menu name both examples with their real item counts', () => {
  const html = readSrc('template.html');
  for (const [csv, name, welcomeId, menuId] of [
    [KITCHEN_DIRECTED_CSV, KITCHEN_DIRECTED_NAME, 'btn-welcome-ex-kitchen', 'file-ex-kitchen-dir'],
    [MOVIES_8090_CSV, MOVIES_8090_NAME, 'btn-welcome-ex-movies', 'file-ex-movies'],
  ]) {
    const count = createDocumentFromMatrixText(csv, name).nodes.length;
    const stem = name.replace(/\.csv$/, '');
    assert.match(html, new RegExp(`id="${welcomeId}"[^>]*>${stem} \\(${count}\\)<`), `Welcome: ${stem} (${count})`);
    assert.match(html, new RegExp(`id="${menuId}"[^>]*><span>${stem}</span><span class="menu-key">${count}</span>`), `menu: ${stem} ${count}`);
  }
});

test('canvas backgrounds in config.js match styles.css (exports paint what the map shows)', () => {
  const css = fs.readFileSync(path.join(APP_ROOT, 'src', 'styles.css'), 'utf8');
  const canvasVar = selector => {
    const block = new RegExp(`^${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`, 'm').exec(css);
    assert.ok(block, `${selector} rule found in styles.css`);
    const m = /--bg-canvas:\s*([^;]+);/.exec(block[1]);
    assert.ok(m, `${selector} sets --bg-canvas`);
    return m[1].trim();
  };
  assert.equal(canvasVar(':root').toUpperCase(), PALETTE.lightBg.toUpperCase());
  const stops = [...canvasVar('body.twilight').matchAll(/(#[0-9A-Fa-f]{6})\s+([\d.]+)%/g)]
    .map(([, hex, pct]) => [Number(pct) / 100, hex.toUpperCase()]);
  assert.deepEqual(stops, PALETTE.twilightStops.map(([stop, hex]) => [stop, hex.toUpperCase()]));
  // Print's page background is the top of the gradient
  assert.match(css, new RegExp(`body\\.twilight\\s*\\{\\s*background:\\s*${PALETTE.twilightStops[0][1]}\\s*!important`, 'i'));
});

test('link label fit: span limit, shared minimum, and centered shrink with a floor', () => {
  const charW = 6;
  // Span limit: (span - 10px padding) / charW characters, capped, and 0 below the shared 6-char minimum
  assert.equal(linkLabelSpanChars(10 + 6 * charW, charW, 20), LABEL_MIN_CHARS);
  assert.equal(linkLabelSpanChars(10 + 5.9 * charW, charW, 20), 0, '5 characters is below the shared minimum');
  assert.equal(linkLabelSpanChars(1000, charW, 20), 20, 'never more than the cap');

  // Centered shrink: a blocker 40px right of center leaves room for (40 - 2) * 2 / 6 = 12 characters
  const place = (minChars, blockerX = 40) => {
    const boxes = new LabelBoxes();
    boxes.push(blockerX + 10, 0, 1, 0, 10, 5); // spans blockerX .. blockerX + 20
    const chars = placeCenteredLabel(boxes, 0, 0, 1, 0, 5, charW, 2, 18, minChars);
    return { chars, pushed: boxes.count - 1 };
  };
  assert.deepEqual(place(6, 200), { chars: 18, pushed: 1 }, 'nothing in the way: full label, one box');
  assert.deepEqual(place(6), { chars: 12, pushed: 1 }, 'largest centered label that clears the blocker');
  assert.deepEqual(place(12), { chars: 12, pushed: 1 }, 'a fit exactly at the floor is kept');
  assert.deepEqual(place(14), { chars: 0, pushed: 0 }, 'a fit below the floor hides the label and places nothing');
  assert.deepEqual(place(6, 5), { chars: 0, pushed: 0 }, 'blocked even at the minimum: hidden');
});

test('map link labels: a blocked label shrinks to keep at least 75% or hides, and stronger links claim space first', () => {
  const label = 'validates the flow';
  const minKeep = Math.ceil(label.length * EDGE_VISUAL_CONFIG.edgeLabelMinKeep);
  const ctxFor = texts => ({
    save() {}, restore() {}, setTransform() {}, clearRect() {}, translate() {}, scale() {}, rotate() {},
    beginPath() {}, moveTo() {}, lineTo() {}, arc() {}, fill() {}, stroke() {}, quadraticCurveTo() {}, closePath() {},
    strokeText() {}, fillText(text) { texts.push(text); },
    createLinearGradient() { return { addColorStop() {} }; },
    measureText(text) { return { width: text.length * 6 }; },
  });
  const render = (doc, positions) => {
    const physics = new VerletEngine();
    const store = new WorkspaceStore(physics);
    store.loadDocument(doc, 'links.nodal', { warmStart: false });
    positions.forEach(([x, y], i) => physics.setNodePosition(i, x, y));
    const texts = [];
    const renderer = new CanvasRenderer({ getContext: () => ctxFor(texts) });
    renderer.width = 800;
    renderer.height = 600;
    renderer.draw(store.doc, physics, store.runtime);
    return texts;
  };
  const link = (doc, a, b, score, text) => {
    setDirectedEdge(doc, a, b, { score, label: text });
    setDirectedEdge(doc, b, a, { score, label: text });
  };

  // A long link with item C's name sitting on it, placed further from or nearer to the label's center
  const withBlocker = x => {
    const doc = createBlankDocument('', ['A', 'B', 'C']);
    link(doc, 0, 1, 0.8, label);
    return render(doc, [[-300, 0], [300, 0], [x, 0]]).filter(t => t.startsWith('valid'));
  };
  assert.deepEqual(withBlocker(80), [label], 'clear of the blocker: full label');
  const shrunk = withBlocker(60);
  assert.equal(shrunk.length, 1);
  assert.ok(shrunk[0].endsWith('…') && shrunk[0].length >= minKeep - 1, `shrinks but keeps most of the label (${shrunk[0]})`);
  assert.deepEqual(withBlocker(52), [], 'would keep under 75%: hidden');

  // Two labels crossing at one point: the stronger link wins even though the weaker comes first in the data
  const doc = createBlankDocument('', ['W1', 'W2', 'S1', 'S2']);
  link(doc, 0, 1, 0.3, 'weak link');
  link(doc, 2, 3, 0.9, 'strong link');
  const crossed = render(doc, [[-150, -150], [150, 150], [-150, 150], [150, -150]]);
  assert.ok(crossed.includes('strong link') && !crossed.includes('weak link'), 'the stronger link keeps its label');
});

test('map node labels: an overlapping label is truncated rather than hidden, and pinned labels stay whole', () => {
  const doc = createBlankDocument('', ['Raiders of the Lost Ark', 'Blade Runner', 'Far Away']);
  setEdgeScore(doc, 0, 1, 0.9); // Raiders and Blade Runner share importance; Far Away is the least important
  const physics = new VerletEngine();
  const store = new WorkspaceStore(physics);
  store.loadDocument(doc, 'nodes.nodal', { warmStart: false });
  [[-60, 0], [20, 0], [0, 200]].forEach(([x, y], i) => physics.setNodePosition(i, x, y));

  let texts = [];
  const ctx = {
    save() {}, restore() {}, setTransform() {}, clearRect() {}, translate() {}, scale() {}, rotate() {},
    beginPath() {}, moveTo() {}, lineTo() {}, arc() {}, fill() {}, stroke() {}, quadraticCurveTo() {}, closePath() {},
    strokeText() {}, fillText(text) { texts.push(text); },
    createLinearGradient() { return { addColorStop() {} }; },
    measureText(text) { return { width: text.length * 6 }; },
  };
  const renderer = new CanvasRenderer({ getContext: () => ctx });
  renderer.width = 800;
  renderer.height = 600;
  const draw = () => { texts = []; renderer.draw(store.doc, physics, store.runtime); };

  draw();
  const raiders = texts.find(t => t.startsWith('Raid'));
  assert.ok(raiders && raiders.endsWith('…') && raiders.length >= LABEL_MIN_CHARS, `left label truncated before its neighbor (${raiders})`);
  assert.ok(texts.includes('Blade Runner'), 'the neighbor keeps its whole label');
  assert.ok(texts.includes('Far Away'), 'labels with room are untouched');

  // Moving the neighbor a little further away gives the truncated label more characters next frame
  physics.setNodePosition(1, 45, 0);
  draw();
  const roomier = texts.find(t => t.startsWith('Raid'));
  assert.ok(roomier.endsWith('…') && roomier.length > raiders.length, `truncation follows the available room (${raiders} -> ${roomier})`);

  store.setItemPinned(0, true);
  draw();
  assert.ok(texts.includes('Raiders of the Lost Ark'), 'a pinned label always shows in full');
});

test('map link labels: long labels truncate, short links hide theirs, text stays upright, crossings skip', () => {
  const doc = createBlankDocument('', ['Left', 'Right', 'Near A', 'Near B', 'East', 'West', 'X1', 'X2', 'X3', 'X4']);
  const link = (a, b, label) => {
    setDirectedEdge(doc, a, b, { score: 0.8, label });
    setDirectedEdge(doc, b, a, { score: 0.8, label });
  };
  link(0, 1, 'a very long relationship label that cannot fit between the circles');
  link(2, 3, 'too short');
  link(4, 5, 'upright'); // East -> West and downward: raw angle past +90 degrees
  link(6, 7, 'cross one');
  link(8, 9, 'cross two'); // X3 -> X4 runs right-to-left and upward: raw angle past -90 degrees
  const physics = new VerletEngine();
  const store = new WorkspaceStore(physics);
  store.loadDocument(doc, 'labels.nodal', { warmStart: false });
  const positions = [[-300, 0], [300, 0], [-20, 200], [-4, 200], [150, -250], [-150, -120], [100, 180], [300, 60], [300, 180], [100, 60]];
  positions.forEach(([x, y], i) => physics.setNodePosition(i, x, y));

  let texts = [];
  let angles = [];
  const ctx = {
    save() {}, restore() {}, setTransform() {}, clearRect() {}, translate() {}, scale() {},
    beginPath() {}, moveTo() {}, lineTo() {}, arc() {}, fill() {}, stroke() {}, quadraticCurveTo() {}, closePath() {},
    strokeText() {}, fillText(text) { texts.push(text); }, rotate(angle) { angles.push(angle); },
    createLinearGradient() { return { addColorStop() {} }; },
    measureText(text) { return { width: text.length * 6 }; },
  };
  const renderer = new CanvasRenderer({ getContext: () => ctx });
  renderer.width = 800;
  renderer.height = 600;
  const draw = () => { texts = []; angles = []; renderer.draw(store.doc, physics, store.runtime); };
  draw();

  const longLabel = texts.find(t => t.startsWith('a very long'));
  assert.ok(longLabel && longLabel.endsWith('…') && longLabel.length < 30, `long label truncated (${longLabel})`);
  assert.ok(!texts.includes('too short'), 'link too short to hold a label draws none');
  assert.ok(texts.includes('upright'));
  assert.ok(angles.length > 0 && angles.every(a => Math.abs(a) <= Math.PI / 2), 'rotated labels always read left to right');
  assert.equal(['cross one', 'cross two'].filter(t => texts.includes(t)).length, 1, 'crossing labels do not overprint');

  // Control: move the second link clear of the first and both labels draw
  physics.setNodePosition(8, 300, 300);
  physics.setNodePosition(9, 100, 240);
  draw();
  assert.ok(texts.includes('cross one') && texts.includes('cross two'), 'separated links both show their labels');
  assert.ok(angles.every(a => Math.abs(a) <= Math.PI / 2), 'right-to-left upward label also reads left to right');
});

test('SVG uses the same link gradients, direction marks and rotated labels as Canvas', () => {
  const doc = createBlankDocument('', ['A', 'B']);
  setDirectedEdge(doc, 0, 1, { score: 0.75, label: 'A & B' });
  const p = { n: 2, x: [-160, 160], y: [-70, 70] };
  const svg = buildSvgString(doc, p, 640, 480);
  assert.match(svg, /gradientUnits="userSpaceOnUse"/);
  assert.match(svg, /<path d="M /);
  assert.match(svg, /rotate\(/);
  assert.match(svg, />A &amp; B<\/text>/);
  assert.equal((svg.match(/<g /g) || []).length, (svg.match(/<\/g>/g) || []).length);
  // Light mode: link text uses the theme label color, and every node label has a halo written before any node text
  const theme = getThemeVisuals(false);
  assert.match(svg, new RegExp(`fill="${theme.labelFill}" fill-opacity="${LINK_LABEL_ALPHA_REST.toFixed(3)}">A &amp; B<`));
  const nodeTexts = svg.split('\n').filter(line => line.startsWith('<text') && line.includes('text-anchor="start"'));
  const isHalo = line => line.includes('fill="none"');
  assert.deepEqual(nodeTexts.map(line => (isHalo(line) ? 'halo' : line.match(/>([^<]*)<\/text>$/)[1])), ['halo', 'halo', 'A', 'B']);
  assert.ok(nodeTexts.filter(isHalo).every(line => line.includes(`stroke-opacity="${theme.nodeLabelHaloAlpha.toFixed(3)}"`)
    && line.includes(`stroke-width="${LABEL_HALO_WIDTH_PX}"`)), 'node halos use the theme opacity and the shared width');
  assert.ok(svg.split('\n').some(line => line.includes('>A &amp; B<') && isHalo(line) && line.includes(`stroke-width="${LABEL_HALO_WIDTH_PX}"`)),
    'link halos use the same shared width');
  doc.view.showDirection = doc.view.showEdgeLabels = false;
  const simple = buildSvgString(doc, p, 640, 480);
  assert.doesNotMatch(simple, /<linearGradient|<path |A &amp; B/);
});

function setupFrameTest(t) {
  const frames = [];
  const surface = { addEventListener() {}, classList: { remove() {} } };
  globalThis.window = surface;
  globalThis.document = surface;
  globalThis.requestAnimationFrame = fn => frames.push(fn);
  t.after(() => {
    delete globalThis.requestAnimationFrame;
    delete globalThis.window;
    delete globalThis.document;
  });
  const store = new WorkspaceStore(new VerletEngine());
  store.loadDocument(deserializeDocument(serializeDocument(createBlankDocument())), 'test.nodal', { warmStart: false });
  let draws = 0;
  const renderer = { resize() {}, draw() { draws++; } };
  const ctrl = new CanvasController(surface, renderer, store, { ring() {}, unlock() {} });
  return { frames, store, ctrl, count: () => draws };
}

test('fast displays skip duplicate physics frames but still show input immediately', t => {
  const { frames, store, count } = setupFrameTest(t);
  store.physics.wake(1);
  frames.shift()(0);
  frames.shift()(7);
  assert.equal(count(), 1);
  store.setCamera({ xpan: 12 });
  frames.shift()(14);
  assert.equal(count(), 2);
  frames.shift()(21);
  assert.equal(count(), 3);
});

test('a settled Spotlight tour sleeps between steps and cancels its timer', t => {
  const { frames, ctrl } = setupFrameTest(t);
  ctrl.toggleSpotlight();
  t.after(() => ctrl.clearSpotlight());
  for (let i = 0; i < 15 && frames.length; i++) frames.shift()(i * 17);
  assert.equal(frames.length, 0);
  assert.ok(ctrl._spotlightTimer);
  ctrl.clearSpotlight();
  assert.equal(ctrl._spotlightTimer, null);
});

test('.nodal v2 codec uses compact columnar tables, directed rows with string IDs, tags, custom attrs, and lossless dual-direction metadata', () => {
  const doc = createBlankDocument('Studio Study', ['Garlic', 'Olive Oil', 'Onion', 'Salt']);
  doc.mode = '2-mode';
  doc.symmetryMode = 'max';
  doc.meta = { author: 'Matt', studyId: 'S-12' };
  doc.sets = { a: { label: 'Aromatics' }, b: { label: 'Fats & Seasoning' } };
  doc.collections = [{ id: 'c1', label: 'Base', color: '#F29C5E' }];

  doc.nodes[0].x = 12.345;
  doc.nodes[0].y = -8.256;
  doc.nodes[0].locked = true;
  setNodeColor(doc, 0, '#F29C5E');
  doc.nodes[0].set = 'a';
  doc.nodes[0].tags = ['allium', 'base', 'allium']; // duplicate trimmed on save
  doc.nodes[0].attrs = { phase: 'prep', notes: 'minced' };

  doc.nodes[1].x = -40;
  doc.nodes[1].y = 18.5;
  doc.nodes[1].set = 'b';

  // Symmetric pair (0 — 1): 1 undirected row
  setEdgeScore(doc, 0, 1, 0.8);
  const e01 = getEdgePair(doc, 0, 1);
  e01.label = 'blooms in';
  e01.tags = ['heat', 'base'];
  e01.attrs = { confidence: 0.95 };

  // One-way directed pair (2 → 0): 1 directed row (reverse of i<j)
  setDirectedEdge(doc, 2, 0, { score: 0.7, label: 'sweetens' });

  // Asymmetric two-way pair (0 ↔ 3): 2 directed rows with dominant label
  setDirectedEdge(doc, 0, 3, { score: 0.9, label: 'balances' });
  setDirectedEdge(doc, 3, 0, { score: 0.25 });

  // Inactive pair (1 — 3) carrying tags/attrs only
  const e13 = getEdgePair(doc, 1, 3);
  e13.tags = ['noted'];
  e13.attrs = { source: 'interview-3' };

  doc.view.twilight = true;
  doc.view.edgeLower = 0.2;
  doc.view.filters.directedLinks = true;
  doc.view.zoom = 1.35;
  doc.view.xpan = 14;
  doc.view.ypan = -9;

  const jsonText = serializeDocument(doc, { pretty: true, includeTimestamp: false });
  const parsed = JSON.parse(jsonText);

  assert.equal(parsed.format, 'nodal');
  assert.equal(parsed.v, 2);
  assert.equal(parsed.savedAt, undefined);
  assert.equal('sourceFileName' in parsed, false);
  assert.equal(parsed.meta.title, 'Studio Study');
  assert.equal(parsed.meta.mode, '2-mode');
  assert.equal(parsed.meta.symmetry, 'max');
  assert.equal(parsed.meta.author, 'Matt');
  assert.deepEqual(parsed.sets, doc.sets);
  assert.deepEqual(parsed.collections, doc.collections);

  // Compact columnar nodes: trailing nulls trimmed on sparse rows
  assert.deepEqual(parsed.nodes.cols, ['id', 'label', 'x', 'y', 'pin', 'color', 'set', 'tags', 'notes', 'phase']);
  assert.equal(parsed.nodes.rows[0][0], 'n0');
  assert.equal(parsed.nodes.rows[0][2], 12.35);
  assert.equal(parsed.nodes.rows[0][3], -8.26);
  assert.deepEqual(parsed.nodes.rows[0][7], ['allium', 'base']);
  assert.equal(parsed.nodes.rows[3].length, 4, 'unattributed node row trims all trailing nulls');

  // Directed edge rows using string node IDs:
  // (0-1 sym = 1 row) + (2->0 one-way = 1 row) + (0<->3 asym = 2 rows) + (1-3 tagged inactive = 1 row) = 5 rows
  assert.equal(parsed.edges.rows.length, 5);
  assert.equal(typeof parsed.edges.rows[0][0], 'string');
  assert.equal(typeof parsed.edges.rows[0][1], 'string');
  const dirCol = parsed.edges.cols.indexOf('dir');
  const lblCol = parsed.edges.cols.indexOf('label');
  const row01 = parsed.edges.rows.find(r => r[0] === 'n0' && r[1] === 'n1');
  assert.equal(row01[dirCol], 0, 'symmetric pair writes single dir=0 row');
  const row20 = parsed.edges.rows.find(r => r[0] === 'n2' && r[1] === 'n0');
  assert.equal(row20[dirCol], 1, 'reverse one-way pair writes directed row from n2 -> n0');
  assert.equal(row20[lblCol], 'sweetens');
  const row03 = parsed.edges.rows.find(r => r[0] === 'n0' && r[1] === 'n3');
  const row30 = parsed.edges.rows.find(r => r[0] === 'n3' && r[1] === 'n0');
  assert.equal(row03[2], 0.9);
  assert.equal(row03[lblCol], 'balances', 'dominant direction carries pair label');
  assert.equal(row30[2], 0.25);

  // Compact view diff: only non-defaults serialized
  assert.deepEqual(parsed.view.camera, { zoom: 1.35, x: 14, y: -9 });
  assert.deepEqual(parsed.view.range, [0.2, 1]);
  assert.deepEqual(parsed.view.filters, ['directedLinks']);
  assert.deepEqual(parsed.view.overrides, { twilight: true });

  // Round-trip back into a full document
  const restored = deserializeDocument(jsonText, 'Studio Study.nodal');
  assert.equal(restored.title, 'Studio Study');
  assert.equal(restored.mode, '2-mode');
  assert.equal(restored.symmetryMode, 'max');
  assert.deepEqual(restored.meta, { author: 'Matt', studyId: 'S-12' });
  assert.deepEqual(restored.sets, doc.sets);
  assert.deepEqual(restored.collections, doc.collections);
  assert.deepEqual(restored.nodes[0].tags, ['allium', 'base']);
  assert.deepEqual(restored.nodes[0].attrs, { notes: 'minced', phase: 'prep' });
  assert.equal(restored.nodes[0].set, 'a');
  assert.equal(getDirectedEdgeScore(restored, 0, 1), 0.8);
  assert.equal(getDirectedEdgeScore(restored, 1, 0), 0.8);
  assert.deepEqual(getEdgePair(restored, 0, 1).tags, ['heat', 'base']);
  assert.deepEqual(getEdgePair(restored, 0, 1).attrs, { confidence: 0.95 });
  assert.equal(getDirectedEdgeScore(restored, 2, 0), 0.7);
  assert.equal(getDirectedEdgeScore(restored, 0, 2), 0);
  assert.equal(getDirectedEdgeLabel(restored, 2, 0), 'sweetens');
  assert.equal(getDirectedEdgeScore(restored, 0, 3), 0.9);
  assert.equal(getDirectedEdgeScore(restored, 3, 0), 0.25);
  assert.equal(getEdgeScore(restored, 0, 3), 0.9, 'symmetryMode=max respected on reload');
  assert.deepEqual(getEdgePair(restored, 1, 3).tags, ['noted']);
  assert.deepEqual(getEdgePair(restored, 1, 3).attrs, { source: 'interview-3' });
  assert.equal(restored.view.twilight, true);
  assert.equal(restored.view.edgeLower, 0.2);
  assert.equal(restored.view.filters.directedLinks, true);
  assert.equal(restored.view.zoom, 1.35);

  // Reordering rows in nodes.rows preserves all edge bindings thanks to string node IDs
  const reordered = structuredClone(parsed);
  reordered.nodes.rows.reverse();
  const fromReordered = deserializeDocument(JSON.stringify(reordered), 'reordered.nodal');
  const idxGarlic = fromReordered.nodes.findIndex(nd => nd.id === 'n0');
  const idxOnion = fromReordered.nodes.findIndex(nd => nd.id === 'n2');
  assert.equal(idxGarlic, 3);
  assert.equal(idxOnion, 1);
  assert.equal(getDirectedEdgeScore(fromReordered, idxOnion, idxGarlic), 0.7);
  assert.equal(getDirectedEdgeLabel(fromReordered, idxOnion, idxGarlic), 'sweetens');

  // Dual per-direction labels/attrs survive round-trip AND addNode/removeNode without data loss
  const dualJson = JSON.stringify({
    format: 'nodal',
    v: 2,
    nodes: { cols: ['label', 'id'], rows: [['Alpha', 'a'], ['Beta', 'b'], ['Gamma', 'g']] },
    edges: {
      cols: ['label', 'w', 'dir', 'to', 'from', 'note'],
      rows: [
        ['funds', 0.9, 1, 'b', 'a', 'grant'],
        ['reports to', 0.3, 1, 'a', 'b', 'quarterly'],
        ['self-ignored', 1, 1, 'a', 'a'],
        ['missing-ignored', 1, 1, 'zzz', 'a'],
      ],
    },
  });
  const dualDoc = deserializeDocument(dualJson, 'dual.nodal');
  assert.equal(getDirectedEdgeLabel(dualDoc, 0, 1), 'funds', 'stronger direction supplies primary pair label');
  assert.equal(getEdgePair(dualDoc, 0, 1).dirMeta.ab.label, 'funds');
  assert.equal(getEdgePair(dualDoc, 0, 1).dirMeta.ba.label, 'reports to');

  // addNode and removeNode preserve tags, attrs, and dirMeta on surviving edges
  addNode(dualDoc, 'Delta');
  removeNode(dualDoc, 2); // remove Gamma
  const dualRoundTrip = JSON.parse(serializeDocument(dualDoc, { pretty: false, includeTimestamp: false }));
  assert.equal(dualRoundTrip.edges.rows.length, 2, 'both distinct directed rows survive add/remove & re-save');
  const resavedDual = deserializeDocument(JSON.stringify(dualRoundTrip), 'dual2.nodal');
  assert.equal(resavedDual.edges[0].dirMeta.ab.label, 'funds');
  assert.equal(resavedDual.edges[0].dirMeta.ba.label, 'reports to');
  assert.equal(resavedDual.edges[0].dirMeta.ab.attrs.note, 'grant');
  assert.equal(resavedDual.edges[0].dirMeta.ba.attrs.note, 'quarterly');
});

test('.nodal codec migrates legacy v1 files seamlessly and rejects newer unsupported versions', () => {
  const legacyV1 = JSON.stringify({
    schemaVersion: 1,
    app: 'Nodal',
    title: 'Legacy Map',
    sourceFileName: 'Legacy.nodal.json',
    symmetryMode: 'average',
    isAsymmetric: true,
    nodes: [
      { id: 'n0', label: 'Alpha', x: 10, y: 20, locked: true, customColor: '#66C2B2' },
      { id: 'n1', label: 'Beta', x: -10, y: -20, locked: false },
      { id: 'n2', label: 'Gamma', x: 50, y: 0, locked: false },
    ],
    edges: [
      [0, 1, 0.8],
      [1, 2, 0.5, { ab: 0.8, ba: 0.2, label: 'feeds' }],
    ],
    view: {
      edgeLower: 0.1,
      edgeUpper: 0.9,
      pinnedOnly: true,
      commonOnly: true,
      twilight: true,
    },
  });

  const migrated = deserializeDocument(legacyV1, 'Legacy.nodal.json');
  assert.equal(migrated.schemaVersion, 2);
  assert.equal(migrated.title, 'Legacy Map');
  assert.equal(migrated.nodes[0].locked, true);
  assert.equal(migrated.nodes[0].customColor, '#66C2B2');
  assert.equal(getEdgeScore(migrated, 0, 1), 0.8);
  assert.equal(getDirectedEdgeScore(migrated, 1, 2), 0.8);
  assert.equal(getDirectedEdgeScore(migrated, 2, 1), 0.2);
  assert.equal(getDirectedEdgeLabel(migrated, 1, 2), 'feeds');
  assert.equal(migrated.view.pinnedOnly, true);
  assert.equal(migrated.view.filters.pinnedNodes, true);
  assert.equal('commonOnly' in migrated.view, false);

  // Re-saving upgrades cleanly to v2
  const upgraded = JSON.parse(serializeDocument(migrated));
  assert.equal(upgraded.format, 'nodal');
  assert.equal(upgraded.v, 2);

  // Newer format version throws a clear error
  assert.throws(
    () => deserializeDocument(JSON.stringify({ format: 'nodal', v: 99, nodes: { cols: ['id'], rows: [['a'], ['b']] } })),
    /newer than this version of Nodal/i
  );
});

test('CSV edge-list export and import round-trip mixed directionality, labels, tags, custom columns, and dual-direction labels', () => {
  const doc = createBlankDocument('Kitchen Flow', ['Garlic', 'Olive Oil', 'Onion', 'Salt']);
  // Symmetric link with label, tags, custom attr
  setEdgeScore(doc, 0, 1, 0.8);
  const e01 = getEdgePair(doc, 0, 1);
  e01.label = 'blooms in';
  e01.tags = ['heat', 'base'];
  e01.attrs = { confidence: 0.9, source: 'chef-1' };

  // One-way directed link (Onion -> Garlic)
  setDirectedEdge(doc, 2, 0, { score: 0.65, label: 'sweetens' });

  // Asymmetric two-way with distinct per-direction labels & attrs
  setDirectedEdge(doc, 0, 3, { score: 0.9, label: 'seasons' });
  setDirectedEdge(doc, 3, 0, { score: 0.2 });
  const e03 = getEdgePair(doc, 0, 3);
  e03.dirMeta = {
    ab: { label: 'seasons', tags: ['taste'], attrs: { note: 'strong' } },
    ba: { label: 'draws moisture', tags: ['prep'], attrs: { note: 'mild' } },
  };

  // Inactive link carrying label + tag
  const e13 = getEdgePair(doc, 1, 3);
  e13.label = 'paired at finish';
  e13.tags = ['finishing'];

  const csvOut = serializeEdgeListToCsv(doc);
  assert.match(csvOut, /^From,To,Weight,Directed,Label,Tags,confidence,note,source/m);
  assert.match(csvOut, /Garlic,Olive Oil,0\.8,No,blooms in,heat; base,0\.9,,chef-1/);
  assert.match(csvOut, /Onion,Garlic,0\.65,Yes,sweetens/);
  assert.match(csvOut, /Garlic,Salt,0\.9,Yes,seasons,taste,,strong/);
  assert.match(csvOut, /Salt,Garlic,0\.2,Yes,draws moisture,prep,,mild/);
  assert.match(csvOut, /Olive Oil,Salt,0,No,paired at finish,finishing/);

  // Re-import the exported CSV edge list and verify every field round-trips cleanly
  const reimported = createDocumentFromMatrixText(csvOut, 'kitchen-links.csv');
  assert.equal(reimported.importMeta.format, 'edge-list');
  const idxOf = name => reimported.nodes.findIndex(n => n.label === name);
  const g = idxOf('Garlic');
  const o = idxOf('Olive Oil');
  const n = idxOf('Onion');
  const s = idxOf('Salt');

  assert.equal(getDirectedEdgeScore(reimported, g, o), 0.8);
  assert.equal(getDirectedEdgeScore(reimported, o, g), 0.8);
  assert.equal(getDirectedEdgeLabel(reimported, g, o), 'blooms in');
  assert.deepEqual(getEdgePair(reimported, g, o).tags, ['heat', 'base']);
  assert.deepEqual(getEdgePair(reimported, g, o).attrs, { confidence: 0.9, source: 'chef-1' });

  assert.equal(getDirectedEdgeScore(reimported, n, g), 0.65);
  assert.equal(getDirectedEdgeScore(reimported, g, n), 0);
  assert.equal(getDirectedEdgeLabel(reimported, n, g), 'sweetens');

  assert.equal(getDirectedEdgeScore(reimported, g, s), 0.9);
  assert.equal(getDirectedEdgeScore(reimported, s, g), 0.2);
  assert.equal(getDirectedEdgeLabel(reimported, g, s), 'seasons');
  const rGS = getEdgePair(reimported, g, s);
  const abSide = g < s ? rGS.dirMeta.ab : rGS.dirMeta.ba;
  const baSide = g < s ? rGS.dirMeta.ba : rGS.dirMeta.ab;
  assert.equal(abSide.label, 'seasons');
  assert.equal(baSide.label, 'draws moisture');
  assert.equal(baSide.attrs.note, 'mild');

  assert.equal(getEdgeScore(reimported, o, s), 0);
  assert.equal(getDirectedEdgeLabel(reimported, o, s), 'paired at finish');
  assert.deepEqual(getEdgePair(reimported, o, s).tags, ['finishing']);

  // Guard: a 5x5 square matrix without pair headers is NOT misclassified as a wide edge list
  const fiveByFive = [
    ['rel', 'A', 'B', 'C', 'D', 'E'],
    ['A', '1', '0.5', '0', '0', '0'],
    ['B', '0.5', '1', '0.5', '0', '0'],
    ['C', '0', '0.5', '1', '0.5', '0'],
    ['D', '0', '0', '0.5', '1', '0.5'],
    ['E', '0', '0', '0', '0.5', '1'],
  ];
  assert.equal(isEdgeListGrid(fiveByFive), false);
});

test('Excel 3-sheet export (Matrix + Links + Items) round-trips edge labels, tags, custom attrs, pins, and colors via SessionController', async () => {
  const doc = createBlankDocument('Excel Parity', ['Alpha', 'Beta', 'Gamma', 'Isolated']);
  doc.nodes[0].locked = true;
  setNodeColor(doc, 0, '#66C2B2');
  doc.nodes[0].set = 'actors';
  doc.nodes[0].tags = ['lead', 'core'];
  doc.nodes[0].attrs = { role: 'sponsor', priority: 1 };

  setDirectedEdge(doc, 0, 1, { score: 0.85, label: 'directs' });
  setDirectedEdge(doc, 1, 0, { score: 0.25 });
  const e01 = getEdgePair(doc, 0, 1);
  e01.tags = ['governance'];
  e01.attrs = { channel: 'weekly' };

  setEdgeScore(doc, 1, 2, 0.6);
  getEdgePair(doc, 1, 2).label = 'collaborates';

  const bytes = await buildXlsxWorkbookBytes(doc);
  const wb = await parseXlsxWorkbook(bytes);
  assert.deepEqual(wb.sheets.map(s => s.name), ['Matrix', 'Links', 'Items']);

  // Direct companion overlay verification
  const { linksSheet, itemsSheet } = findCompanionSheets(wb.sheets, 0);
  assert.equal(linksSheet.name, 'Links');
  assert.equal(itemsSheet.name, 'Items');

  const imported = createDocumentFromMatrixGrid(wb.sheets[0].rows, 'parity.xlsx');
  applyWorkbookCompanions(imported, { linksRows: linksSheet.rows, itemsRows: itemsSheet.rows });

  assert.equal(imported.nodes.length, 4, 'isolated node survives via Matrix sheet');
  assert.equal(imported.nodes[0].locked, true);
  assert.equal(imported.nodes[0].customColor, '#66C2B2');
  assert.equal(imported.nodes[0].set, 'actors');
  assert.deepEqual(imported.nodes[0].tags, ['lead', 'core']);
  assert.deepEqual(imported.nodes[0].attrs, { role: 'sponsor', priority: 1 });
  assert.equal(getDirectedEdgeScore(imported, 0, 1), 0.85);
  assert.equal(getDirectedEdgeScore(imported, 1, 0), 0.25);
  assert.equal(getDirectedEdgeLabel(imported, 0, 1), 'directs');
  assert.deepEqual(getEdgePair(imported, 0, 1).tags, ['governance']);
  assert.deepEqual(getEdgePair(imported, 0, 1).attrs, { channel: 'weekly' });
  assert.equal(getDirectedEdgeLabel(imported, 1, 2), 'collaborates');

  // End-to-end SessionController xlsx import wires companions automatically
  const store = new WorkspaceStore(new VerletEngine());
  const session = new SessionController(store, { openConfirm: async () => 'ok' });
  const ok = await session.importFilePayload({ name: 'parity.xlsx', kind: 'xlsx', buffer: bytes.buffer });
  assert.equal(ok, true);
  assert.equal(store.doc.nodes[0].locked, true);
  assert.equal(store.doc.nodes[0].customColor, '#66C2B2');
  assert.equal(getDirectedEdgeLabel(store.doc, 0, 1), 'directs');

  // Links-only workbook (without Matrix) auto-selects Links without sheet picker
  const linksOnlySel = selectMatrixSheet([{ name: 'Links', rows: linksSheet.rows }, { name: 'Items', rows: itemsSheet.rows }]);
  assert.deepEqual(linksOnlySel, { autoIndex: 0, needsPicker: false });

  // Links + Items import (without Matrix) still appends isolated items and applies their metadata
  const fromLinksOnly = createDocumentFromMatrixGrid(linksSheet.rows, 'links-only.xlsx');
  assert.equal(fromLinksOnly.nodes.length, 3, 'Links sheet alone contains only connected items');
  applyWorkbookCompanions(fromLinksOnly, { itemsRows: itemsSheet.rows });
  assert.equal(fromLinksOnly.nodes.length, 4, 'companion Items sheet restores isolated item');
  assert.ok(fromLinksOnly.nodes.some(nd => nd.label === 'Isolated'));
  const alphaNode = fromLinksOnly.nodes.find(nd => nd.label === 'Alpha');
  assert.equal(alphaNode.locked, true);
  assert.equal(alphaNode.customColor, '#66C2B2');
});

test('semicolon CSVs, negative-score clamp notices, and PNG toBlob null errors are handled cleanly', async t => {
  // 1. European semicolon-delimited CSV matrix and edge list
  const semiMatrix = 'rel;Alpha;Beta;Gamma\nAlpha;1;0.8;0\nBeta;0.2;1;0.5\nGamma;0;0.5;1';
  const mDoc = createDocumentFromMatrixText(semiMatrix, 'euro.csv');
  assert.equal(mDoc.nodes.length, 3);
  assert.equal(getDirectedEdgeScore(mDoc, 0, 1), 0.8);
  assert.equal(getDirectedEdgeScore(mDoc, 1, 0), 0.2);

  const semiEdges = 'From;To;Weight;Directed;Label\nAlpha;Beta;0.75;Yes;drives\nBeta;Gamma;0.4;No;pairs';
  const eDoc = createDocumentFromMatrixText(semiEdges, 'euro-links.csv');
  assert.equal(eDoc.importMeta.format, 'edge-list');
  assert.equal(getDirectedEdgeScore(eDoc, 0, 1), 0.75);
  assert.equal(getDirectedEdgeLabel(eDoc, 0, 1), 'drives');

  // 2. Negative scores clamp to 0 and surface a whisper notice in SessionController
  const negCsv = 'From,To,Weight,Directed\nAlpha,Beta,-0.4,Yes\nBeta,Gamma,0.6,No';
  const whispers = [];
  const store = new WorkspaceStore(new VerletEngine());
  const session = new SessionController(store, { openConfirm: async () => 'ok' }, {
    onWhisper: msg => whispers.push(msg),
  });
  const ok = await session.importFilePayload({ name: 'neg.csv', kind: 'matrix', text: negCsv });
  assert.equal(ok, true);
  assert.equal(store.doc.importMeta.scale.negativeCount, 1);
  assert.equal(getDirectedEdgeScore(store.doc, 0, 1), 0);
  assert.ok(whispers.some(m => /clamped 1 negative score to 0/i.test(m)));

  // 3. exportPng rejects cleanly if canvas.toBlob returns null
  const origDoc = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({ fillRect() {}, drawImage() {} }),
      toBlob: cb => cb(null),
    }),
  };
  t.after(() => { globalThis.document = origDoc; });
  await assert.rejects(() => exportPng({ width: 100, height: 100 }, 'test.nodal', false), /could not encode PNG/i);
});

test('Tier 1 desktop save: drop handles, external conflict checks, folder memory, and clean undo/redo', async t => {
  // 1. Undo/redo & reversed view toggles clear dirty when returning to saved snapshot
  const store = new WorkspaceStore(new VerletEngine());
  const doc = createBlankDocument('Clean Test', ['Alpha', 'Beta', 'Gamma']);
  store.loadDocument(doc, 'Clean.nodal', { warmStart: false, isDirty: false });
  assert.equal(store.dirty, false);

  store.renameItem(0, 'Alpha Prime', { commit: true });
  assert.equal(store.dirty, true);
  assert.equal(store.undo(), true);
  assert.equal(store.dirty, false, 'undo back to loaded clean state clears dirty');
  assert.equal(store.redo(), true);
  assert.equal(store.dirty, true, 'redo back to edited state marks dirty again');

  // View toggle + structural undo must stay dirty until view toggle is also reversed
  const snap = store.captureSaveSnapshot('Clean.nodal');
  store.markSaved('Clean.nodal', {
    expectedGeneration: snap.generation,
    expectedVersion: snap.editVersion,
    savedCanonicalJson: snap.canonicalJson,
  });
  assert.equal(store.dirty, false);

  store.setView({ twilight: true });
  assert.equal(store.dirty, true);
  store.setItemColor(1, '#E07A38');
  store.undo();
  assert.equal(store.dirty, true, 'stays dirty while twilight view toggle still differs from saved state');
  store.setView({ twilight: false });
  assert.equal(store.dirty, false, 'reversing view toggle back to saved state clears dirty');

  // Undo before saved checkpoint -> dirty, redo back to saved checkpoint -> clean
  store.undo();
  assert.equal(store.dirty, true);
  store.redo();
  assert.equal(store.dirty, false);

  // Unsaved CSV import stays dirty even after undo
  const csvDoc = createDocumentFromMatrixText('item,A,B\nA,0,0.5\nB,0.5,0', 'raw.csv');
  store.loadDocument(csvDoc, 'raw.csv', { warmStart: false, isDirty: true });
  store.renameItem(0, 'A2', { commit: true });
  store.undo();
  assert.equal(store.dirty, true, 'unsaved import never clears dirty on undo');

  // 2. Drop handles, folder memory (id/startIn), external modification & missing-file conflict checks
  const writes = [];
  const savePickerCalls = [];
  const openPickerCalls = [];
  const confirmCalls = [];
  const handleEvents = [];

  const makeMockHandle = (name, initialJson, initialMeta = { lastModified: 1000, size: 200 }) => {
    const state = { content: initialJson, lastModified: initialMeta.lastModified, size: initialMeta.size, missing: false };
    const h = {
      kind: 'file',
      name,
      state,
      getFile: async () => {
        if (state.missing) {
          const err = new Error('Not found');
          err.name = 'NotFoundError';
          throw err;
        }
        return {
          name,
          lastModified: state.lastModified,
          size: state.size,
          text: async () => state.content,
        };
      },
      createWritable: async () => ({
        write: async text => {
          state.content = text;
          writes.push([name, JSON.parse(text).meta?.title]);
        },
        close: async () => {
          state.lastModified += 100;
          state.size = state.content.length;
        },
      }),
    };
    return h;
  };

  const droppedHandle = makeMockHandle('Dropped.nodal', serializeDocument(createBlankDocument('Dropped Study')));
  const saveAsHandle = makeMockHandle('Copy.nodal', serializeDocument(createBlankDocument('Copy')));
  const csvHandle = makeMockHandle('Table.csv', 'item,A,B\nA,0,0.5\nB,0.5,0');

  let confirmReply = 'ok';
  globalThis.window = {
    isSecureContext: true,
    showOpenFilePicker: async opts => {
      openPickerCalls.push(opts);
      return [droppedHandle];
    },
    showSaveFilePicker: async opts => {
      savePickerCalls.push(opts);
      return saveAsHandle;
    },
  };
  globalThis.window.self = globalThis.window;
  globalThis.window.top = globalThis.window;
  t.after(() => { delete globalThis.window; });

  // startDroppedFileHandleCapture grabs file handles synchronously and ignores directories
  const dirCap = await startDroppedFileHandleCapture({
    items: [{ kind: 'file', getAsFileSystemHandle: async () => ({ kind: 'directory', name: 'Folder' }) }],
  });
  assert.equal(dirCap, null);
  const fileCap = await startDroppedFileHandleCapture({
    items: [{ kind: 'file', getAsFileSystemHandle: async () => droppedHandle }],
  });
  assert.equal(fileCap, droppedHandle);

  const s2 = new WorkspaceStore(new VerletEngine());
  const session = new SessionController(
    s2,
    {
      openConfirm: async opts => {
        confirmCalls.push(opts.title);
        return confirmReply;
      },
    },
    { onHandleChange: linked => handleEvents.push(linked) }
  );

  // Drop a .nodal file WITH handle -> binds in-place link so Save overwrites directly
  await session.handleDroppedFile(await droppedHandle.getFile(), droppedHandle);
  assert.equal(session.hasLinkedFile(), true);
  assert.equal(await session.handleSave(), true);
  assert.equal(savePickerCalls.length, 0);
  assert.deepEqual(writes, [['Dropped.nodal', 'Dropped Study']]);

  // Save As passes picker id and startIn pointing to active file handle
  assert.equal(await session.handleSave({ forceSaveAs: true }), true);
  assert.equal(savePickerCalls.length, 1);
  assert.equal(savePickerCalls[0].id, 'nodal-project');
  assert.equal(savePickerCalls[0].startIn, droppedHandle);

  // Re-open Dropped.nodal via Open picker -> passes id: 'nodal-project'
  await session.handleOpenFile();
  assert.equal(openPickerCalls[0].id, 'nodal-project');
  assert.equal(session.hasLinkedFile(), true);

  // External modification detected -> Cancel aborts without writing
  s2.renameItem(0, 'Edited', { commit: true });
  droppedHandle.state.lastModified += 5000;
  confirmReply = 'cancel';
  const writesBeforeConflict = writes.length;
  assert.equal(await session.handleSave(), false);
  assert.equal(confirmCalls.at(-1), 'File changed on disk');
  assert.equal(writes.length, writesBeforeConflict);
  assert.equal(s2.dirty, true);

  // External modification -> Overwrite ('alt') writes and refreshes tracked metadata so next save has no false conflict
  confirmReply = 'alt';
  assert.equal(await session.handleSave(), true);
  assert.equal(writes.length, writesBeforeConflict + 1);
  assert.equal(s2.dirty, false);

  const confirmsBeforeCleanSave = confirmCalls.length;
  assert.equal(await session.handleSave(), true);
  assert.equal(confirmCalls.length, confirmsBeforeCleanSave, 'refreshed metadata prevents false conflict on next save');

  // Moved/deleted file (NotFoundError) -> prompts and routes to Save As without stale startIn
  droppedHandle.state.missing = true;
  confirmReply = 'ok';
  const savePickersBeforeMissing = savePickerCalls.length;
  assert.equal(await session.handleSave(), true);
  assert.equal(confirmCalls.at(-1), 'File moved or deleted');
  assert.equal(savePickerCalls.length, savePickersBeforeMissing + 1);
  assert.equal(savePickerCalls.at(-1).startIn, undefined);

  // Dropping a CSV with a handle detaches the linked project handle and notifies chrome
  assert.equal(session.hasLinkedFile(), true);
  await session.handleDroppedFile(await csvHandle.getFile(), csvHandle);
  assert.equal(session.hasLinkedFile(), false);
  assert.ok(handleEvents.includes(true) && handleEvents.includes(false));
});

test('CSV bundle export (.zip) packages Matrix, Links, and Items CSVs matching Excel sheets', async () => {
  const doc = createBlankDocument('CSV Bundle Study', ['Alpha', 'Beta', 'Gamma']);
  setDirectedEdge(doc, 0, 1, { score: 0.85, label: 'leads' });
  setEdgeScore(doc, 1, 2, 0.5);
  doc.nodes[0].locked = true;
  doc.nodes[0].customColor = '#66C2B2';
  doc.nodes[0].tags = ['core', 'hub'];
  doc.nodes[0].attrs = { group: 'A' };

  const zipBytes = await buildCsvBundleBytes(doc, 'My Study.nodal');
  const entries = await readZipEntries(zipBytes.buffer.slice(zipBytes.byteOffset, zipBytes.byteOffset + zipBytes.byteLength));
  const dec = new TextDecoder('utf-8');
  assert.equal(entries.has('My Study-matrix.csv'), true);
  assert.equal(entries.has('My Study-links.csv'), true);
  assert.equal(entries.has('My Study-items.csv'), true);

  const matrixCsv = dec.decode(entries.get('My Study-matrix.csv'));
  const linksCsv = dec.decode(entries.get('My Study-links.csv'));
  const itemsCsv = dec.decode(entries.get('My Study-items.csv'));

  assert.equal(matrixCsv, serializeMatrixToCsv(doc.title, doc.nodes.map(n => n.label), doc.edges));
  assert.equal(linksCsv, serializeEdgeListToCsv(doc));
  assert.equal(itemsCsv, serializeItemsToCsv(doc));
  assert.match(itemsCsv, /^Item,Links \(Degree\),Total Strength,Importance,Pinned,Custom Color,Tags,group\n/);
  assert.match(itemsCsv, /Alpha,.*,Yes,#66C2B2,core; hub,A/);
});

test('SVG export places all gradients inside <defs> without paint-order, and 600 DPI print canvas flattens cleanly', t => {
  const doc = createDocumentFromMatrixText([
    'From,To,Score,Label', 'Milk,Espresso,0.9,softens', 'Espresso,Milk,0.35,', 'Sugar,Espresso,0.65,', 'Oats,Honey,0.7,', 'Honey,Oats,0.7,',
  ].join('\n'), 'kitchen.csv');
  const physics = new VerletEngine();
  physics.load(doc.nodes, doc.edges, { initialAlpha: 1 });
  for (let i = 0; i < 40; i++) physics.step({ cool: false });

  // 1. Export SVG: all <linearGradient> inside <defs>, zero paint-order, zero NaN, balanced tags
  const svg = buildSvgString(doc, physics, 1000, 760, null, { frameTight: true });
  const defsMatch = /<defs>([\s\S]*?)<\/defs>/.exec(svg);
  assert.ok(defsMatch, 'SVG with directional links declares a top-level <defs> block');
  const outsideDefs = svg.replace(/<defs>[\s\S]*?<\/defs>/, '');
  assert.doesNotMatch(outsideDefs, /<linearGradient/, 'no <linearGradient> emitted outside <defs>');
  assert.doesNotMatch(svg, /paint-order=/, 'uses SVG 1.1 two-pass text instead of CSS3 paint-order');
  assert.doesNotMatch(svg, /\bNaN\b|\bInfinity\b/);
  assert.equal((svg.match(/<linearGradient\b/g) || []).length, (svg.match(/<\/linearGradient>/g) || []).length);

  // 2. 600 DPI print canvas: renders opaque (~6000 px long edge) canvas and falls back gracefully if 600 DPI ctx fails
  const origDoc = globalThis.document;
  const created = [];
  let failFirstCtx = false;
  const noopCtx = {
    save() {}, restore() {}, setTransform() {}, translate() {}, scale() {}, rotate() {},
    beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, closePath() {},
    arc() {}, fill() {}, stroke() {}, fillRect() {}, strokeText() {}, fillText() {},
    createLinearGradient: () => ({ addColorStop() {} }),
  };
  globalThis.document = {
    createElement: () => {
      const c = {
        width: 0,
        height: 0,
        getContext(kind, opts) {
          created.push({ width: c.width, height: c.height, kind, alpha: opts?.alpha });
          if (failFirstCtx && created.length === 1) return null;
          return noopCtx;
        },
      };
      return c;
    },
  };
  t.after(() => { globalThis.document = origDoc; });

  // Print page orientation follows the layout: wide graphs print landscape, tall graphs portrait
  const pair = createBlankDocument('', ['A', 'B']);
  const wide = computePrintFrameDimensions(pair, { n: 2, x: [-400, 400], y: [0, 0] });
  const tall = computePrintFrameDimensions(pair, { n: 2, x: [0, 0], y: [-400, 400] });
  assert.ok(wide.width === 1050 && wide.height < wide.width, 'wide layout prints landscape');
  assert.ok(tall.height === 1050 && tall.width < tall.height, 'tall layout prints portrait');

  const hi = buildPrintCanvas(doc, physics, { targetLongEdgePx: 6000 });
  assert.ok(hi);
  assert.equal(Math.max(hi.width, hi.height), 6000);
  assert.equal(created[0].alpha, false, 'print canvas uses opaque RGB buffer with no alpha mask');

  created.length = 0;
  failFirstCtx = true;
  const fallback = buildPrintCanvas(doc, physics, { targetLongEdgePx: 6000 });
  assert.ok(fallback);
  assert.equal(Math.max(fallback.width, fallback.height), PRINT_FALLBACK_LONG_EDGE_PX, 'falls back to 300 DPI cleanly when 600 DPI allocation fails');
});

test('errant dropped files (images, zip, folders, oversized, binary txt, malformed csv) are trapped with a clear format guide', async () => {
  // 1. Strict file-kind classification
  assert.equal(classifyLocalFileKind('photo.png'), 'unsupported');
  assert.equal(classifyLocalFileKind('report.pdf'), 'unsupported');
  assert.equal(classifyLocalFileKind('notes.docx'), 'unsupported');
  assert.equal(classifyLocalFileKind('bundle.zip'), 'zip');
  assert.equal(classifyLocalFileKind('old.xls'), 'xls');
  assert.equal(classifyLocalFileKind('data.tsv'), 'matrix');
  assert.equal(classifyLocalFileKind('data.txt'), 'matrix');
  assert.equal(isDroppedDirectory({ items: [{ kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true }) }] }), true);
  assert.equal(isDroppedDirectory({ items: [{ kind: 'file', webkitGetAsEntry: () => ({ isDirectory: false }) }] }), false);

  // 2. Active study remains untouched and openNotice receives a plain compatible-formats guide
  const store = new WorkspaceStore(new VerletEngine());
  store.loadDocument(createBlankDocument('Keep Me', ['Alpha', 'Beta']), 'Keep Me.nodal', { warmStart: false, isDirty: false });
  const notices = [];
  const session = new SessionController(store, {
    openConfirm: async () => 'ok',
    openNotice: async opts => { notices.push(opts); return 'ok'; },
  });

  // Unsupported file (.png) must NOT call file.text()
  let readCalled = false;
  await session.handleDroppedFile({
    name: 'photo.png',
    size: 1024,
    text: async () => { readCalled = true; return ''; },
  });
  assert.equal(readCalled, false, 'unsupported binary file is never read into memory');
  assert.match(notices.at(-1).title, /photo\.png/);
  assert.match(notices.at(-1).message, /Compatible formats:/);

  // ZIP file hints to unzip first
  await session.handleDroppedFile({ name: 'Study-csv.zip', size: 2048, text: async () => { readCalled = true; return ''; } });
  assert.equal(readCalled, false);
  assert.match(notices.at(-1).message, /Unzip/i);
  assert.match(notices.at(-1).message, /Compatible formats:/);

  // Oversized file (just over MAX_LOCAL_FILE_MB) rejected without reading
  await session.handleDroppedFile({ name: 'huge.csv', size: MAX_LOCAL_FILE_MB * 1024 * 1024 + 1, text: async () => { readCalled = true; return ''; } });
  assert.equal(readCalled, false);
  assert.match(notices.at(-1).message, new RegExp(`${MAX_LOCAL_FILE_MB} MB`, 'i'));

  // Dropped directory handle
  await session.handleDroppedFile(null, { kind: 'directory', name: 'My Folder' });
  assert.match(notices.at(-1).title, /folder/i);
  assert.match(notices.at(-1).message, /Compatible formats:/);

  // Binary content masquerading as .txt
  await session.handleDroppedFile({ name: 'weird.txt', size: 12, text: async () => 'PNG\u0000binary' });
  assert.match(notices.at(-1).message, /binary data/i);

  // Plain prose .txt (not a valid matrix or edge list)
  await session.handleDroppedFile({ name: 'essay.txt', size: 42, text: async () => 'Just a random paragraph of notes.' });
  assert.match(notices.at(-1).message, /Compatible formats:/);

  // Active document remained completely untouched
  assert.equal(store.fileName, 'Keep Me.nodal');
  assert.equal(store.doc.nodes.length, 2);
});

test('generic matrix corner words are ignored as subtitles while custom subtitles edit, undo, and round-trip cleanly', () => {
  // 1. Generic corner headers collapse to empty subtitle; meaningful prompts survive
  for (const word of ['Items', 'item', 'Name', 'From', 'Relationship', 'rel', 'Score', 'From/To']) {
    assert.equal(cleanMatrixTitle(word), '', `"${word}" should not become a subtitle`);
  }
  assert.equal(cleanMatrixTitle('How ingredients pair'), 'How ingredients pair');

  const genericCsv = 'Relationship,Alpha,Beta\nAlpha,1,0.5\nBeta,0.5,1';
  const docGeneric = createDocumentFromMatrixText(genericCsv, 'Test.csv');
  assert.equal(docGeneric.title, '');
  assert.match(serializeMatrixToCsv(docGeneric.title, ['Alpha', 'Beta'], docGeneric.edges), /^,Alpha,Beta\n/);

  // 2. setDocumentTitle updates subtitle, marks dirty, supports undo/redo, and persists in .nodal v2
  const store = new WorkspaceStore(new VerletEngine());
  store.loadDocument(docGeneric, 'Test.nodal', { warmStart: false, isDirty: false });
  assert.equal(store.dirty, false);

  assert.equal(store.setDocumentTitle('  Flavor   pairings  '), true);
  assert.equal(store.doc.title, 'Flavor pairings');
  assert.equal(store.dirty, true);

  const savedJson = store.serializeCurrent();
  const reopened = deserializeDocument(savedJson, 'Test.nodal');
  assert.equal(reopened.title, 'Flavor pairings');

  assert.equal(store.undo(), true);
  assert.equal(store.doc.title, '');
  assert.equal(store.dirty, false, 'undoing subtitle edit back to clean state clears dirty');

  assert.equal(store.redo(), true);
  assert.equal(store.doc.title, 'Flavor pairings');
  assert.equal(store.dirty, true);
});

test('Kitchen Staples example: 30 items mixing symmetric, one-way, and labeled links', () => {
  const kd = createDocumentFromMatrixText(KITCHEN_DIRECTED_CSV, KITCHEN_DIRECTED_NAME, 'average');
  assert.equal(kd.nodes.length, 30);
  assert.equal(kd.hasDirectionalEdges, true);
  assert.equal(kd.hasEdgeLabels, true);
  const symCount = kd.activeEdges.filter(e => !isDirectionalEdge(e)).length;
  const dirCount = kd.activeEdges.filter(e => isDirectionalEdge(e)).length;
  const lblCount = kd.activeEdges.filter(e => Boolean(e.label)).length;
  assert.ok(symCount >= 20 && dirCount >= 20 && lblCount >= 20, 'Kitchen Staples mixes symmetric, directional, and labeled edges');
});

test('Favorite Movies example: 100 films, strong shared-lead links, older-to-newer influence arrows, contemporaries non-directional, searchable leads', () => {
  const doc = createDocumentFromMatrixText(MOVIES_8090_CSV, MOVIES_8090_NAME);
  assert.equal(doc.nodes.length, 100);
  assert.equal(doc.hasDirectionalEdges, true);
  const idx = label => doc.nodes.findIndex(n => n.label === label);
  const yearOf = i => Number(/\((\d{4})\)$/.exec(doc.nodes[i].label)[1]);
  assert.ok(doc.nodes.every((_, i) => yearOf(i) >= 1980 && yearOf(i) <= 1999));

  // Scores stay in 0.2-0.95, and a shared lead alone links at 0.6 or stronger
  for (const e of doc.activeEdges) {
    for (const s of [e.ab, e.ba]) assert.ok(s === 0 || (s >= 0.2 && s <= 0.95), `score ${s} outside 0.2-0.95`);
  }
  const fordFilms = doc.nodes.map((n, i) => i).filter(i => /^(Raiders|Blade Runner|The Fugitive|Air Force One)/.test(doc.nodes[i].label));
  assert.equal(fordFilms.length, 4);
  for (const a of fordFilms) {
    for (const b of fordFilms) {
      if (a < b) assert.ok(Math.max(getDirectedEdgeScore(doc, a, b), getDirectedEdgeScore(doc, b, a)) >= 0.6, 'shared lead links at >= 0.6');
    }
  }

  // Every film links to at least two others
  const degree = new Array(100).fill(0);
  for (const e of doc.activeEdges) { degree[e.i]++; degree[e.j]++; }
  assert.ok(degree.every(d => d >= 2), 'no film is isolated or left with a single link');

  // Direction follows release order: 2+ years apart points older -> newer; closer releases stay non-directional
  for (const e of doc.activeEdges) {
    const gap = Math.abs(yearOf(e.i) - yearOf(e.j));
    const older = yearOf(e.i) <= yearOf(e.j) ? e.i : e.j;
    const newer = older === e.i ? e.j : e.i;
    if (gap >= 2) {
      assert.ok(getDirectedEdgeScore(doc, older, newer) > 0, `${doc.nodes[older].label} influences ${doc.nodes[newer].label}`);
      assert.equal(getDirectedEdgeScore(doc, newer, older), 0);
    } else {
      assert.equal(isDirectionalEdge(e), false, `${doc.nodes[e.i].label} and ${doc.nodes[e.j].label} are contemporaries`);
    }
  }

  // Quoted multi-actor labels survive CSV parsing, and lead names are searchable link labels
  const empire = idx('The Empire Strikes Back (1980)');
  const jedi = idx('Return of the Jedi (1983)');
  assert.equal(getDirectedEdgeLabel(doc, empire, jedi), 'Mark Hamill, Harrison Ford');
  const mask = computeVisibleMask(doc, 'harrison ford');
  assert.equal(mask[idx('Blade Runner (1982)')], 1);
  assert.equal(mask[idx('Toy Story (1995)')], 0);
});

test('the app opens the Getting started guide in a new tab from the welcome screen, File menu and help panel', () => {
  // The guide is a page on the site, next to it: one URL, absolute so it also works from a downloaded nodal.html
  assert.equal(APP_CONFIG.guideUrl, new URL('how-to.html', APP_CONFIG.siteUrl).href);
  assert.ok(fs.existsSync(path.join(APP_ROOT, 'site', 'how-to.html')), 'site/how-to.html exists');
  const html = readSrc('template.html');
  assert.match(html, /<a id="welcome-guide"[^>]*target="_blank"[^>]*rel="noopener"/);
  assert.match(html, /<button id="file-guide" role="menuitem"/);
  assert.match(html, /<button id="sc-guide" class="help-action"/);
  const chrome = readSrc('chrome.js');
  assert.match(chrome, /welcomeGuide\.href = APP_CONFIG\.guideUrl/);
  assert.match(chrome, /window\.open\(APP_CONFIG\.guideUrl, '_blank', 'noopener'\)/);
  assert.match(chrome, /fileGuide\?\.addEventListener\('click', \(\) => \{ this\._closeMenus\(\); this\._openGuide\(\); \}\)/);
  assert.match(chrome, /scGuide\?\.addEventListener\('click', \(\) => this\._openGuide\(\)\)/);
});
