/**
 * Intervals.
 *
 * Two representations coexist on purpose:
 *
 *  - **Semitone count** — what MIDI gives us, and what scoring compares.
 *  - **Quality + number** (e.g. minor 3rd, perfect 5th) — what the ear-training
 *    drills name out loud.
 *
 * The mapping between them is not one-to-one: an augmented 4th and a diminished
 * 5th are both 6 semitones. Where a single answer is required, this module
 * returns the spelling that is idiomatic for the context and documents which
 * one it picked.
 */

import { SEMITONES_PER_OCTAVE, type MidiNote } from './pitch';

export type IntervalQuality =
  | 'perfect'
  | 'major'
  | 'minor'
  | 'augmented'
  | 'diminished'
  | 'tritone';

export interface Interval {
  /** Diatonic number: 1 = unison, 5 = fifth, 8 = octave. */
  readonly number: number;
  readonly quality: IntervalQuality;
  /** Distance in semitones. The authoritative value for MIDI comparison. */
  readonly semitones: number;
  /** Short label for the UI, e.g. `P5`, `m3`, `TT`. */
  readonly shortName: string;
  /** Spoken label, e.g. `perfect fifth`. */
  readonly longName: string;
}

const SIMPLE_INTERVALS: readonly Interval[] = [
  { number: 1, quality: 'perfect', semitones: 0, shortName: 'P1', longName: 'unison' },
  { number: 2, quality: 'minor', semitones: 1, shortName: 'm2', longName: 'minor second' },
  { number: 2, quality: 'major', semitones: 2, shortName: 'M2', longName: 'major second' },
  { number: 3, quality: 'minor', semitones: 3, shortName: 'm3', longName: 'minor third' },
  { number: 3, quality: 'major', semitones: 4, shortName: 'M3', longName: 'major third' },
  { number: 4, quality: 'perfect', semitones: 5, shortName: 'P4', longName: 'perfect fourth' },
  { number: 4, quality: 'tritone', semitones: 6, shortName: 'TT', longName: 'tritone' },
  { number: 5, quality: 'perfect', semitones: 7, shortName: 'P5', longName: 'perfect fifth' },
  { number: 6, quality: 'minor', semitones: 8, shortName: 'm6', longName: 'minor sixth' },
  { number: 6, quality: 'major', semitones: 9, shortName: 'M6', longName: 'major sixth' },
  { number: 7, quality: 'minor', semitones: 10, shortName: 'm7', longName: 'minor seventh' },
  { number: 7, quality: 'major', semitones: 11, shortName: 'M7', longName: 'major seventh' },
  { number: 8, quality: 'perfect', semitones: 12, shortName: 'P8', longName: 'octave' },
];

/** Common interval shorthands, for building chords and scales by name. */
export const SEMITONES = {
  unison: 0,
  minorSecond: 1,
  majorSecond: 2,
  minorThird: 3,
  majorThird: 4,
  perfectFourth: 5,
  tritone: 6,
  perfectFifth: 7,
  minorSixth: 8,
  majorSixth: 9,
  minorSeventh: 10,
  majorSeventh: 11,
  octave: 12,
} as const;

/**
 * Names a simple (within one octave) interval by its semitone count.
 *
 * 6 semitones is reported as `tritone` rather than arbitrarily choosing
 * augmented 4th or diminished 5th; the correct spelling depends on harmonic
 * function, which this signature has no way to know.
 */
export function intervalFromSemitones(semitones: number): Interval {
  if (!Number.isInteger(semitones)) {
    throw new Error(`Interval must be a whole number of semitones: ${semitones}`);
  }
  if (semitones < 0) {
    throw new Error(`Interval must not be negative: ${semitones}. Use Math.abs first.`);
  }

  if (semitones <= SEMITONES_PER_OCTAVE) {
    const found = SIMPLE_INTERVALS.find((i) => i.semitones === semitones);
    if (!found) throw new Error(`Unreachable interval: ${semitones}`);
    return found;
  }

  // Compound interval: name the simple interval, then add 7 to the diatonic
  // number for each octave (a 9th is a 2nd plus an octave).
  const octaves = Math.floor(semitones / SEMITONES_PER_OCTAVE);
  const remainder = semitones % SEMITONES_PER_OCTAVE;

  // An exact multiple of 12 is an octave stack, not a unison stack.
  if (remainder === 0) {
    return {
      number: octaves * 7 + 1,
      quality: 'perfect',
      semitones,
      shortName: `P${octaves * 7 + 1}`,
      longName: octaves === 1 ? 'octave' : `${octaves} octaves`,
    };
  }

  const simple = intervalFromSemitones(remainder);
  const number = simple.number + octaves * 7;
  const qualityLetter = simple.shortName.charAt(0);

  return {
    number,
    quality: simple.quality,
    semitones,
    shortName: `${qualityLetter}${number}`,
    longName: `${simple.longName} plus ${octaves === 1 ? 'an octave' : `${octaves} octaves`}`,
  };
}

/** Names the interval between two notes, ignoring direction. */
export function intervalBetween(a: MidiNote, b: MidiNote): Interval {
  return intervalFromSemitones(Math.abs(b - a));
}

/**
 * Reduces an interval to within one octave. A 9th becomes a 2nd; an octave
 * stays an octave rather than collapsing to a unison.
 */
export function simplifyInterval(semitones: number): number {
  if (semitones === 0) return 0;
  const reduced = semitones % SEMITONES_PER_OCTAVE;
  return reduced === 0 ? SEMITONES_PER_OCTAVE : reduced;
}

/**
 * Inverts a simple interval: a major 3rd up becomes a minor 6th up.
 *
 * The unison and the octave are each other's inversions, so those two are
 * special-cased; every other simple interval is `12 - n`. The operation is an
 * involution — inverting twice returns the original interval.
 */
export function invertInterval(semitones: number): number {
  const simple = simplifyInterval(semitones);
  if (simple === 0) return SEMITONES_PER_OCTAVE;
  if (simple === SEMITONES_PER_OCTAVE) return 0;
  return SEMITONES_PER_OCTAVE - simple;
}

/** Transposes a note by a signed semitone count. */
export function transpose(note: MidiNote, semitones: number): MidiNote {
  return note + semitones;
}

/** All simple intervals, for ear-training question pools. */
export function allSimpleIntervals(): readonly Interval[] {
  return SIMPLE_INTERVALS;
}
