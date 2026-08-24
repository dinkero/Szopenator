---
name: szopenator-game-feel
description: Visual and game-feel rules for Szopenator specifically — how to make the cyberpunk piano game look and feel like a shipped commercial game rather than a styled web app. Use when restyling any screen, building the note lane, keyboard diagram, HUD, results card, celebrations, or particle/shader work, and when adding animation, juice, or theme tokens. Read this before frontend-design or web-shaders so the generic advice lands on the right constraints.
---

# Szopenator Game Feel

This is a **game**, not a dashboard. The failure mode to avoid is the app reading as
"a competent React app with neon colours" — cards in a grid, uniform rounded corners,
evenly spaced flex rows, a gradient header. Real games have deliberate focal hierarchy,
non-uniform density, diegetic framing, and things that move because they are alive.

Load `frontend-design` alongside this for aesthetic direction, `web-shaders` for GLSL,
`algorithmic-art` for particle/generative systems. This file overrides them wherever they
disagree, because it encodes constraints the generic skills cannot know.

## Non-negotiable constraints

These come from `AGENTS.md` and the plan. Violating them is a bug, not a style choice.

1. **No staff notation. Anywhere. Ever.** Not in a tooltip, not as a decorative flourish
   in the background, not as a texture. The player cannot read it. Pitch is communicated
   by lane position, the 88-key diagram, and letter names. A stave used "just as art"
   still teaches the wrong mental model — do not.
2. **International note names.** `Bb`, never `H`. Applies to every label you render.
3. **Fingering is prescribed, never detected.** Finger numbers are guidance. No visual
   may imply the app saw which finger was used — no "finger accuracy" meter, no
   per-finger heat colouring on the keyboard, no ghost that shows fingering.
4. **`src/core/` stays pure.** Visual work never reaches into core. If a component needs a
   derived value, compute it in `ui/` or take it as a prop. ESLint enforces this.
5. **Copy coaches, never shames.** No "WRONG", no red X-es as primary feedback. A miss
   reads as "back up to 80 bpm and nail the crossing".
6. **Every celebration is skippable** and never blocks input.

## The performance budget is the design constraint

The lane runs at sixteenth notes. The feel rule is *audio + visual response within one
frame of every hit, 60 fps, nothing blocking input*. This dictates architecture:

- **The lane is canvas, driven by `requestAnimationFrame`, reading the attempt clock
  directly — not React state.** See `src/ui/components/NoteLane.tsx`. A React re-render
  per frame drops frames. Never "improve" the lane by lifting per-frame values into
  `useState`.
- **Juice that runs per-frame belongs on the canvas or on a compositor-only CSS property.**
  Animate `transform` and `opacity`. Never animate `width`, `top`, `box-shadow`,
  `filter: blur()` or anything that triggers layout or paint on a per-frame path.
- **Particles: pool and cap them.** Allocation per hit causes GC hitches, and a hitch at
  sixteenth notes is felt as a timing error by the player. Fixed-size pool, dead particles
  recycled, hard ceiling on live count.
- **Screen shake is a transform on a wrapper element**, decaying over ~120 ms, amplitude
  scaled by combo tier. Never shake an element that contains the hit line — the player is
  aiming at it.
- **Profile before you elaborate.** If a frame budget is blown, the drill is unplayable and
  the visuals have made the product worse, not better.

## Theme tokens are the contract

`src/ui/theme/theme.css` owns the palette, type, spacing and radii as CSS custom
properties. Canvas code reads them through `themeColour()` so the theme stays restylable.

- **Never hardcode a colour in a component or in canvas drawing code.** Add a token.
- `--combo-intensity` (0→1) is driven from JS as combo tiers escalate. Saturation, bloom,
  particle density and shake all key off it. Use it rather than inventing a parallel
  signal.
- Unlockable visual themes are a shipped feature. Any new colour must be a token, or it
  will not reskin and the unlock will look broken.

## Where the visual weight belongs

Rank order of what the player looks at. Design effort should follow this, not be spread
evenly:

1. **The hit line and the notes about to cross it.** This is the game. It deserves the
   most contrast, the sharpest edges, the brightest glow.
2. **The keyboard diagram directly beneath**, spatially locked to the lane so the mapping
   is instant.
3. **Combo / evenness HUD** — peripheral, readable without looking at it. Evenness is the
   book's central technical goal: it is a bar of per-note velocity dots, and it should be
   beautiful, because it is the thing the player is actually training.
