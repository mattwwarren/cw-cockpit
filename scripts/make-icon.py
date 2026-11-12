#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["fonttools==4.67.0", "cairosvg==2.9.1", "pillow==13.0.0"]
# [tool.uv]
# exclude-newer = "2026-10-21T00:00:00Z"
# ///
"""Build the app icon from assets/icon-art.txt (a developer tool; the outputs are committed).

    scripts/make-icon.py [--art FILE] [--out DIR]

--art and --out (default assets/icon-art.txt and assets/) let you render a variant somewhere else
to compare before replacing the committed icon.

Writes assets/icon.svg (full-bleed tile), assets/icon.png and assets/icon.icns (both with the
transparent margin macOS app icons carry). The art is characters, not drawings: each one is a glyph
outline from DejaVu Sans Mono, converted to a path, so the SVG needs no font and renders the same
everywhere. Plain rows of text are drawn on the character grid. A line starting with `@` places one
character fitted to a box, in grid units (columns across, rows down):
`@ <char> <x0> <y0> <x1> <y1>`. A line starting with `~` stretches one character along a segment
at any angle: `~ <char> <x0> <y0> <x1> <y1>`.
The art is pinned to the right edge of the tile and the body runs off the left.

The font is found in CW_ICON_FONT_DIR (default /usr/share/fonts/truetype).
"""

from __future__ import annotations

import argparse
import io
import math
import os
import sys
from pathlib import Path
from typing import Any

import cairosvg
from fontTools.misc.transform import Transform
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
FONT_DIR = Path(os.environ.get("CW_ICON_FONT_DIR", "/usr/share/fonts/truetype"))

TILE = 1024  # the icon canvas
RADIUS = 228  # tile corner radius
MARGIN_RIGHT = 90  # art stays this far from the right edge; the body overflows the left
NOSE_COLS = 22.6  # reference width in columns that fixes the scale
NOSE_PX = 880.0  # ...and how many pixels that width covers
ROW_EM = 1.12  # row height in em
STROKE = 10  # added to every outline so thin strokes survive small sizes
INSET = 824  # macOS keeps app icons inside an 824px square of the 1024 canvas
GREEN = "#3fe08a"


def load(name: str) -> TTFont:
    path = FONT_DIR / name
    if not path.exists():
        sys.exit(f"font not found: {path} (set CW_ICON_FONT_DIR to a folder with DejaVu Sans Mono)")
    return TTFont(path)


