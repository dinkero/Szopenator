#!/usr/bin/env python3
"""Is every control on every screen actually reachable?

The bug this exists to catch is not visual and no vision model would find it
reliably: on Settings at 1440x900 three buttons rendered below the fold *and*
`document.documentElement.scrollHeight === 900`, so the page could not scroll to
them. `Export profile` and `Import profile` were, functionally, not in the app.

The 2253-test suite is silent on this by construction. jsdom has no layout: every
one of those buttons is present in the accessibility tree, has the right name and
fires its handler when clicked programmatically. `getByRole('button', { name:
'Export profile' })` passes on a screen the player cannot reach.

So the check has to run in a real engine, and it has to be a measurement rather
than a picture. For each screen this walks every interactive element and asks the
only question that matters: can a human get to it? That is true if it is inside
the viewport already, or if the container it lives in can scroll far enough to
bring it in. Anything else is unreachable, and the number of pixels by which it
misses is reported so a fix can be checked rather than believed.

    npm run dev:renderer &
    .venv-playwright/bin/python scripts/reach_probe.py

Exits non-zero if anything is unreachable, so it can gate a commit.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).parent))
from screenshot import DEFAULT_URL, SCREENS, VIEWPORT  # noqa: E402

# The probe drives the app, so the playing screens would need the whole
# note-pressing apparatus for no extra coverage: their controls are the same
# chrome measured on the idle screen.
PROBE_SCREENS = [name for name in SCREENS if name not in ("drill-live", "results")]

# Measured in the page, because the answer depends on the scroll container each
# element actually sits in, and that is a computed-style question the Python side
# cannot answer without a round trip per element.
REACH_JS = r"""
() => {
  const focusable = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

  // The nearest ancestor that can actually scroll this element into view.
  // `overflow: auto` alone is not enough — a container with `auto` and no
  // excess content does not scroll, which is exactly the Settings failure.
  const scrollParent = (el) => {
    let node = el.parentElement;
    while (node !== null && node !== document.body) {
      const style = getComputedStyle(node);
      const scrolls = /(auto|scroll|overlay)/.test(style.overflowY);
      if (scrolls && node.scrollHeight > node.clientHeight + 1) return node;
      node = node.parentElement;
    }
    return document.scrollingElement;
  };

  const unreachable = [];
  for (const el of document.querySelectorAll(focusable)) {
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') continue;

    const box = el.getBoundingClientRect();
    if (box.width === 0 && box.height === 0) continue;

    const scroller = scrollParent(el);
    const view = scroller === document.scrollingElement
      ? { top: 0, bottom: window.innerHeight, left: 0, right: window.innerWidth }
      : scroller.getBoundingClientRect();

    // How far the scroller could still travel in each direction. An element
    // below the fold is fine if there is that much scroll left to spend.
    const downRoom = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
    const upRoom = scroller.scrollTop;

    const missBelow = Math.max(0, box.bottom - view.bottom - downRoom);
    const missAbove = Math.max(0, view.top - box.top - upRoom);
    const miss = Math.max(missBelow, missAbove);

    if (miss > 1) {
      unreachable.push({
        label: (el.getAttribute('aria-label') || el.innerText || el.value || el.type || el.tagName)
          .trim().slice(0, 48),
        tag: el.tagName.toLowerCase(),
        missPx: Math.round(miss),
        top: Math.round(box.top),
        bottom: Math.round(box.bottom),
      });
    }
  }

  const doc = document.scrollingElement;
  return {
    unreachable,
    docScrollHeight: doc.scrollHeight,
    docClientHeight: doc.clientHeight,
  };
}
"""


def probe(page, name: str, url: str) -> list[dict]:
    page.goto(url, wait_until="networkidle")
    page.wait_for_selector("text=Daily Challenge", timeout=15_000)

    for label in SCREENS[name]:
        page.get_by_role("button", name=label, exact=True).first.click()

    if name == "drill-idle":
        page.wait_for_selector("text=Ready?", timeout=10_000)

    page.wait_for_timeout(500)

    result = page.evaluate(REACH_JS)
    bad = result["unreachable"]

    if bad:
        print(f"  {name}: {len(bad)} UNREACHABLE")
        for item in bad:
            print(f"      {item['tag']} {item['label']!r} misses by {item['missPx']}px")
    else:
        print(f"  {name}: ok")

    return bad


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default=DEFAULT_URL)
    parser.add_argument("--only", action="append", choices=sorted(SCREENS))
    args = parser.parse_args()

    wanted = args.only or PROBE_SCREENS

    total = 0
    with sync_playwright() as p:
        browser = p.chromium.launch()
        context = browser.new_context(viewport=VIEWPORT)
        page = context.new_page()

        for name in wanted:
            try:
                total += len(probe(page, name, args.url))
            except Exception as exc:  # noqa: BLE001
                print(f"  {name}: FAILED — {exc}", file=sys.stderr)
                total += 1

        browser.close()

    print(f"\n{total} unreachable control(s) across {len(wanted)} screen(s)")
    return 1 if total else 0


if __name__ == "__main__":
    raise SystemExit(main())
