# Szopenator — Visual Overhaul, Workshop, Battle (Plan)

Round goal: stop reading as "a competent React app with neon colours" and start reading as
a shipped arcade-cyberpunk game. Three deliverables — a **visual overhaul**, a **Workshop**
practice mode, and a **Battle** mode.

Companion to `.kilo/plans/1786967767568-szopenator-piano-game-plan.md`, which remains the
authoritative product plan. This file covers one round of work and does not supersede it.

Status: **awaiting approval.** No source files edited yet.

Baseline at time of writing: **61 test files / 1793 tests, all passing** (verified, not
assumed). `git log` head `0d19170`.

---

## 1. Scope

**In scope:** visual overhaul, Workshop, Battle.

**Explicitly out of scope this round — do not start:**

- Microphone sing-back (Phase 3)
- Weekly challenges
- The three unbuilt drills: Chord Quest, Inversion Ladder, Ear Echo, Blues Jam,
  Hilton Marathon

Workshop is a *practice surface*, not a delivery vehicle for those drills. See the scope
fence in §6.

---

## 2. Verification pass

Every premise was checked against the code rather than taken on faith.

### 2.1 Confirmed as stated

| Claim | Evidence |
|---|---|
| Engine is monophonic | `TimelineNote.note: MidiNote` singular (`core/exercise/timeline.ts:72-87`); `exerciseNotes` returns `MidiNote[]` (`timeline.ts:134-138`); `index` and `timeMs` are welded together at `timeline.ts:206-213` (`timeMs: firstNoteMs + index * noteMs`) so two notes **cannot** share an onset. Same pattern in `core/exercise/chunkTimeline.ts:142-149`. |
| Chord/progression theory exists and is tested | `buildChord` (`core/theory/chord.ts:161`), `chordSymbol` (`:200`), `identifyChord` (`:229`), `chordPitchClasses` (`:216`); `diatonicChords` (`core/theory/romanNumeral.ts:176`), `progressionInKey` (`:189`), `transposeProgression` (`:210`). |
| Combo escalation is specified and partly built | `audio/stems.ts` is complete and covered by 24 tests: `tierForCombo`, `activeStems`, `comboIntensity`, `nextStemThreshold`, `stemEnteringAt`, `stemTransition`. `audio/AdaptiveMusic.ts` implements the stems and the filtered downsweep (`:270-279`). XP tiers agree: `core/progression/xp.ts:26-31` → 100/50/25/10 ⇒ 1.5/1.3/1.15/1.05. |
| Randomness must be seeded | `seededRandom` at `data/drills.ts:437-451` (FNV-1a hash + xorshift32). |
| `core/` purity is machine-enforced | `eslint.config.js:57-95` — `no-restricted-imports` on sibling layers plus `no-restricted-globals` banning `window`, `document`, `navigator`, `performance` inside `src/core/**`. |

### 2.2 Corrections to the brief

**(a) `identifyChord` is not a sufficient seam for boss-weakness detection.**

Probed directly:

```
C maj triad        [60,64,67]     → [{root:0, major}]                        ok
C maj + octave     [60,64,67,72]  → [{root:0, major}]                        ok (set dedupes)
C maj + stray D    [60,62,64,67]  → [{root:0, add9}]                         NOT "C major + 1 extra"
C6                 [60,64,67,69]  → [{0,major6}, {9,minor7}]                 ambiguous by design
dim7               [60,63,66,69]  → 4 equally valid roots                    ambiguous by design
C/E first inv      [64,67,72]     → [{root:0, major}]                        ok
buildChord C/D     [50,60,64,67]  → [{root:0, add9}]                         slash bass lost
```

It requires exact pitch-class **set equality** (`chord.ts:238`), so it yields **no partial
credit** and **cannot see a slash bass**. Battle needs a thin set-arithmetic wrapper.
`identifyChord` is retained for the honest "what did you actually play?" readout, where its
deliberate ambiguity is correct.

