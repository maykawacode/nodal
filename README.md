# Network Explorer *(working title)*

Browser-based single-page force-directed network exploration tool with zero runtime dependencies and local-file JSON persistence.

## Run

- **Portable offline file:** Open `dist/network-explorer.html` directly in any modern browser.
- **With in-place `Cmd/Ctrl+S` saving (Chrome / Edge / Arc / Brave):** Serve `dist/` over localhost (secure context):

```sh
python3 -m http.server -d dist 8080
```

Then open `http://localhost:8080/network-explorer.html`.

## Build & Test

No `npm install` or third-party packages required (Python 3 + Node 24+).

```sh
python3 build.py
node --test tests/core.test.mjs
```

## Structure

- `src/config.js` — Centralized app name, project file extension, studio palette, and physics constants
- `src/physics.js` — `Float32Array` all-pairs Verlet spring solver
- `src/csv.js` — CSV/TSV parser (CR/LF/CRLF, quotes, Excel clipboard paste, asymmetry handling)
- `src/document.js` — Canonical JSON project model, node metrics, HSB color/size mapping, Inspector queries
- `src/renderer.js` — HiDPI HTML5 Canvas2D viewport
- `src/file-io.js` — Feature-detected File System Access API + Download-a-Copy fallback + `sessionStorage` recovery
- `src/exporter.js` — Pure-JS vector SVG, PNG, Print-to-PDF, and CSV export
- `src/ui.js`, `src/styles.css`, `src/template.html` — Chrome, dual-handle range scrubber, Inspector drawer, inline node editor
- `src/sample-data.js` — Bundled 32-node workshop activities example
- `build.py` — Zero-dependency assembler producing `dist/network-explorer.html`
- `tests/core.test.mjs` — Automated unit tests using Node's built-in test runner
