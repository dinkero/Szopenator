#!/usr/bin/env python3
"""Looks inside the playfield, row by row.

The whole-frame statistics in `compare_shots.py` say the drill screen's bright
pixels sit almost entirely in the bottom third — which is true and slightly
alarming, because that third is the 88-key diagram, and 52 white keys are
genuinely the brightest object on the screen no matter how the lane is styled.

That number therefore cannot answer the question that matters: *inside the
well*, is the judgement line the brightest row? The feel rules rank the hit line
and the notes about to cross it first for design effort, and a lane where the
line does not dominate its own container has failed regardless of how the frame
averages out.

So this crops to the lane element's own box and reports per-row luma, which is
the only reading that can actually confirm it.

Usage:

    npm run dev:renderer &
    .venv-playwright/bin/python scripts/lane_probe.py
"""

from __future__ import annotations

import argparse
import io
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

# Reuses the screenshot script's player rather than reimplementing it. That
# player took several attempts to get right — press what the diagram asks for,
# resolve the element before pressing, pace to the drill's own tempo, phase-align
# to the beat — and a second copy here would drift out of agreement with it and
# quietly start measuring a lane nobody is actually playing.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from screenshot import play_notes  # noqa: E402

try:
    from PIL import Image
except ImportError:  # pragma: no cover
    print("Pillow is required.", file=sys.stderr)
    raise SystemExit(1) from None

DEFAULT_URL = "http://localhost:5199/"
VIEWPORT = {"width": 1440, "height": 900}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default=DEFAULT_URL)
    parser.add_argument("--notes", type=int, default=9)
    args = parser.parse_args()

    with sync_playwright() as p:
        browser = p.chromium.launch()
        context = browser.new_context(viewport=VIEWPORT, device_scale_factor=1)
        page = context.new_page()

        page.goto(args.url, wait_until="networkidle")
        page.wait_for_selector("text=Daily Challenge", timeout=15_000)
        page.get_by_role("button", name="Start the challenge", exact=True).click()
        page.wait_for_selector("text=Ready?", timeout=10_000)
        page.get_by_role("button", name="Start", exact=True).click()
        page.wait_for_selector("button:text-is('Pause')", timeout=25_000)

        play_notes(page, args.notes)

        frame = page.locator(".lane-frame")
        png = frame.screenshot()
        # Written beside the before/after sets rather than into them: it is a
        # crop of one element, not a screen, and dropping it in `after/` makes it
        # show up in every before/after comparison as a pair that has no before.
        Path("screenshots").mkdir(parents=True, exist_ok=True)
        Path("screenshots/lane-crop.png").write_bytes(png)

        combo = page.locator(".combo-value").inner_text()
        intensity = page.evaluate(
            "() => getComputedStyle(document.documentElement).getPropertyValue('--combo-intensity')"
        )
        browser.close()

    image = Image.open(io.BytesIO(png)).convert("RGB")
    width, height = image.size
    pixels = image.load()

    rows: list[tuple[int, float, tuple[int, int, int]]] = []
    for y in range(height):
        total = 0.0
        peak = (0, 0, 0)
        peak_luma = -1.0
        for x in range(0, width, 4):
            r, g, b = pixels[x, y]
            luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
            total += luma
            if luma > peak_luma:
                peak_luma = luma
                peak = (r, g, b)
        rows.append((y, total / (width / 4), peak))

    brightest = max(rows, key=lambda row: row[1])
    print(f"lane crop: {width}x{height}   combo={combo}   --combo-intensity={intensity}")
    print(f"brightest row: y={brightest[0]} ({brightest[0] / height:.0%} down)  "
          f"mean luma {brightest[1]:.1f}  peak rgb {brightest[2]}")

    print("\nrow profile (every 5% of lane height)")
    for fraction in range(0, 101, 5):
        y = min(height - 1, int(height * fraction / 100))
        row = rows[y]
        bar = "#" * int(row[1] / 2)
        print(f"  {fraction:>3}%  luma {row[1]:>6.1f}  {bar}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
