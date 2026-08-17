# Szopenator — Piano Practice Game (Plan)

Cyberpunk piano-training game for Windows, driven by a Yamaha P-145 over USB-MIDI.
RPG meta-layer (daily challenge, streak, XP, skill tree, mastery grid) wrapped around
rhythm-game drills. Curriculum derived from Bill Hilton, *How To Really Play The Piano*.

Repo: `/Users/a.dorosz/Szopenator` (git, 1 commit). Plan lives in `.kilo/plans/`.

---

## 1. Locked decisions

| Topic | Decision |
|---|---|
| Dev / ship | Develop on macOS, ship Windows `.exe` (NSIS installer + portable) |
| Stack | Electron + React + TypeScript + Vite + Tone.js + Framer Motion |
| MIDI | Web MIDI API in the renderer (Chromium native, no native modules) |
| Game shape | Hybrid: RPG shell (quests/tree/streak) + rhythm-game drills |
| Player profile | Beginner-plus, good coordination, **cannot read staff notation**, trained singer, FL Studio user |
| Notation | **No staff notation anywhere in v1.** Piano-roll falling notes + keyboard diagram + letter names |
| Note names | English/international (`Bb`, never `H`), English UI |
| Curriculum start | Fingering-first: prescribed finger numbers, slow tempos, one hand, C/G/F major |
| Fingering scoring | **Prescribe only.** Display finger numbers; never claim to detect which finger was used |
| Backing audio | Fully generated in-app (Tone.js). The 12 provided MP3s are **out of scope** |
| Audio quality | Full budget: sampled piano + designed SFX + adaptive music layers |
| Sound source | **Hybrid default**: P-145's own sound voices your notes (zero latency); app supplies metronome, backing, demos, SFX. Toggle + calibration wizard to let the app voice your notes |
| Persistence | Local JSON in Electron `userData`, plus a **MIDI archive**: every attempt saved as a Standard MIDI File |
| Streak | Forgiving decay (no hard reset), escalating point multiplier |
| Daily size | ~15 min: 1 Daily Challenge (~3 min, streak-critical) + 2 quests (~6 min) |
| Piano-as-controller | Mouse/keyboard primary; piano gestures as an optional fun layer |
| Quality bar | Strict TS, ESLint + Prettier, Vitest on the pure music/scoring core. No E2E |

**Explicitly out of scope (v1):** webcam hand tracking, cloud sync/online leaderboards,
microphone sing-back (Phase 3), staff-notation reading, the provided MP3 play-along tracks.

---

## 2. Architecture

```
szopenator/                      # repo root = /Users/a.dorosz/Szopenator
├── .kilo/plans/                 # plans (this file)
├── electron/
│   ├── main.ts                  # BrowserWindow, permissions, IPC handlers
│   ├── preload.ts               # contextBridge: storage, midiArchive, app info
│   └── storage.ts               # atomic JSON read/write in app.getPath('userData')
├── src/
│   ├── core/                    # PURE, no DOM, no audio — 100% unit tested
│   │   ├── theory/              # notes, intervals, scales, chords, keys, romanNumerals
│   │   ├── fingering/           # standard scale fingerings (RH/LH, 12 keys)
│   │   ├── exercise/            # ExerciseSpec generation, note timelines
│   │   ├── scoring/             # timing windows, accuracy, evenness, grade, XP
│   │   └── progression/         # levels, mastery stars, streak, quest selection, SRS
│   ├── midi/
│   │   ├── MidiEngine.ts        # Web MIDI access, hot-plug, event normalisation
│   │   ├── VirtualKeyboard.ts   # computer-keyboard + click fallback (Mac dev)
│   │   └── recorder.ts          # capture events -> SMF bytes
│   ├── audio/
│   │   ├── AudioEngine.ts       # Tone.js transport, latency reporting
│   │   ├── Metronome.ts         # sample-accurate click, count-off
│   │   ├── SamplerBank.ts       # sampled piano for demos/ghosts
│   │   ├── AdaptiveMusic.ts     # combo-driven stem layering
│   │   └── sfx.ts               # hit / combo / break / level-up / unlock
│   ├── game/                    # React state: session runner, drill orchestration
│   ├── ui/                      # screens + components (cyberpunk theme)
│   └── data/                    # curriculum definitions, skill tree, quest templates
└── Play-along practice tracks/  # reference material only, do not ship
```

