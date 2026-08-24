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

Taking the picture is only half of the rule; the other half is looking at it, which
an agent with no image input cannot do unaided. The `vision` skill covers that:

    python3 ~/.config/kilo/skill/vision/see.py screenshots/before/home.png --prompt ui
    python3 ~/.config/kilo/skill/vision/see.py \
        screenshots/before/home.png screenshots/after/home.png --prompt compare

Note that the DOM is the better authority for anything measurable — whether an
element is clipped or overlapping is a `boundingBox()` question, not a visual one.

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
    # The three that matter most to a visual pass, and the three the click-path
    # model above cannot express, because reaching them means *playing*.
    "drill-idle": ("Start the challenge",),
    "drill-live": ("Start the challenge",),
    "results": ("Start the challenge",),
}

# How many notes fit in one beat, per the drill header's own wording.
SUBDIVISIONS = {"quarter": 1, "eighth": 2, "sixteenth": 4, "triplet": 3}


def note_spacing_ms(page) -> float:
    """Milliseconds between notes, read off the drill header.

    Parsed from the screen rather than assumed, because the daily is seeded by
    day: its tempo and subdivision change, and a hardcoded interval would drift
    out of time on some dates and not others — which is the worst kind of flaky.
    """
    import re

    header = page.locator(".drill-header").inner_text()
    match = re.search(r"(\w+) notes · (\d+) bpm", header)
    if match is None:
        return 500.0

    per_beat = SUBDIVISIONS.get(match.group(1).lower(), 1)
    return (60_000 / int(match.group(2))) / per_beat


def play_notes(page, count: int) -> None:
    """Plays the notes the drill is actually asking for, in time.

    Two things here are deliberate, and the shots are wrong without either.

    **It presses what the diagram highlights.** `.key-target` is the next note
    the session says it wants, and the diagram publishes to the same input bus
    the P-145 does. Pressing fixed physical keys instead — as this first did —
    plays C major into whatever key the seeded daily picked, and scores nothing.

    **It plays in time.** Pressing as fast as the DOM allows lands every note
    roughly 160 ms early, which the scorer correctly grades as a miss, so the
    combo never leaves zero and a "mid-combo" screenshot is a lie about the
    product. Pacing to the drill's own note spacing is what makes the escalated
    lane in the shot the same escalated lane a player would see.
    """
    spacing = note_spacing_ms(page)
    hold = max(8, spacing * 0.35)

    # Scheduled against a fixed origin, not by sleeping between notes.
    #
    # Each round trip through the CDP bridge costs a few milliseconds, and
    # sleeping `spacing` between notes accumulates that overhead: measured, it
    # drifts about 30 ms per note, so a run that starts inside the perfect window
    # walks out through great, good and into a miss within a dozen notes, and
    # the combo breaks for reasons that have nothing to do with the app. An
    # absolute schedule absorbs the overhead instead of compounding it.
    import time

    origin = time.monotonic() * 1000

    def sleep_until(offset_ms: float) -> None:
        remaining = origin + offset_ms - time.monotonic() * 1000
        if remaining > 0:
            page.wait_for_timeout(int(remaining))

    def press(index: int) -> bool:
        # Resolved to a concrete element *once*, before pressing.
        #
        # `.key-target` is the next note owed, so it moves to a different key the
        # instant the note-on lands — a locator re-queried for the release would
        # already be pointing at the following note, and would release a key that
        # was never pressed. The note would then hang on and every subsequent
        # note would read as a chord.
        target = page.query_selector(".key-target")
        if target is None:
            return False
        target.dispatch_event("pointerdown")
        sleep_until(index * spacing + hold)
        target.dispatch_event("pointerup")
        sleep_until((index + 1) * spacing)
        return True

    # Phase-align to the beat, using the app's own reported error.
    #
    # A steady tempo is only half of playing in time — the schedule also has to
    # *start* on the grid, and where it starts is set by whenever the count-off
    # happened to end, which headless is arbitrary. So: play one note, read the
    # signed error the drill itself reports, and shift the origin by it. One note
    # is spent buying a run that is genuinely on the beat, which is the whole
    # difference between a mid-combo screenshot and a picture of a broken game.
    if not press(0):
        return

    delta = page.query_selector(".judgement-delta")
    if delta is not None:
        # The minus sign rendered on screen is U+2212, not a hyphen.
        text = delta.inner_text().replace("\u2212", "-").replace(" ms", "").strip()
        try:
            # Negative is early, so the origin has to move later by that much.
            origin -= float(text)
        except ValueError:
            pass

    for index in range(1, count):
        if not press(index):
            break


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

    if name == "drill-idle":
        # The Ready overlay, before anything has been started.
        page.wait_for_selector("text=Ready?", timeout=10_000)

    elif name in ("drill-live", "results"):
        page.wait_for_selector("text=Ready?", timeout=10_000)
        page.get_by_role("button", name="Start", exact=True).click()

        # Wait for the *phase*, not for a duration.
        #
        # Chromium blocks the AudioContext without a real user gesture, so the
        # count-off falls back to timers and takes noticeably longer headless
        # than it does in the app. A fixed sleep tuned against the real thing
        # therefore starts playing during the count-off and scores nothing — the
        # Pause button is the honest signal that the attempt is live.
        page.wait_for_selector("button:text-is('Pause')", timeout=25_000)

        if name == "drill-live":
            # Deliberately short of the drill's own length.
            #
            # The daily is one octave up and back — about fifteen notes — so
            # playing "plenty" runs off the end, the attempt finishes, and the
            # shot is of the results overlay rather than of a live lane. Nine
            # notes is past the first stem tier and still comfortably mid-run,
            # which is exactly the state worth photographing.
            play_notes(page, 9)
        else:
            # Run the whole attempt out to the results plate.
            play_notes(page, 120)
            page.wait_for_selector(".results-card", timeout=40_000)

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
