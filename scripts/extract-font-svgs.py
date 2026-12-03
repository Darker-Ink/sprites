#!/usr/bin/env python3
"""Extract colour SVGs from a COLR emoji font (e.g. Windows' Segoe UI Emoji).

Glyph outlines and their COLR v0/v1 paints (solid fills, linear / radial
gradients, transforms, composites) are converted vector-to-vector into SVG
paths and gradient defs by blackrenderer. Each emoji sequence is shaped with
HarfBuzz first, so ZWJ sequences, skin tones and emoji the font assembles from
several overlapping glyphs (families, couples, ...) come out as one image.

Files are named by codepoints without FE0F (e.g. `1f9d1-200d-1fa70.svg`), the
same convention `fallbacks/<provider>/` uses, and every file shares one square
frame so tiles line up when rasterised. The frame defaults to Segoe UI Emoji's
metrics, padded to match the fluentui-emoji repo's Color SVGs; use --frame for
other fonts.

Setup:
    python3 -m venv .venv
    .venv/bin/pip install -r scripts/requirements.txt

Usage:
    .venv/bin/python scripts/extract-font-svgs.py seguiemj.ttf -o out/
    .venv/bin/python scripts/extract-font-svgs.py seguiemj.ttf -o out/ --all
    .venv/bin/python scripts/extract-font-svgs.py seguiemj.ttf -o out/ --seq 🫪 --seq 1f9d1-200d-1fa70

By default every emoji in data/emojis.json is extracted. --all additionally
writes every remaining colour glyph in the font: ones reachable by a single
codepoint are named by it, the rest (ligature parts and other glyphs with no
codepoint of their own) go to `<out>/unmapped/<glyph name>.svg`.

Mind the font's licence: fonts shipped with Windows are not redistributable,
and that may extend to artwork extracted from them.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from dataclasses import dataclass

try:
    import uharfbuzz as hb
    from blackrenderer.backends.svg import SVGSurface
    from blackrenderer.font import BlackRendererFont
except ImportError:
    sys.exit("missing dependencies: pip install -r scripts/requirements.txt")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# Centre x / centre y / half-size of the square frame, in font units (y-up).
# Segoe UI Emoji: 2048 upm, 2812 advance; art sits in roughly x 410..2378,
# y -287..1763. Half-size 1145 gives the same padding as fluentui-emoji's
# Color SVGs.
SEGOE_FRAME = (1394.0, 738.0, 1145.0)


@dataclass
class Placed:
    glyph: str
    dx: int
    dy: int


class Extractor:
    def __init__(self, font_path: str, frame: tuple[float, float, float]):
        self.brf = BlackRendererFont(font_path)
        self.hb_font = hb.Font(hb.Face(hb.Blob.from_file_path(font_path)))
        self.order = self.brf.ttFont.getGlyphOrder()
        self.colour = set(self.brf.colrV1Glyphs) | set(self.brf.colrV0Glyphs)
        self.cx, self.cy, self.half = frame
        # Advance of a regular single emoji; narrower runs get centred on their ink.
        self.em_advance = max(
            (self.brf.ttFont["hmtx"][g][0] for g in self.colour), default=0
        )

    def shape(self, text: str) -> tuple[list[Placed], int]:
        buf = hb.Buffer()
        buf.add_str(text)
        buf.guess_segment_properties()
        hb.shape(self.hb_font, buf, {})
        run, pen = [], 0
        for info, pos in zip(buf.glyph_infos, buf.glyph_positions):
            run.append(Placed(self.order[info.codepoint], pen + pos.x_offset, pos.y_offset))
            pen += pos.x_advance
        return run, pen

    def render(self, run: list[Placed], advance: int, path: str) -> None:
        boxes = []
        for p in run:
            b = self.brf.getGlyphBounds(p.glyph)
            if b:
                boxes.append((b[0] + p.dx, b[1] + p.dy, b[2] + p.dx, b[3] + p.dy))

        cx = self.cx
        if boxes and advance != self.em_advance:
            cx = (min(b[0] for b in boxes) + max(b[2] for b in boxes)) / 2

        half = self.half
        for x0, y0, x1, y1 in boxes:  # grow (symmetrically) only if ink spills out
            half = max(half, cx - x0, x1 - cx, self.cy - y0, y1 - self.cy)

        surface = SVGSurface()
        with surface.canvas((cx - half, self.cy - half, cx + half, self.cy + half)) as canvas:
            for p in run:
                with canvas.savedState():
                    canvas.translate(p.dx, p.dy)
                    self.brf.drawGlyph(p.glyph, canvas)
        surface.saveImage(path)


def stem_of(text: str) -> str:
    return "-".join(f"{ord(c):x}" for c in text if c != "️")


def parse_sequence(raw: str) -> str:
    """Accept an emoji (`🫪`) or codepoints (`1faea`, `1F9D1 200D 1FA70`, `U+1FAEA`)."""
    raw = raw.strip()
    if re.fullmatch(r"(?:U\+)?[0-9A-Fa-f]{2,6}(?:[\s_-]+(?:U\+)?[0-9A-Fa-f]{2,6})*", raw):
        return "".join(chr(int(cp.removeprefix("U+").removeprefix("u+"), 16))
                       for cp in re.split(r"[\s_-]+", raw))
    return raw


def main() -> None:
    ap = argparse.ArgumentParser(
        description="Extract colour SVGs from a COLR emoji font.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    ap.add_argument("font", help="path to the .ttf/.otf")
    ap.add_argument("-o", "--output", default="font-svgs", help="output directory [font-svgs]")
    ap.add_argument("--data", default=os.path.join(ROOT, "data", "emojis.json"),
                    help="emojis.json to take sequences from [data/emojis.json]")
    ap.add_argument("--sequences", metavar="FILE",
                    help="text file with one sequence per line, used instead of --data")
    ap.add_argument("--seq", action="append", default=[], metavar="SEQ",
                    help="extract just this sequence (emoji or codepoints); repeatable")
    ap.add_argument("--all", action="store_true",
                    help="also write every other colour glyph in the font")
    ap.add_argument("--frame", nargs=3, type=float, metavar=("CX", "CY", "HALF"),
                    default=SEGOE_FRAME, help="square frame in font units [%(default)s]")
    ap.add_argument("--quiet", action="store_true", help="only print the summary")
    args = ap.parse_args()

    if args.seq:
        seqs = [parse_sequence(s) for s in args.seq]
    elif args.sequences:
        with open(args.sequences, encoding="utf-8") as f:
            seqs = [parse_sequence(l) for l in f if l.strip() and not l.startswith("#")]
    else:
        with open(args.data, encoding="utf-8") as f:
            seqs = [e["surrogates"] for e in json.load(f)["emojis"]]

    os.makedirs(args.output, exist_ok=True)
    ex = Extractor(args.font, tuple(args.frame))
    log = (lambda *a: None) if args.quiet else print

    written, no_colour, seen_stems, used_single = 0, [], set(), set()
    for text in dict.fromkeys(seqs):  # dedupe, keep order
        stem = stem_of(text)
        if stem in seen_stems:
            continue
        seen_stems.add(stem)
        run, advance = ex.shape(text)
        if not run or any(p.glyph not in ex.colour for p in run):
            no_colour.append(text)
            log(f"skip  {text}  (no colour glyph)")
            continue
        ex.render(run, advance, os.path.join(args.output, f"{stem}.svg"))
        written += 1
        if len(run) == 1:
            used_single.add(run[0].glyph)
        log(f"ok    {text}  {stem}.svg")

    extra = 0
    if args.all:
        cmap = {}
        for cp, g in ex.brf.ttFont.getBestCmap().items():
            cmap.setdefault(g, cp)
        unmapped_dir = os.path.join(args.output, "unmapped")
        for g in ex.order:
            if g not in ex.colour or g in used_single:
                continue
            if g in cmap and f"{cmap[g]:x}" not in seen_stems:
                path = os.path.join(args.output, f"{cmap[g]:x}.svg")
            elif g in cmap:
                continue
            else:
                os.makedirs(unmapped_dir, exist_ok=True)
                path = os.path.join(unmapped_dir, f"{g}.svg")
            advance = ex.brf.ttFont["hmtx"][g][0]
            ex.render([Placed(g, 0, 0)], advance, path)
            extra += 1
            log(f"ok    {g}  {os.path.relpath(path, args.output)}")

    print(f"\nwrote {written + extra} SVGs to {args.output}"
          + (f" ({extra} from --all)" if args.all else ""))
    if no_colour:
        print(f"{len(no_colour)} sequences have no colour glyph in this font "
              f"(e.g. {' '.join(no_colour[:8])})")


if __name__ == "__main__":
    main()
