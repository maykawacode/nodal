# Nodal — System & Developer Reference

> **Status:** Living system specification and codebase inventory. Items marked **UNDEFINED** are intentionally left open to be specified later.

## 1. System Overview

**Nodal** (`v0.2.0`) is a zero-dependency, local-first browser SPA for force-directed exploration and inline authoring of symmetric item-relationship networks (scores in `[0, 1]`).

- **Runtime:** Vanilla ES modules in `src/`, assembled by `build.py` into a single standalone file (`dist/nodal.html`, ~307 KB) runnable via `file://` or HTTP(S).
- **Security / Network:** CSP-locked (`default-src 'none'; connect-src 'none'`). Zero network calls, telemetry, or external assets.
- **Build & Test:** Python 3 + Node 24+ (no `npm`).
  - Build: `python3 App/build.py` (topological concatenation, strips `import`/`export`, rejects import aliases and top-level symbol collisions).
  - Test: `node --test App/tests/core.test.mjs` (32 tests).

---

## 2. Architecture & Data Flow

```text
Inputs (File / Drop / Paste / Starter / Session Recovery)
  │
  ▼
Codecs & Parsing (file-io.js, xlsx.js, csv.js) ──▶ buildMatrixFromGrid() / deserializeDocument()
  │
  ▼
Document & Metrics (document.js) ──▶ Canonical Document + activeEdges + drawOrder + InspectorModel
  │
  ▼
WorkspaceStore (store.js) ◀──▶ HistoryStack (history.js)
  │           │
  │ commands  ▼
  │     VerletEngine (physics.js)  [Float64Array simultaneous all-pairs springs + alpha cooling]
  │
  ├──▶ CanvasController (canvas-controller.js) ──▶ CanvasRenderer (renderer.js) + SpotlightBell (sound.js)
  ├──▶ InspectorPanel (inspector.js)           [Expandable sidebar & <=30-row score table]
  ├──▶ ChromeController (chrome.js)            [Top/bottom bars, widgets.js, dialogs.js, session.js]
  └──▶ Exporters & Persistence (exporter.js, xlsx.js, file-io.js)
```

### Core System Mechanics

- **Single source of truth:** All mutations flow through `WorkspaceStore` semantic commands. Views subscribe to typed store events: `load`, `structure`, `scores`, `meta`, `view`, `scrubber` (live drag fast-path), `camera`, `filter`, `ui`, `runtime`, `status`.
- **Physics:** `VerletEngine` models every unordered pair `(i, j)` as a spring (`score > 0`: rest length `lerp(maxLen, minLen, score)`, stiffness `0.01`; `score = 0`: rest length `1.5 * maxLen`, stiffness `0.001`; `maxLen = max(240, 14 * N)`). Forces accumulate simultaneously into scratch buffers (`dxAcc`/`dyAcc`), clamped to `40px/tick`, scaled for `N > 100` (`min(1, 1.5 / (N * 0.01))`), and cooled by `alpha *= 0.982` until `alpha < 0.01 → 0` (sleep).
- **Demand-driven loop:** `CanvasController` runs `requestAnimationFrame` only while physics is awake, Spotlight auto-tour is running, a camera tween is active, or hover/focus fade is easing (`0%` idle CPU). Physics advances on a 60 Hz fixed timestep (`max 2 substeps/frame`).
- **Visual parity:** `visuals.js` owns node color resolution, diameters, edge weights, font stack, Light/Twilight tokens, and focus-keep neighborhood masks so Canvas2D, SVG export, PNG export, and sidebar stay identical.
- **Undo / Redo:** `HistoryStack` (max `40` compact timestamp-free JSON snapshots, deduplicated, 700 ms coalescing per score pair / shake). Restores document content and coordinates while preserving active `view` and camera. When physics cools to sleep at history tip, `onPhysicsSettled()` updates the tip snapshot in place.

---

## 3. Canonical Data Model & Invariants