def build_paths(lines: list[str]) -> list[str]:
    """Outline every character of the art, as SVG path data in tile coordinates."""
    bold, book = load("DejaVuSansMono-Bold.ttf"), load("DejaVuSansMono.ttf")
    bold_set, book_set = bold.getGlyphSet(), book.getGlyphSet()
    bold_map, book_map = bold.getBestCmap(), book.getBestCmap()
    upm = bold["head"].unitsPerEm
    adv = bold_set[bold_map[ord("M")]].width
    row = upm * ROW_EM
    scale = NOSE_PX / NOSE_COLS / adv

    grid = [ln for ln in lines if not ln.startswith(("@", "~"))]
    boxes = [ln.split() for ln in lines if ln.startswith("@")]
    segments = [ln.split() for ln in lines if ln.startswith("~")]
    cols = max([len(r) for r in grid] + [float(b[4]) for b in boxes])
    ox = TILE - MARGIN_RIGHT - cols * adv * scale
    oy = (TILE - len(grid) * row * scale) / 2

    def outline(glyph_set: Any, glyph: str, matrix: tuple[float, ...]) -> str:
        pen = SVGPathPen(glyph_set)
        glyph_set[glyph].draw(TransformPen(pen, matrix))
        return str(pen.getCommands())

    paths: list[str] = []
    for ri, text in enumerate(grid):
        for ci, ch in enumerate(text):
            if ch != " ":
                baseline = oy + (ri * row + upm * 0.98) * scale
                matrix = (scale, 0, 0, -scale, ox + ci * adv * scale, baseline)
                paths.append(outline(bold_set, bold_map[ord(ch)], matrix))
    for _, ch, *nums in boxes:
        x0, y0, x1, y1 = (float(n) for n in nums)
        name = book_map[ord(ch)]
        bounds = BoundsPen(book_set)
        book_set[name].draw(bounds)
        gx0, gy0, gx1, gy1 = bounds.bounds
        # One uniform scale, so both arms of a chevron keep the same stroke weight.
        k = min((x1 - x0) * adv / (gx1 - gx0), (y1 - y0) * row / (gy1 - gy0)) * scale
        matrix = (k, 0, 0, -k, ox + x0 * adv * scale - gx0 * k, oy + y1 * row * scale + gy0 * k)
        paths.append(outline(book_set, name, matrix))
    for _, ch, *nums in segments:
        # A character stretched along the segment and rotated to its angle: the length changes,
        # the stroke thickness stays that of a grid character.
        x0, y0, x1, y1 = (float(n) for n in nums)
        name = bold_map[ord(ch)]
        bounds = BoundsPen(bold_set)
        bold_set[name].draw(bounds)
        gx0, gy0, gx1, gy1 = bounds.bounds
        px0, py0 = ox + x0 * adv * scale, oy + y0 * row * scale
        px1, py1 = ox + x1 * adv * scale, oy + y1 * row * scale
        length, angle = math.hypot(px1 - px0, py1 - py0), math.atan2(py1 - py0, px1 - px0)
        moved = (
            Transform().translate(px0, py0).rotate(angle).scale(length / (gx1 - gx0), -scale)
        ).translate(-gx0, -(gy0 + gy1) / 2)
        paths.append(outline(bold_set, name, tuple(moved)))
    return [p for p in paths if p]


def svg_document(paths: list[str]) -> str:
    scanlines = "".join(f"M0 {y}H{TILE}" for y in range(140, 900, 80))
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {TILE} {TILE}"
  width="{TILE}" height="{TILE}" role="img"
  aria-label="cw cockpit: a terminal prompt as the nose of a jet">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#11161d"/><stop offset="1" stop-color="#07090c"/>
    </linearGradient>
    <linearGradient id="fade" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="900" y2="0">
      <stop offset="0" stop-color="{GREEN}" stop-opacity="0.5"/>
      <stop offset="0.45" stop-color="{GREEN}"/><stop offset="1" stop-color="{GREEN}"/>
    </linearGradient>
    <clipPath id="tile"><rect width="{TILE}" height="{TILE}" rx="{RADIUS}"/></clipPath>
  </defs>
  <rect width="{TILE}" height="{TILE}" rx="{RADIUS}" fill="url(#bg)"/>
  <path d="{scanlines}" stroke="#fff" stroke-opacity="0.025" stroke-width="4"/>
  <g clip-path="url(#tile)">
    <path fill="url(#fade)" stroke="url(#fade)" stroke-width="{STROKE}" stroke-linejoin="round"
      d="{" ".join(paths)}"/>
  </g>
</svg>
"""


def main() -> None:
    parser = argparse.ArgumentParser(description="Build the app icon from character art.")
    parser.add_argument("--art", type=Path, default=ASSETS / "icon-art.txt")
    parser.add_argument("--out", type=Path, default=ASSETS)
    args = parser.parse_args()
    out: Path = args.out
    out.mkdir(parents=True, exist_ok=True)
    lines = args.art.read_text().rstrip("\n").split("\n")
    svg = svg_document(build_paths(lines))
    (out / "icon.svg").write_text(svg)
    tile = cairosvg.svg2png(bytestring=svg.encode(), output_width=INSET, output_height=INSET)
    canvas = Image.new("RGBA", (TILE, TILE), (0, 0, 0, 0))
    margin = (TILE - INSET) // 2
    canvas.paste(Image.open(io.BytesIO(tile)).convert("RGBA"), (margin, margin))
    canvas.resize((512, 512), Image.Resampling.LANCZOS).save(out / "icon.png")
    canvas.save(out / "icon.icns")
    print(f"wrote {out}/icon.svg, icon.png, icon.icns")


if __name__ == "__main__":
    main()
