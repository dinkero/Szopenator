#!/usr/bin/env python3
"""Battle screenshots at the two states the generic script cannot reach.

`scripts/screenshot.py` reaches each screen by clicking from Home, which lands
Battle on its pre-fight prompt. The states worth looking at are the two it
cannot get to: a phase actually running, and the diagnosis card.

It also prints a layout report. That is not a substitute for looking at the
picture, but it is a check a picture cannot give precisely: whether text is
clipped, whether anything overflows its container, whether the vendored display
font actually resolved, and whether the colours came from tokens rather than
falling through to a browser default.

Usage:

    npm run dev:renderer &
    .venv-playwright/bin/python scripts/battle_shots.py --out screenshots/after
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

DEFAULT_URL = "http://localhost:5199/"
VIEWPORT = {"width": 1440, "height": 900}

# Facts about the rendered screen that a layout bug would show up in, and that
# are awkward to judge by eye: overflow, clipping, and whether a token actually
# resolved rather than falling through to a UA default.
PROBE = """
() => {
  const report = {};

  const seen = (selector) => {
    const el = document.querySelector(selector);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);

    /*
     * Overflow, measured only where the measurement means something.
     *
     * `clientWidth`/`clientHeight` are 0 on a non-replaced inline element, so
     * the naive `scrollWidth > clientWidth` test reports every `<span>` as
     * clipped — which it did, on both of the big tabular numerals, and neither
     * was actually clipped. Restricted to elements that establish a box, and
     * reported as the overflow *amount* so a 1px rounding artefact is
     * distinguishable from text that genuinely does not fit.
     */
    const inline = s.display.startsWith('inline') && s.display !== 'inline-block';
    return {
      w: Math.round(r.width),
      h: Math.round(r.height),
      x: Math.round(r.x),
      y: Math.round(r.y),
      font: s.fontFamily.split(',')[0].replace(/["']/g, ''),
      size: s.fontSize,
      colour: s.color,
      display: s.display,
      overflowX: inline ? 0 : el.scrollWidth - el.clientWidth,
      overflowY: inline ? 0 : el.scrollHeight - el.clientHeight,
      // Does the text actually fit the box it was given?
      textFits: el.scrollWidth <= Math.ceil(r.width) + 1,
    };
  };

  for (const sel of [
    '.battle-screen', '.boss-health', '.boss-name', '.boss-hp-value',
    '.boss-hp-track', '.boss-hp-fill', '.phase-pips', '.battle-stage',
    '.battle-demand', '.demand-symbol', '.lane-frame', '.note-lane',
    '.diagnosis-card', '.diagnosis-headline', '.diagnosis-value',
    '.diagnosis-detail', '.diagnosis-stats',
  ]) {
    report[sel] = seen(sel);
  }

  // Anything wider than the viewport is a horizontal-scroll bug.
  report.overflowsViewport = document.documentElement.scrollWidth > window.innerWidth + 1;

  // Tokens that must have resolved to a real value, not the empty string.
  const root = getComputedStyle(document.documentElement);
  report.tokens = Object.fromEntries(
    ['--boss-hp', '--boss-hp-drain', '--phase-live', '--phase-held',
     '--phase-cleared', '--phase-pending', '--chamfer-lg', '--font-display']
      .map((t) => [t, root.getPropertyValue(t).trim()])
  );

  report.pips = [...document.querySelectorAll('.phase-pip')].map((p) => ({
    name: p.querySelector('.pip-name')?.textContent,
    state: p.querySelector('.pip-state')?.textContent,
    colour: getComputedStyle(p.querySelector('.pip-mark')).backgroundColor,
  }));

  report.hp = document.querySelector('[role=meter]')?.getAttribute('aria-valuenow');
  return report;
}
"""


def report(page, label: str) -> None:
    data = page.evaluate(PROBE)
    print(f"\n=== {label} ===")
    print(json.dumps(data, indent=2, sort_keys=True))

    problems = []
    if data.get("overflowsViewport"):
        problems.append("the page scrolls horizontally")
    for selector, box in data.items():
        if not isinstance(box, dict):
            continue
        # 2px of slack: sub-pixel layout rounds, and a 1px difference is not a
        # clipped glyph.
        if box.get("overflowX", 0) > 2 or box.get("overflowY", 0) > 2:
            problems.append(
                f"{selector} overflows by {box.get('overflowX')}x{box.get('overflowY')}"
            )
        if not box.get("textFits", True):
            problems.append(f"{selector} text does not fit its box")
    for token, value in (data.get("tokens") or {}).items():
        if not value:
            problems.append(f"{token} did not resolve")

    print("PROBLEMS:", "; ".join(problems) if problems else "none")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default=DEFAULT_URL)
    parser.add_argument("--out", default=Path("screenshots/after"), type=Path)
    args = parser.parse_args()

    args.out.mkdir(parents=True, exist_ok=True)

    with sync_playwright() as p:
        browser = p.chromium.launch()
        context = browser.new_context(viewport=VIEWPORT, device_scale_factor=2)
        page = context.new_page()
        page.on("console", lambda m: print(f"  console[{m.type}]: {m.text}", file=sys.stderr)
                if m.type in ("error", "warning") else None)
        page.on("pageerror", lambda e: print(f"  PAGE ERROR: {e}", file=sys.stderr))

        page.goto(args.url, wait_until="networkidle")
        page.wait_for_selector("text=Daily Challenge", timeout=15_000)
        page.get_by_role("button", name="Battle", exact=True).first.click()
        page.wait_for_timeout(700)

        page.screenshot(path=str(args.out / "battle-ready.png"))
        report(page, "ready")

        # Mid-phase. The count-off is two beats, so a short wait lands inside
        # the phase with the lane running and the boss bar live.
        page.get_by_role("button", name="Begin", exact=True).click()
        page.wait_for_timeout(2600)
        page.screenshot(path=str(args.out / "battle-midphase.png"))
        report(page, "mid-phase")

        # The diagnosis card. Reached by stopping rather than by waiting out
        # every phase, which is also the path a player who leaves takes.
        page.get_by_role("button", name="Stop", exact=True).click()
        page.wait_for_timeout(900)
        page.screenshot(path=str(args.out / "battle-diagnosis.png"))
        report(page, "diagnosis")

        text = page.inner_text("body")
        banned = ["fail", "failed", "lose", "lost", "defeat", "game over", "you died"]
        hits = [w for w in banned if f" {w}" in f" {text.lower()}"]
        print("\nCOPY FENCE:", "VIOLATED by " + ", ".join(hits) if hits else "clean")

        browser.close()

    print(f"\nwritten to {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
