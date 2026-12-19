#!/usr/bin/env python3
"""Assemble modular ES source files in App/src/ into one standalone,
zero-dependency HTML file at App/dist/nodal.html.

Usage: python3 App/build.py [--dev] [--check]
"""
import argparse
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SRC = ROOT / "src"
DIST = ROOT / "dist"

# Ordered topologically so no runtime bundler is needed
MODULE_ORDER = [
    "config.js",
    "visuals.js",
    "sample-data.js",
    "csv.js",
    "xlsx.js",
    "graph.js",
    "document.js",
    "project-codec.js",
    "physics.js",
    "history.js",
    "store.js",
    "file-io.js",
    "edge-painter.js",
    "label-layout.js",
    "renderer.js",
    "exporter.js",
    "sound.js",
    "canvas-controller.js",
    "score-editor.js",
    "inspector.js",
    "dialogs.js",
    "session.js",
    "widgets.js",
    "chrome.js",
    "dev-visuals-panel.js",
    "dev-edge-panel.js",
    "main.js",
]

IMPORT_RE = re.compile(r"^\s*import\s+[\s\S]*?from\s+['\"][^'\"]+['\"];?\s*$", re.MULTILINE)
EXPORT_RE = re.compile(r"^(\s*)export\s+(?=(?:async\s+)?(?:function|class|const|let|var)\b)", re.MULTILINE)
TOP_DECL_RE = re.compile(r"^(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)", re.MULTILINE)


def strip_module_syntax(source: str, mod_name: str = "") -> str:
    for match in IMPORT_RE.finditer(source):
        if re.search(r"\bas\b", match.group(0)):
            raise RuntimeError(f"Import alias ('as') is not supported in flat bundle ({mod_name}): {match.group(0).strip()}")
    text = IMPORT_RE.sub("", source)
    text = EXPORT_RE.sub(r"\1", text)
    return text.strip()


def check_top_level_collisions(named_chunks: list[tuple[str, str]]) -> None:
    """Fail loudly if two modules declare the same top-level symbol in the flat bundle."""
    seen: dict[str, str] = {}
    collisions: list[str] = []
    for mod, text in named_chunks:
        for match in TOP_DECL_RE.finditer(text):
            name = match.group(1)
            prev = seen.get(name)
            if prev is not None and prev != mod:
                collisions.append(f"'{name}' declared in both {prev} and {mod}")
            else:
                seen[name] = mod
    if collisions:
        raise RuntimeError("Top-level symbol collision(s) in bundle:\n  - " + "\n  - ".join(collisions))


def assemble(dev: bool = False) -> str:
    template = (SRC / "template.html").read_text(encoding="utf-8")
    css = (SRC / "styles.css").read_text(encoding="utf-8")

    for placeholder in ("<!-- INLINE_CSS -->", "<!-- INLINE_JS -->"):
        if placeholder not in template:
            raise RuntimeError(f"Missing required placeholder {placeholder} in src/template.html")

    named_chunks: list[tuple[str, str]] = []
    for mod in MODULE_ORDER:
        if mod.startswith("dev-") and not dev:
            continue
        raw = (SRC / mod).read_text(encoding="utf-8")
        cleaned = strip_module_syntax(raw, mod)
        named_chunks.append((mod, cleaned))

    check_top_level_collisions(named_chunks)

    chunks = [f"// === {mod} ===\n{cleaned}" for mod, cleaned in named_chunks]
    bundle_js = "(function () {\n'use strict';\n\n" + "\n\n".join(chunks) + "\n})();"
    # Prevent any accidental </script> sequence inside string literals from terminating the tag
    bundle_js = bundle_js.replace("</script>", "<\\/script>")

    html = template.replace("<!-- INLINE_CSS -->", f"<style>\n{css}\n</style>")
    return html.replace("<!-- INLINE_JS -->", f"<script>\n{bundle_js}\n</script>")


def main() -> None:
    parser = argparse.ArgumentParser(description="Build the standalone Nodal HTML file.")
    parser.add_argument("--dev", action="store_true", help="Include the visual tuning panels")
    parser.add_argument("--check", action="store_true", help="Verify the current build without writing")
    args = parser.parse_args()

    content = assemble(dev=args.dev).encode("utf-8")
    output = DIST / "nodal.html"
    if args.check:
        if not output.is_file() or output.read_bytes() != content:
            command = "python3 build.py" + (" --dev" if args.dev else "")
            raise SystemExit(f"dist/nodal.html does not match the source. Run {command}")
        print("dist/nodal.html matches the source.")
        return

    DIST.mkdir(parents=True, exist_ok=True)
    output.write_bytes(content)
    print(f"Built {output} ({len(content) / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
