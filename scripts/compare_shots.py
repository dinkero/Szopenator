#!/usr/bin/env python3
"""Reads a before/after pair as numbers rather than as a picture.

A restyle is the one change the test suite is nearly silent about, so the
picture is the honest check. This is the part of that check that can be stated
rather than felt: how dark the frame is, how much of it is neon accent, how much
contrast range it covers, and where the bright pixels actually sit.

Two things it is genuinely good at catching, both of which a thumbnail hides:

  - **A raised black floor.** A cool near-black palette should be overwhelmingly
    dark with small bright accents. If a panel that was meant to be near-black
    renders grey — a token that failed to resolve, an inherited background — the
    dark share collapses and this says so.
  - **A dead playfield.** The lane is supposed to be the brightest thing on the
    screen. If the accent share in the lane's rows is no higher than the rest of
    the frame, the well is not reading as a focal point no matter how it was
    styled.

Usage:

    .venv-playwright/bin/python scripts/compare_shots.py screenshots/before screenshots/after
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

try:
    from PIL import Image
except ImportError:  # pragma: no cover - reported, not raised
    print("Pillow is required: .venv-playwright/bin/pip install pillow", file=sys.stderr)
    raise SystemExit(1) from None

# Sum-of-channels below this counts as near-black. 96 of a possible 765 is a
# dark surface, not merely a dim one.
DARK_SUM = 96

# A pixel is "accent" when one channel dominates and it is genuinely bright:
# neon, not a mid-grey that happens to be slightly blue.
ACCENT_MIN = 150
ACCENT_SPREAD = 60


def stats(path: Path) -> dict[str, float]:
    image = Image.open(path).convert("RGB").resize((320, 200))
    pixels = list(image.getdata())
    total = len(pixels)

    dark = 0
    accent = 0
    bright = 0
    luma_sum = 0.0

    # Row bands, so "where is the light" is answerable. The lane occupies the
    # middle of the drill screens; the header the top.
    bands = [0, 0, 0]
    band_height = 200 // 3

    for index, (r, g, b) in enumerate(pixels):
        total_channel = r + g + b
        luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
        luma_sum += luma

        if total_channel < DARK_SUM:
            dark += 1
        if luma > 170:
            bright += 1
            band = min(2, (index // 320) // band_height)
            bands[band] += 1
        if max(r, g, b) >= ACCENT_MIN and max(r, g, b) - min(r, g, b) >= ACCENT_SPREAD:
            accent += 1

    return {
        "dark": dark / total,
        "accent": accent / total,
        "bright": bright / total,
        "meanLuma": luma_sum / total,
        "brightTop": bands[0] / max(1, bright),
        "brightMid": bands[1] / max(1, bright),
        "brightLow": bands[2] / max(1, bright),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    args = parser.parse_args()

    names = sorted({p.stem for p in args.after.glob("*.png")})

    header = f"{'screen':<12} {'dark':>16} {'accent':>16} {'mean luma':>16}"
    print(header)
    print("-" * len(header))

    for name in names:
        after_path = args.after / f"{name}.png"
        before_path = args.before / f"{name}.png"

        after = stats(after_path)
        if not before_path.exists():
            print(
                f"{name:<12} {after['dark']:>15.1%} {after['accent']:>15.1%} "
                f"{after['meanLuma']:>15.1f}   (after only)"
            )
            continue

        before = stats(before_path)
        print(
            f"{name:<12} "
            f"{before['dark']:>7.1%} -> {after['dark']:>5.1%} "
            f"{before['accent']:>7.1%} -> {after['accent']:>5.1%} "
            f"{before['meanLuma']:>7.1f} -> {after['meanLuma']:>5.1f}"
        )

    print("\nwhere the bright pixels sit (after only)")
    for name in names:
        after = stats(args.after / f"{name}.png")
        print(
            f"  {name:<12} top {after['brightTop']:>5.0%}  mid {after['brightMid']:>5.0%}  "
            f"low {after['brightLow']:>5.0%}"
        )

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