**Layering rule:** `core/` is pure TypeScript with zero imports from `midi/`, `audio/`,
`ui/`, or Electron. All game correctness lives there and is unit-tested. This is what
lets the Frontend Designer agent restyle the UI later without risking the teaching logic.

**Data flow (one drill):**
`ExerciseSpec` (core) → `NoteTimeline` (core) → renderer schedules audio (audio) +
falling notes (ui) → `MidiEngine` emits normalised events → `ScoringEngine` (core)
matches events to expected notes → live `HitResult` stream drives juice → end-of-drill
`DrillResult` → `progression` awards XP/stars/streak → persisted + SMF archived.

---

## 3. Core model specifications

### 3.1 MIDI event normalisation
```ts
type MidiEvent =
  | { kind: 'noteOn';  note: number; velocity: number; time: number }
  | { kind: 'noteOff'; note: number; time: number }
  | { kind: 'sustain'; down: boolean; time: number };
```
- `time` is `performance.now()`-based, monotonic, milliseconds.
- P-145 is USB class-compliant: Note On/Off + CC64 sustain. No SysEx needed → request
  `requestMIDIAccess({ sysex: false })`.
- Handle `midiAccess.onstatechange` for hot-plug; UI shows a persistent connection chip.
- Treat Note On with velocity 0 as Note Off.

### 3.2 Scoring
Per expected note, find the nearest unmatched `noteOn` of the same pitch within ±180 ms.

- **Timing grades** (absolute, tempo-independent):
  `Perfect ≤ 35 ms`, `Great ≤ 70 ms`, `Good ≤ 120 ms`, else `Miss`.
- **Accuracy** = matched notes / expected notes. Extra notes played are `Ghost` errors
  and cost combo but not accuracy denominator.
