/**
 * Sample-pack manifests: what a piano sample set looks like, and what to do when
 * one is not there.
 *
 * Kept separate from `SamplerBank` and free of any Tone.js import, so the logic
 * that decides *which* files to ask for, *whether* a pack is usable and *what to
 * tell the developer* can be unit tested without an AudioContext. `SamplerBank`
 * then only has to load what this module names.
 *
 * Like `./stems`, this does not live in `src/core/` — it is an audio-asset
 * concern rather than teaching logic — but it obeys the same purity discipline:
 * no I/O, no DOM, no Tone.
 *
 * ## Why there are no samples in this repository
 *
 * There are none, and none should be added casually. A sampled grand is
 * someone's recording; the Salamander Grand the plan names is Creative Commons
 * licensed, but "CC licensed" is not "drop it in a git repo unattributed", and
 * the twelve MP3s already in the tree are copyrighted reference material that
 * must never ship. So the bank is built to work without any samples at all, and
 * to pick them up if a developer supplies them. See `assets/piano/README.md` for
 * the exact drop-in contract.
 */

import { pitchClassName, type MidiNote } from '../core/theory/pitch';

/**
 * Where sample files are expected, relative to the served root.
 *
 * Vite serves `public/` at the root, so a file at `public/piano/C4.mp3` is
 * fetched as `/piano/C4.mp3` in dev and in the packaged app alike.
 */
export const SAMPLE_BASE_URL = '/piano/';

/**
 * Note names the bank asks for, one every minor third.
 *
 * Tone's `Sampler` pitch-shifts to fill the gaps, and a minor third is the
 * usual compromise: close enough that the shifting is not audible as chipmunking,
 * sparse enough that the whole set is a handful of megabytes rather than
 * hundreds. Sixteen files covers A0 to C8.
 */
export const SAMPLED_NOTE_NAMES: readonly string[] = [
  'A0',
  'C1',
  'D#1',
  'F#1',
  'A1',
  'C2',
  'D#2',
  'F#2',
  'A2',
  'C3',
  'D#3',
  'F#3',
  'A3',
  'C4',
  'D#4',
  'F#4',
  'A4',
  'C5',
  'D#5',
  'F#5',
  'A5',
  'C6',
  'D#6',
  'F#6',
  'A6',
  'C7',
  'D#7',
  'F#7',
  'A7',
  'C8',
];

/**
 * The minimum set that still sounds like a piano across the drill range.
 *
 * A pack with only these five files is accepted rather than refused: the whole
 * point of the degradation ladder is that partial assets are better than none,
 * and a developer testing with a handful of notes should not be told their pack
 * is invalid.
 */
export const ESSENTIAL_NOTE_NAMES: readonly string[] = ['C2', 'C3', 'C4', 'C5', 'C6'];

/** Container formats tried, in preference order. */
export const SAMPLE_EXTENSIONS: readonly string[] = ['mp3', 'ogg', 'wav'];

/**
 * Sharp names are used in filenames because that is the convention every
 * published piano sample set follows, and matching it means a downloaded pack
 * can be dropped in unrenamed.
 *
 * This is a *filename* convention only and is deliberately isolated here. It is
 * not a claim about how notes are spelled to the player: user-facing spelling
 * always comes from `core/theory`'s per-key context, where the blues material
 * gets `Bb` rather than `A#`. And `B` here means B-natural, as everywhere else
 * in this codebase.
 */
export function sampleFileName(noteName: string, extension: string): string {
  // Sharps become `s` in some published packs; `#` is the more common form and
  // is URL-encoded on the way out rather than renamed.
  return `${noteName}.${extension}`;
}

/** Full URL for one sample. */
export function sampleUrl(noteName: string, extension: string, baseUrl = SAMPLE_BASE_URL): string {
  return `${baseUrl}${encodeURIComponent(sampleFileName(noteName, extension))}`;
}

export interface SamplePackManifest {
  /** Human name, shown in settings. */
  readonly name: string;
  readonly baseUrl: string;
  readonly extension: string;
  /** Note names the pack claims to provide. */
  readonly noteNames: readonly string[];
}

/**
 * The manifest the bank tries first.
 *
 * `extension` is a claim, not a fact — nothing here has touched the disk. The
 * bank discovers what is actually present by attempting to load it, which is the
 * only honest way to find out from a renderer with no filesystem access.
 */
export function defaultManifest(
  overrides: Partial<SamplePackManifest> = {}
): SamplePackManifest {
  return {
    name: 'Sampled grand',
    baseUrl: SAMPLE_BASE_URL,
    extension: SAMPLE_EXTENSIONS[0] ?? 'mp3',
    noteNames: SAMPLED_NOTE_NAMES,
    ...overrides,
  };
}

/** Maps a manifest to the `note -> url` shape Tone's Sampler wants. */
export function manifestUrls(manifest: SamplePackManifest): Record<string, string> {
  const urls: Record<string, string> = {};
  for (const noteName of manifest.noteNames) {
    urls[noteName] = sampleUrl(noteName, manifest.extension, manifest.baseUrl);
  }
  return urls;
}