### Document (`doc`)
| Field | Type | Notes |
|---|---|---|
| `schemaVersion` | `number` | Currently `1` (`APP_CONFIG.schemaVersion`) |
| `title` | `string` | Matrix prompt / header cell `A1` |
| `sourceFileName` | `string` | Active filename (`Untitled` or canonical name) |
| `symmetryMode` | `'average' \| 'max' \| 'upper'` | Active pair-resolution rule |
| `isAsymmetric` | `boolean` | True if imported `max(\|a - b\|) > 1e-4` |
| `rawMatrix` | `number[] \| null` | `N×N` flat matrix; cleared to `null` on reload or any node/score edit |
| `importMeta` | `{ format, trimmedRows, scale }?` | Present on CSV/TSV/XLSX import (`format: 'matrix' \| 'edge-list'`) |
| `nodes` | `Node[]` | Length `>= 2`; inline editor adds capped at `30` (`APP_CONFIG.maxInlineEditorItems`) |
| `edges` | `Edge[]` | Canonical upper-triangle length `N*(N-1)/2` (`i < j`, `score ∈ [0, 1]`) |
| `view` | `ViewState` | Normalized persisted view & camera settings |
| *Derived* | `activeEdges`, `drawOrder`, `minMetric`, `maxMetric` | Recomputed by `computeGraphMetrics()`; not serialized |

### Node & Edge
- **Persisted Node:** `{ id: string, label: string (<=64 chars), x: number, y: number, locked: boolean, customColor: string | null }`
- **Derived Node:** `degree` (count of `score > 0` links), `strength` (`1 + Σ score`), `importance` (`degree * strength`), `importanceNorm` (`[0, 1]`), `autoDiameter` (`[minNodeSize, 120]`), `autoColor` (ramp sampled at `importanceNorm^0.7`), `autoRgb`, `customRgb`, `links` (sorted descending by `score`).
- **Edge:** `{ i: number, j: number, score: number }` (serialized sparsely as `[i, j, score]` for `score > 0` only).

### ViewState & Invariants (`normalizeViewState`)
| Field | Default | Constraint / Invariant |
|---|---|---|
| `edgeLower`, `edgeUpper` | `0.0`, `1.0` | Clamped `[0, 1]`; `edgeLower <= edgeUpper` |
| `showNodes`, `showEdges`, `showLabels`, `showColors` | `true` | Boolean |
| `uniformSize`, `twilight` | `false` | Boolean |
| `pinnedOnly` | `false` | Forced `false` when zero nodes have `locked === true` |
| `minNodeSize`, `maxNodeSize` | `12`, `120` | Integers clamped `[6, 48]` and `[minNodeSize, 240]` |
| `zoom` | `1.0` | Clamped `[0.12, 6.0]` |
| `xpan`, `ypan` | `0.0`, `0.0` | Finite numbers (screen px offset from viewport center) |

### Ephemeral Workspace State (`WorkspaceStore`)
- **`ui`:** `{ sidebarOpen, scoresOpen, controlsVisible, helpOpen }`
- **`runtime`:** `{ draggingIndex, hoveredIndex, animating, animateIndex, editorFocusIndex, editorPairIndex, popoverNodeIndex, movedWhilePinned: Set, visibleMask: Uint8Array | null }`
- **Visibility rule:** `visibleMask` (`null` fast-path when unfiltered) intersects `pinnedOnly` (if active) and case-insensitive substring `query` on `node.label`. Shared identically across Canvas, hit-testing, Spotlight, Sidebar, Scrubber histogram, and SVG/PNG export.

---

## 4. Codebase Inventory

Files listed in `build.py` topological order, followed by shell, build, test, and site assets.

