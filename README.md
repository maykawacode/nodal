# Nodal

Browser-based single-page force-directed network exploration tool with zero runtime dependencies and local-file JSON persistence (`.nodal`).

## Run

- **Portable offline file:** Open `dist/nodal.html` directly in any modern browser.
- **With in-place `Cmd/Ctrl+S` saving (Chrome / Edge / Arc / Brave):** Serve `dist/` over localhost (secure context):

```sh
python3 -m http.server -d dist 8080
```

Then open `http://localhost:8080/nodal.html`.

## Build & Test

No `npm install` or third-party packages required (Python 3 + Node 24+).

```sh
python3 build.py
node --test tests/core.test.mjs
```

## Structure

- `src/config.js` — Centralized app name (`Nodal`), `.nodal` project extension, studio palette, cerulean-to-tangerine ramp, and physics constants
- `src/visuals.js` — Shared visual encoding (node colors/RGB cache, diameters, edge weights, drawer monospace font, focus-keep neighborhood helpers, Light/Twilight tokens) used identically by Canvas2D, SVG export, and sidebar
- `src/csv.js` — CSV/TSV parser and shared `buildMatrixFromGrid()` pipeline (CR/LF/CRLF, quotes, Excel clipboard paste, automatic 2/3-column edge-list detection, score-scale inspection & normalization, summary-row trimming, asymmetry handling)
- `src/xlsx.js` — Hardened zero-dependency pure-JS Excel (`.xlsx` / OOXML) reader and two-sheet (`Matrix` + `Items`) writer with lossless round-trip
- `src/document.js` — Canonical JSON project model, view invariants, node metrics, active-edge index, edge-score histogram, sidebar model, and live mutations
- `src/physics.js` — Simultaneous `Float64Array` all-pairs Verlet spring solver with stability clamping, `alpha` cooling, and snow-globe camera shake detector
- `src/history.js` — Bounded, deduplicated snapshot undo/redo stack (`Cmd/Ctrl+Z`)
- `src/store.js` — Centralized workspace state, semantic commands, fast-path scrubber events, save-version guards, invariants, and view-preserving undo/redo
- `src/file-io.js` — Chora-inspired honest File System Access API (`Save`, `Save As`, `Rename`, `Download a Copy`) + fallback + `sessionStorage` recovery
- `src/renderer.js` — HiDPI HTML5 Canvas2D viewport with bucketed neutral-edge batching, smooth soft-tinted hover links, 1x selected borders, drawer monospace labels, high-N de-collision, and pure `computeFitView`
- `src/exporter.js` — Pure-JS Excel (`.xlsx`), CSV, figure-framed 1:1 vector SVG, figure-framed PNG, and blank CSV template export
- `src/sound.js` — Subtle zero-dependency Web Audio pentatonic bell (with mute toggle) for Spotlight auto-tour
- `src/canvas-controller.js` — Pointer/wheel/trackpad/2-finger-pinch gesture state machine, demand-driven `rAF` loop (0% idle CPU), 60Hz fixed-timestep physics, silent `←/→` node stepping, and smooth Fit camera tween
- `src/inspector.js` — Unified expandable sidebar & editable score table (`<=30` visible rows) with map-matched double-click pinning, right-click editing, and collapsed-sidebar item authoring
- `src/dialogs.js` — Focus-managed studio modals (2/3-way confirm, Save As / Rename, Excel multi-sheet picker)
- `src/session.js` — File/import/save/rename/paste orchestration with universal unsaved-changes guards and scale-normalization prompts
- `src/widgets.js` — Self-contained `LinkScrubber` (dual-handle slider + 16-bin score histogram) and `NodePopover` (inline rename, color swatches, pin toggle)
- `src/chrome.js` — Top/bottom bars, Help & Settings strip, whisper line, inline filename rename, file drop, and OS-aware keyboard shortcuts
- `src/main.js`, `src/styles.css`, `src/template.html` — Thin composition root, tokenized studio styles, and CSP-locked HTML shell
- `src/sample-data.js` — Bundled editable Kitchen Staples starter (30 items), Shop example (32 items), and blank CSV template
- `build.py` — Zero-dependency assembler with top-level collision & alias checks producing `dist/nodal.html`
- `tests/core.test.mjs` — Automated unit tests using Node's built-in test runner
