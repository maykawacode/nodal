# Nodal

Zero-dependency browser SPA for force-directed network exploration with local-file `.nodal` persistence.

## Run

- **Offline:** Open `dist/nodal.html` directly in any modern browser.
- **With in-place `Cmd/Ctrl+S` saving (Chromium secure context):**

```sh
python3 -m http.server -d dist 8080
```

Then open `http://localhost:8080/nodal.html`.

## Build & Test

Requires Python 3 and Node 24+ (no third-party packages).

```sh
python3 build.py
node --test tests/core.test.mjs
```

## Documentation

See [REFERENCE.md](REFERENCE.md) for system architecture, data model, codebase inventory, and expected I/O contracts.
