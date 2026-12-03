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
- `src/visuals.js` — Shared visual encoding (node colors/RGB cache, diameters, edge weights, Light/Twilight tokens) used identically by Canvas2D, SVG export, and sidebar
- `src/csv.js` — CSV/TSV parser and shared `buildMatrixFromGrid()` pipeline (CR/LF/CRLF, quotes, Excel clipboard paste, asymmetry handling)
- `src/xlsx.js` — Zero-dependency pure-JS Excel (`.xlsx` / OOXML) reader and two-sheet (`Matrix` + `Items`) writer with lossless round-trip
- `src/document.js` — Canonical JSON project model, view invariants, node metrics, active-edge index, sidebar model queries, and live mutations
- `src/physics.js` — `Float32Array` all-pairs Verlet spring solver with `alpha` cooling and snow-globe camera shake detector
- `src/history.js` — Bounded snapshot undo/redo stack (`Cmd/Ctrl+Z`)
- `src/store.js` — Centralized workspace state, semantic commands, save-version guards, invariants, and view-preserving undo/redo
- `src/file-io.js` — Chora-inspired honest File System Access API (`Save`, `Save As`, `Rename`, `Download a Copy`) + fallback + `sessionStorage` recovery
- `src/exporter.js` — Pure-JS Excel (`.xlsx`), CSV, 1:1 vector SVG, PNG, and blank CSV template export
- `src/renderer.js` — HiDPI HTML5 Canvas2D viewport with bucketed neutral-edge batching and pure `computeFitView`
- `src/sound.js` — Subtle zero-dependency Web Audio pentatonic bell for Spotlight mode
- `src/canvas-controller.js` — Pointer/wheel gesture state machine, demand-driven `rAF` loop (0% idle CPU), 60Hz fixed-timestep physics, and smooth Fit camera tween
- `src/inspector.js` — Unified expandable sidebar & editable score table (`<=30` visible rows) with rAF-coalesced patching
- `src/chrome.js` — Top/bottom bars, accessible dual-handle Link Strength scrubber, node popover, confirm dialog, whisper line, file/drop/paste, and keyboard shortcuts
- `src/main.js`, `src/styles.css`, `src/template.html` — Thin composition root, tokenized studio styles, and CSP-locked HTML shell
- `src/sample-data.js` — Bundled editable Kitchen Staples starter (30 items), Shop example (32 items), and blank CSV template
- `build.py` — Zero-dependency assembler with top-level collision & alias checks producing `dist/nodal.html`
- `tests/core.test.mjs` — Automated unit tests using Node's built-in test runner
