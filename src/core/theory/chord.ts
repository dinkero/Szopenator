/**
 * Chords: construction, inversions, voicings and symbol formatting.
 *
 * Chord symbols follow the conventions used throughout the curriculum:
 * `m`, `7`, `maj7`, `m7`, `dim`, `aug`, `sus4`, `6`, `9`, and slash-bass forms
 * like `C/D` or `Dm7/G`.
 */

import { SEMITONES_PER_OCTAVE, type MidiNote, type PitchClass, type Spelling } from './pitch';
import { pitchClassName, pitchClassOf } from './pitch';
import { SEMITONES } from './interval';

export type ChordQuality =
  | 'major'
  | 'minor'
  | 'diminished'
  | 'augmented'
  | 'sus2'
  | 'sus4'
  | 'major6'
  | 'minor6'
  | 'dominant7'
  | 'major7'
  | 'minor7'
  | 'minor7b5'
  | 'diminished7'
  | 'dominant9'
  | 'major9'
  | 'minor9'
  | 'add9';

/** Semitone offsets from the root, close position. */
const CHORD_INTERVALS: Readonly<Record<ChordQuality, readonly number[]>> = {
  major: [0, SEMITONES.majorThird, SEMITONES.perfectFifth],
  minor: [0, SEMITONES.minorThird, SEMITONES.perfectFifth],
  diminished: [0, SEMITONES.minorThird, SEMITONES.tritone],
  augmented: [0, SEMITONES.majorThird, SEMITONES.minorSixth],
  sus2: [0, SEMITONES.majorSecond, SEMITONES.perfectFifth],
  sus4: [0, SEMITONES.perfectFourth, SEMITONES.perfectFifth],
  major6: [0, SEMITONES.majorThird, SEMITONES.perfectFifth, SEMITONES.majorSixth],
  minor6: [0, SEMITONES.minorThird, SEMITONES.perfectFifth, SEMITONES.majorSixth],
  dominant7: [0, SEMITONES.majorThird, SEMITONES.perfectFifth, SEMITONES.minorSeventh],
  major7: [0, SEMITONES.majorThird, SEMITONES.perfectFifth, SEMITONES.majorSeventh],
  minor7: [0, SEMITONES.minorThird, SEMITONES.perfectFifth, SEMITONES.minorSeventh],
  minor7b5: [0, SEMITONES.minorThird, SEMITONES.tritone, SEMITONES.minorSeventh],
  // Fully diminished: stacked minor thirds. The diminished 7th is 9 semitones,
  // enharmonically a major 6th, but functionally a seventh.
  diminished7: [0, SEMITONES.minorThird, SEMITONES.tritone, SEMITONES.majorSixth],
  dominant9: [0, SEMITONES.majorThird, SEMITONES.perfectFifth, SEMITONES.minorSeventh, 14],
  major9: [0, SEMITONES.majorThird, SEMITONES.perfectFifth, SEMITONES.majorSeventh, 14],
  minor9: [0, SEMITONES.minorThird, SEMITONES.perfectFifth, SEMITONES.minorSeventh, 14],
  add9: [0, SEMITONES.majorThird, SEMITONES.perfectFifth, 14],
};

/** Symbol suffix for each quality, appended to the root name. */
const QUALITY_SUFFIX: Readonly<Record<ChordQuality, string>> = {
  major: '',
  minor: 'm',
  diminished: 'dim',
  augmented: 'aug',
  sus2: 'sus2',
  sus4: 'sus4',
  major6: '6',
  minor6: 'm6',
  dominant7: '7',
  major7: 'maj7',
  minor7: 'm7',
  minor7b5: 'm7b5',
  diminished7: 'dim7',
  dominant9: '9',
  major9: 'maj9',
  minor9: 'm9',
  add9: 'add9',
};

/** Spoken quality names, for ear-training prompts and screen readers. */
const QUALITY_LABEL: Readonly<Record<ChordQuality, string>> = {
  major: 'major',
  minor: 'minor',
  diminished: 'diminished',
  augmented: 'augmented',
  sus2: 'suspended second',
  sus4: 'suspended fourth',
  major6: 'major sixth',
  minor6: 'minor sixth',
  dominant7: 'dominant seventh',
  major7: 'major seventh',
  minor7: 'minor seventh',
  minor7b5: 'half-diminished',
  diminished7: 'diminished seventh',
  dominant9: 'dominant ninth',
  major9: 'major ninth',
  minor9: 'minor ninth',
  add9: 'added ninth',
};

/** 0 = root position, 1 = first inversion, and so on. */
export type Inversion = number;

export interface ChordSpec {
  readonly root: PitchClass;
  readonly quality: ChordQuality;
  readonly inversion: Inversion;
  /**
   * Optional slash bass, as in `C/D` or `Dm7/G` — a bass note that is not the
   * chord root. Distinct from an inversion, which rearranges chord tones only.
   */
  readonly bass?: PitchClass;
  readonly spelling: Spelling;
}

export interface Chord extends ChordSpec {
  /** Sounding notes, ascending, as MIDI numbers. */
  readonly notes: readonly MidiNote[];
  /** Display symbol, e.g. `Dm7/G`. */
  readonly symbol: string;
}

