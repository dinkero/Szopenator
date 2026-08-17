import { describe, expect, it } from 'vitest';
import { keyContext } from './scale';
import {
  degreeRoot,
  diatonicChord,
  diatonicChords,
  keyDistance,
  progressionInKey,
  transposeProgression,
} from './romanNumeral';

describe('degreeRoot', () => {
  it('walks the scale degrees of C major', () => {
    const key = keyContext(0, 'major');
    expect([1, 2, 3, 4, 5, 6, 7].map((d) => degreeRoot(key, d))).toEqual([0, 2, 4, 5, 7, 9, 11]);
  });

  it('rejects degrees outside the scale', () => {
    const key = keyContext(0, 'major');
    expect(() => degreeRoot(key, 0)).toThrow();
    expect(() => degreeRoot(key, 8)).toThrow();
  });
});

describe('diatonic triads', () => {
  it('produces I ii iii IV V vi vii° in a major key', () => {
    const chords = diatonicChords(keyContext(0, 'major'));
    expect(chords.map((c) => c.numeral)).toEqual(['I', 'ii', 'iii', 'IV', 'V', 'vi', 'vii°']);
    expect(chords.map((c) => c.symbol)).toEqual([
      'C',
      'Dm',
      'Em',
      'F',
      'G',
      'Am',
      'Bdim',
    ]);
  });

  it('produces i ii° III iv v VI VII in a natural minor key', () => {
    const chords = diatonicChords(keyContext(9, 'naturalMinor'));
    expect(chords.map((c) => c.numeral)).toEqual(['i', 'ii°', 'III', 'iv', 'v', 'VI', 'VII']);
    expect(chords.map((c) => c.symbol)).toEqual([
      'Am',
      'Bdim',
      'C',
      'Dm',
      'Em',
      'F',
      'G',
    ]);
  });

  it('turns v into a major V in the harmonic minor', () => {
    // The raised 7th is what gives the harmonic minor its dominant.
    const chords = diatonicChords(keyContext(9, 'harmonicMinor'));
    expect(chords[4]!.numeral).toBe('V');
    expect(chords[4]!.symbol).toBe('E');
  });

  it('spells chords with the key spelling', () => {
    const chords = diatonicChords(keyContext(3, 'major')); // Eb major
    expect(chords.map((c) => c.symbol)).toEqual([
      'Eb',
      'Fm',
      'Gm',
      'Ab',
      'Bb',
      'Cm',
      'Ddim',
    ]);
  });

  it('refuses to derive numerals for scales that have no diatonic triads', () => {
    expect(() => diatonicChords(keyContext(0, 'blues'))).toThrow();
    expect(() => diatonicChords(keyContext(0, 'majorPentatonic'))).toThrow();
  });
});

describe('diatonic sevenths', () => {
  it('produces the major-key seventh series', () => {
    const chords = diatonicChords(keyContext(0, 'major'), true);
    expect(chords.map((c) => c.symbol)).toEqual([
      'Cmaj7',
      'Dm7',
      'Em7',
      'Fmaj7',
      'G7',
      'Am7',
      'Bm7b5',
    ]);
  });

  it('places the only dominant 7th on the 5th degree of a major key', () => {
    const chords = diatonicChords(keyContext(0, 'major'), true);
    const dominants = chords.filter((c) => c.quality === 'dominant7');
    expect(dominants).toHaveLength(1);
    expect(dominants[0]!.degree).toBe(5);
  });

  it('marks the V7 numeral with a 7', () => {
    expect(diatonicChord(keyContext(0, 'major'), 5, true).numeral).toBe('V7');
  });
});

describe('progressionInKey', () => {
  it('resolves a I-IV-V progression', () => {
    const chords = progressionInKey(keyContext(0, 'major'), ['I', 'IV', 'V']);
    expect(chords.map((c) => c.symbol)).toEqual(['C', 'F', 'G']);
  });

  it('resolves the same progression in a flat key with flat spelling', () => {
    const chords = progressionInKey(keyContext(10, 'major'), ['I', 'IV', 'V']);
    expect(chords.map((c) => c.symbol)).toEqual(['Bb', 'Eb', 'F']);
  });

  it('honours a seventh marker on individual chords', () => {
    const chords = progressionInKey(keyContext(0, 'major'), ['ii7', 'V7', 'I']);
    expect(chords.map((c) => c.symbol)).toEqual(['Dm7', 'G7', 'C']);
  });

  it('is case-insensitive, since the series fixes the quality', () => {
    expect(progressionInKey(keyContext(0, 'major'), ['i', 'iv', 'v']).map((c) => c.symbol)).toEqual([
      'C',
      'F',
      'G',
    ]);
  });

  it('throws on a malformed numeral rather than silently shortening the drill', () => {
    expect(() => progressionInKey(keyContext(0, 'major'), ['I', 'nonsense'])).toThrow();
    expect(() => progressionInKey(keyContext(0, 'major'), ['VIII'])).toThrow();
  });

  it('preserves progression length', () => {
    const numerals = ['I', 'vi', 'IV', 'V'];
    expect(progressionInKey(keyContext(0, 'major'), numerals)).toHaveLength(numerals.length);
  });
});

describe('transposeProgression', () => {
  it('re-derives a progression in all 12 keys, preserving the numerals', () => {
    const numerals = ['I', 'vi', 'IV', 'V'];
    for (let tonic = 0; tonic < 12; tonic += 1) {
      const chords = transposeProgression(numerals, keyContext(tonic, 'major'));
      expect(chords.map((c) => c.numeral)).toEqual(['I', 'vi', 'IV', 'V']);
      expect(chords[0]!.root).toBe(tonic);
    }
  });

  it('keeps the interval pattern identical across keys', () => {
    const numerals = ['I', 'IV', 'V'];
    const shape = (tonic: number): number[] =>
      transposeProgression(numerals, keyContext(tonic, 'major')).map(
        (c) => (c.root - tonic + 12) % 12
      );
    expect(shape(0)).toEqual(shape(7));
    expect(shape(0)).toEqual(shape(10));
  });
});

describe('keyDistance', () => {
  it('measures upward semitone distance between tonics', () => {
    expect(keyDistance(0, 7)).toBe(7);
    expect(keyDistance(7, 0)).toBe(5);
    expect(keyDistance(0, 0)).toBe(0);
  });
});