**(b) The combo curve is more finished than "partly built"; the gap is *above* 100.**

`comboIntensity` clamps at the top stem tier (`stems.ts:53-56`). There are exactly four
stems and four tiers. Extending the curve therefore means adding **headroom above 100**,
not inventing a fifth stem.

**(c) `seededRandom` has limited entropy and mutable state.**

It returns a closure over a single int32 with 100 000 distinct outputs per draw. Adequate
for a boss, but each draw sequence must be seeded per purpose
(`` seededRandom(`${seed}:phase2`) ``) and never shared across concerns, or two draws
silently correlate.

### 2.3 Blockers not mentioned in the brief

**(d) The display font does not exist.** `ui/theme/theme.css:60,62` name `'Rajdhani'` and
`'JetBrains Mono'`. Neither is vendored: **zero** `.woff/.woff2/.ttf/.otf` files in the
repo, **zero** `@font-face` rules, not in `package.json`. `--font-display` currently falls
through to `system-ui` on macOS and `Bahnschrift` on Windows. The app's typographic voice —
explicitly the arcade half of the aesthetic — is not shipping. Under the strict CSP
(`index.html:6-9`, no `font-src`, so `default-src 'self'` blocks all remote fonts) it must
be self-hosted. This is a shared contract every screen depends on ⇒ Wave 0.

**(e) `RECENT_HIT_LIMIT = 12`** (`game/useDrillSession.ts:124`). The lane's colour map is
fed from `recentHits`. A four-note chord burns four slots, so only ~3 chord positions stay
coloured. Chords break this.

**(f) Playwright is not installed.** No `node_modules/.bin/playwright`, no Python
`playwright` module. The "screenshot it" requirement cannot currently be met. Mitigation
verified: the renderer serves standalone outside Electron (`npx vite --port 5199` → HTTP
200, CSP meta intact), so screenshots need no Electron harness.

**(g) `components.css:697-750`** already hardcodes opaque hex colours for the keyboard
diagram, in violation of the token rule, despite the file's own header comment claiming
otherwise. A3 cleans this up as part of the overhaul.

---

## 3. Decisions

### 3.1 Evenness vs chords

Measured rather than assumed:

| Performance | ioiCV | evenness | composite (100 acc / 100 timing) |
|---|---|---|---|
| Monophonic, perfectly even | 0.00 | **100** | 100 |
| 4×4 chords, 7 ms roll, identical velocity | 1.97 | **0** | 80 |
| 4×4 chords, **perfectly simultaneous**, identical velocity | 2.00 | **0** | 80 |

A flawless chord performance scores **zero** on evenness, and it gets *worse the better you
play*, because tighter chords mean smaller intra-chord IOIs. Composite caps at 80 ⇒ grade C
(`S` needs 97, `core/scoring/scoring.ts:41-47`). Gold mastery requires `evenness >= 85`
(`core/progression/mastery.ts:22`), so a chord drill could **never** gold. This is worse
than "wrecks the metric" — it makes success unreachable.

**Decision: group the IOI set by onset, and replace the lost signal with attack uniformity.
Do not touch the composite weights.**

Evenness becomes group-aware. For polyphonic input it is the mean of three unitless terms,
each clamped to the existing `EVENNESS_CV_CEILING` of `0.25`:

1. `groupVelocityCV` — CV over each group's **mean** velocity → "is every chord the same
   weight?"
2. `groupIoiCV` — CV over **inter-group** onset intervals → "is the pulse steady?"
   (a chord is **one** onset)
3. `attackTerm` — mean within-group onset spread, normalised against
   `CHORD_SPREAD_TOLERANCE_MS = 45` → "do the chord's notes land together?"

45 ms sits between the `perfect` (35) and `great` (70) windows
(`core/scoring/scoring.ts:26-30`), so a chord spread inside the perfect window reads as
tight. Tunable, pinned by a test.

**Rejected alternatives:**