| Path | Role | Key Exports / Responsibilities |
|---|---|---|
| `App/src/config.js` | Constants | `APP_CONFIG`, `PALETTE`, `NODE_COLOR_RAMP`, `NODE_COLOR_SWATCHES`, `PHYSICS_DEFAULTS` |
| `App/src/visuals.js` | Shared visual encoding | `hexToRgb`, `lerpHex`, `sampleColorRamp`, `getNodeHex`, `getNodeRgb`, `getNodeDiameter`, `scoreToEdgeWeight`, `NODE_LABEL_FONT_FAMILY`, `getThemeVisuals`, `hasVisiblePinnedNode`, `fillFocusKeepMask` |
| `App/src/sample-data.js` | Bundled datasets | `STARTER_DATASET_CSV` (30 items), `SAMPLE_DATASET_CSV` (32 items), `BLANK_TEMPLATE_CSV` (4 items) |
| `App/src/csv.js` | Delimited matrix/edge-list codec | `parseDelimited`, `isEdgeListGrid`, `buildMatrixFromGrid`, `parseMatrixText`, `resolveSymmetricEdges`, `serializeMatrixToCsv` |
| `App/src/xlsx.js` | Zero-dep OOXML codec | `parseXlsxWorkbook`, `selectMatrixSheet`, `buildXlsxWorkbookBytes` (native `CompressionStream`/`DecompressionStream` + ZIP/XML) |
| `App/src/document.js` | Document model & queries | `normalizeViewState`, `upperTriangleIndex`, `createDocumentFromMatrixText`, `createDocumentFromMatrixGrid`, `createBlankDocument`, `applySymmetryMode`, `serializeDocument`, `deserializeDocument`, `computeVisibleMask`, `buildInspectorModel`, `computeEdgeHistogram`, `getEdgeScore`, `setEdgeScore`, `addNode`, `removeNode`, `renameNode`, `setNodeColor` |
| `App/src/physics.js` | Force layout & shake | `VerletEngine`, `ShakeDetector` |
| `App/src/history.js` | Snapshot undo/redo | `HistoryStack` |
| `App/src/store.js` | Workspace state & commands | `WorkspaceStore` (state, save-version guards, invariants, command methods, history integration) |
| `App/src/file-io.js` | Local file I/O & recovery | Filename helpers (`classifyLocalFileKind`, `displayFileStem`, `isUntitledFileName`, `sanitizeProjectFilename`, `suggestProjectFilename`), `supportsInPlaceSaving`, `openLocalFile`, `saveProjectInPlace`, `downloadProjectFile`, `downloadBlob`, `clearActiveHandle`, `suggestSaveName`, `writeRecoverySnapshot`, `readRecoverySnapshot` |
| `App/src/renderer.js` | Canvas2D renderer | `computeFitView`, `CanvasRenderer` (HiDPI draw, 16-bucket neutral edges, focus dim, label de-collision at `>40` visible, hit-test) |
| `App/src/exporter.js` | Export generators | `computeFigureFrame`, `buildSvgString`, `exportSvg`, `exportPng`, `exportCsv`, `exportXlsx`, `exportBlankTemplateCsv` |
| `App/src/sound.js` | Audio feedback | `BELL_PENTATONIC_HZ`, `importanceToBellFreq`, `SpotlightBell` (Web Audio pentatonic chime) |
| `App/src/canvas-controller.js` | Canvas gestures & rAF loop | `classifyWheelEvent`, `nextSpotlightTourStep`, `CanvasController` (pointer/pinch/wheel state machine, 60 Hz physics loop, ping-pong Spotlight, hover/dim easing, Fit tween, load spiral-bloom) |
| `App/src/inspector.js` | Sidebar & score table | `sanitizeMatrixScoreInput`, `InspectorPanel` (filter, stable-order rows, `<=30` score matrix, keyboard cell nav, inline add/rename/delete) |
| `App/src/dialogs.js` | Modal dialogs | `StudioDialogs` (2/3-way confirm, Save As / Rename filename prompt, Excel multi-sheet picker) |
| `App/src/session.js` | File/import orchestration | `SessionController` (unsaved-changes guard, scale-normalization prompt, serialized save lock, open/drop/paste/rename/starter flows) |
| `App/src/widgets.js` | Self-contained widgets | `LinkScrubber` (dual-handle range + 16-bin histogram), `NodePopover` (rename, color swatches, pin) |
| `App/src/chrome.js` | App chrome & hotkeys | `ChromeController` (top/bottom bars, File/Export menus, Help/Settings strip, whisper line, inline filename edit, file drop/paste, OS-aware shortcuts) |
| `App/src/main.js` | Composition root | Wires all controllers, debounced `sessionStorage` recovery, `pagehide`/`beforeunload` hooks |
| `App/src/template.html` | HTML shell | CSP meta, DOM skeleton, `<!-- INLINE_CSS -->` / `<!-- INLINE_JS -->` placeholders |
| `App/src/styles.css` | Styles | Light & `body.twilight` CSS custom properties, layout, controls, `@media print` |
| `App/build.py` | Single-file assembler | Produces `App/dist/nodal.html` |
| `App/dist/nodal.html` | Built artifact | Standalone zero-dependency HTML bundle |
| `App/tests/core.test.mjs` | Unit tests | 32 tests covering codecs, document, physics, store, file-io, renderer, exporter, sound, widgets |
| `App/site/` | Static marketing site | `index.html`, `backstory.html`, `site.css`, `README.md` (GitHub Pages landing; not bundled into `nodal.html`) |

