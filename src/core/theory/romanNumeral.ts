/**
 * Roman-numeral harmony.
 *
 * Roman numerals are how the curriculum teaches transposition: learn a
 * progression as I–IV–V once, then play it in all 12 keys. This module converts
 * between numerals and concrete chords so a drill can pose "play the V7 in Ab"
 * without the player ever reading a stave.
 */

import { SEMITONES_PER_OCTAVE, type PitchClass } from './pitch';
import { pitchClassOf } from './pitch';
import type { ChordQuality } from './chord';
import { chordSymbol } from './chord';
import type { KeyContext } from './scale';
import { scaleIntervals } from './scale';

export interface RomanNumeralChord {
  /** Numeral as written, e.g. `ii`, `V7`, `bVII`. */
  readonly numeral: string;
  /** Scale degree, 1-based. */
  readonly degree: number;
  readonly quality: ChordQuality;
  /** Concrete root pitch class in the given key. */
  readonly root: PitchClass;
  /** Concrete chord symbol in the given key, e.g. `Bbm7`. */
  readonly symbol: string;
}

const UPPER = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'] as const;

/**
 * Diatonic triad qualities by degree.
 * Major: I ii iii IV V vi vii°. Natural minor: i ii° III iv v VI VII.
 */
const MAJOR_TRIAD_QUALITIES: readonly ChordQuality[] = [
  'major',
  'minor',
  'minor',
  'major',
  'major',
  'minor',
  'diminished',
];

const NATURAL_MINOR_TRIAD_QUALITIES: readonly ChordQuality[] = [
  'minor',
  'diminished',
  'major',
  'minor',
  'minor',
  'major',
  'major',
];

/** Diatonic seventh-chord qualities by degree, major key: Imaj7 ii7 iii7 IVmaj7 V7 vi7 viim7b5. */
const MAJOR_SEVENTH_QUALITIES: readonly ChordQuality[] = [
  'major7',
  'minor7',
  'minor7',
  'major7',
  'dominant7',
  'minor7',
  'minor7b5',
];

const NATURAL_MINOR_SEVENTH_QUALITIES: readonly ChordQuality[] = [
  'minor7',
  'minor7b5',
  'major7',
  'minor7',
  'minor7',
  'major7',
  'dominant7',
];

function isMinorKey(key: KeyContext): boolean {
  return (
    key.scaleType === 'naturalMinor' ||
    key.scaleType === 'harmonicMinor' ||
    key.scaleType === 'melodicMinor'
  );
}

/**
 * Diatonic triad qualities for a key.
 *
 * Only major and the minor modes are supported: pentatonic and blues scales
 * have no diatonic triad series, and asking for one is a caller bug.
 */
function triadQualitiesFor(key: KeyContext): readonly ChordQuality[] {
  if (key.scaleType === 'major') return MAJOR_TRIAD_QUALITIES;
  if (isMinorKey(key)) {
    if (key.scaleType === 'harmonicMinor') {
      // The raised 7th turns v into V and VII into vii°, which is the entire
      // point of the harmonic minor in this curriculum.
      return ['minor', 'diminished', 'augmented', 'minor', 'major', 'major', 'diminished'];
    }
    return NATURAL_MINOR_TRIAD_QUALITIES;
  }
  throw new Error(`Roman-numeral harmony is undefined for scale type "${key.scaleType}"`);
}

function seventhQualitiesFor(key: KeyContext): readonly ChordQuality[] {
  if (key.scaleType === 'major') return MAJOR_SEVENTH_QUALITIES;
  if (isMinorKey(key)) {
    if (key.scaleType === 'harmonicMinor') {
      return ['minor7', 'minor7b5', 'major7', 'minor7', 'dominant7', 'major7', 'diminished7'];
    }
    return NATURAL_MINOR_SEVENTH_QUALITIES;
  }
  throw new Error(`Roman-numeral harmony is undefined for scale type "${key.scaleType}"`);
}