- *Weight evenness to zero for chord drills* — makes composite non-comparable across
  drills, silently corrupting the mastery grid and the SRS scheduler's rolling-mean
  composite (product plan §3.6). It also discards the single most teachable chord skill.
- *Pure replacement* — changes monophonic scores, invalidating every stored personal best
  and every mastery star. This is exactly the mistake `AGENTS.md` warns about for
  `inputLatencyOffsetMs`.

**Load-bearing property: monophonic bit-parity.** For a monophonic timeline every group has
size 1, so group onsets ≡ note onsets, `attackTerm` ≡ 0 and is excluded, and the formula
reduces **exactly** to today's. This is a test, and it is why all 1793 existing tests must
pass untouched.

**Deliberately not scored:** within-group *velocity balance*. Voicing a melody note louder
than the inner voices is correct technique; penalising it would teach the wrong thing. It
is computed and reported as `meanBalanceCV`, never scored.

### 3.2 Losing without shaming

**Decision: the player has no HP. There is no lose condition — only "the boss held".**

The collision is real, but it is imported from a *health-bar duel* framing. Remove the
player's health bar and it dissolves:

- **The boss has HP; the phase has a clock.** The fight ends when the clock runs out.
  Unspent boss HP is reported as a **progress fact** — "held at 38%" — not a verdict.
- **Nothing is at stake.** Battle never touches the streak (streak is Daily-only, product
  plan §3.5) and never writes a mastery star or a personal best. There is nothing to lose,
  so loss aversion has nothing to grip and shame has nothing to attach to.
- **Damage dealt banks as XP regardless of outcome.** You always leave with something
  earned.
- **The end screen is a diagnosis card, not a fail screen.** It names the phase that held
  and *what specifically resisted* — "the ii–V–I phase held: your Dm7 landed clean, the G7
  arrived spread" — and its single primary action is a Workshop room preloaded with exactly
  that chord.

A lost battle therefore **is** the SRS mechanism firing visibly: it hands you the drill.
That is the route back in.

**Copy fence, enforced by test** (extending the existing guards at `ui/App.test.tsx:439`
and `:535`): Battle screens must never match
`/\bfail|failed|lose|lost|defeat|game over|you died\b/i`. Permitted vocabulary: *held*,
*survived*, *still standing*, *unfinished*.

### 3.3 Arcade vs cyberpunk

**Decision: 90% arcade cabinet, 10% cyberpunk. Specifically — late-90s Japanese
rhythm-arcade chrome, rendered in a cool near-black neon palette.**

Reference points, named:

- **Primary — beatmania IIDX / DDR cabinet UI.** Numbers are enormous, tabular, and
  permanently on screen. The playfield is a hard-edged vertical well with one
  screaming-bright judgement line. Grades are a single huge glyph. Judgement text is short,
  all-caps, and *punched in* with a scale-pop in ≤120 ms — never faded.
- **Secondary — Rez / Lumines.** For a background that *reacts to performance* rather than
  decorating the screen. This is what `--combo-intensity` already gestures at.
- **Tertiary, deliberately narrow — Blade Runner 2049 / Ghost in the Shell.** Palette, haze
  and material only. **Not** typography, and explicitly **not** the "glowing translucent
  panels floating in space" cliché, which is the exact failure mode the game-feel skill
  warns about.

**Tiebreak rule — what committing means operationally:**

- **Arcade wins layout, typography and feedback.** Fixed HUD furniture, tabular numerals,
  huge grade glyphs, judgement text over the lane, instant punch-in.
- **Cyberpunk wins palette, material and ambience only.** Near-black surfaces, the existing
  neon tokens, scanlines, haze, chromatic fringe at high combo.
- **When they conflict, arcade wins.** A results card is a diegetic angled arcade plate with
  a 140 px grade glyph — not a translucent HUD window.

**Explicitly rejected**, because these are what make a game read as a themed web app:
floating glass panels, faux-terminal text-scramble effects, `SYSTEM ONLINE` boot chrome,
rain, and uniform-radius cards in an even grid.

---