---

## 5. Expected Inputs

### 5.1 File & Data Inputs

| Input | Entry Points | Accepted Format & Behavior | Undefined / Incomplete |
|---|---|---|---|
| **Nodal project** (`.nodal`, `.nodal.json`, `.json`) | File → Open (`Cmd/Ctrl+O`), Drop | UTF-8 JSON with `nodes` (`>= 2`), sparse `edges`, `view`. Rebuilds all-pairs edges (missing → `0`), loads sleeping (`alpha = 0`) if all `(x, y)` finite, clears dirty. Retains writable file handle on Open in secure context. | • `schemaVersion` migration / version mismatch handling: **UNDEFINED**<br>• Max file size / max node count: **UNDEFINED**<br>• Duplicate node IDs or invalid `customColor` values: **UNDEFINED**<br>• Mixed finite / `NaN` node coordinates: **UNDEFINED**<br>• Multi-file drop (only `files[0]` read): **UNDEFINED** |
| **CSV / TSV table** (`.csv`, `.tsv`, `.txt`) | File → Open, Drop, Paste (`Cmd/Ctrl+V` outside editable inputs) | RFC-4180 quotes, UTF-8 BOM stripped, CRLF/LF/CR, auto-detected `,` or `\t` delimiter. Supports:<br>1. Square matrix (`A1` title, row/col labels, diagonal ignored, trailing summary rows trimmed).<br>2. 2-col unweighted (`score = 1`) or 3-col weighted edge list (auto-detected, single-direction mirrored).<br>Scores `> 1` trigger Normalize (`÷ maxRaw`) / Clamp / Cancel modal. Asymmetry `> 1e-4` enables `symmetryMode` selector. Warm-starts physics & marks dirty. | • Negative / signed scores (currently clamped to `0` silently): **UNDEFINED**<br>• Duplicate labels in matrix or duplicate `(A, B)` rows in edge list: **UNDEFINED**<br>• Semicolon-delimited CSV (locale variants): **UNDEFINED**<br>• Non-UTF-8 encodings: **UNDEFINED**<br>• Feedback when clipboard paste fails table validation or is `< 5` chars: **UNDEFINED**<br>• Preserving `rawMatrix` across saves/edits for later `symmetryMode` changes: **UNDEFINED** |
| **Excel workbook** (`.xlsx`) | File → Open, Drop | Standard unencrypted non-ZIP64 OOXML (`STORE` or `DEFLATE`). Reads `sharedStrings`, `inlineStr`, numbers, booleans; strips `<rPh>`. Auto-selects single sheet or sheet named `Matrix`; otherwise opens sheet picker. Feeds selected grid into CSV matrix/edge-list pipeline. `.xls` and encrypted OLE2 rejected with error whisper. | • Formula cells lacking cached `<v>` value: **UNDEFINED**<br>• Merged cells, hidden sheets/rows/cols, or tables not anchored at `A1`: **UNDEFINED**<br>• Re-importing `Items` sheet metadata (`Pinned`, `Custom Color`) on round-trip: **UNDEFINED**<br>• ZIP64 `.xlsx`, `.ods`, `.numbers`: **UNDEFINED** |
| **Starters / New** | Opening window, File → New, File → Example files | Blank 3-item doc (`Untitled`, opens Sidebar + Scores), `Kitchen Staples.csv` (30 items), `Shop.csv` (32 items). | • Custom template / initial item count on New: **UNDEFINED** |
| **Session recovery** | Page reload | Reads `sessionStorage['nodal:recovery:v1']` (12 h TTL) and restores document, filename, and dirty flag. | • Quota-exceeded fallback for large graphs: **UNDEFINED**<br>• Explicit discard-recovery control: **UNDEFINED**<br>• Multi-tab sync / recovery: **UNDEFINED** |

