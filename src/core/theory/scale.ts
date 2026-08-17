/**
 * Scales and key contexts.
 *
 * A `KeyContext` pairs a tonic with a spelling preference, so every note name
 * produced downstream is correct for the key rather than arbitrarily sharp or
 * flat. This is the mechanism that keeps `Bb` from turning into `A#` in the
 * blues material.
 */

import {
  LETTERS,
  LETTER_SEMITONES,
  SEMITONES_PER_OCTAVE,
  type Letter,
  type MidiNote,
  type PitchClass,
  type Spelling,
  pitchClassName,
  pitchClassOf,
} from './pitch';

export type ScaleType =
  | 'major'
  | 'naturalMinor'
  | 'harmonicMinor'
  | 'melodicMinor'
  | 'majorPentatonic'
  | 'minorPentatonic'
  | 'blues'
  | 'chromatic';

/** Semitone offsets from the tonic, ascending, one octave, tonic excluded at top. */
const SCALE_INTERVALS: Readonly<Record<ScaleType, readonly number[]>> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  naturalMinor: [0, 2, 3, 5, 7, 8, 10],
  harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
  // Ascending form. The descending form of the melodic minor is conventionally
  // the natural minor; exercises that need that must request it explicitly.
  melodicMinor: [0, 2, 3, 5, 7, 9, 11],
  majorPentatonic: [0, 2, 4, 7, 9],
  minorPentatonic: [0, 3, 5, 7, 10],
  // Minor pentatonic plus the flattened 5th "blue note".
  blues: [0, 3, 5, 6, 7, 10],
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
};

export interface KeyContext {
  /** Pitch class of the tonic. */
  readonly tonic: PitchClass;
  readonly scaleType: ScaleType;
  /**
   * How accidentals are spelled in this key. Derived from the key signature by
   * `keyContext()`, never guessed at the point of display.
   */
  readonly spelling: Spelling;
}

/**
 * Number of sharps (positive) or flats (negative) in each major key,
 * indexed by tonic pitch class.
 *
 * Where a pitch class is enharmonically ambiguous the common practical
 * spelling is chosen: Db (5 flats) over C# (7 sharps), Eb over D#, Ab over G#,
 * Bb over A#, and F# (6 sharps) over Gb (6 flats).
 */
const MAJOR_KEY_SIGNATURES: Readonly<Record<number, number>> = {
  0: 0, // C
  1: -5, // Db
  2: 2, // D
  3: -3, // Eb
  4: 4, // E
  5: -1, // F
  6: 6, // F#
  7: 1, // G
  8: -4, // Ab
  9: 3, // A
  10: -2, // Bb
  11: 5, // B
};

/** Relative-major pitch class for a minor tonic (up a minor 3rd). */
function relativeMajorOf(tonic: PitchClass): PitchClass {
  return (tonic + 3) % SEMITONES_PER_OCTAVE;
}

/**
 * Chooses the spelling for a key.
 *
 * Flat keys spell accidentals with flats, sharp keys with sharps. Minor keys
 * inherit from their relative major. The blues scales are the exception the
 * book's material relies on: blues is spelled with flats regardless of tonic,
 * because that is how the flattened third, fifth and seventh are always named.
 */
export function spellingForKey(tonic: PitchClass, scaleType: ScaleType): Spelling {
  if (scaleType === 'blues' || scaleType === 'minorPentatonic') return 'flat';

  const isMinor =
    scaleType === 'naturalMinor' ||
    scaleType === 'harmonicMinor' ||
    scaleType === 'melodicMinor';

  const majorTonic = isMinor ? relativeMajorOf(tonic) : tonic;
  const signature = MAJOR_KEY_SIGNATURES[majorTonic % SEMITONES_PER_OCTAVE] ?? 0;
  return signature < 0 ? 'flat' : 'sharp';
}

/** Builds a key context, deriving the spelling from the key signature. */
export function keyContext(tonic: PitchClass, scaleType: ScaleType): KeyContext {
  const normalised = pitchClassOf(tonic);
  return {
    tonic: normalised,
    scaleType,
    spelling: spellingForKey(normalised, scaleType),
  };
}

/** Sharps or flats in a major key: positive = sharps, negative = flats. */
export function majorKeySignature(tonic: PitchClass): number {
  return MAJOR_KEY_SIGNATURES[pitchClassOf(tonic)] ?? 0;
}

/** Semitone offsets from the tonic for a scale type, one octave ascending. */
export function scaleIntervals(scaleType: ScaleType): readonly number[] {
  return SCALE_INTERVALS[scaleType];
}

/** Number of notes per octave in a scale, excluding the repeated tonic. */
export function scaleDegreeCount(scaleType: ScaleType): number {
  return SCALE_INTERVALS[scaleType].length;
}

/**
 * Ascending scale as MIDI notes, starting at `startNote`.
 *
 * The top tonic is included, so a one-octave major scale returns 8 notes.
 * `octaves` of 2 returns 15, and so on — the shape a scale exercise actually
 * plays, rather than a bare pitch-class set.
 */