## 4. Wave 0 — shared contracts (serial, on `main`, before any fan-out)

Nothing forks until all of this is merged and green. Five contracts.

### Contract A — polyphonic timeline

Key design call: **a chord is N expected notes in 1 onset group — not 1 expected note
carrying N pitches.**

`index` is load-bearing across `NoteLane`'s `resolved: ReadonlyMap<number, TimingGrade>`,
`HitResult.noteIndex`, `LiveHit.noteIndex`, and `LiveScorer`'s slot array. Changing its
cardinality would touch all of them and every test asserting on them. The scorer *already*
matches per pitch and must continue to — each chord tone genuinely is a separately-matched
expectation. What the lane and the evenness metric lack is only the *simultaneity fact*. So
the change is purely additive:

```ts
// core/exercise/timeline.ts — additive only
export interface TimelineNote {
  readonly index: number;         // unchanged: unique per note, dense, 0-based
  readonly note: MidiNote;
  readonly timeMs: number;
  readonly durationMs: number;
  readonly finger: Finger | null;
  readonly isCrossing: boolean;
  readonly groupIndex: number;    // NEW — which onset group
  readonly groupSize: number;     // NEW — how many notes share it
}

export interface NoteGroup {
  readonly groupIndex: number;
  readonly timeMs: number;
  readonly noteIndices: readonly number[];
  readonly notes: readonly MidiNote[];
}

export interface NoteTimeline {
  /* ...all existing fields unchanged... */
  readonly groups: readonly NoteGroup[];   // NEW
  readonly isPolyphonic: boolean;          // NEW
}
```

**Back-compat invariant, asserted by test:** for every monophonic timeline,
`groupIndex === index`, `groupSize === 1`, `groups.length === notes.length`,
`isPolyphonic === false`.

New builder alongside the existing ones. `buildTimeline` and `buildChunkTimeline` are not
modified beyond populating the two new fields:

```ts
export function buildChordTimeline(spec: ChordTimelineSpec): NoteTimeline;

export interface ChordTimelineSpec {
  readonly chords: readonly { notes: readonly MidiNote[]; symbol: string }[];
  readonly bpm: number;
  readonly beatsPerChord: number;
  readonly countOffBeats: number;
}
```

### Contract B — chord scoring

```ts
// core/scoring/scoring.ts
export interface EvennessResult {
  /* existing fields kept */
  readonly attackSpreadMs: number;   // NEW, 0 for monophonic
  readonly meanBalanceCV: number;    // NEW, reported never scored
}

export const CHORD_SPREAD_TOLERANCE_MS = 45;
export const CHORD_MATCH_WINDOW_MS = 200;   // reuses the number already established
                                            // at core/scoring/scoring.test.ts:226

export function computeEvennessGrouped(
  samples: readonly { velocity: number; onsetMs: number; groupIndex: number }[]
): EvennessResult;
```

`computeEvenness` keeps its exact signature (public and tested). `scoreAttempt` keeps its
exact signature and routes internally on `timeline.isPolyphonic`; the monophonic path is
bit-identical to today.

Chord identity for Battle lands in a **new** module, so no Wave 1 agent has to edit
`chord.ts`:

```ts
// core/theory/chordMatch.ts — NEW FILE
export interface ChordMatch {
  readonly matched: boolean;
  readonly missingPitchClasses: readonly PitchClass[];
  readonly extraPitchClasses: readonly PitchClass[];
  readonly rootPresent: boolean;
  readonly bassCorrect: boolean | null;   // null when no slash bass demanded
}

export function matchChordAttempt(
  played: readonly MidiNote[],
  target: ChordSpec
): ChordMatch;
```

This supplies the partial credit and slash-bass awareness that `identifyChord` structurally
cannot (§2.2a).

### Contract C — theme tokens and the vendored font

I own `theme.css` for Wave 0 only, then hand exclusive ownership to A3.

