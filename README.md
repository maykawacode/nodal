# Nodal

Zero-dependency browser SPA for force-directed network exploration with local-file `.nodal` persistence.

## Run

- **Offline:** Open `dist/nodal.html` directly in any modern browser.
- **With in-place `Cmd/Ctrl+S` saving (Chromium secure context):**

```sh
python3 -m http.server -d dist 8080
```

Then open `http://localhost:8080/nodal.html`.

## Build and test

Run these commands from `App/` with Python 3.9+ and Node 24+. No packages are required.

```sh
python3 build.py
node --test tests/core.test.mjs
```

The tests check the production build and use sample files from the neighboring `NetExplorer Old App/` and `Project Demo/` folders. Run `python3 build.py --check` to check just the HTML against the source without writing anything.

For visual tuning, run `python3 build.py --dev`. Both builds write `dist/nodal.html`. Run `python3 build.py` again before testing, committing or sharing.

## Saving work

Use `.nodal` (compact columnar JSON v2) to keep positions, pins, colors, view settings, directional scores, relationship labels, tags, and custom columns. Export Excel (`.xlsx` with `Matrix`, `Links`, and `Items` sheets) or **CSV Links** for lossless spreadsheet round-trips, **CSV Matrix** for a numeric score grid, and **SVG** or **PNG** for a figure of the visible network.

## Documentation

See [REFERENCE.md](REFERENCE.md) for system architecture, data model, codebase inventory, and expected I/O contracts.
