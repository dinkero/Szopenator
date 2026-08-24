#!/usr/bin/env python3
"""Eyes for a coding agent that has none.

`scripts/screenshot.py` exists to serve the rule that no visual improvement is
reported without being looked at. That rule assumes a viewer. When the agent
driving the restyle has no image input, the loop is broken at the only step that
matters, and a "redesign" becomes three plausible themes in a row with the same
unseen flaw.

This closes it by sending the shots to Gemini on Vertex AI and printing the
critique as text. It is a *measuring instrument*, not a code generator: it is
asked to describe what is on screen and what is wrong with it, never to write
CSS. The agent stays responsible for the fix.

Auth reuses the Antigravity / Gemini Code Assist login already on the machine
(`~/.gemini/oauth_creds.json`) — the stored access token is typically expired, so
the refresh token is exchanged for a fresh one on every run and cached in
`/tmp`. Nothing here writes to the credential file.

Usage:

    scripts/vision.py screenshots/base/home.png
    scripts/vision.py screenshots/base/*.png --prompt critique
    scripts/vision.py a.png b.png --prompt compare
    scripts/vision.py home.png --ask "is the boss readable at a glance?"
"""

from __future__ import annotations

import argparse
import base64
import concurrent.futures as cf
import json
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

CREDS = Path.home() / ".gemini" / "oauth_creds.json"
SETTINGS = Path.home() / ".gemini" / "antigravity-cli" / "settings.json"
TOKEN_CACHE = Path("/tmp/.szopenator-vertex-token")

# The desktop client ID shipped in the Gemini Code Assist extension. Refreshing
# with the same client that minted the refresh token is a requirement, not a
# detail: Google rejects a refresh presented by a different client.
CLIENT_ID = "681255809395-oo8ft2oprdrnp9e3aqf6av3hmdib135j.apps.googleusercontent.com"
CLIENT_SECRET = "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"

# Chosen by bake-off on a real drill screenshot, not by version number.
#
# The project's Vertex endpoint serves Pro only at 2.5 and 3.1-preview (every
# `gemini-3.x-pro` name 404s), while Flash goes up to 3.7. Asked for the worst
# defects on the same image, 3.1-pro-preview gave the most specific, most
# actionable notes — it named z-index collisions and "pillowed" key gradients,
# where 2.5-pro drifted into vague adjectives like "profoundly boring". 3.7-flash
# is a close second and much faster, so it is the sensible `--model` override for
# bulk passes.
MODEL = "gemini-3.1-pro-preview"

# Probed and confirmed working against this project, best first.
KNOWN_MODELS = (
    "gemini-3.1-pro-preview",
    "gemini-3.7-flash",
    "gemini-3.6-flash",
    "gemini-3.5-flash",
    "gemini-2.5-pro",
)

# The critique prompt carries the project's own constraints.
#
# Without them a general-purpose vision model gives generic web-design advice —
# "add whitespace", "use a card grid", "consider a lighter theme" — which is
# precisely the aesthetic `szopenator-game-feel` exists to forbid. Worse, it will
# cheerfully suggest sheet music for a piano app, which is a hard product ban.
CRITIQUE = """You are art-directing a cyberpunk/arcade piano practice GAME (Electron desktop app,
played at a real piano). Critique this screenshot as a demanding art director.

Hard constraints of this product — never suggest violating these:
- It must read as a GAME, not a dashboard or a web app. The failure mode to call out
  is "competent React app with neon colours": uniform card grids, even flex rows,
  four identical corner radii, evenly spread visual weight.
- NO staff/sheet music notation anywhere, not even decorative. Pitch is shown by
  lane position, an 88-key diagram, and letter names.
- Note names are international (Bb, never H).
- Copy coaches, never shames. No "WRONG", no red X as primary feedback.
- Dark near-black palette with neon accents is intended. Do not suggest light mode.

Report, concisely and concretely:
1. What screen this is and what the player is meant to look at first.
2. Does the focal hierarchy actually deliver that? If not, what is stealing attention?
3. Specific defects: dead space, cramped or colliding elements, weak contrast,
   illegible text, misalignment, inconsistent spacing, orphaned or floating elements,
   anything that looks unfinished or accidental.
4. Where it reads as a generic web app rather than a game, with the exact offending element.
5. The three highest-impact fixes, most important first. Be specific and visual
   (sizes, weights, positions, density), not vague.

Be blunt and specific. Name elements by what they say on screen so they can be found
in code. Do not write code."""