export function scaleNotes(startNote: MidiNote, scaleType: ScaleType, octaves = 1): MidiNote[] {
  if (octaves < 1 || !Number.isInteger(octaves)) {
    throw new Error(`octaves must be a positive integer, got ${octaves}`);
  }

  const intervals = SCALE_INTERVALS[scaleType];
  const notes: MidiNote[] = [];

  for (let octave = 0; octave < octaves; octave += 1) {
    for (const interval of intervals) {
      notes.push(startNote + interval + octave * SEMITONES_PER_OCTAVE);
    }
  }
  notes.push(startNote + octaves * SEMITONES_PER_OCTAVE);

  return notes;
}

/**
 * Full up-and-down scale run, as practised: ascend, then descend without
 * repeating the top note.
 */
export function scaleNotesUpDown(
  startNote: MidiNote,
  scaleType: ScaleType,
  octaves = 1
): MidiNote[] {
  const up = scaleNotes(startNote, scaleType, octaves);
  const down = [...up].reverse().slice(1);
  return [...up, ...down];
}

/** Pitch classes of a scale, ascending from the tonic. */
export function scalePitchClasses(tonic: PitchClass, scaleType: ScaleType): PitchClass[] {
  return SCALE_INTERVALS[scaleType].map((i) => pitchClassOf(tonic + i));
}

/** True when a note belongs to the scale, in any octave. */
export function isInScale(note: MidiNote, key: KeyContext): boolean {
  return scalePitchClasses(key.tonic, key.scaleType).includes(pitchClassOf(note));
}

/**
 * Scale degree of a note within a key, 1-based, or `null` if the note is
 * outside the scale. Degree 1 is the tonic.
 */
export function scaleDegreeOf(note: MidiNote, key: KeyContext): number | null {
  const index = scalePitchClasses(key.tonic, key.scaleType).indexOf(pitchClassOf(note));
  return index === -1 ? null : index + 1;
}

/**
 * Names the notes of a diatonic scale using each letter exactly once.
 *
 * This is what makes an A major scale read `A B C# D E F# G#` instead of
 * `A B Db D E Gb Ab`. It applies only to seven-note scales; pentatonic, blues
 * and chromatic scales have no one-letter-per-degree property and fall back to
 * the key's spelling preference.
 */
export function scaleNoteNames(key: KeyContext): string[] {
  const pitchClasses = scalePitchClasses(key.tonic, key.scaleType);

  if (pitchClasses.length !== 7) {
    return pitchClasses.map((pc) => pitchClassName(pc, key.spelling));
  }

  const tonicLetter = letterForTonic(key);
  const startIndex = LETTERS.indexOf(tonicLetter);

  return pitchClasses.map((pc, degree) => {
    const letter = LETTERS[(startIndex + degree) % LETTERS.length];
    if (letter === undefined) throw new Error('Unreachable letter index');

    const natural = LETTER_SEMITONES[letter];
    // Shortest signed distance from the natural letter to the target pitch
    // class, in the range [-6, +6], so we never emit absurd accidental stacks.
    let offset = ((pc - natural + 18) % SEMITONES_PER_OCTAVE) - 6;
    if (offset < -6) offset += SEMITONES_PER_OCTAVE;

    return `${letter}${accidentalString(offset)}`;
  });
}

function accidentalString(offset: number): string {
  if (offset === 0) return '';
  return offset > 0 ? '#'.repeat(offset) : 'b'.repeat(-offset);
}

/**
 * Which letter names the tonic. Taken from the key's spelling preference so
 * that Eb major starts on `E`, not `D`.
 */
function letterForTonic(key: KeyContext): Letter {
  const name = pitchClassName(key.tonic, key.spelling);
  return name.charAt(0) as Letter;
}

/** Tonic name for display, e.g. `Eb` or `F#`. */
export function keyName(key: KeyContext): string {
  return pitchClassName(key.tonic, key.spelling);
}

/** Human-readable key label, e.g. `Eb major`, `C harmonic minor`. */
export function keyLabel(key: KeyContext): string {
  const scaleLabels: Readonly<Record<ScaleType, string>> = {
    major: 'major',
    naturalMinor: 'natural minor',
    harmonicMinor: 'harmonic minor',
    melodicMinor: 'melodic minor',
    majorPentatonic: 'major pentatonic',
    minorPentatonic: 'minor pentatonic',
    blues: 'blues',
    chromatic: 'chromatic',
  };
  return `${keyName(key)} ${scaleLabels[key.scaleType]}`;
}

/** The 12 major keys in circle-of-fifths order, starting at C. */
export function circleOfFifths(): PitchClass[] {
  const keys: PitchClass[] = [];
  for (let i = 0; i < SEMITONES_PER_OCTAVE; i += 1) {
    keys.push(pitchClassOf(i * 7));
  }
  return keys;
}