- **Vendor the display and mono faces** into `assets/fonts/`, with `@font-face` in
  `theme.css`. Self-hosted, `font-display: block`, Latin subset. No CDN — the CSP has no
  `font-src`, so remote fonts are blocked by `default-src 'self'`.
- Add `--combo-overdrive` (0→1 across combo 100→250) plus `overdriveIntensity(combo)` in
  `audio/stems.ts`. This extends the existing curve above its ceiling **without** adding a
  fifth stem, since there are only four (§2.2b).
- Add arcade and feature tokens up front so no Wave 1 agent needs to touch `theme.css`:
  `--judge-*`, `--boss-hp`, `--boss-hp-drain`, `--phase-*`, `--workshop-*`,
  `--chamfer-sm/md/lg`.
- Fix `ui/components/NoteLane.tsx:259`, which hardcodes
  `'600 11px system-ui, sans-serif'` and bypasses `--font-display` entirely.

### Contract D — screen routing

`ui/App.tsx` `Screen` union gains `{ name: 'workshop' }` and `{ name: 'battle' }`;
`ui/screens/Home.tsx` gains two nav buttons in `.home-nav`. Both screens land as **stubs**
(heading + back button + test). Consequence: neither feature agent ever edits `App.tsx` or
`Home.tsx`.

### Contract E — session plumbing, then frozen

`game/useDrillSession.ts` is modified **only** in Wave 0, then frozen for the round:

- `countOffBeats` override support (`buildTimeline` already accepts 0 —
  `timeline.ts:186-198` rejects only negative/non-integer).
- A `restart()` fast path that skips the idle overlay, for Workshop's instant loop.
- `RECENT_HIT_LIMIT` becomes group-aware so chords do not starve the lane's colour map
  (§2.3e).
- An `attemptCount` opt-out, because a Workshop loop must not inflate the count and
  permanently spend the daily clean-first bonus (`useDrillSession.ts:617`).

### Also in Wave 0

- Test shape: `src/core/testing/chordFixtures.ts`, the monophonic-parity test, and the
  adversarial case list (extra notes, wrong octave, rolled chord, omitted third, doubled
  root, held sustain, empty input, chord played as arpeggio, one note held over from the
  previous chord).
- Install Playwright into a Python venv **outside** `package.json` (the skill's helpers are
  Python; the shipped dependency tree stays untouched).
- Add a `dev:renderer` script for the standalone Vite server verified in §2.3f.

---

## 5. Dependency graph

```mermaid
graph TD
    W0["WAVE 0 - serial, on main
    A polyphonic timeline - B chord scoring + chordMatch
    C tokens + vendored font - D routing stubs
    E useDrillSession, then FROZEN
    plus Playwright, test shape"]

    A1["A1 - WORKSHOP
    game-feel agent"]
    A2["A2 - BATTLE
    game-feel agent"]
    A3["A3 - VISUAL OVERHAUL
    game-feel agent"]

    W2["WAVE 2 - serial
    cross-links - lost battle to Workshop route
    screenshot pass - full suite"]

    W0 --> A1
    W0 --> A2
    W0 --> A3
    A1 --> W2
    A2 --> W2
    A3 --> W2

    A1 -.->|"consumes tokens, never edits theme.css"| A3
    A2 -.->|"consumes tokens, never edits theme.css"| A3
```

**Serial:** Wave 0 entirely. Then Wave 2 entirely.

**Parallel:** A1, A2, A3 — three worktrees, zero shared files.

**Why Wave 0 cannot be parallelised:** contracts A, B and E are a single change set. The
polyphonic timeline is the input to grouped evenness, which is the input to the chord
match, which is what Battle scores against. Splitting them creates precisely the
unstable-contract merge storm that fanning out early is supposed to avoid.

---

## 6. File ownership — no file appears twice

### A1 · Workshop

