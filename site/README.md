# Nodal Website (`App/site/`)

Static landing page (`index.html`) and long-form backstory prototype (`backstory.html`) for GitHub Pages (`https://maykawacode.github.io/nodal/`), matching Chora's site structure (`App/site/` published at `/nodal/`, latest `v*` tag built to `/nodal/app/`).

## Local Preview

Open `App/site/index.html` or `App/site/backstory.html` directly in a browser, or serve locally:

```sh
python3 -m http.server -d App/site 8080
```

Then open `http://localhost:8080/` and `http://localhost:8080/backstory.html`.
*(Note: `Open Nodal →` links to `app/`, which the GitHub Pages workflow populates from `dist/nodal.html` as `app/index.html`.)*