### 5.2 Interactive User Inputs

| Surface | Gestures / Controls | Action | Undefined / Incomplete |
|---|---|---|---|
| **Canvas** | Hover (`45 ms` grace), Drag node, `Shift`+Click/Drag node, Dbl-click node, Right-click node, Drag empty space (pan + quick back-and-forth shake), Wheel/trackpad (`classifyWheelEvent`), 2-finger touch pinch, `Space`+Drag | Soft hover preview, move/pin node, toggle pin, open `NodePopover`, pan / snow-globe `shakeGraph()`, zoom/pan. | • Touch equivalents for right-click popover & dbl-click pin: **UNDEFINED**<br>• Multi-select / marquee / group drag: **UNDEFINED**<br>• Direct canvas node/edge creation: **UNDEFINED**<br>• Canvas keyboard node navigation (a11y): **UNDEFINED** |
| **Sidebar & Score Table** | Search input, Row dbl-click / `Shift`+Click, Row right-click, `Scores ▸`, `Unpin all`, Cell input (`[0, 1]`, `<= 3` decimals, Arrow/Enter nav), `+ Add item…` (`N < 30`, unfiltered), `×` delete (`N > 2`) | Filter map & rows, pin, open popover, toggle score columns (`<= 30` visible rows), live-edit symmetric scores, add/remove items. | • Editing scores for `> 30` unfiltered items: **UNDEFINED**<br>• Editing `doc.title` (prompt) in-app: **UNDEFINED**<br>• Reordering items or sorting rows/columns: **UNDEFINED** |
| **NodePopover** | Label input (live preview, `Enter` commit, `Esc` revert), 9 color swatches + `Auto`, `Pin/Unpin`, `Done` | Rename node, set/clear `customColor`, toggle pin. | • Arbitrary hex / custom color picker: **UNDEFINED** |
| **LinkScrubber** | Drag low/high handles or band, click track, focused handle Arrow / `Shift`+Arrow / `Home` / `End` | Update `[edgeLower, edgeUpper]` (live fast-path on drag, commit on release). | • Numeric text entry for exact thresholds: **UNDEFINED** |
| **Chrome & Settings** | File menu (incl. `Example files` submenu), Export menu, Top-bar filename dbl-click, Symmetry select, `Nodes`/`Links`/`Labels`/`Pinned Only` checkboxes, `Unpin all`, `Fit`, `Bell` mute, Help bar `Min node` (`6..48px`) & `Max node` (`24..240px`) + Reset | File lifecycle, exports, view toggles, camera fit, Spotlight audio mute, node size range, bundled example loading. | • Persisting user preferences (theme, bell mute, open panels) across sessions: **UNDEFINED** |
| **Keyboard** | `Cmd/Ctrl+O`, `S`, `Shift+S`, `Z`, `Shift+Z`/`Y`; `Esc`; `Space` (pan); `T` (table), `D` (sidebar), `N`/`E`/`L`/`I`/`C`/`M`/`V`/`B` (view/bar toggles), `H`/`?` (help), `A` (Spotlight tour), `←/→` (step Spotlight), `↑/↓` (zoom), `=`/`+` (fit) | Global shortcuts (suppressed inside modals/text inputs; bare keys suppressed on focused `<select>`/sliders). | • Custom keybinding configuration: **UNDEFINED** |