```
src/data/workshop.ts                  NEW   room catalogue (seeded; reuses diatonicChords/progressionInKey)
src/data/workshop.test.ts             NEW
src/core/workshop/loop.ts             NEW   pure loop / tempo-nudge state machine
src/core/workshop/loop.test.ts        NEW
src/game/useWorkshopSession.ts        NEW   wraps the FROZEN useDrillSession
src/game/useWorkshopSession.test.ts   NEW
src/ui/screens/Workshop.tsx           OWNS  (Wave-0 stub -> full screen)
src/ui/screens/Workshop.test.tsx      NEW
src/ui/theme/workshop.css             NEW   consumes tokens only
```

Design intent: free practice, no streak stakes. Player picks combos, chord vocabulary,
progressions or timing and loops it. Training-room feel — instant restart, tempo nudges,
immediate feedback, no ceremony between attempts.

### A2 · Battle

```
src/core/battle/boss.ts               NEW   seeded generation
src/core/battle/phase.ts              NEW   phase progression, weakness rotation
src/core/battle/damage.ts             NEW   reads tierForCombo; never edits stems.ts
src/core/battle/diagnosis.ts          NEW   the "boss held" card content
src/core/battle/*.test.ts             NEW   incl. seed reproducibility + copy fence
src/data/bosses.ts                    NEW
src/data/bosses.test.ts               NEW
src/game/useBattleSession.ts          NEW
src/game/useBattleSession.test.ts     NEW
src/ui/screens/Battle.tsx             OWNS  (Wave-0 stub -> full screen)
src/ui/screens/Battle.test.tsx        NEW
src/ui/components/BossHealth.tsx      NEW
src/ui/components/BossHealth.test.tsx NEW
src/ui/theme/battle.css               NEW   consumes tokens only
```

Design intent: seeded boss, multiple phases. Each phase names the chord or progression the
boss is vulnerable to; playing it correctly takes HP. Phases change the demand so one
memorised shape cannot clear a fight. Damage scales with the **existing** combo tiers
(`tierForCombo`) so stacking clean hits escalates visibly and audibly.

### A3 · Visual overhaul

```
src/ui/theme/theme.css                OWNS EXCLUSIVELY (handed over after Wave 0)
src/ui/theme/components.css           OWNS
src/ui/theme/progression.css          OWNS
src/ui/theme/stats.css                OWNS
src/ui/components/NoteLane.tsx        OWNS  (+ .test.tsx)
src/ui/components/Keyboard.tsx        OWNS  (+ .test.tsx)
src/ui/components/Hud.tsx             OWNS
src/ui/components/ResultsCard.tsx     OWNS  (+ .test.tsx)
src/ui/components/PersonalBestCelebration.tsx  OWNS
src/ui/screens/Home.tsx               OWNS  (+ .test.tsx)
src/ui/screens/ScaleRunner.tsx        OWNS  (+ .test.tsx)
src/ui/screens/SkillTree.tsx          OWNS
src/ui/screens/MasteryGrid.tsx        OWNS
src/ui/screens/Stats.tsx              OWNS
src/ui/screens/Settings.tsx           OWNS
assets/fonts/**                       OWNS  (populated in Wave 0)
```

### Frozen for the whole round — nobody edits after Wave 0

`game/useDrillSession.ts`, `ui/App.tsx`, `core/exercise/timeline.ts`, `core/scoring/**`,
`core/theory/**`, `audio/stems.ts`, `audio/AdaptiveMusic.ts`, `midi/**`.

Any agent that believes it needs a change here **stops and reports** rather than editing.

### Structural conflict avoidance

- `theme.css` has exactly one owner (A3), and A1/A2 get every token they need pre-landed in
  Wave 0. This is the most likely conflict and it is designed out rather than coordinated.
- A1 and A2 write only their own CSS file.
- A3 restyles `ScaleRunner.tsx` but never `useDrillSession.ts`; A1 wraps
  `useDrillSession.ts` but never touches `ScaleRunner.tsx`.
- A3's `Home.tsx` restyle happens *after* Wave 0 has already added the two nav buttons.

### Scope fence (load-bearing)

Workshop and Battle **must not** write mastery cells or personal bests.

