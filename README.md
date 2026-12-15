# Nodal: explore how a set of items relates

Nodal is a standalone browser app for setting up a network of items, connecting
them with simple scores, directional links, and relationship labels, and
exploring their structure through live spring physics.

Start with the built-in example set, enter up to 30 items directly in the score
table, or drop in a CSV or Excel spreadsheet of up to ~200 items. Nodal runs
entirely in your browser with zero external requests and sends nothing to a
server.

## Get started

- [Open Nodal in your browser](https://maykawacode.github.io/nodal/)
- **Run offline:** open [`dist/nodal.html`](dist/nodal.html) directly in any
  modern browser (or serve it locally for in-place saving — see below)

## What you can do

- **Score or import:** Score symmetric or directional pairs on a 0 to 1 scale
  with optional relationship labels in the built-in table (up to 30 items), or
  import/paste CSV matrices, directed CSV link lists, or Excel (`.xlsx`)
  workbooks (up to ~200 items).
- **Pin and stretch:** Drag an item and hold for a second (or double-click) to
  pin it in place, then pull it outward to watch connected items stretch across
  the gap. Press `0` or click **Reset layout** anytime to collapse and
  re-balance the map.
- **Filter and focus:** Slide the **Link strength** bar (with its live score
  histogram) to let weaker links drop away, toggle directionality (`R`), filter
  to pinned or directed links, and hover or click items to spotlight their
  neighbors.
- **Edit and export:** Right-click any item to rename or recolor it, or
  right-click any link to edit its label, direction (`→ — ←`), and strength.
  Save locally as `.nodal`, or export vector SVG, PNG, PDF, 3-sheet Excel
  (`Matrix`, `Links`, `Items`), or CSV.

## Project status

Nodal is pre-release software under active development. The browser version is
published from release tags at
[maykawacode.github.io/nodal](https://maykawacode.github.io/nodal/).

## Saving work

Nodal saves projects as `.nodal` files (UTF-8 JSON inside; older `.nodal.json`
and `.json` files still open cleanly).

- **Chrome, Edge, and Arc** on `https://` or `http://localhost`: the first save
  asks where to save; subsequent **Save** (`Cmd/Ctrl+S`) overwrites that file
  in place.
- **Firefox, Safari, or opening `dist/nodal.html` directly from disk
  (`file://`):** the browser does not allow silent overwrite, so **Save
  (Download)** downloads a fresh `.nodal` copy to your Downloads folder.
- Every edit also writes an auto-recovery draft to your browser's
  `localStorage` so accidental refreshes can be recovered locally.

## Run from source

You only need Python 3.9+ and Node.js 24+. No external packages or `npm
install` are required.

```sh
git clone https://github.com/maykawacode/nodal.git
cd nodal
python3 build.py
python3 -m http.server -d dist 8080
```

Then open `http://localhost:8080/nodal.html`.

To preview the landing site locally:

```sh
python3 -m http.server -d site 8080
```

## Build and test

```sh
python3 build.py
python3 build.py --check
node --test tests/core.test.mjs
```

`python3 build.py --check` verifies that `dist/nodal.html` matches `src/`
without writing anything. For visual tuning panels during development, run
`python3 build.py --dev`, then run `python3 build.py` again before testing,
committing, or sharing.

## Feedback

- Use [Discussions](https://github.com/maykawacode/nodal/discussions) for
  questions, examples, workflow ideas, and open-ended feedback.
- Use [Issues](https://github.com/maykawacode/nodal/issues) for reproducible
  bugs and scoped improvements.

## License

Nodal is available under the [MIT License](LICENSE.md).