/** Root pitch class of a scale degree, 1-based. */
export function degreeRoot(key: KeyContext, degree: number): PitchClass {
  const intervals = scaleIntervals(key.scaleType);
  if (degree < 1 || degree > intervals.length) {
    throw new Error(`Degree ${degree} is out of range for ${key.scaleType}`);
  }
  const interval = intervals[degree - 1];
  if (interval === undefined) throw new Error('Unreachable degree index');
  return pitchClassOf(key.tonic + interval);
}

/** Formats the numeral for a degree, casing it by quality. */
function numeralFor(degree: number, quality: ChordQuality, withSeventh: boolean): string {
  const upper = UPPER[degree - 1];
  if (upper === undefined) throw new Error(`No numeral for degree ${degree}`);

  const isMinorish = quality === 'minor' || quality === 'minor7' || quality === 'minor6';
  const isDiminished =
    quality === 'diminished' || quality === 'diminished7' || quality === 'minor7b5';

  let numeral = isMinorish || isDiminished ? upper.toLowerCase() : upper;

  if (quality === 'diminished') numeral += '°';
  else if (quality === 'minor7b5') numeral += 'ø7';
  else if (quality === 'diminished7') numeral += '°7';
  else if (quality === 'augmented') numeral += '+';
  else if (withSeventh) {
    if (quality === 'dominant7') numeral += '7';
    else if (quality === 'major7') numeral += 'maj7';
    else if (quality === 'minor7') numeral += '7';
  }

  return numeral;
}

/**
 * The diatonic chord on a scale degree.
 *
 * `withSeventh` switches between the triad series and the seventh-chord series,
 * matching how the curriculum introduces sevenths as an extension of triads.
 */
export function diatonicChord(
  key: KeyContext,
  degree: number,
  withSeventh = false
): RomanNumeralChord {
  const qualities = withSeventh ? seventhQualitiesFor(key) : triadQualitiesFor(key);
  const quality = qualities[degree - 1];
  if (quality === undefined) throw new Error(`No chord for degree ${degree}`);

  const root = degreeRoot(key, degree);

  return {
    numeral: numeralFor(degree, quality, withSeventh),
    degree,
    quality,
    root,
    symbol: chordSymbol({ root, quality, inversion: 0, spelling: key.spelling }),
  };
}

/** All seven diatonic chords of a key, in degree order. */
export function diatonicChords(key: KeyContext, withSeventh = false): RomanNumeralChord[] {
  const count = scaleIntervals(key.scaleType).length;
  return Array.from({ length: count }, (_, i) => diatonicChord(key, i + 1, withSeventh));
}

/**
 * Resolves a progression written in Roman numerals into concrete chords.
 *
 * Accepts numerals with or without a seventh marker (`V` or `V7`) and is
 * case-insensitive about the numeral itself, since the diatonic series
 * determines the quality anyway. Unrecognised entries throw rather than being
 * silently skipped — a malformed progression must not turn into a shorter drill.
 */
export function progressionInKey(key: KeyContext, numerals: readonly string[]): RomanNumeralChord[] {
  return numerals.map((raw) => {
    const token = raw.trim();
    const match = /^(b|#)?([ivIV]+)(.*)$/.exec(token);
    if (!match) throw new Error(`Unparseable Roman numeral: "${raw}"`);

    const [, , numeralPart, suffix] = match;
    if (numeralPart === undefined) throw new Error(`Unparseable Roman numeral: "${raw}"`);

    const degree = UPPER.indexOf(numeralPart.toUpperCase() as (typeof UPPER)[number]) + 1;
    if (degree === 0) throw new Error(`Unknown Roman numeral: "${raw}"`);

    const withSeventh = (suffix ?? '').includes('7');
    return diatonicChord(key, degree, withSeventh);
  });
}

/**
 * Transposes a progression from one key to another by re-deriving it from the
 * numerals. This is the operation the transposition drills are built on.
 */
export function transposeProgression(
  numerals: readonly string[],
  targetKey: KeyContext
): RomanNumeralChord[] {
  return progressionInKey(targetKey, numerals);
}

/** Semitone distance from one tonic to another, 0–11. */
export function keyDistance(from: PitchClass, to: PitchClass): number {
  return ((to - from) % SEMITONES_PER_OCTAVE + SEMITONES_PER_OCTAVE) % SEMITONES_PER_OCTAVE;
}
