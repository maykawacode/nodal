# Nodal — System & Developer Reference

> **Status:** Living system specification and codebase inventory. Items marked **UNDEFINED** are intentionally left open to be specified later.

## 1. System Overview

**Nodal** (`v0.3.0`) is a zero-dependency, local-first browser SPA for force-directed exploration and inline authoring of directed and symmetric item-relationship networks (scores in `[0, 1]`).

- **Runtime:** Vanilla ES modules in `src/`, assembled by `build.py` into a single standalone file (`dist/nodal.html`) runnable via `file://` or HTTP(S).
- **Security / Network:** CSP-locked (`default-src 'none'; connect-src 'none'`). Zero network calls, telemetry, or external assets.
- [Build and test instructions](README.md#build-and-test) include the optional tuning panels. The assembler strips module syntax, checks for naming collisions and embeds CSS and JavaScript in the HTML.

---

## 2. Architecture & Data Flow

```text
Inputs (File / Drop / Paste / Starter / Session Recovery)
  │
  ▼
Codecs & Parsing (file-io.js, xlsx.js, csv.js, project-codec.js) ──▶ buildMatrixFromGrid() / deserializeDocument()
  │
  ▼
Document & Metrics (document.js, graph.js) ──▶ Canonical Document + activeEdges + drawOrder + InspectorModel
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

- **Edits** go through `WorkspaceStore`. It emits events for the inspector, chrome and canvas. `SessionController` owns the writable file handle and checks document identity and edit version when a save completes.
- **Layout** uses a spring for every pair, including weak springs at zero strength. See `PHYSICS_DEFAULTS` in `config.js`. Reset tries layouts in a separate solver, yields between batches and discards stale results.
- **Animation** runs on demand. `CanvasController` advances physics at 60 Hz with up to two steps per frame. Spotlight schedules each step with a timer. A settled scene sleeps between updates. Fresh imports follow the expanding layout until it settles or the user moves the camera.
- **Painting** uses `CanvasRenderer` for the screen, PNG and SVG. `EdgePainter` handles strokes and direction marks. `visuals.js` holds the shared style and visibility rules. Exports fit the visible network independently of the on-screen camera and omit transient focus such as hover.
- **History** holds up to 40 compact snapshots. Undo and redo preserve the current view and camera. When layout settles at the history tip, the store updates that snapshot in place.

---

## 3. Canonical Data Model & Invariants

### Document (`doc`)
| Field | Type | Notes |
|---|---|---|
| `schemaVersion` | `number` | Currently `2` (`APP_CONFIG.schemaVersion`) |
| `title` | `string` | Matrix prompt / header cell `A1` |
| `sourceFileName` | `string` | Active filename (`Untitled` or canonical name; OS filename is source of truth, not embedded in v2 JSON) |
| `mode` | `'1-mode' \| '2-mode'` | Network mode (`'1-mode'` default; `'2-mode'` reserved for two-set tables) |
| `symmetryMode` | `'average' \| 'max' \| 'upper'` | Active pair-resolution rule |
| `isAsymmetric` | `boolean` | True if imported `max(\|a - b\|) > 1e-4` |
| `importMeta` | `{ format, trimmedRows, scale }?` | Present on CSV/TSV/XLSX import (`format: 'matrix' \| 'edge-list'`) |
| `sets`, `collections`, `meta` | optional | Extensible document metadata preserved losslessly in `.nodal` v2 |
| `nodes` | `Node[]` | Length `>= 2`; inline editor adds capped at `30` (`APP_CONFIG.maxInlineEditorItems`) |
| `edges` | `Edge[]` | Canonical upper-triangle length `N*(N-1)/2` (`i < j`, `score ∈ [0, 1]`) |
| `view` | `ViewState` | Normalized persisted view & camera settings |
| *Derived* | `activeEdges`, `drawOrder`, `minMetric`, `maxMetric` | Recomputed by `computeGraphMetrics()`; not serialized |

### Node & Edge
- **Persisted Node:** `{ id: string, label: string (<=64 chars), x: number, y: number, locked: boolean, customColor: string | null, set?: string, tags?: string[], attrs?: Record<string, any> }`
- **Derived Node:** `degree` (count of active pairs), `inDegree`, `outDegree`, `strength` (`1 + Σ score`), `importance` (`degree * strength`), `importanceNorm` (`[0, 1]`), `autoDiameter` (`[minNodeSize, 120]`), `autoColor` (ramp sampled at `importanceNorm^0.7`), `autoRgb`, `customRgb`, `links` (strongest direction first).
- Each unordered pair holds `ab`, `ba`, a shared `label`, optional `tags`/`attrs`/`dirMeta` (per-direction metadata), and a derived spring `score`. The `.nodal` v2 codec stores compact columnar tables (`{ cols, rows }`) with string node IDs and directed edge rows (`from, to, w, dir?, label?, tags?, ...extra`), omitting default view flags and empty pairs while transparently migrating legacy v1 files. Adjacency lists point to active pairs.
- `store.doc` is committed. `store.displayDoc` includes any open preview. Save, recovery and undo read committed data. Previewing a score leaves springs alone until commit.

### ViewState & Invariants (`normalizeViewState`)
| Field | Default | Constraint / Invariant |
|---|---|---|
| `edgeLower`, `edgeUpper` | `0.0`, `1.0` | Clamped `[0, 1]`; `edgeLower <= edgeUpper` |
| `showNodes`, `showEdges`, `showLabels`, `showColors`, `showEdgeLabels`, `showDirection` | `true` | Boolean |
| `uniformSize`, `twilight` | `false` | Boolean |
| `filters.pinnedNodes` (mirrored as `pinnedOnly` for older files) | `false` | Forced `false` when zero nodes have `locked === true` |
| `minNodeSize`, `maxNodeSize` | `12`, `120` | Integers clamped `[6, 48]` and `[minNodeSize, 240]` |
| `zoom` | `1.0` | Clamped to `MIN_ZOOM` and `MAX_ZOOM` from `config.js` |
| `xpan`, `ypan` | `0.0`, `0.0` | Finite numbers (screen px offset from viewport center) |

### Ephemeral Workspace State (`WorkspaceStore`)
- **`ui`:** `{ sidebarOpen, scoresOpen, controlsVisible, helpOpen }`
- **`runtime`:** `{ draggingIndex, hoveredIndex, animating, animateIndex, editorFocusIndex, editorPairIndex, popoverNodeIndex, popoverEdge, movedWhilePinned: Set, visibleMask: Uint8Array | null }`
- **Visibility rule:** `visibleMask` (`null` fast-path when unfiltered) intersects every active filter's item rule (`GRAPH_FILTERS` in `visuals.js`) and case-insensitive substring `query` on `node.label`. Shared identically across Canvas, hit-testing, Spotlight, Sidebar, Scrubber histogram, and SVG/PNG export.
- **Pinned only:** hides what pinning would dim. It shows pinned items plus the items they link to within Link strength and the other filters, and only the links that touch a pinned item. On the graph, the Spotlight item or the item being pointed at or dragged acts as pinned while held: all its links show (`activeIdx`, passed by the renderer only) and the hidden items they reach come back, fading in with a hover (`revealMask` from `buildInspectorModel`, the visibility without Pinned only, so search still applies). Link strength and Show Directed only always apply. While the Link strength scrubber is dragged, linked items update on release.

---

## 4. Codebase Inventory

Files listed in `build.py` topological order, followed by shell, build, test, and site assets.

| Path | Role | Key Exports / Responsibilities |
|---|---|---|
| `App/src/config.js` | Constants | `APP_CONFIG`, `MIN_ZOOM`/`MAX_ZOOM`, `FIT_VIEW_DEFAULTS`, `CHROME_SIZE_PX` (must match `styles.css`; test-enforced), `PALETTE` (canvas colors must match `styles.css`, test-enforced; colors-off gray per mode), `NODE_COLOR_RAMP`, `NODE_COLOR_SWATCHES`, `PHYSICS_DEFAULTS` |
| `App/src/visuals.js` | Shared visual encoding | `hexToRgb`, `lerpHex`, `sampleColorRamp`, `getNodeHex`, `getNodeRgb`, `getNodeDiameter`, `scoreToEdgeWeight`, `NODE_LABEL_FONT_FAMILY`, `getThemeVisuals`, `hasVisiblePinnedNode`, `fillFocusKeepMask` |
| `App/src/sample-data.js` | Bundled datasets | `KITCHEN_DIRECTED_CSV` (30 items), `MOVIES_8090_CSV` (100 items, generated by `App/tools/movies_dataset.py`) |
| `App/src/csv.js` | Delimited matrix/edge-list codec | `parseDelimited`, `isEdgeListGrid`, `buildMatrixFromGrid`, `parseMatrixText`, `resolveSymmetricEdges`, `serializeMatrixToCsv` |
| `App/src/xlsx.js` | Zero-dep OOXML codec | `parseXlsxWorkbook`, `selectMatrixSheet`, `buildXlsxWorkbookBytes` (native `CompressionStream`/`DecompressionStream` + ZIP/XML) |
| `App/src/graph.js` | Derived data | Metrics, view normalization, visibility, histogram and inspector queries |
| `App/src/document.js` | Model | Creation, pair lookup, directional edits and node operations |
| `App/src/project-codec.js` | Project format | Read and write project and history snapshots |
| `App/src/physics.js` | Force layout & shake | `VerletEngine`, `ShakeDetector` |
| `App/src/history.js` | Snapshot undo/redo | `HistoryStack` |
| `App/src/store.js` | Workspace state & commands | `WorkspaceStore` (state, save-version guards, invariants, command methods, history integration) |
| `App/src/file-io.js` | Local file I/O & recovery | Filename helpers (`classifyLocalFileKind`, `displayFileStem`, `isUntitledFileName`, `sanitizeProjectFilename`, `suggestProjectFilename`), `detectInPlaceSaving()`, `openLocalFile`, `saveProjectInPlace`, `downloadProjectFile`, `downloadBlob`, `writeRecoverySnapshot`, `readRecoverySnapshot` |
| `App/src/edge-painter.js` | Link drawing | Strokes, gradients, direction marks and offscreen checks |
| `App/src/label-layout.js` | Label placement | `LabelBoxes` (per-frame box registry, overlap and free-room queries), `layoutNodeLabels` (node labels reserve a `LABEL_MIN_CHARS` stub in importance order, then extend right and truncate with `…` before the next stub; priority labels stay full; over 40 visible items a colliding stub hides its label, at 40 or fewer nothing hides). Link labels: `linkLabelSpanChars` (fit between the circles, capped at `edgeLabelMaxChars`, hidden below `LABEL_MIN_CHARS`) and `placeCenteredLabel` (a blocked label shrinks centered, keeping at least `edgeLabelMinKeep` = 75% of its text, else hides); stronger links place first within each focus tier. All label sizing uses `LABEL_CHAR_WIDTH_EM`. Pure geometry shared by map, SVG and print |
| `App/src/renderer.js` | Shared renderer | Camera fit, hit testing, focus, nodes; draws labels placed by `label-layout.js`. Node and link labels share one halo (`strokeLabelHalo`, width `LABEL_HALO_WIDTH_PX` in both modes); each mode's label text, halo color and strength, and pill colors live in its `getThemeVisuals` theme. Node halos all draw before any node text, so no halo covers a neighbor. Tests hold every label to a 4.5:1 contrast floor in both modes and keep the canvas colors in `config.js` equal to `styles.css` |
| `App/src/exporter.js` | Export generators | `computeFigureFrame`, `buildSvgString`, `buildPrintCanvas` (600 DPI print sheet), `exportSvg`, `exportPng`, `exportCsvBundle` (Matrix/Links/Items `.zip`), `exportXlsx` |
| `App/src/sound.js` | Audio feedback | `BELL_PENTATONIC_HZ`, `importanceToBellFreq`, `SpotlightBell` (Web Audio pentatonic chime) |
| `App/src/canvas-controller.js` | Canvas gestures & rAF loop | `classifyWheelEvent`, `nextSpotlightTourStep`, `CanvasController` (pointer/pinch/wheel state machine, 60 Hz physics loop, ping-pong Spotlight, hover/dim easing, Fit tween, load spiral-bloom) |
| `App/src/score-editor.js` | Score editing | Selection, keyboard navigation, cell and formula input |
| `App/src/inspector.js` | Sidebar & score table | `InspectorPanel` (filter, stable-order rows, `<=30` score matrix, inline add/rename/delete) |
| `App/src/dialogs.js` | Modal dialogs | `StudioDialogs` (1/2/3-way confirm and notice, Save As filename prompt, Excel multi-sheet picker) |
| `App/src/session.js` | File/import orchestration | `SessionController` (unsaved-changes guard, scale-normalization prompt, serialized save lock, open/drop/paste/rename/starter flows) |
| `App/src/widgets.js` | Self-contained widgets | `LinkScrubber` (dual-handle range + 16-bin histogram), `NodePopover` (rename, color swatches, pin), `EdgePopover` (scores and relationship label) |
| `App/src/chrome.js` | App chrome & hotkeys | `ChromeController` (top/bottom bars, File/Export menus, Help/Settings strip, whisper line, inline filename edit, file drop/paste, OS-aware shortcuts) |
| `App/src/dev-visuals-panel.js`, `App/src/dev-edge-panel.js` | Optional tools | Visual tuning in the `--dev` build |
| `App/src/main.js` | Composition root | Wires all controllers, debounced `sessionStorage` recovery, `pagehide`/`beforeunload` hooks |
| `App/src/template.html` | HTML shell | CSP meta, DOM skeleton, `<!-- INLINE_CSS -->` / `<!-- INLINE_JS -->` placeholders |
| `App/src/styles.css` | Styles | Light & `body.twilight` CSS custom properties, layout, controls, `@media print` |
| `App/build.py` | Single-file assembler | Produces `App/dist/nodal.html` |
| `App/dist/nodal.html` | Built artifact | Standalone zero-dependency HTML bundle |
| `App/tests/fixtures/shop.xlsx` | Excel fixture | Real Excel-authored workbook (from `Project Demo/Shop.xlsx`, thumbnail removed) — the only test of Excel's shared-strings layout |
| `App/tests/core.test.mjs` | Unit tests | Tests covering codecs, document, physics, store, file-io, renderer, exporter, sound, widgets. Self-contained: reads nothing outside `App/`. Each test builds its data inline (`matrixCsv`, `itemLabels`); large-graph tests generate a seeded 200-item graph (`LARGE_GRAPH_ITEMS`, a test size, not an import cap); app limits and sizes come from the app's own constants (`APP_CONFIG.maxInlineEditorItems`, `MAX_ZOOM`, `FIT_VIEW_DEFAULTS`, `CHROME_SIZE_PX`, `MAX_LOCAL_FILE_MB`, `PRINT_FALLBACK_LONG_EDGE_PX`), never copied numbers |
| `App/site/` | Static marketing site | `index.html`, `site.css`, `demo.js` (generated by `build.py` from `src/site-demo.js`: the live demo drawn with the app's own renderer and physics), `README.md` (GitHub Pages landing; not bundled into `nodal.html`) |

---

## 5. Expected Inputs

### 5.1 File & Data Inputs

| Input | Entry Points | Accepted Format & Behavior | Undefined / Incomplete |
|---|---|---|---|
| **Nodal project** (`.nodal`, `.nodal.json`, `.json`) | File → Open (`Cmd/Ctrl+O`), Drop | Compact columnar UTF-8 JSON v2 (`format: "nodal"`, `v: 2`, `nodes`/`edges` tables with string IDs, directed edge rows, `tags`, custom columns, compact `view` diff), with seamless migration for legacy v1 files and clear rejection of unsupported future versions (`v > 2`). Rebuilds all-pairs edges (missing → `0`), loads sleeping (`alpha = 0`) if all `(x, y)` finite, clears dirty. The session adopts a writable handle only after a successful native Open or Save. Dropped documents and recovered sessions have no handle. | • Max file size / max node count: **UNDEFINED**<br>• Invalid `customColor` values: **UNDEFINED**<br>• Mixed finite / `NaN` node coordinates: **UNDEFINED**<br>• Multi-file drop (only `files[0]` read): **UNDEFINED** |
| **CSV / TSV table** (`.csv`, `.tsv`, `.txt`) | File → Open, Drop, Paste (`Cmd/Ctrl+V` outside editable inputs) | RFC-4180 quotes, UTF-8 BOM stripped, CRLF/LF/CR, auto-detected `,`, `;`, or `\t` delimiter. Supports:<br>1. Square matrix (`A1` title, row/col labels, diagonal ignored, trailing summary rows trimmed).<br>2. 2+ column edge list (unweighted 2-col, weighted 3-col, 4-col directed/labeled, or rich named headers `From, To, Weight, Directed, Label, Tags, ...extra`).<br>Scores `> 1` trigger Normalize (`÷ maxRaw`) / Clamp / Cancel modal; negative scores clamp to `0` with a whisper notice. Warm-starts physics & marks dirty. | • Duplicate labels in matrix or duplicate `(A, B)` rows in edge list: **UNDEFINED**<br>• Non-UTF-8 encodings: **UNDEFINED**<br>• Rectangular two-mode (`m × n`) tables: **UNDEFINED** |
| **Excel workbook** (`.xlsx`) | File → Open, Drop | Standard unencrypted non-ZIP64 OOXML (`STORE` or `DEFLATE`). Reads `sharedStrings`, `inlineStr`, numbers, booleans; strips `<rPh>`. Auto-selects single sheet, `Matrix`, or `Links`/`Edges`; otherwise opens sheet picker. Automatically overlays companion `Links` (edge labels, tags, custom cols, per-direction metadata) and `Items` (pins, custom colors, sets, tags, custom cols, isolated items). `.xls` and encrypted OLE2 rejected with error whisper. | • Formula cells lacking cached `<v>` value: **UNDEFINED**<br>• Merged cells, hidden sheets/rows/cols, or tables not anchored at `A1`: **UNDEFINED**<br>• ZIP64 `.xlsx`, `.ods`, `.numbers`: **UNDEFINED** |
| **Starters / New** | Opening window, File → New, File → Example files | Blank 3-item doc (`Untitled`, opens Sidebar + Scores), Kitchen Staples (30 items, subtitle "used together often") and Favorite Movies (100 items, subtitle "commonalities in type and actors"). Example subtitles are `*_SUBTITLE` constants in `App/src/sample-data.js`, applied by `loadExample`. | • Custom template / initial item count on New: **UNDEFINED** |
| **Session recovery** | Page reload | Reads `sessionStorage['nodal:recovery:v1']` (12 h TTL) and restores document, filename, and dirty flag. | • Quota-exceeded fallback for large graphs: **UNDEFINED**<br>• Explicit discard-recovery control: **UNDEFINED**<br>• Multi-tab sync / recovery: **UNDEFINED** |

### 5.2 Interactive User Inputs

| Surface | Gestures / Controls | Action | Undefined / Incomplete |
|---|---|---|---|
| **Canvas** | Hover (`20 ms` grace), Drag node, `Shift`+Click/Drag node, Dbl-click node, Right-click node, Drag empty space (pan + quick back-and-forth shake), Wheel/trackpad (`classifyWheelEvent`), 2-finger touch pinch, `Space`+Drag | Soft hover preview, move/pin node, toggle pin, open `NodePopover`, pan / snow-globe `shakeGraph()`, zoom/pan. | • Touch equivalents for right-click popover & dbl-click pin: **UNDEFINED**<br>• Multi-select / marquee / group drag: **UNDEFINED**<br>• Direct canvas node/edge creation: **UNDEFINED**<br>• Canvas keyboard node navigation (a11y): **UNDEFINED** |
| **Sidebar & Score Table** | Search input, Row dbl-click, Row `Shift`+Click, Row right-click, `Scores ▸`, `Unpin all`, Cell input (`[0, 1]`, `<= 3` decimals, Arrow/Enter nav), `+ Add item…` (`N < 30`, unfiltered), `×` delete (`N > 2`) | Filter map & rows, rename inline (dbl-click), toggle pin (`Shift`+Click), open popover, toggle score columns (`<= 30` visible rows), live-edit directional or symmetric scores, add/remove items. | • Editing scores for `> 30` unfiltered items: **UNDEFINED**<br>• Reordering items or sorting rows/columns: **UNDEFINED** |
| **NodePopover** | Label input (live preview, `Enter` commit, `Esc` revert), 9 color swatches + `Auto`, `Pin/Unpin`, `Done` | Rename node, set/clear `customColor`, toggle pin. | • Arbitrary hex / custom color picker: **UNDEFINED** |
| **LinkScrubber** | Drag low/high handles or band, click track, focused handle Arrow / `Shift`+Arrow / `Home` / `End` | Update `[edgeLower, edgeUpper]` (live fast-path on drag, commit on release). | • Numeric text entry for exact thresholds: **UNDEFINED** |
| **Chrome & Settings** | File and Export menus, filename, subtitle (click to edit `doc.title` inline), view toggles, filters, Unpin all, Reset layout, Fit, Bell | Manage the project, view, layout and sound. | Preferences across sessions remain open. |
| **Keyboard** | `Cmd/Ctrl+O`, `S`, `Shift+S`, `Z`, `Shift+Z`/`Y`; `Esc`; `Space` (pan); `T` (table), `D` (sidebar), `N`/`E`/`L`/`K`/`R`/`I`/`F`/`C`/`M`/`V`/`B` (view/bar toggles), `U` (unpin), `0` (reset layout), `H`/`?` (help), `A` (Spotlight tour), `←/→` (step Spotlight), `↑/↓` (zoom), `=`/`+` (fit) | Global shortcuts (suppressed inside modals/text inputs; bare keys suppressed on focused `<select>`/sliders). | • Custom keybinding configuration: **UNDEFINED** |

---

## 6. Expected Outputs

| Output | Trigger | Produced Artifact / Behavior | Undefined / Incomplete |
|---|---|---|---|
| **Nodal project file** (`.nodal`) | File → Save / Save As / Download a Copy, `Cmd/Ctrl+S`, `Cmd/Ctrl+Shift+S` | Compact one-line-per-row UTF-8 JSON v2 (`format: "nodal"`, `v: 2`, `savedAt`, `meta`, optional `sets`/`collections`, columnar `nodes` & directed `edges` tables with string IDs, compact `view` diff). Uses File System Access API in-place write when `detectInPlaceSaving()` (secure top-level context); falls back to browser download + Name dialog otherwise. Serialized save lock + `docGeneration`/`editVersion` guards prevent stale commits. | • External disk-modification conflict detection: **UNDEFINED**<br>• In-place OS file rename (currently Save As to new file): **UNDEFINED**<br>• Auto-save to disk handle: **UNDEFINED**<br>• Distinct UI feedback for true disk write vs browser download: **UNDEFINED** |
| **Excel workbook** (`.xlsx`) | Export → Excel | 3-sheet OOXML download (`Matrix`: full directional `N×N` numeric grid, frozen `B2`; `Links`: directed edge list with `Directed`, `Label`, `Tags`, and custom edge attrs; `Items`: per-item metrics + `Pinned`, `Custom Color`, optional `Set`, `Tags`, and custom node attrs). | • Exporting active filtered subset (`visibleMask` / scrubber range): **UNDEFINED**<br>• Exporting layout `(x, y)` or view settings: **UNDEFINED** |
| **CSV bundle** (`.zip`) | Export → Export CSV (.zip) | `<name>-csv.zip` (`buildCsvBundleBytes`) holding three RFC-4180 files: `<name>-matrix.csv` (full directional matrix, title in `A1`, diagonal `1`, 4-decimal scores); `<name>-links.csv` (lossless directed edge list: `From, To, Weight, Directed, Label?, Tags?, ...extra`); `<name>-items.csv` (the Excel `Items` sheet columns: `Item, Links (Degree), Total Strength, Importance, Pinned, Custom Color`, plus `Set`, `Tags` and custom columns when present). No blank template export. | • Filtered-subset CSV export: **UNDEFINED** |
| **Vector SVG** (`.svg`) | Export → SVG | Standalone XML SVG, tightly figure-framed (`computeFigureFrame`, ignores UI insets), honoring `visibleMask`, edge range, theme (Light solid / Twilight gradient), visibility toggles, colors, sizing, and pinned focus dim. | • Configurable dimensions / aspect ratio / transparent background: **UNDEFINED**<br>• Exporting Spotlight or hover state: **UNDEFINED** |
| **Raster PNG** (`.png`) | Export → PNG | Offscreen HiDPI canvas (`dpr <= 2.5`) rendered with `computeFigureFrame` and downloaded via `toBlob('image/png')` (surfaces an error whisper if encoding fails). | • Configurable resolution / scale / transparent background: **UNDEFINED** |
| **Print / PDF** | Export → Print / Save PDF (`Cmd/Ctrl+P`) | `window.print()`; `@media print` hides all chrome and expands `#graph-canvas` to `100vw × 100vh`. | • Dedicated print-page refit / vector print path: **UNDEFINED** |
| **Live Canvas, Status & Audio** | Continuous / reactive | Canvas2D viewport (`CanvasRenderer`), top-bar status + hover/Spotlight readout, transient/persistent whisper notices (`role="status"`), and Web Audio `SpotlightBell` chime on auto-tour steps (silent on manual `←/→`). | • Machine-readable status/event hooks or embed API: **UNDEFINED** |
