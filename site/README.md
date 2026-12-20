# Nodal Website (`App/site/`)

Static landing page (`index.html`) for GitHub Pages (`https://maykawacode.github.io/nodal/`), matching Chora's site structure (`App/site/` published at `/nodal/`, latest `v*` tag built to `/nodal/app/`).

## Local Preview

Open `App/site/index.html` directly in a browser, or serve locally:

```sh
python3 -m http.server -d App/site 8080
```

Then open `http://localhost:8080/`.
*(Note: `Open Nodal →` links to `app/`, which the GitHub Pages workflow populates from `dist/nodal.html` as `app/index.html`.)*

## Live demo

`demo.js` is generated: `python3 build.py` bundles `src/site-demo.js` with the app's renderer and physics modules. Edit `src/site-demo.js`, never `demo.js`; `build.py --check` fails if it is out of date.
