#!/usr/bin/env python3
"""Screenshots of the renderer, for looking at.

The rule this exists to serve: no visual improvement is reported that has not
been viewed. A restyle is the one kind of change where the test suite is close to
silent — `npm test` will happily confirm that an illegible screen still has the
right accessible names — so the only honest check is a picture.

Runs against the standalone Vite server rather than Electron. The renderer serves
fine outside Electron (`npm run dev:renderer`), so there is no need for an
Electron harness, a build, or a packaged app to see a screen.

Requires the venv described in `.gitignore`, which is deliberately outside
`package.json`:

    python3 -m venv .venv-playwright
    .venv-playwright/bin/pip install playwright
    .venv-playwright/bin/playwright install chromium

Usage:

    npm run dev:renderer &
    .venv-playwright/bin/python scripts/screenshot.py --out screenshots/before
    .venv-playwright/bin/python scripts/screenshot.py --only home --out screenshots/after

Screens are reached by clicking the same buttons a player clicks, by accessible
name. That is deliberate: a navigation path that no longer works is itself
something worth finding out about, and it keeps this file from growing a private
idea of the app's routing.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

DEFAULT_URL = "http://localhost:5199/"

# Desktop-first: this ships as a Windows .exe and is played at a piano, not on a
# phone. 1440x900 is a realistic laptop, and tall enough to show a full lane.
VIEWPORT = {"width": 1440, "height": 900}

# name -> the buttons to click, in order, from Home.
SCREENS: dict[str, tuple[str, ...]] = {
    "home": (),
    "workshop": ("Workshop",),
    "battle": ("Battle",),
    "skill-tree": ("Skill tree",),
    "mastery": ("Mastery",),
    "stats": ("Stats",),
    "settings": ("Settings",),
}


def capture(page, name: str, path: Path, url: str) -> None:
    """One screen, from a fresh load.

    Reloading between screens rather than navigating back keeps each shot
    independent: a screen that only renders correctly when reached by one
    particular path is a bug, not something to work around here.
    """
    page.goto(url, wait_until="networkidle")

    # The boot screen holds until the profile loads over the preload bridge,
    # which does not exist outside Electron — the store falls back to defaults,
    # so this resolves, but not instantly.
    page.wait_for_selector("text=Daily Challenge", timeout=15_000)

    for label in SCREENS[name]:
        page.get_by_role("button", name=label, exact=True).first.click()

    # Screen transitions are 180 ms; fonts are `font-display: block`, so a shot
    # taken too early would show the layout with no type in it at all.
    page.wait_for_timeout(700)

    path.parent.mkdir(parents=True, exist_ok=True)
    page.screenshot(path=str(path))
    print(f"  {path}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default=DEFAULT_URL)
    parser.add_argument("--out", default="screenshots", type=Path)
    parser.add_argument(
        "--only",
        action="append",
        choices=sorted(SCREENS),
        help="Capture only these screens. Repeatable.",
    )
    args = parser.parse_args()

    wanted = args.only or list(SCREENS)

    with sync_playwright() as p:
        browser = p.chromium.launch()
        # A fixed scale factor, so a before/after pair is comparable pixel for
        # pixel rather than only impressionistically.
        context = browser.new_context(viewport=VIEWPORT, device_scale_factor=2)
        page = context.new_page()

        failures: list[str] = []
        for name in wanted:
            try:
                capture(page, name, args.out / f"{name}.png", args.url)
            except Exception as exc:  # noqa: BLE001 - report and continue
                # One unreachable screen must not cost the whole pass; a partial
                # set of shots is still worth having.
                print(f"  {name}: FAILED — {exc}", file=sys.stderr)
                failures.append(name)

        browser.close()

    if failures:
        print(f"\n{len(failures)} screen(s) failed: {', '.join(failures)}", file=sys.stderr)
        return 1

    print(f"\n{len(wanted)} screen(s) written to {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