- **Evenness** (the book's central technical goal, p.99–100) — two coefficients of
  variation over the pass:
  - `velocityCV = stdev(velocities) / mean(velocities)`
  - `ioiCV = stdev(interOnsetIntervals) / mean(interOnsetIntervals)`
  - `evenness = 100 * (1 - clamp((velocityCV + ioiCV) / 2, 0, 0.25) / 0.25)`
- **Composite** = `0.45*accuracy + 0.35*timingScore + 0.20*evenness`
- **Grade**: `S ≥ 97`, `A ≥ 92`, `B ≥ 84`, `C ≥ 72`, else `D`.
- Evenness is *displayed* as a horizontal bar of per-note velocity dots — the visual the
  book describes ("record yourself, aim for perfectly even") but live.

### 3.3 Tempo / subdivision ladder
Reuse the Hilton play-along structure as the difficulty axis (the MP3s are not shipped,
but their pedagogy is): subdivisions `whole → half → quarter → eighth → sixteenth`,
each across `60, 70, 80, 90, 100, 110, 120 bpm`. A drill instance = (key, hand config,
subdivision, bpm). One-bar count-off before every attempt.

### 3.4 Mastery stars
Per cell of the grid `(key × drill × handConfig)`:
- **Bronze** — grade ≥ B at any bpm ≤ 80
- **Silver** — grade ≥ A at bpm ≥ 100
- **Gold** — grade S at bpm 120 **and** evenness ≥ 85

### 3.5 Streak & XP economy
- `streakMultiplier = min(1 + 0.05 * streakDays, 2.5)`
- `xp = baseXp * difficultyMultiplier * (composite/100) * comboBonus * streakMultiplier`
- Streak advances when the Daily Challenge is completed.
- **Forgiving decay:** a missed day subtracts 2 days from the streak (floor 0) instead of
  resetting. Two consecutive missed days subtract 3, etc. The UI shows the decay
  explicitly ("streak 21 → 19") so loss is felt without being catastrophic.

### 3.6 Weakness targeting (SRS)
Each `(key, skill)` cell carries `lastPracticedAt` and a rolling mean composite.
Quest selection scores cells by `staleness * (100 - meanScore)` and picks the top-N with
a small random shuffle so it never feels mechanical. This directly implements the book's
"key variety" and "deep practice on the edge of ability" advice.

---

## 4. Curriculum → skill tree (from the book)

Tree branches, each node unlocking drills. Nodes gate on mastery stars, not raw XP.

- **Foundation** — keyboard geography, note names, C/G/F major one hand, evenness basics
- **Scales** (Part 4, pp.98–100) — 12 major keys, then natural/harmonic minor; hands
  separate → hands together; chunk drills (isolate a thumb-under crossing and loop it)
- **Harmony** (Part 1) — triads → inversions → voicings → dominant 7th & resolution →
  6ths/9ths/sus4/aug/dim7 → minor 7ths → bass voicings (`C/D`, `Dm7/G`) → I–IV–V Roman
  numerals and transposition
- **Blues** (Part 2) — 12-bar form + variations → blues scale in all keys → LH patterns
  and independence → grace notes → riffs → putting it together
- **Songcraft** (Part 3) — lead-sheet style chord charts (rendered as chord symbols +
  keyboard diagrams, never staff), comping rhythms, vamps/loops/grooves
- **Ear** (Part 4) — interval ID, chord-quality ID, play-back-what-you-hear; sing-back in
  Phase 3

---

## 5. Drills

**Phase 1 (build one, make it excellent):**

1. **Scale Runner** — falling notes in a piano-roll lane aligned to an on-screen 88-key
   diagram. Prescribed finger numbers ride on each note block. Count-off, then play.
   Live: combo counter, evenness ribbon, adaptive music layers. End: grade card with
   timing histogram, evenness bar, PB comparison, XP breakdown.

**Phase 2:**

2. **Chord Quest** — a chord symbol appears (`Dm7`, `Ab/C`); play it before the timer
   drains. Escalates to progressions and to Roman-numeral prompts in a rotating key.
3. **Inversion Ladder** — climb inversions of one triad up the keyboard against a clock.
4. **Ear Echo** — app plays a phrase with the sampled piano, you play it back. Difficulty
   scales note count → interval width → harmonic content.
5. **Blues Jam** — generated 12-bar backing; free improvisation over it. Scored loosely
   (in-scale ratio, rhythmic placement, phrase variety) so it stays fun, not punishing.
6. **Hilton Marathon** — the 35-stage tempo/subdivision ladder as an endurance run with
   per-stage grades and a single final score.

**Phase 3:** Sing-Back (mic + YIN pitch detection), Boss battles, weekly challenges.

---

## 6. Juice & feel (the addiction layer)

Prioritised from your answers:

- **Combo escalation** — tiers at 10/25/50/100. Each tier adds a music stem (hat → bass →
  arp → pad), raises neon saturation and bloom, increases particle density, adds subtle
  screen shake. Breaking the combo *cuts the added stems on the next beat* with a filtered
  downsweep — a physical, mixer-brain-satisfying loss signal.
- **Streak with visible loss aversion** — day counter, calendar heatmap, multiplier badge,
  and an explicit decay warning on the home screen.
- **Mastery grid** — 12 keys × skills, cells fill bronze/silver/gold. Incomplete cells
  glow faintly. One tap from a cell into the exact drill that fills it.
- **Ghost replay** — your PB attempt replays as translucent ghost notes in the lane and
  can be *heard* through the sampled piano. New PB → full-screen celebration.
- **Unlocks** — drills, keys, visual themes, sound packs, skill-tree nodes.
- **Daily Challenge (chess.com model)** — one focused ~3 min task per day, same for the
  whole day, streak-critical, with a bonus multiplier for a clean first attempt.
- **Boss battles / weekly challenge** — multi-phase, health-bar presentation (Phase 3).

Feel rules: every hit gets audio + visual + a 60 fps response within one frame; nothing
blocks input; all celebrations are skippable; failure states are never shaming — the
copy coaches ("back up to 80 bpm, your crossings are rushing") per the book's tone.

---

## 7. Audio strategy

- **Default (hybrid):** the P-145 voices your own notes acoustically → zero latency.
  The app produces metronome, count-off, backing/adaptive layers, demos, ghost playback,
  and SFX.
- **Optional "App is my sound source" toggle:** app voices your notes with the sampled
  piano / sound packs. Gated behind a **latency calibration wizard**:
  1. Report `AudioContext.baseLatency + outputLatency`.
  2. Tap-along test: user plays quarter notes with the click for 8 bars; compute mean
     signed offset; store as `inputLatencyOffsetMs` and subtract it in scoring.
  3. Show a plain-language verdict ("~14 ms — feels tight" / "~48 ms — keep piano audio on").
- Scoring always applies `inputLatencyOffsetMs`, regardless of sound source.
- **Sampled piano:** Salamander Grand subset (a few velocity layers, ~10–20 MB) loaded
  lazily — used for demos, ear training, and ghost replay only.
- **SFX pack:** designed in-app with Tone.js + short one-shots; cyberpunk palette
  (filtered noise sweeps, FM stabs, sub hits). Master chain: light bus compression +
  limiter so nothing clips when layers stack.

---

## 8. Piano-as-controller (optional fun layer)

Mouse + keyboard is the primary, always-available navigation. On top of that:

- Sustain pedal = confirm / start / retry.
- Bottom octave (A0–C1) = menu up / down / back — those keys never appear in drills.
- Gesture shortcuts: play any C major triad anywhere → jump into the C major drill;
  fast glissando up → "start Daily Challenge"; glissando down → back.
- All of it is discoverable via an on-screen hint bar and disableable in settings.

---

## 9. Implementation tasks

### Phase 0 — Foundation
1. Install Node LTS on the Mac (none present: `node`, `npm`, `rustc` all missing; only
   Python 3.9). Scaffold Vite + React + TS + Electron (electron-vite or manual
   `electron/` + `src/`) **in the repo root**, not inside `.kilo/`.
2. ESLint (typescript-eslint strict) + Prettier + Vitest; `strict: true`, `noUncheckedIndexedAccess`.
3. `electron-builder`: targets `nsis` + `portable`, `win.arch: x64`. Document that
   unsigned builds trigger SmartScreen ("More info → Run anyway").
4. `contextIsolation: true`, `nodeIntegration: false`;
   `session.setPermissionRequestHandler` auto-allows `midi`, denies everything else.
5. Root `.gitignore` (node_modules, dist, release), `AGENTS.md` (conventions + layering
   rule), npm scripts: `dev`, `build`, `dist:win`, `test`, `lint`.

### Phase 1 — Playable vertical slice
6. `core/theory`: pitch/MIDI conversion, enharmonics, intervals, major + natural/harmonic
   minor scales, triads/7ths/9ths/sus/dim/aug, inversions, key signatures. **Unit tests.**
7. `core/fingering`: standard RH/LH fingerings for 12 major scales, 1–2 octaves,
   ascending + descending. **Unit tests** (crossing points must land on the right degrees).
8. `core/exercise`: `ExerciseSpec` → `NoteTimeline` (absolute ms, given bpm + subdivision
   + count-off). **Unit tests.**
9. `core/scoring`: matcher + timing windows + evenness + composite + grade. **Unit tests**
   including adversarial cases (extra notes, wrong octave, rolled chords, held sustain).
10. `core/progression`: XP curve, level thresholds, mastery stars, streak decay, quest
    selection/SRS. **Unit tests.**
11. `midi/MidiEngine` + hot-plug + device picker UI + raw MIDI monitor panel (debug).
12. `midi/VirtualKeyboard` — computer-keyboard mapping + clickable on-screen keys, so the
    entire app is playable on the Mac with no hardware.
13. `audio/AudioEngine` + `Metronome` + count-off + `sfx` + `AdaptiveMusic` stems.
14. `midi/recorder` → Standard MIDI File writer; `electron/storage` saves each attempt to
    `userData/recordings/<date>-<drill>.mid` (openable in FL Studio) plus a JSON index.
15. **Scale Runner** screen: falling-note lane, 88-key diagram with prescribed finger
    numbers, live combo/evenness HUD, pause/retry, results card with PB comparison.
16. Home screen: streak badge, Daily Challenge card, 2 quest cards, XP bar, level.
17. Save/load profile JSON (versioned, with a `schemaVersion` and migration hook);
    export/import buttons.
18. Cyberpunk base theme: CSS variables for the palette, one shader-ish animated
    background, Framer Motion transitions. Deliberately left simple for the Frontend
    Designer agent to elaborate later.

### Phase 2 — Depth
19. Drills 2–6 (Chord Quest, Inversion Ladder, Ear Echo, Blues Jam, Hilton Marathon).
20. Skill tree screen + node unlock logic + mastery grid screen.
21. Ghost replay (render + audible playback from the archived SMF).
22. Sampled piano bank + sound packs + unlockable themes.
23. Latency calibration wizard + "app is my sound source" toggle.
24. Piano-as-controller navigation layer.
25. Stats: calendar heatmap, per-key progress charts, session history.

### Phase 3 — Extensions
26. Microphone sing-back (YIN/autocorrelation, live pitch ribbon, interval singing).
27. Boss battles + weekly challenges.
28. Optional notation-reading branch (only if you decide you want it).

---

## 10. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Input/output latency makes app-voiced notes feel mushy | Hybrid default (piano voices itself); calibration wizard; latency offset applied to scoring |
| Web MIDI blocked or device not enumerated in Electron | Permission handler in main; hot-plug listener; virtual keyboard fallback keeps the app usable |
| Can't test real MIDI on the Mac | Virtual keyboard + a recorded-MIDI replay harness for scoring tests; verify on Windows each phase |
| Scoring feels unfair (rolled chords, sustain blur) | Chord notes matched as a set within a tolerance window; sustain ignored for onset matching; tune windows against real recorded attempts |
| Unsigned Windows build flagged by SmartScreen | Document the workaround; consider a cert later |
| Scope creep — six half-finished drills | Phase 1 ships exactly one drill; no new drill starts until Scale Runner feels great |
| Prescribed fingering can't be verified | Stated honestly in-app; scoring never claims to see fingers |

---

## 11. Validation

- `npm test` — Vitest over `core/` (theory, fingering, exercise, scoring, progression).
  Target: every scoring and theory function covered, including edge cases.
- `npm run lint` clean; `tsc --noEmit` clean.
- Manual on macOS: full drill playable end-to-end via the virtual keyboard.
- Manual on Windows with the P-145: device auto-detects; hot-unplug/replug recovers;
  count-off aligns; scoring matches subjective feel; `.mid` archive opens in FL Studio.
- `npm run dist:win` produces an installer + portable exe that launch on the Windows PC.
- Feel check: play the Daily Challenge for 5 consecutive days. If you don't *want* to
  open it on day 3, the juice/loop needs rework before Phase 2 proceeds.

---

## 12. Notes for implementing agents

- Never introduce staff notation into v1 UI. Piano-roll, keyboard diagrams, letter names.
- Never import audio/DOM/Electron into `src/core/`.
- Scaffold app code in the repo root; `.kilo/` holds tooling and plans only.
- All user-facing coaching copy follows the book's tone: encouraging, specific,
  challenge-framed. Never "wrong" — prefer "back up to 80 bpm and nail the crossing".
- Chord symbols follow the book's conventions (`m`, `7`, `maj7`, `m7`, `dim`, `aug`,
  `sus4`, slash bass like `C/D`, `Dm7/G`).