/**
 * How the bank is currently voicing notes.
 *
 * `synth` is not an error state. It is the documented fallback, and the only
 * state a developer with no samples will ever see.
 */
export type VoiceSource =
  /** Nothing built yet. */
  | 'idle'
  /** Fetching and decoding samples. */
  | 'loading'
  /** Real samples are playing. */
  | 'sampled'
  /** Samples absent or unusable; a synthesised piano-ish voice is playing. */
  | 'synth';

export interface PackAssessment {
  /** True when enough of the pack loaded to be worth using. */
  readonly usable: boolean;
  /** Note names that failed to load. */
  readonly missing: readonly string[];
  /** Note names that loaded. */
  readonly present: readonly string[];
  /**
   * Developer-facing explanation. Never shown to the player: they get a short
   * status line, not a list of absent files.
   */
  readonly explanation: string;
}

/**
 * Decides whether a partially loaded pack is worth using.
 *
 * A pack is usable when it covers the essential spine of the keyboard. Anything
 * sparser is refused in favour of the synth, because a sampler with two notes
 * pitch-shifts them across six octaves and sounds far worse than an honest
 * synthesised voice.
 */
export function assessPack(
  manifest: SamplePackManifest,
  loadedNoteNames: readonly string[]
): PackAssessment {
  const loaded = new Set(loadedNoteNames);
  const present = manifest.noteNames.filter((n) => loaded.has(n));
  const missing = manifest.noteNames.filter((n) => !loaded.has(n));

  if (present.length === 0) {
    return {
      usable: false,
      missing,
      present,
      explanation: `No piano samples found at ${manifest.baseUrl}. Using the synthesised voice instead — see assets/piano/README.md to add a sample set.`,
    };
  }

  const essentialsMissing = ESSENTIAL_NOTE_NAMES.filter((n) => !loaded.has(n));

  if (essentialsMissing.length > 0) {
    return {
      usable: false,
      missing,
      present,
      explanation: `Only ${present.length} of ${manifest.noteNames.length} piano samples loaded, and the set is missing ${essentialsMissing.join(', ')}. Stretching that few samples across the keyboard sounds worse than the synthesised voice, so the synth is being used.`,
    };
  }

  if (missing.length > 0) {
    return {
      usable: true,
      missing,
      present,
      explanation: `Loaded ${present.length} of ${manifest.noteNames.length} piano samples. The gaps are filled by pitch-shifting, which is normal.`,
    };
  }

  return {
    usable: true,
    missing,
    present,
    explanation: `Loaded all ${present.length} piano samples.`,
  };
}

/**
 * Short, honest status line for the settings screen.
 *
 * A missing sample set is a soft degradation the player is *told about* in one
 * calm sentence, never an error dialog and never a silent surprise. They may
 * well not care; what matters is that nothing claims to be a sampled grand while
 * a synth is playing.
 */
export function voiceStatusLine(source: VoiceSource): string {
  switch (source) {
    case 'idle':
      return 'Piano voice loads the first time it is needed.';
    case 'loading':
      return 'Loading the piano voice…';
    case 'sampled':
      return 'Sampled grand piano.';
    case 'synth':
      return 'Synthesised piano voice — no sample set installed. Everything works; a real sample set would sound warmer.';
  }
}

/**
 * Note name in the filename convention, for looking up a sample.
 *
 * Sharp spelling, because that is what sample packs ship. Never used for display.
 */
export function sampleNameForNote(note: MidiNote): string {
  const octave = Math.floor(note / 12) - 1;
  return `${pitchClassName(((note % 12) + 12) % 12, 'sharp')}${octave}`;
}

/**
 * Which of the sampled notes is nearest to a given pitch.
 *
 * Used only for diagnostics and tests — Tone picks its own nearest sample at
 * playback time — but it makes the coverage of a sparse pack inspectable.
 */
export function nearestSampledName(
  note: MidiNote,
  noteNames: readonly string[] = SAMPLED_NOTE_NAMES
): string | null {
  let best: string | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const name of noteNames) {
    const midi = midiForSampleName(name);
    if (midi === null) continue;
    const distance = Math.abs(midi - note);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = name;
    }
  }

  return best;
}

/** Parses a sample filename stem such as `D#4` back into a MIDI number. */
export function midiForSampleName(name: string): MidiNote | null {
  const match = /^([A-G])(#?)(-?\d+)$/.exec(name);
  if (match === null) return null;

  const [, letter, sharp, octave] = match;
  if (letter === undefined || octave === undefined) return null;

  const semitones: Readonly<Record<string, number>> = {
    C: 0,
    D: 2,
    E: 4,
    F: 5,
    G: 7,
    A: 9,
    B: 11,
  };
  const base = semitones[letter];
  if (base === undefined) return null;

  return (Number.parseInt(octave, 10) + 1) * 12 + base + (sharp === '#' ? 1 : 0);
}