- Workshop is a practice surface, not a scored drill. No streak stakes, and no stars
  either: `cellId` is a strict three-part `drillId:tonic:hand`
  (`core/progression/mastery.ts:244`), and `core/stats/keyProgress.parseCellCoordinates`
  returns `null` on anything else. Registering new drill ids risks silent data loss in the
  stats layer, and writing cells would corrupt the SRS rolling mean.
- Battle awards XP only.
- This also keeps Workshop from quietly becoming Chord Quest / Inversion Ladder, which are
  out of scope (§1).

---

## 7. Definition of done

- `npm run lint`, `npm run typecheck`, `npm test` clean — per wave and at the end.
- **All 1793 existing tests pass unmodified.** Any existing test that needs changing is
  treated as a design error in the Wave 0 contract, not as a test to update. Estimated ~235
  new tests ⇒ ~2030 total.
- Monophonic scoring parity proven by test, not by inspection (§3.1).
- Seeded boss reproducibility proven: same seed ⇒ identical phases, chords and HP.
- Adversarial chord cases covered: extra notes, wrong octave, rolled chord, omitted third,
  doubled root, held sustain, empty input, chord-as-arpeggio, note held over from the
  previous chord.
- Copy fences by test: no staff-notation vocabulary, no `H` for B-natural, no fingering
  overclaim, no fail/lose/shame vocabulary on the Battle screens.
- Every new colour is a token in `theme.css`; no hardcoded hex outside it. Includes cleaning
  up the pre-existing violation at `components.css:697-750` (§2.3g).
- **Screenshots taken and looked at** via the standalone Vite server, at: Home, ScaleRunner
  idle, ScaleRunner mid-combo, Results, Workshop, Battle mid-phase, Battle diagnosis.
  Before/after pairs for the existing screens. No visual improvement is reported that has
  not been viewed.

### Hard rules that visual and gameplay work both tend to break

1. No staff notation anywhere — not in a tooltip, not as decorative texture.
2. `Bb`, never `H`.
3. Never imply the app detected which finger was used.
4. `src/core/` stays pure.
5. Colours are tokens in `theme.css`, never hardcoded — including in canvas drawing code.
6. Strict CSP: no CDN fonts, no remote assets.
7. Copy coaches, never shames. Every celebration is skippable and never blocks input.

### Toolchain reminder

Every shell invocation needs:

```sh
export PATH="$HOME/.nvm/versions/node/v24.14.1/bin:$PATH"
```

`npm run dev` / `start` / `preview` strip `ELECTRON_RUN_AS_NODE` via `env -u`.

---

## 8. Open questions blocking Wave 0

1. **Font choice.** Typography is the arcade half of the aesthetic and currently is not
   shipping at all (§2.3d). A display face must be vendored. Rajdhani is already named in
   the tokens and is SIL Open Font License, so it is the low-risk pick — but it is a fairly
   soft, rounded semi-condensed, a middling fit for hard arcade chrome. Alternatives with
   the same permissive licensing and a harder edge exist. Keep Rajdhani, or pick something
   more cabinet-like and update the token?

2. **Playwright install.** Proposal: a Python venv outside `package.json`, leaving the
   shipped dependency tree untouched (~130 MB of Chromium on disk). Acceptable, or use an
   already-installed browser?

---

## 9. Notes for implementing agents

- Load the `szopenator-game-feel` skill **before** any visual decision; it overrides generic
  design advice.
- Read `AGENTS.md` and the product plan
  (`.kilo/plans/1786967767568-szopenator-piano-game-plan.md`) before making design calls.
- Extend the existing combo escalation curve; do not invent a second combo system.
- Reuse the existing chord and progression theory; do not rebuild it.
- The note lane is canvas + `requestAnimationFrame` reading the attempt clock directly. Do
  not lift per-frame values into React state.
- Particles must be pooled and capped. Screen shake is a transform on a wrapper, never on an
  element containing the hit line.
- Component tests assert on accessible text and roles. If a text label becomes an icon, keep
  an accessible name.
