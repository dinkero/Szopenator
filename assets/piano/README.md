# Piano samples — drop-in contract

**There are no piano samples in this repository, and the app works fine without
them.** `audio/SamplerBank` degrades to a synthesised piano-ish voice and says so
in Settings. This file documents what to drop in if you want a real sampled grand.

Nothing here is required to build, test, run or ship the app.

## Why the repo ships without samples

A sampled grand is somebody's recording. The plan names the Salamander Grand,
which is Creative Commons licensed — but "CC licensed" is not the same as
"vendored into a git repo unattributed", and the twelve MP3 play-along tracks
already in the tree are copyrighted reference material that must never ship.

So no audio has been invented or vendored. The bank loads samples if a developer
supplies them and otherwise synthesises, which also keeps the repo small and the
install fast.

## Where the files go

Put the audio files in **`public/piano/`** in the repo root:

```
public/piano/A0.mp3
public/piano/C1.mp3
public/piano/D#1.mp3
...
public/piano/C8.mp3
```

`public/` is served at the site root by Vite in dev and copied into
`out/renderer/` by the production build, so `public/piano/C4.mp3` is fetched as
`/piano/C4.mp3` in both. No config change is needed — create the directory and the
files are picked up on the next reload.

`public/` does not exist yet. Create it; it is not gitignored, so **do not commit
the audio** unless you have cleared the licensing. Add `public/piano/` to
`.gitignore` locally if you want to be certain.

## Naming

One file per note, named `<NOTE><OCTAVE>.<ext>`:

- **Sharp spelling only**: `D#4`, never `Eb4`. This matches what published sample
  packs ship, so a downloaded set drops in unrenamed.
- **Scientific pitch**: `C4` is middle C (MIDI 60), `A0` is the lowest piano key
  (MIDI 21).
- `B` means B-natural. The Polish `H` is never valid here, as everywhere else in
  this codebase.

The sharp spelling is a *filename* convention and is confined to
`audio/samplePack.ts`. It says nothing about how notes are spelled to the player —
user-facing spelling always comes from `core/theory`'s per-key context, where the
blues material correctly gets `Bb` rather than `A#`.

## Which notes

The full list is `SAMPLED_NOTE_NAMES` in `src/audio/samplePack.ts`: one sample
every minor third from `A0` to `C8`, 30 files. Tone's `Sampler` pitch-shifts to
fill the gaps, which is inaudible at a minor third and keeps the set to a handful
of megabytes rather than hundreds.

A partial set is fine. The bank accepts any pack containing the five essential
notes (`ESSENTIAL_NOTE_NAMES`: `C2 C3 C4 C5 C6`) and fills the rest by shifting.
A pack sparser than that is *refused in favour of the synth*, because two samples
stretched across six octaves sounds worse than an honest synthesised voice.

## Format

`mp3` is requested first (see `SAMPLE_EXTENSIONS`). Change `defaultManifest()`'s
`extension` to use `ogg` or `wav`. Mixing formats in one pack is not supported —
all files must share an extension.

Mono or stereo, any sample rate the browser can decode. Trim the leading silence:
the bank triggers a note the instant it is asked to, so any padding at the head of
the file is heard directly as latency in app-voiced mode.

## Verifying it worked

Open Settings and look at the piano-voice status line:

- *"Sampled grand piano."* — the pack loaded.
- *"Synthesised piano voice — no sample set installed."* — nothing was found, or
  the pack was too sparse to use. The console has one `[SamplerBank]` line
  explaining which.

## What this is used for

Demos, ear training, ghost replay, and app-voiced mode. **Never the drill loop's
timing path.** Hybrid mode remains the default and the recommendation: the piano
voices the player's own notes acoustically at zero latency, and no sample set
changes that. Startup never blocks on this load, and a drill started while samples
are still in flight is voiced by the synth rather than delayed.
