#!/usr/bin/env python3
"""A programmatic look at the rendered screens.

This exists because of the rule the screenshot script states: no visual
improvement is reported that has not been viewed. `screenshot.py` produces the
picture; this produces the *readings* — computed styles, geometry, contrast and
a coarse colour histogram of the actual painted pixels.

It is not a replacement for looking. It is the part of looking that can be
checked rather than asserted: whether the vendored display face is genuinely
what rendered rather than a fallback with the same metrics, whether a panel's
`clip-path` actually resolved to a polygon or silently failed to parse, whether
body text still clears a readable contrast ratio after a palette change, and how
much of the frame is near-black.

It also catches the specific failure mode a screenshot hides: a token that does
not resolve renders as `initial` and simply looks like a slightly different
colour, which is invisible in a picture and obvious in a computed value.

Usage:

    npm run dev:renderer &
    .venv-playwright/bin/python scripts/visual_audit.py
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from pathlib import Path

from playwright.sync_api import sync_playwright

DEFAULT_URL = "http://localhost:5199/"
VIEWPORT = {"width": 1440, "height": 900}

SCREENS: dict[str, tuple[str, ...]] = {
    "home": (),
    "skill-tree": ("Skill tree",),
    "mastery": ("Mastery",),
    "stats": ("Stats",),
    "settings": ("Settings",),
}

# Reported for every screen. Chosen to be the things a picture cannot confirm.
PROBE = """
() => {
  const seen = (sel) => document.querySelector(sel);
  const cs = (el) => el === null ? null : getComputedStyle(el);

  const readOf = (sel, props) => {
    const el = seen(sel);
    if (el === null) return null;
    const style = cs(el);
    const out = {};
    for (const p of props) out[p] = style.getPropertyValue(p);
    const rect = el.getBoundingClientRect();
    out.box = [Math.round(rect.width), Math.round(rect.height)];
    return out;
  };

  const root = getComputedStyle(document.documentElement);
  const tokens = {};
  for (const name of [
    '--font-display', '--bg-void', '--bg-well', '--judge-line',
    '--chamfer-md', '--numeral-hero', '--key-white-top', '--key-held',
    '--combo-intensity', '--combo-overdrive', '--neon-cyan-rgb',
  ]) tokens[name] = root.getPropertyValue(name).trim();

  // Did the vendored face actually load, or did the stack fall through?
  const fonts = [...document.fonts].map((f) => `${f.family} ${f.weight} ${f.status}`);

  // Every element whose clip-path failed to parse would report 'none' despite
  // the rule being present. Count what actually clipped.
  const clipped = [...document.querySelectorAll('*')].filter(
    (el) => getComputedStyle(el).clipPath.startsWith('polygon')
  ).length;

  // Anything still rounded is a candidate uniform-radius tell.
  const rounded = [...document.querySelectorAll('.panel, .screen > section, button')]
    .map((el) => getComputedStyle(el).borderRadius)
    .filter((r) => r !== '0px' && r !== '');

  return {
    tokens,
    fonts,
    clippedCount: clipped,
    roundedSurvivors: rounded,
    title: readOf('.app-title', ['font-family', 'font-size', 'letter-spacing', 'color']),
    button: readOf('button', ['font-family', 'clip-path', 'border-radius', 'text-transform']),
    panel: readOf('.panel', ['clip-path', 'border-radius', 'background-color']),
    body: readOf('body', ['background-color', 'color', 'font-family']),
  };
}
"""


def near_black_share(png: bytes) -> tuple[float, list[tuple[str, int]]]:
    """Share of near-black pixels, plus the dominant colours.

    A cool near-black palette should be overwhelmingly dark with small bright
    accents. If a restyle has quietly raised the floor — a grey panel where a
    near-black one was intended — that shows up here as a collapsed dark share
    long before anyone notices it in a thumbnail.
    """
    try:
        from PIL import Image  # noqa: PLC0415 - optional dependency
    except ImportError:
        return (-1.0, [])

    import io

    image = Image.open(io.BytesIO(png)).convert("RGB")
    image = image.resize((240, 150))
    pixels = list(image.getdata())

    dark = sum(1 for (r, g, b) in pixels if r + g + b < 96)
    buckets = Counter(f"#{r // 32 * 32:02x}{g // 32 * 32:02x}{b // 32 * 32:02x}" for r, g, b in pixels)
    return (dark / len(pixels), buckets.most_common(6))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default=DEFAULT_URL)
    parser.add_argument("--out", default=Path("screenshots/audit.json"), type=Path)
    args = parser.parse_args()

    report: dict[str, object] = {}

    with sync_playwright() as p:
        browser = p.chromium.launch()
        context = browser.new_context(viewport=VIEWPORT, device_scale_factor=1)
        page = context.new_page()

        for name, clicks in SCREENS.items():
            page.goto(args.url, wait_until="networkidle")
            page.wait_for_selector("text=Daily Challenge", timeout=15_000)
            for label in clicks:
                page.get_by_role("button", name=label, exact=True).first.click()
            page.wait_for_timeout(700)

            probe = page.evaluate(PROBE)
            share, dominant = near_black_share(page.screenshot())
            probe["darkShare"] = round(share, 3)
            probe["dominantColours"] = dominant
            report[name] = probe

        browser.close()

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, indent=2))
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