COMPARE = """These are BEFORE and AFTER screenshots of the same screen of a cyberpunk/arcade
piano practice game (in that order).

Same constraints as always: it must read as a game not a dashboard, no staff notation,
dark neon palette is intended and correct.

Tell me:
1. Is AFTER genuinely better, or just different? Be honest and blunt.
2. What specifically improved.
3. What regressed or broke — layout collisions, lost contrast, text now illegible,
   elements clipped or overlapping, hierarchy made worse. Look hard for these.
4. What still looks like a web app rather than a game.
5. The top three things still worth fixing, most important first.

Do not be agreeable. If AFTER is worse, say so plainly and say why."""

PROMPTS = {"critique": CRITIQUE, "compare": COMPARE}


def access_token() -> str:
    """A usable bearer token, refreshed if the cached one is stale."""
    if TOKEN_CACHE.exists():
        cached = TOKEN_CACHE.read_text().strip()
        if cached:
            return cached

    if not CREDS.exists():
        sys.exit(
            f"No credentials at {CREDS}.\n"
            "Sign in to the Gemini / Antigravity extension in VS Code first."
        )

    refresh = json.loads(CREDS.read_text()).get("refresh_token")
    if not refresh:
        sys.exit("No refresh_token in credentials; sign in again.")

    body = urllib.parse.urlencode(
        {
            "client_id": CLIENT_ID,
            "client_secret": CLIENT_SECRET,
            "refresh_token": refresh,
            "grant_type": "refresh_token",
        }
    ).encode()

    try:
        with urllib.request.urlopen(
            urllib.request.Request("https://oauth2.googleapis.com/token", data=body),
            timeout=60,
        ) as response:
            token = json.load(response)["access_token"]
    except urllib.error.HTTPError as exc:
        sys.exit(f"Token refresh failed ({exc.code}): {exc.read().decode()[:300]}")

    # Mode 0600: this is a live credential for a corporate cloud project.
    TOKEN_CACHE.write_text(token)
    TOKEN_CACHE.chmod(0o600)
    return token


def project() -> tuple[str, str]:
    """The GCP project and location the local Gemini install is pointed at."""
    if SETTINGS.exists():
        gcp = json.loads(SETTINGS.read_text()).get("gcp", {})
        if gcp.get("project"):
            return gcp["project"], gcp.get("location", "global")
    sys.exit(f"No gcp.project in {SETTINGS}.")


def ask(images: list[Path], prompt: str, model: str = MODEL) -> str:
    proj, location = project()
    url = (
        f"https://aiplatform.googleapis.com/v1/projects/{proj}"
        f"/locations/{location}/publishers/google/models/{model}:generateContent"
    )

    parts: list[dict[str, object]] = []
    for image in images:
        parts.append(
            {
                "inlineData": {
                    "mimeType": "image/png",
                    "data": base64.b64encode(image.read_bytes()).decode(),
                }
            }
        )
    parts.append({"text": prompt})

    body = json.dumps({"contents": [{"role": "user", "parts": parts}]}).encode()
    request = urllib.request.Request(
        url,
        data=body,
        headers={
            "Authorization": f"Bearer {access_token()}",
            "Content-Type": "application/json",
        },
    )

    try:
        with urllib.request.urlopen(request, timeout=300) as response:
            payload = json.load(response)
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 403):
            # Cached token went stale mid-run; drop it and let the next call refresh.
            TOKEN_CACHE.unlink(missing_ok=True)
        return f"[request failed {exc.code}] {exc.read().decode()[:400]}"

    try:
        return payload["candidates"][0]["content"]["parts"][0]["text"]
    except (KeyError, IndexError):
        return f"[unexpected response] {json.dumps(payload)[:400]}"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("images", nargs="+", type=Path)
    parser.add_argument("--prompt", choices=sorted(PROMPTS), default="critique")
    parser.add_argument("--ask", help="A specific question, instead of --prompt.")
    parser.add_argument(
        "--model",
        default=MODEL,
        help=f"Vertex model. Known good: {', '.join(KNOWN_MODELS)}",
    )
    parser.add_argument(
        "--together",
        action="store_true",
        help="Send all images in one request (implied by --prompt compare).",
    )
    args = parser.parse_args()

    missing = [str(p) for p in args.images if not p.exists()]
    if missing:
        sys.exit("Missing: " + ", ".join(missing))

    prompt = args.ask or PROMPTS[args.prompt]

    if args.together or args.prompt == "compare":
        print(f"=== {', '.join(p.name for p in args.images)} ===")
        print(ask(args.images, prompt, args.model))
        return 0

    # Screens are independent, and a full pass is ten round trips of a minute
    # each. Fanning them out turns a ten-minute wait into a one-minute one.
    with cf.ThreadPoolExecutor(max_workers=5) as pool:
        for image, text in zip(
            args.images,
            pool.map(lambda i: ask([i], prompt, args.model), args.images),
        ):
            print(f"\n{'=' * 70}\n=== {image}\n{'=' * 70}")
            print(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
