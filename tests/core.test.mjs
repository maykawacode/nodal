import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseMatrixText, serializeMatrixToCsv } from '../src/csv.js';
import { VerletEngine } from '../src/physics.js';
import {
  createDocumentFromMatrixText,
  applySymmetryMode,
  serializeDocument,
  deserializeDocument,
  queryInspectorNeighbors,
} from '../src/document.js';
import { buildSvgString } from '../src/exporter.js';
import { SAMPLE_DATASET_CSV, SAMPLE_DATASET_NAME } from '../src/sample-data.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const DATA_COPY = path.join(PROJECT_ROOT, 'NetExplorer Old App', 'Distribution', 'NetworkExplorer Distribution Test', 'data copy');

test('parses all legacy project CSV matrices including CR-only line endings', () => {
  const fixtures = [
    { file: path.join(DATA_COPY, 'SmallData.csv'), expectedNodes: 5, expectAsym: false },
    { file: path.join(DATA_COPY, 'Ponies.csv'), expectedNodes: 6, expectAsym: false },
    { file: path.join(DATA_COPY, 'perfect.csv'), expectedNodes: 10, expectAsym: false },
    { file: path.join(DATA_COPY, 'sampleData.csv'), expectedNodes: 19, expectAsym: true },
    { file: path.join(PROJECT_ROOT, 'NetExplorer Old App', 'Distribution', 'sampleData.csv'), expectedNodes: 49, expectAsym: true },
    { file: path.join(DATA_COPY, 'firstTry.csv'), expectedNodes: 190, expectAsym: true },
  ];

  for (const fx of fixtures) {
    const text = fs.readFileSync(fx.file, 'utf8');
    const parsed = parseMatrixText(text);
    assert.equal(parsed.labels.length, fx.expectedNodes, `${path.basename(fx.file)} node count`);
    assert.equal(parsed.isAsymmetric, fx.expectAsym, `${path.basename(fx.file)} asymmetry`);
  }
});

test('parses bundled Shop example and TSV clipboard paste from Excel', () => {
  const shop = createDocumentFromMatrixText(SAMPLE_DATASET_CSV, SAMPLE_DATASET_NAME);
  assert.equal(shop.nodes.length, 32);
  assert.equal(shop.isAsymmetric, false);
  assert.equal(shop.edges.length, (32 * 31) / 2);
  assert.match(shop.title, /activities similar/i);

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

test('190-node stress test runs Verlet physics smoothly', () => {
  const text = fs.readFileSync(path.join(DATA_COPY, 'firstTry.csv'), 'utf8');
  const doc = createDocumentFromMatrixText(text, 'firstTry.csv');
  const physics = new VerletEngine();
  physics.load(doc.nodes, doc.edges);

  const t0 = performance.now();
  for (let i = 0; i < 10; i++) physics.step();
  const msPerStep = (performance.now() - t0) / 10;
  assert.ok(msPerStep < 25, `Expected 190-node Verlet step < 25ms, got ${msPerStep.toFixed(2)}ms`);
});

test('JSON project round-trip preserves positions, locks, custom colors, labels, and view', () => {
  const doc = createDocumentFromMatrixText(SAMPLE_DATASET_CSV, SAMPLE_DATASET_NAME);
  const physics = new VerletEngine();
  physics.load(doc.nodes, doc.edges);
  for (let i = 0; i < 10; i++) physics.step();
  physics.syncToNodes(doc.nodes);

  doc.nodes[0].label = 'Draft shop plans';
  doc.nodes[0].locked = true;
  doc.nodes[0].customColor = '#E07A38';
  doc.view.twilight = true;
  doc.view.edgeLower = 0.45;
  doc.view.commonOnly = true;

  const json = serializeDocument(doc);
  const restored = deserializeDocument(json, 'Shop.netexp.json');

  assert.equal(restored.nodes.length, 32);
  assert.equal(restored.edges.length, (32 * 31) / 2);
  assert.equal(restored.nodes[0].label, 'Draft shop plans');
  assert.equal(restored.nodes[0].locked, true);
  assert.equal(restored.nodes[0].customColor, '#E07A38');
  assert.equal(restored.nodes[0].x, doc.nodes[0].x);
  assert.equal(restored.view.twilight, true);
  assert.equal(restored.view.edgeLower, 0.45);
  assert.equal(restored.view.commonOnly, true);
});

test('Inspector neighbor queries support union (ALL LINKED) and intersection (ONLY IN COMMON)', () => {
  // A-C (0.8), A-D (0.6), B-C (0.7), B-E (0.9) -> common neighbor of A & B is only C
  const csv = [
    'q,A,B,C,D,E',
    'A,1,0,0.8,0.6,0',
    'B,0,1,0.7,0,0.9',
    'C,0.8,0.7,1,0,0',
    'D,0.6,0,0,1,0',
    'E,0,0.9,0,0,1',
  ].join('\n');
  const doc = createDocumentFromMatrixText(csv, 'common.csv');

  doc.view.commonOnly = false;
  const allLinked = queryInspectorNeighbors(doc, [0, 1]).map(x => doc.nodes[x.index].label);
  assert.deepEqual(allLinked, ['E', 'C', 'D']);

  doc.view.commonOnly = true;
  const commonOnly = queryInspectorNeighbors(doc, [0, 1]).map(x => doc.nodes[x.index].label);
  assert.deepEqual(commonOnly, ['C']);
});

test('CSV export and vector SVG export produce valid output', () => {
  const doc = createDocumentFromMatrixText(SAMPLE_DATASET_CSV, SAMPLE_DATASET_NAME);
  const physics = new VerletEngine();
  physics.load(doc.nodes, doc.edges);
  physics.step();

  const csvOut = serializeMatrixToCsv(doc.title, doc.nodes.map(n => n.label), doc.edges);
  const reparsed = parseMatrixText(csvOut);
  assert.equal(reparsed.labels.length, 32);

  const svg = buildSvgString(doc, physics, 1000, 700);
  assert.ok(svg.startsWith('<?xml'));
  assert.ok(svg.includes('<svg '));
  assert.ok(svg.includes('<circle '));
  assert.ok(svg.includes('<line '));
  assert.ok(svg.includes('lay out plans'));
});

test('assembled single-file HTML contains valid inline JS with zero placeholders', () => {
  const htmlPath = path.join(PROJECT_ROOT, 'App', 'dist', 'network-explorer.html');
  assert.ok(fs.existsSync(htmlPath), 'dist/network-explorer.html should exist');
  const html = fs.readFileSync(htmlPath, 'utf8');
  assert.ok(!html.includes('<!-- INLINE_CSS -->'));
  assert.ok(!html.includes('<!-- INLINE_JS -->'));
  const m = html.match(/<script>([\s\S]*)<\/script>/);
  assert.ok(m, 'inline script block present');
  // Validate JS syntax cleanly using Function constructor
  assert.doesNotThrow(() => new Function(m[1]));
});
