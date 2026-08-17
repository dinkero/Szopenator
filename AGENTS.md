# Szopenator — Agent Conventions

Cyberpunk piano-practice game. Electron + React + TypeScript + Vite + Tone.js.
Developed on macOS, shipped as a Windows `.exe`. Driven by a Yamaha P-145 over USB-MIDI.

The authoritative plan lives at `.kilo/plans/1786967767568-szopenator-piano-game-plan.md`.
Read it before making design decisions.

## Toolchain

Node is **not on the default PATH** on the dev Mac. Every shell invocation needs:

```sh
export PATH="$HOME/.nvm/versions/node/v24.14.1/bin:$PATH"
```

Scripts: `npm run dev`, `npm run build`, `npm run start`, `npm run dist:win`, `npm test`,
`npm run lint`, `npm run typecheck`, `npm run format`.

VS Code's integrated terminal exports `ELECTRON_RUN_AS_NODE=1`. That makes Electron boot
as plain Node, so `require('electron')` returns a path string and the app dies with
`Cannot read properties of undefined (reading 'isPackaged')`. The `dev`, `start`, and
`preview` scripts strip it via `env -u`. If you launch Electron by hand, do the same.

Main and preload build to CommonJS (`out/main/main.cjs`, `out/preload/preload.cjs`) even
though `package.json` is `type: module`, because a CJS preload can run with
`sandbox: true` while an ESM preload cannot.

## Hard rules

1. **`src/core/` is pure.** No DOM, no audio, no Electron, no React, no I/O, no
   `performance.now()`. Timestamps are passed in as plain numbers. This is enforced by
   ESLint (`no-restricted-imports` / `no-restricted-globals` on `src/core/**`), not just
   by convention. If you need a clock in core, take it as an argument.
2. **No staff notation in v1.** Ever. The player cannot read notation. Use the piano-roll
   falling-note lane, the 88-key diagram, and letter names. This applies to every screen,
   every tooltip, every results card.
3. **International note names.** `Bb` is B-flat, `B` is B-natural. The repo name is Polish
   but the Polish convention (`H` = B-natural, `B` = B-flat) must never appear. It would
   silently corrupt every chord symbol taken from the book.
4. **Fingering is prescribed, never detected.** MIDI cannot tell you which finger pressed
   a key. Display finger numbers as guidance; never score them, never claim to see them.
5. **App code lives in the repo root.** `.kilo/` holds Kilo tooling and plans only. Never
   add app dependencies inside `.kilo/`.
6. **The PDF and the MP3s are reference material.** Do not ship them, do not depend on
   them at runtime, do not commit the PDF (it is gitignored).

## Layering

```
src/core/      pure logic, 100% unit tested   <- no imports from anything below
src/midi/      Web MIDI, virtual keyboard, SMF recorder
src/audio/     Tone.js engine, metronome, sfx, adaptive music
src/game/      React state, session/drill orchestration
src/ui/        screens + components
src/data/      curriculum, skill tree, quest templates
electron/      main, preload, storage
```

Dependencies point downward only. `core/` sits at the bottom and knows nothing about the
layers above it. This is what lets the UI be restyled or replaced without touching the
teaching logic.

## Runtime seams worth knowing

**One input bus.** `midi/InputBus` is the single funnel for notes. `MidiEngine` (real
piano) and `VirtualKeyboard` (computer keys + clickable diagram) both publish to it, and
nothing downstream can tell them apart. The bus also owns the attempt clock: sources hand
it a `performance.now()` timestamp and it rebases to milliseconds-from-attempt-start, so
`core/` only ever sees plain numbers from zero.

**Two scorers, one truth.** `core/scoring/live` grades incrementally for juice; the
final grade always comes from `scoreAttempt` over the recorded event list. Live counters
must never decide a score. `live.test.ts` asserts the two agree.

**Tone is lazy.** Tone creates its global AudioContext on first use, so every transport
and draw call is guarded on `AudioEngine.isStarted()`. Touching them before `start()`
instantiates a context outside a user gesture, and throws outright where Web Audio is
absent. `AudioEngine.start()` must be awaited inside the click that begins a drill.

**Timing anchor.** The metronome schedules the count-off on the audio clock and returns
the audio-context time of beat one. That instant, converted to the `performance.now()`
timeline, is time zero for the lane, the scorer and the recorder alike.

**Refs are synced in effects, never during render.** React 19 can discard a render;
mutating a ref there publishes state that was never committed. `useDrillSession` sets
`phaseRef` directly at phase transitions (outside render, which is legitimate) so the
input handler never drops the first note after the count-off.

## Core build order

`theory` → `fingering` → `exercise` → `scoring` → `progression`. Each depends on the
previous. Do not start one before the one below it is tested.

## Timing and latency

`inputLatencyOffsetMs` is threaded through scoring from day one, even though the
calibration wizard ships in Phase 2. Retrofitting it later would re-tune every timing
window and invalidate every stored personal best.

Scoring consumes a plain `MidiEvent[]`, so synthetic and recorded event streams can drive
unit tests without hardware. The P-145 is on a different machine; `midi/VirtualKeyboard`
is the primary input during Mac development, not a nice-to-have.

## Enharmonics

There is no single canonical pitch-class → name map. Spelling is context-dependent: the
blues material uses flat names for black-note keys (`Bb`, not `A#`), while other contexts
need sharps. `core/theory` carries an explicit spelling preference per key context. Treat
any function that returns a note name without a spelling context as a bug.

## Tone of user-facing copy

Encouraging, specific, challenge-framed — matching the book's voice. Never "wrong".
Prefer "back up to 80 bpm and nail the crossing". Failure states coach; they never shame.

## Testing

Vitest. Every theory and scoring function is covered, including adversarial cases: extra
notes, wrong octave, rolled chords, held sustain, empty input.

The suite runs in `node` by default because the pure core is the bulk of it. UI files opt
into jsdom per-file with a `@vitest-environment jsdom` docblock, so component tests do not
slow the core down.

Two tests are worth protecting specifically:

- `src/game/drillLoop.test.ts` drives a whole attempt through the real bus, virtual
  keyboard, live scorer, recorder and SMF writer, with no React and no hardware. It is the
  proof that the vertical slice works on a Mac with no piano attached.
- `src/ui/App.test.tsx` mounts the real screen tree with no Web Audio and no Web MIDI. It
  catches broken imports, hook-order violations and crash-on-teardown bugs that
  `typecheck` cannot see.

`npm run lint`, `npm run typecheck`, and `npm test` must all be clean before a phase is
considered done.