/** Semitone offsets from the root for a chord quality, close position. */
export function chordIntervals(quality: ChordQuality): readonly number[] {
  return CHORD_INTERVALS[quality];
}

/** Number of notes in a chord quality. */
export function chordToneCount(quality: ChordQuality): number {
  return CHORD_INTERVALS[quality].length;
}

/**
 * Applies an inversion by lifting the lowest `n` notes up an octave.
 *
 * Inversions keep climbing rather than wrapping in place: for a triad,
 * inversion 3 is root position one octave above inversion 0. That is what the
 * Inversion Ladder drill needs — the player walks a single triad up the
 * keyboard, and each rung has to actually be higher than the last. Negative
 * inversions descend by the same rule.
 */
function applyInversion(notes: readonly MidiNote[], inversion: Inversion): MidiNote[] {
  const count = notes.length;
  if (count === 0) return [];

  const steps = ((inversion % count) + count) % count;
  const octaveShift = Math.floor(inversion / count);

  const result = notes.map((n) => n + octaveShift * SEMITONES_PER_OCTAVE);
  for (let i = 0; i < steps; i += 1) {
    const lowest = result.shift();
    if (lowest === undefined) break;
    result.push(lowest + SEMITONES_PER_OCTAVE);
  }
  return result;
}

/**
 * Builds a chord as sounding MIDI notes.
 *
 * `rootNote` is the actual octave-bearing root; the chord is voiced upward from
 * it. A slash bass is placed below the chord so it sounds as a bass note, which
 * is the point of the notation.
 */
export function buildChord(rootNote: MidiNote, spec: Omit<ChordSpec, 'root'>): Chord {
  const root = pitchClassOf(rootNote);
  const stacked = CHORD_INTERVALS[spec.quality].map((i) => rootNote + i);
  const inverted = applyInversion(stacked, spec.inversion);

  let notes = inverted;
  if (spec.bass !== undefined && spec.bass !== root) {
    // Drop the bass note into the octave below the lowest chord tone.
    const lowest = Math.min(...inverted);
    let bassNote = pitchClassOf(spec.bass);
    // Land it in the octave immediately beneath the voicing.
    bassNote += SEMITONES_PER_OCTAVE * Math.floor(lowest / SEMITONES_PER_OCTAVE);
    while (bassNote >= lowest) bassNote -= SEMITONES_PER_OCTAVE;
    notes = [bassNote, ...inverted];
  }

  const chordSpec: ChordSpec = {
    root,
    quality: spec.quality,
    inversion: spec.inversion,
    spelling: spec.spelling,
    ...(spec.bass === undefined ? {} : { bass: spec.bass }),
  };

  return {
    ...chordSpec,
    notes: [...notes].sort((a, b) => a - b),
    symbol: chordSymbol(chordSpec),
  };
}

/**
 * Formats a chord symbol.
 *
 * An explicit slash bass always shows. A plain inversion does not add a slash
 * in this app: the player is told the inversion by the keyboard diagram, and
 * writing `C/E` for a first-inversion C major would demand exactly the kind of
 * notation literacy the app is designed to work around.
 */
export function chordSymbol(spec: ChordSpec): string {
  const rootName = pitchClassName(spec.root, spec.spelling);
  const base = `${rootName}${QUALITY_SUFFIX[spec.quality]}`;

  if (spec.bass !== undefined && spec.bass !== spec.root) {
    return `${base}/${pitchClassName(spec.bass, spec.spelling)}`;
  }
  return base;
}

/** Spoken chord name, e.g. `D minor seventh`. */
export function chordLabel(spec: ChordSpec): string {
  return `${pitchClassName(spec.root, spec.spelling)} ${QUALITY_LABEL[spec.quality]}`;
}

/** Pitch classes of a chord, ascending from the root. */
export function chordPitchClasses(root: PitchClass, quality: ChordQuality): PitchClass[] {
  return CHORD_INTERVALS[quality].map((i) => pitchClassOf(root + i));
}

/**
 * Identifies the chord qualities matching a set of sounding notes, ignoring
 * octave and duplication.
 *
 * Returns every root/quality pair that fits, because chord identity is genuinely
 * ambiguous without context: a diminished 7th chord has four equally valid
 * roots, and C6 shares its pitch classes with Am7. Callers that need one answer
 * must disambiguate using the key, not by trusting the first result.
 */
export function identifyChord(notes: readonly MidiNote[]): { root: PitchClass; quality: ChordQuality }[] {
  const played = new Set(notes.map(pitchClassOf));
  if (played.size === 0) return [];

  const matches: { root: PitchClass; quality: ChordQuality }[] = [];

  for (let root = 0; root < SEMITONES_PER_OCTAVE; root += 1) {
    for (const quality of Object.keys(CHORD_INTERVALS) as ChordQuality[]) {
      const expected = new Set(chordPitchClasses(root, quality));
      if (expected.size !== played.size) continue;
      if ([...expected].every((pc) => played.has(pc))) {
        matches.push({ root, quality });
      }
    }
  }

  return matches;
}

/** Every supported chord quality, for drill question pools. */
export function allChordQualities(): ChordQuality[] {
  return Object.keys(CHORD_INTERVALS) as ChordQuality[];
}
