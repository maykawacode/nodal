#!/usr/bin/env python3
"""Assemble modular ES source files in App/src/ into one standalone,
zero-dependency HTML file at App/dist/nodal.html.

Usage: python3 App/build.py
"""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SRC = ROOT / "src"
DIST = ROOT / "dist"

# Ordered topologically so no runtime bundler is needed
MODULE_ORDER = [
    "config.js",
    "sample-data.js",
    "csv.js",
    "physics.js",
    "document.js",
    "history.js",
    "file-io.js",
    "exporter.js",
    "renderer.js",
    "sound.js",
    "inspector.js",
    "editor.js",
    "ui.js",
]

IMPORT_RE = re.compile(r"^\s*import\s+[\s\S]*?from\s+['\"][^'\"]+['\"];?\s*$", re.MULTILINE)
EXPORT_RE = re.compile(r"^(\s*)export\s+(?=(?:async\s+)?(?:function|class|const|let|var)\b)", re.MULTILINE)


def strip_module_syntax(source: str) -> str:
    text = IMPORT_RE.sub("", source)
    text = EXPORT_RE.sub(r"\1", text)
    return text.strip()


def build() -> Path:
    DIST.mkdir(parents=True, exist_ok=True)
    template = (SRC / "template.html").read_text(encoding="utf-8")
    css = (SRC / "styles.css").read_text(encoding="utf-8")

    chunks = []
    for mod in MODULE_ORDER:
        raw = (SRC / mod).read_text(encoding="utf-8")
        cleaned = strip_module_syntax(raw)
        chunks.append(f"// === {mod} ===\n{cleaned}")

    bundle_js = "(function () {\n'use strict';\n\n" + "\n\n".join(chunks) + "\n})();"
    # Prevent any accidental </script> sequence inside string literals from terminating the tag
    bundle_js = bundle_js.replace("</script>", "<\\/script>")

    html = template.replace("<!-- INLINE_CSS -->", f"<style>\n{css}\n</style>")
    html = html.replace("<!-- INLINE_JS -->", f"<script>\n{bundle_js}\n</script>")

    out_path = DIST / "nodal.html"
    out_path.write_text(html, encoding="utf-8")
    size_kb = out_path.stat().st_size / 1024
    print(f"Built {out_path} ({size_kb:.1f} KB)")
    return out_path


if __name__ == "__main__":
    build()