4. Everything else — quest cards, XP bar, navigation — is framing. It should feel like a
   game's shell (diegetic panels, angled cuts, machined detail) but must not compete.

## Making it read as a game, not a web app

Concrete moves that break the "AI-coded app" impression:

- **Break the grid.** Real game UIs use asymmetry, angled clips (`clip-path`), overlapping
  layers, and elements that bleed off-edge. Uniform 8px-radius cards in a 3-column grid is
  the tell.
- **Non-uniform corners.** A panel with one chamfered corner and three sharp ones reads as
  designed hardware. Four identical radii reads as Bootstrap.
- **Depth through layering, not shadow.** Inset panels, scanline overlays, a background
  that parallaxes slightly behind foreground chrome.
- **Typography with a voice.** `--font-display` is condensed/technical for a reason. Numbers
  — combo, bpm, score — are the game's typography. Set them large, tabular, with real
  weight contrast. Never render a score in body font.
- **State is communicated by motion.** A locked skill node is dim *and* still; unlocking it
  is an event with a sound. A mastery cell that is one grade from gold should pulse
  faintly. Incomplete cells glow — the plan says so.
- **Idle is not static.** Ambient drift in the background, a slow scanline, a breathing
  glow on the primary CTA. A frozen screen reads as a mockup.
- **Transitions are directional.** Entering a drill pushes in; backing out pulls back.
  Framer Motion is already a dependency. Use shared layout transitions so the mastery cell
  the player tapped becomes the drill header rather than cross-fading.

## Juice spec (from the plan, §6)

Do not invent a different escalation curve — this one is tuned and partly implemented.

- **Combo tiers at 10 / 25 / 50 / 100.** Each tier adds a music stem (hat → bass → arp →
  pad), raises neon saturation and bloom, increases particle density, adds subtle shake.
- **Breaking the combo cuts the added stems on the next beat** with a filtered downsweep.
  The visual must match the audio: desaturate over the same interval, not instantly.
- **Ghost replay** draws as translucent hollow outlines, offset to one side, in
  `--grade-ghost`, without finger numbers. It must never be mistakable for a target note.
- **New personal best → full-screen celebration**, skippable.
- **Streak decay is shown explicitly** ("streak 21 → 19"). Loss aversion is the point; make
  it legible and a little uncomfortable, never punitive in tone.
- **Grade colours** are tokens: `--grade-perfect` / `great` / `good` / `miss` / `ghost`.
  Mastery tiers are `--tier-bronze` / `silver` / `gold`.

## Electron and CSP reality

- `index.html` sets a strict CSP: `script-src 'self'`, `style-src 'self' 'unsafe-inline'`,
  `img-src 'self' data:`. **No CDN fonts, no external stylesheets, no remote assets.**
  Any webfont must be vendored into the repo and self-hosted, or the app ships broken.
- The renderer is Chromium only. You may use modern CSS freely — `clip-path`,
  `backdrop-filter`, container queries, `color-mix()` — without fallbacks. Do not add
  vendor-prefix noise or browser-support shims.
- Ships as a Windows `.exe` but is developed on macOS. Font stacks must name a real Windows
  face (`Bahnschrift`, `Cascadia Mono`) or vendor the font. Do not assume macOS system
  fonts are present.
- WebGL is available if a shader background is genuinely warranted, but it competes with
  Tone.js and the lane for frame budget. Prefer canvas 2D or CSS unless the effect cannot
  be done otherwise. Guard for context-creation failure.

## Verification

Restyling is not done until it is proven not to have broken the game.

- `npm run lint`, `npm run typecheck`, `npm test` all clean. 61 test files, ~1793 tests.
- `src/ui/App.test.tsx` mounts the real screen tree with no Web Audio and no Web MIDI. It
  catches hook-order violations and crash-on-teardown. If a visual change requires a
  browser API, guard it — do not weaken the test.
- Component tests assert on **accessible text and roles**. Restyling must keep labels
  reachable; if you replace a text label with an icon, keep an accessible name.
- Several tests assert on teaching correctness — that the blues scale is spelled with
  flats, that the app never claims to see fingering. If a visual change trips those, the
  visual change is wrong.
- Use the `webapp-testing` skill to drive the running app with Playwright and screenshot
  it. Look at the screenshots. Do not declare a visual improvement you have not seen.
- `npm run dev` needs `export PATH="$HOME/.nvm/versions/node/v24.14.1/bin:$PATH"` and
  strips `ELECTRON_RUN_AS_NODE`.
