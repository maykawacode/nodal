# Nodal

Browser-based single-page force-directed network exploration tool with zero runtime dependencies and local-file JSON persistence (`.nodal.json`).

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

- `src/config.js` — Centralized app name (`Nodal`), `.nodal.json` extension, studio palette, and physics constants
- `src/physics.js` — `Float32Array` all-pairs Verlet spring solver with `alpha` cooling and snow-globe camera shake detector
- `src/csv.js` — CSV/TSV parser (CR/LF/CRLF, quotes, Excel clipboard paste, asymmetry handling)
- `src/document.js` — Canonical JSON project model, node metrics, HSB color/size mapping, Inspector queries, live editor mutations
- `src/history.js` — Bounded snapshot undo/redo stack (`Cmd/Ctrl+Z`)
- `src/editor.js` — Built-in spreadsheet matrix editor (`<=20` items) with constrained `[0, 1]` cells
- `src/inspector.js` — Batched Inspector sidebar controller keeping map visibility synchronized with filter queries
- `src/renderer.js` — HiDPI HTML5 Canvas2D viewport
- `src/sound.js` — Subtle zero-dependency Web Audio pentatonic bell for Spotlight mode
- `src/file-io.js` — Feature-detected File System Access API + Download-a-Copy fallback + `sessionStorage` recovery
- `src/exporter.js` — Pure-JS vector SVG, PNG, Print-to-PDF, CSV table, and blank CSV template export
- `src/ui.js`, `src/styles.css`, `src/template.html` — Chrome, dual-handle link strength scrubber, Inspector drawer, inline item popover, matrix dialog, Quick-Start help
- `src/sample-data.js` — Bundled editable Kitchen Staples starter (8 items), Shop example (32 items), and blank CSV template
- `build.py` — Zero-dependency assembler producing `dist/nodal.html`
- `tests/core.test.mjs` — Automated unit tests using Node's built-in test runner