---

## 6. Expected Outputs

| Output | Trigger | Produced Artifact / Behavior | Undefined / Incomplete |
|---|---|---|---|
| **Nodal project file** (`.nodal`) | File → Save / Save As / Download a Copy, `Cmd/Ctrl+S`, `Cmd/Ctrl+Shift+S` | UTF-8 pretty JSON (`schemaVersion`, `app`, `savedAt`, `title`, `sourceFileName`, `symmetryMode`, `isAsymmetric`, `nodes`, sparse active `edges`, `view`). Uses File System Access API in-place write when `supportsInPlaceSaving` (secure top-level context); falls back to browser download + Name dialog otherwise. Serialized save lock + `docGeneration`/`editVersion` guards prevent stale commits. | • Persisting `rawMatrix` for asymmetric files: **UNDEFINED**<br>• External disk-modification conflict detection: **UNDEFINED**<br>• In-place OS file rename (currently Save As to new file): **UNDEFINED**<br>• Auto-save to disk handle: **UNDEFINED**<br>• Distinct UI feedback for true disk write vs browser download: **UNDEFINED** |
| **Excel workbook** (`.xlsx`) | Export → Excel | 2-sheet OOXML download (`Matrix`: full symmetric `N×N` numeric grid, frozen `B2`; `Items`: per-item `Degree`, `Total Strength`, `Importance`, `Pinned`, `Custom Color`). | • Exporting active filtered subset (`visibleMask` / scrubber range): **UNDEFINED**<br>• Exporting layout `(x, y)` or view settings: **UNDEFINED** |
| **CSV table & template** (`.csv`) | Export → CSV Table / Blank CSV Template | Full symmetric RFC-4180 CSV (diagonal `1`, 4-decimal scores); or `nodal-template.csv` (4-item sample). | • Edge-list CSV export: **UNDEFINED**<br>• Filtered-subset CSV export: **UNDEFINED** |
| **Vector SVG** (`.svg`) | Export → SVG | Standalone XML SVG, tightly figure-framed (`computeFigureFrame`, ignores UI insets), honoring `visibleMask`, edge range, theme (Light solid / Twilight gradient), visibility toggles, colors, sizing, and pinned focus dim. | • Configurable dimensions / aspect ratio / transparent background: **UNDEFINED**<br>• Label de-collision parity with Canvas (`> 40` visible): **UNDEFINED**<br>• Exporting Spotlight or hover state: **UNDEFINED** |
| **Raster PNG** (`.png`) | Export → PNG | Offscreen HiDPI canvas (`dpr <= 2.5`) rendered with `computeFigureFrame` and downloaded via `toBlob('image/png')`. | • Configurable resolution / scale / transparent background: **UNDEFINED**<br>• Error handling if `toBlob` returns `null`: **UNDEFINED** |
| **Print / PDF** | Export → Print / Save PDF (`Cmd/Ctrl+P`) | `window.print()`; `@media print` hides all chrome and expands `#graph-canvas` to `100vw × 100vh`. | • Dedicated print-page refit / vector print path: **UNDEFINED** |
| **Live Canvas, Status & Audio** | Continuous / reactive | Canvas2D viewport (`CanvasRenderer`), top-bar status + hover/Spotlight readout, transient/persistent whisper notices (`role="status"`), and Web Audio `SpotlightBell` chime on auto-tour steps (silent on manual `←/→`). | • Machine-readable status/event hooks or embed API: **UNDEFINED** |