- The 12 MP3 play-along tracks in the repo are reference material only — do not ship or
  depend on them. Their 35-stage tempo/subdivision ladder informs difficulty design.
- Source PDF is untracked in git; leave it that way (copyrighted material).

---

## 13. Reference: extracted source material

**Play-along track structure** (`Play-along practice tracks/How to use these play-along
tracks.rtf`): 12 major keys, ~692 s each, 35 passes — whole/half/quarter/eighth/sixteenth
notes × 60/70/80/90/100/110/120 bpm, one-bar count-off before each tempo change.
Guidance: "If you're not playing accurately, take a break and/or back up and review the
slower tempos" → implemented as automatic tempo back-off when composite drops below C.

**Book structure** (136 pp.): Part 1 Understanding Harmony (p.11) · Part 2 Improvising
12-Bar Blues (p.47) · Part 3 Lead Sheets and Comping (p.69) · Part 4 Moving On (p.95) ·
App. 1 Intervals (p.105) · App. 2 Blues scales + chord tables (p.111) · App. 3 Further
reading (p.133).

**Key quotes driving the game design** (Part 4, pp.97–100):
- "The secret of effective practice is to make it interesting. The secret of making
  practice interesting is to challenge yourself." → challenge-per-session framing.
- "Set yourself goals, big and small… it can be addictive." → quest/goal system.
- "Deep practice": working on small segments right at the edge of your ability → chunk
  drills + SRS weakness targeting.
- "Watch out for the autopilot trap." → varied prompts, rotating keys, no fixed order.
- Autopilot practice "is also a good way of 'sealing in' errors" → immediate per-note
  feedback rather than end-of-session only.
- Evenness of touch, especially at thumb-under/finger-over crossings; "record yourself"
  → the live evenness ribbon + the MIDI archive.
- "Key variety… otherwise you'll find yourself 'trapped'" → mastery grid across 12 keys.
